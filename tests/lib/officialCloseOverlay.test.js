import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  buildOfficialCloseQuotes,
  fetchOfficialClosePrices,
  normalizeTradingDateKey,
  overlayOfficialClose,
} from '../../src/lib/officialCloseOverlay.js'
import { buildPostCloseSyncMeta } from '../../src/lib/market.js'

const DAY = '2026-06-18'

describe('overlayOfficialClose — 永豐 same-trading-day close refinement', () => {
  it('overrides and recomputes delta per-code on a same-day match with previousClose', () => {
    const quotes = {
      1503: { price: 240, yesterday: 235, change: 5, changePct: 2.13 },
      2330: { price: 1000, yesterday: 990, change: 10, changePct: 1.01 },
    }
    const r = overlayOfficialClose({
      quotes,
      official: {
        prices: {
          1503: { close: 241.5, previousClose: 230 },
          2330: { close: 1010, previousClose: 1000 },
        },
        asOf: DAY,
      },
      requestedCodes: new Set(['1503', '2330']),
      observedMarketDate: DAY,
    })
    expect(r.overrides).toBe(2)
    expect(r.skippedStale).toBe(false)
    expect(quotes['1503']).toMatchObject({
      price: 241.5,
      yesterday: 230,
      change: 11.5,
      officialClose: true,
    })
    expect(quotes['1503'].changePct).toBeCloseTo(((241.5 - 230) / 230) * 100, 6)
    expect(quotes['2330']).toMatchObject({
      price: 1010,
      yesterday: 1000,
      change: 10,
      officialClose: true,
    })
  })

  it('SKIPS a stale (older) official fallback — never overwrites a fresher TWSE today close', () => {
    // Finding 1: TWSE has today (06-18); 永豐 walk-back returned yesterday (06-17).
    const quotes = { 2330: { price: 1010, yesterday: 1000, change: 10, changePct: 1 } }
    const r = overlayOfficialClose({
      quotes,
      official: { prices: { 2330: { close: 990 } }, asOf: '2026-06-17' },
      requestedCodes: new Set(['2330']),
      observedMarketDate: DAY,
    })
    expect(r.overrides).toBe(0)
    expect(r.skippedStale).toBe(true)
    expect(quotes['2330']).toEqual({ price: 1010, yesterday: 1000, change: 10, changePct: 1 })
  })

  it('SKIPS a newer official date — would desync the preserved yesterday/change', () => {
    const quotes = { 2330: { price: 1000, yesterday: 990, change: 10 } }
    const r = overlayOfficialClose({
      quotes,
      official: { prices: { 2330: { close: 1010 } }, asOf: '2026-06-19' },
      requestedCodes: new Set(['2330']),
      observedMarketDate: DAY,
    })
    expect(r.overrides).toBe(0)
    expect(r.skippedStale).toBe(true)
    expect(quotes['2330'].price).toBe(1000)
  })

  it('SKIPS when there is no observed TWSE market date (cannot confirm same trading day)', () => {
    const quotes = { 2330: { price: 1000 } }
    const r = overlayOfficialClose({
      quotes,
      official: { prices: { 2330: { close: 1010 } }, asOf: DAY },
      requestedCodes: new Set(['2330']),
      observedMarketDate: null,
    })
    expect(r.overrides).toBe(0)
    expect(quotes['2330'].price).toBe(1000)
  })

  it('NEVER rescues a code with no existing quote (no dishonest 0-delta success)', () => {
    // Finding 4: 2330 has no TWSE quote; official must NOT create a price-only entry.
    const quotes = { 1503: { price: 240, yesterday: 235 } }
    const r = overlayOfficialClose({
      quotes,
      official: { prices: { 2330: { close: 1010 } }, asOf: DAY },
      requestedCodes: new Set(['1503', '2330']),
      observedMarketDate: DAY,
    })
    expect(r.overrides).toBe(0)
    expect(quotes).not.toHaveProperty('2330')
  })

  it('MERGES, never replaces — empty/null official leaves existing prices untouched (no zeroing)', () => {
    const quotes = { 1503: { price: 240, yesterday: 235 } }
    expect(
      overlayOfficialClose({ quotes, official: { prices: {}, asOf: DAY }, observedMarketDate: DAY })
        .overrides
    ).toBe(0)
    expect(quotes['1503']).toEqual({ price: 240, yesterday: 235 })
    expect(
      overlayOfficialClose({ quotes, official: null, observedMarketDate: DAY }).overrides
    ).toBe(0)
    expect(quotes['1503']).toEqual({ price: 240, yesterday: 235 })
  })

  it('skips non-positive / non-finite closes even on a same-day match', () => {
    const quotes = { 1503: { price: 240, yesterday: 235 } }
    const r = overlayOfficialClose({
      quotes,
      official: { prices: { 1503: { close: 0 } }, asOf: DAY },
      requestedCodes: new Set(['1503']),
      observedMarketDate: DAY,
    })
    expect(r.overrides).toBe(0)
    expect(quotes['1503']).toEqual({ price: 240, yesterday: 235 })
  })

  it('skips same-day official close without previousClose instead of mixing price and delta bases', () => {
    const quotes = { 1503: { price: 240, yesterday: 235, change: 5, changePct: 2.13 } }
    const r = overlayOfficialClose({
      quotes,
      official: { prices: { 1503: { close: 241.5 } }, asOf: DAY },
      requestedCodes: new Set(['1503']),
      observedMarketDate: DAY,
    })
    expect(r.overrides).toBe(0)
    expect(quotes['1503']).toEqual({ price: 240, yesterday: 235, change: 5, changePct: 2.13 })
  })

  it('only touches requested codes (no cache bloat from un-held 永豐 codes)', () => {
    const quotes = { 1503: { price: 240 }, 6488: { price: 500 } }
    overlayOfficialClose({
      quotes,
      official: {
        prices: {
          1503: { close: 241.5, previousClose: 235 },
          6488: { close: 999, previousClose: 990 },
        },
        asOf: DAY,
      },
      requestedCodes: new Set(['1503']),
      observedMarketDate: DAY,
    })
    expect(quotes['1503'].price).toBe(241.5)
    expect(quotes['6488'].price).toBe(500) // not requested → untouched
  })

  it('matches an ISO-timestamp asOf against a YYYY-MM-DD observed date', () => {
    const quotes = { 1503: { price: 240, yesterday: 235 } }
    const r = overlayOfficialClose({
      quotes,
      official: {
        prices: { 1503: { close: 241.5, previousClose: 235 } },
        asOf: '2026-06-18T13:30:00+08:00',
      },
      requestedCodes: new Set(['1503']),
      observedMarketDate: DAY,
    })
    expect(r.overrides).toBe(1)
    expect(quotes['1503'].price).toBe(241.5)
  })

  it('FIRES on the real production format: compact TWSE date (20260618) vs dashed official asOf', () => {
    // hostile-QA R2: TWSE observed marketDate is raw compact `item.d` = '20260618';
    // the close-price endpoint as-of is dashed '2026-06-18'. The guard MUST match.
    const quotes = { 1503: { price: 240, yesterday: 235, change: 5 } }
    const r = overlayOfficialClose({
      quotes,
      official: { prices: { 1503: { close: 241.5, previousClose: 230 } }, asOf: '2026-06-18' },
      requestedCodes: new Set(['1503']),
      observedMarketDate: '20260618',
    })
    expect(r.overrides).toBe(1)
    expect(r.skippedStale).toBe(false)
    expect(quotes['1503']).toMatchObject({
      price: 241.5,
      yesterday: 230,
      change: 11.5,
      officialClose: true,
    })
  })

  it('still skips a stale older official when the observed date is compact', () => {
    const quotes = { 2330: { price: 1010, yesterday: 1000 } }
    const r = overlayOfficialClose({
      quotes,
      official: { prices: { 2330: { close: 990 } }, asOf: '2026-06-17' },
      requestedCodes: new Set(['2330']),
      observedMarketDate: '20260618',
    })
    expect(r.overrides).toBe(0)
    expect(r.skippedStale).toBe(true)
    expect(quotes['2330'].price).toBe(1010)
  })
})

