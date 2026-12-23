import {
  normalizeTradeAction,
  normalizeTradeDate,
  normalizeTradeNumber,
  normalizeTradeNumericText,
  normalizeTradeParseResult,
} from './tradeParseUtils.js'
import { looksLikeTradeTable, parseTradeCsv } from './tradeCsvParser.js'
import { readTradeTextHeader, readTradeTextLine } from './tradeTextLine.js'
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
// Inside a line only a slash date is safe to lift out: nothing else in a fill notice uses a slash.
const INNER_DATE_PATTERN =
  /(?<![\d./-])(?:\d{4}[/-]\d{1,2}[/-]\d{1,2}|\d{1,2}\/\d{1,2}\/\d{4}|\d{1,3}\/\d{1,2}\/\d{1,2}|\d{1,2}\/\d{1,2})(?![\d./-])/
const LOT_ISSUE = '股數欄位疑似以張為單位，已乘以 1000，請確認'
const UNREAD_TEXT_ISSUE = '這行有沒讀懂的字，請核對股數和價格'

// 1000000 at the end of a line is a quantity; 1150613 and 20260613 are dates.
function isRealDate(value) {
  if (!/^\d{7,8}$/.test(value)) return true
  return normalizeTradeDate(value, '1900/01/01') !== '1900/01/01'
}

// The raw date text is returned on purpose: normalizeTradeParseResult turns it into a real date and
// warns when it cannot, so an unreadable date is never replaced by today without a word.
function extractLineDate(rawLine) {
  const line = rawLine
    .replace(/(\d{2,4})年(\d{1,2})月(\d{1,2})日?/g, ' $1/$2/$3 ')
    .replace(/(\d{1,2})月(\d{1,2})日/g, ' $1/$2 ')
    .trim()
  const startMatch = line.match(new RegExp(`^(${LINE_DATE_PATTERN})\\s+(.+)$`))
  if (startMatch && isRealDate(startMatch[1])) {
    return { text: normalizeText(startMatch[2]), date: startMatch[1] }
  }
  const endMatch = line.match(new RegExp(`^(.+?)\\s+(${LINE_DATE_PATTERN})$`))
  if (endMatch && isRealDate(endMatch[2])) {
    return { text: normalizeText(endMatch[1]), date: endMatch[2] }
  }
  const innerMatch = line.match(INNER_DATE_PATTERN)
  if (innerMatch) {
    return { text: normalizeText(line.replace(innerMatch[0], ' ')), date: innerMatch[0] }
  }
  return { text: line, date: '' }
}

function describeMissing({ qty, price }) {
  if (qty == null) return '讀不出股數，請補上'
  if (price == null) return '讀不出成交價，請補上'
  return ''
}

function quoteLine(line) {
  return line.length > 40 ? `${line.slice(0, 40)}…` : line
}

function parseTradeLine(line, sourceIndex, options) {
  const { text, date } = extractLineDate(line)
  const read = readTradeTextLine(text, options)
  if (read.kind === 'ignored') return null

  const sourceRowId = `text-row-${sourceIndex + 1}`
  if (read.kind === 'unreadable') {
    const issue = `第 ${sourceIndex + 1} 行讀不出來，沒有列入：「${quoteLine(line)}」（${read.reason}）`
    return { trade: null, warning: { sourceRowId, sourceIndex, issues: [issue] } }
  }

  const { qty, price, code, name } = read
  const issues = [
    describeMissing(read),
    ...read.notes,
    read.usedLotHeader ? LOT_ISSUE : '',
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
      qtyUnit: 'shares',
      price,
      fee: read.fee,
      tax: read.tax,
      date,
      time: read.time,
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

// A pasted table without tabs keeps its unit in the header only: 代號 名稱 買賣 張數 價格.
function hasLotHeader(lines) {
  return lines.some(
    ({ line }) =>
      !/\d/.test(line) &&
      /張數|\((?:張|[千仟]股)\)|單位:?\s*(?:張|[千仟]股)/.test(line) &&
      !/股數/.test(line)
  )
}

export function parseTradesFromText(text, { fallbackDate = todayStorageDate() } = {}) {
  if (looksLikeTradeTable(text)) {
    return parseTradeCsv(text, { fallbackDate })
  }

  const lines = normalizeText(normalizeTradeNumericText(text))
    .split(/\n|；|;/)
    .map((line, sourceIndex) => ({ line: line.trim(), sourceIndex }))
    .filter(({ line }) => Boolean(line))
  const isLotText = hasLotHeader(lines)
  /** @type {ReturnType<typeof readTradeTextHeader>} */
  let header = null
  const results = lines
    .map(({ line, sourceIndex }) => {
      // A header speaks for the lines under it, until the next header.
      header = readTradeTextHeader(line) ?? header
      return parseTradeLine(line, sourceIndex, {
        columnOrder: header?.columnOrder ?? null,
        bareQtyIsLots: header?.isLots ?? isLotText,
      })
    })
    .filter(Boolean)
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
      trades,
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
