import { captureClientDiagnostic } from '../lib/runtimeLogger.js'
import { useEffect } from 'react'
import { isReadableAuthSessionAvailable } from '../lib/authSession.js'

export function useResearchAutoRefresh({
  ready,
  viewMode,
  portfolioViewMode,
  tab,
  canAutoRefreshReports = isReadableAuthSessionAvailable(),
  reportRefreshing,
  reportRefreshMeta,
  todayRefreshKey,
  reportRefreshCandidates,
  refreshAnalystReportsRef,
}) {
  useEffect(() => {
    let mounted = true

    const runRefresh = async () => {
      if (!ready || viewMode !== portfolioViewMode || tab !== 'research' || reportRefreshing) return
      if (!canAutoRefreshReports) return
      if (reportRefreshMeta?.__daily?.date === todayRefreshKey) return
      if (reportRefreshCandidates.length === 0) return

      // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
      try {
        await refreshAnalystReportsRef.current({ silent: true })
      } catch (error) {
        if (mounted)
          captureClientDiagnostic(
            'research-auto-refresh-failed',
            new Error('research-auto-refresh-failed'),
            { errorName: error?.name ?? 'unknown' }
          )
      }
    }

    runRefresh()
    return () => {
      mounted = false
    }
  }, [
    ready,
    viewMode,
    portfolioViewMode,
    tab,
    canAutoRefreshReports,
    reportRefreshing,
    reportRefreshMeta,
    todayRefreshKey,
    reportRefreshCandidates.length,
    refreshAnalystReportsRef,
  ])
}
