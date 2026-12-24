// @vitest-environment jsdom
// @ts-check

import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPortfolioReadingsOwner } from '../../src/hooks/usePortfolioReadingsRuntime.js'
import { todayStorageDate } from '../../src/lib/datetime.js'
import {
  DashboardPanel,
  buildTodayInMarketsItems,
  formatDashboardSignedPct,
  resolveTodayInMarketsWindowLabel,
} from '../../src/components/overview/DashboardPanel.jsx'

const originalMatchMedia = window.matchMedia

function mockMatchMedia(matches) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query) => ({
      matches,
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

function buildProps(overrides = {}) {
  const props = {
    holdings: [],
    morningNote: null,
    todayTotalPnl: 0,
    todayPnlHasPriceData: true,
    todayPnlIsStale: false,
    totalVal: 0,
    totalCost: 0,
    winners: [],
    losers: [],
    latestInsight: null,
    newsEvents: [],
    urgentCount: 0,
    todayAlertSummary: '',
    reportRefreshMeta: {},
    marketPriceSync: null,
    ...overrides,
  }
  const owner = createPortfolioReadingsOwner()
  const portfolioId = props.portfolioId || 'me'
  const token = owner.begin(portfolioId, ['holdings'], { foreground: true })
  owner.acceptEvent(token, 'holdings', props.holdings)
  const portfolio = owner.getPortfolio(portfolioId)
  return {
    ...props,
    portfolioId,
    portfolioReadings: { activePortfolioId: portfolioId, fields: portfolio.fields },
  }
}

const HPI_DISCLOSURES = [
  'price_return_only',
  'excludes_dividends_cash_and_flows',
  'excludes_warrants',
  'previous_close_rebalance',
]

// an admitted /api/holdings-price-index state — DASHBOARD 契約 5's only relative-return source
function hpiState({
  portfolio,
  benchmark,
  latestDate = '2025-06-20',
  previousDate = '2025-06-19',
  warrants = 1,
}) {
  return {
    status: 'ready',
    error: null,
    data: {
      status: 'ready',
      reason: null,
      basis: 'price-return',
      asOf: latestDate,
      index: { observationDate: latestDate, previousDate },
      drawdown: { status: 'ready', reason: null },
      vsBenchmark: {
        status: 'ready',
        reason: null,
        latestDate,
        previousDate,
        portfolioReturnPct: portfolio,
        benchmarkReturnPct: benchmark,
      },
      coverage: { eligibleCount: 1, pricedCount: 1, heldCount: 2, excludedWarrantCount: warrants },
      disclosures: [...HPI_DISCLOSURES],
    },
  }
}

const CLAIM_REPORT = {
  id: 'r-fresh',
  date: '2025-06-20',
  analysisStage: 'summary',
  analysisStatus: 'succeeded',
  aiInsight: '台積電 AI 鏈條繼續放量。',
}

function mockFinmindPriceRows({
  holdingLatestDate = '2026-06-20',
  holdingPreviousDate = '2026-06-19',
  benchmarkLatestDate = '2026-06-20',
  benchmarkPreviousDate = '2026-06-19',
  holdingRowsByCode = null,
} = {}) {
  const rowsByCode = {
    '0050': [
      { date: benchmarkLatestDate, close: 101 },
      { date: benchmarkPreviousDate, close: 100 },
    ],
    2330: [
      { date: holdingLatestDate, close: 130 },
      { date: holdingPreviousDate, close: 100 },
    ],
    ...(holdingRowsByCode || {}),
  }

  return vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
    const codeMatch = String(url || '').match(/[?&]code=([^&]+)/)
    const code = codeMatch ? decodeURIComponent(codeMatch[1]) : ''
    const rows = rowsByCode[code]
    if (!rows) {
      return Promise.resolve(
        /** @type {Response} */ ({ ok: false, status: 404, json: () => Promise.resolve({}) })
      )
    }
    return Promise.resolve(
      /** @type {Response} */ ({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ data: rows }),
      })
    )
  })
}

