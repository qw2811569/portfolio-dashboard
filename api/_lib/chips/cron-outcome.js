// @ts-check
// Pure policy for the chips collect-cron success/failure decision.
//
// Why this exists (2026-06-13, deep-consensus R1-R5 in
// .tmp/chips-cron-threshold/discussion.md): the old handler marked the whole
// cron a FAILURE (HTTP 500 + red marker) whenever a SINGLE stock degraded
// (`summary.failed > 0`). In production 2-4 thin stocks miss a margin/inst
// source EVERY run (transient `coreDegraded`), so the marker cried wolf daily
// and a real incident would be buried in the noise.
//
// Honest policy: a written snapshot that serves most stocks is a SUCCESS — the
// endpoint live-fetches the few degraded/missing codes on demand. We only hard
// -fail on signals that mean "ops must act": the job ran out of time budget
// (codes never ran), a heavy upstream outage (many all-source `fetch_failed`),
// or broad degradation (usable ratio below floor). `succeeded === 0` and a
// snapshot write failure are caught UPSTREAM (they throw before this runs).
//
// Thresholds are calibrated to the observed jcv-dev baseline (2-4 coreDegraded)
// and were arbitrated to the tighter of two reviewer proposals (R3 §分歧1):
// fetch_failed is the heavier "all three sources down" signal, so its cap is
// tightest.

/** Hard-fail reasons (cron marked FAILURE → 500 + red marker). */
export const CHIPS_CRON_FAIL_REASONS = Object.freeze({
  ALL_STOCKS_FAILED: 'all_stocks_failed',
  WRITE_FAILED: 'write_failed',
  TIME_BUDGET_SKIPPED: 'time_budget_skipped',
  FETCH_FAILED_CAP: 'fetch_failed_cap',
  USABLE_RATIO_FLOOR: 'usable_ratio_floor',
  CORE_DEGRADED_CAP: 'core_degraded_cap',
})

/** Soft-degraded reasons (cron is SUCCESS but not clean → consumed by the
 *  amber server-health rendering fast-follow PR). */
export const CHIPS_CRON_DEGRADED_REASONS = Object.freeze({
  FETCH_FAILED_PRESENT: 'fetch_failed_present',
  CORE_DEGRADED_PRESENT: 'core_degraded_present',
  FOCUS_BUILD_FAILED: 'focus_build_failed',
  SECTOR_FLOW_FAILED: 'sector_flow_failed',
})

export const DEFAULT_MIN_USABLE_RATIO = 0.8

/**
 * Resolve the three policy thresholds for a given universe size. All three are
 * overridable via options for tests / future tuning.
 * @param {number} total stock-only universe size (already excludes non-stocks)
 * @param {{ minUsableRatio?: number, maxCoreDegraded?: number, maxFetchFailed?: number }} [options]
 */
export function resolveChipsCronThresholds(total, options = {}) {
  const t = Number.isFinite(total) && total > 0 ? total : 0
  return {
    // Broad-degradation floor: fraction of the universe that must stay usable.
    minUsableRatio: options.minUsableRatio ?? DEFAULT_MIN_USABLE_RATIO,
    // Thin-stock cluster cap: a handful of coreDegraded is normal; a cluster is not.
    maxCoreDegraded: options.maxCoreDegraded ?? Math.max(3, Math.ceil(t * 0.15)),
    // Heavy-upstream cap: all-three-sources-down is serious → tightest cap.
    maxFetchFailed: options.maxFetchFailed ?? Math.max(1, Math.ceil(t * 0.05)),
  }
}

/**
 * @typedef {object} ChipsCronOutcome
 * @property {boolean} ok                      true = cron SUCCESS (write a green/amber marker)
 * @property {'clean'|'degraded'|'failed'} status
 * @property {string|null} reason              fail reason (status==='failed') or degraded reason (status==='degraded')
 * @property {number} usableRatio
 * @property {{ minUsableRatio: number, maxCoreDegraded: number, maxFetchFailed: number }} thresholds
 * @property {{ total: number, succeeded: number, fetchFailed: number, coreDegraded: number, skippedTimeBudget: number, focusError: boolean }} signals
 */

/**
 * Decide whether a WRITTEN chips snapshot is a cron success. Pure — no I/O.
 * Caller guarantees `succeeded === 0` and write-failures already threw upstream.
 * @param {Record<string, any>} summary the cron run summary
 * @param {{ minUsableRatio?: number, maxCoreDegraded?: number, maxFetchFailed?: number }} [options]
 * @returns {ChipsCronOutcome}
 */
export function evaluateChipsCronOutcome(summary, options = {}) {
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const total = Number(summary?.total) || 0
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const succeeded = Number(summary?.succeeded) || 0
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const fetchFailed = Number(summary?.fetchFailed) || 0
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const coreDegraded = Number(summary?.coreDegraded) || 0
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const skippedTimeBudget = Number(summary?.skippedTimeBudget) || 0
  const focusError = Boolean(summary?.focusError)
  // sectorFlow (§1 market sectors) is a best-effort supplementary section like
  // focus (§3 cards) — both fall back to mock for the user on failure, so a
  // sectorFlow failure is treated as degraded (not red, not invisible), the
  // same as focusError (W2-B, Qwen review #2).
  const sectorFlowError = Boolean(summary?.sectorFlowError)

  // Denominator is `total` directly: it is ALREADY the stock-only universe
  // (non-stocks are filtered before counting). Subtracting skippedNonStock here
  // would double-count and could go negative (R1 blocker).
  const considered = total
  const usableRatio = considered > 0 ? succeeded / considered : 1
  const thresholds = resolveChipsCronThresholds(total, options)
  const signals = {
    total,
    succeeded,
    fetchFailed,
    coreDegraded,
    skippedTimeBudget,
    focusError,
    sectorFlowError,
  }

  const fail = (reason) => ({
    ok: false,
    status: /** @type {const} */ ('failed'),
    reason,
    usableRatio,
    thresholds,
    signals,
  })

  // Fail order: capacity → heavy upstream → broad → thin-stock cluster.
  if (skippedTimeBudget > 0) return fail(CHIPS_CRON_FAIL_REASONS.TIME_BUDGET_SKIPPED)
  if (fetchFailed > thresholds.maxFetchFailed) return fail(CHIPS_CRON_FAIL_REASONS.FETCH_FAILED_CAP)
  if (considered > 0 && usableRatio < thresholds.minUsableRatio) {
    return fail(CHIPS_CRON_FAIL_REASONS.USABLE_RATIO_FLOOR)
  }
  if (coreDegraded > thresholds.maxCoreDegraded)
    return fail(CHIPS_CRON_FAIL_REASONS.CORE_DEGRADED_CAP)

  // SUCCESS. Surface honest degradation (within tolerance) for the amber consumer.
  const degraded = coreDegraded > 0 || fetchFailed > 0 || focusError || sectorFlowError
  let degradedReason = null
  if (fetchFailed > 0) degradedReason = CHIPS_CRON_DEGRADED_REASONS.FETCH_FAILED_PRESENT
  else if (coreDegraded > 0) degradedReason = CHIPS_CRON_DEGRADED_REASONS.CORE_DEGRADED_PRESENT
  else if (focusError) degradedReason = CHIPS_CRON_DEGRADED_REASONS.FOCUS_BUILD_FAILED
  else if (sectorFlowError) degradedReason = CHIPS_CRON_DEGRADED_REASONS.SECTOR_FLOW_FAILED

  return {
    ok: true,
    status: degraded ? 'degraded' : 'clean',
    reason: degradedReason,
    usableRatio,
    thresholds,
    signals,
  }
}
