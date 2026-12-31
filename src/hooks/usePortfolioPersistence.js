import { carryCompletionLegacyTargets } from '../lib/completionLegacyTargets.js'
import { persistTargetSnapshot } from '../lib/portfolioUtils.js'
import { projectTargetConflicts } from '../lib/targetReportMerge.js'
import { projectReadingStatus, createPortfolioEventOutcome } from './usePortfolioReadingsRuntime.js'
import { readFieldOutcome, validationError } from '../lib/portfolioReadings.js'
import { useCallback, useEffect, useRef } from 'react'
import {
  CLOUD_SAVE_DEBOUNCE,
  CLOUD_SYNC_TTL,
  HISTORY_ENTRY_LIMIT,
  OWNER_PORTFOLIO_ID,
  PORTFOLIO_ALIAS_TO_SUFFIX,
  STATUS_MESSAGE_TIMEOUT_MS,
} from '../constants.js'
import { API_ENDPOINTS } from '../lib/apiEndpoints.js'
import { APP_TOAST_MESSAGES } from '../lib/appMessages.js'
import { getTaipeiClock, normalizeTradingDayKey } from '../lib/datetime.js'
import { resolveLastTradingDayKey } from '../lib/market.js'
import { createDataError, normalizeDataError } from '../lib/dataError.js'
import { STOCK_META } from '../seedData.js'
import { isSeedFallbackReference } from '../lib/portfolioUtils.js'
import { normalizeWatchlist } from '../lib/watchlistUtils.js'
import { readStoredWatchlist } from '../lib/watchlistSync.js'
import { isSameDailyReportVersion } from '../lib/dailyReportContract.js'
import { resolveRuntimeDailyReport } from '../lib/dailyReportRuntimeSelection.js'
import {
  acknowledgeSameHoldingsConflict,
  adoptCloudHoldingsLocally,
  clearConflictCloudHoldings,
  consumeImmediateHoldingsCloudSave,
  isHoldingsSyncPortfolioCurrent,
  markHoldingsSyncDirty,
  mergeHoldingsTargetOrigin,
  overwriteCloudHoldingsWithLocal,
  publishHoldingsCloudSyncStatus,
  readHoldingsSyncMeta,
  readStoredHoldingsForSync,
  registerHoldingsCloudSaveRuntime,
  saveVersionedHoldings,
  stableHashHoldingsForCloudSync,
} from '../lib/holdingsSync.js'
import {
  getPortfolioFieldStorageKey,
  subscribePortfolioRealtimeSync,
} from '../lib/portfolioRealtimeSync.js'
import { syncMePortfolioListsOnce } from '../lib/portfolioListsSync.js'
import {
  getEncryptedPortfolioFieldKey,
  migratePortfolioField,
  readPortfolioFieldWithMigration,
} from '../lib/localStorageCrypto.js'
import { useTrackedStocksSync } from './useTrackedStocksSync.js'
import { createImportEpochFetch } from './useBackupImportPause.js'

const POST_CLOSING_REPORT_MINUTES = 22 * 60 + 35
const POST_CONFIRMED_REPORT_MINUTES = 22 * 60 + 55
const POST_CLOSING_ANALYSIS_SYNC_TTL = 1000 * 60

/**
 * Pure helper for D4: determine whether we should bypass the 30-minute analysis
 * history cache TTL because today's closing report (past 22:35 Taipei) or
 * confirmed report (past 22:55 Taipei) is due.
 *
 * @param {{
 *   nowMs: number,
 *   lastAnalysisSyncAt: number,
 *   lastAttemptAt?: number,
 *   reportEntries?: any[],
 *   normalTtlMs?: number,
 *   waitingTtlMs?: number,
 * }} params
 */
export function shouldBypassAnalysisHistoryTtl({
  nowMs,
  lastAnalysisSyncAt,
  lastAttemptAt = 0,
  reportEntries = [],
  normalTtlMs = CLOUD_SYNC_TTL,
  waitingTtlMs = POST_CLOSING_ANALYSIS_SYNC_TTL,
}) {
  const clock = getTaipeiClock(new Date(nowMs))
  const lastTradingDay = resolveLastTradingDayKey(clock.marketDate)
  const validEntries = (Array.isArray(reportEntries) ? reportEntries : []).filter(Boolean)
  const latestReportDay = validEntries
    .map((entry) => normalizeTradingDayKey(entry?.marketDate || entry?.displayDate || entry?.date))
    .filter(Boolean)
    .sort()
    .at(-1)
  const latestForLastDay = lastTradingDay
    ? validEntries.find(
        (entry) =>
          normalizeTradingDayKey(entry?.marketDate || entry?.displayDate || entry?.date) ===
          lastTradingDay
      )
    : null
  const isConfirmed =
    latestForLastDay?.analysisStage === 't1-confirmed' ||
    latestForLastDay?.finmindConfirmation?.status === 'confirmed'

  const waitingForClosingReport = Boolean(
    lastTradingDay &&
    latestReportDay !== lastTradingDay &&
    clock.minutes >= POST_CLOSING_REPORT_MINUTES
  )
  const waitingForConfirmedReport = Boolean(
    lastTradingDay &&
    latestReportDay === lastTradingDay &&
    !isConfirmed &&
    clock.minutes >= POST_CONFIRMED_REPORT_MINUTES
  )

  if (waitingForClosingReport || waitingForConfirmedReport) {
    const cutoffMinutes = waitingForConfirmedReport
      ? POST_CONFIRMED_REPORT_MINUTES
      : POST_CLOSING_REPORT_MINUTES
    const cutoffHour = Math.floor(cutoffMinutes / 60)
    const cutoffMin = cutoffMinutes % 60
    const cutoffMs = Date.parse(
      `${clock.marketDate}T${String(cutoffHour).padStart(2, '0')}:${String(cutoffMin).padStart(2, '0')}:00+08:00`
    )
    // On a fresh reload/visit after the cutoff whose last sync predates today's cutoff, fetch immediately.
    if (lastAnalysisSyncAt < cutoffMs && !lastAttemptAt) {
      return { shouldFetch: true, waiting: true }
    }
    const lastCheckAt = Math.max(lastAnalysisSyncAt || 0, lastAttemptAt || 0)
    return {
      shouldFetch: !lastCheckAt || nowMs - lastCheckAt > waitingTtlMs,
      waiting: true,
    }
  }

  return {
    shouldFetch: !lastAnalysisSyncAt || nowMs - lastAnalysisSyncAt > normalTtlMs,
    waiting: false,
  }
}

function mergeResearchHistory(existingReports, incomingReports) {
  return [...(existingReports || []), ...(incomingReports || [])]
    .filter(
      (report, index, rows) =>
        rows.findIndex((item) => item.timestamp === report.timestamp) === index
    )
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, HISTORY_ENTRY_LIMIT)
}

function ensureArray(value) {
  return Array.isArray(value) ? value : []
}

function buildHistorySyncStatus(status = 'idle', message = '') {
  return { status, message }
}

function identityDailyReportEntry(value) {
  return value
}

export { stableHashHoldingsForCloudSync } from '../lib/holdingsSync.js'

async function fetchJsonOrThrow(url, options = {}, failureMessage = 'cloud sync failed') {
  const response = await fetch(url, options)
  if (!response.ok) {
    throw createDataError(response.status, failureMessage)
  }
  return response.json()
}

