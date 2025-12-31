// @ts-check
// Read-side certification of one close-price walk-back candidate, shared by /api/close-price and
// /api/report so both treat the same stored object the same way (#1103 PR-A). Before this, only
// the report validated what it read; the endpoint served any object with a non-empty prices map,
// so a mis-keyed or schema-broken snapshot was `invalid-snapshot` in the report but priced by the
// endpoint.
//
// The hybrid store validates payloads on WRITE only (hybrid-store.js readWithMeta never runs
// assertPayload), so a malformed or mis-keyed object would otherwise be priced as if it were the
// requested day. Order matters and matches what the report did: a degraded authority with nothing
// usable locally is a read error; an absent object is a miss; a present object must pass the READ
// schema and carry its own key's date; a valid object with an empty prices map is a miss (the
// walk-back keeps going), not an invalid snapshot.

import { snapshotCloseEvidence } from './close-price-evidence.js'
import { assertClosePricePayload } from './close-price-store.js'
import { SnapshotValidationError } from './snapshot-walkback.js'

/** @param {any} snapshot */
export function hasUsableClosePrices(snapshot) {
  return Boolean(
    snapshot &&
    snapshot.prices &&
    typeof snapshot.prices === 'object' &&
    Object.keys(snapshot.prices).length > 0
  )
}

/**
 * @param {{ payload?: any, meta?: any } | null | undefined} result what readClosePricesWithMeta returned
 * @param {string} candidateDate the walk-back key that was read
 * @param {string} context log prefix of the caller
 * @returns {{ snapshot: any, storageMeta: any, evidence?: any }} snapshot is null for a miss
 */
export function certifyClosePriceCandidate(result, candidateDate, context) {
  const snapshot = result?.payload || null
  const storageMeta = result?.meta || null
  if (storageMeta?.degraded === true && !hasUsableClosePrices(snapshot)) {
    const error = new Error(
      `[${context}] close-price authority unavailable and no valid local snapshot exists`
    )
    // @ts-expect-error — typed storage failure for the walk-back classifier
    error.code = 'CLOSE_PRICE_DEGRADED_WITHOUT_LOCAL'
    // @ts-expect-error — carried for the caller's log
    error.storageMeta = storageMeta
    throw error
  }
  if (!snapshot) return { snapshot: null, storageMeta }
  try {
    assertClosePricePayload(snapshot)
  } catch (cause) {
    throw new SnapshotValidationError(
      `[${context}] close-price snapshot ${candidateDate} failed schema validation`,
      { code: 'CLOSE_PRICE_SCHEMA_INVALID', date: candidateDate, cause }
    )
  }
  if (String(snapshot.date || '').trim() !== candidateDate) {
    throw new SnapshotValidationError(
      `[${context}] close-price object ${candidateDate} carries payload.date ${snapshot.date}`,
      { code: 'CLOSE_PRICE_DATE_MISMATCH', date: candidateDate }
    )
  }
  if (!hasUsableClosePrices(snapshot)) return { snapshot: null, storageMeta }
  return { snapshot, storageMeta, evidence: snapshotCloseEvidence(snapshot) }
}
