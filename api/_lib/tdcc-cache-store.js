// @ts-check

import { createFlatDataPathResolver, createHybridStore } from './hybrid-store.js'
import { resolveStorageDataDir } from './local-data-root.js'

export const TDCC_LARGE_HOLDER_CACHE_KEY = 'tdcc-large-holder-snapshot.json'
const TDCC_CACHE_AUTHORITY_SOURCE = 'remote'

if (
  TDCC_CACHE_AUTHORITY_SOURCE === 'remote' &&
  process.env.NODE_ENV !== 'test' &&
  String(process.env.STORAGE_PRIMARY_TDCC_CACHE || '').trim() !== 'gcs'
) {
  console.warn(
    '[tdcc-cache-store] authoritySource=remote but STORAGE_PRIMARY_TDCC_CACHE!=gcs — remote-authority degraded GCS path will NOT activate; reads stay local-first'
  )
}

function resolveDataPath(key = '') {
  const dataDir = resolveStorageDataDir('TDCC_CACHE_DATA_DIR', 'tdcc-large-holder')
  return createFlatDataPathResolver(dataDir)(key)
}

function assertTdccCachePayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('[tdcc-cache-store] payload must be an object')
  }
  if (!Array.isArray(payload.snapshots)) {
    throw new Error('[tdcc-cache-store] payload.snapshots must be an array')
  }
}

export const tdccCacheStore = createHybridStore({
  keyspaceId: 'tdcc.large_holder_cache',
  loggerPrefix: 'tdcc-cache-store',
  envPrefix: 'TDCC_CACHE',
  localPath: (key) => resolveDataPath(String(key || '').trim()),
  vercelKey: (key) => `tdcc-large-holder/${String(key || '').trim()}`,
  gcsKey: (key) => `tdcc-large-holder/${String(key || '').trim()}`,
  bucketClass: 'private',
  authoritySource: TDCC_CACHE_AUTHORITY_SOURCE,
  promoteOnFallback: true,
  assertPayload: assertTdccCachePayload,
})

export async function readTdccLargeHolderCache(options = {}) {
  return tdccCacheStore.read(TDCC_LARGE_HOLDER_CACHE_KEY, options)
}

export async function readTdccLargeHolderCacheWithMeta(options = {}) {
  return tdccCacheStore.readWithMeta(TDCC_LARGE_HOLDER_CACHE_KEY, options)
}

export async function writeTdccLargeHolderCache(payload, options = {}) {
  return tdccCacheStore.write(TDCC_LARGE_HOLDER_CACHE_KEY, payload, options)
}
