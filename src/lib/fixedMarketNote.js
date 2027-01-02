// @ts-check
/**
 * Shared pure generator for fixed-format market notes (morning & closing).
 *
 * Pure contract: NO filesystem access, NO network calls, NO implicit clock reads
 * (`Date.now()` / `new Date()`). Every date is supplied explicitly as `YYYY-MM-DD`.
 *
 * Input (`buildFixedMarketNote(input)`):
 * - `kind`: `'morning' | 'closing'` (required; controls wording: morning uses
 *   「當晚籌碼」「今天和接下來幾天的事件」; closing uses 「盤後籌碼」「接下來幾天的事件」)
 * - `dataDate`: `YYYY-MM-DD` (required; primary session date for summary, news cutoff,
 *   stale-holdings age, and missing-item labels)
 * - `closeDate?`: `YYYY-MM-DD | null` (defaults to `dataDate`)
 * - `expectedDataDate?`: `YYYY-MM-DD | null` (expected session close date before walkback;
 *   without this or `expectedCloseDate`, Block 9 will not emit「缺少 M/D 收盤價，改用 M/D 收盤。」
 *   and news/events/chips staleness falls back to `dataDate`)
 * - `expectedCloseDate?`: `YYYY-MM-DD | null` (alias for `expectedDataDate`)
 * - `targetDate?`: `YYYY-MM-DD | null` (optional run date, e.g. `YYYY-MM-DD` for manual `--date`)
 * - `complianceMode?`: `'retail' | 'insider'` (defaults to `'retail'`; `'insider'`
 *   replaces per-stock tables/links with aggregate-only notices and keeps macro events only)
 * - `holdings?`: `Array<{ code, name, qty, cost?, price?, type? }>` (only `qty > 0` included)
 * - `holdingsLastChangedDate?`: `YYYY-MM-DD | null` (emits stale callout when >= 14 days old)
 * - `holdingsLastChangedExact?`: `boolean` (false → 「至少自 M/D 起未變動」)
 * - `closePrices?`: `Record<code, { close|price, previousClose|yesterday?, change?, changePct?, asOf? }> | null`
 * - `chips?`: `Record<code, { verdict?, reason? }> | null`
 * - `chipsDate?`: `YYYY-MM-DD | null` (if different from `closeDate`, summary labels it explicitly)
 * - `previousChips?`: `Record<code, { verdict?, reason? }> | null`
 * - `previousChipsDate?`: `YYYY-MM-DD | null`
 * - `valuations?`: `Record<code, { lowerBound?, upperBound?, confidence? }> | null`
 *   (low/none/insufficient confidence excluded from outlier table)
 * - `newsItems?`: `Array<{ title, link, qualityTier, publishedAt|pubDate, relatedStocks, source?, normalizedLink? }> | null`
 *   (null → 「缺少新聞資料。」; [] → 「沒有。」)
 * - `newsCollectedDate?`: `YYYY-MM-DD | null` (if >= `SOURCE_STALE_TRADING_DAYS` trading days behind `expectedDataDate || dataDate`, discloses 「新聞只到 M/D。」)
 * - `newsCollectedAt?`: `string | null` (ISO timestamp used for 「收到 M/D HH:MM 為止」 news cutoff label)
 * - `events?`: `Array<{ date|eventDate?, title, impact?, catalystType?, type?, stocks?, codes? }> | null`
 * - `sameDayCorporateActions?`: `Array<Record<string, any>> | null` (corporate actions on `dataDate` kept separate from closing's upcoming filter)
 * - `eventsGeneratedDate?`: `YYYY-MM-DD | null` (if >= `SOURCE_STALE_TRADING_DAYS` trading days behind `expectedDataDate || dataDate`, discloses stale events wording)
 * - `eventsStatus?`: `'ok' | 'empty' | 'unavailable'`
 * - `extraMissingNotes?`: `string[]` (appended deduplicated to Block 9)
 *
 * Output (`FixedMarketNote`):
 * - `{ schemaVersion: 1, kind: 'morning' | 'closing', dataDate: string, complianceMode: 'retail' | 'insider', blocks: FixedMarketNoteBlock[] }`
 * - Block order:
 *   1. `summary` (`type: 'summary'`)
 *   2. `stats` (`type: 'stats'`, 3 items via `src/lib/dayValuation.js`: dayPnl, unrealizedPnl, marketValue + coverage)
 *   3. `holdings-stale` (`type: 'callout'`, emitted only when stale >= `HOLDINGS_STALE_CALENDAR_DAYS`)
 *   4. `top-movers` (`type: 'table' | 'notice'`, top 6 by `|dayPnl|`)
 *   5. `chips-flips` (`type: 'table' | 'notice'`)
 *   6. `valuation-outliers` (`type: 'table' | 'notice'`)
 *   7. `news` (`type: 'links' | 'notice'`, max 5, clean tier, http(s) only, deduped, recent, title matches name)
 *   8. `events` (`type: 'list'`)
 *   9. `missing` (`type: 'list'`)
 */
import { roundReturnPctForDisplay } from './holdingMath.js'
import { formatAsOfMonthDay } from './asOfPresentation.js'
import { buildFixedCalendarEvents } from './calendarFixedEvents.js'
import { formatTaipeiDate, formatTaipeiMonthDayClock, normalizeTradingDayKey } from './datetime.js'
import {
  calculateChangePctFromPriceAndChange,
  calculateChangePctFromPriceAndPrevClose,
  calculateHoldingDayPnl,
  formatQuoteCoverage,
  isCashHolding,
  summarizeDayValuation,
  tagDayQuotes,
} from './dayValuation.js'
import { countTradingDaysBetween, resolveLastTradingDayKey } from './market.js'
import { ETF_CODE_RE, isSkippedClosePriceInstrument } from './instrumentTypes.js'
import { formatMeetingChangeNotice } from './meetingChangeNotice.js'
import { getRelatedStockCode, normalizeNewsDedupeLink } from './newsItemContract.js'
import { countChangeDirections } from './dailyPnlAggregate.js'
import { isInvalidQtyLike } from './holdingDisplayMetrics.js'
import {
  parseFormattedNumber,
  roundDecimal,
  roundForSignedDisplay,
  toNullableNumber,
} from './numericUtils.js'

export const FIXED_MARKET_NOTE_SCHEMA_VERSION = 1

/**
 * 14 calendar days (~10 trading days / 2 weeks): catches forgotten trade updates
 * without nagging buy-and-hold portfolios that trade infrequently.
 */
export const HOLDINGS_STALE_CALENDAR_DAYS = 14

/**
 * `collect-news` (18:00) and `collect-daily-events` (16:10) run on trading days
 * (`scripts/cron/schedule.mjs`). Both morning (08:30 next trading day) and
 * closing (22:35 same trading day) run after those collectors finish, so 1
 * trading day behind `expectedDataDate` is already stale.
 */
export const SOURCE_STALE_TRADING_DAYS = 1

const EVENT_IMPACT_LABELS = Object.freeze({
  high: '高影響',
  medium: '中影響',
  low: '低影響',
})

export const TOP_MOVERS_LIMIT = 6
export const NEWS_ITEMS_LIMIT = 5

const MS_PER_DAY = 86_400_000
const LOW_CONFIDENCE_LEVELS = new Set(['low', 'none', 'insufficient'])
const UNUSABLE_CHIP_STATUSES = new Set(['fetch_failed', 'failed', 'error'])
const MACRO_EVENT_CATALYSTS = new Set(['macro', 'market'])
const STOCK_NAME_SUFFIX_RE = /(?:-KY|-DR|\*)+$/iu
const CALENDAR_YEAR_RE = /(?:19|20)\d{2}(?:\s*(?:年|Q[1-4]|H[12])|[-/]\d{1,2})/giu
const MACRO_QUANTITY_RE =
  /(?<!\d)\d+(?:,\d{3})*(?:\.\d+)?\s*(?:[億兆萬]?(?:美元|美金|日圓|歐元|元|點|人)|[億兆萬]|%)(?!\p{Script=Han})/gu
const STOCK_CODE_IN_TITLE_RE = /(?<!\d)\d{4,6}[A-Z]?(?!\d)/u
const ETF_TYPE_RE = /\betf\b|指數型基金/iu
const WARRANT_TYPE_RE = /權證|warrant/i
const WARRANT_CODE_RE = /^[0-9]{5,6}[A-Z0-9]?$/i

