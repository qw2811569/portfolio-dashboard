import fsPromises from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDailyPromptNewsKey } from '../../../src/lib/dailyPromptEventSelector.js'

// Portfolio tests exercise orchestration, not live MOPS/FinMind or target-price
// storage. Dedicated hydration tests inject their own source/reader doubles.
// Keep these defaults offline even when a local API server happens to be open.
vi.mock('../../../src/lib/dataAdapters/sourceAdapter.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    fetchMonthlyRevenueMultiSource: vi.fn(async () => ({
      source: 'mops',
      freshness: 'unpublished',
      value: null,
    })),
  }
})

vi.mock('../../../api/_lib/target-prices-store.js', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, readTargetPriceSnapshot: vi.fn(async () => null) }
})

vi.mock('../../../api/cron/confirm-daily-report.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    fetchMonthlyAvailabilityDossier: vi.fn(async (code) => ({ code, finmind: {} })),
  }
})

// RC2 handler-exception coverage (see the "records a failed marker when the handler throws" test).
// These partial mocks are file-wide but inert for every existing test:
//   • markCronOutcome is only ever called by the default handler, which only the new test invokes.
//   • readLastSuccess/writeLastSuccess defaults are only used when generateDailyAnalyses runs WITHOUT
//     injected impls — the 5 generateDailyAnalyses() tests all inject their own, so the real network
//     store is never touched here (keeps the handler run deterministic + offline).
//   • loadActivePortfolioIds is only reached via generateDailyAnalyses without an injected fn (again,
//     only the new handler test). The 5 existing tests inject loadActivePortfolioIdsFn, so this default
//     override is never invoked by them; the new test arms it to throw to drive the handler catch path.
const { markCronOutcomeMock, loadActivePortfolioIdsHandlerMock } = vi.hoisted(() => ({
  markCronOutcomeMock: vi.fn().mockResolvedValue(undefined),
  loadActivePortfolioIdsHandlerMock: vi.fn(),
}))

vi.mock('../../../src/lib/cronLastSuccess.js', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, markCronOutcome: markCronOutcomeMock }
})

vi.mock('../../../api/_lib/last-success-store.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    readLastSuccess: vi.fn(async () => null),
    writeLastSuccess: vi.fn(async () => undefined),
  }
})

vi.mock('../../../api/cron/snapshot-portfolios.js', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, loadActivePortfolioIds: loadActivePortfolioIdsHandlerMock }
})

// RC2 handler-level marker coverage (the two "records a FAILED marker … via the DEFAULT handler" tests).
// blobList/blobGet from vercel-blob-store back BOTH the localStorage-checkpoint snapshot load
// (loadLatestLocalStorageSnapshot, non-local primary) AND the hybrid analysis-history store, so wrapping
// them lets the new handler tests drive a stale vs. fresh snapshot FULLY OFFLINE (the real impls would hit
// the network and 403 "Access denied" without a live Vercel token). DEFAULT = a benign empty result; every
// existing test injects its own listImpl/getImpl into generateDailyAnalyses or calls leaf fns directly and
// never reaches these module bindings, so the wrapper is inert for them. Only the two new tests install a
// concrete stale/fresh snapshot implementation (AFTER importing the handler so the lazy mock factory can't
// clobber it) and reset back to the benign default in a finally.
const BLOB_STORE_EMPTY_LIST = () => ({ blobs: [] })
const { blobListMock, blobGetMock } = vi.hoisted(() => ({
  blobListMock: vi.fn(async () => ({ blobs: [] })),
  blobGetMock: vi.fn(async () => null),
}))

vi.mock('../../../api/_lib/vercel-blob-store.js', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, blobList: blobListMock, blobGet: blobGetMock }
})

const RUN_AT_1430_TPE = new Date('2026-06-05T06:30:00.000Z')
const RUN_AT_2026_06_15_1430_TPE = new Date('2026-06-15T06:30:00.000Z')
const HANDLER_CRON_SECRET = 'test-cron-secret'
const AUTH_ENV_KEYS = [
  'PORTFOLIO_AUTH_SECRET',
  'BRIDGE_INTERNAL_TOKEN',
  'BRIDGE_AUTH_TOKEN',
  'CRON_SECRET',
  'NODE_ENV',
  'APP_ENV',
  'VERCEL',
  'VERCEL_ENV',
  'VITEST',
]

function createAuthorizedHandlerRequest() {
  return {
    method: 'POST',
    headers: {
      authorization: `Bearer ${HANDLER_CRON_SECRET}`,
      host: '127.0.0.1:3002',
    },
    body: {},
    query: {},
  }
}

function createHandlerResponse() {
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

async function withAuthEnv(overrides, fn) {
  const previous = Object.fromEntries(AUTH_ENV_KEYS.map((key) => [key, process.env[key]]))

  for (const [key, value] of Object.entries(overrides)) {
    if (value == null) delete process.env[key]
    else process.env[key] = value
  }

  try {
    return await fn()
  } finally {
    for (const key of AUTH_ENV_KEYS) {
      if (previous[key] == null) delete process.env[key]
      else process.env[key] = previous[key]
    }
  }
}

async function writeLocalJson(rootDir, relativePath, payload) {
  const target = path.join(rootDir, relativePath)
  await fsPromises.mkdir(path.dirname(target), { recursive: true })
  await fsPromises.writeFile(target, JSON.stringify(payload, null, 2), 'utf8')
  return target
}

async function writeCompleteLocalPortfolioStateSnapshot(
  rootDir,
  date,
  {
    portfolioId = 'me',
    holdings = [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 980 }],
    tradeLog = [],
    targets = {},
    fundamentals = {},
    newsEvents = [],
    touchedAt = '2026-06-15T06:25:00.000Z',
  } = {}
) {
  const prefix = path.join('snapshot', 'portfolio-state', date, portfolioId)
  const files = [
    ['holdings.json', holdings],
    ['tradeLog.json', tradeLog],
    ['targets.json', targets],
    ['fundamentals.json', fundamentals],
    ['newsEvents.json', newsEvents],
  ]
  const written = []
  for (const [fileName, payload] of files) {
    written.push(await writeLocalJson(rootDir, path.join(prefix, fileName), payload))
  }
  const mtime = new Date(touchedAt)
  for (const filePath of written) {
    await fsPromises.utimes(filePath, mtime, mtime)
  }
}

function createStorage(overrides = {}) {
  return {
    'pf-portfolios-v1': [{ id: 'me', name: '我' }],
    'pf-me-holdings-v2': [
      {
        code: '2330',
        name: '台積電',
        type: '股票',
        qty: 10,
        cost: 900,
        price: 980,
      },
    ],
    'pf-me-holding-dossiers-v1': [
      {
        code: '2330',
        name: '台積電',
        stockMeta: { code: '2330', name: '台積電', strategy: '成長', period: '中期' },
        meta: { code: '2330', name: '台積電', strategy: '成長', industry: '半導體' },
        position: { qty: 10, cost: 900, price: 980 },
        fundamentals: { revenueMonth: '2026/05', revenueYoY: 10.5 },
        targets: [],
        events: [],
        brainContext: {},
        finmind: {
          institutional: [{ date: '2026-06-05', foreign: 100 }],
          valuation: [{ date: '2026-06-05', per: 20 }],
          margin: [{ date: '2026-06-05', marginBalance: 1000 }],
          shareholding: [{ date: '2026-06-05', foreignShareRatio: 60 }],
        },
      },
    ],
    'pf-me-news-events-v1': [],
    'pf-me-brain-v1': {
      version: 4,
      rules: [],
      candidateRules: [],
      checklists: { preEntry: [], preAdd: [], preExit: [] },
      lessons: [],
      commonMistakes: [],
      stats: {},
    },
    ...overrides,
  }
}

function createQuoteLoader() {
  return vi.fn(async () => ({
    quotes: {
      2330: {
        price: 1000,
        yesterday: 980,
        change: 20,
        changePct: 2.0408,
      },
    },
    marketDate: '2026-06-05',
  }))
}

function createHoldings(count) {
  return Array.from({ length: count }, (_, index) => {
    const code = String(2301 + index)
    return {
      code,
      name: `測試持股${index + 1}`,
      type: '股票',
      qty: 10 + index,
      cost: 100 + index,
      price: 110 + index,
    }
  })
}

function createDossiers(holdings) {
  return holdings.map((holding) => ({
    code: holding.code,
    name: holding.name,
    stockMeta: {
      code: holding.code,
      name: holding.name,
      strategy: '成長',
      period: '中期',
    },
    meta: {
      code: holding.code,
      name: holding.name,
      strategy: '成長',
      industry: '測試產業',
    },
    position: {
      qty: holding.qty,
      cost: holding.cost,
      price: holding.price,
      value: holding.qty * holding.price,
    },
    fundamentals: { revenueMonth: '2026/05', revenueYoY: 5 },
    targets: [],
    events: [],
    brainContext: {},
    finmind: {
      institutional: [{ date: '2026-06-05', foreign: 10 }],
      valuation: [{ date: '2026-06-05', per: 15 }],
      margin: [{ date: '2026-06-05', marginBalance: 100 }],
      shareholding: [{ date: '2026-06-05', foreignShareRatio: 20 }],
    },
  }))
}

function createDossiersWithoutFinMind(holdings) {
  return createDossiers(holdings).map((dossier) => ({
    ...dossier,
    finmind: {},
  }))
}

function createHydratedFinMind(code, marketDate = '2026-06-05') {
  const offset = Number(String(code).slice(-2)) || 1
  return {
    institutional: [{ date: marketDate, foreign: 100 + offset, investment: 10 + offset }],
    valuation: [{ date: marketDate, per: 20 + offset / 10, pbr: 3 + offset / 100 }],
    margin: [{ date: marketDate, marginBalance: 1000 + offset }],
    shareholding: [{ date: marketDate, foreignShareRatio: 60 + offset / 100 }],
    datasets: {},
  }
}

function createMonthlyHydratedFinMind() {
  const revenue = Array.from({ length: 13 }, (_, index) => {
    const date = new Date(Date.UTC(2026, 4 - index, 1)).toISOString().slice(0, 10)
    return {
      date,
      revenuePeriod: date.slice(0, 7),
      revenueYoY: 12 - index,
      revenueMoM: index % 2,
    }
  })
  const quarters = ['2026-03-31', '2025-12-31', '2025-09-30', '2025-06-30']
  const quarterLabels = ['2026Q1', '2025Q4', '2025Q3', '2025Q2']
  const financials = quarters.map((date, index) => ({
    date,
    quarter: quarterLabels[index],
    EPS: 2.5 - index / 10,
    NetIncome: 87 - index,
  }))
  const balanceSheet = quarters.map((date, index) => ({
    date,
    totalAssets: 1000 + index,
    totalLiabilities: 400 + index,
    shareholderEquity: 1000,
    quarterlyRoe: 8 + index,
  }))
  const cashFlow = quarters.map((date, index) => ({
    date,
    operatingCF: 200 + index,
  }))
  return {
    revenue,
    financials,
    balanceSheet,
    cashFlow,
    datasets: {
      revenue: { cadence: 'monthly', latestDate: revenue[0].date },
      financials: { cadence: 'quarterly', latestDate: financials[0].date },
      balanceSheet: { cadence: 'quarterly', latestDate: balanceSheet[0].date },
      cashFlow: { cadence: 'quarterly', latestDate: cashFlow[0].date },
    },
  }
}

function create8227MonthlyRevenueRows() {
  return [
    {
      date: '2026-05-01',
      announcedAt: '2026-06-01',
      revenueYear: 2026,
      revenueMonth: 5,
      revenuePeriod: '2026-05',
      revenue: 12_000_000,
      revenueYoY: 25.3,
      revenueMoM: 4.3,
    },
    {
      date: '2026-04-01',
      announcedAt: '2026-05-01',
      revenueYear: 2026,
      revenueMonth: 4,
      revenuePeriod: '2026-04',
      revenue: 11_500_000,
      revenueYoY: 22.1,
      revenueMoM: 3.6,
    },
    {
      date: '2026-03-01',
      announcedAt: '2026-04-01',
      revenueYear: 2026,
      revenueMonth: 3,
      revenuePeriod: '2026-03',
      revenue: 11_100_000,
      revenueYoY: 18.4,
      revenueMoM: 2.8,
    },
    {
      date: '2026-02-01',
      announcedAt: '2026-03-01',
      revenueYear: 2026,
      revenueMonth: 2,
      revenuePeriod: '2026-02',
      revenue: 10_800_000,
      revenueYoY: 15.9,
      revenueMoM: -1.8,
    },
    {
      date: '2026-01-01',
      announcedAt: '2026-02-01',
      revenueYear: 2026,
      revenueMonth: 1,
      revenuePeriod: '2026-01',
      revenue: 11_000_000,
      revenueYoY: 17.2,
      revenueMoM: 1.9,
    },
    {
      date: '2025-12-01',
      announcedAt: '2026-01-01',
      revenueYear: 2025,
      revenueMonth: 12,
      revenuePeriod: '2025-12',
      revenue: 10_800_000,
      revenueYoY: 14.1,
      revenueMoM: 2.9,
    },
    {
      date: '2025-11-01',
      announcedAt: '2025-12-01',
      revenueYear: 2025,
      revenueMonth: 11,
      revenuePeriod: '2025-11',
      revenue: 10_500_000,
      revenueYoY: 12.8,
      revenueMoM: 1.9,
    },
    {
      date: '2025-10-01',
      announcedAt: '2025-11-01',
      revenueYear: 2025,
      revenueMonth: 10,
      revenuePeriod: '2025-10',
      revenue: 10_300_000,
      revenueYoY: 10.7,
      revenueMoM: 1.0,
    },
    {
      date: '2025-09-01',
      announcedAt: '2025-10-01',
      revenueYear: 2025,
      revenueMonth: 9,
      revenuePeriod: '2025-09',
      revenue: 10_200_000,
      revenueYoY: 9.5,
      revenueMoM: 0.5,
    },
    {
      date: '2025-08-01',
      announcedAt: '2025-09-01',
      revenueYear: 2025,
      revenueMonth: 8,
      revenuePeriod: '2025-08',
      revenue: 10_150_000,
      revenueYoY: 8.7,
      revenueMoM: 2.0,
    },
    {
      date: '2025-07-01',
      announcedAt: '2025-08-01',
      revenueYear: 2025,
      revenueMonth: 7,
      revenuePeriod: '2025-07',
      revenue: 9_950_000,
      revenueYoY: 7.9,
      revenueMoM: 1.5,
    },
    {
      date: '2025-06-01',
      announcedAt: '2025-07-01',
      revenueYear: 2025,
      revenueMonth: 6,
      revenuePeriod: '2025-06',
      revenue: 9_800_000,
      revenueYoY: 6.4,
      revenueMoM: 2.1,
    },
    {
      date: '2025-05-01',
      announcedAt: '2025-06-01',
      revenueYear: 2025,
      revenueMonth: 5,
      revenuePeriod: '2025-05',
      revenue: 9_600_000,
      revenueYoY: 5.8,
      revenueMoM: 1.6,
    },
  ]
}

function createQuarterlyMonthlyRows() {
  const quarters = ['2026-03-31', '2025-12-31', '2025-09-30', '2025-06-30']
  return {
    balanceSheet: quarters.map((date, index) => ({
      date,
      quarter: date,
      totalAssets: 1_000_000 + index,
      quarterlyRoe: 8 + index,
    })),
    cashFlow: quarters.map((date, index) => ({
      date,
      quarter: date,
      operatingCF: 200_000 + index,
    })),
  }
}

function createMonthlyFinMindDossierLoader({ empty = false } = {}) {
  return vi.fn(async (code) => ({
    code,
    finmind: empty
      ? {
          revenue: [],
          financials: [],
          balanceSheet: [],
          cashFlow: [],
          datasets: {},
        }
      : createMonthlyHydratedFinMind(),
  }))
}

function createFinMindDossierLoader({ failCodes = [] } = {}) {
  const failed = new Set(failCodes.map((code) => String(code)))
  return vi.fn(async (code, options = {}) => {
    if (failed.has(String(code))) throw new Error(`FinMind unavailable for ${code}`)
    return {
      code,
      finmind: createHydratedFinMind(code, options.marketDate || '2026-06-05'),
    }
  })
}

function createQuoteLoaderForHoldings(holdings) {
  return vi.fn(async () => ({
    quotes: Object.fromEntries(
      holdings.map((holding) => [
        holding.code,
        {
          price: holding.price + 2,
          yesterday: holding.price,
          change: 2,
          changePct: 1.8,
        },
      ])
    ),
    marketDate: '2026-06-05',
  }))
}

function createAiText(holdings = [{ code: '2330', name: '台積電' }]) {
  return [
    '## 今日總結',
    '台積電收盤強於成本區，明天先檢查量能延續。',
    '',
    '## 📋 EVENT_ASSESSMENTS',
    '```json',
    '[]',
    '```',
    '',
    '## 📈 STOCK_SIGNALS',
    '```json',
    JSON.stringify({
      schemaVersion: 1,
      STOCK_SIGNALS: holdings.map((holding) => ({
        code: holding.code,
        name: holding.name,
        signal: '順風 · 加碼有理',
        convictionTier: 'medium',
        coverageStatus: 'ok',
        verdict: `${holding.name}今日收盤轉強，明天先檢查量能延續。`,
        evidenceBullets: ['今日 +1.8%'],
        tags: ['測試'],
        missingData: [],
      })),
    }),
    '```',
  ].join('\n')
}

function createAiTextFromStockSignalRows(rows = []) {
  return [
    '## 今日總結',
    '個股批次判定已補齊。',
    '',
    '## 📋 EVENT_ASSESSMENTS',
    '```json',
    '[]',
    '```',
    '',
    '## 📈 STOCK_SIGNALS',
    '```json',
    JSON.stringify({
      schemaVersion: 1,
      STOCK_SIGNALS: rows,
    }),
    '```',
  ].join('\n')
}

