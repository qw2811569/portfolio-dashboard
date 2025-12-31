// @ts-check
import { describe, expect, it } from 'vitest'

import {
  computeEpsTTM,
  extractLatestClosePrice,
  fetchFinMindValuationInputs,
  fetchHistoricalPerBandValuation,
  selectMonthlyPerHistory,
} from '../../../src/lib/dataAdapters/finmindValuationAdapter.js'

function financialRow(date, eps) {
  return { date, EPS: eps }
}

function finmindFinancialRows() {
  return [
    { date: '2026-03-31', type: 'EPS', value: 2 },
    { date: '2025-12-31', type: 'EPS', value: 2 },
    { date: '2025-09-30', type: 'EPS', value: 2 },
    { date: '2025-06-30', type: 'EPS', value: 2 },
  ]
}

function finmindPerRows() {
  return Array.from({ length: 30 }, (_, index) => {
    const year = 2023 + Math.floor(index / 12)
    const month = String((index % 12) + 1).padStart(2, '0')
    return {
      date: `${year}-${month}-28`,
      PER: 10 + index,
    }
  })
}

function createFetchers(priceRows = []) {
  return {
    perFetcher: async (dataset) => {
      if (dataset === 'TaiwanStockPER') return finmindPerRows()
      if (dataset === 'TaiwanStockPrice') return priceRows
      return []
    },
    rawDatasetFetcher: async (dataset) => {
      if (dataset === 'financials') return finmindFinancialRows()
      if (dataset === 'revenue') return []
      return []
    },
  }
}

