// @ts-check
import { describe, expect, it } from 'vitest'

import {
  buildPostCloseSyncMeta,
  countTradingDaysBetween,
  computeTradingDayLag,
  extractBestPrice,
  isMarketDateFallback,
  isTradingDay,
  normalizeMarketPriceCache,
  normalizeMarketPriceSync,
  normalizeTradingDayKey,
  getPriceChangePct,
  resolveLastTradingDayKey,
} from '../../src/lib/market.js'

describe('lib/market normalizeMarketPriceCache — stock name survives normalize (#551 live-path)', () => {
  it('preserves the quote name through normalize so backfillHoldingNamesFromQuotes works in prod', () => {
    // Non-mock: a raw quote shaped like extractQuotesFromTwsePayload output (carries `n`→name)
    // must keep `name` after normalize — every quote round-trips through here before the composer.
    const out = normalizeMarketPriceCache({
      marketDate: '2026-06-19',
      prices: {
        6239: { price: 184.5, yesterday: 182.5, change: 2, changePct: 1.1, name: '力成' },
        2330: { price: 952, yesterday: 948, change: 4, changePct: 0.42 }, // no name
      },
    })
    expect(out.prices['6239'].name).toBe('力成')
    expect(out.prices['2330']).not.toHaveProperty('name')
  })

  it('drops a blank/non-string name (no empty name key)', () => {
    const out = normalizeMarketPriceCache({
      marketDate: '2026-06-19',
      prices: { 6239: { price: 184.5, name: '   ' }, 2454: { price: 1180, name: 123 } },
    })
    expect(out.prices['6239']).not.toHaveProperty('name')
    expect(out.prices['2454']).not.toHaveProperty('name')
  })

  it('N2: change null/0/omitted survives RE-normalize (no fake flat day on round-trip)', () => {
    const raw = {
      marketDate: '2026-06-19',
      prices: {
        FLAT: { price: 100, change: 0, changePct: 0 }, // genuine flat day
        MISS: { price: 100, change: null, changePct: 0 }, // explicit missing
        OMIT: { price: 100, changePct: 0 }, // change field absent
        REAL: { price: 100, change: 5, changePct: 5 },
      },
    }
    const once = normalizeMarketPriceCache(raw)
    // A persisted normalized cache can be normalized AGAIN on read — Number(null) would resurrect a
    // missing change as 0 (a fake flat day). null must stay null; a genuine 0 must stay 0.
    const twice = normalizeMarketPriceCache(once)
    expect(once.prices.FLAT.change).toBe(0)
    expect(twice.prices.FLAT.change).toBe(0)
    expect(once.prices.MISS.change).toBeNull()
    expect(twice.prices.MISS.change).toBeNull()
    expect(once.prices.OMIT.change).toBeNull()
    expect(twice.prices.OMIT.change).toBeNull()
    expect(twice.prices.REAL.change).toBe(5)
  })

  it('keeps the day each quote belongs to, and adds none when the source has none', () => {
    const out = normalizeMarketPriceCache(
      normalizeMarketPriceCache({
        marketDate: '2026-06-19',
        prices: {
          2330: { price: 100, change: 1, asOf: '2026-06-19' },
          '030001': { price: 5, change: 1, asOf: '2026-06-18' },
          2317: { price: 50, change: 1 },
        },
      })
    )
    expect(out.prices['2330'].asOf).toBe('2026-06-19')
    expect(out.prices['030001'].asOf).toBe('2026-06-18')
    expect(out.prices['2317'].asOf).toBeUndefined()
  })

  it('preserves a valid reference price while keeping unavailable daily change and pct null', () => {
    const once = normalizeMarketPriceCache({
      marketDate: '2026-06-19',
      prices: {
        HALT: { price: 100, yesterday: 100, change: null, changePct: '--' },
        FLAT: { price: 100, yesterday: 100, change: 0, changePct: 0 },
      },
    })
    const twice = normalizeMarketPriceCache(once)

    expect(twice.prices.HALT).toMatchObject({
      price: 100,
      yesterday: 100,
      change: null,
      changePct: null,
    })
    expect(getPriceChangePct('HALT', twice.prices)).toBeNull()
    expect(twice.prices.FLAT).toMatchObject({ change: 0, changePct: 0 })
    expect(getPriceChangePct('FLAT', twice.prices)).toBe(0)
  })
})

