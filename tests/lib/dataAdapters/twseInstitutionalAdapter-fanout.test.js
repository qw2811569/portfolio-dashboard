// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Mock postTpexJson + fetchInstitutionalInvestorsDeduped so we can
// orchestrate timing, hard errors, and holiday-empty outcomes
// independently of upstream.
vi.mock('../../../src/lib/dataAdapters/twseOfficialUtils.js', async (importOriginal) => {
  const actual = /** @type {any} */ (await importOriginal())
  return {
    ...actual,
    postTpexJson: vi.fn(),
  }
})

vi.mock('../../../api/_lib/twse-market-data.js', async (importOriginal) => {
  const actual = /** @type {any} */ (await importOriginal())
  return {
    ...actual,
    fetchInstitutionalInvestorsDeduped: vi.fn(),
    fetchInstitutionalInvestors: vi.fn(),
  }
})

import {
  fetchInstitutionalFromOfficial,
  _resetTpexInstiCacheForTest,
} from '../../../src/lib/dataAdapters/twseInstitutionalAdapter.js'
import {
  fetchInstitutionalInvestors,
  fetchInstitutionalInvestorsDeduped,
} from '../../../api/_lib/twse-market-data.js'
import { postTpexJson } from '../../../src/lib/dataAdapters/twseOfficialUtils.js'
import { _resetOfficialDailyLimiterForTest } from '../../../api/_lib/twse-official-daily-limiter.js'

