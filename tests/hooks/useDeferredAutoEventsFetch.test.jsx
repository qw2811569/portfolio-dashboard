// @vitest-environment jsdom

import { renderHook, act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  useDeferredAutoEventsFetch,
  FETCH_AUTO_EVENTS_IDLE_TIMEOUT_MS,
  FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS,
} from '../../src/hooks/useDeferredAutoEventsFetch.js'
import { useAutoEventCalendar } from '../../src/hooks/useAutoEventCalendar.js'
import { useEventCalendarSourceStatus } from '../../src/hooks/useEventCalendarSourceStatus.js'
import { __resetEventCalendarSourceStatusForTests } from '../../src/lib/eventCalendarSourceStatus.js'
import { __resetNewsFeedRequestCacheForTests } from '../../src/lib/newsPanelHelpers.js'
import { OWNER_PORTFOLIO_ID } from '../../src/constants.js'
import { normalizeHoldings } from '../../src/lib/holdings.js'
import { writeHoldingsSyncMeta } from '../../src/lib/holdingsSync.js'
import { getPortfolioFallback, markSeedFallbackHoldings } from '../../src/lib/portfolioUtils.js'

describe('useDeferredAutoEventsFetch · Item 5 (Codex R1 + Qwen R3 reconciled)', () => {
  let idleSpy
  let cancelSpy
  let scheduledCallbacks

  beforeEach(() => {
    vi.useFakeTimers()
    scheduledCallbacks = []
    idleSpy = vi.fn((cb, opts) => {
      scheduledCallbacks.push({ cb, opts })
      return scheduledCallbacks.length
    })
    cancelSpy = vi.fn()
    window.requestIdleCallback = idleSpy
    window.cancelIdleCallback = cancelSpy
  })

  afterEach(() => {
    vi.useRealTimers()
    delete window.requestIdleCallback
    delete window.cancelIdleCallback
  })

  it('does not schedule when not ready', () => {
    const fetchAutoEvents = vi.fn()
    renderHook(() =>
      useDeferredAutoEventsFetch({
        ready: false,
        holdings: [{ code: '2330' }],
        fetchAutoEvents,
      })
    )
    expect(idleSpy).not.toHaveBeenCalled()
    expect(fetchAutoEvents).not.toHaveBeenCalled()
  })

  it('does not schedule when holdings is empty (no codes to fan out for)', () => {
    const fetchAutoEvents = vi.fn()
    renderHook(() =>
      useDeferredAutoEventsFetch({
        ready: true,
        holdings: [],
        fetchAutoEvents,
      })
    )
    expect(idleSpy).not.toHaveBeenCalled()
    expect(fetchAutoEvents).not.toHaveBeenCalled()
  })

  it('schedules an idle callback with the 1.5s timeout when ready + holdings exist', () => {
    const fetchAutoEvents = vi.fn()
    renderHook(() =>
      useDeferredAutoEventsFetch({
        ready: true,
        holdings: [{ code: '2330' }, { code: '2454' }],
        fetchAutoEvents,
      })
    )
    expect(idleSpy).toHaveBeenCalledTimes(1)
    expect(idleSpy.mock.calls[0][1]).toMatchObject({
      timeout: FETCH_AUTO_EVENTS_IDLE_TIMEOUT_MS,
    })
  })

  it('fires fetchAutoEvents with sorted unique codes when the idle callback runs', () => {
    const fetchAutoEvents = vi.fn()
    renderHook(() =>
      useDeferredAutoEventsFetch({
        ready: true,
        holdings: [{ code: '2454' }, { code: '2330' }, { code: null }, { code: '' }],
        fetchAutoEvents,
      })
    )
    expect(idleSpy).toHaveBeenCalledTimes(1)
    act(() => {
      scheduledCallbacks[0].cb()
    })
    expect(fetchAutoEvents).toHaveBeenCalledTimes(1)
    expect(fetchAutoEvents).toHaveBeenCalledWith(['2330', '2454'])
  })

  it('also arms a guaranteed setTimeout fallback that fires after 5s (Qwen R3 #6 hidden tab guard)', () => {
    const fetchAutoEvents = vi.fn()
    renderHook(() =>
      useDeferredAutoEventsFetch({
        ready: true,
        holdings: [{ code: '2330' }],
        fetchAutoEvents,
      })
    )
    // Idle handle scheduled but its callback never fires (simulates a
    // tab that goes to background before raf settles).
    expect(idleSpy).toHaveBeenCalledTimes(1)
    expect(fetchAutoEvents).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS)
    })
    expect(fetchAutoEvents).toHaveBeenCalledTimes(1)
  })

  it('idempotently fires only once when both the idle callback and the guaranteed timer settle', () => {
    const fetchAutoEvents = vi.fn()
    renderHook(() =>
      useDeferredAutoEventsFetch({
        ready: true,
        holdings: [{ code: '2330' }],
        fetchAutoEvents,
      })
    )
    // First the idle callback fires...
    act(() => {
      scheduledCallbacks[0].cb()
    })
    expect(fetchAutoEvents).toHaveBeenCalledTimes(1)
    // ...then the guaranteed timer would also fire. The fired flag must
    // short-circuit the second invocation.
    act(() => {
      vi.advanceTimersByTime(FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS)
    })
    expect(fetchAutoEvents).toHaveBeenCalledTimes(1)
  })

  it('cancels the pending idle handle and clears the guaranteed timer on unmount', () => {
    const fetchAutoEvents = vi.fn()
    const { unmount } = renderHook(() =>
      useDeferredAutoEventsFetch({
        ready: true,
        holdings: [{ code: '2330' }],
        fetchAutoEvents,
      })
    )
    expect(idleSpy).toHaveBeenCalledTimes(1)
    unmount()
    expect(cancelSpy).toHaveBeenCalledTimes(1)
    // Even if the timer somehow still fired, the cancelled flag prevents
    // the fan-out.
    act(() => {
      vi.advanceTimersByTime(FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS)
    })
    expect(fetchAutoEvents).not.toHaveBeenCalled()
  })

  it('does not re-schedule when the same holdings key re-renders (dedup ref)', () => {
    const fetchAutoEvents = vi.fn()
    const initialProps = {
      ready: true,
      holdings: [{ code: '2330' }, { code: '2454' }],
      fetchAutoEvents,
    }
    const { rerender } = renderHook((p) => useDeferredAutoEventsFetch(p), {
      initialProps,
    })
    expect(idleSpy).toHaveBeenCalledTimes(1)
    act(() => {
      scheduledCallbacks[0].cb()
    })
    expect(fetchAutoEvents).toHaveBeenCalledTimes(1)
    // Re-render with the exact same holdings (new array reference, same
    // codes). The ref dedup should prevent a second schedule.
    rerender({
      ...initialProps,
      holdings: [{ code: '2330' }, { code: '2454' }],
    })
    expect(idleSpy).toHaveBeenCalledTimes(1)
    expect(fetchAutoEvents).toHaveBeenCalledTimes(1)
  })

  it('re-schedules when the holdings key changes (user added a stock)', () => {
    const fetchAutoEvents = vi.fn()
    const initialProps = {
      ready: true,
      holdings: [{ code: '2330' }],
      fetchAutoEvents,
    }
    const { rerender } = renderHook((p) => useDeferredAutoEventsFetch(p), {
      initialProps,
    })
    expect(idleSpy).toHaveBeenCalledTimes(1)
    act(() => {
      scheduledCallbacks[0].cb()
    })
    expect(fetchAutoEvents).toHaveBeenCalledTimes(1)
    rerender({
      ...initialProps,
      holdings: [{ code: '2330' }, { code: '2454' }],
    })
    expect(idleSpy).toHaveBeenCalledTimes(2)
    act(() => {
      scheduledCallbacks[1].cb()
    })
    expect(fetchAutoEvents).toHaveBeenCalledTimes(2)
    expect(fetchAutoEvents.mock.calls[1][0]).toEqual(['2330', '2454'])
  })

  it('does not re-schedule when holdings are merely reordered (sorted key unchanged · Qwen R5 coverage)', () => {
    const fetchAutoEvents = vi.fn()
    const initialProps = {
      ready: true,
      holdings: [{ code: 'B' }, { code: 'A' }],
      fetchAutoEvents,
    }
    const { rerender } = renderHook((p) => useDeferredAutoEventsFetch(p), {
      initialProps,
    })
    expect(idleSpy).toHaveBeenCalledTimes(1)
    act(() => {
      scheduledCallbacks[0].cb()
    })
    expect(fetchAutoEvents).toHaveBeenCalledWith(['A', 'B'])

    // Same codes, different array order — sort + join keeps the key
    // stable so the ref dedup blocks re-scheduling.
    rerender({
      ...initialProps,
      holdings: [{ code: 'A' }, { code: 'B' }],
    })
    expect(idleSpy).toHaveBeenCalledTimes(1)
    expect(fetchAutoEvents).toHaveBeenCalledTimes(1)
  })

  it('stays idempotent when the guaranteed timer fires before the idle callback (Qwen R5 reverse order)', () => {
    const fetchAutoEvents = vi.fn()
    renderHook(() =>
      useDeferredAutoEventsFetch({
        ready: true,
        holdings: [{ code: '2330' }],
        fetchAutoEvents,
      })
    )
    // Timer wins first (e.g. browser throttled the idle queue in a
    // hidden / mobile-aggressive tab and the setTimeout cap fired
    // sooner).
    act(() => {
      vi.advanceTimersByTime(FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS)
    })
    expect(fetchAutoEvents).toHaveBeenCalledTimes(1)
    // Now the idle callback fires late; the schedule-local fired flag
    // must keep the fan-out idempotent.
    act(() => {
      scheduledCallbacks[0].cb()
    })
    expect(fetchAutoEvents).toHaveBeenCalledTimes(1)
  })

  it('falls back to setTimeout-only path when requestIdleCallback is unavailable (Safari)', () => {
    delete window.requestIdleCallback
    const fetchAutoEvents = vi.fn()
    renderHook(() =>
      useDeferredAutoEventsFetch({
        ready: true,
        holdings: [{ code: '2330' }],
        fetchAutoEvents,
      })
    )
    expect(fetchAutoEvents).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS)
    })
    expect(fetchAutoEvents).toHaveBeenCalledTimes(1)
  })
})

