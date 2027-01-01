// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  HoldingsAggregateOnlyPanel,
  computeHoldingsAggregate,
} from '../../src/components/holdings/HoldingsAggregateOnlyPanel.jsx'

/**
 * B-019 (full-sweep 2026-05-25): insider-mode replacement for the
 * holdings table per-stock row list. Tests lock the contract that
 * NO per-stock identity (code / name / valuation) leaks through the
 * aggregate-only panel.
 */
describe('lib HoldingsAggregateOnlyPanel · computeHoldingsAggregate', () => {
  it('computes total value / cost / pnl / return-pct from holdings', () => {
    const aggregate = computeHoldingsAggregate([
      { qty: 10, cost: 900, price: 950, value: 9500, pnl: 500 },
      { qty: 5, cost: 1000, price: 800, value: 4000, pnl: -1000 },
    ])
    expect(aggregate).toMatchObject({
      holdingCount: 2,
      totalValue: 13500,
      totalPnl: -500,
      profitableCount: 1,
      losingCount: 1,
    })
  })

  it('counts a holding priced on an earlier day but keeps it out of value and P&L', () => {
    const aggregate = computeHoldingsAggregate([
      { qty: 10, cost: 900, price: 950, value: 9500, dayQuote: { current: true } },
      { qty: 1000, cost: 2, price: 5, value: 5000, dayQuote: { current: false } },
    ])
    expect(aggregate).toMatchObject({
      holdingCount: 2,
      totalValue: 9500,
      totalPnl: 500,
      missingPriceCount: 1,
      profitableCount: 1,
    })
  })

  it('knows no P&L or return when cash is the only row with a price', () => {
    const aggregate = computeHoldingsAggregate([
      { code: 'CASH', type: '現金', qty: 1, cost: 5000, price: 5000, dayQuote: { current: true } },
      { code: '2330', qty: 10, cost: 900, price: 950, dayQuote: { current: false } },
    ])
    expect(aggregate).toMatchObject({ totalValue: 5000, totalPnl: null, totalReturnPct: null })
  })

  it('C1: excludes a missing-price holding fabricated pnl from the aggregate tally', () => {
    const aggregate = computeHoldingsAggregate([
      { qty: 10, cost: 900, price: 950, value: 9500, pnl: 500 },
      {
        qty: 100,
        cost: 600,
        price: 0,
        value: 0,
        pnl: -60000,
        pct: -100,
        integrityIssue: 'missing-price',
      },
    ])
    // The fabricated -60000 must NOT inflate the aggregate loss — only the real +500.
    expect(aggregate.totalPnl).toBe(500)
  })

  it('keeps dual missing price and cost visible as two independent integrity axes', () => {
    const holding = {
      qty: 10,
      cost: null,
      price: null,
      value: null,
      pnl: null,
      integrityIssue: 'missing-price',
    }
    const aggregate = computeHoldingsAggregate([holding])

    expect(aggregate.missingPriceCount).toBe(1)
    expect(aggregate.missingCostCount).toBe(1)

    render(<HoldingsAggregateOnlyPanel holdings={[holding]} />)
    expect(screen.getByTestId('aggregate-tally')).toHaveTextContent('1 檔也缺成本')
  })

  it('SWEEP-43: partial-missing 報酬率 excludes the missing cost from the denominator (no self-contradiction)', () => {
    const aggregate = computeHoldingsAggregate([
      { qty: 100, cost: 1000, price: 1500, value: 150000, pnl: 50000 }, // priced: cost 100k, +50k
      { qty: 1000, cost: 200, price: 0 }, // missing-price: cost 200k, no close
    ])
    // Return must be priced-P&L / priced-cost = 50000/100000 = +50%, NOT the old scope-mismatched
    // 50000/(100000+200000) = +16.7% that sat next to 市值 150k / 損益 +50k (which imply +50%).
    expect(aggregate.totalPnl).toBe(50000)
    expect(aggregate.pricedValue).toBe(150000)
    expect(aggregate.missingPriceCount).toBe(1)
    expect(aggregate.totalReturnPct).toBeCloseTo(50, 2)
    // fail-on-old tripwire: the pre-fix diluted value was ≈16.67%.
    expect(aggregate.totalReturnPct).not.toBeCloseTo(16.67, 1)
  })

  it('returns zero counts + null returnPct for empty holdings', () => {
    expect(computeHoldingsAggregate([])).toEqual({
      holdingCount: 0,
      totalValue: 0,
      totalCost: 0,
      totalPnl: 0,
      totalReturnPct: null,
      missingPriceCount: 0,
      missingCostCount: 0,
      dualMissingCount: 0,
      invalidQtyCount: 0,
      zeroCostCount: 0,
      pricedValue: 0,
      profitableCount: 0,
      losingCount: 0,
      flatCount: 0,
      uncomputedCount: 0,
    })
  })

  it('derives missing value from qty*price + missing pnl from value-cost', () => {
    const aggregate = computeHoldingsAggregate([
      { qty: 10, cost: 90, price: 100 }, // no value, no pnl
    ])
    expect(aggregate.totalValue).toBe(1000)
    expect(aggregate.totalCost).toBe(900)
    expect(aggregate.totalPnl).toBe(100)
    expect(aggregate.totalReturnPct).toBeCloseTo(11.11, 2)
  })

  it('SWEEP-45: today-mode with a today-P&L row but no today % → totalReturnPct null (no scope-mismatched fallback)', () => {
    // A today row that has a $ P&L but no per-row today % (changePct null). The old fallback computed
    // totalPnl/totalValue (numerator = only today-P&L rows, denominator = ALL priced rows) → diluted
    // fake today %. It must abstain (null) instead.
    const aggregate = computeHoldingsAggregate(
      [{ code: '2330', qty: 100, cost: 90, price: 100, value: 10000 }],
      {
        metricMode: 'today',
        dailyReport: { changes: [{ code: '2330', todayPnl: 200, changePct: null }] },
      }
    )
    expect(aggregate.totalReturnPct).toBeNull()
  })

  it('uses prior-close denominator for today-mode return instead of today-value weighting', () => {
    // 9901: 1000 shares 100 -> 110 (+10,000, +10%); 9902: 1020 shares 100 -> 90 (-10,200, -10%).
    // Net today P&L = -200 over prior close 202,000 => -0.09901% (-0.10%), NOT +0.90%.
    const tagged = [
      {
        code: '9901',
        qty: 1000,
        cost: 100,
        price: 110,
        value: 110000,
        dayQuote: { day: '2026-12-29', current: true, price: 110, change: 10 },
      },
      {
        code: '9902',
        qty: 1020,
        cost: 100,
        price: 90,
        value: 91800,
        dayQuote: { day: '2026-12-29', current: true, price: 90, change: -10 },
      },
    ]
    const fromQuotes = computeHoldingsAggregate(tagged, {
      metricMode: 'today',
      dailyReport: {
        changes: [
          { code: '9901', todayPnl: 10000, changePct: 10 },
          { code: '9902', todayPnl: -10200, changePct: -10 },
        ],
      },
    })
    expect(fromQuotes.totalPnl).toBe(-200)
    expect(fromQuotes.totalReturnPct).toBeCloseTo((-200 / 202000) * 100, 4)

    const fromReportOnly = computeHoldingsAggregate(
      [
        { code: '9901', qty: 1000, cost: 100, price: 110, value: 110000 },
        { code: '9902', qty: 1020, cost: 100, price: 90, value: 91800 },
      ],
      {
        metricMode: 'today',
        dailyReport: {
          changes: [
            { code: '9901', todayPnl: 10000, changePct: 10 },
            { code: '9902', todayPnl: -10200, changePct: -10 },
          ],
        },
      }
    )
    expect(fromReportOnly.totalPnl).toBe(-200)
    expect(fromReportOnly.totalReturnPct).toBeCloseTo((-200 / 202000) * 100, 4)
  })

  it('skips holdings with garbage numeric fields without throwing', () => {
    const aggregate = computeHoldingsAggregate([
      /** @type {any} */ ({ qty: 'foo', cost: 'bar' }),
      { qty: 5, cost: 100, price: 110, value: 550, pnl: 50 },
    ])
    expect(aggregate.holdingCount).toBe(2)
    expect(aggregate.totalValue).toBe(550)
  })

  // B-019 R2 (Codex R1 P2 #1): boolean inputs (`qty: true`,
  // `cost: true`) MUST reject to null/0, not coerce to 1. Pre-R2
  // `Number(true) === 1` reintroduced the Phase 3A R3 class of bug
  // where corrupted backups silently fabricated `$1` aggregate value.
  it('R2: boolean numeric inputs are flagged as invalid qty instead of fabricating $1k aggregate', () => {
    const aggregate = computeHoldingsAggregate([
      /** @type {any} */ ({ qty: true, cost: true, price: 1000 }),
    ])
    expect(aggregate.totalValue).toBe(0)
    expect(aggregate.totalCost).toBe(0)
    expect(aggregate.totalPnl).toBeNull()
    expect(aggregate.invalidQtyCount).toBe(1)
  })

  // PD-108 A2: when price/qty/cost are readable, recompute unrounded via canonical getters;
  // explicit stored value:0 / pnl is preserved for aggregate-only rows without price.
  it('R2 / PD-108: recomputes priced rows and preserves explicit value:0 for rows without price', () => {
    const pricedAggregate = computeHoldingsAggregate([
      { qty: 10, cost: 90, price: 100, value: 0, pnl: -900 },
    ])
    expect(pricedAggregate.totalValue).toBe(1000)
    expect(pricedAggregate.totalPnl).toBe(100)

    const valueOnlyAggregate = computeHoldingsAggregate([{ value: 0, pnl: -900 }])
    expect(valueOnlyAggregate.totalValue).toBe(0)
    expect(valueOnlyAggregate.totalPnl).toBe(-900)
  })
})