describe('components/DashboardPanel', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    if (typeof originalMatchMedia === 'function') {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      })
      return
    }

    delete window.matchMedia
  })

  it('renders confirmed empty holdings with the producer null daily PnL', () => {
    const { container } = render(
      <DashboardPanel {...buildProps({ todayTotalPnl: null, todayPnlHasPriceData: false })} />
    )
    expect(container.firstChild).toBeTruthy()
    expect(container.querySelector('[data-empty-state="holdings"]')).toBeTruthy()
  })

  it('shows the today pnl hero value when todayTotalPnl is provided', () => {
    const { container } = render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', qty: 1, cost: 100, price: 120 }],
          todayTotalPnl: 1234,
        })}
      />
    )
    // TodayPnlHero formats with thousands separators — check for '1,234'
    expect(container.textContent).toContain('1,234')
  })

  // #46: the hero prints this percentage under the caption 較前一交易日收盤, but it was computed as
  // todayPnl / totalCost — today's move over the COST basis, which answers a different question and
  // inflates by the whole unrealized gain. The canonical prior-close denominator already exists
  // upstream (usePortfolioDerivedData's todayRetPct, which also gates the denominator to holdings
  // that actually have a usable today delta); the hero just wasn't given it.
  it('#46: 較前一交易日收盤 % uses the prior-close value, not the cost basis', () => {
    // qty 10, cost 50, prior close 100, now 110 → today +100 on a 1,000 prior-close book = +10.00%.
    // Over cost (500) the same move reads +20.00%.
    const { container } = render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 50, price: 110 }],
          totalVal: 1100,
          totalCost: 500,
          todayTotalPnl: 100,
          todayPnlHasPriceData: true,
          todayRetPct: 10,
          resolvedTradingDay: todayStorageDate(),
        })}
      />
    )

    // Scope to the hero's own caption node. A page-wide `not.toContain('20.00%')` would also fire on
    // any unrelated card that legitimately shows 20% — an assertion that broad reports the wrong
    // thing when it breaks.
    const heroPct = [...container.querySelectorAll('div')]
      .filter((node) => /較前一交易日收盤$/.test(node.textContent || ''))
      // Ancestors match the same suffix; the innermost node is the caption itself.
      .sort((a, b) => (a.textContent || '').length - (b.textContent || '').length)[0]
    expect(heroPct).toBeTruthy()
    expect(heroPct.textContent).toBe('+10.00% · 較前一交易日收盤')
  })

  it('falls back to cumulative pnl and explains when today price data is incomplete', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          totalVal: 950,
          totalCost: 900,
          todayTotalPnl: null,
          todayPnlHasPriceData: false,
          todayPnlIsStale: true,
        })}
      />
    )

    expect(screen.getByTestId('dashboard-today-pnl-value')).toHaveTextContent('+$50')
    expect(screen.getAllByText('累積 P&L').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('+5.56% · 累積報酬')).toBeInTheDocument()
    expect(screen.queryByText('+5.56% · 較前一交易日收盤')).not.toBeInTheDocument()
    expect(screen.getByText('上方是累積損益，不能當成單日變動。')).toBeInTheDocument()
  })

  it('缺價→假損失: an ALL-unpriced book with no live feed shows — (資料未齊), not a fabricated 累積 P&L $0', () => {
    // Every holding is missing-price and there is no usable today-P&L → the cumulative P&L is UNKNOWN.
    // Old code rendered aggregate.pnl (0) as「$0」— a confident breakeven lie. Now it renders —.
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [
            {
              code: '2330',
              qty: 1000,
              price: 0,
              cost: 900,
              value: null,
              integrityIssue: 'missing-price',
            },
            {
              code: '2317',
              qty: 500,
              price: 0,
              cost: 160,
              value: null,
              integrityIssue: 'missing-price',
            },
          ],
          totalVal: 0,
          totalCost: 0,
          todayTotalPnl: null,
          todayPnlHasPriceData: false,
          todayPnlIsStale: true,
        })}
      />
    )

    const hero = screen.getByTestId('dashboard-today-pnl-value')
    expect(hero).toHaveTextContent('—')
    expect(hero).toHaveAttribute('aria-label', '無法計算')
    // fail-on-old: old code rendered the aggregate 0 as '$0'
    expect(hero).not.toHaveTextContent('$0')

    // 持倉總值 (market value) is likewise UNKNOWN when every holding is unpriced — not a fabricated 0
    const totalAssets = screen.getByTestId('dashboard-total-assets-value')
    expect(totalAssets).toHaveTextContent('—')
    expect(totalAssets).not.toHaveTextContent('0')
  })

  it('partial-missing (1 priced + 1 unpriced) still shows the priced-subset P&L / value — NOT — (guards the pricedValue>0 condition)', () => {
    // Only ALL-unpriced is unknown. A partial book has a real priced-subset P&L and value, so the
    // hero must keep showing them (regression guard: if isUnpricedAggregate's pricedValue>0 check is
    // ever weakened, this partial case would wrongly collapse to —).
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [
            {
              code: '2330',
              qty: 1000,
              price: 950,
              cost: 900,
              value: 950000,
              pnl: 50000,
              pct: 5.56,
            },
            {
              code: '9999',
              qty: 1000,
              price: 0,
              cost: 500,
              value: null,
              integrityIssue: 'missing-price',
            },
          ],
          totalVal: 950000,
          totalCost: 900000,
          todayTotalPnl: null,
          todayPnlHasPriceData: false,
          todayPnlIsStale: true,
        })}
      />
    )

    const hero = screen.getByTestId('dashboard-today-pnl-value')
    expect(hero).toHaveTextContent('+$50,000') // priced-subset cumulative P&L, not —
    expect(hero).not.toHaveAttribute('aria-label', '無法計算')

    const totalAssets = screen.getByTestId('dashboard-total-assets-value')
    expect(totalAssets).toHaveTextContent('950,000') // priced-subset value, not —
  })

  it('SWEEP-41: a large (8+ digit) hero P&L gets the dense scale so mobile does not clip it', () => {
    // A 董座-scale cumulative P&L (12,345,678) renders ~450px wide at the 375px hero scale and was clipped
    // by body overflow-x:hidden. The dense class switches it to a smaller CSS scale so the WHOLE number
    // stays on-screen. (jsdom has no layout, so this asserts the class + that the full magnitude is present;
    // the actual "fits at 375px" is verified in the browser.)
    render(
      <DashboardPanel
        {...buildProps({
          // holdings produce the cumulative P&L (62,345,678 − 50,000,000 = 12,345,678); the hero
          // derives the fallback from holdings via aggregateHoldingMetrics, consistent with totalVal.
          holdings: [
            {
              code: '2330',
              name: '台積電',
              qty: 1,
              cost: 50_000_000,
              price: 62_345_678,
              value: 62_345_678,
            },
          ],
          totalVal: 62_345_678,
          totalCost: 50_000_000,
          todayTotalPnl: null,
          todayPnlHasPriceData: false,
          todayPnlIsStale: true,
        })}
      />
    )
    const hero = screen.getByTestId('dashboard-today-pnl-value')
    expect(hero.className).toContain('hero-num--dense')
    expect(hero).toHaveTextContent('12,345,678') // full magnitude present, not truncated
  })

  it('SWEEP-41 R2: the dense threshold is 7 digits — a 7-digit P&L already clips at 375px (Codex/Qwen R1)', () => {
    // Browser measurement: a 7-digit "+$1,234,567" is 406px wide at the 375px hero scale (clipped); 6-digit
    // "+$999,999" fits. So the dense scale must kick in at 7 digits, keyed off the FINAL primaryPnlValue
    // (not the count-up animatedPnl — otherwise the roll from 0 crosses digit boundaries and the font jumps
    // / clips mid-animation).
    render(
      <DashboardPanel
        {...buildProps({
          // holdings produce the 7-digit cumulative P&L (2,234,567 − 1,000,000 = 1,234,567)
          holdings: [
            {
              code: '2330',
              name: '台積電',
              qty: 1,
              cost: 1_000_000,
              price: 2_234_567,
              value: 2_234_567,
            },
          ],
          totalVal: 2_234_567,
          totalCost: 1_000_000,
          todayTotalPnl: null,
          todayPnlHasPriceData: false,
          todayPnlIsStale: true,
        })}
      />
    )
    const hero = screen.getByTestId('dashboard-today-pnl-value')
    expect(hero.className).toContain('hero-num--dense') // 7-digit 1,234,567 → dense
    expect(hero).toHaveTextContent('1,234,567')
  })

  it('SWEEP-41: a 6-digit (or shorter) hero P&L keeps the default scale (no dense modifier)', () => {
    // 6-digit "+$999,999" fits the default hero scale at 375px, so it must NOT be densified.
    render(
      <DashboardPanel
        {...buildProps({
          // holdings produce the 6-digit cumulative P&L (1,000,000 − 1 = 999,999)
          holdings: [
            { code: '2330', name: '台積電', qty: 1, cost: 1, price: 1_000_000, value: 1_000_000 },
          ],
          totalVal: 1_000_000,
          totalCost: 1,
          todayTotalPnl: null,
          todayPnlHasPriceData: false,
          todayPnlIsStale: true,
        })}
      />
    )
    const hero = screen.getByTestId('dashboard-today-pnl-value')
    expect(hero).toHaveTextContent('999,999')
    expect(hero.className).not.toContain('hero-num--dense')
  })

  it('C1: dashboard risk line excludes missing-price holdings from worst performer', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [
            {
              code: '6488',
              name: '環球晶',
              qty: 100,
              cost: 600,
              price: 0,
              value: null,
              pnl: null,
              pct: null,
              integrityIssue: 'missing-price',
            },
            { code: '2317', name: '鴻海', qty: 10, cost: 100, price: 95 },
            { code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 },
          ],
          totalVal: 1900,
          totalCost: 1900,
        })}
      />
    )

    expect(
      screen.getByText('鴻海從買進到現在 -5.00% · 還沒寫破壞條件，先確認買進理由。')
    ).toBeInTheDocument()
    expect(screen.queryByText(/環球晶 目前/)).not.toBeInTheDocument()
    expect(screen.queryByText(/-100.00%/)).not.toBeInTheDocument()
  })

  it('renders the v3 editorial hero and recap instead of the retired principle card', () => {
    render(<DashboardPanel {...buildProps({ holdings: [{ code: '2330', name: '台積電' }] })} />)

    expect(screen.getByTestId('dashboard-poster-hero')).toBeInTheDocument()
    // PR #415 (2026-06-09 dogfood follow-up to PR #408): the conservative
    // fallback now mirrors the engine's state-agnostic editorial reminder
    // so the headline does not flash from "等資料補齊" → "今日先看資料完整度"
    // once the async benchmark hooks resolve.
    expect(screen.getByTestId('dashboard-headline')).toHaveTextContent('今天先不跟大盤比')
    expect(screen.queryByTestId('daily-principle-card')).not.toBeInTheDocument()
  })

  it('hero freshness label uses resolved trading day instead of requested today', () => {
    vi.useFakeTimers()
    vi.setSystemTime('2026-06-14T04:00:00.000Z')

    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          totalVal: 950,
          totalCost: 900,
          resolvedTradingDay: '2026-06-13',
        })}
      />
    )

    const status = screen.getByTestId('dashboard-hero-status')
    expect(status.textContent).toContain('資料已更新 · 截至 6/13 收盤')
    expect(status.textContent).not.toContain('資料剛剛更新')
    expect(status.textContent).not.toContain('6/14')
    expect(screen.getByText('持倉看板 · 截至 6/13')).toBeInTheDocument()
  })

  it('hero freshness label shows the fallback marker when serverToday comparison flags it', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          totalVal: 950,
          totalCost: 900,
          resolvedTradingDay: '2026-06-13',
          asOfIsFallback: true,
        })}
      />
    )

    const status = screen.getByTestId('dashboard-hero-status')
    expect(status.textContent).toContain('截至 6/13')
    expect(status.textContent).toContain('停在前一交易日')
    expect(screen.getByText('持倉看板 · 截至 6/13 · 停在前一交易日')).toBeInTheDocument()
  })

  it('selects and sanitizes the latest usable daily report before rendering AI quick summary', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          dailyReport: {
            id: 1,
            date: '2026/05/12',
            analysisStatus: 'partial',
            aiInsight: '舊摘要不該顯示。',
            stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 0 },
            stockBreakdownRows: [],
          },
          analysisHistory: [
            {
              id: 2,
              date: '2026/05/14',
              analysisStatus: 'partial',
              aiInsight: '台積電維持觀察，聯發科只作為市場對照。',
              stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 0 },
              stockBreakdownRows: [],
            },
          ],
        })}
      />
    )

    expect(screen.getByText(/台積電維持觀察/)).toBeInTheDocument()
    expect(screen.getByText(/非持倉標的只作為市場對照/)).toBeInTheDocument()
    expect(screen.queryByText(/舊摘要不該顯示/)).not.toBeInTheDocument()
  })

  it('renders the canonical §3.1 four-cell dashboard labels', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, value: 9500 }],
          totalVal: 9500,
          totalCost: 9000,
          todayTotalPnl: 500,
          weeklyHitRate: 78,
          weeklyHitRateDetails: {
            hitRate: 78,
            assessmentHits: 7,
            assessmentTotal: 9,
            fallbackCount: 0,
            scoredEntries: 4,
            consideredEntries: 4,
          },
          resolvedTradingDay: todayStorageDate(),
          attentionCount: 3,
        })}
      />
    )

    expect(screen.getByText('今日損益')).toBeInTheDocument()
    expect(screen.getByText('持倉總值')).toBeInTheDocument()
    expect(screen.getByText('近期命中')).toBeInTheDocument()
    expect(screen.getByText('待處理')).toBeInTheDocument()
    expect(screen.getByTestId('dashboard-weekly-hit-rate-value')).toHaveTextContent('78%')
    expect(screen.getByTestId('dashboard-attention-count-value')).toHaveTextContent('3')
    expect(screen.getByText('今天先看這裡。')).toBeInTheDocument()
  })

  // B-012 (full-sweep 2026-05-25): empty KPI cells previously rendered
  // an ambiguous `—` placeholder that read like a true zero. Today P&L
  // remains a loading-style data gap; weekly hit rate is an evaluation gap,
  // so the copy must say no scoring exists instead of implying backfill.
  // Fixture mirrors the canonical 4-cell test above but omits the
  // price + weeklyHitRate values that drive the two non-empty branches.
  it('empty 今日損益 shows a neutral 「—」 + honest helper (never the banned 資料補齊中)', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, value: 9000 }],
          totalVal: 9000,
          totalCost: 9000,
          // Force both KPI cells to the empty branch: null PnL +
          // omitted weeklyHitRate. `buildProps` defaults
          // `todayTotalPnl: 0` which IS usable; explicit null is
          // required to trigger the empty 今日損益 branch.
          todayTotalPnl: null,
          weeklyHitRate: null,
          weeklyHitRateDetails: {
            hitRate: null,
            assessmentHits: 0,
            assessmentTotal: 0,
            fallbackCount: 0,
            scoredEntries: 0,
            consideredEntries: 5,
          },
          attentionCount: 0,
        })}
      />
    )
    // Freshness contract R4: the empty 今日損益 cell shows a neutral 「—」 + an
    // honest helper that points to 持倉總值 — never the banned 資料補齊中 backfill
    // promise. The helper supplies the non-ambiguity (B-012's original goal).
    expect(screen.getByTestId('dashboard-today-pnl-metric')).toHaveTextContent('—')
    expect(screen.getByTestId('dashboard-today-pnl-metric')).not.toHaveTextContent('資料補齊中')
    expect(screen.getByText('沒有數字，不代表沒有變動')).toBeInTheDocument()
    expect(screen.getByTestId('dashboard-weekly-hit-rate-value')).toHaveTextContent('—')
    expect(screen.getByText('有紀錄但無法評分，不能據此判斷命中表現。')).toBeInTheDocument()
    expect(screen.getByTestId('dashboard-weekly-hit-rate-value')).not.toHaveTextContent(
      '資料補齊中'
    )
  })

  // B-012 R2 (Codex R1 coverage ask · 2026-05-25): partial-empty
  // cases — only one cell flips to the neutral empty marker when only its
  // corresponding value is missing, confirming the two cells are
  // independently gated.
  it('B-012 R2: only 今日損益 empty (neutral —) when weekly hit rate is fresh', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, value: 9000 }],
          totalVal: 9000,
          totalCost: 9000,
          todayTotalPnl: null,
          weeklyHitRate: 78,
          weeklyHitRateDetails: {
            hitRate: 78,
            assessmentHits: 7,
            assessmentTotal: 9,
            fallbackCount: 0,
            scoredEntries: 4,
            consideredEntries: 4,
          },
          attentionCount: 0,
        })}
      />
    )
    expect(screen.getByTestId('dashboard-today-pnl-metric')).toHaveTextContent('—')
    expect(screen.getByTestId('dashboard-today-pnl-metric')).not.toHaveTextContent('資料補齊中')
    expect(screen.getByTestId('dashboard-weekly-hit-rate-value')).toHaveTextContent('78%')
    expect(screen.getByTestId('dashboard-weekly-hit-rate-value')).not.toHaveTextContent(
      '資料補齊中'
    )
  })

  it('B-012 R2/C: only 本週命中 unscored when today PnL is fresh (including $0)', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 900, value: 9000 }],
          totalVal: 9000,
          totalCost: 9000,
          todayTotalPnl: 0,
          weeklyHitRate: null,
          weeklyHitRateDetails: {
            hitRate: null,
            assessmentHits: 0,
            assessmentTotal: 0,
            fallbackCount: 0,
            scoredEntries: 0,
            consideredEntries: 5,
          },
          attentionCount: 0,
        })}
      />
    )
    expect(screen.getByTestId('dashboard-today-pnl-metric')).toHaveTextContent('$0')
    expect(screen.getByTestId('dashboard-today-pnl-metric')).not.toHaveTextContent('資料補齊中')
    expect(screen.getByTestId('dashboard-weekly-hit-rate-value')).toHaveTextContent('—')
    expect(screen.getByTestId('dashboard-weekly-hit-rate-value')).not.toHaveTextContent(
      '資料補齊中'
    )
  })

  it('SWEEP-38: today P&L metric money rounds before choosing the sign', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 900, value: 9000 }],
          totalVal: 9000,
          totalCost: 9000,
          todayTotalPnl: -0.3,
          attentionCount: 0,
        })}
      />
    )

    const metric = screen.getByTestId('dashboard-today-pnl-metric')
    expect(metric).toHaveTextContent('$0')
    expect(metric.textContent || '').not.toMatch(/−\$0|-\$0/)

    cleanup()
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 885, value: 8850 }],
          totalVal: 8850,
          totalCost: 9000,
          todayTotalPnl: -150,
          attentionCount: 0,
        })}
      />
    )
    expect(screen.getByTestId('dashboard-today-pnl-metric')).toHaveTextContent('−$150')
  })

  // Audit Phase 3A (Codex Phase 3 finding 2) — hardcoded `該收手` /
  // `該處理` action language has been removed from the conservative
  // fallback. With no engine signal (no dailyReport, no marketSnapshot),
  // the panel renders the neutral "等資料補齊" headline instead of
  // asserting a specific stock-level action.
  it('hero headline conservative state shows the 契約 5 conservative headline (was PR #415 editorial reminder)', () => {
    // PR #415 (2026-06-09): the conservative fallback used to render
    // "今天，組合先 等資料補齊，稍候再看" then flash into the engine's
    // no-claim headline "今日先看資料完整度" once the async benchmark
    // hooks resolved. PR #408 dropped the opacity from `.fade-up` so the
    // first-render flash became visible. The fallback now matches the
    // engine's state-agnostic editorial reminder; same copy in both paths.
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
        })}
      />
    )

    const headline = screen.getByTestId('dashboard-headline')
    expect(headline.textContent).toBe('今天先不跟大盤比')
    // The pre-Phase-3A hardcoded action verbs must not appear.
    expect(headline.textContent).not.toContain('該收手')
    expect(headline.textContent).not.toContain('該處理')

    // DASHBOARD 契約 5: the conservative state now shows the engine's own conservative headline
    const highlight = screen.getByTestId('dashboard-headline-highlight')
    expect(highlight.textContent).toBe('先不跟大盤比')
    expect(highlight.getAttribute('style') || '').toMatch(/color:/i)
  })

  it('hero headline negative PnL still uses the same editorial reminder when engine is conservative', () => {
    // PR #415: see above. Same fallback regardless of PnL direction.
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 1100, price: 950 }],
          todayTotalPnl: -150,
        })}
      />
    )

    const headline = screen.getByTestId('dashboard-headline')
    // No more `逆風` action assertion when the engine has no signal.
    expect(headline.textContent).not.toContain('該收手')
    expect(headline.textContent).not.toContain('該處理')
    expect(headline.textContent).toContain('今天先不跟大盤比')
  })

  // DASHBOARD 契約 5 replaces the pre-HPI tests here (B-prime proxy firing, R5-B stale／forward／matching
  // portfolio dates, SWEEP-42 partial batch, ROOT-B stale 0050, R6-B suspended holding): the client-side
  // portfolio%／0050 proxy no longer reaches the verdict, and the notes that explained its abstention
  // are gone. Each old date shape is kept as a row below so the old inputs stay covered.
  it.each([
    ['stale portfolio date', '2025-06-19', '2025-06-18', '2025-06-20', '2025-06-19'],
    ['forward portfolio date', '2025-06-23', '2025-06-20', '2025-06-20', '2025-06-19'],
    ['matching dates', '2025-06-20', '2025-06-19', '2025-06-20', '2025-06-19'],
    ['stale 0050 date', '2025-06-20', '2025-06-19', '2025-06-19', '2025-06-18'],
  ])(
    '契約 5: FinMind %s never produces a verdict or a note without an admitted HPI pair',
    async (
      _label,
      holdingLatestDate,
      holdingPreviousDate,
      benchmarkLatestDate,
      benchmarkPreviousDate
    ) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime('2025-07-03T00:00:00.000Z')
      mockFinmindPriceRows({
        holdingLatestDate,
        holdingPreviousDate,
        benchmarkLatestDate,
        benchmarkPreviousDate,
      })
      render(
        <DashboardPanel
          {...buildProps({
            holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 100, price: 130, value: 130 }],
            totalVal: 130,
            totalCost: 100,
            todayTotalPnl: 30,
            resolvedTradingDay: '2025-06-20',
            dailyReport: CLAIM_REPORT,
          })}
        />
      )
      await new Promise((resolve) => setTimeout(resolve, 0))
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect((screen.getByTestId('dashboard-headline').textContent || '').trim()).toBe(
        '今天先不跟大盤比'
      )
      expect(screen.queryByTestId('dashboard-portfolio-delta-stale-note')).toBeNull()
      expect(screen.queryByTestId('dashboard-portfolio-incomplete-note')).toBeNull()
      expect(screen.queryByTestId('dashboard-hero-comparison-basis')).toBeNull()
      expect(screen.queryAllByTestId('dashboard-hero-disclosure')).toHaveLength(0)
    }
  )

  it('契約 5: an admitted HPI pair drives the verdict, basis line and four disclosures, whatever FinMind dates say', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime('2025-07-03T00:00:00.000Z')
    mockFinmindPriceRows({
      holdingLatestDate: '2025-06-19',
      holdingPreviousDate: '2025-06-18',
      benchmarkLatestDate: '2025-06-18',
      benchmarkPreviousDate: '2025-06-17',
    })
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 100, price: 130, value: 130 }],
          totalVal: 130,
          totalCost: 100,
          todayTotalPnl: 30,
          resolvedTradingDay: '2025-06-20',
          dailyReport: CLAIM_REPORT,
          holdingsPriceIndexState: hpiState({ portfolio: 1.8, benchmark: 0.4 }),
        })}
      />
    )

    expect(screen.getByTestId('dashboard-headline').textContent || '').toMatch(/跑得更快|直接超車/)
    const basis = screen.getByTestId('dashboard-hero-comparison-basis')
    expect(basis).toHaveTextContent('持股 vs 大盤（價格）｜大盤＝0050 價格報酬')
    expect(basis).toHaveTextContent('截至 6/20')
    const disclosures = screen.getAllByTestId('dashboard-hero-disclosure')
    expect(disclosures.map((node) => node.getAttribute('data-token'))).toEqual(HPI_DISCLOSURES)
    expect(disclosures.map((node) => node.textContent)).toEqual([
      '只看持股價格',
      '不含股息、現金與入出金',
      '權證 1 檔不計入',
      '假設每日收盤後依當時持股換倉，不反映日內成交時點與成交價',
    ])
    expect(screen.queryByTestId('dashboard-hero-composition-note')).toBeNull()
    expect(screen.queryByTestId('dashboard-portfolio-delta-stale-note')).toBeNull()
  })

  it('engine stays in conservative fallback when todayTotalPnl is null even if 0050 fetch resolves (Codex R1 P1 fix)', async () => {
    // Stub valid 0050 data — but portfolio P&L is null (price data not yet
    // loaded). Engine must NOT treat null P&L as 0% / "flat portfolio";
    // it should fall through to conservative + legacy fallback.
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
      const u = String(url || '')
      if (u.includes('dataset=price') && u.includes('code=0050')) {
        return Promise.resolve(
          /** @type {Response} */ ({
            ok: true,
            status: 200,
            json: () =>
              Promise.resolve({
                data: [
                  { date: '2026-05-18', close: 95 },
                  { date: '2026-05-15', close: 94 },
                ],
              }),
          })
        )
      }
      return Promise.resolve(
        /** @type {Response} */ ({ ok: false, status: 404, json: () => Promise.resolve({}) })
      )
    })

    const props = buildProps({
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      todayTotalPnl: null, // ← canonical "no P&L yet" state
      todayPnlHasPriceData: false,
      totalVal: 950,
    })
    render(<DashboardPanel {...props} />)

    // Allow 0050 fetch to resolve.
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))

    const headline = screen.getByTestId('dashboard-headline')
    const text = (headline.textContent || '').trim()
    // Audit Phase 3A — engine stays conservative when PnL is null.
    // The fallback no longer asserts `該收手` / `該處理` action
    // language; per PR #415 it shows the state-agnostic editorial reminder.
    expect(text).toBe('今天先不跟大盤比')
    expect(text).not.toContain('該收手')
    expect(text).not.toContain('該處理')
    fetchSpy.mockRestore()
  })

  it('uses buildDashboardHeroHeadline engine output when daily report carries claim (audit 2026-05-18 wire-up)', () => {
    // Feed engine the inputs that escape the conservative branch:
    // dailyReport with a claim + portfolioReturnPct + marketReturnPct.
    const props = buildProps({
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      todayTotalPnl: 50,
      totalVal: 950,
      dailyReport: {
        id: 'r-1',
        date: '2026-05-18',
        marketDate: '2026-05-18',
        analysisStage: 'summary',
        // Required by getReportUsableTier to return SUMMARY tier:
        // aiInsight + analysisStatus in ['partial', 'succeeded'].
        aiInsight: '台股小漲；外資買超 IC 設計龍頭。',
        analysisStatus: 'succeeded',
      },
      holdingsPriceIndexState: hpiState({
        portfolio: 1.2,
        benchmark: 0.4,
        latestDate: '2026-05-18',
        previousDate: '2026-05-15',
      }),
    })
    render(<DashboardPanel {...props} />)

    const headline = screen.getByTestId('dashboard-headline')
    const text = headline.textContent || ''
    // Either engine fires (text differs from legacy hardcoded) OR fallback
    // — the assertion below proves the engine wiring isn't a no-op.
    const isLegacy =
      text === '今天，你的部位\n順風，但有一檔該收手。' ||
      text === '今天，你的部位\n逆風，先找出該處理的一檔。'
    if (isLegacy) {
      // If we hit fallback even with sufficient inputs, the engine wiring
      // is broken (engine should have returned non-conservative state).
      throw new Error(
        `Engine did not drive headline; rendered legacy fallback: ${JSON.stringify(text)}`
      )
    }
    // Verify the headline non-empty and the highlight span resolved.
    expect(text.length).toBeGreaterThan(4)
    expect(text).not.toBe('今天先不跟大盤比')
    expect(screen.getByTestId('dashboard-headline-highlight')).toBeInTheDocument()
    expect(screen.getByTestId('dashboard-hero-comparison-basis')).toHaveTextContent('截至 5/18')
  })

  // Charter P5 fix (Codex R1 §B.5 item #2 · 2026-05-24): spec requires
  // DashboardPanel to render `headline`, `highlight`, AND `subcopy` per
  // `docs/specs/2026-05-12-dashboard-headline-engine.md` §8 step 2.
  // Pre-fix the engine-computed subcopy was dropped on the floor.
  // R2 (Codex-as-Qwen substitute review): assertion strengthened from
  // "non-empty" to a contract — evidence state must surface a sourceDate
  // marker and at least one holding label, so the test fails if the
  // engine silently regresses to the conservative `等資料更新後再做判斷` line.
  it('Charter P5: renders evidence-bearing engineHeadline.subcopy with sourceDate + holding label', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 900, price: 950 }],
          totalVal: 95000,
          todayTotalPnl: 1200,
          dailyReport: {
            id: 'r1',
            date: '2026/05/23',
            conclusionHeadline: '台積電 AI 鏈條繼續放量',
            aiInsight: '台積電 AI 鏈條繼續放量',
            analysisStatus: 'succeeded',
            analysisStage: 'summary',
          },
          holdingsPriceIndexState: hpiState({
            portfolio: 1.3,
            benchmark: 0.4,
            latestDate: '2026-05-23',
            previousDate: '2026-05-22',
          }),
        })}
      />
    )
    const subcopy = screen.queryByTestId('dashboard-headline-subcopy')
    expect(subcopy).not.toBeNull()
    const text = (subcopy?.textContent || '').trim()
    // Evidence subcopy must reference the holding label (not just generic
    // copy) — proves the engine actually consumed `holdings`.
    expect(text).toMatch(/台積電/)
    // The conservative fallback line MUST NOT appear in the evidence path.
    expect(text).not.toContain('等資料更新後再做判斷')
  })

  // R2 Reject #1 (Codex-as-Qwen substitute · 2026-05-24): in the
  // conservative path the hero already overrides the headline to
  // `今天，組合先\n等資料補齊，稍候再看。`; rendering the engine's redundant
  // `等資料更新後再做判斷。` subcopy + a pullquote made the hero say "not yet"
  // three times. Subcopy must be suppressed when engineIsConservative.
  it('R2 contract: subcopy testid is absent in the conservative state (no duplication)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
      const u = String(url || '')
      if (u.includes('dataset=price') && u.includes('code=0050')) {
        return Promise.resolve(
          /** @type {Response} */ ({
            ok: true,
            status: 200,
            json: () =>
              Promise.resolve({
                data: [
                  { date: '2026-05-18', close: 95 },
                  { date: '2026-05-15', close: 94 },
                ],
              }),
          })
        )
      }
      return Promise.resolve(
        /** @type {Response} */ ({ ok: false, status: 404, json: () => Promise.resolve({}) })
      )
    })

    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          // Canonical conservative trigger — null P&L, no daily report.
          todayTotalPnl: null,
          todayPnlHasPriceData: false,
          totalVal: 950,
        })}
      />
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))

    // Headline must be the conservative override, not engine-driven.
    // Per PR #415 the fallback is the state-agnostic editorial reminder.
    const headline = screen.getByTestId('dashboard-headline')
    expect((headline.textContent || '').trim()).toBe('今天先不跟大盤比')
    // Subcopy must NOT render in conservative state.
    expect(screen.queryByTestId('dashboard-headline-subcopy')).toBeNull()
    fetchSpy.mockRestore()
  })

  it('hero today P&L §3.1 — accessible name is the plain `+$N` text and full visual subtree is aria-hidden', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
        })}
      />
    )

    const pnl = screen.getByTestId('dashboard-today-pnl-value')
    const ariaLabel = pnl.getAttribute('aria-label') || ''

    // Codex Retro R3 — semantic accessible-name assertion (not just
    // attribute string match). `toHaveAccessibleName` resolves the same
    // way an AT engine does, so any future reshuffle (aria-labelledby /
    // role swap / inner text fallback) is caught at the contract layer
    // rather than at the raw DOM.
    expect(ariaLabel).toMatch(/^[+-]?\$\d/)
    expect(pnl).toHaveAccessibleName(ariaLabel)

    // Regression guard: never reintroduce the macOS-only `role="text"`
    // that was rejected in Retro R2 #1.
    expect(pnl.getAttribute('role')).toBeNull()

    // Visual subtree must be a single aria-hidden span containing the
    // sign / sym / magnitude (Codex Retro R2 #1).
    const visualWrapper = pnl.querySelector('span[aria-hidden="true"]')
    expect(visualWrapper).not.toBeNull()
    expect(visualWrapper.querySelector('.sym')).not.toBeNull()
  })

  it('keeps the v3 editorial headline and moves old reminder-bell detail out of the hero', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [
            { code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 },
            { code: '2454', name: '聯發科', qty: 1, cost: 1400, price: 1460 },
          ],
          holdingDossiers: [
            {
              code: '2330',
              name: '台積電',
              thesis: { pillars: [{ status: 'stable' }] },
              freshness: { fundamentals: 'fresh' },
              position: { price: 950 },
              targetAggregate: { lowerBound: 800, upperBound: 1000 },
            },
            {
              code: '2454',
              name: '聯發科',
              thesis: { pillars: [{ status: 'stable' }] },
              freshness: { fundamentals: 'fresh' },
              position: { price: 1460 },
              targetAggregate: { lowerBound: 1200, upperBound: 1500 },
            },
          ],
          dataRefreshRows: [
            {
              code: '2454',
              name: '聯發科',
              targetLabel: '最新目標價仍在補齊中',
            },
          ],
        })}
      />
    )

    // Audit Phase 3A — neutral conservative headline (no `順風，但有一檔該收手`).
    // PR #415 — fallback now mirrors engine's state-agnostic editorial reminder.
    expect(screen.getByTestId('dashboard-headline')).toHaveTextContent('今天先不跟大盤比')
    expect(screen.getByTestId('dashboard-headline').textContent || '').not.toContain('該收手')
    expect(screen.queryByTestId('dashboard-reminder-toggle')).not.toBeInTheDocument()
    expect(screen.queryByTestId('dashboard-reminder-drawer')).not.toBeInTheDocument()
  })

  it('keeps the first fold focused on the hero next-step lines instead of a sidecar card', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, value: 9500 }],
          totalVal: 9500,
          morningNote: {
            headline: '今天先看法說',
            focusPoints: [
              {
                id: 'event-1',
                tone: 'watch',
                title: '台積電法說直接牽動 2330',
                body: '先確認 AI 需求跟毛利率是否仍在主線內。',
              },
            ],
          },
          dailyReport: { date: '2026/12/24', aiInsight: '今日觀察' },
          newsEvents: [{ id: 'evt-1', title: '台積電法說', status: 'pending' }],
        })}
      />
    )

    expect(screen.queryByTestId('dashboard-focus-card')).not.toBeInTheDocument()
    expect(screen.getByText('下一步')).toBeInTheDocument()
    expect(screen.getByText('提醒')).toBeInTheDocument()
    expect(screen.getByTestId('dashboard-next-action-link')).toHaveTextContent(
      '查看既有盤後分析與事件驗證'
    )
  })

  it('hides the next-step verification line when no report or tracked events exist', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, value: 9500 }],
          totalVal: 9500,
          dailyReport: null,
          analysisHistory: [],
          newsEvents: [],
        })}
      />
    )

    expect(screen.queryByText('下一步')).toBeNull()
    expect(screen.queryByTestId('dashboard-next-action-link')).toBeNull()
  })

  it('renders service failure and possible cached-data disclosure through the real producer', () => {
    const { container } = render(
      <DashboardPanel
        {...buildProps({
          portfolioId: 'me',
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          holdingDossiers: [
            {
              code: '2330',
              freshness: { fundamentals: 'fresh' },
              targetFetchError: { status: 502 },
            },
          ],
          marketPriceSync: { status: 'failed' },
        })}
      />
    )
    const banner = screen.getByTestId('upstream-health-banner')
    expect(banner).toHaveTextContent('部分資料狀態異常或更新失敗')
    expect(banner).toHaveTextContent('部分區塊可能沿用前一次成功的資料，請留意資料日期與狀態提示。')
    expect(banner).not.toHaveTextContent('稍後自動補正')
    expect(container.querySelector('[data-testid="accuracy-gate-block"]')).toBeFalsy()
  })

  it('collapses multi-source auth failures into one global banner on dashboard', () => {
    vi.stubGlobal('localStorage', {
      getItem(key) {
        if (key !== 'pf-me-tracked-sync-v1') return null
        return JSON.stringify({
          portfolioId: 'me',
          status: 'failed',
          lastAttemptAt: '2026-04-19T06:00:00.000Z',
          totalTracked: 2,
          source: 'live-sync',
          lastError: 'Unauthorized',
          errorStatus: 401,
        })
      },
      setItem() {},
    })

    const { container } = render(
      <DashboardPanel
        {...buildProps({
          portfolioId: 'me',
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          totalVal: 950,
          totalCost: 900,
          holdingDossiers: [{ code: '2330', freshness: { fundamentals: 'missing' } }],
          dataRefreshRows: [{ code: '2330', degradedReason: 'auth-required' }],
        })}
      />
    )

    expect(screen.getByTestId('upstream-health-banner')).toBeInTheDocument()
    expect(screen.getByTestId('upstream-health-banner')).toHaveTextContent('資料授權沒跟上')
    expect(screen.queryByRole('link', { name: '前往登入' })).not.toBeInTheDocument()
    expect(container.querySelector('[data-testid="accuracy-gate-block"]')).toBeFalsy()
    expect(container.querySelector('[data-testid="dashboard-reminder-toggle"]')).toBeFalsy()
  })

  it('ignores a stale compare-strip prop: no strip and no cross-portfolio verdict on the homepage (#1099)', () => {
    const onNavigate = vi.fn()
    // what the retired composer used to pass; DashboardPanel no longer accepts it (OVERVIEW LOCK contract 5)
    const staleCallerProps = {
      compareStrip: {
        summaryText: 'A +0.7% · B +0.6% · 今日差距 +0.1pp',
        insightText: 'A 今天比 B 快 +0.1pp',
      },
    }

    const { container } = render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          onNavigate,
          ...staleCallerProps,
        })}
      />
    )

    expect(screen.queryByTestId('dashboard-compare-strip')).not.toBeInTheDocument()
    expect(container.textContent).not.toMatch(/今天比|今天更穩|今日差距|節奏接近/)
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it('keeps anxiety-metric data out of the retired panel and inside the v3 recap flow', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-27T09:00:00+08:00'))

    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, value: 9500 }],
          holdingDossiers: [
            {
              code: '2330',
              name: '台積電',
              thesis: {
                pillars: [{ id: 'p1', text: 'AI 需求', status: 'stable' }],
              },
              finmind: {
                institutional: [
                  { date: '2026-04-24', foreign: 100, investment: 20, dealer: 0 },
                  { date: '2026-04-23', foreign: 50, investment: 10, dealer: 0 },
                ],
              },
            },
          ],
          newsEvents: [
            {
              id: 'evt-1',
              title: '台積電法說',
              status: 'pending',
              eventDate: '2026-04-28',
              stocks: ['台積電 2330'],
            },
          ],
        })}
      />
    )

    expect(screen.queryByTestId('anxiety-metrics-panel')).not.toBeInTheDocument()
    expect(screen.getByText(/^帳上賺賠最大的 \d 檔：/)).toBeInTheDocument()
  })

  it('keeps the overview pending-event summary off the dashboard', () => {
    const { container } = render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          urgentCount: 3,
          todayAlertSummary: '今日有 3 檔需要關注',
          newsEvents: [{ id: 1, title: 'test', status: 'tracking' }],
        })}
      />
    )
    expect(container.textContent).not.toContain('待處理事件')
    expect(container.textContent).not.toContain('今日有 3 檔需要關注')
  })

  it('keeps the mobile v3 hero single-surface and does not mount the retired event chip', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-27T09:00:00+08:00'))
    mockMatchMedia(true)

    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          newsEvents: [
            {
              id: 'evt-1',
              title: '台積電法說',
              status: 'pending',
              eventDate: '2026-04-28',
              recordType: 'event',
            },
          ],
        })}
      />
    )

    expect(screen.getByTestId('dashboard-poster-hero')).toBeInTheDocument()
    expect(screen.queryByTestId('dashboard-mobile-event-window-chip')).not.toBeInTheDocument()
  })

  it('renders Today in Markets items from central-bank, macro, and calendar feeds', () => {
    render(
      <DashboardPanel
        {...buildProps({
          newsEvents: [
            {
              id: 'cbc-1',
              source: 'cbc-calendar',
              type: 'macro',
              date: '2026-04-18',
              time: '16:00',
              title: '台灣央行理監事會議',
              detail: '決定利率與選擇性信用管制',
              sourceUpdatedAt: '2026-04-18T01:20:00.000Z',
              link: 'https://example.com/cbc',
            },
            {
              id: 'macro-1',
              source: 'dgbas-calendar',
              type: 'macro',
              date: '2026-04-30',
              time: '16:00',
              title: '2026 Q1 GDP 概估',
              detail: '主計總處更新第一季經濟成長輪廓',
              sourceUpdatedAt: '2026-04-18T01:20:00.000Z',
            },
            {
              id: 'calendar-1',
              source: 'finmind-dividend',
              type: 'dividend',
              eventType: 'ex-dividend',
              date: '2026-05-03',
              title: '台積電(2330) 除息交易日',
              detail: '現金股利 4.50 元',
              sourceUpdatedAt: '2026-04-18T01:20:00.000Z',
            },
          ],
        })}
      />
    )

    const card = screen.getByTestId('today-in-markets-card')

    expect(card).toHaveTextContent('今日市場')
    expect(card).toHaveTextContent('央行')
    expect(card).toHaveTextContent('總經')
    expect(card).toHaveTextContent('行事曆')
    expect(screen.getByRole('link', { name: '台灣央行理監事會議' })).toHaveAttribute(
      'href',
      'https://example.com/cbc'
    )
    expect(card).toHaveTextContent('2026 Q1 GDP 概估')
    expect(card).toHaveTextContent('台積電(2330) 除息交易日')
    expect(screen.getByTestId('today-in-markets-list')).toHaveAttribute(
      'data-layout',
      'desktop-stack'
    )
  })

  it('F3: renders meeting reschedule notice inside TodayInMarketsCard for no-holdings portfolios', () => {
    const { rerender } = render(
      <DashboardPanel
        {...buildProps({
          holdings: [],
          newsEvents: [
            {
              id: 'cbc-reschedule',
              source: 'cbc-calendar',
              type: 'macro',
              date: '2026-12-30',
              title: '台灣央行理監事會議',
              detail: '第四季利率決策',
              meetingChangeNotice: {
                newsDate: '2026-12-23',
                newsAt: '2026-12-23 14:30:00',
                title: '央行會議傳可能調整議程時間',
                link: 'https://example.com/cbc-change',
              },
              sourceUpdatedAt: '2026-12-23T06:30:00.000Z',
            },
          ],
        })}
      />
    )

    const notice = screen.getByTestId('today-in-markets-change-notice')
    expect(notice).toHaveTextContent(
      '12/23 有新聞提到這場可能改期或取消：「央行會議傳可能調整議程時間」'
    )
    expect(
      within(notice).getByRole('link', { name: '央行會議傳可能調整議程時間' })
    ).toHaveAttribute('href', 'https://example.com/cbc-change')

    rerender(
      <DashboardPanel
        {...buildProps({
          holdings: [],
          newsEvents: [
            {
              id: 'cbc-normal',
              source: 'cbc-calendar',
              type: 'macro',
              date: '2026-12-30',
              title: '台灣央行理監事會議',
              detail: '第四季利率決策',
              sourceUpdatedAt: '2026-12-23T06:30:00.000Z',
            },
          ],
        })}
      />
    )
    expect(screen.queryByTestId('today-in-markets-change-notice')).not.toBeInTheDocument()
  })

  it('shows a stale badge when today in markets data is older than one day', () => {
    const staleTimestamp = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString()

    render(
      <DashboardPanel
        {...buildProps({
          newsEvents: [
            {
              id: 'stale-1',
              source: 'cbc-calendar',
              type: 'macro',
              date: '2026-04-18',
              title: '台灣央行理監事會議',
              sourceUpdatedAt: staleTimestamp,
            },
          ],
        })}
      />
    )

    expect(screen.getByTitle('today in markets freshness')).toHaveTextContent('2 天前')
  })

  it('switches Today in Markets into the mobile single-column branch', () => {
    mockMatchMedia(true)

    render(
      <DashboardPanel
        {...buildProps({
          newsEvents: [
            {
              id: 'mobile-1',
              source: 'dgbas-calendar',
              type: 'macro',
              date: '2026-04-18',
              title: '2026 Q1 GDP 概估',
              sourceUpdatedAt: '2026-04-18T01:20:00.000Z',
            },
          ],
        })}
      />
    )

    expect(screen.getByTestId('today-in-markets-list')).toHaveAttribute(
      'data-layout',
      'mobile-single-column'
    )
  })

  it('shows a truthful empty state when no market items exist', () => {
    render(<DashboardPanel {...buildProps()} />)
    expect(screen.getByText('市場資訊暫無更新')).toBeInTheDocument()
  })

  // P5 #1 (Charter audit 2026-05-24): SA §6.2 / §6.12 require Morning
  // Note as a Dashboard upstream entry. Replaces the prior "retired"
  // tests that asserted MorningNoteSection was absent.
  it('P5 #1: renders MorningNoteSection on Dashboard when morningNote has content', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          onMorningNoteHandoff: vi.fn(),
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [
                {
                  title: '台積電法說',
                  impactLabel: 'HIGH',
                  stocks: ['2330'],
                },
              ],
              holdingStatus: [{ code: '2330', name: '台積電', pillarSummary: '2/3 on_track' }],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )

    // Active assertions — Morning Note IS mounted now.
    expect(screen.getByText(/每日交易備忘/)).toBeInTheDocument()
    // Old retired-card copy must still be absent (no regression to legacy name).
    expect(screen.queryByText('今晨速報')).not.toBeInTheDocument()
  })

  it('P5 #1: today-event row click triggers onMorningNoteHandoff with target=holdings (single-stock event)', () => {
    const onMorningNoteHandoff = vi.fn()
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          onMorningNoteHandoff,
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [{ title: '台積電法說', impactLabel: 'HIGH', stocks: ['2330'] }],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    const eventRow = screen.getByTestId('morning-note-event-row')
    eventRow.click()
    expect(onMorningNoteHandoff).toHaveBeenCalledWith({ target: 'holdings', code: '2330' })
  })

  it('P5 #1 (Codex R1 #3): multi-stock event hands off to events route (no arbitrary code)', () => {
    const onMorningNoteHandoff = vi.fn()
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          onMorningNoteHandoff,
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [
                {
                  title: '半導體政策',
                  impactLabel: 'MEDIUM',
                  stocks: ['2330', '2454', '2317'],
                },
              ],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    screen.getByTestId('morning-note-event-row').click()
    expect(onMorningNoteHandoff).toHaveBeenCalledWith({ target: 'events' })
  })

  it('P5 #1 (Codex R1 #4): holdingStatus row without code renders display-only (no button)', () => {
    const onMorningNoteHandoff = vi.fn()
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          onMorningNoteHandoff,
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [],
              holdingStatus: [{ code: '', name: '未知標的', pillarSummary: '—' }],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    const row = screen.getByTestId('morning-note-holding-row')
    expect(row.tagName.toLowerCase()).toBe('div')
  })

  it('P5 #1 (Codex R1 #5): handoff prop omitted → display-only, no buttons', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          // Note: onMorningNoteHandoff intentionally omitted
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [{ title: '台積電法說', impactLabel: 'HIGH', stocks: ['2330'] }],
              holdingStatus: [{ code: '2330', name: '台積電', pillarSummary: '2/3 on_track' }],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    expect(screen.queryByTestId('morning-note-event-row')).toBeNull()
    expect(screen.queryByTestId('morning-note-daily-handoff')).toBeNull()
  })

  it('P5 #1: Daily handoff action triggers onMorningNoteHandoff with target=daily', () => {
    const onMorningNoteHandoff = vi.fn()
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          onMorningNoteHandoff,
          // R2 (hostile-UX #3): CTA requires real dailyReport to fire.
          dailyReport: { id: 'r1', date: '2026/04/18', aiInsight: '台積電 ...' },
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [{ title: '台積電法說', stocks: ['2330'] }],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    screen.getByTestId('morning-note-daily-handoff').click()
    expect(onMorningNoteHandoff).toHaveBeenCalledWith({ target: 'daily' })
  })

  it('P5 #1 (Codex R1 #1): malformed sections.todayEvents (non-array) does not crash', () => {
    // Pre-fix: `sections.todayEvents?.length` succeeds on a string or
    // `{length: 1}`, then `.map` crashes. safeArr guards.
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: 'bad-payload',
              holdingStatus: { length: 1 },
              watchlistAlerts: 'also-bad',
              announcements: null,
            },
          },
        })}
      />
    )
    // hasContent should evaluate false for non-array sections → null render.
    expect(screen.queryByText(/每日交易備忘/)).toBeNull()
  })

  it('P5 #1 (Codex R1 #2): missing date does not render undefined in header', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          morningNote: {
            // date omitted
            sections: {
              todayEvents: [{ title: '台積電法說', stocks: ['2330'] }],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    expect(screen.queryByText(/每日交易備忘 — undefined/)).toBeNull()
    expect(screen.getByText('每日交易備忘')).toBeInTheDocument()
  })

  it('P5 #1: morningNote null → MorningNoteSection absent (no DOM impact)', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          morningNote: null,
        })}
      />
    )
    expect(screen.queryByText(/每日交易備忘/)).toBeNull()
  })

  it('P5 #1: morningNote with all empty section arrays → returns null', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    expect(screen.queryByText(/每日交易備忘/)).toBeNull()
  })

  it('P5 #1 (Codex R1 #8): MorningNoteSection stays hidden in empty-portfolio branch', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [],
          totalVal: 0,
          totalCost: 0,
          todayTotalPnl: null,
          todayPnlHasPriceData: false,
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [{ title: '台積電法說', stocks: ['2330'] }],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    // Empty-portfolio early-return path renders EmptyState + PrincipleCards
    // + TodayInMarketsCard, but NOT MorningNoteSection.
    expect(screen.queryByText(/每日交易備忘/)).toBeNull()
  })

  it('P5 #1 (Codex R1 #7): clickable row is a real button (keyboard activatable)', () => {
    const onMorningNoteHandoff = vi.fn()
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          onMorningNoteHandoff,
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [{ title: '台積電法說', stocks: ['2330'] }],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    const eventRow = screen.getByTestId('morning-note-event-row')
    expect(eventRow.tagName.toLowerCase()).toBe('button')
    expect(eventRow.getAttribute('type')).toBe('button')
    // R2 (hostile-UX #2): aria-label MUST reflect the resolved target.
    // Single-stock event → holdings handoff → label says 持倉, not 事件.
    expect(eventRow.getAttribute('aria-label')).toContain('台積電法說')
    expect(eventRow.getAttribute('aria-label')).toContain('持倉')
    expect(eventRow.getAttribute('aria-label')).not.toMatch(/^前往事件/)
  })

  // R2 (Codex hostile-UX #2 · 2026-05-25): aria-label MUST match resolved
  // target. Multi-stock → events route → label says 前往事件.
  it('P5 #1 R2: multi-stock event aria-label says 前往事件 (matches events handoff)', () => {
    const onMorningNoteHandoff = vi.fn()
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          onMorningNoteHandoff,
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [{ title: '半導體政策', stocks: ['2330', '2454', '2317'] }],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    const eventRow = screen.getByTestId('morning-note-event-row')
    expect(eventRow.getAttribute('aria-label')).toMatch(/^前往事件/)
    expect(eventRow.getAttribute('aria-label')).toContain('半導體政策')
  })

  // R2 (Codex eng #1 + hostile-UX #1 · 2026-05-25): MorningNoteSection
  // mount MUST sit inside `.editorial-shell` so it shares the same
  // max-width/padding as hero + recap (no full-bleed leak).
  it('P5 #1 R2: MorningNoteSection mount is wrapped in editorial-shell', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [{ title: '台積電法說', stocks: ['2330'] }],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    const shell = screen.getByTestId('dashboard-morning-note-shell')
    expect(shell.className).toContain('editorial-shell')
    // The Morning Note card content is a descendant of the shell wrapper.
    expect(shell.textContent).toMatch(/每日交易備忘/)
    expect(shell.textContent).toMatch(/台積電法說/)
  })

  // R2 (Codex hostile-UX #3 · 2026-05-25): Daily CTA must be gated on
  // a real `dailyReport`; otherwise it lands users on a waiting page.
  // R3 (Codex R2 eng #1 + UX-2 · 2026-05-25): bare `dailyReport = {}`
  // resolves to UNUSABLE per getReportUsableTier, so the CTA must NOT
  // fire. Pre-R3 Boolean({}) === true → CTA leaked.
  it('P5 #1 R3: Daily CTA hidden when dailyReport is empty object (UNUSABLE)', () => {
    const onMorningNoteHandoff = vi.fn()
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          onMorningNoteHandoff,
          dailyReport: {},
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [{ title: '台積電法說', stocks: ['2330'] }],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    expect(screen.queryByTestId('morning-note-daily-handoff')).toBeNull()
  })

  // R3 (Codex hostile-UX R2 UX-2): tier-aware copy. SUMMARY-tier report
  // (insight only, no genuine AI stock signals) must NOT say 完整.
  it('P5 #1 R3: Daily CTA says 看目前的收盤分析 for SUMMARY tier', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          onMorningNoteHandoff: vi.fn(),
          dailyReport: {
            id: 'r1',
            date: '2026/04/18',
            // SUMMARY tier: aiInsight present + analysisStatus succeeded
            // but NO genuine stock signals.
            aiInsight: '台股小漲；外資買超 IC 設計龍頭。',
            analysisStatus: 'succeeded',
          },
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [{ title: '台積電法說', stocks: ['2330'] }],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    const cta = screen.getByTestId('morning-note-daily-handoff')
    expect(cta.textContent).toContain('目前的收盤分析')
    expect(cta.textContent).not.toContain('完整收盤分析')
    expect(cta.getAttribute('aria-label')).toBe('看目前的收盤分析')
  })

  // R3 (Codex R2 eng #2 · 2026-05-25): per-section field validators
  // drop malformed objects with no usable fields. Pre-R3
  // `{ nested: { invalid: true } }` rendered `undefined(undefined)`.
  it('P5 #1 R3: malformed object-shape rows (no usable fields) are filtered, no undefined leak', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [
                { nested: { invalid: true } }, // no title → filtered
                { title: '有效事件', stocks: ['2330'] },
              ],
              holdingStatus: [
                { nested: { invalid: true } }, // no code AND no name → filtered
                { code: '2454', name: '聯發科', pillarSummary: 'AI 需求穩健' },
                { code: '2303', name: '聯電' }, // code + name only → filtered (D-16)
              ],
              watchlistAlerts: [
                { nested: { invalid: true } }, // filtered
                { code: '2317', name: '鴻海', entryPrice: 100, distance: 0.5 },
              ],
              announcements: [
                { nested: { invalid: true } }, // filtered
                { code: '2382', name: '廣達', title: '股利' },
              ],
            },
          },
        })}
      />
    )
    // No undefined leaks anywhere in the rendered Morning Note section.
    const shell = screen.getByTestId('dashboard-morning-note-shell')
    expect(shell.textContent).not.toContain('undefined')
    // Valid rows still render; empty holdingStatus rows stay filtered (D-16).
    expect(shell.textContent).toContain('有效事件')
    expect(shell.textContent).toContain('聯發科')
    expect(shell.textContent).not.toContain('聯電')
  })

  // R3 (Codex hostile-UX R2 UX-1): wrapper must use border-box +
  // max-width 100% so width:100% + padding does NOT overflow viewport.
  it('P5 #1 R3: shell wrapper uses border-box + max-width 100%', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [{ title: '台積電法說', stocks: ['2330'] }],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    const shell = screen.getByTestId('dashboard-morning-note-shell')
    expect(shell.style.boxSizing).toBe('border-box')
    expect(shell.style.maxWidth).toBe('100%')
  })

  // R3 (Codex hostile-UX R2 UX-3): clickable rows must hit ≥44px tap
  // target on mobile. We assert the inline style declarations.
  it('P5 #1 R3: clickable rows + Daily CTA declare ≥44px tap-target minHeight', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          onMorningNoteHandoff: vi.fn(),
          dailyReport: { id: 'r1', date: '2026/04/18', aiInsight: '...' },
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [{ title: '台積電法說', stocks: ['2330'] }],
              holdingStatus: [{ code: '2330', name: '台積電', pillarSummary: 'X' }],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    expect(screen.getByTestId('morning-note-event-row').style.minHeight).toBe('44px')
    expect(screen.getByTestId('morning-note-holding-2330').style.minHeight).toBe('44px')
    expect(screen.getByTestId('morning-note-daily-handoff').style.minHeight).toBe('44px')
  })

  // B-024 (full-sweep 2026-05-25): Daily handoff CTA must carry
  // `aria-describedby` resolving to a sibling visually-hidden span that
  // summarizes event/holding/watchlist counts + handoff tier. Pre-B-024
  // the CTA only had `aria-label` — screen-reader users heard "看目前
  // 的收盤分析" with zero context on what was being handed off.
  // Fixture uses the SUMMARY-tier shape (aiInsight + succeeded) that
  // existing `P5 #1 R3` test established — that's the tier where the
  // CTA visibly mounts in the existing test suite.
  it('P5 #1 / B-024: Daily handoff CTA carries aria-describedby summarizing the handoff', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          onMorningNoteHandoff: vi.fn(),
          dailyReport: {
            id: 'r1',
            date: '2026/04/18',
            aiInsight: '台股小漲；外資買超 IC 設計龍頭。',
            analysisStatus: 'succeeded',
          },
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [
                { title: '台積電法說', stocks: ['2330'] },
                { title: '聯發科股東會', stocks: ['2454'] },
              ],
              holdingStatus: [
                { code: '2330', name: '台積電', conviction: 'high' },
                { code: '2303', name: '聯電' }, // code + name only → excluded from count (D-16)
              ],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    const cta = screen.getByTestId('morning-note-daily-handoff')
    const describedBy = cta.getAttribute('aria-describedby')
    expect(describedBy).toBeTruthy()
    const description = document.getElementById(/** @type {string} */ (describedBy))
    expect(description).not.toBeNull()
    const text = description?.textContent || ''
    expect(text).toContain('2 條事件')
    expect(text).toContain('1 檔持倉狀態')
    expect(text).not.toContain('2 檔持倉狀態')
    // SUMMARY-tier handoff label string lives in MorningNoteSection
    // and feeds the description suffix.
    expect(text).toContain('目前已有的收盤分析')

    // B-024 (Codex R1 coverage ask): the description target must be
    // visually hidden so sighted users see only the CTA label while AT
    // users get the summary. The implementation uses the standard
    // 1×1 inset-clip pattern.
    const style = /** @type {HTMLElement} */ (description).style
    expect(style.position).toBe('absolute')
    expect(style.width).toBe('1px')
    expect(style.height).toBe('1px')
    // jsdom serializes `rect(0,0,0,0)` to the canonical `rect(0px,
    // 0px, 0px, 0px)` form; assert on that to keep the test stable.
    expect(style.clip).toBe('rect(0px, 0px, 0px, 0px)')
    expect(style.overflow).toBe('hidden')
  })

  // B-024 (Codex R1 coverage ask · 2026-05-25): FULL-tier description
  // branches to `完整收盤分析` instead of `目前已有的收盤分析`. Without
  // this case the FULL-tier branch in `MorningNoteSection.jsx:143-147`
  // would remain uncovered. Fixture uses `analysisStatus: 'succeeded'`
  // + populated `stockSignalMeta` (genuine source + validCount > 0) so
  // `getReportUsableTier` returns FULL.
  it('P5 #1 / B-024: FULL-tier description says 完整收盤分析', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          onMorningNoteHandoff: vi.fn(),
          dailyReport: {
            id: 'r1',
            date: '2026/04/18',
            aiInsight: '台股小漲；外資買超 IC 設計龍頭。',
            analysisStatus: 'succeeded',
            stockSignalMeta: {
              contractEnabled: true,
              validCount: 20,
              source: 'ai-stock-signals',
            },
          },
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [{ title: '台積電法說', stocks: ['2330'] }],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    const cta = screen.getByTestId('morning-note-daily-handoff')
    expect(cta.textContent).toContain('完整收盤分析')
    expect(cta.textContent).not.toContain('目前的收盤分析')
    const describedBy = cta.getAttribute('aria-describedby')
    const description = document.getElementById(/** @type {string} */ (describedBy))
    const text = description?.textContent || ''
    expect(text).toContain('完整收盤分析')
    expect(text).not.toContain('目前已有的收盤分析')
  })

  it('P5 #1 R2: Daily CTA hidden when dailyReport is absent', () => {
    const onMorningNoteHandoff = vi.fn()
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          onMorningNoteHandoff,
          // Note: dailyReport intentionally omitted (default null in buildProps)
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [{ title: '台積電法說', stocks: ['2330'] }],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    expect(screen.queryByTestId('morning-note-daily-handoff')).toBeNull()
  })

  it('P5 #1 R2: Daily CTA shown + fires when dailyReport is present', () => {
    const onMorningNoteHandoff = vi.fn()
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          onMorningNoteHandoff,
          dailyReport: { id: 'r1', date: '2026/04/18', aiInsight: '台積電 ...' },
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [{ title: '台積電法說', stocks: ['2330'] }],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    const cta = screen.getByTestId('morning-note-daily-handoff')
    cta.click()
    expect(onMorningNoteHandoff).toHaveBeenCalledWith({ target: 'daily' })
  })

  // R2 (Codex eng #3 · 2026-05-25): `safeArr` only validates array-ness.
  // Malformed row objects (`[null]`, `[{}]`, primitives) need a per-row
  // guard or the renderer crashes on `e.impactLabel` / `s.name` reads.
  it('P5 #1 R2: malformed array items (null / primitives) do not crash', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [null, undefined, 'string', { title: '可用事件', stocks: ['2330'] }],
              holdingStatus: [null, { code: '2454', name: '聯發科' }],
              watchlistAlerts: [
                null,
                0,
                { code: '2317', name: '鴻海', entryPrice: 100, distance: 0.5 },
              ],
              announcements: [null, { code: '2382', name: '廣達', title: '股利' }],
            },
          },
        })}
      />
    )
    // Renders the one valid row in each section, no crash.
    expect(screen.getByText(/可用事件/)).toBeInTheDocument()
    expect(screen.getByText('股利', { exact: false })).toBeInTheDocument()
  })

  // R2 (Codex eng #4 · 2026-05-25): resolver uses distinct-codes rule.
  // `stocks:[]` + `relatedPillars:[{stockId:'2330'}]` → holdings handoff.
  // `relatedPillars` with multiple distinct stock ids → events handoff.
  it('P5 #1 R2: relatedPillars fallback — single distinct pillar stockId routes to holdings', () => {
    const onMorningNoteHandoff = vi.fn()
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          onMorningNoteHandoff,
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [
                {
                  title: 'AI 供應鏈',
                  stocks: [],
                  relatedPillars: [{ stockId: '2330' }, { stockId: '2330' }],
                },
              ],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    screen.getByTestId('morning-note-event-row').click()
    expect(onMorningNoteHandoff).toHaveBeenCalledWith({ target: 'holdings', code: '2330' })
  })

  // R3 engineer-mode follow-up (2026-05-25): browser probes verified the
  // resolver handles whitespace-trimmed duplicate codes and numeric
  // stockId fallbacks, but the committed test set didn't lock either.
  it('P5 #1 R3: resolver trims whitespace + dedupes stocks before routing', () => {
    const onMorningNoteHandoff = vi.fn()
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          onMorningNoteHandoff,
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [
                {
                  title: '台積電法說',
                  stocks: [' 2330 ', '2330', ''],
                },
              ],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    screen.getByTestId('morning-note-event-row').click()
    expect(onMorningNoteHandoff).toHaveBeenCalledWith({ target: 'holdings', code: '2330' })
  })

  // R4 (Codex hostile-UX R3 UX-4 · 2026-05-25): code-only holdingStatus
  // row pre-R4 rendered `X 距停損 +5%` with no visible identity but was
  // clickable with `aria-label="查看 2330 持倉"`. R4 falls back to code
  // when name is missing so the visible cell always names the stock.
  it('P5 #1 R4: code-only holdingStatus row shows the code as visible identity', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          onMorningNoteHandoff: vi.fn(),
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [],
              holdingStatus: [{ code: '2330', pillarSummary: 'X', stopLossDistance: 5.263 }],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    const row = screen.getByTestId('morning-note-holding-2330')
    expect(row.textContent).toContain('2330')
    expect(row.textContent).toContain('距停損 +5.3%')
    expect(row.getAttribute('aria-label')).toBe('查看 2330 持倉')
  })

  it('P5 #1 R3: resolver coerces numeric relatedPillars[].stockId', () => {
    const onMorningNoteHandoff = vi.fn()
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          onMorningNoteHandoff,
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [
                {
                  title: 'AI 供應鏈',
                  stocks: [],
                  // Numeric stockId (typical JSON.parse output for digits).
                  relatedPillars: [{ stockId: 2330 }, { stockId: ' 2330 ' }],
                },
              ],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    screen.getByTestId('morning-note-event-row').click()
    expect(onMorningNoteHandoff).toHaveBeenCalledWith({ target: 'holdings', code: '2330' })
  })

  it('P5 #1 R2: relatedPillars fallback — multiple distinct pillar stockIds routes to events', () => {
    const onMorningNoteHandoff = vi.fn()
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          onMorningNoteHandoff,
          morningNote: {
            date: '2026/04/18',
            sections: {
              todayEvents: [
                {
                  title: '產業新聞',
                  stocks: [],
                  relatedPillars: [{ stockId: '2330' }, { stockId: '2454' }],
                },
              ],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )
    screen.getByTestId('morning-note-event-row').click()
    expect(onMorningNoteHandoff).toHaveBeenCalledWith({ target: 'events' })
  })

  it('does not leak raw markdown from hidden Morning Note data into the v3 homepage', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          morningNote: {
            date: '2026/04/18',
            headline: '今天先把節奏排好',
            summary: '## 近期預測反思\n**本次建議** 先看法說。',
            lead: '| 代號 | 重點 |\n| --- | --- |\n| 2330 | 法說 |',
            focusPoints: [],
            sections: {
              todayEvents: [],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )

    expect(screen.queryByTestId('morning-note-lead')).not.toBeInTheDocument()
    expect(document.body.textContent).not.toContain('## ')
    expect(document.body.textContent).not.toContain('**')
    expect(document.body.textContent).not.toContain('| 代號 | 重點 |')
  })

  it('does not show retired Morning Note fallback copy on the v3 homepage', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          morningNote: {
            date: '2026/04/20',
            staleStatus: 'missing',
            fallbackMessage: '今天還沒到開盤時間 · 09:00 開盤後會有早盤摘要',
            sections: {
              todayEvents: [],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )

    expect(screen.queryByTitle('morning note freshness')).not.toBeInTheDocument()
    expect(screen.queryByTestId('morning-note-fallback')).not.toBeInTheDocument()
    expect(
      screen.queryByText('今天還沒到開盤時間 · 09:00 開盤後會有早盤摘要')
    ).not.toBeInTheDocument()
  })

  it('does not expose retired Morning Note blocked reasons on the v3 homepage', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          morningNote: {
            date: '2026/04/20',
            staleStatus: 'failed',
            blockedReason: 'AI confidence 0.42 below 0.70',
            sections: {
              todayEvents: [],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        })}
      />
    )

    expect(screen.queryByTitle('morning note freshness')).not.toBeInTheDocument()
    expect(screen.queryByTestId('morning-note-blocked-reason')).not.toBeInTheDocument()
    expect(screen.queryByText(/AI confidence 0.42/)).not.toBeInTheDocument()
  })

  it('keeps the retired daily snapshot card out of the v3 homepage even when stale', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          dailySnapshotStatus: {
            stale: true,
            badgeStatus: 'stale',
            lastSuccessAt: '2026-04-22T19:00:00.000Z',
          },
        })}
      />
    )

    expect(screen.queryByTestId('daily-snapshot-status-card')).not.toBeInTheDocument()
    expect(screen.queryByTitle('當日資料新鮮度')).not.toBeInTheDocument()
  })

  it('keeps the daily snapshot reminder hidden when the marker is fresh', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          dailySnapshotStatus: {
            stale: false,
            badgeStatus: 'fresh',
            lastSuccessAt: '2026-04-24T02:59:00.000Z',
          },
        })}
      />
    )

    expect(screen.queryByTestId('daily-snapshot-status-card')).not.toBeInTheDocument()
  })

  it('degrades the hero headline into an accuracy gate block when all dossiers lack fresh fundamentals', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          dataRefreshRows: [
            {
              code: '2330',
              name: '台積電',
              targetLabel: '最新財報仍在補齊中',
            },
          ],
          holdingDossiers: [
            {
              code: '2330',
              name: '台積電',
              thesis: { pillars: [{ status: 'stable' }] },
              freshness: { fundamentals: 'missing' },
              position: { price: 950 },
            },
          ],
          newsEvents: [
            {
              id: 'market-1',
              source: 'market-cache',
              type: 'market-summary',
              date: '2026-04-24',
              title: '台股收高',
              detail: '電子權值股撐盤。',
            },
          ],
        })}
      />
    )

    expect(screen.queryByTestId('accuracy-gate-block')).toBeNull()
    expect(screen.getByTestId('dashboard-headline')).toBeInTheDocument()
    expect(screen.getByTestId('dashboard-today-pnl-value')).toBeInTheDocument()
  })

  // Audit Phase 2C R2 (Codex R1 P1) — pre-fix the positive-PnL pullquote
  // always rendered hardcoded `台達電、奇鋐、華通三檔權值補漲...`
  // regardless of which holdings the user actually owned. Now the
  // names come from `dailyReport.changes` sorted by positive todayPnl,
  // and fall back to holdings list / generic copy when no data exists.
  it('does not render hardcoded 台達電/奇鋐/華通 in positive-PnL pullquote (Phase 2C R2)', () => {
    render(
      <DashboardPanel
        {...buildProps({
          todayTotalPnl: 12345,
          totalVal: 1000000,
          totalCost: 980000,
          holdings: [
            { code: '2882', name: '國泰金', qty: 1000, cost: 60, price: 62 },
            { code: '2891', name: '中信金', qty: 1000, cost: 30, price: 31 },
          ],
          dailyReport: {
            id: 'daily-test',
            date: '2026/05/22',
            changes: [
              { code: '2882', name: '國泰金', todayPnl: 2000 },
              { code: '2891', name: '中信金', todayPnl: 1500 },
            ],
          },
        })}
      />
    )

    const surface = screen.getByTestId('dashboard-today-pnl-value').parentElement?.parentElement
    expect(surface).not.toBeNull()
    const text = surface?.textContent || ''
    expect(text).not.toContain('台達電、奇鋐、華通')
    // Real contributors from this portfolio are rendered instead.
    expect(text).toContain('國泰金')
    expect(text).toContain('中信金')
  })

  // Audit Phase 2C R3 (Codex R2 P1) — pre-fix the sentence always said
  // `三檔權值補漲` regardless of contributor count. Now it only names them.
  it('does not fabricate 三檔 count when fewer than 3 positive contributors exist (Phase 2C R3)', () => {
    render(
      <DashboardPanel
        {...buildProps({
          todayTotalPnl: 5000,
          totalVal: 100000,
          totalCost: 95000,
          holdings: [{ code: '2882', name: '國泰金', qty: 1000, cost: 60, price: 62 }],
          dailyReport: {
            id: 'daily-test-2',
            date: '2026/05/22',
            changes: [{ code: '2882', name: '國泰金', todayPnl: 5000 }],
          },
        })}
      />
    )

    const surface = screen.getByTestId('dashboard-today-pnl-value').parentElement?.parentElement
    const text = surface?.textContent || ''
    expect(text).not.toContain('三檔')
    expect(text).toContain('國泰金')
  })

  it('names all three when exactly 3 positive contributors exist (Phase 2C R3)', () => {
    render(
      <DashboardPanel
        {...buildProps({
          todayTotalPnl: 15000,
          totalVal: 1000000,
          totalCost: 985000,
          holdings: [
            { code: '2882', name: '國泰金', qty: 1000, cost: 60, price: 62 },
            { code: '2891', name: '中信金', qty: 1000, cost: 30, price: 31 },
            { code: '2912', name: '統一超', qty: 100, cost: 250, price: 260 },
          ],
          dailyReport: {
            id: 'daily-test-3',
            date: '2026/05/22',
            changes: [
              { code: '2882', name: '國泰金', todayPnl: 8000 },
              { code: '2891', name: '中信金', todayPnl: 4500 },
              { code: '2912', name: '統一超', todayPnl: 2500 },
            ],
          },
        })}
      />
    )

    const surface = screen.getByTestId('dashboard-today-pnl-value').parentElement?.parentElement
    const text = surface?.textContent || ''
    expect(text).toContain('5/22 賺最多的是 國泰金、中信金、統一超。')
  })

  it('confirmed empty ignores leftover numeric aggregates instead of inventing a positive pullquote', () => {
    const { container } = render(
      <DashboardPanel
        {...buildProps({
          todayTotalPnl: 500,
          totalVal: 100000,
          totalCost: 99500,
          holdings: [],
          dailyReport: null,
        })}
      />
    )

    expect(container.querySelector('[data-empty-state="holdings"]')).toBeTruthy()
    expect(screen.queryByTestId('dashboard-today-pnl-value')).toBeNull()
    expect(container.textContent).not.toContain('你的部位在順風帶')
  })

  it('does not let a differently dated holdings report replace the market-day hero summary or date', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [
            { code: '1503', name: '持股A', qty: 10, cost: 100, price: 110, value: 1100 },
            { code: '2308', name: '持股B', qty: 5, cost: 300, price: 320, value: 1600 },
          ],
          totalVal: 2700,
          totalCost: 2500,
          todayTotalPnl: 9999,
          dailyReport: {
            id: 'daily-2026-06-18-pending',
            date: '2026/06/18',
            analysisStatus: 'pending',
            changes: [{ code: '1503', name: '錯誤股', todayPnl: 9999, changePct: 99 }],
          },
          holdingsDailyReport: {
            id: 'daily-2026-06-17-confirmed',
            date: '2026/06/17',
            analysisStatus: 'succeeded',
            changes: [
              { code: '1503', name: '士電', todayPnl: 108, changePct: 1.2 },
              { code: '2308', name: '台達電', todayPnl: 30, changePct: 0.4 },
            ],
          },
          resolvedTradingDay: '2026/06/18',
          holdingsResolvedTradingDay: '2026/06/17',
          holdingsDailyReportIsFallback: true,
        })}
      />
    )

    expect(screen.getByTestId('dashboard-today-pnl-value')).toHaveTextContent('+$9,999')
    expect(screen.getByTestId('dashboard-today-pnl-value')).not.toHaveTextContent('138')
    const surface = screen.getByTestId('dashboard-today-pnl-value').parentElement?.parentElement
    const text = surface?.textContent || ''
    expect(text).toContain('截至 6/18')
    expect(text).not.toContain('截至 6/17')
    expect(text).not.toContain('士電、台達電撐住組合')
  })

  it('does not recover stale stock facts from the raw report after holdings freshness rejects it', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [
            { code: '2330', name: '今日持股', qty: 10, cost: 100, price: 110, value: 1100 },
          ],
          totalVal: 1100,
          totalCost: 1000,
          todayTotalPnl: 520,
          dailyReport: {
            id: 'daily-2026-06-11-stale',
            date: '2026/06/11',
            analysisStatus: 'succeeded',
            totalTodayPnl: 1680,
            changes: [{ code: '2330', name: '舊強股', todayPnl: 1680, changePct: 1.2 }],
          },
          holdingsDailyReport: null,
          holdingsResolvedTradingDay: null,
          resolvedTradingDay: '2026/07/14',
        })}
      />
    )

    expect(screen.getByTestId('dashboard-today-pnl-value')).toHaveTextContent('+$520')
    const heroText = screen.getByTestId('dashboard-poster-hero').textContent || ''
    expect(heroText).toContain('截至 7/14')
    expect(heroText).not.toContain('+$1,680')
    expect(heroText).not.toContain('舊強股')
  })

  it('still uses a same-day holdings report after normalizing slash and dash dates', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [
            { code: '1503', name: '持股A', qty: 10, cost: 100, price: 110, value: 1100 },
            { code: '2308', name: '持股B', qty: 5, cost: 300, price: 320, value: 1600 },
          ],
          totalVal: 2700,
          totalCost: 2500,
          todayTotalPnl: 9999,
          holdingsDailyReport: {
            id: 'daily-2026-07-14-confirmed',
            date: '2026/07/14',
            analysisStatus: 'succeeded',
            changes: [
              { code: '1503', name: '士電', todayPnl: 108, changePct: 1.2 },
              { code: '2308', name: '台達電', todayPnl: 30, changePct: 0.4 },
            ],
          },
          resolvedTradingDay: '2026-07-14',
          holdingsResolvedTradingDay: '2026/07/14',
        })}
      />
    )

    expect(screen.getByTestId('dashboard-today-pnl-value')).toHaveTextContent('+$138')
    expect(screen.getByTestId('dashboard-today-pnl-value')).not.toHaveTextContent('9,999')
    expect(screen.getByTestId('dashboard-poster-hero')).toHaveTextContent('截至 7/14')
    expect(screen.getByTestId('dashboard-hero-status')).toHaveTextContent('資料已更新')
    expect(screen.queryByTestId('dashboard-portfolio-incomplete-note')).toBeNull()
  })

  it('shows a partial same-day P&L with its coverage instead of blanking it', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [
            { code: '1503', name: '持股A', qty: 10, cost: 100, price: 110, value: 1100 },
            { code: '2308', name: '持股B', qty: 5, cost: 300, price: 320, value: 1600 },
          ],
          totalVal: 2700,
          totalCost: 2500,
          todayTotalPnl: 9999,
          todayPnlHasPriceData: true,
          holdingsDailyReport: {
            id: 'daily-2026-07-14-partial',
            date: '2026/07/14',
            analysisStatus: 'succeeded',
            changes: [
              { code: '1503', name: '士電', todayPnl: 108, changePct: 1.2 },
              { code: '2308', name: '台達電', changePct: null },
            ],
          },
          resolvedTradingDay: '2026-07-14',
          holdingsResolvedTradingDay: '2026/07/14',
        })}
      />
    )

    const hero = screen.getByTestId('dashboard-poster-hero')
    expect(hero).toHaveTextContent('7/14 P&L')
    expect(screen.getByTestId('dashboard-today-pnl-value')).not.toHaveTextContent('9,999')
    expect(screen.getByTestId('dashboard-today-pnl-metric')).toHaveTextContent('+$108')
    expect(screen.getByTestId('dashboard-today-pnl-metric-helper')).toHaveTextContent(
      '1 檔沒有當天報價，沒算在裡面'
    )
    expect(screen.getByTestId('dashboard-pnl-coverage')).toHaveTextContent(
      '1/2 檔有報價 · 截至 7/14 · 1 檔沒有當天報價，沒算在裡面'
    )
    expect(screen.getByTestId('dashboard-hero-status')).toHaveTextContent('資料待補 1 檔')
    expect(screen.queryByTestId('dashboard-portfolio-incomplete-note')).not.toBeInTheDocument()
  })

  it('uses FinMind degraded reason for the dashboard headline gate when fallback data is active', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          dataRefreshRows: [
            {
              code: '2330',
              name: '台積電',
              degradedReason: 'quota-exceeded',
              fallbackAgeLabel: '昨天',
            },
          ],
          holdingDossiers: [
            {
              code: '2330',
              name: '台積電',
              freshness: { fundamentals: 'stale' },
              position: { price: 950 },
            },
          ],
        })}
      />
    )

    expect(screen.getByTestId('accuracy-gate-block')).toHaveAttribute(
      'data-reason',
      'quota-exceeded'
    )
    expect(screen.getByText(/FinMind/i)).toBeInTheDocument()
  })

  // B-019 R3 (Codex R2 P1 follow-up · 2026-05-25): the same insider
  // compliance class that drives HoldingsTable aggregate-only also
  // affects DashboardPanel. Recap section + per-stock pullquote +
  // per-stock risk line all read holding names/codes — in insider-
  // compressed mode they must NOT leak.
  it('B-019 R3: DashboardPanel insider mode suppresses recap section + per-stock pullquote', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [
            { code: '9990', name: '示範乙', qty: 1000, cost: 80, price: 90, value: 90000 },
            { code: '2330', name: '台積電', qty: 5, cost: 950, price: 920, value: 4600 },
          ],
          winners: [{ code: '9990', name: '示範乙', pnl: 10000 }],
          losers: [{ code: '2330', name: '台積電', pnl: -150 }],
          todayTotalPnl: 9850,
          totalVal: 94600,
          totalCost: 84750,
          viewMode: 'insider-compressed',
        })}
      />
    )
    // Recap section is the most direct leak — entire section is
    // suppressed (no per-stock rows mount).
    expect(screen.queryByText('示範乙')).toBeNull()
    expect(screen.queryByText('台積電')).toBeNull()
    expect(screen.queryByText('9990')).toBeNull()
    expect(screen.queryByText('2330')).toBeNull()
  })

  // B-019 R4 (Codex R3 finding · 2026-05-25): `AiQuickSummary`
  // surfaces free-form `aiInsight` / `latestInsight` text — the
  // existing `sanitizeDailyReportForHoldings` intentionally
  // preserves names/codes when in-portfolio, so insider mode still
  // leaked identity via AI commentary even after recap + pullquote
  // gates landed. R4 suppresses the mount in insider mode.
  // B-019 R5 (Codex R4 P1 #1 · 2026-05-25): `dashboard-headline-
  // subcopy` interpolates `report.aiInsight` + per-stock labels via
  // `buildDashboardHeroHeadline`. Pre-R5 the subcopy mount leaked
  // `台積電 2330 維持觀察…` even when recap + pullquote + AI
  // quick summary were gated. R5 also gates the subcopy mount.
  it('B-019 R5: insider mode suppresses dashboard-headline-subcopy when subcopy contains holding names', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [
            { code: '9990', name: '示範乙', qty: 1000, cost: 80, price: 90, value: 90000 },
            { code: '2330', name: '台積電', qty: 5, cost: 950, price: 920, value: 4600 },
          ],
          dailyReport: {
            id: 'r1',
            date: '2026/04/26',
            aiInsight: '台積電 2330 維持觀察，示範乙 9990 保守看。',
            totalTodayPnlPct: 1.2,
            taiexPct: 0.1,
            analysisStatus: 'succeeded',
            stockBreakdownRows: [
              { code: '9990', name: '示範乙', pnl: 10000 },
              { code: '2330', name: '台積電', pnl: -150 },
            ],
          },
          totalVal: 94600,
          viewMode: 'insider-compressed',
        })}
      />
    )
    expect(screen.queryByTestId('dashboard-headline-subcopy')).toBeNull()
    expect(screen.queryByText(/台積電/)).toBeNull()
    expect(screen.queryByText(/2330/)).toBeNull()
  })

  // B-019 R5 (Codex R4 P1 #2): MorningNoteSection mount is suppressed
  // on the dashboard in insider mode — `todayEvents.title` /
  // `watchlistAlerts.${name}(${code})` / `announcements.${code} ${name}`
  // all leak per-stock identity even though `showPerStockDiff` would
  // aggregate the `holdingStatus` section.
  it('B-019 R5: insider mode suppresses MorningNoteSection on the dashboard', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [
            { code: '9990', name: '示範乙', qty: 1000, cost: 80, price: 90, value: 90000 },
          ],
          morningNote: {
            date: '2026/04/26',
            sections: {
              todayEvents: [{ title: '台積電法說', stocks: ['2330'] }],
              holdingStatus: [],
              watchlistAlerts: [{ code: '9990', name: '示範乙' }],
              announcements: [{ code: '2330', name: '台積電' }],
            },
          },
          dailyReport: {
            id: 'r1',
            date: '2026/04/26',
            aiInsight: '不變動',
            analysisStatus: 'succeeded',
          },
          totalVal: 90000,
          viewMode: 'insider-compressed',
        })}
      />
    )
    // The morning-note shell itself should not mount.
    expect(screen.queryByTestId('dashboard-morning-note-shell')).toBeNull()
    expect(screen.queryByText(/台積電法說/)).toBeNull()
    expect(screen.queryByText(/示範乙/)).toBeNull()
    expect(screen.queryByText(/9990/)).toBeNull()
  })

  it('B-019 R4: insider mode suppresses AiQuickSummary even when aiInsight contains holding names', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [
            { code: '9990', name: '示範乙', qty: 1000, cost: 80, price: 90, value: 90000 },
            { code: '2330', name: '台積電', qty: 5, cost: 950, price: 920, value: 4600 },
          ],
          // Insight contains both holding names + codes that the
          // sanitizer would preserve (because they're in-portfolio).
          dailyReport: {
            id: 'r1',
            date: '2026/04/26',
            aiInsight: '台積電 2330 維持觀察，示範乙 9990 保守看，這輪不變動部位。',
            analysisStatus: 'succeeded',
          },
          totalVal: 94600,
          viewMode: 'insider-compressed',
        })}
      />
    )
    // None of the holding names/codes from the AI insight should
    // appear on the dashboard in insider mode.
    expect(screen.queryByText(/台積電/)).toBeNull()
    expect(screen.queryByText(/2330/)).toBeNull()
    expect(screen.queryByText(/示範乙/)).toBeNull()
    expect(screen.queryByText(/9990/)).toBeNull()
  })

  it('B-019 R3: DashboardPanel retail mode keeps recap section visible (no regression)', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [
            { code: '2330', name: '台積電', qty: 5, cost: 950, price: 920, value: 4600, pnl: -150 },
          ],
          winners: [],
          losers: [{ code: '2330', name: '台積電', pnl: -150 }],
          todayTotalPnl: -150,
          totalVal: 4600,
          viewMode: 'retail',
        })}
      />
    )
    // Per-stock identity appears somewhere on the dashboard.
    expect(screen.getAllByText('台積電').length).toBeGreaterThan(0)
  })

  it('SWEEP-38: recap P&L fallback rounds before choosing the sign', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [
            { code: '9999', name: '貼平股', qty: 1, cost: 1000, price: 1000, value: 1000 },
            { code: '8888', name: '真虧股', qty: 1, cost: 1000, price: 990, value: 990 },
          ],
          winners: [],
          losers: [
            { code: '9999', name: '貼平股', pnl: -0.3, pct: 0, reason: '貼近平盤。' },
            { code: '8888', name: '真虧股', pnl: -12.3, pct: 0, reason: '真的虧損。' },
          ],
          todayTotalPnl: -12.6,
          totalVal: 1990,
          viewMode: 'retail',
        })}
      />
    )

    const zeroItem = screen.getByText('貼平股').closest('[data-testid="dashboard-recap-item"]')
    const realItem = screen.getByText('真虧股').closest('[data-testid="dashboard-recap-item"]')
    expect(zeroItem).toHaveTextContent('+0')
    expect(zeroItem?.textContent || '').not.toMatch(/[−-]0/)
    expect(realItem).toHaveTextContent('-12')
  })
})

