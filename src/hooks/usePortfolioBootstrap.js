import {
  createPortfolioEventOutcome,
  projectReadingStatus,
  PORTFOLIO_READING_FIELDS,
} from './usePortfolioReadingsRuntime.js'
import { useEffect } from 'react'
import { CLOUD_SYNC_TTL, OWNER_PORTFOLIO_ID } from '../constants.js'
import { APP_BOOTSTRAP_PHASE_COPY } from '../lib/appMessages.js'
import { API_ENDPOINTS } from '../lib/apiEndpoints.js'
import { isSameDailyReportVersion } from '../lib/dailyReportContract.js'
import { resolveRuntimeDailyReport } from '../lib/dailyReportRuntimeSelection.js'
import {
  arbitrateHoldingsBootstrap,
  clearConflictCloudHoldings,
  writeHoldingsPreMigrationBackup,
  hasStoredHoldingsKey,
  isHoldingsSyncPortfolioCurrent,
  mergeHoldingsTargetOrigin,
  readHoldingsSyncMeta,
  saveVersionedHoldings,
  setConflictCloudHoldings,
  writeHoldingsSyncMeta,
} from '../lib/holdingsSync.js'
import { isSeedFallbackHoldings, isUnverifiedBuiltInHoldings } from '../lib/portfolioUtils.js'
import {
  capturePageOpenTradeBatches,
  isHostSyncedPortfolio,
  readMeLists,
  recordHoldingsAlignedWithHost,
} from '../lib/portfolioListsLocal.js'
import { syncMePortfolioListsOnce } from '../lib/portfolioListsSync.js'
import { captureClientDiagnostic } from '../lib/runtimeLogger.js'
import { keepCalendarEvents } from '../lib/calendarEventMerge.js'
import { createImportEpochFetch } from './useBackupImportPause.js'

const BOOTSTRAP_RUN_COUNTER_KEY = '__PORTFOLIO_BOOTSTRAP_RUN_COUNTER__'

function ensureArray(value) {
  return Array.isArray(value) ? value : []
}

function getNow() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now()
  }
  return Date.now()
}

function getBootstrapRunId() {
  if (typeof window === 'undefined') return 1
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const next = Number(window[BOOTSTRAP_RUN_COUNTER_KEY] || 0) + 1
  window[BOOTSTRAP_RUN_COUNTER_KEY] = next
  return next
}

function markPerformance(label) {
  if (typeof performance === 'undefined' || typeof performance.mark !== 'function') return
  performance.mark(label)
}

function measurePerformance(label, startMark, endMark) {
  if (typeof performance === 'undefined' || typeof performance.measure !== 'function') return
  // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
  try {
    performance.measure(label, startMark, endMark)
  } catch {
    // best-effort diagnostics only
  }
}

function updateBootstrapState(setBootstrapState, runId, phase, elapsedMs) {
  const copy = APP_BOOTSTRAP_PHASE_COPY[phase] || APP_BOOTSTRAP_PHASE_COPY.starting
  setBootstrapState({
    phase,
    runId,
    elapsedMs: Math.round(elapsedMs),
    ...copy,
  })
}

function captureBootstrapPhase(runId, phase, startedAt, stepStartedAt, context = {}) {
  const elapsedMs = Math.round(getNow() - startedAt)
  const stepDurationMs = Math.round(getNow() - stepStartedAt)
  captureClientDiagnostic(
    'bootstrap-phase',
    {
      name: 'BootstrapPhase',
      message: APP_BOOTSTRAP_PHASE_COPY[phase]?.title || phase,
    },
    {
      runId,
      phase,
      elapsedMs,
      stepDurationMs,
      ...context,
    },
    { emitConsole: false, level: 'warn' }
  )
  return elapsedMs
}

