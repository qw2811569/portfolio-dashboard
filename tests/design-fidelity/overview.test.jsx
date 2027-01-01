// @vitest-environment jsdom

/**
 * Overview 後台總覽 顯示契約 lock tests.
 *
 * Authority:
 *   docs/design-handoff/2026-06-09設計交接檔/project/v2/OVERVIEW-PAGE-DESIGN-LOCK.md
 *   契約 4（持股價格回撤卡，PR-HPI-6 生效；HPI decision §1.1／§1.3／§4／§5、v32、v33）
 *   契約 5（總覽 headline 不做跨組合今日比較，#1099 PR-b 生效；
 *     docs/decisions/2026-10-01-overview-cross-portfolio-today-verdict-withheld.md）
 */

import { cleanup, render, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KpiCards } from '../../src/components/overview/KpiCards.jsx'
import { OverviewPanel } from '../../src/components/overview/OverviewPanel.jsx'
import { buildOverviewDashboardHeadline } from '../../src/lib/overviewCompare.js'

const DISCLOSURES = [
  'price_return_only',
  'excludes_dividends_cash_and_flows',
  'excludes_warrants',
  'previous_close_rebalance',
]

function payload(portfolioId, coverage = {}) {
  return {
    schemaVersion: 1,
    portfolioId,
    status: 'ready',
    reason: null,
    asOf: '2026-11-03',
    basis: 'price-return',
    index: {
      seriesId: 'a1b2c3d4e5f60718',
      observationDate: '2026-11-03',
      previousDate: '2026-11-02',
      level: 0.97,
      dailyReturnPct: -0.4,
      observationCount: 30,
      linkedReturnCount: 29,
      previousSeriesCount: 0,
    },
    drawdown: {
      status: 'ready',
      reason: null,
      drawdownPct: -8.04,
      currentDrawdownPct: -2.96,
      peakLevel: 1.05,
      troughLevel: 0.9656,
      peakDate: '2026-10-09',
      troughDate: '2026-10-21',
    },
    vsBenchmark: { status: 'unavailable', reason: 'insufficient_history' },
    coverage: {
      observationDate: '2026-11-03',
      heldCount: 6,
      eligibleCount: 5,
      pricedCount: 5,
      excludedCount: 1,
      excludedWarrantCount: 1,
      excluded: [{ code: '0000A', instrumentType: 'warrant', reason: 'not-eligible' }],
      ...coverage,
    },
    disclosures: [...DISCLOSURES],
  }
}

function ready(data) {
  return { status: 'ready', data, error: null, loading: false, retry: () => {} }
}

function renderCard(hpiState, portfolioId = 'me') {
  render(
    <KpiCards
      portfolios={[{ id: portfolioId, name: portfolioId, holdings: [] }]}
      holdingsPriceIndexState={hpiState}
    />
  )
  return document.querySelector('[data-kpi-label="持股價格回撤"]')
}

const lines = (card) => [...card.querySelectorAll('[data-kpi-line]')].map((n) => n.textContent)