/**
 * @typedef {'morning' | 'closing'} FixedMarketNoteKind
 * @typedef {'retail' | 'insider'} FixedMarketNoteComplianceMode
 * @typedef {{ label: string, align?: 'left' | 'right' }} FixedTableColumn
 * @typedef {{ emphasis: string, text?: string }} FixedEmphasisCell
 * @typedef {string | FixedEmphasisCell} FixedTableCell
 * @typedef {{
 *   key: 'dayPnl' | 'unrealizedPnl' | 'marketValue',
 *   label: string,
 *   value: string,
 *   rawValue: number | null,
 *   note: string,
 *   rawPct: number | null,
 *   tone: 'positive' | 'negative' | 'neutral',
 * }} FixedStatItem
 * @typedef {{ code: string, stockName: string, title: string, url: string, source: string, dateMd?: string }} FixedNewsLinkItem
 * @typedef {
 *   | { id: string, type: 'summary', text: string }
 *   | { id: string, type: 'stats', coverage: string, items: FixedStatItem[], footnote?: string }
 *   | { id: string, type: 'callout', tone: 'warn' | 'info', title: string, text: string, lastChangedDate: string, thresholdDays: number }
 *   | { id: string, type: 'notice', title: string, text: string }
 *   | { id: string, type: 'table', title: string, columns: Array<string | FixedTableColumn>, rows: FixedTableCell[][], emptyText: string }
 *   | { id: string, type: 'links', title: string, items: FixedNewsLinkItem[], emptyText: string }
 *   | { id: string, type: 'list', title: string, items: string[], emptyText?: string }
 * } FixedMarketNoteBlock
 * @typedef {{
 *   schemaVersion: number,
 *   kind: FixedMarketNoteKind,
 *   dataDate: string,
 *   complianceMode: FixedMarketNoteComplianceMode,
 *   blocks: FixedMarketNoteBlock[],
 * }} FixedMarketNote
 */

/**
 * @param {unknown} note
 * @returns {note is FixedMarketNote}
 */
