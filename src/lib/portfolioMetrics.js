import { getHoldingMarketValue } from './holdings.js'
import { isMissingPriceLike } from './holdingDisplayMetrics.js'
import { parseFormattedNumber, toNullableNumber } from './numericUtils.js'
import { filterActiveTradeLog } from './portfolioListsMerge.js'

const DAY_MS = 24 * 60 * 60 * 1000
const MIN_ANNUALIZED_HOLDING_DAYS = 30

function parseMetricDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return new Date(value.getFullYear(), value.getMonth(), value.getDate())
  }
  if (typeof value !== 'string') return null

  const normalized = value.trim().replace(/\//g, '-')
  if (!normalized) return null

  const match = normalized.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if (!match) return null

  const [, year, month, day] = match
  const parsed = new Date(Number(year), Number(month) - 1, Number(day))
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.getFullYear() !== Number(year) ||
    parsed.getMonth() !== Number(month) - 1 ||
    parsed.getDate() !== Number(day)
  ) {
    return null
  }
  return parsed
}

function getHoldingTotalValue(holding) {
  // ROOT (missing-price boundary): a missing-price holding has value=null; don't let
  // Number(null)===0 mint a finite 0 (which would make annualized return = -100% for an
  // all-missing portfolio). Preserve null so callers exclude it.
  const rawPrice = parseFormattedNumber(holding?.price)
  const rawQty = parseFormattedNumber(holding?.qty)
  if (rawPrice != null && rawPrice > 0 && rawQty != null) {
    return getHoldingMarketValue(holding)
  }
  if (holding?.value == null) return getHoldingMarketValue(holding)
  const explicitValue = toNullableNumber(holding.value)
  if (explicitValue != null) return explicitValue
  return getHoldingMarketValue(holding)
}

function normalizeCashFlowAction(value) {
  const action = String(value || '').trim()
  if (/^(buy|bought|買進|買|現買|現股買進)$/i.test(action)) return 'buy'
  if (/^(sell|sold|賣出|賣|現賣|現股賣出)$/i.test(action)) return 'sell'
  return null
}

