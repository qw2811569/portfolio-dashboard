// @ts-check

// 永豐 (Shioaji) official-close overlay — used by the canonical
// MARKET_PRICE_CACHE_KEY writer so the authoritative post-close price is
// applied consistently and a refresh cannot silently revert it to a TWSE-only
// quote. The store is GCS-private/server-side; the client reads it via
// GET /api/close-price (walk-back to the last complete trading day).

import { API_ENDPOINTS } from './apiEndpoints.js'
import { normalizeTradingDayKey } from './datetime.js'
import { calculateChangePctFromPriceAndPrevClose } from './dayValuation.js'
import { normalizePriceRow, verifiedOfficialRow } from './priceEnvelope.js'

const SUCCESS_STATUSES = new Set(['resolved', 'walkback-resolved'])
const FAILURE_STATUS_META = Object.freeze({
  'window-exhausted': {
    errorCode: 'CLOSE_PRICE_WINDOW_EXHAUSTED',
    retryable: true,
  },
  'read-error': {
    errorCode: 'SNAPSHOT_READ_ERROR',
    retryable: true,
  },
  'invalid-snapshot': {
    errorCode: 'INVALID_CLOSE_PRICE_SNAPSHOT',
    retryable: false,
  },
  'invalid-request': {
    errorCode: 'INVALID_CLOSE_PRICE_REQUEST',
    retryable: false,
  },
})

/**
 * @typedef {{
 *   status: string,
 *   prices: Record<string, {close: number, previousClose?: number}>,
 *   asOf: string|null,
 *   isFallback: boolean,
 *   serverToday?: string|null,
 *   basis?: string,
 *   errorCode: string|null,
 *   retryable: boolean,
 *   evidence?: any,
 * }} OfficialCloseResult
 */

/**
 * @param {string} status
 * @param {string} errorCode
 * @param {boolean} retryable
 * @returns {OfficialCloseResult}
 */
function createUnavailableResult(status, errorCode, retryable) {
  return {
    status,
    prices: {},
    asOf: null,
    isFallback: false,
    errorCode,
    retryable,
  }
}

/**
 * Copy only the close-price fields the client contract understands. The API is
 * authenticated, but the response still crosses a trust boundary and must not
 * become an arbitrary object passthrough into cache/state.
 * @param {unknown} value
 * @returns {Record<string, {close: number, previousClose?: number}>|null}
 */
function normalizeOfficialPrices(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const prices = {}
  for (const [code, row] of Object.entries(value)) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    const close = Number(row.close)
    if (!Number.isFinite(close) || close <= 0) continue
    const normalized = { close }
    const previousClose = Number(row.previousClose)
    if (Number.isFinite(previousClose) && previousClose > 0) {
      normalized.previousClose = previousClose
    }
    prices[String(code)] = normalized
  }
  return prices
}

/**
 * Read the latest available 永豐 official close from /api/close-price.
 * Read-only and non-throwing. Every attempt resolves to a typed result so the
 * shared market-state owner can persist official-source availability without
 * sacrificing the caller's existing TWSE/FinMind quotes.
 * @param {number} [timeoutMs]
 * @param {{signal?: AbortSignal|null}} [options]
 * @returns {Promise<OfficialCloseResult>}
 */
export async function fetchOfficialClosePrices(timeoutMs = 8000, { signal = null } = {}) {
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted) abort()
  const timer = setTimeout(abort, timeoutMs)
  let response
  try {
    response = await fetch(API_ENDPOINTS.CLOSE_PRICE, { signal: controller.signal })
  } catch {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    return createUnavailableResult('transport-error', 'OFFICIAL_CLOSE_TRANSPORT_ERROR', true)
  }

  let data
  try {
    // Deliberately parse typed error bodies on non-2xx responses. HTTP controls
    // caching/retry semantics; the allowlisted JSON status controls client state.
    data = await response.json()
  } catch (caught) {
    return controller.signal.aborted || caught?.name === 'AbortError'
      ? createUnavailableResult('transport-error', 'OFFICIAL_CLOSE_TRANSPORT_ERROR', true)
      : createUnavailableResult('invalid-response', 'OFFICIAL_CLOSE_INVALID_RESPONSE', true)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return createUnavailableResult('invalid-response', 'OFFICIAL_CLOSE_INVALID_RESPONSE', true)
  }

  const status = String(data.status || '').trim()
  if (SUCCESS_STATUSES.has(status)) {
    const prices = normalizeOfficialPrices(data.prices)
    const asOf = normalizeTradingDayKey(data.asOf)
    if (!response.ok || !prices || !asOf) {
      return createUnavailableResult('invalid-response', 'OFFICIAL_CLOSE_INVALID_RESPONSE', true)
    }
    return {
      status,
      prices,
      asOf,
      isFallback: status === 'walkback-resolved',
      serverToday: normalizeTradingDayKey(data.serverToday) || null,
      basis: String(data.basis || '').trim() || 'shioaji-raw',
      errorCode: null,
      retryable: false,
      evidence: data.evidence,
    }
  }

  const failureMeta = FAILURE_STATUS_META[status]
  if (failureMeta) {
    return createUnavailableResult(status, failureMeta.errorCode, failureMeta.retryable)
  }

  return createUnavailableResult('invalid-response', 'OFFICIAL_CLOSE_INVALID_RESPONSE', true)
}

