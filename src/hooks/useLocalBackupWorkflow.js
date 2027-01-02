import { captureClientDiagnostic } from '../lib/runtimeLogger.js'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { z } from 'zod'
import {
  ACTIVE_PORTFOLIO_KEY,
  CURRENT_SCHEMA_VERSION,
  OWNER_PORTFOLIO_ID,
  PORTFOLIO_ALIAS_TO_SUFFIX,
  PORTFOLIOS_KEY,
  PORTFOLIO_VIEW_MODE,
  SCHEMA_VERSION_KEY,
  STATUS_MESSAGE_TIMEOUT_MS,
  STORAGE_KEYS,
  VIEW_MODE_KEY,
} from '../constants.js'
import { API_ENDPOINTS } from '../lib/apiEndpoints.js'
import { APP_DIALOG_MESSAGES, APP_ERROR_MESSAGES, APP_TOAST_MESSAGES } from '../lib/appMessages.js'
import {
  ME_THESES_KEY,
  ME_TRADE_LOG_KEY,
  ME_WATCHLIST_DELETED_KEY,
  ME_WATCHLIST_KEY,
  broadcastThesesSync,
  readMeLists,
  readStorageJsonWithBackup,
} from '../lib/portfolioListsLocal.js'
import {
  EMPTY_PORTFOLIO_LISTS,
  isValidPortfolioListsShape,
  mergeLists,
  stripLegacySampleWatchlist,
  thesisKey,
  timeOf,
  tradeKey,
  watchKey,
} from '../lib/portfolioListsMerge.js'
import { requestPortfolioListsSync, setBackupImportReviewOpen } from '../lib/portfolioListsSync.js'
import {
  captureBackupImportRaw,
  commitBackupImportPlan,
  excludeProvenEquivalentCandidates,
  findBackupImportDrift,
  findSidecarOverwriteCandidates,
  orderBackupImportEntries,
} from '../lib/backupImportPlan.js'
import { PORTFOLIO_READING_FIELDS } from './usePortfolioReadingsRuntime.js'
import { isInvalidQtyLike } from '../lib/holdingDisplayMetrics.js'
import { normalizeHoldings } from '../lib/holdings.js'
import { parseFormattedNumber } from '../lib/numericUtils.js'
import { resolveViewMode } from '../lib/viewModeContract.js'
import {
  HOLDINGS_SYNC_SCHEMA_VERSION,
  readHoldingsSyncMeta,
  releaseUnsavedTradeBatches,
  writeHoldingsSyncMeta,
} from '../lib/holdingsSync.js'
import { createTrustedPublicError, publicErrorMessage } from '../lib/safeErrorMessage.js'
import { todayStorageDate } from '../lib/datetime.js'
import {
  buildPortfoliosFromStorage,
  canonicalizeEncryptedPortfolioStorage,
  collectPortfolioBackupStorageForExport,
  downloadJson,
  ensurePortfolioRegistry,
  getEncryptedSidecarKeyForPortfolioStorageKey,
  normalizeImportedStorageKey,
  normalizeBackupStorage,
  readSyncAt,
  pfKey,
} from '../lib/portfolioUtils.js'

const MAX_BACKUP_IMPORT_BYTES = 2 * 1024 * 1024

const JsonValueSchema = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(JsonValueSchema),
    z.record(z.string(), JsonValueSchema),
  ])
)

const BackupStorageSchema = z.record(z.string(), JsonValueSchema)
const BackupThesesMapSchema = z.record(z.string(), z.array(JsonValueSchema))
const BackupDeletedMapSchema = z.record(z.string(), z.record(z.string(), z.string()))

function collectBackupListsMeta(portfolios = []) {
  /** @type {Record<string, any[]>} */
  const theses = {}
  const pids = new Set([
    OWNER_PORTFOLIO_ID,
    ...(Array.isArray(portfolios) ? portfolios.map((p) => String(p?.id || '').trim()) : []),
  ])
  for (const pid of pids) {
    if (!pid) continue
    const key = `${STORAGE_KEYS.THESIS}-${pid}`
    const rows =
      pid === OWNER_PORTFOLIO_ID ? readMeLists().theses : readStorageJsonWithBackup(key, [])
    if (Array.isArray(rows) && rows.length > 0) {
      theses[pid] = rows
    }
  }
  const meDeleted = readMeLists().watchlistDeleted
  const watchlistDeleted =
    meDeleted && Object.keys(meDeleted).length > 0 ? { [OWNER_PORTFOLIO_ID]: meDeleted } : {}
  return { theses, watchlistDeleted }
}

