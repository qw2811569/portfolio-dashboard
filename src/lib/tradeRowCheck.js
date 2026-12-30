// @ts-check
// The last look at a trade before it can reach the real holdings. It does not care how the line was
// written or which reader read it: it compares the row with what the app already knows, and says in
// plain words what does not fit or cannot be confirmed. The wizard shows those words in the row and
// waits for the owner to tick 「我核對過這筆」.

import { normalizeTradingDayKey } from './datetime.js'
import { isInvalidQtyLike } from './holdingDisplayMetrics.js'
import { getCurrentPrice, isTradingDay } from './market.js'
import { parseFormattedNumber, toNullableNumber } from './numericUtils.js'
import { OFFICIAL_SECURITY_NAMES } from './securityNames.js'
import { LOT_ISSUES, MISSING_PRICE_ISSUE, MISSING_QTY_ISSUE } from './tradeParser.js'
import {
  normalizeTradeAction,
  normalizeTradeNumber,
  parseManualTradeNumericInputs,
  parseTradeTimeSortKey,
  sortTradeDraftsChronologically,
} from './tradeParseUtils.js'
import { AMOUNT_ISSUE } from './tradeTextLine.js'
import { filterActiveTradeLog, isUndoneTradeRow } from './portfolioListsMerge.js'

const MAX_PRICE_GAP = 0.25
const PRICE_COMPARABLE_DAYS = 30
const EARLIEST_DAY = '2000-01-01'
const DAY_MS = 86_400_000
const WEEKDAYS = '日一二三四五六'
// A stated total may carry the fee and the tax: 1 percent, or the minimum fee on a small trade.
const AMOUNT_TOLERANCE = 0.01
const MINIMUM_FEE = 25

// What a reader says that this check works out again from the row as it stands now.
const SETTLED_HERE = new Set([...LOT_ISSUES, MISSING_QTY_ISSUE, MISSING_PRICE_ISSUE, AMOUNT_ISSUE])
// A tick does not change this one: such a sale is refused at the next step whatever the owner says.
const REFUSED_LATER = '套用時會被擋下'
const UNAPPLICABLE_HOLDING_QTY_SUFFIX = '這筆先記不了。把這筆勾掉，其他筆可以照記。'

/**
 * @typedef {{
 *   today: string,
 *   names: Map<string, Set<string>>,
 *   codesByName: Map<string, Set<string>>,
 *   priceOf: (code: string) => number | null,
 *   heldQty: Map<string, number>,
 *   invalidQtyCodes: Set<string>,
 *   loggedTradeKeys: Set<string>,
 *   officialNames?: ReadonlyMap<string, string>,
 *   aggregateOnly?: boolean,
 * }} TradeKnowledge
 */

/** @param {unknown} value */
function text(value) {
  return String(value ?? '').trim()
}

/** 台積電, 台積電*, 台 積 電 and 某某-KY are the same name written differently. @param {unknown} value */
function nameKey(value) {
  return text(value)
    .normalize('NFKC')
    .toUpperCase()
    .replace(/-?KY$|[\s*()-]/g, '')
}

/** @param {number} value */
function figure(value) {
  return value.toLocaleString('en-US', { maximumFractionDigits: 4 })
}

/** @param {unknown} value */
function positive(value) {
  const number = normalizeTradeNumber(value)
  return number > 0 ? number : null
}

/**
 * Canonical duplicate key over the five trade facts. Empty when any fact is
 * missing so incomplete rows are never flagged as duplicates of each other.
 *
 * @param {any} entry
 * @returns {string}
 */
export function tradeDuplicateKey(entry) {
  const day = parseRawCalendarDate(entry?.date)
  const code = text(entry?.code).toUpperCase()
  const action = normalizeTradeAction(entry?.action)
  const qty = positive(entry?.qty)
  const price = positive(entry?.price)
  if (!day || !code || !action || qty == null || price == null) return ''
  return `${day}|${code}|${action}|${qty}|${price}`
}

const SAME_BATCH_DUPLICATE_ISSUE = '這一批裡已經有一筆一樣的，可能重複，請確認不是重複貼上'

/**
 * Everything the app knows about securities, gathered once per screen.
 *
 * @param {{
 *   today: string,
 *   holdings?: any[],
 *   watchlist?: any[],
 *   marketQuotes?: Record<string, any> | null,
 *   tradeLog?: any[],
 *   auditTrades?: any[],
 *   officialNames?: ReadonlyMap<string, string>,
 *   aggregateOnly?: boolean,
 * }} sources
 * @returns {TradeKnowledge}
 */
