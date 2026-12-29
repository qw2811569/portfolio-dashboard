import { describe, expect, it } from 'vitest'
import { generateRevenueAnnouncementEvents } from '../../api/event-calendar.js'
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

  it('preserves stored monthly revenue holdings unless clearEmptyBatchStocks is explicitly true', () => {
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

    // 1. keepCalendarEvents (default safe 2-arg call): preserves stored stocks and detail.
    const kept = keepCalendarEvents(stored, incomingEmpty)
    expect(codesOf(kept[0].stocks)).toEqual(['2330', '2454'])
    expect(kept[0].detail).toContain('關注：')
    expect(kept[0].detail).toContain('2330')
    expect(kept[0].detail).toContain('2454')

    // 2. Stock fetch explicitly ran and returned empty stocks: clears stocks and 關注： summary.
    const cleared = mergeCalendarEvents(stored, incomingEmpty, {
      replaceBatchStocks: true,
      clearEmptyBatchStocks: true,
    })
    expect(cleared[0].stocks).toEqual([])
    expect(cleared[0].detail).not.toContain('2330')
    expect(cleared[0].detail).not.toContain('2454')
    expect(cleared[0].detail).not.toContain('關注：')

    // 3. Market-wide fetch (codes was empty -> clearEmptyBatchStocks: false): preserves stored stocks.
    const marketWide = mergeCalendarEvents(stored, incomingEmpty, {
      replaceBatchStocks: true,
      clearEmptyBatchStocks: false,
    })
    expect(codesOf(marketWide[0].stocks)).toEqual(['2330', '2454'])
    expect(marketWide[0].detail).toContain('關注：')
  })

  it('replaces a cached 2027-02-11 monthly revenue event with 2027-02-15 when merging by month key', () => {
    const stored = [
      normalizeEventRecord({
        id: 'rev-2027-02-11',
        date: '2027-02-11',
        eventDate: '2027-02-11',
        type: 'revenue',
        eventType: 'earnings',
        source: 'auto-calendar',
        title: '2/11 公布截止｜2027/01 月營收（遇假日順延）',
        detail: '原定 2/10，遇假日順延至 2/11 公布截止 · 關注：台積電(2330)',
        stocks: ['2330'],
        status: 'pending',
        pred: 'neutral',
      }),
    ]
    const fresh = generateRevenueAnnouncementEvents('2027-01-12', 45, ['2330', '2882']).map(
      (event) => normalizeEventRecord(event)
    )
    const merged = mergeCalendarEvents(stored, fresh, { replaceBatchStocks: true })
    expect(merged).toHaveLength(1)
    expect(merged[0].date).toBe('2027-02-15')
    expect(merged[0].eventDate).toBe('2027-02-15')
    expect(merged[0].title).toBe('2/15 公布截止｜2027/01 月營收（春節展延）')
    expect(merged[0].detail).toContain('保險業和有保險子公司的公司最晚 2/19')
    expect(merged[0].detail.indexOf('保險業和有保險子公司的公司最晚 2/19')).toBeLessThan(
      merged[0].detail.indexOf(' · 關注：')
    )
    expect(merged[0].detail).toContain('台積電(2330)')
    expect(merged[0].detail).toContain('國泰金(2882)')
    expect(merged[0].detail).not.toContain('2/11')
  })
})