describe('api/cron/generate-daily-analysis', () => {
  let defaultMockFetchDossier
  let unexpectedFetch

  beforeEach(() => {
    defaultMockFetchDossier = vi.fn(async (code) => ({ code, finmind: {} }))
    unexpectedFetch = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(
        new Error('unexpected live fetch: inject an offline source or fetchImpl in this test')
      )
  })

  afterEach(() => {
    // Production may catch transport failures; assert outside the tested call
    // so a swallowed network attempt cannot masquerade as an offline PASS.
    const calls = unexpectedFetch.mock.calls.map(([input]) => String(input))
    unexpectedFetch.mockRestore()
    expect(calls, 'test reached unmocked global fetch').toEqual([])
  })

  it('handler rejects with 401 when CRON_SECRET is unset', async () => {
    await withAuthEnv({ CRON_SECRET: null, VITEST: 'true' }, async () => {
      const handler = (await import('../../../api/cron/generate-daily-analysis.js')).default
      const res = createHandlerResponse()

      await handler({ method: 'POST', headers: {}, body: {}, query: {} }, res)

      expect(res.statusCode).toBe(401)
      expect(res.body).toEqual({ error: 'Unauthorized' })
    })
  })

  it('handler rejects with 401 when the configured secret receives a wrong Bearer token', async () => {
    await withAuthEnv({ CRON_SECRET: HANDLER_CRON_SECRET, VITEST: 'true' }, async () => {
      const handler = (await import('../../../api/cron/generate-daily-analysis.js')).default
      const res = createHandlerResponse()

      await handler(
        {
          method: 'POST',
          headers: { authorization: 'Bearer wrong-secret' },
          body: {},
          query: {},
        },
        res
      )

      expect(res.statusCode).toBe(401)
      expect(res.body).toEqual({ error: 'Unauthorized' })
    })
  })

  it('adds a signed owner claim cookie to /api/analyze self-calls while preserving internal bearer auth', async () => {
    await withAuthEnv(
      {
        PORTFOLIO_AUTH_SECRET: 'portfolio-auth-test-secret',
        BRIDGE_INTERNAL_TOKEN: 'bridge-token',
        NODE_ENV: 'production',
        VITEST: 'true',
      },
      async () => {
        const { requestAnalyzeViaInternalApi } =
          await import('../../../api/cron/generate-daily-analysis.js')
        const { PortfolioAccessError, requirePortfolio, requirePortfolioOrLocalDev } =
          await import('../../../api/_lib/require-portfolio.js')
        const fetchImpl = vi.fn(async () => ({
          ok: true,
          json: async () => ({ text: '分析完成', model: 'test-model' }),
        }))

        await requestAnalyzeViaInternalApi(
          { portfolioId: 'demoinsider', systemPrompt: 'system', userPrompt: 'user' },
          { origin: 'http://127.0.0.1:3002', fetchImpl }
        )

        const [, init] = fetchImpl.mock.calls[0]
        expect(init.headers.Authorization).toBe('Bearer bridge-token')
        expect(init.headers.Cookie).toMatch(/^pf_auth_claim=/)
        expect(
          requirePortfolio({ headers: { cookie: init.headers.Cookie } }, 'demoinsider')
        ).toMatchObject({
          id: 'demoinsider',
          owner: 'demoinsider-chairwoman',
        })

        expect(() =>
          requirePortfolioOrLocalDev(
            {
              headers: {
                host: '127.0.0.1:3002',
                authorization: 'Bearer bridge-token',
              },
            },
            'demoinsider'
          )
        ).toThrow(PortfolioAccessError)
      }
    )
  })

  it('falls back to the existing internal /api/analyze auth headers when PORTFOLIO_AUTH_SECRET is absent', async () => {
    await withAuthEnv(
      {
        PORTFOLIO_AUTH_SECRET: null,
        BRIDGE_INTERNAL_TOKEN: 'bridge-token',
        VITEST: 'true',
      },
      async () => {
        const { requestAnalyzeViaInternalApi } =
          await import('../../../api/cron/generate-daily-analysis.js')
        const fetchImpl = vi.fn(async () => ({
          ok: true,
          json: async () => ({ text: '分析完成', model: 'test-model' }),
        }))

        await requestAnalyzeViaInternalApi(
          { portfolioId: 'demoinsider', systemPrompt: 'system', userPrompt: 'user' },
          { origin: 'http://127.0.0.1:3002', fetchImpl }
        )

        const [, init] = fetchImpl.mock.calls[0]
        expect(init.headers).toMatchObject({
          'Content-Type': 'application/json',
          Authorization: 'Bearer bridge-token',
        })
        expect(init.headers).not.toHaveProperty('Cookie')
        expect(init.headers).not.toHaveProperty('cookie')
      }
    )
  })

  it('treats listed market-type holdings as company stocks for target-price hydration', async () => {
    const { hydrateDailyDossierTargetPrices, isCompanyStockHolding } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const holdings = [
      { code: '2330', name: '台積電', type: 'listed', qty: 10, price: 1000 },
      { code: '2454', name: '聯發科', type: '股票', qty: 2, price: 1200 },
      { code: '705200', name: '台積電元大99售03', type: '權證', qty: 1, price: 1.2 },
      { code: '00637L', name: '滬深300正2', type: 'ETF', qty: 10, price: 21 },
      { code: 'TWA00', name: '台股加權指數', type: '指數', qty: 1, price: 23000 },
      { code: 'BOND01', name: '測試債券', type: '債券', qty: 1, price: 100 },
    ]
    const dossierByCode = new Map(holdings.map((holding) => [holding.code, { ...holding }]))
    const readTargetSnapshot = vi.fn(async (code) => ({
      code,
      targets: {
        reports: [{ firm: '測試券商', target: 1100, date: '2026/06/14' }],
        aggregate: { meanTarget: 1080, firmsCount: 1, rateDate: '2026-06-14' },
        source: 'rss',
        updatedAt: '2026-06-14T18:32:00.000Z',
      },
    }))

    expect(isCompanyStockHolding({ code: '2330', name: '台積電', type: 'listed' })).toBe(true)
    for (const type of ['權證', 'ETF', '指數', '債券']) {
      expect(isCompanyStockHolding({ type }), `${type} should be excluded`).toBe(false)
    }

    const stats = await hydrateDailyDossierTargetPrices({
      dossierByCode,
      holdings,
      readTargetSnapshot,
      logger: { warn: vi.fn() },
    })

    expect(stats).toMatchObject({ ok: 2, missing: 0, failed: 0 })
    expect(readTargetSnapshot.mock.calls.map(([code]) => code).sort()).toEqual(['2330', '2454'])
    expect(dossierByCode.get('2330').targets).toHaveLength(1)
    expect(dossierByCode.get('705200').targets).toBeUndefined()
  })

  it('hydrates daily financial evidence from target-price snapshots before report rows render', async () => {
    const { hydrateDailyDossierTargetPrices } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const { buildDailyFinancialEvidenceMap } =
      await import('../../../src/lib/dailyAnalysisRuntime.js')
    const holdings = [
      { code: '2330', name: '台積電', type: '股票', qty: 10, price: 1000 },
      { code: '00637L', name: '滬深300正2', type: 'ETF', qty: 10, price: 21 },
    ]
    const dossierByCode = new Map([
      ['2330', { code: '2330', name: '台積電', type: '股票', targets: [], freshness: {} }],
      ['00637L', { code: '00637L', name: '滬深300正2', type: 'ETF', targets: [] }],
    ])
    const readTargetSnapshot = vi.fn(async (code) => ({
      code,
      targets: {
        reports: [
          {
            firm: '測試券商',
            target: 1100,
            date: '2026/06/14',
            sourceUrl: 'https://reports.example/2330/hydration-fixture',
            provenance: {
              evidenceKind: 'owner-attested',
              ingestionChannel: 'owner-form',
              attestedBy: 'owner',
              attestationId: 'fixture-hydration-2330',
              binding: {
                code: '2330',
                firm: '測試券商',
                target: 1100,
                reportDate: '2026-06-14',
                source: 'https://reports.example/2330/hydration-fixture',
              },
            },
          },
        ],
        aggregate: { meanTarget: 1080, firmsCount: 1, rateDate: '2026-06-14' },
        source: 'rss',
        updatedAt: '2026-06-14T18:32:00.000Z',
      },
    }))

    const stats = await hydrateDailyDossierTargetPrices({
      dossierByCode,
      holdings,
      readTargetSnapshot,
      logger: { warn: vi.fn() },
    })
    const evidence = buildDailyFinancialEvidenceMap({
      dossiers: Array.from(dossierByCode.values()),
      holdings,
      changes: [{ code: '2330', price: 1000 }],
      today: '2026-06-15',
    })

    expect(stats).toMatchObject({ ok: 1, missing: 0, failed: 0 })
    expect(readTargetSnapshot).toHaveBeenCalledTimes(1)
    expect(readTargetSnapshot).toHaveBeenCalledWith('2330', expect.any(Object))
    expect(dossierByCode.get('2330').targetAggregate).toMatchObject({ meanTarget: 1080 })
    expect(evidence.get('2330').targetConsensus).toMatchObject({
      avgTarget: 1100,
      coverageCount: 1,
      currentPrice: 1000,
    })
  })

  it('keeps unbound target-price snapshot rows reference-only in daily evidence', async () => {
    const { hydrateDailyDossierTargetPrices } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const { buildDailyFinancialEvidenceMap } =
      await import('../../../src/lib/dailyAnalysisRuntime.js')
    const holdings = [
      { code: '2330', name: '台積電', type: '股票', qty: 10, price: 1000 },
      { code: '00637L', name: '滬深300正2', type: 'ETF', qty: 10, price: 21 },
    ]
    const dossierByCode = new Map([
      ['2330', { code: '2330', name: '台積電', type: '股票', targets: [], freshness: {} }],
      ['00637L', { code: '00637L', name: '滬深300正2', type: 'ETF', targets: [] }],
    ])
    const readTargetSnapshot = vi.fn(async (code) => ({
      code,
      targets: {
        reports: [{ firm: '測試券商', target: 1100, date: '2026/06/14' }],
        aggregate: { meanTarget: 1080, firmsCount: 1, rateDate: '2026-06-14' },
        source: 'rss',
        updatedAt: '2026-06-14T18:32:00.000Z',
      },
    }))

    const stats = await hydrateDailyDossierTargetPrices({
      dossierByCode,
      holdings,
      readTargetSnapshot,
      logger: { warn: vi.fn() },
    })
    const evidence = buildDailyFinancialEvidenceMap({
      dossiers: Array.from(dossierByCode.values()),
      holdings,
      changes: [{ code: '2330', price: 1000 }],
      today: '2026-06-15',
    })

    expect(stats).toMatchObject({ ok: 1, missing: 0, failed: 0 })
    expect(readTargetSnapshot).toHaveBeenCalledTimes(1)
    expect(readTargetSnapshot).toHaveBeenCalledWith('2330', expect.any(Object))
    expect(dossierByCode.get('2330').targetAggregate).toMatchObject({ meanTarget: 1080 })
    expect(dossierByCode.get('2330').targets).toHaveLength(1)
    expect(evidence.get('2330').targetConsensus).toBeNull()
    expect(evidence.get('2330').targetPresence).toBe('reference-only')
    expect(dossierByCode.get('2330').freshness.targets).toBe('unverified')
  })

  it('keeps zero institutional streaks distinct from missing institutional data', async () => {
    const { buildDailyFinancialEvidenceMap } =
      await import('../../../src/lib/dailyAnalysisRuntime.js')
    const evidence = buildDailyFinancialEvidenceMap({
      dossiers: [
        {
          code: '2330',
          name: '台積電',
          finmind: {
            institutional: [{ date: '2026-06-12', foreign: 0, investment: 0, dealer: 0 }],
          },
        },
      ],
      holdings: [{ code: '2330', name: '台積電', type: '股票', price: 1000 }],
      changes: [{ code: '2330', price: 1000 }],
      today: '2026-06-15',
    })

    expect(evidence.get('2330').institutionalStreak).toMatchObject({
      foreignStreakDays: 0,
      trustStreakDays: 0,
      dealerStreakDays: 0,
      rowCount: 1,
      latestDate: '2026-06-12',
    })
  })

  it('marks explicit zero-coverage FinMind evidence without treating errors as uncovered', async () => {
    const { buildDailyFinancialEvidenceMap } =
      await import('../../../src/lib/dailyAnalysisRuntime.js')
    const evidence = buildDailyFinancialEvidenceMap({
      dossiers: [
        {
          code: '1404',
          name: '遠東新',
          finmind: {
            institutional: [],
            valuation: [],
            datasets: {
              institutional: { source: 'finmind', fetchedAt: '2026-06-17T08:00:00.000Z' },
              valuation: { source: 'finmind', fetchedAt: '2026-06-17T08:00:00.000Z' },
              margin: { error: 'day-cache unavailable' },
            },
          },
        },
      ],
      holdings: [{ code: '1404', name: '遠東新', type: '股票', price: 31 }],
      changes: [{ code: '1404', price: 31 }],
      today: '2026-06-18',
    })

    expect(evidence.get('1404').metadata.sourceAvailability).toMatchObject({
      institutional: 'uncovered',
      valuation: 'uncovered',
    })
    expect(evidence.get('1404').metadata.sourceAvailability).not.toHaveProperty('margin')
  })

  it('falls back to most recent published month when target month is unpublished', async () => {
    const { hydrateMultiSourceRevenue } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const dossierByCode = new Map([['8227', { code: '8227', fundamentals: {}, finmind: {} }]])
    const fetchMonthlyRevenueMultiSource = vi.fn(async (_code, year, month) => {
      const period = `${year}-${String(month).padStart(2, '0')}`
      if (period === '2026-05') {
        return {
          value: null,
          source: 'mops',
          fetchedAt: '2026-06-07T02:30:00.000Z',
          freshness: 'unpublished',
          reason: 'mops-empty',
          period,
          fallbackRank: -1,
          shadowSources: [],
        }
      }
      return {
        value: {
          value: 272_523_000,
          revenue: 272_523_000,
          revenueYoY: 25.3,
          revenueMoM: 4.3,
          period,
        },
        source: 'mops',
        fetchedAt: '2026-05-10T11:00:00.000Z',
        freshness: 'fresh',
        reason: null,
        period,
        fallbackRank: 0,
        shadowSources: [],
      }
    })

    const stats = await hydrateMultiSourceRevenue({
      dossierByCode,
      marketDate: '2026-06-05',
      fetchMonthlyRevenueMultiSource,
      fetchImpl: vi.fn(),
      logger: { warn: vi.fn() },
    })

    expect(fetchMonthlyRevenueMultiSource.mock.calls.map((call) => [call[1], call[2]])).toEqual([
      [2026, 5],
      [2026, 4],
    ])
    expect(stats.ok).toBe(1)
    expect(dossierByCode.get('8227').fundamentals.revenue).toMatchObject({
      value: 272_523_000,
      revenue: 272_523_000,
      revenueYoY: 25.3,
      revenueMoM: 4.3,
      period: '2026-04',
      originalRequestedMonth: '2026-05',
      effectiveMonth: '2026-04',
      monthsBack: 1,
    })
    expect(stats.byCode['8227'].byMetric.revenue.provenance).toMatchObject({
      source: 'mops',
      period: '2026-04',
      freshness: 'fresh',
      value: 272_523_000,
      originalRequestedMonth: '2026-05',
      effectiveMonth: '2026-04',
      monthsBack: 1,
    })
  })

  it('stops month fallback after retries are exhausted', async () => {
    const { hydrateMultiSourceRevenue } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const dossierByCode = new Map([['8227', { code: '8227', fundamentals: {}, finmind: {} }]])
    const fetchMonthlyRevenueMultiSource = vi.fn(async (_code, year, month) => {
      const period = `${year}-${String(month).padStart(2, '0')}`
      return {
        value: null,
        source: 'mops',
        fetchedAt: '2026-06-07T02:30:00.000Z',
        freshness: 'unpublished',
        reason: 'mops-empty',
        period,
        fallbackRank: -1,
        shadowSources: [],
      }
    })

    const stats = await hydrateMultiSourceRevenue({
      dossierByCode,
      marketDate: '2026-06-05',
      fetchMonthlyRevenueMultiSource,
      fetchImpl: vi.fn(),
      logger: { warn: vi.fn() },
    })

    expect(fetchMonthlyRevenueMultiSource.mock.calls.map((call) => [call[1], call[2]])).toEqual([
      [2026, 5],
      [2026, 4],
      [2026, 3],
      [2026, 2],
    ])
    expect(stats.unpublished).toBe(1)
    expect(dossierByCode.get('8227').fundamentals.revenue).toMatchObject({
      value: null,
      period: '2026-05',
      originalRequestedMonth: '2026-05',
      effectiveMonth: '2026-02',
      monthsBack: 3,
    })
    expect(stats.byCode['8227'].byMetric.revenue.provenance).toMatchObject({
      originalRequestedMonth: '2026-05',
      effectiveMonth: '2026-02',
      monthsBack: 3,
    })
  })

  it('skips when the injected market calendar says today is closed', async () => {
    const { generateDailyAnalyses } = await import('../../../api/cron/generate-daily-analysis.js')
    const loadActivePortfolioIdsFn = vi.fn()

    const summary = await generateDailyAnalyses({
      now: RUN_AT_1430_TPE,
      token: 'blob-token',
      isTradingDay: () => false,
      loadActivePortfolioIdsFn,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(summary).toMatchObject({
      processed: 0,
      skipped: 1,
      failed: 0,
      reasons: { market_closed_day: 1 },
    })
    expect(loadActivePortfolioIdsFn).not.toHaveBeenCalled()
  })

  it.each(['2026-06-19', '2026-10-23', '2027-01-01'])(
    'skips with market_holiday on shared calendar holiday %s',
    async (date) => {
      const { generateDailyAnalyses } = await import('../../../api/cron/generate-daily-analysis.js')
      const loadActivePortfolioIdsFn = vi.fn()
      const readLastSuccessImpl = vi.fn()
      const writeLastSuccessImpl = vi.fn()

      const summary = await generateDailyAnalyses({
        now: new Date(`${date}T06:30:00.000Z`),
        token: 'blob-token',
        isTradingDay: () => true,
        loadActivePortfolioIdsFn,
        readLastSuccessImpl,
        writeLastSuccessImpl,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      })

      expect(summary).toMatchObject({
        processed: 0,
        skipped: 1,
        failed: 0,
        reasons: { market_holiday: 1 },
        results: [{ status: 'skipped', reason: 'market_holiday', marketDate: date }],
      })
      expect(loadActivePortfolioIdsFn).not.toHaveBeenCalled()
      expect(readLastSuccessImpl).not.toHaveBeenCalled()
      expect(writeLastSuccessImpl).not.toHaveBeenCalled()
    }
  )

  it('preserves the old weekday holiday list except the emergency closure', async () => {
    const { isMarketHoliday } = await import('../../../src/lib/twse-holidays.js')
    // Literal from the removed cron-local table (weekends tested separately).
    const legacy = new Set([
      '2026-01-01',
      '2026-02-12',
      '2026-02-13',
      '2026-02-16',
      '2026-02-17',
      '2026-02-18',
      '2026-02-19',
      '2026-02-20',
      '2026-02-27',
      '2026-04-03',
      '2026-04-06',
      '2026-05-01',
      '2026-06-19',
      '2026-09-25',
      '2026-09-28',
      '2026-10-09',
      '2026-10-26',
      '2026-12-25',
    ])
    for (
      const d = new Date('2026-01-01T00:00:00Z');
      d.getUTCFullYear() === 2026;
      d.setUTCDate(d.getUTCDate() + 1)
    ) {
      if ([0, 6].includes(d.getUTCDay())) continue
      const date = d.toISOString().slice(0, 10)
      expect(isMarketHoliday(date), date).toBe(date === '2026-10-23' || legacy.has(date))
    }
  })

  it('does not report market_holiday for a former weekend entry even when the trading guard is injected', async () => {
    const { generateDailyAnalyses } = await import('../../../api/cron/generate-daily-analysis.js')
    const readLastSuccessImpl = vi.fn(async () => null)
    const summary = await generateDailyAnalyses({
      now: new Date('2026-10-10T06:30:00Z'),
      isTradingDay: () => true,
      portfolioIds: [],
      loadActivePortfolioIdsFn: async () => [],
      readLastSuccessImpl,
      writeLastSuccessImpl: vi.fn(),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    expect(readLastSuccessImpl).toHaveBeenCalled()
    expect(summary.reasons).not.toHaveProperty('market_holiday')
  })

  it('skips with concurrent_run_detected when another attempt active', async () => {
    const { generateDailyAnalyses } = await import('../../../api/cron/generate-daily-analysis.js')
    const loadActivePortfolioIdsFn = vi.fn()
    const readLastSuccessImpl = vi.fn(async () => ({
      job: 'generate-daily-analysis',
      lastSuccessAt: '2026-06-04T06:30:00.000Z',
      lastAttemptAt: '2026-06-05T06:29:00.000Z',
      lastAttemptStatus: 'running',
      attemptedAt: '2026-06-05T06:29:00.000Z',
    }))
    const writeLastSuccessImpl = vi.fn()

    const summary = await generateDailyAnalyses({
      now: RUN_AT_1430_TPE,
      token: 'blob-token',
      isTradingDay: () => true,
      loadActivePortfolioIdsFn,
      readLastSuccessImpl,
      writeLastSuccessImpl,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(summary).toMatchObject({
      processed: 0,
      skipped: 1,
      failed: 0,
      reasons: { concurrent_run_detected: 1 },
      results: [
        {
          status: 'skipped',
          reason: 'concurrent_run_detected',
          marketDate: '2026-06-05',
          attemptedAt: '2026-06-05T06:29:00.000Z',
        },
      ],
    })
    expect(loadActivePortfolioIdsFn).not.toHaveBeenCalled()
    expect(writeLastSuccessImpl).not.toHaveBeenCalled()
  })

  it('PD-101 S3: unblocks immediately when running marker belongs to a dead local pid, and writes pid+hostname', async () => {
    const os = await import('node:os')
    const { generateDailyAnalyses } = await import('../../../api/cron/generate-daily-analysis.js')
    const loadActivePortfolioIdsFn = vi.fn(async () => ['me'])
    const loadHistory = vi.fn(async () => [])
    const loadFixedData = vi.fn(async () => ({ ok: false, failureCode: 'close_prices_missing' }))
    const readLastSuccessImpl = vi.fn(async () => ({
      job: 'generate-daily-analysis',
      lastSuccessAt: '2026-06-04T06:30:00.000Z',
      lastAttemptAt: '2026-06-05T06:29:00.000Z',
      lastAttemptStatus: 'running',
      attemptedAt: '2026-06-05T06:29:00.000Z',
      pid: 99999999,
      hostname: os.hostname(),
    }))
    const writeLastSuccessImpl = vi.fn(async () => undefined)

    const summary = await generateDailyAnalyses({
      now: RUN_AT_1430_TPE,
      token: 'blob-token',
      mode: 'fixed',
      isTradingDay: () => true,
      loadActivePortfolioIdsFn,
      loadHistory,
      loadFixedData,
      readLastSuccessImpl,
      writeLastSuccessImpl,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(summary.reasons).not.toHaveProperty('concurrent_run_detected')
    expect(loadActivePortfolioIdsFn).toHaveBeenCalled()
    expect(writeLastSuccessImpl).toHaveBeenCalledWith(
      'generate-daily-analysis',
      null,
      expect.objectContaining({
        lastAttemptStatus: 'running',
        pid: process.pid,
        hostname: os.hostname(),
      }),
      expect.any(Object)
    )
  })

  it('[原本就對、不能弄壞] PD-101 S3: still blocks with concurrent_run_detected when running marker has live local pid or another host within 10m', async () => {
    const os = await import('node:os')
    const { generateDailyAnalyses } = await import('../../../api/cron/generate-daily-analysis.js')

    for (const markerIdentity of [
      { pid: process.pid, hostname: os.hostname() },
      { pid: 99999999, hostname: 'other-host.invalid' },
    ]) {
      const loadActivePortfolioIdsFn = vi.fn()
      const readLastSuccessImpl = vi.fn(async () => ({
        job: 'generate-daily-analysis',
        lastSuccessAt: '2026-06-04T06:30:00.000Z',
        lastAttemptAt: '2026-06-05T06:29:00.000Z',
        lastAttemptStatus: 'running',
        attemptedAt: '2026-06-05T06:29:00.000Z',
        ...markerIdentity,
      }))
      const writeLastSuccessImpl = vi.fn()

      const summary = await generateDailyAnalyses({
        now: RUN_AT_1430_TPE,
        token: 'blob-token',
        isTradingDay: () => true,
        loadActivePortfolioIdsFn,
        readLastSuccessImpl,
        writeLastSuccessImpl,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      })

      expect(summary.reasons).toMatchObject({ concurrent_run_detected: 1 })
      expect(loadActivePortfolioIdsFn).not.toHaveBeenCalled()
      expect(writeLastSuccessImpl).not.toHaveBeenCalled()
    }
  })

  it('skips with stale_snapshot when snapshot >24h old', async () => {
    const { generateDailyAnalyses } = await import('../../../api/cron/generate-daily-analysis.js')
    const staleUploadedAt = new Date(RUN_AT_1430_TPE.getTime() - 25 * 60 * 60 * 1000).toISOString()
    const loadActivePortfolioIdsFn = vi.fn(async () => ['me'])
    const loadHistory = vi.fn(async () => [])
    const loadLatestSnapshot = vi.fn(async () => ({
      uploadedAt: staleUploadedAt,
      storage: createStorage(),
    }))
    const generatePortfolio = vi.fn()
    const readLastSuccessImpl = vi.fn(async () => ({
      job: 'generate-daily-analysis',
      lastSuccessAt: '2026-06-04T06:30:00.000Z',
      lastAttemptAt: '2026-06-04T06:30:00.000Z',
      lastAttemptStatus: 'success',
    }))
    const writeLastSuccessImpl = vi.fn(async () => undefined)

    const summary = await generateDailyAnalyses({
      now: RUN_AT_1430_TPE,
      token: 'blob-token',
      mode: 'ai',
      isTradingDay: () => true,
      loadActivePortfolioIdsFn,
      loadHistory,
      loadLatestSnapshot,
      generatePortfolio,
      readLastSuccessImpl,
      writeLastSuccessImpl,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(summary).toMatchObject({
      processed: 0,
      skipped: 1,
      failed: 0,
      portfolioIds: ['me'],
      reasons: { stale_snapshot: 1 },
      results: [
        {
          status: 'skipped',
          reason: 'stale_snapshot',
          marketDate: '2026-06-05',
          snapshotUploadedAt: staleUploadedAt,
        },
      ],
    })
    expect(writeLastSuccessImpl).toHaveBeenCalledTimes(1)
    expect(loadActivePortfolioIdsFn).toHaveBeenCalledTimes(1)
    expect(loadHistory).toHaveBeenCalledTimes(1)
    expect(loadLatestSnapshot).toHaveBeenCalledTimes(1)
    expect(generatePortfolio).not.toHaveBeenCalled()
  })

  it('whole-run skips with snapshot_unavailable when no snapshot exists (missing upstream)', async () => {
    // RC2: a null snapshot (missing / read-null) is NOT stale (isLocalStorageSnapshotStale(null) === false),
    // so without an explicit guard the run would proceed to an all-empty no-op. It must skip as
    // snapshot_unavailable so the handler marks FAILURE instead of stale-green.
    const { generateDailyAnalyses } = await import('../../../api/cron/generate-daily-analysis.js')
    const summary = await generateDailyAnalyses({
      now: RUN_AT_1430_TPE,
      token: 'blob-token',
      mode: 'ai',
      isTradingDay: () => true,
      loadActivePortfolioIdsFn: vi.fn(async () => ['me']),
      loadHistory: vi.fn(async () => []),
      loadLatestSnapshot: vi.fn(async () => null),
      generatePortfolio: vi.fn(),
      readLastSuccessImpl: vi.fn(async () => null),
      writeLastSuccessImpl: vi.fn(async () => undefined),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(summary).toMatchObject({
      processed: 0,
      skipped: 1,
      failed: 0,
      results: [{ status: 'skipped', reason: 'snapshot_unavailable' }],
    })
  })

  it('continues with empty history when analysis history loading fails', async () => {
    const { generateDailyAnalyses } = await import('../../../api/cron/generate-daily-analysis.js')
    const loadActivePortfolioIdsFn = vi.fn(async () => ['me'])
    const historyError = new Error('breaker open')
    historyError.code = 'BREAKER_OPEN'
    const loadHistory = vi.fn(async () => {
      throw historyError
    })
    const loadLatestSnapshot = vi.fn(async () => ({
      uploadedAt: RUN_AT_1430_TPE.toISOString(),
      storage: createStorage(),
    }))
    const generatePortfolio = vi.fn(async (portfolioId, options) => {
      expect(options.history).toEqual([])
      return {
        portfolioId,
        status: 'generated',
        reason: 'succeeded',
        analysisStatus: 'succeeded',
      }
    })
    const readLastSuccessImpl = vi.fn(async () => ({
      job: 'generate-daily-analysis',
      lastSuccessAt: '2026-06-04T06:30:00.000Z',
      lastAttemptAt: '2026-06-04T06:30:00.000Z',
      lastAttemptStatus: 'success',
    }))
    const writeLastSuccessImpl = vi.fn(async () => undefined)
    const warn = vi.fn()

    const summary = await generateDailyAnalyses({
      now: RUN_AT_1430_TPE,
      token: 'blob-token',
      mode: 'ai',
      isTradingDay: () => true,
      loadActivePortfolioIdsFn,
      loadHistory,
      loadLatestSnapshot,
      generatePortfolio,
      readLastSuccessImpl,
      writeLastSuccessImpl,
      logger: { info: vi.fn(), warn, error: vi.fn() },
    })

    expect(summary).toMatchObject({
      processed: 1,
      generated: 1,
      skipped: 0,
      failed: 0,
      portfolioIds: ['me'],
      reasons: { succeeded: 1 },
    })
    expect(loadHistory).toHaveBeenCalledWith({ now: RUN_AT_1430_TPE })
    expect(loadLatestSnapshot).toHaveBeenCalledTimes(1)
    expect(generatePortfolio).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(
      '[generate-daily-analysis] analysis history load failed; continuing without history',
      expect.objectContaining({
        error: 'breaker open',
        code: 'BREAKER_OPEN',
      })
    )
  })

  it('loads a fresh local portfolio-state snapshot when snapshot primary is local', async () => {
    const localDataDir = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), 'daily-analysis-local-snapshot-')
    )
    try {
      await writeCompleteLocalPortfolioStateSnapshot(localDataDir, '2026-06-15')
      const listImpl = vi.fn()
      const getImpl = vi.fn()

      const { isLocalStorageSnapshotStale, loadLatestLocalStorageSnapshot } =
        await import('../../../api/cron/generate-daily-analysis.js')
      const snapshot = await loadLatestLocalStorageSnapshot({
        token: null,
        listImpl,
        getImpl,
        localDataDir,
        now: RUN_AT_2026_06_15_1430_TPE,
        storagePolicyOverride: { primary: 'local' },
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      })

      expect(snapshot).toMatchObject({
        pathname: 'snapshot/portfolio-state/2026-06-15/',
        source: 'local-portfolio-state',
        snapshotDate: '2026-06-15',
        resolvedDate: '2026-06-15',
        isFallback: false,
        uploadedAt: '2026-06-15T06:25:00.000Z',
        storage: {
          'pf-active-portfolio-v1': 'me',
          'pf-view-mode-v1': 'portfolio',
          'pf-schema-version': 3,
          'pf-portfolios-v1': [{ id: 'me', name: '我' }],
          'pf-me-holdings-v2': [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 980 }],
          'pf-me-log-v2': [],
          'pf-me-targets-v1': {},
          'pf-me-fundamentals-v1': {},
          'pf-me-news-events-v1': [],
        },
      })
      expect(isLocalStorageSnapshotStale(snapshot, RUN_AT_2026_06_15_1430_TPE)).toBe(false)
      expect(listImpl).not.toHaveBeenCalled()
      expect(getImpl).not.toHaveBeenCalled()
    } finally {
      await fsPromises.rm(localDataDir, { recursive: true, force: true })
    }
  })

  it('walks back local portfolio-state discovery to the latest complete snapshot without stale skip', async () => {
    const localDataDir = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), 'daily-analysis-local-walkback-')
    )
    try {
      await writeLocalJson(
        localDataDir,
        path.join('snapshot', 'portfolio-state', '2026-06-15', 'me', 'holdings.json'),
        [{ code: '2330', qty: 1 }]
      )
      await writeCompleteLocalPortfolioStateSnapshot(localDataDir, '2026-06-12', {
        touchedAt: '2026-06-12T06:25:00.000Z',
      })

      const { isLocalStorageSnapshotStale, loadLatestLocalStorageSnapshot } =
        await import('../../../api/cron/generate-daily-analysis.js')
      const snapshot = await loadLatestLocalStorageSnapshot({
        token: null,
        localDataDir,
        now: RUN_AT_2026_06_15_1430_TPE,
        storagePolicyOverride: { primary: 'local' },
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      })

      expect(snapshot).toMatchObject({
        pathname: 'snapshot/portfolio-state/2026-06-12/',
        source: 'local-portfolio-state',
        snapshotDate: '2026-06-12',
        resolvedDate: '2026-06-12',
        isFallback: true,
        uploadedAt: '2026-06-12T06:25:00.000Z',
      })
      expect(snapshot.scannedDates).toEqual([
        '2026-06-15',
        '2026-06-14',
        '2026-06-13',
        '2026-06-12',
      ])
      expect(isLocalStorageSnapshotStale(snapshot, RUN_AT_2026_06_15_1430_TPE)).toBe(false)
    } finally {
      await fsPromises.rm(localDataDir, { recursive: true, force: true })
    }
  })

  it('keeps the legacy Blob localStorage checkpoint path for non-local snapshot primary', async () => {
    const uploadedAt = '2026-06-15T06:25:00.000Z'
    const storage = createStorage()
    const listImpl = vi.fn(async () => ({
      blobs: [
        {
          pathname: 'snapshot/localStorage-checkpoint/2026-06-15.json',
          uploadedAt,
        },
      ],
    }))
    const getImpl = vi.fn(async () => ({
      stream: new Response(JSON.stringify({ storage })).body,
    }))

    const { loadLatestLocalStorageSnapshot } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const snapshot = await loadLatestLocalStorageSnapshot({
      token: 'blob-token',
      listImpl,
      getImpl,
      now: RUN_AT_2026_06_15_1430_TPE,
      storagePolicyOverride: { primary: 'vercel' },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(listImpl).toHaveBeenCalledWith({
      prefix: 'snapshot/localStorage-checkpoint/',
      token: 'blob-token',
      limit: 1000,
    })
    expect(getImpl).toHaveBeenCalledWith(
      'snapshot/localStorage-checkpoint/2026-06-15.json',
      expect.objectContaining({
        token: 'blob-token',
        access: 'private',
        useCache: false,
      })
    )
    expect(snapshot).toMatchObject({
      pathname: 'snapshot/localStorage-checkpoint/2026-06-15.json',
      uploadedAt,
      storage,
    })
  })

  it('paginates legacy Blob localStorage checkpoints with limit 1000 and picks the newest across 2,500 entries', async () => {
    const allBlobs = Array.from({ length: 2500 }, (_, i) => ({
      pathname: `snapshot/localStorage-checkpoint/2026-${String(i).padStart(4, '0')}.json`,
      uploadedAt: new Date(Date.UTC(2020, 0, 1) + i * 60_000).toISOString(),
    }))
    const listImpl = vi.fn(async ({ cursor, limit }) => {
      const start = cursor ? Number(cursor) : 0
      const slice = allBlobs.slice(start, start + limit)
      const next = start + slice.length
      return {
        blobs: slice,
        cursor: next < allBlobs.length ? String(next) : null,
      }
    })
    const storage = createStorage()
    const getImpl = vi.fn(async () => ({
      stream: new Response(JSON.stringify({ storage })).body,
    }))

    const { loadLatestLocalStorageSnapshot } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const snapshot = await loadLatestLocalStorageSnapshot({
      token: 'blob-token',
      listImpl,
      getImpl,
      now: RUN_AT_2026_06_15_1430_TPE,
      storagePolicyOverride: { primary: 'vercel' },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(listImpl).toHaveBeenCalledTimes(3)
    expect(listImpl.mock.calls.map(([params]) => params.limit)).toEqual([1000, 1000, 1000])
    expect(snapshot?.pathname).toBe(allBlobs[2499].pathname)
  })

  it('lists the events that went into the prompt on the saved report', async () => {
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const events = [
      { id: 'evt-open', date: '2026/06/05', title: '測試法說會', status: 'pending' },
      { id: 'evt-closed', date: '2026/06/01', title: '測試結案', status: 'closed' },
    ]
    const saveReport = vi.fn()

    await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      storage: createStorage({ 'pf-me-news-events-v1': events }),
      history: [],
      loadMarketQuotes: createQuoteLoader(),
      loadMarketContext: vi.fn(async () => ''),
      requestAnalyze: vi.fn(async () => ({ rawText: createAiText(), mode: 'non-stream' })),
      saveReport,
      fetchDossierData: createFinMindDossierLoader(),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(saveReport.mock.calls[0][0].promptNewsKeys).toEqual([getDailyPromptNewsKey(events[0])])
  })

  it('skips an already-generated same-day report', async () => {
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const requestAnalyze = vi.fn()
    const saveReport = vi.fn()

    const result = await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      storage: createStorage(),
      history: [{ id: 10, date: '2026/06/05', analysisStatus: 'succeeded' }],
      loadMarketQuotes: createQuoteLoader(),
      requestAnalyze,
      saveReport,
      fetchDossierData: defaultMockFetchDossier,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(result).toMatchObject({
      status: 'skipped',
      reason: 'already_generated',
      reportId: 10,
    })
    expect(requestAnalyze).not.toHaveBeenCalled()
    expect(saveReport).not.toHaveBeenCalled()
  })

  it('skips a legacy same-day report with NO analysisStatus (trusted as usable)', async () => {
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const requestAnalyze = vi.fn()
    const result = await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      storage: createStorage(),
      history: [{ id: 11, date: '2026/06/05' }], // legacy report predating analysisStatus
      loadMarketQuotes: createQuoteLoader(),
      requestAnalyze,
      saveReport: vi.fn(),
      fetchDossierData: defaultMockFetchDossier,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    expect(result).toMatchObject({ status: 'skipped', reason: 'already_generated' })
    expect(requestAnalyze).not.toHaveBeenCalled()
  })

  it('does NOT skip a same-day report with an UNKNOWN analysisStatus — re-generates it', async () => {
    // RC2: only succeeded/partial (or legacy null) count as usable "already generated". An unknown/unexpected
    // status is not trusted (would otherwise let resolveGenerateCronOutcome count it as current output).
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const requestAnalyze = vi.fn(async () => ({ ok: false, status: 500, text: async () => '' }))
    const result = await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      storage: createStorage(),
      history: [{ id: 12, date: '2026/06/05', analysisStatus: 'weird_unexpected' }],
      loadMarketQuotes: createQuoteLoader(),
      loadMarketContext: vi.fn(async () => ''),
      requestAnalyze,
      saveReport: vi.fn(),
      fetchDossierData: defaultMockFetchDossier,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    // Re-generation path was entered (not skipped as already_generated).
    expect(result.reason).not.toBe('already_generated')
    expect(requestAnalyze).toHaveBeenCalled()
  })

  it('retries a failed same-day report and increments retryCount when generation fails again', async () => {
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const saveReport = vi.fn()
    const fetchDossierData = createFinMindDossierLoader()

    const result = await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      storage: createStorage(),
      history: [{ id: 11, date: '2026/06/05', analysisStatus: 'failed', retryCount: 1 }],
      loadMarketQuotes: createQuoteLoader(),
      loadMarketContext: vi.fn(async () => ''),
      fetchDossierData,
      requestAnalyze: vi.fn(async () => {
        throw new Error('AI timeout')
      }),
      saveReport,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(result).toMatchObject({
      status: 'retried',
      analysisStatus: 'failed',
      retryCount: 2,
    })
    expect(saveReport).toHaveBeenCalledTimes(1)
    expect(saveReport.mock.calls[0][0]).toMatchObject({
      date: '2026/06/05',
      analysisStatus: 'failed',
      retryCount: 2,
      retryable: true,
      _diagnosticOnly: true,
    })
  })

  it('persists a successful generated report to analysis history', async () => {
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const saveReport = vi.fn()
    const fetchDossierData = createFinMindDossierLoader()

    const result = await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      storage: createStorage(),
      history: [],
      loadMarketQuotes: createQuoteLoader(),
      loadMarketContext: vi.fn(async () => ''),
      fetchDossierData,
      requestAnalyze: vi.fn(async () => ({
        rawText: createAiText(),
        model: 'claude-opus-4-8',
        mode: 'non-stream',
      })),
      saveReport,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(result).toMatchObject({
      status: 'generated',
      analysisStatus: 'succeeded',
      retryCount: 0,
    })
    expect(saveReport).toHaveBeenCalledTimes(1)
    expect(saveReport.mock.calls[0][0]).toMatchObject({
      date: '2026/06/05',
      analysisStatus: 'succeeded',
      analysisStage: 't1-confirmed',
      finmindDataCount: 4,
      stockSignalMeta: expect.objectContaining({
        targetCount: 1,
        validCount: 1,
      }),
    })
  })

  it('marks generated reports confirmed when required daily datasets are current but shareholding is missing', async () => {
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const saveReport = vi.fn()
    const storage = createStorage()
    storage['pf-me-holding-dossiers-v1'] = storage['pf-me-holding-dossiers-v1'].map((dossier) => ({
      ...dossier,
      finmind: {
        ...(dossier.finmind || {}),
        shareholding: [],
      },
    }))
    const fetchDossierData = vi.fn(async (code, options = {}) => ({
      code,
      finmind: {
        ...createHydratedFinMind(code, options.marketDate || '2026-06-05'),
        shareholding: [],
      },
    }))

    const result = await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      storage,
      history: [],
      loadMarketQuotes: createQuoteLoader(),
      loadMarketContext: vi.fn(async () => ''),
      fetchDossierData,
      requestAnalyze: vi.fn(async () => ({
        rawText: createAiText(),
        model: 'claude-opus-4-8',
        mode: 'non-stream',
      })),
      saveReport,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(result).toMatchObject({
      status: 'generated',
      analysisStatus: 'succeeded',
    })
    expect(saveReport).toHaveBeenCalledTimes(1)
    expect(saveReport.mock.calls[0][0]).toMatchObject({
      analysisStage: 't1-confirmed',
      analysisStageLabel: '資料確認版',
      finmindConfirmation: expect.objectContaining({
        status: 'confirmed',
        coreConfirmed: true,
        fullConfirmed: false,
        confirmedDatasets: 3,
        applicableDatasets: 4,
        pendingCodes: ['2330'],
        shareholdingPendingCodes: ['2330'],
      }),
    })
  })

  it('tells the AI when a holding has no quote today (ROOT-A PR-A1, cron path)', async () => {
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const holdings = createHoldings(2)
    const saveReport = vi.fn()
    const requestAnalyze = vi.fn(async () => ({
      rawText: createAiText(holdings),
      model: 'claude-opus-4-8',
      mode: 'non-stream',
    }))

    const result = await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      origin: 'http://internal.test',
      storage: createStorage({
        'pf-me-holdings-v2': holdings,
        'pf-me-holding-dossiers-v1': createDossiersWithoutFinMind(holdings),
      }),
      history: [],
      // Quote ONLY the first holding → the second has no quote today → todayPnl null → missing=1.
      loadMarketQuotes: createQuoteLoaderForHoldings([holdings[0]]),
      loadMarketContext: vi.fn(async () => ''),
      fetchDossierData: createFinMindDossierLoader(),
      requestAnalyze,
      saveReport,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(result).toMatchObject({ status: 'generated', analysisStatus: 'succeeded' })
    expect(requestAnalyze).toHaveBeenCalledTimes(1)
    // The automated nightly prompt must surface the partial-data note (revert the cron wiring → fails).
    expect(requestAnalyze.mock.calls[0][0].userPrompt).toContain('1 檔今日無報價，未計入')
    expect(saveReport.mock.calls[0][0]).toMatchObject({
      totalTodayPnl: 20,
      pricedTodayPnlCount: 1,
      missingTodayPnlCount: 1,
    })
  })

  it('keeps a missing-cost holding out of cron reversal math and prompt percentages', async () => {
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const holdings = [
      { code: '2454', name: '聯發科', qty: 1, cost: null, price: 1200, type: '股票' },
    ]
    const requestAnalyze = vi.fn(async () => ({
      rawText: createAiText(holdings),
      model: 'claude-opus-4-8',
      mode: 'non-stream',
    }))

    const result = await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      origin: 'http://internal.test',
      storage: createStorage({
        'pf-me-holdings-v2': holdings,
        'pf-me-holding-dossiers-v1': createDossiersWithoutFinMind(holdings),
      }),
      history: [],
      loadMarketQuotes: createQuoteLoaderForHoldings(holdings),
      loadMarketContext: vi.fn(async () => ''),
      fetchDossierData: createFinMindDossierLoader(),
      requestAnalyze,
      saveReport: vi.fn(),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(result).toMatchObject({ status: 'generated', analysisStatus: 'succeeded' })
    const userPrompt = requestAnalyze.mock.calls[0][0].userPrompt
    expect(userPrompt).toContain('缺少成本資料')
    expect(userPrompt).not.toContain('反轉追蹤持股')
    expect(userPrompt).not.toContain('Infinity')
  })

  it('persists null totalTodayPnl when every holding lacks a quote today', async () => {
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const holdings = createHoldings(2)
    const saveReport = vi.fn()
    const requestAnalyze = vi.fn(async () => ({
      rawText: createAiText(holdings),
      model: 'claude-opus-4-8',
      mode: 'non-stream',
    }))

    const result = await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      origin: 'http://internal.test',
      storage: createStorage({
        'pf-me-holdings-v2': holdings,
        'pf-me-holding-dossiers-v1': createDossiersWithoutFinMind(holdings),
      }),
      history: [],
      // Valid reference prices keep the run eligible, but no row has a resolvable daily delta.
      loadMarketQuotes: vi.fn(async () => ({
        quotes: Object.fromEntries(
          holdings.map((holding) => [
            holding.code,
            {
              price: holding.price,
              yesterday: holding.price,
              change: null,
              changePct: null,
            },
          ])
        ),
        marketDate: '2026-06-05',
      })),
      loadMarketContext: vi.fn(async () => ''),
      fetchDossierData: createFinMindDossierLoader(),
      requestAnalyze,
      saveReport,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(result).toMatchObject({ status: 'generated', analysisStatus: 'succeeded' })
    expect(saveReport.mock.calls[0][0]).toMatchObject({
      totalTodayPnl: null,
      pricedTodayPnlCount: 0,
      missingTodayPnlCount: 2,
    })
    expect(requestAnalyze.mock.calls[0][0].userPrompt).not.toContain('今日總損益：+0')
  })

  it('hydrates FinMind day-cache dossiers before building the AI prompt', async () => {
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const holdings = createHoldings(5)
    const saveReport = vi.fn()
    const requestAnalyze = vi.fn(async () => ({
      rawText: createAiText(holdings),
      model: 'claude-opus-4-8',
      mode: 'non-stream',
    }))
    const fetchDossierData = createFinMindDossierLoader()

    const result = await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      origin: 'http://internal.test',
      storage: createStorage({
        'pf-me-holdings-v2': holdings,
        'pf-me-holding-dossiers-v1': createDossiersWithoutFinMind(holdings),
      }),
      history: [],
      loadMarketQuotes: createQuoteLoaderForHoldings(holdings),
      loadMarketContext: vi.fn(async () => ''),
      fetchDossierData,
      requestAnalyze,
      saveReport,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(result).toMatchObject({
      status: 'generated',
      analysisStatus: 'succeeded',
    })
    expect(fetchDossierData).toHaveBeenCalledTimes(5)
    expect(fetchDossierData).toHaveBeenCalledWith(
      holdings[0].code,
      expect.objectContaining({
        origin: 'http://internal.test',
        marketDate: '2026-06-05',
        report: null,
      })
    )
    expect(requestAnalyze).toHaveBeenCalledTimes(1)
    expect(requestAnalyze.mock.calls[0][0].userPrompt).toContain('法人5日')
    expect(saveReport).toHaveBeenCalledTimes(1)
    const savedReport = saveReport.mock.calls[0][0]
    expect(savedReport.finmindDataCount).toBe(20)
    expect(savedReport.analysisTrace.steps.finmindHydration).toMatchObject({
      requestedCodes: 5,
      missingCodes: 0,
      timedOut: false,
      timedOutCodes: [],
      datasets: {
        institutional: { ok: 5, failed: 0, errorCount: 0, rowCount: 5 },
        valuation: { ok: 5, failed: 0, errorCount: 0, rowCount: 5 },
        margin: { ok: 5, failed: 0, errorCount: 0, rowCount: 5 },
        shareholding: { ok: 5, failed: 0, errorCount: 0, rowCount: 5 },
      },
    })
  })

  it('e2e: 8227 monthly revenue hydration reaches AI prompt (revYoY/monthlyRevenue)', async () => {
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const code = '8227'
    const name = '巨有科技'
    const holding = { code, name, type: '股票', qty: 10, cost: 300, price: 310 }
    const monthlyRevenueRows = create8227MonthlyRevenueRows()
    const { balanceSheet, cashFlow } = createQuarterlyMonthlyRows()
    const fetchDossierData = vi.fn(async (requestedCode) => ({
      code: requestedCode,
      finmind: createHydratedFinMind(requestedCode),
    }))
    const fetchMonthlyDossierData = vi.fn(async (requestedCode) =>
      requestedCode === code
        ? {
            code: requestedCode,
            finmind: {
              revenue: monthlyRevenueRows,
              balanceSheet,
              cashFlow,
              datasets: {
                revenue: { cadence: 'monthly', latestDate: monthlyRevenueRows[0].date },
                balanceSheet: { cadence: 'quarterly', latestDate: balanceSheet[0].date },
                cashFlow: { cadence: 'quarterly', latestDate: cashFlow[0].date },
              },
            },
          }
        : { code: requestedCode, finmind: {} }
    )
    const requestAnalyze = vi.fn(async () => ({
      rawText: createAiText([{ code, name }]),
      model: 'claude-opus-4-8',
      mode: 'non-stream',
    }))
    const fetchMonthlyRevenueMultiSource = vi.fn(async () => {
      const row = monthlyRevenueRows[0]
      return {
        value: {
          value: row.revenue,
          revenue: row.revenue,
          revenueYoY: row.revenueYoY,
          revenueMoM: row.revenueMoM,
          period: row.revenuePeriod,
        },
        source: 'mops',
        fetchedAt: '2026-06-01T11:00:00.000Z',
        freshness: 'fresh',
        reason: null,
        period: row.revenuePeriod,
        fallbackRank: 0,
        shadowSources: [],
      }
    })

    await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      storage: createStorage({
        'pf-me-holdings-v2': [holding],
        'pf-me-holding-dossiers-v1': [
          {
            code,
            name,
            stockMeta: { code, name, strategy: '成長', period: '中期' },
            meta: { code, name, strategy: '成長', industry: '半導體' },
            position: { qty: holding.qty, cost: holding.cost, price: holding.price },
            fundamentals: {},
            targets: [],
            events: [],
            brainContext: {},
            finmind: {},
          },
        ],
      }),
      history: [],
      loadMarketQuotes: createQuoteLoaderForHoldings([holding]),
      loadMarketContext: vi.fn(async () => ''),
      fetchDossierData,
      fetchMonthlyDossierData,
      fetchMonthlyRevenueMultiSource,
      requestAnalyze,
      saveReport: vi.fn(),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(requestAnalyze).toHaveBeenCalledTimes(1)
    const userPrompt = requestAnalyze.mock.calls[0][0].userPrompt
    expect(userPrompt).toContain('8227')
    expect(userPrompt).toContain('巨有科技')
    expect(userPrompt).toContain('月營收 2026-05')
    expect(userPrompt).toMatch(/YoY \+25\.3%|revYoY\s*\+25\.30%/)
    expect(fetchMonthlyDossierData).toHaveBeenCalledWith(
      code,
      expect.objectContaining({
        marketDate: expect.any(String),
      })
    )
  })

  it('shadow disagreement records value + delta to trace', async () => {
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const code = '8227'
    const name = '巨有科技'
    const holding = { code, name, type: '股票', qty: 10, cost: 300, price: 310 }
    const saveReport = vi.fn()
    const fetchMonthlyRevenueMultiSource = vi.fn(async () => ({
      value: {
        revenue: 12_000_000,
        value: 12_000_000,
        revenueYoY: 25.3,
        revenueMoM: 4.3,
        period: '2026-05',
        fetchedAt: '2026-06-07T02:30:00.000Z',
      },
      source: 'mops',
      fetchedAt: '2026-06-07T02:30:00.000Z',
      freshness: 'fresh',
      error: null,
      reason: null,
      fallbackRank: 0,
      shadowSources: [
        {
          source: 'finmind',
          value: {
            revenue: 11_500_000,
            value: 11_500_000,
            revenueYoY: 22.1,
            revenueMoM: 3.6,
            period: '2026-05',
          },
          fetchedAt: '2026-06-07T02:31:00.000Z',
          freshness: 'fresh',
          error: null,
          reason: null,
        },
      ],
    }))
    const requestAnalyze = vi.fn(async () => ({
      rawText: createAiText([{ code, name }]),
      model: 'claude-opus-4-8',
      mode: 'non-stream',
    }))

    await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      storage: createStorage({
        'pf-me-holdings-v2': [holding],
        'pf-me-holding-dossiers-v1': [
          {
            code,
            name,
            stockMeta: { code, name, strategy: '成長', period: '中期' },
            meta: { code, name, strategy: '成長', industry: '半導體' },
            position: { qty: holding.qty, cost: holding.cost, price: holding.price },
            fundamentals: {},
            targets: [],
            events: [],
            brainContext: {},
            finmind: {
              revenue: [{ revenuePeriod: '2026-04', revenueYoY: 1.1, revenueMoM: 0.2 }],
            },
          },
        ],
      }),
      history: [],
      loadMarketQuotes: createQuoteLoaderForHoldings([holding]),
      loadMarketContext: vi.fn(async () => ''),
      fetchDossierData: vi.fn(async (requestedCode) => ({
        code: requestedCode,
        finmind: createHydratedFinMind(requestedCode),
      })),
      fetchMonthlyDossierData: vi.fn(async (requestedCode) => ({
        code: requestedCode,
        finmind: {},
      })),
      fetchMonthlyRevenueMultiSource,
      requestAnalyze,
      saveReport,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(fetchMonthlyRevenueMultiSource).toHaveBeenCalledWith(
      code,
      2026,
      5,
      expect.objectContaining({
        origin: 'http://127.0.0.1:3002',
        fetchImpl: expect.any(Function),
      })
    )
    const savedReport = saveReport.mock.calls[0][0]
    expect(savedReport.analysisTrace.steps.fundamentalHydration.byMetric.revenue).toMatchObject({
      provenance: {
        source: 'mops',
        fetchedAt: '2026-06-07T02:30:00.000Z',
        period: '2026-05',
        freshness: 'fresh',
        fallbackRank: 0,
        shadowSources: [
          {
            source: 'finmind',
            status: 'fresh',
            value: expect.objectContaining({
              revenueYoY: 22.1,
            }),
            primaryValue: 25.3,
            disagreement: {
              abs: expect.any(Number),
              rel: expect.any(Number),
              primarySource: 'mops',
            },
          },
        ],
      },
    })
    const shadow =
      savedReport.analysisTrace.steps.fundamentalHydration.byMetric.revenue.provenance
        .shadowSources[0]
    expect(shadow.disagreement.abs).toBeCloseTo(3.2, 5)
    expect(shadow.disagreement.rel).toBeCloseTo(0.126, 3)
    expect(
      savedReport.analysisTrace.steps.fundamentalHydration.byCode[code].byMetric.revenue.provenance
    ).toMatchObject({
      source: 'mops',
      fetchedAt: '2026-06-07T02:30:00.000Z',
      period: '2026-05',
      freshness: 'fresh',
      fallbackRank: 0,
    })
    const userPrompt = requestAnalyze.mock.calls[0][0].userPrompt
    expect(userPrompt).toContain('月營收 2026-05')
    expect(userPrompt).toContain('YoY +25.3%')
    expect(userPrompt).not.toMatch(/缺月營收 YoY|無資料|placeholder/i)
  })

  it('all-source-unavailable still produces specific publish-window language', async () => {
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const code = '8227'
    const name = '巨有科技'
    const holding = { code, name, type: '股票', qty: 10, cost: 300, price: 310 }
    const requestAnalyze = vi.fn(async () => ({
      rawText: createAiText([{ code, name }]),
      model: 'claude-opus-4-8',
      mode: 'non-stream',
    }))
    const fetchMonthlyRevenueMultiSource = vi.fn(async () => ({
      value: null,
      source: 'mops',
      fetchedAt: '2026-06-07T02:30:00.000Z',
      freshness: 'unpublished',
      error: null,
      reason: 'before-publish-window',
      period: '2026-05',
      fallbackRank: -1,
      shadowSources: [
        {
          source: 'mops',
          value: null,
          fetchedAt: '2026-06-07T02:30:00.000Z',
          freshness: 'unpublished',
          error: null,
          reason: 'before-publish-window',
        },
        {
          source: 'finmind',
          value: null,
          fetchedAt: '2026-06-07T02:31:00.000Z',
          freshness: 'unpublished',
          error: null,
          reason: 'lagging-primary',
        },
      ],
    }))

    await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      storage: createStorage({
        'pf-me-holdings-v2': [holding],
        'pf-me-holding-dossiers-v1': [
          {
            code,
            name,
            stockMeta: { code, name, strategy: '成長', period: '中期' },
            meta: { code, name, strategy: '成長', industry: '半導體' },
            position: { qty: holding.qty, cost: holding.cost, price: holding.price },
            fundamentals: {
              revenue: {
                value: 11_500_000,
                revenue: 11_500_000,
                revenueYoY: 12.3,
                revenueMoM: 3.6,
                period: '2026-04',
                source: 'mops',
                fetchedAt: '2026-05-08T10:59:00.000Z',
                freshness: 'fresh',
              },
            },
            targets: [],
            events: [],
            brainContext: {},
            finmind: {},
          },
        ],
      }),
      history: [],
      loadMarketQuotes: createQuoteLoaderForHoldings([holding]),
      loadMarketContext: vi.fn(async () => ''),
      fetchDossierData: vi.fn(async (requestedCode) => ({
        code: requestedCode,
        finmind: createHydratedFinMind(requestedCode),
      })),
      fetchMonthlyDossierData: vi.fn(async (requestedCode) => ({
        code: requestedCode,
        finmind: {},
      })),
      fetchMonthlyRevenueMultiSource,
      requestAnalyze,
      saveReport: vi.fn(),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    const userPrompt = requestAnalyze.mock.calls[0][0].userPrompt
    expect(userPrompt).toContain('月營收 2026-05 publish window 6/1-10')
    expect(userPrompt).toContain('以 2026-04')
    expect(userPrompt).toContain('YoY +12.3%')
    expect(userPrompt).not.toMatch(/缺月營收 YoY|無資料|placeholder/i)
  })

  it('hydrates monthly revenue + balanceSheet + cashFlow alongside 4 daily datasets', async () => {
    const { hydrateDailyDossierFinMind } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const dossierByCode = new Map([['2330', { code: '2330', finmind: {} }]])
    const fetchDossierData = vi.fn(async (code) => ({
      code,
      finmind: createHydratedFinMind(code),
    }))
    const fetchMonthlyDossierData = createMonthlyFinMindDossierLoader()

    const stats = await hydrateDailyDossierFinMind({
      dossierByCode,
      marketDate: '2026-06-05',
      fetchDossierData,
      fetchMonthlyDossierData,
    })

    expect(fetchDossierData).toHaveBeenCalledTimes(1)
    expect(fetchMonthlyDossierData).toHaveBeenCalledTimes(1)
    expect(dossierByCode.get('2330').finmind.revenue).toHaveLength(13)
    expect(dossierByCode.get('2330').finmind.financials).toHaveLength(4)
    expect(dossierByCode.get('2330').finmind.balanceSheet).toHaveLength(4)
    expect(dossierByCode.get('2330').finmind.cashFlow).toHaveLength(4)
    expect(dossierByCode.get('2330').fundamentals.quarterly).toMatchObject({
      eps: 2.5,
      roe: 8.7,
      period: '2026Q1',
    })
    expect(dossierByCode.get('2330').fundamentals.balanceSheet[0]).toMatchObject({
      totalAssets: 1000,
      shareholderEquity: 1000,
    })
    expect(stats.fundamentalHydration.byCode['2330'].byMetric.financials).toMatchObject({
      source: 'finmind',
      period: '2026Q1',
      value: { eps: 2.5, roe: 8.7 },
    })
    expect(stats.datasets).toMatchObject({
      institutional: { ok: 1, failed: 0, errorCount: 0, rowCount: 1 },
      valuation: { ok: 1, failed: 0, errorCount: 0, rowCount: 1 },
      margin: { ok: 1, failed: 0, errorCount: 0, rowCount: 1 },
      shareholding: { ok: 1, failed: 0, errorCount: 0, rowCount: 1 },
    })
    expect(stats.monthlyAvailability).toMatchObject({
      revenue: { ok: 1, failed: 0, rowCount: 13, latestDateByCode: { 2330: '2026-05' } },
      financials: { ok: 1, failed: 0, rowCount: 4, latestQuarterByCode: { 2330: '2026Q1' } },
      balanceSheet: { ok: 1, failed: 0, rowCount: 4, latestQuarterByCode: { 2330: '2026-03-31' } },
      cashFlow: { ok: 1, failed: 0, rowCount: 4, latestQuarterByCode: { 2330: '2026-03-31' } },
    })
  })

  it('monthlyAvailability rowCount=0 does not flag failure when daily is OK', async () => {
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const saveReport = vi.fn()
    const fetchDossierData = createFinMindDossierLoader()
    const fetchMonthlyDossierData = createMonthlyFinMindDossierLoader({ empty: true })

    const result = await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      storage: createStorage(),
      history: [],
      loadMarketQuotes: createQuoteLoader(),
      loadMarketContext: vi.fn(async () => ''),
      fetchDossierData,
      fetchMonthlyDossierData,
      requestAnalyze: vi.fn(async () => ({
        rawText: createAiText(),
        model: 'claude-opus-4-8',
        mode: 'non-stream',
      })),
      saveReport,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(result).toMatchObject({
      status: 'generated',
      analysisStatus: 'succeeded',
    })
    const savedReport = saveReport.mock.calls[0][0]
    expect(savedReport).toMatchObject({
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      finmindDataCount: 4,
    })
    expect(savedReport.analysisTrace.steps.finmindHydration).toMatchObject({
      datasets: {
        institutional: { ok: 1, failed: 0, rowCount: 1 },
        valuation: { ok: 1, failed: 0, rowCount: 1 },
        margin: { ok: 1, failed: 0, rowCount: 1 },
        shareholding: { ok: 1, failed: 0, rowCount: 1 },
      },
      monthlyAvailability: {
        revenue: { ok: 0, failed: 0, rowCount: 0 },
        balanceSheet: { ok: 0, failed: 0, rowCount: 0 },
        cashFlow: { ok: 0, failed: 0, rowCount: 0 },
      },
    })
  })

  it('partial monthly timeout only marks the timed-out dataset', async () => {
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const code = '8227'
    const name = '巨有科技'
    const holding = { code, name, type: '股票', qty: 10, cost: 300, price: 310 }
    const saveReport = vi.fn()
    const fetchMonthlyDossierData = vi.fn(async (requestedCode) => ({
      code: requestedCode,
      finmind: {
        revenue: [],
        balanceSheet: [{ date: '2026-03-31', quarter: '2026-Q1', equity: 1000 }],
        cashFlow: [{ date: '2026-03-31', quarter: '2026-Q1', operatingCF: 500 }],
        datasets: {
          revenue: { error: { reason: 'api-timeout', message: 'fetch timeout' } },
          balanceSheet: { error: null },
          cashFlow: { error: null },
        },
      },
    }))

    await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      storage: createStorage({
        'pf-me-holdings-v2': [holding],
        'pf-me-holding-dossiers-v1': createDossiersWithoutFinMind([holding]),
      }),
      history: [],
      loadMarketQuotes: createQuoteLoaderForHoldings([holding]),
      loadMarketContext: vi.fn(async () => ''),
      fetchDossierData: vi.fn(async (requestedCode) => ({
        code: requestedCode,
        finmind: createHydratedFinMind(requestedCode),
      })),
      fetchMonthlyDossierData,
      requestAnalyze: vi.fn(async () => ({
        rawText: createAiText([{ code, name }]),
        model: 'claude-opus-4-8',
        mode: 'non-stream',
      })),
      saveReport,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(saveReport).toHaveBeenCalledTimes(1)
    const trace =
      saveReport.mock.calls[0][0].analysisTrace.steps.finmindHydration.monthlyAvailability
    expect(trace.timedOut).toBe(false)
    expect(trace._envelopeTimedOut).toBe(0)
    expect(trace.revenue).toMatchObject({
      failed: 1,
      rowCount: 0,
      timedOutCount: 1,
      timedOutCodes: [code],
    })
    expect(trace.balanceSheet).toMatchObject({
      ok: 1,
      failed: 0,
      rowCount: 1,
      timedOutCount: 0,
      timedOutCodes: [],
    })
    expect(trace.cashFlow).toMatchObject({
      ok: 1,
      failed: 0,
      rowCount: 1,
      timedOutCount: 0,
      timedOutCodes: [],
    })
  })

  it('records monthly timeout separately from daily timeout and still saves the report', async () => {
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const code = '8227'
    const name = '巨有科技'
    const holding = { code, name, type: '股票', qty: 10, cost: 300, price: 310 }
    const saveReport = vi.fn()
    const fetchDossierData = vi.fn(async (requestedCode) => ({
      code: requestedCode,
      finmind: createHydratedFinMind(requestedCode),
    }))
    const fetchMonthlyDossierData = vi.fn(() => new Promise(() => {}))

    const result = await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      storage: createStorage({
        'pf-me-holdings-v2': [holding],
        'pf-me-holding-dossiers-v1': createDossiersWithoutFinMind([holding]),
      }),
      history: [],
      loadMarketQuotes: createQuoteLoaderForHoldings([holding]),
      loadMarketContext: vi.fn(async () => ''),
      fetchDossierData,
      fetchMonthlyDossierData,
      hydrationTimeoutMs: 20,
      requestAnalyze: vi.fn(async () => ({
        rawText: createAiText([{ code, name }]),
        model: 'claude-opus-4-8',
        mode: 'non-stream',
      })),
      saveReport,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(result).toMatchObject({
      status: 'generated',
      analysisStatus: 'succeeded',
    })
    expect(fetchDossierData).toHaveBeenCalledTimes(1)
    expect(fetchMonthlyDossierData).toHaveBeenCalledTimes(1)
    expect(saveReport).toHaveBeenCalledTimes(1)
    expect(saveReport.mock.calls[0][0].analysisTrace.steps.finmindHydration).toMatchObject({
      timedOut: false,
      timedOutCount: 0,
      timedOutCodes: [],
      monthlyAvailability: {
        timedOut: true,
        timedOutCount: 1,
        timedOutCodes: [code],
        _envelopeTimedOut: 1,
        _envelopeTimedOutCodes: [code],
        revenue: {
          ok: 0,
          failed: 1,
          rowCount: 0,
          timedOutCount: 1,
          timedOutCodes: [code],
        },
        balanceSheet: {
          ok: 0,
          failed: 1,
          rowCount: 0,
          timedOutCount: 1,
          timedOutCodes: [code],
        },
        cashFlow: {
          ok: 0,
          failed: 1,
          rowCount: 0,
          timedOutCount: 1,
          timedOutCodes: [code],
        },
      },
    })
  })

  it('envelope monthly timeout marks all monthly availability datasets timedOut', async () => {
    const { hydrateDailyDossierFinMind } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const code = '8227'
    const dossierByCode = new Map([[code, { code, finmind: {} }]])
    const fetchDossierData = vi.fn(async (requestedCode) => ({
      code: requestedCode,
      finmind: createHydratedFinMind(requestedCode),
    }))
    const fetchMonthlyDossierData = vi.fn(() => new Promise(() => {}))

    const stats = await hydrateDailyDossierFinMind({
      dossierByCode,
      marketDate: '2026-06-05',
      fetchDossierData,
      fetchMonthlyDossierData,
      hydrationTimeoutMs: 20,
    })

    expect(stats.timedOut).toBe(false)
    expect(stats.monthlyAvailability).toMatchObject({
      timedOut: true,
      timedOutCount: 1,
      timedOutCodes: [code],
      _envelopeTimedOut: 1,
      _envelopeTimedOutCodes: [code],
      revenue: { failed: 1, timedOutCount: 1, timedOutCodes: [code] },
      balanceSheet: { failed: 1, timedOutCount: 1, timedOutCodes: [code] },
      cashFlow: { failed: 1, timedOutCount: 1, timedOutCodes: [code] },
    })
  })

  it('no-ops FinMind hydration for an empty dossier map', async () => {
    const { hydrateDailyDossierFinMind } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const fetchDossierData = vi.fn()

    const stats = await hydrateDailyDossierFinMind({
      dossierByCode: new Map(),
      marketDate: '2026-06-05',
      fetchDossierData,
    })

    expect(stats).toMatchObject({
      requestedCodes: [],
      missingCodes: [],
      timedOut: false,
      timedOutCount: 0,
      timedOutCodes: [],
      ok: 0,
      partial: 0,
      failed: 0,
      datasets: {
        institutional: { ok: 0, failed: 0, errorCount: 0, rowCount: 0 },
        valuation: { ok: 0, failed: 0, errorCount: 0, rowCount: 0 },
        margin: { ok: 0, failed: 0, errorCount: 0, rowCount: 0 },
        shareholding: { ok: 0, failed: 0, errorCount: 0, rowCount: 0 },
      },
    })
    expect(fetchDossierData).not.toHaveBeenCalled()
  })

  it('times out a hung FinMind hydration request and reports a degraded result', async () => {
    const { hydrateDailyDossierFinMind } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const dossierByCode = new Map([['2330', { code: '2330', finmind: {} }]])
    const fetchDossierData = vi.fn(() => new Promise(() => {}))

    const startedAt = Date.now()
    const stats = await hydrateDailyDossierFinMind({
      dossierByCode,
      marketDate: '2026-06-05',
      fetchDossierData,
      hydrationTimeoutMs: 20,
    })

    expect(Date.now() - startedAt).toBeLessThan(120)
    expect(stats).toMatchObject({
      requestedCodes: ['2330'],
      missingCodes: ['2330'],
      timedOut: true,
      timedOutCount: 1,
      timedOutCodes: ['2330'],
      ok: 0,
      partial: 0,
      failed: 1,
      datasets: {
        institutional: { failed: 1, errorCount: 1, rowCount: 0 },
        valuation: { failed: 1, errorCount: 1, rowCount: 0 },
        margin: { failed: 1, errorCount: 1, rowCount: 0 },
        shareholding: { failed: 1, errorCount: 1, rowCount: 0 },
      },
    })
  })

  it('counts a fulfilled null FinMind response as failed and preserves existing data', async () => {
    const { hydrateDailyDossierFinMind } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const existingInstitutional = [{ date: '2026-06-04', foreign: 88 }]
    const existingInstitutionalMeta = { provenance: 'cached', freshness: 'prior-day', ok: 1 }
    const dossierByCode = new Map([
      [
        '2330',
        {
          code: '2330',
          finmind: {
            institutional: existingInstitutional,
            datasets: {
              institutional: existingInstitutionalMeta,
            },
          },
        },
      ],
    ])
    const fetchDossierData = vi.fn(async (code) => ({ code, finmind: null }))

    const stats = await hydrateDailyDossierFinMind({
      dossierByCode,
      marketDate: '2026-06-05',
      fetchDossierData,
    })

    expect(stats).toMatchObject({
      requestedCodes: ['2330'],
      missingCodes: ['2330'],
      timedOut: false,
      timedOutCount: 0,
      timedOutCodes: [],
      ok: 0,
      partial: 0,
      failed: 1,
    })
    expect(dossierByCode.get('2330').finmind.institutional).toBe(existingInstitutional)
    expect(dossierByCode.get('2330').finmind.datasets.institutional).toBe(existingInstitutionalMeta)
  })

  it('counts a non-timeout AbortError as failed without marking hydration timed out', async () => {
    const { hydrateDailyDossierFinMind } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const dossierByCode = new Map([['2330', { code: '2330', finmind: {} }]])
    const abortError = new Error('manual abort')
    abortError.name = 'AbortError'
    const fetchDossierData = vi.fn(async () => {
      throw abortError
    })

    const stats = await hydrateDailyDossierFinMind({
      dossierByCode,
      marketDate: '2026-06-05',
      fetchDossierData,
      hydrationTimeoutMs: 100,
    })

    expect(stats).toMatchObject({
      requestedCodes: ['2330'],
      missingCodes: ['2330'],
      timedOut: false,
      timedOutCount: 0,
      timedOutCodes: [],
      ok: 0,
      partial: 0,
      failed: 1,
      datasets: {
        institutional: { failed: 1, errorCount: 1, rowCount: 0 },
        valuation: { failed: 1, errorCount: 1, rowCount: 0 },
        margin: { failed: 1, errorCount: 1, rowCount: 0 },
        shareholding: { failed: 1, errorCount: 1, rowCount: 0 },
      },
    })
  })

  it('does not emit an unhandled rejection when a timed-out request rejects later', async () => {
    const { hydrateDailyDossierFinMind } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const dossierByCode = new Map([['2330', { code: '2330', finmind: {} }]])
    const unhandledReasons = []
    const onUnhandledRejection = (reason) => unhandledReasons.push(reason)
    process.on('unhandledRejection', onUnhandledRejection)
    const fetchDossierData = vi.fn(
      () =>
        new Promise((_, reject) => {
          setTimeout(() => reject(new Error('late FinMind rejection')), 100)
        })
    )

    try {
      const stats = await hydrateDailyDossierFinMind({
        dossierByCode,
        marketDate: '2026-06-05',
        fetchDossierData,
        hydrationTimeoutMs: 10,
      })

      expect(stats).toMatchObject({
        requestedCodes: ['2330'],
        missingCodes: ['2330'],
        timedOut: true,
        timedOutCount: 1,
        timedOutCodes: ['2330'],
        failed: 1,
      })
      await new Promise((resolve) => setTimeout(resolve, 130))
      expect(unhandledReasons).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandledRejection)
    }
  })

  it('counts a fulfilled FinMind response with all dataset errors as failed, not ok', async () => {
    const { hydrateDailyDossierFinMind } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const dossierByCode = new Map([['2330', { code: '2330', finmind: {} }]])
    const fetchDossierData = vi.fn(async (code) => ({
      code,
      finmind: {
        institutional: [],
        valuation: [],
        margin: [],
        shareholding: [],
        datasets: {
          institutional: { error: 'institutional unavailable' },
          valuation: { error: 'valuation unavailable' },
          margin: { error: 'margin unavailable' },
          shareholding: { error: 'shareholding unavailable' },
        },
      },
    }))

    const stats = await hydrateDailyDossierFinMind({
      dossierByCode,
      marketDate: '2026-06-05',
      fetchDossierData,
    })

    expect(stats).toMatchObject({
      requestedCodes: ['2330'],
      missingCodes: ['2330'],
      ok: 0,
      partial: 0,
      failed: 1,
      datasets: {
        institutional: { ok: 0, failed: 1, errorCount: 1, rowCount: 0 },
        valuation: { ok: 0, failed: 1, errorCount: 1, rowCount: 0 },
        margin: { ok: 0, failed: 1, errorCount: 1, rowCount: 0 },
        shareholding: { ok: 0, failed: 1, errorCount: 1, rowCount: 0 },
      },
    })
  })

  it('separates full and partial FinMind successes with per-dataset error counts', async () => {
    const { hydrateDailyDossierFinMind } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const dossierByCode = new Map([
      ['2301', { code: '2301', finmind: {} }],
      ['2302', { code: '2302', finmind: {} }],
    ])
    const fetchDossierData = vi.fn(async (code) => {
      if (code === '2301') return { code, finmind: createHydratedFinMind(code) }
      return {
        code,
        finmind: {
          institutional: [{ date: '2026-06-05', foreign: 102 }],
          valuation: [{ date: '2026-06-05', per: 22 }],
          margin: [],
          shareholding: [],
          datasets: {
            margin: { error: 'margin unavailable' },
            shareholding: { error: 'shareholding unavailable' },
          },
        },
      }
    })

    const stats = await hydrateDailyDossierFinMind({
      dossierByCode,
      marketDate: '2026-06-05',
      fetchDossierData,
    })

    expect(stats).toMatchObject({
      requestedCodes: ['2301', '2302'],
      missingCodes: [],
      ok: 1,
      partial: 1,
      failed: 0,
      datasets: {
        institutional: { ok: 2, failed: 0, errorCount: 0, rowCount: 2 },
        valuation: { ok: 2, failed: 0, errorCount: 0, rowCount: 2 },
        margin: { ok: 1, failed: 1, errorCount: 1, rowCount: 1 },
        shareholding: { ok: 1, failed: 1, errorCount: 1, rowCount: 1 },
      },
    })
  })

  it('preserves existing non-empty FinMind arrays when fetched empty arrays carry dataset errors', async () => {
    const { hydrateDailyDossierFinMind } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const existingInstitutional = [{ date: '2026-06-04', foreign: 88 }]
    const existingInstitutionalMeta = { provenance: 'snapshot', freshness: 'cached', ok: 1 }
    const dossierByCode = new Map([
      [
        '2330',
        {
          code: '2330',
          finmind: {
            institutional: existingInstitutional,
            datasets: {
              institutional: existingInstitutionalMeta,
            },
          },
        },
      ],
    ])
    const fetchDossierData = vi.fn(async (code) => ({
      code,
      finmind: {
        institutional: [],
        valuation: [],
        margin: [],
        shareholding: [],
        datasets: {
          institutional: { error: 'day-cache unavailable' },
          valuation: { error: 'day-cache unavailable' },
          margin: { error: 'day-cache unavailable' },
          shareholding: { error: 'day-cache unavailable' },
        },
      },
    }))

    await hydrateDailyDossierFinMind({
      dossierByCode,
      marketDate: '2026-06-05',
      fetchDossierData,
    })

    expect(dossierByCode.get('2330').finmind.institutional).toBe(existingInstitutional)
    expect(dossierByCode.get('2330').finmind.datasets.institutional).toBe(existingInstitutionalMeta)
    expect(dossierByCode.get('2330').finmind.datasets.valuation).toMatchObject({
      error: 'day-cache unavailable',
    })
  })

  it('preserves existing dossier.finmind.revenue if fetch returns errored empty', async () => {
    const { hydrateDailyDossierFinMind } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const existingRevenue = [{ date: '2026-04-01', revenuePeriod: '2026-04', revenueYoY: 9 }]
    const existingRevenueMeta = { cadence: 'monthly', freshness: 'cached' }
    const dossierByCode = new Map([
      [
        '2330',
        {
          code: '2330',
          finmind: {
            revenue: existingRevenue,
            datasets: {
              revenue: existingRevenueMeta,
            },
          },
        },
      ],
    ])
    const fetchDossierData = vi.fn(async (code) => ({
      code,
      finmind: createHydratedFinMind(code),
    }))
    const fetchMonthlyDossierData = vi.fn(async (code) => ({
      code,
      finmind: {
        revenue: [],
        balanceSheet: [],
        cashFlow: [],
        datasets: {
          revenue: { error: { reason: 'quota-exceeded' } },
          balanceSheet: { error: { reason: 'quota-exceeded' } },
          cashFlow: { error: { reason: 'quota-exceeded' } },
        },
      },
    }))

    const stats = await hydrateDailyDossierFinMind({
      dossierByCode,
      marketDate: '2026-06-05',
      fetchDossierData,
      fetchMonthlyDossierData,
    })

    expect(stats.monthlyAvailability).toMatchObject({
      revenue: { ok: 0, failed: 1, rowCount: 0 },
      balanceSheet: { ok: 0, failed: 1, rowCount: 0 },
      cashFlow: { ok: 0, failed: 1, rowCount: 0 },
    })
    expect(dossierByCode.get('2330').finmind.revenue).toBe(existingRevenue)
    expect(dossierByCode.get('2330').finmind.datasets.revenue).toBe(existingRevenueMeta)
  })

  it('preserves existing balanceSheet array when monthly fetch returns errored empty', async () => {
    const { hydrateDailyDossierFinMind } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const existingBalanceSheet = [
      { date: '2026-03-31', totalAssets: 1_000, quarterlyRoe: 8 },
      { date: '2025-12-31', totalAssets: 990, quarterlyRoe: 7 },
      { date: '2025-09-30', totalAssets: 980, quarterlyRoe: 6 },
      { date: '2025-06-30', totalAssets: 970, quarterlyRoe: 5 },
    ]
    const existingBalanceSheetMeta = { cadence: 'quarterly', freshness: 'cached' }
    const dossierByCode = new Map([
      [
        '2330',
        {
          code: '2330',
          finmind: {
            balanceSheet: existingBalanceSheet,
            datasets: {
              balanceSheet: existingBalanceSheetMeta,
            },
          },
        },
      ],
    ])
    const fetchDossierData = vi.fn(async (code) => ({
      code,
      finmind: createHydratedFinMind(code),
    }))
    const fetchMonthlyDossierData = vi.fn(async (code) => ({
      code,
      finmind: {
        revenue: [],
        balanceSheet: [],
        cashFlow: [],
        datasets: {
          balanceSheet: { error: { reason: 'quota-exceeded' } },
        },
      },
    }))

    await hydrateDailyDossierFinMind({
      dossierByCode,
      marketDate: '2026-06-05',
      fetchDossierData,
      fetchMonthlyDossierData,
    })

    expect(dossierByCode.get('2330').finmind.balanceSheet).toBe(existingBalanceSheet)
    expect(dossierByCode.get('2330').finmind.datasets.balanceSheet).toBe(existingBalanceSheetMeta)
  })

  it('preserves existing cashFlow array when monthly fetch returns errored empty', async () => {
    const { hydrateDailyDossierFinMind } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const existingCashFlow = [
      { date: '2026-03-31', operatingCF: 400 },
      { date: '2025-12-31', operatingCF: 360 },
      { date: '2025-09-30', operatingCF: 320 },
      { date: '2025-06-30', operatingCF: 280 },
    ]
    const existingCashFlowMeta = { cadence: 'quarterly', freshness: 'cached' }
    const dossierByCode = new Map([
      [
        '2330',
        {
          code: '2330',
          finmind: {
            cashFlow: existingCashFlow,
            datasets: {
              cashFlow: existingCashFlowMeta,
            },
          },
        },
      ],
    ])
    const fetchDossierData = vi.fn(async (code) => ({
      code,
      finmind: createHydratedFinMind(code),
    }))
    const fetchMonthlyDossierData = vi.fn(async (code) => ({
      code,
      finmind: {
        revenue: [],
        balanceSheet: [],
        cashFlow: [],
        datasets: {
          cashFlow: { error: { reason: 'quota-exceeded' } },
        },
      },
    }))

    await hydrateDailyDossierFinMind({
      dossierByCode,
      marketDate: '2026-06-05',
      fetchDossierData,
      fetchMonthlyDossierData,
    })

    expect(dossierByCode.get('2330').finmind.cashFlow).toBe(existingCashFlow)
    expect(dossierByCode.get('2330').finmind.datasets.cashFlow).toBe(existingCashFlowMeta)
  })

  it('records partial FinMind hydration failures and still saves the report', async () => {
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const holdings = createHoldings(3)
    const saveReport = vi.fn()
    const fetchDossierData = createFinMindDossierLoader({ failCodes: [holdings[1].code] })

    const result = await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      storage: createStorage({
        'pf-me-holdings-v2': holdings,
        'pf-me-holding-dossiers-v1': createDossiersWithoutFinMind(holdings),
      }),
      history: [],
      loadMarketQuotes: createQuoteLoaderForHoldings(holdings),
      loadMarketContext: vi.fn(async () => ''),
      fetchDossierData,
      requestAnalyze: vi.fn(async () => ({
        rawText: createAiText(holdings),
        model: 'claude-opus-4-8',
        mode: 'non-stream',
      })),
      saveReport,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(result).toMatchObject({
      status: 'generated',
      analysisStatus: 'succeeded',
    })
    expect(fetchDossierData).toHaveBeenCalledTimes(3)
    expect(saveReport).toHaveBeenCalledTimes(1)
    const savedReport = saveReport.mock.calls[0][0]
    expect(savedReport.finmindDataCount).toBe(8)
    expect(savedReport.analysisTrace.steps.finmindHydration).toMatchObject({
      requestedCodes: 3,
      missingCodes: 1,
      timedOut: false,
      datasets: {
        institutional: { ok: 2, failed: 1, errorCount: 1, rowCount: 2 },
        valuation: { ok: 2, failed: 1, errorCount: 1, rowCount: 2 },
        margin: { ok: 2, failed: 1, errorCount: 1, rowCount: 2 },
        shareholding: { ok: 2, failed: 1, errorCount: 1, rowCount: 2 },
      },
    })
  })

  it('persists all 20 holdings in cron report changes and stock signal rows', async () => {
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const holdings = createHoldings(20)
    const saveReport = vi.fn()
    const fetchDossierData = createFinMindDossierLoader()
    const fetchMonthlyRevenueMultiSource = vi.fn(async (_code, year, month) => {
      const period = `${year}-${String(month).padStart(2, '0')}`
      return {
        value: {
          value: 10_000_000,
          revenue: 10_000_000,
          revenueYoY: 12.3,
          revenueMoM: 1.2,
          period,
        },
        source: 'mops',
        fetchedAt: '2026-06-01T11:00:00.000Z',
        freshness: 'fresh',
        reason: null,
        period,
        fallbackRank: 0,
        shadowSources: [],
      }
    })

    const result = await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      storage: createStorage({
        'pf-me-holdings-v2': holdings,
        'pf-me-holding-dossiers-v1': createDossiers(holdings),
      }),
      history: [],
      loadMarketQuotes: createQuoteLoaderForHoldings(holdings),
      loadMarketContext: vi.fn(async () => ''),
      fetchDossierData,
      fetchMonthlyRevenueMultiSource,
      requestAnalyze: vi.fn(async () => ({
        rawText: createAiText(holdings),
        model: 'claude-opus-4-8',
        mode: 'non-stream',
      })),
      saveReport,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(result).toMatchObject({
      status: 'generated',
      analysisStatus: 'succeeded',
    })
    expect(saveReport).toHaveBeenCalledTimes(1)
    const savedReport = saveReport.mock.calls[0][0]
    expect(savedReport.changes).toHaveLength(20)
    expect(savedReport.stockBreakdownRows).toHaveLength(20)
    expect(savedReport.stockSignalMeta).toMatchObject({
      targetCount: 20,
      validCount: 20,
    })
  })

  it('strips stale conviction gate meta when cron repair rows have no tiers', async () => {
    vi.resetModules()
    const holdings = createHoldings(2)
    vi.doMock('../../../src/lib/dailyAnalysisRuntime.js', async (importOriginal) => {
      const actual = await importOriginal()
      return {
        ...actual,
        extractDailyStockSignals: vi.fn((text, options) => {
          if (!String(text || '').includes('primary response is parsed by mocked extractor')) {
            return actual.extractDailyStockSignals(text, options)
          }
          return {
            rows: [
              {
                code: holdings[0].code,
                name: holdings[0].name,
                signal: '順風 · 加碼有理',
                coverageStatus: 'ok',
                verdict: 'primary row without tier',
              },
            ],
            meta: {
              schemaVersion: 1,
              parserVersion: 1,
              contractEnabled: true,
              targetCount: 2,
              parsedCount: 1,
              validCount: 1,
              missingCount: 1,
              invalidCount: 0,
              extraCount: 0,
              source: 'ai-stock-signals',
              convictionHighCount: 4,
              convictionGateLimit: 3,
              convictionGateStatus: 'too-many-high-conviction',
            },
          }
        }),
      }
    })

    try {
      const { generateDailyAnalysisForPortfolio } =
        await import('../../../api/cron/generate-daily-analysis.js')
      const saveReport = vi.fn()
      const requestAnalyze = vi
        .fn()
        .mockResolvedValueOnce({
          rawText: 'primary response is parsed by mocked extractor',
          model: 'claude-opus-4-8',
          mode: 'non-stream',
        })
        .mockResolvedValueOnce({
          rawText: createAiTextFromStockSignalRows([
            {
              code: holdings[1].code,
              name: holdings[1].name,
              signal: '穩 · 按計畫檢查',
              coverageStatus: 'ok',
              verdict: 'repair row without tier',
              evidenceBullets: ['repair'],
              tags: ['測試'],
              missingData: [],
            },
          ]),
          model: 'claude-opus-4-8',
          mode: 'non-stream',
        })

      await generateDailyAnalysisForPortfolio('me', {
        now: RUN_AT_1430_TPE,
        storage: createStorage({
          'pf-me-holdings-v2': holdings,
          'pf-me-holding-dossiers-v1': createDossiers(holdings),
        }),
        history: [],
        loadMarketQuotes: createQuoteLoaderForHoldings(holdings),
        loadMarketContext: vi.fn(async () => ''),
        fetchDossierData: vi.fn(async (code) => ({ code, finmind: {} })),
        requestAnalyze,
        saveReport,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      })

      const savedMeta = saveReport.mock.calls[0][0].stockSignalMeta
      expect(savedMeta.validCount).toBe(2)
      expect(savedMeta.convictionHighCount).toBeUndefined()
      expect(savedMeta.convictionGateLimit).toBeUndefined()
      expect(savedMeta.convictionGateStatus).toBeUndefined()
    } finally {
      vi.doUnmock('../../../src/lib/dailyAnalysisRuntime.js')
      vi.resetModules()
    }
  })

  it('recomputes conviction gate meta across initial and cron repair rows', async () => {
    vi.resetModules()
    const holdings = createHoldings(5)
    vi.doMock('../../../src/lib/dailyAnalysisRuntime.js', async (importOriginal) => {
      const actual = await importOriginal()
      return {
        ...actual,
        extractDailyStockSignals: vi.fn((text, options) => {
          if (!String(text || '').includes('primary response is parsed by mocked extractor')) {
            return actual.extractDailyStockSignals(text, options)
          }
          return {
            rows: holdings.slice(0, 2).map((holding) => ({
              code: holding.code,
              name: holding.name,
              signal: '順風 · 加碼有理',
              convictionTier: 'High ',
              coverageStatus: 'ok',
              verdict: 'initial high row',
            })),
            meta: {
              schemaVersion: 1,
              parserVersion: 1,
              contractEnabled: true,
              targetCount: 5,
              parsedCount: 2,
              validCount: 2,
              missingCount: 3,
              invalidCount: 0,
              extraCount: 0,
              source: 'ai-stock-signals',
              convictionHighCount: 2,
              convictionGateLimit: 3,
              convictionGateStatus: 'ok',
            },
          }
        }),
      }
    })

    try {
      const { generateDailyAnalysisForPortfolio } =
        await import('../../../api/cron/generate-daily-analysis.js')
      const saveReport = vi.fn()
      const repairRows = holdings.slice(2).map((holding, index) => ({
        code: holding.code,
        name: holding.name,
        signal: '順風 · 加碼有理',
        convictionTier: index < 2 ? 'high' : 'medium',
        coverageStatus: 'ok',
        verdict: 'repair row',
        evidenceBullets: ['repair'],
        tags: ['測試'],
        missingData: [],
      }))
      const requestAnalyze = vi
        .fn()
        .mockResolvedValueOnce({
          rawText: 'primary response is parsed by mocked extractor',
          model: 'claude-opus-4-8',
          mode: 'non-stream',
        })
        .mockResolvedValueOnce({
          rawText: createAiTextFromStockSignalRows(repairRows),
          model: 'claude-opus-4-8',
          mode: 'non-stream',
        })

      await generateDailyAnalysisForPortfolio('me', {
        now: RUN_AT_1430_TPE,
        storage: createStorage({
          'pf-me-holdings-v2': holdings,
          'pf-me-holding-dossiers-v1': createDossiers(holdings),
        }),
        history: [],
        loadMarketQuotes: createQuoteLoaderForHoldings(holdings),
        loadMarketContext: vi.fn(async () => ''),
        fetchDossierData: vi.fn(async (code) => ({ code, finmind: {} })),
        requestAnalyze,
        saveReport,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      })

      expect(saveReport.mock.calls[0][0].stockSignalMeta).toMatchObject({
        validCount: 5,
        convictionHighCount: 4,
        convictionGateLimit: 3,
        convictionGateStatus: 'too-many-high-conviction',
      })
    } finally {
      vi.doUnmock('../../../src/lib/dailyAnalysisRuntime.js')
      vi.resetModules()
    }
  })

  // RC2 handler-exception path: when generateDailyAnalyses THROWS (here: the earliest uncaught awaited
  // dependency, loadActivePortfolioIds, rejects), the default handler catch must (a) respond 500 AND
  // (b) stamp a FAILURE marker via markCronOutcome({produced:false}). Pre-RC2 the catch wrote NO marker
  // at all, so a thrown handler left the prior stale-green last-success marker and server-health reported
  // the cron healthy through a full outage. FAIL-ON-OLD: markCronOutcomeMock would be called 0 times on
  // the old code → both the call-count and the produced:false assertion below fail without the new wiring.
  it('records a failed marker when the handler throws (markCronOutcome produced:false → 500)', async () => {
    const savedEnv = {
      BLOB_READ_WRITE_TOKEN: process.env.BLOB_READ_WRITE_TOKEN,
      CRON_SECRET: process.env.CRON_SECRET,
    }
    // Truthy blob token → handler catch enters its `if (token)` branch and writes the marker.
    process.env.BLOB_READ_WRITE_TOKEN = 'rc2-test-blob-token'
    // Authenticate the handler call so this test reaches the try/catch under fail-closed cron auth.
    process.env.CRON_SECRET = HANDLER_CRON_SECRET

    // 2026-06-05T06:30Z = Fri 14:30 Taipei, a normal post-close trading slot (price dataset applicable,
    // not a TWSE holiday) → generateDailyAnalyses gets past the trading-day/holiday/concurrent gates and
    // actually reaches loadActivePortfolioIds. Fake only Date so real microtasks/timers are untouched.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-06-05T06:30:00.000Z'))

    markCronOutcomeMock.mockClear()
    const boom = new Error('active portfolio load exploded')
    loadActivePortfolioIdsHandlerMock.mockReset()
    loadActivePortfolioIdsHandlerMock.mockRejectedValueOnce(boom)

    try {
      const handler = (await import('../../../api/cron/generate-daily-analysis.js')).default
      const req = createAuthorizedHandlerRequest()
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

      await handler(req, res)

      // The rejected dependency was actually reached (proves the throw travelled through the handler).
      expect(loadActivePortfolioIdsHandlerMock).toHaveBeenCalledTimes(1)
      // Handler catch → 500.
      expect(res.statusCode).toBe(500)
      expect(res.body).toMatchObject({ error: 'active portfolio load exploded' })
      // Load-bearing marker assertion: the catch stamped FAILURE exactly once (not the try-block success
      // path, which is never reached because generateDailyAnalyses threw before returning a summary).
      expect(markCronOutcomeMock).toHaveBeenCalledTimes(1)
      expect(markCronOutcomeMock).toHaveBeenCalledWith(
        'generate-daily-analysis',
        expect.objectContaining({ produced: false, error: boom })
      )
    } finally {
      vi.useRealTimers()
      if (savedEnv.BLOB_READ_WRITE_TOKEN == null) delete process.env.BLOB_READ_WRITE_TOKEN
      else process.env.BLOB_READ_WRITE_TOKEN = savedEnv.BLOB_READ_WRITE_TOKEN
      if (savedEnv.CRON_SECRET == null) delete process.env.CRON_SECRET
      else process.env.CRON_SECRET = savedEnv.CRON_SECRET
    }
  })

  // Shared res double for the two handler-level marker tests below.
  function createResDouble() {
    return {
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
  }

  it('keeps a local holdings.json read-error on the handler exception path (failure marker + 500)', async () => {
    const localDataDir = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), 'daily-analysis-local-read-error-')
    )
    const savedEnv = {
      BLOB_READ_WRITE_TOKEN: process.env.BLOB_READ_WRITE_TOKEN,
      CRON_SECRET: process.env.CRON_SECRET,
      PD_STORAGE_LOCAL_ONLY: process.env.PD_STORAGE_LOCAL_ONLY,
      STORAGE_LOCAL_DATA_DIR: process.env.STORAGE_LOCAL_DATA_DIR,
    }
    process.env.BLOB_READ_WRITE_TOKEN = 'typed-read-error-blob-token'
    process.env.CRON_SECRET = HANDLER_CRON_SECRET
    process.env.PD_STORAGE_LOCAL_ONLY = '1'
    process.env.STORAGE_LOCAL_DATA_DIR = localDataDir

    await fsPromises.writeFile(
      path.join(localDataDir, 'holdings.json'),
      '{ definitely-not-json',
      'utf8'
    )
    const { writeClosePrices } = await import('../../../api/_lib/close-price-store.js')
    await writeClosePrices('2026-06-15', {
      date: '2026-06-15',
      asOf: '2026-06-15T13:30:00+08:00',
      basis: 'shioaji-raw',
      prices: {
        2330: { close: 1000, previousClose: 990, ts: '2026-06-15T13:30:00+08:00', exchange: 'TSE' },
      },
      errors: [],
      meta: {
        source: 'shioaji',
        sourceUniverse: 'active',
        collector: 'fixture',
        collectedAt: '2026-06-15T14:00:00.000Z',
        universeCount: 1,
        trackedTotal: 1,
        skippedNonEquity: 0,
        noDataSkips: 0,
        noDataSkipCodes: [],
        diagnostics: 0,
        priceCount: 1,
        errorCount: 0,
        readOnly: { SHIOAJI_READONLY: 'true', SHIOAJI_ALLOW_ORDER: 'false' },
      },
    })

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(RUN_AT_2026_06_15_1430_TPE)
    markCronOutcomeMock.mockClear()
    loadActivePortfolioIdsHandlerMock.mockReset().mockResolvedValue(['me'])
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const handler = (await import('../../../api/cron/generate-daily-analysis.js')).default
      const res = createResDouble()

      await handler(createAuthorizedHandlerRequest(), res)

      expect(res.statusCode).toBe(500)
      expect(res.body).toEqual({ error: expect.stringContaining('local JSON is corrupt') })
      const readErrorLog = consoleError.mock.calls.find(
        (call) => call[1]?.errorCode === 'SNAPSHOT_READ_ERROR'
      )
      expect(readErrorLog?.[1]).toMatchObject({
        errorCode: 'SNAPSHOT_READ_ERROR',
        failedDate: '2026-06-15',
        cause: expect.objectContaining({ code: 'LOCAL_CORRUPT' }),
      })
      const { readRecentAnalysisHistory } = await import('../../../api/_lib/analysis-history.js')
      expect(await readRecentAnalysisHistory()).toEqual([])
      expect(markCronOutcomeMock).toHaveBeenCalledTimes(1)
      expect(markCronOutcomeMock).toHaveBeenCalledWith(
        'generate-daily-analysis',
        expect.objectContaining({
          produced: false,
          error: expect.objectContaining({
            code: 'LOCAL_CORRUPT',
            message: expect.stringContaining('local JSON is corrupt'),
          }),
        })
      )
    } finally {
      consoleError.mockRestore()
      vi.useRealTimers()
      await fsPromises.rm(localDataDir, { recursive: true, force: true })
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value == null) delete process.env[key]
        else process.env[key] = value
      }
    }
  })

  // RC2 stale_snapshot honesty via the DEFAULT handler. When the upstream daily-snapshot cron did NOT
  // produce fresh close data, loadLatestLocalStorageSnapshot returns a >24h-old localStorage checkpoint,
  // isLocalStorageSnapshotStale fires, and generateDailyAnalyses returns a whole-run 'stale_snapshot' skip.
  // Post-RC2 the handler stamps that as a FAILURE marker (markCronOutcome produced:false) — the run cannot
  // produce today's analysis. FAIL-ON-OLD: pre-RC2 stale_snapshot went through writeCronSkippedMarker, a
  // SUCCESS marker that never called markCronOutcome (and, with no prior marker, invented lastSuccessAt=now).
  // So the produced:false + call-count assertions can only pass on the new wiring.
  it('records a FAILED marker (produced:false) + HTTP 500 on default fixed close_price_not_today and returns stale_snapshot skip summary in explicit AI mode', async () => {
    const localDataDir = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), 'daily-analysis-close-stale-')
    )
    const savedEnv = {
      BLOB_READ_WRITE_TOKEN: process.env.BLOB_READ_WRITE_TOKEN,
      CRON_SECRET: process.env.CRON_SECRET,
      STORAGE_PRIMARY_SNAPSHOT_PORTFOLIO_STATE:
        process.env.STORAGE_PRIMARY_SNAPSHOT_PORTFOLIO_STATE,
      PD_STORAGE_LOCAL_ONLY: process.env.PD_STORAGE_LOCAL_ONLY,
      STORAGE_LOCAL_DATA_DIR: process.env.STORAGE_LOCAL_DATA_DIR,
    }
    process.env.BLOB_READ_WRITE_TOKEN = 'rc2-test-blob-token'
    process.env.CRON_SECRET = HANDLER_CRON_SECRET
    process.env.STORAGE_PRIMARY_SNAPSHOT_PORTFOLIO_STATE = 'vercel'
    process.env.PD_STORAGE_LOCAL_ONLY = '1'
    process.env.STORAGE_LOCAL_DATA_DIR = localDataDir

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(RUN_AT_1430_TPE)

    markCronOutcomeMock.mockClear()
    loadActivePortfolioIdsHandlerMock.mockReset()
    loadActivePortfolioIdsHandlerMock.mockResolvedValue(['me'])

    const staleUploadedAt = new Date(RUN_AT_1430_TPE.getTime() - 25 * 60 * 60 * 1000).toISOString()

    try {
      // 1. Default handler (mode: 'fixed') does not read daily-snapshot; stale close price
      // (only 2026-06-04 on disk while today is 2026-06-05) is the equivalent failure path
      // and must return HTTP 500 + markCronOutcome({ produced: false }).
      const { LEGACY_HOLDINGS_KEY, portfolioHoldingsStore } =
        await import('../../../api/_lib/brain-store.js')
      const { writeClosePrices } = await import('../../../api/_lib/close-price-store.js')
      await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, [
        { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
      ])
      await writeClosePrices('2026-06-04', {
        date: '2026-06-04',
        asOf: '2026-06-04T13:30:00+08:00',
        basis: 'shioaji-raw',
        prices: {
          2330: {
            close: 1000,
            previousClose: 990,
            ts: '2026-06-04T13:30:00+08:00',
            exchange: 'TSE',
          },
        },
        errors: [],
        meta: {
          source: 'shioaji',
          sourceUniverse: 'active',
          collector: 'fixture',
          collectedAt: '2026-06-04T14:00:00.000Z',
          universeCount: 1,
          trackedTotal: 1,
          skippedNonEquity: 0,
          noDataSkips: 0,
          noDataSkipCodes: [],
          diagnostics: 0,
          priceCount: 1,
          errorCount: 0,
          readOnly: { SHIOAJI_READONLY: 'true', SHIOAJI_ALLOW_ORDER: 'false' },
        },
      })
      const handler = (await import('../../../api/cron/generate-daily-analysis.js')).default
      const res = createResDouble()
      await handler(createAuthorizedHandlerRequest(), res)
      expect(res.statusCode).toBe(500)
      expect(res.body).toMatchObject({
        ok: false,
        processed: 1,
        skipped: 1,
        reasons: { close_price_not_today: 1 },
      })
      expect(markCronOutcomeMock).toHaveBeenCalledTimes(1)
      expect(markCronOutcomeMock).toHaveBeenCalledWith(
        'generate-daily-analysis',
        expect.objectContaining({ produced: false })
      )
      expect(markCronOutcomeMock).not.toHaveBeenCalledWith(
        'generate-daily-analysis',
        expect.objectContaining({ produced: true })
      )

      // 2. Explicit mode: 'ai' still returns the stale_snapshot whole-run skip when snapshot >24h old.
      const { generateDailyAnalyses } = await import('../../../api/cron/generate-daily-analysis.js')
      const summary = await generateDailyAnalyses({
        now: RUN_AT_1430_TPE,
        token: 'rc2-test-blob-token',
        mode: 'ai',
        isTradingDay: () => true,
        loadActivePortfolioIdsFn: async () => ['me'],
        loadHistory: async () => [],
        loadLatestSnapshot: async () => ({
          uploadedAt: staleUploadedAt,
          storage: createStorage(),
        }),
        generatePortfolio: vi.fn(),
        readLastSuccessImpl: async () => null,
        writeLastSuccessImpl: async () => undefined,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      })
      expect(summary).toMatchObject({
        processed: 0,
        skipped: 1,
        reasons: { stale_snapshot: 1 },
      })
    } finally {
      vi.useRealTimers()
      blobListMock.mockImplementation(BLOB_STORE_EMPTY_LIST)
      blobGetMock.mockImplementation(() => null)
      await fsPromises.rm(localDataDir, { recursive: true, force: true })
      for (const key of Object.keys(savedEnv)) {
        if (savedEnv[key] == null) delete process.env[key]
        else process.env[key] = savedEnv[key]
      }
    }
  })

  // RC2 normal-return all-failed honesty via the DEFAULT handler. The run completes normally (NOT a whole-run
  // skip, NOT an exception) but EVERY portfolio result is a hard failure, so the handler's ELSE branch
  // (resolveGenerateCronOutcome → markCronOutcome) must stamp produced:false while the HTTP status stays 200.
  // Lever: the DEFAULT handler runs the REAL generateDailyAnalysisForPortfolio, which returns
  // {status:'skipped', reason:'unsupported_portfolio_storage'} for any portfolio id !== OWNER ('me') as its
  // very first branch — fully offline, before any market-quote/AI fetch. Two non-owner ids ⇒ every result is
  // a HARD_SKIP_REASON, no current output ⇒ resolveGenerateCronOutcome → totalFailure → produced:false.
  // FAIL-ON-OLD: pre-RC2 the else branch called markCronOutcome({produced:true}) (advance-on-any-completion),
  // so produced:false here can only pass on the new resolveGenerateCronOutcome wiring.
  it('records a FAILED marker (produced:false) + HTTP 500 on a normal-return run where every portfolio hard-fails (else branch)', async () => {
    const savedEnv = {
      BLOB_READ_WRITE_TOKEN: process.env.BLOB_READ_WRITE_TOKEN,
      CRON_SECRET: process.env.CRON_SECRET,
      STORAGE_PRIMARY_SNAPSHOT_PORTFOLIO_STATE:
        process.env.STORAGE_PRIMARY_SNAPSHOT_PORTFOLIO_STATE,
    }
    process.env.BLOB_READ_WRITE_TOKEN = 'rc2-test-blob-token'
    process.env.CRON_SECRET = HANDLER_CRON_SECRET
    process.env.STORAGE_PRIMARY_SNAPSHOT_PORTFOLIO_STATE = 'vercel'

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(RUN_AT_1430_TPE)

    markCronOutcomeMock.mockClear()
    loadActivePortfolioIdsHandlerMock.mockReset()
    // Two NON-owner portfolios → the real per-portfolio fn hard-fails each with unsupported_portfolio_storage.
    loadActivePortfolioIdsHandlerMock.mockResolvedValue(['demoinsider', 'p-legacy-01'])

    // FRESH checkpoint (uploaded now) → the run gets PAST the stale-snapshot gate into the per-portfolio loop.
    const freshUploadedAt = RUN_AT_1430_TPE.toISOString()

    try {
      // Import BEFORE installing the snapshot impl (see the stale_snapshot test for why).
      const handler = (await import('../../../api/cron/generate-daily-analysis.js')).default

      blobListMock.mockImplementation(async (opts = {}) => {
        if (String(opts?.prefix ?? '').startsWith('snapshot/localStorage-checkpoint/')) {
          return {
            blobs: [
              {
                pathname: 'snapshot/localStorage-checkpoint/2026-06-05.json',
                uploadedAt: freshUploadedAt,
              },
            ],
          }
        }
        return { blobs: [] }
      })
      blobGetMock.mockImplementation(async (pathname) => {
        if (String(pathname).startsWith('snapshot/localStorage-checkpoint/')) {
          return { stream: new Response(JSON.stringify({ storage: createStorage() })).body }
        }
        return null
      })

      const req = createAuthorizedHandlerRequest()
      const res = createResDouble()

      await handler(req, res)

      // Normal completion (NOT the exception path), both portfolios hard-failed. This proves we hit the ELSE
      // branch (processed > 0, not a whole-run skip). RC2 parity: even though summary.failed === 0 (the failure
      // is a hard-skip, not a throw), the run produced no real analysis → HTTP 500 + ok:false.
      expect(res.statusCode).toBe(500)
      expect(res.body).toMatchObject({
        ok: false,
        processed: 2,
        failed: 0,
        reasons: { unsupported_portfolio_storage: 2 },
      })
      // Load-bearing: resolveGenerateCronOutcome({all hard-failure}) → markCronOutcome(produced:false).
      expect(markCronOutcomeMock).toHaveBeenCalledTimes(1)
      expect(markCronOutcomeMock).toHaveBeenCalledWith(
        'generate-daily-analysis',
        expect.objectContaining({ produced: false })
      )
      expect(markCronOutcomeMock).not.toHaveBeenCalledWith(
        'generate-daily-analysis',
        expect.objectContaining({ produced: true })
      )
    } finally {
      vi.useRealTimers()
      blobListMock.mockImplementation(BLOB_STORE_EMPTY_LIST)
      blobGetMock.mockImplementation(() => null)
      for (const key of Object.keys(savedEnv)) {
        if (savedEnv[key] == null) delete process.env[key]
        else process.env[key] = savedEnv[key]
      }
    }
  })
})

