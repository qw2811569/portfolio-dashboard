import { MARKET_PRICE_CACHE_KEY } from '../constants.js'
import { normalizeTradingDayKey, canRunPostClosePriceSync as sessionSyncGate } from './datetime.js'
import { toNullableNumber } from './numericUtils.js'
import { classifyMarketDateFor, isMarketHoliday } from './twse-holidays.js'
import { normalizeEventQuoteHistory } from './eventQuoteHistory.js'
import { hydrateLegacyPriceCache } from './dayValuation.js'

export { normalizeTradingDayKey } from './datetime.js'

export function canRunPostClosePriceSync(date = new Date(), syncMeta = null, retry = {}) {
  const gate = sessionSyncGate(date, syncMeta, retry)
  if (!isTradingDay(gate.clock.marketDate))
    return { allowed: false, reason: 'market-closed', clock: gate.clock }
  return gate
}

export function createEmptyMarketPriceCache() {
  return {
    marketDate: null,
    syncedAt: null,
    source: 'twse',
    status: 'idle',
    prices: {},
  }
}

export function normalizeMarketPriceCache(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null

  const prices = Object.fromEntries(
    Object.entries(value.prices || {})
      .map(([code, quote]) => {
        if (!quote || typeof quote !== 'object' || Array.isArray(quote)) return null
        const price = Number(quote.price)
        const yesterday = Number(quote.yesterday)
        // N2 round-trip: a normalized quote can be persisted then re-normalized. `Number(null)` is 0,
        // so a missing change (which we now store as null) would resurrect as a fake flat day on the
        // second pass. Preserve null/undefined explicitly so null→null and 0→0 survive re-normalize.
        const change = quote.change == null ? null : Number(quote.change)
        const changePct = quote.changePct == null ? null : Number(quote.changePct)
        const normalizedChange = Number.isFinite(change) ? change : null
        if (!Number.isFinite(price) || price <= 0) return null
        // Preserve the stock name (TWSE mis `n`, captured in extractQuotesFromTwsePayload).
        // Without this, normalize silently drops it and backfillHoldingNamesFromQuotes (#551)
        // dies in the live path — every quote round-trips through this normalizer before
        // reaching the composer, so a code-only uploaded holding (e.g. 6239) keeps showing its
        // code instead of 力成. (Deep-scan R1: the #551 unit test built prices directly, never
        // passing through normalize, so it falsely passed.)
        const name = typeof quote.name === 'string' ? quote.name.trim() : ''
        // The session this one quote belongs to. A partial sync keeps older quotes under the new
        // package date; without this field they pass as today's (dayValuation.js).
        const isUnconfirmed = quote.unconfirmed === true
        const asOf = isUnconfirmed ? null : normalizeTradingDayKey(quote.asOf)
        const fetchedAt =
          !isUnconfirmed &&
          typeof quote.fetchedAt === 'string' &&
          Number.isFinite(Date.parse(quote.fetchedAt))
            ? quote.fetchedAt
            : ''
        const source = !isUnconfirmed && typeof quote.source === 'string' ? quote.source.trim() : ''
        return [
          code,
          {
            price,
            yesterday: Number.isFinite(yesterday) && yesterday > 0 ? yesterday : null,
            // N2 flat-day: a MISSING change must be null, not 0 — otherwise a present-but-no-delta
            // quote is indistinguishable from a genuine flat day (change === 0), and downstream
            // gates that exclude `change === 0` silently drop real flat days (all-flat portfolio →
            // today P&L showed "—" instead of 0.00%). Daily pct shares the same availability:
            // change=null forces changePct=null; a genuine flat day preserves numeric 0/0.
            change: normalizedChange,
            changePct:
              normalizedChange == null ? null : Number.isFinite(changePct) ? changePct : null,
            ...(name ? { name } : {}),
            ...(asOf ? { asOf } : {}),
            ...(fetchedAt ? { fetchedAt } : {}),
            ...(source ? { source } : {}),
            ...(isUnconfirmed ? { unconfirmed: true } : {}),
          },
        ]
      })
      .filter(Boolean)
  )

  const eventQuotes = normalizeEventQuoteHistory(value.eventQuotes)
  const normalized = {
    ...createEmptyMarketPriceCache(),
    marketDate: typeof value.marketDate === 'string' ? value.marketDate : null,
    syncedAt: typeof value.syncedAt === 'string' ? value.syncedAt : null,
    source: typeof value.source === 'string' ? value.source : 'twse',
    status: typeof value.status === 'string' ? value.status : 'idle',
    prices,
    ...(Object.keys(eventQuotes).length ? { eventQuotes } : {}),
  }

  return normalized.marketDate ||
    normalized.syncedAt ||
    Object.keys(normalized.prices).length > 0 ||
    Object.keys(eventQuotes).length > 0
    ? normalized
    : null
}

