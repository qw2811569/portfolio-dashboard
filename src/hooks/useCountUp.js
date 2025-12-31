// @ts-check
import { useEffect, useRef, useState } from 'react'

/**
 * First-mount count-up animation. On the very first render after the hook
 * gains a finite numeric `target`, kicks off a 0 → `target` cubic ease-out
 * animation over `duration` ms via requestAnimationFrame. The first render
 * (before the effect runs) returns the target value, so SSR and unit-test
 * snapshots see the final figure even if no frames tick. Subsequent target
 * changes snap immediately (no animation) — leave per-update rolling
 * effects to the existing AnimatedNumber settle pattern.
 *
 * Honours `prefers-reduced-motion: reduce` by skipping the animation
 * entirely (returns target throughout).
 *
 * @param {number} target  Target number to animate towards.
 * @param {number} [duration]  Animation duration in ms; default 900.
 * @returns {number}  The current animated value (or `target` once settled).
 */
export function useCountUp(target, duration = 900) {
  const safeTarget = Number.isFinite(target) ? target : 0
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const safeDuration = Math.max(1, Number(duration) || 0)
  // null means "not animating" → return target. During animation, holds the
  // current eased value. Going back to null on completion lets future
  // target updates render the final figure crisply.
  const [override, setOverride] = useState(/** @type {number | null} */ (null))
  const hasRunRef = useRef(false)

  useEffect(() => {
    if (hasRunRef.current) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reason: later target changes must clear any canceled first-mount RAF override so callers snap to the latest true value.
      setOverride(null)
      return undefined
    }
    hasRunRef.current = true

    if (typeof window === 'undefined') return undefined

    // Vite's `import.meta.env.MODE` is the framework-aware test signal —
    // 'test' in vitest (jsdom syncronous effects) → snap to target so
    // user-facing snapshot/text assertions see the final value without
    // depending on RAF mocking. Tests that need to exercise the animation
    // override via `vi.stubEnv('MODE', 'development')`.
    const viteMode = /** @type {any} */ (import.meta).env?.MODE
    if (viteMode === 'test') {
      return undefined
    }

    const reducedMotionQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null
    if (reducedMotionQuery && reducedMotionQuery.matches) return undefined

    if (typeof window.requestAnimationFrame !== 'function') return undefined

    setOverride(0)
    const start = performance.now()
    let raf = 0
    const tick = (now) => {
      const t = Math.min(1, (now - start) / safeDuration)
      const eased = 1 - Math.pow(1 - t, 3)
      if (t < 1) {
        setOverride(safeTarget * eased)
        raf = window.requestAnimationFrame(tick)
      } else {
        setOverride(null)
      }
    }
    raf = window.requestAnimationFrame(tick)
    return () => {
      if (raf) window.cancelAnimationFrame(raf)
    }
  }, [safeTarget, safeDuration])

  return override !== null ? override : safeTarget
}
