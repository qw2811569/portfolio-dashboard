// @vitest-environment jsdom

import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { HoldingsGlanceViews } from '../../../src/components/holdings/HoldingsGlanceViews.jsx'

const holdings = [
  { code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, type: '股票' },
  {
    code: '2454',
    name: '聯發科',
    qty: 4,
    cost: 1200,
    price: 1100,
    type: '股票',
    signal: 'cut',
  },
  { code: '700001', name: '短線權證', qty: 1000, cost: 2, price: 2.2, type: '權證' },
  { code: '00637L', name: '滬深正2', qty: 20, cost: 20, price: 20, type: 'ETF' },
]

const dailyReport = {
  changes: [
    { code: '2330', todayPnl: 1200, changePct: 1.25 },
    { code: '2454', todayPnl: -300, changePct: -0.8 },
    { code: '700001', todayPnl: 200, changePct: 3.4 },
    { code: '00637L', todayPnl: 0, changePct: 0 },
  ],
}

function codesFrom(nodes) {
  return nodes.map((node) => node.getAttribute('data-code'))
}

describe('components/holdings/HoldingsGlanceViews', () => {
  it('renders spectrum as a pct-ascending diverging comb with canonical tones', () => {
    const onOpenDetail = vi.fn()

    render(
      <HoldingsGlanceViews
        viewMode="spectrum"
        holdings={holdings}
        dailyReport={dailyReport}
        metricMode="today"
        portfolioTotalValue={16000}
        onOpenDetail={onOpenDetail}
      />
    )

    const bars = screen.getAllByTestId(/^holdings-glance-spectrum-bar-/)
    expect(screen.getByTestId('holdings-glance-spectrum')).toHaveTextContent('損益平衡')
    expect(codesFrom(bars)).toEqual(['2454', '00637L', '2330', '700001'])
    expect(screen.getByTestId('holdings-glance-spectrum-bar-2330')).toHaveAttribute(
      'data-tone',
      'champ'
    )
    expect(screen.getByTestId('holdings-glance-spectrum-bar-2454')).toHaveAttribute(
      'data-tone',
      'danger'
    )
    expect(screen.getByTestId('holdings-glance-spectrum-bar-700001')).toHaveAttribute(
      'data-tone',
      'pos'
    )
    expect(screen.getByTestId('holdings-glance-spectrum-bar-2454')).toHaveTextContent('停損')
    expect(screen.getByTestId('holdings-glance-spectrum-bar-2330')).toHaveTextContent('↑賺')
    expect(screen.getByTestId('holdings-glance-spectrum-bar-2454')).toHaveTextContent('↓賠')

    fireEvent.click(screen.getByTestId('holdings-glance-spectrum-bar-2330'))
    expect(onOpenDetail).toHaveBeenCalledWith('2330')
  })

  it('renders agate as two pnl-desc columns with danger chip, footer totals, and click-through', () => {
    const onOpenDetail = vi.fn()

    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={holdings}
        metricMode="cumulative"
        portfolioTotalValue={16000}
        dossierByCode={new Map([['2454', { code: '2454', industry: 'IC 設計' }]])}
        onOpenDetail={onOpenDetail}
      />
    )

    expect(screen.getByTestId('holdings-glance-agate')).toBeInTheDocument()
    expect(
      within(screen.getByTestId('holdings-glance-agate-left'))
        .getAllByTestId(/^holdings-glance-agate-row-/)
        .map((row) => row.getAttribute('data-code'))
    ).toEqual(['2330', '700001'])
    expect(
      within(screen.getByTestId('holdings-glance-agate-right'))
        .getAllByTestId(/^holdings-glance-agate-row-/)
        .map((row) => row.getAttribute('data-code'))
    ).toEqual(['00637L', '2454'])
    expect(screen.getByTestId('holdings-glance-agate-row-2454')).toHaveTextContent('停損')
    expect(screen.getByTestId('holdings-glance-agate-footer')).toHaveTextContent('合計市值')
    expect(screen.getByTestId('holdings-glance-agate-footer')).toHaveTextContent('合計損益')

    fireEvent.click(screen.getByTestId('holdings-glance-agate-row-2454'))
    expect(onOpenDetail).toHaveBeenCalledWith('2454')
  })

  it('SCAN-R4: an agate row whose cumulative pct rounds to 0.0 shows "+0.0%", not "-0.0%"', () => {
    // cost 1000, price 999.8 → cumulative pct = -0.02 → rounds to 0.0. formatSignedPlainPct used to pick
    // the sign from the raw value and render a misleading "-0.0"; it now rounds first.
    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={[
          { code: '9999', name: '貼平成本', qty: 1, cost: 1000, price: 999.8, type: '股票' },
        ]}
        metricMode="cumulative"
        portfolioTotalValue={999.8}
      />
    )
    const pct = screen
      .getByTestId('holdings-glance-agate-row-9999')
      .querySelector('.holdings-glance-agate-pct')
    expect(pct?.textContent).toBe('+0.0%')
    expect(pct?.textContent).not.toMatch(/-0\.0|−0\.0/)
  })

  it('SWEEP-38: spectrum compact pct rounds before choosing the sign', () => {
    render(
      <HoldingsGlanceViews
        viewMode="spectrum"
        holdings={[{ code: '9999', name: '貼平股', qty: 1, cost: 1000, price: 1000 }]}
        dailyReport={{ changes: [{ code: '9999', todayPnl: -0.3, changePct: -0.04 }] }}
        metricMode="today"
        portfolioTotalValue={1000}
      />
    )

    const row = screen.getByTestId('holdings-glance-spectrum-bar-9999')
    expect(row).toHaveTextContent('+0.0% ↓賠')
    expect(row.textContent || '').not.toMatch(/-0\.0%|−0\.0%/)
  })

  it('SWEEP-38: agate signed money rounds before choosing the sign', () => {
    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={[
          { code: '9999', name: '貼平股', qty: 1, cost: 1000, price: 1000 },
          { code: '8888', name: '真虧股', qty: 1, cost: 1000, price: 990 },
        ]}
        dailyReport={{
          changes: [
            { code: '9999', todayPnl: -0.001, changePct: 0 },
            { code: '8888', todayPnl: -12.3, changePct: -1.2 },
          ],
        }}
        metricMode="today"
        portfolioTotalValue={1990}
      />
    )

    const zeroPnl = screen
      .getByTestId('holdings-glance-agate-row-9999')
      .querySelector('.holdings-glance-agate-pnl')
    const realPnl = screen
      .getByTestId('holdings-glance-agate-row-8888')
      .querySelector('.holdings-glance-agate-pnl')
    expect(zeroPnl?.textContent).toBe('+0.00')
    expect(zeroPnl?.textContent || '').not.toMatch(/-0\.00|−0\.00/)
    expect(realPnl?.textContent).toBe('-12')
  })

  it('keeps today rows mounted instead of short-circuiting to banned empty copy', () => {
    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={holdings}
        dailyReport={{ changes: [] }}
        metricMode="today"
        resolvedTradingDay="2026/06/17"
        isFallback
        portfolioTotalValue={16000}
      />
    )

    expect(screen.queryByTestId('holdings-glance-empty-today')).not.toBeInTheDocument()
    expect(screen.getByTestId('holdings-glance-as-of')).toHaveTextContent(
      '截至 6/17 · 停在前一交易日'
    )
    expect(screen.getByTestId('holdings-glance-agate-row-2330')).toBeInTheDocument()
    expect(document.body.textContent || '').not.toMatch(/本日損益尚未生成/)
  })

  it('G3 (F3/F8): a genuinely stale snapshot reads 資料停在 N 個交易日前, not 前一交易日', () => {
    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={holdings}
        dailyReport={{ changes: [] }}
        metricMode="today"
        resolvedTradingDay="2026/06/15"
        isFallback
        fallbackLag={3}
        portfolioTotalValue={16000}
      />
    )

    // The wire from the daily-report freshness lag must survive to the as-of label, otherwise a
    // 3-trading-day-old snapshot would falsely read as just yesterday's close.
    expect(screen.getByTestId('holdings-glance-as-of')).toHaveTextContent(
      '截至 6/15 · 資料停在 3 個交易日前'
    )
    expect(screen.getByTestId('holdings-glance-as-of')).not.toHaveTextContent('停在前一交易日')
  })

  it('keeps rendering today rows when at least one row has daily data', () => {
    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={holdings}
        dailyReport={{
          changes: [{ code: '2330', todayPnl: 1500, changePct: 0.5 }],
        }}
        metricMode="today"
        portfolioTotalValue={16000}
      />
    )

    expect(screen.queryByTestId('holdings-glance-empty-today')).not.toBeInTheDocument()
    expect(screen.getByTestId('holdings-glance-agate-row-2330')).toBeInTheDocument()
  })

  it('renders an empty state without clickable stock controls', () => {
    render(<HoldingsGlanceViews holdings={[]} />)

    expect(screen.getByTestId('holdings-glance-empty')).toHaveTextContent('目前沒有符合的持股')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('C1: a missing-price holding shows — for 市值 in agate, not 0', () => {
    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={[
          {
            code: '6488',
            name: '環球晶',
            qty: 100,
            cost: 600,
            price: 0,
            value: 0,
            pnl: -60000,
            pct: -100,
            integrityIssue: 'missing-price',
            type: '股票',
          },
        ]}
        metricMode="cumulative"
        portfolioTotalValue={10000}
        dossierByCode={new Map()}
      />
    )

    const market = screen
      .getByTestId('holdings-glance-agate-row-6488')
      .querySelector('.holdings-glance-agate-market')
    // formatPlainNumber(null) === '0'; the guard must surface — instead.
    expect(market).toHaveTextContent('—')
    expect(market?.textContent || '').not.toContain('0')
  })

  it('uses priced-subset footer totals with explicit coverage for partial missing-price rows', () => {
    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={[
          { code: '2317', name: '鴻海', qty: 10, cost: 100, price: 120, type: '股票' },
          { code: '6488', name: '環球晶', qty: 100, cost: 600, price: null, type: '股票' },
        ]}
        metricMode="cumulative"
      />
    )

    const footer = screen.getByTestId('holdings-glance-agate-footer')
    expect(footer).toHaveTextContent('已定價 1/2 檔')
    expect(footer).toHaveTextContent('已知市值$1,200')
    expect(footer).toHaveTextContent('已知損益+$200')
    expect(footer.textContent || '').not.toContain('$0')
  })

  it('renders dash footer values when every agate row is unpriced', () => {
    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={[
          { code: '6488', name: '環球晶', qty: 100, cost: 600, price: null, type: '股票' },
          { code: '3661', name: '世芯-KY', qty: 10, cost: 3000, price: 0, type: '股票' },
        ]}
        metricMode="cumulative"
      />
    )

    const footer = screen.getByTestId('holdings-glance-agate-footer')
    expect(footer).toHaveTextContent('已定價 0/2 檔')
    expect(footer).toHaveTextContent('已知市值—')
    expect(footer).toHaveTextContent('已知損益—')
    expect(footer.textContent || '').not.toMatch(/市值\$0|損益\+0/)
  })

  it('B-3 expanded: agate footer sums only day-quoted holdings, labels 只算有報價的, and keeps stale row price + date', () => {
    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={[
          {
            code: '2330',
            name: '測試甲',
            qty: 100,
            cost: 80,
            price: 100,
            asOf: '2026-12-23',
            type: '股票',
            dayQuote: { day: '2026-12-23', current: true, price: 100, change: 5 },
          },
          {
            code: '2317',
            name: '測試乙',
            qty: 100,
            cost: 80,
            price: 150,
            asOf: '2026-12-18',
            type: '股票',
            dayQuote: { day: '2026-12-23', current: false, price: null, change: null },
          },
        ]}
        metricMode="cumulative"
      />
    )

    const footer = screen.getByTestId('holdings-glance-agate-footer')
    expect(footer).toHaveTextContent('已定價 1/2 檔 · 只算有報價的')
    expect(footer).toHaveTextContent('已知市值$10,000')
    expect(footer).toHaveTextContent('已知損益+$2,000')
    expect(footer.textContent || '').not.toContain('25,000')
    expect(footer.textContent || '').not.toContain('9,000')

    const staleRow = screen.getByTestId('holdings-glance-agate-row-2317')
    expect(staleRow).toHaveTextContent('15,000')
    expect(staleRow).toHaveTextContent('12/18')
  })

  it('B-3 expanded: agate today mode footer sums only day-quoted rows and notes 只算有報價的', () => {
    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={[
          {
            code: '2330',
            name: '測試甲',
            qty: 100,
            cost: 80,
            price: 100,
            asOf: '2026-12-23',
            type: '股票',
            dayQuote: { day: '2026-12-23', current: true, price: 100, change: 5 },
          },
          {
            code: '2317',
            name: '測試乙',
            qty: 100,
            cost: 80,
            price: 150,
            asOf: '2026-12-18',
            type: '股票',
            dayQuote: { day: '2026-12-23', current: false, price: null, change: null },
          },
        ]}
        dailyReport={{
          changes: [
            { code: '2330', todayPnl: 500, changePct: 5.26 },
            { code: '2317', todayPnl: 900, changePct: 6.38 },
          ],
        }}
        metricMode="today"
      />
    )

    const footer = screen.getByTestId('holdings-glance-agate-footer')
    expect(footer).toHaveTextContent('已定價 1/2 檔 · 只算有報價的')
    expect(footer).toHaveTextContent('已知市值$10,000')
    expect(footer).toHaveTextContent('已知損益+$500')
    expect(footer.textContent || '').not.toContain('1,400')
  })

  it('keeps 損益可計 x/y 檔 in cumulative mode when a quoted row is missing cost', () => {
    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={[
          {
            code: '2330',
            name: '測試甲',
            qty: 100,
            cost: 80,
            price: 100,
            asOf: '2026-12-23',
            type: '股票',
            dayQuote: { day: '2026-12-23', current: true, price: 100, change: 5 },
          },
          {
            code: '2317',
            name: '測試乙',
            qty: 100,
            cost: null,
            price: 150,
            asOf: '2026-12-23',
            type: '股票',
            dayQuote: { day: '2026-12-23', current: true, price: 150, change: 2 },
          },
        ]}
        metricMode="cumulative"
      />
    )

    const footer = screen.getByTestId('holdings-glance-agate-footer')
    expect(footer).toHaveTextContent('損益可計 1/2 檔')
  })
})