export function buildTradeKnowledge({
  today,
  holdings = [],
  watchlist = [],
  marketQuotes = null,
  tradeLog = [],
  auditTrades = [],
  officialNames = OFFICIAL_SECURITY_NAMES,
  aggregateOnly = false,
}) {
  /** @type {Map<string, Set<string>>} */
  const names = new Map()
  /** @type {Map<string, Set<string>>} */
  const codesByName = new Map()
  /** @param {unknown} rawCode @param {unknown} rawName */
  const learn = (rawCode, rawName) => {
    const code = text(rawCode).toUpperCase()
    if (!code) return
    const known = names.get(code) ?? new Set()
    names.set(code, known)
    const name = text(rawName)
    // A holding saved without a name carries its code there.
    if (!name || name.toUpperCase() === code) return
    known.add(name)
    codesByName.set(nameKey(name), (codesByName.get(nameKey(name)) ?? new Set()).add(code))
  }
  const own = [...(holdings ?? []), ...(watchlist ?? [])].filter(Boolean)
  for (const item of own) learn(item.code, item.name)
  for (const [code, quote] of Object.entries(marketQuotes ?? {})) learn(code, quote?.name)
  for (const [code, name] of officialNames) learn(code, name)

  const heldQty = new Map()
  const invalidQtyCodes = new Set()
  for (const item of holdings ?? []) {
    const code = text(item?.code).toUpperCase()
    // Old data can hold one code twice; the sale reduces the first row, so check that one.
    if (!code || heldQty.has(code) || invalidQtyCodes.has(code)) continue
    if (isInvalidQtyLike(item)) {
      invalidQtyCodes.add(code)
      continue
    }
    heldQty.set(code, parseFormattedNumber(item?.qty) ?? 0)
  }

  return {
    today: normalizeTradingDayKey(today) ?? '',
    names,
    codesByName,
    priceOf: (code) => {
      const saved = own.find((item) => text(item.code).toUpperCase() === code && item.price)
      return positive(getCurrentPrice(code, marketQuotes, saved?.price))
    },
    heldQty,
    invalidQtyCodes,
    loggedTradeKeys: new Set(
      (() => {
        const undoneStamps = new Set(
          (Array.isArray(tradeLog) ? tradeLog : [])
            .filter(isUndoneTradeRow)
            .map((e) => text(e?.loggedAt))
            .filter(Boolean)
        )
        const activeAudit = (auditTrades ?? []).filter(
          (e) => !text(e?.loggedAt) || !undoneStamps.has(text(e?.loggedAt))
        )
        return [...filterActiveTradeLog(tradeLog), ...activeAudit]
          .map(tradeDuplicateKey)
          .filter(Boolean)
      })()
    ),
    officialNames,
    aggregateOnly: Boolean(aggregateOnly),
  }
}

/** @param {string} code @param {TradeKnowledge} known */
export function isKnownTradeCode(code, known) {
  return known.names.has(text(code).toUpperCase())
}

/** @param {string} code @param {TradeKnowledge} known */
function nameOf(code, known) {
  return [...(known.names.get(code) ?? [])][0] ?? ''
}

/** @param {string} code @param {TradeKnowledge} known */
function label(code, known) {
  if (known.aggregateOnly) return code
  return [code, nameOf(code, known)].filter(Boolean).join(' ')
}

/** @param {string} code @param {TradeKnowledge} known */
export function resolveKnownTradeName(code, known) {
  const key = text(code).toUpperCase()
  // The official list is public; a name taken from the holdings would say what is held.
  if (known?.aggregateOnly) return text(known.officialNames?.get(key))
  return nameOf(key, known)
}

/**
 * The rows to save. An aggregate-only wizard never shows a name it looked up in the holdings,
 * but the saved trade still needs one: events are hidden by matching saved names.
 * @param {any[]} rows @param {TradeKnowledge} known
 */
export function withSavedTradeNames(rows, known) {
  if (!known?.aggregateOnly) return rows
  return rows.map((row) => {
    const code = text(row?.code).toUpperCase()
    const written = text(row?.name)
    if (written && written.toUpperCase() !== code) return row
    const name = nameOf(code, known)
    return name ? { ...row, name } : row
  })
}

/**
 * Parse a YYYY-MM-DD / YYYY/MM/DD / YYYYMMDD date including years 1..1899 so
 * keyboard-typed partial years (0002-12-23) and ROC years typed in a 4-digit
 * input (0115-12-23) are preserved honestly instead of silently collapsing to
 * missing / today.
 *
 * @param {unknown} value
 * @returns {string | null}
 */
