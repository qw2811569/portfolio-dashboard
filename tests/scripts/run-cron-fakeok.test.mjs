// @vitest-environment node
// PD-102: end-to-end scheduler honesty tests (run-cron / executeJob).
// Fixed clock: 2026-12-30 (Wed) for trading-day runs; 2027-01-01 (Fri) for market holiday.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runCron } from '../../scripts/cron/run-cron.mjs'
import { executeJob } from '../../scripts/cron/jobs.mjs'
import {
  buildTrackedStocksSnapshot,
  writeTrackedStocksSnapshot,
} from '../../api/_lib/tracked-stocks.js'
import { clearCache } from '../../api/_lib/cache.js'
import {
  benchmarkSnapshotStore,
  getBenchmarkSnapshotStoreKey,
} from '../../api/_lib/benchmark-snapshot-store.js'
import {
  buildPriceReturnLaneForTarget,
  normalizeBenchmarkSnapshot,
} from '../../api/_lib/benchmark-snapshots.js'
import { mergeBenchmarkSnapshotForWrite } from '../../api/_lib/benchmark-price-return-writer.js'
import {
  BENCHMARK_VERIFY_STATE_KEY,
  benchmarkVerifyStore,
  getBenchmarkVerdictKey,
} from '../../api/_lib/benchmark-verify-store.js'
import { isTradingDay } from '../../src/lib/market.js'
import { runChipsCorrectnessCron } from '../../scripts/chips-correctness-cron.mjs'

const DAY = '2026-12-30'
const HOLIDAY = '2027-01-01'
const TWT48U_FIXTURE = fs.readFileSync(
  path.resolve(process.cwd(), 'tests/fixtures/event-calendar/twt48u-20261223.json'),
  'utf8'
)
const TWT49U_FIELDS = [
  '資料日期',
  '股票代號',
  '除權息前收盤價',
  '除權息參考價',
  '權/息',
  '權值+息值',
  '詳細資料',
]
const TPEX_EX_FIELDS = [
  '除權息日期',
  '代號',
  '名稱',
  '現金股利',
  '每仟股無償配股',
  '現金增資股數',
  '按持股比例仟股認購',
  '權/息',
]

function jsonResponse(payload, status = 200) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload)
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function readJson(root, rel) {
  return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'))
}

function stripTimestamps(value) {
  if (Array.isArray(value)) return value.map(stripTimestamps)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      if (
        k === 'generatedAt' ||
        k === 'fetchedAt' ||
        k === 'checkedAt' ||
        k === 'finishedAt' ||
        k === 'lastSuccessAt' ||
        k === 'lastAttemptAt' ||
        k === 'updatedAt'
      ) {
        continue
      }
      out[k] = stripTimestamps(v)
    }
    return out
  }
  return value
}