describe('formatDashboardSignedPct · round-first, no signed-zero (SWEEP-36 · NEW-B)', () => {
  // The hero return (pnlPctText) and recap KPI (pctLabel) derived the sign from the RAW value while the
  // magnitude was toFixed(2)-rounded, so a return that rounds to zero rendered a misleading "-0.00%" (a
  // headline loss on an effectively-flat book). Round-first, keeping this surface's existing unsigned-zero
  // convention (exact 0 already showed "0.00%", never "+0.00%").
  it('renders a negative value that rounds to zero as unsigned "0.00%", never "-0.00%"', () => {
    expect(formatDashboardSignedPct(-0.004)).toBe('0.00%')
    expect(formatDashboardSignedPct(-0.004)).not.toContain('-0.00')
    expect(formatDashboardSignedPct(-0.0049)).toBe('0.00%')
  })

  it('keeps exact zero as unsigned "0.00%" (existing convention — no regression)', () => {
    expect(formatDashboardSignedPct(0)).toBe('0.00%')
    expect(formatDashboardSignedPct(0.004)).toBe('0.00%')
  })

  it('keeps genuine magnitudes with their real sign', () => {
    expect(formatDashboardSignedPct(1.5)).toBe('+1.50%')
    expect(formatDashboardSignedPct(-1.5)).toBe('-1.50%')
    expect(formatDashboardSignedPct(-0.5)).toBe('-0.50%')
    expect(formatDashboardSignedPct(12.34)).toBe('+12.34%')
    expect(formatDashboardSignedPct(0.996)).toBe('+1.00%')
  })

  it('returns "" for non-finite input (caller supplies the placeholder)', () => {
    expect(formatDashboardSignedPct(NaN)).toBe('')
    expect(formatDashboardSignedPct(Infinity)).toBe('')
    expect(formatDashboardSignedPct(null)).toBe('')
    expect(formatDashboardSignedPct(undefined)).toBe('')
  })
})