async function fetchHostMeListsForBackupMerge() {
  if (typeof fetch !== 'function') return EMPTY_PORTFOLIO_LISTS
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  const timeoutId = controller ? setTimeout(() => controller.abort(), 8_000) : null
  try {
    const response = await fetch(API_ENDPOINTS.PORTFOLIO_LISTS, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      ...(controller ? { signal: controller.signal } : {}),
      body: JSON.stringify({
        portfolioId: OWNER_PORTFOLIO_ID,
        lists: EMPTY_PORTFOLIO_LISTS,
        first: false,
      }),
    })
    if (!response?.ok) return EMPTY_PORTFOLIO_LISTS
    const payload = await response.json().catch(() => null)
    return isValidPortfolioListsShape(payload?.lists) ? payload.lists : EMPTY_PORTFOLIO_LISTS
  } catch {
    return EMPTY_PORTFOLIO_LISTS
  } finally {
    if (timeoutId != null) clearTimeout(timeoutId)
  }
}

function countAddedAndSkippedOnMerge({ localLists, backupLists, mergedLists }) {
  const localWatch = new Set(localLists.watchlist.map(watchKey))
  const localTheses = new Set(localLists.theses.map(thesisKey))
  const localTradeCounts = new Map()
  for (const row of localLists.tradeLog) {
    const key = tradeKey(row)
    localTradeCounts.set(key, (localTradeCounts.get(key) || 0) + 1)
  }

  let addedCount = 0
  for (const row of mergedLists.watchlist) {
    if (!localWatch.has(watchKey(row))) addedCount += 1
  }
  for (const row of mergedLists.theses) {
    if (!localTheses.has(thesisKey(row))) addedCount += 1
  }
  const mergedTradeCounts = new Map()
  for (const row of mergedLists.tradeLog) {
    const key = tradeKey(row)
    mergedTradeCounts.set(key, (mergedTradeCounts.get(key) || 0) + 1)
  }
  for (const [key, count] of mergedTradeCounts.entries()) {
    const before = localTradeCounts.get(key) || 0
    if (count > before) addedCount += count - before
  }

  const skippedCodes = new Set()
  const mergedWatchCodes = new Set(mergedLists.watchlist.map(watchKey))
  for (const row of stripLegacySampleWatchlist(backupLists.watchlist)) {
    const code = watchKey(row)
    if (!code || mergedWatchCodes.has(code)) continue
    const deletedAt = mergedLists.watchlistDeleted?.[code]
    if (deletedAt && timeOf(deletedAt) > timeOf(row?.updatedAt)) {
      skippedCodes.add(code)
    }
  }

  return { addedCount, skippedDeletedCount: skippedCodes.size }
}

function formatBytes(bytes = 0) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

function extractRawBackupStorage(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  if (payload.storage && typeof payload.storage === 'object' && !Array.isArray(payload.storage)) {
    return payload.storage
  }
  if (payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)) {
    return payload.data
  }
  return payload
}

