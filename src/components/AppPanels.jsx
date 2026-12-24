import { Suspense, lazy, useEffect, useRef } from 'react'
import { ErrorBoundary } from './ErrorBoundary.jsx'
import PanelMount from './common/PanelMount.jsx'
import {
  usePortfolioPanelsActions,
  usePortfolioPanelsData,
} from '../contexts/PortfolioPanelsContext.jsx'
import { useIsMobile } from '../hooks/useIsMobile.js'
import { CHIPS_NAV_LABEL } from '../lib/navigationTabs.js'
import { createLazyPanelLoader } from '../lib/lazyPanelLoader.js'

function createPanelComponent({ loader, exportName, panelKey }) {
  return lazy(
    createLazyPanelLoader({
      loader,
      exportName,
      panelKey,
    })
  )
}

function PanelSuspenseFallback({ title }) {
  return (
    <section
      aria-label={`${title} loading`}
      style={{
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        borderRadius: 12,
        border: '1px solid rgba(217, 211, 209, 0.9)',
        background: 'rgba(250, 250, 250, 0.95)',
        padding: '20px 18px',
        display: 'grid',
        gap: 12,
      }}
    >
      <div style={{ display: 'grid', gap: 6 }}>
        <div
          style={{
            width: 96,
            height: 10,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 8,
            background: 'rgba(131, 133, 133, 0.18)',
          }}
        />
        <div
          style={{
            width: 'min(320px, 78%)',
            height: 28,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 12,
            background: 'rgba(47, 50, 50, 0.1)',
          }}
        />
      </div>
      <div style={{ display: 'grid', gap: 10 }}>
        <div
          style={{
            width: '100%',
            height: 72,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 12,
            background: 'rgba(47, 50, 50, 0.06)',
          }}
        />
        <div
          style={{
            width: '100%',
            height: 72,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 12,
            background: 'rgba(47, 50, 50, 0.05)',
          }}
        />
      </div>
    </section>
  )
}

const DashboardPanelComponent = createPanelComponent({
  loader: () => import('./overview/index.js'),
  exportName: 'DashboardPanel',
  panelKey: 'dashboard',
})

const OverviewPanelComponent = createPanelComponent({
  loader: () => import('./overview/index.js'),
  exportName: 'OverviewPanel',
  panelKey: 'overview',
})

const HoldingsPanelComponent = createPanelComponent({
  loader: () => import('./holdings/HoldingsPanelChunk.jsx'),
  exportName: 'default',
  panelKey: 'holdings',
})

const WatchlistPanelComponent = createPanelComponent({
  loader: () => import('./watchlist/index.js'),
  exportName: 'WatchlistPanel',
  panelKey: 'watchlist',
})

const EventsPanelComponent = createPanelComponent({
  loader: () => import('./events/index.js'),
  exportName: 'EventsPanel',
  panelKey: 'events',
})

const DailyReportPanelComponent = createPanelComponent({
  loader: () => import('./reports/index.js'),
  exportName: 'DailyReportPanel',
  panelKey: 'daily',
})

// 2026-06-10 Claude Design chat5: /research route retired, replaced by
// /chips (籌碼 / money-flow). Keep the panelKey 'research' so the tab key
// continues working everywhere it's read (navigationTabs, header, hooks);
// only the rendered Component swaps. PR2 will rename the key tree-wide.
const ChipsPanelComponent = createPanelComponent({
  loader: () => import('./chips/index.js'),
  exportName: 'ChipsPanel',
  panelKey: 'research',
})

const TradePanelComponent = createPanelComponent({
  loader: () => import('./trade/index.js'),
  exportName: 'TradePanel',
  panelKey: 'trade',
})

const LogPanelComponent = createPanelComponent({
  loader: () => import('./log/index.js'),
  exportName: 'LogPanel',
  panelKey: 'log',
})

const NewsAnalysisPanelComponent = createPanelComponent({
  loader: () => import('./news/index.js'),
  exportName: 'NewsAnalysisPanel',
  panelKey: 'news',
})

