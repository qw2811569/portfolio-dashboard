// @vitest-environment jsdom
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useMarketData } from '../../src/hooks/useMarketData.js'
import { readDayValuation, tagDayQuotes } from '../../src/lib/dayValuation.js'
import { MARKET_PRICE_CACHE_KEY, MARKET_PRICE_SYNC_KEY } from '../../src/constants.js'
import { officialFixture, response } from '../fixtures/price-envelope.js'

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

const WARRANT_HOLDING = {
  code: '039999',
  name: '示範購01',
  qty: 100000,
  cost: 1,
  price: 2,
  type: '權證',
}
const HOLDINGS_WITH_WARRANT = [...HOLDINGS, WARRANT_HOLDING]

function seedDec24WithWarrant(day = '2026-12-24') {
  const cache = {
    marketDate: day,
    syncedAt: `${day}T14:00:00+08:00`,
    source: 'twse',
    status: 'fresh',
    prices: {
      2330: { price: 960, yesterday: 956, change: 4, changePct: (4 / 956) * 100, asOf: day },
      2317: { price: 200, yesterday: 199, change: 1, changePct: (1 / 199) * 100, asOf: day },
      2454: { price: 1000, yesterday: 1000, change: 0, changePct: 0, asOf: day },
      '039999': { price: 2, yesterday: 1.9, change: 0.1, changePct: (0.1 / 1.9) * 100, asOf: day },
    },
  }
  const sync = {
    marketDate: day,
    serverToday: day,
    syncedAt: `${day}T14:00:00+08:00`,
    status: 'success',
    codes: ['2330', '2317', '2454', '039999'],
    failedCodes: [],
  }
  localStorage.setItem(MARKET_PRICE_CACHE_KEY, JSON.stringify(cache))
  localStorage.setItem(MARKET_PRICE_SYNC_KEY, JSON.stringify(sync))
  return { cache, sync }
}

