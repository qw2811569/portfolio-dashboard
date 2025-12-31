import { describe, expect, it } from 'vitest'
import {
  formatStaleBadgeExactTimestamp,
  formatStaleBadgeRelativeLabel,
  normalizeStaleBadgeResource,
  resolveStaleBadgeResourceState,
} from '../../src/lib/staleBadge.js'

describe('lib/staleBadge', () => {
  it('normalizes macro/calendar into the shared contract key', () => {
    expect(normalizeStaleBadgeResource('macro/calendar')).toBe('macro-calendar')
  })

  it('marks targets as stale once they are older than 7 days', () => {
    const state = resolveStaleBadgeResourceState({
      resource: 'targets',
      updatedAt: '2026-04-15T00:00:00.000Z',
      now: new Date('2026-04-24T12:00:00.000Z'),
    })

    expect(state.status).toBe('stale')
    expect(state.text).toBe('9 天前')
  })

  it('marks macro data as stale once it is older than 24 hours', () => {
    const state = resolveStaleBadgeResourceState({
      resource: 'macro',
      updatedAt: '2026-04-23T11:00:00.000Z',
      now: new Date('2026-04-24T12:30:00.000Z'),
    })

    expect(state.status).toBe('stale')
  })

  it('formats timezone-offset timestamps into relative age text', () => {
    const state = resolveStaleBadgeResourceState({
      resource: 'fundamentals',
      updatedAt: '2026-04-23T16:00:00.000+08:00',
      now: new Date('2026-04-24T12:30:00.000Z'),
    })

    expect(state.status).toBe('fresh')
    expect(state.text).toBeTruthy()
  })

  it('formats restore timestamps as exact Taipei time instead of relative ago text', () => {
    const text = formatStaleBadgeExactTimestamp('2026-04-24T10:30:00.000Z')

    expect(text).toContain('4/24')
    expect(text).toContain('18:30')
    expect(text).not.toContain('前')
  })

  it('does not render a FUTURE timestamp as "N 天前" — clamps to now (future-not-ago regression)', () => {
    // A future updatedAt (clock skew / scheduled) must not surface as stale "N 天前".
    // diffMs = Math.max(0, now - parsed) clamps to 0 → 剛剛/fresh, never abs "N 天前".
    const state = resolveStaleBadgeResourceState({
      resource: 'targets',
      updatedAt: '2026-05-10T00:00:00.000Z', // 16 days AFTER now
      now: new Date('2026-04-24T12:00:00.000Z'),
    })

    expect(state.status).toBe('fresh')
    expect(state.text).not.toMatch(/天前/)
  })

  it('labels a 47-hour-old timestamp by Taipei calendar days, not rolling 24h floor', () => {
    expect(
      formatStaleBadgeRelativeLabel('2024-05-16T12:30:00+08:00', {
        now: new Date('2024-05-18T11:30:00+08:00'),
      })
    ).toBe('2 天前')
  })

  it('labels a 23-hour cross-midnight timestamp as yesterday on the Taipei calendar', () => {
    expect(
      formatStaleBadgeRelativeLabel('2024-05-17T23:30:00+08:00', {
        now: new Date('2024-05-18T22:30:00+08:00'),
      })
    ).toBe('昨天')
  })
})
