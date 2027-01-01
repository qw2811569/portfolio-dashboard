import { PORTFOLIO_ALIAS_TO_SUFFIX } from '../constants.js'
import { API_ENDPOINTS } from './apiEndpoints.js'
import { isInvalidQtyLike } from './holdingDisplayMetrics.js'
import { applyTradeEntryToHoldings, calculateBuyWeightedAverageCost } from './holdings.js'
import {
  recordUnsavedHoldingsTradeBatch,
  requestImmediateHoldingsCloudSave,
} from './holdingsSync.js'
import { parseFormattedNumber, roundDecimal, toNullableNumber } from './numericUtils.js'
import { isHostSyncedPortfolio, readMeLists } from './portfolioListsLocal.js'
import {
  EMPTY_PORTFOLIO_LISTS,
  filterActiveTradeLog,
  mergeLists,
  timeOf,
} from './portfolioListsMerge.js'
import { requestPortfolioListsSync } from './portfolioListsSync.js'
import { pfKey, SEED_FALLBACK_FLAG } from './portfolioUtils.js'
import {
  buildTradeLogEntries,
  findSameDayOrderAssumptions,
  formatSameDayOrderNote,
  normalizeTradeAction,
  normalizeTradeDate,
  normalizeTradeNumber,
  normalizeTradeNumericText,
  parseTradeTimeSortKey,
  sortTradeDraftsChronologically,
} from './tradeParseUtils.js'
import { normalizeTradingDayKey, todayStorageDate } from './datetime.js'

export const TRADE_AUDIT_TIMEOUT_MS = 10_000
const TRADE_LOG_CLOCK_SKEW_GUARD_MS = 10 * 60 * 1000
// Memory-only per-portfolio record of the most recent batch applied in this page session.
// Never persisted to localStorage or synced to the host, so a reload clears it automatically.
const lastSessionTradeBatchByPortfolio = new Map()

function readTrimmedStamp(value) {
  return typeof value === 'string' ? value.trim() : ''
}

export function getLastSessionTradeBatch(portfolioId) {
  const pid = String(portfolioId || '').trim()
  if (!pid) return null
  const entry = lastSessionTradeBatchByPortfolio.get(pid)
  return entry
    ? {
        batchLoggedAt: entry.batchLoggedAt,
        priorBatchLoggedAts: [...entry.priorBatchLoggedAts],
      }
    : null
}

export function clearLastSessionTradeBatch(portfolioId) {
  if (portfolioId === undefined) {
    lastSessionTradeBatchByPortfolio.clear()
    return
  }
  const pid = String(portfolioId || '').trim()
  if (pid) lastSessionTradeBatchByPortfolio.delete(pid)
}

function resolveMonotonicTradeLogNow(now, tradeLog) {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) return now
  const nowEpoch = now.getTime()
  let latestEpoch = -Infinity
  for (const row of Array.isArray(tradeLog) ? tradeLog : []) {
    const epoch = timeOf(row?.loggedAt)
    if (epoch > 0 && epoch > latestEpoch) {
      latestEpoch = epoch
    }
  }
  const skewMs = latestEpoch - nowEpoch
  if (skewMs >= 0 && skewMs <= TRADE_LOG_CLOCK_SKEW_GUARD_MS) {
    return new Date(latestEpoch + 1)
  }
  return now
}

function normalizeCodeKey(code) {
  return String(code || '')
    .trim()
    .toUpperCase()
}

// What the reader and the row check note about a row on its way in. None of it is part of the trade.
const CHECK_NOTES = [
  'checkedProblems',
  'dateAssumed',
  'otherCodes',
  'qtyUnitAssumed',
  'statedAmount',
  'rawInvalidDate',
]

function withoutCheckNotes(trade) {
  return Object.fromEntries(Object.entries(trade).filter(([key]) => !CHECK_NOTES.includes(key)))
}