describe('lib/market freshness dates', () => {
  it('normalizes compact and dashed trading day keys to the same comparison format', () => {
    expect(normalizeTradingDayKey('20260614')).toBe('2026-06-14')
    expect(normalizeTradingDayKey('2026/6/4')).toBe('2026-06-04')
    expect(normalizeTradingDayKey('2026-02-31')).toBeNull()
    expect(normalizeTradingDayKey('not-a-date')).toBeNull()
  })

  it('keeps serverToday in marketPriceSync as a normalized server date', () => {
    expect(
      normalizeMarketPriceSync({
        marketDate: '20260613',
        serverToday: '2026/06/14',
        syncedAt: '2026-06-14T08:30:00.000Z',
        status: 'success',
      })
    ).toMatchObject({
      marketDate: '20260613',
      serverToday: '2026-06-14',
      status: 'success',
    })
  })

  it('preserves coldStartDay through normalization (durable once-per-day cold-start guard, PR #489)', () => {
    // If this field were dropped on normalize, the cold-start guard would reset every reload and
    // a down upstream could re-storm the quote API. It must survive a storage round-trip.
    expect(normalizeMarketPriceSync({ status: 'failed', coldStartDay: '2026/6/14' })).toMatchObject(
      { status: 'failed', coldStartDay: '2026-06-14' }
    )
    // A sync object that carries ONLY a coldStartDay must still normalize to a real object,
    // not null — otherwise the guard value is silently discarded.
    expect(normalizeMarketPriceSync({ coldStartDay: '2026-06-14' })).not.toBeNull()
    expect(
      normalizeMarketPriceSync({ coldStartDay: 'not-a-date' })?.coldStartDay ?? null
    ).toBeNull()
  })

  it('identifies TWSE trading days with UTC weekday parsing and holiday exclusions', () => {
    expect(isTradingDay('2026-06-12')).toBe(true)
    expect(isTradingDay('2026-06-13')).toBe(false)
    expect(isTradingDay('2026-06-19')).toBe(false)
    expect(isTradingDay('not-a-date')).toBe(false)
  })

  it('counts a trading-day observation window as (start exclusive, end inclusive)', () => {
    expect(countTradingDaysBetween('2026-07-17', '2026-07-20')).toBe(1) // Fri → Mon
    expect(countTradingDaysBetween('2026-07-17', '2026-07-21')).toBe(2)
    expect(countTradingDaysBetween('2026-07-17', '2026-07-22')).toBe(3) // Fri +3 = Wed
    expect(countTradingDaysBetween('2026-07-17', '2026-07-19')).toBe(0) // weekend only
    expect(countTradingDaysBetween('not-a-date', '2026-07-22')).toBeNull()
  })

  it('excludes a TWSE holiday from the observation window', () => {
    expect(countTradingDaysBetween('2026-06-18', '2026-06-19')).toBe(0)
    expect(countTradingDaysBetween('2026-06-18', '2026-06-22')).toBe(1)
  })

  it('SCAN-R4: resolveLastTradingDayKey walks back over weekends/holidays to the last trading day', () => {
    // A trading day resolves to itself.
    expect(resolveLastTradingDayKey('2026-03-27')).toBe('2026-03-27') // Friday
    // Weekend walks back to Friday (Sun 3/29 → Fri 3/27, Sat 3/28 → Fri 3/27).
    expect(resolveLastTradingDayKey('2026-03-29')).toBe('2026-03-27') // Sunday
    expect(resolveLastTradingDayKey('2026-03-28')).toBe('2026-03-27') // Saturday
    // Slash input is accepted and normalized to ISO.
    expect(resolveLastTradingDayKey('2026/03/29')).toBe('2026-03-27')
    // Unparseable input returns ''.
    expect(resolveLastTradingDayKey('not-a-date')).toBe('')
    expect(resolveLastTradingDayKey(null)).toBe('')
  })

  it('computes fallback only when an older as-of is behind a trading server day', () => {
    expect(isMarketDateFallback('20260615', '2026-06-15')).toBe(false)
    expect(isMarketDateFallback('2026-06-12', '2026-06-15')).toBe(true)
    expect(isMarketDateFallback('2026-06-12', '2026-06-13')).toBe(false)
    expect(isMarketDateFallback('2026-06-18', '2026-06-19')).toBe(false)
    expect(isMarketDateFallback('2026-06-12', null)).toBe(false)
    expect(isMarketDateFallback(null, '2026-06-14')).toBe(false)
    // Directional (audit PR #487 nit): a cache AHEAD of server-today is NOT a「停在前一交易日」
    // rollback — only an OLDER displayed date is. So ahead → false, never a backwards marker.
    expect(isMarketDateFallback('2026-06-16', '2026-06-15')).toBe(false)
  })

  it('computeTradingDayLag: 0 when not a fallback (same/newer/missing/non-trading server)', () => {
    expect(computeTradingDayLag('2026-06-15', '2026-06-15')).toBe(0) // same day
    expect(computeTradingDayLag('2026-06-16', '2026-06-15')).toBe(0) // ahead of server
    expect(computeTradingDayLag('2026-06-12', null)).toBe(0)
    expect(computeTradingDayLag(null, '2026-06-15')).toBe(0)
    expect(computeTradingDayLag('2026-06-12', '2026-06-13')).toBe(0) // server is Saturday
  })

  it('computeTradingDayLag: 1 for a genuine 前一交易日 rollback, even across a weekend', () => {
    expect(computeTradingDayLag('2026-06-12', '2026-06-15')).toBe(1) // Fri close vs Mon server
  })

  it('computeTradingDayLag: >=2 when genuinely stale (no longer "just yesterday")', () => {
    expect(computeTradingDayLag('2026-06-11', '2026-06-15')).toBe(2) // Thu close vs Mon server
  })

  it.each([
    {
      label: 'Sunday after a normal week',
      resolved: '2026-06-11',
      server: '2026-06-14',
      expectedLag: 0,
      expectedFallback: false,
    },
    {
      label: 'Sunday after the Dragon Boat holiday gap',
      resolved: '2026-06-12',
      server: '2026-06-21',
      expectedLag: 0,
      expectedFallback: false,
    },
    {
      label: 'genuine rollback on a trading server day',
      resolved: '2026-06-11',
      server: '2026-06-15',
      expectedLag: 2,
      expectedFallback: true,
    },
  ])(
    'computeTradingDayLag R2 tooth: $label has the exact lag and fallback boundary',
    ({ resolved, server, expectedLag, expectedFallback }) => {
      const lag = computeTradingDayLag(resolved, server)
      expect(lag).toBe(expectedLag)
      expect(isMarketDateFallback(resolved, server)).toBe(expectedFallback)
      expect(lag >= 1).toBe(expectedFallback)
    }
  )

  it('computeTradingDayLag agrees with isMarketDateFallback: lag>=1 iff fallback (locks the 鐵律)', () => {
    const pairs = [
      ['20260615', '2026-06-15'],
      ['2026-06-12', '2026-06-15'],
      ['2026-06-12', '2026-06-13'],
      ['2026-06-11', '2026-06-14'],
      ['2026-06-12', '2026-06-21'],
      ['2026-06-11', '2026-06-15'],
      ['2026-06-18', '2026-06-19'],
      ['2026-06-12', null],
      [null, '2026-06-14'],
      ['2026-06-16', '2026-06-15'],
    ]
    for (const [resolved, server] of pairs) {
      expect(computeTradingDayLag(resolved, server) >= 1).toBe(
        isMarketDateFallback(resolved, server)
      )
    }
  })
})

