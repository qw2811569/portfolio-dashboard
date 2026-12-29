import {
  normalizeTradeAction,
  normalizeTradeDate,
  normalizeTradeNumber,
  normalizeTradeNumericText,
  normalizeTradeParseResult,
} from './tradeParseUtils.js'
import {
  LOT_HEADER_NOTE,
  LOT_QTY_WARNING,
  buildTradeColumns,
  hasRequiredColumns,
  isOrderOnlyHeader,
  looksLikeTradeTable,
  parseTradeCsv,
  parseTradeTableRow,
  withTradeDate,
} from './tradeCsvParser.js'
import { OFFICIAL_SECURITY_NAMES } from './securityNames.js'
import { readHeaderUnit } from './tradeTableHeader.js'
import { readTradeTextLine } from './tradeTextLine.js'
import { SCREENSHOT_PARSE_MESSAGES } from './tradeAiResponse.js'
import { API_ENDPOINTS } from './apiEndpoints.js'
import { todayStorageDate } from './datetime.js'

export { decodeTradeTextBuffer, parseTradeCsv, parseTradeCsvFile } from './tradeCsvParser.js'

function normalizeText(value) {
  return String(value || '').trim()
}

// SWEEP-40 R3: the 4-digit-TRAILING-year alternative must precede the truncating `\d{1,3}[/-]\d{1,2}[/-]
// \d{1,2}` one (same fix as tradeParseUtils' extract regex), so a pasted line like "13/4/2026 買 2330 …"
// yields the whole "13/4/2026" for normalizeTradeDate to parse (→ 2026/04/13) instead of it being dropped
// (leading date) or replaced by today's fallback (trailing date). normalizeTradeDate then handles the
// D/M-vs-M/D ambiguity + warning, so no Western date is ever mangled into a 19xx date here either.
const LINE_DATE_PATTERN =
  '(?:\\d{4}[/-]\\d{1,2}[/-]\\d{1,2}|\\d{1,2}[/-]\\d{1,2}[/-]\\d{4}|\\d{1,3}[/-]\\d{1,2}[/-]\\d{1,2}|\\d{8}|\\d{7}|\\d{1,2}[/-]\\d{1,2})'
// Inside a line only a slash date is safe to lift out: nothing else in a fill notice uses a slash,
// except a part of an order (1/3張).
const INNER_DATE_PATTERN =
  '(?:\\d{4}[/-]\\d{1,2}[/-]\\d{1,2}|\\d{1,2}\\/\\d{1,2}\\/\\d{4}|\\d{1,3}\\/\\d{1,2}\\/\\d{1,2}|\\d{1,2}\\/\\d{1,2})(?!\\d*\\s*(?:張|[千仟]?股))'
const DATE_LABEL = '(?:日期|時間|日)\\s*:?\\s*'
// Where a line keeps its date, best place first.
const DATE_PLACES = [
  `(?:成交|交易)${DATE_LABEL}(?<date>${LINE_DATE_PATTERN})(?![\\d./-])`,
  `^(?:${DATE_LABEL})?(?<date>${LINE_DATE_PATTERN})(?=\\s|$)`,
  `(?<=\\s)(?<date>${LINE_DATE_PATTERN})$`,
  `(?<![\\d./-])(?<date>${INNER_DATE_PATTERN})(?![\\d./-])`,
].map((source) => new RegExp(source))
// The day the money moves, or the list was printed, is not the day of the trade. The day of the order
// is, if nothing better is written.
const OTHER_DATE = new RegExp(
  `(?:交割|入帳|除權|除息|列印|印表|製表|查詢|下載|匯出)${DATE_LABEL}${LINE_DATE_PATTERN}`,
  'g'
)
const ORDER_DATE = new RegExp(`委託${DATE_LABEL}(${LINE_DATE_PATTERN})(?![\\d./-])`)

/** Lots turned into shares because the table or the file says so: worth saying, nothing to confirm. */
export const LOT_ISSUES = [LOT_HEADER_NOTE, LOT_QTY_WARNING]
export const MISSING_QTY_ISSUE = '讀不出股數，請補上'
export const MISSING_PRICE_ISSUE = '讀不出成交價，請補上'
const UNREAD_TEXT_ISSUE = '這行有沒讀懂的字，請核對股數和價格'
const ORDER_ONLY_ISSUE = '上面的表頭只有委託或未成交的數字，請補上成交股數和成交價兩欄'

