// @ts-check
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useCountUp } from '../../src/hooks/useCountUp.js'

describe('useCountUp', () => {
  let nowValue = 0
  let originalRaf
  let originalCaf
  let originalNow
  let originalMatchMedia
  const frameMs = 16

  beforeEach(() => {
    nowValue = 0

    originalRaf = window.requestAnimationFrame
    originalCaf = window.cancelAnimationFrame
    originalNow = performance.now
    originalMatchMedia = window.matchMedia
    vi.useFakeTimers()

    // Hook short-circuits when import.meta.env.MODE === 'test' so that
    // user-facing snapshot tests see the target value without RAF mocking.
    // Override to 'development' so per-frame animation logic exercises here.
    vi.stubEnv('MODE', 'development')

    window.requestAnimationFrame = vi.fn((cb) =>
      window.setTimeout(() => cb(performance.now()), frameMs)
    )
    window.cancelAnimationFrame = vi.fn((id) => {
      window.clearTimeout(id)
    })
    performance.now = () => nowValue
    window.matchMedia = vi.fn().mockReturnValue({ matches: false })
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    window.requestAnimationFrame = originalRaf
    window.cancelAnimationFrame = originalCaf
    performance.now = originalNow
    window.matchMedia = originalMatchMedia
    vi.unstubAllEnvs()
  })

  function runNextRaf(elapsed) {
    nowValue += elapsed
    vi.advanceTimersByTime(frameMs)
  }

  it('snaps to the target when import.meta.env.MODE is test (so user-facing assertions see the final value)', () => {
    vi.stubEnv('MODE', 'test')
    const { result } = renderHook(() => useCountUp(1000, 900))
    expect(result.current).toBe(1000)
  })

  it('animates from 0 toward the target across frames and settles at exact target', () => {
    const { result } = renderHook(() => useCountUp(1000, 900))

    act(() => {
      runNextRaf(0) // first RAF tick: setOverride(0)
    })
    expect(result.current).toBe(0)

    act(() => {
      runNextRaf(450) // halfway through
    })
    expect(result.current).toBeGreaterThan(0)
    expect(result.current).toBeLessThan(1000)

    act(() => {
      runNextRaf(1000) // run past duration
    })
    expect(result.current).toBe(1000)
  })

  it('snaps to target immediately when prefers-reduced-motion is reduce', () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true })
    const { result } = renderHook(() => useCountUp(1000, 900))
    expect(result.current).toBe(1000)
  })

  it('does not re-animate when target changes after first run', () => {
    const { result, rerender } = renderHook(({ target }) => useCountUp(target, 100), {
      initialProps: { target: 500 },
    })

    act(() => {
      runNextRaf(200) // settle
    })
    expect(result.current).toBe(500)

    const rafCallsBefore = window.requestAnimationFrame.mock.calls.length
    rerender({ target: 800 })
    // No new RAF should fire on rerender; value snaps directly.
    expect(result.current).toBe(800)
    expect(window.requestAnimationFrame).toHaveBeenCalledTimes(rafCallsBefore)
  })

  it('clears the first-mount override when target changes before animation completes', () => {
    const { result, rerender } = renderHook(({ target }) => useCountUp(target, 900), {
      initialProps: { target: 1000 },
    })

    act(() => {
      runNextRaf(0)
      runNextRaf(450)
    })
    expect(result.current).toBeGreaterThan(0)
    expect(result.current).toBeLessThan(1000)

    rerender({ target: 136793 })
    act(() => {
      vi.runOnlyPendingTimers()
    })

    expect(result.current).toBe(136793)
  })

  it('handles non-finite targets by treating them as 0', () => {
    const { result } = renderHook(() => useCountUp(Number.NaN, 100))
    act(() => {
      runNextRaf(200)
    })
    expect(result.current).toBe(0)
  })
})
