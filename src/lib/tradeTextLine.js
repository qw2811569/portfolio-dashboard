// @ts-check
// Reads one pasted line of a fill notice, in the wordings Taiwan brokers use:
//   買進 2330 台積電 1張 @ 950
//   現股買進 台積電(2330) 1,000股 成交價 950元
//   2330 台積電 零股賣出 37 股 949.5
//
// Two rules hold everywhere in this file:
//   1. A lot (張) is 1000 shares. The result is always in shares.
//   2. A number that cannot be told apart is returned as null with a reason. It is never 0, and a
//      line is never dropped without a word: the caller gets either a trade or an unreadable line.

import { toNullableNumber } from './numericUtils.js'
import { isFillStated as statesFill, saysNotFilled, saysOrderOnly } from './tradeFillStatus.js'
import {
  MARGIN_TRADE_RE,
  SHORT_SALE_REASON,
  TRADE_TIME_REGEX_SOURCE,
  formatMatchedTradeClock,
} from './tradeParseUtils.js'

const SHARES_PER_LOT = 1000
// Consumed text is overwritten with this character, so positions stay valid and a name or a pair of
// numbers can never be stitched together across something that was already read.
const TAKEN = '\uE000'
// A comma that turned out to be a separator, kept apart from real white space until all are judged.
const SEPARATOR = '\uE001'

const NUMBER = '\\d+(?:\\.\\d+)?|\\.\\d+'
const CURRENCY = '(?:NT\\$|NTD|TWD|\\$)'
// 張 must not swallow the first character of 張數.
const LOT_UNIT = '張(?!數)|lots?(?![a-z])'
const THOUSAND_SHARE_UNIT = '[千仟]股'
// 股 must not swallow the first character of 股價 / 股票 / 股數 / 股份.
const SHARE_UNIT = '股(?![價票數利息份])|shares?(?![a-z])'
const QTY_UNIT = `${LOT_UNIT}|${THOUSAND_SHARE_UNIT}|${SHARE_UNIT}`
// 1張, 1 (張). An opening bracket only counts when the unit is all there is inside it.
const UNIT_AFTER_FIGURE = `\\s*(?:[([]\\s*(?=(?:${QTY_UNIT})\\s*[)\\]]))?(${QTY_UNIT})(?:\\s*[)\\]])?`
// One numeral in front of a unit is read (兩張). Anything longer, or a half, is refused. 零 is left out:
// 零股 is a kind of trade.
const CHINESE_DIGITS = '一二三四五六七八九十'
const CHINESE_NUMERAL = '[〇○一二兩三四五六七八九十廿卅百千仟萬半幾壹貳參肆伍陸柒捌玖拾佰]'
// 元 is a price unit only when it ends the figure. "元大台灣50 元大證券" must not read as 50 元.
const YUAN = '(?:元|塊)(?=$|[^\\u3400-\\u9fff]|整|共|成交|買|賣|手續|稅|金額|合計|總)'

const PAIR_REASON = '分不出哪個是股數、哪個是價格，請寫成 1000股 950元'
const NO_CODE_REASON = '沒有股票代號'
const UNSURE_CODE_REASON =
  '看不出哪個數字是股票代號，請把代號寫在最前面，例如 2330 買進 1000股 950元'
const ORDER_REASON = '這行是委託，不是成交'
const TWO_QUANTITIES_REASON = '有兩個不同的股數，請一筆一行'
const TWO_FILLS_REASON = '這行不只一組股數和價格，請一筆一行'
export const AMOUNT_ISSUE = '股數乘成交價和寫的金額對不上，請核對'
export const SINGLE_NUMBER_ISSUE = '只有一個數字，先當成股數，請核對'

// Prices that are not the fill: of the order, of the market, of a plan.
const OTHER_PRICE =
  '委託(?:價格?|均價|單價)|限價|掛單?價|現價|市價|(?:平均)?成本(?:均價|單價|價)?|昨收價?|收盤價?|開盤價?|[漲跌]停價?|參考價|目標價?|停[損利]價?|損益|市值'

const SHORT_SALE = /融券|借券|券賣|券買/
const SELL_FIRST = /先賣/
const TRADE_KIND = '盤中零股|盤後零股|現股|零股|整股|普通股|盤後|盤中|定盤|融資|當沖|現沖'
// The one-character forms (現買, 沖賣) only count when they touch the verb: a name may end in one.
const KIND_PREFIX = `(?:(?:${TRADE_KIND})\\s*|(?:[現沖]|(?<![外投])資))?`
const BUY_WORD = new RegExp(
  `${KIND_PREFIX}(?:買進|買入|買)|(?<![a-z])(?:buy|bought)(?![a-z])`,
  'gi'
)
const SELL_WORD = new RegExp(`${KIND_PREFIX}(?:賣出|賣)|(?<![a-z])(?:sell|sold)(?![a-z])`, 'gi')

