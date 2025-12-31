// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AnalyzingState } from '../../src/components/reports/AnalyzingState.jsx'
import { DailyPartialState } from '../../src/components/reports/DailyPartialState.jsx'
import { DailyReadyState } from '../../src/components/reports/DailyReadyState.jsx'

const analysisTrace = {
  startedAt: 1_764_300_000_000,
  finishedAt: 1_764_300_042_000,
  totalMs: 42_000,
  steps: {
    quoteSync: { startMs: 0, endMs: 120, ms: 120 },
    indexFetch: { startMs: 120, endMs: 320, ms: 200 },
    finmindHydration: {
      startMs: 320,
      endMs: 2320,
      ms: 2000,
      requestedCodes: 10,
      missingCodes: 4,
      timedOut: false,
    },
    aiBlind: { startMs: 2320, endMs: 8320, ms: 6000, mode: 'non-stream', maxTokens: 900 },
    aiMain: {
      startMs: 8320,
      endMs: 38_320,
      ms: 30_000,
      mode: 'stream',
      maxTokens: 2600,
      firstDeltaMs: 1400,
      streamError: false,
    },
    aiSignalsRepair: {
      triggered: true,
      missingTargets: 4,
      batches: [{ size: 4, ms: 3200, attempts: 1, succeeded: true }],
      totalMs: 3200,
    },
    persistence: { startMs: 38_320, endMs: 38_420, ms: 100, observationCount: 10 },
  },
  promptSizes: {
    blindChars: 1200,
    mainChars: 8200,
    fallbackChars: 0,
  },
}

const readyReport = {
  id: 'ready-with-trace',
  date: '2026/05/29',
  time: '15:10',
  analysisStage: 't1-confirmed',
  analysisStatus: 'succeeded',
  aiInsight: '完成分析。',
  signalSummary: '完成分析。',
  stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
  stockBreakdownRows: [{ code: '2330', name: '台積電', signal: '穩 · 按計畫檢查', rowKind: 'ai' }],
  analysisTrace,
}

describe('components/AnalyzingState', () => {
  afterEach(() => cleanup())

  it('uses fixed 60% progress when no progress prop is supplied', () => {
    render(<AnalyzingState step="準備中" />)

    expect(screen.getByTestId('daily-analysis-progress-bar')).toHaveAttribute('aria-valuenow', '60')
    expect(screen.getByText('準備中')).toBeInTheDocument()
  })

  it('renders real progress label, step count, and percent when provided', () => {
    render(
      <AnalyzingState
        step="準備中"
        progress={{ currentStep: 5, totalSteps: 11, label: 'FinMind 6/10', percentEstimate: 45 }}
      />
    )

    expect(screen.getByText('FinMind 6/10')).toBeInTheDocument()
    expect(screen.getByText('步驟 5 / 11')).toBeInTheDocument()
    expect(screen.getByTestId('daily-analysis-progress-bar')).toHaveAttribute('aria-valuenow', '45')
  })
})

describe('components/Daily analysis diagnostics', () => {
  afterEach(() => cleanup())

  it('renders an open PARTIAL diagnostics lane while analysis is ongoing', () => {
    render(
      <DailyPartialState
        dailyReport={{ id: 'partial-with-trace', date: '2026/05/29', time: '15:00', analysisTrace }}
        weeklyAccountability={[]}
        previewEvents={[]}
        analyzing
      />
    )

    const lane = screen.getByTestId('daily-analysis-diagnostics')
    expect(lane).toHaveAttribute('open')
    expect(lane).toHaveTextContent('分析計時診斷')
    expect(lane).toHaveTextContent('FinMind 6/10')
    expect(lane).toHaveTextContent('主分析 AI')
  })

  it('renders a collapsed READY diagnostics lane from report.analysisTrace', () => {
    render(<DailyReadyState dailyReport={readyReport} holdings={[]} />)

    const lane = screen.getByTestId('daily-analysis-diagnostics')
    expect(lane).not.toHaveAttribute('open')
    expect(lane).toHaveTextContent('分析計時診斷')
    expect(lane).toHaveTextContent('STOCK_SIGNALS · 1 批')
  })
})
