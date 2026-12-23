// @ts-check
// Words that say an order was not filled. One list for pasted lines, tables and screenshots.

const NOT_FILLED =
  /未成交|無成交|待成交|排隊|取消|刪單|退單|失敗|駁回|作廢|預約|\b(?:not\s+filled|unfilled)\b/i
// 部分成交 is a fill, whatever became of the rest of the order.
const PARTLY_FILLED = /部[分份]成交/
const ORDER_ONLY = /委託|掛單|[掛委][買賣]/
// 委託書號 and the like name a figure of the order. They do not say that it is still open.
const ORDER_FIGURE = /委託(?:書號|單號|編號|[單均]?價|日期?|時間|股數|張數|數量)/g

/** @param {string} text */
export function isFillStated(text) {
  return /(?<![未無沒不非待])成交/.test(text.replace(/沒有成交|尚未成交/g, ''))
}

/** 已取消, 委託失敗, 未成交, 無成交, Not Filled. @param {string} text */
export function saysNotFilled(text) {
  return NOT_FILLED.test(text) && !PARTLY_FILLED.test(text)
}

/** 委託, 掛單 without a word about a fill. @param {string} text */
export function saysOrderOnly(text) {
  return ORDER_ONLY.test(text) && !isFillStated(text)
}

/** A status that does not say the order was filled: 已失效, 洗價中, Pending, Not Filled. @param {unknown} value */
export function isUnsureStatus(value) {
  const text = String(value ?? '')
    .normalize('NFKC')
    .trim()
  const isEnglishFilled =
    /\bfilled\b/i.test(text) && !/\b(?:not\s+filled|unfilled)\b/i.test(text)
  return /[\p{L}]/u.test(text) && !isFillStated(text) && !isEnglishFilled
}

/** A status or a note, from a table cell or from the AI. @param {unknown} value */
export function isNotFilledNote(value) {
  const text = String(value ?? '').normalize('NFKC')
  return saysNotFilled(text) || saysOrderOnly(text.replace(ORDER_FIGURE, ''))
}

/** @param {unknown} value */
export function describeNotFilled(value) {
  const text = String(value ?? '').trim()
  return `寫著「${text.length > 20 ? `${text.slice(0, 20)}…` : text}」，不是成交，沒有列入`
}