describe('buildOfficialCloseQuotes — 永豐-primary two-tier (overlay + rescue)', () => {
  it('TIER 1: overlays a code TWSE already quoted and recomputes delta from official previousClose', () => {
    const quotes = { 1503: { price: 240, yesterday: 235, change: 5, changePct: 2.13 } }
    const r = buildOfficialCloseQuotes({
      quotes,
      official: { prices: { 1503: { close: 241.5, previousClose: 230 } }, asOf: DAY },
      requestedCodes: new Set(['1503']),
      observedMarketDate: DAY,
    })
    expect(r.overrides).toBe(1)
    expect(r.rescued).toBe(0)
    expect(quotes['1503']).toMatchObject({
      price: 241.5,
      yesterday: 230,
      change: 11.5,
      officialClose: true,
    })
    expect(quotes['1503'].changePct).toBeCloseTo(((241.5 - 230) / 230) * 100, 6)
    expect(quotes['1503'].officialRescue).toBeUndefined()
  })

  it('TIER 1: skips an existing quote when official close lacks previousClose', () => {
    const quotes = { 1503: { price: 240, yesterday: 235, change: 5, changePct: 2.13 } }
    const r = buildOfficialCloseQuotes({
      quotes,
      official: { prices: { 1503: { close: 241.5 } }, asOf: DAY },
      requestedCodes: new Set(['1503']),
      observedMarketDate: DAY,
    })
    expect(r.overrides).toBe(0)
    expect(r.rescued).toBe(0)
    expect(quotes['1503']).toEqual({ price: 240, yesterday: 235, change: 5, changePct: 2.13 })
  })

  it('TIER 2 RESCUE: mints a full quote for a code TWSE missed, with an honest delta from previousClose', () => {
    const quotes = { 1503: { price: 240, yesterday: 235 } } // 2330 NOT quoted (TWSE dropped it)
    const r = buildOfficialCloseQuotes({
      quotes,
      official: {
        prices: {
          1503: { close: 241.5, previousClose: 235 },
          2330: { close: 1010, previousClose: 1000 },
        },
        asOf: DAY,
      },
      requestedCodes: new Set(['1503', '2330']),
      observedMarketDate: DAY,
    })
    expect(r.overrides).toBe(1) // 1503 overlaid
    expect(r.rescued).toBe(1) // 2330 rescued
    expect(quotes['2330']).toEqual({
      price: 1010,
      yesterday: 1000,
      change: 10,
      changePct: 1,
      officialClose: true,
      officialRescue: true,
    })
  })

  it('ROOT-B: reconciles failedCodes — a rescued code drops out, a genuinely-failed one stays', () => {
    const quotes = {} // TWSE quoted NOTHING
    const r = buildOfficialCloseQuotes({
      quotes,
      official: {
        // Shioaji can rescue 2330 (close+previousClose); 6488 has no previousClose → not rescuable.
        prices: {
          2330: { close: 1010, previousClose: 1000 },
          6488: { close: 500 },
        },
        asOf: DAY,
      },
      requestedCodes: new Set(['2330', '6488']),
      observedMarketDate: DAY,
      failedCodes: ['2330', '6488'],
    })
    expect(r.rescued).toBe(1)
    expect(r.rescuedCodes).toEqual(['2330'])
    // 2330 rescued → drops out; 6488 still has no quote → stays failed.
    expect(r.failedCodes).toEqual(['6488'])
  })

  it('ROOT-B: when ALL failed codes are rescued, failedCodes is empty (no false partial)', () => {
    const quotes = {}
    const r = buildOfficialCloseQuotes({
      quotes,
      official: { prices: { 2330: { close: 1010, previousClose: 1000 } }, asOf: DAY },
      requestedCodes: new Set(['2330']),
      observedMarketDate: DAY,
      failedCodes: ['2330'],
    })
    expect(r.failedCodes).toEqual([])
  })

  it('ROOT-B integration: a rescued code yields sync status "success", not the false "partial" that persisted to storage', () => {
    const quotes = {}
    const { failedCodes } = buildOfficialCloseQuotes({
      quotes,
      official: { prices: { 2330: { close: 1010, previousClose: 1000 } }, asOf: DAY },
      requestedCodes: new Set(['2330']),
      observedMarketDate: DAY,
      failedCodes: ['2330'],
    })
    const { sync } = buildPostCloseSyncMeta({
      quotes,
      failedCodes, // <- reconciled, as the hooks now pass it
      observedMarketDate: DAY,
      trackedCodes: ['2330'],
    })
    expect(sync.status).toBe('success')
    expect(sync.failedCodes).toEqual([])
  })

  it('ROOT-B: a non-rescued failure still reports partial (reconciliation does not hide real failures)', () => {
    const quotes = { 2330: { price: 1000, yesterday: 990 } } // 2330 quoted fine
    const { failedCodes } = buildOfficialCloseQuotes({
      quotes,
      official: { prices: { 6488: { close: 500 } }, asOf: DAY }, // no previousClose → not rescued
      requestedCodes: new Set(['2330', '6488']),
      observedMarketDate: DAY,
      failedCodes: ['6488'],
    })
    const { sync } = buildPostCloseSyncMeta({
      quotes,
      failedCodes,
      observedMarketDate: DAY,
      trackedCodes: ['2330', '6488'],
    })
    expect(sync.status).toBe('partial')
    expect(sync.failedCodes).toEqual(['6488'])
  })

  it('TIER 2 DOES NOT rescue without a positive previousClose (no fabricated 0-delta)', () => {
    const quotes = { 1503: { price: 240 } }
    const r = buildOfficialCloseQuotes({
      quotes,
      official: {
        prices: {
          2330: { close: 1010 }, // no previousClose
          2317: { close: 50, previousClose: 0 }, // non-positive previousClose
        },
        asOf: DAY,
      },
      requestedCodes: new Set(['1503', '2330', '2317']),
      observedMarketDate: DAY,
    })
    expect(r.rescued).toBe(0)
    expect(quotes).not.toHaveProperty('2330')
    expect(quotes).not.toHaveProperty('2317')
  })

  it('same-day guard: a stale (older) official neither overlays nor rescues', () => {
    const quotes = { 1503: { price: 240, yesterday: 235 } }
    const r = buildOfficialCloseQuotes({
      quotes,
      official: {
        prices: { 1503: { close: 999 }, 2330: { close: 1010, previousClose: 1000 } },
        asOf: '2026-06-17',
      },
      requestedCodes: new Set(['1503', '2330']),
      observedMarketDate: DAY,
    })
    expect(r.overrides).toBe(0)
    expect(r.rescued).toBe(0)
    expect(r.skippedStale).toBe(true)
    expect(quotes['1503']).toEqual({ price: 240, yesterday: 235 })
    expect(quotes).not.toHaveProperty('2330')
  })

  it('only rescues requested codes (no cache bloat from un-held 永豐 codes)', () => {
    const quotes = {}
    const r = buildOfficialCloseQuotes({
      quotes,
      official: {
        prices: {
          2330: { close: 1010, previousClose: 1000 },
          6488: { close: 500, previousClose: 490 },
        },
        asOf: DAY,
      },
      requestedCodes: new Set(['2330']),
      observedMarketDate: DAY,
    })
    expect(r.rescued).toBe(1)
    expect(quotes['2330']).toBeTruthy()
    expect(quotes).not.toHaveProperty('6488')
  })

  it('compact TWSE date (20260618) vs dashed official asOf still matches (rescue fires)', () => {
    const quotes = {}
    const r = buildOfficialCloseQuotes({
      quotes,
      official: { prices: { 6274: { close: 1835, previousClose: 1670 } }, asOf: '2026-06-18' },
      requestedCodes: new Set(['6274']),
      observedMarketDate: '20260618',
    })
    expect(r.rescued).toBe(1)
    expect(quotes['6274']).toMatchObject({
      price: 1835,
      yesterday: 1670,
      change: 165,
      officialRescue: true,
    })
  })

  it('guard: a NEWER official date neither overlays nor rescues (would desync the delta)', () => {
    const quotes = { 1503: { price: 240, yesterday: 235 } }
    const r = buildOfficialCloseQuotes({
      quotes,
      official: {
        prices: { 1503: { close: 999 }, 2330: { close: 1010, previousClose: 1000 } },
        asOf: '2026-06-19',
      },
      requestedCodes: new Set(['1503', '2330']),
      observedMarketDate: DAY,
    })
    expect(r.overrides).toBe(0)
    expect(r.rescued).toBe(0)
    expect(r.skippedStale).toBe(true)
    expect(quotes['1503']).toEqual({ price: 240, yesterday: 235 })
    expect(quotes).not.toHaveProperty('2330')
  })

  it('guard: no observed market date → nothing applied (cannot confirm same trading day)', () => {
    const quotes = { 1503: { price: 240 } }
    const r = buildOfficialCloseQuotes({
      quotes,
      official: {
        prices: { 1503: { close: 999 }, 2330: { close: 1010, previousClose: 1000 } },
        asOf: DAY,
      },
      requestedCodes: new Set(['1503', '2330']),
      observedMarketDate: null,
    })
    expect(r.overrides).toBe(0)
    expect(r.rescued).toBe(0)
    expect(quotes['1503']).toEqual({ price: 240 })
    expect(quotes).not.toHaveProperty('2330')
  })

  it('null / empty official is a no-op (never zeroes or rescues)', () => {
    const quotes = { 1503: { price: 240, yesterday: 235 } }
    expect(
      buildOfficialCloseQuotes({ quotes, official: null, observedMarketDate: DAY }).rescued
    ).toBe(0)
    expect(
      buildOfficialCloseQuotes({
        quotes,
        official: { prices: {}, asOf: DAY },
        observedMarketDate: DAY,
      }).overrides
    ).toBe(0)
    expect(quotes['1503']).toEqual({ price: 240, yesterday: 235 })
  })

  it('skips a non-positive close on a same-day match (overlay AND rescue)', () => {
    const quotes = { 1503: { price: 240, yesterday: 235 } }
    const r = buildOfficialCloseQuotes({
      quotes,
      official: {
        prices: { 1503: { close: 0 }, 2330: { close: -5, previousClose: 1000 } },
        asOf: DAY,
      },
      requestedCodes: new Set(['1503', '2330']),
      observedMarketDate: DAY,
    })
    expect(r.overrides).toBe(0)
    expect(r.rescued).toBe(0)
    expect(quotes['1503']).toEqual({ price: 240, yesterday: 235 })
    expect(quotes).not.toHaveProperty('2330')
  })

  it("HEADLINE PROMISE: a rescued code drops out of the writer's failedCodes (the !quotes[code] filter)", () => {
    // Mirrors useMarketData: TWSE quoted A, FAILED on B;
    // Shioaji rescues B on the same trading day. The writers return
    // failedCodes.filter(code => !quotes[code]) — B must no longer be "failed".
    const quotes = { A: { price: 100, yesterday: 99, change: 1 } } // TWSE quoted A only
    const failedCodes = new Set(['B']) // TWSE dropped B
    buildOfficialCloseQuotes({
      quotes,
      official: { prices: { B: { close: 50, previousClose: 48 } }, asOf: DAY },
      requestedCodes: new Set(['A', 'B']),
      observedMarketDate: DAY,
    })
    expect(quotes['B']).toMatchObject({ price: 50, yesterday: 48, officialRescue: true })
    const remainingFailed = [...failedCodes].filter((code) => !quotes[code])
    expect(remainingFailed).toEqual([]) // B rescued → no longer failed
  })
})

