// @ts-check
import { toNullableNumber } from './numericUtils.js'

/** An origin is bound to the value entered through the existing personal field. */
/** @param {unknown} code @param {unknown} value @param {string} [entryPoint] */
export function createPersonalTargetOrigin(code, value, entryPoint = 'personal-target-field') {
  return {
    kind: 'owner-personal',
    code: String(code || '').trim(),
    value: toNullableNumber(value),
    entryPoint,
  }
}

/** @param {any} [record] @param {unknown} [code] */
export function hasPersonalTargetOrigin(record = {}, code = record?.code) {
  const value = toNullableNumber(record?.targetPrice)
  const origin = record?.targetOrigin
  return (
    value != null &&
    value > 0 &&
    origin?.kind === 'owner-personal' &&
    origin.code === String(code || '').trim() &&
    origin.value === value &&
    ['personal-target-field', 'thesis-form'].includes(origin.entryPoint)
  )
}

/** Legacy thesis values have a separately audited, unique thesis-form writer. */
/** @param {any} [holding] @param {any} [dossier] */
export function resolvePersonalTarget(holding = {}, dossier = {}) {
  if (hasPersonalTargetOrigin(holding, holding?.code || dossier?.code)) {
    return {
      value: toNullableNumber(holding.targetPrice),
      source: 'personal',
      origin: holding.targetOrigin,
    }
  }
  const thesis = dossier?.thesis
  const value = toNullableNumber(thesis?.targetPrice)
  if (
    value != null &&
    value > 0 &&
    (!thesis?.targetOrigin ||
      hasPersonalTargetOrigin(thesis, thesis?.stockId || dossier?.code || holding?.code))
  ) {
    return {
      value,
      source: 'thesis',
      origin: thesis?.targetOrigin || { kind: 'legacy-thesis-form' },
    }
  }
  return null
}

/** @param {unknown} value */
function isRecord(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

/**
 * Preserve validated personal `targetOrigin` across cloud/local replacements when `code` and
 * positive `targetPrice` match and the incoming row lacks a valid `targetOrigin`. Kept here
 * (rather than `holdingsSync.js`) so all `.targetPrice` reads stay inside the inventoried
 * target-provenance boundary, and re-exported by `holdingsSync.js`.
 *
 * @param {unknown} incomingHoldings
 * @param {unknown} fallbackHoldings
 */
export function mergeHoldingsTargetOrigin(incomingHoldings, fallbackHoldings) {
  if (!Array.isArray(incomingHoldings) || !Array.isArray(fallbackHoldings)) {
    return incomingHoldings
  }
  /** @type {Map<string, Record<string, unknown>>} */
  const originByCodeAndTarget = new Map()
  for (const row of fallbackHoldings) {
    if (!isRecord(row)) continue
    const rawCode = String(row.code || '').trim()
    if (!rawCode || !hasPersonalTargetOrigin(row, rawCode)) continue
    const target = toNullableNumber(row.targetPrice)
    if (target == null || target <= 0) continue
    originByCodeAndTarget.set(`${rawCode.toUpperCase()}::${target}`, {
      .../** @type {Record<string, unknown>} */ (row.targetOrigin),
    })
  }
  if (originByCodeAndTarget.size === 0) return incomingHoldings

  let changed = false
  const merged = incomingHoldings.map((row) => {
    if (!isRecord(row)) return row
    const rawCode = String(row.code || '').trim()
    if (!rawCode || hasPersonalTargetOrigin(row, rawCode)) return row
    const target = toNullableNumber(row.targetPrice)
    if (target == null || target <= 0) return row
    const preserved = originByCodeAndTarget.get(`${rawCode.toUpperCase()}::${target}`)
    if (!preserved) return row
    changed = true
    return { ...row, targetOrigin: { ...preserved, code: rawCode } }
  })
  return changed ? merged : incomingHoldings
}
