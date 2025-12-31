import { describe, it, expect, vi } from 'vitest'
import {
  formatTaipeiClockHHMM,
  formatTaipeiMonthDayClock,
  formatTaipeiDate,
  getTaipeiClock,
  normalizeClockHour,
  isMarketDateForClock,
  parseStoredDate,
  todayStorageDate,
  canRunPostClosePriceSync,
  storageDateDaysAgo,
  storageDateYearsAgo,
  calendarDaysBetween,
  matchesTaipeiCalendarDay,
} from '../../src/lib/datetime.js'

// ROOT-C: the canonical "N days/years ago" storage date must be Asia/Taipei-anchored.
// The bug it replaces (`new Date(); setDate; toISOString().slice`) drifted a day in
// the 00:00-08:00 Taipei window (UTC is 8h behind). We pass a fixed `now` at UTC
// 17:00 = Taipei next-day 01:00 to lock that exact window.
describe('lib/datetime.js · storageDateDaysAgo / storageDateYearsAgo (ROOT-C)', () => {
  // 2026-06-21T17:00Z === 2026-06-22 01:00 Asia/Taipei (the trap window)
  const earlyMorning = new Date('2026-06-21T17:00:00Z')

  it('storageDateDaysAgo(0) returns Taipei today, NOT the UTC day', () => {
    expect(formatTaipeiDate(earlyMorning)).toBe('2026-06-22') // sanity: Taipei is next day
    expect(storageDateDaysAgo(0, earlyMorning)).toBe('2026-06-22') // not the UTC 2026-06-21
  })

  it('subtracts whole days from the Taipei calendar date', () => {
    expect(storageDateDaysAgo(30, earlyMorning)).toBe('2026-05-23')
    expect(storageDateDaysAgo(1, earlyMorning)).toBe('2026-06-21')
  })

  it('crosses month/year boundaries correctly', () => {
    const taipeiNewYear = new Date('2025-12-31T16:30:00Z') // 2026-01-01 00:30 Taipei
    expect(formatTaipeiDate(taipeiNewYear)).toBe('2026-01-01')
    expect(storageDateDaysAgo(1, taipeiNewYear)).toBe('2025-12-31')
    expect(storageDateYearsAgo(5, taipeiNewYear)).toBe('2021-01-01')
  })

  it('handles a leap day with JS overflow semantics (Feb-29 minus a year → Mar-01)', () => {
    const taipeiLeapDay = new Date('2024-02-28T16:30:00Z') // 2024-02-29 00:30 Taipei
    expect(formatTaipeiDate(taipeiLeapDay)).toBe('2024-02-29')
    expect(storageDateDaysAgo(1, taipeiLeapDay)).toBe('2024-02-28')
    // 2023 has no Feb-29 → Date.UTC overflows to Mar-01, matching setFullYear intent.
    expect(storageDateYearsAgo(1, taipeiLeapDay)).toBe('2023-03-01')
  })

  it('treats null/NaN as 0 (today), never NaN-N', () => {
    expect(storageDateDaysAgo(null, earlyMorning)).toBe('2026-06-22')
    expect(storageDateDaysAgo(undefined, earlyMorning)).toBe('2026-06-22')
    expect(storageDateYearsAgo('not-a-number', earlyMorning)).toBe('2026-06-22')
  })
})

