// @ts-check
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { HoldingsChanges } from '../../src/components/reports/DailyReportSections.jsx'

const MISSING_TODAY_PNL_CASES = [
  {
    label: 'blank string',
    change: { code: '2330', name: '台積電', price: 1000, changePct: 1.5, todayPnl: '' },
  },
  {
    label: 'em-dash',
    change: { code: '2330', name: '台積電', price: 1000, changePct: 1.5, todayPnl: '—' },
  },
  {
    label: 'boolean true',
    change: { code: '2330', name: '台積電', price: 1000, changePct: 1.5, todayPnl: true },
  },
  { label: 'missing field', change: { code: '2330', name: '台積電', price: 1000, changePct: 1.5 } },
]

afterEach(() => {
  cleanup()
})

describe('PD-107 Group C · DailyReportSections renderMatchCard todayPnl uses parseTodayPnl', () => {
  it.each(MISSING_TODAY_PNL_CASES)(
    'renders — instead of +0 when todayPnl is $label',
    ({ change }) => {
      render(<HoldingsChanges changes={[change]} viewMode="retail" />)
      const toggle = screen.queryByTestId('holdings-changes-others-toggle')
      if (toggle) fireEvent.click(toggle)
      const card = screen.getByTestId('holdings-changes-match-card-2330')
      expect(card.textContent).toContain('—')
      expect(card.textContent).not.toContain('+0')
    }
  )

  it('control group: formats valid positive, negative, formatted, and true-zero todayPnl unchanged', () => {
    render(
      <HoldingsChanges
        changes={[
          { code: '2330', name: '台積電', price: 1000, changePct: 1.5, todayPnl: 1250 },
          { code: '2317', name: '鴻海', price: 160, changePct: -1.2, todayPnl: -450 },
          { code: '2454', name: '聯發科', price: 1200, changePct: 0, todayPnl: 0 },
        ]}
        viewMode="retail"
      />
    )
    const toggle = screen.queryByTestId('holdings-changes-others-toggle')
    if (toggle) fireEvent.click(toggle)
    expect(screen.getByTestId('holdings-changes-match-card-2330').textContent).toContain('+1,250')
    expect(screen.getByTestId('holdings-changes-match-card-2317').textContent).toContain('-450')
    expect(screen.getByTestId('holdings-changes-match-card-2454').textContent).toContain('+0')
  })
})
