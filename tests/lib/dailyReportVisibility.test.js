import { describe, expect, it } from 'vitest'
import {
  sanitizeDailyReportForHoldings,
  sanitizeTextForHoldingScope,
} from '../../src/lib/dailyReportVisibility.js'

describe('dailyReportVisibility', () => {
  it('replaces known non-holding stock references in free-form report text', () => {
    const text = '創意今日大漲，可能受台積電 CoWoS 題材帶動；2330 若轉弱要留意。'

    expect(sanitizeTextForHoldingScope(text, [{ code: '3443', name: '創意' }])).toBe(
      '創意今日大漲，可能受上游權值股 CoWoS 題材帶動；上游權值股 若轉弱要留意。'
    )
  })

  it('keeps allowed holding references and drops explicit rows outside current holdings', () => {
    const report = sanitizeDailyReportForHoldings(
      {
        aiInsight: '台積電與奇鋐同時轉強。',
        changes: [
          { code: '3017', name: '奇鋐', todayPnl: 100 },
          { code: '2330', name: '台積電', todayPnl: 200 },
        ],
        stockBreakdownRows: [
          { code: '3017', name: '奇鋐' },
          { code: '2330', name: '台積電' },
        ],
      },
      [{ code: '3017', name: '奇鋐' }]
    )

    expect(report.aiInsight).toBe('上游權值股與奇鋐同時轉強。')
    expect(report.changes.map((row) => row.code)).toEqual(['3017'])
    expect(report.stockBreakdownRows.map((row) => row.code)).toEqual(['3017'])
  })

  it('returns empty rows list when holdings scope is empty (fail-closed default)', () => {
    const report = {
      stockBreakdownRows: [
        { code: '2330', signal: 'positive' },
        { code: '2317', signal: 'positive' },
      ],
    }

    const result = sanitizeDailyReportForHoldings(report, [])

    expect(result.stockBreakdownRows).toEqual([])
  })

  it('keeps all rows when allowUnknownWhenEmpty=true', () => {
    const report = {
      stockBreakdownRows: [{ code: '2330', signal: 'positive' }],
    }

    const result = sanitizeDailyReportForHoldings(report, [], { allowUnknownWhenEmpty: true })

    expect(result.stockBreakdownRows).toHaveLength(1)
  })

  it('sanitizes masked stock names and codes inside tomorrow-action notes', () => {
    const report = sanitizeDailyReportForHoldings(
      {
        tomorrowActionCard: {
          notes: ['台積電 2330 轉弱時，奇鋐維持原計畫。'],
        },
      },
      [{ code: '3017', name: '奇鋐' }]
    )

    expect(report.tomorrowActionCard.notes).toHaveLength(1)
    expect(report.tomorrowActionCard.notes[0]).toContain('奇鋐')
    expect(report.tomorrowActionCard.notes[0]).not.toContain('台積電')
    expect(report.tomorrowActionCard.notes[0]).not.toContain('2330')
  })

  it('PD-93 fix-1 M1: records pre-filter todayPnl coverage counts on display copy without mutating original', () => {
    const original = {
      id: 'legacy-m1',
      totalTodayPnl: 1700,
      changes: [
        ...Array.from({ length: 15 }, (_, i) => ({
          code: String(2300 + i),
          name: `股${i}`,
          change: 1,
          changePct: 1,
          todayPnl: 110,
        })),
        ...Array.from({ length: 5 }, (_, i) => ({
          code: String(2400 + i),
          name: `缺${i}`,
          change: null,
          changePct: null,
          todayPnl: 0,
        })),
      ],
    }
    const before = structuredClone(original)
    const sanitized = sanitizeDailyReportForHoldings(original, [{ code: '2400', name: '缺0' }])
    expect(sanitized.changes).toHaveLength(1)
    expect(sanitized.pricedTodayPnlCount).toBe(15)
    expect(sanitized.missingTodayPnlCount).toBe(5)
    expect(original).toEqual(before)
  })
})
