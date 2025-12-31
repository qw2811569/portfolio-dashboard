// @vitest-environment jsdom

// Audit Phase 2C E1 — resolveConfidence fall-through fuzz tests.
// JSDOM-rendered fuzz scenarios that probe edge cases beyond the R1 test.

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DailyReadyState } from '../../src/components/reports/DailyReadyState.jsx'

// Canonical FULL-tier fixture that passes isFullUsableDailyReport:
// analysisStatus='succeeded' + aiInsight + stockSignalMeta.validCount > 0
// + stockBreakdownRows + hasGenuineAiStockSignals(source).
const fullReport = {
  id: 'daily-ready',
  date: '2026/04/28',
  time: '13:42',
  generationMs: 2400,
  analysisStage: 't1-confirmed',
  analysisStatus: 'succeeded',
  signalSummary: '大盤站穩季線，半導體權值股再度引領反彈。',
  aiInsight: '外資 96 億回流，連 3 日買超。',
  aggregateStats: {
    confidence: 0.88,
    netEffectText: '淨效應 +0.82%。',
  },
  stockSignalMeta: {
    contractEnabled: true,
    targetCount: 1,
    validCount: 1,
    source: 'ai-stock-signals-batched',
  },
  perfRows: [
    { code: '2330', name: '台積電', todayPct: 3.2, weight: 0.28, signal: '順風 · 加碼有理' },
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
  ],
}

const holdings = [
  {
    code: '2330',
    name: '台積電',
    todayPct: 3.2,
    weight: 0.28,
    signal: '順風 · 加碼有理',
    aiJudgment: 'AI 判定為 順風。',
  },
]

