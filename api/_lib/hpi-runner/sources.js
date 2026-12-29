// @ts-check
// Real sources for composeEnvelope. The caller's signal reaches every store and network request.
import {
  readHoldingsEvidence,
  readHoldingsEvidenceSupersession,
} from '../holdings-evidence-store.js'
import { readClosePricesWithHash, readClosePriceSupersession } from '../close-price-store.js'
import { certifyHoldingsIdentities } from '../instrument-identity-certificates.js'
import { buildQuantityActionCertificate } from '../quantity-action-certificates.js'
import * as finmindGovernor from '../finmind-governor.js'
import { fetchListedStocksCatalog } from '../twse-market-data.js'
import { anySignal } from '../abort-signals.js'
import { createOfficialRunFetch } from './official-run-fetch.js'

/**
 * A fetch that also honours the caller's signal. It COMPOSES with the signal an adapter already put on the request
 * (#15): replacing it dropped the adapter's own per-request timeout (FinMind's, TWSE's).
 * @param {AbortSignal} signal
 */
const fetchWithSignal =
  (signal) =>
  (url, options = {}) =>
    fetch(url, { ...options, signal: anySignal([options.signal, signal]) })

/**
 * The security master is two whole-market FinMind snapshots plus the TWSE catalog. The warrant snapshot alone is
 * ~200,000 rows / 36 MB (2026-12-22): the governor's 8 s default cuts it off whenever FinMind is slow. This stays
 * well inside the runner's 120 s envelope deadline.
 */
export const IDENTITY_SOURCE_TIMEOUT_MS = 60_000
export const IDENTITY_SOURCE_MAX_ATTEMPTS = 3

/** @typedef {(key: string, load: () => Promise<any>) => Promise<any>} Remember */

/** @type {(remember: Remember) => (input: any, options: { signal: AbortSignal }) => Promise<any>} */
const certifyIdentitiesWith =
  (remember) =>
  (input, { signal }) =>
    certifyHoldingsIdentities({
      ...input,
      deps: {
        queryFinMindDatasetImpl: (dataset, options = {}) =>
          remember(`finmind:${dataset}`, () =>
            finmindGovernor.queryFinMindDataset(dataset, {
              ...options,
              timeoutMs: options.timeoutMs ?? IDENTITY_SOURCE_TIMEOUT_MS,
              signal,
            })
          ),
        fetchListedStocksCatalogImpl: (options = {}) =>
          remember('twse:listed-catalog', () =>
            fetchListedStocksCatalog({
              ...options,
              fetchImpl: fetchWithSignal(signal),
              signal,
            })
          ),
        fetchImpl: fetchWithSignal(signal),
        signal,
      },
    })

/** @param {any} error */
function isRateLimitError(error) {
  const status = Number(
    error?.status ??
      error?.statusCode ??
      error?.response?.status ??
      (Number.isInteger(error?.code) ? error.code : NaN)
  )
  return status === 429
}

/**
 * @param {string} key
 * @param {number} maxAttempts
 */
function createRefetchLimitError(key, maxAttempts) {
  return Object.assign(
    new Error(`${key}: identity source refetch limit reached (${maxAttempts})`),
    {
      status: 503,
      code: 'identity_refetch_limit',
    }
  )
}

/**
 * Keep each complete, non-empty source response for the rest of the run.
 * Failures, cancellations, empty snapshots and `isPartial: true` responses are
 * not kept; refetches are capped per run, and HTTP 429 stops immediately.
 * @param {{ maxAttempts?: number }} [options]
 * @returns {Remember}
 */
function createRowMemory({ maxAttempts = IDENTITY_SOURCE_MAX_ATTEMPTS } = {}) {
  /** @type {Map<string, any>} */
  const kept = new Map()
  /** @type {Map<string, number>} */
  const attempts = new Map()
  /** @type {Map<string, any>} */
  const stopped = new Map()
  /** @type {any} */
  let finmindRateLimited = null
  return async (key, load) => {
    if (kept.has(key)) return kept.get(key)
    if (key.startsWith('finmind:') && finmindRateLimited) throw finmindRateLimited
    if (stopped.has(key)) throw stopped.get(key)
    const count = attempts.get(key) ?? 0
    if (count >= maxAttempts) throw createRefetchLimitError(key, maxAttempts)
    attempts.set(key, count + 1)
    let rows
    try {
      rows = await load()
    } catch (error) {
      if (isRateLimitError(error)) {
        stopped.set(key, error)
        if (key.startsWith('finmind:')) finmindRateLimited = error
      }
      throw error
    }
    if (Array.isArray(rows) && rows.length > 0 && rows.isPartial !== true) kept.set(key, rows)
    return rows
  }
}

