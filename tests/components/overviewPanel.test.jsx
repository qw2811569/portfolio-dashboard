// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OverviewPanel, DuplicateHoldings } from '../../src/components/overview/OverviewPanel.jsx'

function mockMatchMedia(matches) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation(() => ({
      matches,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}

function buildProps(overrides = {}) {
  return {
    portfolioCount: 2,
    totalValue: 180000,
    totalPnl: 1234,
    portfolios: [
      {
        id: 'me',
        name: '我',
        holdingCount: 3,
        pendingEvents: [{ id: 'evt-1' }, { id: 'evt-2' }],
        retPct: 5.2,
        totalPnl: 1234,
        holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
        notes: {},
      },
      {
        id: '9990',
        name: '示範乙',
        holdingCount: 2,
        pendingEventsCount: 1,
        retPct: 4.8,
        totalPnl: -320,
        holdings: [{ code: '2489', name: '瑞軒', qty: 1, cost: 50, price: 45 }],
        notes: {},
      },
    ],
    activePortfolioId: 'me',
    duplicateHoldings: [],
    pendingItems: [],
    watchlistCount: 0,
    missingTargetCount: 0,
    staleStatus: 'fresh',
    onExit: vi.fn(),
    onSwitch: vi.fn(),
    ...overrides,
  }
}

describe('components/OverviewPanel', () => {
  beforeEach(() => {
    mockMatchMedia(false)
  })

  afterEach(() => {
    cleanup()
  })

  it('renders numeric pending event counts and signed positive pnl text', () => {
    render(<OverviewPanel {...buildProps()} />)

    expect(screen.getByText('待處理事件 2 件', { exact: false })).toBeInTheDocument()
    expect(screen.getAllByText('+1,234').length).toBeGreaterThan(0)
  })

  it('falls back to the pending-event array when the explicit count is null', () => {
    const props = buildProps()
    props.portfolios[0].pendingEventsCount = null

    render(<OverviewPanel {...props} />)

    expect(screen.getByText('待處理事件 2 件', { exact: false })).toBeInTheDocument()
  })

  it('excludes news records when counting pending events from the array', () => {
    const props = buildProps()
    props.portfolios[0].pendingEventsCount = null
    props.portfolios[0].pendingEvents = Array.from({ length: 5 }, (_, index) => ({
      id: `news-${index + 1}`,
      recordType: 'news',
      status: 'pending',
    }))
    props.pendingItems = []

    render(<OverviewPanel {...props} />)

    expect(screen.getByText('待處理事件 0 件', { exact: false })).toBeInTheDocument()
    expect(screen.getByText('目前所有組合都沒有待處理事件。')).toBeInTheDocument()
  })

  it('has no weekly or monthly P&L cell while the client has no data to compute one', () => {
    render(<OverviewPanel {...buildProps()} />)

    expect(screen.queryByText('本週損益')).toBeNull()
    expect(screen.queryByText('本月損益')).toBeNull()
    expect(screen.queryByText('未提供')).toBeNull()
    expect(screen.getByText('追蹤中')).toBeInTheDocument()
  })

  it('says next to the total how many holdings have a quote and how many are left out', () => {
    const props = buildProps()
    props.portfolios = [
      {
        ...props.portfolios[0],
        holdingCount: 20,
        missingPriceCount: 3,
        quotableCount: 20,
        quotedCount: 17,
        quoteDay: '2026-12-22',
      },
    ]
    render(<OverviewPanel {...props} />)

    expect(screen.getByTestId('overview-quote-coverage')).toHaveTextContent(
      '17/20 檔有報價 · 截至 12/22 · 3 檔沒有當天報價，沒算在裡面'
    )
    expect(screen.getByTestId(`overview-left-out-${props.portfolios[0].id}`)).toHaveTextContent(
      '3 檔沒有當天報價，沒算在裡面'
    )
  })

  it('SWEEP-41: an all-unpriced overview shows 總損益 — and row P&L —, not a fabricated +0', () => {
    render(
      <OverviewPanel
        {...buildProps({
          totalValue: 0,
          totalPnl: 0,
          portfolios: [
            {
              id: 'me',
              name: '缺價組合',
              holdingCount: 2,
              retPct: null,
              totalPnl: 0,
              totalValue: 0,
              missingPriceCount: 2,
              holdings: [{ code: '1111', name: '未定', qty: 1000, cost: 50, price: 0 }],
              notes: {},
            },
          ],
        })}
      />
    )
    const grid = screen.getByTestId('overview-summary-metrics-grid').textContent || ''
    expect(grid).toContain('總損益')
    expect(grid).toContain('—')
    // no fabricated +0 anywhere in the overview (total summary + per-portfolio row).
    expect(document.body.textContent || '').not.toContain('+0')
  })

  it('SWEEP-38c: overview rounded PnL labels do not show negative zero', () => {
    render(
      <OverviewPanel
        {...buildProps({
          totalPnl: -0.3,
          portfolios: [
            {
              id: 'me',
              name: '我',
              holdingCount: 1,
              retPct: -0.004,
              totalPnl: -0.3,
              pnl: -0.3,
              qty: 1,
              holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 900 }],
              notes: {},
            },
          ],
        })}
      />
    )

    expect(screen.getAllByText('+0').length).toBeGreaterThan(0)
    expect(document.body.textContent || '').not.toContain('-0')
  })

  it('labels the header with a walkback marker when asOfIsFallback is true', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-06-20T02:00:00.000Z'))

    try {
      render(
        <OverviewPanel
          {...buildProps({
            resolvedTradingDay: '2026-06-19',
            asOfIsFallback: true,
          })}
        />
      )

      expect(screen.getByText('截至 6/19 · 停在前一交易日')).toBeInTheDocument()
      expect(document.body.textContent || '').not.toContain('6月20日')
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows a stale badge beside a walkback as-of label', () => {
    render(
      <OverviewPanel
        {...buildProps({
          resolvedTradingDay: '2026-06-19',
          asOfIsFallback: true,
          staleStatus: 'stale',
        })}
      />
    )

    expect(screen.getByText('截至 6/19 · 停在前一交易日')).toBeInTheDocument()
    expect(screen.getByText('偏舊')).toBeInTheDocument()
    expect(screen.queryByText('最新')).toBeNull()
  })

  it('shows the fresh badge when overview freshness is current', () => {
    render(
      <OverviewPanel
        {...buildProps({
          resolvedTradingDay: '2026-06-19',
          asOfIsFallback: false,
          staleStatus: 'fresh',
        })}
      />
    )

    expect(screen.getByText('最新')).toBeInTheDocument()
    expect(screen.queryByText('偏舊')).toBeNull()
  })

  it('labels the header without a walkback marker when asOfIsFallback is false', () => {
    render(
      <OverviewPanel
        {...buildProps({
          resolvedTradingDay: '2026-06-19',
          asOfIsFallback: false,
        })}
      />
    )

    expect(screen.getByText('截至 6/19')).toBeInTheDocument()
    expect(document.body.textContent || '').not.toContain('停在前一交易日')
  })

  it('collapses the summary metrics card to one column on mobile', () => {
    mockMatchMedia(true)

    render(<OverviewPanel {...buildProps()} />)

    expect(screen.getByTestId('overview-summary-metrics-grid').style.gridTemplateColumns).toBe(
      'minmax(0, 1fr)'
    )
  })

  it('shows the panel-level skeleton when loading is true', () => {
    render(<OverviewPanel {...buildProps({ loading: true, portfolios: [] })} />)

    expect(screen.getByTestId('overview-panel-skeleton')).toBeInTheDocument()
  })

  // B-020 split A (full-sweep 2026-05-25): OverviewPanelSkeleton migrated
  // two inline labels (`跨組合脈絡整理中` + `組合摘要載入中`) onto the shared
  // SoftStateMessage primitive sourcing copy from copyTokens.overview.loading.
  // Lock the data-soft-* contract + new copy + absence of old labels so the
  // migration cannot silently regress.
  it('R2: OverviewPanelSkeleton loading uses SoftStateMessage tokens (B-020 migration)', () => {
    render(<OverviewPanel {...buildProps({ loading: true, portfolios: [] })} />)

    const headerLoading = screen.getByTestId('overview-panel-loading')
    const summaryLoading = screen.getByTestId('overview-panel-summary-loading')

    expect(headerLoading.getAttribute('data-soft-state')).toBe('loading')
    expect(headerLoading.getAttribute('data-soft-surface')).toBe('overview')
    expect(summaryLoading.getAttribute('data-soft-state')).toBe('loading')
    expect(summaryLoading.getAttribute('data-soft-surface')).toBe('overview')

    expect(headerLoading.textContent || '').toContain('正在讀取組合資料')
    expect(summaryLoading.textContent || '').toContain('正在讀取組合資料')

    // Old inline labels must NOT render anywhere in the skeleton.
    expect(screen.queryByText('跨組合脈絡整理中', { exact: false })).toBeNull()
    expect(screen.queryByText('組合摘要載入中', { exact: false })).toBeNull()
  })

  it('renders an auditable empty state when there are no portfolios', () => {
    render(
      <OverviewPanel
        {...buildProps({
          portfolios: [],
          portfolioCount: 0,
          totalValue: 0,
          totalPnl: 0,
        })}
      />
    )

    const emptyShell = screen.getByTestId('overview-empty-state')
    expect(emptyShell).toBeInTheDocument()
    expect(emptyShell.querySelector('[data-empty-state="overview"]')).not.toBeNull()
  })

  it('renders empty state when portfolios have zero aggregated value', () => {
    render(
      <OverviewPanel
        {...buildProps({
          portfolios: [{ id: 'me', name: '我', holdings: [], notes: {} }],
          totalValue: 0,
          totalPnl: 0,
        })}
      />
    )

    expect(screen.getByTestId('overview-empty-state')).toBeInTheDocument()
  })

  // Per Codex R31-R6 critique: regression test that empty state still surfaces
  // duplicate / pending audit content when those exist (avoid silent drop on early return).
  it('keeps duplicate-holdings + pending-items audit visible inside empty state', () => {
    render(
      <OverviewPanel
        {...buildProps({
          portfolios: [],
          portfolioCount: 0,
          totalValue: 0,
          totalPnl: 0,
          duplicateHoldings: [{ code: '2330', name: '台積電', portfolios: ['me', '9990'] }],
          pendingItems: [
            {
              id: 'pending-2330',
              type: 'review',
              portfolioId: 'me',
              portfolioName: '我',
              code: '2330',
              title: '台積電法說會',
              date: '2026/04/30',
            },
          ],
        })}
      />
    )

    const emptyShell = screen.getByTestId('overview-empty-state')
    expect(emptyShell).toBeInTheDocument()
    // EmptyState resource card present
    expect(emptyShell.querySelector('[data-empty-state="overview"]')).not.toBeNull()
    // Audit content survives the early-return path
    expect(screen.getAllByText('台積電', { exact: false }).length).toBeGreaterThan(0)
    expect(screen.getByText('台積電法說會', { exact: false })).toBeInTheDocument()
  })
})

