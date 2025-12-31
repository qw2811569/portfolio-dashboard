// @ts-check

import { toNullableNumber } from './numericUtils.js'

function formatCompactNumber(value, suffix = '') {
  // ROOT (missing-price boundary): null = unknown, NOT 0 — Number(null)===0 is finite, so without
  // this an unpriced holding's null pnl emitted a fake 損益0 into the daily AI prompt.
  if (value == null) return ''
  const number = Number(value)
  if (!Number.isFinite(number)) return ''
  const formatted = Math.abs(number) >= 1000 ? number.toLocaleString('zh-TW') : String(number)
  return `${formatted}${suffix}`
}

function formatFixedMagnitude(value, digits) {
  const fixed = value.toFixed(digits)
  if (!fixed.includes('.')) return fixed
  const [integer, fraction] = fixed.split('.')
  const trimmed = fraction.replace(/0+$/, '')
  return trimmed ? `${integer}.${trimmed}` : integer
}

function formatFinancialMagnitude(value) {
  const number = toNullableNumber(value)
  if (number == null) return ''
  const abs = Math.abs(number)
  if (abs >= 1_000_000_000_000) {
    const digits = abs < 10_000_000_000_000 ? 2 : 1
    return `${formatFixedMagnitude(number / 1_000_000_000_000, digits)}T`
  }
  if (abs >= 1_000_000_000) return `${(number / 1_000_000_000).toFixed(1)}B`
  if (abs >= 1_000_000) return `${(number / 1_000_000).toFixed(1)}M`
  return formatCompactNumber(number)
}

export { formatCompactNumber, formatFinancialMagnitude }
