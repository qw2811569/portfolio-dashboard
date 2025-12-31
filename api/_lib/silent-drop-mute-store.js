import { createFlatDataPathResolver, createHybridStore } from './hybrid-store.js'
import { resolveStorageLocalDataDir } from './local-data-root.js'

export const SILENT_DROP_MUTE_KEY = 'silent-drop-mutes.json'
export const DEFAULT_SILENT_DROP_MUTE_DURATION_MS = 24 * 60 * 60 * 1000
export const SILENT_DROP_MUTE_READ_FAILED = 'mute-read-failed'

const MAX_MUTE_DURATION_MS = 30 * 24 * 60 * 60 * 1000
const MAX_MUTE_WRITE_ATTEMPTS = 3
const SILENT_DROP_MUTE_AUTHORITY_SOURCE = 'remote'

if (
  SILENT_DROP_MUTE_AUTHORITY_SOURCE === 'remote' &&
  process.env.NODE_ENV !== 'test' &&
  String(process.env.STORAGE_PRIMARY_SILENT_DROP_MUTE || '').trim() !== 'gcs'
) {
  console.warn(
    '[silent-drop-mute] authoritySource=remote but STORAGE_PRIMARY_SILENT_DROP_MUTE!=gcs - remote-authority degraded GCS path will NOT activate; reads stay local-first'
  )
}

function normalizeKey(value = '') {
  return String(value || '').trim()
}

function resolveDataPath(key = '') {
  return createFlatDataPathResolver(resolveStorageLocalDataDir())(normalizeKey(key))
}

export const silentDropMuteStore = createHybridStore({
  keyspaceId: 'silent_drop_mute',
  loggerPrefix: 'silent-drop-mute',
  envPrefix: 'SILENT_DROP_MUTE',
  localPath: (key) => resolveDataPath(key),
  vercelKey: (key) => normalizeKey(key),
  gcsKey: (key) => normalizeKey(key),
  bucketClass: 'private',
  authoritySource: SILENT_DROP_MUTE_AUTHORITY_SOURCE,
  promoteOnFallback: true,
})

function clampText(value, limit) {
  const text = String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return null
  return text.length > limit ? `${text.slice(0, Math.max(0, limit - 3)).trimEnd()}...` : text
}

function normalizeComparable(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
}

function normalizeOptionalScope(value, limit) {
  return clampText(value, limit) || null
}

function normalizeReason(value) {
  const reason = clampText(value, 160)
  if (!reason) {
    const error = new Error('reason is required')
    error.status = 400
    throw error
  }
  return reason
}

function normalizeDurationMs(value) {
  if (value == null || value === '') return DEFAULT_SILENT_DROP_MUTE_DURATION_MS
  const durationMs = Number(value)
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    const error = new Error('durationMs must be a positive number')
    error.status = 400
    throw error
  }
  return Math.min(MAX_MUTE_DURATION_MS, Math.round(durationMs))
}

