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

export const realSources = {
  readEvidence: (pid, date, { signal }) => readHoldingsEvidence(pid, date, { signal }),
  readEvidenceSupersession: (pid, date, { signal }) =>
    readHoldingsEvidenceSupersession(pid, date, { signal }),
  readClose: (date, { signal }) => readClosePricesWithHash(date, { signal }),
  readCloseSupersession: (date, { signal }) => readClosePriceSupersession(date, { signal }),
  // #15: the security master waits on the caller's signal; the TWSE catalog gets it explicitly (a caller cancel stops
  // its retries). The catalog itself always parses strictly (#1109): a 200 that is not the catalog is a contract
  // failure, not "no listed stocks".
  certifyIdentities: (input, { signal }) =>
    certifyHoldingsIdentities({
      ...input,
      deps: {
        queryFinMindDatasetImpl: (dataset, options = {}) =>
          queryFinMindDataset(dataset, { ...options, signal }),
        fetchListedStocksCatalogImpl: (options = {}) =>
          fetchListedStocksCatalog({
            ...options,
            fetchImpl: fetchWithSignal(signal),
            signal,
          }),
        fetchImpl: fetchWithSignal(signal),
        signal,
      },
    }),
  // Direct adapter consumers have no run owner: do not retain a module-level response cache.
  certificateFor: (input, options) => createRealSources().certificateFor(input, options),
}

/** A worker execution owns this cache, shared across its portfolios, dates and certificate calls. */
export function createRealSources(options = {}) {
  const fetchForRun = createOfficialRunFetch(options)
  return {
    ...realSources,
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
