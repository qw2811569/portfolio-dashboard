import { describe, expect, it, vi } from 'vitest'
import {
  FOMC_ANCHORS_BY_YEAR,
  FOMC_ANCHORS_COVERED_THROUGH,
  isFomcCalendarStale,
  buildEarningsSeasonDeadlines,
  buildFixedCalendarEvents,
  buildFomcEvents,
  buildMarketHolidayEvents,
  findUncoveredHolidayYears,
  isTaiwanNationalHoliday,
  resolveLatestCompletedTradingDayKey,
  resolveNextTaiwanBusinessDay,
} from '../../src/lib/calendarFixedEvents.js'

describe('calendarFixedEvents', () => {
  it('keeps Fed official FOMC policy decision dates for 2025-2027', () => {
    expect(FOMC_ANCHORS_BY_YEAR[2025].map((item) => `${item.month}/${item.day}`)).toEqual([
      '1/29',
      '3/19',
      '5/7',
      '6/18',
      '7/30',
      '9/17',
      '10/29',
      '12/10',
    ])
    expect(FOMC_ANCHORS_BY_YEAR[2026].map((item) => `${item.month}/${item.day}`)).toEqual([
      '1/28',
      '3/18',
      '4/29',
      '6/17',
      '7/29',
      '9/16',
      '10/28',
      '12/9',
    ])
    expect(FOMC_ANCHORS_BY_YEAR[2027].map((item) => `${item.month}/${item.day}`)).toEqual([
      '1/27',
      '3/17',
      '4/28',
      '6/9',
      '7/28',
      '9/15',
      '11/17',
    ])
  })

  it('builds cross-year FOMC and TW earnings season events from a December anchor date', () => {
    const today = new Date('2026-12-20T00:00:00.000Z')

    expect(buildFomcEvents(today, 90)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'fomc-2027-01-27',
          date: '2027-01-27',
          eventType: 'macro',
        }),
      ])
    )

    expect(buildEarningsSeasonDeadlines(today, 180)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'earnings-2027-03-31',
          date: '2027-03-31',
          title: '2026 年報公布截止',
        }),
        expect.objectContaining({
          // 2027-05-15 is a Saturday -> rolls to Monday 2027-05-17
          id: 'earnings-2027-05-17',
          date: '2027-05-17',
          title: '2027 Q1 季報公布截止',
          detail: expect.stringContaining('原定 5/15，遇假日順延至 5/17'),
        }),
      ])
    )

    expect(buildFixedCalendarEvents(today, 180)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'fomc-2027-01-27' }),
        expect.objectContaining({ id: 'earnings-2027-03-31' }),
        expect.objectContaining({ id: 'earnings-2027-05-17' }),
        expect.objectContaining({
          id: 'market-holiday-2026-12-25',
          date: '2026-12-25',
          source: 'market-holidays',
          title: '台股休市｜行憲紀念日',
        }),
        expect.objectContaining({
          id: 'market-holiday-2027-01-01',
          date: '2027-01-01',
          source: 'market-holidays',
          title: '台股休市｜中華民國開國紀念日',
        }),
      ])
    )
  })

  it('emits weekday market holiday and settlement-only events around Lunar New Year 2027', () => {
    const events = buildMarketHolidayEvents('2027-02-01', 14)
    expect(events.map((event) => [event.date, event.title])).toEqual([
      ['2027-02-02', '台股無交易｜僅辦理結算交割'],
      ['2027-02-03', '台股無交易｜僅辦理結算交割'],
      ['2027-02-04', '台股休市｜農曆除夕及春節'],
      ['2027-02-05', '台股休市｜農曆除夕及春節'],
      ['2027-02-08', '台股休市｜農曆除夕及春節'],
      ['2027-02-09', '台股休市｜農曆除夕及春節'],
      ['2027-02-10', '台股休市｜農曆除夕及春節'],
    ])
  })

  it('rolls 2027 H1 and Q3 statutory earnings deadlines off weekends', () => {
    expect(isTaiwanNationalHoliday('2027-01-01')).toBe(true)
    expect(isTaiwanNationalHoliday('2027-02-02')).toBe(false) // settlement-only
    expect(resolveNextTaiwanBusinessDay('2027-01-10')).toBe('2027-01-11')
    expect(resolveNextTaiwanBusinessDay('2027-02-10')).toBe('2027-02-11')
    const h1 = buildEarningsSeasonDeadlines('2027-08-01', 30)
    expect(h1).toEqual([
      expect.objectContaining({
        id: 'earnings-2027-08-16',
        date: '2027-08-16',
        title: '2027 H1 半年報公布截止',
        detail: expect.stringContaining('原定 8/14，遇假日順延至 8/16'),
      }),
    ])
    const q3 = buildEarningsSeasonDeadlines('2027-11-01', 30)
    expect(q3).toEqual([
      expect.objectContaining({
        id: 'earnings-2027-11-15',
        date: '2027-11-15',
        title: '2027 Q3 季報公布截止',
        detail: expect.stringContaining('原定 11/14，遇假日順延至 11/15'),
      }),
    ])
  })

  it('detects uncovered 2028 holiday year and resolves latest completed trading day across holidays', () => {
    expect(findUncoveredHolidayYears('2026-12-23', 45)).toEqual([])
    expect(findUncoveredHolidayYears('2027-12-20', 45)).toEqual([2028])
    // Before 16:30 on a trading day -> previous trading day
    expect(resolveLatestCompletedTradingDayKey('2026-12-23T15:00:00+08:00')).toBe('2026-12-22')
    // After 16:30 on a trading day -> same day
    expect(resolveLatestCompletedTradingDayKey('2026-12-23T17:00:00+08:00')).toBe('2026-12-23')
    // Sunday -> Friday
    expect(resolveLatestCompletedTradingDayKey('2026-12-20T20:00:00+08:00')).toBe('2026-12-18')
    // During 2027 Lunar New Year closure -> last trading day 2027-02-01
    expect(resolveLatestCompletedTradingDayKey('2027-02-10T10:00:00+08:00')).toBe('2027-02-01')
  })

  // Silent-exhaustion drift guard (mirrors twse-holidays.test.js): FOMC_ANCHORS_COVERED_THROUGH
  // must track the last year in FOMC_ANCHORS_BY_YEAR. If someone adds 2028 anchors but forgets to
  // bump the constant (or vice-versa), this fails — so the staleness gate can never point at the
  // wrong coverage year and let FOMC events silently drop unnoticed.
  it('FOMC_ANCHORS_COVERED_THROUGH is the year-end of the latest anchor year', () => {
    const years = Object.keys(FOMC_ANCHORS_BY_YEAR).map(Number)
    const latestYear = Math.max(...years)
    expect(FOMC_ANCHORS_COVERED_THROUGH).toBe(`${latestYear}-12-31`)
  })

  describe('isFomcCalendarStale — alerts before the FOMC schedule runs out', () => {
    it('is NOT stale well before the coverage end (>60 days out)', () => {
      expect(isFomcCalendarStale('2027-06-21')).toBe(false)
      expect(isFomcCalendarStale('2027-10-31')).toBe(false) // 61 days before 12-31
    })

    it('IS stale within 60 days of the coverage end (time to add the next schedule)', () => {
      expect(isFomcCalendarStale('2027-11-01')).toBe(true) // exactly 60 days before 12-31 (inclusive boundary)
      expect(isFomcCalendarStale('2027-11-02')).toBe(true) // ~59 days before 12-31
      expect(isFomcCalendarStale('2027-12-25')).toBe(true)
    })

    it('IS stale past the coverage end (the bomb has fired)', () => {
      expect(isFomcCalendarStale('2028-01-01')).toBe(true)
      expect(isFomcCalendarStale('2028-06-01')).toBe(true)
    })

    it('respects a custom warnDays window', () => {
      expect(isFomcCalendarStale('2027-11-02', 30)).toBe(false) // 59 days out, 30-day window
      expect(isFomcCalendarStale('2027-12-05', 30)).toBe(true) // 26 days out
    })

    it('returns false for malformed input (never crashes the health check)', () => {
      expect(isFomcCalendarStale('')).toBe(false)
      expect(isFomcCalendarStale('not-a-date')).toBe(false)
    })
  })

  // Lock the operational contract of the server-health gate (severity / notify / dedupeKey),
  // mirroring the holiday precedent in tests/lib/twse-holidays.test.js:54-113. Without these,
  // a future change to checkFomcCalendarCoverage's notify payload (topic rename, wrong severity,
  // dropped dedupe-escalation) would ship unnoticed (Codex/Qwen #751 review, obs-1).
  describe('server-health fomc-calendar-coverage check (the operational gate)', () => {
    it('passes and does NOT page well before coverage end', async () => {
      const { checkFomcCalendarCoverage } = await import('../../scripts/server-health-report.mjs')
      const notify = vi.fn()
      const checks = []
      await checkFomcCalendarCoverage(checks, {
        now: new Date('2026-06-21T00:00:00+08:00'),
        notify,
      })
      const check = checks.find((c) => c.id === 'fomc-calendar-coverage')
      expect(check.status).toBe('pass')
      expect(notify).not.toHaveBeenCalled()
    })

    it('PAGES with P2 ~60 days before the bomb (a warn row alone never pages)', async () => {
      const { checkFomcCalendarCoverage } = await import('../../scripts/server-health-report.mjs')
      const notify = vi.fn()
      const checks = []
      await checkFomcCalendarCoverage(checks, {
        now: new Date('2027-11-15T00:00:00+08:00'),
        notify,
      })
      const check = checks.find((c) => c.id === 'fomc-calendar-coverage')
      expect(check.status).toBe('warn') // still within coverage
      expect(notify).toHaveBeenCalledTimes(1)
      const alert = notify.mock.calls[0][0]
      expect(alert.severity).toBe('P2')
      expect(alert.topic).toBe('fomc-calendar-coverage')
      expect(alert.dedupeKey).toContain('warn') // severity in dedupeKey → warn→past not suppressed
    })

    it('PAGES with P1 + fails the report once past coverage (bomb firing)', async () => {
      const { checkFomcCalendarCoverage } = await import('../../scripts/server-health-report.mjs')
      const notify = vi.fn()
      const checks = []
      await checkFomcCalendarCoverage(checks, {
        now: new Date('2028-01-15T00:00:00+08:00'),
        notify,
      })
      const check = checks.find((c) => c.id === 'fomc-calendar-coverage')
      expect(check.status).toBe('fail')
      expect(check.severity).toBe('error')
      expect(check.details.pastCoverage).toBe(true)
      expect(notify).toHaveBeenCalledTimes(1)
      const alert = notify.mock.calls[0][0]
      expect(alert.severity).toBe('P1')
      expect(alert.dedupeKey).toContain('past') // distinct dedupe from the warn phase
    })

    it('does not throw if notify rejects (alert failure must not break the health report)', async () => {
      const { checkFomcCalendarCoverage } = await import('../../scripts/server-health-report.mjs')
      const notify = vi.fn().mockRejectedValue(new Error('alert channel down'))
      const checks = []
      const result = await checkFomcCalendarCoverage(checks, {
        now: new Date('2028-01-15T00:00:00+08:00'),
        notify,
      })
      expect(result.notified).toBe(false)
      expect(checks.find((c) => c.id === 'fomc-calendar-coverage').status).toBe('fail')
    })
  })
})
