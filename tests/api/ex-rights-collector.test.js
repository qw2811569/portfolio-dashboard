// @vitest-environment node
// @ts-check
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { queryFinMindDataset } = vi.hoisted(() => ({
  queryFinMindDataset: vi.fn(),
}))

vi.mock('../../api/_lib/finmind-governor.js', () => ({
  queryFinMindDataset,
}))

vi.mock('../../src/lib/cronLastSuccess.js', () => ({
  markCronOutcome: vi.fn().mockResolvedValue(undefined),
}))

import {
  collectExRights,
  parseTpexExRightsRows,
  parseTwseExRightsRows,
} from '../../api/_lib/ex-rights-collector.js'
import { parseTwseSummary } from '../../api/_lib/quantity-action-certificates.js'
import { parseTpexBulletin } from '../../api/_lib/adapters/tpex-corporate-actions.js'
import { readExRightsSnapshot, writeExRightsSnapshot } from '../../api/_lib/ex-rights-store.js'
import { createExRightsHandler } from '../../api/ex-rights.js'
import { runDailyEventsJob } from '../../api/cron/collect-daily-events.js'
import { runCollectExRightsCli } from '../../scripts/collect-ex-rights.mjs'

const FIXTURE_DIR = path.resolve(process.cwd(), 'tests/fixtures/corporate-actions')
const TWT48U_PATH = path.resolve(
  process.cwd(),
  'tests/fixtures/event-calendar/twt48u-20261223.json'
)

function jsonResponse(payload, status = 200) {
  const raw = typeof payload === 'string' ? payload : JSON.stringify(payload)
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => raw,
    json: async () => JSON.parse(raw),
  }
}

function createMockRes() {
  return {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code
      return this
    },
    json(body) {
      this.payload = body
      return this
    },
    setHeader() {},
    end() {},
  }
}