export function isFixedMarketNote(note) {
  if (!note || typeof note !== 'object' || Array.isArray(note)) return false
  const record = /** @type {Record<string, unknown>} */ (note)
  return (
    typeof record.schemaVersion === 'number' &&
    Number.isInteger(record.schemaVersion) &&
    Array.isArray(record.blocks) &&
    record.blocks.length > 0
  )
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isSafeHttpUrl(value) {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * @param {unknown} holding
 * @returns {boolean}
 */
function isWarrantHolding(holding) {
  if (!holding || typeof holding !== 'object') return false
  const row = /** @type {Record<string, unknown>} */ (holding)
  const typeText = [row.type, row.kind, row.assetType, row.instrumentType, row.category]
    .map((v) => String(v || '').trim())
    .filter(Boolean)
    .join(' ')
  if (WARRANT_TYPE_RE.test(typeText)) return true
  const code = String(row.code || '').trim()
  return WARRANT_CODE_RE.test(code) && code.length >= 6 && /^0[3-8]/.test(code)
}

/**
 * @param {unknown} holding
 * @returns {boolean}
 */
export function isEtfHolding(holding) {
  if (!holding || typeof holding !== 'object') return false
  const row = /** @type {Record<string, unknown>} */ (holding)
  const typeText = [row.type, row.kind, row.assetType, row.instrumentType, row.category]
    .map((v) => String(v || '').trim())
    .filter(Boolean)
    .join(' ')
  if (ETF_TYPE_RE.test(typeText)) return true
  const code = String(row.code || '').trim()
  return ETF_CODE_RE.test(code)
}

/**
 * Whether a held position is expected to have a nightly close price (excludes
 * cash, warrants, index, bonds; includes stocks and ETFs).
 *
 * @param {unknown} holding
 * @returns {boolean}
 */
export function isCloseEligibleHolding(holding) {
  if (!holding || typeof holding !== 'object') return false
  const row = /** @type {Record<string, unknown>} */ (holding)
  if (isInvalidQtyLike(row)) return false
  const qty = parseFormattedNumber(row.qty)
  if (qty == null || qty <= 0) return false
  if (isCashHolding(row)) return false
  if (isSkippedClosePriceInstrument(row)) return false
  const code = String(row.code || '').trim()
  if (!code || isWarrantHolding(row)) return false
  return true
}

/**
 * Whether a held position is expected to have nightly chips data (same as
 * `isCloseEligibleHolding`, minus ETFs since the chips collector skips ETFs).
 * Single source of truth shared by `buildFixedMarketNote` and
 * `evaluateFixedClosingCoverage`.
 *
 * @param {unknown} holding
 * @returns {boolean}
 */
export function isChipsEligibleHolding(holding) {
  return isCloseEligibleHolding(holding) && !isEtfHolding(holding)
}

/**
 * Return false for failed or incomplete chip rows so missing upstream data is
 * never misreported as a chip verdict flip.
 *
 * @param {unknown} entry
 * @returns {boolean}
 */
export function isUsableChipEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false
  const row = /** @type {Record<string, unknown>} */ (entry)
  const status = String(row.status || '')
    .trim()
    .toLowerCase()
  if (status && UNUSABLE_CHIP_STATUSES.has(status)) return false
  if ('inst' in row && row.inst === null) return false
  if ('margin' in row && row.margin === null) return false
  return Boolean(String(row.verdict || '').trim())
}

/**
 * Derive a stock-name substring token for matching news headlines without
 * colliding on common 2-character prefixes (e.g. 第一金 vs 第一季).
 *
 * @param {unknown} rawName
 * @returns {string}
 */
function resolveNewsMatchToken(rawName) {
  const cleaned = String(rawName || '')
    .trim()
    .replace(STOCK_NAME_SUFFIX_RE, '')
    .trim()
  if (!cleaned) return ''
  return cleaned.length <= 3 ? cleaned : cleaned.slice(0, 3)
}

/**
 * @param {Record<string, any>} event
 * @returns {boolean}
 */
function isNewsLikeEvent(event) {
  const eventType = String(event?.type || '')
    .trim()
    .toLowerCase()
  const recordType = String(event?.recordType || '')
    .trim()
    .toLowerCase()
  return eventType === 'news' || recordType === 'news'
}

/**
 * Static built-in calendar rows (holidays, FOMC anchors, filing deadlines) are
 * always present even when the event collector stopped running.
 * @param {any} event
 * @returns {boolean}
 */
function isBuiltInCalendarEvent(event) {
  const source = String(event?.source || '')
    .trim()
    .toLowerCase()
  return source === 'auto-calendar' || source === 'market-holidays'
}

/**
 * @param {string | null} earlierDate
 * @param {string | null} laterDate
 * @returns {number | null}
 */
function calendarDaysDiffUtc(earlierDate, laterDate) {
  const start = normalizeTradingDayKey(earlierDate)
  const end = normalizeTradingDayKey(laterDate)
  if (!start || !end) return null
  const startMs = Date.parse(`${start}T00:00:00Z`)
  const endMs = Date.parse(`${end}T00:00:00Z`)
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null
  return Math.round((endMs - startMs) / MS_PER_DAY)
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatInt(value) {
  return roundDecimal(value, 0)?.toLocaleString('en-US') ?? '—'
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatSignedInt(value) {
  const rounded = roundDecimal(value, 0)
  if (rounded == null) return '—'
  if (rounded > 0) return `+${rounded.toLocaleString('en-US')}`
  if (rounded < 0) return `-${Math.abs(rounded).toLocaleString('en-US')}`
  return '0'
}

/**
 * @param {unknown} value
 * @param {number} [digits=1]
 * @returns {string}
 */
function formatSignedPct(value, digits = 1) {
  const rounded = roundForSignedDisplay(value, digits)
  if (rounded == null) return '—'
  const sign = rounded > 0 ? '+' : ''
  return `${sign}${rounded.toFixed(digits)}%`
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatPrice(value) {
  const numeric = toNullableNumber(value)
  if (numeric == null) return '—'
  const fixed = numeric.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })
  return fixed
}

/**
 * @param {number | null} value
 * @returns {'positive' | 'negative' | 'neutral'}
 */
function resolveTone(value) {
  if (value == null || !Number.isFinite(value)) return 'neutral'
  if (value > 0) return 'positive'
  if (value < 0) return 'negative'
  return 'neutral'
}

/**
 * @param {Record<string, any> | null | undefined} closePrices
 * @param {string} effectiveCloseDate
 * @returns {{ marketDate: string, prices: Record<string, any> }}
 */
function buildPriceCache(closePrices, effectiveCloseDate) {
  /** @type {Record<string, any>} */
  const prices = {}
  if (!closePrices || typeof closePrices !== 'object' || Array.isArray(closePrices)) {
    return { marketDate: effectiveCloseDate, prices }
  }
  for (const [rawCode, rawRow] of Object.entries(closePrices)) {
    const code = String(rawCode || '').trim()
    if (!code || !rawRow || typeof rawRow !== 'object') continue
    const row = /** @type {Record<string, unknown>} */ (rawRow)
    const close = toNullableNumber(row.close ?? row.price)
    if (close == null || close <= 0) continue
    const rawPrev = toNullableNumber(row.previousClose ?? row.yesterday)
    const previousClose = rawPrev != null && rawPrev > 0 ? rawPrev : null
    const rawChange = previousClose != null ? close - previousClose : toNullableNumber(row.change)
    const changePct =
      previousClose != null
        ? calculateChangePctFromPriceAndPrevClose(close, previousClose)
        : toNullableNumber(row.changePct)
    const asOf = normalizeTradingDayKey(row.asOf) || effectiveCloseDate
    prices[code] = {
      price: close,
      yesterday: previousClose,
      change: rawChange,
      changePct,
      asOf,
    }
  }
  return { marketDate: effectiveCloseDate, prices }
}

const NEWS_OUTLET_SUFFIX_RE =
  /(?:日報|時報|新聞網|理財網|財經網|經濟網|財經|周刊|週刊|雙週刊|通訊社|電子報|雜誌|電視台|News|Times|Post|Daily|Today|Finance|Media|Journal|Weekly|TV)$/iu
const NEWS_OUTLET_NAME_RE =
  /^(?:鉅亨網|中央社|財訊|今周刊|商周|商業周刊|鏡週刊|遠見|天下|風傳媒|數位時代|科技新報|經理人|財報狗|玩股網|聚財網|CMoney|MoneyDJ|MoneyDJ理財網|Yahoo奇摩|Yahoo\s*奇摩股市|Yahoo\s*奇摩新聞|Yahoo\s*財經|Yahoo|Anue|Anue鉅亨|UDN|CTEE|CNA|ETtoday|TVBS|SETN|NOWnews|LINE\s*TODAY|Reuters|Bloomberg|CNBC|WSJ|Digitimes|Nikkei|FT|Financial\s*Times|經濟日報|工商時報|自由時報|聯合報|中國時報|中時|東森|三立|民視|非凡|壹蘋|太報|上報|新頭殼|匯流|華視|台視|公視)$/iu

/**
 * @param {string} tail
 * @param {unknown} rawSource
 * @returns {boolean}
 */
function isLikelyNewsOutletSuffix(tail, rawSource) {
  const candidate = String(tail || '').trim()
  if (!candidate) return false
  const candidateLower = candidate.toLowerCase()
  const rawSourceLower = String(rawSource || '')
    .trim()
    .toLowerCase()
  const cleanedSourceLower = cleanNewsSource(rawSource).toLowerCase()
  if (
    (cleanedSourceLower && candidateLower === cleanedSourceLower) ||
    (rawSourceLower && candidateLower === rawSourceLower)
  ) {
    return true
  }
  if (candidate.length < 2 || candidate.length > 24) return false
  if (/\d/u.test(candidate)) return false
  if (/[%％+$=<>]/u.test(candidate)) return false
  if (/[，。！？：；、（）()「」『』]/u.test(candidate)) return false
  const tokens = candidate.split(/\s+/).filter(Boolean)
  if (tokens.length > 3) return false
  return NEWS_OUTLET_NAME_RE.test(candidate) || NEWS_OUTLET_SUFFIX_RE.test(candidate)
}

/**
 * Strip a trailing Google News style `" - <outlet>"` suffix without touching
 * hyphens inside the headline itself (e.g. `Wi-Fi 7`, `50%-52%`).
 *
 * @param {unknown} rawTitle
 * @param {unknown} [rawSource='']
 * @returns {string}
 */
export function cleanNewsTitle(rawTitle, rawSource = '') {
  let title = String(rawTitle || '')
    .replace(/\s+-\s+上市櫃$/u, '')
    .trim()
  const match = title.match(/^(.*?)\s+-\s+([^-]+)$/u)
  if (match) {
    const head = match[1].trim()
    const tail = match[2].trim()
    if (head && isLikelyNewsOutletSuffix(tail, rawSource)) {
      title = head
    }
  }
  return title.replace(/\[|\]/g, '').trim()
}

/**
 * @param {unknown} rawSource
 * @returns {string}
 */
function cleanNewsSource(rawSource) {
  return String(rawSource || '')
    .replace(/^rss-/i, '')
    .trim()
}

/**
 * @param {Record<string, any>} item
 * @returns {number}
 */
function parseNewsTimestamp(item) {
  const raw = item?.publishedAt || item?.pubDate || ''
  if (typeof raw !== 'string' || !raw.trim()) return Number.NaN
  return Date.parse(raw.trim())
}

/**
 * @param {Record<string, any>} event
 * @returns {boolean}
 */
function isMacroEvent(event) {
  const labels = [event?.catalystType, event?.type, event?.eventType]
    .map((v) =>
      String(v || '')
        .trim()
        .toLowerCase()
    )
    .filter(Boolean)
  const source = String(event?.source || '')
    .trim()
    .toLowerCase()
  if (!labels.some((label) => MACRO_EVENT_CATALYSTS.has(label)) && source !== 'auto-calendar') {
    return false
  }
  const stocks = Array.isArray(event?.stocks) ? event.stocks : []
  const codes = Array.isArray(event?.codes) ? event.codes : []
  if (stocks.length > 0 || codes.length > 0) return false
  const cleanedTitle = String(event?.title || '')
    .replace(CALENDAR_YEAR_RE, '')
    .replace(MACRO_QUANTITY_RE, '')
  return !STOCK_CODE_IN_TITLE_RE.test(cleanedTitle)
}

/**
 * @param {string} dateKey YYYY-MM-DD
 * @param {number} offsetDays
 * @returns {string}
 */
function shiftIsoCalendarDay(dateKey, offsetDays) {
  const normalized = normalizeTradingDayKey(dateKey)
  if (!normalized) return ''
  const [y, m, d] = normalized.split('-').map(toNullableNumber)
  if (y == null || m == null || d == null) return ''
  const shifted = new Date(Date.UTC(y, m - 1, d + offsetDays))
  return shifted.toISOString().slice(0, 10)
}

/**
 * Extract normalized uppercase stock code from an event's `stocks`/`codes` entry
 * (e.g. `'2454'`, `'2454 聯發科'`, `{ code: '2454' }`).
 *
 * @param {unknown} entry
 * @returns {string}
 */
function extractEventStockCode(entry) {
  const raw =
    entry && typeof entry === 'object'
      ? String(
          /** @type {Record<string, unknown>} */ (entry).code ||
            /** @type {Record<string, unknown>} */ (entry).stockCode ||
            /** @type {Record<string, unknown>} */ (entry).ticker ||
            ''
        ).trim()
      : String(entry || '').trim()
  if (!raw) return ''
  const match = raw.match(/^([0-9A-Za-z]+)/)
  return match ? match[1].toUpperCase() : ''
}

/**
 * @param {Record<string, any>} event
 * @returns {string[]}
 */
function extractEventStockCodes(event) {
  const raw = [
    ...(Array.isArray(event?.stocks) ? event.stocks : []),
    ...(Array.isArray(event?.codes) ? event.codes : []),
  ]
  /** @type {string[]} */
  const codes = []
  for (const item of raw) {
    const code = extractEventStockCode(item)
    if (code) codes.push(code)
  }
  return codes
}

/**
 * @param {Record<string, any>} event
 * @returns {string}
 */
function formatEventLine(event) {
  const dateMd = formatAsOfMonthDay(event?.date || event?.eventDate || '')
  const title = String(event?.title || '').trim()
  if (!title) return ''
  const impactKey = String(event?.impact || '')
    .trim()
    .toLowerCase()
  const impactLabel = EVENT_IMPACT_LABELS[impactKey] || ''
  const alreadyStartsWithSameDate = Boolean(dateMd && title.startsWith(`${dateMd} `))
  const prefix = dateMd && !alreadyStartsWithSameDate ? `${dateMd} ` : ''
  const suffix = impactLabel ? `（${impactLabel}）` : ''
  const noticeText = formatMeetingChangeNotice(event?.meetingChangeNotice)
  return `${prefix}${title}${suffix}${noticeText ? `｜${noticeText}` : ''}`
}

const CORPORATE_ACTION_TYPES = new Set([
  'ex-dividend',
  'ex_dividend',
  'dividend',
  'capital-reduction',
  'capital_reduction',
  'split',
  'reverse-split',
  'par-value-change',
])

/**
 * Resolve the corporate action label for an event, or null if it is not a price-resetting action.
 * @param {Record<string, any>} event
 * @returns {'除權息' | '除息' | '除權' | '減資' | '反分割' | '分割' | '變更面額' | null}
 */
function resolveCorporateActionKind(event) {
  const title = String(event?.title || '').trim()
  if (title.includes('旺季')) return null
  if (title.includes('變更面額')) return '變更面額'
  if (title.includes('除權息')) return '除權息'
  if (title.includes('除息')) return '除息'
  if (title.includes('除權')) return '除權'
  if (title.includes('減資')) return '減資'
  if (title.includes('反分割')) return '反分割'
  if (title.includes('分割')) return '分割'
  const subType = String(event?.eventSubType || '')
    .trim()
    .toLowerCase()
  if (subType === 'par-value-change') return '變更面額'
  if (subType === 'capital-reduction') return '減資'
  if (subType === 'etf-split') return '分割'
  const typeTokens = [event?.type, event?.eventType, event?.catalystType]
    .map((v) =>
      String(v || '')
        .trim()
        .toLowerCase()
    )
    .filter(Boolean)
  if (typeTokens.some((t) => t === 'par-value-change')) return '變更面額'
  if (typeTokens.some((t) => t === 'capital-reduction' || t === 'capital_reduction')) return '減資'
  if (typeTokens.some((t) => t === 'reverse-split')) return '反分割'
  if (typeTokens.some((t) => t === 'split')) return '分割'
  if (typeTokens.some((t) => CORPORATE_ACTION_TYPES.has(t))) return '除權息'
  return null
}

/**
 * Build Block 9 notes for held stocks with corporate actions on `dataDate`.
 * Kept as a small standalone helper so a future task can replace it with
 * reference-price-adjusted PnL math cleanly.
 *
 * @param {{
 *   events?: Array<Record<string, any>> | null,
 *   holdings?: Array<Record<string, any>> | null,
 *   dataDate?: string | null,
 *   isInsider?: boolean,
 * }} params
 * @returns {string[]}
 */
export function buildSameDayCorporateActionNotes({
  events = [],
  holdings = [],
  dataDate = '',
  isInsider = false,
} = {}) {
  const normalizedDataDate = normalizeTradingDayKey(dataDate)
  if (!normalizedDataDate || !Array.isArray(events) || events.length === 0) return []
  const dataMd = formatAsOfMonthDay(normalizedDataDate) || normalizedDataDate
  /** @type {Map<string, string>} */
  const heldNameByCode = new Map()
  for (const row of Array.isArray(holdings) ? holdings : []) {
    if (!row || typeof row !== 'object') continue
    const qty = toNullableNumber(row.qty)
    if (qty == null || qty <= 0 || isCashHolding(row)) continue
    const code = String(row.code || '')
      .trim()
      .toUpperCase()
    if (!code) continue
    const name = String(row.name || code).trim() || code
    if (!heldNameByCode.has(code)) heldNameByCode.set(code, name)
  }
  if (heldNameByCode.size === 0) return []

  /** @type {Set<string>} */
  const seenKeys = new Set()
  /** @type {Array<{ code: string, name: string, kind: '除權息' | '除息' | '除權' | '減資' | '反分割' | '分割' | '變更面額' }>} */
  const matched = []
  for (const event of events) {
    if (!event || typeof event !== 'object') continue
    if (isNewsLikeEvent(event)) continue
    const eventDate = normalizeTradingDayKey(event.date || event.eventDate || event.trackingStart)
    if (eventDate !== normalizedDataDate) continue
    const actionKind = resolveCorporateActionKind(event)
    if (!actionKind) continue
    const eventCodes = extractEventStockCodes(event)
    for (const code of eventCodes) {
      const name = heldNameByCode.get(code)
      if (!name) continue
      const key = `${code}|${actionKind}`
      if (seenKeys.has(key)) continue
      seenKeys.add(key)
      matched.push({ code, name, kind: actionKind })
    }
  }
  if (matched.length === 0) return []

  if (isInsider) {
    /** @type {string[]} */
    const insiderNotes = []
    const kinds = new Set(matched.map((item) => item.kind))
    const hasDiv = kinds.has('除息')
    const hasRight = kinds.has('除權')
    const hasBoth = kinds.has('除權息') || (hasDiv && hasRight)
    if (hasBoth) {
      insiderNotes.push('有持股今天除權息，漲跌和損益是跟除權息前比的，股息和配股沒有加回。')
    } else if (hasDiv) {
      insiderNotes.push('有持股今天除權息，漲跌和損益是跟除息前比的，股息沒有加回。')
    } else if (hasRight) {
      insiderNotes.push('有持股今天除權息，漲跌和損益是跟除權前比的，配股沒有加回。')
    }
    if (kinds.has('減資')) {
      insiderNotes.push('有持股今天減資，漲跌和損益是跟減資前比的，沒有用減資參考價重算。')
    }
    if (kinds.has('變更面額')) {
      insiderNotes.push(
        '有持股今天變更面額，漲跌和損益是跟變更面額前比的，沒有用變更面額參考價重算。'
      )
    }
    if (kinds.has('反分割')) {
      insiderNotes.push('有持股今天反分割，漲跌和損益是跟反分割前比的，沒有用反分割參考價重算。')
    }
    if (kinds.has('分割')) {
      insiderNotes.push('有持股今天分割，漲跌和損益是跟分割前比的，沒有用分割參考價重算。')
    }
    return insiderNotes
  }

  matched.sort((a, b) => a.code.localeCompare(b.code) || a.kind.localeCompare(b.kind))
  return matched.map(({ name, kind }) => {
    if (kind === '除息') {
      return `${name}${dataMd} 除息，漲跌和損益是跟除息前比的，股息沒有加回。`
    }
    if (kind === '除權') {
      return `${name}${dataMd} 除權，漲跌和損益是跟除權前比的，配股沒有加回。`
    }
    if (kind === '除權息') {
      return `${name}${dataMd} 除權息，漲跌和損益是跟除權息前比的，股息和配股沒有加回。`
    }
    return `${name}${dataMd} ${kind}，漲跌和損益是跟${kind}前比的，沒有用${kind}參考價重算。`
  })
}

/**
 * Build a deterministic, fixed-format market note from pre-loaded data.
 *
 * @param {{
 *   kind: FixedMarketNoteKind,
 *   dataDate: string,
 *   targetDate?: string | null,
 *   closeDate?: string | null,
 *   expectedDataDate?: string | null,
 *   expectedCloseDate?: string | null,
 *   complianceMode?: FixedMarketNoteComplianceMode,
 *   holdings?: Array<Record<string, any>>,
 *   holdingsLastChangedDate?: string | null,
 *   holdingsLastChangedExact?: boolean,
 *   closePrices?: Record<string, any> | null,
 *   chips?: Record<string, any> | null,
 *   chipsDate?: string | null,
 *   previousChips?: Record<string, any> | null,
 *   previousChipsDate?: string | null,
 *   valuations?: Record<string, any> | null,
 *   newsItems?: Array<Record<string, any>> | null,
 *   newsCollectedDate?: string | null,
 *   newsCollectedAt?: string | null,
 *   events?: Array<Record<string, any>> | null,
 *   sameDayCorporateActions?: Array<Record<string, any>> | null,
 *   eventsGeneratedDate?: string | null,
 *   eventsStatus?: 'ok' | 'empty' | 'unavailable',
 *   eventsCoverage?: { failedSources?: string[], officialMissing?: boolean, conferencesChecked?: boolean } | null,
 *   extraMissingNotes?: string[],
 * }} input
 * @returns {FixedMarketNote}
 */
export function buildFixedMarketNote(input) {
  const kind = input?.kind === 'closing' ? 'closing' : 'morning'
  const complianceMode = input?.complianceMode === 'insider' ? 'insider' : 'retail'
  const isInsider = complianceMode === 'insider'
  const dataDate = normalizeTradingDayKey(input?.dataDate) || ''
  const closeDate = normalizeTradingDayKey(input?.closeDate) || dataDate
  const expectedCloseDate =
    normalizeTradingDayKey(input?.expectedCloseDate || input?.expectedDataDate) || ''
  const stalenessRefDate = expectedCloseDate || dataDate
  const stalenessRefMd = formatAsOfMonthDay(stalenessRefDate) || stalenessRefDate
  const sourceStaleThreshold = SOURCE_STALE_TRADING_DAYS
  const dataMd = formatAsOfMonthDay(dataDate) || dataDate || '日期不明'
  const closeMd = formatAsOfMonthDay(closeDate) || dataMd
  const expectedCloseMd = formatAsOfMonthDay(expectedCloseDate) || expectedCloseDate

  const rawHoldings = Array.isArray(input?.holdings) ? input.holdings : []
  const invalidQtyHoldings = rawHoldings.filter(isInvalidQtyLike)
  const heldHoldings = rawHoldings.filter((row) => {
    if (!row || typeof row !== 'object') return false
    if (isInvalidQtyLike(row)) return false
    const qty = parseFormattedNumber(row.qty)
    return qty != null && qty > 0
  })

  const hasCloseMap = Boolean(
    input?.closePrices &&
    typeof input.closePrices === 'object' &&
    !Array.isArray(input.closePrices) &&
    Object.keys(input.closePrices).length > 0
  )
  const priceCache = buildPriceCache(input?.closePrices, closeDate)
  const closeIsWalkback = Boolean(
    hasCloseMap && expectedCloseDate && closeDate && closeDate < expectedCloseDate
  )
  const taggedRows = tagDayQuotes(heldHoldings, priceCache)
  // Invalid quantities still belong in valuation coverage, but not in quote or chip counts.
  const valuation = summarizeDayValuation([...taggedRows, ...invalidQtyHoldings])

  const quotableRows = taggedRows.filter((row) => !isCashHolding(row))
  const chipsEligibleRows = quotableRows.filter(isChipsEligibleHolding)
  const quotedRows = quotableRows.filter((row) => row.dayQuote?.current === true)
  const {
    upCount,
    downCount,
    flatCount,
    missingCount: missingChangeCount,
  } = countChangeDirections(quotedRows, (row) => row.dayQuote?.change, { dedupeByCode: true })

  const hasChips = Boolean(
    input?.chips &&
    typeof input.chips === 'object' &&
    !Array.isArray(input.chips) &&
    Object.keys(input.chips).length > 0
  )
  const hasPreviousChips = Boolean(
    input?.previousChips &&
    typeof input.previousChips === 'object' &&
    !Array.isArray(input.previousChips) &&
    Object.keys(input.previousChips).length > 0
  )
  const chipsMap = hasChips ? /** @type {Record<string, any>} */ (input.chips) : null
  const prevChipsMap = hasPreviousChips
    ? /** @type {Record<string, any>} */ (input.previousChips)
    : null
  const chipsDate = normalizeTradingDayKey(input?.chipsDate)
  const chipsMd = formatAsOfMonthDay(chipsDate) || dataMd
  const expectedPrevChipsDate = chipsDate
    ? resolveLastTradingDayKey(shiftIsoCalendarDay(chipsDate, -1))
    : ''
  const expectedPrevChipsMd = formatAsOfMonthDay(expectedPrevChipsDate) || expectedPrevChipsDate
  const previousChipsDate = normalizeTradingDayKey(input?.previousChipsDate)
  const previousChipsMd = formatAsOfMonthDay(previousChipsDate) || previousChipsDate
  const prevChipsIsStale = Boolean(
    hasPreviousChips &&
    previousChipsDate &&
    expectedPrevChipsDate &&
    previousChipsDate < expectedPrevChipsDate
  )

  const chipsDateIsStale = Boolean(
    hasChips && chipsDate && stalenessRefDate && chipsDate < stalenessRefDate
  )
  const hasValuations = Boolean(
    input?.valuations &&
    typeof input.valuations === 'object' &&
    !Array.isArray(input.valuations) &&
    Object.keys(input.valuations).length > 0
  )
  const valuationsMap = hasValuations ? /** @type {Record<string, any>} */ (input.valuations) : null
  const newsItems = Array.isArray(input?.newsItems) ? input.newsItems : null
  const hasNewsCollectedField = Boolean(
    input && 'newsCollectedDate' in input && input.newsCollectedDate !== undefined
  )
  const rawNewsCollectedAt =
    typeof input?.newsCollectedAt === 'string' ? input.newsCollectedAt.trim() : ''
  const parsedNewsCollectedAtMs = rawNewsCollectedAt ? Date.parse(rawNewsCollectedAt) : Number.NaN
  const newsCollectedClock = Number.isFinite(parsedNewsCollectedAtMs)
    ? formatTaipeiMonthDayClock(rawNewsCollectedAt)
    : ''
  const newsCollectedDate =
    normalizeTradingDayKey(input?.newsCollectedDate) ||
    (Number.isFinite(parsedNewsCollectedAtMs)
      ? formatTaipeiDate(new Date(parsedNewsCollectedAtMs))
      : null) ||
    null
  const newsDateUnknown = Boolean(newsItems && hasNewsCollectedField && !newsCollectedDate)
  const newsCollectedMd = formatAsOfMonthDay(newsCollectedDate) || newsCollectedDate
  const newsCutoffLabel = newsCollectedClock || newsCollectedMd || ''
  const newsLagDays =
    newsCollectedDate && stalenessRefDate
      ? countTradingDaysBetween(newsCollectedDate, stalenessRefDate)
      : null
  const newsIsStale = Boolean(
    newsItems && newsCollectedDate && newsLagDays != null && newsLagDays >= sourceStaleThreshold
  )

  const rawEventsList = Array.isArray(input?.events) ? input.events : []
  const heldCodeSet = new Set(
    heldHoldings
      .map((row) =>
        String(row.code || '')
          .trim()
          .toUpperCase()
      )
      .filter(Boolean)
  )
  const eventsList = rawEventsList.filter((event) => {
    if (!event || typeof event !== 'object') return false
    if (isNewsLikeEvent(event)) return false
    if (kind === 'closing' && dataDate) {
      const eventDate = normalizeTradingDayKey(event.date || event.eventDate || event.trackingStart)
      if (eventDate && eventDate <= dataDate) return false
    }
    const eventCodes = extractEventStockCodes(event)
    if (eventCodes.length > 0 && !eventCodes.some((code) => heldCodeSet.has(code))) {
      return false
    }
    return true
  })
  const eventsStatus = input?.eventsStatus || (eventsList.length > 0 ? 'ok' : 'empty')
  const hasEventsGeneratedField = Boolean(
    input && 'eventsGeneratedDate' in input && input.eventsGeneratedDate !== undefined
  )
  const eventsGeneratedDate = normalizeTradingDayKey(input?.eventsGeneratedDate) || null
  const eventsDateUnknown = Boolean(
    eventsStatus !== 'unavailable' && hasEventsGeneratedField && !eventsGeneratedDate
  )
  const eventsGeneratedMd = formatAsOfMonthDay(eventsGeneratedDate) || eventsGeneratedDate
  const eventsLagDays =
    eventsGeneratedDate && stalenessRefDate
      ? countTradingDaysBetween(eventsGeneratedDate, stalenessRefDate)
      : null
  const eventsIsStale = Boolean(
    eventsStatus !== 'unavailable' &&
    eventsGeneratedDate &&
    eventsLagDays != null &&
    eventsLagDays >= sourceStaleThreshold
  )
  const rawEventsCoverage =
    input?.eventsCoverage &&
    typeof input.eventsCoverage === 'object' &&
    !Array.isArray(input.eventsCoverage)
      ? /** @type {Record<string, any>} */ (input.eventsCoverage)
      : null
  const eventsOfficialMissing = rawEventsCoverage?.officialMissing === true
  if (eventsOfficialMissing && eventsStatus !== 'unavailable' && eventsList.length === 0) {
    const eventAnchor = normalizeTradingDayKey(input?.targetDate) || dataDate
    if (eventAnchor) {
      const rangeDays = 5
      const endDate = shiftIsoCalendarDay(eventAnchor, rangeDays)
      const builtIn = buildFixedCalendarEvents(eventAnchor, rangeDays).filter((event) => {
        const eventDate = normalizeTradingDayKey(
          event?.date || event?.eventDate || event?.trackingStart
        )
        if (!eventDate) return false
        const afterStart = kind === 'closing' ? eventDate > dataDate : eventDate >= eventAnchor
        return afterStart && (!endDate || eventDate <= endDate)
      })
      eventsList.push(...builtIn)
    }
  }
  const eventsFailedSources = Array.isArray(rawEventsCoverage?.failedSources)
    ? rawEventsCoverage.failedSources.map((s) => String(s || '').trim()).filter(Boolean)
    : []
  const eventsHasFailedSources = eventsFailedSources.length > 0
  const eventsConferencesUnchecked = Boolean(
    rawEventsCoverage && rawEventsCoverage.conferencesChecked === false
  )
  const eventsMeetingsFromNews = rawEventsCoverage?.meetingsFromNews === true
  const eventsMeetingNewsFailedCount = Math.max(
    0,
    Math.trunc(toNullableNumber(rawEventsCoverage?.meetingNewsFailedCount) ?? 0)
  )

  const coverage = formatQuoteCoverage(valuation.quotedCount, valuation.quotableCount)

  // Prepare top movers and matched news BEFORE Block 1 so summary only cites
  // news when at least one article was actually included.
  const movers = quotedRows
    .filter((row) => row.dayQuote?.change != null && row.dayQuote?.price != null)
    .map((row) => {
      const code = String(row.code || '').trim()
      const name = String(row.name || code).trim()
      const qty = parseFormattedNumber(row.qty) ?? 0
      const close = row.dayQuote.price
      const change = row.dayQuote.change
      const changePct = calculateChangePctFromPriceAndChange(close, change)
      const dayPnl = calculateHoldingDayPnl(change, qty) ?? 0
      const rawChip = chipsMap?.[code]
      const chip = isUsableChipEntry(rawChip) ? rawChip : null
      return {
        code,
        name,
        close,
        changePct,
        dayPnl,
        verdict: String(chip?.verdict || '').trim() || null,
        reason: String(chip?.reason || '').trim() || '',
      }
    })
    .sort((left, right) => {
      const diff = Math.abs(right.dayPnl) - Math.abs(left.dayPnl)
      if (diff !== 0) return diff
      return left.code.localeCompare(right.code)
    })
    .slice(0, TOP_MOVERS_LIMIT)

  /** @type {FixedNewsLinkItem[]} */
  const selectedNews = []
  if (!isInsider && newsItems && dataDate) {
    const cutoffMs = Date.parse(`${dataDate}T00:00:00+08:00`) - MS_PER_DAY
    const seenLinks = new Set()
    /** @type {Map<string, string>} */
    const nameByCode = new Map()
    for (const row of quotableRows) {
      const code = String(row.code || '').trim()
      const name = String(row.name || '').trim()
      if (code && name && !nameByCode.has(code)) nameByCode.set(code, name)
    }
    const orderedCodes = [
      ...movers.map((m) => m.code),
      ...quotableRows
        .map((row) => String(row.code || '').trim())
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b)),
    ]
    const triedCodes = new Set()
    for (const code of orderedCodes) {
      if (selectedNews.length >= NEWS_ITEMS_LIMIT) break
      if (triedCodes.has(code)) continue
      triedCodes.add(code)
      const stockName = nameByCode.get(code) || ''
      const matchToken = resolveNewsMatchToken(stockName)
      if (!matchToken) continue

      for (const item of newsItems) {
        if (!item || typeof item !== 'object') continue
        if (item.qualityTier !== 'clean') continue
        const publishedMs = parseNewsTimestamp(item)
        if (!Number.isFinite(publishedMs) || publishedMs < cutoffMs) continue
        if (!isSafeHttpUrl(item.link)) continue
        const dedupeKey = normalizeNewsDedupeLink(item.normalizedLink || item.link)
        if (!dedupeKey || seenLinks.has(dedupeKey)) continue
        const related = Array.isArray(item.relatedStocks)
          ? item.relatedStocks.map(getRelatedStockCode)
          : []
        if (!related.includes(code.toUpperCase())) continue
        const rawTitle = String(item.title || '')
        if (!rawTitle.includes(matchToken)) continue

        const cleanedTitle = cleanNewsTitle(rawTitle, item.source) || rawTitle.trim()
        const dateMd = formatAsOfMonthDay(formatTaipeiDate(new Date(publishedMs))) || ''
        seenLinks.add(dedupeKey)
        selectedNews.push({
          code,
          stockName,
          title: cleanedTitle,
          url: item.link.trim(),
          source: cleanNewsSource(item.source),
          ...(dateMd ? { dateMd } : {}),
        })
        break
      }
    }
  }

  /** @type {FixedMarketNoteBlock[]} */
  const blocks = []

  // Block 1: one-sentence summary
  const sourceParts = []
  if (hasCloseMap) sourceParts.push(`${closeMd} 收盤`)
  if (hasChips && chipsEligibleRows.length > 0) {
    const sameDayChipsLabel = kind === 'closing' ? '盤後籌碼' : '當晚籌碼'
    sourceParts.push(
      chipsDate && (chipsDate !== closeDate || closeIsWalkback || chipsDateIsStale)
        ? `${chipsMd} 籌碼`
        : sameDayChipsLabel
    )
  }
  if (!isInsider && selectedNews.length > 0) {
    sourceParts.push(newsIsStale ? `${newsCollectedMd} 新聞` : '新聞')
  }

  let summaryText = ''
  if (valuation.quotableCount === 0) {
    summaryText = '目前沒有需要報價的持倉。沒有用 AI。'
  } else if (valuation.quotedCount === 0) {
    summaryText = `0/${valuation.quotableCount} 檔有報價。沒有用 AI。`
  } else {
    const sourceSentence = sourceParts.length > 0 ? `用 ${sourceParts.join('、')}排出來的，` : ''
    const flatPart = flatCount > 0 ? `、${flatCount} 檔平盤` : ''
    const missingChangePart =
      missingChangeCount > 0 ? `，另有 ${missingChangeCount} 檔沒有漲跌資料` : ''
    summaryText = `${coverage}，${upCount} 檔漲、${downCount} 檔跌${flatPart}${missingChangePart}。${sourceSentence}沒有用 AI。`
  }
  blocks.push({ id: 'summary', type: 'summary', text: summaryText })

  // Block 2: three headline numbers matching Dashboard dayValuation.js
  const allLeftOutAreWarrants =
    valuation.leftOutCount > 0 && valuation.leftOut.every(isWarrantHolding)
  const statsFootnote =
    hasCloseMap && valuation.leftOutCount > 0
      ? allLeftOutAreWarrants
        ? `三個數字不含 ${valuation.leftOutCount} 檔權證，收盤檔沒有收權證，所以會跟首頁不同。`
        : `三個數字不含 ${valuation.leftOutCount} 檔沒有 ${closeMd} 收盤價的持股。`
      : ''
  const dayPnlLabel = kind === 'morning' && closeMd ? `${closeMd} 損益` : '當日損益'
  blocks.push({
    id: 'stats',
    type: 'stats',
    coverage,
    ...(statsFootnote ? { footnote: statsFootnote } : {}),
    items: [
      {
        key: 'dayPnl',
        label: dayPnlLabel,
        value: formatSignedInt(valuation.today.todayTotalPnl),
        rawValue: valuation.today.todayTotalPnl,
        note: formatSignedPct(valuation.today.todayRetPct, 2),
        rawPct: valuation.today.todayRetPct,
        tone: resolveTone(valuation.today.todayTotalPnl),
      },
      {
        key: 'unrealizedPnl',
        label: '未實現損益',
        value: formatSignedInt(valuation.totalPnl),
        rawValue: valuation.totalPnl,
        note: formatSignedPct(roundReturnPctForDisplay(valuation.totalRetPct, 1), 1),
        rawPct: valuation.totalRetPct,
        tone: resolveTone(valuation.totalPnl),
      },
      {
        key: 'marketValue',
        label: '市值',
        value: formatInt(valuation.totalValue),
        rawValue: valuation.totalValue,
        note: coverage || '—',
        rawPct: null,
        tone: 'neutral',
      },
    ],
  })

  // Block 3: stale holdings reminder (only when >= HOLDINGS_STALE_CALENDAR_DAYS)
  const lastChangedDate = normalizeTradingDayKey(input?.holdingsLastChangedDate)
  const staleDays = calendarDaysDiffUtc(lastChangedDate, dataDate)
  if (lastChangedDate && staleDays != null && staleDays >= HOLDINGS_STALE_CALENDAR_DAYS) {
    const lastChangedMd = formatAsOfMonthDay(lastChangedDate) || lastChangedDate
    const exact = input?.holdingsLastChangedExact !== false
    blocks.push({
      id: 'holdings-stale',
      type: 'callout',
      tone: 'warn',
      title: exact ? `持股清單停在 ${lastChangedMd}` : `持股清單至少自 ${lastChangedMd} 起未變動`,
      text: `上面的數字用的是 ${lastChangedMd} 之後就沒再變過的那 ${quotableRows.length} 檔。這段期間有進出的話，這頁數字會和實際持倉不同。`,
      lastChangedDate,
      thresholdDays: HOLDINGS_STALE_CALENDAR_DAYS,
    })
  }

  // Block 4: top 6 movers
  if (isInsider) {
    blocks.push({
      id: 'top-movers',
      type: 'notice',
      title: '影響最大的六檔',
      text: '這個組合只看合計，不列個股明細。',
    })
  } else {
    blocks.push({
      id: 'top-movers',
      type: 'table',
      title: '影響最大的六檔',
      columns: [
        '股票',
        { label: '收盤', align: 'right' },
        { label: '漲跌', align: 'right' },
        { label: '當日損益', align: 'right' },
        '籌碼',
      ],
      rows: movers.map((row) => [
        row.name,
        formatPrice(row.close),
        formatSignedPct(row.changePct, 1),
        formatSignedInt(row.dayPnl),
        row.verdict ? { emphasis: row.verdict, text: row.reason } : '沒有資料',
      ]),
      emptyText: '沒有可用報價。',
    })
  }

  // Block 5: chips verdict flips vs previous trading day
  if (isInsider) {
    blocks.push({
      id: 'chips-flips',
      type: 'notice',
      title: '籌碼跟前一天不一樣的',
      text: '這個組合只看合計，不列個股籌碼變化。',
    })
  } else {
    const flips = [...quotableRows]
      .filter(isChipsEligibleHolding)
      .sort((a, b) => String(a.code || '').localeCompare(String(b.code || '')))
      .map((row) => {
        const code = String(row.code || '').trim()
        const name = String(row.name || code).trim()
        const cur = chipsMap?.[code]
        const prev = prevChipsMap?.[code]
        if (!isUsableChipEntry(cur) || !isUsableChipEntry(prev)) return null
        const curVerdict = String(cur.verdict).trim()
        const prevVerdict = String(prev.verdict).trim()
        if (curVerdict === prevVerdict) return null
        return [
          name,
          prevVerdict,
          { emphasis: curVerdict, text: '' },
          String(cur?.reason || '').trim(),
        ]
      })
      .filter((row) => row !== null)
    const prevColLabel =
      (prevChipsIsStale || chipsDateIsStale) && previousChipsMd ? previousChipsMd : '前一天'
    const curColLabel = chipsDateIsStale && chipsMd ? chipsMd : '現在'
    const incompleteChipsCount = chipsEligibleRows.filter((row) => {
      const code = String(row.code || '').trim()
      return !isUsableChipEntry(chipsMap?.[code]) || !isUsableChipEntry(prevChipsMap?.[code])
    }).length
    const unchangedChipsCount = chipsEligibleRows.length - incompleteChipsCount
    blocks.push({
      id: 'chips-flips',
      type: 'table',
      title: '籌碼跟前一天不一樣的',
      columns: ['股票', prevColLabel, curColLabel, '原因'],
      rows: /** @type {FixedTableCell[][]} */ (flips),
      emptyText:
        chipsEligibleRows.length === 0
          ? '沒有。'
          : !chipsMap || !prevChipsMap
            ? '缺少籌碼資料，無法比對。'
            : incompleteChipsCount > 0
              ? unchangedChipsCount > 0
                ? `${unchangedChipsCount} 檔沒變，${incompleteChipsCount} 檔前後兩天的籌碼不齊，無法比對。`
                : `${incompleteChipsCount} 檔前後兩天的籌碼不齊，無法比對。`
              : '沒有。',
    })
  }

  // Block 6: prices outside historical PER band (exclude low confidence)
  if (isInsider) {
    blocks.push({
      id: 'valuation-outliers',
      type: 'notice',
      title: '價格跑出自己歷史本益比區間的',
      text: '這個組合只看合計，不列個股估值區間。',
    })
  } else {
    const above = []
    const below = []
    for (const row of quotedRows) {
      if (isWarrantHolding(row) || isEtfHolding(row)) continue
      const code = String(row.code || '').trim()
      const name = String(row.name || code).trim()
      const close = row.dayQuote?.price
      const val = valuationsMap?.[code]
      if (close == null || !(close > 0) || !val || typeof val !== 'object') continue
      const confidence = String(val.confidence || '')
        .trim()
        .toLowerCase()
      if (!confidence || LOW_CONFIDENCE_LEVELS.has(confidence)) continue
      const lower = toNullableNumber(val.lowerBound)
      const upper = toNullableNumber(val.upperBound)
      if (upper != null && upper > 0 && close > upper) {
        above.push({ code, name, close, lower, upper, ratio: close / upper })
      } else if (lower != null && lower > 0 && close < lower) {
        below.push({ code, name, close, lower, upper, ratio: close / lower })
      }
    }
    above.sort((a, b) => b.ratio - a.ratio || a.code.localeCompare(b.code))
    below.sort((a, b) => a.ratio - b.ratio || a.code.localeCompare(b.code))
    const outlierRows = [
      ...above.map((r) => {
        const rawPct = (r.ratio - 1) * 100
        return [
          r.name,
          formatPrice(r.close),
          r.lower != null
            ? `${formatPrice(r.lower)} 到 ${formatPrice(r.upper)}`
            : `上緣 ${formatPrice(r.upper)}`,
          rawPct < 1 ? '高於上緣不到 1%' : `高於上緣 ${Math.round(rawPct)}%`,
        ]
      }),
      ...below.map((r) => {
        const rawPct = (1 - r.ratio) * 100
        return [
          r.name,
          formatPrice(r.close),
          r.upper != null
            ? `${formatPrice(r.lower)} 到 ${formatPrice(r.upper)}`
            : `下緣 ${formatPrice(r.lower)}`,
          rawPct < 1 ? '低於下緣不到 1%' : `低於下緣 ${Math.round(rawPct)}%`,
        ]
      }),
    ]
    blocks.push({
      id: 'valuation-outliers',
      type: 'table',
      title: '價格跑出自己歷史本益比區間的',
      columns: ['股票', { label: '收盤', align: 'right' }, '區間', '位置'],
      rows: outlierRows,
      emptyText: !valuationsMap ? '缺少估值資料，無法比對。' : '沒有。',
    })
  }

  // Block 7: holdings-related news (max 5, clean tier, recent, deduped, http(s) only)
  const newsBlockTitle = newsCutoffLabel
    ? `跟你持股有關的新聞（收到 ${newsCutoffLabel} 為止）`
    : '跟你持股有關的新聞'
  if (isInsider) {
    blocks.push({
      id: 'news',
      type: 'notice',
      title: '跟你持股有關的新聞',
      text: '這個組合只看合計，不列個股新聞。',
    })
  } else {
    blocks.push({
      id: 'news',
      type: 'links',
      title: newsBlockTitle,
      items: selectedNews,
      emptyText: !newsItems
        ? '缺少新聞資料。'
        : newsDateUnknown
          ? '新聞檔沒有收集日期，不確定是哪天的。'
          : newsIsStale
            ? `新聞只到 ${newsCollectedMd}。`
            : newsCutoffLabel
              ? `到 ${newsCutoffLabel} 為止沒有。`
              : '沒有。',
    })
  }

  // Block 8: upcoming events
  const eventsTitle = kind === 'closing' ? '接下來幾天的事件' : '今天和接下來幾天的事件'
  const visibleEvents = isInsider ? eventsList.filter(isMacroEvent) : eventsList
  const eventLines = visibleEvents.map(formatEventLine).filter(Boolean)
  const collectedEventLines = visibleEvents
    .filter((event) => !isBuiltInCalendarEvent(event))
    .map(formatEventLine)
    .filter(Boolean)
  blocks.push({
    id: 'events',
    type: 'list',
    title: eventsTitle,
    items: eventLines,
    emptyText:
      eventsStatus === 'unavailable'
        ? '無法取得事件資料。'
        : eventsDateUnknown
          ? '事件檔沒有產生日期，這幾天有沒有事件不知道。'
          : eventsIsStale
            ? `事件資料停在 ${eventsGeneratedMd}，這幾天有沒有事件不知道。`
            : eventsOfficialMissing
              ? '官方事件還沒收到，這幾天有沒有事件不知道。'
              : eventsHasFailedSources
                ? '有來源沒抓到，這幾天有沒有事件不知道。'
                : !isInsider && eventsMeetingNewsFailedCount > 0
                  ? '目前沒有查到事件。'
                  : isInsider
                    ? '沒有總經事件。'
                    : '沒有。',
  })

  // Block 9: explicit missing items
  /** @type {string[]} */
  const missingItems = []
  if (closeIsWalkback) {
    missingItems.push(`缺少 ${expectedCloseMd} 收盤價，改用 ${closeMd} 收盤。`)
  }
  if (heldHoldings.length === 0 && invalidQtyHoldings.length === 0) {
    missingItems.push('目前沒有持倉部位。')
  } else if (!hasCloseMap) {
    missingItems.push(`缺少 ${closeMd} 收盤價資料。`)
  } else if (valuation.leftOutCount > 0) {
    const allWarrants = valuation.leftOut.every(isWarrantHolding)
    const label = allWarrants ? '權證' : '持股'
    const leftOutNames = Array.from(
      new Set(
        valuation.leftOut.map((row) => String(row?.name || row?.code || '').trim()).filter(Boolean)
      )
    )
    const namesSuffix =
      !isInsider && leftOutNames.length > 0
        ? `：${leftOutNames.slice(0, 5).join('、')}${
            leftOutNames.length > 5 ? ` 等 ${leftOutNames.length} 檔` : ''
          }`
        : ''
    missingItems.push(
      `${valuation.leftOutCount} 檔${label}沒有 ${closeMd} 收盤價，沒算進損益和市值${namesSuffix}。`
    )
  }
  if (valuation.zeroCostCount > 0) {
    missingItems.push(`報酬率不含 ${valuation.zeroCostCount} 檔零成本持股。`)
  }
  if (valuation.missingCostCount > 0) {
    missingItems.push(`報酬率不含 ${valuation.missingCostCount} 檔成本未確認持股。`)
  }
  if (invalidQtyHoldings.length > 0) {
    const names = invalidQtyHoldings
      .map((row) => String(row?.name || row?.code || '').trim())
      .filter(Boolean)
      .slice(0, 5)
      .join('、')
    missingItems.push(
      `${invalidQtyHoldings.length} 檔持股股數無法判讀${!isInsider && names ? `（${names}）` : ''}，沒算進市值與損益。`
    )
  }
  const missingPrevCloseCount = Math.max(
    0,
    (valuation.quotedCount ?? 0) - (valuation.today?.coveredCount ?? 0)
  )
  if (hasCloseMap && missingPrevCloseCount > 0) {
    missingItems.push(`${missingPrevCloseCount} 檔沒有前一天收盤價，市值有算，當日損益沒算到。`)
  }
  if (
    input?.holdingsLastChangedExact === true &&
    lastChangedDate &&
    dataDate &&
    lastChangedDate === dataDate
  ) {
    missingItems.push(
      `持股清單 ${dataMd} 改過，當日損益是用改過的股數、從前一天收盤價算起，不是從你的買價。`
    )
  }
  const corporateActionNotes = buildSameDayCorporateActionNotes({
    events: [
      ...(Array.isArray(input?.sameDayCorporateActions) ? input.sameDayCorporateActions : []),
      ...rawEventsList,
    ],
    holdings: heldHoldings,
    dataDate,
    isInsider,
  })
  for (const noteText of corporateActionNotes) {
    if (!missingItems.includes(noteText)) missingItems.push(noteText)
  }

  if (chipsEligibleRows.length > 0) {
    if (!hasChips) {
      missingItems.push(`缺少 ${dataMd} 籌碼資料。`)
    } else {
      if (chipsDateIsStale) {
        missingItems.push(`缺少 ${stalenessRefMd} 籌碼資料，改用 ${chipsMd} 籌碼。`)
      }
      const missingChipsCount = chipsEligibleRows.filter(
        (row) => !isUsableChipEntry(chipsMap?.[String(row.code || '').trim()])
      ).length
      if (missingChipsCount > 0) {
        missingItems.push(`${missingChipsCount} 檔持股缺少 ${chipsMd} 籌碼資料。`)
      }
      if (!hasPreviousChips) {
        missingItems.push('缺少前一交易日籌碼資料，無法比對籌碼變化。')
      } else if (prevChipsIsStale) {
        missingItems.push(
          `前一個交易日（${expectedPrevChipsMd}）沒有籌碼，改跟 ${previousChipsMd} 比。`
        )
      }
    }

    if (!hasValuations) {
      missingItems.push('缺少歷史本益比估值資料。')
    } else {
      const usableValMissingCount = chipsEligibleRows.filter((row) => {
        const val = valuationsMap?.[String(row.code || '').trim()]
        if (!val || typeof val !== 'object') return true
        const confidence = String(val.confidence || '')
          .trim()
          .toLowerCase()
        return !confidence || LOW_CONFIDENCE_LEVELS.has(confidence)
      }).length
      if (usableValMissingCount > 0) {
        missingItems.push(`${usableValMissingCount} 檔持股缺少可用估值，未納入區間比對。`)
      }
    }
  }

  if (!newsItems) {
    missingItems.push('缺少新聞資料。')
  } else if (newsDateUnknown) {
    missingItems.push('新聞檔沒有收集日期，不確定是哪天的。')
  } else if (newsIsStale) {
    missingItems.push(`新聞只到 ${newsCollectedMd}。`)
  }

  if (eventsStatus === 'unavailable') {
    missingItems.push('無法取得事件資料。')
  } else if (eventsDateUnknown) {
    missingItems.push(
      collectedEventLines.length > 0
        ? '事件檔沒有產生日期，之後新增的可能沒列到。'
        : '事件檔沒有產生日期，這幾天有沒有事件不知道。'
    )
  } else if (eventsIsStale) {
    missingItems.push(
      collectedEventLines.length > 0
        ? `事件資料停在 ${eventsGeneratedMd}，之後新增的可能沒列到。`
        : `事件資料停在 ${eventsGeneratedMd}，這幾天有沒有事件不知道。`
    )
  } else if (eventLines.length === 0 && !eventsOfficialMissing && !eventsHasFailedSources) {
    if (isInsider) {
      missingItems.push(
        kind === 'closing' ? '接下來幾天沒有總經事件。' : '今天和接下來幾天沒有總經事件。'
      )
    } else if (eventsMeetingNewsFailedCount > 0) {
      missingItems.push('目前沒有查到事件。')
    } else {
      missingItems.push(kind === 'closing' ? '接下來幾天沒有事件。' : '今天和接下來幾天沒有事件。')
    }
  }

  if (eventsStatus !== 'unavailable') {
    if (eventsOfficialMissing) {
      missingItems.push('官方事件（除權息、CPI、央行、財政部）還沒收到，事件只有固定行事曆。')
    }
    if (eventsHasFailedSources) {
      missingItems.push(`事件有來源沒抓到：${eventsFailedSources.join('、')}，可能有漏。`)
    }
    if (!isInsider && eventsMeetingNewsFailedCount > 0) {
      missingItems.push(`有 ${eventsMeetingNewsFailedCount} 檔這次沒問到新聞，法說會可能漏。`)
    }
    if (eventsConferencesUnchecked) {
      missingItems.push(
        eventsMeetingsFromNews
          ? '法說會、股東會是從新聞標題找的，可能有漏。'
          : '法說會沒有自動查，這裡不會列。'
      )
    }
  }

  if (isInsider) {
    missingItems.push('這個組合只看合計，不列個股事件。')
  }

  if (kind === 'morning' && closeMd) {
    missingItems.push(`美股和台指期夜盤還沒接，所以這份只講到 ${closeMd} 收盤。`)
  }

  for (const extra of Array.isArray(input?.extraMissingNotes) ? input.extraMissingNotes : []) {
    const trimmed = String(extra || '').trim()
    if (trimmed && !missingItems.includes(trimmed)) {
      missingItems.push(trimmed)
    }
  }

  if (missingItems.length === 0) {
    missingItems.push('目前所需資料齊全。')
  }

  blocks.push({
    id: 'missing',
    type: 'list',
    title: '這份缺什麼',
    items: missingItems,
  })

  return {
    schemaVersion: FIXED_MARKET_NOTE_SCHEMA_VERSION,
    kind,
    dataDate,
    complianceMode,
    blocks,
  }
}

