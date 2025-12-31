// @ts-check

import { todayStorageDate } from './datetime.js'
import {
  classifyTradeAction,
  normalizeTradeDate,
  normalizeTradeNumber,
  normalizeTradeNumericText,
  normalizeTradeParseResult,
} from './tradeParseUtils.js'

const CSV_HEADER_ERROR = '無法辨識 CSV 欄位（需含 代號/股數/價格）'
const HOLDING_SKIPPED_WARNING = '庫存(非成交)已略過'
const INVALID_TRADE_ROW_WARNING = '欄位缺少代號、股數或價格，已略過'
const LOT_QTY_WARNING = '股數欄位疑似以張為單位，已乘以 1000，請確認'
const MALFORMED_QUOTE_WARNING = 'CSV 引號格式錯誤，該列已略過'
const MALFORMED_QUOTE_ERROR_CODE = 'trade_csv_malformed_quote'
const BALANCE_QTY_HEADER_PATTERN = /剩餘|庫存|餘額|結餘|持有|可用|可賣|在庫/

function normalizeText(value) {
  return String(value || '').trim()
}

function stripBom(text) {
  return String(text || '').replace(/^\uFEFF/, '')
}

function normalizeHeader(value) {
  return stripBom(value)
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s"'`_()[\]{}（）［］｛｝【】<>《》:：.．,，/／\\-]/g, '')
}

function classifyHeader(value) {
  const header = normalizeHeader(value)
  if (!header) return null

  if (header === 'date' || header === '成交日期' || header === '交易日期' || header === '日期') {
    return { field: 'date', priority: header === '日期' ? 200 : 300 }
  }
  if (
    header === 'side' ||
    header === '交易別' ||
    header === '買賣別' ||
    header === '買賣' ||
    header === '別' ||
    header === '動作'
  ) {
    return { field: 'action', priority: 300 }
  }
  if (
    header === 'symbol' ||
    header === '股票代號' ||
    header === '證券代號' ||
    header === '代號' ||
    header === '代碼'
  ) {
    return { field: 'code', priority: 300 }
  }
  if ((header.endsWith('代號') || header.endsWith('代碼')) && !header.includes('名稱')) {
    return { field: 'code', priority: 100 }
  }
  if (header === 'name' || header === '股票名稱' || header === '證券名稱' || header === '名稱') {
    return { field: 'name', priority: 300 }
  }
  if (header.includes('名稱') && !header.includes('代號') && !header.includes('代碼')) {
    return { field: 'name', priority: 100 }
  }
  if (BALANCE_QTY_HEADER_PATTERN.test(header)) {
    return null
  }
  if (
    header === 'shares' ||
    header === '成交股數' ||
    header === '成交數量' ||
    header === '成交張數'
  ) {
    return { field: 'qty', priority: 400 }
  }
  if (
    header === '股數' ||
    header === '數量' ||
    header === '張數' ||
    header === 'qty' ||
    header === 'quantity' ||
    header === 'lot' ||
    header === 'lots'
  ) {
    return { field: 'qty', priority: 300 }
  }
  if (header.includes('成交股數') || header.includes('成交張數') || header.includes('成交數量')) {
    return { field: 'qty', priority: 200 }
  }
  if (header.includes('股數') || header.includes('張數')) {
    return { field: 'qty', priority: 100 }
  }
  if (
    header === 'price' ||
    header === '成交價' ||
    header === '成交價格' ||
    header === '價格' ||
    header === '單價' ||
    header === '成交單價'
  ) {
    return { field: 'price', priority: 300 }
  }
  if (
    (header.includes('成交價') && !header.includes('金額')) ||
    (header.includes('單價') && !header.includes('金額'))
  ) {
    return { field: 'price', priority: 100 }
  }
  if (header === 'fee' || header === '手續費' || header === '交易手續費') {
    return { field: 'fee', priority: 300 }
  }
  if (header === 'tax' || header === '交易稅' || header === '證交稅') {
    return { field: 'tax', priority: 300 }
  }
  if (
    header === 'amount' ||
    header === '成交金額' ||
    header === '金額' ||
    header === 'total' ||
    header === 'value'
  ) {
    return { field: 'amount', priority: 300 }
  }

  return null
}

