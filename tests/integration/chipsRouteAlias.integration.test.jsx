// @vitest-environment jsdom

import { useEffect } from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ACTIVE_PORTFOLIO_KEY, PORTFOLIOS_KEY } from '../../src/constants.js'
import AppPanels from '../../src/components/AppPanels.jsx'
import { PortfolioPanelsProvider } from '../../src/contexts/PortfolioPanelsContext.jsx'
import { useAppShellUiState } from '../../src/hooks/useAppShellUiState.js'
import { usePortfolioPanelsContextComposer } from '../../src/hooks/usePortfolioPanelsContextComposer.js'
import { APP_ERROR_BOUNDARY_COPY } from '../../src/lib/appMessages.js'
import { ensurePortfolioRegistry } from '../../src/lib/portfolioUtils.js'
import { buildLastActiveTabStorageKey } from '../../src/lib/tabPersistence.js'

const DYNAMIC_PORTFOLIO_ID = 'p-1722067200000'

vi.mock('../../src/components/chips/index.js', () => {
  function MockChipsPanel({ holdings = [], portfolioId = '', resolvedTradingDay = null }) {
    return (
      <section
        data-testid="chips-panel"
        data-holdings-count={String(holdings.length)}
        data-portfolio-id={portfolioId}
        data-resolved-trading-day={resolvedTradingDay || ''}
      >
        籌碼
      </section>
    )
  }

  return { ChipsPanel: MockChipsPanel, default: MockChipsPanel }
})

function createStorageMock(seed = {}) {
  const store = new Map(Object.entries(seed))

  return {
    getItem: vi.fn((key) => (store.has(key) ? store.get(key) : null)),
    setItem: vi.fn((key, value) => {
      store.set(key, String(value))
    }),
    removeItem: vi.fn((key) => {
      store.delete(key)
    }),
    clear: vi.fn(() => {
      store.clear()
    }),
    key: vi.fn((index) => Array.from(store.keys())[index] || null),
    get length() {
      return store.size
    },
  }
}

function installStorage(seed = {}) {
  const mock = createStorageMock(seed)
  Object.defineProperty(globalThis, 'localStorage', {
    value: mock,
    configurable: true,
    writable: true,
  })
}

function installMatchMedia() {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}

function RouteDrivenPanelsHarness({ portfolioId }) {
  const { restoreTabForPortfolio, tab } = useAppShellUiState()
  const runtime = usePortfolioPanelsContextComposer({
    activePortfolioId: portfolioId,
    overviewPortfolios: [{ id: portfolioId, name: '動態組合' }],
    overviewDuplicateHoldings: [],
    overviewPendingItems: [],
    holdings: [{ code: '2330', name: '台積電' }],
    watchlist: [],
    holdingDossiers: [],
    analysisHistory: [],
    researchHistory: [],
    newsEvents: [],
    dataRefreshRows: [],
    watchlistRows: [],
    filteredEvents: [],
    pendingCount: 0,
    attentionCount: 0,
    urgentCount: 0,
    targetUpdateCount: 0,
    todayTotalPnl: 0,
    totalVal: 0,
    totalCost: 0,
    marketPriceCache: { marketDate: '2026-06-17' },
    tradeCapture: {},
    setDetailStockCode: vi.fn(),
    setExpandedStock: vi.fn(),
    setTab: vi.fn(),
    refreshAnalystReports: vi.fn(),
  })

  useEffect(() => {
    restoreTabForPortfolio(portfolioId)
  }, [portfolioId, restoreTabForPortfolio])

  return (
    <PortfolioPanelsProvider
      data={runtime.portfolioPanelsData}
      actions={runtime.portfolioPanelsActions}
    >
      <output data-testid="active-tab">{tab}</output>
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab={tab}
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />
    </PortfolioPanelsProvider>
  )
}

describe('integration/chips route alias in production AppShell', () => {
  beforeEach(() => {
    installStorage({
      [PORTFOLIOS_KEY]: JSON.stringify([
        { id: 'me', name: '我', isOwner: true, createdAt: '2026-06-17' },
        {
          id: DYNAMIC_PORTFOLIO_ID,
          name: '動態組合',
          isOwner: false,
          createdAt: '2026-06-17',
        },
      ]),
      [ACTIVE_PORTFOLIO_KEY]: JSON.stringify(DYNAMIC_PORTFOLIO_ID),
      [buildLastActiveTabStorageKey(DYNAMIC_PORTFOLIO_ID)]: 'dashboard',
    })
    installMatchMedia()
    window.history.replaceState({}, '', `/portfolio/${DYNAMIC_PORTFOLIO_ID}/chips`)
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    window.history.replaceState({}, '', '/')
  })

  it('mounts the chips panel from /portfolio/:id/chips through the research tab key', async () => {
    const registry = await ensurePortfolioRegistry()
    expect(registry.activePortfolioId).toBe(DYNAMIC_PORTFOLIO_ID)
    expect(registry.portfolios.map((portfolio) => portfolio.id)).toEqual([
      'me',
      DYNAMIC_PORTFOLIO_ID,
    ])

    render(<RouteDrivenPanelsHarness portfolioId={registry.activePortfolioId} />)

    expect(await screen.findByTestId('chips-panel')).toHaveTextContent('籌碼')
    expect(screen.getByTestId('chips-panel')).not.toHaveTextContent('籌碼面')
    expect(screen.getByTestId('active-tab')).toHaveTextContent('research')
    expect(screen.getByTestId('chips-panel')).toHaveAttribute('data-holdings-count', '1')
    expect(screen.getByTestId('chips-panel')).toHaveAttribute(
      'data-portfolio-id',
      DYNAMIC_PORTFOLIO_ID
    )
    expect(screen.getByTestId('chips-panel')).toHaveAttribute(
      'data-resolved-trading-day',
      '2026-06-17'
    )
    await waitFor(() => {
      expect(window.location.pathname).toBe(`/portfolio/${DYNAMIC_PORTFOLIO_ID}/research`)
    })
  })
})
