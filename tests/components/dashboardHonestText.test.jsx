// @vitest-environment jsdom
// Every sentence on the board must come from data, and generated text must carry its own date.
import { readFileSync } from 'node:fs'
import { createElement as h } from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/hooks/useUpstreamHealth.js', () => ({
  useUpstreamHealth: () => ({ accuracyGate: null, banner: null, shouldCollapseBanners: false }),
}))

import { createPortfolioReadingsOwner } from '../../src/hooks/usePortfolioReadingsRuntime.js'
import {
  buildTodayInMarketsItems,
  DashboardPanel,
} from '../../src/components/overview/DashboardPanel.jsx'

const DAY = '2026-12-22'

function quoted(code, name, { cost, price, change }) {
  return {
    code,
    name,
    qty: 10,
    cost,
    price,
    dayQuote: { day: DAY, current: true, price, change },
  }
}

const BOOK = [
  quoted('1101', '測試甲', { cost: 100, price: 130, change: 3 }),
  quoted('1102', '測試乙', { cost: 100, price: 60, change: -1 }),
  quoted('1103', '測試丙', { cost: 100, price: 120, change: 5 }),
  quoted('1104', '測試丁', { cost: 100, price: 101, change: 1 }),
]

function board({ holdings = BOOK, ...overrides } = {}) {
  const owner = createPortfolioReadingsOwner()
  owner.acceptEvent(owner.begin('me', ['holdings'], { foreground: true }), 'holdings', holdings)
  return render(
    h(DashboardPanel, {
      portfolioId: 'me',
      portfolioReadings: { activePortfolioId: 'me', fields: owner.getPortfolio('me').fields },
      holdings,
      todayTotalPnl: 80,
      todayPnlHasPriceData: true,
      resolvedTradingDay: DAY,
      ...overrides,
    })
  )
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(`${DAY}T15:00:00+08:00`))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('「today」 is the day of the quotes', () => {
  const heroText = () => screen.getByTestId('dashboard-poster-hero').textContent

  it('says 今天 only when the quotes are from today in Taipei', () => {
    // 23:30 on 12/21 in UTC is already 12/22 in Taipei.
    vi.setSystemTime(new Date('2026-12-21T23:30:00Z'))
    board()
    expect(screen.getByTestId('dashboard-day-contributors')).toHaveTextContent(/^今天賺最多的是/)
    expect(heroText()).toContain('今日 P&L')
    expect(heroText()).toContain('今日損益')
  })

  it('names the quote date when the market is closed today', () => {
    vi.setSystemTime(new Date('2026-12-25T10:00:00+08:00'))
    board({ todayRetPct: 1.5 })
    expect(screen.getByTestId('dashboard-day-contributors')).toHaveTextContent(
      /^12\/22 賺最多的是 測試丙、測試甲、測試丁。$/
    )
    expect(heroText()).toContain('12/22 P&L')
    expect(heroText()).toContain('12/22 損益')
    expect(heroText()).toContain('+1.50% · 較前一交易日收盤')
    expect(heroText()).not.toMatch(/今天賺|今日 P&L|今日損益|昨日/)
  })

  it('names no day when the quote date is unknown', () => {
    board({
      holdings: BOOK.map((row) => ({ ...row, dayQuote: { ...row.dayQuote, day: null } })),
      resolvedTradingDay: null,
    })
    expect(screen.getByTestId('dashboard-day-contributors')).toHaveTextContent(/^當天賺最多的是/)
    expect(heroText()).not.toMatch(/今天賺|今日 P&L|今日損益/)
  })
})

describe('sentences come from data', () => {
  it('names the holdings that made the most today, and claims nothing else', () => {
    const { container } = board()
    expect(screen.getByTestId('dashboard-day-contributors')).toHaveTextContent(
      /^今天賺最多的是 測試丙、測試甲、測試丁。$/
    )
    expect(container.textContent).not.toMatch(/主力|順風|利多|撐住|補漲/)
  })

  it('names the holdings that lost the most on a losing day', () => {
    board({
      holdings: [
        quoted('1101', '測試甲', { cost: 100, price: 90, change: -3 }),
        quoted('1102', '測試乙', { cost: 100, price: 60, change: -9 }),
        quoted('1103', '測試丙', { cost: 100, price: 120, change: 1 }),
      ],
      todayTotalPnl: -110,
    })
    expect(screen.getByTestId('dashboard-day-contributors')).toHaveTextContent(
      /^今天賠最多的是 測試乙、測試甲。$/
    )
  })

  it('says nothing when no holding has a daily number', () => {
    const { container } = board({
      holdings: [{ code: '1101', name: '測試甲', qty: 10, cost: 100, price: 130 }],
    })
    expect(screen.queryByTestId('dashboard-day-contributors')).toBeNull()
    expect(container.textContent).not.toMatch(/主力|順風帶/)
  })

  it('lists no holding in the aggregate-only portfolio and makes no judgement there', () => {
    const { container } = board({ viewMode: 'insider-compressed', todayTotalPnl: -110 })
    expect(screen.queryByTestId('dashboard-day-contributors')).toBeNull()
    expect(container.textContent).toContain('這個組合只看合計，不列個股。')
    expect(container.textContent).not.toMatch(/先撐住|測試甲/)
  })

  it('prints no confidence percentage that nothing measured', () => {
    const { container } = board()
    expect(screen.queryByTestId('dashboard-headline-confidence-chip')).toBeNull()
    expect(container.textContent).not.toMatch(/信心|78%|86%|92%/)
  })

  it('shows what a market item itself says, not a stock sentence about its category', () => {
    const items = buildTodayInMarketsItems([
      { id: 'a', source: 'cbc-news', title: '央行理監事會議', detail: '公布利率決議', date: DAY },
      { id: 'b', source: 'fsc-rss', title: '金管會公告', date: DAY },
    ])
    expect(items.map((item) => item.copy)).toEqual(['公布利率決議', ''])
  })
})

