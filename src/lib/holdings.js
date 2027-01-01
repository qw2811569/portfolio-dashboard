/**
 * Holdings management utilities
 *
 * This module handles all holdings-related calculations and normalizations.
 * It's designed to be pure and testable, with no side effects.
 */

import {
  calculateHoldingCostBasis,
  calculateHoldingMarketValue,
  calculateHoldingReturnPct,
  calculateHoldingUnrealizedPnl,
  roundReturnPct,
} from './holdingMath.js'
// CIRCULAR-OK: holdingDisplayMetrics.js imports arithmetic getters back from this module, so this
// is a bidirectional ESM cycle. Safe ONLY because isMissingPriceLike is a pure function called at
// runtime (never at module-eval time) and depends solely on numericUtils — do NOT make it reference
// any holdings.js export or the load-time TDZ will silently break this import.
import { isInvalidQtyLike, isMissingPriceLike } from './holdingDisplayMetrics.js'
import { parseFormattedNumber, roundDecimal, toNullableNumber } from './numericUtils.js'

// ── Price resolution ─────────────────────────────────────────────────────

/**
 * Resolve the current price for a holding.
 * Priority: overridePrice > stored price > derived from value/qty
 */
export function resolveHoldingPrice(item, overridePrice = null) {
  if (!item || typeof item !== 'object') return 0

  // Audit Phase 3A — all three price candidates now route through
  // `toNullableNumber` so `Number(true) === 1` / `Number(null) === 0`
  // can no longer mint a 1-dollar price from malformed input.

  // Priority 1: Override price (from API quotes)
  if (overridePrice != null) {
    const candidate = parseFormattedNumber(overridePrice)
    if (candidate != null && candidate > 0) return candidate
  }

  // Priority 2: Stored price
  const storedPrice = parseFormattedNumber(item?.price)
  if (storedPrice != null && storedPrice > 0) return storedPrice

  // Priority 3: Derive from value / qty
  const qty = parseFormattedNumber(item?.qty) ?? 0
  const storedValue = parseFormattedNumber(item?.value)
  if (qty > 0 && storedValue != null && storedValue > 0) {
    return storedValue / qty
  }

  return 0
}

// ── Metrics calculation ──────────────────────────────────────────────────

/**
 * Get cost basis for a holding
 */
export function getHoldingCostBasis(item) {
  if (!item || typeof item !== 'object') return 0
  if (isInvalidQtyLike(item)) return null
  const parsedQty = parseFormattedNumber(item?.qty)
  if (parsedQty == null) return 0
  return calculateHoldingCostBasis(item?.cost, parsedQty)
}

/**
 * Get market value for a holding
 */
export function getHoldingMarketValue(item, overridePrice = null) {
  if (!item || typeof item !== 'object') return 0
  if (isInvalidQtyLike(item)) return null
  const price = resolveHoldingPrice(item, overridePrice)
  if (isMissingPriceForGetter(item, price)) return null
  return calculateHoldingMarketValue(price, item?.qty)
}

/**
 * ROOT (missing-price boundary · root #1): a held position (qty>0) with no resolvable price has
 * UNKNOWN metrics. The old getter contract folded that into 0 / -cost / -100% — a confident lie
 * that leaked to the dashboard hero, AI prompts, winners/losers, etc. The getters now return
 * `null` for this case: loud (surfaces as '—' or a caught crash) instead of a silent
 * fabrication, matching normalizeHoldingMetrics which already emits null. This post-resolution
 * getter guard deliberately differs from the consumer-boundary `isMissingPriceLike`: a stored
 * value can resolve getter math, while a missing raw price still makes allocation coverage
 * incomplete. The check runs BEFORE the pre-computed `item.pnl`/`item.pct` shortcut so a stale
 * stored number can't re-introduce the lie.
 * @param {{ qty?: unknown } | null | undefined} item
 * @param {number} price the already-resolved price
 * @returns {boolean}
 */
function isMissingPriceForGetter(item, price) {
  const qty = parseFormattedNumber(item?.qty) ?? 0
  return qty > 0 && !(price > 0)
}

