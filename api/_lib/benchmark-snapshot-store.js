// @ts-check

import { createFlatDataPathResolver, createHybridStore } from './hybrid-store.js'
import { resolveStorageDataDir } from './local-data-root.js'

const BENCHMARK_SNAPSHOT_PREFIX = 'snapshot/benchmark'
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

export const BENCHMARK_SNAPSHOT_AUTHORITY_SOURCE = 'remote'
const BENCHMARK_SNAPSHOT_PRIMARY_FALLBACK = 'gcs'
const configuredBenchmarkSnapshotPrimary = String(
  process.env.STORAGE_PRIMARY_BENCHMARK_SNAPSHOTS || ''
).trim()

// Default (unset) resolves to gcs via storagePolicyFallback below — so a
// missing env can never silently fall back to Vercel. An EXPLICIT non-gcs
// value (local/vercel) is still honored so the locked 方案C emergency rollback
// (`STORAGE_PRIMARY_*=local`, the ~1.6s stop-the-bleed) and the rollback drill
// keep working — we warn loudly rather than throwing at module load, matching
// the other 9 migrated stores (a throw here would crash every importer — the
// worker, the z-score API — and defeat the env rollback lever).
if (
  BENCHMARK_SNAPSHOT_AUTHORITY_SOURCE === 'remote' &&
  process.env.NODE_ENV !== 'test' &&
  configuredBenchmarkSnapshotPrimary &&
  configuredBenchmarkSnapshotPrimary !== 'gcs'
) {
  console.warn(
    '[benchmark-snapshot-store] authoritySource=remote but STORAGE_PRIMARY_BENCHMARK_SNAPSHOTS is explicitly set to a non-gcs backend — reads/writes use it (rollback/emergency mode); unset defaults to gcs'
  )
}

function normalizeDate(date) {
  const normalized = String(date || '').trim()
  if (!ISO_DATE_PATTERN.test(normalized)) {
    throw new Error('[benchmark-snapshot-store] date must be YYYY-MM-DD')
  }
  return normalized
}

function benchmarkSnapshotsDataDir() {
  return resolveStorageDataDir('BENCHMARK_SNAPSHOTS_DATA_DIR', 'benchmark-snapshots')
}

function resolveBenchmarkSnapshotDataPath(key = '') {
  return createFlatDataPathResolver(benchmarkSnapshotsDataDir())(String(key || '').trim())
}

function assertBenchmarkSnapshotPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('[benchmark-snapshot-store] payload must be an object')
  }
  if (!ISO_DATE_PATTERN.test(String(payload.date || '').trim())) {
    throw new Error('[benchmark-snapshot-store] payload.date must be YYYY-MM-DD')
  }
}

export function getBenchmarkSnapshotStoreKey(date) {
  return `${BENCHMARK_SNAPSHOT_PREFIX}/${normalizeDate(date)}.json`
}

export const benchmarkSnapshotStore = createHybridStore({
  keyspaceId: 'snapshot.benchmark',
  loggerPrefix: 'benchmark-snapshot-store',
  envPrefix: 'BENCHMARK_SNAPSHOTS',
  storagePolicyFallback: BENCHMARK_SNAPSHOT_PRIMARY_FALLBACK,
  localPath: (key) => resolveBenchmarkSnapshotDataPath(String(key || '').trim()),
  vercelKey: (key) => String(key || '').trim(),
  gcsKey: (key) => String(key || '').trim(),
  bucketClass: 'private',
  authoritySource: BENCHMARK_SNAPSHOT_AUTHORITY_SOURCE,
  promoteOnFallback: true,
  assertPayload: assertBenchmarkSnapshotPayload,
})

export async function readBenchmarkSnapshot(date, options = {}) {
  return benchmarkSnapshotStore.read(getBenchmarkSnapshotStoreKey(date), options)
}

export async function writeBenchmarkSnapshotStore(date, payload, options = {}) {
  return benchmarkSnapshotStore.write(getBenchmarkSnapshotStoreKey(date), payload, options)
}

export async function listBenchmarkSnapshotKeys(options = {}) {
  const items = await benchmarkSnapshotStore.list('snapshot/benchmark/', options)
  return items.map((item) => item.key)
}

export async function deleteBenchmarkSnapshot(date, options = {}) {
  return benchmarkSnapshotStore.delete(getBenchmarkSnapshotStoreKey(date), options)
}
