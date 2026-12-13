// @ts-check

import {
  classifyChipsCore,
  selectChipsCoreWinner,
  countChipsCoreSelection,
} from '../../src/lib/chipsCoreWinner.js'

import { readdir, unlink } from 'node:fs/promises'
import path from 'node:path'

import { createFlatDataPathResolver, createHybridStore } from './hybrid-store.js'
import { preserveFocusForBackfill } from './chips/focus-owning-day.js'
import { localOnly } from './local-authority.js'
import { resolveStorageDataDir } from './local-data-root.js'

// Legacy construction defaults pinned by the registry. createHybridStore
// selects the effective local authority before any backend or shadow access.
export const CHIPS_SNAPSHOT_AUTHORITY_SOURCE = 'remote'
export const CHIPS_SNAPSHOT_PRIMARY_FALLBACK = 'gcs'
export const CHIPS_BASELINE_CALENDAR_DAYS = 20

if (
  !localOnly() &&
  CHIPS_SNAPSHOT_AUTHORITY_SOURCE === 'remote' &&
  process.env.NODE_ENV !== 'test' &&
  String(process.env.STORAGE_PRIMARY_CHIPS_SNAPSHOT || '').trim() &&
  String(process.env.STORAGE_PRIMARY_CHIPS_SNAPSHOT || '').trim() !== 'gcs'
) {
  console.warn(
    `[chips-snapshot-store] authoritySource=remote but STORAGE_PRIMARY_CHIPS_SNAPSHOT=${String(process.env.STORAGE_PRIMARY_CHIPS_SNAPSHOT).trim()}; explicit non-GCS authority override is active`
  )
}

/**
 * Daily chips snapshot store — one JSON blob per trading date holding every
 * tracked stock's chip record. Written by the `collect-chips` cron (the
 * authority), read cache-first by `api/chips-overview.js`. Mirrors
 * `tdcc-cache-store.js` (VM-local JSON authority + GCS/Vercel shadow); never
 * imports @vercel/blob directly.
 *
 * Local key: `{YYYY-MM-DD}.json`; remote key: `chips-snapshot/{YYYY-MM-DD}.json`.
 * Payload: { date, generatedAt, holdings: { [code]: record }, meta }
 */

/** @param {string} date — YYYY-MM-DD @returns {string} */
export function getChipsSnapshotKey(date) {
  const safe = String(date || '')
    .trim()
    .slice(0, 10)
  return `${safe}.json`
}

function snapshotDataDir() {
  return resolveStorageDataDir('CHIPS_SNAPSHOT_DATA_DIR', 'chips-snapshot')
}

function resolveDataPath(key = '') {
  return createFlatDataPathResolver(snapshotDataDir())(key)
}

function assertChipsSnapshotPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('[chips-snapshot-store] payload must be an object')
  }
  if (typeof payload.date !== 'string' || !payload.date) {
    throw new Error('[chips-snapshot-store] payload.date (YYYY-MM-DD) is required')
  }
  if (
    !payload.holdings ||
    typeof payload.holdings !== 'object' ||
    Array.isArray(payload.holdings)
  ) {
    throw new Error('[chips-snapshot-store] payload.holdings must be a { code: record } map')
  }
}

export const chipsSnapshotStore = createHybridStore({
  keyspaceId: 'chips.daily_snapshot',
  loggerPrefix: 'chips-snapshot-store',
  envPrefix: 'CHIPS_SNAPSHOT',
  localPath: (key) => resolveDataPath(String(key || '').trim()),
  // The local files are intentionally flat (`2026-06-10.json`) while remote
  // keys live under `chips-snapshot/`. Teach hybrid-store.list() the equivalent
  // logical key so one full inventory works for both authority backends.
  localKeyFromFilePath: (filePath, rootPath) =>
    `chips-snapshot/${path.relative(rootPath, filePath).replace(/\\/g, '/')}`,
  vercelKey: (key) => `chips-snapshot/${String(key || '').trim()}`,
  gcsKey: (key) => `chips-snapshot/${String(key || '').trim()}`,
  bucketClass: 'private',
  authoritySource: CHIPS_SNAPSHOT_AUTHORITY_SOURCE,
  storagePolicyFallback: CHIPS_SNAPSHOT_PRIMARY_FALLBACK,
  promoteOnFallback: true,
  assertPayload: assertChipsSnapshotPayload,
})

