import { renderHook, act } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { __resetNewsFeedRequestCacheForTests } from '../../src/lib/newsPanelHelpers.js'
import {
  __resetEventCalendarSourceStatusForTests,
  readEventCalendarSourceStatus,
} from '../../src/lib/eventCalendarSourceStatus.js'
import { useAutoEventCalendar } from '../../src/hooks/useAutoEventCalendar.js'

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
})
