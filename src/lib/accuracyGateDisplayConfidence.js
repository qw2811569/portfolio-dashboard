// @ts-check
/**
 * AccuracyGate **display** confidence tier · per dashboard-redesign-spec
 * :260-261 (AA + DD pattern).
 *
 * **What this represents** — the UI confidence tier shown in the
 * `editorial-confidence-chip` after the AccuracyGate has already passed
 * (showHeadlineGate=false). It is NOT the model's raw confidence; it is
 * a deterministic mapping from data-quality signals (price freshness +
 * usable today P&L) into a user-facing percentage label, so the chip's
 * number is auditable and not a black-box model output.
 *
 * **Why three tiers** — the gate itself filters out everything below the
 * spec's hard threshold (`AccuracyGate prompt < 0.7`,
 * src/lib/accuracyGate.js:8-14); above the gate we only need to surface
 * "how strong is the data backing right now":
 *   - CLEAN (92): today P&L numeric + price fresh — best-case data shape
 *   - STALE (86): today P&L numeric but price stale — show but warn
 *   - FALLBACK (78): today P&L missing → showing cumulative — degraded
 *
 * Range intentionally caps at 92% (never claim 100%) and floors at 78%
 * (anything weaker fails the gate and shows AccuracyGateBlock instead).
 *
 * **Single source of truth** — DashboardPanel and any future surface
 * that displays AI confidence (Daily ritual hero / Holdings detail
 * thesis / news verdict band) reads from here, so a spec adjustment to
 * tier values touches one file.
 */

/** @type {Readonly<Record<'CLEAN' | 'STALE' | 'FALLBACK', number>>} */
export const ACCURACY_GATE_DISPLAY_CONFIDENCE = Object.freeze({
  CLEAN: 92, // today P&L numeric + fresh price data
  STALE: 86, // today P&L numeric but stale
  FALLBACK: 78, // today P&L missing → cumulative fallback shown
})

/**
 * Derive the display-confidence percentage from data-quality flags.
 *
 * @param {{ todayPnlUsable?: boolean, todayPnlStale?: boolean }} signals
 * @returns {number}
 */
export function deriveAccuracyGateDisplayConfidence({ todayPnlUsable, todayPnlStale }) {
  if (!todayPnlUsable) return ACCURACY_GATE_DISPLAY_CONFIDENCE.FALLBACK
  if (todayPnlStale) return ACCURACY_GATE_DISPLAY_CONFIDENCE.STALE
  return ACCURACY_GATE_DISPLAY_CONFIDENCE.CLEAN
}