export function validateBackupImportPayload(payload, options = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw createTrustedPublicError(APP_ERROR_MESSAGES.backupUnrecognizedData)
  }

  const appName = String(payload.app || '').trim()
  if (appName && appName !== 'portfolio-dashboard') {
    throw createTrustedPublicError(APP_ERROR_MESSAGES.backupUnsupportedApp(appName))
  }

  if (payload.version != null && parseFormattedNumber(payload.version) !== 1) {
    throw createTrustedPublicError(APP_ERROR_MESSAGES.backupUnsupportedVersion(payload.version))
  }

  const rawStorage = extractRawBackupStorage(payload)
  const parsedStorage = BackupStorageSchema.safeParse(rawStorage)
  if (!parsedStorage.success) {
    throw createTrustedPublicError(APP_ERROR_MESSAGES.backupInvalidShape)
  }

  const unsafeKeys = Object.keys(parsedStorage.data).filter(
    (key) => !normalizeImportedStorageKey(key)
  )
  if (unsafeKeys.length > 0) {
    throw createTrustedPublicError(APP_ERROR_MESSAGES.backupUnsafeKeys(unsafeKeys))
  }

  const schemaVersion = parseFormattedNumber(parsedStorage.data[SCHEMA_VERSION_KEY])
  if (schemaVersion == null || !Number.isSafeInteger(schemaVersion) || schemaVersion < 0) {
    throw createTrustedPublicError(APP_ERROR_MESSAGES.backupSchemaMissing)
  }
  if (schemaVersion > CURRENT_SCHEMA_VERSION) {
    throw createTrustedPublicError(APP_ERROR_MESSAGES.backupSchemaTooNew(schemaVersion))
  }

  const normalizedStorage = normalizeBackupStorage({ storage: parsedStorage.data })
  if (!normalizedStorage || Object.keys(normalizedStorage).length === 0) {
    throw createTrustedPublicError(APP_ERROR_MESSAGES.backupUnrecognizedData)
  }

  const importedPortfolioMeta = Array.isArray(normalizedStorage[PORTFOLIOS_KEY])
    ? normalizedStorage[PORTFOLIOS_KEY]
    : []
  const marketQuotes = options?.marketQuotes ?? null
  const holdingsSuffix = `-${PORTFOLIO_ALIAS_TO_SUFFIX.holdings}`
  const holdingsEntries = Object.entries(normalizedStorage)
    .filter(([key]) => key.endsWith(holdingsSuffix))
    .map(([key, value]) => {
      if (
        !Array.isArray(value) ||
        value.some((row) => !row || typeof row !== 'object' || Array.isArray(row)) ||
        (value.length > 0 && normalizeHoldings(value, marketQuotes).length === 0)
      ) {
        throw createTrustedPublicError(APP_ERROR_MESSAGES.backupInvalidShape)
      }
      const pid = key.startsWith('pf-') ? key.slice(3, -holdingsSuffix.length) : ''
      const portfolioMeta =
        importedPortfolioMeta.find((item) => String(item?.id || '').trim() === pid) ||
        (pid ? { id: pid } : null)
      const isInsiderKey = resolveViewMode({ portfolio: portfolioMeta }) === 'insider-compressed'
      return { rows: value, isInsiderKey }
    })

  const invalidQtyLabels = []
  let hideInvalidQtyCodes = Boolean(options?.aggregateOnly)
  for (const { rows, isInsiderKey } of holdingsEntries) {
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue
      if (isInvalidQtyLike(row) || typeof row.qty === 'boolean') {
        if (isInsiderKey) hideInvalidQtyCodes = true
        const code = String(row.code || '').trim()
        const name = String(row.name || code).trim() || code
        invalidQtyLabels.push(code ? `${name}(${code})` : name || '未知標的')
      }
    }
  }
  if (invalidQtyLabels.length > 0) {
    throw createTrustedPublicError(
      APP_ERROR_MESSAGES.backupInvalidHoldingQty(invalidQtyLabels, {
        aggregateOnly: hideInvalidQtyCodes,
      })
    )
  }

  const duplicateLabels = []
  let hideDuplicateCodes = Boolean(options?.aggregateOnly)
  for (const { rows, isInsiderKey } of holdingsEntries) {
    const seenCodes = new Set()
    const reportedCodes = new Set()
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue
      const code = String(row.code || '')
        .trim()
        .toUpperCase()
      if (!code) continue
      if (seenCodes.has(code)) {
        if (isInsiderKey) hideDuplicateCodes = true
        if (!reportedCodes.has(code)) {
          reportedCodes.add(code)
          const name = String(row.name || code).trim() || code
          duplicateLabels.push(name !== code ? `${name}(${code})` : code)
        }
      } else {
        seenCodes.add(code)
      }
    }
  }
  if (duplicateLabels.length > 0) {
    throw createTrustedPublicError(
      APP_ERROR_MESSAGES.backupDuplicateHoldingCodes(duplicateLabels, {
        aggregateOnly: hideDuplicateCodes,
      })
    )
  }

  const parsedTheses =
    payload.theses !== undefined ? BackupThesesMapSchema.safeParse(payload.theses) : null
  const parsedDeleted =
    payload.watchlistDeleted !== undefined
      ? BackupDeletedMapSchema.safeParse(payload.watchlistDeleted)
      : null

  return {
    normalizedStorage,
    schemaVersion,
    rawKeyCount: Object.keys(parsedStorage.data).length,
    theses: parsedTheses?.success ? parsedTheses.data : {},
    watchlistDeleted: parsedDeleted?.success ? parsedDeleted.data : {},
  }
}

