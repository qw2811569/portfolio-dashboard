// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  __resetBodyLockForTests,
  OverlayProvider,
  useOverlay,
  useOverlayBlockingStyle,
} from '../../src/components/common/AppOverlay.jsx'
import OnboardingTour, {
  ONBOARDING_STORAGE_KEY,
} from '../../src/components/onboarding/OnboardingTour.jsx'

function BlockingChromeProbe() {
  const { isBlocking } = useOverlay()
  const blockingStyle = useOverlayBlockingStyle()

  return (
    <button
      type="button"
      data-testid="overlay-chrome-probe"
      aria-hidden={isBlocking ? 'true' : undefined}
      style={{
        pointerEvents: 'auto',
        visibility: 'visible',
        ...blockingStyle,
      }}
    >
      search
    </button>
  )
}

function renderWithOverlayProvider(ui, chrome = null) {
  return render(
    <OverlayProvider>
      {chrome}
      {ui}
    </OverlayProvider>
  )
}

describe('components/OnboardingTour', () => {
  beforeEach(() => {
    localStorage.getItem.mockReset()
    localStorage.setItem.mockReset()
    localStorage.removeItem.mockReset()
    document.body.style.overflow = ''
    document.body.className = ''
  })

  afterEach(() => {
    cleanup()
    __resetBodyLockForTests()
  })

  it('opens for first-time users and completes four steps', () => {
    const onNavigate = vi.fn()
    localStorage.getItem.mockReturnValue('')

    renderWithOverlayProvider(<OnboardingTour onNavigate={onNavigate} />)

    expect(screen.getByTestId('onboarding-tour')).toHaveTextContent('歡迎')
    fireEvent.click(screen.getByTestId('onboarding-next'))
    expect(screen.getByTestId('onboarding-tour')).toHaveTextContent('先建組合')
    fireEvent.click(screen.getByTestId('onboarding-next'))
    fireEvent.click(screen.getByTestId('onboarding-next'))
    fireEvent.click(screen.getByTestId('onboarding-next'))

    expect(screen.queryByTestId('onboarding-tour')).not.toBeInTheDocument()
    expect(localStorage.setItem).toHaveBeenCalledWith(
      ONBOARDING_STORAGE_KEY,
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/)
    )
    expect(onNavigate).toHaveBeenNthCalledWith(1, 'holdings')
    expect(onNavigate).toHaveBeenNthCalledWith(2, 'trade')
    expect(onNavigate).toHaveBeenNthCalledWith(3, 'daily')
  })

  it('can be replayed manually after completion', () => {
    localStorage.getItem.mockReturnValue('2026-04-26T00:00:00.000Z')
    const { rerender } = renderWithOverlayProvider(<OnboardingTour key={0} replayToken={0} />)
    expect(screen.queryByTestId('onboarding-tour')).not.toBeInTheDocument()

    rerender(
      <OverlayProvider>
        <OnboardingTour key={1} replayToken={1} />
      </OverlayProvider>
    )
    expect(screen.getByTestId('onboarding-tour')).toBeInTheDocument()
  })

  it('locks body scroll while open and restores it after unmount', () => {
    localStorage.getItem.mockReturnValue('')
    document.body.style.overflow = 'auto'

    const { unmount } = renderWithOverlayProvider(<OnboardingTour />)

    expect(screen.getByTestId('onboarding-tour')).toBeInTheDocument()
    expect(screen.getByTestId('onboarding-tour').parentElement).toBe(document.body)
    expect(document.body.style.overflow).toBe('hidden')
    expect(document.documentElement.style.overflow).toBe('hidden')
    expect(document.body).toHaveClass('drawer-open')

    unmount()

    expect(document.body.style.overflow).toBe('auto')
    expect(document.documentElement.style.overflow).toBe('')
    expect(document.body).not.toHaveClass('drawer-open')
  })

  it('registers a blocking overlay so route chrome can hide behind it', async () => {
    localStorage.getItem.mockReturnValue('')

    renderWithOverlayProvider(<OnboardingTour />, <BlockingChromeProbe />)

    await waitFor(() => {
      expect(screen.getByTestId('overlay-chrome-probe')).toHaveAttribute('aria-hidden', 'true')
    })
    expect(screen.getByTestId('overlay-chrome-probe')).toHaveStyle({
      visibility: 'hidden',
      pointerEvents: 'none',
    })
  })

  it('closes on Escape without marking onboarding complete', () => {
    localStorage.getItem.mockReturnValue('')

    renderWithOverlayProvider(<OnboardingTour />)

    fireEvent.keyDown(document, { key: 'Escape', bubbles: true })

    expect(screen.queryByTestId('onboarding-tour')).not.toBeInTheDocument()
    expect(localStorage.setItem).not.toHaveBeenCalled()
    expect(document.body.style.overflow).toBe('')
    expect(document.body).not.toHaveClass('drawer-open')
  })

  it('moves initial focus into the dialog and traps focus away from the page', async () => {
    localStorage.getItem.mockReturnValue('')

    renderWithOverlayProvider(
      <>
        <button type="button" data-testid="behind-page-button">
          背景動作
        </button>
        <OnboardingTour />
      </>
    )

    const dialog = screen.getByRole('dialog', { name: /歡迎/ })
    await waitFor(() => {
      expect(dialog).toHaveFocus()
    })

    const behindButton = screen.getByTestId('behind-page-button')
    behindButton.focus()
    fireEvent.focusIn(behindButton)

    await waitFor(() => {
      expect(dialog).toHaveFocus()
    })
  })

  it('lets the dialog scroll internally so a short viewport cannot clip the title (deep-scan R5)', () => {
    // The overlay suppresses page scroll, so the centered dialog itself must cap its height and
    // scroll internally — otherwise an overflowing dialog clips its title unrecoverably.
    localStorage.getItem.mockReturnValue('')
    renderWithOverlayProvider(<OnboardingTour />)
    const dialog = screen.getByRole('dialog', { name: /歡迎/ })
    expect(dialog.style.overflowY).toBe('auto')
    expect(dialog.style.maxHeight).toMatch(/dvh|vh|calc/)
  })
})
