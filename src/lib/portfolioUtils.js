import {
  ACTIVE_PORTFOLIO_KEY,
  APPLIED_TRADE_PATCHES_KEY,
  BACKUP_GLOBAL_KEY_SET,
  CURRENT_SCHEMA_VERSION,
  DEFAULT_PORTFOLIO_NOTES,
  LEGACY_STORAGE_KEYS,
  GLOBAL_SYNC_KEY_SET,
  OWNER_PORTFOLIO_ID,
  PORTFOLIO_ALIAS_TO_SUFFIX,
  PORTFOLIOS_KEY,
  PORTFOLIO_STORAGE_FIELDS,
  PORTFOLIO_SUFFIX_TO_FIELD,
  OVERVIEW_VIEW_MODE,
  PORTFOLIO_VIEW_MODE,
  SCHEMA_VERSION_KEY,
  TRADE_BACKFILL_PATCHES,
  VIEW_MODE_KEY,
} from '../constants.js'
import {
  INIT_ANALYSIS_HISTORY_DEMOINSIDER,
  INIT_DAILY_REPORT_DEMOINSIDER,
  INIT_HOLDINGS_DEMOINSIDER,
  INIT_TARGETS_DEMOINSIDER,
} from '../seedDataDemoinsider.js'
import { applyTradeEntryToHoldings, buildHoldingPriceHints, normalizeHoldings } from './holdings.js'
import { getPersistedMarketQuotes } from './market.js'
import { normalizeTradingDayKey, todayStorageDate } from './datetime.js'
import { toNullableNumber } from './numericUtils.js'
import { normalizeTradeAction } from './tradeParseUtils.js'
import { normalizeWatchlist } from './watchlistUtils.js'
import { broadcastWatchlistSync } from './watchlistSync.js'
import {
  isHostSyncedPortfolio,
  mergeAndSaveMeLists,
  readStorageJsonWithBackup,
} from './portfolioListsLocal.js'
import { stripLegacySampleWatchlist } from './portfolioListsMerge.js'
import { broadcastPortfolioFieldSync } from './portfolioRealtimeSync.js'
import {
  ENCRYPTED_KEY_SUFFIX,
  readPortfolioFieldWithMigration,
  isReadableDailyReportStorageValue,
} from './localStorageCrypto.js'
import {
  clearLocalStorageWriteFailure,
  isQuotaExceededError,
  reportLocalStorageWriteFailure,
} from './localStorageQuotaNotice.js'
import { pruneExpiredNewsEvents, readProtectedNewsRefsFromStorage } from './newsEventRetention.js'
import { projectStoredPortfolioTargetDates, validationError } from './portfolioReadings.js'
import {
  hasStoredHoldingsKey,
  markHoldingsSyncDirty,
  normalizeHoldingsSyncMeta,
  saveVersionedHoldings,
  stableHashHoldingsForCloudSync,
} from './holdingsSync.js'

export {
  projectHydratedDossierConflicts,
  readFieldOutcome,
  loadPortfolioSnapshotReadings,
} from './portfolioReadings.js'

export const SEED_FALLBACK_FLAG = '__seedFallback'

export function createDefaultPortfolios() {
  return [{ id: OWNER_PORTFOLIO_ID, name: '我', isOwner: true, createdAt: todayStorageDate() }]
}

export function clonePortfolioNotes() {
  return { ...DEFAULT_PORTFOLIO_NOTES }
}

export function formatPortfolioNotesContext(notes) {
  const normalized =
    notes && typeof notes === 'object'
      ? { ...DEFAULT_PORTFOLIO_NOTES, ...notes }
      : DEFAULT_PORTFOLIO_NOTES
  const lines = [
    normalized.riskProfile ? `風險屬性：${normalized.riskProfile}` : null,
    normalized.preferences ? `操作偏好：${normalized.preferences}` : null,
    normalized.customNotes ? `自訂備註：${normalized.customNotes}` : null,
  ].filter(Boolean)
  return lines.length > 0 ? `個人備註：\n${lines.join('\n')}` : '個人備註：無'
}

export function normalizePortfolios(value) {
  const source = Array.isArray(value) ? value : []
  const normalized = []
  const seen = new Set()

  for (const item of source) {
    if (!item || typeof item.id !== 'string' || typeof item.name !== 'string' || seen.has(item.id))
      continue
    seen.add(item.id)
    normalized.push({
      id: item.id,
      name: item.name,
      ...(item.trackedStocksLocalOnly === true ? { trackedStocksLocalOnly: true } : {}),
      isOwner: item.id === OWNER_PORTFOLIO_ID ? true : Boolean(item.isOwner),
      createdAt: item.createdAt || todayStorageDate(),
    })
  }

  if (!seen.has(OWNER_PORTFOLIO_ID)) {
    normalized.unshift(...createDefaultPortfolios())
  }

  return normalized.length > 0 ? normalized : createDefaultPortfolios()
}

export function pfKey(pid, suffix) {
  return `pf-${pid}-${suffix}`
}

export function markSeedFallbackHoldings(rows) {
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    ...row,
    [SEED_FALLBACK_FLAG]: true,
  }))
}

