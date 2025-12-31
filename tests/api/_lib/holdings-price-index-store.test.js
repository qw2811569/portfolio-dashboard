// @ts-check
/**
 * HPI v1 store (PR-HPI-3c): keys and the one anchored key grammar, exact shapes (v26 timestamps, runId
 * grammar, 240 s lease, stored-head field rules), the {pid} policy-mapping gate, remote-only refusal,
 * create-only three-state, head / plan CAS with fencing tokens, AUTHORITATIVE read-backs (a breaker-open
 * cache view is refused), plan identity projection invariance, readback foreign-locator refusal, stale
 * marker listing, run receipts and the §3.1 I/O boundary classification — all through the REAL hybrid
 * store over a fake GCS (generation-0 CAS), never the repo's data/ directory.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hashRecord } from '../../../api/_lib/jcs.js'
import { build } from '../../../api/_lib/holdings-price-index-record.js'
import { __resetGcsBreakerForTest } from '../../../api/_lib/hybrid-store.js'
import {
  HPI_KEYSPACES,
  HPI_KEY_INVALID,
  HPI_PAYLOAD_INVALID,
  HPI_PLAN_TRANSITION_INVALID,
  HPI_PORTFOLIO_NOT_SCOPED,
  HPI_READBACK_MISMATCH,
  HPI_READBACK_NOT_AUTHORITATIVE,
  HPI_STORE_NOT_REMOTE,
  LEASE_MS,
  OUTCOME_CLASSES,
  STORAGE_UNAVAILABLE,
  __resetHoldingsPriceIndexStoresForTest,
  assertHead,
  assertPipeline,
  assertPlan,
  assertPlanTransition,
  assertRunReceipt,
  assertStaleMarker,
  assertStoredPayload,
  casPlan,
  classifyStorageError,
  conflictKey,
  createConflict,
  createHoldingsPriceIndexStore,
  createObservation,
  createPipeline,
  createPlan,
  createRunReceipt,
  createStaleMarker,
  headKey,
  listStaleMarkers,
  observationKey,
  parseKey,
  parseRunId,
  pipelineKey,
  planHashOf,
  planIdentityProjection,
  planKey,
  readHead,
  readObservation,
  readPipeline,
  readPlan,
  readStaleMarker,
  runIdFrom,
  runKey,
  staleKey,
  virtualHead,
  writeHead,
} from '../../../api/_lib/holdings-price-index-store.js'

const GCS_POLICY = { primary: 'gcs', shadowRead: false, shadowWrite: false }
const SHA = 'ab'.repeat(32)
const SHA2 = 'cd'.repeat(32)
const NOW = '2026-09-11T00:00:00.000Z'
const LEASE = '2026-09-11T00:04:00.000Z' // NOW + 240 s
const RUN_ID = '2026-06-02-2026-09-11T000000000Z' // runIdFrom('2026-06-02', NOW)
const linkFixture = JSON.parse(readFileSync(path.join(process.cwd(), 'tests/fixtures/hpi/golden-link-v1.json'), 'utf8'))
const seedFixture = JSON.parse(readFileSync(path.join(process.cwd(), 'tests/fixtures/hpi/golden-seed-v1.json'), 'utf8'))

/** the test's policy mapping: golden / other are scoped, everything else is not */
const resolvePolicyIdImpl = vi.fn((pid) => ({ golden: 'policy-golden', other: 'policy-other' })[pid] ?? null)

function createFakeGcs() {
  /** @type {Map<string, { body: string, generation: number }>} */
  const objects = new Map()
  let nextGeneration = 1000
  const state = { readFailure: /** @type {Error | null} */ (null), generationOverride: /** @type {unknown} */ (undefined) }
  return {
    objects,
    state,
    gcsWriteIfGenerationImpl: vi.fn(async (_bucket, key, body, expectedGeneration) => {
      const existing = objects.get(key)
      const current = existing ? existing.generation : 0
      if (Number(expectedGeneration) !== current) {
        const error = new Error(`precondition failed for ${key}: expected ${expectedGeneration}, have ${current}`)
        // @ts-ignore
        error.code = 412
        throw error
      }
      nextGeneration += 1
      objects.set(key, { body: String(body), generation: nextGeneration })
      return { generation: nextGeneration }
    }),
    gcsReadWithVersionImpl: vi.fn(async (_bucket, key) => {
      if (state.readFailure) throw state.readFailure
      const existing = objects.get(key)
      if (!existing) return null
      return { body: Buffer.from(existing.body), generation: state.generationOverride !== undefined ? state.generationOverride : existing.generation }
    }),
    gcsListPrefixImpl: vi.fn(async (_bucket, prefix) => ({ items: [...objects.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key, pathname: key })), cursor: null, nextCursor: null })),
    /** five transient read failures open the hybrid store's GCS read breaker; reads then serve the local cache view */
    async openReadBreaker(store, key, options) {
      state.readFailure = Object.assign(new Error('ECONNRESET: socket hang up'), { code: 'ECONNRESET' })
      for (let i = 0; i < 5; i += 1) await expect(store.readWithVersion(key, options)).rejects.toMatchObject({ code: 'ECONNRESET' })
      state.readFailure = null
      this.gcsReadWithVersionImpl.mockClear()
    },
  }
}
const options = (gcs, extra = {}) => ({ storagePolicyOverride: GCS_POLICY, resolvePolicyIdImpl, gcsWriteIfGenerationImpl: gcs.gcsWriteIfGenerationImpl, gcsReadWithVersionImpl: gcs.gcsReadWithVersionImpl, gcsListPrefixImpl: gcs.gcsListPrefixImpl, ...extra })

const basePlan = (over = {}) => {
  const plan = { planHash: '', portfolioId: 'golden', pipelineStartDate: '2026-06-01', calcVersion: 'hpi-v1', policyHash: SHA, revisionOf: null, supersedes: null, status: 'active', abandonReason: null, leaseOwner: RUN_ID, leaseExpiresAt: LEASE, createdAt: NOW, updatedAt: NOW, ...over }
  plan.planHash = planHashOf(plan)
  return plan
}
/** a STORED head: exists only after the first observation, so the latest fields are set */
const baseHead = (over = {}) => ({ planHash: SHA, latestObservationDate: '2026-06-02', latestRecordKind: 'candidate', latestRecordHash: SHA2, seriesId: 'a'.repeat(16), seriesStartDate: '2026-06-01', previousSeriesCount: 0, stalePending: false, updatedAt: NOW, ...over })
const basePipeline = (over = {}) => ({ pipelineStartDate: '2026-06-01', createdAt: NOW, createdByRunId: RUN_ID, ...over })
const HEAD_STORED = { planHash: SHA, versionToken: '7', latestObservationDate: '2026-06-02', latestRecordHash: SHA }
const BASIS = { planHash: SHA, versionToken: '6' }
const dateRow = (over = {}) => ({ observationDate: '2026-06-01', stage: 'written', kind: 'candidate', recordHash: SHA, detail: null, planHash: SHA, basis: BASIS, ...over })
const portfolioRow = (over = {}) => ({ portfolioId: 'golden', outcome: 'written', outcomeClass: 0, stage: 'done', detail: null, headObserved: true, head: HEAD_STORED, headReadback: 'verified', basisHead: BASIS, repair: { scan: 'complete', actions: [], cleanupClass: 0 }, dates: [dateRow()], ...over })
/** a portfolio entry that ended before any head was observed (pipeline prerequisite) */
const noHeadRow = (over = {}) => portfolioRow({ outcome: 'prerequisite_missing', outcomeClass: 2, stage: 'pipeline', detail: 'store not remote', headObserved: false, head: null, headReadback: 'not_attempted', basisHead: null, repair: null, dates: [], ...over })
const fence = { headPlanHash: SHA, versionTokenAtRead1: '7', versionTokenAtRead3: '7' }
const receipt = (over = {}) => ({ schemaVersion: 1, runId: RUN_ID, mode: 'shadow', targetDate: '2026-06-02', startedAt: NOW, finishedAt: NOW, exitCode: 0, portfolios: [portfolioRow()], ...over })

