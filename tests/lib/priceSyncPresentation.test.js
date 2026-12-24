// @ts-check
import { describe, expect, it } from 'vitest'
import {
  buildPriceSyncResultToast,
  computeSyncGroupBreakdown,
  priceSyncAttemptMessage,
} from '../../src/lib/priceSyncPresentation.js'

const makeHoldings = (count) =>
  Array.from({ length: count }, (_, i) => ({
    code: String(1101 + i),
    name: `股${i + 1}`,
    qty: 1000,
    cost: 100,
    price: 100,
  }))

const makeWatchlist = (count) =>
  Array.from({ length: count }, (_, i) => ({
    code: String(3101 + i),
    name: `觀${i + 1}`,
  }))

describe('H-18 · price sync toast separates holdings and watchlist counts', () => {
  it('shows 持股 18/20、觀察股 0/15 for partial attempt message instead of 18/35', () => {
    const holdings = makeHoldings(20)
    const watchlist = makeWatchlist(15)
    const rows = Object.fromEntries(
      holdings.slice(0, 18).map((h) => [h.code, { price: 100, asOf: '2026-12-24' }])
    )
    const msg = priceSyncAttemptMessage(
      {
        status: 'partial',
        rows,
        requestedCodes: [...holdings, ...watchlist].map((r) => r.code),
      },
      { holdings, watchlist }
    )
    expect(msg).toBe('⚠️ 收盤價部分同步（持股 18/20、觀察股 0/15）')
  })

  it('keeps legacy partial copy when no watchlist exists', () => {
    const holdings = makeHoldings(2)
    const msg = priceSyncAttemptMessage({
      status: 'partial',
      rows: { 1101: { price: 100, asOf: '2026-12-24' } },
      requestedCodes: ['1101', '1102'],
    })
    expect(msg).toBe('⚠️ 收盤價部分同步（1/2 檔）')
    expect(holdings).toHaveLength(2)
  })

  it('separates holdings and watchlist in buildPriceSyncResultToast when watchlist is non-empty', () => {
    const holdings = makeHoldings(20)
    const watchlist = makeWatchlist(15)
    const prices = Object.fromEntries(
      holdings.slice(0, 18).map((h) => [
        h.code,
        {
          price: 100,
          yesterday: 99,
          change: 1,
          asOf: '2026-12-24',
          source: 'twse-close',
        },
      ])
    )
    const msg = buildPriceSyncResultToast({
      holdings,
      watchlist,
      cache: { marketDate: '2026-12-24', prices },
      sync: { status: 'partial', marketDate: '2026-12-24' },
      clock: { marketDate: '2026-12-24', minutes: 14 * 60 },
      targetSession: '2026-12-24',
      didFetch: true,
    })
    expect(msg).toBe('⚠️ 持股 18/20、觀察股 0/15（還有 2 檔持股沒拿到 12/24 收盤）')
  })

  it('keeps exact Contract 10 copy when watchlist is empty', () => {
    const holdings = makeHoldings(2)
    const msg = buildPriceSyncResultToast({
      holdings,
      watchlist: [],
      cache: {
        marketDate: '2026-10-12',
        prices: {
          1101: {
            price: 100,
            yesterday: 99,
            change: 1,
            asOf: '2026-10-12',
            source: 'twse-close',
          },
        },
      },
      sync: { status: 'partial', marketDate: '2026-10-12' },
      clock: { marketDate: '2026-10-12', minutes: 14 * 60 },
      targetSession: '2026-10-12',
      didFetch: true,
    })
    expect(msg).toBe('⚠️ 還有 1 檔沒拿到 10/12 收盤（1/2 檔）')
  })

  it('F1-fix-3: excludes held codes from watchlist counts when a holding also appears in watchlist', () => {
    const holdings = [
      { code: '2330', name: '台積電', qty: 1000, cost: 800, price: 1000 },
      { code: '2317', name: '鴻海', qty: 1000, cost: 150, price: 180 },
    ]
    const watchlist = [
      { code: '2330', name: '台積電' },
      { code: '2454', name: '聯發科' },
    ]
    const breakdown = computeSyncGroupBreakdown({
      holdings,
      watchlist,
      syncedCodes: ['2330', '2454'],
    })
    expect(breakdown).toEqual({
      holdingsSynced: 1,
      holdingsTotal: 2,
      watchlistSynced: 1,
      watchlistTotal: 1,
    })
    const msg = priceSyncAttemptMessage(
      {
        status: 'partial',
        rows: {
          2330: { price: 1000, asOf: '2026-12-24' },
          2454: { price: 1200, asOf: '2026-12-24' },
        },
        requestedCodes: ['2330', '2317', '2454'],
      },
      { holdings, watchlist }
    )
    expect(msg).toBe('⚠️ 收盤價部分同步（持股 1/2、觀察股 1/1）')
  })
})