// 1000000 at the end of a line is a quantity; 1150613 and 20260613 are dates.
function isRealDate(value) {
  if (!/^\d{7,8}$/.test(value)) return true
  return normalizeTradeDate(value, '1900/01/01') !== '1900/01/01'
}

// The raw date text is returned on purpose: normalizeTradeParseResult turns it into a real date and
// warns when it cannot, so an unreadable date is never replaced by today without a word.
function extractLineDate(rawLine) {
  let line = rawLine
    .replace(/(?:民國\s*)?(\d{2,4})年(\d{1,2})月(\d{1,2})日?/g, ' $1/$2/$3 ')
    .replace(/(\d{1,2})月(\d{1,2})日/g, ' $1/$2 ')
    // Two dots cannot be a number: 2026.12.22.
    .replace(/(?<![\d.])(\d{2,4})\.(\d{1,2})\.(\d{1,2})(?![\d.])/g, '$1/$2/$3')
    .replace(/\(\s*(?:星期|週|周|禮拜)?[一二三四五六日]\s*\)|(?:星期|禮拜)[一二三四五六日]/g, ' ')
    .replace(OTHER_DATE, ' ')
    .trim()
  const ordered = line.match(ORDER_DATE)
  // The word stays: a line that only speaks of the order is still refused.
  if (ordered) line = line.replace(ordered[0], ' 委託 ').trim()
  for (const place of DATE_PLACES) {
    const match = line.match(place)
    if (!match || !isRealDate(match.groups.date)) continue
    const text = `${line.slice(0, match.index)} ${line.slice(match.index + match[0].length)}`
    return { text: normalizeText(text), date: match.groups.date, isOrderDate: false }
  }
  return { text: line, date: ordered?.[1] ?? '', isOrderDate: Boolean(ordered) }
}

// A date that stands alone (2026/12/22, 12/22 成交, 成交日期：12/22 共 2 筆) belongs to the lines under it.
function isDateLine({ text, date }) {
  return Boolean(date) && !/\d/.test(text.replace(/\d{1,2}:\d{2}(?::\d{2})?|\d+\s*筆/g, ''))
}

// 今天, 昨天, 星期二, and 12.22 or 1222 on a line of its own: a day, but not one that is read as a date.
const DAY_WORD = /[今昨前本][天日]|(?:星期|禮拜|週|周)[一二三四五六日天]/
const UNREAD_DAY =
  /^(?:(?:成交|交易)?(?:日期?|時間)?:?\s*)(?:0?[1-9]|1[0-2])(?:\.(?:0?[1-9]|[12]\d|3[01])|(?:0[1-9]|[12]\d|3[01]))\s*(?:成交|交易|明細)*:?$/

function namesUnreadDay(line, text) {
  return DAY_WORD.test(line) || UNREAD_DAY.test(text)
}

function describeMissing({ qty, price }) {
  if (qty == null) return MISSING_QTY_ISSUE
  if (price == null) return MISSING_PRICE_ISSUE
  return ''
}

function quoteLine(line) {
  return line.length > 40 ? `${line.slice(0, 40)}…` : line
}

function describeRefusal(line, sourceIndex, reason) {
  const issue = `第 ${sourceIndex + 1} 行讀不出來，沒有列入：「${quoteLine(line)}」（${reason}）`
  return {
    trade: null,
    warning: { sourceRowId: `text-row-${sourceIndex + 1}`, sourceIndex, issues: [issue] },
  }
}

/** The trades of one line: usually one, or two when it holds two fills. */
function parseTradeLine({ line, text, date, sourceIndex }, options) {
  const read = readTradeTextLine(text, options)
  if (read.kind === 'ignored') return []
  if (read.kind === 'unreadable') return [describeRefusal(line, sourceIndex, read.reason)]
  const sourceRowId = `text-row-${sourceIndex + 1}`
  const first = describeTrade(read, { date, sourceIndex, sourceRowId })
  if (!read.secondFill) return [first]
  const second = { ...read, ...read.secondFill }
  return [first, describeTrade(second, { date, sourceIndex, sourceRowId: `${sourceRowId}-2` })]
}

