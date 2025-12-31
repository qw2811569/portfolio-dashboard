import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'

import { _resetRetrySpacingForTest } from '../../api/_lib/retry-with-backoff.js'

// #1110 exact closed-day sentinel: empty success has no data field.
const t86NoData = { stat: '很抱歉，沒有符合條件的資料!', total: 0 }

const { list, get, recordSilentDropMock } = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  recordSilentDropMock: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../../api/_lib/vercel-blob-store.js', () => ({
  blobList: list,
  blobGet: get,
}))

vi.mock('../../api/_lib/silentDropLog.js', () => ({
  recordSilentDrop: recordSilentDropMock,
}))

function getInstitutionalFailures(dataset = 'twse-t86') {
  return recordSilentDropMock.mock.calls
    .map(([entry]) => entry)
    .filter((entry) => entry.dataset === dataset)
    .map(({ reason, status, endpoint }) => ({
      date: new URL(endpoint).searchParams.get('date'),
      reason,
      status,
    }))
    .sort((left, right) => left.date.localeCompare(right.date))
}

function getInstitutionalRequestDates(endpoint = '/rwd/zh/fund/T86') {
  return global.fetch.mock.calls
    .map(([input]) => String(input))
    .filter((url) => url.includes(endpoint))
    .map((url) => new URL(url).searchParams.get('date'))
}

function createMockResponse() {
  return {
    statusCode: 200,
    payload: null,
    headers: {},
    setHeader(key, value) {
      this.headers[key] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.payload = payload
      return payload
    },
    end() {},
  }
}

function createFinMindShareholdingRow(overrides = {}) {
  return {
    date: '2026-05-11',
    stock_name: '台積電',
    ForeignInvestmentShares: 18308634888,
    ForeignInvestmentRemainingShares: 7623889633,
    ForeignInvestmentSharesRatio: 70.6,
    ForeignInvestmentRemainRatio: 29.39,
    ForeignInvestmentUpperLimitRatio: 100,
    NumberOfSharesIssued: 25932524521,
    RecentlyDeclareDate: '2025-11-25',
    note: '',
    ...overrides,
  }
}

const cacheFiles = new Set()

// 這支測試以前把路徑寫死成 `process.cwd()/data/finmind-cache/`，於是被測的
// `api/finmind.js` 就在**真的 repo cache** 上寫：跑完全套之後 `data/finmind-cache/`
// 底下有 8 個 gitignored 檔被改寫（issue #1069）。因為是 ignored，
// `git status --porcelain` 看不到，CI 也不會叫。
// handler 本來就認 `FINMIND_CACHE_DIR`，把它指到 per-worker tmpdir 就好——
// 跟 `tests/api/finmind-day-cache-routing.test.js` 2026-06-01 那次同型。
//
// ⚠️ 直接沿用繼承值是危險的（Codex R69 實測）：`resolveStorageDataDir()`
// 對 `FINMIND_CACHE_DIR` 是**逐字回傳**，不會另外加子目錄。如果呼叫端（不只是
// `tests/setup.js`，任何外部環境）把這個變數指到一個**已經有內容**的目錄，
// 而這支測試又用固定規則（dataset/code/日期）算出檔名，剛好撞名的話：
// `writeFile()` 會覆寫掉那個原本的檔，`afterEach` 的 `rm()` 之後還會把它刪掉——
// 對測試自己完全無感（自己寫的、自己清的），對繼承來的目錄卻是真的資料被吃掉。
// 所以無論繼承到什麼，都在它底下再開一個**這個測試檔專屬**的子目錄，
// 保證不會跟任何已存在的內容撞名；同一支 handler 讀的是同一個 process.env 值，
// 兩邊路徑不會分家。跑完（`afterAll`）把 env 還原成進來時的值，不留給下一個檔。
const INHERITED_CACHE_DIR = process.env.FINMIND_CACHE_DIR
const ISOLATED_CACHE_DIR = path.join(
  INHERITED_CACHE_DIR || os.tmpdir(),
  `finmind-test-file-${process.pid}-${randomUUID().slice(0, 8)}`
)
process.env.FINMIND_CACHE_DIR = ISOLATED_CACHE_DIR

function getApiCachePath(dataset, code, { startDate = '', endDate = '' } = {}) {
  const safe = (value, fallback = 'na') =>
    String(value || '')
      .trim()
      .replace(/[^0-9A-Za-z._-]/g, '_') || fallback
  return path.join(
    ISOLATED_CACHE_DIR,
    `api-${safe(dataset)}-${safe(code)}-${safe(startDate)}-${safe(endDate)}.json`
  )
}

