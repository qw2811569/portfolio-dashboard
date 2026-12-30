// @ts-check
/**
 * Host store for owner (`me`) portfolio lists: watchlist, watchlistDeleted, tradeLog, theses.
 * Deliberately isolated from `brain-store.js` (never imports it).
 *
 * Local storage root strictly resolves via `resolveStorageLocalDataDir()` so release
 * swaps never hide mutable state inside `<release>/data/`.
 */

import { createHash } from 'node:crypto'
import path from 'node:path'

import { createFlatDataPathResolver, createHybridStore } from './hybrid-store.js'
import { resolveStorageLocalDataDir } from './local-data-root.js'
import { withPortfolioUndoLock } from './portfolio-undo-lock.js'
import { isTradeUndoOpsStorageAvailable, readActiveUndoOp } from './trade-undo-ops-store.js'
import { formatTaipeiDate } from '../../src/lib/datetime.js'
import {
  EMPTY_PORTFOLIO_LISTS,
  canonicalListsJson,
  isEmptyPortfolioLists,
  isValidPortfolioListsShape,
  mergeLists,
  stripLegacySampleWatchlist,
  timeOf,
  watchKey,
} from '../../src/lib/portfolioListsMerge.js'

export const PORTFOLIO_LISTS_AUTHORITY_SOURCE = 'remote'
export const PORTFOLIO_LISTS_PRIMARY_FALLBACK = 'gcs'
const MAX_CAS_ATTEMPTS = 3

export class PortfolioListsValidationError extends Error {
  /** @param {string} message @param {string} [code] */
  constructor(message, code = 'invalid_lists_payload') {
    super(message)
    this.name = 'PortfolioListsValidationError'
    this.status = 400
    this.code = code
  }
}

export class PortfolioListsStorageError extends Error {
  /** @param {string} message @param {string} [code] @param {unknown} [cause] */
  constructor(message, code = 'portfolio_lists_unavailable', cause = undefined) {
    super(message, cause !== undefined ? { cause } : undefined)
    this.name = 'PortfolioListsStorageError'
    this.status = 503
    this.code = code
  }
}

/** @returns {string} */
export function resolvePortfolioListsDataDir() {
  return path.join(resolveStorageLocalDataDir(), 'portfolio-lists')
}

/** @param {string} portfolioId @returns {string} */
export function getPortfolioListsKey(portfolioId) {
  const pid = String(portfolioId || '').trim()
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(pid)) {
    throw new PortfolioListsValidationError('Invalid portfolioId', 'invalid_portfolio_id')
  }
  return `${pid}.json`
}

/** @param {unknown} payload */
function assertValidPortfolioListsPayload(payload) {
  if (!isValidPortfolioListsShape(payload)) {
    throw new Error('[portfolio-lists-store] payload does not match schemaVersion=1 lists shape')
  }
}

export const portfolioListsStore = createHybridStore({
  keyspaceId: 'portfolio_lists',
  loggerPrefix: 'portfolio-lists-store',
  envPrefix: 'PORTFOLIO_LISTS',
  localPath: (key) =>
    createFlatDataPathResolver(resolvePortfolioListsDataDir())(String(key || '').trim()),
  vercelKey: (key) => `portfolio-lists/${String(key || '').trim()}`,
  gcsKey: (key) => `portfolio-lists/${String(key || '').trim()}`,
  bucketClass: 'private',
  authoritySource: PORTFOLIO_LISTS_AUTHORITY_SOURCE,
  storagePolicyFallback: PORTFOLIO_LISTS_PRIMARY_FALLBACK,
  promoteOnFallback: false,
  assertPayload: assertValidPortfolioListsPayload,
})

/**
 * CAS write for the main portfolio lists file.
 * @param {string} portfolioId
 * @param {any} payload
 * @param {string | null} expectedVersionToken
 * @param {Record<string, any>} [options]
 */
export async function writePortfolioListsIfVersion(
  portfolioId,
  payload,
  expectedVersionToken,
  options = {}
) {
  assertValidPortfolioListsPayload(payload)
  return portfolioListsStore.writeIfVersion(
    getPortfolioListsKey(portfolioId),
    payload,
    expectedVersionToken,
    options
  )
}

/**
 * Write an immutable backup snapshot (daily pre-write or hash-deduped first-sync raw payload).
 * Never overwrites an existing backup; callers check existence with `read()` (never `list()`).
 * @param {string} key
 * @param {any} payload
 * @param {Record<string, any>} [options]
 */
export async function writePortfolioListsBackup(key, payload, options = {}) {
  assertValidPortfolioListsPayload(payload)
  return portfolioListsStore.write(key, payload, options)
}