function normalizeTrades(trades = []) {
  // Audit Phase 3A R2 (Codex R1 P1 incomplete) — pre-R2 the filter
  // used `Number(trade.qty) || 0 > 0`, accepting boolean `true` as
  // `1 > 0` = valid trade. Strict coercion now drops boolean / null /
  // 'N/A' / empty qty + price BEFORE accept; real 0 stays rejected
  // because trades must have positive qty + price to apply.
  const normalized = (Array.isArray(trades) ? trades : []).reduce((acc, trade, inputIndex) => {
    if (!String(trade?.code || '').trim()) return acc
    const rawQtyUnit = normalizeTradeNumericText(trade?.qtyUnit).trim().toLowerCase()
    const qtyMultiplier = /^(?:張|lots?)$/.test(rawQtyUnit) ? 1000 : 1
    const rawQtyHasUnit = typeof trade?.qty === 'string' && /[股張元$]/.test(trade.qty)
    const parsedQty =
      qtyMultiplier === 1 && !rawQtyHasUnit
        ? parseFormattedNumber(trade?.qty)
        : normalizeTradeNumber(trade?.qty) * qtyMultiplier
    const qty = parsedQty != null && parsedQty > 0 && Number.isInteger(parsedQty) ? parsedQty : null
    const rawPriceHasUnit = typeof trade?.price === 'string' && /[股張元$]/.test(trade.price)
    const price = rawPriceHasUnit
      ? normalizeTradeNumber(trade?.price)
      : parseFormattedNumber(trade?.price)
    const action = normalizeTradeAction(trade?.action)
    if (qty == null || price == null || price <= 0 || !action) return acc
    const sourceIndex =
      Number.isInteger(trade?.sourceIndex) && trade.sourceIndex >= 0
        ? trade.sourceIndex
        : inputIndex
    const sourceRowId = String(trade?.sourceRowId || '').trim() || `source-row-${sourceIndex + 1}`
    const rawDateText = String(trade?.date ?? '').trim()
    const rawYearMatch = rawDateText.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/)
    const rawYear = rawYearMatch ? toNullableNumber(rawYearMatch[1]) : null
    const rawInvalidDate =
      rawYearMatch && rawYear != null && rawYear < 1900
        ? `${rawYearMatch[1]}/${rawYearMatch[2].padStart(2, '0')}/${rawYearMatch[3].padStart(2, '0')}`
        : ''
    acc.push({
      ...withoutCheckNotes(trade),
      sourceRowId,
      sourceIndex,
      code: String(trade.code || '').trim(),
      name: String(trade.name || trade.code || '').trim(),
      action,
      qty,
      qtyUnit: 'shares',
      price,
      date: normalizeTradeDate(trade?.date, todayStorageDate()),
      ...(rawInvalidDate ? { rawInvalidDate } : {}),
    })
    return acc
  }, [])
  return sortTradeDraftsChronologically(normalized)
}

function createTradeMissingPortfolioIdError() {
  return Object.assign(new Error('trade portfolioId is required'), {
    status: 400,
    code: 'trade_portfolio_id_required',
    publicMessage: '不知道要記到哪個組合，這筆沒有記',
  })
}

function createTradeDisclaimerRequiredError() {
  return Object.assign(new Error('trade disclaimer acknowledgement is required'), {
    status: 428,
    code: 'trade_disclaimer_required',
    publicMessage: '套用前需先簽署使用聲明。',
  })
}

function normalizeDisclaimerAckedAt(value) {
  const raw = String(value || '').trim()
  if (!raw) throw createTradeDisclaimerRequiredError()
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) throw createTradeDisclaimerRequiredError()
  return parsed.toISOString()
}

function normalizeAppliedAt(now) {
  const parsed = now instanceof Date ? now : new Date(now || Date.now())
  if (Number.isNaN(parsed.getTime())) return new Date().toISOString()
  return parsed.toISOString()
}

