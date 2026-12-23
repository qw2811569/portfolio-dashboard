// @vitest-environment jsdom
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useMarketData } from '../../src/hooks/useMarketData.js'
import { readDayValuation, tagDayQuotes } from '../../src/lib/dayValuation.js'
import { MARKET_PRICE_CACHE_KEY, MARKET_PRICE_SYNC_KEY } from '../../src/constants.js'
import { response } from '../fixtures/price-envelope.js'

// Real producer, gate, extractor, fallback, overlay, and dayValuation under test.
// Only localStorage IO and network fetch are stubbed.
vi.mock('../../src/lib/portfolioUtils.js', () => ({
  pfKey: (pid, suffix) => `pf-${pid}-${suffix}`,
  readStorageValue: (key) => JSON.parse(localStorage.getItem(key)),
  save: async (key, value) => {
    localStorage.setItem(key, JSON.stringify(value))
  },
}))

// Review report synthetic portfolio:
// 甲 2330 1000 @ 500 = 500,000; 乙 2317 2000 @ 200 = 400,000; 丙 2454 100 @ 1000 = 100,000.
// 12/24 quotes: totalValue 1,460,000, cumulative PnL 460,000, today PnL 6,000.
const HOLDINGS = [
  { code: '2330', name: '甲', qty: 1000, cost: 500, price: 960 },
  { code: '2317', name: '乙', qty: 2000, cost: 200, price: 200 },
  { code: '2454', name: '丙', qty: 100, cost: 1000, price: 1000 },
]

function seedDec24({ dated = true } = {}) {
  const stamp = dated ? { asOf: '2026-12-24' } : {}
  const cache = {
    marketDate: '2026-12-24',
    syncedAt: '2026-12-24T14:00:00+08:00',
    source: 'twse',
    status: 'fresh',
    prices: {
      2330: { price: 960, yesterday: 956, change: 4, changePct: (4 / 956) * 100, ...stamp },
      2317: { price: 200, yesterday: 199, change: 1, changePct: (1 / 199) * 100, ...stamp },
      2454: { price: 1000, yesterday: 1000, change: 0, changePct: 0, ...stamp },
    },
  }
  const sync = {
    marketDate: '2026-12-24',
    serverToday: '2026-12-24',
    syncedAt: '2026-12-24T14:00:00+08:00',
    status: 'success',
    codes: ['2330', '2317', '2454'],
    failedCodes: [],
  }
  localStorage.setItem(MARKET_PRICE_CACHE_KEY, JSON.stringify(cache))
  localStorage.setItem(MARKET_PRICE_SYNC_KEY, JSON.stringify(sync))
  return { cache, sync }
}

function makeArgs(extra = {}) {
  return {
    holdings: HOLDINGS,
    watchlist: [],
    newsEvents: [],
    portfoliosRef: { current: [{ id: 'me', name: '測試' }] },
    activePortfolioIdRef: { current: 'me' },
    viewModeRef: { current: 'portfolio' },
    setHoldings: vi.fn(),
    notifySaved: vi.fn(),
    requestConfirmation: vi.fn(async () => true),
    ...extra,
  }
}

function expectDec24TotalsPreserved(cache, sync, holdings = HOLDINGS) {
  const valuation = readDayValuation(holdings, cache, sync)
  expect(valuation).toMatchObject({
    day: '2026-12-24',
    quotableCount: holdings.length,
    quotedCount: 3,
    totalValue: 1460000,
    totalPnl: 460000,
  })
  expect(valuation.today.todayTotalPnl).toBe(6000)
}

function preOpenTwsePayload(day = '20261228', extraRows = []) {
  return {
    serverToday: `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}`,
    msgArray: [
      { c: '2330', d: day, z: '-', h: '-', o: '-', y: '960' },
      { c: '2317', d: day, z: '-', h: '-', o: '-', y: '200' },
      { c: '2454', d: day, z: '-', h: '-', o: '-', y: '1000' },
      ...extraRows,
    ],
  }
}