/**
 * Derive short headline & summary strings for list views and legacy snapshot envelopes.
 * @param {FixedMarketNote | null | undefined} note
 * @returns {{ headline: string, summary: string }}
 */
export function summarizeFixedMarketNote(note) {
  if (!isFixedMarketNote(note)) return { headline: '', summary: '' }
  const dataMd = formatAsOfMonthDay(note.dataDate) || note.dataDate || ''
  const kindLabel = note.kind === 'closing' ? '收盤分析' : '晨報'
  const headline = dataMd ? `${dataMd} ${kindLabel}（固定格式）` : `${kindLabel}（固定格式）`
  const summaryBlock = note.blocks.find((block) => block.type === 'summary')
  const summary = summaryBlock && 'text' in summaryBlock ? summaryBlock.text : ''
  return { headline, summary }
}

/**
 * @param {FixedTableCell} cell
 * @returns {string}
 */
function formatPlainCell(cell) {
  if (cell && typeof cell === 'object' && 'emphasis' in cell) {
    return cell.text ? `${cell.emphasis} ${cell.text}` : cell.emphasis
  }
  return String(cell ?? '')
}

/**
 * Render a fixed-format market note as plain text (for export / print / clipboard).
 * @param {FixedMarketNote | null | undefined} note
 * @param {{ title?: string }} [options]
 * @returns {string}
 */