describe('twseInstitutionalAdapter range fan-out', () => {
  beforeEach(() => {
    _resetTpexInstiCacheForTest()
    _resetOfficialDailyLimiterForTest()
    vi.mocked(fetchInstitutionalInvestors).mockReset()
    vi.mocked(fetchInstitutionalInvestorsDeduped).mockReset()
    vi.mocked(postTpexJson).mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('listed (T86) bounded settled fan-out', () => {
    it('single-day listed fetch uses the shared singleflight/TTL/limiter path', async () => {
      vi.mocked(fetchInstitutionalInvestorsDeduped).mockResolvedValue([
        {
          code: '2330',
          name: '台積電',
          date: '2026-05-20',
          foreignNet: 100,
          investmentTrustNet: 10,
          dealerNet: 5,
          totalNet: 115,
        },
      ])

      const rows = await fetchInstitutionalFromOfficial('2330', {
        startDate: '2026-05-20',
        endDate: '2026-05-20',
        market: 'listed',
      })

      expect(rows).toHaveLength(1)
      expect(fetchInstitutionalInvestorsDeduped).toHaveBeenCalledTimes(1)
      expect(fetchInstitutionalInvestorsDeduped).toHaveBeenCalledWith(
        '2026-05-20',
        expect.any(Object)
      )
      expect(fetchInstitutionalInvestors).not.toHaveBeenCalled()
    })

    it('bounded concurrency: at most 4 in-flight at once across 20 days', async () => {
      let inFlight = 0
      let maxInFlight = 0
      vi.mocked(fetchInstitutionalInvestorsDeduped).mockImplementation(async (date) => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((r) => setTimeout(r, 5))
        inFlight -= 1
        return [
          {
            code: '2330',
            name: '台積電',
            shortName: '台積電',
            date: String(date),
            foreignNet: 100,
            investmentTrustNet: 10,
            dealerNet: 5,
            totalNet: 115,
            foreignBuy: 100,
            foreignSell: 0,
            foreignDealerBuy: 0,
            foreignDealerSell: 0,
            foreignDealerNet: 0,
            investmentTrustBuy: 10,
            investmentTrustSell: 0,
            dealerBuy: 5,
            dealerSell: 0,
            dealerSelfBuy: 5,
            dealerSelfSell: 0,
            dealerSelfNet: 5,
            dealerHedgeBuy: 0,
            dealerHedgeSell: 0,
            dealerHedgeNet: 0,
          },
        ]
      })

      await fetchInstitutionalFromOfficial('2330', {
        startDate: '2026-05-01',
        endDate: '2026-05-20',
        market: 'listed',
      })

      expect(maxInFlight).toBeLessThanOrEqual(4)
      expect(maxInFlight).toBeGreaterThan(1) // actually parallel, not sequential
      expect(vi.mocked(fetchInstitutionalInvestorsDeduped).mock.calls.length).toBe(20)
    })

    it('keeps 91 unique successful rows and exact partial metadata when 1 of 92 days returns 503', async () => {
      vi.mocked(fetchInstitutionalInvestorsDeduped).mockImplementation(async (date) => {
        if (date === '2026-02-15') {
          const err = /** @type {Error & { status: number }} */ (
            new Error('TWSE T86 request failed (503)')
          )
          err.status = 503
          throw err
        }
        return [
          {
            code: '2330',
            date: String(date),
            foreignNet: 100,
            investmentTrustNet: 10,
            dealerNet: 5,
          },
        ]
      })

      const rows = await fetchInstitutionalFromOfficial('2330', {
        startDate: '2026-01-01',
        endDate: '2026-04-02',
        market: 'listed',
      })

      expect(rows).toHaveLength(91)
      expect(new Set(rows.map((row) => row.date)).size).toBe(91)
      expect(rows[0]?.date).toBe('2026-04-02')
      expect(rows.at(-1)?.date).toBe('2026-01-01')
      expect(rows.rows).toBe(rows)
      expect(rows.asOf).toBe('2026-04-02')
      expect(rows.source).toBe('twse')
      expect(rows.isPartial).toBe(true)
      expect(rows.errors).toEqual([{ date: '2026-02-15', reason: 'http-5xx' }])
      expect(rows.provenance).toMatchObject({
        source: 'twse',
        freshness: 'fallback',
        fallbackReason: 'twse-partial',
      })
      expect(fetchInstitutionalInvestorsDeduped).toHaveBeenCalledTimes(92)
    })

    it('holiday-empty days are NOT hard errors and are aggregated', async () => {
      vi.mocked(fetchInstitutionalInvestorsDeduped).mockImplementation(async (date) => {
        // Odd day index → empty (holiday); even → has data.
        const day = Number(String(date).slice(-2))
        if (day % 2 === 1) return [] // holiday-empty
        return [
          {
            code: '2330',
            date: String(date),
            foreignNet: 100,
            investmentTrustNet: 10,
            dealerNet: 5,
          },
        ]
      })

      // `withOfficialProvenance` returns the rows array directly with
      // `provenance` attached as a property (NOT `{ data, provenance }`).
      const rows = await fetchInstitutionalFromOfficial('2330', {
        startDate: '2026-05-01',
        endDate: '2026-05-20',
        market: 'listed',
      })

      // No fallback provenance — empty days are clean-empty, not hard errors.
      expect(rows?.provenance?.source).toBe('twse')
      // Aggregated rows: only the even days returned data, so some > 0 < 20.
      expect(Array.isArray(rows)).toBe(true)
      expect(rows.length).toBeGreaterThan(0)
      expect(rows.length).toBeLessThan(20)
    })

    it('preserves date-desc sort + R1 P1.2 range defense', async () => {
      vi.mocked(fetchInstitutionalInvestorsDeduped).mockImplementation(async (date) => {
        return [
          {
            code: '2330',
            date: String(date),
            foreignNet: 100,
            investmentTrustNet: 10,
            dealerNet: 5,
          },
          // Inject a row dated OUTSIDE the requested range. R1 P1.2
          // defense at the adapter MUST drop it.
          {
            code: '2330',
            date: '2025-01-01',
            foreignNet: 999,
            investmentTrustNet: 999,
            dealerNet: 999,
          },
        ]
      })

      const rows = await fetchInstitutionalFromOfficial('2330', {
        startDate: '2026-05-15',
        endDate: '2026-05-20',
        market: 'listed',
      })

      // Date desc.
      const dates = rows.map((r) => r.date)
      const sorted = [...dates].sort((a, b) => (a < b ? 1 : -1))
      expect(dates).toEqual(sorted)
      // R1 P1.2 defense: out-of-range row dropped.
      expect(rows.find((r) => r.date === '2025-01-01')).toBeUndefined()
    })

    it('deduplicates echoed in-range dates and keeps the row from the newest requested day', async () => {
      vi.mocked(fetchInstitutionalInvestorsDeduped).mockImplementation(async (date) => [
        {
          code: '2330',
          date: '2026-05-20',
          foreignNet: Number(String(date).slice(-2)),
          investmentTrustNet: 10,
          dealerNet: 5,
          totalNet: 15 + Number(String(date).slice(-2)),
        },
      ])

      const rows = await fetchInstitutionalFromOfficial('2330', {
        startDate: '2026-05-15',
        endDate: '2026-05-20',
        market: 'listed',
      })

      expect(rows.map((row) => row.date)).toEqual(['2026-05-20'])
      expect(new Set(rows.map((row) => row.date)).size).toBe(rows.length)
      expect(rows[0].foreign).toBe(20)
      expect(rows.rows).toBe(rows)
    })
  })

  describe('OTC (TPEx) bounded settled fan-out', () => {
    it('keeps successful days and exact TPEx partial metadata after one 503', async () => {
      vi.mocked(postTpexJson).mockImplementation(async (_path, body) => {
        if (body.date === '20260510') {
          const err = /** @type {Error & { status: number }} */ (
            new Error('TPEx request failed (503)')
          )
          err.status = 503
          throw err
        }
        return {
          tables: [
            {
              date: body.date,
              data: [
                [
                  '6488',
                  '環球晶',
                  '',
                  '',
                  '',
                  '',
                  '',
                  '',
                  '100',
                  '0',
                  '100',
                  '10',
                  '0',
                  '10',
                  '',
                  '',
                  '5',
                  '0',
                  '',
                  '0',
                  '5',
                  '0',
                  '5',
                  '115',
                ],
              ],
            },
          ],
        }
      })

      const rows = await fetchInstitutionalFromOfficial('6488', {
        startDate: '2026-05-01',
        endDate: '2026-05-20',
        market: 'otc',
      })

      expect(rows).toHaveLength(19)
      expect(new Set(rows.map((row) => row.date)).size).toBe(19)
      expect(rows.isPartial).toBe(true)
      expect(rows.errors).toEqual([{ date: '2026-05-10', reason: 'http-5xx' }])
      expect(rows.provenance).toMatchObject({
        source: 'tpex',
        freshness: 'fallback',
        fallbackReason: 'tpex-partial',
      })
      expect(postTpexJson).toHaveBeenCalledTimes(20)
    })
  })
})
