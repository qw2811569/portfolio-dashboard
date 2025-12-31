// @ts-check
import { createPriceAttempt, PRICE_ENVELOPE_VERSION } from './priceEnvelope.js'

export const PRICE_ENVELOPE_STORAGE_KEY = 'pf-market-price-envelope-v2'

function normalizeAttempt(value) {
  if (
    !value ||
    typeof value.requestId !== 'string' ||
    !value.requestId ||
    typeof value.generation !== 'string' ||
    !value.generation ||
    !Array.isArray(value.requestedCodes) ||
    !value.rows ||
    !Number.isFinite(Date.parse(value.settledAt))
  )
    return null
  return createPriceAttempt(value)
}

export function normalizePriceEnvelope(value) {
  if (value?.schemaVersion !== PRICE_ENVELOPE_VERSION) return null
  const latestAttempt = normalizeAttempt(value.latestAttempt)
  if (!latestAttempt || latestAttempt.generation !== value.generation) return null
  const completePackage = (value) => {
    const normalized = normalizeAttempt(value)
    return normalized?.valuationComplete && normalized.status === 'success' ? normalized : null
  }
  // A now-rejected proof drops only that package. The independently validated
  // attempt and retry budget remain, so policy changes cannot reset the budget.
  const lastComplete = completePackage(value.lastComplete)
  const lastVerifiedCandidate = completePackage(value.lastVerifiedCandidate)
  const retry = value.retry
  if (
    retry &&
    (!Number.isInteger(retry.attempts) ||
      retry.attempts < 1 ||
      !Number.isFinite(Date.parse(retry.lastAttemptAt)) ||
      typeof retry.day !== 'string')
  )
    return null
  return {
    schemaVersion: PRICE_ENVELOPE_VERSION,
    generation: value.generation,
    latestAttempt,
    lastComplete,
    lastVerifiedCandidate,
    ...(retry
      ? { retry: { day: retry.day, attempts: retry.attempts, lastAttemptAt: retry.lastAttemptAt } }
      : {}),
  }
}

export function readPriceEnvelope(storage = undefined) {
  try {
    storage ??= globalThis.localStorage
    return normalizePriceEnvelope(JSON.parse(storage.getItem(PRICE_ENVELOPE_STORAGE_KEY)))
  } catch {
    return null
  }
}

// One self-contained record, one write, then exact readback. No legacy mirrors,
// broadcast, or cross-record row merge. Failure leaves the caller's LKG intact.
export function writePriceEnvelope(record, storage = undefined) {
  try {
    storage ??= globalThis.localStorage
    const normalized = normalizePriceEnvelope(record)
    if (!normalized) return { ok: false, record: null, errorCode: 'INVALID_PRICE_ENVELOPE' }
    const serialized = JSON.stringify(normalized)
    storage.setItem(PRICE_ENVELOPE_STORAGE_KEY, serialized)
    const readback = storage.getItem(PRICE_ENVELOPE_STORAGE_KEY)
    if (readback !== serialized)
      return { ok: false, record: null, errorCode: 'PRICE_ENVELOPE_READBACK_MISMATCH' }
    return { ok: true, record: normalizePriceEnvelope(JSON.parse(readback)), errorCode: null }
  } catch {
    return { ok: false, record: null, errorCode: 'PRICE_ENVELOPE_STORAGE_FAILED' }
  }
}
