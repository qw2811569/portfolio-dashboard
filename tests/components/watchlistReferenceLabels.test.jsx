// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WatchlistFocus } from '../../src/components/watchlist/WatchlistFocus.jsx'
import { WatchlistRow } from '../../src/components/watchlist/WatchlistRow.jsx'

afterEach(cleanup)

const rowProps = {
  index: 0,
  relatedEvents: [],
  hits: 0,
  misses: 0,
  pendingCount: 0,
  trackingCount: 0,
  upside: null,
  expanded: false,
  onToggle: vi.fn(),
  onEdit: vi.fn(),
  onDelete: vi.fn(),
}

const cases = [
  {
    state: 'market',
    item: {
      name: '台積電',
      code: '2330',
      currentPrice: 1500,
      entryPrice: 1450,
      asOf: '2026-07-18',
      priceSource: 'market',
    },
    rowLabel: '收盤價',
    focusLabel: '收盤價 1,500 · 截至 7/18',
  },
  {
    state: 'intraday',
    item: {
      name: '盤中測試股',
      code: '9901',
      currentPrice: 113.4,
      entryPrice: 110,
      asOf: '2026-12-29',
      priceSource: 'intraday',
      isIntraday: true,
    },
    rowLabel: '盤中價',
    focusLabel: '盤中價 113.4 · 截至 12/29',
  },
  {
    state: 'manual',
    item: {
      name: '聯發科',
      code: '2454',
      currentPrice: 1200,
      entryPrice: 1150,
      asOf: '2026-07-18',
      priceSource: 'manual',
    },
    rowLabel: '手動參考價',
    focusLabel: '手動參考價 1,200 · 截至 7/18',
  },
  {
    state: 'missing',
    item: {
      name: '環球晶',
      code: '6488',
      currentPrice: 0,
      entryPrice: 450,
      asOf: null,
      priceSource: 'missing',
    },
    rowLabel: '報價未取得',
    focusLabel: '報價未取得',
  },
]

describe('watchlist rendered reference labels', () => {
  it.each(cases)('WatchlistRow renders the exact $state label', ({ item, rowLabel, state }) => {
    const { container } = render(<WatchlistRow {...rowProps} item={item} />)
    const label = screen.getByText(/^(?:收盤價|盤中價|手動參考價|報價未取得|參考價)$/u)

    expect(label.textContent).toBe(rowLabel)
    expect(screen.queryByText('參考價', { exact: true })).not.toBeInTheDocument()
    if (state === 'missing') {
      expect(container.textContent || '').not.toContain('參考價')
    }
  })

  it.each(cases)('WatchlistFocus renders the exact $state chip', ({ item, focusLabel, state }) => {
    const { container } = render(
      <WatchlistFocus
        focus={{
          item,
          summary: '觀察中',
          action: '等待確認',
          trackingCount: 0,
          upside: null,
          relatedEvents: [],
        }}
      />
    )
    const chip = screen.getByText(/^(?:收盤價|盤中價|手動參考價|報價未取得|參考價)(?: |$)/u)

    expect(chip.textContent).toBe(focusLabel)
    expect(screen.queryByText('參考價', { exact: true })).not.toBeInTheDocument()
    if (state === 'missing') {
      expect(container.textContent || '').not.toContain('參考價')
    }
  })

  it('gives the Focus copy column a mobile wrapping basis instead of shrinking it vertically', () => {
    render(
      <WatchlistFocus
        focus={{
          item: cases[2].item,
          summary: '觀察中',
          action: '等待確認',
          trackingCount: 0,
          upside: null,
          relatedEvents: [],
        }}
      />
    )

    expect(screen.getByTestId('watchlist-focus-copy')).toHaveStyle({
      flex: '1 1 220px',
      minWidth: 0,
    })
  })
})
