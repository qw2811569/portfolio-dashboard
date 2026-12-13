import {
  createFlatDataPathResolver,
  createNestedDataPathResolver,
  readJsonFileWithVersion,
} from './local-json-store.js'
import { resolveStorageLocalDataDir } from './local-data-root.js'
import { localOnly } from './local-authority.js'
import { createRemoteCorruptError, createStoredNullPayloadError } from './store-read-errors.js'
import { INIT_HOLDINGS, INIT_HOLDINGS_DEMOINSIDER } from '../../src/seedData.js'
import { getPrivateBlobToken } from './blob-tokens.js'
import { portfolioSnapshotsStore } from './portfolio-snapshots-store.js'
import { extractBlobPathname, fetchSignedBlobJson } from './signed-url.js'
import {
  assertWritableTrackedStocksPayload,
  dedupeTrackedStocks,
  normalizeTrackedStock,
  readTrackedStocksListShape,
  TRACKED_STOCKS_PAYLOAD_MALFORMED,
} from './tracked-stocks-grammar.js'
import {
  getTrackedStocksStorageMode,
  readTrackedStocks,
  writeTrackedStocksIfVersion,
} from './tracked-stocks-store.js'

// the grammar is one module shared with the store; re-exported so callers keep one import
export {
  assertWritableTrackedStocksPayload,
  dedupeTrackedStocks,
  normalizeTrackedStock,
  readTrackedStocksListShape,
  TRACKED_STOCKS_PAYLOAD_MALFORMED,
}
import { isHealthyInternalJson } from './upstream-timeout.js'
import { blobList } from './vercel-blob-store.js'

const TRACKED_STOCKS_SCHEMA_VERSION = 1
const TRACKED_STOCKS_PREFIX = 'tracked-stocks/'
const TRACKED_STOCKS_LEGACY_KEYS = ['tracked-stocks/latest.json', 'tracked-stocks.json']
const ACTIVE_PORTFOLIOS_KEY = 'portfolios/active.json'
const OWNER_PORTFOLIO_ID = 'me'
// Preserve the original error identity even when a transport freezes it.
const contentFailurePortfolioIds = new WeakMap()

// Public diagnostics contain only known content codes and a bounded pid, never
// raw parser messages, signed URLs, or storage keys (pid limit: 80 Unicode code points).
export function getTrackedContentFailureReceipt(
  error,
  portfolioId = contentFailurePortfolioIds.get(error) ?? error?.portfolioId
) {
  if (!['REMOTE_CORRUPT', 'LOCAL_CORRUPT'].includes(error?.code)) return null
  return {
    code: error.code,
    ...(error?.cause?.code === 'STORED_NULL_PAYLOAD' ? { causeCode: 'STORED_NULL_PAYLOAD' } : {}),
    ...(typeof portfolioId === 'string' && /^[\p{L}\p{N}_-]{1,80}$/u.test(portfolioId)
      ? { portfolioId }
      : {}),
  }
}

function rethrowTrackedContentFailure(error, portfolioId) {
  const receipt = getTrackedContentFailureReceipt(error, portfolioId)
  if (!receipt) return
  if (receipt.portfolioId) contentFailurePortfolioIds.set(error, receipt.portfolioId)
  throw error
}

function assertPortfolioId(portfolioId) {
  const normalized = String(portfolioId || '').trim()
  if (!normalized) throw new Error('portfolioId is required')
  return normalized
}

function dedupePortfolioIds(values = []) {
  return Array.from(
    new Set(
      (Array.isArray(values) ? values : [])
        .map((value) => String(value || '').trim())
        .filter(Boolean)
    )
  )
}

function pickBlobPathname(blob) {
  return extractBlobPathname(blob?.pathname || blob?.url)
}

function pickLastSyncedAt(payload, blob) {
  return (
    String(payload?.lastSyncedAt || payload?.updatedAt || blob?.uploadedAt || '').trim() || null
  )
}

export function getBlobToken() {
  return getPrivateBlobToken()
}

export function getTrackedStocksBlobKey(portfolioId) {
  return `${TRACKED_STOCKS_PREFIX}${assertPortfolioId(portfolioId)}/latest.json`
}

