// @ts-check
// N-1: collect-daily-events must NOT overwrite the last-good `daily-events/latest.json` artifact with an empty
// snapshot on a total FinMind outage. The handler used to writeDailyEventsSnapshot() BEFORE computing the outcome,
// so a zero-event outage day clobbered the prior artifact. (The freshness marker was already honest; the artifact
// has no runtime reader today — the calendar UI is live via /api/event-calendar — so this is storage-honesty
// hygiene protecting a future reader, not a live-UI fix. See PR #763 discussion.)
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  queryFinMindDataset,
  collectFullCalendarEventsMock,
  readDailyEventsSnapshotMock,
  writeDailyEventsSnapshotMock,
  markCronOutcomeMock,
} = vi.hoisted(() => ({
  queryFinMindDataset: vi.fn(),
  collectFullCalendarEventsMock: vi.fn(),
  readDailyEventsSnapshotMock: vi.fn().mockResolvedValue(null),
  writeDailyEventsSnapshotMock: vi.fn().mockResolvedValue(undefined),
  markCronOutcomeMock: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../../../api/_lib/finmind-governor.js', () => ({ queryFinMindDataset }))
vi.mock('../../../api/_lib/daily-events-store.js', () => ({
  readDailyEventsSnapshot: readDailyEventsSnapshotMock,
  writeDailyEventsSnapshot: writeDailyEventsSnapshotMock,
}))
vi.mock('../../../src/lib/cronLastSuccess.js', () => ({ markCronOutcome: markCronOutcomeMock }))
// Force a QUIET window: no fixed events + no Gemini events, so the only event source is FinMind.
vi.mock('../../../src/lib/calendarFixedEvents.js', async (importOriginal) => ({
  ...(await importOriginal()),
  buildFixedCalendarEvents: () => [],
}))
vi.mock('../../../api/event-calendar.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    loadGeminiCalendarEvents: async () => [],
    dedupeCalendarEvents: (events) => events,
    deriveEventsFromNewsRows: actual.deriveEventsFromNewsRows,
    extractMeetingMentionsFromNewsRows: actual.extractMeetingMentionsFromNewsRows,
    isWarrantCode: actual.isWarrantCode,
    isEtfCode: actual.isEtfCode,
    collectFullCalendarEvents: collectFullCalendarEventsMock,
  }
})

const BLOB_ENV = 'PUB_BLOB_READ_WRITE_TOKEN'
const TEST_CRON_SECRET = 'test-cron-secret'

function makeReqRes() {
  const req = {
    method: 'GET',
    headers: { authorization: `Bearer ${TEST_CRON_SECRET}` },
    query: {},
  }
  const res = {
    statusCode: 0,
    body: null,
    setHeader() {},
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
  const mod = await import('../../../api/cron/collect-daily-events.js')
  return mod.default
}

describe('collect-daily-events preserves last-good on a total FinMind outage (N-1)', () => {
  let saved
  let lockTempDir = ''
  const originalFetch = globalThis.fetch
  beforeEach(async () => {
    vi.clearAllMocks()
    readDailyEventsSnapshotMock.mockResolvedValue(null)
    collectFullCalendarEventsMock.mockResolvedValue({
      events: [],
      sourceStatus: {
        'twse-ex-rights': { status: 'empty', count: 0, label: '證交所除權息' },
      },
      sources: [],
    })
    lockTempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-daily-events-lock-'))
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input || '')
      if (url.includes('TWT49U')) {
        const body = JSON.stringify({ stat: '很抱歉，沒有符合條件的資料!' })
        return { ok: true, status: 200, text: async () => body, json: async () => JSON.parse(body) }
      }
      if (url.includes('exDailyQ')) {
        const parsed = new URL(url)
        const toCompact = (raw) => {
          const [y, m, d] = String(raw || '').split('/')
          return `${parseInt(y, 10) + 1911}${m}${d}`
        }
        const dateRange = `${toCompact(parsed.searchParams.get('startDate'))}~${toCompact(parsed.searchParams.get('endDate'))}`
        const body = JSON.stringify({
          date: dateRange,
          stat: 'ok',
          tables: [
            {
              totalCount: 0,
              fields: [
                '除權息日期',
                '代號',
                '名稱',
                '現金股利',
                '每仟股無償配股',
                '現金增資股數',
                '按持股比例仟股認購',
                '權/息',
              ],
              data: [],
            },
          ],
        })
        return { ok: true, status: 200, text: async () => body, json: async () => JSON.parse(body) }
      }
      throw new Error('offline fixture')
    })
    saved = {
      blob: process.env[BLOB_ENV],
      cron: process.env.CRON_SECRET,
      codes: process.env.EVENT_COLLECTION_CODES,
      dataDir: process.env.STORAGE_LOCAL_DATA_DIR,
      localOnly: process.env.PD_STORAGE_LOCAL_ONLY,
    }
    process.env[BLOB_ENV] = 'test-blob-token'
    process.env.CRON_SECRET = TEST_CRON_SECRET
    process.env.EVENT_COLLECTION_CODES = '2330' // stockCodes non-empty → FinMind is attempted
    process.env.STORAGE_LOCAL_DATA_DIR = lockTempDir
    process.env.PD_STORAGE_LOCAL_ONLY = '1'
  })
  afterEach(async () => {
    for (const [k, key] of [
      [saved.blob, BLOB_ENV],
      [saved.cron, 'CRON_SECRET'],
      [saved.codes, 'EVENT_COLLECTION_CODES'],
      [saved.dataDir, 'STORAGE_LOCAL_DATA_DIR'],
      [saved.localOnly, 'PD_STORAGE_LOCAL_ONLY'],
    ]) {
      if (k === undefined) delete process.env[key]
      else process.env[key] = k
    }
    globalThis.fetch = originalFetch
    if (lockTempDir) await fs.rm(lockTempDir, { recursive: true, force: true })
  })

  it('does NOT write the empty snapshot when zero events + every FinMind fetch failed (preserve last-good)', async () => {
    queryFinMindDataset.mockRejectedValue(new Error('FinMind upstream 503')) // every code fails → total outage
    collectFullCalendarEventsMock.mockResolvedValue({
      events: [],
      sourceStatus: {
        'dgbas-calendar': { status: 'failed', count: 0, label: '主計總處' },
      },
      sources: [],
    })
    const handler = await importFreshHandler()
    const { req, res } = makeReqRes()
    await handler(req, res)

    // Total outage → the run did NOT produce data → the destructive empty write is SKIPPED (last-good survives).
    expect(writeDailyEventsSnapshotMock).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(500)
    expect(markCronOutcomeMock).toHaveBeenCalledWith(
      'collect-daily-events',
      expect.objectContaining({ produced: false, error: expect.any(Error) })
    )
    expect(markCronOutcomeMock.mock.calls[0][1].error.message).toBe(
      'daily-events total outage: every external event source failed'
    )
  })

  it('DOES write the snapshot when FinMind returns data (a real event day still persists)', async () => {
    queryFinMindDataset.mockResolvedValue([
      { title: '台積電法說會', date: '2026-05-20', link: 'https://example.com/a' },
    ])
    const handler = await importFreshHandler()
    const { req, res } = makeReqRes()
    await handler(req, res)

    expect(writeDailyEventsSnapshotMock).toHaveBeenCalledTimes(1)
    expect(res.statusCode).toBe(200)
    expect(markCronOutcomeMock).toHaveBeenCalledWith(
      'collect-daily-events',
      expect.objectContaining({ produced: true })
    )
  })

  it('DOES write when FinMind succeeds-but-empty (healthy quiet day is NOT an outage)', async () => {
    // FinMind fetched fine, just returned no news → attempted>0, failed===0 → NOT a total outage → produced:true.
    queryFinMindDataset.mockResolvedValue([])
    const handler = await importFreshHandler()
    const { req, res } = makeReqRes()
    await handler(req, res)

    expect(writeDailyEventsSnapshotMock).toHaveBeenCalledTimes(1) // an honestly-empty day still persists
    expect(res.statusCode).toBe(200)
    expect(markCronOutcomeMock).toHaveBeenCalledWith(
      'collect-daily-events',
      expect.objectContaining({ produced: true })
    )
  })

  it('succeeds without PUB_BLOB_READ_WRITE_TOKEN or BLOB_READ_WRITE_TOKEN', async () => {
    delete process.env.PUB_BLOB_READ_WRITE_TOKEN
    delete process.env.BLOB_READ_WRITE_TOKEN
    queryFinMindDataset.mockResolvedValue([
      { title: '台積電法說會', date: '2026-05-20', link: 'https://example.com/a' },
    ])
    const handler = await importFreshHandler()
    const { req, res } = makeReqRes()
    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(writeDailyEventsSnapshotMock).toHaveBeenCalledTimes(1)
    expect(markCronOutcomeMock).toHaveBeenCalledWith(
      'collect-daily-events',
      expect.objectContaining({ produced: true })
    )
  })

  it('does NOT write when FinMind returns news but every official source failed (preserve last-good)', async () => {
    queryFinMindDataset.mockResolvedValue([
      { title: '台積電法說會', date: '2026-05-20', link: 'https://example.com/a' },
    ])
    collectFullCalendarEventsMock.mockResolvedValue({
      events: [],
      sourceStatus: {
        'dgbas-calendar': { status: 'failed', count: 0, label: '主計總處' },
      },
      sources: [],
    })
    const handler = await importFreshHandler()
    const { req, res } = makeReqRes()
    await handler(req, res)

    expect(writeDailyEventsSnapshotMock).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(500)
    expect(markCronOutcomeMock).toHaveBeenCalledWith(
      'collect-daily-events',
      expect.objectContaining({ produced: false, error: expect.any(Error) })
    )
    expect(markCronOutcomeMock.mock.calls[0][1].error.message).toBe(
      'daily-events total outage: every external event source failed'
    )
  })
})
