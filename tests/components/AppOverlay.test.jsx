// @ts-check
// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  __resetBodyLockForTests,
  OverlayPortal,
  OverlayProvider,
} from '../../src/components/common/AppOverlay.jsx'
import { ThesisQuickFormModal } from '../../src/components/holdings/ThesisQuickFormModal.jsx'

function BlockingOverlay({ id }) {
  return (
    <OverlayPortal id={id} kind="blocking">
      <div data-testid={id}>{id}</div>
    </OverlayPortal>
  )
}

function OverlayHarness({ primary = true, secondary = false }) {
  return (
    <OverlayProvider>
      <main data-testid="page-content">page</main>
      {primary ? <BlockingOverlay id="primary-overlay" /> : null}
      {secondary ? <BlockingOverlay id="secondary-overlay" /> : null}
    </OverlayProvider>
  )
}

function ThesisWithOverlayHarness({ thesisOpen = true, overlayOpen = false }) {
  return (
    <OverlayProvider>
      {thesisOpen ? (
        <ThesisQuickFormModal
          open
          code="2330"
          stockName="台積電"
          values={{ reason: '', expectation: '', invalidation: '' }}
        />
      ) : null}
      {overlayOpen ? <BlockingOverlay id="confirm-overlay" /> : null}
    </OverlayProvider>
  )
}

describe('components/AppOverlay OverlayPortal', () => {
  afterEach(() => {
    cleanup()
    __resetBodyLockForTests()
  })

  it('locks body scroll while a blocking overlay is mounted and restores it on unmount', () => {
    document.body.style.overflow = 'auto'

    const { unmount } = render(<OverlayHarness />)

    expect(screen.getByTestId('primary-overlay')).toBeInTheDocument()
    expect(document.body.style.overflow).toBe('hidden')
    expect(document.documentElement.style.overflow).toBe('hidden')
    expect(document.body).toHaveClass('drawer-open')

    unmount()

    expect(document.body.style.overflow).toBe('auto')
    expect(document.documentElement.style.overflow).toBe('')
    expect(document.body).not.toHaveClass('drawer-open')
  })

  it('keeps the body locked until the final blocking overlay unmounts', () => {
    document.body.style.overflow = 'scroll'

    const { rerender } = render(<OverlayHarness primary secondary />)

    expect(document.body.style.overflow).toBe('hidden')
    expect(document.documentElement.style.overflow).toBe('hidden')
    expect(document.body).toHaveClass('drawer-open')

    rerender(<OverlayHarness primary={false} secondary />)

    expect(screen.queryByTestId('primary-overlay')).not.toBeInTheDocument()
    expect(screen.getByTestId('secondary-overlay')).toBeInTheDocument()
    expect(document.body.style.overflow).toBe('hidden')
    expect(document.documentElement.style.overflow).toBe('hidden')
    expect(document.body).toHaveClass('drawer-open')

    rerender(<OverlayHarness primary={false} secondary={false} />)

    expect(document.body.style.overflow).toBe('scroll')
    expect(document.documentElement.style.overflow).toBe('')
    expect(document.body).not.toHaveClass('drawer-open')
  })

  it('preserves a drawer-open class that existed before the overlay lock', () => {
    document.body.classList.add('drawer-open')

    const { unmount } = render(<OverlayHarness />)

    expect(document.body.style.overflow).toBe('hidden')
    expect(document.documentElement.style.overflow).toBe('hidden')

    unmount()

    expect(document.documentElement.style.overflow).toBe('')
    expect(document.body).toHaveClass('drawer-open')
  })

  it('keeps body scroll locked when ThesisQuickFormModal closes before a stacked OverlayPortal', () => {
    document.body.style.overflow = 'auto'

    const { rerender } = render(<ThesisWithOverlayHarness thesisOpen />)

    expect(screen.getByTestId('holding-thesis-quick-form-modal')).toBeInTheDocument()
    expect(document.body.style.overflow).toBe('hidden')
    expect(document.body).toHaveClass('drawer-open')

    rerender(<ThesisWithOverlayHarness thesisOpen overlayOpen />)

    expect(screen.getByTestId('confirm-overlay')).toBeInTheDocument()
    expect(document.body.style.overflow).toBe('hidden')

    rerender(<ThesisWithOverlayHarness thesisOpen={false} overlayOpen />)

    expect(screen.queryByTestId('holding-thesis-quick-form-modal')).not.toBeInTheDocument()
    expect(screen.getByTestId('confirm-overlay')).toBeInTheDocument()
    expect(document.body.style.overflow).toBe('hidden')
    expect(document.body).toHaveClass('drawer-open')

    rerender(<ThesisWithOverlayHarness thesisOpen={false} overlayOpen={false} />)

    expect(document.body.style.overflow).toBe('auto')
    expect(document.body).not.toHaveClass('drawer-open')
  })
})
