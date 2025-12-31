import { describe, it, expect } from 'vitest'
import {
  evaluateChipsCronOutcome,
  resolveChipsCronThresholds,
  CHIPS_CRON_FAIL_REASONS,
  CHIPS_CRON_DEGRADED_REASONS,
  DEFAULT_MIN_USABLE_RATIO,
} from '../../../../api/_lib/chips/cron-outcome.js'

// Reconciled honest-threshold policy (three-way signed off 2026-06-13 —
// .tmp/chips-cron-threshold/discussion.md R1-R5). Each `it` maps to one of the
// 10 regression cases locked in R3 + the degraded-reason precision (R5).

const base = {
  total: 0,
  succeeded: 0,
  failed: 0,
  fetchFailed: 0,
  coreDegraded: 0,
  skippedTimeBudget: 0,
}
const summary = (over) => ({ ...base, ...over })

describe('resolveChipsCronThresholds', () => {
  it('scales caps with universe size, with floors of 3 / 1', () => {
    expect(resolveChipsCronThresholds(29)).toEqual({
      minUsableRatio: 0.8,
      maxCoreDegraded: 5, // max(3, ceil(29*0.15)=5)
      maxFetchFailed: 2, // max(1, ceil(29*0.05)=2)
    })
    expect(resolveChipsCronThresholds(100)).toEqual({
      minUsableRatio: 0.8,
      maxCoreDegraded: 15,
      maxFetchFailed: 5,
    })
    // tiny universe → floors bind
    expect(resolveChipsCronThresholds(2)).toEqual({
      minUsableRatio: 0.8,
      maxCoreDegraded: 3,
      maxFetchFailed: 1,
    })
  })

  it('treats 0 / invalid total as 0 (floors still apply)', () => {
    expect(resolveChipsCronThresholds(0).maxCoreDegraded).toBe(3)
    expect(resolveChipsCronThresholds(undefined).maxFetchFailed).toBe(1)
  })

  it('honors option overrides', () => {
    expect(
      resolveChipsCronThresholds(29, {
        minUsableRatio: 0.5,
        maxCoreDegraded: 99,
        maxFetchFailed: 9,
      })
    ).toEqual({
      minUsableRatio: 0.5,
      maxCoreDegraded: 99,
      maxFetchFailed: 9,
    })
  })
})

describe('evaluateChipsCronOutcome — hard-fail signals', () => {
  // Case 3: time budget truncation → fail (capacity signal, checked first)
  it('fails on skippedTimeBudget > 0 even when ratio is high', () => {
    const out = evaluateChipsCronOutcome(
      summary({ total: 60, succeeded: 57, skippedTimeBudget: 3 })
    )
    expect(out.ok).toBe(false)
    expect(out.status).toBe('failed')
    expect(out.reason).toBe(CHIPS_CRON_FAIL_REASONS.TIME_BUDGET_SKIPPED)
  })

  // Case 5: broad upstream outage → fail on fetch_failed cap
  it('fails on fetchFailed over cap (heavy upstream outage)', () => {
    const out = evaluateChipsCronOutcome(
      summary({ total: 29, succeeded: 9, failed: 20, fetchFailed: 20 })
    )
    expect(out.ok).toBe(false)
    expect(out.reason).toBe(CHIPS_CRON_FAIL_REASONS.FETCH_FAILED_CAP)
  })

  // Case 2 (former L188): 1 of 2 fetch_failed → ratio 0.5 < 0.8.
  // fetchFailed=1 is NOT over cap max(1,ceil(2*.05))=1, so it falls through to ratio.
  it('fails a 1-of-2 fetch_failed run via the usable-ratio floor', () => {
    const out = evaluateChipsCronOutcome(
      summary({ total: 2, succeeded: 1, failed: 1, fetchFailed: 1 })
    )
    expect(out.ok).toBe(false)
    expect(out.reason).toBe(CHIPS_CRON_FAIL_REASONS.USABLE_RATIO_FLOOR)
  })

  it('fails on usable-ratio floor (broad coreDegraded, ratio just under 0.8)', () => {
    // 100 stocks, 79 usable = 0.79 < 0.8; degraded split keeps both caps clear
    const out = evaluateChipsCronOutcome(
      summary({ total: 100, succeeded: 79, failed: 21, coreDegraded: 16, fetchFailed: 5 })
    )
    expect(out.ok).toBe(false)
    expect(out.reason).toBe(CHIPS_CRON_FAIL_REASONS.USABLE_RATIO_FLOOR)
  })

  it('fails on core_degraded cap when ratio passes but coreDegraded clusters', () => {
    // 30 stocks, 24 usable (ratio exactly 0.8 → passes), 6 coreDegraded > cap 5
    const out = evaluateChipsCronOutcome(
      summary({ total: 30, succeeded: 24, failed: 6, coreDegraded: 6 })
    )
    expect(out.ok).toBe(false)
    expect(out.reason).toBe(CHIPS_CRON_FAIL_REASONS.CORE_DEGRADED_CAP)
  })
})

