import { describe, expect, it } from 'vitest'
import {
  dedupeNormalizedEvents,
  keepCalendarEvents,
  mergeCalendarEvents,
} from '../../src/lib/calendarEventMerge.js'
import { normalizeEventRecord } from '../../src/lib/events.js'

const codesOf = (stocks) =>
  stocks.map((item) => String(item).match(/\d{4,6}[A-Z]?L?/i)?.[0] || item)

describe('lib/calendarEventMerge.js', () => {
  it('never brings a sold holding back into monthly revenue regardless of calendar/cloud arrival order', () => {
    const cloudStored = [
      normalizeEventRecord({
        id: 'rev-2027-01-11',
        date: '2027-01-11',
        eventDate: '2027-01-11',
        type: 'revenue',
        eventType: 'earnings',
        source: 'auto-calendar',
        title: '1/11 公布截止｜2026/12 月營收（遇假日順延）',
        detail:
          '原定 1/10，遇假日順延至 1/11 公布截止 · 關注：台積電(2330)、鴻海(2317)、聯發科(2454)',
        stocks: ['2330', '2317', '2454'],
        status: 'pending',
        pred: 'neutral',
      }),
    ]
    const freshCalendar = [
      normalizeEventRecord({
        id: 'rev-2027-01-11',
        date: '2027-01-11',
        eventDate: '2027-01-11',
        type: 'revenue',
        eventType: 'earnings',
        source: 'auto-calendar',
        title: '1/11 公布截止｜2026/12 月營收（遇假日順延）',
        detail: '原定 1/10，遇假日順延至 1/11 公布截止 · 關注：台積電(2330)、聯發科(2454)',
        stocks: ['2330', '2454'],
        status: 'pending',
        pred: 'neutral',
      }),
    ]

    // Order 1: calendar arrived first, cloud arrives second
    const calendarFirst = keepCalendarEvents(cloudStored, freshCalendar)
    expect(calendarFirst).toHaveLength(1)
    expect(codesOf(calendarFirst[0].stocks)).toEqual(['2330', '2454'])
    expect(calendarFirst[0].detail).not.toContain('2317')

    // Order 2: cloud arrived first, calendar arrives second
    const cloudFirst = mergeCalendarEvents(cloudStored, freshCalendar, {
      replaceBatchStocks: true,
    })
    expect(cloudFirst).toHaveLength(1)
    expect(codesOf(cloudFirst[0].stocks)).toEqual(['2330', '2454'])
    expect(cloudFirst[0].detail).not.toContain('2317')
  })

  it('preserves user predictions and closed records while deduping shareholder meeting headlines', () => {
    const stored = [
      normalizeEventRecord({
        id: 'rev-2027-01-11',
        date: '2027-01-11',
        eventDate: '2027-01-11',
        type: 'revenue',
        eventType: 'earnings',
        source: 'auto-calendar',
        title: '1/11 公布截止｜2026/12 月營收（遇假日順延）',
        detail: '原定 1/10，遇假日順延至 1/11 公布截止 · 關注：台積電(2330)、鴻海(2317)',
        stocks: ['2330', '2317'],
        status: 'pending',
        pred: 'up',
        predReason: '保留預測',
      }),
      normalizeEventRecord({
        id: 'closed-1',
        date: '2026-12-10',
        eventDate: '2026-12-10',
        source: 'auto-calendar',
        title: '已結案事件',
        status: 'closed',
        correct: true,
      }),
    ]
    const incoming = [
      normalizeEventRecord({
        id: 'rev-2027-01-11',
        date: '2027-01-11',
        eventDate: '2027-01-11',
        type: 'revenue',
        eventType: 'earnings',
        source: 'auto-calendar',
        title: '1/11 公布截止｜2026/12 月營收（遇假日順延）',
        detail: '原定 1/10，遇假日順延至 1/11 公布截止 · 關注：台積電(2330)',
        stocks: ['2330'],
        status: 'pending',
        pred: 'neutral',
      }),
      normalizeEventRecord({
        id: 'closed-1',
        date: '2026-12-10',
        eventDate: '2026-12-10',
        source: 'auto-calendar',
        title: '不應覆蓋',
        status: 'pending',
      }),
    ]

    const merged = keepCalendarEvents(stored, incoming)
    expect(codesOf(merged[0].stocks)).toEqual(['2330', '2317'])
    expect(merged[0].pred).toBe('up')
    expect(merged[0].predReason).toBe('保留預測')
    expect(merged[1].title).toBe('已結案事件')
    expect(merged[1].status).toBe('closed')

    const agmDeduped = dedupeNormalizedEvents(
      ['a', 'b', 'c', 'd'].map((suffix) =>
        normalizeEventRecord({
          id: `finmind-news-2330-shareholding-meeting-2027-06-04-${suffix}`,
          date: '2027-06-04',
          eventDate: '2027-06-04',
          type: 'shareholding-meeting',
          eventType: 'shareholding-meeting',
          source: 'finmind-news',
          title: `台積電(2330) 股東會 ${suffix}`,
          stocks: ['2330'],
          status: 'pending',
          pred: 'neutral',
        })
      )
    )
    expect(agmDeduped).toHaveLength(1)
  })

  it('distinguishes marketWideOnly from empty stock holdings for monthly revenue focus', () => {
    const stored = [
      normalizeEventRecord({
        id: 'rev-2027-01-11',
        date: '2027-01-11',
        eventDate: '2027-01-11',
        type: 'revenue',
        eventType: 'earnings',
        source: 'auto-calendar',
        title: '1/11 公布截止｜2026/12 月營收（遇假日順延）',
        detail: '原定 1/10，遇假日順延至 1/11 公布截止 · 關注：台積電(2330)、聯發科(2454)',
        stocks: ['2330', '2454'],
        status: 'pending',
        pred: 'neutral',
      }),
    ]
    const incomingEmpty = [
      normalizeEventRecord({
        id: 'rev-2027-01-11',
        date: '2027-01-11',
        eventDate: '2027-01-11',
        type: 'revenue',
        eventType: 'earnings',
        source: 'auto-calendar',
        title: '1/11 公布截止｜2026/12 月營收（遇假日順延）',
        detail: '原定 1/10，遇假日順延至 1/11 公布截止',
        stocks: [],
        status: 'pending',
        pred: 'neutral',
      }),
    ]

    const marketWideMerge = mergeCalendarEvents(stored, incomingEmpty, {
      replaceBatchStocks: true,
      marketWideOnly: true,
    })
    expect(codesOf(marketWideMerge[0].stocks)).toEqual(['2330', '2454'])
    expect(marketWideMerge[0].detail).toContain('2330')
    expect(marketWideMerge[0].detail).toContain('2454')

    const marketWideKeep = keepCalendarEvents(stored, incomingEmpty, { marketWideOnly: true })
    expect(codesOf(marketWideKeep[0].stocks)).toEqual(['2330', '2454'])

    // All stocks sold (e.g. only ETF held): marketWideOnly=false clears sold stocks and detail.
    const etfOnlyMerge = mergeCalendarEvents(stored, incomingEmpty, {
      replaceBatchStocks: true,
      marketWideOnly: false,
    })
    expect(etfOnlyMerge[0].stocks).toEqual([])
    expect(etfOnlyMerge[0].detail).not.toContain('2330')
    expect(etfOnlyMerge[0].detail).not.toContain('2454')
    expect(etfOnlyMerge[0].detail).not.toContain('關注：')
  })
})
