import { describe, expect, it } from 'vitest'
import { normalizeAnalysisStatus } from '../../src/lib/analysisStatus.js'
import { buildDailyReport } from '../../src/lib/dailyAnalysisRuntime.js'
import {
  getReportUsableTier,
  isExportableDailyReport,
  isFullUsableDailyReport,
  isSummaryUsableDailyReport,
  isUsableDailyReport,
} from '../../src/lib/dailyReportContract.js'
import {
  normalizeAnalysisHistoryEntries,
  normalizeDailyReportEntry,
} from '../../src/lib/reportUtils.js'
import { normalizeDailyReportEntry as normalizeViaFacade } from '../../src/utils.js'
import { resolveRuntimeDailyReport } from '../../src/lib/dailyReportRuntimeSelection.js'
import { selectDailyReportForSurface } from '../../src/lib/dailyReportSurfaceSelection.js'
import { composeDailyReportRitual } from '../../src/lib/dailyReportComposer.js'
import { isPrintableDailyReport } from '../../src/lib/dailyPrintPayload.js'
import { isRetryEligible } from '../../src/lib/analysisRetry.js'

// Synthetic contract witnesses. Content deliberately looks complete even while
// analysisStatus says it is in flight; empty running fixtures cannot catch the bug.
function reportWith(status, content, finmind) {
  return {
    id: 1,
    date: '2026/11/02',
    marketDate: '2026/11/02',
    analysisStage: 't1-confirmed',
    ...(status === undefined ? {} : { analysisStatus: status }),
    aiInsight: content === 'empty' ? null : 'Synthetic completed-looking summary',
    stockSignalMeta: {
      contractEnabled: true,
      targetCount: content === 'full' ? 1 : 0,
      validCount: content === 'full' ? 1 : 0,
      source: 'ai-stock-signals',
    },
    stockBreakdownRows:
      content === 'full'
        ? [{ code: '2330', rowKind: 'ai', signal: '穩 · 按計畫檢查', aiStatus: 'ok' }]
        : [],
    ...(finmind
      ? {
          finmindConfirmation: { status: 'confirmed', confirmedDatasets: 1 },
          changes: [{ code: '2330', todayPnl: 1 }],
        }
      : {}),
  }
}

// Expected tiers are literal policy, independent of the implementation's enum
// and inference helpers. Order: pending, running, succeeded, failed, absent.
const statuses = ['pending', 'running', 'succeeded', 'failed', undefined]
const matrix = [
  ['empty', false, ['unusable', 'unusable', 'unusable', 'unusable', 'unusable']],
  ['empty', true, ['unusable', 'unusable', 'data-only', 'data-only', 'unusable']],
  ['summary', false, ['unusable', 'unusable', 'summary', 'unusable', 'summary']],
  ['summary', true, ['unusable', 'unusable', 'summary', 'data-only', 'summary']],
  ['full', false, ['unusable', 'unusable', 'full', 'unusable', 'full']],
  ['full', true, ['unusable', 'unusable', 'full', 'data-only', 'full']],
]

describe.each([
  ['raw', (report) => report],
  ['normalized', normalizeDailyReportEntry],
])('analysis status publication contract: %s', (_label, normalize) => {
  for (const [content, finmind, tiers] of matrix) {
    it.each(statuses.map((status, index) => [status, tiers[index]]))(
      `${content}, FinMind=${finmind}, status=%s → %s`,
      (status, tier) => {
        const report = normalize(reportWith(status, content, finmind))
        const expectedStatus = status ?? (content === 'empty' ? 'pending' : 'succeeded')
        if (_label === 'normalized') expect(report.analysisStatus).toBe(expectedStatus)
        expect(getReportUsableTier(report)).toBe(tier)
        expect(isFullUsableDailyReport(report)).toBe(tier === 'full')
        expect(isSummaryUsableDailyReport(report)).toBe(tier === 'summary')
        expect(isUsableDailyReport(report, 'data-only')).toBe(tier !== 'unusable')
        expect(isExportableDailyReport(report)).toBe(['full', 'summary'].includes(tier))
      }
    )
  }
})

describe('in-flight status survives all normalization consumers', () => {
  it.each(['pending', 'running', ' running '])('preserves %s with succeeded fallback', (status) => {
    const expected = status.trim()
    const input = {
      ...reportWith(status, 'full', true),
      retryCount: 0,
      retryable: true,
      lastRetryAt: Date.parse('2026-11-02T15:00:00+08:00'),
    }
    const now = Date.parse('2026-11-02T15:05:00+08:00')
    expect(normalizeAnalysisStatus(status, 'succeeded')).toBe(expected)
    for (const report of [
      buildDailyReport(input),
      normalizeDailyReportEntry(buildDailyReport(input)),
      normalizeDailyReportEntry(input),
      normalizeViaFacade(input),
      ...normalizeAnalysisHistoryEntries([input]),
    ]) {
      expect(report.analysisStatus).toBe(expected)
      expect(getReportUsableTier(report)).toBe('unusable')
      expect(isRetryEligible({ report, now })).toBe(false)
      expect(isRetryEligible({ report: { ...report, analysisStatus: 'failed' }, now })).toBe(true)
    }
  })

  it.each([undefined, null, '', 'unknown', true, 1, ['running']])(
    'retains legacy fallback for invalid or absent status %s',
    (status) => {
      expect(normalizeAnalysisStatus(status, 'succeeded')).toBe('succeeded')
      expect(normalizeDailyReportEntry(reportWith(status, 'full', true)).analysisStatus).toBe(
        'succeeded'
      )
    }
  )
})

