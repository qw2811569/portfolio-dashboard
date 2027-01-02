// @ts-check
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { buildPortfolioSnapshot } from '../../api/cron/snapshot-portfolios.js'
import { normalizePortfolioSnapshot } from '../../api/_lib/portfolio-snapshots.js'
import { QuoteCoverageLine } from '../../src/components/common/QuoteCoverageLine.jsx'
import Header from '../../src/components/Header.jsx'
import HoldingsPanelChunk from '../../src/components/holdings/HoldingsPanelChunk.jsx'
import { HoldingsTable } from '../../src/components/holdings/HoldingsTable.jsx'
import { OverviewPanel } from '../../src/components/overview/OverviewPanel.jsx'
import { buildConcentrationRiskContext } from '../../src/lib/dailyAnalysisRuntime.js'
import {
  buildIndustryAllocation,
  normalizeDailyPrintPayload,
  pickTopHolding,
} from '../../src/lib/dailyPrintPayload.js'
import { formatLeftOutNote } from '../../src/lib/dayValuation.js'
import { buildDailyHoldingDossierContext } from '../../src/lib/dossierUtils.js'
import {
  getHoldingDisplayMetric,
  INVALID_QTY_PROMPT_NOTE,
  isInvalidQtyLike,
  isMissingPriceLike,
} from '../../src/lib/holdingDisplayMetrics.js'
import { calculateHoldingCostBasis } from '../../src/lib/holdingMath.js'
import {
  getHoldingCostBasis,
  getPortfolioCost,
  normalizeHoldingRow,
} from '../../src/lib/holdings.js'
import { buildHoldingsFilterModel } from '../../src/lib/holdingsFilters.js'

const INVALID_QTY_CASES = [
  { label: 'blank string', row: { code: '2330', name: '台積電', qty: '', cost: 900, price: 950 } },
  { label: 'em-dash', row: { code: '2330', name: '台積電', qty: '—', cost: 900, price: 950 } },
  {
    label: 'boolean true',
    row: { code: '2330', name: '台積電', qty: true, cost: 900, price: 950 },
  },
  {
    label: 'boolean false',
    row: { code: '2330', name: '台積電', qty: false, cost: 900, price: 950 },
  },
  {
    label: 'missing-price without qty key',
    row: { code: '2330', name: '台積電', cost: 900, price: 0, integrityIssue: 'missing-price' },
  },
]

const INVALID_COST_CASES = [
  { label: 'blank string', row: { code: '2330', name: '台積電', qty: 100, cost: '', price: 950 } },
  { label: 'em-dash', row: { code: '2330', name: '台積電', qty: 100, cost: '—', price: 950 } },
  {
    label: 'boolean true',
    row: { code: '2330', name: '台積電', qty: 100, cost: true, price: 950 },
  },
  { label: 'missing cost key', row: { code: '2330', name: '台積電', qty: 100, price: 950 } },
]

afterEach(() => {
  cleanup()
})

