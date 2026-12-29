// @ts-check
// PD-8 R1 blocker (re-checked in R2, now that the governor's transport raises the refusal): a HPI run that reaches FinMind's Sunday [00:00, 07:00) Asia/Taipei window mid-run must not
// seal a `corporate_action_uncertified` rejection or advance the head. Real runner + real store + in-memory GCS
// (the #1384 harness); the certificate / identity sources answer the governor's typed maintenance refusal.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { runPortfolio } from '../../../../api/_lib/hpi-runner/runner.js'
import { realSources } from '../../../../api/_lib/hpi-runner/sources.js'
import * as store from '../../../../api/_lib/holdings-price-index-store.js'
import {
  __resetCorporateActionManifestsStoreForTest,
  publishManifest,
  putRawObject,
  readManifestHead,
} from '../../../../api/_lib/corporate-action-manifests-store.js'
import {
  __setFinMindMaintenanceClockForTests,
  createFinMindMaintenanceError,
} from '../../../../api/_lib/finmind-maintenance.js'
import {
  ECONOMIC_DATES,
  createFakeGcs,
  goldenSources,
  storeOptionsFor,
  useIsolatedStore,
} from './helpers/fake-store.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const FIX = path.resolve(here, '../../../fixtures/corporate-actions')
const readFixtureText = (rel) => readFileSync(path.join(FIX, rel), 'utf8')
const readFixtureJson = (rel) => JSON.parse(readFixtureText(rel))

function isolatedManifestStore() {
  const objects = new Map()
  let generation = 1000
  const options = {
    storagePolicyOverride: { primary: 'gcs', shadowRead: false, shadowWrite: false },
    gcsWriteIfGenerationImpl: vi.fn(async (_bucket, key, body, expected) => {
      const current = objects.get(key)?.generation ?? 0
      if (String(expected) !== String(current)) {
        const error = new Error(`412 ${key}`)
        // @ts-ignore
        error.code = 412
        throw error
      }
      generation += 1
      objects.set(key, { body: String(body), generation })
      return { generation }
    }),
    gcsReadWithVersionImpl: vi.fn(async (_bucket, key) => {
      const existing = objects.get(key)
      return existing ? { body: Buffer.from(existing.body), generation: existing.generation } : null
    }),
  }
  return {
    putRawObject: (raw, o = {}) => putRawObject(raw, { ...o, ...options }),
    readManifestHead: (key, o = {}) => readManifestHead(key, { ...o, ...options }),
    publishManifest: (manifest, o = {}) => publishManifest(manifest, { ...o, ...options }),
  }
}

const MODE = 'shadow'
const PID = 'golden'
const noTimers = { setInterval: () => 0, clearInterval: () => {} }
// 2026-12-06(Sun) 00:00:00 Asia/Taipei — the refusal the governor would raise
const SUN_000000 = Date.parse('2026-12-05T16:00:00.000Z')
const RESUME_AT = '2026-12-05T23:00:00.000Z'

const run = (gcs, sources, targetDate, startedAt) =>
  runPortfolio({
    mode: MODE,
    pid: PID,
    targetDate,
    runId: store.runIdFrom(targetDate, startedAt),
    now: () => Date.parse(startedAt),
    storeOptions: storeOptionsFor(gcs),
    sources: sources.deps,
    timers: noTimers,
    onProgress: () => {},
  })

const head = (gcs) => gcs.read(store.headKey(MODE, PID))
const observation = (gcs, date) =>
  gcs.read(store.observationKey(MODE, PID, head(gcs).planHash, date))

