// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DailyPartialState } from '../../src/components/reports/DailyPartialState.jsx'

const dailyReport = {
  id: 'daily-partial',
  date: '2026/04/28',
  time: '13:36',
  generationMs: 2400,
  analysisStage: 'partial',
}

const marketSnapshot = {
  taiexValue: 21540,
  taiexPct: 0.82,
  foreignNetBuy: 96.4,
  foreignNetBuyChange: '連 3 賣轉買',
  portfolioFloat: 18420,
  portfolioFloatPct: 0.61,
  anomalyCount: 2,
  anomalySummary: '聯發科 / 3013',
}

const weeklyAccountability = [
  {
    date: '2026/04/28',
    judgment: '熱風險 · 不建議追價',
    result: '奇鋐仍噴 5.4%',
    correct: false,
  },
  {
    date: '2026/04/27',
    judgment: '順風 · 主升段未走完',
    result: '台積電站穩季線',
    correct: true,
  },
  {
    date: '2026/04/26',
    judgment: '穩風 · 持續持有',
    result: '金融股配息題材延續',
    correct: true,
  },
  {
    date: '2026/04/25',
    judgment: '逆風 · 留意停損',
    result: '聯發科跌破季線',
    correct: true,
  },
  {
    date: '2026/04/24',
    judgment: '危險 · 建議停損',
    result: '晟銘電續弱',
    correct: true,
  },
]

const previewEvents = [
  { ord: 1, tag: '法人', body: '外資從連 3 賣轉買超 96.4 億', weight: '高' },
  { ord: 2, tag: '指數', body: '加權指數站回 21,500', weight: '中' },
  { ord: 3, tag: '個股', body: '奇鋐量放大 2.3 倍', weight: '低' },
  { ord: 4, tag: '風險', body: '聯發科跌破季線', weight: '高' },
  { ord: 5, tag: '部位', body: '兩檔持倉偏離原本 thesis', weight: '中' },
]

function renderPartial(overrides = {}) {
  return render(
    <DailyPartialState
      dailyReport={dailyReport}
      weeklyAccountability={weeklyAccountability}
      analysisHistory={[]}
      weeklyHitRate={80}
      marketSnapshot={marketSnapshot}
      previewEvents={previewEvents}
      onStartAnalysis={vi.fn()}
      onReviewHoldings={vi.fn()}
      analyzing={false}
      {...overrides}
    />
  )
}

