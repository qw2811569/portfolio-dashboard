// @ts-check

import { todayStorageDate } from './datetime.js'
import {
  MARGIN_TRADE_RE,
  SHORT_SALE_REASON,
  extractTradeTime,
  isTimeOnlyCell,
  normalizeTradeDate,
  normalizeTradeNumber,
  normalizeTradeParseResult,
  parseOptionalTradeNumber,
  readTradeDirection,
} from './tradeParseUtils.js'
import {
  describeNotFilled,
  isNotFilledNote,
  isUnsureStatus,
  saysNotFilled,
} from './tradeFillStatus.js'
import {
  classifyTradeHeader,
  isFillStatusColumnHeader,
  isNoteColumnHeader,
  isOrderFigureHeader,
  isStatusHeader,
  isTradeKindColumnHeader,
  readHeaderUnit,
  readQuantityUnit,
} from './tradeTableHeader.js'

const CSV_HEADER_ERROR = '無法辨識 CSV 欄位（需含 代號/股數/價格）'
const ORDER_ONLY_HEADER_ERROR = '表頭只有委託或未成交的數字，請補上成交股數和成交價兩欄'
const HOLDING_SKIPPED_WARNING = '庫存(非成交)已略過'
const INVALID_TRADE_ROW_WARNING = '欄位缺少代號、股數或價格，已略過'
const FRACTION_WARNING = '股數不是整數，沒有列入，請改寫股數'
const NO_HEADER_WARNING = '上面沒有能用的表頭（表頭只管到空白行），沒有列入，請補一行表頭'
export const LOT_QTY_WARNING = '股數欄位疑似以張為單位，已乘以 1000，請確認'
export const LOT_HEADER_NOTE = '表頭寫的是張，已換算成股'
const MALFORMED_QUOTE_WARNING = 'CSV 引號格式錯誤，該列已略過'
const MALFORMED_QUOTE_ERROR_CODE = 'trade_csv_malformed_quote'

function normalizeText(value) {
  return String(value || '').trim()
}

function stripBom(text) {
  return String(text || '').replace(/^\uFEFF/, '')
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

// Blank lines are kept as records without cells: a header does not reach across one.
function pushRecord(records, cells, errors, sourceRowId) {
  const isBlank = !cells.some((cell) => normalizeText(cell)) && errors.length === 0
  if (isBlank && records.length === 0) return
  records.push({
    cells: isBlank ? [] : cells,
    errors,
    sourceRowId,
  })
}

function isBlankRecord(record) {
  return record.cells.length === 0 && record.errors.length === 0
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
  return parseDelimitedRecords(text)
    .filter((record) => !isBlankRecord(record))
    .map((record) => record.cells)
}

/**
 * Column index by field. `dates` and `quantities` list every such column, best first: 成交時間 often holds
 * a time only, and 張數 may stand next to 零股股數.
 *
 * @param {string[]} headerRow
 * @returns {Record<string, number> & { dates?: number[], times?: number[], quantities?: number[] }}
 */
export function buildTradeColumns(headerRow) {
  const found = headerRow
    .map((header, index) => ({ index, ...classifyTradeHeader(header) }))
    .filter(({ field }) => Boolean(field))
    .sort((left, right) => right.priority - left.priority || left.index - right.index)
  const columns = {}
  for (const { field, index } of found) columns[field] ??= index
  const all = (wanted) => found.filter(({ field }) => field === wanted).map(({ index }) => index)
  return {
    ...columns,
    ...(columns.date == null ? {} : { dates: all('date') }),
    ...(columns.time == null ? {} : { times: all('time') }),
    ...(columns.qty == null ? {} : { quantities: all('qty') }),
  }
}

export function hasRequiredColumns(columns) {
  return columns.code != null && columns.qty != null && columns.price != null
}

/** A trade table whose only quantity or price is the one of the order. */
export function isOrderOnlyHeader(headerRow, columns) {
  return columns.code != null && !hasRequiredColumns(columns) && headerRow.some(isOrderFigureHeader)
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
    const columns = buildTradeColumns(row)
    return {
      index,
      row,
      columns,
      score: scoreHeader(columns),
    }
  })
  // The first complete header, so a table above a wider one is not skipped.
  const best =
    candidates.find((candidate) => hasRequiredColumns(candidate.columns)) ||
    candidates
      .filter((candidate) => candidate.score > 0)
      .sort((a, b) => b.score - a.score || a.index - b.index)[0] ||
    null
  return best || { index: 0, row: rows[0] || [], columns: {}, score: 0 }
}