export function extractTrackedStocksFromPayload(payload) {
  const candidates = []

  if (Array.isArray(payload)) candidates.push(payload)
  if (payload && typeof payload === 'object') {
    candidates.push(
      payload.stocks,
      payload.items,
      payload.holdings,
      payload.watchlist,
      payload.trackedStocks
    )
  }

  for (const candidate of candidates) {
    if (!Array.isArray(candidate)) continue
    const trackedStocks = dedupeTrackedStocks(candidate)
    if (trackedStocks.length > 0) return trackedStocks
  }

  return []
}

export function getFallbackTrackedStocks() {
  return dedupeTrackedStocks([...INIT_HOLDINGS, ...INIT_HOLDINGS_DEMOINSIDER])
}

async function listAllBlobs(prefix, { token = getBlobToken(), listImpl = blobList } = {}) {
  if (!token) return []

  const blobs = []
  let cursor = null

  do {
    const page = await listImpl({
      prefix,
      token,
      cursor: cursor || undefined,
      limit: 1000,
    })
    blobs.push(...(Array.isArray(page?.blobs) ? page.blobs : []))
    cursor = page?.cursor || null
  } while (cursor)

  return blobs
}

async function readBlobJson(pathname, { origin, fetchImpl = fetch } = {}) {
  const payload = await fetchSignedBlobJson(pathname, {
    origin,
    fetchImpl,
  })
  if (payload === null) {
    throw createRemoteCorruptError(
      'vercel',
      pathname,
      createStoredNullPayloadError(pathname, 'tracked-stocks'),
      'tracked-stocks'
    )
  }
  return payload
}

// Returns { found, payload } so callers can tell a genuinely ABSENT blob (safe no-op) from a PRESENT-but-corrupt
// one (must fail, not silently coerce to empty). Mirrors the snapshot-portfolios reader — a malformed active
// registry read through here would otherwise silently DROP a configured non-owner portfolio (see loadActive-
// PortfolioIds). Keep the two in sync (or centralize) if either changes.
async function readJsonFromFirstBlob(
  prefix,
  { token = getBlobToken(), listImpl = blobList, fetchImpl = fetch, origin } = {}
) {
  if (!token) return { found: false, payload: null }

  const response = await listImpl({ prefix, token, limit: 1 })
  const blob = Array.isArray(response?.blobs) ? response.blobs[0] : null
  const pathname = pickBlobPathname(blob)
  if (!pathname) return { found: false, payload: null }

  // Preserve present-body failures separately from list failures. The registry
  // checks readError outside its list-fallback catch, including body IO identity.
  try {
    const payload = await readBlobJson(pathname, { origin, fetchImpl })
    return { found: true, payload }
  } catch (readError) {
    return { found: true, payload: null, readError }
  }
}

export async function loadActivePortfolioIds({
  token = getBlobToken(),
  listImpl = blobList,
  fetchImpl = fetch,
  origin,
} = {}) {
  let registry
  if (localOnly()) {
    const root = resolveStorageLocalDataDir()
    const entry =
      (await readJsonFileWithVersion(createNestedDataPathResolver(root)(ACTIVE_PORTFOLIOS_KEY))) ??
      (await readJsonFileWithVersion(createFlatDataPathResolver(root)(ACTIVE_PORTFOLIOS_KEY)))
    registry = { found: Boolean(entry), payload: entry?.payload }
  } else {
    try {
      registry = await readJsonFromFirstBlob(ACTIVE_PORTFOLIOS_KEY, {
        token,
        listImpl,
        fetchImpl,
        origin,
      })
    } catch {
      // The registry READ failed (no token / network / signed read) — fall back to the owner portfolio.
      return [OWNER_PORTFOLIO_ID]
    }
  }

  if (registry.readError) throw registry.readError

  // No registry blob yet → owner-only is the correct fresh-install default.
  if (!registry.found) return [OWNER_PORTFOLIO_ID]

  // The registry blob EXISTS, so it must be well-formed. A present-but-corrupt registry (JSON-literal null, HTML,
  // or an object lacking the id array) must NOT silently degrade to owner-only: that would DROP a configured
  // non-owner portfolio (e.g. demoinsider) while the warmer/consumer still stamps a fresh success marker
  // (stale-green coverage). Throw so the run records a failure instead of quietly processing a subset.
  const hasIdArray =
    isHealthyInternalJson(registry.payload, 'portfolioIds') ||
    isHealthyInternalJson(registry.payload, 'activePortfolioIds')
  if (!hasIdArray) {
    throw new Error(
      'active-portfolios registry present but malformed (no portfolioIds/activePortfolioIds array)'
    )
  }

  const portfolioIds = dedupePortfolioIds(
    registry.payload?.portfolioIds || registry.payload?.activePortfolioIds
  )
  return localOnly() || portfolioIds.length > 0 ? portfolioIds : [OWNER_PORTFOLIO_ID]
}

