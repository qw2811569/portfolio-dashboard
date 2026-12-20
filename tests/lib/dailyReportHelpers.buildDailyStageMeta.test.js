// @ts-check
import { describe, expect, it } from 'vitest'
import { buildDailyStageMeta } from '../../src/lib/dailyReportHelpers.js'

describe('buildDailyStageMeta — best-effort 外資 honesty (confirm-gate)', () => {
  it('t1-confirmed with no shareholding pending → plain confirmed summary', () => {
    const meta = buildDailyStageMeta({
      analysisStage: 't1-confirmed',
      finmindConfirmation: {
        expectedMarketDate: '2026-06-19',
        pendingCodes: [],
        shareholdingPendingCodes: [],
      },
    })
    expect(meta.badgeColor).toBe('positive')
    expect(meta.summary).toBe('已用 FinMind 2026/06/19 的收盤後資料確認')
    expect(meta.summary).not.toContain('外資')
  })

  it('t1-confirmed with shareholding pending → confirmed BUT honestly flags 外資 not refreshed', () => {
    const meta = buildDailyStageMeta({
      analysisStage: 't1-confirmed',
      finmindConfirmation: {
        expectedMarketDate: '2026-06-19',
        pendingCodes: ['ZZ01'], // legacy full-coverage pending (外資 missing)
        shareholdingPendingCodes: ['ZZ01'],
      },
    })
    expect(meta.badgeColor).toBe('positive') // core IS confirmed
    expect(meta.summary).toContain('已用 FinMind 2026/06/19 的收盤後資料確認')
    expect(meta.summary).toContain('（外資持股尚未確認）') // honest, not silently stale
  })

  it('t0-preliminary still amber with pending count', () => {
    const meta = buildDailyStageMeta({
      analysisStage: 't0-preliminary',
      finmindConfirmation: { pendingCodes: ['ZZ01', 'ZZ02'], shareholdingPendingCodes: [] },
    })
    expect(meta.badgeColor).toBe('amber')
    expect(meta.summary).toContain('2 檔')
  })
})