export function isTradingDay(dateKey) {
  const key = normalizeTradingDayKey(dateKey)
  if (!key) return false

  const [year, month, day] = key.split('-').map(Number)
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay()
  return weekday !== 0 && weekday !== 6 && !isMarketHoliday(key)
}

export function isTradingDayInMarket(dateKey, market) {
  const key = normalizeTradingDayKey(dateKey)
  return Boolean(key && isTradingDay(key) && classifyMarketDateFor(key, market).status !== 'closed')
}

/**
 * Count TWSE trading days in `(startExclusive, endInclusive]`.
 *
 * Unlike `computeTradingDayLag`, this primitive does not require the end date
 * itself to be a trading day. That makes it suitable for lifecycle observation
 * windows: Friday → Monday is one observed trading day, while Friday → Sunday
 * is zero.
 *
 * @param {unknown} startExclusive
 * @param {unknown} endInclusive
 * @returns {number | null}
 */
export function countTradingDaysBetween(startExclusive, endInclusive) {
  const startKey = normalizeTradingDayKey(startExclusive)
  const endKey = normalizeTradingDayKey(endInclusive)
  if (!startKey || !endKey) return null
  if (startKey >= endKey) return 0

  const cursor = new Date(`${startKey}T00:00:00Z`)
  const endDate = new Date(`${endKey}T00:00:00Z`)
  if (Number.isNaN(cursor.getTime()) || Number.isNaN(endDate.getTime())) return null

  let count = 0
  while (cursor < endDate) {
    cursor.setUTCDate(cursor.getUTCDate() + 1)
    const key = `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}-${String(
      cursor.getUTCDate()
    ).padStart(2, '0')}`
    if (isTradingDay(key)) count += 1
  }
  return count
}

/**
 * Walk back from `dateKey` (inclusive) to the most recent complete trading day (skipping weekends and
 * market holidays). SCAN-R4: the morning-note local fallback used to echo device-today as the note's
 * resolved trading day, so opening the dashboard on a weekend/holiday dated the note with a non-trading
 * day (e.g. "截至 3/29" on a Sunday). Callers should route a device/server date through here before
 * displaying it as a market close date. Returns the normalized ISO key, or '' for unparseable input.
 *
 * @param {unknown} dateKey
 * @returns {string} ISO YYYY-MM-DD of the last trading day on/before dateKey, or ''
 */
export function resolveLastTradingDayKey(dateKey) {
  const key = normalizeTradingDayKey(dateKey)
  if (!key) return ''
  const cursor = new Date(`${key}T00:00:00Z`)
  if (Number.isNaN(cursor.getTime())) return ''
  // Guard: a market never has more than a handful of consecutive non-trading days; 16 covers the longest
  // Lunar New Year / holiday cluster with room to spare (and matches the remote morning-note walk-back
  // window in api/morning-note.js) so a corrupt input or a holiday-table gap can never spin the loop.
  for (let guard = 0; guard < 16; guard += 1) {
    const iso = `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}-${String(
      cursor.getUTCDate()
    ).padStart(2, '0')}`
    if (isTradingDay(iso)) return iso
    cursor.setUTCDate(cursor.getUTCDate() - 1)
  }
  // Unreachable for any real calendar (>2 trading weeks with zero trading days would be needed). If it ever
  // fires, the holiday table is almost certainly wrong/exhausted — surface it rather than silently returning
  // a possibly-non-trading day.
  console.warn(`[resolveLastTradingDayKey] no trading day found within 16 days of ${key}`)
  return key
}

