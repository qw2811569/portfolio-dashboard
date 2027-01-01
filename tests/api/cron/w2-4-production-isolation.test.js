// @vitest-environment node
import http from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildEmptyTpexExRightsPayload,
  buildEmptyTwseExRightsPayload,
} from '../../fixtures/tpex-ex-rights-empty.js'

const { queryFinMindDatasetMock } = vi.hoisted(() => ({
  queryFinMindDatasetMock: vi.fn(),
}))

vi.mock('../../../api/_lib/finmind-governor.js', () => ({
  queryFinMindDataset: queryFinMindDatasetMock,
}))

vi.mock('../../../src/lib/calendarFixedEvents.js', async (importOriginal) => ({
  ...(await importOriginal()),
  buildFixedCalendarEvents: () => [],
}))

function createMockRes() {
  return {
    statusCode: 0,
    body: null,
    headers: {},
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
}

function getTaipeiTodayIso(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
}

function scrubProductionIsolationEnv(env) {
  const keysToDelete = [
    'VERCEL',
    'VERCEL_ENV',
    'APP_ENV',
    'VITEST',
    'BLOB_READ_WRITE_TOKEN',
    'PUB_BLOB_READ_WRITE_TOKEN',
    'BLOB_SIGNING_SECRET',
    'GITHUB_TOKEN',
    'GH_TOKEN',
    'AI_API_KEY',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_VM_KEY_FALLBACK',
    'GCS_BUCKET_PRIVATE',
    'GCS_BUCKET_PUBLIC',
    'GCS_BUCKET_ARCHIVE',
    'TELEGRAM_BOT_TOKEN',
    'TELEGRAM_CHAT_ID',
    'TELEGRAM_API_BASE',
    'OPS_ALERT_DEDUPE_DIR',
    'STORAGE_PRIMARY_DAILY_EVENTS',
    'STORAGE_PRIMARY_EX_RIGHTS',
    'STORAGE_PRIMARY_OPS_LAST_SUCCESS_PUBLIC',
    'STORAGE_PRIMARY_OPS_LAST_SUCCESS_PRIVATE',
    'STORAGE_PRIMARY_PORTFOLIO_HOLDINGS',
    'STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS',
    'STORAGE_PRIMARY_CLOSE_PRICE',
    'STORAGE_LOCAL_DATA_DIR',
    'CRON_LOCK_DIR',
    'BRIDGE_INTERNAL_TOKEN',
    'CRON_SECRET',
    'EVENT_COLLECTION_CODES',
    'W24_ISO_LOCAL_SENTINEL',
  ]
  for (const key of keysToDelete) delete env[key]
  env.NODE_ENV = 'production'
}

describe('W2-4 production isolation (no BLOB_READ_WRITE_TOKEN, no GITHUB_TOKEN, NODE_ENV=production)', () => {
  const originalEnv = { ...process.env }
  let tempDirs = []

  async function makeTempDir(prefix) {
    const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    process.env = { ...originalEnv }
    scrubProductionIsolationEnv(process.env)
  })

  afterEach(async () => {
    vi.unstubAllGlobals()
    vi.resetModules()
    process.env = { ...originalEnv }
    await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })))
    tempDirs = []
  })

  it('ignores cwd/.env.local and ANTHROPIC_VM_KEY_FALLBACK under NODE_ENV=production', async () => {
    const cwd = await makeTempDir('w24-local-env-')
    await writeFile(
      path.join(cwd, '.env.local'),
      'W24_ISO_LOCAL_SENTINEL=leaked-from-dotenv\nANTHROPIC_API_KEY=leaked-local-key\n',
      'utf8'
    )
    process.env.ANTHROPIC_API_KEY = 'prod-anthropic-key'
    process.env.ANTHROPIC_VM_KEY_FALLBACK = 'vm-fallback-should-not-win'

    const { isProductionRuntimeEnv, loadLocalEnvIfPresent } =
      await import('../../../api/_lib/local-env.js')
    const { getAiConfig } = await import('../../../api/_lib/ai-provider.js')

    expect(isProductionRuntimeEnv(process.env)).toBe(true)
    loadLocalEnvIfPresent({ cwd, filename: ['.env.local', '.env'] })
    expect(process.env.W24_ISO_LOCAL_SENTINEL).toBeUndefined()

    const aiConfig = getAiConfig()
    expect(aiConfig.apiKey).toBe('prod-anthropic-key')
    expect(aiConfig.apiKeyEnv).toBe('ANTHROPIC_API_KEY')
  })

  it('fails closed in singleton-store under NODE_ENV=production when STORAGE_PRIMARY_* is unset', async () => {
    const { createSingletonStore } = await import('../../../api/_lib/singleton-store.js')
    const store = createSingletonStore({
      keyspaceId: 'w24.isolation',
      loggerPrefix: 'w24-isolation-store',
      envPrefix: 'W24_ISOLATION',
      vercelKey: () => 'w24/test.json',
    })

    await expect(store.read({})).rejects.toMatchObject({
      name: 'PrimaryStoreNotConfiguredError',
      code: 'STORAGE_PRIMARY_NOT_CONFIGURED',
    })
    await expect(store.write({}, { ok: true })).rejects.toMatchObject({
      name: 'PrimaryStoreNotConfiguredError',
      code: 'STORAGE_PRIMARY_NOT_CONFIGURED',
    })
  })

  it('runs collect-daily-events in NODE_ENV=production without blob token and without docs/gemini-research/', async () => {
    const dataDir = await makeTempDir('w24-daily-events-data-')
    const lockDir = await makeTempDir('w24-daily-events-lock-')
    process.env.CRON_SECRET = 'w24-cron-secret'
    process.env.EVENT_COLLECTION_CODES = '2330'
    process.env.STORAGE_LOCAL_DATA_DIR = dataDir
    process.env.CRON_LOCK_DIR = lockDir
    process.env.STORAGE_PRIMARY_DAILY_EVENTS = 'local'
    process.env.STORAGE_PRIMARY_EX_RIGHTS = 'local'
    process.env.STORAGE_PRIMARY_OPS_LAST_SUCCESS_PUBLIC = 'local'
    process.env.STORAGE_PRIMARY_OPS_LAST_SUCCESS_PRIVATE = 'local'

    const today = getTaipeiTodayIso()
    const futureMeeting = new Date(Date.parse(`${today}T00:00:00Z`) + 10 * 86400000)
    const meetingMonth = futureMeeting.getUTCMonth() + 1
    const meetingDay = futureMeeting.getUTCDate()
    // collect-daily-events now stores only meeting events (conferences / shareholder meetings),
    // not general news headlines like 營收公告.
    queryFinMindDatasetMock.mockResolvedValue([
      {
        title: `台積電${meetingMonth}/${meetingDay}法說會登場`,
        date: `${today} 10:00:00`,
        link: 'https://example.com/2330',
      },
    ])

    const twt48uRaw = await readFile(
      path.resolve(process.cwd(), 'tests/fixtures/event-calendar/twt48u-20261223.json'),
      'utf8'
    )
    const origFetch = globalThis.fetch
    globalThis.fetch = vi.fn(async (url, init) => {
      const href = String(url || '')
      if (/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/)/i.test(href)) {
        return origFetch(url, init)
      }
      if (href.includes('TWT49U')) {
        const payload = buildEmptyTwseExRightsPayload()
        const raw = JSON.stringify(payload)
        return {
          ok: true,
          status: 200,
          text: async () => raw,
          json: async () => payload,
        }
      }
      if (href.includes('exDailyQ')) {
        const payload = buildEmptyTpexExRightsPayload(href)
        const raw = JSON.stringify(payload)
        return {
          ok: true,
          status: 200,
          text: async () => raw,
          json: async () => payload,
        }
      }
      if (href.includes('twse.com.tw')) {
        return {
          ok: true,
          status: 200,
          text: async () => twt48uRaw,
          json: async () => JSON.parse(twt48uRaw),
        }
      }
      return {
        ok: true,
        status: 200,
        text: async () => '',
        json: async () => ({ status: 200, data: [] }),
      }
    })
    try {
      const { default: handler } = await import('../../../api/cron/collect-daily-events.js')
      const req = {
        method: 'POST',
        headers: { authorization: 'Bearer w24-cron-secret' },
        query: {},
        body: {},
      }
      const res = createMockRes()

      await handler(req, res)

      expect(res.statusCode).toBe(200)
      expect(res.body).toMatchObject({
        ok: true,
        finmindCount: 1,
        geminiCount: 0,
      })

      const savedSnapshot = JSON.parse(
        await readFile(path.join(dataDir, 'daily-events', 'latest.json'), 'utf8')
      )
      expect(savedSnapshot.stats.geminiCount).toBe(0)
      expect(savedSnapshot.events.some((event) => event.source === 'gemini-research')).toBe(false)

      const savedMarker = JSON.parse(
        await readFile(path.join(dataDir, 'last-success-collect-daily-events.json'), 'utf8')
      )
      expect(savedMarker.lastAttemptStatus).toBe('success')
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('runs snapshot-portfolios for me + demoinsider on formal local store and gcs without blob token', async () => {
    const dataDir = await makeTempDir('w24-snapshot-data-')
    const lockDir = await makeTempDir('w24-snapshot-lock-')
    const today = getTaipeiTodayIso()

    process.env.CRON_SECRET = 'w24-cron-secret'
    process.env.BRIDGE_INTERNAL_TOKEN = 'w24-bridge-token'
    process.env.STORAGE_LOCAL_DATA_DIR = dataDir
    process.env.CRON_LOCK_DIR = lockDir
    process.env.STORAGE_PRIMARY_PORTFOLIO_HOLDINGS = 'local'
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'local'
    process.env.STORAGE_PRIMARY_OPS_LAST_SUCCESS_PRIVATE = 'local'
    process.env.STORAGE_PRIMARY_CLOSE_PRICE = 'local'

    // Seed formal local registry + non-owner portfolio (demoinsider) holdings
    await mkdir(path.join(dataDir, 'portfolios', 'demoinsider', 'holdings'), { recursive: true })
    await writeFile(
      path.join(dataDir, 'portfolios', 'active.json'),
      JSON.stringify({ portfolioIds: ['me', 'demoinsider'] }),
      'utf8'
    )
    await writeFile(
      path.join(dataDir, 'portfolios', 'demoinsider', 'holdings', 'latest.json'),
      JSON.stringify({
        holdings: [{ code: '2330', name: '台積電', qty: 2, cost: 900, price: 900 }],
      }),
      'utf8'
    )

    // Mock internal /api/brain (owner holdings) and TWSE fallback without external network
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = new URL(String(input))
        if (url.pathname === '/api/brain') {
          return Response.json({
            holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 950, price: 950 }],
          })
        }
        return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })
      })
    )

    const { snapshotPortfolios, loadActivePortfolioIds, loadPortfolioHoldings } =
      await import('../../../api/cron/snapshot-portfolios.js')

    const summary = await snapshotPortfolios({
      origin: 'http://127.0.0.1:3002',
      loadClosePrices: async () => ({
        date: today,
        asOf: today,
        basis: 'shioaji-raw',
        prices: { 2330: { close: 1000, ts: '2026-12-08T13:30:00+08:00', exchange: 'TSE' } },
      }),
      loadPrices: async () => [],
    })

    expect(summary.outcome).toBe('success')
    expect(summary.succeeded).toBe(2)
    expect(summary.failed).toBe(0)
    expect(summary.portfolioIds).toEqual(['me', 'demoinsider'])

    const jinSnapshot = JSON.parse(
      await readFile(
        path.join(
          dataDir,
          'portfolio-snapshots',
          `portfolios__demoinsider__snapshots__${today}.json`
        ),
        'utf8'
      )
    )
    expect(jinSnapshot).toMatchObject({
      portfolioId: 'demoinsider',
      date: today,
      totalValue: 2000,
    })

    // Also verify explicit GCS formal read lane + fail-closed corrupt handling without any blob token
    process.env.GCS_BUCKET_PRIVATE = 'w24-private-bucket'
    const gcsPayloads = new Map([
      ['portfolios/active.json', JSON.stringify({ portfolioIds: ['me', 'demoinsider'] })],
      [
        'portfolios/demoinsider/holdings/latest.json',
        JSON.stringify({
          holdings: [{ code: '2317', name: '鴻海', qty: 3, cost: 150, price: 150 }],
        }),
      ],
    ])
    const gcsReadImpl = async (_bucket, key) => {
      const text = gcsPayloads.get(key)
      return text == null
        ? null
        : { body: new Uint8Array(Buffer.from(text, 'utf8')), generation: '1' }
    }
    await expect(loadActivePortfolioIds({ storagePrimary: 'gcs', gcsReadImpl })).resolves.toEqual([
      'me',
      'demoinsider',
    ])
    await expect(
      loadPortfolioHoldings('demoinsider', { storagePrimary: 'gcs', gcsReadImpl })
    ).resolves.toEqual([{ code: '2317', name: '鴻海', qty: 3, cost: 150, price: 150 }])

    // Corrupt GCS JSON must fail closed (never silently empty)
    await expect(
      loadPortfolioHoldings('demoinsider', {
        storagePrimary: 'gcs',
        gcsReadImpl: async () => ({ body: Buffer.from('{bad-json', 'utf8'), generation: '2' }),
      })
    ).rejects.toMatchObject({ code: 'REMOTE_CORRUPT', backend: 'gcs' })
  })

  it('fails closed in snapshot-portfolios under NODE_ENV=production when STORAGE_PRIMARY_PORTFOLIO_HOLDINGS is unset or vercel fallback has no token', async () => {
    const dataDir = await makeTempDir('w24-snapshot-unset-primary-')
    process.env.STORAGE_LOCAL_DATA_DIR = dataDir
    process.env.BLOB_READ_WRITE_TOKEN = 'legacy-soak-token-present'
    delete process.env.STORAGE_PRIMARY_PORTFOLIO_HOLDINGS

    const { resolvePortfolioReadBackend, loadActivePortfolioIds, loadPortfolioHoldings } =
      await import('../../../api/cron/snapshot-portfolios.js')

    expect(() => resolvePortfolioReadBackend()).toThrowError(
      expect.objectContaining({
        name: 'PrimaryStoreNotConfiguredError',
        code: 'STORAGE_PRIMARY_NOT_CONFIGURED',
      })
    )
    await expect(loadActivePortfolioIds()).rejects.toMatchObject({
      name: 'PrimaryStoreNotConfiguredError',
      code: 'STORAGE_PRIMARY_NOT_CONFIGURED',
    })
    await expect(
      loadPortfolioHoldings('demoinsider', {
        origin: 'http://127.0.0.1:3002',
        storagePrimary: 'vercel',
        token: '',
      })
    ).rejects.toThrow(/portfolio demoinsider holdings unreadable: no blob token/i)

    delete process.env.GCS_BUCKET_PRIVATE
    process.env.STORAGE_PRIMARY_PORTFOLIO_HOLDINGS = 'gcs'
    await expect(loadActivePortfolioIds()).rejects.toThrow(/GCS_BUCKET_PRIVATE is required/i)
  })

  it('delivers ops alert to a local fake Telegram server in NODE_ENV=production without GITHUB_TOKEN', async () => {
    const received = []
    const server = http.createServer((req, res) => {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', (chunk) => {
        body += chunk
      })
      req.on('end', () => {
        received.push({ url: req.url, method: req.method, payload: JSON.parse(body) })
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, result: { message_id: 501 } }))
      })
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const apiBase = `http://127.0.0.1:${server.address().port}`

    try {
      const { notifyAlert } = await import('../../../scripts/notify-alert.mjs')
      const result = await notifyAlert(
        {
          title: 'pd production telegram test',
          body: 'Alert without GITHUB_TOKEN',
          severity: 'P1',
          dedupeKey: 'w24-telegram-isolation-2026-12',
          labels: ['w2-4'],
        },
        {
          env: {
            NODE_ENV: 'production',
            TELEGRAM_BOT_TOKEN: '123456:SYNTHETIC_TG_TOKEN',
            TELEGRAM_CHAT_ID: '777888999',
            TELEGRAM_API_BASE: apiBase,
          },
          now: new Date('2026-12-08T15:00:00.000Z'),
          logger: { warn: vi.fn() },
        }
      )

      expect(result).toMatchObject({
        ok: true,
        action: 'sent',
        channel: 'telegram',
        messageId: 501,
      })
      expect(received).toHaveLength(1)
      expect(received[0]).toMatchObject({
        method: 'POST',
        url: '/bot123456:SYNTHETIC_TG_TOKEN/sendMessage',
        payload: { chat_id: '777888999' },
      })
      expect(received[0].payload.text).toContain('pd production telegram test')
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it('retires api/gemini-research with 410 while preserving 403 path traversal containment', async () => {
    process.env.BRIDGE_INTERNAL_TOKEN = 'w24-bridge-token'
    const { default: handler } = await import('../../../api/gemini-research.js')

    const listRes = createMockRes()
    await handler(
      { method: 'GET', query: {}, headers: { authorization: 'Bearer w24-bridge-token' } },
      listRes
    )
    expect(listRes.statusCode).toBe(410)
    expect(listRes.body).toMatchObject({ retired: true, files: [] })

    const traversalRes = createMockRes()
    await handler(
      {
        method: 'GET',
        query: { file: '../gemini-research-evil/pwned.json' },
        headers: { authorization: 'Bearer w24-bridge-token' },
      },
      traversalRes
    )
    expect(traversalRes.statusCode).toBe(403)
    expect(traversalRes.body).toEqual({ error: 'Access denied' })
  })
})
