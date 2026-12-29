// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DailyReportPanel } from '../../src/components/reports/DailyReportPanel.jsx'
import { DailyReadyState } from '../../src/components/reports/DailyReadyState.jsx'
import { DailyReportEvidenceSections } from '../../src/components/reports/DailyReportEvidenceSections.jsx'
import { FixedClosingReportView } from '../../src/components/reports/FixedClosingReportView.jsx'
import { PRINT_PAYLOAD_KEY_PREFIX } from '../../src/lib/dailyPrintPayload.js'
import { HPI_DISCLOSURE_ORDER } from '../../src/lib/holdingsPriceIndexDisclosures.js'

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
  newsEvents: [],
  setTab: vi.fn(),
  setExpandedNews: vi.fn(),
  maybeAutoConfirmDailyReport: vi.fn(),
  expandedStock: null,
  setExpandedStock: vi.fn(),
  strategyBrain: {},
  staleStatus: 'fresh',
  operatingContext: { portfolio: { id: 'me' }, portfolioLabel: '小奎主要投資' },
  holdings: [
    { code: '2330', name: '台積電', industry: '半導體' },
    { code: '2454', name: '聯發科', industry: '半導體' },
  ],
  totalVal: 1234567,
  portfolioName: '小奎主要投資',
  holdingsPriceIndexState: { status: 'unavailable', data: null },
}

function buildReport(overrides = {}) {
  return {
    id: 'daily-2026-05-07',
    date: '2026/05/07',
    time: '15:00',
    totalTodayPnl: 5170,
    aiInsight: '今日重點：警示集中在 2330 + 2454。',
    changes: [
      { code: '2330', name: '台積電', price: 990, changePct: 4.2, todayPnl: 4200, type: '股票' },
      { code: '2454', name: '聯發科', price: 1255, changePct: -3.5, todayPnl: -90, type: '股票' },
    ],
    anomalies: [],
    eventCorrelations: [],
    eventAssessments: [],
    needsReview: [],
    analysisStage: 't1-confirmed',
    analysisStageLabel: '資料確認版',
    analysisStatus: 'succeeded',
    analysisVersion: 2,
    // Audit Phase 2A (Codex A2) — `getDailyReportStockSignalValidCount`
    // now recounts from `stockBreakdownRows` and only mints FULL tier
    // when rows have genuine signals (not legacy placeholders). The
    // fixture must include actual rows with a whitelist signal so the
    // FULL tier gate fires.
    stockSignalMeta: {
      contractEnabled: true,
      targetCount: 2,
      validCount: 2,
      source: 'ai-stock-signals',
    },
    stockBreakdownRows: [
      { code: '2330', name: '台積電', signal: '順風 · 加碼有理', rowKind: 'ai', aiStatus: 'ok' },
      { code: '2454', name: '聯發科', signal: '逆風 · 留意停損', rowKind: 'ai', aiStatus: 'ok' },
    ],
    ...overrides,
  }
}

function readyHpi(portfolioId = 'me') {
  return {
    status: 'ready',
    data: {
      status: 'ready',
      portfolioId,
      basis: 'price-return',
      index: { observationDate: '2026-05-07', previousDate: '2026-05-06' },
      coverage: { pricedCount: 2, eligibleCount: 2, excludedWarrantCount: 1 },
      vsBenchmark: {
        status: 'ready',
        latestDate: '2026-05-07',
        previousDate: '2026-05-06',
        portfolioReturnPct: 0.61,
        benchmarkReturnPct: 0.4,
        diffPct: 0.21,
      },
      disclosures: [...HPI_DISCLOSURE_ORDER],
    },
  }
}

/**
 * `tests/setup.js` mocks the global `localStorage` with no-op `vi.fn()`
 * spies (default return = `undefined`), which makes any setItem/getItem
 * round-trip silently drop on the floor. The §3.7 bridge needs a real
 * working in-memory storage to verify writes, so swap one in for these
 * tests and restore the original at teardown.
 */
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

function getPrintPayloadKeys() {
  const keys = []
  for (let i = 0; i < localStorage.length; i += 1) {
    const k = localStorage.key(i)
    if (k && k.startsWith(PRINT_PAYLOAD_KEY_PREFIX)) keys.push(k)
  }
  return keys
}

