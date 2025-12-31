// @ts-check
// PR-T only: legacy display copy; PR-D replaces this at the schema cutover.
export const LEGACY_VALUATION_MARKER = '舊口徑，非 STANDARD-v1'
export const LEGACY_VALUATION_HEADER = `估值帶（${LEGACY_VALUATION_MARKER}）`
export const LEGACY_VALUATION_LEGEND =
  '估值帶是舊口徑（近 3 年、25／75 分位），不是 STANDARD-v1 站牌，不能當站牌引用或口播。'

/** Add visible disclosure without changing the legacy band text or duplicating it.
 * @param {string} band
 */
export function discloseLegacyValuationBand(band) {
  if (!band || band === '—' || band.includes(`（${LEGACY_VALUATION_MARKER}）`)) return band
  return `${band}（${LEGACY_VALUATION_MARKER}）`
}