function normalizeTrackedStocksRecord({
  portfolioId = '',
  trackedStocks = [],
  source = '',
  lastSyncedAt = null,
} = {}) {
  const normalizedPortfolioId = String(portfolioId || '').trim()
  const normalizedTrackedStocks = dedupeTrackedStocks(trackedStocks)

  if (!normalizedPortfolioId || normalizedTrackedStocks.length === 0) return null

  return {
    portfolioId: normalizedPortfolioId,
    trackedStocks: normalizedTrackedStocks,
    source: String(source || '').trim() || 'unknown',
    lastSyncedAt: String(lastSyncedAt || '').trim() || null,
  }
}

export function mergeTrackedStocksRecords(records = []) {
  const normalizedRecords = (Array.isArray(records) ? records : [])
    .map((record) => normalizeTrackedStocksRecord(record))
    .filter(Boolean)
  const trackedStocks = dedupeTrackedStocks(
    normalizedRecords.flatMap((record) => record.trackedStocks)
  )
  const lastSyncedAt =
    normalizedRecords
      .map((record) => record.lastSyncedAt)
      .filter(Boolean)
      .sort()
      .slice(-1)[0] || null

  return {
    trackedStocks,
    lastSyncedAt,
    portfolioIds: dedupePortfolioIds(normalizedRecords.map((record) => record.portfolioId)),
  }
}

function extractPortfolioIdFromTrackedStocksPath(pathname = '') {
  const match = /^tracked-stocks\/([^/]+)\/latest\.json$/.exec(String(pathname || '').trim())
  return match ? match[1] : ''
}

function extractSnapshotDateFromPath(pathname = '') {
  const match = /^portfolios\/([^/]+)\/snapshots\/(\d{4}-\d{2}-\d{2})\.json$/.exec(
    String(pathname || '').trim()
  )
  if (!match) return null
  return { portfolioId: match[1], date: match[2] }
}

export async function readTrackedStocksForPortfolio(portfolioId, options = {}) {
  const snapshot = await readTrackedStocksSnapshotState(portfolioId, options)
  return snapshot.record
}

export async function readTrackedStocksSnapshotState(
  portfolioId,
  { logger = console, ...storeOptions } = {}
) {
  const key = getTrackedStocksBlobKey(portfolioId)

  try {
    const snapshot = await readTrackedStocks(portfolioId, {
      logger,
      ...storeOptions,
    })
    if (!snapshot) {
      return {
        key,
        pathname: key,
        versionToken: null,
        etag: null,
        record: null,
      }
    }

    const trackedStocks = extractTrackedStocksFromPayload(snapshot.payload)
    if (trackedStocks.length === 0) {
      logger.warn(`[tracked-stocks] blob ${key} did not contain a usable stock list`)
      return {
        key,
        pathname: key,
        versionToken: snapshot.versionToken,
        etag: snapshot.versionToken,
        record: null,
      }
    }

    return {
      key,
      pathname: key,
      versionToken: snapshot.versionToken,
      etag: snapshot.versionToken,
      record: normalizeTrackedStocksRecord({
        portfolioId,
        trackedStocks,
        source: 'live-sync',
        lastSyncedAt: pickLastSyncedAt(snapshot.payload, null),
      }),
    }
  } catch (error) {
    rethrowTrackedContentFailure(error, portfolioId)
    logger.warn(`[tracked-stocks] portfolio blob read failed for ${key}:`, error)
    return {
      key,
      pathname: key,
      versionToken: null,
      etag: null,
      record: null,
    }
  }
}