function resolveHistorySyncErrorMessage(error, fallbackMessage) {
  const normalizedError = normalizeDataError(error)
  if (normalizedError?.status === 'offline') return '網路連線不穩，稍後再試。'
  if (normalizedError?.status === 401) return '登入狀態已過期，重新整理後再試。'
  if (normalizedError?.status === 404) return '資料來源暫時不可用，晚點再試。'
  if (normalizedError?.status === '5xx') return '資料來源暫時不穩，請稍後重試。'
  return fallbackMessage
}

/** @param {string} [_message] */
function ignoreSavedMessage(_message) {}

// Stable default: the pause check sits in effect deps, so a fresh inline default would
// re-run every persistence effect on each render.
function backupImportNeverPaused() {
  return false
}

export function usePortfolioPersistence({
  targetStore = null,
  readingsOwner = null,
  activePortfolioId,
  canPersistPortfolioData,
  isBackupImportPaused = backupImportNeverPaused,
  backupImportPause = null,
  canUseCloud,
  cloudSync,
  tab,
  holdings,
  tradeLog,
  targets,
  fundamentals,
  watchlist,
  analystReports,
  reportRefreshMeta,
  holdingDossiers,
  newsEvents,
  analysisHistory,
  dailyReport,
  dailyReportWrite = null,
  reversalConditions,
  strategyBrain,
  brainValidation,
  researchHistory,
  portfolioNotes,
  marketPriceCache,
  marketPriceSync,
  setHoldingDossiers,
  setAnalysisHistory,
  setAnalysisHistoryStatus,
  setDailyReport,
  setResearchHistory,
  setResearchHistoryStatus,
  setHoldings = () => {},
  setHoldingsSyncConflict = () => {},
  setSaved = ignoreSavedMessage,
  notifySaved = null,
  cloudSyncStateRef,
  cloudSaveTimersRef,
  normalizeHoldings: _normalizeHoldings,
  savePortfolioData: savePortfolioDataUnpaused,
  buildHoldingDossiers,
  applyMarketQuotesToHoldings,
  normalizeHoldingDossiers,
  normalizeAnalysisHistoryEntries,
  normalizeDailyReportEntry = identityDailyReportEntry,
  readSyncAt,
  writeSyncAt,
}) {
  const activePortfolioIdRef = useRef(activePortfolioId)
  activePortfolioIdRef.current = activePortfolioId
  const lastAnalysisAttemptAtRef = useRef(0)

  useTrackedStocksSync({
    activePortfolioId,
    holdings,
    enabled: canPersistPortfolioData,
  })

  // #1387: while a backup import is paused, an effect or queued save scheduled from the
  // pre-import render must not write that old screen value over the imported storage.
  const savePortfolioData = useCallback(
    (...args) =>
      isBackupImportPaused() ? Promise.resolve(undefined) : savePortfolioDataUnpaused(...args),
    [isBackupImportPaused, savePortfolioDataUnpaused]
  )
  // #1387: work that captured a value or a request before an import paused must not land
  // after it, even once that import resumes; a capture made while paused is never current.
  const captureImportEpoch = useCallback(
    () => (backupImportPause ? backupImportPause.captureEpoch() : null),
    [backupImportPause]
  )
  const isImportEpochCurrent = useCallback(
    (epoch) =>
      backupImportPause ? backupImportPause.isEpochCurrent(epoch) : !isBackupImportPaused(),
    [backupImportPause, isBackupImportPaused]
  )

  const emitSaved = useCallback(
    (message, timeout = STATUS_MESSAGE_TIMEOUT_MS.DEFAULT) => {
      if (typeof notifySaved === 'function') {
        notifySaved(message, timeout)
        return
      }
      setSaved(message)
      if (timeout != null) {
        setTimeout(() => setSaved(''), timeout)
      }
    },
    [notifySaved, setSaved]
  )

  const scheduleCloudSave = useCallback(
    (action, data, successMsg) => {
      if (!cloudSyncStateRef.current.enabled) return

      clearTimeout(cloudSaveTimersRef.current[action])
      // The data is captured now; an import that pauses before this fires voids it.
      const epoch = captureImportEpoch()
      cloudSaveTimersRef.current[action] = setTimeout(async () => {
        if (!isImportEpochCurrent(epoch)) return
        // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
        try {
          const response = await fetch(API_ENDPOINTS.BRAIN, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action, data }),
          })
          if (response?.ok === false) {
            throw createDataError(response.status, `${action} cloud save failed`)
          }
          // Sent before the import, answered after it: the receipt is not the current state.
          if (!isImportEpochCurrent(epoch)) return
          const now = Date.now()
          cloudSyncStateRef.current.syncedAt = now
          writeSyncAt('pf-cloud-sync-at', now)
          if (successMsg) {
            emitSaved(successMsg, STATUS_MESSAGE_TIMEOUT_MS.BRIEF)
          }
        } catch {
          // best-effort cloud save; local state remains source of truth
        }
      }, CLOUD_SAVE_DEBOUNCE)
    },
    [
      captureImportEpoch,
      cloudSaveTimersRef,
      cloudSyncStateRef,
      emitSaved,
      isImportEpochCurrent,
      writeSyncAt,
    ]
  )

  const isCurrentHoldingsSyncPortfolio = useCallback(
    () =>
      isHoldingsSyncPortfolioCurrent(
        activePortfolioId,
        readingsOwner,
        activePortfolioIdRef.current
      ),
    [activePortfolioId, readingsOwner]
  )
  const applyHoldingsSyncMeta = useCallback(
    (meta) => {
      if (isCurrentHoldingsSyncPortfolio()) setHoldingsSyncConflict(meta?.conflict || null)
    },
    [isCurrentHoldingsSyncPortfolio, setHoldingsSyncConflict]
  )

  const markCloudSyncCompleted = useCallback(
    (successMsg = '') => {
      const now = Date.now()
      cloudSyncStateRef.current.syncedAt = now
      writeSyncAt('pf-cloud-sync-at', now)
      if (successMsg) emitSaved(successMsg, STATUS_MESSAGE_TIMEOUT_MS.BRIEF)
    },
    [cloudSyncStateRef, emitSaved, writeSyncAt]
  )

  const latestHoldingsRef = useRef(holdings)
  latestHoldingsRef.current = holdings
  const holdingsSaveSeqRef = useRef(0)

  const scheduleHoldingsCloudSave = useCallback(
    (data, { immediate = false } = {}) => {
      if (!cloudSyncStateRef.current.enabled) {
        if (immediate) {
          publishHoldingsCloudSyncStatus(
            activePortfolioId,
            activePortfolioId === OWNER_PORTFOLIO_ID ? 'pending' : 'local-only'
          )
        }
        return
      }

      clearTimeout(cloudSaveTimersRef.current['save-holdings'])
      const epoch = captureImportEpoch()
      const saveSeq = ++holdingsSaveSeqRef.current
      const runSave = async () => {
        if (!isImportEpochCurrent(epoch) || saveSeq !== holdingsSaveSeqRef.current) return
        // #1527 F6: finish the captured portfolio's save, but project its metadata and
        // receipt only while that portfolio is on screen (including a return to it).
        // The owner changes identity synchronously when navigation begins, before
        // React renders the new activePortfolioId. Standalone callers use the ref.
        const currentMeta = readHoldingsSyncMeta(activePortfolioId)
        if (currentMeta?.conflict) {
          applyHoldingsSyncMeta(currentMeta)
          publishHoldingsCloudSyncStatus(activePortfolioId, 'blocked')
          return
        }
        publishHoldingsCloudSyncStatus(activePortfolioId, 'saving')
        // The helper awaits a load before it may save, and commits meta after the reply;
        // the same epoch gates the actual send and every commit.
        const result = await saveVersionedHoldings({
          portfolioId: activePortfolioId,
          holdings: data,
          onMetaChange: applyHoldingsSyncMeta,
          fetchImpl: createImportEpochFetch(backupImportPause, epoch),
          syncLists:
            activePortfolioId === OWNER_PORTFOLIO_ID
              ? ({ fetchImpl: listsFetch }) =>
                  syncMePortfolioListsOnce({
                    fetchImpl: listsFetch,
                    getActivePortfolioId: () => activePortfolioIdRef.current,
                    isPaused: () => !isImportEpochCurrent(epoch),
                    reconcileHoldings: false,
                  })
              : null,
          canCommit: () => isImportEpochCurrent(epoch) && saveSeq === holdingsSaveSeqRef.current,
          canAdvanceBase: () => isImportEpochCurrent(epoch),
        })
        if (!isImportEpochCurrent(epoch) || saveSeq !== holdingsSaveSeqRef.current) return
        if (result?.status === 'saved' || result?.status === 'clean') {
          publishHoldingsCloudSyncStatus(activePortfolioId, 'saved')
          if (isCurrentHoldingsSyncPortfolio()) markCloudSyncCompleted()
        } else if (result?.status === 'conflict') {
          publishHoldingsCloudSyncStatus(activePortfolioId, 'blocked')
        } else if (result?.status !== 'superseded') {
          publishHoldingsCloudSyncStatus(activePortfolioId, 'failed')
        }
      }
      if (immediate) {
        void runSave()
        return
      }
      cloudSaveTimersRef.current['save-holdings'] = setTimeout(runSave, CLOUD_SAVE_DEBOUNCE)
    },
    [
      activePortfolioId,
      applyHoldingsSyncMeta,
      isCurrentHoldingsSyncPortfolio,
      backupImportPause,
      captureImportEpoch,
      cloudSaveTimersRef,
      cloudSyncStateRef,
      isImportEpochCurrent,
      markCloudSyncCompleted,
    ]
  )

  useEffect(
    () =>
      registerHoldingsCloudSaveRuntime(activePortfolioId, {
        isCloudEnabled: () => Boolean(cloudSyncStateRef.current.enabled),
        retry: () => {
          if (Array.isArray(latestHoldingsRef.current)) {
            scheduleHoldingsCloudSave(latestHoldingsRef.current, { immediate: true })
          }
        },
      }),
    [activePortfolioId, cloudSyncStateRef, scheduleHoldingsCloudSave]
  )

  // Wave 2 Review #3 & #5: auto-resend dirty owner holdings once cloud connects after boot,
  // or when returning to `me` after a save failed while another portfolio was active.
  // Transition-gated so a failing resend while staying on `me` does not loop.
  const isCloudSyncEnabled = Boolean(cloudSync ?? cloudSyncStateRef.current.enabled)
  const prevCloudEnabledRef = useRef(isCloudSyncEnabled)
  const prevPortfolioIdRef = useRef(activePortfolioId)

  useEffect(() => {
    const prevCloudEnabled = prevCloudEnabledRef.current
    const prevPortfolioId = prevPortfolioIdRef.current
    if (!canPersistPortfolioData) {
      if (activePortfolioId !== OWNER_PORTFOLIO_ID) {
        prevPortfolioIdRef.current = activePortfolioId
      }
      if (!isCloudSyncEnabled) {
        prevCloudEnabledRef.current = false
      }
      return
    }
    prevCloudEnabledRef.current = isCloudSyncEnabled
    prevPortfolioIdRef.current = activePortfolioId

    const cloudJustConnected = !prevCloudEnabled && isCloudSyncEnabled
    const returnedToOwner =
      prevPortfolioId !== OWNER_PORTFOLIO_ID && activePortfolioId === OWNER_PORTFOLIO_ID
    if (!cloudJustConnected && !returnedToOwner) return
    if (
      !isCloudSyncEnabled ||
      activePortfolioId !== OWNER_PORTFOLIO_ID ||
      !Array.isArray(latestHoldingsRef.current) ||
      isSeedFallbackReference(latestHoldingsRef.current)
    ) {
      return
    }
    if (!isCurrentHoldingsSyncPortfolio()) return
    const syncMeta = readHoldingsSyncMeta(activePortfolioId)
    if (syncMeta?.conflict) {
      setHoldingsSyncConflict(syncMeta.conflict)
    } else if (syncMeta?.dirty && syncMeta.baseVersion != null) {
      scheduleHoldingsCloudSave(latestHoldingsRef.current, { immediate: true })
    }
  }, [
    activePortfolioId,
    canPersistPortfolioData,
    isCloudSyncEnabled,
    isCurrentHoldingsSyncPortfolio,
    scheduleHoldingsCloudSave,
    setHoldingsSyncConflict,
  ])

  // Cloud-sync baseline per-portfolio. Suppresses redundant `save-holdings` POSTs
  // on read-only visits (hydration → identity re-render → market-quote merge), only
  // firing when user-editable fields actually change. Holdings perf Item 4
  // (Codex R1 + Qwen R3 reconciled to per-portfolio Map keyed on baseline hash).
  const holdingsCloudSyncBaselineRef = useRef(new Map())

  useEffect(() => {
    if (
      !canPersistPortfolioData ||
      !holdings ||
      (readingsOwner && !readingsOwner.canPersist(activePortfolioId, 'holdings'))
    )
      return
    if (isSeedFallbackReference(holdings)) return

    const baselineMap = holdingsCloudSyncBaselineRef.current
    const currentHash = stableHashHoldingsForCloudSync(holdings)
    const syncMeta = readHoldingsSyncMeta(activePortfolioId)
    const baseline = baselineMap.get(activePortfolioId)
    const immediate = consumeImmediateHoldingsCloudSave(activePortfolioId)

    if (syncMeta?.conflict) setHoldingsSyncConflict(syncMeta.conflict)

    if (
      syncMeta &&
      !syncMeta.dirty &&
      !syncMeta.conflict &&
      syncMeta.baseFingerprint === currentHash
    ) {
      baselineMap.set(activePortfolioId, currentHash)
      setHoldingsSyncConflict(null)
      savePortfolioData(activePortfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.holdings, holdings)
      if (immediate) publishHoldingsCloudSyncStatus(activePortfolioId, 'saved')
      return
    }

    if (!immediate) {
      if (Array.isArray(holdings) && holdings.length === 0) {
        // Capture empty baseline so that the user adding their first holding from
        // an empty portfolio is recognized as a mutation (not first hydration).
        if (baseline === undefined) {
          baselineMap.set(activePortfolioId, currentHash)
          savePortfolioData(activePortfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.holdings, holdings)
          if (syncMeta?.dirty && !syncMeta.conflict) scheduleHoldingsCloudSave(holdings)
          return
        }
      }

      if (baseline === undefined) {
        // First holdings observed for this portfolio in this session → capture
        // baseline and skip cloud save. Real user mutations will diverge from
        // this hash and trigger save below.
        baselineMap.set(activePortfolioId, currentHash)
        savePortfolioData(activePortfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.holdings, holdings)
        if (syncMeta?.dirty && !syncMeta.conflict) scheduleHoldingsCloudSave(holdings)
        return
      }
      if (baseline === currentHash) {
        savePortfolioData(activePortfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.holdings, holdings)
        return
      }
    }

    baselineMap.set(activePortfolioId, currentHash)
    const dirtyMeta = markHoldingsSyncDirty(activePortfolioId, holdings)
    setHoldingsSyncConflict(dirtyMeta.conflict)
    savePortfolioData(activePortfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.holdings, holdings)
    if (!dirtyMeta.conflict) scheduleHoldingsCloudSave(holdings, { immediate })
    else if (immediate) publishHoldingsCloudSyncStatus(activePortfolioId, 'blocked')
  }, [
    readingsOwner,
    activePortfolioId,
    canPersistPortfolioData,
    holdings,
    savePortfolioData,
    scheduleHoldingsCloudSave,
    setHoldingsSyncConflict,
  ])

  useEffect(() => {
    if (
      canPersistPortfolioData &&
      tradeLog &&
      (!readingsOwner || readingsOwner.canPersist(activePortfolioId, 'tradeLog'))
    )
      savePortfolioData(activePortfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.tradeLog, tradeLog)
  }, [readingsOwner, activePortfolioId, canPersistPortfolioData, tradeLog, savePortfolioData])

  const targetSaveQueueRef = useRef(Promise.resolve())
  const queueTargetSnapshot = useCallback(
    (pid, snapshot) => {
      const operation = targetSaveQueueRef.current.then(() =>
        persistTargetSnapshot(pid, snapshot, { saveImpl: savePortfolioData })
      )
      targetSaveQueueRef.current = operation.catch(() => {})
      return operation
    },
    [savePortfolioData]
  )
  const persistTargetTransaction = useCallback(
    (transaction) => {
      const pid = transaction.portfolioId
      const failure = {
        ...transaction,
        portfolioId: pid,
        persistedCount: 0,
        persistenceStatus: 'failed',
        conflictPersistenceStatus: transaction.conflicts.length ? 'failed' : 'not-needed',
      }
      if (
        !canPersistPortfolioData ||
        !pid ||
        ['invalid', 'stale-portfolio'].includes(transaction.status)
      )
        return Promise.resolve(failure)
      return queueTargetSnapshot(pid, transaction.nextState).then(
        () => ({
          ...transaction,
          portfolioId: pid,
          persistenceStatus: 'saved',
          // Count report observations; a rejected transaction only saves evidence.
          persistedCount: ['saved', 'unchanged'].includes(transaction.status)
            ? transaction.requestedCount
            : 0,
          conflictPersistenceStatus: transaction.conflicts.length ? 'saved' : 'not-needed',
        }),
        () => failure
      )
    },
    [canPersistPortfolioData, queueTargetSnapshot]
  )
  useEffect(() => {
    if (
      canPersistPortfolioData &&
      targets &&
      (!targetStore || targetStore.getIdentity().pid === activePortfolioId)
    ) {
      queueTargetSnapshot(activePortfolioId, targetStore?.getState() || targets).catch(() => {})
    }
  }, [activePortfolioId, canPersistPortfolioData, targets, targetStore, queueTargetSnapshot])

  useEffect(() => {
    if (canPersistPortfolioData && fundamentals)
      savePortfolioData(activePortfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.fundamentals, fundamentals)
  }, [activePortfolioId, canPersistPortfolioData, fundamentals, savePortfolioData])

  useEffect(() => {
    if (canPersistPortfolioData && watchlist) {
      const normalizedWatchlist = normalizeWatchlist(watchlist)
      const persistedWatchlist = readStoredWatchlist(activePortfolioId)

      if (JSON.stringify(persistedWatchlist) === JSON.stringify(normalizedWatchlist)) return
      savePortfolioData(activePortfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.watchlist, normalizedWatchlist)
    }
  }, [activePortfolioId, canPersistPortfolioData, watchlist, savePortfolioData])

  useEffect(() => {
    if (canPersistPortfolioData && analystReports) {
      savePortfolioData(activePortfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.analystReports, analystReports)
    }
  }, [activePortfolioId, analystReports, canPersistPortfolioData, savePortfolioData])

  useEffect(() => {
    if (canPersistPortfolioData && reportRefreshMeta) {
      savePortfolioData(activePortfolioId, 'report-refresh-meta-v1', reportRefreshMeta)
    }
  }, [activePortfolioId, canPersistPortfolioData, reportRefreshMeta, savePortfolioData])

  useEffect(() => {
    if (!canPersistPortfolioData || !holdings) return

    const nextDossiers = buildHoldingDossiers({
      holdings: applyMarketQuotesToHoldings(holdings, marketPriceCache?.prices),
      watchlist,
      targets,
      fundamentals,
      analystReports,
      newsEvents,
      researchHistory,
      strategyBrain,
      marketPriceCache,
      marketPriceSync,
      stockMeta: STOCK_META,
    }).map((dossier) =>
      projectTargetConflicts(
        carryCompletionLegacyTargets(
          dossier,
          holdingDossiers?.find((previous) => previous.code === dossier.code)
        ),
        targets?.[dossier.code]
      )
    )
    const prevJson = JSON.stringify(normalizeHoldingDossiers(holdingDossiers))
    const nextJson = JSON.stringify(nextDossiers)
    if (prevJson !== nextJson) {
      setHoldingDossiers(nextDossiers)
    }
  }, [
    readingsOwner,
    canPersistPortfolioData,
    holdings,
    holdingDossiers,
    marketPriceCache,
    marketPriceSync,
    newsEvents,
    researchHistory,
    strategyBrain,
    targets,
    fundamentals,
    watchlist,
    analystReports,
    buildHoldingDossiers,
    applyMarketQuotesToHoldings,
    normalizeHoldingDossiers,
    setHoldingDossiers,
  ])

  useEffect(() => {
    if (canPersistPortfolioData && holdingDossiers) {
      savePortfolioData(
        activePortfolioId,
        PORTFOLIO_ALIAS_TO_SUFFIX.holdingDossiers,
        holdingDossiers
      )
    }
  }, [activePortfolioId, canPersistPortfolioData, holdingDossiers, savePortfolioData])

  useEffect(() => {
    if (
      !canPersistPortfolioData ||
      !newsEvents ||
      (readingsOwner && !readingsOwner.canPersist(activePortfolioId, 'newsEvents'))
    )
      return
    savePortfolioData(activePortfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.newsEvents, newsEvents)
    scheduleCloudSave('save-events', newsEvents)
  }, [
    readingsOwner,
    activePortfolioId,
    canPersistPortfolioData,
    newsEvents,
    savePortfolioData,
    scheduleCloudSave,
  ])

  useEffect(() => {
    const historyReading = readingsOwner?.getPortfolio(activePortfolioId).fields.analysisHistory
    // Loaded/external projections already live in storage. Only save the committed
    // local edit; owner publication can precede the matching React state update.
    if (
      canPersistPortfolioData &&
      analysisHistory &&
      (!readingsOwner ||
        (historyReading?.projectionKind === 'edited' &&
          historyReading.selected?.value === analysisHistory))
    ) {
      savePortfolioData(
        activePortfolioId,
        PORTFOLIO_ALIAS_TO_SUFFIX.analysisHistory,
        analysisHistory
      )
    }
  }, [
    readingsOwner,
    activePortfolioId,
    analysisHistory,
    canPersistPortfolioData,
    savePortfolioData,
  ])

  const persistedDailyReportRef = useRef(null)
  useEffect(() => {
    if (
      !canPersistPortfolioData ||
      dailyReportWrite?.source !== 'local' ||
      dailyReportWrite.portfolioId !== activePortfolioId ||
      dailyReportWrite.value !== dailyReport ||
      persistedDailyReportRef.current === dailyReportWrite
    )
      return
    persistedDailyReportRef.current = dailyReportWrite
    savePortfolioData(activePortfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.dailyReport, dailyReport)
  }, [activePortfolioId, canPersistPortfolioData, dailyReport, dailyReportWrite, savePortfolioData])

  useEffect(() => {
    if (!canPersistPortfolioData || !activePortfolioId) return undefined
    let active = true
    const storage = {
      getItem: (key) => (active ? localStorage.getItem(key) : null),
      setItem: (key, value) => {
        if (active && !isBackupImportPaused()) localStorage.setItem(key, value)
      },
      removeItem: (key) => {
        if (active && !isBackupImportPaused()) localStorage.removeItem(key)
      },
    }
    // Re-read storage, never encrypt a possibly stale screen projection. The
    // shared reader authorizes repair only after a valid plaintext fallback.
    readPortfolioFieldWithMigration({
      storage,
      plainKey: getPortfolioFieldStorageKey(
        activePortfolioId,
        PORTFOLIO_ALIAS_TO_SUFFIX.dailyReport
      ),
      userIdentity: activePortfolioId,
      migratePlaintext: true,
    }).catch(() => {
      /* A migration failure must leave the readable copy available. */
    })
    return () => {
      active = false
    }
  }, [activePortfolioId, canPersistPortfolioData, dailyReportWrite, isBackupImportPaused])

  const portfolioListenerScopeRef = useRef(null)
  useEffect(() => {
    const scope = { portfolioId: activePortfolioId }
    portfolioListenerScopeRef.current = scope
    return () => {
      portfolioListenerScopeRef.current = null
    }
  }, [activePortfolioId])

  useEffect(() => {
    if (!activePortfolioId || typeof window === 'undefined') return undefined

    const historySuffix = PORTFOLIO_ALIAS_TO_SUFFIX.analysisHistory
    const dailySuffix = PORTFOLIO_ALIAS_TO_SUFFIX.dailyReport
    const historyKey = getPortfolioFieldStorageKey(activePortfolioId, historySuffix)
    const dailyKey = getPortfolioFieldStorageKey(activePortfolioId, dailySuffix)
    const historyEncryptedKey = getEncryptedPortfolioFieldKey(historyKey)
    const dailyEncryptedKey = getEncryptedPortfolioFieldKey(dailyKey)

    const applyPortfolioField = (suffix, value) => {
      if (suffix === historySuffix) {
        const normalizedHistory = normalizeAnalysisHistoryEntries(value)
        setAnalysisHistory(normalizedHistory)
        setAnalysisHistoryStatus(
          readingsOwner
            ? projectReadingStatus(
                readingsOwner.getPortfolio(activePortfolioId).fields.analysisHistory
              )
            : buildHistorySyncStatus('success')
        )
        const nextDailyReport = resolveRuntimeDailyReport({
          dailyReport,
          history: normalizedHistory,
          normalizeDailyReportEntry,
        })
        if (
          typeof setDailyReport === 'function' &&
          nextDailyReport &&
          !isSameDailyReportVersion(nextDailyReport, dailyReport)
        ) {
          setDailyReport(nextDailyReport)
        }
        return
      }

      if (suffix === dailySuffix && typeof setDailyReport === 'function') {
        const normalizedDailyReport = normalizeDailyReportEntry(value) || null
        const nextDailyReport = resolveRuntimeDailyReport({
          dailyReport: normalizedDailyReport,
          history: analysisHistory,
          normalizeDailyReportEntry,
        })
        setDailyReport(nextDailyReport || normalizedDailyReport)
      }
    }

    const unsubscribeBroadcast = subscribePortfolioRealtimeSync((payload) => {
      if (payload?.type !== 'portfolio-field') return
      if (String(payload.portfolioId || '').trim() !== String(activePortfolioId || '').trim())
        return
      if (readingsOwner && payload.suffix === historySuffix) {
        const token = readingsOwner.begin(activePortfolioId, ['analysisHistory'], {
          foreground: true,
          activatePortfolio: false,
          reason: 'realtime',
        })
        readingsOwner.acceptEvent(token, 'analysisHistory', payload.value, 'realtime', null, {
          projectionKind: 'external',
        })
        setAnalysisHistoryStatus(
          projectReadingStatus(readingsOwner.getPortfolio(activePortfolioId).fields.analysisHistory)
        )
        if (
          readingsOwner.getPortfolio(activePortfolioId).fields.analysisHistory.latestAttempt
            .status !== 'confirmed'
        )
          return
      }
      applyPortfolioField(payload.suffix, payload.value)
    })

    const applyStoredPortfolioField = async (suffix, key) => {
      const scope = portfolioListenerScopeRef.current
      if (suffix === historySuffix) {
        if (!readingsOwner) return
        const token = readingsOwner.begin(activePortfolioId, ['analysisHistory'], {
          foreground: true,
          activatePortfolio: false,
          reason: 'realtime-storage',
        })
        const outcome = await readFieldOutcome({
          portfolioId: activePortfolioId,
          field: 'analysisHistory',
        })
        if (
          !readingsOwner.settle(token, { analysisHistory: outcome }, { projectionKind: 'external' })
        )
          return
        setAnalysisHistoryStatus(
          projectReadingStatus(readingsOwner.getPortfolio(activePortfolioId).fields.analysisHistory)
        )
        if (outcome.status === 'confirmed')
          applyPortfolioField(
            suffix,
            readingsOwner.getPortfolio(activePortfolioId).legacy.analysisHistory
          )
        return
      }
      // The daily report has no owner token: bind this read to the import epoch at the
      // event, before the first await. History keeps its owner token above.
      const epoch = captureImportEpoch()
      const encrypted = await readPortfolioFieldWithMigration({
        // The migration decides at write time; a pause can start during its awaits.
        storage: {
          getItem: (storageKey) => localStorage.getItem(storageKey),
          setItem: (storageKey, value) => {
            if (!isBackupImportPaused()) localStorage.setItem(storageKey, value)
          },
          removeItem: (storageKey) => {
            if (!isBackupImportPaused()) localStorage.removeItem(storageKey)
          },
        },
        plainKey: key,
        userIdentity: activePortfolioId,
        migratePlaintext: true,
      })
      if (
        !scope ||
        scope.portfolioId !== activePortfolioId ||
        portfolioListenerScopeRef.current !== scope ||
        !isImportEpochCurrent(epoch)
      )
        return
      applyPortfolioField(
        suffix,
        encrypted.status === 'decrypted' || encrypted.status === 'plaintext'
          ? encrypted.value
          : null
      )
    }

    const handleStorageEvent = (event) => {
      if (event?.key === historyKey || event?.key === historyEncryptedKey) {
        return applyStoredPortfolioField(historySuffix, historyKey)
      }
      if (event?.key === dailyKey || event?.key === dailyEncryptedKey) {
        return applyStoredPortfolioField(dailySuffix, dailyKey)
      }
    }

    window.addEventListener('storage', handleStorageEvent)
    return () => {
      unsubscribeBroadcast()
      window.removeEventListener('storage', handleStorageEvent)
    }
  }, [
    readingsOwner,
    activePortfolioId,
    analysisHistory,
    captureImportEpoch,
    dailyReport,
    isBackupImportPaused,
    isImportEpochCurrent,
    normalizeAnalysisHistoryEntries,
    normalizeDailyReportEntry,
    setAnalysisHistory,
    setAnalysisHistoryStatus,
    setDailyReport,
  ])

  useEffect(() => {
    if (canPersistPortfolioData && reversalConditions) {
      savePortfolioData(
        activePortfolioId,
        PORTFOLIO_ALIAS_TO_SUFFIX.reversalConditions,
        reversalConditions
      )
    }
  }, [activePortfolioId, canPersistPortfolioData, reversalConditions, savePortfolioData])

  useEffect(() => {
    if (!canPersistPortfolioData || !strategyBrain) return
    savePortfolioData(activePortfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.strategyBrain, strategyBrain)
    scheduleCloudSave('save-brain', strategyBrain)
  }, [
    readingsOwner,
    activePortfolioId,
    canPersistPortfolioData,
    strategyBrain,
    savePortfolioData,
    scheduleCloudSave,
  ])

  useEffect(() => {
    if (canPersistPortfolioData && brainValidation) {
      savePortfolioData(activePortfolioId, 'brain-validation-v1', brainValidation)
    }
  }, [activePortfolioId, brainValidation, canPersistPortfolioData, savePortfolioData])

  useEffect(() => {
    const lastAnalysisSyncAt = readSyncAt('pf-analysis-cloud-sync-at')
    const nowMs = Date.now()
    const reportEntries = [dailyReport, ...(Array.isArray(analysisHistory) ? analysisHistory : [])]
    const { shouldFetch } = shouldBypassAnalysisHistoryTtl({
      nowMs,
      lastAnalysisSyncAt,
      lastAttemptAt: lastAnalysisAttemptAtRef.current || 0,
      reportEntries,
    })
    const shouldFetchAnalysis = canUseCloud && (tab === 'daily' || tab === 'log') && shouldFetch
    if (!shouldFetchAnalysis) return undefined
    const prevAttemptAt = lastAnalysisAttemptAtRef.current
    lastAnalysisAttemptAtRef.current = nowMs

    let active = true
    let settled = false
    const controller = typeof AbortController === 'function' ? new AbortController() : null

    const token = readingsOwner?.begin(activePortfolioId, ['analysisHistory'], {
      foreground: true,
      activatePortfolio: false,
      reason: 'ttl-history',
    })
    setAnalysisHistoryStatus(buildHistorySyncStatus('loading'))

    fetchJsonOrThrow(
      `${API_ENDPOINTS.BRAIN}?action=history`,
      { signal: controller?.signal },
      'analysis history sync failed'
    )
      .then((data) => {
        if (active) settled = true
        if (!active || (token && !readingsOwner.isCurrent(token, 'analysisHistory'))) return
        if (
          token &&
          createPortfolioEventOutcome(activePortfolioId, 'analysisHistory', data?.history, 'cloud')
            .status !== 'confirmed'
        ) {
          readingsOwner.fail(token, 'invalid-field-value')
          setAnalysisHistoryStatus(
            projectReadingStatus(
              readingsOwner.getPortfolio(activePortfolioId).fields.analysisHistory
            )
          )
          return
        }
        if (!Array.isArray(data?.history)) {
          // Malformed cloud history payload must never overwrite local analysis-history-v1.
          setAnalysisHistory((prev) => (Array.isArray(prev) ? prev : []))
          setAnalysisHistoryStatus(buildHistorySyncStatus('success'))
          writeSyncAt('pf-analysis-cloud-sync-at', Date.now())
          return
        }
        const historyRows = ensureArray(data?.history)
        const retainedHistory = token
          ? readingsOwner.getPortfolio(activePortfolioId).fields.analysisHistory?.selected?.value ||
            []
          : analysisHistory || []
        const uniqueHistory = normalizeAnalysisHistoryEntries([...retainedHistory, ...historyRows])
        if (token && !readingsOwner.acceptEvent(token, 'analysisHistory', uniqueHistory)) return
        const persistProjectedHistory = (projectedHistory) => {
          savePortfolioData(
            activePortfolioId,
            PORTFOLIO_ALIAS_TO_SUFFIX.analysisHistory,
            projectedHistory
          )
          const nextDailyReport = resolveRuntimeDailyReport({
            dailyReport,
            history: projectedHistory,
            normalizeDailyReportEntry,
          })
          if (nextDailyReport && !isSameDailyReportVersion(nextDailyReport, dailyReport)) {
            savePortfolioData(
              activePortfolioId,
              PORTFOLIO_ALIAS_TO_SUFFIX.dailyReport,
              nextDailyReport
            )
            if (typeof setDailyReport === 'function') {
              setDailyReport(nextDailyReport)
            }
          }
          return projectedHistory
        }
        persistProjectedHistory(uniqueHistory)
        if (token) {
          // Commit the accepted value synchronously; a later React updater must not
          // write an old request after an edit or a portfolio navigation.
          setAnalysisHistory(uniqueHistory)
        } else {
          setAnalysisHistory((prev) =>
            normalizeAnalysisHistoryEntries([...(prev || []), ...historyRows])
          )
        }
        setAnalysisHistoryStatus(
          token
            ? projectReadingStatus(
                readingsOwner.getPortfolio(activePortfolioId).fields.analysisHistory
              )
            : buildHistorySyncStatus('success')
        )
        writeSyncAt('pf-analysis-cloud-sync-at', Date.now())
      })
      .catch((error) => {
        if (active && error?.name !== 'AbortError') settled = true
        if (token)
          readingsOwner.fail(
            token,
            error?.name === 'AbortError' ? 'aborted' : error?.message || 'transport-failed'
          )
        if (
          !active ||
          error?.name === 'AbortError' ||
          (token && !readingsOwner.isCurrent(token, 'analysisHistory'))
        )
          return
        setAnalysisHistoryStatus(
          buildHistorySyncStatus(
            'error',
            resolveHistorySyncErrorMessage(error, '收盤分析歷史同步失敗，請稍後重試。')
          )
        )
      })

    return () => {
      active = false
      if (!settled && lastAnalysisAttemptAtRef.current === nowMs) {
        lastAnalysisAttemptAtRef.current = prevAttemptAt
      }
      if (token) readingsOwner.fail(token, 'aborted')
      controller?.abort()
    }
  }, [
    readingsOwner,
    analysisHistory,
    activePortfolioId,
    canUseCloud,
    dailyReport,
    tab,
    readSyncAt,
    setAnalysisHistory,
    setAnalysisHistoryStatus,
    normalizeAnalysisHistoryEntries,
    normalizeDailyReportEntry,
    savePortfolioData,
    setDailyReport,
    writeSyncAt,
  ])

  useEffect(() => {
    const lastResearchSyncAt = readSyncAt('pf-research-cloud-sync-at')
    const shouldFetchResearch =
      canUseCloud &&
      tab === 'research' &&
      (!lastResearchSyncAt || Date.now() - lastResearchSyncAt > CLOUD_SYNC_TTL)
    if (!shouldFetchResearch) return undefined

    let active = true
    const controller = typeof AbortController === 'function' ? new AbortController() : null

    const token = readingsOwner?.begin(activePortfolioId, ['researchHistory'], {
      foreground: true,
      activatePortfolio: false,
      reason: 'ttl-research',
    })
    setResearchHistoryStatus(buildHistorySyncStatus('loading'))

    fetchJsonOrThrow(
      API_ENDPOINTS.RESEARCH,
      { signal: controller?.signal },
      'research history sync failed'
    )
      .then((data) => {
        if (!active || (token && !readingsOwner.isCurrent(token, 'researchHistory'))) return
        if (
          token &&
          createPortfolioEventOutcome(activePortfolioId, 'researchHistory', data?.reports, 'cloud')
            .status !== 'confirmed'
        ) {
          readingsOwner.fail(token, 'invalid-field-value')
          setResearchHistoryStatus(
            projectReadingStatus(
              readingsOwner.getPortfolio(activePortfolioId).fields.researchHistory
            )
          )
          return
        }
        const reportRows = ensureArray(data?.reports)
        const uniqueReports = mergeResearchHistory(
          token
            ? readingsOwner.getPortfolio(activePortfolioId).fields.researchHistory?.selected
                ?.value || []
            : researchHistory,
          reportRows
        )
        if (token && !readingsOwner.acceptEvent(token, 'researchHistory', uniqueReports)) return
        setResearchHistory(uniqueReports)
        setResearchHistoryStatus(
          token
            ? projectReadingStatus(
                readingsOwner.getPortfolio(activePortfolioId).fields.researchHistory
              )
            : buildHistorySyncStatus('success')
        )
        savePortfolioData(
          activePortfolioId,
          PORTFOLIO_ALIAS_TO_SUFFIX.researchHistory,
          uniqueReports
        )
        writeSyncAt('pf-research-cloud-sync-at', Date.now())
      })
      .catch((error) => {
        if (token)
          readingsOwner.fail(
            token,
            error?.name === 'AbortError' ? 'aborted' : error?.message || 'transport-failed'
          )
        if (
          !active ||
          error?.name === 'AbortError' ||
          (token && !readingsOwner.isCurrent(token, 'researchHistory'))
        )
          return
        setResearchHistoryStatus(
          buildHistorySyncStatus(
            'error',
            resolveHistorySyncErrorMessage(error, '研究歷史同步失敗，請稍後重試。')
          )
        )
      })

    return () => {
      active = false
      if (token) readingsOwner.fail(token, 'aborted')
      controller?.abort()
    }
  }, [
    readingsOwner,
    activePortfolioId,
    canUseCloud,
    researchHistory,
    tab,
    readSyncAt,
    setResearchHistory,
    setResearchHistoryStatus,
    savePortfolioData,
    writeSyncAt,
  ])

  useEffect(() => {
    if (
      canPersistPortfolioData &&
      researchHistory &&
      (!readingsOwner || readingsOwner.canPersist(activePortfolioId, 'researchHistory'))
    ) {
      savePortfolioData(
        activePortfolioId,
        PORTFOLIO_ALIAS_TO_SUFFIX.researchHistory,
        researchHistory
      )
    }
  }, [
    readingsOwner,
    activePortfolioId,
    canPersistPortfolioData,
    researchHistory,
    savePortfolioData,
  ])

  useEffect(() => {
    const notesReading = readingsOwner?.getPortfolio(activePortfolioId).fields.portfolioNotes
    // Hydration and foreign-tab projections already live in storage. Writing them
    // back would replace a newer sidecar between load and this effect's commit.
    // Match the committed edit's value too: an owner publication can precede React state.
    if (
      canPersistPortfolioData &&
      portfolioNotes &&
      (!readingsOwner ||
        (notesReading?.projectionKind === 'edited' &&
          notesReading.selected?.value === portfolioNotes))
    ) {
      savePortfolioData(activePortfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.portfolioNotes, portfolioNotes)
    }
  }, [readingsOwner, activePortfolioId, canPersistPortfolioData, portfolioNotes, savePortfolioData])

  useEffect(() => {
    if (
      !canPersistPortfolioData ||
      !activePortfolioId ||
      !portfolioNotes ||
      (readingsOwner && !readingsOwner.canPersist(activePortfolioId, 'portfolioNotes'))
    )
      return
    const notesKey = getPortfolioFieldStorageKey(
      activePortfolioId,
      PORTFOLIO_ALIAS_TO_SUFFIX.portfolioNotes
    )
    let active = true
    const revision = readingsOwner?.getPortfolio(activePortfolioId).revision
    const notesSelected =
      readingsOwner?.getPortfolio(activePortfolioId).fields.portfolioNotes?.selected
    const canWrite = () =>
      active &&
      !isBackupImportPaused() &&
      (!readingsOwner || readingsOwner.getPortfolio(activePortfolioId).revision === revision)
    migratePortfolioField({
      storage: {
        getItem: (key) => localStorage.getItem(key),
        setItem: (key, value) => {
          if (canWrite()) localStorage.setItem(key, value)
        },
        removeItem: (key) => {
          if (canWrite()) localStorage.removeItem(key)
        },
      },
      plainKey: notesKey,
      userIdentity: activePortfolioId,
      isReadable: (value) => validationError('portfolioNotes', value) == null,
      replaceUnreadable: !readingsOwner || notesSelected?.degraded === true,
    }).catch(() => {
      /* encryption migration must not block existing localStorage rehydrate */
    })
    return () => {
      active = false
    }
  }, [
    readingsOwner,
    activePortfolioId,
    canPersistPortfolioData,
    isBackupImportPaused,
    portfolioNotes,
  ])

  const adoptCloudHoldings = useCallback(async () => {
    const actionSeq = ++holdingsSaveSeqRef.current
    const token = readingsOwner?.begin(activePortfolioId, ['holdings'], {
      foreground: true,
      activatePortfolio: false,
      reason: 'adopt-cloud',
    })
    const result = await adoptCloudHoldingsLocally({
      portfolioId: activePortfolioId,
      localHoldings: ensureArray(holdings),
      normalizeHoldings: (rows) => _normalizeHoldings(rows, marketPriceCache?.prices),
      persistHoldings: (rows) => {
        if (token && !readingsOwner.isCurrent(token, 'holdings')) throw new Error('superseded')
        return savePortfolioData(activePortfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.holdings, rows)
      },
      onMetaChange: applyHoldingsSyncMeta,
    })
    if (token && !readingsOwner.isCurrent(token, 'holdings')) return { status: 'superseded' }
    if (token && result.status !== 'adopted') readingsOwner.fail(token, result.status)
    if (result.status === 'adopted') {
      // Explicit adoption replaces the prior selection like a user edit; tagged seed stays failed.
      clearConflictCloudHoldings(activePortfolioId)
      if (token && !readingsOwner.edit(activePortfolioId, 'holdings', result.holdings))
        return { status: 'superseded' }
      setHoldings(result.holdings)
      if (actionSeq === holdingsSaveSeqRef.current) {
        publishHoldingsCloudSyncStatus(activePortfolioId, 'adopted')
      }
      markCloudSyncCompleted('已採用雲端持倉')
    } else if (result.status === 'deferred' && actionSeq === holdingsSaveSeqRef.current) {
      publishHoldingsCloudSyncStatus(activePortfolioId, 'failed')
    }
    return result
  }, [
    readingsOwner,
    _normalizeHoldings,
    activePortfolioId,
    applyHoldingsSyncMeta,
    holdings,
    markCloudSyncCompleted,
    marketPriceCache?.prices,
    savePortfolioData,
    setHoldings,
  ])

  const overwriteCloudWithLocal = useCallback(async () => {
    // #1387: the rows sent are the screen's rows at this click; an import that pauses after
    // it voids the forced save and its success claim (sent requests are not undone).
    const epoch = captureImportEpoch()
    if (!isImportEpochCurrent(epoch)) {
      emitSaved(APP_TOAST_MESSAGES.importPausedActionBlocked, STATUS_MESSAGE_TIMEOUT_MS.NOTICE)
      return { status: 'superseded' }
    }
    const sentHoldings = ensureArray(holdings)
    const sentHash = stableHashHoldingsForCloudSync(sentHoldings)
    const actionSeq = ++holdingsSaveSeqRef.current
    const result = await overwriteCloudHoldingsWithLocal({
      portfolioId: activePortfolioId,
      holdings: sentHoldings,
      onMetaChange: applyHoldingsSyncMeta,
      fetchImpl: createImportEpochFetch(backupImportPause, epoch),
      syncLists:
        activePortfolioId === OWNER_PORTFOLIO_ID
          ? ({ fetchImpl: listsFetch }) =>
              syncMePortfolioListsOnce({
                fetchImpl: listsFetch,
                getActivePortfolioId: () => activePortfolioIdRef.current,
                isPaused: () => !isImportEpochCurrent(epoch),
                reconcileHoldings: false,
              })
          : null,
      canCommit: () => isImportEpochCurrent(epoch),
    })
    if (!isImportEpochCurrent(epoch)) {
      emitSaved(
        APP_TOAST_MESSAGES.holdingsOverwriteImportSuperseded,
        STATUS_MESSAGE_TIMEOUT_MS.NOTICE
      )
      return result
    }
    if (result.status === 'saved' || result.status === 'clean') {
      clearConflictCloudHoldings(activePortfolioId)
      const isStillOnPortfolio = isCurrentHoldingsSyncPortfolio()
      const latestForPortfolio = isStillOnPortfolio
        ? ensureArray(latestHoldingsRef.current)
        : (readStoredHoldingsForSync(activePortfolioId) ?? sentHoldings)
      // Bring the target origins the host already had onto whatever is on this device now.
      const mergedLatest = Array.isArray(result.holdings)
        ? mergeHoldingsTargetOrigin(latestForPortfolio, result.holdings)
        : latestForPortfolio
      if (mergedLatest !== latestForPortfolio) {
        savePortfolioData(activePortfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.holdings, mergedLatest)
        if (isStillOnPortfolio) setHoldings(mergedLatest)
      }
      const hasNewerLocalHoldings = stableHashHoldingsForCloudSync(latestForPortfolio) !== sentHash
      if (hasNewerLocalHoldings) {
        markHoldingsSyncDirty(activePortfolioId, mergedLatest)
        if (isStillOnPortfolio) {
          scheduleHoldingsCloudSave(mergedLatest, { immediate: true })
          return result
        }
        const resendSeq = ++holdingsSaveSeqRef.current
        publishHoldingsCloudSyncStatus(activePortfolioId, 'saving')
        void saveVersionedHoldings({
          portfolioId: activePortfolioId,
          holdings: mergedLatest,
          onMetaChange: applyHoldingsSyncMeta,
          fetchImpl: createImportEpochFetch(backupImportPause, epoch),
          syncLists:
            activePortfolioId === OWNER_PORTFOLIO_ID
              ? ({ fetchImpl: listsFetch }) =>
                  syncMePortfolioListsOnce({
                    fetchImpl: listsFetch,
                    getActivePortfolioId: () => activePortfolioIdRef.current,
                    isPaused: () => !isImportEpochCurrent(epoch),
                    reconcileHoldings: false,
                  })
              : null,
          canCommit: () => isImportEpochCurrent(epoch) && resendSeq === holdingsSaveSeqRef.current,
        }).then((resendResult) => {
          if (!isImportEpochCurrent(epoch) || resendSeq !== holdingsSaveSeqRef.current) return
          if (resendResult?.status === 'saved' || resendResult?.status === 'clean') {
            publishHoldingsCloudSyncStatus(activePortfolioId, 'saved')
            if (isCurrentHoldingsSyncPortfolio()) markCloudSyncCompleted()
          } else if (resendResult?.status === 'conflict') {
            publishHoldingsCloudSyncStatus(activePortfolioId, 'blocked')
          } else if (resendResult?.status !== 'superseded') {
            publishHoldingsCloudSyncStatus(activePortfolioId, 'failed')
          }
        })
        return result
      }
      if (actionSeq === holdingsSaveSeqRef.current) {
        publishHoldingsCloudSyncStatus(activePortfolioId, 'saved')
      }
      if (isStillOnPortfolio) {
        markCloudSyncCompleted('已用本機持倉更新雲端')
      }
    } else if (result.status === 'conflict' && actionSeq === holdingsSaveSeqRef.current) {
      publishHoldingsCloudSyncStatus(activePortfolioId, 'blocked')
    } else if (result.status === 'deferred' && actionSeq === holdingsSaveSeqRef.current) {
      publishHoldingsCloudSyncStatus(activePortfolioId, 'failed')
    }
    return result
  }, [
    activePortfolioId,
    applyHoldingsSyncMeta,
    backupImportPause,
    captureImportEpoch,
    emitSaved,
    holdings,
    isImportEpochCurrent,
    isCurrentHoldingsSyncPortfolio,
    markCloudSyncCompleted,
    savePortfolioData,
    scheduleHoldingsCloudSave,
    setHoldings,
  ])

  const acknowledgeHoldingsConflict = useCallback(async () => {
    const epoch = captureImportEpoch()
    if (!isImportEpochCurrent(epoch)) {
      emitSaved(APP_TOAST_MESSAGES.importPausedActionBlocked, STATUS_MESSAGE_TIMEOUT_MS.NOTICE)
      return { status: 'superseded' }
    }
    const isStillOnPortfolio = isCurrentHoldingsSyncPortfolio()
    const currentHoldings = isStillOnPortfolio
      ? ensureArray(latestHoldingsRef.current)
      : (readStoredHoldingsForSync(activePortfolioId) ?? ensureArray(holdings))
    const result = acknowledgeSameHoldingsConflict({
      portfolioId: activePortfolioId,
      holdings: currentHoldings,
      onMetaChange: applyHoldingsSyncMeta,
    })
    holdingsCloudSyncBaselineRef.current.set(
      activePortfolioId,
      stableHashHoldingsForCloudSync(currentHoldings)
    )
    if (result.status === 'acknowledged') {
      if (result.needsSave) {
        if (isStillOnPortfolio) {
          scheduleHoldingsCloudSave(currentHoldings, { immediate: true })
        }
      } else {
        publishHoldingsCloudSyncStatus(activePortfolioId, 'saved')
        if (isStillOnPortfolio) {
          markCloudSyncCompleted()
        }
      }
    }
    return result
  }, [
    activePortfolioId,
    applyHoldingsSyncMeta,
    captureImportEpoch,
    emitSaved,
    holdings,
    isCurrentHoldingsSyncPortfolio,
    isImportEpochCurrent,
    markCloudSyncCompleted,
    scheduleHoldingsCloudSave,
  ])

  useEffect(
    () => () => {
      Object.values(cloudSaveTimersRef.current).forEach(clearTimeout)
    },
    [cloudSaveTimersRef]
  )

  return {
    persistTargetTransaction,
    adoptCloudHoldings,
    overwriteCloudWithLocal,
    acknowledgeHoldingsConflict,
  }
}
