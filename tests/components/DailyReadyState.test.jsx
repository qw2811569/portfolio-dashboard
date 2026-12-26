// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import DailyArchiveTimeline from '../../src/components/reports/DailyArchiveTimeline.jsx'
import { DailyReportPanel } from '../../src/components/reports/DailyReportPanel.jsx'
import { DailyReadyState } from '../../src/components/reports/DailyReadyState.jsx'
import StockBreakdownSection from '../../src/components/reports/StockBreakdownSection.jsx'

const cssSource = readFileSync('src/index.css', 'utf8')

function getMobileCssRule(selector) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return (
    cssSource.match(
      new RegExp(
        `@media \\(max-width: 640px\\)[\\s\\S]*?${escapedSelector}[^{}]*\\{(?<rule>[\\s\\S]*?)\\}`
      )
    )?.groups?.rule || ''
  )
}

function getCssRule(selector) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return (
    cssSource.match(new RegExp(`${escapedSelector}[^{}]*\\{(?<rule>[\\s\\S]*?)\\}`))?.groups
      ?.rule || ''
  )
}

const dailyReport = {
  id: 'daily-ready',
  date: '2026/04/28',
  time: '13:42',
  generationMs: 2400,
  analysisStage: 't1-confirmed',
  analysisStatus: 'succeeded',
  signalSummary: '大盤站穩季線，半導體權值股再度引領反彈。',
  aiInsight: '外資 96 億回流，連 3 日買超。',
  conclusionHeadline: '今天，台積電\n守住了你的核心部位。',
  conclusionAccent: '守住',
  aggregateStats: {
    confidence: 0.88,
    netEffectText: '淨效應 +0.82%，3013 的機會成本已經高過等待的價值。',
  },
  eventCorrelations: [
    { code: '2330', summary: '外資買超 39.4 億 · 連 7 買' },
    { code: '3013', summary: '跌破季線後賣壓沒有收斂' },
  ],
  stockSignalMeta: {
    contractEnabled: true,
    targetCount: 6,
    validCount: 6,
    source: 'ai-stock-signals-batched',
  },
  perfRows: [
    { code: '3017', name: '奇鋐', todayPct: 5.4, weight: 0.16, signal: '熱 · 不建議追價' },
    { code: '2330', name: '台積電', todayPct: 3.2, weight: 0.28, signal: '順風 · 加碼有理' },
    { code: '3013', name: '晟銘電', todayPct: -3.1, weight: 0.1, signal: '危險 · 建議停損' },
    { code: '2454', name: '聯發科', todayPct: -2.71, weight: 0.2, signal: '逆風 · 留意停損' },
    { code: '2891', name: '中信金', todayPct: 1.22, weight: 0.18, signal: '順風 · 加碼有理' },
    { code: '6669', name: '緯穎', todayPct: 0.5, weight: 0.08, signal: '穩 · 按計畫檢查' },
  ],
  stockBreakdownRows: [
    {
      code: '2330',
      name: '台積電',
      todayPct: 3.2,
      weight: 0.28,
      signal: '順風 · 加碼有理',
      rowKind: 'ai',
    },
    {
      code: '3017',
      name: '奇鋐',
      todayPct: 5.4,
      weight: 0.16,
      signal: '熱 · 不建議追價',
      rowKind: 'ai',
      evidenceBullets: ['量能放大 2.3 倍'],
    },
    {
      code: '2891',
      name: '中信金',
      todayPct: 1.22,
      weight: 0.18,
      signal: '順風 · 加碼有理',
      rowKind: 'ai',
    },
    {
      code: '2454',
      name: '聯發科',
      todayPct: -2.71,
      weight: 0.2,
      signal: '逆風 · 留意停損',
      rowKind: 'ai',
    },
    {
      code: '3013',
      name: '晟銘電',
      todayPct: -3.1,
      weight: 0.1,
      signal: '危險 · 建議停損',
      rowKind: 'ai',
    },
    {
      code: '6669',
      name: '緯穎',
      todayPct: 0.5,
      weight: 0.08,
      signal: '穩 · 按計畫檢查',
      rowKind: 'ai',
    },
  ],
}

const holdings = [
  {
    code: '2330',
    name: '台積電',
    todayPct: 3.2,
    weight: 0.28,
    signal: '順風 · 加碼有理',
    aiJudgment: 'AI 判定為 順風，外資買超權值核心，主升段未走完。',
    pullquote: 'AI 判讀為 順風，外資買超有 41% 集中在台積電。',
    evidenceBullets: ['法人目標價 1,150（中信投顧）', '季線 967 已站穩 8 個交易日'],
  },
  {
    code: '3017',
    name: '奇鋐',
    todayPct: 5.4,
    weight: 0.16,
    signal: '熱 · 不建議追價',
    evidenceBullets: ['量能放大 2.3 倍'],
  },
  {
    code: '2891',
    name: '中信金',
    todayPct: 1.22,
    weight: 0.18,
    signal: '順風 · 加碼有理',
  },
  {
    code: '2454',
    name: '聯發科',
    todayPct: -2.71,
    weight: 0.2,
    signal: '逆風 · 留意停損',
  },
  {
    code: '3013',
    name: '晟銘電',
    todayPct: -3.1,
    weight: 0.1,
    signal: '危險 · 建議停損',
  },
  {
    code: '6669',
    name: '緯穎',
    todayPct: 0.5,
    weight: 0.08,
    signal: '穩 · 按計畫檢查',
  },
]

