// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  WatchlistFocus,
  WatchlistPanel,
  WatchlistRow,
} from '../../src/components/watchlist/WatchlistPanel.jsx'
import { getPortfolioFallback, loadForPortfolio } from '../../src/lib/portfolioUtils.js'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderRow(currentPrice, entryPrice) {
  return render(
    <WatchlistRow
      item={{
        code: '2330',
        name: '台積電',
        currentPrice,
        entryPrice,
        asOf: '2026-12-22',
        priceSource: currentPrice > 0 ? 'market' : 'missing',
      }}
      index={0}
      relatedEvents={[]}
      hits={0}
      misses={0}
      pendingCount={0}
      trackingCount={0}
      expanded={false}
      onToggle={vi.fn()}
      onEdit={vi.fn()}
      onDelete={vi.fn()}
    />
  )
}

function readBar() {
  const fill = screen.getByTestId('watchlist-entry-bar-2330').firstElementChild
  return { left: fill.style.left, width: fill.style.width }
}

describe('watchlist distance to the entry price', () => {
  it.each([
    [110, 100, '+10.0%'],
    [90, 100, '-10.0%'],
    [100, 100, '+0.0%'],
  ])('price %s, entry %s: prints %s exactly once', (price, entry, text) => {
    const { container } = renderRow(price, entry)
    expect(container.textContent.split(text)).toHaveLength(2)
    expect(container.textContent.split('距進場')).toHaveLength(2)
  })

  it('the bar starts at the entry price in the middle and grows with the distance', () => {
    renderRow(103, 100)
    expect(readBar()).toEqual({ left: '50%', width: '5%' })
    cleanup()
    renderRow(115, 100)
    expect(readBar()).toEqual({ left: '50%', width: '25%' })
    cleanup()
    renderRow(85, 100)
    expect(readBar()).toEqual({ left: '25%', width: '25%' })
  })

  it('the bar stops at its end for a distance beyond the scale', () => {
    renderRow(200, 100)
    expect(readBar()).toEqual({ left: '50%', width: '50%' })
    cleanup()
    renderRow(40, 100)
    expect(readBar()).toEqual({ left: '0%', width: '50%' })
  })

  it.each([
    [0, 100],
    [100, 0],
  ])('price %s, entry %s: no bar, the distance reads —', (price, entry) => {
    renderRow(price, entry)
    expect(screen.queryByTestId('watchlist-entry-bar-2330')).toBeNull()
    expect(screen.getByTestId('watchlist-entry-distance-2330')).toHaveTextContent('—')
  })
})

describe('watchlist on a new device', () => {
  it('starts empty instead of with sample stocks', () => {
    expect(getPortfolioFallback('me', 'watchlist-v1')).toEqual([])
  })

  it('keeps a list that was already saved', async () => {
    const saved = [{ code: '2330', name: '台積電', entryPrice: 100, currentPrice: 0 }]
    const stored = { 'pf-me-watchlist-v1': JSON.stringify(saved) }
    vi.stubGlobal('localStorage', { getItem: (key) => stored[key] ?? null })
    expect(await loadForPortfolio('me', 'watchlist-v1')).toMatchObject(saved)
  })

  it('says 還沒有觀察股 and makes no claim about stocks that are not there', () => {
    render(
      <WatchlistPanel
        watchlistFocus={null}
        watchlistRows={[]}
        expandedStock={null}
        setExpandedStock={vi.fn()}
        onUpsertItem={vi.fn()}
        handleWatchlistDelete={vi.fn()}
      />
    )
    expect(screen.getByText('還沒有觀察股')).toBeInTheDocument()
    expect(screen.queryByText(/看好的還沒出手/)).toBeNull()
  })
})

describe('W14 watchlist unchecked events copy', () => {
  it('WatchlistFocus shows 還沒有查事件 when unchecked and no events exist', () => {
    const { container } = render(
      <WatchlistFocus
        focus={{
          item: { code: '2454', name: '聯發科', entryPrice: 0, currentPrice: 0 },
          summary: '觀察中',
          action: '還沒寫觀察重點',
          trackingCount: 0,
          upside: null,
          relatedEvents: [],
        }}
      />
    )
    expect(container.textContent).toContain('還沒有查事件')
    expect(container.textContent).not.toContain('事件 0 筆')
  })

  it('WatchlistFocus keeps 事件 N 筆 when events exist and 事件 0 筆 when checked', () => {
    const { rerender, container } = render(
      <WatchlistFocus
        focus={{
          item: { code: '2330', name: '台積電', entryPrice: 0, currentPrice: 0 },
          summary: '觀察中',
          action: '還沒寫觀察重點',
          trackingCount: 0,
          upside: null,
          relatedEvents: [{ id: 'e1' }, { id: 'e2' }],
        }}
      />
    )
    expect(container.textContent).toContain('事件 2 筆')

    rerender(
      <WatchlistFocus
        focus={{
          item: { code: '2330', name: '台積電', entryPrice: 0, currentPrice: 0 },
          summary: '觀察中',
          action: '還沒寫觀察重點',
          trackingCount: 0,
          upside: null,
          relatedEvents: [],
          eventsChecked: true,
        }}
      />
    )
    expect(container.textContent).toContain('事件 0 筆')
    expect(container.textContent).not.toContain('還沒有查事件')
  })

  it('WatchlistRow shows 還沒有查事件 when expanded with no events and unchecked, and 尚無相關事件預測紀錄 when checked', () => {
    const { rerender, container } = render(
      <WatchlistRow
        item={{ code: '2454', name: '聯發科', entryPrice: 0, currentPrice: 0 }}
        index={0}
        relatedEvents={[]}
        hits={0}
        misses={0}
        pendingCount={0}
        trackingCount={0}
        expanded
        onToggle={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    )
    expect(container.textContent).toContain('還沒有查事件')
    expect(container.textContent).not.toContain('尚無相關事件預測紀錄')

    rerender(
      <WatchlistRow
        item={{ code: '2330', name: '台積電', entryPrice: 0, currentPrice: 0 }}
        index={0}
        relatedEvents={[]}
        eventsChecked
        hits={0}
        misses={0}
        pendingCount={0}
        trackingCount={0}
        expanded
        onToggle={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    )
    expect(container.textContent).toContain('尚無相關事件預測紀錄')
    expect(container.textContent).not.toContain('還沒有查事件')
  })
})
