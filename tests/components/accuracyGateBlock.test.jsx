// @vitest-environment jsdom

import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { AccuracyGateBlock } from '../../src/components/common/AccuracyGateBlock.jsx'

describe('components/AccuracyGateBlock', () => {
  it('does not show a login CTA unless login is explicitly enabled', () => {
    const onRetry = vi.fn()
    const onLogin = vi.fn()

    render(
      <AccuracyGateBlock
        reason="auth-required"
        resource="daily"
        onRetry={onRetry}
        onLogin={onLogin}
      />
    )

    expect(screen.queryByTestId('accuracy-gate-login')).not.toBeInTheDocument()
    expect(screen.getByTestId('accuracy-gate-retry')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('accuracy-gate-retry'))
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(onLogin).not.toHaveBeenCalled()
  })

  // Audit Phase 2A R2 (Qwen Fix 5) — JSDOM render coverage for the two
  // new gate reasons introduced in this phase. Per memory
  // `feedback_unit_tests_miss_pointer_events`, lib-level tests pass but
  // a UI render regression (banner not visible, copy mismatch, missing
  // data-* attrs) would slip through without DOM assertions.
  it('renders the accuracy-debrief-ignored gate banner in the DOM (Phase 2A E3+F1)', () => {
    render(
      <AccuracyGateBlock
        reason="accuracy-debrief-ignored"
        resource="daily"
        context={{ date: '2026/05/14', citedDates: [], citedTitles: [] }}
        onRetry={vi.fn()}
      />
    )

    const block = screen.getByTestId('accuracy-gate-block')
    expect(block).toHaveAttribute('data-reason', 'accuracy-debrief-ignored')
    expect(block).toHaveAttribute('data-resource', 'daily')
    expect(block).toHaveTextContent('AI 未引用過往誤判')
  })

  it('renders the conviction-gate-failed gate banner in the DOM (Phase 2A D1)', () => {
    render(
      <AccuracyGateBlock
        reason="conviction-gate-failed"
        resource="daily"
        context={{ date: '2026/05/14', convictionHighCount: 8, convictionGateLimit: 5 }}
        onRetry={vi.fn()}
      />
    )

    const block = screen.getByTestId('accuracy-gate-block')
    expect(block).toHaveAttribute('data-reason', 'conviction-gate-failed')
    expect(block).toHaveAttribute('data-resource', 'daily')
    expect(block).toHaveTextContent('高信心數量超出限制')
  })

  // Phase 7 R3 (Codex R2 P3): when `onRetry` is undefined (e.g., readOnly
  // route-shell passes `onRetry: readOnly ? undefined : retry...`), the
  // component must OMIT the retry button entirely, not just disable it.
  // Pre-R2: rendered as disabled `重試` button → leaked into readOnly UI
  // surface. Post-R2: returns `null` for the retry slot.
  it('omits the retry button when onRetry is undefined (Phase 7 R3)', () => {
    render(
      <AccuracyGateBlock
        reason="analyst-coverage-too-low"
        resource="analyst-reports"
        context={{ code: '2330' }}
      />
    )

    expect(screen.getByTestId('accuracy-gate-block')).toBeInTheDocument()
    expect(screen.queryByTestId('accuracy-gate-retry')).not.toBeInTheDocument()
    // Banner copy still renders — only the retry CTA is suppressed
  })

  it('keeps disabled-but-handlered retry path when onRetry is a fn + retryDisabled', () => {
    // Defense-in-depth: regression test for the legitimate
    // "disabled but visible" path (backoff / cooldown). Component must
    // render the testid AND apply `disabled` attribute when handler
    // exists AND `context.retryDisabled === true` — the actual disabled
    // contract per `accuracyGateUi.js:226-230`.
    // Phase 7 R4 (Codex R3 P3): pre-R4 this test used `lastRetryAt`
    // (wrong field — ignored by buildAccuracyGateBlockModel) and only
    // asserted button presence, so it would have passed even if the
    // component dropped the `disabled` attribute. Fixed to use the
    // correct `retryDisabled` field + assert `toBeDisabled()` + copy.
    const onRetry = vi.fn()
    render(
      <AccuracyGateBlock
        reason="analyst-coverage-too-low"
        resource="analyst-reports"
        context={{ code: '2330', retryDisabled: true }}
        onRetry={onRetry}
      />
    )

    const retryBtn = screen.getByTestId('accuracy-gate-retry')
    expect(retryBtn).toBeInTheDocument()
    expect(retryBtn).toBeDisabled()
    expect(retryBtn).toHaveTextContent('稍後再試')
  })
})
