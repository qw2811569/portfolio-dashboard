// @ts-check
import { certifyClosePriceResponse } from './weeklyExportViewModel.js'

/** Preserve an HTTP response even when its body is not JSON. */
export async function fetchWeeklyCloseRecord() {
  let response
  try {
    response = await fetch('/api/close-price', { cache: 'no-store' })
  } catch {
    return { kind: 'transport-error', fetchedAt: Date.now() }
  }
  let body = null
  try {
    body = await response.json()
  } catch {
    // An HTML error page still has an HTTP status and is not a transport failure.
  }
  return { kind: 'response', httpStatus: response.status, body, fetchedAt: Date.now() }
}

export const initialWeeklyCloseFetchState = () => ({
  lastAttempt: null,
  lastAttemptId: 0,
  lastGood: null,
  lastGoodId: 0,
})

/** Keep attempt order separate from the market date and usable lifetime of the best response. */
export function applyCloseFetchCompletion(state, { requestId, record }) {
  const next = { ...state }
  if (requestId > state.lastAttemptId) {
    next.lastAttempt = record
    next.lastAttemptId = requestId
  }
  const candidate = certifyClosePriceResponse({ record, now: record?.fetchedAt })
  if (candidate.state !== 'certified') return next
  const existing = state.lastGood
  const current = existing
    ? certifyClosePriceResponse({ record: existing, now: record.fetchedAt })
    : null
  const oldAsOf = existing?.body?.asOf
  const newAsOf = candidate.snapshot.asOf
  if (
    !existing ||
    current?.state !== 'certified' ||
    newAsOf > oldAsOf ||
    (newAsOf === oldAsOf &&
      (record.fetchedAt > existing.fetchedAt ||
        (record.fetchedAt === existing.fetchedAt && requestId > state.lastGoodId)))
  ) {
    next.lastGood = record
    next.lastGoodId = requestId
  }
  return next
}
