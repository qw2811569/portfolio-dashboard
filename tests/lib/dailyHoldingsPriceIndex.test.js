import { describe, expect, it } from 'vitest'
import { normalizeDailyHoldingsPriceIndex } from '../../src/lib/dailyHoldingsPriceIndex.js'
import { HPI_DISCLOSURE_ORDER } from '../../src/lib/holdingsPriceIndexDisclosures.js'

function readyState() {
  return {
    status: 'ready',
    data: {
      portfolioId: 'me', status: 'ready', basis: 'price-return',
      index: { observationDate: '2026-05-07', previousDate: '2026-05-06' },
      coverage: { pricedCount: 2, eligibleCount: 2, excludedWarrantCount: 1 },
      vsBenchmark: {
        status: 'ready', latestDate: '2026-05-07', previousDate: '2026-05-06',
        portfolioReturnPct: 0.61, benchmarkReturnPct: 0.4, diffPct: 0.21,
      },
      disclosures: [...HPI_DISCLOSURE_ORDER],
    },
  }
}

function verdict(state = readyState(), extras = {}) {
  return normalizeDailyHoldingsPriceIndex({ state, reportDateKey: '2026/05/07', portfolioId: 'me', ...extras })
}

describe('Daily HPI print verdict', () => {
  it('admits valid slash and hyphen dates with four ordered disclosures', () => {
    expect(verdict().status).toBe('admitted')
    expect(verdict(readyState(), { reportDateKey: '2026-05-07' })).toMatchObject({
      status: 'admitted', latestDate: '2026-05-07', portfolioReturnPct: 0.61,
      benchmarkReturnPct: 0.4, diffPct: 0.21, excludedWarrantCount: 1,
    })
    expect(verdict().disclosures).toEqual(HPI_DISCLOSURE_ORDER)
  })

  it.each(['2026/05/08', '', '2026/02/30', '2026/5/7', '2026/05/07junk'])('rejects report date %s', (reportDateKey) => {
    expect(verdict(readyState(), { reportDateKey })).toMatchObject({ status: 'unavailable', reason: 'report_date_mismatch', diffPct: null })
  })

  it.each(['', '2026-05-08', '2026-02-30', '2026/05/07', '2026-05-07junk'])('rejects HPI latestDate %s', (latestDate) => {
    const state = readyState()
    state.data.vsBenchmark.latestDate = latestDate
    state.data.index.observationDate = latestDate
    expect(verdict(state)).toMatchObject({ status: 'unavailable', reason: 'report_date_mismatch', portfolioReturnPct: null })
  })

  it('rejects another portfolio even when the dates and returns agree', () => {
    const state = readyState()
    state.data.portfolioId = '9990'
    expect(verdict(state)).toMatchObject({ status: 'unavailable', reason: 'portfolio_mismatch', diffPct: null })
  })

  it.each([
    ['missing', (s) => s.data.disclosures.pop()],
    ['repeated', (s) => { s.data.disclosures[1] = s.data.disclosures[0] }],
    ['unknown', (s) => { s.data.disclosures[1] = 'unknown' }],
    ['reordered', (s) => { s.data.disclosures.reverse() }],
    ['bad warrant count', (s) => { s.data.coverage.excludedWarrantCount = -1 }],
  ])('fails closed for %s disclosure', (_, mutate) => {
    const state = readyState()
    mutate(state)
    expect(verdict(state)).toMatchObject({ status: 'unavailable', reason: 'invalid_disclosures', benchmarkReturnPct: null })
  })

  it.each(['loading', 'idle', 'error', 'unavailable'])('keeps %s nonadmitted', (status) => {
    expect(verdict({ status, data: null }).status).toBe(status === 'loading' || status === 'idle' ? 'timeout' : status)
  })

  it('treats a timed-out ready hook as timeout and rejects missing numeric fields', () => {
    expect(verdict(readyState(), { gateStatus: 'timeout' }).status).toBe('timeout')
    const state = readyState()
    state.data.vsBenchmark.diffPct = null
    expect(verdict(state)).toMatchObject({ status: 'unavailable', reason: 'invalid_comparison', diffPct: null })
  })
})
