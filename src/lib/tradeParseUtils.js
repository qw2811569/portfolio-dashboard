import { toSlashDate } from './eventUtils.js'
// Phase 6.4 R14 (Codex R13 P1): hardened scalar parser for the OCR import
// boundary. The trade-capture pipeline (Number(String(value).replace(',', '')))
// pre-R14 accepted `[1200] → "1200" → 1200` (Array coerces via String()
// concatenation). Codex repro: a malformed OCR target update array reached
// the dossier via `useTradeCaptureRuntime → upsertTargetReport`.
import { parseFormattedNumber, toNullableNumber } from './numericUtils.js'
import { parseTargetReportDay } from './targetEligibility.js'
import { describeNotFilled, isNotFilledNote, isUnsureStatus } from './tradeFillStatus.js'
import { readHeaderUnit, readQuantityUnit } from './tradeTableHeader.js'
import { isUndoneTradeRow } from './portfolioListsMerge.js'

const DATE_FALLBACK_WARNING = '日期無法解析，已用今天'
const HOLDING_SKIPPED_WARNING = '庫存(非成交)已略過'
const TARGET_PRICE_INVALID_WARNING = '目標價異常已略過，請人工確認'
const CANONICAL_QTY_UNIT = 'shares'
const UNICODE_DECIMAL_DIGIT = /\p{Nd}/u

function unicodeDecimalDigitToAscii(char) {
  if (/^[0-9]$/.test(char)) return char
  const codePoint = char.codePointAt(0)
  if (codePoint == null) return char

  // Unicode decimal digits are allocated in contiguous groups of ten. Some
  // styled groups sit directly beside one another, so use the offset within
  // the whole Nd run modulo ten instead of maintaining a partial block list.
  let runStart = codePoint
  while (runStart > 0 && UNICODE_DECIMAL_DIGIT.test(String.fromCodePoint(runStart - 1))) {
    runStart -= 1
  }
  return String((codePoint - runStart) % 10)
}

/**
 * Normalize compatibility-width punctuation and every Unicode decimal digit
 * before a trade boundary attempts regex or Number coercion.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeTradeNumericText(value) {
  if (typeof value === 'symbol') return ''
  if (Array.isArray(value)) return ''
  if (typeof value === 'object' && value !== null) return ''

  return (
    String(value ?? '')
      .normalize('NFKC')
      .replace(/\p{Nd}/gu, unicodeDecimalDigitToAscii)
      .replace(/[\u066c]/g, ',')
      .replace(/[\u066b]/g, '.')
      .replace(/[−﹣‐‑‒–—]/g, '-')
      // US-broker sell conventions (IBKR/Schwab): accounting-negative (1,000) and
      // trailing-sign 1000- both mean a negative qty. Without this they parse to a
      // sentinel 0, get dropped by the qty<=0 gate, and the user sees a misleading
      // "欄位缺少" warning instead of a sell (Qwen 9a catch). Anchored so a mid-cell
      // paren/dash is untouched.
      .replace(/^\s*\(\s*([\d.,]+)\s*\)\s*$/, '-$1')
      .replace(/^\s*([\d.,]+)\s*-\s*$/, '-$1')
  )
}

export function parseOptionalTradeNumber(value) {
  const stripped = normalizeTradeNumericText(value)
    .replace(/,/g, '')
    .replace(/[股張元$]/g, '')
    .replace(/\s/g, '')
    .trim()
  return toNullableNumber(stripped)
}

/**
 * Parse manual trade qty (positive integer) and price (positive number) using
 * the shared formatted-number parser so thousand separators and fullwidth
 * digits work while unreadable strings are blocked with clear error copy.
 *
 * @param {{ qty?: unknown, price?: unknown }} input
 */
export function parseManualTradeNumericInputs({ qty, price } = {}) {
  const qtyRaw = String(qty ?? '').trim()
  const priceRaw = String(price ?? '').trim()
  const parsedQty = qtyRaw === '' ? null : parseFormattedNumber(qtyRaw)
  const parsedPrice = priceRaw === '' ? null : parseFormattedNumber(priceRaw)
  const qtyValid = parsedQty != null && Number.isInteger(parsedQty) && parsedQty > 0
  const priceValid = parsedPrice != null && parsedPrice > 0
  const qtyError =
    qtyRaw !== '' && !qtyValid ? '股數格式不正確，請輸入正整數（可含千分位逗號）' : ''
  const priceError =
    priceRaw !== '' && !priceValid ? '成交價格式不正確，請輸入大於 0 的數字（可含千分位逗號）' : ''
  return {
    qty: qtyValid ? parsedQty : null,
    price: priceValid ? parsedPrice : null,
    qtyValid,
    priceValid,
    qtyError,
    priceError,
    error: [qtyError, priceError].filter(Boolean).join('；'),
    valid: qtyValid && priceValid,
  }
}

/**
 * Parse a strict scalar trade number after Unicode/unit normalization.
 * Invalid or non-scalar values use the existing numeric sentinel `0`.
 *
 * @param {unknown} value
 * @returns {number}
 */
export function normalizeTradeNumber(value) {
  const normalized = parseOptionalTradeNumber(value)
  return normalized != null ? normalized : 0
}

function resolveSourceIndex(row, fallbackIndex) {
  return Number.isInteger(row?.sourceIndex) && row.sourceIndex >= 0
    ? row.sourceIndex
    : fallbackIndex
}

export function resolveTradeSourceRowId(row, fallbackIndex) {
  const sourceIndex = resolveSourceIndex(row, fallbackIndex)
  const explicit = String(row?.sourceRowId ?? row?.source_row_id ?? '').trim()
  return explicit || `source-row-${sourceIndex + 1}`
}

function isValidCalendarDate(year, month, day) {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < 1 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return false
  }

  const probe = new Date(Date.UTC(year, month - 1, day))
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  )
}

function canonicalSlashDate(year, month, day) {
  return `${String(year).padStart(4, '0')}/${String(month).padStart(2, '0')}/${String(day).padStart(2, '0')}`
}

