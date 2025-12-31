import { captureClientDiagnostic } from '../lib/runtimeLogger.js'
import { targetTransactionMessage } from '../lib/targetReportMerge.js'
import { useCallback, useRef, useState } from 'react'
import {
  REPORT_REFRESH_DAILY_LIMIT,
  REPORT_EXTRACT_MAX_ITEMS,
  STATUS_MESSAGE_TIMEOUT_MS,
} from '../constants.js'
import { APP_ERROR_MESSAGES, APP_STATUS_MESSAGES, APP_TOAST_MESSAGES } from '../lib/appMessages.js'
import { API_ENDPOINTS } from '../lib/apiEndpoints.js'
import {
  buildAnalystTargetUpserts,
  buildResearchExtractRequest,
  extractStructuredResearchRefreshPlan,
  mergeAnalystReportBatchStore,
  mergeReportRefreshMetaStore,
  selectReportRefreshTargets,
} from '../lib/reportRefreshRuntime.js'
import { normalizeDataError } from '../lib/dataError.js'
import { publicErrorMessage } from '../lib/safeErrorMessage.js'
import { fetchJsonWithTimeout } from '../lib/utils.js'

/** @param {Record<string, any>} options */
export function useReportRefreshWorkflow({
  activePortfolioId = '',
  holdings = [],
  dossierByCode = new Map(),
  analystReports = {},
  reportRefreshMeta = {},
  reportRefreshCandidates = [],
  todayRefreshKey = '',
  upsertTargetReport = () => false,
  upsertFundamentalsEntry = () => false,
  setAnalystReports = () => {},
  setReportRefreshMeta = () => {},
  flashSaved = () => {},
  toSlashDate = () => new Date().toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' }),
}) {
  const [enrichingResearchCode, setEnrichingResearchCode] = useState(null)
  const [reportRefreshing, setReportRefreshing] = useState(false)
  const [reportRefreshStatus, setReportRefreshStatus] = useState('')

  // Latest-value ref: always points at the CURRENTLY active portfolio. An in-flight
  // refreshAnalystReports() closure pins the portfolio it STARTED for (startedPortfolioId); comparing
  // against this live ref lets it detect a mid-flight switchPortfolio (which is NOT blocked while a
  // report refresh runs — usePortfolioManagement only gates on portfolioSwitching) and abandon its
  // now-stale global writes, so Portfolio A's analyst-report batch / refresh-meta never contaminate
  // Portfolio B. This mirrors the canonical refreshPrices race guard: assigned DURING render
  // (NOT a passive useEffect), so the ref is synchronously latest the instant a switch
  // commits, closing the one-frame commit→passive-effect stale window (Codex R1). Idempotent under
  // StrictMode double-invoke.
  const activePortfolioIdRef = useRef(activePortfolioId)
  activePortfolioIdRef.current = activePortfolioId

  const applyStructuredResearchRefresh = useCallback(
    async (payload, { silent = false } = {}) => {
      const { code, fundamentals, reports } = extractStructuredResearchRefreshPlan(payload)
      if (!code) return false

      const fundamentalsChanged = Boolean(
        fundamentals && upsertFundamentalsEntry(code, fundamentals, { silent: true })
      )
      const targetResult = reports.length
        ? upsertTargetReport(
            reports.map((report) => ({ ...report, code })),
            { silent: true, markNew: true }
          )
        : null
      const targetReceipt = targetResult?.persistence
        ? await targetResult.persistence
        : targetResult
      if (!silent) {
        flashSaved(
          [
            fundamentalsChanged ? '基本面已提交' : '',
            targetReceipt ? `目標：${targetTransactionMessage(targetReceipt)}` : '',
          ]
            .filter(Boolean)
            .join('；') || APP_TOAST_MESSAGES.researchNoStructuredExtract,
          STATUS_MESSAGE_TIMEOUT_MS.SHORT
        )
      }
      return (
        fundamentalsChanged ||
        (targetReceipt?.status === 'saved' && targetReceipt?.persistenceStatus === 'saved')
      )
    },
    [flashSaved, upsertFundamentalsEntry, upsertTargetReport]
  )

  const enrichResearchToDossier = useCallback(
    async (report, { silent = false } = {}) => {
      const code = String(report?.code || '').trim()
      if (!code || report?.mode !== 'single') return false

      const targetStock = (Array.isArray(holdings) ? holdings : []).find(
        (item) => item.code === code
      )
      if (!targetStock) return false

      // SCAN-R5: pin the portfolio this extract STARTED for, mirroring the refreshAnalystReports guard above.
      // The RESEARCH_EXTRACT request runs ~8.5s and portfolio switching is NOT blocked during it, so without
      // this a mid-flight switch would commit portfolio A's research (target-price / fundamentals upserts)
      // into portfolio B via applyStructuredResearchRefresh.
      const startedPortfolioId = activePortfolioIdRef.current
      setEnrichingResearchCode(code)
      // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
      try {
        const dossier = dossierByCode.get(code) || null
        const { response, data } = await fetchJsonWithTimeout(
          API_ENDPOINTS.RESEARCH_EXTRACT,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(
              buildResearchExtractRequest({
                report,
                targetStock,
                dossier,
                todayLabel: toSlashDate(),
              })
            ),
          },
          8500
        )

        if (!response.ok) {
          throw new Error(data?.detail || data?.error || `同步失敗 (${response.status})`)
        }

        // Abandon the now-stale commit if the user switched portfolios mid-request (SCAN-R5).
        if (activePortfolioIdRef.current !== startedPortfolioId) return false

        const changed = await applyStructuredResearchRefresh({ code, ...data }, { silent })
        return changed
      } catch (error) {
        captureClientDiagnostic(
          'research-enrichment-failed',
          new Error('research-enrichment-failed'),
          { errorName: error?.name ?? 'unknown' }
        )
        if (!silent) {
          const detail =
            error?.name === 'AbortError'
              ? APP_ERROR_MESSAGES.researchSyncTimeout
              : publicErrorMessage(error, APP_ERROR_MESSAGES.researchSyncFallback)
          flashSaved(
            APP_TOAST_MESSAGES.researchSyncFailure(detail),
            STATUS_MESSAGE_TIMEOUT_MS.NOTICE
          )
        }
        return false
      } finally {
        setEnrichingResearchCode((current) => (current === code ? null : current))
      }
    },
    [applyStructuredResearchRefresh, dossierByCode, flashSaved, holdings, toSlashDate]
  )

  const mergeAnalystReportBatch = useCallback(
    async (code, payload) => {
      // Compute input outside React's deferred updater; the updater remains pure.
      const { incomingItems } = mergeAnalystReportBatchStore(null, code, payload)
      setAnalystReports((prev) => mergeAnalystReportBatchStore(prev, code, payload).nextStore)
      const batch = buildAnalystTargetUpserts(code, incomingItems)
      const targetResult = batch.length
        ? upsertTargetReport(batch, { silent: true, markNew: true })
        : null
      const targetReceipt = targetResult?.persistence
        ? await targetResult.persistence
        : targetResult
      return { newsChanged: incomingItems.length > 0, targetResult: targetReceipt }
    },
    [setAnalystReports, upsertTargetReport]
  )

  const refreshAnalystReports = useCallback(
    async ({ force = false, silent = false, limit = REPORT_REFRESH_DAILY_LIMIT } = {}) => {
      if (reportRefreshing) return false

      // The portfolio this refresh is FOR — captured once at entry. If switchPortfolio changes the
      // active portfolio mid-flight, activePortfolioIdRef.current diverges from this and we bail.
      const startedPortfolioId = activePortfolioId

      // SWEEP-16 R2 (#24): date-scope the daily de-dup here (this runs before mergeReportRefreshMetaStore
      // can reset a stale accumulator), so a prior day's processedCodes can't suppress today's refresh.
      const candidates = selectReportRefreshTargets({
        candidates: reportRefreshCandidates,
        dailyMeta: reportRefreshMeta?.__daily,
        todayRefreshKey,
        force,
        limit,
      })

      if (candidates.length === 0) {
        if (!silent) {
          flashSaved(APP_TOAST_MESSAGES.analystReportsFresh, STATUS_MESSAGE_TIMEOUT_MS.QUICK)
        }
        return false
      }

      setReportRefreshing(true)
      setReportRefreshStatus(APP_STATUS_MESSAGES.reportRefreshStarting(candidates.length))
      let changedCodes = 0
      const checkedCodes = []
      const targetReceipts = []

      try {
        for (let index = 0; index < candidates.length; index += 1) {
          const { holding } = candidates[index]
          // Switched portfolios between iterations → stop; remaining fetches + writes would all be
          // for the wrong (now-inactive) portfolio.
          if (activePortfolioIdRef.current !== startedPortfolioId) break
          const checkedAt = new Date().toISOString()
          setReportRefreshStatus(
            APP_STATUS_MESSAGES.reportRefreshProgress(index + 1, candidates.length, holding.name)
          )

          // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
          try {
            const knownHashes = Array.isArray(analystReports?.[holding.code]?.items)
              ? analystReports[holding.code].items
                  .map((item) => item.id || item.hash)
                  .filter(Boolean)
              : []
            const { response, data } = await fetchJsonWithTimeout(
              API_ENDPOINTS.ANALYST_REPORTS,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  portfolioId: activePortfolioId,
                  code: holding.code,
                  name: holding.name,
                  knownHashes,
                  maxItems: 6,
                  maxExtract: REPORT_EXTRACT_MAX_ITEMS,
                }),
              },
              9000
            )

            // Switched portfolios DURING this fetch's ~9s await → drop the result entirely; merging
            // A's report batch / refresh-meta into B's freshly-loaded store is the contamination bug.
            if (activePortfolioIdRef.current !== startedPortfolioId) break

            if (!response.ok) {
              throw new Error(data?.detail || data?.error || `刷新失敗 (${response.status})`)
            }

            const batchReceipt = await mergeAnalystReportBatch(holding.code, data)
            if (activePortfolioIdRef.current !== startedPortfolioId) break
            const changed = batchReceipt.newsChanged
            if (batchReceipt.targetResult) targetReceipts.push(batchReceipt.targetResult)
            if (changed) changedCodes += 1
            checkedCodes.push(holding.code)
            setReportRefreshMeta((prev) =>
              mergeReportRefreshMetaStore(prev, {
                code: holding.code,
                todayRefreshKey,
                fetchedAt: data?.fetchedAt || checkedAt,
                changed,
                targetResult: batchReceipt.targetResult
                  ? {
                      status: batchReceipt.targetResult.status,
                      transactionId: batchReceipt.targetResult.transactionId,
                      committedCount: batchReceipt.targetResult.committedCount,
                      persistedCount: batchReceipt.targetResult.persistedCount,
                      persistenceStatus: batchReceipt.targetResult.persistenceStatus,
                      conflictPersistenceStatus:
                        batchReceipt.targetResult.conflictPersistenceStatus,
                    }
                  : null,
                items: data?.items,
                newCount: data?.newCount || 0,
              })
            )
          } catch (error) {
            // Same guard on the error path: a fetch that failed (or timed out) after a switch must
            // not stamp lastStatus:'failed'+errorStatus into B's meta (→ spurious upstream-failure
            // banner on B via useUpstreamHealth.getReportRefreshFailure).
            if (activePortfolioIdRef.current !== startedPortfolioId) break
            const normalizedError = normalizeDataError(error, { resource: 'analyst-reports' })
            checkedCodes.push(holding.code)
            setReportRefreshMeta((prev) =>
              mergeReportRefreshMetaStore(prev, {
                code: holding.code,
                todayRefreshKey,
                fetchedAt: checkedAt,
                changed: false,
                errorMessage: normalizedError?.message || APP_STATUS_MESSAGES.reportRefreshFailed,
                errorStatus: normalizedError?.status || null,
              })
            )
          }
        }

        if (!silent && activePortfolioIdRef.current === startedPortfolioId) {
          flashSaved(
            [
              APP_TOAST_MESSAGES.analystReportsRefreshed(checkedCodes.length, changedCodes),
              ...targetReceipts.map((receipt) => `目標：${targetTransactionMessage(receipt)}`),
            ].join('；'),
            STATUS_MESSAGE_TIMEOUT_MS.NOTICE
          )
        }
        return changedCodes > 0
      } finally {
        setReportRefreshing(false)
        setReportRefreshStatus('')
      }
    },
    [
      analystReports,
      activePortfolioId,
      flashSaved,
      mergeAnalystReportBatch,
      reportRefreshCandidates,
      reportRefreshMeta,
      reportRefreshing,
      setReportRefreshMeta,
      todayRefreshKey,
    ]
  )

  return {
    reportRefreshing,
    reportRefreshStatus,
    enrichingResearchCode,
    refreshAnalystReports,
    enrichResearchToDossier,
  }
}
