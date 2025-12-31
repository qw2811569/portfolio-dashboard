import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getTimelineBaseDate,
  getTaipeiTimelineNowTime,
  normalizeTimelineEvent,
  parseTimelineDateValue,
  parseTimelineTime,
} from '../../src/lib/newsTimelineHelpers.js'

describe('newsTimelineHelpers · Taipei-anchored timeline (R5 TZ-drift fix)', () => {
  afterEach(() => vi.useRealTimers())

  it('anchors getTimelineBaseDate to the Asia/Taipei calendar day, not browser-local', () => {
    vi.useFakeTimers()
    // UTC 2026-04-26 20:00 = Asia/Taipei 2026-04-27 04:00 — a DIFFERENT calendar day in UTC vs Taipei.
    // In the UTC CI runner the pre-fix code anchored to 04-26 (browser-local midnight); the fix
    // anchors to the Taipei day 04-27. Pinned directly (no formatTaipeiDate on the expected side) so
    // the assertion is not tautological (Qwen R1).
    vi.setSystemTime(new Date('2026-04-26T20:00:00Z'))
    const base = getTimelineBaseDate()
    expect([base.getFullYear(), base.getMonth() + 1, base.getDate()]).toEqual([2026, 4, 27])
  })

  it('a today-in-Taipei event gets dayOffset 0 near the day boundary (not +1)', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-26T20:00:00Z')) // Asia/Taipei 2026-04-27
    const event = normalizeTimelineEvent({ title: '今天事件', date: '2026-04-27' }, 0)
    expect(event).not.toBeNull()
    expect(event.dayOffset).toBe(0)
  })

  it('drops date-less events whose nullable dayOffset used to coerce into today', () => {
    const baseDate = new Date(2026, 7, 2)
    for (const dayOffset of [undefined, null, false, '', [], {}]) {
      expect(
        normalizeTimelineEvent({ title: '不應出現的今天事件', dayOffset }, 0, baseDate)
      ).toBeNull()
    }

    expect(
      normalizeTimelineEvent({ title: '真的今天事件', dayOffset: 0 }, 0, baseDate)
    ).toMatchObject({ title: '真的今天事件', dayOffset: 0 })
  })

  it('getTaipeiTimelineNowTime returns the Asia/Taipei time-of-day, not browser-local (NOW marker / isPast)', () => {
    vi.useFakeTimers()
    // UTC 2026-04-26 20:00 = Asia/Taipei 04:00. Browser-local (UTC CI) would be 20:00; the Taipei
    // clock is 4.0. Comparing a Taipei-morning event.time against a browser-local "now" would wrongly
    // mark it past for a western-timezone user — so this must be Taipei (Codex R1).
    vi.setSystemTime(new Date('2026-04-26T20:00:00Z'))
    expect(getTaipeiTimelineNowTime()).toBeCloseTo(4, 5)
  })

  it('projects explicit UTC timestamps to Taipei time-of-day for timeline time parsing', () => {
    expect(parseTimelineTime({ publishedAt: '2024-05-18T10:30:00Z' })).toBeCloseTo(18.5, 5)
  })

  it('keeps no-timezone timeline strings as literal local market times', () => {
    expect(parseTimelineTime({ date: '2024-05-18 09:00' })).toBeCloseTo(9, 5)
  })

  it('keeps explicit +08:00 timestamps at the same Taipei clock time', () => {
    expect(parseTimelineTime({ publishedAt: '2024-05-18T09:00:00+08:00' })).toBeCloseTo(9, 5)
  })

  it('still treats date-only timeline values as unknown time', () => {
    expect(parseTimelineTime({ date: '2024-05-18' })).toBeNull()
  })

  it('places explicit UTC timeline dates on the Taipei calendar day and clock', () => {
    const parsed = parseTimelineDateValue('2024-05-18T17:30:00Z')
    expect(parsed).toBeInstanceOf(Date)
    expect([
      parsed?.getFullYear(),
      parsed ? parsed.getMonth() + 1 : null,
      parsed?.getDate(),
      parsed?.getHours(),
      parsed?.getMinutes(),
    ]).toEqual([2024, 5, 19, 1, 30])
  })
})
