// @ts-check
import { describe, expect, it } from 'vitest'
import { readReportTodayPnl, summarizeTodayPnlCoverage } from '../../src/lib/dailyPnlAggregate.js'

function makeChanges(count, missingCount, { pricedValue = 100 } = {}) {
  return Array.from({ length: count }, (_, idx) => ({
    code: String(2300 + idx),
    name: `測試${idx}`,
    todayPnl: idx < missingCount ? null : pricedValue,
  }))
}

describe('lib/dailyPnlAggregate', () => {
  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty string', ''],
    ['em-dash', '—'],
  ])('summarizeTodayPnlCoverage treats %s todayPnl as missing', (_label, badPnl) => {
    const row = { code: '2330', name: '台積電' }
    if (badPnl !== undefined) row.todayPnl = badPnl
    const result = summarizeTodayPnlCoverage([row])
    expect(result).toEqual({
      totalTodayPnl: null,
      pricedTodayPnlCount: 0,
      missingTodayPnlCount: 1,
    })
  })

  it('summarizeTodayPnlCoverage parses comma-formatted "1,080" as 1080', () => {
    const result = summarizeTodayPnlCoverage([
      { code: '2330', name: '台積電', todayPnl: '1,080' },
      { code: '2317', name: '鴻海', todayPnl: 0 },
    ])
    expect(result).toEqual({
      totalTodayPnl: 1080,
      pricedTodayPnlCount: 2,
      missingTodayPnlCount: 0,
    })
  })

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty string', ''],
    ['em-dash', '—'],
  ])('readReportTodayPnl treats %s stored totalTodayPnl as null', (_label, badTotal) => {
    const report = { changes: [] }
    if (badTotal !== undefined) report.totalTodayPnl = badTotal
    const res = readReportTodayPnl(report)
    expect(res.totalTodayPnl).toBeNull()
    expect(res.isUnavailable).toBe(false)
    expect(res.coverageUnknown).toBe(true)
    expect(res.coverageSuffix).toBe('')
  })

  it('readReportTodayPnl parses formatted "1,080" stored totalTodayPnl as 1080', () => {
    const res = readReportTodayPnl({
      totalTodayPnl: '1,080',
      pricedTodayPnlCount: 2,
      missingTodayPnlCount: 0,
    })
    expect(res).toEqual({
      totalTodayPnl: 1080,
      pricedTodayPnlCount: 2,
      missingTodayPnlCount: 0,
      isUnavailable: false,
      coverageUnknown: false,
      coverageNote: '',
      coverageSuffix: '',
    })
  })

  it('keeps genuine 0 with complete counts unchanged', () => {
    const res = readReportTodayPnl({
      totalTodayPnl: 0,
      pricedTodayPnlCount: 5,
      missingTodayPnlCount: 0,
    })
    expect(res).toEqual({
      totalTodayPnl: 0,
      pricedTodayPnlCount: 5,
      missingTodayPnlCount: 0,
      isUnavailable: false,
      coverageUnknown: false,
      coverageNote: '',
      coverageSuffix: '',
    })
  })

  it('marks legacy 20-holding all-missing report with stored 0 as unavailable without mutating report', () => {
    const report = {
      id: 'legacy-20-missing',
      totalTodayPnl: 0,
      changes: makeChanges(20, 20),
    }
    const before = structuredClone(report)
    const res = readReportTodayPnl(report)
    expect(res).toEqual({
      totalTodayPnl: null,
      pricedTodayPnlCount: 0,
      missingTodayPnlCount: 20,
      isUnavailable: true,
      coverageUnknown: false,
      coverageNote: '20 檔今日無報價，未計入',
      coverageSuffix: '（20 檔今日無報價，未計入）',
    })
    expect(report).toEqual(before)
  })

  it('keeps stored total (without re-summing) and flags missing count on legacy 5-of-20 missing report', () => {
    const report = {
      id: 'legacy-5-missing',
      totalTodayPnl: 1700,
      changes: makeChanges(20, 5, { pricedValue: 110 }), // sum would be 1650
    }
    const before = structuredClone(report)
    const res = readReportTodayPnl(report)
    expect(res).toEqual({
      totalTodayPnl: 1700,
      pricedTodayPnlCount: 15,
      missingTodayPnlCount: 5,
      isUnavailable: false,
      coverageUnknown: false,
      coverageNote: '5 檔今日無報價，未計入',
      coverageSuffix: '（5 檔今日無報價，未計入）',
    })
    expect(report).toEqual(before)
  })

  it('keeps genuine 0 with missing count suffix on legacy partial-missing report', () => {
    const res = readReportTodayPnl({
      totalTodayPnl: 0,
      changes: makeChanges(20, 5, { pricedValue: 0 }),
    })
    expect(res).toEqual({
      totalTodayPnl: 0,
      pricedTodayPnlCount: 15,
      missingTodayPnlCount: 5,
      isUnavailable: false,
      coverageUnknown: false,
      coverageNote: '5 檔今日無報價，未計入',
      coverageSuffix: '（5 檔今日無報價，未計入）',
    })
  })

  it('uses stored counts verbatim when both are valid (new report)', () => {
    const res = readReportTodayPnl({
      totalTodayPnl: 1700,
      pricedTodayPnlCount: 17,
      missingTodayPnlCount: 3,
      changes: makeChanges(2, 2),
    })
    expect(res).toEqual({
      totalTodayPnl: 1700,
      pricedTodayPnlCount: 17,
      missingTodayPnlCount: 3,
      isUnavailable: false,
      coverageUnknown: false,
      coverageNote: '3 檔今日無報價，未計入',
      coverageSuffix: '（3 檔今日無報價，未計入）',
    })
  })

  it('recounts from changes when only one count field is missing', () => {
    const res = readReportTodayPnl({
      totalTodayPnl: 1700,
      pricedTodayPnlCount: 5,
      changes: makeChanges(8, 3),
    })
    expect(res).toEqual({
      totalTodayPnl: 1700,
      pricedTodayPnlCount: 5,
      missingTodayPnlCount: 3,
      isUnavailable: false,
      coverageUnknown: false,
      coverageNote: '3 檔今日無報價，未計入',
      coverageSuffix: '（3 檔今日無報價，未計入）',
    })
  })

  it('marks coverage unknown when counts and changes are both absent and total is readable', () => {
    const res = readReportTodayPnl({ totalTodayPnl: 2000 })
    expect(res).toEqual({
      totalTodayPnl: 2000,
      pricedTodayPnlCount: null,
      missingTodayPnlCount: null,
      isUnavailable: false,
      coverageUnknown: true,
      coverageNote: '沒存幾檔沒報價',
      coverageSuffix: '（沒存幾檔沒報價）',
    })
  })
})