describe('loadMarketQuotesViaApi · 永豐 official-close rescue (ROOT-B cron/live parity)', () => {
  it('rescues an OTC code TWSE dropped from the 永豐 official close (was 「—」 in the report)', async () => {
    const { loadMarketQuotesViaApi } = await import('../../../api/cron/generate-daily-analysis.js')
    const fetchImpl = vi.fn(async (url) => {
      const u = String(url)
      if (u.includes('/api/close-price')) {
        // 永豐 official close has the OTC code TWSE missed (close + previousClose).
        return {
          ok: true,
          json: async () => ({
            prices: { 6488: { close: 500, previousClose: 490 } },
            asOf: '2026-06-19',
          }),
        }
      }
      // /api/twse: 2330 quoted, 6488 (上櫃) dropped by TWSE mis.
      return {
        ok: true,
        json: async () => ({
          msgArray: [{ c: '2330', z: '1000', y: '990', d: '20260619', n: '台積電' }],
        }),
      }
    })

    const { quotes, marketDate } = await loadMarketQuotesViaApi(['2330', '6488'], {
      origin: 'http://127.0.0.1:3002',
      fetchImpl,
    })

    expect(marketDate).toBe('20260619')
    expect(quotes['2330']).toMatchObject({ price: 1000 }) // TWSE quote stands
    // 6488 was missing from TWSE → rescued from 永豐 (real price, not 「—」)
    expect(quotes['6488']).toMatchObject({ price: 500, officialClose: true, officialRescue: true })
    // close-price endpoint was actually queried
    expect(fetchImpl.mock.calls.some(([u]) => String(u).includes('/api/close-price'))).toBe(true)
  })

  it('is a no-op (TWSE quotes stand) when the 永豐 snapshot is stale/missing', async () => {
    const { loadMarketQuotesViaApi } = await import('../../../api/cron/generate-daily-analysis.js')
    const fetchImpl = vi.fn(async (url) => {
      const u = String(url)
      if (u.includes('/api/close-price')) {
        // asOf does NOT match the TWSE marketDate → same-trading-day guard skips it.
        return {
          ok: true,
          json: async () => ({
            prices: { 6488: { close: 9, previousClose: 8 } },
            asOf: '2026-06-18',
          }),
        }
      }
      return {
        ok: true,
        json: async () => ({ msgArray: [{ c: '2330', z: '1000', y: '990', d: '20260619' }] }),
      }
    })

    const { quotes } = await loadMarketQuotesViaApi(['2330', '6488'], {
      origin: 'http://127.0.0.1:3002',
      fetchImpl,
    })
    expect(quotes['2330']).toMatchObject({ price: 1000 })
    expect(quotes['6488']).toBeUndefined() // not rescued: prior-day 永豐 ≠ today's TWSE date
  })

  it('does not throw when the 永豐 endpoint fails (best-effort overlay)', async () => {
    const { loadMarketQuotesViaApi } = await import('../../../api/cron/generate-daily-analysis.js')
    const fetchImpl = vi.fn(async (url) => {
      if (String(url).includes('/api/close-price')) throw new Error('close-price down')
      return {
        ok: true,
        json: async () => ({ msgArray: [{ c: '2330', z: '1000', y: '990', d: '20260619' }] }),
      }
    })
    const { quotes } = await loadMarketQuotesViaApi(['2330'], {
      origin: 'http://127.0.0.1:3002',
      fetchImpl,
    })
    expect(quotes['2330']).toMatchObject({ price: 1000 }) // TWSE stands, no throw
  })
})

