import { renderHook, act } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { __resetNewsFeedRequestCacheForTests } from '../../src/lib/newsPanelHelpers.js'
import {
  __resetEventCalendarSourceStatusForTests,
  beginEventCalendarSourceStatusCycle,
  buildEventCalendarNotices,
  formatFailedEventSourcesNotice,
  readEventCalendarSourceStatus,
  recordEventCalendarSourceStatus,
} from '../../src/lib/eventCalendarSourceStatus.js'
import { buildCanonicalEventSemanticKey } from '../../src/lib/eventSemanticKey.js'
import {
  dedupeNormalizedEvents,
  mergeNewsEvents,
  useAutoEventCalendar,
} from '../../src/hooks/useAutoEventCalendar.js'
import { normalizeEventRecord } from '../../src/lib/events.js'

describe('hooks/useAutoEventCalendar.js', () => {
  afterEach(() => {
    __resetNewsFeedRequestCacheForTests()
    __resetEventCalendarSourceStatusForTests()
    vi.restoreAllMocks()
    global.fetch = vi.fn()
  })

  it('silently degrades when the optional event calendar request fails', async () => {
    global.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const setNewsEvents = vi.fn()

    const { result } = renderHook(() => useAutoEventCalendar({ setNewsEvents }))
    let events = null

    await act(async () => {
      events = await result.current.fetchAutoEvents(['2330'])
    })

    expect(events).toEqual([])
    expect(setNewsEvents).not.toHaveBeenCalled()
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('can opt into logging event calendar failures for diagnostics', async () => {
    global.fetch = vi.fn().mockRejectedValue(new Error('calendar offline'))
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const { result } = renderHook(() =>
      useAutoEventCalendar({ setNewsEvents: vi.fn(), logFailures: true })
    )

    await act(async () => {
      await result.current.fetchAutoEvents(['2330'])
    })

    expect(warnSpy).toHaveBeenCalledWith('自動事件行事曆載入失敗:', expect.any(Error))
  })

  it('fetches holding event calendars in batches and merges all successful batches', async () => {
    let state = []
    const setNewsEvents = vi.fn((updater) => {
      state = typeof updater === 'function' ? updater(state) : updater
    })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const href = String(url)
      const codes = new URL(href, 'http://localhost').searchParams.get('codes')
      return {
        ok: true,
        json: async () => ({
          generatedAt: '2026-05-10T00:00:00.000Z',
          events: [
            {
              id: `event-${codes}`,
              date: '2026-05-12',
              title: `${codes} 事件`,
              stocks: codes.split(','),
              pred: 'neutral',
              type: 'earnings',
            },
          ],
        }),
      }
    })

    const { result } = renderHook(() =>
      useAutoEventCalendar({ setNewsEvents, batchSize: 2, timeoutMs: 1000 })
    )
    let events = []

    await act(async () => {
      events = await result.current.fetchAutoEvents(['2454', '2330', '2308', '2330'])
    })

    expect(fetchSpy).toHaveBeenCalledTimes(3)
    const urls = fetchSpy.mock.calls.map(([url]) => String(url))
    expect(urls.filter((url) => url.includes('/api/event-calendar'))).toHaveLength(2)
    expect(urls.some((url) => url.includes('fast=1') && url.includes('codes=2308%2C2330'))).toBe(
      true
    )
    expect(urls.some((url) => url.includes('fast=1') && url.includes('codes=2454'))).toBe(true)
    expect(
      urls.some(
        (url) =>
          url.includes('/api/news-feed') &&
          url.includes('codes=2308%2C2330%2C2454') &&
          // Audit 2026-05-18 (Codex R1 PR #159): days=3 → days=8 to align
          // with IndustryNewsCard.maxDayDelta and survive collector lag
          url.includes('days=8')
      )
    ).toBe(true)
    expect(events).toHaveLength(2)
    expect(state).toHaveLength(2)
    expect(state.map((event) => event.id)).toEqual(['event-2308,2330', 'event-2454'])
  })

  it('keeps the starting price and price history of a tracked event when the calendar refreshes', async () => {
    const upstream = {
      id: 'strategic-2330-2026-03-16',
      title: '台積電重大訊息',
      date: '2026-03-16',
      stocks: ['2330'],
      status: 'pending',
      pred: 'up',
      recordType: 'event',
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => ({
        ok: true,
        json: async () =>
          String(url).includes('/api/event-calendar') ? { events: [upstream] } : { items: [] },
      }))
    )
    const tracked = {
      ...upstream,
      status: 'tracking',
      trackingStart: '2026/03/16',
      priceAtEvent: { 2330: 550 },
      priceAtEventDate: '2026-03-16',
      priceHistory: [{ date: '2026/03/17', prices: { 2330: 560 } }],
    }
    let events = [tracked]
    const setNewsEvents = vi.fn((updater) => {
      events = updater(events)
    })
    const { result } = renderHook(() => useAutoEventCalendar({ setNewsEvents }))
    await act(async () => {
      await result.current.fetchAutoEvents(['2330'])
    })

    expect(setNewsEvents).toHaveBeenCalled()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      status: 'tracking',
      priceAtEvent: { 2330: 550 },
      priceAtEventDate: '2026-03-16',
      priceHistory: [{ date: '2026/03/17', prices: { 2330: 560 } }],
    })
  })

  it('merges VM news-feed items into the shared newsEvents stream', async () => {
    let state = []
    const setNewsEvents = vi.fn((updater) => {
      state = typeof updater === 'function' ? updater(state) : updater
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const href = String(url)
      if (href.includes('/api/news-feed')) {
        return {
          ok: true,
          json: async () => ({
            collectedAt: '2026-05-10T08:00:00.000Z',
            items: [
              {
                title: '台積電先進封裝接單升溫',
                description: '供應鏈指出 CoWoS 需求延續。',
                link: 'https://example.com/tsmc-cowos',
                pubDate: '2026-05-10T07:30:00.000Z',
                source: '經濟日報',
                relatedStocks: [{ code: '2330', name: '台積電' }],
                qualityTier: 'editorial-opinion',
                qualityFlags: [],
                qualityPolicyMode: 'enforce',
              },
              {
                title: '央行理監事會議牽動台股資金面',
                description: '市場關注利率與匯率政策。',
                link: 'https://example.com/cbc-policy',
                pubDate: '2026-05-10T06:30:00.000Z',
                source: '央行',
                relatedStocks: [],
                marketContext: true,
              },
            ],
          }),
        }
      }

      return {
        ok: true,
        json: async () => ({
          generatedAt: '2026-05-10T00:00:00.000Z',
          events: [
            {
              id: 'calendar-2330',
              date: '2026-05-12',
              title: '台積電法說會',
              stocks: ['2330'],
              pred: 'neutral',
              type: 'earnings',
            },
          ],
        }),
      }
    })

    const { result } = renderHook(() =>
      useAutoEventCalendar({ setNewsEvents, batchSize: 2, timeoutMs: 1000 })
    )
    let events = []

    await act(async () => {
      events = await result.current.fetchAutoEvents(['2330'])
    })

    const newsEvent = state.find((event) => event.id.startsWith('news-feed-'))
    const macroEvent = state.find((event) => event.marketContext === true)
    expect(events).toHaveLength(3)
    expect(newsEvent).toMatchObject({
      recordType: 'news',
      eventType: 'informational',
      source: '經濟日報',
      canonicalSource: 'news-feed',
      title: '台積電先進封裝接單升溫',
      qualityTier: 'editorial-opinion',
      qualityPolicyMode: 'enforce',
    })
    expect(newsEvent.stocks.join(' ')).toContain('2330')
    expect(macroEvent).toMatchObject({
      recordType: 'news',
      eventType: 'informational',
      source: '央行',
      title: '央行理監事會議牽動台股資金面',
      stocks: [],
      marketContext: true,
    })
  })

  it.each(['off', 'shadow', 'enforce'])(
    'preserves per-item quality policy when response policy is %s',
    async (mode) => {
      let state = []
      const setNewsEvents = (updater) => {
        state = typeof updater === 'function' ? updater(state) : updater
      }
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => ({
        ok: true,
        json: async () =>
          String(url).includes('/api/news-feed')
            ? {
                qualityPolicyMode: mode,
                collectedAt: '2026-05-10T08:00:00.000Z',
                items: [
                  {
                    title: '台積電未分類新聞',
                    link: 'https://example.com/unclassified',
                    pubDate: '2026-05-10T07:30:00.000Z',
                    relatedStocks: [{ code: '2330' }],
                  },
                  {
                    title: '台積電已分類新聞',
                    link: 'https://example.com/classified',
                    pubDate: '2026-05-10T07:00:00.000Z',
                    relatedStocks: [{ code: '2330' }],
                    qualityPolicyMode: 'shadow',
                  },
                ],
              }
            : { events: [] },
      }))
      const { result } = renderHook(() => useAutoEventCalendar({ setNewsEvents }))
      await act(async () => {
        await result.current.fetchAutoEvents(['2330'])
      })
      expect(state.map(({ title, qualityPolicyMode }) => ({ title, qualityPolicyMode }))).toEqual([
        { title: '台積電未分類新聞', qualityPolicyMode: '' },
        { title: '台積電已分類新聞', qualityPolicyMode: 'shadow' },
      ])
    }
  )

  it('keeps later batches when one batch times out', async () => {
    let state = []
    const setNewsEvents = vi.fn((updater) => {
      state = typeof updater === 'function' ? updater(state) : updater
    })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const codes = new URL(String(url), 'http://localhost').searchParams.get('codes')
      if (codes === '2330') throw new Error('batch timeout')
      return {
        ok: true,
        json: async () => ({
          generatedAt: '2026-05-10T00:00:00.000Z',
          events: [
            {
              id: `event-${codes}`,
              date: '2026-05-12',
              title: `${codes} 事件`,
              stocks: [codes],
              pred: 'neutral',
              type: 'earnings',
            },
          ],
        }),
      }
    })

    const { result } = renderHook(() =>
      useAutoEventCalendar({ setNewsEvents, batchSize: 1, logFailures: true, timeoutMs: 1000 })
    )

    await act(async () => {
      await result.current.fetchAutoEvents(['2330', '2454'])
    })

    expect(state.map((event) => event.id)).toEqual(['event-2454'])
    expect(warnSpy).toHaveBeenCalledWith('自動事件行事曆載入失敗:', expect.any(Error))
  })

  it('SCAN-R5: drops event merges when the portfolio switches mid-flight (no cross-portfolio contamination)', async () => {
    let resolveBatch
    const batchGate = new Promise((resolve) => {
      resolveBatch = resolve
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      batchGate.then(() => ({
        ok: true,
        json: async () => ({
          generatedAt: '2026-05-10T00:00:00.000Z',
          events: [{ id: 'event-A', date: '2026-05-12', title: 'A 事件', stocks: ['2330'] }],
        }),
      }))
    )
    const setNewsEvents = vi.fn()
    const { result, rerender } = renderHook(
      ({ pid }) => useAutoEventCalendar({ setNewsEvents, activePortfolioId: pid }),
      { initialProps: { pid: 'portfolio-A' } }
    )

    let pending
    // Start the fan-out for A (its awaits suspend on batchGate, so this act returns without resolving it).
    await act(async () => {
      pending = result.current.fetchAutoEvents(['2330'])
    })
    // Switch to B in its OWN act so the ref-updating effect flushes before the batch resolves.
    await act(async () => {
      rerender({ pid: 'portfolio-B' })
    })
    // Now let A's batch (and feed) resolve — the guard must see the ref is now B and drop the merge.
    await act(async () => {
      resolveBatch()
      await pending
    })

    // A's events must never merge into B's live newsEvents (would be persisted to A on switch-back).
    expect(setNewsEvents).not.toHaveBeenCalled()
  })

  it('merges same event across changed source IDs without duplicating or losing user predictions and observed prices', async () => {
    const existing = {
      id: 'finmind-dividend-2330-ex-dividend-2027-01-04',
      date: '2027-01-04',
      eventDate: '2027-01-04',
      title: '台積電(2330) 除息',
      source: 'finmind-dividend',
      eventType: 'ex-dividend',
      stocks: ['台積電 2330'],
      status: 'tracking',
      pred: 'up',
      predReason: '看好填息',
      trackingStart: '2027/01/04',
      priceAtEvent: { 2330: 1000 },
      priceAtEventDate: '2027-01-04',
      priceAtEventBefore: { 2330: 995 },
      priceHistory: [{ date: '2027/01/05', prices: { 2330: 1010 } }],
    }
    const manualEvent = {
      id: 'user-custom-1',
      date: '2027-01-04',
      eventDate: '2027-01-04',
      title: '台積電(2330) 除息',
      eventType: 'ex-dividend',
      stocks: ['台積電 2330'],
      status: 'pending',
      pred: 'down',
      predReason: '使用者筆記',
    }
    const closedEvent = {
      id: 'rev-2027-01-10',
      date: '2027-01-10',
      eventDate: '2027-01-10',
      title: '1/10 公布｜2026/12 月營收',
      source: 'auto-calendar',
      eventType: 'earnings',
      status: 'closed',
      exitDate: '2027-01-10',
      correct: null,
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => ({
        ok: true,
        json: async () =>
          String(url).includes('/api/event-calendar')
            ? {
                sourceStatus: {
                  'mof-calendar': { status: 'failed', count: 0, label: '財政部' },
                },
                events: [
                  {
                    id: 'twse-ex-rights-2330-2027-01-04',
                    date: '2027-01-04',
                    eventDate: '2027-01-04',
                    title: '台積電(2330) 除息',
                    source: 'twse-ex-rights',
                    eventType: 'ex-dividend',
                    stocks: ['2330'],
                    status: 'pending',
                    pred: 'neutral',
                  },
                  {
                    id: 'rev-2027-01-11',
                    date: '2027-01-11',
                    eventDate: '2027-01-11',
                    title: '1/11 公布截止｜2026/12 月營收（遇假日順延）',
                    source: 'auto-calendar',
                    eventType: 'earnings',
                    status: 'pending',
                    pred: 'neutral',
                  },
                ],
              }
            : { items: [] },
      }))
    )

    let state = [existing, manualEvent, closedEvent]
    const setNewsEvents = vi.fn((updater) => {
      state = typeof updater === 'function' ? updater(state) : updater
    })
    const { result } = renderHook(() => useAutoEventCalendar({ setNewsEvents }))
    await act(async () => {
      await result.current.fetchAutoEvents(['2330'])
    })

    // Still exactly 3 records: no duplicate for 2330 dividend, no duplicate for rolled monthly revenue!
    expect(state).toHaveLength(3)
    expect(state[0]).toMatchObject({
      id: 'finmind-dividend-2330-ex-dividend-2027-01-04',
      source: 'twse-ex-rights',
      status: 'tracking',
      pred: 'up',
      predReason: '看好填息',
      priceAtEvent: { 2330: 1000 },
      priceAtEventDate: '2027-01-04',
      priceAtEventBefore: { 2330: 995 },
    })
    // Manual event untouched
    expect(state[1]).toEqual(manualEvent)
    // Closed event untouched
    expect(state[2]).toEqual(closedEvent)
    // Source status recorded
    expect(readEventCalendarSourceStatus().sourceStatus['mof-calendar']).toMatchObject({
      status: 'failed',
      label: '財政部',
    })
  })

  it('merges an estimated CPI event with the official CPI date without duplicating or losing prediction', async () => {
    const estimatedCpi = {
      id: 'dgbas-cpi-2026-11-06',
      date: '2026-11-06',
      eventDate: '2026-11-06',
      title: '2026/10 CPI / PPI 公布（預估）',
      detail: '官方日期還沒公布，暫依主計總處慣例次月第 5 個工作日推算。',
      source: 'dgbas-calendar',
      eventType: 'macro',
      type: 'macro',
      stocks: [],
      status: 'pending',
      pred: 'down',
      predReason: '擔心通膨偏高',
      estimated: true,
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => ({
        ok: true,
        json: async () =>
          String(url).includes('/api/event-calendar')
            ? {
                sourceStatus: {},
                events: [
                  {
                    id: 'dgbas-cpi-2026-11-05',
                    date: '2026-11-05',
                    eventDate: '2026-11-05',
                    title: '2026/10 CPI / PPI 公布',
                    detail: '行政院主計總處預告日曆公布之物價指數（CPI / PPI）發布時點。',
                    source: 'dgbas-calendar',
                    eventType: 'macro',
                    type: 'macro',
                    stocks: [],
                    status: 'pending',
                    pred: 'neutral',
                    estimated: false,
                  },
                ],
              }
            : { items: [] },
      }))
    )

    let state = [estimatedCpi]
    const setNewsEvents = vi.fn((updater) => {
      state = typeof updater === 'function' ? updater(state) : updater
    })
    const { result } = renderHook(() => useAutoEventCalendar({ setNewsEvents }))
    await act(async () => {
      await result.current.fetchAutoEvents(['2330'])
    })

    expect(state).toHaveLength(1)
    expect(state[0]).toMatchObject({
      date: '2026-11-05',
      title: '2026/10 CPI / PPI 公布',
      pred: 'down',
      predReason: '擔心通膨偏高',
      estimated: false,
    })
  })

  it('never merges distinct news articles or overwrites a scheduled event with same-day news', () => {
    const apply = (prev, batch) => {
      let state = prev
      mergeNewsEvents(
        (updater) => {
          state = typeof updater === 'function' ? updater(state) : updater
        },
        dedupeNormalizedEvents(
          batch.map((e) =>
            normalizeEventRecord({
              ...e,
              eventDate: e.eventDate || e.date,
              sourceUpdatedAt: '2026-12-23T10:00:00Z',
            })
          )
        )
      )
      return state
    }

    const newsItem = (id, title, extra = {}) => ({
      id,
      date: '2026-12-23',
      type: 'news',
      recordType: 'news',
      source: 'rss-test',
      title,
      stocks: ['2330'],
      link: `https://example.com/${id}`,
      pred: 'neutral',
      ...extra,
    })

    // Two distinct conference news articles on same day stay 2 records
    const confNews = apply(
      [],
      [
        newsItem('n1', '台積電法說會前瞻：毛利率看 60%'),
        newsItem('n2', '外資看台積電法說會：目標價上調'),
      ]
    )
    expect(confNews).toHaveLength(2)
    expect(confNews.map((e) => e.id)).toEqual(['n1', 'n2'])

    // Scheduled MOPS conference + same-day conference news remain 2 separate records; event untouched
    const scheduled = normalizeEventRecord({
      id: 'mops-conf-2330-20270114',
      date: '2027-01-14',
      eventDate: '2027-01-14',
      type: 'conference',
      eventType: 'conference',
      source: 'mops',
      title: '台積電(2330) 法說會',
      link: 'https://mops.twse.com.tw/mops/#/web/t100sb02_1',
      stocks: ['2330'],
      pred: 'up',
      status: 'pending',
    })
    const confAndNews = apply(
      [scheduled],
      [newsItem('n3', '台積電法說會登場，股價先跌 2%', { date: '2027-01-14' })]
    )
    expect(confAndNews).toHaveLength(2)
    expect(confAndNews[0]).toMatchObject({
      id: 'mops-conf-2330-20270114',
      source: 'mops',
      title: '台積電(2330) 法說會',
      link: 'https://mops.twse.com.tw/mops/#/web/t100sb02_1',
      pred: 'up',
    })
    expect(confAndNews[1]).toMatchObject({
      id: 'n3',
      source: 'rss-test',
      title: '台積電法說會登場，股價先跌 2%',
    })

    // Two distinct ex-dividend news articles on same day stay 2 records
    const divNews = apply(
      [],
      [
        newsItem('n4', '聯發科除息 24.5 元，填息行情啟動', {
          stocks: ['2454'],
          eventType: 'ex-dividend',
        }),
        newsItem('n5', '聯發科除息日外資賣超', {
          stocks: ['2454'],
          eventType: 'ex-dividend',
        }),
      ]
    )
    expect(divNews).toHaveLength(2)
    expect(divNews.map((e) => e.id)).toEqual(['n4', 'n5'])
  })

  it('unions stocks and rebuilds holding summary across batches for revenue, dividend-season and earnings deadlines', () => {
    const apply = (prev, batch) => {
      let state = prev
      mergeNewsEvents(
        (updater) => {
          state = typeof updater === 'function' ? updater(state) : updater
        },
        dedupeNormalizedEvents(batch.map((e) => normalizeEventRecord(e)))
      )
      return state
    }

    const revBatch = (stocks, summary) => [
      {
        id: 'rev-2027-01-11',
        date: '2027-01-11',
        eventDate: '2027-01-11',
        type: 'revenue',
        eventType: 'earnings',
        source: 'auto-calendar',
        title: '1/11 公布截止｜2026/12 月營收（遇假日順延）',
        detail: `原定 1/10，遇假日順延至 1/11 公布截止 · 關注：${summary}`,
        stocks,
        status: 'pending',
        pred: 'neutral',
      },
    ]

    let state = []
    state = apply(
      state,
      revBatch(
        ['2330', '2317', '2454', '2308', '2382'],
        '台積電(2330)、鴻海(2317)、聯發科(2454) 等 5 檔'
      )
    )
    state = apply(
      state,
      revBatch(
        ['2412', '2881', '2882', '3711', '3231'],
        '中華電(2412)、富邦金(2881)、國泰金(2882) 等 5 檔'
      )
    )
    state = apply(state, revBatch(['1301', '2002'], '1301、2002'))

    const codesOf = (stocks) =>
      stocks.map((item) => String(item).match(/\d{4,6}[A-Z]?L?/i)?.[0] || item)
    expect(state).toHaveLength(1)
    expect(codesOf(state[0].stocks)).toEqual([
      '2330',
      '2317',
      '2454',
      '2308',
      '2382',
      '2412',
      '2881',
      '2882',
      '3711',
      '3231',
      '1301',
      '2002',
    ])
    expect(state[0].detail).toContain('台積電(2330)、鴻海(2317)、聯發科(2454) 等 12 檔')
    expect(state[0].sub).toBe(state[0].detail)

    // Dividend season & earnings deadline union
    let seasonState = apply(
      [],
      [
        {
          id: 'div-season-2027',
          date: '2027-07-01',
          eventDate: '2027-07-01',
          type: 'dividend',
          eventType: 'ex-dividend',
          source: 'auto-calendar',
          title: '2027 除權息旺季開始',
          detail: '7-8 月為台股除權息旺季，關注 台積電(2330)、鴻海(2317) 的除權息日程與填息表現',
          stocks: ['2330', '2317'],
          status: 'pending',
          pred: 'neutral',
        },
        {
          id: 'earnings-2027-05-17',
          date: '2027-05-17',
          eventDate: '2027-05-17',
          type: 'earnings',
          eventType: 'earnings',
          source: 'auto-calendar',
          title: '2027 Q1 季報公布截止',
          detail: '原定 5/15，遇假日順延至 5/17 財報公布截止',
          stocks: ['2330', '2317'],
          status: 'pending',
          pred: 'neutral',
        },
      ]
    )
    seasonState = apply(seasonState, [
      {
        id: 'div-season-2027',
        date: '2027-07-01',
        eventDate: '2027-07-01',
        type: 'dividend',
        eventType: 'ex-dividend',
        source: 'auto-calendar',
        title: '2027 除權息旺季開始',
        detail: '7-8 月為台股除權息旺季，關注 聯發科(2454)、台達電(2308) 的除權息日程與填息表現',
        stocks: ['2454', '2308'],
        status: 'pending',
        pred: 'neutral',
      },
      {
        id: 'earnings-2027-05-17',
        date: '2027-05-17',
        eventDate: '2027-05-17',
        type: 'earnings',
        eventType: 'earnings',
        source: 'auto-calendar',
        title: '2027 Q1 季報公布截止',
        detail: '原定 5/15，遇假日順延至 5/17 財報公布截止',
        stocks: ['2454', '2308'],
        status: 'pending',
        pred: 'neutral',
      },
    ])
    expect(seasonState).toHaveLength(2)
    expect(codesOf(seasonState[0].stocks)).toEqual(['2330', '2317', '2454', '2308'])
    expect(seasonState[0].detail).toContain('台積電(2330)、鴻海(2317)、聯發科(2454) 等 4 檔')
    expect(codesOf(seasonState[1].stocks)).toEqual(['2330', '2317', '2454', '2308'])
  })

  it('keeps the worst sourceStatus across batches within one cycle and resets on the next cycle', () => {
    beginEventCalendarSourceStatusCycle()
    // Batch 1: finmind-news failed + event-calendar HTTP 500
    recordEventCalendarSourceStatus({
      sourceStatus: {
        'finmind-news': { status: 'failed', label: 'FinMind 新聞' },
        'event-calendar': { status: 'failed', label: '事件行事曆' },
      },
    })
    // Batch 4: finmind-news ok and response succeeded (no event-calendar error key)
    recordEventCalendarSourceStatus({
      sourceStatus: {
        'finmind-news': { status: 'ok', label: 'FinMind 新聞', count: 2 },
        'dgbas-calendar': { status: 'ok', label: '主計總處', count: 1 },
      },
    })
    const mid = readEventCalendarSourceStatus().sourceStatus
    expect(mid['finmind-news'].status).toBe('failed')
    expect(mid['event-calendar'].status).toBe('failed')
    expect(formatFailedEventSourcesNotice(mid)).toContain('FinMind 新聞')
    expect(formatFailedEventSourcesNotice(mid)).toContain('事件行事曆')

    // Next refresh cycle clears prior failures when every source succeeds
    beginEventCalendarSourceStatusCycle()
    recordEventCalendarSourceStatus({
      sourceStatus: {
        'finmind-news': { status: 'ok', label: 'FinMind 新聞', count: 2 },
        'dgbas-calendar': { status: 'ok', label: '主計總處', count: 1 },
      },
    })
    const after = readEventCalendarSourceStatus().sourceStatus
    expect(after['finmind-news'].status).toBe('ok')
    expect(after['event-calendar']).toBeUndefined()
    expect(formatFailedEventSourcesNotice(after)).toBe('')
  })

  it('preserves production-style legacy records (id, prediction, baseline price, and closed record verbatim)', () => {
    const legacyTracked = normalizeEventRecord({
      id: 'legacy-div-2330-20261215',
      date: '2026-12-15',
      eventDate: '2026-12-15',
      source: 'finmind-dividend',
      eventType: 'ex-dividend',
      title: '台積電(2330) 除息',
      stocks: ['2330'],
      status: 'tracking',
      pred: 'up',
      predReason: '舊紀錄預測',
      priceAtEvent: { 2330: 980 },
      priceAtEventDate: '2026-12-15',
      priceAtEventBefore: { 2330: 975 },
    })
    const legacyClosed = normalizeEventRecord({
      id: 'rev-2026-12-10',
      date: '2026-12-10',
      eventDate: '2026-12-10',
      source: 'auto-calendar',
      eventType: 'earnings',
      title: '12/10 公布｜2026/11 月營收',
      detail: '已結案原始說明',
      stocks: ['2330', '2317'],
      status: 'closed',
      exitDate: '2026-12-10',
      actual: 'supported',
      correct: true,
    })
    const closedSnapshot = JSON.stringify(legacyClosed)

    let state = [legacyTracked, legacyClosed]
    mergeNewsEvents(
      (updater) => {
        state = typeof updater === 'function' ? updater(state) : updater
      },
      dedupeNormalizedEvents([
        normalizeEventRecord({
          id: 'twse-ex-rights-2330-2026-12-15',
          date: '2026-12-15',
          eventDate: '2026-12-15',
          source: 'twse-ex-rights',
          eventType: 'ex-dividend',
          title: '台積電(2330) 除息',
          stocks: ['2330'],
          status: 'pending',
          pred: 'neutral',
        }),
        normalizeEventRecord({
          id: 'rev-2026-12-11',
          date: '2026-12-11',
          eventDate: '2026-12-11',
          source: 'auto-calendar',
          eventType: 'earnings',
          title: '12/11 公布截止｜2026/11 月營收（遇假日順延）',
          detail: '新版說明',
          stocks: ['2330', '2454'],
          status: 'pending',
          pred: 'neutral',
        }),
      ])
    )

    expect(state).toHaveLength(2)
    expect(state[0]).toMatchObject({
      id: 'legacy-div-2330-20261215',
      pred: 'up',
      predReason: '舊紀錄預測',
      priceAtEvent: { 2330: 980 },
      priceAtEventDate: '2026-12-15',
      priceAtEventBefore: { 2330: 975 },
    })
    expect(JSON.stringify(state[1])).toBe(closedSnapshot)
  })

  it('drops sold holdings from neutral pending auto monthly-revenue events via fetchAutoEvents', async () => {
    let state = [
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
        pred: 'neutral',
      }),
    ]
    const setNewsEvents = (updater) => {
      state = typeof updater === 'function' ? updater(state) : updater
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => ({
        ok: true,
        json: async () =>
          String(url).includes('/api/event-calendar')
            ? {
                sourceStatus: {},
                events: [
                  {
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
                  },
                ],
              }
            : { items: [] },
      }))
    )

    // 2317 was sold; full hook refresh replaces stocks on a neutral pending event
    const { result } = renderHook(() => useAutoEventCalendar({ setNewsEvents }))
    await act(async () => {
      await result.current.fetchAutoEvents(['2330'])
    })

    expect(state).toHaveLength(1)
    expect(state[0].stocks.map((s) => String(s).match(/\d{4}/)?.[0])).toEqual(['2330'])
    expect(state[0].detail).toContain('關注：台積電(2330)')
    expect(state[0].detail).not.toContain('2317')
  })

  it('never shrinks stock list on predicted or tracking events even when replaceBatchStocks is true', () => {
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
    ]
    const codesOf = (stocks) => stocks.map((s) => String(s).match(/\d{4}/)?.[0])

    let predictedState = [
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
        predReason: '看好營收',
      }),
    ]
    mergeNewsEvents(
      (updater) => {
        predictedState = typeof updater === 'function' ? updater(predictedState) : updater
      },
      incoming,
      { replaceBatchStocks: true }
    )
    expect(codesOf(predictedState[0].stocks)).toEqual(['2330', '2317'])
    expect(predictedState[0].detail).toContain('鴻海(2317)')
    expect(predictedState[0].pred).toBe('up')
    expect(predictedState[0].predReason).toBe('看好營收')

    let trackingState = [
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
        status: 'tracking',
        pred: 'neutral',
        priceAtEvent: { 2330: 1000, 2317: 200 },
      }),
    ]
    mergeNewsEvents(
      (updater) => {
        trackingState = typeof updater === 'function' ? updater(trackingState) : updater
      },
      incoming,
      { replaceBatchStocks: true }
    )
    expect(codesOf(trackingState[0].stocks)).toEqual(['2330', '2317'])
    expect(trackingState[0].detail).toContain('鴻海(2317)')
    expect(trackingState[0].priceAtEvent).toEqual({ 2330: 1000, 2317: 200 })
  })

  it('replaces auto monthly-revenue stocks only when every batch succeeds, preserving full list on batch timeout or HTTP error', async () => {
    const labelByCode = {
      2308: '台達電(2308)',
      2317: '鴻海(2317)',
      2330: '台積電(2330)',
      2454: '聯發科(2454)',
    }
    const buildRevEvent = (codes) => ({
      id: 'rev-2027-01-11',
      date: '2027-01-11',
      eventDate: '2027-01-11',
      type: 'revenue',
      eventType: 'earnings',
      source: 'auto-calendar',
      title: '1/11 公布截止｜2026/12 月營收（遇假日順延）',
      detail: `原定 1/10，遇假日順延至 1/11 公布截止 · 關注：${codes
        .map((c) => labelByCode[c] || c)
        .join('、')}`,
      stocks: codes,
      status: 'pending',
      pred: 'neutral',
    })
    const makeInitialState = (overrides = {}) => [
      normalizeEventRecord({
        ...buildRevEvent(['2317', '2330', '2454']),
        ...overrides,
      }),
    ]
    const codesOf = (stocks) => stocks.map((s) => String(s).match(/\d{4}/)?.[0])
    const makeBatchFetch = (onBatch) =>
      vi.fn(async (url) => {
        const str = String(url)
        if (!str.includes('/api/event-calendar')) {
          return { ok: true, json: async () => ({ items: [] }) }
        }
        const codes = new URL(str, 'http://localhost').searchParams
          .get('codes')
          .split(',')
          .filter(Boolean)
        return onBatch(codes)
      })

    // Case 1: Batch 0 (2317, 2330) throws/times out, Batch 1 (2454) succeeds -> keep 2317 & 2330
    let state = makeInitialState()
    vi.stubGlobal(
      'fetch',
      makeBatchFetch((codes) => {
        if (codes.includes('2317')) throw new DOMException('timed out', 'TimeoutError')
        return {
          ok: true,
          json: async () => ({ sourceStatus: {}, events: [buildRevEvent(codes)] }),
        }
      })
    )
    const { result: r1 } = renderHook(() =>
      useAutoEventCalendar({
        batchSize: 2,
        setNewsEvents: (updater) => {
          state = typeof updater === 'function' ? updater(state) : updater
        },
      })
    )
    await act(async () => {
      await r1.current.fetchAutoEvents(['2330', '2317', '2454'])
    })
    expect(codesOf(state[0].stocks)).toEqual(['2317', '2330', '2454'])

    // Case 2: Batch 0 (2317, 2330) returns HTTP 500, Batch 1 (2454) succeeds -> keep 2317 & 2330
    state = makeInitialState()
    vi.stubGlobal(
      'fetch',
      makeBatchFetch((codes) => {
        if (codes.includes('2317')) return { ok: false, status: 500, json: async () => ({}) }
        return {
          ok: true,
          json: async () => ({ sourceStatus: {}, events: [buildRevEvent(codes)] }),
        }
      })
    )
    const { result: r2 } = renderHook(() =>
      useAutoEventCalendar({
        batchSize: 2,
        setNewsEvents: (updater) => {
          state = typeof updater === 'function' ? updater(state) : updater
        },
      })
    )
    await act(async () => {
      await r2.current.fetchAutoEvents(['2330', '2317', '2454'])
    })
    expect(codesOf(state[0].stocks)).toEqual(['2317', '2330', '2454'])

    // Case 3: Batch 0 (2317, 2330) succeeds, Batch 1 (2454) throws/times out -> keep 2454
    state = makeInitialState()
    vi.stubGlobal(
      'fetch',
      makeBatchFetch((codes) => {
        if (codes.includes('2454')) throw new DOMException('timed out', 'TimeoutError')
        return {
          ok: true,
          json: async () => ({ sourceStatus: {}, events: [buildRevEvent(codes)] }),
        }
      })
    )
    const { result: r3 } = renderHook(() =>
      useAutoEventCalendar({
        batchSize: 2,
        setNewsEvents: (updater) => {
          state = typeof updater === 'function' ? updater(state) : updater
        },
      })
    )
    await act(async () => {
      await r3.current.fetchAutoEvents(['2330', '2317', '2454'])
    })
    expect(codesOf(state[0].stocks)).toEqual(['2317', '2330', '2454'])

    // Case 4: All batches succeed after selling 2317 -> neutral pending event drops 2317
    state = makeInitialState()
    vi.stubGlobal(
      'fetch',
      makeBatchFetch((codes) => ({
        ok: true,
        json: async () => ({ sourceStatus: {}, events: [buildRevEvent(codes)] }),
      }))
    )
    const { result: r4 } = renderHook(() =>
      useAutoEventCalendar({
        batchSize: 2,
        setNewsEvents: (updater) => {
          state = typeof updater === 'function' ? updater(state) : updater
        },
      })
    )
    await act(async () => {
      await r4.current.fetchAutoEvents(['2330', '2308', '2454'])
    })
    expect(codesOf(state[0].stocks)).toEqual(['2308', '2330', '2454'])
    expect(state[0].detail).not.toContain('2317')

    // Case 5: All batches succeed after selling 2317, but event has prediction -> keeps 2317
    state = makeInitialState({ pred: 'up', predReason: '我寫的' })
    const { result: r5 } = renderHook(() =>
      useAutoEventCalendar({
        batchSize: 2,
        setNewsEvents: (updater) => {
          state = typeof updater === 'function' ? updater(state) : updater
        },
      })
    )
    await act(async () => {
      await r5.current.fetchAutoEvents(['2330', '2308', '2454'])
    })
    expect(codesOf(state[0].stocks)).toEqual(['2317', '2330', '2454', '2308'])
    expect(state[0].pred).toBe('up')
    expect(state[0].predReason).toBe('我寫的')
  })

  it('toggles loading state during fetchAutoEvents and records dailySnapshot metadata', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => ({
        ok: true,
        json: async () =>
          String(url).includes('/api/event-calendar')
            ? {
                dailySnapshot: {
                  status: 'stale',
                  snapshotDate: '2026-12-16',
                  expectedTradingDay: '2026-12-23',
                },
                sourceStatus: {
                  mops: { status: 'not_checked', count: 0, label: 'MOPS 公告' },
                },
                events: [],
              }
            : { items: [] },
      }))
    )

    const { result } = renderHook(() => useAutoEventCalendar({ setNewsEvents: vi.fn() }))
    await act(async () => {
      await result.current.fetchAutoEvents(['2330'])
    })

    const status = readEventCalendarSourceStatus()
    expect(status.loading).toBe(false)
    expect(status.dailySnapshot).toMatchObject({ status: 'stale', snapshotDate: '2026-12-16' })
    expect(status.sourceStatus.mops.status).toBe('not_checked')
  })

  it('collapses multiple derived conference headlines for the same stock and day into one event while keeping user prediction and distinct news articles', async () => {
    const day1Confs = [
      '台積電1月14日法說會 市場聚焦三大重點',
      '台積電法說會1月14日登場 法人估毛利率',
      '外資：台積電1月14日法說會有三大看點',
      '台積電1月14日法說會前 供應鏈先卡位',
    ].map((title, idx) => ({
      id: `finmind-news-2330-earnings-2027-01-14-2330 ${title}`.slice(0, 56) + idx,
      date: '2027-01-14',
      eventDate: '2027-01-14',
      type: 'earnings',
      eventType: 'earnings',
      catalystType: 'conference',
      source: 'finmind-news',
      title: '台積電(2330) 法說會',
      detail: title,
      stocks: ['2330'],
      status: 'pending',
      pred: 'neutral',
      link: `https://example.com/${idx}`,
    }))
    const realNews = [
      {
        id: 'finmind-news-2330-2027-01-11-1',
        date: '2027-01-11',
        type: 'news',
        source: 'finmind-news',
        title: '台積電法說會前瞻 A',
        stocks: ['2330'],
        link: 'https://example.com/news-a',
      },
      {
        id: 'finmind-news-2330-2027-01-11-2',
        date: '2027-01-11',
        type: 'news',
        source: 'finmind-news',
        title: '台積電法說會前瞻 B',
        stocks: ['2330'],
        link: 'https://example.com/news-b',
      },
    ]

    let payloadEvents = [...day1Confs, ...realNews]
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => ({
        ok: true,
        json: async () =>
          String(url).includes('/api/event-calendar')
            ? { sourceStatus: {}, events: payloadEvents }
            : { items: [] },
      }))
    )

    let state = []
    const setNewsEvents = (updater) => {
      state = typeof updater === 'function' ? updater(state) : updater
    }
    const { result } = renderHook(() => useAutoEventCalendar({ setNewsEvents }))
    await act(async () => {
      await result.current.fetchAutoEvents(['2330'])
    })

    const confDay1 = state.filter((e) => e.title === '台積電(2330) 法說會')
    const newsDay1 = state.filter((e) => e.recordType === 'news')
    expect(confDay1).toHaveLength(1)
    expect(newsDay1).toHaveLength(2)

    const originalId = confDay1[0].id
    state = state.map((e) =>
      e.id === originalId
        ? {
            ...e,
            pred: 'up',
            predReason: '我看好',
            status: 'tracking',
            trackingStart: '2027/01/11',
            priceAtEvent: { 2330: 1000 },
          }
        : e
    )

    // Day 2: new headlines with different ids for the same 2027-01-14 meeting
    payloadEvents = [
      {
        id: 'finmind-news-2330-earnings-2027-01-14-new-1',
        date: '2027-01-14',
        eventDate: '2027-01-14',
        type: 'earnings',
        eventType: 'earnings',
        catalystType: 'conference',
        source: 'finmind-news',
        title: '台積電(2330) 法說會',
        detail: '台積電1/14法說會倒數 資本支出是焦點',
        stocks: ['2330'],
        status: 'pending',
        pred: 'neutral',
      },
      {
        id: 'finmind-news-2330-earnings-2027-01-14-new-2',
        date: '2027-01-14',
        eventDate: '2027-01-14',
        type: 'earnings',
        eventType: 'earnings',
        catalystType: 'conference',
        source: 'finmind-news',
        title: '台積電(2330) 法說會',
        detail: '【法說會搶先看】台積電1/14登場',
        stocks: ['2330'],
        status: 'pending',
        pred: 'neutral',
      },
      ...realNews,
    ]
    await act(async () => {
      await result.current.fetchAutoEvents(['2330'])
    })

    const confDay2 = state.filter((e) => e.title === '台積電(2330) 法說會')
    expect(confDay2).toHaveLength(1)
    expect(confDay2[0]).toMatchObject({
      id: originalId,
      pred: 'up',
      predReason: '我看好',
      status: 'tracking',
      trackingStart: '2027/01/11',
      priceAtEvent: { 2330: 1000 },
    })
    expect(state.filter((e) => e.recordType === 'news')).toHaveLength(2)
  })

  it('sums live finmind-news batch counts, omits stale snapshot date on live failures, and isolates loading across portfolio switch', async () => {
    const runCycle = (batches) => {
      beginEventCalendarSourceStatusCycle()
      for (const s of batches) {
        recordEventCalendarSourceStatus({
          generatedAt: '2026-12-27T04:00:00Z',
          dailySnapshot: { status: 'fresh', snapshotDate: '2026-12-24' },
          sourceStatus: s,
        })
      }
      return readEventCalendarSourceStatus()
    }
    const fmNews = (failed, total, count = 3) => ({
      'finmind-news': failed
        ? { status: 'failed', count, label: 'FinMind 新聞', failedCount: failed, totalCount: total }
        : { status: 'ok', count, label: 'FinMind 新聞', totalCount: total },
    })

    const c1 = runCycle([fmNews(1, 5), fmNews(1, 5), fmNews(1, 2)])
    expect(c1.sourceStatus['finmind-news']).toMatchObject({
      status: 'failed',
      failedCount: 3,
      totalCount: 12,
    })
    const n1 = buildEventCalendarNotices(c1)
      .map((n) => n.text)
      .join(' ')
    expect(n1).toContain('FinMind 新聞（12 檔有 3 檔沒抓到）')
    expect(n1).not.toContain('12/24 有來源沒抓到')

    const c2 = runCycle([fmNews(0, 5), fmNews(0, 5), fmNews(1, 2)])
    expect(c2.sourceStatus['finmind-news']).toMatchObject({
      failedCount: 1,
      totalCount: 12,
    })
    const c3 = runCycle([fmNews(5, 5, 0), fmNews(0, 5), fmNews(0, 2)])
    expect(c3.sourceStatus['finmind-news']).toMatchObject({
      failedCount: 5,
      totalCount: 12,
    })

    // Snapshot-backed source stays non-additive and retains snapshot date prefix
    const snap = runCycle([
      {
        'finmind-dividend': {
          status: 'failed',
          count: 2,
          label: 'FinMind 除權息',
          failedCount: 1,
          totalCount: 3,
        },
      },
      {
        'finmind-dividend': {
          status: 'failed',
          count: 2,
          label: 'FinMind 除權息',
          failedCount: 1,
          totalCount: 3,
        },
      },
    ])
    expect(snap.sourceStatus['finmind-dividend']).toMatchObject({
      failedCount: 1,
      totalCount: 3,
    })
    expect(
      buildEventCalendarNotices(snap)
        .map((n) => n.text)
        .join(' ')
    ).toContain('12/24 有來源沒抓到：FinMind 除權息（3 檔有 1 檔沒抓到）')

    // Portfolio A finishing late must not turn off portfolio B's loading flag
    let resolveA
    let resolveB
    vi.stubGlobal(
      'fetch',
      vi.fn((url) => {
        const str = String(url)
        if (!str.includes('/api/event-calendar')) {
          return Promise.resolve({ ok: true, json: async () => ({ items: [] }) })
        }
        if (str.includes('2330')) {
          return new Promise((r) => {
            resolveA = () => r({ ok: true, json: async () => ({ sourceStatus: {}, events: [] }) })
          })
        }
        return new Promise((r) => {
          resolveB = () => r({ ok: true, json: async () => ({ sourceStatus: {}, events: [] }) })
        })
      })
    )
    const { result, rerender } = renderHook(
      ({ pid }) => useAutoEventCalendar({ setNewsEvents: vi.fn(), activePortfolioId: pid }),
      { initialProps: { pid: 'a' } }
    )
    let pA
    act(() => {
      pA = result.current.fetchAutoEvents(['2330'])
    })
    expect(readEventCalendarSourceStatus().loading).toBe(true)

    rerender({ pid: 'b' })
    let pB
    act(() => {
      pB = result.current.fetchAutoEvents(['2454'])
    })
    expect(readEventCalendarSourceStatus().loading).toBe(true)

    await act(async () => {
      resolveA()
      await pA
    })
    expect(readEventCalendarSourceStatus().loading).toBe(true)

    await act(async () => {
      resolveB()
      await pB
    })
    expect(readEventCalendarSourceStatus().loading).toBe(false)

    // ROC quarter normalization in GDP semantic keys
    expect(
      buildCanonicalEventSemanticKey({
        id: 'dgbas-gdp-advance-115年第1季',
        source: 'dgbas-calendar',
        date: '2026-04-30',
        title: '115年第1季 GDP 概估',
      })
    ).toBe(
      buildCanonicalEventSemanticKey({
        id: 'dgbas-gdp-advance-115Q1',
        source: 'dgbas-calendar',
        date: '2026-04-30',
        title: '115Q1 GDP 概估',
      })
    )
    expect(
      buildCanonicalEventSemanticKey({
        id: 'dgbas-gdp-final-115年第1季',
        source: 'dgbas-calendar',
        date: '2026-05-29',
        title: 'GDP 115年第1季 更新',
      })
    ).toBe(
      buildCanonicalEventSemanticKey({
        id: 'dgbas-gdp-final-115Q1',
        source: 'dgbas-calendar',
        date: '2026-05-29',
        title: 'GDP 115Q1 更新',
      })
    )
    expect(
      buildCanonicalEventSemanticKey({
        id: 'dgbas-gdp-advance-115年第1季',
        source: 'dgbas-calendar',
        date: '2026-04-30',
        title: '115年第1季 GDP 概估',
      })
    ).not.toBe(
      buildCanonicalEventSemanticKey({
        id: 'dgbas-gdp-advance-115年第2季',
        source: 'dgbas-calendar',
        date: '2026-07-31',
        title: '115年第2季 GDP 概估',
      })
    )
  })

  it('drops stale same-portfolio round after selling a holding and dedupes 4 shareholder meeting headlines into 1 event', async () => {
    let resolveRound1
    let resolveRound2
    const round1Events = [
      {
        id: 'rev-2027-01-11',
        date: '2027-01-11',
        eventDate: '2027-01-11',
        type: 'revenue',
        eventType: 'earnings',
        source: 'auto-calendar',
        title: '1/11 公布截止｜2026/12 月營收（遇假日順延）',
        detail: '原定 1/10，遇假日順延至 1/11 公布截止 · 關注：鴻海(2317)、台積電(2330)',
        stocks: ['2317', '2330'],
        status: 'pending',
        pred: 'neutral',
      },
      {
        id: 'twse-ex-rights-2317-2027-01-15',
        date: '2027-01-15',
        eventDate: '2027-01-15',
        type: 'dividend',
        eventType: 'ex-dividend',
        source: 'twse-ex-rights',
        title: '鴻海(2317) 除息',
        stocks: ['2317'],
        status: 'pending',
        pred: 'neutral',
      },
    ]
    const round2Events = [
      {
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
      },
    ]

    vi.stubGlobal(
      'fetch',
      vi.fn((url) => {
        const str = String(url)
        if (!str.includes('/api/event-calendar')) {
          return Promise.resolve({ ok: true, json: async () => ({ items: [] }) })
        }
        if (str.includes('2317')) {
          return new Promise((resolve) => {
            resolveRound1 = () =>
              resolve({
                ok: true,
                json: async () => ({
                  sourceStatus: { 'mof-calendar': { status: 'failed', label: '財政部' } },
                  events: round1Events,
                }),
              })
          })
        }
        return new Promise((resolve) => {
          resolveRound2 = () =>
            resolve({
              ok: true,
              json: async () => ({
                sourceStatus: { 'mof-calendar': { status: 'ok', label: '財政部', count: 1 } },
                events: round2Events,
              }),
            })
        })
      })
    )

    let state = []
    const { result } = renderHook(() =>
      useAutoEventCalendar({
        activePortfolioId: 'me',
        setNewsEvents: (updater) => {
          state = typeof updater === 'function' ? updater(state) : updater
        },
      })
    )

    let p1
    let p2
    act(() => {
      p1 = result.current.fetchAutoEvents(['2317', '2330'])
    })
    act(() => {
      p2 = result.current.fetchAutoEvents(['2330'])
    })

    // Round 2 finishes first
    await act(async () => {
      resolveRound2()
      await p2
    })
    expect(readEventCalendarSourceStatus().loading).toBe(false)
    expect(readEventCalendarSourceStatus().sourceStatus['mof-calendar'].status).toBe('ok')

    // Round 1 finishes late -> must NOT reintroduce 2317 or overwrite round 2 sourceStatus
    await act(async () => {
      resolveRound1()
      await p1
    })
    const rev = state.find((e) => e.id === 'rev-2027-01-11')
    expect(rev.stocks.map((s) => String(s).match(/\d{4}/)?.[0])).toEqual(['2330'])
    expect(rev.detail).not.toContain('2317')
    expect(state.some((e) => e.id === 'twse-ex-rights-2317-2027-01-15')).toBe(false)
    expect(readEventCalendarSourceStatus().sourceStatus['mof-calendar'].status).toBe('ok')
    expect(readEventCalendarSourceStatus().loading).toBe(false)

    // 4 shareholder meeting headlines for the same stock/day collapse into 1 row
    const agmHeadlines = [
      '台積電股東會（6/4）改選董事',
      '台積電6/4(五)股東會 配息案受矚目',
      '台積電股東會改選董事，6/4登場',
      '外資聚焦台積電6/4股東會',
    ].map((title, idx) => ({
      id: `finmind-news-2330-shareholding-meeting-2027-06-04-${title}`.slice(0, 62) + idx,
      date: '2027-06-04',
      eventDate: '2027-06-04',
      type: 'shareholding-meeting',
      eventType: 'shareholding-meeting',
      catalystType: 'corporate',
      source: 'finmind-news',
      title: `台積電(2330) ${title}`,
      stocks: ['2330'],
      status: 'pending',
      pred: 'neutral',
    }))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => ({
        ok: true,
        json: async () =>
          String(url).includes('/api/event-calendar')
            ? { sourceStatus: {}, events: agmHeadlines }
            : { items: [] },
      }))
    )
    await act(async () => {
      await result.current.fetchAutoEvents(['2330'])
    })
    expect(state.filter((e) => e.eventType === 'shareholding-meeting')).toHaveLength(1)
  })
})
