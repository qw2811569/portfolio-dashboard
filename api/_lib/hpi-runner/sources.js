// @ts-check
// Real sources for composeEnvelope. The caller's signal reaches every store and network request.
import {
  readHoldingsEvidence,
  readHoldingsEvidenceSupersession,
} from '../holdings-evidence-store.js'
import { readClosePricesWithHash, readClosePriceSupersession } from '../close-price-store.js'
import { certifyHoldingsIdentities } from '../instrument-identity-certificates.js'
import { buildQuantityActionCertificate } from '../quantity-action-certificates.js'
import { queryFinMindDataset } from '../finmind-governor.js'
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
            queryFinMindDataset(dataset, {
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

/**
 * Keep each source's rows for the rest of the run. Only a usable, non-empty answer is kept: a failure, a
 * cancellation or an empty snapshot is asked again by the next date, with that call's own signal.
 * @returns {Remember}
 */
function createRowMemory() {
  /** @type {Map<string, any>} */
  const kept = new Map()
  return async (key, load) => {
    if (kept.has(key)) return kept.get(key)
    const rows = await load()
    if (Array.isArray(rows) && rows.length > 0) kept.set(key, rows)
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

/** A worker execution owns this cache, shared across its portfolios, dates and certificate calls. */
export function createRealSources(options = {}) {
  const fetchForRun = createOfficialRunFetch(options)
  return {
    ...realSources,
    // A catch-up asks for the identities of every date it writes. Without this each date downloaded the whole
    // security master again until FinMind answered 429 and the run stopped part-way (2026-12-21).
    certifyIdentities: certifyIdentitiesWith(createRowMemory()),
    certificateFor: (input, { signal }) =>
      buildQuantityActionCertificate({
        ...input,
        fetchImpl: (url, options = {}) =>
          fetchForRun(url, { ...options, signal: anySignal([options.signal, signal]) }),
        queryFinMindDatasetImpl: (dataset, options = {}) =>
          queryFinMindDataset(dataset, { ...options, signal }),
        storeOptions: { signal },
      }),
  }
}
