// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DailyReportPanel } from '../../src/components/reports/DailyReportPanel.jsx'
import { __resetAuthSessionForTests, bootstrapAuthSession } from '../../src/lib/authSession.js'

const baseProps = {
  morningNote: null,
  analysisHistory: [],
  analyzing: false,
  analyzeStep: '',
  stressResult: null,
  stressTesting: false,
  dailyExpanded: false,
  setDailyExpanded: vi.fn(),
  runDailyAnalysis: vi.fn(),
  runStressTest: vi.fn(),
  closeStressResult: vi.fn(),
  newsEvents: [],
  setTab: vi.fn(),
  setExpandedNews: vi.fn(),
  maybeAutoConfirmDailyReport: vi.fn(),
  expandedStock: null,
  setExpandedStock: vi.fn(),
  strategyBrain: {},
  staleStatus: 'fresh',
  operatingContext: { portfolio: { id: 'me' }, portfolioLabel: '小奎主要投資' },
  holdings: [{ code: '2330', name: '台積電', industry: '半導體' }],
  totalVal: 1234567,
  portfolioName: '小奎主要投資',
}

function buildReport(overrides = {}) {
  return {
    id: 'daily-current',
    date: '2026/05/16',
    time: '18:40',
    totalTodayPnl: 5170,
    aiInsight: '今日台積電維持原計畫。',
    changes: [{ code: '2330', name: '台積電', changePct: 1.2, todayPnl: 1200 }],
    anomalies: [],
    eventCorrelations: [],
    eventAssessments: [],
    needsReview: [],
    analysisStage: 't1-confirmed',
    analysisStageLabel: '資料確認版',
    analysisStatus: 'succeeded',
    analysisVersion: 2,
    stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
    stockBreakdownRows: [
      { code: '2330', name: '台積電', signal: '穩 · 按計畫檢查', rowKind: 'signal' },
    ],
    injectedKnowledgeIds: ['current-kb'],
    ...overrides,
  }
}

function buildFailedDiagnosticReport(overrides = {}) {
  return buildReport({
    id: 'daily-failed-diagnostic',
    date: '2026/05/15',
    time: '18:05',
    aiInsight: '',
    analysisStatus: 'failed',
    _diagnosticOnly: true,
    aiError: { message: 'AI diagnostic run failed' },
    stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 0 },
    stockBreakdownRows: [],
    injectedKnowledgeIds: [],
    ...overrides,
  })
}

function buildCrossPortfolioEvents() {
  return [
    {
      eventId: '2026-05-20-earnings-2330',
      eventLabel: '2026-05-20 法說會 (台積電 2330)',
      dedupKey: '2026-05-20-earnings-1-2330',
      portfolios: [
        { id: 'me', name: '小奎主要投資', sharedStockCodes: ['2330'] },
        { id: 'family', name: '家庭組合', sharedStockCodes: ['2330'] },
      ],
    },
  ]
}

function makeMemoryStorage() {
  const store = new Map()
  return {
    get length() {
      return store.size
    },
    key(i) {
      return Array.from(store.keys())[i] ?? null
    },
    getItem(k) {
      return store.has(k) ? store.get(k) : null
    },
    setItem(k, v) {
      store.set(k, String(v))
    },
    removeItem(k) {
      store.delete(k)
    },
    clear() {
      store.clear()
    },
  }
}

function clickHelpfulFeedback() {
  const helpfulButton = screen
    .getAllByRole('button')
    .find((button) => button.textContent?.includes('👍'))
  expect(helpfulButton).toBeDefined()
  fireEvent.click(helpfulButton)
}