function parseRawCalendarDate(value) {
  const raw = text(value)
  if (!raw) return null
  const match =
    raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/) ?? raw.match(/^(\d{4})(\d{2})(\d{2})$/)
  if (!match) return null
  const year = toNullableNumber(match[1])
  const month = toNullableNumber(match[2])
  const day = toNullableNumber(match[3])
  if (year == null || month == null || day == null) return null
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return null
  const probe = new Date(0)
  probe.setUTCFullYear(year, month - 1, day)
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** @param {any} row @param {TradeKnowledge} known */
function checkCode(row, known) {
  const code = text(row.code).toUpperCase()
  const name = text(row.name)
  const problems = []
  if (!known.names.has(code)) {
    problems.push(
      `查不到代號 ${code || '（空白）'}，請核對。第一次買的 ETF 或權證也會這樣，核對過就可以`
    )
  }
  const written = nameKey(name)
  if (written && written !== nameKey(code)) {
    const owners = [...(known.codesByName.get(written) ?? [])]
    const ownNames = [...(known.names.get(code) ?? [])].map(nameKey)
    const isSame = ownNames.some((own) => own.includes(written) || written.includes(own))
    if (owners.length > 0 && !owners.includes(code)) {
      problems.push(
        known.aggregateOnly
          ? '代號和股名對不起來，請核對'
          : `${name} 的代號是 ${owners.join('、')}，這筆寫的是 ${code}`
      )
    } else if (owners.length === 0 && ownNames.length > 0 && !isSame) {
      problems.push(
        known.aggregateOnly
          ? '代號和股名對不起來，請核對'
          : `${code} 是 ${nameOf(code, known)}，這筆寫的是「${name}」`
      )
    }
  }
  const others = (row.otherCodes ?? []).filter(
    (/** @type {string} */ other) => other !== code && known.names.has(other)
  )
  if (others.length > 0) {
    if (known.aggregateOnly) {
      problems.push('這行還有其他代號，請核對哪一個才是代號')
    } else {
      const list = others.map((/** @type {string} */ other) => label(other, known)).join('、')
      problems.push(`這行還有 ${list}，請核對哪一個才是代號`)
    }
  }
  return problems
}

/** @param {string} from @param {string} to */
function daysBetween(from, to) {
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS
}

/** @param {any} row @param {string | null} day @param {TradeKnowledge} known */
function checkPrice(row, day, known) {
  const price = positive(row.price)
  if (price == null) return []
  const last = known.priceOf(text(row.code).toUpperCase())
  if (last == null) return [`沒有這檔的價格可以比，請核對每股 ${figure(price)} 元`]
  if (day && daysBetween(day, known.today) > PRICE_COMPARABLE_DAYS) {
    return [
      known.aggregateOnly
        ? `成交日超過 ${PRICE_COMPARABLE_DAYS} 天，沒辦法核對每股 ${figure(price)} 元`
        : `成交日超過 ${PRICE_COMPARABLE_DAYS} 天，沒辦法核對每股 ${figure(price)} 元（最近的價格是 ${figure(last)} 元）`,
    ]
  }
  if (Math.abs(price - last) <= last * MAX_PRICE_GAP) return []
  return [
    known.aggregateOnly
      ? '和最近的價格差很多，請核對'
      : `每股 ${figure(price)} 元，和最近的價格 ${figure(last)} 元差超過 25%`,
  ]
}

/**
 * The stated total next to quantity times price, fees and tax allowed. Null when a figure is missing.
 *
 * @param {any} row
 */
function compareAmount(row) {
  const stated = positive(row.statedAmount ?? row.amount)
  const qty = positive(row.qty)
  const price = positive(row.price)
  if (stated == null || qty == null || price == null) return null
  const total = qty * price
  const isSame = Math.abs(stated - total) <= Math.max(total * AMOUNT_TOLERANCE, MINIMUM_FEE)
  return { stated, total, isSame }
}

/** @param {any} row @param {TradeKnowledge} known */
function checkDuplicateInLog(row, known) {
  const key = tradeDuplicateKey(row)
  if (!key || !known.loggedTradeKeys?.has(key)) return []
  return ['日誌已經有一筆一樣的，請確認不是重複上傳']
}