function normalizeDateParts(year, month, day) {
  if (!isValidCalendarDate(year, month, day)) return null
  return canonicalSlashDate(year, month, day)
}

// A month and a day alone mean the latest such date that has already come.
function latestDateNotAfter(month, day, today) {
  const thisYear = toNullableNumber(today.slice(0, 4)) ?? 0
  // 2/29 comes back after four years, or eight around 2100.
  for (let year = thisYear; year >= thisYear - 8; year -= 1) {
    const date = normalizeDateParts(year, month, day)
    if (date && date <= today) return date
  }
  return null
}

// 26/12/22 is 2026 and 99/12/22 is 民國 99 (2010): whichever has already come. Neither: not a date.
function resolveShortYear(year, month, day, today) {
  const candidates = [2000 + year, 1911 + year].map((full) => normalizeDateParts(full, month, day))
  return candidates.find((date) => date && date >= '2000/01/01' && date <= today) ?? null
}

/** @param {unknown} value @param {string} today YYYY/MM/DD, what a date without a full year is read against */
function normalizeDateCandidate(value, today) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null
    return canonicalSlashDate(value.getFullYear(), value.getMonth() + 1, value.getDate())
  }

  const raw = normalizeTradeNumericText(value).trim()
  if (!raw) return null

  const fullYearMatch = raw.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/)
  if (fullYearMatch) {
    const year = Number(fullYearMatch[1])
    if (year < 1900) return null
    return normalizeDateParts(year, Number(fullYearMatch[2]), Number(fullYearMatch[3]))
  }

  // SWEEP-40: Western "D/M/YYYY" or "M/D/YYYY" (4-digit year LAST). M/D vs D/M is ambiguous, so only parse
  // when one field is unambiguously the day (> 12); otherwise return null and let the caller fall back +
  // raise DATE_FALLBACK_WARNING. Never guess silently — the old loose `extracted` regex used to truncate
  // "7/4/2026" to the substring "7/4/20" → ROC year 7 → "1918/04/20", persisted with NO warning.
  const trailingYearMatch = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/)
  if (trailingYearMatch) {
    const first = Number(trailingYearMatch[1])
    const second = Number(trailingYearMatch[2])
    const year = Number(trailingYearMatch[3])
    if (first > 12 && second >= 1 && second <= 12) {
      return normalizeDateParts(year, second, first) // first > 12 → it must be the day (D/M/YYYY)
    }
    if (second > 12 && first >= 1 && first <= 12) {
      return normalizeDateParts(year, first, second) // second > 12 → it must be the day (M/D/YYYY)
    }
    return null // both fields ≤ 12 (month/day indistinguishable) or invalid → fall back + warn, never guess
  }

  const rocYearMatch = raw.match(/^(\d{1,3})[/-](\d{1,2})[/-](\d{1,2})$/)
  if (rocYearMatch) {
    const rocYear = Number(rocYearMatch[1])
    const rocMonth = Number(rocYearMatch[2])
    const rocDay = Number(rocYearMatch[3])
    if (rocYearMatch[1].length < 3) {
      // One digit is a month or a day in some other order, never a year.
      return rocYearMatch[1].length === 2
        ? resolveShortYear(rocYear, rocMonth, rocDay, today)
        : null
    }
    if (rocYear >= 1 && rocYear <= 300) {
      return normalizeDateParts(rocYear + 1911, rocMonth, rocDay)
    }
  }

  const compactFullYear = raw.match(/^(\d{4})(\d{2})(\d{2})$/)
  if (compactFullYear) {
    return normalizeDateParts(
      Number(compactFullYear[1]),
      Number(compactFullYear[2]),
      Number(compactFullYear[3])
    )
  }

  const compactRocYear = raw.match(/^(\d{3})(\d{2})(\d{2})$/)
  if (compactRocYear) {
    const rocYear = Number(compactRocYear[1])
    if (rocYear >= 1 && rocYear <= 300) {
      return normalizeDateParts(
        rocYear + 1911,
        Number(compactRocYear[2]),
        Number(compactRocYear[3])
      )
    }
  }

  const monthDayMatch = raw.match(/^(\d{1,2})[/-](\d{1,2})$/)
  if (monthDayMatch) {
    return latestDateNotAfter(Number(monthDayMatch[1]), Number(monthDayMatch[2]), today)
  }

  // SWEEP-40 R2: extract an embedded date from noisy text (prefix/suffix/time). The 4-digit-TRAILING-year
  // alternative MUST come before the loose `\d{1,3}[/-]\d{1,2}[/-]\d{1,2}` one — otherwise "成交 7/4/2026"
  // gets its year truncated to the substring "7/4/20" and re-parsed as ROC 民國7年 → "1918/04/20". Grabbing
  // the whole "7/4/2026" instead re-enters normalizeDateCandidate through the anchored trailingYearMatch,
  // which parses it unambiguously or falls back with a warning — never a silent 19xx date.
  const extracted = raw.match(
    /(\d{4}[/-]\d{1,2}[/-]\d{1,2}|\d{1,2}[/-]\d{1,2}[/-]\d{4}|\d{1,3}[/-]\d{1,2}[/-]\d{1,2}|\b\d{8}\b|\b\d{7}\b|\b\d{1,2}[/-]\d{1,2}\b)/
  )
  if (extracted?.[1] && extracted[1] !== raw) {
    return normalizeDateCandidate(extracted[1], today)
  }

  const parsed = new Date(raw)
  if (!Number.isNaN(parsed.getTime())) {
    return canonicalSlashDate(parsed.getFullYear(), parsed.getMonth() + 1, parsed.getDate())
  }

  return null
}

function normalizeFallbackDate(fallbackDate = toSlashDate()) {
  const current = toSlashDate()
  return normalizeDateCandidate(fallbackDate, current) || current
}

function normalizeTradeDateInfo(value, fallbackDate = toSlashDate(), today = fallbackDate) {
  const fallback = normalizeFallbackDate(fallbackDate)
  const raw = String(value || '').trim()
  if (!raw) return { date: fallback, usedFallback: false }

  const normalized = normalizeDateCandidate(value, normalizeFallbackDate(today))
  if (normalized) return { date: normalized, usedFallback: false }

  return { date: fallback, usedFallback: true, warning: DATE_FALLBACK_WARNING }
}

