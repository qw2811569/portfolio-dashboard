// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildEmptyTpexExRightsPayload,
  buildEmptyTwseExRightsPayload,
} from '../fixtures/tpex-ex-rights-empty.js'

const {
  queryFinMindDataset,
  readDailyEventsSnapshotMock,
  writeDailyEventsSnapshotMock,
  readExRightsSnapshotMock,
  writeExRightsSnapshotMock,
  markCronOutcomeMock,
  loadTrackedStocksWithFallback,
} = vi.hoisted(() => ({
  queryFinMindDataset: vi.fn(),
  readDailyEventsSnapshotMock: vi.fn().mockResolvedValue(null),
  writeDailyEventsSnapshotMock: vi.fn(),
  readExRightsSnapshotMock: vi.fn().mockResolvedValue(null),
  writeExRightsSnapshotMock: vi.fn().mockResolvedValue(undefined),
  markCronOutcomeMock: vi.fn().mockResolvedValue(undefined),
  loadTrackedStocksWithFallback: vi.fn(),
}))

vi.mock('../../api/_lib/finmind-governor.js', () => ({
  queryFinMindDataset,
}))

vi.mock('../../api/_lib/daily-events-store.js', () => ({
  readDailyEventsSnapshot: readDailyEventsSnapshotMock,
  writeDailyEventsSnapshot: writeDailyEventsSnapshotMock,
}))

vi.mock('../../api/_lib/ex-rights-store.js', () => ({
  readExRightsSnapshot: readExRightsSnapshotMock,
  writeExRightsSnapshot: writeExRightsSnapshotMock,
}))

vi.mock('../../src/lib/cronLastSuccess.js', () => ({
  markCronOutcome: markCronOutcomeMock,
}))

vi.mock('../../api/_lib/tracked-stocks.js', async (importOriginal) => ({
  ...(await importOriginal()),
  loadTrackedStocksWithFallback,
}))

vi.mock('../../api/_lib/cron-lock.js', async (importOriginal) => ({
  ...(await importOriginal()),
  withCronLock: async (_name, _options, fn) => fn(),
}))

import {
  fetchFinMindNewsEvents,
  resolveDailyEventsCronOutcome,
} from '../../api/cron/collect-daily-events.js'

