// @vitest-environment jsdom
// Every sentence on the board must come from data, and generated text must carry its own date.
import { readFileSync } from 'node:fs'
import { createElement as h } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/hooks/useUpstreamHealth.js', () => ({
  useUpstreamHealth: () => ({ accuracyGate: null, banner: null, shouldCollapseBanners: false }),
}))

import { createPortfolioReadingsOwner } from '../../src/hooks/usePortfolioReadingsRuntime.js'
import {
  buildTodayInMarketsItems,
  DashboardPanel,
} from '../../src/components/overview/DashboardPanel.jsx'
import { buildFixedMarketNote, summarizeFixedMarketNote } from '../../src/lib/fixedMarketNote.js'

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

  it('D-15: shows a single status when official close is temporarily unavailable and keeps close label unwrapped', () => {
    board({ asOfUpdateAvailability: 'temporarily-unavailable' })
    const status = screen.getByTestId('dashboard-hero-status')
    expect(status.textContent).toContain('暫時無法更新')
    expect(status.textContent).not.toContain('資料已更新')
    expect(status.textContent.match(/暫時無法更新/g)).toHaveLength(1)
    expect(status.querySelector('span[style*="nowrap"]')?.textContent).toContain('截至 12/22 收盤')
  })

  it('D-5: hides next-step verification line when no report or event exists and links when present', () => {
    const onNavigate = vi.fn()
    const { rerender } = board({
      dailyReport: null,
      analysisHistory: [],
      newsEvents: [],
      onNavigate,
    })
    expect(screen.queryByTestId('dashboard-next-action-link')).toBeNull()

    const owner = createPortfolioReadingsOwner()
    owner.acceptEvent(owner.begin('me', ['holdings'], { foreground: true }), 'holdings', BOOK)
    rerender(
      h(DashboardPanel, {
        portfolioId: 'me',
        portfolioReadings: { activePortfolioId: 'me', fields: owner.getPortfolio('me').fields },
        holdings: BOOK,
        todayTotalPnl: 80,
        todayPnlHasPriceData: true,
        resolvedTradingDay: DAY,
        dailyReport: null,
        analysisHistory: [],
        newsEvents: [{ id: 'ev-1', recordType: 'event', status: 'tracking', title: '法說追蹤' }],
        onNavigate,
      })
    )
    const eventLink = screen.getByTestId('dashboard-next-action-link')
    expect(eventLink).toHaveTextContent('查看既有事件驗證結果')
    fireEvent.click(eventLink)
    expect(onNavigate).toHaveBeenCalledWith('events')

    rerender(
      h(DashboardPanel, {
        portfolioId: 'me',
        portfolioReadings: { activePortfolioId: 'me', fields: owner.getPortfolio('me').fields },
        holdings: BOOK,
        todayTotalPnl: 80,
        todayPnlHasPriceData: true,
        resolvedTradingDay: DAY,
        dailyReport: { date: DAY },
        analysisHistory: [],
        newsEvents: [],
        onNavigate,
      })
    )
    const dailyLink = screen.getByTestId('dashboard-next-action-link')
    expect(dailyLink).toHaveTextContent('查看既有盤後分析與事件驗證')
    fireEvent.click(dailyLink)
    expect(onNavigate).toHaveBeenLastCalledWith('daily')
  })

  it('D-7: hero risk line states cumulative return and owner invalidation condition without 今晚', () => {
    vi.setSystemTime(new Date(`${DAY}T08:00:00+08:00`))
    board({
      holdings: [quoted('1102', '測試乙', { cost: 100, price: 79, change: -1 })],
      holdingDossiers: [{ code: '1102', thesis: { invalidation: '連續兩季毛利率低於 20%' } }],
    })
    const hero = screen.getByTestId('dashboard-poster-hero').textContent
    expect(hero).toContain('測試乙從買進到現在 -21.00% · 破壞條件：連續兩季毛利率低於 20%')
    expect(hero).not.toContain('今晚')
  })

  it('D-7: hero risk line explains missing invalidation condition and hides identity in insider mode', () => {
    const { rerender } = board({
      holdings: [quoted('1102', '測試乙', { cost: 100, price: 79, change: -1 })],
      holdingDossiers: [],
    })
    expect(screen.getByTestId('dashboard-poster-hero').textContent).toContain(
      '測試乙從買進到現在 -21.00% · 還沒寫破壞條件，先確認買進理由。'
    )
    const owner = createPortfolioReadingsOwner()
    owner.acceptEvent(owner.begin('me', ['holdings'], { foreground: true }), 'holdings', [
      quoted('1102', '測試乙', { cost: 100, price: 79, change: -1 }),
    ])
    rerender(
      h(DashboardPanel, {
        portfolioId: 'me',
        viewMode: 'insider-compressed',
        portfolioReadings: { activePortfolioId: 'me', fields: owner.getPortfolio('me').fields },
        holdings: [quoted('1102', '測試乙', { cost: 100, price: 79, change: -1 })],
        holdingDossiers: [{ code: '1102', thesis: { invalidation: '秘密破壞條件' } }],
        todayTotalPnl: -10,
        todayPnlHasPriceData: true,
        resolvedTradingDay: DAY,
      })
    )
    expect(screen.getByTestId('dashboard-poster-hero').textContent).not.toContain('秘密破壞條件')
    expect(screen.getByTestId('dashboard-poster-hero').textContent).not.toContain('測試乙')
  })

  it('D-6: titles recap as largest PnL movers and counts zero PnL as flat, not gain', () => {
    board({
      holdings: [
        quoted('1101', '測試甲', { cost: 100, price: 150, change: 1 }),
        quoted('1102', '測試乙', { cost: 100, price: 70, change: -1 }),
        quoted('1103', '測試丙', { cost: 100, price: 100, change: 0 }),
      ],
    })
    const recap = within(document.querySelector('.dashboard-recap-section'))
    expect(recap.getByText('帳上賺賠最大的 3 檔：1 檔賺、1 檔賠、1 檔打平。')).toBeInTheDocument()
    expect(recap.getByText('帳上打平')).toBeInTheDocument()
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
    expect(recap.getByText('帳上賺賠最大的 3 檔：2 檔賺、1 檔賠。')).toBeInTheDocument()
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

  it('renders an 08:30 fixed-format morning note across the whole dashboard on desktop and 375px mobile without blank stock rows', () => {
    vi.setSystemTime(new Date('2026-12-28T08:30:00+08:00'))
    const fixedNote = buildFixedMarketNote({
      kind: 'morning',
      targetDate: '2026-12-28',
      dataDate: '2026-12-24',
      closeDate: '2026-12-24',
      expectedDataDate: '2026-12-24',
      complianceMode: 'retail',
      holdings: [
        { code: '9901', name: '測試甲', qty: 1000, cost: 100, type: '股票' },
        { code: '9902', name: '測試乙', qty: 1000, cost: 100, type: '股票' },
        { code: '9903', name: '測試丙', qty: 2000, cost: 50, type: '股票' },
        { code: '9904', name: '測試丁', qty: 1000, cost: 60, type: '股票' },
      ],
      holdingsLastChangedDate: '2026-12-01',
      closePrices: {
        9901: { close: 112, previousClose: 110 },
        9902: { close: 78, previousClose: 80 },
        9903: { close: 52, previousClose: 50 },
      },
      chips: {
        9901: { verdict: '偏多', reason: '外資買超' },
        9902: { verdict: '偏空', reason: '投信續賣' },
        9903: { verdict: '中性', reason: '土洋對作' },
      },
      chipsDate: '2026-12-24',
      previousChips: {
        9901: { verdict: '中性', reason: '觀望' },
        9902: { verdict: '偏空', reason: '賣超' },
      },
      previousChipsDate: '2026-12-23',
      valuations: {
        9901: { lowerBound: 60, upperBound: 100, confidence: 'high' },
      },
      newsItems: [
        {
          title: '測試甲公布月營收成長 - 經濟日報',
          link: 'https://example.com/news/9901',
          qualityTier: 'clean',
          publishedAt: '2026-12-24T10:00:00+08:00',
          relatedStocks: ['9901'],
          source: '經濟日報',
        },
      ],
      newsCollectedDate: '2026-12-24',
      newsCollectedAt: '2026-12-24T18:00:00+08:00',
      events: [
        { date: '2026-12-28', title: '測試甲法說會', impact: 'high', catalystType: 'company' },
      ],
      eventsGeneratedDate: '2026-12-24',
      eventsStatus: 'ok',
    })
    const { headline, summary } = summarizeFixedMarketNote(fixedNote)
    const morningNote = {
      format: 'fixed-blocks',
      schemaVersion: fixedNote.schemaVersion,
      kind: fixedNote.kind,
      dataDate: fixedNote.dataDate,
      marketDate: '2026-12-28',
      requestedTradingDay: '2026-12-28',
      resolvedTradingDay: '2026-12-28',
      isFallback: false,
      staleStatus: 'fresh',
      headline,
      summary,
      blocks: fixedNote.blocks,
    }

    const assertWholePage = () => {
      const shell = screen.getByTestId('dashboard-morning-note-shell')
      expect(screen.queryByTestId('dashboard-morning-note-old')).toBeNull()
      expect(shell).toHaveTextContent('每日交易備忘 — 12/28')
      expect(shell).toHaveTextContent('沒有用 AI')
      expect(shell).toHaveTextContent('12/24 損益')
      expect(shell).toHaveTextContent('未實現損益')
      expect(shell).toHaveTextContent('市值')
      expect(shell).toHaveTextContent('影響最大的六檔')
      expect(shell).toHaveTextContent('籌碼跟前一天不一樣的')
      expect(shell).toHaveTextContent('價格跑出自己歷史本益比區間的')
      expect(shell).toHaveTextContent('跟你持股有關的新聞')
      expect(shell).toHaveTextContent('今天和接下來幾天的事件')
      expect(shell).toHaveTextContent('這份缺什麼')
      for (const row of shell.querySelectorAll('tbody tr')) {
        const cells = [...row.querySelectorAll('td')]
        if (cells.length > 1) {
          expect(cells.slice(1).some((cell) => cell.textContent.trim() !== '')).toBe(true)
        }
      }
      return shell
    }

    const { unmount } = board({ morningNote, resolvedTradingDay: '2026-12-24' })
    assertWholePage()
    unmount()

    const prevWidth = window.innerWidth
    const prevMatchMedia = window.matchMedia
    window.innerWidth = 375
    window.matchMedia = (query) => ({
      matches: /max-width:\s*(520|560|768)px/.test(query),
      media: query,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    })
    try {
      board({ morningNote, resolvedTradingDay: '2026-12-24' })
      const mobileShell = assertWholePage()
      expect(mobileShell).toHaveStyle({ boxSizing: 'border-box', maxWidth: '100%' })
      const css = readFileSync('src/index.css', 'utf8')
      expect(css).toContain('@media (max-width: 520px)')
      expect(css).toContain('.fixed-note-table.is-cols-5 tr')
      expect(css).toContain('min-width: 3.7em')
    } finally {
      window.innerWidth = prevWidth
      window.matchMedia = prevMatchMedia
    }
  })

  it('D-16: renders legacy morning note headline, stripped summary, focusPoints and hides blank stock rows on the dashboard', () => {
    board({
      morningNote: {
        date: '2026/12/22',
        resolvedTradingDay: DAY,
        headline: '甲股法說在即，乙股先看停損',
        summary: '# 重點\n**甲股下午法說** [新聞](https://example.com) `9901`\n- 看毛利率',
        focusPoints: ['丙股量縮'],
        sections: {
          todayEvents: [],
          holdingStatus: [
            {
              code: '9901',
              name: '空列甲',
              price: 100,
              conviction: null,
              pillarSummary: '',
              stopLossDistance: null,
            },
          ],
          watchlistAlerts: [],
          announcements: [],
        },
      },
    })
    const shell = screen.getByTestId('dashboard-morning-note-shell')
    expect(shell).toHaveTextContent('甲股法說在即，乙股先看停損')
    expect(shell).toHaveTextContent('甲股下午法說')
    expect(shell).toHaveTextContent('丙股量縮')
    expect(shell).not.toHaveTextContent('空列甲')
    expect(shell.textContent).not.toContain('**')
    expect(shell.textContent).not.toContain('#')
    expect(shell.textContent).not.toContain('`')
    expect(shell.textContent).not.toContain('https://example.com')
  })

  it('D-17: dashboard morning note does not claim no events when events were not verified empty', () => {
    board({
      morningNote: {
        date: '2026/12/22',
        resolvedTradingDay: DAY,
        headline: '甲股法說在即，乙股先看停損',
        summary: '甲股下午兩點法說，看毛利率。',
        sections: {
          todayEvents: [],
          holdingStatus: [],
          watchlistAlerts: [],
          announcements: [],
        },
      },
    })
    const shell = screen.getByTestId('dashboard-morning-note-shell')
    expect(shell).toHaveTextContent('甲股下午兩點法說，看毛利率。')
    expect(shell).not.toHaveTextContent('今天沒有需要特別留意的事件')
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
