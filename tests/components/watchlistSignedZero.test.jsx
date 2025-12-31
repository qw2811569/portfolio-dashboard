// @vitest-environment jsdom

// SWEEP-38b — the watchlist signed formatters the SWEEP-38 audit missed (its
// candidate set did not scan src/components/watchlist/). Same bug class: a
// sub-precision negative upside / entry-distance that rounds to zero used to
// render a misleading "-0.0%". Operator-preserving fix routes through
// roundForSignedDisplay, so it renders "+0.0%" (never "-0.0%").

import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WatchlistRow } from '../../src/components/watchlist/WatchlistRow.jsx'
import { WatchlistFocus } from '../../src/components/watchlist/WatchlistFocus.jsx'

afterEach(cleanup)

const NO_NEG_ZERO = /[−-]0\.0%/ // must NOT appear

describe('SWEEP-38b watchlist signed-zero', () => {
  it('WatchlistRow: a sub-precision negative upside renders +0.0%, not -0.0%', () => {
    const { container } = render(
      <WatchlistRow
        item={{
          name: '台積電',
          code: '2330',
          currentPrice: 100,
          entryPrice: 100.04,
          asOf: '2026-06-19',
          priceSource: 'market',
        }}
        index={0}
        relatedEvents={[]}
        hits={[]}
        misses={[]}
        pendingCount={0}
        trackingCount={1}
        upside={-0.04}
        expanded={false}
        onToggle={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    )
    const text = container.textContent || ''
    expect(text).not.toMatch(NO_NEG_ZERO)
    // upside -0.04 → "+0.0%"; entry distance (100-100.04)/100.04*100 ≈ -0.04 → "+0.0%"
    expect(text).toContain('+0.0%')
    // The 接近 status band must keep using the RAW entryDistancePct (-0.04 →
    // 接近), NOT the rounded display value. Locks the
    // deliberate "round only the display text" split.
    expect(text).toContain('接近')
  })

  it('WatchlistRow: null upside / missing entry price keep the — placeholder (not +0.0%)', () => {
    const { container } = render(
      <WatchlistRow
        item={{
          name: '台積電',
          code: '2330',
          currentPrice: 100,
          entryPrice: 0,
          asOf: '2026-06-19',
          priceSource: 'market',
        }}
        index={0}
        relatedEvents={[]}
        hits={[]}
        misses={[]}
        pendingCount={0}
        trackingCount={1}
        upside={null}
        expanded={false}
        onToggle={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    )
    const text = container.textContent || ''
    expect(text).toContain('距進場 —')
    expect(text).not.toContain('+0.0%')
    expect(text).not.toMatch(NO_NEG_ZERO)
  })

  it('WatchlistFocus: null upside renders the event count, not +0.0%', () => {
    const { container } = render(
      <WatchlistFocus
        focus={{
          item: {
            name: '台積電',
            code: '2330',
            currentPrice: 538,
            entryPrice: 0,
            asOf: '2026-06-19',
            asOfIsFallback: false,
            priceSource: 'market',
          },
          summary: '觀察中',
          action: '等突破',
          trackingCount: 1,
          upside: null,
          relatedEvents: [{ id: 'e1' }, { id: 'e2' }],
        }}
      />
    )
    const text = container.textContent || ''
    expect(text).toContain('事件 2 筆')
    expect(text).not.toContain('+0.0%')
  })

  it('WatchlistRow: a genuine negative upside keeps its minus sign', () => {
    const { container } = render(
      <WatchlistRow
        item={{
          name: '台積電',
          code: '2330',
          currentPrice: 100,
          entryPrice: 120,
          asOf: '2026-06-19',
          priceSource: 'market',
        }}
        index={0}
        relatedEvents={[]}
        hits={[]}
        misses={[]}
        pendingCount={0}
        trackingCount={1}
        upside={-8.3}
        expanded={false}
        onToggle={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    )
    expect(container.textContent || '').toContain('-8.3%')
  })

  it('WatchlistFocus: a sub-precision negative distance renders 距進場 +0.0%, not -0.0%', () => {
    const { container } = render(
      <WatchlistFocus
        focus={{
          item: {
            name: '台積電',
            code: '2330',
            currentPrice: 538,
            entryPrice: 0,
            asOf: '2026-06-19',
            asOfIsFallback: false,
            priceSource: 'market',
          },
          summary: '觀察中',
          action: '等突破',
          trackingCount: 1,
          upside: -0.04,
          relatedEvents: [],
        }}
      />
    )
    const text = container.textContent || ''
    expect(text).not.toMatch(NO_NEG_ZERO)
    expect(text).toContain('距進場 +0.0%')
  })
})