async function readPidScopedTrackedStocksBlobs({
  token = getBlobToken(),
  listImpl = blobList,
  fetchImpl = fetch,
  origin,
  logger = console,
} = {}) {
  const blobs = await listAllBlobs(TRACKED_STOCKS_PREFIX, { token, listImpl })
  const records = []

  for (const blob of blobs) {
    const pathname = pickBlobPathname(blob)
    const portfolioId = extractPortfolioIdFromTrackedStocksPath(pathname)
    if (!portfolioId) continue

    try {
      const payload = await readBlobJson(pathname, { origin, fetchImpl })
      const trackedStocks = extractTrackedStocksFromPayload(payload)
      if (trackedStocks.length === 0) {
        logger.warn(`[tracked-stocks] blob ${pathname} did not contain a usable stock list`)
        continue
      }

      records.push(
        normalizeTrackedStocksRecord({
          portfolioId,
          trackedStocks,
          source: 'live-sync',
          lastSyncedAt: pickLastSyncedAt(payload, blob),
        })
      )
    } catch (error) {
      // Enumeration includes inactive/test pids: any corrupt listed object stops
      // the run rather than handing consumers a surviving partial universe.
      rethrowTrackedContentFailure(error, portfolioId)
      logger.warn(`[tracked-stocks] pid-scoped blob read failed for ${pathname}:`, error)
    }
  }

  return records.filter(Boolean)
}

async function readLegacyTrackedStocksBlob({
  token = getBlobToken(),
  listImpl = blobList,
  fetchImpl = fetch,
  origin,
  logger = console,
} = {}) {
  if (!token) return null

  for (const key of TRACKED_STOCKS_LEGACY_KEYS) {
    try {
      const response = await listImpl({ prefix: key, token, limit: 50 })
      // exact key only: a prefix list is a starts-with match, and `tracked-stocks.json.bak`
      // must not answer for `tracked-stocks.json` (Codex R16 on #1125)
      const blob =
        (Array.isArray(response?.blobs) ? response.blobs : []).find(
          (candidate) => pickBlobPathname(candidate) === key
        ) || null
      const pathname = pickBlobPathname(blob)
      if (!pathname) continue

      const payload = await readBlobJson(pathname, { origin, fetchImpl })
      const trackedStocks = extractTrackedStocksFromPayload(payload)
      if (trackedStocks.length === 0) {
        logger.warn(`[tracked-stocks] blob ${key} did not contain a usable stock list`)
        continue
      }

      return {
        trackedStocks,
        source: 'legacy-global-blob',
        lastSyncedAt: pickLastSyncedAt(payload, blob),
      }
    } catch (error) {
      rethrowTrackedContentFailure(error)
      logger.warn(`[tracked-stocks] legacy blob read failed for ${key}:`, error)
    }
  }

  return null
}

async function readTrackedStocksFromSnapshots({
  portfolioIds = null,
  token = getBlobToken(),
  listImpl = blobList,
  fetchImpl = fetch,
  origin,
  logger = console,
  // strict (HPI §2.2 v13, Codex R14 on #1125): a snapshot read error is not "no snapshot"
  strict = false,
  ...storeOptions
} = {}) {
  const resolvedPortfolioIds =
    dedupePortfolioIds(portfolioIds).length > 0
      ? dedupePortfolioIds(portfolioIds)
      : await loadActivePortfolioIds({
          token,
          listImpl,
          fetchImpl,
          origin,
        })
  const records = []
  const snapshotStoreOptions = {
    ...storeOptions,
    token,
    listImpl,
    fetchImpl,
    origin,
    logger,
  }

  for (const portfolioId of resolvedPortfolioIds) {
    try {
      const items = await portfolioSnapshotsStore.list(
        `portfolios/${portfolioId}/snapshots/`,
        snapshotStoreOptions
      )
      const latestSnapshot = items
        .map((item) => {
          const key = item?.key
          const snapshotMeta = extractSnapshotDateFromPath(key)
          if (!snapshotMeta || snapshotMeta.portfolioId !== portfolioId) return null
          return { item, key, date: snapshotMeta.date }
        })
        .filter(Boolean)
        .sort((left, right) => left.date.localeCompare(right.date))
        .slice(-1)[0]

      if (!latestSnapshot?.key) continue

      const payload = await portfolioSnapshotsStore.read(latestSnapshot.key, snapshotStoreOptions)
      const trackedStocks = extractTrackedStocksFromPayload(payload)
      if (trackedStocks.length === 0) continue

      records.push(
        normalizeTrackedStocksRecord({
          portfolioId,
          trackedStocks,
          source: 'snapshot-derived',
          lastSyncedAt: pickLastSyncedAt(payload, latestSnapshot.item) || latestSnapshot.date,
        })
      )
    } catch (error) {
      rethrowTrackedContentFailure(error, portfolioId)
      if (strict) throw error
      logger.warn(`[tracked-stocks] snapshot fallback failed for ${portfolioId}:`, error)
    }
  }

  return records.filter(Boolean)
}