describe('api/finmind', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-02T07:00:00.000Z'))
    vi.restoreAllMocks()
    list.mockReset()
    get.mockReset()
    recordSilentDropMock.mockClear()
    process.env.BLOB_READ_WRITE_TOKEN = 'blob-token'
  })

  afterEach(async () => {
    vi.useRealTimers()
    // R4 (Codex R1 #4): unstub any env vars stubbed via vi.stubEnv so per-test
    // overrides (FINMIND_RATE_LIMIT_COOLDOWN_MS, etc.) don't leak into later
    // tests that re-import the governor module.
    vi.unstubAllEnvs()
    global.fetch = originalFetch
    _resetRetrySpacingForTest()
    delete process.env.BLOB_READ_WRITE_TOKEN
    delete process.env.VITE_SHAREHOLDING_SOURCE
    await Promise.all([...cacheFiles].map((filePath) => rm(filePath, { force: true })))
    cacheFiles.clear()
  })

  afterAll(async () => {
    // 這支檔案自己開的專屬子目錄，跑完整個刪掉，不留垃圾。
    await rm(ISOLATED_CACHE_DIR, { recursive: true, force: true })
    // env 還原成進來時的值（可能是 undefined），不留給同一 worker 之後跑的檔案。
    if (INHERITED_CACHE_DIR === undefined) {
      delete process.env.FINMIND_CACHE_DIR
    } else {
      process.env.FINMIND_CACHE_DIR = INHERITED_CACHE_DIR
    }
  })

  it('returns degraded payload instead of 500 when FinMind rate limits', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 402,
      text: async () =>
        '{"msg":"Requests reach the upper limit. https://finmindtrade.com/","status":402}',
    })
    list.mockResolvedValue({ blobs: [], cursor: null })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: { dataset: 'balanceSheet', code: '2308', start_date: '2024-04-02' },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      success: true,
      degraded: true,
      source: 'finmind-degraded',
      dataset: 'balanceSheet',
      code: '2308',
      count: 0,
      data: [],
      degradedMeta: {
        reason: 'quota-exceeded',
        hasFallbackSnapshot: false,
      },
    })
  })

  it('normalizes balanceSheet PascalCase statement rows to camelCase aliases', async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        status: 200,
        msg: 'success',
        data: [
          { date: '2026-03-31', type: 'TotalAssets', value: 8660949685000 },
          { date: '2026-03-31', type: 'Liabilities', value: 2728560764000 },
          { date: '2026-03-31', type: 'Equity', value: 5932388921000 },
          { date: '2026-03-31', type: 'Liabilities_per', value: 31.5 },
          { date: '2026-03-31', type: 'Equity_per', value: 68.5 },
        ],
      }),
    }))

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')
    const req = {
      method: 'GET',
      query: { dataset: 'balanceSheet', code: '8227', start_date: '2026-01-01' },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.data[0]).toMatchObject({
      date: '2026-03-31',
      quarter: '2026Q1',
      TotalAssets: 8660949685000,
      totalAssets: 8660949685000,
      totalLiabilities: 2728560764000,
      shareholderEquity: 5932388921000,
      debtRatio: 31.5,
      equityRatio: 68.5,
    })
  })

  it('normalizes cashFlow long-name statement rows to camelCase aliases', async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        status: 200,
        msg: 'success',
        data: [
          {
            date: '2026-03-31',
            type: 'NetCashInflowFromOperatingActivities',
            value: 698976265000,
          },
          { date: '2026-03-31', type: 'CashProvidedByInvestingActivities', value: -356853756000 },
          {
            date: '2026-03-31',
            type: 'CashFlowsProvidedFromFinancingActivities',
            value: -119910612000,
          },
        ],
      }),
    }))

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')
    const req = {
      method: 'GET',
      query: { dataset: 'cashFlow', code: '8227', start_date: '2026-01-01' },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.data[0]).toMatchObject({
      date: '2026-03-31',
      quarter: '2026Q1',
      NetCashInflowFromOperatingActivities: 698976265000,
      operatingCF: 698976265000,
      investingCF: -356853756000,
      financingCF: -119910612000,
    })
  })

  it('skips null statement values while preserving legitimate zero values', async () => {
    global.fetch = vi.fn(async (input) => {
      const dataset = new URL(String(input)).searchParams.get('dataset')
      if (dataset === 'TaiwanStockFinancialStatements') {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: [
              { date: '2026-03-31', type: 'EPS', value: null },
              { date: '2026-03-31', type: 'Revenue', value: 0 },
              { date: '2026-03-31', type: 'OperatingIncome', value: '0' },
            ],
          }),
        }
      }
      if (dataset === 'TaiwanStockMonthRevenue') {
        return {
          ok: true,
          json: async () => ({ status: 200, msg: 'success', data: [] }),
        }
      }
      throw new Error(`unexpected dataset ${dataset}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')
    const req = {
      method: 'GET',
      query: { dataset: 'financials', code: 'NULL0', start_date: '2026-01-01' },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.data).toHaveLength(1)
    expect(res.payload.data[0]).not.toHaveProperty('EPS')
    expect(res.payload.data[0]).not.toHaveProperty('reportedEPS')
    expect(res.payload.data[0]).toMatchObject({
      Revenue: 0,
      reportedRevenue: 0,
      OperatingIncome: 0,
      reportedOperatingIncome: 0,
    })
  })

  it('drops a statement date entirely when every value is null (no fabricated all-zero row)', async () => {
    // Qwen QA completeness: a date whose rows are ALL null must not appear in the pivot output as a
    // fabricated { Revenue:0, EPS:0, ... } row. The null-skip runs before byDate allocation, so the
    // date never materializes — a valid date on the same feed must still survive.
    global.fetch = vi.fn(async (input) => {
      const dataset = new URL(String(input)).searchParams.get('dataset')
      if (dataset === 'TaiwanStockFinancialStatements') {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: [
              { date: '2026-03-31', type: 'EPS', value: null },
              { date: '2026-03-31', type: 'Revenue', value: null },
              { date: '2026-03-31', type: 'OperatingIncome', value: null },
              { date: '2026-06-30', type: 'EPS', value: 2.5 },
              { date: '2026-06-30', type: 'Revenue', value: 1000 },
            ],
          }),
        }
      }
      if (dataset === 'TaiwanStockMonthRevenue') {
        return { ok: true, json: async () => ({ status: 200, msg: 'success', data: [] }) }
      }
      throw new Error(`unexpected dataset ${dataset}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')
    const req = {
      method: 'GET',
      query: { dataset: 'financials', code: 'ALLNULL', start_date: '2026-01-01' },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    const dates = res.payload.data.map((row) => row.date)
    expect(dates).not.toContain('2026-03-31')
    expect(dates).toContain('2026-06-30')
  })

  it('rejects non-scalar dividend values while preserving real zero and numeric strings', async () => {
    global.fetch = vi.fn(async (input) => {
      const dataset = new URL(String(input)).searchParams.get('dataset')
      expect(dataset).toBe('TaiwanStockDividend')
      return {
        ok: true,
        json: async () => ({
          status: 200,
          msg: 'success',
          data: [
            {
              // one leg reported, one leg missing → sum the reported leg (the missing distribution
              // type is a genuine 0 on a real payout), NOT null.
              date: '2026-06-04',
              year: 2025,
              StockEarningsDistribution: 5,
            },
            {
              date: '2026-06-03',
              year: 2025,
              CashEarningsDistribution: true,
              StockEarningsDistribution: [5],
            },
            {
              date: '2026-06-02',
              year: 2024,
              CashEarningsDistribution: 0,
              StockEarningsDistribution: '0',
            },
            {
              date: '2026-06-01',
              year: 2023,
              CashEarningsDistribution: '3.5',
              StockEarningsDistribution: '0.2',
            },
          ],
        }),
      }
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')
    const req = {
      method: 'GET',
      query: { dataset: 'dividend', code: 'DIVNULL', start_date: '2025-01-01' },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.data).toEqual([
      expect.objectContaining({
        date: '2026-06-04',
        cashDividend: null,
        stockDividend: 5,
        // one leg reported → sum the present leg, not null.
        totalDividend: 5,
      }),
      expect.objectContaining({
        date: '2026-06-03',
        cashDividend: null,
        stockDividend: null,
        // both legs unreported → the whole dividend is unknown, NOT a fabricated 0.
        totalDividend: null,
      }),
      expect.objectContaining({
        date: '2026-06-02',
        cashDividend: 0,
        stockDividend: 0,
        totalDividend: 0,
      }),
      expect.objectContaining({
        date: '2026-06-01',
        cashDividend: 3.5,
        stockDividend: 0.2,
        totalDividend: 3.7,
      }),
    ])
  })

  it('transforms adjustedPrice rows with the same close-bearing shape as price', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = new URL(String(input))
      expect(url.searchParams.get('dataset')).toBe('TaiwanStockPriceAdj')
      return {
        ok: true,
        json: async () => ({
          status: 200,
          msg: 'success',
          data: [
            {
              date: '2020-04-06',
              stock_id: '2330',
              Trading_Volume: 45678900,
              Trading_money: 1234567890,
              open: 244.560535,
              max: 246.782358,
              min: 243.671806,
              close: 245.004698,
              spread: -1.333094,
              Trading_turnover: 12345,
            },
          ],
        }),
      }
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')
    const req = {
      method: 'GET',
      query: { dataset: 'adjustedPrice', code: '2330', start_date: '2020-04-02' },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      success: true,
      dataset: 'adjustedPrice',
      code: '2330',
      count: 1,
      source: 'finmind',
      data: [
        {
          date: '2020-04-06',
          code: '2330',
          open: 244.560535,
          high: 246.782358,
          low: 243.671806,
          close: 245.004698,
          spread: -1.333094,
          volume: 45678900,
        },
      ],
    })
  })

  // Charter data-source R3 (2026-05-24): per-dataset cooldown scope.
  // Pre-R3 a single 402 hit on (e.g.) `news` would lock ALL FinMind calls for
  // the cooldown window via global `finmindRateLimitedUntil`. Production VM
  // audit (`.tmp/2026-05-24-data-source-quota-charter/audit.md` Section E)
  // measured 59 cached drops per real 402 — the blast radius was the dominant
  // cause of perceived 資料缺失.
  //
  // R3 splits cooldown per dataset key. The repeated SAME-dataset call still
  // short-circuits (preserves the original cache intent), but DIFFERENT-
  // dataset calls now proceed.
  it('short-circuits SAME-dataset repeated calls during the rate limit cooldown window', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 402,
      text: async () =>
        '{"msg":"Requests reach the upper limit. https://finmindtrade.com/","status":402}',
    })
    list.mockResolvedValue({ blobs: [], cursor: null })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    // Both calls use the SAME dataset key (`news`) — second should hit cache.
    const firstReq = {
      method: 'GET',
      query: { dataset: 'news', code: '1717', start_date: '2026-03-19' },
    }
    const firstRes = createMockResponse()
    await handler(firstReq, firstRes)

    const secondReq = {
      method: 'GET',
      query: { dataset: 'news', code: '2308', start_date: '2024-04-02' },
    }
    const secondRes = createMockResponse()
    await handler(secondReq, secondRes)

    // Only the first call hit upstream; second short-circuits per-dataset cache.
    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(secondRes.statusCode).toBe(200)
    expect(secondRes.payload).toMatchObject({
      degraded: true,
      degradedMeta: { reason: 'quota-exceeded' },
      count: 0,
      data: [],
    })
  })

  // R3 sibling test — confirms the per-dataset SCOPE is real, not just
  // shorter cooldown. A 402 on `news` MUST NOT lock `balanceSheet`.
  it('R3: per-dataset cooldown — 402 on dataset A does NOT lock dataset B', async () => {
    let callIndex = 0
    global.fetch = vi.fn().mockImplementation(async () => {
      callIndex += 1
      if (callIndex === 1) {
        // First call (news): 402 / upper limit
        return {
          ok: false,
          status: 402,
          text: async () =>
            '{"msg":"Requests reach the upper limit. https://finmindtrade.com/","status":402}',
        }
      }
      // Second call (balanceSheet): success
      return {
        ok: true,
        text: async () => '{"status":200,"msg":"success","data":[]}',
        json: async () => ({ status: 200, msg: 'success', data: [] }),
      }
    })
    list.mockResolvedValue({ blobs: [], cursor: null })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const newsReq = {
      method: 'GET',
      query: { dataset: 'news', code: '1717', start_date: '2026-03-19' },
    }
    const newsRes = createMockResponse()
    await handler(newsReq, newsRes)
    // news locked

    const bsReq = {
      method: 'GET',
      query: { dataset: 'balanceSheet', code: '2308', start_date: '2024-04-02' },
    }
    const bsRes = createMockResponse()
    await handler(bsReq, bsRes)

    // balanceSheet hit upstream (NOT blocked by news cooldown)
    expect(global.fetch).toHaveBeenCalledTimes(2)
    expect(bsRes.payload).not.toMatchObject({ degradedMeta: { reason: 'quota-exceeded' } })
  })

  it('honors cache_ok=1 with a fresh server-side transformed cache hit', async () => {
    // Wave 6.4a R7 (Codex 2026-05-18): use a strictly past range relative
    // to the faked system time (2026-04-02) so the new publish-window guard
    // (`effectiveEndDate >= todayTpe`) doesn't bypass legacy cache.
    // Previously this test used start_date=2099-01-01 + no end_date which
    // R7 resolves to a today-ending effective range → cache bypassed.
    const cachePath = getApiCachePath('institutional', 'ZZ99', {
      startDate: '2026-03-20',
      endDate: '2026-03-31',
    })
    cacheFiles.add(cachePath)
    await mkdir(path.dirname(cachePath), { recursive: true })
    await writeFile(
      cachePath,
      JSON.stringify({
        ts: Date.now(),
        payload: {
          success: true,
          dataset: 'institutional',
          code: 'ZZ99',
          startDate: '2026-03-20',
          endDate: '2026-03-31',
          count: 1,
          data: [{ date: '2026-03-25', foreign: 120 }],
          source: 'finmind',
          fetchedAt: '2026-04-02T07:00:00.000Z',
          provenance: {
            source: 'finmind',
            fetchedAt: '2026-04-02T07:00:00.000Z',
            freshness: 'live',
            preliminary: false,
            fallbackReason: null,
          },
        },
      }),
      'utf8'
    )
    global.fetch = vi.fn()

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: {
        dataset: 'institutional',
        code: 'ZZ99',
        start_date: '2026-03-20',
        end_date: '2026-03-31',
        cache_ok: '1',
      },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(global.fetch).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      source: 'finmind',
      cacheHit: true,
      data: [{ date: '2026-03-25', foreign: 120 }],
      provenance: expect.objectContaining({
        source: 'finmind',
        freshness: 'cached',
      }),
    })
  })

  it('degrades transient upstream failures after retries instead of surfacing 500', async () => {
    vi.useRealTimers()
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => 'server exploded',
    })
    list.mockResolvedValue({ blobs: [], cursor: null })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: { dataset: 'valuation', code: '2308', start_date: '2026-01-01' },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      degraded: true,
      source: 'finmind-degraded',
      degradedMeta: {
        reason: 'api-timeout',
        attempts: 3,
      },
    })
    const finmindCalls = global.fetch.mock.calls.filter(([input]) =>
      String(input).includes('api.finmindtrade.com/api/v4/data')
    )
    expect(finmindCalls).toHaveLength(3)
  })

  it('ignores private snapshot metadata when degraded', async () => {
    vi.useRealTimers()
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      text: async () => 'upstream unavailable',
    })
    list.mockResolvedValue({
      blobs: [
        {
          pathname: 'snapshot/localStorage-checkpoint/2026-04-01.json',
          uploadedAt: '2026-04-01T22:10:00.000Z',
        },
      ],
      cursor: null,
    })
    get.mockResolvedValue({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              JSON.stringify({
                exportedAt: '2026-04-01T22:09:00.000Z',
                storage: {
                  'pf-portfolios-v1': [{ id: 'me', name: '我', isOwner: true }],
                  'pf-me-fundamentals-v1': {
                    2308: {
                      code: '2308',
                      revenueMonth: '2026-02',
                      revenueYoY: 12.3,
                      updatedAt: '2026-03-31T16:00:00.000+08:00',
                    },
                  },
                },
              })
            )
          )
          controller.close()
        },
      }),
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: { dataset: 'revenue', code: '2308', start_date: '2026-01-01' },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      degraded: true,
      source: 'finmind-degraded',
      degradedMeta: {
        reason: 'api-timeout',
        hasFallbackSnapshot: false,
        snapshotDate: null,
      },
      fallbackSnapshot: null,
    })
    expect(list).not.toHaveBeenCalled()
    expect(get).not.toHaveBeenCalled()
    expect(JSON.stringify(res.payload)).not.toContain('revenueMonth')
    expect(JSON.stringify(res.payload)).not.toContain('"portfolioId"')
  })

  it('rejects unsupported datasets before any upstream request fires', async () => {
    global.fetch = vi.fn()

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: { dataset: 'foo_bar', code: '2308' },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(400)
    expect(res.payload).toMatchObject({
      error: '不支援的 dataset: foo_bar',
    })
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('/api/finmind?dataset=valuation&days=1500 honors days when start_date is absent', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: [{ date: '2026-04-01', PER: '18.2', PBR: '2.1', dividend_yield: '3.5' }],
          }),
        }
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: { dataset: 'valuation', code: '2330', days: '1500' },
    }
    const res = createMockResponse()

    await handler(req, res)

    const finmindCall = global.fetch.mock.calls.find(([input]) =>
      String(input).includes('api.finmindtrade.com/api/v4/data')
    )
    expect(finmindCall).toBeTruthy()
    const url = new URL(String(finmindCall?.[0]))

    expect(res.statusCode).toBe(200)
    expect(res.payload.startDate).toBe('2022-02-22')
    expect(url.searchParams.get('start_date')).toBe('2022-02-22')
  })

  it('aggregates English institutional participant labels into foreign/investment/dealer buckets', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        status: 200,
        msg: 'success',
        data: [
          { date: '2026-04-10', name: 'Foreign_Investor', buy: 50000, sell: 19515 },
          { date: '2026-04-10', name: 'Foreign_Dealer_Self', buy: 3200, sell: 1200 },
          { date: '2026-04-10', name: 'Investment_Trust', buy: 1000, sell: 7000 },
          { date: '2026-04-10', name: 'Dealer_self', buy: 1000, sell: 2000 },
          { date: '2026-04-10', name: 'Dealer_Hedging', buy: 40000, sell: 6535 },
        ],
      }),
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: { dataset: 'institutional', code: '6862', start_date: '2026-04-10' },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      success: true,
      dataset: 'institutional',
      code: '6862',
      count: 1,
      data: [
        {
          date: '2026-04-10',
          foreign: 32485,
          investment: -6000,
          dealer: 32465,
        },
      ],
    })
  })

  it('normalizes monthly revenue rows to the owned month while preserving announcement date', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        status: 200,
        msg: 'success',
        data: [
          {
            date: '2026-04-01',
            revenue_year: 2026,
            revenue_month: 3,
            revenue: 180817000,
            revenue_year_growth_rate: -16.9,
            revenue_month_growth_rate: 68.3,
          },
          {
            date: '2026-03-01',
            revenue_year: 2026,
            revenue_month: 2,
            revenue: 107400000,
            revenue_year_growth_rate: -48.3,
            revenue_month_growth_rate: -41.3,
          },
        ],
      }),
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: { dataset: 'revenue', code: '6862', start_date: '2026-01-01' },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.data).toEqual([
      {
        date: '2026-03-01',
        announcedAt: '2026-04-01',
        revenueMonth: 3,
        revenueYear: 2026,
        revenuePeriod: '2026-03',
        revenue: 180817000,
        revenueYoY: -16.9,
        revenueMoM: 68.3,
      },
      {
        date: '2026-02-01',
        announcedAt: '2026-03-01',
        revenueMonth: 2,
        revenueYear: 2026,
        revenuePeriod: '2026-02',
        revenue: 107400000,
        revenueYoY: -48.3,
        revenueMoM: -41.3,
      },
    ])
  })

  it('uses official TWSE shareholding before FinMind by default', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/fund/MI_QFIIS')) {
        return {
          ok: true,
          json: async () => ({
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
          }),
        }
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: { dataset: 'shareholding', code: '2330', start_date: '2026-05-11', market: 'listed' },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      success: true,
      dataset: 'shareholding',
      code: '2330',
      count: 1,
      source: 'official-shareholding',
      data: [
        {
          date: '2026-05-11',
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
      ],
    })
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })

  it('falls back to FinMind when official shareholding returns no data', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/fund/MI_QFIIS')) {
        return {
          ok: true,
          json: async () => ({ stat: 'OK', date: '20260511', data: [] }),
        }
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: [createFinMindShareholdingRow()],
          }),
        }
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: { dataset: 'shareholding', code: '2330', start_date: '2026-05-11', market: 'listed' },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      source: 'finmind',
      count: 1,
      // PR #167 (Qwen R1 recommendation 2026-05-19): empty-but-successful
      // TWSE shareholding → fallbackReason should be null (NOT 'twse-failed').
      // The TWSE call succeeded with no rows; that's not a failure.
      provenance: { source: 'finmind', fallbackReason: null },
      data: [
        {
          date: '2026-05-11',
          stockName: '台積電',
          foreignShares: 18308634888,
          foreignShareRatio: 70.6,
        },
      ],
    })
    expect(global.fetch).toHaveBeenCalledTimes(2)
  })

  it('falls back to FinMind when official shareholding returns an HTTP error', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/fund/MI_QFIIS')) {
        return {
          ok: false,
          status: 503,
          json: async () => ({}),
        }
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: [createFinMindShareholdingRow()],
          }),
        }
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: { dataset: 'shareholding', code: '2330', start_date: '2026-05-11', market: 'listed' },
    }
    const res = createMockResponse()

    const pending = handler(req, res)
    await vi.advanceTimersByTimeAsync(1000)
    await pending

    expect(res.statusCode).toBe(200)
    expect(res.payload.source).toBe('finmind')
    expect(res.payload.data[0]).toMatchObject({
      date: '2026-05-11',
      foreignShares: 18308634888,
      foreignShareRatio: 70.6,
    })
    expect(global.fetch).toHaveBeenCalledTimes(3)
  })

  it("keeps FinMind shareholding missing levels null while preserving a real string '0'", async () => {
    process.env.VITE_SHAREHOLDING_SOURCE = 'finmind-only'
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        status: 200,
        msg: 'success',
        data: [
          createFinMindShareholdingRow({
            date: '2026-05-12',
            ForeignInvestmentShares: '--',
            ForeignInvestmentRemainingShares: '0',
            ForeignInvestmentSharesRatio: '',
            NumberOfSharesIssued: null,
          }),
        ],
      }),
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')
    const res = createMockResponse()

    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'shareholding',
          code: '2317',
          start_date: '2026-05-12',
          end_date: '2026-05-12',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload.data[0]).toMatchObject({
      foreignShares: null,
      foreignRemainingShares: 0,
      foreignShareRatio: null,
      sharesIssued: null,
    })
  })

  it('honors VITE_SHAREHOLDING_SOURCE=finmind-only as a rollback flag', async () => {
    process.env.VITE_SHAREHOLDING_SOURCE = 'finmind-only'
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/fund/MI_QFIIS') || url.includes('/qfii/qfii_result.php')) {
        throw new Error('official source should not be called')
      }
      return {
        ok: true,
        json: async () => ({
          status: 200,
          msg: 'success',
          data: [createFinMindShareholdingRow()],
        }),
      }
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: { dataset: 'shareholding', code: '2330', start_date: '2026-05-11' },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.source).toBe('finmind')
    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(String(global.fetch.mock.calls[0][0])).toContain('api.finmindtrade.com/api/v4/data')
  })

  it('PR #167 R1 P1 (auto market both-empty) · institutional empty TWSE + empty TPEx → fallbackReason null', async () => {
    // Codex R1 found: when market=auto and BOTH listed (200-empty) and OTC
    // (200-empty) succeed without rows, the adapter previously collapsed to
    // `source:'fallback'` → helper mapped to 'twse-failed' (false positive).
    // Fix: preserve OTC empty-success provenance so downstream emits null.
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/rwd/zh/fund/T86')) {
        return { ok: true, json: async () => t86NoData }
      }
      if (url.includes('/www/zh-tw/insti/dailyTrade')) {
        return {
          ok: true,
          json: async () => ({ stat: 'ok', tables: [{ date: '115/05/11', data: [] }] }),
        }
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: [{ date: '2026-05-11', name: 'Foreign_Investor', buy: 5, sell: 2 }],
          }),
        }
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '9999',
          start_date: '2026-05-11',
          end_date: '2026-05-11',
        },
      },
      res
    )

    expect(getInstitutionalRequestDates()).toEqual(['20260511'])
    expect(getInstitutionalFailures()).toEqual([])

    expect(getInstitutionalRequestDates('/www/zh-tw/insti/dailyTrade').sort()).toEqual([
      '2026/05/11',
    ])
    expect(getInstitutionalFailures('tpex-insti-dailyTrade')).toEqual([])

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      source: 'finmind',
      provenance: {
        source: 'finmind',
        // Auto-market empty TWSE + empty TPEx are both successes → null
        fallbackReason: null,
      },
    })
  })

  it('PR #167 R2 P2 (mixed listed-empty + OTC-throw) · institutional → preserves listed empty-success', async () => {
    // Codex R2 P2: pre-fix, listed-empty + OTC-throw caused the adapter to
    // throw the OTC error, losing the listed empty-success provenance.
    // Source-result catch then synthesized `source:'fallback'` → helper
    // emitted 'twse-failed' (TPEx actually failed, but attribution wrong).
    // Fix: OTC catch returns listedRows when listedError is null.
    vi.spyOn(Math, 'random').mockReturnValue(0)
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/rwd/zh/fund/T86')) {
        return { ok: true, json: async () => t86NoData }
      }
      if (url.includes('/www/zh-tw/insti/dailyTrade')) {
        return { ok: false, status: 503, json: async () => ({}) }
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: [{ date: '2026-05-11', name: 'Foreign_Investor', buy: 1, sell: 1 }],
          }),
        }
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const res = createMockResponse()
    const pending = handler(
      {
        method: 'GET',
        query: { dataset: 'institutional', code: '9999', start_date: '2026-05-11' },
      },
      res
    )
    await vi.advanceTimersByTimeAsync(1000)
    await pending

    expect(getInstitutionalRequestDates()).toEqual(['20260511'])
    expect(getInstitutionalFailures()).toEqual([])

    expect(getInstitutionalRequestDates('/www/zh-tw/insti/dailyTrade').sort()).toEqual([
      '2026/05/11',
    ])
    expect(getInstitutionalFailures('tpex-insti-dailyTrade')).toEqual([
      { date: '2026/05/11', reason: '5xx', status: 503 },
    ])

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      source: 'finmind',
      provenance: {
        source: 'finmind',
        // Listed succeeded empty (preserved), OTC failed (swallowed by design).
        // Net: not classified as failure → null.
        fallbackReason: null,
      },
    })
  })

  it('PR #167 R2 P2 (mixed listed-throw + OTC-empty) · institutional → twse-failed (real failure)', async () => {
    // Mirror case: listed throws (real TWSE failure), OTC succeeds empty.
    // Existing logic: listedError set, OTC empty → `if (listedError) throw
    // listedError` → caught by source-result → source:'fallback' → helper
    // emits market-derived 'twse-failed'. Correct behavior: TWSE actually
    // failed, so the attribution is right.
    vi.spyOn(Math, 'random').mockReturnValue(0)
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/rwd/zh/fund/T86')) {
        return { ok: false, status: 503, json: async () => ({}) }
      }
      if (url.includes('/www/zh-tw/insti/dailyTrade')) {
        return {
          ok: true,
          json: async () => ({ stat: 'ok', tables: [{ date: '115/05/11', data: [] }] }),
        }
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: [{ date: '2026-05-11', name: 'Foreign_Investor', buy: 1, sell: 1 }],
          }),
        }
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const res = createMockResponse()
    const pending = handler(
      {
        method: 'GET',
        query: { dataset: 'institutional', code: '9999', start_date: '2026-05-11' },
      },
      res
    )
    await vi.advanceTimersByTimeAsync(1000)
    await pending

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      source: 'finmind',
      provenance: { source: 'finmind', fallbackReason: 'twse-failed' },
    })
  })

  it('PR #167 R3 P1 (range-degraded listed + OTC empty) · institutional range-mode → preserves twse-failed', async () => {
    // Codex R3: range-mode adapters return degraded `source:'fallback'`
    // arrays (NOT throw) on hard errors. Pre-fix, auto-market merge only
    // checked `listedError`, so range-degraded was treated like clean
    // empty-success → API emitted `fallbackReason: null` (erasing real
    // TWSE failure). Fix: detect `listedRows.provenance.source === 'fallback'`
    // and surface that degraded provenance.
    vi.useRealTimers() // need real time so range expansion fires
    let listedCallCount = 0
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/rwd/zh/fund/T86')) {
        listedCallCount += 1
        // Mid-loop 5xx triggers degraded fallback array (not throw).
        if (listedCallCount > 1) return { ok: false, status: 503, json: async () => ({}) }
        return { ok: true, json: async () => t86NoData }
      }
      if (url.includes('/www/zh-tw/insti/dailyTrade')) {
        return {
          ok: true,
          json: async () => ({ stat: 'ok', tables: [{ date: '115/05/14', data: [] }] }),
        }
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: [{ date: '2026-05-13', name: 'Foreign_Investor', buy: 1, sell: 1 }],
          }),
        }
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '9999',
          start_date: '2026-05-13',
          end_date: '2026-05-15',
        },
      },
      res
    )

    expect(getInstitutionalRequestDates().sort()).toEqual(['20260513', '20260514', '20260515'])
    // The first day succeeded; only subsequent HTTP 503 failures reached the ledger.
    expect(getInstitutionalFailures()).toEqual([
      { date: '20260514', reason: '5xx', status: 503 },
      { date: '20260515', reason: '5xx', status: 503 },
    ])

    expect(getInstitutionalRequestDates('/www/zh-tw/insti/dailyTrade').sort()).toEqual([
      '2026/05/13',
      '2026/05/14',
      '2026/05/15',
    ])
    expect(getInstitutionalFailures('tpex-insti-dailyTrade')).toEqual([])

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      source: 'finmind',
      provenance: { source: 'finmind', fallbackReason: 'twse-failed' },
    })
  })

  it('PR #167 R4 L3 (margin range-degraded listed + OTC empty) · → preserves twse-failed', async () => {
    // Codex R4 L3: tests only covered institutional. Adding margin equivalent
    // to verify the mirror code path also surfaces failure attribution.
    vi.useRealTimers()
    let listedCallCount = 0
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('twse.com.tw')) {
        listedCallCount += 1
        if (listedCallCount > 1) return { ok: false, status: 503, json: async () => ({}) }
        return { ok: true, json: async () => ({ tables: [{ data: [] }] }) }
      }
      if (url.includes('tpex.org.tw')) {
        return {
          ok: true,
          json: async () => ({ stat: 'ok', tables: [{ date: '115/05/13', data: [] }] }),
        }
      }
      if (url.includes('api.finmindtrade.com')) {
        return {
          ok: true,
          json: async () => ({ status: 200, msg: 'success', data: [{ date: '2026-05-13' }] }),
        }
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'margin',
          code: '9999',
          start_date: '2026-05-13',
          end_date: '2026-05-15',
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      source: 'finmind',
      provenance: { source: 'finmind', fallbackReason: 'twse-failed' },
    })
  })

  it('PR #167 R4 L4 (mixed listed range-degraded + OTC throw) · institutional → twse-failed (listed failure surfaces)', async () => {
    // Codex R4 L4: this specific mixed-state (range-degraded + thrown) wasn't
    // tested directly. R3 logic: listedDegraded=true → OTC catch re-throws →
    // sourceResult catches → source:'fallback' with normalized error reason.
    // Helper falls through to market default 'twse-failed' (since the
    // normalized reason is generic 'http-5xx', not source-qualified).
    vi.useRealTimers()
    let listedCallCount = 0
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/rwd/zh/fund/T86')) {
        listedCallCount += 1
        if (listedCallCount > 1) return { ok: false, status: 503, json: async () => ({}) }
        return { ok: true, json: async () => t86NoData }
      }
      if (url.includes('/www/zh-tw/insti/dailyTrade')) {
        return { ok: false, status: 503, json: async () => ({}) }
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: [{ date: '2026-05-13', name: 'Foreign_Investor', buy: 1, sell: 1 }],
          }),
        }
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '9999',
          start_date: '2026-05-13',
          end_date: '2026-05-15',
        },
      },
      res
    )

    expect(getInstitutionalRequestDates().sort()).toEqual(['20260513', '20260514', '20260515'])
    // The first day succeeded; only subsequent HTTP 503 failures reached the ledger.
    expect(getInstitutionalFailures()).toEqual([
      { date: '20260514', reason: '5xx', status: 503 },
      { date: '20260515', reason: '5xx', status: 503 },
    ])

    expect(getInstitutionalRequestDates('/www/zh-tw/insti/dailyTrade').sort()).toEqual([
      '2026/05/13',
      '2026/05/14',
      '2026/05/15',
    ])
    expect(getInstitutionalFailures('tpex-insti-dailyTrade')).toEqual([
      { date: '2026/05/13', reason: '5xx', status: 503 },
      { date: '2026/05/14', reason: '5xx', status: 503 },
      { date: '2026/05/15', reason: '5xx', status: 503 },
    ])

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      source: 'finmind',
      // Both upstreams failed. Helper surfaces failure attribution via market default.
      provenance: { source: 'finmind', fallbackReason: 'twse-failed' },
    })
  })

  it('PR #167 R4 L1 (both range-degraded) · institutional → twse-failed (OTC info lost · acknowledged limitation)', async () => {
    // Qwen R4 L1: when BOTH listed and OTC range-mode fail mid-loop, my
    // current logic returns listedRows (degraded with `twse-failed`),
    // losing OTC's `tpex-failed` attribution. This test documents the
    // current behavior (acknowledged limitation, not blocking).
    // A future fix could synthesize a combined "both-failed" provenance,
    // but for now we prefer listed's failure info over OTC's (TWSE is
    // primary in auto-market semantic).
    vi.useRealTimers()
    let listedCallCount = 0
    let otcCallCount = 0
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/rwd/zh/fund/T86')) {
        listedCallCount += 1
        if (listedCallCount > 1) return { ok: false, status: 503, json: async () => ({}) }
        return { ok: true, json: async () => t86NoData }
      }
      if (url.includes('/www/zh-tw/insti/dailyTrade')) {
        otcCallCount += 1
        if (otcCallCount > 1) return { ok: false, status: 503, json: async () => ({}) }
        return {
          ok: true,
          json: async () => ({ stat: 'ok', tables: [{ date: '115/05/13', data: [] }] }),
        }
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: [{ date: '2026-05-13', name: 'Foreign_Investor', buy: 1, sell: 1 }],
          }),
        }
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '9999',
          start_date: '2026-05-13',
          end_date: '2026-05-15',
        },
      },
      res
    )

    expect(getInstitutionalRequestDates().sort()).toEqual(['20260513', '20260514', '20260515'])
    // The first day succeeded; only subsequent HTTP 503 failures reached the ledger.
    expect(getInstitutionalFailures()).toEqual([
      { date: '20260514', reason: '5xx', status: 503 },
      { date: '20260515', reason: '5xx', status: 503 },
    ])
    expect(otcCallCount).toBeGreaterThan(1)

    expect(getInstitutionalRequestDates('/www/zh-tw/insti/dailyTrade').sort()).toEqual([
      '2026/05/13',
      '2026/05/14',
      '2026/05/15',
    ])
    expect(getInstitutionalFailures('tpex-insti-dailyTrade')).toEqual([
      { date: '2026/05/14', reason: '5xx', status: 503 },
      { date: '2026/05/15', reason: '5xx', status: 503 },
    ])

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      source: 'finmind',
      // Both failed; current behavior surfaces listed (TWSE) failure attribution.
      // OTC failure info is intentionally lost (Qwen R4 L1 acknowledged limitation).
      provenance: { source: 'finmind', fallbackReason: 'twse-failed' },
    })
  })

  it('PR #167 R3 P1 (range listed empty + OTC range-degraded) · institutional → preserves tpex-failed', async () => {
    // Mirror: listed range-mode succeeds empty + OTC range-mode degraded
    // (mid-loop 5xx). Helper sees `source:'fallback'`, `fallbackReason:'tpex-failed'`
    // → preserves 'tpex-failed' (was 'twse-failed' before R3 fix).
    vi.useRealTimers()
    let otcCallCount = 0
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/rwd/zh/fund/T86')) {
        return { ok: true, json: async () => t86NoData }
      }
      if (url.includes('/www/zh-tw/insti/dailyTrade')) {
        otcCallCount += 1
        if (otcCallCount > 1) return { ok: false, status: 503, json: async () => ({}) }
        return {
          ok: true,
          json: async () => ({ stat: 'ok', tables: [{ date: '115/05/13', data: [] }] }),
        }
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: [{ date: '2026-05-13', name: 'Foreign_Investor', buy: 1, sell: 1 }],
          }),
        }
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const res = createMockResponse()
    await handler(
      {
        method: 'GET',
        query: {
          dataset: 'institutional',
          code: '9999',
          start_date: '2026-05-13',
          end_date: '2026-05-15',
        },
      },
      res
    )

    expect(getInstitutionalRequestDates().sort()).toEqual(['20260513', '20260514', '20260515'])
    expect(getInstitutionalFailures()).toEqual([])
    expect(otcCallCount).toBeGreaterThan(1)

    expect(getInstitutionalRequestDates('/www/zh-tw/insti/dailyTrade').sort()).toEqual([
      '2026/05/13',
      '2026/05/14',
      '2026/05/15',
    ])
    expect(getInstitutionalFailures('tpex-insti-dailyTrade')).toEqual([
      { date: '2026/05/14', reason: '5xx', status: 503 },
      { date: '2026/05/15', reason: '5xx', status: 503 },
    ])

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      source: 'finmind',
      provenance: { source: 'finmind', fallbackReason: 'tpex-failed' },
    })
  })

  it('PR #167 R2 P1 (shareholding auto both-empty) · TWSE empty + TPEx empty → fallbackReason null', async () => {
    // Codex R2 + Qwen L4: same class as institutional/margin/valuation auto-market
    // collapse — shareholding had its OWN copy of the collapse bug.
    // Fix: fetchShareholdingFromOfficial now returns otcRows on both-empty.
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/fund/MI_QFIIS')) {
        return { ok: true, json: async () => ({ stat: 'OK', date: '20260511', data: [] }) }
      }
      if (url.includes('/qfii/qfii_result.php')) {
        return { ok: true, json: async () => ({ tables: [{ date: '115/05/11', data: [] }] }) }
      }
      if (url.includes('/openapi/v1/tpex_3insti_qfii')) {
        return { ok: true, json: async () => [] }
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: [createFinMindShareholdingRow()],
          }),
        }
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const res = createMockResponse()
    const pending = handler(
      {
        method: 'GET',
        // Default market='auto' (no market param) — the regression class.
        query: { dataset: 'shareholding', code: '9999', start_date: '2026-05-11' },
      },
      res
    )
    await vi.advanceTimersByTimeAsync(1000)
    await pending

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      source: 'finmind',
      provenance: { source: 'finmind', fallbackReason: null },
    })
  })

  it('PR #167 R1 P2 (shareholding partial-failure) · TWSE 503 + empty TPEx → preserves twse-failed', async () => {
    // Codex R1: catch block in fetchShareholding dropped exception
    // entirely → real upstream failure was misreported as null (false neg).
    // Fix: synthesize a fallback provenance from the caught error so
    // officialFallbackReasonForProvenance emits the correct reason.
    vi.spyOn(Math, 'random').mockReturnValue(0)
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/fund/MI_QFIIS')) {
        return { ok: false, status: 503, json: async () => ({}) }
      }
      if (url.includes('/qfii/qfii_result.php')) {
        return { ok: true, json: async () => ({ tables: [{ date: '115/05/11', data: [] }] }) }
      }
      if (url.includes('api.finmindtrade.com/api/v4/data')) {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: [createFinMindShareholdingRow()],
          }),
        }
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const res = createMockResponse()
    const pending = handler(
      {
        method: 'GET',
        query: { dataset: 'shareholding', code: '2330', start_date: '2026-05-11' },
      },
      res
    )
    await vi.advanceTimersByTimeAsync(2500)
    await pending

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      source: 'finmind',
      provenance: {
        source: 'finmind',
        // Real failure must NOT silently become null (false negative).
        // Helper maps fallback provenance → market-derived twse-failed.
        fallbackReason: 'twse-failed',
      },
    })
  })

  it('normalizes ytd-cumulative financial rows into standalone quarter values', async () => {
    global.fetch = vi.fn(async (url) => {
      const requestUrl = new URL(url)
      const dataset = requestUrl.searchParams.get('dataset')

      if (dataset === 'TaiwanStockFinancialStatements') {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: [
              { date: '2025-03-31', type: 'Revenue', value: 500000 },
              { date: '2025-03-31', type: 'GrossProfit', value: 250000 },
              { date: '2025-03-31', type: 'OperatingIncome', value: 100000 },
              { date: '2025-03-31', type: 'IncomeAfterTaxes', value: 80000 },
              { date: '2025-03-31', type: 'EPS', value: 1.0 },
              { date: '2025-06-30', type: 'Revenue', value: 1200000 },
              { date: '2025-06-30', type: 'GrossProfit', value: 600000 },
              { date: '2025-06-30', type: 'OperatingIncome', value: 250000 },
              { date: '2025-06-30', type: 'IncomeAfterTaxes', value: 180000 },
              { date: '2025-06-30', type: 'EPS', value: 2.2 },
            ],
          }),
        }
      }

      if (dataset === 'TaiwanStockMonthRevenue') {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: [
              { revenue_year: 2025, revenue_month: 1, revenue: 100000 },
              { revenue_year: 2025, revenue_month: 2, revenue: 200000 },
              { revenue_year: 2025, revenue_month: 3, revenue: 200000 },
              { revenue_year: 2025, revenue_month: 4, revenue: 100000 },
              { revenue_year: 2025, revenue_month: 5, revenue: 300000 },
              { revenue_year: 2025, revenue_month: 6, revenue: 300000 },
            ],
          }),
        }
      }

      throw new Error(`unexpected dataset ${dataset}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: { dataset: 'financials', code: '2330', start_date: '2025-01-01' },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.data[0]).toMatchObject({
      date: '2025-06-30',
      quarter: '2025Q2',
      statementPeriodMode: 'ytd-cumulative-derived',
      Revenue: 700000,
      GrossProfit: 350000,
      OperatingIncome: 150000,
      IncomeAfterTaxes: 100000,
      EPS: 1.2,
      reportedRevenue: 1200000,
    })
  })

  it('normalizes fully cumulative Q1-Q4 rows and feeds standalone EPS into TTM', async () => {
    global.fetch = vi.fn(async (url) => {
      const requestUrl = new URL(url)
      const dataset = requestUrl.searchParams.get('dataset')

      if (dataset === 'TaiwanStockFinancialStatements') {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: [
              { date: '2025-03-31', type: 'Revenue', value: 500000 },
              { date: '2025-03-31', type: 'GrossProfit', value: 250000 },
              { date: '2025-03-31', type: 'OperatingIncome', value: 100000 },
              { date: '2025-03-31', type: 'IncomeAfterTaxes', value: 80000 },
              { date: '2025-03-31', type: 'EPS', value: 1.0 },
              { date: '2025-06-30', type: 'Revenue', value: 1200000 },
              { date: '2025-06-30', type: 'GrossProfit', value: 600000 },
              { date: '2025-06-30', type: 'OperatingIncome', value: 250000 },
              { date: '2025-06-30', type: 'IncomeAfterTaxes', value: 180000 },
              { date: '2025-06-30', type: 'EPS', value: 2.2 },
              { date: '2025-09-30', type: 'Revenue', value: 1800000 },
              { date: '2025-09-30', type: 'GrossProfit', value: 720000 },
              { date: '2025-09-30', type: 'OperatingIncome', value: 340000 },
              { date: '2025-09-30', type: 'IncomeAfterTaxes', value: 240000 },
              { date: '2025-09-30', type: 'EPS', value: 3.6 },
              { date: '2025-12-31', type: 'Revenue', value: 2600000 },
              { date: '2025-12-31', type: 'GrossProfit', value: 1000000 },
              { date: '2025-12-31', type: 'OperatingIncome', value: 450000 },
              { date: '2025-12-31', type: 'IncomeAfterTaxes', value: 310000 },
              { date: '2025-12-31', type: 'EPS', value: 5.0 },
            ],
          }),
        }
      }

      if (dataset === 'TaiwanStockMonthRevenue') {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: [
              { revenue_year: 2025, revenue_month: 1, revenue: 100000 },
              { revenue_year: 2025, revenue_month: 2, revenue: 200000 },
              { revenue_year: 2025, revenue_month: 3, revenue: 200000 },
              { revenue_year: 2025, revenue_month: 4, revenue: 100000 },
              { revenue_year: 2025, revenue_month: 5, revenue: 300000 },
              { revenue_year: 2025, revenue_month: 6, revenue: 300000 },
              { revenue_year: 2025, revenue_month: 7, revenue: 200000 },
              { revenue_year: 2025, revenue_month: 8, revenue: 200000 },
              { revenue_year: 2025, revenue_month: 9, revenue: 200000 },
              { revenue_year: 2025, revenue_month: 10, revenue: 300000 },
              { revenue_year: 2025, revenue_month: 11, revenue: 300000 },
              { revenue_year: 2025, revenue_month: 12, revenue: 200000 },
            ],
          }),
        }
      }

      throw new Error(`unexpected dataset ${dataset}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: { dataset: 'financials', code: '2330', start_date: '2025-01-01' },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    const financialRows = res.payload.data
    const q3 = financialRows.find((row) => row.quarter === '2025Q3')
    const q4 = financialRows.find((row) => row.quarter === '2025Q4')

    expect(q3).toMatchObject({
      date: '2025-09-30',
      statementPeriodMode: 'ytd-cumulative-derived',
      Revenue: 600000,
      GrossProfit: 120000,
      OperatingIncome: 90000,
      IncomeAfterTaxes: 60000,
      EPS: 1.4,
      reportedRevenue: 1800000,
      reportedEPS: 3.6,
    })
    expect(q4).toMatchObject({
      date: '2025-12-31',
      statementPeriodMode: 'ytd-cumulative-derived',
      Revenue: 800000,
      GrossProfit: 280000,
      OperatingIncome: 110000,
      IncomeAfterTaxes: 70000,
      EPS: 1.4,
      reportedRevenue: 2600000,
      reportedEPS: 5.0,
    })

    const { computeEpsTTM } = await import('../../src/lib/dataAdapters/finmindValuationAdapter.js')
    expect(computeEpsTTM(financialRows)).toBe(5)
  })

  it('keeps standalone EPS when H2 cumulative revenue rows would otherwise over-subtract it', async () => {
    global.fetch = vi.fn(async (url) => {
      const requestUrl = new URL(url)
      const dataset = requestUrl.searchParams.get('dataset')

      if (dataset === 'TaiwanStockFinancialStatements') {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: [
              { date: '2025-09-30', type: 'Revenue', value: 503000 },
              { date: '2025-09-30', type: 'GrossProfit', value: 191140 },
              { date: '2025-09-30', type: 'OperatingIncome', value: 110660 },
              { date: '2025-09-30', type: 'IncomeAfterTaxes', value: 80000 },
              { date: '2025-09-30', type: 'EPS', value: 2.82 },
              { date: '2025-12-31', type: 'Revenue', value: 1006300 },
              { date: '2025-12-31', type: 'GrossProfit', value: 382394 },
              { date: '2025-12-31', type: 'OperatingIncome', value: 204336 },
              { date: '2025-12-31', type: 'IncomeAfterTaxes', value: 130000 },
              { date: '2025-12-31', type: 'EPS', value: 2.27 },
            ],
          }),
        }
      }

      if (dataset === 'TaiwanStockMonthRevenue') {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            msg: 'success',
            data: [
              { revenue_year: 2025, revenue_month: 7, revenue: 170000 },
              { revenue_year: 2025, revenue_month: 8, revenue: 166000 },
              { revenue_year: 2025, revenue_month: 9, revenue: 167000 },
              { revenue_year: 2025, revenue_month: 10, revenue: 170000 },
              { revenue_year: 2025, revenue_month: 11, revenue: 176000 },
              { revenue_year: 2025, revenue_month: 12, revenue: 157300 },
            ],
          }),
        }
      }

      throw new Error(`unexpected dataset ${dataset}`)
    })

    vi.resetModules()
    const { default: handler } = await import('../../api/finmind.js')

    const req = {
      method: 'GET',
      query: { dataset: 'financials', code: '6862', start_date: '2025-07-01' },
    }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.data[0]).toMatchObject({
      date: '2025-12-31',
      quarter: '2025Q4',
      statementPeriodMode: 'h2-cumulative-derived',
      Revenue: 503300,
      GrossProfit: 191254,
      OperatingIncome: 93676,
      IncomeAfterTaxes: 50000,
      EPS: 2.27,
      reportedEPS: 2.27,
    })
    expect(res.payload.data[0].statementWarnings).toContain('eps-appears-standalone')
  })

  // Data-source quota charter R2 (2026-05-24): governor hardening
  describe('R2 · governor hardening', () => {
    it('R2: default cooldown is 60s (shrunk from pre-R2 5 min)', async () => {
      vi.resetModules()
      const governor = await import('../../api/_lib/finmind-governor.js')
      const stateBefore = governor.getFinMindGovernorState()
      expect(stateBefore.blockedUntil).toBe(0)

      // Trigger cooldown via 402 + upper-limit
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 402,
        text: async () => '{"status":402,"msg":"upper limit"}',
      })
      try {
        await governor.queryFinMindDataset('news', { code: 'TEST', startDate: '2026-01-01' })
      } catch {
        // expected to throw rate_limited
      }
      const stateAfter = governor.getFinMindGovernorState()
      const cooldownMs = stateAfter.blockedUntil - Date.now()
      // Should be ~60s, not ~300s
      expect(cooldownMs).toBeGreaterThan(50 * 1000)
      expect(cooldownMs).toBeLessThan(70 * 1000)
    })

    it('R2: FINMIND_RATE_LIMIT_COOLDOWN_MS env overrides the default', async () => {
      vi.stubEnv('FINMIND_RATE_LIMIT_COOLDOWN_MS', '5000')
      vi.resetModules()
      const governor = await import('../../api/_lib/finmind-governor.js')

      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 402,
        text: async () => '{"status":402,"msg":"upper limit"}',
      })
      try {
        await governor.queryFinMindDataset('news', { code: 'TEST2', startDate: '2026-01-01' })
      } catch {}
      const state = governor.getFinMindGovernorState()
      const cooldownMs = state.blockedUntil - Date.now()
      // Should honor the 5000ms override
      expect(cooldownMs).toBeGreaterThan(4500)
      expect(cooldownMs).toBeLessThan(5500)
      vi.unstubAllEnvs()
    })

    it('R2: HTTP 429 also triggers cooldown (Codex B.6 — previously only 402 did)', async () => {
      vi.resetModules()
      const governor = await import('../../api/_lib/finmind-governor.js')

      // First call returns HTTP 429 (NOT 402)
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        text: async () => 'too many requests',
      })

      let firstError
      try {
        await governor.queryFinMindDataset('news', { code: 'TEST3', startDate: '2026-01-01' })
      } catch (err) {
        firstError = err
      }
      expect(firstError?.code).toBe('rate_limited')
      expect(firstError?.status).toBe(429)

      // Governor should now be in cooldown
      const state = governor.getFinMindGovernorState()
      expect(state.blockedUntil).toBeGreaterThan(Date.now())

      // Subsequent call should short-circuit as rate_limited_cached
      let secondError
      try {
        await governor.queryFinMindDataset('news', { code: 'TEST3B', startDate: '2026-01-01' })
      } catch (err) {
        secondError = err
      }
      expect(secondError?.code).toBe('rate_limited_cached')
      // Did NOT hit upstream
      expect(global.fetch).toHaveBeenCalledTimes(1)
    })

    it('R3: getFinMindGovernorState exposes blockedUntilByDataset map (per-dataset diag)', async () => {
      vi.resetModules()
      const governor = await import('../../api/_lib/finmind-governor.js')

      // Lock TaiwanStockNews
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 402,
        text: async () => '{"status":402,"msg":"upper limit"}',
      })
      try {
        await governor.queryFinMindDataset('news', { code: 'X', startDate: '2026-01-01' })
      } catch {}

      const state = governor.getFinMindGovernorState()
      // R3: per-dataset diag map present
      expect(state.blockedUntilByDataset).toBeDefined()
      expect(state.blockedUntilByDataset).toHaveProperty('news')
      expect(state.blockedUntilByDataset.news).toBeGreaterThan(Date.now())
      // R3: backward-compat scalar still works (max of per-dataset entries)
      expect(state.blockedUntil).toBe(state.blockedUntilByDataset.news)
      // R3: OTHER datasets are NOT in the map (no false-lock)
      expect(state.blockedUntilByDataset.balanceSheet).toBeUndefined()
    })

    it('R2: stale blockedUntil clears once the cooldown window passes (diag honesty per Codex B.2)', async () => {
      // Use fake timers so we don't actually sleep in the test (avoids
      // hitting vitest's 5s default timeout and avoids racing real I/O).
      vi.useFakeTimers()
      vi.stubEnv('FINMIND_RATE_LIMIT_COOLDOWN_MS', '1000')
      vi.resetModules()
      const governor = await import('../../api/_lib/finmind-governor.js')

      // Trigger cooldown via 402 + upper-limit
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 402,
        text: async () => '{"status":402,"msg":"upper limit"}',
      })
      try {
        await governor.queryFinMindDataset('news', { code: 'TEST4', startDate: '2026-01-01' })
      } catch {
        // expected rate_limited
      }
      const blockedState = governor.getFinMindGovernorState()
      expect(blockedState.blockedUntil).toBeGreaterThan(0)

      // Advance system time past the cooldown window (1000ms + buffer)
      vi.advanceTimersByTime(1500)

      // refillGovernor inside getFinMindGovernorState will clear the stale
      // timestamp because consumeGovernorToken's first guard branch (now <
      // finmindRateLimitedUntil) is false. But the R2 clear path runs inside
      // consumeGovernorToken, so trigger a successful call:
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ status: 200, msg: 'success', data: [] }),
      })
      await governor.queryFinMindDataset('news', { code: 'TEST4B', startDate: '2026-01-01' })
      const clearedState = governor.getFinMindGovernorState()
      expect(clearedState.blockedUntil).toBe(0)
      vi.unstubAllEnvs()
      vi.useRealTimers()
    })

    // R4 (Codex R1 #1+#2): account-level signals (HTTP 429, burst-cap) lock
    // ALL datasets via `globalBlockedUntil` — not just per-dataset.
    it('R4: HTTP 429 sets globalBlockedUntil → ALL datasets pause (not just the one)', async () => {
      vi.resetModules()
      const governor = await import('../../api/_lib/finmind-governor.js')

      // Dataset A: news → 429
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        text: async () => 'too many requests',
      })
      try {
        await governor.queryFinMindDataset('news', { code: 'A1', startDate: '2026-01-01' })
      } catch {}

      // Dataset B: balanceSheet should NOW be blocked too via global lock
      let bErr
      try {
        await governor.queryFinMindDataset('balanceSheet', {
          code: 'B1',
          startDate: '2026-01-01',
        })
      } catch (err) {
        bErr = err
      }
      expect(bErr?.code).toBe('rate_limited_cached')
      // fetch was called ONCE (for news) — balanceSheet short-circuited
      expect(global.fetch).toHaveBeenCalledTimes(1)

      // Diag: globalBlockedUntil populated; blockedUntilByDataset NOT
      const state = governor.getFinMindGovernorState()
      expect(state.globalBlockedUntil).toBeGreaterThan(Date.now())
      expect(state.blockedUntilByDataset.news).toBeUndefined()
      expect(state.blockedUntilByDataset.balanceSheet).toBeUndefined()
    })

    // R4 (Codex R2 §1): real burst-cap branch coverage. Drains the bucket
    // (1600 successful calls), asserts the 1601st hits the burst-cap branch
    // and sets globalBlockedUntil. Other datasets then short-circuit on
    // global lock without further upstream calls.
    it('R4: burst-cap exhaustion (1601st call) sets globalBlockedUntil → all datasets pause', async () => {
      // Freeze time so token refill doesn't mask the branch during the drain.
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-06-01T00:00:00.000Z'))
      vi.resetModules()
      const governor = await import('../../api/_lib/finmind-governor.js')

      // Successful upstream — 1600 drains the bucket without triggering 402.
      let fetchCalls = 0
      const successFetch = vi.fn().mockImplementation(async () => {
        fetchCalls += 1
        return {
          ok: true,
          json: async () => ({ status: 200, msg: 'success', data: [] }),
        }
      })

      // Drain: 1600 successful calls.
      for (let i = 0; i < 1600; i += 1) {
        await governor.queryFinMindDataset('news', {
          code: `BURST${i}`,
          startDate: '2026-01-01',
          fetchImpl: successFetch,
        })
      }
      expect(fetchCalls).toBe(1600)
      // Bucket now empty; per-dataset map unaffected by success path.
      expect(governor.getFinMindGovernorState().tokens).toBeLessThan(1)

      // 1601st call: same dataset → hits `governorTokens < 1` → burst-cap.
      let burstErr
      try {
        await governor.queryFinMindDataset('news', {
          code: 'BURST_EXHAUST',
          startDate: '2026-01-01',
          fetchImpl: successFetch,
        })
      } catch (err) {
        burstErr = err
      }
      expect(burstErr?.code).toBe('governor_blocked')
      expect(burstErr?.status).toBe(429)
      // Burst did NOT hit upstream
      expect(fetchCalls).toBe(1600)

      // Global lock now active
      const stateAfterBurst = governor.getFinMindGovernorState()
      expect(stateAfterBurst.globalBlockedUntil).toBeGreaterThan(Date.now())
      expect(stateAfterBurst.blockedUntil).toBe(stateAfterBurst.globalBlockedUntil)

      // DIFFERENT dataset also short-circuits on global lock (no upstream call)
      let crossErr
      try {
        await governor.queryFinMindDataset('balanceSheet', {
          code: 'CROSS_AFTER_BURST',
          startDate: '2026-01-01',
          fetchImpl: successFetch,
        })
      } catch (err) {
        crossErr = err
      }
      expect(crossErr?.code).toBe('rate_limited_cached')
      expect(crossErr?.status).toBe(429)
      expect(fetchCalls).toBe(1600) // still no upstream

      vi.useRealTimers()
    })

    // R4 (Codex R1 #3): env parser rejects non-finite values.
    it('R4: FINMIND_RATE_LIMIT_COOLDOWN_MS=Infinity falls back to 60s default', async () => {
      vi.stubEnv('FINMIND_RATE_LIMIT_COOLDOWN_MS', 'Infinity')
      vi.resetModules()
      const governor = await import('../../api/_lib/finmind-governor.js')

      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 402,
        text: async () => '{"status":402,"msg":"upper limit"}',
      })
      try {
        await governor.queryFinMindDataset('news', { code: 'INF', startDate: '2026-01-01' })
      } catch {}
      const cooldownMs = governor.getFinMindGovernorState().blockedUntil - Date.now()
      // Defaults to 60s, NOT Infinity
      expect(cooldownMs).toBeGreaterThan(50 * 1000)
      expect(cooldownMs).toBeLessThan(70 * 1000)
      expect(Number.isFinite(cooldownMs)).toBe(true)
      vi.unstubAllEnvs()
    })

    // R4 (Codex R1 #3): env parser upper-bound at 1hr.
    it('R4: FINMIND_RATE_LIMIT_COOLDOWN_MS huge value clamps to 1hr ceiling', async () => {
      vi.stubEnv('FINMIND_RATE_LIMIT_COOLDOWN_MS', '99999999999')
      vi.resetModules()
      const governor = await import('../../api/_lib/finmind-governor.js')

      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 402,
        text: async () => '{"status":402,"msg":"upper limit"}',
      })
      try {
        await governor.queryFinMindDataset('news', { code: 'BIG', startDate: '2026-01-01' })
      } catch {}
      const cooldownMs = governor.getFinMindGovernorState().blockedUntil - Date.now()
      // Clamped to 1hr (3,600,000ms)
      expect(cooldownMs).toBeLessThanOrEqual(60 * 60 * 1000)
      expect(cooldownMs).toBeGreaterThan(50 * 60 * 1000)
      vi.unstubAllEnvs()
    })

    // R4 (Codex R1 #4 — coverage gap): payload-level 402 branch
    it('R4: payload-level 402 (HTTP 200 + status:402 in JSON) triggers per-dataset cooldown', async () => {
      vi.resetModules()
      const governor = await import('../../api/_lib/finmind-governor.js')

      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ status: 402, msg: 'Requests reach the upper limit.' }),
      })
      let err
      try {
        await governor.queryFinMindDataset('news', { code: 'P402', startDate: '2026-01-01' })
      } catch (e) {
        err = e
      }
      expect(err?.code).toBe('rate_limited')
      expect(err?.status).toBe(402)
      // Per-dataset (NOT global) — payload 402 is dataset-quota signal
      const state = governor.getFinMindGovernorState()
      expect(state.blockedUntilByDataset.news).toBeGreaterThan(Date.now())
      expect(state.globalBlockedUntil).toBe(0)
    })
  })
})
