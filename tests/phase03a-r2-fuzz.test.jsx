// @vitest-environment jsdom
// Audit Phase 3A R2 · Qwen JSDOM fuzz for production-breakage scenarios

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'

// --- Fuzz 1: boolean trade entry e2e ---
import { previewTradeApply, persistTradeApply } from '../src/lib/tradeApply.js'
import {
  applyTradeEntryToHoldings,
  buildHoldingPriceHints,
  normalizeHoldings,
} from '../src/lib/holdings.js'

// --- Fuzz 2: weeklyPdf alert:true edge case ---
import { buildWeeklyPdfData } from '../src/lib/weeklyPdfBuilder.js'

// --- Fuzz 4: DataSourceBadge cnyes_aggregate ---
import { DataSourceBadge } from '../src/components/common/DataSourceBadge.jsx'

// --- Fuzz 5: sort comparators with boolean pnl ---
import { sortHoldingsByPnl, sortHoldingsByReturn } from '../src/lib/holdings.js'

describe('Phase 3A R2 · Qwen JSDOM fuzz', () => {
  beforeEach(() => {
    window.localStorage.clear()
    global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }))
  })

  // === FUZZ 1: boolean trade entry must not reach holdings ===
  describe('Fuzz 1: boolean trade entry e2e', () => {
    it('normalizeTrades rejects boolean qty/price before preview', () => {
      const preview = previewTradeApply({
        holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 500, price: 550, value: 55000 }],
        trades: [
          { code: '2330', name: '台積電', action: '買進', qty: true, price: true },
          { code: '2454', name: '聯發科', action: '買進', qty: null, price: 1000 },
          { code: '2882', name: '國泰金', action: '買進', qty: 'N/A', price: 60 },
        ],
      })
      // All three malformed trades must be filtered out.
      expect(preview.trades).toHaveLength(0)
      // Holdings must be unchanged.
      expect(preview.after).toHaveLength(1)
      expect(preview.after[0].code).toBe('2330')
      expect(preview.after[0].qty).toBe(100)
    })

    it('normalizeTrades still accepts real numeric trades', () => {
      const preview = previewTradeApply({
        holdings: [],
        trades: [{ code: '2882', name: '國泰金', action: '買進', qty: 1000, price: 60 }],
      })
      expect(preview.trades).toHaveLength(1)
      expect(preview.after).toHaveLength(1)
      expect(preview.after[0].qty).toBe(1000)
    })

    it('normalizeTrades rejects zero qty/price (must be positive)', () => {
      const preview = previewTradeApply({
        holdings: [],
        trades: [
          { code: '2330', name: '台積電', action: '買進', qty: 0, price: 500 },
          { code: '2454', name: '聯發科', action: '買進', qty: 10, price: 0 },
        ],
      })
      expect(preview.trades).toHaveLength(0)
    })
  })

  // === FUZZ 2: alert:true must not be treated as real alert in weeklyPdf ===
  describe('Fuzz 2: alert:true edge case in weeklyPdf', () => {
    it('holding with alert:true does NOT mint a risk row', () => {
      const data = buildWeeklyPdfData({
        portfolioName: '測試組合',
        complianceMode: 'insider-compressed',
        holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 500, price: 550, alert: true }],
        newsEvents: [],
        isClosedEvent: () => false,
      })
      // No risk row should appear because alert:true is not a string.
      const riskRow = data.insiderSection?.rows?.find((r) => r.startsWith('風險：'))
      expect(riskRow).toBeUndefined()
    })

    it('holding with alert:"法說會待驗證" DOES mint a risk row', () => {
      const data = buildWeeklyPdfData({
        portfolioName: '測試組合',
        complianceMode: 'insider-compressed',
        holdings: [
          { code: '2330', name: '台積電', qty: 100, cost: 500, price: 550, alert: '法說會待驗證' },
        ],
        newsEvents: [],
        isClosedEvent: () => false,
      })
      const riskRow = data.insiderSection?.rows?.find((r) => r.startsWith('風險：'))
      expect(riskRow).toBeDefined()
      expect(riskRow).toContain('風險：1 檔')
      expect(riskRow).not.toContain('台積電')
      expect(riskRow).not.toContain('2330')
    })

    it('holding with alert:1 (number) does NOT mint a risk row', () => {
      const data = buildWeeklyPdfData({
        portfolioName: '測試組合',
        complianceMode: 'insider-compressed',
        holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 500, price: 550, alert: 1 }],
        newsEvents: [],
        isClosedEvent: () => false,
      })
      const riskRow = data.insiderSection?.rows?.find((r) => r.startsWith('風險：'))
      expect(riskRow).toBeUndefined()
    })
  })

  // === FUZZ 3: price hint propagation must not corrupt holdings ===
  describe('Fuzz 3: price hint → normalizeHoldings $1 mint', () => {
    it('boolean price hint does not leak into normalizeHoldings', () => {
      const hints = buildHoldingPriceHints({
        analysisHistory: [{ changes: [{ code: '2330', price: true }] }],
        fallbackRows: [{ code: '2330', price: true }],
      })
      // Hints must be empty (boolean rejected).
      expect(hints).toEqual({})

      const normalized = normalizeHoldings(
        [{ code: '2330', name: '台積電', qty: 100, cost: 500 }],
        null,
        hints
      )
      // Without a price hint, normalizeHoldings should fall back to 0
      // and flag missing-price.
      expect(normalized[0].price).toBe(0)
      expect(normalized[0].integrityIssue).toBe('missing-price')
    })

    it('real numeric price hint DOES propagate correctly', () => {
      const hints = buildHoldingPriceHints({
        analysisHistory: [{ changes: [{ code: '2330', price: 950 }] }],
      })
      expect(hints).toEqual({ 2330: 950 })

      const normalized = normalizeHoldings(
        [{ code: '2330', name: '台積電', qty: 100, cost: 500 }],
        null,
        hints
      )
      expect(normalized[0].price).toBe(950)
      expect(normalized[0].integrityIssue).toBeFalsy()
    })
  })

  // === FUZZ 5: DataSourceBadge cnyes_aggregate ===
  describe('Fuzz 5: DataSourceBadge cnyes_aggregate', () => {
    it('cnyes_aggregate renders 鉅亨網 共識 not FactSet 共識', () => {
      const { container } = render(<DataSourceBadge source="cnyes_aggregate" />)
      const text = container.textContent || ''
      expect(text).toContain('鉅亨網')
      expect(text).not.toContain('FactSet')
    })

    it('cnyes source falls back to 手動輸入 (not in SOURCE_META)', () => {
      const { container } = render(<DataSourceBadge source="cnyes" />)
      const text = container.textContent || ''
      // `cnyes` (without _aggregate) is not in SOURCE_META, so falls back to user_manual.
      expect(text).toBe('手動輸入')
    })
  })

  // === FUZZ 6: sort comparators with boolean pnl/pct ===
  describe('Fuzz 6: sort comparators with boolean pnl/pct', () => {
    it('sortHoldingsByPnl: boolean pnl does not sort at 1', () => {
      const holdings = [
        { code: 'A', pnl: true },
        { code: 'B', pnl: 50 },
        { code: 'C', pnl: -10 },
        { code: 'D', pnl: null },
      ]
      const sorted = sortHoldingsByPnl(holdings, 'desc')
      expect(sorted[0].code).toBe('B')
      // B6b-3 contract migration: sortHoldingsByPnl now matches sortHoldingsByReturn's SWEEP-44
      // null-last semantics — a non-rankable pnl (boolean `true` and `null` both reject via
      // toNullableNumber) sorts to the END rather than being coerced to a fake 0 breakeven.
      // Core invariant preserved and strengthened: corrupt boolean `true` still never sorts as a
      // high pnl (it sorts LAST, further from the top than the old ??0 middle). A real loss (-10)
      // must NOT be buried below unknowns, so C is the last REAL number and A/D fall below it.
      const aIdx = sorted.findIndex((h) => h.code === 'A')
      const dIdx = sorted.findIndex((h) => h.code === 'D')
      const cIdx = sorted.findIndex((h) => h.code === 'C')
      expect(cIdx).toBe(1)
      expect(aIdx).toBeGreaterThan(cIdx)
      expect(dIdx).toBeGreaterThan(cIdx)
    })

    it('sortHoldingsByReturn: boolean pct does not sort at 1', () => {
      const holdings = [
        { code: 'A', pct: true },
        { code: 'B', pct: 15.5 },
        { code: 'C', pct: -3.2 },
      ]
      const sorted = sortHoldingsByReturn(holdings, 'desc')
      expect(sorted[0].code).toBe('B')
    })
  })
})