export default function AppPanels({
  viewMode,
  overviewViewMode,
  tab,
  tabDirection = 'l',
  errorBoundaryCopy,
}) {
  const data = usePortfolioPanelsData()
  const actions = usePortfolioPanelsActions()
  const activePanelKey = viewMode === overviewViewMode ? 'overview' : tab
  const isMobile = useIsMobile()

  // Holdings perf Item 1 (Codex R1 + Qwen R3/R5 reconciled): prefetch the
  // lazy HoldingsPanelChunk while the user is on dashboard/overview so the
  // cold tab click does not have to wait ~1s for the 155KB chunk download.
  // Uses requestIdleCallback so we never compete with critical render. Skips
  // entirely on metered connections (saveData / effectiveType in
  // {'slow-2g', '2g'} — 3g and faster are allowed) and when the user is
  // already on holdings (in which case the chunk is loading naturally).
  // Marks the ref as soon as scheduling is attempted (Qwen R5 fix) so panel
  // switch churn does not re-schedule on every cleanup.
  const holdingsChunkPrefetchedRef = useRef(false)
  useEffect(() => {
    if (holdingsChunkPrefetchedRef.current) return undefined
    if (typeof window === 'undefined') return undefined
    if (activePanelKey === 'holdings') {
      holdingsChunkPrefetchedRef.current = true
      return undefined
    }

    const conn = typeof navigator !== 'undefined' ? navigator.connection : null
    if (conn?.saveData || conn?.effectiveType === 'slow-2g' || conn?.effectiveType === '2g') {
      return undefined
    }

    // Mark scheduled now (not inside triggerPrefetch) so a fast panel switch
    // that cancels the idle callback does not re-schedule on the next render.
    holdingsChunkPrefetchedRef.current = true

    let cancelled = false
    const triggerPrefetch = () => {
      if (cancelled) return
      import('./holdings/HoldingsPanelChunk.jsx').catch(() => {
        // best-effort prefetch; real tab click fallback still works
      })
    }

    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(triggerPrefetch, { timeout: 5000 })
      return () => {
        cancelled = true
        if (typeof window.cancelIdleCallback === 'function') {
          window.cancelIdleCallback(id)
        }
      }
    }
    const timerId = setTimeout(triggerPrefetch, 2000)
    return () => {
      cancelled = true
      clearTimeout(timerId)
    }
  }, [activePanelKey])

  const panelMotionClass = isMobile ? `pane-slide-${tabDirection === 'r' ? 'r' : 'l'}` : ''

  const dashboardProps = { ...data.dashboard, ...actions.dashboard }
  const overviewProps = { ...data.overview, ...actions.overview }
  const holdingsProps = { ...data.holdings, ...actions.holdings }
  const holdingsTableProps = { ...data.holdingsTable, ...actions.holdingsTable }
  const watchlistProps = { ...data.watchlist, ...actions.watchlist }
  const eventsProps = { ...data.events, ...actions.events }
  const dailyProps = { ...data.daily, ...actions.daily }
  // 2026-06-10: chips page only needs `holdings`. Sources tried in order:
  //   1. data.research.holdings — preserved by PR2 wiring
  //   2. data.holdings.holdings — current production shape
  //   3. data.dashboard.holdings — final safety net
  const chipsHoldings =
    data?.research?.holdings || data?.holdings?.holdings || data?.dashboard?.holdings || []
  // Thread the resolved trading day into the live chips §1 kicker. Without this the kicker
  // gets resolvedTradingDay=null and shows no date on weekends (Workflow audit PR #483 F3).
  const researchProps = {
    portfolioId: data?.research?.portfolioId ?? '',
    holdings: chipsHoldings,
    resolvedTradingDay: data?.research?.resolvedTradingDay ?? null,
    // Pass the route fallback flag too so the §1 kicker can render the 停在前一交易日
    // marker on a cold-start walk-back (deep-scan R4), matching news/overview.
    asOfIsFallback: data?.research?.asOfIsFallback ?? false,
    viewMode: data?.research?.viewMode ?? 'retail',
  }
  const tradeProps = { ...data.trade, ...actions.trade }
  const logProps = { ...data.log, ...actions.log }
  const newsProps = { ...data.news, ...actions.news }

  const panelRegistry = {
    dashboard: {
      scope: 'dashboard-panel',
      title: errorBoundaryCopy.dashboard?.title || '看板',
      Component: DashboardPanelComponent,
      props: dashboardProps,
    },
    overview: {
      scope: 'overview-panel',
      title: errorBoundaryCopy.overview.title,
      Component: OverviewPanelComponent,
      props: overviewProps,
    },
    holdings: {
      scope: 'holdings-panel',
      title: errorBoundaryCopy.holdings.title,
      Component: HoldingsPanelComponent,
      props: { panelProps: holdingsProps, tableProps: holdingsTableProps },
    },
    watchlist: {
      scope: 'watchlist-panel',
      title: errorBoundaryCopy.watchlist.title,
      Component: WatchlistPanelComponent,
      props: watchlistProps,
    },
    events: {
      scope: 'events-panel',
      title: errorBoundaryCopy.events.title,
      Component: EventsPanelComponent,
      props: eventsProps,
    },
    daily: {
      scope: 'daily-report-panel',
      title: errorBoundaryCopy.daily.title,
      Component: DailyReportPanelComponent,
      props: dailyProps,
    },
    research: {
      scope: 'chips-panel',
      title: CHIPS_NAV_LABEL,
      Component: ChipsPanelComponent,
      props: researchProps,
    },
    trade: {
      scope: 'trade-panel',
      title: errorBoundaryCopy.trade.title,
      Component: TradePanelComponent,
      props: tradeProps,
    },
    log: {
      scope: 'log-panel',
      title: errorBoundaryCopy.log.title,
      Component: LogPanelComponent,
      props: logProps,
    },
    news: {
      scope: 'news-analysis-panel',
      title: errorBoundaryCopy.news.title,
      Component: NewsAnalysisPanelComponent,
      props: newsProps,
    },
  }

  const activePanel = panelRegistry[activePanelKey]
  if (!activePanel) return null
  const { Component, props } = activePanel

  return (
    <ErrorBoundary key={activePanelKey} scope={activePanel.scope} title={activePanel.title}>
      <Suspense fallback={<PanelSuspenseFallback title={activePanel.title} />}>
        <PanelMount key={activePanelKey} className={panelMotionClass} data-testid="panel-mount">
          <Component {...props} />
        </PanelMount>
      </Suspense>
    </ErrorBoundary>
  )
}
