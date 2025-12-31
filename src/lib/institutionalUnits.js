// @ts-check

import { toNullableNumber } from './numericUtils.js'

const COMPONENT_ALIASES = Object.freeze({
  foreign: ['foreign', 'foreignInvestor', 'Foreign_Investor', 'foreignNet'],
  investment: ['investment', 'investmentTrust', 'trust', 'Investment_Trust', 'investmentNet'],
  dealer: ['dealer', 'Dealer_self', 'Dealer_Hedging', 'dealerNet'],
})

/**
 * @param {number | null | undefined} shares
 * @returns {number | null}
 */
export function sharesToLots(shares) {
  return Number.isFinite(shares) ? Math.round(shares / 1000) : null
}

/**
 * @param {Record<string, unknown> | null | undefined} row
 * @param {'foreign' | 'investment' | 'dealer'} component
 * @returns {number | null}
 */
export function institutionalComponentShares(row = {}, component) {
  const aliases = COMPONENT_ALIASES[component] || []
  for (const key of aliases) {
    const value = toNullableNumber(row?.[key])
    if (value != null) return value
  }
  return null
}

/**
 * @param {Record<string, unknown> | null | undefined} row
 * @returns {number | null}
 */
export function institutionalRowNetShares(row = {}) {
  const explicitTotal = toNullableNumber(row?.total)
  if (explicitTotal != null) return explicitTotal

  const components = [
    institutionalComponentShares(row, 'foreign'),
    institutionalComponentShares(row, 'investment'),
    institutionalComponentShares(row, 'dealer'),
  ]
  if (components.every((value) => value == null)) return null
  return components.reduce((sum, value) => sum + (value ?? 0), 0)
}

/**
 * @param {Array<Record<string, unknown>>} rows
 * @param {'foreign' | 'investment' | 'dealer' | 'total'} component
 * @param {number} [days]
 * @returns {number | null}
 */
export function sumInstitutionalNetShares(rows, component = 'total', days) {
  if (!Array.isArray(rows) || rows.length === 0) return null

  const limit = Number.isFinite(days) ? Number(days) : rows.length
  let sum = 0
  let counted = 0
  for (const row of rows.slice(0, limit)) {
    const value =
      component === 'total'
        ? institutionalRowNetShares(row)
        : institutionalComponentShares(row, component)
    if (value == null) continue
    sum += value
    counted += 1
  }
  return counted > 0 ? sum : null
}

/**
 * @param {Array<Record<string, unknown>>} rows
 * @param {'foreign' | 'investment' | 'dealer' | 'total'} component
 * @param {number} [days]
 * @returns {number | null}
 */
export function sumInstitutionalLots(rows, component = 'total', days) {
  return sharesToLots(sumInstitutionalNetShares(rows, component, days))
}
