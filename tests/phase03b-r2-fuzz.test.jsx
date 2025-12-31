// @vitest-environment jsdom

// Audit Phase 3B R3 (Codex R1 P2) — focused regressions for the
// surviving Phase 3B P1 findings: NewsTimeline sorting and
// IndustryNewsCard corrupt droppedCount.

import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import IndustryNewsCard from '../src/components/holdings/IndustryNewsCard.jsx'
import { eventTimeSortKey } from '../src/components/news/NewsTimelineViews.jsx'
import { buildTimelineEvents, parseTimelineTime } from '../src/lib/newsTimelineHelpers.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// ============================================================
// Codex R2 P1 — buildTimelineEvents must preserve unknown-time
// ============================================================
//
// Pre-R4 `parseTimelineTime` synthesized fake `09:00` / `9 + index *
// 0.7` timestamps for date-only events. Then `buildTimelineEvents`
// sorted with `a.time - b.time`. So even after view comparators
// gained the "unknown last" key, production events arrived already
// "stamped" with fake times and the unknown-last semantics never
// fired in practice.

describe('Phase 3B R4 · buildTimelineEvents preserves unknown time (Codex R2 P1)', () => {
  it('parseTimelineTime returns null for date-only events (no synthesized 09:00)', () => {
    expect(parseTimelineTime({ date: '2026-05-22' }, null, 0)).toBeNull()
    expect(parseTimelineTime({ date: '2026-05-22' }, null, 5)).toBeNull()
    expect(parseTimelineTime({}, null, 3)).toBeNull()
  })

  it('parseTimelineTime still parses HH:MM strings in date/time fields', () => {
    expect(parseTimelineTime({ time: '14:30' })).toBeCloseTo(14.5, 2)
    expect(parseTimelineTime({ date: '2026-05-22 09:15' })).toBeCloseTo(9.25, 2)
  })

  it('parseTimelineTime preserves explicit numeric time + clamps to 24h window', () => {
    expect(parseTimelineTime({ time: 9.5 })).toBeCloseTo(9.5, 2)
    expect(parseTimelineTime({ time: -1 })).toBe(0)
    expect(parseTimelineTime({ time: 30 })).toBeCloseTo(23.99, 2)
  })

  it('buildTimelineEvents sorts unknown-time events to end of day bucket', () => {
    const events = buildTimelineEvents({
      newsEvents: [
        { id: 'unknown', date: '2026-05-22', stockCodes: ['2330'] },
        { id: 'midnight', date: '2026-05-22 00:00', stockCodes: ['2330'] },
        { id: 'morning', date: '2026-05-22 09:00', stockCodes: ['2330'] },
      ],
      holdingCodes: ['2330'],
    })
    const order = events.map((e) => e.id)
    // midnight (0) and morning (9) should come before unknown (null).
    const unknownIdx = order.indexOf('unknown')
    const midnightIdx = order.indexOf('midnight')
    const morningIdx = order.indexOf('morning')
    expect(midnightIdx).toBeGreaterThanOrEqual(0)
    expect(morningIdx).toBeGreaterThanOrEqual(0)
    expect(unknownIdx).toBeGreaterThanOrEqual(0)
    expect(unknownIdx).toBeGreaterThan(midnightIdx)
    expect(unknownIdx).toBeGreaterThan(morningIdx)
  })

  it('unknown-time events carry time: null through normalization (not 9 or 9.7)', () => {
    const events = buildTimelineEvents({
      newsEvents: [{ id: 'unknown', date: '2026-05-22', stockCodes: ['2330'] }],
      holdingCodes: ['2330'],
    })
    const unknown = events.find((e) => e.id === 'unknown')
    expect(unknown?.time).toBeNull()
  })
})

// ============================================================
// Qwen P1 R2 — NewsTimeline sort comparator
// ============================================================

describe('Phase 3B R3 · NewsTimeline sort key — unknown time sorts last (R2)', () => {
  it('returns Infinity for null/undefined time events (sorts to end of bucket)', () => {
    expect(eventTimeSortKey({ time: null })).toBe(Infinity)
    expect(eventTimeSortKey({ time: undefined })).toBe(Infinity)
    expect(eventTimeSortKey({})).toBe(Infinity)
    expect(eventTimeSortKey(null)).toBe(Infinity)
  })

  it('preserves real numeric time (including 0 = midnight)', () => {
    expect(eventTimeSortKey({ time: 0 })).toBe(0)
    expect(eventTimeSortKey({ time: 9 })).toBe(9)
    expect(eventTimeSortKey({ time: 23.5 })).toBe(23.5)
  })

  it('sort comparator pushes unknown-time after real midnight (0) event', () => {
    const events = [
      { id: 'unknown', time: null },
      { id: 'midnight', time: 0 },
      { id: 'morning', time: 9 },
    ]
    const sorted = [...events].sort((a, b) => eventTimeSortKey(a) - eventTimeSortKey(b))
    expect(sorted.map((e) => e.id)).toEqual(['midnight', 'morning', 'unknown'])
  })
})

// ============================================================
// Qwen P1 R5 — IndustryNewsCard NaN mask
// ============================================================

describe('Phase 3B R3 · IndustryNewsCard corrupt droppedCount (R5)', () => {
  const baseProps = {
    industry: '半導體',
    items: [{ id: 'n1', title: 'AI 新聞', tags: ['gemini-merged'] }],
    onExpand: vi.fn(),
    onSelect: vi.fn(),
    canExpand: false,
    defaultLimit: 3,
    qualityPolicyMode: 'enforce',
  }

  it('treats NaN droppedCount as 0 — no source-collapse UI', () => {
    const { queryByText } = render(<IndustryNewsCard {...baseProps} droppedCount={NaN} />)
    // shouldShowSourceCollapse should be false → no "已收合" copy.
    expect(queryByText(/已收合/)).toBeNull()
  })

  it('treats non-numeric string droppedCount as 0', () => {
    const { queryByText } = render(
      <IndustryNewsCard {...baseProps} droppedCount={/** @type {any} */ ('abc')} />
    )
    expect(queryByText(/已收合/)).toBeNull()
  })

  it('treats null droppedCount as 0', () => {
    const { queryByText } = render(<IndustryNewsCard {...baseProps} droppedCount={null} />)
    expect(queryByText(/已收合/)).toBeNull()
  })

  it('positive integer droppedCount triggers collapse path (regression guard)', () => {
    const { container } = render(<IndustryNewsCard {...baseProps} droppedCount={3} />)
    // shouldShowSourceCollapse is true with droppedCount=3; the
    // surface should not crash and should render the items list.
    expect(container.textContent || '').toContain('AI 新聞')
  })
})