function createHeaderError(headerRow, columns) {
  const detected = headerRow.map(normalizeText).filter(Boolean).join('、') || '未偵測到 header'
  const reason = isOrderOnlyHeader(headerRow, columns) ? ORDER_ONLY_HEADER_ERROR : CSV_HEADER_ERROR
  const message = `${reason}。偵測到的 header：${detected}`
  return Object.assign(new Error(message), {
    code: 'trade_csv_header_unrecognized',
    publicMessage: message,
  })
}

function readCell(row, columns, field) {
  const index = columns[field]
  return index == null ? '' : normalizeText(row[index])
}

/**
 * The unit of one quantity: the figure itself first (500股), then the unit column, then the header.
 * Null when nothing says it, or when the unit column and the header contradict each other. The unit
 * column speaks of the main quantity column only.
 */
function readRowUnit(row, columns, headerRow, index) {
  const inCell = readQuantityUnit(row[index])
  if (inCell) return inCell
  const header = readHeaderUnit(headerRow[index])
  const inColumn = index === columns.qty ? readQuantityUnit(readCell(row, columns, 'unit')) : null
  if (!inColumn) return header.unit
  const isContradiction = header.unit === 'lots' || header.isExplicit
  return isContradiction && header.unit !== inColumn ? null : inColumn
}

/**
 * The quantity of a row in shares, a sale as a negative figure. With more than one quantity column:
 *   1. 零股股數 next to a column in lots is the rest of the same fill, so the two are added;
 *   2. a column named 本次 or 成交 counts before the others, and 累計 never counts as such;
 *   3. if what is left still disagrees, `conflict` says so and the row is asked about.
 */
function readRowQuantity(row, columns, headerRow) {
  const figures = columns.quantities
    .filter((index) => /\p{Nd}/u.test(row[index] ?? ''))
    .map((index) => {
      const cell = normalizeText(row[index])
      const unit = readRowUnit(row, columns, headerRow, index)
      const name = normalizeText(headerRow[index])
      // Rounded because 0.057 * 1000 is not exactly 57.
      const qty =
        Math.round(normalizeTradeNumber(cell) * (unit === 'lots' ? 1000 : 1) * 10000) / 10000
      return { cell, unit, name, qty, isOddLot: unit === 'shares' && name.includes('零股') }
    })
  const oddLot = figures.find(({ isOddLot }) => isOddLot)
  const isSplit = Boolean(oddLot) && figures.some(({ unit }) => unit === 'lots')
  const totals = figures
    .filter(({ isOddLot }) => !isSplit || !isOddLot)
    .map((figure) =>
      isSplit && figure.unit === 'lots' ? { ...figure, qty: figure.qty + oddLot.qty } : figure
    )
  const named = totals.filter(({ name }) => /本次|成交/.test(name) && !/累[計積]/.test(name))
  const choices = named.length > 0 ? named : totals
  const chosen = choices.find(({ unit }) => unit) ?? choices[0]
  if (!chosen) return { qty: 0, unit: null, lotNote: '', conflict: '' }
  const isClear = choices.every(({ qty }) => qty === chosen.qty)
  const list = choices.map(({ name, cell }) => `${name} ${cell}`).join('、')
  const isLotCell = readQuantityUnit(chosen.cell) === 'lots'
  const isLotHeader = !isLotCell && readHeaderUnit(chosen.name).unit === 'lots'
  return {
    qty: chosen.qty,
    unit: chosen.unit,
    lotNote: chosen.unit !== 'lots' ? '' : isLotHeader ? LOT_HEADER_NOTE : LOT_QTY_WARNING,
    conflict: isClear ? '' : `股數欄位對不上（${list}），請核對股數`,
  }
}

// 已取消 counts in any column. 委託 alone may be how the order was sent (網路委託), so it only counts where
// a status or a note is kept.
function findNotFilledCell(row, columns, headerRow) {
  return row.find(
    (cell, index) =>
      index !== columns.code &&
      index !== columns.name &&
      (saysNotFilled(cell) || (isStatusHeader(headerRow[index]) && isNotFilledNote(cell)))
  )
}

function countCells(row) {
  return row.reduce((count, cell, index) => (normalizeText(cell) ? index + 1 : count), 0)
}

