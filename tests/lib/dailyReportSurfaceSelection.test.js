// @ts-check
import { describe, expect, it } from 'vitest'
import {
  DAILY_SURFACE_INTENT,
  selectDailyReportForSurface,
} from '../../src/lib/dailyReportSurfaceSelection.js'

const TODAY = '2026/06/03'
const YESTERDAY = '2026/06/02'

function fullReport({ date = TODAY, stage = 't1-confirmed', extra = {} } = {}) {
  return {
    id: Date.parse(date.replace(/\//g, '-')) || 1,
    marketDate: date,
    displayDate: date,
    date,
    analysisStage: stage,
    dataStage: stage,
    analysisStatus: 'succeeded',
    aiInsight: '今日總結內容齊全',
    stockSignalMeta: {
      schemaVersion: 1,
      parserVersion: 1,
      contractEnabled: true,
      source: 'ai-stock-signals',
      targetCount: 20,
      parsedCount: 20,
      validCount: 20,
      missingCount: 0,
      invalidCount: 0,
    },
    ...extra,
  }
}

function pendingTodayReport() {
  return {
    id: 2026060399,
    marketDate: TODAY,
    displayDate: TODAY,
    date: TODAY,
    analysisStage: 't0-preliminary',
    dataStage: 't0-preliminary',
    analysisStatus: 'running',
    aiInsight: null,
    stockSignalMeta: { contractEnabled: true, validCount: 0 },
  }
}

function failedTodayReport() {
  return {
    id: 2026060398,
    marketDate: TODAY,
    displayDate: TODAY,
    date: TODAY,
    analysisStage: 't0-preliminary',
    dataStage: 't0-preliminary',
    analysisStatus: 'failed',
    aiInsight: null,
    aiError: { message: 'AI 分析暫時沒有完成', status: 500 },
    stockSignalMeta: { contractEnabled: true, validCount: 0 },
  }
}

describe('lib/dailyReportSurfaceSelection · DAILY_SURFACE_INTENT', () => {
  it('exposes the 5 W2 intents', () => {
    expect(DAILY_SURFACE_INTENT).toEqual({
      TODAY: 'today',
      ARCHIVE_PREVIEW: 'archive-preview',
      EXPORT_PDF: 'export-pdf',
      DASHBOARD_HEADLINE: 'dashboard-headline',
      PROMPT_TEMPLATE: 'prompt-template',
    })
  })
})

describe('lib/dailyReportSurfaceSelection · contract shape', () => {
  it('always returns the 8-key surface bundle', () => {
    const result = selectDailyReportForSurface('today', { todayDateKey: TODAY })
    const keys = Object.keys(result).sort()
    expect(keys).toEqual(
      [
        'diagnostics',
        'disclaimers',
        'exportBlockReason',
        'isExportable',
        'isPrintable',
        'renderContext',
        'report',
        'sourceTier',
      ].sort()
    )
  })

  it('returns a renderContext with the documented schema fields', () => {
    const holdingsPriceIndex = { status: 'timeout', reason: 'timeout' }
    const result = selectDailyReportForSurface('today', {
      todayDateKey: TODAY,
      dailyReport: fullReport(),
      portfolioId: 'pf-1',
      portfolioName: '主組合',
      holdings: [{ code: '2330', qty: 1 }],
      totalVal: 12345,
      holdingsPriceIndex,
    })
    expect(result.renderContext).toMatchObject({
      reportDateKey: TODAY,
      todayDateKey: TODAY,
      requestedDateKey: TODAY,
      portfolioId: 'pf-1',
      portfolioName: '主組合',
      holdingsSnapshotTier: 'current',
      morningNoteSnapshotTier: 'none',
      totalVal: 12345,
      holdingsPriceIndex,
    })
    expect(result.renderContext.holdingsPriceIndex).toBe(holdingsPriceIndex)
    expect(result.renderContext).not.toHaveProperty('x1Benchmark')
    expect(result.renderContext).not.toHaveProperty('marketBenchmarkStatus')
  })

  it('returns diagnostic shape on unknown intent', () => {
    const result = selectDailyReportForSurface('not-a-real-intent', { todayDateKey: TODAY })
    expect(result.report).toBeNull()
    expect(result.diagnostics[0]?.code).toBe('unknown-intent')
    expect(result.isExportable).toBe(false)
  })
})

describe('lib/dailyReportSurfaceSelection · today intent', () => {
  it('returns the in-flight pending current report as today (not yesterday full)', () => {
    const result = selectDailyReportForSurface('today', {
      todayDateKey: TODAY,
      dailyReport: pendingTodayReport(),
      history: [fullReport({ date: YESTERDAY })],
    })
    expect(result.report?.marketDate).toBe(TODAY)
    expect(result.sourceTier).toBe('in-flight')
    expect(result.isPrintable).toBe(false)
  })

  it('falls back to latest usable history when current today failed', () => {
    const result = selectDailyReportForSurface('today', {
      todayDateKey: TODAY,
      dailyReport: failedTodayReport(),
      history: [fullReport({ date: YESTERDAY })],
    })
    expect(result.report?.marketDate).toBe(YESTERDAY)
    expect(result.sourceTier).toBe('full')
  })

  it('emits no-usable-report diagnostic when nothing usable exists', () => {
    const result = selectDailyReportForSurface('today', { todayDateKey: TODAY })
    expect(result.report).toBeNull()
    expect(result.diagnostics[0]?.code).toBe('no-usable-report')
  })
})

describe('lib/dailyReportSurfaceSelection · archive-preview intent', () => {
  it('returns the requested archive date when present', () => {
    const result = selectDailyReportForSurface('archive-preview', {
      todayDateKey: TODAY,
      dateKey: YESTERDAY,
      history: [fullReport({ date: YESTERDAY }), fullReport({ date: '2026/06/01' })],
    })
    expect(result.report?.marketDate).toBe(YESTERDAY)
  })

  it('does not match arbitrary reports when requested date is missing', () => {
    const result = selectDailyReportForSurface('archive-preview', {
      todayDateKey: TODAY,
      history: [fullReport({ date: YESTERDAY })],
    })
    expect(result.report).toBeNull()
    expect(result.diagnostics[0]?.code).toBe('archive-preview-missing-date')
  })

  it('attaches a cross-date current-only disclaimer when previewing yesterday with current holdings', () => {
    const result = selectDailyReportForSurface('archive-preview', {
      todayDateKey: TODAY,
      dateKey: YESTERDAY,
      history: [fullReport({ date: YESTERDAY })],
      holdings: [{ code: '2330' }],
      morningNote: { content: '今日盤前筆記' },
    })
    expect(result.report?.marketDate).toBe(YESTERDAY)
    const codes = result.disclaimers.map((d) => d.code)
    expect(codes).toContain('archive-context-current-only')
  })
})

describe('lib/dailyReportSurfaceSelection · export-pdf intent', () => {
  it('marks current full + t1-confirmed report as exportable', () => {
    const result = selectDailyReportForSurface('export-pdf', {
      todayDateKey: TODAY,
      dailyReport: fullReport(),
      holdings: [{ code: '2330' }],
    })
    expect(result.isPrintable).toBe(true)
    expect(result.isExportable).toBe(true)
    expect(result.exportBlockReason).toBeNull()
  })

  it('allows a cross-date archive PDF even when dashboard context is still current (2026-06-09 dogfood revert)', () => {
    // Pre-2026-06-09: the cross-date archive PDF was hard-blocked with
    // `archive-context-not-synced` whenever holdings or morning-note tier
    // resolved as CURRENT (i.e., the user looked at yesterday's analysis
    // while the dashboard still showed today's data). That hard block
    // prevented exporting any past 收盤分析, which user explicitly
    // flagged as broken. The PDF template serializes the report's own
    // snapshot, so the cross-date export is content-correct.
    const result = selectDailyReportForSurface('export-pdf', {
      todayDateKey: TODAY,
      dateKey: YESTERDAY,
      history: [fullReport({ date: YESTERDAY })],
      holdings: [{ code: '2330' }], // current snapshot
      morningNote: { content: 'today' },
    })
    expect(result.report?.marketDate).toBe(YESTERDAY)
    expect(result.isPrintable).toBe(true)
    expect(result.isExportable).toBe(true)
    expect(result.exportBlockReason).toBeNull()
  })

  it('allows a same-day t1 archive to remain exportable (t1 replacing today t0)', () => {
    const result = selectDailyReportForSurface('export-pdf', {
      todayDateKey: TODAY,
      dateKey: TODAY, // same as today
      history: [fullReport({ date: TODAY, stage: 't1-confirmed' })],
      holdings: [{ code: '2330' }],
    })
    expect(result.isPrintable).toBe(true)
    expect(result.isExportable).toBe(true)
    expect(result.exportBlockReason).toBeNull()
  })

  it('allows a cross-date archive PDF when both holdings + morning note are historical snapshots', () => {
    const result = selectDailyReportForSurface('export-pdf', {
      todayDateKey: TODAY,
      dateKey: YESTERDAY,
      history: [fullReport({ date: YESTERDAY })],
      holdings: [{ code: '2330' }],
      holdingsSnapshotTier: 'historical',
      morningNote: { content: 'historical' },
      morningNoteSnapshotTier: 'historical',
    })
    expect(result.isExportable).toBe(true)
    expect(result.exportBlockReason).toBeNull()
  })

  it('blocks export when no FULL/t1 report exists', () => {
    const result = selectDailyReportForSurface('export-pdf', {
      todayDateKey: TODAY,
      dailyReport: pendingTodayReport(),
    })
    expect(result.isPrintable).toBe(false)
    expect(result.isExportable).toBe(false)
    expect(result.exportBlockReason).toBe('not-printable')
  })

  it('blocks today fixed preliminary reports while allowing confirmed today and past fixed preliminary reports', () => {
    const makeFixed = (date, stage) => ({
      id: Date.parse(date.replace(/\//g, '-')) || 1,
      marketDate: date,
      displayDate: date,
      date,
      reportFormat: 'fixed',
      fixedMarketNote: {
        schemaVersion: 1,
        kind: 'closing',
        dataDate: date.replace(/\//g, '-'),
        blocks: [{ id: 'summary', type: 'summary', text: '摘要' }],
      },
      analysisStage: stage,
      dataStage: stage,
      analysisStatus: stage === 't1-confirmed' ? 'succeeded' : 'partial',
    })

    const todayPrelim = selectDailyReportForSurface('export-pdf', {
      todayDateKey: TODAY,
      dateKey: TODAY,
      dailyReport: makeFixed(TODAY, 't0-preliminary'),
      holdings: [{ code: '2330' }],
    })
    expect(todayPrelim.isPrintable).toBe(false)
    expect(todayPrelim.isExportable).toBe(false)
    expect(todayPrelim.exportBlockReason).toBe('not-printable')

    const todayPrelimSucceeded = selectDailyReportForSurface('export-pdf', {
      todayDateKey: TODAY,
      dateKey: TODAY,
      dailyReport: {
        ...makeFixed(TODAY, 't0-preliminary'),
        analysisStatus: 'succeeded',
      },
      holdings: [{ code: '2330' }],
    })
    expect(todayPrelimSucceeded.isPrintable).toBe(false)
    expect(todayPrelimSucceeded.isExportable).toBe(false)
    expect(todayPrelimSucceeded.exportBlockReason).toBe('not-printable')

    const todayConfirmed = selectDailyReportForSurface('export-pdf', {
      todayDateKey: TODAY,
      dateKey: TODAY,
      dailyReport: makeFixed(TODAY, 't1-confirmed'),
      holdings: [{ code: '2330' }],
    })
    expect(todayConfirmed.isPrintable).toBe(true)
    expect(todayConfirmed.isExportable).toBe(true)
    expect(todayConfirmed.exportBlockReason).toBeNull()

    const pastPrelim = selectDailyReportForSurface('export-pdf', {
      todayDateKey: TODAY,
      dateKey: YESTERDAY,
      dailyReport: makeFixed(YESTERDAY, 't0-preliminary'),
      holdings: [{ code: '2330' }],
    })
    expect(pastPrelim.isPrintable).toBe(true)
    expect(pastPrelim.isExportable).toBe(true)
    expect(pastPrelim.exportBlockReason).toBeNull()
  })
})

describe('lib/dailyReportSurfaceSelection · dashboard-headline intent', () => {
  it('requires at least summary tier (data-only report is rejected)', () => {
    const dataOnly = {
      id: 99,
      marketDate: TODAY,
      analysisStatus: 'failed',
      aiInsight: null,
      stockSignalMeta: { contractEnabled: true, validCount: 1 },
    }
    const result = selectDailyReportForSurface('dashboard-headline', {
      todayDateKey: TODAY,
      dailyReport: dataOnly,
    })
    expect(result.report).toBeNull()
    expect(result.diagnostics[0]?.code).toBe('dashboard-headline-no-summary')
  })

  it('returns a full report when available', () => {
    const result = selectDailyReportForSurface('dashboard-headline', {
      todayDateKey: TODAY,
      dailyReport: fullReport(),
    })
    expect(result.report?.marketDate).toBe(TODAY)
    expect(result.sourceTier).toBe('full')
    expect(result.isExportable).toBe(false) // headline never exports
  })
})

describe('lib/dailyReportSurfaceSelection · prompt-template intent', () => {
  it('mirrors dashboard-headline behaviour (W5 will migrate the engine)', () => {
    const result = selectDailyReportForSurface('prompt-template', {
      todayDateKey: TODAY,
      dailyReport: fullReport(),
    })
    expect(result.report?.marketDate).toBe(TODAY)
    expect(result.isExportable).toBe(false)
  })
})

// 2026-06-03 W2 R2 (Codex PR #334 review NEW bugs §A2/§A5/§B5):
// regression tests for the 3 selector semantics bugs the hostile review
// caught. Each test names the bug it locks down so a future regression
// surfaces clearly.
describe('lib/dailyReportSurfaceSelection · R2 regression locks', () => {
  it('today: in-flight is allowed ONLY when the resolved report date matches todayDateKey (Codex §A2)', () => {
    const stalePending = {
      ...pendingTodayReport(),
      marketDate: YESTERDAY, // stale pending from yesterday
      date: YESTERDAY,
      displayDate: YESTERDAY,
    }
    const todayFull = fullReport({ date: TODAY })
    const result = selectDailyReportForSurface('today', {
      todayDateKey: TODAY,
      dailyReport: stalePending,
      history: [todayFull],
    })
    // Stale in-flight from yesterday MUST NOT win against today's full.
    expect(result.sourceTier).not.toBe('in-flight')
    expect(result.report?.marketDate).toBe(TODAY)
  })

  it('export-pdf: t0-preliminary FULL is NOT exportable (writer-parity · Codex §A5)', () => {
    const todayT0 = fullReport({ date: TODAY, stage: 't0-preliminary' })
    const result = selectDailyReportForSurface('export-pdf', {
      todayDateKey: TODAY,
      dailyReport: todayT0,
      holdings: [{ code: '2330' }],
    })
    // Writer's stagePolicyAllowsReady only accepts t1-confirmed; the
    // selector must mirror that or it claims a printability the writer
    // would reject at the storage boundary.
    expect(result.isPrintable).toBe(false)
    expect(result.isExportable).toBe(false)
  })

  it('archive-preview: requiredLevel "any" is clamped to data-only (Codex §B5)', () => {
    const archiveInFlight = {
      ...pendingTodayReport(),
      marketDate: YESTERDAY,
      date: YESTERDAY,
      displayDate: YESTERDAY,
    }
    const archiveFull = fullReport({ date: YESTERDAY })
    const result = selectDailyReportForSurface('archive-preview', {
      todayDateKey: TODAY,
      dateKey: YESTERDAY,
      // Pre-fix, this would have leaked the in-flight pending archive
      // into the UI surface via requiredLevel='any'.
      requiredLevel: 'any',
      history: [archiveInFlight, archiveFull],
    })
    // The full archive wins over the in-flight one because the level
    // clamp downgraded 'any' → 'data-only', and selectLatestDailyReport
    // ranks the FULL tier above an unusable in-flight.
    expect(result.sourceTier).not.toBe('in-flight')
    expect(result.report?.marketDate).toBe(YESTERDAY)
  })
})
