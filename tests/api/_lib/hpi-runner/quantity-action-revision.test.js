// @ts-check
// Adapted from Claude #1384 R1 replay: real runner/store with controlled certificate states.
// This verifies downstream revision, not native TWSE transport or production request volume.
import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runPortfolio } from '../../../../api/_lib/hpi-runner/runner.js'
import * as store from '../../../../api/_lib/holdings-price-index-store.js'
import { buildQuantityActionCertificate } from '../../../../api/_lib/quantity-action-certificates.js'
import {
  buildPayloadFromHead,
} from '../../../../api/_lib/holdings-price-index-reader.js'
import {
  buildPriceReturnLaneForTarget,
  normalizeBenchmarkSnapshot,
} from '../../../../api/_lib/benchmark-snapshots.js'
import { mergeBenchmarkSnapshotForWrite } from '../../../../api/_lib/benchmark-price-return-writer.js'
import {
  buildBenchmarkVerdict,
  classifyStorageDate,
} from '../../../../api/_lib/benchmark-lane-verifier.js'
import { writeClosePrices } from '../../../../api/_lib/close-price-store.js'
import { sealHoldingsEvidence } from '../../../../api/_lib/holdings-evidence-store.js'
import { readFileSync } from 'node:fs'
import { runCron } from '../../../../scripts/cron/run-cron.mjs'
import { executeJob } from '../../../../scripts/cron/jobs.mjs'
import {
  ECONOMIC_DATES,
  createFakeGcs,
  goldenSources,
  storeOptionsFor,
  useIsolatedStore,
} from './helpers/fake-store.js'

const MODE = 'shadow'
const PID = 'golden'
const noTimers = { setInterval: () => 0, clearInterval: () => {} }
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

describe('#1384 HPI revision after bug-era incomplete certificates', () => {
  useIsolatedStore()
  it('first post-fix run revises the bug-era window', async () => {
    const gcs = createFakeGcs()
    const sources = goldenSources()
    const realCertificateFor = sources.deps.certificateFor
    let bugEra = true
    const calls = []
    sources.deps.certificateFor = async (input) => {
      calls.push(
        `${bugEra ? 'bug' : 'fixed'} ${input.code} ${input.periodStart}..${input.periodEnd}`
      )
      const result = await realCertificateFor(input)
      // bug era: the TWSE equity summary fetch fails locally → certificate status incomplete, no actions
      if (bugEra && input.code === '2330' && input.instrumentType === 'equity')
        return {
          certificate: { ...result.certificate, status: 'incomplete' },
          corporateActions: [],
        }
      return result
    }
    const r0 = await run(gcs, sources, ECONOMIC_DATES[0], '2026-09-10T00:00:00.000Z')
    const r4 = await run(gcs, sources, ECONOMIC_DATES[4], '2026-09-10T01:00:00.000Z')
    const G = gcs.read(store.headKey(MODE, PID)).planHash
    const bugRecords = ECONOMIC_DATES.slice(0, 5).map((d) =>
      gcs.read(store.observationKey(MODE, PID, G, d))
    )
    console.log('BUG-ERA r0', r0.outcome, 'r4', r4.outcome)
    console.log(
      'BUG-ERA records',
      JSON.stringify(
        bugRecords.map((r, i) => [
          ECONOMIC_DATES[i],
          r?.kind,
          JSON.stringify(r).includes('corporate_action_uncertified'),
        ])
      )
    )
    bugEra = false
    calls.length = 0
    const r5 = await run(gcs, sources, ECONOMIC_DATES[5], '2026-09-12T00:00:00.000Z')
    const head = gcs.read(store.headKey(MODE, PID))
    const plan = gcs.read(store.planKey(MODE, PID, head.planHash))
    console.log(
      'FIXED r5',
      r5.outcome,
      r5.stage,
      'head plan changed',
      head.planHash !== G,
      'stalePending',
      head.stalePending
    )
    console.log(
      'FIXED plan.revisionOf',
      JSON.stringify(
        plan.revisionOf && {
          root: plan.revisionOf.rootObservationDate,
          attempt: plan.revisionOf.attempt,
        }
      )
    )
    console.log('FIXED rows', JSON.stringify(r5.dates?.map((d) => [d.observationDate, d.stage])))
    console.log(
      'FIXED certificateFor calls for 2330',
      calls.filter((c) => c.includes(' 2330 ')).length,
      'total',
      calls.length
    )
    expect(r5.outcome).toBe('written')
    expect(r5.stage).toBe('done')
    // Both codes: scan five stored days, rebuild those five, then append day six once.
    const scan = ECONOMIC_DATES.slice(0, 5)
    const expectedDays = [...scan, ...scan, ECONOMIC_DATES[5]]
    expect(calls.map((call) => [call.split(' ')[1], call.split('..')[1]])).toEqual(
      expectedDays.flatMap((date) => ['0050', '2330'].map((code) => [code, date]))
    )
    expect(
      bugRecords.filter((r) => JSON.stringify(r).includes('corporate_action_uncertified')).length
    ).toBeGreaterThan(0)
    expect(head.planHash).not.toBe(G)
    expect(plan.revisionOf).toMatchObject({
      oldPlanHash: G,
      rootObservationDate: ECONOMIC_DATES[0],
    })
    expect(head.latestObservationDate).toBe(ECONOMIC_DATES[5])
    expect(r5.dates.map((d) => d.stage)).toEqual([
      'written',
      'written',
      'written',
      'written',
      'written',
      'written',
    ])
  })
})

