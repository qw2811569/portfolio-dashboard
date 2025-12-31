// @vitest-environment jsdom

import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SourceCompletenessBadge } from '../../src/components/reports/SourceCompletenessBadge.jsx'

describe('SourceCompletenessBadge', () => {
  it('renders degraded FinMind state with quota fallback copy', () => {
    render(<SourceCompletenessBadge finmindAvailable="degraded" />)

    const finmindDot = screen
      .getByTestId('source-completeness-badge')
      .querySelector('[data-source-key="finmind"]')

    expect(finmindDot).toHaveAttribute('data-source-state', 'degraded')
    expect(finmindDot).toHaveAttribute('title', 'FinMind 資料量暫滿 · 顯示備用資料')
    expect(finmindDot).toHaveTextContent('⚠')
  })

  it('renders complete state without degraded title', () => {
    render(
      <SourceCompletenessBadge
        finmindAvailable
        fundamentalsAvailable
        newsAvailable
        aiInsightAvailable
      />
    )

    const finmindDot = screen
      .getByTestId('source-completeness-badge')
      .querySelector('[data-source-key="finmind"]')

    expect(finmindDot).toHaveAttribute('data-source-state', 'complete')
    expect(finmindDot).not.toHaveAttribute('title')
  })

  it('renders missing state when finmindAvailable is false', () => {
    render(<SourceCompletenessBadge finmindAvailable={false} />)

    const finmindDot = screen
      .getByTestId('source-completeness-badge')
      .querySelector('[data-source-key="finmind"]')

    expect(finmindDot).toHaveAttribute('data-source-state', 'missing')
    expect(finmindDot).not.toHaveAttribute('title')
  })
})
