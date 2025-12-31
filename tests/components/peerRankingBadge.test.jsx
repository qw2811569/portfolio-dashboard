// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Mock `useBenchmarkPct` before importing the component.
const mockBenchmarkResults = new Map()
vi.mock('../../src/hooks/useBenchmarkPct.js', () => ({
  useBenchmarkPct: (code) => {
    const safeCode = String(code || '').trim()
    if (!safeCode) {
      return {
        status: 'idle',
        pct: null,
        latestDate: null,
        previousDate: null,
        code: null,
        error: null,
      }
    }
    return (
      mockBenchmarkResults.get(safeCode) || {
        status: 'loading',
        pct: null,
        latestDate: null,
        previousDate: null,
        code: safeCode,
        error: null,
      }
    )
  },
}))

// Import AFTER the mock.
const { PeerRankingBadge } = await import('../../src/components/holdings/PeerRankingBadge.jsx')

// R3 (Codex R2 sweep P3): test fixtures previously hard-coded
// `2026-05-25` for "today" — which becomes stale after the TPE
// calendar rollover and produces a date-suffix false positive,
// breaking CI for time rather than behavior.
const TODAY_TPE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}).format(new Date())

describe('components/PeerRankingBadge', () => {
  beforeEach(() => {
    mockBenchmarkResults.clear()
  })

  afterEach(() => {
    cleanup()
  })

  it('renders industry + market chips when both benchmarks are ready (P5 #4)', () => {
    mockBenchmarkResults.set('0050', {
      status: 'ready',
      pct: 0.5,
      latestDate: TODAY_TPE,
      previousDate: '2026-05-24',
      code: '0050',
      error: null,
    })
    mockBenchmarkResults.set('0052', {
      status: 'ready',
      pct: 0.8,
      latestDate: TODAY_TPE,
      previousDate: '2026-05-24',
      code: '0052',
      error: null,
    })
    render(
      <PeerRankingBadge
        holding={{ code: '2330', name: '台積電', industry: '半導體', changePct: 1.2 }}
      />
    )
    expect(screen.getByText('領先 0.4% (vs 半導體)')).toBeInTheDocument()
    expect(screen.getByText('領先 0.7% (vs 大盤)')).toBeInTheDocument()
  })

  it('SWEEP-22 (#44): badge shows 持平 (not a self-contradictory 領先 0.0%) for a sub-0.05 industry delta', () => {
    mockBenchmarkResults.set('0050', {
      status: 'ready',
      pct: 0.34, // 大盤: vsMarket = 0.84 - 0.34 = 0.5 → keeps 領先 0.5%
      latestDate: TODAY_TPE,
      previousDate: '2026-05-24',
      code: '0050',
      error: null,
    })
    mockBenchmarkResults.set('0052', {
      status: 'ready',
      pct: 0.8, // 半導體: vsIndustry = 0.84 - 0.8 = 0.04 → "0.0%" → must be 持平, not 領先
      latestDate: TODAY_TPE,
      previousDate: '2026-05-24',
      code: '0052',
      error: null,
    })
    render(
      <PeerRankingBadge
        holding={{ code: '2330', name: '台積電', industry: '半導體', changePct: 0.84 }}
      />
    )
    expect(screen.getByText(/持平 0\.0% \(vs 半導體/)).toBeInTheDocument()
    expect(screen.getByText(/領先 0\.5% \(vs 大盤/)).toBeInTheDocument()
    expect(screen.queryByText(/領先 0\.0%/)).toBeNull()
    expect(screen.queryByText(/落後 0\.0%/)).toBeNull()
  })

  it('does not render when holding lacks daily change data', () => {
    mockBenchmarkResults.set('0050', { status: 'ready', pct: 0.5, code: '0050' })
    const { container } = render(
      <PeerRankingBadge holding={{ code: '2330', industry: '半導體' }} />
    )
    expect(container.textContent).toBe('')
  })

  // P5 #4: hide while loading; no more fake stub values.
  it('does NOT render while benchmarks are still loading (P5 #4)', () => {
    // No mock results set → hook returns `loading`.
    const { container } = render(
      <PeerRankingBadge
        holding={{ code: '2330', name: '台積電', industry: '半導體', changePct: 1.2 }}
      />
    )
    expect(container.textContent).toBe('')
  })

  // P5 #4: hide when both benchmarks errored.
  it('does NOT render when both market AND industry benchmarks errored (P5 #4)', () => {
    mockBenchmarkResults.set('0050', {
      status: 'error',
      pct: null,
      code: '0050',
      error: new Error('boom'),
    })
    mockBenchmarkResults.set('0052', {
      status: 'error',
      pct: null,
      code: '0052',
      error: new Error('boom'),
    })
    const { container } = render(
      <PeerRankingBadge
        holding={{ code: '2330', name: '台積電', industry: '半導體', changePct: 1.2 }}
      />
    )
    expect(container.textContent).toBe('')
  })

  // P5 #4: when market is ready but industry errored, still show market chip.
  it('renders market chip alone when industry benchmark errors (P5 #4)', () => {
    mockBenchmarkResults.set('0050', {
      status: 'ready',
      pct: 0.5,
      code: '0050',
      latestDate: TODAY_TPE,
    })
    mockBenchmarkResults.set('0052', {
      status: 'error',
      pct: null,
      code: '0052',
      error: new Error('boom'),
    })
    render(
      <PeerRankingBadge
        holding={{ code: '2330', name: '台積電', industry: '半導體', changePct: 1.2 }}
      />
    )
    expect(screen.queryByText(/vs 半導體/)).toBeNull()
    expect(screen.getByText('領先 0.7% (vs 大盤)')).toBeInTheDocument()
  })

  // P5 #4: non-semiconductor holdings only consult the market benchmark.
  it('renders market chip alone for non-semiconductor holdings (P5 #4)', () => {
    mockBenchmarkResults.set('0050', {
      status: 'ready',
      pct: 0.5,
      code: '0050',
      latestDate: TODAY_TPE,
    })
    render(
      <PeerRankingBadge
        holding={{ code: '2882', name: '國泰金', industry: '金融', changePct: 1.0 }}
      />
    )
    expect(screen.queryByText(/vs 半導體/)).toBeNull()
    expect(screen.getByText('領先 0.5% (vs 大盤)')).toBeInTheDocument()
  })

  // B-007 ext-1 R2 (Codex R1 P3 migration coverage): chip-level
  // testids + tone surface so screen-reader / visual QA can target
  // the migrated Chip primitives. Pre-R2 only the outer wrapper
  // testid was covered.
  it('B-007 ext-1 R2: each ranking chip surfaces peer-ranking-chip testid + tone via data-chip-tone', () => {
    mockBenchmarkResults.set('0050', {
      status: 'ready',
      pct: 0.5,
      code: '0050',
      latestDate: TODAY_TPE,
    })
    render(<PeerRankingBadge holding={{ code: '2882', industry: '金融', changePct: 1.2 }} />)
    const chips = screen.getAllByTestId('peer-ranking-chip')
    expect(chips.length).toBeGreaterThan(0)
    // The first chip should carry one of the known tones (leader →
    // positive · neutral → muted · laggard → negative).
    const tones = chips.map((c) => c.getAttribute('data-chip-tone')).filter(Boolean)
    expect(
      tones.every((t) => ['positive', 'muted', 'negative'].includes(/** @type {string} */ (t)))
    ).toBe(true)
    // Chips ship at compact-visual size (24px) — visualOnly path.
    expect(chips[0].getAttribute('data-chip-size')).toBe('compact-visual')
  })

  // P5 #4: badge testid lets parents target the rendered badge.
  it('exposes data-testid="peer-ranking-badge" on the wrapper (P5 #4)', () => {
    mockBenchmarkResults.set('0050', {
      status: 'ready',
      pct: 0.5,
      code: '0050',
      latestDate: TODAY_TPE,
    })
    render(<PeerRankingBadge holding={{ code: '2330', industry: '半導體', changePct: 1.2 }} />)
    expect(screen.getByTestId('peer-ranking-badge')).toBeInTheDocument()
  })

  // R2 (Codex R1 P1 temporal mismatch · hostile-UX P1 #1): when the
  // benchmark date is older than today TPE, the chip surfaces the
  // close date so users see the comparison's actual basis.
  it('R2: chip includes date suffix when benchmark latestDate is older than today TPE', () => {
    mockBenchmarkResults.set('0050', {
      status: 'ready',
      pct: 0.5,
      code: '0050',
      latestDate: '2020-01-15', // clearly stale
    })
    render(<PeerRankingBadge holding={{ code: '2882', industry: '金融', changePct: 1.2 }} />)
    expect(screen.getByText(/領先 0\.7% \(vs 大盤 · 1\/15收\)/)).toBeInTheDocument()
  })

  // R2 (Codex hostile-UX P2 #3 CLS): the loading state must NOT
  // cause row reflow when the badge appears. Placeholder reserves
  // the height.
  it('R2: renders fixed-height placeholder while loading (CLS reserve)', () => {
    // No mock results set → hook returns `loading` → no chips render.
    render(
      <PeerRankingBadge
        holding={{ code: '2330', name: '台積電', industry: '半導體', changePct: 1.2 }}
      />
    )
    const placeholder = screen.getByTestId('peer-ranking-badge-placeholder')
    expect(placeholder).toBeInTheDocument()
    expect(placeholder.getAttribute('aria-hidden')).toBe('true')
    expect(placeholder.style.minHeight).toBe('24px')
  })

  it('R2: renders placeholder when both benchmarks errored (badge hidden, height reserved)', () => {
    mockBenchmarkResults.set('0050', {
      status: 'error',
      pct: null,
      code: '0050',
      error: new Error('boom'),
    })
    mockBenchmarkResults.set('0052', {
      status: 'error',
      pct: null,
      code: '0052',
      error: new Error('boom'),
    })
    render(
      <PeerRankingBadge
        holding={{ code: '2330', name: '台積電', industry: '半導體', changePct: 1.2 }}
      />
    )
    expect(screen.getByTestId('peer-ranking-badge-placeholder')).toBeInTheDocument()
    expect(screen.queryByTestId('peer-ranking-badge')).toBeNull()
  })
})
