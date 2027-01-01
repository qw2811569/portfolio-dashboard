// @vitest-environment node
// PD-104 U2: compute-valuations must treat malformed or wrong-stock financials/revenue
// payloads as upstream failures (never silently convert to [] -> insufficient-data).
// Driven end-to-end through run-cron.mjs with real local stores, real valuation adapter,
// and real finmind-valuation-upstream fetchers.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { runCron } from '../../scripts/cron/run-cron.mjs'
import {
  buildTrackedStocksSnapshot,
  writeTrackedStocksSnapshot,
} from '../../api/_lib/tracked-stocks.js'
import { writeClosePrices } from '../../api/_lib/close-price-store.js'
import { readValuationSnapshot } from '../../api/_lib/valuation-store.js'
import { readLastSuccess } from '../../api/_lib/last-success-store.js'
import { __setFinMindMaintenanceClockForTests } from '../../api/_lib/finmind-maintenance.js'

const DAY_PRIOR = '2026-12-30'
const DAY_EVENT = '2026-12-31'
const NOW_PRIOR = new Date(`${DAY_PRIOR}T07:15:00+08:00`)
const NOW_EVENT = new Date(`${DAY_EVENT}T07:15:00+08:00`)

const STOCKS = [
  { code: '2330', name: '台積電', type: '股票' },
  { code: '2454', name: '聯發科', type: '股票' },
]

function perRowsFor(code, basePer = 16) {
  return Array.from({ length: 24 }, (_, idx) => {
    const year = 2025 + Math.floor(idx / 12)
    const month = String((idx % 12) + 1).padStart(2, '0')
    return {
      date: `${year}-${month}-15`,
      stock_id: code,
      PER: basePer + (idx % 5),
      PBR: 2.5,
      dividend_yield: 2.0,
    }
  })
}

function financialRowsFor(code, quarterEps = [12, 11, 10, 9]) {
  const quarterDates = ['2026-09-30', '2026-06-30', '2026-03-31', '2025-12-31']
  return quarterEps.map((eps, i) => ({
    date: quarterDates[i],
    stock_id: code,
    type: 'EPS',
    value: eps,
  }))
}

function revenueRowsFor(code) {
  return [
    {
      date: '2026-11-01',
      stock_id: code,
      revenue: 250000000,
      revenue_year: 2026,
      revenue_month: 11,
    },
  ]
}