describe('PD-102 T1: collect-daily-events ex-rights & cursor honesty', () => {
  let root = ''
  const now = new Date('2026-12-30T16:10:00+08:00')
  const holidayNow = new Date('2027-01-01T16:10:00+08:00')

  beforeEach(async () => {
    clearCache()
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pd102-t1-'))
    vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', root)
    vi.stubEnv('WORKSPACE_ROOT', root)
    vi.stubEnv('CRON_LOCK_DIR', '')
    vi.stubEnv('EVENT_COLLECTION_CODES', '')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now)
    fs.writeFileSync(
      path.join(root, 'holdings.json'),
      JSON.stringify([{ code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' }]),
      'utf8'
    )
    await writeTrackedStocksSnapshot(
      'me',
      buildTrackedStocksSnapshot({
        portfolioId: 'me',
        stocks: [{ code: '2330', name: '台積電', type: '股票' }],
        now,
      })
    )
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    fs.rmSync(root, { recursive: true, force: true })
  })

  function installFetch({ twseExMode = 'ok', tpexExMode = 'ok' } = {}) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input || '')
        if (url.includes('TWT48U')) return jsonResponse(TWT48U_FIXTURE)
        if (url.includes('TWT49U')) {
          if (twseExMode === 'fail') return jsonResponse({ error: 'down' }, 503)
          if (twseExMode === 'empty') {
            return jsonResponse({ stat: '很抱歉，沒有符合條件的資料!' })
          }
          return jsonResponse({
            stat: 'OK',
            strDate: '20261220',
            endDate: '20261230',
            fields: TWT49U_FIELDS,
            data: [['115年12月24日', '2330', '1000', '996', '息', '4.0', '2330,20261224']],
          })
        }
        if (url.includes('exDailyQ')) {
          if (tpexExMode === 'fail') return jsonResponse({ error: 'down' }, 503)
          if (tpexExMode === 'empty') {
            return jsonResponse({
              date: '20261220~20261230',
              stat: 'ok',
              tables: [{ totalCount: 0, fields: TPEX_EX_FIELDS, data: [] }],
            })
          }
          return jsonResponse({
            date: '20261220~20261230',
            stat: 'ok',
            tables: [
              {
                totalCount: 1,
                fields: TPEX_EX_FIELDS,
                data: [['115/12/28', '2454', '聯發科', '2.5', '0', '0', '0', '除息']],
              },
            ],
          })
        }
        if (url.includes('api.finmindtrade.com')) {
          const parsed = new URL(url)
          const dataset = parsed.searchParams.get('dataset')
          const startDate = parsed.searchParams.get('start_date')
          if (dataset === 'TaiwanStockNews' && startDate === '2026-12-22') {
            return jsonResponse({
              status: 200,
              msg: 'success',
              data: [
                {
                  date: '2026-12-22 10:00:00',
                  title: '台積電1/14法說會登場',
                  link: 'https://example.com/tsmc-2026-12-22',
                },
              ],
            })
          }
          return jsonResponse({ status: 200, msg: 'success', data: [] })
        }
        return jsonResponse({}, 503)
      })
    )
  }

  it('fails without cron-runs when TPEX ex-rights fails, saves events & TWSE, and retry matches a clean single run', async () => {
    // Baseline: clean single run in an isolated root
    const cleanRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pd102-t1-clean-'))
    try {
      vi.stubEnv('STORAGE_LOCAL_DATA_DIR', cleanRoot)
      vi.stubEnv('WORKSPACE_ROOT', cleanRoot)
      fs.writeFileSync(
        path.join(cleanRoot, 'holdings.json'),
        JSON.stringify([{ code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' }]),
        'utf8'
      )
      await writeTrackedStocksSnapshot(
        'me',
        buildTrackedStocksSnapshot({
          portfolioId: 'me',
          stocks: [{ code: '2330', name: '台積電', type: '股票' }],
          now,
        })
      )
      installFetch({ twseExMode: 'ok', tpexExMode: 'ok' })
      expect(await runCron(['collect-daily-events'], { now, execute: executeJob })).toBe(0)
      const cleanEvents = stripTimestamps(readJson(cleanRoot, 'daily-events/latest.json'))
      const cleanExRights = stripTimestamps(readJson(cleanRoot, 'ex-rights/latest.json'))

      // Real test root: attempt 1 fails TPEX ex-rights, attempt 2 succeeds
      vi.stubEnv('STORAGE_LOCAL_DATA_DIR', root)
      vi.stubEnv('WORKSPACE_ROOT', root)
      clearCache()
      installFetch({ twseExMode: 'ok', tpexExMode: 'fail' })

      const firstExit = await runCron(['collect-daily-events'], { now, execute: executeJob })
      expect(firstExit).toBe(3)
      expect(fs.existsSync(path.join(root, 'cron-runs/collect-daily-events', `${DAY}.json`))).toBe(
        false
      )
      expect(readJson(root, 'last-success-collect-daily-events.json').lastAttemptStatus).toBe(
        'failed'
      )
      // Events and the successful TWSE ex-rights side are still saved on disk
      const eventsAfterFail = readJson(root, 'daily-events/latest.json')
      expect(
        eventsAfterFail.events.some(
          (e) => e.source === 'finmind-news' && e.date === '2027-01-14'
        )
      ).toBe(true)
      const exAfterFail = readJson(root, 'ex-rights/latest.json')
      expect(exAfterFail.sources.twse.ok).toBe(true)
      expect(exAfterFail.sources.tpex.ok).toBe(false)
      expect(exAfterFail.results.some((r) => r.market === 'twse' && r.code === '2330')).toBe(true)

      // Same-day retry after TPEX recovers
      clearCache()
      vi.setSystemTime(new Date('2026-12-30T16:40:00+08:00'))
      installFetch({ twseExMode: 'ok', tpexExMode: 'ok' })
      const secondExit = await runCron(['collect-daily-events'], {
        now: new Date('2026-12-30T16:40:00+08:00'),
        execute: executeJob,
      })
      expect(secondExit).toBe(0)
      expect(fs.existsSync(path.join(root, 'cron-runs/collect-daily-events', `${DAY}.json`))).toBe(
        true
      )
      expect(readJson(root, 'last-success-collect-daily-events.json').lastAttemptStatus).toBe(
        'success'
      )
      expect(stripTimestamps(readJson(root, 'daily-events/latest.json'))).toEqual(cleanEvents)
      expect(stripTimestamps(readJson(root, 'ex-rights/latest.json'))).toEqual(cleanExRights)
    } finally {
      fs.rmSync(cleanRoot, { recursive: true, force: true })
    }
  })

  it('succeeds when both TWSE and TPEX honestly report empty ex-rights (no data that day)（原本就對、不能弄壞）', async () => {
    installFetch({ twseExMode: 'empty', tpexExMode: 'empty' })
    const exitCode = await runCron(['collect-daily-events'], { now, execute: executeJob })
    expect(exitCode).toBe(0)
    expect(fs.existsSync(path.join(root, 'cron-runs/collect-daily-events', `${DAY}.json`))).toBe(
      true
    )
    expect(readJson(root, 'last-success-collect-daily-events.json').lastAttemptStatus).toBe(
      'success'
    )
  })

  it('fails when TWSE ex-rights fails even if TPEX succeeds', async () => {
    installFetch({ twseExMode: 'fail', tpexExMode: 'ok' })
    const exitCode = await runCron(['collect-daily-events'], { now, execute: executeJob })
    expect(exitCode).toBe(3)
    expect(fs.existsSync(path.join(root, 'cron-runs/collect-daily-events', `${DAY}.json`))).toBe(
      false
    )
    expect(readJson(root, 'last-success-collect-daily-events.json').lastAttemptStatus).toBe(
      'failed'
    )
  })

  it('skips cleanly (exit 0) on 2027-01-01 market holiday（原本就對、不能弄壞）', async () => {
    vi.setSystemTime(holidayNow)
    installFetch({ twseExMode: 'fail', tpexExMode: 'fail' })
    const reports = []
    const exitCode = await runCron(['collect-daily-events'], {
      now: holidayNow,
      execute: executeJob,
      report: (line) => reports.push(line),
    })
    expect(exitCode).toBe(0)
    expect(reports).toEqual([`collect-daily-events ${HOLIDAY} skipped`])
  })
})

describe('PD-102 T2: benchmark-lane-verify raw fetch & alert-state honesty', () => {
  const now = new Date('2026-12-30T23:05:00+08:00')
  const holidayNow = new Date('2027-01-01T23:05:00+08:00')
  const rows = [
    { date: '2026-12-28', close: 100 },
    { date: '2026-12-29', close: 102 },
    { date: '2026-12-30', close: 103 },
    { date: '2026-12-31', close: 104 },
  ]
  let root = ''

  async function seedBenchmarkAndState(targetRoot) {
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', targetRoot)
    const incoming = normalizeBenchmarkSnapshot({
      schemaVersion: 1,
      date: DAY,
      basis: 'total-return',
      inputBasis: 'adjusted',
      close: 102,
      prevClose: 100,
      returnPct: 2,
      fetchedAt: '2026-12-30T14:10:00.000Z',
    })
    const { lane } = buildPriceReturnLaneForTarget({
      rows,
      target: '2026-12-29',
      previous: '2026-12-28',
    })
    const payload = mergeBenchmarkSnapshotForWrite({
      incoming,
      lane,
      observation: { target: '2026-12-29', previous: '2026-12-28' },
      isCurrentDate: true,
      identity: { releaseSha: 'a'.repeat(40), calendarFingerprint: null },
      attemptAt: '2026-12-30T14:10:00.000Z',
    }).payload
    await benchmarkSnapshotStore.writeIfVersion(getBenchmarkSnapshotStoreKey(DAY), payload, null)
    await benchmarkVerifyStore.writeIfVersion(
      BENCHMARK_VERIFY_STATE_KEY,
      {
        schemaVersion: 1,
        entries: {
          [DAY]: {
            lastVerdict: 'missing_lane',
            badScheduledRuns: 1,
            lastCountedScheduledSlot: '2026-12-29',
            alertOpen: false,
            pendingResolve: false,
          },
        },
      },
      null
    )
  }

  function installFinmindPriceFetch({ fail = false, customRows = null } = {}) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input || '')
        if (url.includes('api.finmindtrade.com')) {
          if (fail) return jsonResponse({ status: 503, msg: 'down' }, 503)
          const selected = customRows ?? rows
          return jsonResponse({
            status: 200,
            msg: 'success',
            data: selected.map((row) => ({ ...row, stock_id: '0050' })),
          })
        }
        return jsonResponse({}, 503)
      })
    )
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pd102-t2-'))
    vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', root)
    vi.stubEnv('CRON_LOCK_DIR', '')
    vi.stubEnv('TELEGRAM_BOT_TOKEN', '')
    vi.stubEnv('TELEGRAM_CHAT_ID', '')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('exits 3 without cron-runs or badScheduledRuns inflation when FinMind raw fetch fails, and retry matches single run', async () => {
    const cleanRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pd102-t2-clean-'))
    try {
      await seedBenchmarkAndState(cleanRoot)
      installFinmindPriceFetch({ fail: false })
      expect(await runCron(['benchmark-lane-verify'], { now, execute: executeJob })).toBe(0)
      const cleanState = readJson(
        cleanRoot,
        'benchmark-verify/snapshot__benchmark-verify__state.json'
      )
      const cleanVerdict = stripTimestamps(
        readJson(cleanRoot, 'benchmark-verify/snapshot__benchmark-verdict__2026-12-30.json')
      )

      await seedBenchmarkAndState(root)
      installFinmindPriceFetch({ fail: true })
      const firstExit = await runCron(['benchmark-lane-verify'], { now, execute: executeJob })
      expect(firstExit).toBe(3)
      expect(
        fs.existsSync(path.join(root, 'cron-runs/benchmark-lane-verify', `${DAY}.json`))
      ).toBe(false)
      const stateAfterFail = readJson(
        root,
        'benchmark-verify/snapshot__benchmark-verify__state.json'
      )
      expect(stateAfterFail.entries[DAY]).toMatchObject({
        lastVerdict: 'missing_lane',
        badScheduledRuns: 1,
        lastCountedScheduledSlot: '2026-12-29',
        alertOpen: false,
      })
      const verdictAfterFail = readJson(
        root,
        'benchmark-verify/snapshot__benchmark-verdict__2026-12-30.json'
      )
      expect(verdictAfterFail).toMatchObject({
        verdict: 'source_unverifiable',
        reason: 'fetch_failed',
      })

      // Same-day retry after FinMind recovers
      const retryNow = new Date('2026-12-30T23:20:00+08:00')
      vi.setSystemTime(retryNow)
      installFinmindPriceFetch({ fail: false })
      const secondExit = await runCron(['benchmark-lane-verify'], {
        now: retryNow,
        execute: executeJob,
      })
      expect(secondExit).toBe(0)
      expect(
        fs.existsSync(path.join(root, 'cron-runs/benchmark-lane-verify', `${DAY}.json`))
      ).toBe(true)
      const stateAfterRetry = readJson(
        root,
        'benchmark-verify/snapshot__benchmark-verify__state.json'
      )
      expect(stateAfterRetry).toEqual(cleanState)
      const verdictAfterRetry = stripTimestamps(
        readJson(root, 'benchmark-verify/snapshot__benchmark-verdict__2026-12-30.json')
      )
      expect({ ...verdictAfterRetry, runId: 'normalized' }).toEqual({
        ...cleanVerdict,
        runId: 'normalized',
      })
    } finally {
      fs.rmSync(cleanRoot, { recursive: true, force: true })
    }
  })

  it('succeeds (exit 0) on 2027-01-01 market holiday when raw prices are reachable（原本就對、不能弄壞）', async () => {
    vi.setSystemTime(holidayNow)
    installFinmindPriceFetch({ fail: false })
    const exitCode = await runCron(['benchmark-lane-verify'], {
      now: holidayNow,
      execute: executeJob,
    })
    expect(exitCode).toBe(0)
    expect(
      fs.existsSync(path.join(root, 'cron-runs/benchmark-lane-verify', `${HOLIDAY}.json`))
    ).toBe(true)
    expect(getBenchmarkVerdictKey(HOLIDAY)).toContain(HOLIDAY)
  })

  it.each([
    ['empty data: []', []],
    ['missing target day', [{ date: '2026-12-28', close: 100 }]],
  ])(
    'exits 3 without cron-runs or badScheduledRuns inflation when FinMind returns HTTP 200 with %s, and retry converges',
    async (_label, customRows) => {
      const cleanRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pd102-t2-m1-clean-'))
      try {
        await seedBenchmarkAndState(cleanRoot)
        installFinmindPriceFetch({ fail: false })
        expect(await runCron(['benchmark-lane-verify'], { now, execute: executeJob })).toBe(0)
        const cleanState = readJson(
          cleanRoot,
          'benchmark-verify/snapshot__benchmark-verify__state.json'
        )

        await seedBenchmarkAndState(root)
        installFinmindPriceFetch({ customRows })
        expect(await runCron(['benchmark-lane-verify'], { now, execute: executeJob })).toBe(3)
        expect(
          fs.existsSync(path.join(root, 'cron-runs/benchmark-lane-verify', `${DAY}.json`))
        ).toBe(false)
        expect(
          readJson(root, 'benchmark-verify/snapshot__benchmark-verify__state.json').entries[DAY]
        ).toMatchObject({
          lastVerdict: 'missing_lane',
          badScheduledRuns: 1,
          lastCountedScheduledSlot: '2026-12-29',
          alertOpen: false,
        })

        const retryNow = new Date('2026-12-30T23:20:00+08:00')
        vi.setSystemTime(retryNow)
        installFinmindPriceFetch({ fail: false })
        expect(
          await runCron(['benchmark-lane-verify'], { now: retryNow, execute: executeJob })
        ).toBe(0)
        expect(
          fs.existsSync(path.join(root, 'cron-runs/benchmark-lane-verify', `${DAY}.json`))
        ).toBe(true)
        expect(
          readJson(root, 'benchmark-verify/snapshot__benchmark-verify__state.json')
        ).toEqual(cleanState)
      } finally {
        fs.rmSync(cleanRoot, { recursive: true, force: true })
      }
    }
  )
})