/**
 * Read one day's chips snapshot. Returns null when absent.
 * @param {string} date — YYYY-MM-DD
 */
export async function readChipsSnapshot(date, options = {}) {
  return chipsSnapshotStore.read(getChipsSnapshotKey(date), options)
}

/**
 * Read one day's chips snapshot with read provenance meta. Returns
 * `{ payload:null, meta }` when absent, matching hybrid-store readWithMeta.
 * @param {string} date — YYYY-MM-DD
 * @param {Record<string, any>} [options]
 * @returns {Promise<{
 *   payload: any | null,
 *   meta: {
 *     source: string | null,
 *     degraded: boolean,
 *     degradedReason: string | null,
 *     asOf: string | null,
 *     cacheUpdatedAt: string | null,
 *     remoteGeneration: string | null,
 *     writable: boolean,
 *   },
 * }>}
 */
export async function readChipsSnapshotWithMeta(date, options = {}) {
  return chipsSnapshotStore.readWithMeta(getChipsSnapshotKey(date), options)
}

const CHIPS_SNAPSHOT_STORE_KEY_PATTERN = /^(?:chips-snapshot\/)?(\d{4}-\d{2}-\d{2})\.json$/

/**
 * Full authoritative chips-snapshot inventory. Unlike the bounded request
 * walk-back, this can prove genuine zero history. Read/list failures propagate
 * so an outage can never be reclassified as an empty account.
 *
 * @param {{ list?: () => Promise<Array<{ key?: string, pathname?: string }>> } & Record<string, any>} [options]
 * @returns {Promise<string[]>}
 */
export async function listChipsSnapshotStoreDates(options = {}) {
  const { list, ...storeOptions } = options
  const items = await (list || (() => chipsSnapshotStore.list('', storeOptions)))()
  return [
    ...new Set(
      (Array.isArray(items) ? items : [])
        .map((item) => String(item?.key || item?.pathname || '').trim())
        .map((key) => key.match(CHIPS_SNAPSHOT_STORE_KEY_PATTERN)?.[1] || '')
        .filter(Boolean)
    ),
  ].sort()
}

/**
 * Read the most recent snapshots ending at `endDate` (inclusive) over exactly
 * `calendarDaysBack` calendar dates. Missing days (weekends/holidays/cold cache)
 * are valid successful reads and simply do not add a snapshot. Per-day storage
 * errors are returned explicitly so the correctness gate cannot mistake an
 * 18/20 read for complete coverage. Snapshots remain oldest→newest — the order
 * the baseline expects. `read` is injectable for unit testing.
 *
 * @param {string} endDate — YYYY-MM-DD
 * @param {number} [calendarDaysBack]
 * @param {{ read?: (date: string) => Promise<any> }} [options]
 * @returns {Promise<{
 *   status: 'live'|'degraded'|'unavailable',
 *   snapshots: Array<{ date: string, holdings?: Record<string, any> }>,
 *   coverage: { covered: number, requested: number, failed: number },
 *   errors: Array<{ date: string|null, code: string, message: string }>,
 * }>}
 */
export async function readRecentChipsSnapshots(
  endDate,
  calendarDaysBack = CHIPS_BASELINE_CALENDAR_DAYS,
  options = {}
) {
  const read = options.read || ((date) => readChipsSnapshot(date))
  const [y, m, d] = String(endDate).split('-').map(Number)
  const base = new Date(Date.UTC(y, m - 1, d))
  const requested = Number.isFinite(calendarDaysBack)
    ? Math.max(0, Math.trunc(calendarDaysBack))
    : CHIPS_BASELINE_CALENDAR_DAYS
  if (
    !y ||
    !m ||
    !d ||
    !Number.isFinite(base.getTime()) ||
    base.toISOString().slice(0, 10) !== String(endDate)
  ) {
    return {
      status: 'unavailable',
      snapshots: [],
      coverage: { covered: 0, requested: 0, failed: 0 },
      errors: [
        {
          date: null,
          code: 'INVALID_END_DATE',
          message: 'endDate must be a real YYYY-MM-DD',
        },
      ],
    }
  }
  const out = []
  const errors = []
  for (let back = requested - 1; back >= 0; back -= 1) {
    const day = new Date(base.getTime())
    day.setUTCDate(day.getUTCDate() - back)
    const iso = day.toISOString().slice(0, 10)
    let snap = null
    try {
      snap = await read(iso)
    } catch (error) {
      errors.push({
        date: iso,
        code: String(error?.code || error?.name || 'READ_ERROR').slice(0, 80),
        message: String(error?.message || error || 'snapshot read failed').slice(0, 200),
      })
      snap = null
    }
    if (snap && snap.holdings && typeof snap.holdings === 'object') {
      out.push({ date: snap.date || iso, holdings: snap.holdings })
    }
  }
  const covered = Math.max(0, requested - errors.length)
  return {
    status: errors.length === 0 ? 'live' : covered === 0 ? 'unavailable' : 'degraded',
    snapshots: out,
    coverage: {
      covered,
      requested,
      failed: errors.length,
    },
    errors,
  }
}