function buildSellOvershootWarning({
  trade,
  index,
  availableQty,
  requestedQty,
  laterSameDayBuyQty = 0,
  hasExplicitLaterBuyTime = false,
  aggregateOnly = false,
  userTypedName = '',
}) {
  const code = String(trade?.code || '').trim()
  const rawName = aggregateOnly ? userTypedName : String(trade?.name || code).trim()
  const name = rawName && rawName !== code ? rawName : aggregateOnly ? '' : code
  const label = name && name !== code ? `${code} ${name}` : code
  const orderSuspected = laterSameDayBuyQty > 0 && availableQty + laterSameDayBuyQty >= requestedQty
  const orderNote = orderSuspected
    ? hasExplicitLaterBuyTime
      ? aggregateOnly
        ? `同日較晚有 ${label} 買進（成交時間在賣出之後）。系統不支援盤中先賣後買的負庫存；若是先賣後買當沖，請先勾選排除這筆賣出並套用買進，完成後再單獨補記這筆賣出（或確認成交時間是否填錯）。`
        : `同日較晚有 ${label} 買進 ${laterSameDayBuyQty.toLocaleString()} 股（成交時間在賣出之後）。系統不支援盤中先賣後買的負庫存；若是先賣後買當沖，請先勾選排除這筆賣出並套用買進，完成後再單獨補記這筆賣出（或確認成交時間是否填錯）。`
      : aggregateOnly
        ? `同日後面有 ${label} 買進，可能是順序把賣出排在買進前面；若實際是先買後賣，請返回重貼把買進排在前面或補上成交時間，不要直接排除賣出；若是先賣後買當沖，請先套用買進再補記賣出。`
        : `同日後面有 ${label} 買進 ${laterSameDayBuyQty.toLocaleString()} 股，可能是順序把賣出排在買進前面；若實際是先買後賣，請返回重貼把買進排在前面或補上成交時間，不要直接排除賣出；若是先賣後買當沖，請先套用買進再補記賣出。`
    : ''
  return {
    type: 'sell-overshoot',
    index,
    sourceIndex: Number.isInteger(trade?.sourceIndex) ? trade.sourceIndex : index,
    sourceRowId: String(trade?.sourceRowId || '').trim() || `source-row-${index + 1}`,
    code,
    name,
    requestedQty,
    availableQty,
    ...(orderSuspected ? { orderSuspected: true } : {}),
    message: aggregateOnly
      ? `賣出股數比持有的多，套用時會被擋下。${orderNote}`
      : `${label} 賣出 ${requestedQty.toLocaleString()} 股，但目前持有 ${availableQty.toLocaleString()} 股。${orderNote}`,
  }
}

function buildInvalidDateWarning({ trade, index }) {
  const code = String(trade?.code || '').trim()
  const name = String(trade?.name || code).trim()
  const label = name && name !== code ? `${code} ${name}` : code
  const rawDate = String(trade?.rawInvalidDate || '').trim()
  const year = toNullableNumber(rawDate.slice(0, 4)) ?? 0
  const hint =
    year >= 1 && year <= 300 ? `（民國 ${year} 年請改填 ${year + 1911}）` : '（請改填有效的西元年）'
  return {
    type: 'invalid-date',
    index,
    sourceIndex: Number.isInteger(trade?.sourceIndex) ? trade.sourceIndex : index,
    sourceRowId: String(trade?.sourceRowId || '').trim() || `source-row-${index + 1}`,
    code,
    name,
    message: `${label} 成交日 ${rawDate} 不是西元年${hint}。`,
  }
}

function buildInvalidHoldingQtyWarning({
  trade,
  holding,
  index,
  aggregateOnly = false,
  userTypedName = '',
}) {
  const code = String(trade?.code || holding?.code || '').trim()
  const rawName = aggregateOnly
    ? userTypedName
    : String(holding?.name || trade?.name || code).trim()
  const name = rawName && rawName !== code ? rawName : aggregateOnly ? '' : code
  const label = name && name !== code ? `${code} ${name}` : code
  return {
    type: 'invalid-holding-qty',
    index,
    sourceIndex: Number.isInteger(trade?.sourceIndex) ? trade.sourceIndex : index,
    sourceRowId: String(trade?.sourceRowId || '').trim() || `source-row-${index + 1}`,
    code,
    name,
    message: `${label} 存的股數讀不到，這筆先記不了。把這筆勾掉，其他筆可以照記。`,
  }
}

function buildTradeApplyRowError(warning) {
  return {
    ...warning,
    errorCode:
      warning?.type === 'invalid-holding-qty'
        ? 'holding_qty_invalid'
        : warning?.type === 'sell-overshoot'
          ? 'sell_overshoot'
          : warning?.type === 'invalid-date'
            ? 'trade_date_invalid'
            : 'trade_row_invalid',
    selectable: true,
  }
}