describe('the largest cumulative results', () => {
  it('is titled as what it is and tells gains from losses', () => {
    const { container } = board()
    const recap = within(container.querySelector('.dashboard-recap-section'))
    expect(recap.getByText('帳上金額最大的 3 檔：2 檔賺、1 檔賠。')).toBeInTheDocument()
    expect(recap.getByText(/從買進算到現在/)).toHaveTextContent('截至 12/22')
    const cards = recap.getAllByTestId('dashboard-recap-item')
    expect(cards.map((card) => card.getAttribute('data-tone'))).toEqual([
      'positive',
      'positive',
      'warn',
    ])
    expect(cards[0]).toHaveTextContent('測試甲')
    expect(cards[0]).toHaveTextContent('帳上賺 300 元')
    expect(cards[2]).toHaveTextContent('測試乙')
    expect(cards[2]).toHaveTextContent('帳上賠 400 元')
    expect(container.textContent).not.toMatch(/你做對了什麼|三件事|拖累|本週/)
  })

  it('leaves out a holding without a quote for the day', () => {
    const stale = {
      ...quoted('030001', '測試權證', { cost: 1, price: 900 }),
      dayQuote: { day: null, current: false },
    }
    const { container } = board({
      holdings: [...BOOK, stale],
      winners: [{ code: '030001', name: '測試權證', pnl: 8990, pct: 899 }],
    })
    expect(container.querySelector('.dashboard-recap-section')).not.toHaveTextContent('測試權證')
  })
})