/**
 * Write one day's chips snapshot (the cron is the authority; the endpoint may
 * also opportunistically write on a live-fetch miss).
 * @param {string} date — YYYY-MM-DD
 * @param {{ date: string, generatedAt: string, holdings: Record<string, any>, meta?: any }} payload
 */
export async function writeChipsSnapshot(date, payload, options = {}) {
  return chipsSnapshotStore.write(getChipsSnapshotKey(date), payload, options)
}

/** True when an error came from a hybrid-store compare-and-swap version mismatch. */
export function isVersionConflictError(error) {
  return error?.name === 'VersionConflictError'
}

/**
 * Read one day's snapshot together with its CAS version token (or null when
 * absent). Used by the compare-and-swap merge so a concurrent writer can't be
 * silently clobbered.
 * @param {string} date — YYYY-MM-DD
 */
export async function readChipsSnapshotWithVersion(date, options = {}) {
  return chipsSnapshotStore.readWithVersion(getChipsSnapshotKey(date), options)
}

/**
 * Compare-and-swap write: only lands if the snapshot's current version still
 * equals `expectedVersionToken` (null = "must not exist yet"). Throws a
 * VersionConflictError otherwise. Both the cron full-write and the endpoint
 * opportunistic merge route through this so they serialize on the in-process
 * lock and neither loses the other's data.
 * @param {string} date — YYYY-MM-DD
 */
export async function writeChipsSnapshotIfVersion(
  date,
  payload,
  expectedVersionToken,
  options = {}
) {
  return chipsSnapshotStore.writeIfVersion(
    getChipsSnapshotKey(date),
    payload,
    expectedVersionToken,
    options
  )
}

/**
 * Full-replace write with CAS retry — the cron authority uses this so it
 * participates in the same lock as the endpoint merge (closing the residual
 * race window). On a version conflict it re-reads and rewrites its full
 * payload (the cron payload is independent of the base, so a retry is safe).
 * @param {string} date — YYYY-MM-DD
 */
export async function writeChipsSnapshotCas(date, payload, options = {}) {
  const maxAttempts = 4
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const current = await readChipsSnapshotWithVersion(date, options).catch(() => null)
    try {
      return await writeChipsSnapshotIfVersion(
        date,
        payload,
        current?.versionToken ?? null,
        options
      )
    } catch (error) {
      if (isVersionConflictError(error) && attempt < maxAttempts - 1) continue
      throw error
    }
  }
  // Unreachable (loop either returns or throws), but keeps the type checker calm.
  return undefined
}

export const CHIPS_CORE_WRITE_MAX_ATTEMPTS = 4

/**
 * Core-only winner write: keep the same key's sector pair from EACH fresh CAS
 * read. Holdings/meta remain owned by core; focus and generic full-replace
 * semantics are unchanged. Exhausted read failures and the final conflict propagate
 * to collect-chips' write_failed policy, never masquerade as a successful write.
 * @param {string} date
 * @param {any} payload
 * @param {Record<string, any>} [options]
 */