export function isMarketDateFallback(resolvedTradingDay, serverToday) {
  const resolvedKey = normalizeTradingDayKey(resolvedTradingDay)
  const serverKey = normalizeTradingDayKey(serverToday)
  // Fallback = the displayed close date is OLDER than a trading server day (a genuine
  // 「停在前一交易日」rollback). Weekend/holiday server days naturally resolve to the latest full
  // close, so they must not degrade the as-of label.
  if (!resolvedKey || !serverKey || resolvedKey >= serverKey) return false
  return isTradingDay(serverKey)
}

/**
 * How many *trading* days the displayed close date lags behind the server's trading day.
 * 0 = showing today's (or the latest full) close — no lag. 1 = one trading day behind
 * ("停在前一交易日"). >=2 = genuinely stale (a long holiday gap or a cron outage).
 *
 * G3 (dogfood F3/F8): display-layer only. This NEVER changes which date is resolved — that
 * stays with isMarketDateFallback / the freshness resolver. It only lets a label say HOW
 * stale it is, so a 5-trading-day-old snapshot no longer reads as if it were merely yesterday's
 * close. By design lag>=1 iff isMarketDateFallback is true (identical guards + weekend/holiday
 * handling), so the two can never disagree on "is this stale at all".
 *
 * @param {unknown} resolvedTradingDay the close date being displayed
 * @param {unknown} serverToday the server's current date (Asia/Taipei)
 * @returns {number} trading-day lag, >=0; 0 when it is not a genuine fallback
 */
export function computeTradingDayLag(resolvedTradingDay, serverToday) {
  const resolvedKey = normalizeTradingDayKey(resolvedTradingDay)
  const serverKey = normalizeTradingDayKey(serverToday)
  // Mirror isMarketDateFallback's guards: same-or-newer / missing / non-trading server day = no lag.
  if (!resolvedKey || !serverKey || resolvedKey >= serverKey) return 0
  if (!isTradingDay(serverKey)) return 0

  return countTradingDaysBetween(resolvedKey, serverKey) ?? 0
}

const OFFICIAL_CLOSE_STATUSES = new Set([
  'resolved',
  'walkback-resolved',
  'window-exhausted',
  'read-error',
  'invalid-snapshot',
  'invalid-request',
  'transport-error',
  'invalid-response',
])

/**
 * @param {unknown} value
 * @returns {{status: string, checkedAt: string|null, asOf: string|null, errorCode: string|null, retryable: boolean}|null}
 */
export function normalizeOfficialCloseAvailability(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const status = String(value.status || '').trim()
  if (!OFFICIAL_CLOSE_STATUSES.has(status)) return null
  const isSuccess = status === 'resolved' || status === 'walkback-resolved'
  return {
    status,
    checkedAt: typeof value.checkedAt === 'string' ? value.checkedAt : null,
    asOf: normalizeTradingDayKey(value.asOf) || null,
    errorCode: isSuccess
      ? null
      : typeof value.errorCode === 'string' && value.errorCode.trim()
        ? value.errorCode.trim()
        : null,
    retryable: isSuccess ? false : value.retryable === true,
  }
}