export function isSeedFallbackHoldings(rows) {
  if (rows?.[SEED_FALLBACK_FLAG] === true) return true
  if (!Array.isArray(rows) || rows.length === 0) return false
  return rows.every((row) => row?.[SEED_FALLBACK_FLAG] === true)
}

let cachedBuiltInHoldingsFingerprint = null
function getBuiltInHoldingsFingerprint() {
  if (cachedBuiltInHoldingsFingerprint == null) {
    const builtIn = getPortfolioFallback(OWNER_PORTFOLIO_ID, 'holdings-v2')
    cachedBuiltInHoldingsFingerprint = stableHashHoldingsForCloudSync(
      normalizeHoldings(builtIn, {})
    )
  }
  return cachedBuiltInHoldingsFingerprint
}

/**
 * Returns true when `holdings` for the owner portfolio matches the built-in seed list
 * verbatim and has not yet been reconciled against a non-empty or confirmed-empty cloud copy.
 */
export function isUnverifiedBuiltInHoldings(portfolioId, holdings, syncMeta = null) {
  if (portfolioId !== OWNER_PORTFOLIO_ID) return false
  if (!Array.isArray(holdings) || holdings.length === 0) return false
  const meta = normalizeHoldingsSyncMeta(syncMeta)
  if (meta) {
    if (!meta.conflict && (meta.baseVersion != null || !meta.dirty)) return false
    if (meta.conflict?.kind === 'concurrent' || meta.conflict?.kind === 'shrink') return false
    if (meta.baseFingerprint === '[]' || meta.conflict?.cloudFingerprint === '[]') return false
  }
  return stableHashHoldingsForCloudSync(holdings) === getBuiltInHoldingsFingerprint()
}

export function getPortfolioFallback(pid, suffix, { tagSeedFallback = false } = {}) {
  const field = PORTFOLIO_SUFFIX_TO_FIELD[suffix]
  if (!field) return null
  const fallback = (pid === OWNER_PORTFOLIO_ID ? field.ownerFallback : field.emptyFallback)()
  if (tagSeedFallback && pid === OWNER_PORTFOLIO_ID && suffix === 'holdings-v2') {
    return markSeedFallbackHoldings(fallback)
  }
  return fallback
}

export async function load(key, fallback) {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : fallback
  } catch (err) {
    console.warn(`localStorage load error for key "${key}":`, err)
    return fallback
  }
}

function writeLocalStorageValue(key, data) {
  try {
    localStorage.setItem(key, JSON.stringify(data))
    clearLocalStorageWriteFailure(key)
    return { ok: true, error: null }
  } catch (err) {
    console.warn(`localStorage save error for key "${key}":`, err)
    return { ok: false, error: err }
  }
}

function saveLocalStorageValue(key, data) {
  const result = writeLocalStorageValue(key, data)
  if (!result.ok) {
    reportLocalStorageWriteFailure({ key, error: result.error })
  }
  return result.ok
}

function prunePortfolioNewsEventsIfSafe(pid, events) {
  if (!Array.isArray(events) || events.length === 0) {
    return { events, prunedCount: 0 }
  }
  const refs = readProtectedNewsRefsFromStorage(
    pid,
    typeof localStorage === 'undefined' ? null : localStorage
  )
  if (!refs.ok) {
    return { events, prunedCount: 0 }
  }
  return pruneExpiredNewsEvents(events, {
    todayKey: todayStorageDate(),
    protectedKeys: refs.keys,
    protectedIds: refs.ids,
  })
}

function tryRecoverQuotaByPruningNews(pid) {
  const newsKey = pfKey(pid, PORTFOLIO_ALIAS_TO_SUFFIX.newsEvents)
  try {
    const raw = localStorage.getItem(newsKey)
    if (!raw) return false
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed) || parsed.length === 0) return false
    const { events: pruned, prunedCount } = prunePortfolioNewsEventsIfSafe(pid, parsed)
    if (prunedCount <= 0) return false
    return writeLocalStorageValue(newsKey, pruned).ok
  } catch {
    return false
  }
}

export async function save(key, data) {
  saveLocalStorageValue(key, data)
}

export async function loadAppliedTradePatches() {
  return load(APPLIED_TRADE_PATCHES_KEY, [])
}

export async function saveAppliedTradePatches(ids) {
  return save(APPLIED_TRADE_PATCHES_KEY, Array.from(new Set(ids || [])))
}

