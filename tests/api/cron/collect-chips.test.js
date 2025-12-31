// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../../api/_lib/cron-lock.js', async (importOriginal) => ({
  ...(await importOriginal()),
  withCronLock: async (_name, _options, fn) => fn(),
}))

const { collectChipsSnapshots, handleCollectChips, isAuthorized, sleep } =
  await import('../../../../api/cron/collect-chips.js')

const TEST_CRON_SECRET = 'test-cron-secret'
const SKIP_SECTOR_FLOW = { sectorOuterBudgetMs: 0 }

function makeCronReq(method = 'POST') {
  return {
    method,
    headers: { authorization: `Bearer ${TEST_CRON_SECRET}` },
  }
}

function makeRes() {
  const headers = {}
  let statusCode = 200
  let body
  return {
    setHeader(k, v) {
      headers[k] = v
    },
    status(code) {
      statusCode = code
      return this
    },
    json(payload) {
      body = payload
      return payload
    },
    getStatus() {
      return statusCode
    },
    getBody() {
      return body
    },
    getHeader(k) {
      return headers[k]
    },
    end() {
      return this
    },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.CRON_SECRET = TEST_CRON_SECRET
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('isAuthorized · Bearer token check', () => {
  const originalEnv = { ...process.env }

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  it('fails closed (false) when CRON_SECRET is not set — no fail-open', () => {
    // B3: a missing/empty CRON_SECRET must NOT authorize an anonymous caller to trigger the cron.
    delete process.env.CRON_SECRET
    const req = { headers: {} }
    expect(isAuthorized(req)).toBe(false)
  })

  it('returns true when request has correct Bearer token', () => {
    process.env.CRON_SECRET = 'test-secret-123'
    const req = { headers: { authorization: 'Bearer test-secret-123' } }
    expect(isAuthorized(req)).toBe(true)
  })

  it('returns false when request has wrong Bearer token', () => {
    process.env.CRON_SECRET = 'test-secret-123'
    const req = { headers: { authorization: 'Bearer wrong-secret' } }
    expect(isAuthorized(req)).toBe(false)
  })

  it('returns false when request has no Authorization header', () => {
    process.env.CRON_SECRET = 'test-secret-123'
    const req = { headers: {} }
    expect(isAuthorized(req)).toBe(false)
  })

  it('HOSTILE: returns false when Authorization header is malformed', () => {
    process.env.CRON_SECRET = 'test-secret-123'
    const req = { headers: { authorization: 'Basic dGVzdDpzZWNyZXQ=' } }
    expect(isAuthorized(req)).toBe(false)
  })

  it('HOSTILE: returns false when Authorization has Bearer but no token', () => {
    process.env.CRON_SECRET = 'test-secret-123'
    const req = { headers: { authorization: 'Bearer ' } }
    expect(isAuthorized(req)).toBe(false)
  })
})

describe('collectChipsSnapshots · core logic with injected dependencies', () => {
  it('writes one blob with correct holdings map on all-success path', async () => {
    const trackedStocks = [
      { code: '2330', name: '台積電' },
      { code: '2454', name: '聯發科' },
    ]

    const buildRecord = vi.fn(async (code) => ({
      code,
      inst: 1000,
      big: 1.0,
      margin: -2.0,
      verdict: '集中',
      tone: 'cta',
      reason: 'test',
      isFallback: false,
      status: 'ok',
      sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
    }))

    const writeSnapshot = vi.fn(async () => {})
    const pruneSnapshots = vi.fn(async () => ({ deleted: [] }))

    const summary = await collectChipsSnapshots({
      trackedStocks,
      date: '2026-06-10',
      startDate: '2026-06-01',
      endDate: '2026-06-10',
      buildRecord,
      writeSnapshot,
      pruneSnapshots,
      concurrency: 3,
      pauseMs: 0,
    })

    expect(summary.total).toBe(2)
    expect(summary.succeeded).toBe(2)
    expect(summary.failed).toBe(0)
    expect(buildRecord.mock.calls[0][1]).toMatchObject({
      includePriceSanity: true,
      priceStartDate: '2026-05-27',
      priceEndDate: '2026-06-10',
    })
    // Core chips still use the original shorter window; price gets the focus
    // window so the later focus phase can hit fetchChipPriceSeries' TTL cache.
    expect(buildRecord.mock.calls[0][1].startDate).toBe('2026-06-01')

    // writeSnapshot should be called once with correct payload
    expect(writeSnapshot).toHaveBeenCalledOnce()
    const [calledDate, calledPayload] = writeSnapshot.mock.calls[0]
    expect(calledDate).toBe('2026-06-10')
    expect(calledPayload.date).toBe('2026-06-10')
    expect(calledPayload.holdings['2330'].code).toBe('2330')
    expect(calledPayload.holdings['2454'].code).toBe('2454')
    expect(calledPayload.meta.source).toBe('collect-chips-cron')
    expect(calledPayload.meta.total).toBe(2)
    expect(calledPayload.meta.failed).toBe(0)

    // prune should be called after write
    expect(pruneSnapshots).toHaveBeenCalledOnce()
    expect(pruneSnapshots.mock.calls[0][0]).toBe(20)
  })

  it('calls markCronSuccess on all-success path', async () => {
    const trackedStocks = [{ code: '2330', name: '台積電' }]
    const buildRecord = vi.fn(async (code) => ({
      code,
      inst: 1000,
      big: 1.0,
      margin: -2.0,
      verdict: '集中',
      tone: 'cta',
      reason: 'test',
      isFallback: false,
      status: 'ok',
      sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
    }))
    const writeSnapshot = vi.fn(async () => {})
    const pruneSnapshots = vi.fn(async () => ({ deleted: [] }))
    const markCronSuccessImpl = vi.fn(async () => {})

    // This test verifies the handler path, not collectChipsSnapshots directly
    // (markCronSuccess is called in handleCollectChips, not collectChipsSnapshots)
    const req = makeCronReq()
    const res = makeRes()
    const loadTrackedStocks = vi.fn(async () => ({ trackedStocks, source: 'test' }))

    await handleCollectChips(req, res, {
      ...SKIP_SECTOR_FLOW,
      loadTrackedStocks,
      buildRecord,
      writeSnapshot,
      pruneSnapshots,
      markCronSuccessImpl,
      date: '2026-06-10',
      startDate: '2026-06-01',
      endDate: '2026-06-10',
    })

    expect(res.getStatus()).toBe(200)
    expect(markCronSuccessImpl).toHaveBeenCalledOnce()
  })

  it('broad degradation (1 of 2 usable = 50% < ratio floor) → cron FAILURE + 500', async () => {
    // Reconciled honest policy (2026-06-13): a SINGLE thin-stock coreDegraded no
    // longer reds the cron (see the baseline test below). But here half the tiny
    // universe is unusable (fetch_failed), so usableRatio 0.5 < 0.8 floor → this
    // is genuine broad degradation and stays a FAILURE. fetchFailed=1 is NOT over
    // its cap (max(1,ceil(2*.05))=1), so the reason is the ratio floor, not the
    // fetch cap.
    const trackedStocks = [
      { code: '2330', name: '台積電' },
      { code: 'BROKEN', name: '壞掉' },
    ]
    const buildRecord = vi.fn(async (code) =>
      code === 'BROKEN'
        ? {
            code,
            inst: null,
            big: null,
            margin: null,
            verdict: '觀察',
            tone: 'iron',
            reason: '資料來源連線失敗，請稍後重試',
            isFallback: true,
            status: 'fetch_failed',
            sources: { institutional: 'failed', margin: 'failed', tdcc: 'failed' },
          }
        : {
            code,
            inst: 1000,
            big: 1.0,
            margin: -2.0,
            verdict: '集中',
            tone: 'cta',
            status: 'ok',
            sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
          }
    )
    const writeSnapshot = vi.fn(async () => {})
    const pruneSnapshots = vi.fn(async () => ({ deleted: [] }))
    const markCronSuccessImpl = vi.fn(async () => {})
    const markCronFailureImpl = vi.fn(async () => {})

    const res = makeRes()
    await handleCollectChips(makeCronReq(), res, {
      ...SKIP_SECTOR_FLOW,
      loadTrackedStocks: vi.fn(async () => ({ trackedStocks, source: 'test' })),
      buildRecord,
      writeSnapshot,
      pruneSnapshots,
      markCronSuccessImpl,
      markCronFailureImpl,
      date: '2026-06-10',
      startDate: '2026-06-01',
      endDate: '2026-06-10',
    })

    // Good stock is still cached (blob written)...
    expect(writeSnapshot).toHaveBeenCalledOnce()
    // ...but the cron is surfaced as a FAILURE so ops sees the hole.
    expect(markCronSuccessImpl).not.toHaveBeenCalled()
    expect(markCronFailureImpl).toHaveBeenCalledOnce()
    expect(res.getStatus()).toBe(500)
    expect(res.getBody().failed).toBe(1)
    // Structured reason surfaces in the body AND rides on the error to the marker.
    expect(res.getBody().reason).toBe('usable_ratio_floor')
    expect(markCronFailureImpl.mock.calls[0][1].reason).toBe('usable_ratio_floor')
  })

  it('preserves an explicit null priceWindowDeltaPct in the written snapshot (not Number(null)=0) (fake-0 #10)', async () => {
    // A successful chip record whose price-window sanity is unavailable (null) must NOT be persisted as a
    // fabricated "0% flat window" that a later consumer can't distinguish from a real flat day.
    const trackedStocks = [{ code: '2330', name: '台積電' }]
    const buildRecord = vi.fn(async (code) => ({
      code,
      inst: 1000,
      big: 1.0,
      margin: -2.0,
      verdict: '集中',
      tone: 'cta',
      status: 'ok',
      priceWindowDeltaPct: null, // price-window sanity unavailable this run
      sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
    }))
    const writeSnapshot = vi.fn(async () => {})
    const res = makeRes()
    await handleCollectChips(makeCronReq(), res, {
      ...SKIP_SECTOR_FLOW,
      loadTrackedStocks: vi.fn(async () => ({ trackedStocks, source: 'test' })),
      buildRecord,
      writeSnapshot,
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      markCronSuccessImpl: vi.fn(async () => {}),
      date: '2026-06-10',
      startDate: '2026-06-01',
      endDate: '2026-06-10',
    })
    const [, calledPayload] = writeSnapshot.mock.calls[0]
    expect(calledPayload.holdings['2330'].priceWindowDeltaPct).toBeNull()
  })

  it('thin-stock baseline (few coreDegraded, ratio fine) → cron SUCCESS + 200 (no more daily false-red)', async () => {
    // THE regression that motivated this policy: in production 1-4 thin stocks
    // miss a margin/inst source every run (coreDegraded). Under the old
    // `failed > 0 → 500` rule this reddened the marker daily. Now: snapshot is
    // serveable (ratio 9/10 = 0.9 ≥ 0.8, coreDegraded 1 ≤ cap 3) → 200 + success,
    // with the degradation surfaced honestly (status='degraded') not hidden.
    const trackedStocks = Array.from({ length: 10 }, (_, i) => ({ code: `200${i}`, name: `s${i}` }))
    const buildRecord = vi.fn(async (code) =>
      code === '2009'
        ? {
            code,
            inst: null, // margin present, inst missing → coreDegraded (NOT fetch_failed)
            big: 1,
            margin: -2,
            verdict: '觀察',
            tone: 'iron',
            status: 'partial',
            sources: { institutional: 'timeout', margin: 'ok', tdcc: 'ok' },
          }
        : {
            code,
            inst: 1000,
            big: 1,
            margin: -2,
            verdict: '集中',
            tone: 'cta',
            status: 'ok',
            sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
          }
    )
    const markCronSuccessImpl = vi.fn(async () => {})
    const markCronFailureImpl = vi.fn(async () => {})

    const res = makeRes()
    await handleCollectChips(makeCronReq(), res, {
      ...SKIP_SECTOR_FLOW,
      loadTrackedStocks: vi.fn(async () => ({ trackedStocks, source: 'test' })),
      buildRecord,
      writeSnapshot: vi.fn(async () => {}),
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      markCronSuccessImpl,
      markCronFailureImpl,
      date: '2026-06-10',
      startDate: '2026-06-01',
      endDate: '2026-06-10',
    })

    expect(res.getStatus()).toBe(200)
    expect(markCronSuccessImpl).toHaveBeenCalledOnce()
    expect(markCronFailureImpl).not.toHaveBeenCalled()
    expect(res.getBody().succeeded).toBe(9)
    expect(res.getBody().coreDegraded).toBe(1)
    // Honest: success, but flagged degraded (consumed by the amber fast-follow).
    expect(res.getBody().status).toBe('degraded')
    expect(res.getBody().degradedReason).toBe('core_degraded_present')
  })

  it('heavy upstream outage (fetchFailed over cap) → cron FAILURE + 500 (fetch_failed_cap)', async () => {
    // 8 of 10 stocks all-sources-down → fetchFailed 8 > cap max(1,ceil(10*.05))=1.
    // This is a real incident (TWSE broadly down), so it stays red.
    const trackedStocks = Array.from({ length: 10 }, (_, i) => ({ code: `300${i}`, name: `s${i}` }))
    const buildRecord = vi.fn(async (code) =>
      code === '3000' || code === '3001'
        ? {
            code,
            inst: 1000,
            big: 1,
            margin: -2,
            status: 'ok',
            sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
          }
        : {
            code,
            inst: null,
            big: null,
            margin: null,
            verdict: '觀察',
            tone: 'iron',
            isFallback: true,
            status: 'fetch_failed',
            sources: { institutional: 'failed', margin: 'failed', tdcc: 'failed' },
          }
    )
    const markCronSuccessImpl = vi.fn(async () => {})
    const markCronFailureImpl = vi.fn(async () => {})

    const res = makeRes()
    await handleCollectChips(makeCronReq(), res, {
      ...SKIP_SECTOR_FLOW,
      loadTrackedStocks: vi.fn(async () => ({ trackedStocks, source: 'test' })),
      buildRecord,
      writeSnapshot: vi.fn(async () => {}),
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      markCronSuccessImpl,
      markCronFailureImpl,
      date: '2026-06-10',
      startDate: '2026-06-01',
      endDate: '2026-06-10',
    })

    expect(res.getStatus()).toBe(500)
    expect(markCronSuccessImpl).not.toHaveBeenCalled()
    expect(res.getBody().reason).toBe('fetch_failed_cap')
    expect(markCronFailureImpl.mock.calls[0][1].reason).toBe('fetch_failed_cap')
  })

  it('time-budget truncation → marks cron FAILURE + 500 (incomplete cache is not a green light)', async () => {
    // All processed stocks succeed, but the budget cuts the run short → some
    // codes never ran → cache is incomplete → must surface as failure.
    const buildRecord = vi.fn(async (code) => ({
      code,
      inst: 1,
      margin: 1,
      big: 1,
      status: 'ok',
      sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
    }))
    const markCronSuccessImpl = vi.fn(async () => {})
    const markCronFailureImpl = vi.fn(async () => {})
    let t = 0
    const clock = () => {
      const v = t
      t += 40
      return v
    }

    const res = makeRes()
    await handleCollectChips(makeCronReq(), res, {
      ...SKIP_SECTOR_FLOW,
      loadTrackedStocks: vi.fn(async () => ({
        trackedStocks: Array.from({ length: 9 }, (_, i) => ({ code: `200${i}`, name: `s${i}` })),
        source: 'test',
      })),
      buildRecord,
      writeSnapshot: vi.fn(async () => {}),
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      markCronSuccessImpl,
      markCronFailureImpl,
      concurrency: 3,
      pauseMs: 0,
      maxJobMs: 100,
      clock,
      date: '2026-06-10',
    })

    expect(res.getBody().skippedTimeBudget).toBeGreaterThan(0)
    expect(markCronSuccessImpl).not.toHaveBeenCalled()
    expect(markCronFailureImpl).toHaveBeenCalledOnce()
    expect(res.getStatus()).toBe(500)
    // Time-budget truncation keeps its own red trigger (capacity signal), named.
    expect(res.getBody().reason).toBe('time_budget_skipped')
    expect(markCronFailureImpl.mock.calls[0][1].reason).toBe('time_budget_skipped')
  })

  it('single stock failure → still writes blob with fetch_failed placeholder for that stock', async () => {
    const trackedStocks = [
      { code: '2330', name: '台積電' },
      { code: 'BROKEN', name: '壞掉' },
    ]

    const buildRecord = vi.fn(async (code) => {
      if (code === 'BROKEN') {
        throw new Error('catastrophic adapter bug')
      }
      return {
        code,
        inst: 1000,
        big: 1.0,
        margin: -2.0,
        verdict: '集中',
        tone: 'cta',
        reason: 'test',
        isFallback: false,
        status: 'ok',
        sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
      }
    })

    const writeSnapshot = vi.fn(async () => {})
    const pruneSnapshots = vi.fn(async () => ({ deleted: [] }))

    const summary = await collectChipsSnapshots({
      trackedStocks,
      date: '2026-06-10',
      buildRecord,
      writeSnapshot,
      pruneSnapshots,
      retainDays: 10,
      concurrency: 3,
      pauseMs: 0,
    })

    expect(summary.total).toBe(2)
    expect(summary.succeeded).toBe(1)
    expect(summary.failed).toBe(1)

    // Blob should still be written
    expect(writeSnapshot).toHaveBeenCalledOnce()
    const [, calledPayload] = writeSnapshot.mock.calls[0]
    expect(calledPayload.holdings['2330'].status).toBe('ok')
    expect(calledPayload.holdings['BROKEN'].status).toBe('fetch_failed')
    expect(calledPayload.holdings['BROKEN'].verdict).toBe('觀察')
    expect(calledPayload.holdings['BROKEN'].latestForeignLots).toBeNull()
    expect(calledPayload.holdings['BROKEN'].priceWindowDeltaPct).toBeNull()
    expect(calledPayload.holdings['BROKEN'].institutional).toEqual({
      foreign: null,
      investment: null,
      dealer: null,
      total: null,
    })
  })

  it('DENYLIST: excludes only ETF/權證, keeps 股票 + market-type labels (listed)', async () => {
    const buildRecord = vi.fn(async (code) => ({
      code,
      inst: 1,
      margin: 1,
      big: 1,
      status: 'ok',
      sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
    }))
    const writeSnapshot = vi.fn(async () => {})

    const summary = await collectChipsSnapshots({
      trackedStocks: [
        // Live-sync types 台積電 as 'listed' (NOT '股票') — an allowlist dropped
        // it; the canonical denylist must keep it.
        { code: '2330', name: '台積電', type: 'listed' },
        { code: '2454', name: '聯發科', type: '股票' },
        { code: '6505', name: '台塑化' }, // no type → kept
        // Non-stocks (canonical instrument-type keys): excluded.
        { code: '0050', name: '元大台灣50', type: 'ETF' },
        { code: '00635U', name: '期元大S&P原油正2', type: 'etf' }, // case-insensitive
        { code: '030001', name: '某某認購', type: '權證' },
        { code: '030002', name: '異體字認購', type: '權証' }, // 異體字 variant
        { code: 'TWII', name: '加權指數', type: '指數' },
        { code: 'B001', name: '某某債', type: '債券' },
        { code: '0051', name: '某某ETF指數', type: 'ETF/指數' }, // combined bucket label
      ],
      date: '2026-06-10',
      buildRecord,
      writeSnapshot,
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      pauseMs: 0,
    })

    // Keep 2330(listed) + 2454(股票) + 6505(untyped); skip 2 ETF + 2 權證(含異體字) + 指數 + 債券 + ETF/指數.
    expect(summary.total).toBe(3)
    expect(summary.skippedNonStock).toBe(7)
    const builtCodes = buildRecord.mock.calls.map((c) => c[0]).sort()
    expect(builtCodes).toEqual(['2330', '2454', '6505'])
    const [, payload] = writeSnapshot.mock.calls[0]
    expect(Object.keys(payload.holdings).sort()).toEqual(['2330', '2454', '6505'])
  })

  it('keeps a stock whose type has surrounding whitespace (defensive trim)', async () => {
    const buildRecord = vi.fn(async (code) => ({
      code,
      inst: 1,
      margin: 1,
      big: 1,
      status: 'ok',
      sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
    }))
    const summary = await collectChipsSnapshots({
      trackedStocks: [
        { code: '2330', name: '台積電', type: '股票 ' },
        { code: '2454', name: '聯發科', type: ' 股票' },
      ],
      date: '2026-06-10',
      buildRecord,
      writeSnapshot: vi.fn(async () => {}),
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      pauseMs: 0,
    })
    expect(summary.total).toBe(2)
    expect(summary.skippedNonStock).toBe(0)
  })

  it('time budget: stops starting batches once maxJobMs is exceeded, writes the partial snapshot', async () => {
    const buildRecord = vi.fn(async (code) => ({
      code,
      inst: 1,
      margin: 1,
      big: 1,
      status: 'ok',
      sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
    }))
    const writeSnapshot = vi.fn(async () => {})
    // Fake clock advancing 40ms per call: jobStart=0, batch checks at 40, 80,
    // 120ms. The 120ms check crosses the 100ms budget → 3rd batch skipped.
    let t = 0
    const clock = () => {
      const v = t
      t += 40
      return v
    }

    const summary = await collectChipsSnapshots({
      trackedStocks: Array.from({ length: 9 }, (_, i) => ({ code: `100${i}`, name: `s${i}` })),
      date: '2026-06-10',
      buildRecord,
      writeSnapshot,
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      concurrency: 3,
      pauseMs: 0,
      maxJobMs: 100,
      clock,
    })

    // jobStart=0; batch0 check @0 (<100, run), batch1 check @60 (<100, run),
    // batch2 check @120 (>=100, skip). So 6 of 9 processed, 3 skipped.
    expect(summary.skippedTimeBudget).toBe(3)
    expect(buildRecord).toHaveBeenCalledTimes(6)
    // Partial snapshot still written.
    expect(writeSnapshot).toHaveBeenCalledOnce()
  })

  it('core-degraded partial (法人/融資 source failed) counts as FAILED, not succeeded', async () => {
    // A record the endpoint would re-fetch (institutional source down) must NOT
    // be a green tick — otherwise a TWSE-T86 outage hides behind a success
    // marker. TDCC-only gaps stay succeeded (legitimately missing).
    const buildRecord = vi.fn(async (code) => {
      if (code === 'DEGRADED') {
        return {
          code,
          inst: null,
          big: 1,
          margin: -2,
          verdict: '觀察',
          tone: 'iron',
          status: 'partial',
          sources: { institutional: 'timeout', margin: 'ok', tdcc: 'ok' },
        }
      }
      if (code === 'TDCC_GAP') {
        return {
          code,
          inst: 100,
          big: null,
          margin: -2,
          verdict: '集中',
          tone: 'cta',
          status: 'partial',
          sources: { institutional: 'ok', margin: 'ok', tdcc: 'sponsor-gated' },
        }
      }
      return {
        code,
        inst: 1,
        big: 1,
        margin: 1,
        verdict: '集中',
        tone: 'cta',
        status: 'ok',
        sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
      }
    })

    const summary = await collectChipsSnapshots({
      trackedStocks: [
        { code: '2330', name: '台積電' },
        { code: 'DEGRADED', name: '核心降級' },
        { code: 'TDCC_GAP', name: '大戶缺' },
      ],
      date: '2026-06-10',
      buildRecord,
      writeSnapshot: vi.fn(async () => {}),
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      pauseMs: 0,
    })

    // 2330 ok + TDCC_GAP (core ok) → succeeded; DEGRADED (institutional down) → failed.
    expect(summary.succeeded).toBe(2)
    expect(summary.failed).toBe(1)
    expect(summary.coreDegraded).toBe(1)
    expect(summary.fetchFailed).toBe(0)
  })

  it('threads ONE clock: date + generatedAt both derive from injected `now`', async () => {
    const buildRecord = vi.fn(async (code) => ({
      code,
      inst: 1,
      big: 1,
      margin: 1,
      verdict: '集中',
      tone: 'cta',
      status: 'ok',
      sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
    }))
    const writeSnapshot = vi.fn(async () => {})
    const pruneSnapshots = vi.fn(async () => ({ deleted: [] }))

    // 14:00 UTC = 22:00 Taipei same day → date 2026-06-10.
    await collectChipsSnapshots({
      trackedStocks: [{ code: '2330', name: '台積電' }],
      now: '2026-06-10T14:00:00.000Z',
      buildRecord,
      writeSnapshot,
      pruneSnapshots,
      pauseMs: 0,
    })
    const [date, payload] = writeSnapshot.mock.calls[0]
    expect(date).toBe('2026-06-10')
    expect(payload.date).toBe('2026-06-10')
    expect(payload.generatedAt).toBe('2026-06-10T14:00:00.000Z')

    // Cross-midnight: 16:30 UTC = 00:30 Taipei NEXT day → date rolls to 06-11,
    // but date + generatedAt still come from the SAME injected clock (no
    // today-date key paired with a yesterday generatedAt).
    writeSnapshot.mockClear()
    await collectChipsSnapshots({
      trackedStocks: [{ code: '2330', name: '台積電' }],
      now: '2026-06-10T16:30:00.000Z',
      buildRecord,
      writeSnapshot,
      pruneSnapshots,
      pauseMs: 0,
    })
    const [date2, payload2] = writeSnapshot.mock.calls[0]
    expect(date2).toBe('2026-06-11')
    expect(payload2.generatedAt).toBe('2026-06-10T16:30:00.000Z')
  })

  it('HOSTILE: ALL stocks fail → throws error, does NOT write blob (avoids polluting cache)', async () => {
    const trackedStocks = [
      { code: 'BROKEN_1', name: '壞1' },
      { code: 'BROKEN_2', name: '壞2' },
    ]

    const buildRecord = vi.fn(async (code) => {
      throw new Error(`fetch failed for ${code}`)
    })

    const writeSnapshot = vi.fn(async () => {})
    const pruneSnapshots = vi.fn(async () => ({ deleted: [] }))

    await expect(
      collectChipsSnapshots({
        trackedStocks,
        date: '2026-06-10',
        buildRecord,
        writeSnapshot,
        pruneSnapshots,
        retainDays: 10,
        concurrency: 3,
        pauseMs: 0,
      })
    ).rejects.toThrow('all 2 stock refreshes failed')

    // Critical guard: blob must NOT be written when everything fails
    expect(writeSnapshot).not.toHaveBeenCalled()
  })

  it('HOSTILE: buildRecord throws → normalized to fetch_failed record, blob still written', async () => {
    const trackedStocks = [{ code: '2330', name: '台積電' }]

    const buildRecord = vi.fn(async (code) => {
      throw new Error('catastrophic adapter bug')
    })

    const writeSnapshot = vi.fn(async () => {})
    const pruneSnapshots = vi.fn(async () => ({ deleted: [] }))

    // When ALL stocks fail (even with thrown errors), it should throw
    await expect(
      collectChipsSnapshots({
        trackedStocks,
        date: '2026-06-10',
        buildRecord,
        writeSnapshot,
        pruneSnapshots,
        retainDays: 10,
        concurrency: 3,
        pauseMs: 0,
      })
    ).rejects.toThrow('all 1 stock refreshes failed')

    expect(writeSnapshot).not.toHaveBeenCalled()
  })

  it('prune is called after successful write (retention policy enforcement)', async () => {
    const trackedStocks = [{ code: '2330', name: '台積電' }]
    const buildRecord = vi.fn(async (code) => ({
      code,
      inst: 1000,
      big: 1.0,
      margin: -2.0,
      verdict: '集中',
      tone: 'cta',
      reason: 'test',
      isFallback: false,
      status: 'ok',
      sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
    }))
    const writeSnapshot = vi.fn(async () => {})
    const pruneSnapshots = vi.fn(async () => ({ deleted: ['old-snapshot.json'] }))

    const summary = await collectChipsSnapshots({
      trackedStocks,
      date: '2026-06-10',
      buildRecord,
      writeSnapshot,
      pruneSnapshots,
      retainDays: 5,
      concurrency: 3,
      pauseMs: 0,
    })

    expect(pruneSnapshots).toHaveBeenCalledOnce()
    expect(pruneSnapshots.mock.calls[0][0]).toBe(5)
    expect(summary.pruned).toBe(1)
  })

  it('HOSTILE: prune failure does NOT fail the cron (best-effort prune)', async () => {
    const trackedStocks = [{ code: '2330', name: '台積電' }]
    const buildRecord = vi.fn(async (code) => ({
      code,
      inst: 1000,
      big: 1.0,
      margin: -2.0,
      verdict: '集中',
      tone: 'cta',
      reason: 'test',
      isFallback: false,
      status: 'ok',
      sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
    }))
    const writeSnapshot = vi.fn(async () => {})
    const pruneSnapshots = vi.fn(async () => {
      throw new Error('prune I/O error')
    })

    const summary = await collectChipsSnapshots({
      trackedStocks,
      date: '2026-06-10',
      buildRecord,
      writeSnapshot,
      pruneSnapshots,
      retainDays: 10,
      concurrency: 3,
      pauseMs: 0,
    })

    // Cron should succeed even if prune fails
    expect(summary.succeeded).toBe(1)
    expect(summary.pruneError).toContain('prune I/O error')
    expect(writeSnapshot).toHaveBeenCalledOnce()
  })

  it('writeSnapshot throws → error includes summary info', async () => {
    const trackedStocks = [{ code: '2330', name: '台積電' }]
    const buildRecord = vi.fn(async (code) => ({
      code,
      inst: 1000,
      big: 1.0,
      margin: -2.0,
      verdict: '集中',
      tone: 'cta',
      reason: 'test',
      isFallback: false,
      status: 'ok',
      sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
    }))
    const writeSnapshot = vi.fn(async () => {
      throw new Error('disk full')
    })
    const pruneSnapshots = vi.fn(async () => ({ deleted: [] }))

    await expect(
      collectChipsSnapshots({
        trackedStocks,
        date: '2026-06-10',
        buildRecord,
        writeSnapshot,
        pruneSnapshots,
        retainDays: 10,
        concurrency: 3,
        pauseMs: 0,
      })
    ).rejects.toThrow('snapshot write failed')

    const error = await collectChipsSnapshots({
      trackedStocks,
      date: '2026-06-10',
      buildRecord,
      writeSnapshot,
      pruneSnapshots,
      retainDays: 10,
      concurrency: 3,
      pauseMs: 0,
    }).catch((e) => e)

    expect(error.summary).toBeDefined()
    expect(error.summary.succeeded).toBe(1)
    expect(error.cause.message).toBe('disk full')
  })

  it('concurrency batching processes stocks in groups with pause between batches', async () => {
    const trackedStocks = [
      { code: '2330', name: '台積電' },
      { code: '2454', name: '聯發科' },
      { code: '2317', name: '鴻海' },
      { code: '2002', name: '中鋼' },
    ]

    const buildRecord = vi.fn(async (code) => ({
      code,
      inst: 1000,
      big: 1.0,
      margin: -2.0,
      verdict: '集中',
      tone: 'cta',
      reason: 'test',
      isFallback: false,
      status: 'ok',
      sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
    }))

    const writeSnapshot = vi.fn(async () => {})
    const pruneSnapshots = vi.fn(async () => ({ deleted: [] }))
    const sleepFn = vi.fn(async () => {})

    const summary = await collectChipsSnapshots({
      trackedStocks,
      date: '2026-06-10',
      buildRecord,
      writeSnapshot,
      pruneSnapshots,
      retainDays: 10,
      concurrency: 2, // batch size of 2
      pauseMs: 250,
      sleepFn,
    })

    expect(summary.total).toBe(4)
    expect(summary.succeeded).toBe(4)

    // With 4 stocks and batch size 2, there should be 1 pause (between batch 1 and 2)
    expect(sleepFn).toHaveBeenCalledOnce()
    expect(sleepFn.mock.calls[0][0]).toBe(250)
  })

  it('HOSTILE: empty trackedStocks → writes empty holdings blob', async () => {
    const trackedStocks = []
    const buildRecord = vi.fn(async (code) => ({
      code,
      inst: 1000,
      big: 1.0,
      margin: -2.0,
      verdict: '集中',
      tone: 'cta',
      reason: 'test',
      isFallback: false,
      status: 'ok',
      sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
    }))
    const writeSnapshot = vi.fn(async () => {})
    const pruneSnapshots = vi.fn(async () => ({ deleted: [] }))

    const summary = await collectChipsSnapshots({
      trackedStocks,
      date: '2026-06-10',
      buildRecord,
      writeSnapshot,
      pruneSnapshots,
      retainDays: 10,
      concurrency: 3,
      pauseMs: 0,
    })

    expect(summary.total).toBe(0)
    expect(summary.succeeded).toBe(0)
    expect(summary.failed).toBe(0)

    expect(writeSnapshot).toHaveBeenCalledOnce()
    const [, calledPayload] = writeSnapshot.mock.calls[0]
    expect(calledPayload.holdings).toEqual({})
    expect(calledPayload.meta.total).toBe(0)
  })

  it('HOSTILE: normalizeRecord handles invalid builder output gracefully', async () => {
    const trackedStocks = [{ code: '2330', name: '台積電' }]

    const buildRecord = vi.fn(async (code) => null) // Invalid: returns null

    const writeSnapshot = vi.fn(async () => {})
    const pruneSnapshots = vi.fn(async () => ({ deleted: [] }))

    // When ALL stocks fail (even with thrown errors), it should throw and NOT write blob
    await expect(
      collectChipsSnapshots({
        trackedStocks,
        date: '2026-06-10',
        buildRecord,
        writeSnapshot,
        pruneSnapshots,
        retainDays: 10,
        concurrency: 3,
        pauseMs: 0,
      })
    ).rejects.toThrow('all 1 stock refreshes failed')

    // No blob should be written when all stocks fail
    expect(writeSnapshot).not.toHaveBeenCalled()
  })
})

describe('handleCollectChips · HTTP handler integration', () => {
  it('OPTIONS request → 200 with CORS headers', async () => {
    const req = { method: 'OPTIONS', headers: {} }
    const res = makeRes()

    delete process.env.CRON_SECRET

    await handleCollectChips(req, res)

    expect(res.getStatus()).toBe(200)
    expect(res.getHeader('Access-Control-Allow-Origin')).toBe('*')
    expect(res.getHeader('Access-Control-Allow-Methods')).toBe('GET, POST, OPTIONS')
  })

  it('non-POST/GET/OPTIONS → 405 Method not allowed', async () => {
    const req = { method: 'PUT', headers: {} }
    const res = makeRes()

    delete process.env.CRON_SECRET

    await handleCollectChips(req, res)

    expect(res.getStatus()).toBe(405)
    expect(res.getBody().error).toBe('Method not allowed')
  })

  it('wrong Bearer token → 401 Unauthorized', async () => {
    process.env.CRON_SECRET = 'correct-secret'
    const req = { method: 'POST', headers: { authorization: 'Bearer wrong-secret' } }
    const res = makeRes()

    await handleCollectChips(req, res)

    expect(res.getStatus()).toBe(401)
    expect(res.getBody().error).toBe('Unauthorized')
  })

  it('writeSnapshot throws in handler → markCronFailure + 500', async () => {
    const trackedStocks = [{ code: '2330', name: '台積電' }]
    const buildRecord = vi.fn(async (code) => ({
      code,
      inst: 1000,
      big: 1.0,
      margin: -2.0,
      verdict: '集中',
      tone: 'cta',
      reason: 'test',
      isFallback: false,
      status: 'ok',
      sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
    }))
    const writeSnapshot = vi.fn(async () => {
      throw new Error('disk I/O error')
    })
    const pruneSnapshots = vi.fn(async () => ({ deleted: [] }))
    const markCronFailureImpl = vi.fn(async () => {})
    const loadTrackedStocks = vi.fn(async () => ({ trackedStocks, source: 'test' }))

    const req = makeCronReq()
    const res = makeRes()

    await handleCollectChips(req, res, {
      ...SKIP_SECTOR_FLOW,
      loadTrackedStocks,
      buildRecord,
      writeSnapshot,
      pruneSnapshots,
      markCronFailureImpl,
      date: '2026-06-10',
      startDate: '2026-06-01',
      endDate: '2026-06-10',
    })

    expect(res.getStatus()).toBe(500)
    expect(markCronFailureImpl).toHaveBeenCalledOnce()
    // Error message comes from buildWriteFailedError which includes original cause
    expect(res.getBody().error).toContain('snapshot write failed')
  })

  it('HOSTILE: no CRON_SECRET set → rejected 401 (fail-closed, no open mode)', async () => {
    const trackedStocks = [{ code: '2330', name: '台積電' }]
    const buildRecord = vi.fn(async (code) => ({
      code,
      inst: 1000,
      big: 1.0,
      margin: -2.0,
      verdict: '集中',
      tone: 'cta',
      reason: 'test',
      isFallback: false,
      status: 'ok',
      sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
    }))
    const writeSnapshot = vi.fn(async () => {})
    const pruneSnapshots = vi.fn(async () => ({ deleted: [] }))
    const loadTrackedStocks = vi.fn(async () => ({ trackedStocks, source: 'test' }))
    const resolveRequestOrigin = vi.fn(() => 'http://localhost:3000')
    const markCronSuccessImpl = vi.fn(async () => {}) // Mock to avoid BLOB token requirement

    const req = { method: 'POST', headers: {} } // No Authorization header
    const res = makeRes()

    delete process.env.CRON_SECRET

    await handleCollectChips(req, res, {
      ...SKIP_SECTOR_FLOW,
      loadTrackedStocks,
      buildRecord,
      writeSnapshot,
      pruneSnapshots,
      resolveRequestOrigin,
      markCronSuccessImpl,
      date: '2026-06-10',
      startDate: '2026-06-01',
      endDate: '2026-06-10',
    })

    // B3: an unset CRON_SECRET must fail closed — the anonymous request is rejected, cron does not run.
    expect(res.getStatus()).toBe(401)
  })
})

describe('sleep · utility function', () => {
  it('resolves after specified milliseconds', async () => {
    const start = Date.now()
    await sleep(50)
    const elapsed = Date.now() - start
    expect(elapsed).toBeGreaterThanOrEqual(45)
    expect(elapsed).toBeLessThan(100)
  }, 5_000)
})

describe('handleCollectChips · W1 focus phase (R31 contract)', () => {
  const okRecord = (code) => ({
    code,
    inst: 1000,
    big: 1.0,
    margin: -2.0,
    verdict: '集中',
    tone: 'cta',
    status: 'ok',
    sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
  })

  function makeRes2() {
    let statusCode = 200
    let body
    return {
      setHeader() {},
      status(c) {
        statusCode = c
        return this
      },
      json(p) {
        body = p
        return p
      },
      end() {},
      getStatus: () => statusCode,
      getBody: () => body,
    }
  }

  it('computes focus per portfolio from records and PATCHES it (never full rewrite)', async () => {
    const focus = { me: { version: 1, cards: [], scope: {}, provenance: {} } }
    const computeFocus = vi.fn(async () => focus)
    const patchSnapshot = vi.fn(async () => ({ versionToken: 'v2' }))
    const buildRecord = vi.fn(async (code) => okRecord(code))
    const res = makeRes2()

    await handleCollectChips(makeCronReq(), res, {
      ...SKIP_SECTOR_FLOW,
      loadTrackedStocks: vi.fn(async () => ({
        trackedStocks: [{ code: '2330', name: '台積電' }],
        records: [{ portfolioId: 'me', trackedStocks: [{ code: '2330', name: '台積電' }] }],
        source: 'test',
      })),
      buildRecord,
      writeSnapshot: vi.fn(async () => {}),
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      markCronSuccessImpl: vi.fn(async () => {}),
      computeFocus,
      patchSnapshot,
      date: '2026-06-12',
      startDate: '2026-06-01',
      endDate: '2026-06-12',
    })

    expect(res.getStatus()).toBe(200)
    expect(computeFocus).toHaveBeenCalledOnce()
    const arg = computeFocus.mock.calls[0][0]
    expect(arg.portfolios).toEqual([expect.objectContaining({ portfolioId: 'me' })])
    expect(arg.primaryPortfolioId).toBe('me')
    expect(buildRecord.mock.calls[0][1]).toMatchObject({
      includePriceSanity: true,
      priceStartDate: arg.startDate,
      priceEndDate: '2026-06-12',
    })
    // PATCH (field update), not a second full snapshot write.
    expect(patchSnapshot).toHaveBeenCalledWith('2026-06-12', { focusSeriesByPortfolio: focus })
    expect(res.getBody().focusPortfolios).toBe(1)
  })

  it('focus failure NEVER fails the cron: 200 + focusError in summary, marker still success', async () => {
    const markCronSuccessImpl = vi.fn(async () => {})
    const res = makeRes2()

    await handleCollectChips(makeCronReq(), res, {
      ...SKIP_SECTOR_FLOW,
      loadTrackedStocks: vi.fn(async () => ({
        trackedStocks: [{ code: '2330', name: '台積電' }],
        records: [{ portfolioId: 'me', trackedStocks: [{ code: '2330', name: '台積電' }] }],
        source: 'test',
      })),
      buildRecord: vi.fn(async (code) => okRecord(code)),
      writeSnapshot: vi.fn(async () => {}),
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      markCronSuccessImpl,
      computeFocus: vi.fn(async () => {
        throw new Error('focus exploded')
      }),
      patchSnapshot: vi.fn(async () => {}),
      date: '2026-06-12',
      startDate: '2026-06-01',
      endDate: '2026-06-12',
    })

    expect(res.getStatus()).toBe(200) // core snapshot fine → job success
    expect(res.getBody().focusError).toContain('focus exploded')
    expect(markCronSuccessImpl).toHaveBeenCalledOnce()
  })

  it('skips the focus phase when no per-portfolio records exist (legacy load path)', async () => {
    const computeFocus = vi.fn()
    const res = makeRes2()

    await handleCollectChips(makeCronReq(), res, {
      ...SKIP_SECTOR_FLOW,
      loadTrackedStocks: vi.fn(async () => ({
        trackedStocks: [{ code: '2330', name: '台積電' }],
        records: [], // legacy/fallback → no focus
        source: 'test',
      })),
      buildRecord: vi.fn(async (code) => okRecord(code)),
      writeSnapshot: vi.fn(async () => {}),
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      markCronSuccessImpl: vi.fn(async () => {}),
      computeFocus,
      date: '2026-06-12',
      startDate: '2026-06-01',
      endDate: '2026-06-12',
    })

    expect(res.getStatus()).toBe(200)
    expect(computeFocus).not.toHaveBeenCalled()
  })
})

describe('handleCollectChips · W2-B sectorFlow phase', () => {
  const okRecord = (code) => ({
    code,
    inst: 1000,
    big: 1.0,
    margin: -2.0,
    verdict: '集中',
    tone: 'cta',
    status: 'ok',
    sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
  })
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

  function res2() {
    let sc = 200
    let body
    return {
      setHeader() {},
      status(c) {
        sc = c
        return this
      },
      json(p) {
        body = p
        return p
      },
      end() {},
      getStatus: () => sc,
      getBody: () => body,
    }
  }

  function baseOptions(overrides = {}) {
    return {
      logger,
      loadTrackedStocks: vi.fn(async () => ({
        trackedStocks: [{ code: '2330', name: '台積電' }],
        records: [],
        source: 'test',
      })),
      buildRecord: vi.fn(async (code) => okRecord(code)),
      writeSnapshot: vi.fn(async () => {}),
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      markCronSuccessImpl: vi.fn(async () => {}),
      date: '2026-06-12',
      startDate: '2026-06-01',
      endDate: '2026-06-12',
      ...overrides,
    }
  }

  it('builds trailing trading-day sectorFlow, PATCHES it, and reports rows/coverage', async () => {
    const sectorFlow = {
      version: 1,
      rows: [{ sectorCode: '24', sector: '半導體業', amt: 12 }],
      provenance: { coverage: { mode: 'full' } },
    }
    const buildSectorFlow = vi.fn(async () => sectorFlow)
    const patchSnapshot = vi.fn(async () => ({ versionToken: 'v2' }))
    const res = res2()

    await handleCollectChips(makeCronReq(), res, {
      ...baseOptions({ buildSectorFlow, patchSnapshot }),
    })

    expect(res.getStatus()).toBe(200)
    expect(buildSectorFlow).toHaveBeenCalledOnce()
    expect(buildSectorFlow.mock.calls[0][0]).toMatchObject({
      targetDates: ['2026-06-08', '2026-06-09', '2026-06-10', '2026-06-11', '2026-06-12'],
      fetchCatalog: expect.any(Function),
      now: expect.any(Date),
    })
    expect(patchSnapshot).toHaveBeenCalledWith('2026-06-12', {
      sectorFlow: {
        ...sectorFlow,
        provenance: {
          ...sectorFlow.provenance,
          calendarUnknownDates: [],
          buildResult: expect.objectContaining({ status: 'ok' }),
        },
      },
      sectorFlowSource: expect.objectContaining({ status: 'ok' }),
    })
    expect(res.getBody().sectorFlowRows).toBe(1)
    expect(res.getBody().sectorFlowCoverage).toBe('full')
  })

  it('keeps core green when sectorFlow builder throws: no sectorFlow PATCH, marker still success', async () => {
    const buildSectorFlow = vi.fn(async () => {
      throw new Error('sector exploded')
    })
    const patchSnapshot = vi.fn(async () => ({ versionToken: 'v2' }))
    const markCronSuccessImpl = vi.fn(async () => {})
    const res = res2()

    await handleCollectChips(makeCronReq(), res, {
      ...baseOptions({ buildSectorFlow, patchSnapshot, markCronSuccessImpl }),
    })

    expect(res.getStatus()).toBe(200)
    expect(res.getBody().sectorFlowError).toBe('sector-build-failed')
    expect(patchSnapshot).toHaveBeenCalledOnce()
    expect(patchSnapshot.mock.calls[0][1]).toEqual({ sectorFlowSource: expect.any(Object) })
    expect(markCronSuccessImpl).toHaveBeenCalledOnce()
  })

  it('enforces the sectorFlow deadline: timeout becomes summary error and does not patch', async () => {
    const buildSectorFlow = vi.fn(() => new Promise(() => {}))
    const patchSnapshot = vi.fn(async () => ({ versionToken: 'v2' }))
    const markCronSuccessImpl = vi.fn(async () => {})
    const res = res2()

    await handleCollectChips(makeCronReq(), res, {
      ...baseOptions({ buildSectorFlow, patchSnapshot, markCronSuccessImpl }),
      sectorBudgetMs: 1,
    })

    expect(res.getStatus()).toBe(200)
    expect(res.getBody().sectorFlowError).toBe('timeout')
    expect(patchSnapshot).toHaveBeenCalledOnce()
    expect(patchSnapshot.mock.calls[0][1]).toEqual({ sectorFlowSource: expect.any(Object) })
    expect(markCronSuccessImpl).toHaveBeenCalledOnce()
  })

  it('skips sectorFlow when the outer cron budget is already burned', async () => {
    const buildSectorFlow = vi.fn(async () => ({
      version: 1,
      rows: [],
      provenance: { coverage: { mode: 'empty' } },
    }))
    const patchSnapshot = vi.fn(async () => ({ versionToken: 'v2' }))
    const markCronSuccessImpl = vi.fn(async () => {})
    const clockValues = [0, 0, 0, 250_001]
    const clock = vi.fn(() => clockValues.shift() ?? 250_001)
    const res = res2()

    await handleCollectChips(makeCronReq(), res, {
      ...baseOptions({
        buildSectorFlow,
        patchSnapshot,
        markCronSuccessImpl,
        clock,
        sectorBudgetMs: 60_000,
        sectorOuterBudgetMs: 300_000,
      }),
    })

    expect(res.getStatus()).toBe(200)
    expect(res.getBody().sectorFlowError).toBe('budget_exhausted')
    expect(buildSectorFlow).not.toHaveBeenCalled()
    expect(patchSnapshot).toHaveBeenCalledOnce()
    expect(patchSnapshot.mock.calls[0][1]).toEqual({ sectorFlowSource: expect.any(Object) })
    expect(markCronSuccessImpl).toHaveBeenCalledOnce()
  })
})

describe('handleCollectChips · focus scope filters to ACTIVE portfolios (live-run finding 2026-06-13)', () => {
  const okRec = (code) => ({
    code,
    inst: 1000,
    big: 1.0,
    margin: -2.0,
    verdict: '集中',
    tone: 'cta',
    status: 'ok',
    sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
  })
  function res2() {
    let sc = 200
    let body
    return {
      setHeader() {},
      status(c) {
        sc = c
        return this
      },
      json(p) {
        body = p
        return p
      },
      end() {},
      getStatus: () => sc,
      getBody: () => body,
    }
  }

  it('dead/test portfolio records are NOT focus-computed; duplicates deduped', async () => {
    const computeFocus = vi.fn(async () => ({ me: null }))
    const r = res2()
    await handleCollectChips(makeCronReq(), r, {
      ...SKIP_SECTOR_FLOW,
      loadTrackedStocks: vi.fn(async () => ({
        trackedStocks: [{ code: '2330', name: '台積電' }],
        activePortfolioIds: ['me'],
        records: [
          { portfolioId: 'me', trackedStocks: [{ code: '2330', name: '台積電' }] },
          { portfolioId: 'me', trackedStocks: [{ code: '2330', name: '台積電' }] }, // dup
          { portfolioId: 'p-dead1', trackedStocks: [{ code: '1101', name: 'x' }] }, // dead
          { portfolioId: 'p-dead2', trackedStocks: [{ code: '1102', name: 'y' }] }, // dead
        ],
        source: 'test',
      })),
      buildRecord: vi.fn(async (code) => okRec(code)),
      writeSnapshot: vi.fn(async () => {}),
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      markCronSuccessImpl: vi.fn(async () => {}),
      computeFocus,
      patchSnapshot: vi.fn(async () => {}),
      date: '2026-06-12',
      startDate: '2026-06-01',
      endDate: '2026-06-12',
    })
    expect(r.getStatus()).toBe(200)
    const arg = computeFocus.mock.calls[0][0]
    expect(arg.portfolios.map((p) => p.portfolioId)).toEqual(['me']) // active only, deduped
  })

  it('no activePortfolioIds (legacy load) → records still deduped but not dropped', async () => {
    const computeFocus = vi.fn(async () => ({}))
    const r = res2()
    await handleCollectChips(makeCronReq(), r, {
      ...SKIP_SECTOR_FLOW,
      loadTrackedStocks: vi.fn(async () => ({
        trackedStocks: [{ code: '2330', name: '台積電' }],
        records: [
          { portfolioId: 'me', trackedStocks: [{ code: '2330', name: '台積電' }] },
          { portfolioId: 'fund', trackedStocks: [{ code: '2330', name: '台積電' }] },
        ],
        source: 'test',
      })),
      buildRecord: vi.fn(async (code) => okRec(code)),
      writeSnapshot: vi.fn(async () => {}),
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      markCronSuccessImpl: vi.fn(async () => {}),
      computeFocus,
      patchSnapshot: vi.fn(async () => {}),
      date: '2026-06-12',
      startDate: '2026-06-01',
      endDate: '2026-06-12',
    })
    const arg = computeFocus.mock.calls[0][0]
    expect(arg.portfolios.map((p) => p.portfolioId).sort()).toEqual(['fund', 'me'])
  })
})
