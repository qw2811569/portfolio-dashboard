// @ts-check
import { localOnly } from './local-authority.js'
import { randomUUID } from 'node:crypto'
import fsPromises from 'node:fs/promises'
import path from 'node:path'

import { createFlatDataPathResolver, createHybridStore } from './hybrid-store.js'
import { writeJsonFileExclusive } from './local-json-store.js'
import { resolveStorageLocalDataDir } from './local-data-root.js'
import { parseRetentionDays } from './retention-days.js'

export const STRATEGY_BRAIN_KEY = 'strategy-brain.json'
export const LEGACY_EVENTS_KEY = 'events.json'
export const LEGACY_HOLDINGS_KEY = 'holdings.json'
export const HOLDINGS_TRADE_RECEIPTS_KEY = 'holdings-trade-receipts.json'
export const MAX_HOLDINGS_TRADE_RECEIPT_ENTRIES = 500
const MAX_RECEIPT_CAS_ATTEMPTS = 3
export const HOLDINGS_BACKUP_PREFIX = 'holdings-backup/'
export const PERSISTENT_STATE_BACKUP_PREFIX = 'persistent-state-backup/'
export const DEFAULT_HOLDINGS_BACKUP_RETENTION_DAYS = 3650
export const DEFAULT_PERSISTENT_STATE_BACKUP_RETENTION_DAYS = 3650
export const BRAIN_AUTHORITY_SOURCE = 'remote'
export const PORTFOLIO_EVENTS_AUTHORITY_SOURCE = 'remote'
export const PORTFOLIO_HOLDINGS_AUTHORITY_SOURCE = 'remote'
export const BRAIN_PRIMARY_FALLBACK = 'gcs'
export const PORTFOLIO_EVENTS_PRIMARY_FALLBACK = 'gcs'
export const PORTFOLIO_HOLDINGS_PRIMARY_FALLBACK = 'gcs'

function warnIfRemoteAuthorityNotGcs({ authoritySource, envName, loggerPrefix }) {
  const configuredPrimary = String(process.env[envName] || '').trim()
  if (
    authoritySource === 'remote' &&
    process.env.NODE_ENV !== 'test' &&
    configuredPrimary &&
    configuredPrimary !== 'gcs'
  ) {
    console.warn(
      `[${loggerPrefix}] authoritySource=remote but ${envName}=${configuredPrimary}; explicit non-GCS authority override is active`
    )
  }
}

warnIfRemoteAuthorityNotGcs({
  authoritySource: BRAIN_AUTHORITY_SOURCE,
  envName: 'STORAGE_PRIMARY_BRAIN',
  loggerPrefix: 'brain-store',
})
warnIfRemoteAuthorityNotGcs({
  authoritySource: PORTFOLIO_EVENTS_AUTHORITY_SOURCE,
  envName: 'STORAGE_PRIMARY_PORTFOLIO_EVENTS',
  loggerPrefix: 'portfolio-events-store',
})
warnIfRemoteAuthorityNotGcs({
  authoritySource: PORTFOLIO_HOLDINGS_AUTHORITY_SOURCE,
  envName: 'STORAGE_PRIMARY_PORTFOLIO_HOLDINGS',
  loggerPrefix: 'portfolio-holdings-store',
})

export function isHoldingsRemoteAuthorityMisconfigured({ env = process.env } = {}) {
  if (localOnly(env)) return false
  const effectivePrimary =
    String(env?.STORAGE_PRIMARY_PORTFOLIO_HOLDINGS || '').trim() ||
    PORTFOLIO_HOLDINGS_PRIMARY_FALLBACK
  return PORTFOLIO_HOLDINGS_AUTHORITY_SOURCE === 'remote' && effectivePrimary !== 'gcs'
}

function normalizeKey(key) {
  return String(key || '').trim()
}

function resolveDataPath(key = '') {
  return createFlatDataPathResolver(resolveStorageLocalDataDir())(key)
}