/**
 * Whether the figure can only be a number of shares, though no unit was written. Either rule is enough:
 *   1. The stated total equals quantity times price.
 *   2. It is a sale, and what is held (plus same-batch buys) leaves 10x headroom below lots.
 *
 * @param {any} row @param {number} qty @param {number} heldQty @param {number} [boughtInBatch]
 */
function isSurelyShares(row, qty, heldQty, boughtInBatch = 0) {
  if (compareAmount(row)?.isSame) return true
  return row.action === '賣出' && qty <= heldQty && qty * 1000 > 10 * (heldQty + boughtInBatch)
}

/** @param {any} row @param {number} heldQty @param {number} [laterSameDayBuyQty] @param {number} [boughtInBatch] @param {boolean} [hasExplicitLaterBuyTime] @param {boolean} [aggregateOnly] */
function checkQuantity(
  row,
  heldQty,
  laterSameDayBuyQty = 0,
  boughtInBatch = 0,
  hasExplicitLaterBuyTime = false,
  aggregateOnly = false
) {
  const qty = positive(row.qty)
  if (qty == null) return []
  const problems = []
  if (row.qtyUnitAssumed && !isSurelyShares(row, qty, heldQty, boughtInBatch)) {
    problems.push(`數量沒寫張或股，先當成 ${figure(qty)} 股（1 張是 1,000 股）`)
  }
  if (!Number.isInteger(qty)) problems.push(`股數 ${figure(qty)} 不是整數`)
  if (row.action === '賣出' && qty > heldQty) {
    const orderHint =
      laterSameDayBuyQty > 0 && heldQty + laterSameDayBuyQty >= qty
        ? hasExplicitLaterBuyTime
          ? aggregateOnly
            ? '（同日較晚有買進，成交時間在賣出之後；系統不支援先賣後買的負庫存，若是先賣後買當沖請分成兩批先套用買進再補記賣出，或核對成交時間是否寫錯）'
            : `（同日較晚有買進 ${figure(laterSameDayBuyQty)} 股，成交時間在賣出之後；系統不支援先賣後買的負庫存，若是先賣後買當沖請分成兩批先套用買進再補記賣出，或核對成交時間是否寫錯）`
          : aggregateOnly
            ? '（同日後面有買進，可能是順序把賣出排在買進前面；若實際是先買後賣請把買進排在前面或補上成交時間，若是先賣後買當沖請先套用買進再補記賣出）'
            : `（同日後面有買進 ${figure(laterSameDayBuyQty)} 股，可能是順序把賣出排在買進前面；若實際是先買後賣請把買進排在前面或補上成交時間，若是先賣後買當沖請先套用買進再補記賣出）`
        : ''
    problems.push(
      aggregateOnly
        ? `賣出股數比持有的多${orderHint}，${REFUSED_LATER}`
        : `賣出 ${figure(qty)} 股，比持有的 ${figure(heldQty)} 股多${orderHint}，${REFUSED_LATER}`
    )
  }
  return problems
}

/** @param {string} day @param {TradeKnowledge} known */
function checkDay(day, known) {
  const shown = day.replaceAll('-', '/')
  const year = toNullableNumber(day.slice(0, 4)) ?? 0
  if (year < 1900) {
    if (year >= 1 && year <= 300) {
      return [
        `成交日 ${shown} 不是西元年（民國 ${year} 年請改填 ${year + 1911}），${REFUSED_LATER}`,
      ]
    }
    return [`成交日 ${shown} 年份無效，請填西元年，${REFUSED_LATER}`]
  }
  if (day > known.today) return [`成交日 ${shown} 還沒到`]
  if (day < EARLIEST_DAY) return [`成交日 ${shown} 太早，請核對年份`]
  if (isTradingDay(day)) return []
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay()
  const reason = weekday === 0 || weekday === 6 ? `星期${WEEKDAYS[weekday]}` : '休市日'
  return [`${shown} 是${reason}，股市沒開`]
}

/** @param {any} row @param {string | null} day @param {TradeKnowledge} known */
function checkDate(row, day, known) {
  // Asked once for the whole batch, see checkAssumedDate.
  if (row.dateAssumed) return []
  if (!day) return [`沒有成交日，會當成今天 ${known.today.replaceAll('-', '/')}`]
  return checkDay(day, known)
}

/**
 * The rows without a date of their own share one date and one question. Null when there are none that
 * would be applied.
 *
 * @param {any[]} rows
 * @param {TradeKnowledge} known
 * @returns {{ date: string, problems: string[] } | null}
 */