describe('HPI runner · FinMind maintenance reached mid-run (real store)', () => {
  useIsolatedStore()

  it('certificate refused at date 2: nothing sealed, head stays at date 1; the next run outside the window writes the same target', async () => {
    const gcs = createFakeGcs()
    const sources = goldenSources()
    const r0 = await run(gcs, sources, ECONOMIC_DATES[1], '2026-09-10T00:00:00.000Z')
    expect(r0.outcome).toBe('written')
    expect(head(gcs).latestObservationDate).toBe(ECONOMIC_DATES[1])
    const headBefore = JSON.stringify(head(gcs))

    const realCertificateFor = sources.deps.certificateFor
    sources.deps.certificateFor = async (input, options) => {
      if (input.periodEnd >= ECONOMIC_DATES[2]) throw createFinMindMaintenanceError(SUN_000000)
      return realCertificateFor(input, options)
    }
    const crossed = await run(gcs, sources, ECONOMIC_DATES[4], '2026-09-10T01:00:00.000Z')
    expect(crossed).toMatchObject({
      outcome: 'storage_unavailable',
      outcomeClass: 2,
      stage: 'catch_up',
      headReadback: 'not_attempted',
    })
    expect(crossed.detail).toBe(`finmind_maintenance: deferred until ${RESUME_AT}; nothing sealed`)
    expect(crossed.dates.map((r) => [r.observationDate, r.stage, r.detail])).toEqual([
      [ECONOMIC_DATES[2], 'storage_error', crossed.detail],
    ])
    // the run receipt grammar accepts it as written by the worker
    expect(() =>
      store.assertPortfolioEntry(crossed, { targetDate: ECONOMIC_DATES[4] })
    ).not.toThrow()
    // no observation sealed for the refused date, no rejection, head byte-identical
    expect(observation(gcs, ECONOMIC_DATES[2])).toBeFalsy()
    // and no object anywhere in the store carries a rejection reason
    const bodies = [...gcs.objects.values()].map((o) => o.body).join('\n')
    expect(bodies).not.toContain('corporate_action_uncertified')
    expect(JSON.stringify(head(gcs))).toBe(headBefore)

    // window over: the same target is processed from date 2
    sources.deps.certificateFor = realCertificateFor
    const after = await run(gcs, sources, ECONOMIC_DATES[4], '2026-09-10T02:00:00.000Z')
    expect(after.outcome).toBe('written')
    expect(after.dates.map((r) => [r.observationDate, r.stage])).toEqual([
      [ECONOMIC_DATES[2], 'written'],
      [ECONOMIC_DATES[3], 'written'],
      [ECONOMIC_DATES[4], 'written'],
    ])
    expect(head(gcs).latestObservationDate).toBe(ECONOMIC_DATES[4])
    expect(observation(gcs, ECONOMIC_DATES[2])?.kind).toBe('candidate')
  })

  it('identity source refused (security master `why` carries the token): same typed deferral, nothing sealed', async () => {
    const gcs = createFakeGcs()
    const sources = goldenSources()
    await run(gcs, sources, ECONOMIC_DATES[1], '2026-09-10T00:00:00.000Z')
    const certify = sources.deps.certifyIdentities
    sources.deps.certifyIdentities = async () => ({
      status: 'unavailable',
      reason: 'identity_source_unavailable',
      details: {
        why: `TaiwanStockInfo: ${createFinMindMaintenanceError(SUN_000000).message}`,
        codes: [],
      },
    })
    const crossed = await run(gcs, sources, ECONOMIC_DATES[3], '2026-09-10T01:00:00.000Z')
    // the revision scan recomposes the written window first and stops there (no rows, no revision opened)
    expect(crossed.outcome).toBe('storage_unavailable')
    expect(crossed.detail).toMatch(
      /^finmind_maintenance: deferred until 2026-12-05T23:00:00\.000Z/u
    )
    expect(head(gcs).latestObservationDate).toBe(ECONOMIC_DATES[1])
    expect(head(gcs).stalePending ?? null).toBeFalsy()
    sources.deps.certifyIdentities = certify
    const after = await run(gcs, sources, ECONOMIC_DATES[3], '2026-09-10T02:00:00.000Z')
    expect(after.outcome).toBe('written')
    expect(head(gcs).latestObservationDate).toBe(ECONOMIC_DATES[3])
  })

  it('controls: a genuinely incomplete certificate still seals a rejection; a store failure stays plain storage_unavailable', async () => {
    const gcs = createFakeGcs()
    const sources = goldenSources()
    await run(gcs, sources, ECONOMIC_DATES[1], '2026-09-10T00:00:00.000Z')
    const realCertificateFor = sources.deps.certificateFor
    sources.deps.certificateFor = async (input, options) => {
      const result = await realCertificateFor(input, options)
      if (input.periodEnd === ECONOMIC_DATES[2])
        return {
          certificate: { ...result.certificate, status: 'incomplete' },
          corporateActions: [],
        }
      return result
    }
    const rejected = await run(gcs, sources, ECONOMIC_DATES[2], '2026-09-10T01:00:00.000Z')
    expect(rejected.outcome).toBe('written')
    expect(observation(gcs, ECONOMIC_DATES[2])?.kind).toBe('rejected')

    // a fresh store: read failure on the new day keeps the pre-PD-8 storage_unavailable without the token
    const gcs2 = createFakeGcs()
    const clean = goldenSources()
    await run(gcs2, clean, ECONOMIC_DATES[1], '2026-09-10T00:00:00.000Z')
    const readClose = clean.deps.readClose
    clean.deps.readClose = async (date, options) => {
      if (date === ECONOMIC_DATES[2])
        throw Object.assign(new Error('ECONNRESET'), { code: 'ECONNRESET' })
      return readClose(date, options)
    }
    const failed = await run(gcs2, clean, ECONOMIC_DATES[2], '2026-09-10T02:00:00.000Z')
    expect(failed.outcome).toBe('storage_unavailable')
    expect(String(failed.detail)).not.toContain('finmind_maintenance')
  })
})

