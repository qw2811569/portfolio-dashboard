/**
 * Holdings Store
 *
 * Manages holdings state using Zustand
 */

import { create } from 'zustand'
// B6b-3: single canonical missing-price definition shared with useHoldings — a structurally
// missing holding ({qty>0, price:null}) with no integrityIssue metadata must count the same on
// both surfaces, so this selector and the hook can never diverge on "N 檔缺價".
import {
  aggregateHoldingMetrics,
  getHoldingDisplayMetric,
  isMissingPriceLike,
} from '../lib/holdingDisplayMetrics.js'
import {
  calculateHoldingCostBasis,
  calculateUnrealizedPnlFromValueAndCost,
} from '../lib/holdingMath.js'
import { parseFormattedNumber } from '../lib/numericUtils.js'

// Initial state
const createInitialState = () => ({
  holdings: [],
  watchlist: [],
  targets: {},
  fundamentals: {},
  analystReports: {},
  holdingDossiers: [],
  reversalConditions: {},
  scanQuery: '',
  scanFilter: '全部',
  sortBy: 'code',
  sortDir: 'asc',
  showReversal: false,
  attentionCount: 0,
  pendingCount: 0,
  targetUpdateCount: 0,
})

export const useHoldingsStore = create((set, get) => ({
  // State
  ...createInitialState(),

  // Actions - Holdings
  setHoldings: (holdings) => set({ holdings }),
  upsertHolding: (holding) =>
    set((state) => {
      const idx = state.holdings.findIndex((h) => h.code === holding.code)
      if (idx >= 0) {
        const next = [...state.holdings]
        next[idx] = holding
        return { holdings: next }
      }
      return { holdings: [...state.holdings, holding] }
    }),
  removeHolding: (code) =>
    set((state) => ({
      holdings: state.holdings.filter((h) => h.code !== code),
    })),

  // Actions - Watchlist
  setWatchlist: (watchlist) => set({ watchlist }),
  upsertWatchlist: (item) =>
    set((state) => {
      const idx = state.watchlist.findIndex((w) => w.code === item.code)
      if (idx >= 0) {
        const next = [...state.watchlist]
        next[idx] = item
        return { watchlist: next }
      }
      return { watchlist: [...state.watchlist, item] }
    }),
  removeWatchlist: (code) =>
    set((state) => ({
      watchlist: state.watchlist.filter((w) => w.code !== code),
    })),

  // Actions - Targets
  setTargets: (targets) => set({ targets }),
  updateTargetPrice: (code, targetPrice) =>
    set((state) => ({
      targets: { ...state.targets, [code]: { targetPrice, updatedAt: new Date().toISOString() } },
    })),

  // Actions - Fundamentals
  setFundamentals: (fundamentals) => set({ fundamentals }),
  upsertFundamentals: (code, entry) =>
    set((state) => ({
      fundamentals: { ...state.fundamentals, [code]: entry },
    })),

  // Actions - Analyst Reports
  setAnalystReports: (analystReports) => set({ analystReports }),

  // Actions - Dossiers
  setHoldingDossiers: (holdingDossiers) => set({ holdingDossiers }),

  // Actions - Reversal
  setReversalConditions: (reversalConditions) => set({ reversalConditions }),
  updateReversal: (code, condition) =>
    set((state) => ({
      reversalConditions: { ...state.reversalConditions, [code]: condition },
    })),

  // Actions - Scan
  setScanQuery: (scanQuery) => set({ scanQuery }),
  setScanFilter: (scanFilter) => set({ scanFilter }),
  setSortBy: (sortBy) => set({ sortBy }),
  setSortDir: (sortDir) => set({ sortDir }),
  setShowReversal: (showReversal) => set({ showReversal }),

  // Actions - Counts
  setAttentionCount: (attentionCount) => set({ attentionCount }),
  setPendingCount: (pendingCount) => set({ pendingCount }),
  setTargetUpdateCount: (targetUpdateCount) => set({ targetUpdateCount }),

  // Selectors
  getHoldingByCode: (code) => {
    const { holdings } = get()
    return holdings.find((h) => h.code === code)
  },

  getHoldingsSummary: () => {
    const { holdings } = get()
    const resolveStoreHoldingValue = (h) => {
      const explicitPrice = parseFormattedNumber(h?.price)
      if (explicitPrice != null && explicitPrice > 0 && parseFormattedNumber(h?.qty) != null) {
        const computed = getHoldingDisplayMetric(h).value
        if (computed != null) return computed
      }
      return h.value || 0
    }
    const totalValue = holdings.reduce((sum, h) => sum + resolveStoreHoldingValue(h), 0)
    let totalCost = 0
    let totalPnl = 0
    let knownPnlCount = 0
    let missingCostCount = 0
    const aggregateRows = []
    for (const h of holdings) {
      const qty = parseFormattedNumber(h?.qty) ?? 0
      const cost = parseFormattedNumber(h?.cost)
      if (qty > 0 && cost == null) {
        missingCostCount += 1
        continue
      }
      const basis = calculateHoldingCostBasis(cost ?? 0, qty)
      const explicitPrice = parseFormattedNumber(h?.price)
      const computedVal =
        explicitPrice != null && explicitPrice > 0 && parseFormattedNumber(h?.qty) != null
          ? getHoldingDisplayMetric(h).value
          : null
      const val = computedVal != null ? computedVal : (parseFormattedNumber(h?.value) ?? 0)
      const rowPnl = calculateUnrealizedPnlFromValueAndCost(val, basis) ?? 0
      totalCost += basis
      totalPnl += rowPnl
      knownPnlCount += 1
      const resolvedPrice =
        explicitPrice != null && explicitPrice > 0
          ? explicitPrice
          : qty > 0 && val > 0
            ? val / qty
            : null
      aggregateRows.push({
        ...h,
        qty,
        cost,
        ...(resolvedPrice != null ? { price: resolvedPrice } : {}),
        pnl: rowPnl,
      })
    }
    const totalRetPct = aggregateHoldingMetrics(aggregateRows).retPct

    return {
      totalValue,
      totalCost,
      totalPnl: knownPnlCount > 0 || missingCostCount === 0 ? totalPnl : null,
      totalRetPct,
      missingCostCount,
      count: holdings.length,
    }
  },

  // SWEEP-44: a holding whose return % is null (undefined — e.g. a zero-cost gifted position) is
  // neither a gainer nor a loser. `(pct || 0)` ranked it as a 0% breakeven, letting it surface in
  // a small book's top list. Exclude non-finite pct before ranking.
  getTopGainers: (limit = 5) => {
    const { holdings } = get()
    return [...holdings]
      .filter((h) => Number.isFinite(Number(h?.pct)) && h?.pct != null)
      .sort((a, b) => Number(b.pct) - Number(a.pct))
      .slice(0, limit)
  },

  getTopLosers: (limit = 5) => {
    const { holdings } = get()
    return [...holdings]
      .filter((h) => Number.isFinite(Number(h?.pct)) && h?.pct != null)
      .sort((a, b) => Number(a.pct) - Number(b.pct))
      .slice(0, limit)
  },

  getTop5: () => {
    const { holdings } = get()
    return [...holdings].sort((a, b) => (b.value || 0) - (a.value || 0)).slice(0, 5)
  },

  getHoldingsWithAlerts: () => {
    const { holdings } = get()
    return holdings.filter((h) => h.alert && h.alert.trim() !== '')
  },

  getHoldingsMissingPrices: () => {
    const { holdings } = get()
    return holdings.filter(isMissingPriceLike)
  },

  // Reset
  reset: () => set(createInitialState()),
}))
