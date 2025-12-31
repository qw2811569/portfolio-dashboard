// @ts-check

import { createFlatDataPathResolver, createHybridStore } from './hybrid-store.js'
import { resolveStorageDataDir } from './local-data-root.js'

export const FINMIND_HEALTH_KEY = 'finmind-tier-health.json'
const FINMIND_HEALTH_AUTHORITY_SOURCE = 'remote'

if (
  FINMIND_HEALTH_AUTHORITY_SOURCE === 'remote' &&
  process.env.NODE_ENV !== 'test' &&
  String(process.env.STORAGE_PRIMARY_FINMIND_HEALTH || '').trim() !== 'gcs'
) {
  console.warn(
    '[finmind-health-store] authoritySource=remote but STORAGE_PRIMARY_FINMIND_HEALTH!=gcs — reads stay local-first'
  )
}

function resolveDataPath(key = '') {
  const dataDir = resolveStorageDataDir('FINMIND_HEALTH_DATA_DIR', 'finmind-health')
  return createFlatDataPathResolver(dataDir)(key)
}

function assertHealthPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('[finmind-health-store] payload must be an object')
  }
  if (!payload.markers || typeof payload.markers !== 'object' || Array.isArray(payload.markers)) {
    throw new Error('[finmind-health-store] payload.markers must be an object')
  }
}

export const finmindHealthStore = createHybridStore({
  keyspaceId: 'finmind.health',
  loggerPrefix: 'finmind-health-store',
  envPrefix: 'FINMIND_HEALTH',
  localPath: (key) => resolveDataPath(String(key || '').trim()),
  vercelKey: (key) => `health/${String(key || '').trim()}`,
  gcsKey: (key) => `health/${String(key || '').trim()}`,
  bucketClass: 'private',
  authoritySource: FINMIND_HEALTH_AUTHORITY_SOURCE,
  promoteOnFallback: true,
  assertPayload: assertHealthPayload,
})

export async function readFinMindHealth(options = {}) {
  return finmindHealthStore.read(FINMIND_HEALTH_KEY, options)
}

export async function writeFinMindHealth(payload, options = {}) {
  return finmindHealthStore.write(FINMIND_HEALTH_KEY, payload, options)
}

export async function writeFinMindHealthMarker(marker, options = {}) {
  const key = String(marker?.key || '').trim()
  if (!key) throw new Error('[finmind-health-store] marker.key is required')

  let current = null
  try {
    current = await readFinMindHealth(options)
  } catch (error) {
    options.logger?.warn?.('[finmind-health-store] read failed before marker write', error)
    throw error
  }

  const now = new Date().toISOString()
  const next = {
    schemaVersion: 1,
    updatedAt: now,
    markers: {
      ...(current?.markers || {}),
      [key]: {
        ...marker,
        key,
        updatedAt: marker.updatedAt || now,
      },
    },
  }
  return writeFinMindHealth(next, options)
}