/**
 * A held position whose raw cost is absent has unknown P&L. Keep this guard ahead of stored
 * pnl/pct shortcuts so legacy derived numbers cannot revive the old `null → 0` fabrication.
 */
function isMissingCostForGetter(item) {
  const qty = parseFormattedNumber(item?.qty) ?? 0
  return qty > 0 && parseFormattedNumber(item?.cost) == null
}

function resolveDirectHoldingPrice(item, overridePrice = null) {
  if (overridePrice != null) {
    const candidate = parseFormattedNumber(overridePrice)
    if (candidate != null && candidate > 0) return candidate
  }
  const storedPrice = parseFormattedNumber(item?.price)
  if (storedPrice != null && storedPrice > 0) return storedPrice
  return null
}

function canRecomputeHoldingMetrics(item, overridePrice = null) {
  return (
    resolveDirectHoldingPrice(item, overridePrice) != null &&
    parseFormattedNumber(item?.qty) != null &&
    parseFormattedNumber(item?.cost) != null
  )
}

/**
 * Resolve market value preferring unrounded `price * qty` whenever both direct price and qty
 * are readable; fall back to stored `value` (or optional extra field names such as
 * `marketValue` / `market`) only when price or qty cannot be read (e.g. aggregate-only rows).
 *
 * @param {unknown} item
 * @param {{ overridePrice?: unknown, fallbackFields?: string[], minFallbackValue?: number }} [options]
 * @returns {number | null}
 */
export function resolveHoldingMarketValue(item, options = {}) {
  if (!item || typeof item !== 'object') return 0
  if (isInvalidQtyLike(item)) return null
  const overridePrice = options?.overridePrice ?? null
  const hasDirectPrice = resolveDirectHoldingPrice(item, overridePrice) != null
  const hasQty = parseFormattedNumber(item?.qty) != null
  if (hasDirectPrice && hasQty) {
    return getHoldingMarketValue(item, overridePrice)
  }
  const fallbackFields = Array.isArray(options?.fallbackFields) ? options.fallbackFields : ['value']
  const minFallbackValue =
    typeof options?.minFallbackValue === 'number' ? options.minFallbackValue : null
  for (const field of fallbackFields) {
    const stored = parseFormattedNumber(item?.[field])
    if (stored != null && (minFallbackValue == null || stored >= minFallbackValue)) {
      return stored
    }
  }
  return getHoldingMarketValue(item, overridePrice)
}

/**
 * Get unrealized P&L for a holding. Returns null for a missing-price held position.
 * Always recomputes unrounded when price, qty, and cost are readable; falls back to
 * stored pnl (including formatted strings like '1,000') only when one of those inputs is unreadable.
 */
export function getHoldingUnrealizedPnl(item, overridePrice = null) {
  if (!item || typeof item !== 'object') return 0
  if (isInvalidQtyLike(item)) return null

  const price = resolveHoldingPrice(item, overridePrice)
  if (isMissingPriceForGetter(item, price)) return null
  if (isMissingCostForGetter(item)) return null

  if (canRecomputeHoldingMetrics(item, overridePrice)) {
    return calculateHoldingUnrealizedPnl(price, item?.qty, item?.cost)
  }

  // Fall back to pre-calculated pnl only when price, qty, or cost is unreadable
  const storedPnl = parseFormattedNumber(item.pnl)
  if (storedPnl != null) return storedPnl

  return calculateHoldingUnrealizedPnl(price, item?.qty, item?.cost)
}

/**
 * Get return percentage for a holding. Returns null for a missing-price held position.
 * Always recomputes unrounded when price, qty, and cost are readable; falls back to
 * stored pct (including formatted strings) only when one of those inputs is unreadable.
 */
export function getHoldingReturnPct(item, overridePrice = null) {
  if (!item || typeof item !== 'object') return 0
  if (isInvalidQtyLike(item)) return null

  const price = resolveHoldingPrice(item, overridePrice)
  if (isMissingPriceForGetter(item, price)) return null
  if (isMissingCostForGetter(item)) return null

  if (canRecomputeHoldingMetrics(item, overridePrice)) {
    return calculateHoldingReturnPct(price, item?.qty, item?.cost)
  }

  // Fall back to pre-calculated pct only when price, qty, or cost is unreadable
  const storedPct = parseFormattedNumber(item.pct)
  if (storedPct != null) return storedPct

  return calculateHoldingReturnPct(price, item?.qty, item?.cost)
}