describe('補充四 warrant / uncovered-code catchup (3-case TWSE date rule) and date-named toast', () => {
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
    'Case 1 (d next trading day after 12/28) at %s catches up warrant from y only (never z/h/o) and names 12/28 in toast',
    async (isoTime) => {
      vi.setSystemTime(new Date(isoTime))
      seedDec24WithWarrant('2026-12-24')
      const twseUrls = []
      const notifySaved = vi.fn()
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url) => {
          const text = String(url)
          if (text.includes('/api/close-price')) return response(dec28OfficialClose())
          if (text.includes('/api/twse')) {
            twseUrls.push(text)
            return response({
              serverToday: '2026-12-29',
              msgArray: [
                {
                  c: '039999',
                  n: '示範購01',
                  d: '20261229',
                  z: '2.4',
                  h: '2.5',
                  o: '2.3',
                  y: '2.2',
                },
              ],
            })
          }
          return response({ status: 'unexpected' }, false)
        })
      )

      const { result } = renderHook(() =>
        useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT, notifySaved }))
      )
      await act(async () => {
        await result.current.refreshPrices()
      })

      expect(twseUrls).toHaveLength(1)
      expect(twseUrls[0]).toContain('039999')
      expect(twseUrls[0]).not.toContain('2330')

      const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
      const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
      expect(savedCache.prices['039999']).toMatchObject({
        price: 2.2,
        yesterday: null,
        change: null,
        changePct: null,
        asOf: '2026-12-28',
      })
      expect(savedSync.failedCodes).toEqual([])
      expect(result.current.priceRead.status).toBe('success')
      expect(result.current.priceRead.missingCodes).toEqual([])
      const valuation = readDayValuation(HOLDINGS_WITH_WARRANT, savedCache, savedSync)
      expect(valuation).toMatchObject({
        day: '2026-12-28',
        quotableCount: 4,
        quotedCount: 4,
        leftOutCount: 0,
        totalValue: 1711000,
      })
      expect(valuation.today.todayTotalPnl).toBe(31000)
      expect(notifySaved.mock.calls.at(-1)?.[0] || '').toContain('已更新到 12/28 收盤')
    }
  )

  it('Case 1 rejected when d is more than 1 trading day after targetSession (e.g. 20261230 for 12/28)', async () => {
    vi.setSystemTime(new Date('2026-12-29T08:45:00+08:00'))
    seedDec24WithWarrant('2026-12-24')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/close-price')) return response(dec28OfficialClose())
        if (text.includes('/api/twse')) {
          return response({
            serverToday: '2026-12-30',
            msgArray: [{ c: '039999', d: '20261230', z: '2.6', h: '2.7', o: '2.5', y: '2.4' }],
          })
        }
        return response({ status: 'unexpected' }, false)
      })
    )

    const { result } = renderHook(() =>
      useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT }))
    )
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true })
    })

    const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    const valuation = readDayValuation(HOLDINGS_WITH_WARRANT, savedCache, savedSync)
    expect(valuation).toMatchObject({
      day: '2026-12-28',
      quotedCount: 3,
      leftOutCount: 1,
      totalValue: 1491000,
    })
    expect(savedCache.prices['039999'].asOf).toBe('2026-12-24')
    expect(result.current.priceRead.status).toBe('partial')
    expect(result.current.priceRead.missingCodes).toEqual(['039999'])
  })

  it('Case 2 (d === targetSession 20261228) uses z and computes change from z - y', async () => {
    vi.setSystemTime(new Date('2026-12-29T08:45:00+08:00'))
    seedDec24WithWarrant('2026-12-24')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/close-price')) return response(dec28OfficialClose())
        if (text.includes('/api/twse')) {
          return response({
            serverToday: '2026-12-29',
            msgArray: [{ c: '039999', d: '20261228', z: '2.2', h: '2.3', o: '2.1', y: '2.0' }],
          })
        }
        return response({ status: 'unexpected' }, false)
      })
    )

    const { result } = renderHook(() =>
      useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT }))
    )
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true })
    })

    const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expect(savedCache.prices['039999']).toMatchObject({
      price: 2.2,
      yesterday: 2,
      asOf: '2026-12-28',
    })
    expect(savedCache.prices['039999'].change).toBeCloseTo(0.2, 6)
    expect(savedCache.prices['039999'].changePct).toBeCloseTo(10, 6)
    const valuation = readDayValuation(HOLDINGS_WITH_WARRANT, savedCache, savedSync)
    expect(valuation).toMatchObject({ quotedCount: 4, totalValue: 1711000 })
    expect(valuation.today.todayTotalPnl).toBe(51000)
  })

  it.each(['-', '', '0'])(
    'Case 2 (d === targetSession 20261228) with missing/zero y (%j) keeps price z and leaves change null',
    async (badY) => {
      vi.setSystemTime(new Date('2026-12-29T08:45:00+08:00'))
      seedDec24WithWarrant('2026-12-24')
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url) => {
          const text = String(url)
          if (text.includes('/api/close-price')) return response(dec28OfficialClose())
          if (text.includes('/api/twse')) {
            return response({
              serverToday: '2026-12-29',
              msgArray: [{ c: '039999', d: '20261228', z: '2.2', h: '2.3', o: '2.1', y: badY }],
            })
          }
          return response({ status: 'unexpected' }, false)
        })
      )

      const { result } = renderHook(() =>
        useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT }))
      )
      await act(async () => {
        await result.current.syncPostClosePrices({ silent: true })
      })

      const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
      const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
      expect(savedCache.prices['039999']).toMatchObject({
        price: 2.2,
        yesterday: null,
        change: null,
        changePct: null,
        asOf: '2026-12-28',
      })
      const valuation = readDayValuation(HOLDINGS_WITH_WARRANT, savedCache, savedSync)
      expect(valuation).toMatchObject({ quotedCount: 4, totalValue: 1711000 })
      expect(valuation.today.todayTotalPnl).toBe(31000)
    }
  )

  it.each(['-', ''])(
    'Case 2 (d === targetSession 20261228) with empty z (%j) stays unquoted and never uses y/h/o',
    async (emptyZ) => {
      vi.setSystemTime(new Date('2026-12-29T08:45:00+08:00'))
      seedDec24WithWarrant('2026-12-24')
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url) => {
          const text = String(url)
          if (text.includes('/api/close-price')) return response(dec28OfficialClose())
          if (text.includes('/api/twse')) {
            return response({
              serverToday: '2026-12-29',
              msgArray: [{ c: '039999', d: '20261228', z: emptyZ, h: '2.3', o: '2.1', y: '2.0' }],
            })
          }
          return response({ status: 'unexpected' }, false)
        })
      )

      const { result } = renderHook(() =>
        useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT }))
      )
      await act(async () => {
        await result.current.syncPostClosePrices({ silent: true })
      })

      const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
      const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
      const valuation = readDayValuation(HOLDINGS_WITH_WARRANT, savedCache, savedSync)
      expect(valuation).toMatchObject({ quotedCount: 3, leftOutCount: 1, totalValue: 1491000 })
      expect(savedCache.prices['039999'].asOf).toBe('2026-12-24')
    }
  )

  it.each(['20261227', ''])(
    'Case 3 (d earlier or unparseable: %j) is rejected and leaves warrant unquoted',
    async (badDay) => {
      vi.setSystemTime(new Date('2026-12-29T08:45:00+08:00'))
      seedDec24WithWarrant('2026-12-24')
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url) => {
          const text = String(url)
          if (text.includes('/api/close-price')) return response(dec28OfficialClose())
          if (text.includes('/api/twse')) {
            return response({
              serverToday: '2026-12-29',
              msgArray: [{ c: '039999', d: badDay, z: '2.2', y: '2.2' }],
            })
          }
          return response({ status: 'unexpected' }, false)
        })
      )

      const { result } = renderHook(() =>
        useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT }))
      )
      await act(async () => {
        await result.current.syncPostClosePrices({ silent: true })
      })

      const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
      const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
      expect(readDayValuation(HOLDINGS_WITH_WARRANT, savedCache, savedSync)).toMatchObject({
        quotedCount: 3,
        leftOutCount: 1,
        totalValue: 1491000,
      })
    }
  )

  it.each(['-', '', '0'])(
    'Case 1 with empty or zero y (%j) stays unquoted and never uses z/h/o',
    async (badY) => {
      vi.setSystemTime(new Date('2026-12-29T08:45:00+08:00'))
      seedDec24WithWarrant('2026-12-24')
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url) => {
          const text = String(url)
          if (text.includes('/api/close-price')) return response(dec28OfficialClose())
          if (text.includes('/api/twse')) {
            return response({
              serverToday: '2026-12-29',
              msgArray: [{ c: '039999', d: '20261229', z: '2.4', h: '2.5', o: '2.3', y: badY }],
            })
          }
          return response({ status: 'unexpected' }, false)
        })
      )

      const { result } = renderHook(() =>
        useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT }))
      )
      await act(async () => {
        await result.current.syncPostClosePrices({ silent: true })
      })

      const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
      const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
      expect(readDayValuation(HOLDINGS_WITH_WARRANT, savedCache, savedSync)).toMatchObject({
        quotedCount: 3,
        leftOutCount: 1,
        totalValue: 1491000,
      })
    }
  )

  it('keeps official stock closes when TWSE fails during warrant catchup', async () => {
    vi.setSystemTime(new Date('2026-12-29T08:45:00+08:00'))
    seedDec24WithWarrant('2026-12-24')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/close-price')) return response(dec28OfficialClose())
        if (text.includes('/api/twse')) return response({ error: 'down' }, false)
        return response({ status: 'unexpected' }, false)
      })
    )

    const { result } = renderHook(() =>
      useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT }))
    )
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true })
    })

    const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expect(readDayValuation(HOLDINGS_WITH_WARRANT, savedCache, savedSync)).toMatchObject({
      day: '2026-12-28',
      quotedCount: 3,
      leftOutCount: 1,
      totalValue: 1491000,
    })
    expect(savedCache.prices['039999'].asOf).toBe('2026-12-24')
    expect(result.current.priceRead.status).toBe('partial')
    expect(result.current.priceRead.missingCodes).toEqual(['039999'])
  })

  it('all-warrant portfolio still queries /api/twse when official close matches targetSession', async () => {
    vi.setSystemTime(new Date('2026-12-29T08:45:00+08:00'))
    const day = '2026-12-24'
    localStorage.setItem(
      MARKET_PRICE_CACHE_KEY,
      JSON.stringify({
        marketDate: day,
        syncedAt: `${day}T14:00:00+08:00`,
        source: 'twse',
        status: 'fresh',
        prices: {
          '039999': {
            price: 2,
            yesterday: 1.9,
            change: 0.1,
            changePct: (0.1 / 1.9) * 100,
            asOf: day,
          },
        },
      })
    )
    localStorage.setItem(
      MARKET_PRICE_SYNC_KEY,
      JSON.stringify({
        marketDate: day,
        serverToday: day,
        syncedAt: `${day}T14:00:00+08:00`,
        status: 'success',
        codes: ['039999'],
        failedCodes: [],
      })
    )
    const notifySaved = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/close-price')) return response(dec28OfficialClose())
        if (text.includes('/api/twse')) {
          return response({
            serverToday: '2026-12-29',
            msgArray: [
              {
                c: '039999',
                n: '示範購01',
                d: '20261229',
                z: '2.4',
                h: '2.5',
                o: '2.3',
                y: '2.2',
              },
            ],
          })
        }
        return response({ status: 'unexpected' }, false)
      })
    )

    const { result } = renderHook(() =>
      useMarketData(makeArgs({ holdings: [WARRANT_HOLDING], notifySaved }))
    )
    await act(async () => {
      await result.current.refreshPrices()
    })

    const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expect(savedCache.prices['039999']).toMatchObject({
      price: 2.2,
      yesterday: null,
      change: null,
      changePct: null,
      asOf: '2026-12-28',
    })
    expect(result.current.priceRead.status).toBe('success')
    expect(result.current.priceRead.missingCodes).toEqual([])
    const valuation = readDayValuation([WARRANT_HOLDING], savedCache, savedSync)
    expect(valuation).toMatchObject({
      day: '2026-12-28',
      quotedCount: 1,
      leftOutCount: 0,
    })
    expect(valuation.totalValue).toBeCloseTo(220000, 6)
    expect(notifySaved.mock.calls.at(-1)?.[0] || '').toContain('已更新到 12/28 收盤')
  })

  it('does not call /api/twse when official close covers every tracked code', async () => {
    vi.setSystemTime(new Date('2026-12-29T08:45:00+08:00'))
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

    expect(calledUrls.some((u) => u.includes('/api/twse'))).toBe(false)
    expect(notifySaved.mock.calls.at(-1)?.[0] || '').toContain('已更新到 12/28 收盤')
  })

  it('holiday morning (2026-12-25 08:45, cache on 12/23) catches up to 12/24 with Case 2 warrant z', async () => {
    vi.setSystemTime(new Date('2026-12-25T08:45:00+08:00'))
    seedDec24WithWarrant('2026-12-23')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/close-price')) {
          return response({
            status: 'walkback-resolved',
            asOf: '2026-12-24',
            prices: {
              2330: { close: 980, previousClose: 960, ts: '2026-12-24T13:30:00+08:00' },
              2317: { close: 205, previousClose: 200, ts: '2026-12-24T13:30:00+08:00' },
              2454: { close: 1010, previousClose: 1000, ts: '2026-12-24T13:30:00+08:00' },
            },
          })
        }
        if (text.includes('/api/twse')) {
          return response({
            serverToday: '2026-12-25',
            msgArray: [{ c: '039999', d: '20261224', z: '2.2', y: '2.0' }],
          })
        }
        return response({ status: 'unexpected' }, false)
      })
    )

    const { result } = renderHook(() =>
      useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT }))
    )
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true })
    })

    const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expect(savedCache.prices['039999']).toMatchObject({
      price: 2.2,
      yesterday: 2,
      asOf: '2026-12-24',
    })
    expect(savedCache.prices['039999'].change).toBeCloseTo(0.2, 6)
    expect(savedCache.prices['039999'].changePct).toBeCloseTo(10, 6)
    const valuation = readDayValuation(HOLDINGS_WITH_WARRANT, savedCache, savedSync)
    expect(valuation).toMatchObject({
      day: '2026-12-24',
      quotedCount: 4,
      totalValue: 1711000,
    })
    expect(valuation.today.todayTotalPnl).toBe(51000)
  })

  it('same-day post-close (13:40) overwrites 08:45 catchup normally with 12/29 closes including warrant delta', async () => {
    vi.setSystemTime(new Date('2026-12-29T08:45:00+08:00'))
    seedDec24WithWarrant('2026-12-24')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/close-price')) return response(dec28OfficialClose())
        if (text.includes('/api/twse')) {
          return response({
            serverToday: '2026-12-29',
            msgArray: [{ c: '039999', d: '20261229', z: '2.4', y: '2.2' }],
          })
        }
        return response({ status: 'unexpected' }, false)
      })
    )

    const first = renderHook(() => useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT })))
    await act(async () => {
      await first.result.current.syncPostClosePrices({ silent: true })
    })
    first.unmount()

    vi.setSystemTime(new Date('2026-12-29T13:40:00+08:00'))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/twse')) {
          return response({
            serverToday: '2026-12-29',
            msgArray: [
              { c: '2330', d: '20261229', z: '990', y: '980' },
              { c: '2317', d: '20261229', z: '207', y: '205' },
              { c: '2454', d: '20261229', z: '1005', y: '1010' },
              { c: '039999', d: '20261229', z: '2.4', y: '2.2' },
            ],
          })
        }
        return response({ status: 'window-exhausted' })
      })
    )

    const second = renderHook(() => useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT })))
    await act(async () => {
      await second.result.current.syncPostClosePrices({ silent: true })
    })

    const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expect(readDayValuation(HOLDINGS_WITH_WARRANT, savedCache, savedSync)).toMatchObject({
      day: '2026-12-29',
      quotedCount: 4,
      totalValue: 1744500,
    })
  })
})