export async function applyTradeBackfillPatchesIfNeeded({
  fetchImpl = globalThis.fetch,
  canCommit,
} = {}) {
  const applied = new Set(await loadAppliedTradePatches())
  let changed = 0

  for (const patch of TRADE_BACKFILL_PATCHES) {
    if (applied.has(patch.id)) continue
    // A new device has no holdings of its own to correct; the sample rows must never be saved as its own.
    if (patch.portfolioId === OWNER_PORTFOLIO_ID && !hasStoredHoldingsKey(patch.portfolioId)) {
      applied.add(patch.id)
      continue
    }

    const tradeLog = await loadPortfolioData(
      patch.portfolioId,
      PORTFOLIO_ALIAS_TO_SUFFIX.tradeLog,
      []
    )
    if ((tradeLog || []).some((item) => item?.patchId === patch.id)) {
      applied.add(patch.id)
      continue
    }

    const holdings = await loadPortfolioData(
      patch.portfolioId,
      PORTFOLIO_ALIAS_TO_SUFFIX.holdings,
      getPortfolioFallback(patch.portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.holdings)
    )
    const existing = (holdings || []).find((item) => item.code === patch.entry.code)
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    const currentQty = Number(existing?.qty) || 0
    const shouldAdjustHoldings =
      patch.expectedQtyAfter == null || currentQty > patch.expectedQtyAfter

    const nextHoldings = shouldAdjustHoldings
      ? applyTradeEntryToHoldings(holdings, patch.entry, getPersistedMarketQuotes())
      : holdings
    const nextTradeLog = [patch.entry, ...(tradeLog || [])]

    await savePortfolioData(patch.portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.tradeLog, nextTradeLog)
    if (patch.portfolioId === OWNER_PORTFOLIO_ID) {
      markHoldingsSyncDirty(patch.portfolioId, nextHoldings)
    }
    await savePortfolioData(patch.portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.holdings, nextHoldings)

    if (patch.portfolioId === OWNER_PORTFOLIO_ID && typeof fetchImpl === 'function') {
      await saveVersionedHoldings({
        portfolioId: patch.portfolioId,
        holdings: nextHoldings,
        fetchImpl,
        canCommit,
      })
    }

    applied.add(patch.id)
    changed += 1
  }

  if (applied.size > 0) {
    await saveAppliedTradePatches(Array.from(applied))
  }

  return changed
}

export function sanitizePortfolioField(suffix, data) {
  if (suffix === 'holdings-v2') {
    return normalizeHoldings(data, getPersistedMarketQuotes())
  }
  if (suffix === 'watchlist-v1') {
    return normalizeWatchlist(data)
  }
  return projectStoredPortfolioTargetDates(suffix, data)
}

export const readSyncAt = (key) => {
  try {
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    return Number(localStorage.getItem(key) || 0)
  } catch {
    return 0
  }
}

export const writeSyncAt = (key, value) => {
  try {
    localStorage.setItem(key, String(value))
  } catch {
    // best-effort local sync timestamp
  }
}

export function savePortfolioDataSync(pid, suffix, data) {
  // B9: sanitize BEFORE merge, and never re-sanitize after merge so local and host stay identical.
  let sanitized = sanitizePortfolioField(suffix, data)
  if (suffix === PORTFOLIO_ALIAS_TO_SUFFIX.newsEvents && Array.isArray(sanitized)) {
    sanitized = prunePortfolioNewsEventsIfSafe(pid, sanitized).events
  }
  const storageKey = pfKey(pid, suffix)
  const encryptedSidecarKey = getEncryptedSidecarKeyForPortfolioStorageKey(storageKey)

  // B1: ONLY owner (`me`) watchlist/tradeLog go through the merge entry.
  // Other portfolios keep full-overwrite semantics so deletes and renames persist.
  let savedValue = sanitized
  let plaintextWritten = false
  if (
    isHostSyncedPortfolio(pid) &&
    (suffix === PORTFOLIO_ALIAS_TO_SUFFIX.watchlist ||
      suffix === PORTFOLIO_ALIAS_TO_SUFFIX.tradeLog)
  ) {
    const field = suffix === PORTFOLIO_ALIAS_TO_SUFFIX.watchlist ? 'watchlist' : 'tradeLog'
    const res = mergeAndSaveMeLists({ [field]: sanitized })
    savedValue = res.lists[field]
    plaintextWritten = res.written
  } else {
    // Plaintext writers must invalidate encrypted-first sidecars in the same
    // synchronous transaction, but only after the new value was written.
    // Otherwise the following read/migration sees the old sidecar as authoritative
    // and discards the newly written plaintext value.
    let writeResult = writeLocalStorageValue(storageKey, sanitized)
    if (
      !writeResult.ok &&
      isQuotaExceededError(writeResult.error) &&
      suffix !== PORTFOLIO_ALIAS_TO_SUFFIX.newsEvents
    ) {
      if (tryRecoverQuotaByPruningNews(pid)) {
        writeResult = writeLocalStorageValue(storageKey, sanitized)
      }
    }
    if (!writeResult.ok) {
      reportLocalStorageWriteFailure({ key: storageKey, error: writeResult.error })
    }
    plaintextWritten = writeResult.ok
  }

  if (!plaintextWritten) {
    return { saved: false, value: savedValue }
  }

  if (encryptedSidecarKey) {
    try {
      localStorage.removeItem(encryptedSidecarKey)
    } catch (err) {
      console.warn(`localStorage remove error for key "${encryptedSidecarKey}":`, err)
    }
  }

  if (suffix === PORTFOLIO_ALIAS_TO_SUFFIX.watchlist) {
    broadcastWatchlistSync({ portfolioId: pid, watchlist: savedValue })
  }
  broadcastPortfolioFieldSync({ portfolioId: pid, suffix, value: savedValue })

  return { saved: true, value: savedValue }
}