export function checkAssumedDate(rows, known) {
  const undated = rows.filter((row) => row?.dateAssumed && isApplicableTradeRow(row))
  if (undated.length === 0) return null
  const rawDate = text(undated[0].date)
  const day = parseRawCalendarDate(rawDate)
  if (!day) {
    return {
      date: rawDate,
      problems: [
        `有 ${undated.length} 筆沒寫成交日，空白會先當成今天 ${known.today.replaceAll('-', '/')}`,
      ],
    }
  }
  const shown = `${day === known.today ? '今天 ' : ' '}${day.replaceAll('-', '/')}`
  return {
    date: day,
    problems: [`有 ${undated.length} 筆沒寫成交日，先當成${shown}`, ...checkDay(day, known)],
  }
}

/** @param {any} row */
function checkAmount(row) {
  const amount = compareAmount(row)
  if (!amount || amount.isSame) return []
  return [`寫的金額是 ${figure(amount.stated)} 元，但股數乘價格是 ${figure(amount.total)} 元`]
}

/**
 * What does not fit, or cannot be confirmed, about one parsed row. An empty list means every part of
 * it agrees with something the app knows.
 *
 * @param {any} row
 * @param {TradeKnowledge} known
 * @param {{ heldQty?: number, laterSameDayBuyQty?: number, hasExplicitLaterBuyTime?: boolean, boughtInBatch?: number, readerIssues?: string[] }} [context] shares held right before this trade,
 *   and what the reader itself said about the row
 * @returns {string[]}
 */
export function checkTradeRow(
  row,
  known,
  {
    heldQty,
    laterSameDayBuyQty = 0,
    hasExplicitLaterBuyTime = false,
    boughtInBatch = 0,
    readerIssues = [],
  } = {}
) {
  const day = parseRawCalendarDate(row?.date)
  const comparableDay = normalizeTradingDayKey(row?.date)
  const code = text(row?.code).toUpperCase()
  const hasInvalidHeldQty =
    Boolean(known.invalidQtyCodes?.has(code)) && (row?.action === '買進' || row?.action === '賣出')
  const held = heldQty ?? known.heldQty.get(code) ?? 0
  const qtyProblems = hasInvalidHeldQty
    ? [`${label(code, known)} 存的股數讀不到，${UNAPPLICABLE_HOLDING_QTY_SUFFIX}`]
    : checkQuantity(
        row,
        held,
        laterSameDayBuyQty,
        boughtInBatch,
        hasExplicitLaterBuyTime,
        Boolean(known.aggregateOnly)
      )
  const problems = [
    ...readerIssues.filter((issue) => !SETTLED_HERE.has(issue)),
    ...checkCode(row, known),
    ...qtyProblems,
    ...checkPrice(row, comparableDay, known),
    ...checkAmount(row),
    ...checkDate(row, day, known),
    ...checkDuplicateInLog(row, known),
  ]
  return [...new Set(problems)]
}

/** Rows without a code, a quantity or a price are never applied. @param {any} row */
export function isApplicableTradeRow(row) {
  if (text(row?.code) === '') return false
  return parseManualTradeNumericInputs({ qty: row?.qty, price: row?.price }).valid
}

/**
 * Check a whole batch, in the order given. Sales are compared with the shares held at that point:
 * what is held now, plus the earlier trades of the batch.
 *
 * @param {any[]} rows
 * @param {TradeKnowledge} known
 * @param {any[]} [rowWarnings] what the reader said, by `sourceRowId`
 * @returns {string[][]}
 */
