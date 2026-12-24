// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { HoldingsIntegrityWarning } from '../../src/components/holdings/HoldingsIntegrityWarning.jsx'

/**
 * B-019 R2 (Codex R1 P1 #3, full-sweep 2026-05-25): when the
 * holdings surface is in aggregate-only mode (insider-compressed),
 * the integrity warning must NOT leak per-stock code/name above
 * the aggregate panel. The `aggregateOnly` prop drives the
 * sanitized variant.
 */
describe('components/HoldingsIntegrityWarning · B-019 aggregate variant', () => {
  afterEach(() => cleanup())

  const ISSUES = [
    { code: '2330', name: '台積電' },
    { code: '9990', name: '示範乙' },
  ]

  it('default per-stock variant renders code + name (existing behavior)', () => {
    render(<HoldingsIntegrityWarning issues={ISSUES} />)
    const warning = screen.getByTestId('holdings-integrity-warning')
    expect(warning.getAttribute('data-variant')).toBe('per-stock')
    expect(warning.textContent).toContain('台積電(2330)')
    expect(warning.textContent).toContain('示範乙(9990)')
    expect(warning.textContent).toContain('同步收盤價')
    expect(warning.textContent).not.toContain('手動補資料')
  })

  it('B-019 R2: aggregateOnly=true suppresses per-stock identity, renders count only', () => {
    render(<HoldingsIntegrityWarning issues={ISSUES} aggregateOnly />)
    const warning = screen.getByTestId('holdings-integrity-warning')
    expect(warning.getAttribute('data-variant')).toBe('aggregate')
    expect(warning.textContent).toContain('2 檔資料待補')
    expect(warning.textContent).toContain('同步收盤價')
    expect(warning.textContent).not.toContain('手動補資料')
    // NO per-stock identity in the aggregate variant.
    expect(warning.textContent).not.toContain('2330')
    expect(warning.textContent).not.toContain('9990')
    expect(warning.textContent).not.toContain('台積電')
    expect(warning.textContent).not.toContain('示範乙')
  })

  it('returns null when no issues regardless of variant', () => {
    const { container } = render(<HoldingsIntegrityWarning issues={[]} aggregateOnly />)
    expect(container).toBeEmptyDOMElement()
  })
})