/**
 * @typedef {{ start: number, end: number, value: number, text: string }} NumberToken
 * @typedef {{ start: number, end: number, value: number, isUnitWritten?: boolean }} FigureToken
 * @typedef {{
 *   kind: 'trade',
 *   action: string,
 *   needsActionConfirmation: boolean,
 *   code: string,
 *   name: string,
 *   qty: number | null,
 *   price: number | null,
 *   fee: number | null,
 *   tax: number | null,
 *   time: string,
 *   isUnitWritten: boolean,
 *   usedLotHeader: boolean,
 *   statedAmount: number | null,
 *   otherCodes: string[],
 *   hasUnreadText: boolean,
 *   hasUnreadNumber: boolean,
 *   financing?: '融券' | '融資' | '',
 *   notes: string[],
 *   secondFill?: { qty: number, price: number },
 * }} TradeLineRead
 * @typedef {{ kind: 'unreadable', reason: string }} UnreadableLine
 * @typedef {{ kind: 'ignored' }} IgnoredLine
 */

/** @param {string} reason @returns {UnreadableLine} */
function unreadable(reason) {
  return { kind: 'unreadable', reason }
}

/** @param {number} value */
function positiveOrNull(value) {
  return Number.isFinite(value) && value > 0 ? value : null
}

/** Shares or money: drop binary noise such as 0.057 * 1000. @param {number} value */
function tidy(value) {
  return Math.round(value * 10000) / 10000
}

/** 張, lot and 千股 are 1000 shares. @param {string} unit */
function isLotUnit(unit) {
  return !new RegExp(`^(?:${SHARE_UNIT})`, 'i').test(unit)
}

/** @template T @param {T[]} values @returns {T[]} */
function distinct(values) {
  return values.filter((value, index) => values.indexOf(value) === index)
}

/**
 * Overwrite every match with TAKEN and hand it to `onMatch`. Returning false leaves the text alone.
 *
 * @param {string} text
 * @param {RegExp} pattern a global pattern
 * @param {(match: RegExpMatchArray) => boolean | void} [onMatch]
 */
function take(text, pattern, onMatch) {
  let next = text
  for (const match of text.matchAll(pattern)) {
    if (onMatch && onMatch(match) === false) continue
    const start = match.index ?? 0
    next =
      next.slice(0, start) + TAKEN.repeat(match[0].length) + next.slice(start + match[0].length)
  }
  return next
}

/**
 * Turn commas into either "part of a number" or "separator". Returns null when a comma could be
 * both, or groups digits wrongly: guessing there changes the size of a trade. `groupedStarts` holds
 * where the figures written with thousands separators begin: such a figure is never a stock code.
 *
 * @param {string} line
 * @returns {{ text: string, groupedStarts: Set<number>, isGlued: boolean } | null}
 */
function resolveCommas(line) {
  const isCommaDelimited = /[^\d\s],\S|\S,[^\d\s]|\d{4,},/.test(line)
  let text = line
    .replace(/,(?=\s)|(?<=\s),/g, SEPARATOR)
    .replace(/(?<=\d{4,}),/g, SEPARATOR)
    .replace(/,(?!\d)|(?<!\d),/g, SEPARATOR)

  let ambiguous = false
  let isGlued = false
  let removed = 0
  /** @type {Set<number>} */
  const groupedStarts = new Set()
  text = text.replace(/\d+(?:,\d+)+(?:\.\d+)?/g, (figure, offset) => {
    const isThousands = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(figure)
    const before = text.slice(0, offset)
    const after = text.slice(offset + figure.length)
    // A unit, a price label or white space on both sides says this comma belongs to the number.
    const isMarked =
      new RegExp(`^\\s*(?:${QTY_UNIT}|元|塊)`, 'i').test(after) ||
      /[@$:價額費稅]\s*$/.test(before) ||
      (/(?:^|\s)$/.test(before) && /^(?:\s|$)/.test(after))
    if (!isThousands || (isCommaDelimited && !isMarked)) {
      ambiguous = true
      return figure
    }
    // 元大台灣50,100股 / 元大美債1-3,100股: digits immediately following a stock name
    // (or hyphenated digits like 1-3, 7-10) before a comma followed by 1-9 may be glued to qty.
    if (
      /\p{L}(?:\d+-)?$/u.test(before) &&
      !/[買賣進出入價額費稅共數交股張元塊]$/.test(before) &&
      !/(?:價金|合計|總計|小計|應[收付]|淨[收付]|價位)$/.test(before) &&
      /^\d+,[1-9]/.test(figure)
    ) {
      isGlued = true
    }
    const digits = figure.replace(/,/g, '')
    groupedStarts.add(offset - removed)
    removed += figure.length - digits.length
    return digits
  })
  return ambiguous ? null : { text: text.replaceAll(SEPARATOR, ' '), groupedStarts, isGlued }
}

/**
 * Every caller passes text that already matched NUMBER, so this is always a real figure. Should that
 * ever change, NaN fails the checks below and the line is reported as unreadable, never as 0.
 *
 * @param {string} text
 * @returns {number}
 */