export const TRACKED_SOURCE_UNAVAILABLE = 'TRACKED_SOURCE_UNAVAILABLE'

/** the per-pid acquisition receipt vocabulary — producer (this loader) and consumer (the close collector) use these values, never string literals (Codex R18 on #1125) */
export const TRACKED_ACQUISITION_STATE = Object.freeze({
  LIVE: 'live',
  SNAPSHOT: 'snapshot',
  CONFIRMED_EMPTY: 'confirmed-empty',
  ABSENT: 'absent',
  MALFORMED: 'malformed',
  READ_ERROR: 'read-error',
})
/** receipt states a strict caller may price on — derived from the enum, shared with the close collector */
export const TRACKED_ACQUISITION_USABLE_STATES = new Set([
  TRACKED_ACQUISITION_STATE.LIVE,
  TRACKED_ACQUISITION_STATE.SNAPSHOT,
  TRACKED_ACQUISITION_STATE.CONFIRMED_EMPTY,
])

function trackedSourceUnavailable(message, acquisition) {
  const error = new Error(message)
  // @ts-ignore
  error.code = TRACKED_SOURCE_UNAVAILABLE
  // @ts-ignore
  error.acquisition = acquisition
  return error
}

/**
 * Per-portfolio acquisition for a caller with an AUTHORITATIVE registry (HPI §2.2 v13,
 * Codex R14 / R16 on #1125): every strict pid is read at its OWN EXACT key through the
 * primary-aware store (`readTrackedStocks`: local / GCS / Vercel by
 * `STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS`, the reader the sync handler writes through).
 * Never a prefix list — `list({ prefix: key })` is a starts-with match, so
 * `tracked-stocks/me/latest.json.bak` answered for the live blob and a Vercel-only read
 * ignored a GCS primary (Codex R16). Each pid gets a receipt:
 *   `live`            — the pid object holds a list with stocks
 *   `snapshot`        — no pid object; the latest portfolio snapshot supplied the list
 *   `confirmed-empty` — the pid object holds an EMPTY list (a sync that found nothing)
 *   `absent`          — no pid object and no snapshot
 *   `malformed`       — the pid object exists but has no usable list (see
 *                       `readTrackedStocksListShape`)
 *   `read-error`      — the object / snapshot could not be read
 * `absent` / `malformed` / `read-error` are NOT usable: the caller cannot vouch for that
 * portfolio's universe (a retired portfolio's valid blob used to hide exactly this).
 * @returns {Promise<{ records: any[], acquisition: Record<string, { state: string, key?: string, detail?: string }> }>}
 */