export function normalizeMarketPriceSync(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const officialClose = normalizeOfficialCloseAvailability(value.officialClose)
  const unquotedCodes = Array.isArray(value.unquotedCodes)
    ? value.unquotedCodes.filter(Boolean)
    : []
  const normalized = {
    marketDate: typeof value.marketDate === 'string' ? value.marketDate : null,
    serverToday: normalizeTradingDayKey(value.serverToday),
    syncedAt: typeof value.syncedAt === 'string' ? value.syncedAt : null,
    status: typeof value.status === 'string' ? value.status : 'idle',
    codes: Array.isArray(value.codes) ? value.codes.filter(Boolean) : [],
    failedCodes: Array.isArray(value.failedCodes) ? value.failedCodes.filter(Boolean) : [],
    ...(unquotedCodes.length ? { unquotedCodes } : {}),
    // Taipei day a cold-start price fetch last ran; durably caps cold-start to once/day across
    // reloads (useMarketData, audit PR #489). Must survive normalization or the guard is useless.
    coldStartDay: normalizeTradingDayKey(value.coldStartDay),
    ...(officialClose ? { officialClose } : {}),
  }
  return normalized.marketDate ||
    normalized.syncedAt ||
    normalized.serverToday ||
    normalized.coldStartDay ||
    normalized.officialClose ||
    normalized.codes.length > 0 ||
    normalized.failedCodes.length > 0
    ? normalized
    : null
}

/**
 * Build the next price-cache + sync-meta from a post-close fetch result. Single source of truth
 * for as-of date honesty + coldStartDay stamping in the canonical useMarketData writer.
 * NEVER fabricate a date for data we did not accept: a total failure
 * keeps the last KNOWN date or null (so the UI shows an honest fallback / empty state instead of
 * 「截至 <today>」for absent data), and the success date comes from accepted quotes, never the
 * gate's calendar date.
 *
 * @param {object} params
 * @param {Record<string, unknown>} [params.quotes]
 * @param {string[]} [params.failedCodes]
 * @param {string|null} [params.observedMarketDate] date of accepted quotes (null when none accepted)
 * @param {string|null} [params.observedServerToday]
 * @param {{marketDate?: string|null, syncedAt?: string|null, source?: string|null, status?: string|null, prices?: Record<string, any>}|null} [params.cachedPrice]
 * @param {{marketDate?: string|null, serverToday?: string|null, status?: string|null, codes?: string[], failedCodes?: string[], unquotedCodes?: string[], officialClose?: any}|null} [params.cachedSync]
 * @param {string|null} [params.syncedAt]
 * @param {string[]} [params.trackedCodes]
 * @param {string|null} [params.coldStartDay] Taipei day a cold-start fetch ran (durable guard)
 * @param {{status?: string, asOf?: string|null, errorCode?: string|null, retryable?: boolean}|null} [params.officialCloseResult]
 * @param {boolean} [params.preserveExisting] keep existing complete-session quotes and backfill only missing codes
 * @returns {{ isFailure: boolean, cache: object, sync: object }}
 */