beforeEach(() => {
  vi.spyOn(global, 'fetch').mockImplementation(async () => {
    throw new Error('Overview KPI cards must not fetch')
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Overview · DESIGN-LOCK 契約 4 · 持股價格回撤卡', () => {
  it.each([['me'], ['9990']])('portfolio %s ready: value, caption, full text in order', (id) => {
    const card = renderCard(ready(payload(id)), id)
    expect(within(card).getByText('-8.0%')).toBeInTheDocument()
    expect(card.querySelector('.as-of-label')?.textContent).toBe('截至 11/3')
    expect(lines(card)).toEqual([
      '高點 2026-10-09 → 低點 2026-10-21',
      '目前距高點 -3.0%',
      '只看持股價格',
      '不含股息、現金與入出金',
      '權證 1 檔不計入',
      '假設每日收盤後依當時持股換倉，不反映日內成交時點與成交價',
      '本段價格變動以前一交易日（2026-11-02）持有的 5／6 檔證券計算。',
    ])
  })

  it('only an index excluded: 權證 0 檔 and the coverage line still counts it as not included', () => {
    const card = renderCard(
      ready(
        payload('me', {
          excludedWarrantCount: 0,
          excluded: [{ code: 'IX0001', instrumentType: 'index', reason: 'not-eligible' }],
        })
      )
    )
    expect(lines(card)).toContain('權證 0 檔不計入')
    expect(lines(card).at(-1)).toBe(
      '本段價格變動以前一交易日（2026-11-02）持有的 5／6 檔證券計算。'
    )
  })

  it.each([
    ['head_missing', '暫不可用'],
    ['stale_pending', '暫停顯示'],
    ['storage_unavailable', '暫不可用'],
    ['portfolio_not_scoped', '不適用'],
    ['holdings_missing', '暫停顯示'],
  ])('unavailable %s → %s, neutral disabled, no percentage', (reason, value) => {
    const card = renderCard({
      status: 'unavailable',
      data: { status: 'unavailable', reason },
      error: null,
      loading: false,
      retry: () => {},
    })
    expect(within(card).getByText(value)).toBeInTheDocument()
    expect(card.getAttribute('aria-disabled')).toBe('true')
    expect(card.textContent).not.toMatch(/\d+\.\d%/)
    expect(card.textContent).not.toMatch(/資料更新中|尚未產出|資料未齊/)
  })

  it.each([0, 1, 2])('excludedWarrantCount %i is printed as given', (n) => {
    const card = renderCard(ready(payload('me', { excludedWarrantCount: n })))
    expect(lines(card)).toContain(`權證 ${n} 檔不計入`)
  })

  it('loading: — with aria-busy, no copy', () => {
    const card = renderCard({
      status: 'loading',
      data: null,
      error: null,
      loading: true,
      retry: () => {},
    })
    expect(within(card).getByText('—')).toBeInTheDocument()
    expect(card.getAttribute('aria-busy')).toBe('true')
    expect(lines(card)).toEqual([])
  })

  it('error: 暫不可用 with a retry action, not disabled', () => {
    const card = renderCard({
      status: 'error',
      data: null,
      error: new Error('x'),
      loading: false,
      retry: () => {},
    })
    expect(within(card).getByText('暫不可用')).toBeInTheDocument()
    expect(card.getAttribute('aria-disabled')).toBe('false')
    expect(within(card).getByRole('button', { name: '再試一次' })).toBeInTheDocument()
    expect(lines(card)).toEqual(['暫時讀不到持股價格指數。'])
  })

  it('insufficient_history (admission layer_unavailable) → 累積中, no countdown', () => {
    const data = payload('me')
    data.drawdown = { ...data.drawdown, status: 'unavailable', reason: 'insufficient_history' }
    const card = renderCard(ready(data))
    expect(within(card).getByText('累積中')).toBeInTheDocument()
    expect(lines(card)).toEqual(['這段持股價格記錄尚不足 7 筆、6 段連續變動，暫不計算。'])
    expect(card.textContent).not.toMatch(/\d+\s*\/\s*7/)
  })

  it.each([
    ['coverage_incomplete', (d) => (d.coverage.pricedCount = 4)],
    ['basis_mismatch', (d) => (d.basis = 'total-return')],
    ['asOf invalid', (d) => (d.asOf = '2026-02-30')],
    ['asOf missing', (d) => delete d.asOf],
    ['peakDate invalid', (d) => (d.drawdown.peakDate = '2026-13-01')],
    ['troughDate missing', (d) => (d.drawdown.troughDate = null)],
  ])('admission failure or bad field (%s) → 暫不可用, no percentage', (_label, mutate) => {
    const data = payload('me')
    mutate(data)
    const card = renderCard(ready(data))
    expect(within(card).getByText('暫不可用')).toBeInTheDocument()
    expect(lines(card)).toEqual(['目前無法確認這筆持股價格指數，暫停顯示。'])
    expect(card.textContent).not.toMatch(/\d+\.\d%/)
  })

  it.each([
    ['previousDate key missing', (d) => delete d.index.previousDate],
    ['previousDate not a real date', (d) => (d.index.previousDate = '2026-02-30')],
    ['index missing', (d) => (d.index = null)],
  ])('coverage line is dropped when %s (never treated as a seed)', (_label, mutate) => {
    const data = payload('me')
    mutate(data)
    const card = renderCard(ready(data))
    expect(within(card).getByText('-8.0%')).toBeInTheDocument()
    expect(lines(card).some((line) => line.includes('檔證券'))).toBe(false)
  })

  it('never renders the old 最大回撤 card and never fetches /api/portfolio-mdd', () => {
    renderCard(ready(payload('me')))
    expect(document.querySelector('[data-kpi-label="最大回撤"]')).toBeNull()
    expect(document.body.textContent).not.toMatch(/最大回撤|對比大盤/)
    expect(global.fetch).not.toHaveBeenCalled()
  })
})

describe('Overview · DESIGN-LOCK 契約 5 · 總覽 headline 不做跨組合今日比較', () => {
  // cross-portfolio verdicts, update promises and filler headlines the retired compare strip printed
  const VERDICT =
    /今天比|今天更穩|節奏接近|今日差距|還在更新|補齊後會自動切換|先擺一起看|跨組合節奏/
  const PENDING = [
    {
      id: 'p1',
      type: 'review',
      portfolioId: 'me',
      portfolioName: '我',
      code: '2330',
      title: '台積電法說會',
    },
    {
      id: 'p2',
      type: 'review',
      portfolioId: '9990',
      portfolioName: '示範乙',
      code: '2489',
      title: '瑞軒股東會',
    },
    {
      id: 'p3',
      type: 'review',
      portfolioId: 'me',
      portfolioName: '我',
      code: '2454',
      title: '聯發科除息',
    },
  ]
  // 3 pending events and 5 duplicates: distinct counts, so each branch shows a number the other cannot
  const DUPLICATES = ['2330', '2317', '2454', '2882', '0050'].map((code) => ({
    code,
    name: code,
    portfolios: ['me', '9990'],
  }))
  // the LOCK pins source, order and meaning, not wording: a standalone number plus the subject word
  const numberToken = (n) => new RegExp(`(?<![\\d.])${n}(?![\\d.])`, 'u')
  // both portfolios carry a today return, as the overview summaries do: the old strip compared them
  const PORTFOLIOS = [
    {
      id: 'me',
      name: '我',
      holdingCount: 1,
      todayRetPct: 0.72,
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      notes: {},
    },
    {
      id: '9990',
      name: '示範乙',
      holdingCount: 1,
      todayRetPct: 0.61,
      holdings: [{ code: '2489', name: '瑞軒', qty: 1, cost: 50, price: 45 }],
      notes: {},
    },
  ]

  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    })
  })

  // the headline comes from the real builder with the same inputs the composer passes it
  function renderOverview({
    portfolios = PORTFOLIOS,
    pendingItems = [],
    duplicateHoldings = [],
    ...rest
  } = {}) {
    const { container } = render(
      <OverviewPanel
        portfolioCount={portfolios.length}
        totalValue={portfolios.length ? 995 : 0}
        totalPnl={0}
        portfolios={portfolios}
        activePortfolioId="me"
        duplicateHoldings={duplicateHoldings}
        pendingItems={pendingItems}
        watchlistCount={0}
        missingTargetCount={0}
        dashboardHeadline={buildOverviewDashboardHeadline({
          pendingItemsCount: pendingItems.length,
          duplicateHoldingsCount: duplicateHoldings.length,
        })}
        onExit={() => {}}
        onSwitch={() => {}}
        {...rest}
      />
    )
    return {
      container,
      headline: container.querySelector('[data-testid="overview-dashboard-headline"]'),
    }
  }

  it('pending events come first: the headline states their count, and duplicates change nothing', () => {
    const eventsOnly = renderOverview({ pendingItems: PENDING }).headline?.textContent
    cleanup()
    const { container, headline } = renderOverview({
      pendingItems: PENDING,
      duplicateHoldings: DUPLICATES,
    })
    expect(headline).not.toBeNull()
    expect(headline.textContent).toMatch(numberToken(3))
    expect(headline.textContent).toMatch(/事件/u)
    expect(headline.textContent).not.toMatch(numberToken(5))
    expect(headline.textContent).toBe(eventsOnly)
    expect(container.textContent).not.toMatch(VERDICT)
  })

  it('duplicates alone: the headline states the duplicate count', () => {
    const { container, headline } = renderOverview({ duplicateHoldings: DUPLICATES })
    expect(headline).not.toBeNull()
    expect(headline.textContent).toMatch(numberToken(5))
    expect(headline.textContent).toMatch(/重複/u)
    expect(container.textContent).not.toMatch(VERDICT)
  })

  it('neither: no headline at all, the rest of the header stays', () => {
    const { container, headline } = renderOverview()
    expect(headline).toBeNull()
    expect(container.querySelector('[data-testid="overview-summary-metrics-grid"]')).not.toBeNull()
    expect(container.textContent).toContain('總資產')
    expect(container.textContent).not.toMatch(VERDICT)
  })

  it('a stale compare-strip prop from an old caller never reaches the DOM', () => {
    const { container, headline } = renderOverview({
      compareStrip: { insightText: '我 今天比 示範乙 快 +0.1pp', tone: 'watch' },
    })
    expect(headline).toBeNull()
    expect(container.textContent).not.toMatch(VERDICT)
  })

  it('empty-data branch keeps no headline even with pending events; the list still shows them', () => {
    const { container, headline } = renderOverview({ portfolios: [], pendingItems: PENDING })
    expect(container.querySelector('[data-testid="overview-empty-state"]')).not.toBeNull()
    expect(headline).toBeNull()
    expect(container.textContent).toContain('台積電法說會')
  })
})