export async function savePortfolioData(pid, suffix, data) {
  return savePortfolioDataSync(pid, suffix, data).value
}

export async function loadPortfolioData(pid, suffix, fallback) {
  const storageKey = pfKey(pid, suffix)
  const isMeWatchlist = isHostSyncedPortfolio(pid) && suffix === PORTFOLIO_ALIAS_TO_SUFFIX.watchlist
  const isMeTradeLog = isHostSyncedPortfolio(pid) && suffix === PORTFOLIO_ALIAS_TO_SUFFIX.tradeLog

  if (isMeWatchlist || isMeTradeLog) {
    // Preserve unreadable raw JSON before falling back (Test #12).
    readStorageJsonWithBackup(storageKey, [])
  }

  const loaded = await readPortfolioFieldWithMigration({
    plainKey: storageKey,
    userIdentity: pid,
  })
  const raw =
    loaded.status === 'decrypted' || loaded.status === 'plaintext'
      ? loaded.value
      : await load(storageKey, fallback)
  const sanitized = sanitizePortfolioField(suffix, raw)
  return isMeWatchlist ? stripLegacySampleWatchlist(sanitized) : sanitized
}

export async function loadForPortfolio(pid, suffix) {
  return loadPortfolioData(
    pid,
    suffix,
    getPortfolioFallback(pid, suffix, { tagSeedFallback: true })
  )
}

export function readStorageValue(key) {
  return parseStorageValue(localStorage.getItem(key))
}

function parseStorageValue(raw) {
  if (raw == null) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

export function collectPortfolioBackupStorage({ canonicalize = true, rawStorage = null } = {}) {
  const storage = {}
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (!key || !key.startsWith('pf-')) continue
    if (GLOBAL_SYNC_KEY_SET.has(key)) continue
    if (
      !BACKUP_GLOBAL_KEY_SET.has(key) &&
      !PORTFOLIO_STORAGE_FIELDS.some(
        (item) =>
          key.endsWith(`-${item.suffix}`) ||
          (item.encrypted === true && key.endsWith(`-${item.suffix}${ENCRYPTED_KEY_SUFFIX}`))
      )
    )
      continue
    const raw = localStorage.getItem(key)
    storage[key] = parseStorageValue(raw)
    if (rawStorage) rawStorage[key] = raw
  }
  return canonicalize ? canonicalizeEncryptedPortfolioStorage(storage) : storage
}

// Export reads a captured map, including inactive portfolios. Keep unverified
// ciphertext outside restore authority so it cannot mask the readable fallback.
export async function collectPortfolioBackupStorageForExport() {
  const raw = {}
  const storage = collectPortfolioBackupStorage({ canonicalize: false, rawStorage: raw })
  const captured = { getItem: (key) => raw[key] ?? null }
  const unverifiedEncryptedSidecars = {}
  const warnings = []
  const policies = [
    { field: 'dailyReport', isReadable: isReadableDailyReportStorageValue },
    {
      field: 'analysisHistory',
      isReadable: (value) => validationError('analysisHistory', value) === null,
    },
    {
      field: 'portfolioNotes',
      isReadable: (value) => validationError('portfolioNotes', value) === null,
    },
  ]
  for (const key of Object.keys(storage)) {
    const policy = policies.find(({ field }) =>
      key.endsWith(`-${PORTFOLIO_ALIAS_TO_SUFFIX[field]}${ENCRYPTED_KEY_SUFFIX}`)
    )
    if (!policy) continue
    const suffix = `-${PORTFOLIO_ALIAS_TO_SUFFIX[policy.field]}${ENCRYPTED_KEY_SUFFIX}`
    const plainKey = key.slice(0, -ENCRYPTED_KEY_SUFFIX.length)
    if (raw[plainKey] == null) continue
    const portfolioId = key.slice(3, -suffix.length)
    const read = await readPortfolioFieldWithMigration({
      storage: captured,
      plainKey,
      userIdentity: portfolioId,
      isReadable: policy.isReadable,
      migratePlaintext: false,
      includeReadMetadata: true,
    })
    if (read.status !== 'plaintext') continue
    const reason = read.encryptedStatus || read.status
    unverifiedEncryptedSidecars[key] = { raw: captured.getItem(key), reason }
    warnings.push({ portfolioId, field: policy.field, reason, fallbackMayBeOlder: true })
    delete storage[key]
  }
  return {
    storage: canonicalizeEncryptedPortfolioStorage(storage),
    unverifiedEncryptedSidecars,
    warnings,
  }
}

export function getEncryptedSidecarKeyForPortfolioStorageKey(key) {
  if (typeof key !== 'string') return null
  const field = PORTFOLIO_STORAGE_FIELDS.find(
    (item) => item.encrypted === true && key.endsWith(`-${item.suffix}`)
  )
  return field ? `${key}${ENCRYPTED_KEY_SUFFIX}` : null
}