export function buildPostCloseSyncMeta({
  quotes = {},
  failedCodes = [],
  observedMarketDate = null,
  observedServerToday = null,
  cachedPrice = null,
  cachedSync = null,
  syncedAt = null,
  trackedCodes = [],
  coldStartDay = null,
  officialCloseResult = null,
  preserveExisting = false,
} = {}) {
  // Preserve a previously-known serverToday on total failure (all batches threw → observed null);
  // otherwise the freshness baseline is wiped and the fallback marker is suppressed (PR #487 P2).
  const serverToday = observedServerToday || cachedSync?.serverToday || null
  const officialClose = officialCloseResult
    ? normalizeOfficialCloseAvailability({
        status: officialCloseResult.status,
        checkedAt: syncedAt,
        asOf: officialCloseResult.asOf,
        errorCode: officialCloseResult.errorCode,
        retryable: officialCloseResult.retryable,
      })
    : normalizeOfficialCloseAvailability(cachedSync?.officialClose)

  const hydratedCachedPrice = hydrateLegacyPriceCache(cachedPrice, cachedSync)
  const existingPricesRaw =
    hydratedCachedPrice?.prices && typeof hydratedCachedPrice.prices === 'object'
      ? hydratedCachedPrice.prices
      : {}
  const hasExistingQuotes = Object.values(existingPricesRaw).some((quote) => {
    const p = toNullableNumber(quote?.price)
    return p != null && p > 0
  })

  if (preserveExisting && hasExistingQuotes) {
    // Hydration already stamped each legacy quote's own `asOf` / `fetchedAt` (or `unconfirmed: true`)
    // once at read time; never re-stamp package date/time onto preserved rows during a merge.
    const preservedPrices = existingPricesRaw
    const backfilledQuotes = Object.fromEntries(
      Object.entries(quotes || {}).filter(([code]) => {
        const existingPrice = toNullableNumber(preservedPrices[code]?.price)
        return !(existingPrice != null && existingPrice > 0)
      })
    )
    const mergedPrices = { ...backfilledQuotes, ...preservedPrices }
    const resolvedMarketDate =
      cachedPrice?.marketDate || cachedSync?.marketDate || observedMarketDate || null
    const failedSet = new Set(failedCodes.map(String))
    const newlyUnquoted = trackedCodes
      .map(String)
      .filter((code) => !backfilledQuotes[code] && !failedSet.has(code))
    const mergedUnquoted = Array.from(
      new Set([...(cachedSync?.unquotedCodes || []).map(String), ...newlyUnquoted])
    ).filter((code) => {
      const p = toNullableNumber(mergedPrices[code]?.price)
      return !(p != null && p > 0)
    })
    const mergedFailed = Array.from(
      new Set([
        ...(cachedSync?.failedCodes || []).map(String).filter((code) => !backfilledQuotes[code]),
        ...failedCodes.map(String),
      ])
    )
    const mergedCodes = Array.from(
      new Set([...(cachedSync?.codes || []).map(String), ...trackedCodes.map(String)])
    )
    return {
      isFailure: false,
      cache: {
        ...(cachedPrice || createEmptyMarketPriceCache()),
        marketDate: resolvedMarketDate,
        syncedAt: cachedPrice?.syncedAt || syncedAt,
        source: cachedPrice?.source || 'twse',
        status: cachedPrice?.status || 'fresh',
        prices: mergedPrices,
      },
      sync: {
        marketDate: resolvedMarketDate,
        serverToday,
        syncedAt,
        status: cachedSync?.status || 'success',
        codes: mergedCodes,
        failedCodes: mergedFailed,
        ...(mergedUnquoted.length ? { unquotedCodes: mergedUnquoted } : {}),
        coldStartDay,
        ...(officialClose ? { officialClose } : {}),
      },
    }
  }

  if (Object.keys(quotes).length === 0) {
    return {
      isFailure: true,
      cache: cachedPrice || createEmptyMarketPriceCache(),
      sync: {
        marketDate: cachedPrice?.marketDate || cachedSync?.marketDate || null,
        serverToday,
        syncedAt,
        status: 'failed',
        codes: trackedCodes,
        failedCodes,
        coldStartDay,
        ...(officialClose ? { officialClose } : {}),
      },
    }
  }

  const resolvedMarketDate =
    observedMarketDate || cachedPrice?.marketDate || cachedSync?.marketDate || null
  const isPartial = failedCodes.length > 0
  // Requested, not failed, and still without a usable quote: upstream answered
  // the batch but lists no row for it (興櫃, expired warrant, non-TW code).
  const failed = new Set(failedCodes)
  const unquotedCodes = trackedCodes.filter((code) => !quotes[code] && !failed.has(code))
  const reconciledQuotes = Object.fromEntries(
    Object.entries(quotes || {}).map(([code, quote]) => {
      const price = toNullableNumber(quote?.price)
      const isReferenceOnly =
        quote &&
        typeof quote === 'object' &&
        !normalizeTradingDayKey(quote.asOf) &&
        toNullableNumber(quote.change) == null &&
        price != null &&
        toNullableNumber(quote.yesterday) === price
      if (!isReferenceOnly) return [code, quote]
      const existing = existingPricesRaw[code]
      const existingPrice = toNullableNumber(existing?.price)
      const existingAsOf =
        existing?.unconfirmed === true ? null : normalizeTradingDayKey(existing?.asOf)
      if (existingPrice === price && existingAsOf) {
        const preserved = { ...quote, asOf: existingAsOf }
        if (typeof existing?.fetchedAt === 'string' && existing.fetchedAt.trim()) {
          preserved.fetchedAt = existing.fetchedAt
        } else {
          delete preserved.fetchedAt
        }
        return [code, preserved]
      }
      const undated = { ...quote }
      delete undated.asOf
      return [code, undated]
    })
  )

  return {
    isFailure: false,
    cache: {
      ...(cachedPrice || createEmptyMarketPriceCache()),
      marketDate: resolvedMarketDate,
      syncedAt,
      source: 'twse',
      status: isPartial ? 'partial' : 'fresh',
      prices: { ...((cachedPrice && cachedPrice.prices) || {}), ...reconciledQuotes },
    },
    sync: {
      marketDate: resolvedMarketDate,
      serverToday,
      syncedAt,
      status: isPartial ? 'partial' : 'success',
      codes: trackedCodes,
      failedCodes,
      ...(unquotedCodes.length ? { unquotedCodes } : {}),
      coldStartDay,
      ...(officialClose ? { officialClose } : {}),
    },
  }
}