describe('quantity-action certificate builder · real governor in the window', () => {
  const finmindCalls = []
  beforeEach(() => {
    process.env.GCS_BUCKET_PRIVATE = 'jcv-test-private'
    process.env.STORAGE_LOCAL_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'pd8-cert-'))
    __resetCorporateActionManifestsStoreForTest()
    finmindCalls.length = 0
    const revivt = readFixtureJson('tpex/revivt-2024.json')
    const pvchg = readFixtureJson('tpex/pvchgrslt-2020-2026.json')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const href = String(url)
        if (href.includes('api.finmindtrade.com')) {
          finmindCalls.push(href)
          return new Response(JSON.stringify({ status: 200, msg: 'success', data: [] }), {
            status: 200,
          })
        }
        if (href.includes('exDailyQ'))
          return new Response(
            readFixtureText('tpex/exdailyq-2024-12-26.json').replace(
              '20241226~20241226',
              '20241225~20241226'
            ),
            { status: 200 }
          )
        if (href.includes('revivt'))
          return new Response(JSON.stringify({ ...revivt, date: '20241225~20241226' }), {
            status: 200,
          })
        if (href.includes('pvChgRslt'))
          return new Response(JSON.stringify({ ...pvchg, date: '20241225~20241226' }), {
            status: 200,
          })
        return new Response('not stubbed', { status: 404 })
      })
    )
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    delete process.env.GCS_BUCKET_PRIVATE
    if (process.env.STORAGE_LOCAL_DATA_DIR)
      rmSync(process.env.STORAGE_LOCAL_DATA_DIR, { recursive: true, force: true })
    delete process.env.STORAGE_LOCAL_DATA_DIR
  })

  it('2026-12-06(Sun) 00:00 Asia/Taipei: the certificate rejects with finmind_maintenance (not `incomplete`), zero FinMind transport', async () => {
    __setFinMindMaintenanceClockForTests(() => SUN_000000)
    await expect(
      realSources.certificateFor(
        {
          code: '5543',
          market: 'tpex',
          instrumentType: 'equity',
          periodStart: '2024-12-25',
          periodEnd: '2024-12-26',
          store: isolatedManifestStore(),
        },
        { signal: new AbortController().signal }
      )
    ).rejects.toMatchObject({
      name: 'FinMindMaintenanceError',
      maintenance: true,
      resumeAt: RESUME_AT,
    })
    expect(finmindCalls).toEqual([])
  })
})