/**
 * Normalize holding metrics (price, value, pnl, pct)
 */
export function normalizeHoldingMetrics(item, overridePrice = null) {
  if (!item || typeof item !== 'object') return item

  const price = resolveHoldingPrice(item, overridePrice)
  if (isInvalidQtyLike(item)) {
    return {
      ...item,
      price,
      value: null,
      pnl: null,
      pct: null,
    }
  }
  // Audit Phase 3A — strict numeric coercion so booleans / null /
  // 'N/A' don't fabricate 1-share / 0-cost positions in the central
  // metrics path. Real 0 (no qty / no cost) is still preserved.
  const qty = parseFormattedNumber(item?.qty) ?? 0
  const cost = parseFormattedNumber(item?.cost)

  // ROOT (missing-price boundary): when a held position (qty>0) has no resolvable
  // price (all sources failed → price<=0), the derived metrics are UNKNOWN, not 0 /
  // -cost / -100%. Emit them as null at the source so no consumer can read a fabricated
  // wipeout. A genuine qty<=0 position keeps its legitimate 0s. The integrityIssue flag
  // (computed in normalizeHoldingRow from this same price<=0 condition) now travels with
  // null metrics, not numerically-valid fakes.
  const isMissingPrice = qty > 0 && !(price > 0)
  if (isMissingPrice) {
    return {
      ...item,
      price,
      value: null,
      pnl: null,
      pct: null,
    }
  }

  const value = calculateHoldingMarketValue(price, qty)
  const isMissingCost = qty > 0 && cost == null
  if (isMissingCost) {
    return {
      ...item,
      price,
      value: roundDecimal(value, 0),
      pnl: null,
      pct: null,
    }
  }
  const costBasis = calculateHoldingCostBasis(cost, qty)
  const pnl = calculateHoldingUnrealizedPnl(price, qty, cost)
  const pct = qty > 0 ? roundReturnPct(pnl, costBasis) : 0

  return {
    ...item,
    price,
    value: roundDecimal(value, 0),
    pnl: pnl == null ? null : roundDecimal(pnl, 0),
    // SWEEP-44: preserve a null return (zero/missing cost basis — undefined, not 0). Rounding
    // `null` here would silently coerce it back to 0 (Math.round(null*100)/100 === 0) and re-
    // fabricate a +0.00% breakeven for a gifted/pure-profit holding.
    pct,
  }
}

/**
 * Read and trim a holding row's normalized code key (empty string if not an object or missing code).
 */
export function readHoldingRowCode(item) {
  if (!item || typeof item !== 'object') return ''
  return String(item.code || '').trim()
}

/**
 * Normalize a single holding row with integrity checks
 */
export function normalizeHoldingRow(item, overridePrice = null) {
  const code = readHoldingRowCode(item)
  if (!code) return null

  // Audit Phase 3A — pre-fix `Number(true) === 1` minted a 1-share
  // holding from `{qty: true, cost: true}` malformed backups, and
  // `Number(null) === 0` collapsed missing target prices into 0.
  // Now strict coercion rejects boolean / null / 'N/A' / 'Infinity';
  // Missing held-position cost stays null; qty<=0 retains its legitimate zero default.
  const hasBooleanQty = typeof item.qty === 'boolean'
  const hasBooleanCost = typeof item.cost === 'boolean'
  const hasBooleanField = hasBooleanQty || hasBooleanCost
  const hasInvalidQty = isInvalidQtyLike(item)
  const rawQty = parseFormattedNumber(item.qty)
  const rawCost = hasBooleanCost ? null : parseFormattedNumber(item.cost)
  const qty = hasInvalidQty ? item.qty : (rawQty ?? 0)
  const hasUnreadableCost = typeof item.cost === 'string' && rawCost == null
  const cost =
    rawCost ??
    (hasBooleanCost
      ? !hasInvalidQty && qty > 0
        ? null
        : hasInvalidQty
          ? null
          : 0
      : hasUnreadableCost
        ? item.cost
        : !hasInvalidQty && qty > 0
          ? null
          : hasInvalidQty
            ? (item.cost ?? null)
            : 0)
  const targetPrice = parseFormattedNumber(item.targetPrice)

  const normalized = normalizeHoldingMetrics(
    {
      ...item,
      code,
      name: String(item.name || code).trim() || code,
      qty,
      cost,
      type: item.type || '股票',
      alert: item.alert || '',
      alertUpdatedAt: item.alertUpdatedAt || null,
      expire: item.expire || null,
    },
    overridePrice
  )

  const integrityIssue = hasBooleanField
    ? 'invalid-numeric-field'
    : hasInvalidQty
      ? 'invalid-qty'
      : qty > 0 && normalized.price <= 0
        ? 'missing-price'
        : qty > 0 && rawCost == null
          ? 'missing-cost'
          : null

  return {
    ...normalized,
    targetPrice: targetPrice != null && targetPrice > 0 ? targetPrice : null,
    integrityIssue,
  }
}