describe('PD-102 T3: chips-correctness-gate missing snapshot & reconcile honesty', () => {
  const now = new Date('2026-12-30T22:30:00+08:00')
  const holidayNow = new Date('2027-01-01T22:30:00+08:00')
  const instWindow = ['2026-12-30', '2026-12-29', '2026-12-28', '2026-12-24', '2026-12-23']
  const marginWindow = ['2026-12-30', '2026-12-23']
  let root = ''

  function trailingTradingDaysEnding(endDate, count) {
    const out = []
    const cursor = new Date(`${endDate}T00:00:00Z`)
    while (out.length < count) {
      const iso = cursor.toISOString().slice(0, 10)
      if (isTradingDay(iso)) out.push(iso)
      cursor.setUTCDate(cursor.getUTCDate() - 1)
    }
    return out.reverse()
  }

  function seedChipsHistory(targetRoot, { includeToday = true } = {}) {
    const days = trailingTradingDaysEnding(DAY, 12)
    const dir = path.join(targetRoot, 'chips-snapshot')
    fs.mkdirSync(dir, { recursive: true })
    const slice = includeToday ? days : days.slice(0, -1)
    for (const [idx, date] of slice.entries()) {
      const holdings = {}
      for (const code of ['2330', '2317', '2454']) {
        holdings[code] = {
          code,
          inst: 1000 + idx * 10,
          margin: 3,
          big: 10,
          asOf: { inst: date, margin: date, big: '2026-12-19' },
          asOfWindow: {
            inst: date === DAY ? instWindow : [date],
            margin: date === DAY ? marginWindow : [date],
          },
        }
      }
      fs.writeFileSync(
        path.join(dir, `${date}.json`),
        JSON.stringify({ date, holdings, meta: {} }),
        'utf8'
      )
    }
  }

  function installFinmindChipsFetch({ fail = false } = {}) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input || '')
        if (!url.includes('api.finmindtrade.com')) return jsonResponse({}, 503)
        if (fail) return jsonResponse({ status: 503, msg: 'down' }, 503)
        const parsed = new URL(url)
        const dataset = parsed.searchParams.get('dataset')
        const code = parsed.searchParams.get('data_id')
        if (dataset === 'TaiwanStockInstitutionalInvestorsBuySell') {
          return jsonResponse({
            status: 200,
            msg: 'success',
            data: instWindow.map((date, idx) => ({
              date,
              stock_id: code,
              name: 'Foreign_Investor',
              buy: idx === 0 ? 1110 * 1000 : 0,
              sell: 0,
            })),
          })
        }
        if (dataset === 'TaiwanStockMarginPurchaseShortSale') {
          return jsonResponse({
            status: 200,
            msg: 'success',
            data: [
              { date: '2026-12-30', stock_id: code, MarginPurchaseTodayBalance: 10300 },
              { date: '2026-12-29', stock_id: code, MarginPurchaseTodayBalance: 10200 },
              { date: '2026-12-28', stock_id: code, MarginPurchaseTodayBalance: 10100 },
              { date: '2026-12-24', stock_id: code, MarginPurchaseTodayBalance: 10050 },
              { date: '2026-12-23', stock_id: code, MarginPurchaseTodayBalance: 10000 },
            ],
          })
        }
        return jsonResponse({ status: 200, msg: 'success', data: [] })
      })
    )
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pd102-t3-'))
    vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', root)
    vi.stubEnv('CRON_LOCK_DIR', '')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('(a) missing today chips snapshot exits 3, writes failed marker, and retry after snapshot arrives matches single run', async () => {
    const cleanRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pd102-t3a-clean-'))
    try {
      vi.stubEnv('STORAGE_LOCAL_DATA_DIR', cleanRoot)
      seedChipsHistory(cleanRoot, { includeToday: true })
      installFinmindChipsFetch({ fail: false })
      expect(await runCron(['chips-correctness-gate'], { now, execute: executeJob })).toBe(0)
      const cleanReport = stripTimestamps(readJson(cleanRoot, 'chips-correctness/latest.json'))

      vi.stubEnv('STORAGE_LOCAL_DATA_DIR', root)
      seedChipsHistory(root, { includeToday: false })
      installFinmindChipsFetch({ fail: false })
      const firstExit = await runCron(['chips-correctness-gate'], { now, execute: executeJob })
      expect(firstExit).toBe(3)
      expect(
        fs.existsSync(path.join(root, 'cron-runs/chips-correctness-gate', `${DAY}.json`))
      ).toBe(false)
      expect(readJson(root, 'last-success-chips-correctness-gate.json')).toMatchObject({
        lastAttemptStatus: 'failed',
        reason: 'no_today_snapshot',
      })

      // Today's snapshot arrives → same-day retry succeeds and matches clean single run
      seedChipsHistory(root, { includeToday: true })
      const retryNow = new Date('2026-12-30T22:45:00+08:00')
      vi.setSystemTime(retryNow)
      const secondExit = await runCron(['chips-correctness-gate'], {
        now: retryNow,
        execute: executeJob,
      })
      expect(secondExit).toBe(0)
      expect(
        fs.existsSync(path.join(root, 'cron-runs/chips-correctness-gate', `${DAY}.json`))
      ).toBe(true)
      expect(readJson(root, 'last-success-chips-correctness-gate.json').lastAttemptStatus).toBe(
        'success'
      )
      expect(stripTimestamps(readJson(root, 'chips-correctness/latest.json'))).toEqual(cleanReport)
    } finally {
      fs.rmSync(cleanRoot, { recursive: true, force: true })
    }
  })

  it('(b) FinMind reconcile failing (0 checked) exits 3, marks failed, saves artifact, and retry matches single run', async () => {
    const cleanRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pd102-t3b-clean-'))
    try {
      vi.stubEnv('STORAGE_LOCAL_DATA_DIR', cleanRoot)
      seedChipsHistory(cleanRoot, { includeToday: true })
      installFinmindChipsFetch({ fail: false })
      expect(await runCron(['chips-correctness-gate'], { now, execute: executeJob })).toBe(0)
      const cleanReport = stripTimestamps(readJson(cleanRoot, 'chips-correctness/latest.json'))

      vi.stubEnv('STORAGE_LOCAL_DATA_DIR', root)
      seedChipsHistory(root, { includeToday: true })
      installFinmindChipsFetch({ fail: true })
      const firstExit = await runCron(['chips-correctness-gate'], { now, execute: executeJob })
      expect(firstExit).toBe(3)
      expect(
        fs.existsSync(path.join(root, 'cron-runs/chips-correctness-gate', `${DAY}.json`))
      ).toBe(false)
      expect(readJson(root, 'last-success-chips-correctness-gate.json')).toMatchObject({
        lastAttemptStatus: 'failed',
        reason: 'reconcile_zero_checked',
      })
      const failedReport = readJson(root, 'chips-correctness/latest.json')
      expect(failedReport.status).toBe('degraded')
      expect(failedReport.reconcile.checkedCount).toBe(0)
      expect(failedReport.ran).toBe(true)

      // FinMind recovers → same-day retry succeeds and matches clean single run
      const retryNow = new Date('2026-12-30T22:45:00+08:00')
      vi.setSystemTime(retryNow)
      installFinmindChipsFetch({ fail: false })
      const secondExit = await runCron(['chips-correctness-gate'], {
        now: retryNow,
        execute: executeJob,
      })
      expect(secondExit).toBe(0)
      expect(
        fs.existsSync(path.join(root, 'cron-runs/chips-correctness-gate', `${DAY}.json`))
      ).toBe(true)
      expect(readJson(root, 'last-success-chips-correctness-gate.json').lastAttemptStatus).toBe(
        'success'
      )
      expect(stripTimestamps(readJson(root, 'chips-correctness/latest.json'))).toEqual(cleanReport)
    } finally {
      fs.rmSync(cleanRoot, { recursive: true, force: true })
    }
  })

  it('does not fail on 2027-01-01 market holiday (run-cron skip and direct cron closed-day success)（原本就對、不能弄壞）', async () => {
    vi.setSystemTime(holidayNow)
    const reports = []
    expect(
      await runCron(['chips-correctness-gate'], {
        now: holidayNow,
        execute: executeJob,
        report: (line) => reports.push(line),
      })
    ).toBe(0)
    expect(reports).toEqual([`chips-correctness-gate ${HOLIDAY} skipped`])

    // Direct call on closed day with no holiday snapshot still marks success (market_closed_day)
    seedChipsHistory(root, { includeToday: true })
    const directReport = await runChipsCorrectnessCron({
      now: holidayNow,
      outputDir: path.join(root, 'chips-correctness'),
    })
    expect(directReport.ran).toBe(false)
    expect(directReport.skipReason).toBe('market_closed_day')
    expect(readJson(root, 'last-success-chips-correctness-gate.json').lastAttemptStatus).toBe(
      'success'
    )
  })
})

