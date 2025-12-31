// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  AIInsightSection,
  DailyReportPanel,
} from '../../src/components/reports/DailyReportPanel.jsx'
import { ANALYZE_EMPTY_TEXT_MESSAGE } from '../../src/lib/analyzeRequest.js'

const baseProps = {
  morningNote: null,
  analysisHistory: [
    { id: 'h1', date: '2026/04/25', hitRate: 80, eventAssessments: [{ correct: true }] },
  ],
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
  operatingContext: { portfolio: { id: 'me' }, portfolioLabel: '我的組合' },
}

function fullDailyReport(overrides = {}) {
  return {
    analysisStage: 't1-confirmed',
    analysisStatus: 'succeeded',
    stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
    stockBreakdownRows: [
      {
        code: '2330',
        name: '台積電',
        signal: '穩 · 按計畫檢查',
        rowKind: 'signal',
      },
    ],
    ...overrides,
  }
}

describe('components/Daily ritual', () => {
  it('renders the complete close ritual above the detailed report', async () => {
    render(
      <DailyReportPanel
        {...baseProps}
        historyReadings={{
          activePortfolioId: 'me',
          fields: {
            analysisHistory: {
              portfolioId: 'me',
              selected: {
                status: 'confirmed',
                portfolioId: 'me',
                requestId: 1,
                dataVersion: 1,
                value: [
                  fullDailyReport({
                    id: 'qualified-history',
                    date: '2026/05/29',
                    marketDate: '2026/05/29',
                    aiInsight: '歷史完整盤後',
                    changes: [{ code: '2330', changePct: 1, todayPnl: 1 }],
                    finmindConfirmation: { status: 'confirmed', confirmedDatasets: 1 },
                    eventAssessments: [{ correct: true }],
                  }),
                ],
              },
              latestAttempt: {
                portfolioId: 'me',
                requestId: 1,
                status: 'confirmed',
                selectedRequestId: 1,
                selectedDataVersion: 1,
              },
            },
          },
        }}
        historyServerToday="2026-05-29"
        dailyReport={fullDailyReport({
          id: 'daily-ritual',
          date: '2026/04/26',
          time: '18:40',
          totalTodayPnl: 100,
          aiInsight: '今日收盤摘要：先確認事件，再看風險。',
          changes: [{ code: '2330', name: '台積電', changePct: 2.1, todayPnl: 100 }],
          anomalies: [],
          eventCorrelations: [],
          eventAssessments: [],
          needsReview: [],
          analysisStage: 't1-confirmed',
        })}
      />
    )

    expect(screen.getByTestId('daily-ready-state')).toBeInTheDocument()
    expect(screen.getByTestId('daily-ritual-hero')).toBeInTheDocument()
    expect(screen.getByTestId('daily-pillars')).toBeInTheDocument()
    expect(screen.getByTestId('daily-holding-actions')).toHaveTextContent('台積電')
    expect(screen.getByTestId('daily-archive-timeline')).toBeInTheDocument()
    const historySection = screen.getByTestId('daily-hit-history-section')
    expect(historySection.hidden).toBe(true)
    fireEvent.click(screen.getByTestId('daily-hit-history-toggle'))
    expect(await within(historySection).findByTestId('daily-hit-rate-chart')).toBeInTheDocument()
    // DAILY 契約 7: without HPI wiring the print button waits out the 1200 ms gate before it prints
    expect(screen.getByTestId('daily-ready-action-row')).toHaveTextContent('大盤比較載入中…')
    await waitFor(() =>
      expect(screen.getByTestId('daily-ready-action-row')).toHaveTextContent('輸出今日 PDF')
    )
  })

  it("keeps a sticky 'legacy' report out of the READY surface", () => {
    render(
      <DailyReportPanel
        {...baseProps}
        staleStatus="fresh"
        dailyReport={fullDailyReport({
          id: 'daily-legacy-sticky',
          date: '2026/04/26',
          time: '18:40',
          totalTodayPnl: 100,
          aiInsight: '今日收盤摘要：先確認事件，再看風險。',
          changes: [{ code: '2330', name: '台積電', changePct: 2.1, todayPnl: 100 }],
          anomalies: [],
          eventCorrelations: [],
          eventAssessments: [],
          needsReview: [],
          analysisStage: 'legacy',
        })}
      />
    )

    const panel = screen.getByTestId('daily-panel')
    expect(panel).toHaveAttribute('data-daily-state', 'partial')
    expect(screen.getByTestId('daily-partial-state')).toBeInTheDocument()
    expect(screen.queryByTestId('daily-ready-state')).not.toBeInTheDocument()
    // Fresh staleStatus + legacy stage must NOT trigger the accuracy gate
    // (it's reserved for stale/missing or t0-preliminary).
    expect(screen.queryByTestId('accuracy-gate-block')).not.toBeInTheDocument()
  })

  it("renders a partial fallback for a 'legacy' report missing per-stock fields", () => {
    render(
      <DailyReportPanel
        {...baseProps}
        staleStatus="fresh"
        dailyReport={{
          id: 'daily-legacy-missing-fields',
          date: '2026/04/26',
          time: '18:40',
          aiInsight: '今日先看大盤，個股拆解資料還在補齊。',
          analysisStage: 'legacy',
          // intentionally NO changes / eventCorrelations / eventAssessments
        }}
      />
    )

    expect(screen.getByTestId('daily-panel')).toHaveAttribute('data-daily-state', 'partial')
    expect(screen.getByTestId('daily-partial-state')).toBeInTheDocument()
    expect(screen.queryByTestId('daily-ready-state')).not.toBeInTheDocument()
  })

  it('shows completed ritual steps without mock timing in ready state', () => {
    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={fullDailyReport({
          id: 'daily-ritual-ready',
          date: '2026/04/26',
          time: '18:40',
          totalTodayPnl: 100,
          aiInsight: '今日收盤摘要：先確認事件，再看風險。',
          changes: [{ code: '2330', name: '台積電', changePct: 2.1, todayPnl: 100 }],
          anomalies: [],
          eventCorrelations: [],
          eventAssessments: [],
          needsReview: [],
          analysisStage: 't1-confirmed',
        })}
      />
    )

    expect(screen.queryByText('13:36 · 2.4s')).not.toBeInTheDocument()
    expect(screen.getAllByText('18:40').length).toBeGreaterThan(0)
    expect(screen.getAllByText('AI 拆解完成').length).toBeGreaterThan(0)
  })

  it('renders the full AI markdown report in V3 tone without requiring the details toggle', () => {
    render(
      <DailyReportPanel
        {...baseProps}
        dailyExpanded={false}
        dailyReport={fullDailyReport({
          id: 'daily-markdown-report',
          date: '2026/05/01',
          time: '18:40',
          totalTodayPnl: 1452,
          aiInsight: [
            '# 今日收盤報告',
            '',
            '台達電與華通撐住主線，這段完整報告不應被收起或用純文字顯示 markdown。',
            '',
            '## 今日重點',
            '- 第一點：權證波動放大，但主線仍在伺服器電源與 PCB。',
            '- 第二點：若明天量縮，先看是否守住月線。',
            '',
            '| 股票 | 觀察 | 下一步 |',
            '| --- | --- | --- |',
            '| 2330 | 先進製程長句長句長句 | 等待法說確認 |',
            '| 2313 | PCB 族群補漲 | 不追高 |',
          ].join('\n'),
          changes: [{ code: '2330', name: '台積電', changePct: 2.1, todayPnl: 100 }],
          anomalies: [],
          eventCorrelations: [],
          eventAssessments: [],
          needsReview: [],
          analysisStage: 't1-confirmed',
        })}
      />
    )

    const hero = screen.getByTestId('daily-ritual-hero')
    expect(hero.textContent).not.toContain('# 今日收盤報告')
    expect(hero.textContent).not.toContain('今日收盤報告')
    expect(hero.textContent).not.toContain('| 股票 |')

    const reportCard = screen.getByTestId('daily-ai-report-card')
    expect(reportCard).toHaveTextContent('收盤分析報告')
    expect(reportCard).toHaveTextContent('今日收盤報告')
    expect(reportCard).toHaveTextContent('第一點：權證波動放大')
    expect(reportCard).toHaveTextContent('PCB 族群補漲')
    expect(within(reportCard).getAllByRole('heading', { level: 1 })).toHaveLength(1)
    const reportMarkdown = within(reportCard).getByTestId('daily-ai-report-markdown')
    expect(reportMarkdown.getAttribute('style')).toContain('max-height: none')
    expect(reportMarkdown.getAttribute('style')).toContain('overflow: visible')
    expect(within(reportCard).getByTestId('markdown-table-scroll')).toBeInTheDocument()
    expect(screen.getByTestId('daily-pillars').textContent).not.toContain('#')
  })

  it('does not parse half-streamed daily markdown into broken report tables', () => {
    render(
      <DailyReportPanel
        {...baseProps}
        dailyExpanded={false}
        dailyReport={fullDailyReport({
          id: 'daily-streaming-markdown-report',
          date: '2026/05/01',
          time: '18:40',
          totalTodayPnl: 1452,
          streaming: true,
          aiInsight: [
            '# 今日收盤報告',
            '',
            '台達電與華通撐住主線。',
            '',
            '| 股票 | 觀察 | 下一步 |',
          ].join('\n'),
          changes: [{ code: '2330', name: '台積電', changePct: 2.1, todayPnl: 100 }],
          anomalies: [],
          eventCorrelations: [],
          eventAssessments: [],
          needsReview: [],
          analysisStage: 't1-confirmed',
        })}
      />
    )

    const reportCard = screen.getByTestId('daily-ai-report-card')
    expect(within(reportCard).getByTestId('daily-ai-report-stream')).toBeInTheDocument()
    expect(within(reportCard).queryByTestId('markdown-table-scroll')).not.toBeInTheDocument()
    expect(within(reportCard).queryByRole('table')).not.toBeInTheDocument()
  })

  it('falls back to a truthful completed label when ready report time is missing', () => {
    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={fullDailyReport({
          id: 'daily-ritual-ready-no-time',
          date: '2026/04/26',
          totalTodayPnl: 100,
          aiInsight: '今日收盤摘要：先確認事件，再看風險。',
          changes: [{ code: '2330', name: '台積電', changePct: 2.1, todayPnl: 100 }],
          anomalies: [],
          eventCorrelations: [],
          eventAssessments: [],
          needsReview: [],
          analysisStage: 't1-confirmed',
        })}
      />
    )

    expect(screen.queryByText('13:36 · 2.4s')).not.toBeInTheDocument()
    expect(screen.getByText('已產出')).toBeInTheDocument()
    expect(screen.getAllByText('AI 拆解完成').length).toBeGreaterThan(0)
  })

  it('surfaces ready-state transient analysis errors with retry action', () => {
    const runDailyAnalysis = vi.fn()

    render(
      <DailyReportPanel
        {...baseProps}
        runDailyAnalysis={runDailyAnalysis}
        dailyReport={{
          id: 'daily-ready-error',
          date: '2026/04/26',
          time: '18:40',
          totalTodayPnl: 100,
          aiInsight: '上一版摘要仍可閱讀。',
          aiError: {
            message: 'AI 分析暫時沒有完成，請稍後再試。',
            status: 500,
            code: null,
          },
          changes: [{ code: '2330', name: '台積電', changePct: 2.1, todayPnl: 100 }],
          anomalies: [],
          eventCorrelations: [],
          eventAssessments: [],
          needsReview: [],
          analysisStage: 't1-confirmed',
        }}
      />
    )

    expect(screen.getByTestId('daily-analysis-error')).toHaveTextContent('有一次 AI 分析沒有完成')
    expect(screen.getByTestId('daily-analysis-error')).not.toHaveTextContent(
      /Error:|Missing|invalid|claim/i
    )
    fireEvent.click(screen.getByRole('button', { name: '重新開始 AI 分析' }))
    expect(runDailyAnalysis).toHaveBeenCalledTimes(1)
  })

  it('keeps curated empty-response analysis copy visible instead of falling back', () => {
    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={{
          id: 'daily-empty-response-error',
          date: '2026/04/26',
          time: '18:40',
          totalTodayPnl: 100,
          aiInsight: '',
          aiError: {
            message: ANALYZE_EMPTY_TEXT_MESSAGE,
            status: null,
            code: null,
            publicMessage: ANALYZE_EMPTY_TEXT_MESSAGE,
          },
          changes: [{ code: '2330', name: '台積電', changePct: 2.1, todayPnl: 100 }],
          anomalies: [],
          eventCorrelations: [],
          eventAssessments: [],
          needsReview: [],
          analysisStage: 't0-preliminary',
        }}
      />
    )

    expect(screen.getByTestId('daily-analysis-error')).toHaveTextContent(ANALYZE_EMPTY_TEXT_MESSAGE)
    expect(screen.getByTestId('daily-analysis-error')).not.toHaveTextContent(
      'AI 分析暫時沒有完成，請稍後再試。'
    )
  })

  it('routes timeout and quota analysis errors through accuracy gates with specific copy', () => {
    const { rerender } = render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={{
          id: 'daily-timeout-error',
          date: '2026/04/26',
          time: '18:40',
          totalTodayPnl: 100,
          aiError: {
            message: 'AI 分析逾時，請稍後再試。',
            status: 504,
            code: null,
          },
          changes: [{ code: '2330', name: '台積電', changePct: 2.1, todayPnl: 100 }],
          anomalies: [],
          eventCorrelations: [],
          eventAssessments: [],
          needsReview: [],
          analysisStage: 't0-preliminary',
        }}
      />
    )

    expect(screen.getByTestId('accuracy-gate-block')).toHaveAttribute('data-reason', 'api-timeout')
    expect(screen.getByTestId('accuracy-gate-block')).toHaveTextContent('逾時')
    expect(screen.queryByTestId('daily-analysis-error')).not.toBeInTheDocument()

    rerender(
      <DailyReportPanel
        {...baseProps}
        dailyReport={{
          id: 'daily-quota-error',
          date: '2026/04/26',
          time: '18:40',
          totalTodayPnl: 100,
          aiError: {
            message: '模型額度暫時卡住，晚一點再試。',
            status: 429,
            code: null,
          },
          changes: [{ code: '2330', name: '台積電', changePct: 2.1, todayPnl: 100 }],
          anomalies: [],
          eventCorrelations: [],
          eventAssessments: [],
          needsReview: [],
          analysisStage: 't0-preliminary',
        }}
      />
    )

    expect(screen.getByTestId('accuracy-gate-block')).toHaveAttribute(
      'data-reason',
      'quota-exceeded'
    )
    expect(screen.getByTestId('accuracy-gate-block')).toHaveTextContent('額度')
    expect(screen.queryByTestId('daily-analysis-error')).not.toBeInTheDocument()
  })

  it('routes auth analysis errors to a retryable gate without leaking backend text', () => {
    const runDailyAnalysis = vi.fn()

    render(
      <DailyReportPanel
        {...baseProps}
        runDailyAnalysis={runDailyAnalysis}
        dailyExpanded={true}
        dailyReport={{
          id: 'daily-auth-error',
          date: '2026/04/26',
          time: '18:40',
          totalTodayPnl: 100,
          aiError: {
            message: '需要重新登入後才能開始 AI 分析。',
            status: 401,
            code: 'missing_auth_claim',
          },
          changes: [{ code: '2330', name: '台積電', changePct: 2.1, todayPnl: 100 }],
          anomalies: [],
          eventCorrelations: [],
          eventAssessments: [],
          needsReview: [],
          analysisStage: 't0-preliminary',
        }}
      />
    )

    expect(screen.getByTestId('accuracy-gate-block')).toHaveAttribute(
      'data-reason',
      'auth-required'
    )
    expect(screen.getAllByTestId('accuracy-gate-block')).toHaveLength(1)
    expect(screen.getByTestId('accuracy-gate-retry')).toBeInTheDocument()
    expect(screen.queryByTestId('accuracy-gate-login')).not.toBeInTheDocument()
    expect(screen.queryByTestId('daily-analysis-error')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '重新開始 AI 分析' })).not.toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(
      /Error:|Missing|invalid|claim|Unauthorized|錯誤原因|前往登入/i
    )
    fireEvent.click(screen.getByTestId('accuracy-gate-retry'))
    expect(runDailyAnalysis).toHaveBeenCalledTimes(1)
  })

  it('keeps AIInsightSection no-insight state empty so errors cannot leak through it', () => {
    const { container } = render(<AIInsightSection insight="" date="2026/04/26" time="18:40" />)

    expect(screen.queryByTestId('accuracy-gate-block')).not.toBeInTheDocument()
    expect(container).toBeEmptyDOMElement()
  })

  it('does not expose per-holding ritual actions in insider-compressed mode', () => {
    render(
      <DailyReportPanel
        {...baseProps}
        viewMode="insider-compressed"
        dailyReport={fullDailyReport({
          id: 'daily-ritual',
          date: '2026/04/26',
          totalTodayPnl: 100,
          aiInsight: '組合層級摘要。',
          changes: [{ code: '2330', name: '台積電', changePct: 2.1, todayPnl: 100 }],
          anomalies: [],
          eventCorrelations: [],
          eventAssessments: [],
          needsReview: [],
          analysisStage: 't1-confirmed',
        })}
      />
    )

    expect(screen.getByTestId('daily-ritual-hero')).toBeInTheDocument()
    expect(screen.queryByTestId('daily-holding-actions')).not.toBeInTheDocument()
    expect(screen.queryByText('台積電')).not.toBeInTheDocument()
  })

  it('indexes older daily history and switches to a specific date from the calendar input', () => {
    const history = Array.from({ length: 10 }, (_, index) => {
      const day = String(25 - index).padStart(2, '0')
      return fullDailyReport({
        id: `h-${index}`,
        date: `2026/04/${day}`,
        aiInsight: `第 ${index + 1} 天歷史摘要`,
        hitRate: 80 - index,
        eventAssessments: [],
      })
    })

    render(
      <DailyReportPanel
        {...baseProps}
        analysisHistory={history}
        dailyReport={fullDailyReport({
          id: 'daily-current',
          date: '2026/04/26',
          aiInsight: '今日摘要',
          totalTodayPnl: 0,
          changes: [],
          anomalies: [],
          eventCorrelations: [],
          eventAssessments: [],
          needsReview: [],
          analysisStage: 't1-confirmed',
        })}
      />
    )

    const archive = screen.getByTestId('daily-archive-timeline')
    expect(
      within(archive).getByText('已建立 11 天索引，較早日期可用日曆切換。')
    ).toBeInTheDocument()
    expect(within(archive).queryByText('04/18')).not.toBeInTheDocument()

    fireEvent.change(screen.getByTestId('daily-archive-date-input'), {
      target: { value: '2026-04-18' },
    })

    expect(screen.getAllByText('第 8 天歷史摘要').length).toBeGreaterThan(0)
  })

  // Phase 4A-ext F2 (Codex + Qwen R1 design consensus) — visible-report
  // unification across WAITING/PARTIAL/READY. Pre-F2 the 3 surfaces drew
  // from different sources (`panelDailyReport` for WAITING/PARTIAL,
  // `selectedRitualReport` for READY). With an archive selected, the
  // dates drifted across the same screen. These tests lock the unified
  // behavior post-F2.

  it('F2 · selected FULL archive · state + data section + meta-disclosure unified', () => {
    const history = [
      fullDailyReport({
        id: 'archive-full',
        date: '2026/04/22',
        time: '18:40',
        aiInsight: '存檔日報的 AI 摘要 (archive insight)',
        eventAssessments: [{ correct: true }],
        stockSignalMeta: {
          source: 'ai-stock-signals',
          contractEnabled: true,
          targetCount: 1,
          validCount: 1,
        },
      }),
    ]
    const { container } = render(
      <DailyReportPanel
        {...baseProps}
        analysisHistory={history}
        dailyReport={fullDailyReport({
          id: 'daily-current',
          date: '2026/04/26',
          time: '18:40',
          aiInsight: '今日 panel AI 摘要 (panel insight)',
          eventAssessments: [],
          analysisStage: 't1-confirmed',
          stockSignalMeta: {
            source: 'ai-stock-signals',
            contractEnabled: true,
            targetCount: 1,
            validCount: 1,
          },
        })}
      />
    )

    fireEvent.change(screen.getByTestId('daily-archive-date-input'), {
      target: { value: '2026-04-22' },
    })

    // Archive's content drives the state surface AND the disclosure
    // metadata (post-R3 swap). Panel insight no longer appears anywhere.
    expect(screen.getByTestId('daily-panel')).toHaveAttribute('data-daily-state', 'ready')
    expect(screen.getAllByText('存檔日報的 AI 摘要 (archive insight)').length).toBeGreaterThan(0)
    const metaDisclosure = screen.getByTestId('daily-ready-meta-disclosure')
    expect(within(metaDisclosure).getByText('2026/04/22 收盤分析')).toBeInTheDocument()
    expect(
      within(metaDisclosure).getByText('存檔日報的 AI 摘要 (archive insight)')
    ).toBeInTheDocument()
    expect(container.textContent).not.toContain('今日 panel AI 摘要 (panel insight)')
  })

  it('F2 · selected UNUSABLE archive (with genuine signals) falls back to panel; archive content NOT in DOM', () => {
    // Codex R2 P2: pre-R3 fixture lacked `stockSignalMeta` so it was
    // filtered out of composer before selection — the test passed
    // trivially. R3 fixture has genuine signals AND analysisStatus
    // 'failed' so it survives the composer filter but resolves to
    // UNUSABLE tier, exercising the real fallback path.
    const archiveLeakInsight = '存檔失敗 archive insight F2-PROBE-UNUSABLE-LEAK'
    const unusableArchive = fullDailyReport({
      id: 'archive-unusable',
      date: '2026/04/20',
      time: '18:40',
      analysisStage: 't1-confirmed',
      analysisStatus: 'failed', // → tier === UNUSABLE
      aiInsight: archiveLeakInsight,
      aiError: { message: 'archive analysis failed' },
      eventAssessments: [],
    })
    const { container } = render(
      <DailyReportPanel
        {...baseProps}
        analysisHistory={[unusableArchive]}
        dailyReport={fullDailyReport({
          id: 'daily-current',
          date: '2026/04/26',
          time: '18:40',
          aiInsight: '今日 panel AI 摘要',
          eventAssessments: [],
          analysisStage: 't1-confirmed',
        })}
      />
    )

    fireEvent.change(screen.getByTestId('daily-archive-date-input'), {
      target: { value: '2026-04-20' },
    })

    // R4 (Codex R3 P1): with R4's pre-composer date filter, an UNUSABLE
    // archive selection is treated as if no archive was selected. The
    // composer routes from panel → `dailyRitual.state === 'ready'` →
    // READY surface renders with panel data. User keeps READY
    // affordances (PDF, actions) instead of being silently demoted to
    // PARTIAL while panel had a full report.
    expect(container.textContent).not.toContain(archiveLeakInsight)
    expect(screen.getByTestId('daily-panel')).toHaveAttribute('data-daily-state', 'ready')
    expect(screen.getByTestId('daily-ready-state')).toBeInTheDocument()
  })

  it('F2 · insider-compressed + selected FULL archive · state surface stays null (no archive content)', () => {
    // Codex R2 P2: pre-R3 test never actually fired date selection.
    // R3 retarget: F2 controls the *state surface* (WAITING/PARTIAL/READY
    // components) via `stateSurfaceReport`. The legacy fallback's
    // composer-derived content (DailyHero / AIInsightSection / etc.)
    // is outside F2 scope and leaks pre-existing archive content in
    // compressed mode — tracked for Phase 4A-ext F1. This test pins
    // F2's actual contract: the state surface element never contains
    // archive text in compressed mode.
    const archiveLeakText = '存檔 archive 機密敏感資料 F2-LEAK-PROBE-ARCHIVE'
    const history = [
      fullDailyReport({
        id: 'archive-full-insider',
        date: '2026/04/22',
        time: '18:40',
        aiInsight: archiveLeakText,
        eventAssessments: [{ correct: true }],
        stockSignalMeta: {
          source: 'ai-stock-signals',
          contractEnabled: true,
          targetCount: 1,
          validCount: 1,
        },
      }),
    ]
    const { container } = render(
      <DailyReportPanel
        {...baseProps}
        viewMode="insider-compressed"
        analysisHistory={history}
        dailyReport={fullDailyReport({
          id: 'daily-current',
          date: '2026/04/26',
          time: '18:40',
          aiInsight: '今日 panel insight',
          eventAssessments: [],
          analysisStage: 't1-confirmed',
          stockSignalMeta: {
            source: 'ai-stock-signals',
            contractEnabled: true,
            targetCount: 1,
            validCount: 1,
          },
        })}
      />
    )

    // Fire archive selection (without this, the test would be trivial).
    const dateInput = screen.queryByTestId('daily-archive-date-input')
    if (dateInput) {
      fireEvent.change(dateInput, { target: { value: '2026-04-22' } })
    }

    // F2 R4: compressed mode also pre-filters the archive date to '',
    // so the composer routes from panel — `dailyRitual.hero.text` and
    // `copyText` are panel-derived, never archive. Combined with the
    // state-surface `null` boundary, archive content cannot reach the
    // visible DOM.
    expect(container.textContent).not.toContain(archiveLeakText)
    expect(screen.queryByTestId('daily-waiting-state')).not.toBeInTheDocument()
    expect(screen.queryByTestId('daily-partial-state')).not.toBeInTheDocument()
    expect(screen.queryByTestId('daily-ready-state')).not.toBeInTheDocument()
  })

  it('hides per-holding actions and stale advice while waiting for tomorrow data', () => {
    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={{
          id: 'daily-waiting',
          waiting: true,
          date: '2026/04/26',
          time: '18:40',
          totalTodayPnl: 100,
          changes: [{ code: '2330', name: '台積電', changePct: 9.1, todayPnl: 100 }],
          anomalies: [],
          eventCorrelations: [],
          eventAssessments: [],
          needsReview: [],
          analysisStage: 't0-preliminary',
        }}
      />
    )

    expect(screen.getByTestId('daily-waiting-state')).toHaveTextContent(
      '目前沒有可顯示的最新收盤分析。'
    )
    expect(screen.queryByTestId('daily-holding-actions')).not.toBeInTheDocument()
    expect(screen.queryByTestId('daily-hit-rate-chart')).not.toBeInTheDocument()
    expect(screen.queryByTestId('daily-waiting-review-cta')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '補登今日成交 →' })).toBeInTheDocument()
    expect(screen.queryByText('減碼分批')).not.toBeInTheDocument()
  })

  it('keeps the canonical waiting action focused on trade capture while events auto-verify', () => {
    const runDailyAnalysis = vi.fn()
    const setTab = vi.fn()

    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={null}
        runDailyAnalysis={runDailyAnalysis}
        setTab={setTab}
        newsEvents={[
          {
            id: 'event-auto-verify',
            title: '法說會結果待驗證',
            date: '2026/04/10',
            stocks: ['台積電 2330'],
            status: 'tracking',
            pred: 'up',
          },
        ]}
      />
    )

    expect(screen.queryByTestId('daily-waiting-review-cta')).not.toBeInTheDocument()
    expect(screen.queryByText('尚未驗證的事件 · 1件')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '開始今日收盤分析' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '補登今日成交 →' }))
    expect(runDailyAnalysis).not.toHaveBeenCalled()
    expect(setTab).toHaveBeenCalledWith('trade')
  })

  it('keeps the stale-report waiting action on trade capture even when events need verification', () => {
    const runDailyAnalysis = vi.fn()
    const setTab = vi.fn()

    render(
      <DailyReportPanel
        {...baseProps}
        runDailyAnalysis={runDailyAnalysis}
        setTab={setTab}
        newsEvents={[
          {
            id: 'event-stale-report',
            title: '營收公告待驗證',
            date: '2026/04/10',
            stocks: ['聯發科 2454'],
            status: 'tracking',
            pred: 'down',
          },
        ]}
        dailyReport={{
          id: 'daily-waiting-with-event',
          waiting: true,
          date: '2026/04/26',
          time: '18:40',
          totalTodayPnl: 100,
          changes: [{ code: '2454', name: '聯發科', changePct: -2.4, todayPnl: -100 }],
          anomalies: [],
          eventCorrelations: [],
          eventAssessments: [],
          needsReview: [],
          analysisStage: 't0-preliminary',
        }}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: '補登今日成交 →' }))

    expect(runDailyAnalysis).not.toHaveBeenCalled()
    expect(setTab).toHaveBeenCalledWith('trade')
  })

  it('treats report changes without insight as partial and keeps actions hidden', () => {
    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={{
          id: 'daily-partial',
          date: '2026/04/26',
          time: '18:40',
          totalTodayPnl: 100,
          changes: [{ code: '2330', name: '台積電', changePct: 9.1, todayPnl: 100 }],
          anomalies: [],
          eventCorrelations: [],
          eventAssessments: [],
          needsReview: [],
          analysisStage: 't0-preliminary',
        }}
      />
    )

    expect(screen.getByTestId('daily-panel')).toHaveAttribute('data-daily-state', 'partial')
    expect(screen.getByTestId('daily-partial-state')).toHaveTextContent('不是完整確認版。')
    expect(screen.getByTestId('daily-ritual-hero')).toHaveTextContent(
      '可以從這裡手動開始 AI 分析。'
    )
    expect(screen.getByTestId('daily-partial-start-cta')).toBeInTheDocument()
    expect(screen.queryByTestId('daily-partial-pending-cta')).not.toBeInTheDocument()
    expect(screen.queryByTestId('daily-holding-actions')).not.toBeInTheDocument()
    expect(screen.queryByTestId('daily-hit-rate-chart')).not.toBeInTheDocument()
    // Phase 6.6 R3 batch 2 #1.1 (Codex R6 P3): in the default render
    // path (no autoConfirmState wired from the seed/baseProps), the
    // manual button is visible AND the auto-confirm status pill is
    // absent. This is the positive-case partner to the next test.
    expect(screen.queryByTestId('daily-partial-auto-confirm-status')).not.toBeInTheDocument()
  })

  // Phase 6.6 R3 batch 2 #1.1 (Codex R6 P3): negative-case regression
  // lock for the ctaPolicy gate. When `ctaPolicy.showStartButton === false`
  // is passed (parent auto-confirm in 'checking'/'triggered' state), the
  // manual button should be replaced by a status pill, and the page
  // copy should not contradict the hidden button.
  //
  // We render `DailyPartialState` directly because the parent's policy
  // computation involves auto-confirm side effects that are timing-
  // dependent in jsdom. Testing the child contract is sufficient for
  // this regression — the parent wiring is covered by the integration
  // test at lines 802-815.
  it('hides manual start button + shows status pill when ctaPolicy.showStartButton=false', async () => {
    const { DailyPartialState } = await import('../../src/components/reports/DailyPartialState.jsx')
    render(
      <DailyPartialState
        dailyReport={{
          id: 'partial-with-cta-policy',
          date: '2026/04/26',
          time: '18:40',
          analysisStage: 't0-preliminary',
          marketSnapshot: { last: 18000 },
          weeklyAccountability: [],
        }}
        analysisHistory={[]}
        marketSnapshot={{ last: 18000 }}
        weeklyHitRate={null}
        previewEvents={[]}
        onStartAnalysis={vi.fn()}
        onReviewHoldings={vi.fn()}
        onDelayAnalysis={vi.fn()}
        analyzing={false}
        ctaPolicy={{ showStartButton: false, autoConfirmHint: '自動確認中…' }}
      />
    )
    // Manual button MUST be hidden.
    expect(screen.queryByTestId('daily-partial-start-cta')).not.toBeInTheDocument()
    expect(screen.queryByTestId('daily-partial-action-start-cta')).not.toBeInTheDocument()
    // Status pill MUST be visible (both hero and bottom row).
    expect(screen.getByTestId('daily-partial-auto-confirm-status')).toHaveTextContent('自動確認中…')
    expect(screen.getByTestId('daily-partial-action-auto-confirm-status')).toHaveTextContent(
      '自動確認中…'
    )
    // Surrounding copy MUST NOT offer the hidden button.
    expect(screen.queryByText(/可按下方按鈕開始 AI 分析/)).not.toBeInTheDocument()
    expect(screen.queryByText(/可以從這裡手動開始 AI 分析/)).not.toBeInTheDocument()
    expect(screen.queryByText(/可手動開始/)).not.toBeInTheDocument()
    // Step grid points at the status instead of claiming progress.
    expect(screen.getAllByText(/狀態見下方/).length).toBeGreaterThanOrEqual(1)
  })

  it('shows manual start button when ctaPolicy.showStartButton=true (explicit policy)', async () => {
    const { DailyPartialState } = await import('../../src/components/reports/DailyPartialState.jsx')
    render(
      <DailyPartialState
        dailyReport={{
          id: 'partial-with-cta-policy-show',
          date: '2026/04/26',
          time: '18:40',
          analysisStage: 't0-preliminary',
          marketSnapshot: { last: 18000 },
          weeklyAccountability: [],
        }}
        analysisHistory={[]}
        marketSnapshot={{ last: 18000 }}
        weeklyHitRate={null}
        previewEvents={[]}
        onStartAnalysis={vi.fn()}
        onReviewHoldings={vi.fn()}
        onDelayAnalysis={vi.fn()}
        analyzing={false}
        ctaPolicy={{ showStartButton: true }}
      />
    )
    expect(screen.getByTestId('daily-partial-start-cta')).toBeInTheDocument()
    expect(screen.queryByTestId('daily-partial-auto-confirm-status')).not.toBeInTheDocument()
  })

  it('honors the demo state URL deep-link override on mount', () => {
    const originalUrl = `${window.location.pathname}${window.location.search}`
    window.history.pushState({}, '', '/?dailyDemoState=partial')

    try {
      render(
        <DailyReportPanel
          {...baseProps}
          dailyReport={fullDailyReport({
            id: 'daily-ready-with-demo-override',
            date: '2026/04/26',
            time: '18:40',
            totalTodayPnl: 100,
            aiInsight: '今日收盤摘要：先確認事件，再看風險。',
            changes: [{ code: '2330', name: '台積電', changePct: 2.1, todayPnl: 100 }],
            anomalies: [],
            eventCorrelations: [],
            eventAssessments: [],
            needsReview: [],
            analysisStage: 't1-confirmed',
          })}
        />
      )

      expect(screen.getByTestId('daily-panel')).toHaveAttribute('data-daily-state', 'partial')
      expect(screen.getByTestId('daily-partial-state')).toBeInTheDocument()
      expect(screen.getByTestId('daily-ritual-state-pill-partial')).toHaveAttribute(
        'aria-pressed',
        'true'
      )
    } finally {
      window.history.pushState({}, '', originalUrl || '/')
    }
  })

  // Phase 4A-extension F3 (Codex + Qwen 10/10/10 consensus) — when the
  // user picks READY on a t0-preliminary report, `stageBlockedReadyState`
  // routes the surface to PARTIAL. The toggle must reflect the actually
  // rendered state, not the picked state, so the PARTIAL pill is
  // aria-pressed while the READY click "appears ignored" — that is the
  // truthful UX state. Pre-F3 the toggle showed READY pressed while
  // surface rendered PARTIAL (the toggle lied to the user).
  it('reflects routed state when user picks READY on a t0-preliminary (blocked) report', () => {
    const originalUrl = `${window.location.pathname}${window.location.search}`
    window.history.pushState({}, '', '/?dailyDemoState=ready')

    try {
      render(
        <DailyReportPanel
          {...baseProps}
          dailyReport={fullDailyReport({
            id: 'daily-blocked-ready',
            date: '2026/04/26',
            time: '18:40',
            totalTodayPnl: 100,
            aiInsight: '今日收盤摘要：先確認事件，再看風險。',
            changes: [{ code: '2330', name: '台積電', changePct: 2.1, todayPnl: 100 }],
            anomalies: [],
            eventCorrelations: [],
            eventAssessments: [],
            needsReview: [],
            // t0-preliminary → stagePolicyAllowsReady returns false →
            // stageBlockedReadyState → routedDailyState = 'partial'
            analysisStage: 't0-preliminary',
          })}
        />
      )

      expect(screen.getByTestId('daily-panel')).toHaveAttribute('data-daily-state', 'partial')
      // F3: toggle shows PARTIAL pill aria-pressed (the routed state),
      // NOT the READY pill the user clicked.
      expect(screen.getByTestId('daily-ritual-state-pill-partial')).toHaveAttribute(
        'aria-pressed',
        'true'
      )
      expect(screen.getByTestId('daily-ritual-state-pill-ready')).toHaveAttribute(
        'aria-pressed',
        'false'
      )
    } finally {
      window.history.pushState({}, '', originalUrl || '/')
    }
  })

  it('honors `?dailyDemoState=` URL deep-link even when the toggle UI is hidden', async () => {
    // Regression lockdown for fix/v3-pr-c-step-states-and-demo-url
    // (2026-05-08). Before the fix, `getInitialDailyDemoState` was gated by
    // `isDailyDemoToggleEnabled()`, which itself returns false in production
    // builds without `?dailyDemoToggle=1`. That coupled "show the 3-pill UI"
    // with "honor URL deep-link" — meaning design reviewers on the live VM
    // could never preview WAITING/PARTIAL while their data was READY (root
    // cause of the user's "看不到改變" report 2026-05-08). The fix decouples
    // the URL deep-link channel from the toggle-UI gate by reading source
    // structure directly: `getInitialDailyDemoState()` must NOT call
    // `isDailyDemoToggleEnabled()`.
    const fs = await import('node:fs')
    const path = await import('node:path')
    const source = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/reports/DailyReportPanel.jsx'),
      'utf8'
    )
    const startIdx = source.indexOf('function getInitialDailyDemoState()')
    expect(startIdx).toBeGreaterThan(0)
    const endIdx = source.indexOf('}', startIdx)
    const fnBody = source.slice(startIdx, endIdx + 1)
    expect(fnBody).not.toContain('isDailyDemoToggleEnabled')
    expect(fnBody).toContain("getDailyDemoSearchParams().get('dailyDemoState')")
  })

  it('shows the 3-pill demo state toggle by default in all environments (Tier 1 ungate)', () => {
    // Lockdown 2026-05-08 — per
    // `docs/decisions/2026-05-08-canonical-visual-acceptance-charter.md` Tier 1.
    // User explicit「收盤要這三個按鈕你們是忘記了嗎」 → toggle must be visible
    // on every production /daily render, no longer gated by NODE_ENV. Spec
    // conflict (DAILY-PAGE-SPEC.md §1 「正式版需移除」 vs §10 「keep toggle」)
    // resolved per user via adversarial RCA round-log.md R7.
    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={fullDailyReport({
          id: 'daily-toggle-default-on',
          date: '2026/04/26',
          time: '18:40',
          totalTodayPnl: 100,
          aiInsight: '今日收盤摘要',
          changes: [{ code: '2330', name: '台積電', changePct: 2.1, todayPnl: 100 }],
          anomalies: [],
          eventCorrelations: [],
          eventAssessments: [],
          needsReview: [],
          analysisStage: 't1-confirmed',
        })}
      />
    )

    // Three pill buttons must render with correct aria-pressed state.
    expect(screen.getByTestId('daily-ritual-state-toggle')).toBeInTheDocument()
    expect(screen.getByTestId('daily-ritual-state-pill-waiting')).toBeInTheDocument()
    expect(screen.getByTestId('daily-ritual-state-pill-partial')).toBeInTheDocument()
    expect(screen.getByTestId('daily-ritual-state-pill-ready')).toBeInTheDocument()
    expect(screen.getByTestId('daily-ritual-state-pill-ready')).toHaveAttribute(
      'aria-pressed',
      'true'
    )
  })

  it('hides the 3-pill toggle ONLY when `?dailyDemoToggle=0` opt-out URL is present', () => {
    // Tier 1 escape hatch — if a user genuinely doesn't want the toggle,
    // `?dailyDemoToggle=0` hides it. Default behavior is shown.
    const originalUrl = `${window.location.pathname}${window.location.search}`
    window.history.pushState({}, '', '/?dailyDemoToggle=0')

    try {
      render(
        <DailyReportPanel
          {...baseProps}
          dailyReport={fullDailyReport({
            id: 'daily-toggle-opt-out',
            date: '2026/04/26',
            time: '18:40',
            totalTodayPnl: 100,
            aiInsight: '今日收盤摘要',
            changes: [{ code: '2330', name: '台積電', changePct: 2.1, todayPnl: 100 }],
            anomalies: [],
            eventCorrelations: [],
            eventAssessments: [],
            needsReview: [],
            analysisStage: 't1-confirmed',
          })}
        />
      )

      expect(screen.queryByTestId('daily-ritual-state-toggle')).not.toBeInTheDocument()
    } finally {
      window.history.pushState({}, '', originalUrl || '/')
    }
  })

  it('falls through to the analyzing surface while a partial report is running AI analysis', () => {
    render(
      <DailyReportPanel
        {...baseProps}
        analyzing={true}
        analyzeStep="分析事件與持倉"
        dailyReport={{
          id: 'daily-partial-analyzing',
          date: '2026/04/26',
          time: '18:40',
          totalTodayPnl: 100,
          changes: [{ code: '2330', name: '台積電', changePct: 9.1, todayPnl: 100 }],
          anomalies: [],
          eventCorrelations: [],
          eventAssessments: [],
          needsReview: [],
          analysisStage: 't0-preliminary',
        }}
      />
    )

    expect(screen.queryByTestId('daily-partial-state')).not.toBeInTheDocument()
    expect(screen.queryByTestId('daily-partial-pending-cta')).not.toBeInTheDocument()
    expect(screen.getByText('正在進行收盤分析')).toBeInTheDocument()
    expect(screen.getAllByText('分析事件與持倉').length).toBeGreaterThan(0)
  })

  it('surfaces a partial daily analysis error with an explicit retry action', () => {
    const runDailyAnalysis = vi.fn()

    render(
      <DailyReportPanel
        {...baseProps}
        runDailyAnalysis={runDailyAnalysis}
        dailyReport={{
          id: 'daily-partial-error',
          date: '2026/04/26',
          time: '18:40',
          totalTodayPnl: 100,
          changes: [{ code: '2330', name: '台積電', changePct: null, todayPnl: 100 }],
          anomalies: [],
          eventCorrelations: [],
          eventAssessments: [],
          needsReview: [],
          aiError: 'Cannot read properties of null',
          analysisStage: 't0-preliminary',
        }}
      />
    )

    expect(screen.getByTestId('daily-panel')).toHaveAttribute('data-daily-state', 'partial')
    expect(screen.getByTestId('daily-analysis-error')).toHaveTextContent('有一次 AI 分析沒有完成')
    expect(screen.getByTestId('daily-analysis-error')).not.toHaveTextContent(
      /Cannot read|Error:|錯誤原因/i
    )

    fireEvent.click(screen.getByRole('button', { name: '重新開始 AI 分析' }))
    expect(runDailyAnalysis).toHaveBeenCalledTimes(1)
  })
})