export async function writeChipsCoreSnapshotCas(date, payload, options = {}) {
  for (let attempt = 0; attempt < CHIPS_CORE_WRITE_MAX_ATTEMPTS; attempt += 1) {
    let current
    try {
      current = await readChipsSnapshotWithVersion(date, options)
    } catch (error) {
      // Read failures consume the SAME bounded budget; never guess absence or
      // write until a read succeeds. A transient fault may recover next attempt.
      if (attempt < CHIPS_CORE_WRITE_MAX_ATTEMPTS - 1) continue
      throw error
    }
    const base = current?.payload?.date === date ? current.payload : null
    const universe = payload.meta?.coreUniverseCodes ?? Object.keys(payload.holdings)
    const holdings = {}
    const counts = {}
    for (const code of universe) {
      const existing = base?.holdings?.[code]
      const incoming = payload.holdings[code]
      const selected = selectChipsCoreWinner(existing, incoming, {
        date,
        code,
        retainFailure: true,
      })
      countChipsCoreSelection(counts, selected.reason)
      if (selected.row && (incoming || classifyChipsCore(selected.row) !== 'F'))
        holdings[code] = selected.row
    }
    const next = { ...payload, holdings, meta: { ...payload.meta, coreWinnerCounts: counts } }
    delete next.sectorFlow
    delete next.sectorFlowSource
    for (const field of ['sectorFlow', 'sectorFlowSource']) {
      if (Object.hasOwn(base ?? {}, field)) next[field] = base[field]
    }
    // The CLI stages sections before publishing. Preserve the last verified
    // sector on an unsuccessful attempt, just like patchChipsSnapshot.
    if (options.publishSections) {
      preserveFocusForBackfill(next, base)
      for (const field of ['sectorFlow', 'sectorFlowSource']) {
        if (Object.hasOwn(payload, field)) next[field] = payload[field]
      }
    }
    try {
      return await writeChipsSnapshotIfVersion(date, next, current?.versionToken ?? null, options)
    } catch (error) {
      if (isVersionConflictError(error) && attempt < CHIPS_CORE_WRITE_MAX_ATTEMPTS - 1) continue
      throw error
    }
  }
  return undefined
}

/**
 * CAS field-PATCH (W1): update only the given top-level fields of an existing
 * snapshot, preserving everything else. On a version conflict it re-reads the
 * latest payload and re-applies ONLY the patch — so a focus-series write can
 * NEVER clobber concurrently-merged holdings (R31: focus failure must not
 * touch the core snapshot; write core first, then patch focus separately).
 *
 * Throws when the snapshot doesn't exist (a patch must not invent a snapshot —
 * the cron writes core holdings first) and rethrows non-conflict errors.
 *
 * @param {string} date
 * @param {Record<string, any>} fields — top-level fields to set (e.g. { focusSeriesByPortfolio })
 * @param {{ token?: string, maxAttempts?: number }} [options]
 */
export async function patchChipsSnapshot(date, fields, options = {}) {
  const maxAttempts = options.maxAttempts ?? 4
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const current = await readChipsSnapshotWithVersion(date, options).catch(() => null)
    if (!current?.payload) {
      throw new Error(`[chips-snapshot-store] cannot patch missing snapshot ${date}`)
    }
    const payload = { ...current.payload, ...fields }
    try {
      return await writeChipsSnapshotIfVersion(date, payload, current.versionToken ?? null, options)
    } catch (error) {
      if (isVersionConflictError(error) && attempt < maxAttempts - 1) continue
      throw error
    }
  }
  return undefined
}

/**
 * Default prune enumerator — reads the LOCAL authority directory directly.
 * The hybrid-store `.list('')` matches on the remote key prefix
 * (`chips-snapshot/…`), which the flat local keys (`2026-06-10.json`) never
 * satisfy, AND it needs a blob token — so it can't bound the VM disk. Reading
 * the local dir is token-free and authority-correct. Returns bare
 * `{date}.json` keys.
 */
async function listLocalSnapshotKeys() {
  let files = []
  try {
    files = await readdir(snapshotDataDir())
  } catch {
    return []
  }
  return (Array.isArray(files) ? files : [])
    .filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name))
    .map((key) => ({ key }))
}

/**
 * True when the local chips snapshot authority directory has at least one
 * dated snapshot key. Tombstones and any non-YYYY-MM-DD JSON are ignored.
 *
 * @param {{ list?: () => Promise<Array<{ key: string }>> }} [options]
 * @returns {Promise<boolean>}
 */
