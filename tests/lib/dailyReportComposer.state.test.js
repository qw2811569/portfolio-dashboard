import { describe, expect, it } from 'vitest'
import { composeDailyReportRitual } from '../../src/lib/dailyReportComposer.js'

function fullReport(overrides = {}) {
  return {
    analysisStatus: 'succeeded',
    stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
    stockBreakdownRows: [
      { code: '2330', name: '台積電', signal: '穩 · 按計畫檢查', rowKind: 'signal' },
    ],
    ...overrides,
  }
}

function summaryReport(overrides = {}) {
  return {
    analysisStatus: 'partial',
    stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 0 },
    stockBreakdownRows: [],
    ...overrides,
  }
}

describe('composeDailyReportRitual state machine', () => {
  it('derives waiting when there is no report', () => {
    const ritual = composeDailyReportRitual({ dailyReport: null })

    expect(ritual.state).toBe('waiting')
    expect(ritual.canShowActions).toBe(false)
    expect(ritual.canShowDataSections).toBe(false)
    expect(ritual.canShowArchive).toBe(false)
  })

  it('derives waiting when report explicitly waits for fresh data', () => {
    const ritual = composeDailyReportRitual({
      dailyReport: { id: 'waiting', waiting: true, changes: [{ code: '2330' }] },
    })

    expect(ritual.state).toBe('waiting')
    expect(ritual.hero.text).toBe('目前沒有可顯示的最新收盤分析')
  })

  it('derives partial when report has changes but no insight', () => {
    const ritual = composeDailyReportRitual({
      dailyReport: { id: 'partial', changes: [{ code: '2330', name: '台積電' }] },
    })

    expect(ritual.state).toBe('partial')
    expect(ritual.hero.text).toBe('這份不是完整的資料確認版')
    expect(ritual.hero.partialPendingAnalysis).toBe(true)
    expect(ritual.isPartialPendingAnalysis).toBe(true)
    expect(ritual.canShowActions).toBe(false)
    expect(ritual.canShowDataSections).toBe(true)
    expect(ritual.canShowArchive).toBe(true)
  })

  it('derives partial when a summary-usable report has insight but no valid stock rows', () => {
    const ritual = composeDailyReportRitual({
      dailyReport: summaryReport({ id: 'summary', aiInsight: '今日摘要完成。' }),
    })

    expect(ritual.state).toBe('partial')
    expect(ritual.canShowActions).toBe(false)
    expect(ritual.canShowDataSections).toBe(true)
    expect(ritual.canShowHitRate).toBe(false)
  })

  it('canShowDataSections=true even when state=partial (SUMMARY tier)', () => {
    const ritual = composeDailyReportRitual({
      dailyReport: {
        marketDate: '2026-05-16',
        aiInsight: 'summary insight',
        analysisStatus: 'partial',
        stockSignalMeta: { contractEnabled: true, validCount: 0 },
      },
    })

    expect(ritual.state).toBe('partial')
    expect(ritual.canShowDataSections).toBe(true)
    expect(ritual.canShowActions).toBe(false)
  })

  it('canShowDataSections=true for data-only tier (no aiInsight but has signals)', () => {
    const ritual = composeDailyReportRitual({
      dailyReport: {
        marketDate: '2026-05-16',
        aiInsight: null,
        analysisStatus: 'succeeded',
        stockSignalMeta: { contractEnabled: true, validCount: 5 },
      },
    })

    expect(ritual.state).toBe('partial')
    expect(ritual.canShowDataSections).toBe(true)
    expect(ritual.canShowActions).toBe(false)
  })

  it('derives ready only when report is full usable', () => {
    const ritual = composeDailyReportRitual({
      dailyReport: fullReport({
        id: 'ready',
        aiInsight: '今日摘要完成。',
        changes: [{ code: '2330' }],
      }),
    })

    expect(ritual.state).toBe('ready')
    expect(ritual.canShowActions).toBe(true)
    expect(ritual.canShowDataSections).toBe(true)
    expect(ritual.canShowHitRate).toBe(true)
  })

  it('keeps T0 preliminary stage orthogonal to readiness and exposes canonical stage flags', () => {
    const ritual = composeDailyReportRitual({
      dailyReport: fullReport({
        id: 'preliminary-ready',
        aiInsight: '快版已有可讀摘要。',
        analysisStage: 't0-preliminary',
      }),
    })

    expect(ritual.state).toBe('ready')
    expect(ritual.stageKind).toBe('preliminary')
    expect(ritual.isPreliminaryReport).toBe(true)
    expect(ritual.isConfirmedReport).toBe(false)
  })

  it('exposes confirmed stage flag', () => {
    const ritual = composeDailyReportRitual({
      dailyReport: fullReport({
        id: 'confirmed-ready',
        aiInsight: '資料確認版。',
        analysisStage: 't1-confirmed',
      }),
    })

    expect(ritual.isConfirmedReport).toBe(true)
    expect(ritual.isPreliminaryReport).toBe(false)
  })

  it('does not let streaming override ready actions', () => {
    const ritual = composeDailyReportRitual({
      isStreaming: true,
      dailyReport: fullReport({ id: 'streaming-ready', aiInsight: '串流中但已有摘要。' }),
    })

    expect(ritual.state).toBe('ready')
    expect(ritual.isStreaming).toBe(true)
    expect(ritual.canShowActions).toBe(true)
  })
})