describe('PD-79 M2 canonical transient source failures preserve head and alignedDayCount', () => {
  useIsolatedStore()

  const addDays = (date, n) =>
    new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

  const twt49uFields = JSON.parse(
    readFileSync(
      path.join(process.cwd(), 'tests/fixtures/corporate-actions/twse/twt49u-2025-06.json'),
      'utf8'
    )
  ).fields
  const twtb8uFields = JSON.parse(
    readFileSync(
      path.join(process.cwd(), 'tests/fixtures/corporate-actions/twse/twtb8u-2019-2026.json'),
      'utf8'
    )
  ).fields

  function makeVerifiedBenchmarks(dates, checkedAt) {
    const benchmarks = new Map()
    const verdicts = new Map()
    const identity = { releaseSha: 'a'.repeat(40), calendarFingerprint: null }
    for (let i = 1; i < dates.length; i += 1) {
      const previous = dates[i - 1]
      const target = dates[i]
      const storageDate = addDays(target, 1)
      const rows = [
        { date: previous, close: 100 },
        { date: target, close: 101 },
      ]
      const { lane } = buildPriceReturnLaneForTarget({ rows, target, previous })
      const incoming = normalizeBenchmarkSnapshot({
        schemaVersion: 1,
        date: storageDate,
        basis: 'total-return',
        inputBasis: 'adjusted',
        close: 101,
        prevClose: 100,
        returnPct: 1,
        fetchedAt: checkedAt,
      })
      const payload = mergeBenchmarkSnapshotForWrite({
        incoming,
        lane,
        observation: { target, previous },
        isCurrentDate: true,
        identity,
        attemptAt: checkedAt,
      }).payload
      const benchmark = { payload, versionToken: String(500 + i) }
      const calendar = {
        resolveLastTradingDay: (k) =>
          k === addDays(storageDate, -1) ? target : k === addDays(target, -1) ? previous : k,
        isTradingDayKey: () => true,
        coveredThrough: '2026-12-31',
      }
      const classified = classifyStorageDate({ storageDate, benchmark, raw: { rows }, calendar })
      const verdict = {
        payload: buildBenchmarkVerdict(classified, { runId: 'm2-test', checkedAt }),
        versionToken: String(900 + i),
      }
      benchmarks.set(storageDate, benchmark)
      verdicts.set(storageDate, verdict)
    }
    return { benchmarks, verdicts }
  }

  function snapshotCanonical(gcs) {
    return Object.fromEntries(
      [...gcs.objects.entries()]
        .filter(
          ([key]) =>
            (key.startsWith('holdings-price-index/') && !key.endsWith('/plan.json')) ||
            key.startsWith('corporate-action-raw/') ||
            key.startsWith('corporate-action-manifests/')
        )
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, entry]) => [key, { body: entry.body, generation: entry.generation }])
    )
  }
  function snapshotPlanKeys(gcs) {
    return [...gcs.objects.keys()]
      .filter((key) => key.startsWith('holdings-price-index/') && key.endsWith('/plan.json'))
      .sort()
  }

  async function readAlignedDayCount(gcs, { benchmarks, verdicts, nowIso }) {
    const headRead = await store.readHead('canonical', PID, storeOptionsFor(gcs))
    const payload = await buildPayloadFromHead({
      portfolioId: PID,
      head: headRead.payload,
      readObservation: (planHash, date) =>
        store.readObservation('canonical', PID, planHash, date, storeOptionsFor(gcs)),
      readBenchmark: async (storageDate) => benchmarks.get(storageDate) ?? null,
      readVerdict: async (storageDate) => verdicts.get(storageDate) ?? null,
      now: () => new Date(nowIso),
      responseNow: () => new Date(nowIso),
    })
    return payload
  }

  it('HTTP 503, timeout, non-JSON, and FinMind 429 leave canonical head/bytes/N untouched; recovery advances; range-mismatch rejects', async () => {
    const gcs = createFakeGcs()
    const sources = goldenSources()
    const realCertificateFor = sources.deps.certificateFor
    let faultMode = 'ok'
    const checkedAt = '2026-09-12T00:00:00.000Z'
    const { benchmarks, verdicts } = makeVerifiedBenchmarks(ECONOMIC_DATES.slice(0, 6), checkedAt)

    sources.deps.certificateFor = async (input) => {
      if (input.code !== '2330' || input.instrumentType !== 'equity') {
        return realCertificateFor(input)
      }
      const compactStart = input.periodStart.replace(/-/gu, '')
      const compactEnd = input.periodEnd.replace(/-/gu, '')
      const emptyTwt49u = JSON.stringify({
        stat: 'OK',
        strDate: faultMode === 'range_mismatch' ? '20260101' : compactStart,
        endDate: faultMode === 'range_mismatch' ? '20260102' : compactEnd,
        fields: twt49uFields,
        data: [],
      })
      const emptyTwtb8u = JSON.stringify({
        stat: 'OK',
        params: { startDate: compactStart, endDate: compactEnd },
        fields: twtb8uFields,
        data: [],
      })
      const fetchImpl = async (url) => {
        const text = String(url)
        if (text.includes('TWT49U')) return new Response(emptyTwt49u, { status: 200 })
        if (text.includes('TWTB8U')) return new Response(emptyTwtb8u, { status: 200 })
        if (text.includes('TWTAUU')) {
          if (faultMode === 'http_503') return new Response('service down', { status: 503 })
          if (faultMode === 'timeout')
            throw new DOMException('request timed out', 'TimeoutError')
          if (faultMode === 'non_json')
            return new Response('<html>maintenance</html>', { status: 200 })
          return new Response('{"stat":"很抱歉，沒有符合條件的資料!"}', { status: 200 })
        }
        return new Response('not found', { status: 404 })
      }
      const queryFinMindDatasetImpl = async () => {
        if (faultMode === 'finmind_429') {
          throw Object.assign(new Error('rate limited'), { status: 429 })
        }
        return { data: [] }
      }
      return buildQuantityActionCertificate({
        ...input,
        fetchImpl,
        queryFinMindDatasetImpl,
        failFastOnUnavailable: true,
        storeOptions: storeOptionsFor(gcs),
      })
    }

    const runCanonical = (targetDate, startedAt) =>
      runPortfolio({
        mode: 'canonical',
        pid: PID,
        targetDate,
        runId: store.runIdFrom(targetDate, startedAt),
        now: () => Date.parse(startedAt),
        storeOptions: storeOptionsFor(gcs),
        sources: sources.deps,
        timers: noTimers,
        onProgress: () => {},
      })

    const seedRun = await runCanonical(ECONOMIC_DATES[0], '2026-09-12T00:00:00.000Z')
    expect(seedRun.outcome).toBe('written')
    const healthy = await runCanonical(ECONOMIC_DATES[4], '2026-09-12T00:05:00.000Z')
    expect(healthy.outcome).toBe('written')
    expect(healthy.stage).toBe('done')

    const beforeApi = await readAlignedDayCount(gcs, {
      benchmarks,
      verdicts,
      nowIso: '2026-09-12T01:00:00.000Z',
    })
    expect(beforeApi.status).toBe('ready')
    expect(beforeApi.index.alignedDayCount).toBe(5)
    const beforeCanonical = snapshotCanonical(gcs)
    const beforePlanKeys = snapshotPlanKeys(gcs)
    const beforeHead = gcs.read(store.headKey('canonical', PID))

    // Same target date fails with each transient error → storage_unavailable, zero data/raw/manifest/head/new-plan mutations, N stays 5.
    // (Only the existing active plan's lease timestamp is refreshed by the runner before the scan.)
    for (const mode of ['http_503', 'timeout', 'non_json', 'finmind_429']) {
      faultMode = mode
      const failed = await runCanonical(ECONOMIC_DATES[4], '2026-09-12T02:00:00.000Z')
      expect(failed.outcome, mode).toBe('storage_unavailable')
      expect(snapshotCanonical(gcs), mode).toEqual(beforeCanonical)
      expect(snapshotPlanKeys(gcs), mode).toEqual(beforePlanKeys)
      expect(gcs.read(store.headKey('canonical', PID)), mode).toEqual(beforeHead)
      const activePlan = gcs.read(beforePlanKeys[0])
      expect(activePlan.status, mode).toBe('active')
      expect(activePlan.abandonReason, mode).toBeNull()
      const afterApi = await readAlignedDayCount(gcs, {
        benchmarks,
        verdicts,
        nowIso: '2026-09-12T02:05:00.000Z',
      })
      expect(afterApi.status, mode).toBe('ready')
      expect(afterApi.index.alignedDayCount, mode).toBe(5)
    }

    // runCron treats supervisor exit code 2 (storage_unavailable) as exit 3 with NO completion receipt.
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'hpi-m2-cron-'))
    const prevLocalDir = process.env.STORAGE_LOCAL_DATA_DIR
    const prevLocalOnly = process.env.PD_STORAGE_LOCAL_ONLY
    const prevEvidenceDir = process.env.HOLDINGS_EVIDENCE_DATA_DIR
    try {
      process.env.STORAGE_LOCAL_DATA_DIR = tmpRoot
      process.env.PD_STORAGE_LOCAL_ONLY = '1'
      process.env.HOLDINGS_EVIDENCE_DATA_DIR = ''
      const cronTarget = '2026-12-11'
      const cronDay = '2026-12-12'
      await writeClosePrices(cronTarget, {
        date: cronTarget,
        asOf: `${cronTarget}T13:30:00+08:00`,
        basis: 'shioaji-raw',
        prices: {
          2330: { close: 1000, previousClose: 990, ts: `${cronTarget}T13:30:00+08:00`, exchange: 'TSE' },
        },
        errors: [],
        meta: {
          source: 'shioaji',
          sourceUniverse: 'active',
          collector: 'fixture',
          collectedAt: `${cronTarget}T14:00:00.000Z`,
          universeCount: 1,
          trackedTotal: 1,
          skippedNonEquity: 0,
          noDataSkips: 0,
          noDataSkipCodes: [],
          diagnostics: 0,
          priceCount: 1,
          errorCount: 0,
          readOnly: { SHIOAJI_READONLY: 'true', SHIOAJI_ALLOW_ORDER: 'false' },
        },
      })
      await sealHoldingsEvidence({
        schemaVersion: 1,
        portfolioId: 'me',
        economicDate: cronTarget,
        rows: [{ code: '2330', qty: '1000' }],
        sourceKind: 'brain',
        sourceSha256: '0'.repeat(64),
        runId: 'm2-test',
        sealedAt: `${cronTarget}T14:00:00.000Z`,
      })
      const runSupervisor = vi.fn(async () => 2)
      const readHead = vi.fn(async () => ({ payload: { latestObservationDate: cronTarget } }))
      const exitCode = await runCron(['holdings-price-index'], {
        now: new Date(`${cronDay}T23:25:00+08:00`),
        execute: (job, ctx) => executeJob(job, { ...ctx, runSupervisor, readHead }),
      })
      expect(exitCode).toBe(3)
      const { existsSync } = await import('node:fs')
      expect(
        existsSync(path.join(tmpRoot, 'cron-runs', 'holdings-price-index', `${cronDay}.json`))
      ).toBe(false)
    } finally {
      if (prevLocalDir === undefined) delete process.env.STORAGE_LOCAL_DATA_DIR
      else process.env.STORAGE_LOCAL_DATA_DIR = prevLocalDir
      if (prevLocalOnly === undefined) delete process.env.PD_STORAGE_LOCAL_ONLY
      else process.env.PD_STORAGE_LOCAL_ONLY = prevLocalOnly
      if (prevEvidenceDir === undefined) delete process.env.HOLDINGS_EVIDENCE_DATA_DIR
      else process.env.HOLDINGS_EVIDENCE_DATA_DIR = prevEvidenceDir
      rmSync(tmpRoot, { recursive: true, force: true })
    }

    // Next trading day recovers → advances canonical head and N reaches 6.
    faultMode = 'ok'
    const recovered = await runCanonical(ECONOMIC_DATES[5], '2026-09-12T03:00:00.000Z')
    expect(recovered.outcome).toBe('written')
    expect(recovered.stage).toBe('done')
    const recoveredApi = await readAlignedDayCount(gcs, {
      benchmarks,
      verdicts,
      nowIso: '2026-09-12T03:05:00.000Z',
    })
    expect(recoveredApi.status).toBe('ready')
    expect(recoveredApi.index.alignedDayCount).toBe(6)

    // Negative control: valid 200 JSON with range-mismatch IS a content error → seals rejected (corporate_action_uncertified).
    faultMode = 'range_mismatch'
    const rejectedRun = await runCanonical(ECONOMIC_DATES[5], '2026-09-12T04:00:00.000Z')
    expect(rejectedRun.outcome).toBe('written')
    const headAfterMismatch = gcs.read(store.headKey('canonical', PID))
    expect(headAfterMismatch.latestRecordKind).toBe('rejected')
    const mismatchApi = await readAlignedDayCount(gcs, {
      benchmarks,
      verdicts,
      nowIso: '2026-09-12T04:05:00.000Z',
    })
    expect(mismatchApi.status).toBe('unavailable')
    expect(mismatchApi.reason).toBe('corporate_action_uncertified')
  })
})