describe('Overview · DESIGN-LOCK 契約 7 · 各組合報價日不同時說明原因', () => {
  it('shows — for 總損益 and real data dates next to the summary grid when portfolio quote days differ', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-09T15:00:00+08:00'))
    try {
      const { container } = render(
        <OverviewPanel
          portfolioCount={2}
          totalValue={100000}
          totalPnl={null}
          pnlReason="different-dates"
          quoteDates={['2026-01-04', '2026-01-05']}
          portfolios={[
            {
              id: 'me',
              name: '我',
              holdingCount: 1,
              totalPnl: 100,
              retPct: 5,
              quoteDay: '2026-01-05',
              quotableCount: 1,
              quotedCount: 1,
              holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 100, price: 200 }],
              notes: {},
            },
            {
              id: '9990',
              name: '示範乙',
              holdingCount: 1,
              totalPnl: 50,
              retPct: 10,
              quoteDay: '2026-01-04',
              quotableCount: 1,
              quotedCount: 1,
              holdings: [{ code: '2317', name: '鴻海', qty: 888, cost: 50, price: 100 }],
              notes: {},
            },
          ]}
          activePortfolioId="me"
          duplicateHoldings={[]}
          pendingItems={[]}
          watchlistCount={0}
          missingTargetCount={0}
          onExit={() => {}}
          onSwitch={() => {}}
        />
      )
      const grid = container.querySelector('[data-testid="overview-summary-metrics-grid"]')
      expect(grid?.textContent).toContain('總損益')
      expect(grid?.textContent).toContain('—')
      const note = container.querySelector('[data-testid="overview-different-dates-note"]')
      expect(note?.textContent).toBe('各組合的報價不是同一天（1/4、1/5），先不合計')
      expect(note?.textContent).not.toContain('1/9')
      expect(note?.textContent).not.toContain('2317')
      expect(note?.textContent).not.toContain('888')
    } finally {
      vi.useRealTimers()
    }
  })
})