describe('components/DailyReportPanel · §3.7 daily PDF export button', () => {
  let openSpy
  let originalLocalStorage
  let fetchSpy
  beforeEach(() => {
    window.history.replaceState(null, '', '/')
    originalLocalStorage = globalThis.localStorage
    globalThis.localStorage = makeMemoryStorage()
    openSpy = vi
      .spyOn(window, 'open')
      .mockImplementation(() => /** @type {any} */ ({ closed: false }))
    // PD-80: export opens the print page synchronously without hitting any
    // server PDF endpoint. Keep a rejecting fetch spy to verify zero calls.
    fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.reject(new Error('test: unexpected fetch')))
  })
  afterEach(() => {
    cleanup()
    openSpy?.mockRestore()
    fetchSpy?.mockRestore()
    vi.restoreAllMocks()
    globalThis.localStorage = originalLocalStorage
  })

  /**
   * Wrap an event firing in `await act(async () => …)` so React + the
   * async handleExportPdf finish before the next assertion. Returns the
   * cleanly resolved promise so a test can chain straight after.
   * Use this in place of bare `fireEvent.click(pdfButton)` wherever the
   * test then asserts post-click state (localStorage write, openSpy
   * call, error banner).
   */
  async function clickAsync(element) {
    await act(async () => {
      fireEvent.click(element)
    })
  }

  it('renders the export button enabled when the report is t1-confirmed', () => {
    render(<DailyReportPanel {...baseProps} dailyReport={buildReport()} />)
    const btn = screen.getByTestId('daily-pdf-export-button')
    expect(btn).toBeInTheDocument()
    expect(btn).not.toBeDisabled()
    expect(btn.textContent).toContain('輸出今日 PDF')
  })

  it('does not expose PDF export or write a payload when the report is summary tier', () => {
    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={buildReport({
          analysisStatus: 'succeeded',
          stockSignalMeta: { contractEnabled: true, targetCount: 2, validCount: 0 },
          stockBreakdownRows: [],
        })}
      />
    )

    expect(screen.queryByRole('button', { name: /輸出.*PDF/ })).toBeNull()
    expect(screen.queryByTestId('daily-pdf-export-button')).toBeNull()
    expect(
      screen.getByText(/最新一份報告只有資料確認版可輸出 PDF，且須有 AI 內容。/)
    ).toBeInTheDocument()
    expect(getPrintPayloadKeys()).toHaveLength(0)
    expect(openSpy).not.toHaveBeenCalled()
  })

  it('does not visibly expose PDF export or write a payload for usable t0-preliminary reports', () => {
    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={buildReport({ analysisStage: 't0-preliminary' })}
      />
    )
    expect(screen.queryByRole('button', { name: /輸出今日 PDF/ })).toBeNull()
    const hiddenSlot = screen.getByTestId('daily-pdf-export-button')
    expect(hiddenSlot).toBeInTheDocument()
    expect(hiddenSlot).not.toBeVisible()
    expect(hiddenSlot).toBeDisabled()
    fireEvent.click(hiddenSlot)
    expect(getPrintPayloadKeys()).toHaveLength(0)
    expect(openSpy).not.toHaveBeenCalled()
  })

  it('writes a payload to localStorage and opens the print page with payloadKey query', async () => {
    render(<DailyReportPanel {...baseProps} dailyReport={buildReport()} />)
    await clickAsync(screen.getByTestId('daily-pdf-export-button'))

    // localStorage now contains exactly one print-payload entry with the
    // expected portfolio + report fields.
    const keys = getPrintPayloadKeys()
    expect(keys).toHaveLength(1)
    const payload = JSON.parse(localStorage.getItem(keys[0]) || 'null')
    expect(payload.sourceReportId).toBe('daily-2026-05-07')
    expect(payload.portfolioName).toBe('小奎主要投資')
    expect(payload.totalVal).toBe(1234567)
    expect(payload.holdingsCount).toBe(2)
    expect(payload.changes).toHaveLength(2)

    // window.open called synchronously with payloadKey URL (no noopener so popup-block is detectable)
    expect(openSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy.mock.calls.some(([u]) => String(u).includes('/api/daily-report-pdf'))).toBe(
      false
    )
    const [url, target, features] = openSpy.mock.calls[0]
    const id = keys[0].slice(PRINT_PAYLOAD_KEY_PREFIX.length)
    expect(url).toBe(`/daily-report-print.html?payloadKey=${id}&cover=c`)
    expect(target).toBe('_blank')
    expect(features).toBeUndefined()
  })

  it('opens the print page with the selected D cover variant and zero server fetch', async () => {
    render(<DailyReportPanel {...baseProps} dailyReport={buildReport()} />)
    expect(screen.getByTestId('daily-pdf-cover-c')).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByTestId('daily-pdf-cover-d'))
    expect(screen.getByTestId('daily-pdf-cover-d')).toHaveAttribute('aria-checked', 'true')

    await clickAsync(screen.getByTestId('daily-pdf-export-button'))

    expect(fetchSpy.mock.calls.some(([u]) => String(u).includes('/api/daily-report-pdf'))).toBe(
      false
    )
    const keys = getPrintPayloadKeys()
    expect(keys).toHaveLength(1)
    const id = keys[0].slice(PRINT_PAYLOAD_KEY_PREFIX.length)
    const payload = JSON.parse(localStorage.getItem(keys[0]) || 'null')
    expect(payload.sourceReportId).toBe('daily-2026-05-07')
    expect(openSpy).toHaveBeenCalledWith(
      `/daily-report-print.html?payloadKey=${id}&cover=d`,
      '_blank'
    )
  })

  it('keeps the selected D cover when exporting directly to the print page', async () => {
    render(<DailyReportPanel {...baseProps} dailyReport={buildReport()} />)
    fireEvent.click(screen.getByTestId('daily-pdf-cover-d'))

    await clickAsync(screen.getByTestId('daily-pdf-export-button'))

    const keys = getPrintPayloadKeys()
    expect(keys).toHaveLength(1)
    const id = keys[0].slice(PRINT_PAYLOAD_KEY_PREFIX.length)
    expect(openSpy).toHaveBeenCalledWith(
      `/daily-report-print.html?payloadKey=${id}&cover=d`,
      '_blank'
    )
  })

  it('writes the PDF payload from the visible runtime report instead of the raw prop', async () => {
    const staleLocalReport = buildReport({
      id: 'daily-2026-04-15',
      date: '2026/04/15',
      aiInsight: 'stale local report',
    })
    const visibleRuntimeReport = buildReport({
      id: 'daily-2026-05-15',
      date: '2026/05/15',
      aiInsight: 'fresh visible report',
    })

    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={staleLocalReport}
        analysisHistory={[visibleRuntimeReport, staleLocalReport]}
      />
    )
    await clickAsync(screen.getByTestId('daily-pdf-export-button'))

    const keys = getPrintPayloadKeys()
    expect(keys).toHaveLength(1)
    const payload = JSON.parse(localStorage.getItem(keys[0]) || 'null')
    expect(payload.sourceReportId).toBe('daily-2026-05-15')
    expect(payload.reportDate).toBe('2026/05/15')
    expect(payload.aiInsight).toContain('fresh visible')
  })

  // Audit Phase 2B B1 (Codex enumeration) — selecting an archived
  // report changes the visible surface but the PDF export must follow
  // the visible report, not the panel head. Pre-fix, the user saw
  // archive but exported `panelDailyReport ?? dailyReport`. Now
  // `exportDailyReport` is keyed off `selectedRitualReport`.
  // Audit Phase 2B R2 (Codex R1 P1) — `dailyAccuracyGateKey` previously
  // used `panelDailyReport?.id` for dismissal tracking. If current and
  // archive shared the same reason+resource, dismissing current's gate
  // suppressed archive's gate too even though they are separate reports.
  it('re-shows a same-reason accuracy gate after switching from current to gated archive', () => {
    const currentReport = buildReport({
      id: 'daily-current-gated',
      date: '2026/05/16',
      accuracyDebriefAudit: {
        provided: true,
        complied: false,
        citedDates: [],
        citedTitles: [],
      },
    })
    const archiveReport = buildReport({
      id: 'daily-archive-gated',
      date: '2026/05/15',
      accuracyDebriefAudit: {
        provided: true,
        complied: false,
        citedDates: [],
        citedTitles: [],
      },
    })

    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={currentReport}
        analysisHistory={[archiveReport]}
      />
    )

    expect(screen.getByTestId('accuracy-gate-block')).toHaveAttribute(
      'data-reason',
      'accuracy-debrief-ignored'
    )
    fireEvent.click(screen.getByTestId('accuracy-gate-dismiss'))
    expect(screen.queryByTestId('accuracy-gate-block')).not.toBeInTheDocument()

    fireEvent.change(screen.getByTestId('daily-archive-date-input'), {
      target: { value: '2026-05-15' },
    })

    expect(screen.getByTestId('accuracy-gate-block')).toHaveAttribute(
      'data-reason',
      'accuracy-debrief-ignored'
    )
  })

  // 2026-06-03 W2 (Cluster C Stage 1): cross-date archive PDF export is
  // now blocked. Pre-W2 behavior (exporting the archive with current
  // holdings/morningNote) created a wrong-data artifact. See
  // docs/decisions/2026-06-03-daily-surface-selector.md §4.
  it('allows archive PDF export across dates and writes a payload (2026-06-09 dogfood revert)', async () => {
    // Pre-2026-06-09: cross-date archive export was hard-blocked with
    // `archive-context-not-synced`. User explicitly flagged this as
    // broken — every past 收盤分析 was non-exportable. The PDF template
    // already serializes the report's own snapshot so the cross-date
    // export is content-correct. Hard block removed; advisory warning
    // can be reintroduced later as a soft UX hint.
    const currentReport = buildReport({
      id: 'daily-current-export',
      date: '2026/05/16',
      aiInsight: 'today fresh',
    })
    const archiveReport = buildReport({
      id: 'daily-archive-export',
      date: '2026/05/15',
      time: '18:10',
      aiInsight: 'archive content',
    })

    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={currentReport}
        analysisHistory={[archiveReport]}
      />
    )

    // User selects the archived date.
    fireEvent.change(screen.getByTestId('daily-archive-date-input'), {
      target: { value: '2026-05-15' },
    })

    const btn = screen.getByTestId('daily-pdf-export-button')
    expect(btn).not.toBeDisabled()
    expect(btn.getAttribute('aria-disabled')).not.toBe('true')

    await clickAsync(btn)

    const keys = []
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i)
      if (k && k.startsWith(PRINT_PAYLOAD_KEY_PREFIX)) keys.push(k)
    }
    expect(keys.length).toBeGreaterThan(0)
  })

  it('allows archive PDF export for SUMMARY-tier past archives stuck at t0-preliminary (PR #414 regression)', async () => {
    // 2026-06-09 dogfood follow-up: 3 of 6 selectable archive dates on
    // jcv-dev (6/7, 6/6, 5/21) were SUMMARY tier (aiInsight present, no
    // genuine per-stock signals) AND stuck at t0-preliminary (AI step
    // never finalized). PR #412 relaxed the panel gate to accept SUMMARY,
    // PR #414 relaxes the stage gate + the surface selector for past
    // archives so the button finally surfaces.
    const currentReport = buildReport({
      id: 'daily-current-full',
      date: '2026/06/08',
    })
    const summaryArchiveReport = buildReport({
      id: 'daily-archive-summary-067',
      date: '2026/06/07',
      time: '22:54',
      aiInsight: '組合層摘要已完成，但個股判定尚未補齊（夜間 t0 快版）。',
      analysisStatus: 'partial',
      analysisStage: 't0-preliminary',
      analysisStageLabel: '盤後快版',
      stockSignalMeta: { contractEnabled: true, targetCount: 2, validCount: 0 },
      stockBreakdownRows: [],
    })

    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={currentReport}
        analysisHistory={[summaryArchiveReport]}
      />
    )

    fireEvent.change(screen.getByTestId('daily-archive-date-input'), {
      target: { value: '2026-06-07' },
    })

    const btn = screen.getByTestId('daily-pdf-export-button')
    expect(btn).toBeInTheDocument()
    expect(btn).not.toBeDisabled()
    expect(btn.getAttribute('aria-disabled')).not.toBe('true')

    await clickAsync(btn)

    const keys = []
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i)
      if (k && k.startsWith(PRINT_PAYLOAD_KEY_PREFIX)) keys.push(k)
    }
    expect(keys.length).toBeGreaterThan(0)
  })

  it('records feedback metadata from the visible runtime report instead of the raw prop', () => {
    const staleLocalReport = buildReport({
      id: 'daily-2026-04-15',
      date: '2026/04/15',
      injectedKnowledgeIds: ['stale-kb'],
      aiInsight: 'stale feedback report',
    })
    const visibleRuntimeReport = buildReport({
      id: 'daily-2026-05-15',
      date: '2026/05/15',
      injectedKnowledgeIds: ['fresh-kb'],
      aiInsight: 'fresh feedback report',
    })

    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={staleLocalReport}
        analysisHistory={[visibleRuntimeReport, staleLocalReport]}
      />
    )

    const helpfulButton = screen
      .getAllByRole('button')
      .find((button) => button.textContent?.includes('👍'))
    expect(helpfulButton).toBeDefined()
    fireEvent.click(helpfulButton)

    const log = JSON.parse(localStorage.getItem('kb-feedback-log') || '[]')
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({
      analysisId: 'daily-2026-05-15',
      signal: 'helpful',
      date: '2026/05/15',
      injectedKnowledgeIds: ['fresh-kb'],
    })
  })

  it('surfaces a retryable error banner and does NOT open the page when localStorage.setItem throws a real QuotaExceededError (no silent fallback)', async () => {
    // Real DOMException with name='QuotaExceededError' so isQuotaExceededError
    // matches and the UI shows the genuine "已嘗試清理舊資料" copy.
    globalThis.localStorage.setItem = () => {
      throw new DOMException('quota exceeded', 'QuotaExceededError')
    }
    render(<DailyReportPanel {...baseProps} dailyReport={buildReport()} />)
    await clickAsync(screen.getByTestId('daily-pdf-export-button'))

    expect(openSpy).not.toHaveBeenCalled()
    expect(screen.getByTestId('daily-pdf-export-error')).toHaveTextContent('儲存空間已滿')
  })

  it('surfaces the write-failed banner (not the quota copy) when setItem throws a non-quota error', async () => {
    // A bare Error without name='QuotaExceededError' must NOT pretend cleanup
    // was attempted — the UI shows the neutral retry/refresh hint instead.
    globalThis.localStorage.setItem = () => {
      throw new Error('storage locked')
    }
    render(<DailyReportPanel {...baseProps} dailyReport={buildReport()} />)
    await clickAsync(screen.getByTestId('daily-pdf-export-button'))

    expect(openSpy).not.toHaveBeenCalled()
    expect(screen.getByTestId('daily-pdf-export-error')).toHaveTextContent('瀏覽器儲存寫入失敗')
  })

  it('HPI loading holds the button during the bounded gate window', () => {
    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={buildReport()}
        holdingsPriceIndexState={{ status: 'loading', data: null }}
      />
    )
    const btn = screen.getByTestId('daily-pdf-export-button')
    expect(btn).toBeDisabled()
    expect(btn.getAttribute('data-benchmark-gate')).toBe('loading')
    expect(btn.getAttribute('title')).toContain('正在載入大盤比較資料')
    // Codex §3.6.E1 R1 #1 — visible label + cursor/opacity must reflect
    // the pending state, not just the hover-only `title` tooltip.
    expect(btn.textContent).toContain('大盤比較載入中')
    expect(btn.textContent).not.toContain('輸出今日 PDF →')
    expect(btn.style.cursor).toBe('not-allowed')
    expect(btn.style.opacity).toBe('0.55')
  })

  it('HPI ready clears the gate', () => {
    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={buildReport()}
        holdingsPriceIndexState={{ status: 'ready', data: { status: 'ready' } }}
      />
    )
    const btn = screen.getByTestId('daily-pdf-export-button')
    expect(btn).not.toBeDisabled()
    expect(btn.getAttribute('data-benchmark-gate')).toBe('ready')
  })

  it('§3.6.E1 explicit unavailable / error state lets the click through and tags the gate verdict', async () => {
    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={buildReport()}
        holdingsPriceIndexState={{ status: 'unavailable', data: null }}
      />
    )
    const btn = screen.getByTestId('daily-pdf-export-button')
    expect(btn).not.toBeDisabled()
    expect(btn.getAttribute('data-benchmark-gate')).toBe('unavailable')
    await clickAsync(btn)
    const keys = []
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i)
      if (k && k.startsWith(PRINT_PAYLOAD_KEY_PREFIX)) keys.push(k)
    }
    expect(keys).toHaveLength(1)
    const payload = JSON.parse(localStorage.getItem(keys[0]) || 'null')
    expect(payload.holdingsPriceIndex.status).toBe('unavailable')
  })

  it('§3.6.E1 after the bounded gate window expires (loading → timeout) the button enables and writes status="timeout"', async () => {
    vi.useFakeTimers()
    try {
      render(
        <DailyReportPanel
          {...baseProps}
          dailyReport={buildReport()}
          holdingsPriceIndexState={{ status: 'loading', data: null }}
        />
      )
      const btn = screen.getByTestId('daily-pdf-export-button')
      expect(btn).toBeDisabled()
      // While loading, the label must show pending copy (Codex R1 #1).
      expect(btn.textContent).toContain('大盤比較載入中')
      // Advance just past the 1200ms bounded window. Wrap in act() so
      // React flushes the setBenchmarkGateExpired commit synchronously.
      act(() => {
        vi.advanceTimersByTime(1300)
      })
      const btnAfter = screen.getByTestId('daily-pdf-export-button')
      expect(btnAfter).not.toBeDisabled()
      expect(btnAfter.getAttribute('data-benchmark-gate')).toBe('timeout')
      // Visible label flips back to the canonical "輸出今日 PDF →"
      // and visual disabled styling is gone.
      expect(btnAfter.textContent).toContain('輸出今日 PDF')
      expect(btnAfter.textContent).not.toContain('大盤比較載入中')
      expect(btnAfter.style.cursor).toBe('pointer')
      expect(btnAfter.style.opacity).toBe('1')
      await clickAsync(btnAfter)
      const keys = []
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i)
        if (k && k.startsWith(PRINT_PAYLOAD_KEY_PREFIX)) keys.push(k)
      }
      expect(keys).toHaveLength(1)
      const payload = JSON.parse(localStorage.getItem(keys[0]) || 'null')
      expect(payload.holdingsPriceIndex.status).toBe('timeout')
    } finally {
      vi.useRealTimers()
    }
  })

  it('missing HPI wiring holds print through 1199 ms then prints timeout', async () => {
    vi.useFakeTimers()
    try {
      render(
        <DailyReportPanel
          {...baseProps}
          dailyReport={buildReport()}
          holdingsPriceIndexState={null}
        />
      )
      const btn = screen.getByTestId('daily-pdf-export-button')
      expect(btn).toBeDisabled()
      fireEvent.click(btn)
      expect(fetchSpy.mock.calls.some(([u]) => String(u).includes('/api/daily-report-pdf'))).toBe(
        false
      )
      act(() => {
        vi.advanceTimersByTime(1199)
      })
      expect(btn).toBeDisabled()
      act(() => {
        vi.advanceTimersByTime(1)
      })
      expect(btn).not.toBeDisabled()
      await clickAsync(btn)
      const payload = JSON.parse(localStorage.getItem(getPrintPayloadKeys()[0]))
      expect(payload.holdingsPriceIndex.status).toBe('timeout')
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['me', '9990'])(
    'writes the scoped HPI payload directly to localStorage for %s with zero server fetch',
    async (portfolioId) => {
      render(
        <DailyReportPanel
          {...baseProps}
          operatingContext={{ portfolio: { id: portfolioId } }}
          dailyReport={buildReport()}
          holdingsPriceIndexState={readyHpi(portfolioId)}
        />
      )
      await clickAsync(screen.getByTestId('daily-pdf-export-button'))
      expect(fetchSpy.mock.calls.some(([u]) => String(u).includes('/api/daily-report-pdf'))).toBe(
        false
      )
      const payload = JSON.parse(localStorage.getItem(getPrintPayloadKeys()[0]))
      expect(payload.portfolioId).toBe(portfolioId)
      expect(payload.holdingsPriceIndex).toMatchObject({ status: 'admitted', diffPct: 0.21 })
    }
  )

  it('rejects another portfolio in the exported print payload', async () => {
    render(
      <DailyReportPanel
        {...baseProps}
        operatingContext={{ portfolio: { id: '9990' } }}
        dailyReport={buildReport()}
        holdingsPriceIndexState={readyHpi('me')}
      />
    )
    await clickAsync(screen.getByTestId('daily-pdf-export-button'))
    expect(fetchSpy.mock.calls.some(([u]) => String(u).includes('/api/daily-report-pdf'))).toBe(
      false
    )
    const payload = JSON.parse(localStorage.getItem(getPrintPayloadKeys()[0]))
    expect(payload.portfolioId).toBe('9990')
    expect(payload.holdingsPriceIndex).toMatchObject({
      status: 'unavailable',
      reason: 'portfolio_mismatch',
      diffPct: null,
    })
  })

  // Audit Phase 2B R3 (Codex R2 P2 #1) — when today's head is
  // t0-preliminary but the user selects a t1-confirmed archive, the
  // benchmark gate effect must start its 1200ms timeout based on the
  // visible/exported report's stage. Pre-R3 it keyed off the raw
  // `dailyReport.analysisStage` (t0), early-returned, and never
  // started the timeout, leaving the archive export button stuck
  // disabled.
  // 2026-06-03 W2: cross-date archive PDF stays blocked even after the
  // benchmark gate expires. Pre-W2 the test asserted "benchmark timeout
  // enables export"; under W2 the archive-context-not-synced gate wins
  // regardless of benchmark state because the artifact would still
  // combine an archive report with current-context holdings.
  it('allows cross-date archive PDF export once the benchmark gate clears (2026-06-09 dogfood revert)', async () => {
    // Pre-2026-06-09: the cross-date archive-context block dominated
    // regardless of benchmark state. User flagged this as a real
    // dogfood blocker for any past 收盤分析. With the hard block
    // removed, the benchmark gate is the only remaining transient
    // barrier — once it expires, the button enables and clicking
    // writes the print payload exactly like a same-day export.
    vi.useFakeTimers()
    try {
      const todayPreliminary = buildReport({
        id: 'daily-today-t0-bench',
        date: '2026/05/16',
        analysisStage: 't0-preliminary',
        analysisStageLabel: '收盤快版',
      })
      const confirmedArchive = buildReport({
        id: 'daily-archive-t1-bench',
        date: '2026/05/15',
        time: '18:10',
        analysisStage: 't1-confirmed',
        analysisStageLabel: '資料確認版',
      })

      render(
        <DailyReportPanel
          {...baseProps}
          dailyReport={todayPreliminary}
          analysisHistory={[confirmedArchive]}
          holdingsPriceIndexState={{ status: 'loading', data: null }}
        />
      )

      act(() => {
        fireEvent.change(screen.getByTestId('daily-archive-date-input'), {
          target: { value: '2026-05-15' },
        })
      })

      // Benchmark gate still loading — button still disabled by that
      // transient barrier, not the (now-removed) archive-context block.
      const btn = screen.getByTestId('daily-pdf-export-button')
      expect(btn).toBeDisabled()
      expect(btn.getAttribute('data-export-block-reason')).not.toBe('archive-context-not-synced')

      // Advance past the 1200ms bounded window — benchmark gate clears,
      // archive-context no longer blocks → export enabled.
      act(() => {
        vi.advanceTimersByTime(1300)
      })

      const btnAfter = screen.getByTestId('daily-pdf-export-button')
      expect(btnAfter).not.toBeDisabled()

      await clickAsync(btnAfter)
      const keys = []
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i)
        if (k && k.startsWith(PRINT_PAYLOAD_KEY_PREFIX)) keys.push(k)
      }
      // Payload written — cross-date archive PDF now exports.
      expect(keys.length).toBeGreaterThan(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('surfaces the quota-exceeded PDF export reason in the DOM', async () => {
    globalThis.localStorage.setItem = () => {
      throw { name: 'QuotaExceededError' }
    }
    render(<DailyReportPanel {...baseProps} dailyReport={buildReport()} />)
    await clickAsync(screen.getByTestId('daily-pdf-export-button'))

    expect(openSpy).not.toHaveBeenCalled()
    expect(screen.getByTestId('daily-pdf-export-error')).toHaveTextContent('儲存空間已滿')
  })

  it('surfaces the not-printable PDF export reason in the DOM', () => {
    render(
      <DailyReadyState
        dailyReport={buildReport()}
        pdfExportStatus="error"
        pdfExportReason="not-printable"
      />
    )

    expect(screen.getByTestId('daily-pdf-export-error')).toHaveTextContent('今日報告未滿足列印條件')
  })

  it('surfaces the no-storage PDF export reason in the DOM', async () => {
    render(
      <DailyReportPanel {...baseProps} viewMode="insider-compressed" dailyReport={buildReport()} />
    )
    globalThis.localStorage = /** @type {any} */ (null)
    await clickAsync(screen.getByTestId('daily-pdf-export-button'))

    expect(openSpy).not.toHaveBeenCalled()
    expect(screen.getByTestId('daily-pdf-export-error')).toHaveTextContent('瀏覽器禁用本機儲存')
  })

  // Audit Phase 2A R3 (Codex R2 P2) — the ready-state PDF button must
  // visibly disable when a trust accuracy gate fires. Previously the
  // click handler silently no-op'd (canExportDailyPdf was false) while
  // the button stayed enabled — worst UX: hidden gate after dismiss +
  // enabled-looking action + no feedback on click.
  it('disables PDF export when accuracy-debrief-ignored gate fires (Phase 2A R3)', async () => {
    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={buildReport({
          accuracyDebriefAudit: {
            provided: true,
            complied: false,
            citedDates: [],
            citedTitles: [],
          },
        })}
      />
    )

    expect(screen.getByTestId('accuracy-gate-block')).toHaveAttribute(
      'data-reason',
      'accuracy-debrief-ignored'
    )
    const btn = screen.getByTestId('daily-pdf-export-button')
    expect(btn).toBeDisabled()
    expect(btn.textContent).toContain('準確性閘門未通過')
    expect(btn.title || btn.getAttribute('title')).toContain('準確性閘門未通過')
    await clickAsync(btn)
    expect(openSpy).not.toHaveBeenCalled()
  })

  // Audit Phase 2A R5 (Codex R3 test-gap) — worst UX is: gate visible,
  // user dismisses the banner, button still LOOKS enabled but click
  // silently no-ops. Lock down: after dismiss, the button must stay
  // disabled because `canExportDailyPdf` is keyed off
  // `dailyAccuracyGate` (not `showDailyAccuracyGate`).
  it('keeps PDF export disabled after the gate banner is dismissed (Codex R3 test-gap)', async () => {
    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={buildReport({
          aggregateStats: { confidence: 0.88 },
          accuracyDebriefAudit: {
            provided: true,
            complied: false,
            citedDates: [],
            citedTitles: [],
          },
        })}
      />
    )

    const block = screen.getByTestId('accuracy-gate-block')
    expect(block).toHaveAttribute('data-reason', 'accuracy-debrief-ignored')
    const failedBadge = screen.getByTestId('daily-ready-confidence-chip')
    expect(failedBadge).toHaveTextContent('DD 未通過')
    expect(failedBadge).not.toHaveTextContent('✓')

    // User dismisses the banner — `showDailyAccuracyGate` flips to
    // false and the banner unmounts.
    fireEvent.click(screen.getByTestId('accuracy-gate-dismiss'))
    expect(screen.queryByTestId('accuracy-gate-block')).not.toBeInTheDocument()
    const dismissedBadge = screen.getByTestId('daily-ready-confidence-chip')
    expect(dismissedBadge).toHaveTextContent('DD 未通過')
    expect(dismissedBadge).not.toHaveTextContent('✓')

    // Critical assertion: the PDF button stays disabled even though
    // the visible gate is gone.
    const btn = screen.getByTestId('daily-pdf-export-button')
    expect(btn).toBeDisabled()
    expect(btn.textContent).toContain('準確性閘門未通過')
    await clickAsync(btn)
    expect(openSpy).not.toHaveBeenCalled()
  })

  // Audit Phase 2A R6 (Qwen R3) — `insider-compliance` was added to
  // `trustGateBlocksExport` in R4 but tests didn't lock it down. Even
  // when the panel routes to partial state in some configurations, the
  // structural gate plumbing must still be covered so a refactor that
  // accidentally drops the reason fails CI.
  it('disables PDF export when insider-compliance gate fires (Phase 2A R4)', async () => {
    render(
      <DailyReportPanel
        {...baseProps}
        viewMode="insider-compressed"
        dailyReport={buildReport({
          aiInsight: '今日重點：建議加碼 2330，停損 2454。',
        })}
      />
    )

    // The gate banner must surface insider-compliance.
    const gate = screen.queryByTestId('accuracy-gate-block')
    if (gate) {
      expect(gate).toHaveAttribute('data-reason', 'insider-compliance')
    }

    // Either the export button is rendered but disabled, OR the panel
    // routed away from ready state entirely (also acceptable — no
    // surface, no export). Failing case = button rendered AND enabled.
    const btn = screen.queryByTestId('daily-pdf-export-button')
    if (btn) {
      expect(btn).toBeDisabled()
      await clickAsync(btn)
    }
    expect(openSpy).not.toHaveBeenCalled()
  })

  it('disables PDF export when conviction-gate-failed fires (Phase 2A R3)', async () => {
    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={buildReport({
          stockSignalMeta: {
            contractEnabled: true,
            targetCount: 2,
            validCount: 2,
            source: 'ai-stock-signals',
            convictionGateStatus: 'too-many-high-conviction',
            convictionHighCount: 8,
            convictionGateLimit: 3,
          },
          stockBreakdownRows: [
            { code: '2330', signal: '順風 · 加碼有理' },
            { code: '2454', signal: '逆風 · 留意停損' },
          ],
        })}
      />
    )

    expect(screen.getByTestId('accuracy-gate-block')).toHaveAttribute(
      'data-reason',
      'conviction-gate-failed'
    )
    const btn = screen.getByTestId('daily-pdf-export-button')
    expect(btn).toBeDisabled()
    await clickAsync(btn)
    expect(openSpy).not.toHaveBeenCalled()
  })
})

