import { renderHook, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useEventLifecycleSync } from '../../src/hooks/useEventLifecycleSync.js'
import { appendPriceHistory } from '../../src/lib/eventUtils.js'
import { normalizeEventRecord } from '../../src/lib/events.js'

function makeTrackingEvent(overrides = {}) {
  return {
    id: 'evt-1',
    title: '台積電法說會',
    status: 'tracking',
    pred: 'up',
    stocks: ['2330|台積電'],
    priceAtEvent: { 2330: 580 },
    trackingStart: '2026/03/01',
    date: '2026/03/01',
    priceHistory: [
      { date: '2026/03/02', prices: { 2330: 590 } },
      { date: '2026/03/03', prices: { 2330: 600 } },
      { date: '2026/03/04', prices: { 2330: 610 } },
    ],
    ...overrides,
  }
}

const baseProps = (overrides = {}) => ({
  activePortfolioId: 'me',
  ready: true,
  viewMode: 'portfolio',
  newsEvents: [],
  setNewsEvents: vi.fn(),
  portfolioTransitionRef: { current: { isHydrating: false } },
  getMarketQuotesForCodes: vi.fn(async () => ({})),
  marketPriceDate: '2026/04/10',
  normalizeNewsEvents: (items) => (Array.isArray(items) ? items : []),
  getEventStockCodes: (event) => (event?.stocks || []).map((s) => String(s).split('|')[0]),
  parseSlashDate: (str) => {
    if (!str) return null
    const parts = String(str).split('/')
    if (parts.length !== 3) return null
    return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]))
  },
  toSlashDate: () => '2026/04/12',
  appendPriceHistory,
  readEventClose: vi.fn(async () => null),
  ...overrides,
})

