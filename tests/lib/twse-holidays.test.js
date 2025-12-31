import { describe, it, expect, vi } from 'vitest'
import {
  TAIWAN_MARKET_HOLIDAYS,
  isMarketHoliday,
  HOLIDAY_CALENDAR_COVERED_THROUGH,
  isHolidayCalendarStale,
} from '../../src/lib/twse-holidays.js'

describe('twse-holidays', () => {
  it('isMarketHoliday matches the hardcoded set', () => {
    expect(isMarketHoliday('2026-01-01')).toBe(true)
    expect(isMarketHoliday('2027-12-31')).toBe(true) // make-up for Sat 2028-01-01
    expect(isMarketHoliday('2026-06-17')).toBe(false) // a regular trading day
    expect(isMarketHoliday('')).toBe(false)
  })

  // ROOT-C drift guard: HOLIDAY_CALENDAR_COVERED_THROUGH must track the calendar's
  // last year. If someone adds 2028 dates but forgets to bump the constant (or
  // vice-versa), this fails — so the staleness gate can never point at the wrong
  // coverage year and silently mis-report.
  it('HOLIDAY_CALENDAR_COVERED_THROUGH is the year-end of the latest holiday year', () => {
    const years = [...TAIWAN_MARKET_HOLIDAYS].map((key) => Number(key.slice(0, 4)))
    const latestYear = Math.max(...years)
    expect(HOLIDAY_CALENDAR_COVERED_THROUGH).toBe(`${latestYear}-12-31`)
  })

  describe('isHolidayCalendarStale — alerts before the calendar runs out', () => {
    it('is NOT stale well before the coverage end (>60 days out)', () => {
      expect(isHolidayCalendarStale('2026-12-01')).toBe(false)
      expect(isHolidayCalendarStale('2027-06-21')).toBe(false)
      expect(isHolidayCalendarStale('2027-10-31')).toBe(false) // 61 days before 12-31
    })

    it('IS stale within 60 days of the coverage end (time to add next year)', () => {
      expect(isHolidayCalendarStale('2027-11-02')).toBe(true) // ~59 days before 12-31
      expect(isHolidayCalendarStale('2027-12-25')).toBe(true)
    })

    it('IS stale past the coverage end (the bomb has fired)', () => {
      expect(isHolidayCalendarStale('2028-01-01')).toBe(true)
      expect(isHolidayCalendarStale('2028-06-01')).toBe(true)
    })

    it('respects a custom warnDays window', () => {
      expect(isHolidayCalendarStale('2027-11-02', 30)).toBe(false) // 59 days out, 30-day window
      expect(isHolidayCalendarStale('2027-12-05', 30)).toBe(true) // 26 days out
    })

    it('returns false for an unparseable reference date (no false alarm)', () => {
      expect(isHolidayCalendarStale('')).toBe(false)
      expect(isHolidayCalendarStale('not-a-date')).toBe(false)
    })
  })
})

describe('server-health holiday-calendar-coverage check (the operational gate)', () => {
  it('passes and does NOT page well before coverage end', async () => {
    const { checkHolidayCalendarCoverage } = await import('../../scripts/server-health-report.mjs')
    const notify = vi.fn()
    const checks = []
    await checkHolidayCalendarCoverage(checks, {
      now: new Date('2027-06-21T00:00:00+08:00'),
      notify,
    })
    const check = checks.find((c) => c.id === 'holiday-calendar-coverage')
    expect(check.status).toBe('pass')
    expect(notify).not.toHaveBeenCalled()
  })

  it('PAGES with P2 ~60 days before the bomb (a warn row alone never pages)', async () => {
    const { checkHolidayCalendarCoverage } = await import('../../scripts/server-health-report.mjs')
    const notify = vi.fn()
    const checks = []
    await checkHolidayCalendarCoverage(checks, {
      now: new Date('2027-12-10T00:00:00+08:00'),
      notify,
    })
    const check = checks.find((c) => c.id === 'holiday-calendar-coverage')
    expect(check.status).toBe('warn') // still within coverage
    expect(notify).toHaveBeenCalledTimes(1)
    const alert = notify.mock.calls[0][0]
    expect(alert.severity).toBe('P2')
    expect(alert.topic).toBe('holiday-calendar-coverage')
    expect(alert.dedupeKey).toContain('warn') // severity in dedupeKey → warn→past not suppressed
  })

  it('PAGES with P1 + fails the report once past coverage (bomb firing)', async () => {
    const { checkHolidayCalendarCoverage } = await import('../../scripts/server-health-report.mjs')
    const notify = vi.fn()
    const checks = []
    await checkHolidayCalendarCoverage(checks, {
      now: new Date('2028-01-15T00:00:00+08:00'),
      notify,
    })
    const check = checks.find((c) => c.id === 'holiday-calendar-coverage')
    expect(check.status).toBe('fail')
    expect(check.severity).toBe('error')
    expect(check.details.pastCoverage).toBe(true)
    expect(notify).toHaveBeenCalledTimes(1)
    const alert = notify.mock.calls[0][0]
    expect(alert.severity).toBe('P1')
    expect(alert.dedupeKey).toContain('past') // distinct dedupe from the warn phase
  })

  it('does not throw if notify rejects (alert failure must not break the health report)', async () => {
    const { checkHolidayCalendarCoverage } = await import('../../scripts/server-health-report.mjs')
    const notify = vi.fn().mockRejectedValue(new Error('alert channel down'))
    const checks = []
    const result = await checkHolidayCalendarCoverage(checks, {
      now: new Date('2028-01-15T00:00:00+08:00'),
      notify,
    })
    expect(result.notified).toBe(false)
    expect(checks.find((c) => c.id === 'holiday-calendar-coverage').status).toBe('fail')
  })
})
