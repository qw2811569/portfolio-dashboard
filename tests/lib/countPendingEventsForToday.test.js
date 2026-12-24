import { describe, expect, it } from 'vitest'
import { todayStorageDate } from '../../src/lib/datetime.js'
import { countPendingEventsForToday } from '../../src/lib/eventUtils.js'

// Audit Phase 4C F10 — Header urgentCount previously counted only holding
// alerts; users with pending events but no holding alerts saw "0". Combined
// count must sum both, and unparseable rawDate must not be silently treated
// as today (formatDateToStorageDate fallback trap).
describe('lib/eventUtils · countPendingEventsForToday', () => {
  it('counts pending events whose eventDate matches today (Taipei)', () => {
    const today = todayStorageDate()
    expect(
      countPendingEventsForToday([
        { status: 'pending', eventDate: today },
        { status: 'pending', eventDate: today },
        { status: 'tracking', eventDate: today },
        { status: 'pending', eventDate: '2020-01-01' },
      ])
    ).toBe(2)
  })

  it('returns 0 when newsEvents is empty / null / non-array', () => {
    expect(countPendingEventsForToday([])).toBe(0)
    expect(countPendingEventsForToday(null)).toBe(0)
    expect(countPendingEventsForToday(undefined)).toBe(0)
  })

  it('falls back to date/trackingStart when eventDate missing', () => {
    const today = todayStorageDate()
    expect(
      countPendingEventsForToday([
        { status: 'pending', date: today },
        { status: 'pending', trackingStart: today },
      ])
    ).toBe(2)
  })

  it('does NOT silently treat unparseable rawDate as today', () => {
    expect(
      countPendingEventsForToday([
        { status: 'pending', eventDate: 'not-a-date' },
        { status: 'pending', eventDate: '' },
        { status: 'pending', eventDate: null },
      ])
    ).toBe(0)
  })

  it('does NOT count eventDate: 0 as today (Unix epoch trap)', () => {
    expect(countPendingEventsForToday([{ status: 'pending', eventDate: 0 }])).toBe(0)
  })

  it('does NOT count a stale past pending event as today', () => {
    expect(
      countPendingEventsForToday([
        { status: 'pending', eventDate: '2020-01-01' },
        { status: 'pending', eventDate: '1999-12-31' },
      ])
    ).toBe(0)
  })

  it('rejects calendar-invalid ISO dates (Feb 31 must not silently roll to Mar 3)', () => {
    expect(
      countPendingEventsForToday([{ status: 'pending', eventDate: '2026-02-31' }], '2026-03-03')
    ).toBe(0)
    expect(
      countPendingEventsForToday([{ status: 'pending', eventDate: '2026-13-01' }], '2027-01-01')
    ).toBe(0)
  })

  it('compares YYYY-MM-DD as a calendar day, not a local-midnight instant (TZ-east safety)', () => {
    expect(
      countPendingEventsForToday([{ status: 'pending', eventDate: '2026-05-22' }], '2026-05-22')
    ).toBe(1)
    expect(
      countPendingEventsForToday([{ status: 'pending', eventDate: '2026-05-21' }], '2026-05-22')
    ).toBe(0)
  })

  it('accepts YYYY/MM/DD slash format for calendar-day match', () => {
    expect(
      countPendingEventsForToday([{ status: 'pending', eventDate: '2026/5/22' }], '2026-05-22')
    ).toBe(1)
  })

  it('excludes news items (recordType === "news") from pending event counts', () => {
    expect(
      countPendingEventsForToday(
        [
          { status: 'pending', recordType: 'news', eventDate: '2026-12-24' },
          { status: 'pending', recordType: 'news', eventDate: '2026-12-24' },
          { status: 'pending', recordType: 'news', eventDate: '2026-12-24' },
          { status: 'pending', recordType: 'event', eventDate: '2026-12-24' },
        ],
        '2026-12-24'
      )
    ).toBe(1)
  })
})
