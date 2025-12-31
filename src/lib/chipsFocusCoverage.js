// @ts-check

/**
 * #1109 FIX2 (Codex R2 R2-F1-EMPTY): the single admission rule for the focus
 * empty state「本期持倉中沒有價與籌碼明顯背離的標的」. CHIPS LOCK 契約 8 第 1 點:
 * stale/缺漏掃描不准謊稱無背離 — an empty card list is an answer only when the scan
 * JUDGED every holding it was asked to cover. A holding whose price or chips series
 * came back empty without an error, was too sparse to align, or was cut by the
 * deadline is unjudged, not「no divergence」.
 *
 * The producer (api/_lib/chips/focus-cron.js) refuses to publish anything else and
 * every reader (api/chips-overview.js today / walkback / inventory, the client LKG in
 * src/hooks/api/useChipsOverview.js) refuses to serve anything else. `judged` is
 * required, not optional: payloads persisted before it existed cannot prove that every
 * holding was judged, so they are never served as an empty answer.
 */

/** @param {any} series */
export function isCertifiedFocusEmptyScan(series) {
  if (!series || typeof series !== 'object' || !Array.isArray(series.cards)) return false
  if (series.cards.length !== 0) return false
  const coverage = series.provenance?.coverage
  if (!coverage || typeof coverage !== 'object') return false
  const { mode, scanned, usable, judged, of, seriesErrors, reason } = coverage
  return (
    reason === 'no_qualified_candidates' &&
    mode === 'full' &&
    Number.isInteger(of) &&
    of > 0 &&
    scanned === of &&
    usable === of &&
    judged === of &&
    seriesErrors === 0 &&
    series.scope?.codeCount === of
  )
}

/**
 * Real cards are an answer about the holdings they name; an empty list must be certified.
 * @param {any} series
 */
export function isServableFocusSeries(series) {
  if (!series || typeof series !== 'object' || !Array.isArray(series.cards)) return false
  return series.cards.length > 0 || isCertifiedFocusEmptyScan(series)
}
