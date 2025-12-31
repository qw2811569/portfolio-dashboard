import { marginPayload } from '../fixtures/twse-margin.js'
// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  fetchMarginTradingBalancesDeduped,
  _resetMarginCacheForTest,
  _setMarginClockForTest,
  _MARGIN_ALL_STOCK_TTL_MS_FOR_TEST,
} from '../../api/_lib/twse-market-data.js'
import { _resetOfficialDailyLimiterForTest } from '../../api/_lib/twse-official-daily-limiter.js'

const originalFetch = global.fetch
const noRetrySpacingOptions = { retryOptions: { minSpacingMs: 0 } }

// Official MI_MARGN fields/groups schema; synthetic values.
// normalizeMarginRow reads row[2]=marginBuy … row[6]=marginBalance.
function mockMarginResp(date, codes = ['2330']) {
  return {
    ok: true,
    status: 200,
    json: async () =>
      marginPayload(
        date,
        codes.map((c) => [
          c,
          '股',
          '1000',
          '900',
          '0',
          '5000',
          '5100',
          '0',
          '0',
          '0',
          '0',
          '0',
          '0',
          '0',
          '0',
          '',
        ])
      ),
  }
}

function defer() {
  let resolve, reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flushMicrotasks(turns = 20) {
  for (let i = 0; i < turns; i += 1) await Promise.resolve()
}

describe('MI_MARGN singleflight + short-TTL cache (2026-06-13 — collect-chips 500 fix)', () => {
  beforeEach(() => {
    _resetMarginCacheForTest()
    _resetOfficialDailyLimiterForTest()
    _setMarginClockForTest(null)
  })

  afterEach(() => {
    _resetMarginCacheForTest()
    _resetOfficialDailyLimiterForTest()
    _setMarginClockForTest(null)
    global.fetch = originalFetch
    vi.restoreAllMocks()
  })

  it('singleflight: N concurrent same-date calls → ONE underlying fetch (the cron regression)', async () => {
    // The real failure: ~29 stocks each fetched the same all-stock MI_MARGN for
    // the same trailing dates. With dedup, concurrent same-date calls share one
    // fetch — proving the fan-out that exhausted the 240s budget is gone.
    let fetchCount = 0
    const gate = defer()
    const fetchImpl = vi.fn(async () => {
      fetchCount += 1
      await gate.promise
      return mockMarginResp('20260612')
    })

    // 5 stocks asking for the SAME date concurrently (the adapter filters by code).
    const calls = Array.from({ length: 5 }, () =>
      fetchMarginTradingBalancesDeduped('2026-06-12', { fetchImpl, ...noRetrySpacingOptions })
    )
    await flushMicrotasks()
    expect(fetchCount).toBe(1) // one upstream fetch for all 5
    gate.resolve()
    const all = await Promise.all(calls)
    expect(fetchCount).toBe(1)
    // Same promise → same array reference shared across all callers.
    for (const rows of all) expect(rows).toBe(all[0])
  })

  it('short-TTL cache: second same-date call within TTL → no refetch', async () => {
    let now = 1_000_000
    _setMarginClockForTest(() => now)
    let fetchCount = 0
    const fetchImpl = vi.fn(async () => {
      fetchCount += 1
      return mockMarginResp('20260612')
    })
    await fetchMarginTradingBalancesDeduped('2026-06-12', { fetchImpl, ...noRetrySpacingOptions })
    expect(fetchCount).toBe(1)
    now += _MARGIN_ALL_STOCK_TTL_MS_FOR_TEST - 1000
    await fetchMarginTradingBalancesDeduped('2026-06-12', { fetchImpl, ...noRetrySpacingOptions })
    expect(fetchCount).toBe(1) // cached
  })

  it('short-TTL cache: expire → refetch', async () => {
    let now = 1_000_000
    _setMarginClockForTest(() => now)
    let fetchCount = 0
    const fetchImpl = vi.fn(async () => {
      fetchCount += 1
      return mockMarginResp('20260612')
    })
    await fetchMarginTradingBalancesDeduped('2026-06-12', { fetchImpl, ...noRetrySpacingOptions })
    now += _MARGIN_ALL_STOCK_TTL_MS_FOR_TEST + 1
    await fetchMarginTradingBalancesDeduped('2026-06-12', { fetchImpl, ...noRetrySpacingOptions })
    expect(fetchCount).toBe(2) // refetched after TTL
  })

  it('different dates do not share singleflight or cache', async () => {
    let fetchCount = 0
    const fetchImpl = vi.fn(async (url) => {
      fetchCount += 1
      const m = String(url).match(/date=(\d{8})/)
      return mockMarginResp(m?.[1] || '')
    })
    await Promise.all([
      fetchMarginTradingBalancesDeduped('2026-06-11', { fetchImpl, ...noRetrySpacingOptions }),
      fetchMarginTradingBalancesDeduped('2026-06-12', { fetchImpl, ...noRetrySpacingOptions }),
    ])
    expect(fetchCount).toBe(2)
  })

  it('singleflight reject: Map cleaned, next call refetches (no stuck rejected promise)', async () => {
    let fetchCount = 0
    let rejectFirst = true
    const fetchImpl = vi.fn(async () => {
      fetchCount += 1
      if (rejectFirst) {
        rejectFirst = false
        throw new Error('MI_MARGN upstream 500')
      }
      return mockMarginResp('20260612')
    })
    await expect(
      fetchMarginTradingBalancesDeduped('2026-06-12', {
        fetchImpl,
        retryOptions: { minSpacingMs: 0, retries: 0 },
      })
    ).rejects.toThrow()
    expect(fetchCount).toBe(1)
    const rows = await fetchMarginTradingBalancesDeduped('2026-06-12', {
      fetchImpl,
      ...noRetrySpacingOptions,
    })
    expect(fetchCount).toBe(2) // retried, not the cached rejection
    expect(Array.isArray(rows)).toBe(true)
  })
})