describe.each(['pending', 'running'])('in-flight %s consumers', (status) => {
  it.each([
    ['explicit-rows', 1],
    ['explicit-rows', 0],
    ['legacy-changes', 1],
    ['legacy-changes', 0],
  ])(
    'preserves explicit status over inferred partial/failed: %s validCount=%s',
    (shape, validCount) => {
      const input = {
        ...reportWith(status, 'full', true),
        stockSignalMeta: {
          contractEnabled: true,
          targetCount: 2,
          validCount,
          source: 'ai-stock-signals',
        },
      }
      if (shape === 'legacy-changes') delete input.stockBreakdownRows
      const normalized = normalizeDailyReportEntry(input)
      expect(normalized.analysisStatus).toBe(status)
      if (shape === 'legacy-changes') {
        expect(normalized.stockBreakdownRows).toHaveLength(input.changes.length)
        expect(normalized.stockBreakdownRows[0].rowKind).toBe('legacy')
      }
      for (const report of [input, normalized]) {
        expect(getReportUsableTier(report)).toBe('unusable')
        expect(isExportableDailyReport(report)).toBe(false)
        expect(isUsableDailyReport(report, 'data-only')).toBe(false)
      }
    }
  )

  it.each(['raw', 'normalized'])('blocks %s report from completed surfaces', (variant) => {
    const input = reportWith(status, 'full', true)
    const report = variant === 'raw' ? input : normalizeDailyReportEntry(input)
    const ctx = { dailyReport: report, history: [], todayDateKey: '2026/11/02' }
    const today = selectDailyReportForSurface('today', ctx)
    expect(today.sourceTier).toBe('in-flight')
    expect(today.isPrintable).toBe(false)
    expect(today.isExportable).toBe(false)
    for (const intent of [
      'archive-preview',
      'export-pdf',
      'dashboard-headline',
      'prompt-template',
    ]) {
      const result = selectDailyReportForSurface(intent, { ...ctx, dateKey: '2026/11/02' })
      expect(result.report).toBeNull()
      expect(result.isPrintable).toBe(false)
      expect(result.isExportable).toBe(false)
    }
    expect(resolveRuntimeDailyReport(ctx)?.analysisStatus).toBe(status)
    expect(resolveRuntimeDailyReport({ ...ctx, requireRowTodayPnl: true })).toBeNull()
    const ritual = composeDailyReportRitual({ dailyReport: report, analysisHistory: [report] })
    expect(ritual.state).not.toBe('ready')
    expect(ritual.archive).toEqual([])
    expect(ritual.canShowHitRate).toBe(false)
    expect(ritual.canShowAIActions).toBe(false)
    expect(isPrintableDailyReport(report)).toBe(false)
    expect(isPrintableDailyReport(report, { isPastArchiveExport: true })).toBe(false)
  })

  it.each(['preliminary', 'confirmed'])(
    'cannot use the %s FinMind AI-failure carve-out',
    (confirmation) => {
      const input = {
        ...reportWith(status, 'full', true),
        aiError: { message: 'Synthetic AI error' },
        _diagnosticOnly: true,
        finmindConfirmation: { status: confirmation, confirmedDatasets: 1 },
      }
      for (const report of [input, normalizeDailyReportEntry(input)]) {
        expect(getReportUsableTier(report)).toBe('unusable')
        expect(isExportableDailyReport(report)).toBe(false)
      }
    }
  )

  it('keeps legitimate completed fallbacks while excluding history-only and stale in-flight reports', () => {
    const input = normalizeDailyReportEntry(reportWith(status, 'full', true))
    const complete = { ...reportWith('succeeded', 'full', true), id: 3 }
    const yesterday = { ...complete, id: 2, date: '2026/10/30', marketDate: '2026/10/30' }
    const ctx = { dailyReport: input, history: [yesterday], todayDateKey: '2026/11/02' }
    expect(selectDailyReportForSurface('today', ctx).sourceTier).toBe('in-flight')
    expect(selectDailyReportForSurface('dashboard-headline', ctx).report?.id).toBe(2)
    expect(resolveRuntimeDailyReport({ ...ctx, requireRowTodayPnl: true })?.id).toBe(2)
    expect(
      getReportUsableTier(resolveRuntimeDailyReport({ dailyReport: input, history: [complete] }))
    ).toBe('full')
    expect(resolveRuntimeDailyReport({ history: [input] })).toBeNull()
    expect(
      resolveRuntimeDailyReport({
        dailyReport: { ...input, date: '2026/10/29', marketDate: '2026/10/29' },
        history: [yesterday],
      })?.id
    ).toBe(2)
  })
})
