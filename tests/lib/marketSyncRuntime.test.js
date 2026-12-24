import { describe, expect, it } from 'vitest'
import {
  buildTwseBatchQueries,
  collectTrackedCodes,
  collectWarrantCodes,
  extractQuotesFromTwsePayload,
  normalizeTrackedCodes,
} from '../../src/lib/marketSyncRuntime.js'
import { extractBestPrice, extractYesterday } from '../../src/lib/market.js'
import { readDayValuation } from '../../src/lib/dayValuation.js'

describe('lib/marketSyncRuntime', () => {
  it('normalizes tracked codes and collects them from holdings watchlist and events', () => {
    const storage = {
      'pf-alt-holdings-v2': [{ code: '2454' }],
      'pf-alt-watchlist-v1': [{ code: '2308' }],
      'pf-alt-news-events-v1': [{ stocks: ['聯發科 2454', '台達電 2308'] }],
    }

    const codes = collectTrackedCodes({
      portfolios: [{ id: 'me' }, { id: 'alt' }],
      currentActivePortfolioId: 'me',
      currentViewMode: 'portfolio',
      liveState: {
        holdings: [{ code: '2330' }, { code: '2454' }],
        watchlist: [{ code: '3661' }],
        newsEvents: [{ stocks: ['台積電 2330', '世芯 3661'] }],
      },
      readStorageValue: (key) => storage[key] || null,
      pfKey: (pid, suffix) => `pf-${pid}-${suffix}`,
      portfolioAliasToSuffix: {
        holdings: 'holdings-v2',
        watchlist: 'watchlist-v1',
        newsEvents: 'news-events-v1',
      },
      getEventStockCodes: (event) =>
        (Array.isArray(event?.stocks) ? event.stocks : [])
          .map((item) => String(item).match(/\d+/)?.[0])
          .filter(Boolean),
      portfolioViewMode: 'portfolio',
    })

    expect(normalizeTrackedCodes(['2330', ' 2330 ', '', null, '2454'])).toEqual(['2330', '2454'])
    expect(codes.sort()).toEqual(['2308', '2330', '2454', '3661'])
    expect(buildTwseBatchQueries(['2330', '2454', '2308'], 2)).toEqual([['2330', '2454'], ['2308']])
  })

  it('extracts quote snapshots from TWSE payloads', () => {
    const extracted = extractQuotesFromTwsePayload(
      {
        msgArray: [
          { c: '2330', d: '20260328', z: '952', y: '948' },
          { c: '2454', d: '20260328', h: '1182', y: '1190' },
        ],
      },
      {
        extractBestPrice: (item) => Number(item.z || item.h || 0) || null,
        extractYesterday: (item) => Number(item.y || 0) || null,
      }
    )

    expect(extracted.marketDate).toBe('20260328')
    expect(extracted.quotes).toEqual({
      2330: expect.objectContaining({ price: 952, yesterday: 948, change: 4 }),
      // B-2: h-only row has no executed trade (z), so daily delta stays unknown (null).
      2454: expect.objectContaining({
        price: 1182,
        yesterday: 1190,
        change: null,
        changePct: null,
      }),
    })
  })

  it('SWEEP-45: a priced row with no 昨收 baseline gets change:null (not a fabricated flat 0)', () => {
    const extracted = extractQuotesFromTwsePayload(
      { msgArray: [{ c: '2330', d: '20260328', z: '952' }] }, // price but no y
      {
        extractBestPrice: (item) => Number(item.z || item.h || 0) || null,
        extractYesterday: (item) => Number(item.y || 0) || null,
      }
    )
    // change must be null so the today-metric `change != null` gate EXCLUDES it — not 0, which would
    // masquerade as a genuine flat day and dilute today-%.
    expect(extracted.quotes['2330'].change).toBeNull()
    expect(extracted.quotes['2330'].changePct).toBeNull()
    expect(extracted.quotes['2330'].price).toBe(952)
  })

  it('keeps 昨收 as a valid reference price without fabricating a flat day for a no-trade row', () => {
    const extracted = extractQuotesFromTwsePayload(
      { msgArray: [{ c: '2330', d: '20260328', z: '-', h: '-', o: '-', y: '952' }] },
      {
        extractBestPrice: (item) => {
          for (const raw of [item.z, item.h, item.o, item.y]) {
            const value = Number(raw)
            if (Number.isFinite(value) && value > 0) return value
          }
          return null
        },
        extractYesterday: (item) => Number(item.y || 0) || null,
      }
    )

    expect(extracted.quotes['2330']).toMatchObject({
      price: 952,
      yesterday: 952,
      change: null,
      changePct: null,
    })
  })

  it('captures the stock name from TWSE `n` (so code-only uploaded holdings can be named)', () => {
    const extracted = extractQuotesFromTwsePayload(
      {
        msgArray: [
          { c: '6239', d: '20260619', n: '力成', z: '184.5', y: '182.5' },
          { c: '2330', d: '20260619', z: '952', y: '948' }, // no name field
        ],
      },
      {
        extractBestPrice: (item) => Number(item.z || 0) || null,
        extractYesterday: (item) => Number(item.y || 0) || null,
      }
    )
    expect(extracted.quotes['6239'].name).toBe('力成')
    expect(extracted.quotes['2330']).not.toHaveProperty('name') // absent `n` → no name key
  })

  it('does NOT report a marketDate when every row is price-less (audit PR #489)', () => {
    // TWSE returns rows with `z:'-'` (no trade) but still carries `d`. The date must only come
    // from an ACCEPTED quote, otherwise a zero-quote result ships a non-null marketDate and the
    // dashboard prints a fabricated「截至 <date>」for data we never got.
    const extracted = extractQuotesFromTwsePayload(
      {
        msgArray: [
          { c: '2330', d: '20260328', z: '-', h: '-', y: '-' },
          { c: '2454', d: '20260328', z: '-', h: '-', y: '-' },
        ],
      },
      {
        extractBestPrice: (item) => Number(item.z || item.h || 0) || null,
        extractYesterday: (item) => Number(item.y || 0) || null,
      }
    )

    expect(extracted.quotes).toEqual({})
    expect(extracted.marketDate).toBeNull()
  })

  it('reports the date only for rows that produced a usable quote (mixed payload, PR #489)', () => {
    const extracted = extractQuotesFromTwsePayload(
      {
        msgArray: [
          { c: '2330', d: '20260327', z: '-', y: '-' }, // price-less, older date → must be ignored
          { c: '2454', d: '20260328', z: '1180', y: '1170' }, // accepted
        ],
      },
      {
        extractBestPrice: (item) => Number(item.z || item.h || 0) || null,
        extractYesterday: (item) => Number(item.y || 0) || null,
      }
    )

    expect(Object.keys(extracted.quotes)).toEqual(['2454'])
    expect(extracted.marketDate).toBe('20260328')
  })

  it('B-2: does not treat intraday high (h) or open (o) as traded price or daily PnL', () => {
    const extracted = extractQuotesFromTwsePayload(
      {
        msgArray: [{ c: '2330', d: '20261228', z: '-', h: '1050', o: '1005', y: '1000' }],
      },
      { extractBestPrice, extractYesterday, includeEvidence: true }
    )
    expect(extracted.quotes['2330']).toMatchObject({
      price: 1000,
      yesterday: 1000,
      change: null,
      changePct: null,
    })
    expect(extracted.priceRows['2330']).toMatchObject({
      price: 1000,
      priceKind: 'reference',
      asOf: null,
    })
    const valuation = readDayValuation(
      [{ code: '2330', name: '甲', qty: 1000, cost: 500, price: 1000 }],
      {
        marketDate: '2026-12-28',
        prices: { 2330: { ...extracted.quotes['2330'], asOf: '2026-12-28' } },
      }
    )
    expect(valuation.quotedCount).toBe(0)
    expect(valuation.today.todayTotalPnl).toBeNull()
  })

  it('excludes cash holdings from collectTrackedCodes and identifies warrants by type/name in collectWarrantCodes (D1/D3)', () => {
    const liveState = {
      holdings: [
        { code: '2330', name: '台積電', type: '股票' },
        { code: 'CASH', name: '現金', type: '現金' },
        { code: '099901', name: '示範權證01', type: '權證' },
        { code: '701234', name: '加百裕國票58購01', type: '股票' },
        { code: '030001', name: '普通假股甲', type: '股票' },
      ],
      watchlist: [{ code: '041234', name: '聯發科凱基58認售', type: '股票' }],
      newsEvents: [],
    }
    const baseArgs = {
      portfolios: [{ id: 'me' }],
      currentActivePortfolioId: 'me',
      currentViewMode: 'portfolio',
      liveState,
      readStorageValue: () => null,
      pfKey: (pid, suffix) => `pf-${pid}-${suffix}`,
      portfolioAliasToSuffix: {
        holdings: 'holdings-v2',
        watchlist: 'watchlist-v1',
        newsEvents: 'news-events-v1',
      },
      getEventStockCodes: () => [],
      portfolioViewMode: 'portfolio',
    }
    expect(collectTrackedCodes(baseArgs)).not.toContain('CASH')
    expect(collectWarrantCodes(baseArgs).sort()).toEqual(['041234', '099901', '701234'])
  })
})