function describeTrade(read, { date, sourceIndex, sourceRowId }) {
  const { qty, price, code, name } = read
  const issues = [
    describeMissing(read),
    ...read.notes,
    read.usedLotHeader ? LOT_HEADER_NOTE : '',
    // A second trade on the same line would otherwise vanish.
    read.hasUnreadNumber ? '這行還有沒讀到的數字，請確認有沒有漏掉成交' : '',
  ].filter(Boolean)
  if (read.hasUnreadText && issues.length === 0) issues.push(UNREAD_TEXT_ISSUE)
  const isComplete = qty != null && price != null
  return {
    trade: {
      sourceRowId,
      sourceIndex,
      action: read.action,
      code,
      name,
      qty,
      // Always in shares. Left blank when no unit was written, so the row gets asked about.
      qtyUnit: read.isUnitWritten ? 'shares' : '',
      price,
      fee: read.fee,
      tax: read.tax,
      statedAmount: read.statedAmount,
      otherCodes: read.otherCodes,
      date,
      time: read.time,
      ...(read.financing ? { financing: read.financing } : {}),
      // Low when anything is missing or left over: such a row is shown for the owner to complete, and
      // it must never read as a confident trade.
      confidence:
        read.needsActionConfirmation || !isComplete || read.hasUnreadText || issues.length > 0
          ? 'low'
          : 'medium',
      needsActionConfirmation: read.needsActionConfirmation,
    },
    warning: issues.length > 0 ? { sourceRowId, sourceIndex, code, name, issues } : null,
  }
}

// A line above the trades that only says the unit: （單位：張）. 張數 in a sentence does not say that the
// bare figures under it are lots.
function isLotNote(line) {
  return !/\d|股數/.test(line) && /\((?:張|[千仟]股)\)|單位:?\s*(?:張|[千仟]股)/.test(line)
}

// 數量 under a unit note is in lots; a column that names its own unit keeps it.
function withLotUnit({ row, columns }) {
  return row.map((name, index) =>
    columns.quantities.includes(index) && !readHeaderUnit(name).unit ? `${name}(張)` : name
  )
}

function splitCells(line) {
  return line
    .split(/[\s|]+/)
    .map((cell) => cell.trim())
    .filter(Boolean)
}

// The column names above a pasted table without tabs: 代號 名稱 買賣 價格 股數.
function readTextHeader(line) {
  if (/\d/.test(line)) return null
  // "(單位:張)" at the end of the names is a remark, not a column.
  const row = splitCells(line.replace(/\(單位:?\s*(?:張|[千仟]?股)\)\s*$/, ''))
  const columns = buildTradeColumns(row)
  if (hasRequiredColumns(columns)) return { row, columns, isOrderOnly: false }
  return isOrderOnlyHeader(row, columns) ? { row, columns, isOrderOnly: true } : null
}

// A row of that table has as many cells, with the code and the direction where the header puts them.
function isTableRow(cells, { row, columns }) {
  return (
    cells.length === row.length &&
    /\d{4}/.test(cells[columns.code]) &&
    (columns.action == null ||
      /[買賣]|^(?:buy|bought|sell|sold|[bs])$/i.test(cells[columns.action]))
  )
}