function readFigure(text) {
  return toNullableNumber(text) ?? NaN
}

/** @param {string} text @returns {NumberToken[]} */
function readBareNumbers(text) {
  // A digit glued to a word belongs to the word: 元大台灣50, 滬深300正2.
  const pattern = new RegExp(`(?<![\\p{L}\\d.,/:-])[-+]?(?:${NUMBER})(?![\\p{L}\\d.,/:%-])`, 'gu')
  return Array.from(text.matchAll(pattern), (match) => ({
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
    value: readFigure(match[0]),
    text: match[0],
  }))
}

/** @param {number} amount @param {number} expected */
function isSameAmount(amount, expected) {
  return Math.abs(amount - expected) <= Math.max(1, expected * 0.01)
}

/** @param {string} text @param {{ start: number, end: number }[]} tokens */
function maskTokens(text, tokens) {
  return tokens.reduce(
    (current, token) =>
      current.slice(0, token.start) +
      TAKEN.repeat(token.end - token.start) +
      current.slice(token.end),
    text
  )
}

/** @param {string} text */
function hasUnread(text) {
  return /[\p{L}\p{N}]/u.test(text)
}

/**
 * Which bare number is the quantity and which the price, or null when the line allows both readings.
 * Only decimals (a price has them, a number of shares does not) or a leading minus (a sale) settle it.
 * A total does not: 1000 x 950 and 950 x 1000 give the same one.
 *
 * @param {string} text
 * @param {NumberToken[]} bare
 * @returns {{ quantity: NumberToken, price: NumberToken } | null}
 */
function pairBareNumbers(text, bare) {
  const [first, second] = bare
  if (/[\p{L}\p{N}]/u.test(text.slice(first.end, second.start))) return null
  if (bare.slice(1).some((token) => token.value < 0)) return null
  const isWhole = (/** @type {NumberToken} */ token) => !token.text.includes('.')
  if (bare.length === 2 && first.value < 0 && isWhole(first)) {
    return { quantity: first, price: second }
  }
  const withDecimals = bare.filter((token) => !isWhole(token))
  if (withDecimals.length !== 1) return null
  const [price] = withDecimals
  // "2,000.00 950": whole lots written with decimals, in front of the price, look exactly the same.
  if (price === first && price.value % SHARES_PER_LOT === 0) return null
  const whole = bare.filter(isWhole)
  // With more than two numbers, the quantity is the one whose total is on the line as well.
  const quantities =
    whole.length === 1
      ? whole
      : whole.filter((token) =>
          whole.some(
            (other) => other !== token && isSameAmount(other.value, token.value * price.value)
          )
        )
  return quantities.length === 1 ? { quantity: quantities[0], price } : null
}

/**
 * The quantities and prices of a line with two of each (1張 950元、1張 951元), in the order written. Null when there is one fill only: 1張 950元 1000股 950,000元 ends in the total of the
 * first pair.
 *
 * @param {FigureToken[]} quantities
 * @param {FigureToken[]} prices
 */
function findFillPairs(quantities, prices) {
  if (quantities.length < 2 || prices.length < 2) return null
  const tokens = [
    ...quantities.map((token) => ({ ...token, kind: 'Q' })),
    ...prices.map((token) => ({ ...token, kind: 'P' })),
  ].sort((left, right) => left.start - right.start)
  const hasTotal = quantities.some(
    ({ value }) =>
      value > 1 &&
      prices.some((price) => prices.some((sum) => isSameAmount(sum.value, price.value * value)))
  )
  return hasTotal ? null : tokens
}

/**
 * `isCertain` means the line itself says this is the code (brackets, a label, .TW) or the code leads
 * the line. Otherwise a quantity such as 1250 could have been taken for one. `others` are the other
 * free-standing figures that have the shape of a code.
 *
 * Among several such figures the known code wins. One with a leading zero or a letter is a code by its
 * shape alone, and one right after a unit (3張 1250) is a price.
 *
 * @param {string} text
 * @param {string} original the same line, same positions, with its figures still in place
 * @param {Set<number>} groupedStarts
 * @param {(code: string) => boolean} isKnownCode
 * @returns {{ start: number, end: number, code: string, isCertain: boolean, others: string[] } | null}
 */