async function acquireTrackedStocksForPortfolios({
  portfolioIds,
  token = getBlobToken(),
  listImpl = blobList,
  fetchImpl = fetch,
  origin,
  logger = console,
  sourceLabel = 'live-sync',
  trackedStoreOptions = {},
}) {
  /** @type {Record<string, { state: string, key?: string, detail?: string }>} */
  const acquisition = {}
  const records = []
  for (const portfolioId of portfolioIds) {
    const key = getTrackedStocksBlobKey(portfolioId)
    let current = null
    try {
      current = await readTrackedStocks(portfolioId, {
        logger,
        token,
        fetchImpl,
        origin,
        ...trackedStoreOptions,
      })
    } catch (error) {
      acquisition[portfolioId] = {
        state: TRACKED_ACQUISITION_STATE.READ_ERROR,
        key,
        ...(getTrackedContentFailureReceipt(error, portfolioId) || {}),
        detail: getTrackedContentFailureReceipt(error)
          ? 'stored tracked content is corrupt'
          : String(error?.message || error).slice(0, 160),
      }
      continue
    }
    if (current) {
      const shape = readTrackedStocksListShape(current.payload)
      if (shape.kind === 'malformed') {
        acquisition[portfolioId] = {
          state: TRACKED_ACQUISITION_STATE.MALFORMED,
          key,
          detail: shape.detail,
        }
      } else if (shape.stocks.length === 0) {
        acquisition[portfolioId] = { state: TRACKED_ACQUISITION_STATE.CONFIRMED_EMPTY, key }
      } else {
        acquisition[portfolioId] = { state: TRACKED_ACQUISITION_STATE.LIVE, key }
        records.push(
          normalizeTrackedStocksRecord({
            portfolioId,
            trackedStocks: shape.stocks,
            source: sourceLabel,
            lastSyncedAt: pickLastSyncedAt(current.payload, null),
          })
        )
      }
      continue
    }
    // nothing at the exact key (whatever the primary): this portfolio's latest snapshot,
    // read strictly through the snapshots store (its own primary policy)
    try {
      const fromSnapshot = await readTrackedStocksFromSnapshots({
        portfolioIds: [portfolioId],
        token,
        listImpl,
        fetchImpl,
        origin,
        logger,
        strict: true,
      })
      if (fromSnapshot.length > 0) {
        acquisition[portfolioId] = { state: TRACKED_ACQUISITION_STATE.SNAPSHOT }
        records.push(...fromSnapshot)
      } else {
        acquisition[portfolioId] = { state: TRACKED_ACQUISITION_STATE.ABSENT, key }
      }
    } catch (error) {
      acquisition[portfolioId] = {
        state: TRACKED_ACQUISITION_STATE.READ_ERROR,
        key: `portfolios/${portfolioId}/snapshots/`,
        ...(getTrackedContentFailureReceipt(error, portfolioId) || {}),
        detail: getTrackedContentFailureReceipt(error)
          ? 'stored tracked content is corrupt'
          : String(error?.message || error).slice(0, 160),
      }
    }
  }
  return { records, acquisition }
}

/**
 * Turn per-pid receipts into the caller's result, failing closed on any portfolio the
 * loader cannot vouch for. All-absent falls back to the pid-less legacy global blob
 * (the one sanctioned pid-less source), then to seedData only when allowed.
 */
async function finishStrictAcquisition(
  { records, acquisition },
  { portfolioIds, sourceLabel, legacyOptions, allowSeedDataFallback, logger }
) {
  const states = Object.fromEntries(
    portfolioIds.map((id) => [id, acquisition[id]?.state || TRACKED_ACQUISITION_STATE.ABSENT])
  )
  // fail closed by the shared usable set: anything not usable and not absent is broken
  const broken = portfolioIds.filter(
    (id) =>
      !TRACKED_ACQUISITION_USABLE_STATES.has(states[id]) &&
      states[id] !== TRACKED_ACQUISITION_STATE.ABSENT
  )
  if (broken.length > 0) {
    throw trackedSourceUnavailable(
      `[tracked-stocks] tracked-stocks source not acquirable for ${broken
        .map((id) => `${id} (${states[id]})`)
        .join(', ')}; refusing to hand back a partial universe`,
      acquisition
    )
  }
  const absent = portfolioIds.filter((id) => states[id] === TRACKED_ACQUISITION_STATE.ABSENT)
  if (absent.length === portfolioIds.length) {
    if (localOnly()) throw trackedSourceUnavailable('No local tracked input', acquisition)
    const legacyBlob = await readLegacyTrackedStocksBlob(legacyOptions)
    if (legacyBlob) {
      return {
        trackedStocks: legacyBlob.trackedStocks,
        source: legacyBlob.source,
        lastSyncedAt: legacyBlob.lastSyncedAt,
        portfolioIds: [],
        records: [],
      }
    }
    if (!allowSeedDataFallback) {
      throw trackedSourceUnavailable(
        '[tracked-stocks] no live tracked-stocks source (pid blobs, legacy blob and snapshots all absent); the seedData fallback is not allowed for this caller',
        acquisition
      )
    }
    logger.warn('[tracked-stocks] using fallback tracked stocks from seedData')
    return {
      trackedStocks: getFallbackTrackedStocks(),
      source: 'seedData-fallback',
      lastSyncedAt: null,
      portfolioIds: [],
      records: [],
    }
  }
  if (absent.length > 0) {
    throw trackedSourceUnavailable(
      `[tracked-stocks] no tracked-stocks source for active portfolio(s) ${absent.join(', ')} (no pid blob, no snapshot) while others were acquired; refusing to hand back a partial universe`,
      acquisition
    )
  }
  return {
    ...mergeTrackedStocksRecords(records),
    source: records.some((record) => record?.source === 'snapshot-derived')
      ? 'snapshot-derived'
      : sourceLabel,
    records,
    activePortfolioIds: portfolioIds,
    acquisition,
  }
}

