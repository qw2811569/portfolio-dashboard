export const SKIPPED_TARGET_PRICE_INSTRUMENT_TYPES = new Set(['權證', 'ETF', '指數', '債券'])
export const SKIPPED_TARGET_PRICE_INSTRUMENT_TYPE_KEYS = new Set([
  'warrant',
  'etf',
  'index',
  'bond',
])

const INSTRUMENT_TYPE_KEY_ALIASES = new Map([
  ['權證', 'warrant'],
  ['權証', 'warrant'], // 異體字 variant (証 U+8B4C vs 證 U+8B49)
  ['warrant', 'warrant'],
  ['warrants', 'warrant'],
  ['ETF', 'etf'],
  ['etf', 'etf'],
  ['ETF/指數', 'etf'], // combined ETF/index bucket used across collect-news + holdings
  ['指數', 'index'],
  ['index', 'index'],
  ['債券', 'bond'],
  ['bond', 'bond'],
  ['bonds', 'bond'],
  ['股票', 'stock'],
  ['stock', 'stock'],
  ['上市', 'listed'],
  ['listed', 'listed'],
  ['twse', 'listed'],
  ['tse', 'listed'],
  ['上櫃', 'otc'],
  ['otc', 'otc'],
  ['tpex', 'otc'],
  ['two', 'otc'],
])

const INSTRUMENT_MARKET_TYPE_KEYS = new Set(['listed', 'otc'])

export function normalizeInstrumentType(type) {
  return String(type || '').trim()
}

export function getInstrumentTypeLabel(value) {
  if (!value || typeof value !== 'object') return normalizeInstrumentType(value)

  return normalizeInstrumentType(
    value.type ||
      value.instrumentType ||
      value.instrument_type ||
      value.kind ||
      value.position?.type ||
      value.holding?.type ||
      value.stockMeta?.type ||
      value.meta?.type
  )
}

export function getInstrumentMarketKey(value) {
  if (value && typeof value === 'object') {
    const candidates = [
      value.market,
      value.marketType,
      value.exchange,
      value.instrumentMarket,
      value.instrumentTypeKey,
      value.instrumentType,
      value.instrument_type,
      value.type,
      value.kind,
      value.position?.market,
      value.position?.type,
      value.holding?.market,
      value.holding?.type,
      value.stockMeta?.market,
      value.stockMeta?.type,
      value.meta?.market,
      value.meta?.type,
    ]

    for (const candidate of candidates) {
      const key = getInstrumentTypeKey(candidate)
      if (INSTRUMENT_MARKET_TYPE_KEYS.has(key)) return key
    }
    return 'auto'
  }

  const key = getInstrumentTypeKey(value)
  return INSTRUMENT_MARKET_TYPE_KEYS.has(key) ? key : 'auto'
}

export function getInstrumentTypeKey(value) {
  const label = getInstrumentTypeLabel(value)
  const lowerLabel = label.toLowerCase()
  return (
    INSTRUMENT_TYPE_KEY_ALIASES.get(label) ||
    INSTRUMENT_TYPE_KEY_ALIASES.get(lowerLabel) ||
    lowerLabel
  )
}

export function isSkippedTargetPriceInstrumentType(value) {
  return (
    SKIPPED_TARGET_PRICE_INSTRUMENT_TYPES.has(getInstrumentTypeLabel(value)) ||
    SKIPPED_TARGET_PRICE_INSTRUMENT_TYPE_KEYS.has(getInstrumentTypeKey(value))
  )
}

// Daily close-price collection (Shioaji kbars) — warrants/index/bonds have no
// retail daily kbar via Shioaji market-data, so they MUST be excluded from the
// close-price universe (otherwise each one trips a collector "no Close values"
// error and degrades the whole cron, blocking markCronSuccess). ETFs DO trade
// like equities and have kbars, so they are kept (0050 / 00878 報酬 needs them).
// Warrant prices keep flowing through the existing FinMind valuation pipeline.
export const SKIPPED_CLOSE_PRICE_INSTRUMENT_TYPES = new Set(['權證', '權証', '指數', '債券'])
export const SKIPPED_CLOSE_PRICE_INSTRUMENT_TYPE_KEYS = new Set(['warrant', 'index', 'bond'])

export function isSkippedClosePriceInstrumentType(value) {
  return (
    SKIPPED_CLOSE_PRICE_INSTRUMENT_TYPES.has(getInstrumentTypeLabel(value)) ||
    SKIPPED_CLOSE_PRICE_INSTRUMENT_TYPE_KEYS.has(getInstrumentTypeKey(value))
  )
}

// Defense-in-depth for the close-price universe: a warrant whose upstream `type`
// is missing/mislabeled (tracked-stocks defaults untyped → '股票') would slip the
// type filter and waste a Shioaji call that always fails. Taiwan warrant names
// reliably carry 認購/認售/權證 or a 購NN/售NN suffix (e.g. 加百裕國票58購01) —
// patterns that never appear in real equity/ETF names — so name is a safe
// secondary signal. Index ETFs ("…指數ETF") are intentionally NOT matched here;
// those that ever slip through are tolerated as a no-data skip at collection time.
const WARRANT_NAME_PATTERN = /認購|認售|權證|權証|[購售]\s*\d/

export function isLikelyWarrantByName(value) {
  const name = typeof value === 'string' ? value : String(value?.name || '')
  return WARRANT_NAME_PATTERN.test(name)
}

// Whether an instrument must be excluded from the Shioaji close-price universe.
export function isSkippedClosePriceInstrument(value) {
  return isSkippedClosePriceInstrumentType(value) || isLikelyWarrantByName(value)
}

export const ETF_CODE_RE = /^00\d{2,4}[A-Z]?$/iu
export const WARRANT_CODE_RE = /^(?:0[3-8]|7[0-3])\d{4}[A-Z]?$/iu
export const isEtfCode = (code) => ETF_CODE_RE.test(String(code || '').trim())
export const isWarrantCode = (code) => WARRANT_CODE_RE.test(String(code || '').trim())