/**
 * Serialize async operations targeting the same portfolioId via the shared portfolio undo lock.
 * @template T
 * @param {string} portfolioId
 * @param {() => Promise<T>} work
 * @returns {Promise<T>}
 */
function runSerializedForPortfolio(portfolioId, work) {
  return withPortfolioUndoLock(portfolioId, work)
}

/**
 * Reconcile any incomplete trade-undo operation for `portfolioId` before reading/writing lists.
 * Uses dynamic import to avoid a circular dependency with `trade-undo-coordinator.js`.
 * @param {string} portfolioId
 */
async function reconcilePendingUndoIfNeeded(portfolioId) {
  if (portfolioId !== 'me' || !isTradeUndoOpsStorageAvailable()) return
  const active = await readActiveUndoOp(portfolioId)
  if (!active || active.status === 'completed') return
  const { reconcilePendingUndoForPortfolio } = await import('./trade-undo-coordinator.js')
  await reconcilePendingUndoForPortfolio(portfolioId, { mode: 'write' })
}

/**
 * Pre-write safety invariant (Rule 5):
 * - tradeLog count never shrinks
 * - theses count never shrinks
 * - every removed watchlist item has a tombstone strictly newer than its updatedAt
 * @param {any} existing
 * @param {any} merged
 */
function assertNoUnexpectedDataLoss(existing, merged) {
  if (merged.tradeLog.length < existing.tradeLog.length) {
    throw new PortfolioListsStorageError(
      'Merged tradeLog would shrink',
      'portfolio_lists_safety_check_failed'
    )
  }
  if (merged.theses.length < existing.theses.length) {
    throw new PortfolioListsStorageError(
      'Merged theses would shrink',
      'portfolio_lists_safety_check_failed'
    )
  }
  const mergedWatchCodes = new Set(merged.watchlist.map((row) => watchKey(row)))
  for (const row of existing.watchlist) {
    const code = watchKey(row)
    if (mergedWatchCodes.has(code)) continue
    const deletedAt = merged.watchlistDeleted?.[code]
    if (!deletedAt || !(timeOf(deletedAt) > timeOf(row?.updatedAt))) {
      throw new PortfolioListsStorageError(
        'Merged watchlist dropped row without newer tombstone',
        'portfolio_lists_safety_check_failed'
      )
    }
  }
}

/** @param {any} error @returns {boolean} */
function isVersionConflict(error) {
  return error?.name === 'VersionConflictError' || error?.code === 'VERSION_CONFLICT'
}

/**
 * Write a backup only when reading that exact backup key returns `null`.
 * Uses direct `read()` (never `store.list()`).
 * @param {string} key
 * @param {any} payload
 * @param {Record<string, any>} storeOptions
 */
async function ensureBackupWrittenOnce(key, payload, storeOptions) {
  const existingBackup = await portfolioListsStore.read(key, storeOptions)
  if (existingBackup != null) return false
  await writePortfolioListsBackup(key, payload, storeOptions)
  return true
}

/**
 * Merge incoming lists into persisted host lists with per-portfolio serialization,
 * strict shape checks, safety gates, pre-write backups, and CAS retry (max 3 attempts).
 * Logs counts ONLY — never tickers, notes, amounts, or payload strings.
 *
 * @param {{
 *   portfolioId: string,
 *   lists: any,
 *   first?: boolean,
 *   now?: Date,
 *   logger?: Pick<Console, 'info' | 'warn' | 'error'>,
 *   storeOptions?: Record<string, any>,
 * }} params
 * @returns {Promise<{ lists: any, changed: boolean, version: string | null }>}
 */
