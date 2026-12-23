// @ts-check
// What the column names above a trade table mean. Shared by tab, comma and space separated tables.

/** Columns about the order, the position or the market. Their figures are never the fill. */
const NOT_THE_FILL =
  /委託|限價|未成交|取消|剩餘|庫存|餘額|結餘|持有|可用|可賣|在庫|現價|市價|昨收|收盤|開盤|參考|成本|損益|目標|停損/

/** @typedef {'date' | 'time' | 'action' | 'code' | 'name' | 'qty' | 'unit' | 'price' | 'fee' | 'tax' | 'amount'} TradeField */

/** @param {unknown} value */
export function normalizeTradeHeader(value) {
  return String(value ?? '')
    .replace(/^\uFEFF/, '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s"'`_()[\]{}【】<>《》:.,/\\|-]/g, '')
}

/** @type {ReadonlyArray<[RegExp, TradeField, number]>} the first line that matches wins */
const HEADER_FIELDS = [
  [/^(?:date|成交日期?|交易日期?)$/, 'date', 300],
  [/^(?:成交|交易)(?:日期?)?時間$/, 'date', 250],
  [/^(?:time|時間)$/, 'time', 250],
  [/^日期$/, 'date', 200],
  [/^委託(?:日期?|(?:日期?)?時間)$/, 'date', 50],
  [/^(?:side|交易別|買賣別?|別|動作)$/, 'action', 300],
  [/^(?:symbol|(?:股票|證券)?代號|代碼)$/, 'code', 300],
  [/^(?!.*名稱).*代[號碼]$/, 'code', 100],
  [/代[號碼].*名稱|名稱.*代[號碼]/, 'code', 80],
  [/^(?:股票|證券|商品|標的)$/, 'code', 50],
  [/^(?:name|(?:股票|證券)?名稱)$/, 'name', 300],
  [/名稱/, 'name', 100],
  [/^(?:交易|數量|股數)?單位$/, 'unit', 300],
  [/^(?:fee|(?:交易)?手續費)$/, 'fee', 300],
  [/^(?:tax|證?券?交易稅|證交稅)$/, 'tax', 300],
  [/^(?:amount|total|value|(?:成交)?金額|(?:成交)?價金)$/, 'amount', 300],
]

/** @type {typeof HEADER_FIELDS} */
const FILL_FIELDS = [
  [/^(?:shares|成交(?:股數|數量|張數))$/, 'qty', 400],
  [/^(?:股數|數量|張數|qty|quantity|lots?)$/, 'qty', 300],
  [/成交(?:股數|張數|數量)/, 'qty', 200],
  [/股數|張數|^數量|^(?:成交)?零股$/, 'qty', 100],
  [/^成交(?:均價|價格?|單價)$/, 'price', 400],
  [/^(?:price|價格?|單價|均價|價位|股價)$/, 'price', 300],
  [/^(?!.*金額).*(?:成交價|單價|均價|價格)/, 'price', 100],
]

/**
 * @param {unknown} value
 * @returns {{ field: TradeField, priority: number } | null}
 */
export function classifyTradeHeader(value) {
  const header = normalizeTradeHeader(value)
  if (!header) return null
  const fields = NOT_THE_FILL.test(header) ? HEADER_FIELDS : [...HEADER_FIELDS, ...FILL_FIELDS]
  const found = fields.find(([pattern]) => pattern.test(header))
  return found ? { field: found[1], priority: found[2] } : null
}

/** Status-only columns (not note/remark columns): 狀態, 委託狀態, 成交狀態, 狀況, 結果, status. */
export function isFillStatusColumnHeader(/** @type {unknown} */ value) {
  return /狀態|狀況|結果|status/.test(normalizeTradeHeader(value))
}

/** Note/remark columns excluded from standalone 券 short-sale detection. */
export function isNoteColumnHeader(/** @type {unknown} */ value) {
  return /備註|附註|註記|說明|訊息|note|remark|memo/.test(normalizeTradeHeader(value))
}

/** Trade kind/type columns where a standalone 券 means short sale (融券). */
export function isTradeKindColumnHeader(/** @type {unknown} */ value) {
  return (
    !isNoteColumnHeader(value) &&
    /種類|類別|類型|方式|資券|信用|委託別|交易別|買賣別|type|category/.test(
      normalizeTradeHeader(value)
    )
  )
}

/** 狀態, 委託結果, 備註: a cell here can say that the row is not a fill. */
export function isStatusHeader(/** @type {unknown} */ value) {
  return /狀態|狀況|結果|備註|附註|註記|說明|訊息|回報|status|note|remark|memo/.test(
    normalizeTradeHeader(value)
  )
}

/** 委託股數, 未成交張數, 委託價: a table that has only these does not say what was filled. */
export function isOrderFigureHeader(/** @type {unknown} */ value) {
  return /(?:委託|未成交|限價).*(?:股數|張數|數量|價)|^限價$/.test(normalizeTradeHeader(value))
}

/**
 * The unit of a quantity, from the text of a unit cell or of a figure ("2張", "千股", "500 股").
 *
 * @param {unknown} value
 * @returns {'lots' | 'shares' | null}
 */
export function readQuantityUnit(value) {
  const text = String(value ?? '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
  if (/(?:張|[千仟]股|(?<![a-z])lots?)$/.test(text)) return 'lots'
  return /(?:股|(?<![a-z])shares?)$/.test(text) ? 'shares' : null
}

/**
 * The unit a quantity column states: 股數(張) is lots, 股數 is shares, 數量 says nothing, and
 * 張數/股數 could be either. `isExplicit` marks a unit in brackets, which a plain name gives way to.
 *
 * @param {unknown} value
 * @returns {{ unit: 'lots' | 'shares' | null, isExplicit: boolean }}
 */
export function readHeaderUnit(value) {
  const header = String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s/g, '')
  const inBrackets = header.match(/[([](?:單位:?)?(張|[千仟]?股|lots?|shares?)[)\]]/)?.[1]
  const explicit = readQuantityUnit(inBrackets)
  if (explicit) return { unit: explicit, isExplicit: true }
  const isLots = /張|[千仟]股|(?<![a-z])lots?(?![a-z])/.test(header)
  const isShares = /股|(?<![a-z])shares?(?![a-z])/.test(header.replace(/^股票|[千仟]股/g, ''))
  if (isLots === isShares) return { unit: null, isExplicit: false }
  return { unit: isLots ? 'lots' : 'shares', isExplicit: false }
}
