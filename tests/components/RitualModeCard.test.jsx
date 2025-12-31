// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { RitualModeCard } from '../../src/components/reports/RitualModeCard.jsx'

afterEach(cleanup)

const baseReport = {
  id: 'r1',
  date: '2026-05-25',
  ritualMode: { label: '收盤後儀式模式' },
  tomorrowActionCard: {
    title: '明日動作卡',
    summary: '聚焦回穩確認',
    immediateActions: ['量增 30% 維持觀察', '盯住籌碼'],
    watchlist: ['台積電', '聯發科'],
    notes: ['法說會 5/27'],
  },
}

describe('RitualModeCard P5 #3 AccuracyGate', () => {
  it('retail mode renders the card content (no gate)', () => {
    render(<RitualModeCard report={baseReport} viewMode="retail" />)
    expect(screen.queryByTestId('accuracy-gate-block')).toBeNull()
    expect(screen.getByText('明日立即執行')).toBeInTheDocument()
    expect(screen.getByText(/量增 30%/)).toBeInTheDocument()
  })

  it('insider-compressed mode + action language replaces card with AccuracyGateBlock', () => {
    const report = {
      ...baseReport,
      tomorrowActionCard: {
        ...baseReport.tomorrowActionCard,
        immediateActions: ['建議先減碼，等拉回再買進'],
      },
    }
    render(<RitualModeCard report={report} viewMode="insider-compressed" />)
    const gate = screen.getByTestId('accuracy-gate-block')
    expect(gate.getAttribute('data-reason')).toBe('insider-compliance')
    expect(gate.getAttribute('data-resource')).toBe('tomorrow')
    // Action list MUST be hidden when gated.
    expect(screen.queryByText('明日立即執行')).toBeNull()
    expect(screen.queryByText(/建議先減碼/)).toBeNull()
  })

  it('insider-compressed mode with neutral copy renders normally', () => {
    render(<RitualModeCard report={baseReport} viewMode="insider-compressed" />)
    expect(screen.queryByTestId('accuracy-gate-block')).toBeNull()
    expect(screen.getByText('明日立即執行')).toBeInTheDocument()
  })

  it('AI error surfaces the gate (informs user instead of silent empty)', () => {
    const report = {
      ...baseReport,
      aiError: 'timeout',
      tomorrowActionCard: null,
    }
    render(<RitualModeCard report={report} viewMode="retail" />)
    const gate = screen.getByTestId('accuracy-gate-block')
    expect(gate.getAttribute('data-resource')).toBe('tomorrow')
    expect(gate.getAttribute('data-reason')).toBe('api-timeout')
  })

  it('returns null when both ritualMode and tomorrowActionCard are absent', () => {
    const { container } = render(<RitualModeCard report={{ id: 'x' }} viewMode="retail" />)
    expect(container.firstChild).toBeNull()
  })

  // R2 (Codex hostile-UX P1) — mandatory compliance gate must NOT
  // render the dead `晚一點再看` dismiss button.
  it('R2: gate does NOT render the dismiss button (mandatory compliance)', () => {
    const report = {
      ...baseReport,
      tomorrowActionCard: {
        ...baseReport.tomorrowActionCard,
        immediateActions: ['建議先減碼'],
      },
    }
    render(<RitualModeCard report={report} viewMode="insider-compressed" />)
    expect(screen.getByTestId('accuracy-gate-block')).toBeInTheDocument()
    expect(screen.queryByTestId('accuracy-gate-dismiss')).toBeNull()
  })

  // R2 (Codex R1 P1 error precedence + hostile-UX P2 object error) —
  // timeout error with populated card now surfaces api-timeout gate.
  it('R2: aiError timeout gates even when tomorrowActionCard has content', () => {
    const report = {
      ...baseReport,
      aiError: 'timeout',
      // Card is populated; pre-R2 this silenced the timeout signal.
    }
    render(<RitualModeCard report={report} viewMode="retail" />)
    const gate = screen.getByTestId('accuracy-gate-block')
    expect(gate.getAttribute('data-reason')).toBe('api-timeout')
  })
})
