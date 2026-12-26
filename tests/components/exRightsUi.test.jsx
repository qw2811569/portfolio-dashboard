// @vitest-environment jsdom
// @ts-check
import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { HoldingsPanel } from '../../src/components/holdings/HoldingsPanel.jsx'
import { HoldingsTable } from '../../src/components/holdings/HoldingsTable.jsx'
import HoldingDetailPane from '../../src/components/holdings/HoldingDetailPane.jsx'
import { DashboardPanel } from '../../src/components/overview/DashboardPanel.jsx'
import { createPortfolioReadingsOwner } from '../../src/hooks/usePortfolioReadingsRuntime.js'
import { buildExRightsViewModel } from '../../src/lib/exRightsNote.js'
import { summarizeHoldingsGlance } from '../../src/lib/holdingsGlanceMetrics.js'

const sampleHoldings = [
  {
    code: '2330',
    name: '台積電',
    type: '股票',
    industry: '半導體',
    qty: 1000,
    cost: 1000,
    price: 850,
    value: 850000,
    pnl: -150000,
    pct: -15,
    dayQuote: {
      day: '2027-01-04',
      current: true,
      price: 850,
      yesterday: 840,
      change: 10,
      changePct: 1.19,
    },
  },
  {
    code: '2317',
    name: '鴻海',
    type: '股票',
    industry: '電子',
    qty: 1000,
    cost: 150,
    price: 180,
    value: 180000,
    pnl: 30000,
    pct: 20,
    dayQuote: {
      day: '2027-01-04',
      current: true,
      price: 180,
      yesterday: 175,
      change: 5,
      changePct: 2.86,
    },
  },
]

const readyExRights = (
  results,
  { startDate = '2026-07-01', from = '2026-07-02', through = '2027-01-04' } = {}
) => ({
  status: 'ready',
  data: {
    status: 'ready',
    startDate,
    results,
    sources: {
      twse: { from, through, fetchedAt: '2027-01-04T08:10:00Z', ok: true, why: null },
      tpex: { from, through, fetchedAt: '2027-01-04T08:10:00Z', ok: true, why: null },
    },
  },
})

function buildDashboardReadings(holdings, portfolioId = 'me') {
  const owner = createPortfolioReadingsOwner()
  const token = owner.begin(portfolioId, ['holdings'], { foreground: true })
  owner.acceptEvent(token, 'holdings', holdings)
  return { activePortfolioId: portfolioId, fields: owner.getPortfolio(portfolioId).fields }
}

