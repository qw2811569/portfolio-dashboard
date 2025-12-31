import { T86_FIELDS } from '../fixtures/twse-t86.js'
import { marginFields, marginGroups, marginPayload } from '../fixtures/twse-margin.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  fetchAllStockDailyPrices,
  fetchInstitutionalInvestors,
  fetchListedStocksCatalog,
  fetchMarginTradingBalances,
  fetchValuationMetrics,
} from '../../api/_lib/twse-market-data.js'
import { _resetRetrySpacingForTest } from '../../api/_lib/retry-with-backoff.js'

function createJsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  }
}

const noRetryOptions = {
  retryOptions: {
    maxAttempts: 1,
    minSpacingMs: 0,
  },
}

function defer() {
  let resolve, reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flushMicrotasks(turns = 20) {
  for (let i = 0; i < turns; i += 1) await Promise.resolve()
}

describe('api/_lib/twse-market-data', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    global.fetch = vi.fn()
    vi.useFakeTimers()
  })

  afterEach(() => {
    global.fetch = originalFetch
    vi.useRealTimers()
    _resetRetrySpacingForTest()
  })

  describe('fetchListedStocksCatalog', () => {
    it('normalizes listed stock catalog rows', async () => {
      global.fetch.mockResolvedValue(
        createJsonResponse([
          {
            出表日期: '1150415',
            公司代號: '2330',
            公司名稱: '台灣積體電路製造股份有限公司',
            公司簡稱: '台積電',
            產業別: '24',
            上市日期: '830905',
          },
        ])
      )

      await expect(fetchListedStocksCatalog()).resolves.toEqual([
        {
          code: '2330',
          name: '台灣積體電路製造股份有限公司',
          shortName: '台積電',
          date: '2026-04-15',
          industryCode: '24',
          listedAt: '1994-09-05',
        },
      ])
    })

    it('returns an empty array when catalog payload is empty', async () => {
      global.fetch.mockResolvedValue(createJsonResponse([]))

      await expect(fetchListedStocksCatalog()).resolves.toEqual([])
    })

    it('throws when catalog endpoint returns http error', async () => {
      global.fetch.mockResolvedValue(createJsonResponse(null, 503))

      await expect(fetchListedStocksCatalog(noRetryOptions)).rejects.toThrow(
        /TWSE request failed \(503\)/
      )
    })
  })

  describe('fetchAllStockDailyPrices', () => {
    it('normalizes daily price rows and filters by requested date', async () => {
      global.fetch.mockResolvedValue(
        createJsonResponse([
          {
            Date: '1150415',
            Code: '2330',
            Name: '台積電',
            TradeVolume: '12,345',
            TradeValue: '9,876,543',
            OpeningPrice: '850.00',
            HighestPrice: '860.00',
            LowestPrice: '845.00',
            ClosingPrice: '858.00',
            Change: '8.00',
            Transaction: '321',
          },
          {
            Date: '1150414',
            Code: '3055',
            Name: '蔚華科',
            TradeVolume: '1,000',
            TradeValue: '2,000',
            OpeningPrice: '50',
            HighestPrice: '51',
            LowestPrice: '49',
            ClosingPrice: '50',
            Change: '0',
            Transaction: '10',
          },
        ])
      )

      await expect(fetchAllStockDailyPrices('2026-04-15')).resolves.toEqual([
        {
          code: '2330',
          name: '台積電',
          shortName: '台積電',
          date: '2026-04-15',
          tradeVolume: 12345,
          tradeValue: 9876543,
          openingPrice: 850,
          highestPrice: 860,
          lowestPrice: 845,
          closingPrice: 858,
          change: 8,
          transactions: 321,
        },
      ])
    })

    it('returns an empty array when daily price payload is empty', async () => {
      global.fetch.mockResolvedValue(createJsonResponse([]))

      await expect(fetchAllStockDailyPrices('2026-04-15')).resolves.toEqual([])
    })

    it('throws when daily price endpoint returns http error', async () => {
      global.fetch.mockResolvedValue(createJsonResponse(null, 500))

      await expect(fetchAllStockDailyPrices('2026-04-15', noRetryOptions)).rejects.toThrow(
        /TWSE request failed \(500\)/
      )
    })

    it('retries a transient 503 and does not log when the retry succeeds', async () => {
      const silentDropRecorder = vi.fn().mockResolvedValue(undefined)
      const sleep = vi.fn().mockResolvedValue(undefined)
      global.fetch.mockResolvedValueOnce(createJsonResponse(null, 503)).mockResolvedValueOnce(
        createJsonResponse([
          {
            Date: '1150415',
            Code: '2330',
            Name: '台積電',
            ClosingPrice: '858.00',
            TradeVolume: '',
            TradeValue: '',
            OpeningPrice: '',
            HighestPrice: '',
            LowestPrice: '',
            Change: '',
            Transaction: '',
          },
        ])
      )

      const rows = await fetchAllStockDailyPrices('2026-04-15', {
        silentDropRecorder,
        retryOptions: { maxAttempts: 3, minSpacingMs: 0, sleep, random: () => 0 },
      })

      expect(rows).toHaveLength(1)
      expect(global.fetch).toHaveBeenCalledTimes(2)
      expect(sleep).toHaveBeenCalledWith(1000)
      expect(silentDropRecorder).not.toHaveBeenCalled()
    })

    it('does not retry 400 responses and logs the final drop once', async () => {
      const silentDropRecorder = vi.fn().mockResolvedValue(undefined)
      const sleep = vi.fn()
      global.fetch.mockResolvedValue(createJsonResponse(null, 400))

      await expect(
        fetchAllStockDailyPrices('2026-04-15', {
          silentDropRecorder,
          retryOptions: { maxAttempts: 3, minSpacingMs: 0, sleep },
        })
      ).rejects.toThrow(/TWSE request failed \(400\)/)

      expect(global.fetch).toHaveBeenCalledTimes(1)
      expect(sleep).not.toHaveBeenCalled()
      expect(silentDropRecorder).toHaveBeenCalledTimes(1)
      expect(silentDropRecorder.mock.calls[0][0]).toMatchObject({
        source: 'twse',
        reason: 'other',
        status: 400,
        dataset: 'twse-stock-day-all',
        attempts: 1,
      })
    })

    it('rejects price shape mismatch without retry and logs once', async () => {
      const silentDropRecorder = vi.fn().mockResolvedValue(undefined)
      global.fetch.mockResolvedValue(createJsonResponse({ unexpected: true }))

      await expect(
        fetchAllStockDailyPrices('2026-04-15', {
          silentDropRecorder,
          retryOptions: { maxAttempts: 3, minSpacingMs: 0 },
        })
      ).rejects.toMatchObject({
        name: 'ShapeMismatchError',
        reason: 'shape-mismatch',
        code: 'shape_mismatch',
      })

      expect(silentDropRecorder).toHaveBeenCalledTimes(1)
      expect(silentDropRecorder.mock.calls[0][0]).toMatchObject({
        source: 'twse',
        reason: 'shape-mismatch',
        dataset: 'twse-stock-day-all',
        attempts: 1,
      })
    })

    it('logs exhausted 5xx once, marks the error, and throws the existing shape', async () => {
      const silentDropRecorder = vi.fn().mockResolvedValue(undefined)
      const sleep = vi.fn().mockResolvedValue(undefined)
      global.fetch.mockResolvedValue(createJsonResponse(null, 503))

      let caught
      try {
        await fetchAllStockDailyPrices('2026-04-15', {
          silentDropRecorder,
          retryOptions: { maxAttempts: 3, minSpacingMs: 0, sleep, random: () => 0 },
        })
      } catch (error) {
        caught = error
      }

      expect(caught).toMatchObject({
        status: 503,
        silentDropLogged: true,
      })
      expect(caught.message).toMatch(/TWSE request failed \(503\)/)
      expect(global.fetch).toHaveBeenCalledTimes(3)
      expect(silentDropRecorder).toHaveBeenCalledTimes(1)
      expect(silentDropRecorder.mock.calls[0][0]).toMatchObject({
        reason: '5xx',
        status: 503,
        attempts: 3,
      })
    })
  })

  describe('fetchValuationMetrics', () => {
    it('normalizes valuation rows and keeps empty peRatio as null', async () => {
      global.fetch.mockResolvedValue(
        createJsonResponse([
          {
            Date: '1150415',
            Code: '3055',
            Name: '蔚華科',
            PEratio: '',
            DividendYield: '4.25',
            PBratio: '1.35',
          },
        ])
      )

      await expect(fetchValuationMetrics('2026-04-15')).resolves.toEqual([
        {
          code: '3055',
          name: '蔚華科',
          shortName: '蔚華科',
          date: '2026-04-15',
          asOf: '2026-04-15',
          isFallback: false,
          peRatio: null,
          priceBookRatio: 1.35,
          dividendYield: 4.25,
        },
      ])
    })

    it('walks a weekend request back to the latest BWIBBU trading day with row freshness', async () => {
      global.fetch.mockResolvedValue(
        createJsonResponse([
          {
            Date: '1150717',
            Code: '2330',
            Name: '台積電',
            PEratio: '24.8',
            DividendYield: '1.9',
            PBratio: '6.2',
          },
        ])
      )

      const rows = await fetchValuationMetrics('2026-07-18')

      expect(rows).toEqual([
        {
          code: '2330',
          name: '台積電',
          shortName: '台積電',
          date: '2026-07-17',
          asOf: '2026-07-17',
          isFallback: true,
          peRatio: 24.8,
          priceBookRatio: 6.2,
          dividendYield: 1.9,
        },
      ])
    })

    it('returns an empty array when valuation payload is empty', async () => {
      global.fetch.mockResolvedValue(createJsonResponse([]))

      await expect(fetchValuationMetrics('2026-04-15')).resolves.toEqual([])
    })

    it('throws when valuation endpoint returns http error', async () => {
      global.fetch.mockResolvedValue(createJsonResponse(null, 502))

      await expect(fetchValuationMetrics('2026-04-15', noRetryOptions)).rejects.toThrow(
        /TWSE request failed \(502\)/
      )
    })

    it('throws timeout error when valuation fetch exceeds timeoutMs', async () => {
      global.fetch.mockImplementation((_url, { signal }) => {
        expect(signal).toBeDefined()

        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => {
            const error = new Error('The operation was aborted')
            error.name = 'AbortError'
            reject(error)
          })
        })
      })

      const promise = fetchValuationMetrics('2026-04-15', {
        timeoutMs: 8000,
        ...noRetryOptions,
      })
      const expectation = expect(promise).rejects.toMatchObject({
        name: 'TimeoutError',
        reason: 'timeout',
        timeoutMs: 8000,
      })
      await vi.advanceTimersByTimeAsync(8000)
      await expectation
    })
  })

  describe('retryProfile=range shared TWSE spacing', () => {
    it('does not serialize institutional and margin fetches on the shared twse spacing key', async () => {
      const gate = defer()
      const startedUrls = []
      const fetchImpl = vi.fn(async (url) => {
        startedUrls.push(String(url))
        await gate.promise
        if (String(url).includes('/rwd/zh/fund/T86')) {
          return createJsonResponse({ stat: 'OK', date: '20260415', fields: T86_FIELDS, data: [] })
        }
        return createJsonResponse(marginPayload('20260415', []))
      })

      const promise = Promise.all([
        fetchInstitutionalInvestors('2026-04-15', { fetchImpl, retryProfile: 'range' }),
        fetchMarginTradingBalances('2026-04-15', { fetchImpl, retryProfile: 'range' }),
      ])

      await flushMicrotasks()
      expect(startedUrls).toHaveLength(2)
      expect(startedUrls.some((url) => url.includes('/rwd/zh/fund/T86'))).toBe(true)
      expect(startedUrls.some((url) => url.includes('/exchangeReport/MI_MARGN'))).toBe(true)

      gate.resolve()
      await expect(promise).resolves.toEqual([[], []])
    })
  })

  describe('fetchInstitutionalInvestors', () => {
    it('normalizes institutional rows from T86 response', async () => {
      global.fetch.mockResolvedValue(
        createJsonResponse({
          stat: 'OK',
          date: '20260415',
          fields: T86_FIELDS,
          data: [
            [
              '2330',
              '台積電',
              '1,000',
              '800',
              '200',
              '50',
              '20',
              '30',
              '300',
              '100',
              '200',
              '150',
              '60',
              '10',
              '50',
              '120',
              '20',
              '100',
              '550',
            ],
          ],
        })
      )

      await expect(fetchInstitutionalInvestors('2026-04-15')).resolves.toEqual([
        {
          code: '2330',
          name: '台積電',
          shortName: '台積電',
          date: '2026-04-15',
          foreignBuy: 1000,
          foreignSell: 800,
          foreignNet: 230,
          foreignDealerBuy: 50,
          foreignDealerSell: 20,
          foreignDealerNet: 30,
          investmentTrustBuy: 300,
          investmentTrustSell: 100,
          investmentTrustNet: 200,
          dealerNet: 150,
          dealerBuy: 180,
          dealerSell: 30,
          dealerSelfBuy: 60,
          dealerSelfSell: 10,
          dealerSelfNet: 50,
          dealerHedgeBuy: 120,
          dealerHedgeSell: 20,
          dealerHedgeNet: 100,
          totalNet: 550,
        },
      ])
    })

    it('returns an empty array when institutional payload is empty', async () => {
      global.fetch.mockResolvedValue(
        createJsonResponse({ stat: 'OK', date: '20260415', fields: T86_FIELDS, data: [] })
      )

      await expect(fetchInstitutionalInvestors('2026-04-15')).resolves.toEqual([])
    })

    it('#1054 R3: the official closed-day sentinel ({ stat: 很抱歉…, total: 0 }, no data field) is a clean [] with no ledger entry', async () => {
      const silentDropRecorder = vi.fn().mockResolvedValue(undefined)
      global.fetch.mockResolvedValue(
        createJsonResponse({ stat: '很抱歉，沒有符合條件的資料!', total: 0 })
      )

      await expect(
        fetchInstitutionalInvestors('2026-06-14', { ...noRetryOptions, silentDropRecorder })
      ).resolves.toEqual([])
      expect(silentDropRecorder).not.toHaveBeenCalled()
    })

    it.each([
      ['padded stat', { stat: ' 很抱歉，沒有符合條件的資料! ', total: 0 }],
      ['array stat', { stat: ['很抱歉，沒有符合條件的資料!'], total: 0 }],
      ['object stat', { stat: { message: '很抱歉，沒有符合條件的資料!' }, total: 0 }],
      ['string "0" total', { stat: '很抱歉，沒有符合條件的資料!', total: '0' }],
      [
        'exact stat with a data object',
        { stat: '很抱歉，沒有符合條件的資料!', total: 0, data: {} },
      ],
      [
        'exact stat with a null data',
        { stat: '很抱歉，沒有符合條件的資料!', total: 0, data: null },
      ],
    ])(
      '#1054 R4: %s is NOT the T86 sentinel — typed reject with one ledger entry',
      async (_label, payload) => {
        const silentDropRecorder = vi.fn().mockResolvedValue(undefined)
        global.fetch.mockResolvedValue(createJsonResponse(payload))

        const failure = await fetchInstitutionalInvestors('2026-06-14', {
          ...noRetryOptions,
          silentDropRecorder,
        }).then(
          () => null,
          (error) => error
        )
        expect(failure).toMatchObject({ name: 'ShapeMismatchError', code: 'shape_mismatch' })
        expect(silentDropRecorder).toHaveBeenCalledTimes(1)
      }
    )

    it('#1054 R3: a non-OK stat alone is NOT the sentinel — stat without total 0 still rejects typed', async () => {
      const silentDropRecorder = vi.fn().mockResolvedValue(undefined)
      global.fetch.mockResolvedValue(
        createJsonResponse({ stat: '很抱歉，沒有符合條件的資料!', total: 12 })
      )

      const failure = await fetchInstitutionalInvestors('2026-06-14', {
        ...noRetryOptions,
        silentDropRecorder,
      }).then(
        () => null,
        (error) => error
      )
      expect(failure).toMatchObject({ name: 'ShapeMismatchError', code: 'shape_mismatch' })
      expect(silentDropRecorder).toHaveBeenCalledTimes(1)
    })

    it('#1054: throws a typed ShapeMismatchError (code shape_mismatch) instead of [] when the T86 payload has the wrong shape', async () => {
      const silentDropRecorder = vi.fn().mockResolvedValue(undefined)
      global.fetch.mockResolvedValue(createJsonResponse({ unexpected: true }))

      const failure = await fetchInstitutionalInvestors('2026-04-15', {
        ...noRetryOptions,
        silentDropRecorder,
      }).then(
        () => null,
        (error) => error
      )

      expect(failure).toBeInstanceOf(Error)
      expect(failure).toMatchObject({
        name: 'ShapeMismatchError',
        code: 'shape_mismatch',
        reason: 'shape-mismatch',
      })
      // The silent-drop ledger entry is kept — the throw is in addition to it,
      // not instead of it.
      expect(silentDropRecorder).toHaveBeenCalledTimes(1)
      expect(silentDropRecorder.mock.calls[0][0]).toMatchObject({
        source: 'twse',
        reason: 'shape-mismatch',
        dataset: 'twse-t86',
      })
    })

    it('throws when institutional endpoint returns http error', async () => {
      global.fetch.mockResolvedValue(createJsonResponse(null, 429))

      await expect(fetchInstitutionalInvestors('2026-04-15', noRetryOptions)).rejects.toThrow(
        /TWSE request failed \(429\)/
      )
    })
  })

  describe('fetchMarginTradingBalances', () => {
    it('wraps the direct margin endpoint with retry/backoff', async () => {
      const sleep = vi.fn().mockResolvedValue(undefined)
      global.fetch.mockResolvedValueOnce(createJsonResponse(null, 503)).mockResolvedValueOnce(
        createJsonResponse({
          stat: 'OK',
          date: '20260415',
          tables: [
            {
              fields: marginFields,
              groups: marginGroups,
              data: [
                [
                  '2330',
                  '台積電',
                  '1',
                  '2',
                  '0',
                  '10',
                  '12',
                  '100',
                  '3',
                  '4',
                  '0',
                  '20',
                  '24',
                  '200',
                  '5',
                  '',
                ],
              ],
            },
          ],
        })
      )

      const rows = await fetchMarginTradingBalances('2026-04-15', {
        retryOptions: { maxAttempts: 3, minSpacingMs: 0, sleep, random: () => 0 },
      })

      expect(global.fetch).toHaveBeenCalledTimes(2)
      expect(sleep).toHaveBeenCalledWith(1000)
      expect(rows[0]).toMatchObject({
        code: '2330',
        marginBuy: 1,
        shortSell: 4,
      })
    })
  })
})