function renderReady(overrides = {}) {
  return render(
    <DailyReadyState
      dailyReport={dailyReport}
      holdings={holdings}
      analysisHistory={[]}
      viewMode="retail"
      analyzing={false}
      analyzeStep=""
      onPreviewReport={vi.fn()}
      onExportPdf={vi.fn()}
      pdfExportStatus="idle"
      printGateBenchmarkStatus="ready"
      benchmarkPending={false}
      accuracyGate={null}
      {...overrides}
    />
  )
}

describe('components/DailyReadyState', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    window.history.replaceState({}, '', '/')
  })

  it('smoke renders the canonical READY surface', () => {
    renderReady()

    expect(screen.getByTestId('daily-ready-state')).toBeInTheDocument()
    expect(screen.getByText('收盤分析 · 每日儀式 · 約 8 分鐘')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '盤後兩步驟。' })).toBeInTheDocument()
    expect(screen.getByText('大盤站穩季線，半導體權值股再度引領反彈。')).toBeInTheDocument()
  })

  it('shows confidence only for full usable daily reports', () => {
    renderReady()

    const chip = screen.getByTestId('daily-ready-confidence-chip')
    expect(chip).toHaveTextContent('信心 88%')
    expect(chip).not.toHaveTextContent(/\bAA\b/)
  })

  it('labels the ready report date with the shared as-of marker', () => {
    renderReady()

    const status = document.querySelector('.daily-ready-status')
    expect(status).toHaveTextContent('READY · 13:42')
    expect(status).toHaveTextContent('截至 4/28')
    expect(status).not.toHaveTextContent('READY · 4/28')
  })

  it('renders inline confirmation text for t0-preliminary', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-05T06:30:00Z'))

    renderReady({
      dailyReport: {
        ...dailyReport,
        analysisStage: 't0-preliminary',
      },
    })

    expect(screen.getByText('📈 收盤快版 · 資料確認尚未完成')).toBeInTheDocument()
  })

  it('renders completed inline confirmation text for t1-confirmed', () => {
    renderReady()

    expect(screen.getByText('✅ 資料確認版已產出')).toBeInTheDocument()
  })

  it('removes PDF-ready inline confirmation text when final PDF export is blocked', () => {
    renderReady({ canExportPdf: false })

    const status = screen.getByText('✅ 資料確認版已產出 · 目前不能輸出 PDF')
    expect(status).toBeInTheDocument()
    expect(status).toHaveTextContent('確認版已產出')
    expect(status).not.toHaveTextContent('可輸出 PDF')
  })

  it('removes PDF-ready inline confirmation text when an export block reason exists', () => {
    renderReady({ canExportPdf: true, exportBlockReason: 'archive-context-not-synced' })

    const status = screen.getByText('✅ 資料確認版已產出 · 目前不能輸出 PDF')
    expect(status).toBeInTheDocument()
    expect(status).toHaveTextContent('確認版已產出')
    expect(status).not.toHaveTextContent('可輸出 PDF')
  })

  it('marks the inline confirmation text as a polite status region', () => {
    renderReady()

    const status = screen.getByText('✅ 資料確認版已產出')
    expect(status).toHaveAttribute('role', 'status')
    expect(status).toHaveAttribute('aria-live', 'polite')
  })

  it('hides confidence when a summary report has no confidence contract', () => {
    renderReady({
      dailyReport: {
        id: 'daily-summary-no-confidence',
        date: '2026/04/28',
        time: '13:42',
        analysisStage: 't1-confirmed',
        analysisStatus: 'partial',
        aiInsight: '只有組合層摘要，個股判定尚未補齊。',
        stockSignalMeta: { contractEnabled: true, targetCount: 2, validCount: 0 },
        stockBreakdownRows: [],
      },
    })

    expect(screen.queryByTestId('daily-ready-confidence-chip')).not.toBeInTheDocument()
    expect(screen.getByTestId('daily-ready-state')).not.toHaveTextContent('信心')
  })

  it('marks step 1 done and step 2 done when not analyzing', () => {
    renderReady()

    const steps = screen.getAllByTestId('daily-ritual-step-card')
    expect(steps).toHaveLength(2)
    expect(steps[0]).toHaveAttribute('data-state', 'done')
    expect(steps[1]).toHaveAttribute('data-state', 'done')
  })

  // A7 deep-link consumer (Codex Round 5 hardening, 2026-05-10 audit)
  it('marks the focused stock card with data-focused="true" so 「查看收盤分析中的影響」 lands on it', () => {
    renderReady({ focusedStockCode: '3017' })

    const cards = screen.getAllByTestId('stock-breakdown-card')
    const focused = cards.find((card) => card.getAttribute('data-focused') === 'true')
    expect(focused).toBeDefined()
    expect(focused).toHaveTextContent('3017')
    expect(focused).toHaveTextContent('奇鋐')
  })

  it('auto-switches the breakdown filter to 全部 when focused stock is filtered out', () => {
    // 6669 緯穎 is a 穩 row, not anomaly, so it gets hidden under the default
    // 'anomaly' filter. Focus contract must promote it back into view.
    renderReady({ focusedStockCode: '6669' })

    const focused = screen
      .getAllByTestId('stock-breakdown-card')
      .find((card) => card.getAttribute('data-focused') === 'true')
    expect(focused).toBeDefined()
    expect(focused).toHaveTextContent('6669')
  })

  it('does not crash when focused stock code does not match any holding', () => {
    expect(() => renderReady({ focusedStockCode: '9999' })).not.toThrow()
    const cards = screen.getAllByTestId('stock-breakdown-card')
    cards.forEach((card) => expect(card.getAttribute('data-focused')).toBeNull())
  })

  it('marks step 2 active and disables action buttons while analyzing', () => {
    renderReady({ analyzing: true, analyzeStep: '分析事件與持倉' })

    const steps = screen.getAllByTestId('daily-ritual-step-card')
    expect(steps[1]).toHaveAttribute('data-state', 'active')
    expect(screen.getByTestId('daily-preview-report-button')).toBeDisabled()
    expect(screen.getByTestId('daily-pdf-export-button')).toBeDisabled()
  })

  it('shows the canonical capture step 2 as active without changing runtime ready state', () => {
    window.history.replaceState({}, '', '/portfolio/me/daily?capture=canonical')
    renderReady({ analyzing: false })

    const steps = screen.getAllByTestId('daily-ritual-step-card')
    expect(steps[1]).toHaveAttribute('data-state', 'active')
    expect(steps[1]).toHaveTextContent('分析中…')
    expect(steps[1]).toHaveTextContent('AI 拆解 + 異常檢測')
  })

  it('keeps the hero grid on the canonical 1.15fr / 1fr contract', () => {
    renderReady()

    const grid = screen.getByTestId('daily-ready-hero-grid')
    expect(grid.style.getPropertyValue('--daily-ready-hero-columns')).toBe(
      'minmax(0, 1.15fr) minmax(0, 1fr)'
    )
  })

  it('locks the DAILY-PAGE-SPEC §5 mobile ready/breakdown density rules', () => {
    expect(getMobileCssRule('.daily-ready-hero-grid')).toContain('grid-template-columns: 1fr')
    expect(getMobileCssRule('.stock-breakdown-card')).toContain('grid-template-columns: 1fr')
    // 2026-06-09 v2 spec (panes.jsx:712-726) ships a 3-column KPI
    // strip with vertical separators (todayPnl / changePct / weight).
    // The legacy dateLabel cell is dropped from the whitelist.
    expect(getCssRule('.stock-breakdown-kpi-grid')).toContain(
      'grid-template-columns: repeat(3, minmax(0, 1fr))'
    )
    expect(getMobileCssRule('.stock-breakdown-kpi-grid')).toContain('grid-template-columns: 1fr')
    expect(getMobileCssRule('.daily-ready-hero-narrative')).toContain('font-size: 26px')
    expect(getMobileCssRule('.daily-ready-conclusion-pullquote')).toContain('font-size: 17px')
    expect(getMobileCssRule('.stock-breakdown-filter-chip')).toContain('font-size: 12px')
    expect(getMobileCssRule('.stock-breakdown-filter-chip')).toContain('padding: 6px 10px')
    expect(getMobileCssRule('.stock-breakdown-ai-body')).toContain('font-size: 20px')
    // 2026-06-09 v2 spec alignment: lock the canonical signature from
    // docs/design-handoff/2026-06-09設計交接檔/project/v2/panes.jsx:660-730
    // (StockBreakdown component) + DAILY-PAGE-SPEC.md §6.3.
    //  - 210px fixed left meta column (replaces the earlier 1fr:1.5fr and
    //    the 0.62fr:1.38fr prod drift)
    //  - 48px inter-column gap
    //  - asymmetric `28px 0 28px 28px` padding (left padding matters so
    //    text doesn't kiss the tone-coloured `border-left`)
    //  - 4px tone-coloured `border-left` (replacing the removed
    //    `::before` rail of the older prod implementation)
    //  - 1px top separator carrying the editorial row rhythm
    // Tone palette (5 distinct per DAILY-LOCK 契約 3): 順風 pos → cta · 熱 hot →
    // cta-soft · 逆風 warn → ink · 危險 neg → negative · 穩 neutral → iron.
    expect(getCssRule('.stock-breakdown-card')).toContain('grid-template-columns: 210px 1fr')
    expect(getCssRule('.stock-breakdown-card')).toContain('gap: 48px')
    expect(getCssRule('.stock-breakdown-card')).toContain('padding: 28px 0 28px 28px')
    expect(getCssRule('.stock-breakdown-card')).toContain('border-top: 1px solid')
    expect(getCssRule('.stock-breakdown-card')).toContain('border-left: 4px solid')
    expect(getCssRule('.stock-breakdown-card')).toContain('background: transparent')
    expect(getCssRule(".stock-breakdown-card[data-tone='pos']")).toContain('var(--cta, #ec662d)')
    expect(getCssRule(".stock-breakdown-card[data-tone='hot']")).toContain('var(--cta-soft')
    expect(getCssRule(".stock-breakdown-card[data-tone='warn']")).toContain('var(--ink, #0b120e)')
    expect(getCssRule(".stock-breakdown-card[data-tone='neg']")).toContain('var(--negative')
    expect(getCssRule('.stock-breakdown-card.is-focused')).toContain('inset 4px 0 0')
    expect(getCssRule('.stock-breakdown-card.is-focused')).not.toContain('0 0 0 3px')
  })

  it('renders the conclusion headline from dailyReport with schema accent', () => {
    renderReady()

    const title = screen.getByRole('heading', { name: /今天，台積電/ })
    expect(title).toHaveTextContent('今天，台積電守住了你的核心部位。')
    expect(title.querySelector('.daily-ready-conclusion-accent')?.textContent).toBe('守住')
  })

  it('uses neutral conclusion copy when no schema headline or AI insight exists', () => {
    renderReady({
      dailyReport: {
        ...dailyReport,
        conclusionHeadline: null,
        conclusionAccent: null,
        aiInsight: '',
      },
    })

    expect(screen.getByRole('heading', { name: /沒有可顯示的總體結論/ })).toHaveTextContent(
      '沒有可顯示的總體結論。'
    )
    expect(screen.queryByText('今天，半導體權值幫你扛住了一檔該賣的。')).not.toBeInTheDocument()
    expect(screen.getByTestId('daily-ready-state')).not.toHaveTextContent('該賣')
  })

  it('shows an AccuracyGate badge when accuracyGate is present', () => {
    renderReady({
      accuracyGate: {
        reason: 'stale-data',
        resource: 'daily',
        context: { pendingCodes: ['2330'] },
      },
    })

    expect(screen.getByTestId('daily-ready-accuracy-gate-badge')).toHaveTextContent('準確性閘門')
    expect(screen.getByTestId('accuracy-gate-block')).toBeInTheDocument()
  })

  it('renders no more than five holdings perf bars with cta and textSec tones', () => {
    renderReady()

    const rows = screen.getAllByTestId('holdings-perf-row')
    expect(rows).toHaveLength(5)
    expect(rows.some((row) => row.getAttribute('data-tone') === 'cta')).toBe(true)
    expect(rows.some((row) => row.getAttribute('data-tone') === 'textSec')).toBe(true)
    expect(
      within(screen.getByTestId('holdings-perf-bars')).queryByText('6669')
    ).not.toBeInTheDocument()
  })

  it('scales the largest ready perf bar to 100% from the row edge', () => {
    renderReady()

    const rows = screen.getAllByTestId('holdings-perf-row')
    const firstFill = rows[0].querySelector('.holdings-perf-fill')
    expect(rows[0]).toHaveTextContent('3017')
    expect(firstFill?.style.getPropertyValue('--holdings-perf-width')).toBe('100%')
  })

  it('can drive ready perf bars and breakdown counts from dailyReport rows', () => {
    const stockBreakdownRows = holdings.slice(0, 5).map((row) => ({
      ...row,
      rowKind: 'ai',
      isAnomaly: row.code === '2454' || row.code === '3013',
      isTailwind: row.code === '2330' || row.code === '3017' || row.code === '2891',
      isHeadwind: row.code === '2454' || row.code === '3013',
    }))
    renderReady({
      holdings: [],
      dailyReport: {
        ...dailyReport,
        perfRows: stockBreakdownRows,
        stockBreakdownRows,
      },
    })

    expect(screen.getAllByTestId('holdings-perf-row')).toHaveLength(5)
    expect(screen.getByTestId('stock-breakdown-filter-chip-all')).toHaveTextContent('5')
    expect(screen.getByTestId('stock-breakdown-filter-chip-anomaly')).toHaveTextContent('2')
    expect(screen.getByTestId('stock-breakdown-filter-chip-tailwind')).toHaveTextContent('3')
    expect(screen.getByTestId('stock-breakdown-filter-chip-headwind')).toHaveTextContent('2')
  })

  it('does not synthesize stock breakdown cards from holdings for summary reports', () => {
    const { container } = render(
      <StockBreakdownSection
        holdings={holdings}
        dailyReport={{
          id: 'summary-no-stock-rows',
          analysisStage: 't1-confirmed',
          analysisStatus: 'partial',
          aiInsight: '只有組合層摘要，個股拆解尚未產出。',
          stockSignalMeta: { contractEnabled: true, targetCount: holdings.length, validCount: 0 },
          stockBreakdownRows: [],
        }}
      />
    )

    expect(container.firstChild).toBeNull()
    expect(screen.queryByTestId('stock-breakdown-section')).not.toBeInTheDocument()
  })

  it('renders stock breakdown cards when a full report has explicit rows', () => {
    render(<StockBreakdownSection holdings={[]} dailyReport={dailyReport} />)

    fireEvent.click(screen.getByTestId('stock-breakdown-filter-chip-all'))
    expect(screen.getAllByTestId('stock-breakdown-card')).toHaveLength(6)
  })

  it('does not mount READY stock breakdown for fallback rows with stale validCount', () => {
    renderReady({
      dailyReport: {
        ...dailyReport,
        stockSignalMeta: {
          contractEnabled: true,
          targetCount: 1,
          validCount: 1,
          source: 'ai-stock-signals',
        },
        stockBreakdownRows: [
          {
            code: '2330',
            name: '台積電',
            rowKind: 'fallback',
            signal: '順風 · 加碼有理',
            todayPct: 1.1,
          },
        ],
      },
    })

    expect(screen.getByTestId('daily-ready-no-ai-rows')).toHaveTextContent(
      '沒有可顯示的個股 AI 判定'
    )
    expect(screen.queryByTestId('stock-breakdown-section')).not.toBeInTheDocument()
  })

  it('defaults the StockBreakdownSection filter to 今日異常', () => {
    renderReady()

    expect(screen.getByTestId('stock-breakdown-filter-chip-anomaly')).toHaveAttribute(
      'aria-selected',
      'true'
    )
  })

  it('computes archive date input min and max from unsorted items', () => {
    render(
      <DailyArchiveTimeline
        selectedDate="2026/05/10"
        items={[
          { id: 'middle', date: '2026/05/10' },
          { id: 'oldest', date: '2026/05/01' },
          { id: 'newest', date: '2026/05/14' },
        ]}
        onSelect={vi.fn()}
      />
    )

    const input = screen.getByTestId('daily-archive-date-input')
    expect(input).toHaveAttribute('min', '2026-05-01')
    expect(input).toHaveAttribute('max', '2026-05-14')
  })

  it('renders archive-selected report after sanitize (no stale holdings leak)', () => {
    const scopedHoldings = [{ code: '2330', name: '台積電' }]
    const currentReport = {
      ...dailyReport,
      id: 'daily-current-sanitized',
      date: '2026/05/16',
      time: '18:40',
      signalSummary: '台積電今日維持計畫。',
      aiInsight: '台積電今日維持計畫。',
      stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
      stockBreakdownRows: [
        { code: '2330', name: '台積電', signal: '穩 · 按計畫檢查', rowKind: 'signal' },
      ],
      changes: [{ code: '2330', name: '台積電', changePct: 1.2 }],
    }
    const archiveReport = {
      ...dailyReport,
      id: 'daily-archive-stale-holding',
      date: '2026/05/15',
      time: '18:10',
      signalSummary: '聯發科 2454 轉弱，但台積電 2330 續強。',
      aiInsight: '聯發科 2454 轉弱，但台積電 2330 續強。',
      stockSignalMeta: { contractEnabled: true, targetCount: 2, validCount: 2 },
      stockBreakdownRows: [
        { code: '2454', name: '聯發科', signal: '逆風 · 留意停損', rowKind: 'signal' },
        { code: '2330', name: '台積電', signal: '穩 · 按計畫檢查', rowKind: 'signal' },
      ],
      changes: [
        { code: '2454', name: '聯發科', changePct: -2.2 },
        { code: '2330', name: '台積電', changePct: 1.1 },
      ],
    }

    render(
      <DailyReportPanel
        morningNote={null}
        dailyReport={currentReport}
        analysisHistory={[archiveReport]}
        analyzing={false}
        analyzeStep=""
        dailyExpanded={false}
        setDailyExpanded={vi.fn()}
        runDailyAnalysis={vi.fn()}
        newsEvents={[]}
        setTab={vi.fn()}
        setExpandedNews={vi.fn()}
        maybeAutoConfirmDailyReport={vi.fn()}
        staleStatus="fresh"
        operatingContext={{ portfolio: { id: 'me' }, portfolioLabel: '小奎主要投資' }}
        holdings={scopedHoldings}
      />
    )

    fireEvent.change(screen.getByTestId('daily-archive-date-input'), {
      target: { value: '2026-05-15' },
    })

    const readyState = screen.getByTestId('daily-ready-state')
    expect(readyState).toHaveTextContent('非持倉標的')
    expect(readyState).not.toHaveTextContent('聯發科')
    expect(readyState).not.toHaveTextContent('2454')

    fireEvent.click(screen.getByTestId('stock-breakdown-filter-chip-all'))
    expect(screen.getAllByTestId('stock-breakdown-card')).toHaveLength(1)
    expect(screen.getByTestId('stock-breakdown-card')).toHaveTextContent('台積電')
    expect(screen.getByTestId('stock-breakdown-card')).not.toHaveTextContent('聯發科')
  })

  it('renders READY empty state for legacy rows without leaking action or fake AI verdict', () => {
    renderReady({
      holdings: [{ code: '2330', name: '台積電', todayPct: 1.1, weight: 0.2 }],
      dailyReport: {
        ...dailyReport,
        changes: [{ code: '2330', name: '台積電', action: '減碼', changePct: 1.1 }],
        stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
        stockBreakdownRows: [
          {
            code: '2330',
            name: '台積電',
            todayPct: 1.1,
            weight: 0.2,
            signal: '',
            action: '減碼',
          },
        ],
      },
    })

    expect(screen.getByTestId('daily-ready-no-ai-rows')).toHaveTextContent(
      '沒有可顯示的個股 AI 判定'
    )
    expect(screen.queryByTestId('stock-breakdown-section')).not.toBeInTheDocument()
    expect(screen.queryByText('減碼')).not.toBeInTheDocument()
    expect(screen.queryByText('AI 判定為')).not.toBeInTheDocument()
  })

  it('renders READY empty state instead of invalid record.signal text', () => {
    renderReady({
      holdings: [{ code: '2330', name: '台積電', todayPct: 4.1, weight: 0.2, signal: '看多' }],
      dailyReport: {
        ...dailyReport,
        stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
        stockBreakdownRows: [
          { code: '2330', name: '台積電', todayPct: 4.1, weight: 0.2, signal: '看多' },
        ],
      },
    })

    expect(screen.getByTestId('daily-ready-no-ai-rows')).toBeInTheDocument()
    expect(screen.queryByTestId('stock-breakdown-section')).not.toBeInTheDocument()
    expect(screen.queryByText('看多')).not.toBeInTheDocument()
  })

  it('renders structured stock signal rows with AI judgment, KPI cells, and tags', () => {
    renderReady({
      holdings: [],
      dailyReport: {
        ...dailyReport,
        changes: [{ code: '2330', name: '台積電', changePct: 2.2, todayPnl: 1200 }],
        stockBreakdownRows: [
          {
            code: '2330',
            name: '台積電',
            signal: '順風 · 加碼有理',
            verdict: '外資續買且月營收仍新鮮。',
            todayPnl: 1200,
            todayPct: 2.2,
            weight: 0.28,
            dateLabel: '2026-04-28',
            tags: ['半導體', 'AI'],
            isTailwind: true,
            rowKind: 'ai',
          },
        ],
      },
    })

    fireEvent.click(screen.getByTestId('stock-breakdown-filter-chip-all'))
    const card = screen.getByTestId('stock-breakdown-card')
    expect(card).toHaveTextContent('順風 · 加碼有理')
    // 2026-06-11 (user: 冗詞): the "AI 判定為" lead-in was removed; the verdict
    // heading now opens directly with the colour-coded word.
    expect(card).not.toHaveTextContent('AI 判定為')
    expect(within(card).getByTestId('stock-breakdown-verdict-word')).toHaveTextContent('順風')
    expect(card).toHaveTextContent('外資續買且月營收仍新鮮。')
    // 2026-06-11 per DAILY-PAGE-DESIGN-LOCK §「契約 1」: KPI strip is
    // market-data evidence (外資/法人目標/估值), not user-account metrics
    // (todayPnl/ChgPct/部位/日期). Without evidenceStrip on the fixture,
    // the cells show 本期未涵蓋 placeholders; today's +2.20% / weight 28%
    // still render in the left-column meta stats.
    expect(card).toHaveTextContent('外資買賣超')
    expect(card).toHaveTextContent('法人目標')
    expect(card).toHaveTextContent('+2.20%') // left meta
    expect(card).toHaveTextContent('28%') // weight in left meta
    expect(card).not.toHaveTextContent('今日 P&L')
    expect(card).not.toHaveTextContent('ChgPct')
    expect(card).not.toHaveTextContent('2026/04/28')
    expect(card).toHaveTextContent('半導體')
    expect(card).toHaveTextContent('AI')
  })

  it('clicking 全部 renders every holding as a hero card', () => {
    renderReady()

    fireEvent.click(screen.getByTestId('stock-breakdown-filter-chip-all'))

    expect(screen.getAllByTestId('stock-breakdown-card')).toHaveLength(6)
    expect(screen.getByText('緯穎')).toBeInTheDocument()
    const firstCard = screen.getAllByTestId('stock-breakdown-card')[0]
    // 2026-06-11 per DAILY-PAGE-DESIGN-LOCK §「契約 1」 the KPI strip
    // now carries market-data evidence keys (foreignStreak / analystTarget
    // / valuation), not user-account ones. Today's pct stays in the
    // left-column meta stats — assert the new evidence cells render
    // instead of regression-locking the user-account-key drift.
    const kpiCells = firstCard.querySelectorAll('[data-testid="stock-breakdown-kpi-cell"]')
    expect(kpiCells.length).toBe(3)
    const kpiKeys = Array.from(kpiCells).map((c) => c.getAttribute('data-kpi-key'))
    expect(kpiKeys).toEqual(expect.arrayContaining(['foreignStreak', 'analystTarget', 'valuation']))
    // The +3.20% still appears in the left-column meta stats.
    expect(firstCard.textContent).toContain('+3.20%')
    // 2026-06-11 (user: 冗詞): the "AI 判定為" lead-in was removed — assert it is
    // GONE, the heading still carries the verdict word, and the old verbose echo
    // keywords stay gone so a regression to the echo fallback fails the test.
    const verdictHeading = within(firstCard).getByTestId('stock-breakdown-verdict-heading')
    expect(verdictHeading).not.toHaveTextContent('AI 判定為')
    expect(
      within(verdictHeading).getByTestId('stock-breakdown-verdict-word').textContent
    ).toBeTruthy()
    const verdictText = verdictHeading.textContent || ''
    expect(verdictText).not.toContain('結論：')
    expect(verdictText).not.toContain('明天先看原 thesis')
  })

  it('clicking 順風 renders only tailwind holdings', () => {
    renderReady()

    fireEvent.click(screen.getByTestId('stock-breakdown-filter-chip-tailwind'))

    const cards = screen.getAllByTestId('stock-breakdown-card')
    expect(cards).toHaveLength(2)
    const cardText = cards.map((card) => card.textContent).join(' ')
    expect(cardText).toContain('台積電')
    expect(cardText).toContain('中信金')
    expect(cardText).not.toContain('聯發科')
  })

  it('shows collapsed non-matching stocks and toggles the small list', () => {
    renderReady()

    const collapsed = screen.getByTestId('stock-breakdown-collapsed')
    expect(collapsed).toHaveTextContent('另外 3 檔')
    expect(within(collapsed).getByRole('button', { name: '展開全部 →' })).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('stock-breakdown-expand-button'))
    expect(screen.getByTestId('stock-breakdown-collapsed-list')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('stock-breakdown-collapse-button'))
    expect(screen.queryByTestId('stock-breakdown-collapsed-list')).not.toBeInTheDocument()
    expect(screen.getByTestId('stock-breakdown-expand-button')).toBeInTheDocument()
  })

  it('wires preview and export action buttons to props', () => {
    const onPreviewReport = vi.fn()
    const onExportPdf = vi.fn()
    renderReady({ onPreviewReport, onExportPdf })

    fireEvent.click(screen.getByRole('button', { name: '預覽報告' }))
    fireEvent.click(screen.getByTestId('daily-pdf-export-button'))

    expect(onPreviewReport).toHaveBeenCalledTimes(1)
    expect(onExportPdf).toHaveBeenCalledTimes(1)
  })

  it('falls back to the print page when ready actions have no external handlers', () => {
    const open = vi.fn()
    vi.stubGlobal('open', open)
    renderReady({ onPreviewReport: undefined, onExportPdf: undefined })

    fireEvent.click(screen.getByRole('button', { name: '預覽報告' }))
    fireEvent.click(screen.getByTestId('daily-pdf-export-button'))

    expect(open).toHaveBeenCalledTimes(2)
    expect(open).toHaveBeenNthCalledWith(1, '/daily-report-print.html', '_blank')
    expect(open).toHaveBeenNthCalledWith(2, '/daily-report-print.html', '_blank')
    vi.unstubAllGlobals()
  })

  it('renders empty copy for holdings=[] without crashing', () => {
    renderReady({
      holdings: [],
      dailyReport: {
        id: 'daily-summary-empty-holdings',
        date: '2026/04/28',
        time: '13:42',
        analysisStage: 't1-confirmed',
        analysisStatus: 'partial',
        aiInsight: '只有組合層摘要。',
        stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 0 },
        stockBreakdownRows: [],
      },
    })

    expect(screen.getByTestId('holdings-perf-empty')).toHaveTextContent('沒有可顯示的持倉表現')
    expect(screen.queryByTestId('stock-breakdown-section')).not.toBeInTheDocument()
  })

  it('falls back to placeholder narrative when signalSummary and aiInsight are missing', () => {
    renderReady({
      dailyReport: {
        ...dailyReport,
        signalSummary: null,
        aiInsight: null,
      },
    })

    expect(screen.getByText('AI 分析已完成，這裡沒有摘要。')).toBeInTheDocument()
  })

  it('disables PDF export for t0-preliminary with the title hint', () => {
    renderReady({
      dailyReport: {
        ...dailyReport,
        analysisStage: 't0-preliminary',
      },
    })

    const button = screen.getByTestId('daily-pdf-export-button')
    expect(button).toBeDisabled()
    expect(button).toHaveTextContent('輸出今日 PDF（限資料確認版）')
    expect(button.getAttribute('title')).toBe(
      '最新一份報告只有資料確認版可輸出 PDF，且須有 AI 內容'
    )
  })

  // Qwen PDF review: the C/D cover picker is a mobile-first affordance, so its
  // tap target must be >= 44px (WCAG 2.5.5 / iOS HIG), and the disabled state
  // must visibly grey out. jsdom can't compute external-stylesheet dims, so we
  // lock the CSS source rule body.
  it('C/D cover選擇器 has a 44px tap target + visible disabled state', () => {
    // Target the precise rules directly — getCssRule('.daily-pdf-cover-option')
    // prefix-matches the plural '.daily-pdf-cover-options' grid rule.
    const optionRule = cssSource.match(/\.daily-pdf-cover-option\s*\{([^}]*)\}/)?.[1] || ''
    expect(optionRule).toMatch(/width:\s*44px/)
    expect(optionRule).toMatch(/height:\s*44px/)
    expect(cssSource).toMatch(/\.daily-pdf-cover-options\s*\{[^}]*repeat\(2,\s*44px\)/)
    const disabledRule =
      cssSource.match(/\.daily-pdf-cover-option:disabled\s*\{([^}]*)\}/)?.[1] || ''
    expect(disabledRule).toMatch(/opacity:\s*0\.58/)
  })

  // Audit Phase 2C E1 (Codex enumeration) — `resolveConfidence` no
  // longer mints `88` when no real confidence source exists. Pre-fix,
  // every FULL-tier report missing the confidence fields rendered a
  // fabricated `信心 88%` chip. Now the chip hides entirely.
  it('hides confidence chip when FULL report has no real confidence source (Phase 2C E1)', () => {
    renderReady({
      dailyReport: {
        ...dailyReport,
        // Explicitly clear every confidence source the resolver looks at.
        confidencePct: undefined,
        confidence: undefined,
        aiConfidence: undefined,
        aggregateStats: undefined,
      },
    })

    expect(screen.queryByTestId('daily-ready-confidence-chip')).not.toBeInTheDocument()
    expect(screen.getByTestId('daily-ready-state')).not.toHaveTextContent('信心 88%')
  })

  it.each([
    ['success', '✓ 已更新'],
    ['failed', '✗ 失敗'],
    ['running', '• 當時處理中'],
    ['queued', '• 當時排隊中'],
    ['skipped', '— 主分析已含'],
  ])('renders fallback status %s as %s in analysis trace diagnostics', (_, label) => {
    renderReady({
      dailyReport: {
        ...dailyReport,
        analysisTrace: {
          totalMs: 1234,
          steps: {
            aiFallbackBrain: { status: _ },
          },
        },
      },
    })

    // 整格比對：「✗ 失敗」不得吃下退役的長句。
    expect(
      within(screen.getByTestId('daily-analysis-diagnostics')).getByText(label)
    ).toBeInTheDocument()
  })

  it('m1: disables preview button with the same title and waiting copy as export button', () => {
    renderReady({ benchmarkPending: true })
    const previewBtn = screen.getByTestId('daily-preview-report-button')
    const exportBtn = screen.getByTestId('daily-pdf-export-button')
    expect(previewBtn).toBeDisabled()
    expect(exportBtn).toBeDisabled()
    expect(previewBtn.getAttribute('title')).toBe(exportBtn.getAttribute('title'))
    expect(previewBtn.textContent).toBe('大盤比較載入中…')

    cleanup()
    renderReady({ canExportPdf: false })
    expect(screen.getByTestId('daily-preview-report-button')).toBeDisabled()
    expect(screen.getByTestId('daily-preview-report-button').getAttribute('title')).toBe(
      screen.getByTestId('daily-pdf-export-button').getAttribute('title')
    )
  })

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty string', ''],
    ['em-dash', '—'],
  ])(
    'PD-85 #19: renders FinMind 檔數不明 (not FinMind 5/5) when missingCodes is %s',
    (_label, badMissing) => {
      const hydration = { ms: 120, requestedCodes: 5 }
      if (badMissing !== undefined) hydration.missingCodes = badMissing
      renderReady({
        dailyReport: {
          ...dailyReport,
          analysisTrace: {
            totalMs: 480,
            steps: { finmindHydration: hydration },
          },
        },
      })

      const diagnostics = screen.getByTestId('daily-analysis-diagnostics')
      expect(diagnostics).toHaveTextContent('FinMind 檔數不明')
      expect(diagnostics).not.toHaveTextContent('FinMind 筆數不明')
      expect(diagnostics).not.toHaveTextContent('FinMind 5/5')
    }
  )

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['empty string', ''],
  ])(
    'PD-85 #19: renders FinMind 檔數不明 (not /0 or -3 ratio) when requestedCodes is %s and missingCodes is 3',
    (_label, badRequested) => {
      const hydration = { ms: 120, missingCodes: 3 }
      if (badRequested !== undefined) hydration.requestedCodes = badRequested
      renderReady({
        dailyReport: {
          ...dailyReport,
          analysisTrace: {
            totalMs: 480,
            steps: { finmindHydration: hydration },
          },
        },
      })

      const diagnostics = screen.getByTestId('daily-analysis-diagnostics')
      expect(diagnostics).toHaveTextContent('FinMind 檔數不明')
      expect(diagnostics).not.toHaveTextContent('/0')
      expect(diagnostics).not.toHaveTextContent('-3')
      expect(diagnostics).not.toHaveTextContent('NaN')
    }
  )

  it('PD-85 #19: formats 1,234 and preserves genuine 3/5 and 5/5 FinMind trace counts', () => {
    const { rerender } = renderReady({
      dailyReport: {
        ...dailyReport,
        analysisTrace: {
          totalMs: 480,
          steps: {
            finmindHydration: { ms: 120, requestedCodes: '1,234', missingCodes: '1,234' },
          },
        },
      },
    })
    expect(screen.getByTestId('daily-analysis-diagnostics')).toHaveTextContent('FinMind 0/1,234')

    rerender(
      <DailyReadyState
        dailyReport={{
          ...dailyReport,
          analysisTrace: {
            totalMs: 480,
            steps: { finmindHydration: { ms: 120, requestedCodes: 5, missingCodes: 2 } },
          },
        }}
        holdings={holdings}
        analysisHistory={[]}
        viewMode="retail"
        analyzing={false}
        analyzeStep=""
        onPreviewReport={vi.fn()}
        onExportPdf={vi.fn()}
        pdfExportStatus="idle"
        printGateBenchmarkStatus="ready"
        benchmarkPending={false}
        accuracyGate={null}
      />
    )
    expect(screen.getByTestId('daily-analysis-diagnostics')).toHaveTextContent('FinMind 3/5')

    rerender(
      <DailyReadyState
        dailyReport={{
          ...dailyReport,
          analysisTrace: {
            totalMs: 480,
            steps: { finmindHydration: { ms: 120, requestedCodes: 5, missingCodes: 0 } },
          },
        }}
        holdings={holdings}
        analysisHistory={[]}
        viewMode="retail"
        analyzing={false}
        analyzeStep=""
        onPreviewReport={vi.fn()}
        onExportPdf={vi.fn()}
        pdfExportStatus="idle"
        printGateBenchmarkStatus="ready"
        benchmarkPending={false}
        accuracyGate={null}
      />
    )
    expect(screen.getByTestId('daily-analysis-diagnostics')).toHaveTextContent('FinMind 5/5')
  })
})
