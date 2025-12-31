// @ts-check
import { admitHoldingsPriceIndex } from './holdingsPriceIndexAdmission.js'
import {
  isHpiCalendarDate,
  resolveHoldingsPriceIndexDisclosures,
} from './holdingsPriceIndexDisclosures.js'

// the report key is `YYYY/MM/DD`, the HPI date `YYYY-MM-DD`; both must be real calendar dates
function calendarDateKey(value) {
  if (typeof value !== 'string') return null
  const key = /^\d{4}\/\d{2}\/\d{2}$/u.test(value) ? value.replaceAll('/', '-') : value
  return isHpiCalendarDate(key) ? key : null
}

/** One print-time verdict. Only admitted readings carry comparison numbers. */
export function normalizeDailyHoldingsPriceIndex({
  state,
  reportDateKey,
  portfolioId,
  gateStatus,
}) {
  const empty = (status, reason) => ({
    status,
    reason,
    latestDate: null,
    previousDate: null,
    portfolioReturnPct: null,
    benchmarkReturnPct: null,
    diffPct: null,
    excludedWarrantCount: null,
    disclosures: [],
  })
  if (
    gateStatus === 'timeout' ||
    state?.status === 'idle' ||
    state?.status === 'loading' ||
    !state
  ) {
    return empty('timeout', 'timeout')
  }
  if (state.status === 'error') return empty('error', 'hook_error')
  if (state.status !== 'ready') return empty('unavailable', state.data?.reason || 'hook_not_ready')

  const data = state.data
  const comparison = data?.vsBenchmark
  if (comparison?.status === 'ready') {
    const reportKey = calendarDateKey(reportDateKey)
    const latestKey = isHpiCalendarDate(comparison.latestDate) ? comparison.latestDate : null
    if (!reportKey || !latestKey || reportKey !== latestKey) {
      return empty('unavailable', 'report_date_mismatch')
    }
  }
  const admission = admitHoldingsPriceIndex(state).vsBenchmark
  if (!admission.admitted) return empty('unavailable', admission.reason)
  if (!portfolioId || data.portfolioId !== portfolioId) {
    return empty('unavailable', 'portfolio_mismatch')
  }
  const disclosures = resolveHoldingsPriceIndexDisclosures(data)
  if (!disclosures) return empty('unavailable', 'invalid_disclosures')
  const values = [comparison.portfolioReturnPct, comparison.benchmarkReturnPct, comparison.diffPct]
  if (values.some((value) => typeof value !== 'number' || !Number.isFinite(value))) {
    return empty('unavailable', 'invalid_comparison')
  }
  return {
    status: 'admitted',
    reason: null,
    latestDate: comparison.latestDate,
    previousDate: comparison.previousDate,
    portfolioReturnPct: comparison.portfolioReturnPct,
    benchmarkReturnPct: comparison.benchmarkReturnPct,
    diffPct: comparison.diffPct,
    excludedWarrantCount: data.coverage.excludedWarrantCount,
    disclosures: disclosures.map(({ token }) => token),
  }
}