describe('loadMarketQuotesViaApi · total-TWSE-outage 永豐 fallback + timeout (ROOT-B, Codex #601)', () => {
  it('rescues the whole portfolio from 永豐 when TWSE returns nothing AND 永豐 is current (not fallback)', async () => {
    const { loadMarketQuotesViaApi } = await import('../../../api/cron/generate-daily-analysis.js')
    const fetchImpl = vi.fn(async (url) => {
      const u = String(url)
      if (u.includes('/api/close-price')) {
        return {
          ok: true,
          json: async () => ({
            prices: {
              2330: { close: 1000, previousClose: 990 },
              6488: { close: 500, previousClose: 490 },
            },
            asOf: '2026-06-19',
            isFallback: false,
          }),
        }
      }
      return { ok: true, json: async () => ({ msgArray: [] }) } // TWSE total outage → no quotes, no marketDate
    })
    const { quotes, marketDate } = await loadMarketQuotesViaApi(['2330', '6488'], {
      origin: 'http://127.0.0.1:3002',
      fetchImpl,
    })
    expect(marketDate).toBe('2026-06-19') // adopted 永豐's date so the report has an as-of
    expect(quotes['2330']).toMatchObject({ price: 1000, officialRescue: true })
    expect(quotes['6488']).toMatchObject({ price: 500, officialRescue: true })
  })

  it('does NOT use a walked-back 永豐 snapshot on total TWSE outage (no stale prior-day report)', async () => {
    const { loadMarketQuotesViaApi } = await import('../../../api/cron/generate-daily-analysis.js')
    const fetchImpl = vi.fn(async (url) => {
      if (String(url).includes('/api/close-price')) {
        return {
          ok: true,
          json: async () => ({
            prices: { 2330: { close: 1, previousClose: 1 } },
            asOf: '2026-06-18',
            isFallback: true,
          }),
        }
      }
      return { ok: true, json: async () => ({ msgArray: [] }) }
    })
    const { quotes, marketDate } = await loadMarketQuotesViaApi(['2330'], {
      origin: 'http://127.0.0.1:3002',
      fetchImpl,
    })
    expect(marketDate).toBeNull() // no current data anywhere → honest empty, cron skips with no_price_data
    expect(quotes['2330']).toBeUndefined()
  })

  it('passes an abort signal to the 永豐 fetch (bounded, cannot hang the cron)', async () => {
    const { loadMarketQuotesViaApi } = await import('../../../api/cron/generate-daily-analysis.js')
    let closePriceInit = null
    const fetchImpl = vi.fn(async (url, init) => {
      if (String(url).includes('/api/close-price')) {
        closePriceInit = init
        return { ok: true, json: async () => ({ prices: {}, asOf: '2026-06-19' }) }
      }
      return {
        ok: true,
        json: async () => ({ msgArray: [{ c: '2330', z: '1000', y: '990', d: '20260619' }] }),
      }
    })
    await loadMarketQuotesViaApi(['2330'], { origin: 'http://127.0.0.1:3002', fetchImpl })
    expect(closePriceInit?.signal).toBeInstanceOf(AbortSignal)
  })
})