describe('api/cron/collect-daily-events', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    vi.clearAllMocks()
    readDailyEventsSnapshotMock.mockResolvedValue(null)
    readExRightsSnapshotMock.mockResolvedValue(null)
    writeExRightsSnapshotMock.mockResolvedValue(undefined)
    delete process.env.NEWS_SOURCE_QUALITY_MODE
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input || '')
      if (url.includes('TWT49U')) {
        const payload = buildEmptyTwseExRightsPayload()
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify(payload),
          json: async () => payload,
        }
      }
      if (url.includes('exDailyQ')) {
        const payload = buildEmptyTpexExRightsPayload(url)
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify(payload),
          json: async () => payload,
        }
      }
      if (url.includes('TWT48U')) {
        return {
          ok: true,
          status: 200,
          text: async () => '',
          json: async () => ({
            stat: 'OK',
            fields: [
              '除權除息日期',
              '股票代號',
              '名稱',
              '除權息',
              '無償配股率',
              '現金增資配股率',
              '現金增資認購價',
              '現金股利',
            ],
            data: [],
          }),
        }
      }
      return {
        ok: true,
        status: 200,
        text: async () => '',
        json: async () => ({ status: 200, data: [] }),
      }
    })
  })

  afterEach(() => {
    delete process.env.NEWS_SOURCE_QUALITY_MODE
    globalThis.fetch = originalFetch
  })

  it('drops hard FinMind news before the top-5 slice in enforce mode', async () => {
    process.env.NEWS_SOURCE_QUALITY_MODE = 'enforce'
    queryFinMindDataset.mockResolvedValue([
      {
        date: '2026-05-19',
        title: '台積電 今日股價與討論-股市爆料同學會',
        link: 'https://www.cmoney.tw/forum/article/1',
      },
      ...Array.from({ length: 5 }, (_, index) => ({
        date: '2026-05-19',
        title: `台積電乾淨新聞 ${index + 1}`,
        link: `https://example.com/news/${index + 1}`,
      })),
    ])

    const events = await fetchFinMindNewsEvents(['2330'])

    expect(events).toHaveLength(5)
    expect(events.map((item) => item.title)).not.toContain('台積電 今日股價與討論-股市爆料同學會')
    expect(events.map((item) => item.title)).toContain('台積電乾淨新聞 5')
  })

  // ---- RC2 handler-level cron-outcome marker tests -------------------------
  // collect-daily-events.js reads BLOB_TOKEN from process.env.PUB_BLOB_READ_WRITE_TOKEN
  // at IMPORT TIME (const BLOB_TOKEN, line 14), so we set the env var and re-import a
  // fresh module (vi.resetModules) per test. markCronOutcome + writeDailyEventsSnapshot
  // are mocked (approach A) so we observe the freshness marker directly.

  const BLOB_ENV = 'PUB_BLOB_READ_WRITE_TOKEN'
  const TEST_CRON_SECRET = 'test-cron-secret'

  function restoreEnv(key, value) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }

  function makeReqRes(authorization = `Bearer ${TEST_CRON_SECRET}`) {
    const req = {
      method: 'GET',
      headers: authorization ? { authorization } : {},
    }
    const res = {
      statusCode: 0,
      headers: {},
      body: undefined,
      setHeader(key, value) {
        this.headers[key] = value
      },
      status(code) {
        this.statusCode = code
        return this
      },
      json(payload) {
        this.body = payload
        return this
      },
      end() {
        return this
      },
    }
    return { req, res }
  }

  async function importFreshHandler() {
    vi.resetModules()
    const mod = await import('../../api/cron/collect-daily-events.js')
    return mod.default
  }

  it('handler rejects with 401 when CRON_SECRET is unset', async () => {
    const savedCron = process.env.CRON_SECRET
    delete process.env.CRON_SECRET
    try {
      const handler = await importFreshHandler()
      const { req, res } = makeReqRes(null)

      await handler(req, res)

      expect(res.statusCode).toBe(401)
      expect(res.body).toEqual({ error: 'Unauthorized' })
      expect(writeDailyEventsSnapshotMock).not.toHaveBeenCalled()
      expect(markCronOutcomeMock).not.toHaveBeenCalled()
    } finally {
      restoreEnv('CRON_SECRET', savedCron)
    }
  })

  it('handler rejects with 401 when the configured secret receives a wrong Bearer token', async () => {
    const savedCron = process.env.CRON_SECRET
    process.env.CRON_SECRET = TEST_CRON_SECRET
    try {
      const handler = await importFreshHandler()
      const { req, res } = makeReqRes('Bearer wrong-secret')

      await handler(req, res)

      expect(res.statusCode).toBe(401)
      expect(res.body).toEqual({ error: 'Unauthorized' })
      expect(writeDailyEventsSnapshotMock).not.toHaveBeenCalled()
      expect(markCronOutcomeMock).not.toHaveBeenCalled()
    } finally {
      restoreEnv('CRON_SECRET', savedCron)
    }
  })

  it('handler SUCCESS: writes snapshot then advances freshness via markCronOutcome(produced:true)', async () => {
    const savedBlob = process.env[BLOB_ENV]
    const savedCron = process.env.CRON_SECRET
    const savedCodes = process.env.EVENT_COLLECTION_CODES
    process.env[BLOB_ENV] = 'test-blob-token'
    process.env.CRON_SECRET = TEST_CRON_SECRET
    process.env.EVENT_COLLECTION_CODES = '2330'
    queryFinMindDataset.mockResolvedValue([])
    try {
      writeDailyEventsSnapshotMock.mockResolvedValueOnce(undefined)
      markCronOutcomeMock.mockResolvedValue(undefined)

      const handler = await importFreshHandler()
      const { req, res } = makeReqRes()
      await handler(req, res)

      expect(res.statusCode).toBe(200)
      expect(writeDailyEventsSnapshotMock).toHaveBeenCalledTimes(1)
      expect(writeDailyEventsSnapshotMock).toHaveBeenCalledWith(
        expect.objectContaining({ events: expect.any(Array) }),
        { token: 'test-blob-token' }
      )
      // Load-bearing: the OLD handler advanced freshness via markCronSuccess (never
      // markCronOutcome), so a produced:true markCronOutcome call only happens on the
      // new code. Assert it fired exactly once (not 0 times) with produced:true.
      expect(markCronOutcomeMock).toHaveBeenCalledTimes(1)
      expect(markCronOutcomeMock).toHaveBeenCalledWith(
        'collect-daily-events',
        expect.objectContaining({ produced: true, token: 'test-blob-token' })
      )
    } finally {
      restoreEnv(BLOB_ENV, savedBlob)
      restoreEnv('CRON_SECRET', savedCron)
      restoreEnv('EVENT_COLLECTION_CODES', savedCodes)
    }
  })

  it('handler EXCEPTION: snapshot write rejects → handler catch marks failure via markCronOutcome(produced:false) + res 500', async () => {
    const savedBlob = process.env[BLOB_ENV]
    const savedCron = process.env.CRON_SECRET
    const savedCodes = process.env.EVENT_COLLECTION_CODES
    process.env[BLOB_ENV] = 'test-blob-token'
    process.env.CRON_SECRET = TEST_CRON_SECRET
    process.env.EVENT_COLLECTION_CODES = '2330'
    queryFinMindDataset.mockResolvedValue([])
    try {
      writeDailyEventsSnapshotMock.mockRejectedValueOnce(new Error('blob write exploded'))
      markCronOutcomeMock.mockResolvedValue(undefined)

      const handler = await importFreshHandler()
      const { req, res } = makeReqRes()
      await handler(req, res)

      expect(res.statusCode).toBe(500)
      expect(writeDailyEventsSnapshotMock).toHaveBeenCalledTimes(1)
      // Load-bearing: the OLD catch block wrote NO marker at all, so a produced:false
      // markCronOutcome call in the exception path only happens on the new code. Assert
      // it fired exactly once (not 0 times) with produced:false + the thrown error.
      expect(markCronOutcomeMock).toHaveBeenCalledTimes(1)
      expect(markCronOutcomeMock).toHaveBeenCalledWith(
        'collect-daily-events',
        expect.objectContaining({ produced: false, error: expect.any(Error) })
      )
    } finally {
      restoreEnv(BLOB_ENV, savedBlob)
      restoreEnv('CRON_SECRET', savedCron)
      restoreEnv('EVENT_COLLECTION_CODES', savedCodes)
    }
  })

  it('handler fails closed (500, no write) when reading previous daily-events snapshot throws', async () => {
    const savedBlob = process.env[BLOB_ENV]
    const savedCron = process.env.CRON_SECRET
    const savedCodes = process.env.EVENT_COLLECTION_CODES
    process.env[BLOB_ENV] = 'test-blob-token'
    process.env.CRON_SECRET = TEST_CRON_SECRET
    process.env.EVENT_COLLECTION_CODES = '2330'
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      readDailyEventsSnapshotMock.mockRejectedValueOnce(new Error('disk read failed'))
      markCronOutcomeMock.mockResolvedValue(undefined)

      const handler = await importFreshHandler()
      const { req, res } = makeReqRes()
      await handler(req, res)

      expect(res.statusCode).toBe(500)
      expect(writeDailyEventsSnapshotMock).not.toHaveBeenCalled()
      expect(markCronOutcomeMock).toHaveBeenCalledTimes(1)
      expect(markCronOutcomeMock).toHaveBeenCalledWith(
        'collect-daily-events',
        expect.objectContaining({ produced: false, error: expect.any(Error) })
      )
    } finally {
      logged.mockRestore()
      restoreEnv(BLOB_ENV, savedBlob)
      restoreEnv('CRON_SECRET', savedCron)
      restoreEnv('EVENT_COLLECTION_CODES', savedCodes)
    }
  })

  // ---- RC2: healthy-empty vs total-outage (the "fixed events always produced" premise is false) --------
  describe('RC2 resolveDailyEventsCronOutcome', () => {
    it('produced:true when any events were collected (regardless of FinMind health)', () => {
      expect(
        resolveDailyEventsCronOutcome({ eventCount: 3, finmindAttempted: 2, finmindFailed: 2 })
          .produced
      ).toBe(true)
    })

    it('produced:true on a HEALTHY-empty run (FinMind fetched fine, just no events)', () => {
      expect(
        resolveDailyEventsCronOutcome({ eventCount: 0, finmindAttempted: 2, finmindFailed: 0 })
          .produced
      ).toBe(true)
    })

    it('produced:true when no FinMind codes were even attempted (nothing to fetch)', () => {
      expect(
        resolveDailyEventsCronOutcome({ eventCount: 0, finmindAttempted: 0, finmindFailed: 0 })
          .produced
      ).toBe(true)
    })

    it('produced:FALSE when sourceStatus reports every external source failed (even with fixed events)', () => {
      const outcome = resolveDailyEventsCronOutcome({
        eventCount: 2,
        finmindAttempted: 1,
        finmindFailed: 1,
        sourceStatus: {
          'revenue-calendar': { status: 'ok' },
          'fixed-calendar': { status: 'ok' },
          'market-holidays': { status: 'ok' },
          'dividend-season': { status: 'empty' },
          'dgbas-calendar': { status: 'failed' },
          'cbc-board': { status: 'failed' },
          'finmind-news': { status: 'failed' },
        },
      })
      expect(outcome.produced).toBe(false)
      expect(outcome.error).toBeInstanceOf(Error)
    })

    it('produced:FALSE on a total outage: zero events and every FinMind fetch failed', () => {
      const outcome = resolveDailyEventsCronOutcome({
        eventCount: 0,
        finmindAttempted: 3,
        finmindFailed: 3,
      })
      expect(outcome.produced).toBe(false)
      expect(outcome.error).toBeInstanceOf(Error)
    })
  })

  describe('stock roster', () => {
    const saved = { cron: process.env.CRON_SECRET, codes: process.env.EVENT_COLLECTION_CODES }

    beforeEach(() => {
      process.env.CRON_SECRET = TEST_CRON_SECRET
      delete process.env.EVENT_COLLECTION_CODES
      queryFinMindDataset.mockResolvedValue([
        { date: '2026-12-22', title: '測試公司公告', link: 'https://example.com/a' },
      ])
    })

    afterEach(() => {
      restoreEnv('CRON_SECRET', saved.cron)
      restoreEnv('EVENT_COLLECTION_CODES', saved.codes)
    })

    // E8 (2026-12-24): ETFs pay dividends and must be in the dividend roster (only warrants are
    // excluded). Meeting news remains stocks-only, matching collect-news.
    it('collects dividends for stocks and ETFs (excluding warrants), while keeping news stocks-only and no seed fallback', async () => {
      loadTrackedStocksWithFallback.mockResolvedValue({
        source: 'local-live-sync',
        trackedStocks: [
          { code: '2330', name: '台積電', type: '股票' },
          { code: '2454', name: '聯發科', type: '股票' },
          { code: '0050', name: '元大台灣50', type: 'ETF' },
          { code: '031234', name: '測試權證', type: '權證' },
        ],
      })
      const handler = await importFreshHandler()
      const { req, res } = makeReqRes()
      await handler(req, res)

      expect(loadTrackedStocksWithFallback).toHaveBeenCalledWith(
        expect.objectContaining({ allowSeedDataFallback: false })
      )
      expect(
        queryFinMindDataset.mock.calls
          .filter(([dataset]) => dataset === 'news')
          .map(([, { code }]) => code)
      ).toEqual(expect.arrayContaining(['2330', '2454']))
      const newsCodesQueried = Array.from(
        new Set(
          queryFinMindDataset.mock.calls
            .filter(([dataset]) => dataset === 'news')
            .map(([, { code }]) => code)
        )
      )
      expect(newsCodesQueried).toEqual(['2330', '2454'])
      const dividendCodesQueried = Array.from(
        new Set(
          queryFinMindDataset.mock.calls
            .filter(([dataset]) => dataset === 'dividend')
            .map(([, { code }]) => code)
        )
      )
      expect(dividendCodesQueried).toEqual(['2330', '2454', '0050'])
      expect(res.statusCode).toBe(200)
      expect(res.body).toMatchObject({ ok: true, stockCount: 3, newsStockCount: 2 })
      expect(writeDailyEventsSnapshotMock.mock.calls[0][0].stockCodes).toEqual([
        '2330',
        '2454',
        '0050',
      ])
    })

    it('Test 4: includes stock and ETF ex-dividend events, excludes warrant from fetch and unchecked notice', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-12-28T16:10:00+08:00'))
      try {
        loadTrackedStocksWithFallback.mockResolvedValue({
          source: 'local-live-sync',
          trackedStocks: [
            { code: '2330', name: '台積電', type: '股票' },
            { code: '0050', name: '元大台灣50', type: 'ETF' },
            { code: '031234', name: '測試權證', type: '權證' },
          ],
        })
        globalThis.fetch = vi.fn(async (input) => {
          const url = String(input || '')
          if (url.includes('TWT48U')) {
            return {
              ok: true,
              status: 200,
              text: async () => '',
              json: async () => ({
                stat: 'OK',
                fields: [
                  '除權除息日期',
                  '股票代號',
                  '名稱',
                  '除權息',
                  '無償配股率',
                  '現金增資配股率',
                  '現金增資認購價',
                  '現金股利',
                ],
                data: [
                  ['116年01月05日', '2330', '台積電', '息', '0', '0', '', '4.5'],
                  ['116年01月06日', '0050', '元大台灣50', '息', '0', '0', '', '1.2'],
                  ['116年01月07日', '031234', '測試權證', '息', '0', '0', '', '0.5'],
                ],
              }),
            }
          }
          if (url.includes('TWT49U')) {
            const payload = buildEmptyTwseExRightsPayload()
            return {
              ok: true,
              status: 200,
              text: async () => JSON.stringify(payload),
              json: async () => payload,
            }
          }
          if (url.includes('exDailyQ')) {
            const payload = buildEmptyTpexExRightsPayload(url)
            return {
              ok: true,
              status: 200,
              text: async () => JSON.stringify(payload),
              json: async () => payload,
            }
          }
          return { ok: false, status: 503, text: async () => '', json: async () => ({}) }
        })
        queryFinMindDataset.mockResolvedValue([])

        const handler = await importFreshHandler()
        const { req, res } = makeReqRes()
        await handler(req, res)

        expect(res.statusCode).toBe(200)
        const saved = writeDailyEventsSnapshotMock.mock.calls[0][0]
        expect(saved.stockCodes).toEqual(['2330', '0050'])
        const divCodes = saved.events
          .filter((event) => event.source === 'twse-ex-rights')
          .flatMap((event) => event.stocks)
        expect(divCodes).toContain('2330')
        expect(divCodes).toContain('0050')
        expect(divCodes).not.toContain('031234')
      } finally {
        vi.useRealTimers()
      }
    })

    it('fails with a clear reason on 0 stocks and keeps the last good snapshot', async () => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
      loadTrackedStocksWithFallback.mockResolvedValue({
        source: 'local-live-sync',
        trackedStocks: [],
      })
      const handler = await importFreshHandler()
      const { req, res } = makeReqRes()
      await handler(req, res)

      expect(res.statusCode).toBe(500)
      expect(res.body).toMatchObject({ ok: false, reason: 'no_tracked_stocks', stockCount: 0 })
      expect(writeDailyEventsSnapshotMock).not.toHaveBeenCalled()
      expect(markCronOutcomeMock).toHaveBeenCalledExactlyOnceWith(
        'collect-daily-events',
        expect.objectContaining({
          produced: false,
          error: expect.objectContaining({
            message: 'missing tracked stocks',
            reason: 'no_tracked_stocks',
          }),
        })
      )
      expect(logged).toHaveBeenCalled()
      logged.mockRestore()
    })
  })

  it('RC2: fetchFinMindNewsEvents reports failed===attempted when every code throws (outage signal)', async () => {
    queryFinMindDataset.mockRejectedValue(new Error('FinMind 429'))
    const stats = { attempted: 0, failed: 0 }
    const events = await fetchFinMindNewsEvents(['2330', '2317'], { stats })
    expect(events).toEqual([])
    expect(stats).toMatchObject({ attempted: 2, failed: 2 })
  })

  it('fails when every official source fails even if FinMind returned empty (0 rows)', () => {
    const res = resolveDailyEventsCronOutcome({
      eventCount: 3,
      finmindAttempted: 2,
      finmindFailed: 0,
      sourceStatus: {
        'market-holidays': { status: 'ok' },
        'revenue-calendar': { status: 'ok' },
        'dgbas-calendar': { status: 'failed' },
        'cbc-board': { status: 'failed' },
        'cbc-fx': { status: 'failed' },
        'cbc-news': { status: 'failed' },
        'fsc-rss': { status: 'failed' },
        'mof-calendar': { status: 'failed' },
        'twse-ex-rights': { status: 'failed' },
        preannouncements: { status: 'failed' },
        'finmind-news': { status: 'empty' },
        'finmind-dividend': { status: 'empty' },
        mops: { status: 'not_checked' },
      },
    })
    expect(res.produced).toBe(false)
    expect(res.error).toBeInstanceOf(Error)
  })

  it('fails when every external HTTP 200 response is empty so official parsers report failed', () => {
    const res = resolveDailyEventsCronOutcome({
      eventCount: 3,
      sourceStatus: {
        'market-holidays': { status: 'ok' },
        'dgbas-calendar': { status: 'failed' },
        'cbc-fx': { status: 'failed' },
        'mof-calendar': { status: 'failed' },
        'twse-ex-rights': { status: 'failed' },
        'finmind-news': { status: 'empty' },
      },
    })
    expect(res.produced).toBe(false)
    expect(res.error).toBeInstanceOf(Error)
  })

  it('succeeds when only three official sources fail and another official source succeeds', () => {
    const res = resolveDailyEventsCronOutcome({
      eventCount: 8,
      sourceStatus: {
        'dgbas-calendar': { status: 'failed' },
        'cbc-fx': { status: 'failed' },
        'mof-calendar': { status: 'failed' },
        'cbc-news': { status: 'ok' },
        'fsc-rss': { status: 'ok' },
        'finmind-news': { status: 'empty' },
      },
    })
    expect(res.produced).toBe(true)
    expect(res.error).toBeNull()
  })

  it('succeeds when all FinMind sources fail while official sources are ok', () => {
    const res = resolveDailyEventsCronOutcome({
      eventCount: 10,
      finmindAttempted: 2,
      finmindFailed: 2,
      sourceStatus: {
        'dgbas-calendar': { status: 'ok' },
        'cbc-news': { status: 'ok' },
        'finmind-news': { status: 'failed' },
        'finmind-dividend': { status: 'failed' },
      },
    })
    expect(res.produced).toBe(true)
    expect(res.error).toBeNull()
  })
})