describe('evaluateChipsCronOutcome — fail precedence + boundaries', () => {
  it('checks fetchFailed before ratio (keeps the heavier reason)', () => {
    // ratio 0.79 AND fetchFailed over cap → reason must be fetch_failed_cap, not ratio
    const out = evaluateChipsCronOutcome(
      summary({ total: 29, succeeded: 22, failed: 7, fetchFailed: 7 })
    )
    expect(out.reason).toBe(CHIPS_CRON_FAIL_REASONS.FETCH_FAILED_CAP)
  })

  it('ratio floor is strict <: exactly 0.8 passes, one less fails', () => {
    const pass = evaluateChipsCronOutcome(
      summary({ total: 100, succeeded: 80, failed: 20, coreDegraded: 15, fetchFailed: 5 })
    )
    expect(pass.ok).toBe(true)
    const fail = evaluateChipsCronOutcome(
      summary({ total: 100, succeeded: 79, failed: 21, coreDegraded: 16, fetchFailed: 5 })
    )
    expect(fail.ok).toBe(false)
    expect(fail.reason).toBe(CHIPS_CRON_FAIL_REASONS.USABLE_RATIO_FLOOR)
  })

  it('coreDegraded cap boundary: at cap passes, cap+1 fails', () => {
    // 100 stocks: coreDegraded cap = 15
    const atCap = evaluateChipsCronOutcome(
      summary({ total: 100, succeeded: 85, failed: 15, coreDegraded: 15 })
    )
    expect(atCap.ok).toBe(true)
    const overCap = evaluateChipsCronOutcome(
      summary({ total: 100, succeeded: 84, failed: 16, coreDegraded: 16 })
    )
    expect(overCap.ok).toBe(false)
    expect(overCap.reason).toBe(CHIPS_CRON_FAIL_REASONS.CORE_DEGRADED_CAP)
  })

  it('fetchFailed cap boundary: at cap passes, cap+1 fails', () => {
    // 100 stocks: fetchFailed cap = 5
    const atCap = evaluateChipsCronOutcome(
      summary({ total: 100, succeeded: 95, failed: 5, fetchFailed: 5 })
    )
    expect(atCap.ok).toBe(true)
    const overCap = evaluateChipsCronOutcome(
      summary({ total: 100, succeeded: 94, failed: 6, fetchFailed: 6 })
    )
    expect(overCap.ok).toBe(false)
    expect(overCap.reason).toBe(CHIPS_CRON_FAIL_REASONS.FETCH_FAILED_CAP)
  })
})

