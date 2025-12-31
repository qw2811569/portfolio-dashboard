// @ts-check
/**
 * Daily holding tone derivation · v2 handoff §3.3 stock breakdown filter chips.
 *
 * Maps a holding's `changePct` into a four-way tone bucket so the daily
 * report's filter chips (全部 / 今日異常 / 順風 / 逆風) can partition a 20+
 * holdings list into "what to look at first" without burying the alerts.
 *
 * The thresholds are deliberately tied to the product's existing
 * `Math.abs(changePct) > 3` anomaly definition (src/lib/dailyAnalysisRuntime.js
 * line 292; surfaced as 「異常波動 (>3%)」 in DailyReportSections.jsx) so a
 * +4.2% holding cannot appear in `AnomaliesSection` while disappearing from
 * the default 今日異常 chip — that mismatch was the explicit reason Codex
 * §3.3 R0 consult #1 rejected the original 5/2/-3 proposal.
 */

/**
 * Hard threshold for the upper bound of an "alert" upward move. Mirrors the
 * existing `> ANOMALY_PCT_THRESHOLD` used by `buildDailyEventCollections`.
 */
export const ANOMALY_PCT_THRESHOLD = 3

/**
 * Lower threshold to surface a holding as "順風 (pos)". Below `ANOMALY_PCT_THRESHOLD`
 * (so warn/neg dominate when the move is large) but high enough to filter out
 * day-to-day jitter.
 */
export const POS_PCT_THRESHOLD = 2

/** @typedef {'pos' | 'neg' | 'warn' | 'flat'} DailyHoldingTone */

/**
 * Derive the four-way tone bucket from a holding change row.
 *
 * - `> ANOMALY_PCT_THRESHOLD` (i.e. +3.01% and up) → `warn` (overheating, an alert)
 * - `< -ANOMALY_PCT_THRESHOLD` (i.e. -3.01% and lower) → `neg` (逆風)
 * - `>= POS_PCT_THRESHOLD` (i.e. +2% to +3%) → `pos` (順風, not yet an alert)
 * - everything else (including missing / NaN / |pct| < 2%) → `flat`
 *
 * @param {{ changePct?: number | null | undefined }} change
 * @returns {DailyHoldingTone}
 */
export function deriveDailyHoldingTone(change) {
  const pct = change?.changePct
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return 'flat'
  if (pct > ANOMALY_PCT_THRESHOLD) return 'warn'
  if (pct < -ANOMALY_PCT_THRESHOLD) return 'neg'
  if (pct >= POS_PCT_THRESHOLD) return 'pos'
  return 'flat'
}

/**
 * "今日異常" predicate — a holding is in the alert chip when it overheated
 * (`warn`) or pulled back hard (`neg`). Mirrors mockup
 * `panes.jsx:547` `isAlert = t === 'warn' || t === 'neg'`.
 *
 * @param {DailyHoldingTone} tone
 * @returns {boolean}
 */
export function isAlertTone(tone) {
  return tone === 'warn' || tone === 'neg'
}