export async function loadTrackedStocksFromBlob(options = {}) {
  const pidRecords = await readPidScopedTrackedStocksBlobs(options)
  if (pidRecords.length > 0) {
    return {
      ...mergeTrackedStocksRecords(pidRecords),
      source: 'live-sync',
      records: pidRecords,
    }
  }

  const legacyBlob = await readLegacyTrackedStocksBlob(options)
  if (legacyBlob) {
    return {
      trackedStocks: legacyBlob.trackedStocks,
      source: legacyBlob.source,
      lastSyncedAt: legacyBlob.lastSyncedAt,
      portfolioIds: [],
      records: [],
    }
  }

  return null
}

function isLocalTrackedStocksPrimary() {
  return (
    String(process.env.STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS || '')
      .trim()
      .toLowerCase() === 'local'
  )
}

async function loadTrackedStocksFromLocalPrimary({ portfolioIds, logger = console } = {}) {
  // an EXPLICIT list (even empty) is the caller's registry authority (HPI §2.2 v13, Codex
  // R12 on #1125); only an absent list defaults to the owner portfolio
  const targetPortfolioIds =
    portfolioIds === undefined ? [OWNER_PORTFOLIO_ID] : dedupePortfolioIds(portfolioIds)
  const records = []

  for (const portfolioId of targetPortfolioIds) {
    const snapshot = await readTrackedStocksSnapshotState(portfolioId, { logger })
    if (snapshot?.record) records.push(snapshot.record)
  }

  if (records.length === 0) return null

  return {
    ...mergeTrackedStocksRecords(records),
    source: 'local-live-sync',
    records,
    activePortfolioIds: targetPortfolioIds,
  }
}

/**
 * @param {object} [options]
 * @param {string[] | null} [options.portfolioIds] the caller's AUTHORITATIVE active
 *   registry (HPI §2.2 v13, Codex R12 on #1125): when given, this function does NOT
 *   read the registry itself — every pid-scoped acquisition (local primary, pid blobs,
 *   snapshot fallback) is driven by exactly these ids, so a second, non-strict registry
 *   read cannot decide which portfolios were fetched
 * @param {boolean} [options.allowSeedDataFallback] `false` for callers that must never
 *   price a hard-coded universe (the close collector): with no live source at all this
 *   throws `TRACKED_SOURCE_UNAVAILABLE` instead of returning `seedData-fallback`
 */
