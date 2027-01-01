// @ts-check
// PD-8 R3: the server-side FinMind upstream fetchers for `api/cron/compute-valuations.js`.
//
// They restore the request semantics the valuation cron had before PD-8, when it called the browser client's
// direct upstream path (`src/lib/dataAdapters/finmindClient.js` `fetchCustomFinMindRawDataset` /
// `fetchFinMindRawDataset` upstream scope), which this server code may not modify (raw-number bound subject):
//   - the same URL (provider, dataset, data_id, start/end, token as before);
//   - the same concurrency cap (6 in flight) and `retryWithBackoff` policy (3 attempts on throttle / 5xx /
//     timeout, never on abort);
//   - response checks: both custom datasets (PER / price) and registry datasets (financials / revenue) throw
//     `upstream_schema_error` when `data` is not an array, any row is not a plain object, or the payload/row
//     names another stock; a genuine empty `data: []` still passes so missing history stays `insufficient-data`;
//   - NO shared governor state: a 429 here never sets the governor's account / dataset cooldown, so it cannot
//     block unrelated routes (news, /api/finmind) — as before.
// What is new: every dispatch — first attempt, every retry, and an attempt that waited for a slot — goes
// through the single FinMind transport (`sendFinMindRequest`), which refuses inside Sun [00:00, 07:00)
// Asia/Taipei right before calling fetch. A maintenance refusal is never retried.
// Added (stricter than before): for all valuation datasets (PER / price / financials / revenue) the payload
// and EVERY row are checked on both `code` and `stock_id` (R4 + PD-104) and every row must be an object; any
// identity naming another stock rejects the whole response.
// So another stock's price / PER / statements can never be written as this stock's valuation.

import { anySignal } from './abort-signals.js'
import { FinMindApiError } from './finmind-errors.js'
import { isFinMindMaintenanceError } from './finmind-maintenance.js'
import { sendFinMindRequest } from './finmind-transport.js'
import { classifyFetchFailure, retryWithBackoff } from './retry-with-backoff.js'
import { resolveFinMindDatasetRequest } from '../../src/lib/dataAdapters/finmindDatasetRegistry.js'
import { toNullableNumber } from '../../src/lib/numericUtils.js'

const FINMIND_UPSTREAM_BASE = 'https://api.finmindtrade.com/api/v4/data'
const MAX_CONCURRENT = 6
const DEFAULT_CUSTOM_TIMEOUT_MS = 10_000
const DEFAULT_RAW_TIMEOUT_MS = 15_000

let inFlight = 0
/** @type {Array<() => void>} */
const pending = []
function acquireSlot() {
  return new Promise((resolve) => {
    if (inFlight < MAX_CONCURRENT) {
      inFlight += 1
      resolve(undefined)
    } else pending.push(() => resolve(undefined))
  })
}
function releaseSlot() {
  const next = pending.shift()
  if (next) next()
  else inFlight = Math.max(0, inFlight - 1)
}
/** test-only probe */
export function _getValuationUpstreamSlotStateForTest() {
  return { inFlight, pending: pending.length, max: MAX_CONCURRENT }
}

function isAbortError(error) {
  const name = String(/** @type {any} */ (error)?.name || '').toLowerCase()
  return name === 'aborterror'
}

/** the client's `isRetryableFinMindFailure`, plus: a maintenance refusal is never retried */
export function isRetryableValuationFailure(error) {
  if (isAbortError(error)) return false
  if (isFinMindMaintenanceError(error)) return false
  const reason = classifyFetchFailure(error)
  return reason === 'throttle' || reason === '5xx' || reason === 'timeout'
}

function buildUpstreamUrl({ finmindDataset, code, startDate, endDate }) {
  const searchParams = new URLSearchParams({
    dataset: finmindDataset,
    data_id: String(code || '').trim(),
  })
  if (startDate) searchParams.set('start_date', startDate)
  if (endDate) searchParams.set('end_date', endDate)
  const token = String(process.env.FINMIND_TOKEN || '').trim()
  if (token) searchParams.set('token', token)
  return `${FINMIND_UPSTREAM_BASE}?${searchParams.toString()}`
}

/** @param {unknown} value @param {number} fallback */
function resolveTimeoutMs(value, fallback) {
  const ms = toNullableNumber(value)
  return ms != null && ms > 0 ? ms : fallback
}

function httpError(message, status) {
  const error = new Error(message)
  // @ts-ignore — same shape as the client's createFinMindHttpError
  error.status = toNullableNumber(status)
  // @ts-ignore
  error.payload = null
  return error
}

/**
 * Slot → retryWithBackoff → (per attempt) transport guard → fetch.
 * @param {string} url
 * @param {{ timeoutMs: number, signal?: AbortSignal | null, fetchImpl?: typeof fetch, context: string }} options
 */