function detectTradeApplyWarnings({
  holdings = [],
  trades = [],
  aggregateOnly = false,
  userTypedNameByCode = new Map(),
} = {}) {
  const invalidQtyHoldingByCode = new Map()
  const qtyByCode = new Map()
  for (const holding of Array.isArray(holdings) ? holdings : []) {
    const codeKey = normalizeCodeKey(holding?.code)
    if (!codeKey) continue
    // Same row applyTradeEntryToHoldings will change: the first one with this code.
    if (qtyByCode.has(codeKey) || invalidQtyHoldingByCode.has(codeKey)) continue
    if (isInvalidQtyLike(holding)) {
      invalidQtyHoldingByCode.set(codeKey, holding)
      continue
    }
    qtyByCode.set(codeKey, parseFormattedNumber(holding?.qty) ?? 0)
  }
  const warnedInvalidQtyCodes = new Set()
  const warnings = []

  trades.forEach((trade, index) => {
    const codeKey = normalizeCodeKey(trade?.code)
    if (!codeKey) return
    if (trade?.rawInvalidDate) {
      warnings.push(buildInvalidDateWarning({ trade, index }))
    }
    const invalidHolding = invalidQtyHoldingByCode.get(codeKey)
    if (invalidHolding && (trade.action === '買進' || trade.action === '賣出')) {
      if (!warnedInvalidQtyCodes.has(codeKey)) {
        warnedInvalidQtyCodes.add(codeKey)
        warnings.push(
          buildInvalidHoldingQtyWarning({
            trade,
            holding: invalidHolding,
            index,
            aggregateOnly,
            userTypedName: userTypedNameByCode.get(codeKey) || '',
          })
        )
      }
      return
    }
    const currentQty = qtyByCode.get(codeKey) ?? 0
    const qty = toNullableNumber(trade?.qty) ?? 0

    if (trade.action === '買進') {
      qtyByCode.set(codeKey, currentQty + qty)
      return
    }

    if (trade.action === '賣出') {
      if (qty > currentQty) {
        const sellTimeKey = parseTradeTimeSortKey(trade?.time)
        const laterSameDayBuys = trades
          .slice(index + 1)
          .filter(
            (later) =>
              normalizeCodeKey(later?.code) === codeKey &&
              String(later?.date || '').trim() === String(trade?.date || '').trim() &&
              later?.action === '買進'
          )
        const laterSameDayBuyQty = laterSameDayBuys.reduce(
          (sum, later) => sum + (toNullableNumber(later?.qty) ?? 0),
          0
        )
        const hasExplicitLaterBuyTime =
          sellTimeKey != null &&
          laterSameDayBuys.length > 0 &&
          laterSameDayBuys.every((later) => {
            const buyKey = parseTradeTimeSortKey(later?.time)
            return buyKey != null && sellTimeKey < buyKey
          })
        warnings.push(
          buildSellOvershootWarning({
            trade,
            index,
            availableQty: currentQty,
            requestedQty: qty,
            laterSameDayBuyQty,
            hasExplicitLaterBuyTime,
            aggregateOnly,
            userTypedName: userTypedNameByCode.get(codeKey) || '',
          })
        )
        return
      }
      qtyByCode.set(codeKey, currentQty - qty)
    }
  })

  return warnings
}

function createTradeApplyBlockedError(blockReasons = [], errors = []) {
  const rowErrors = Array.isArray(errors) ? errors : []
  return Object.assign(new Error(blockReasons[0] || 'trade apply blocked'), {
    status: 422,
    code: 'trade_apply_blocked',
    publicMessage: blockReasons.join('；') || '交易內容無法套用。',
    applied: false,
    blockReasons,
    // Keep one canonical per-row collection (`errors`) while retaining the
    // explicit alias for callers that distinguish row errors from transport
    // errors. Both point to the same immutable decision set: persist never
    // auto-applies the remaining rows.
    errors: rowErrors,
    rowErrors,
  })
}

function createTradeApplyStorageError(cause) {
  return Object.assign(new Error('trade apply localStorage persistence failed'), {
    status: 507,
    code: 'trade_local_storage_failed',
    publicMessage: '本機儲存失敗（空間不足？），未寫入部位，請清理空間後重試',
    cause,
  })
}

function restoreLocalStorageValue(storage, key, previousValue) {
  if (previousValue == null) {
    storage.removeItem(key)
    return
  }
  storage.setItem(key, previousValue)
}

export function stripSeedFallbackFlag(rows) {
  return (Array.isArray(rows) ? rows : []).map((row) => {
    if (!row || typeof row !== 'object' || !(SEED_FALLBACK_FLAG in row)) return row
    const next = { ...row }
    delete next[SEED_FALLBACK_FLAG]
    return next
  })
}