// Notes/history values come from the same owner record that authorizes them, so an
// owner settle that React has not committed yet cannot pair a new grant with an old value.
const OWNER_VALUE_FIELDS = new Set(['portfolioNotes', 'analysisHistory'])
const CONFLICT_FIELD_LABELS = {
  portfolioNotes: '筆記',
  analysisHistory: '分析歷史',
  dailyReport: '日報',
}

/** Click-time capture of what may replace collector candidates for the active pid.
 * Readings fields need an existing owner record (no lazy-created ghost) and canPersist;
 * the daily report needs its own local entry for this pid. Others keep the old overlay. */
function captureActiveBackupOverlay({ pid, liveSnapshot, readingsOwner, dailyReportWrite }) {
  const overlay = []
  const hasRecord = Boolean(readingsOwner?.getSnapshot().byPortfolio[pid])
  for (const [alias, liveValue] of Object.entries(liveSnapshot || {})) {
    const suffix = PORTFOLIO_ALIAS_TO_SUFFIX[alias]
    if (!suffix || liveValue === undefined) continue
    let value = liveValue
    if (PORTFOLIO_READING_FIELDS.includes(alias)) {
      if (!hasRecord || !readingsOwner.canPersist(pid, alias)) continue
      if (OWNER_VALUE_FIELDS.has(alias)) value = readingsOwner.getPortfolio(pid).legacy[alias]
    } else if (alias === 'dailyReport') {
      if (dailyReportWrite?.source !== 'local' || dailyReportWrite.portfolioId !== pid) continue
      value = dailyReportWrite.value
    }
    if (value !== undefined) overlay.push([alias, value])
  }
  return overlay
}

function isEmptyIncomingValue(alias, value) {
  if (value === null) return true
  if (Array.isArray(value)) return value.length === 0
  if (alias === 'portfolioNotes' && value && typeof value === 'object')
    return Object.values(value).every((item) => item === '')
  return false
}

function describeImportConflicts(conflicts, importedPortfolios, plan) {
  const fieldOrder = Object.keys(CONFLICT_FIELD_LABELS)
  const ordered = [...conflicts].sort(
    (a, b) => fieldOrder.indexOf(a.alias) - fieldOrder.indexOf(b.alias)
  )
  return ordered.map((conflict) => {
    const portfolio = importedPortfolios.find((item) => item.id === conflict.pid)
    return {
      portfolioName: portfolio?.name || conflict.pid,
      fieldLabel: CONFLICT_FIELD_LABELS[conflict.alias] || conflict.alias,
      incomingEmpty: isEmptyIncomingValue(conflict.alias, plan[conflict.plainKey]),
    }
  })
}