function findCode(text, original, groupedStarts, isKnownCode) {
  const candidates = Array.from(
    text.matchAll(/(?<![\da-z.,/+-])(?<!\d:)(\d{4,6}[a-z]?)(?![\da-z.,/:%])/gi),
    (match) => ({
      start: match.index ?? 0,
      end: (match.index ?? 0) + match[0].length,
      code: match[1].toUpperCase(),
    })
    // 1000, 2000, 10000: a round quantity, never a listed code.
  ).filter(({ start, code }) => !/^[1-9]0{3,}$/.test(code) && !groupedStarts.has(start))
  /** @param {{ start: number, end: number, code: string, isCertain: boolean }} chosen */
  const withOthers = (chosen) => ({
    ...chosen,
    others: distinct(
      candidates
        .filter(({ start }) => start < chosen.start || start >= chosen.end)
        .map(({ code }) => code)
    ),
  })

  const explicit = [
    /[([【「<]\s*(\d{4,6}[a-z]?)(?:\.two?)?\s*[)\]】」>]/i,
    /(?:代號|代碼|股號)\s*:?\s*(\d{4,6}[a-z]?)(?![\da-z.,%])/i,
    /(?<![\da-z.,])(\d{4,6}[a-z]?)\.two?(?![\da-z])/i,
  ]
  for (const pattern of explicit) {
    const match = text.match(pattern)
    const start = match?.index ?? 0
    if (match && !groupedStarts.has(start + match[0].indexOf(match[1]))) {
      const code = match[1].toUpperCase()
      return withOthers({ start, end: start + match[0].length, code, isCertain: true })
    }
  }

  const chosen =
    candidates.find(({ code }) => /^0|[A-Z]$/.test(code)) ??
    candidates.find(({ code }) => isKnownCode(code)) ??
    candidates.find(({ start }) => !/[張股元塊]\s*$/.test(original.slice(0, start))) ??
    candidates[0]
  if (chosen) {
    return withOthers({ ...chosen, isCertain: !hasUnread(text.slice(0, chosen.start)) })
  }
  // Letter tickers (TSMC) only count when they lead the line.
  const ticker = text.match(/(?<![\p{L}\d.,])([a-z][a-z0-9]{3,5})(?![\p{L}\d.,%])/iu)
  const start = ticker?.index ?? 0
  if (!ticker || hasUnread(text.slice(0, start))) return null
  return withOthers({
    start,
    end: start + ticker[0].length,
    code: ticker[1].toUpperCase(),
    isCertain: true,
  })
}

/**
 * The name sits right after the code (2330 台積電) or right before it (台積電 2330, 台積電(2330)).
 *
 * @param {string} text
 * @param {{ start: number, end: number }} code
 */
