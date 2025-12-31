// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AnalysisStageCard } from '../../src/components/reports/AnalysisStageCard.jsx'

afterEach(cleanup)

describe('AnalysisStageCard — best-effort 大戶 honesty render (confirm-gate)', () => {
  it('t1-confirmed with shareholding pending: shows 大戶持股尚未確認, NOT 待確認標的', () => {
    render(
      <AnalysisStageCard
        report={{
          analysisStage: 't1-confirmed',
          analysisStageLabel: '資料確認版',
          finmindConfirmation: {
            expectedMarketDate: '2026-06-19',
            pendingCodes: ['2330'], // legacy full-coverage pending (大戶 missing)
            shareholdingPendingCodes: ['2330'],
          },
        }}
      />
    )
    // The confirmed summary honestly flags 大戶 as unconfirmed.
    expect(screen.getByText(/（大戶持股尚未確認）/)).toBeTruthy()
    // The residual-codes line is labelled 大戶持股尚未確認, NOT generic 待確認標的.
    expect(screen.getByText(/大戶持股尚未確認：2330/)).toBeTruthy()
    expect(screen.queryByText(/待確認標的：2330/)).toBeNull()
  })

  it('t0-preliminary keeps the generic 待確認標的 label for genuinely-pending core codes', () => {
    render(
      <AnalysisStageCard
        report={{
          analysisStage: 't0-preliminary',
          analysisStageLabel: '收盤快版',
          finmindConfirmation: { pendingCodes: ['2330'], shareholdingPendingCodes: [] },
        }}
      />
    )
    expect(screen.getByText(/待確認標的：2330/)).toBeTruthy()
    expect(screen.queryByText(/大戶持股尚未確認/)).toBeNull()
  })

  it('t1-confirmed with everything fresh: plain confirmed, no pending line at all', () => {
    render(
      <AnalysisStageCard
        report={{
          analysisStage: 't1-confirmed',
          analysisStageLabel: '資料確認版',
          finmindConfirmation: {
            expectedMarketDate: '2026-06-19',
            pendingCodes: [],
            shareholdingPendingCodes: [],
          },
        }}
      />
    )
    expect(screen.queryByText(/大戶持股尚未確認/)).toBeNull()
    expect(screen.queryByText(/待確認標的/)).toBeNull()
    expect(screen.getByText('已用 FinMind 2026/06/19 的收盤後資料確認')).toBeTruthy()
  })
})