describe('B-1 pre-close and closed-day sync protection', () => {
  beforeEach(() => {
    const values = new Map()
    vi.stubGlobal('localStorage', {
      getItem: vi.fn((key) => values.get(key) ?? null),
      setItem: vi.fn((key, value) => values.set(key, value)),
      removeItem: vi.fn((key) => values.delete(key)),
      clear: () => values.clear(),
    })
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('pre-open manual refresh button preserves 12/24 quotes, totals, and date and tells user to wait until post-close', async () => {
    vi.setSystemTime(new Date('2026-12-28T08:45:00+08:00'))
    seedDec24()
    const notifySaved = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        if (String(url).includes('/api/twse')) return response(preOpenTwsePayload('20261228'))
        return response({ status: 'window-exhausted' })
      })
    )

    const { result } = renderHook(() => useMarketData(makeArgs({ notifySaved })))
    await act(async () => {
      await result.current.refreshPrices()
    })

    const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expect(savedCache.marketDate).toBe('2026-12-24')
    expect(savedSync.marketDate).toBe('2026-12-24')
    expectDec24TotalsPreserved(savedCache, savedSync)
    expect(notifySaved).toHaveBeenCalled()
    const message = notifySaved.mock.calls.at(-1)?.[0] || ''
    expect(message).toContain('收盤後才更新')
    expect(message).toContain('12/24 收盤')
  })

  it.each(['2026-12-28T08:45:00+08:00', '2026-12-28T10:00:00+08:00'])(
    'auto-sync at %s with unquoted watchlist code 2308 only fetches 2308 and never overwrites 12/24 quotes or mixes dates',
    async (isoTime) => {
      vi.setSystemTime(new Date(isoTime))
      seedDec24()
      const requestedExCh = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url) => {
          const text = String(url)
          if (text.includes('/api/twse')) {
            requestedExCh.push(new URL(text, 'http://localhost').searchParams.get('ex_ch') || '')
            return response({
              serverToday: '2026-12-28',
              msgArray: [{ c: '2308', d: '20261228', z: '410', h: '412', o: '408', y: '405' }],
            })
          }
          return response({ status: 'window-exhausted' })
        })
      )

      const { result } = renderHook(() =>
        useMarketData(makeArgs({ watchlist: [{ code: '2308', name: '丁' }] }))
      )
      await act(async () => {
        await result.current.syncPostClosePrices({ silent: true })
      })

      expect(requestedExCh.length).toBeGreaterThan(0)
      for (const exCh of requestedExCh) {
        expect(exCh).toContain('2308')
        expect(exCh).not.toContain('2330')
        expect(exCh).not.toContain('2317')
        expect(exCh).not.toContain('2454')
      }

      const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
      const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
      expect(savedCache.marketDate).toBe('2026-12-24')
      expect(savedCache.prices['2330']).toMatchObject({ price: 960, asOf: '2026-12-24' })
      expect(savedCache.prices['2317']).toMatchObject({ price: 200, asOf: '2026-12-24' })
      expect(savedCache.prices['2454']).toMatchObject({ price: 1000, asOf: '2026-12-24' })
      expect(savedCache.prices['2308']).toMatchObject({ price: 410, asOf: '2026-12-28' })
      expectDec24TotalsPreserved(savedCache, savedSync)
    }
  )

  it('auto-sync backfill with newly added holding 2308 excludes 2308 from 12/24 total without losing 3/3 held quotes', async () => {
    vi.setSystemTime(new Date('2026-12-28T08:45:00+08:00'))
    seedDec24()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        if (String(url).includes('/api/twse')) {
          return response({
            serverToday: '2026-12-28',
            msgArray: [{ c: '2308', d: '20261228', z: '410', h: '412', o: '408', y: '405' }],
          })
        }
        return response({ status: 'window-exhausted' })
      })
    )
    const holdingsWithNew = [
      ...HOLDINGS,
      { code: '2308', name: '丁', qty: 100, cost: 400, price: 410 },
    ]
    const { result } = renderHook(() => useMarketData(makeArgs({ holdings: holdingsWithNew })))
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true })
    })

    const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expect(savedCache.marketDate).toBe('2026-12-24')
    expect(savedCache.prices['2308'].asOf).toBe('2026-12-28')
    const tagged = tagDayQuotes(holdingsWithNew, savedCache, savedSync)
    expect(tagged.find((row) => row.code === '2308').dayQuote.current).toBe(false)
    const valuation = readDayValuation(holdingsWithNew, savedCache, savedSync)
    expect(valuation).toMatchObject({
      day: '2026-12-24',
      quotableCount: 4,
      quotedCount: 3,
      leftOutCount: 1,
      totalValue: 1460000,
      totalPnl: 460000,
    })
    expect(valuation.today.todayTotalPnl).toBe(6000)
  })

  it('backfilling 2308 into a legacy undated 12/24 cache stamps existing quotes with 12/24 so none are orphaned', async () => {
    vi.setSystemTime(new Date('2026-12-28T08:45:00+08:00'))
    seedDec24({ dated: false })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        if (String(url).includes('/api/twse')) {
          return response({
            serverToday: '2026-12-28',
            msgArray: [{ c: '2308', d: '20261228', z: '410', y: '405' }],
          })
        }
        return response({ status: 'window-exhausted' })
      })
    )

    const { result } = renderHook(() =>
      useMarketData(makeArgs({ watchlist: [{ code: '2308', name: '丁' }] }))
    )
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true })
    })

    const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expect(savedCache.prices['2330'].asOf).toBe('2026-12-24')
    expect(savedCache.prices['2317'].asOf).toBe('2026-12-24')
    expect(savedCache.prices['2454'].asOf).toBe('2026-12-24')
    expect(savedCache.prices['2308'].asOf).toBe('2026-12-28')
    expectDec24TotalsPreserved(savedCache, savedSync)
  })

  it.each([
    ['holiday 12/25', '2026-12-25T14:00:00+08:00'],
    ['weekend 12/26', '2026-12-26T14:00:00+08:00'],
  ])(
    '%s keeps 12/24 cache on both silent auto-sync and manual button click',
    async (_label, isoTime) => {
      vi.setSystemTime(new Date(isoTime))
      seedDec24()
      const notifySaved = vi.fn()
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url) => {
          if (String(url).includes('/api/twse')) {
            return response({ serverToday: isoTime.slice(0, 10), msgArray: [] })
          }
          return response({ status: 'window-exhausted' })
        })
      )

      const { result } = renderHook(() => useMarketData(makeArgs({ notifySaved })))
      await act(async () => {
        await result.current.syncPostClosePrices({ silent: true })
      })
      await act(async () => {
        await result.current.refreshPrices()
      })

      const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
      const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
      expectDec24TotalsPreserved(savedCache, savedSync)
      const message = notifySaved.mock.calls.at(-1)?.[0] || ''
      expect(message).toContain('非交易日')
      expect(message).toContain('12/24 收盤')
    }
  )

  it('auto-sync evidenceRetry before close (e.g. adding a holding via usePostCloseSilentSync) only backfills missing code and preserves 12/24', async () => {
    vi.setSystemTime(new Date('2026-12-28T10:00:00+08:00'))
    seedDec24()
    const requestedExCh = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/twse')) {
          requestedExCh.push(new URL(text, 'http://localhost').searchParams.get('ex_ch') || '')
          return response({
            serverToday: '2026-12-28',
            msgArray: [
              { c: '2330', d: '20261228', z: '999', h: '1005', o: '990', y: '960' },
              { c: '2308', d: '20261228', z: '410', h: '412', o: '408', y: '405' },
            ],
          })
        }
        return response({ status: 'window-exhausted' })
      })
    )
    const holdingsWithNew = [
      ...HOLDINGS,
      { code: '2308', name: '丁', qty: 100, cost: 400, price: 410 },
    ]
    const { result } = renderHook(() => useMarketData(makeArgs({ holdings: holdingsWithNew })))
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true, evidenceRetry: true })
    })

    expect(requestedExCh.length).toBeGreaterThan(0)
    for (const exCh of requestedExCh) {
      expect(exCh).toContain('2308')
      expect(exCh).not.toContain('2330')
      expect(exCh).not.toContain('2317')
      expect(exCh).not.toContain('2454')
    }

    const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expect(savedCache.marketDate).toBe('2026-12-24')
    expect(savedCache.prices['2330']).toMatchObject({ price: 960, asOf: '2026-12-24' })
    expect(savedCache.prices['2308']).toMatchObject({ price: 410, asOf: '2026-12-28' })
    expectDec24TotalsPreserved(savedCache, savedSync, holdingsWithNew)
  })

  it('after close on 2026-12-28 updates all tracked codes normally to 2026-12-28', async () => {
    vi.setSystemTime(new Date('2026-12-28T14:00:00+08:00'))
    seedDec24()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        if (String(url).includes('/api/twse')) {
          return response({
            serverToday: '2026-12-28',
            msgArray: [
              { c: '2330', d: '20261228', z: '970', h: '972', o: '962', y: '960' },
              { c: '2317', d: '20261228', z: '202', h: '203', o: '200', y: '200' },
              { c: '2454', d: '20261228', z: '1010', h: '1015', o: '1002', y: '1000' },
            ],
          })
        }
        return response({ status: 'window-exhausted' })
      })
    )

    const { result } = renderHook(() => useMarketData(makeArgs()))
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true })
    })

    const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expect(savedCache.marketDate).toBe('20261228')
    const valuation = readDayValuation(HOLDINGS, savedCache, savedSync)
    expect(valuation).toMatchObject({
      day: '2026-12-28',
      quotedCount: 3,
      totalValue: 1475000,
      totalPnl: 475000,
    })
    expect(valuation.today.todayTotalPnl).toBe(15000)
  })
})