/**
 * Normalize multiple holdings with optional quotes and price hints
 */
export function normalizeHoldings(rows, quotes = null, priceHints = null) {
  const priceQuotes = quotes && typeof quotes === 'object' ? quotes : null
  const hintMap = priceHints && typeof priceHints === 'object' ? priceHints : null
  const arraySeedFallback = rows?.__seedFallback === true

  return (Array.isArray(rows) ? rows : [])
    .map((item) => {
      const normalized = normalizeHoldingRow(
        item,
        priceQuotes?.[item?.code]?.price || hintMap?.[String(item?.code || '').trim()] || null
      )
      if (!normalized) return null
      return arraySeedFallback ? { ...normalized, __seedFallback: true } : normalized
    })
    .filter(Boolean)
}

/**
 * Apply market quotes to holdings
 */
export function applyMarketQuotesToHoldings(rows, quotes) {
  return normalizeHoldings(rows, quotes)
}

function inferHoldingTypeFromTrade(trade = {}) {
  const code = String(trade?.code || '')
    .trim()
    .toUpperCase()
  const name = String(trade?.name || '').trim()
  if (/^00/.test(code)) return 'ETF'
  if (/^\d{6}$/.test(code) || /權證|購|售|認/.test(name)) return '權證'
  if (/^\d{5}L$/.test(code) || /ETF|指數|正[2二]|反[1一]|槓桿/.test(name)) return 'ETF'
  return '股票'
}

function roundMoney(value) {
  return Math.round(value * 10000) / 10000
}

function normalizeCodeKey(code) {
  return String(code || '')
    .trim()
    .toUpperCase()
}

/**
 * Compute the unrounded weighted average unit cost after adding a buy trade.
 *
 * - Preserves `null` when an existing held position (`existingQty > 0`) has an unknown cost basis.
 * - Returns `null` when inputs are unreadable or total quantity after the buy is `<= 0`.
 * - Does not round: persisted holding writes round to 4dp via `roundMoney`, while multi-trade
 *   intermediate previews keep full precision.
 *
 * @param {{
 *   existingQty?: unknown,
 *   existingCost?: unknown,
 *   buyQty: unknown,
 *   buyPrice: unknown,
 *   fee?: unknown,
 *   tax?: unknown,
 * }} input
 * @returns {number | null}
 */
export function calculateBuyWeightedAverageCost({
  existingQty = 0,
  existingCost = null,
  buyQty,
  buyPrice,
  fee = 0,
  tax = 0,
}) {
  const prevQty = parseFormattedNumber(existingQty) ?? 0
  const addedQty = parseFormattedNumber(buyQty)
  const unitPrice = parseFormattedNumber(buyPrice)
  if (addedQty == null || addedQty <= 0 || unitPrice == null || unitPrice < 0) return null
  const nextQty = prevQty + addedQty
  if (!(nextQty > 0)) return null
  const prevCost = parseFormattedNumber(existingCost)
  if (prevQty > 0 && prevCost == null) return null
  const safeFee = Math.max(0, parseFormattedNumber(fee) ?? 0)
  const safeTax = Math.max(0, parseFormattedNumber(tax) ?? 0)
  // 必須逐項左到右加，不可先把費用併入買進金額，否則浮點加法結合順序改變會讓預覽已實現損益差 0.01 元。
  return ((prevCost ?? 0) * prevQty + unitPrice * addedQty + safeFee + safeTax) / nextQty
}