/** 2330, but also a cell that holds the name as well: 2330 台積電, 台積電(2330). */
function readCodeCell(cell) {
  const text = cell.normalize('NFKC').trim()
  if (/^[\da-z]+$/i.test(text)) return { code: text.toUpperCase(), name: '' }
  const codes = text.match(/(?<![\da-z])\d{4,6}[a-z]?(?![\da-z])/gi) ?? []
  if (codes.length !== 1) return { code: text.toUpperCase(), name: '' }
  const name = text.replace(codes[0], ' ').replace(/[()[\]]/g, ' ')
  return { code: codes[0].toUpperCase(), name: name.trim() }
}

function readRowDate(row, columns) {
  const cells = (columns.dates ?? []).map((index) => normalizeText(row[index])).filter(Boolean)
  // A cell with only a time (09:05:32, 下午 01:00) is not a date. Anything else is kept, so an unreadable date
  // is reported and never swapped for today without a word.
  return cells.find((cell) => !isTimeOnlyCell(cell)) ?? ''
}

function readRowTime(row, columns, headerRow) {
  const candidateIndexes = [
    ...(columns.times ?? []),
    ...(columns.dates ?? []).filter((index) => !/委託/.test(normalizeText(headerRow[index]))),
  ]
  for (const index of candidateIndexes) {
    const time = extractTradeTime(row[index])
    if (time) return time
  }
  return ''
}

function pushWarning(
  rowWarnings,
  { sourceIndex, sourceRowId, code, name, issues, errorCode = '' }
) {
  const warning = {
    index: sourceIndex,
    sourceIndex,
    sourceRowId,
    code: normalizeText(code),
    name: normalizeText(name),
    issues,
  }
  if (errorCode) warning.errorCode = errorCode
  rowWarnings.push(warning)
}

/**
 * One row of a table whose columns are known. Returns null, with a warning pushed, when the row is not
 * a trade that can be read.
 */
export function parseTradeTableRow({ record, sourceIndex, columns, headerRow, rowWarnings }) {
  const row = record.cells
  const sourceRowId = record.sourceRowId
  const codeCell = readCodeCell(readCell(row, columns, 'code'))
  const code = codeCell.code
  const name = readCell(row, columns, 'name') || codeCell.name || code
  const warn = (...issues) =>
    pushWarning(rowWarnings, { sourceIndex, sourceRowId, code, name, issues })
  const notFilled = findNotFilledCell(row, columns, headerRow)
  if (notFilled) {
    warn(describeNotFilled(notFilled))
    return null
  }
  // 2,000 without quotes is two cells, and every cell after it is read under the wrong name.
  const [cellCount, headerCount] = [row, headerRow].map(countCells)
  if (cellCount > headerCount) {
    warn(
      `這列有 ${cellCount} 格，表頭只有 ${headerCount} 格，沒有列入。數字有逗號時請用引號包起來（"2,000"），或改用 Tab 分隔`
    )
    return null
  }
  const quantity = readRowQuantity(row, columns, headerRow)
  const direction = readTradeDirection(readCell(row, columns, 'action'), quantity.qty)
  if (direction.kind === 'holding') {
    warn(HOLDING_SKIPPED_WARNING)
    return null
  }

  const qty = Math.abs(quantity.qty)
  const price = normalizeTradeNumber(readCell(row, columns, 'price'))
  if (!code || qty <= 0 || price <= 0) {
    warn(INVALID_TRADE_ROW_WARNING)
    return null
  }
  if (!Number.isInteger(qty)) {
    warn(FRACTION_WARNING)
    return null
  }
  const rowWords = row
    .filter((_, index) => index !== columns.code && index !== columns.name)
    .join(' ')
  const kindConflict =
    (/零股/.test(rowWords) && quantity.unit === 'lots') ||
    (/整股/.test(rowWords) && qty % 1000 !== 0)
      ? '零股／整股和數量的單位對不上，請核對股數'
      : ''
  const unsureStatus = row.find(
    (cell, index) => isFillStatusColumnHeader(headerRow[index]) && isUnsureStatus(cell)
  )
  const statusNote = unsureStatus
    ? `狀態寫著「${normalizeText(unsureStatus)}」，請確認已經成交`
    : ''
  const hasStandaloneShortKind = row.some(
    (cell, index) =>
      index !== columns.code &&
      index !== columns.name &&
      !isNoteColumnHeader(headerRow[index]) &&
      isTradeKindColumnHeader(headerRow[index]) &&
      normalizeText(cell) === '券'
  )
  const hasStandaloneMarginKind = row.some(
    (cell, index) =>
      index !== columns.code &&
      index !== columns.name &&
      !isNoteColumnHeader(headerRow[index]) &&
      isTradeKindColumnHeader(headerRow[index]) &&
      normalizeText(cell) === '資'
  )
  const isShort = /融券|借券|券賣|券買/.test(rowWords) || hasStandaloneShortKind
  const isMargin = !isShort && (MARGIN_TRADE_RE.test(rowWords) || hasStandaloneMarginKind)
  const financing = isShort ? '融券' : isMargin ? '融資' : ''
  const shortNote = isShort ? SHORT_SALE_REASON : ''
  const notes = [quantity.lotNote, quantity.conflict, kindConflict, statusNote, shortNote].filter(
    Boolean
  )
  if (notes.length > 0) warn(...notes)

  const trade = {
    sourceRowId,
    sourceIndex,
    action: isShort ? '' : direction.action,
    code,
    name,
    qty,
    // Already in shares. Left blank when no unit was written, so the row gets asked about.
    qtyUnit: quantity.unit ? 'shares' : '',
    price,
    date: readRowDate(row, columns),
    time: readRowTime(row, columns, headerRow),
    ...(financing ? { financing } : {}),
    confidence: direction.needsActionConfirmation || isShort ? 'low' : 'high',
    needsActionConfirmation: direction.needsActionConfirmation || isShort,
  }
  const fee = parseOptionalTradeNumber(readCell(row, columns, 'fee'))
  const tax = parseOptionalTradeNumber(readCell(row, columns, 'tax'))
  const amount = parseOptionalTradeNumber(readCell(row, columns, 'amount'))
  if (fee != null) trade.fee = fee
  if (tax != null) trade.tax = tax
  if (amount != null) trade.amount = amount
  return trade
}