describe('ex-rights UI integration', () => {
  it('renders retail row badge, detail pane notes below 成本, and Holdings/Dashboard total notes', () => {
    const exRightsState = readyExRights([
      {
        market: 'twse',
        code: '2330',
        date: '2026-08-12',
        kind: 'cash',
        cashPerShare: 3.5,
        stockPerThousand: null,
      },
      {
        market: 'twse',
        code: '2317',
        date: '2026-08-20',
        kind: 'stock',
        cashPerShare: null,
        stockPerThousand: 50,
      },
    ])
    const exRightsView = buildExRightsViewModel({
      holdings: sampleHoldings,
      tradeLog: [],
      exRightsState,
      displayDate: '2027-01-04',
    })

    // Holdings list badge
    const { unmount: unmountTable } = render(
      <HoldingsTable
        holdings={sampleHoldings}
        totalHoldingsCount={sampleHoldings.length}
        dossierByCode={new Map()}
        expandedStock={null}
        setExpandedStock={() => {}}
        onOpenDetail={() => {}}
        registerDetailTriggerRef={() => () => {}}
        exRightsView={exRightsView}
      />
    )
    expect(screen.getByTestId('holding-ex-rights-badge-2330')).toHaveTextContent('除息 3.5 元')
    expect(screen.getByTestId('holding-ex-rights-badge-2317')).toHaveTextContent('配股')
    unmountTable()

    // Holding detail pane notes immediately after position grid (below 成本)
    const { unmount: unmountDrawer } = render(
      <HoldingDetailPane
        open={true}
        detail={{
          code: '2330',
          displayName: '台積電',
          name: '台積電',
          position: sampleHoldings[0],
        }}
        portfolioTotalValue={1030000}
        onClose={() => {}}
        exRightsLines={exRightsView.detailLinesByCode.get('2330')}
      />
    )
    expect(screen.getByTestId('holding-drawer-ex-rights-notes')).toHaveTextContent(
      '8/12 除息 3.5 元，成本沒有扣這筆。'
    )
    unmountDrawer()

    // Holdings panel cumulative total note
    const glanceSummary = summarizeHoldingsGlance(sampleHoldings, null, 'cumulative')
    const { unmount: unmountPanel } = render(
      <HoldingsPanel
        activePortfolioId="me"
        holdings={sampleHoldings}
        metricMode="cumulative"
        glanceSummary={glanceSummary}
        resolvedTradingDay="2027-01-04"
        exRightsView={exRightsView}
      />
    )
    expect(screen.getByTestId('holdings-ex-rights-note')).toHaveTextContent(
      '累積損益沒有算進 1 檔的股息；1 檔配過股，股數要自己加。'
    )
    unmountPanel()

    // Dashboard panel today note (when dayQuote is current for 2027-01-04)
    const todayExRightsState = readyExRights([
      {
        market: 'twse',
        code: '2330',
        date: '2027-01-04',
        kind: 'cash',
        cashPerShare: 3.5,
        stockPerThousand: null,
      },
    ])
    const { unmount: unmountDashToday } = render(
      <DashboardPanel
        portfolioId="me"
        portfolioReadings={buildDashboardReadings(sampleHoldings, 'me')}
        holdings={sampleHoldings}
        totalVal={1030000}
        totalCost={1150000}
        todayTotalPnl={15000}
        todayPnlHasPriceData={true}
        resolvedTradingDay="2027-01-04"
        exRightsState={todayExRightsState}
      />
    )
    expect(screen.getByTestId('dashboard-ex-rights-note')).toHaveTextContent(
      '1/4 有 1 檔除權息，這天的漲跌可能含除權息。'
    )
    unmountDashToday()

    // Dashboard panel cumulative note (when no current-day quote -> shows cumulative P&L)
    const cumulativeOnlyHoldings = sampleHoldings.map(({ dayQuote: _dq, ...rest }) => rest)
    render(
      <DashboardPanel
        portfolioId="me"
        portfolioReadings={buildDashboardReadings(cumulativeOnlyHoldings, 'me')}
        holdings={cumulativeOnlyHoldings}
        totalVal={1030000}
        totalCost={1150000}
        todayTotalPnl={0}
        todayPnlHasPriceData={false}
        resolvedTradingDay="2027-01-04"
        exRightsState={exRightsState}
      />
    )
    expect(screen.getByTestId('dashboard-ex-rights-note')).toHaveTextContent(
      '累積損益沒有算進 1 檔的股息；1 檔配過股，股數要自己加。'
    )
  })

  it('Test 9: insider-compressed Holdings and Dashboard leak no code, name, count, or per-share amount', () => {
    const exRightsState = readyExRights([
      {
        market: 'twse',
        code: '2330',
        date: '2026-08-12',
        kind: 'cash',
        cashPerShare: 3.5,
        stockPerThousand: null,
      },
      {
        market: 'twse',
        code: '2317',
        date: '2026-08-20',
        kind: 'stock',
        cashPerShare: null,
        stockPerThousand: 50,
      },
    ])
    const exRightsView = buildExRightsViewModel({
      holdings: sampleHoldings,
      tradeLog: [],
      exRightsState,
      displayDate: '2027-01-04',
      isAggregateOnly: true,
    })

    const { container: holdingsContainer, unmount: unmountHoldings } = render(
      <HoldingsPanel
        activePortfolioId="9990"
        holdings={sampleHoldings}
        viewMode="insider-compressed"
        metricMode="cumulative"
        resolvedTradingDay="2027-01-04"
        exRightsView={exRightsView}
      >
        <HoldingsTable
          holdings={sampleHoldings}
          viewMode="insider-compressed"
          totalHoldingsCount={sampleHoldings.length}
          exRightsView={exRightsView}
        />
      </HoldingsPanel>
    )
    expect(screen.getByTestId('holdings-ex-rights-note')).toHaveTextContent(
      '有持股除權息，累積損益可能少算。'
    )
    for (const forbidden of [
      '2330',
      '2317',
      '台積電',
      '鴻海',
      '3.5',
      '50 股',
      '股息',
      '配過股',
      '檔除權息',
    ]) {
      expect(holdingsContainer.innerHTML).not.toContain(forbidden)
    }
    unmountHoldings()

    const { container: dashContainer } = render(
      <DashboardPanel
        portfolioId="9990"
        portfolioReadings={buildDashboardReadings(sampleHoldings, '9990')}
        holdings={sampleHoldings}
        viewMode="insider-compressed"
        totalVal={1030000}
        totalCost={1150000}
        todayTotalPnl={0}
        todayPnlHasPriceData={false}
        resolvedTradingDay="2027-01-04"
        exRightsState={exRightsState}
      />
    )
    expect(screen.getByTestId('dashboard-ex-rights-note')).toHaveTextContent(
      '有持股除權息，累積損益可能少算。'
    )
    for (const forbidden of [
      '2330',
      '2317',
      '台積電',
      '鴻海',
      '3.5',
      '50 股',
      '股息',
      '配過股',
      '檔除權息',
    ]) {
      expect(dashContainer.innerHTML).not.toContain(forbidden)
    }
  })

  it('Test 10: shows missing, API 500, and stale through copy on Holdings and Dashboard', () => {
    const cases = [
      [
        { status: 'missing', data: { status: 'missing' } },
        '除權息資料還沒收到，累積損益可能少算股息。',
      ],
      [
        { status: 'error', data: null, error: new Error('HTTP 500') },
        '除權息資料還沒收到，累積損益可能少算股息。',
      ],
      [readyExRights([], { through: '2026-12-28' }), '除權息資料只到 12/28，之後有沒有不知道。'],
    ]
    for (const [state, expected] of cases) {
      const vm = buildExRightsViewModel({
        holdings: sampleHoldings,
        tradeLog: [],
        exRightsState: state,
        displayDate: '2026-12-30',
      })
      const { unmount } = render(
        <HoldingsPanel
          activePortfolioId="me"
          holdings={sampleHoldings}
          metricMode="cumulative"
          resolvedTradingDay="2026-12-30"
          exRightsView={vm}
        />
      )
      expect(screen.getByTestId('holdings-ex-rights-note')).toHaveTextContent(expected)
      unmount()

      const { unmount: unmountDash } = render(
        <DashboardPanel
          portfolioId="me"
          portfolioReadings={buildDashboardReadings(sampleHoldings, 'me')}
          holdings={sampleHoldings}
          totalVal={1030000}
          totalCost={1150000}
          todayTotalPnl={0}
          todayPnlHasPriceData={false}
          resolvedTradingDay="2026-12-30"
          exRightsState={state}
        />
      )
      expect(screen.getByTestId('dashboard-ex-rights-note')).toHaveTextContent(expected)
      unmountDash()
    }
  })

  it('Test 11: leaves cost, qty, PnL, return %, and stop-loss pill unchanged with vs without ex-rights', () => {
    const exRightsView = buildExRightsViewModel({
      holdings: sampleHoldings,
      tradeLog: [],
      displayDate: '2027-01-04',
      exRightsState: readyExRights([
        {
          market: 'twse',
          code: '2330',
          date: '2026-08-12',
          kind: 'cash',
          cashPerShare: 5,
          stockPerThousand: null,
        },
        {
          market: 'twse',
          code: '2317',
          date: '2026-08-20',
          kind: 'stock',
          cashPerShare: null,
          stockPerThousand: 100,
        },
      ]),
    })

    const { unmount: u1 } = render(
      <HoldingsTable
        holdings={sampleHoldings}
        totalHoldingsCount={sampleHoldings.length}
        dossierByCode={new Map()}
        expandedStock={null}
        setExpandedStock={() => {}}
        onOpenDetail={() => {}}
        registerDetailTriggerRef={() => () => {}}
      />
    )
    const beforePnl = screen.getByTestId('holding-pnl-hero-2330').textContent
    const beforeRow = screen.getByTestId('holding-row-2330').textContent
    const beforePill = within(screen.getByTestId('holding-row-2330')).getByTestId(
      'holdings-signal-pill'
    ).textContent
    u1()

    render(
      <HoldingsTable
        holdings={sampleHoldings}
        totalHoldingsCount={sampleHoldings.length}
        dossierByCode={new Map()}
        expandedStock={null}
        setExpandedStock={() => {}}
        onOpenDetail={() => {}}
        registerDetailTriggerRef={() => () => {}}
        exRightsView={exRightsView}
      />
    )
    expect(screen.getByTestId('holding-pnl-hero-2330').textContent).toBe(beforePnl)
    expect(
      within(screen.getByTestId('holding-row-2330')).getByTestId('holdings-signal-pill').textContent
    ).toBe(beforePill)
    expect(beforeRow).toContain('成本 1,000')
    expect(screen.getByTestId('holding-row-2330').textContent).toContain('1,000 股 · 成本 1,000')
  })
})
