// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetBodyLockForTests } from '../../src/components/common/AppOverlay.jsx'
import HoldingDetailPane from '../../src/components/holdings/HoldingDetailPane.jsx'

const originalMatchMedia = window.matchMedia

function mockMatchMedia(matches) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query) => ({
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}

const baseDetail = {
  code: '2330',
  displayName: '台積電',
  status: { tone: 'on_track', label: '進度中' },
  pillarStatus: 'on_track',
  thesis: { text: '主線仍在', pillars: [] },
  position: { qty: 20, cost: 900, price: 950 },
  valuation: { per: 24.5 },
  freshness: { thesis: 'fresh' },
  recentResearch: { date: '2026/03/20', summary: '...' },
  events: [],
  institutionalFlow: { total5d: 38226085, series: [], lastUpdated: '2026-04-25' },
}

describe('HoldingDetailPane layout (R31+1 modal scroll fix)', () => {
  afterEach(() => {
    cleanup()
    __resetBodyLockForTests()
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
  })

  beforeEach(() => {
    document.body.style.overflow = ''
  })

  it('overlay uses 100dvh so iOS Safari URL bar does not push panel off-screen', () => {
    mockMatchMedia(true) // mobile branch
    render(<HoldingDetailPane open detail={baseDetail} onClose={() => {}} />)

    const overlay = screen.getByTestId('holding-detail-pane-overlay')
    expect(overlay.style.position).toBe('fixed')
    // Visual-viewport-aware sizing — fixes the user-reported "滾不到下方" bug where
    // `inset: 0` alone (layout viewport) hid the bottom of the panel behind the URL bar.
    expect(overlay.style.height).toBe('100dvh')
    expect(overlay.style.maxHeight).toBe('100dvh')
  })

  it('mobile inner panel uses full-screen right drawer sizing per DRAWER-SPEC', () => {
    mockMatchMedia(true) // mobile branch
    render(<HoldingDetailPane open detail={baseDetail} onClose={() => {}} />)

    const panel = screen.getByTestId('holding-detail-pane-mobile')
    expect(panel.style.width).toBe('100vw')
    expect(panel.style.height).toBe('100%')
    expect(panel.style.maxHeight).toBe('100%')
  })

  it('mobile drawer uses the 280ms side-drawer animation branch', () => {
    mockMatchMedia(true)
    render(<HoldingDetailPane open detail={baseDetail} onClose={() => {}} />)

    const panel = screen.getByTestId('holding-detail-pane-mobile')
    expect(panel.style.animation).toContain('editorial-side-drawer-in 280ms')
    expect(panel.style.animation).not.toContain('bottom-sheet')
  })

  it('desktop branch retains calc(100% - 24px) sizing', () => {
    mockMatchMedia(false) // desktop branch
    render(<HoldingDetailPane open detail={baseDetail} onClose={() => {}} />)

    const panel = screen.getByTestId('holding-detail-pane-desktop')
    expect(panel.style.height).toBe('100%')
    expect(panel.style.maxHeight).toBe('100%')
  })

  it('§3.6.E2 / v3 §3.3 — desktop branch renders the canonical drawer pane', () => {
    // Codex PR-D R1 review #2 asked for a rendered assertion of
    // `min(720px, 100vw)`. Both jsdom AND happy-dom silently drop the
    // `min(...)` CSS function from inline styles (probed manually:
    // `div.style.width === ''`, `getAttribute('style')` strips the
    // declaration, `outerHTML` ditto). The real-browser-only nature of
    // that assertion belongs in a Playwright e2e — the source-string
    // lockdown in `tests/lib/holdingsFiltersV3Realign.test.js` covers
    // the regression risk for the literal itself.
    //
    // What this test CAN reliably assert: the desktop branch renders
    // the canonical pane (not the mobile bottom-sheet) when matchMedia
    // returns false, and the height/styling around the width literal is
    // intact. That alone catches a misrouted branch.
    mockMatchMedia(false) // desktop branch
    render(<HoldingDetailPane open detail={baseDetail} onClose={() => {}} />)

    const panel = screen.getByTestId('holding-detail-pane-desktop')
    expect(panel).toBeInTheDocument()
    expect(panel.style.height).toBe('100%')
  })

  it('renders the mobile drag handle and top close button inside the modal', () => {
    mockMatchMedia(true)
    render(<HoldingDetailPane open detail={baseDetail} onClose={() => {}} />)

    const closeTop = screen.getByTestId('holding-detail-pane-close-top')
    const panel = screen.getByTestId('holding-detail-pane-mobile')
    expect(screen.getByTestId('holding-detail-pane-drag-handle')).toBeInTheDocument()
    expect(panel.contains(closeTop)).toBe(true)
    expect(closeTop).toHaveTextContent('✕')
  })

  it('restores focus to the opener when the pane closes (Escape)', async () => {
    mockMatchMedia(false) // desktop
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0)
      return 1
    })
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <div>
          <button type="button" data-testid="opener" onClick={() => setOpen(true)}>
            open
          </button>
          <HoldingDetailPane open={open} detail={baseDetail} onClose={() => setOpen(false)} />
        </div>
      )
    }
    render(<Harness />)
    const opener = screen.getByTestId('opener')
    opener.focus()
    fireEvent.click(opener) // open → pane moves focus to its close button
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(document.activeElement).not.toBe(opener) // focus left the opener (into the pane)
    fireEvent.keyDown(document, { key: 'Escape' }) // close via the pane's own Escape handler
    await waitFor(() => expect(document.activeElement).toBe(opener)) // restored to the opener
  })
})
