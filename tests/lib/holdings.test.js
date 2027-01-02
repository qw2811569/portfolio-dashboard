import { describe, it, expect } from 'vitest'
import {
  resolveHoldingPrice,
  getHoldingMarketValue,
  getHoldingUnrealizedPnl,
  getHoldingReturnPct,
  normalizeHoldingMetrics,
  normalizeHoldingRow,
  groupHoldingsByStrategy,
  sortHoldingsByPnl,
  applyTradeEntryToHoldings,
  buildHoldingPriceHints,
  normalizeHoldings,
} from '../../src/lib/holdings.js'

describe('lib/holdings.js', () => {
  const mockHolding = {
    code: '2330',
    name: '台積電',
    qty: 1000,
    cost: 500,
    price: 600,
  }

  describe('resolveHoldingPrice', () => {
    it('應該返回 overridePrice 如果提供', () => {
      expect(resolveHoldingPrice(mockHolding, 700)).toBe(700)
    })

    it('應該返回 stored price 如果沒有 overridePrice', () => {
      expect(resolveHoldingPrice(mockHolding)).toBe(600)
    })

    it('應該從 value/qty 計算如果沒有 price', () => {
      const holding = { ...mockHolding, price: 0, value: 600000 }
      expect(resolveHoldingPrice(holding)).toBe(600)
    })

    it('應該返回 0 如果沒有可用價格', () => {
      expect(resolveHoldingPrice({ code: '2330', qty: 0 })).toBe(0)
    })
  })

  describe('getHoldingMarketValue', () => {
    it('應該計算正確的市值', () => {
      expect(getHoldingMarketValue(mockHolding)).toBe(600000)
    })

    it('應該使用 overridePrice 計算', () => {
      expect(getHoldingMarketValue(mockHolding, 700)).toBe(700000)
    })
  })

  describe('getHoldingUnrealizedPnl', () => {
    it('應該計算正確的未實現損益', () => {
      expect(getHoldingUnrealizedPnl(mockHolding)).toBe(100000)
    })

    it('股價、股數、成本都讀得到時重算未實現損益，僅在缺欄位時才用預計算的 pnl', () => {
      const holding = { ...mockHolding, pnl: 150000 }
      expect(getHoldingUnrealizedPnl(holding)).toBe(100000)
      expect(getHoldingUnrealizedPnl({ code: '2330', value: 600000, pnl: 150000 })).toBe(150000)
    })

    it('missing cost 的 held position 即使帶舊 pnl 也必須回 null', () => {
      const holding = { ...mockHolding, cost: null, pnl: 600000 }
      expect(getHoldingUnrealizedPnl(holding)).toBeNull()
    })

    it('explicit zero cost 的 held position仍保留可知的市值損益', () => {
      const holding = { ...mockHolding, cost: 0, pnl: null }
      expect(getHoldingUnrealizedPnl(holding)).toBe(600000)
    })
  })

  describe('getHoldingReturnPct', () => {
    it('應該計算正確的報酬率', () => {
      expect(getHoldingReturnPct(mockHolding)).toBe(20)
    })

    it('股價、股數、成本都讀得到時重算報酬率，僅在缺欄位時才用預計算的 pct', () => {
      const holding = { ...mockHolding, pct: 25 }
      expect(getHoldingReturnPct(holding)).toBe(20)
      expect(getHoldingReturnPct({ code: '2330', value: 600000, pct: 25 })).toBe(25)
    })

    it('SWEEP-44: 持有的零成本部位（qty>0, price>0, cost 0）報酬率無定義 → null（非假 0）', () => {
      // Reverse-lock flipped: the old assertion demanded 0 for a gifted/stock-dividend holding,
      // i.e. a "+0.00% breakeven" for what is pure profit (gain ÷ 0 is undefined, not zero).
      const holding = { ...mockHolding, cost: 0 }
      expect(getHoldingReturnPct(holding)).toBeNull()
    })

    it('SWEEP-44: 空部位（qty 0）成本基準 0 → 0（合法，非未定義）', () => {
      const holding = { ...mockHolding, cost: 0, qty: 0 }
      expect(getHoldingReturnPct(holding)).toBe(0)
    })
  })

  describe('normalizeHoldingMetrics', () => {
    it('應該正確正規化持股指標', () => {
      const normalized = normalizeHoldingMetrics(mockHolding)
      expect(normalized.price).toBe(600)
      expect(normalized.value).toBe(600000)
      expect(normalized.pnl).toBe(100000)
      expect(normalized.pct).toBe(20)
    })

    it('missing cost 保留已知市值，但 pnl / pct 都是 null', () => {
      const normalized = normalizeHoldingMetrics({ ...mockHolding, cost: null })
      expect(normalized.value).toBe(600000)
      expect(normalized.pnl).toBeNull()
      expect(normalized.pct).toBeNull()
    })
  })

  describe('groupHoldingsByStrategy', () => {
    it('依 dossier classification 與 stockMeta 彙總策略分類市值', () => {
      const result = groupHoldingsByStrategy(
        [
          {
            code: '2330',
            name: '台積電',
            value: 600000,
            classification: { strategy: { value: '成長股' } },
          },
          { code: '0050', name: '元大台灣50', value: 200000 },
          { code: '053848', name: '亞翔權證', value: 100000, type: '權證' },
          { code: '9999', name: '未知', value: 100000 },
        ],
        {
          '0050': { strategy: 'ETF/指數' },
        }
      )
      const { rows } = result

      expect(rows.map((row) => row.label)).toEqual(['成長股', 'ETF / 防守', '權證', '其他'])
      expect(rows.find((row) => row.label === '成長股')?.weight).toBeCloseTo(0.6)
      expect(rows.find((row) => row.label === 'ETF / 防守')?.value).toBe(200000)
      expect(rows.reduce((sum, row) => sum + row.weight, 0)).toBeCloseTo(1)
      expect(result).toMatchObject({
        missingPriceCount: 0,
        includedValue: 1000000,
        hasIncompleteMetrics: false,
      })
    })

    it('partial book 回報缺價 coverage，且不替 priced subset 產生假 100% 權重', () => {
      const result = groupHoldingsByStrategy([
        {
          code: '2330',
          qty: 10,
          cost: 10,
          price: 20,
          classification: { strategy: '成長股' },
        },
        {
          code: '0050',
          qty: 10,
          cost: 10,
          price: 10,
          classification: { strategy: 'ETF' },
        },
        {
          code: '6488',
          qty: 10,
          cost: 10,
          price: null,
          value: 999999,
        },
      ])

      expect(result).toMatchObject({
        missingPriceCount: 1,
        includedValue: 300,
        hasIncompleteMetrics: true,
      })
      expect(result.rows).toHaveLength(2)
      expect(result.rows.every((row) => row.weight === null)).toBe(true)
    })

    it('all-missing book 與 empty book 保持可區分', () => {
      const allMissing = groupHoldingsByStrategy([
        { code: '6488', qty: 10, cost: 10, price: null, integrityIssue: 'missing-price' },
      ])
      const empty = groupHoldingsByStrategy([])

      expect(allMissing).toEqual({
        rows: [],
        missingPriceCount: 1,
        includedValue: 0,
        hasIncompleteMetrics: true,
      })
      expect(empty).toEqual({
        rows: [],
        missingPriceCount: 0,
        includedValue: 0,
        hasIncompleteMetrics: false,
      })
    })

    it('回傳 coverage-aware object（rows 是 array，非裸 array）以防 consumer 誤把回傳當 array', () => {
      // Qwen regression-safety: the return shape changed from an array to an object. Pin it explicitly
      // so a future refactor that reverts to a bare array (breaking HoldingsByStrategyBreakdown's
      // destructure) fails loudly here instead of throwing a TypeError in the component.
      const result = groupHoldingsByStrategy([{ code: '2330', qty: 10, cost: 10, price: 20 }])

      expect(Array.isArray(result)).toBe(false)
      expect(result).toHaveProperty('rows')
      expect(Array.isArray(result.rows)).toBe(true)
      expect(result).toHaveProperty('missingPriceCount')
      expect(result).toHaveProperty('includedValue')
      expect(result).toHaveProperty('hasIncompleteMetrics')
    })
  })

  describe('sortHoldingsByPnl', () => {
    it('missing P&L 在升冪與降冪都排最後，且不與真 0 混在一起', () => {
      const rows = [
        { code: 'MISSING', pnl: null },
        { code: 'ZERO', pnl: 0 },
        { code: 'WIN', pnl: 10 },
        { code: 'LOSS', pnl: -10 },
      ]

      expect(sortHoldingsByPnl(rows, 'desc').map((row) => row.code)).toEqual([
        'WIN',
        'ZERO',
        'LOSS',
        'MISSING',
      ])
      expect(sortHoldingsByPnl(rows, 'asc').map((row) => row.code)).toEqual([
        'LOSS',
        'ZERO',
        'WIN',
        'MISSING',
      ])
    })
  })

  describe('applyTradeEntryToHoldings', () => {
    it('infers ETF and warrant type when a new holding is created from upload flow', () => {
      const withEtf = applyTradeEntryToHoldings([], {
        action: '買進',
        code: '00637L',
        name: '滬深300正2',
        qty: 141,
        price: 18.99,
      })
      const withWarrant = applyTradeEntryToHoldings(withEtf, {
        action: '買進',
        code: '053848',
        name: '亞翔凱基5B購',
        qty: 8000,
        price: 1.81,
      })

      expect(withWarrant.find((row) => row.code === '00637L')?.type).toBe('ETF')
      expect(withWarrant.find((row) => row.code === '053848')?.type).toBe('權證')
    })

    it('classifies 00-prefixed ETFs (006208, 00981A, 0050) as ETF before 6-digit warrant rules', () => {
      let rows = applyTradeEntryToHoldings([], {
        action: '買進',
        code: '006208',
        name: '富邦台50',
        qty: 1000,
        price: 120,
      })
      rows = applyTradeEntryToHoldings(rows, {
        action: '買進',
        code: '00981A',
        name: '示範主動ETF',
        qty: 1000,
        price: 15,
      })
      rows = applyTradeEntryToHoldings(rows, {
        action: '買進',
        code: '0050',
        name: '元大台灣50',
        qty: 1000,
        price: 185,
      })
      rows = applyTradeEntryToHoldings(rows, {
        action: '買進',
        code: '030001',
        name: '示範權證甲',
        qty: 1000,
        price: 1.5,
      })
      rows = applyTradeEntryToHoldings(rows, {
        action: '買進',
        code: '070001',
        name: '示範權證乙',
        qty: 1000,
        price: 2.0,
      })

      expect(rows.find((row) => row.code === '006208')?.type).toBe('ETF')
      expect(rows.find((row) => row.code === '00981A')?.type).toBe('ETF')
      expect(rows.find((row) => row.code === '0050')?.type).toBe('ETF')
      expect(rows.find((row) => row.code === '030001')?.type).toBe('權證')
      expect(rows.find((row) => row.code === '070001')?.type).toBe('權證')
    })

    it('keeps 6-digit warrants with ETF/index keywords as 權證 while keeping 006208 and 00631L as ETF', () => {
      let rows = applyTradeEntryToHoldings([], {
        action: '買進',
        code: '030001',
        name: '測試50正2某某購01',
        qty: 1000,
        price: 1.5,
      })
      rows = applyTradeEntryToHoldings(rows, {
        action: '買進',
        code: '070002',
        name: '測試指數某某購02',
        qty: 1000,
        price: 2.0,
      })
      rows = applyTradeEntryToHoldings(rows, {
        action: '買進',
        code: '006208',
        name: '富邦台50',
        qty: 1000,
        price: 120,
      })
      rows = applyTradeEntryToHoldings(rows, {
        action: '買進',
        code: '00631L',
        name: '元大台灣50正2',
        qty: 1000,
        price: 200,
      })

      expect(rows.find((row) => row.code === '030001')?.type).toBe('權證')
      expect(rows.find((row) => row.code === '070002')?.type).toBe('權證')
      expect(rows.find((row) => row.code === '006208')?.type).toBe('ETF')
      expect(rows.find((row) => row.code === '00631L')?.type).toBe('ETF')
    })

    it('includes buy-side fee and tax in the new holding cost basis', () => {
      const after = applyTradeEntryToHoldings([], {
        action: '買進',
        code: '2330',
        name: '台積電',
        qty: 1000,
        price: 950,
        fee: 20,
        tax: 30,
      })

      expect(after).toHaveLength(1)
      expect(after[0].cost).toBeCloseTo(950.05, 2)
    })

    it('keeps legacy buy cost unchanged when fee and tax are absent', () => {
      const after = applyTradeEntryToHoldings([], {
        action: '買進',
        code: '2454',
        name: '聯發科',
        qty: 100,
        price: 1250,
      })

      expect(after[0].cost).toBeCloseTo(1250, 2)
    })

    it('weights additional buys with fee and tax included in the added cost basis', () => {
      const after = applyTradeEntryToHoldings(
        [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950, value: 950000 }],
        {
          action: '買進',
          code: '2330',
          name: '台積電',
          qty: 1000,
          price: 960,
          fee: 20,
          tax: 10,
        }
      )

      expect(after[0].qty).toBe(2000)
      expect(after[0].cost).toBe(930.015)
    })

    it('does not let sell-side fee or tax mutate the remaining holding cost', () => {
      const after = applyTradeEntryToHoldings(
        [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950, value: 950000 }],
        {
          action: '賣出',
          code: '2330',
          name: '台積電',
          qty: 100,
          price: 960,
          fee: 20,
          tax: 288,
        }
      )

      expect(after[0].qty).toBe(900)
      expect(after[0].cost).toBe(900)
    })

    it('A-3: stores up to 4 decimal places on warrant average cost and preserves legacy 2dp rows', () => {
      const bought1 = applyTradeEntryToHoldings([], {
        action: '買進',
        code: '053848',
        name: '測試權證',
        qty: 100000,
        price: 0.33,
      })
      const bought2 = applyTradeEntryToHoldings(bought1, {
        action: '買進',
        code: '053848',
        name: '測試權證',
        qty: 100000,
        price: 0.34,
      })
      expect(bought2[0].cost).toBe(0.335)

      const bought3 = applyTradeEntryToHoldings(bought2, {
        action: '買進',
        code: '053848',
        name: '測試權證',
        qty: 100000,
        price: 0.33,
      })
      expect(bought3[0].cost).toBe(0.3333)

      const legacy = normalizeHoldingRow({
        code: '2330',
        name: '台積電',
        qty: 1000,
        cost: 106.67,
        price: 110,
      })
      expect(legacy.cost).toBe(106.67)
    })
  })

  // Audit Phase 3A (Codex Phase 3 finding 1) — central holding
  // normalizer previously coerced `{qty: true, cost: true, price: true}`
  // into a 1-share / 1-cost / 1-price position via `Number(true) === 1`.
  // Snapshot/cron/storage repair paths all run through this code, so a
  // corrupt backup could corrupt portfolio totals. Strict coercion now
  // rejects booleans and emits `integrityIssue: 'invalid-numeric-field'`.
  describe('Audit Phase 3A · holdings normalizer strictness', () => {
    it('flags boolean-qty/cost holdings with invalid-numeric-field issue', () => {
      const row = normalizeHoldingRow({
        code: '2330',
        name: '台積電',
        qty: true,
        cost: true,
        price: true,
      })
      expect(row?.integrityIssue).toBe('invalid-numeric-field')
      // Boolean qty must NOT mint a 1-share or fake 0-share position; preserve raw boolean so isInvalidQtyLike catches it.
      expect(row?.qty).toBe(true)
      expect(row?.cost).toBeNull()
      expect(row?.value).toBeNull()
    })

    it('rejects boolean targetPrice (was minting 1)', () => {
      const row = normalizeHoldingRow({
        code: '2454',
        name: '聯發科',
        qty: 1,
        cost: 1200,
        price: 1260,
        targetPrice: true,
      })
      expect(row?.targetPrice).toBeNull()
    })

    it('preserves real 0 cost (distinct from null/missing)', () => {
      const row = normalizeHoldingRow({
        code: '2882',
        name: '國泰金',
        qty: 1000,
        cost: 0,
        price: 60,
      })
      // qty * 0 = 0 cost basis is preserved (legitimate zero-cost gifted shares).
      expect(row?.cost).toBe(0)
      expect(row?.qty).toBe(1000)
      expect(row?.integrityIssue).toBeNull()
    })

    it('preserves missing cost as null and tags the held row', () => {
      const row = normalizeHoldingRow({
        code: '2454',
        name: '聯發科',
        qty: 1,
        cost: null,
        price: 1200,
      })
      expect(row?.cost).toBeNull()
      expect(row?.value).toBe(1200)
      expect(row?.pnl).toBeNull()
      expect(row?.pct).toBeNull()
      expect(row?.integrityIssue).toBe('missing-cost')
    })

    it('rejects null/undefined holding price via strict coercion', () => {
      const row = normalizeHoldingRow({
        code: '3017',
        name: '奇鋐',
        qty: 100,
        cost: 1500,
        price: null,
      })
      expect(row?.price).toBe(0)
      expect(row?.integrityIssue).toBe('missing-price')
    })

    // Audit Phase 3A R2 (Codex R1 P1 incomplete) — trade application
    // path must also reject boolean trades before they mint a 1-share
    // position.
    it('rejects boolean qty/price trades via applyTradeEntryToHoldings (R2)', () => {
      const after = applyTradeEntryToHoldings([], {
        action: '買進',
        code: '2330',
        name: '台積電',
        qty: true,
        price: true,
      })
      expect(after).toHaveLength(0)
    })

    it('rejects null qty/price trades via applyTradeEntryToHoldings (R2)', () => {
      const after = applyTradeEntryToHoldings([], {
        action: '買進',
        code: '2454',
        name: '聯發科',
        qty: null,
        price: null,
      })
      expect(after).toHaveLength(0)
    })

    it('still applies a real numeric trade (preserves happy path)', () => {
      const after = applyTradeEntryToHoldings([], {
        action: '買進',
        code: '2882',
        name: '國泰金',
        qty: 1000,
        price: 60,
      })
      expect(after).toHaveLength(1)
      expect(after[0].qty).toBe(1000)
      expect(after[0].cost).toBeCloseTo(60, 2)
    })

    // Audit Phase 3A R2 — buildHoldingPriceHints must not coerce
    // boolean `true` into a $1 price hint.
    it('rejects boolean price in buildHoldingPriceHints (R2)', () => {
      const hints = buildHoldingPriceHints({
        analysisHistory: [{ changes: [{ code: '2330', price: true }] }],
      })
      expect(hints).toEqual({})
    })

    it('accepts real numeric price in buildHoldingPriceHints', () => {
      const hints = buildHoldingPriceHints({
        analysisHistory: [{ changes: [{ code: '2330', price: 950 }] }],
      })
      expect(hints).toEqual({ 2330: 950 })
    })

    it('boolean price hint propagated to normalizeHoldings does not corrupt holdings (R2)', () => {
      const hints = buildHoldingPriceHints({
        analysisHistory: [{ changes: [{ code: '2330', price: true }] }],
      })
      // Hints are empty, so normalizeHoldings sees no override and
      // falls back to stored / derived price (missing here).
      const normalized = normalizeHoldings(
        [{ code: '2330', name: '台積電', qty: 100, cost: 500 }],
        null,
        hints
      )
      expect(normalized[0].price).toBe(0)
      expect(normalized[0].integrityIssue).toBe('missing-price')
    })
  })
})