describe('補充五 #1 intraday quotes must never pass as session closes', () => {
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

  it('s18 b/c: intraday warrant price read on 12/24 10:00 is excluded on 12/25 08:45 when TWSE fails or returns z=-', async () => {
    for (const twseMode of ['down', 'empty-z']) {
      localStorage.clear()
      const stockOnly = HOLDINGS
      const day23 = '2026-12-23'
      localStorage.setItem(
        MARKET_PRICE_CACHE_KEY,
        JSON.stringify({
          marketDate: day23,
          syncedAt: `${day23}T14:00:00+08:00`,
          source: 'twse',
          status: 'fresh',
          prices: {
            2330: { price: 950, yesterday: 940, change: 10, changePct: 1.06, asOf: day23 },
            2317: { price: 198, yesterday: 196, change: 2, changePct: 1.02, asOf: day23 },
            2454: { price: 990, yesterday: 980, change: 10, changePct: 1.02, asOf: day23 },
          },
        })
      )
      localStorage.setItem(
        MARKET_PRICE_SYNC_KEY,
        JSON.stringify({
          marketDate: day23,
          serverToday: day23,
          syncedAt: `${day23}T14:00:00+08:00`,
          status: 'success',
          codes: stockOnly.map((h) => h.code),
          failedCodes: [],
        })
      )

      vi.setSystemTime(new Date('2026-12-24T10:00:00+08:00'))
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url) => {
          const text = String(url)
          if (text.includes('/api/twse')) {
            return response({
              serverToday: '2026-12-24',
              msgArray: [{ c: '039999', d: '20261224', z: '1.89', y: '1.8' }],
            })
          }
          if (text.includes('/api/close-price')) return response({ status: 'window-exhausted' })
          return response({ status: 'unexpected' }, false)
        })
      )
      const first = renderHook(() => useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT })))
      await act(async () => {
        await first.result.current.syncPostClosePrices({ silent: true })
      })
      first.unmount()

      vi.setSystemTime(new Date('2026-12-25T08:45:00+08:00'))
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url) => {
          const text = String(url)
          if (text.includes('/api/close-price')) {
            return response({
              status: 'walkback-resolved',
              asOf: '2026-12-24',
              prices: {
                2330: { close: 960, previousClose: 950 },
                2317: { close: 200, previousClose: 198 },
                2454: { close: 1000, previousClose: 990 },
              },
            })
          }
          if (text.includes('/api/twse')) {
            if (twseMode === 'down') return response({ error: 'down' }, false)
            return response({
              serverToday: '2026-12-25',
              msgArray: [{ c: '039999', d: '20261224', z: '-', y: '1.8' }],
            })
          }
          return response({ status: 'unexpected' }, false)
        })
      )
      const second = renderHook(() => useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT })))
      await act(async () => {
        await second.result.current.syncPostClosePrices({ silent: true })
      })
      second.unmount()

      const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
      const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
      expect(readDayValuation(HOLDINGS_WITH_WARRANT, savedCache, savedSync)).toMatchObject({
        day: '2026-12-24',
        quotedCount: 3,
        leftOutCount: 1,
        totalValue: 1460000,
      })
    }
  })

  it('s17 g1b: intraday warrant read on 12/29 10:00 is excluded on trading morning 12/30 08:45 when TWSE fails', async () => {
    seedDec24('2026-12-28')
    vi.setSystemTime(new Date('2026-12-29T10:00:00+08:00'))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/twse')) {
          return response({
            serverToday: '2026-12-29',
            msgArray: [{ c: '039999', d: '20261229', z: '2.31', y: '2.2' }],
          })
        }
        if (text.includes('/api/close-price')) return response({ status: 'window-exhausted' })
        return response({ status: 'unexpected' }, false)
      })
    )
    const first = renderHook(() => useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT })))
    await act(async () => {
      await first.result.current.syncPostClosePrices({ silent: true })
    })
    first.unmount()

    vi.setSystemTime(new Date('2026-12-30T08:45:00+08:00'))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/close-price')) {
          return response({
            status: 'walkback-resolved',
            asOf: '2026-12-29',
            prices: {
              2330: { close: 990, previousClose: 980 },
              2317: { close: 207, previousClose: 205 },
              2454: { close: 1005, previousClose: 1010 },
            },
          })
        }
        if (text.includes('/api/twse')) return response({ error: 'down' }, false)
        return response({ status: 'unexpected' }, false)
      })
    )
    const second = renderHook(() => useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT })))
    await act(async () => {
      await second.result.current.syncPostClosePrices({ silent: true })
    })
    second.unmount()

    const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expect(readDayValuation(HOLDINGS_WITH_WARRANT, savedCache, savedSync)).toMatchObject({
      day: '2026-12-29',
      quotedCount: 3,
      leftOutCount: 1,
      totalValue: 1504500,
    })
  })

  it('s19: empty browser opened at 12/24 10:00 marks intraday, never claims 12/24 收盤, and catches up on 12/25 08:45 and 12/24 13:36', async () => {
    vi.setSystemTime(new Date('2026-12-24T10:00:00+08:00'))
    const notifySaved = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/twse')) {
          return response({
            serverToday: '2026-12-24',
            msgArray: [
              { c: '2330', d: '20261224', z: '997.5', y: '950' },
              { c: '2317', d: '20261224', z: '207.9', y: '198' },
              { c: '2454', d: '20261224', z: '1039.5', y: '990' },
              { c: '039999', d: '20261224', z: '1.89', y: '1.8' },
            ],
          })
        }
        if (text.includes('/api/close-price')) return response({ status: 'window-exhausted' })
        return response({ status: 'unexpected' }, false)
      })
    )
    const morning = renderHook(() =>
      useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT, notifySaved }))
    )
    await act(async () => {
      await morning.result.current.syncPostClosePrices({ silent: true })
    })
    await act(async () => {
      await morning.result.current.refreshPrices()
    })
    const morningCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const morningSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expect(readDayValuation(HOLDINGS_WITH_WARRANT, morningCache, morningSync).isIntraday).toBe(true)
    expect(notifySaved.mock.calls.at(-1)?.[0] || '').toContain('12/24 盤中價')
    expect(notifySaved.mock.calls.at(-1)?.[0] || '').not.toContain('12/24 收盤')
    morning.unmount()

    vi.setSystemTime(new Date('2026-12-25T08:45:00+08:00'))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/close-price')) {
          return response({
            status: 'walkback-resolved',
            asOf: '2026-12-24',
            prices: {
              2330: { close: 960, previousClose: 950 },
              2317: { close: 200, previousClose: 198 },
              2454: { close: 1000, previousClose: 990 },
            },
          })
        }
        if (text.includes('/api/twse')) {
          return response({
            serverToday: '2026-12-25',
            msgArray: [{ c: '039999', d: '20261224', z: '2.0', y: '1.8' }],
          })
        }
        return response({ status: 'unexpected' }, false)
      })
    )
    const nextDay = renderHook(() => useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT })))
    await act(async () => {
      await nextDay.result.current.syncPostClosePrices({ silent: true })
    })
    const nextCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const nextSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expect(readDayValuation(HOLDINGS_WITH_WARRANT, nextCache, nextSync)).toMatchObject({
      day: '2026-12-24',
      quotedCount: 4,
      totalValue: 1660000,
      isIntraday: false,
    })
    nextDay.unmount()
  })
})