export const brainStore = createHybridStore({
  keyspaceId: 'brain',
  loggerPrefix: 'brain-store',
  envPrefix: 'BRAIN',
  localPath: (key) => resolveDataPath(normalizeKey(key)),
  vercelKey: (key) => normalizeKey(key),
  gcsKey: (key) => normalizeKey(key),
  bucketClass: 'private',
  authoritySource: BRAIN_AUTHORITY_SOURCE,
  storagePolicyFallback: BRAIN_PRIMARY_FALLBACK,
  promoteOnFallback: true,
})

export const portfolioEventsStore = createHybridStore({
  keyspaceId: 'portfolio_events',
  loggerPrefix: 'portfolio-events-store',
  envPrefix: 'PORTFOLIO_EVENTS',
  localPath: (key) => resolveDataPath(normalizeKey(key)),
  vercelKey: (key) => normalizeKey(key),
  gcsKey: (key) => normalizeKey(key),
  bucketClass: 'private',
  authoritySource: PORTFOLIO_EVENTS_AUTHORITY_SOURCE,
  storagePolicyFallback: PORTFOLIO_EVENTS_PRIMARY_FALLBACK,
  promoteOnFallback: false,
})

export const portfolioHoldingsStore = createHybridStore({
  keyspaceId: 'portfolio_holdings',
  loggerPrefix: 'portfolio-holdings-store',
  envPrefix: 'PORTFOLIO_HOLDINGS',
  localPath: (key) => resolveDataPath(normalizeKey(key)),
  vercelKey: (key) => normalizeKey(key),
  gcsKey: (key) => normalizeKey(key),
  bucketClass: 'private',
  authoritySource: PORTFOLIO_HOLDINGS_AUTHORITY_SOURCE,
  storagePolicyFallback: PORTFOLIO_HOLDINGS_PRIMARY_FALLBACK,
  promoteOnFallback: false,
})

function resolveLegacyStore(key) {
  const normalizedKey = normalizeKey(key)
  if (normalizedKey === LEGACY_EVENTS_KEY) return portfolioEventsStore
  if (normalizedKey === LEGACY_HOLDINGS_KEY) return portfolioHoldingsStore
  return brainStore
}

export async function readBrain(options = {}) {
  return brainStore.read(STRATEGY_BRAIN_KEY, options)
}

export async function readBrainWithMeta(options = {}) {
  return brainStore.readWithMeta(STRATEGY_BRAIN_KEY, {
    includeSidecarOnMiss: true,
    ...options,
  })
}

export async function writeBrain(payload, options = {}) {
  return brainStore.write(STRATEGY_BRAIN_KEY, payload, options)
}

export async function deleteBrain(options = {}) {
  return brainStore.delete(STRATEGY_BRAIN_KEY, options)
}

export async function readBrainObject(key, options = {}) {
  return resolveLegacyStore(key).read(normalizeKey(key), options)
}

export async function readBrainObjectWithMeta(key, options = {}) {
  return resolveLegacyStore(key).readWithMeta(normalizeKey(key), {
    includeSidecarOnMiss: true,
    ...options,
  })
}

// The handler takes its opaque version from the same meta read as the payload.
// In SSD mode this is the same local content token checked by writeIfVersion.
export async function readPortfolioHoldingsWithVersion(options = {}) {
  return portfolioHoldingsStore.readWithVersion(LEGACY_HOLDINGS_KEY, options)
}

export async function writeBrainObject(key, payload, options = {}) {
  return resolveLegacyStore(key).write(normalizeKey(key), payload, options)
}

export async function writePortfolioHoldingsIfVersion(payload, expectedVersionToken, options = {}) {
  return portfolioHoldingsStore.writeIfVersion(
    LEGACY_HOLDINGS_KEY,
    payload,
    expectedVersionToken,
    options
  )
}

export async function deleteBrainObject(key, options = {}) {
  return resolveLegacyStore(key).delete(normalizeKey(key), options)
}

function normalizePortfolioId(value) {
  return (
    String(value || 'me')
      .trim()
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'me'
  )
}

