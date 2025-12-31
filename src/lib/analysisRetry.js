// @ts-check

import { toNullableNumber } from './numericUtils.js'

export const MAX_AUTO_RETRY_COUNT = 3

export const RETRY_BACKOFF_MS = Object.freeze([5 * 60 * 1000, 20 * 60 * 1000, 60 * 60 * 1000])

export function clampRetryCount(value) {
  const n = Math.floor(toNullableNumber(value) ?? 0)
  if (n < 0) return 0
  if (n > MAX_AUTO_RETRY_COUNT) return MAX_AUTO_RETRY_COUNT
  return n
}

export function resolveRetryBackoffMs(retryCount = 0) {
  const safeCount = clampRetryCount(retryCount)
  if (safeCount >= MAX_AUTO_RETRY_COUNT) return null
  const index = Math.min(safeCount, RETRY_BACKOFF_MS.length - 1)
  return RETRY_BACKOFF_MS[index]
}

export function resolveNextRetryAt({ retryCount = 0, lastRetryAt = null, now = Date.now() } = {}) {
  const backoff = resolveRetryBackoffMs(retryCount)
  if (backoff == null) return null
  const baseline = toNullableNumber(lastRetryAt) || toNullableNumber(now) || Date.now()
  return baseline + backoff
}

export function isRetryEligible({ report, now = Date.now() } = {}) {
  if (!report || typeof report !== 'object') return false
  if (report.analysisStatus !== 'failed') return false
  const retryCount = clampRetryCount(report.retryCount)
  if (retryCount >= MAX_AUTO_RETRY_COUNT) return false
  if (report.retryable === false) return false
  const nextAt = resolveNextRetryAt({
    retryCount,
    lastRetryAt: report.lastRetryAt,
    now,
  })
  if (nextAt == null) return false
  return (toNullableNumber(now) ?? 0) >= nextAt
}
