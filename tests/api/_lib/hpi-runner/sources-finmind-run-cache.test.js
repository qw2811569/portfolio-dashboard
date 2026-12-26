// @vitest-environment node
// @ts-check
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetCorporateActionManifestsStoreForTest } from '../../../../api/_lib/corporate-action-manifests-store.js'
import * as hpiStore from '../../../../api/_lib/holdings-price-index-store.js'
import { __resetGcsBreakerForTest } from '../../../../api/_lib/hybrid-store.js'
import { hashRecord } from '../../../../api/_lib/jcs.js'
import { __setFinMindMaintenanceClockForTests } from '../../../../api/_lib/finmind-maintenance.js'
import { _resetRetrySpacingForTest } from '../../../../api/_lib/retry-with-backoff.js'
import { buildQuantityActionCertificate } from '../../../../api/_lib/quantity-action-certificates.js'
import { runPortfolio } from '../../../../api/_lib/hpi-runner/runner.js'
import { isTradingDay } from '../../../../src/lib/market.js'
import { createFakeGcs, storeOptionsFor } from './helpers/fake-store.js'

const TWSE_EMPTY_BODY = JSON.stringify({ stat: '很抱歉，沒有符合條件的資料!' })
const SAT_NOON_UTC = Date.parse('2026-12-26T04:00:00.000Z') // Saturday 12:00 Asia/Taipei
const SUN_0100_UTC = Date.parse('2026-12-26T17:00:00.000Z') // Sunday 01:00 Asia/Taipei (maintenance window)
const noTimers = { setInterval: () => 0, clearInterval: () => {} }

function createMemoryManifestStore() {
  /** @type {Map<string, any>} */
  const manifests = new Map()
  return {
    putRawObject: vi.fn(async () => {}),
    readManifestHead: vi.fn(async (key) => manifests.get(key) ?? null),
    publishManifest: vi.fn(async (manifest) => {
      const sourceKey = `corporate-action-manifests/${manifest.market}/${manifest.code}/${manifest.periodStart}_${manifest.periodEnd}/${manifest.source}/v1.json`
      const sourceRecordHash = hashRecord(manifest)
      manifests.set(sourceKey, {
        version: 1,
        manifestKey: sourceKey,
        manifestHash: sourceRecordHash,
      })
      return { sourceKey, sourceRecordHash }
    }),
  }
}