export async function hasAnyLocalChipsSnapshot(options = {}) {
  const list = options.list || listLocalSnapshotKeys
  let items = []
  try {
    items = await list()
  } catch {
    return false
  }
  return (Array.isArray(items) ? items : []).some((item) =>
    /^\d{4}-\d{2}-\d{2}\.json$/.test(String(item?.key || ''))
  )
}

/**
 * Sweep stale local `{date}.json.tombstone` markers older than the cutoff so a
 * persistently-failing remote delete can't turn an unbounded `.json` leak into
 * an unbounded (tiny) `.tombstone` leak. Safe: a tombstone for a date past
 * retention no longer needs resurrection protection (the endpoint only ever
 * reads today). Local-only, best-effort, returns the count swept.
 *
 * @param {number} cutoffMs
 * @returns {Promise<number>}
 */
async function sweepStaleTombstones(cutoffMs) {
  const dir = snapshotDataDir()
  let files = []
  try {
    files = await readdir(dir)
  } catch {
    return 0
  }
  let swept = 0
  for (const name of Array.isArray(files) ? files : []) {
    const m = name.match(/^(\d{4}-\d{2}-\d{2})\.json\.tombstone$/)
    if (!m) continue
    const t = Date.parse(`${m[1]}T00:00:00Z`)
    if (!Number.isFinite(t) || t >= cutoffMs) continue
    try {
      await unlink(path.join(dir, name))
      swept += 1
    } catch {
      /* best-effort */
    }
  }
  return swept
}

/**
 * Prune snapshots older than `retainDays` so the daily cache is SELF-BOUNDING
 * (it must not accumulate one blob/day forever on the VM disk). Best-effort —
 * the cron calls this after writing today's blob. Pure date-prefix math; never
 * throws into the caller. `list`/`remove` are injectable for unit testing the
 * date-filtering logic without touching the real hybrid-store backend; when the
 * default (real-FS) path is used it also sweeps stale tombstones.
 *
 * @param {number} [retainDays]
 * @param {{
 *   now?: Date,
 *   list?: () => Promise<Array<{ key: string }>>,
 *   remove?: (key: string) => Promise<unknown>,
 *   deleteOptions?: Record<string, any>,
 * }} [options]
 * @returns {Promise<{ deleted: string[], tombstonesSwept?: number }>}
 */
export async function pruneOldChipsSnapshots(
  retainDays = CHIPS_BASELINE_CALENDAR_DAYS,
  options = {}
) {
  const now = options.now instanceof Date ? options.now : new Date()
  // Guard against env/caller misconfiguration silently disabling retention
  // (negative / NaN / Infinity would push the cutoff out of range).
  const safeRetainDays =
    Number.isFinite(retainDays) && retainDays >= 0 ? retainDays : CHIPS_BASELINE_CALENDAR_DAYS
  const usingDefaultEnumerator = !options.list
  const list = options.list || listLocalSnapshotKeys
  // Delete through the store so the local file, its remote shadow, AND a
  // tombstone are handled together — a bare unlink would let the snapshot
  // resurrect from the Vercel shadow on the next read.
  const deleteOptions = options.deleteOptions || options
  const remove = options.remove || ((key) => chipsSnapshotStore.delete(key, deleteOptions))
  const cutoffMs = now.getTime() - safeRetainDays * 24 * 60 * 60 * 1000
  /** @type {string[]} */
  const deleted = []
  let items = []
  try {
    items = await list()
  } catch {
    return { deleted }
  }
  for (const item of Array.isArray(items) ? items : []) {
    const key = String(item?.key || '')
    // Anchor to start-of-key or a path separator so a stray
    // `backup-2026-06-01.json` can't be matched and deleted.
    const m = key.match(/(?:^|\/)(\d{4}-\d{2}-\d{2})\.json$/)
    if (!m) continue
    const t = Date.parse(`${m[1]}T00:00:00Z`)
    if (!Number.isFinite(t) || t >= cutoffMs) continue
    try {
      await remove(getChipsSnapshotKey(m[1]))
      deleted.push(key)
    } catch {
      /* best-effort; a failed prune just leaves an old blob for next run */
    }
  }
  // Only sweep tombstones on the real-FS default path; injected unit tests are
  // exercising date-filtering logic, not the local filesystem.
  if (usingDefaultEnumerator) {
    const tombstonesSwept = await sweepStaleTombstones(cutoffMs)
    return { deleted, tombstonesSwept }
  }
  return { deleted }
}
