import { normalizeHoldings, buildHoldingPriceHints } from '../lib/holdings.js'
import { useCallback, useMemo, useRef } from 'react'
import {
  ACTIVE_PORTFOLIO_KEY,
  OWNER_PORTFOLIO_ID,
  PORTFOLIO_ALIAS_TO_SUFFIX,
  PORTFOLIO_STORAGE_FIELDS,
  PORTFOLIO_VIEW_MODE,
  VIEW_MODE_KEY,
} from '../constants.js'
import { buildLivePortfolioSnapshot } from '../lib/appShellRuntime.js'
import {
  loadForPortfolio,
  getPortfolioFallback,
  projectHydratedDossierConflicts,
} from '../lib/portfolioUtils.js'
import { getPersistedMarketQuotes } from '../lib/market.js'
import { PORTFOLIO_READING_FIELDS, projectReadingStatus } from './usePortfolioReadingsRuntime.js'
import { resolveRuntimeDailyReport } from '../lib/dailyReportRuntimeSelection.js'
import { keepCalendarEvents } from '../lib/calendarEventMerge.js'

export function usePortfolioSnapshotRuntime({
  targetStore = null,
  readingsOwner = null,
  ready,
  marketPriceCache,
  cloudSyncStateRef,
  portfolioSetterRef,
  setCloudSync,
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
  reversalConditions,
  strategyBrain,
  researchHistory,
  portfolioNotes,
  setHoldings,
  setTradeLog,
  setTargets,
  setFundamentals,
  setWatchlist,
  setAnalystReports,
  setReportRefreshMeta,
  setHoldingDossiers,
  setNewsEvents,
  setAnalysisHistory,
  setAnalysisHistoryStatus,
  setReversalConditions,
  setStrategyBrain,
  setBrainValidation,
  setResearchHistory,
  setResearchHistoryStatus,
  setPortfolioNotes,
  setDailyReport,
  normalizeAnalysisHistoryEntries,
  applyMarketQuotesToHoldings,
  normalizeFundamentalsStore,
  normalizeWatchlist,
  normalizeAnalystReportsStore,
  normalizeReportRefreshMeta,
  normalizeHoldingDossiers,
  normalizeNewsEvents,
  normalizeStrategyBrain,
  normalizeBrainValidationStore,
  normalizeDailyReportEntry,
  clonePortfolioNotes,
  loadPortfolioSnapshot,
  readSyncAt,
  save,
  savePortfolioData,
}) {
  const lastAppliedPortfolioIdRef = useRef(null)
  const applyPortfolioSnapshot = useCallback(
    (snapshot) => {
      if (
        targetStore &&
        (typeof snapshot?.portfolioId !== 'string' || !snapshot.portfolioId.trim())
      )
        throw new Error('Target snapshot requires a portfolioId')
      if (
        snapshot.readToken &&
        readingsOwner &&
        !readingsOwner.isSnapshotCurrent(snapshot.readToken, snapshot.readings?.dataVersion)
      )
        return false
      const normalizedAnalysisHistory = normalizeAnalysisHistoryEntries(snapshot.analysisHistory)
      setHoldings(applyMarketQuotesToHoldings(snapshot.holdings, marketPriceCache?.prices))
      setTradeLog(snapshot.tradeLog)
      const targetIdentity = targetStore?.getIdentity()
      const samePortfolio = targetIdentity?.pid === snapshot.portfolioId
      const staleTargetRead =
        samePortfolio &&
        snapshot.targetReadIdentity?.pid === targetIdentity?.pid &&
        snapshot.targetReadIdentity?.revision !== targetIdentity?.revision
      if (!staleTargetRead) {
        if (targetStore && snapshot.portfolioId != null)
          targetStore.hydrate(snapshot.portfolioId, snapshot.targets)
        else setTargets(snapshot.targets)
      }
      setFundamentals(normalizeFundamentalsStore(snapshot.fundamentals))
      setWatchlist(normalizeWatchlist(snapshot.watchlist))
      setAnalystReports(normalizeAnalystReportsStore(snapshot.analystReports))
      setReportRefreshMeta(normalizeReportRefreshMeta(snapshot.reportRefreshMeta))
      setHoldingDossiers(
        normalizeHoldingDossiers(
          projectHydratedDossierConflicts(snapshot.holdingDossiers, snapshot.targets)
        )
      )
      const normalizedNewsEvents = normalizeNewsEvents(snapshot.newsEvents)
      const samePortfolioReload =
        Boolean(snapshot.preserveCalendarEvents) &&
        (!lastAppliedPortfolioIdRef.current ||
          !snapshot.portfolioId ||
          lastAppliedPortfolioIdRef.current === snapshot.portfolioId)
      if (samePortfolioReload) {
        setNewsEvents((prev) => keepCalendarEvents(normalizedNewsEvents, prev))
      } else {
        setNewsEvents(normalizedNewsEvents)
      }
      if (snapshot?.portfolioId) {
        lastAppliedPortfolioIdRef.current = snapshot.portfolioId
      }
      setAnalysisHistory(normalizedAnalysisHistory)
      setAnalysisHistoryStatus(
        snapshot.readings
          ? projectReadingStatus(snapshot.readings.fields.analysisHistory)
          : { status: 'success', message: '' }
      )
      setReversalConditions(snapshot.reversalConditions)
      setStrategyBrain(normalizeStrategyBrain(snapshot.strategyBrain))
      setBrainValidation(normalizeBrainValidationStore(snapshot.brainValidation))
      setResearchHistory(snapshot.researchHistory)
      setResearchHistoryStatus(
        snapshot.readings
          ? projectReadingStatus(snapshot.readings.fields.researchHistory)
          : { status: 'success', message: '' }
      )
      setPortfolioNotes(snapshot.portfolioNotes || clonePortfolioNotes())
      setDailyReport(
        resolveRuntimeDailyReport({
          dailyReport: snapshot.dailyReport,
          history: normalizedAnalysisHistory,
          normalizeDailyReportEntry,
        })
      )
    },
    [
      readingsOwner,
      targetStore,
      applyMarketQuotesToHoldings,
      clonePortfolioNotes,
      marketPriceCache,
      normalizeAnalysisHistoryEntries,
      normalizeAnalystReportsStore,
      normalizeBrainValidationStore,
      normalizeDailyReportEntry,
      normalizeFundamentalsStore,
      normalizeHoldingDossiers,
      normalizeNewsEvents,
      normalizeReportRefreshMeta,
      normalizeStrategyBrain,
      normalizeWatchlist,
      setAnalysisHistory,
      setAnalysisHistoryStatus,
      setAnalystReports,
      setBrainValidation,
      setDailyReport,
      setFundamentals,
      setHoldingDossiers,
      setHoldings,
      setNewsEvents,
      setPortfolioNotes,
      setReportRefreshMeta,
      setResearchHistory,
      setResearchHistoryStatus,
      setReversalConditions,
      setStrategyBrain,
      setTargets,
      setTradeLog,
      setWatchlist,
    ]
  )

  const setCloudStateForPortfolio = useCallback(
    (pid, nextViewMode = PORTFOLIO_VIEW_MODE) => {
      const enabled = nextViewMode === PORTFOLIO_VIEW_MODE && pid === OWNER_PORTFOLIO_ID
      cloudSyncStateRef.current = {
        enabled,
        syncedAt: enabled ? readSyncAt('pf-cloud-sync-at') : 0,
      }
      setCloudSync(enabled)
    },
    [cloudSyncStateRef, readSyncAt, setCloudSync]
  )

  const livePortfolioSnapshot = useMemo(
    () =>
      buildLivePortfolioSnapshot({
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
        reversalConditions,
        strategyBrain,
        researchHistory,
        portfolioNotes,
      }),
    [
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
      reversalConditions,
      strategyBrain,
      researchHistory,
      portfolioNotes,
    ]
  )

  const flushCurrentPortfolio = useCallback(
    async (pid) => {
      if (!ready || !pid) return

      await Promise.all(
        Object.entries(livePortfolioSnapshot)
          .map(([alias, value]) => {
            const suffix = PORTFOLIO_ALIAS_TO_SUFFIX[alias]
            if (
              readingsOwner &&
              PORTFOLIO_READING_FIELDS.includes(alias) &&
              !readingsOwner.canPersist(pid, alias)
            )
              return null
            return suffix ? savePortfolioData(pid, suffix, value) : null
          })
          .filter(Boolean)
      )

      await save(ACTIVE_PORTFOLIO_KEY, pid)
      await save(VIEW_MODE_KEY, PORTFOLIO_VIEW_MODE)
    },
    [livePortfolioSnapshot, ready, save, savePortfolioData, readingsOwner]
  )

  const readPortfolioSnapshot = useCallback(
    async (pid, options = {}) => {
      const targetReadIdentity = targetStore?.getIdentity()
      if (!readingsOwner) {
        const snapshot = await loadPortfolioSnapshot(pid)
        return snapshot
          ? { ...snapshot, ...(targetStore ? { portfolioId: pid, targetReadIdentity } : {}) }
          : snapshot
      }
      const token =
        options.readToken ||
        readingsOwner.begin(pid, PORTFOLIO_READING_FIELDS, { foreground: true, ...options })
      // eslint-disable-next-line codebase-rules/no-component-trycatch -- ticket=R2 reason=settle snapshot rejection
      try {
        const outcomes = await readingsOwner.readSnapshot(pid)
        const snapshot = targetStore ? { portfolioId: pid, targetReadIdentity } : {}
        for (const field of PORTFOLIO_STORAGE_FIELDS) {
          if (!PORTFOLIO_READING_FIELDS.includes(field.alias))
            snapshot[field.alias] = await loadForPortfolio(pid, field.suffix)
        }
        if (!readingsOwner.settle(token, outcomes.fields)) return null
        const readings = readingsOwner.getPortfolio(pid)
        Object.assign(snapshot, readings.legacy)
        snapshot.holdings = normalizeHoldings(
          snapshot.holdings,
          getPersistedMarketQuotes(),
          buildHoldingPriceHints({
            analysisHistory: snapshot.analysisHistory,
            fallbackRows: getPortfolioFallback(pid, 'holdings-v2'),
          })
        )
        snapshot.readings = readings
        snapshot.readToken = token
        return snapshot
      } catch (error) {
        readingsOwner.fail(token, error?.message || 'snapshot-rejected')
        throw error
      }
    },
    [loadPortfolioSnapshot, readingsOwner, targetStore]
  )

  const loadPortfolio = useCallback(
    async (pid, nextViewMode = PORTFOLIO_VIEW_MODE) => {
      const snapshot = await readPortfolioSnapshot(pid)
      if (!snapshot) return null
      portfolioSetterRef.current.setActivePortfolioId(pid)
      portfolioSetterRef.current.setViewMode(nextViewMode)
      applyPortfolioSnapshot({ ...snapshot, portfolioId: pid })
      setCloudStateForPortfolio(pid, nextViewMode)
      return snapshot
    },
    [applyPortfolioSnapshot, readPortfolioSnapshot, portfolioSetterRef, setCloudStateForPortfolio]
  )

  return {
    readPortfolioSnapshot,
    applyPortfolioSnapshot,
    flushCurrentPortfolio,
    livePortfolioSnapshot,
    loadPortfolio,
  }
}