describe('PD-80 TDD · P-T1, P-T2, P-T5, P-T6, sync open & preview parity', () => {
  let openSpy
  let originalLocalStorage
  let fetchSpy

  function buildFixedClosingFixture(overrides = {}) {
    return {
      id: 1734791700000,
      date: '2026/12/21',
      marketDate: '2026-12-21',
      displayDate: '2026/12/21',
      time: '22:35',
      reportFormat: 'fixed',
      analysisStage: 't1-confirmed',
      analysisStageLabel: '固定格式確認版',
      analysisStatus: 'succeeded',
      summary: '3/3 檔有報價，2 檔漲、1 檔跌。沒有用 AI。',
      plainText: '收盤分析 — 截至 12/21\n沒有用 AI。',
      totalTodayPnl: 5000,
      pricedTodayPnlCount: 3,
      missingTodayPnlCount: 0,
      changes: [
        { code: '9901', name: '測試甲', qty: 1000, price: 102, changePct: 2.0, todayPnl: 2000 },
        { code: '9902', name: '測試乙', qty: 1000, price: 105, changePct: 5.0, todayPnl: 5000 },
        { code: '9903', name: '測試丙', qty: 1000, price: 98, changePct: -2.0, todayPnl: -2000 },
      ],
      fixedMarketNote: {
        schemaVersion: 1,
        kind: 'closing',
        dataDate: '2026-12-21',
        complianceMode: 'retail',
        blocks: [
          { id: 'summary', type: 'summary', text: '3/3 檔有報價，2 檔漲、1 檔跌。沒有用 AI。' },
          {
            id: 'stats',
            type: 'stats',
            coverage: '3/3 檔有報價',
            items: [
              {
                key: 'dayPnl',
                label: '當日損益',
                value: '+5,000',
                rawValue: 5000,
                note: '+1.69%',
                rawPct: 1.69,
                tone: 'positive',
              },
              {
                key: 'unrealizedPnl',
                label: '未實現損益',
                value: '+10,000',
                rawValue: 10000,
                note: '+3.4%',
                rawPct: 3.4,
                tone: 'positive',
              },
              {
                key: 'marketValue',
                label: '市值',
                value: '300,000',
                rawValue: 300000,
                note: '3/3 檔有報價',
                rawPct: null,
                tone: 'neutral',
              },
            ],
          },
          {
            id: 'top-movers',
            type: 'table',
            title: '影響最大的六檔',
            columns: ['股票', '收盤', '漲跌', '當日損益', '籌碼'],
            rows: [['測試乙', '105', '+5.0%', '+5,000', '偏多']],
            emptyText: '沒有可用報價。',
          },
        ],
      },
      ...overrides,
    }
  }

  beforeEach(() => {
    window.history.replaceState(null, '', '/')
    originalLocalStorage = globalThis.localStorage
    globalThis.localStorage = makeMemoryStorage()
    openSpy = vi
      .spyOn(window, 'open')
      .mockImplementation(() => /** @type {any} */ ({ closed: false }))
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}))
  })

  afterEach(() => {
    cleanup()
    openSpy?.mockRestore()
    fetchSpy?.mockRestore()
    vi.restoreAllMocks()
    globalThis.localStorage = originalLocalStorage
  })

  it('P-T1: exporting a 12/21 fixed report after selling 9901 and buying 9904 keeps all 3 report stocks and excludes 9904', () => {
    const fixed1221 = buildFixedClosingFixture()
    const currentHoldingsAfterTrades = [
      { code: '9902', name: '測試乙', qty: 1000, price: 105, industry: '金融' },
      { code: '9903', name: '測試丙', qty: 1000, price: 98, industry: '電子' },
      { code: '9904', name: '測試丁', qty: 1000, price: 228, industry: '半導體' },
    ]
    render(
      <DailyReportPanel
        {...baseProps}
        holdings={currentHoldingsAfterTrades}
        totalVal={431000}
        dailyReport={fixed1221}
        analysisHistory={[fixed1221]}
        holdingsPriceIndexState={{ status: 'unavailable', data: null }}
      />
    )
    fireEvent.click(screen.getByTestId('daily-pdf-export-button'))

    const keys = getPrintPayloadKeys()
    expect(keys).toHaveLength(1)
    const payload = JSON.parse(localStorage.getItem(keys[0]) || 'null')
    expect(payload.totalVal).toBe(300000)
    expect(payload.portfolioReturnPct).toBe(1.69)
    expect(payload.holdingsCount).toBe(3)
    expect(payload.rollCallRows.map((row) => row.code)).toEqual(['9901', '9902', '9903'])
    expect(payload.rollCallRows.map((row) => row.code)).not.toContain('9904')
    const sumTodayPnl = payload.rollCallRows.reduce((sum, row) => sum + (row.todayPnl || 0), 0)
    expect(sumTodayPnl).toBe(5000)
  })

  it('P-T2: exporting the same fixed report under two different live holdings sets produces identical payloads (except timestamps)', () => {
    const fixed1221 = buildFixedClosingFixture()
    const first = render(
      <DailyReportPanel
        {...baseProps}
        holdings={[
          { code: '9901', name: '測試甲', qty: 1000, price: 102, industry: '半導體' },
          { code: '9902', name: '測試乙', qty: 1000, price: 105, industry: '金融' },
          { code: '9903', name: '測試丙', qty: 1000, price: 98, industry: '航運' },
        ]}
        totalVal={300000}
        dailyReport={fixed1221}
        analysisHistory={[fixed1221]}
        holdingsPriceIndexState={{ status: 'unavailable', data: null }}
      />
    )
    fireEvent.click(screen.getByTestId('daily-pdf-export-button'))
    const keysA = getPrintPayloadKeys()
    expect(keysA).toHaveLength(1)
    const payloadA = JSON.parse(localStorage.getItem(keysA[0]) || 'null')
    expect(payloadA).not.toBeNull()
    expect(payloadA.holdingsCount).toBe(3)
    first.unmount()

    globalThis.localStorage = makeMemoryStorage()
    render(
      <DailyReportPanel
        {...baseProps}
        holdings={[{ code: '9904', name: '測試丁', qty: 9999, price: 500, industry: '重電' }]}
        totalVal={4999500}
        dailyReport={fixed1221}
        analysisHistory={[fixed1221]}
        holdingsPriceIndexState={{ status: 'unavailable', data: null }}
      />
    )
    fireEvent.click(screen.getByTestId('daily-pdf-export-button'))
    const keysB = getPrintPayloadKeys()
    expect(keysB).toHaveLength(1)
    const payloadB = JSON.parse(localStorage.getItem(keysB[0]) || 'null')
    expect(payloadB).not.toBeNull()
    expect({ ...payloadB, createdAtMs: 0, expiresAtMs: 0 }).toEqual({
      ...payloadA,
      createdAtMs: 0,
      expiresAtMs: 0,
    })
  })

  it('P-T5: fixed report button stays disabled during 1200ms HPI loading window for both today and past preliminary archive', () => {
    vi.useFakeTimers()
    try {
      const todayFixed = buildFixedClosingFixture()
      const { unmount } = render(
        <DailyReportPanel
          {...baseProps}
          dailyReport={todayFixed}
          analysisHistory={[todayFixed]}
          holdingsPriceIndexState={{ status: 'loading', data: null }}
        />
      )
      const btn = screen.getByTestId('daily-pdf-export-button')
      expect(btn).toBeDisabled()
      expect(btn.textContent).toContain('大盤比較載入中')
      fireEvent.click(btn)
      expect(openSpy).not.toHaveBeenCalled()
      act(() => {
        vi.advanceTimersByTime(1199)
      })
      expect(btn).toBeDisabled()
      act(() => {
        vi.advanceTimersByTime(1)
      })
      expect(btn).not.toBeDisabled()
      fireEvent.click(btn)
      expect(openSpy).toHaveBeenCalledTimes(1)
      unmount()

      openSpy.mockClear()
      globalThis.localStorage = makeMemoryStorage()
      const pastPrelim = buildFixedClosingFixture({
        id: 1734618900000,
        date: '2026/12/19',
        marketDate: '2026-12-19',
        displayDate: '2026/12/19',
        analysisStage: 't0-preliminary',
        analysisStageLabel: '固定格式收盤版',
      })
      render(
        <DailyReportPanel
          {...baseProps}
          dailyReport={todayFixed}
          analysisHistory={[pastPrelim, todayFixed]}
          holdingsPriceIndexState={{ status: 'loading', data: null }}
        />
      )
      fireEvent.click(screen.getByRole('button', { name: '12/19' }))
      const pastBtn = screen.getByTestId('daily-pdf-export-button')
      expect(pastBtn).toBeDisabled()
      act(() => {
        vi.advanceTimersByTime(1200)
      })
      expect(pastBtn).not.toBeDisabled()
      fireEvent.click(pastBtn)
      expect(openSpy).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('zero-wait sync open: opens print page synchronously without awaiting fetch or noopener', () => {
    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={buildReport()}
        holdingsPriceIndexState={{ status: 'unavailable', data: null }}
      />
    )
    fireEvent.click(screen.getByTestId('daily-pdf-export-button'))

    expect(fetchSpy.mock.calls.some(([u]) => String(u).includes('/api/daily-report-pdf'))).toBe(
      false
    )
    expect(openSpy).toHaveBeenCalledTimes(1)
    const [url, target, features] = openSpy.mock.calls[0]
    expect(url).toMatch(/^\/daily-report-print\.html\?payloadKey=.+&cover=c$/)
    expect(target).toBe('_blank')
    expect(features).toBeUndefined()
  })

  it('preview button runs the same payload-writing export action instead of opening a blank page', () => {
    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={buildReport()}
        holdingsPriceIndexState={{ status: 'unavailable', data: null }}
      />
    )
    fireEvent.click(screen.getByTestId('daily-preview-report-button'))

    const keys = getPrintPayloadKeys()
    expect(keys).toHaveLength(1)
    expect(openSpy).toHaveBeenCalledTimes(1)
    const [url] = openSpy.mock.calls[0]
    const id = keys[0].slice(PRINT_PAYLOAD_KEY_PREFIX.length)
    expect(url).toBe(`/daily-report-print.html?payloadKey=${id}&cover=c`)
  })

  it('P-T6: when window.open returns null, all three views show blocked message and same-tab link', () => {
    openSpy.mockImplementation(() => null)
    const fixed1221 = buildFixedClosingFixture()
    const blockedUrl = '/daily-report-print.html?payloadKey=abc-123&cover=c'

    const p1 = render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={fixed1221}
        analysisHistory={[fixed1221]}
        holdingsPriceIndexState={{ status: 'unavailable', data: null }}
      />
    )
    fireEvent.click(screen.getByTestId('daily-pdf-export-button'))
    const err1 = screen.getByTestId('daily-pdf-export-error')
    expect(err1).toHaveTextContent('瀏覽器擋住了新分頁')
    const link1 = screen.getByTestId('daily-pdf-blocked-link')
    expect(link1.getAttribute('href')).toMatch(
      /^\/daily-report-print\.html\?payloadKey=.+&cover=c$/
    )
    expect(link1.getAttribute('target')).toBeNull()
    p1.unmount()

    const p2 = render(
      <DailyReadyState
        dailyReport={buildReport()}
        canExportPdf={true}
        pdfExportStatus="error"
        pdfExportReason="popup-blocked"
        pdfBlockedUrl={blockedUrl}
      />
    )
    expect(screen.getByTestId('daily-pdf-export-error')).toHaveTextContent('瀏覽器擋住了新分頁')
    const link2 = screen.getByTestId('daily-pdf-blocked-link')
    expect(link2.getAttribute('href')).toBe(blockedUrl)
    expect(link2.getAttribute('target')).toBeNull()
    p2.unmount()

    const p3 = render(
      <DailyReportEvidenceSections
        variant="partial"
        report={buildReport()}
        acceptedRowKinds={['ai']}
        canShowDataSections={true}
        showPdfExport={true}
        pdfExportStatus="error"
        pdfExportReason="popup-blocked"
        pdfBlockedUrl={blockedUrl}
      />
    )
    expect(screen.getByTestId('daily-pdf-export-error')).toHaveTextContent('瀏覽器擋住了新分頁')
    const link3 = screen.getByTestId('daily-pdf-blocked-link')
    expect(link3.getAttribute('href')).toBe(blockedUrl)
    expect(link3.getAttribute('target')).toBeNull()
    p3.unmount()

    const p4 = render(
      <FixedClosingReportView
        report={fixed1221}
        canExportPdf={true}
        pdfExportStatus="error"
        pdfExportReason="popup-blocked"
        pdfBlockedUrl={blockedUrl}
      />
    )
    expect(screen.getByTestId('daily-pdf-export-error')).toHaveTextContent('瀏覽器擋住了新分頁')
    const link4 = screen.getByTestId('daily-pdf-blocked-link')
    expect(link4.getAttribute('href')).toBe(blockedUrl)
    expect(link4.getAttribute('target')).toBeNull()
    p4.unmount()
  })

  it('M1/O5: exports the exact raw source behind the displayed report even when metadata matches (both orders, with/without id, today/archive, normal/compressed, sold holdings, version 0)', () => {
    const makeAiReport = (overrides = {}) =>
      buildReport({
        id: 'shared-m1-id',
        date: '2026/12/21',
        marketDate: '2026-12-21',
        displayDate: '2026/12/21',
        time: '22:55',
        analysisStage: 't1-confirmed',
        analysisStageLabel: '資料確認版',
        analysisVersion: 1,
        generatedAt: '2026-12-21T22:55:00+08:00',
        summary: '相同摘要',
        plainText: '相同純文字',
        aiInsight: 'FIRST AI INSIGHT',
        stockBreakdownRows: [
          { code: '9901', name: '甲股', signal: '順風 · 加碼有理', rowKind: 'ai', aiStatus: 'ok' },
          { code: '9902', name: '乙股', signal: '逆風 · 留意停損', rowKind: 'ai', aiStatus: 'ok' },
        ],
        changes: [
          {
            code: '9901',
            name: '甲股',
            qty: 1000,
            price: 100,
            close: 100,
            changePct: 2,
            todayPnl: 2000,
            type: '股票',
          },
          {
            code: '9902',
            name: '乙股',
            qty: 1000,
            price: 100,
            close: 100,
            changePct: 1,
            todayPnl: 1000,
            type: '股票',
          },
        ],
        ...overrides,
      })

    // (a) Same metadata (date, id, stage, version, generatedAt, summary, plainText),
    // differing ONLY in aiInsight: exports the exact raw source behind the displayed report
    // in both candidate orders, with or without id, while keeping sold holding 9901 (P1).
    for (const id of ['shared-m1-id', '']) {
      for (const order of ['ab', 'ba']) {
        openSpy.mockClear()
        globalThis.localStorage = makeMemoryStorage()
        const first = makeAiReport({ id, aiInsight: 'FIRST_BODY_ONLY' })
        const second = makeAiReport({ id, aiInsight: 'SECOND_BODY_ONLY' })
        const history = order === 'ab' ? [first, second] : [second, first]
        const { unmount } = render(
          <DailyReportPanel
            {...baseProps}
            holdings={[{ code: '9902', name: '乙股', qty: 1000, price: 100 }]}
            dailyReport={second}
            analysisHistory={history}
            holdingsPriceIndexState={{ status: 'unavailable', data: null }}
          />
        )
        fireEvent.click(screen.getByTestId('daily-pdf-export-button'))
        const keys = getPrintPayloadKeys()
        expect(keys, `id=${id} order=${order}`).toHaveLength(1)
        const payload = JSON.parse(localStorage.getItem(keys[0]) || 'null')
        expect(payload.aiInsight, `id=${id} order=${order}`).toBe('SECOND_BODY_ONLY')
        expect(payload.changes.map((c) => c.code)).toContain('9901')
        unmount()
      }
    }

    // (b) Same metadata, differing ONLY in changes content (fixed/AI)
    openSpy.mockClear()
    globalThis.localStorage = makeMemoryStorage()
    const chFirst = makeAiReport({
      id: 'shared-changes-id',
      aiInsight: 'SAME_INSIGHT',
      changes: [
        {
          code: '2330',
          name: '台積電',
          qty: 1000,
          price: 1000,
          close: 1000,
          changePct: 1,
          todayPnl: 10000,
          type: '股票',
        },
      ],
    })
    const chSecond = makeAiReport({
      id: 'shared-changes-id',
      aiInsight: 'SAME_INSIGHT',
      changes: [
        {
          code: '2454',
          name: '聯發科',
          qty: 1000,
          price: 1200,
          close: 1200,
          changePct: 2,
          todayPnl: 24000,
          type: '股票',
        },
      ],
    })
    const pChanges = render(
      <DailyReportPanel
        {...baseProps}
        holdings={[]}
        dailyReport={chSecond}
        analysisHistory={[chFirst, chSecond]}
        holdingsPriceIndexState={{ status: 'unavailable', data: null }}
      />
    )
    fireEvent.click(screen.getByTestId('daily-pdf-export-button'))
    const chKeys = getPrintPayloadKeys()
    expect(chKeys).toHaveLength(1)
    const chPayload = JSON.parse(localStorage.getItem(chKeys[0]) || 'null')
    expect(chPayload.changes.map((c) => c.code)).toEqual(['2454'])
    pChanges.unmount()

    // (c) Archive selection (past report) + insider-compressed mode + missing analysisVersion stays 0 (not 1)
    openSpy.mockClear()
    globalThis.localStorage = makeMemoryStorage()
    const todayFixed = buildFixedClosingFixture({
      id: 'today-fixed-id',
      date: '2026/12/23',
      marketDate: '2026-12-23',
      displayDate: '2026/12/23',
    })
    const archiveNoVersion = makeAiReport({
      id: 'archive-no-ver-id',
      date: '2026/12/19',
      marketDate: '2026-12-19',
      displayDate: '2026/12/19',
      aiInsight: 'ARCHIVE_NO_VER_BODY',
      analysisVersion: undefined,
    })
    const pArchive = render(
      <DailyReportPanel
        {...baseProps}
        holdings={[{ code: '9902', name: '乙股', qty: 1000, price: 100 }]}
        dailyReport={todayFixed}
        analysisHistory={[archiveNoVersion, todayFixed]}
        holdingsPriceIndexState={{ status: 'unavailable', data: null }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: '12/19' }))
    fireEvent.click(screen.getByTestId('daily-pdf-export-button'))
    const archKeys = getPrintPayloadKeys()
    expect(archKeys).toHaveLength(1)
    const archPayload = JSON.parse(localStorage.getItem(archKeys[0]) || 'null')
    expect(archPayload.aiInsight).toBe('ARCHIVE_NO_VER_BODY')
    expect(archPayload.analysisVersion).toBe(0)
    expect(archPayload.changes.map((c) => c.code)).toContain('9901')
    pArchive.unmount()

    openSpy.mockClear()
    globalThis.localStorage = makeMemoryStorage()
    const pComp = render(
      <DailyReportPanel
        {...baseProps}
        viewMode="insider-compressed"
        holdings={[{ code: '9902', name: '乙股', qty: 1000, price: 100 }]}
        dailyReport={archiveNoVersion}
        analysisHistory={[archiveNoVersion]}
        holdingsPriceIndexState={{ status: 'unavailable', data: null }}
      />
    )
    fireEvent.click(screen.getByTestId('daily-pdf-export-button'))
    const compKeys = getPrintPayloadKeys()
    expect(compKeys).toHaveLength(1)
    const compPayload = JSON.parse(localStorage.getItem(compKeys[0]) || 'null')
    expect(compPayload.viewMode).toBe('insider-compressed')
    expect(compPayload.aiInsight).toBe('')
    expect(compPayload.changes).toEqual([])
    expect(compPayload.analysisVersion).toBe(0)
    pComp.unmount()
  })

  it('M1: same id on different dates exports the displayed date only and never substitutes another date', () => {
    const older1219 = buildFixedClosingFixture({
      id: 'shared-date-id',
      date: '2026/12/19',
      marketDate: '2026-12-19',
      displayDate: '2026/12/19',
      analysisStage: 't1-confirmed',
      summary: '12/19 報告',
    })
    const newer1221 = buildFixedClosingFixture({
      id: 'shared-date-id',
      date: '2026/12/21',
      marketDate: '2026-12-21',
      displayDate: '2026/12/21',
      analysisStage: 't1-confirmed',
      summary: '12/21 報告',
    })
    render(
      <DailyReportPanel
        {...baseProps}
        todayTradingDay="2027-01-04"
        dailyReport={newer1221}
        analysisHistory={[older1219, newer1221]}
        holdingsPriceIndexState={{ status: 'unavailable', data: null }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: '12/19' }))
    fireEvent.click(screen.getByTestId('daily-pdf-export-button'))
    const keys = getPrintPayloadKeys()
    expect(keys).toHaveLength(1)
    const payload = JSON.parse(localStorage.getItem(keys[0]) || 'null')
    expect(payload.reportDate).toBe('2026/12/19')
    expect(payload.fixedSummary).toBe('12/19 報告')
  })

  it('M1: refuses export with explicit message when displayed report has no valid date', () => {
    const noDateReport = buildFixedClosingFixture({
      id: 'no-date-id',
      date: '',
      marketDate: '',
      displayDate: '',
      analysisStage: 't1-confirmed',
    })
    render(
      <DailyReportPanel
        {...baseProps}
        dailyReport={noDateReport}
        analysisHistory={[]}
        holdingsPriceIndexState={{ status: 'unavailable', data: null }}
      />
    )
    fireEvent.click(screen.getByTestId('daily-pdf-export-button'))
    expect(openSpy).not.toHaveBeenCalled()
    expect(getPrintPayloadKeys()).toHaveLength(0)
    expect(screen.getByTestId('daily-pdf-export-error')).toHaveTextContent(
      '找不到這一天的原始報告，沒辦法輸出'
    )
  })

  it('m2: keeps single 1200ms deadline across idle->loading, resets on A->B->A switch, and resets on ready->loading refetch', () => {
    vi.useFakeTimers()
    try {
      const reportA = buildFixedClosingFixture({
        id: 'm2-a',
        date: '2026/12/21',
        marketDate: '2026-12-21',
        displayDate: '2026/12/21',
      })
      const reportB = buildFixedClosingFixture({
        id: 'm2-b',
        date: '2026/12/19',
        marketDate: '2026-12-19',
        displayDate: '2026/12/19',
      })

      // (a) idle 1000ms -> loading 200ms => unlocks at 1200ms total (NOT 2200ms)
      const { rerender, unmount } = render(
        <DailyReportPanel
          {...baseProps}
          dailyReport={reportA}
          analysisHistory={[reportB, reportA]}
          holdingsPriceIndexState={{ status: 'idle', data: null }}
        />
      )
      expect(screen.getByTestId('daily-pdf-export-button')).toBeDisabled()
      act(() => {
        vi.advanceTimersByTime(1000)
      })
      expect(screen.getByTestId('daily-pdf-export-button')).toBeDisabled()
      rerender(
        <DailyReportPanel
          {...baseProps}
          dailyReport={reportA}
          analysisHistory={[reportB, reportA]}
          holdingsPriceIndexState={{ status: 'loading', data: null }}
        />
      )
      act(() => {
        vi.advanceTimersByTime(200)
      })
      expect(screen.getByTestId('daily-pdf-export-button')).not.toBeDisabled()

      // (b) A expires -> switch B -> immediately switch back to A => A starts fresh 1200ms wait
      fireEvent.click(screen.getByRole('button', { name: '12/19' }))
      expect(screen.getByTestId('daily-pdf-export-button')).toBeDisabled()
      fireEvent.click(screen.getByRole('button', { name: '12/21' }))
      expect(screen.getByTestId('daily-pdf-export-button')).toBeDisabled()
      act(() => {
        vi.advanceTimersByTime(1199)
      })
      expect(screen.getByTestId('daily-pdf-export-button')).toBeDisabled()
      act(() => {
        vi.advanceTimersByTime(1)
      })
      expect(screen.getByTestId('daily-pdf-export-button')).not.toBeDisabled()

      // (c) ready -> loading refetch starts a fresh 1200ms wait
      rerender(
        <DailyReportPanel
          {...baseProps}
          dailyReport={reportA}
          analysisHistory={[reportB, reportA]}
          holdingsPriceIndexState={{ status: 'ready', data: null }}
        />
      )
      expect(screen.getByTestId('daily-pdf-export-button')).not.toBeDisabled()
      rerender(
        <DailyReportPanel
          {...baseProps}
          dailyReport={reportA}
          analysisHistory={[reportB, reportA]}
          holdingsPriceIndexState={{ status: 'loading', data: null }}
        />
      )
      expect(screen.getByTestId('daily-pdf-export-button')).toBeDisabled()
      act(() => {
        vi.advanceTimersByTime(1200)
      })
      expect(screen.getByTestId('daily-pdf-export-button')).not.toBeDisabled()
      unmount()

      // (d) R3 m2: two historical reports sharing the SAME id and stage on different dates
      // (todayTradingDay is later than both) must still unlock B after 1200ms.
      window.history.replaceState(null, '', '/')
      const sharedA = buildFixedClosingFixture({
        id: 'shared-m2',
        date: '2026/12/21',
        marketDate: '2026-12-21',
        displayDate: '2026/12/21',
        analysisStage: 't1-confirmed',
      })
      const sharedB = buildFixedClosingFixture({
        id: 'shared-m2',
        date: '2026/12/19',
        marketDate: '2026-12-19',
        displayDate: '2026/12/19',
        analysisStage: 't1-confirmed',
      })
      render(
        <DailyReportPanel
          {...baseProps}
          todayTradingDay="2027-01-04"
          dailyReport={sharedA}
          analysisHistory={[sharedB, sharedA]}
          holdingsPriceIndexState={{ status: 'loading', data: null }}
        />
      )
      expect(screen.getByTestId('daily-pdf-export-button')).toBeDisabled()
      act(() => {
        vi.advanceTimersByTime(1200)
      })
      expect(screen.getByTestId('daily-pdf-export-button')).not.toBeDisabled()
      fireEvent.click(screen.getByRole('button', { name: '12/19' }))
      expect(screen.getByTestId('daily-pdf-export-button')).toBeDisabled()
      act(() => {
        vi.advanceTimersByTime(1199)
      })
      expect(screen.getByTestId('daily-pdf-export-button')).toBeDisabled()
      act(() => {
        vi.advanceTimersByTime(1)
      })
      expect(screen.getByTestId('daily-pdf-export-button')).not.toBeDisabled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('fix-5: clears popup-blocked link and error immediately on rerender across portfolio, viewMode, report, and date switches (FixedClosingReportView)', () => {
    openSpy.mockImplementation(() => null)
    const reportA = buildFixedClosingFixture({
      id: 'fixed-a',
      date: '2026/12/21',
      marketDate: '2026-12-21',
      displayDate: '2026/12/21',
    })
    const reportB = buildFixedClosingFixture({
      id: 'fixed-b',
      date: '2026/12/21',
      marketDate: '2026-12-21',
      displayDate: '2026/12/21',
    })
    const reportDateB = buildFixedClosingFixture({
      id: 'fixed-a',
      date: '2026/12/19',
      marketDate: '2026-12-19',
      displayDate: '2026/12/19',
    })
    const propsFor = (overrides = {}) => ({
      ...baseProps,
      operatingContext: { portfolio: { id: 'me' }, portfolioLabel: '小奎主要投資' },
      viewMode: 'retail',
      dailyReport: reportA,
      analysisHistory: [reportA],
      holdingsPriceIndexState: { status: 'unavailable', data: null },
      ...overrides,
    })

    // (a) switch portfolio
    const v1 = render(<DailyReportPanel {...propsFor()} />)
    fireEvent.click(screen.getByTestId('daily-pdf-export-button'))
    expect(screen.getByTestId('daily-pdf-blocked-link')).toBeTruthy()
    expect(screen.getByTestId('daily-pdf-export-error')).toHaveTextContent('瀏覽器擋住了新分頁')
    // unchanged rerender keeps both
    v1.rerender(<DailyReportPanel {...propsFor()} />)
    expect(screen.getByTestId('daily-pdf-blocked-link')).toBeTruthy()
    expect(screen.getByTestId('daily-pdf-export-error')).toHaveTextContent('瀏覽器擋住了新分頁')
    // portfolio switch clears both immediately
    v1.rerender(
      <DailyReportPanel
        {...propsFor({
          operatingContext: { portfolio: { id: '9990' }, portfolioLabel: '第二投組' },
        })}
      />
    )
    expect(screen.queryByTestId('daily-pdf-blocked-link')).toBeNull()
    expect(screen.queryByTestId('daily-pdf-export-error')).toBeNull()
    v1.unmount()

    // (b) switch viewMode to insider-compressed
    const v2 = render(<DailyReportPanel {...propsFor()} />)
    fireEvent.click(screen.getByTestId('daily-pdf-export-button'))
    expect(screen.getByTestId('daily-pdf-blocked-link')).toBeTruthy()
    v2.rerender(<DailyReportPanel {...propsFor({ viewMode: 'insider-compressed' })} />)
    expect(screen.queryByTestId('daily-pdf-blocked-link')).toBeNull()
    expect(screen.queryByTestId('daily-pdf-export-error')).toBeNull()
    v2.unmount()

    // (c) switch report (same date, portfolio, viewMode)
    const v3 = render(<DailyReportPanel {...propsFor()} />)
    fireEvent.click(screen.getByTestId('daily-pdf-export-button'))
    expect(screen.getByTestId('daily-pdf-blocked-link')).toBeTruthy()
    v3.rerender(
      <DailyReportPanel {...propsFor({ dailyReport: reportB, analysisHistory: [reportB] })} />
    )
    expect(screen.queryByTestId('daily-pdf-blocked-link')).toBeNull()
    expect(screen.queryByTestId('daily-pdf-export-error')).toBeNull()
    v3.unmount()

    // (d) switch date (same id, portfolio, viewMode)
    const v4 = render(<DailyReportPanel {...propsFor()} />)
    fireEvent.click(screen.getByTestId('daily-pdf-export-button'))
    expect(screen.getByTestId('daily-pdf-blocked-link')).toBeTruthy()
    v4.rerender(
      <DailyReportPanel
        {...propsFor({ dailyReport: reportDateB, analysisHistory: [reportDateB] })}
      />
    )
    expect(screen.queryByTestId('daily-pdf-blocked-link')).toBeNull()
    expect(screen.queryByTestId('daily-pdf-export-error')).toBeNull()
    v4.unmount()
  })

  it('fix-5: clears popup-blocked link and error immediately on rerender (DailyReadyState)', () => {
    openSpy.mockImplementation(() => null)
    const aiReport = buildReport({ id: 'ready-a' })
    const propsFor = (overrides = {}) => ({
      ...baseProps,
      operatingContext: { portfolio: { id: 'me' }, portfolioLabel: '小奎主要投資' },
      viewMode: 'retail',
      dailyReport: aiReport,
      analysisHistory: [aiReport],
      holdingsPriceIndexState: { status: 'unavailable', data: null },
      ...overrides,
    })

    const v1 = render(<DailyReportPanel {...propsFor()} />)
    fireEvent.click(screen.getByTestId('daily-pdf-export-button'))
    expect(screen.getByTestId('daily-pdf-blocked-link')).toBeTruthy()
    // unchanged rerender keeps both
    v1.rerender(<DailyReportPanel {...propsFor()} />)
    expect(screen.getByTestId('daily-pdf-blocked-link')).toBeTruthy()
    // portfolio switch clears both
    v1.rerender(
      <DailyReportPanel
        {...propsFor({
          operatingContext: { portfolio: { id: '9990' }, portfolioLabel: '第二投組' },
        })}
      />
    )
    expect(screen.queryByTestId('daily-pdf-blocked-link')).toBeNull()
    expect(screen.queryByTestId('daily-pdf-export-error')).toBeNull()
    v1.unmount()

    const v2 = render(<DailyReportPanel {...propsFor()} />)
    fireEvent.click(screen.getByTestId('daily-pdf-export-button'))
    expect(screen.getByTestId('daily-pdf-blocked-link')).toBeTruthy()
    v2.rerender(<DailyReportPanel {...propsFor({ viewMode: 'insider-compressed' })} />)
    expect(screen.queryByTestId('daily-pdf-blocked-link')).toBeNull()
    expect(screen.queryByTestId('daily-pdf-export-error')).toBeNull()
    v2.unmount()
  })

  it('fix-5: clears popup-blocked link and error immediately on rerender (DailyReportEvidenceSections)', () => {
    openSpy.mockImplementation(() => null)
    const evA = buildReport({ id: 'ev-a' })
    const evB = buildReport({ id: 'ev-b' })
    const propsFor = (overrides = {}) => ({
      ...baseProps,
      operatingContext: { portfolio: { id: '9990' }, portfolioLabel: '第二投組' },
      viewMode: 'insider-compressed',
      dailyReport: evA,
      analysisHistory: [evA],
      holdingsPriceIndexState: { status: 'unavailable', data: null },
      ...overrides,
    })

    const v1 = render(<DailyReportPanel {...propsFor()} />)
    fireEvent.click(screen.getByTestId('daily-pdf-export-button'))
    expect(screen.getByTestId('daily-pdf-blocked-link')).toBeTruthy()
    // unchanged rerender keeps both
    v1.rerender(<DailyReportPanel {...propsFor()} />)
    expect(screen.getByTestId('daily-pdf-blocked-link')).toBeTruthy()
    // portfolio switch clears both
    v1.rerender(
      <DailyReportPanel
        {...propsFor({
          operatingContext: { portfolio: { id: '9991' }, portfolioLabel: '第三投組' },
        })}
      />
    )
    expect(screen.queryByTestId('daily-pdf-blocked-link')).toBeNull()
    expect(screen.queryByTestId('daily-pdf-export-error')).toBeNull()
    v1.unmount()

    const v2 = render(<DailyReportPanel {...propsFor()} />)
    fireEvent.click(screen.getByTestId('daily-pdf-export-button'))
    expect(screen.getByTestId('daily-pdf-blocked-link')).toBeTruthy()
    v2.rerender(<DailyReportPanel {...propsFor({ dailyReport: evB, analysisHistory: [evB] })} />)
    expect(screen.queryByTestId('daily-pdf-blocked-link')).toBeNull()
    expect(screen.queryByTestId('daily-pdf-export-error')).toBeNull()
    v2.unmount()
  })
})