describe('components/HoldingsAggregateOnlyPanel · render contract', () => {
  afterEach(() => cleanup())

  it('renders the panel landmark + 4 metric cells', () => {
    render(
      <HoldingsAggregateOnlyPanel
        holdings={[
          { qty: 10, cost: 90, price: 100, value: 1000, pnl: 100 },
          { qty: 5, cost: 200, price: 180, value: 900, pnl: -100 },
        ]}
      />
    )
    const panel = screen.getByTestId('holdings-aggregate-only-panel')
    expect(panel.getAttribute('role')).toBe('region')
    expect(panel.getAttribute('aria-label')).toContain('組合')
    expect(screen.getByTestId('aggregate-holding-count').textContent).toBe('2')
    expect(screen.getByTestId('aggregate-total-value').textContent).toBe('$1,900')
    expect(screen.getByTestId('aggregate-total-pnl').textContent).toContain('$0')
    expect(screen.getByTestId('aggregate-return-pct').textContent).toContain('0.0%')
  })

  it('SWEEP-41: an all-unpriced portfolio renders — for 市值/損益/報酬 + honest tally, not $0/0.0%', () => {
    render(
      <HoldingsAggregateOnlyPanel
        holdings={[
          { code: '1111', qty: 1000, cost: 50, price: 0 },
          { code: '2222', qty: 500, cost: 30, price: 0 },
        ]}
      />
    )
    expect(screen.getByTestId('aggregate-holding-count').textContent).toBe('2')
    expect(screen.getByTestId('aggregate-total-value').textContent).toBe('—')
    expect(screen.getByTestId('aggregate-total-pnl').textContent).toBe('—')
    expect(screen.getByTestId('aggregate-return-pct').textContent).toBe('—')
    expect(screen.getByTestId('aggregate-tally').textContent).toContain('全部沒有當天報價')
  })

  it('SWEEP-45: a PARTIAL-missing portfolio does not count the missing holding as 持平', () => {
    render(
      <HoldingsAggregateOnlyPanel
        holdings={[
          { code: '2330', qty: 10, cost: 900, price: 950, value: 9500, pnl: 500 }, // 賺
          { code: '6488', qty: 100, cost: 600, price: 0, integrityIssue: 'missing-price' }, // 無收盤價
        ]}
      />
    )
    const tally = screen.getByTestId('aggregate-tally').textContent || ''
    // the missing holding must NOT inflate 持平 — it is disclosed as 沒算進來.
    expect(tally).toContain('1 檔賺')
    expect(tally).toContain('1 檔沒算進來')
    expect(tally).toContain('1 檔沒有當天報價')
    expect(tally).not.toContain('持平')
  })

  it('counts a dual-missing row once when deriving the flat-position remainder', () => {
    render(
      <HoldingsAggregateOnlyPanel
        holdings={[
          { qty: 1, cost: 10, price: 10, pnl: 0 },
          { qty: 1, cost: null, price: null },
          { qty: 1, cost: 10, price: 20, pnl: 10 },
        ]}
      />
    )

    const tally = screen.getByTestId('aggregate-tally').textContent || ''
    expect(tally).toContain('1 檔賺')
    expect(tally).toContain('1 檔持平')
    expect(tally).toContain('1 檔沒有當天報價')
    expect(tally).toContain('1 檔缺成本')
  })

  it('SCAN-R4 part 3: a fractionally-negative aggregate return shows 0.0%, not −0.0%', () => {
    // cost basis 200,000, value 199,990 → return ≈ -0.005% → rounds to 0.0%. Choosing the sign from the
    // raw value rendered a misleading "−0.0%"; rounding first keeps the unsigned "0.0%".
    render(
      <HoldingsAggregateOnlyPanel
        holdings={[{ qty: 1, cost: 200000, price: 199990, value: 199990, pnl: -10 }]}
      />
    )
    const pct = screen.getByTestId('aggregate-return-pct').textContent || ''
    expect(pct).toContain('0.0%')
    expect(pct).not.toMatch(/−0\.0|-0\.0/)
  })

  it('renders the soft compliance note with portfolioLabel injection', () => {
    render(<HoldingsAggregateOnlyPanel holdings={[]} portfolioLabel="示範乙" />)
    expect(screen.getByTestId('holdings-aggregate-only-panel').textContent).toContain(
      '示範乙 組合先保守看'
    )
  })

  it('renders without leaking any per-stock identity (codes/names from input never rendered)', () => {
    render(
      <HoldingsAggregateOnlyPanel
        holdings={[
          { code: '9990', name: '示範乙', qty: 1000, cost: 80, price: 90, value: 90000 },
          { code: '2330', name: '台積電', qty: 5, cost: 950, price: 920, value: 4600 },
        ]}
      />
    )
    const text = screen.getByTestId('holdings-aggregate-only-panel').textContent || ''
    expect(text).not.toContain('9990')
    expect(text).not.toContain('2330')
    expect(text).not.toContain('示範乙')
    expect(text).not.toContain('台積電')
  })

  it('C-fix-5 #4: counts unreadable qty and missing cost as 沒算進來 without leaking identities', () => {
    render(
      <HoldingsAggregateOnlyPanel
        holdings={[
          { code: '9901', name: '測試甲', qty: 10, cost: 90, price: 100, value: 1000, pnl: 100 },
          { code: '9902', name: '測試乙', qty: 10, cost: 110, price: 100, value: 1000, pnl: -100 },
          { code: '9904', name: '測試丁', qty: '—', cost: 90, price: 100 },
        ]}
      />
    )
    const panelText = screen.getByTestId('holdings-aggregate-only-panel').textContent || ''
    expect(screen.getByTestId('aggregate-tally').textContent).toBe(
      '3 檔部位 · 1 檔賺、1 檔虧、1 檔沒算進來'
    )
    expect(panelText).not.toContain('持平')
    expect(panelText).not.toContain('9904')
    expect(panelText).not.toContain('測試丁')
    cleanup()

    render(
      <HoldingsAggregateOnlyPanel
        holdings={[
          { code: '9901', name: '測試甲', qty: 10, cost: 90, price: 100, value: 1000, pnl: 100 },
          { code: '9902', name: '測試乙', qty: 10, cost: 110, price: 100, value: 1000, pnl: -100 },
          { code: '9905', name: '測試戊', qty: 10, cost: null, price: 100, value: 1000 },
        ]}
      />
    )
    expect(screen.getByTestId('aggregate-tally').textContent).toBe(
      '3 檔部位 · 1 檔賺、1 檔虧、1 檔沒算進來 · 1 檔缺成本'
    )
    cleanup()

    render(
      <HoldingsAggregateOnlyPanel
        holdings={[
          { code: '9901', name: '測試甲', qty: 10, cost: 90, price: 100, value: 1000, pnl: 100 },
          { code: '9902', name: '測試乙', qty: 10, cost: 110, price: 100, value: 1000, pnl: -100 },
          { code: '9903', name: '測試丙', qty: 10, cost: 100, price: 100, value: 1000, pnl: 0 },
        ]}
      />
    )
    expect(screen.getByTestId('aggregate-tally').textContent).toBe(
      '3 檔部位 · 1 檔賺、1 檔虧、1 檔持平'
    )
  })

  it('C-fix-7 #3: splits mixed missing-price and invalid-qty rows without leaking identities', () => {
    render(
      <HoldingsAggregateOnlyPanel
        holdings={[
          { code: '9901', name: '測試甲', qty: 10, cost: 90, price: 0 },
          { code: '9903', name: '測試丙', qty: '—', cost: 90, price: 100 },
        ]}
      />
    )
    const panelText = screen.getByTestId('holdings-aggregate-only-panel').textContent || ''
    expect(screen.getByTestId('aggregate-tally').textContent).toBe(
      '2 檔部位 · 1 檔沒有當天報價、1 檔股數讀不到，賺虧分布無法計算'
    )
    expect(screen.getByTestId('aggregate-total-value').textContent).toBe('—')
    expect(screen.getByTestId('aggregate-total-pnl').textContent).toBe('—')
    expect(screen.getByTestId('aggregate-return-pct').textContent).toBe('—')
    expect(panelText).not.toContain('9901')
    expect(panelText).not.toContain('測試甲')
    expect(panelText).not.toContain('9903')
    expect(panelText).not.toContain('測試丙')
    cleanup()

    render(
      <HoldingsAggregateOnlyPanel
        holdings={[
          { code: '9901', name: '測試甲', qty: 10, cost: 90, price: 0 },
          { code: '9905', name: '測試戊', qty: '—', cost: 90, price: 0 },
        ]}
      />
    )
    expect(screen.getByTestId('aggregate-tally').textContent).toBe(
      '2 檔部位 · 1 檔沒有當天報價、1 檔股數讀不到，賺虧分布無法計算'
    )
  })

  it('omits the profitable/losing tally when holdings array is empty', () => {
    render(<HoldingsAggregateOnlyPanel holdings={[]} />)
    expect(screen.queryByTestId('aggregate-tally')).toBeNull()
  })

  // B-019 R2 (Codex R1 P3 #2): React escapes text children by
  // default, so `portfolioLabel="<script>alert(1)</script>"` becomes
  // visible literal text, not an injected <script>. Lock that here
  // since this is a compliance-copy injection point.
  it('R2: portfolioLabel with HTML/script tags is escaped as literal text (no XSS sink)', () => {
    render(<HoldingsAggregateOnlyPanel holdings={[]} portfolioLabel="<script>alert(1)</script>" />)
    const panel = screen.getByTestId('holdings-aggregate-only-panel')
    expect(panel.textContent).toContain('<script>alert(1)</script>')
    // No actual <script> tag was injected — React would otherwise
    // never expose `script` as a child element node.
    expect(panel.querySelector('script')).toBeNull()
  })
})