export function persistTradeApplyStorage({ portfolioId, holdings, tradeLog }) {
  if (typeof window === 'undefined' || !window.localStorage) return tradeLog

  const storage = window.localStorage
  const holdingsKey = pfKey(portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.holdings)
  const tradeLogKey = pfKey(portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.tradeLog)
  const previousHoldings = storage.getItem(holdingsKey)
  const previousTradeLog = storage.getItem(tradeLogKey)
  const nextTradeLog = isHostSyncedPortfolio(portfolioId)
    ? mergeLists(readMeLists(), { ...EMPTY_PORTFOLIO_LISTS, tradeLog }).tradeLog
    : tradeLog
  const holdingsPayload = JSON.stringify(holdings)
  const tradeLogPayload = JSON.stringify(nextTradeLog)
  let wroteHoldings = false

  try {
    storage.setItem(holdingsKey, holdingsPayload)
    wroteHoldings = true
    storage.setItem(tradeLogKey, tradeLogPayload)
  } catch (err) {
    if (wroteHoldings) {
      try {
        restoreLocalStorageValue(storage, holdingsKey, previousHoldings)
        restoreLocalStorageValue(storage, tradeLogKey, previousTradeLog)
      } catch {
        // Keep the original storage failure as the public error source.
      }
    }
    throw createTradeApplyStorageError(err)
  }
  return nextTradeLog
}

/**
 * Realised profit and loss of one sale: quantity × (price − average cost held at
 * that moment). The fee and tax of the sale are not deducted, and the pages that
 * show the figure say so. An unknown average cost gives `realized: null` with a
 * note, never a figure that treats the missing cost as 0.
 *
 * @param {any[]} rows holdings right before this trade
 * @param {any} trade normalised trade
 */
function withSaleResult(rows, trade, exactAverageCost) {
  // A parsed row can carry fields of the same name; only this function may set them.
  const rest = { ...trade }
  delete rest.realized
  delete rest.realizedCost
  delete rest.realizedNote
  if (rest.action !== '賣出') return rest
  const restCodeKey = normalizeCodeKey(rest.code)
  const held = rows.find((row) => normalizeCodeKey(row?.code) === restCodeKey)
  const averageCost =
    exactAverageCost !== undefined ? exactAverageCost : toNullableNumber(held?.cost)
  if (averageCost == null) return { ...rest, realized: null, realizedNote: 'cost-unknown' }
  return {
    ...rest,
    realized: roundDecimal(rest.qty * (rest.price - averageCost), 2),
    realizedCost: Math.round(averageCost * 10000) / 10000,
  }
}

function summarizeSaleResults(trades) {
  const sales = trades.filter((trade) => trade.action === '賣出')
  const known = sales.filter((trade) => trade.realized != null)
  const total = known.reduce((sum, trade) => sum + trade.realized, 0)
  return {
    realizedPnl: sales.length > 0 && known.length === 0 ? null : roundDecimal(total, 2),
    realizedUnknownCount: sales.length - known.length,
  }
}

export const LATE_BACKFILL_TRADE_NOTE = '這筆比日誌裡最近一筆早，損益會用現在的均價算。'

/**
 * Pure detector for late-backfilled trades (#6): warns (without changing PnL math)
 * when any trade in the batch is dated strictly earlier than the newest entry in `tradeLog`.
 *
 * @param {{ trades?: any[], tradeLog?: any[] }} params
 * @returns {string}
 */
export function detectLateBackfillTradeNote({ trades = [], tradeLog = [] } = {}) {
  const latestLoggedDay = filterActiveTradeLog(tradeLog)
    .map((entry) => normalizeTradingDayKey(entry?.date))
    .filter(Boolean)
    .sort()
    .at(-1)
  if (!latestLoggedDay) return ''

  const hasEarlierTrade = (Array.isArray(trades) ? trades : []).some((trade) => {
    const day = normalizeTradingDayKey(trade?.date)
    return Boolean(day && day < latestLoggedDay)
  })
  return hasEarlierTrade ? LATE_BACKFILL_TRADE_NOTE : ''
}

/**
 * Return true when a trade is a buy whose `fee` cannot be parsed as a non-negative number
 * (missing key, null, empty string, em-dash, or negative). Explicit `0` and comma-formatted
 * values like `"1,353"` count as filled.
 *
 * @param {unknown} trade
 * @returns {boolean}
 */