export function normalizeTradeDate(value, fallbackDate = toSlashDate()) {
  return normalizeTradeDateInfo(value, fallbackDate).date
}

const PREFIX_MERIDIEM =
  '(上午|下午|早上|早晨|清晨|凌晨|中午|正午|午後|午后|傍晚|晚上|晚間|夜間|半夜|午夜|(?<![a-z])(?:a\\.?m\\.?|p\\.?m\\.?)(?![a-z]))'
const SUFFIX_MERIDIEM =
  '((?<![a-z])(?:a\\.?m\\.?|p\\.?m\\.?)(?![a-z])(?!\\s*\\d{1,2}:\\d{2}(?!\\s*(?:a\\.?m\\.?|p\\.?m\\.?)))|(?:上午|下午|午後|午后)(?!\\s*\\d{1,2}:\\d{2}))'
const RECOGNIZED_AM = /^(?:上午|a\.?m\.?)$/i
const RECOGNIZED_PM = /^(?:下午|p\.?m\.?)$/i

export const TRADE_TIME_REGEX_SOURCE = `(?:${PREFIX_MERIDIEM}\\s*)?(?<![\\d:])(\\d{1,2}):(\\d{2})(?::(\\d{2})(?:\\.(\\d+))?)?(?![\\d:])(?:\\s*${SUFFIX_MERIDIEM})?`

const TRADE_TIME_MATCH_RE = new RegExp(TRADE_TIME_REGEX_SOURCE, 'i')
const TRADE_TIME_EXACT_RE = new RegExp(`^${TRADE_TIME_REGEX_SOURCE}$`, 'i')
export const SHORT_SALE_REASON =
  '這筆是融券／借券，不會直接當一般買賣套用，請手動確認方向（選賣出會從現股扣，本系統不做融券部位計算）'
export const MARGIN_TRADE_RE = /融資|(?<![外投])資(?=[買賣])/

export function normalizeTradeFinancing(value) {
  const raw = String(value || '').trim()
  if (raw === '融券' || raw === '融資') return raw
  return ''
}

/**
 * Convert matched clock components (including optional 上午/下午/AM/PM) into a
 * normalized 24-hour HH:MM[:SS[.fff]] string, or '' when invalid/unrecognized.
 */
export function formatMatchedTradeClock(prefix, hourStr, minuteStr, secondStr, fracStr, suffix) {
  if (prefix && suffix) return ''
  const meridiem = String(prefix || suffix || '').trim()
  let hour = toNullableNumber(hourStr)
  const minute = toNullableNumber(minuteStr)
  const second = secondStr == null ? 0 : toNullableNumber(secondStr)
  if (hour == null || minute == null || second == null) return ''
  if (minute < 0 || minute > 59 || second < 0 || second > 59) return ''

  if (meridiem) {
    const isAm = RECOGNIZED_AM.test(meridiem)
    const isPm = RECOGNIZED_PM.test(meridiem)
    if (!isAm && !isPm) return ''
    if (hour < 1 || hour > 12) return ''
    if (isAm && hour === 12) hour = 0
    if (isPm && hour < 12) hour += 12
  } else if (hour < 0 || hour > 23) {
    return ''
  }

  const hhmm = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
  if (secondStr == null) return hhmm
  const ss = String(second).padStart(2, '0')
  return fracStr ? `${hhmm}:${ss}.${fracStr}` : `${hhmm}:${ss}`
}

/**
 * Normalize an exact wall-clock string (with optional 上午/下午/AM/PM) to 24-hour
 * HH:MM[:SS[.fff]], or '' when missing, invalid, or carrying an unrecognized meridiem.
 */
export function parseTradeClockTime(value) {
  const raw = normalizeTradeNumericText(value).trim()
  if (!raw) return ''
  const match = raw.match(TRADE_TIME_EXACT_RE)
  if (!match) return ''
  return formatMatchedTradeClock(match[1], match[2], match[3], match[4], match[5], match[6])
}

/** Extract and normalize the first wall-clock timestamp embedded in a cell or string. */
export function extractTradeTime(value) {
  const raw = normalizeTradeNumericText(value).trim()
  if (!raw) return ''
  const match = raw.match(TRADE_TIME_MATCH_RE)
  if (!match) return ''
  return formatMatchedTradeClock(match[1], match[2], match[3], match[4], match[5], match[6])
}

/** Return true when a cell contains only a time (including unrecognized meridiem + HH:MM). */
export function isTimeOnlyCell(value) {
  const raw = normalizeTradeNumericText(value).trim()
  if (!raw) return false
  return TRADE_TIME_EXACT_RE.test(raw)
}

function normalizeTradeTime(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  return parseTradeClockTime(raw)
}

// The kinds of an ordinary trade a broker prints in front of the verb. 融券 and 借券 are left out on
// purpose: a short sale does not reduce shares the owner holds, so the owner has to confirm it.
const ACTION_KIND = '(?:現股|零股|整股|盤中零股|盤後零股|盤後|定盤|融資|當沖|現沖|現|資|沖)?'
const BUY_ACTION = new RegExp(`^${ACTION_KIND}(?:買進|買入|買)$`)
const SELL_ACTION = new RegExp(`^${ACTION_KIND}(?:賣出|賣)$`)

export function classifyTradeAction(value) {
  const raw = String(value || '').trim()
  // NOTE: single-char S/B are intentionally NOT matched — they are ambiguous
  // across brokers (S could be "settled", B "balance"), so an ambiguous code
  // falls through to unknown → needsActionConfirmation (the user resolves it)
  // rather than risk silently mis-mapping it to a real buy/sell (Qwen Batch A #1).
  if (/^(sell|sold)$/i.test(raw) || SELL_ACTION.test(raw)) {
    return { action: '賣出', kind: 'trade', needsActionConfirmation: false }
  }
  if (/^(buy|bought)$/i.test(raw) || BUY_ACTION.test(raw)) {
    return { action: '買進', kind: 'trade', needsActionConfirmation: false }
  }
  if (/^(hold|持有|庫存)$/i.test(raw)) {
    return { action: '', kind: 'holding', needsActionConfirmation: false }
  }
  return { action: '', kind: 'unknown', needsActionConfirmation: true }
}