function normalizeIso(value) {
  const text = clampText(value, 80)
  if (!text) return null
  const time = Date.parse(text)
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

function normalizeMuteRow(row, { now = new Date() } = {}) {
  const reason = normalizeReason(row?.reason)
  return {
    source: normalizeOptionalScope(row?.source, 80),
    reason,
    dataset: normalizeOptionalScope(row?.dataset, 120),
    expiresAt: normalizeIso(row?.expiresAt),
    addedAt: normalizeIso(row?.addedAt) || new Date(now).toISOString(),
    addedBy: clampText(row?.addedBy, 80) || 'unknown',
  }
}

function normalizePayloadEntries(payload) {
  if (Array.isArray(payload?.entries)) return payload.entries
  if (Array.isArray(payload)) return payload
  return []
}

function isActiveMute(row, nowMs) {
  if (!row?.expiresAt) return true
  const expiresAtMs = Date.parse(row.expiresAt)
  return Number.isFinite(expiresAtMs) && expiresAtMs > nowMs
}

function sameMuteScope(left, right) {
  return (
    normalizeComparable(left?.source) === normalizeComparable(right?.source) &&
    normalizeComparable(left?.reason) === normalizeComparable(right?.reason) &&
    normalizeComparable(left?.dataset) === normalizeComparable(right?.dataset)
  )
}

function buildPayload(entries, now) {
  return {
    schemaVersion: 1,
    key: SILENT_DROP_MUTE_KEY,
    updatedAt: new Date(now).toISOString(),
    entries,
  }
}

function createMuteReadFailedError(error) {
  const wrapped = new Error(SILENT_DROP_MUTE_READ_FAILED, { cause: error })
  wrapped.code = 'SILENT_DROP_MUTE_READ_FAILED'
  wrapped.reason = SILENT_DROP_MUTE_READ_FAILED
  wrapped.status = 503
  wrapped.skipped = true
  return wrapped
}

function ensureMuteReadFailedError(error) {
  if (
    error?.code === 'SILENT_DROP_MUTE_READ_FAILED' ||
    error?.reason === SILENT_DROP_MUTE_READ_FAILED
  ) {
    return error
  }
  return createMuteReadFailedError(error)
}

function normalizeStorageMeta(meta = {}, overrides = {}) {
  const source = meta?.source || overrides.source || null
  const degraded = meta?.degraded === true || overrides.degraded === true
  const writable = meta?.writable === false ? false : overrides.writable !== false
  return {
    source,
    degraded,
    degradedReason: meta?.degradedReason || overrides.degradedReason || null,
    cacheUpdatedAt: meta?.cacheUpdatedAt || null,
    remoteGeneration: meta?.remoteGeneration == null ? null : String(meta.remoteGeneration),
    writable,
    lastKnown: overrides.lastKnown === true,
  }
}

async function readMutePayloadWithVersion(store, options = {}) {
  try {
    return await store.readWithVersion(SILENT_DROP_MUTE_KEY, options)
  } catch (error) {
    options.logger?.warn?.('[silent-drop-mute] read failed; fail-closed:', error)
    throw ensureMuteReadFailedError(error)
  }
}

async function readMutePayloadForList(store, options = {}) {
  try {
    const current = await readMutePayloadWithVersion(store, options)
    return {
      current,
      storage: normalizeStorageMeta(null, {
        source: current ? 'versioned' : 'miss',
      }),
    }
  } catch (error) {
    if (typeof store.readWithMeta !== 'function') throw ensureMuteReadFailedError(error)

    let degradedRead
    try {
      degradedRead = await store.readWithMeta(SILENT_DROP_MUTE_KEY, options)
    } catch (degradedError) {
      throw ensureMuteReadFailedError(degradedError)
    }
    const meta = degradedRead?.meta || {}
    const payload = degradedRead?.payload ?? null
    const storage = normalizeStorageMeta(meta, {
      source: meta.source || 'local-cache',
      lastKnown: meta.degraded === true && payload != null,
      writable: meta.writable !== false,
    })

    if (storage.degraded && payload == null) throw ensureMuteReadFailedError(error)

    return {
      current: payload == null ? null : { payload, versionToken: null },
      storage,
    }
  }
}

function normalizeStoredMuteRows(payload, now) {
  return normalizePayloadEntries(payload)
    .map((row) => {
      try {
        return normalizeMuteRow(row, { now })
      } catch {
        return null
      }
    })
    .filter(Boolean)
}

async function writeMutePayload(store, payload, current, options = {}) {
  if (typeof store.writeIfVersion === 'function') {
    return store.writeIfVersion(
      SILENT_DROP_MUTE_KEY,
      payload,
      current?.versionToken || null,
      options
    )
  }
  return store.write(SILENT_DROP_MUTE_KEY, payload, options)
}

export function parseSilencedReasonEntries(value = '', { now = new Date() } = {}) {
  const addedAt = new Date(now).toISOString()
  const mutes = []
  for (const token of String(value || '')
    .split(',')
    .map((token) => token.trim())
    .filter(Boolean)) {
    try {
      const parts = token
        .split(':')
        .map((part) => part.trim())
        .filter(Boolean)
      if (parts.length >= 3) {
        mutes.push({
          source: normalizeOptionalScope(parts[0], 80),
          dataset: normalizeOptionalScope(parts[1], 120),
          reason: normalizeReason(parts.slice(2).join(':')),
          expiresAt: null,
          addedAt,
          addedBy: 'env:SILENCED_REASONS',
        })
        continue
      }
      if (parts.length === 2) {
        mutes.push({
          source: normalizeOptionalScope(parts[0], 80),
          reason: normalizeReason(parts[1]),
          dataset: null,
          expiresAt: null,
          addedAt,
          addedBy: 'env:SILENCED_REASONS',
        })
        continue
      }
      mutes.push({
        source: null,
        reason: normalizeReason(parts[0]),
        dataset: null,
        expiresAt: null,
        addedAt,
        addedBy: 'env:SILENCED_REASONS',
      })
    } catch {
      /* Ignore malformed env tokens; config should not break summaries. */
    }
  }
  return mutes
}

export function entryMatchesSilentDropMute(entry, mute) {
  if (!entry || !mute?.reason) return false
  if (normalizeComparable(entry.reason) !== normalizeComparable(mute.reason)) return false
  if (mute.source && normalizeComparable(entry.source) !== normalizeComparable(mute.source)) {
    return false
  }
  if (mute.dataset && normalizeComparable(entry.dataset) !== normalizeComparable(mute.dataset)) {
    return false
  }
  return true
}

export async function listActiveSilentDropMutes({
  store = silentDropMuteStore,
  now = new Date(),
  envReasons = process.env.SILENCED_REASONS,
  writePruned = true,
  ...readOptions
} = {}) {
  const nowMs = Date.parse(new Date(now).toISOString())
  const { current, storage } = await readMutePayloadForList(store, readOptions)
  const normalizedRows = normalizeStoredMuteRows(current?.payload, now)
  const dynamicMutes = normalizedRows.filter((row) => isActiveMute(row, nowMs))
  const expiredMutes = normalizedRows.filter((row) => !isActiveMute(row, nowMs))

  if (writePruned && expiredMutes.length > 0 && storage.writable !== false) {
    await writeMutePayload(store, buildPayload(dynamicMutes, now), current, readOptions).catch(
      (error) => {
        readOptions.logger?.warn?.('[silent-drop-mute] prune write failed:', error)
      }
    )
  }

  const envMutes = parseSilencedReasonEntries(envReasons, { now })
  return {
    activeMutes: [...envMutes, ...dynamicMutes],
    dynamicMutes,
    envMutes,
    expiredMutes,
    degraded: storage.degraded === true,
    storage,
  }
}

export async function addSilentDropMute(
  input = {},
  {
    store = silentDropMuteStore,
    now = new Date(),
    addedBy = input.addedBy || 'api',
    ...writeOptions
  } = {}
) {
  const addedAt = new Date(now).toISOString()
  const durationMs = normalizeDurationMs(input.durationMs)
  const mute = normalizeMuteRow(
    {
      source: input.source,
      reason: input.reason,
      dataset: input.dataset,
      expiresAt: new Date(Date.parse(addedAt) + durationMs).toISOString(),
      addedAt,
      addedBy,
    },
    { now }
  )
  const nowMs = Date.parse(addedAt)

  for (let attempts = 1; attempts <= MAX_MUTE_WRITE_ATTEMPTS; attempts += 1) {
    const current = await readMutePayloadWithVersion(store, writeOptions)
    const activeRows = normalizeStoredMuteRows(current?.payload, now).filter(
      (row) => row && isActiveMute(row, nowMs) && !sameMuteScope(row, mute)
    )
    const entries = [...activeRows, mute].sort((left, right) => {
      const leftExpires = Date.parse(left.expiresAt || '') || Number.MAX_SAFE_INTEGER
      const rightExpires = Date.parse(right.expiresAt || '') || Number.MAX_SAFE_INTEGER
      return leftExpires - rightExpires
    })

    try {
      const result = await writeMutePayload(
        store,
        buildPayload(entries, now),
        current,
        writeOptions
      )
      return {
        ok: true,
        mute,
        activeMutes: entries,
        attempts,
        result,
      }
    } catch (error) {
      if (error?.code === 'VERSION_CONFLICT' && attempts < MAX_MUTE_WRITE_ATTEMPTS) continue
      if (error?.code === 'VERSION_CONFLICT') {
        error.status = 409
      }
      throw error
    }
  }
}