describe('lib/market buildPostCloseSyncMeta (shared post-close writer brain, PR #489)', () => {
  it('keeps quote sync successful while persisting an independent official read-error envelope', () => {
    const { isFailure, cache, sync } = buildPostCloseSyncMeta({
      quotes: { 2330: { price: 1000 } },
      failedCodes: [],
      observedMarketDate: '2026-06-19',
      cachedPrice: null,
      cachedSync: null,
      syncedAt: '2026-06-19T07:00:00.000Z',
      trackedCodes: ['2330'],
      officialCloseResult: {
        status: 'read-error',
        asOf: null,
        errorCode: 'SNAPSHOT_READ_ERROR',
        retryable: true,
      },
    })
    expect(isFailure).toBe(false)
    expect(cache.prices['2330'].price).toBe(1000)
    expect(sync.status).toBe('success')
    expect(sync.officialClose).toEqual({
      status: 'read-error',
      checkedAt: '2026-06-19T07:00:00.000Z',
      asOf: null,
      errorCode: 'SNAPSHOT_READ_ERROR',
      retryable: true,
    })
  })

  it('total failure with no prior data persists marketDate=null — never a fabricated as-of', () => {
    const { isFailure, sync, cache } = buildPostCloseSyncMeta({
      quotes: {},
      failedCodes: ['2330'],
      observedMarketDate: null,
      observedServerToday: '2026-06-15',
      cachedPrice: null,
      cachedSync: null,
      syncedAt: '2026-06-15T07:00:00.000Z',
      trackedCodes: ['2330'],
      coldStartDay: '2026-06-15',
    })
    expect(isFailure).toBe(true)
    expect(sync).toMatchObject({
      marketDate: null, // the whole point: no quote accepted → no date invented
      serverToday: '2026-06-15',
      status: 'failed',
      coldStartDay: '2026-06-15',
    })
    // The cache is left untouched (empty) so nothing is zeroed.
    expect(cache.prices).toEqual({})
  })

  it('total failure keeps the LAST KNOWN date from cache/sync (rollback stays honest)', () => {
    const cachedPrice = {
      marketDate: '2026-06-12',
      prices: { 2330: { price: 100 } },
    }
    const { cache, sync } = buildPostCloseSyncMeta({
      quotes: {},
      failedCodes: ['2330'],
      observedMarketDate: null,
      observedServerToday: null,
      cachedPrice,
      cachedSync: { marketDate: '2026-06-11', serverToday: '2026-06-13' },
      syncedAt: '2026-06-15T07:00:00.000Z',
      trackedCodes: ['2330'],
      coldStartDay: null,
      officialCloseResult: {
        status: 'transport-error',
        errorCode: 'OFFICIAL_CLOSE_TRANSPORT_ERROR',
        retryable: true,
      },
    })
    // Prefers the cache's last close (2026-06-12) over the older sync date, never today.
    expect(sync.marketDate).toBe('2026-06-12')
    // Preserves a known serverToday when the failed response carried none (PR #487 P2).
    expect(sync.serverToday).toBe('2026-06-13')
    expect(sync.status).toBe('failed')
    expect(cache).toBe(cachedPrice)
    expect(cache.prices['2330'].price).toBe(100)
    expect(sync.officialClose.status).toBe('transport-error')
  })

  it('success stamps the OBSERVED accepted-quote date and merges prices', () => {
    const { isFailure, cache, sync } = buildPostCloseSyncMeta({
      quotes: { 2454: { price: 1180 } },
      failedCodes: [],
      observedMarketDate: '2026-06-12',
      observedServerToday: '2026-06-15',
      cachedPrice: { marketDate: '2026-06-11', prices: { 2330: { price: 1000 } } },
      cachedSync: null,
      syncedAt: '2026-06-15T07:00:00.000Z',
      trackedCodes: ['2330', '2454'],
      coldStartDay: '2026-06-15',
    })
    expect(isFailure).toBe(false)
    expect(cache.marketDate).toBe('2026-06-12')
    expect(cache.status).toBe('fresh')
    expect(cache.prices).toEqual({ 2330: { price: 1000 }, 2454: { price: 1180 } })
    expect(sync).toMatchObject({
      marketDate: '2026-06-12',
      status: 'success',
      coldStartDay: '2026-06-15',
    })
  })

  it('partial success (some codes failed) is marked partial on both cache and sync', () => {
    const { cache, sync } = buildPostCloseSyncMeta({
      quotes: { 2330: { price: 1000 } },
      failedCodes: ['2454'],
      observedMarketDate: '2026-06-12',
      cachedPrice: null,
      cachedSync: null,
      syncedAt: '2026-06-15T07:00:00.000Z',
      trackedCodes: ['2330', '2454'],
    })
    expect(cache.status).toBe('partial')
    expect(sync.status).toBe('partial')
    expect(sync.failedCodes).toEqual(['2454'])
  })

  it('success with no observed date falls back to the last known date, never undefined', () => {
    const { cache } = buildPostCloseSyncMeta({
      quotes: { 2330: { price: 1000 } },
      observedMarketDate: null,
      cachedSync: { marketDate: '2026-06-10' },
      syncedAt: '2026-06-15T07:00:00.000Z',
      trackedCodes: ['2330'],
    })
    expect(cache.marketDate).toBe('2026-06-10')
  })

  it('a later official success explicitly clears the previous degraded marker', () => {
    const { sync } = buildPostCloseSyncMeta({
      quotes: { 2330: { price: 1010 } },
      observedMarketDate: '2026-06-19',
      cachedSync: {
        marketDate: '2026-06-18',
        officialClose: {
          status: 'read-error',
          checkedAt: '2026-06-18T07:00:00.000Z',
          errorCode: 'SNAPSHOT_READ_ERROR',
          retryable: true,
        },
      },
      syncedAt: '2026-06-19T07:00:00.000Z',
      trackedCodes: ['2330'],
      officialCloseResult: {
        status: 'resolved',
        asOf: '2026-06-19',
        errorCode: null,
        retryable: false,
      },
    })
    expect(sync.officialClose).toEqual({
      status: 'resolved',
      checkedAt: '2026-06-19T07:00:00.000Z',
      asOf: '2026-06-19',
      errorCode: null,
      retryable: false,
    })
  })

  it('normalizer round-trips the officialClose availability allowlist without silent loss', () => {
    const once = normalizeMarketPriceSync({
      marketDate: '2026-06-19',
      syncedAt: '2026-06-19T07:00:00.000Z',
      status: 'success',
      officialClose: {
        status: 'invalid-snapshot',
        checkedAt: '2026-06-19T07:00:00.000Z',
        asOf: null,
        errorCode: 'INVALID_CLOSE_PRICE_SNAPSHOT',
        retryable: false,
        rawCause: '/private/storage/path',
      },
    })
    const twice = normalizeMarketPriceSync(JSON.parse(JSON.stringify(once)))
    expect(twice).toEqual(once)
    expect(twice.officialClose).toEqual({
      status: 'invalid-snapshot',
      checkedAt: '2026-06-19T07:00:00.000Z',
      asOf: null,
      errorCode: 'INVALID_CLOSE_PRICE_SNAPSHOT',
      retryable: false,
    })
    expect(twice.officialClose).not.toHaveProperty('rawCause')
  })

  it('general merge (preserveExisting=false) leaves an unconfirmed cached quote date, marker, and source untouched', () => {
    const cachedPrice = {
      marketDate: '2026-12-28',
      prices: {
        9902: { price: 150, change: 3, unconfirmed: true },
      },
    }
    const { cache } = buildPostCloseSyncMeta({
      quotes: {
        9901: {
          price: 104,
          change: 2,
          asOf: '2026-12-29',
          fetchedAt: '2026-12-29T13:40:00+08:00',
          source: 'twse',
        },
      },
      failedCodes: ['9902'],
      observedMarketDate: '2026-12-29',
      cachedPrice,
      cachedSync: { marketDate: '2026-12-28' },
      syncedAt: '2026-12-29T05:40:00.000Z',
      trackedCodes: ['9901', '9902'],
    })

    expect(cache.marketDate).toBe('2026-12-29')
    expect(cache.prices['9901']).toMatchObject({ asOf: '2026-12-29', source: 'twse' })
    expect(cache.prices['9902'].asOf).toBeUndefined()
    expect(cache.prices['9902'].unconfirmed).toBe(true)
    expect(cache.prices['9902'].source).toBeUndefined()

    const normalized = normalizeMarketPriceCache(cache)
    expect(normalized?.prices['9902']?.asOf).toBeUndefined()
    expect(normalized?.prices['9902']?.unconfirmed).toBe(true)
    expect(normalized?.prices['9902']?.source).toBeUndefined()
  })
})

describe('B-2 extractBestPrice never promotes intraday high (h) or open (o) to current price', () => {
  it('falls back from z directly to y when z is missing, ignoring h and o', () => {
    expect(
      extractBestPrice({ c: '2330', d: '20261228', z: '-', h: '1050', o: '1005', y: '1000' })
    ).toBe(1000)
    expect(
      extractBestPrice({ c: '2330', d: '20261228', z: '-', h: '1050', o: '1005', y: '-' })
    ).toBeNull()
    expect(
      extractBestPrice({ c: '2330', d: '20261228', z: '1012', h: '1050', o: '1005', y: '1000' })
    ).toBe(1012)
  })
})
