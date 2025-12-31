// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetBodyLockForTests } from '../../src/components/common/AppOverlay.jsx'
import { TradeDisclaimerModal } from '../../src/components/trade/TradeDisclaimerModal.jsx'

const MODAL_SOURCE_PATH = `${process.cwd()}/src/components/trade/TradeDisclaimerModal.jsx`
const INDEX_CSS = readFileSync(`${process.cwd()}/src/index.css`, 'utf8')

function cssRuleBody(selector) {
  const start = INDEX_CSS.indexOf(selector)
  expect(start).toBeGreaterThanOrEqual(0)
  const bodyStart = INDEX_CSS.indexOf('{', start)
  const bodyEnd = INDEX_CSS.indexOf('}', bodyStart)
  expect(bodyStart).toBeGreaterThanOrEqual(0)
  expect(bodyEnd).toBeGreaterThan(bodyStart)
  return INDEX_CSS.slice(bodyStart + 1, bodyEnd)
}

let originalOffsetWidthDescriptor
let originalOffsetHeightDescriptor
let originalGetClientRects

describe('components/TradeDisclaimerModal', () => {
  beforeEach(() => {
    originalOffsetWidthDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'offsetWidth'
    )
    originalOffsetHeightDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'offsetHeight'
    )
    originalGetClientRects = HTMLElement.prototype.getClientRects

    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get() {
        return 120
      },
    })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get() {
        return 40
      },
    })
    HTMLElement.prototype.getClientRects = function getClientRects() {
      return [{ width: 120, height: 40 }]
    }
  })

  afterEach(() => {
    cleanup()
    __resetBodyLockForTests()
    if (originalOffsetWidthDescriptor) {
      Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidthDescriptor)
    }
    if (originalOffsetHeightDescriptor) {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeightDescriptor)
    }
    HTMLElement.prototype.getClientRects = originalGetClientRects
  })

  it('moves focus back to the checkbox when Escape is pressed', async () => {
    render(<TradeDisclaimerModal open checked={false} />)

    await waitFor(() => {
      expect(screen.getByTestId('trade-disclaimer-checkbox')).toHaveFocus()
    })

    screen.getByText('法律相關詳情').focus()
    expect(screen.getByText('法律相關詳情')).toHaveFocus()

    fireEvent.keyDown(window, { key: 'Escape' })

    await waitFor(() => {
      expect(screen.getByTestId('trade-disclaimer-checkbox')).toHaveFocus()
    })
  })

  it('uses the canonical full-screen 6px backdrop blur', () => {
    render(<TradeDisclaimerModal open checked={false} />)

    const backdropStyle = screen.getByTestId('trade-disclaimer-modal').getAttribute('style') || ''
    const source = readFileSync(MODAL_SOURCE_PATH, 'utf8')

    expect(backdropStyle).toContain('backdrop-filter: blur(6px)')
    expect(source).toContain("WebkitBackdropFilter: 'blur(6px)'")
  })

  it('keeps the mobile dialog internally scrollable with dvh and safe-area padding', () => {
    const rule = cssRuleBody('.trade-disclaimer-dialog')

    expect(rule).toContain('max-height: min(92vh, 92dvh, 720px)')
    expect(rule).toContain('overflow-y: auto')
    expect(rule).toContain('env(safe-area-inset-bottom)')
  })

  it('lets OverlayPortal own z-index and keeps the blocking overlay interceptable', () => {
    render(<TradeDisclaimerModal open checked={false} />)

    const modal = screen.getByTestId('trade-disclaimer-modal')
    const source = readFileSync(MODAL_SOURCE_PATH, 'utf8')

    expect(modal).toHaveAttribute('data-overlay-kind', 'blocking')
    expect(modal.style.position).toBe('fixed')
    expect(modal.style.zIndex).toBe('1200')
    expect(modal.style.pointerEvents).not.toBe('none')
    expect(source).not.toMatch(/zIndex:\s*1200/)
  })

  it('pulls focus back into the dialog if it escapes to the page', async () => {
    render(
      <>
        <button type="button" data-testid="behind-page-button">
          背景動作
        </button>
        <TradeDisclaimerModal open checked={false} />
      </>
    )

    await waitFor(() => {
      expect(screen.getByTestId('trade-disclaimer-checkbox')).toHaveFocus()
    })

    const behindButton = screen.getByTestId('behind-page-button')
    behindButton.focus()
    fireEvent.focusIn(behindButton)

    await waitFor(() => {
      expect(screen.getByTestId('trade-disclaimer-checkbox')).toHaveFocus()
    })
  })

  it('offers a non-acknowledging cancel action so navigation is not trapped', () => {
    const onCancel = vi.fn()
    const onConfirm = vi.fn()

    render(<TradeDisclaimerModal open checked={false} onCancel={onCancel} onConfirm={onConfirm} />)

    fireEvent.click(screen.getByTestId('trade-disclaimer-cancel-btn'))

    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()
  })
})