function formatTaipeiTimestamp(value = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(value)
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  // hourCycle:'h23' makes "24" unreachable today. Keep this as a defensive
  // normalization if the formatter is ever changed to h24.
  const hour = byType.hour === '24' ? '00' : byType.hour
  return {
    yearMonth: `${byType.year}-${byType.month}`,
    timestamp: `${byType.year}-${byType.month}-${byType.day}-${hour}${byType.minute}${byType.second}`,
  }
}

export function resolveHoldingsBackupRetentionDays() {
  return parseRetentionDays(
    process.env.HOLDINGS_BACKUP_RETENTION_DAYS,
    DEFAULT_HOLDINGS_BACKUP_RETENTION_DAYS
  )
}

export const FLAT_HOLDINGS_BACKUP_RE =
  /^holdings-backup__(\d{4}-\d{2})__(\d{4}-\d{2}-\d{2}-\d{6}(?:\.\d{3}(?:\.[a-zA-Z0-9]+)?)?-[^/]+\.json)$/

export function buildHoldingsBackupKey({
  portfolioId = 'me',
  now = new Date(),
  collisionSeq = 0,
} = {}) {
  const { yearMonth, timestamp } = formatTaipeiTimestamp(now)
  const ms = String(now.getMilliseconds()).padStart(3, '0')
  const seqSuffix =
    typeof collisionSeq === 'string' && collisionSeq.trim()
      ? `.${collisionSeq.trim().replace(/[^a-zA-Z0-9]+/g, '')}`
      : Number.isInteger(collisionSeq) && collisionSeq > 0
        ? `.${String(collisionSeq).padStart(2, '0')}`
        : ''
  return `${HOLDINGS_BACKUP_PREFIX}${yearMonth}/${timestamp}.${ms}${seqSuffix}-${normalizePortfolioId(portfolioId)}.json`
}

export function parseHoldingsBackupTime(key) {
  const match = String(key || '').match(
    /^holdings-backup\/\d{4}-\d{2}\/(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(\d{2})(?:\.(\d{3})(?:\.[a-zA-Z0-9]+)?)?-[^/]+\.json$/
  )
  if (!match) return null
  const [, year, month, day, hour, minute, second, millisPart] = match
  const millis = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
    millisPart ? Number.parseInt(millisPart, 10) : 0
  )
  const TAIPEI_UTC_OFFSET_MS = 8 * 60 * 60 * 1000
  return Number.isFinite(millis) ? millis - TAIPEI_UTC_OFFSET_MS : null
}

function backupPayloadHasPriorHoldings(payload) {
  // Fail closed when backup content is unreadable or does not match expected schema.
  if (
    !payload ||
    typeof payload !== 'object' ||
    Array.isArray(payload) ||
    !Array.isArray(payload.previousHoldings)
  ) {
    return true
  }
  return payload.previousHoldings.length > 0
}

/**
 * Returns true if at least one holdings backup for `portfolioId` records non-empty
 * `previousHoldings` (checked newest-first, stopping at the first non-empty hit).
 * Empty `previousHoldings: []` backups from a failed first-time save are ignored so a new
 * portfolio can retry cleanly; unreadable/corrupt backups fail closed (return true).
 */
