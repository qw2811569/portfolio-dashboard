// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AnalysisStageCard } from '../../src/components/reports/AnalysisStageCard.jsx'

afterEach(cleanup)

describe('AnalysisStageCard — best-effort 外資 honesty render (confirm-gate)', () => {
  it('t1-confirmed with shareholding pending: shows 外資持股尚未確認, NOT 待確認標的', () => {
    render(
      <AnalysisStageCard
        report={{
          analysisStage: 't1-confirmed',
          analysisStageLabel: '資料確認版',
          finmindConfirmation: {
            expectedMarketDate: '2026-06-19',
            pendingCodes: ['ZZ01'], // legacy full-coverage pending (外資 missing)
            shareholdingPendingCodes: ['ZZ01'],
          },
        }}
      />
    )
    // The confirmed summary honestly flags 外資 as unconfirmed.
    expect(screen.getByText(/（外資持股尚未確認）/)).toBeTruthy()
    // The residual-codes line is labelled 外資持股尚未確認, NOT generic 待確認標的.
    expect(screen.getByText(/外資持股尚未確認：ZZ01/)).toBeTruthy()
    expect(screen.queryByText(/待確認標的：ZZ01/)).toBeNull()
  })

  it('t0-preliminary keeps the generic 待確認標的 label for genuinely-pending core codes', () => {
    render(
      <AnalysisStageCard
        report={{
          analysisStage: 't0-preliminary',
          analysisStageLabel: '收盤快版',
          finmindConfirmation: { pendingCodes: ['ZZ01'], shareholdingPendingCodes: [] },
        }}
      />
    )
    expect(screen.getByText(/待確認標的：ZZ01/)).toBeTruthy()
    expect(screen.queryByText(/外資持股尚未確認/)).toBeNull()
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
    expect(screen.queryByText(/外資持股尚未確認/)).toBeNull()
    expect(screen.queryByText(/待確認標的/)).toBeNull()
    expect(screen.getByText('已用 FinMind 2026/06/19 的收盤後資料確認')).toBeTruthy()
  })
})