function dec28OfficialClose(prices = null) {
  return {
    status: 'resolved',
    asOf: '2026-12-28',
    prices: prices || {
      2330: { close: 980, previousClose: 960, ts: '2026-12-28T13:30:00+08:00' },
      2317: { close: 205, previousClose: 200, ts: '2026-12-28T13:30:00+08:00' },
      2454: { close: 1010, previousClose: 1000, ts: '2026-12-28T13:30:00+08:00' },
    },
  }
}

function seedDec28() {
  const cache = {
    marketDate: '2026-12-28',
    syncedAt: '2026-12-28T14:00:00+08:00',
    source: 'twse',
    status: 'fresh',
    prices: {
      2330: {
        price: 980,
        yesterday: 960,
        change: 20,
        changePct: (20 / 960) * 100,
        asOf: '2026-12-28',
      },
      2317: { price: 205, yesterday: 200, change: 5, changePct: 2.5, asOf: '2026-12-28' },
      2454: { price: 1010, yesterday: 1000, change: 10, changePct: 1, asOf: '2026-12-28' },
    },
  }
  const sync = {
    marketDate: '2026-12-28',
    serverToday: '2026-12-28',
    syncedAt: '2026-12-28T14:00:00+08:00',
    status: 'success',
    codes: ['2330', '2317', '2454'],
    failedCodes: [],
  }
  localStorage.setItem(MARKET_PRICE_CACHE_KEY, JSON.stringify(cache))
  localStorage.setItem(MARKET_PRICE_SYNC_KEY, JSON.stringify(sync))
  return { cache, sync }
}

