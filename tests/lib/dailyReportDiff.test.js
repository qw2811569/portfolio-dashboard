import { describe, expect, it } from 'vitest'
import {
  buildSameDayDailyReportDiff,
  findPreviousSameDayReport,
} from '../../src/lib/dailyReportDiff.js'

describe('lib/dailyReportDiff.js', () => {
  it('finds the prior same-day staged version for the current report', () => {
    const previous = {
      id: 101,
      date: '2026/04/11',
      time: '14:03',
      analysisStage: 't0-preliminary',
      analysisStageLabel: '收盤快版',
      analysisVersion: 1,
    }
    const current = {
      id: 202,
      date: '2026/04/11',
      time: '18:40',
      analysisStage: 't1-confirmed',
      analysisStageLabel: '資料確認版',
      analysisVersion: 2,
    }

    expect(
      findPreviousSameDayReport({
        currentReport: current,
        analysisHistory: [current, previous],
      })
    ).toMatchObject(previous)
  })

  it('pairs the same market day across mixed separators and marketDate-only history', () => {
    const diff = buildSameDayDailyReportDiff({
      currentReport: {
        id: 202,
        date: '2026/07/18',
        time: '18:40',
        analysisStage: 't1-confirmed',
        analysisStageLabel: '資料確認版',
        analysisVersion: 2,
        aiInsight: '資料確認後結論。',
      },
      analysisHistory: [
        {
          id: 101,
          marketDate: '2026-07-18',
          time: '14:03',
          analysisStage: 't0-preliminary',
          analysisStageLabel: '收盤快版',
          analysisVersion: 1,
          aiInsight: '收盤快版結論。',
        },
      ],
    })

    expect(diff).toMatchObject({
      previousStageLabel: '收盤快版 · v1 · 14:03',
      currentStageLabel: '資料確認版 · v2 · 18:40',
      changeCount: 1,
    })
    expect(diff?.changes[0]).toMatchObject({ key: 'insight' })
  })

  it('builds a same-day diff and ignores whitespace-only insight changes', () => {
    const diff = buildSameDayDailyReportDiff({
      currentReport: {
        id: 202,
        date: '2026/04/11',
        time: '18:40',
        analysisStage: 't1-confirmed',
        analysisStageLabel: '資料確認版',
        analysisVersion: 2,
        aiInsight: '  今天確認趨勢仍延續。  ',
        finmindDataCount: 14,
        needsReview: [{ id: 'review-1' }],
        eventAssessments: [{ id: 'event-1' }, { id: 'event-2' }],
        anomalies: [],
        totalTodayPnl: 1200,
        finmindConfirmation: {
          pendingCodes: [],
        },
      },
      analysisHistory: [
        {
          id: 101,
          date: '2026/04/11',
          time: '14:03',
          analysisStage: 't0-preliminary',
          analysisStageLabel: '收盤快版',
          analysisVersion: 1,
          aiInsight: '今天確認趨勢仍延續。',
          finmindDataCount: 8,
          needsReview: [],
          eventAssessments: [{ id: 'event-1' }],
          anomalies: [{ id: 'warn-1' }],
          totalTodayPnl: 900,
          finmindConfirmation: {
            pendingCodes: ['2330'],
          },
        },
      ],
    })

    expect(diff).toMatchObject({
      previousStageLabel: '收盤快版 · v1 · 14:03',
      currentStageLabel: '資料確認版 · v2 · 18:40',
      changeCount: 6,
    })
    expect(diff.changes.map((item) => item.key)).toEqual([
      'finmindDataCount',
      'pendingCodes',
      'needsReviewCount',
      'anomaliesCount',
      'eventAssessmentsCount',
      'totalTodayPnl',
    ])
    expect(diff.changes.some((item) => item.key === 'insight')).toBe(false)
  })

  it('returns zero-diff metadata when only the stage label changed', () => {
    const diff = buildSameDayDailyReportDiff({
      currentReport: {
        id: 202,
        date: '2026/04/11',
        time: '18:40',
        analysisStage: 't1-confirmed',
        analysisStageLabel: '資料確認版',
        analysisVersion: 2,
        aiInsight: '論點不變',
        totalTodayPnl: 1200,
      },
      analysisHistory: [
        {
          id: 101,
          date: '2026/04/11',
          time: '14:03',
          analysisStage: 't0-preliminary',
          analysisStageLabel: '收盤快版',
          analysisVersion: 1,
          aiInsight: '論點不變',
          totalTodayPnl: 1200,
        },
      ],
    })

    expect(diff.changeCount).toBe(0)
    expect(diff.stageChanged).toBe(true)
    expect(diff.summary).toContain('目前沒有偵測到實質差異')
  })

  it('uses the latest same-day staged pair even when the mounted report is still t0', () => {
    const diff = buildSameDayDailyReportDiff({
      currentReport: {
        id: 101,
        date: '2026/04/11',
        time: '14:03',
        analysisStage: 't0-preliminary',
        analysisStageLabel: '收盤快版',
        analysisVersion: 1,
        aiInsight: '先看今天事件是否已經落地。',
      },
      analysisHistory: [
        {
          id: 101,
          date: '2026/04/11',
          time: '14:03',
          analysisStage: 't0-preliminary',
          analysisStageLabel: '收盤快版',
          analysisVersion: 1,
          aiInsight: '先看今天事件是否已經落地。',
        },
        {
          id: 202,
          date: '2026/04/11',
          time: '18:40',
          analysisStage: 't1-confirmed',
          analysisStageLabel: '資料確認版',
          analysisVersion: 2,
          aiInsight: '今晚重點轉向明日延續性。',
          rerunReason: 'finmind-confirmed',
        },
      ],
    })

    expect(diff).toMatchObject({
      currentStageLabel: '資料確認版 · v2 · 18:40',
      previousStageLabel: '收盤快版 · v1 · 14:03',
      changeCount: 1,
      rerunReason: 'finmind-confirmed',
    })
    expect(diff.changes[0]).toMatchObject({
      key: 'insight',
      field: 'AI 總結',
      rerunReason: '因收盤後資料確認而補跑',
    })
  })

  it('returns null when there is no prior same-day version', () => {
    expect(
      buildSameDayDailyReportDiff({
        currentReport: {
          id: 202,
          date: '2026/04/11',
          analysisStage: 't1-confirmed',
          analysisVersion: 2,
        },
        analysisHistory: [
          {
            id: 101,
            date: '2026/04/10',
            analysisStage: 't0-preliminary',
            analysisVersion: 1,
          },
        ],
      })
    ).toBeNull()
  })

  it('returns null for a first same-day preliminary version', () => {
    expect(
      buildSameDayDailyReportDiff({
        currentReport: {
          id: 101,
          date: '2026/04/11',
          analysisStage: 't0-preliminary',
          analysisVersion: 1,
        },
        analysisHistory: [
          {
            id: 88,
            date: '2026/04/11',
            analysisStage: 't0-preliminary',
            analysisVersion: 1,
          },
        ],
      })
    ).toBeNull()
  })

  // Audit Phase 1 R1 (Codex A9 / Qwen A3) — `Number(null) === 0` is
  // finite, so a previous-and-current pair where BOTH totalTodayPnl are
  // null would previously emit a false "0 vs 0 = no change" totalTodayPnl
  // diff suppression. The explicit null guard must distinguish
  // missing-data from same-value.
  describe('Audit Phase 1 R1 — null PnL guard', () => {
    it('does NOT emit a totalTodayPnl diff when both previous and current PnL are null', () => {
      const diff = buildSameDayDailyReportDiff({
        currentReport: {
          id: 202,
          date: '2026/04/11',
          time: '18:40',
          analysisStage: 't1-confirmed',
          analysisVersion: 2,
          aiInsight: 'note A',
          totalTodayPnl: null,
        },
        analysisHistory: [
          {
            id: 101,
            date: '2026/04/11',
            time: '14:03',
            analysisStage: 't0-preliminary',
            analysisVersion: 1,
            aiInsight: 'note A',
            totalTodayPnl: null,
          },
        ],
      })
      // The diff may exist for stage change, but `totalTodayPnl` MUST NOT
      // appear as one of the diff change keys since both are missing.
      if (diff && diff.changes) {
        expect(diff.changes.map((item) => item.key)).not.toContain('totalTodayPnl')
      }
    })

    it('does NOT emit a totalTodayPnl diff when only the previous PnL is null', () => {
      const diff = buildSameDayDailyReportDiff({
        currentReport: {
          id: 202,
          date: '2026/04/11',
          time: '18:40',
          analysisStage: 't1-confirmed',
          analysisVersion: 2,
          aiInsight: 'note A',
          totalTodayPnl: 1500,
        },
        analysisHistory: [
          {
            id: 101,
            date: '2026/04/11',
            time: '14:03',
            analysisStage: 't0-preliminary',
            analysisVersion: 1,
            aiInsight: 'note A',
            totalTodayPnl: null,
          },
        ],
      })
      if (diff && diff.changes) {
        expect(diff.changes.map((item) => item.key)).not.toContain('totalTodayPnl')
      }
    })

    it('still emits a totalTodayPnl diff when both PnL values are real and differ', () => {
      const diff = buildSameDayDailyReportDiff({
        currentReport: {
          id: 202,
          date: '2026/04/11',
          time: '18:40',
          analysisStage: 't1-confirmed',
          analysisVersion: 2,
          aiInsight: 'note A',
          totalTodayPnl: 1500,
        },
        analysisHistory: [
          {
            id: 101,
            date: '2026/04/11',
            time: '14:03',
            analysisStage: 't0-preliminary',
            analysisVersion: 1,
            aiInsight: 'note A',
            totalTodayPnl: 900,
          },
        ],
      })
      expect(diff?.changes.map((item) => item.key)).toContain('totalTodayPnl')
    })

    it('SWEEP-38c: totalTodayPnl diff display does not show negative zero', () => {
      const diff = buildSameDayDailyReportDiff({
        currentReport: {
          id: 202,
          date: '2026/04/11',
          time: '18:40',
          analysisStage: 't1-confirmed',
          analysisVersion: 2,
          aiInsight: 'note A',
          totalTodayPnl: 0.3,
        },
        analysisHistory: [
          {
            id: 101,
            date: '2026/04/11',
            time: '14:03',
            analysisStage: 't0-preliminary',
            analysisVersion: 1,
            aiInsight: 'note A',
            totalTodayPnl: -0.3,
          },
        ],
      })
      const pnlChange = diff?.changes.find((item) => item.key === 'totalTodayPnl')
      expect(pnlChange).toMatchObject({
        previous: '+0（沒存幾檔沒報價）',
        current: '+0（沒存幾檔沒報價）',
      })
      expect(`${pnlChange?.previous}${pnlChange?.current}`).not.toContain('-0')
    })
  })

  describe('PD-85 #12 · finmindDataCount diff honesty', () => {
    it.each([
      ['missing', undefined],
      ['null', null],
      ['empty string', ''],
      ['em-dash', '—'],
    ])('reports 筆數不明 (not 0) when current finmindDataCount is %s', (_label, badCount) => {
      const currentReport = {
        id: 202,
        date: '2026/04/11',
        time: '18:40',
        analysisStage: 't1-confirmed',
        analysisVersion: 2,
        aiInsight: 'note A',
      }
      if (badCount !== undefined) currentReport.finmindDataCount = badCount
      const diff = buildSameDayDailyReportDiff({
        currentReport,
        analysisHistory: [
          {
            id: 101,
            date: '2026/04/11',
            time: '14:03',
            analysisStage: 't0-preliminary',
            analysisVersion: 1,
            aiInsight: 'note A',
            finmindDataCount: 7,
          },
        ],
      })
      const countChange = diff?.changes.find((item) => item.key === 'finmindDataCount')
      expect(countChange).toMatchObject({ previous: '7', current: '筆數不明' })
    })

    it('formats 1,234 and preserves genuine 0 vs 7', () => {
      const formattedDiff = buildSameDayDailyReportDiff({
        currentReport: {
          id: 202,
          date: '2026/04/11',
          time: '18:40',
          analysisStage: 't1-confirmed',
          analysisVersion: 2,
          aiInsight: 'note A',
          finmindDataCount: '1,234',
        },
        analysisHistory: [
          {
            id: 101,
            date: '2026/04/11',
            time: '14:03',
            analysisStage: 't0-preliminary',
            analysisVersion: 1,
            aiInsight: 'note A',
            finmindDataCount: 7,
          },
        ],
      })
      expect(formattedDiff?.changes.find((item) => item.key === 'finmindDataCount')).toMatchObject({
        previous: '7',
        current: '1,234',
      })

      const zeroDiff = buildSameDayDailyReportDiff({
        currentReport: {
          id: 202,
          date: '2026/04/11',
          time: '18:40',
          analysisStage: 't1-confirmed',
          analysisVersion: 2,
          aiInsight: 'note A',
          finmindDataCount: 0,
        },
        analysisHistory: [
          {
            id: 101,
            date: '2026/04/11',
            time: '14:03',
            analysisStage: 't0-preliminary',
            analysisVersion: 1,
            aiInsight: 'note A',
            finmindDataCount: 7,
          },
        ],
      })
      expect(zeroDiff?.changes.find((item) => item.key === 'finmindDataCount')).toMatchObject({
        previous: '7',
        current: '0',
      })
    })
  })

  describe('PD-85 #16 · empty or unreadable totalTodayPnl guard', () => {
    it.each([
      ['empty string', ''],
      ['whitespace string', '   '],
      ['em-dash', '—'],
      ['null', null],
      ['undefined', undefined],
      ['boolean false', false],
    ])('omits totalTodayPnl when current PnL is %s', (_label, badPnl) => {
      const currentReport = {
        id: 202,
        date: '2026/04/11',
        time: '18:40',
        analysisStage: 't1-confirmed',
        analysisVersion: 2,
        aiInsight: 'note A',
      }
      if (badPnl !== undefined) currentReport.totalTodayPnl = badPnl
      const diff = buildSameDayDailyReportDiff({
        currentReport,
        analysisHistory: [
          {
            id: 101,
            date: '2026/04/11',
            time: '14:03',
            analysisStage: 't0-preliminary',
            analysisVersion: 1,
            aiInsight: 'note A',
            totalTodayPnl: 1500,
          },
        ],
      })
      expect(diff?.changes.map((item) => item.key)).not.toContain('totalTodayPnl')
    })

    it('keeps genuine 0 vs 1500 and formatted 1,200 vs 1,500', () => {
      const zeroDiff = buildSameDayDailyReportDiff({
        currentReport: {
          id: 202,
          date: '2026/04/11',
          time: '18:40',
          analysisStage: 't1-confirmed',
          analysisVersion: 2,
          aiInsight: 'note A',
          totalTodayPnl: 1500,
        },
        analysisHistory: [
          {
            id: 101,
            date: '2026/04/11',
            time: '14:03',
            analysisStage: 't0-preliminary',
            analysisVersion: 1,
            aiInsight: 'note A',
            totalTodayPnl: 0,
          },
        ],
      })
      expect(zeroDiff?.changes.find((item) => item.key === 'totalTodayPnl')).toMatchObject({
        previous: '+0（沒存幾檔沒報價）',
        current: '+1,500（沒存幾檔沒報價）',
      })

      const formattedDiff = buildSameDayDailyReportDiff({
        currentReport: {
          id: 202,
          date: '2026/04/11',
          time: '18:40',
          analysisStage: 't1-confirmed',
          analysisVersion: 2,
          aiInsight: 'note A',
          totalTodayPnl: '1,500',
        },
        analysisHistory: [
          {
            id: 101,
            date: '2026/04/11',
            time: '14:03',
            analysisStage: 't0-preliminary',
            analysisVersion: 1,
            aiInsight: 'note A',
            totalTodayPnl: '1,200',
          },
        ],
      })
      expect(formattedDiff?.changes.find((item) => item.key === 'totalTodayPnl')).toMatchObject({
        previous: '+1,200（沒存幾檔沒報價）',
        current: '+1,500（沒存幾檔沒報價）',
      })

      const completeDiff = buildSameDayDailyReportDiff({
        currentReport: {
          id: 202,
          date: '2026/04/11',
          time: '18:40',
          analysisStage: 't1-confirmed',
          analysisVersion: 2,
          aiInsight: 'note A',
          totalTodayPnl: 1500,
          pricedTodayPnlCount: 5,
          missingTodayPnlCount: 0,
        },
        analysisHistory: [
          {
            id: 101,
            date: '2026/04/11',
            time: '14:03',
            analysisStage: 't0-preliminary',
            analysisVersion: 1,
            aiInsight: 'note A',
            totalTodayPnl: 0,
            pricedTodayPnlCount: 5,
            missingTodayPnlCount: 0,
          },
        ],
      })
      expect(completeDiff?.changes.find((item) => item.key === 'totalTodayPnl')).toMatchObject({
        previous: '+0',
        current: '+1,500',
      })
    })
  })

  describe('PD-93 A1 · legacy missing todayPnl coverage in diff', () => {
    it('omits diff when current report is all-missing despite stored 0, and appends suffix when partial', () => {
      const allMissingDiff = buildSameDayDailyReportDiff({
        currentReport: {
          id: 202,
          date: '2026/05/07',
          time: '18:40',
          analysisStage: 't1-confirmed',
          analysisVersion: 2,
          aiInsight: 'note',
          totalTodayPnl: 0,
          changes: Array.from({ length: 20 }, (_, i) => ({
            code: String(2300 + i),
            todayPnl: null,
          })),
        },
        analysisHistory: [
          {
            id: 101,
            date: '2026/05/07',
            time: '14:03',
            analysisStage: 't0-preliminary',
            analysisVersion: 1,
            aiInsight: 'note',
            totalTodayPnl: 1500,
            pricedTodayPnlCount: 20,
            missingTodayPnlCount: 0,
          },
        ],
      })
      expect(allMissingDiff?.changes.map((item) => item.key)).not.toContain('totalTodayPnl')

      const partialDiff = buildSameDayDailyReportDiff({
        currentReport: {
          id: 202,
          date: '2026/05/07',
          time: '18:40',
          analysisStage: 't1-confirmed',
          analysisVersion: 2,
          aiInsight: 'note',
          totalTodayPnl: 1700,
          changes: Array.from({ length: 20 }, (_, i) => ({
            code: String(2300 + i),
            todayPnl: i < 5 ? null : 110,
          })),
        },
        analysisHistory: [
          {
            id: 101,
            date: '2026/05/07',
            time: '14:03',
            analysisStage: 't0-preliminary',
            analysisVersion: 1,
            aiInsight: 'note',
            totalTodayPnl: 1500,
            pricedTodayPnlCount: 20,
            missingTodayPnlCount: 0,
          },
        ],
      })
      expect(partialDiff?.changes.find((item) => item.key === 'totalTodayPnl')).toMatchObject({
        previous: '+1,500',
        current: '+1,700（5 檔今日無報價，未計入）',
      })
    })
  })
})