describe('OverviewPanel · DuplicateHoldings per-portfolio badge (family B 缺價→假損失)', () => {
  afterEach(cleanup)

  it('renders — (not +0) for the portfolio where the shared holding is missing-price', () => {
    // A holding held in ≥2 portfolios, missing-price in ONE of them: that entry's pnl is null.
    // formatSignedWholeNumber(null) → Number(null)===0 is finite, so the formatter's own guard
    // misses it and renders '+0' — a fabricated flat P&L. The badge must guard on hasMissingPrice
    // and show '—' instead (parity with the summary-row badges).
    const { container } = render(
      <DuplicateHoldings
        holdings={[
          {
            code: '2330',
            name: '台積電',
            totalValue: 950000,
            portfolios: [
              { id: 'me', name: '我', qty: 1000, pnl: 50000, hasMissingPrice: false },
              { id: '9990', name: '示範乙', qty: 500, pnl: null, hasMissingPrice: true },
            ],
          },
        ]}
      />
    )

    const text = container.textContent || ''
    // priced portfolio still shows its real P&L
    expect(text).toContain('+50,000')
    // unpriced portfolio shows — , NOT a fabricated +0 (fail-on-old: old code rendered '+0')
    expect(text).toContain('—')
    expect(text).not.toContain('+0')
  })

  it('group 合計市值: all-missing duplicate group shows — not a fabricated 「合計市值 0」', () => {
    // item.totalValue folds a missing-price leg's value in as 0 (producer sums `metric.value ?? 0`),
    // so an all-missing duplicate group summed to 0 and printed 「合計市值 0」. Guard on missingPriceCount.
    const { container } = render(
      <DuplicateHoldings
        holdings={[
          {
            code: '6488',
            name: '環球晶',
            totalValue: 0, // all legs missing → producer summed 0
            missingPriceCount: 2,
            portfolios: [
              { id: 'me', name: '我', qty: 100, pnl: null, hasMissingPrice: true },
              { id: '9990', name: '示範乙', qty: 200, pnl: null, hasMissingPrice: true },
            ],
          },
        ]}
      />
    )
    const text = container.textContent || ''
    expect(text).toContain('合計市值 —')
    // fail-on-old: old code rendered 「合計市值 0」
    expect(text).not.toContain('合計市值 0')
  })

  it('group 合計市值: partial-missing group discloses the excluded leg count instead of understating silently', () => {
    const { container } = render(
      <DuplicateHoldings
        holdings={[
          {
            code: '2330',
            name: '台積電',
            totalValue: 950000, // priced subset only
            missingPriceCount: 1,
            portfolios: [
              { id: 'me', name: '我', qty: 1000, pnl: 50000, hasMissingPrice: false },
              { id: '9990', name: '示範乙', qty: 500, pnl: null, hasMissingPrice: true },
            ],
          },
        ]}
      />
    )
    const text = container.textContent || ''
    expect(text).toContain('合計已知市值 950,000')
    expect(text).toContain('1 檔缺價未計入')
  })

  it('PD-105 D2: different quote dates renders 總損益 — with real data dates, never today or aggregate-only codes/qty', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-09T15:00:00+08:00'))
    try {
      const props = buildProps({
        totalPnl: null,
        pnlReason: 'different-dates',
        quoteDates: ['2026-01-05', '2026-01-04'],
        portfolios: [
          {
            id: 'me',
            name: '我',
            holdingCount: 1,
            pendingEventsCount: 0,
            retPct: 10,
            totalPnl: 200,
            quoteDay: '2026-01-05',
            quotableCount: 1,
            quotedCount: 1,
            holdings: [{ code: '2330', name: '台積電', qty: 2, cost: 100, price: 200 }],
            notes: {},
          },
          {
            id: '9990',
            name: '示範乙',
            viewMode: 'insider-compressed',
            holdingCount: 1,
            pendingEventsCount: 0,
            retPct: 5,
            totalPnl: 50,
            quoteDay: '2026-01-04',
            quotableCount: 1,
            quotedCount: 1,
            holdings: [{ code: '2317', name: '鴻海', qty: 777, cost: 100, price: 150 }],
            notes: {},
          },
        ],
      })
      render(<OverviewPanel {...props} />)

      const grid = screen.getByTestId('overview-summary-metrics-grid').textContent || ''
      expect(grid).toContain('總損益')
      expect(grid).toContain('—')
      expect(grid).not.toContain('+250')

      const note = screen.getByTestId('overview-different-dates-note').textContent || ''
      expect(note).toBe('各組合的報價不是同一天（1/4、1/5），先不合計')
      expect(note).not.toContain('1/9')
      expect(note).not.toContain('2317')
      expect(note).not.toContain('777')
      expect(note).not.toContain('股')

      const coverage = screen.getByTestId('overview-quote-coverage').textContent || ''
      expect(coverage).not.toContain('截至 1/4')
      expect(coverage).not.toContain('截至 1/5')
    } finally {
      vi.useRealTimers()
    }
  })
})
