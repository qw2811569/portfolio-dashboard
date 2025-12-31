// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { queryFinMindDataset, writeDailyEventsSnapshotMock, markCronOutcomeMock } = vi.hoisted(
  () => ({
    queryFinMindDataset: vi.fn(),
    writeDailyEventsSnapshotMock: vi.fn(),
    markCronOutcomeMock: vi.fn().mockResolvedValue(undefined),
  })
)

vi.mock('../../api/_lib/finmind-governor.js', () => ({
  queryFinMindDataset,
}))

vi.mock('../../api/_lib/daily-events-store.js', () => ({
  writeDailyEventsSnapshot: writeDailyEventsSnapshotMock,
}))

vi.mock('../../src/lib/cronLastSuccess.js', () => ({
  markCronOutcome: markCronOutcomeMock,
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
  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.NEWS_SOURCE_QUALITY_MODE
  })

  afterEach(() => {
    delete process.env.NEWS_SOURCE_QUALITY_MODE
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
    delete process.env.EVENT_COLLECTION_CODES // stockCodes=[] → finmind fetch is a no-op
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
    delete process.env.EVENT_COLLECTION_CODES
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

  it('RC2: fetchFinMindNewsEvents reports failed===attempted when every code throws (outage signal)', async () => {
    queryFinMindDataset.mockRejectedValue(new Error('FinMind 429'))
    const stats = { attempted: 0, failed: 0 }
    const events = await fetchFinMindNewsEvents(['2330', '2317'], { stats })
    expect(events).toEqual([])
    expect(stats).toMatchObject({ attempted: 2, failed: 2 })
  })
})
