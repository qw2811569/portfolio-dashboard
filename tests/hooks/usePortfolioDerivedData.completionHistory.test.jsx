// #881: independent Claude R1 regression; original RED receipt retained in .tmp/issue-881/claude-mutations/.
import { renderHook, act, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  needsFinmindEnrichment,
  missingRequiredFinmindDatasets,
  buildDossierFetchOptions,
  sortCodesByHoldingValueDesc,
  PRIORITY_BACKGROUND_ENRICHMENT_LIMIT,
  DEFERRED_ENRICHMENT_DELAY_MS,
} from '../../src/hooks/usePortfolioDerivedData.js'

// Mock the external module-level imports
vi.mock('../../src/lib/dataAdapters/finmindAdapter.js', () => ({
  fetchStockDossierData: vi.fn(async () => null),
  fetchStockDossierDataState: vi.fn(async () => ({
    data: null,
    datasets: {},
    isStale: false,
    error: null,
    degraded: false,
    fallbackSnapshot: null,
  })),
}))

vi.mock('../../src/lib/dataAdapters/cronTargetsAdapter.js', () => ({
  fetchCronTargets: vi.fn(async () => null),
  isCronTargetUsable: vi.fn(() => false),
}))

vi.mock('../../src/lib/reportRefreshRuntime.js', () => ({
  buildReportRefreshCandidates: vi.fn(() => []),
}))

import { usePortfolioDerivedData } from '../../src/hooks/usePortfolioDerivedData.js'
import { buildReportRefreshCandidates } from '../../src/lib/reportRefreshRuntime.js'
import { fetchStockDossierDataState } from '../../src/lib/dataAdapters/finmindAdapter.js'
import {
  fetchCronTargets,
  isCronTargetUsable,
} from '../../src/lib/dataAdapters/cronTargetsAdapter.js'

// Test-local attestation: bind the original row, including malformed raw values.
function attestedTargetRow({
  code,
  firm,
  target,
  date,
  source = 'https://reports.example/synthetic-a',
}) {
  return {
    firm,
    target,
    date,
    sourceUrl: source,
    provenance: {
      evidenceKind: 'owner-attested',
      ingestionChannel: 'owner-form',
      attestedBy: 'owner',
      attestationId: 'att-synthetic-1',
      binding: { code, firm, target, reportDate: date, source },
    },
  }
}

// ---------------------------------------------------------------------------
// Shared helpers/constants stubs
// ---------------------------------------------------------------------------

const stubHelpers = () => ({
  normalizeHoldingDossiers: vi.fn((v) => (Array.isArray(v) ? v : [])),
  buildHoldingDossiers: vi.fn(({ holdings, watchlist }) =>
    [...(holdings || []), ...(watchlist || [])].map((item) => ({
      code: item.code,
      name: item.name,
      freshness: {},
    }))
  ),
  getHoldingMarketValue: vi.fn((item) => (Number(item?.price) || 0) * (Number(item?.qty) || 0)),
  getHoldingCostBasis: vi.fn((item) => (Number(item?.cost) || 0) * (Number(item?.qty) || 0)),
  getHoldingUnrealizedPnl: vi.fn(
    (item) => ((Number(item?.price) || 0) - (Number(item?.cost) || 0)) * (Number(item?.qty) || 0)
  ),
  getHoldingReturnPct: vi.fn((item) => {
    const cost = (Number(item?.cost) || 0) * (Number(item?.qty) || 0)
    if (cost <= 0) return 0
    return (
      (((Number(item?.price) || 0) - (Number(item?.cost) || 0)) / (Number(item?.cost) || 1)) * 100
    )
  }),
  applyMarketQuotesToHoldings: vi.fn((holdings) => holdings || []),
  clonePortfolioNotes: vi.fn(() => ({ riskProfile: '', preferences: '', customNotes: '' })),
  normalizeNewsEvents: vi.fn((v) => (Array.isArray(v) ? v : [])),
  getEventStockCodes: vi.fn(() => []),
  isClosedEvent: vi.fn(() => false),
  parseFlexibleDate: vi.fn(() => null),
  todayStorageDate: vi.fn(() => '2026-04-04'),
  formatDateToStorageDate: vi.fn(() => '2026-04-04'),
  getTaipeiClock: vi.fn(() => ({
    marketDate: '2026-04-04',
    minutes: 810,
    isWeekend: false,
  })),
  parseStoredDate: vi.fn((v) => (v ? new Date(v) : null)),
  readStorageValue: vi.fn(() => null),
  pfKey: vi.fn((pid, suffix) => `pf-${pid}-${suffix}`),
  getPortfolioFallback: vi.fn(() => []),
})

const stubConstants = () => ({
  OWNER_PORTFOLIO_ID: 'me',
  PORTFOLIO_VIEW_MODE: 'portfolio',
  OVERVIEW_VIEW_MODE: 'overview',
  POST_CLOSE_SYNC_MINUTES: 815,
  STOCK_META: {},
  C: { amber: '#f59e0b', olive: '#84cc16', textMute: '#888' },
})

const mockHoldings = [
  { code: '2330', name: '台積電', qty: 1000, cost: 550, price: 600 },
  { code: '2382', name: '廣達', qty: 500, cost: 1400, price: 1500 },
]