function priceRowsFor(code, day, close) {
  return [
    {
      date: day,
      stock_id: code,
      close,
      open: close,
      max: close,
      min: close,
    },
  ]
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify({ status, msg: 'success', ...payload }), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function installFinMindFetch(override) {
  const fetchSpy = vi.fn(async (input) => {
    const url = new URL(String(input))
    if (!url.hostname.endsWith('finmindtrade.com')) {
      throw new Error(`unexpected external fetch: ${url.href}`)
    }
    const dataset = url.searchParams.get('dataset')
    const code = url.searchParams.get('data_id')
    if (override) {
      const custom = await override({ dataset, code, url })
      if (custom) return custom
    }
    if (dataset === 'TaiwanStockPER') {
      return jsonResponse({ data: perRowsFor(code, code === '2330' ? 18 : 14) })
    }
    if (dataset === 'TaiwanStockFinancialStatements') {
      return jsonResponse({
        data: financialRowsFor(code, code === '2330' ? [12, 11, 10, 9] : [15, 14, 13, 12]),
      })
    }
    if (dataset === 'TaiwanStockMonthRevenue') {
      return jsonResponse({ data: revenueRowsFor(code) })
    }
    if (dataset === 'TaiwanStockPrice') {
      return jsonResponse({
        data: priceRowsFor(code, DAY_EVENT, code === '2330' ? 1050 : 1320),
      })
    }
    throw new Error(`unexpected dataset: ${dataset}`)
  })
  vi.stubGlobal('fetch', fetchSpy)
  return fetchSpy
}

async function seedClosePrices(day, prices) {
  const ts = `${day}T13:30:00+08:00`
  await writeClosePrices(day, {
    date: day,
    asOf: ts,
    basis: 'shioaji-raw',
    prices: Object.fromEntries(
      Object.entries(prices).map(([code, close]) => [
        code,
        { close, previousClose: close - 10, ts, exchange: 'TSE' },
      ])
    ),
    errors: [],
    meta: {
      source: 'shioaji',
      sourceUniverse: 'active',
      collector: 'fixture',
      collectedAt: `${day}T14:00:00.000Z`,
      universeCount: Object.keys(prices).length,
      trackedTotal: Object.keys(prices).length,
      skippedNonEquity: 0,
      noDataSkips: 0,
      noDataSkipCodes: [],
      diagnostics: 0,
      priceCount: Object.keys(prices).length,
      errorCount: 0,
      readOnly: { SHIOAJI_READONLY: 'true', SHIOAJI_ALLOW_ORDER: 'false' },
    },
  })
}

async function setupWorkspace(root, now) {
  vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', root)
  vi.stubEnv('WORKSPACE_ROOT', root)
  vi.stubEnv('FINMIND_TOKEN', 'fixture-token')

  await writeTrackedStocksSnapshot(
    'me',
    buildTrackedStocksSnapshot({
      portfolioId: 'me',
      stocks: STOCKS,
      now,
    })
  )
}

async function seedPriorGoodDay(root) {
  await setupWorkspace(root, NOW_PRIOR)
  await seedClosePrices(DAY_PRIOR, { 2330: 1000, 2454: 1300 })
  vi.setSystemTime(NOW_PRIOR)
  __setFinMindMaintenanceClockForTests(() => NOW_PRIOR.getTime())
  installFinMindFetch()
  const exitCode = await runCron(['compute-valuations'], { now: NOW_PRIOR })
  expect(exitCode).toBe(0)
}

function readRawFile(root, rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8')
}

function receiptPath(root, day) {
  return path.join(root, 'cron-runs', 'compute-valuations', `${day}.json`)
}

describe('PD-104 U2: compute-valuations via run-cron.mjs', () => {
  const roots = []
  let errorSpy

  function createRoot() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-val-fakeok-'))
    roots.push(dir)
    return dir
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    __setFinMindMaintenanceClockForTests(null)
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    errorSpy.mockRestore()
    while (roots.length) {
      fs.rmSync(roots.pop(), { recursive: true, force: true })
    }
  })

  it.each([
    [
      'financials non-array data',
      'TaiwanStockFinancialStatements',
      () => jsonResponse({ data: { not: 'array' } }),
    ],
    ['revenue non-array data', 'TaiwanStockMonthRevenue', () => jsonResponse({ data: null })],
    [
      'financials outer payload code wrong stock, inner rows right stock',
      'TaiwanStockFinancialStatements',
      (code) => jsonResponse({ code: '2317', data: financialRowsFor(code) }),
    ],
    [
      'financials outer payload right stock, second row stock_id wrong stock',
      'TaiwanStockFinancialStatements',
      (code) => {
        const rows = financialRowsFor(code)
        rows[1] = { ...rows[1], stock_id: '2317' }
        return jsonResponse({ code, stock_id: code, data: rows })
      },
    ],
    [
      'revenue outer payload stock_id wrong stock, inner rows right stock',
      'TaiwanStockMonthRevenue',
      (code) => jsonResponse({ stock_id: '2317', data: revenueRowsFor(code) }),
    ],
    [
      'revenue outer payload right stock, second row code wrong stock',
      'TaiwanStockMonthRevenue',
      (code) =>
        jsonResponse({
          code,
          stock_id: code,
          data: [
            ...revenueRowsFor(code),
            {
              date: '2026-10-01',
              code: '2317',
              revenue: 100,
              revenue_year: 2026,
              revenue_month: 10,
            },
          ],
        }),
    ],
    [
      'financials non-object row',
      'TaiwanStockFinancialStatements',
      () => jsonResponse({ data: [null] }),
    ],
  ])(
    '1) all stocks fail (%s): exit 3, no receipt, failure marker, prior snapshots untouched',
    async (_label, badDataset, makeBadResponse) => {
      const root = createRoot()
      await seedPriorGoodDay(root)
      await seedClosePrices(DAY_EVENT, { 2330: 1050, 2454: 1350 })

      const before2330 = readRawFile(root, 'valuation/2330.json')
      const before2454 = readRawFile(root, 'valuation/2454.json')
      const beforeMarker = await readLastSuccess('compute-valuations', null, {
        accessOverride: 'private',
      })

      vi.setSystemTime(NOW_EVENT)
      __setFinMindMaintenanceClockForTests(() => NOW_EVENT.getTime())
      installFinMindFetch(({ dataset, code }) =>
        dataset === badDataset ? makeBadResponse(code) : null
      )

      const exitCode = await runCron(['compute-valuations'], { now: NOW_EVENT })

      expect(exitCode).toBe(3)
      expect(fs.existsSync(receiptPath(root, DAY_EVENT))).toBe(false)
      expect(readRawFile(root, 'valuation/2330.json')).toBe(before2330)
      expect(readRawFile(root, 'valuation/2454.json')).toBe(before2454)

      const marker = await readLastSuccess('compute-valuations', null, {
        accessOverride: 'private',
      })
      expect(marker).toMatchObject({
        lastAttemptStatus: 'failed',
        lastSuccessAt: beforeMarker.lastSuccessAt,
      })
    }
  )

  it('2) partial failure (2330 normal, 2454 revenue wrong-stock): 2330 updates, 2454 untouched, exit 3 per jobs.mjs', async () => {
    const root = createRoot()
    await seedPriorGoodDay(root)
    await seedClosePrices(DAY_EVENT, { 2330: 1080, 2454: 1380 })

    const before2454 = readRawFile(root, 'valuation/2454.json')
    const beforeMarker = await readLastSuccess('compute-valuations', null, {
      accessOverride: 'private',
    })

    vi.setSystemTime(NOW_EVENT)
    __setFinMindMaintenanceClockForTests(() => NOW_EVENT.getTime())
    installFinMindFetch(({ dataset, code }) => {
      if (code === '2454' && dataset === 'TaiwanStockMonthRevenue') {
        return jsonResponse({ data: revenueRowsFor('2317') })
      }
      return null
    })

    const exitCode = await runCron(['compute-valuations'], { now: NOW_EVENT })

    expect(exitCode).toBe(3)
    expect(fs.existsSync(receiptPath(root, DAY_EVENT))).toBe(false)

    const val2330 = await readValuationSnapshot('2330')
    expect(val2330.method).toBe('historical-per-band')
    expect(val2330.currentPrice).toBe(1080)

    expect(readRawFile(root, 'valuation/2454.json')).toBe(before2454)

    const marker = await readLastSuccess('compute-valuations', null, {
      accessOverride: 'private',
    })
    expect(marker).toMatchObject({
      lastAttemptStatus: 'failed',
      lastSuccessAt: beforeMarker.lastSuccessAt,
    })
  })

  it.each([
    [
      'legitimate empty arrays []',
      'insufficient-data',
      ({ dataset }) =>
        dataset === 'TaiwanStockFinancialStatements' || dataset === 'TaiwanStockMonthRevenue'
          ? jsonResponse({ data: [] })
          : null,
    ],
    [
      'fewer than 4 quarters of EPS',
      'insufficient-data',
      ({ dataset, code }) =>
        dataset === 'TaiwanStockFinancialStatements'
          ? jsonResponse({ data: financialRowsFor(code, [10, 9]) })
          : null,
    ],
    [
      'negative TTM EPS',
      'eps-negative',
      ({ dataset, code }) =>
        dataset === 'TaiwanStockFinancialStatements'
          ? jsonResponse({ data: financialRowsFor(code, [-3, -2, -1, -2]) })
          : null,
    ],
  ])(
    '3) genuine %s stays valid (%s): exit 0, writes receipt and success marker',
    async (_label, expectedMethod, override) => {
      const root = createRoot()
      await seedPriorGoodDay(root)
      await seedClosePrices(DAY_EVENT, { 2330: 1050, 2454: 1350 })

      vi.setSystemTime(NOW_EVENT)
      __setFinMindMaintenanceClockForTests(() => NOW_EVENT.getTime())
      installFinMindFetch(override)

      const exitCode = await runCron(['compute-valuations'], { now: NOW_EVENT })

      expect(exitCode).toBe(0)
      expect(fs.existsSync(receiptPath(root, DAY_EVENT))).toBe(true)

      const val2330 = await readValuationSnapshot('2330')
      expect(val2330.method).toBe(expectedMethod)
      expect(val2330.computedAt).toBe(NOW_EVENT.toISOString())

      const marker = await readLastSuccess('compute-valuations', null, {
        accessOverride: 'private',
      })
      expect(marker).toMatchObject({
        lastAttemptStatus: 'success',
        lastSuccessAt: NOW_EVENT.toISOString(),
      })
    }
  )

  it('4) normal run writes historical-per-band snapshots, receipt, and success marker', async () => {
    const root = createRoot()
    await setupWorkspace(root, NOW_EVENT)
    await seedClosePrices(DAY_EVENT, { 2330: 1050, 2454: 1350 })

    vi.setSystemTime(NOW_EVENT)
    __setFinMindMaintenanceClockForTests(() => NOW_EVENT.getTime())
    installFinMindFetch()

    const exitCode = await runCron(['compute-valuations'], { now: NOW_EVENT })

    expect(exitCode).toBe(0)
    expect(fs.existsSync(receiptPath(root, DAY_EVENT))).toBe(true)
    const val2330 = await readValuationSnapshot('2330')
    expect(val2330.method).toBe('historical-per-band')
    expect(val2330.epsTTM).toBe(42)
    expect(val2330.currentPrice).toBe(1050)
  })

  it('5) fail once (malformed financials) then recover produces identical state to a clean single run', async () => {
    const rootFailRecover = createRoot()
    await seedPriorGoodDay(rootFailRecover)
    await seedClosePrices(DAY_EVENT, { 2330: 1090, 2454: 1390 })

    vi.setSystemTime(NOW_EVENT)
    __setFinMindMaintenanceClockForTests(() => NOW_EVENT.getTime())
    installFinMindFetch(({ dataset }) =>
      dataset === 'TaiwanStockFinancialStatements' ? jsonResponse({ data: { broken: true } }) : null
    )
    expect(await runCron(['compute-valuations'], { now: NOW_EVENT })).toBe(3)
    expect(fs.existsSync(receiptPath(rootFailRecover, DAY_EVENT))).toBe(false)

    // Recover at the same timestamp
    installFinMindFetch()
    expect(await runCron(['compute-valuations'], { now: NOW_EVENT })).toBe(0)

    // Control: fresh workspace with same day-1 seed, running day-2 normally once
    const rootClean = createRoot()
    await seedPriorGoodDay(rootClean)
    await seedClosePrices(DAY_EVENT, { 2330: 1090, 2454: 1390 })

    vi.setSystemTime(NOW_EVENT)
    __setFinMindMaintenanceClockForTests(() => NOW_EVENT.getTime())
    installFinMindFetch()
    expect(await runCron(['compute-valuations'], { now: NOW_EVENT })).toBe(0)

    for (const rel of [
      'valuation/2330.json',
      'valuation/2454.json',
      `cron-runs/compute-valuations/${DAY_EVENT}.json`,
      'last-success-compute-valuations.json',
    ]) {
      expect(JSON.parse(readRawFile(rootFailRecover, rel))).toEqual(
        JSON.parse(readRawFile(rootClean, rel))
      )
    }
  })

  it('6) leading-zero stock code check on registry dataset rejects numeric 50 for "0050"', async () => {
    const { fetchValuationRegistryDataset } =
      await import('../../api/_lib/finmind-valuation-upstream.js')
    __setFinMindMaintenanceClockForTests(() => NOW_EVENT.getTime())
    installFinMindFetch(() =>
      jsonResponse({ data: [{ date: '2026-09-30', stock_id: 50, type: 'EPS', value: 1 }] })
    )
    await expect(
      fetchValuationRegistryDataset('financials', '0050', { startDate: '2025-01-01' })
    ).rejects.toMatchObject({ code: 'upstream_schema_error' })
  })
})