describe('generated text carries its own date', () => {
  const report = (date) => ({
    id: `r-${date}`,
    date,
    analysisStatus: 'succeeded',
    analysisStage: 'summary',
    aiInsight: '測試甲維持觀察。',
  })
  const note = (resolvedTradingDay) => ({
    date: resolvedTradingDay,
    resolvedTradingDay,
    sections: { todayEvents: [{ title: '測試甲法說', stocks: ['1101'] }] },
  })

  it('shows the comment of the last trading day with its date', () => {
    board({ dailyReport: report(DAY) })
    const card = screen.getByTestId('dashboard-ai-summary')
    expect(card).toHaveAttribute('data-old', 'false')
    expect(card).toHaveTextContent('AI 快評 · 截至 12/22')
    expect(card).toHaveTextContent('測試甲維持觀察')
  })

  it('folds an older comment into one small dated line', () => {
    board({ dailyReport: report('2026/11/26') })
    const card = screen.getByTestId('dashboard-ai-summary')
    expect(card).toHaveAttribute('data-old', 'true')
    expect(card.tagName).toBe('DETAILS')
    expect(card.open).toBe(false)
    expect(card.querySelector('summary')).toHaveTextContent('舊的 AI 快評 · 截至 11/26')
  })

  it('knows the last trading day from the quotes when the market index is unavailable', () => {
    board({
      dailyReport: report('2026/11/26'),
      resolvedTradingDay: null,
      holdingsResolvedTradingDay: '2026-11-26',
    })
    expect(screen.getByTestId('dashboard-ai-summary')).toHaveAttribute('data-old', 'true')
  })

  it('small text is really small: the class it uses exists in the stylesheet', () => {
    expect(readFileSync('src/index.css', 'utf8')).toMatch(/\.text-xs \{[^}]*font-size: 12px/)
    board({ dailyReport: report('2026/11/26') })
    expect(screen.getByTestId('dashboard-ai-summary')).toHaveClass('text-xs')
    expect(screen.getByTestId('dashboard-old-text-toggle')).toHaveStyle({ minHeight: '44px' })
  })

  it('says so when a comment has no date', () => {
    board({ latestInsight: '測試甲維持觀察。' })
    expect(screen.getByTestId('dashboard-ai-summary').querySelector('summary')).toHaveTextContent(
      '舊的 AI 快評 · 日期不明'
    )
  })

  it('keeps a current morning note where it is', () => {
    board({ morningNote: note(DAY) })
    expect(screen.getByTestId('dashboard-morning-note-shell')).toHaveTextContent('測試甲法說')
    expect(screen.queryByTestId('dashboard-morning-note-old')).toBeNull()
  })

  it('moves an older morning note to a folded, dated line at the end', () => {
    board({ morningNote: note('2026-06-15') })
    expect(screen.queryByTestId('dashboard-morning-note-shell')).toBeNull()
    const old = screen.getByTestId('dashboard-morning-note-old')
    expect(old.open).toBe(false)
    expect(old.querySelector('summary')).toHaveTextContent('舊的晨報 · 截至 6/15')
    const recap = document.querySelector('.dashboard-recap-section')
    expect(recap.compareDocumentPosition(old) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('shows no line for an older morning note that is empty', () => {
    board({ morningNote: { resolvedTradingDay: '2026-06-15', sections: { todayEvents: [] } } })
    expect(screen.queryByTestId('dashboard-morning-note-old')).toBeNull()
  })

  it('renders current fixed-format morning notes and folds older ones with their date', () => {
    const fixedNote = (day) => ({
      format: 'fixed-blocks',
      schemaVersion: 1,
      kind: 'morning',
      dataDate: day,
      marketDate: day,
      resolvedTradingDay: day,
      staleStatus: 'fresh',
      blocks: [{ id: 'summary', type: 'summary', text: '2/2 檔有報價，沒有用 AI。' }],
    })
    const { unmount } = board({ morningNote: fixedNote(DAY) })
    expect(screen.getByTestId('dashboard-morning-note-shell')).toHaveTextContent(
      '2/2 檔有報價，沒有用 AI。'
    )
    expect(screen.queryByTestId('dashboard-morning-note-old')).toBeNull()
    unmount()

    board({ morningNote: fixedNote('2026-06-15') })
    expect(screen.queryByTestId('dashboard-morning-note-shell')).toBeNull()
    const old = screen.getByTestId('dashboard-morning-note-old')
    expect(old.open).toBe(false)
    expect(old.querySelector('summary')).toHaveTextContent('舊的晨報 · 截至 6/15')
  })

  it('uses dataDate on the collapsed label while still judging oldness by resolvedTradingDay', () => {
    board({
      morningNote: {
        format: 'fixed-blocks',
        schemaVersion: 1,
        kind: 'morning',
        dataDate: '2026-12-18',
        marketDate: '2026-12-21',
        resolvedTradingDay: '2026-12-21',
        staleStatus: 'fresh',
        blocks: [{ id: 'summary', type: 'summary', text: '2/2 檔有報價，沒有用 AI。' }],
      },
    })
    const old = screen.getByTestId('dashboard-morning-note-old')
    expect(old.open).toBe(false)
    expect(old.querySelector('summary')).toHaveTextContent('舊的晨報 · 截至 12/18')
  })

  it('does not let an old report speak in the headline block', () => {
    const holdingsPriceIndexState = {
      status: 'ready',
      error: null,
      data: {
        status: 'ready',
        reason: null,
        basis: 'price-return',
        asOf: DAY,
        index: { observationDate: DAY, previousDate: '2026-12-21' },
        drawdown: { status: 'ready', reason: null },
        vsBenchmark: {
          status: 'ready',
          reason: null,
          latestDate: DAY,
          previousDate: '2026-12-21',
          portfolioReturnPct: 1.3,
          benchmarkReturnPct: 0.4,
        },
        coverage: { eligibleCount: 1, pricedCount: 1, heldCount: 1, excludedWarrantCount: 0 },
        disclosures: [
          'price_return_only',
          'excludes_dividends_cash_and_flows',
          'excludes_warrants',
          'previous_close_rebalance',
        ],
      },
    }
    const { unmount } = board({ dailyReport: report(DAY), holdingsPriceIndexState })
    expect(screen.getByTestId('dashboard-headline-subcopy')).toHaveTextContent('測試甲維持觀察')
    unmount()
    board({ dailyReport: report('2026/11/26'), holdingsPriceIndexState })
    expect(screen.queryByTestId('dashboard-headline-subcopy')).toBeNull()
    // The comparison itself is today's data, so it stays with its own date.
    expect(screen.getByTestId('dashboard-headline')).toHaveTextContent('大盤')
    expect(screen.getByTestId('dashboard-hero-comparison-basis')).toHaveTextContent('截至 12/22')
  })
})