const defaultProps = (overrides = {}) => ({
  holdings: mockHoldings,
  watchlist: [{ code: '2454', name: '聯發科', price: 1200, target: 1400 }],
  sortBy: 'value',
  holdingDossiers: [],
  targets: {},
  fundamentals: {},
  analystReports: {},
  theses: [],
  newsEvents: [],
  researchHistory: [],
  strategyBrain: null,
  marketPriceCache: null,
  marketPriceSync: null,
  activePortfolioId: 'me',
  portfolioSummaries: [],
  viewMode: 'portfolio',
  portfolioNotes: {},
  reportRefreshMeta: {},
  helpers: stubHelpers(),
  constants: stubConstants(),
  ...overrides,
})

function asFinMindState(data, overrides = {}) {
  return {
    data,
    datasets: {},
    isStale: false,
    error: null,
    degraded: false,
    fallbackSnapshot: null,
    ...overrides,
  }
}

function readings(requestId) {
  const holdings = [{ code: '2330', name: '台積電', qty: 100, cost: 500, price: 600, type: '股票' }]
  const record = {
    portfolioId: 'me',
    selected: {
      portfolioId: 'me',
      status: 'confirmed',
      value: holdings,
      requestId,
      dataVersion: requestId,
      sourceVersion: `local:${requestId}`,
    },
    latestAttempt: {
      status: 'confirmed',
      selectedRequestId: requestId,
      selectedDataVersion: requestId,
    },
  }
  return { activePortfolioId: 'me', fields: { holdings: record }, holdings }
}

describe('Claude #881 R1 witness: price-tick scope change keeps session financial evidence', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Real empty browser storage returns null (setup.js mock returns undefined).
    localStorage.getItem.mockImplementation(() => null)
  })
  it('FinMind-enriched financials stay available after a same-codes holdings revision', async () => {
    fetchStockDossierDataState.mockResolvedValue(
      asFinMindState({
        revenue: [
          {
            date: '2026-09-30',
            revenueMonth: 9,
            revenueYear: 2026,
            revenue: 1000000,
            revenueYoY: 12.5,
            revenueMoM: -2.3,
          },
        ],
      })
    )
    const first = readings(1)
    const stable = defaultProps()
    const props = (r) =>
      defaultProps({
        targets: stable.targets,
        fundamentals: stable.fundamentals,
        helpers: stable.helpers,
        constants: stable.constants,
        holdings: r.holdings,
        watchlist: [],
        portfolioReadings: r,
        datasetPortfolioId: 'me',
      })
    const { result, rerender } = renderHook(({ r }) => usePortfolioDerivedData(props(r)), {
      initialProps: { r: first },
    })
    await waitFor(
      () => {
        expect(result.current.dossierByCode.get('2330')?.fundamentals?.revenueYoY).toBe(12.5)
        expect(result.current.completionData.financialCount).toBe(0)
        expect(result.current.completionData.rows).toHaveLength(1)
        expect(result.current.completionData.rows[0].fundamentals.state).toBe('available')
      },
      { timeout: 3000 }
    )
    // Same codes, same content: what a market quote apply / realtime re-read produces.
    rerender({ r: readings(2) })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    await waitFor(() => expect(result.current.completionData.scope).toContain('local:2'))
    expect(result.current.dossierByCode.get('2330')?.fundamentals?.revenueYoY).toBe(12.5)
    expect(result.current.completionData.rows[0]?.fundamentals.state).toBe('available')
    expect(result.current.completionData.financialCount).toBe(0)
  })
})

describe('#1635 B01 FinMind client → enrichment → completion → real section', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.getItem.mockImplementation(() => null)
  })
  it.each(['me', '9990'])(
    'keeps requested revenue failure separate from stored EPS after enrichment (%s)',
    async (pid) => {
      const { render, within, fireEvent } = await import('@testing-library/react')
      const { default: HoldingCompletionDetails } =
        await import('../../src/components/holdings/HoldingCompletionDetails.jsx')
      fetchStockDossierDataState.mockResolvedValue(
        asFinMindState(
          {},
          {
            datasets: {
              revenue: { error: { reason: 'schema-error' } },
              financials: { error: { reason: 'api-timeout' } },
            },
          }
        )
      )
      localStorage.getItem.mockImplementation((key) =>
        key === `pf-${pid}-fundamentals-v1`
          ? JSON.stringify({ 2330: { code: '2330', eps: 0 } })
          : null
      )
      const r = readings(1)
      r.activePortfolioId = pid
      r.fields.holdings.portfolioId = pid
      r.fields.holdings.selected.portfolioId = pid
      const props = defaultProps({
        activePortfolioId: pid,
        datasetPortfolioId: pid,
        holdings: r.holdings,
        portfolioReadings: r,
        watchlist: [],
        fundamentals: {},
        holdingDossiers: [],
      })
      const { result } = renderHook(() => usePortfolioDerivedData(props))
      await waitFor(
        () => {
          expect(result.current.completionData.rows[0]?.fundamentals.failures).toHaveLength(1)
        },
        { timeout: 3000 }
      )
      const { container } = render(
        <HoldingCompletionDetails data={result.current.completionData} viewMode="retail" />
      )
      fireEvent.click(within(container).getByTestId('holdings-completion-toggle'))
      expect(
        within(container)
          .getAllByTestId('finmind-degraded-message')
          .map((n) => n.textContent)
      ).toEqual(['FinMind 本輪回傳資料格式異常。本機沒有可用歷史資料，本輪未取得資料。'])
      expect(container).toHaveTextContent('EPS 0')
    }
  )
})