export function getPlaintextKeyForEncryptedPortfolioStorageKey(key) {
  if (typeof key !== 'string' || !key.endsWith(ENCRYPTED_KEY_SUFFIX)) return null
  const plainKey = key.slice(0, -ENCRYPTED_KEY_SUFFIX.length)
  return getEncryptedSidecarKeyForPortfolioStorageKey(plainKey) === key ? plainKey : null
}

export function canonicalizeEncryptedPortfolioStorage(storage) {
  const canonical = { ...(storage || {}) }
  for (const key of Object.keys(canonical)) {
    const plainKey = getPlaintextKeyForEncryptedPortfolioStorageKey(key)
    if (plainKey) delete canonical[plainKey]
  }
  return canonical
}

export function normalizeImportedStorageKey(rawKey) {
  if (GLOBAL_SYNC_KEY_SET.has(rawKey)) return null
  if (BACKUP_GLOBAL_KEY_SET.has(rawKey)) return rawKey
  if (PORTFOLIO_ALIAS_TO_SUFFIX[rawKey])
    return pfKey(OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX[rawKey])

  const legacyField = PORTFOLIO_STORAGE_FIELDS.find(
    (item) => item.hasLegacy !== false && `pf-${item.suffix}` === rawKey
  )
  if (legacyField) return pfKey(OWNER_PORTFOLIO_ID, legacyField.suffix)

  if (
    rawKey.startsWith('pf-') &&
    PORTFOLIO_STORAGE_FIELDS.some(
      (item) =>
        rawKey.endsWith(`-${item.suffix}`) ||
        (item.encrypted === true && rawKey.endsWith(`-${item.suffix}${ENCRYPTED_KEY_SUFFIX}`))
    )
  ) {
    return rawKey
  }

  return null
}

export function normalizeBackupStorage(payload) {
  if (!payload) return null

  if (Array.isArray(payload)) {
    const looksLikeHistory = payload.every(
      (item) => item && typeof item === 'object' && (item.id != null || item.date || item.aiInsight)
    )
    return looksLikeHistory ? { [pfKey(OWNER_PORTFOLIO_ID, 'analysis-history-v1')]: payload } : null
  }

  if (typeof payload !== 'object') return null

  if (payload.storage && typeof payload.storage === 'object' && !Array.isArray(payload.storage)) {
    return normalizeBackupStorage(payload.storage)
  }

  const mapEntries = (source) => {
    const mapped = {}
    for (const [rawKey, value] of Object.entries(source || {})) {
      const key = normalizeImportedStorageKey(rawKey)
      if (!key) continue
      const targetSuffix = ['targets-v1', 'holding-dossiers-v1'].find((suffix) =>
        key.endsWith(`-${suffix}`)
      )
      mapped[key] = targetSuffix ? projectStoredPortfolioTargetDates(targetSuffix, value) : value
    }
    return canonicalizeEncryptedPortfolioStorage(mapped)
  }

  if (payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)) {
    const mapped = mapEntries(payload.data)
    if (Object.keys(mapped).length > 0) return mapped
  }

  const directMapped = mapEntries(payload)
  if (Object.keys(directMapped).length > 0) return directMapped

  const looksLikeBrain =
    Array.isArray(payload.rules) ||
    Array.isArray(payload.candidateRules) ||
    Array.isArray(payload.lessons) ||
    Array.isArray(payload.commonMistakes) ||
    Array.isArray(payload.coachLessons) ||
    payload.checklists ||
    payload.stats ||
    payload.evolution
  if (looksLikeBrain) return { [pfKey(OWNER_PORTFOLIO_ID, 'brain-v1')]: payload }

  const looksLikeDailyReport =
    payload.totalTodayPnl != null ||
    Array.isArray(payload.changes) ||
    typeof payload.aiInsight === 'string'
  if (looksLikeDailyReport) {
    return {
      [pfKey(OWNER_PORTFOLIO_ID, 'daily-report-v1')]: payload,
      [pfKey(OWNER_PORTFOLIO_ID, 'analysis-history-v1')]: [payload],
    }
  }

  return null
}

export function extractPortfolioIdsFromStorage(storage) {
  const ids = new Set([OWNER_PORTFOLIO_ID])
  for (const key of Object.keys(storage || {})) {
    for (const field of PORTFOLIO_STORAGE_FIELDS) {
      const suffix = `-${field.suffix}`
      if (!key.startsWith('pf-') || !key.endsWith(suffix)) continue
      const pid = key.slice(3, -suffix.length)
      if (pid) ids.add(pid)
      break
    }
  }
  return Array.from(ids)
}

export function buildPortfoliosFromStorage(storage) {
  const existing = normalizePortfolios(storage?.[PORTFOLIOS_KEY])
  const byId = new Map(existing.map((item) => [item.id, item]))
  const ids = extractPortfolioIdsFromStorage(storage)

  return ids.map(
    (id) =>
      byId.get(id) || {
        id,
        name: id === OWNER_PORTFOLIO_ID ? '我' : id,
        isOwner: id === OWNER_PORTFOLIO_ID,
        createdAt: todayStorageDate(),
      }
  )
}

export function downloadJson(filename, payload) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