describe('lib/dataAdapters/finmindValuationAdapter', () => {
  it('uses stable month-bucketed start dates that never shorten canonical lookbacks', async () => {
    async function captureStartDates(now) {
      const calls = []
      const perFetcher = async (dataset, params) => {
        calls.push([dataset, params.startDate])
        return []
      }
      const rawDatasetFetcher = async (dataset, _code, request) => {
        calls.push([dataset, request.startDate])
        return []
      }

      await fetchFinMindValuationInputs('2330', {
        now,
        perFetcher,
        rawDatasetFetcher,
      })
      return calls
    }

    const first = await captureStartDates(new Date('2026-07-03T02:00:00.000Z'))
    const nextDay = await captureStartDates(new Date('2026-07-04T02:00:00.000Z'))
    const starts = Object.fromEntries(first)

    expect(nextDay).toEqual(first)
    expect(starts).toMatchObject({
      TaiwanStockPER: '2021-07-01',
      financials: '2024-07-01',
      revenue: '2024-07-01',
      TaiwanStockPrice: '2026-05-01',
    })
    expect(
      (Date.parse('2026-07-03T00:00:00Z') - Date.parse(`${starts.TaiwanStockPER}T00:00:00Z`)) /
        86400000
    ).toBeGreaterThanOrEqual(5 * 365)
    expect(
      (Date.parse('2026-07-03T00:00:00Z') - Date.parse(`${starts.financials}T00:00:00Z`)) / 86400000
    ).toBeGreaterThanOrEqual(730)
  })

  describe('selectMonthlyPerHistory', () => {
    it('skips missing and coercible non-scalars while preserving numeric zero and strings', () => {
      expect(
        selectMonthlyPerHistory([
          { date: '2026-04-30', PER: true },
          { date: '2026-03-31', PER: null },
          { date: '2026-03-15', PER: 0 },
          { date: '2026-02-28', PER: '12.5' },
        ])
      ).toEqual([
        { date: '2026-03-15', per: 0 },
        { date: '2026-02-28', per: 12.5 },
      ])
    })
  })

  describe('computeEpsTTM', () => {
    it('sums EPS from the latest four consecutive quarters', () => {
      const result = computeEpsTTM([
        financialRow('2025-12-31', 2.0),
        financialRow('2025-09-30', 1.8),
        financialRow('2025-06-30', 1.6),
        financialRow('2025-03-31', 1.5),
        financialRow('2024-12-31', 1.1),
      ])

      expect(result).toBe(6.9)
    })

    it('returns null when a recent consecutive quarter has null EPS', () => {
      const result = computeEpsTTM([
        financialRow('2025-12-31', 2.0),
        financialRow('2025-09-30', null),
        financialRow('2025-06-30', 1.6),
        financialRow('2025-03-31', 1.5),
        financialRow('2024-09-30', 1.7),
      ])

      expect(result).toBeNull()
    })

    it('returns null instead of treating boolean EPS as zero', () => {
      const result = computeEpsTTM([
        financialRow('2025-12-31', 2.0),
        financialRow('2025-09-30', false),
        financialRow('2025-06-30', 1.6),
        financialRow('2025-03-31', 1.5),
      ])

      expect(result).toBeNull()
    })

    it('preserves a genuine zero EPS quarter in the TTM sum', () => {
      const result = computeEpsTTM([
        financialRow('2025-12-31', 2.0),
        financialRow('2025-09-30', 0),
        financialRow('2025-06-30', 1.6),
        financialRow('2025-03-31', 1.5),
      ])

      expect(result).toBe(5.1)
    })

    it('returns null when a middle quarter is omitted', () => {
      const result = computeEpsTTM([
        financialRow('2025-12-31', 2.0),
        financialRow('2025-09-30', 1.8),
        financialRow('2025-03-31', 1.5),
        financialRow('2024-12-31', 1.9),
      ])

      expect(result).toBeNull()
    })
  })

  describe('raw statement and close normalization', () => {
    it('does not fabricate EPS from missing or coercible non-scalar statement values', async () => {
      const perFetcher = async () => []
      const rawDatasetFetcher = async (dataset) => {
        if (dataset === 'financials') {
          return [
            { date: '2026-03-31', type: 'EPS', value: [2] },
            { date: '2025-12-31', type: 'EPS', value: 0 },
            { date: '2025-09-30', type: 'EPS', value: 2 },
            { date: '2025-06-30', type: 'EPS', value: 2 },
            { date: '2025-03-31', type: 'EPS', value: null },
          ]
        }
        return []
      }

      const inputs = await fetchFinMindValuationInputs('2330', {
        now: new Date('2026-07-03T02:00:00.000Z'),
        perFetcher,
        rawDatasetFetcher,
      })

      expect(inputs.epsTTM).toBeNull()
      expect(inputs.financialRows.find((row) => row.date === '2026-03-31')).toBeUndefined()
      expect(inputs.financialRows.find((row) => row.date === '2025-12-31')?.EPS).toBe(0)
      expect(inputs.financialRows.find((row) => row.date === '2025-03-31')).toBeUndefined()
    })

    it('skips missing, non-scalar, and nonpositive closes before selecting a valid numeric string', () => {
      expect(
        extractLatestClosePrice([
          { date: '2026-07-04', close: null },
          { date: '2026-07-03', close: [188] },
          { date: '2026-07-02', close: 0 },
          { date: '2026-07-01', close: '187' },
        ])
      ).toBe(187)
    })
  })

  describe('fetchHistoricalPerBandValuation current price source', () => {
    it('uses injected Shioaji raw close as the primary currentPrice', async () => {
      const { perFetcher, rawDatasetFetcher } = createFetchers([{ date: '2026-07-02', close: 999 }])

      const snapshot = await fetchHistoricalPerBandValuation('2330', {
        now: new Date('2026-07-03T02:00:00.000Z'),
        perFetcher,
        rawDatasetFetcher,
        currentPriceQuote: {
          price: 188,
          source: 'shioaji',
          basis: 'shioaji-raw',
          asOf: '2026-07-02',
        },
        currentPriceResolvedDate: '2026-07-02',
        currentPriceRequestedDate: '2026-07-03',
      })

      expect(snapshot.currentPrice).toBe(188)
      expect(snapshot.currentPriceSource).toBe('shioaji')
      expect(snapshot.currentPriceBasis).toBe('shioaji-raw')
      expect(snapshot.currentPriceAsOf).toBe('2026-07-02')
      expect(snapshot.basisComparable).toBe(true)
      expect(snapshot.positionInBand).toBe('within')
      expect(snapshot.pricing).toMatchObject({
        degraded: false,
        degradedReason: null,
        currentPriceSource: 'shioaji',
        currentPriceBasis: 'shioaji-raw',
        currentPriceAsOf: '2026-07-02',
        requestedDate: '2026-07-03',
        resolvedDate: '2026-07-02',
      })
    })

    it('rejects a coercible non-scalar quote price and uses the same-date FinMind close', async () => {
      const { perFetcher, rawDatasetFetcher } = createFetchers([{ date: '2026-07-02', close: 187 }])

      const snapshot = await fetchHistoricalPerBandValuation('2330', {
        now: new Date('2026-07-03T02:00:00.000Z'),
        perFetcher,
        rawDatasetFetcher,
        currentPriceQuote: {
          price: [188],
          source: 'shioaji',
          basis: 'shioaji-raw',
          asOf: '2026-07-02',
        },
        currentPriceResolvedDate: '2026-07-02',
        currentPriceRequestedDate: '2026-07-03',
      })

      expect(snapshot.currentPrice).toBe(187)
      expect(snapshot.currentPriceSource).toBe('finmind:TaiwanStockPrice')
      expect(snapshot.pricing).toMatchObject({
        degraded: true,
        degradedReason: 'missing-shioaji-close',
      })
    })

    it.each([
      ['missing', null],
      ['zero', 0],
    ])('does not admit a %s Shioaji price as a usable current price', async (_label, price) => {
      const { perFetcher, rawDatasetFetcher } = createFetchers([])

      const snapshot = await fetchHistoricalPerBandValuation('2330', {
        now: new Date('2026-07-03T02:00:00.000Z'),
        perFetcher,
        rawDatasetFetcher,
        currentPriceQuote: {
          price,
          source: 'shioaji',
          basis: 'shioaji-raw',
          asOf: '2026-07-02',
        },
        currentPriceResolvedDate: '2026-07-02',
        currentPriceRequestedDate: '2026-07-03',
      })

      expect(snapshot.currentPrice).toBeNull()
      expect(snapshot.currentPriceSource).toBeNull()
      expect(snapshot.positionInBand).toBeNull()
      expect(snapshot.pricing).toMatchObject({
        degraded: true,
        degradedReason: 'missing-current-price',
      })
    })

    it('falls back to same-date FinMind TaiwanStockPrice when Shioaji lacks an OTC code', async () => {
      const { perFetcher, rawDatasetFetcher } = createFetchers([
        { date: '2026-07-03', close: 999 },
        { date: '2026-07-02', close: 188 },
      ])

      const snapshot = await fetchHistoricalPerBandValuation('8069', {
        now: new Date('2026-07-03T02:00:00.000Z'),
        perFetcher,
        rawDatasetFetcher,
        currentPriceQuote: null,
        currentPriceResolvedDate: '2026-07-02',
        currentPriceRequestedDate: '2026-07-03',
      })

      expect(snapshot.currentPrice).toBe(188)
      expect(snapshot.currentPriceSource).toBe('finmind:TaiwanStockPrice')
      expect(snapshot.currentPriceBasis).toBe('finmind-close-raw')
      expect(snapshot.currentPriceAsOf).toBe('2026-07-02')
      expect(snapshot.basisComparable).toBe(true)
      expect(snapshot.positionInBand).toBe('within')
      expect(snapshot.pricing).toMatchObject({
        degraded: true,
        degradedReason: 'missing-shioaji-close',
        fallbackAttempted: true,
        fallbackSameDateOnly: true,
      })
    })

    it('sets currentPrice and positionInBand to null when neither source has same-date close', async () => {
      const { perFetcher, rawDatasetFetcher } = createFetchers([{ date: '2026-07-01', close: 188 }])

      const snapshot = await fetchHistoricalPerBandValuation('8069', {
        now: new Date('2026-07-03T02:00:00.000Z'),
        perFetcher,
        rawDatasetFetcher,
        currentPriceQuote: null,
        currentPriceResolvedDate: '2026-07-02',
        currentPriceRequestedDate: '2026-07-03',
      })

      expect(snapshot.currentPrice).toBeNull()
      expect(snapshot.currentPriceSource).toBeNull()
      expect(snapshot.currentPriceBasis).toBeNull()
      expect(snapshot.currentPriceAsOf).toBeNull()
      expect(snapshot.basisComparable).toBe(false)
      expect(snapshot.positionInBand).toBeNull()
      expect(snapshot.pricing).toMatchObject({
        degraded: true,
        degradedReason: 'missing-current-price',
        missingCodes: ['8069'],
        fallbackAttempted: true,
        fallbackSameDateOnly: true,
      })
    })
  })
})
