// @ts-check

// HPI §2.3 v31 (PR-HPI-3g): verdicts, alert state and run receipts of the benchmark lane verifier.
// GCS primary only; every write the verifier makes goes through a generation CAS.

import { createFlatDataPathResolver, createHybridStore } from './hybrid-store.js'
import { resolveStorageDataDir } from './local-data-root.js'

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const RUN_ID_PATTERN = /^[0-9A-Za-z._-]{1,120}$/

export const BENCHMARK_VERDICT_PREFIX = 'snapshot/benchmark-verdict'
export const BENCHMARK_VERIFY_STATE_KEY = 'snapshot/benchmark-verify/state.json'
export const BENCHMARK_VERIFY_RECEIPT_PREFIX = 'snapshot/benchmark-verify/receipts'

export function getBenchmarkVerdictKey(storageDate) {
  const date = String(storageDate || '').trim()
  if (!ISO_DATE_PATTERN.test(date)) {
    throw new Error('[benchmark-verify-store] storageDate must be YYYY-MM-DD')
  }
  return `${BENCHMARK_VERDICT_PREFIX}/${date}.json`
}

export function getBenchmarkVerifyReceiptKey(runId) {
  const id = String(runId || '').trim()
  if (!RUN_ID_PATTERN.test(id)) throw new Error('[benchmark-verify-store] invalid runId')
  return `${BENCHMARK_VERIFY_RECEIPT_PREFIX}/${id}.json`
}

function dataDir() {
  return resolveStorageDataDir('BENCHMARK_VERIFY_DATA_DIR', 'benchmark-verify')
}

export const benchmarkVerifyStore = createHybridStore({
  keyspaceId: 'snapshot.benchmark-verify',
  loggerPrefix: 'benchmark-verify-store',
  envPrefix: 'BENCHMARK_VERIFY',
  storagePolicyFallback: 'gcs',
  localPath: (key) => createFlatDataPathResolver(dataDir())(String(key || '').trim()),
  vercelKey: (key) => String(key || '').trim(),
  gcsKey: (key) => String(key || '').trim(),
  bucketClass: 'private',
  authoritySource: 'remote',
  promoteOnFallback: true,
  assertPayload(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('[benchmark-verify-store] payload must be an object')
    }
  },
})