function countDelimiterOutsideQuotes(text, delimiter) {
  let count = 0
  let state = 'field-start'
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (state === 'quoted') {
      if (char === '"' && text[index + 1] === '"') {
        index += 1
      } else if (char === '"') {
        state = 'after-quote'
      }
      continue
    }
    if (char === '\n' || char === '\r') {
      state = 'field-start'
      continue
    }
    if (char === delimiter) {
      count += 1
      state = 'field-start'
      continue
    }
    if (char === '"' && state === 'field-start') state = 'quoted'
    else if (!/\s/.test(char)) state = 'unquoted'
  }
  return count
}

function detectDelimiter(text) {
  const sample = String(text || '')
    .split(/\r\n|\n|\r/)
    .slice(0, 12)
    .join('\n')
  const tabCount = countDelimiterOutsideQuotes(sample, '\t')
  const commaCount = countDelimiterOutsideQuotes(sample, ',')
  return tabCount > commaCount ? '\t' : ','
}

function pushRecord(records, cells, errors, sourceRowId) {
  if (!cells.some((cell) => normalizeText(cell)) && errors.length === 0) return
  records.push({
    cells,
    errors,
    sourceRowId,
  })
}

function parseDelimitedRecords(text) {
  const source = stripBom(text)
  const delimiter = detectDelimiter(source)
  const records = []
  let cells = []
  let cell = ''
  let state = 'field-start'
  let errors = []
  let physicalLine = 1
  let recordStartLine = 1

  const markMalformedQuote = () => {
    if (!errors.some((error) => error.code === MALFORMED_QUOTE_ERROR_CODE)) {
      errors.push({
        code: MALFORMED_QUOTE_ERROR_CODE,
        message: MALFORMED_QUOTE_WARNING,
      })
    }
  }
  const finishCell = () => {
    cells.push(cell)
    cell = ''
    state = 'field-start'
  }
  const finishRecord = () => {
    finishCell()
    pushRecord(records, cells, errors, `csv-row-${recordStartLine}`)
    cells = []
    errors = []
  }

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (state === 'quoted') {
      if (char === '"') {
        if (source[index + 1] === '"') {
          cell += '"'
          index += 1
        } else {
          state = 'after-quote'
        }
      } else if (char === '\n' || char === '\r') {
        cell += '\n'
        physicalLine += 1
        if (char === '\r' && source[index + 1] === '\n') index += 1
      } else {
        cell += char
      }
      continue
    }

    if (state === 'after-quote') {
      if (char === delimiter) {
        finishCell()
        continue
      }
      if (char === '\n' || char === '\r') {
        finishRecord()
        physicalLine += 1
        recordStartLine = physicalLine
        if (char === '\r' && source[index + 1] === '\n') index += 1
        continue
      }
      if (/\s/.test(char)) continue
      markMalformedQuote()
      cell += char
      state = 'unquoted'
      continue
    }

    if (char === '"') {
      if (state === 'field-start' && cell.length === 0) {
        state = 'quoted'
      } else {
        markMalformedQuote()
        cell += char
        state = 'unquoted'
      }
      continue
    }
    if (char === delimiter) {
      finishCell()
      continue
    }
    if (char === '\n' || char === '\r') {
      finishRecord()
      physicalLine += 1
      recordStartLine = physicalLine
      if (char === '\r' && source[index + 1] === '\n') index += 1
      continue
    }
    cell += char
    if (!/\s/.test(char)) state = 'unquoted'
  }

  if (state === 'quoted') markMalformedQuote()
  finishRecord()
  return records
}

export function parseDelimitedRows(text) {
  return parseDelimitedRecords(text).map((record) => record.cells)
}

function buildColumnMap(headerRow) {
  const selections = new Map()
  headerRow.forEach((header, index) => {
    const classification = classifyHeader(header)
    if (!classification) return
    const selected = selections.get(classification.field)
    if (!selected || classification.priority > selected.priority) {
      selections.set(classification.field, {
        index,
        priority: classification.priority,
      })
    }
  })
  return Object.fromEntries(
    Array.from(selections, ([field, selection]) => [field, selection.index])
  )
}

function hasRequiredColumns(columns) {
  return columns.code != null && columns.qty != null && columns.price != null
}

function scoreHeader(columns) {
  const fields = Object.keys(columns).length
  const requiredScore =
    ['code', 'qty', 'price'].filter((field) => columns[field] != null).length * 8
  const usefulScore = ['date', 'action', 'name', 'fee', 'tax', 'amount'].filter(
    (field) => columns[field] != null
  ).length
  return requiredScore + usefulScore + fields
}