export function isBuyTradeMissingFee(trade) {
  if (!trade || typeof trade !== 'object') return false
  if (normalizeTradeAction(trade.action) !== '買進') return false
  const parsedFee = parseFormattedNumber(trade.fee)
  return parsedFee == null || parsedFee < 0
}

/**
 * Return true when a trade is a buy whose `tax` cannot be parsed as a non-negative number
 * (missing key, null, empty string, em-dash, boolean, or negative). Explicit `0` and comma-formatted
 * values like `"1,353"` count as filled.
 *
 * @param {unknown} trade
 * @returns {boolean}
 */
export function isBuyTradeMissingTax(trade) {
  if (!trade || typeof trade !== 'object') return false
  if (normalizeTradeAction(trade.action) !== '買進') return false
  const parsedTax = parseFormattedNumber(trade.tax)
  return parsedTax == null || parsedTax < 0
}

export function previewTradeApply({
  holdings = [],
  trades = [],
  marketQuotes = null,
  tradeLog = [],
  aggregateOnly = false,
} = {}) {
  const userTypedNameByCode = new Map()
  for (const rawTrade of Array.isArray(trades) ? trades : []) {
    const code = normalizeCodeKey(rawTrade?.code)
    const rawName = String(rawTrade?.name || '').trim()
    if (code && rawName && normalizeCodeKey(rawName) !== code)
      userTypedNameByCode.set(code, rawName)
  }
  const normalizedTrades = normalizeTrades(trades)
  const before = Array.isArray(holdings) ? holdings : []
  const sameDayOrderAssumptions = findSameDayOrderAssumptions(normalizedTrades)
  const sameDayOrderNote = formatSameDayOrderNote(sameDayOrderAssumptions)
  const lateBackfillNote = detectLateBackfillTradeNote({
    trades: normalizedTrades,
    tradeLog,
  })
  const warnings = detectTradeApplyWarnings({
    holdings: before,
    trades: normalizedTrades,
    aggregateOnly,
    userTypedNameByCode,
  })
  const errors = warnings.map(buildTradeApplyRowError)
  const blockReasons = warnings.map((warning) => warning.message)
  const exactBook = new Map(
    before.map((holding) => [
      normalizeCodeKey(holding?.code),
      {
        qty: parseFormattedNumber(holding?.qty) ?? 0,
        cost: parseFormattedNumber(holding?.cost),
      },
    ])
  )
  const appliedTrades = []
  const after = normalizedTrades.reduce((rows, trade) => {
    const code = normalizeCodeKey(trade?.code)
    const current = exactBook.get(code) ?? { qty: 0, cost: null }
    const qty = parseFormattedNumber(trade?.qty) ?? 0
    const price = parseFormattedNumber(trade?.price) ?? 0
    const fee = Math.max(0, parseFormattedNumber(trade?.fee) ?? 0)
    const tax = Math.max(0, parseFormattedNumber(trade?.tax) ?? 0)
    if (trade.action === '賣出') {
      appliedTrades.push(withSaleResult(rows, trade, current.cost))
      const nextQty = Math.max(0, current.qty - qty)
      if (nextQty === 0) exactBook.delete(code)
      else exactBook.set(code, { qty: nextQty, cost: current.cost })
    } else {
      appliedTrades.push(withSaleResult(rows, trade, undefined))
      const nextQty = current.qty + qty
      const nextCost =
        qty > 0
          ? calculateBuyWeightedAverageCost({
              existingQty: current.qty,
              existingCost: current.cost,
              buyQty: qty,
              buyPrice: price,
              fee,
              tax,
            })
          : current.qty > 0
            ? current.cost
            : null
      exactBook.set(code, { qty: nextQty, cost: nextCost })
    }
    return applyTradeEntryToHoldings(rows, trade, marketQuotes)
  }, before)
  const saleSummary = summarizeSaleResults(appliedTrades)
  const missingBuyFeeCount = normalizedTrades.filter((trade) => isBuyTradeMissingFee(trade)).length
  const missingBuyTaxCount = normalizedTrades.filter((trade) => isBuyTradeMissingTax(trade)).length
  const beforeByCode = new Map(before.map((holding) => [normalizeCodeKey(holding?.code), holding]))
  const afterByCode = new Map(after.map((holding) => [normalizeCodeKey(holding?.code), holding]))
  const codes = Array.from(new Set([...beforeByCode.keys(), ...afterByCode.keys()])).sort()

  return {
    before,
    after,
    trades: appliedTrades,
    sameDayOrderAssumptions,
    sameDayOrderAssumed: sameDayOrderAssumptions.length > 0,
    sameDayOrderNote,
    lateBackfillNote,
    // A blocked batch sells more than is held, so no part of it has a result yet.
    realizedPnl: blockReasons.length > 0 ? null : saleSummary.realizedPnl,
    realizedUnknownCount: saleSummary.realizedUnknownCount,
    missingBuyFeeCount,
    missingBuyTaxCount,
    warnings,
    errors,
    blockReasons,
    changes: codes
      .map((code) => {
        const prev = beforeByCode.get(code) || null
        const next = afterByCode.get(code) || null
        // Audit Phase 3A R3 (Codex R2 P1) — corrupted holdings with
        // `qty: true` / `value: true` previously showed `beforeQty: 1`
        // / `beforeValue: 1` in trade preview via `Number(true) === 1`.
        // Strict coercion now collapses boolean / null / 'N/A' to 0
        // so preview reflects honest "missing data" not fake "1 share".
        const prevQty = toNullableNumber(prev?.qty) ?? 0
        const nextQty = toNullableNumber(next?.qty) ?? 0
        // ROOT-A: distinguish an EMPTY/absent side (qty<=0 → genuinely $0) from a HELD position whose
        // price is unresolvable (qty>0 && value missing → null → preview card shows 「市值 —」). Keying off
        // value alone conflated them, so a brand-new buy's before side and a sold-out after side (both
        // qty 0) showed 「市值 —」 instead of the correct 「市值 0」 (Codex R2 P1). A corrupt qty (`true`)
        // collapses to 0 → empty side → $0, preserving the Audit-Phase-3A intent (no fake "1 share").
        const sideValue = (row, qty) => (qty <= 0 ? 0 : toNullableNumber(row?.value))
        const prevValue = sideValue(prev, prevQty)
        const nextValue = sideValue(next, nextQty)
        const beforeValue = prevValue == null ? null : Math.round(prevValue)
        const afterValue = nextValue == null ? null : Math.round(nextValue)
        // null === null (both missing) counts as "unchanged"; a missing↔priced flip is a real change.
        if (prevQty === nextQty && beforeValue === afterValue) return null
        return {
          code: next?.code || prev?.code || code,
          name: aggregateOnly
            ? userTypedNameByCode.get(code) || ''
            : next?.name || prev?.name || code,
          beforeQty: prevQty,
          afterQty: nextQty,
          beforeValue,
          afterValue,
        }
      })
      .filter(Boolean),
  }
}

