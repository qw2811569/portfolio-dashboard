import {
  normalizeTradeAction,
  normalizeTradeDate,
  normalizeTradeNumber,
  normalizeTradeNumericText,
  normalizeTradeParseResult,
} from './tradeParseUtils.js'
import { looksLikeTradeTable, parseTradeCsv } from './tradeCsvParser.js'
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

function extractLineDate(line, fallbackDate) {
  const startPattern = new RegExp(`^\\s*(${LINE_DATE_PATTERN})\\s+(.+)$`)
  const endPattern = new RegExp(`^(.+?)\\s+(${LINE_DATE_PATTERN})\\s*$`)
  const startMatch = line.match(startPattern)
  if (startMatch) {
    return {
      text: normalizeText(startMatch[2]),
      date: normalizeTradeDate(startMatch[1], fallbackDate),
    }
  }

  const endMatch = line.match(endPattern)
  if (endMatch) {
    return {
      text: normalizeText(endMatch[1]),
      date: normalizeTradeDate(endMatch[2], fallbackDate),
    }
  }

  return {
    text: line,
    date: normalizeTradeDate(null, fallbackDate),
  }
}

function parseTradeLine(line, fallbackDate, sourceIndex) {
  const normalizedLine = normalizeTradeNumericText(normalizeText(line))
  const { text, date } = extractLineDate(normalizedLine, fallbackDate)
  if (!text) return null

  const match = text.match(
    /^(?:(買進|賣出|買|賣|buy|bought|sell|sold|b|s)\s*)?([A-Za-z0-9]{4,6})(?:\s+([\u3400-\u9fffA-Za-z._-][\u3400-\u9fffA-Za-z0-9._-]*))?(?:\s+|\s*(?:股數|qty|quantity|x)\s*)([-+]?[0-9,]+(?:\.[0-9]+)?)\s*(?:股|shares?)?\s*(?:@|＠|成交價|price|元)?\s*([0-9,]+(?:\.[0-9]+)?)?/i
  )
  if (!match) return null

  const [, action, code, name, qty, price] = match
  const normalizedCode = normalizeText(code).toUpperCase()
  const signedQty = normalizeTradeNumber(qty)
  const hasSignedSell = signedQty < 0
  const normalizedAction = hasSignedSell ? '賣出' : normalizeTradeAction(action)
  const needsActionConfirmation = hasSignedSell ? false : !normalizeText(action)
  const hasPrice = normalizeTradeNumber(price) > 0
  // If the pattern did not consume the whole (date-stripped) line, there is unhandled trailing content
  // — a note, garbage, or a second trade the line-based parser can't take. Surface it as low-confidence
  // for review rather than silently dropping it (anchoring hard would instead lose the valid trade).
  const consumedFullLine = normalizeText(match[0]) === normalizeText(text)
  return {
    sourceRowId: `text-row-${sourceIndex + 1}`,
    sourceIndex,
    action: normalizedAction,
    code: normalizedCode,
    name: normalizeText(name) || normalizedCode,
    qty: Math.abs(signedQty),
    qtyUnit: 'shares',
    price: normalizeTradeNumber(price),
    date,
    // low confidence when the action OR the price is missing — a priceless line must not read as a
    // confident trade; it is surfaced for the user to complete, not applied.
    confidence: needsActionConfirmation || !hasPrice || !consumedFullLine ? 'low' : 'medium',
    needsActionConfirmation,
  }
}

export function parseTradesFromText(text, { fallbackDate = todayStorageDate() } = {}) {
  if (looksLikeTradeTable(text)) {
    return parseTradeCsv(text, { fallbackDate })
  }

  const lines = normalizeText(normalizeTradeNumericText(text))
    .split(/\n|；|;/)
    .map((line, sourceIndex) => ({ line: line.trim(), sourceIndex }))
    .filter(({ line }) => Boolean(line))
  const trades = lines
    .map(({ line, sourceIndex }) => parseTradeLine(line, fallbackDate, sourceIndex))
    .filter(Boolean)
  const hasUnspecifiedAction = trades.some((trade) => trade.needsActionConfirmation)
  // Top-level confidence must never exceed the weakest row: a missing price, an unspecified action, OR
  // unconsumed trailing content each already marks its row low (see parseTradeLine). Mirror that here so
  // a consumer keying off parsed.confidence (the TradeWizard banner, assessTradeParseQuality) can never
  // read a flagged parse as medium while one of its rows is low.
  const hasLowConfidenceRow = trades.some((trade) => trade.confidence === 'low')

  return normalizeTradeParseResult(
    {
      tradeDate: fallbackDate,
      trades,
      note: hasUnspecifiedAction
        ? '文字解析：部分交易未指定買進或賣出'
        : trades.length
          ? '文字解析'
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
  const payload = await response.json()
  if (!response.ok) throw new Error(payload?.detail || payload?.error || '解析失敗')
  return normalizeTradeParseResult(payload, fallbackDate)
}