/** The direction of a row, where a negative quantity means a sale unless the row says it was a buy. */
export function readTradeDirection(value, signedQty) {
  const written = classifyTradeAction(value)
  if (!(signedQty < 0) || written.kind === 'holding') return written
  return written.action === '買進'
    ? { action: '', kind: 'unknown', needsActionConfirmation: true }
    : { action: '賣出', kind: 'trade', needsActionConfirmation: false }
}

export function normalizeTradeAction(value) {
  return classifyTradeAction(value).action
}

function normalizeTradeNumeric(value) {
  return normalizeTradeNumber(value)
}

// A share count or a price is a positive number or it is missing. 0 is not a reading: it used to stand
// in for "could not read this", which put rows of 0 shares at $0 on screen as if they were trades.
function normalizePositiveTradeNumber(value) {
  const number = normalizeTradeNumber(value)
  return number > 0 ? number : null
}

function normalizeConfidence(value) {
  if (value == null || value === '') return undefined
  return String(value).trim()
}

function pushRowWarning(rowWarnings, row, index, issue) {
  const sourceIndex = resolveSourceIndex(row, index)
  const sourceRowId = resolveTradeSourceRowId(row, sourceIndex)
  rowWarnings.push({
    index: sourceIndex,
    sourceIndex,
    sourceRowId,
    code: String(row?.code || row?.stock_code || row?.stockCode || row?.symbol || '').trim(),
    name: String(row?.name || row?.stock_name || row?.stockName || '').trim(),
    issues: [issue],
  })
}

function normalizeIncomingRowWarning(warning) {
  if (!warning || typeof warning !== 'object') return null
  const issues = Array.isArray(warning.issues)
    ? warning.issues.map((issue) => String(issue || '').trim()).filter(Boolean)
    : [String(warning.issue || '').trim()].filter(Boolean)
  if (!issues.length) return null
  const sourceIndex = Number.isInteger(warning.sourceIndex)
    ? warning.sourceIndex
    : Number.isInteger(warning.index)
      ? warning.index
      : null
  const sourceRowId = String(warning.sourceRowId || '').trim()
  const normalized = {
    index: sourceIndex,
    sourceIndex,
    sourceRowId,
    code: String(warning.code || '').trim(),
    name: String(warning.name || '').trim(),
    issues,
  }
  const errorCode = String(warning.errorCode || '').trim()
  if (errorCode) normalized.errorCode = errorCode
  return normalized
}

/**
 * Every reader (text, table, screenshot, manual form) passes through here, so this is where a row is
 * marked for what was not written: `qtyUnitAssumed` and `dateAssumed`. A reader that says nothing
 * about the unit gets the mark. A row may pass more than once (the server, then the browser), so a mark
 * that is already there stays: by then the unit and the date it is about have been filled in.
 */
function normalizeTradeRow(
  row,
  { fallbackDate, today, hasBatchDate },
  index,
  rowWarnings,
  options
) {
  if (!row || typeof row !== 'object') return null

  const sourceIndex = resolveSourceIndex(row, index)
  const sourceRowId = resolveTradeSourceRowId(row, sourceIndex)
  const code = String(row.code || row.stock_code || row.stockCode || row.symbol || '')
    .trim()
    .toUpperCase()
  const name = String(row.name || row.stock_name || row.stockName || '').trim()
  if (!code && !name) return null
  const notFilled = [row.status, row.note].find(isNotFilledNote)
  if (notFilled) {
    pushRowWarning(rowWarnings, row, index, describeNotFilled(notFilled))
    return null
  }
  if (isUnsureStatus(row.status)) {
    pushRowWarning(
      rowWarnings,
      row,
      index,
      `狀態寫著「${String(row.status).trim()}」，請確認已經成交`
    )
  }
  const shortContext = [
    row.action,
    row.side,
    row.direction,
    row.type,
    row.category,
    row.tradeType,
    row.note,
  ]
    .filter(Boolean)
    .join(' ')
  const isStandaloneShortKind = [row.type, row.category, row.tradeType].some(
    (field) => String(field ?? '').trim() === '券'
  )
  const isStandaloneMarginKind = [row.type, row.category, row.tradeType].some(
    (field) => String(field ?? '').trim() === '資'
  )
  const explicitFinancing = normalizeTradeFinancing(row.financing)
  const isShort =
    /融券|借券|券賣|券買/.test(shortContext) ||
    isStandaloneShortKind ||
    explicitFinancing === '融券'
  const isMargin =
    !isShort &&
    (MARGIN_TRADE_RE.test(shortContext) || isStandaloneMarginKind || explicitFinancing === '融資')
  const financing = isShort ? '融券' : isMargin ? '融資' : ''
  if (isShort) {
    const alreadyExplained = rowWarnings.some(
      (warning) =>
        warning?.sourceRowId === sourceRowId &&
        Array.isArray(warning?.issues) &&
        warning.issues.some((issue) => /融券|借券/.test(String(issue || '')))
    )
    if (!alreadyExplained) pushRowWarning(rowWarnings, row, index, SHORT_SALE_REASON)
  }
  const rawAction = row.action ?? row.side ?? row.direction
  if (options.missingActionIsHolding && !String(rawAction || '').trim()) {
    pushRowWarning(rowWarnings, row, index, HOLDING_SKIPPED_WARNING)
    return null
  }
  const rawQty = row.qty ?? row.quantity ?? row.shares ?? row.volume
  const rawUnit = row.qtyUnit ?? row.quantityUnit ?? row.quantity_unit ?? row.unit
  // "1張" with no unit field is still one lot: the unit is in the figure itself. A unit field may hold
  // the name of the column instead (張數).
  const writtenUnit =
    readQuantityUnit(normalizeTradeNumericText(rawQty)) ??
    readQuantityUnit(normalizeTradeNumericText(rawUnit)) ??
    readHeaderUnit(rawUnit).unit
  const signedQty = normalizeTradeNumeric(rawQty) * (writtenUnit === 'lots' ? 1000 : 1)
  const actionInfo = readTradeDirection(rawAction, signedQty)
  if (actionInfo.kind === 'holding') {
    pushRowWarning(rowWarnings, row, index, HOLDING_SKIPPED_WARNING)
    return null
  }

  const rawDate = row.date ?? row.tradeDate ?? row.trade_date ?? row.transactionDate
  const dateInfo = normalizeTradeDateInfo(rawDate, fallbackDate, today)
  if (dateInfo.usedFallback) {
    pushRowWarning(rowWarnings, row, index, DATE_FALLBACK_WARNING)
  }
  const isDateAssumed = Boolean(row.dateAssumed) || (!String(rawDate ?? '').trim() && !hasBatchDate)

  const amount = row.amount ?? row.value ?? row.total
  const fee = row.fee ?? row.commission
  const tax = row.tax ?? row.transactionTax

  return {
    sourceRowId,
    sourceIndex,
    action: isShort ? '' : actionInfo.action,
    code,
    name,
    qty: normalizePositiveTradeNumber(Math.abs(signedQty)),
    qtyUnit: CANONICAL_QTY_UNIT,
    price: normalizePositiveTradeNumber(row.price || row.close || row.currentPrice),
    amount: amount == null ? null : parseOptionalTradeNumber(amount),
    fee: fee == null ? null : parseOptionalTradeNumber(fee),
    tax: tax == null ? null : parseOptionalTradeNumber(tax),
    date: dateInfo.date,
    time: parseTradeClockTime(row.time ?? row.tradeTime ?? ''),
    ...(financing ? { financing } : {}),
    cost: row.cost != null ? normalizeTradeNumeric(row.cost ?? row.avgCost) : null,
    confidence: normalizeConfidence(row.confidence ?? row.conf),
    needsActionConfirmation:
      isShort || actionInfo.needsActionConfirmation || Boolean(row.needsActionConfirmation),
    ...(writtenUnit && !row.qtyUnitAssumed ? {} : { qtyUnitAssumed: true }),
    ...(isDateAssumed ? { dateAssumed: true } : {}),
    ...(toNullableNumber(row.statedAmount) != null ? { statedAmount: row.statedAmount } : {}),
    ...(Array.isArray(row.otherCodes) && row.otherCodes.length > 0
      ? { otherCodes: row.otherCodes.map(String) }
      : {}),
  }
}

