// @ts-check
import { useEffect, useState } from 'react'
import { BrowserRouter } from 'react-router-dom'
import { usePortfolioPanelsContextComposer } from '../../src/hooks/usePortfolioPanelsContextComposer.js'
import {
  PortfolioPanelsProvider,
  usePortfolioPanelsData,
} from '../../src/contexts/PortfolioPanelsContext.jsx'
import AppPanels from '../../src/components/AppPanels.jsx'
// Preload the actual chunk for fixtures; AppPanels still owns the real lazy render and context path.
import '../../src/components/holdings/HoldingsPanelChunk.jsx'

export const newsHarnessHoldings = [
  {
    code: '2330',
    name: '台積電',
    qty: 1,
    cost: 900,
    price: 950,
    value: 950,
    type: '股票',
    industry: '半導體',
  },
  {
    code: '2454',
    name: '聯發科',
    qty: 1,
    cost: 1200,
    price: 1100,
    value: 1100,
    type: '股票',
    industry: 'IC 設計',
  },
  {
    code: '0050',
    name: '元大台灣50',
    qty: 1,
    cost: 50,
    price: 55,
    value: 55,
    type: 'ETF',
    industry: 'ETF',
  },
]
const empty = []
const errorBoundaryCopy = Object.fromEntries(
  [
    'overview',
    'dashboard',
    'holdings',
    'watchlist',
    'events',
    'daily',
    'research',
    'trade',
    'log',
    'news',
  ].map((key) => [key, { title: key }])
)

function Readback({ onData }) {
  const data = usePortfolioPanelsData()
  useEffect(() => {
    onData?.(data)
  }, [onData, data])
  return null
}

export function HoldingNewsRuntimeHarness({
  portfolioId = 'me',
  qualityPolicyMode = 'off',
  newsEvents = empty,
  holdings = newsHarnessHoldings,
  holdingDossiers = empty,
  filteredEvents = empty,
  tab = 'holdings',
  onData = null,
}) {
  const [detailStockCode, setDetailStockCode] = useState(null)
  const [expandedStock, setExpandedStock] = useState(null)
  const composer = usePortfolioPanelsContextComposer({
    activePortfolioId: portfolioId,
    ready: true,
    holdings,
    watchlist: empty,
    holdingDossiers,
    overviewPortfolios: empty,
    overviewDuplicateHoldings: empty,
    overviewPendingItems: empty,
    analysisHistory: empty,
    researchHistory: empty,
    newsEvents,
    newsQualityPolicyMode: qualityPolicyMode,
    dataRefreshRows: empty,
    watchlistRows: empty,
    filteredEvents,
    detailStockCode,
    setDetailStockCode,
    expandedStock,
    setExpandedStock,
    totalVal: 2105,
    totalCost: 2150,
    todayTotalPnl: 0,
    pendingCount: 0,
    attentionCount: 0,
    urgentCount: 0,
    targetUpdateCount: 0,
    tradeCapture: {},
    marketPriceCache: { marketDate: '2026-10-08' },
  })
  return (
    <BrowserRouter>
      <PortfolioPanelsProvider
        data={composer.portfolioPanelsData}
        actions={composer.portfolioPanelsActions}
      >
        <Readback onData={onData} />
        <AppPanels
          tab={tab}
          viewMode="retail"
          overviewViewMode="overview"
          errorBoundaryCopy={errorBoundaryCopy}
        />
      </PortfolioPanelsProvider>
    </BrowserRouter>
  )
}