export async function migrateLegacyPortfolioStorageIfNeeded() {
  const currentVersion = await load(SCHEMA_VERSION_KEY, null)
  const hasLegacyData = LEGACY_STORAGE_KEYS.some((key) => localStorage.getItem(key) != null)
  if (currentVersion === CURRENT_SCHEMA_VERSION || !hasLegacyData) return false

  await save(PORTFOLIOS_KEY, createDefaultPortfolios())
  await save(ACTIVE_PORTFOLIO_KEY, OWNER_PORTFOLIO_ID)
  await save(VIEW_MODE_KEY, PORTFOLIO_VIEW_MODE)

  for (const field of PORTFOLIO_STORAGE_FIELDS) {
    if (field.hasLegacy === false) continue
    const legacyKey = `pf-${field.suffix}`
    const raw = localStorage.getItem(legacyKey)
    if (raw == null) continue
    await savePortfolioData(OWNER_PORTFOLIO_ID, field.suffix, readStorageValue(legacyKey))
    localStorage.removeItem(legacyKey)
  }

  const migratedEvents = await loadPortfolioData(OWNER_PORTFOLIO_ID, 'news-events-v1', [])
  if (Array.isArray(migratedEvents) && migratedEvents.length > 0) {
    await savePortfolioData(
      OWNER_PORTFOLIO_ID,
      'news-events-v1',
      migratedEvents.map((event) => ({
        ...event,
        status: event.status === 'past' ? 'closed' : event.status,
        ...(event.status === 'past'
          ? {
              eventDate: event.date,
              trackingStart: event.reviewDate || event.date,
              exitDate: event.reviewDate || null,
              priceAtEvent: null,
              priceAtExit: null,
              priceHistory: [],
            }
          : {}),
      }))
    )
  }

  await save(SCHEMA_VERSION_KEY, CURRENT_SCHEMA_VERSION)
  return true
}

function normalizeStoredHoldingCode(value) {
  return String(value?.code || value?.ticker || '')
    .trim()
    .toUpperCase()
}

function normalizeReplayTradeTime(value) {
  const match = String(value || '')
    .trim()
    .match(/^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/)
  if (!match) return null
  return `${match[1]}:${match[2]}:${match[3] || '00'}`
}

/**
 * Find a candidate legacy cost only when the persisted log can reconstruct the held position from
 * an empty opening balance. This is deliberately stricter than the normal trade parser: every row
 * for the code must match the app-generated scalar shape (id derived from its canonical loggedAt,
 * QA array, canonical action and explicit trade date/time), replay must never oversell, and its
 * terminal quantity must equal the persisted row.
 *
 * Even that does not prove history completeness: localStorage could have lost a quantity-neutral
 * buy/sell pair that changes weighted cost. The caller therefore uses this result as evidence for
 * an integrity issue and a human-review candidate, never as authoritative cost.
 */
function recoverHoldingCostFromTradeLog(holding, tradeLog) {
  const code = normalizeStoredHoldingCode(holding)
  const persistedQty = toNullableNumber(holding?.qty)
  const persistedCost = toNullableNumber(holding?.cost)
  if (!code || !Number.isSafeInteger(persistedQty) || persistedQty <= 0 || persistedCost !== 0) {
    return null
  }

  const relevant = (Array.isArray(tradeLog) ? tradeLog : []).filter(
    (entry) => normalizeStoredHoldingCode(entry) === code
  )
  if (relevant.length === 0) return null

  const seenIds = new Set()
  const normalizedTrades = []
  for (let inputIndex = 0; inputIndex < relevant.length; inputIndex += 1) {
    const entry = relevant[inputIndex]
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null

    const id = toNullableNumber(entry.id)
    const loggedAt = typeof entry.loggedAt === 'string' ? entry.loggedAt.trim() : ''
    const loggedAtDate = loggedAt ? new Date(loggedAt) : null
    const loggedAtMs = loggedAtDate?.getTime() ?? NaN
    const day = normalizeTradingDayKey(entry.date)
    const time = normalizeReplayTradeTime(entry.time)
    const rawAction = typeof entry.action === 'string' ? entry.action.trim() : ''
    const action = normalizeTradeAction(rawAction)
    const qty = toNullableNumber(entry.qty)
    const price = toNullableNumber(entry.price)
    const fee = entry.fee == null ? 0 : toNullableNumber(entry.fee)
    const tax = entry.tax == null ? 0 : toNullableNumber(entry.tax)

    if (
      typeof entry.id !== 'number' ||
      !Number.isSafeInteger(id) ||
      id < 0 ||
      seenIds.has(id) ||
      !Number.isFinite(loggedAtMs) ||
      loggedAtDate?.toISOString() !== loggedAt ||
      !String(id).startsWith(String(loggedAtMs)) ||
      !/^\d+$/.test(String(id).slice(String(loggedAtMs).length)) ||
      typeof entry.code !== 'string' ||
      entry.code.trim().toUpperCase() !== code ||
      typeof entry.name !== 'string' ||
      !Array.isArray(entry.qa) ||
      !entry.qa.every(
        (item) =>
          item &&
          typeof item === 'object' &&
          !Array.isArray(item) &&
          typeof item.q === 'string' &&
          typeof item.a === 'string'
      ) ||
      !day ||
      typeof entry.date !== 'string' ||
      entry.date.trim() !== day.replace(/-/g, '/') ||
      !time ||
      typeof entry.time !== 'string' ||
      rawAction !== action ||
      (action !== '買進' && action !== '賣出') ||
      typeof entry.qty !== 'number' ||
      !Number.isSafeInteger(qty) ||
      qty <= 0 ||
      typeof entry.price !== 'number' ||
      price == null ||
      price <= 0 ||
      (entry.fee != null && typeof entry.fee !== 'number') ||
      fee == null ||
      fee < 0 ||
      (entry.tax != null && typeof entry.tax !== 'number') ||
      tax == null ||
      tax < 0 ||
      (entry.amount != null && typeof entry.amount !== 'number')
    ) {
      return null
    }

    seenIds.add(id)
    normalizedTrades.push({
      ...entry,
      id,
      action,
      code,
      qty,
      price,
      fee,
      tax,
      replayDay: day,
      replayTime: time,
      replayLoggedAtMs: loggedAtMs,
      inputIndex,
    })
  }

  normalizedTrades.sort(
    (left, right) =>
      left.replayDay.localeCompare(right.replayDay) ||
      left.replayTime.localeCompare(right.replayTime) ||
      left.replayLoggedAtMs - right.replayLoggedAtMs ||
      left.id - right.id ||
      left.inputIndex - right.inputIndex
  )

  let runningQty = 0
  let replayed = []
  for (const trade of normalizedTrades) {
    if (trade.action === '賣出') {
      if (trade.qty > runningQty) return null
      runningQty -= trade.qty
    } else {
      runningQty += trade.qty
    }
    replayed = applyTradeEntryToHoldings(replayed, trade)
  }

  if (runningQty !== persistedQty) return null
  const replayedHolding = replayed.find((row) => normalizeStoredHoldingCode(row) === code)
  const recoveredCost = toNullableNumber(replayedHolding?.cost)
  return recoveredCost != null && recoveredCost > 0 ? recoveredCost : null
}

