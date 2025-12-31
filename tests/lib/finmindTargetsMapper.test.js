import { describe, expect, it } from 'vitest'
import { mapFinMindToPerBandTargets } from '../../src/lib/dataAdapters/finmindTargetsMapper.js'

const FIXED_NOW = new Date('2026-04-12T00:00:00.000Z')

function buildValuationHistory(perValues) {
  return perValues.map((per, index) => ({
    date: `2026-${String(12 - (index % 12)).padStart(2, '0')}-01`,
    per,
    pbr: 5.0,
    dividendYield: 0.02,
  }))
}

function buildFinancials(eps) {
  const epsValues = Array.isArray(eps) ? eps : [eps, eps, eps, eps]
  const dates = ['2025-12-31', '2025-09-30', '2025-06-30', '2025-03-31']
  return epsValues.map((value, index) => ({
    date: dates[index],
    EPS: value,
    Revenue: 1000000,
    GrossProfit: 500000,
  }))
}

describe('lib/dataAdapters/finmindTargetsMapper', () => {
  describe('mapFinMindToPerBandTargets — happy path', () => {
    it('derives a PE-band target band from historical valuation × EPS_TTM', () => {
      const result = mapFinMindToPerBandTargets(
        {
          valuation: buildValuationHistory([15, 18, 20, 22, 25, 17, 19, 21, 23, 16]),
          financials: buildFinancials(40),
        },
        { code: '2330', now: FIXED_NOW }
      )

      expect(result).not.toBeNull()
      expect(result.reports).toHaveLength(3)
      const [low, mid, high] = result.reports
      expect(low.firm).toBe('歷史PE低標')
      expect(mid.firm).toBe('歷史PE均值')
      expect(high.firm).toBe('歷史PE高標')
      expect(low.target).toBeLessThan(mid.target)
      expect(mid.target).toBeLessThan(high.target)
      expect(low.date).toBe('2026/04/12')
      expect(mid.date).toBe('2026/04/12')
      expect(high.date).toBe('2026/04/12')
      expect(result.source).toBe('finmind-per-band')
    })

    it('dates reports by the Taipei calendar near local midnight', () => {
      const result = mapFinMindToPerBandTargets(
        {
          valuation: buildValuationHistory([10, 20, 30]),
          financials: buildFinancials(1),
        },
        {
          code: '2330',
          // 2026-04-12 00:30 in Taipei, but still 2026-04-11 in UTC.
          now: new Date('2026-04-11T16:30:00.000Z'),
        }
      )

      expect(result.reports.map((report) => report.date)).toEqual([
        '2026/04/12',
        '2026/04/12',
        '2026/04/12',
      ])
    })

    it('mid target equals median PER times EPS_TTM (rounded to whole number)', () => {
      const result = mapFinMindToPerBandTargets(
        {
          valuation: buildValuationHistory([10, 20, 30]),
          financials: buildFinancials(50),
        },
        { code: '2330', now: FIXED_NOW }
      )
      // median of [10, 20, 30] = 20; EPS_TTM = 4 * 50 = 200; 20 * 200 = 4000
      const mid = result.reports.find((r) => r.firm === '歷史PE均值')
      expect(mid.target).toBe(4000)
    })

    it('uses four standalone quarters instead of the latest quarterly EPS', () => {
      const result = mapFinMindToPerBandTargets(
        {
          valuation: buildValuationHistory([12, 15, 18]),
          financials: buildFinancials(2.5),
        },
        { code: '2330', now: FIXED_NOW }
      )

      const mid = result.reports.find((r) => r.firm === '歷史PE均值')
      expect(mid.target).toBe(150)
      expect(mid.target).not.toBe(38)
    })
  })

  describe('mapFinMindToPerBandTargets — null/partial cases', () => {
    it('returns null when raw is null', () => {
      expect(mapFinMindToPerBandTargets(null, { code: '2330' })).toBeNull()
    })

    it('returns null when raw is empty object', () => {
      expect(mapFinMindToPerBandTargets({}, { code: '2330' })).toBeNull()
    })

    it('returns null when valuation array is empty', () => {
      expect(
        mapFinMindToPerBandTargets(
          { valuation: [], financials: buildFinancials(40) },
          { code: '2330' }
        )
      ).toBeNull()
    })

    it('returns null when financials array is empty', () => {
      expect(
        mapFinMindToPerBandTargets(
          { valuation: buildValuationHistory([15, 18, 20]), financials: [] },
          { code: '2330' }
        )
      ).toBeNull()
    })

    it('returns null when EPS_TTM is 0', () => {
      expect(
        mapFinMindToPerBandTargets(
          { valuation: buildValuationHistory([15, 18, 20]), financials: buildFinancials(0) },
          { code: '2330' }
        )
      ).toBeNull()
    })

    it('returns null when EPS_TTM is negative (loss-making)', () => {
      expect(
        mapFinMindToPerBandTargets(
          {
            valuation: buildValuationHistory([15, 18, 20]),
            financials: buildFinancials(-5),
          },
          { code: '2330' }
        )
      ).toBeNull()
    })

    it('ignores non-finite PER values when computing percentiles', () => {
      const result = mapFinMindToPerBandTargets(
        {
          valuation: [
            { date: '2026-03-01', per: null },
            { date: '2026-02-01', per: 10 },
            { date: '2026-01-01', per: 'bogus' },
            { date: '2025-12-01', per: 20 },
            { date: '2025-11-01', per: 30 },
          ],
          financials: buildFinancials(50),
        },
        { code: '2330', now: FIXED_NOW }
      )
      expect(result).not.toBeNull()
      // Valid PERs: [10, 20, 30], median 20, EPS_TTM = 200, 20 * 200 = 4000
      const mid = result.reports.find((r) => r.firm === '歷史PE均值')
      expect(mid.target).toBe(4000)
    })

    it('rejects boolean/array PER values while preserving numeric strings', () => {
      const result = mapFinMindToPerBandTargets(
        {
          valuation: [
            { date: '2026-03-01', per: true },
            { date: '2026-02-01', per: [10] },
            { date: '2026-01-01', per: '20' },
          ],
          financials: buildFinancials(1),
        },
        { code: '2330', now: FIXED_NOW }
      )

      expect(result.reports.map((report) => report.target)).toEqual([80, 80, 80])
    })

    it('returns null when all PER values are invalid', () => {
      expect(
        mapFinMindToPerBandTargets(
          {
            valuation: [
              { date: '2026-03-01', per: null },
              { date: '2026-02-01', per: 'bogus' },
            ],
            financials: buildFinancials(50),
          },
          { code: '2330' }
        )
      ).toBeNull()
    })

    it('rejects boolean and array PER values instead of fabricating targets', () => {
      expect(
        mapFinMindToPerBandTargets(
          {
            valuation: buildValuationHistory([true, [15]]),
            financials: buildFinancials(2),
          },
          { code: '2330', now: FIXED_NOW }
        )
      ).toBeNull()
    })

    it('keeps numeric-string PER values while the positive-PER gate still excludes real zero', () => {
      const result = mapFinMindToPerBandTargets(
        {
          valuation: buildValuationHistory([0, '20']),
          financials: buildFinancials('2'),
        },
        { code: '2330', now: FIXED_NOW }
      )

      expect(result).not.toBeNull()
      expect(result.reports.map((report) => report.target)).toEqual([160, 160, 160])
    })
  })

  describe('mapFinMindToPerBandTargets — synthetic report shape', () => {
    it('each report has firm, target, date, and is compatible with existing targets schema', () => {
      const result = mapFinMindToPerBandTargets(
        {
          valuation: buildValuationHistory([15, 18, 20, 22, 25]),
          financials: buildFinancials(40),
        },
        { code: '2330', now: FIXED_NOW }
      )
      for (const report of result.reports) {
        expect(report).toHaveProperty('firm')
        expect(typeof report.firm).toBe('string')
        expect(report).toHaveProperty('target')
        expect(typeof report.target).toBe('number')
        expect(report.target).toBeGreaterThan(0)
        expect(report).toHaveProperty('date')
        expect(typeof report.date).toBe('string')
      }
    })
  })

  // The TTM sum already refuses a GAP (it walks previousQuarter and bails on a missing one), but it
  // never asked how OLD the newest quarter is. Four consecutive 2019 quarters therefore summed
  // cleanly, and the band was stamped with today's date via `formatDateSlash(now)` — a target price
  // presented as current, priced off earnings from another cycle entirely.
  describe('mapFinMindToPerBandTargets — TTM recency', () => {
    function buildFinancialsForQuarters(dates, eps) {
      return dates.map((date) => ({ date, EPS: eps, Revenue: 1000000, GrossProfit: 500000 }))
    }

    it('withholds the band when the newest quarter is years behind `now`', () => {
      const result = mapFinMindToPerBandTargets(
        {
          valuation: buildValuationHistory([15, 18, 20, 22, 25]),
          // Consecutive and complete — the only thing wrong with them is that they are from 2019.
          financials: buildFinancialsForQuarters(
            ['2019-12-31', '2019-09-30', '2019-06-30', '2019-03-31'],
            40
          ),
        },
        { code: '2330', now: new Date('2026-07-30T00:00:00+08:00') }
      )

      expect(result).toBeNull()
    })

    it('still serves a band when the newest quarter is merely lagging, not stale', () => {
      // Taiwan filings land well after quarter end, so a one-to-two quarter lag is the normal case
      // and must keep working — a recency guard that also kills the normal case is not a fix.
      const result = mapFinMindToPerBandTargets(
        {
          valuation: buildValuationHistory([15, 18, 20, 22, 25]),
          financials: buildFinancialsForQuarters(
            ['2026-03-31', '2025-12-31', '2025-09-30', '2025-06-30'],
            40
          ),
        },
        { code: '2330', now: new Date('2026-07-30T00:00:00+08:00') }
      )

      expect(result).not.toBeNull()
      expect(result.reports).toHaveLength(3)
    })
  })
})