/**
 * Apply a trade entry to holdings (buy/sell)
 */
export function applyTradeEntryToHoldings(rows, trade, quotes = null) {
  if (!trade || !trade.code || !trade.action) {
    return normalizeHoldings(rows, quotes)
  }

  // Audit Phase 3A R2 (Codex R1 P1 incomplete) — pre-R2 the trade
  // application path used `Number(trade.qty) || 0`, so a malformed
  // `{qty: true, price: true}` trade entry minted a 1-share / $1
  // holding via `Number(true) === 1`. Strict coercion now drops
  // invalid trades before they enter the holdings array.
  const qty = parseFormattedNumber(trade.qty)
  const price = parseFormattedNumber(trade.price)
  if (qty == null || qty <= 0 || price == null || price <= 0) {
    return normalizeHoldings(rows, quotes)
  }
  const fee = Math.max(0, parseFormattedNumber(trade.fee) ?? 0)
  const tax = Math.max(0, parseFormattedNumber(trade.tax) ?? 0)

  const arr = [...(Array.isArray(rows) ? rows : [])]
  const tradeCodeKey = normalizeCodeKey(trade.code)
  const idx = arr.findIndex((h) => normalizeCodeKey(h?.code) === tradeCodeKey)

  if (trade.action === '買進') {
    if (idx >= 0) {
      const h = arr[idx]
      if (isInvalidQtyLike(h)) return normalizeHoldings(arr, quotes)
      const existingQty = parseFormattedNumber(h.qty) ?? 0
      const nq = existingQty + qty
      if (nq === 0) return normalizeHoldings(arr, quotes)

      // A known-cost buy cannot make an older held position's unknown cost basis knowable.
      // Keep the combined basis nullable so normalization also preserves the missing-cost
      // integrity state; only an actually empty prior position may take the new buy's cost.
      const nc = calculateBuyWeightedAverageCost({
        existingQty,
        existingCost: h.cost,
        buyQty: qty,
        buyPrice: price,
        fee,
        tax,
      })

      arr[idx] = {
        ...h,
        qty: nq,
        price,
        cost: nc == null ? null : roundMoney(nc),
      }
    } else {
      const buyUnitCost = calculateBuyWeightedAverageCost({
        existingQty: 0,
        existingCost: null,
        buyQty: qty,
        buyPrice: price,
        fee,
        tax,
      })
      arr.push({
        code: trade.code,
        name: trade.name,
        qty,
        price,
        cost: buyUnitCost == null ? null : roundMoney(buyUnitCost),
        type: inferHoldingTypeFromTrade(trade),
      })
    }
    return normalizeHoldings(arr, quotes)
  }

  // Sell action
  if (idx >= 0) {
    const h = arr[idx]
    if (isInvalidQtyLike(h)) return normalizeHoldings(arr, quotes)
    const currentQty = parseFormattedNumber(h.qty) ?? 0
    const nq = Math.max(0, currentQty - qty)

    if (nq === 0) {
      arr.splice(idx, 1)
    } else {
      arr[idx] = {
        ...h,
        qty: nq,
        price,
      }
    }
  }

  return normalizeHoldings(arr, quotes)
}

/**
 * Build price hints from analysis history
 */
export function buildHoldingPriceHints({ analysisHistory = [], fallbackRows = [] } = {}) {
  const hints = {}

  // Audit Phase 3A R2 (Codex R1 P1 incomplete) — pre-R2 `Number(true)`
  // gave `1`, which `Number.isFinite(price) && price > 0` happily
  // accepted as a trusted $1 price hint. That fake hint then leaked
  // into `normalizeHoldings` as an override and corrupted every
  // metric. Strict coercion via `toNullableNumber` now rejects
  // booleans + null + 'N/A' / 'Infinity' before any insertion.

  // From analysis history
  ;(Array.isArray(analysisHistory) ? analysisHistory : []).forEach((report) => {
    ;(Array.isArray(report?.changes) ? report.changes : []).forEach((change) => {
      const code = String(change?.code || '').trim()
      const price = toNullableNumber(change?.price)
      if (!code || price == null || price <= 0 || hints[code]) return
      hints[code] = price
    })
  })

  // From fallback rows
  ;(Array.isArray(fallbackRows) ? fallbackRows : []).forEach((row) => {
    const code = String(row?.code || '').trim()
    const price = toNullableNumber(row?.price)
    if (!code || price == null || price <= 0 || hints[code]) return
    hints[code] = price
  })

  return hints
}