/** @param {Record<string, any>} options */
export function usePortfolioBootstrap({
  readingsOwner = null,
  bootRuntimeRef,
  setReady = (..._args) => {},
  setBootstrapState = () => {},
  setCloudSync,
  cloudSyncStateRef,
  setHoldings,
  setStrategyBrain,
  setNewsEvents,
  setAnalysisHistory,
  setAnalysisHistoryStatus,
  setDailyReport,
  setResearchHistory,
  setResearchHistoryStatus,
  setHoldingsSyncConflict = () => {},
  restoreTabForPortfolio = () => {},
  migrateLegacyPortfolioStorageIfNeeded,
  seedDemoinsiderIfNeeded,
  ensurePortfolioRegistry,
  applyTradeBackfillPatchesIfNeeded,
  loadPortfolioSnapshot,
  readSyncAt,
  writeSyncAt,
  normalizeHoldings,
  buildHoldingPriceHints,
  getPortfolioFallback,
  savePortfolioData,
  normalizeStrategyBrain,
  normalizeNewsEvents,
  normalizeAnalysisHistoryEntries,
  normalizeDailyReportEntry,
  importPause = null,
}) {
  useEffect(() => {
    let cancelled = false

    const runBootstrap = async () => {
      const runtime = bootRuntimeRef.current
      if (!runtime) return
      // #1387: everything this run lands after ready (cloud answers, the backfill save,
      // the sync stamp, the cloud switch) carries authority from before any import. An
      // import that pauses after this capture voids it, also once that import resumes.
      const importEpoch = importPause ? importPause.captureEpoch() : null
      const importCurrent = () => !importPause || importPause.isEpochCurrent(importEpoch)
      const importFetch = createImportEpochFetch(importPause, importEpoch)

      const {
        activePortfolioId,
        marketPriceQuotes,
        applyPortfolioSnapshot,
        setPortfolios,
        setActivePortfolioId,
        setViewMode,
        portfolioTransitionRef,
        getCurrentHoldings,
      } = runtime

      portfolioTransitionRef.current = {
        isHydrating: true,
        fromPid: activePortfolioId,
        toPid: activePortfolioId,
      }

      const runId = getBootstrapRunId()
      const startedAt = getNow()
      let previousMark = `pf-bootstrap:${runId}:start`
      markPerformance(previousMark)
      updateBootstrapState(setBootstrapState, runId, 'starting', 0)
      const isStillActivePortfolio = (targetPid) => {
        if (cancelled) return false
        return bootRuntimeRef.current?.activePortfolioId === targetPid
      }

      // #1387: a terminal phase per run, so an observer can tell this run has finished.
      const finishRun = (phase, context) =>
        captureBootstrapPhase(runId, phase, startedAt, startedAt, context)

      const runStep = async (phase, work, context = {}) => {
        updateBootstrapState(setBootstrapState, runId, phase, getNow() - startedAt)
        const stepStartedAt = getNow()
        const stepMark = `pf-bootstrap:${runId}:${phase}`
        markPerformance(stepMark)
        const result = await work()
        measurePerformance(`pf-bootstrap:${runId}:${phase}`, previousMark, stepMark)
        previousMark = stepMark
        captureBootstrapPhase(runId, phase, startedAt, stepStartedAt, context)
        return result
      }

      await runStep('migrate-legacy', () => migrateLegacyPortfolioStorageIfNeeded())
      if (cancelled) return
      await runStep('seed-portfolio', () => seedDemoinsiderIfNeeded())
      if (cancelled) return
      const registry = await runStep('ensure-registry', () => ensurePortfolioRegistry())
      if (cancelled) return
      const pid = registry.activePortfolioId
      let snapshot = await runStep(
        'load-snapshot',
        async () => {
          const [activeSnapshot] = await Promise.all([
            loadPortfolioSnapshot(pid),
            ...registry.portfolios
              .filter((portfolio) => portfolio.id !== pid)
              .map((portfolio) =>
                readingsOwner
                  ? readingsOwner
                      .load(portfolio.id, { foreground: false, reason: 'overview-bootstrap' })
                      .catch(() => null)
                  : null
              ),
          ])
          return activeSnapshot
        },
        { pid }
      )
      if (cancelled || !snapshot) return
      capturePageOpenTradeBatches(
        pid,
        isHostSyncedPortfolio(pid) ? readMeLists().tradeLog : snapshot.tradeLog
      )

      updateBootstrapState(setBootstrapState, runId, 'hydrate-shell', getNow() - startedAt)
      setPortfolios(registry.portfolios)
      setActivePortfolioId(pid)
      setViewMode(registry.viewMode)
      applyPortfolioSnapshot({ ...snapshot, portfolioId: pid })
      restoreTabForPortfolio(pid)
      setReady(true)
      captureBootstrapPhase(runId, 'hydrate-shell', startedAt, startedAt, {
        pid,
        holdingsCount: Array.isArray(snapshot?.holdings) ? snapshot.holdings.length : 0,
      })
      updateBootstrapState(setBootstrapState, runId, 'ready', getNow() - startedAt)

      const backfillToken = readingsOwner?.begin(pid, PORTFOLIO_READING_FIELDS, {
        foreground: true,
        activatePortfolio: false,
        reason: 'backfill',
      })
      const postReadyBackfillStartedAt = getNow()
      const postReadyBackfillChanges = await applyTradeBackfillPatchesIfNeeded({
        fetchImpl: importFetch,
        canCommit: importCurrent,
      })
      captureBootstrapPhase(
        runId,
        'trade-backfill-post-ready',
        startedAt,
        postReadyBackfillStartedAt,
        {
          pid,
          changed: postReadyBackfillChanges,
          postReady: true,
        }
      )

      if (!cancelled && postReadyBackfillChanges > 0) {
        const refreshedSnapshot = await loadPortfolioSnapshot(pid, { readToken: backfillToken })
        if (isStillActivePortfolio(pid) && refreshedSnapshot) {
          snapshot = refreshedSnapshot
          applyPortfolioSnapshot({ ...snapshot, preserveCalendarEvents: true, portfolioId: pid })
        }
      }

      if (backfillToken && postReadyBackfillChanges === 0)
        readingsOwner.settle(
          backfillToken,
          Object.fromEntries(
            PORTFOLIO_READING_FIELDS.map((field) => [
              field,
              {
                ...(readingsOwner.getPortfolio(pid).fields[field]?.selected || {
                  status: 'failed',
                  errorCode: 'no-confirmed-source',
                }),
                portfolioId: pid,
                field,
              },
            ])
          ),
          { select: false }
        )
      // X0: an import since the capture ends this run before it begins new owner attempts,
      // closes the cloud the import may have opened, or loads anything.
      if (!importCurrent()) {
        finishRun('import-superseded', { pid, at: 'X0' })
        return
      }
      const lastCloudSyncAt = readSyncAt('pf-cloud-sync-at')
      const shouldSyncCloud =
        pid === OWNER_PORTFOLIO_ID &&
        (!lastCloudSyncAt || Date.now() - lastCloudSyncAt > CLOUD_SYNC_TTL)

      cloudSyncStateRef.current = {
        enabled: false,
        syncedAt: lastCloudSyncAt,
      }

      const cloudAttempts = new Map()
      const fetchField = async (field, property, url, options) => {
        const token = readingsOwner?.begin(pid, [field], {
          foreground: true,
          activatePortfolio: false,
          reason: 'bootstrap-cloud',
        })
        if (token) cloudAttempts.set(field, token)
        // eslint-disable-next-line codebase-rules/no-component-trycatch -- ticket=R2 reason=retain cloud transport failure
        try {
          const response = await fetch(url, options)
          if (response?.ok === false) throw new Error(`http-${response.status}`)
          const data = await response.json()
          const outcome = createPortfolioEventOutcome(pid, field, data?.[property], 'cloud')
          if (
            token &&
            outcome.status !== 'confirmed' &&
            !(field === 'holdings' && outcome.errorCode === 'seed-fallback')
          ) {
            readingsOwner.fail(token, 'invalid-field-value')
            return { [property]: null }
          }
          return data
        } catch (error) {
          if (token) readingsOwner.fail(token, error?.message || 'transport-failed')
          return { [property]: null }
        }
      }
      const canApplyField = (field) =>
        isStillActivePortfolio(pid) &&
        importCurrent() &&
        (!readingsOwner || readingsOwner.isCurrent(cloudAttempts.get(field), field))
      const acceptField = (field, value, select = true, version = null) =>
        !readingsOwner ||
        readingsOwner.acceptEvent(cloudAttempts.get(field), field, value, 'cloud', version, {
          select,
        })
      const applyBootstrapHoldingsSyncMeta = (meta) => {
        // Like the persistence timer, finish pid's save but project only to its screen.
        // Navigation updates the owner before React updates the runtime ref.
        if (
          !cancelled &&
          isHoldingsSyncPortfolioCurrent(
            pid,
            readingsOwner,
            bootRuntimeRef.current?.activePortfolioId
          )
        )
          setHoldingsSyncConflict(meta?.conflict || null)
      }

      const arbitrateCloudHoldings = async (cloudResponse) => {
        const cloudRows = cloudResponse?.holdings
        const hasVersion = Object.prototype.hasOwnProperty.call(cloudResponse || {}, 'version')
        if (!Array.isArray(cloudRows) || !hasVersion) {
          if (readingsOwner)
            readingsOwner.fail(cloudAttempts.get('holdings'), 'invalid-holdings-response')
          return null
        }
        if (!canApplyField('holdings')) return null

        const normalizedCloudHoldings = normalizeHoldings(
          cloudRows,
          marketPriceQuotes,
          buildHoldingPriceHints({
            analysisHistory: snapshot.analysisHistory,
            fallbackRows: getPortfolioFallback(pid, 'holdings-v2'),
          })
        )
        // Brand-new browser + host has no holdings file yet ({ holdings: [], version: null }):
        // keep showing the built-in fallback without persisting it locally or writing to host.
        if (
          !hasStoredHoldingsKey(pid) &&
          normalizedCloudHoldings.length === 0 &&
          cloudResponse.version == null
        ) {
          acceptField('holdings', cloudRows, false, cloudResponse.version)
          return null
        }
        const cloudAvailable =
          cloudResponse?.degraded !== true && cloudResponse?.storage?.writable !== false
        const currentHoldings = getCurrentHoldings?.()
        const liveLocalHoldings = Array.isArray(currentHoldings)
          ? currentHoldings
          : snapshot.holdings
        const currentSyncMeta = readHoldingsSyncMeta(pid)
        const isUntouchedBuiltInList =
          normalizedCloudHoldings.length > 0 &&
          isUnverifiedBuiltInHoldings(pid, liveLocalHoldings, currentSyncMeta)
        let arbitration = arbitrateHoldingsBootstrap({
          localHoldings: liveLocalHoldings,
          cloudHoldings: normalizedCloudHoldings,
          cloudVersion: cloudResponse.version,
          cloudAvailable,
          localKeyExists: !isUntouchedBuiltInList && hasStoredHoldingsKey(pid),
          localIsSeedFallback: isSeedFallbackHoldings(liveLocalHoldings),
          syncMeta: isUntouchedBuiltInList ? null : currentSyncMeta,
          tradeLog: isHostSyncedPortfolio(pid) ? readMeLists().tradeLog : [],
          tradeLogSynced: false,
          now: new Date().toISOString(),
        })
        if (arbitration.needsListsSync && isHostSyncedPortfolio(pid)) {
          const listsSync = await syncMePortfolioListsOnce({
            fetchImpl: importFetch,
            getActivePortfolioId: () => bootRuntimeRef.current?.activePortfolioId ?? pid,
            isPaused: () => !importCurrent(),
          })
          if (cancelled || !canApplyField('holdings')) return null
          if (
            listsSync?.ok === true &&
            !listsSync.discarded &&
            !listsSync.skipped &&
            Array.isArray(listsSync.lists?.tradeLog)
          ) {
            arbitration = arbitrateHoldingsBootstrap({
              localHoldings: liveLocalHoldings,
              cloudHoldings: normalizedCloudHoldings,
              cloudVersion: cloudResponse.version,
              cloudAvailable,
              localKeyExists: !isUntouchedBuiltInList && hasStoredHoldingsKey(pid),
              localIsSeedFallback: isSeedFallbackHoldings(liveLocalHoldings),
              syncMeta: isUntouchedBuiltInList ? null : currentSyncMeta,
              tradeLog: listsSync.lists.tradeLog,
              tradeLogSynced: true,
              now: new Date().toISOString(),
            })
          }
        }

        // F6/design §6: on the first (no-meta) arbitration, back up local rows before any adopt/conflict
        // so migration can never make pre-migration local edits unrecoverable.
        if (arbitration.migration) {
          writeHoldingsPreMigrationBackup(pid, liveLocalHoldings, new Date().toISOString())
        }

        if (arbitration.shouldAdoptCloud) {
          if (!acceptField('holdings', cloudRows, true, cloudResponse.version)) return null
          // Preserve cloud seed/user rows for legacy display, without certifying or writing failure.
          if (readingsOwner?.getPortfolio(pid).fields.holdings.latestAttempt?.status === 'failed') {
            if (isStillActivePortfolio(pid)) {
              snapshot.holdings = readingsOwner.getPortfolio(pid).legacy.holdings
              setHoldings(snapshot.holdings)
            }
            return arbitration
          }
          // No await: the meta and screen rows land in the same turn as the gate above.
          const adoptedCloudHoldings = mergeHoldingsTargetOrigin(
            normalizedCloudHoldings,
            liveLocalHoldings
          )
          clearConflictCloudHoldings(pid)
          savePortfolioData(pid, 'holdings-v2', adoptedCloudHoldings)
          writeHoldingsSyncMeta(pid, arbitration.nextMeta)
          recordHoldingsAlignedWithHost(
            pid,
            isHostSyncedPortfolio(pid) ? readMeLists().tradeLog : [],
            null,
            { adoptedCloud: true }
          )
          applyBootstrapHoldingsSyncMeta(arbitration.nextMeta)
          if (isStillActivePortfolio(pid)) {
            snapshot.holdings = adoptedCloudHoldings
            setHoldings(adoptedCloudHoldings)
          }
          return arbitration
        }

        const mergedLocalHoldings = mergeHoldingsTargetOrigin(
          liveLocalHoldings,
          normalizedCloudHoldings
        )
        if (mergedLocalHoldings !== liveLocalHoldings) {
          savePortfolioData(pid, 'holdings-v2', mergedLocalHoldings)
          if (isStillActivePortfolio(pid)) {
            snapshot.holdings = mergedLocalHoldings
            setHoldings(mergedLocalHoldings)
          }
        }
        acceptField('holdings', cloudRows, false, cloudResponse.version)
        if (
          arbitration.decision === 'conflict' &&
          arbitration.nextMeta?.conflict &&
          arbitration.nextMeta.conflict.kind !== 'same-holdings-trades'
        ) {
          setConflictCloudHoldings(pid, {
            cloudVersion: cloudResponse.version,
            cloudFingerprint: arbitration.nextMeta.conflict.cloudFingerprint,
            holdings: normalizedCloudHoldings,
          })
        } else if (
          arbitration.nextMeta?.conflict?.kind === 'same-holdings-trades' ||
          (arbitration.nextMeta && !arbitration.nextMeta.conflict)
        ) {
          clearConflictCloudHoldings(pid)
        }
        if (arbitration.shouldWriteMeta && arbitration.nextMeta) {
          writeHoldingsSyncMeta(pid, arbitration.nextMeta)
          applyBootstrapHoldingsSyncMeta(arbitration.nextMeta)
        } else if (
          arbitration.decision === 'conflict' &&
          arbitration.nextMeta?.conflict?.kind === 'same-holdings-trades'
        ) {
          applyBootstrapHoldingsSyncMeta(arbitration.nextMeta)
        }
        if (
          arbitration.decision === 'metadata-only' ||
          arbitration.quadrant === 'unchanged-clean'
        ) {
          recordHoldingsAlignedWithHost(
            pid,
            isHostSyncedPortfolio(pid) ? readMeLists().tradeLog : []
          )
        }
        if (arbitration.canAutoSave) {
          await saveVersionedHoldings({
            portfolioId: pid,
            holdings: mergedLocalHoldings,
            onMetaChange: applyBootstrapHoldingsSyncMeta,
            fetchImpl: importFetch,
            canCommit: importCurrent,
          })
        }
        return arbitration
      }

      if (pid !== OWNER_PORTFOLIO_ID) {
        setCloudSync(false)
        portfolioTransitionRef.current = {
          isHydrating: false,
          fromPid: pid,
          toPid: pid,
        }
        finishRun('run-finished', { pid, path: 'non-owner' })
        return
      }

      if (!shouldSyncCloud) {
        // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
        try {
          const cloudHoldings = await fetchField('holdings', 'holdings', API_ENDPOINTS.BRAIN, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'load-holdings' }),
          })

          if (!cancelled) await arbitrateCloudHoldings(cloudHoldings)
        } catch (error) {
          console.warn('[pf] cached cloud holdings refresh failed', error)
          // localStorage fallback keeps app usable offline
        }

        if (isStillActivePortfolio(pid) && importCurrent()) {
          cloudSyncStateRef.current = {
            enabled: true,
            syncedAt: readSyncAt('pf-cloud-sync-at'),
          }
          setCloudSync(true)
          portfolioTransitionRef.current = {
            isHydrating: false,
            fromPid: pid,
            toPid: pid,
          }
        }
        finishRun('run-finished', { pid, path: 'cached' })
        return
      }

      // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
      try {
        // Holdings 最重要，單獨 fetch 確保失敗不影響
        let cloudHoldings = { holdings: null }
        // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
        try {
          cloudHoldings = await fetchField('holdings', 'holdings', API_ENDPOINTS.BRAIN, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'load-holdings' }),
          })
        } catch (error) {
          console.warn('[pf] cloud holdings fetch failed', error)
        }
        // X1: the holdings load can span an import; stop before new attempts and loads.
        if (!importCurrent()) {
          finishRun('import-superseded', { pid, at: 'X1' })
          return
        }

        // 其他資料平行 fetch，個別失敗不影響整體
        const [cloudBrain, cloudEvents, cloudHistory, cloudResearch] = await Promise.all([
          fetch(`${API_ENDPOINTS.BRAIN}?action=brain`)
            .then((res) => res.json())
            .catch(() => ({ brain: null })),
          fetchField('newsEvents', 'events', API_ENDPOINTS.BRAIN, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'load-events' }),
          }),
          fetchField('analysisHistory', 'history', `${API_ENDPOINTS.BRAIN}?action=history`),
          fetchField('researchHistory', 'reports', API_ENDPOINTS.RESEARCH),
        ])
        if (cancelled) return

        if (cloudBrain.brain && !snapshot.strategyBrain && importCurrent()) {
          const normalizedBrain = normalizeStrategyBrain(cloudBrain.brain)
          savePortfolioData(pid, 'brain-v1', normalizedBrain)
          if (isStillActivePortfolio(pid)) {
            setStrategyBrain(normalizedBrain)
          }
        }

        const cloudEventRows = ensureArray(cloudEvents?.events)
        const currentEventReading = readingsOwner?.getPortfolio(pid).fields.newsEvents
        const hasLocalEvents = readingsOwner
          ? Boolean(
              currentEventReading?.selected?.value?.length ||
              currentEventReading?.selected?.source === 'live-edit' ||
              currentEventReading?.projectionKind === 'edited'
            )
          : Boolean(snapshot.newsEvents?.length)
        if (Array.isArray(cloudEvents?.events) && canApplyField('newsEvents') && !hasLocalEvents) {
          if (!acceptField('newsEvents', cloudEventRows)) return
          const normalizedEvents = normalizeNewsEvents(cloudEventRows)
          savePortfolioData(pid, 'news-events-v1', normalizedEvents)
          if (isStillActivePortfolio(pid)) {
            setNewsEvents((prev) => keepCalendarEvents(normalizedEvents, prev))
          }
        }

        if (Array.isArray(cloudEvents?.events) && canApplyField('newsEvents') && hasLocalEvents)
          acceptField('newsEvents', cloudEventRows, false)
        await arbitrateCloudHoldings(cloudHoldings)

        const cloudHistoryRows = ensureArray(cloudHistory?.history)
        if (Array.isArray(cloudHistory?.history) && canApplyField('analysisHistory')) {
          const uniqueHistory = normalizeAnalysisHistoryEntries([
            ...(readingsOwner
              ? readingsOwner.getPortfolio(pid).fields.analysisHistory?.selected?.value || []
              : snapshot.analysisHistory || []),
            ...cloudHistoryRows,
          ])
          if (!acceptField('analysisHistory', uniqueHistory)) return
          savePortfolioData(pid, 'analysis-history-v1', uniqueHistory)
          if (isStillActivePortfolio(pid)) {
            setAnalysisHistory(uniqueHistory)
            setAnalysisHistoryStatus(
              readingsOwner
                ? projectReadingStatus(readingsOwner.getPortfolio(pid).fields.analysisHistory)
                : { status: 'success', message: '' }
            )
          }
          writeSyncAt('pf-analysis-cloud-sync-at', Date.now())
          const nextDailyReport = resolveRuntimeDailyReport({
            dailyReport: snapshot.dailyReport,
            history: uniqueHistory,
            normalizeDailyReportEntry,
          })
          if (nextDailyReport && !isSameDailyReportVersion(nextDailyReport, snapshot.dailyReport)) {
            savePortfolioData(pid, 'daily-report-v1', nextDailyReport)
            if (isStillActivePortfolio(pid)) {
              snapshot.dailyReport = nextDailyReport
              setDailyReport(nextDailyReport)
            }
          }
        }

        const cloudResearchRows = ensureArray(cloudResearch?.reports)
        if (Array.isArray(cloudResearch?.reports) && canApplyField('researchHistory')) {
          const uniqueReports = [
            ...(readingsOwner
              ? readingsOwner.getPortfolio(pid).fields.researchHistory?.selected?.value || []
              : snapshot.researchHistory || []),
            ...cloudResearchRows,
          ]
            .filter(
              (report, index, rows) =>
                rows.findIndex((item) => item.timestamp === report.timestamp) === index
            )
            .sort((a, b) => b.timestamp - a.timestamp)
            .slice(0, 30)
          if (!acceptField('researchHistory', uniqueReports)) return
          savePortfolioData(pid, 'research-history-v1', uniqueReports)
          if (isStillActivePortfolio(pid)) {
            setResearchHistory(uniqueReports)
            setResearchHistoryStatus(
              readingsOwner
                ? projectReadingStatus(readingsOwner.getPortfolio(pid).fields.researchHistory)
                : { status: 'success', message: '' }
            )
          }
          writeSyncAt('pf-research-cloud-sync-at', Date.now())
        }

        if (importCurrent()) {
          const syncedAt = Date.now()
          writeSyncAt('pf-cloud-sync-at', syncedAt)
          if (isStillActivePortfolio(pid)) {
            cloudSyncStateRef.current = {
              enabled: true,
              syncedAt,
            }
            setCloudSync(true)
          }
        }
      } catch (syncErr) {
        console.warn('Cloud full sync failed, localStorage fallback:', syncErr)
      } finally {
        if (readingsOwner && isStillActivePortfolio(pid)) {
          setAnalysisHistoryStatus(
            projectReadingStatus(readingsOwner.getPortfolio(pid).fields.analysisHistory)
          )
          setResearchHistoryStatus(
            projectReadingStatus(readingsOwner.getPortfolio(pid).fields.researchHistory)
          )
        }
        // 無論 full sync 成功或失敗，都啟用 cloud sync 以確保後續改動能存上去
        // （匯入開始後除外：cloud 開不開由匯入決定）
        if (isStillActivePortfolio(pid) && importCurrent()) {
          cloudSyncStateRef.current = {
            enabled: true,
            syncedAt: cloudSyncStateRef.current.syncedAt || Date.now(),
          }
          setCloudSync(true)
        }
        if (isStillActivePortfolio(pid)) {
          portfolioTransitionRef.current = {
            isHydrating: false,
            fromPid: pid,
            toPid: pid,
          }
        }
        finishRun('run-finished', { pid, path: 'full-sync' })
      }
    }

    runBootstrap()

    return () => {
      cancelled = true
    }
  }, [
    readingsOwner,
    bootRuntimeRef,
    setReady,
    setBootstrapState,
    setCloudSync,
    cloudSyncStateRef,
    setHoldings,
    setStrategyBrain,
    setNewsEvents,
    setAnalysisHistory,
    setAnalysisHistoryStatus,
    setDailyReport,
    setResearchHistory,
    setResearchHistoryStatus,
    setHoldingsSyncConflict,
    restoreTabForPortfolio,
    migrateLegacyPortfolioStorageIfNeeded,
    seedDemoinsiderIfNeeded,
    ensurePortfolioRegistry,
    applyTradeBackfillPatchesIfNeeded,
    loadPortfolioSnapshot,
    readSyncAt,
    writeSyncAt,
    normalizeHoldings,
    buildHoldingPriceHints,
    getPortfolioFallback,
    savePortfolioData,
    normalizeStrategyBrain,
    normalizeNewsEvents,
    normalizeAnalysisHistoryEntries,
    normalizeDailyReportEntry,
    importPause,
  ])
}