export function renderFixedMarketNotePlainText(note, options = {}) {
  if (!isFixedMarketNote(note)) return ''
  const dataMd = formatAsOfMonthDay(note.dataDate) || note.dataDate || ''
  const kindLabel = note.kind === 'closing' ? '收盤分析' : '晨報'
  const title = options.title || (dataMd ? `${kindLabel} — 截至 ${dataMd}` : kindLabel)
  const lines = [title, '']

  for (const block of note.blocks) {
    if (block.type === 'summary') {
      lines.push(block.text, '')
      continue
    }
    if (block.type === 'stats') {
      lines.push('── 關鍵數字 ──')
      for (const item of block.items) {
        const noteText = item.note && item.note !== '—' ? `（${item.note}）` : ''
        lines.push(`${item.label}：${item.value}${noteText}`)
      }
      if (block.footnote) {
        lines.push(block.footnote)
      }
      lines.push('')
      continue
    }
    if (block.type === 'callout') {
      lines.push(`【${block.title}】`, block.text, '')
      continue
    }
    if (block.type === 'notice') {
      lines.push(`── ${block.title} ──`, block.text, '')
      continue
    }
    if (block.type === 'table') {
      lines.push(`── ${block.title} ──`)
      if (block.rows.length === 0) {
        lines.push(block.emptyText || '沒有。')
      } else {
        const headers = block.columns.map((col) => (typeof col === 'string' ? col : col.label))
        lines.push(headers.join(' | '))
        for (const row of block.rows) {
          lines.push(row.map(formatPlainCell).join(' | '))
        }
      }
      lines.push('')
      continue
    }
    if (block.type === 'links') {
      lines.push(`── ${block.title} ──`)
      if (block.items.length === 0) {
        lines.push(block.emptyText || '沒有。')
      } else {
        for (const item of block.items) {
          const sourceLabel = item.source ? `（${item.source}）` : ''
          const datePart = item.dateMd ? ` ${item.dateMd}` : ''
          const urlPart = isSafeHttpUrl(item.url) ? ` ${item.url}` : ''
          lines.push(`- ${item.stockName}：${item.title}${sourceLabel}${datePart}${urlPart}`)
        }
      }
      lines.push('')
      continue
    }
    if (block.type === 'list') {
      lines.push(`── ${block.title} ──`)
      if (block.items.length === 0) {
        lines.push(block.emptyText || '沒有。')
      } else {
        for (const item of block.items) {
          lines.push(`- ${item}`)
        }
      }
      lines.push('')
    }
  }

  return lines.join('\n').trimEnd()
}