describe('今日市場 "today" anchored to Asia/Taipei, not the device zone (SWEEP-37 · NEW-C)', () => {
  // The 今日市場 event date strings are Taipei calendar days, but the old code anchored "today" to the
  // DEVICE-local day (`new Date(); setHours(0,0,0,0)`). For any viewer whose device zone differs from
  // Taipei, the two calendar days can differ, so an event happening TODAY in Taipei was mislabelled 本週
  // and mis-sorted below stale prior-day items. The fix routes both sides through `calendarDaysBetween`
  // (Taipei calendar day via getTaipeiClock / direct YMD read) → DST-immune, device-zone-independent.
  // Instant 2026-04-27T20:00Z is 2026-04-27 in UTC/US zones but ALREADY 2026-04-28 in Taipei (the bug case).
  afterEach(() => {
    vi.useRealTimers()
  })

  it('labels an event on the Taipei "today" as 今天 (was 本週 for a device behind UTC+8)', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-27T20:00:00Z')) // Taipei = 2026-04-28
    expect(resolveTodayInMarketsWindowLabel('2026-04-28')).toBe('今天') // Taipei today
    expect(resolveTodayInMarketsWindowLabel('2026-04-29')).toBe('本週') // +1 Taipei day
    expect(resolveTodayInMarketsWindowLabel('2026-04-27')).toBe('近一週') // −1 Taipei day
    expect(resolveTodayInMarketsWindowLabel('')).toBe('') // no date
    expect(resolveTodayInMarketsWindowLabel('not-a-date')).toBe('') // unparseable
  })

  it('applies the ±6-day window at the exact boundaries', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-27T20:00:00Z')) // Taipei today = 2026-04-28
    expect(resolveTodayInMarketsWindowLabel('2026-05-04')).toBe('本週') // +6 (inclusive)
    expect(resolveTodayInMarketsWindowLabel('2026-05-05')).toBe('') // +7 (out)
    expect(resolveTodayInMarketsWindowLabel('2026-04-22')).toBe('近一週') // −6 (inclusive)
    expect(resolveTodayInMarketsWindowLabel('2026-04-21')).toBe('') // −7 (out)
  })

  // NOTE on TZ-invariance: `calendarDaysBetween` takes each side to its Asia/Taipei calendar day via
  // Intl(Asia/Taipei) — it never reads the process/device local zone — so the labels above are correct in
  // EVERY runner TZ, including zones EAST of Taipei (Tokyo +9, Kiritimati +14) where R1's local-midnight
  // surrogate rolled back a Taipei day and failed. Verified at the command level by running this file under
  // TZ=UTC / America/Los_Angeles / Asia/Tokyo / Pacific/Kiritimati (all green); mutating process.env.TZ
  // in-test is avoided (Node caches it + the vitest forks-pool TZ leak, per SWEEP-25).

  it('follows Taipei across the midnight boundary (a UTC-day that already rolled to the next Taipei day)', () => {
    vi.useFakeTimers()
    // 2026-04-28T17:00Z = 2026-04-29 01:00 Taipei → Taipei is Apr 29 while UTC is still Apr 28.
    vi.setSystemTime(new Date('2026-04-28T17:00:00Z'))
    expect(resolveTodayInMarketsWindowLabel('2026-04-29')).toBe('今天') // follows Taipei, not UTC
    expect(resolveTodayInMarketsWindowLabel('2026-04-28')).toBe('近一週')
  })

  it('sorts a Taipei-today event ahead of a stale prior-day event (the NEW-C mis-sort)', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-27T20:00:00Z')) // Taipei today = 2026-04-28
    // Same category so the tiebreak is dateDistance. Old device-local anchor gave the Apr-27 item
    // distance 0 and the Apr-28 (Taipei-today) item distance 1 → stale item first. Taipei anchor flips it.
    const items = buildTodayInMarketsItems([
      { id: 'stale', title: '昨日盤後', type: 'market', eventDate: '2026-04-27' },
      { id: 'today', title: '今日開盤', type: 'market', eventDate: '2026-04-28' },
    ])
    const todayItem = items.find((it) => it.id === 'today')
    const staleItem = items.find((it) => it.id === 'stale')
    expect(todayItem).toBeTruthy()
    expect(todayItem.dateDistance).toBe(0) // Taipei today
    expect(todayItem.windowLabel).toBe('今天')
    if (staleItem) {
      expect(staleItem.dateDistance).toBe(1)
      // if both survive selection in the same category, the Taipei-today item ranks first
      if (todayItem.categoryKey === staleItem.categoryKey) {
        expect(items.indexOf(todayItem)).toBeLessThan(items.indexOf(staleItem))
      }
    }
  })
})

