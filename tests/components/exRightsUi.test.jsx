// @vitest-environment jsdom
// @ts-check
import { render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HoldingsPanel } from '../../src/components/holdings/HoldingsPanel.jsx'
import { HoldingsTable } from '../../src/components/holdings/HoldingsTable.jsx'
import HoldingDetailPane from '../../src/components/holdings/HoldingDetailPane.jsx'
import { DashboardPanel } from '../../src/components/overview/DashboardPanel.jsx'
import { useExRights } from '../../src/hooks/useExRights.js'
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
  const originalFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('B1/M1: useExRights sends 0 fetches for custom, demoinsider, and aggregate-only, and 1 for me', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        status: 'ready',
        portfolioId: 'me',
        startDate: '2026-07-01',
        results: [],
        sources: { twse: null, tpex: null },
      }),
    }))
    globalThis.fetch = fetchMock

    // Custom portfolio (p-*)
    const customHook = renderHook(() => useExRights('p-custom', ['2330'], { viewMode: 'retail' }))
    expect(fetchMock).toHaveBeenCalledTimes(0)
    expect(customHook.result.current.status).toBe('ready')
    expect(customHook.result.current.data?.startDate).toBeNull()
    customHook.unmount()

    // Demoinsider (示範乙)
    const demoHook = renderHook(() =>
      useExRights('p-demo', ['2330'], { viewMode: 'insider-compressed' })
    )
    expect(fetchMock).toHaveBeenCalledTimes(0)
    demoHook.unmount()

    // Aggregate-only (9990 and even me in insider-compressed)
    const aggHook = renderHook(() =>
      useExRights('9990', ['2330'], { viewMode: 'insider-compressed' })
    )
    expect(fetchMock).toHaveBeenCalledTimes(0)
    aggHook.unmount()

    const meAggHook = renderHook(() =>
      useExRights('me', ['2330'], { viewMode: 'insider-compressed' })
    )
    expect(fetchMock).toHaveBeenCalledTimes(0)
    meAggHook.unmount()

    // Owner portfolio me
    const meHook = renderHook(
      ({ refreshKey }) => useExRights('me', ['2330', '2317'], { viewMode: 'owner', refreshKey }),
      { initialProps: { refreshKey: '2027-01-04' } }
    )
    await waitFor(() => expect(meHook.result.current.status).toBe('ready'))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      '/api/ex-rights?portfolioId=me&codes=2317%2C2330'
    )

    // m3: display date change triggers a refetch
    meHook.rerender({ refreshKey: '2027-01-05' })
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    meHook.unmount()
  })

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
      '累積損益沒有算進股息和配股。'
    )
    for (const forbidden of [
      '2330',
      '2317',
      '台積電',
      '鴻海',
      '3.5',
      '50 股',
      '股息。',
      '配過股',
      '檔除權息',
      '有持股除權息',
    ]) {
      expect(holdingsContainer.innerHTML).not.toContain(forbidden)
    }
    unmountHoldings()

    // Aggregate-only today mode prints NO ex-rights note
    const { unmount: unmountTodayAgg } = render(
      <HoldingsPanel
        activePortfolioId="9990"
        holdings={sampleHoldings}
        viewMode="insider-compressed"
        metricMode="today"
        resolvedTradingDay="2027-01-04"
        exRightsView={exRightsView}
      />
    )
    expect(screen.queryByTestId('holdings-ex-rights-note')).toBeNull()
    unmountTodayAgg()

    const { container: dashContainer, unmount: unmountDashCum } = render(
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
        exRightsState={null}
      />
    )
    expect(screen.getByTestId('dashboard-ex-rights-note')).toHaveTextContent(
      '累積損益沒有算進股息和配股。'
    )
    for (const forbidden of [
      '2330',
      '2317',
      '台積電',
      '鴻海',
      '3.5',
      '50 股',
      '股息。',
      '配過股',
      '檔除權息',
      '有持股除權息',
    ]) {
      expect(dashContainer.innerHTML).not.toContain(forbidden)
    }
    unmountDashCum()

    // Aggregate-only Dashboard today mode prints NO ex-rights note
    render(
      <DashboardPanel
        portfolioId="9990"
        portfolioReadings={buildDashboardReadings(sampleHoldings, '9990')}
        holdings={sampleHoldings}
        viewMode="insider-compressed"
        totalVal={1030000}
        totalCost={1150000}
        todayTotalPnl={15000}
        todayPnlHasPriceData={true}
        resolvedTradingDay="2027-01-04"
        exRightsState={null}
      />
    )
    expect(screen.queryByTestId('dashboard-ex-rights-note')).toBeNull()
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

  it('shows unavailable copy, renders no badges, and leaves metrics unchanged on HTTP 503', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 503,
      json: async () => ({
        error: 'Ex-rights storage unavailable',
        code: 'ex_rights_unavailable',
      }),
    }))
    globalThis.fetch = fetchMock

    const { result, unmount: unmountHook } = renderHook(() =>
      useExRights('me', ['2330', '2317'], { viewMode: 'owner', refreshKey: '2027-01-04' })
    )
    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const { unmount: unmountBaseline } = render(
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
    unmountBaseline()

    const exRightsView = buildExRightsViewModel({
      holdings: sampleHoldings,
      tradeLog: [],
      exRightsState: result.current,
      displayDate: '2027-01-04',
    })
    const { unmount: unmountHoldings } = render(
      <HoldingsPanel
        activePortfolioId="me"
        holdings={sampleHoldings}
        metricMode="cumulative"
        resolvedTradingDay="2027-01-04"
        exRightsView={exRightsView}
      >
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
      </HoldingsPanel>
    )
    expect(screen.getByTestId('holdings-ex-rights-note')).toHaveTextContent(
      '除權息資料還沒收到，累積損益可能少算股息。'
    )
    expect(screen.queryByTestId('holding-ex-rights-badge-2330')).toBeNull()
    expect(screen.queryByTestId('holding-ex-rights-badge-2317')).toBeNull()
    expect(screen.getByTestId('holding-pnl-hero-2330').textContent).toBe(beforePnl)
    expect(
      within(screen.getByTestId('holding-row-2330')).getByTestId('holdings-signal-pill').textContent
    ).toBe(beforePill)
    expect(beforeRow).toContain('成本 1,000')
    expect(screen.getByTestId('holding-row-2330').textContent).toContain('1,000 股 · 成本 1,000')
    unmountHoldings()

    const { unmount: unmountDash } = render(
      <DashboardPanel
        portfolioId="me"
        portfolioReadings={buildDashboardReadings(sampleHoldings, 'me')}
        holdings={sampleHoldings}
        totalVal={1030000}
        totalCost={1150000}
        todayTotalPnl={0}
        todayPnlHasPriceData={false}
        resolvedTradingDay="2027-01-04"
        exRightsState={result.current}
      />
    )
    expect(screen.getByTestId('dashboard-ex-rights-note')).toHaveTextContent(
      '除權息資料還沒收到，累積損益可能少算股息。'
    )
    unmountDash()
    unmountHook()
  })
})
