import { describe, expect, it } from 'vitest'
import { getTaipeiClock } from '../../src/lib/datetime.js'
import {
  resolveLastClosedTradingDay,
  resolveRuntimeDailyReport,
} from '../../src/lib/dailyReportRuntimeSelection.js'
import {
  BAD_DAILY_REPORT_2026_05_13,
  GOOD_DAILY_REPORT_2026_05_12,
} from '../fixtures/dailyReports.js'

describe('lib/dailyReportRuntimeSelection.js', () => {
  it('prefers newer usable history over stale usable current (regression: prod stuck on 2026/04/15)', () => {
    const staleCurrent = {
      marketDate: '2026-04-15',
      analysisStatus: 'partial',
      aiInsight: 'stale summary insight',
      stockSignalMeta: { contractEnabled: true, validCount: 0 },
    }
    const freshHistory = [
      {
        marketDate: '2026-05-15',
        analysisStatus: 'succeeded',
        aiInsight: 'fresh full insight',
        stockSignalMeta: { contractEnabled: true, validCount: 20 },
      },
    ]

    const result = resolveRuntimeDailyReport({
      dailyReport: staleCurrent,
      history: freshHistory,
    })

    expect(result?.marketDate).toBe('2026-05-15')
    expect(result?.aiInsight).toContain('fresh')
  })

  it('returns current when there is no history (degraded but no crash)', () => {
    const current = {
      marketDate: '2026-04-15',
      analysisStatus: 'partial',
      aiInsight: 'only available',
      stockSignalMeta: { contractEnabled: true, validCount: 0 },
    }

    const result = resolveRuntimeDailyReport({ dailyReport: current, history: [] })

    expect(result?.marketDate).toBe('2026-04-15')
  })

  it('keeps same-day confirmed override intact', () => {
    const preliminaryCurrent = {
      id: 200,
      marketDate: '2026-05-15',
      analysisStage: 't0-preliminary',
      analysisStatus: 'succeeded',
      aiInsight: 'preliminary current insight',
      stockSignalMeta: { contractEnabled: true, validCount: 20 },
    }
    const confirmedHistory = {
      id: 100,
      marketDate: '2026-05-15',
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      aiInsight: 'confirmed history insight',
      stockSignalMeta: { contractEnabled: true, validCount: 20 },
    }

    const result = resolveRuntimeDailyReport({
      dailyReport: preliminaryCurrent,
      history: [confirmedHistory],
    })

    expect(result?.analysisStage).toBe('t1-confirmed')
    expect(result?.aiInsight).toContain('confirmed')
  })

  it('does not return stale same-day confirmed when newer cross-day usable history exists', () => {
    const stalePreliminary = {
      id: 1,
      marketDate: '2026-04-15',
      analysisStage: 't0-preliminary',
      analysisStatus: 'partial',
      aiInsight: 'old preliminary',
      stockSignalMeta: { contractEnabled: true, validCount: 0 },
    }
    const staleConfirmed = {
      id: 2,
      marketDate: '2026-04-15',
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      aiInsight: 'old confirmed',
      stockSignalMeta: { contractEnabled: true, validCount: 20 },
    }
    const freshFull = {
      id: 3,
      marketDate: '2026-05-15',
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      aiInsight: 'fresh confirmed',
      stockSignalMeta: { contractEnabled: true, validCount: 20 },
    }

    const result = resolveRuntimeDailyReport({
      dailyReport: stalePreliminary,
      history: [staleConfirmed, freshFull],
    })

    expect(result?.id).toBe(3)
    expect(result?.marketDate).toBe('2026-05-15')
    expect(result?.aiInsight).toContain('fresh')
  })

  it('replaces a failed local report with the latest full usable history report', () => {
    expect(
      resolveRuntimeDailyReport({
        dailyReport: BAD_DAILY_REPORT_2026_05_13,
        history: [BAD_DAILY_REPORT_2026_05_13, GOOD_DAILY_REPORT_2026_05_12],
        normalizeDailyReportEntry: (value) => value,
      })
    ).toMatchObject({
      id: GOOD_DAILY_REPORT_2026_05_12.id,
      canonical: true,
      usable: true,
    })
  })

  it('does not select diagnostic current or history reports by default', () => {
    const diagnosticCurrent = {
      id: 'diagnostic-current',
      marketDate: '2026-05-16',
      _diagnosticOnly: true,
      analysisStatus: 'succeeded',
      aiInsight: 'newer diagnostic current',
      stockSignalMeta: { contractEnabled: true, validCount: 1, source: 'ai-stock-signals' },
      stockBreakdownRows: [{ code: '2330', signal: '穩 · 按計畫檢查', rowKind: 'ai' }],
    }
    const diagnosticHistory = {
      ...diagnosticCurrent,
      id: 'diagnostic-history',
      marketDate: '2026-05-15',
      aiInsight: 'diagnostic history',
    }
    const usableHistory = {
      id: 'usable-history',
      marketDate: '2026-05-14',
      analysisStatus: 'succeeded',
      aiInsight: 'usable history',
      stockSignalMeta: { contractEnabled: true, validCount: 1, source: 'ai-stock-signals' },
      stockBreakdownRows: [{ code: '2330', signal: '穩 · 按計畫檢查', rowKind: 'ai' }],
    }

    const result = resolveRuntimeDailyReport({
      dailyReport: diagnosticCurrent,
      history: [diagnosticHistory, usableHistory],
      normalizeDailyReportEntry: (value) => value,
    })

    expect(result?.id).toBe('usable-history')
  })

  it('uses latest DATA_ONLY history for runtime data when the head report failed', () => {
    const failedHead = {
      id: 10,
      marketDate: '2026-05-15',
      analysisStatus: 'failed',
      aiInsight: null,
      aiError: { message: 'AI failed' },
      stockSignalMeta: { contractEnabled: true, validCount: 0 },
    }
    const dataOnlyBackup = {
      id: 9,
      marketDate: '2026-05-14',
      analysisStatus: 'succeeded',
      aiInsight: null,
      stockSignalMeta: { contractEnabled: true, validCount: 5 },
    }

    const result = resolveRuntimeDailyReport({
      dailyReport: failedHead,
      history: [dataOnlyBackup],
    })

    expect(result).toMatchObject({
      id: 9,
      marketDate: '2026-05-14',
      usableTier: 'data-only',
      usable: true,
    })
  })

  it('prefers SUMMARY history over DATA_ONLY history when both have the same date', () => {
    const failedHead = {
      id: 30,
      marketDate: '2026-05-15',
      analysisStatus: 'failed',
      aiInsight: null,
      aiError: { message: 'AI failed' },
    }
    const dataOnlyHistory = {
      id: 31,
      marketDate: '2026-05-14',
      analysisStatus: 'succeeded',
      aiInsight: null,
      stockSignalMeta: { contractEnabled: true, validCount: 5 },
    }
    const summaryHistory = {
      id: 32,
      marketDate: '2026-05-14',
      analysisStatus: 'partial',
      aiInsight: 'summary backup',
      stockSignalMeta: { contractEnabled: true, validCount: 0 },
    }

    const result = resolveRuntimeDailyReport({
      dailyReport: failedHead,
      history: [dataOnlyHistory, summaryHistory],
    })

    expect(result).toMatchObject({
      id: 32,
      marketDate: '2026-05-14',
      usableTier: 'summary',
    })
    expect(result?.aiInsight).toContain('summary')
  })

  // Audit Phase 2B C2 — `pending` / `running` today reports must not
  // silently fall back to yesterday's succeeded report. Previously the
  // data-only filter dropped the in-flight today report and the UI
  // surfaced yesterday's full report, hiding the fact that today's
  // analysis was still in progress.
  it('anchors to today when current report is pending (does not fall back to yesterday)', () => {
    const todayPending = {
      id: 42,
      marketDate: '2026-05-15',
      analysisStatus: 'pending',
      aiInsight: null,
      stockSignalMeta: { contractEnabled: true, validCount: 0 },
    }
    const yesterdaySucceeded = {
      id: 41,
      marketDate: '2026-05-14',
      analysisStatus: 'succeeded',
      aiInsight: '昨日完整摘要',
      stockSignalMeta: {
        contractEnabled: true,
        validCount: 5,
        source: 'ai-stock-signals',
      },
    }

    const result = resolveRuntimeDailyReport({
      dailyReport: todayPending,
      history: [yesterdaySucceeded],
      normalizeDailyReportEntry: (value) => value,
    })

    expect(result?.id).toBe(42)
    expect(result?.marketDate).toBe('2026-05-15')
    expect(result?.analysisStatus).toBe('pending')
  })

  it('anchors to today when current report is running (does not fall back to yesterday)', () => {
    const todayRunning = {
      id: 50,
      marketDate: '2026-05-15',
      analysisStatus: 'running',
      aiInsight: null,
    }
    const yesterdaySucceeded = {
      id: 49,
      marketDate: '2026-05-14',
      analysisStatus: 'succeeded',
      aiInsight: '昨日完整',
      stockSignalMeta: {
        contractEnabled: true,
        validCount: 5,
        source: 'ai-stock-signals',
      },
    }

    const result = resolveRuntimeDailyReport({
      dailyReport: todayRunning,
      history: [yesterdaySucceeded],
      normalizeDailyReportEntry: (value) => value,
    })

    expect(result?.id).toBe(50)
    expect(result?.analysisStatus).toBe('running')
  })

  it('still falls back to yesterday when today report is FAILED (existing semantics preserved)', () => {
    const todayFailed = {
      id: 60,
      marketDate: '2026-05-15',
      analysisStatus: 'failed',
      aiInsight: null,
      aiError: { message: 'AI failed' },
    }
    const yesterdaySucceeded = {
      id: 59,
      marketDate: '2026-05-14',
      analysisStatus: 'succeeded',
      aiInsight: '昨日完整',
      stockSignalMeta: {
        contractEnabled: true,
        validCount: 5,
        source: 'ai-stock-signals',
      },
    }

    const result = resolveRuntimeDailyReport({
      dailyReport: todayFailed,
      history: [yesterdaySucceeded],
      normalizeDailyReportEntry: (value) => value,
    })

    expect(result?.id).toBe(59)
    expect(result?.marketDate).toBe('2026-05-14')
  })

  it('prefers the newer stage or generatedAt when dailyReport and history share the same id', () => {
    const prelim = {
      id: 501,
      marketDate: '2026-12-23',
      reportFormat: 'fixed',
      fixedMarketNote: { schemaVersion: 1, kind: 'closing', dataDate: '2026-12-23', blocks: [{}] },
      analysisStage: 't0-preliminary',
      analysisStatus: 'partial',
      generatedAt: '2026-12-23T14:35:00.000Z',
    }
    const prelimRefreshed = {
      ...prelim,
      generatedAt: '2026-12-23T14:50:00.000Z',
    }
    const confirmed = {
      ...prelim,
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      generatedAt: '2026-12-23T14:55:00.000Z',
    }

    expect(
      resolveRuntimeDailyReport({
        dailyReport: prelim,
        history: [confirmed],
        normalizeDailyReportEntry: (value) => value,
      })?.analysisStage
    ).toBe('t1-confirmed')
    expect(
      resolveRuntimeDailyReport({
        dailyReport: confirmed,
        history: [prelim],
        normalizeDailyReportEntry: (value) => value,
      })?.analysisStage
    ).toBe('t1-confirmed')
    expect(
      resolveRuntimeDailyReport({
        dailyReport: prelim,
        history: [prelimRefreshed],
        normalizeDailyReportEntry: (value) => value,
      })?.generatedAt
    ).toBe('2026-12-23T14:50:00.000Z')
    expect(
      resolveRuntimeDailyReport({
        dailyReport: prelimRefreshed,
        history: [prelim],
        normalizeDailyReportEntry: (value) => value,
      })?.generatedAt
    ).toBe('2026-12-23T14:50:00.000Z')
  })
})

describe('resolveLastClosedTradingDay', () => {
  const at = (iso) => resolveLastClosedTradingDay(getTaipeiClock(new Date(iso)))

  it('counts a trading day only after its close', () => {
    expect(at('2026-12-23T10:00:00+08:00')).toBe('2026-12-22')
    expect(at('2026-12-23T15:00:00+08:00')).toBe('2026-12-23')
  })

  it('walks back over the weekend', () => {
    expect(at('2026-12-20T15:00:00+08:00')).toBe('2026-12-18')
    expect(at('2026-12-21T08:00:00+08:00')).toBe('2026-12-18')
  })
})
