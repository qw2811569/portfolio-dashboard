// @ts-check
import { describe, expect, it } from 'vitest'
import { getDailyReportEmptyReasonCopy } from '../../src/lib/dailyReportEmptyReasonCopy.js'

const base = { isToday: true, hasReport: false, hasCostBasis: true }

describe('daily report presentation boundary', () => {
  it('keeps unknown and hostile reasons from asserting absence or a numeric verdict', () => {
    for (const reason of [
      'producer-added-later',
      'history-unconfirmed',
      'period-mismatch',
      true,
      false,
      0,
      NaN,
      ['no-report'],
      new Date('2026-10-12'),
      {},
      'constructor',
      '__proto__',
    ]) {
      expect(getDailyReportEmptyReasonCopy({ ...base, dailyReportEmptyReason: reason })).toEqual({
        prefix: '本日損益，',
        accent: '待估',
        suffix: '暫不判斷。',
        subline: '日報狀態未確認；本日損益暫不判斷',
        value: '—',
        asOf: null,
      })
    }
  })

  it('uses the declared reason before freshness, accepts trim, and keeps empty legacy callers unchanged', () => {
    expect(
      getDailyReportEmptyReasonCopy({
        ...base,
        dailyReportEmptyReason: ' no-report ',
        dailyReportFreshness: { emptyReason: 'stale-report' },
      })?.value
    ).toBe('尚無收盤')
    expect(
      getDailyReportEmptyReasonCopy({ ...base, dailyReportFreshness: { emptyReason: 'no-report' } })
        ?.value
    ).toBe('尚無收盤')
    for (const reason of [null, undefined, '', '   '])
      expect(getDailyReportEmptyReasonCopy({ ...base, dailyReportEmptyReason: reason })).toBeNull()
  })

  it('normalizes empty explicit sources before freshness fallback', () => {
    for (const dailyReportEmptyReason of [null, undefined, '', '   ']) {
      expect(
        getDailyReportEmptyReasonCopy({
          ...base,
          dailyReportEmptyReason,
          dailyReportFreshness: { emptyReason: 'producer-added-later' },
        })?.subline
      ).toBe('日報狀態未確認；本日損益暫不判斷')
    }
  })

  it('does not override a real report or cumulative mode', () => {
    expect(
      getDailyReportEmptyReasonCopy({
        ...base,
        hasReport: true,
        dailyReportEmptyReason: 'stale-report',
      })
    ).toBeNull()
    expect(
      getDailyReportEmptyReasonCopy({
        ...base,
        isToday: false,
        dailyReportEmptyReason: 'no-report',
      })
    ).toBeNull()
  })

  it('preserves known no-report copy and only describes zero history without cost basis', () => {
    expect(
      getDailyReportEmptyReasonCopy({ ...base, dailyReportEmptyReason: 'no-report' })?.subline
    ).toBe('尚無完整交易日報；本日損益先不判斷順逆風')
    expect(
      getDailyReportEmptyReasonCopy({
        ...base,
        hasCostBasis: false,
        dailyReportEmptyReason: 'no-report',
      })?.subline
    ).toBe('建立持倉成本後，收盤損益會從完整交易日接上')
  })

  it('preserves rejected-report provenance and never renders an invalid lag or missing date', () => {
    const input = {
      ...base,
      dailyReportEmptyReason: 'stale-report',
      staleReportMonthDay: '6/11',
      dailyReportFreshness: { staleReportTradingDay: '2026/06/11', staleReportTradingDayLag: 22 },
    }
    expect(getDailyReportEmptyReasonCopy(input)).toEqual({
      prefix: '本日損益，',
      accent: '待估',
      suffix: '暫不判斷。',
      subline: '最新完整日報停在 6/11（22 個交易日前）；未採用為本日損益',
      value: '—',
      asOf: { resolvedTradingDay: '2026/06/11', isFallback: true, tradingDayLag: 22 },
    })
    for (const lag of [null, undefined, NaN, Infinity, -1, 1.5, true, [22], '22']) {
      const result = getDailyReportEmptyReasonCopy({
        ...input,
        dailyReportFreshness: { ...input.dailyReportFreshness, staleReportTradingDayLag: lag },
      })
      expect(result?.subline).toBe('最新完整日報停在 6/11；未採用為本日損益')
      expect(result?.asOf?.tradingDayLag).toBeNull()
    }
    expect(getDailyReportEmptyReasonCopy({ ...input, staleReportMonthDay: null })?.subline).toBe(
      '最新完整日報日期未確認；未採用為本日損益'
    )
  })
})