function detectHeader(rows) {
  const candidates = rows.slice(0, 20).map((row, index) => {
    const columns = buildColumnMap(row)
    return {
      index,
      row,
      columns,
      score: scoreHeader(columns),
    }
  })
  const best =
    candidates
      .filter((candidate) => candidate.score > 0)
      .sort((a, b) => b.score - a.score || a.index - b.index)[0] || null
  return best || { index: 0, row: rows[0] || [], columns: {}, score: 0 }
}

function createHeaderError(headerRow) {
  const detected = headerRow.map(normalizeText).filter(Boolean).join('、') || '未偵測到 header'
  const message = `${CSV_HEADER_ERROR}。偵測到的 header：${detected}`
  return Object.assign(new Error(message), {
    code: 'trade_csv_header_unrecognized',
    publicMessage: message,
  })
}

function readCell(row, columns, field) {
  const index = columns[field]
  return index == null ? '' : normalizeText(row[index])
}

function shouldConvertLotsToShares(header, value) {
  const normalizedHeader = normalizeHeader(header)
  const normalizedValue = normalizeTradeNumericText(value).trim()
  const lotHeaders = new Set([
    '張數',
    '成交張數',
    'lot',
    'lots',
    '成交數量張',
    '成交數量lot',
    '成交數量lots',
  ])
  return lotHeaders.has(normalizedHeader) || /(?:張|\blots?)\s*$/i.test(normalizedValue)
}

function pushWarning(rowWarnings, { sourceIndex, sourceRowId, code, name, issue, errorCode = '' }) {
  const warning = {
    index: sourceIndex,
    sourceIndex,
    sourceRowId,
    code: normalizeText(code),
    name: normalizeText(name),
    issues: [issue],
  }
  if (errorCode) warning.errorCode = errorCode
  rowWarnings.push(warning)
}

function parseCsvTradeRow({ record, sourceIndex, columns, headerRow, fallbackDate, rowWarnings }) {
  const row = record.cells
  const sourceRowId = record.sourceRowId
  const code = readCell(row, columns, 'code').toUpperCase()
  const name = readCell(row, columns, 'name') || code
  const rawAction = readCell(row, columns, 'action')
  const rawQty = readCell(row, columns, 'qty')
  const signedQty = normalizeTradeNumber(rawQty)
  const actionInfo =
    signedQty < 0
      ? { action: '賣出', kind: 'trade', needsActionConfirmation: false }
      : classifyTradeAction(rawAction)
  if (actionInfo.kind === 'holding') {
    pushWarning(rowWarnings, {
      sourceIndex,
      sourceRowId,
      code,
      name,
      issue: HOLDING_SKIPPED_WARNING,
    })
    return null
  }

  const rawPrice = readCell(row, columns, 'price')
  const qtyHeader = columns.qty == null ? '' : headerRow[columns.qty]
  const convertLots = shouldConvertLotsToShares(qtyHeader, rawQty)
  const qty = Math.abs(signedQty) * (convertLots ? 1000 : 1)
  const price = normalizeTradeNumber(rawPrice)

  if (!code || qty <= 0 || price <= 0) {
    pushWarning(rowWarnings, {
      sourceIndex,
      sourceRowId,
      code,
      name,
      issue: INVALID_TRADE_ROW_WARNING,
    })
    return null
  }
  if (convertLots) {
    pushWarning(rowWarnings, {
      sourceIndex,
      sourceRowId,
      code,
      name,
      issue: LOT_QTY_WARNING,
    })
  }

  const date = readCell(row, columns, 'date') || fallbackDate
  const trade = {
    sourceRowId,
    sourceIndex,
    action: actionInfo.action,
    code,
    name,
    qty,
    qtyUnit: 'shares',
    price,
    date,
    confidence: actionInfo.needsActionConfirmation ? 'low' : 'high',
    needsActionConfirmation: actionInfo.needsActionConfirmation,
  }
  const fee = readCell(row, columns, 'fee')
  const tax = readCell(row, columns, 'tax')
  const amount = readCell(row, columns, 'amount')
  if (fee) trade.fee = normalizeTradeNumber(fee)
  if (tax) trade.tax = normalizeTradeNumber(tax)
  if (amount) trade.amount = normalizeTradeNumber(amount)
  return trade
}