export function getCachedQuotesForCodes(cache, codes) {
  const priceCache = normalizeMarketPriceCache(cache)
  if (!priceCache || !priceCache.prices) return {}
  const codeSet = new Set((codes || []).map((code) => String(code || '').trim()).filter(Boolean))
  if (codeSet.size === 0) return {}
  return Object.fromEntries(
    Object.entries(priceCache.prices).filter(([code, quote]) => codeSet.has(code) && quote?.price)
  )
}

export function getPersistedMarketQuotes() {
  try {
    const raw = localStorage.getItem(MARKET_PRICE_CACHE_KEY)
    if (raw == null) return null
    return normalizeMarketPriceCache(JSON.parse(raw))?.prices || null
  } catch {
    return null
  }
}

export function getCurrentPrice(code, quotes, fallbackPrice = null) {
  // Audit Phase 1.5 (Qwen R7-F3) — `Number(false) === 0` falls through
  // as a valid price (zero), masking missing data. Route the fallback
  // through `toNullableNumber` so boolean/null/empty all collapse to 0
  // explicitly via the `|| 0` tail, while real numerics survive.
  const normalizedFallback = toNullableNumber(fallbackPrice)
  if (!code || !quotes || typeof quotes !== 'object') {
    return normalizedFallback != null ? normalizedFallback : 0
  }

  const quote = quotes[String(code).trim()]
  if (quote && Number.isFinite(quote.price) && quote.price > 0) {
    return quote.price
  }

  return normalizedFallback != null ? normalizedFallback : 0
}

export function getPriceChangePct(code, quotes) {
  if (!code || !quotes || typeof quotes !== 'object') return null

  const quote = quotes[String(code).trim()]
  const changePct = toNullableNumber(quote?.changePct)
  if (changePct != null) {
    return changePct
  }

  return null
}

export function getPriceStatus(code, quotes) {
  if (!code || !quotes || typeof quotes !== 'object') return 'flat'

  const quote = quotes[String(code).trim()]
  if (!quote) return 'flat'

  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const change = Number(quote.change) || 0
  if (change > 0) return 'up'
  if (change < 0) return 'down'
  return 'flat'
}

export function extractBestPrice(item) {
  const tryParse = (value) => {
    const parsed = parseFloat(value)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
  }
  return tryParse(item?.z) || tryParse(item?.y) || null
}

export function extractYesterday(item) {
  const parsed = parseFloat(item?.y)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}
