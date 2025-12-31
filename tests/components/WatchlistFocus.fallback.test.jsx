// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { WatchlistFocus } from '../../src/components/watchlist/WatchlistFocus.jsx'
import { AS_OF_FALLBACK_SUFFIX } from '../../src/components/common/AsOfLabel.jsx'

afterEach(cleanup)

// Lock the marker to the SHARED constant (not a re-typed copy): the constant is
// ' · 停在前一交易日'. Building the expectation from the import proves WatchlistFocus
// uses the same source of truth as AsOfLabel, so the copy can never drift.

// ROOT-C (as-of honesty): the prominent Focus card must show the「· 停在前一交易日」
// fallback marker when the quote is a walked-back prior-day close, matching the
// sibling WatchlistRow (which renders it via AsOfLabel). Before the fix it printed a
// bare「截至 6/19」as if authoritative.
const baseFocus = (overrides = {}) => ({
  item: {
    name: '台積電',
    code: '2330',
    currentPrice: 538,
    entryPrice: 0,
    asOf: '2026-06-19',
    asOfIsFallback: false,
    priceSource: 'market',
    ...overrides,
  },
  summary: '觀察中',
  action: '等突破',
  trackingCount: 1,
  upside: null,
  relatedEvents: [],
})

describe('WatchlistFocus — as-of fallback marker (ROOT-C)', () => {
  it('shows the shared fallback suffix when the quote date is a fallback', () => {
    render(<WatchlistFocus focus={baseFocus({ asOfIsFallback: true })} />)
    expect(screen.getByText(`收盤價 538 · 截至 6/19${AS_OF_FALLBACK_SUFFIX}`)).toBeTruthy()
  })

  it('shows a bare 截至 (no fallback marker) when the date is current', () => {
    render(<WatchlistFocus focus={baseFocus({ asOfIsFallback: false })} />)
    expect(screen.getByText(/截至 6\/19/)).toBeTruthy()
    expect(screen.queryByText(/停在前一交易日/)).toBeNull()
  })

  it('does not show the marker (or 截至) when there is no usable price', () => {
    render(
      <WatchlistFocus
        focus={baseFocus({ currentPrice: null, asOf: null, asOfIsFallback: false })}
      />
    )
    expect(screen.queryByText(/停在前一交易日/)).toBeNull()
    expect(screen.queryByText(/截至/)).toBeNull()
  })
})
