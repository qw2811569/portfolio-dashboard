// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DailyWaitingState,
  formatCountdownToOpen,
  getMsUntilNextDailyRitual,
} from '../../src/components/reports/DailyWaitingState.jsx'

const cssSource = readFileSync('src/index.css', 'utf8')

const yesterdayReport = {
  date: '2026/04/28',
  eventAssessments: [
    {
      code: '2330',
      name: '台積電',
      judgment: '順風 · 主升段未走完',
      today_outcome: '收 1,045 站穩季線',
      today_pct: 3.2,
      correct: true,
    },
    {
      code: '3017',
      name: '奇鋐',
      judgment: '熱風險 · 不建議追價',
      today_outcome: '一日噴 5%',
      today_pct: 5.4,
      correct: false,
    },
    {
      code: '2891',
      name: '中信金',
      judgment: '穩風 · 持續持有',
      today_outcome: '配息題材發酵中',
      today_pct: 1.22,
      correct: true,
    },
    {
      code: '2454',
      name: '聯發科',
      judgment: '逆風 · 留意停損',
      today_outcome: '外資賣超 14 億',
      today_pct: -2.71,
      correct: true,
    },
    {
      code: '3013',
      name: '晟銘電',
      judgment: '危險 · 建議停損',
      today_outcome: '已破停損線',
      today_pct: -3.1,
      correct: true,
    },
  ],
}

const dailyReport = {
  date: '2026/04/28',
  time: '13:42',
  waitingTeasers: [
    { tag: '法人', body: '外資從上週連 3 賣轉買超 96 億', weight: '高' },
    { tag: '個股', body: '聯發科盤中跌破季線 1,080', weight: '中' },
    { tag: '個股', body: '奇鋐量放大 2.3 倍', weight: '低' },
  ],
}

const morningNote = {
  date: '2026/05/29',
  sections: {
    todayEvents: [{ title: '台積電法說前觀察', impactLabel: 'MEDIUM' }],
    holdingStatus: [
      {
        code: '2330',
        name: '台積電',
        conviction: 'high',
        pillarSummary: 'AI 主線',
        stopLossDistance: 5.2,
      },
    ],
    watchlistAlerts: [],
    announcements: [],
  },
}