describe('normalizeTradingDateKey', () => {
  it('normalizes compact / dashed / ISO inputs to a canonical key, empty for junk', () => {
    expect(normalizeTradingDateKey('2026-06-18')).toBe('2026-06-18')
    expect(normalizeTradingDateKey('20260618')).toBe('2026-06-18') // compact TWSE item.d
    expect(normalizeTradingDateKey('2026-06-18T13:30:00+08:00')).toBe('2026-06-18')
    expect(normalizeTradingDateKey('')).toBe('')
    expect(normalizeTradingDateKey(null)).toBe('')
    expect(normalizeTradingDateKey('not-a-date')).toBe('')
    expect(normalizeTradingDateKey('20261301')).toBe('') // invalid month → rejected
  })
})

describe('fetchOfficialClosePrices — typed non-throwing read', () => {
  const realFetch = global.fetch
  afterEach(() => {
    global.fetch = realFetch
    vi.restoreAllMocks()
  })

  it('returns the parsed payload on a 200 with a prices map', async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        status: 'resolved',
        prices: { 1503: { close: 241.5 } },
        asOf: DAY,
        isFallback: false,
        serverToday: DAY,
      }),
    }))
    const data = await fetchOfficialClosePrices(5000)
    expect(data.status).toBe('resolved')
    expect(data.prices['1503'].close).toBe(241.5)
    expect(data.asOf).toBe(DAY)
    expect(data.errorCode).toBeNull()
  })

  it('preserves a typed 200 window-exhausted result without inventing no-history', async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        status: 'window-exhausted',
        prices: {},
        asOf: null,
        emptyReason: 'must-not-pass-through',
      }),
    }))
    await expect(fetchOfficialClosePrices(5000)).resolves.toEqual({
      status: 'window-exhausted',
      prices: {},
      asOf: null,
      isFallback: false,
      errorCode: 'CLOSE_PRICE_WINDOW_EXHAUSTED',
      retryable: true,
    })
  })

  it('best-effort parses allowlisted typed bodies on 503 read-error', async () => {
    global.fetch = vi.fn(async () => ({
      ok: false,
      json: async () => ({
        status: 'read-error',
        errorCode: 'ATTACKER_CONTROLLED_CODE',
        retryable: false,
        debug: 'raw storage path',
      }),
    }))
    await expect(fetchOfficialClosePrices(5000)).resolves.toEqual({
      status: 'read-error',
      prices: {},
      asOf: null,
      isFallback: false,
      errorCode: 'SNAPSHOT_READ_ERROR',
      retryable: true,
    })
  })

  it('best-effort parses allowlisted typed bodies on 500 invalid-snapshot', async () => {
    global.fetch = vi.fn(async () => ({
      ok: false,
      json: async () => ({ status: 'invalid-snapshot', errorCode: 'ANYTHING', retryable: true }),
    }))
    await expect(fetchOfficialClosePrices(5000)).resolves.toMatchObject({
      status: 'invalid-snapshot',
      errorCode: 'INVALID_CLOSE_PRICE_SNAPSHOT',
      retryable: false,
      prices: {},
    })
  })

  it('maps network and abort failures to transport-error (existing quotes stand)', async () => {
    global.fetch = vi.fn(async () => {
      throw new Error('network down')
    })
    await expect(fetchOfficialClosePrices(5000)).resolves.toMatchObject({
      status: 'transport-error',
      errorCode: 'OFFICIAL_CLOSE_TRANSPORT_ERROR',
      retryable: true,
      prices: {},
    })

    global.fetch = vi.fn(async () => {
      throw new DOMException('aborted', 'AbortError')
    })
    await expect(fetchOfficialClosePrices(5000)).resolves.toMatchObject({
      status: 'transport-error',
      errorCode: 'OFFICIAL_CLOSE_TRANSPORT_ERROR',
    })
  })

  it('maps bad JSON and structurally invalid success payloads to invalid-response', async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => {
        throw new SyntaxError('bad json')
      },
    }))
    await expect(fetchOfficialClosePrices(5000)).resolves.toMatchObject({
      status: 'invalid-response',
      errorCode: 'OFFICIAL_CLOSE_INVALID_RESPONSE',
      retryable: true,
    })

    global.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ status: 'resolved', asOf: DAY }),
    }))
    await expect(fetchOfficialClosePrices(5000)).resolves.toMatchObject({
      status: 'invalid-response',
      prices: {},
    })
  })

  it('end-to-end: a fetched endpoint payload overlays onto compact-date TWSE quotes (what both writers do)', async () => {
    // Mirrors the real fetchPostCloseQuotes / fetchRouteMarketQuotes flow: fetch
    // /api/close-price, then overlay onto the quote map whose observed market date
    // is the raw compact TWSE `item.d` ('20260618'). Uses the REAL date normalizer.
    global.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        status: 'resolved',
        prices: {
          1503: { close: 241.5, previousClose: 230 },
          2330: { close: 1010, previousClose: 1000 },
        },
        asOf: '2026-06-18',
      }),
    }))
    const official = await fetchOfficialClosePrices(8000)
    const quotes = {
      1503: { price: 240, yesterday: 235, change: 5, changePct: 2.13 },
      2330: { price: 1000, yesterday: 990, change: 10, changePct: 1.01 },
    }
    const r = overlayOfficialClose({
      quotes,
      official,
      requestedCodes: new Set(['1503', '2330']),
      observedMarketDate: '20260618',
    })
    expect(r.overrides).toBe(2)
    expect(quotes['1503']).toMatchObject({
      price: 241.5,
      yesterday: 230,
      change: 11.5,
      officialClose: true,
    })
    expect(quotes['2330']).toMatchObject({
      price: 1010,
      yesterday: 1000,
      change: 10,
      officialClose: true,
    })
  })
})