export async function hasHoldingsBackupForPortfolio(
  portfolioId = 'me',
  { store = portfolioHoldingsStore, ...options } = {}
) {
  const suffix = `-${normalizePortfolioId(portfolioId)}.json`
  if (localOnly() && store === portfolioHoldingsStore) {
    const dir = resolveStorageLocalDataDir()
    const entries = await fsPromises.readdir(dir).catch((error) => {
      if (error?.code === 'ENOENT') return []
      throw error
    })
    const candidates = []
    for (const name of entries) {
      const match = String(name).match(FLAT_HOLDINGS_BACKUP_RE)
      if (!match || !match[2].endsWith(suffix)) continue
      const key = `${HOLDINGS_BACKUP_PREFIX}${match[1]}/${match[2]}`
      candidates.push({
        name: String(name),
        ts: parseHoldingsBackupTime(key) ?? Number.MAX_SAFE_INTEGER,
      })
    }
    candidates.sort((a, b) => b.ts - a.ts || b.name.localeCompare(a.name))
    for (const candidate of candidates) {
      let raw = ''
      try {
        raw = await fsPromises.readFile(path.join(dir, candidate.name), 'utf8')
      } catch (error) {
        if (error?.code === 'ENOENT') continue
        return true
      }
      try {
        if (backupPayloadHasPriorHoldings(JSON.parse(raw))) return true
      } catch {
        return true
      }
    }
    return false
  }
  const listed = await store.list(HOLDINGS_BACKUP_PREFIX, options)
  const candidates = (Array.isArray(listed) ? listed : [])
    .map((item) => String(item?.key || item?.pathname || '').trim())
    .filter((key) => Boolean(key && key.endsWith(suffix)))
    .map((key) => ({
      key,
      ts: parseHoldingsBackupTime(key) ?? Number.MAX_SAFE_INTEGER,
    }))
  candidates.sort((a, b) => b.ts - a.ts || b.key.localeCompare(a.key))
  if (candidates.length === 0) return false
  if (typeof store?.read !== 'function') return true
  for (const candidate of candidates) {
    let payload
    try {
      payload = await store.read(candidate.key, options)
    } catch {
      return true
    }
    if (backupPayloadHasPriorHoldings(payload)) return true
  }
  return false
}

function normalizeBackupSourceKey(value) {
  return (
    String(value || 'state')
      .trim()
      .replace(/\.json$/i, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '-') || 'state'
  )
}

export function buildPersistentStateBackupKey({
  sourceKey,
  now = new Date(),
  nonce = randomUUID(),
} = {}) {
  const { yearMonth, timestamp } = formatTaipeiTimestamp(now)
  const source = normalizeBackupSourceKey(sourceKey)
  const safeNonce = String(nonce || randomUUID())
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
  return `${PERSISTENT_STATE_BACKUP_PREFIX}${source}/${yearMonth}/${timestamp}-${now.getTime()}-${safeNonce}.json`
}

export function resolvePersistentStateBackupRetentionDays() {
  return parseRetentionDays(
    process.env.PERSISTENT_STATE_BACKUP_RETENTION_DAYS,
    DEFAULT_PERSISTENT_STATE_BACKUP_RETENTION_DAYS
  )
}

function parsePersistentStateBackupTime(key) {
  const match = String(key || '').match(
    /^persistent-state-backup\/[^/]+\/\d{4}-\d{2}\/\d{4}-\d{2}-\d{2}-\d{6}-(\d+)-[^/]+\.json$/
  )
  if (!match) return null
  const millis = Number(match[1])
  return Number.isFinite(millis) ? millis : null
}

async function purgeExpiredPersistentStateBackups({
  sourceKey,
  now,
  retentionDays,
  store,
  logger,
  ...options
}) {
  const effectiveRetentionDays = parseRetentionDays(
    retentionDays,
    DEFAULT_PERSISTENT_STATE_BACKUP_RETENTION_DAYS
  )
  const sourcePrefix = `${PERSISTENT_STATE_BACKUP_PREFIX}${normalizeBackupSourceKey(sourceKey)}/`
  const cutoff = now.getTime() - effectiveRetentionDays * 24 * 60 * 60 * 1000
  const items = await store.list(sourcePrefix, options)
  const expiredKeys = items
    .map((item) => item?.key || item?.pathname)
    .filter((key) => {
      const timestamp = parsePersistentStateBackupTime(key)
      return timestamp != null && timestamp < cutoff
    })

  for (const key of expiredKeys) {
    await store.delete(key, { logger, ...options })
  }
  return expiredKeys
}