export async function loadTrackedStocksWithFallback({
  token = getBlobToken(),
  listImpl = blobList,
  fetchImpl = fetch,
  origin,
  logger = console,
  portfolioIds = null,
  allowSeedDataFallback = true,
  // forwarded to the primary-aware tracked-stocks store on the strict path (backend
  // transports / policy override for tests); never to the snapshots store
  trackedStoreOptions = {},
} = {}) {
  const authoritative = Array.isArray(portfolioIds)
    ? dedupePortfolioIds(portfolioIds)
    : localOnly()
      ? await loadActivePortfolioIds({ token: '' })
      : null
  if (authoritative) {
    // STRICT path (Codex R14): per-pid acquisition with receipts; nothing is enumerated,
    // nothing is dropped silently, and a partial answer is refused
    const legacyOptions = { token, listImpl, fetchImpl, origin, logger }
    // the label follows the EFFECTIVE primary (env merged with a partial override), the same
    // policy the store reads with (Codex R18: a `{ shadowRead: false }` override used to fall
    // back to Vercel while the label still said the env primary)
    const effectivePrimary = getTrackedStocksStorageMode(
      trackedStoreOptions?.storagePolicyOverride ?? null
    ).primary
    const sourceLabel = effectivePrimary === 'local' ? 'local-live-sync' : 'live-sync'
    // ONE acquisition for every primary (local / GCS / Vercel): exact key via the store
    const acquired = await acquireTrackedStocksForPortfolios({
      portfolioIds: authoritative,
      token,
      listImpl,
      fetchImpl,
      origin,
      logger,
      sourceLabel,
      trackedStoreOptions,
    })
    return finishStrictAcquisition(acquired, {
      portfolioIds: authoritative,
      sourceLabel,
      legacyOptions,
      allowSeedDataFallback,
      logger,
    })
  }
  if (isLocalTrackedStocksPrimary()) {
    const localResult = await loadTrackedStocksFromLocalPrimary({ logger })
    if (localResult) return localResult
  }

  const activePortfolioIds = await loadActivePortfolioIds({
    token,
    listImpl,
    fetchImpl,
    origin,
  })
  const pidRecords = await readPidScopedTrackedStocksBlobs({
    token,
    listImpl,
    fetchImpl,
    origin,
    logger,
  })

  if (pidRecords.length > 0) {
    const liveSyncPortfolioIds = new Set(pidRecords.map((record) => record.portfolioId))
    const missingPortfolioIds = activePortfolioIds.filter(
      (portfolioId) => !liveSyncPortfolioIds.has(portfolioId)
    )
    const snapshotRecords =
      missingPortfolioIds.length > 0
        ? await readTrackedStocksFromSnapshots({
            portfolioIds: missingPortfolioIds,
            token,
            listImpl,
            fetchImpl,
            origin,
            logger,
          })
        : []
    const records = [...pidRecords, ...snapshotRecords]

    return {
      ...mergeTrackedStocksRecords(records),
      source: snapshotRecords.length > 0 ? 'snapshot-derived' : 'live-sync',
      records,
      // The registry's CURRENT portfolios — `records` includes every pid-scoped
      // blob ever written (dead/test portfolios too), so per-portfolio consumers
      // (chips focus) must filter on this, not on records' pids.
      activePortfolioIds,
    }
  }

  const legacyBlob = await readLegacyTrackedStocksBlob({
    token,
    listImpl,
    fetchImpl,
    origin,
    logger,
  })
  if (legacyBlob) {
    return {
      trackedStocks: legacyBlob.trackedStocks,
      source: legacyBlob.source,
      lastSyncedAt: legacyBlob.lastSyncedAt,
      portfolioIds: [],
      records: [],
    }
  }

  const snapshotRecords = await readTrackedStocksFromSnapshots({
    portfolioIds: activePortfolioIds,
    token,
    listImpl,
    fetchImpl,
    origin,
    logger,
  })
  if (snapshotRecords.length > 0) {
    return {
      ...mergeTrackedStocksRecords(snapshotRecords),
      source: 'snapshot-derived',
      records: snapshotRecords,
    }
  }

  if (!allowSeedDataFallback) {
    const error = new Error(
      '[tracked-stocks] no live tracked-stocks source (pid blobs, legacy blob and snapshots all absent); the seedData fallback is not allowed for this caller'
    )
    // @ts-ignore
    error.code = 'TRACKED_SOURCE_UNAVAILABLE'
    throw error
  }
  const trackedStocks = getFallbackTrackedStocks()
  logger.warn('[tracked-stocks] using fallback tracked stocks from seedData')
  return {
    trackedStocks,
    source: 'seedData-fallback',
    lastSyncedAt: null,
    portfolioIds: [],
    records: [],
  }
}

export function buildTrackedStocksSnapshot({
  portfolioId,
  stocks = [],
  now = new Date(),
  source = 'live-sync',
} = {}) {
  const lastSyncedAt = new Date(now).toISOString()
  const normalizedStocks = dedupeTrackedStocks(stocks)

  return {
    schemaVersion: TRACKED_STOCKS_SCHEMA_VERSION,
    portfolioId: assertPortfolioId(portfolioId),
    source,
    count: normalizedStocks.length,
    lastSyncedAt,
    updatedAt: lastSyncedAt,
    stocks: normalizedStocks,
  }
}

export async function writeTrackedStocksSnapshot(
  portfolioId,
  snapshot,
  { ifMatch = null, expectedVersionToken = null, ...storeOptions } = {}
) {
  await writeTrackedStocksIfVersion(
    portfolioId,
    snapshot,
    expectedVersionToken ?? ifMatch ?? null,
    storeOptions
  )
  return snapshot
}