export async function repairPersistedHoldingsIfNeeded() {
  const storage = collectPortfolioBackupStorage()
  const portfolios = buildPortfoliosFromStorage(storage)
  const quotes = getPersistedMarketQuotes()
  let repaired = 0

  for (const portfolio of portfolios) {
    const key = pfKey(portfolio.id, 'holdings-v2')
    const raw = readStorageValue(key)
    if (raw === undefined) continue
    // Failed structure/seed reads must reach the reader unchanged. Boot repair
    // cannot turn them into persisted empty/fallback rows before a user decision.
    if (
      !Array.isArray(raw) ||
      raw.some((row) => row === null || typeof row !== 'object' || Array.isArray(row)) ||
      raw?.[SEED_FALLBACK_FLAG] === true ||
      (Array.isArray(raw) && raw.some((row) => row?.[SEED_FALLBACK_FLAG] === true))
    )
      continue
    const analysisHistory = readStorageValue(pfKey(portfolio.id, 'analysis-history-v1'))
    const fallbackRows = getPortfolioFallback(portfolio.id, 'holdings-v2')
    const priceHints = buildHoldingPriceHints({ analysisHistory, fallbackRows })
    // #1526 / PR #61: a tiny non-seed owner portfolio is not proof of stale demo data.
    // Both boot and confirmed import use this repair; preserve positions in either path.
    const tradeLog = readStorageValue(pfKey(portfolio.id, PORTFOLIO_ALIAS_TO_SUFFIX.tradeLog))
    const recoveredRows = raw.map((row) => {
      const replayedCostCandidate = recoverHoldingCostFromTradeLog(row, tradeLog)
      return replayedCostCandidate == null
        ? row
        : {
            ...row,
            cost: null,
            replayedCostCandidate,
            costRecoveryEvidence: 'strict-trade-log-replay-v1',
          }
    })
    const normalized = normalizeHoldings(recoveredRows, quotes, priceHints)
    if (JSON.stringify(raw) === JSON.stringify(normalized)) continue
    await save(key, normalized)
    repaired += 1
  }

  return repaired
}

async function seedDemoinsiderReportsIfNeeded(portfolioId) {
  const analysisHistory = await loadPortfolioData(portfolioId, 'analysis-history-v1', [])
  const hasAnalysisHistory = Array.isArray(analysisHistory) && analysisHistory.length > 0
  const nextAnalysisHistory = hasAnalysisHistory
    ? analysisHistory
    : INIT_ANALYSIS_HISTORY_DEMOINSIDER

  if (!hasAnalysisHistory) {
    await savePortfolioData(portfolioId, 'analysis-history-v1', nextAnalysisHistory)
  }

  const dailyReport = await loadPortfolioData(portfolioId, 'daily-report-v1', null)
  if (!dailyReport) {
    await savePortfolioData(
      portfolioId,
      'daily-report-v1',
      nextAnalysisHistory[0] || INIT_DAILY_REPORT_DEMOINSIDER
    )
  }
}