describe('ex-rights collector, store, API, CLI, and daily-events hook', () => {
  const originalFetch = globalThis.fetch
  let tempDir = ''
  let savedLocalOnly
  let savedDataDir
  let savedCronLockDir
  let savedNodeEnv
  let twt49uRaw = ''
  let twt49uDetail1773Raw = ''
  let exdailyq2024Raw = ''
  let exdailyq2026Raw = ''
  let twt48uRaw = ''

  beforeEach(async () => {
    vi.clearAllMocks()
    queryFinMindDataset.mockResolvedValue([])
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pd87-ex-rights-'))
    twt49uRaw = await fs.readFile(path.join(FIXTURE_DIR, 'twse/twt49u-2025-06.json'), 'utf8')
    twt49uDetail1773Raw = await fs.readFile(
      path.join(FIXTURE_DIR, 'twse/twt49u-detail-1773-2025-06-13.json'),
      'utf8'
    )
    exdailyq2024Raw = await fs.readFile(
      path.join(FIXTURE_DIR, 'tpex/exdailyq-2024-12-26.json'),
      'utf8'
    )
    exdailyq2026Raw = await fs.readFile(
      path.join(FIXTURE_DIR, 'tpex/exdailyq-2026-08-14.json'),
      'utf8'
    )
    twt48uRaw = await fs.readFile(TWT48U_PATH, 'utf8')

    savedLocalOnly = process.env.PD_STORAGE_LOCAL_ONLY
    savedDataDir = process.env.STORAGE_LOCAL_DATA_DIR
    savedCronLockDir = process.env.CRON_LOCK_DIR
    savedNodeEnv = process.env.NODE_ENV
    process.env.PD_STORAGE_LOCAL_ONLY = '1'
    process.env.STORAGE_LOCAL_DATA_DIR = tempDir
    process.env.CRON_LOCK_DIR = path.join(tempDir, 'locks')
    process.env.NODE_ENV = 'test'
  })

  afterEach(async () => {
    globalThis.fetch = originalFetch
    if (savedLocalOnly === undefined) delete process.env.PD_STORAGE_LOCAL_ONLY
    else process.env.PD_STORAGE_LOCAL_ONLY = savedLocalOnly
    if (savedDataDir === undefined) delete process.env.STORAGE_LOCAL_DATA_DIR
    else process.env.STORAGE_LOCAL_DATA_DIR = savedDataDir
    if (savedCronLockDir === undefined) delete process.env.CRON_LOCK_DIR
    else process.env.CRON_LOCK_DIR = savedCronLockDir
    if (savedNodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = savedNodeEnv
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('parses real TWSE TWT49U + detail and TPEx exDailyQ fixtures accurately', async () => {
    const twseParsed = parseTwseSummary('TWT49U', JSON.parse(twt49uRaw), {
      startDate: '2025-06-01',
      endDate: '2025-06-30',
    })
    expect(twseParsed.status).toBe('ok')
    const detailCalls = []
    const sleeps = []
    const { rows: twseRows } = await parseTwseExRightsRows(twseParsed, {
      heldCodes: new Set(['1773']),
      fetchDetail: async (url) => {
        detailCalls.push(url)
        return { ok: true, payload: JSON.parse(twt49uDetail1773Raw) }
      },
      detailDelayMs: 3000,
      sleep: async (ms) => sleeps.push(ms),
    })

    // Detail fetched ONLY for held code 1773 (not 1605, 6423, 2545, 3311...)
    expect(detailCalls).toHaveLength(1)
    expect(detailCalls[0]).toContain('STK_NO=1773')
    expect(sleeps).toHaveLength(0)

    const row1598 = twseRows.find((r) => r.code === '1598')
    expect(row1598).toEqual({
      market: 'twse',
      code: '1598',
      date: '2025-06-02',
      kind: 'cash',
      cashPerShare: 0.5,
      stockPerThousand: null,
    })

    const row1773 = twseRows.find((r) => r.code === '1773')
    expect(row1773).toEqual({
      market: 'twse',
      code: '1773',
      date: '2025-06-13',
      kind: 'both',
      cashPerShare: 2.5,
      stockPerThousand: 200,
    })

    const row1605 = twseRows.find((r) => r.code === '1605')
    expect(row1605).toEqual({
      market: 'twse',
      code: '1605',
      date: '2025-06-04',
      kind: 'unknown',
      cashPerShare: null,
      stockPerThousand: null,
    })

    // Rights-issue-only & unreadable numbers become null (never 0)
    const fakeSummary = {
      status: 'ok',
      fields: ['資料日期', '股票代號', '權/息', '權值+息值', '詳細資料'],
      rows: [
        ['114年06月10日', '2330', '權', '1.0', '2330,20250610'],
        ['114年06月11日', '2317', '息', 'N/A', '2317,20250611'],
        ['114年06月12日', '2454', '權', '2.0', '2454,20250612'],
      ],
    }
    const syntheticSleeps = []
    const { rows: syntheticRows } = await parseTwseExRightsRows(fakeSummary, {
      heldCodes: new Set(['2330', '2454']),
      fetchDetail: async (url) => {
        if (url.includes('STK_NO=2330')) {
          return {
            ok: true,
            payload: {
              stat: 'ok',
              fields: [
                '(每股配發現金股利)除息',
                'A. 按普通股股東持股比例每千股無償配股',
                'C. (有償) 現金增資',
                '按股東持股比例每千股認購',
              ],
              data: [['', '0 股', '5000 股', '10.00000000 股']],
            },
          }
        }
        return {
          ok: true,
          payload: {
            stat: 'ok',
            fields: [
              '(每股配發現金股利)除息',
              'A. 按普通股股東持股比例每千股無償配股',
              'C. (有償) 現金增資',
              '按股東持股比例每千股認購',
            ],
            data: [['', 'bad', '0 股', '0 股']],
          },
        }
      },
      detailDelayMs: 3000,
      sleep: async (ms) => syntheticSleeps.push(ms),
    })
    expect(syntheticSleeps).toEqual([3000])
    expect(syntheticRows.find((r) => r.code === '2330')).toEqual({
      market: 'twse',
      code: '2330',
      date: '2025-06-10',
      kind: 'rights-issue',
      cashPerShare: null,
      stockPerThousand: null,
    })
    expect(syntheticRows.find((r) => r.code === '2317')).toEqual({
      market: 'twse',
      code: '2317',
      date: '2025-06-11',
      kind: 'cash',
      cashPerShare: null,
      stockPerThousand: null,
    })
    expect(syntheticRows.find((r) => r.code === '2454')).toEqual({
      market: 'twse',
      code: '2454',
      date: '2025-06-12',
      kind: 'unknown',
      cashPerShare: null,
      stockPerThousand: null,
    })

    // TPEx 2024-12-26 (both cash & decimal stock)
    const tpex2024 = parseTpexBulletin('exDailyQ', JSON.parse(exdailyq2024Raw), {
      startDate: '2024-12-26',
      endDate: '2024-12-26',
    })
    expect(tpex2024.status).toBe('ok')
    expect(parseTpexExRightsRows(tpex2024).rows).toEqual([
      {
        market: 'tpex',
        code: '5543',
        date: '2024-12-26',
        kind: 'both',
        cashPerShare: 0.09401978,
        stockPerThousand: 28.20593851,
      },
    ])

    // TPEx 2026-08-14 (stock-only & cash-only)
    const tpex2026 = parseTpexBulletin('exDailyQ', JSON.parse(exdailyq2026Raw), {
      startDate: '2026-08-14',
      endDate: '2026-08-14',
    })
    expect(tpex2026.status).toBe('ok')
    expect(parseTpexExRightsRows(tpex2026).rows).toEqual([
      {
        market: 'tpex',
        code: '5314',
        date: '2026-08-14',
        kind: 'stock',
        cashPerShare: null,
        stockPerThousand: 3157.02936097,
      },
      {
        market: 'tpex',
        code: '6179',
        date: '2026-08-14',
        kind: 'cash',
        cashPerShare: 0.5,
        stockPerThousand: null,
      },
      {
        market: 'tpex',
        code: '6188',
        date: '2026-08-14',
        kind: 'cash',
        cashPerShare: 0.8,
        stockPerThousand: null,
      },
    ])
  })

  it('Test 1: treats TWSE no-data message as empty ok: true', async () => {
    const fetchImpl = vi.fn(async (url) => {
      if (String(url).includes('TWT49U')) {
        return jsonResponse({ stat: '很抱歉，沒有符合條件的資料!' })
      }
      return jsonResponse({
        date: '20261220~20261226',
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
    })

    const out = await collectExRights({
      startDate: '2026-12-20',
      endDate: '2026-12-26',
      portfolioIds: ['me'],
      loadPortfolioHoldings: async () => [],
      resolveStartDate: async () => ({ date: '2026-12-01', exact: true }),
      fetchImpl,
      now: new Date('2026-12-26T16:10:00+08:00'),
    })

    expect(out.sources.twse.ok).toBe(true)
    expect(out.sources.twse.through).toBe('2026-12-26')
    expect(out.sources.twse.why).toBeNull()
    expect(out.counts.twse).toBe(0)
    expect(out.wrote).toBe(true)
  })

  it('Test 2: partial failure saves TPEx, preserves TWSE old rows & through, and does not fail daily events', async () => {
    await writeExRightsSnapshot({
      results: [
        {
          market: 'twse',
          code: '2330',
          date: '2026-08-01',
          kind: 'cash',
          cashPerShare: 4,
          stockPerThousand: null,
        },
      ],
      sources: {
        twse: {
          through: '2026-08-10',
          fetchedAt: '2026-08-10T08:10:00.000Z',
          ok: true,
          why: null,
        },
        tpex: {
          through: '2026-08-10',
          fetchedAt: '2026-08-10T08:10:00.000Z',
          ok: true,
          why: null,
        },
      },
      startDateByPortfolio: { me: '2026-07-01' },
    })

    const fetchImpl = vi.fn(async (url) => {
      if (String(url).includes('TWT49U')) {
        return jsonResponse('server error', 500)
      }
      return jsonResponse(exdailyq2026Raw)
    })

    const out = await collectExRights({
      startDate: '2026-08-14',
      endDate: '2026-08-14',
      portfolioIds: ['me'],
      loadPortfolioHoldings: async () => [],
      resolveStartDate: async () => ({ date: '2026-12-01', exact: true }),
      fetchImpl,
      now: new Date('2026-08-14T16:10:00+08:00'),
    })

    expect(out.wrote).toBe(true)
    const saved = await readExRightsSnapshot()
    expect(saved.sources.twse.ok).toBe(false)
    expect(saved.sources.twse.through).toBe('2026-08-10')
    expect(saved.sources.twse.why).toContain('500')
    expect(saved.sources.tpex.ok).toBe(true)
    expect(saved.sources.tpex.through).toBe('2026-08-14')
    expect(saved.results.find((r) => r.market === 'twse' && r.code === '2330')).toBeTruthy()
    expect(saved.results.find((r) => r.market === 'tpex' && r.code === '5314')).toBeTruthy()

    // PD-102 T1: runDailyEventsJob fails (500 / ok:false) when collectExRights throws,
    // while still persisting the collected daily-events snapshot for same-day retry.
    globalThis.fetch = vi.fn(async (input) => {
      if (String(input).includes('TWT48U')) return jsonResponse(twt48uRaw)
      return jsonResponse({}, 503)
    })
    const dailyRes = await runDailyEventsJob({
      stockCodes: ['2330'],
      today: new Date('2026-12-28T16:10:00+08:00'),
      dataDir: tempDir,
      blobToken: '',
      collectExRightsImpl: async () => {
        throw new Error('ex-rights boom')
      },
    })
    expect(dailyRes.status).toBe(500)
    expect(dailyRes.body.ok).toBe(false)
    expect(dailyRes.body.exRights.twse.ok).toBe(false)
    expect(dailyRes.body.exRights.tpex.ok).toBe(false)
  })

  it('Test 3: deduplicates same (market, code, date) with new overwriting old and keeps rows older than 10 days', async () => {
    await writeExRightsSnapshot({
      results: [
        {
          market: 'twse',
          code: '2330',
          date: '2026-08-01',
          kind: 'cash',
          cashPerShare: 3.5,
          stockPerThousand: null,
        },
        {
          market: 'tpex',
          code: '6179',
          date: '2026-08-14',
          kind: 'cash',
          cashPerShare: 0.1,
          stockPerThousand: null,
        },
      ],
      sources: {
        twse: { through: '2026-08-10', fetchedAt: '2026-08-10T08:10:00.000Z', ok: true, why: null },
        tpex: { through: '2026-08-10', fetchedAt: '2026-08-10T08:10:00.000Z', ok: true, why: null },
      },
      startDateByPortfolio: { me: '2026-07-01' },
    })

    const fetchImpl = vi.fn(async (url) => {
      if (String(url).includes('TWT49U')) {
        return jsonResponse({ stat: '很抱歉，沒有符合條件的資料!' })
      }
      return jsonResponse(exdailyq2026Raw)
    })

    await collectExRights({
      startDate: '2026-08-14',
      endDate: '2026-08-14',
      portfolioIds: ['me'],
      loadPortfolioHoldings: async () => [],
      resolveStartDate: async () => ({ date: '2026-09-01', exact: true }),
      fetchImpl,
      now: new Date('2026-08-14T16:10:00+08:00'),
    })

    const saved = await readExRightsSnapshot()
    const matches6179 = saved.results.filter(
      (r) => r.market === 'tpex' && r.code === '6179' && r.date === '2026-08-14'
    )
    expect(matches6179).toHaveLength(1)
    expect(matches6179[0].cashPerShare).toBe(0.5)
    expect(saved.results.find((r) => r.code === '2330' && r.date === '2026-08-01')).toBeTruthy()
  })

  it('Test 4: pins valid startDate for me once and retries resolution when previously null', async () => {
    const resolveStartDate = vi
      .fn()
      .mockResolvedValueOnce({ date: null, exact: false })
      .mockResolvedValueOnce({ date: '2026-08-05', exact: true })
      .mockResolvedValue({ date: '2026-12-01', exact: true })

    const emptyFetch = async (url) => {
      if (String(url).includes('TWT49U')) {
        return jsonResponse({ stat: '很抱歉，沒有符合條件的資料!' })
      }
      return jsonResponse({
        date: '20260801~20260810',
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
    }

    await collectExRights({
      startDate: '2026-08-01',
      endDate: '2026-08-10',
      loadPortfolioHoldings: async () => [],
      resolveStartDate,
      fetchImpl: emptyFetch,
      now: new Date('2026-08-10T16:10:00+08:00'),
    })

    let saved = await readExRightsSnapshot()
    expect(saved.startDateByPortfolio).toEqual({ me: null })
    expect(resolveStartDate).toHaveBeenCalledTimes(1)

    await collectExRights({
      startDate: '2026-08-01',
      endDate: '2026-08-10',
      loadPortfolioHoldings: async () => [{ code: '2330', qty: 2000 }],
      resolveStartDate,
      fetchImpl: emptyFetch,
      now: new Date('2026-08-11T16:10:00+08:00'),
    })

    saved = await readExRightsSnapshot()
    expect(saved.startDateByPortfolio).toEqual({ me: '2026-08-05' })
    expect(resolveStartDate).toHaveBeenCalledTimes(2)

    await collectExRights({
      startDate: '2026-08-01',
      endDate: '2026-08-10',
      loadPortfolioHoldings: async () => [{ code: '2317', qty: 1000 }],
      resolveStartDate,
      fetchImpl: emptyFetch,
      now: new Date('2026-08-12T16:10:00+08:00'),
    })

    saved = await readExRightsSnapshot()
    expect(saved.startDateByPortfolio).toEqual({ me: '2026-08-05' })
    expect(resolveStartDate).toHaveBeenCalledTimes(2)
  })

  it('API: handles missing snapshot, strict startDate filter, code filter, validation, and errors', async () => {
    const handler = createExRightsHandler({
      readSnapshot: async () => null,
    })

    const badMethodRes = createMockRes()
    await handler({ method: 'POST', query: { portfolioId: 'me' } }, badMethodRes)
    expect(badMethodRes.statusCode).toBe(405)

    const missingIdRes = createMockRes()
    await handler({ method: 'GET', query: {} }, missingIdRes)
    expect(missingIdRes.statusCode).toBe(400)

    const missingRes = createMockRes()
    await handler({ method: 'GET', query: { portfolioId: 'me', codes: '2330' } }, missingRes)
    expect(missingRes.statusCode).toBe(200)
    expect(missingRes.payload.status).toBe('missing')

    const unregisteredRes = createMockRes()
    await handler(
      { method: 'GET', query: { portfolioId: 'custom-user-pf', codes: '2330' } },
      unregisteredRes
    )
    expect(unregisteredRes.statusCode).toBe(200)
    expect(unregisteredRes.payload).toEqual({
      status: 'ready',
      portfolioId: 'custom-user-pf',
      startDate: null,
      results: [],
      sources: { twse: null, tpex: null },
    })

    const readSpy = vi.fn(async () => ({
      results: [
        {
          market: 'twse',
          code: '2330',
          date: '2026-08-01',
          kind: 'cash',
          cashPerShare: 3.5,
          stockPerThousand: null,
        },
        {
          market: 'twse',
          code: '2330',
          date: '2026-08-02',
          kind: 'cash',
          cashPerShare: 4,
          stockPerThousand: null,
        },
        {
          market: 'twse',
          code: '2317',
          date: '2026-08-05',
          kind: 'cash',
          cashPerShare: 5,
          stockPerThousand: null,
        },
      ],
      sources: {
        twse: { through: '2026-08-10', fetchedAt: '2026-08-10T08:10:00Z', ok: true, why: null },
        tpex: { through: '2026-08-10', fetchedAt: '2026-08-10T08:10:00Z', ok: true, why: null },
      },
      startDateByPortfolio: { me: '2026-08-01', 9990: '2026-08-01' },
    }))
    const readyHandler = createExRightsHandler({ readSnapshot: readSpy })

    for (const nonMe of ['9990', 'demoinsider', 'p-custom']) {
      const nonMeRes = createMockRes()
      await readyHandler({ method: 'GET', query: { portfolioId: nonMe, codes: '2330' } }, nonMeRes)
      expect(nonMeRes.statusCode).toBe(200)
      expect(nonMeRes.payload).toEqual({
        status: 'ready',
        portfolioId: nonMe,
        startDate: null,
        results: [],
        sources: { twse: null, tpex: null },
      })
    }
    expect(readSpy).toHaveBeenCalledTimes(0)

    const readyRes = createMockRes()
    await readyHandler({ method: 'GET', query: { portfolioId: 'me', codes: '2330' } }, readyRes)
    expect(readSpy).toHaveBeenCalledTimes(1)
    expect(readyRes.statusCode).toBe(200)
    expect(readyRes.payload.status).toBe('ready')
    expect(readyRes.payload.startDate).toBe('2026-08-01')
    expect(readyRes.payload.results.map((r) => `${r.code}:${r.date}`)).toEqual(['2330:2026-08-02'])

    const errorLogs = []
    const errorHandler = createExRightsHandler({
      readSnapshot: async () => {
        throw new Error('disk fail')
      },
      logger: {
        error: (...args) => errorLogs.push(args.map(String).join(' ')),
      },
    })
    const errRes = createMockRes()
    await errorHandler({ method: 'GET', query: { portfolioId: 'me', codes: '2330' } }, errRes)
    expect(errRes.statusCode).toBe(503)
    expect(errRes.payload).toEqual({
      error: 'Ex-rights storage unavailable',
      code: 'ex_rights_unavailable',
    })
    expect(errorLogs).toHaveLength(1)
    expect(errorLogs[0]).toContain('[ex-rights] read failed:')
    expect(errorLogs[0]).not.toContain('2330')
  })

  it('CLI: supports --dry-run, defaults --from to startDate+1, and never prints stock codes', async () => {
    await writeExRightsSnapshot({
      results: [],
      sources: {
        twse: { through: '2026-08-10', fetchedAt: '2026-08-10T08:10:00Z', ok: true, why: null },
        tpex: { through: '2026-08-10', fetchedAt: '2026-08-10T08:10:00Z', ok: true, why: null },
      },
      startDateByPortfolio: { me: '2026-08-13' },
    })

    const logs = []
    const requestedUrls = []
    const report = await runCollectExRightsCli(['--dry-run'], {
      now: new Date('2026-08-14T16:10:00+08:00'),
      loadPortfolioHoldings: async () => [{ code: '2330', qty: 1000 }],
      logger: { log: (msg) => logs.push(String(msg)), error: (msg) => logs.push(String(msg)) },
      fetchImpl: async (url) => {
        requestedUrls.push(String(url))
        if (String(url).includes('TWT49U')) {
          return jsonResponse({ stat: '很抱歉，沒有符合條件的資料!' })
        }
        return jsonResponse(exdailyq2026Raw)
      },
    })

    expect(
      requestedUrls.some((u) => u.includes('startDate=20260814') && u.includes('endDate=20260814'))
    ).toBe(true)
    expect(report.wrote).toBe(false)
    const saved = await readExRightsSnapshot()
    expect(saved.results).toHaveLength(0)

    const output = logs.join('\n')
    expect(output).toContain('twse')
    expect(output).toContain('tpex')
    expect(output).toContain('2026-08-14(Fri)')
    expect(output).not.toMatch(/\b(?:2330|5314|6179|6188)\b/)
  })

  it('CLI fresh run: resolves startDate when snapshot is absent and fetches from startDate+1', async () => {
    const requestedUrls = []
    const report = await runCollectExRightsCli(['--dry-run'], {
      now: new Date('2026-12-31T18:00:00+08:00'),
      loadPortfolioHoldings: async () => [{ code: '2330', qty: 1000 }],
      resolveStartDate: async (id) => ({ date: id === 'me' ? '2026-11-20' : null, exact: true }),
      logger: { log: () => {}, error: () => {} },
      fetchImpl: async (url) => {
        requestedUrls.push(String(url))
        if (String(url).includes('TWT49U')) {
          return jsonResponse({ stat: '很抱歉，沒有符合條件的資料!' })
        }
        return jsonResponse({
          date: '20261121~20261231',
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
      },
    })
    expect(
      requestedUrls.some((u) => u.includes('startDate=20261121') && u.includes('endDate=20261231'))
    ).toBe(true)
    expect(report.wrote).toBe(false)
  })

  it('Note 1-1: never overwrites known rows with unknown or null-amount cash', async () => {
    await writeExRightsSnapshot({
      results: [
        {
          market: 'twse',
          code: '2330',
          date: '2026-08-20',
          kind: 'stock',
          cashPerShare: null,
          stockPerThousand: 50,
        },
        {
          market: 'twse',
          code: '2317',
          date: '2026-08-12',
          kind: 'cash',
          cashPerShare: 3.5,
          stockPerThousand: null,
        },
        {
          market: 'twse',
          code: '2454',
          date: '2026-08-15',
          kind: 'cash',
          cashPerShare: 3.5,
          stockPerThousand: null,
        },
      ],
      sources: {
        twse: { through: '2026-08-25', fetchedAt: '2026-08-25T08:10:00Z', ok: true, why: null },
        tpex: { through: '2026-08-25', fetchedAt: '2026-08-25T08:10:00Z', ok: true, why: null },
      },
      startDateByPortfolio: { me: '2026-07-01' },
    })

    await collectExRights({
      startDate: '2026-08-10',
      endDate: '2026-08-25',
      heldCodes: new Set([]),
      portfolioIds: ['me'],
      loadPortfolioHoldings: async () => [],
      fetchImpl: async (url) => {
        if (String(url).includes('TWT49U')) {
          return jsonResponse({
            stat: 'OK',
            strDate: '20260810',
            endDate: '20260825',
            fields: [
              '資料日期',
              '股票代號',
              '除權息前收盤價',
              '除權息參考價',
              '權/息',
              '權值+息值',
              '詳細資料',
            ],
            data: [
              ['115年08月20日', '2330', '1000', '950', '權', '50', '2330,20260820'],
              ['115年08月12日', '2317', '150', '146.5', '息', 'N/A', '2317,20260812'],
              ['115年08月15日', '2454', '1200', '1196', '息', '4.0', '2454,20260815'],
            ],
          })
        }
        return jsonResponse({
          date: '20260810~20260825',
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
      },
      now: new Date('2026-08-25T16:10:00+08:00'),
    })

    const saved = await readExRightsSnapshot()
    expect(saved.results.find((r) => r.code === '2330')).toEqual({
      market: 'twse',
      code: '2330',
      date: '2026-08-20',
      kind: 'stock',
      cashPerShare: null,
      stockPerThousand: 50,
    })
    expect(saved.results.find((r) => r.code === '2317')).toEqual({
      market: 'twse',
      code: '2317',
      date: '2026-08-12',
      kind: 'cash',
      cashPerShare: 3.5,
      stockPerThousand: null,
    })
    expect(saved.results.find((r) => r.code === '2454')).toEqual({
      market: 'twse',
      code: '2454',
      date: '2026-08-15',
      kind: 'cash',
      cashPerShare: 4,
      stockPerThousand: null,
    })
  })

  it('Note 1-3: tracks continuous from per market across connected, abutting, disconnected, and failed runs', async () => {
    const emptyFetch = (start, end) => async (url) => {
      if (String(url).includes('TWT49U')) {
        return jsonResponse({ stat: '很抱歉，沒有符合條件的資料!' })
      }
      return jsonResponse({
        date: `${start.replaceAll('-', '')}~${end.replaceAll('-', '')}`,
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
    }

    // Initial run
    await collectExRights({
      startDate: '2026-07-19',
      endDate: '2026-08-10',
      portfolioIds: ['me'],
      loadPortfolioHoldings: async () => [],
      resolveStartDate: async () => ({ date: '2026-07-18', exact: true }),
      fetchImpl: emptyFetch('2026-07-19', '2026-08-10'),
      now: new Date('2026-08-10T16:10:00+08:00'),
    })
    let saved = await readExRightsSnapshot()
    expect(saved.sources.twse.from).toBe('2026-07-19')
    expect(saved.sources.twse.through).toBe('2026-08-10')
    expect(saved.sources.tpex.from).toBe('2026-07-19')

    // Overlapping run keeps earlier from
    await collectExRights({
      startDate: '2026-08-05',
      endDate: '2026-08-14',
      portfolioIds: ['me'],
      loadPortfolioHoldings: async () => [],
      fetchImpl: emptyFetch('2026-08-05', '2026-08-14'),
      now: new Date('2026-08-14T16:10:00+08:00'),
    })
    saved = await readExRightsSnapshot()
    expect(saved.sources.twse.from).toBe('2026-07-19')
    expect(saved.sources.twse.through).toBe('2026-08-14')

    // Abutting next-day run keeps earlier from
    await collectExRights({
      startDate: '2026-08-15',
      endDate: '2026-08-20',
      portfolioIds: ['me'],
      loadPortfolioHoldings: async () => [],
      fetchImpl: emptyFetch('2026-08-15', '2026-08-20'),
      now: new Date('2026-08-20T16:10:00+08:00'),
    })
    saved = await readExRightsSnapshot()
    expect(saved.sources.twse.from).toBe('2026-07-19')
    expect(saved.sources.twse.through).toBe('2026-08-20')

    // Failed TWSE run preserves both old from and old through; TPEx forward-disconnected run ALSO preserves old range
    await collectExRights({
      startDate: '2026-09-01',
      endDate: '2026-09-10',
      loadPortfolioHoldings: async () => [],
      fetchImpl: async (url) => {
        if (String(url).includes('TWT49U')) return jsonResponse('boom', 500)
        return jsonResponse({
          date: '20260901~20260910',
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
      },
      now: new Date('2026-09-10T16:10:00+08:00'),
    })
    saved = await readExRightsSnapshot()
    expect(saved.sources.twse.ok).toBe(false)
    expect(saved.sources.twse.from).toBe('2026-07-19')
    expect(saved.sources.twse.through).toBe('2026-08-20')
    expect(saved.sources.tpex.ok).toBe(true)
    expect(saved.sources.tpex.from).toBe('2026-07-19')
    expect(saved.sources.tpex.through).toBe('2026-08-20')

    // m1: backward-disconnected run merges rows but preserves old from/through
    await collectExRights({
      startDate: '2026-07-01',
      endDate: '2026-07-10',
      loadPortfolioHoldings: async () => [],
      fetchImpl: emptyFetch('2026-07-01', '2026-07-10'),
      now: new Date('2026-09-11T16:10:00+08:00'),
    })
    saved = await readExRightsSnapshot()
    expect(saved.sources.tpex.from).toBe('2026-07-19')
    expect(saved.sources.tpex.through).toBe('2026-08-20')

    // m1: backward-abutting run pulls from earlier while keeping through
    await collectExRights({
      startDate: '2026-07-02',
      endDate: '2026-07-18',
      loadPortfolioHoldings: async () => [],
      fetchImpl: emptyFetch('2026-07-02', '2026-07-18'),
      now: new Date('2026-09-12T16:10:00+08:00'),
    })
    saved = await readExRightsSnapshot()
    expect(saved.sources.tpex.from).toBe('2026-07-02')
    expect(saved.sources.tpex.through).toBe('2026-08-20')
  })

  it('M2: keeps startDate null without calling resolveStartDate when owner holdings cannot be read', async () => {
    const emptyFetch = async (url) => {
      if (String(url).includes('TWT49U')) {
        return jsonResponse({ stat: '很抱歉，沒有符合條件的資料!' })
      }
      return jsonResponse({
        date: '20260801~20260810',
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
    }
    const resolveStartDate = vi.fn(async () => ({ date: '2026-07-15', exact: true }))
    const badLoaders = [
      async () => {
        throw new Error('disk unavailable')
      },
      async () => null,
      async () => ({ status: 'unreadable', holdings: [] }),
      async () => ({ status: 'missing', holdings: [] }),
    ]

    for (const loader of badLoaders) {
      await collectExRights({
        startDate: '2026-08-01',
        endDate: '2026-08-10',
        loadPortfolioHoldings: loader,
        resolveStartDate,
        fetchImpl: emptyFetch,
        now: new Date('2026-08-10T16:10:00+08:00'),
      })
      const saved = await readExRightsSnapshot()
      expect(saved.startDateByPortfolio.me).toBeNull()
    }
    expect(resolveStartDate).toHaveBeenCalledTimes(0)

    // Genuine empty list (readable, 0 holdings) IS allowed to resolve
    await collectExRights({
      startDate: '2026-08-01',
      endDate: '2026-08-10',
      loadPortfolioHoldings: async () => [],
      resolveStartDate,
      fetchImpl: emptyFetch,
      now: new Date('2026-08-11T16:10:00+08:00'),
    })
    const savedAfterEmpty = await readExRightsSnapshot()
    expect(savedAfterEmpty.startDateByPortfolio.me).toBe('2026-07-15')
    expect(resolveStartDate).toHaveBeenCalledTimes(1)
  })

  it('M4: marks unknown when rawKind expects cash/stock but field is unreadable, preserving prior known row', async () => {
    await writeExRightsSnapshot({
      results: [
        {
          market: 'twse',
          code: '2330',
          date: '2026-08-20',
          kind: 'both',
          cashPerShare: 2.5,
          stockPerThousand: 200,
        },
        {
          market: 'twse',
          code: '2317',
          date: '2026-08-20',
          kind: 'both',
          cashPerShare: 1.5,
          stockPerThousand: 50,
        },
      ],
      sources: {
        twse: {
          from: '2026-08-01',
          through: '2026-08-20',
          fetchedAt: '2026-08-20T08:10:00Z',
          ok: true,
          why: null,
        },
        tpex: {
          from: '2026-08-01',
          through: '2026-08-20',
          fetchedAt: '2026-08-20T08:10:00Z',
          ok: true,
          why: null,
        },
      },
      startDateByPortfolio: { me: '2026-07-01' },
    })

    const twseSummary = {
      status: 'ok',
      fields: ['資料日期', '股票代號', '權/息', '權值+息值', '詳細資料'],
      rows: [
        // 2330: 權息, cash readable, stock unreadable -> unknown
        ['115年08月20日', '2330', '權息', '3.0', '2330,20260820'],
        // 2317: 權息, cash unreadable, stock readable -> unknown
        ['115年08月20日', '2317', '權息', '3.0', '2317,20260820'],
        // 2454: 權息, explicit official 0 股 stock -> updates to cash
        ['115年08月20日', '2454', '權息', '2.5', '2454,20260820'],
        // 0050: 權, stock unreadable even with rights issue -> unknown
        ['115年08月20日', '0050', '權', '1.0', '0050,20260820'],
      ],
    }
    const detailFields = [
      '股票代號',
      '(每股配發現金股利)除息',
      'A. 按普通股股東持股比例每千股無償配股',
      'C. (有償) 現金增資',
      '按股東持股比例每千股認購',
    ]
    const detailMap = {
      2330: [['2330', '2.5 元／股', '', '0 股', '0 股']],
      2317: [['2317', '', '50 股', '0 股', '0 股']],
      2454: [['2454', '2.5 元／股', '0 股', '0 股', '0 股']],
      '0050': [['0050', '0 元／股', '--', '1000 股', '10 股']],
    }
    const { rows: parsedTwse } = await parseTwseExRightsRows(twseSummary, {
      heldCodes: new Set(['2330', '2317', '2454', '0050']),
      detailDelayMs: 0,
      fetchDetail: async (url) => {
        const code = new URL(url).searchParams.get('STK_NO')
        return { ok: true, payload: { stat: 'ok', fields: detailFields, data: detailMap[code] } }
      },
    })
    expect(parsedTwse.find((r) => r.code === '2330').kind).toBe('unknown')
    expect(parsedTwse.find((r) => r.code === '2317').kind).toBe('unknown')
    expect(parsedTwse.find((r) => r.code === '2454')).toEqual({
      market: 'twse',
      code: '2454',
      date: '2026-08-20',
      kind: 'cash',
      cashPerShare: 2.5,
      stockPerThousand: null,
    })
    expect(parsedTwse.find((r) => r.code === '0050').kind).toBe('unknown')

    // TPEx 除權息 with unreadable cash -> unknown (not downgraded to stock)
    const { rows: tpexRows } = parseTpexExRightsRows({
      status: 'ok',
      fields: [
        '除權息日期',
        '代號',
        '現金股利',
        '每仟股無償配股',
        '現金增資股數',
        '按持股比例仟股認購',
        '權/息',
      ],
      rows: [['115/08/20', '2330', '', '28.2', '0', '0', '除權息']],
    })
    expect(tpexRows[0].kind).toBe('unknown')

    // End-to-end merge keeps previous known both row when new detail has unreadable stock
    await collectExRights({
      startDate: '2026-08-20',
      endDate: '2026-08-20',
      heldCodes: new Set(['2330', '2317']),
      detailDelayMs: 0,
      fetchImpl: async (url) => {
        const s = String(url)
        if (s.includes('TWT49UDetail')) {
          const code = new URL(s).searchParams.get('STK_NO')
          return jsonResponse({ stat: 'ok', fields: detailFields, data: detailMap[code] })
        }
        if (s.includes('TWT49U')) {
          return jsonResponse({
            stat: 'OK',
            strDate: '20260820',
            endDate: '20260820',
            fields: [
              '資料日期',
              '股票代號',
              '除權息前收盤價',
              '除權息參考價',
              '權/息',
              '權值+息值',
              '詳細資料',
            ],
            data: twseSummary.rows
              .slice(0, 2)
              .map((r) => [r[0], r[1], '100', '97', r[2], r[3], r[4]]),
          })
        }
        return jsonResponse({
          date: '20260820~20260820',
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
      },
      now: new Date('2026-08-20T16:10:00+08:00'),
    })
    const saved = await readExRightsSnapshot()
    expect(saved.results.find((r) => r.code === '2330')).toEqual({
      market: 'twse',
      code: '2330',
      date: '2026-08-20',
      kind: 'both',
      cashPerShare: 2.5,
      stockPerThousand: 200,
    })
    expect(saved.results.find((r) => r.code === '2317')).toEqual({
      market: 'twse',
      code: '2317',
      date: '2026-08-20',
      kind: 'both',
      cashPerShare: 1.5,
      stockPerThousand: 50,
    })
  })

  it('M5: marks unknown when TWSE detail URL or payload code/date mismatches summary row', async () => {
    const fetchDetail = vi.fn(async (url) => {
      const code = new URL(url).searchParams.get('STK_NO')
      return {
        ok: true,
        payload: {
          stat: 'ok',
          fields: [
            '股票代號',
            '(每股配發現金股利)除息',
            'A. 按普通股股東持股比例每千股無償配股',
            'C. (有償) 現金增資',
            '按股東持股比例每千股認購',
          ],
          data: [[code === '2454' ? '2317  ' : code, '2.5 元／股', '50 股', '0 股', '0 股']],
        },
      }
    })
    const { rows } = await parseTwseExRightsRows(
      {
        status: 'ok',
        fields: ['資料日期', '股票代號', '權/息', '權值+息值', '詳細資料'],
        rows: [
          ['115年06月13日', '2330', '權息', '3.0', '2317,20260613'],
          ['115年06月13日', '2317', '權息', '3.0', '2317,20260614'],
          ['115年06月13日', '2454', '權息', '3.0', '2454,20260613'],
        ],
      },
      {
        heldCodes: new Set(['2330', '2317', '2454']),
        detailDelayMs: 0,
        fetchDetail,
      }
    )
    // Wrong URL code (2330) and wrong URL date (2317) must not even call fetchDetail
    expect(fetchDetail).toHaveBeenCalledTimes(1)
    expect(String(fetchDetail.mock.calls[0][0])).toContain('STK_NO=2454')
    for (const code of ['2330', '2317', '2454']) {
      expect(rows.find((r) => r.code === code)).toEqual({
        market: 'twse',
        code,
        date: '2026-06-13',
        kind: 'unknown',
        cashPerShare: null,
        stockPerThousand: null,
      })
    }
  })

  it('M6: merges valid rows but marks market ok:false without advancing from/through when any summary row is malformed', async () => {
    await writeExRightsSnapshot({
      results: [],
      sources: {
        twse: {
          from: '2026-08-01',
          through: '2026-08-10',
          fetchedAt: '2026-08-10T08:10:00Z',
          ok: true,
          why: null,
        },
        tpex: {
          from: '2026-08-01',
          through: '2026-08-10',
          fetchedAt: '2026-08-10T08:10:00Z',
          ok: true,
          why: null,
        },
      },
      startDateByPortfolio: { me: '2026-07-01' },
    })

    const out = await collectExRights({
      startDate: '2026-08-11',
      endDate: '2026-08-14',
      loadPortfolioHoldings: async () => [],
      fetchImpl: async (url) => {
        if (String(url).includes('TWT49U')) {
          return jsonResponse({
            stat: 'OK',
            strDate: '20260811',
            endDate: '20260814',
            fields: [
              '資料日期',
              '股票代號',
              '除權息前收盤價',
              '除權息參考價',
              '權/息',
              '權值+息值',
              '詳細資料',
            ],
            data: [
              ['115年08月12日', '2330', '900', '896.5', '息', '3.5', '2330,20260812'],
              ['bad-date', '2317', '150', '149', '息', '1.0', '2317,bad'],
            ],
          })
        }
        return jsonResponse({
          date: '20260811~20260814',
          stat: 'ok',
          tables: [
            {
              totalCount: 2,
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
              data: [
                ['115/08/14', '2454', '聯發科', '2.0', '0', '0', '0', '除息'],
                ['115/08/14', '', '缺代號', '1.0', '0', '0', '0', '除息'],
              ],
            },
          ],
        })
      },
      now: new Date('2026-08-14T16:10:00+08:00'),
    })

    expect(out.wrote).toBe(true)
    const saved = await readExRightsSnapshot()
    expect(saved.results.find((r) => r.market === 'twse' && r.code === '2330')).toBeTruthy()
    expect(saved.results.find((r) => r.market === 'tpex' && r.code === '2454')).toBeTruthy()
    for (const market of ['twse', 'tpex']) {
      expect(saved.sources[market].ok).toBe(false)
      expect(saved.sources[market].from).toBe('2026-08-01')
      expect(saved.sources[market].through).toBe('2026-08-10')
      expect(saved.sources[market].why).toContain('malformed_summary_rows:1')
      expect(saved.sources[market].why).not.toMatch(/\b(?:2330|2317|2454)\b/)
    }
  })

  it('M7: stops fetching TWSE details after 120s budget using injectable clock and marks TWSE ok:false', async () => {
    await writeExRightsSnapshot({
      results: [],
      sources: {
        twse: {
          from: '2026-08-01',
          through: '2026-08-10',
          fetchedAt: '2026-08-10T08:10:00Z',
          ok: true,
          why: null,
        },
        tpex: {
          from: '2026-08-01',
          through: '2026-08-10',
          fetchedAt: '2026-08-10T08:10:00Z',
          ok: true,
          why: null,
        },
      },
      startDateByPortfolio: { me: '2026-07-01' },
    })

    let fakeClock = 0
    const detailCalls = []
    const out = await collectExRights({
      startDate: '2026-08-11',
      endDate: '2026-08-14',
      heldCodes: new Set(['2330', '2317', '2454']),
      detailDelayMs: 0,
      detailBudgetMs: 120_000,
      nowMs: () => fakeClock,
      fetchImpl: async (url) => {
        const s = String(url)
        if (s.includes('TWT49UDetail')) {
          const code = new URL(s).searchParams.get('STK_NO')
          detailCalls.push(code)
          fakeClock += detailCalls.length === 1 ? 70_000 : 60_000
          return jsonResponse({
            stat: 'ok',
            fields: [
              '股票代號',
              '(每股配發現金股利)除息',
              'A. 按普通股股東持股比例每千股無償配股',
              'C. (有償) 現金增資',
              '按股東持股比例每千股認購',
            ],
            data: [[code, '1.0 元／股', '50 股', '0 股', '0 股']],
          })
        }
        if (s.includes('TWT49U')) {
          return jsonResponse({
            stat: 'OK',
            strDate: '20260811',
            endDate: '20260814',
            fields: [
              '資料日期',
              '股票代號',
              '除權息前收盤價',
              '除權息參考價',
              '權/息',
              '權值+息值',
              '詳細資料',
            ],
            data: [
              ['115年08月12日', '2330', '900', '850', '權息', '50', '2330,20260812'],
              ['115年08月12日', '2317', '150', '140', '權息', '10', '2317,20260812'],
              ['115年08月12日', '2454', '1200', '1150', '權息', '50', '2454,20260812'],
            ],
          })
        }
        return jsonResponse({
          date: '20260811~20260814',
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
      },
      now: new Date('2026-08-14T16:10:00+08:00'),
    })

    expect(detailCalls).toEqual(['2330', '2317'])
    expect(out.sources.twse.ok).toBe(false)
    expect(out.sources.twse.why).toContain('detail_budget_exceeded')
    expect(out.sources.twse.why).not.toMatch(/\b(?:2330|2317|2454)\b/)
    expect(out.sources.twse.from).toBe('2026-08-01')
    expect(out.sources.twse.through).toBe('2026-08-10')
    const saved = await readExRightsSnapshot()
    expect(saved.results.find((r) => r.code === '2454').kind).toBe('unknown')
  })

  it('uses 90s summary timeout when window exceeds 31 days and keeps 20s for short windows and details', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout')
    const makeFetch = (startDate, endDate) => async (url) => {
      const s = String(url)
      if (s.includes('TWT49UDetail')) {
        return jsonResponse({
          stat: 'ok',
          fields: [
            '股票代號',
            '(每股配發現金股利)除息',
            'A. 按普通股股東持股比例每千股無償配股',
            'C. (有償) 現金增資',
            '按股東持股比例每千股認購',
          ],
          data: [['2330', '1.0 元／股', '50 股', '0 股', '0 股']],
        })
      }
      if (s.includes('TWT49U')) {
        return jsonResponse({
          stat: 'OK',
          strDate: startDate.replaceAll('-', ''),
          endDate: endDate.replaceAll('-', ''),
          fields: [
            '資料日期',
            '股票代號',
            '除權息前收盤價',
            '除權息參考價',
            '權/息',
            '權值+息值',
            '詳細資料',
          ],
          data: [['115年08月12日', '2330', '900', '850', '權息', '50', '2330,20260812']],
        })
      }
      return jsonResponse({
        date: `${startDate.replaceAll('-', '')}~${endDate.replaceAll('-', '')}`,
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
    }

    try {
      await collectExRights({
        startDate: '2026-08-01',
        endDate: '2026-08-31',
        heldCodes: new Set(['2330']),
        detailDelayMs: 0,
        fetchImpl: makeFetch('2026-08-01', '2026-08-31'),
        now: new Date('2026-08-31T16:10:00+08:00'),
      })
      const shortTimeouts = timeoutSpy.mock.calls.map((args) => args[0])
      expect(shortTimeouts).toEqual([20000, 20000, 20000])

      timeoutSpy.mockClear()
      await collectExRights({
        startDate: '2026-07-01',
        endDate: '2026-12-20',
        heldCodes: new Set(['2330']),
        detailDelayMs: 0,
        fetchImpl: makeFetch('2026-07-01', '2026-12-20'),
        now: new Date('2026-12-20T16:10:00+08:00'),
      })
      const longTimeouts = timeoutSpy.mock.calls.map((args) => args[0])
      expect(longTimeouts).toEqual([90000, 90000, 20000])
    } finally {
      timeoutSpy.mockRestore()
    }
  })

  it('M6-R2: rejects invalid codes, nonexistent dates, and out-of-range dates for both TWSE and TPEx', async () => {
    const baseSources = {
      twse: {
        from: '2026-08-01',
        through: '2026-08-10',
        fetchedAt: '2026-08-10T08:10:00Z',
        ok: true,
        why: null,
      },
      tpex: {
        from: '2026-08-01',
        through: '2026-08-10',
        fetchedAt: '2026-08-10T08:10:00Z',
        ok: true,
        why: null,
      },
    }
    const twseFields = [
      '資料日期',
      '股票代號',
      '除權息前收盤價',
      '除權息參考價',
      '權/息',
      '權值+息值',
      '詳細資料',
    ]
    const tpexFields = [
      '除權息日期',
      '代號',
      '名稱',
      '現金股利',
      '每仟股無償配股',
      '現金增資股數',
      '按持股比例仟股認購',
      '權/息',
    ]
    const badCases = [
      ['115年13月01日', '2317', '115/13/01', '2454'],
      ['115年02月30日', '2317', '115/02/30', '2454'],
      ['115年08月12日', '---', '115/08/12', '---'],
      ['115年08月20日', '2317', '115/08/20', '2454'],
    ]
    for (const [twseDate, twseCode, tpexDate, tpexCode] of badCases) {
      await writeExRightsSnapshot({
        results: [],
        sources: baseSources,
        startDateByPortfolio: { me: '2026-07-01' },
      })
      await collectExRights({
        startDate: '2026-08-11',
        endDate: '2026-08-14',
        loadPortfolioHoldings: async () => [],
        fetchImpl: async (url) => {
          if (String(url).includes('TWT49U')) {
            return jsonResponse({
              stat: 'OK',
              strDate: '20260811',
              endDate: '20260814',
              fields: twseFields,
              data: [
                ['115年08月12日', '2330', '900', '896.5', '息', '3.5', '2330,20260812'],
                [twseDate, twseCode, '150', '149', '息', '1.0', `${twseCode},20260812`],
              ],
            })
          }
          return jsonResponse({
            date: '20260811~20260814',
            stat: 'ok',
            tables: [
              {
                totalCount: 2,
                fields: tpexFields,
                data: [
                  ['115/08/14', '0050', 'ETF', '1.0', '0', '0', '0', '除息'],
                  [tpexDate, tpexCode, '壞列', '1.0', '0', '0', '0', '除息'],
                ],
              },
            ],
          })
        },
        now: new Date('2026-08-14T16:10:00+08:00'),
      })
      const saved = await readExRightsSnapshot()
      expect(saved.results.find((r) => r.market === 'twse' && r.code === '2330')).toBeTruthy()
      expect(saved.results.find((r) => r.market === 'tpex' && r.code === '0050')).toBeTruthy()
      for (const market of ['twse', 'tpex']) {
        expect(saved.sources[market].ok).toBe(false)
        expect(saved.sources[market].through).toBe('2026-08-10')
        expect(saved.sources[market].why).toContain('malformed_summary_rows:1')
      }
    }

    // All valid rows in range -> both ok: true and through advances to 2026-08-14
    await writeExRightsSnapshot({
      results: [],
      sources: baseSources,
      startDateByPortfolio: { me: '2026-07-01' },
    })
    const okOut = await collectExRights({
      startDate: '2026-08-11',
      endDate: '2026-08-14',
      loadPortfolioHoldings: async () => [],
      fetchImpl: async (url) => {
        if (String(url).includes('TWT49U')) {
          return jsonResponse({
            stat: 'OK',
            strDate: '20260811',
            endDate: '20260814',
            fields: twseFields,
            data: [['115年08月12日', '2330', '900', '896.5', '息', '3.5', '2330,20260812']],
          })
        }
        return jsonResponse({
          date: '20260811~20260814',
          stat: 'ok',
          tables: [
            {
              totalCount: 1,
              fields: tpexFields,
              data: [['115/08/14', '0050', 'ETF', '1.0', '0', '0', '0', '除息']],
            },
          ],
        })
      },
      now: new Date('2026-08-14T16:10:00+08:00'),
    })
    expect(okOut.sources.twse.ok).toBe(true)
    expect(okOut.sources.twse.through).toBe('2026-08-14')
    expect(okOut.sources.tpex.ok).toBe(true)
    expect(okOut.sources.tpex.through).toBe('2026-08-14')
  })

  it('M7-R2: marks TWSE ok:false when the only detail fetch finishes past the 120s budget', async () => {
    await writeExRightsSnapshot({
      results: [],
      sources: {
        twse: {
          from: '2026-08-01',
          through: '2026-08-10',
          fetchedAt: '2026-08-10T08:10:00Z',
          ok: true,
          why: null,
        },
        tpex: {
          from: '2026-08-01',
          through: '2026-08-10',
          fetchedAt: '2026-08-10T08:10:00Z',
          ok: true,
          why: null,
        },
      },
      startDateByPortfolio: { me: '2026-07-01' },
    })

    let fakeClock = 0
    const out = await collectExRights({
      startDate: '2026-08-11',
      endDate: '2026-08-14',
      heldCodes: new Set(['2330']),
      detailDelayMs: 0,
      detailBudgetMs: 120_000,
      nowMs: () => fakeClock,
      fetchImpl: async (url) => {
        const s = String(url)
        if (s.includes('TWT49UDetail')) {
          fakeClock += 125_000
          return jsonResponse({
            stat: 'ok',
            fields: [
              '股票代號',
              '(每股配發現金股利)除息',
              'A. 按普通股股東持股比例每千股無償配股',
              'C. (有償) 現金增資',
              '按股東持股比例每千股認購',
            ],
            data: [['2330', '1.0 元／股', '50 股', '0 股', '0 股']],
          })
        }
        if (s.includes('TWT49U')) {
          return jsonResponse({
            stat: 'OK',
            strDate: '20260811',
            endDate: '20260814',
            fields: [
              '資料日期',
              '股票代號',
              '除權息前收盤價',
              '除權息參考價',
              '權/息',
              '權值+息值',
              '詳細資料',
            ],
            data: [['115年08月12日', '2330', '900', '850', '權息', '50', '2330,20260812']],
          })
        }
        return jsonResponse({
          date: '20260811~20260814',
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
      },
      now: new Date('2026-08-14T16:10:00+08:00'),
    })

    expect(out.sources.twse.ok).toBe(false)
    expect(out.sources.twse.why).toContain('detail_budget_exceeded')
    expect(out.sources.twse.from).toBe('2026-08-01')
    expect(out.sources.twse.through).toBe('2026-08-10')
  })

  it('CLI skips cleanly with exitCode 0 when resolved startDate is today (no window to backfill)', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('should not fetch')
    })
    const logs = []
    const report = await runCollectExRightsCli([], {
      now: new Date('2026-12-31T18:00:00+08:00'),
      loadPortfolioHoldings: async () => [{ code: '2330', qty: 1000 }],
      resolveStartDate: async () => ({ date: '2026-12-31', exact: true }),
      fetchImpl,
      logger: { log: (msg) => logs.push(String(msg)), error: (msg) => logs.push(String(msg)) },
    })
    expect(fetchImpl).toHaveBeenCalledTimes(0)
    expect(report.wrote).toBe(false)
    expect(report.exitCode).toBe(0)
    expect(await readExRightsSnapshot()).toBeNull()
    expect(logs.join('\n')).toContain('[collect-ex-rights] 起算日是今天，沒有要補的區間')
  })

  it('M2-R2: warns and exits 3 with real loader when holdings file is missing or corrupt, unless --from is given', async () => {
    const emptyOkFetch = async (url) => {
      if (String(url).includes('TWT49U')) {
        return jsonResponse({ stat: '很抱歉，沒有符合條件的資料!' })
      }
      return jsonResponse({
        date: '20261221~20261231',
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
    }

    // Subcase A: missing holdings.json (real loader)
    const missingLogs = []
    const missingReport = await runCollectExRightsCli([], {
      now: new Date('2026-12-31T18:00:00+08:00'),
      fetchImpl: emptyOkFetch,
      logger: {
        log: (msg) => missingLogs.push(String(msg)),
        error: (msg) => missingLogs.push(String(msg)),
      },
    })
    expect(missingReport.exitCode).toBe(3)
    expect(missingLogs.join('\n')).toContain(
      '[collect-ex-rights] 不知道起算日，只抓最近 10 天，請補 --from'
    )

    // Subcase B: corrupt holdings.json (`{"broken`) with real loader
    await fs.rm(path.join(tempDir, 'ex-rights/latest.json'), { force: true })
    await fs.writeFile(path.join(tempDir, 'holdings.json'), '{"broken', 'utf8')
    const brokenLogs = []
    const brokenReport = await runCollectExRightsCli([], {
      now: new Date('2026-12-31T18:00:00+08:00'),
      fetchImpl: emptyOkFetch,
      logger: {
        log: (msg) => brokenLogs.push(String(msg)),
        error: (msg) => brokenLogs.push(String(msg)),
      },
    })
    expect(brokenReport.exitCode).toBe(3)
    expect(brokenLogs.join('\n')).toContain(
      '[collect-ex-rights] 不知道起算日，只抓最近 10 天，請補 --from'
    )

    // Subcase C: explicit --from is unaffected
    const explicitLogs = []
    const explicitReport = await runCollectExRightsCli(['--from', '2026-12-20'], {
      now: new Date('2026-12-31T18:00:00+08:00'),
      fetchImpl: async (url) => {
        if (String(url).includes('TWT49U')) {
          return jsonResponse({ stat: '很抱歉，沒有符合條件的資料!' })
        }
        return jsonResponse({
          date: '20261220~20261231',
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
      },
      logger: {
        log: (msg) => explicitLogs.push(String(msg)),
        error: (msg) => explicitLogs.push(String(msg)),
      },
    })
    expect(explicitReport.exitCode).toBe(0)
    expect(explicitLogs.join('\n')).not.toContain('不知道起算日')
  })

  it('PD-102 M2: marks TWSE ok=false when an issued held-stock detail fetch fails (503/non-JSON), preserves summary rows, and ignores untracked stocks', async () => {
    const summaryFields = [
      '資料日期',
      '股票代號',
      '除權息前收盤價',
      '除權息參考價',
      '權/息',
      '權值+息值',
      '詳細資料',
    ]
    const tpexEmpty = {
      date: '20261220~20261230',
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
    }
    const summaryBody = {
      stat: 'OK',
      strDate: '20261220',
      endDate: '20261230',
      fields: summaryFields,
      data: [
        ['115年12月24日', '2330', '1000', '950', '權息', '50', '2330,20261224'],
        ['115年12月26日', '2317', '180', '175', '息', '5.0', '2317,20261226'],
        ['115年12月28日', '2454', '1200', '1150', '權', '50', '2454,20261228'],
      ],
    }

    // Held stock 2330 detail returns 503 → twse.ok=false, summary row 2317 still saved
    const failedOut = await collectExRights({
      startDate: '2026-12-20',
      endDate: '2026-12-30',
      heldCodes: new Set(['2330']),
      detailDelayMs: 0,
      fetchImpl: async (url) => {
        const s = String(url)
        if (s.includes('TWT49UDetail')) return jsonResponse({ error: '503' }, 503)
        if (s.includes('TWT49U')) return jsonResponse(summaryBody)
        return jsonResponse(tpexEmpty)
      },
      now: new Date('2026-12-30T16:10:00+08:00'),
    })
    expect(failedOut.sources.twse.ok).toBe(false)
    expect(failedOut.sources.twse.why).toContain('detail_fetch_failed:1')
    expect(failedOut.sources.tpex.ok).toBe(true)
    const saved = await readExRightsSnapshot()
    expect(saved.results.find((r) => r.market === 'twse' && r.code === '2317')).toMatchObject({
      kind: 'cash',
      cashPerShare: 5,
    })

    // Non-JSON detail body also fails twse.ok
    const nonJsonOut = await collectExRights({
      startDate: '2026-12-20',
      endDate: '2026-12-30',
      heldCodes: new Set(['2330']),
      detailDelayMs: 0,
      fetchImpl: async (url) => {
        const s = String(url)
        if (s.includes('TWT49UDetail')) {
          return { ok: true, status: 200, text: async () => '<html>maintenance</html>' }
        }
        if (s.includes('TWT49U')) return jsonResponse(summaryBody)
        return jsonResponse(tpexEmpty)
      },
      now: new Date('2026-12-30T16:10:00+08:00'),
    })
    expect(nonJsonOut.sources.twse.ok).toBe(false)
    expect(nonJsonOut.sources.twse.why).toContain('detail_fetch_failed:1')

    // Untracked stocks (2330 & 2454 not in heldCodes) never issue detail requests → twse.ok=true
    const untrackedOut = await collectExRights({
      startDate: '2026-12-20',
      endDate: '2026-12-30',
      heldCodes: new Set(['2317']),
      detailDelayMs: 0,
      fetchImpl: async (url) => {
        const s = String(url)
        if (s.includes('TWT49UDetail')) throw new Error('must not fetch untracked detail')
        if (s.includes('TWT49U')) return jsonResponse(summaryBody)
        return jsonResponse(tpexEmpty)
      },
      now: new Date('2026-12-30T16:10:00+08:00'),
    })
    expect(untrackedOut.sources.twse.ok).toBe(true)
    expect(untrackedOut.sources.tpex.ok).toBe(true)
  })
})