describe('lib/datetime.js', () => {
  describe('todayStorageDate', () => {
    it('應該返回今天的日期字串', () => {
      const today = todayStorageDate()
      expect(today).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    })
  })

  describe('parseStoredDate', () => {
    it('應該解析有效的日期字串', () => {
      const date = parseStoredDate('2026-03-27')
      expect(date).toBeInstanceOf(Date)
      expect(date.getFullYear()).toBe(2026)
      expect(date.getMonth() + 1).toBe(3)
      expect(date.getDate()).toBe(27)
    })

    it('應該返回 null 如果無效輸入', () => {
      expect(parseStoredDate(null)).toBe(null)
      expect(parseStoredDate('')).toBe(null)
      expect(parseStoredDate('invalid')).toBe(null)
    })
  })

  describe('getTaipeiClock', () => {
    it('應該返回台北時間資訊', () => {
      const clock = getTaipeiClock(new Date('2026-03-27T10:30:00+08:00'))
      expect(clock).toHaveProperty('marketDate')
      expect(clock).toHaveProperty('hour')
      expect(clock).toHaveProperty('minute')
      expect(clock).toHaveProperty('isWeekend')
    })

    it('SWEEP-45e: folds an h24 ICU midnight "24" hour to 0 (not minutes=1447)', () => {
      // The VM (Node 20, hourCycle h24) returns hour part "24" at Taipei 00:xx under
      // hour12:false; raw Number("24") is 24 → minutes 1447 → canRunPostClosePriceSync
      // and every cron/sync gate keyed off clock.minutes corrupts. Local macOS/Node 24
      // is h23 ("00"), so simulate the VM's ICU by stubbing formatToParts.
      const h24Midnight = [
        { type: 'year', value: '2026' },
        { type: 'literal', value: '/' },
        { type: 'month', value: '07' },
        { type: 'day', value: '10' },
        { type: 'hour', value: '24' }, // <- h24 midnight representation
        { type: 'minute', value: '07' },
        { type: 'weekday', value: 'Fri' },
      ]
      const spy = vi
        .spyOn(Intl.DateTimeFormat.prototype, 'formatToParts')
        .mockReturnValue(h24Midnight)
      try {
        const clock = getTaipeiClock(new Date('2026-07-09T16:07:00.000Z'))
        expect(clock.hour).toBe(0) // fail-on-old: raw Number("24") would be 24
        expect(clock.minute).toBe(7)
        expect(clock.minutes).toBe(7) // NOT 1447
        // Codex 45e review: the date part is unaffected by h24 — must stay correct.
        expect(clock.marketDate).toBe('2026-07-10')
        expect(clock.weekday).toBe('Fri')
        expect(clock.isWeekend).toBe(false)
      } finally {
        spy.mockRestore()
      }
    })
  })

  describe('normalizeClockHour (SWEEP-45e · h24 midnight numeric fold)', () => {
    it('folds 24 → 0 and passes 0-23 through', () => {
      expect(normalizeClockHour('24')).toBe(0)
      expect(normalizeClockHour('00')).toBe(0)
      expect(normalizeClockHour('23')).toBe(23)
      expect(normalizeClockHour('09')).toBe(9)
      expect(normalizeClockHour(24)).toBe(0)
      expect(normalizeClockHour(13)).toBe(13)
    })

    it('treats empty/NaN/missing as 0 (preserves the old || 0 fallback)', () => {
      expect(normalizeClockHour('')).toBe(0)
      expect(normalizeClockHour(undefined)).toBe(0)
      expect(normalizeClockHour(null)).toBe(0)
      expect(normalizeClockHour('abc')).toBe(0)
    })
  })

  describe('formatTaipeiClockHHMM (SWEEP-42 · canonical 24-hour display clock)', () => {
    // Single-point coverage for the 6 display stamps that used to hand-roll the zh-TW options and
    // could forget hour12:false (Header price-sync/last-update, buildDailyReport, createReviewRecordedAt,
    // useDailyAnalysisWorkflow stream preview, buildTradeLogEntries fallback). Each callsite now routes
    // through this helper, so this test is the shared regression tooth for all of them.
    it('renders a PM instant as 24-hour HH:MM (13:30), never 12-hour 下午01:30', () => {
      const stamp = formatTaipeiClockHHMM(new Date('2026-07-04T05:30:00.000Z')) // 13:30 Taipei
      expect(stamp).toBe('13:30')
      expect(stamp).not.toMatch(/上午|下午/)
    })

    it('zero-pads a single-digit morning hour (09:05)', () => {
      expect(formatTaipeiClockHHMM(new Date('2026-07-04T01:05:00.000Z'))).toBe('09:05')
    })

    it('renders Taipei midnight as 00:00 (24-hour), not 24:00 or browser-local', () => {
      // 2026-07-03T16:00:00Z = Asia/Taipei 00:00 next day. Under a UTC runner a browser-local clock
      // would read 16:00 — this is pinned to Taipei via getTaipeiClock.
      expect(formatTaipeiClockHHMM(new Date('2026-07-03T16:00:00.000Z'))).toBe('00:00')
    })

    it('is viewer-timezone independent (same HH:MM under TZ=America/New_York)', () => {
      vi.stubEnv('TZ', 'America/New_York')
      try {
        expect(formatTaipeiClockHHMM(new Date('2026-07-04T05:30:00.000Z'))).toBe('13:30')
      } finally {
        vi.unstubAllEnvs()
      }
    })
  })

  describe('formatTaipeiMonthDayClock (SWEEP-45 · canonical M/D HH:MM stamp)', () => {
    it('renders a Taipei midnight upload as 00:07, never the CI/VM h24 "24:07"', () => {
      // 2026-06-14T16:07:00Z = Asia/Taipei 2026-06-15 00:07 — the exact case that rendered "24:07"
      // on the VM via a raw toLocaleString(hour12:false).
      const stamp = formatTaipeiMonthDayClock(new Date('2026-06-14T16:07:00.000Z'), {
        padDate: true,
      })
      expect(stamp).toBe('06/15 00:07')
      expect(stamp).not.toContain('24:')
    })

    it('padDate:false drops the leading zeros (dashboard snapshot style)', () => {
      // 2026-06-05T01:30:00Z = 09:30 Taipei on 6/5
      expect(formatTaipeiMonthDayClock(new Date('2026-06-05T01:30:00.000Z'))).toBe('6/5 09:30')
    })

    it('preserves the trade-card format (06/14 09:00) and is viewer-TZ independent', () => {
      vi.stubEnv('TZ', 'America/New_York')
      try {
        expect(formatTaipeiMonthDayClock('2026-06-14T01:00:00.000Z', { padDate: true })).toBe(
          '06/14 09:00'
        )
      } finally {
        vi.unstubAllEnvs()
      }
    })

    it('returns empty string for an invalid date', () => {
      expect(formatTaipeiMonthDayClock('not-a-date')).toBe('')
      expect(formatTaipeiMonthDayClock(null)).toBe('')
    })
  })

  describe('canRunPostClosePriceSync', () => {
    it('應該返回正確的同步狀態', () => {
      // 測試非交易日（週末）
      const weekend = new Date('2026-03-28T15:00:00+08:00') // 星期六
      const result = canRunPostClosePriceSync(weekend)
      expect(result.allowed).toBe(false)
      expect(result.reason).toBe('market-closed')
    })
  })

  // Audit Phase 1 R1 (Codex B6 / Qwen B1) — formatTaipeiDate / todayStorageDate
  // must anchor on Asia/Taipei calendar, NOT UTC. The original
  // `new Date().toISOString().slice(0, 10)` returned yesterday's date
  // during the 00:00–08:00 Taipei window (UTC 16:00–24:00 prior day).
  describe('Audit Phase 1 R1 — Asia/Taipei timezone anchoring', () => {
    it('formatTaipeiDate returns the Taipei calendar date at the UTC→TPE boundary (00:30 TPE)', () => {
      // 2026-05-20T16:30:00Z is 2026-05-21T00:30:00+08:00.
      // UTC slice would return "2026-05-20"; Taipei must return "2026-05-21".
      const trickyMoment = new Date('2026-05-20T16:30:00Z')
      expect(formatTaipeiDate(trickyMoment)).toBe('2026-05-21')
    })

    it('formatTaipeiDate returns the same calendar date for a noon Taipei moment', () => {
      // 2026-05-21T04:00:00Z is 2026-05-21T12:00:00+08:00.
      const noonTpe = new Date('2026-05-21T04:00:00Z')
      expect(formatTaipeiDate(noonTpe)).toBe('2026-05-21')
    })

    it('formatTaipeiDate handles UTC late evening that is next-day Taipei (23:30 UTC = 07:30 TPE next day)', () => {
      // 2026-05-20T23:30:00Z is 2026-05-21T07:30:00+08:00.
      const lateNightUtc = new Date('2026-05-20T23:30:00Z')
      expect(formatTaipeiDate(lateNightUtc)).toBe('2026-05-21')
    })

    it('formatTaipeiDate defaults to current time when called without arg', () => {
      const result = formatTaipeiDate()
      expect(result).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    })

    it('formatTaipeiDate falls back to current time for invalid Date input', () => {
      const result = formatTaipeiDate(new Date('not-a-date'))
      expect(result).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    })

    it('todayStorageDate now uses formatTaipeiDate (returns Taipei calendar date)', () => {
      // todayStorageDate is now a thin wrapper around formatTaipeiDate.
      // Verify it does NOT return the UTC `toISOString().slice(0, 10)`
      // when the host clock is in a pre-Taipei timezone.
      const result = todayStorageDate()
      const formatted = formatTaipeiDate(new Date())
      expect(result).toBe(formatted)
    })
  })

  describe('isMarketDateForClock', () => {
    const clock = { marketDate: '2026-06-18' } // dashed, as getTaipeiClock produces

    it('matches the compact TWSE item.d (20260618) against the dashed clock date', () => {
      // The real latent bug: persisted marketPriceSync.marketDate is compact.
      expect(isMarketDateForClock('20260618', clock)).toBe(true)
    })

    it('matches an already-dashed marketDate', () => {
      expect(isMarketDateForClock('2026-06-18', clock)).toBe(true)
    })

    it('returns false for a different trading day (compact or dashed)', () => {
      expect(isMarketDateForClock('20260617', clock)).toBe(false)
      expect(isMarketDateForClock('2026-06-17', clock)).toBe(false)
    })

    it('returns false for null / empty / unparseable marketDate or clock', () => {
      expect(isMarketDateForClock(null, clock)).toBe(false)
      expect(isMarketDateForClock('', clock)).toBe(false)
      expect(isMarketDateForClock('not-a-date', clock)).toBe(false)
      expect(isMarketDateForClock('20260618', null)).toBe(false)
      expect(isMarketDateForClock('20260618', {})).toBe(false)
    })
  })

  // date-compare-consistency (2026-06-27) — calendarDaysBetween must be DST-immune, Taipei-anchored,
  // and identical for slash vs dash input. Replaces the per-file raw-ms daysBetween that floored
  // off-by-one across a spring-forward and drifted a market date for non-Taipei viewers.
  describe('calendarDaysBetween', () => {
    it('counts whole calendar days, signed (to - from)', () => {
      expect(calendarDaysBetween('2025-01-02', '2026-05-17')).toBe(500)
      expect(calendarDaysBetween('2026-05-17', '2025-01-02')).toBe(-500)
      expect(calendarDaysBetween('2026/04/27', '2026/04/27')).toBe(0)
    })

    it('is identical for slash and dash input (same Taipei market day)', () => {
      expect(calendarDaysBetween('2026/04/27', '2026/05/04')).toBe(7)
      expect(calendarDaysBetween('2026-04-27', '2026-05-04')).toBe(7)
    })

    it('is DST-immune — a spring-forward day is still 1 calendar day', () => {
      // 2026-03-08 → 2026-03-09 straddles US spring-forward; a raw-ms floor would return 0.
      expect(calendarDaysBetween('2026-03-08', '2026-03-09')).toBe(1)
    })

    it('takes the Asia/Taipei calendar day of a Date input (UTC midnight → same Taipei day)', () => {
      // new Date('2026-05-17') is UTC midnight = Taipei 2026-05-17 08:00 → Taipei day 5/17.
      expect(calendarDaysBetween(new Date('2026-05-17'), '2026-05-17')).toBe(0)
      expect(calendarDaysBetween('2025-01-02', new Date('2026-05-17'))).toBe(500)
    })

    it('returns null for unparseable input', () => {
      expect(calendarDaysBetween('', '2026-05-17')).toBe(null)
      expect(calendarDaysBetween('not-a-date', '2026-05-17')).toBe(null)
      expect(calendarDaysBetween(new Date('invalid'), '2026-05-17')).toBe(null)
    })

    it('returns null for out-of-range month/day (no Date.UTC overflow)', () => {
      // Coarse guard (m 1-12, d 1-31) — blocks the egregious overflow; exact month length is
      // unnecessary since callers feed canonical market dates (Codex R1 non-blocking note).
      expect(calendarDaysBetween('2026-13-01', '2026-01-01')).toBe(null) // month 13
      expect(calendarDaysBetween('2026-01-32', '2026-01-01')).toBe(null) // day 32
    })

    it('string market dates are viewer-zone-independent (Codex R1: feed strings, not pre-made Dates)', () => {
      // A date-only market string must read its Y/M/D directly. Pre-converting it to a Date first
      // (new Date('2026/05/17') = viewer-local midnight) would roll the Taipei day back east of Taipei
      // (Asia/Tokyo), so callers pass the STRING. Proven here by forcing a non-Taipei viewer zone.
      vi.stubEnv('TZ', 'Asia/Tokyo')
      try {
        expect(calendarDaysBetween('2026/05/17', '2026/05/24')).toBe(7)
        expect(calendarDaysBetween('2025-01-02', '2026-05-17')).toBe(500)
      } finally {
        vi.unstubAllEnvs()
      }
    })
  })
})

describe('matchesTaipeiCalendarDay · slash/dash today symmetry (SWEEP-11 #17)', () => {
  it('normalizes a slash-format today so it matches a dash-format value (and vice versa)', () => {
    // Regression: today was compared byte-exact, so a slash today never matched a dashed value.
    expect(matchesTaipeiCalendarDay('2026-03-29', '2026/03/29')).toBe(true)
    expect(matchesTaipeiCalendarDay('2026/03/29', '2026-03-29')).toBe(true)
    expect(matchesTaipeiCalendarDay('2026-03-29', '2026-03-29')).toBe(true)
    expect(matchesTaipeiCalendarDay('2026/03/29', '2026/03/29')).toBe(true)
    expect(matchesTaipeiCalendarDay('2026-03-28', '2026/03/29')).toBe(false)
  })
})
