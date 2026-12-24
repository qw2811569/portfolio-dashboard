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
  VIEW_MODE_KEY,
} from '../constants.js'
import { APP_DIALOG_MESSAGES, APP_ERROR_MESSAGES, APP_TOAST_MESSAGES } from '../lib/appMessages.js'
import {
  captureBackupImportRaw,
  commitBackupImportPlan,
  excludeProvenEquivalentCandidates,
  findBackupImportDrift,
  findSidecarOverwriteCandidates,
  orderBackupImportEntries,
} from '../lib/backupImportPlan.js'
import { PORTFOLIO_READING_FIELDS } from './usePortfolioReadingsRuntime.js'
import { normalizeHoldings } from '../lib/holdings.js'
import {
  HOLDINGS_SYNC_SCHEMA_VERSION,
  readHoldingsSyncMeta,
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

function validateBackupImportPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw createTrustedPublicError(APP_ERROR_MESSAGES.backupUnrecognizedData)
  }

  const appName = String(payload.app || '').trim()
  if (appName && appName !== 'portfolio-dashboard') {
    throw createTrustedPublicError(APP_ERROR_MESSAGES.backupUnsupportedApp(appName))
  }

  if (payload.version != null && Number(payload.version) !== 1) {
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

  const schemaVersion = Number(parsedStorage.data[SCHEMA_VERSION_KEY])
  if (!Number.isFinite(schemaVersion)) {
    throw createTrustedPublicError(APP_ERROR_MESSAGES.backupSchemaMissing)
  }
  if (schemaVersion > CURRENT_SCHEMA_VERSION) {
    throw createTrustedPublicError(APP_ERROR_MESSAGES.backupSchemaTooNew(schemaVersion))
  }

  const normalizedStorage = normalizeBackupStorage({ storage: parsedStorage.data })
  if (!normalizedStorage || Object.keys(normalizedStorage).length === 0) {
    throw createTrustedPublicError(APP_ERROR_MESSAGES.backupUnrecognizedData)
  }

  return {
    normalizedStorage,
    schemaVersion,
    rawKeyCount: Object.keys(parsedStorage.data).length,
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

      downloadJson(`portfolio-backup-${todayStorageDate()}.json`, {
        version: 1,
        app: 'portfolio-dashboard',
        exportedAt: new Date().toISOString(),
        origin: window.location.origin,
        storage,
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

      const confirmed = await requestConfirmation(
        APP_DIALOG_MESSAGES.importBackup(file.name || '', formatBytes(file.size))
      )
      if (!confirmed) return

      let nextPid = activePortfolioId
      // 'review' → nothing written; 'writing' → may be partial; 'written' → screen not updated.
      let phase = 'review'
      // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
      try {
        const text = await file.text()
        const parsed = JSON.parse(text)
        const validated = validateBackupImportPayload(parsed)
        const plan = { ...validated.normalizedStorage }
        const importedPortfolios = buildPortfoliosFromStorage(plan)
        // Final normalization runs before review so the equality check sees the written value.
        for (const key of Object.keys(plan)) {
          if (!key.endsWith(`-${PORTFOLIO_ALIAS_TO_SUFFIX.holdings}`)) continue
          plan[key] = normalizeHoldings(plan[key], marketQuotes)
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

        const cloudEnabled =
          registry.viewMode === PORTFOLIO_VIEW_MODE && nextPid === OWNER_PORTFOLIO_ID
        cloudSyncStateRef.current = {
          enabled: cloudEnabled,
          syncedAt: cloudEnabled ? readSyncAt('pf-cloud-sync-at') : 0,
        }
        setCloudSync(cloudEnabled)

        flashSaved(
          APP_TOAST_MESSAGES.backupImported(entries.length),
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