/**
 * @param {{
 *   portfolioId?: string,
 *   holdings?: any[],
 *   tradeLog?: any[],
 *   setHoldings?: (next: any[]) => void,
 *   setTradeLog?: (next: any[]) => void,
 *   trades?: any[],
 *   tradeDate?: string,
 *   marketQuotes?: any,
 *   now?: Date,
 *   disclaimerAckedAt?: string,
 * }} [options]
 */
export async function persistTradeApply({
  portfolioId,
  holdings,
  tradeLog,
  setHoldings,
  setTradeLog,
  trades = [],
  tradeDate = todayStorageDate(),
  marketQuotes = null,
  aggregateOnly = false,
  now = new Date(),
  disclaimerAckedAt = '',
  // B-NEW-001 (full-sweep 2026-05-25): optional free-text note from
  // the Step 2 textarea. When non-empty, it flows through the trade
  // log entries as the `交易備註` memo answer so subsequent reviews
  // see the note alongside the trade. Pre-B-NEW-001 the textarea was
  // disabled and any typing was silently discarded.
  tradeNote = '',
  auditTimeoutMs = TRADE_AUDIT_TIMEOUT_MS,
} = {}) {
  const normalizedPortfolioId = String(portfolioId || '').trim()
  if (!normalizedPortfolioId) {
    throw createTradeMissingPortfolioIdError()
  }
  const normalizedDisclaimerAckedAt = normalizeDisclaimerAckedAt(disclaimerAckedAt)
  const appliedAt = normalizeAppliedAt(now)
  const preview = previewTradeApply({ holdings, trades, marketQuotes, aggregateOnly })
  if (preview.blockReasons.length > 0) {
    throw createTradeApplyBlockedError(preview.blockReasons, preview.errors)
  }
  const parsed = { trades: preview.trades }
  const normalizedNote = String(tradeNote || '').trim()
  const memoQuestions = normalizedNote ? ['交易備註'] : []
  const memoAnswers = normalizedNote ? [normalizedNote] : []
  const beforeTradeLog = Array.isArray(tradeLog) ? tradeLog : []
  const entryNow = resolveMonotonicTradeLogNow(now, beforeTradeLog)
  const entries = buildTradeLogEntries({
    parsed,
    tradeDate,
    memoQuestions,
    memoAnswers,
    now: entryNow,
  })
  const nextTradeLog = [...entries, ...beforeTradeLog]

  const nextHoldings = stripSeedFallbackFlag(preview.after)

  const persistedTradeLog = persistTradeApplyStorage({
    portfolioId: normalizedPortfolioId,
    holdings: nextHoldings,
    tradeLog: nextTradeLog,
  })
  const sessionBatchLoggedAt = readTrimmedStamp(entries[0]?.loggedAt)
  if (sessionBatchLoggedAt) {
    const priorBatchLoggedAts = [
      ...new Set(beforeTradeLog.map((row) => readTrimmedStamp(row?.loggedAt)).filter(Boolean)),
    ]
    lastSessionTradeBatchByPortfolio.set(normalizedPortfolioId, {
      batchLoggedAt: sessionBatchLoggedAt,
      priorBatchLoggedAts,
    })
    if (isHostSyncedPortfolio(normalizedPortfolioId)) {
      recordUnsavedHoldingsTradeBatch(normalizedPortfolioId, sessionBatchLoggedAt)
    }
  }
  requestImmediateHoldingsCloudSave(normalizedPortfolioId)
  if (isHostSyncedPortfolio(normalizedPortfolioId)) {
    requestPortfolioListsSync({ immediate: true })
  }
  setHoldings?.(nextHoldings)
  setTradeLog?.(persistedTradeLog)

  const { auditSaved, auditTimedOut, auditResponse } = await postTradeAudit(
    {
      portfolioId: normalizedPortfolioId,
      action: 'trade.confirm',
      appliedAt,
      disclaimerAckedAt: normalizedDisclaimerAckedAt,
      before: {
        holdings: Array.isArray(holdings) ? holdings : [],
        tradeLogCount: beforeTradeLog.length,
      },
      after: {
        holdings: nextHoldings,
        tradeLogCount: nextTradeLog.length,
        appendedTradeLogEntries: entries,
        targetPriceUpdates: [],
        // B-NEW-001: surface the note in the audit payload too so
        // the trade-audit log can be reviewed for unexpected/blank
        // note discipline issues.
        memoAnswers,
      },
    },
    { fetchImpl: typeof fetch === 'function' ? fetch : null, timeoutMs: auditTimeoutMs }
  )

  return {
    ...preview,
    after: nextHoldings,
    entries,
    nextTradeLog: persistedTradeLog,
    appliedAt,
    applied: true,
    auditSaved,
    auditTimedOut,
    retryable: auditResponse ? auditResponse.status >= 500 : true,
  }
}

export async function postTradeAudit(
  body,
  { fetchImpl = globalThis.fetch, timeoutMs = TRADE_AUDIT_TIMEOUT_MS } = {}
) {
  let auditSaved = false
  let auditTimedOut = false
  let auditResponse = null
  if (typeof fetchImpl === 'function') {
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    let timeoutId = null
    try {
      const fetchPromise = fetchImpl(API_ENDPOINTS.TRADE_AUDIT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        ...(controller ? { signal: controller.signal } : {}),
        body: JSON.stringify(body),
      })
      const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
          auditTimedOut = true
          controller?.abort()
          reject(new Error('trade audit timeout'))
        }, timeoutMs)
      })
      auditResponse = await Promise.race([fetchPromise, timeoutPromise])
      auditSaved = auditResponse?.ok === true
    } catch {
      auditSaved = false
    } finally {
      if (timeoutId != null) clearTimeout(timeoutId)
    }
  }
  return { auditSaved, auditTimedOut, auditResponse }
}