// ── Aggregation helpers ──────────────────────────────────────────────────

/**
 * Calculate total portfolio value
 */
export function getPortfolioValue(holdings, overridePrice = null) {
  if (!Array.isArray(holdings)) return 0
  return holdings.reduce((sum, item) => {
    const val = resolveHoldingMarketValue(item, { overridePrice })
    return sum + (val == null ? 0 : val)
  }, 0)
}

/**
 * Calculate total portfolio cost
 */
export function getPortfolioCost(holdings) {
  if (!Array.isArray(holdings)) return 0
  let total = 0
  for (const item of holdings) {
    const basis = getHoldingCostBasis(item)
    if (basis == null) return null
    total += basis
  }
  return total
}

/**
 * Calculate total portfolio P&L
 */
export function getPortfolioPnl(holdings, overridePrice = null) {
  if (!Array.isArray(holdings)) return 0
  let total = 0
  let knownCount = 0
  let unknownCount = 0
  for (const item of holdings) {
    const pnl = getHoldingUnrealizedPnl(item, overridePrice)
    if (pnl == null) {
      unknownCount += 1
      continue
    }
    total += pnl
    knownCount += 1
  }
  return knownCount > 0 || unknownCount === 0 ? total : null
}

/**
 * Get holdings grouped by type
 */
export function groupHoldingsByType(holdings) {
  if (!Array.isArray(holdings)) return {}
  return holdings.reduce((acc, item) => {
    const type = item.type || '股票'
    if (!acc[type]) acc[type] = []
    acc[type].push(item)
    return acc
  }, {})
}

const STRATEGY_BUCKET_ORDER = ['成長股', '事件驅動', 'ETF / 防守', '權證', '其他']

function readStrategyValue(strategy) {
  if (strategy && typeof strategy === 'object') return String(strategy.value || '').trim()
  return String(strategy || '').trim()
}

function normalizeStrategyBucket(strategy, holding = {}) {
  const raw = readStrategyValue(strategy)
  const type = String(holding?.type || '').trim()
  const name = String(holding?.name || '').trim()

  if (raw === '成長股') return '成長股'
  if (raw === '事件驅動') return '事件驅動'
  if (raw === '權證' || type.includes('權證') || /權證/.test(name)) return '權證'
  if (
    raw === 'ETF/指數' ||
    raw === 'ETF' ||
    raw === '指數' ||
    raw === '防守' ||
    raw === '價值股' ||
    type.toUpperCase().includes('ETF') ||
    /ETF|指數|高股息/.test(name)
  ) {
    return 'ETF / 防守'
  }

  return '其他'
}

function resolveHoldingStrategy(holding, stockMeta = {}) {
  const code = String(holding?.code || '').trim()
  const meta = code ? stockMeta?.[code] || stockMeta?.[Number(code)] : null

  return (
    readStrategyValue(holding?.dossier?.classification?.strategy) ||
    readStrategyValue(holding?.classification?.strategy) ||
    readStrategyValue(meta?.classification?.strategy) ||
    readStrategyValue(holding?.stockMeta?.strategy) ||
    readStrategyValue(meta?.strategy) ||
    ''
  )
}

/**
 * Group priced holdings into first-fold strategy buckets with coverage metadata.
 * Incomplete books keep priced values for disclosure, but their allocation weights stay null
 * because the unknown market values make a whole-portfolio denominator impossible.
 */