describe('補充五 #2 retry only missing close codes on manual refresh', () => {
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

  it('s9 a: retries only missing warrant on manual refresh after initial TWSE failure without refetching stocks', async () => {
    seedDec24WithWarrant('2026-12-23')
    vi.setSystemTime(new Date('2026-12-25T08:45:00+08:00'))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/close-price')) {
          return response({
            status: 'walkback-resolved',
            asOf: '2026-12-24',
            prices: {
              2330: { close: 960, previousClose: 950 },
              2317: { close: 200, previousClose: 198 },
              2454: { close: 1000, previousClose: 990 },
            },
          })
        }
        if (text.includes('/api/twse')) return response({ error: 'down' }, false)
        return response({ status: 'unexpected' }, false)
      })
    )

    const notifySaved = vi.fn()
    const { result } = renderHook(() =>
      useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT, notifySaved }))
    )
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true })
    })
    expect(
      readDayValuation(
        HOLDINGS_WITH_WARRANT,
        JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY)),
        JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
      )
    ).toMatchObject({ quotedCount: 3, totalValue: 1460000 })

    vi.setSystemTime(new Date('2026-12-25T09:30:00+08:00'))
    const retryUrls = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        retryUrls.push(text)
        if (text.includes('/api/twse')) {
          return response({
            serverToday: '2026-12-25',
            msgArray: [{ c: '039999', d: '20261224', z: '2.0', y: '1.8' }],
          })
        }
        return response({ status: 'unexpected' }, false)
      })
    )

    await act(async () => {
      await result.current.refreshPrices()
    })

    expect(retryUrls).toHaveLength(1)
    expect(retryUrls[0]).toContain('039999')
    expect(retryUrls[0]).not.toContain('2330')
    expect(result.current.priceRead.status).toBe('success')
    expect(notifySaved.mock.calls.at(-1)?.[0] || '').toContain('已更新到 12/24 收盤（4 檔）')
    const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expect(readDayValuation(HOLDINGS_WITH_WARRANT, savedCache, savedSync)).toMatchObject({
      day: '2026-12-24',
      quotedCount: 4,
      totalValue: 1660000,
    })
  })

  it('s3 b: retries only missing warrant after 08:20 pre-rollover z=- once 09:05 rolls over to d=12/29 y=2.2', async () => {
    seedDec24WithWarrant('2026-12-24')
    vi.setSystemTime(new Date('2026-12-29T08:20:00+08:00'))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/close-price')) return response(dec28OfficialClose())
        if (text.includes('/api/twse')) {
          return response({
            serverToday: '2026-12-29',
            msgArray: [{ c: '039999', d: '20261228', z: '-', y: '2.0' }],
          })
        }
        return response({ status: 'unexpected' }, false)
      })
    )

    const notifySaved = vi.fn()
    const { result } = renderHook(() =>
      useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT, notifySaved }))
    )
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true })
    })

    vi.setSystemTime(new Date('2026-12-29T09:05:00+08:00'))
    const retryUrls = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        retryUrls.push(text)
        if (text.includes('/api/twse')) {
          return response({
            serverToday: '2026-12-29',
            msgArray: [{ c: '039999', d: '20261229', z: '2.3', y: '2.2' }],
          })
        }
        return response({ status: 'unexpected' }, false)
      })
    )
    await act(async () => {
      await result.current.refreshPrices()
    })

    expect(retryUrls).toHaveLength(1)
    expect(retryUrls[0]).toContain('039999')
    expect(retryUrls[0]).not.toContain('2330')
    expect(result.current.priceRead.status).toBe('success')
    expect(
      readDayValuation(
        HOLDINGS_WITH_WARRANT,
        JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY)),
        JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
      )
    ).toMatchObject({ day: '2026-12-28', quotedCount: 4, totalValue: 1711000 })
  })

  it('reports missing close count when manual retry still cannot fetch the missing warrant', async () => {
    seedDec24WithWarrant('2026-12-23')
    vi.setSystemTime(new Date('2026-12-25T08:45:00+08:00'))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/close-price')) {
          return response({
            status: 'walkback-resolved',
            asOf: '2026-12-24',
            prices: {
              2330: { close: 960, previousClose: 950 },
              2317: { close: 200, previousClose: 198 },
              2454: { close: 1000, previousClose: 990 },
            },
          })
        }
        if (text.includes('/api/twse')) {
          return response({
            serverToday: '2026-12-25',
            msgArray: [{ c: '039999', d: '20261224', z: '-', y: '1.8' }],
          })
        }
        return response({ status: 'unexpected' }, false)
      })
    )

    const notifySaved = vi.fn()
    const { result } = renderHook(() =>
      useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT, notifySaved }))
    )
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true })
    })

    vi.setSystemTime(new Date('2026-12-25T09:30:00+08:00'))
    await act(async () => {
      await result.current.refreshPrices()
    })

    expect(notifySaved.mock.calls.at(-1)?.[0] || '').toContain(
      '還有 1 檔沒拿到 12/24 收盤（3/4 檔）'
    )
    expect(result.current.priceRead.status).toBe('partial')
  })

  it('guard: closed-day stale cache with missing code uses cold-start TWSE path (requires missingCodes.length === 0 guard)', async () => {
    vi.setSystemTime(new Date('2026-10-11T15:30:00+08:00'))
    localStorage.setItem(
      MARKET_PRICE_CACHE_KEY,
      JSON.stringify({
        marketDate: '2026-10-07',
        prices: { 2330: { price: 100, asOf: '2026-10-07' } },
      })
    )
    localStorage.setItem(
      MARKET_PRICE_SYNC_KEY,
      JSON.stringify({
        marketDate: '2026-10-07',
        syncedAt: '2026-10-07T14:00:00+08:00',
        status: 'success',
        codes: ['2330', '9990'],
        failedCodes: [],
        unquotedCodes: ['9990'],
      })
    )
    const calledUrls = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        calledUrls.push(text)
        if (text.includes('/api/twse')) {
          return response({
            serverToday: '2026-10-11',
            msgArray: [{ c: '2330', d: '20261008', z: '105', y: '100' }],
          })
        }
        if (text.includes('/api/close-price')) return response({ status: 'window-exhausted' })
        return response({ status: 'unexpected' }, false)
      })
    )

    const { result } = renderHook(() =>
      useMarketData(
        makeArgs({
          holdings: [
            { code: '2330', name: '甲', qty: 1000, cost: 90, price: 100 },
            { code: '9990', name: '乙', qty: 1000, cost: 50, price: 50 },
          ],
        })
      )
    )
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true })
    })

    // Must hit /api/twse on the cold-start path; removing `missingCodes.length === 0`
    // would send this to /api/close-price-only catchup and leave marketDate stuck at 2026-10-07.
    expect(calledUrls.some((u) => u.includes('/api/twse'))).toBe(true)
    expect(result.current.marketPriceSync.marketDate).toBe('20261008')
  })

  it('supp6 M1 (y-d23morning nt24): preserves 3 legacy stocks when warrant is untraded on 12/24', async () => {
    vi.setSystemTime(new Date('2026-12-28T08:45:00+08:00'))
    localStorage.setItem(
      MARKET_PRICE_CACHE_KEY,
      JSON.stringify({
        marketDate: '20261224',
        syncedAt: '2026-12-24T05:41:30.000Z',
        source: 'twse',
        status: 'fresh',
        prices: {
          2330: { price: 960, yesterday: 950, change: 10, changePct: 1.0526 },
          2317: { price: 200, yesterday: 198, change: 2, changePct: 1.0101 },
          2454: { price: 1000, yesterday: 990, change: 10, changePct: 1.0101 },
          '039999': { price: 1.8, yesterday: 1.8, change: null, changePct: null },
        },
        eventQuotes: {
          2330: [{ code: '2330', price: 960, asOf: '2026-12-24' }],
          2317: [{ code: '2317', price: 200, asOf: '2026-12-24' }],
          2454: [{ code: '2454', price: 1000, asOf: '2026-12-24' }],
          '039999': [{ code: '039999', price: 1.8, asOf: '2026-12-23' }],
        },
      })
    )
    localStorage.setItem(
      MARKET_PRICE_SYNC_KEY,
      JSON.stringify({
        marketDate: '20261224',
        serverToday: '2026-12-24',
        syncedAt: '2026-12-24T05:41:30.000Z',
        status: 'success',
        codes: ['2330', '2317', '2454', '039999'],
        failedCodes: [],
      })
    )
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/close-price')) {
          return response({
            status: 'walkback-resolved',
            asOf: '2026-12-24',
            prices: {
              2330: { close: 960, previousClose: 950 },
              2317: { close: 200, previousClose: 198 },
              2454: { close: 1000, previousClose: 990 },
            },
          })
        }
        if (text.includes('/api/twse')) {
          return response({
            serverToday: '2026-12-28',
            msgArray: [{ c: '039999', d: '20261224', z: '-', y: '1.8' }],
          })
        }
        return response({ status: 'unexpected' }, false)
      })
    )
    const { result } = renderHook(() =>
      useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT }))
    )
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true })
    })
    const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expect(readDayValuation(HOLDINGS_WITH_WARRANT, savedCache, savedSync)).toMatchObject({
      day: '2026-12-24',
      quotedCount: 3,
      leftOutCount: 1,
      totalValue: 1460000,
    })
  })

  it('supp6 M2 (big-deg): failed legacy warrants stay unconfirmed and keep partial 3/5 coverage', async () => {
    vi.setSystemTime(new Date('2026-12-25T08:45:00+08:00'))
    const bigHoldings = [
      ...HOLDINGS_WITH_WARRANT,
      { code: '039998', name: '示範購02', qty: 100000, cost: 0.4, price: 0.5, type: '權證' },
    ]
    localStorage.setItem(
      MARKET_PRICE_CACHE_KEY,
      JSON.stringify({
        marketDate: '20261224',
        syncedAt: '2026-12-24T05:40:00.000Z',
        source: 'twse',
        status: 'partial',
        prices: {
          2330: { price: 960, yesterday: 950, change: 10, changePct: 1.0526 },
          2317: { price: 200, yesterday: 198, change: 2, changePct: 1.0101 },
          2454: { price: 1000, yesterday: 990, change: 10, changePct: 1.0101 },
          '039999': { price: 1.89, yesterday: 1.8, change: 0.09, changePct: 5 },
          '039998': { price: 0.53, yesterday: 0.5, change: 0.03, changePct: 6 },
        },
        eventQuotes: {
          2330: [{ code: '2330', price: 960, asOf: '2026-12-24' }],
          2317: [{ code: '2317', price: 200, asOf: '2026-12-24' }],
          2454: [{ code: '2454', price: 1000, asOf: '2026-12-24' }],
        },
      })
    )
    localStorage.setItem(
      MARKET_PRICE_SYNC_KEY,
      JSON.stringify({
        marketDate: '20261224',
        serverToday: '2026-12-24',
        syncedAt: '2026-12-24T05:40:00.000Z',
        status: 'partial',
        codes: ['2330', '2317', '2454', '039999', '039998'],
        failedCodes: ['039999', '039998'],
      })
    )
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/close-price')) {
          return response({
            status: 'walkback-resolved',
            asOf: '2026-12-24',
            prices: {
              2330: { close: 960, previousClose: 950 },
              2317: { close: 200, previousClose: 198 },
              2454: { close: 1000, previousClose: 990 },
            },
          })
        }
        if (text.includes('/api/twse')) {
          return response({
            serverToday: '2026-12-25',
            msgArray: [
              { c: '039999', d: '20261224', z: '-', y: '1.8' },
              { c: '039998', d: '20261224', z: '-', y: '0.5' },
            ],
          })
        }
        return response({ status: 'unexpected' }, false)
      })
    )
    const { result } = renderHook(() => useMarketData(makeArgs({ holdings: bigHoldings })))
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true })
    })
    const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expect(savedSync.status).toBe('partial')
    expect(savedSync.failedCodes).toEqual(['039999', '039998'])
    expect(savedCache.prices['039999'].unconfirmed).toBe(true)
    expect(savedCache.prices['039998'].unconfirmed).toBe(true)
    expect(readDayValuation(bigHoldings, savedCache, savedSync)).toMatchObject({
      day: '2026-12-24',
      quotedCount: 3,
      leftOutCount: 2,
      totalValue: 1460000,
    })
  })

  it('supp6 M2 (st-g2): orphan 10:00 quote after failed whole-batch sync is never counted as close', async () => {
    vi.setSystemTime(new Date('2026-12-25T08:45:00+08:00'))
    localStorage.setItem(
      MARKET_PRICE_CACHE_KEY,
      JSON.stringify({
        marketDate: '20261224',
        syncedAt: '2026-12-24T05:40:00.000Z',
        source: 'twse',
        status: 'fresh',
        prices: {
          2330: { price: 960, yesterday: 950, change: 10, changePct: 1.0526 },
          2317: { price: 207.9, yesterday: 198, change: 9.9, changePct: 5 },
          2454: { price: 1000, yesterday: 990, change: 10, changePct: 1.0101 },
          '039999': { price: 2, yesterday: 1.8, change: 0.2, changePct: 11.1111 },
        },
        eventQuotes: {
          2330: [
            {
              code: '2330',
              price: 960,
              asOf: '2026-12-24',
              source: 'twse-mis',
              priceKind: 'intraday',
            },
          ],
          2454: [
            {
              code: '2454',
              price: 1000,
              asOf: '2026-12-24',
              source: 'twse-mis',
              priceKind: 'intraday',
            },
          ],
          '039999': [
            {
              code: '039999',
              price: 2,
              asOf: '2026-12-24',
              source: 'twse-mis',
              priceKind: 'intraday',
            },
          ],
        },
      })
    )
    localStorage.setItem(
      MARKET_PRICE_SYNC_KEY,
      JSON.stringify({
        marketDate: '20261224',
        serverToday: '2026-12-24',
        syncedAt: '2026-12-24T05:40:00.000Z',
        status: 'failed',
        codes: ['2330', '2317', '2454', '039999'],
        failedCodes: ['2330', '2317', '2454', '039999'],
      })
    )
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/close-price')) return response({ status: 'window-exhausted' })
        if (text.includes('/api/twse')) return response({ error: 'down' }, false)
        return response({ status: 'unexpected' }, false)
      })
    )
    const { result } = renderHook(() =>
      useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT }))
    )
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true })
    })
    const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expect(result.current.marketPriceCache.prices['2317'].unconfirmed).toBe(true)
    expect(readDayValuation(HOLDINGS_WITH_WARRANT, savedCache, savedSync)).toMatchObject({
      day: '2026-12-24',
      quotedCount: 3,
      leftOutCount: 1,
      totalValue: 1260000,
    })
  })

  it('supp6 M3 (ha.mjs open): manual refresh after failed post-close sync always retries when today close is missing', async () => {
    vi.setSystemTime(new Date('2026-12-29T10:00:00+08:00'))
    const notifySaved = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/twse')) {
          return response({
            serverToday: '2026-12-29',
            msgArray: [
              { c: '2330', d: '20261229', z: '1029', y: '980' },
              { c: '2317', d: '20261229', z: '215.25', y: '205' },
              { c: '2454', d: '20261229', z: '1060.5', y: '1010' },
              { c: '039999', d: '20261229', z: '2.31', y: '2.2' },
            ],
          })
        }
        if (text.includes('/api/close-price')) return response({ status: 'window-exhausted' })
        return response({ status: 'unexpected' }, false)
      })
    )
    const { result } = renderHook(() =>
      useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT, notifySaved }))
    )
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true })
    })

    // 13:36: auto-sync failed while TWSE was down
    vi.setSystemTime(new Date('2026-12-29T13:36:00+08:00'))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        if (String(url).includes('/api/twse')) return response({ error: 'down' }, false)
        return response({ status: 'window-exhausted' })
      })
    )
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true })
    })

    // 13:36:10: TWSE recovers; one manual click must fetch immediately
    vi.setSystemTime(new Date('2026-12-29T13:36:10+08:00'))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/twse')) {
          return response({
            serverToday: '2026-12-29',
            msgArray: [
              { c: '2330', d: '20261229', z: '990', y: '980' },
              { c: '2317', d: '20261229', z: '207', y: '205' },
              { c: '2454', d: '20261229', z: '1005', y: '1010' },
              { c: '039999', d: '20261229', z: '2.4', y: '2.2' },
            ],
          })
        }
        return response({ status: 'window-exhausted' })
      })
    )
    await act(async () => {
      await result.current.refreshPrices()
    })

    const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expect(notifySaved.mock.calls.at(-1)?.[0] || '').not.toContain('今天已執行過同步')
    expect(readDayValuation(HOLDINGS_WITH_WARRANT, savedCache, savedSync)).toMatchObject({
      day: '2026-12-29',
      quotedCount: 4,
      totalValue: 1744500,
    })
  })

  it('D1: same-session gap-fill rescues warrants when official close is unavailable without touching :767 full-day switch', async () => {
    // 1. Same-session gap-fill (:879): 3 stocks already on 12/24, warrant missing; official close down -> warrant rescued via TWSE
    vi.setSystemTime(new Date('2026-12-28T08:45:00+08:00'))
    localStorage.setItem(
      MARKET_PRICE_CACHE_KEY,
      JSON.stringify({
        marketDate: '2026-12-24',
        syncedAt: '2026-12-24T13:41:00+08:00',
        prices: {
          2330: { price: 980, yesterday: 970, change: 10, asOf: '2026-12-24', source: 'official' },
          2317: { price: 205, yesterday: 200, change: 5, asOf: '2026-12-24', source: 'official' },
          2454: {
            price: 1010,
            yesterday: 1000,
            change: 10,
            asOf: '2026-12-24',
            source: 'official',
          },
        },
      })
    )
    localStorage.setItem(
      MARKET_PRICE_SYNC_KEY,
      JSON.stringify({
        marketDate: '2026-12-24',
        syncedAt: '2026-12-24T13:41:00+08:00',
        status: 'partial',
        failedCodes: ['039999'],
      })
    )
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/close-price')) return response({ status: 'unavailable' }, false)
        if (text.includes('/api/twse')) {
          return response({
            serverToday: '2026-12-28',
            msgArray: [{ c: '039999', d: '20261224', z: '2.2', y: '2.0' }],
          })
        }
        return response({ status: 'unexpected' }, false)
      })
    )
    const { result, unmount } = renderHook(() =>
      useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT }))
    )
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: false })
    })
    const cacheAfterGapFill = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const syncAfterGapFill = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expect(
      readDayValuation(HOLDINGS_WITH_WARRANT, cacheAfterGapFill, syncAfterGapFill)
    ).toMatchObject({
      day: '2026-12-24',
      quotedCount: 4,
    })
    unmount()

    // 2. Full-day switch (:767): 12/24 4/4 saved, 12/29 08:45 official close down -> stays on 12/24 4/4
    vi.setSystemTime(new Date('2026-12-29T08:45:00+08:00'))
    localStorage.setItem(
      MARKET_PRICE_CACHE_KEY,
      JSON.stringify({
        marketDate: '2026-12-24',
        syncedAt: '2026-12-24T13:41:00+08:00',
        prices: {
          2330: { price: 980, yesterday: 970, change: 10, asOf: '2026-12-24', source: 'official' },
          2317: { price: 205, yesterday: 200, change: 5, asOf: '2026-12-24', source: 'official' },
          2454: {
            price: 1010,
            yesterday: 1000,
            change: 10,
            asOf: '2026-12-24',
            source: 'official',
          },
          '039999': {
            price: 2.2,
            yesterday: 2.0,
            change: 0.2,
            asOf: '2026-12-24',
            source: 'twse-close',
          },
        },
      })
    )
    localStorage.setItem(
      MARKET_PRICE_SYNC_KEY,
      JSON.stringify({
        marketDate: '2026-12-24',
        syncedAt: '2026-12-24T13:41:00+08:00',
        status: 'success',
      })
    )
    const fetchCalls = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        fetchCalls.push(text)
        if (text.includes('/api/close-price')) return response({ status: 'unavailable' }, false)
        return response({
          serverToday: '2026-12-29',
          msgArray: [{ c: '039999', d: '20261228', z: '2.5', y: '2.2' }],
        })
      })
    )
    const secondHook = renderHook(() =>
      useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT }))
    )
    await act(async () => {
      await secondHook.result.current.syncPostClosePrices({ silent: false })
    })
    const cacheAfterSwitch = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const syncAfterSwitch = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expect(fetchCalls.some((u) => u.includes('/api/twse'))).toBe(false)
    expect(
      readDayValuation(HOLDINGS_WITH_WARRANT, cacheAfterSwitch, syncAfterSwitch)
    ).toMatchObject({
      day: '2026-12-24',
      quotedCount: 4,
    })
  })

  it('D3: toast uses active non-cash holdings denominator, never mentions CASH or watchlist, and never claims updated on failure', async () => {
    const holdingsWithCash = [
      ...HOLDINGS_WITH_WARRANT,
      { code: 'CASH', name: '現金', qty: 50000, cost: 1, type: '現金' },
    ]
    const notifySaved = vi.fn()
    const d3Urls = []
    vi.setSystemTime(new Date('2026-12-29T13:36:00+08:00'))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        d3Urls.push(text)
        if (text.includes('/api/twse')) {
          return response({
            serverToday: '2026-12-29',
            msgArray: [
              { c: '2330', d: '20261229', z: '990', y: '980' },
              { c: '2317', d: '20261229', z: '207', y: '205' },
              { c: '2454', d: '20261229', z: '1005', y: '1010' },
              { c: '039999', d: '20261229', z: '2.4', y: '2.2' },
            ],
          })
        }
        if (text.includes('/api/close-price')) {
          return response(
            officialFixture({ 2330: 990, 2317: 207, 2454: 1005, '039999': 2.4 }, '2026-12-29')
          )
        }
        return response({ status: 'window-exhausted' })
      })
    )
    const { result } = renderHook(() =>
      useMarketData(
        makeArgs({
          holdings: holdingsWithCash,
          watchlist: [
            { code: '2308', name: '台達電' },
            { code: '2881', name: '富邦金' },
          ],
          notifySaved,
        })
      )
    )
    await act(async () => {
      await result.current.refreshPrices()
    })
    expect(d3Urls.some((u) => u.includes('CASH'))).toBe(false)
    expect(notifySaved.mock.calls.at(-1)?.[0]).toBe('✅ 已更新到 12/29 收盤（4 檔）')

    // Total failure must never say 已更新到
    vi.setSystemTime(new Date('2026-12-29T14:00:00+08:00'))
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response({ status: 'down' }, false))
    )
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: false, force: true })
    })
    expect(notifySaved.mock.calls.at(-1)?.[0] || '').not.toContain('已更新到')
  })

  it('D3 / 7b: post-close fetch at 14:00 with warrant on TWSE reports 已更新到 收盤 (matches dayValuation isQuoteProvenClose)', async () => {
    const notifySaved = vi.fn()
    vi.setSystemTime(new Date('2026-12-29T14:00:00+08:00'))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/twse')) {
          return response({
            serverToday: '2026-12-29',
            msgArray: [
              { c: '2330', d: '20261229', z: '990', y: '980' },
              { c: '2317', d: '20261229', z: '207', y: '205' },
              { c: '2454', d: '20261229', z: '1005', y: '1010' },
              { c: '039999', d: '20261229', z: '2.4', y: '2.2' },
            ],
          })
        }
        if (text.includes('/api/close-price')) {
          return response(officialFixture({ 2330: 990, 2317: 207, 2454: 1005 }, '2026-12-29'))
        }
        return response({ status: 'window-exhausted' })
      })
    )
    const { result } = renderHook(() =>
      useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT, notifySaved }))
    )
    await act(async () => {
      await result.current.refreshPrices()
    })
    expect(notifySaved.mock.calls.at(-1)?.[0]).toBe('✅ 已更新到 12/29 收盤（4 檔）')
  })

  it('D3: 0/4 pre-close says no prices yet (never intraday)', async () => {
    const { buildPriceSyncResultToast } = await import('../../src/lib/priceSyncPresentation.js')
    expect(
      buildPriceSyncResultToast({
        holdings: HOLDINGS_WITH_WARRANT,
        cache: { marketDate: '2026-12-29', prices: {} },
        sync: { marketDate: '2026-12-29', status: 'idle' },
        clock: { marketDate: '2026-12-29', minutes: 812 },
        targetSession: '2026-12-28',
        didFetch: false,
        gateReason: 'before-close',
      })
    ).toBe('⚠️ 收盤後才更新，現在還沒有價格可以顯示')
    expect(
      buildPriceSyncResultToast({
        holdings: HOLDINGS_WITH_WARRANT,
        cache: { marketDate: '2026-12-29', prices: {} },
        sync: { marketDate: '2026-12-29', status: 'idle' },
        clock: { marketDate: '2026-12-29', minutes: 840 },
        targetSession: '2026-12-29',
        didFetch: false,
        gateReason: 'ready',
      })
    ).toBe('⚠️ 12/29 收盤還沒拿到，現在還沒有價格可以顯示')
  })

  it('D2: 4 attempts for 12/28 at 13:25-13:34 do not block 12/29 auto-sync at 13:35', async () => {
    vi.setSystemTime(new Date('2026-12-29T13:35:00+08:00'))
    localStorage.setItem(
      'pf-market-auto-attempts-v1',
      JSON.stringify({
        windowStartedAt: '2026-12-29T13:25:00+08:00',
        lastAttemptAt: '2026-12-29T13:34:00+08:00',
        attempts: 4,
        session: '2026-12-28',
      })
    )
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        if (String(url).includes('/api/twse')) {
          return response({
            serverToday: '2026-12-29',
            msgArray: [
              { c: '2330', d: '20261229', z: '990', y: '980' },
              { c: '2317', d: '20261229', z: '207', y: '205' },
              { c: '2454', d: '20261229', z: '1005', y: '1010' },
              { c: '039999', d: '20261229', z: '2.4', y: '2.2' },
            ],
          })
        }
        return response({ status: 'window-exhausted' })
      })
    )
    const { result } = renderHook(() =>
      useMarketData(makeArgs({ holdings: HOLDINGS_WITH_WARRANT }))
    )
    await act(async () => {
      await result.current.syncPostClosePrices({ silent: true })
    })
    const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expect(readDayValuation(HOLDINGS_WITH_WARRANT, savedCache, savedSync)).toMatchObject({
      day: '2026-12-29',
      quotedCount: 4,
      totalValue: 1744500,
    })
  })

  it('fetches immediately on post-close refresh without confirmation when one code lacks today close', async () => {
    vi.setSystemTime(new Date('2026-12-29T15:00:00+08:00'))
    const holdings = [
      { code: '2330', name: '台積電', qty: 100, cost: 900, price: 990 },
      { code: '9901', name: '缺今收股', qty: 100, cost: 90, price: 100 },
    ]
    localStorage.setItem(
      MARKET_PRICE_CACHE_KEY,
      JSON.stringify({
        marketDate: '2026-12-29',
        syncedAt: '2026-12-29T14:00:00+08:00',
        prices: {
          2330: {
            price: 990,
            yesterday: 980,
            change: 10,
            asOf: '2026-12-29',
            fetchedAt: '2026-12-29T14:00:00+08:00',
            source: 'twse',
          },
          9901: {
            price: 100,
            yesterday: 99,
            change: 1,
            asOf: '2026-12-28',
            fetchedAt: '2026-12-28T14:00:00+08:00',
            source: 'twse',
          },
        },
      })
    )
    localStorage.setItem(
      MARKET_PRICE_SYNC_KEY,
      JSON.stringify({
        marketDate: '2026-12-29',
        serverToday: '2026-12-29',
        syncedAt: '2026-12-29T14:00:00+08:00',
        status: 'partial',
        codes: ['2330', '9901'],
        failedCodes: ['9901'],
      })
    )
    const requestConfirmation = vi.fn(async () => false)
    const fetchMock = vi.fn(async (url) => {
      if (String(url).includes('/api/twse')) {
        return response({
          serverToday: '2026-12-29',
          msgArray: [
            { c: '2330', d: '20261229', z: '990', y: '980' },
            { c: '9901', d: '20261229', z: '102', y: '100' },
          ],
        })
      }
      return response({ status: 'window-exhausted' })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { result } = renderHook(() => useMarketData(makeArgs({ holdings, requestConfirmation })))
    await act(async () => {
      await result.current.refreshPrices()
    })
    expect(requestConfirmation).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalled()
  })

  it('asks for confirmation on post-close refresh when all tracked codes have today close', async () => {
    vi.setSystemTime(new Date('2026-12-29T15:00:00+08:00'))
    const holdings = [
      { code: '2330', name: '台積電', qty: 100, cost: 900, price: 990 },
      { code: '9901', name: '已收盤股', qty: 100, cost: 90, price: 102 },
    ]
    localStorage.setItem(
      MARKET_PRICE_CACHE_KEY,
      JSON.stringify({
        marketDate: '2026-12-29',
        syncedAt: '2026-12-29T14:00:00+08:00',
        prices: {
          2330: {
            price: 990,
            yesterday: 980,
            change: 10,
            asOf: '2026-12-29',
            fetchedAt: '2026-12-29T14:00:00+08:00',
            source: 'twse',
          },
          9901: {
            price: 102,
            yesterday: 100,
            change: 2,
            asOf: '2026-12-29',
            fetchedAt: '2026-12-29T14:00:00+08:00',
            source: 'twse',
          },
        },
      })
    )
    localStorage.setItem(
      MARKET_PRICE_SYNC_KEY,
      JSON.stringify({
        marketDate: '2026-12-29',
        serverToday: '2026-12-29',
        syncedAt: '2026-12-29T14:00:00+08:00',
        status: 'success',
        codes: ['2330', '9901'],
        failedCodes: [],
      })
    )
    const requestConfirmation = vi.fn(async () => false)
    const { result } = renderHook(() => useMarketData(makeArgs({ holdings, requestConfirmation })))
    await act(async () => {
      await result.current.refreshPrices()
    })
    expect(requestConfirmation).toHaveBeenCalledTimes(1)
  })
})