describe('components/DailyWaitingState', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('renders the canonical WAITING surface smoke path', () => {
    render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={yesterdayReport}
        holdings={[{ code: '2330' }]}
        weeklyHitRate={78}
        weeklyHitRateBreakdown={{ hits: 4, total: 5 }}
        portfolioFloat={12840}
        portfolioFloatPct={0.42}
        countdownToOpenMs={6400000}
      />
    )

    expect(screen.getByText('收盤分析 · 每日儀式 · 約 8 分鐘')).toBeInTheDocument()
    // 契約 10.4 D366／D367：預覽區不承諾之後會展開。
    expect(screen.getByText('值得留意的事')).toBeInTheDocument()
    expect(
      [...document.querySelectorAll('.daily-waiting-teaser-foot')].map((node) => node.textContent)
    ).toEqual(['僅預覽', '僅預覽', '僅預覽'])
    expect(
      screen.getByRole('heading', { name: '目前沒有可顯示的最新收盤分析。' })
    ).toBeInTheDocument()
    expect(screen.getAllByTestId('daily-ritual-step-card')).toHaveLength(2)
    expect(screen.getAllByTestId('daily-ritual-step-card')[0]).toHaveAttribute('data-state', 'todo')
    expect(screen.getByTestId('daily-ritual-hero')).toHaveTextContent('WAITING · 4/28（二）13:42')
    expect(screen.getByRole('button', { name: '補登今日成交 →' })).toBeInTheDocument()
  })

  // B-025 (full-sweep 2026-05-25): WAITING surface exposes named
  // quick-link buttons for watchlist focus, yesterday recap, and
  // unresolved AI mentions. Each link renders ONLY when its handler
  // is supplied; existing teasers/archive/action-row affordances
  // are untouched. The quicklinks nav is wrapped in role="navigation"
  // (via `<nav>`) with `aria-label` for screen readers.
  it('B-025: renders the named WAITING quick-link nav when handlers are supplied', () => {
    const onViewWatchlistFocus = vi.fn()
    const onViewYesterdayRecap = vi.fn()
    const onViewUnresolvedMentions = vi.fn()
    render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={yesterdayReport}
        holdings={[{ code: '2330' }]}
        onViewWatchlistFocus={onViewWatchlistFocus}
        onViewYesterdayRecap={onViewYesterdayRecap}
        onViewUnresolvedMentions={onViewUnresolvedMentions}
      />
    )
    const nav = screen.getByTestId('daily-waiting-quicklinks')
    expect(nav.tagName).toBe('NAV')
    expect(nav.getAttribute('aria-label')).toContain('其他角度')
    const watchlistBtn = screen.getByTestId('daily-waiting-quicklink-watchlist')
    const yesterdayBtn = screen.getByTestId('daily-waiting-quicklink-yesterday-recap')
    const unresolvedBtn = screen.getByTestId('daily-waiting-quicklink-unresolved')
    expect(watchlistBtn.textContent).toContain('觀察清單焦點')
    expect(yesterdayBtn.textContent).toContain('昨日回顧重看')
    expect(unresolvedBtn.textContent).toContain('未驗證的 AI 提及')
    watchlistBtn.click()
    expect(onViewWatchlistFocus).toHaveBeenCalled()
    yesterdayBtn.click()
    expect(onViewYesterdayRecap).toHaveBeenCalled()
    unresolvedBtn.click()
    expect(onViewUnresolvedMentions).toHaveBeenCalled()
  })

  // B-025 R2 (Codex R1 coverage ask): assert nav by accessible role
  // + name. R3 (Codex R2 specific fix): test ACTUAL keyboard
  // activation via `@testing-library/user-event` so a future refactor
  // to a `div role="button"` without explicit key handling would
  // fail this test (native `<button>` activates on Enter/Space; a
  // non-button surrogate would not).
  it('B-025 R3: quick-link nav reachable by role + name, buttons activate via Enter + Space', async () => {
    const user = userEvent.setup()
    const onViewWatchlistFocus = vi.fn()
    const onViewYesterdayRecap = vi.fn()
    const onViewUnresolvedMentions = vi.fn()
    render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={yesterdayReport}
        holdings={[{ code: '2330' }]}
        onViewWatchlistFocus={onViewWatchlistFocus}
        onViewYesterdayRecap={onViewYesterdayRecap}
        onViewUnresolvedMentions={onViewUnresolvedMentions}
      />
    )
    // Landmark check.
    const nav = screen.getByRole('navigation', { name: '盤中可看的其他角度' })
    expect(nav).toBeInTheDocument()
    const watchlistBtn = screen.getByRole('button', { name: '今日觀察清單焦點 →' })
    const yesterdayBtn = screen.getByRole('button', { name: '昨日回顧重看 →' })
    const unresolvedBtn = screen.getByRole('button', { name: '未驗證的 AI 提及 →' })

    // Enter activates a focused native button. Pre-fix this same
    // line would pass for a non-button surrogate that intercepts
    // synthesized `.click()`; it would NOT pass under user-event's
    // real-keyboard simulation.
    watchlistBtn.focus()
    expect(document.activeElement).toBe(watchlistBtn)
    await user.keyboard('{Enter}')
    expect(onViewWatchlistFocus).toHaveBeenCalledTimes(1)

    // Space ALSO activates a focused native button (Enter is the
    // more common shortcut; Space is the WCAG-required second
    // activator). Verify both work.
    yesterdayBtn.focus()
    await user.keyboard(' ')
    expect(onViewYesterdayRecap).toHaveBeenCalledTimes(1)

    // Belt-and-braces: tab from yesterday button moves focus to the
    // next quick link (proves the buttons are in DOM tab order with
    // no tabindex="-1" trap).
    yesterdayBtn.focus()
    await user.tab()
    expect(document.activeElement).toBe(unresolvedBtn)
  })

  it('B-025: omits quick-link nav entirely when no handlers are supplied', () => {
    render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={yesterdayReport}
        holdings={[{ code: '2330' }]}
      />
    )
    expect(screen.queryByTestId('daily-waiting-quicklinks')).toBeNull()
  })

  it('B-025: renders only the provided subset of quick-link buttons', () => {
    render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={yesterdayReport}
        holdings={[{ code: '2330' }]}
        onViewWatchlistFocus={vi.fn()}
      />
    )
    expect(screen.getByTestId('daily-waiting-quicklink-watchlist')).toBeInTheDocument()
    expect(screen.queryByTestId('daily-waiting-quicklink-yesterday-recap')).toBeNull()
    expect(screen.queryByTestId('daily-waiting-quicklink-unresolved')).toBeNull()
  })

  it('formats the countdown with hours and with minute-second fallback', () => {
    expect(formatCountdownToOpen(17 * 60 * 60 * 1000 + 42 * 60 * 1000 + 8 * 1000)).toBe('17:42:08')
    expect(formatCountdownToOpen(65 * 1000)).toBe('01:05')
  })

  it('maps yesterdayReport.eventAssessments into the five-row accountability table', () => {
    render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={yesterdayReport}
        holdings={[{ code: '2330' }]}
        weeklyHitRate={78}
        weeklyHitRateBreakdown={{ hits: 4, total: 5 }}
        portfolioFloat={12840}
        portfolioFloatPct={0.42}
        countdownToOpenMs={6400000}
      />
    )

    const table = screen.getByTestId('daily-waiting-accountability-table')
    expect(within(table).getAllByRole('row')).toHaveLength(5)
    expect(table).toHaveTextContent('2330')
    expect(table).toHaveTextContent('台積電')
    expect(table).toHaveTextContent('順風 · 主升段未走完')
    expect(table).toHaveTextContent('收 1,045 站穩季線')
    expect(table).toHaveTextContent('+3.20%')
    expect(table).toHaveTextContent('✗')
  })

  it('keeps the black hero layout on the canonical 1.15fr / 1fr grid', () => {
    render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={yesterdayReport}
        holdings={[{ code: '2330' }]}
        weeklyHitRate={78}
        weeklyHitRateBreakdown={{ hits: 4, total: 5 }}
        portfolioFloat={12840}
        portfolioFloatPct={0.42}
        countdownToOpenMs={6400000}
      />
    )

    const grid = screen.getByTestId('daily-waiting-hero-grid')
    expect(grid.style.getPropertyValue('--daily-waiting-hero-columns')).toBe(
      'minmax(0, 1.15fr) minmax(0, 1fr)'
    )
  })

  it('renders morning note in WAITING as display-only content below the hero', () => {
    const { container } = render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={yesterdayReport}
        morningNote={morningNote}
        viewMode="retail"
        holdings={[{ code: '2330' }]}
        countdownToOpenMs={6400000}
      />
    )

    expect(screen.getByText('每日交易備忘 — 2026/05/29')).toBeInTheDocument()
    expect(screen.getByText('台積電法說前觀察')).toBeInTheDocument()
    expect(screen.getByTestId('morning-note-holding-2330')).toHaveTextContent('台積電')
    expect(screen.queryByTestId('morning-note-daily-handoff')).not.toBeInTheDocument()

    const heroGrid = container.querySelector('[data-testid="daily-waiting-hero-grid"]')
    const accountability = container.querySelector('.daily-waiting-accountability')
    const noteHeading = screen.getByText('每日交易備忘 — 2026/05/29')
    expect(heroGrid?.compareDocumentPosition(noteHeading)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(noteHeading.compareDocumentPosition(accountability)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    )
  })

  it('renders the 5-day hit rate from weeklyHitRate prop', () => {
    render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={yesterdayReport}
        holdings={[{ code: '2330' }]}
        weeklyHitRate={78}
        weeklyHitRateBreakdown={{ hits: 4, total: 5 }}
        portfolioFloat={12840}
        portfolioFloatPct={0.42}
        countdownToOpenMs={6400000}
      />
    )

    expect(screen.getByTestId('daily-waiting-weekly-hit-rate')).toHaveTextContent('78%')
    expect(screen.getByTestId('daily-waiting-portfolio-float-pct')).toHaveTextContent('+0.42%')
    expect(screen.getByTestId('daily-waiting-weekly-hit-rate-breakdown')).toHaveTextContent(
      '4/5 天'
    )
  })

  it('SWEEP-38: portfolio float rounds before choosing the sign', () => {
    render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={yesterdayReport}
        holdings={[{ code: '2330' }]}
        portfolioFloat={-0.3}
        portfolioFloatPct={0}
      />
    )

    let floatValue = screen
      .getByText('持倉浮動')
      .parentElement?.querySelector('.daily-waiting-metric-value')
    expect(floatValue).toHaveTextContent('0')
    expect(floatValue?.textContent || '').not.toMatch(/^[−-]/)

    cleanup()
    render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={yesterdayReport}
        holdings={[{ code: '2330' }]}
        portfolioFloat={-42}
        portfolioFloatPct={-0.5}
      />
    )

    floatValue = screen
      .getByText('持倉浮動')
      .parentElement?.querySelector('.daily-waiting-metric-value')
    expect(floatValue).toHaveTextContent('-42')
  })

  it('labels 持倉浮動 as 盤中 only when live holdings float is intraday', () => {
    render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={yesterdayReport}
        holdings={[{ code: '9901', qty: 10, dayQuote: { current: true, intraday: true } }]}
        portfolioFloat={1200}
        portfolioFloatPct={0.5}
        portfolioFloatIsIntraday
      />
    )
    expect(screen.getByText('持倉浮動 盤中')).toBeInTheDocument()

    cleanup()
    render(
      <DailyWaitingState
        dailyReport={{ ...dailyReport, totalTodayPnl: 500 }}
        yesterdayReport={yesterdayReport}
        holdings={[{ code: '9901', qty: 10, dayQuote: { current: true, intraday: true } }]}
        portfolioFloat={1200}
        portfolioFloatPct={0.5}
        portfolioFloatIsIntraday
      />
    )
    expect(screen.getByText('持倉浮動')).toBeInTheDocument()
    expect(screen.queryByText('持倉浮動 盤中')).not.toBeInTheDocument()

    cleanup()
    render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={yesterdayReport}
        holdings={[{ code: '9901', qty: 10, dayQuote: { current: true, intraday: false } }]}
        portfolioFloat={1200}
        portfolioFloatPct={0.5}
        portfolioFloatIsIntraday={false}
      />
    )
    expect(screen.getByText('持倉浮動')).toBeInTheDocument()
    expect(screen.queryByText('持倉浮動 盤中')).not.toBeInTheDocument()
  })

  it('uses dailyReport waiting fields when yesterday and metric props are not supplied', () => {
    render(
      <DailyWaitingState
        dailyReport={{
          ...dailyReport,
          totalTodayPnl: 18420,
          totalTodayPnlPct: 0.61,
          weeklyHitRate: 80,
          weeklyHitRateBreakdown: { hits: 4, total: 5 },
          countdownToOpenMs: 6400000,
          waitingAssessments: yesterdayReport.eventAssessments,
        }}
        yesterdayReport={null}
        holdings={[{ code: '2330' }]}
      />
    )

    expect(screen.getByTestId('daily-ritual-hero')).toHaveTextContent('判斷對照：4 / 5 中')
    expect(screen.getByTestId('daily-waiting-accountability-table')).toHaveTextContent('晟銘電')
    expect(screen.getByTestId('daily-waiting-weekly-hit-rate')).toHaveTextContent('80%')
    expect(screen.getByTestId('daily-waiting-portfolio-float-pct')).toHaveTextContent('+0.61%')
  })

  it('PD-93 A1: surfaces missing coverage on report-backed 持倉浮動 (all-missing, partial, complete)', () => {
    const allMissingChanges = Array.from({ length: 20 }, (_, i) => ({
      code: String(2300 + i),
      name: `股${i}`,
      todayPnl: null,
    }))
    render(
      <DailyWaitingState
        dailyReport={{
          ...dailyReport,
          totalTodayPnl: 0,
          totalTodayPnlPct: 0,
          changes: allMissingChanges,
        }}
        yesterdayReport={null}
        holdings={[{ code: '2330' }]}
      />
    )
    const card1 = screen.getByTestId('daily-waiting-countdown-card')
    expect(within(card1).getByText('持倉浮動').nextSibling?.textContent).toBe('—')
    expect(screen.getByTestId('daily-waiting-portfolio-float-pct')).toHaveTextContent(
      '20 檔今日無報價，未計入'
    )

    cleanup()
    const partialChanges = Array.from({ length: 20 }, (_, i) => ({
      code: String(2300 + i),
      name: `股${i}`,
      todayPnl: i < 5 ? null : 100,
    }))
    render(
      <DailyWaitingState
        dailyReport={{
          ...dailyReport,
          totalTodayPnl: 1700,
          totalTodayPnlPct: 0.42,
          changes: partialChanges,
        }}
        yesterdayReport={null}
        holdings={[{ code: '2330' }]}
      />
    )
    const card2 = screen.getByTestId('daily-waiting-countdown-card')
    expect(within(card2).getByText('持倉浮動').nextSibling?.textContent).toBe('+1,700')
    expect(screen.getByTestId('daily-waiting-portfolio-float-pct')).toHaveTextContent(
      '+0.42% · 5 檔今日無報價，未計入'
    )

    cleanup()
    render(
      <DailyWaitingState
        dailyReport={{
          ...dailyReport,
          totalTodayPnl: 1700,
          totalTodayPnlPct: 0.42,
          pricedTodayPnlCount: 20,
          missingTodayPnlCount: 0,
        }}
        yesterdayReport={null}
        holdings={[{ code: '2330' }]}
      />
    )
    expect(screen.getByTestId('daily-waiting-portfolio-float-pct')).toHaveTextContent('+0.42%')
    expect(screen.getByTestId('daily-waiting-portfolio-float-pct').textContent).not.toContain(
      '未計入'
    )
    expect(screen.getByTestId('daily-waiting-portfolio-float-pct').textContent).not.toContain(
      '沒存幾檔沒報價'
    )
  })

  it('PD-93 fix-1 m2: keeps live 持倉浮動 when waiting report todayPnl is all-missing', () => {
    const allMissingChanges = Array.from({ length: 20 }, (_, i) => ({
      code: String(2300 + i),
      name: `股${i}`,
      change: null,
      changePct: null,
      todayPnl: 0,
    }))
    render(
      <DailyWaitingState
        dailyReport={{
          ...dailyReport,
          analysisStage: 'waiting',
          totalTodayPnl: 0,
          totalTodayPnlPct: 0,
          changes: allMissingChanges,
        }}
        yesterdayReport={null}
        holdings={[{ code: '2330' }]}
        portfolioFloat={1200}
        portfolioFloatPct={0.5}
      />
    )
    const card = screen.getByTestId('daily-waiting-countdown-card')
    expect(within(card).getByText('持倉浮動').nextSibling?.textContent).toBe('+1,200')
    expect(screen.getByTestId('daily-waiting-portfolio-float-pct')).toHaveTextContent('+0.50%')
    expect(screen.getByTestId('daily-waiting-portfolio-float-pct').textContent).not.toContain(
      '未計入'
    )

    cleanup()
    render(
      <DailyWaitingState
        dailyReport={{
          ...dailyReport,
          analysisStage: 'waiting',
          totalTodayPnl: 0,
          totalTodayPnlPct: 0,
          changes: allMissingChanges,
        }}
        yesterdayReport={null}
        holdings={[{ code: '2330' }]}
      />
    )
    const cardNoLive = screen.getByTestId('daily-waiting-countdown-card')
    expect(within(cardNoLive).getByText('持倉浮動').nextSibling?.textContent).toBe('—')
    expect(screen.getByTestId('daily-waiting-portfolio-float-pct')).toHaveTextContent(
      '20 檔今日無報價，未計入'
    )
  })

  // Charter P3 batch 2 fix #2/#3 (2026-05-24): the disabled "看之前的分析"
  // button used to be the only UI signal when no archive existed. Now:
  //   - When archive has prior dates → archive recovery block above the action
  //     row is the canonical "see yesterday" path; the button is hidden.
  //   - When archive is empty AND no yesterdayReport → friendly empty-state
  //     copy replaces the disabled button (per Qwen R1 §C.2 — dead UI feels
  //     condescending; honest copy is better).
  it('renders friendly empty-state copy when no archive and no yesterdayReport', () => {
    render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={null}
        archive={[]}
        holdings={[{ code: '2330' }]}
        weeklyHitRate={78}
        portfolioFloat={12840}
        countdownToOpenMs={6400000}
      />
    )

    expect(screen.queryByRole('button', { name: '看之前的分析' })).not.toBeInTheDocument()
    expect(screen.getByTestId('daily-waiting-archive-empty')).toHaveTextContent(
      '沒有可顯示的之前報告。'
    )
    expect(screen.getByRole('button', { name: '歷史命中率' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '補登今日成交 →' })).toBeInTheDocument()
  })

  it('still renders the "看之前的分析" button when yesterdayReport exists and archive empty', () => {
    // Backward compat: callers can still pass yesterdayReport without archive.
    render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={{ id: 'y1', date: '2026/05/22' }}
        archive={[]}
        holdings={[{ code: '2330' }]}
        weeklyHitRate={78}
        portfolioFloat={12840}
        countdownToOpenMs={6400000}
      />
    )

    expect(screen.getByRole('button', { name: '看之前的分析' })).toBeEnabled()
    expect(screen.queryByTestId('daily-waiting-archive-empty')).not.toBeInTheDocument()
  })

  it('renders archive recovery block + hides yesterday button when archive has dates', () => {
    const onSelectArchiveDate = vi.fn()
    render(
      <DailyWaitingState
        dailyReport={{ ...dailyReport, date: '2026/05/23' }}
        yesterdayReport={null}
        morningNote={morningNote}
        archive={[
          { id: 'a1', date: '2026/05/22', report: { id: 'r1' } },
          { id: 'a2', date: '2026/05/21', report: { id: 'r2' } },
        ]}
        holdings={[{ code: '2330' }]}
        weeklyHitRate={78}
        portfolioFloat={12840}
        countdownToOpenMs={6400000}
        onSelectArchiveDate={onSelectArchiveDate}
      />
    )

    expect(screen.getByText('每日交易備忘 — 2026/05/29')).toBeInTheDocument()
    expect(screen.getByTestId('daily-waiting-archive-recovery')).toBeInTheDocument()
    expect(screen.getByText('可以先看之前的報告。')).toBeInTheDocument()
    // Both prior-day buttons present
    expect(screen.getByTestId('daily-waiting-archive-day-2026/05/22')).toBeInTheDocument()
    expect(screen.getByTestId('daily-waiting-archive-day-2026/05/21')).toBeInTheDocument()
    // Standalone yesterday button hidden when archive recovery is showing
    expect(screen.queryByRole('button', { name: '看之前的分析' })).not.toBeInTheDocument()
    // Click routes through onSelectArchiveDate (NOT the legacy onViewYesterday)
    screen.getByTestId('daily-waiting-archive-day-2026/05/22').click()
    expect(onSelectArchiveDate).toHaveBeenCalledWith('2026/05/22')
  })

  it("excludes today's waiting date from the archive recovery block", () => {
    render(
      <DailyWaitingState
        dailyReport={{ ...dailyReport, date: '2026/05/23' }}
        yesterdayReport={null}
        archive={[
          { id: 'a-today', date: '2026/05/23', report: { id: 'r-today' } },
          { id: 'a-prev', date: '2026/05/22', report: { id: 'r-prev' } },
        ]}
        holdings={[{ code: '2330' }]}
        countdownToOpenMs={6400000}
      />
    )

    // Today's button NOT present (would offer the report user's already viewing)
    expect(screen.queryByTestId('daily-waiting-archive-day-2026/05/23')).not.toBeInTheDocument()
    // Prior day still present
    expect(screen.getByTestId('daily-waiting-archive-day-2026/05/22')).toBeInTheDocument()
  })

  it('falls back to placeholder copy when yesterdayReport / weeklyHitRate are missing', () => {
    // Edge case bundle (PR-C1 brief §Edge cases · partial):
    //   - missing yesterdayReport → empty state copy "沒有可顯示的判斷對照"
    //   - weeklyHitRate=null → "—"
    render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={null}
        holdings={[{ code: '2330' }]}
        weeklyHitRate={null}
        weeklyHitRateBreakdown={null}
        portfolioFloat={null}
        portfolioFloatPct={null}
        countdownToOpenMs={6400000}
      />
    )

    expect(screen.getByTestId('daily-waiting-empty-history')).toHaveTextContent(
      '沒有可顯示的判斷對照'
    )
    expect(screen.getByTestId('daily-waiting-weekly-hit-rate')).toHaveTextContent('—')
    expect(screen.getByTestId('daily-waiting-weekly-hit-rate-breakdown')).toHaveTextContent('—')
  })

  it('shows em-dash for portfolio float when holdings.length === 0 (independent of float value)', () => {
    // PR-C1 R3 — Codex retro review (2026-05-08) flagged that the previous
    // empty-state test bundled `holdings=[]` AND `portfolioFloat=null`, so it
    // could not isolate which condition triggered the em-dash. This test
    // proves the holdings-empty gate alone forces the dash, even when a
    // perfectly valid `portfolioFloat=12840` is supplied — protecting the
    // `hasHoldings ? formatSignedNumber(portfolioFloat) : '—'` invariant.
    render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={yesterdayReport}
        holdings={[]}
        weeklyHitRate={78}
        weeklyHitRateBreakdown={{ hits: 4, total: 5 }}
        portfolioFloat={12840}
        portfolioFloatPct={0.42}
        countdownToOpenMs={6400000}
      />
    )

    const heroCard = screen.getByTestId('daily-waiting-countdown-card')
    const floatLabel = within(heroCard).getByText('持倉浮動')
    expect(floatLabel.nextSibling?.textContent).toBe('—')
    // The 5-day hit rate is independent of holdings — should still render 78%.
    expect(screen.getByTestId('daily-waiting-weekly-hit-rate')).toHaveTextContent('78%')
  })

  // B-007 ext-2 R2 (Codex R1 P3 migration coverage): the archive
  // recovery day chip CSS was bumped from 36px → 44px to meet the
  // WCAG 2.5.5 + PR #224 R3 touch-target standard. Pre-fix value
  // (`min-height: 36px`) must not regress.
  it('B-007 ext-2 R2: `.daily-waiting-archive-recovery-day` ships min-height: 44px (≥ WCAG touch)', () => {
    const ruleMatch = cssSource.match(/\.daily-waiting-archive-recovery-day\s*\{([\s\S]*?)\}/)
    expect(ruleMatch).not.toBeNull()
    const rule = ruleMatch?.[1] || ''
    expect(rule).toContain('min-height: 44px')
    expect(rule).not.toContain('min-height: 36px')
  })

  it('does not mix waiting report float amount or weekly hit rate with live fallback props', () => {
    render(
      <DailyWaitingState
        dailyReport={{
          ...dailyReport,
          analysisStage: 'waiting',
          totalTodayPnl: 10000,
          weeklyHitRate: 80,
        }}
        yesterdayReport={null}
        holdings={[{ code: '2330' }]}
        portfolioFloat={-2000}
        portfolioFloatPct={-0.35}
        weeklyHitRate={40}
        weeklyHitRateBreakdown={{ hits: 2, total: 5 }}
      />
    )

    const heroCard = screen.getByTestId('daily-waiting-countdown-card')
    const floatLabel = within(heroCard).getByText('持倉浮動')
    expect(floatLabel.nextSibling?.textContent).toBe('+10,000')
    expect(screen.getByTestId('daily-waiting-portfolio-float-pct')).toHaveTextContent('—')
    expect(screen.getByTestId('daily-waiting-portfolio-float-pct')).not.toHaveTextContent('-0.35%')
    expect(screen.getByTestId('daily-waiting-weekly-hit-rate')).toHaveTextContent('80%')
    expect(
      screen.queryByTestId('daily-waiting-weekly-hit-rate-breakdown')?.textContent || ''
    ).not.toContain('2/5 天')
  })

  it.each([
    [
      'weekday morning',
      '2026-12-29T10:00:00+08:00',
      '12/29（二）22:35',
      (12 * 60 + 35) * 60 * 1000,
    ],
    [
      'weekday after 22:35',
      '2026-12-29T23:00:00+08:00',
      '12/30（三）22:35',
      (23 * 60 + 35) * 60 * 1000,
    ],
    [
      'Friday night skips weekend',
      '2026-12-18T23:00:00+08:00',
      '12/21（一）22:35',
      (2 * 24 * 60 + 23 * 60 + 35) * 60 * 1000,
    ],
    [
      'day before Constitution Day holiday',
      '2026-12-24T23:00:00+08:00',
      '12/28（一）22:35',
      (3 * 24 * 60 + 23 * 60 + 35) * 60 * 1000,
    ],
    [
      'Constitution Day holiday morning (HA repro)',
      '2026-12-25T10:00:00+08:00',
      '12/28（一）22:35',
      (3 * 24 * 60 + 12 * 60 + 35) * 60 * 1000,
    ],
    [
      'day before New Year holiday',
      '2026-12-31T23:00:00+08:00',
      '1/4（一）22:35',
      (3 * 24 * 60 + 23 * 60 + 35) * 60 * 1000,
    ],
  ])('D8 countdown target: %s', (_label, nowIso, expectedLabel, expectedMs) => {
    vi.useFakeTimers()
    const nowMs = Date.parse(nowIso)
    vi.setSystemTime(nowMs)

    expect(getMsUntilNextDailyRitual(nowMs)).toBe(expectedMs)
    render(
      <DailyWaitingState
        dailyReport={{ date: '2026/12/24', time: '22:35' }}
        yesterdayReport={null}
        holdings={[]}
      />
    )
    const card = screen.getByTestId('daily-waiting-countdown-card')
    expect(card).toHaveTextContent(expectedLabel)
    expect(card).not.toHaveTextContent('08:30')
  })
})