function useIsolatedStore() {
  let dataDir = ''
  beforeEach(() => {
    dataDir = mkdtempSync(path.join(os.tmpdir(), 'hpi-store-'))
    process.env.STORAGE_LOCAL_DATA_DIR = dataDir
    process.env.GCS_BUCKET_PRIVATE = 'jcv-test-private'
    __resetHoldingsPriceIndexStoresForTest()
    __resetGcsBreakerForTest()
    resolvePolicyIdImpl.mockClear()
  })
  afterEach(() => {
    delete process.env.STORAGE_LOCAL_DATA_DIR
    delete process.env.GCS_BUCKET_PRIVATE
    rmSync(dataDir, { recursive: true, force: true })
    __resetHoldingsPriceIndexStoresForTest()
    __resetGcsBreakerForTest()
  })
  return () => dataDir
}

describe('holdings-price-index-store · keys, grammar and refusals', () => {
  const dataDir = useIsolatedStore()

  it('two keyspaces with the same layout under portfolios/{pid}/; pid must be a storage key; runId has one grammar', () => {
    expect(HPI_KEYSPACES.shadow).toMatchObject({ keyspaceId: 'holdings_price_index_shadow', envPrefix: 'HOLDINGS_PRICE_INDEX_SHADOW', root: 'holdings-price-index-shadow' })
    expect(HPI_KEYSPACES.canonical).toMatchObject({ keyspaceId: 'holdings_price_index', envPrefix: 'HOLDINGS_PRICE_INDEX', root: 'holdings-price-index' })
    expect(pipelineKey('shadow', 'golden')).toBe('holdings-price-index-shadow/portfolios/golden/pipeline.json')
    expect(headKey('canonical', 'golden')).toBe('holdings-price-index/portfolios/golden/heads/current.json')
    expect(planKey('shadow', 'golden', SHA)).toBe(`holdings-price-index-shadow/portfolios/golden/generations/${SHA}/plan.json`)
    expect(observationKey('shadow', 'golden', SHA, '2026-06-02')).toBe(`holdings-price-index-shadow/portfolios/golden/generations/${SHA}/observations/2026-06-02.json`)
    expect(conflictKey('shadow', 'golden', SHA, '2026-06-02', SHA2)).toBe(`holdings-price-index-shadow/portfolios/golden/generations/${SHA}/conflicts/2026-06-02/${SHA2}.json`)
    expect(staleKey('shadow', 'golden', SHA, '2026-06-02', SHA2, 3)).toBe(`holdings-price-index-shadow/portfolios/golden/generations/${SHA}/stale/2026-06-02-${SHA2}-3.json`)
    expect(runKey('shadow', 'golden', RUN_ID)).toBe(`holdings-price-index-shadow/portfolios/golden/runs/${RUN_ID}.json`)
    for (const pid of ['a/b', '..', 'a..b', '', '/x', '.hidden', 'x y']) expect(() => pipelineKey('shadow', pid), pid).toThrow(expect.objectContaining({ code: HPI_KEY_INVALID }))
    expect(() => planKey('shadow', 'golden', 'nothex')).toThrow(expect.objectContaining({ code: HPI_KEY_INVALID }))
    expect(() => observationKey('shadow', 'golden', SHA, '2026-02-30')).toThrow(expect.objectContaining({ code: HPI_KEY_INVALID }))
    expect(() => staleKey('shadow', 'golden', SHA, '2026-06-02', SHA2, 0)).toThrow(expect.objectContaining({ code: HPI_KEY_INVALID }))
    expect(() => staleKey('shadow', 'golden', SHA, '2026-06-02', SHA2, 2 ** 53)).toThrow(expect.objectContaining({ code: HPI_KEY_INVALID }))
    expect(() => runKey('shadow', 'golden', 'run-1')).toThrow(expect.objectContaining({ code: HPI_KEY_INVALID }))
    expect(() => runKey('shadow', 'golden', '2026-06-02-2026-09-11T00:00:00.000Z')).toThrow(expect.objectContaining({ code: HPI_KEY_INVALID })) // punctuation not stripped
    expect(() => pipelineKey('live', 'golden')).toThrow(expect.objectContaining({ code: HPI_KEY_INVALID }))
    // runId grammar: {targetDate}-{startedAt without : and .}, round-trips, refuses non-canonical instants
    expect(runIdFrom('2026-06-02', NOW)).toBe(RUN_ID)
    expect(parseRunId(RUN_ID)).toEqual({ targetDate: '2026-06-02', startedAt: NOW })
    expect(parseRunId('2026-02-30-2026-09-11T000000000Z')).toBeNull()
    expect(parseRunId('2026-06-02-2026-09-11T250000000Z')).toBeNull() // hour 25 is not an instant
    expect(() => runIdFrom('2026-06-02', '2026-09-11T00:00:00Z')).toThrow(expect.objectContaining({ code: HPI_KEY_INVALID })) // not toISOString bytes
  })

  it('parseKey is the one anchored grammar: every builder output parses back to its locator; near-misses are null', () => {
    expect(parseKey(pipelineKey('shadow', 'golden'))).toEqual({ mode: 'shadow', pid: 'golden', kind: 'pipeline' })
    expect(parseKey(headKey('canonical', 'golden'))).toEqual({ mode: 'canonical', pid: 'golden', kind: 'head' })
    expect(parseKey(planKey('shadow', 'golden', SHA))).toEqual({ mode: 'shadow', pid: 'golden', kind: 'plan', planHash: SHA })
    expect(parseKey(observationKey('shadow', 'golden', SHA, '2026-06-02'))).toEqual({ mode: 'shadow', pid: 'golden', kind: 'observation', planHash: SHA, economicDate: '2026-06-02' })
    expect(parseKey(conflictKey('shadow', 'golden', SHA, '2026-06-02', SHA2))).toEqual({ mode: 'shadow', pid: 'golden', kind: 'conflict', planHash: SHA, economicDate: '2026-06-02', inputHash: SHA2 })
    expect(parseKey(staleKey('shadow', 'golden', SHA, '2026-06-02', SHA2, 3))).toEqual({ mode: 'shadow', pid: 'golden', kind: 'stale', planHash: SHA, rootObservationDate: '2026-06-02', scanDigest: SHA2, attempt: 3 })
    expect(parseKey(runKey('shadow', 'golden', RUN_ID))).toEqual({ mode: 'shadow', pid: 'golden', kind: 'run', runId: RUN_ID })
    for (const near of [
      `holdings-price-index-shadow/portfolios/golden/generations/${SHA}/stale/2026-02-30-${SHA2}-1.json`, // not a calendar date
      `holdings-price-index-shadow/portfolios/golden/generations/${SHA}/stale/2026-06-02-${SHA2}-0.json`, // attempt 0
      `holdings-price-index-shadow/portfolios/golden/generations/${SHA}/stale/x/2026-06-02-${SHA2}-1.json`, // not a direct child
      `holdings-price-index-shadow/portfolios/golden/generations/${SHA}/observations/2026-06-02.json.bak`,
      `holdings-price-index-shadow/portfolios/golden/runs/run-1.json`,
      `holdings-price-index-shadow/portfolios/../golden/pipeline.json`,
      `holdings-price-index-shadow/portfolios/.golden/pipeline.json`,
      `holdings-price-index-shadow/portfolios/golden/other.json`,
      `xholdings-price-index-shadow/portfolios/golden/pipeline.json`,
      `holdings-price-index-live/portfolios/golden/pipeline.json`,
    ]) expect(parseKey(near), near).toBeNull()
  })

  it('refuses a non-remote authority and any configured primary other than gcs, at construction and at call time', () => {
    expect(() => createHoldingsPriceIndexStore('shadow', { authoritySource: 'local' })).toThrow(expect.objectContaining({ code: HPI_STORE_NOT_REMOTE }))
    expect(() => createHoldingsPriceIndexStore('canonical', { env: { STORAGE_PRIMARY_HOLDINGS_PRICE_INDEX: 'vercel' } })).toThrow(expect.objectContaining({ code: HPI_STORE_NOT_REMOTE }))
    expect(() => createHoldingsPriceIndexStore('shadow', { env: { STORAGE_PRIMARY_HOLDINGS_PRICE_INDEX_SHADOW: 'local' } })).toThrow(expect.objectContaining({ code: HPI_STORE_NOT_REMOTE }))
    const gcs = createFakeGcs()
    return expect(readHead('shadow', 'golden', options(gcs, { storagePolicyOverride: { primary: 'local', shadowRead: false, shadowWrite: false } }))).rejects.toMatchObject({ code: HPI_STORE_NOT_REMOTE })
  })

  it('{pid} gate: a storage key that maps to no policy id is refused before any I/O; the default resolver is the real portfolio-policy mapping', async () => {
    const gcs = createFakeGcs()
    await expect(readHead('shadow', 'unmapped', options(gcs))).rejects.toMatchObject({ code: HPI_PORTFOLIO_NOT_SCOPED })
    await expect(createPipeline('shadow', 'unmapped', basePipeline(), options(gcs))).rejects.toMatchObject({ code: HPI_PORTFOLIO_NOT_SCOPED })
    await expect(listStaleMarkers('shadow', 'unmapped', SHA, options(gcs))).rejects.toMatchObject({ code: HPI_PORTFOLIO_NOT_SCOPED })
    expect(resolvePolicyIdImpl).toHaveBeenCalledWith('unmapped')
    expect(gcs.gcsReadWithVersionImpl).not.toHaveBeenCalled()
    expect(gcs.gcsWriteIfGenerationImpl).not.toHaveBeenCalled()
    expect(gcs.gcsListPrefixImpl).not.toHaveBeenCalled()
    // without an injected resolver the real mapping decides: `golden` is not a metric storage key, `9990` is
    const { resolvePolicyIdImpl: _drop, ...real } = options(gcs)
    await expect(readHead('shadow', 'golden', real)).rejects.toMatchObject({ code: HPI_PORTFOLIO_NOT_SCOPED })
    expect(await readHead('shadow', '9990', real)).toEqual({ payload: null, versionToken: null })
    expect(gcs.gcsReadWithVersionImpl).toHaveBeenCalledTimes(1)
  })

  it('the factory passes the keyspace, env prefix, gcs fallback, remote authority and the payload validator to the hybrid store; the local mirror path carries the root once', () => {
    const impl = vi.fn(() => ({ marker: true }))
    const store = createHoldingsPriceIndexStore('canonical', { env: {}, createHybridStoreImpl: impl })
    expect(store).toEqual({ marker: true })
    expect(impl).toHaveBeenCalledTimes(1)
    const config = impl.mock.calls[0][0]
    expect(config).toMatchObject({ keyspaceId: 'holdings_price_index', envPrefix: 'HOLDINGS_PRICE_INDEX', storagePolicyFallback: 'gcs', authoritySource: 'remote', bucketClass: 'private', promoteOnFallback: false })
    expect(config.assertPayload).toBe(assertStoredPayload)
    expect(config.localPath(pipelineKey('canonical', 'golden'))).toBe(path.join(dataDir(), 'holdings-price-index', 'portfolios', 'golden', 'pipeline.json'))
    expect(config.localPath(pipelineKey('shadow', 'golden'))).toBe(path.join(dataDir(), 'holdings-price-index-shadow', 'portfolios', 'golden', 'pipeline.json'))
  })
})