export function parseTradesFromText(
  text,
  {
    fallbackDate = todayStorageDate(),
    isKnownCode = (code) => OFFICIAL_SECURITY_NAMES.has(code),
  } = {}
) {
  if (looksLikeTradeTable(text)) {
    return parseTradeCsv(text, { fallbackDate })
  }

  // What the lines above say about the lines under them. A header and a unit note end at a blank
  // line; a date holds until the next date, or the next word for a day.
  let header = null
  let bareQtyIsLots = false
  let above = { date: '', isOrderDate: false }
  const readLine = (line, sourceIndex) => {
    if (!line) {
      header = null
      bareQtyIsLots = false
      return null
    }
    const dated = extractLineDate(line)
    if (isDateLine(dated)) {
      if (!dated.isOrderDate || !above.date) above = dated
      if (!/[買賣]/.test(dated.text)) return null
    } else if (dated.date ? dated.date !== above.date : namesUnreadDay(line, dated.text)) {
      above = { date: '', isOrderDate: false }
    }
    if (isLotNote(line)) bareQtyIsLots = true
    const nextHeader = readTextHeader(line)
    if (nextHeader) {
      header = nextHeader
      return null
    }

    if (header && /\d/.test(dated.text)) {
      const cells = splitCells(line)
      if (isTableRow(cells, header)) {
        if (header.isOrderOnly) return describeRefusal(line, sourceIndex, ORDER_ONLY_ISSUE)
        const rowWarnings = []
        const trade = parseTradeTableRow({
          record: { cells, sourceRowId: `text-row-${sourceIndex + 1}` },
          sourceIndex,
          columns: header.columns,
          headerRow: bareQtyIsLots ? withLotUnit(header) : header.row,
          rowWarnings,
        })
        return {
          trade: trade && { ...trade, date: trade.date || dated.date || above.date },
          warning: rowWarnings[0] ?? null,
        }
      }
      header = null
      bareQtyIsLots = false
    }
    return parseTradeLine(
      { line, text: dated.text, date: dated.date || above.date, sourceIndex },
      { bareQtyIsLots, isKnownCode }
    )
  }
  const results = normalizeText(normalizeTradeNumericText(text))
    .split(/\n|；|;/)
    .flatMap((line, sourceIndex) => readLine(line.trim(), sourceIndex) ?? [])
  const trades = results.map((result) => result.trade).filter(Boolean)
  const rowWarnings = results.map((result) => result.warning).filter(Boolean)
  const hasUnspecifiedAction = trades.some((trade) => trade.needsActionConfirmation)
  // Top-level confidence must never exceed the weakest row: a missing price, an unspecified action, OR
  // unconsumed trailing content each already marks its row low (see parseTradeLine). Mirror that here so
  // a consumer keying off parsed.confidence (the TradeWizard banner, assessTradeParseQuality) can never
  // read a flagged parse as medium while one of its rows is low.
  const hasLowConfidenceRow =
    trades.length < results.length || trades.some((trade) => trade.confidence === 'low')

  return normalizeTradeParseResult(
    {
      tradeDate: fallbackDate,
      trades: trades.map((trade) => withTradeDate(trade, fallbackDate)),
      rowWarnings,
      note: hasUnspecifiedAction
        ? '文字解析：部分交易未指定買進或賣出'
        : trades.length
          ? '文字解析'
          : rowWarnings.length
            ? ''
            : '未偵測到交易',
      confidence: trades.length && !hasLowConfidenceRow ? 'medium' : 'low',
    },
    fallbackDate
  )
}

export function buildManualTrade({ code, name, action, qty, price, tradeDate }) {
  const normalizedTradeDate = normalizeTradeDate(tradeDate, todayStorageDate())
  return normalizeTradeParseResult(
    {
      tradeDate: normalizedTradeDate,
      trades: [
        {
          sourceRowId: 'manual-row-1',
          sourceIndex: 0,
          code: normalizeText(code),
          name: normalizeText(name) || normalizeText(code),
          action: normalizeTradeAction(action),
          qty: normalizeTradeNumber(qty),
          qtyUnit: 'shares',
          price: normalizeTradeNumber(price),
          date: normalizedTradeDate,
        },
      ],
      note: '手動填單',
      confidence: 'high',
    },
    normalizedTradeDate
  )
}

/**
 * @param {File | null | undefined} file
 * @param {{ fallbackDate?: string, fetchImpl?: typeof fetch }} [options]
 */
export async function parseTradeScreenshot(file, { fallbackDate, fetchImpl = fetch } = {}) {
  if (!file) {
    return normalizeTradeParseResult({ tradeDate: fallbackDate, trades: [] }, fallbackDate)
  }

  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('讀取截圖失敗'))
    reader.onload = (event) => resolve(String(event.target?.result || ''))
    reader.readAsDataURL(file)
  })
  const [, base64 = ''] = dataUrl.split(',')
  const response = await fetchImpl(API_ENDPOINTS.PARSE, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      base64,
      mediaType: file.type || 'image/jpeg',
    }),
  })
  // An error page from a proxy is not JSON; the status still says what happened.
  const payload = await response.json().catch(() => null)
  if (!response.ok) {
    const code = String(payload?.code || '')
    throw Object.assign(new Error(payload?.detail || payload?.error || '解析失敗'), {
      status: response.status,
      code,
      // Only the documented reason codes carry their own copy; anything else keeps the generic one.
      publicMessage: SCREENSHOT_PARSE_MESSAGES[code] || '',
    })
  }
  return normalizeTradeParseResult(payload, fallbackDate)
}