describe('components/DailyPartialState', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('smoke renders the canonical PARTIAL surface with all props populated', () => {
    renderPartial()

    expect(screen.getByTestId('daily-partial-state')).toBeInTheDocument()
    expect(screen.getByText('收盤分析 · 每日儀式 · 約 8 分鐘')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '不是完整確認版。' })).toBeInTheDocument()
    expect(screen.getByTestId('daily-ritual-hero')).toHaveTextContent('本週 AI 命中 4 / 5。')
    expect(screen.getByTestId('daily-ritual-hero')).toHaveTextContent('目前 有 5 件事 等你看。')
  })

  it('mounts accuracyGateSlot only when provided', () => {
    renderPartial()
    expect(screen.queryByTestId('daily-partial-accuracy-gate-slot')).toBeNull()

    cleanup()
    renderPartial({ accuracyGateSlot: <div data-testid="mock-accuracy-gate">gate</div> })

    const slot = screen.getByTestId('daily-partial-accuracy-gate-slot')
    expect(within(slot).getByTestId('mock-accuracy-gate')).toHaveTextContent('gate')
  })

  it('renders inline confirmation text for t0-preliminary', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-05T06:30:00Z'))

    renderPartial({
      dailyReport: {
        ...dailyReport,
        analysisStage: 't0-preliminary',
      },
    })

    expect(screen.getByText('📈 收盤快版 · 資料確認尚未完成')).toBeInTheDocument()
  })

  it('renders completed inline confirmation text for t1-confirmed', () => {
    renderPartial({
      dailyReport: {
        ...dailyReport,
        analysisStage: 't1-confirmed',
      },
    })

    expect(screen.getByText('✅ 資料確認版已產出')).toBeInTheDocument()
  })

  it('marks the inline confirmation text as a polite status region', () => {
    renderPartial({
      dailyReport: {
        ...dailyReport,
        analysisStage: 't1-confirmed',
      },
    })

    const status = screen.getByText('✅ 資料確認版已產出')
    expect(status).toHaveAttribute('role', 'status')
    expect(status).toHaveAttribute('aria-live', 'polite')
  })

  it('uses normal, auto-running, and accuracy-blocked title lead copy', () => {
    const pdfCopy = '最新一份報告只有資料確認版可輸出 PDF，且須有 AI 內容。'
    const normalLead = `這份不是完整的資料確認版。可按下方按鈕開始 AI 分析。 ${pdfCopy}`
    const autoRunningLead = `這份不是完整的資料確認版，狀態見下方。 ${pdfCopy}`
    const accuracyBlockedLead = `準確性閘門未通過，原因見下方說明。 ${pdfCopy}`

    renderPartial()
    expect(screen.getByText(normalLead)).toBeInTheDocument()

    cleanup()
    renderPartial({
      ctaPolicy: { showStartButton: false, autoConfirmHint: '自動確認中…' },
    })
    expect(screen.getByText(autoRunningLead)).toBeInTheDocument()

    cleanup()
    renderPartial({
      ctaPolicy: { showStartButton: false, autoConfirmHint: '準確性閘門未通過' },
      accuracyGateSlot: <div data-testid="mock-accuracy-gate">gate</div>,
    })
    expect(screen.getByText(accuracyBlockedLead)).toBeInTheDocument()
    expect(screen.queryByText(autoRunningLead)).toBeNull()
  })

  it('marks step 1 done and step 2 todo', () => {
    renderPartial()

    const steps = screen.getAllByTestId('daily-ritual-step-card')
    expect(steps).toHaveLength(2)
    expect(steps[0].dataset.state).toBe('done')
    expect(steps[1].dataset.state).toBe('todo')
  })

  it('maps the rich four-row market snapshot correctly', () => {
    renderPartial()

    const snapshot = screen.getByTestId('daily-partial-market-snapshot')
    expect(within(snapshot).getByTestId('daily-partial-metric-taiex')).toHaveTextContent(
      '21,540 +0.82%'
    )
    expect(within(snapshot).getByTestId('daily-partial-metric-foreign')).toHaveTextContent(
      '+96.4 億'
    )
    expect(within(snapshot).getByTestId('daily-partial-metric-change-foreign')).toHaveTextContent(
      '連 3 賣轉買'
    )
    expect(within(snapshot).getByTestId('daily-partial-metric-portfolio')).toHaveTextContent(
      '+18,420'
    )
    expect(within(snapshot).getByTestId('daily-partial-metric-change-portfolio')).toHaveTextContent(
      '+0.61%'
    )
    expect(within(snapshot).getByTestId('daily-partial-metric-anomalies')).toHaveTextContent('2 檔')
    expect(within(snapshot).getByTestId('daily-partial-metric-change-anomalies')).toHaveTextContent(
      '聯發科 / 3013'
    )
  })

  it('renders missing analysis-trace counts as dashes instead of fabricated zeros', () => {
    renderPartial({
      analysisTrace: {
        totalMs: 480,
        steps: {
          finmindHydration: { ms: 120, requestedCodes: null, missingCodes: null },
          aiSignalsRepair: { triggered: true, totalMs: 80, batches: null },
          persistence: { ms: 40, observationCount: null },
        },
      },
    })

    const diagnostics = screen.getByTestId('daily-analysis-diagnostics')
    expect(diagnostics).toHaveTextContent('FinMind —/—')
    expect(diagnostics).toHaveTextContent('STOCK_SIGNALS · — 批')
    expect(diagnostics).toHaveTextContent('本機保存 · — 筆觀察')
    expect(diagnostics).not.toHaveTextContent('FinMind 0/0')
    expect(diagnostics).not.toHaveTextContent('本機保存 · 0 筆觀察')
  })

  it('SWEEP-38: signed snapshot numbers round before choosing the prefix', () => {
    renderPartial({
      marketSnapshot: {
        ...marketSnapshot,
        foreignNetBuy: -0.04,
        foreignNetBuyChange: '',
        portfolioFloat: -0.3,
        portfolioFloatPct: -0.004,
      },
    })

    let snapshot = screen.getByTestId('daily-partial-market-snapshot')
    let foreign = within(snapshot).getByTestId('daily-partial-metric-foreign')
    let portfolio = within(snapshot).getByTestId('daily-partial-metric-portfolio')
    expect(foreign).toHaveTextContent('0.0 億')
    expect(portfolio).toHaveTextContent('0')
    expect(foreign.textContent || '').not.toMatch(/^[−-]/)
    expect(portfolio.textContent || '').not.toMatch(/^[−-]/)

    cleanup()
    renderPartial({
      marketSnapshot: {
        ...marketSnapshot,
        foreignNetBuy: 0.04,
        foreignNetBuyChange: '',
        portfolioFloat: 0.3,
        portfolioFloatPct: 0.004,
      },
    })

    snapshot = screen.getByTestId('daily-partial-market-snapshot')
    foreign = within(snapshot).getByTestId('daily-partial-metric-foreign')
    portfolio = within(snapshot).getByTestId('daily-partial-metric-portfolio')
    expect(foreign).toHaveTextContent('0.0 億')
    expect(portfolio).toHaveTextContent('0')
    expect(foreign.textContent || '').not.toMatch(/^\+/)
    expect(portfolio.textContent || '').not.toMatch(/^\+/)
  })

  it('renders five accountability rows from weeklyAccountability', () => {
    renderPartial()

    const table = screen.getByTestId('daily-partial-accountability-table')
    expect(within(table).getAllByRole('row')).toHaveLength(5)
    expect(table).toHaveTextContent('熱風險 · 不建議追價')
    expect(table).toHaveTextContent('奇鋐仍噴 5.4%')
    expect(table).toHaveTextContent('✗')
  })

  it('derives five accountability rows from analysisHistory when weeklyAccountability is absent', () => {
    const analysisHistory = weeklyAccountability.map((row, index) => ({
      id: `history-${index}`,
      date: row.date,
      eventAssessments: [row],
    }))

    renderPartial({ weeklyAccountability: null, analysisHistory })

    const table = screen.getByTestId('daily-partial-accountability-table')
    expect(within(table).getAllByRole('row')).toHaveLength(5)
    expect(table).toHaveTextContent('台積電站穩季線')
  })

  it('renders five preview event teaser cards', () => {
    renderPartial()

    const list = screen.getByTestId('daily-partial-preview-list')
    expect(list).toHaveClass('daily-partial-preview-card-grid')
    expect(within(list).getAllByRole('listitem')).toHaveLength(5)
    within(list)
      .getAllByRole('listitem')
      .forEach((item) => expect(item).toHaveClass('daily-partial-preview-card'))
    expect(list).toHaveTextContent('01')
    expect(list).toHaveTextContent('05')
    expect(list).toHaveTextContent('外資從連 3 賣轉買超 96.4 億')
  })

  it('uses dailyReport snapshot, accountability, and preview fields as canonical fallbacks', () => {
    renderPartial({
      dailyReport: {
        ...dailyReport,
        weeklyHitRate: 80,
        weeklyAccountability,
        marketSnapshot,
        previewEvents,
      },
      weeklyAccountability: null,
      weeklyHitRate: null,
      marketSnapshot: null,
      previewEvents: [],
    })

    expect(screen.getByTestId('daily-ritual-hero')).toHaveTextContent('本週 AI 命中 4 / 5。')
    expect(screen.getByTestId('daily-partial-accountability-table')).toHaveTextContent(
      '熱風險 · 不建議追價'
    )
    expect(screen.getByTestId('daily-partial-metric-portfolio')).toHaveTextContent('+18,420')
    expect(screen.getByTestId('daily-partial-preview-list')).toHaveTextContent(
      '外資從連 3 賣轉買超 96.4 億'
    )
  })

  it('fires primary and secondary CTA callbacks', () => {
    const onStartAnalysis = vi.fn()
    const onReviewHoldings = vi.fn()
    renderPartial({ onStartAnalysis, onReviewHoldings })

    fireEvent.click(screen.getByTestId('daily-partial-start-cta'))
    fireEvent.click(screen.getByTestId('daily-partial-review-holdings-cta'))

    expect(onStartAnalysis).toHaveBeenCalledTimes(1)
    expect(onReviewHoldings).toHaveBeenCalledTimes(1)
  })

  it('renders the action-row delay CTA and calls onDelayAnalysis', () => {
    const onDelayAnalysis = vi.fn()
    renderPartial({ onDelayAnalysis })

    expect(screen.getByTestId('daily-partial-action-row')).toHaveTextContent(
      '今日儀式 · 可手動開始'
    )
    expect(screen.getByTestId('daily-partial-action-row')).toHaveTextContent(
      '可以從這裡手動開始 AI 分析'
    )

    fireEvent.click(screen.getByTestId('daily-partial-delay-cta'))
    expect(onDelayAnalysis).toHaveBeenCalledTimes(1)
  })

  it('disables CTA buttons and marks the action row busy while analyzing', () => {
    renderPartial({ analyzing: true })

    expect(screen.getByTestId('daily-partial-action-row')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByTestId('daily-partial-start-cta')).toBeDisabled()
    expect(screen.getByTestId('daily-partial-review-holdings-cta')).toBeDisabled()
    expect(screen.getByTestId('daily-partial-delay-cta')).toBeDisabled()
    expect(screen.getByTestId('daily-partial-action-start-cta')).toBeDisabled()
  })

  it('renders empty edge-state copy without crashing', () => {
    renderPartial({
      marketSnapshot: null,
      previewEvents: [],
      weeklyAccountability: [],
      weeklyHitRate: null,
    })

    const snapshot = screen.getByTestId('daily-partial-market-snapshot')
    expect(within(snapshot).getAllByText('—')).toHaveLength(4)
    expect(screen.getByText('本週 AI 課責 · 5 日 · —')).toBeInTheDocument()
    expect(screen.getByText('沒有可顯示的本週課責紀錄')).toBeInTheDocument()
    expect(screen.getByText('沒有可顯示的預備分析')).toBeInTheDocument()
  })

  it('renders zero anomalies as neutral 無異常 instead of warn copy', () => {
    renderPartial({
      marketSnapshot: {
        ...marketSnapshot,
        anomalyCount: 0,
        anomalySummary: '',
      },
    })

    expect(screen.getByTestId('daily-partial-metric-anomalies')).toHaveTextContent('0 檔')
    expect(screen.getByTestId('daily-partial-metric-change-anomalies')).toHaveTextContent('無異常')
    expect(screen.getByTestId('daily-partial-metric-change-anomalies')).toHaveClass('neutral')
  })

  it('keeps the hero grid on the canonical 1.15fr / 1fr CSS contract', () => {
    renderPartial()

    const grid = screen.getByTestId('daily-partial-hero-grid')
    expect(grid.style.getPropertyValue('--daily-partial-hero-columns')).toBe(
      'minmax(0, 1.15fr) minmax(0, 1fr)'
    )
  })

  it('keeps 總體結論 conclusion copy distinct from the closing em-italic pullquote', () => {
    // PR-C2 R2 — spec §3.4 State B says the conclusion paragraph 「資料齊了…」
    // and the closing pullquote are SEPARATE editorial beats. R1 reused the
    // same string for both, which read as duplicated copy on the page. This
    // lockdown ensures the two beats remain distinct.
    // Phase 4A — typo `剩下的 是你的` (half-width space) fixed → `剩下的是你的`
    const { container } = renderPartial()
    expect(container.querySelector('.daily-partial-conclusion-copy')?.textContent).toBe(
      '先看已有的部分，再決定要不要花 8 分鐘。'
    )
    expect(container.querySelector('.daily-partial-pullquote')?.textContent).toBe(
      '每天一次的儀式，比一天看十次的 feed 更接近真相。'
    )
  })

  it('falls back to a friendly hero line when previewEvents is empty (no "0 件事")', () => {
    // PR-C2 R2 — when the AI has not picked any preview events yet, "今天有
    // 0 件事 等你看。" reads as a bug. Replace with a written-out fallback
    // that matches the WAITING tone.
    renderPartial({ previewEvents: [] })
    const hero = screen.getByTestId('daily-ritual-hero')
    expect(hero).toHaveTextContent('目前沒有列出值得看的事。')
    expect(hero).not.toHaveTextContent('今天有 0 件事 等你看。')
  })

  // Audit Phase 2C E2 (Codex enumeration) — `SELF_STATEMENT` was a
  // hardcoded `AI 不藏錯。4/28 把奇鋐判為熱風險不建議追價，但今天它仍噴 5.4% — ...`
  // minted on every render regardless of portfolio / analysis history.
  // Users saw a fake concrete miss as if it came from their AI history.
  // Now we build the line from real accountability rows.
  it('does not render the hardcoded 4/28 奇鋐 self-statement (Phase 2C E2)', () => {
    renderPartial({
      analysisHistory: [],
      weeklyAccountability: [],
    })

    const surface = screen.getByTestId('daily-partial-state')
    expect(surface).not.toHaveTextContent('4/28 把奇鋐判為熱風險')
    expect(surface).not.toHaveTextContent('5.4%')
    // Honest accumulating fallback is rendered instead.
    expect(surface).toHaveTextContent('AI 不藏錯。這裡沒有可引用的誤判紀錄。')
  })

  // Audit Phase 2C R2 (Codex R1 P2) — pre-R2 a result-only miss row
  // (no usable judgment) still generated `AI 不藏錯。<date>，但今天它<result>...`
  // — accountability sentence without citing what AI claimed. R2
  // requires a usable judgment before generating any sentence; falls
  // back to honest "still accumulating" line.
  it('falls back when miss row has result but no usable judgment (Phase 2C R2)', () => {
    renderPartial({
      analysisHistory: [],
      weeklyAccountability: [
        {
          date: '2026-05-10',
          // No claim/judgment/assessment fields.
          outcome: '仍噴 3.2%',
          hit: false,
        },
      ],
    })

    const surface = screen.getByTestId('daily-partial-state')
    // Result without judgment is not enough — fall back to honest line.
    expect(surface).toHaveTextContent('AI 不藏錯。這裡沒有可引用的誤判紀錄。')
    expect(surface).not.toHaveTextContent('結果是仍噴 3.2%')
  })

  it('builds self-statement from a real miss row when present (Phase 2C E2)', () => {
    // `normalizeAccountabilityRow` canonicalizes the input into
    // `{date, judgment, result, hit}` — we use the keys the normalizer
    // already supports (claim → judgment, outcome → result).
    renderPartial({
      analysisHistory: [],
      weeklyAccountability: [
        {
          date: '2026-05-10',
          claim: '台積電判為熱風險不建議追價',
          outcome: '仍噴 3.2%',
          hit: false,
        },
      ],
    })

    const surface = screen.getByTestId('daily-partial-state')
    expect(surface).toHaveTextContent('AI 不藏錯')
    expect(surface).toHaveTextContent('台積電')
    expect(surface).toHaveTextContent('仍噴 3.2%')
    expect(surface).not.toHaveTextContent('4/28 把奇鋐')
  })

  it('PD-93 A1: renders portfolioFloatCoverageNote in 你的今日浮動 subtitle', () => {
    renderPartial({
      marketSnapshot: {
        ...marketSnapshot,
        portfolioFloat: '—',
        portfolioFloatPct: '—',
        portfolioFloatCoverageNote: '20 檔今日無報價，未計入',
      },
    })
    expect(screen.getByTestId('daily-partial-metric-portfolio')).toHaveTextContent('—')
    expect(screen.getByTestId('daily-partial-metric-change-portfolio')).toHaveTextContent(
      '20 檔今日無報價，未計入'
    )

    cleanup()
    renderPartial({
      marketSnapshot: {
        ...marketSnapshot,
        portfolioFloat: 1700,
        portfolioFloatPct: 0.42,
        portfolioFloatCoverageNote: '5 檔今日無報價，未計入',
      },
    })
    expect(screen.getByTestId('daily-partial-metric-portfolio')).toHaveTextContent('+1,700')
    expect(screen.getByTestId('daily-partial-metric-change-portfolio')).toHaveTextContent(
      '+0.42% · 5 檔今日無報價，未計入'
    )

    cleanup()
    renderPartial({
      marketSnapshot: {
        ...marketSnapshot,
        portfolioFloat: 1700,
        portfolioFloatPct: 0.42,
        portfolioFloatCoverageNote: '',
      },
    })
    expect(screen.getByTestId('daily-partial-metric-change-portfolio')).toHaveTextContent('+0.42%')
    expect(screen.getByTestId('daily-partial-metric-change-portfolio').textContent).not.toContain(
      '未計入'
    )
  })
})