/** @param {Record<string, any>} options */
export function useLocalBackupWorkflow({
  portfolios = [],
  activePortfolioId = OWNER_PORTFOLIO_ID,
  viewMode = PORTFOLIO_VIEW_MODE,
  marketQuotes = null,
  requestConfirmation = async () => true,
  applyPortfolioSnapshot = () => {},
  portfolioTransitionRef = {
    current: { isHydrating: false, fromPid: activePortfolioId, toPid: activePortfolioId },
  },
  cloudSyncStateRef = { current: { enabled: false, syncedAt: 0 } },
  setPortfolios = () => {},
  setActivePortfolioId = () => {},
  setViewMode = () => {},
  setCloudSync = () => {},
  flashSaved = () => {},
  liveSnapshot = {},
  readingsOwner = null,
  dailyReportWrite = null,
  readPortfolioSnapshot = null,
  importPause = null,
}) {
  const backupFileInputRef = useRef(null)
  const importInFlightRef = useRef(false)
  // Success needs the React commit that carries the applied snapshot, not just the setters:
  // the marker is set in the same flushSync batch and recorded by the commit's layout effect.
  const [importCommit, setImportCommit] = useState(0)
  const committedImportRef = useRef({ importId: 0, pid: null })
  useLayoutEffect(() => {
    committedImportRef.current = { importId: importCommit, pid: activePortfolioId }
  }, [activePortfolioId, importCommit])

  const exportLocalBackup = useCallback(async () => {
    if (importPause?.isPaused()) {
      flashSaved(APP_TOAST_MESSAGES.backupImportPaused, STATUS_MESSAGE_TIMEOUT_MS.LONG)
      return
    }
    const pid = activePortfolioId
    const overlay = captureActiveBackupOverlay({
      pid,
      liveSnapshot,
      readingsOwner,
      dailyReportWrite,
    })
    // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
    try {
      const collected = await collectPortfolioBackupStorageForExport()
      let storage = collected.storage
      storage[PORTFOLIOS_KEY] = portfolios
      storage[ACTIVE_PORTFOLIO_KEY] = pid
      storage[VIEW_MODE_KEY] = viewMode
      storage[SCHEMA_VERSION_KEY] = CURRENT_SCHEMA_VERSION

      for (const [alias, value] of overlay) {
        const storageKey = pfKey(pid, PORTFOLIO_ALIAS_TO_SUFFIX[alias])
        const encryptedKey = getEncryptedSidecarKeyForPortfolioStorageKey(storageKey)
        if (encryptedKey) delete storage[encryptedKey]
        storage[storageKey] = value
      }
      storage = canonicalizeEncryptedPortfolioStorage(storage)

      if (Object.keys(storage).length === 0) {
        flashSaved(APP_TOAST_MESSAGES.backupNoExportableData)
        return
      }

      // B5 / B-T6: theses & watchlistDeleted live at top level (NEVER inside `storage`)
      // so pre-wave3 builds still pass `unsafeKeys` validation when restoring a backup.
      const { theses, watchlistDeleted } = collectBackupListsMeta(portfolios)

      downloadJson(`portfolio-backup-${todayStorageDate()}.json`, {
        version: 1,
        app: 'portfolio-dashboard',
        exportedAt: new Date().toISOString(),
        origin: window.location.origin,
        storage,
        theses,
        watchlistDeleted,
        unverifiedEncryptedSidecars: collected.unverifiedEncryptedSidecars,
        warnings: collected.warnings,
      })
      flashSaved(APP_TOAST_MESSAGES.backupExported)
    } catch (error) {
      captureClientDiagnostic('backup-export-failed', new Error('backup-export-failed'), {
        errorName: error?.name ?? 'unknown',
      })
      flashSaved(APP_TOAST_MESSAGES.backupExportFailed)
    }
  }, [
    activePortfolioId,
    dailyReportWrite,
    flashSaved,
    importPause,
    liveSnapshot,
    portfolios,
    readingsOwner,
    viewMode,
  ])

  const importLocalBackup = useCallback(
    async (event) => {
      const file = event?.target?.files?.[0]
      if (event?.target) {
        event.target.value = ''
      }
      if (!file) return

      if (importPause?.isPaused()) {
        flashSaved(APP_TOAST_MESSAGES.backupImportPaused, STATUS_MESSAGE_TIMEOUT_MS.LONG)
        return
      }

      if (Number(file.size) > MAX_BACKUP_IMPORT_BYTES) {
        flashSaved(
          APP_TOAST_MESSAGES.backupImportFailed(
            APP_ERROR_MESSAGES.backupTooLarge(formatBytes(MAX_BACKUP_IMPORT_BYTES))
          ),
          STATUS_MESSAGE_TIMEOUT_MS.LONG
        )
        return
      }

      if (importInFlightRef.current) return
      importInFlightRef.current = true
      // B9 / B-T10: hold host-lists replies during the entire confirm/review/commit flow
      // so an arriving sync response cannot mutate storage and trigger `findBackupImportDrift`.
      setBackupImportReviewOpen(true)
      let nextPid = activePortfolioId
      // 'review' → nothing written; 'writing' → may be partial; 'written' → screen not updated.
      let phase = 'review'
      // Memoize file parse + host fetch so pressing「下一步」runs it once while the button is busy.
      let preparePromise = null
      const prepareImportPlan = () => {
        if (!preparePromise) {
          preparePromise = (async () => {
            const text = await file.text()
            const parsed = JSON.parse(text)
            const activePortfolio =
              (Array.isArray(portfolios)
                ? portfolios.find((item) => String(item?.id || '').trim() === activePortfolioId)
                : null) || (activePortfolioId ? { id: activePortfolioId } : null)
            const aggregateOnly =
              resolveViewMode({ portfolio: activePortfolio }) === 'insider-compressed'
            const validated = validateBackupImportPayload(parsed, { aggregateOnly, marketQuotes })
            const plan = { ...validated.normalizedStorage }
            const importedPortfolios = buildPortfoliosFromStorage(plan)
            // Final normalization runs before review so the equality check sees the written value.
            for (const key of Object.keys(plan)) {
              if (!key.endsWith(`-${PORTFOLIO_ALIAS_TO_SUFFIX.holdings}`)) continue
              plan[key] = normalizeHoldings(plan[key], marketQuotes)
            }
            // Fetch host BEFORE reading localStorage so edits made while waiting are never lost.
            const hostMeLists = await fetchHostMeListsForBackupMerge()
            return { validated, plan, importedPortfolios, hostMeLists }
          })()
        }
        return preparePromise
      }
      // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
      try {
        const confirmed = await requestConfirmation({
          ...APP_DIALOG_MESSAGES.importBackup(file.name || '', formatBytes(file.size)),
          busyLabel: '正在讀主機上的清單…',
          onBeforeConfirm: prepareImportPlan,
        })
        if (!confirmed) return

        const { validated, plan, importedPortfolios, hostMeLists } = await prepareImportPlan()

        // Three-way merge for owner (`me`) lists synchronously in the same turn as
        // `captureBackupImportRaw` (zero awaits in between) so concurrent edits survive or drift-abort.
        const localMeLists = readMeLists()
        const backupMeLists = {
          schemaVersion: 1,
          watchlist: Array.isArray(plan[ME_WATCHLIST_KEY]) ? plan[ME_WATCHLIST_KEY] : [],
          watchlistDeleted:
            validated.watchlistDeleted?.[OWNER_PORTFOLIO_ID] &&
            typeof validated.watchlistDeleted[OWNER_PORTFOLIO_ID] === 'object'
              ? validated.watchlistDeleted[OWNER_PORTFOLIO_ID]
              : {},
          tradeLog: Array.isArray(plan[ME_TRADE_LOG_KEY]) ? plan[ME_TRADE_LOG_KEY] : [],
          theses: Array.isArray(validated.theses?.[OWNER_PORTFOLIO_ID])
            ? validated.theses[OWNER_PORTFOLIO_ID]
            : [],
        }
        const mergedMe = mergeLists(mergeLists(localMeLists, hostMeLists), backupMeLists)
        const mergeStats = countAddedAndSkippedOnMerge({
          localLists: localMeLists,
          backupLists: backupMeLists,
          mergedLists: mergedMe,
        })
        if (
          Object.hasOwn(plan, ME_WATCHLIST_KEY) ||
          mergedMe.watchlist.length > 0 ||
          localMeLists.watchlist.length > 0
        ) {
          plan[ME_WATCHLIST_KEY] = mergedMe.watchlist
        }
        if (
          Object.hasOwn(plan, ME_TRADE_LOG_KEY) ||
          mergedMe.tradeLog.length > 0 ||
          localMeLists.tradeLog.length > 0
        ) {
          plan[ME_TRADE_LOG_KEY] = mergedMe.tradeLog
        }
        if (Object.keys(mergedMe.watchlistDeleted).length > 0) {
          plan[ME_WATCHLIST_DELETED_KEY] = mergedMe.watchlistDeleted
        }
        if (mergedMe.theses.length > 0 || Object.hasOwn(validated.theses, OWNER_PORTFOLIO_ID)) {
          plan[ME_THESES_KEY] = mergedMe.theses
        }
        // B1: non-`me` theses remain full-replace when present in backup.
        for (const [pid, rows] of Object.entries(validated.theses || {})) {
          if (pid === OWNER_PORTFOLIO_ID || !Array.isArray(rows)) continue
          plan[`${STORAGE_KEYS.THESIS}-${pid}`] = rows
        }

        plan[PORTFOLIOS_KEY] = importedPortfolios
        plan[ACTIVE_PORTFOLIO_KEY] =
          typeof plan[ACTIVE_PORTFOLIO_KEY] === 'string' &&
          importedPortfolios.some((item) => item.id === plan[ACTIVE_PORTFOLIO_KEY])
            ? plan[ACTIVE_PORTFOLIO_KEY]
            : OWNER_PORTFOLIO_ID
        plan[VIEW_MODE_KEY] = PORTFOLIO_VIEW_MODE
        plan[SCHEMA_VERSION_KEY] = CURRENT_SCHEMA_VERSION
        const entries = orderBackupImportEntries(plan)
        const captured = captureBackupImportRaw(localStorage, entries)
        const capturedOwnerActive = readingsOwner?.getSnapshot().activePortfolioId ?? null
        const candidates = findSidecarOverwriteCandidates(entries, captured)
        const conflicts = await excludeProvenEquivalentCandidates(candidates, { entries, captured })

        const ownerHoldingsKey = pfKey(OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX.holdings)
        const willSyncOwnerHoldingsToCloud =
          Boolean(cloudSyncStateRef.current?.enabled) && Array.isArray(plan[ownerHoldingsKey])
        const finalConfirmed = await requestConfirmation(
          APP_DIALOG_MESSAGES.importBackupReview({
            fileName: file.name || '',
            sizeLabel: formatBytes(file.size),
            schemaVersion: validated.schemaVersion,
            keyCount: validated.rawKeyCount,
            portfolioCount: importedPortfolios.length,
            conflicts: describeImportConflicts(conflicts, importedPortfolios, plan),
            willSyncOwnerHoldingsToCloud,
          })
        )
        if (!finalConfirmed) return

        // Re-check after every await, before the first write: no reader, another import,
        // an unfinished edit, or any captured byte/scope change aborts with nothing written.
        if (
          typeof readPortfolioSnapshot !== 'function' ||
          !readingsOwner ||
          !importPause ||
          importPause.isPaused() ||
          importPause.hasPendingEdit() ||
          findBackupImportDrift(localStorage, captured) !== null ||
          (readingsOwner.getSnapshot().activePortfolioId ?? null) !== capturedOwnerActive
        ) {
          flashSaved(APP_TOAST_MESSAGES.backupImportAborted, STATUS_MESSAGE_TIMEOUT_MS.LONG)
          return
        }

        const importId = importPause.pause()
        phase = 'writing'
        portfolioTransitionRef.current = {
          isHydrating: true,
          fromPid: activePortfolioId,
          toPid: plan[ACTIVE_PORTFOLIO_KEY],
        }
        const commit = commitBackupImportPlan(localStorage, { entries, captured })
        if (commit.status !== 'committed') {
          captureClientDiagnostic(
            'backup-import-write-failed',
            new Error('backup-import-write-failed'),
            { status: commit.status, step: commit.step }
          )
          flashSaved(APP_TOAST_MESSAGES.backupImportPartial, STATUS_MESSAGE_TIMEOUT_MS.LONG)
          return
        }
        phase = 'written'
        if (Array.isArray(plan[ownerHoldingsKey])) {
          const before = readHoldingsSyncMeta(OWNER_PORTFOLIO_ID)
          releaseUnsavedTradeBatches(OWNER_PORTFOLIO_ID, 'all')
          writeHoldingsSyncMeta(OWNER_PORTFOLIO_ID, {
            schemaVersion: HOLDINGS_SYNC_SCHEMA_VERSION,
            baseVersion: before?.baseVersion ?? null,
            baseFingerprint: before?.baseFingerprint ?? '[]',
            dirty: true,
            conflict: before?.conflict ?? null,
          })
        }

        const registry = await ensurePortfolioRegistry()
        nextPid = registry.activePortfolioId
        // The owner reader settles the owner from the imported storage; never fall back to
        // an owner-less load, which would leave the owner on the pre-import record.
        const snapshot = await readPortfolioSnapshot(nextPid)
        if (
          !snapshot?.readToken ||
          !readingsOwner.isSnapshotCurrent(snapshot.readToken, snapshot.readings?.dataVersion)
        ) {
          flashSaved(APP_TOAST_MESSAGES.backupImportNotReflected, STATUS_MESSAGE_TIMEOUT_MS.LONG)
          return
        }

        let applied
        flushSync(() => {
          setPortfolios(registry.portfolios)
          setActivePortfolioId(nextPid)
          setViewMode(registry.viewMode)
          // The imported targets win over a target commit made during the read (N1);
          // other callers keep the stale-read guard.
          applied = applyPortfolioSnapshot({
            ...snapshot,
            targetReadIdentity: undefined,
            portfolioId: nextPid,
          })
          if (applied !== false) setImportCommit(importId)
        })
        if (
          applied === false ||
          committedImportRef.current.importId !== importId ||
          committedImportRef.current.pid !== nextPid
        ) {
          flashSaved(APP_TOAST_MESSAGES.backupImportNotReflected, STATUS_MESSAGE_TIMEOUT_MS.LONG)
          return
        }
        importPause.resume(importId)
        broadcastThesesSync(OWNER_PORTFOLIO_ID)
        if (nextPid !== OWNER_PORTFOLIO_ID) broadcastThesesSync(nextPid)
        // Release the review gate before triggering immediate post-import sync (B-fix-3 #2).
        setBackupImportReviewOpen(false, { skipResync: true })
        // B9: backup import writes directly to localStorage; trigger host sync immediately.
        requestPortfolioListsSync({ immediate: true })

        const cloudEnabled =
          registry.viewMode === PORTFOLIO_VIEW_MODE && nextPid === OWNER_PORTFOLIO_ID
        cloudSyncStateRef.current = {
          enabled: cloudEnabled,
          syncedAt: cloudEnabled ? readSyncAt('pf-cloud-sync-at') : 0,
        }
        setCloudSync(cloudEnabled)

        flashSaved(
          APP_TOAST_MESSAGES.backupImported(entries.length, mergeStats),
          STATUS_MESSAGE_TIMEOUT_MS.LONG
        )
      } catch (error) {
        captureClientDiagnostic('backup-import-failed', new Error('backup-import-failed'), {
          errorName: error?.name ?? 'unknown',
        })
        if (phase === 'writing') {
          flashSaved(APP_TOAST_MESSAGES.backupImportPartial, STATUS_MESSAGE_TIMEOUT_MS.LONG)
          return
        }
        if (phase === 'written') {
          flashSaved(APP_TOAST_MESSAGES.backupImportNotReflected, STATUS_MESSAGE_TIMEOUT_MS.LONG)
          return
        }
        const detail =
          error instanceof SyntaxError
            ? APP_ERROR_MESSAGES.backupInvalidJson
            : publicErrorMessage(error, APP_ERROR_MESSAGES.backupInvalidJson)
        flashSaved(APP_TOAST_MESSAGES.backupImportFailed(detail), STATUS_MESSAGE_TIMEOUT_MS.LONG)
      } finally {
        importInFlightRef.current = false
        setBackupImportReviewOpen(false)
        portfolioTransitionRef.current = {
          isHydrating: false,
          fromPid: nextPid,
          toPid: nextPid,
        }
      }
    },
    [
      activePortfolioId,
      applyPortfolioSnapshot,
      cloudSyncStateRef,
      flashSaved,
      importPause,
      marketQuotes,
      portfolioTransitionRef,
      portfolios,
      readPortfolioSnapshot,
      readingsOwner,
      requestConfirmation,
      setActivePortfolioId,
      setCloudSync,
      setPortfolios,
      setViewMode,
    ]
  )

  return {
    backupFileInputRef,
    exportLocalBackup,
    importLocalBackup,
  }
}