export function checkTradeRows(rows, known, rowWarnings = []) {
  const running = new Map(known.heldQty)
  /** @type {Map<string, Set<number>>} */
  const batchKeySources = new Map()
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex]
    const key = tradeDuplicateKey(row)
    if (!key) continue
    const sourceLine = Number.isInteger(row?.sourceIndex) ? row.sourceIndex : rowIndex
    const sources = batchKeySources.get(key) ?? new Set()
    sources.add(sourceLine)
    batchKeySources.set(key, sources)
  }
  /** @type {Map<any, string[]>} */
  const found = new Map()
  const ordered = /** @type {any[]} */ (sortTradeDraftsChronologically(rows))
  for (let orderIndex = 0; orderIndex < ordered.length; orderIndex += 1) {
    const row = ordered[orderIndex]
    const code = text(row?.code).toUpperCase()
    const rowDay = parseRawCalendarDate(row?.date)
    const heldQty = running.get(code) ?? 0
    const sellTimeKey = parseTradeTimeSortKey(row?.time)
    const laterSameDayBuys =
      row?.action === '賣出' && rowDay
        ? ordered
            .slice(orderIndex + 1)
            .filter(
              (later) =>
                text(later?.code).toUpperCase() === code &&
                parseRawCalendarDate(later?.date) === rowDay &&
                later?.action === '買進' &&
                isApplicableTradeRow(later)
            )
        : []
    const laterSameDayBuyQty = laterSameDayBuys.reduce(
      (sum, later) => sum + (positive(later?.qty) ?? 0),
      0
    )
    const hasExplicitLaterBuyTime =
      sellTimeKey != null &&
      laterSameDayBuys.length > 0 &&
      laterSameDayBuys.every((later) => {
        const buyKey = parseTradeTimeSortKey(later?.time)
        return buyKey != null && sellTimeKey < buyKey
      })
    const boughtInBatch = ordered
      .filter(
        (other) =>
          other?.action === '買進' &&
          text(other?.code).toUpperCase() === code &&
          isApplicableTradeRow(other)
      )
      .reduce(
        (sum, other) => sum + (positive(other?.qty) ?? 0) * (other?.qtyUnitAssumed ? 1000 : 1),
        0
      )
    const readerIssues = rowWarnings
      .filter((warning) => warning?.sourceRowId && warning.sourceRowId === row?.sourceRowId)
      .flatMap((warning) => warning.issues ?? [])
    const rowProblems = checkTradeRow(row, known, {
      heldQty,
      laterSameDayBuyQty,
      hasExplicitLaterBuyTime,
      boughtInBatch,
      readerIssues,
    })
    const batchKey = tradeDuplicateKey(row)
    if (batchKey && (batchKeySources.get(batchKey)?.size ?? 0) > 1) {
      found.set(row, [...new Set([...rowProblems, SAME_BATCH_DUPLICATE_ISSUE])])
    } else {
      found.set(row, rowProblems)
    }
    const qty = isApplicableTradeRow(row) ? (positive(row.qty) ?? 0) : 0
    if (!known.invalidQtyCodes?.has(code)) {
      if (row?.action === '買進') running.set(code, heldQty + qty)
      if (row?.action === '賣出' && qty <= heldQty) running.set(code, heldQty - qty)
    }
  }
  return rows.map((row) => found.get(row) ?? [])
}

/** @param {string} problem */
function withoutFigures(problem) {
  return problem.replace(/\d[\d,.]*/g, '')
}

/** @param {string} problem */
export function needsTick(problem) {
  return !problem.endsWith(REFUSED_LATER) && !problem.endsWith(UNAPPLICABLE_HOLDING_QTY_SUFFIX)
}

/** @param {string[]} problems @param {unknown} checked the problems on screen when the tick was given */
export function areProblemsChecked(problems, checked) {
  const seen = (Array.isArray(checked) ? checked : []).map(withoutFigures)
  return problems.filter(needsTick).every((problem) => seen.includes(withoutFigures(problem)))
}

/**
 * The owner's tick covers the problems that were on screen when it was given. Another problem needs
 * another tick; the same one with a fresher quote in it does not. An edit clears the tick, so a figure
 * of the row itself never changes under it.
 *
 * @param {any} row
 * @param {string[]} problems
 */
export function isTradeRowSettled(row, problems) {
  return !isApplicableTradeRow(row) || areProblemsChecked(problems, row.checkedProblems)
}

/**
 * The row read back as one sentence: 12/23 買進 台積電 2330，1,000 股，每股 950 元，共 950,000 元.
 *
 * @param {any} row
 * @param {TradeKnowledge} known
 */
export function describeTradeRow(row, known) {
  const day = parseRawCalendarDate(row?.date) ?? known.today
  const isThisYear = day.slice(0, 4) === known.today.slice(0, 4)
  const shownDay = day.slice(isThisYear ? 5 : 0).replaceAll('-', '/')
  const code = text(row?.code)
  const written = text(row?.name)
  const name =
    written && written !== code
      ? written
      : known?.aggregateOnly
        ? ''
        : nameOf(code.toUpperCase(), known)
  const qty = positive(row?.qty)
  const price = positive(row?.price)
  const stock = [name, code].filter(Boolean).join(' ')
  return [
    `${shownDay} ${text(row?.action) || '（還沒選買賣）'} ${stock}`,
    qty == null ? '（還沒有股數）' : `${figure(qty)} 股`,
    price == null ? '（還沒有價格）' : `每股 ${figure(price)} 元`,
    ...(qty != null && price != null ? [`共 ${figure(qty * price)} 元`] : []),
  ].join('，')
}