export async function seedDemoinsiderIfNeeded() {
  // SWEEP-6 (#20): a corrupt pf-portfolios-v1 (non-array, or array-with-null) used to crash the
  // WHOLE boot here (.find on a non-array) and again at the `[...portfolios, newPortfolio]` spread.
  // normalizePortfolios coerces any bad value to a valid, null-filtered array so seed never bricks.
  const portfolios = normalizePortfolios(await load(PORTFOLIOS_KEY, []))
  const existing = portfolios.find((portfolio) => portfolio.name === '示範乙')
  if (existing) {
    const holdings = await loadPortfolioData(existing.id, 'holdings-v2', [])
    if (holdings.length === 0) {
      await savePortfolioData(existing.id, 'holdings-v2', INIT_HOLDINGS_DEMOINSIDER)
    }

    const targets = await loadPortfolioData(existing.id, 'targets-v1', {})
    if (!targets || Object.keys(targets).length === 0) {
      await savePortfolioData(existing.id, 'targets-v1', INIT_TARGETS_DEMOINSIDER)
    }

    await seedDemoinsiderReportsIfNeeded(existing.id)
    return
  }

  const newPortfolio = {
    id: `p-${Date.now().toString(36)}`,
    name: '示範乙',
    isOwner: false,
    createdAt: todayStorageDate(),
  }

  await save(PORTFOLIOS_KEY, [...portfolios, newPortfolio])
  for (const field of PORTFOLIO_STORAGE_FIELDS) {
    await savePortfolioData(newPortfolio.id, field.suffix, field.emptyFallback())
  }
  await savePortfolioData(newPortfolio.id, 'holdings-v2', INIT_HOLDINGS_DEMOINSIDER)
  await savePortfolioData(newPortfolio.id, 'targets-v1', INIT_TARGETS_DEMOINSIDER)
  await seedDemoinsiderReportsIfNeeded(newPortfolio.id)
}

export async function ensurePortfolioRegistry() {
  const storedPortfolios = await load(PORTFOLIOS_KEY, null)
  const portfolios = normalizePortfolios(storedPortfolios)
  if (!storedPortfolios || JSON.stringify(storedPortfolios) !== JSON.stringify(portfolios)) {
    await save(PORTFOLIOS_KEY, portfolios)
  }

  let activePortfolioId = await load(ACTIVE_PORTFOLIO_KEY, OWNER_PORTFOLIO_ID)
  if (
    typeof activePortfolioId !== 'string' ||
    !portfolios.some((item) => item.id === activePortfolioId)
  ) {
    activePortfolioId = OWNER_PORTFOLIO_ID
    await save(ACTIVE_PORTFOLIO_KEY, activePortfolioId)
  }

  // Accept BOTH valid view modes on boot. usePortfolioManagement persists
  // OVERVIEW_VIEW_MODE to VIEW_MODE_KEY when the user enters "全部組合" overview
  // (usePortfolioManagement.js:534); the old `!== PORTFOLIO_VIEW_MODE` reset wiped
  // that persisted overview back to single-portfolio on every reload, making the save
  // pointless. Only normalize a genuinely invalid/corrupt persisted value.
  let viewMode = await load(VIEW_MODE_KEY, PORTFOLIO_VIEW_MODE)
  if (viewMode !== PORTFOLIO_VIEW_MODE && viewMode !== OVERVIEW_VIEW_MODE) {
    viewMode = PORTFOLIO_VIEW_MODE
    await save(VIEW_MODE_KEY, viewMode)
  }

  await repairPersistedHoldingsIfNeeded()

  const schemaVersion = await load(SCHEMA_VERSION_KEY, null)
  if (schemaVersion !== CURRENT_SCHEMA_VERSION) {
    await save(SCHEMA_VERSION_KEY, CURRENT_SCHEMA_VERSION)
  }

  return { portfolios, activePortfolioId, viewMode }
}

export async function loadPortfolioSnapshot(pid) {
  const snapshot = {}
  for (const field of PORTFOLIO_STORAGE_FIELDS) {
    snapshot[field.alias] = await loadForPortfolio(pid, field.suffix)
  }
  snapshot.holdings = normalizeHoldings(
    snapshot.holdings,
    getPersistedMarketQuotes(),
    buildHoldingPriceHints({
      analysisHistory: snapshot.analysisHistory,
      fallbackRows: getPortfolioFallback(pid, 'holdings-v2'),
    })
  )
  return snapshot
}

/** Save completion is insufficient: re-read the real local storage transport. */
export async function persistTargetSnapshot(
  portfolioId,
  snapshot,
  { saveImpl = savePortfolioData, loadImpl = loadPortfolioData } = {}
) {
  const expected = sanitizePortfolioField(PORTFOLIO_ALIAS_TO_SUFFIX.targets, snapshot)
  await saveImpl(portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.targets, expected)
  const readback = await loadImpl(portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.targets, null)
  if (JSON.stringify(readback) !== JSON.stringify(expected))
    throw new Error('TARGET_READBACK_MISMATCH')
  return readback
}