describe('PD-107 Group A · unreadable qty & snapshot cost basis', () => {
  describe('A.1 · single authority isInvalidQtyLike (booleans + missing-price without qty; legacy cleared preserved)', () => {
    it.each(INVALID_QTY_CASES)(
      'treats $label as invalid qty through normalizeHoldingRow and HoldingsTable',
      ({ row }) => {
        expect(isInvalidQtyLike(row)).toBe(true)
        expect(isMissingPriceLike(row)).toBe(false)

        const normalized = normalizeHoldingRow(row)
        expect(normalized).not.toBeNull()
        expect(isInvalidQtyLike(normalized)).toBe(true)
        expect(normalized?.value).toBeNull()
        expect(normalized?.pnl).toBeNull()
        expect(normalized?.pct).toBeNull()

        const metric = getHoldingDisplayMetric(normalized)
        expect(metric.hasInvalidQty).toBe(true)
        expect(metric.value).toBeNull()

        const { container } = render(
          <HoldingsTable holdings={[normalized]} portfolioTotalValue={0} viewMode="retail" />
        )
        expect(container.textContent).toContain('股數讀不到')
        expect(container.textContent).not.toContain('0 股')
      }
    )

    it('preserves legacy cleared rows without qty key as 0 shares', () => {
      const cleared = { code: '2317', name: '鴻海', cost: 100, price: 120 }
      expect(isInvalidQtyLike(cleared)).toBe(false)
      const normalized = normalizeHoldingRow(cleared)
      expect(normalized?.qty).toBe(0)
      expect(normalized?.value).toBe(0)
      expect(normalized?.integrityIssue).toBeNull()
    })
  })

  describe('A.2 · dailyAnalysisRuntime, dailyPrintPayload, dossierUtils, holdingsFilters', () => {
    it.each(INVALID_QTY_CASES)(
      'dailyAnalysisRuntime.buildConcentrationRiskContext excludes $label and discloses unreadable qty',
      ({ row }) => {
        const result = buildConcentrationRiskContext({
          holdings: [
            { ...row, industry: '半導體' },
            { code: '2317', name: '鴻海', industry: '電子代工', qty: 100, cost: 100, price: 200 },
          ],
        })
        expect(result).toContain('電子代工 100%')
        expect(result).not.toContain('半導體 0%')
        expect(result).toContain('1 檔股數讀不到未納入')

        const onlyInvalid = buildConcentrationRiskContext({
          holdings: [{ ...row, industry: '半導體' }],
        })
        expect(onlyInvalid).toBe('1 檔股數讀不到，集中度無法計算')
      }
    )

    it('dailyAnalysisRuntime.buildConcentrationRiskContext output is unchanged when all data is valid', () => {
      const result = buildConcentrationRiskContext({
        holdings: [
          { code: '2330', name: '台積電', industry: '半導體', qty: 100, cost: 900, price: 1000 },
          { code: '2317', name: '鴻海', industry: '電子代工', qty: 500, cost: 150, price: 200 },
        ],
      })
      expect(result).toBe(
        '半導體 50%（1 檔：2330）、電子代工 50%（1 檔：2317） · 前 3 群佔 100% · 集中度高'
      )
    })

    it('dailyAnalysisRuntime.buildConcentrationRiskContext deduplicates omitted stock counts by normalized code', () => {
      const result = buildConcentrationRiskContext({
        holdings: [
          { code: '2330', name: '台積電', industry: '半導體', qty: 100, cost: 8, price: 0 },
          { code: ' 2330 ', name: '台積電', industry: '半導體', qty: 50, cost: 8, price: 0 },
          { code: '2454', name: '聯發科', industry: 'IC設計', qty: '—', cost: 8, price: 10 },
          { code: '2454', name: '聯發科', industry: 'IC設計', qty: '—', cost: 8, price: 10 },
          { code: '2317', name: '鴻海', industry: '電子代工', qty: 100, cost: 8, price: 10 },
        ],
      })
      expect(result).toContain('1 檔缺收盤價未納入')
      expect(result).toContain('1 檔股數讀不到未納入')
      expect(result).not.toContain('2 檔缺收盤價')
      expect(result).not.toContain('2 檔股數讀不到')
    })

    it.each(INVALID_QTY_CASES)(
      'dailyPrintPayload returns null value and pricedCount=0 for $label',
      ({ row }) => {
        const holding = {
          ...row,
          industry: '半導體',
          dayQuote: { current: true, price: 950, day: '2026-12-30' },
        }
        const alloc = buildIndustryAllocation([holding], [], 100000)
        expect(alloc[0]?.value).toBeNull()
        expect(alloc[0]?.pricedCount).toBe(0)
        expect(alloc[0]?.weightPct).toBeNull()
        expect(pickTopHolding([holding], 100000)).toBeNull()

        const payload = normalizeDailyPrintPayload({
          dailyReport: { id: 'pd107-a2', date: '2026/12/30', changes: [] },
          holdings: [holding],
          totalVal: 100000,
        })
        expect(payload.industryAllocation[0]?.value).toBeNull()
        expect(payload.industryAllocation[0]?.pricedCount).toBe(0)
      }
    )

    it('dailyPrintPayload preserves value=0, pricedCount=1, weightPct=0 for confirmed 0-share and legacy cleared rows', () => {
      const holdings = [
        { code: '2330', name: '台積電', industry: '半導體', qty: 0, price: 10, cost: 8 },
        { code: '2454', name: '聯發科', industry: 'IC設計', price: 10, cost: 8 },
        {
          code: '2308',
          name: '台達電',
          industry: '電源',
          qty: 0,
          price: 10,
          cost: 8,
          dayQuote: { current: true, price: 10, day: '2026-12-30' },
        },
        { code: '2317', name: '鴻海', industry: '電子代工', qty: 100, price: 200, cost: 150 },
      ]
      const payload = normalizeDailyPrintPayload({
        dailyReport: { id: 'pd107-m1', date: '2026/12/30', changes: [] },
        holdings,
        totalVal: 20000,
      })
      for (const industry of ['半導體', 'IC設計', '電源']) {
        const row = payload.industryAllocation.find((item) => item.industry === industry)
        expect(row).toMatchObject({ value: 0, pricedCount: 1, weightPct: 0 })
      }
      const normal = payload.industryAllocation.find((item) => item.industry === '電子代工')
      expect(normal).toMatchObject({ value: 20000, pricedCount: 1, weightPct: 100 })
    })

    it('dailyPrintPayload falls back to price * qty when explicit value is unreadable but price and qty are valid', () => {
      const payload = normalizeDailyPrintPayload({
        dailyReport: { id: 'pd107-min2', date: '2026/12/30', changes: [] },
        holdings: [
          {
            code: '2330',
            name: '台積電',
            industry: '半導體',
            qty: 100,
            price: 10,
            cost: 8,
            value: '—',
          },
          {
            code: '2317',
            name: '鴻海',
            industry: '電子代工',
            qty: 100,
            price: 10,
            cost: 8,
            value: 1000,
          },
        ],
        totalVal: 2000,
      })
      const semi = payload.industryAllocation.find((item) => item.industry === '半導體')
      expect(semi).toMatchObject({ value: 1000, pricedCount: 1, weightPct: 50 })
    })

    it.each(INVALID_QTY_CASES)(
      'dossierUtils.buildDailyHoldingDossierContext emits unreadable qty note instead of 數量:0 for $label',
      ({ row }) => {
        const dossier = {
          code: row.code,
          name: row.name,
          position: row,
          stockMeta: { strategy: '核心持股' },
        }
        const compactText = buildDailyHoldingDossierContext(dossier, null, { compact: true })
        expect(compactText).toContain('股數讀不到')
        expect(compactText).toContain(INVALID_QTY_PROMPT_NOTE)
        expect(compactText).not.toContain('數量:0')

        const fullText = buildDailyHoldingDossierContext(dossier, null, { compact: false })
        expect(fullText).toContain('股數讀不到')
        expect(fullText).toContain(INVALID_QTY_PROMPT_NOTE)
        if (row.price === 0) {
          expect(fullText).toContain('收盤價: 無收盤價（資料缺失）')
          expect(fullText).not.toContain('收盤價: 0')
          expect(compactText).toContain('收盤:無收盤價')
        }
      }
    )

    it('dossierUtils full mode reports missing close price instead of 收盤價: 0 when qty is unreadable and price is missing', () => {
      for (const badPrice of [0, '', '—', true, undefined]) {
        const position = {
          cost: 8,
          integrityIssue: 'missing-price',
          ...(badPrice !== undefined ? { price: badPrice } : {}),
        }
        const fullText = buildDailyHoldingDossierContext(
          { code: '2330', name: '台積電', position },
          null,
          { compact: false }
        )
        expect(fullText).toContain('持股數量: 股數讀不到')
        expect(fullText).toContain('收盤價: 無收盤價（資料缺失）')
        expect(fullText).not.toContain('收盤價: 0')
      }
    })

    it.each(INVALID_QTY_CASES)(
      'holdingsFilters returns null weight and reports excluded concentration count for $label',
      ({ row }) => {
        const model = buildHoldingsFilterModel({
          holdings: [
            { ...row, industry: '半導體' },
            { code: '2317', name: '鴻海', industry: '電子代工', qty: 100, cost: 100, price: 200 },
          ],
        })
        const badRow = model.rows.find((r) => r.code === '2330')
        const goodRow = model.rows.find((r) => r.code === '2317')
        expect(badRow?.weight).toBeNull()
        expect(badRow?.riskFlags).not.toContain('singleOver20')
        expect(goodRow?.weight).toBe(1)
        expect(goodRow?.riskFlags).toContain('singleOver20')
        expect(model.concentrationCoverage).toMatchObject({
          coveredCount: 1,
          excludedCount: 1,
          invalidQtyCount: 1,
        })
      }
    )

    it('holdingsFilters control group has 0 excluded when all rows are valid', () => {
      const model = buildHoldingsFilterModel({
        holdings: [
          { code: '2330', name: '台積電', industry: '半導體', qty: 100, cost: 900, price: 1000 },
          { code: '2317', name: '鴻海', industry: '電子代工', qty: 500, cost: 150, price: 200 },
        ],
      })
      expect(model.concentrationCoverage).toMatchObject({
        coveredCount: 2,
        excludedCount: 0,
        invalidQtyCount: 0,
        missingPriceCount: 0,
      })
      expect(model.rows.find((r) => r.code === '2330')?.weight).toBeCloseTo(0.5, 6)
    })

    it('holdingsFilters keeps per-row weights distinct when two rows share the same code', () => {
      const model = buildHoldingsFilterModel({
        holdings: [
          { code: '2330', name: '台積電', industry: '半導體', qty: 100, cost: 900, price: 1000 },
          { code: '2330', name: '台積電', industry: '半導體', qty: '—', cost: 900, price: 1000 },
        ],
      })
      expect(model.rows).toHaveLength(2)
      expect(model.rows[0]?.weight).toBe(1)
      expect(model.rows[0]?.riskFlags).toContain('singleOver20')
      expect(model.rows[1]?.weight).toBeNull()
      expect(model.rows[1]?.riskFlags).not.toContain('singleOver20')
      expect(model.concentrationCoverage).toMatchObject({
        coveredCount: 1,
        excludedCount: 1,
        invalidQtyCount: 1,
      })
    })

    it('holdingsFilters counts concentrationCoverage exclusions by distinct normalized code', () => {
      const twoMissingSameCode = buildHoldingsFilterModel({
        holdings: [
          {
            code: '2330',
            name: '台積電',
            industry: '半導體',
            qty: 100,
            price: 0,
            cost: 8,
            integrityIssue: 'missing-price',
          },
          {
            code: ' 2330 ',
            name: '台積電',
            industry: '半導體',
            qty: 50,
            price: 0,
            cost: 8,
            integrityIssue: 'missing-price',
          },
          { code: '2317', name: '鴻海', industry: '電子代工', qty: 100, price: 10, cost: 8 },
        ],
      })
      expect(twoMissingSameCode.concentrationCoverage).toEqual({
        coveredCount: 1,
        excludedCount: 1,
        invalidQtyCount: 0,
        missingPriceCount: 1,
        note: '集中度少算 1 檔（1 檔缺收盤價）',
      })

      const oneGoodOneBadSameCode = buildHoldingsFilterModel({
        holdings: [
          { code: '2330', name: '台積電', industry: '半導體', qty: 100, price: 10, cost: 8 },
          {
            code: '2330',
            name: '台積電',
            industry: '半導體',
            qty: 50,
            price: 0,
            cost: 8,
            integrityIssue: 'missing-price',
          },
        ],
      })
      expect(oneGoodOneBadSameCode.concentrationCoverage).toEqual({
        coveredCount: 1,
        excludedCount: 1,
        invalidQtyCount: 0,
        missingPriceCount: 1,
        note: '集中度少算 1 檔（1 檔缺收盤價）',
      })

      const twoDistinctMissingCodes = buildHoldingsFilterModel({
        holdings: [
          {
            code: '2330',
            name: '台積電',
            industry: '半導體',
            qty: 100,
            price: 0,
            cost: 8,
            integrityIssue: 'missing-price',
          },
          {
            code: '2454',
            name: '聯發科',
            industry: 'IC設計',
            qty: 50,
            price: 0,
            cost: 8,
            integrityIssue: 'missing-price',
          },
          { code: '2317', name: '鴻海', industry: '電子代工', qty: 100, price: 10, cost: 8 },
        ],
      })
      expect(twoDistinctMissingCodes.concentrationCoverage).toEqual({
        coveredCount: 1,
        excludedCount: 2,
        invalidQtyCount: 0,
        missingPriceCount: 2,
        note: '集中度少算 2 檔（2 檔缺收盤價）',
      })
    })

    it('HoldingsPanelChunk renders concentrationCoverage.note on the filter bar when excludedCount > 0 and omits it when 0', () => {
      const prevMatchMedia = window.matchMedia
      window.matchMedia = () => ({
        matches: true,
        media: '(max-width: 767px)',
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })
      try {
        const holdingsWithInvalid = [
          { code: '2330', name: '台積電', industry: '半導體', qty: '—', cost: 900, price: 950 },
          { code: '2317', name: '鴻海', industry: '電子代工', qty: 100, cost: 150, price: 200 },
        ]
        const { unmount } = render(
          <HoldingsPanelChunk
            panelProps={{
              activePortfolioId: 'me',
              holdings: holdingsWithInvalid,
              totalVal: 20000,
            }}
            tableProps={{
              holdings: holdingsWithInvalid,
              viewMode: 'retail',
            }}
          />
        )
        const note = screen.getByTestId('holdings-concentration-coverage-note')
        expect(note.textContent).toBe('集中度少算 1 檔（1 檔股數讀不到）')
        unmount()

        const validHoldings = [
          { code: '2330', name: '台積電', industry: '半導體', qty: 100, cost: 900, price: 1000 },
          { code: '2317', name: '鴻海', industry: '電子代工', qty: 100, cost: 150, price: 200 },
        ]
        render(
          <HoldingsPanelChunk
            panelProps={{
              activePortfolioId: 'me',
              holdings: validHoldings,
              totalVal: 120000,
            }}
            tableProps={{
              holdings: validHoldings,
              viewMode: 'retail',
            }}
          />
        )
        expect(screen.queryByTestId('holdings-concentration-coverage-note')).toBeNull()
      } finally {
        window.matchMedia = prevMatchMedia
      }
    })
  })

  describe('A.3 · holdingMath & daily snapshot totalCost fail closed to null', () => {
    it.each(INVALID_COST_CASES)(
      'returns null totalCost in snapshot when a holding has $label cost',
      ({ row }) => {
        expect(calculateHoldingCostBasis(row.cost, row.qty)).toBeNull()
        expect(getHoldingCostBasis(row)).toBeNull()
        const holdings = [row, { code: '2317', name: '鴻海', qty: 100, cost: 150, price: 160 }]
        expect(getPortfolioCost(holdings)).toBeNull()

        const snap = buildPortfolioSnapshot(
          'me',
          holdings,
          { 2330: { price: 950 }, 2317: { price: 160 } },
          '2026-12-30'
        )
        expect(snap.totalCost).toBeNull()

        const normalizedSnap = normalizePortfolioSnapshot(snap)
        expect(normalizedSnap).not.toBeNull()
        expect(normalizedSnap?.totalCost).toBeNull()
      }
    )

    it.each(INVALID_QTY_CASES)(
      'returns null totalCost in snapshot when a holding has $label qty',
      ({ row }) => {
        expect(getHoldingCostBasis(row)).toBeNull()
        const holdings = [row, { code: '2317', name: '鴻海', qty: 100, cost: 150, price: 160 }]
        expect(getPortfolioCost(holdings)).toBeNull()

        const snap = buildPortfolioSnapshot(
          'me',
          holdings,
          { 2330: { price: 950 }, 2317: { price: 160 } },
          '2026-12-30'
        )
        expect(snap.totalCost).toBeNull()
      }
    )

    it('computes exact totalCost when all holdings have valid cost and qty (including legacy cleared rows)', () => {
      const holdings = [
        { code: '2330', name: '台積電', qty: 100, cost: 900, price: 950 },
        { code: '2317', name: '鴻海', cost: 150, price: 160 }, // legacy cleared row -> 0 shares
      ]
      const snap = buildPortfolioSnapshot(
        'me',
        holdings,
        { 2330: { price: 950 }, 2317: { price: 160 } },
        '2026-12-30'
      )
      expect(snap.totalCost).toBe(90000)
    })
  })

  describe('A.4 · overview total value & shared left-out note when a whole portfolio has unreadable qty', () => {
    it('formatLeftOutNote shares one phrasing for missing-price and invalid-qty counts', () => {
      expect(formatLeftOutNote(0, 0)).toBe('')
      expect(formatLeftOutNote(3, 0)).toBe('3 檔沒有當天報價，沒算在裡面')
      expect(formatLeftOutNote(0, 2)).toBe('2 檔股數讀不到，沒算在裡面')
      expect(formatLeftOutNote(3, 2)).toBe('3 檔沒有當天報價、2 檔股數讀不到，沒算在裡面')
    })

    it('OverviewPanel QuoteCoverageLine and Header contextLeftOutNote both disclose invalid-qty portfolio', () => {
      const portfolios = [
        {
          id: 'me',
          name: '主組合',
          holdingCount: 1,
          holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 900, price: 1000 }],
          totalValue: 100000,
          totalPnl: 10000,
          retPct: 11.11,
          quoteDay: '2026-12-30',
          quotedCount: 1,
          quotableCount: 1,
          missingPriceCount: 0,
          invalidQtyCount: 0,
        },
        {
          id: 'p2',
          name: '次組合',
          holdingCount: 2,
          holdings: [
            { code: '2317', name: '鴻海', qty: '—', cost: 150, price: 160 },
            { code: '2454', name: '聯發科', qty: true, cost: 1000, price: 1200 },
          ],
          totalValue: null,
          totalPnl: null,
          retPct: null,
          quoteDay: null,
          quotedCount: 0,
          quotableCount: 0,
          missingPriceCount: 0,
          invalidQtyCount: 2,
        },
      ]

      const { unmount } = render(
        <OverviewPanel
          portfolioCount={2}
          totalValue={100000}
          totalPnl={10000}
          portfolios={portfolios}
          activePortfolioId="me"
          duplicateHoldings={[]}
          pendingItems={[]}
          watchlistCount={0}
          missingTargetCount={0}
          resolvedTradingDay="2026-12-30"
          onExit={() => {}}
          onSwitch={() => {}}
        />
      )
      const coverageLine = screen.getByTestId('overview-quote-coverage')
      expect(coverageLine.textContent).toContain('1/1 檔有報價')
      expect(coverageLine.textContent).toContain('2 檔股數讀不到，沒算在裡面')
      unmount()

      const prevMatchMedia = window.matchMedia
      window.matchMedia = () => ({
        matches: true,
        media: '(max-width: 767px)',
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })
      try {
        render(
          <Header
            viewMode="overview"
            OVERVIEW_VIEW_MODE="overview"
            activePortfolioId="me"
            portfolioSummaries={portfolios}
            overviewTotalValue={100000}
            tabs={[]}
            tab="overview"
            setTab={() => {}}
            openOverview={() => {}}
          />
        )
        fireEvent.click(screen.getByTestId('header-mobile-overflow-toggle'))
        const contextLabel = screen.getByTestId('portfolio-context-label')
        expect(contextLabel.textContent).toContain('總市值 100,000')
        expect(contextLabel.textContent).toContain('2 檔股數讀不到，沒算在裡面')

        const select = screen.getByTestId('portfolio-select')
        const options = Array.from(select.querySelectorAll('option')).map((opt) => opt.textContent)
        expect(options[0]).not.toContain('沒算在裡面')
        expect(options[1]).toContain('（2 檔股數讀不到，沒算在裡面）')
      } finally {
        window.matchMedia = prevMatchMedia
      }
    })

    it('QuoteCoverageLine renders left-out note even when every holding has unreadable qty (expectedCount=0)', () => {
      render(
        <QuoteCoverageLine
          testId="all-invalid-qty-coverage"
          coveredCount={0}
          expectedCount={0}
          invalidQtyCount={2}
          resolvedTradingDay="2026-12-30"
        />
      )
      expect(screen.getByTestId('all-invalid-qty-coverage').textContent).toContain(
        '2 檔股數讀不到，沒算在裡面'
      )
    })
  })
})
