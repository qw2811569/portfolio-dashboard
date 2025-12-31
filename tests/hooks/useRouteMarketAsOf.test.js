// @ts-check
import { describe, expect, it } from 'vitest'
import { resolveRouteMarketAsOf } from '../../src/hooks/useRouteMarketAsOf.js'

// Route-level lock for the #555 freshness regression fix: asOfIsFallback must reflect a GENUINE
// walk-back (older close while server-today is a trading day), and must NOT fire on a normal
// weekend/holiday where the last full close is the correct as-of (deep-scan R2).
describe('resolveRouteMarketAsOf — trading-day-aware asOfIsFallback', () => {
  const state = (marketDate, serverToday) => ({
    marketPriceCache: { marketDate },
    marketPriceSync: { serverToday },
  })

  it('weekday walk-back: older close + trading-day server → asOfIsFallback true, marker shown', () => {
    // 2026-06-15 is a Monday (trading day); the close is still 2026-06-12 (prev Fri) → genuine 停在前一交易日.
    const out = resolveRouteMarketAsOf(state('2026-06-12', '2026-06-15'))
    expect(out.resolvedTradingDay).toBe('2026-06-12')
    expect(out.asOfIsFallback).toBe(true)
  })

  it('normal weekend: older close + Saturday server → asOfIsFallback false (Fri IS the latest close)', () => {
    // 2026-06-13 is a Saturday — last full close (Fri 06-12) is the correct as-of, not degraded.
    const out = resolveRouteMarketAsOf(state('2026-06-12', '2026-06-13'))
    expect(out.resolvedTradingDay).toBe('2026-06-12')
    expect(out.asOfIsFallback).toBe(false)
  })

  it('same-day close on a trading day → not fallback', () => {
    const out = resolveRouteMarketAsOf(state('2026-06-15', '2026-06-15'))
    expect(out.asOfIsFallback).toBe(false)
  })

  it('no resolvable trading day or typed outcome → null + not fallback without inventing status', () => {
    const out = resolveRouteMarketAsOf({ marketPriceCache: null, marketPriceSync: null }, null)
    expect(out.resolvedTradingDay).toBeNull()
    expect(out.asOfIsFallback).toBe(false)
    expect(out.asOfUpdateAvailability).toBe('available')
  })

  it('LKG + read-error preserves the cache date and projects soft unavailable', () => {
    const out = resolveRouteMarketAsOf({
      marketPriceCache: { marketDate: '2026-06-18', syncedAt: '2026-06-18T07:00:00.000Z' },
      marketPriceSync: {
        marketDate: '2026-06-18',
        officialClose: {
          status: 'read-error',
          checkedAt: '2026-06-19T07:00:00.000Z',
          errorCode: 'SNAPSHOT_READ_ERROR',
          retryable: true,
        },
      },
    })
    expect(out.resolvedTradingDay).toBe('2026-06-18')
    expect(out.asOfUpdateAvailability).toBe('temporarily-unavailable')
  })

  it('LKG + window-exhausted also preserves LKG and never projects a no-history empty state', () => {
    const out = resolveRouteMarketAsOf({
      marketPriceCache: { marketDate: '2026-06-18' },
      marketPriceSync: {
        officialClose: {
          status: 'window-exhausted',
          checkedAt: '2026-06-19T07:00:00.000Z',
          errorCode: 'CLOSE_PRICE_WINDOW_EXHAUSTED',
          retryable: true,
        },
      },
    })
    expect(out.resolvedTradingDay).toBe('2026-06-18')
    expect(out.asOfUpdateAvailability).toBe('temporarily-unavailable')
  })

  it('cold start + read-error has no fake date but keeps a displayable unavailable outcome', () => {
    const out = resolveRouteMarketAsOf(
      { marketPriceCache: null, marketPriceSync: null },
      null,
      false,
      {
        status: 'read-error',
        errorCode: 'SNAPSHOT_READ_ERROR',
        retryable: true,
      }
    )
    expect(out.resolvedTradingDay).toBeNull()
    expect(out.asOfUpdateAvailability).toBe('temporarily-unavailable')
  })

  it('a later official success clears a previously degraded projection', () => {
    const degraded = resolveRouteMarketAsOf({
      marketPriceCache: { marketDate: '2026-06-18' },
      marketPriceSync: { officialClose: { status: 'read-error' } },
    })
    const recovered = resolveRouteMarketAsOf({
      marketPriceCache: { marketDate: '2026-06-19' },
      marketPriceSync: {
        officialClose: { status: 'resolved', checkedAt: '2026-06-19T07:00:00.000Z' },
      },
    })
    expect(degraded.asOfUpdateAvailability).toBe('temporarily-unavailable')
    expect(recovered.asOfUpdateAvailability).toBe('available')
  })

  it('cache-first torn write: newer cache + older sync envelope keeps date but stays soft unavailable', () => {
    const out = resolveRouteMarketAsOf({
      marketPriceCache: { marketDate: '2026-06-19', syncedAt: '2026-06-19T07:00:00.000Z' },
      marketPriceSync: {
        syncedAt: '2026-06-18T07:00:00.000Z',
        officialClose: {
          status: 'resolved',
          checkedAt: '2026-06-18T07:00:00.000Z',
          asOf: '2026-06-18',
        },
      },
    })
    expect(out.resolvedTradingDay).toBe('2026-06-19')
    expect(out.asOfUpdateAvailability).toBe('temporarily-unavailable')
  })

  // Cold-start branch (no marketPriceCache/Sync → walk-back via fetchOfficialClosePrices).
  // Regression lock for deep-scan R4: the snapshot's own isFallback must drive asOfIsFallback
  // here, because stateTradingDay is null so the trading-day-aware path can't (it was hard-false
  // before, dropping the 停在前一交易日 marker on News/Overview cold-start).
  it('cold-start walk-back: empty state + fallback date flagged isFallback → asOfIsFallback true', () => {
    const out = resolveRouteMarketAsOf(
      { marketPriceCache: null, marketPriceSync: null },
      '2026-06-19',
      true
    )
    expect(out.resolvedTradingDay).toBe('2026-06-19')
    expect(out.asOfIsFallback).toBe(true)
  })

  it('cold-start same-day snapshot: fallback date NOT flagged → asOfIsFallback false (no false marker)', () => {
    const out = resolveRouteMarketAsOf(
      { marketPriceCache: null, marketPriceSync: null },
      '2026-06-19',
      false
    )
    expect(out.resolvedTradingDay).toBe('2026-06-19')
    expect(out.asOfIsFallback).toBe(false)
  })

  it('cold-start fallbackIsFallback ignored when no valid fallback date (stays honest)', () => {
    const out = resolveRouteMarketAsOf(
      { marketPriceCache: null, marketPriceSync: null },
      null,
      true
    )
    expect(out.resolvedTradingDay).toBeNull()
    expect(out.asOfIsFallback).toBe(false)
  })
})