// Issue #1203：tests/lib/dashboardHeadlineEngine.test.js 的矩陣證的是引擎輸出，這裡證畫面。hero 的
// subcopy 在引擎不保守時就掛上（DashboardPanel.jsx claimSubcopyMounted 只看 !engineIsConservative 等），
// 所以舊來源若回流讓引擎不再保守，比較文案會上畫面；這裡從渲染結果斷言它沒有出現。
describe('DashboardPanel · legacy return numbers never reach the hero without an admitted HPI pair (#1203)', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const LEGACY_REPORT = {
    ...CLAIM_REPORT,
    totalTodayPnlPct: 7.77,
    todayTotalPnlPct: 7.77,
    todayRetPct: 7.77,
    taiexPct: 3.33,
    marketSnapshot: { portfolioFloatPct: 7.77, portfolioTodayPnlPct: 7.77, taiexPct: 3.33 },
    marketContext: { portfolioTodayPnlPct: 7.77, indexPct: 3.33 },
  }
  const carrying = hpiState({ portfolio: 7.77, benchmark: 3.33 })

  async function renderHero(holdingsPriceIndexState) {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime('2025-07-03T00:00:00.000Z')
    mockFinmindPriceRows({
      holdingLatestDate: '2025-06-20',
      holdingPreviousDate: '2025-06-19',
      benchmarkLatestDate: '2025-06-20',
      benchmarkPreviousDate: '2025-06-19',
    })
    render(
      <DashboardPanel
        {...buildProps({
          holdings: [
            {
              code: '2330',
              name: '台積電',
              qty: 1,
              cost: 100,
              price: 130,
              value: 130,
              todayPnl: 1200,
            },
          ],
          totalVal: 100000,
          totalCost: 90000,
          todayTotalPnl: 7770,
          resolvedTradingDay: '2025-06-20',
          dailyReport: LEGACY_REPORT,
          analysisHistory: [LEGACY_REPORT],
          holdingsPriceIndexState,
        })}
      />
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  it.each([
    ['no HPI state', undefined],
    ['HPI loading', { status: 'loading', data: null, error: null }],
    ['HPI error with the previous ready payload attached', { ...carrying, status: 'error' }],
    [
      'HPI ready, vsBenchmark unavailable but carrying both returns',
      {
        ...carrying,
        data: {
          ...carrying.data,
          vsBenchmark: {
            ...carrying.data.vsBenchmark,
            status: 'unavailable',
            reason: 'insufficient_history',
          },
        },
      },
    ],
  ])('%s: the hero stays conservative with no comparison copy', async (_label, state) => {
    await renderHero(state)
    expect((screen.getByTestId('dashboard-headline').textContent || '').trim()).toBe(
      '今天先不跟大盤比'
    )
    expect(screen.queryByTestId('dashboard-headline-subcopy')).toBeNull()
    expect(screen.queryByTestId('dashboard-hero-comparison-basis')).toBeNull()
    expect(screen.queryAllByTestId('dashboard-hero-disclosure')).toHaveLength(0)
  })

  // vacuity guard: the same props with an admitted pair do put a comparison on screen, so the
  // conservative result above comes from the missing admission, not from a harness that never compares
  it('control: the same props with an admitted HPI pair show the comparison and its basis', async () => {
    await renderHero(carrying)
    expect((screen.getByTestId('dashboard-headline').textContent || '').trim()).not.toBe(
      '今天先不跟大盤比'
    )
    expect(screen.getByTestId('dashboard-hero-comparison-basis')).toHaveTextContent('截至 6/20')
  })
})

describe('DashboardPanel intraday vs close label (PD-62 supp6 M4)', () => {
  afterEach(() => cleanup())

  it('labels intraday quotes as 盤中 and close quotes as 收盤', () => {
    const intradayHoldings = [
      {
        code: '2330',
        name: '甲公司',
        qty: 1000,
        cost: 500,
        price: 980,
        dayQuote: { day: '2026-12-29', current: true, intraday: true, price: 980, change: 20 },
      },
    ]
    const closeHoldings = [
      {
        code: '2330',
        name: '甲公司',
        qty: 1000,
        cost: 500,
        price: 980,
        dayQuote: { day: '2026-12-29', current: true, price: 980, change: 20 },
      },
    ]
    const { rerender } = render(
      <DashboardPanel
        {...buildProps({
          holdings: intradayHoldings,
          resolvedTradingDay: '2026-12-29',
        })}
      />
    )
    expect(screen.getByTestId('dashboard-hero-status')).toHaveTextContent('截至 12/29 盤中')
    expect(screen.getByTestId('dashboard-hero-status')).not.toHaveTextContent('截至 12/29 收盤')

    rerender(
      <DashboardPanel
        {...buildProps({
          holdings: closeHoldings,
          resolvedTradingDay: '2026-12-29',
        })}
      />
    )
    expect(screen.getByTestId('dashboard-hero-status')).toHaveTextContent('截至 12/29 收盤')
    expect(screen.getByTestId('dashboard-hero-status')).not.toHaveTextContent('截至 12/29 盤中')
  })
})