describe('PD-102 T6: finmind-health failure marker replaces stale healthy and retry converges', () => {
  const yesterdayNow = new Date('2026-12-29T07:05:00+08:00')
  const now = new Date('2026-12-30T07:05:00+08:00')
  const retryNow = new Date('2026-12-30T07:30:00+08:00')
  const holidayNow = new Date('2027-01-01T07:05:00+08:00')
  let root = ''

  function installUserInfoFetch({ fail = false, customBody = undefined } = {}) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input || '')
        if (!url.includes('finmindtrade.com/v2/user_info')) return jsonResponse({}, 503)
        if (fail) return jsonResponse({ error: 'upstream down' }, 503)
        if (customBody !== undefined) return jsonResponse(customBody)
        return jsonResponse({
          status: 200,
          level_title: 'Backer',
          BackerInfo: { subscription_expired_date: '2027-06-01' },
        })
      })
    )
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pd102-t6-'))
    vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', root)
    vi.stubEnv('CRON_LOCK_DIR', '')
    vi.stubEnv('FINMIND_TOKEN', 'fixture-token')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('overwrites yesterday healthy with today failed marker on exit 4, and same-day retry matches clean single run', async () => {
    const cleanRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pd102-t6-clean-'))
    try {
      // Clean single run on 2026-12-30 (after a normal 2026-12-29 run)
      vi.stubEnv('STORAGE_LOCAL_DATA_DIR', cleanRoot)
      installUserInfoFetch({ fail: false })
      vi.setSystemTime(yesterdayNow)
      expect(await runCron(['finmind-health'], { now: yesterdayNow, execute: executeJob })).toBe(0)
      vi.setSystemTime(retryNow)
      expect(await runCron(['finmind-health'], { now: retryNow, execute: executeJob })).toBe(0)
      const cleanHealth = stripTimestamps(
        readJson(cleanRoot, 'finmind-health/finmind-tier-health.json')
      )

      // Real root: yesterday 2026-12-29 succeeded (healthy on disk)
      vi.stubEnv('STORAGE_LOCAL_DATA_DIR', root)
      installUserInfoFetch({ fail: false })
      vi.setSystemTime(yesterdayNow)
      expect(await runCron(['finmind-health'], { now: yesterdayNow, execute: executeJob })).toBe(0)
      expect(
        readJson(root, 'finmind-health/finmind-tier-health.json').markers['finmind-tier-status']
          .status
      ).toBe('healthy')

      // Attempt 1 on 2026-12-30: FinMind fails → exit 4, no cron-runs, failed marker with today's date, NO yesterday healthy
      vi.setSystemTime(now)
      installUserInfoFetch({ fail: true })
      expect(await runCron(['finmind-health'], { now, execute: executeJob })).toBe(4)
      expect(fs.existsSync(path.join(root, 'cron-runs/finmind-health', `${DAY}.json`))).toBe(false)
      const failedHealth = readJson(root, 'finmind-health/finmind-tier-health.json')
      expect(failedHealth.updatedAt).toBe(now.toISOString())
      expect(failedHealth.markers['finmind-tier-status']).toBeUndefined()
      expect(failedHealth.markers['finmind-health-check-failed']).toMatchObject({
        key: 'finmind-health-check-failed',
        severity: 'critical',
        checkedAt: now.toISOString(),
      })

      // server-health must not treat the failed finmind-tier-health.json as healthy
      await executeJob('server-health', { now, day: DAY, root })
      const healthReport = readJson(root, `server-health/${DAY}.json`)
      expect(healthReport.checks.find((c) => c.id === 'finmind').status).toBe('fail')

      // Attempt 2 on 2026-12-30: FinMind recovers → exit 0, cron-runs written, failed marker cleared, matches clean single run
      vi.setSystemTime(retryNow)
      installUserInfoFetch({ fail: false })
      expect(await runCron(['finmind-health'], { now: retryNow, execute: executeJob })).toBe(0)
      expect(fs.existsSync(path.join(root, 'cron-runs/finmind-health', `${DAY}.json`))).toBe(true)
      const recoveredHealth = readJson(root, 'finmind-health/finmind-tier-health.json')
      expect(recoveredHealth.markers['finmind-health-check-failed']).toBeUndefined()
      expect(recoveredHealth.markers['finmind-tier-status'].status).toBe('healthy')
      expect(stripTimestamps(recoveredHealth)).toEqual(cleanHealth)
    } finally {
      fs.rmSync(cleanRoot, { recursive: true, force: true })
    }
  })

  it('succeeds (exit 0) on 2027-01-01 market holiday（原本就對、不能弄壞）', async () => {
    vi.setSystemTime(holidayNow)
    installUserInfoFetch({ fail: false })
    expect(await runCron(['finmind-health'], { now: holidayNow, execute: executeJob })).toBe(0)
    expect(fs.existsSync(path.join(root, 'cron-runs/finmind-health', `${HOLIDAY}.json`))).toBe(true)
    expect(
      readJson(root, 'finmind-health/finmind-tier-health.json').markers['finmind-tier-status']
        .status
    ).toBe('healthy')
  })

  it('PD-102 M5: HTTP 200 without tier fails (exit 4, clears stale healthy), while low tier Free still completes (exit 0)', async () => {
    // Yesterday healthy
    installUserInfoFetch({ fail: false })
    vi.setSystemTime(yesterdayNow)
    expect(await runCron(['finmind-health'], { now: yesterdayNow, execute: executeJob })).toBe(0)

    // Today HTTP 200 with {} (no level_title/level) → exit 4, failed marker, no cron-runs, stale healthy cleared
    vi.setSystemTime(now)
    installUserInfoFetch({ customBody: {} })
    expect(await runCron(['finmind-health'], { now, execute: executeJob })).toBe(4)
    expect(fs.existsSync(path.join(root, 'cron-runs/finmind-health', `${DAY}.json`))).toBe(false)
    const afterEmpty = readJson(root, 'finmind-health/finmind-tier-health.json')
    expect(afterEmpty.markers['finmind-tier-status']).toBeUndefined()
    expect(afterEmpty.markers['finmind-health-check-failed']).toMatchObject({
      key: 'finmind-health-check-failed',
      severity: 'critical',
      checkedAt: now.toISOString(),
    })

    // Same-day retry returns a real low tier (Free) → completes (exit 0, cron-runs written, degraded marker)
    vi.setSystemTime(retryNow)
    installUserInfoFetch({ customBody: { status: 200, level_title: 'Free' } })
    expect(await runCron(['finmind-health'], { now: retryNow, execute: executeJob })).toBe(0)
    expect(fs.existsSync(path.join(root, 'cron-runs/finmind-health', `${DAY}.json`))).toBe(true)
    const afterFree = readJson(root, 'finmind-health/finmind-tier-health.json')
    expect(afterFree.markers['finmind-health-check-failed']).toBeUndefined()
    expect(afterFree.markers['finmind-tier-degraded']).toMatchObject({
      key: 'finmind-tier-degraded',
      tier: 'Free',
    })
  })
})
