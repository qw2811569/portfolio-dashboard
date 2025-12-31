// @vitest-environment jsdom

import fs from 'node:fs'
import path from 'node:path'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { DailyRitualSectionTitle } from '../../src/components/reports/DailyRitualSectionTitle.jsx'
import { DailyRitualStateToggle } from '../../src/components/reports/DailyRitualStateToggle.jsx'
import { DailyRitualStep } from '../../src/components/reports/DailyRitualStep.jsx'
import { DailyReportSummary } from '../../src/components/reports/DailyReportSummary.jsx'

const cssSource = fs.readFileSync(path.resolve(process.cwd(), 'src/index.css'), 'utf8')

describe('components/Daily ritual common pieces', () => {
  it('renders todo, active, and done steps with the correct marker content', () => {
    render(
      <div>
        <DailyRitualStep n={1} state="todo" title="收盤資料" sub="14:30 後" />
        <DailyRitualStep n={2} state="active" title="分析中…" sub="AI 拆解..." />
        <DailyRitualStep n={3} state="done" title="已有報告內容" sub="13:36 · 2.4s" />
      </div>
    )

    const steps = screen.getAllByTestId('daily-ritual-step-card')
    expect(steps.map((step) => step.getAttribute('data-state'))).toEqual(['todo', 'active', 'done'])
    expect(within(steps[0]).getByText('1')).toBeInTheDocument()
    expect(within(steps[1]).getByText('2')).toBeInTheDocument()
    expect(within(steps[2]).getByText('✓')).toBeInTheDocument()
    expect(cssSource).toContain('background: var(--bone-deep, #d4cfc1)')
    expect(cssSource).toContain('background: var(--cta, #ec662d)')
    expect(cssSource).toContain('color: var(--cta, #ec662d)')
  })

  it('paints active step cards with the canonical solid ink fill (per design canvas)', () => {
    // Lockdown 2026-05-08 — PR-C-polish first ship only styled the small
    // marker circle for `[data-state='active']`; whole-card ink fill was
    // missing, so production active steps rendered visually identical to
    // todo. Canonical source: design canvas executable mockup at
    // `docs/design-handoff/2026-05-05設計交接檔/project/v2/panes.jsx:1463-1486`.
    // (Note: the legacy `.daily-ready-step-card[data-state='active']`
    // override that referenced `rgba(236, 102, 45, 0.06)` was dead code
    // — never matched live DOM since the shared `DailyRitualStep`
    // component uses `.daily-ritual-step-card` — but we still keep the
    // negative assertion below so a future re-introduction can't quietly
    // override the unified rule via higher specificity.)
    expect(cssSource).toMatch(
      /\.daily-ritual-step-card\[data-state='active'\]\s*\{[^}]*background:\s*var\(--ink/
    )
    expect(cssSource).not.toMatch(
      /\.daily-ready-step-card\[data-state='active'\]\s*\{[^}]*background:\s*rgba\(236,\s*102,\s*45,\s*0\.06\)/
    )
  })

  it('paints done step cards with the canonical solid cta fill (per design canvas)', () => {
    // Lockdown 2026-05-08 — same root cause as the active lockdown:
    // PR-C-polish only styled the marker circle, not the whole card. The
    // unified `[data-state='done']` rule below paints the canvas-canonical
    // cta-orange fill that the user reported as "看不到改變" when it was
    // missing.
    expect(cssSource).toMatch(
      /\.daily-ritual-step-card\[data-state='done'\]\s*\{[^}]*background:\s*var\(--cta/
    )
    // Negative assertion guards against legacy quiet override regressions.
    expect(cssSource).not.toMatch(
      /\.daily-(ready|partial)-step-card\[data-state='done'\]\s*\{[^}]*background:\s*rgba\(242,\s*238,\s*231,\s*0\.38\)/
    )
  })

  it('renders the shared section title elements', () => {
    render(
      <DailyRitualSectionTitle
        kicker="收盤分析 · 每日儀式"
        title="不是完整確認版。"
        lead="這份不是完整的資料確認版。"
      />
    )

    expect(screen.getByText('收盤分析 · 每日儀式')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '不是完整確認版。' })).toBeInTheDocument()
    expect(screen.getByText('這份不是完整的資料確認版。')).toBeInTheDocument()
  })

  it('does not crash the daily shell when no report summary exists yet', () => {
    const { container } = render(<DailyReportSummary report={null} expanded={false} />)

    expect(container).toBeEmptyDOMElement()
  })

  it('hides and shows the demo state toggle based on enabled, then calls onSelect', () => {
    const onSelect = vi.fn()
    const { rerender } = render(
      <DailyRitualStateToggle currentState="waiting" onSelect={onSelect} enabled={false} />
    )

    expect(screen.queryByTestId('daily-ritual-state-toggle')).not.toBeInTheDocument()

    rerender(<DailyRitualStateToggle currentState="waiting" onSelect={onSelect} enabled />)

    expect(screen.getByTestId('daily-ritual-state-toggle')).toBeInTheDocument()
    expect(screen.getByTestId('daily-ritual-state-pill-waiting')).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(screen.getByTestId('daily-ritual-state-pill-waiting')).toHaveTextContent('尚未收到')
    expect(screen.getByTestId('daily-ritual-state-pill-partial')).toHaveTextContent(
      '不是完整確認版'
    )
    expect(screen.getByTestId('daily-ritual-state-pill-ready')).toHaveTextContent('已分析')
    // B-016 (full-sweep 2026-05-25): primary pill labels migrated from
    // bare `WAITING/PARTIAL/READY` English tokens to action-oriented
    // zh-TW labels (`先別動/半套/齊了`). Lock the migration here.
    expect(screen.getByTestId('daily-ritual-state-pill-waiting')).toHaveTextContent('先別動')
    expect(screen.getByTestId('daily-ritual-state-pill-partial')).toHaveTextContent('半套')
    expect(screen.getByTestId('daily-ritual-state-pill-ready')).toHaveTextContent('齊了')
    expect(screen.getByTestId('daily-ritual-state-pill-waiting')).not.toHaveTextContent('WAITING')
    expect(screen.getByTestId('daily-ritual-state-pill-partial')).not.toHaveTextContent('PARTIAL')
    expect(screen.getByTestId('daily-ritual-state-pill-ready')).not.toHaveTextContent('READY')

    fireEvent.click(screen.getByTestId('daily-ritual-state-pill-ready'))
    expect(onSelect).toHaveBeenCalledWith('ready')
  })

  it('locks miss markers to cta-soft instead of red', () => {
    expect(cssSource).toMatch(
      /\.daily-partial-check\.is-miss\s*{[^}]*border:\s*1px solid var\(--cta-soft[^}]*color:\s*var\(--cta-soft/s
    )
    expect(cssSource).toMatch(
      /\.daily-waiting-check\.is-miss\s*{[^}]*border:\s*1px solid var\(--cta-soft[^}]*color:\s*var\(--cta-soft/s
    )
  })
})