function renderReady(overrides = {}) {
  return render(
    <DailyReadyState
      dailyReport={fullReport}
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

afterEach(() => {
  cleanup()
  window.history.replaceState({}, '', '/')
})

describe('Phase 2C E1 fuzz · resolveConfidence edge cases', () => {
  // --- Fuzz 1: all confidence fields null → chip hides ---
  it('hides chip when ALL confidence sources are null (not undefined)', () => {
    renderReady({
      dailyReport: {
        ...fullReport,
        confidencePct: null,
        confidence: null,
        aiConfidence: null,
        aggregateStats: { confidence: null, netEffectText: '淨效應 +0.82%。' },
      },
    })

    expect(screen.queryByTestId('daily-ready-confidence-chip')).not.toBeInTheDocument()
    expect(screen.getByTestId('daily-ready-state')).not.toHaveTextContent('信心')
  })

  // --- Fuzz 2: confidencePct: 0 → chip shows "信心 0%" (real 0 survives) ---
  it('shows chip with 0% when confidencePct is explicitly 0', () => {
    renderReady({
      dailyReport: {
        ...fullReport,
        confidencePct: 0,
      },
    })

    const chip = screen.getByTestId('daily-ready-confidence-chip')
    expect(chip).toHaveTextContent('信心 0%')
  })

  // --- Fuzz 3: confidence: true (boolean) → parseConfidencePct rejects via
  // toNullableNumber. Phase 4A closed the pre-existing trap (Number(true)===1
  // → 100% phantom). Chip now hides because every confidence source is null.
  it('hides chip when confidence is boolean true — parseConfidencePct rejects (Phase 4A closes pre-existing trap)', () => {
    renderReady({
      dailyReport: {
        ...fullReport,
        confidencePct: null,
        confidence: true,
        aiConfidence: null,
        aggregateStats: { confidence: null, netEffectText: '淨效應 +0.82%。' },
      },
    })

    expect(screen.queryByTestId('daily-ready-confidence-chip')).not.toBeInTheDocument()
  })

  // --- Fuzz 4: aggregateStats.confidencePct as '0.85' (string) → parsed as 85 ---
  it('parses string "0.85" in aggregateStats.confidencePct as 85%', () => {
    renderReady({
      dailyReport: {
        ...fullReport,
        confidencePct: null,
        aggregateStats: { confidencePct: '0.85' },
      },
    })

    const chip = screen.getByTestId('daily-ready-confidence-chip')
    // parseConfidencePct('0.85') → 0.85 → resolveConfidence sees 0.85
    // 0.85 <= 1 → 0.85 * 100 = 85 → Math.round(85) = 85
    expect(chip).toHaveTextContent('信心 85%')
  })

  // --- Fuzz 5: aggregateStats.confidencePct as '85%' (string with %) ---
  it('parses "85%" string as 85', () => {
    renderReady({
      dailyReport: {
        ...fullReport,
        confidencePct: null,
        aggregateStats: { confidencePct: '85%' },
      },
    })

    const chip = screen.getByTestId('daily-ready-confidence-chip')
    // parseConfidencePct('85%') → 85 → 85 > 1 → return 85
    expect(chip).toHaveTextContent('信心 85%')
  })

  // --- Fuzz 6: aggregateStats.confidencePct as '0.85%' → 0.85 → scaled to 85 ---
  it('handles "0.85%" → 0.85 → scaled to 85%', () => {
    renderReady({
      dailyReport: {
        ...fullReport,
        confidencePct: null,
        aggregateStats: { confidencePct: '0.85%' },
      },
    })

    const chip = screen.getByTestId('daily-ready-confidence-chip')
    expect(chip).toHaveTextContent('信心 85%')
  })

  // --- Fuzz 7: confidencePct = '' (empty string) → canonical parser rejects ---
  it('hides chip when confidencePct is empty string', () => {
    renderReady({
      dailyReport: {
        ...fullReport,
        confidencePct: '',
        aggregateStats: { confidence: null },
      },
    })

    expect(screen.queryByTestId('daily-ready-confidence-chip')).not.toBeInTheDocument()
  })

  // --- Fuzz 8: confidencePct = NaN → canonical parser rejects ---
  it('hides chip when confidencePct is NaN', () => {
    renderReady({
      dailyReport: {
        ...fullReport,
        confidencePct: NaN,
        aggregateStats: { confidence: null },
      },
    })

    expect(screen.queryByTestId('daily-ready-confidence-chip')).not.toBeInTheDocument()
  })

  // --- Fuzz 9: confidencePct = Infinity → canonical parser rejects ---
  it('hides chip when confidencePct is Infinity', () => {
    renderReady({
      dailyReport: {
        ...fullReport,
        confidencePct: Infinity,
        aggregateStats: { confidence: null },
      },
    })

    expect(screen.queryByTestId('daily-ready-confidence-chip')).not.toBeInTheDocument()
  })

  // --- Fuzz 10: confidencePct = -5 → clamped to 0 ---
  it('clamps negative confidence to 0%', () => {
    renderReady({
      dailyReport: {
        ...fullReport,
        confidencePct: -5,
        aggregateStats: { confidence: null },
      },
    })

    const chip = screen.getByTestId('daily-ready-confidence-chip')
    expect(chip).toHaveTextContent('信心 0%')
  })

  // --- Fuzz 11: confidencePct = 150 → clamped to 100 ---
  it('clamps confidence > 100 to 100%', () => {
    renderReady({
      dailyReport: {
        ...fullReport,
        confidencePct: 150,
        aggregateStats: { confidence: null },
      },
    })

    const chip = screen.getByTestId('daily-ready-confidence-chip')
    expect(chip).toHaveTextContent('信心 100%')
  })

  // --- Fuzz 12: partial report → resolveConfidence returns null immediately ---
  it('hides chip for non-full reports (partial stage)', () => {
    renderReady({
      dailyReport: {
        ...fullReport,
        analysisStatus: 'partial',
        stockBreakdownRows: [],
        // Even if confidencePct is set, non-full skips it
        confidencePct: 99,
      },
    })

    expect(screen.queryByTestId('daily-ready-confidence-chip')).not.toBeInTheDocument()
  })
})
