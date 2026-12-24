import { useState } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BrowserRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it } from 'vitest'
import HoldingsPanelChunk from '../../src/components/holdings/HoldingsPanelChunk.jsx'

function buildProps(
  activePortfolioId,
  { holdings, dossiers, events, tableOverrides, dailyReport, reversalConditions } = {}
) {
  const safeHoldings = Array.isArray(holdings)
    ? holdings
    : [
        {
          code: '2308',
          name: '台達電',
          qty: 2,
          cost: 1287.5,
          price: 1440,
          value: 2880,
          type: '股票',
        },
      ]
  const safeDossiers = Array.isArray(dossiers)
    ? dossiers
    : [
        {
          code: '2308',
          name: '台達電',
          stockMeta: { industry: 'AI/伺服器', strategy: '成長股', themes: ['AI'] },
          thesis: {
            statement: 'AI 電源主線還在',
            pillars: [{ id: 'p1', label: 'AI 電源', status: 'on_track' }],
          },
          freshness: { fundamentals: 'fresh', targets: 'fresh' },
          position: { price: 1440 },
        },
      ]

  return {
    panelProps: {
      activePortfolioId,
      holdings: safeHoldings,
      holdingDossiers: safeDossiers,
      newsEvents: Array.isArray(events) ? events : [],
      dailyReport: dailyReport || null,
      reversalConditions: reversalConditions || {},
      holdingsFilterBar: null,
      operatingContext: null,
      latestInsight: null,
      reportRefreshMeta: {},
      marketPriceSync: null,
    },
    tableProps: {
      holdings: safeHoldings,
      dossierByCode: new Map(safeDossiers.map((item) => [item.code, item])),
      detailStockCode: null,
      detailDossier: null,
      onOpenDetail: () => {},
      onCloseDetail: () => {},
      setExpandedStock: () => {},
      onUpdateTarget: () => {},
      onUpdateAlert: () => {},
      onAddHoldings: null,
      ...(tableOverrides || {}),
    },
  }
}

function renderChunk(ui) {
  return render(<BrowserRouter>{ui}</BrowserRouter>)
}

function storeGlanceView(portfolioId, viewMode = 'list') {
  window.localStorage.setItem(`pf-${portfolioId}-holdings-view-v1`, viewMode)
}

function ChunkDrawerHarness() {
  const holdings = [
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
  ]
  const [detailStockCode, setDetailStockCode] = useState(null)
  const detailHolding = holdings.find((holding) => holding.code === detailStockCode) || null
  const detailDossier = detailHolding
    ? {
        code: detailHolding.code,
        displayName: detailHolding.name,
        position: {
          qty: detailHolding.qty,
          cost: detailHolding.cost,
          price: detailHolding.price,
          value: detailHolding.value,
          pnl: (detailHolding.price - detailHolding.cost) * detailHolding.qty,
          pct: (detailHolding.price / detailHolding.cost - 1) * 100,
          type: detailHolding.type,
          industry: detailHolding.industry,
        },
        thesis: { text: `${detailHolding.name} thesis`, pillars: [] },
        freshness: { statuses: {} },
        recentDailyMentions: [],
      }
    : null

  return (
    <HoldingsPanelChunk
      {...buildProps('me', {
        holdings,
        dossiers: [],
        tableOverrides: {
          detailStockCode,
          detailDossier,
          onOpenDetail: setDetailStockCode,
          onCloseDetail: () => setDetailStockCode(null),
        },
      })}
    />
  )
}

function ChunkDeeplinkDrawerHarness() {
  const holdings = [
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
  ]
  const [detailStockCode, setDetailStockCode] = useState('2330')
  const detailHolding = holdings.find((holding) => holding.code === detailStockCode) || null
  const detailDossier = detailHolding
    ? {
        code: detailHolding.code,
        displayName: detailHolding.name,
        position: {
          qty: detailHolding.qty,
          cost: detailHolding.cost,
          price: detailHolding.price,
          value: detailHolding.value,
          pnl: (detailHolding.price - detailHolding.cost) * detailHolding.qty,
          pct: (detailHolding.price / detailHolding.cost - 1) * 100,
          type: detailHolding.type,
          industry: detailHolding.industry,
        },
        thesis: { text: `${detailHolding.name} thesis`, pillars: [] },
        freshness: { statuses: {} },
        recentDailyMentions: [],
      }
    : null

  return (
    <HoldingsPanelChunk
      {...buildProps('me', {
        holdings,
        dossiers: [],
        tableOverrides: {
          detailStockCode,
          detailDossier,
          onOpenDetail: setDetailStockCode,
          onCloseDetail: () => setDetailStockCode(null),
        },
      })}
    />
  )
}

