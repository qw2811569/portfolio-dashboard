import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchShareholdingFromOfficial } from '../../../src/lib/dataAdapters/twseShareholdingAdapter.js'

const originalFetch = global.fetch
const immediateRetryOptions = { minSpacingMs: 0, sleep: () => Promise.resolve(), random: () => 0 }
const noRetryOptions = { maxAttempts: 1, minSpacingMs: 0 }

function mockJsonResponse(payload, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => payload,
  }
}

describe('twseShareholdingAdapter', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    global.fetch = originalFetch
  })

  it('normalizes listed TWSE shareholding rows to the FinMind transform shape', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      mockJsonResponse({
        stat: 'OK',
        date: '20260511',
        fields: [
          'code',
          'name',
          'isin',
          'issued',
          'remainingShares',
          'foreignShares',
          'remainingRatio',
          'foreignRatio',
          'upperLimit',
          'cnUpperLimit',
          'note',
          'declaredAt',
        ],
        data: [
          [
            '2330',
            '台積電',
            'TW0002330008',
            '25,932,524,521',
            '7,623,889,633',
            '18,308,634,888',
            29.39,
            70.6,
            '100.00',
            '100.00',
            '',
            '114/11/25',
          ],
        ],
      })
    )

    const rows = await fetchShareholdingFromOfficial('2330', {
      startDate: '2026-05-11',
      endDate: '2026-05-11',
      market: 'listed',
    })

    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(String(global.fetch.mock.calls[0][0])).toContain('/fund/MI_QFIIS?')
    expect(rows).toEqual([
      {
        date: '2026-05-11',
        requestedTradingDay: '2026-05-11',
        asOf: '2026-05-11',
        isFallback: false,
        stockName: '台積電',
        foreignShares: 18308634888,
        foreignRemainingShares: 7623889633,
        foreignShareRatio: 70.6,
        foreignRemainRatio: 29.39,
        foreignUpperLimitRatio: 100,
        sharesIssued: 25932524521,
        declaredAt: '2025-11-25',
        note: null,
      },
    ])
  })

  it("preserves missing share levels as null while keeping the string '0' as a real zero", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      mockJsonResponse({
        stat: 'OK',
        date: '20260511',
        data: [['2330', '台積電', 'TW0002330008', '--', '', '-', '--', '-', '0', '', '', '']],
      })
    )

    const rows = await fetchShareholdingFromOfficial('2330', {
      startDate: '2026-05-11',
      endDate: '2026-05-11',
      market: 'listed',
    })

    expect(rows[0]).toMatchObject({
      foreignShares: null,
      foreignRemainingShares: null,
      foreignShareRatio: null,
      foreignRemainRatio: null,
      foreignUpperLimitRatio: 0,
      sharesIssued: null,
    })
    expect(rows.rows).toBe(rows)
    expect(rows.asOf).toBe('2026-05-11')
    expect(rows.source).toBe('twse')
    expect(rows.isPartial).toBe(false)
    expect(rows.missingFields).toEqual([
      'foreignShares',
      'foreignRemainingShares',
      'foreignShareRatio',
      'foreignRemainRatio',
      'sharesIssued',
    ])
    expect(rows.errors).toEqual([])
  })

  it('walks an auto-routed weekend request back to Friday and exposes exact row freshness', async () => {
    const queriedDates = []
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      const date = new URL(url).searchParams.get('date')
      if (date) queriedDates.push(date)

      if (url.includes('/fund/MI_QFIIS') && date === '20260717') {
        return mockJsonResponse({
          stat: 'OK',
          date: '20260717',
          data: [
            [
              '2330',
              '台積電',
              'TW0002330008',
              '25,932,524,521',
              '7,623,889,633',
              '18,308,634,888',
              '29.39',
              '70.60',
              '100.00',
              '100.00',
              '',
              '115/07/17',
            ],
          ],
        })
      }

      if (url.includes('/fund/MI_QFIIS')) {
        return mockJsonResponse({ stat: 'OK', date, data: [] })
      }

      if (url.includes('/qfii/qfii_result.php')) {
        return mockJsonResponse({ stat: 'ok', tables: [{ data: [] }] })
      }

      throw new Error(`unexpected fetch ${url}`)
    })

    const rows = await fetchShareholdingFromOfficial('2330', {
      startDate: '2026-07-18',
      endDate: '2026-07-18',
      market: 'auto',
      retryOptions: noRetryOptions,
    })

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      date: '2026-07-17',
      asOf: '2026-07-17',
      isFallback: true,
      requestedTradingDay: '2026-07-18',
      stockName: '台積電',
    })
    expect(rows.provenance).toMatchObject({ source: 'twse', freshness: 'live' })
    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(queriedDates).toEqual(['20260717'])
  })

  it('caps empty auto walk-back at five trading days and skips the redundant OpenAPI fallback', async () => {
    const listedDates = []
    const otcDates = []
    global.fetch = vi.fn(async (input) => {
      const url = String(input)

      if (url.includes('/fund/MI_QFIIS')) {
        const date = new URL(url).searchParams.get('date')
        listedDates.push(date)
        return mockJsonResponse({ stat: 'OK', date, data: [] })
      }

      if (url.includes('/qfii/qfii_result.php')) {
        const rocDate = new URL(url).searchParams.get('d')
        otcDates.push(rocDate)
        return mockJsonResponse({ stat: 'ok', tables: [{ date: rocDate, data: [] }] })
      }

      throw new Error(`unexpected fetch ${url}`)
    })

    const rows = await fetchShareholdingFromOfficial('9999', {
      startDate: '2026-07-17',
      endDate: '2026-07-17',
      market: 'auto',
      retryOptions: noRetryOptions,
    })

    expect(rows).toEqual([])
    expect(rows.provenance).toMatchObject({ source: 'tpex', freshness: 'live' })
    expect(global.fetch).toHaveBeenCalledTimes(10)
    expect(global.fetch.mock.calls.length).toBeLessThanOrEqual(5 * 2)
    expect(listedDates).toEqual(['20260717', '20260716', '20260715', '20260714', '20260713'])
    expect(otcDates).toEqual(['115/07/17', '115/07/16', '115/07/15', '115/07/14', '115/07/13'])
    expect(
      global.fetch.mock.calls.some(([input]) =>
        String(input).includes('/openapi/v1/tpex_3insti_qfii')
      )
    ).toBe(false)
  })

  it('stops auto walk-back on a non-ok official status instead of counting it as an empty day', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/fund/MI_QFIIS')) {
        return mockJsonResponse({ stat: '查詢失敗', data: [] })
      }
      if (url.includes('/qfii/qfii_result.php')) {
        return mockJsonResponse({ stat: 'ok', tables: [{ data: [] }] })
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    await expect(
      fetchShareholdingFromOfficial('9999', {
        startDate: '2026-07-17',
        endDate: '2026-07-17',
        market: 'auto',
        retryOptions: noRetryOptions,
      })
    ).rejects.toMatchObject({ code: 'OFFICIAL_NON_OK_STATUS' })

    expect(global.fetch).toHaveBeenCalledTimes(2)
  })

  it('normalizes OTC TPEx shareholding rows to the FinMind transform shape', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      mockJsonResponse({
        stat: 'ok',
        date: '20260511',
        tables: [
          {
            date: '115/05/11',
            fields: [
              'rank',
              'code',
              'name',
              'issued',
              'remainingShares',
              'foreignShares',
              'remainingRatio',
              'foreignRatio',
              'upperLimit',
              'note',
            ],
            data: [
              [
                '52',
                '6488',
                '環球晶',
                '478,113,725',
                '333,687,719',
                '144,426,006',
                '69.79%',
                '30.2%',
                '100%',
                '',
              ],
            ],
          },
        ],
      })
    )

    const rows = await fetchShareholdingFromOfficial('6488', {
      startDate: '2026-05-11',
      endDate: '2026-05-11',
      market: 'otc',
    })

    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(String(global.fetch.mock.calls[0][0])).toContain('/qfii/qfii_result.php?')
    expect(rows).toEqual([
      {
        date: '2026-05-11',
        requestedTradingDay: '2026-05-11',
        asOf: '2026-05-11',
        isFallback: false,
        stockName: '環球晶',
        foreignShares: 144426006,
        foreignRemainingShares: 333687719,
        foreignShareRatio: 30.2,
        foreignRemainRatio: 69.79,
        foreignUpperLimitRatio: 100,
        sharesIssued: 478113725,
        declaredAt: null,
        note: null,
      },
    ])
  })

  it('replays the official TPEx OpenAPI FMI-held ratio key without inventing an alias', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/qfii/qfii_result.php')) {
        return mockJsonResponse({ stat: 'ok', tables: [{ date: '188/01/01', data: [] }] })
      }
      if (url.includes('/openapi/v1/tpex_3insti_qfii')) {
        return mockJsonResponse([
          {
            Date: '1880101',
            Rank: '1',
            SecuritiesCompanyCode: '6488',
            CompanyName: '環球晶',
            NumberOfSharesIssued: '478,113,725',
            'AvailableSharesForOC/FIToInvest': '58,093,390',
            'CurrentlySharesOC/FIHeld': '420,020,335',
            'PercentageOfAvailableInvestmentForOC/FI': '12.15%',
            'PercentageOfSharesOC/FMIHeld': '87.85%',
            UpperLimitOfRegulatedInvestment: '100%',
            Note: '',
          },
        ])
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    const rows = await fetchShareholdingFromOfficial('6488', {
      startDate: '2099-01-01',
      endDate: '2099-01-01',
      market: 'otc',
      retryOptions: noRetryOptions,
    })

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      date: '2099-01-01',
      foreignShares: 420020335,
      foreignShareRatio: 87.85,
      sharesIssued: 478113725,
    })
    expect(global.fetch).toHaveBeenCalledTimes(2)
  })

  it('falls through from TWSE to TPEx when auto routing an OTC stock', async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(mockJsonResponse({ stat: 'OK', date: '20260511', data: [] }))
      .mockResolvedValueOnce(
        mockJsonResponse({
          tables: [
            {
              date: '115/05/11',
              data: [
                [
                  '1',
                  '6488',
                  '環球晶',
                  '478,113,725',
                  '333,687,719',
                  '144,426,006',
                  '69.79%',
                  '30.2%',
                  '100%',
                  '',
                ],
              ],
            },
          ],
        })
      )

    const rows = await fetchShareholdingFromOfficial('6488', {
      startDate: '2026-05-11',
      endDate: '2026-05-11',
      market: 'auto',
    })

    expect(global.fetch).toHaveBeenCalledTimes(2)
    expect(rows[0]).toMatchObject({ date: '2026-05-11', stockName: '環球晶' })
  })

  it('still tries TPEx in auto mode when the TWSE probe fails', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/fund/MI_QFIIS')) return mockJsonResponse({}, { ok: false, status: 503 })
      if (url.includes('/qfii/qfii_result.php')) {
        return mockJsonResponse({
          tables: [
            {
              date: '115/05/11',
              data: [
                [
                  '1',
                  '6488',
                  '環球晶',
                  '478,113,725',
                  '333,687,719',
                  '144,426,006',
                  '69.79%',
                  '30.2%',
                  '100%',
                  '',
                ],
              ],
            },
          ],
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    const rows = await fetchShareholdingFromOfficial('6488', {
      startDate: '2026-05-11',
      endDate: '2026-05-11',
      market: 'auto',
      retryOptions: immediateRetryOptions,
    })

    expect(global.fetch).toHaveBeenCalledTimes(4)
    expect(
      global.fetch.mock.calls.filter(([input]) => String(input).includes('/fund/MI_QFIIS'))
    ).toHaveLength(3)
    expect(
      global.fetch.mock.calls.filter(([input]) => String(input).includes('/qfii/qfii_result.php'))
    ).toHaveLength(1)
    expect(rows[0]).toMatchObject({ date: '2026-05-11', foreignShares: 144426006 })
  })

  it('converts ROC text dates to ISO dates', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      mockJsonResponse({
        tables: [
          {
            date: '民國 115年 5月 11日',
            data: [
              [
                '1',
                '6488',
                '環球晶',
                '478,113,725',
                '333,687,719',
                '144,426,006',
                '69.79%',
                '30.2%',
                '100%',
                '',
              ],
            ],
          },
        ],
      })
    )

    const rows = await fetchShareholdingFromOfficial('6488', {
      startDate: '2026-05-11',
      endDate: '2026-05-11',
      market: 'otc',
    })

    expect(rows[0]?.date).toBe('2026-05-11')
  })

  it('returns empty without throwing for ETFs and warrants', async () => {
    global.fetch = vi.fn()

    await expect(
      fetchShareholdingFromOfficial('00637L', {
        startDate: '2026-05-11',
        endDate: '2026-05-11',
      })
    ).resolves.toEqual([])
    await expect(
      fetchShareholdingFromOfficial('702157', {
        startDate: '2026-05-11',
        endDate: '2026-05-11',
      })
    ).resolves.toEqual([])
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('throws official HTTP errors so callers can fall back', async () => {
    global.fetch = vi.fn().mockResolvedValue(mockJsonResponse({}, { ok: false, status: 503 }))

    await expect(
      fetchShareholdingFromOfficial('2330', {
        startDate: '2026-05-11',
        endDate: '2026-05-11',
        market: 'listed',
      })
    ).rejects.toMatchObject({ status: 503 })
  })

  it('turns AbortController timeouts into TimeoutError', async () => {
    global.fetch = vi.fn(
      (_url, { signal } = {}) =>
        new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => {
            const error = new Error('aborted')
            error.name = 'AbortError'
            reject(error)
          })
        })
    )

    await expect(
      fetchShareholdingFromOfficial('2330', {
        startDate: '2026-05-11',
        endDate: '2026-05-11',
        market: 'listed',
        timeoutMs: 1,
        retryOptions: noRetryOptions,
      })
    ).rejects.toMatchObject({ name: 'TimeoutError' })
  })

  it('Wave 6.4c · listed range fans out TWSE MI_QFIIS per-day and re-filters', async () => {
    const datesProbed = []
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      const dateMatch = url.match(/date=(\d{8})/)
      if (dateMatch) datesProbed.push(dateMatch[1])
      const requestedIsoDate = dateMatch
        ? `${dateMatch[1].slice(0, 4)}-${dateMatch[1].slice(4, 6)}-${dateMatch[1].slice(6, 8)}`
        : '2026-05-15'
      return {
        ok: true,
        status: 200,
        json: async () => ({
          stat: 'OK',
          date: requestedIsoDate,
          data: [
            [
              '2330',
              '台積電',
              '',
              '1000000',
              '500000',
              '500000',
              '50.0',
              '50.0',
              '100.0',
              '',
              '',
              '',
            ],
          ],
        }),
      }
    })

    const rows = await fetchShareholdingFromOfficial('2330', {
      startDate: '2026-05-13',
      endDate: '2026-05-15',
      market: 'listed',
    })

    expect(datesProbed.length).toBeGreaterThan(1)
    expect(new Set(datesProbed).size).toBe(datesProbed.length)
    const returnedDates = rows.map((r) => r.date).sort()
    expect(returnedDates).toEqual(
      expect.arrayContaining(['2026-05-13', '2026-05-14', '2026-05-15'])
    )
    expect(rows.provenance).toMatchObject({ source: 'twse', freshness: 'live' })
  })

  it('keeps 91 successful days and exact partial metadata when 1 of 92 days returns 503', async () => {
    let inFlight = 0
    let maxInFlight = 0
    global.fetch = vi.fn(async (input) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      const url = String(input)
      const dateMatch = url.match(/date=(\d{8})/)
      const compactDate = dateMatch?.[1] || ''
      await new Promise((resolve) => setTimeout(resolve, 1))
      inFlight -= 1
      if (compactDate === '20260215') {
        return { ok: false, status: 503, json: async () => ({}) }
      }
      return mockJsonResponse({
        stat: 'OK',
        date: compactDate,
        data: [
          [
            '2330',
            '台積電',
            '',
            '1000000',
            '500000',
            '500000',
            '50.0',
            '50.0',
            '100.0',
            '',
            '',
            '',
          ],
        ],
      })
    })

    const rows = await fetchShareholdingFromOfficial('2330', {
      startDate: '2026-01-01',
      endDate: '2026-04-02',
      market: 'listed',
      retryOptions: noRetryOptions,
    })

    expect(rows).toHaveLength(91)
    expect(new Set(rows.map((row) => row.date)).size).toBe(91)
    expect(rows.at(-1)?.date).toBe('2026-04-02')
    expect(rows.rows).toBe(rows)
    expect(rows.asOf).toBe('2026-04-02')
    expect(rows.source).toBe('twse')
    expect(rows.isPartial).toBe(true)
    expect(rows.missingFields).toEqual([])
    expect(rows.errors).toEqual([{ date: '2026-02-15', reason: 'http-5xx' }])
    expect(rows.provenance).toMatchObject({
      source: 'twse',
      freshness: 'fallback',
      fallbackReason: 'twse-partial',
    })
    expect(maxInFlight).toBeGreaterThan(1)
    expect(maxInFlight).toBeLessThanOrEqual(5)
    expect(global.fetch).toHaveBeenCalledTimes(92)
  })

  it('auto range preserves listed failure metadata when the OTC attempt is clean-empty', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/fund/MI_QFIIS')) {
        return mockJsonResponse({}, { ok: false, status: 503 })
      }
      if (url.includes('/qfii/qfii_result.php')) {
        const date = new URL(url).searchParams.get('d')
        return mockJsonResponse({ stat: 'ok', tables: [{ date, data: [] }] })
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    const rows = await fetchShareholdingFromOfficial('2330', {
      startDate: '2026-05-14',
      endDate: '2026-05-15',
      market: 'auto',
      retryOptions: noRetryOptions,
    })

    expect(rows).toEqual([])
    expect(rows.provenance).toMatchObject({
      source: 'twse',
      freshness: 'fallback',
      fallbackReason: 'twse-partial',
    })
    expect(rows.isPartial).toBe(true)
    expect(rows.errors).toEqual([
      { date: '2026-05-14', reason: 'http-5xx' },
      { date: '2026-05-15', reason: 'http-5xx' },
    ])
  })

  it('Wave 6.4c · OTC range fans out TPEx qfii_result.php per-day with ROC YYY/MM/DD format', async () => {
    // Codex R1 audit: assert the exact ROC `115/MM/DD` sequence to lock in
    // the qfii_result.php date contract (different from other TPEx endpoints
    // which use Gregorian YYYY/MM/DD). PR #165 R1 P1.2 lesson: tests must
    // verify the URL contract, not just call counts.
    const datesProbed = []
    let urlCount = 0
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      urlCount += 1
      const dateMatch = url.match(/[?&]d=(\d{2,3}(?:\/|%2F)\d{2}(?:\/|%2F)\d{2})/)
      if (dateMatch) datesProbed.push(decodeURIComponent(dateMatch[1]))
      return {
        ok: true,
        status: 200,
        json: async () => ({
          tables: [{ date: '115/05/15', data: [] }],
        }),
      }
    })

    await fetchShareholdingFromOfficial('6488', {
      startDate: '2026-05-13',
      endDate: '2026-05-15',
      market: 'otc',
      retryOptions: noRetryOptions,
    })

    // Distinct ROC dates 115/05/13, 115/05/14, 115/05/15 — NOT three copies
    // of latest day (regression guard for the TPEx-ignores-POST-date class
    // of bug fixed in 6.4b for other endpoints).
    expect(datesProbed.sort()).toEqual(['115/05/13', '115/05/14', '115/05/15'])
    // R1 P2 test: OpenAPI fallback must be SKIPPED in range mode (it's
    // single-day-only and would otherwise inject today's row into the range).
    // qfii_result.php was probed 3 times; OpenAPI's `/openapi/v1/tpex_3insti_qfii`
    // endpoint should NOT appear in any of those URLs.
    expect(urlCount).toBe(3)
    const allUrls = global.fetch.mock.calls.map((call) => String(call[0]))
    expect(allUrls.every((u) => !u.includes('/openapi/v1/tpex_3insti_qfii'))).toBe(true)
  })

  it('normalizes 8-digit non-Gregorian ROC declaredAt dates via rocYmdToIso', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      mockJsonResponse({
        stat: 'OK',
        date: '20260511',
        data: [
          [
            '2330',
            '台積電',
            'TW0002330008',
            '1000',
            '500',
            '500',
            '50',
            '50',
            '100',
            '0',
            '',
            '11411250',
          ],
        ],
      })
    )

    const rows = await fetchShareholdingFromOfficial('2330', {
      startDate: '2026-05-11',
      endDate: '2026-05-11',
      market: 'listed',
      retryOptions: noRetryOptions,
    })

    expect(rows[0].declaredAt).toBe('2025-11-25')
  })
})