function makeTradingDays(startDate, count) {
  /** @type {string[]} */
  const days = []
  let cursor = new Date(`${startDate}T00:00:00Z`)
  while (days.length < count) {
    const key = cursor.toISOString().slice(0, 10)
    if (isTradingDay(key)) days.push(key)
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return days
}

function makeSpacing() {
  let time = 0
  return {
    now: () => time,
    sleep: async (ms) => {
      time += ms
    },
  }
}

async function loadFreshModules() {
  vi.resetModules()
  const [governor, sources] = await Promise.all([
    import('../../../../api/_lib/finmind-governor.js'),
    import('../../../../api/_lib/hpi-runner/sources.js'),
  ])
  return { governor, sources }
}

/**
 * Create a stubbed global fetch serving real TWSE empty responses and FinMind JSON responses,
 * while recording every FinMind request by `(dataset, data_id, start_date, end_date)`.
 */
function stubFinMindAndTwse({ onFinMind } = {}) {
  /** @type {Array<{ dataset: string, code: string, startDate: string, endDate: string }>} */
  const finmindCalls = []
  const twseCalls = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, init) => {
      const href = String(url)
      if (href.includes('api.finmindtrade.com')) {
        const params = new URL(href).searchParams
        const entry = {
          dataset: params.get('dataset') || '',
          code: params.get('data_id') || '',
          startDate: params.get('start_date') || '',
          endDate: params.get('end_date') || '',
        }
        finmindCalls.push(entry)
        if (onFinMind) return onFinMind(entry, init, finmindCalls.length)
        return new Response(JSON.stringify({ status: 200, msg: 'success', data: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (href.includes('www.twse.com.tw')) {
        twseCalls.push(href)
        return new Response(TWSE_EMPTY_BODY, {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      throw new Error(`unexpected URL in offline test: ${href}`)
    })
  )
  return { finmindCalls, twseCalls }
}

describe('HPI per-run FinMind query cache (createRealSources)', () => {
  let dataDir = ''
  let prevLocalOnly = undefined
  let prevLocalDir = undefined
  let prevBucket = undefined

  beforeEach(() => {
    dataDir = mkdtempSync(path.join(os.tmpdir(), 'hpi-fm-cache-'))
    prevLocalOnly = process.env.PD_STORAGE_LOCAL_ONLY
    prevLocalDir = process.env.STORAGE_LOCAL_DATA_DIR
    prevBucket = process.env.GCS_BUCKET_PRIVATE
    process.env.PD_STORAGE_LOCAL_ONLY = '1'
    process.env.STORAGE_LOCAL_DATA_DIR = dataDir
    process.env.GCS_BUCKET_PRIVATE = 'jcv-test-private'
    _resetRetrySpacingForTest()
    __resetCorporateActionManifestsStoreForTest()
    hpiStore.__resetHoldingsPriceIndexStoresForTest()
    __resetGcsBreakerForTest()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    __setFinMindMaintenanceClockForTests(() => SAT_NOON_UTC)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    __setFinMindMaintenanceClockForTests(null)
    if (prevLocalOnly === undefined) delete process.env.PD_STORAGE_LOCAL_ONLY
    else process.env.PD_STORAGE_LOCAL_ONLY = prevLocalOnly
    if (prevLocalDir === undefined) delete process.env.STORAGE_LOCAL_DATA_DIR
    else process.env.STORAGE_LOCAL_DATA_DIR = prevLocalDir
    if (prevBucket === undefined) delete process.env.GCS_BUCKET_PRIVATE
    else process.env.GCS_BUCKET_PRIVATE = prevBucket
    rmSync(dataDir, { recursive: true, force: true })
    __resetCorporateActionManifestsStoreForTest()
    hpiStore.__resetHoldingsPriceIndexStoresForTest()
    __resetGcsBreakerForTest()
  })

  it('deduplicates whole-market TaiwanStockParValueChange across stocks on the same day, refetches next day, and ownerless realSources keeps nothing', async () => {
    const { finmindCalls } = stubFinMindAndTwse()
    const { sources } = await loadFreshModules()
    const run = sources.createRealSources({ spacingOptions: makeSpacing() })
    const store = createMemoryManifestStore()
    const sig = new AbortController().signal

    for (const code of ['9901', '9902']) {
      const r = await run.certificateFor(
        {
          code,
          market: 'twse',
          instrumentType: 'equity',
          periodStart: '2026-12-01',
          periodEnd: '2026-12-02',
          store,
        },
        { signal: sig }
      )
      expect(r.status).toBe('complete')
    }
    const parCallsDay1 = finmindCalls.filter((c) => c.dataset === 'TaiwanStockParValueChange')
    expect(parCallsDay1).toHaveLength(1)
    expect(parCallsDay1[0].code).toBe('')

    // Same day repeated in the same run → zero additional FinMind calls
    const countAfterDay1 = finmindCalls.length
    await run.certificateFor(
      {
        code: '9901',
        market: 'twse',
        instrumentType: 'equity',
        periodStart: '2026-12-01',
        periodEnd: '2026-12-02',
        store,
      },
      { signal: sig }
    )
    expect(finmindCalls).toHaveLength(countAfterDay1)

    // Next day → par value change is fetched again
    await run.certificateFor(
      {
        code: '9901',
        market: 'twse',
        instrumentType: 'equity',
        periodStart: '2026-12-02',
        periodEnd: '2026-12-03',
        store,
      },
      { signal: sig }
    )
    expect(finmindCalls.filter((c) => c.dataset === 'TaiwanStockParValueChange')).toHaveLength(2)

    // New run starts empty
    const run2 = sources.createRealSources({ spacingOptions: makeSpacing() })
    await run2.certificateFor(
      {
        code: '9901',
        market: 'twse',
        instrumentType: 'equity',
        periodStart: '2026-12-01',
        periodEnd: '2026-12-02',
        store,
      },
      { signal: sig }
    )
    expect(finmindCalls.filter((c) => c.dataset === 'TaiwanStockParValueChange')).toHaveLength(3)

    // Ownerless realSources.certificateFor retains nothing across calls
    const beforeOwnerless = finmindCalls.filter(
      (c) => c.dataset === 'TaiwanStockParValueChange'
    ).length
    await sources.realSources.certificateFor(
      {
        code: '9901',
        market: 'twse',
        instrumentType: 'equity',
        periodStart: '2026-12-01',
        periodEnd: '2026-12-02',
        store,
      },
      { signal: sig }
    )
    await sources.realSources.certificateFor(
      {
        code: '9901',
        market: 'twse',
        instrumentType: 'equity',
        periodStart: '2026-12-01',
        periodEnd: '2026-12-02',
        store,
      },
      { signal: sig }
    )
    expect(finmindCalls.filter((c) => c.dataset === 'TaiwanStockParValueChange').length).toBe(
      beforeOwnerless + 2
    )
  })

  it('never caches timeout, HTTP 402, HTTP 429, caller abort, Sunday maintenance, or partial/incomplete responses', async () => {
    let fakeNow = SAT_NOON_UTC
    vi.spyOn(Date, 'now').mockImplementation(() => fakeNow)
    let mode = 'timeout'
    const { finmindCalls } = stubFinMindAndTwse({
      onFinMind: async (entry, init) => {
        if (entry.dataset !== 'TaiwanStockDividend') {
          return new Response(JSON.stringify({ status: 200, msg: 'success', data: [] }), {
            status: 200,
          })
        }
        if (mode === 'timeout') throw new DOMException('timed out', 'TimeoutError')
        if (mode === '402')
          return new Response('{"status":402,"msg":"upper limit"}', { status: 402 })
        if (mode === '429') return new Response('too many requests', { status: 429 })
        if (mode === 'abort') {
          return new Promise((_, reject) => {
            init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
          })
        }
        if (mode === 'partial') {
          return new Response(
            JSON.stringify({ status: 200, msg: 'success', isPartial: true, data: [] }),
            {
              status: 200,
            }
          )
        }
        if (mode === 'degraded-empty') {
          return new Response(
            JSON.stringify({ status: 200, msg: 'success', degraded: true, data: [] }),
            {
              status: 200,
            }
          )
        }
        return new Response(JSON.stringify({ status: 200, msg: 'success', data: [] }), {
          status: 200,
        })
      },
    })

    const { sources } = await loadFreshModules()
    const query = sources.createFinMindRunQuery()
    const opts = {
      code: '9901',
      startDate: '2026-12-01',
      endDate: '2026-12-02',
      silentDropRecorder: () => {},
    }

    // timeout
    mode = 'timeout'
    await expect(query('dividend', opts)).rejects.toThrow(/timed out/u)
    // 402
    mode = '402'
    await expect(query('dividend', opts)).rejects.toMatchObject({
      status: 402,
      code: 'rate_limited',
    })
    fakeNow += 65_000
    // 429
    mode = '429'
    await expect(query('dividend', opts)).rejects.toMatchObject({
      status: 429,
      code: 'rate_limited',
    })
    fakeNow += 65_000
    // caller abort
    mode = 'abort'
    const ac = new AbortController()
    const pendingAbort = query('dividend', { ...opts, signal: ac.signal })
    await vi.waitFor(() => expect(finmindCalls.length).toBe(4))
    ac.abort(new Error('caller cancelled'))
    await expect(pendingAbort).rejects.toThrow('caller cancelled')
    // Sunday maintenance refusal
    __setFinMindMaintenanceClockForTests(() => SUN_0100_UTC)
    await expect(query('dividend', opts)).rejects.toMatchObject({ name: 'FinMindMaintenanceError' })
    __setFinMindMaintenanceClockForTests(() => SAT_NOON_UTC)
    // partial empty (rejected by requireComplete: true, not cached)
    mode = 'partial'
    await expect(query('dividend', opts)).rejects.toMatchObject({
      code: 'upstream_schema_error',
      status: null,
    })
    // degraded empty (rejected by requireComplete: true, not cached)
    mode = 'degraded-empty'
    await expect(query('dividend', opts)).rejects.toMatchObject({
      code: 'upstream_schema_error',
      status: null,
    })
    // finally complete empty → cached from here on
    mode = 'ok'
    await query('dividend', opts)
    const callsAtSuccess = finmindCalls.length
    expect(callsAtSuccess).toBe(7)
    await query('dividend', opts)
    expect(finmindCalls).toHaveLength(callsAtSuccess)
  })

  it('keeps concurrent callers isolated so one caller aborting does not fail the other', async () => {
    let release
    const gate = new Promise((resolve) => {
      release = resolve
    })
    stubFinMindAndTwse({
      onFinMind: async () => {
        await gate
        return new Response(
          JSON.stringify({
            status: 200,
            msg: 'success',
            data: [{ date: '2026-12-02', stock_id: '9901' }],
          }),
          { status: 200 }
        )
      },
    })
    const { sources } = await loadFreshModules()
    const query = sources.createFinMindRunQuery()
    const ac1 = new AbortController()
    const ac2 = new AbortController()
    const p1 = query('dividend', {
      code: '9901',
      startDate: '2026-12-01',
      endDate: '2026-12-02',
      signal: ac1.signal,
    })
    const p2 = query('dividend', {
      code: '9901',
      startDate: '2026-12-01',
      endDate: '2026-12-02',
      signal: ac2.signal,
    })
    ac1.abort(new Error('first aborted'))
    release()
    await expect(p1).rejects.toThrow('first aborted')
    const rows2 = await p2
    expect(rows2).toEqual([{ date: '2026-12-02', stock_id: '9901' }])
  })

  it('produces identical certificates and preserves empty evidence with mutation isolation', async () => {
    const sampleRows = [
      {
        date: '2026-12-02',
        stock_id: '9901',
        StockExDividendTradingDate: '2026-12-02',
        StockEarningsDistribution: 0,
        StockStatutorySurplus: 0,
        CashExDividendTradingDate: '2026-12-02',
        CashEarningsDistribution: 1.5,
      },
    ]
    stubFinMindAndTwse({
      onFinMind: async (entry) => {
        const data =
          entry.dataset === 'TaiwanStockDividend' && entry.code === '9901' ? sampleRows : []
        return new Response(JSON.stringify({ status: 200, msg: 'success', data }), { status: 200 })
      },
    })
    const { governor, sources } = await loadFreshModules()

    // Empty evidence + mutation isolation on cached empty and non-empty rows
    const query = sources.createFinMindRunQuery()
    const empty1 = await query('parValueChange', {
      code: '',
      startDate: '2026-12-01',
      endDate: '2026-12-02',
    })
    expect(governor.readFinMindEmptyEvidence(empty1)).toMatchObject({
      kind: 'provider-reported-empty',
    })
    empty1.push({ mutated: true })
    const empty2 = await query('parValueChange', {
      code: '',
      startDate: '2026-12-01',
      endDate: '2026-12-02',
    })
    expect(empty2).toEqual([])
    expect(governor.readFinMindEmptyEvidence(empty2)).toMatchObject({
      kind: 'provider-reported-empty',
    })

    const nonEmpty1 = await query('dividend', {
      code: '9901',
      startDate: '2026-12-01',
      endDate: '2026-12-02',
    })
    nonEmpty1[0].CashEarningsDistribution = 999
    nonEmpty1.push({ extra: true })
    const nonEmpty2 = await query('dividend', {
      code: '9901',
      startDate: '2026-12-01',
      endDate: '2026-12-02',
    })
    expect(nonEmpty2).toEqual(sampleRows)

    // Bit-for-bit certificate equivalence: cached createRealSources vs direct buildQuantityActionCertificate
    const storeCached = createMemoryManifestStore()
    const storeDirect = createMemoryManifestStore()
    const run = sources.createRealSources({ spacingOptions: makeSpacing() })
    const cachedCert = await run.certificateFor(
      {
        code: '9901',
        market: 'twse',
        instrumentType: 'equity',
        periodStart: '2026-12-01',
        periodEnd: '2026-12-02',
        store: storeCached,
      },
      { signal: new AbortController().signal }
    )
    const directCert = await buildQuantityActionCertificate({
      code: '9901',
      market: 'twse',
      instrumentType: 'equity',
      periodStart: '2026-12-01',
      periodEnd: '2026-12-02',
      failFastOnUnavailable: true,
      queryFinMindDatasetImpl: governor.queryFinMindDataset,
      store: storeDirect,
    })
    expect(cachedCert).toEqual(directCert)
    expect(hashRecord(cachedCert.certificate)).toBe(hashRecord(directCert.certificate))
  })

  async function runScaleScenario({
    hourlyCap,
    useRunFinMindCache,
    seedEndIndex = 63,
    reviseDay50 = true,
  }) {
    const dates = makeTradingDays('2026-09-01', 64)
    const codes = Array.from({ length: 16 }, (_, i) => String(9901 + i))
    const identities = codes.map((code) => ({
      code,
      market: 'twse',
      instrumentType: 'equity',
      sourceKey: `security-master/identities/${code}.json`,
      sourceRecordHash: hashRecord({ code, market: 'twse', instrumentType: 'equity' }),
    }))
    const fakeGcs = createFakeGcs()
    const evidenceByDate = new Map()
    const closeByDate = new Map()
    for (const [idx, date] of dates.entries()) {
      const rows = codes.map((code) => ({ code, qty: '100' }))
      const payload = { economicDate: date, sealedAt: `${date}T13:30:00.000Z`, rows }
      evidenceByDate.set(date, {
        sourceKey: `holdings-evidence/golden/${date}.json`,
        sourceRecordHash: hashRecord(payload),
        payload,
        versionToken: 'v1',
      })
      const prices = Object.fromEntries(
        codes.map((code) => [code, { close: 100 + idx, ts: 0, exchange: 'TWSE' }])
      )
      const closePayload = { date, asOf: `${date}T13:30:00.000Z`, prices, meta: {} }
      closeByDate.set(date, {
        sourceKey: `close-price/${date}.json`,
        sourceRecordHash: hashRecord(closePayload),
        payload: closePayload,
      })
    }

    const baseDeps = {
      readEvidence: async (pid, date) =>
        pid === 'golden' ? (evidenceByDate.get(date) ?? null) : null,
      readEvidenceSupersession: async () => null,
      readClose: async (date) => closeByDate.get(date) ?? null,
      readCloseSupersession: async () => null,
      certifyIdentities: async () => ({
        status: 'certified',
        instrumentIdentities: identities,
        codes,
      }),
    }

    // Seed generation 1: bootstrap day 0 first (pins pipelineStartDate = dates[0]),
    // then catch up to dates[seedEndIndex] past lease expiry.
    const seedStore = createMemoryManifestStore()
    stubFinMindAndTwse()
    const seedSources = {
      ...baseDeps,
      certificateFor: async (input) =>
        buildQuantityActionCertificate({
          ...input,
          failFastOnUnavailable: true,
          queryFinMindDatasetImpl: async () => [],
          store: seedStore,
        }),
    }
    // Isolate local mirror per scenario so consecutive ablation runs do not share head.json.
    const scenarioDir = mkdtempSync(path.join(os.tmpdir(), 'hpi-fm-scale-'))
    const prevScenarioDir = process.env.STORAGE_LOCAL_DATA_DIR
    process.env.STORAGE_LOCAL_DATA_DIR = scenarioDir
    hpiStore.__resetHoldingsPriceIndexStoresForTest()
    __resetGcsBreakerForTest()
    try {
      const seed0Ms = Date.parse('2026-12-20T00:00:00.000Z')
      const seed0 = await runPortfolio({
        mode: 'shadow',
        pid: 'golden',
        targetDate: dates[0],
        runId: hpiStore.runIdFrom(dates[0], '2026-12-20T00:00:00.000Z'),
        now: () => seed0Ms,
        storeOptions: storeOptionsFor(fakeGcs),
        sources: seedSources,
        timers: noTimers,
        onProgress: () => {},
      })
      expect(seed0.outcome).toBe('written')

      const seed1Ms = seed0Ms + 10 * 60_000
      const seed1Iso = new Date(seed1Ms).toISOString()
      const seedCatchUp = await runPortfolio({
        mode: 'shadow',
        pid: 'golden',
        targetDate: dates[seedEndIndex],
        runId: hpiStore.runIdFrom(dates[seedEndIndex], seed1Iso),
        now: () => seed1Ms,
        storeOptions: storeOptionsFor(fakeGcs),
        sources: seedSources,
        timers: noTimers,
        onProgress: () => {},
      })
      expect(seedCatchUp.outcome).toBe('written')
      expect(seedCatchUp.head?.latestObservationDate).toBe(dates[seedEndIndex])

      const seededPipeline = await hpiStore.readPipeline(
        'shadow',
        'golden',
        storeOptionsFor(fakeGcs)
      )
      expect(seededPipeline?.payload?.pipelineStartDate).toBe(dates[0])

      if (reviseDay50) {
        // Revise evidence on day 50 (inside the 30-day scan window) to trigger a full 64-day rebuild.
        const revisedDate = dates[50]
        const revisedPayload = {
          economicDate: revisedDate,
          sealedAt: `${revisedDate}T14:00:00.000Z`,
          rows: codes.map((code) => ({ code, qty: code === '9901' ? '120' : '100' })),
        }
        evidenceByDate.set(revisedDate, {
          sourceKey: `holdings-evidence/golden/${revisedDate}.json`,
          sourceRecordHash: hashRecord(revisedPayload),
          payload: revisedPayload,
          versionToken: 'v2',
        })
      }

      // Fresh governor module with the exact hourlyCap under test (pinned clock outside maintenance).
      if (hourlyCap === undefined) delete process.env.FINMIND_HOURLY_CAP
      else vi.stubEnv('FINMIND_HOURLY_CAP', String(hourlyCap))
      vi.spyOn(Date, 'now').mockReturnValue(SAT_NOON_UTC)
      const { finmindCalls } = stubFinMindAndTwse()
      const { governor, sources } = await loadFreshModules()
      const rebuildManifestStore = createMemoryManifestStore()
      const realRun = sources.createRealSources({ spacingOptions: makeSpacing() })
      const certificateFor = useRunFinMindCache
        ? (input, opts) => realRun.certificateFor({ ...input, store: rebuildManifestStore }, opts)
        : (input, opts) =>
            buildQuantityActionCertificate({
              ...input,
              failFastOnUnavailable: true,
              queryFinMindDatasetImpl: (dataset, options = {}) =>
                governor.queryFinMindDataset(dataset, { ...options, signal: opts.signal }),
              store: rebuildManifestStore,
            })

      const result = await runPortfolio({
        mode: 'shadow',
        pid: 'golden',
        targetDate: dates[63],
        runId: hpiStore.runIdFrom(dates[63], '2026-12-26T04:00:00.000Z'),
        now: () => SAT_NOON_UTC,
        storeOptions: storeOptionsFor(fakeGcs),
        sources: { ...baseDeps, certificateFor },
        timers: noTimers,
        onProgress: () => {},
      })
      return {
        result,
        finmindCallCount: finmindCalls.length,
        beforePlanHash: seedCatchUp.head?.planHash,
        afterPlanHash: result.head?.planHash,
        latestDate: dates[63],
      }
    } finally {
      if (prevScenarioDir === undefined) delete process.env.STORAGE_LOCAL_DATA_DIR
      else process.env.STORAGE_LOCAL_DATA_DIR = prevScenarioDir
      rmSync(scenarioDir, { recursive: true, force: true })
      hpiStore.__resetHoldingsPriceIndexStoresForTest()
      __resetGcsBreakerForTest()
    }
  }

  it('scale (a) 64d x 16 stocks rebuild: finishes under cap 4000 with cache; fails without either fix', async () => {
    const withBoth = await runScaleScenario({
      hourlyCap: 4000,
      useRunFinMindCache: true,
      seedEndIndex: 63,
      reviseDay50: true,
    })
    expect(withBoth.result, `finmindCalls=${withBoth.finmindCallCount}`).toMatchObject({
      outcome: 'written',
    })
    expect(withBoth.afterPlanHash).not.toBe(withBoth.beforePlanHash)
    expect(withBoth.result.head?.latestObservationDate).toBe(withBoth.latestDate)
    expect(withBoth.finmindCallCount).toBe(64 * (16 * 2 + 1)) // 2112 < 4000
    expect(withBoth.finmindCallCount).toBeLessThan(4000)

    // Ablation A: keep run cache, drop cap back to 1600 → stops at 1600 with governor_blocked
    const withoutCap = await runScaleScenario({
      hourlyCap: undefined,
      useRunFinMindCache: true,
      seedEndIndex: 63,
      reviseDay50: true,
    })
    expect(withoutCap.result.outcome).toBe('storage_unavailable')
    expect(withoutCap.result.detail).toMatch(/finmind_rate_limit/u)
    expect(withoutCap.finmindCallCount).toBe(1600)

    // Ablation B: keep cap 4000, drop run cache → 30-day scan + 64-day rebuild exceeds 4000
    const withoutCache = await runScaleScenario({
      hourlyCap: 4000,
      useRunFinMindCache: false,
      seedEndIndex: 63,
      reviseDay50: true,
    })
    expect(withoutCache.result.outcome).toBe('storage_unavailable')
    expect(withoutCache.result.detail).toMatch(/finmind_rate_limit/u)
    expect(withoutCache.finmindCallCount).toBe(4000)
  }, 60_000)

  it('scale (b) normal nightly 30d scan + 1d catch-up (16 stocks, no revision): finishes under default cap 1600', async () => {
    const nightly = await runScaleScenario({
      hourlyCap: undefined,
      useRunFinMindCache: true,
      seedEndIndex: 62,
      reviseDay50: false,
    })
    expect(nightly.result, `finmindCalls=${nightly.finmindCallCount}`).toMatchObject({
      outcome: 'written',
    })
    expect(nightly.afterPlanHash).toBe(nightly.beforePlanHash)
    expect(nightly.result.head?.latestObservationDate).toBe(nightly.latestDate)
    expect(nightly.finmindCallCount).toBe(31 * (16 * 2 + 1)) // 1023 < 1600
    expect(nightly.finmindCallCount).toBeLessThan(1600)
  }, 60_000)

  async function withIsolatedScenarioDir(fn) {
    const scenarioDir = mkdtempSync(path.join(os.tmpdir(), 'hpi-fm-r5-'))
    const prevDir = process.env.STORAGE_LOCAL_DATA_DIR
    process.env.STORAGE_LOCAL_DATA_DIR = scenarioDir
    hpiStore.__resetHoldingsPriceIndexStoresForTest()
    __resetGcsBreakerForTest()
    try {
      return await fn()
    } finally {
      if (prevDir === undefined) delete process.env.STORAGE_LOCAL_DATA_DIR
      else process.env.STORAGE_LOCAL_DATA_DIR = prevDir
      rmSync(scenarioDir, { recursive: true, force: true })
      hpiStore.__resetHoldingsPriceIndexStoresForTest()
      __resetGcsBreakerForTest()
    }
  }

  function makeMiniBook(dates, codes) {
    const identities = codes.map((code) => ({
      code,
      market: 'twse',
      instrumentType: 'equity',
      sourceKey: `security-master/identities/${code}.json`,
      sourceRecordHash: hashRecord({ code, market: 'twse', instrumentType: 'equity' }),
    }))
    const evidenceByDate = new Map()
    const closeByDate = new Map()
    for (const [idx, date] of dates.entries()) {
      const payload = {
        economicDate: date,
        sealedAt: `${date}T13:30:00.000Z`,
        rows: codes.map((code) => ({ code, qty: '100' })),
      }
      evidenceByDate.set(date, {
        sourceKey: `holdings-evidence/golden/${date}.json`,
        sourceRecordHash: hashRecord(payload),
        payload,
        versionToken: 'v1',
      })
      const closePayload = {
        date,
        asOf: `${date}T13:30:00.000Z`,
        prices: Object.fromEntries(
          codes.map((code) => [code, { close: 100 + idx, ts: 0, exchange: 'TWSE' }])
        ),
        meta: {},
      }
      closeByDate.set(date, {
        sourceKey: `close-price/${date}.json`,
        sourceRecordHash: hashRecord(closePayload),
        payload: closePayload,
      })
    }
    return {
      readEvidence: async (pid, date) =>
        pid === 'golden' ? (evidenceByDate.get(date) ?? null) : null,
      readEvidenceSupersession: async () => null,
      readClose: async (date) => closeByDate.get(date) ?? null,
      readCloseSupersession: async () => null,
      certifyIdentities: async () => ({
        status: 'certified',
        instrumentIdentities: identities,
        codes,
      }),
    }
  }

  it.each([
    ['degraded: true', { degraded: true }],
    ['success: false', { success: false }],
    ['errors non-empty', { errors: ['partial upstream'] }],
    ['isPartial: true', { isPartial: true }],
    ['rangeCoverage present', { rangeCoverage: { complete: false } }],
  ])(
    'B1: non-empty incomplete FinMind response (%s) stops at storage_unavailable without sealing or caching',
    async (_label, extraFields) => {
      await withIsolatedScenarioDir(async () => {
        const dates = ['2026-12-01', '2026-12-02']
        const baseDeps = makeMiniBook(dates, ['9901'])
        const fakeGcs = createFakeGcs()
        const seedStore = createMemoryManifestStore()

        // Seed day 0 cleanly
        stubFinMindAndTwse()
        const seed0 = await runPortfolio({
          mode: 'shadow',
          pid: 'golden',
          targetDate: dates[0],
          runId: hpiStore.runIdFrom(dates[0], '2026-12-20T00:00:00.000Z'),
          now: () => Date.parse('2026-12-20T00:00:00.000Z'),
          storeOptions: storeOptionsFor(fakeGcs),
          sources: {
            ...baseDeps,
            certificateFor: async (input) =>
              buildQuantityActionCertificate({
                ...input,
                failFastOnUnavailable: true,
                queryFinMindDatasetImpl: async () => [],
                store: seedStore,
              }),
          },
          timers: noTimers,
          onProgress: () => {},
        })
        expect(seed0.outcome).toBe('written')

        // Day 1 returns non-empty incomplete response for TaiwanStockParValueChange
        let completeNow = false
        const { finmindCalls } = stubFinMindAndTwse({
          onFinMind: async (entry) => {
            if (entry.dataset === 'TaiwanStockParValueChange' && !completeNow) {
              return new Response(
                JSON.stringify({
                  status: 200,
                  msg: 'success',
                  ...extraFields,
                  data: [{ stock_id: '9901', date: '2026-12-02' }],
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
              )
            }
            return new Response(JSON.stringify({ status: 200, msg: 'success', data: [] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            })
          },
        })

        const { sources } = await loadFreshModules()
        const manifestStore = createMemoryManifestStore()
        const run = sources.createRealSources({ spacingOptions: makeSpacing() })
        const runSources = {
          ...baseDeps,
          certificateFor: (input, opts) =>
            run.certificateFor({ ...input, store: manifestStore }, opts),
        }

        const failed = await runPortfolio({
          mode: 'shadow',
          pid: 'golden',
          targetDate: dates[1],
          runId: hpiStore.runIdFrom(dates[1], '2026-12-26T04:00:00.000Z'),
          now: () => SAT_NOON_UTC,
          storeOptions: storeOptionsFor(fakeGcs),
          sources: runSources,
          timers: noTimers,
          onProgress: () => {},
        })
        expect(failed.outcome).toBe('storage_unavailable')
        expect(failed.outcomeClass).toBe(2)
        expect(failed.head?.latestObservationDate).toBe(dates[0])
        const obsBefore = await hpiStore.readObservation(
          'shadow',
          'golden',
          seed0.head.planHash,
          dates[1],
          storeOptionsFor(fakeGcs)
        )
        expect(obsBefore.payload).toBeNull()

        // Same createRealSources instance must refetch once upstream returns complete data
        completeNow = true
        const parBefore = finmindCalls.filter(
          (c) => c.dataset === 'TaiwanStockParValueChange'
        ).length
        const retryCert = await run.certificateFor(
          {
            code: '9901',
            market: 'twse',
            instrumentType: 'equity',
            periodStart: dates[0],
            periodEnd: dates[1],
            store: manifestStore,
          },
          { signal: new AbortController().signal }
        )
        expect(retryCert.status).toBe('complete')
        const parAfter = finmindCalls.filter(
          (c) => c.dataset === 'TaiwanStockParValueChange'
        ).length
        expect(parAfter).toBe(parBefore + 1)

        // Next run past lease expiry writes day 1 as a candidate
        const afterMs = SAT_NOON_UTC + 10 * 60_000
        const recovered = await runPortfolio({
          mode: 'shadow',
          pid: 'golden',
          targetDate: dates[1],
          runId: hpiStore.runIdFrom(dates[1], new Date(afterMs).toISOString()),
          now: () => afterMs,
          storeOptions: storeOptionsFor(fakeGcs),
          sources: runSources,
          timers: noTimers,
          onProgress: () => {},
        })
        expect(recovered.outcome).toBe('written')
        expect(recovered.head?.latestObservationDate).toBe(dates[1])
        const obsAfter = await hpiStore.readObservation(
          'shadow',
          'golden',
          recovered.head.planHash,
          dates[1],
          storeOptionsFor(fakeGcs)
        )
        expect(obsAfter.payload?.kind).toBe('candidate')
      })
    }
  )

  it('B1: two-stock scenario where 1st whole-market par-value response is degraded and 2nd is complete matches uncached (both stop at storage_unavailable) and retry refetches', async () => {
    const runScenario = async (useRunCache) =>
      withIsolatedScenarioDir(async () => {
        const dates = ['2026-12-01', '2026-12-02']
        const baseDeps = makeMiniBook(dates, ['9901', '9902'])
        const fakeGcs = createFakeGcs()
        const seedStore = createMemoryManifestStore()
        stubFinMindAndTwse()

        const seed0 = await runPortfolio({
          mode: 'shadow',
          pid: 'golden',
          targetDate: dates[0],
          runId: hpiStore.runIdFrom(dates[0], '2026-12-20T00:00:00.000Z'),
          now: () => Date.parse('2026-12-20T00:00:00.000Z'),
          storeOptions: storeOptionsFor(fakeGcs),
          sources: {
            ...baseDeps,
            certificateFor: async (input) =>
              buildQuantityActionCertificate({
                ...input,
                failFastOnUnavailable: true,
                queryFinMindDatasetImpl: async () => [],
                store: seedStore,
              }),
          },
          timers: noTimers,
          onProgress: () => {},
        })
        expect(seed0.outcome).toBe('written')

        let parCalls = 0
        const { finmindCalls } = stubFinMindAndTwse({
          onFinMind: async (entry) => {
            if (entry.dataset === 'TaiwanStockParValueChange') {
              parCalls += 1
              if (parCalls === 1) {
                return new Response(
                  JSON.stringify({
                    status: 200,
                    msg: 'success',
                    degraded: true,
                    data: [{ stock_id: '9901', date: '2026-12-02' }],
                  }),
                  { status: 200, headers: { 'Content-Type': 'application/json' } }
                )
              }
              return new Response(
                JSON.stringify({
                  status: 200,
                  msg: 'success',
                  data: [
                    { stock_id: '9901', date: '2026-12-02' },
                    { stock_id: '9902', date: '2026-12-02' },
                  ],
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
              )
            }
            return new Response(JSON.stringify({ status: 200, msg: 'success', data: [] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            })
          },
        })

        const { governor, sources } = await loadFreshModules()
        const manifestStore = createMemoryManifestStore()
        const run = sources.createRealSources({ spacingOptions: makeSpacing() })
        const certificateFor = useRunCache
          ? (input, opts) => run.certificateFor({ ...input, store: manifestStore }, opts)
          : (input, opts) =>
              buildQuantityActionCertificate({
                ...input,
                failFastOnUnavailable: true,
                queryFinMindDatasetImpl: (dataset, options = {}) =>
                  governor.queryFinMindDataset(dataset, {
                    ...options,
                    requireComplete: true,
                    signal: opts.signal,
                  }),
                store: manifestStore,
              })

        const result = await runPortfolio({
          mode: 'shadow',
          pid: 'golden',
          targetDate: dates[1],
          runId: hpiStore.runIdFrom(dates[1], '2026-12-26T04:00:00.000Z'),
          now: () => SAT_NOON_UTC,
          storeOptions: storeOptionsFor(fakeGcs),
          sources: { ...baseDeps, certificateFor },
          timers: noTimers,
          onProgress: () => {},
        })
        const obs = await hpiStore.readObservation(
          'shadow',
          'golden',
          seed0.head.planHash,
          dates[1],
          storeOptionsFor(fakeGcs)
        )

        // Retry with same run instance fetches the 2nd complete whole-market response
        const parBeforeRetry = finmindCalls.filter(
          (c) => c.dataset === 'TaiwanStockParValueChange'
        ).length
        const retryCert = await certificateFor(
          {
            code: '9902',
            market: 'twse',
            instrumentType: 'equity',
            periodStart: dates[0],
            periodEnd: dates[1],
          },
          { signal: new AbortController().signal }
        )
        const parAfterRetry = finmindCalls.filter(
          (c) => c.dataset === 'TaiwanStockParValueChange'
        ).length

        return {
          outcome: result.outcome,
          outcomeClass: result.outcomeClass,
          obsPayload: obs.payload,
          parCallsFirstRun: parBeforeRetry,
          parCallsAfterRetry: parAfterRetry,
          retryStatus: retryCert.status,
        }
      })

    const cached = await runScenario(true)
    const uncached = await runScenario(false)
    expect(cached.outcome).toBe('storage_unavailable')
    expect(cached.outcomeClass).toBe(2)
    expect(cached.obsPayload).toBeNull()
    expect(cached.parCallsFirstRun).toBe(1)
    expect(cached.parCallsAfterRetry).toBe(2)
    // The complete 2nd whole-market response reveals 9902's par-value row absent from TWSE's empty bulletin.
    expect(cached.retryStatus).toBe('incomplete')
    expect(uncached).toEqual(cached)
  })

  it('m1: cache key trims code only and preserves startDate/endDate whitespace to match governor', async () => {
    const { finmindCalls } = stubFinMindAndTwse()
    const { governor, sources } = await loadFreshModules()
    const query = sources.createFinMindRunQuery()
    const silentDropRecorder = () => {}

    // Distinct startDate whitespace → two separate upstream calls and distinct empty evidence
    const r1 = await query('parValueChange', {
      code: '',
      startDate: '2026-12-01',
      endDate: '2026-12-02',
      silentDropRecorder,
    })
    const r2 = await query('parValueChange', {
      code: '',
      startDate: ' 2026-12-01 ',
      endDate: '2026-12-02',
      silentDropRecorder,
    })
    expect(finmindCalls).toHaveLength(2)
    expect(governor.readFinMindEmptyEvidence(r1)?.startDate).toBe('2026-12-01')
    expect(governor.readFinMindEmptyEvidence(r2)?.startDate).toBe(' 2026-12-01 ')

    // Same code with surrounding whitespace → governor trims code, so cache hits once
    await query('dividend', {
      code: '9901',
      startDate: '2026-12-01',
      endDate: '2026-12-02',
      silentDropRecorder,
    })
    await query('dividend', {
      code: ' 9901 ',
      startDate: '2026-12-01',
      endDate: '2026-12-02',
      silentDropRecorder,
    })
    expect(finmindCalls.filter((c) => c.dataset === 'TaiwanStockDividend')).toHaveLength(1)
  })

  it('m2: full record-by-record, inputHash, and recordHash match between cached and uncached runs when both complete', async () => {
    const dates = makeTradingDays('2026-12-01', 5)
    const codes = ['9901', '9902', '9903']
    const dividendRows = [
      {
        date: dates[2],
        stock_id: '9901',
        StockExDividendTradingDate: dates[2],
        StockEarningsDistribution: 0,
        StockStatutorySurplus: 0,
        CashExDividendTradingDate: dates[2],
        CashEarningsDistribution: 1.5,
      },
    ]

    const runSmallBook = async (useRunCache) =>
      withIsolatedScenarioDir(async () => {
        const baseDeps = makeMiniBook(dates, codes)
        const fakeGcs = createFakeGcs()
        const { finmindCalls } = stubFinMindAndTwse({
          onFinMind: async (entry) => {
            const data =
              entry.dataset === 'TaiwanStockDividend' &&
              entry.code === '9901' &&
              entry.startDate <= dates[2] &&
              entry.endDate >= dates[2]
                ? dividendRows
                : []
            return new Response(JSON.stringify({ status: 200, msg: 'success', data }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            })
          },
        })
        const { governor, sources } = await loadFreshModules()
        const manifestStore = createMemoryManifestStore()
        const run = sources.createRealSources({ spacingOptions: makeSpacing() })
        const certificateFor = useRunCache
          ? (input, opts) => run.certificateFor({ ...input, store: manifestStore }, opts)
          : (input, opts) =>
              buildQuantityActionCertificate({
                ...input,
                failFastOnUnavailable: true,
                queryFinMindDatasetImpl: (dataset, options = {}) =>
                  governor.queryFinMindDataset(dataset, {
                    ...options,
                    requireComplete: true,
                    signal: opts.signal,
                  }),
                store: manifestStore,
              })
        const runSources = { ...baseDeps, certificateFor }

        const t0 = Date.parse('2026-12-26T04:00:00.000Z')
        const r0 = await runPortfolio({
          mode: 'shadow',
          pid: 'golden',
          targetDate: dates[0],
          runId: hpiStore.runIdFrom(dates[0], new Date(t0).toISOString()),
          now: () => t0,
          storeOptions: storeOptionsFor(fakeGcs),
          sources: runSources,
          timers: noTimers,
          onProgress: () => {},
        })
        expect(r0.outcome).toBe('written')

        const t1 = t0 + 10 * 60_000
        const r1 = await runPortfolio({
          mode: 'shadow',
          pid: 'golden',
          targetDate: dates[4],
          runId: hpiStore.runIdFrom(dates[4], new Date(t1).toISOString()),
          now: () => t1,
          storeOptions: storeOptionsFor(fakeGcs),
          sources: runSources,
          timers: noTimers,
          onProgress: () => {},
        })
        expect(r1.outcome).toBe('written')

        const records = []
        for (const d of dates) {
          const obs = await hpiStore.readObservation(
            'shadow',
            'golden',
            r1.head.planHash,
            d,
            storeOptionsFor(fakeGcs)
          )
          records.push(obs.payload)
        }
        return {
          finmindCallCount: finmindCalls.length,
          latestRecordHash: r1.head.latestRecordHash,
          records,
        }
      })

    const cached = await runSmallBook(true)
    const uncached = await runSmallBook(false)
    expect(cached.finmindCallCount).toBe(5 * (3 * 2 + 1)) // 35
    expect(uncached.finmindCallCount).toBe(6 * (3 * 3)) // 54 (day 0 bootstrapped + scanned once in r1)
    expect(cached.finmindCallCount).toBeLessThan(uncached.finmindCallCount)
    expect(cached.latestRecordHash).toBe(uncached.latestRecordHash)
    for (let i = 0; i < dates.length; i += 1) {
      expect(cached.records[i]).toEqual(uncached.records[i])
      expect(cached.records[i].inputHash).toBe(uncached.records[i].inputHash)
      expect(cached.records[i].recordHash).toBe(uncached.records[i].recordHash)
    }
  })
})