function tradeDateSortKey(trade) {
  const raw = String(trade?.date ?? trade?.tradeDate ?? '').trim()
  if (!raw) return '9999/12/31'
  const dateInfo = normalizeTradeDateInfo(raw, '9999/12/31')
  return dateInfo.usedFallback ? '9999/12/31' : dateInfo.date
}

/**
 * Parse a wall-clock trade timestamp (HH:MM or HH:MM:SS[.fff]) into a
 * lexicographically sortable key, or null when missing or invalid.
 *
 * @param {unknown} value
 * @returns {string | null}
 */
export function parseTradeTimeSortKey(value) {
  const normalized = parseTradeClockTime(value)
  if (!normalized) return null
  const match = normalized.match(/^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/)
  if (!match) return null
  const second = match[3] || '00'
  const ms = (match[4] || '').slice(0, 3).padEnd(3, '0')
  return `${match[1]}:${match[2]}:${second}.${ms}`
}

function compareBySourceOrder(left, right) {
  if (left.sourceIndex !== right.sourceIndex) return left.sourceIndex - right.sourceIndex
  return left.inputIndex - right.inputIndex
}

function compareByTimeThenSource(left, right) {
  if (left.timeKey !== right.timeKey) return left.timeKey < right.timeKey ? -1 : 1
  return compareBySourceOrder(left, right)
}

/**
 * Stable chronological order for preview and apply. Within a date, rows are
 * sorted by time whenever every trade on that date (or every trade of the same
 * stock on that date) has a valid timestamp. Otherwise, source/paste order is
 * preserved so partial timestamps never invent an order.
 *
 * @param {unknown[]} trades
 * @returns {unknown[]}
 */
export function sortTradeDraftsChronologically(trades = []) {
  const annotated = (Array.isArray(trades) ? trades : []).map((trade, inputIndex) => ({
    trade,
    inputIndex,
    date: tradeDateSortKey(trade),
    timeKey: parseTradeTimeSortKey(trade?.time),
    code: String(trade?.code || '')
      .trim()
      .toUpperCase(),
    sourceIndex: resolveSourceIndex(trade, inputIndex),
  }))

  /** @type {Map<string, typeof annotated>} */
  const byDate = new Map()
  for (const item of annotated) {
    const group = byDate.get(item.date) ?? []
    group.push(item)
    byDate.set(item.date, group)
  }

  const sortedDates = Array.from(byDate.keys()).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const ordered = []

  for (const date of sortedDates) {
    const dayItems = byDate.get(date) ?? []
    if (dayItems.every((item) => item.timeKey != null)) {
      dayItems.sort(compareByTimeThenSource)
      ordered.push(...dayItems)
      continue
    }

    dayItems.sort(compareBySourceOrder)
    /** @type {Map<string, number[]>} */
    const codePositions = new Map()
    dayItems.forEach((item, idx) => {
      if (!item.code) return
      const positions = codePositions.get(item.code) ?? []
      positions.push(idx)
      codePositions.set(item.code, positions)
    })

    for (const positions of codePositions.values()) {
      if (positions.length < 2) continue
      const group = positions.map((pos) => dayItems[pos])
      if (group.every((item) => item.timeKey != null)) {
        group.sort(compareByTimeThenSource)
        positions.forEach((pos, idx) => {
          dayItems[pos] = group[idx]
        })
      }
    }

    ordered.push(...dayItems)
  }

  return ordered.map(({ trade }) => trade)
}