function toMetricIsoDate(value) {
  const parsed = parseMetricDate(value)
  if (!parsed) return null
  const year = parsed.getFullYear()
  const month = String(parsed.getMonth() + 1).padStart(2, '0')
  const day = String(parsed.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function groupCashFlowsByDate(cashFlows) {
  const grouped = new Map()
  for (const flow of cashFlows) {
    grouped.set(flow.date, (grouped.get(flow.date) || 0) + flow.amount)
  }
  return [...grouped.entries()]
    .map(([date, amount]) => ({ date, amount }))
    .filter((flow) => Number.isFinite(flow.amount) && Math.abs(flow.amount) > 1e-9)
    .sort((left, right) => left.date.localeCompare(right.date))
}

/**
 * Solve dated cash flows on a 365-day XIRR convention. Multiple roots are
 * intentionally rejected: choosing one would manufacture a return.
 */
export function calculateXirr(cashFlows = []) {
  const flows = groupCashFlowsByDate(Array.isArray(cashFlows) ? cashFlows : [])
  if (
    flows.length < 2 ||
    !flows.some((flow) => flow.amount < 0) ||
    !flows.some((flow) => flow.amount > 0)
  ) {
    return { status: 'no_solution', annualizedReturn: null, cashFlows: flows }
  }

  const origin = parseMetricDate(flows[0].date)
  if (!origin) return { status: 'invalid_cash_flow', annualizedReturn: null, cashFlows: flows }
  const dated = flows.map((flow) => {
    const date = parseMetricDate(flow.date)
    return {
      amount: flow.amount,
      years: date ? (date.getTime() - origin.getTime()) / DAY_MS / 365 : NaN,
    }
  })
  if (dated.some((flow) => !Number.isFinite(flow.years) || flow.years < 0)) {
    return { status: 'invalid_cash_flow', annualizedReturn: null, cashFlows: flows }
  }

  const scale = Math.max(...dated.map((flow) => Math.abs(flow.amount)), 1)
  const tolerance = scale * 1e-10
  const npvAtLogRate = (logRate) =>
    dated.reduce((sum, flow) => sum + flow.amount * Math.exp(-logRate * flow.years), 0)
  const roots = []
  const recordRoot = (root) => {
    if (!roots.some((known) => Math.abs(known - root) < 1e-7)) roots.push(root)
  }

  const minLogRate = Math.log(1e-6) // rate just above -100%
  const maxLogRate = Math.log(1e6) // more than enough for a real portfolio
  const steps = 1200
  let left = minLogRate
  let leftValue = npvAtLogRate(left)
  for (let index = 1; index <= steps; index += 1) {
    const right = minLogRate + ((maxLogRate - minLogRate) * index) / steps
    const rightValue = npvAtLogRate(right)
    if (Number.isFinite(leftValue) && Math.abs(leftValue) <= tolerance) recordRoot(left)
    if (
      Number.isFinite(leftValue) &&
      Number.isFinite(rightValue) &&
      Math.sign(leftValue) !== Math.sign(rightValue)
    ) {
      let low = left
      let high = right
      let lowValue = leftValue
      for (let iteration = 0; iteration < 100; iteration += 1) {
        const mid = (low + high) / 2
        const midValue = npvAtLogRate(mid)
        if (Math.abs(midValue) <= tolerance) {
          low = mid
          high = mid
          break
        }
        if (Math.sign(lowValue) === Math.sign(midValue)) {
          low = mid
          lowValue = midValue
        } else {
          high = mid
        }
      }
      recordRoot((low + high) / 2)
    }
    left = right
    leftValue = rightValue
  }
  if (Number.isFinite(leftValue) && Math.abs(leftValue) <= tolerance) recordRoot(left)

  if (roots.length !== 1) {
    return {
      status: roots.length > 1 ? 'ambiguous_solution' : 'no_solution',
      annualizedReturn: null,
      cashFlows: flows,
    }
  }
  const annualizedReturn = Math.expm1(roots[0])
  return {
    status: Number.isFinite(annualizedReturn) ? 'ok' : 'no_solution',
    annualizedReturn: Number.isFinite(annualizedReturn) ? annualizedReturn : null,
    cashFlows: flows,
  }
}

export function calculateAnnualizedReturn({
  cost = 0,
  value = 0,
  firstPurchaseDate = null,
  now = new Date(),
  minHoldingDays = MIN_ANNUALIZED_HOLDING_DAYS,
} = {}) {
  const safeCost = Number(cost)
  const safeValue = Number(value)
  const purchaseDate = parseMetricDate(firstPurchaseDate)
  const currentDate = parseMetricDate(now) || (now instanceof Date ? now : new Date(now))

  if (!Number.isFinite(safeCost) || safeCost <= 0) {
    return {
      status: 'invalid_cost',
      annualizedReturn: null,
      holdingDays: 0,
      firstPurchaseDate: null,
    }
  }

  if (!purchaseDate || Number.isNaN(currentDate.getTime())) {
    return {
      status: 'missing_purchase_date',
      annualizedReturn: null,
      holdingDays: 0,
      firstPurchaseDate: null,
    }
  }

  const holdingDays = Math.max((currentDate.getTime() - purchaseDate.getTime()) / DAY_MS, 0)
  if (holdingDays < minHoldingDays) {
    return {
      status: 'insufficient_period',
      annualizedReturn: null,
      holdingDays,
      firstPurchaseDate: purchaseDate,
    }
  }

  const annualizedReturn = Math.pow(Math.max(safeValue, 0) / safeCost, 365 / holdingDays) - 1
  return {
    status: Number.isFinite(annualizedReturn) ? 'ok' : 'invalid_value',
    annualizedReturn: Number.isFinite(annualizedReturn) ? annualizedReturn : null,
    holdingDays,
    firstPurchaseDate: purchaseDate,
  }
}

export function calculateAnnualizedReturnFromHoldings(holdings = [], options = {}) {
  const rows = Array.isArray(holdings) ? holdings : []
  const tradeLog = filterActiveTradeLog(options.tradeLog)
  const totalCount = rows.length
  const incomplete = (reason, eligibleCount = 0, cashFlowCount = 0) => ({
    status: 'incomplete_cash_flows',
    reason,
    annualizedReturn: null,
    holdingDays: 0,
    firstPurchaseDate: null,
    method: 'xirr',
    basis: 'money-weighted',
    cashFlowScope: 'trades-and-terminal-value',
    distributionsIncluded: false,
    cashFlowsComplete: false,
    cashFlowCount,
    totalCount,
    eligibleCount,
    simpleReturn: null,
  })

  if (tradeLog.length === 0) return incomplete('trade_log_missing')

  const nowDate = toMetricIsoDate(options.now || new Date())
  if (!nowDate) return incomplete('valuation_date_invalid')

  const currentByCode = new Map()
  let terminalValue = 0
  for (const holding of rows) {
    const code = String(holding?.code || '').trim()
    const qty = toNullableNumber(holding?.qty ?? holding?.quantity)
    if (!code || qty == null || qty < 0) return incomplete('holding_invalid')
    if (qty === 0) continue
    if (isMissingPriceLike(holding)) return incomplete('valuation_incomplete')
    const value = toNullableNumber(getHoldingTotalValue(holding))
    if (value == null || value < 0 || Math.abs(value) > Number.MAX_SAFE_INTEGER) {
      return incomplete('valuation_incomplete')
    }
    const previous = currentByCode.get(code) || { qty: 0, value: 0 }
    currentByCode.set(code, { qty: previous.qty + qty, value: previous.value + value })
    terminalValue += value
  }
  if (!Number.isFinite(terminalValue) || Math.abs(terminalValue) > Number.MAX_SAFE_INTEGER) {
    return incomplete('valuation_incomplete')
  }

  const replayQty = new Map()
  const cashFlows = []
  const orderedTrades = tradeLog
    .map((trade, index) => ({
      trade,
      index,
      normalizedDate: toMetricIsoDate(trade?.date),
    }))
    .sort(
      (left, right) =>
        String(left.normalizedDate || '').localeCompare(String(right.normalizedDate || '')) ||
        left.index - right.index
    )
  for (const { trade, normalizedDate } of orderedTrades) {
    const action = normalizeCashFlowAction(trade?.action)
    const code = String(trade?.code || '').trim()
    const date = normalizedDate
    const qty = toNullableNumber(trade?.qty)
    const price = toNullableNumber(trade?.price)
    const hasFee = trade?.fee != null
    const hasTax = trade?.tax != null
    const fee = toNullableNumber(trade?.fee)
    const tax = toNullableNumber(trade?.tax)
    if (
      !action ||
      !code ||
      !date ||
      date > nowDate ||
      qty == null ||
      qty <= 0 ||
      price == null ||
      price <= 0
    ) {
      return incomplete('trade_log_invalid', currentByCode.size, cashFlows.length)
    }
    // Missing settlement costs are unknown, not zero. Require explicit values
    // (including an explicit 0) before claiming the dated cash flows are complete.
    if (!hasFee || !hasTax) {
      return incomplete('trade_cash_flow_incomplete', currentByCode.size, cashFlows.length)
    }
    if (fee == null || fee < 0 || tax == null || tax < 0) {
      return incomplete('trade_log_invalid', currentByCode.size, cashFlows.length)
    }

    const currentQty = replayQty.get(code) || 0
    if (action === 'sell' && qty > currentQty + 1e-8) {
      return incomplete('trade_log_incomplete', currentByCode.size, cashFlows.length)
    }
    replayQty.set(code, action === 'buy' ? currentQty + qty : currentQty - qty)
    const notional = qty * price
    const amount = action === 'buy' ? -(notional + fee + tax) : notional - fee - tax
    if (!Number.isFinite(amount) || Math.abs(amount) > Number.MAX_SAFE_INTEGER) {
      return incomplete('trade_log_invalid', currentByCode.size, cashFlows.length)
    }
    cashFlows.push({ date, amount })
  }

  const codes = new Set([...replayQty.keys(), ...currentByCode.keys()])
  for (const code of codes) {
    const replayed = replayQty.get(code) || 0
    const current = currentByCode.get(code)?.qty || 0
    const tolerance = Math.max(1, Math.abs(replayed), Math.abs(current)) * 1e-8
    if (Math.abs(replayed - current) > tolerance) {
      return incomplete('trade_log_incomplete', currentByCode.size, cashFlows.length)
    }
  }

  if (terminalValue > 0) cashFlows.push({ date: nowDate, amount: terminalValue })
  const xirr = calculateXirr(cashFlows)
  if (xirr.status !== 'ok') {
    return {
      ...incomplete(`xirr_${xirr.status}`, currentByCode.size, xirr.cashFlows.length),
      xirrStatus: xirr.status,
    }
  }
  return {
    status: 'ok',
    reason: null,
    annualizedReturn: xirr.annualizedReturn,
    holdingDays:
      (parseMetricDate(nowDate).getTime() - parseMetricDate(xirr.cashFlows[0].date).getTime()) /
      DAY_MS,
    firstPurchaseDate: parseMetricDate(xirr.cashFlows[0].date),
    method: 'xirr',
    basis: 'money-weighted',
    cashFlowScope: 'trades-and-terminal-value',
    distributionsIncluded: false,
    cashFlowsComplete: true,
    cashFlowCount: xirr.cashFlows.length,
    cashFlows: xirr.cashFlows,
    totalCount,
    eligibleCount: currentByCode.size,
    simpleReturn: null,
  }
}

export function calculateMaxDrawdown(series = []) {
  const pointCount = Array.isArray(series) ? series.length : 0
  if (!Array.isArray(series) || series.length === 0) {
    return {
      status: 'needs_history',
      reason: null,
      maxDrawdown: null,
      peakValue: null,
      troughValue: null,
      pointCount,
      validPointCount: 0,
      skippedCount: 0,
    }
  }

  let runningPeak = null
  let maxPeak = null
  let maxTrough = null
  let maxDrawdown = 0
  let validPointCount = 0
  let skippedCount = 0

  for (const point of series) {
    if (isMissingPriceLike(point)) {
      skippedCount += 1
      continue
    }
    const value = toNullableNumber(typeof point === 'number' ? point : point?.value)
    if (value == null || value < 0) {
      skippedCount += 1
      continue
    }
    validPointCount += 1

    if (runningPeak == null || value > runningPeak) {
      runningPeak = value
      continue
    }

    if (runningPeak > 0) {
      const drawdown = (runningPeak - value) / runningPeak
      if (drawdown > maxDrawdown) {
        maxDrawdown = drawdown
        maxPeak = runningPeak
        maxTrough = value
      }
    }
  }

  if (runningPeak == null) {
    return {
      status: 'needs_history',
      reason: 'valuation_incomplete',
      maxDrawdown: null,
      peakValue: null,
      troughValue: null,
      pointCount,
      validPointCount,
      skippedCount,
    }
  }

  return {
    status: skippedCount > 0 ? 'degraded' : 'ok',
    reason: skippedCount > 0 ? 'valuation_incomplete' : null,
    maxDrawdown,
    peakValue: maxPeak ?? runningPeak,
    troughValue: maxTrough ?? runningPeak,
    pointCount,
    validPointCount,
    skippedCount,
  }
}

export const portfolioMetricsConstants = {
  DAY_MS,
  MIN_ANNUALIZED_HOLDING_DAYS,
}