describe('A-fix-17 review2: post-close toast, no-trade date preservation, and confirm dialog date', () => {
  const REVIEW_HOLDINGS = [
    { code: '2330', name: '台積電', qty: 1000, cost: 500, price: 960 },
    { code: '2317', name: '鴻海', qty: 2000, cost: 200, price: 200 },
    { code: '2454', name: '聯發科', qty: 100, cost: 1000, price: 1000 },
    { code: '0050', name: '元大台灣50', qty: 1000, cost: 180, price: 190 },
    { code: '030001', name: '測試權證01', qty: 10000, cost: 1.2, price: 0.9, type: '權證' },
  ]

  function dec28TwsePayload() {
    return {
      serverToday: '2026-12-28',
      msgArray: [
        { c: '2330', d: '20261228', z: '980', y: '960' },
        { c: '2317', d: '20261228', z: '205', y: '200' },
        { c: '2454', d: '20261228', z: '1010', y: '1000' },
        { c: '0050', d: '20261228', z: '192', y: '190' },
        { c: '030001', d: '20261228', z: '0.95', y: '0.9' },
      ],
    }
  }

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

  it('14:00 sync with 4 stocks + warrant 030001 and official close OK reports 已更新到 12/28 收盤（5 檔）', async () => {
    vi.setSystemTime(new Date('2026-12-28T14:00:00+08:00'))
    const notifySaved = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/twse')) return response(dec28TwsePayload())
        if (text.includes('/api/close-price')) {
          return response(
            officialFixture({ 2330: 980, 2317: 205, 2454: 1010, '0050': 192 }, '2026-12-28')
          )
        }
        return response({ status: 'window-exhausted' })
      })
    )
    const { result } = renderHook(() =>
      useMarketData(makeArgs({ holdings: REVIEW_HOLDINGS, notifySaved }))
    )
    await act(async () => {
      await result.current.refreshPrices()
    })
    expect(notifySaved.mock.calls.at(-1)?.[0]).toBe('✅ 已更新到 12/28 收盤（5 檔）')
  })

  it('14:00 sync with 4 stocks + warrant 030001 and official close down reports 已更新到 12/28 收盤（5 檔）', async () => {
    vi.setSystemTime(new Date('2026-12-28T14:00:00+08:00'))
    const notifySaved = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/twse')) return response(dec28TwsePayload())
        return response({ status: 'unavailable' }, false)
      })
    )
    const { result } = renderHook(() =>
      useMarketData(makeArgs({ holdings: REVIEW_HOLDINGS, notifySaved }))
    )
    await act(async () => {
      await result.current.refreshPrices()
    })
    expect(notifySaved.mock.calls.at(-1)?.[0]).toBe('✅ 已更新到 12/28 收盤（5 檔）')
  })

  it('22:30 sync with warrant 030001 still on TWSE reports 已更新到 12/28 收盤（5 檔）', async () => {
    vi.setSystemTime(new Date('2026-12-28T22:30:00+08:00'))
    const notifySaved = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/twse')) return response(dec28TwsePayload())
        if (text.includes('/api/close-price')) {
          return response(
            officialFixture({ 2330: 980, 2317: 205, 2454: 1010, '0050': 192 }, '2026-12-28')
          )
        }
        return response({ status: 'window-exhausted' })
      })
    )
    const { result } = renderHook(() =>
      useMarketData(makeArgs({ holdings: REVIEW_HOLDINGS, notifySaved }))
    )
    await act(async () => {
      await result.current.refreshPrices()
    })
    expect(notifySaved.mock.calls.at(-1)?.[0]).toBe('✅ 已更新到 12/28 收盤（5 檔）')
  })

  it('13:30 cached quote followed by failed 13:40 retry never claims 已更新到', async () => {
    vi.setSystemTime(new Date('2026-12-28T13:30:00+08:00'))
    const notifySaved = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('/api/twse')) return response(dec28TwsePayload())
        return response({ status: 'window-exhausted' })
      })
    )
    const { result } = renderHook(() =>
      useMarketData(makeArgs({ holdings: REVIEW_HOLDINGS, notifySaved }))
    )
    await act(async () => {
      await result.current.refreshPrices()
    })
    expect(notifySaved.mock.calls.at(-1)?.[0]).toBe('⚠️ 收盤後才更新，現在顯示 12/28 盤中價')

    const savedCache = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const savedSync = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    vi.setSystemTime(new Date('2026-12-28T13:40:00+08:00'))
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response({ status: 'down' }, false))
    )
    await act(async () => {
      await result.current.refreshPrices()
    })
    expect(notifySaved.mock.calls.at(-1)?.[0] || '').not.toContain('已更新到')

    const { buildPriceSyncResultToast } = await import('../../src/lib/priceSyncPresentation.js')
    const toastAfterFail = buildPriceSyncResultToast({
      holdings: REVIEW_HOLDINGS,
      cache: savedCache,
      sync: { ...savedSync, status: 'failed', syncedAt: '2026-12-28T13:40:00+08:00' },
      clock: { marketDate: '2026-12-28', minutes: 820 },
      targetSession: '2026-12-28',
      didFetch: false,
      gateReason: 'ready',
    })
    expect(toastAfterFail).toBe('⚠️ 12/28 收盤還沒拿到，現在還沒有價格可以顯示')
    expect(toastAfterFail).not.toContain('已更新到')
  })

  it('no-trade warrant preserves cached date when yesterday equals cached price, leaves date blank otherwise (including single-holding cache)', async () => {
    const { readHoldingPriceDays } = await import('../../src/lib/dayValuation.js')
    vi.setSystemTime(new Date('2026-12-28T13:36:30+08:00'))

    // 5a: same price (0.9 === 0.9) -> preserves 2026-12-24, still excluded from 2026-12-28 totals, no extra fields on holdings
    localStorage.setItem(
      MARKET_PRICE_CACHE_KEY,
      JSON.stringify({
        marketDate: '2026-12-24',
        syncedAt: '2026-12-24T14:00:00+08:00',
        prices: {
          2330: {
            price: 960,
            yesterday: 950,
            change: 10,
            asOf: '2026-12-24',
            fetchedAt: '2026-12-24T14:00:00+08:00',
            source: 'twse',
          },
          2317: {
            price: 200,
            yesterday: 198,
            change: 2,
            asOf: '2026-12-24',
            fetchedAt: '2026-12-24T14:00:00+08:00',
            source: 'twse',
          },
          2454: {
            price: 1000,
            yesterday: 990,
            change: 10,
            asOf: '2026-12-24',
            fetchedAt: '2026-12-24T14:00:00+08:00',
            source: 'twse',
          },
          '0050': {
            price: 190,
            yesterday: 188,
            change: 2,
            asOf: '2026-12-24',
            fetchedAt: '2026-12-24T14:00:00+08:00',
            source: 'twse',
          },
          '030001': {
            price: 0.9,
            yesterday: 0.85,
            change: 0.05,
            asOf: '2026-12-24',
            fetchedAt: '2026-12-24T14:00:00+08:00',
            source: 'twse',
          },
        },
      })
    )
    localStorage.setItem(
      MARKET_PRICE_SYNC_KEY,
      JSON.stringify({
        marketDate: '2026-12-24',
        serverToday: '2026-12-24',
        syncedAt: '2026-12-24T14:00:00+08:00',
        status: 'success',
        codes: ['2330', '2317', '2454', '0050', '030001'],
        failedCodes: [],
      })
    )
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        if (String(url).includes('/api/twse')) {
          return response({
            serverToday: '2026-12-28',
            msgArray: [
              { c: '2330', d: '20261228', z: '980', y: '960' },
              { c: '2317', d: '20261228', z: '205', y: '200' },
              { c: '2454', d: '20261228', z: '1010', y: '1000' },
              { c: '0050', d: '20261228', z: '192', y: '190' },
              { c: '030001', d: '20261228', z: '-', y: '0.9' },
            ],
          })
        }
        return response({ status: 'window-exhausted' })
      })
    )
    const setHoldings = vi.fn()
    const samePriceHook = renderHook(() =>
      useMarketData(makeArgs({ holdings: REVIEW_HOLDINGS, setHoldings }))
    )
    await act(async () => {
      await samePriceHook.result.current.refreshPrices()
    })
    const savedCacheA = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
    const savedSyncA = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
    expect(savedCacheA.prices['030001'].price).toBe(0.9)
    expect(savedCacheA.prices['030001'].asOf).toBe('2026-12-24')
    expect(readHoldingPriceDays(REVIEW_HOLDINGS, savedCacheA, savedSyncA).get('030001')).toBe(
      '2026-12-24'
    )
    expect(readDayValuation(REVIEW_HOLDINGS, savedCacheA, savedSyncA)).toMatchObject({
      day: '2026-12-28',
      quotedCount: 4,
      leftOutCount: 1,
    })
    for (const [updater] of setHoldings.mock.calls) {
      const nextRows = typeof updater === 'function' ? updater(REVIEW_HOLDINGS) : updater
      for (const row of nextRows) {
        expect('asOf' in row).toBe(false)
        expect('dayQuote' in row).toBe(false)
      }
    }
    samePriceHook.unmount()

    // 5b: different price (cached 0.85 !== yesterday 0.9) -> date left blank (5 holdings + single-holding warrant cache)
    const warrantOnly = [REVIEW_HOLDINGS[4]]
    for (const targetHoldings of [REVIEW_HOLDINGS, warrantOnly]) {
      localStorage.clear()
      const seedPrices =
        targetHoldings.length === 1
          ? {
              '030001': {
                price: 0.85,
                yesterday: 0.8,
                change: 0.05,
                asOf: '2026-12-24',
                fetchedAt: '2026-12-24T14:00:00+08:00',
                source: 'twse',
              },
            }
          : {
              2330: {
                price: 960,
                yesterday: 950,
                change: 10,
                asOf: '2026-12-24',
                fetchedAt: '2026-12-24T14:00:00+08:00',
                source: 'twse',
              },
              2317: {
                price: 200,
                yesterday: 198,
                change: 2,
                asOf: '2026-12-24',
                fetchedAt: '2026-12-24T14:00:00+08:00',
                source: 'twse',
              },
              2454: {
                price: 1000,
                yesterday: 990,
                change: 10,
                asOf: '2026-12-24',
                fetchedAt: '2026-12-24T14:00:00+08:00',
                source: 'twse',
              },
              '0050': {
                price: 190,
                yesterday: 188,
                change: 2,
                asOf: '2026-12-24',
                fetchedAt: '2026-12-24T14:00:00+08:00',
                source: 'twse',
              },
              '030001': {
                price: 0.85,
                yesterday: 0.8,
                change: 0.05,
                asOf: '2026-12-24',
                fetchedAt: '2026-12-24T14:00:00+08:00',
                source: 'twse',
              },
            }
      localStorage.setItem(
        MARKET_PRICE_CACHE_KEY,
        JSON.stringify({
          marketDate: '2026-12-24',
          syncedAt: '2026-12-24T14:00:00+08:00',
          prices: seedPrices,
        })
      )
      localStorage.setItem(
        MARKET_PRICE_SYNC_KEY,
        JSON.stringify({
          marketDate: '2026-12-24',
          serverToday: '2026-12-24',
          syncedAt: '2026-12-24T14:00:00+08:00',
          status: 'success',
          codes: targetHoldings.map((row) => row.code),
          failedCodes: [],
        })
      )
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url) => {
          if (String(url).includes('/api/twse')) {
            return response({
              serverToday: '2026-12-28',
              msgArray:
                targetHoldings.length === 1
                  ? [{ c: '030001', d: '20261228', z: '-', y: '0.9' }]
                  : [
                      { c: '2330', d: '20261228', z: '980', y: '960' },
                      { c: '2317', d: '20261228', z: '205', y: '200' },
                      { c: '2454', d: '20261228', z: '1010', y: '1000' },
                      { c: '0050', d: '20261228', z: '192', y: '190' },
                      { c: '030001', d: '20261228', z: '-', y: '0.9' },
                    ],
            })
          }
          return response({ status: 'window-exhausted' })
        })
      )
      const diffHook = renderHook(() => useMarketData(makeArgs({ holdings: targetHoldings })))
      await act(async () => {
        await diffHook.result.current.refreshPrices()
      })
      const savedCacheB = JSON.parse(localStorage.getItem(MARKET_PRICE_CACHE_KEY))
      const savedSyncB = JSON.parse(localStorage.getItem(MARKET_PRICE_SYNC_KEY))
      expect(savedCacheB.prices['030001'].price).toBe(0.9)
      expect(savedCacheB.prices['030001'].asOf).toBeUndefined()
      expect(readHoldingPriceDays(targetHoldings, savedCacheB, savedSyncB).get('030001')).toBeNull()
      expect(readDayValuation(targetHoldings, savedCacheB, savedSyncB).leftOutCount).toBe(1)
      diffHook.unmount()
    }
  })

  it('sync confirmation dialog displays the same date as header valuation when QS evidence is absent, and unconfirmed only when header has no date', async () => {
    const { buildPortfolioHeadlineEnvelope } =
      await import('../../src/lib/portfolioHeadlineEnvelope.js')
    vi.setSystemTime(new Date('2026-12-28T14:00:00+08:00'))

    // 6a: cache has valid post-close 12/28 quotes, no QS-certified priceEvidence.lastComplete
    const closedCache = {
      marketDate: '2026-12-28',
      syncedAt: '2026-12-28T13:36:00+08:00',
      prices: {
        2330: {
          price: 980,
          yesterday: 960,
          change: 20,
          asOf: '2026-12-28',
          fetchedAt: '2026-12-28T13:36:00+08:00',
          source: 'twse',
        },
        2317: {
          price: 205,
          yesterday: 200,
          change: 5,
          asOf: '2026-12-28',
          fetchedAt: '2026-12-28T13:36:00+08:00',
          source: 'twse',
        },
        2454: {
          price: 1010,
          yesterday: 1000,
          change: 10,
          asOf: '2026-12-28',
          fetchedAt: '2026-12-28T13:36:00+08:00',
          source: 'twse',
        },
        '0050': {
          price: 192,
          yesterday: 190,
          change: 2,
          asOf: '2026-12-28',
          fetchedAt: '2026-12-28T13:36:00+08:00',
          source: 'twse',
        },
        '030001': {
          price: 0.95,
          yesterday: 0.9,
          change: 0.05,
          asOf: '2026-12-28',
          fetchedAt: '2026-12-28T13:36:00+08:00',
          source: 'twse',
        },
      },
    }
    const closedSync = {
      marketDate: '2026-12-28',
      serverToday: '2026-12-28',
      syncedAt: '2026-12-28T13:36:00+08:00',
      status: 'success',
      codes: ['2330', '2317', '2454', '0050', '030001'],
      failedCodes: [],
    }
    const headerEnvelope = buildPortfolioHeadlineEnvelope({
      portfolioId: 'me',
      portfolio: {
        portfolioId: 'me',
        effectiveHoldings: REVIEW_HOLDINGS,
        fields: {
          holdings: {
            selected: { status: 'confirmed', portfolioId: 'me', value: REVIEW_HOLDINGS },
          },
        },
      },
      priceEvidence: null,
      priceRead: null,
      marketPriceCache: closedCache,
      marketPriceSync: closedSync,
      targetSession: '2026-12-28',
      valuationClock: { marketDate: '2026-12-28', minutes: 840 },
    })
    expect(headerEnvelope.asOf).toBe('2026-12-28')

    localStorage.setItem(MARKET_PRICE_CACHE_KEY, JSON.stringify(closedCache))
    localStorage.setItem(MARKET_PRICE_SYNC_KEY, JSON.stringify(closedSync))
    const notifySaved = vi.fn()
    const requestConfirmation = vi.fn(async () => false)
    const hookA = renderHook(() =>
      useMarketData(makeArgs({ holdings: REVIEW_HOLDINGS, notifySaved, requestConfirmation }))
    )
    await act(async () => {
      await hookA.result.current.refreshPrices()
    })
    expect(requestConfirmation).toHaveBeenCalledTimes(1)
    expect(requestConfirmation.mock.calls[0][0]).toMatchObject({
      title: '收盤價已同步',
    })
    expect(requestConfirmation.mock.calls[0][0].message.split('\n')[0]).toBe(
      '收盤價已同步（截至 12/28）。'
    )
    expect(notifySaved.mock.calls.at(-1)?.[0]).toBe('✅ 使用既有收盤價快取')
    hookA.unmount()

    // 6b: genuinely undated cache -> header asOf is null -> dialog says 未確認
    localStorage.clear()
    const undatedCache = {
      marketDate: null,
      syncedAt: null,
      prices: Object.fromEntries(
        REVIEW_HOLDINGS.map((row) => [row.code, { price: row.price, yesterday: row.price }])
      ),
    }
    const undatedHeader = buildPortfolioHeadlineEnvelope({
      portfolioId: 'me',
      portfolio: {
        portfolioId: 'me',
        effectiveHoldings: REVIEW_HOLDINGS,
        fields: {
          holdings: {
            selected: { status: 'confirmed', portfolioId: 'me', value: REVIEW_HOLDINGS },
          },
        },
      },
      priceEvidence: null,
      priceRead: null,
      marketPriceCache: undatedCache,
      marketPriceSync: closedSync,
      targetSession: '2026-12-28',
      valuationClock: { marketDate: '2026-12-28', minutes: 840 },
    })
    expect(undatedHeader.asOf).toBeNull()

    localStorage.setItem(MARKET_PRICE_CACHE_KEY, JSON.stringify(undatedCache))
    localStorage.setItem(MARKET_PRICE_SYNC_KEY, JSON.stringify(closedSync))
    const confirmUndated = vi.fn(async () => false)
    const hookB = renderHook(() =>
      useMarketData(makeArgs({ holdings: REVIEW_HOLDINGS, requestConfirmation: confirmUndated }))
    )
    await act(async () => {
      await hookB.result.current.refreshPrices()
    })
    expect(confirmUndated).toHaveBeenCalledTimes(1)
    expect(confirmUndated.mock.calls[0][0]).toMatchObject({
      title: '價格快取已存在',
    })
    expect(confirmUndated.mock.calls[0][0].message.split('\n')[0]).toBe(
      '價格快取已存在（收盤價日期尚未確認）。'
    )
    hookB.unmount()
  })
})
