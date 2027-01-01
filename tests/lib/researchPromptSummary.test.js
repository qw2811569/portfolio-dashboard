// @ts-check
import { describe, expect, it } from 'vitest'
import {
  buildResearchHistoryPromptSummary,
  formatResearchHistoryPnl,
} from '../../src/lib/researchPromptSummary.js'

describe('lib/researchPromptSummary (PD-93 A1)', () => {
  it('parses formatted "1,080" and marks missing forms as 損益未知', () => {
    expect(formatResearchHistoryPnl('1,080')).toBe('損益+1080')
    expect(formatResearchHistoryPnl(0)).toBe('損益+0')
    expect(formatResearchHistoryPnl(undefined)).toBe('損益未知')
    expect(formatResearchHistoryPnl(null)).toBe('損益未知')
    expect(formatResearchHistoryPnl('')).toBe('損益未知')
    expect(formatResearchHistoryPnl('—')).toBe('損益未知')
  })

  it('uses readReportTodayPnl coverage in buildResearchHistoryPromptSummary', () => {
    const out = buildResearchHistoryPromptSummary([
      {
        date: '2026/05/07',
        totalTodayPnl: 0,
        changes: Array.from({ length: 20 }, (_, i) => ({
          code: String(2300 + i),
          todayPnl: null,
        })),
        aiInsight: '全缺',
      },
      {
        date: '2026/05/06',
        totalTodayPnl: 1700,
        changes: Array.from({ length: 20 }, (_, i) => ({
          code: String(2300 + i),
          todayPnl: i < 5 ? null : 110,
        })),
        aiInsight: '部分缺',
      },
      {
        date: '2026/05/05',
        totalTodayPnl: '1,080',
        pricedTodayPnlCount: 2,
        missingTodayPnlCount: 0,
        aiInsight: '齊全',
      },
      {
        date: '2026/05/04',
        pnl: '1,080',
        aiInsight: '舊欄',
      },
    ])

    expect(out).toContain('2026/05/07 損益未知（20 檔今日無報價，未計入）')
    expect(out).toContain('2026/05/06 損益+1700（5 檔今日無報價，未計入）')
    expect(out).toContain('2026/05/05 損益+1080')
    expect(out).toContain('2026/05/04 損益+1080（沒存幾檔沒報價）')
  })
})