// ── RC2: freshness-marker honesty ────────────────────────────────────────────────────────────────────
// summary.generated/retried COUNT AI-failed "diagnostic-only" reports (generatePortfolio returns
// status:'generated' with analysisStatus:'failed' + _diagnosticOnly even when every /api/analyze threw).
// Pre-RC2 `generated>0` advanced the marker → a total AI outage stamped stale-green. resolveGenerateCronOutcome
// classifies from the per-portfolio results so diagnostic-only + no_price_data count as failure, not output.
describe('RC2 resolveGenerateCronOutcome (freshness predicate)', () => {
  it('marks FAILURE when every report is diagnostic-only (analysisStatus:failed)', async () => {
    const { resolveGenerateCronOutcome } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const outcome = resolveGenerateCronOutcome({
      processed: 2,
      results: [
        { status: 'generated', reason: 'failed', analysisStatus: 'failed' },
        { status: 'retried', reason: 'failed', analysisStatus: 'failed' },
      ],
    })
    expect(outcome.produced).toBe(false)
    expect(outcome.error).toBeInstanceOf(Error)
  })

  it('advances when at least one report is real (analysisStatus succeeded)', async () => {
    const { resolveGenerateCronOutcome } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const outcome = resolveGenerateCronOutcome({
      processed: 1,
      results: [{ status: 'generated', reason: 'succeeded', analysisStatus: 'succeeded' }],
    })
    expect(outcome).toMatchObject({ produced: true, error: null })
  })

  it('advances when a report is partial (some targets analysed = real output)', async () => {
    const { resolveGenerateCronOutcome } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const outcome = resolveGenerateCronOutcome({
      processed: 1,
      results: [{ status: 'generated', reason: 'partial', analysisStatus: 'partial' }],
    })
    expect(outcome.produced).toBe(true)
  })

  it('advances on a mix of one real report + one diagnostic-only failure', async () => {
    const { resolveGenerateCronOutcome } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const outcome = resolveGenerateCronOutcome({
      processed: 2,
      results: [
        { status: 'generated', reason: 'succeeded', analysisStatus: 'succeeded' },
        { status: 'generated', reason: 'failed', analysisStatus: 'failed' },
      ],
    })
    expect(outcome.produced).toBe(true)
  })

  it('marks FAILURE when every report is pending (AI 200 with empty insight — N1)', async () => {
    // inferAnalysisStatus returns 'pending' when the AI call had no error but produced no insight (soft
    // rate-limit / degraded / empty 200). Stored as status:'generated' WITHOUT _diagnosticOnly — a blacklist
    // `!== 'failed'` would stamp green over zero real analysis. Whitelist (succeeded/partial) closes this.
    const { resolveGenerateCronOutcome } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const outcome = resolveGenerateCronOutcome({
      processed: 2,
      results: [
        { status: 'generated', reason: 'pending', analysisStatus: 'pending' },
        { status: 'retried', reason: 'pending', analysisStatus: 'pending' },
      ],
    })
    expect(outcome.produced).toBe(false)
    expect(outcome.error).toBeInstanceOf(Error)
  })

  it('marks FAILURE when every portfolio skipped with no_price_data (real data outage)', async () => {
    const { resolveGenerateCronOutcome } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const outcome = resolveGenerateCronOutcome({
      processed: 2,
      results: [
        { status: 'skipped', reason: 'no_price_data' },
        { status: 'skipped', reason: 'no_price_data' },
      ],
    })
    expect(outcome.produced).toBe(false)
  })

  it('returns null (leave marker) when every portfolio is a pure no_holdings no-op', async () => {
    // no_holdings is a legit empty portfolio. Advancing would mask a snapshot-truncation stale-green; a fresh
    // failure would false-alarm. Third state = leave the marker (handler must NOT call markCronOutcome).
    const { resolveGenerateCronOutcome } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const outcome = resolveGenerateCronOutcome({
      processed: 2,
      results: [
        { status: 'skipped', reason: 'no_holdings' },
        { status: 'skipped', reason: 'no_holdings' },
      ],
    })
    expect(outcome).toBeNull()
  })

  it('marks FAILURE when every portfolio skipped with retry_exhausted (no usable report)', async () => {
    const { resolveGenerateCronOutcome } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const outcome = resolveGenerateCronOutcome({
      processed: 1,
      results: [{ status: 'skipped', reason: 'retry_exhausted' }],
    })
    expect(outcome.produced).toBe(false)
  })

  it('marks FAILURE when every portfolio is unsupported_portfolio_storage (fail-closed)', async () => {
    const { resolveGenerateCronOutcome } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const outcome = resolveGenerateCronOutcome({
      processed: 1,
      results: [{ status: 'skipped', reason: 'unsupported_portfolio_storage' }],
    })
    expect(outcome.produced).toBe(false)
  })

  it('marks FAILURE when a report has an unknown/unexpected analysisStatus (not whitelisted)', async () => {
    const { resolveGenerateCronOutcome } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const outcome = resolveGenerateCronOutcome({
      processed: 1,
      results: [{ status: 'generated', reason: 'weird', analysisStatus: 'weird_unknown' }],
    })
    expect(outcome.produced).toBe(false)
  })

  it('advances when every report already exists (already_generated = current output)', async () => {
    const { resolveGenerateCronOutcome } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const outcome = resolveGenerateCronOutcome({
      processed: 1,
      results: [{ status: 'skipped', reason: 'already_generated' }],
    })
    expect(outcome.produced).toBe(true)
  })

  it('advances on a mix of already_generated + a no_holdings no-op (not a total failure)', async () => {
    const { resolveGenerateCronOutcome } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const outcome = resolveGenerateCronOutcome({
      processed: 2,
      results: [
        { status: 'skipped', reason: 'already_generated' },
        { status: 'skipped', reason: 'no_holdings' },
      ],
    })
    expect(outcome.produced).toBe(true)
  })

  it('marks FAILURE on a mix of no_holdings + a hard failure (no real output)', async () => {
    const { resolveGenerateCronOutcome } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const outcome = resolveGenerateCronOutcome({
      processed: 2,
      results: [
        { status: 'skipped', reason: 'no_holdings' },
        { status: 'skipped', reason: 'no_price_data' },
      ],
    })
    expect(outcome.produced).toBe(false)
  })

  it('marks FAILURE when every portfolio threw (status:failed)', async () => {
    const { resolveGenerateCronOutcome } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const outcome = resolveGenerateCronOutcome({
      processed: 1,
      results: [{ status: 'failed', reason: 'exception' }],
    })
    expect(outcome.produced).toBe(false)
  })
})

