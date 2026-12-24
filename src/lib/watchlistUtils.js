import { normalizeToneKey } from './toneResolver.js'
import { formatTaipeiDate, normalizeTradingDayKey } from './datetime.js'

const DECIMAL_NUMBER_STRING = /^-?\d+(?:\.\d+)?$/

export const WATCHLIST_INSTRUMENT_TYPES = Object.freeze(['股票', 'ETF', '權證', '指數', '債券'])

/** User-declared watchlist types are a closed vocabulary, without inference or coercion. */
export function normalizeWatchlistType(value) {
  if (typeof value !== 'string') return ''
  const type = value.trim() === '權証' ? '權證' : value.trim()
  return WATCHLIST_INSTRUMENT_TYPES.includes(type) ? type : ''
}

function toPositiveNumber(value) {
  let number
  if (typeof value === 'number') {
    number = value
  } else if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!DECIMAL_NUMBER_STRING.test(trimmed)) return 0
    number = Number(trimmed)
  } else {
    return 0
  }

  return Number.isFinite(number) && number > 0 ? number : 0
}

/**
 * Canonical watchlist dates are Taipei calendar keys. Persisted legacy rows may
 * only have an ISO created/updated timestamp, so migrate that timestamp without
 * leaking UTC-day drift into the saved `asOf`.
 *
 * @param {unknown} value
 * @returns {string | null}
 */
export function normalizeWatchlistAsOf(value) {
  const tradingDay = normalizeTradingDayKey(value)
  if (tradingDay) return tradingDay

  const raw = String(value || '').trim()
  if (!raw) return null
  const parsed = new Date(raw)
  return Number.isFinite(parsed.getTime()) ? formatTaipeiDate(parsed) : null
}

/**
 * Normalize one persisted row into the shared watchlist contract.
 *
 * `price`/`target` remain accepted at this storage boundary so existing
 * portfolios migrate in place, but every consumer receives only the canonical
 * `{ code, entryPrice, currentPrice, asOf }` price fields.
 *
 * @param {any} item
 * @returns {any | null}
 */
export function normalizeWatchlistItem(item) {
  if (!item || typeof item !== 'object') return null
  const code = String(item.code || '').trim()
  const name = String(item.name || '').trim()
  if (!code || !name) return null
  const type = normalizeWatchlistType(item.type)

  const currentPrice = toPositiveNumber(item.currentPrice) || toPositiveNumber(item.price)
  const entryPrice = toPositiveNumber(item.entryPrice) || toPositiveNumber(item.target)
  const asOf =
    currentPrice > 0
      ? normalizeWatchlistAsOf(item.asOf) ||
        normalizeWatchlistAsOf(item.manualAsOf) ||
        normalizeWatchlistAsOf(item.marketDate) ||
        normalizeWatchlistAsOf(item.updatedAt) ||
        normalizeWatchlistAsOf(item.createdAt)
      : null

  return {
    code,
    name,
    ...(type ? { type } : {}),
    entryPrice,
    currentPrice,
    asOf,
    status: typeof item.status === 'string' ? item.status.trim() : '',
    catalyst: typeof item.catalyst === 'string' ? item.catalyst.trim() : '',
    scKey: normalizeToneKey(item.scKey, 'info'),
    note: typeof item.note === 'string' ? item.note.trim() : '',
    ...(item.createdAt ? { createdAt: String(item.createdAt).trim() } : {}),
    ...(item.updatedAt ? { updatedAt: String(item.updatedAt).trim() } : {}),
  }
}

export function normalizeWatchlist(value) {
  if (!Array.isArray(value)) return []
  const rowsByCode = new Map()
  value.forEach((item) => {
    const normalized = normalizeWatchlistItem(item)
    if (!normalized) return
    // Repair legacy duplicate storage deterministically: later persisted rows win,
    // while Map retains the first occurrence's stable list position.
    rowsByCode.set(normalized.code, normalized)
  })
  return Array.from(rowsByCode.values())
}

/**
 * Overlay a dated market quote without mutating the persisted manual snapshot.
 * An undated/missing quote deliberately falls back to the saved manual value,
 * carrying an explicit source so the UI cannot call it a current market price.
 *
 * @param {any} item
 * @param {{ quote?: any, asOf?: unknown, asOfIsFallback?: boolean, isIntraday?: boolean }} [options]
 * @returns {any | null}
 */
export function projectWatchlistQuote(
  item,
  { quote = null, asOf = null, asOfIsFallback = false, isIntraday = false } = {}
) {
  const canonical = normalizeWatchlistItem(item)
  if (!canonical) return null

  const marketAsOf = normalizeWatchlistAsOf(asOf)
  const marketPrice = toPositiveNumber(quote?.price)
  const hasDatedMarketQuote = marketPrice > 0 && Boolean(marketAsOf)
  const hasManualPrice = canonical.currentPrice > 0

  if (hasDatedMarketQuote) {
    return {
      ...canonical,
      currentPrice: marketPrice,
      asOf: marketAsOf,
      priceSource: isIntraday ? 'intraday' : 'market',
      isIntraday: Boolean(isIntraday),
      asOfIsFallback: Boolean(asOfIsFallback),
      manualCurrentPrice: canonical.currentPrice,
      manualAsOf: canonical.asOf,
      change: quote?.change == null ? null : quote.change,
      changePct: quote?.changePct == null ? null : quote.changePct,
    }
  }

  return {
    ...canonical,
    priceSource: hasManualPrice ? 'manual' : 'missing',
    isIntraday: false,
    asOfIsFallback: false,
    change: null,
    changePct: null,
  }
}