/**
 * Identify (date, code) groups that contain both buy and sell trades where at
 * least one trade lacks a valid timestamp, meaning pasted order determines the
 * running average cost and realized P&L.
 *
 * @param {unknown[]} trades
 * @returns {Array<{ date: string, code: string, name: string }>}
 */
export function findSameDayOrderAssumptions(trades = []) {
  /** @type {Map<string, { date: string, code: string, name: string, hasBuy: boolean, hasSell: boolean, hasMissingTime: boolean, buyTimeKeys: Set<string>, sellTimeKeys: Set<string> }>} */
  const groups = new Map()
  for (const trade of Array.isArray(trades) ? trades : []) {
    const code = String(trade?.code || '')
      .trim()
      .toUpperCase()
    const action = normalizeTradeAction(trade?.action)
    const qty = parseOptionalTradeNumber(trade?.qty)
    const price = parseOptionalTradeNumber(trade?.price)
    if (!code || (action !== '買進' && action !== '賣出')) continue
    if (qty == null || qty <= 0 || price == null || price <= 0) continue
    const date = tradeDateSortKey(trade)
    const key = `${date}|${code}`
    const current = groups.get(key) ?? {
      date,
      code,
      name: String(trade?.name || '').trim(),
      hasBuy: false,
      hasSell: false,
      hasMissingTime: false,
      buyTimeKeys: new Set(),
      sellTimeKeys: new Set(),
    }
    if (!current.name && trade?.name) current.name = String(trade.name).trim()
    const timeKey = parseTradeTimeSortKey(trade?.time)
    if (action === '買進') {
      current.hasBuy = true
      if (timeKey != null) current.buyTimeKeys.add(timeKey)
    }
    if (action === '賣出') {
      current.hasSell = true
      if (timeKey != null) current.sellTimeKeys.add(timeKey)
    }
    if (timeKey == null) current.hasMissingTime = true
    groups.set(key, current)
  }

  return Array.from(groups.values())
    .map((group) => {
      const hasTiedTime = Array.from(group.buyTimeKeys).some((k) => group.sellTimeKeys.has(k))
      if (!group.hasBuy || !group.hasSell || (!group.hasMissingTime && !hasTiedTime)) return null
      const reason =
        group.hasMissingTime && hasTiedTime
          ? 'mixed'
          : group.hasMissingTime
            ? 'missing-time'
            : 'tied-time'
      return { date: group.date, code: group.code, name: group.name, reason }
    })
    .filter(Boolean)
    .sort((a, b) =>
      a.date !== b.date
        ? a.date < b.date
          ? -1
          : 1
        : a.code < b.code
          ? -1
          : a.code > b.code
            ? 1
            : 0
    )
}

/**
 * Format a plain-language disclosure when same-day buy/sell order follows the
 * pasted order because timestamps are missing or tied.
 *
 * @param {Array<{ date: string, code: string, name?: string, reason?: string }>} assumptions
 * @returns {string}
 */
export function formatSameDayOrderNote(assumptions = []) {
  const list = Array.isArray(assumptions) ? assumptions : []
  if (list.length === 0) return ''
  const labels = list.map((item) => {
    const stock = item.name && item.name !== item.code ? `${item.code} ${item.name}` : item.code
    return `${stock} ${item.date}`
  })
  const hasMissing = list.some(
    (item) => !item.reason || item.reason === 'missing-time' || item.reason === 'mixed'
  )
  const hasTied = list.some((item) => item.reason === 'tied-time' || item.reason === 'mixed')
  const why =
    hasMissing && hasTied
      ? '因缺少成交時間或時間相同分不出先後'
      : hasTied
        ? '因成交時間相同分不出先後'
        : '因缺少成交時間'
  return `同一天有買也有賣（${labels.join('、')}），${why}，這批照貼上的順序算。`
}

function normalizeTargetPriceUpdate(update, invalidWarnings) {
  if (!update || typeof update !== 'object') return null
  const code = String(update.code || '').trim()
  const firm = String(update.firm || update.source || 'OCR').trim()
  const target = normalizeTradeNumeric(update.target ?? update.targetPrice)
  if (!code || !firm || !Number.isFinite(target)) return null
  if (target <= 0) {
    invalidWarnings?.push({
      code,
      firm,
      target,
      message: `${code} ${firm} 目標價 ${target.toLocaleString()} 元異常，請人工確認。`,
    })
    return null
  }

  // Keep original-document references, but never import an OCR-supplied owner attestation.
  const references = Object.fromEntries(
    [
      'sourceUrl',
      'reportUrl',
      'sourceDocumentId',
      'documentHash',
      'contentHash',
      'observationId',
      'evidence',
      'sourceQuote',
    ]
      .map((key) => [key, update[key] ?? update.provenance?.[key]])
      .filter(([, value]) => typeof value === 'string' && value.trim())
      .map(([key, value]) => [key, value.trim()])
  )
  return {
    code,
    firm,
    target,
    targetPrice: target,
    date: parseTargetReportDay(update.date),
    source: String(update.source || 'OCR').trim() || 'OCR',
    ...references,
    provenance: { evidenceKind: 'unknown', ingestionChannel: 'ocr' },
  }
}