export const realSources = {
  readEvidence: (pid, date, { signal }) => readHoldingsEvidence(pid, date, { signal }),
  readEvidenceSupersession: (pid, date, { signal }) =>
    readHoldingsEvidenceSupersession(pid, date, { signal }),
  readClose: (date, { signal }) => readClosePricesWithHash(date, { signal }),
  readCloseSupersession: (date, { signal }) => readClosePriceSupersession(date, { signal }),
  // #15: the security master waits on the caller's signal; the TWSE catalog gets it explicitly (a caller cancel stops
  // its retries). The catalog itself always parses strictly (#1109): a 200 that is not the catalog is a contract
  // failure, not "no listed stocks".
  // Direct adapter consumers have no run owner: nothing is remembered between their calls.
  certifyIdentities: certifyIdentitiesWith((_key, load) => load()),
  // Direct adapter consumers have no run owner: do not retain a module-level response cache.
  certificateFor: (input, options) => createRealSources().certificateFor(input, options),
}

/**
 * Canonical cache key for a single FinMind query within one run.
 * @param {string} dataset
 * @param {{ code?: string, startDate?: string, endDate?: string }} [options]
 */
function finmindQueryKey(dataset, options = {}) {
  const startDate = options.startDate ?? ''
  const endDate = options.endDate ?? ''
  return JSON.stringify([
    String(dataset ?? ''),
    String(options.code || '').trim(),
    String(startDate),
    String(endDate),
  ])
}

/**
 * Only complete FinMind responses may be reused within a run.
 * Failures, cancellations, `isPartial: true` responses, and empty arrays without
 * provider-reported-empty evidence are never cached.
 * @param {any} result
 */
function isCompleteFinMindResult(result) {
  if (!Array.isArray(result)) return false
  if (result.isPartial === true) return false
  if (
    result.length === 0 &&
    typeof finmindGovernor.readFinMindEmptyEvidence === 'function' &&
    !finmindGovernor.readFinMindEmptyEvidence(result)
  ) {
    return false
  }
  return true
}

/**
 * Return an isolated deep clone while keeping provider-reported-empty evidence attached.
 * @param {any[]} rawRows
 */
function cloneFinMindRows(rawRows) {
  const cloned = structuredClone(rawRows)
  if (typeof finmindGovernor.carryFinMindEmptyEvidence === 'function') {
    finmindGovernor.carryFinMindEmptyEvidence(rawRows, cloned)
  }
  return cloned
}

/**
 * Cache completed FinMind queries for one worker run (by dataset, code, startDate, endDate).
 * In-flight promises are intentionally NOT shared so one caller's abort cannot fail another.
 * @param {{ queryFinMindDatasetImpl?: typeof finmindGovernor.queryFinMindDataset }} [options]
 */
export function createFinMindRunQuery({ queryFinMindDatasetImpl } = {}) {
  /** @type {Map<string, any[]>} */
  const completed = new Map()
  return async (dataset, options = {}) => {
    const signal = options.signal ?? null
    if (signal?.aborted) throw signal.reason
    const key = finmindQueryKey(dataset, options)
    if (completed.has(key)) {
      return cloneFinMindRows(/** @type {any[]} */ (completed.get(key)))
    }
    const callQuery = queryFinMindDatasetImpl ?? finmindGovernor.queryFinMindDataset
    const result = await callQuery(dataset, { ...options, requireComplete: true })
    if (signal?.aborted) throw signal.reason
    if (isCompleteFinMindResult(result)) {
      if (!completed.has(key)) completed.set(key, result)
      return cloneFinMindRows(/** @type {any[]} */ (completed.get(key)))
    }
    return result
  }
}

/** A worker execution owns this cache, shared across its portfolios, dates and certificate calls. */
export function createRealSources(options = {}) {
  const fetchForRun = createOfficialRunFetch(options)
  const queryFinMindForRun = createFinMindRunQuery(options)
  return {
    ...realSources,
    // A catch-up asks for the identities of every date it writes. Without this each date downloaded the whole
    // security master again until FinMind answered 429 and the run stopped part-way (2026-12-21).
    certifyIdentities: certifyIdentitiesWith(createRowMemory()),
    certificateFor: (input, { signal }) =>
      buildQuantityActionCertificate({
        ...input,
        failFastOnUnavailable: true,
        fetchImpl: (url, options = {}) =>
          fetchForRun(url, { ...options, signal: anySignal([options.signal, signal]) }),
        queryFinMindDatasetImpl: (dataset, options = {}) =>
          queryFinMindForRun(dataset, { ...options, requireComplete: true, signal }),
        storeOptions: { signal },
      }),
  }
}