/** Today stands in for a date that was not written, and the row says so. */
export function withTradeDate(trade, today) {
  return trade.date ? trade : { ...trade, date: today, dateAssumed: true }
}

export function looksLikeTradeTable(text) {
  const raw = String(text || '').trim()
  if (!raw || !/[,\t]/.test(raw)) return false
  const records = parseDelimitedRecords(raw)
  if (records.length < 2) return false
  const { columns, row } = detectHeader(records.map((record) => record.cells))
  // An order-only table goes to the table reader too: that is where it is refused, with the reason.
  return hasRequiredColumns(columns) || isOrderOnlyHeader(row, columns)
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
    throw createHeaderError(header.row, header.columns)
  }

  const rowWarnings = []
  // The columns in force. A blank line ends them; another header replaces them.
  let table = header
  const trades = records
    .slice(header.index + 1)
    .map((record, sourceIndex) => {
      if (isBlankRecord(record)) {
        table = null
        return null
      }
      const { sourceRowId } = record
      if (record.errors.length > 0) {
        const code = readCell(record.cells, header.columns, 'code').toUpperCase()
        pushWarning(rowWarnings, {
          sourceIndex,
          sourceRowId,
          code,
          name: readCell(record.cells, header.columns, 'name') || code,
          issues: [MALFORMED_QUOTE_WARNING],
          errorCode: MALFORMED_QUOTE_ERROR_CODE,
        })
        return null
      }
      const columns = buildTradeColumns(record.cells)
      if (hasRequiredColumns(columns)) {
        table = { columns, row: record.cells }
        return null
      }
      if (isOrderOnlyHeader(record.cells, columns)) table = null
      if (!table) {
        // Titles and totals between two tables carry no trade.
        if (record.cells.some((cell) => /\d/.test(cell))) {
          const issue = `「${record.cells.map(normalizeText).filter(Boolean).join(' ')}」：${NO_HEADER_WARNING}`
          pushWarning(rowWarnings, {
            sourceIndex,
            sourceRowId,
            code: '',
            name: '',
            issues: [issue],
          })
        }
        return null
      }
      return parseTradeTableRow({
        record,
        sourceIndex,
        columns: table.columns,
        headerRow: table.row,
        rowWarnings,
      })
    })
    .filter(Boolean)

  const firstTradeDate = trades.find((trade) => trade.date)?.date
  return normalizeTradeParseResult(
    {
      tradeDate: firstTradeDate ? normalizeTradeDate(firstTradeDate, fallbackDate) : fallbackDate,
      trades: trades.map((trade) => withTradeDate(trade, fallbackDate)),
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
