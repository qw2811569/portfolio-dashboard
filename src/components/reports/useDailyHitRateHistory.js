// @ts-check
import { useEffect, useState } from 'react'
import { composeDailyHitRateHistory } from '../../lib/dailyReportComposer.js'
import { confirmedMetricField } from '../../lib/dashboardMetricMeaning.js'
import { normalizeAnalysisHistoryEntries } from '../../lib/reportUtils.js'

export function useDailyHitRateHistory(readings, portfolioId, serverToday) {
  const selected = confirmedMetricField(readings, portfolioId, 'analysisHistory')
  const attempt =
    readings && portfolioId && readings.activePortfolioId === portfolioId
      ? readings.fields?.analysisHistory?.latestAttempt
      : null
  const [cache, setCache] = useState({ portfolioId, result: null })
  // Invalidate before children render, including a switch back before the next read settles.
  if (cache.portfolioId !== portfolioId) setCache({ portfolioId, result: null })
  useEffect(() => {
    let current = true
    if (!selected)
      return () => {
        current = false
      }
    composeDailyHitRateHistory({
      history: normalizeAnalysisHistoryEntries(selected.value),
      serverToday,
    }).then((projection) => {
      if (!current) return
      const next = {
        portfolioId,
        requestId: selected.requestId,
        dataVersion: selected.dataVersion,
        rawCount: selected.value.length,
        projection,
      }
      setCache({ portfolioId, result: next })
    })
    return () => {
      current = false
    }
  }, [selected, portfolioId, serverToday])
  const previous = cache.portfolioId === portfolioId ? cache.result : null
  const matches =
    selected &&
    previous?.requestId === selected.requestId &&
    previous?.dataVersion === selected.dataVersion
  const status =
    attempt?.status === 'failed'
      ? 'failed'
      : attempt?.status === 'confirmed' && matches
        ? 'confirmed'
        : 'loading'
  return {
    status,
    projection: previous?.projection || null,
    rawCount: matches ? previous.rawCount : null,
  }
}