function findName(text, code) {
  const word = '\\p{L}[\\p{L}\\p{N}._*&+-]*'
  const labelled = text.match(new RegExp(`名稱\\s*:?\\s*(${word})`, 'u'))
  if (labelled) {
    const start = labelled.index ?? 0
    return { name: labelled[1], start, end: start + labelled[0].length }
  }
  const gap = '[\\s:·/()[\\]【】「」<>-]*'
  const after = text.slice(code.end).match(new RegExp(`^${gap}(${word})`, 'u'))
  const before = text.slice(0, code.start).match(new RegExp(`(${word})${gap}$`, 'u'))
  const isWrapped = /^[([【「<]/.test(text.slice(code.start, code.end))
  const isBefore = Boolean(before) && (isWrapped || !after)
  const match = isBefore ? before : after
  if (!match) return { name: '', start: 0, end: 0 }
  const start = (isBefore ? 0 : code.end) + (match.index ?? 0) + match[0].indexOf(match[1])
  return {
    name: match[1].replace(/[-._+&]+$/, ''),
    start,
    end: start + match[1].length,
  }
}

/**
 * @param {string} text
 * @returns {{ text: string, action: string, needsActionConfirmation: boolean, hasWord: boolean, isMixed: boolean, isShortSale: boolean, isMargin: boolean, isSellFirst: boolean }}
 */
function takeAction(text) {
  const shortSale = SHORT_SALE.test(text)
  const isMargin = !shortSale && MARGIN_TRADE_RE.test(text)
  const sellFirst = SELL_FIRST.test(text)
  let next = take(text, /融券|借券|券(?=[買賣])/g)
  let buys = 0
  let sells = 0
  next = take(next, BUY_WORD, () => {
    buys += 1
  })
  next = take(next, SELL_WORD, () => {
    sells += 1
  })
  // A lone B or S is not a direction: brokers use S for "settled" and B for "balance" too.
  const letter = next.match(/^\s*[bs](?![a-z0-9])/i)
  if (letter) next = TAKEN.repeat(letter[0].length) + next.slice(letter[0].length)

  const hasWord = buys + sells > 0 || Boolean(letter)
  const isMixed = buys > 0 && sells > 0
  const isKnown = !shortSale && !sellFirst && !isMixed && buys + sells > 0
  return {
    text: next,
    action: isKnown ? (buys > 0 ? '買進' : '賣出') : '',
    needsActionConfirmation: !isKnown,
    hasWord,
    isMixed,
    isShortSale: shortSale,
    isMargin,
    isSellFirst: sellFirst,
  }
}

/**
 * @param {string} rawLine a line already put through normalizeTradeNumericText, without its date
 * @param {{ bareQtyIsLots?: boolean, isKnownCode?: (code: string) => boolean }} [options]
 *   `bareQtyIsLots`: a line above says every quantity is in lots
 * @returns {TradeLineRead | UnreadableLine | IgnoredLine}
 */
export function readTradeTextLine(
  rawLine,
  { bareQtyIsLots = false, isKnownCode = () => false } = {}
) {
  const line = String(rawLine || '')
  const hasDigit = /\d/.test(line)
  const hasActionWord = /[買賣]|(?<![a-z])(?:buy|bought|sell|sold)(?![a-z])/i.test(
    line.replace(/買賣/g, '')
  )
  // Greetings, titles and column headers carry neither a number nor a direction.
  if (!hasDigit && !hasActionWord) return { kind: 'ignored' }
  if (!hasDigit) return unreadable('沒有數字')

  const withoutCommas = resolveCommas(line)
  if (withoutCommas == null) return unreadable('數字裡的逗號看不出是千分位還是分隔')
  let { text } = withoutCommas

  // 1. Things that carry digits but are never a price or a quantity.
  text = take(text, /^\s*(?:\(?\d{1,2}[.)、]|[-*•·])\s*(?=\D)/g)
  text = take(text, /第?\s*\d+\s*[筆次]/g)
  text = take(text, /[-+]?(?:\d+(?:\.\d+)?|\.\d+)\s*%/g)
  let time = ''
  text = take(text, new RegExp(TRADE_TIME_REGEX_SOURCE, 'gi'), (match) => {
    const parsedClock = formatMatchedTradeClock(
      match[1],
      match[2],
      match[3],
      match[4],
      match[5],
      match[6]
    )
    if (parsedClock && !time) time = parsedClock
  })
  text = take(
    text,
    /(?:委託書號|委託單號|委託編號|成交編號|成交序號|交易序號|書號|單號|序號|帳號|客戶)\s*[:#]?\s*[a-z0-9*-]+/gi
  )

  const labelled = `\\s*:?\\s*${CURRENCY}?\\s*[-+]?(${NUMBER})`
  /** @type {number | null} */
  let fee = null
  /** @type {number | null} */
  let tax = null
  /** @type {number[]} */
  const amounts = []
  text = take(text, new RegExp(`手續費${labelled}\\s*元?`, 'g'), (match) => {
    fee = readFigure(match[1])
  })
  text = take(text, new RegExp(`(?:證券交易稅|證交稅|交易稅)${labelled}\\s*元?`, 'g'), (match) => {
    tax = readFigure(match[1])
  })
  text = take(
    text,
    new RegExp(
      `(?:成交金額|交割金額|應[收付]金額|應[收付]|淨[收付]|淨額|總金額|總價|金額|價金|合計|總計|小計|共)${labelled}(?![\\d.,]|\\s*(?:${QTY_UNIT}))\\s*元?`,
      'g'
    ),
    (match) => {
      amounts.push(readFigure(match[1]))
    }
  )

  // 2. Numbers about an order or a balance, not about the fill.
  const balanceQty = `(?:(?:股數|張數|數量)\\s*:?\\s*(?:${NUMBER})\\s*(?:${QTY_UNIT})?|\\s*:?\\s*(?:0(?![\\d.])|(?:${NUMBER})\\s*(?:${QTY_UNIT})))`
  text = take(text, new RegExp(`(?:未成交|剩餘|庫存|持有|可用|取消)${balanceQty}`, 'gi'))
  text = take(text, new RegExp(`(?:${OTHER_PRICE})${labelled}\\s*元?`, 'g'))
  const isFillStated = statesFill(text)
  if (isFillStated) text = take(text, new RegExp(`委託(?:量)?${balanceQty}`, 'gi'))
  if (saysNotFilled(text) || /[買賣]超/.test(text)) return unreadable('這行不是成交')
  if (/庫存|持有/.test(text)) return unreadable('這行是庫存，不是成交')
  if (saysOrderOnly(text)) return unreadable(ORDER_REASON)
  // 1/3張: one of three filled, or a third of one. 第3張: the third lot, not three. The figure right after
  // a quantity is its price: 1張 950 / 1張 951.
  if (
    new RegExp(
      `(?:(?<![\\d.]|[張股][\\s@x×*]*)\\d{1,3}\\s*/|第)\\s*\\d+\\s*(?:${QTY_UNIT})`,
      'i'
    ).test(text)
  ) {
    return unreadable('看不出成交幾張，請寫成 1張 或 1000股')
  }

  // 3. Direction.
  text = take(text, /買賣別?|交易別|交易類別|方向/g)
  const direction = takeAction(text)
  if (direction.isMixed) return unreadable('同一行有買也有賣，請分成兩行')
  text = direction.text
  const withFigures = text

  // 4. Quantity, when it says what it is.
  /** @type {FigureToken[]} */
  const quantityTokens = []
  let usedLotHeader = false
  let isUnitWritten = false
  let hasOddShareFigure = false
  // 1000 x 950 and 1000*950 are two bare numbers: the sign does not say which one is the quantity.
  text = text.replace(/(?<=[\d\s股張元塊)\]\uE000])[x×*](?=\s*(?:[@$\d]|NT))/gi, ' ')
  const isMultiplied = text !== withFigures
  let lineUnit = ''
  text = take(
    text,
    new RegExp(`(?:交易)?單位\\s*:?\\s*[([]?\\s*(${QTY_UNIT})\\s*[)\\]]?`, 'gi'),
    (match) => {
      lineUnit = match[1]
    }
  )
  /** @param {RegExpMatchArray} match @param {number} value */
  const tokenOf = (match, value) => {
    const start = match.index ?? 0
    return { start, end: start + match[0].length, value }
  }
  /** @param {RegExpMatchArray} match @param {string} figure @param {string} unit @param {boolean} [labelIsLots] */
  const addQuantity = (match, figure, unit, labelIsLots = false) => {
    const isLots = unit ? isLotUnit(unit) : labelIsLots
    if (unit || labelIsLots) isUnitWritten = true
    // 1.000 股 may be 1 or 1000. Shares come whole.
    if (!isLots && /\.(?!0{1,2}$)/.test(figure)) hasOddShareFigure = true
    const shares = tidy(readFigure(figure) * (isLots ? SHARES_PER_LOT : 1))
    quantityTokens.push({
      ...tokenOf(match, shares),
      isUnitWritten: Boolean(unit) || labelIsLots,
    })
  }
  text = take(
    text,
    new RegExp(
      `(?:成交)?(股數|張數|數量)(?:\\s*[([]\\s*(${QTY_UNIT})\\s*[)\\]])?\\s*:?\\s*([-+]?(?:${NUMBER}))(?:${UNIT_AFTER_FIGURE})?`,
      'gi'
    ),
    (match) => {
      const unit = match[4] || match[2] || (match[1] === '張數' ? '' : lineUnit)
      if (!unit && match[1] === '數量' && bareQtyIsLots) usedLotHeader = true
      if (match[1] !== '數量') isUnitWritten = true
      const isLotLabel = match[1] === '張數' || (match[1] === '數量' && bareQtyIsLots)
      addQuantity(match, match[3], unit, isLotLabel)
    }
  )
  text = take(
    text,
    new RegExp(`(?<![\\d.,])([-+]?(?:${NUMBER}))${UNIT_AFTER_FIGURE}`, 'gi'),
    (match) => {
      addQuantity(match, match[1], match[2])
    }
  )
  text = take(
    text,
    new RegExp(`(?<![\\p{L}\\p{N}])([兩${CHINESE_DIGITS}])\\s*(${QTY_UNIT})`, 'giu'),
    (match) => {
      const figure = match[1] === '兩' ? 2 : CHINESE_DIGITS.indexOf(match[1]) + 1
      addQuantity(match, String(figure), match[2])
    }
  )
  // 十二張, 半張, 3萬股, 1張半: whatever number is left over is not the quantity.
  if (new RegExp(`${CHINESE_NUMERAL}\\s*(?:${QTY_UNIT})|\\uE000半(?!\\p{L})`, 'iu').test(text)) {
    return unreadable('數量請用阿拉伯數字寫，例如 2張 或 500股')
  }
  text = take(
    text,
    new RegExp(`(?<![a-z])(?:qty|quantity)\\s*:?\\s*([-+]?(?:${NUMBER}))(?![\\d.])`, 'gi'),
    (match) => {
      addQuantity(match, match[1], '')
    }
  )
  if (hasOddShareFigure) return unreadable('股數不是整數，請寫成 1000股 950元')
  const quantities = quantityTokens.map(({ value }) => value)
  const statedQuantities = distinct(quantities)

  // 5. Price, when it says what it is.
  /** @type {number[]} */
  const labelledPrices = []
  /** @type {number[]} */
  const moneyFigures = []
  /** @type {FigureToken[]} */
  const priceTokens = []
  text = take(
    text,
    new RegExp(
      `(?:成交均價|成交價格?|成交單價|均價?|單價|價格|股價|價位|每股|價|(?<![a-z])(?:price|at)|@)(?:\\s*\\(元\\))?${labelled}\\s*(?:元|\\(元\\))?`,
      'gi'
    ),
    (match) => {
      labelledPrices.push(readFigure(match[1]))
      priceTokens.push(tokenOf(match, readFigure(match[1])))
    }
  )
  /** @param {RegExpMatchArray} match */
  const addMoney = (match) => {
    moneyFigures.push(readFigure(match[1]))
    priceTokens.push(tokenOf(match, readFigure(match[1])))
  }
  text = take(text, new RegExp(`(?<![\\d.,])(${NUMBER})\\s*${YUAN}`, 'g'), addMoney)
  text = take(text, new RegExp(`${CURRENCY}\\s*(${NUMBER})`, 'gi'), addMoney)

  // 6. Words that only describe the notice, then the stock itself.
  text = take(
    text,
    new RegExp(
      `已成交|掛單|(?<!\\p{L})以(?=\\s*[\\d\\uE000])|共(?=[\\s\\uE000]|$)|(?:完全|全部|部分|部份)成交|成交(?:回報|通知|明細|日期|時間)?|委託成功|(?:股票|證券|商品|標的)(?=代號|代碼|名稱|\\s*:|\\s)|${TRADE_KIND}(?=[\\s:)]|$)`,
      'gu'
    )
  )
  const code = findCode(text, withFigures, withoutCommas.groupedStarts, isKnownCode)
  if (!code) return unreadable(NO_CODE_REASON)
  const stock = findName(text, code)
  const codeRead = code.code
  const hasFigureBeforeCode = /\d/.test(withFigures.slice(0, code.start))
  text = text.slice(0, code.start) + TAKEN.repeat(code.end - code.start) + text.slice(code.end)
  if (stock.name) {
    text =
      text.slice(0, stock.start) + TAKEN.repeat(stock.end - stock.start) + text.slice(stock.end)
  }

  // 7. Bare numbers fill whatever is still missing, only where the order leaves one reading.
  let qty = statedQuantities[0] ?? null
  /** @type {number | null} */
  let price = null
  const financing = direction.isShortSale ? '融券' : direction.isMargin ? '融資' : ''
  /** @type {string[]} */
  const notes = [
    ...(withoutCommas.isGlued ? ['數字緊貼在名稱後面，請核對股數'] : []),
    ...(direction.isShortSale
      ? [SHORT_SALE_REASON]
      : direction.isSellFirst
        ? ['這筆寫到先賣，請手動確認買賣方向']
        : []),
  ]
  const allBare = readBareNumbers(text)
  let bare = allBare

  // "台積電 1200 950 1140000" has no code: 1200 is the quantity, not a stock.
  if (!code.isCertain && qty == null && bare.length >= 2) {
    if (isSameAmount(bare[1].value, readFigure(codeRead) * bare[0].value)) {
      return unreadable(NO_CODE_REASON)
    }
  }

  const statedPrices = distinct(labelledPrices)
  const otherMoney = distinct(moneyFigures)
  // A total is not a code either. A short code in front of the figures may match by chance.
  if (hasFigureBeforeCode || /^[1-9]\d{5}$/.test(codeRead)) {
    const figures = [...quantities, ...statedPrices, ...otherMoney, ...bare.map((t) => t.value)]
    const isTotal = figures.some((figure, index) =>
      figures.slice(index + 1).some((other) => isSameAmount(readFigure(codeRead), figure * other))
    )
    if (isTotal) return unreadable(NO_CODE_REASON)
  }
  // "台積電 買進 950 元 1000 股 1354": the line names a stock elsewhere, and this is a fee.
  if (
    !code.isCertain &&
    !stock.name &&
    hasFigureBeforeCode &&
    /\p{L}/u.test(text.slice(0, code.start))
  ) {
    return unreadable(UNSURE_CODE_REASON)
  }

  // 8. Two fills on one line are two trades, but only when the line holds nothing else.
  const pairs = findFillPairs(quantityTokens, [...priceTokens, ...allBare])
  if (pairs) {
    const isPlain =
      /^(QP|PQ)\1$/.test(pairs.map(({ kind }) => kind).join('')) &&
      fee == null &&
      tax == null &&
      amounts.length === 0 &&
      pairs.every(({ value }) => value > 0) &&
      /^[\s、,;/+&和及與\uE000]*$/.test(withFigures.slice(pairs[1].end, pairs[2].start)) &&
      !hasUnread(maskTokens(text, allBare))
    if (!isPlain) {
      return unreadable(statedQuantities.length > 1 ? TWO_QUANTITIES_REASON : TWO_FILLS_REASON)
    }
    const [first, second] = [pairs.slice(0, 2), pairs.slice(2)].map((pair) => ({
      qty: pair.find(({ kind }) => kind === 'Q')?.value ?? 0,
      price: pair.find(({ kind }) => kind === 'P')?.value ?? 0,
    }))
    return {
      kind: 'trade',
      action: direction.action,
      needsActionConfirmation: direction.needsActionConfirmation,
      code: codeRead,
      name: stock.name || codeRead,
      ...first,
      secondFill: second,
      fee,
      tax,
      // One time on the line may belong to either of them.
      time: '',
      isUnitWritten: quantityTokens.every((token) => token.isUnitWritten),
      usedLotHeader,
      statedAmount: null,
      otherCodes: code.others,
      hasUnreadText: false,
      hasUnreadNumber: false,
      ...(financing ? { financing } : {}),
      notes,
    }
  }
  if (statedQuantities.length > 1) return unreadable(TWO_QUANTITIES_REASON)

  if (statedPrices.length === 1) price = statedPrices[0]
  if (statedPrices.length === 0 && otherMoney.length === 1) price = otherMoney[0]

  if (qty == null) {
    /** @type {NumberToken | undefined} */
    let quantityToken
    if (price != null) {
      if (bare.length === 1) quantityToken = bare[0]
      else if (bare.length > 1) notes.push('有好幾個數字，看不出哪個是股數')
    } else if (bare.length === 1) {
      // Shares come whole, so a lone figure with decimals can only be the price.
      if (bare[0].text.includes('.')) {
        price = bare[0].value
        bare = []
      } else {
        quantityToken = bare[0]
        notes.push(SINGLE_NUMBER_ISSUE)
      }
    } else if (bare.length > 1) {
      const pair = pairBareNumbers(text, bare)
      if (!pair) return unreadable(PAIR_REASON)
      quantityToken = pair.quantity
      price = pair.price.value
      bare = bare.filter((token) => token !== pair.price)
    }
    if (quantityToken) {
      const used = quantityToken
      const isLots = lineUnit ? isLotUnit(lineUnit) : bareQtyIsLots
      qty = tidy(used.value * (isLots ? SHARES_PER_LOT : 1))
      if (!Number.isInteger(qty)) return unreadable('股數不是整數，請寫成 1000股 950元')
      usedLotHeader = isLots && !lineUnit
      isUnitWritten = Boolean(lineUnit) || bareQtyIsLots
      bare = bare.filter((token) => token !== used)
    }
  } else if (price == null && statedPrices.length === 0 && otherMoney.length === 0) {
    if (bare.length === 1) {
      price = bare[0].value
      bare = []
    } else if (bare.length > 1) {
      const shares = Math.abs(qty)
      const matching = bare.filter((token) =>
        [...bare.filter((other) => other !== token).map((other) => other.value), ...amounts].some(
          (amount) => isSameAmount(amount, token.value * shares)
        )
      )
      if (matching.length === 1) {
        price = matching[0].value
        bare = bare.filter((token) => token !== matching[0])
      } else {
        notes.push('有好幾個數字，看不出哪個是成交價')
      }
    }
  }

  // Two different money figures: the one whose total matches another figure is the price.
  const priceChoices = statedPrices.length > 1 ? statedPrices : otherMoney
  if (price == null && priceChoices.length > 1) {
    const knownShares = qty == null ? null : positiveOrNull(Math.abs(qty))
    if (knownShares == null) {
      notes.push('有好幾個金額，看不出哪個是成交價')
    } else {
      const totals = [...amounts, ...otherMoney]
      const matching = priceChoices.filter((choice) =>
        totals.some((total) => total !== choice && isSameAmount(total, choice * knownShares))
      )
      if (matching.length === 1) price = matching[0]
      else notes.push('有好幾個金額，看不出哪個是成交價')
    }
  }

  const isSignedSell = qty != null && qty < 0
  if (isSignedSell && direction.action === '買進') {
    return unreadable('寫了買進，股數卻是負的，請改寫買進或賣出')
  }
  const shares = qty == null ? null : positiveOrNull(Math.abs(qty))
  const unitPrice = price == null ? null : positiveOrNull(price)

  if (shares == null && unitPrice == null) return unreadable('讀不出股數和成交價')
  // Something is missing and the code did not lead the line: what looks like a code may be the
  // quantity or the price ("台積電 1250 1張"). Do not offer a stock that may not exist.
  if (!code.isCertain && (shares == null || unitPrice == null)) {
    const [unclear] = isKnownCode(codeRead) ? notes : []
    return unreadable(unclear ? `${unclear}，請寫成 1000股 950元` : UNSURE_CODE_REASON)
  }
  if (!direction.hasWord && !isSignedSell && (shares == null || unitPrice == null)) {
    return unreadable('讀不出買賣、股數和成交價')
  }

  const total = shares != null && unitPrice != null ? shares * unitPrice : null
  if (total != null && amounts.length > 0 && !amounts.some((sum) => isSameAmount(sum, total))) {
    notes.push(AMOUNT_ISSUE)
  }
  const isExplained = (/** @type {number} */ value) =>
    value === unitPrice || (total != null && isSameAmount(value, total))
  const unexplained = [...bare.map((token) => token.value), ...otherMoney].filter(
    (value) => !isExplained(value)
  )
  // 1張 x 2 @950: the number left over changes the size of the trade.
  if (isMultiplied && unexplained.length > 0) return unreadable(PAIR_REASON)
  // Every free-standing number is accounted for above; what is left is words, or digits stuck to them.
  const rest = maskTokens(text, allBare)

  return {
    kind: 'trade',
    action: isSignedSell ? '賣出' : direction.action,
    needsActionConfirmation: isSignedSell ? false : direction.needsActionConfirmation,
    code: codeRead,
    name: stock.name || codeRead,
    qty: shares,
    price: unitPrice,
    fee,
    tax,
    time,
    isUnitWritten,
    usedLotHeader,
    statedAmount:
      amounts.find((sum) => total != null && isSameAmount(sum, total)) ?? amounts[0] ?? null,
    otherCodes: code.others,
    hasUnreadText: hasUnread(rest) || unexplained.length > 0,
    hasUnreadNumber: unexplained.length > 0 || /\d/.test(rest),
    ...(financing ? { financing } : {}),
    notes,
  }
}
