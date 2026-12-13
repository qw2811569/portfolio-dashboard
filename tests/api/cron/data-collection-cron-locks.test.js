// @vitest-environment node

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const writers = vi.hoisted(() => ({
  dailyEvents: vi.fn(),
  newsFeed: vi.fn(),
  newsCoverage: vi.fn(),
  targetPrices: vi.fn(),
  portfolioSnapshot: vi.fn(),
  chipsSnapshot: vi.fn(),
  chipsPatch: vi.fn(),
  chipsPrune: vi.fn(),
  cronOutcome: vi.fn(),
  cronFailure: vi.fn(),
  cronSuccess: vi.fn(),
}))

vi.mock('../../../api/_lib/daily-events-store.js', async (importOriginal) => ({
  ...(await importOriginal()),
  writeDailyEventsSnapshot: writers.dailyEvents,
}))

vi.mock('../../../api/_lib/news-feed-store.js', async (importOriginal) => ({
  ...(await importOriginal()),
  writeNewsFeed: writers.newsFeed,
  writeNewsFeedCoverage: writers.newsCoverage,
}))

vi.mock('../../../api/_lib/target-prices-store.js', async (importOriginal) => ({
  ...(await importOriginal()),
  writeTargetPriceSnapshot: writers.targetPrices,
}))

vi.mock('../../../api/_lib/portfolio-snapshots.js', async (importOriginal) => ({
  ...(await importOriginal()),
  writePortfolioSnapshot: writers.portfolioSnapshot,
}))

vi.mock('../../../api/_lib/chips-snapshot-store.js', async (importOriginal) => ({
  ...(await importOriginal()),
  writeChipsSnapshotCas: writers.chipsSnapshot,
  patchChipsSnapshot: writers.chipsPatch,
  pruneOldChipsSnapshots: writers.chipsPrune,
}))

vi.mock('../../../src/lib/cronLastSuccess.js', async (importOriginal) => ({
  ...(await importOriginal()),
  markCronOutcome: writers.cronOutcome,
  markCronFailure: writers.cronFailure,
  markCronSuccess: writers.cronSuccess,
}))

const savedEnv = {
  CRON_SECRET: process.env.CRON_SECRET,
  PUB_BLOB_READ_WRITE_TOKEN: process.env.PUB_BLOB_READ_WRITE_TOKEN,
  BLOB_READ_WRITE_TOKEN: process.env.BLOB_READ_WRITE_TOKEN,
  CRON_LOCK_DIR: process.env.CRON_LOCK_DIR,
}
process.env.CRON_SECRET = 'b3-lock-secret'
process.env.PUB_BLOB_READ_WRITE_TOKEN = 'b3-lock-blob'
process.env.BLOB_READ_WRITE_TOKEN = 'b3-lock-private'

const [
  { default: collectChips },
  { default: collectDailyEvents },
  { default: collectNews },
  { default: collectTargetPrices },
  { default: snapshotPortfolios },
  { acquireLock, releaseLock },
] = await Promise.all([
  import('../../../api/cron/collect-chips.js'),
  import('../../../api/cron/collect-daily-events.js'),
  import('../../../api/cron/collect-news.js'),
  import('../../../api/cron/collect-target-prices.js'),
  import('../../../api/cron/snapshot-portfolios.js'),
  import('../../../api/_lib/cron-lock.js'),
])

function restoreEnv(name, value) {
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}

function makeRequest(method = 'POST') {
  return {
    method,
    headers: {
      authorization: 'Bearer b3-lock-secret',
      host: '127.0.0.1:3000',
    },
    body: {},
    query: {},
  }
}

function makeResponse() {
  return {
    statusCode: 200,
    payload: null,
    setHeader() {},
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.payload = payload
      return this
    },
    end() {
      return this
    },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterAll(() => {
  for (const [name, value] of Object.entries(savedEnv)) restoreEnv(name, value)
})

describe('F-#133 data-collection cron lock adoption', () => {
  it('non-mock: every held lock returns locked and executes zero data or marker writes', async () => {
    const lockDir = await mkdtemp(path.join(os.tmpdir(), 'b3-cron-lock-adoption-'))
    process.env.CRON_LOCK_DIR = lockDir
    const jobs = [
      ['collect-chips', collectChips],
      ['collect-daily-events', collectDailyEvents],
      ['collect-news', collectNews],
      ['collect-target-prices', collectTargetPrices],
      ['snapshot-portfolios', snapshotPortfolios],
    ]

    try {
      for (const [name, handler] of jobs) {
        const held = await acquireLock(name, { ttlMs: 60_000 })
        try {
          const res = makeResponse()
          await handler(makeRequest(), res)
          expect(res.statusCode, name).toBe(409)
          expect(res.payload, name).toMatchObject({
            ok: false,
            status: 'locked',
            error: 'ELOCKED',
          })
        } finally {
          await releaseLock(held)
        }
      }

      for (const [name, writer] of Object.entries(writers)) {
        expect(writer, `${name} must not run behind a held cron lock`).not.toHaveBeenCalled()
      }
    } finally {
      await rm(lockDir, { recursive: true, force: true })
    }
  })
})

it.each(['collect-news', 'collect-daily-events'])(
  '%s records setup failures inside the lock',
  async (job) => {
    const lockDir = await mkdtemp(path.join(os.tmpdir(), 'cron-setup-'))
    const previous = process.env.CRON_LOCK_DIR
    process.env.CRON_LOCK_DIR = lockDir
    const error = new Error('fixture setup failed')
    const logger = vi.spyOn(console, 'error').mockImplementation(() => {})
    const signed = await import('../../../api/_lib/signed-url.js')
    const origin = vi.spyOn(signed, 'resolveInternalApiOrigin').mockImplementation(() => {
      throw error
    })
    const { runDailyEventsJob } = await import('../../../api/cron/collect-daily-events.js')
    let markerHeld = false
    writers.cronOutcome.mockImplementationOnce(async () => {
      const { access } = await import('node:fs/promises')
      await access(path.join(lockDir, job + '.lock'))
      markerHeld = true
    })
    try {
      if (job === 'collect-news') {
        const res = makeResponse()
        await collectNews(makeRequest(), res)
        expect(res.statusCode).toBe(500)
        expect(res.payload.error).not.toBe('cron_lock_failed')
      } else {
        const result = await runDailyEventsJob({
          get stockCodes() {
            throw error
          },
        })
        expect(result.status).toBe(500)
      }
      expect(writers.cronOutcome).toHaveBeenCalledWith(
        job,
        expect.objectContaining({ produced: false, error })
      )
      expect(markerHeld).toBe(true)
    } finally {
      origin.mockRestore()
      logger.mockRestore()
      writers.cronOutcome.mockReset()
      restoreEnv('CRON_LOCK_DIR', previous)
      await rm(lockDir, { recursive: true, force: true })
    }
  }
)
