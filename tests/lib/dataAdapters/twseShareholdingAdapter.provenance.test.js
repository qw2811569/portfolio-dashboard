import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  fetchShareholdingFromOfficial,
  fetchShareholdingFromOfficialSourceResult,
} from '../../../src/lib/dataAdapters/twseShareholdingAdapter.js'

const originalFetch = global.fetch

function mockJsonResponse(payload, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => payload,
  }
}

describe('twseShareholdingAdapter provenance', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    global.fetch = originalFetch
  })

  it('TWSE shareholding result includes provenance with source=twse', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      mockJsonResponse({
        stat: 'OK',
        date: '20260511',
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

    expect(rows).toHaveLength(1)
    expect(rows.provenance).toMatchObject({
      source: 'twse',
      freshness: 'live',
      preliminary: false,
      fallbackReason: null,
    })
  })

  it('TPEx shareholding result includes provenance with source=tpex', async () => {
    global.fetch = vi.fn().mockResolvedValue(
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
      market: 'otc',
    })

    expect(rows).toHaveLength(1)
    expect(rows.provenance).toMatchObject({
      source: 'tpex',
      freshness: 'live',
    })
  })

  it('source-result wrapper returns fallback provenance when official fetch fails', async () => {
    global.fetch = vi.fn().mockResolvedValue(mockJsonResponse({}, { ok: false, status: 503 }))

    await expect(
      fetchShareholdingFromOfficialSourceResult('2330', {
        startDate: '2026-05-11',
        endDate: '2026-05-11',
        market: 'listed',
      })
    ).resolves.toEqual({
      rows: [],
      asOf: null,
      source: 'twse',
      isPartial: false,
      missingFields: [],
      errors: [{ date: null, reason: 'http-5xx' }],
      data: null,
      provenance: expect.objectContaining({
        source: 'twse',
        freshness: 'fallback',
        fallbackReason: 'http-5xx',
      }),
    })
  })
})