export function normalizeTradeParseResult(raw, fallbackDate = toSlashDate()) {
  const batchDate = normalizeTradeDateInfo(raw?.tradeDate, fallbackDate)
  const tradeDate = batchDate.date
  const hasBatchDate = Boolean(String(raw?.tradeDate ?? '').trim()) && !batchDate.usedFallback
  const hasTrades = Array.isArray(raw?.trades)
  const hasTransactions = Array.isArray(raw?.transactions)
  const hasHoldings = Array.isArray(raw?.holdings)
  const rawTrades = hasTrades
    ? raw.trades
    : hasTransactions
      ? raw.transactions
      : hasHoldings
        ? raw.holdings
        : Array.isArray(raw?.data)
          ? raw.data
          : []
  const missingActionIsHolding = !hasTrades && !hasTransactions && hasHoldings
  const rowWarnings = Array.isArray(raw?.rowWarnings)
    ? raw.rowWarnings.map(normalizeIncomingRowWarning).filter(Boolean)
    : []
  const invalidTargetPriceWarnings = []
  const trades = Array.isArray(rawTrades)
    ? rawTrades
        .map((row, index) =>
          normalizeTradeRow(
            row,
            { fallbackDate: tradeDate, today: fallbackDate, hasBatchDate },
            index,
            rowWarnings,
            { missingActionIsHolding }
          )
        )
        .filter(Boolean)
    : []
  const skippedHoldingsCount = rowWarnings.filter((warning) =>
    warning.issues?.includes(HOLDING_SKIPPED_WARNING)
  ).length
  const targetPriceUpdates = [
    ...(Array.isArray(raw?.targetPriceUpdates) ? raw.targetPriceUpdates : []),
    ...(raw?.targetPrice && typeof raw.targetPrice === 'object' ? [raw.targetPrice] : []),
  ]
    .map((update) => normalizeTargetPriceUpdate(update, invalidTargetPriceWarnings))
    .filter(Boolean)

  const noteParts = [String(raw?.note || '').trim()]
  if (skippedHoldingsCount > 0) {
    noteParts.push(`${skippedHoldingsCount} 筆庫存(非成交)已略過`)
  }
  if (invalidTargetPriceWarnings.length > 0) {
    noteParts.push(`${invalidTargetPriceWarnings.length} 筆${TARGET_PRICE_INVALID_WARNING}`)
  }

  return {
    tradeDate,
    trades,
    targetPriceUpdates,
    targetPriceWarnings: invalidTargetPriceWarnings,
    rowWarnings,
    note: noteParts.filter(Boolean).join('；'),
    confidence: normalizeConfidence(raw?.confidence) ?? 'unknown',
  }
}

export function getTradeBatchMode(trades = []) {
  const actions = new Set(
    (Array.isArray(trades) ? trades : [])
      .map((trade) => String(trade?.action || '').trim())
      .filter(Boolean)
  )

  if (actions.size === 1) return Array.from(actions)[0]
  if (actions.size > 1) return '混合'
  return '買進'
}

export function buildTradeLogEntries({
  parsed,
  tradeDate = toSlashDate(),
  memoQuestions = [],
  memoAnswers = [],
  now = new Date(),
}) {
  const trades = sortTradeDraftsChronologically(Array.isArray(parsed?.trades) ? parsed.trades : [])

  // loggedAt stamps the wall-clock moment the batch was applied (UTC ISO),
  // distinct from `date`/`time` which carry the *trade* date/time. The
  // upload page's "最近一次上傳" surface groups entries by this stamp so a
  // screenshot補登 of last week's trades still reports "you uploaded today",
  // not the trade date. Every entry in one apply() shares the same `now`.
  const loggedAt = now.toISOString()

  return trades.map((trade, index) => {
    const parsedTime = normalizeTradeTime(trade.time)
    const entry = {
      id: Number(`${now.getTime()}${index}`),
      loggedAt,
      date: normalizeTradeDate(trade.date || tradeDate, tradeDate),
      time: parsedTime,
      ...(parsedTime ? { timeSource: 'explicit' } : {}),
      action: normalizeTradeAction(trade.action),
      code: String(trade.code || '').trim(),
      name: String(trade.name || '').trim(),
      qty: normalizeTradeNumeric(trade.qty),
      price: normalizeTradeNumeric(trade.price),
      qa: memoQuestions.map((question, questionIndex) => ({
        q: question,
        a: memoAnswers[questionIndex] || '',
      })),
    }
    const parsedFee = trade.fee != null ? parseOptionalTradeNumber(trade.fee) : null
    const parsedTax = trade.tax != null ? parseOptionalTradeNumber(trade.tax) : null
    if (parsedFee != null) entry.fee = parsedFee
    if (parsedTax != null) entry.tax = parsedTax
    if (trade.amount != null) entry.amount = normalizeTradeNumeric(trade.amount)
    const parsedFinancing = normalizeTradeFinancing(trade.financing)
    if (parsedFinancing) entry.financing = parsedFinancing
    // Set by `previewTradeApply` on every sale it applies. An entry without the key
    // predates the figure, and the log page reads that as 「沒有紀錄」.
    if (entry.action === '賣出' && trade.realized !== undefined) {
      entry.realized = toNullableNumber(trade.realized)
      if (trade.realizedCost != null) entry.realizedCost = toNullableNumber(trade.realizedCost)
      if (trade.realizedNote) entry.realizedNote = trade.realizedNote
    }
    return entry
  })
}

export function applyParsedTradesToHoldings({
  holdings = [],
  parsed,
  applyTradeEntryToHoldings,
  marketQuotes = null,
}) {
  const trades = sortTradeDraftsChronologically(Array.isArray(parsed?.trades) ? parsed.trades : [])
  return trades.reduce(
    (rows, trade) => applyTradeEntryToHoldings(rows, trade, marketQuotes),
    Array.isArray(holdings) ? holdings : []
  )
}

export function summarizeTradeBatch(parsed) {
  const trades = Array.isArray(parsed?.trades) ? parsed.trades : []
  const summary = trades.reduce(
    (acc, trade) => {
      const parsedAmount = parseOptionalTradeNumber(trade?.amount)
      const parsedQty = parseOptionalTradeNumber(trade?.qty)
      const parsedPrice = parseOptionalTradeNumber(trade?.price)
      // Shares or price <= 0 do not exist in real trades, and upstream parsers emit 0
      // when a field cannot be read; treating <= 0 as unreadable here is intentional so
      // unknown rows are never summed as 0.
      const notional =
        parsedAmount != null && parsedAmount > 0
          ? parsedAmount
          : parsedQty != null && parsedQty > 0 && parsedPrice != null && parsedPrice > 0
            ? parsedQty * parsedPrice
            : null
      if (trade.action === '賣出') acc.sellCount += 1
      if (trade.action === '買進') acc.buyCount += 1
      acc.tradeCount += 1
      if (notional == null) {
        acc.unknownNotionalCount += 1
      } else {
        acc.knownNotionalCount += 1
        acc.totalNotional += notional
      }
      if (trade.code) acc.codes.add(trade.code)
      return acc
    },
    {
      tradeCount: 0,
      buyCount: 0,
      sellCount: 0,
      totalNotional: 0,
      knownNotionalCount: 0,
      unknownNotionalCount: 0,
      codes: new Set(),
    }
  )

  return {
    tradeCount: summary.tradeCount,
    buyCount: summary.buyCount,
    sellCount: summary.sellCount,
    totalNotional:
      summary.tradeCount > 0 && summary.knownNotionalCount === 0 ? null : summary.totalNotional,
    unknownNotionalCount: summary.unknownNotionalCount,
    codes: Array.from(summary.codes),
    targetUpdateCount: Array.isArray(parsed?.targetPriceUpdates)
      ? parsed.targetPriceUpdates.length
      : 0,
  }
}

