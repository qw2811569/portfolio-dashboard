// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { HoldingsChanges } from '../../src/components/reports/DailyReportSections.jsx'

/**
 * Sample holdings spanning every tone bucket so each filter has > 0 / 0
 * counts to exercise.
 *
 * - 2330 +4.2% → warn  (alert)
 * - 2454 -3.5% → neg   (alert)
 * - 2603 +2.5% → pos   (in band [2,3])
 * - 1101 +0.8% → flat  (jitter)
 * - 1102 -1.4% → flat  (jitter)
 */
const SAMPLE_CHANGES = [
  { code: '2330', name: '台積電', price: 950, changePct: 4.2, todayPnl: 5000, type: '股票' },
  { code: '2454', name: '聯發科', price: 1200, changePct: -3.5, todayPnl: -2400, type: '股票' },
  { code: '2603', name: '長榮', price: 165, changePct: 2.5, todayPnl: 800, type: '股票' },
  { code: '1101', name: '台泥', price: 38, changePct: 0.8, todayPnl: 60, type: '股票' },
  { code: '1102', name: '亞泥', price: 42, changePct: -1.4, todayPnl: -90, type: '股票' },
]

describe('components/HoldingsChanges · v2 handoff §3.3 filter chips', () => {
  afterEach(() => cleanup())

  it('renders the four filter chips with correct count badges', () => {
    render(<HoldingsChanges changes={SAMPLE_CHANGES} viewMode="retail" />)

    const bar = screen.getByTestId('holdings-changes-filter-bar')
    expect(bar.getAttribute('role')).toBe('group')
    expect(bar.getAttribute('aria-label')).toBe('持倉今日漲跌篩選')

    const all = screen.getByTestId('holdings-changes-filter-chip-all')
    const alert = screen.getByTestId('holdings-changes-filter-chip-alert')
    const pos = screen.getByTestId('holdings-changes-filter-chip-pos')
    const neg = screen.getByTestId('holdings-changes-filter-chip-neg')

    expect(all.textContent).toContain('全部')
    expect(all.textContent).toContain('5')
    expect(alert.textContent).toContain('今日異常')
    expect(alert.textContent).toContain('2')
    expect(pos.textContent).toContain('順風')
    expect(pos.textContent).toContain('1')
    expect(neg.textContent).toContain('逆風')
    expect(neg.textContent).toContain('1')
  })

  it('defaults to 今日異常 filter so warn/neg holdings surface first', () => {
    render(<HoldingsChanges changes={SAMPLE_CHANGES} viewMode="retail" />)

    expect(
      screen.getByTestId('holdings-changes-filter-chip-alert').getAttribute('aria-pressed')
    ).toBe('true')
    expect(
      screen.getByTestId('holdings-changes-filter-chip-all').getAttribute('aria-pressed')
    ).toBe('false')

    // matches = warn + neg; flat / pos hidden behind others-toggle
    expect(screen.getByTestId('holdings-changes-match-card-2330')).toBeInTheDocument()
    expect(screen.getByTestId('holdings-changes-match-card-2454')).toBeInTheDocument()
    expect(screen.queryByTestId('holdings-changes-match-card-2603')).toBeNull()
    expect(screen.queryByTestId('holdings-changes-match-card-1101')).toBeNull()
  })

  it('clicking 順風 chip switches matched cards to pos-tone holdings only', () => {
    render(<HoldingsChanges changes={SAMPLE_CHANGES} viewMode="retail" />)

    fireEvent.click(screen.getByTestId('holdings-changes-filter-chip-pos'))

    expect(screen.getByTestId('holdings-changes-match-card-2603')).toBeInTheDocument()
    expect(screen.queryByTestId('holdings-changes-match-card-2330')).toBeNull()
    expect(screen.queryByTestId('holdings-changes-match-card-2454')).toBeNull()
  })

  it('shows the empty narrative when the filter selects zero holdings', () => {
    const onlyFlat = [
      { code: '1101', name: '台泥', price: 38, changePct: 0.8, todayPnl: 60, type: '股票' },
    ]
    render(<HoldingsChanges changes={onlyFlat} viewMode="retail" />)

    // default filter = alert; the only seeded holding is flat so 0 matches.
    expect(screen.getByTestId('holdings-changes-empty-narrative')).toHaveTextContent(
      '這個分類今天沒有異動'
    )
    expect(screen.queryByTestId('holdings-changes-match-card-1101')).toBeNull()
  })

  it('hides the others toggle entirely when filter selects every holding', () => {
    render(<HoldingsChanges changes={SAMPLE_CHANGES} viewMode="retail" />)

    fireEvent.click(screen.getByTestId('holdings-changes-filter-chip-all'))

    expect(screen.queryByTestId('holdings-changes-others-toggle')).toBeNull()
    // every holding visible as a matched card
    SAMPLE_CHANGES.forEach((c) => {
      expect(screen.getByTestId(`holdings-changes-match-card-${c.code}`)).toBeInTheDocument()
    })
  })

  it('expand toggle reveals others content + uses contextual factual copy per filter', () => {
    render(<HoldingsChanges changes={SAMPLE_CHANGES} viewMode="retail" />)

    // default 'alert' → others copy describes actual movement counts instead of hardcoded no-change copy
    const toggle = screen.getByTestId('holdings-changes-others-toggle')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.textContent).toContain('另外 3 檔')
    expect(toggle.textContent).not.toContain('跟你預期一樣')
    expect(toggle.textContent).toContain('未列入「今日異常」：2 檔上漲、1 檔下跌。')

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const content = screen.getByTestId('holdings-changes-others-content')
    expect(content).toBeInTheDocument()
    expect(content.querySelector('[data-testid="holdings-changes-match-card-2603"]')).not.toBeNull()

    // switch to 順風 → others copy reports actual alert + movement counts
    fireEvent.click(screen.getByTestId('holdings-changes-filter-chip-pos'))
    const toggleAfter = screen.getByTestId('holdings-changes-others-toggle')
    expect(toggleAfter.textContent).toContain('不在「順風」分類')
    expect(toggleAfter.textContent).toContain('含 2 檔今日異常')
    expect(toggleAfter.textContent).toContain('2 檔上漲、2 檔下跌')
  })

  it('D7: reports missing changePct honestly in others summary', () => {
    const withMissing = [
      { code: '2330', name: '台積電', price: 950, changePct: 4.2, todayPnl: 5000, type: '股票' },
      { code: '1103', name: '嘉泥', price: 20, changePct: null, todayPnl: null, type: '股票' },
    ]
    render(<HoldingsChanges changes={withMissing} viewMode="retail" />)
    const toggle = screen.getByTestId('holdings-changes-others-toggle')
    expect(toggle.textContent).not.toContain('跟你預期一樣')
    expect(toggle.textContent).toContain('1 檔缺少漲跌資料')
  })

  it('keeps insider-compressed view-mode aggregate-only (no chips, no per-stock cards)', () => {
    render(<HoldingsChanges changes={SAMPLE_CHANGES} viewMode="insider-compressed" />)

    expect(screen.queryByTestId('holdings-changes-filter-bar')).toBeNull()
    SAMPLE_CHANGES.forEach((c) => {
      expect(screen.queryByTestId(`holdings-changes-match-card-${c.code}`)).toBeNull()
    })
  })

  it('shows 「—」 not a fabricated +0 for a holding whose today-P&L is missing (ROOT-A PR-A2)', () => {
    const changes = [
      // changePct present (renders +2.5%), today-P&L missing → ISOLATES the today-P&L cell: it is the
      // only source of「—」in this card, so the assertion can't false-pass on the changePct cell's「—」.
      { code: '9999', name: '無報價股', price: 100, changePct: 2.5, todayPnl: null, type: '股票' },
      ...SAMPLE_CHANGES,
    ]
    render(<HoldingsChanges changes={changes} viewMode="retail" />)
    // 全部 surfaces every holding, including this one.
    fireEvent.click(screen.getByTestId('holdings-changes-filter-chip-all'))

    const card = screen.getByTestId('holdings-changes-match-card-9999')
    // changePct rendered (proves it is NOT the source of「—」)…
    expect(card.textContent).toContain('2.5')
    // …so the「—」can only be the today-P&L cell, and it's never a fabricated +0 (pre-fix `?? 0` render).
    expect(card.textContent).toContain('—')
    expect(card.textContent).not.toContain('+0')
  })

  it('PD-93 fix-2: insider-compressed HoldingsChanges without report prop keeps direct summary behavior', () => {
    const changes = [
      { code: '2330', name: '台積電', price: 950, changePct: 1, todayPnl: 500, type: '股票' },
      { code: '2317', name: '鴻海', price: 180, changePct: null, todayPnl: null, type: '股票' },
    ]
    const { container } = render(
      <HoldingsChanges changes={changes} viewMode="insider-compressed" />
    )
    expect(container.textContent).toContain('組合今日損益 +500（1 檔今日無報價，未計入）')
  })
})
