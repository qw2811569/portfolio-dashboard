// @ts-check
// @vitest-environment jsdom

import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import {
  EventCorrelations,
  HoldingsChanges,
} from '../../src/components/reports/DailyReportSections.jsx'
import { sanitizeDailyReportForHoldings } from '../../src/lib/dailyReportVisibility.js'

function getPnlText(code) {
  const row = screen.getByTestId(`holdings-changes-match-card-${code}`)
  const cells = row.querySelectorAll('span')
  return cells.item(cells.length - 1)?.textContent || ''
}

describe('SWEEP-45 · EventCorrelations compressed 持平 count', () => {
  it('counts only correlations with a REAL-0 related-stock delta, not the total (nor unknown)', () => {
    render(
      <EventCorrelations
        viewMode="insider-compressed"
        correlations={[
          { relatedStocks: [{ code: 'A', changePct: 2 }] }, // up
          { relatedStocks: [{ code: 'B', changePct: -1 }] }, // down
          { relatedStocks: [{ code: 'C', changePct: 0 }] }, // real flat
          { relatedStocks: [{ code: 'D', changePct: null }] }, // unknown delta → NOT 持平
        ]}
      />
    )
    // 持平 must be 1 (only C), never the old `correlations.length` of 4.
    expect(screen.getByText(/持平\s*1\b/)).toBeTruthy()
    expect(screen.queryByText(/持平\s*4\b/)).toBeNull()
  })
})

describe('components/reports/DailyReportSections', () => {
  it('SWEEP-38: holdings changes today P&L rounds before choosing the sign', () => {
    render(
      <HoldingsChanges
        changes={[
          { code: 'NEG0', name: '負零股', price: 100, changePct: null, todayPnl: -0.0004 },
          { code: 'POS0', name: '正零股', price: 100, changePct: null, todayPnl: 0.0004 },
          { code: 'REAL', name: '真虧股', price: 100, changePct: null, todayPnl: -12.345 },
        ]}
      />
    )
    fireEvent.click(screen.getByTestId('holdings-changes-filter-chip-all'))

    // Operator-preserving migration: this site's original operator was `>= 0`
    // (zero carries '+'), so a value that rounds to zero renders '+0'. The fix
    // only kills the misleading NEGATIVE zero ('-0'); it does not change the
    // site's pre-existing positive-zero convention.
    expect(getPnlText('NEG0')).toBe('+0')
    expect(getPnlText('POS0')).toBe('+0')
    expect(getPnlText('REAL')).toBe('-12.345')
  })

  it('PD-93 fix-2: renders "—" for legacy fake-zero rows and "+0" for genuine flat rows after sanitizeDailyReportForHoldings', () => {
    const legacyReport = {
      date: '2026/05/12',
      totalTodayPnl: 0,
      changes: [
        { code: '2330', name: '台積電', price: 950, change: 0, changePct: 0, todayPnl: 0 },
        { code: '2317', name: '鴻海', price: 180, change: null, changePct: null, todayPnl: 0 },
      ],
    }
    const sanitized = sanitizeDailyReportForHoldings(legacyReport, [
      { code: '2330', name: '台積電' },
      { code: '2317', name: '鴻海' },
    ])
    render(<HoldingsChanges changes={sanitized.changes} viewMode="retail" />)
    fireEvent.click(screen.getByTestId('holdings-changes-filter-chip-all'))

    expect(getPnlText('2330')).toBe('+0')
    expect(getPnlText('2317')).toBe('—')
  })
})