// Independent shadow candidates: close-only and older official rows can be
// useful for valuation even though legacy same-day/delta overlay must skip them.
export function buildOfficialPriceRows(official, requestedCodes) {
  const rows = {}
  if (!SUCCESS_STATUSES.has(official?.status)) return rows
  const asOf = normalizeTradingDayKey(official.asOf)
  for (const code of requestedCodes) {
    const price = official.prices?.[code]?.close
    const evidence = official.evidence?.schemaVersion === 1 ? official.evidence.rows?.[code] : null
    const verified = verifiedOfficialRow(code, price, asOf, evidence)
    const row = normalizePriceRow(
      {
        code,
        price,
        asOf,
        source: 'shioaji-raw',
        priceKind: verified ? 'close' : 'unverified',
        evidenceVersion:
          evidence?.proof?.schemaVersion === 1
            ? `qs:1:${evidence.proof.certification?.policyVersion}:${evidence.proof.observation?.rowBindingHash}`
            : null,
        ...(evidence ? { evidence } : {}),
      },
      code
    )
    if (row) rows[code] = row
  }
  return rows
}

/**
 * Normalize any date-ish value to a canonical YYYY-MM-DD key, or '' if
 * unparseable. Delegates to the shared normalizeTradingDayKey so it handles the
 * COMPACT TWSE market date (`20260618`, raw `item.d`) and the dashed close-price
 * as-of (`2026-06-18`) the SAME way — without this the same-day guard never fires
 * on the normal production path (hostile-QA R2). ISO timestamps are reduced to
 * their date component first.
 */
export function normalizeTradingDateKey(value) {
  const dateOnly = String(value || '')
    .trim()
    .split('T')[0]
  return normalizeTradingDayKey(dateOnly) || ''
}

/**
 * SUPERSEDED by `buildOfficialCloseQuotes` (Phase A): both MARKET_PRICE_CACHE
 * writers now call that two-tier version (overlay + rescue). This single-tier
 * overlay has NO production callers; it is retained only as the documented Tier-1
 * contract reference. `buildOfficialCloseQuotes`'s own tests mirror this full
 * guard set (same-day / stale / newer / no-observed / null / non-positive /
 * requested). Safe to delete once no doc references it.
 *
 * Overlay the 永豐 official close onto a quote map, in place.
 *
 * SAME-TRADING-DAY ONLY: the official close overrides a quote only when its
 * as-of date equals the TWSE-observed market date. This is deliberate:
 *  - An OLDER official close (walk-back fallback while today's snapshot is late)
 *    must never overwrite a fresher TWSE today close.
 *  - A NEWER official date would put the official close on a different trading
 *    day than the TWSE-observed quote map.
 * Within a matching day it MERGES per-code only when the official row also has
 * `previousClose`, then recomputes yesterday/change/changePct from the same
 * official close basis. It only touches codes that already have a quote — it
 * never rescues a code with no TWSE/FinMind quote, since that would yield a
 * price with no prior close (a dishonest 0-delta "success").
 * An empty/partial snapshot can therefore never zero or fabricate a price.
 *
 * @param {{
 *   quotes: Record<string, any>,
 *   official: {prices?: Record<string, {close?: number, previousClose?: number}>, asOf?: string|null}|null,
 *   requestedCodes?: Set<string>|string[],
 *   observedMarketDate?: string|null,
 * }} params
 * @returns {{overrides: number, officialAsOf: string|null, skippedStale: boolean}}
 */
export function overlayOfficialClose({
  quotes,
  official,
  requestedCodes,
  observedMarketDate,
} = {}) {
  const result = { overrides: 0, officialAsOf: null, skippedStale: false }
  if (!quotes || !official?.prices) return result

  const officialAsOf = normalizeTradingDateKey(official.asOf)
  result.officialAsOf = officialAsOf || null
  const observed = normalizeTradingDateKey(observedMarketDate)

  // Only refine the close for the same trading day TWSE reported.
  if (!officialAsOf || !observed || officialAsOf !== observed) {
    result.skippedStale = Boolean(officialAsOf && observed && officialAsOf !== observed)
    return result
  }

  const requested = requestedCodes instanceof Set ? requestedCodes : new Set(requestedCodes || [])
  for (const [code, row] of Object.entries(official.prices)) {
    if (requested.size > 0 && !requested.has(code)) continue
    if (!quotes[code]) continue // override existing quotes only — never rescue
    const close = Number(row?.close)
    const previousClose = Number(row?.previousClose)
    if (
      !Number.isFinite(close) ||
      close <= 0 ||
      !Number.isFinite(previousClose) ||
      previousClose <= 0
    ) {
      continue
    }
    quotes[code] = { ...quotes[code], price: close, officialClose: true }
    quotes[code].yesterday = previousClose
    quotes[code].change = close - previousClose
    quotes[code].changePct = calculateChangePctFromPriceAndPrevClose(close, previousClose)
    result.overrides += 1
  }
  return result
}