export function looksLikeTradeTable(text) {
  const raw = String(text || '').trim()
  if (!raw || !/[,\t]/.test(raw)) return false
  const records = parseDelimitedRecords(raw)
  if (records.length < 2) return false
  const header = detectHeader(records.map((record) => record.cells))
  return hasRequiredColumns(header.columns)
}

export function parseTradeCsv(text, { fallbackDate = todayStorageDate() } = {}) {
  const records = parseDelimitedRecords(text)
  if (!records.length) {
    return normalizeTradeParseResult(
      { tradeDate: fallbackDate, trades: [], note: '未偵測到交易', confidence: 'low' },
      fallbackDate
    )
  }

  const rows = records.map((record) => record.cells)
  const header = detectHeader(rows)
  if (!hasRequiredColumns(header.columns)) {
    throw createHeaderError(header.row)
  }

  const rowWarnings = []
  const trades = records
    .slice(header.index + 1)
    .map((record, sourceIndex) => {
      if (record.errors.length > 0) {
        const code = readCell(record.cells, header.columns, 'code').toUpperCase()
        const name = readCell(record.cells, header.columns, 'name') || code
        pushWarning(rowWarnings, {
          sourceIndex,
          sourceRowId: record.sourceRowId,
          code,
          name,
          issue: MALFORMED_QUOTE_WARNING,
          errorCode: MALFORMED_QUOTE_ERROR_CODE,
        })
        return null
      }
      return parseCsvTradeRow({
        record,
        sourceIndex,
        columns: header.columns,
        headerRow: header.row,
        fallbackDate,
        rowWarnings,
      })
    })
    .filter(Boolean)

  const firstTradeDate = trades.find((trade) => normalizeText(trade.date))?.date
  return normalizeTradeParseResult(
    {
      tradeDate: firstTradeDate ? normalizeTradeDate(firstTradeDate, fallbackDate) : fallbackDate,
      trades,
      rowWarnings,
      note: trades.length ? 'CSV 解析' : 'CSV 解析：未偵測到有效交易',
      confidence: trades.length ? 'high' : 'low',
    },
    fallbackDate
  )
}

function bytesFromBuffer(buffer) {
  if (buffer instanceof Uint8Array) return buffer
  if (ArrayBuffer.isView(buffer)) {
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  }
  return new Uint8Array(buffer)
}

function hasUtf8Bom(bytes) {
  return bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
}

function hasLikelyBig5ChineseBytes(bytes) {
  for (let index = 0; index < bytes.length - 1; index += 1) {
    const lead = bytes[index]
    const trail = bytes[index + 1]
    if (lead >= 0x81 && lead <= 0xfe && ((trail >= 0x40 && trail <= 0x7e) || trail >= 0xa1)) {
      return true
    }
  }
  return false
}

function decodeWith(label, bytes, options = {}) {
  try {
    return new TextDecoder(label, options).decode(bytes)
  } catch {
    return null
  }
}

export function decodeTradeTextBuffer(buffer) {
  const bytes = bytesFromBuffer(buffer)
  if (hasUtf8Bom(bytes)) {
    return {
      text: stripBom(new TextDecoder('utf-8').decode(bytes)),
      encoding: 'utf-8-bom',
    }
  }

  const utf8Text = decodeWith('utf-8', bytes, { fatal: true })
  if (utf8Text != null) {
    return { text: stripBom(utf8Text), encoding: 'utf-8' }
  }

  const big5Text = decodeWith('big5', bytes)
  if (big5Text != null) {
    return {
      text: stripBom(big5Text),
      encoding: hasLikelyBig5ChineseBytes(bytes) ? 'big5' : 'big5-fallback',
    }
  }

  return {
    text: stripBom(new TextDecoder('utf-8').decode(bytes)),
    encoding: 'utf-8-replacement',
  }
}

function readFileAsArrayBuffer(file) {
  if (typeof file?.arrayBuffer === 'function') return file.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('讀取成交檔失敗'))
    reader.onload = (event) => resolve(event.target?.result)
    reader.readAsArrayBuffer(file)
  })
}

export async function parseTradeCsvFile(file, { fallbackDate = todayStorageDate() } = {}) {
  const buffer = await readFileAsArrayBuffer(file)
  const decoded = decodeTradeTextBuffer(buffer)
  const parsed = parseTradeCsv(decoded.text, { fallbackDate })
  return {
    ...parsed,
    sourceEncoding: decoded.encoding,
  }
}