async function dispatch(url, { timeoutMs, signal = null, fetchImpl = fetch, context }) {
  await acquireSlot()
  try {
    if (signal?.aborted) throw signal.reason
    return await retryWithBackoff(
      () =>
        sendFinMindRequest(
          fetchImpl,
          url,
          { signal: anySignal([signal, AbortSignal.timeout(timeoutMs)]) },
          { context }
        ),
      { shouldRetry: isRetryableValuationFailure }
    )
  } finally {
    releaseSlot()
  }
}

const schemaError = () =>
  new FinMindApiError('FinMind upstream schema error', {
    status: null,
    code: 'upstream_schema_error',
  })

/**
 * Validate FinMind valuation payload shape and stock identity (payload + every row, both `code` and `stock_id`).
 * Rejects non-array `data`, non-plain rows, or any identity naming another stock with `upstream_schema_error`.
 * Legal empty `data: []` passes so callers still distinguish upstream contract errors from genuinely missing history.
 * @param {any} json
 * @param {string | number | null | undefined} code
 */
function validateValuationRows(json, code) {
  if (!Array.isArray(json?.data)) throw schemaError()
  // PD-8 R4 + PD-104 U2: one bad identity anywhere rejects the whole response — never "first truthy value",
  // never only the first row, never drop-the-bad-rows-and-succeed. The payload AND every row are checked, each
  // on both `code` and `stock_id`; every identity that is present must name the requested stock (so two present
  // identities can never contradict each other). A row that is not a plain object cannot be checked.
  if (!json.data.every(isPlainRow)) throw schemaError()
  if (code != null) {
    const expected = String(code).trim()
    if (
      identityConflicts(json, expected) ||
      json.data.some((row) => identityConflicts(row, expected))
    )
      throw schemaError()
  }
  return json.data
}

/**
 * `perFetcher` for the valuation adapter (TaiwanStockPER / TaiwanStockPrice).
 * @param {string} finmindDataset
 * @param {{ code?: string, startDate?: string, endDate?: string }} [params]
 * @param {{ timeoutMs?: number, signal?: AbortSignal | null, fetchImpl?: typeof fetch }} [options]
 */
export async function fetchValuationCustomDataset(
  finmindDataset,
  { code, startDate = '', endDate = '' } = {},
  options = {}
) {
  const response = await dispatch(buildUpstreamUrl({ finmindDataset, code, startDate, endDate }), {
    timeoutMs: resolveTimeoutMs(options?.timeoutMs, DEFAULT_CUSTOM_TIMEOUT_MS),
    signal: options?.signal ?? null,
    fetchImpl: options?.fetchImpl,
    context: `valuation ${finmindDataset}`,
  })
  if (!response.ok)
    throw httpError(`FinMind ${finmindDataset} failed (${response.status})`, response.status)
  const json = await response.json()
  return validateValuationRows(json, code)
}

const IDENTITY_FIELDS = Object.freeze(['code', 'stock_id'])

/** @param {unknown} row */
function isPlainRow(row) {
  return row !== null && typeof row === 'object' && !Array.isArray(row)
}

/**
 * True when a present identity field names another stock. Absent / empty fields are not checked (data that
 * carries only one of the two, or neither, stays valid as before). Compared as TEXT, never via a number
 * conversion, so `50` can never pass for `0050`; a non-scalar identity value cannot be checked → conflict.
 * @param {any} holder
 * @param {string} expected
 */
function identityConflicts(holder, expected) {
  for (const field of IDENTITY_FIELDS) {
    const value = holder?.[field]
    if (value == null) continue
    if (typeof value !== 'string' && typeof value !== 'number') return true
    const text = String(value).trim()
    if (text === '') continue
    if (text !== expected) return true
  }
  return false
}

/**
 * `rawDatasetFetcher` for the valuation adapter (registry keys: financials / revenue).
 * @param {string} datasetKey
 * @param {string} code
 * @param {{ startDate?: string, endDate?: string }} [request]
 * @param {{ timeoutMs?: number, signal?: AbortSignal | null, fetchImpl?: typeof fetch }} [options]
 */
export async function fetchValuationRegistryDataset(datasetKey, code, request = {}, options = {}) {
  const { startDate, endDate, finmindDataset } = resolveFinMindDatasetRequest(datasetKey, request)
  const response = await dispatch(buildUpstreamUrl({ finmindDataset, code, startDate, endDate }), {
    timeoutMs: resolveTimeoutMs(options?.timeoutMs, DEFAULT_RAW_TIMEOUT_MS),
    signal: options?.signal ?? null,
    fetchImpl: options?.fetchImpl,
    context: `valuation ${finmindDataset}`,
  })
  if (!response.ok)
    throw httpError(`FinMind ${finmindDataset} failed (${response.status})`, response.status)
  const json = await response.json()
  return validateValuationRows(json, code)
}
