// @vitest-environment jsdom

import { renderHook, act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  useDeferredAutoEventsFetch,
  FETCH_AUTO_EVENTS_IDLE_TIMEOUT_MS,
  FETCH_AUTO_EVENTS_GUARANTEED_FALLBACK_MS,
} from '../../src/hooks/useDeferredAutoEventsFetch.js'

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
