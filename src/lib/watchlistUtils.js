import { normalizeToneKey } from './toneResolver.js'
import { formatTaipeiDate, normalizeTradingDayKey } from './datetime.js'
import { parseFormattedNumber } from './numericUtils.js'
import { OFFICIAL_SECURITY_NAMES } from './securityNames.js'

export const WATCHLIST_INSTRUMENT_TYPES = Object.freeze(['股票', 'ETF', '權證', '指數', '債券'])

/**
 * Normalize a user-entered ticker code (W9):
 * NFKC (full-width -> half-width) -> trim -> uppercase -> strip `.TW` / `.TWO` suffix.
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeWatchlistCode(raw) {
  return String(raw ?? '')
    .normalize('NFKC')
    .trim()
    .toUpperCase()
    .replace(/\.(TW|TWO)$/i, '')
}

/**
 * Reject obviously invalid ticker formats (e.g. letter `O` inside numeric codes like `233O`).
 * Accepts Taiwan stocks/ETFs/warrants: 4–6 digits followed by optional 0–2 alphanumeric chars.
 * @param {unknown} code
 * @returns {boolean}
 */
export function isValidWatchlistCodeFormat(code) {
  const normalized = normalizeWatchlistCode(code)
  return /^[0-9]{4,6}[A-Z0-9]{0,2}$/.test(normalized)
}

/**
 * Look up a known security name for auto-filling blank watchlist names (W3).
 * Checks official TWSE/TPEx snapshot, `stockMeta`, `marketQuotes`, and `holdings`.
 * @param {unknown} rawCode
 * @param {{ holdings?: any[], marketQuotes?: Record<string, any> | null, stockMeta?: Record<string, any> | null }} [sources]
 * @returns {string}
 */
export function lookupKnownWatchlistName(
  rawCode,
  { holdings = [], marketQuotes = null, stockMeta = null } = {}
) {
  const code = normalizeWatchlistCode(rawCode)
  if (!code) return ''
  const official = OFFICIAL_SECURITY_NAMES.get(code)
  if (official) return String(official).trim()
  const metaName = stockMeta?.[code]?.name
  if (metaName && String(metaName).trim() && String(metaName).trim() !== code) {
    return String(metaName).trim()
  }
  const quoteName = marketQuotes?.[code]?.name
  if (quoteName && String(quoteName).trim() && String(quoteName).trim() !== code) {
    return String(quoteName).trim()
  }
  const holding = (Array.isArray(holdings) ? holdings : []).find(
    (item) => normalizeWatchlistCode(item?.code) === code
  )
  const holdingName = holding?.name
  if (holdingName && String(holdingName).trim() && String(holdingName).trim() !== code) {
    return String(holdingName).trim()
  }
  return ''
}

/** User-declared watchlist types are a closed vocabulary, without inference or coercion. */
export function normalizeWatchlistType(value) {
  if (typeof value !== 'string') return ''
  const type = value.trim() === '權証' ? '權證' : value.trim()
  return WATCHLIST_INSTRUMENT_TYPES.includes(type) ? type : ''
}

function toPositiveNumber(value) {
  const number = parseFormattedNumber(value)
  return number != null && number > 0 ? number : 0
}

/**
 * Parse a user-entered watchlist price input (`1,080`, `１０８０`, `1,080.5`, `0`, blank).
 * Returns `{ ok: false, error }` for unreadable or negative inputs so callers block saving
 * instead of silently persisting `0` or a truncated prefix (`parseFloat('1,080') === 1`).
 *
 * @param {unknown} raw
 * @param {string} [fieldLabel]
 * @returns {{ ok: true, value: number } | { ok: false, value: null, error: string }}
 */
export function parseWatchlistPriceInput(raw, fieldLabel = '價格') {
  if (raw == null || (typeof raw === 'string' && raw.trim() === '')) {
    return { ok: true, value: 0 }
  }
  const parsed = parseFormattedNumber(raw)
  if (parsed == null) {
    return {
      ok: false,
      value: null,
      error: `${fieldLabel}格式看不懂，請輸入數字（可含千分位逗號）`,
    }
  }
  if (parsed < 0) {
    return {
      ok: false,
      value: null,
      error: `${fieldLabel}不能為負數`,
    }
  }
  return { ok: true, value: parsed }
}

/**
 * Validate a watchlist editor draft before saving.
 *
 * @param {any} draft
 * @param {{
 *   validateCodeFormat?: boolean,
 *   autoFillName?: boolean,
 *   holdings?: any[],
 *   marketQuotes?: Record<string, any> | null,
 *   stockMeta?: Record<string, any> | null,
 * }} [options]
 * @returns {{ ok: true, code: string, name: string, currentPrice: number, entryPrice: number } | { ok: false, error: string }}
 */
export function validateWatchlistDraft(draft, options = {}) {
  const code = normalizeWatchlistCode(draft?.code)
  if (!code) return { ok: false, error: '請輸入股票代碼' }
  if (options.validateCodeFormat && !isValidWatchlistCodeFormat(code)) {
    return { ok: false, error: '查無此代號' }
  }
  let name = String(draft?.name || '').trim()
  if (!name && options.autoFillName) {
    name = lookupKnownWatchlistName(code, options)
  }
  if (!name) return { ok: false, error: '請輸入股票名稱' }

  const currentPriceResult = parseWatchlistPriceInput(
    draft?.currentPrice ?? draft?.price,
    '手動填的價格'
  )
  if (!currentPriceResult.ok) return { ok: false, error: currentPriceResult.error }

  const entryPriceResult = parseWatchlistPriceInput(draft?.entryPrice ?? draft?.target, '進場價')
  if (!entryPriceResult.ok) return { ok: false, error: entryPriceResult.error }

  return {
    ok: true,
    code,
    name,
    currentPrice: currentPriceResult.value,
    entryPrice: entryPriceResult.value,
  }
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
