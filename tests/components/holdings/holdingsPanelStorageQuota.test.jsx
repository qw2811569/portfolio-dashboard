// @ts-check
/**
 * Regression lock for ErrorBoundary diagnostic 1780303334124-a3687a:
 *   QuotaExceededError at HoldingsPanelChunk-*.js setItem
 *   → ErrorBoundary blanks the entire 持倉面板 (scope=holdings-panel)
 *
 * Root cause: filter-state + saved-filters useEffects called
 * `window.localStorage.setItem(...)` directly with no try/catch. When
 * the browser quota fills (multiple portfolios + dossier cache + saved
 * filters can exceed 5MB), the throw bubbles up to React and
 * ErrorBoundary catches it at the holdings-panel scope.
 *
 * Fix: route both effects through `writeStorageBestEffort()` which
 * swallows quota failures (preferences are best-effort, not critical
 * UX state).
 *
 * This test stubs `localStorage.setItem` to throw and asserts the
 * component still renders.
 */

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import HoldingsPanelChunk from '../../../src/components/holdings/HoldingsPanelChunk.jsx'

function buildProps() {
  return {
    activePortfolioId: 'me',
    holdings: [
      {
        code: '2330',
        name: '台積電',
        qty: 10,
        cost: 900,
        price: 950,
        value: 9500,
        type: '股票',
      },
    ],
    dossiers: [],
    events: [],
    setActivePortfolioId: () => {},
  }
}

describe('HoldingsPanelChunk · storage quota regression (diag 1780303334124-a3687a)', () => {
  let originalSetItem
  beforeEach(() => {
    originalSetItem = window.localStorage.setItem.bind(window.localStorage)
  })
  afterEach(() => {
    window.localStorage.setItem = originalSetItem
    window.localStorage.clear()
  })

  it('does NOT blank the panel when localStorage.setItem throws QuotaExceededError', () => {
    // Stub setItem to throw on every write (worst case)
    vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      const err = new Error('The quota has been exceeded.')
      err.name = 'QuotaExceededError'
      throw err
    })

    // Should NOT throw — best-effort writers swallow quota errors
    expect(() => {
      act(() => {
        render(
          <MemoryRouter>
            <HoldingsPanelChunk {...buildProps()} />
          </MemoryRouter>
        )
      })
    }).not.toThrow()

    // Holdings UI still rendered (panel did not blank)
    expect(screen.getByTestId('holdings-glance-header-summary')).toBeInTheDocument()
  })

  it('also tolerates QuotaExceededError on the saved-filters write path', () => {
    // Only throw for the saved-filters key, allow other writes through
    vi.spyOn(window.localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === 'pf-me-saved-filters-v1') {
        const err = new Error('The quota has been exceeded.')
        err.name = 'QuotaExceededError'
        throw err
      }
      // Fall through to the real impl for other keys
      originalSetItem(key, value)
    })

    expect(() => {
      act(() => {
        render(
          <MemoryRouter>
            <HoldingsPanelChunk {...buildProps()} />
          </MemoryRouter>
        )
      })
    }).not.toThrow()

    expect(screen.getByTestId('holdings-glance-header-summary')).toBeInTheDocument()
  })
})
