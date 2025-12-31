import { describe, expect, it } from 'vitest'
import { resolveRuntimeDailyReportOutcome } from '../../src/lib/dailyReportRuntimeSelection.js'
import { GOOD_DAILY_REPORT_2026_05_12 } from '../fixtures/dailyReports.js'
const record = (value) => ({
  portfolioId: 'a',
  requestId: 9,
  baseRevision: 4,
  selected: { status: 'confirmed', value, requestId: 7, baseRevision: 3, dataVersion: 2 },
  latestAttempt: { status: 'failed' },
})
describe('typed daily report outcome', () => {
  it('missing/failed/loading history is not zero history', () => {
    expect(
      resolveRuntimeDailyReportOutcome({ portfolioId: 'a', latestAttempt: { status: 'failed' } })
    ).toMatchObject({
      status: 'failed',
      emptyReason: 'history-unconfirmed',
      hasHistory: null,
      data: null,
    })
    expect(resolveRuntimeDailyReportOutcome({ latestAttempt: { status: 'loading' } }).status).toBe(
      'loading'
    )
  })
  it('true empty differs from existing but inapplicable history', () => {
    expect(resolveRuntimeDailyReportOutcome(record([]))).toMatchObject({
      status: 'confirmed',
      hasHistory: false,
      emptyReason: 'no-history',
    })
    expect(resolveRuntimeDailyReportOutcome(record([{ diagnostic: true }]))).toMatchObject({
      status: 'confirmed',
      hasHistory: true,
      emptyReason: 'no-applicable-history',
    })
  })
  it('retained selection keeps its identity and conveys failed refresh separately', () => {
    expect(resolveRuntimeDailyReportOutcome(record([GOOD_DAILY_REPORT_2026_05_12]))).toMatchObject({
      portfolioId: 'a',
      requestId: 7,
      baseRevision: 3,
      dataVersion: 2,
      hasHistory: true,
      latestAttempt: { status: 'failed' },
    })
  })
  it('period mismatch/stale-report cannot become no-history or fabricated current report', () => {
    expect(
      resolveRuntimeDailyReportOutcome(record([GOOD_DAILY_REPORT_2026_05_12]), { period: 'weekly' })
    ).toMatchObject({ data: null, hasHistory: true, emptyReason: 'period-mismatch' })
    expect(
      resolveRuntimeDailyReportOutcome(
        record([{ ...GOOD_DAILY_REPORT_2026_05_12, changes: [{ code: '2330', todayPnl: 1 }] }]),
        { serverToday: '2026-05-15', requireRowTodayPnl: true }
      )
    ).toMatchObject({ data: null, hasHistory: true, emptyReason: 'stale-report' })
    expect(
      resolveRuntimeDailyReportOutcome(record([]), { dailyReport: GOOD_DAILY_REPORT_2026_05_12 })
    ).toMatchObject({ data: null, emptyReason: 'no-history' })
  })
})
