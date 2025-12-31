// @ts-check

import { createFlatDataPathResolver, createHybridStore } from './hybrid-store.js'
import { resolveStorageDataDir } from './local-data-root.js'

export const TELEMETRY_KEY = 'telemetry-events.json'
const TELEMETRY_AUTHORITY_SOURCE = 'remote'

if (
  TELEMETRY_AUTHORITY_SOURCE === 'remote' &&
  process.env.NODE_ENV !== 'test' &&
  String(process.env.STORAGE_PRIMARY_TELEMETRY || '').trim() !== 'gcs'
) {
  console.warn(
    '[telemetry-store] authoritySource=remote but STORAGE_PRIMARY_TELEMETRY!=gcs — remote-authority degraded GCS path will NOT activate; reads stay local-first'
  )
}

function resolveDataPath(key = '') {
  const dataDir = resolveStorageDataDir('TELEMETRY_DATA_DIR')
  return createFlatDataPathResolver(dataDir)(key)
}

export const telemetryStore = createHybridStore({
  keyspaceId: 'telemetry',
  loggerPrefix: 'telemetry-store',
  envPrefix: 'TELEMETRY',
  localPath: (key) => resolveDataPath(String(key || '').trim()),
  vercelKey: (key) => String(key || '').trim(),
  gcsKey: (key) => String(key || '').trim(),
  bucketClass: 'private',
  authoritySource: TELEMETRY_AUTHORITY_SOURCE,
  promoteOnFallback: true,
})

export async function readTelemetry(options = {}) {
  return telemetryStore.read(TELEMETRY_KEY, options)
}

export async function readTelemetryWithMeta(options = {}) {
  return telemetryStore.readWithMeta(TELEMETRY_KEY, options)
}

export async function readTelemetryWithVersion(options = {}) {
  return telemetryStore.readWithVersion(TELEMETRY_KEY, options)
}

export async function writeTelemetry(payload, options = {}) {
  return telemetryStore.write(TELEMETRY_KEY, payload, options)
}

export async function writeTelemetryIfVersion(payload, versionToken, options = {}) {
  try {
    const result = await telemetryStore.writeIfVersion(
      TELEMETRY_KEY,
      payload,
      versionToken,
      options
    )
    return { ok: true, ...result }
  } catch (error) {
    return {
      ok: false,
      code: error?.code || 'WRITE_FAILED',
      status: error?.status || 500,
      error: error?.message || 'write failed',
    }
  }
}

export async function deleteTelemetry(options = {}) {
  return telemetryStore.delete(TELEMETRY_KEY, options)
}