/**
 * 永豐-PRIMARY two-tier merge (Phase A): make the Shioaji official close the
 * authoritative post-close price, with TWSE/FinMind as the fallback for whatever
 * Shioaji doesn't cover.
 *
 *  - Tier 1 (overlay): a code TWSE already quoted → override only when the
 *    Shioaji row includes `previousClose`, then recompute `yesterday`/`change`
 *    /`changePct` from the same official close basis. A close without prior
 *    close is skipped instead of mixing a Shioaji level with a TWSE delta.
 *  - Tier 2 (RESCUE): a code TWSE did NOT quote (mis degraded / dropped) → mint a
 *    full quote `{price, yesterday, change, changePct, officialClose, officialRescue}`
 *    — but ONLY when both `close > 0` AND `previousClose > 0`, so a rescued quote
 *    always has an honest daily delta (never a price with a fabricated 0-change).
 *    A code with close but no previousClose is skipped (falls through to fallback).
 *
 * SAME-TRADING-DAY ONLY (same guard as overlayOfficialClose): `official.asOf` must
 * equal the TWSE-observed market date, else nothing is applied. During 13:35–22:00
 * the Shioaji snapshot is still YESTERDAY's (cron writes at 22:00), so this guard
 * correctly keeps TWSE's fresher today-close primary in that window.
 *
 * Mutates `quotes` in place.
 *
 * ROOT-B (atomic merge): the overlay is the ONLY place that knows a code was
 * rescued, so it also OWNS reconciling `failedCodes` — a Tier-2 rescued code must
 * drop out of `failedCodes`, else buildPostCloseSyncMeta reports a false
 * `status:'partial'` (persisted to storage, survives reload) and the toast shows
 * "9/10 部分失敗" when all 10 actually have a valid price. Both callers must use
 * the returned `failedCodes` instead of their pre-overlay array — passing the
 * invariant through the primitive means neither caller can forget it.
 *
 * @param {{
 *   quotes: Record<string, any>,
 *   official: {prices?: Record<string, {close?: number, previousClose?: number}>, asOf?: string|null}|null,
 *   requestedCodes?: Set<string>|string[],
 *   observedMarketDate?: string|null,
 *   failedCodes?: string[],
 * }} params
 * @returns {{overrides: number, rescued: number, officialAsOf: string|null, skippedStale: boolean, failedCodes: string[], rescuedCodes: string[]}}
 */
export function buildOfficialCloseQuotes({
  quotes,
  official,
  requestedCodes,
  observedMarketDate,
  failedCodes = [],
} = {}) {
  const result = {
    overrides: 0,
    rescued: 0,
    officialAsOf: null,
    skippedStale: false,
    failedCodes: [...failedCodes],
    rescuedCodes: [],
  }
  if (!quotes || !official?.prices) return result

  const officialAsOf = normalizeTradingDateKey(official.asOf)
  result.officialAsOf = officialAsOf || null
  const observed = normalizeTradingDateKey(observedMarketDate)

  if (!officialAsOf || !observed || officialAsOf !== observed) {
    result.skippedStale = Boolean(officialAsOf && observed && officialAsOf !== observed)
    return result
  }

  const requested = requestedCodes instanceof Set ? requestedCodes : new Set(requestedCodes || [])
  for (const [code, row] of Object.entries(official.prices)) {
    if (requested.size > 0 && !requested.has(code)) continue
    const close = Number(row?.close)
    if (!Number.isFinite(close) || close <= 0) continue

    const previousClose = Number(row?.previousClose)
    if (!Number.isFinite(previousClose) || previousClose <= 0) continue

    if (quotes[code]) {
      // Tier 1 — overlay only when the official prior close can keep delta fields coherent.
      quotes[code] = {
        ...quotes[code],
        price: close,
        yesterday: previousClose,
        change: close - previousClose,
        changePct: calculateChangePctFromPriceAndPrevClose(close, previousClose),
        officialClose: true,
      }
      result.overrides += 1
      continue
    }

    // Tier 2 — rescue a code TWSE missed, but only with an honest prior close.
    quotes[code] = {
      price: close,
      yesterday: previousClose,
      change: close - previousClose,
      changePct: calculateChangePctFromPriceAndPrevClose(close, previousClose),
      officialClose: true,
      officialRescue: true,
    }
    result.rescued += 1
    result.rescuedCodes.push(code)
  }

  // Reconcile: a rescued code now has a valid quote, so it is no longer failed.
  if (result.rescuedCodes.length > 0) {
    const rescued = new Set(result.rescuedCodes)
    result.failedCodes = result.failedCodes.filter((code) => !rescued.has(code))
  }
  return result
}
