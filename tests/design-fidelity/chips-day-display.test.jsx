/**
 * Authority:
 * docs/design-handoff/2026-06-09設計交接檔/project/v2/CHIPS-PAGE-DESIGN-LOCK.md
 */
// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ChipsPanel } from '../../src/components/chips/ChipsPanel.jsx'
import { dayPayload } from '../fixtures/chipsDayDisplay.mjs'
const state = vi.hoisted(() => ({ data: null }))
vi.mock('../../src/hooks/api/useChipsOverview.js', () => ({
  useChipsOverview: () => ({ data: state.data }),
}))
afterEach(cleanup)
function mount(
  options = {},
  holdings = [
    { code: '2330', name: '台積電', kind: 'stock' },
    { code: '2454', name: '聯發科', kind: 'stock' },
    { code: '2308', name: '台達電', kind: 'stock' },
    { code: '0050', name: '基金', kind: 'etf' },
  ]
) {
  state.data = dayPayload(options)
  return render(<ChipsPanel holdings={holdings} portfolioId="me" />)
}
it('LOCK 5.2 exact row text, title/aria, coexistence; 5.1 counts unique rendered stocks only', () => {
  mount({ unresolved: true })
  const row = screen.getByTestId('chip-holding-row-2454')
  const marker = within(row).getByTestId('chip-holding-day-lag')
  expect(marker.textContent).toBe('停在 9/17')
  const title = '這檔的法人與融資資料停在 2026/9/17（週四）；其他持股已更新到 2026/9/18（週五）。'
  expect(marker).toHaveAttribute('title', title)
  expect(marker).toHaveAttribute('aria-label', title)
  expect(within(row).getByTestId('chip-holding-fallback-hint')).toBeInTheDocument()
  expect(within(row).getByTestId('chip-holding-verdict')).toHaveTextContent('集中')
  expect(
    within(screen.getByTestId('chip-holding-row-2330')).queryByTestId('chip-holding-day-lag')
  ).toBeNull()
  expect(
    within(screen.getByTestId('chip-holding-row-2308')).getByTestId('chip-holding-verdict')
  ).toHaveTextContent('資料未齊')
  expect(screen.getByTestId('chips-holdings-footnote')).toHaveTextContent(
    '1 檔法人／融資停在較早交易日，已逐列標示。'
  )
  expect(screen.getByTestId('chips-holdings-footnote')).toHaveTextContent(
    '1 檔大戶資料補齊中（TDCC 週更）。'
  )
  expect(screen.getByTestId('chips-storage-degraded-badge')).toBeInTheDocument()
})
it('all at D has no row marker/day-lag footnote', () => {
  mount({ older: false, awaiting: false })
  expect(screen.queryByTestId('chip-holding-day-lag')).toBeNull()
  expect(screen.getByTestId('chips-holdings-footnote').textContent).not.toContain('停在較早交易日')
})
it.each(['unknown', 'has-unverified-history', 'zero-history'])(
  'history=%s: only confirmed zero gets zero-history copy',
  (history) => {
    mount({ unresolved: true, history })
    const flow = screen.getByTestId('chips-flow-unavailable')
    if (history === 'zero-history') expect(flow.textContent).not.toContain('暫時無法讀取')
    else expect(flow).toHaveTextContent('資金光譜暫時無法讀取。')
  }
)
it('unverified incoming row with no DC owning day is not displayed', () => {
  mount({ unresolved: true })
  cleanup()
  delete state.data.meta.sections.holdings.dayCompleteness.rowDays['2454']
  render(<ChipsPanel holdings={[{ code: '2454', name: '聯發科' }]} portfolioId="me" />)
  expect(screen.getByTestId('chip-holding-verdict')).toHaveTextContent('資料未齊')
  expect(screen.queryByTestId('chip-holding-day-lag')).toBeNull()
})
it('same code counts once; warrants/ETFs and unresolved rows never enter dayLagCount', () => {
  mount({ unresolved: true }, [
    { code: '2454', name: '聯發科' },
    { code: '2454', name: '聯發科' },
    { code: '2330', name: '略過', kind: 'etf' },
    { code: '2308', name: '台達電' },
  ])
  expect(screen.getByTestId('chips-holdings-footnote')).toHaveTextContent(
    '1 檔法人／融資停在較早交易日，已逐列標示。'
  )
})
it('all unresolved keeps requested stock rows incomplete, degraded, and unknown history neutral', () => {
  mount({ unresolved: true })
  cleanup()
  state.data.holdings = []
  state.data.meta.sections.holdings.dayCompleteness.rowDays = {}
  state.data.provenance.coverage = { requested: 2, resolved: 0, unavailable: 2 }
  render(
    <ChipsPanel
      holdings={[
        { code: '2330', name: '台積電' },
        { code: '2454', name: '聯發科' },
      ]}
      portfolioId="me"
    />
  )
  expect(screen.getAllByTestId('chip-holding-verdict')).toHaveLength(2)
  screen
    .getAllByTestId('chip-holding-verdict')
    .forEach((el) => expect(el).toHaveTextContent('資料未齊'))
  expect(screen.getByTestId('chips-storage-degraded-badge')).toBeInTheDocument()
  expect(screen.getByTestId('chips-flow-unavailable')).toHaveTextContent('資金光譜暫時無法讀取。')
  expect(screen.queryByText('尚無可顯示的持倉股票籌碼資料')).toBeNull()
})
it.each([
  ['2026-09-18', '籌碼焦點 · 截至 9/18'],
  ['2026-09-17', '籌碼焦點 · 截至 9/17 · 停在前一交易日'],
  ['2026-09-16', '籌碼焦點 · 截至 9/16 · 資料停在 2 個交易日前'],
])('every focus as-of marker uses the canonical degree: %s', (day, expected) => {
  mount()
  cleanup()
  state.data.focusSeries = { asOf: day, isFallback: true, cards: [] }
  render(<ChipsPanel portfolioId="me" holdings={[]} />)
  expect(screen.getByText(/^籌碼焦點 ·/).textContent).toBe(expected)
})