export async function mergeAndPersistPortfolioLists({
  portfolioId,
  lists,
  first = false,
  now = new Date(),
  logger = console,
  storeOptions = {},
}) {
  const pid = String(portfolioId || '').trim()
  const mainKey = getPortfolioListsKey(pid)

  if (!isValidPortfolioListsShape(lists)) {
    throw new PortfolioListsValidationError(
      'lists payload must match schemaVersion=1 shape',
      'invalid_lists_payload'
    )
  }

  return runSerializedForPortfolio(pid, async () => {
    await reconcilePendingUndoIfNeeded(pid)
    for (let attempt = 1; attempt <= MAX_CAS_ATTEMPTS; attempt += 1) {
      let current = null
      try {
        current = await portfolioListsStore.readWithVersion(mainKey, storeOptions)
      } catch (error) {
        logger?.error?.('[portfolio-lists] read failed', {
          portfolioId: pid,
          attempt,
          errorCode: String(error?.code || error?.name || 'READ_ERROR'),
        })
        throw new PortfolioListsStorageError(
          'Unable to read existing portfolio lists safely',
          'portfolio_lists_read_failed',
          error
        )
      }

      const isFirstFile = current == null
      if (!isFirstFile && !isValidPortfolioListsShape(current.payload)) {
        logger?.error?.('[portfolio-lists] existing payload invalid shape', {
          portfolioId: pid,
        })
        throw new PortfolioListsStorageError(
          'Existing portfolio lists file has unexpected shape',
          'portfolio_lists_corrupt_shape'
        )
      }

      const existingRaw = isFirstFile ? EMPTY_PORTFOLIO_LISTS : current.payload
      const expectedVersion = isFirstFile ? null : (current.versionToken ?? null)
      const existingNormalized = {
        ...existingRaw,
        watchlist: stripLegacySampleWatchlist(existingRaw.watchlist),
      }
      const merged = mergeLists(existingNormalized, lists)

      // Save raw incoming first-sync payload once, content-addressed by canonical hash.
      if (first === true && !isEmptyPortfolioLists(lists)) {
        const hash = createHash('sha256')
          .update(canonicalListsJson(lists))
          .digest('hex')
          .slice(0, 16)
        const firstBackupKey = `backup-${pid}-first-${hash}.json`
        try {
          await ensureBackupWrittenOnce(firstBackupKey, lists, storeOptions)
        } catch (error) {
          logger?.error?.('[portfolio-lists] first backup write failed', {
            portfolioId: pid,
            errorCode: String(error?.code || error?.name || 'BACKUP_ERROR'),
          })
          throw new PortfolioListsStorageError(
            'Unable to preserve first-sync backup before write',
            'portfolio_lists_backup_failed',
            error
          )
        }
      }

      const unchanged =
        !isFirstFile && canonicalListsJson(existingRaw) === canonicalListsJson(merged)
      if (unchanged) {
        logger?.info?.('[portfolio-lists] synced', {
          portfolioId: pid,
          changed: false,
          watchlistCount: existingNormalized.watchlist.length,
          tradeLogCount: existingNormalized.tradeLog.length,
          thesesCount: existingNormalized.theses.length,
          deletedCount: Object.keys(existingNormalized.watchlistDeleted || {}).length,
        })
        return {
          lists: existingNormalized,
          changed: false,
          version: current?.versionToken ?? null,
        }
      }

      // Final pre-write safety check before touching the authoritative file.
      assertNoUnexpectedDataLoss(existingNormalized, merged)

      // Preserve the pre-write state once per Taipei calendar day.
      if (!isFirstFile) {
        const dayKey = `backup-${pid}-daily-${formatTaipeiDate(now)}.json`
        try {
          await ensureBackupWrittenOnce(dayKey, existingRaw, storeOptions)
        } catch (error) {
          logger?.error?.('[portfolio-lists] daily backup write failed', {
            portfolioId: pid,
            errorCode: String(error?.code || error?.name || 'BACKUP_ERROR'),
          })
          throw new PortfolioListsStorageError(
            'Unable to preserve daily backup before write',
            'portfolio_lists_backup_failed',
            error
          )
        }
      }

      let writeResult
      try {
        writeResult = await writePortfolioListsIfVersion(pid, merged, expectedVersion, storeOptions)
      } catch (error) {
        if (isVersionConflict(error) && attempt < MAX_CAS_ATTEMPTS) {
          logger?.warn?.('[portfolio-lists] cas retry', { portfolioId: pid, attempt })
          continue
        }
        logger?.error?.('[portfolio-lists] write failed', {
          portfolioId: pid,
          attempt,
          errorCode: String(error?.code || error?.name || 'WRITE_ERROR'),
        })
        throw new PortfolioListsStorageError(
          'Unable to persist merged portfolio lists',
          'portfolio_lists_write_failed',
          error
        )
      }

      logger?.info?.('[portfolio-lists] synced', {
        portfolioId: pid,
        changed: true,
        watchlistCount: merged.watchlist.length,
        tradeLogCount: merged.tradeLog.length,
        thesesCount: merged.theses.length,
        deletedCount: Object.keys(merged.watchlistDeleted || {}).length,
      })
      return {
        lists: merged,
        changed: true,
        version: writeResult?.versionToken ?? null,
      }
    }

    throw new PortfolioListsStorageError(
      'Unable to persist merged portfolio lists after retries',
      'portfolio_lists_conflict_exhausted'
    )
  })
}