describe('components/DailyReportPanel', () => {
  let originalLocalStorage

  beforeEach(() => {
    originalLocalStorage = globalThis.localStorage
    globalThis.localStorage = makeMemoryStorage()
  })

  afterEach(() => {
    cleanup()
    __resetAuthSessionForTests()
    document.cookie = 'portfolio_auth_claim=; Max-Age=0; Path=/'
    vi.restoreAllMocks()
    globalThis.localStorage = originalLocalStorage
    // Charter P3 batch 2 R2 (Codex R1 P2): `commitArchiveDateSelection` now
    // persists archive selection to `?date=YYYY-MM-DD` via `replaceState`.
    // Without this cleanup, the URL set by one test (e.g. the "switches to
    // selected archive" test that fires a date-input change) bleeds into the
    // next test, where `getInitialSelectedArchiveDate` reads the stale param
    // and routes the panel to a different report.
    if (typeof window !== 'undefined' && window.history?.replaceState) {
      window.history.replaceState(null, '', window.location.pathname)
    }
  })

  it('feedback target switches to selected archive when archive date selected', () => {
    const archiveReport = buildReport({
      id: 'daily-archive',
      date: '2026/05/15',
      time: '18:10',
      aiInsight: '歷史摘要：台積電維持計畫。',
      injectedKnowledgeIds: ['archive-kb'],
    })

    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={buildReport()}
        analysisHistory={[archiveReport]}
      />
    )

    fireEvent.change(screen.getByTestId('daily-archive-date-input'), {
      target: { value: '2026-05-15' },
    })
    expect(screen.getByTestId('daily-ready-state')).toHaveTextContent('READY · 18:10 · 截至 5/15')

    clickHelpfulFeedback()

    const log = JSON.parse(localStorage.getItem('kb-feedback-log') || '[]')
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({
      analysisId: 'daily-archive',
      signal: 'helpful',
      date: '2026/05/15',
      injectedKnowledgeIds: ['archive-kb'],
    })
    expect(log[0].timestamp).toEqual(expect.any(Number))
  })

  it('feedback target falls back to panelDailyReport when no archive selected', () => {
    const currentReport = buildReport({
      id: 'daily-current-feedback',
      date: '2026/05/16',
      injectedKnowledgeIds: ['current-kb'],
    })
    const archiveReport = buildReport({
      id: 'daily-archive-feedback',
      date: '2026/05/15',
      injectedKnowledgeIds: ['archive-kb'],
    })

    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={currentReport}
        analysisHistory={[archiveReport]}
      />
    )

    clickHelpfulFeedback()

    const log = JSON.parse(localStorage.getItem('kb-feedback-log') || '[]')
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({
      analysisId: 'daily-current-feedback',
      signal: 'helpful',
      date: '2026/05/16',
      injectedKnowledgeIds: ['current-kb'],
    })
  })

  // Charter P3 batch 2 R2 fix (Codex R1 P1): when raw history dates are
  // ISO-hyphenated (`2026-05-15`) and the timeline picker sends slash form
  // (`2026/05/15`), `candidateArchiveReport` must normalize both sides so
  // the click actually routes to the archive instead of silently dropping
  // back to today. Without this fix, the user sees a visible button, clicks,
  // and nothing happens.
  it('R2: routes archive selection when raw history is ISO-hyphenated and click is slash', () => {
    const isoArchive = buildReport({
      id: 'iso-archive',
      // Raw history date uses ISO hyphen — different format from picker output.
      date: '2026-05-15',
      time: '17:55',
      aiInsight: 'ISO archive selected.',
    })

    render(
      <DailyReportPanel {...baseProps} dailyReport={buildReport()} analysisHistory={[isoArchive]} />
    )

    // Date input fires the slash-normalized value.
    fireEvent.change(screen.getByTestId('daily-archive-date-input'), {
      target: { value: '2026-05-15' },
    })

    // Archive is selected (5/15) — composer routed correctly despite format mismatch.
    expect(screen.getByTestId('daily-ready-state')).toHaveTextContent('READY · 17:55 · 截至 5/15')

    clickHelpfulFeedback()
    const log = JSON.parse(localStorage.getItem('kb-feedback-log') || '[]')
    expect(log[0]).toMatchObject({ analysisId: 'iso-archive' })
  })

  it('hides failed archive entries by default, then shows and selects them behind the toggle', () => {
    const currentReport = buildReport({
      id: 'daily-current-strict',
      date: '2026/05/16',
      time: '18:40',
      aiInsight: 'current report remains selected',
    })
    const failedArchive = buildFailedDiagnosticReport()

    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={currentReport}
        analysisHistory={[failedArchive]}
      />
    )

    const toggle = screen.getByTestId('daily-archive-diagnostic-toggle')
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(toggle).toHaveTextContent('顯示 failed 紀錄')
    expect(toggle).toHaveTextContent('failed 1')
    expect(screen.queryByRole('button', { name: '05/15' })).not.toBeInTheDocument()

    fireEvent.click(toggle)

    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('daily-ready-state')).toHaveTextContent('READY · 18:40 · 截至 5/16')
    expect(screen.getByTestId('daily-ready-state')).toHaveTextContent(
      'current report remains selected'
    )

    fireEvent.click(screen.getByRole('button', { name: '05/15' }))

    expect(screen.queryByTestId('daily-ready-state')).not.toBeInTheDocument()
    expect(screen.getByTestId('daily-partial-state')).toHaveTextContent('5/15 18:05')
    expect(screen.getByTestId('daily-analysis-error')).toHaveTextContent('有一次 AI 分析沒有完成')
  })

  it('persists the failed archive toggle per portfolio in localStorage', () => {
    const failedArchive = buildFailedDiagnosticReport()

    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={buildReport()}
        analysisHistory={[failedArchive]}
      />
    )

    fireEvent.click(screen.getByTestId('daily-archive-diagnostic-toggle'))

    expect(localStorage.getItem('pf-me-show-diagnostic-archive')).toBe('true')

    cleanup()
    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={buildReport()}
        analysisHistory={[failedArchive]}
      />
    )

    expect(screen.getByTestId('daily-archive-diagnostic-toggle')).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(screen.getByRole('button', { name: '05/15' })).toBeInTheDocument()
  })

  // Charter P3 batch 2 R2 fix (Codex R1 P2): archive selection must persist
  // to `?date=YYYY-MM-DD` URL so refresh/share/reopen doesn't drop the user
  // back into today's WAITING surface.
  it('R2: writes ?date=YYYY-MM-DD to URL when an archive date is selected', () => {
    const archiveReport = buildReport({
      id: 'url-persist-archive',
      date: '2026/05/14',
      aiInsight: 'archive content',
    })

    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={buildReport()}
        analysisHistory={[archiveReport]}
      />
    )

    expect(window.location.search).not.toContain('date=')

    fireEvent.change(screen.getByTestId('daily-archive-date-input'), {
      target: { value: '2026-05-14' },
    })

    // ISO form persisted to URL (NOT slash form — canonical URL is hyphen
    // per `getInitialSelectedArchiveDate`).
    expect(window.location.search).toContain('date=2026-05-14')
  })

  // Charter P3 batch 2 R4 fix (Qwen R3 F1): R3 cleared the URL `dailyDemoState`
  // but the in-memory `demoStateOverride` React state was already hydrated on
  // mount from that same URL param. When `commitArchiveDateSelection` runs via
  // a `DailyArchiveTimeline.onSelect` call (no wrapper), the override
  // persisted in memory → forced surface re-introduced through the
  // in-memory door. Fix: clear the React state inside the helper too.
  it('R4: archive selection via timeline clears in-memory demoStateOverride (not just URL)', () => {
    // Seed mount-time URL with the forced override.
    window.history.replaceState(null, '', '/?dailyDemoState=ready')

    const summaryArchive = buildReport({
      id: 'r4-summary-archive',
      date: '2026/05/11',
      // SUMMARY tier: no stockSignalMeta + no stockBreakdownRows → not full usable
      stockSignalMeta: { contractEnabled: true, targetCount: 0, validCount: 0 },
      stockBreakdownRows: [],
      analysisStatus: 'partial',
      aiInsight: 'partial summary content',
    })

    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={buildReport()}
        analysisHistory={[summaryArchive]}
      />
    )

    // Pre-click: demoStateOverride is 'ready' from URL → READY surface forced.
    expect(screen.getByTestId('daily-panel').getAttribute('data-daily-state')).toBe('ready')

    fireEvent.change(screen.getByTestId('daily-archive-date-input'), {
      target: { value: '2026-05-11' },
    })

    // After click: URL cleared AND in-memory override cleared → composer
    // routes to PARTIAL (the SUMMARY archive's natural tier).
    expect(window.location.search).not.toContain('dailyDemoState')
    expect(screen.getByTestId('daily-panel').getAttribute('data-daily-state')).toBe('partial')
  })

  // Charter P3 batch 2 R3 fix (Codex R2 P1.1): preserving `dailyDemoState`
  // on the URL would re-introduce the R1 B.4 forced-READY bug after refresh
  // (e.g. `?dailyDemoState=ready&date=...` on a SUMMARY archive would force
  // READY surface while composer expects PARTIAL). Must DELETE the param.
  it('R3: clears ?dailyDemoState when archive date is selected', () => {
    window.history.replaceState(null, '', '/?dailyDemoState=ready')

    const archiveReport = buildReport({
      id: 'r3-clear-demostate',
      date: '2026/05/12',
      aiInsight: 'archive content',
    })

    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={buildReport()}
        analysisHistory={[archiveReport]}
      />
    )

    fireEvent.change(screen.getByTestId('daily-archive-date-input'), {
      target: { value: '2026-05-12' },
    })

    expect(window.location.search).toContain('date=2026-05-12')
    expect(window.location.search).not.toContain('dailyDemoState')
  })

  // Charter P3 batch 2 R2/R3: R2 preserved all params; R3 (Codex R2 P1.1)
  // supersedes — `dailyDemoState` is now explicitly deleted (see "R3: clears
  // ?dailyDemoState" test). UNRELATED params still survive.
  it('R2/R3: preserves unrelated URL params (but strips dailyDemoState) when writing ?date=', () => {
    // Seed URL with an unrelated param + dailyDemoState to verify R3 behavior.
    window.history.replaceState(null, '', '/?expandedStock=2330&dailyDemoState=ready')

    const archiveReport = buildReport({
      id: 'preserve-params',
      date: '2026/05/13',
      aiInsight: 'preserve me',
    })

    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={buildReport()}
        analysisHistory={[archiveReport]}
      />
    )

    fireEvent.change(screen.getByTestId('daily-archive-date-input'), {
      target: { value: '2026-05-13' },
    })

    expect(window.location.search).toContain('date=2026-05-13')
    // Unrelated param survives
    expect(window.location.search).toContain('expandedStock=2330')
    // R3 fix: dailyDemoState is intentionally stripped to prevent forced-surface
    // override from contradicting the selected archive's natural tier
    expect(window.location.search).not.toContain('dailyDemoState')
  })

  it('renders cross-portfolio events section when multi-portfolio user', () => {
    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={buildReport({ crossPortfolioEvents: buildCrossPortfolioEvents() })}
      />
    )

    expect(screen.getByTestId('daily-cross-portfolio-events')).toHaveTextContent('跨組合事件')
    expect(screen.getByTestId('daily-cross-portfolio-events')).toHaveTextContent(
      '2026-05-20 法說會 (台積電 2330)'
    )
    expect(screen.getByTestId('daily-cross-portfolio-events')).toHaveTextContent('家庭組合')
  })

  it('hides cross-portfolio section for single-portfolio user', () => {
    render(<DailyReportPanel {...baseProps} dailyReport={buildReport()} />)

    expect(screen.queryByTestId('daily-cross-portfolio-events')).not.toBeInTheDocument()
  })

  it('lets a bootstrap-ready user open research despite an expired readable legacy alias', async () => {
    document.cookie = `portfolio_auth_claim=${encodeURIComponent(
      JSON.stringify({ exp: 1 })
    )}; Path=/`
    await bootstrapAuthSession({
      fetchImpl: vi.fn(async () => ({ ok: true, status: 200 })),
      timeoutMs: 0,
    })
    const setTab = vi.fn()

    render(<DailyReportPanel {...baseProps} setTab={setTab} dailyReport={buildReport()} />)
    fireEvent.click(screen.getByTestId('go-research-btn'))

    expect(setTab).toHaveBeenCalledWith('research')
    expect(screen.queryByText('需要登入後才能用')).not.toBeInTheDocument()
  })

  // Audit Phase 2B R2 (Codex R1 P1) — stage routing previously read
  // `panelDailyReport?.analysisStage` so a t0 panel head forced a
  // selected t1 archive into partial state. Now routing reads
  // `selectedRitualReport?.analysisStage`.
  it('does not let a t0 panel head force a selected t1 archive into partial state', () => {
    const todayPreliminary = buildReport({
      id: 'daily-today-t0',
      date: '2026/05/16',
      analysisStage: 't0-preliminary',
      analysisStageLabel: '收盤快版',
    })
    const confirmedArchive = buildReport({
      id: 'daily-archive-t1',
      date: '2026/05/15',
      time: '18:10',
      analysisStage: 't1-confirmed',
      analysisStageLabel: '資料確認版',
      aiInsight: 'confirmed archive insight',
    })

    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={todayPreliminary}
        analysisHistory={[confirmedArchive]}
      />
    )

    fireEvent.change(screen.getByTestId('daily-archive-date-input'), {
      target: { value: '2026-05-15' },
    })

    // The archive's t1-confirmed stage should keep the panel in ready
    // state, regardless of the head being t0-preliminary.
    expect(screen.getByTestId('daily-ready-state')).toBeInTheDocument()
    expect(screen.getByTestId('daily-ready-state')).toHaveTextContent('confirmed archive insight')
  })

  it('renders one archive date when same-date t0 and t1 history records are retained', () => {
    const preliminaryArchive = buildReport({
      id: 'daily-archive-t0-retained',
      date: '2026/05/15',
      time: '14:30',
      analysisStage: 't0-preliminary',
      analysisStageLabel: '收盤快版',
      analysisVersion: 1,
      aiInsight: 'preliminary archive insight',
    })
    const confirmedArchive = buildReport({
      id: 'daily-archive-t1-retained',
      date: '2026/05/15',
      time: '21:30',
      analysisStage: 't1-confirmed',
      analysisStageLabel: '資料確認版',
      analysisVersion: 1,
      aiInsight: 'confirmed archive insight',
    })

    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={buildReport()}
        analysisHistory={[preliminaryArchive, confirmedArchive]}
      />
    )

    const archiveDateButtons = screen.getAllByRole('button', { name: '05/15' })
    expect(archiveDateButtons).toHaveLength(1)

    fireEvent.click(archiveDateButtons[0])

    expect(screen.getByTestId('daily-ready-state')).toHaveTextContent('READY · 21:30 · 截至 5/15')
    expect(screen.getByTestId('daily-ready-state')).toHaveTextContent('confirmed archive insight')
    expect(screen.getByTestId('daily-ready-state')).not.toHaveTextContent(
      'preliminary archive insight'
    )
  })

  it('renders incoming portfolioFloatPct (+1.96%) and never falls back to totalTodayPnl / totalVal (+1.92%)', () => {
    const { rerender } = render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={null}
        totalVal={104000}
        portfolioFloat={2000}
        portfolioFloatPct={1.960784}
      />
    )

    expect(screen.getByTestId('daily-waiting-portfolio-float-pct')).toHaveTextContent('+1.96%')
    expect(screen.getByTestId('daily-waiting-portfolio-float-pct')).not.toHaveTextContent('1.92%')

    rerender(
      <DailyReportPanel
        {...baseProps}
        dailyReport={null}
        totalVal={104000}
        portfolioFloat={2000}
        portfolioFloatPct={null}
      />
    )

    expect(screen.getByTestId('daily-waiting-portfolio-float-pct')).toHaveTextContent('—')
    expect(screen.getByTestId('daily-waiting-portfolio-float-pct')).not.toHaveTextContent('1.92%')
  })

  it('PD-85 #12/#13: treats formatted finmindDataCount="1,234" as fundamentals evidence and renders 檔數不明 for unreadable legacy validCount', () => {
    const { container } = render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={buildReport({
          finmindDataCount: '1,234',
          fundamentalSummary: '',
          fundamentalInsight: '',
          finmind: null,
          analysisStatus: 'partial',
          stockBreakdownRows: [],
          stockSignalMeta: {
            contractEnabled: true,
            targetCount: 5,
            validCount: '—',
            source: 'legacy-upgrade',
          },
        })}
        analyzing
        analyzeStep="AI 策略分析中..."
      />
    )

    const fundamentalsDot = container.querySelector('[data-source-key="fundamentals"]')
    expect(fundamentalsDot).toHaveAttribute('data-source-state', 'complete')
    expect(container.textContent || '').toContain('檔數不明')
    expect(container.textContent || '').not.toContain('0 / 5 檔')
  })

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty string', ''],
    ['em-dash', '—'],
    ['formatted 1,234', '1,234'],
  ])(
    'PD-85 #17: DailyReportPanel displays newer same-day report (+999) when id=%s',
    (_label, badId) => {
      const older = buildReport({
        id: 100,
        date: '2026/05/16',
        time: '14:30',
        analysisVersion: 1,
        totalTodayPnl: 100,
        aiInsight: 'older insight 100',
      })
      const newer = buildReport({
        date: '2026/05/16',
        time: '18:40',
        analysisVersion: 1,
        totalTodayPnl: 999,
        aiInsight: 'newer insight 999',
      })
      if (badId !== undefined) newer.id = badId
      else delete newer.id

      render(
        <DailyReportPanel {...baseProps} dailyReport={older} analysisHistory={[older, newer]} />
      )

      expect(screen.getByTestId('daily-ready-state')).toHaveTextContent('newer insight 999')
      expect(screen.getByTestId('daily-ready-state')).not.toHaveTextContent('older insight 100')
    }
  )
})