describe('補充三 stale-session pre-open/intraday catchup via /api/close-price', () => {
  beforeEach(() => {
    const values = new Map()
    vi.stubGlobal('localStorage', {
      getItem: vi.fn((key) => values.get(key) ?? null),
      setItem: vi.fn((key, value) => values.set(key, value)),
      removeItem: vi.fn((key) => values.delete(key)),
      clear: () => values.clear(),
    })
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it.each(['2026-12-29T08:45:00+08:00', '2026-12-29T10:00:00+08:00'])(
    'auto-sync at %s catches up stale 12/24 cache from /api/close-price without calling /api/twse',
    async (isoTime) => {
      vi.setSystemTime(new Date(isoTime))
      seedDec24()
      const calledUrls = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url) => {
          calledUrls.push(String(url))
          if (String(url).includes('/api/close-price')) return response(dec28OfficialClose())
          return response({ status: 'unexpected' }, false)
        })
      )

      const { result } = renderHook(() => useMarketData(makeArgs()))
      await act(async () => {
        await result.current.syncPostClosePrices({ silent: true })
      })

      expect(calledUrls.some((u) => u.includes('/api/close-price'))).toBe(true)
      expect(calledUrls.some((u) => u.includes('/api/twse'))).toBe(false)

      const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
      const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
      const valuation = readDayValuation(HOLDINGS, savedCache, savedSync)
      expect(valuation).toMatchObject({
        day: '2026-12-28',
        quotableCount: 3,
        quotedCount: 3,
        leftOutCount: 0,
        totalValue: 1491000,
      })
      expect(valuation.today.todayTotalPnl).toBe(31000)
    }
  )

  it.each(['2026-12-29T08:45:00+08:00', '2026-12-29T10:00:00+08:00'])(
    'manual refresh button at %s catches up stale 12/24 cache from /api/close-price without calling /api/twse',
    async (isoTime) => {
      vi.setSystemTime(new Date(isoTime))
      seedDec24()
      const calledUrls = []
      const notifySaved = vi.fn()
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url) => {
          calledUrls.push(String(url))
          if (String(url).includes('/api/close-price')) return response(dec28OfficialClose())
          return response({ status: 'unexpected' }, false)
        })
      )

      const { result } = renderHook(() => useMarketData(makeArgs({ notifySaved })))
      await act(async () => {
        await result.current.refreshPrices()
      })

      expect(calledUrls.some((u) => u.includes('/api/close-price'))).toBe(true)
      expect(calledUrls.some((u) => u.includes('/api/twse'))).toBe(false)

      const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
      const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
      const valuation = readDayValuation(HOLDINGS, savedCache, savedSync)
      expect(valuation).toMatchObject({
        day: '2026-12-28',
        quotableCount: 3,
        quotedCount: 3,
        totalValue: 1491000,
      })
      expect(valuation.today.todayTotalPnl).toBe(31000)
      const message = notifySaved.mock.calls.at(-1)?.[0] || ''
      expect(message).not.toContain('收盤後才更新')
      expect(message).toContain('3')
    }
  )

  it('keeps 12/24 cache and notifies 12/28 收盤還沒拿到 when /api/close-price fails', async () => {
    vi.setSystemTime(new Date('2026-12-29T08:45:00+08:00'))
    seedDec24()
    const calledUrls = []
    const notifySaved = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        calledUrls.push(String(url))
        if (String(url).includes('/api/close-price')) {
          return response({ status: 'unavailable' }, false)
        }
        return response({ status: 'unexpected' }, false)
      })
    )

    const { result } = renderHook(() => useMarketData(makeArgs({ notifySaved })))
    await act(async () => {
      await result.current.refreshPrices()
    })

    expect(calledUrls.some((u) => u.includes('/api/close-price'))).toBe(true)
    expect(calledUrls.some((u) => u.includes('/api/twse'))).toBe(false)
    const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expectDec24TotalsPreserved(savedCache, savedSync)
    const message = notifySaved.mock.calls.at(-1)?.[0] || ''
    expect(message).toContain('12/28 收盤還沒拿到')
    expect(message).not.toContain('收盤後才更新')
  })

  it.each(['2026-12-24', '2026-12-29'])(
    'rejects /api/close-price with wrong asOf (%s), keeps 12/24, and tells user 12/28 收盤還沒拿到',
    async (wrongAsOf) => {
      vi.setSystemTime(new Date('2026-12-29T10:00:00+08:00'))
      seedDec24()
      const calledUrls = []
      const notifySaved = vi.fn()
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url) => {
          calledUrls.push(String(url))
          if (String(url).includes('/api/close-price')) {
            return response({ ...dec28OfficialClose(), asOf: wrongAsOf })
          }
          return response({ status: 'unexpected' }, false)
        })
      )

      const { result } = renderHook(() => useMarketData(makeArgs({ notifySaved })))
      await act(async () => {
        await result.current.refreshPrices()
      })

      expect(calledUrls.some((u) => u.includes('/api/close-price'))).toBe(true)
      expect(calledUrls.some((u) => u.includes('/api/twse'))).toBe(false)
      const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
      const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
      expectDec24TotalsPreserved(savedCache, savedSync)
      const message = notifySaved.mock.calls.at(-1)?.[0] || ''
      expect(message).toContain('12/28 收盤還沒拿到')
      expect(message).not.toContain('收盤後才更新')
    }
  )

  it('partial /api/close-price for 12/28 updates quoted codes and marks missing code unquoted without mixing old dates (even from legacy undated cache)', async () => {
    vi.setSystemTime(new Date('2026-12-29T08:45:00+08:00'))
    seedDec24({ dated: false })
    const notifySaved = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        if (String(url).includes('/api/close-price')) {
          return response(
            dec28OfficialClose({
              2330: { close: 980, previousClose: 960, ts: '2026-12-28T13:30:00+08:00' },
              2317: { close: 205, previousClose: 200, ts: '2026-12-28T13:30:00+08:00' },
            })
          )
        }
        return response({ status: 'unexpected' }, false)
      })
    )

    const { result } = renderHook(() => useMarketData(makeArgs({ notifySaved })))
    await act(async () => {
      await result.current.refreshPrices()
    })

    const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expect(savedCache.marketDate).toBe('2026-12-28')
    expect(savedCache.prices['2330'].asOf).toBe('2026-12-28')
    expect(savedCache.prices['2317'].asOf).toBe('2026-12-28')
    expect(savedCache.prices['2454'].asOf).toBe('2026-12-24')

    const tagged = tagDayQuotes(HOLDINGS, savedCache, savedSync)
    expect(tagged.find((r) => r.code === '2330').dayQuote.current).toBe(true)
    expect(tagged.find((r) => r.code === '2317').dayQuote.current).toBe(true)
    expect(tagged.find((r) => r.code === '2454').dayQuote.current).toBe(false)

    const valuation = readDayValuation(HOLDINGS, savedCache, savedSync)
    expect(valuation).toMatchObject({
      day: '2026-12-28',
      quotableCount: 3,
      quotedCount: 2,
      leftOutCount: 1,
      totalValue: 1390000,
    })
    expect(valuation.today.todayTotalPnl).toBe(30000)
  })

  it.each(['2026-12-29T08:45:00+08:00', '2026-12-29T10:00:00+08:00'])(
    'B-1 guard: when cache is already on 12/28 at %s, does not call /api/close-price and tells user 收盤後才更新',
    async (isoTime) => {
      vi.setSystemTime(new Date(isoTime))
      seedDec28()
      const calledUrls = []
      const notifySaved = vi.fn()
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url) => {
          calledUrls.push(String(url))
          return response({ serverToday: '2026-12-29', msgArray: [] })
        })
      )

      const { result } = renderHook(() => useMarketData(makeArgs({ notifySaved })))
      await act(async () => {
        await result.current.refreshPrices()
      })

      expect(calledUrls.some((u) => u.includes('/api/close-price'))).toBe(false)
      const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
      expect(savedCache.marketDate).toBe('2026-12-28')
      const message = notifySaved.mock.calls.at(-1)?.[0] || ''
      expect(message).toContain('收盤後才更新')
      expect(message).toContain('12/28 收盤')
    }
  )
})
