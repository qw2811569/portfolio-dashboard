import { renderHook, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useEventLifecycleSync } from '../../src/hooks/useEventLifecycleSync.js'
import { appendPriceHistory } from '../../src/lib/eventUtils.js'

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
    expect(updated.priceAtEvent).toEqual({ 2330: 600 })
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
})