describe('daily-holdings-corrupt/local-production', () => {
  it.each(['{bad', 'null'])(
    'default handler consumes local %s holdings.json, preserves previous success via real marker logic, and creates no daily output',
    async (raw) => {
      const root = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'daily-prefix-contract-'))
      const savedEnv = { ...process.env }
      const { readLastSuccess, writeLastSuccess } =
        await import('../../../api/_lib/last-success-store.js')
      const actualCron = await vi.importActual('../../../src/lib/cronLastSuccess.js')
      const previousSuccess = '2026-06-12T06:30:00.000Z'
      let marker = {
        job: 'generate-daily-analysis',
        lastSuccessAt: previousSuccess,
        lastAttemptStatus: 'succeeded',
      }
      readLastSuccess.mockImplementation(async () => marker)
      writeLastSuccess.mockImplementation(async (_job, _ignored, payload) => {
        marker = payload
      })
      markCronOutcomeMock.mockImplementation(actualCron.markCronOutcome)
      loadActivePortfolioIdsHandlerMock.mockReset().mockResolvedValue(['me'])
      process.env.BLOB_READ_WRITE_TOKEN = 'fixture'
      process.env.CRON_SECRET = HANDLER_CRON_SECRET
      process.env.PD_STORAGE_LOCAL_ONLY = '1'
      process.env.STORAGE_LOCAL_DATA_DIR = root
      await fsPromises.writeFile(path.join(root, 'holdings.json'), raw, 'utf8')
      const { writeClosePrices } = await import('../../../api/_lib/close-price-store.js')
      await writeClosePrices('2026-06-15', {
        date: '2026-06-15',
        asOf: '2026-06-15T13:30:00+08:00',
        basis: 'shioaji-raw',
        prices: {
          2330: {
            close: 1000,
            previousClose: 990,
            ts: '2026-06-15T13:30:00+08:00',
            exchange: 'TSE',
          },
        },
        errors: [],
        meta: {
          source: 'shioaji',
          sourceUniverse: 'active',
          collector: 'fixture',
          collectedAt: '2026-06-15T14:00:00.000Z',
          universeCount: 1,
          trackedTotal: 1,
          skippedNonEquity: 0,
          noDataSkips: 0,
          noDataSkipCodes: [],
          diagnostics: 0,
          priceCount: 1,
          errorCount: 0,
          readOnly: { SHIOAJI_READONLY: 'true', SHIOAJI_ALLOW_ORDER: 'false' },
        },
      })
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(RUN_AT_2026_06_15_1430_TPE)
      const logger = vi.spyOn(console, 'error').mockImplementation(() => {})
      const network = vi
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(new Error('unexpected AI/save network'))
      const blobs = await import('../../../api/_lib/vercel-blob-store.js')
      const save = vi
        .spyOn(blobs, 'blobPut')
        .mockRejectedValue(new Error('unexpected daily artifact save'))
      try {
        const handler = (await import('../../../api/cron/generate-daily-analysis.js')).default
        const res = createHandlerResponse()
        await handler(createAuthorizedHandlerRequest(), res)
        expect(res.statusCode).toBe(500)
        expect(res.body).toEqual({ error: expect.stringMatching(/corrupt|null/i) })
        const walkbackLog = logger.mock.calls.find(
          (call) => call[1]?.errorCode === 'SNAPSHOT_READ_ERROR'
        )
        expect(walkbackLog?.[1]).toMatchObject({
          failedDate: '2026-06-15',
          cause: { code: 'LOCAL_CORRUPT' },
        })
        if (raw === 'null') expect(walkbackLog[1].cause.cause.code).toBe('STORED_NULL_PAYLOAD')
        else expect(walkbackLog[1].cause.cause).toBeInstanceOf(SyntaxError)
        expect(marker).toMatchObject({
          lastSuccessAt: previousSuccess,
          lastAttemptStatus: 'failed',
        })
        const { readRecentAnalysisHistory } = await import('../../../api/_lib/analysis-history.js')
        expect(await readRecentAnalysisHistory()).toEqual([])
        expect(network).not.toHaveBeenCalled()
        expect(save).not.toHaveBeenCalled()
      } finally {
        network.mockRestore()
        save.mockRestore()
        logger.mockRestore()
        vi.useRealTimers()
        markCronOutcomeMock.mockReset().mockResolvedValue(undefined)
        readLastSuccess.mockImplementation(async () => null)
        writeLastSuccess.mockImplementation(async () => undefined)
        process.env = savedEnv
        await fsPromises.rm(root, { recursive: true, force: true })
      }
    }
  )

  it('PD-96 B7: ranks cost-only holding above smaller priced holdings without printing cost as 市值', async () => {
    const { generateDailyAnalysisForPortfolio } =
      await import('../../../api/cron/generate-daily-analysis.js')
    const requestAnalyze = vi.fn(async () => ({ rawText: createAiText(), mode: 'non-stream' }))
    const saveReport = vi.fn()
    // 8 holdings in holdings-v2 so buildHoldingPrompt (maxChars=2200, maxEntries=5) must rank and drop.
    // 2330 has NO market value and NO price, only cost='1,080' * qty=1000 = 1,080,000 -> MUST survive!
    // 2454 has NO value, NO price, NO cost -> all three missing -> MUST be dropped last!
    const holdings = [
      { code: '2454', name: '聯發科', type: '股票', qty: 10, cost: '—', price: '—', value: '—' },
      { code: '2317', name: '鴻海', type: '股票', qty: 100, cost: 100, price: 110, value: 11000 },
      { code: 'T001', name: '測試甲', type: '股票', qty: 100, cost: 200, price: 210, value: 21000 },
      { code: 'T002', name: '測試乙', type: '股票', qty: 100, cost: 180, price: 190, value: 19000 },
      { code: 'T003', name: '測試丙', type: '股票', qty: 100, cost: 160, price: 170, value: 17000 },
      { code: 'T004', name: '測試丁', type: '股票', qty: 100, cost: 140, price: 150, value: 15000 },
      { code: 'T005', name: '測試戊', type: '股票', qty: 100, cost: 120, price: 130, value: 13000 },
      {
        code: '2330',
        name: '台積電',
        type: '股票',
        qty: 1000,
        cost: '1,080',
        price: null,
        value: '',
      },
    ]
    const dossiers = holdings.map((h) => ({
      code: h.code,
      name: h.name,
      stockMeta: { code: h.code, name: h.name, strategy: '成長', industry: '半導體' },
      meta: { code: h.code, name: h.name, strategy: '成長', industry: '半導體' },
      position: { qty: h.qty, cost: h.cost, price: h.price, value: h.value },
      thesis: {
        statement: `${h.name} 測試核心論點，長句測試用來確保 compact dossier 超過字數預算`,
        direction: 'long',
        conviction: 'high',
      },
      fundamentals: { revenueMonth: '2026/05', revenueYoY: 12.5, eps: 5.5, grossMargin: 45 },
      targets: [],
      events: [
        {
          id: `e-${h.code}-1`,
          date: '2026/06/10',
          title: `${h.name} 法說會追蹤事件`,
          status: 'pending',
        },
        {
          id: `e-${h.code}-2`,
          date: '2026/06/15',
          title: `${h.name} 月營收公告觀察`,
          status: 'pending',
        },
      ],
      brainContext: {
        matchedRules: [{ text: `${h.name} 紀律檢核條目一` }, { text: `${h.name} 紀律檢核條目二` }],
      },
      finmind: {
        institutional: [{ date: '2026-06-05', foreign: 100 }],
        valuation: [{ date: '2026-06-05', per: 20 }],
        margin: [{ date: '2026-06-05', marginBalance: 1000 }],
        shareholding: [{ date: '2026-06-05', foreignShareRatio: 60 }],
      },
      freshness: { fundamentals: 'fresh', targets: 'fresh', events: 'fresh', research: 'fresh' },
    }))
    const storage = createStorage({
      'pf-me-holdings-v2': holdings,
      'pf-me-holding-dossiers-v1': dossiers,
    })

    await generateDailyAnalysisForPortfolio('me', {
      now: RUN_AT_1430_TPE,
      storage,
      history: [],
      loadMarketQuotes: vi.fn(async () => ({
        quotes: {
          2317: { price: 110, yesterday: 109, change: 1, changePct: 0.91 },
          T001: { price: 210, yesterday: 208, change: 2, changePct: 0.96 },
          T002: { price: 190, yesterday: 189, change: 1, changePct: 0.53 },
          T003: { price: 170, yesterday: 169, change: 1, changePct: 0.59 },
          T004: { price: 150, yesterday: 149, change: 1, changePct: 0.67 },
          T005: { price: 130, yesterday: 129, change: 1, changePct: 0.77 },
        },
        marketDate: '2026-06-05',
      })),
      loadMarketContext: vi.fn(async () => ''),
      requestAnalyze,
      saveReport,
      fetchDossierData: createFinMindDossierLoader(),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(requestAnalyze).toHaveBeenCalled()
    const userPrompt = String(requestAnalyze.mock.calls[0]?.[0]?.userPrompt || '')
    const holdingsMatch = userPrompt.match(/<portfolio_holdings>([\s\S]*?)<\/portfolio_holdings>/)
    expect(holdingsMatch).not.toBeNull()
    const holdingsSection = holdingsMatch?.[1] || ''
    // Independently count complete <holding>...</holding> blocks in <portfolio_holdings>
    const completeHoldingCodes = [
      ...holdingsSection.matchAll(/<holding code="([^"]+)"[\s\S]*?<\/holding>/g),
    ].map((match) => match[1])
    // 2330 ranked high by cost*qty=1,080,000 and kept in the holding dossier section
    expect(completeHoldingCodes).toContain('2330')
    expect(holdingsSection).toContain('<holding code="2330" name="台積電"')
    // 2454 (all 3 missing) is dropped and named inside the prompt budget omission line itself
    expect(completeHoldingCodes).not.toContain('2454')
    expect(holdingsSection).not.toContain('<holding code="2454" name="聯發科"')
    const budgetLine = holdingsSection
      .split('\n')
      .find((line) => line.startsWith('【prompt budget】'))
    expect(budgetLine).toBeDefined()
    const countMatch = budgetLine?.match(/已省略較小部位(\d+)檔，僅保留最大部位(\d+)檔/)
    expect(countMatch).not.toBeNull()
    const omittedCount = Number.parseInt(countMatch?.[1] || '', 10)
    const retainedCount = Number.parseInt(countMatch?.[2] || '', 10)
    expect(retainedCount).toBe(completeHoldingCodes.length)
    expect(omittedCount).toBe(holdings.length - completeHoldingCodes.length)
    expect(omittedCount).toBeGreaterThanOrEqual(3)
    expect(budgetLine).toContain('略過：')
    expect(budgetLine?.split('略過：')[1] || '').toContain('聯發科')
    // MUST NOT print cost*qty (1080000) as 市值 anywhere in the entire userPrompt
    expect(userPrompt).not.toContain('市值:1080000')
    expect(userPrompt).not.toContain('市值: 1080000')
  })
})