/**
 * Summarize the most recent upload batch from a (newest-first) trade log.
 *
 * The persisted trade log is `[...newEntries, ...previous]`, so `tradeLog[0]`
 * is the newest entry. We group the most-recent batch by shared `loggedAt`
 * (every entry from one apply() carries the same stamp). Legacy entries from
 * before loggedAt existed have no stamp → we fall back to the single top
 * entry so the surface still shows *something* honest rather than mislabeling
 * older trades as one batch.
 *
 * Read-only. Powers the upload page's "最近一次上傳" surface so a long gap
 * since the last upload is visible at a glance.
 *
 * @param {any[]} tradeLog
 * @returns {{
 *   hasUpload: boolean,
 *   loggedAt: string,
 *   dateLabel: string,
 *   entries: any[],
 *   tradeCount: number,
 *   buyCount: number,
 *   sellCount: number,
 *   codes: string[],
 * }}
 */
export function summarizeLastUpload(tradeLog) {
  const log = Array.isArray(tradeLog)
    ? tradeLog.filter((entry) => entry && !isUndoneTradeRow(entry))
    : []
  if (log.length === 0) {
    return {
      hasUpload: false,
      loggedAt: '',
      dateLabel: '',
      entries: [],
      tradeCount: 0,
      buyCount: 0,
      sellCount: 0,
      codes: [],
    }
  }

  // Select the newest batch by the MAX valid loggedAt rather than trusting
  // array order — snapshot/import restores call setTradeLog(snapshot.tradeLog)
  // without re-sorting, so log[0] is not guaranteed newest. A valid stamp is a
  // non-empty ISO string that Date.parse accepts; corrupt/non-string stamps
  // (e.g. an object that String()s to "[object Object]") are ignored so they
  // can't collide-group. ISO-Z strings sort lexicographically == chronologically.
  const isValidStamp = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value))
  let newestEntry = null
  let topLoggedAt = ''
  for (const entry of log) {
    const stamp = entry?.loggedAt
    if (isValidStamp(stamp) && stamp > topLoggedAt) {
      topLoggedAt = stamp
      newestEntry = entry
    }
  }
  // No valid stamp anywhere → legacy log: fall back to the first entry.
  const top = newestEntry || log[0]
  const batch = topLoggedAt ? log.filter((entry) => entry?.loggedAt === topLoggedAt) : [top]
  const batchSummary = summarizeTradeBatch({ trades: batch })

  return {
    hasUpload: true,
    loggedAt: topLoggedAt,
    dateLabel: String(top?.date || ''),
    entries: batch,
    tradeCount: batchSummary.tradeCount,
    buyCount: batchSummary.buyCount,
    sellCount: batchSummary.sellCount,
    codes: batchSummary.codes,
  }
}

export function assessTradeParseQuality(parsed) {
  const confidence = normalizeConfidence(parsed?.confidence) ?? 'unknown'
  const note = String(parsed?.note || '').trim()
  const trades = Array.isArray(parsed?.trades) ? parsed.trades : []
  const targetPriceWarnings = Array.isArray(parsed?.targetPriceWarnings)
    ? parsed.targetPriceWarnings
    : []
  const computedRowWarnings = trades
    .map((trade, index) => {
      const issues = []
      if (!String(trade.code || '').trim()) issues.push('代碼缺失')
      if (!String(trade.name || '').trim()) issues.push('名稱缺失')
      // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
      if ((Number(trade.qty) || 0) <= 0) issues.push('股數異常')
      // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
      if ((Number(trade.price) || 0) <= 0) issues.push('成交價異常')
      if (trade.needsActionConfirmation) issues.push('未指定動作')
      // A row flagged low-confidence with no field-level issue above means the line carried unconsumed
      // trailing content (a note, garbage, or a second same-line trade the parser could not take) — give
      // it a concrete manual-review warning instead of leaving only the generic low-confidence note.
      if (issues.length === 0 && normalizeConfidence(trade.confidence) === 'low') {
        issues.push('可能含未解析內容，請人工確認')
      }
      const sourceIndex = resolveSourceIndex(trade, index)
      return issues.length > 0
        ? {
            index: sourceIndex,
            sourceIndex,
            sourceRowId: resolveTradeSourceRowId(trade, sourceIndex),
            code: String(trade.code || '').trim(),
            name: String(trade.name || '').trim(),
            issues,
          }
        : null
    })
    .filter(Boolean)
  const explicitRowWarnings = Array.isArray(parsed?.rowWarnings) ? parsed.rowWarnings : []
  const rowWarnings = [...explicitRowWarnings, ...computedRowWarnings]

  const issues = []
  if (confidence === 'low') issues.push('模型自評為低信心，建議逐筆檢查。')
  if (confidence === 'medium') issues.push('模型自評為中等信心，建議至少核對代碼、股數與成交價。')
  if (note) issues.push(`模型備註：${note}`)
  if (rowWarnings.length > 0) issues.push(`有 ${rowWarnings.length} 筆交易欄位不完整或數值異常。`)
  if (targetPriceWarnings.length > 0) {
    issues.push(`有 ${targetPriceWarnings.length} 筆目標價異常，請人工確認。`)
  }

  return {
    confidence,
    note,
    rowWarnings,
    issues,
    needsManualReview: issues.length > 0,
  }
}