describe('components/HoldingsPanelChunk', () => {
  beforeEach(() => {
    const storage = new Map()
    window.localStorage.getItem.mockClear()
    window.localStorage.setItem.mockClear()
    window.localStorage.removeItem.mockClear()
    window.localStorage.clear.mockClear()
    window.localStorage.getItem.mockImplementation((key) => storage.get(String(key)) ?? null)
    window.localStorage.setItem.mockImplementation((key, value) => {
      storage.set(String(key), String(value))
    })
    window.localStorage.removeItem.mockImplementation((key) => {
      storage.delete(String(key))
    })
    window.localStorage.clear.mockImplementation(() => {
      storage.clear()
    })
  })

  it('defaults to spectrum and keeps the drawer mounted for spectrum and agate clicks', async () => {
    window.localStorage.clear()
    window.history.replaceState({}, '', '/portfolio/me/holdings')

    renderChunk(<ChunkDrawerHarness />)

    await waitFor(() => {
      expect(screen.getByTestId('holdings-glance-spectrum')).toBeInTheDocument()
      expect(screen.queryByTestId('holding-row-2330')).not.toBeInTheDocument()
    })

    fireEvent.click(screen.getByTestId('holdings-glance-spectrum-bar-2330'))

    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: '台積電' })).toBeInTheDocument()
    })

    fireEvent.click(screen.getByTestId('holding-detail-pane-close-top'))
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '台積電' })).not.toBeInTheDocument()
    })
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByTestId('holdings-glance-spectrum-bar-2330'))
    })

    fireEvent.click(screen.getByTestId('holdings-glance-view-switcher-agate'))
    await waitFor(() => {
      expect(screen.getByTestId('holdings-glance-agate')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByTestId('holdings-glance-agate-row-2454'))

    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: '聯發科' })).toBeInTheDocument()
    })
  })

  it('focuses the holdings panel fallback after deeplink no-trigger close', async () => {
    window.localStorage.clear()
    window.history.replaceState({}, '', '/portfolio/me/holdings?stock=2330')

    renderChunk(<ChunkDeeplinkDrawerHarness />)

    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: '台積電' })).toBeInTheDocument()
    })

    fireEvent.click(screen.getByTestId('holding-detail-pane-close-top'))

    const fallback = screen.getByTestId('holdings-panel-with-rail')
    expect(fallback).toHaveAttribute('tabindex', '-1')
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '台積電' })).not.toBeInTheDocument()
      expect(document.activeElement).toBe(fallback)
    })
  })

  it('restores portfolio-scoped view and metric preferences after remount', async () => {
    window.localStorage.clear()
    window.history.replaceState({}, '', '/portfolio/me/holdings')

    const firstRender = renderChunk(<ChunkDrawerHarness />)

    await waitFor(() => {
      expect(screen.getByTestId('holdings-glance-view-switcher-spectrum')).toHaveAttribute(
        'aria-pressed',
        'true'
      )
    })

    fireEvent.click(screen.getByTestId('holdings-glance-view-switcher-agate'))
    fireEvent.click(screen.getByTestId('holdings-glance-metric-toggle-today'))

    await waitFor(() => {
      expect(window.localStorage.getItem('pf-me-holdings-view-v1')).toBe('agate')
      expect(window.localStorage.getItem('pf-me-holdings-metric-v1')).toBe('today')
    })

    firstRender.unmount()
    renderChunk(<ChunkDrawerHarness />)

    await waitFor(() => {
      expect(screen.getByTestId('holdings-glance-view-switcher-agate')).toHaveAttribute(
        'aria-pressed',
        'true'
      )
      expect(screen.getByTestId('holdings-glance-metric-toggle-today')).toHaveAttribute(
        'aria-pressed',
        'true'
      )
    })
  })

  it('migrates legacy broadsheet/daily glance preferences to agate/today', async () => {
    window.localStorage.clear()
    window.localStorage.setItem('pf-me-holdings-view-v1', 'broadsheet')
    window.localStorage.setItem('pf-me-holdings-metric-v1', 'daily')
    window.history.replaceState({}, '', '/portfolio/me/holdings')

    renderChunk(<ChunkDrawerHarness />)

    await waitFor(() => {
      expect(screen.getByTestId('holdings-glance-view-switcher-agate')).toHaveAttribute(
        'aria-pressed',
        'true'
      )
      expect(screen.getByTestId('holdings-glance-metric-toggle-today')).toHaveAttribute(
        'aria-pressed',
        'true'
      )
      expect(window.localStorage.getItem('pf-me-holdings-view-v1')).toBe('agate')
      expect(window.localStorage.getItem('pf-me-holdings-metric-v1')).toBe('today')
    })
  })

  it('renders the extended canonical filter pills with dynamic counts and the P&L absolute sort', async () => {
    window.localStorage.clear()
    storeGlanceView('me', 'list')
    window.history.replaceState({}, '', '/portfolio/me/holdings')

    const { container } = renderChunk(
      <HoldingsPanelChunk
        {...buildProps('me', {
          holdings: [
            {
              code: '2308',
              name: '台達電',
              qty: 2,
              cost: 1287.5,
              price: 1440,
              value: 2880,
              type: '股票',
            },
            {
              code: '3017',
              name: '奇鋐',
              qty: 1,
              cost: 1400,
              price: 1905,
              value: 1905,
              type: '股票',
            },
            {
              code: '00637L',
              name: '滬深300正2',
              qty: 10,
              cost: 19,
              price: 20,
              value: 200,
              type: 'ETF',
            },
            {
              code: '702157',
              name: '華星光購',
              qty: 1000,
              cost: 5.16,
              price: 13.4,
              value: 13400,
              type: '權證',
            },
            {
              code: '4583',
              name: '台灣精銳',
              qty: 1,
              cost: 734,
              price: 629,
              value: 629,
              type: '股票',
            },
          ],
          dossiers: [],
        })}
      />
    )

    await waitFor(() => {
      expect(screen.getByTestId('holdings-filter-collapsed-summary')).toBeInTheDocument()
    })

    // 2026-06-09 v2 HOLDINGS-PAGE-SPEC §3.3 — quick chip rail is now
    // locked to the six canonical tabs. aiBullish / aiBearish /
    // highConviction / dataPending / needsReview filters remain
    // URL-routable and continue to populate `filterModel.rows`
    // selectors, but they no longer appear as visible chips.
    const pills = Array.from(container.querySelectorAll('[data-canonical-filter-pill="true"]'))
    expect(pills).toHaveLength(6)
    expect(pills.map((pill) => pill.textContent)).toEqual([
      '全部5',
      '個股3',
      '權證1',
      'ETF1',
      '賺4',
      '賠1',
    ])
    expect(screen.getByTestId('holdings-v2-sort-select')).toHaveValue('pnlAbs:desc')
    expect(screen.getByTestId('holdings-filter-primary-all')).toHaveClass('is-active')
  })

  it('does not leak the previous portfolio filter into the next portfolio storage key', async () => {
    window.localStorage.clear()
    storeGlanceView('me', 'list')
    storeGlanceView('9990', 'list')
    window.history.replaceState({}, '', '/portfolio/me/holdings')

    const firstRender = renderChunk(<HoldingsPanelChunk {...buildProps('me')} />)

    await waitFor(() => {
      expect(screen.getByTestId('holdings-filter-collapsed-summary')).toBeInTheDocument()
    })

    await waitFor(() => {
      expect(screen.getByTestId('holdings-filter-primary-all')).toHaveAttribute(
        'aria-pressed',
        'true'
      )
    })
    expect(screen.queryByTestId('holdings-filter-expand')).not.toBeInTheDocument()
    expect(screen.queryByTestId('holdings-filter-search')).not.toBeInTheDocument()
    expect(screen.queryByTestId('holdings-filter-save')).not.toBeInTheDocument()

    await act(async () => {
      screen.getByTestId('holdings-filter-primary-stock').click()
    })

    await waitFor(() => {
      expect(screen.getByTestId('holdings-filter-primary-stock')).toHaveAttribute(
        'aria-pressed',
        'true'
      )
    })

    await act(async () => {
      firstRender.rerender(
        <BrowserRouter>
          <HoldingsPanelChunk {...buildProps('9990')} />
        </BrowserRouter>
      )
    })

    await waitFor(() => {
      expect(screen.getByTestId('holdings-filter-primary-all')).toHaveAttribute(
        'aria-pressed',
        'true'
      )
      expect(screen.getByTestId('holdings-filter-primary-stock')).toHaveAttribute(
        'aria-pressed',
        'false'
      )
    })
  })

  it('hides industry / primary-intent / nine-group chip surfaces from the rail per v2 HOLDINGS-PAGE-SPEC §3.1 (URL params still drive the underlying filters)', async () => {
    // The v2 design canvas allows exactly one chip rail (the six
    // canonical quick tabs) plus the sort dropdown. Production had
    // accumulated industry chips, primary-intent chips, and the
    // nine-group expansion all stacked on top of the quick rail.
    // This test now asserts those surfaces are silenced from the
    // chip rail — the filter-model dimensions themselves are still
    // selectable via URL params (`?sector=...`, `?intent=...`, etc.)
    // and the chunked-render path still exposes the data.
    window.localStorage.clear()
    storeGlanceView('me', 'list')
    window.history.replaceState({}, '', '/portfolio/me/holdings')

    renderChunk(
      <HoldingsPanelChunk
        {...buildProps('me', {
          holdings: [
            {
              code: '2308',
              name: '台達電',
              qty: 2,
              cost: 100,
              price: 120,
              value: 240,
              type: '股票',
              industry: '半導體',
            },
            {
              code: '3017',
              name: '奇鋐',
              qty: 1,
              cost: 100,
              price: 96,
              value: 96,
              type: '股票',
              industry: '半導體',
            },
            {
              code: '702157',
              name: '華星光元大58購',
              qty: 1000,
              cost: 3.2,
              price: 3.62,
              value: 3620,
              type: '權證',
              industry: '半導體',
            },
            {
              code: '2881',
              name: '富邦金',
              qty: 1,
              cost: 70,
              price: 74,
              value: 74,
              type: '股票',
              industry: '金融',
            },
          ],
          dossiers: [],
        })}
      />
    )

    // The six canonical quick chips are present.
    await waitFor(() => {
      expect(screen.getByTestId('holdings-filter-primary-all')).toBeInTheDocument()
      expect(screen.getByTestId('holdings-filter-primary-stock')).toBeInTheDocument()
      expect(screen.getByTestId('holdings-filter-primary-warrant')).toBeInTheDocument()
      expect(screen.getByTestId('holdings-filter-primary-etf')).toBeInTheDocument()
      expect(screen.getByTestId('holdings-filter-primary-positive')).toBeInTheDocument()
      expect(screen.getByTestId('holdings-filter-primary-negative')).toBeInTheDocument()
    })

    // Industry / sector chips, intent (需關注 / 穩的 / 要處理) chips,
    // and the nine-group rail entries are NOT rendered.
    expect(screen.queryByTestId('holdings-filter-industry-row')).not.toBeInTheDocument()
    expect(screen.queryByTestId('holdings-filter-industry-半導體')).not.toBeInTheDocument()
    expect(screen.queryByTestId('holdings-filter-industry-金融')).not.toBeInTheDocument()
    expect(screen.queryByTestId('holdings-filter-primary-attention')).not.toBeInTheDocument()
    expect(screen.queryByTestId('holdings-filter-primary-stable')).not.toBeInTheDocument()
    expect(screen.queryByTestId('holdings-filter-primary-action')).not.toBeInTheDocument()
  })

  it('opens ?stock=2330 even when legacy filter=winners hides that row, then clears filters from the drawer banner', async () => {
    window.localStorage.clear()
    storeGlanceView('me', 'list')
    window.history.replaceState({}, '', '/portfolio/me/holdings?stock=2330&filter=winners')

    renderChunk(
      <HoldingsPanelChunk
        {...buildProps('me', {
          holdings: [
            {
              code: '2330',
              name: '台積電',
              qty: 1,
              cost: 1000,
              price: 900,
              value: 900,
              pct: -10,
              type: '股票',
              industry: '半導體',
            },
            {
              code: '2454',
              name: '聯發科',
              qty: 1,
              cost: 900,
              price: 990,
              value: 990,
              pct: 10,
              type: '股票',
              industry: '半導體',
            },
          ],
          dossiers: [],
          tableOverrides: {
            detailStockCode: '2330',
            detailDossier: {
              code: '2330',
              displayName: '台積電',
              position: {
                qty: 1,
                cost: 1000,
                price: 900,
                value: 900,
                pnl: -100,
                pct: -10,
                type: '股票',
                industry: '半導體',
              },
              thesis: { text: '長線 AI 需求仍在', pillars: [] },
              freshness: { statuses: {} },
              recentDailyMentions: [],
              latestResearchSlice: {
                date: '2026-05-30',
                headline: 'AI 需求追蹤',
                summary: '台積電先看先進製程接單是否續強。',
                sourceReportId: 'research-1',
              },
              relatedEvents: [
                {
                  date: '2026-06-05',
                  label: '法說會追蹤',
                  status: 'tracking',
                  source: 'calendar',
                },
              ],
              institutionalFlow: null,
            },
          },
        })}
      />
    )

    await waitFor(() => {
      expect(screen.queryByTestId('holding-row-2330')).not.toBeInTheDocument()
      expect(screen.getByTestId('holding-row-2454')).toBeInTheDocument()
      expect(screen.getByTestId('holding-drawer-canonical-title')).toHaveTextContent('台積電')
    })
    expect(screen.getByTestId('holding-drawer-hidden-filter-banner')).toHaveTextContent(
      '此股不在當前篩選'
    )
    expect(screen.getByTestId('holding-drawer-latest-research')).toHaveTextContent('AI 需求追蹤')
    expect(screen.getByTestId('holding-drawer-related-events')).toHaveTextContent('法說會追蹤')

    fireEvent.click(screen.getByTestId('holding-drawer-hidden-filter-clear'))

    await waitFor(() => {
      expect(screen.getByTestId('holding-row-2330')).toBeInTheDocument()
      expect(screen.queryByTestId('holding-drawer-hidden-filter-banner')).not.toBeInTheDocument()
      expect(new URLSearchParams(window.location.search).get('filter')).toBeNull()
      expect(new URLSearchParams(window.location.search).get('stock')).toBe('2330')
    })
  })

  it('hides aiBullish/aiBearish/highConviction/dataPending/needsReview chips from the rail but keeps row dimensions selectable (2026-06-09 v2 §3.3)', async () => {
    // The chip rail was trimmed to the six canonical v2 tabs (全部 /
    // 個股 / 權證 / ETF / 賺 / 賠). The underlying filter dimensions
    // (`aiSignal`, `conviction`, `dataStatus`, `review`) still drive
    // `filterModel.rows` (see lib/holdingsFilters tests) — only the
    // chip rail is locked down so the dogfood-facing surface matches
    // the v2 design canvas.
    window.localStorage.clear()
    storeGlanceView('me', 'list')
    window.localStorage.setItem.mockClear?.()
    window.history.replaceState({}, '', '/portfolio/me/holdings?stock=2454')

    renderChunk(
      <HoldingsPanelChunk
        {...buildProps('me', {
          holdings: [
            {
              code: '2330',
              name: '台積電',
              qty: 1,
              cost: 900,
              price: 990,
              value: 990,
              type: '股票',
              industry: '半導體',
            },
            {
              code: '2454',
              name: '聯發科',
              qty: 1,
              cost: 1300,
              price: 1220,
              value: 1220,
              type: '股票',
              industry: '半導體',
            },
            {
              code: '2603',
              name: '長榮',
              qty: 1,
              cost: 150,
              price: 148,
              value: 148,
              type: '股票',
              industry: '航運',
            },
          ],
          dossiers: [],
          dailyReport: {
            stockSignalMeta: {
              contractEnabled: true,
              convictionGateStatus: 'ok',
              convictionHighCount: 1,
              convictionGateLimit: 3,
            },
            stockBreakdownRows: [
              {
                code: '2330',
                name: '台積電',
                signal: '順風 · 加碼有理',
                rowKind: 'ai',
                aiStatus: 'ok',
                convictionTier: 'high',
              },
              {
                code: '2454',
                name: '聯發科',
                signal: '逆風 · 留意停損',
                rowKind: 'ai',
                aiStatus: 'ok',
                convictionTier: 'medium',
              },
              {
                code: '2603',
                name: '長榮',
                signal: '',
                rowKind: 'fallback',
                signalStatus: 'missing-ai-row',
              },
            ],
          },
        })}
      />
    )

    // The full canonical pill rail renders, but the AI / conviction /
    // dataPending / needsReview chips are not in it.
    await waitFor(() => {
      expect(screen.getByTestId('holdings-filter-primary-all')).toBeInTheDocument()
      expect(screen.queryByTestId('holdings-filter-primary-aiBullish')).not.toBeInTheDocument()
      expect(screen.queryByTestId('holdings-filter-primary-aiBearish')).not.toBeInTheDocument()
      expect(screen.queryByTestId('holdings-filter-primary-highConviction')).not.toBeInTheDocument()
      expect(screen.queryByTestId('holdings-filter-primary-dataPending')).not.toBeInTheDocument()
      expect(screen.queryByTestId('holdings-filter-primary-needsReview')).not.toBeInTheDocument()
    })

    // The stock deep link survives the chip prune.
    expect(new URLSearchParams(window.location.search).get('stock')).toBe('2454')
  })

  it('defaults to list view on mobile ignoring legacy v1 spectrum, remembers explicit choice under mobile v2, and keeps desktop on v1 (M-3)', async () => {
    window.localStorage.clear()
    // Simulate legacy mobile localStorage where older builds auto-saved default spectrum.
    window.localStorage.setItem('pf-me-holdings-view-v1', 'spectrum')
    window.history.replaceState({}, '', '/portfolio/me/holdings')

    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockImplementation((query) => ({
        matches: true,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }))
    )

    try {
      const mobile = renderChunk(<ChunkDrawerHarness />)
      await waitFor(() => {
        expect(screen.getByTestId('holdings-glance-view-switcher-list')).toHaveAttribute(
          'aria-pressed',
          'true'
        )
      })
      expect(window.localStorage.getItem('pf-me-holdings-view-mobile-v2')).toBeNull()

      // Explicitly switch to spectrum on mobile and verify it persists across remount.
      fireEvent.click(screen.getByTestId('holdings-glance-view-switcher-spectrum'))
      await waitFor(() => {
        expect(window.localStorage.getItem('pf-me-holdings-view-mobile-v2')).toBe('spectrum')
      })
      mobile.unmount()

      const mobileRemount = renderChunk(<ChunkDrawerHarness />)
      await waitFor(() => {
        expect(screen.getByTestId('holdings-glance-view-switcher-spectrum')).toHaveAttribute(
          'aria-pressed',
          'true'
        )
      })
      mobileRemount.unmount()

      vi.stubGlobal(
        'matchMedia',
        vi.fn().mockImplementation((query) => ({
          matches: false,
          media: query,
          onchange: null,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          addListener: vi.fn(),
          removeListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }))
      )

      window.localStorage.removeItem('pf-me-holdings-view-v1')
      renderChunk(<ChunkDrawerHarness />)
      await waitFor(() => {
        expect(screen.getByTestId('holdings-glance-view-switcher-spectrum')).toHaveAttribute(
          'aria-pressed',
          'true'
        )
      })
      expect(window.localStorage.getItem('pf-me-holdings-view-v1')).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
