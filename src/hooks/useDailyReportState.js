// @ts-check
import { useCallback, useState } from 'react'

// A report projection is not a write request. Keep its authority in the same
// React state entry so concurrent rendering cannot pair old data with a new tag.
/** @param {{ current: string }} activePortfolioIdRef */
export function useDailyReportState(activePortfolioIdRef) {
  const [entry, setEntry] = useState({ value: null, portfolioId: null, source: 'projection' })
  const setDailyReport = useCallback((update) => {
    setEntry((previous) => ({
      value: typeof update === 'function' ? update(previous.value) : update,
      portfolioId: null,
      source: 'projection',
    }))
  }, [])
  const setLocalDailyReport = useCallback(
    (update) => {
      const portfolioId = activePortfolioIdRef.current
      setEntry((previous) => {
        const value = typeof update === 'function' ? update(previous.value) : update
        // The workflow's initial aiError cleanup is often a no-op on a loaded report.
        if (value === previous.value) return previous
        return { value, portfolioId, source: 'local' }
      })
    },
    [activePortfolioIdRef]
  )
  return { dailyReport: entry.value, dailyReportWrite: entry, setDailyReport, setLocalDailyReport }
}