export function groupHoldingsByStrategy(holdings, stockMeta = {}) {
  const rows = new Map(
    STRATEGY_BUCKET_ORDER.map((label, index) => [
      label,
      {
        key: label,
        label,
        value: 0,
        weight: 0,
        count: 0,
        holdings: [],
        order: index,
      },
    ])
  )
  let missingPriceCount = 0

  for (const holding of Array.isArray(holdings) ? holdings : []) {
    if (isMissingPriceLike(holding)) {
      missingPriceCount += 1
      continue
    }

    const value = resolveHoldingMarketValue(holding)
    if (!Number.isFinite(value) || value <= 0) continue

    const bucket = normalizeStrategyBucket(resolveHoldingStrategy(holding, stockMeta), holding)
    const current = rows.get(bucket) || rows.get('其他')
    current.value += value
    current.count += 1
    current.holdings.push(holding)
  }

  const includedValue = Array.from(rows.values()).reduce((sum, row) => sum + row.value, 0)
  const hasIncompleteMetrics = missingPriceCount > 0
  const groupedRows = Array.from(rows.values())
    .filter((row) => row.value > 0)
    .map((row) => ({
      ...row,
      weight: hasIncompleteMetrics || includedValue <= 0 ? null : row.value / includedValue,
    }))
    .sort((a, b) => a.order - b.order)

  return {
    rows: groupedRows,
    missingPriceCount,
    includedValue,
    hasIncompleteMetrics,
  }
}

/**
 * Sort holdings by P&L
 */
// Audit Phase 3A R2 (Qwen P1 holdings sweep) — sort comparators also
// migrated so a corrupt `{pnl: true}` snapshot doesn't sort at `1` and
// jump above legitimate `+50` PnL items.
export function sortHoldingsByPnl(holdings, direction = 'desc') {
  if (!Array.isArray(holdings)) return []
  return [...holdings].sort((a, b) => {
    const aPnl = toNullableNumber(a?.pnl)
    const bPnl = toNullableNumber(b?.pnl)
    if (aPnl == null && bPnl == null) return 0
    if (aPnl == null) return 1
    if (bPnl == null) return -1
    return direction === 'desc' ? bPnl - aPnl : aPnl - bPnl
  })
}

/**
 * Sort holdings by return percentage
 */
export function sortHoldingsByReturn(holdings, direction = 'desc') {
  if (!Array.isArray(holdings)) return []
  return [...holdings].sort((a, b) => {
    const aPct = toNullableNumber(a?.pct)
    const bPct = toNullableNumber(b?.pct)
    // SWEEP-44: a null pct (undefined return, e.g. a zero-cost gifted holding) is NON-RANKABLE.
    // The old `?? 0` ranked it as a 0% breakeven, so it could surface as a "top gainer/loser".
    // Sort nulls to the end in BOTH directions instead of coercing them to a fake 0.
    if (aPct == null && bPct == null) return 0
    if (aPct == null) return 1
    if (bPct == null) return -1
    return direction === 'desc' ? bPct - aPct : aPct - bPct
  })
}

/**
 * Filter holdings with alerts
 */
export function getHoldingsWithAlerts(holdings) {
  if (!Array.isArray(holdings)) return []
  return holdings.filter((item) => item.alert && item.alert.trim() !== '')
}

/**
 * Get holdings missing prices
 */
export function getHoldingsMissingPrices(holdings) {
  if (!Array.isArray(holdings)) return []
  return holdings.filter((item) => item.integrityIssue === 'missing-price')
}

/**
 * C1 (ROOT-A consumer honesty): a holding whose price the feed couldn't resolve is
 * normalized to price=0 / value=0 / pnl=-cost / pct=-100 with `integrityIssue` set as
 * metadata. That metadata is NOT a gate — display/aggregation consumers must call this
 * so they render `—` / drop the row from win-loss instead of a fabricated total wipeout.
 * @param {{ integrityIssue?: string | null } | null | undefined} holding
 * @returns {boolean}
 */
export function isMissingPriceHolding(holding) {
  return holding?.integrityIssue === 'missing-price'
}

/**
 * True when a holding row carries an unreadable `qty` string/null that must stay excluded from
 * totals without being rewritten to 0.
 * @param {unknown} holding
 * @returns {boolean}
 */
export function isInvalidQtyHolding(holding) {
  return isInvalidQtyLike(holding)
}
