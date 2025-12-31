// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { __resetBodyLockForTests } from '../../src/components/common/AppOverlay.jsx'
import HoldingDetailPane from '../../src/components/holdings/HoldingDetailPane.jsx'
import { __resetHoldingValuationCacheForTests } from '../../src/hooks/useHoldingValuation.js'

const originalMatchMedia = window.matchMedia
const originalFetch = globalThis.fetch

function mockMatchMedia(matches = false) {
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
  position: { qty: 10, cost: 900, price: 950 },
  valuation: { currentPrice: 950 },
  freshness: {
    statuses: {
      targets: 'fresh',
      fundamentals: 'fresh',
      daily: 'fresh',
      events: 'fresh',
    },
  },
  thesis: { text: 'AI 需求延續', pillars: [] },
  recentDailyMentions: [],
  institutionalFlow: null,
}

function renderPane(detail) {
  mockMatchMedia(false)
  return render(<HoldingDetailPane open detail={detail} onClose={() => {}} />)
}

describe('HoldingDetailPane risk chip', () => {
  beforeEach(() => {
    __resetHoldingValuationCacheForTests()
    globalThis.fetch = vi.fn(() => new Promise(() => {}))
  })

  afterEach(() => {
    cleanup()
    __resetBodyLockForTests()
    vi.restoreAllMocks()
    __resetHoldingValuationCacheForTests()
    globalThis.fetch = originalFetch
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
  })

  it('renders risk chip for active warning', () => {
    renderPane({
      ...baseDetail,
      risk: {
        active: [
          {
            type: 'warning',
            startDate: '2026-05-15',
            endDate: null,
            reason: '股價異常波動',
            daysRemaining: null,
          },
        ],
      },
    })

    const chip = screen.getByTestId('holding-drawer-risk-chip')
    expect(chip).toHaveTextContent('注意股')
    expect(chip).toHaveTextContent('股價異常波動')
    expect(chip).toHaveClass('is-warning')
    expect(screen.getByTestId('holding-drawer-risk-row')).toHaveAttribute(
      'data-chip-phase',
      'final'
    )
    expect(screen.getByTestId('holding-drawer-risk-row')).not.toHaveAttribute('hidden')
  })

  it('keeps an instrumented final risk row with zero chips when no risk', () => {
    renderPane(baseDetail)

    const row = screen.getByTestId('holding-drawer-risk-row')
    expect(row).toHaveAttribute('data-chip-phase', 'final')
    expect(row).toHaveAttribute('hidden')
    expect(screen.queryByTestId('holding-drawer-risk-chip')).not.toBeInTheDocument()
  })
})
