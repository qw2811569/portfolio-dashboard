// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DailyReportPanel } from '../../src/components/reports/DailyReportPanel.jsx'
import { DailyReadyState } from '../../src/components/reports/DailyReadyState.jsx'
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
    originalLocalStorage = globalThis.localStorage
    globalThis.localStorage = makeMemoryStorage()
    openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    // 2026-06-10 — handleExportPdf is now async (tries VM render at
    // /api/daily-report-pdf first, falls back to localStorage). For tests
    // we deterministically force the VM path to fail so every test
    // exercises the (still-locked) localStorage contract. Reject sync so
    // the await falls through on the next microtask and the awaiting
    // `act()` flushes cleanly.
    fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.reject(new Error('test: VM PDF render disabled')))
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

    // window.open called with the namespaced payloadKey URL +
    // noopener,noreferrer
    expect(openSpy).toHaveBeenCalledTimes(1)
    const [url, target, features] = openSpy.mock.calls[0]
    const id = keys[0].slice(PRINT_PAYLOAD_KEY_PREFIX.length)
    expect(url).toBe(`/daily-report-print.html?payloadKey=${id}&cover=c`)
    expect(target).toBe('_blank')
    expect(features).toBe('noopener,noreferrer')
  })

  it('posts the selected D cover variant to the VM PDF renderer', async () => {
    const originalCreateObjectURL = URL.createObjectURL
    const originalRevokeObjectURL = URL.revokeObjectURL
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:daily-report-pdf'),
    })
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: vi.fn(),
    })
    fetchSpy.mockImplementation((url) => {
      if (String(url).includes('/api/daily-report-pdf')) {
        return Promise.resolve({
          ok: true,
          blob: async () => new Blob(['%PDF']),
        })
      }
      return Promise.reject(new Error('test: unrelated fetch disabled'))
    })

    try {
      render(<DailyReportPanel {...baseProps} dailyReport={buildReport()} />)
      expect(screen.getByTestId('daily-pdf-cover-c')).toHaveAttribute('aria-checked', 'true')
      fireEvent.click(screen.getByTestId('daily-pdf-cover-d'))
      expect(screen.getByTestId('daily-pdf-cover-d')).toHaveAttribute('aria-checked', 'true')

      await clickAsync(screen.getByTestId('daily-pdf-export-button'))

      const pdfFetchCall = fetchSpy.mock.calls.find(([url]) =>
        String(url).includes('/api/daily-report-pdf')
      )
      expect(pdfFetchCall).toBeTruthy()
      const [, init] = pdfFetchCall
      const body = JSON.parse(init.body)
      expect(body.coverVariant).toBe('D')
      expect(body.payload.sourceReportId).toBe('daily-2026-05-07')
      expect(openSpy).toHaveBeenCalledWith('blob:daily-report-pdf', '_blank', 'noopener,noreferrer')
    } finally {
      if (originalCreateObjectURL) {
        Object.defineProperty(URL, 'createObjectURL', {
          configurable: true,
          value: originalCreateObjectURL,
        })
      } else {
        delete URL.createObjectURL
      }
      if (originalRevokeObjectURL) {
        Object.defineProperty(URL, 'revokeObjectURL', {
          configurable: true,
          value: originalRevokeObjectURL,
        })
      } else {
        delete URL.revokeObjectURL
      }
    }
  })

  it('keeps the selected D cover when VM render falls back to the print page', async () => {
    render(<DailyReportPanel {...baseProps} dailyReport={buildReport()} />)
    fireEvent.click(screen.getByTestId('daily-pdf-cover-d'))

    await clickAsync(screen.getByTestId('daily-pdf-export-button'))

    const keys = getPrintPayloadKeys()
    expect(keys).toHaveLength(1)
    const id = keys[0].slice(PRINT_PAYLOAD_KEY_PREFIX.length)
    expect(openSpy).toHaveBeenCalledWith(
      `/daily-report-print.html?payloadKey=${id}&cover=d`,
      '_blank',
      'noopener,noreferrer'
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
      expect(
        fetchSpy.mock.calls.some(([url]) => String(url).includes('/api/daily-report-pdf'))
      ).toBe(false)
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
    'POST and fallback share the full HPI payload for %s',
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
      const post = fetchSpy.mock.calls.find(([url]) =>
        String(url).includes('/api/daily-report-pdf')
      )
      const body = JSON.parse(post[1].body)
      const fallback = JSON.parse(localStorage.getItem(getPrintPayloadKeys()[0]))
      expect(body.portfolioId).toBe(portfolioId)
      expect(body.payload).toEqual(fallback)
      expect(fallback.portfolioId).toBe(portfolioId)
      expect(fallback.holdingsPriceIndex).toMatchObject({ status: 'admitted', diffPct: 0.21 })
    }
  )

  it('rejects another portfolio in both POST and fallback', async () => {
    render(
      <DailyReportPanel
        {...baseProps}
        operatingContext={{ portfolio: { id: '9990' } }}
        dailyReport={buildReport()}
        holdingsPriceIndexState={readyHpi('me')}
      />
    )
    await clickAsync(screen.getByTestId('daily-pdf-export-button'))
    const body = JSON.parse(
      fetchSpy.mock.calls.find(([url]) => String(url).includes('/api/daily-report-pdf'))[1].body
    )
    const fallback = JSON.parse(localStorage.getItem(getPrintPayloadKeys()[0]))
    expect(body.portfolioId).toBe('9990')
    expect(body.payload).toEqual(fallback)
    expect(fallback.holdingsPriceIndex).toMatchObject({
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