describe('holdings-price-index-store · create-only, CAS and authoritative readback over the real hybrid store', () => {
  const dataDir = useIsolatedStore()

  it('pipeline.json: created once; the same bytes again are `exists`; different bytes are `conflict` and the stored bytes stay; createdByRunId is a runId', async () => {
    const gcs = createFakeGcs()
    const pipeline = basePipeline()
    expect(await createPipeline('shadow', 'golden', pipeline, options(gcs))).toMatchObject({ outcome: 'created', key: pipelineKey('shadow', 'golden') })
    expect(await createPipeline('shadow', 'golden', { ...pipeline }, options(gcs))).toMatchObject({ outcome: 'exists' })
    const conflict = await createPipeline('shadow', 'golden', basePipeline({ pipelineStartDate: '2026-06-02' }), options(gcs))
    expect(conflict).toMatchObject({ outcome: 'conflict', payload: pipeline })
    expect((await readPipeline('shadow', 'golden', options(gcs))).payload).toEqual(pipeline)
    expect(gcs.gcsWriteIfGenerationImpl.mock.calls.map((call) => call[3])).toEqual([0, 0, 0]) // every attempt was a generation-0 create
    expect((await readPipeline('canonical', 'golden', options(gcs))).payload).toBeNull() // keyspaces are separate
    for (const bad of [{ ...pipeline, extra: 1 }, basePipeline({ createdByRunId: 'run-a' }), basePipeline({ createdAt: '2026-09-11T00:00:00Z' }), basePipeline({ pipelineStartDate: '2026-02-30' })]) {
      expect(() => assertPipeline(bad)).toThrow(expect.objectContaining({ code: HPI_PAYLOAD_INVALID }))
    }
    await expect(createPipeline('shadow', 'golden', { ...pipeline, extra: 1 }, options(gcs))).rejects.toMatchObject({ code: HPI_PAYLOAD_INVALID })
  })

  it('head: absent → virtual head; create with a null token; CAS with the returned token; a stale token is a version conflict; the stored shape is exact and complete', async () => {
    const gcs = createFakeGcs()
    expect(await readHead('shadow', 'golden', options(gcs))).toEqual({ payload: null, versionToken: null })
    expect(virtualHead(SHA)).toEqual({ planHash: SHA, latestObservationDate: null, latestRecordKind: null, latestRecordHash: null, seriesId: null, seriesStartDate: null, previousSeriesCount: 0, stalePending: false })
    await expect(writeHead('shadow', 'golden', { ...virtualHead(SHA), updatedAt: NOW }, null, options(gcs))).rejects.toMatchObject({ code: HPI_PAYLOAD_INVALID }) // a virtual head is never stored
    const first = await writeHead('shadow', 'golden', baseHead(), null, options(gcs))
    expect(first.versionToken).toBeTruthy()
    await expect(writeHead('shadow', 'golden', baseHead(), null, options(gcs))).rejects.toMatchObject({ code: 'VERSION_CONFLICT' }) // create collides with an existing head
    const read = await readHead('shadow', 'golden', options(gcs))
    expect(read.payload).toEqual(baseHead())
    const next = baseHead({ latestObservationDate: '2026-06-03', latestRecordHash: SHA, updatedAt: '2026-09-12T00:00:00.000Z' })
    const second = await writeHead('shadow', 'golden', next, read.versionToken, options(gcs))
    expect(second.versionToken).not.toBe(read.versionToken)
    await expect(writeHead('shadow', 'golden', next, read.versionToken, options(gcs))).rejects.toMatchObject({ code: 'VERSION_CONFLICT' }) // stale token
    expect((await readHead('shadow', 'golden', options(gcs))).payload).toEqual(next)
    expect(assertHead(baseHead({ latestRecordKind: 'rejected', seriesId: null, seriesStartDate: null })).seriesId).toBeNull() // a rejected latest may carry no series
    for (const [why, bad] of [
      ['latest fields null', baseHead({ latestObservationDate: null, latestRecordKind: null, latestRecordHash: null })],
      ['candidate without a series', baseHead({ seriesId: null, seriesStartDate: null })],
      ['seriesId without its start', baseHead({ seriesStartDate: null })],
      ['series starts after the latest observation', baseHead({ seriesStartDate: '2026-06-03' })],
      ['kind outside the enum', baseHead({ latestRecordKind: 'tombstone' })],
      ['updatedAt not toISOString bytes', baseHead({ updatedAt: '2026-09-11T00:00:00Z' })],
      ['negative previousSeriesCount', baseHead({ previousSeriesCount: -1 })],
      ['stalePending not boolean', baseHead({ stalePending: 'no' })],
      ['extra key', { ...baseHead(), extra: 1 }],
    ]) expect(() => assertHead(bad), why).toThrow(expect.objectContaining({ code: HPI_PAYLOAD_INVALID }))
  })

  it('plan identity projection: status / lease / timestamps / abandonReason / previousSeriesCount do not change the hash; policyHash, calcVersion, revisionOf, supersedes.oldPlanHash do', () => {
    const plan = basePlan()
    expect(planIdentityProjection(plan)).toEqual({ hashSchema: 'hpi-plan-v1', calcVersion: 'hpi-v1', policyHash: SHA, portfolioId: 'golden', pipelineStartDate: '2026-06-01', revisionOf: null, supersedes: null })
    expect(plan.planHash).toBe(hashRecord(planIdentityProjection(plan)))
    for (const same of [{ status: 'done' }, { leaseOwner: 'x', leaseExpiresAt: '2026-09-12T00:00:00.000Z' }, { updatedAt: '2026-09-12T00:00:00.000Z' }, { status: 'abandoned', abandonReason: 'evidence_changed_mid_rebuild' }]) {
      expect(planHashOf({ ...plan, ...same }), JSON.stringify(same)).toBe(plan.planHash)
    }
    const upgraded = basePlan({ supersedes: { oldPlanHash: plan.planHash, previousSeriesCount: 3 } })
    expect(planHashOf({ ...upgraded, supersedes: { ...upgraded.supersedes, previousSeriesCount: 9 } })).toBe(upgraded.planHash)
    for (const different of [{ policyHash: SHA2 }, { calcVersion: 'hpi-v2' }, { pipelineStartDate: '2026-06-02' }, { portfolioId: 'other' }, { revisionOf: { oldPlanHash: SHA2, rootObservationDate: '2026-06-05', scanDigest: SHA, attempt: 1 } }, { supersedes: { oldPlanHash: SHA2, previousSeriesCount: 0 } }]) {
      expect(planHashOf({ ...plan, ...different }), JSON.stringify(different)).not.toBe(plan.planHash)
    }
    expect(() => assertPlan({ ...plan, planHash: SHA2 })).toThrow(expect.objectContaining({ code: HPI_PAYLOAD_INVALID }))
    expect(() => assertPlan(basePlan({ revisionOf: { oldPlanHash: SHA2, rootObservationDate: '2026-06-05', scanDigest: SHA, attempt: 1 }, supersedes: { oldPlanHash: SHA2, previousSeriesCount: 0 } }))).toThrow(/cannot be both a revision and a version upgrade/u)
    expect(() => assertPlan(basePlan({ status: 'abandoned' }))).toThrow(/abandonReason must be set/u)
    expect(() => assertPlan(basePlan({ abandonReason: 'evidence_changed_mid_rebuild' }))).toThrow(/abandonReason must be set/u)
  })

  it('plan shape (v26): leaseOwner is a runId; an active lease expires exactly 240 s after updatedAt; timestamps are toISOString bytes', () => {
    expect(LEASE_MS).toBe(240_000)
    for (const [why, bad] of [
      ['leaseOwner not a runId', basePlan({ leaseOwner: 'run-a' })],
      ['lease 239 s', basePlan({ leaseExpiresAt: '2026-09-11T00:03:59.000Z' })],
      ['lease 241 s', basePlan({ leaseExpiresAt: '2026-09-11T00:04:01.000Z' })],
      ['lease anchored on createdAt, not updatedAt', basePlan({ updatedAt: '2026-09-11T00:01:00.000Z' })],
      ['updatedAt before createdAt', basePlan({ createdAt: '2026-09-11T00:01:00.000Z', leaseExpiresAt: LEASE })],
      ['createdAt not toISOString bytes', basePlan({ createdAt: '2026-09-11T00:00:00Z' })],
      ['createdAt is not a real instant (Feb 30 round-trips to Mar 2)', basePlan({ createdAt: '2026-02-30T00:00:00.000Z', updatedAt: '2026-03-02T00:00:00.000Z', leaseExpiresAt: '2026-03-02T00:04:00.000Z' })],
      ['leaseExpiresAt with an offset', basePlan({ leaseExpiresAt: '2026-09-11T08:04:00.000+08:00' })],
      ['revisionOf attempt 0', basePlan({ revisionOf: { oldPlanHash: SHA2, rootObservationDate: '2026-06-05', scanDigest: SHA, attempt: 0 } })],
      ['supersedes without previousSeriesCount', basePlan({ supersedes: { oldPlanHash: SHA2 } })],
    ]) expect(() => assertPlan(bad), why).toThrow(expect.objectContaining({ code: HPI_PAYLOAD_INVALID }))
    // a terminal plan keeps whatever lease it had; only an active plan is bound to exactly 240 s
    expect(assertPlan(basePlan({ status: 'done', updatedAt: '2026-09-11T00:10:00.000Z' })).status).toBe('done')
    expect(assertPlan(basePlan({ updatedAt: '2026-09-11T00:01:00.000Z', leaseExpiresAt: '2026-09-11T00:05:00.000Z' })).leaseExpiresAt).toBe('2026-09-11T00:05:00.000Z')
  })

  it('plan: create-only under its own hash, readback refuses a plan filed under another pid or another hash, transitions are the §3.5 four only', async () => {
    const gcs = createFakeGcs()
    const plan = basePlan()
    expect(await createPlan('shadow', 'golden', plan, options(gcs))).toMatchObject({ outcome: 'created' })
    expect(await createPlan('shadow', 'golden', plan, options(gcs))).toMatchObject({ outcome: 'exists' })
    await expect(createPlan('shadow', 'golden', basePlan({ status: 'done' }), options(gcs))).rejects.toMatchObject({ code: HPI_PLAN_TRANSITION_INVALID })
    await expect(createPlan('shadow', 'other', plan, options(gcs))).rejects.toMatchObject({ code: HPI_READBACK_MISMATCH }) // plan says golden, key says other
    const read = await readPlan('shadow', 'golden', plan.planHash, options(gcs))
    expect(read.payload).toEqual(plan)
    // a plan stored under a foreign locator is not that locator's plan
    gcs.objects.set(planKey('shadow', 'other', plan.planHash), { body: JSON.stringify(plan), generation: 5 })
    await expect(readPlan('shadow', 'other', plan.planHash, options(gcs))).rejects.toMatchObject({ code: HPI_READBACK_MISMATCH })
    gcs.objects.set(planKey('shadow', 'golden', SHA2), { body: JSON.stringify(plan), generation: 6 })
    await expect(readPlan('shadow', 'golden', SHA2, options(gcs))).rejects.toMatchObject({ code: HPI_READBACK_MISMATCH })
    // transitions
    const renewed = { ...plan, leaseExpiresAt: '2026-09-11T00:05:00.000Z', updatedAt: '2026-09-11T00:01:00.000Z' }
    const token1 = (await casPlan('shadow', 'golden', plan, renewed, read.versionToken, options(gcs))).versionToken
    await expect(casPlan('shadow', 'golden', plan, renewed, read.versionToken, options(gcs))).rejects.toMatchObject({ code: 'VERSION_CONFLICT' }) // fencing token invalidated
    const done = { ...renewed, status: 'done', updatedAt: '2026-09-11T00:02:00.000Z' }
    await casPlan('shadow', 'golden', renewed, done, token1, options(gcs))
    expect((await readPlan('shadow', 'golden', plan.planHash, options(gcs))).payload.status).toBe('done')
    expect(() => assertPlanTransition(done, { ...done, status: 'active', leaseExpiresAt: '2026-09-11T00:06:00.000Z' })).toThrow(expect.objectContaining({ code: HPI_PLAN_TRANSITION_INVALID })) // terminal (the shape itself is valid)
    expect(() => assertPlanTransition(plan, { ...plan, createdAt: '2026-09-10T00:00:00.000Z' })).toThrow(/createdAt is immutable/u)
    expect(() => assertPlanTransition(plan, basePlan({ policyHash: SHA2 }))).toThrow(/keep the plan identity/u)
    expect(() => assertPlanTransition(renewed, { ...renewed, updatedAt: NOW, leaseExpiresAt: LEASE })).toThrow(/updatedAt must not move backwards/u)
    const upgraded = basePlan({ supersedes: { oldPlanHash: SHA2, previousSeriesCount: 3 } })
    expect(() => assertPlanTransition(upgraded, { ...upgraded, supersedes: { oldPlanHash: SHA2, previousSeriesCount: 4 } })).toThrow(/supersedes \/ revisionOf/u)
    expect(assertPlanTransition(plan, { ...plan, status: 'abandoned', abandonReason: 'superseded_by_version_upgrade' }).status).toBe('abandoned')
    // takeover: another owner may take an active plan only once the held lease has expired at its own clock
    const taker = '2026-06-02-2026-09-11T000500000Z'
    expect(() => assertPlanTransition(plan, { ...plan, leaseOwner: taker, updatedAt: '2026-09-11T00:03:59.000Z', leaseExpiresAt: '2026-09-11T00:07:59.000Z' })).toThrow(/has not expired/u)
    expect(() => assertPlanTransition(plan, { ...plan, leaseOwner: taker, updatedAt: LEASE, leaseExpiresAt: '2026-09-11T00:08:00.000Z' })).toThrow(/has not expired/u) // expires AT 00:04:00 is not yet expired
    expect(assertPlanTransition(plan, { ...plan, leaseOwner: taker, updatedAt: '2026-09-11T00:04:00.001Z', leaseExpiresAt: '2026-09-11T00:08:00.001Z' }).leaseOwner).toBe(taker)
    expect(assertPlanTransition(plan, { ...plan, leaseOwner: taker, status: 'done', updatedAt: '2026-09-11T00:01:00.000Z' }).status).toBe('done') // a terminal write by the runner that owns the token is not a takeover of an active lease
    expect(() => assertPlanTransition(plan, { ...plan, status: 'abandoned' })).toThrow(expect.objectContaining({ code: HPI_PAYLOAD_INVALID }))
  })

  it('casPlan binds the caller\'s `previous` to the bytes stored under its token: a token proves a generation, not the bytes the caller claims to hold', async () => {
    const gcs = createFakeGcs()
    const plan = basePlan()
    await createPlan('shadow', 'golden', plan, options(gcs))
    const { versionToken } = await readPlan('shadow', 'golden', plan.planHash, options(gcs))
    const renewed = { ...plan, leaseExpiresAt: '2026-09-11T00:05:00.000Z', updatedAt: '2026-09-11T00:01:00.000Z' }
    // (a) the caller holds the right token but a wrong `previous` (e.g. its own stale copy with another lease owner)
    const claimed = { ...plan, leaseOwner: '2026-06-02-2026-09-11T000000001Z' }
    gcs.gcsWriteIfGenerationImpl.mockClear()
    await expect(casPlan('shadow', 'golden', claimed, renewed, versionToken, options(gcs))).rejects.toMatchObject({ code: HPI_PLAN_TRANSITION_INVALID })
    expect(gcs.gcsWriteIfGenerationImpl).not.toHaveBeenCalled() // refused before any write
    // (b) the transition is checked against the STORED plan, not the claimed one: stored is done → no transition
    const doneToken = (await casPlan('shadow', 'golden', plan, { ...plan, status: 'done', updatedAt: '2026-09-11T00:01:00.000Z' }, versionToken, options(gcs))).versionToken
    const storedDone = (await readPlan('shadow', 'golden', plan.planHash, options(gcs))).payload
    await expect(casPlan('shadow', 'golden', storedDone, { ...storedDone, updatedAt: '2026-09-11T00:02:00.000Z' }, doneToken, options(gcs))).rejects.toMatchObject({ code: HPI_PLAN_TRANSITION_INVALID })
    // (c) Codex R2 replay: stored is done, the caller holds the real token and claims an active previous → refused, generation unchanged
    const before = (await readPlan('shadow', 'golden', plan.planHash, options(gcs))).versionToken
    await expect(casPlan('shadow', 'golden', { ...storedDone, status: 'active', abandonReason: null, leaseExpiresAt: '2026-09-11T00:05:00.000Z' }, { ...storedDone, status: 'active', abandonReason: null, updatedAt: '2026-09-11T00:02:00.000Z', leaseExpiresAt: '2026-09-11T00:06:00.000Z' }, doneToken, options(gcs))).rejects.toMatchObject({ code: HPI_PLAN_TRANSITION_INVALID })
    expect((await readPlan('shadow', 'golden', plan.planHash, options(gcs))).versionToken).toBe(before)
    // (d) a version-upgrade plan's carried lineage cannot be rewritten under a real token
    const upgraded = basePlan({ policyHash: SHA2, supersedes: { oldPlanHash: plan.planHash, previousSeriesCount: 3 } })
    await createPlan('shadow', 'golden', upgraded, options(gcs))
    const upgradedToken = (await readPlan('shadow', 'golden', upgraded.planHash, options(gcs))).versionToken
    const forged = { ...upgraded, supersedes: { ...upgraded.supersedes, previousSeriesCount: 999 } }
    await expect(casPlan('shadow', 'golden', forged, { ...forged, updatedAt: '2026-09-11T00:01:00.000Z', leaseExpiresAt: '2026-09-11T00:05:00.000Z' }, upgradedToken, options(gcs))).rejects.toMatchObject({ code: HPI_PLAN_TRANSITION_INVALID })
    await expect(casPlan('shadow', 'golden', upgraded, { ...forged, updatedAt: '2026-09-11T00:01:00.000Z', leaseExpiresAt: '2026-09-11T00:05:00.000Z' }, upgradedToken, options(gcs))).rejects.toMatchObject({ code: HPI_PLAN_TRANSITION_INVALID })
    expect((await readPlan('shadow', 'golden', upgraded.planHash, options(gcs))).payload.supersedes.previousSeriesCount).toBe(3)
    // (e) a plan that does not exist cannot be transitioned
    const other = basePlan({ policyHash: SHA2 })
    await expect(casPlan('shadow', 'golden', other, { ...other, status: 'done' }, '1', options(gcs))).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
    expect(gcs.gcsWriteIfGenerationImpl.mock.calls.length).toBe(2) // only the done transition and the upgraded create wrote
  })

  it('a breaker-open read serves the local cache view with a `local:` token; the store refuses to decide on it (plain read, plan CAS, collision read-back) and classifies the refusal as storage_unavailable', async () => {
    const gcs = createFakeGcs()
    const plan = basePlan()
    await createPlan('shadow', 'golden', plan, options(gcs))
    const authoritative = await readPlan('shadow', 'golden', plan.planHash, options(gcs))
    expect(authoritative.versionToken).toMatch(/^\d+$/u)
    const key = planKey('shadow', 'golden', plan.planHash)
    expect(existsSync(path.join(dataDir(), key))).toBe(true) // the hybrid store mirrored the plan locally
    const store = createHoldingsPriceIndexStore('shadow')
    await gcs.openReadBreaker(store, key, options(gcs))
    const degraded = await store.readWithVersion(key, options(gcs))
    expect(degraded.versionToken).toMatch(/^local:/u) // the hybrid store's degraded cache view
    expect(gcs.gcsReadWithVersionImpl).not.toHaveBeenCalled()
    const unavailable = expect.objectContaining({ code: HPI_READBACK_NOT_AUTHORITATIVE })
    await expect(readPlan('shadow', 'golden', plan.planHash, options(gcs, { store }))).rejects.toEqual(unavailable)
    const renewed = { ...plan, leaseExpiresAt: '2026-09-11T00:05:00.000Z', updatedAt: '2026-09-11T00:01:00.000Z' }
    gcs.gcsWriteIfGenerationImpl.mockClear()
    await expect(casPlan('shadow', 'golden', plan, renewed, authoritative.versionToken, options(gcs, { store }))).rejects.toEqual(unavailable)
    expect(gcs.gcsWriteIfGenerationImpl).not.toHaveBeenCalled()
    // collision read-back: GCS refused the create (it IS up for writes) but the read side is breaker-open
    await expect(createPlan('shadow', 'golden', plan, options(gcs, { store }))).rejects.toEqual(unavailable)
    expect(gcs.gcsWriteIfGenerationImpl).toHaveBeenCalledTimes(1)
    let caught = null
    try { await readPlan('shadow', 'golden', plan.planHash, options(gcs, { store })) } catch (error) { caught = error }
    expect(classifyStorageError(caught)).toBe(STORAGE_UNAVAILABLE)
    __resetGcsBreakerForTest()
    expect((await readPlan('shadow', 'golden', plan.planHash, options(gcs, { store }))).versionToken).toBe(authoritative.versionToken) // recovered
  })

  it('a read-back token must be a positive decimal GCS generation: null / 0 / non-decimal / padded generations from the real hybrid branch are refused on plain read, plan CAS and collision read-back, with zero writes (Codex R4)', async () => {
    const gcs = createFakeGcs()
    const plan = basePlan()
    await createPlan('shadow', 'golden', plan, options(gcs))
    const authoritative = await readPlan('shadow', 'golden', plan.planHash, options(gcs))
    expect(authoritative.versionToken).toMatch(/^[1-9][0-9]*$/u)
    const renewed = { ...plan, leaseExpiresAt: '2026-09-11T00:05:00.000Z', updatedAt: '2026-09-11T00:01:00.000Z' }
    const unavailable = expect.objectContaining({ code: HPI_READBACK_NOT_AUTHORITATIVE })
    for (const bad of [null, 0, '0', 'null', 'abc', ' 1001', '01', '1e3', '-1', ' LOCAL:x', 'local%3Ax']) {
      gcs.state.generationOverride = bad
      gcs.gcsWriteIfGenerationImpl.mockClear()
      await expect(readPlan('shadow', 'golden', plan.planHash, options(gcs)), `read ${String(bad)}`).rejects.toEqual(unavailable)
      await expect(casPlan('shadow', 'golden', plan, renewed, authoritative.versionToken, options(gcs)), `cas ${String(bad)}`).rejects.toEqual(unavailable)
      expect(gcs.gcsWriteIfGenerationImpl, `cas write ${String(bad)}`).not.toHaveBeenCalled()
      await expect(createPlan('shadow', 'golden', plan, options(gcs)), `collision ${String(bad)}`).rejects.toEqual(unavailable)
      expect(gcs.gcsWriteIfGenerationImpl.mock.calls.map((call) => call[3]), `collision write ${String(bad)}`).toEqual([0]) // the create attempt itself, refused by generation-0 CAS
    }
    gcs.state.generationOverride = undefined
    expect((await readPlan('shadow', 'golden', plan.planHash, options(gcs))).versionToken).toBe(authoritative.versionToken)
    expect(await createPlan('shadow', 'golden', plan, options(gcs))).toMatchObject({ outcome: 'exists' })
  })

  it('observations and conflicts: the builder record is stored as is; readback re-validates the §3.3 shape and checks the key date / inputHash; same bytes are `exists`, different bytes under the same date are `conflict`', async () => {
    const gcs = createFakeGcs()
    const record = build(linkFixture.envelope)
    expect(await createObservation('shadow', 'golden', SHA, record, options(gcs))).toMatchObject({ outcome: 'created', key: observationKey('shadow', 'golden', SHA, '2026-06-02') })
    expect(await createObservation('shadow', 'golden', SHA, record, options(gcs))).toMatchObject({ outcome: 'exists' })
    const other = build({ ...linkFixture.envelope, portfolioId: 'other' }) // different inputHash, same date
    const conflict = await createObservation('shadow', 'golden', SHA, other, options(gcs))
    expect(conflict).toMatchObject({ outcome: 'conflict', payload: record })
    expect(await createConflict('shadow', 'golden', SHA, other, options(gcs))).toMatchObject({ outcome: 'created', key: conflictKey('shadow', 'golden', SHA, '2026-06-02', other.inputHash) })
    expect((await readObservation('shadow', 'golden', SHA, '2026-06-02', options(gcs))).payload).toEqual(record)
    // tampered bytes under the key are refused on read
    gcs.objects.set(observationKey('shadow', 'golden', SHA, '2026-06-03'), { body: JSON.stringify({ ...record, payload: { ...record.payload, indexLevel: '9.000000000000' } }), generation: 7 })
    await expect(readObservation('shadow', 'golden', SHA, '2026-06-03', options(gcs))).rejects.toMatchObject({ code: HPI_PAYLOAD_INVALID })
    gcs.objects.set(observationKey('shadow', 'golden', SHA, '2026-06-04'), { body: JSON.stringify(record), generation: 8 })
    await expect(readObservation('shadow', 'golden', SHA, '2026-06-04', options(gcs))).rejects.toMatchObject({ code: HPI_READBACK_MISMATCH }) // observes 06-02, filed under 06-04
    await expect(createConflict('shadow', 'golden', SHA, { ...other, inputHash: SHA2 }, options(gcs))).rejects.toMatchObject({ code: HPI_PAYLOAD_INVALID }) // inputHash is recomputed from the envelope
    for (const bad of [{ ...record, kind: 'tombstone' }, { ...record, extra: 1 }, { ...record, payload: { ...record.payload, extra: 1 } }]) {
      await expect(createObservation('shadow', 'golden', SHA, bad, options(gcs))).rejects.toMatchObject({ code: HPI_PAYLOAD_INVALID })
    }
    const seed = build(seedFixture.envelope)
    expect(await createObservation('canonical', 'golden', SHA, seed, options(gcs))).toMatchObject({ outcome: 'created' })
  })

  it('stale markers: create-only, exact shape bound to the generation and the key locator, listed (direct children only) and sorted by (root, scanDigest, attempt)', async () => {
    const gcs = createFakeGcs()
    const marker = (attempt, root = '2026-06-05') => ({ rootObservationDate: root, oldPlanHash: SHA, newPlanHash: SHA2, scanDigest: SHA2, attempt, affectedDates: [root, '2026-06-08'], createdAt: NOW })
    expect(await createStaleMarker('shadow', 'golden', SHA, marker(2), options(gcs))).toMatchObject({ outcome: 'created' })
    expect(await createStaleMarker('shadow', 'golden', SHA, marker(1), options(gcs))).toMatchObject({ outcome: 'created' })
    expect(await createStaleMarker('shadow', 'golden', SHA, marker(1, '2026-06-03'), options(gcs))).toMatchObject({ outcome: 'created' })
    expect(await createStaleMarker('shadow', 'golden', SHA, marker(1), options(gcs))).toMatchObject({ outcome: 'exists' })
    await expect(createStaleMarker('shadow', 'golden', SHA2, marker(1), options(gcs))).rejects.toMatchObject({ code: HPI_READBACK_MISMATCH }) // oldPlanHash must be the generation it lives in
    // noise under the prefix that is not a direct-child stale key is not a marker
    const staleDir = `${planKey('shadow', 'golden', SHA).replace(/plan\.json$/u, '')}stale/`
    gcs.objects.set(`${staleDir}nested/2026-06-01-${SHA2}-1.json`, { body: '{}', generation: 1 })
    gcs.objects.set(`${staleDir}2026-06-01-${SHA2}-1.json.tmp`, { body: '{}', generation: 1 })
    const listed = await listStaleMarkers('shadow', 'golden', SHA, options(gcs))
    expect(listed.map((m) => [m.rootObservationDate, m.attempt])).toEqual([['2026-06-03', 1], ['2026-06-05', 1], ['2026-06-05', 2]])
    expect((await readStaleMarker('shadow', 'golden', SHA, listed[2], options(gcs))).payload).toEqual(marker(2))
    expect(await listStaleMarkers('shadow', 'golden', SHA2, options(gcs))).toEqual([]) // another generation
    // payload / locator binding on read
    gcs.objects.set(staleKey('shadow', 'golden', SHA, '2026-06-05', SHA2, 7), { body: JSON.stringify(marker(1)), generation: 3 })
    await expect(readStaleMarker('shadow', 'golden', SHA, { rootObservationDate: '2026-06-05', scanDigest: SHA2, attempt: 7 }, options(gcs))).rejects.toMatchObject({ code: HPI_READBACK_MISMATCH })
    for (const bad of [{ ...marker(1), newPlanHash: SHA }, { ...marker(1), affectedDates: ['2026-06-08'] }, { ...marker(1), affectedDates: ['2026-06-05', '2026-06-04'] }, { ...marker(1), attempt: 0 }, { ...marker(1), createdAt: '2026-09-11T00:00:00Z' }]) {
      expect(() => assertStaleMarker(bad)).toThrow(expect.objectContaining({ code: HPI_PAYLOAD_INVALID }))
    }
  })

  it('run receipts (v28 §3.7 C): outer exact + gates, portfolio entry with head / basisHead / repair, rows with generation + basis, clean-success cardinality, exitCode = max outcomeClass, create-only', async () => {
    const gcs = createFakeGcs()
    expect(await createRunReceipt('shadow', 'golden', receipt(), options(gcs))).toMatchObject({ outcome: 'created', key: runKey('shadow', 'golden', RUN_ID) })
    expect(await createRunReceipt('shadow', 'golden', receipt(), options(gcs))).toMatchObject({ outcome: 'exists' })
    // the twelve outcomes, each on its own surface (§3.7 C table)
    const surfaces = {
      written: portfolioRow(),
      same_input_noop: portfolioRow({ outcome: 'same_input_noop', dates: [dateRow({ stage: 'same_input_noop' })] }),
      resumed: portfolioRow({ outcome: 'resumed', dates: [dateRow({ stage: 'resumed' }), dateRow({ observationDate: '2026-06-02', stage: 'same_input_noop' })] }),
      up_to_date: portfolioRow({ outcome: 'up_to_date', dates: [] }),
      same_day_input_conflict: portfolioRow({ outcome: 'same_day_input_conflict', stage: 'catch_up', headReadback: 'not_attempted', dates: [dateRow(), dateRow({ observationDate: '2026-06-02', stage: 'same_day_input_conflict', kind: null, recordHash: null, detail: SHA2 })] }),
      plan_busy: portfolioRow({ outcome: 'plan_busy', outcomeClass: 2, stage: 'head_read', headReadback: 'not_attempted', repair: null, detail: 'lease held by another run', dates: [] }),
      prerequisite_missing: noHeadRow(),
      storage_unavailable: portfolioRow({ outcome: 'storage_unavailable', outcomeClass: 2, stage: 'catch_up', headReadback: 'not_attempted', dates: [dateRow(), dateRow({ observationDate: '2026-06-02', stage: 'storage_error', kind: null, recordHash: null, detail: 'ETIMEDOUT' })] }),
      cas_conflict: portfolioRow({ outcome: 'cas_conflict', outcomeClass: 2, stage: 'catch_up', headReadback: 'not_attempted', dates: [dateRow({ stage: 'cas_conflict', kind: null, recordHash: null })] }),
      builder_abort: portfolioRow({ outcome: 'builder_abort', outcomeClass: 1, stage: 'revision', headReadback: 'not_attempted', dates: [dateRow({ stage: 'builder_abort', kind: null, recordHash: null, detail: 'index_underflow' })] }),
      target_behind_head: portfolioRow({ outcome: 'target_behind_head', outcomeClass: 1, stage: 'head_read', headReadback: 'not_attempted', repair: null, dates: [] }),
      runner_bug: portfolioRow({ outcome: 'runner_bug', outcomeClass: 1, stage: 'catch_up', headReadback: 'not_attempted', detail: 'TypeError: x', dates: [dateRow()] }),
    }
    expect(Object.keys(surfaces).sort()).toEqual(Object.keys(OUTCOME_CLASSES).sort())
    expect(OUTCOME_CLASSES).toEqual({ written: 0, same_input_noop: 0, resumed: 0, up_to_date: 0, same_day_input_conflict: 0, plan_busy: 2, prerequisite_missing: 2, storage_unavailable: 2, cas_conflict: 2, builder_abort: 1, target_behind_head: 1, runner_bug: 1 })
    for (const [outcome, entry] of Object.entries(surfaces)) {
      expect(assertRunReceipt(receipt({ exitCode: OUTCOME_CLASSES[outcome], portfolios: [entry] })).exitCode, outcome).toBe(OUTCOME_CLASSES[outcome])
    }
    // cleanup debt lifts the class without renaming the outcome; exitCode follows
    const deferred = portfolioRow({ outcomeClass: 2, repair: { scan: 'complete', actions: [{ target: SHA2, kind: 'retire', status: 'failed_transient', reason: null, detail: 'ETIMEDOUT', fence }], cleanupClass: 2 } })
    expect(assertRunReceipt(receipt({ exitCode: 2, portfolios: [deferred] })).exitCode).toBe(2)
    const scanFailed = portfolioRow({ outcomeClass: 1, repair: { scan: 'failed_bug', actions: [], cleanupClass: 1 } })
    expect(assertRunReceipt(receipt({ exitCode: 1, portfolios: [scanFailed] })).exitCode).toBe(1)
    // concurrent completion: resumed with no rows at stage revision, readback not attempted
    expect(() => assertRunReceipt(receipt({ portfolios: [portfolioRow({ outcome: 'resumed', stage: 'revision', headReadback: 'not_attempted', detail: 'completed_by_another_run', dates: [] })] }))).not.toThrow()
    // terminal-read failures over success rows
    expect(assertRunReceipt(receipt({ exitCode: 2, portfolios: [portfolioRow({ outcome: 'storage_unavailable', outcomeClass: 2, headReadback: 'failed', detail: 'timeout' })] })).exitCode).toBe(2)
    expect(assertRunReceipt(receipt({ exitCode: 1, portfolios: [portfolioRow({ outcome: 'runner_bug', outcomeClass: 1, headReadback: 'failed', detail: 'head_absent_after_clean_success' })] })).exitCode).toBe(1)
    // two portfolios, sorted, exit = max
    expect(assertRunReceipt(receipt({ exitCode: 2, portfolios: [surfaces.builder_abort, { ...surfaces.storage_unavailable, portfolioId: 'other' }] })).exitCode).toBe(2)
    for (const [why, bad] of [
      ['not the max class', receipt({ exitCode: 1 })],
      ['runId does not match targetDate', receipt({ runId: '2026-06-03-2026-09-11T000000000Z' })],
      ['runId does not match startedAt', receipt({ runId: '2026-06-02-2026-09-11T000000001Z' })],
      ['startedAt not toISOString bytes', receipt({ startedAt: '2026-09-11T00:00:00Z' })],
      ['finishedAt before startedAt', receipt({ finishedAt: '2026-09-10T23:59:59.999Z' })],
      ['mode outside the enum', receipt({ mode: 'canary' })],
      ['journal-only key on the GCS receipt', { ...receipt(), blockers: [] }],
      ['outcome outside the enum', receipt({ portfolios: [portfolioRow({ outcome: 'ok' })] })],
      ['invalid_target is not a portfolio outcome', receipt({ exitCode: 1, portfolios: [portfolioRow({ outcome: 'invalid_target', outcomeClass: 1 })] })],
      ['class does not match the outcome', receipt({ portfolios: [portfolioRow({ outcome: 'plan_busy', outcomeClass: 0, stage: 'head_read', dates: [] })] })],
      ['class ignores cleanup debt', receipt({ portfolios: [portfolioRow({ repair: { scan: 'complete', actions: [{ target: SHA2, kind: 'retire', status: 'failed_transient', reason: null, detail: 'x', fence }], cleanupClass: 2 } })] })],
      ['cleanupClass not the max action class', receipt({ portfolios: [portfolioRow({ repair: { scan: 'complete', actions: [{ target: SHA2, kind: 'retire', status: 'failed_bug', reason: null, detail: 'x', fence }], cleanupClass: 0 } })] })],
      ['failed scan with actions', receipt({ outcomeClass: 2, portfolios: [portfolioRow({ outcomeClass: 2, repair: { scan: 'failed_transient', actions: [{ target: SHA2, kind: 'retire', status: 'done', reason: null, detail: null, fence }], cleanupClass: 2 } })] })],
      ['two retires', receipt({ portfolios: [portfolioRow({ repair: { scan: 'complete', actions: [{ target: SHA, kind: 'retire', status: 'done', reason: null, detail: null, fence }, { target: SHA2, kind: 'retire', status: 'done', reason: null, detail: null, fence }], cleanupClass: 0 } })] })],
      ['retire with a reason', receipt({ portfolios: [portfolioRow({ repair: { scan: 'complete', actions: [{ target: SHA2, kind: 'retire', status: 'done', reason: 'superseded_by_version_upgrade', detail: null, fence }], cleanupClass: 0 } })] })],
      ['abandon without a reason', receipt({ portfolios: [portfolioRow({ repair: { scan: 'complete', actions: [{ target: SHA2, kind: 'abandon', status: 'done', reason: null, detail: null, fence }], cleanupClass: 0 } })] })],
      ['deferred without cas_conflict detail', receipt({ portfolios: [portfolioRow({ repair: { scan: 'complete', actions: [{ target: SHA2, kind: 'retire', status: 'deferred', reason: null, detail: null, fence }], cleanupClass: 0 } })] })],
      ['stage outside the enum', receipt({ portfolios: [portfolioRow({ stage: 'nowhere' })] })],
      ['head present without headObserved', receipt({ portfolios: [portfolioRow({ headObserved: false })] })],
      ['head missing while observed', receipt({ portfolios: [portfolioRow({ head: null })] })],
      ['basisHead missing while observed', receipt({ portfolios: [portfolioRow({ basisHead: null })] })],
      ['virtual head with a token', receipt({ portfolios: [portfolioRow({ head: { planHash: SHA, versionToken: '7', latestObservationDate: null, latestRecordHash: null } })] })],
      ['head token not a generation', receipt({ portfolios: [portfolioRow({ head: { ...HEAD_STORED, versionToken: '07' } })] })],
      ['rows without an observed head', receipt({ exitCode: 2, portfolios: [noHeadRow({ dates: [dateRow()] })] })],
      ['clean success without a terminal read', receipt({ portfolios: [portfolioRow({ headReadback: 'not_attempted' })] })],
      ['failed readback with a free-text detail', receipt({ exitCode: 2, portfolios: [portfolioRow({ outcome: 'storage_unavailable', outcomeClass: 2, headReadback: 'failed', detail: 'boom' })] })],
      ['written without a written row', receipt({ portfolios: [portfolioRow({ dates: [dateRow({ stage: 'same_input_noop' })] })] })],
      ['written with no rows', receipt({ portfolios: [portfolioRow({ dates: [] })] })],
      ['same_input_noop with a written row', receipt({ portfolios: [portfolioRow({ outcome: 'same_input_noop', dates: [dateRow()] })] })],
      ['up_to_date with rows', receipt({ portfolios: [portfolioRow({ outcome: 'up_to_date' })] })],
      ['row after a failure row', receipt({ exitCode: 2, portfolios: [portfolioRow({ outcome: 'storage_unavailable', outcomeClass: 2, stage: 'catch_up', headReadback: 'not_attempted', dates: [dateRow({ stage: 'storage_error', kind: null, recordHash: null }), dateRow({ observationDate: '2026-06-02' })] })] })],
      ['rows not strictly ascending', receipt({ portfolios: [portfolioRow({ dates: [dateRow(), dateRow()] })] })],
      ['row beyond the target date', receipt({ portfolios: [portfolioRow({ dates: [dateRow({ observationDate: '2026-06-03' })] })] })],
      ['conflict row without the newInputHash', receipt({ portfolios: [portfolioRow({ outcome: 'same_day_input_conflict', stage: 'catch_up', headReadback: 'not_attempted', dates: [dateRow({ stage: 'same_day_input_conflict', kind: null, recordHash: null, detail: 'changed' })] })] })],
      ['row missing planHash', receipt({ portfolios: [portfolioRow({ dates: [{ observationDate: '2026-06-02', stage: 'written', kind: 'candidate', recordHash: SHA, detail: null, basis: BASIS }] })] })],
      ['row kind without hash', receipt({ portfolios: [portfolioRow({ dates: [dateRow({ recordHash: null })] })] })],
      ['date stage outside the enum', receipt({ portfolios: [portfolioRow({ dates: [dateRow({ stage: 'skipped', kind: null, recordHash: null })] })] })],
      ['portfolios not sorted', receipt({ portfolios: [portfolioRow({ portfolioId: 'zeta' }), portfolioRow({ portfolioId: 'alpha' })] })],
      ['duplicate portfolio', receipt({ portfolios: [portfolioRow(), portfolioRow()] })],
    ]) expect(() => assertRunReceipt(bad), why).toThrow(expect.objectContaining({ code: HPI_PAYLOAD_INVALID }))
    // a receipt stored under another run's key is refused on read-back
    gcs.objects.set(runKey('shadow', 'golden', '2026-06-03-2026-09-11T000000000Z'), { body: JSON.stringify(receipt()), generation: 4 })
    await expect(createRunReceipt('shadow', 'golden', receipt({ targetDate: '2026-06-03', runId: '2026-06-03-2026-09-11T000000000Z' }), options(gcs))).rejects.toMatchObject({ code: HPI_READBACK_MISMATCH })
  })

  it('assertStoredPayload routes by the anchored key grammar and refuses a key outside the layout', () => {
    expect(() => assertStoredPayload({ x: 1 }, { key: 'holdings-price-index-shadow/portfolios/golden/other.json' })).toThrow(expect.objectContaining({ code: HPI_KEY_INVALID }))
    expect(() => assertStoredPayload(baseHead(), { key: headKey('shadow', 'golden') })).not.toThrow()
    expect(() => assertStoredPayload(baseHead(), { key: pipelineKey('shadow', 'golden') })).toThrow(expect.objectContaining({ code: HPI_PAYLOAD_INVALID }))
    expect(() => assertStoredPayload(basePlan(), { key: planKey('shadow', 'golden', basePlan().planHash) })).not.toThrow()
    expect(() => assertStoredPayload(basePlan(), { key: planKey('shadow', 'golden', SHA2) })).toThrow(expect.objectContaining({ code: HPI_READBACK_MISMATCH }))
    expect(() => assertStoredPayload(basePlan(), { key: planKey('shadow', 'other', basePlan().planHash) })).toThrow(expect.objectContaining({ code: HPI_READBACK_MISMATCH }))
    expect(() => assertStoredPayload(receipt(), { key: runKey('shadow', 'golden', RUN_ID) })).not.toThrow()
    expect(() => assertStoredPayload(receipt(), { key: runKey('shadow', 'golden', '2026-06-03-2026-09-11T000000000Z') })).toThrow(expect.objectContaining({ code: HPI_READBACK_MISMATCH }))
  })

  it('classifyStorageError: the §3.1 transient set (codes, HTTP 5xx / 429 on status or statusCode, AbortError, non-authoritative read-back) is storage_unavailable; everything else is a runner bug', () => {
    const withCode = (code) => Object.assign(new Error('x'), { code })
    for (const error of [
      withCode('ENOTFOUND'), withCode('ETIMEDOUT'), withCode('ECONNRESET'), withCode('EAI_AGAIN'),
      Object.assign(new Error('aborted'), { name: 'AbortError' }), withCode('ABORT_ERR'),
      Object.assign(new Error('gcs'), { code: 503 }), Object.assign(new Error('gcs'), { code: 429 }),
      Object.assign(new Error('http'), { status: 502 }), Object.assign(new Error('http'), { statusCode: 503 }), Object.assign(new Error('http'), { statusCode: 429 }),
      withCode(HPI_READBACK_NOT_AUTHORITATIVE),
    ]) expect(classifyStorageError(error), String(error.code ?? error.name ?? error.status ?? error.statusCode)).toBe(STORAGE_UNAVAILABLE)
    for (const error of [
      new TypeError('x'), Object.assign(new Error('gcs'), { code: 412 }), Object.assign(new Error('http'), { status: 404 }), Object.assign(new Error('http'), { statusCode: 403 }),
      withCode('VERSION_CONFLICT'), withCode('ECONNREFUSED'), withCode('EPIPE'), withCode(HPI_PAYLOAD_INVALID), withCode(HPI_READBACK_MISMATCH), null, 'nope',
    ]) expect(classifyStorageError(error), String(error?.code ?? error?.status ?? error?.statusCode ?? error)).toBeNull()
  })
})
