// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ViewModeNotice } from '../../src/components/news/ViewModeNotice.jsx'

describe('components/news/ViewModeNotice · B-008 brand voice register', () => {
  afterEach(() => cleanup())

  // B-008 (full-sweep 2026-05-25): news-surface insider gate notice
  // migrated from bureaucratic `合規顯示模式` label to investor-voice
  // `保守模式`. Pre-B-008 the user landing on News with insider mode
  // would see bureaucratic-register copy on top of softened gate UI
  // elsewhere — register drift.
  it('B-008: news ViewModeNotice renders 保守模式 label, not 合規顯示模式', () => {
    render(<ViewModeNotice note="這輪只列風險與狀態。" />)
    expect(screen.getByText('保守模式')).toBeInTheDocument()
    expect(screen.queryByText('合規顯示模式')).toBeNull()
    expect(screen.getByText('這輪只列風險與狀態。')).toBeInTheDocument()
  })

  it('B-008: returns null when note is empty (no leakage to UI)', () => {
    const { container } = render(<ViewModeNotice note="" />)
    expect(container).toBeEmptyDOMElement()
  })
})
