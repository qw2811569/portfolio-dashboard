import { afterEach, describe, expect, it, vi } from 'vitest'

import { fetchRiskFromOfficial } from '../../../src/lib/dataAdapters/twseRiskAdapter.js'

const originalFetch = global.fetch

function mockJsonResponse(payload, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => payload,
  }
}

describe('twseRiskAdapter', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    global.fetch = originalFetch
  })

  it('TWSE listed stock with warning · risk type=warning', async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse([
          {
            Date: '1150517',
            Code: '2330',
            Name: '台積電',
            NumberOfAnnouncement: '1',
            TradingInfoForAttention: '股價異常波動',
          },
        ])
      )
      .mockResolvedValueOnce(mockJsonResponse([]))
      .mockResolvedValueOnce(mockJsonResponse([]))

    const rows = await fetchRiskFromOfficial('2330', {
      market: 'listed',
      today: '2026-05-17',
      transport: 'direct',
    })

    expect(String(global.fetch.mock.calls[0][0])).toContain('/announcement/notice')
    expect(String(global.fetch.mock.calls[1][0])).toContain('/announcement/punish')
    expect(String(global.fetch.mock.calls[2][0])).toContain('/announcement/measures')
    expect(rows).toEqual([
      expect.objectContaining({
        code: '2330',
        name: '台積電',
        type: 'warning',
        startDate: '2026-05-17',
        endDate: '2026-05-17',
        daysRemaining: 0,
      }),
    ])
    expect(rows[0].reason).toContain('股價異常波動')
    expect(rows.provenance).toMatchObject({ source: 'twse', freshness: 'live' })
  })

  it('TWSE listed stock no risk · empty', async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(mockJsonResponse([{ Code: '2454', Name: '聯發科', Date: '1150515' }]))
      .mockResolvedValueOnce(mockJsonResponse([]))
      .mockResolvedValueOnce(mockJsonResponse([]))

    const rows = await fetchRiskFromOfficial('2330', {
      market: 'listed',
      today: '2026-05-17',
      transport: 'direct',
    })

    expect(rows).toEqual([])
    expect(rows.provenance).toMatchObject({ source: 'twse', freshness: 'live' })
  })

  it('TPEx OTC stock disposition · type=disposition', async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(mockJsonResponse([]))
      .mockResolvedValueOnce(
        mockJsonResponse([
          {
            Date: '1150515',
            SecuritiesCompanyCode: '6488',
            CompanyName: '環球晶',
            DispositionPeriod: '1150516~1150520',
            DispositionReasons: '連續三次達注意標準',
            DisposalCondition: '人工管制撮合作業',
          },
        ])
      )
      .mockResolvedValueOnce(mockJsonResponse([]))

    const rows = await fetchRiskFromOfficial('6488', {
      market: 'otc',
      today: '2026-05-17',
      transport: 'direct',
    })

    expect(String(global.fetch.mock.calls[0][0])).toContain('/tpex_trading_warning_information')
    expect(String(global.fetch.mock.calls[1][0])).toContain('/tpex_disposal_information')
    expect(String(global.fetch.mock.calls[2][0])).toContain('/tpex_cmode')
    expect(rows).toEqual([
      expect.objectContaining({
        code: '6488',
        name: '環球晶',
        type: 'disposition',
        startDate: '2026-05-16',
        endDate: '2026-05-20',
        reason: expect.stringContaining('連續三次達注意標準'),
      }),
    ])
    expect(rows.provenance).toMatchObject({ source: 'tpex', freshness: 'live' })
  })

  it('daysRemaining computed from endDate', async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(mockJsonResponse([]))
      .mockResolvedValueOnce(
        mockJsonResponse([
          {
            Date: '1150515',
            Code: '1597',
            Name: '直得',
            DispositionPeriod: '115/05/16～115/05/20',
            ReasonsOfDisposition: '連續三次',
          },
        ])
      )
      .mockResolvedValueOnce(mockJsonResponse([]))

    const rows = await fetchRiskFromOfficial('1597', {
      market: 'listed',
      today: '2026-05-17',
      transport: 'direct',
    })

    expect(rows[0]).toMatchObject({
      endDate: '2026-05-20',
      daysRemaining: 3,
    })
  })

  it('expired risk (endDate < today) excluded', async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(mockJsonResponse([]))
      .mockResolvedValueOnce(
        mockJsonResponse([
          {
            Date: '1150510',
            Code: '1597',
            Name: '直得',
            DispositionPeriod: '115/05/10～115/05/16',
            ReasonsOfDisposition: '連續三次',
          },
        ])
      )
      .mockResolvedValueOnce(mockJsonResponse([]))

    const rows = await fetchRiskFromOfficial('1597', {
      market: 'listed',
      today: '2026-05-17',
      transport: 'direct',
    })

    expect(rows).toEqual([])
  })

  it('expired attention announcement is inactive instead of staying open-ended forever', async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse([
          {
            Date: '1150515',
            Code: '2330',
            Name: '台積電',
            TradingInfoForAttention: '過期注意資訊',
          },
        ])
      )
      .mockResolvedValueOnce(mockJsonResponse([]))
      .mockResolvedValueOnce(mockJsonResponse([]))

    const rows = await fetchRiskFromOfficial('2330', {
      market: 'listed',
      today: '2026-05-17',
      transport: 'direct',
    })

    expect(rows).toEqual([])
  })

  it('keeps a 2026-07-24 warning active at 2026-07-25 00:30 Taipei', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-24T16:30:00.000Z'))
    try {
      global.fetch = vi
        .fn()
        .mockResolvedValueOnce(
          mockJsonResponse([
            {
              Date: '2026-07-24',
              Code: '2330',
              Name: '台積電',
              TradingInfoForAttention: '跨台北午夜仍有效的注意資訊',
            },
          ])
        )
        .mockResolvedValueOnce(mockJsonResponse([]))
        .mockResolvedValueOnce(mockJsonResponse([]))

      const rows = await fetchRiskFromOfficial('2330', {
        market: 'listed',
        transport: 'direct',
      })

      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        code: '2330',
        type: 'warning',
        startDate: '2026-07-24',
        endDate: '2026-07-24',
        daysRemaining: 0,
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('risk endpoint failure falls back to empty rows without throwing', async () => {
    global.fetch = vi.fn().mockRejectedValue(new Error('upstream 503'))

    const rows = await fetchRiskFromOfficial('2330', {
      market: 'listed',
      today: '2026-05-17',
      transport: 'direct',
    })

    expect(rows).toEqual([])
    expect(rows.provenance).toMatchObject({
      source: 'twse',
      freshness: 'fallback',
      fallbackReason: 'http-5xx',
    })
  })

  it('SWEEP-7 (#9): a degraded-200 proxy response is honest fallback, not authoritative-empty live', async () => {
    // The proxy returns HTTP 200 with {degraded:true, data:[]} on an upstream failure. Old code
    // ran normalizePayloadRows → [] rows, no throw → freshness:'live' (a masked outage).
    const degraded = () =>
      mockJsonResponse({ degraded: true, reason: 'upstream-fetch-failed', data: [] })
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(degraded())
      .mockResolvedValueOnce(degraded())
      .mockResolvedValueOnce(degraded())

    const rows = await fetchRiskFromOfficial('2330', {
      market: 'listed',
      today: '2026-05-17',
      transport: 'direct',
    })

    expect(rows).toEqual([])
    expect(rows.provenance.freshness).toBe('fallback')
    expect(rows.provenance.freshness).not.toBe('live')
  })

  // B-032 (full-sweep 2026-05-25): transport switch.
  // Browser transport routes through `/api/twse-announcement`; server
  // transport hits upstream directly. The proxy keeps the same JSON
  // payload contract, so parsers + provenance remain unchanged.
  describe('B-032 transport switch', () => {
    it('browser transport routes TWSE listed risk through /api/twse-announcement', async () => {
      global.fetch = vi
        .fn()
        .mockResolvedValueOnce(
          mockJsonResponse([
            { Date: '1150517', Code: '2330', Name: '台積電', TradingInfoForAttention: '注意' },
          ])
        )
        .mockResolvedValueOnce(mockJsonResponse([]))
        .mockResolvedValueOnce(mockJsonResponse([]))

      const rows = await fetchRiskFromOfficial('2330', {
        market: 'listed',
        today: '2026-05-17',
        transport: 'browser',
      })

      const urls = global.fetch.mock.calls.map((call) => String(call[0]))
      expect(urls[0]).toContain('/api/twse-announcement?source=twse&type=warning')
      expect(urls[1]).toContain('/api/twse-announcement?source=twse&type=disposition')
      expect(urls[2]).toContain('/api/twse-announcement?source=twse&type=measures')
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ code: '2330', type: 'warning' })
    })

    it('browser transport routes TPEx OTC risk through /api/twse-announcement', async () => {
      global.fetch = vi.fn().mockResolvedValue(mockJsonResponse([]))

      await fetchRiskFromOfficial('6488', {
        market: 'otc',
        today: '2026-05-17',
        transport: 'browser',
      })

      const urls = global.fetch.mock.calls.map((call) => String(call[0]))
      expect(urls.every((u) => u.includes('/api/twse-announcement?source=tpex'))).toBe(true)
      expect(urls.some((u) => u.includes('type=warning'))).toBe(true)
      expect(urls.some((u) => u.includes('type=disposition'))).toBe(true)
      expect(urls.some((u) => u.includes('type=measures'))).toBe(true)
    })

    it('default transport in jsdom env (window defined) routes through proxy', async () => {
      global.fetch = vi.fn().mockResolvedValue(mockJsonResponse([]))

      await fetchRiskFromOfficial('2330', { market: 'listed', today: '2026-05-17' })

      expect(global.fetch.mock.calls[0][0]).toContain('/api/twse-announcement')
    })

    it('proxy URL preserves parser contract — disposition rows still parse via proxy', async () => {
      global.fetch = vi
        .fn()
        .mockResolvedValueOnce(mockJsonResponse([]))
        .mockResolvedValueOnce(
          mockJsonResponse([
            {
              Date: '1150515',
              Code: '1597',
              Name: '直得',
              DispositionPeriod: '115/05/16～115/05/20',
              ReasonsOfDisposition: '連續三次',
            },
          ])
        )
        .mockResolvedValueOnce(mockJsonResponse([]))

      const rows = await fetchRiskFromOfficial('1597', {
        market: 'listed',
        today: '2026-05-17',
        transport: 'browser',
      })

      expect(rows[0]).toMatchObject({
        code: '1597',
        type: 'disposition',
        startDate: '2026-05-16',
        endDate: '2026-05-20',
        daysRemaining: 3,
      })
    })

    it('explicit transport:direct keeps upstream URLs even in jsdom', async () => {
      global.fetch = vi.fn().mockResolvedValue(mockJsonResponse([]))

      await fetchRiskFromOfficial('2330', {
        market: 'listed',
        today: '2026-05-17',
        transport: 'direct',
      })

      const urls = global.fetch.mock.calls.map((call) => String(call[0]))
      expect(urls[0]).toContain('openapi.twse.com.tw')
      expect(urls.some((u) => u.includes('/api/twse-announcement'))).toBe(false)
    })

    // R2 (Codex P3 coverage gap): the auto-detect path that falls back
    // to direct when `window` is undefined is what protects serverless
    // functions from self-calling the proxy. Existing tests cover
    // explicit `direct` and explicit `browser` plus jsdom default
    // (which has `window`). Lock the no-window default explicitly by
    // temporarily deleting `globalThis.window` so the resolver takes
    // the `typeof window !== 'undefined'` false branch.
    it('R2: omitted transport in no-window runtime defaults to direct upstream', async () => {
      const savedWindow = globalThis.window
      // jsdom env defines `window` on globalThis; deleting it simulates
      // a Node serverless runtime where SSR/server code would run.
      // @ts-expect-error – intentional teardown for the test
      delete globalThis.window
      try {
        global.fetch = vi.fn().mockResolvedValue(mockJsonResponse([]))

        await fetchRiskFromOfficial('2330', { market: 'listed', today: '2026-05-17' })

        const urls = global.fetch.mock.calls.map((call) => String(call[0]))
        expect(urls.every((u) => u.includes('openapi.twse.com.tw'))).toBe(true)
        expect(urls.some((u) => u.includes('/api/twse-announcement'))).toBe(false)
      } finally {
        globalThis.window = savedWindow
      }
    })
  })
})