describe('useEventLifecycleSync', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('auto-reviews a tracking event with pred and priceAtEvent', async () => {
    const event = makeTrackingEvent()
    const setNewsEvents = vi.fn()

    renderHook(() =>
      useEventLifecycleSync(
        baseProps({
          newsEvents: [event],
          setNewsEvents,
          getMarketQuotesForCodes: vi.fn(async () => ({
            2330: { price: 620 },
          })),
        })
      )
    )

    await waitFor(
      () => {
        expect(setNewsEvents).toHaveBeenCalled()
      },
      { timeout: 2000 }
    )

    const updatedEvents = setNewsEvents.mock.calls[0][0]
    expect(updatedEvents).toHaveLength(1)
    expect(updatedEvents[0].status).toBe('closed')
    expect(updatedEvents[0].autoReviewed).toBe(true)
    expect(updatedEvents[0].actual).toBe('up')
    expect(updatedEvents[0].correct).toBe(true)
    expect(updatedEvents[0].priceAtExit).toEqual({ 2330: 620 })
  })

  it('auto-reviews with correct=false when direction is wrong', async () => {
    const event = makeTrackingEvent({ pred: 'up' })
    const setNewsEvents = vi.fn()

    renderHook(() =>
      useEventLifecycleSync(
        baseProps({
          newsEvents: [event],
          setNewsEvents,
          getMarketQuotesForCodes: vi.fn(async () => ({
            2330: { price: 540 }, // price went down
          })),
        })
      )
    )

    await waitFor(
      () => {
        expect(setNewsEvents).toHaveBeenCalled()
      },
      { timeout: 2000 }
    )

    const updatedEvents = setNewsEvents.mock.calls[0][0]
    expect(updatedEvents[0].actual).toBe('down')
    expect(updatedEvents[0].correct).toBe(false)
    expect(updatedEvents[0].autoReviewed).toBe(true)
  })

  it('does not auto-review events without pred (falls back to 90-day close)', async () => {
    const event = makeTrackingEvent({
      pred: undefined,
      trackingStart: '2025/12/01', // > 90 days ago
    })
    const setNewsEvents = vi.fn()

    renderHook(() =>
      useEventLifecycleSync(
        baseProps({
          newsEvents: [event],
          setNewsEvents,
          getMarketQuotesForCodes: vi.fn(async () => ({
            2330: { price: 620 },
          })),
        })
      )
    )

    await waitFor(
      () => {
        expect(setNewsEvents).toHaveBeenCalled()
      },
      { timeout: 2000 }
    )

    const updatedEvents = setNewsEvents.mock.calls[0][0]
    expect(updatedEvents[0].status).toBe('closed')
    expect(updatedEvents[0].autoClosed).toBe(true)
    expect(updatedEvents[0].autoReviewed).toBeUndefined()
  })

  it('does not auto-review events within the 3-day observation window', async () => {
    // Event started tracking yesterday — too soon to auto-review
    const event = makeTrackingEvent({ trackingStart: '2026/04/11' })
    const setNewsEvents = vi.fn()

    renderHook(() =>
      useEventLifecycleSync(
        baseProps({
          newsEvents: [event],
          setNewsEvents,
          getMarketQuotesForCodes: vi.fn(async () => ({
            2330: { price: 620 },
          })),
        })
      )
    )

    await waitFor(
      () => {
        expect(setNewsEvents).toHaveBeenCalled()
      },
      { timeout: 2000 }
    )

    const updatedEvents = setNewsEvents.mock.calls[0][0]
    // Should still be tracking, NOT auto-reviewed (only 1 day old)
    expect(updatedEvents[0].status).toBe('tracking')
    expect(updatedEvents[0].autoReviewed).toBeUndefined()
  })

  it('does not count a Friday event plus the weekend as three observation days on Monday', async () => {
    const event = makeTrackingEvent({
      date: '2026/07/17',
      trackingStart: '2026/07/17',
      priceHistory: [],
    })
    const setNewsEvents = vi.fn()

    renderHook(() =>
      useEventLifecycleSync(
        baseProps({
          newsEvents: [event],
          setNewsEvents,
          toSlashDate: () => '2026/07/20',
          marketPriceDate: '2026/07/20',
          getMarketQuotesForCodes: vi.fn(async () => ({ 2330: { price: 620 } })),
        })
      )
    )

    await waitFor(() => expect(setNewsEvents).toHaveBeenCalled(), { timeout: 2000 })
    const updated = setNewsEvents.mock.calls[0][0][0]
    expect(updated.status).toBe('tracking')
    expect(updated.autoReviewed).toBeUndefined()
  })

  it('does not auto-review on Wednesday when only Monday and Tuesday closes are banked', async () => {
    const event = makeTrackingEvent({
      date: '2026/07/17',
      trackingStart: '2026/07/17',
      priceHistory: [
        { date: '2026/07/20', prices: { 2330: 600 } },
        { date: '2026/07/21', prices: { 2330: 610 } },
      ],
    })
    const setNewsEvents = vi.fn()

    renderHook(() =>
      useEventLifecycleSync(
        baseProps({
          newsEvents: [event],
          setNewsEvents,
          toSlashDate: () => '2026/07/22',
          // Pre-close Wednesday still exposes the latest complete close (Tuesday).
          marketPriceDate: '2026/07/21',
          getMarketQuotesForCodes: vi.fn(async () => ({ 2330: { price: 620 } })),
        })
      )
    )

    await waitFor(() => expect(setNewsEvents).toHaveBeenCalled(), { timeout: 2000 })
    const updated = setNewsEvents.mock.calls[0][0][0]
    expect(updated.status).toBe('tracking')
    expect(updated.autoReviewed).toBeUndefined()
    expect(updated.priceHistory.map((entry) => entry.date)).toEqual(['2026/07/20', '2026/07/21'])
  })

  it('auto-reviews a Friday event once the third following close is banked on Wednesday', async () => {
    const event = makeTrackingEvent({
      date: '2026/07/17',
      trackingStart: '2026/07/17',
      priceHistory: [
        { date: '2026/07/20', prices: { 2330: 600 } },
        { date: '2026/07/21', prices: { 2330: 610 } },
      ],
    })
    const setNewsEvents = vi.fn()

    renderHook(() =>
      useEventLifecycleSync(
        baseProps({
          newsEvents: [event],
          setNewsEvents,
          readEventClose: vi.fn(async () => 580),
          toSlashDate: () => '2026/07/22',
          marketPriceDate: '2026/07/22',
          getMarketQuotesForCodes: vi.fn(async () => ({ 2330: { price: 620 } })),
        })
      )
    )

    await waitFor(() => expect(setNewsEvents).toHaveBeenCalled(), { timeout: 2000 })
    const updated = setNewsEvents.mock.calls[0][0][0]
    expect(updated.status).toBe('closed')
    expect(updated.autoReviewed).toBe(true)
  })

  it('does not call setNewsEvents when nothing changed', async () => {
    const setNewsEvents = vi.fn()

    renderHook(() =>
      useEventLifecycleSync(
        baseProps({
          newsEvents: [{ id: 'evt-1', status: 'closed', title: 'done' }],
          setNewsEvents,
        })
      )
    )

    // Give it time to process
    await new Promise((r) => setTimeout(r, 200))
    expect(setNewsEvents).not.toHaveBeenCalled()
  })

  // ── P0-04: null date guard ────────────────────────────────────────
  it('gracefully no-ops when parseSlashDate always returns null', async () => {
    const event = makeTrackingEvent()
    const setNewsEvents = vi.fn()

    // Force parseSlashDate to always return null — simulates a broken
    // locale or misconfigured toSlashDate producing an unparseable string.
    renderHook(() =>
      useEventLifecycleSync(
        baseProps({
          newsEvents: [event],
          setNewsEvents,
          parseSlashDate: () => null,
          getMarketQuotesForCodes: vi.fn(async () => ({
            2330: { price: 620 },
          })),
        })
      )
    )

    // Give it time to process
    await new Promise((r) => setTimeout(r, 300))
    // Should NOT crash and should NOT call setNewsEvents (no-op)
    expect(setNewsEvents).not.toHaveBeenCalled()
  })

  it('gracefully no-ops when toSlashDate returns null', async () => {
    const event = makeTrackingEvent()
    const setNewsEvents = vi.fn()

    renderHook(() =>
      useEventLifecycleSync(
        baseProps({
          newsEvents: [event],
          setNewsEvents,
          toSlashDate: () => null,
          getMarketQuotesForCodes: vi.fn(async () => ({
            2330: { price: 620 },
          })),
        })
      )
    )

    await new Promise((r) => setTimeout(r, 300))
    expect(setNewsEvents).not.toHaveBeenCalled()
  })

  it('gracefully no-ops when toSlashDate throws', async () => {
    const event = makeTrackingEvent()
    const setNewsEvents = vi.fn()

    renderHook(() =>
      useEventLifecycleSync(
        baseProps({
          newsEvents: [event],
          setNewsEvents,
          toSlashDate: () => {
            throw new Error('locale crash')
          },
          getMarketQuotesForCodes: vi.fn(async () => ({
            2330: { price: 620 },
          })),
        })
      )
    )

    await new Promise((r) => setTimeout(r, 300))
    expect(setNewsEvents).not.toHaveBeenCalled()
  })

  it('gracefully no-ops when toSlashDate returns non-date string', async () => {
    const event = makeTrackingEvent()
    const setNewsEvents = vi.fn()

    renderHook(() =>
      useEventLifecycleSync(
        baseProps({
          newsEvents: [event],
          setNewsEvents,
          toSlashDate: () => 'not-a-date',
          getMarketQuotesForCodes: vi.fn(async () => ({
            2330: { price: 620 },
          })),
        })
      )
    )

    await new Promise((r) => setTimeout(r, 300))
    expect(setNewsEvents).not.toHaveBeenCalled()
  })

  it('runs lifecycle sync regardless of active tab (no tab-gating)', async () => {
    // Previously the hook gated sync on specific tabs like 'events' or 'news'.
    // This test proves sync fires for an arbitrary tab value like 'settings'.
    const event = makeTrackingEvent()
    const setNewsEvents = vi.fn()

    renderHook(() =>
      useEventLifecycleSync(
        baseProps({
          newsEvents: [event],
          setNewsEvents,
          getMarketQuotesForCodes: vi.fn(async () => ({
            2330: { price: 620 },
          })),
        })
      )
    )

    await waitFor(
      () => {
        expect(setNewsEvents).toHaveBeenCalled()
      },
      { timeout: 2000 }
    )

    const updatedEvents = setNewsEvents.mock.calls[0][0]
    expect(updatedEvents).toHaveLength(1)
    // Sync ran and auto-reviewed the event — proof that no tab-gating blocks it
    expect(updatedEvents[0].status).toBe('closed')
    expect(updatedEvents[0].autoReviewed).toBe(true)
  })

  it('transitions a DASHED-format (YYYY-MM-DD) pending event to tracking (parseFlexibleDate, settlement-timing regression)', async () => {
    // Regression (deep-bug-hunt R4): event-calendar events carry ISO-dashed dates (YYYY-MM-DD), but
    // the hook previously parsed event.date with the slash-only parseSlashDate → null → a due pending
    // event never transitioned to tracking, never got a priceAtEvent baseline, and was never
    // auto-reviewed in the 3-day window. parseFlexibleDate (the hook's new default) handles both
    // formats; `today` (2026/04/12 via the slash-only toSlashDate mock) still uses parseSlashDate.
    const pendingEvent = makeTrackingEvent({
      id: 'evt-dashed',
      status: 'pending',
      date: '2026-03-15', // DASHED, on/before today (2026/04/12) → due
      trackingStart: undefined,
      priceAtEvent: undefined,
    })
    const setNewsEvents = vi.fn()

    renderHook(() =>
      useEventLifecycleSync(
        baseProps({
          newsEvents: [pendingEvent],
          setNewsEvents,
          getMarketQuotesForCodes: vi.fn(async () => ({ 2330: { price: 600 } })),
        })
      )
    )

    await waitFor(() => expect(setNewsEvents).toHaveBeenCalled(), { timeout: 2000 })
    const updated = setNewsEvents.mock.calls[0][0].find((e) => e.id === 'evt-dashed')
    // Before the fix: parseSlashDate('2026-03-15') === null → stayed 'pending'.
    expect(updated.status).toBe('tracking')
  })

  it('does NOT transition an event with a malformed/freeform date (strict parseStoredEventDate)', async () => {
    // Codex R1: parseFlexibleDate's `new Date(freeform)` fallback would accept garbage like
    // 'not-a-date' and could wrongly drive a transition. parseStoredEventDate accepts ONLY
    // slash/dash YYYY-MM-DD|YYYY/MM/DD, so a malformed date stays null → no transition. The valid
    // dashed event in the same batch still transitions (proves the strictness isn't over-broad).
    const validDashed = makeTrackingEvent({
      id: 'evt-ok',
      status: 'pending',
      date: '2026-03-15',
      trackingStart: undefined,
      priceAtEvent: undefined,
    })
    const malformed = makeTrackingEvent({
      id: 'evt-bad',
      status: 'pending',
      date: 'not-a-date',
      trackingStart: undefined,
      priceAtEvent: undefined,
    })
    const setNewsEvents = vi.fn()

    renderHook(() =>
      useEventLifecycleSync(
        baseProps({
          newsEvents: [validDashed, malformed],
          setNewsEvents,
          getMarketQuotesForCodes: vi.fn(async () => ({ 2330: { price: 600 } })),
        })
      )
    )

    await waitFor(() => expect(setNewsEvents).toHaveBeenCalled(), { timeout: 2000 })
    const updated = setNewsEvents.mock.calls[0][0]
    expect(updated.find((e) => e.id === 'evt-ok').status).toBe('tracking') // valid dashed → tracking
    expect(updated.find((e) => e.id === 'evt-bad').status).toBe('pending') // garbage → stays put
  })

  describe('dated events without a stock code', () => {
    const fomc = (overrides = {}) => ({
      id: 'fomc-2026-03-18',
      title: 'FOMC 利率決議',
      status: 'pending',
      recordType: 'event',
      eventType: 'macro',
      pred: 'neutral',
      stocks: [],
      date: '2026-03-18',
      ...overrides,
    })
    const sync = (newsEvents, overrides = {}) => {
      const setNewsEvents = vi.fn()
      renderHook(() =>
        useEventLifecycleSync(baseProps({ newsEvents, setNewsEvents, ...overrides }))
      )
      return setNewsEvents
    }

    it('close themselves once the date has passed, without a hit or a miss', async () => {
      const setNewsEvents = sync([fomc()])
      await waitFor(() => expect(setNewsEvents).toHaveBeenCalled())
      const [closed] = setNewsEvents.mock.calls[0][0]
      expect(closed).toMatchObject({
        status: 'closed',
        exitDate: '2026-03-18',
        correct: null,
        autoClosed: true,
        autoClosedReason: '日期已過，沒有對應個股，不計命中',
        verificationStatus: 'not-applicable',
      })
      expect(closed.autoReviewed).toBeUndefined()
    })

    it('stay open on the day itself, when undated, malformed, or a news item', async () => {
      const setNewsEvents = sync([
        fomc({ id: 'today', date: '2026-04-12' }),
        fomc({ id: 'undated', date: null }),
        fomc({ id: 'malformed', date: '三月中' }),
        fomc({ id: 'news', recordType: 'news' }),
      ])
      await new Promise((r) => setTimeout(r, 100))
      expect(setNewsEvents).not.toHaveBeenCalled()
    })

    it('stay open when they carry a prediction of their own, with nothing written to the record', async () => {
      const setNewsEvents = sync([
        fomc({ id: 'index', title: '大盤會漲', eventType: 'market', pred: 'up' }),
        fomc({ id: 'by-name', title: '鴻海法說', eventType: 'earnings', pred: 'down' }),
        fomc({ id: 'manual-neutral', title: '鴻海法說', eventType: 'earnings' }),
        fomc({ id: 'macro-call', pred: 'down' }),
      ])
      await new Promise((r) => setTimeout(r, 100))
      expect(setNewsEvents).not.toHaveBeenCalled()
    })

    it('close when the neutral prediction is only the calendar placeholder', async () => {
      const setNewsEvents = sync([
        fomc({ id: 'filing', title: '季報截止', eventType: 'earnings', source: 'auto-calendar' }),
      ])
      await waitFor(() => expect(setNewsEvents).toHaveBeenCalled())
      expect(setNewsEvents.mock.calls[0][0][0].status).toBe('closed')
    })

    it('still close when the quotes for other events fail', async () => {
      const setNewsEvents = sync([fomc(), makeTrackingEvent()], {
        getMarketQuotesForCodes: vi.fn(async () => {
          throw new Error('offline')
        }),
      })
      await waitFor(() => expect(setNewsEvents).toHaveBeenCalled())
      const [macro, stock] = setNewsEvents.mock.calls[0][0]
      expect(macro.status).toBe('closed')
      expect(stock.status).toBe('tracking')
    })
  })

  describe('starting price is the close of the event date', () => {
    // Event on Sunday 2026-03-15, page opened on 2026-04-12 with the 2026-04-10 close.
    const pending = (overrides = {}) =>
      makeTrackingEvent({
        status: 'pending',
        date: '2026-03-15',
        eventDate: '2026-03-15',
        trackingStart: '2026-03-15',
        priceAtEvent: null,
        priceHistory: [],
        ...overrides,
      })
    const quotes = (price, asOf) => vi.fn(async () => ({ 2330: { price, asOf } }))
    const sync = async (event, overrides = {}) => {
      const setNewsEvents = vi.fn()
      const props = baseProps({ newsEvents: [event], setNewsEvents, ...overrides })
      renderHook(() => useEventLifecycleSync(props))
      await waitFor(() => expect(setNewsEvents).toHaveBeenCalled())
      return { event: setNewsEvents.mock.calls[0][0][0], props }
    }

    it('uses the close of the next trading day, not the price on the day the page is opened', async () => {
      const { event, props } = await sync(pending(), {
        getMarketQuotesForCodes: quotes(600, '2026-04-10'),
        readEventClose: vi.fn(async () => 550),
      })
      expect(props.readEventClose).toHaveBeenCalledExactlyOnceWith('2330', '2026-03-16')
      expect(event).toMatchObject({
        status: 'tracking',
        eventDate: '2026-03-15',
        trackingStart: '2026/03/16',
        priceAtEvent: { 2330: 550 },
        priceAtEventDate: '2026-03-16',
      })
      expect(event).not.toHaveProperty('unscoredReason')
    })

    it('leaves the event unscored with a reason when that close is not available', async () => {
      const { event } = await sync(pending(), {
        getMarketQuotesForCodes: quotes(600, '2026-04-10'),
      })
      expect(event).toMatchObject({
        status: 'tracking',
        priceAtEvent: null,
        unscoredReason: '未計分：還查不到 3/16 的收盤價',
      })
      expect(event.correct ?? null).toBeNull()
    })

    it('waits for the close when the event is today', async () => {
      const setNewsEvents = vi.fn()
      const readEventClose = vi.fn(async () => 1)
      renderHook(() =>
        useEventLifecycleSync(
          baseProps({
            newsEvents: [pending({ date: '2026-04-13', trackingStart: '2026-04-13' })],
            setNewsEvents,
            readEventClose,
            toSlashDate: () => '2026/04/13',
            getMarketQuotesForCodes: quotes(600, '2026-04-10'),
          })
        )
      )
      await new Promise((r) => setTimeout(r, 100))
      expect(setNewsEvents).not.toHaveBeenCalled()
      expect(readEventClose).not.toHaveBeenCalled()
    })

    it("uses the accepted quote when it is the event day's own close", async () => {
      const { event, props } = await sync(
        pending({ date: '2026-04-13', trackingStart: '2026-04-13' }),
        {
          toSlashDate: () => '2026/04/13',
          getMarketQuotesForCodes: quotes(605, '2026-04-13'),
        }
      )
      expect(props.readEventClose).not.toHaveBeenCalled()
      expect(event).toMatchObject({
        status: 'tracking',
        priceAtEvent: { 2330: 605 },
        priceAtEventDate: '2026-04-13',
      })
    })

    it('corrects a tracked event that started from the wrong price before it is scored', async () => {
      // Opened late: 500 was the price on that day. From the event-day close (640) the call missed.
      const { event } = await sync(
        makeTrackingEvent({
          date: '2026/02/26',
          eventDate: '2026/03/01',
          priceAtEvent: { 2330: 500 },
        }),
        {
          getMarketQuotesForCodes: quotes(600, '2026-04-10'),
          readEventClose: vi.fn(async () => 640),
        }
      )
      expect(event).toMatchObject({
        status: 'closed',
        autoReviewed: true,
        priceAtEvent: { 2330: 640 },
        priceAtEventDate: '2026-02-26',
        actual: 'down',
        correct: false,
      })
    })

    it('does not score a tracked event from a price it cannot trace to the event date', async () => {
      const { event } = await sync(makeTrackingEvent({ date: '2026/02/26' }), {
        getMarketQuotesForCodes: quotes(620, '2026-04-10'),
      })
      expect(event).toMatchObject({
        status: 'tracking',
        priceAtEvent: { 2330: 580 },
        unscoredReason: '未計分：還查不到 2/26 的收盤價',
      })
      expect(event).not.toHaveProperty('priceAtEventDate')
      expect(event).not.toHaveProperty('priceAtEventBefore')
      expect(event.autoReviewed).toBeUndefined()
    })

    it('does not count the starting close itself as an observed day', async () => {
      const { event } = await sync(
        makeTrackingEvent({
          priceHistory: [
            { date: '2026/03/02', prices: { 2330: 590 } },
            { date: '2026/03/03', prices: { 2330: 600 } },
          ],
        }),
        {
          toSlashDate: () => '2026/03/04',
          getMarketQuotesForCodes: quotes(610, '2026-03-04'),
        }
      )
      expect(event.status).toBe('tracking')
      expect(event.priceAtEvent).toEqual({ 2330: 590 })
    })

    it('never rewrites a stored result and never looks up prices for events without a prediction', async () => {
      const scored = makeTrackingEvent({ status: 'closed', correct: true, autoReviewed: true })
      const setNewsEvents = vi.fn()
      const readEventClose = vi.fn(async () => 1)
      renderHook(() =>
        useEventLifecycleSync(
          baseProps({
            newsEvents: [scored, pending({ id: 'no-pred', pred: null })],
            setNewsEvents,
            readEventClose,
            getMarketQuotesForCodes: quotes(600, '2026-04-10'),
          })
        )
      )
      await waitFor(() => expect(setNewsEvents).toHaveBeenCalled())
      const [kept, unpredicted] = setNewsEvents.mock.calls[0][0]
      expect(kept).toEqual(scored)
      expect(unpredicted).toMatchObject({ status: 'tracking', priceAtEvent: null })
      expect(unpredicted).not.toHaveProperty('unscoredReason')
      expect(readEventClose).not.toHaveBeenCalled()
    })

    describe('records stored by the previous version', () => {
      const old = (overrides = {}) =>
        makeTrackingEvent({ date: '2026/02/26', eventDate: '2026/03/01', ...overrides })
      const day = quotes(600, '2026-04-10')

      it('keeps the replaced price once, and does not touch it on later loads', async () => {
        const first = await sync(old({ pred: 'up', priceHistory: [] }), {
          getMarketQuotesForCodes: day,
          readEventClose: vi.fn(async () => 550),
        })
        expect(first.event).toMatchObject({
          status: 'tracking',
          priceAtEvent: { 2330: 550 },
          priceAtEventDate: '2026-02-26',
          priceAtEventBefore: { 2330: 580 },
        })
        const setNewsEvents = vi.fn()
        const readEventClose = vi.fn(async () => 551)
        renderHook(() =>
          useEventLifecycleSync(
            baseProps({
              newsEvents: [first.event],
              setNewsEvents,
              readEventClose,
              getMarketQuotesForCodes: day,
            })
          )
        )
        await new Promise((r) => setTimeout(r, 100))
        expect(setNewsEvents).not.toHaveBeenCalled()
        expect(readEventClose).not.toHaveBeenCalled()
      })

      it('keeps the first stored price when the event date moves afterwards', async () => {
        const { event } = await sync(
          old({
            priceHistory: [],
            priceAtEvent: { 2330: 550 },
            priceAtEventDate: '2026-02-25',
            priceAtEventBefore: { 2330: 580 },
          }),
          { getMarketQuotesForCodes: day, readEventClose: vi.fn(async () => 555) }
        )
        expect(event).toMatchObject({
          priceAtEvent: { 2330: 555 },
          priceAtEventBefore: { 2330: 580 },
        })
      })

      it('is scored on a later load, when the close can be read again', async () => {
        const down = await sync(old(), { getMarketQuotesForCodes: day })
        expect(down.event).toMatchObject({ status: 'tracking', priceAtEvent: { 2330: 580 } })
        const { event } = await sync(down.event, {
          getMarketQuotesForCodes: day,
          readEventClose: vi.fn(async () => 550),
        })
        expect(event).toMatchObject({
          status: 'closed',
          autoReviewed: true,
          correct: true,
          priceAtEvent: { 2330: 550 },
          priceAtEventBefore: { 2330: 580 },
        })
        expect(event).not.toHaveProperty('unscoredReason')
      })

      it('stays open past 90 days while a predicted event has no starting close', async () => {
        const { event } = await sync(
          old({ date: '2025/12/01', eventDate: '2025/12/01', trackingStart: '2025/12/01' }),
          { getMarketQuotesForCodes: day }
        )
        expect(event).toMatchObject({
          status: 'tracking',
          priceAtEvent: { 2330: 580 },
          unscoredReason: '未計分：還查不到 12/1 的收盤價',
        })
      })

      it('never changes the event price of an event without a prediction', async () => {
        const { event } = await sync(old({ pred: null }), { getMarketQuotesForCodes: day })
        expect(event).toMatchObject({ status: 'tracking', priceAtEvent: { 2330: 580 } })
        for (const key of ['priceAtEventDate', 'priceAtEventBefore', 'unscoredReason'])
          expect(event).not.toHaveProperty(key)
      })

      it('closes an event without a prediction after 90 days with both prices', async () => {
        const { event } = await sync(
          old({
            pred: null,
            date: '2025/12/01',
            eventDate: '2025/12/01',
            trackingStart: '2025/12/01',
            priceAtEvent: { 2330: 500 },
          }),
          { getMarketQuotesForCodes: day }
        )
        expect(event).toMatchObject({
          status: 'closed',
          autoClosed: true,
          priceAtEvent: { 2330: 500 },
          priceAtExit: { 2330: 600 },
        })
        expect(normalizeEventRecord(event).stockOutcomes[0].note).toContain(
          '事件價 500.0 -> 結案 600.0'
        )
      })
    })

    it('settles: running again on its own output changes nothing', async () => {
      const overrides = { getMarketQuotesForCodes: quotes(600, '2026-04-10') }
      const { event } = await sync(pending(), overrides)
      const setNewsEvents = vi.fn()
      renderHook(() =>
        useEventLifecycleSync(baseProps({ newsEvents: [event], setNewsEvents, ...overrides }))
      )
      await new Promise((r) => setTimeout(r, 100))
      expect(setNewsEvents).not.toHaveBeenCalled()
    })

    it('C-fix-14 item 2: closes past auto-neutral monthly revenue without scoring and still scores pred=up', async () => {
      const autoRev = {
        id: 'rev-2026-12-10',
        title: '12/10 公布截止｜2026/11 月營收',
        source: 'auto-calendar',
        recordType: 'event',
        eventType: 'earnings',
        status: 'tracking',
        pred: 'neutral',
        stocks: ['2330|台積電'],
        date: '2026/12/10',
        eventDate: '2026/12/10',
        trackingStart: '2026/12/10',
        priceAtEvent: { 2330: 100 },
      }
      const { event: closedPlus3 } = await sync(autoRev, {
        toSlashDate: () => '2026/12/24',
        marketPriceDate: '2026/12/24',
        getMarketQuotesForCodes: quotes(103, '2026-12-24'),
      })
      expect(closedPlus3).toMatchObject({
        status: 'closed',
        pred: 'neutral',
        correct: null,
        autoClosed: true,
        autoClosedReason: '日期已過，沒有寫預測，不判對錯',
        verificationStatus: 'not-applicable',
      })

      const { event: closedPlus05 } = await sync(autoRev, {
        toSlashDate: () => '2026/12/24',
        marketPriceDate: '2026/12/24',
        getMarketQuotesForCodes: quotes(100.5, '2026-12-24'),
      })
      expect(closedPlus05).toMatchObject({
        status: 'closed',
        pred: 'neutral',
        correct: null,
        autoClosed: true,
        autoClosedReason: '日期已過，沒有寫預測，不判對錯',
        verificationStatus: 'not-applicable',
      })

      const { event: scoredUp } = await sync(
        {
          ...autoRev,
          id: 'rev-2026-12-10-up',
          pred: 'up',
          priceAtEventDate: '2026-12-10',
          priceHistory: [
            { date: '2026/12/11', prices: { 2330: 101 } },
            { date: '2026/12/14', prices: { 2330: 102 } },
            { date: '2026/12/15', prices: { 2330: 102.5 } },
          ],
        },
        {
          toSlashDate: () => '2026/12/24',
          marketPriceDate: '2026/12/24',
          getMarketQuotesForCodes: quotes(103, '2026-12-24'),
        }
      )
      expect(scoredUp).toMatchObject({
        status: 'closed',
        autoReviewed: true,
        correct: true,
      })
    })
  })
})