describe('portfolio switch integration (useAutoEventCalendar + useDeferredAutoEventsFetch + useEventCalendarSourceStatus)', () => {
  const flushMicrotasks = async (turns = 6) => {
    for (let i = 0; i < turns; i += 1) {
      await Promise.resolve()
    }
  }

  const calendarEventFor = (pid) => ({
    id: `fomc-${pid}`,
    date: '2027-01-27',
    eventDate: '2027-01-27',
    type: 'macro',
    eventType: 'macro',
    source: 'auto-calendar',
    title: `FOMC ${pid}`,
    stocks: [],
    status: 'pending',
    pred: 'neutral',
  })

  const useIntegratedCalendar = ({ ready, holdings, activePortfolioId, setNewsEvents }) => {
    const { fetchAutoEvents } = useAutoEventCalendar({ setNewsEvents, activePortfolioId })
    useDeferredAutoEventsFetch({ ready, holdings, fetchAutoEvents, activePortfolioId })
    return useEventCalendarSourceStatus()
  }

  beforeEach(() => {
    vi.useFakeTimers()
    __resetEventCalendarSourceStatusForTests()
    __resetNewsFeedRequestCacheForTests()
  })

  afterEach(() => {
    __resetEventCalendarSourceStatusForTests()
    __resetNewsFeedRequestCacheForTests()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('Walk 1: refetches and clears loading when switching A(holdings) -> B(empty) -> A', async () => {
    let eventsState = []
    const setNewsEvents = (updater) => {
      eventsState = typeof updater === 'function' ? updater(eventsState) : updater
    }
    let calendarCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        if (String(url).includes('/api/event-calendar')) {
          calendarCalls += 1
          return {
            ok: true,
            json: async () => ({ sourceStatus: {}, events: [calendarEventFor('a')] }),
          }
        }
        return { ok: true, json: async () => ({ items: [] }) }
      })
    )

    const { result, rerender } = renderHook(
      ({ activePortfolioId, holdings }) =>
        useIntegratedCalendar({ ready: true, holdings, activePortfolioId, setNewsEvents }),
      { initialProps: { activePortfolioId: 'a', holdings: [{ code: '2330' }] } }
    )

    await act(async () => {
      vi.advanceTimersByTime(FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS)
      await flushMicrotasks()
    })
    expect(calendarCalls).toBe(1)
    expect(result.current.loading).toBe(false)
    expect(result.current.hasFetched).toBe(true)

    // Switch to empty portfolio B
    rerender({ activePortfolioId: 'b', holdings: [] })
    expect(result.current.loading).toBe(false)
    expect(result.current.hasFetched).toBe(false)

    // Switch back to portfolio A with the exact same holdings
    rerender({ activePortfolioId: 'a', holdings: [{ code: '2330' }] })
    await act(async () => {
      vi.advanceTimersByTime(FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS)
      await flushMicrotasks()
    })
    expect(calendarCalls).toBe(2)
    expect(result.current.loading).toBe(false)
    expect(result.current.hasFetched).toBe(true)
    expect(eventsState.some((e) => e.id === 'fomc-a')).toBe(true)
  })

  it('Walk 2: refetches and clears loading when switching to another portfolio with identical holdings', async () => {
    let eventsState = []
    const setNewsEvents = (updater) => {
      eventsState = typeof updater === 'function' ? updater(eventsState) : updater
    }
    let currentLabel = 'a'
    let calendarCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        if (String(url).includes('/api/event-calendar')) {
          calendarCalls += 1
          return {
            ok: true,
            json: async () => ({ sourceStatus: {}, events: [calendarEventFor(currentLabel)] }),
          }
        }
        return { ok: true, json: async () => ({ items: [] }) }
      })
    )

    const { result, rerender } = renderHook(
      ({ activePortfolioId, holdings }) =>
        useIntegratedCalendar({ ready: true, holdings, activePortfolioId, setNewsEvents }),
      { initialProps: { activePortfolioId: 'a', holdings: [{ code: '2330' }] } }
    )

    await act(async () => {
      vi.advanceTimersByTime(FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS)
      await flushMicrotasks()
    })
    expect(calendarCalls).toBe(1)
    expect(eventsState.some((e) => e.id === 'fomc-a')).toBe(true)

    currentLabel = 'b'
    eventsState = []
    rerender({ activePortfolioId: 'b', holdings: [{ code: '2330' }] })
    await act(async () => {
      vi.advanceTimersByTime(FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS)
      await flushMicrotasks()
    })
    expect(calendarCalls).toBe(2)
    expect(result.current.loading).toBe(false)
    expect(result.current.hasFetched).toBe(true)
    expect(eventsState.some((e) => e.id === 'fomc-b')).toBe(true)
  })

  it('fetches only once across 10 re-renders of the same portfolio and holdings', async () => {
    let calendarCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        if (String(url).includes('/api/event-calendar')) {
          calendarCalls += 1
          return {
            ok: true,
            json: async () => ({ sourceStatus: {}, events: [calendarEventFor('a')] }),
          }
        }
        return { ok: true, json: async () => ({ items: [] }) }
      })
    )

    const { rerender } = renderHook(
      ({ activePortfolioId, holdings }) =>
        useIntegratedCalendar({
          ready: true,
          holdings,
          activePortfolioId,
          setNewsEvents: vi.fn(),
        }),
      { initialProps: { activePortfolioId: 'a', holdings: [{ code: '2330' }] } }
    )

    await act(async () => {
      vi.advanceTimersByTime(FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS)
      await flushMicrotasks()
    })
    for (let i = 0; i < 10; i += 1) {
      rerender({ activePortfolioId: 'a', holdings: [{ code: '2330' }] })
    }
    await act(async () => {
      vi.advanceTimersByTime(FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS)
      await flushMicrotasks()
    })
    expect(calendarCalls).toBe(1)
  })

  it('keeps only the final portfolio events after 3 rapid switches while earlier requests resolve late', async () => {
    let eventsState = []
    const setNewsEvents = (updater) => {
      eventsState = typeof updater === 'function' ? updater(eventsState) : updater
    }
    const resolvers = {}
    vi.stubGlobal(
      'fetch',
      vi.fn((url) => {
        const str = String(url)
        if (!str.includes('/api/event-calendar')) {
          return Promise.resolve({ ok: true, json: async () => ({ items: [] }) })
        }
        const codes = new URL(str, 'http://localhost').searchParams.get('codes')
        return new Promise((resolve) => {
          resolvers[codes] = (label) =>
            resolve({
              ok: true,
              json: async () => ({ sourceStatus: {}, events: [calendarEventFor(label)] }),
            })
        })
      })
    )

    const { result, rerender } = renderHook(
      ({ activePortfolioId, holdings }) =>
        useIntegratedCalendar({ ready: true, holdings, activePortfolioId, setNewsEvents }),
      { initialProps: { activePortfolioId: 'a', holdings: [{ code: '2330' }] } }
    )

    await act(async () => {
      vi.advanceTimersByTime(FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS)
    })
    expect(typeof resolvers['2330']).toBe('function')

    // Rapid switch to B, then C
    rerender({ activePortfolioId: 'b', holdings: [{ code: '2317' }] })
    await act(async () => {
      vi.advanceTimersByTime(FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS)
    })
    expect(typeof resolvers['2317']).toBe('function')

    rerender({ activePortfolioId: 'c', holdings: [{ code: '2454' }] })
    await act(async () => {
      vi.advanceTimersByTime(FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS)
    })
    expect(typeof resolvers['2454']).toBe('function')

    // Resolve C first, then late A and B
    await act(async () => {
      resolvers['2454']('c')
      await flushMicrotasks()
    })
    await act(async () => {
      resolvers['2330']('a')
      resolvers['2317']('b')
      await flushMicrotasks()
    })

    expect(result.current.loading).toBe(false)
    expect(result.current.hasFetched).toBe(true)
    expect(eventsState.map((e) => e.id)).toEqual(['fomc-c'])
  })

  it('fetches market-wide only while viewing built-in seed holdings before cloud settles, then fetches live codes once cloud settles', () => {
    const fetchAutoEvents = vi.fn()
    const seedHoldings = markSeedFallbackHoldings([{ code: '2330' }, { code: '2454' }])
    const { rerender } = renderHook(
      ({ holdings, cloudSettled, activePortfolioId }) =>
        useDeferredAutoEventsFetch({
          ready: true,
          holdings,
          fetchAutoEvents,
          activePortfolioId,
          cloudSettled,
        }),
      {
        initialProps: {
          holdings: seedHoldings,
          cloudSettled: false,
          activePortfolioId: 'me',
        },
      }
    )

    act(() => {
      vi.advanceTimersByTime(FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS)
    })
    expect(fetchAutoEvents).toHaveBeenCalledTimes(1)
    expect(fetchAutoEvents).toHaveBeenLastCalledWith([])

    // Seed marker disappears while cloud is still unsettled -> do NOT fetch per-stock yet
    rerender({
      holdings: [{ code: '2330' }, { code: '2454' }],
      cloudSettled: false,
      activePortfolioId: 'me',
    })
    act(() => {
      vi.advanceTimersByTime(FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS)
    })
    expect(fetchAutoEvents).toHaveBeenCalledTimes(1)

    // Cloud settles -> fetch once with current codes
    rerender({
      holdings: [{ code: '2317' }, { code: '3711' }],
      cloudSettled: true,
      activePortfolioId: 'me',
    })
    act(() => {
      vi.advanceTimersByTime(FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS)
    })
    expect(fetchAutoEvents).toHaveBeenCalledTimes(2)
    expect(fetchAutoEvents).toHaveBeenLastCalledWith(['2317', '3711'])

    // Normal browser (never saw seed holdings) fetches immediately even when cloudSettled is false
    const normalFetch = vi.fn()
    renderHook(() =>
      useDeferredAutoEventsFetch({
        ready: true,
        holdings: [{ code: '2330' }],
        fetchAutoEvents: normalFetch,
        activePortfolioId: 'p2',
        cloudSettled: false,
      })
    )
    act(() => {
      vi.advanceTimersByTime(FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS)
    })
    expect(normalFetch).toHaveBeenCalledTimes(1)
    expect(normalFetch).toHaveBeenCalledWith(['2330'])
  })

  it('fetches market-wide only when syncMeta marks an unverified dirty built-in list even if cloudSettled is true', () => {
    const builtIn = normalizeHoldings(getPortfolioFallback(OWNER_PORTFOLIO_ID, 'holdings-v2'), {})
    localStorage.clear()
    writeHoldingsSyncMeta(OWNER_PORTFOLIO_ID, {
      schemaVersion: 1,
      baseVersion: null,
      baseFingerprint: null,
      dirty: true,
      conflict: null,
    })
    try {
      const fetchAutoEvents = vi.fn()
      renderHook(() =>
        useDeferredAutoEventsFetch({
          ready: true,
          holdings: builtIn,
          fetchAutoEvents,
          activePortfolioId: OWNER_PORTFOLIO_ID,
          cloudSettled: true,
        })
      )
      act(() => {
        vi.advanceTimersByTime(FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS)
      })
      expect(fetchAutoEvents).toHaveBeenCalledTimes(1)
      expect(fetchAutoEvents).toHaveBeenLastCalledWith([])
    } finally {
      localStorage.clear()
    }
  })
})