describe('evaluateChipsCronOutcome — success (clean + degraded)', () => {
  // Case 4: production baseline — the bug we are fixing (used to 500, now 200)
  it('29 stocks with 4 thin-stock coreDegraded → SUCCESS (degraded), not failure', () => {
    const out = evaluateChipsCronOutcome(
      summary({ total: 29, succeeded: 25, failed: 4, coreDegraded: 4 })
    )
    expect(out.ok).toBe(true)
    expect(out.status).toBe('degraded')
    expect(out.reason).toBe(CHIPS_CRON_DEGRADED_REASONS.CORE_DEGRADED_PRESENT)
    expect(out.usableRatio).toBeCloseTo(25 / 29, 5)
  })

  // Case 10: fully clean
  it('all-succeeded → clean, no reason', () => {
    const out = evaluateChipsCronOutcome(summary({ total: 29, succeeded: 29 }))
    expect(out).toMatchObject({ ok: true, status: 'clean', reason: null })
  })

  it('treats sectorFlowError as degraded (not red), consistent with focusError', () => {
    // §1 market sectorFlow is a best-effort supplementary section like §3 focus
    // cards: core clean → never red, but a section failure is degraded (amber),
    // not invisible (W2-B, Qwen review #2).
    const out = evaluateChipsCronOutcome(
      summary({ total: 29, succeeded: 29, sectorFlowError: 'timeout' })
    )
    expect(out).toMatchObject({ ok: true, status: 'degraded', reason: 'sector_flow_failed' })
    expect(out.signals.sectorFlowError).toBe(true)
  })

  it('degraded reason precedence: fetchFailed > coreDegraded > focusError, all _present (never _cap)', () => {
    // fetchFailed present (under cap) wins
    const a = evaluateChipsCronOutcome(
      summary({ total: 29, succeeded: 27, failed: 2, fetchFailed: 1, coreDegraded: 1 })
    )
    expect(a.status).toBe('degraded')
    expect(a.reason).toBe(CHIPS_CRON_DEGRADED_REASONS.FETCH_FAILED_PRESENT)
    // coreDegraded present (no fetch) → core_degraded_present, NOT core_degraded_cap
    const b = evaluateChipsCronOutcome(
      summary({ total: 29, succeeded: 28, failed: 1, coreDegraded: 1 })
    )
    expect(b.reason).toBe(CHIPS_CRON_DEGRADED_REASONS.CORE_DEGRADED_PRESENT)
    expect(b.reason).not.toContain('cap')
    // focus-only failure → focus_build_failed
    const c = evaluateChipsCronOutcome(summary({ total: 29, succeeded: 29, focusError: 'boom' }))
    expect(c.status).toBe('degraded')
    expect(c.reason).toBe(CHIPS_CRON_DEGRADED_REASONS.FOCUS_BUILD_FAILED)
  })
})

describe('evaluateChipsCronOutcome — edge denominators', () => {
  // Case 1: denominator uses total directly (stock-only); a stray skippedNonStock
  // on the summary must NOT shrink the denominator (the R1 blocker).
  it('ignores skippedNonStock — denominator is total', () => {
    const out = evaluateChipsCronOutcome(summary({ total: 3, succeeded: 3, skippedNonStock: 7 }))
    expect(out.ok).toBe(true)
    expect(out.status).toBe('clean')
    expect(out.usableRatio).toBe(1)
  })

  // Case 9: empty / all-non-stock universe → ratio defaults to 1, no red, no throw
  it('considered===0 (empty universe) → clean, ratio 1', () => {
    const out = evaluateChipsCronOutcome(summary({ total: 0, succeeded: 0 }))
    expect(out).toMatchObject({ ok: true, status: 'clean' })
    expect(out.usableRatio).toBe(1)
  })

  // Case 8: succeeded===0 is caught upstream (:278), but if it reaches here the
  // function must still fail (defensive) — skippedTimeBudget wins when present.
  it('defensively fails when succeeded===0 reaches the function', () => {
    expect(
      evaluateChipsCronOutcome(summary({ total: 9, succeeded: 0, skippedTimeBudget: 9 })).reason
    ).toBe(CHIPS_CRON_FAIL_REASONS.TIME_BUDGET_SKIPPED)
    expect(
      evaluateChipsCronOutcome(summary({ total: 9, succeeded: 0, failed: 9, fetchFailed: 9 })).ok
    ).toBe(false)
  })

  it('exposes DEFAULT_MIN_USABLE_RATIO = 0.8', () => {
    expect(DEFAULT_MIN_USABLE_RATIO).toBe(0.8)
  })
})
