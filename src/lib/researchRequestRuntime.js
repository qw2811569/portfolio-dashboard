import { isMissingCostLike, isMissingPriceLike } from './holdingDisplayMetrics.js'
import { toNullableNumber } from './numericUtils.js'

function normalizeResearchStock(stock) {
  if (!stock || typeof stock !== 'object') return null
  const code = String(stock.code || '').trim()
  if (!code) return null

  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- ticket=X4 reason=price/qty 0-default at input boundary; value/pnl/pct below preserve null for missing-price
  const price = Number(stock.price) || 0
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- ticket=X4 reason=qty 0-default at input boundary
  const qty = Number(stock.qty) || 0
  // ROOT (missing-price boundary · X4 P1): a held position with no resolvable price gets null
  // value/pnl/pct in the research request body — not Number(null)||0 = a fake 0 / +0% to the AI.
  const missing = isMissingPriceLike({ price, qty })
  const cost = toNullableNumber(stock.cost)
  const missingCost = !missing && isMissingCostLike({ price, qty, cost })
  // Single-line so the eslint-disable covers the whole expression: prettier splits a multi-line
  // ternary onto its own line, which would move the coercion out from under `disable-next-line`.
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- ticket=X4 reason=priced-branch input default (missing → null in the object below)
  const pricedValue = Number(stock.value) || Number(stock.price || 0) * Number(stock.qty || 0) || 0

  return {
    code,
    name: String(stock.name || stock.label || code).trim(),
    price,
    cost: qty > 0 ? cost : (cost ?? 0),
    qty,
    value: missing ? null : pricedValue,
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- ticket=X4 reason=priced branch only (missing → null above)
    pnl: missing || missingCost ? null : Number(stock.pnl) || 0,
    // SWEEP-44: a zero-cost holding arrives with pct=null (undefined return). `Number(null)||0`
    // re-fabricated the exact +0% breakeven this sweep fixes at the input boundary, poisoning any
    // downstream reader. Preserve an explicit null; a genuine numeric pct still normalizes.
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- ticket=X4 reason=priced branch; null pct preserved, only finite numbers coerced
    pct: missing || missingCost || stock.pct == null ? null : Number(stock.pct) || 0,
    type: String(stock.type || '股票').trim() || '股票',
  }
}

/**
 * @param {{
 *   mode?: string,
 *   stocks?: any[],
 *   holdings?: any[],
 *   target?: any,
 * }} [options]
 */
export function resolveResearchMode({ mode, stocks = [], holdings = [], target = null } = {}) {
  const normalizedMode = String(mode || '')
    .trim()
    .toLowerCase()

  if (
    normalizedMode === 'single' ||
    normalizedMode === 'portfolio' ||
    normalizedMode === 'evolve'
  ) {
    return normalizedMode
  }

  if (target || (Array.isArray(stocks) && stocks.length === 1)) {
    return 'single'
  }

  if (
    (Array.isArray(stocks) && stocks.length > 1) ||
    (Array.isArray(holdings) && holdings.length > 0)
  ) {
    return 'portfolio'
  }

  return 'single'
}

export function normalizeResearchRequestInput(body = {}) {
  const holdings = (Array.isArray(body.holdings) ? body.holdings : [])
    .map(normalizeResearchStock)
    .filter(Boolean)
  const requestStocks = (Array.isArray(body.stocks) ? body.stocks : [])
    .map(normalizeResearchStock)
    .filter(Boolean)
  const targetStock = normalizeResearchStock(body.target)
  const mode = resolveResearchMode({
    mode: body.mode,
    stocks: requestStocks,
    holdings,
    target: targetStock,
  })

  let stocks = requestStocks
  if (stocks.length === 0 && targetStock) {
    stocks = [targetStock]
  }
  if ((mode === 'portfolio' || mode === 'evolve') && stocks.length === 0 && holdings.length > 0) {
    stocks = holdings
  }

  return {
    ...body,
    mode,
    holdings,
    stocks,
  }
}

/**
 * @param {{
 *   mode?: string,
 *   stocks?: any[],
 *   holdings?: any[],
 * }} [options]
 */
export function validateResearchRequestInput({ mode, stocks = [], holdings = [] } = {}) {
  if (mode === 'single' && stocks.length !== 1) {
    return '深度研究缺少目標股票'
  }

  if ((mode === 'portfolio' || mode === 'evolve') && stocks.length === 0 && holdings.length === 0) {
    return '研究請至少提供一檔持股'
  }

  return null
}

/**
 * @param {{
 *   mode?: string,
 *   stocks?: any[],
 *   holdings?: any[],
 *   holdingDossiers?: any[],
 *   events?: any[],
 *   analysisHistory?: any[],
 *   persist?: boolean,
 * }} [options]
 */
export function summarizeResearchRequestInput({
  mode,
  stocks = [],
  holdings = [],
  holdingDossiers = [],
  events = [],
  analysisHistory = [],
  persist = true,
} = {}) {
  return {
    mode,
    stockCount: Array.isArray(stocks) ? stocks.length : 0,
    holdingCount: Array.isArray(holdings) ? holdings.length : 0,
    dossierCount: Array.isArray(holdingDossiers) ? holdingDossiers.length : 0,
    eventCount: Array.isArray(events) ? events.length : 0,
    analysisHistoryCount: Array.isArray(analysisHistory) ? analysisHistory.length : 0,
    persist: Boolean(persist),
  }
}