export async function backupPersistentStateBeforeWrite({
  sourceKey,
  previousPayload,
  now = new Date(),
  retentionDays = resolvePersistentStateBackupRetentionDays(),
  store = resolveLegacyStore(sourceKey),
  logger = console,
  ...options
} = {}) {
  if (previousPayload == null) {
    return {
      ok: true,
      skipped: true,
      reason: 'no-previous-payload',
    }
  }

  const key = buildPersistentStateBackupKey({ sourceKey, now })
  const payload = {
    version: 1,
    type: 'persistent-state-prewrite-backup',
    sourceKey: normalizeKey(sourceKey),
    createdAt: now.toISOString(),
    retentionDays,
    previousPayload,
  }

  try {
    const writeResult = await store.write(key, payload, { logger, ...options })
    try {
      await purgeExpiredPersistentStateBackups({
        sourceKey,
        now,
        retentionDays,
        store,
        logger,
        ...options,
      })
    } catch (error) {
      logger.warn?.('[brain-store] persistent-state backup retention purge failed:', error)
    }

    return {
      ok: true,
      key,
      payload,
      writeResult,
      remoteErrors: Array.isArray(writeResult?.remoteErrors) ? writeResult.remoteErrors : [],
      remoteResults: Array.isArray(writeResult?.remoteResults) ? writeResult.remoteResults : [],
    }
  } catch (error) {
    logger.warn?.(`[brain-store] persistent-state backup write failed for ${sourceKey}:`, error)
    return { ok: false, key, payload, error }
  }
}

async function purgeExpiredHoldingsBackups({
  now = new Date(),
  retentionDays = resolveHoldingsBackupRetentionDays(),
  store = portfolioHoldingsStore,
  logger = console,
  ...options
} = {}) {
  const effectiveRetentionDays = parseRetentionDays(
    retentionDays,
    DEFAULT_HOLDINGS_BACKUP_RETENTION_DAYS
  )
  const cutoff = now.getTime() - effectiveRetentionDays * 24 * 60 * 60 * 1000
  const items = await store.list(HOLDINGS_BACKUP_PREFIX, options)
  const expired = items.filter((item) => {
    const key = item?.key || item?.pathname
    const timestamp = parseHoldingsBackupTime(key)
    return timestamp != null && timestamp < cutoff
  })

  for (const item of expired) {
    const key = item?.key || item?.pathname
    if (!key) continue
    await store.delete(key, { logger, ...options })
  }

  return expired.map((item) => item?.key || item?.pathname).filter(Boolean)
}

export async function backupHoldingsBeforeWrite({
  portfolioId = 'me',
  previousHoldings,
  nextHoldings,
  now = new Date(),
  retentionDays = resolveHoldingsBackupRetentionDays(),
  store = portfolioHoldingsStore,
  logger = console,
  ...options
} = {}) {
  const payload = {
    version: 1,
    type: 'holdings-prewrite-backup',
    portfolioId: normalizePortfolioId(portfolioId),
    createdAt: now.toISOString(),
    retentionDays,
    previousHoldings: Array.isArray(previousHoldings) ? previousHoldings : [],
    nextHoldingsCount: Array.isArray(nextHoldings) ? nextHoldings.length : null,
  }

  let key = ''
  let writeResult = null
  let remoteErrors = []
  let remoteResults = []
  const MAX_COLLISION_ATTEMPTS = 25
  try {
    const useExclusiveLocal =
      localOnly() &&
      store === portfolioHoldingsStore &&
      typeof store?.resolveDescriptor === 'function'
    for (let attempt = 0; attempt < MAX_COLLISION_ATTEMPTS; attempt += 1) {
      const collisionSeq = attempt < 20 ? attempt : randomUUID().replace(/-/g, '').slice(0, 8)
      key = buildHoldingsBackupKey({ portfolioId, now, collisionSeq })
      if (useExclusiveLocal) {
        const descriptor = store.resolveDescriptor(key)
        try {
          const localResult = await writeJsonFileExclusive(descriptor.localFilePath, payload, {
            logger,
            loggerPrefix: 'brain-store',
          })
          writeResult = {
            key,
            localPath: localResult.filePath,
            versionToken: localResult.versionToken,
            remoteErrors: [],
            remoteResults: [],
          }
          break
        } catch (error) {
          if (error?.code === 'EEXIST' && attempt < MAX_COLLISION_ATTEMPTS - 1) {
            continue
          }
          throw error
        }
      }
      // Custom/remote store: probe before writing so we never overwrite an existing backup key.
      const exists =
        typeof store?.head === 'function'
          ? (await store.head(key, options).catch(() => null)) != null
          : typeof store?.read === 'function'
            ? (await store.read(key, options).catch(() => null)) != null
            : false
      if (exists && attempt < MAX_COLLISION_ATTEMPTS - 1) continue
      writeResult = await store.write(key, payload, { logger, ...options })
      remoteErrors = Array.isArray(writeResult?.remoteErrors) ? writeResult.remoteErrors : []
      remoteResults = Array.isArray(writeResult?.remoteResults) ? writeResult.remoteResults : []
      break
    }
    if (!writeResult) {
      throw new Error(`Could not allocate non-colliding holdings backup key for ${portfolioId}`)
    }
  } catch (error) {
    logger.warn?.(`[brain-store] holdings backup write failed for ${key}:`, error)
    return { ok: false, key, error }
  }

  try {
    await purgeExpiredHoldingsBackups({ now, retentionDays, store, logger, ...options })
  } catch (error) {
    logger.warn?.('[brain-store] holdings backup retention purge failed:', error)
  }

  return {
    ok: true,
    key,
    payload,
    writeResult,
    remoteErrors,
    remoteResults,
  }
}

function isValidTradeReceiptEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false
  if (!Array.isArray(entry.batches) || entry.batches.length === 0) return false
  if (
    !entry.batches.every(
      (b) => typeof b === 'string' && b.trim().length > 0 && b.trim().length <= 40
    )
  ) {
    return false
  }
  if (typeof entry.version !== 'string' || entry.version.trim().length === 0) return false
  if (typeof entry.savedAt !== 'string' || !Number.isFinite(Date.parse(entry.savedAt))) {
    return false
  }
  return true
}

function isValidTradeReceiptsPayload(payload) {
  return (
    Boolean(payload && typeof payload === 'object' && !Array.isArray(payload)) &&
    payload.schemaVersion === 1 &&
    Array.isArray(payload.entries) &&
    payload.entries.every(isValidTradeReceiptEntry)
  )
}

export async function readHoldingsTradeReceipts({
  store = portfolioHoldingsStore,
  ...options
} = {}) {
  try {
    const result = await store.readWithVersion(HOLDINGS_TRADE_RECEIPTS_KEY, options)
    if (result == null || result.payload == null) return []
    if (!isValidTradeReceiptsPayload(result.payload)) return null
    return result.payload.entries
  } catch {
    return null
  }
}

export async function appendHoldingsTradeReceipt({
  batches,
  version,
  savedAt = new Date().toISOString(),
  store = portfolioHoldingsStore,
  ...options
} = {}) {
  for (let attempt = 0; attempt < MAX_RECEIPT_CAS_ATTEMPTS; attempt += 1) {
    const current = await store.readWithVersion(HOLDINGS_TRADE_RECEIPTS_KEY, options)
    if (
      current != null &&
      current.payload != null &&
      !isValidTradeReceiptsPayload(current.payload)
    ) {
      throw new Error('corrupt-trade-receipts-payload')
    }
    const existingEntries = Array.isArray(current?.payload?.entries) ? current.payload.entries : []
    const nextEntries = [...existingEntries, { batches, version, savedAt }].slice(
      -MAX_HOLDINGS_TRADE_RECEIPT_ENTRIES
    )
    const expectedVersionToken = current?.versionToken ?? null
    try {
      await store.writeIfVersion(
        HOLDINGS_TRADE_RECEIPTS_KEY,
        { schemaVersion: 1, entries: nextEntries },
        expectedVersionToken,
        options
      )
      return { ok: true, count: nextEntries.length }
    } catch (error) {
      if (error?.code === 'VERSION_CONFLICT' && attempt < MAX_RECEIPT_CAS_ATTEMPTS - 1) {
        continue
      }
      throw error
    }
  }
  throw new Error('trade-receipt-cas-exhausted')
}
