// @vitest-environment node
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { benchmarkJob } from './benchmark-telegram-replay.mjs'
import { runCron } from '../../scripts/cron/run-cron.mjs'

const jobs = fs
  .readdirSync('deploy/systemd')
  .filter((name) => name.endsWith('.timer'))
  .map((name) => name.slice(4, -6))
  .filter((name) => !['collect-chips', 'podcast-snapshot'].includes(name))
const daily = [
  'server-health',
  'daily-snapshot',
  'benchmark-lane-verify',
  'finmind-health',
  'compute-valuations',
  'holdings-price-index',
]
const monday = new Date('2026-12-14T22:00:00+08:00')
const saturday = new Date('2026-12-12T22:00:00+08:00')
let root
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-cron-'))
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', root)
  vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('offline')
    })
  )
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  fs.rmSync(root, { recursive: true, force: true })
})

it.each(jobs)(
  '%s dispatches once per due day and skips closed slots before locking',
  async (job) => {
    const execute = vi.fn(async () => true)
    const call = (now) => runCron([job], { now, execute })
    expect(await call(saturday)).toBe(0)
    if (!daily.includes(job)) expect(fs.readdirSync(root)).toEqual([])
    expect(await call(monday)).toBe(0)
    expect(await call(monday)).toBe(0)
    expect(execute).toHaveBeenCalledTimes(daily.includes(job) ? 2 : 1)
    expect(fs.existsSync(path.join(root, 'cron-runs', job, '2026-12-14.json'))).toBe(true)
    expect(fetch).not.toHaveBeenCalled()
  }
)
it('stops HPI at the first error and resumes without repeating completed dates', async () => {
  const args = ['holdings-price-index', '--from', '2026-12-11', '--to', '2026-12-14']
  const execute = vi
    .fn()
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false)
    .mockResolvedValue(true)
  expect(await runCron(args, { now: monday, execute })).toBe(3)
  expect(await runCron(args, { now: monday, execute })).toBe(0)
  expect(execute.mock.calls.map(([, ctx]) => ctx.day)).toEqual([
    '2026-12-11',
    '2026-12-12',
    '2026-12-12',
    '2026-12-13',
    '2026-12-14',
  ])
})

it('Q-T3: Saturday 23:25 runs holdings-price-index in promote mode targeting Friday (and skips if target inputs missing)', async () => {
  vi.stubEnv('HOLDINGS_EVIDENCE_DATA_DIR', '')
  const { executeJob } = await import('../../scripts/cron/jobs.mjs')
  const { writeClosePrices } = await import('../../api/_lib/close-price-store.js')
  const { sealHoldingsEvidence } = await import('../../api/_lib/holdings-evidence-store.js')
  const satNow = new Date('2026-12-12T23:25:00+08:00')
  const runSupervisor = vi.fn(async ({ argv, writeLine }) => {
    await writeLine(JSON.stringify({ mode: argv[1], targetDate: argv[3], exitCode: 0 }))
    return 0
  })
  const writeInputs = async (date) => {
    await writeClosePrices(date, {
      date,
      asOf: `${date}T13:30:00+08:00`,
      basis: 'shioaji-raw',
      prices: {
        2330: { close: 1000, previousClose: 990, ts: `${date}T13:30:00+08:00`, exchange: 'TSE' },
      },
      errors: [],
      meta: {
        source: 'shioaji',
        sourceUniverse: 'active',
        collector: 'fixture',
        collectedAt: `${date}T14:00:00.000Z`,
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
    await sealHoldingsEvidence({
      schemaVersion: 1,
      portfolioId: 'me',
      economicDate: date,
      rows: [{ code: '2330', qty: '1000' }],
      sourceKind: 'brain',
      sourceSha256: '0'.repeat(64),
      runId: `test-${date}`,
      sealedAt: `${date}T14:00:00.000Z`,
    })
  }
  const runOnce = () =>
    runCron(['holdings-price-index'], {
      now: satNow,
      execute: (job, ctx) => executeJob(job, { ...ctx, runSupervisor }),
    })

  // Seed canonical head so M3 bootstrap guard allows scheduled runs.
  const seedHead = async (date, pid = 'me') => {
    const { writeHead } = await import('../../api/_lib/holdings-price-index-store.js')
    await writeHead(
      'canonical',
      pid,
      {
        planHash: 'a'.repeat(64),
        latestObservationDate: date,
        latestRecordKind: 'candidate',
        latestRecordHash: 'b'.repeat(64),
        seriesId: '0123456789abcdef',
        seriesStartDate: date,
        previousSeriesCount: 0,
        stalePending: false,
        updatedAt: `${date}T14:00:00.000Z`,
      },
      null
    )
  }
  await seedHead('2026-12-10')

  // Having Saturday's files does not satisfy Friday's target.
  await writeInputs('2026-12-12')
  expect(await runOnce()).toBe(3)
  expect(runSupervisor).not.toHaveBeenCalled()

  await writeInputs('2026-12-11')
  expect(await runOnce()).toBe(0)
  expect(runSupervisor).toHaveBeenCalledTimes(1)
  expect(runSupervisor.mock.calls[0][0].argv).toEqual(['--mode', 'promote', '--target-date', '2026-12-11'])
  expect(fs.existsSync(path.join(root, 'cron-runs', 'holdings-price-index', '2026-12-12.json'))).toBe(true)
  expect(JSON.parse(fs.readFileSync(path.join(root, 'hpi-receipts', '2026-12-12.json'), 'utf8'))).toMatchObject({
    mode: 'promote',
    targetDate: '2026-12-11',
    exitCode: 0,
  })
})

it('M3: scheduled HPI refuses empty canonical store, runs if any portfolio is active, and fails closed on head read error', async () => {
  vi.stubEnv('HOLDINGS_EVIDENCE_DATA_DIR', '')
  const { executeJob } = await import('../../scripts/cron/jobs.mjs')
  const { writeClosePrices } = await import('../../api/_lib/close-price-store.js')
  const { sealHoldingsEvidence } = await import('../../api/_lib/holdings-evidence-store.js')
  const { writeHead } = await import('../../api/_lib/holdings-price-index-store.js')
  const target = '2026-12-11'
  const runDay = '2026-12-12'
  const satNow = new Date(`${runDay}T23:25:00+08:00`)

  await writeClosePrices(target, {
    date: target,
    asOf: `${target}T13:30:00+08:00`,
    basis: 'shioaji-raw',
    prices: {
      2330: { close: 1000, previousClose: 990, ts: `${target}T13:30:00+08:00`, exchange: 'TSE' },
    },
    errors: [],
    meta: {
      source: 'shioaji',
      sourceUniverse: 'active',
      collector: 'fixture',
      collectedAt: `${target}T14:00:00.000Z`,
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
  await sealHoldingsEvidence({
    schemaVersion: 1,
    portfolioId: 'me',
    economicDate: target,
    rows: [{ code: '2330', qty: '1000' }],
    sourceKind: 'brain',
    sourceSha256: '0'.repeat(64),
    runId: 'm3-test',
    sealedAt: `${target}T14:00:00.000Z`,
  })

  // 1. Empty canonical store → exit 3, supervisor not called, no receipt, explicit message logged.
  const logs = []
  const runSupervisor = vi.fn(async ({ argv, writeLine }) => {
    await writeLine(JSON.stringify({ mode: argv[1], targetDate: argv[3], exitCode: 0 }))
    return 0
  })
  expect(
    await runCron(['holdings-price-index'], {
      now: satNow,
      execute: (job, ctx) =>
        executeJob(job, { ...ctx, runSupervisor, log: (line) => logs.push(line) }),
    })
  ).toBe(3)
  expect(runSupervisor).not.toHaveBeenCalled()
  expect(fs.existsSync(path.join(root, 'cron-runs', 'holdings-price-index', `${runDay}.json`))).toBe(false)
  expect(logs).toContain('holdings-price-index 正式區還沒啟用，要先手動跑一次')

  // 2. Read failure even if another portfolio has a head → exit 3, NOT treated as unbootstrapped.
  const readErrorLogs = []
  const readHeadThrowing = vi.fn(async (_mode, pid) => {
    if (pid === 'me') throw new Error('corrupt head json')
    return { payload: { latestObservationDate: target } }
  })
  expect(
    await runCron(['holdings-price-index'], {
      now: satNow,
      execute: (job, ctx) =>
        executeJob(job, {
          ...ctx,
          runSupervisor,
          readHead: readHeadThrowing,
          log: (line) => readErrorLogs.push(line),
        }),
    })
  ).toBe(3)
  expect(runSupervisor).not.toHaveBeenCalled()
  expect(fs.existsSync(path.join(root, 'cron-runs', 'holdings-price-index', `${runDay}.json`))).toBe(false)
  expect(readErrorLogs.some((line) => line.includes('正式區還沒啟用'))).toBe(false)

  // 3. Corrupt head JSON on disk → exit 3, supervisor not called, no receipt.
  const corruptPath = path.join(root, 'holdings-price-index', 'portfolios', 'me', 'heads', 'current.json')
  fs.mkdirSync(path.dirname(corruptPath), { recursive: true })
  fs.writeFileSync(corruptPath, '{not valid json')
  const corruptLogs = []
  expect(
    await runCron(['holdings-price-index'], {
      now: satNow,
      execute: (job, ctx) =>
        executeJob(job, { ...ctx, runSupervisor, log: (line) => corruptLogs.push(line) }),
    })
  ).toBe(3)
  expect(runSupervisor).not.toHaveBeenCalled()
  expect(corruptLogs.some((line) => line.includes('正式區還沒啟用'))).toBe(false)

  // 4. Valid canonical head on disk → runs normally.
  fs.rmSync(corruptPath)
  await writeHead(
    'canonical',
    'me',
    {
      planHash: 'a'.repeat(64),
      latestObservationDate: '2026-12-10',
      latestRecordKind: 'candidate',
      latestRecordHash: 'b'.repeat(64),
      seriesId: '0123456789abcdef',
      seriesStartDate: '2026-12-10',
      previousSeriesCount: 0,
      stalePending: false,
      updatedAt: '2026-12-10T14:00:00.000Z',
    },
    null
  )
  expect(
    await runCron(['holdings-price-index'], {
      now: satNow,
      execute: (job, ctx) => executeJob(job, { ...ctx, runSupervisor }),
    })
  ).toBe(0)
  expect(runSupervisor).toHaveBeenCalledTimes(1)
})

it('Q-T4: --from 2027-01-06 --to 2027-01-08 targets 1/5, 1/6, 1/7 in order with day-keyed receipts', async () => {
  vi.stubEnv('HOLDINGS_EVIDENCE_DATA_DIR', '')
  const { executeJob } = await import('../../scripts/cron/jobs.mjs')
  const { writeClosePrices } = await import('../../api/_lib/close-price-store.js')
  const { sealHoldingsEvidence } = await import('../../api/_lib/holdings-evidence-store.js')
  const { writeHead } = await import('../../api/_lib/holdings-price-index-store.js')
  await writeHead(
    'canonical',
    'me',
    {
      planHash: 'a'.repeat(64),
      latestObservationDate: '2027-01-04',
      latestRecordKind: 'candidate',
      latestRecordHash: 'b'.repeat(64),
      seriesId: '0123456789abcdef',
      seriesStartDate: '2027-01-04',
      previousSeriesCount: 0,
      stalePending: false,
      updatedAt: '2027-01-04T14:00:00.000Z',
    },
    null
  )
  for (const date of ['2027-01-05', '2027-01-06', '2027-01-07']) {
    await writeClosePrices(date, {
      date,
      asOf: `${date}T13:30:00+08:00`,
      basis: 'shioaji-raw',
      prices: {
        2330: { close: 1000, previousClose: 990, ts: `${date}T13:30:00+08:00`, exchange: 'TSE' },
      },
      errors: [],
      meta: {
        source: 'shioaji',
        sourceUniverse: 'active',
        collector: 'fixture',
        collectedAt: `${date}T14:00:00.000Z`,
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
    await sealHoldingsEvidence({
      schemaVersion: 1,
      portfolioId: 'me',
      economicDate: date,
      rows: [{ code: '2330', qty: '1000' }],
      sourceKind: 'brain',
      sourceSha256: '0'.repeat(64),
      runId: `test-${date}`,
      sealedAt: `${date}T14:00:00.000Z`,
    })
  }
  const runSupervisor = vi.fn(async ({ argv, writeLine }) => {
    await writeLine(JSON.stringify({ mode: argv[1], targetDate: argv[3], exitCode: 0 }))
    return 0
  })
  expect(
    await runCron(['holdings-price-index', '--from', '2027-01-06', '--to', '2027-01-08'], {
      now: new Date('2027-01-08T23:25:00+08:00'),
      execute: (job, ctx) => executeJob(job, { ...ctx, runSupervisor }),
    })
  ).toBe(0)
  expect(runSupervisor.mock.calls.map(([opts]) => opts.argv)).toEqual([
    ['--mode', 'promote', '--target-date', '2027-01-05'],
    ['--mode', 'promote', '--target-date', '2027-01-06'],
    ['--mode', 'promote', '--target-date', '2027-01-07'],
  ])
  for (const [receiptDay, targetDate] of [
    ['2027-01-06', '2027-01-05'],
    ['2027-01-07', '2027-01-06'],
    ['2027-01-08', '2027-01-07'],
  ]) {
    expect(
      JSON.parse(fs.readFileSync(path.join(root, 'hpi-receipts', `${receiptDay}.json`), 'utf8'))
    ).toMatchObject({ mode: 'promote', targetDate, exitCode: 0 })
  }
})
it('timestamps CLI errors without echoing arguments', () => {
  const result = spawnSync(process.execPath, ['scripts/cron/run-cron.mjs', 'invalid-argument'], {
    encoding: 'utf8',
    env: {},
  })
  expect(result.status).toBe(2)
  expect(result.stderr).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}\+08:00 /)
  expect(result.stderr).not.toContain('invalid-argument')
})

it.each([
  ['collect-close', '--date', '2026-12-11'],
  ['holdings-price-index', '--date', '2026-12-31'],
  ['holdings-price-index', '--from', '2026-02-30', '--to', '2026-12-01'],
  ['bad-job'],
])('rejects invalid scope %s', async (...args) => {
  expect(await runCron(args, { now: monday })).toBe(2)
  expect(fs.readdirSync(root)).toEqual([])
})
it('refuses cloud mode, missing or relative roots and reports a live lock', async () => {
  const { withCronLock } = await import('../../api/_lib/cron-lock.js')
  const call = () => runCron(['collect-news'], { now: monday })
  expect(await withCronLock('daily-collect-news', {}, call)).toBe(5)
  vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '0')
  expect(await call()).toBe(2)
  vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', 'relative')
  expect(await call()).toBe(2)
})
it('timestamps continuation lines and split UTF-8 chunks', async () => {
  const { timestampLines } = await import('../../scripts/lib/taipei-stderr.mjs')
  const chunks = []
  const stream = { write: (b) => chunks.push(b) }
  timestampLines(stream)
  const data = Buffer.from('甲\n乙\n\n')
  stream.write(data.subarray(0, 1))
  stream.write(data.subarray(1))
  expect(
    Buffer.concat(chunks)
      .toString()
      .replace(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}\+08:00 /gm, '@')
  ).toBe('@甲\n@乙\n@\n')
})

it('skips weekday market holidays and defers backfills during Sunday maintenance', async () => {
  const execute = vi.fn(async () => true)
  expect(
    await runCron(['collect-news'], { now: new Date('2026-02-17T18:00:00+08:00'), execute })
  ).toBe(0)
  const now = new Date('2026-12-13T06:59:00+08:00')
  expect(
    await runCron(['warm-finmind-dataset@price', '--date', '2026-12-11'], { now, execute })
  ).toBe(3)
  expect(await runCron(['finmind-health'], { now, execute })).toBe(3)
  expect(execute).not.toHaveBeenCalled()
  expect(fs.readdirSync(root)).toEqual([])
})
it('rejects premature close and never converts a failed receipt into success', async () => {
  const execute = vi.fn(async () => true)
  expect(
    await runCron(['collect-close'], { now: new Date('2026-12-14T21:59:00+08:00'), execute })
  ).toBe(3)
  const directory = path.join(root, 'cron-runs', 'collect-close')
  fs.mkdirSync(directory, { recursive: true })
  fs.writeFileSync(path.join(directory, '2026-12-14.json'), '{}')
  expect(await runCron(['collect-close'], { now: monday, execute })).toBe(4)
  expect(execute).not.toHaveBeenCalled()
})

it('exits after writing a fixed calendar even with the API cache loaded', () => {
  const twt48uJson = fs.readFileSync(
    path.resolve(process.cwd(), 'tests/fixtures/event-calendar/twt48u-20261223.json'),
    'utf8'
  )
  const preload = path.join(root, 'offline.mjs')
  fs.writeFileSync(
    preload,
    `
    // The day before a fixed event, so there is a calendar to write while FinMind is offline.
    const RealDate = Date
    globalThis.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : ['2026-12-08T16:10:00+08:00'])) }
    }
    const twt48uBody = ${JSON.stringify(twt48uJson)}
    globalThis.fetch = async (url) => {
      const href = String(url || '')
      if (href.includes('TWT49U')) {
        return new Response(JSON.stringify({ stat: '很抱歉，沒有符合條件的資料!' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (href.includes('exDailyQ')) {
        const parsed = new URL(href)
        const toCompact = (raw) => {
          const [y, m, d] = String(raw || '').split('/')
          return `${parseInt(y, 10) + 1911}${m}${d}`
        }
        const dateRange = `${toCompact(parsed.searchParams.get('startDate'))}~${toCompact(parsed.searchParams.get('endDate'))}`
        return new Response(
          JSON.stringify({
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
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      if (href.includes('twse.com.tw')) {
        return new Response(twt48uBody, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ status: 200, msg: 'success', data: [] }), { status: 200 })
    }
    // A dependency can leave a referenced handle even after all writes resolve.
    setInterval(() => {}, 60000)
  `
  )
  const run = () =>
    spawnSync(
      process.execPath,
      ['--import', preload, 'scripts/cron/run-cron.mjs', 'collect-daily-events'],
      {
        env: {
          PD_STORAGE_LOCAL_ONLY: '1',
          STORAGE_LOCAL_DATA_DIR: root,
          EVENT_COLLECTION_CODES: '2330',
        },
        encoding: 'utf8',
        timeout: 5000,
      }
    )
  const first = run()
  expect(first.stdout).toContain('completed')
  expect(first.error).toBeUndefined()
  expect(first.status).toBe(0)
  expect(fs.existsSync(path.join(root, 'daily-events/latest.json'))).toBe(true)
  expect(run().stdout).toContain('already done')
}, 15000)

it('reports a worker error on stderr without copying a private message or payload', async () => {
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import {runCron} from './scripts/cron/run-cron.mjs'
    process.exitCode=await runCron(['collect-news'],{
      now:new Date('2026-12-14T18:00:00+08:00'),
      execute:async()=>{throw Object.assign(new Error('permission denied: private-roster 9999 amount=12345\\nsecond-line'),{
        name:'StorageError',code:'EACCES',payload:{label:'private-payload'}
      })}
    })
  `,
    ],
    {
      encoding: 'utf8',
      env: { PD_STORAGE_LOCAL_ONLY: '1', STORAGE_LOCAL_DATA_DIR: root },
      timeout: 5000,
    }
  )
  expect(result.status).toBe(4)
  expect(result.stderr).toMatch(
    /\+08:00 .*collect-news.*2026-12-14.*StorageError.*EACCES.*permission denied/i
  )
  expect(result.stderr).not.toMatch(/private-|9999|12345|second-line|amount/)
  expect(result.stderr.trim().split('\n')).toHaveLength(1)
})
it('recognizes completed backfills during Sunday maintenance without starting a worker', async () => {
  const execute = vi.fn(async () => true)
  const args = ['warm-finmind-dataset@price', '--date', '2026-12-11']
  expect(await runCron(args, { now: saturday, execute })).toBe(0)
  const report = vi.fn()
  expect(await runCron(args, { now: new Date('2026-12-13T06:30:00+08:00'), execute, report })).toBe(
    0
  )
  expect(report).toHaveBeenCalledWith(expect.stringContaining('already done'))
  expect(execute).toHaveBeenCalledTimes(1)
})

it('keeps CLI progress visible while masking upstream warnings and thrown data', () => {
  const preload = path.join(root, 'diagnostics.mjs')
  fs.writeFileSync(
    preload,
    `
    const RealDate = Date
    globalThis.Date = class extends RealDate {
      static now() { return RealDate.parse('2026-12-14T16:10:00+08:00') }
      constructor(...args) { super(...(args.length ? args : [Date.now()])) }
    }
    setInterval(() => {}, 60000)
    globalThis.fetch=async()=>{
      console.info('probe reached')
      console.error('(node:1) [DEP0040] DeprecationWarning: private-deprecation')
      console.warn('private-warning', {portfolio:'test-roster',amount:12345})
      throw Object.assign(new TypeError('network failure: private-response 9999'),{code:'ECONNRESET'})
    }
  `
  )
  const result = spawnSync(
    process.execPath,
    ['--import', preload, 'scripts/cron/run-cron.mjs', 'finmind-health'],
    {
      encoding: 'utf8',
      timeout: 5000,
      env: { PD_STORAGE_LOCAL_ONLY: '1', STORAGE_LOCAL_DATA_DIR: root, FINMIND_TOKEN: 'fixture' },
    }
  )
  expect(result.status).toBe(4)
  expect(result.stdout).toContain('probe reached')
  expect(result.stderr).toContain('finmind-health warn')
  expect(result.stderr).toContain('warn DeprecationWarning DEP0040')
  expect(result.stderr).not.toContain('finmind-health error name=Error code=UNKNOWN')
  expect(result.stderr).toContain('name=TypeError code=ECONNRESET message=network failure')
  expect(result.stdout + result.stderr).not.toMatch(/private-|test-roster|12345|9999/)
})

it.each([
  ['a', true, false, 0],
  ['b', false, false, 0],
  ['c', true, true, 3],
  ['d', false, true, 3],
])(
  'benchmark Telegram %s delivery=%s readFailure=%s exit=%i',
  (_, delivery, readFailure, exit) => {
    const { child, messages, receipt } = benchmarkJob(root, { delivery, readFailure })
    expect(receipt.failures.map((f) => f.stage)).toEqual(readFailure ? ['benchmark_read'] : [])
    expect.soft(child.status).toBe(exit)
    expect.soft(messages.length).toBe(1)
    expect.soft(messages[0]).toContain('2026-09-30')
    expect.soft(messages[0]).toContain('2026-10-24')
    expect.soft(messages[0]).toContain('missing_lane: 5')
    expect.soft(messages[0]).toContain('missing_key: 20')
    expect(receipt.alerts).toHaveLength(25)
    expect(receipt.alerts.every((action) => action.ok === delivery)).toBe(true)
    const warnings = child.stderr
      .split('\n')
      .filter((line) => line.includes('benchmark-lane-verify warn') && line.includes('Telegram'))
    expect(warnings.length).toBe(delivery ? 0 : 1)
    if (!delivery) expect(warnings[0]).toContain('Telegram delivery failed')
  },
  185000
)

it.each([{ load: false }, { blank: true }])(
  'benchmark Telegram absent configuration %o',
  (options) => {
    const { child, messages, receipt } = benchmarkJob(root, options)
    expect(messages).toEqual([])
    expect(child.stderr.match(/Telegram not configured/g)).toHaveLength(1)
    expect(receipt.alerts[0]).toMatchObject({ ok: false, reason: 'telegram_not_configured' })
    expect(child.status).toBe(0)
  },
  185000
)

it.each([
  ['runtime', 1],
  ['partial', 0],
  ['absent', 0],
  ['both', 1],
  ['process', 1],
])(
  'benchmark Telegram runtime file %s sends %i without exposing settings',
  (config, sent) => {
    const { child, messages, receipt } = benchmarkJob(root, { config })
    expect(child.status).toBe(0)
    expect(messages.length).toBe(sent)
    expect(receipt.alerts.every((action) => action.ok === Boolean(sent))).toBe(true)
    const output = child.stdout + child.stderr + JSON.stringify(receipt.alerts)
    expect(output.includes('fixture')).toBe(false)
    expect(child.stderr.match(/Telegram not configured/g) ?? []).toHaveLength(1 - sent)
  },
  185000
)

it('benchmark missing credentials warn once even without alert actions', () => {
  const { child, messages, receipt } = benchmarkJob(root, { config: 'absent', quiet: true })
  expect(child.status).toBe(0)
  expect(messages).toEqual([])
  expect(receipt.alerts).toEqual([])
  expect(child.stderr.match(/Telegram not configured/g)).toHaveLength(1)
}, 185000)

// launchd starts every job through the `current` symlink and declares the SSD data directory, but no
// WORKSPACE_ROOT. In-process tests cannot see that shape: these two jobs failed on every production run.
it.each(['daily-snapshot', 'morning-note'])(
  '%s gets past its state root when launched the way launchd launches it',
  (job) => {
    fs.symlinkSync(process.cwd(), path.join(root, 'current'))
    const data = path.join(root, 'data')
    fs.mkdirSync(data)
    const offline =
      "globalThis.fetch = async () => { throw new Error('offline') }; const RealDate = Date; const at = RealDate.parse('2026-12-14T22:10:00+08:00'); globalThis.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : [at])) } static now() { return at } }"
    const { status, stderr } = spawnSync(
      process.execPath,
      [
        '--import',
        'data:text/javascript,' + encodeURIComponent(offline),
        path.join(root, 'current', 'scripts', 'cron', 'run-cron.mjs'),
        job,
      ],
      {
        cwd: path.join(root, 'current'),
        encoding: 'utf8',
        timeout: 60000,
        env: {
          HOME: root,
          PATH: '/usr/bin:/bin',
          TZ: 'Asia/Taipei',
          NODE_ENV: 'production',
          PD_STORAGE_LOCAL_ONLY: '1',
          STORAGE_LOCAL_DATA_DIR: data,
        },
      }
    )
    // The data directory is empty, so the job still stops, but on its first real input.
    expect(status, stderr).toBe(4)
    expect(stderr).not.toContain('WORKSPACE_ROOT')
    expect(stderr).toContain(
      job === 'daily-snapshot' ? 'missing input: server holdings' : 'missing local holdings'
    )
  },
  70000
)

it.each([
  ['no_price_data', 'missing-close'],
  ['close_price_not_today', 'stale-close'],
  ['holdings_unreadable', 'corrupt-holdings'],
  ['no_holdings', 'empty-holdings'],
])(
  'records safe failure reason %s on generate-daily-analysis and confirm-daily-report markers',
  async (expectedReason, scenario) => {
    const { executeJob } = await import('../../scripts/cron/jobs.mjs')
    const { readLastSuccess } = await import('../../api/_lib/last-success-store.js')
    const { writeClosePrices } = await import('../../api/_lib/close-price-store.js')
    const { saveAnalysisHistoryReport } = await import('../../api/_lib/analysis-history.js')
    const day = '2026-12-23'
    const now = new Date('2026-12-23T22:55:00+08:00')

    const holdingsPath = path.join(root, 'holdings.json')
    if (scenario === 'corrupt-holdings') {
      fs.writeFileSync(holdingsPath, '{not-json', 'utf8')
    } else if (scenario === 'empty-holdings') {
      fs.writeFileSync(holdingsPath, '[]', 'utf8')
    } else {
      fs.writeFileSync(
        holdingsPath,
        JSON.stringify([{ code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' }]),
        'utf8'
      )
    }

    if (
      scenario === 'stale-close' ||
      scenario === 'corrupt-holdings' ||
      scenario === 'empty-holdings'
    ) {
      const closeDate = scenario === 'stale-close' ? '2026-12-22' : day
      await writeClosePrices(closeDate, {
        date: closeDate,
        asOf: `${closeDate}T13:30:00+08:00`,
        basis: 'shioaji-raw',
        prices: {
          2330: {
            close: 1000,
            previousClose: 990,
            ts: `${closeDate}T13:30:00+08:00`,
            exchange: 'TSE',
          },
        },
        errors: [],
        meta: {
          source: 'shioaji',
          sourceUniverse: 'active',
          collector: 'fixture',
          collectedAt: `${closeDate}T14:00:00.000Z`,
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
    }

    await saveAnalysisHistoryReport({
      id: Date.parse('2026-12-23T22:35:00+08:00'),
      date: '2026/12/23',
      marketDate: day,
      time: '22:35',
      reportFormat: 'fixed',
      analysisStage: 't0-preliminary',
      analysisStatus: 'partial',
      fixedMarketNote: { schemaVersion: 1, kind: 'closing', dataDate: day, blocks: [] },
    })

    if (scenario === 'corrupt-holdings') {
      await expect(executeJob('generate-daily-analysis', { now, day, root })).rejects.toThrow()
    } else {
      expect(await executeJob('generate-daily-analysis', { now, day, root })).toBe(false)
    }
    const genMarker = await readLastSuccess('generate-daily-analysis', null, {
      accessOverride: 'private',
    })
    expect(genMarker?.reason).toBe(expectedReason)
    expect(String(genMarker?.reason || '')).not.toMatch(/2330|1000|\//)

    expect(await executeJob('confirm-daily-report', { now, day, root })).toBe(false)
    const confirmMarker = await readLastSuccess('confirm-daily-report', null, {
      accessOverride: 'private',
    })
    expect(confirmMarker?.reason).toBe(expectedReason)
    expect(String(confirmMarker?.reason || '')).not.toMatch(/2330|1000|\//)
  }
)

it.each([
  ['1 of 4 missing', '2454', 'collect-close 2026-12-14 completed (1 檔今天沒有收盤價)', 1],
  ['all 4 on-date', null, 'collect-close 2026-12-14 completed', undefined],
])(
  'collect-close runCron report and receipt (%s)',
  async (_label, offDateCode, expectedReport, expectedMissingCount) => {
    const day = '2026-12-14'
    const prevDay = '2026-12-11'
    const codes = ['2330', '2317', '2454', '2308']
    const { buildTrackedStocksSnapshot, writeTrackedStocksSnapshot } =
      await import('../../api/_lib/tracked-stocks.js')

    vi.stubEnv('WORKSPACE_ROOT', root)
    vi.stubEnv('HOLDINGS_EVIDENCE_DATA_DIR', '')
    vi.stubEnv('SHIOAJI_COLLECTOR_PYTHON', path.join(root, 'collector'))

    const holdings = codes.map((code) => ({ code, name: `Stock${code}`, qty: 1000, cost: 100 }))
    fs.writeFileSync(path.join(root, 'holdings.json'), JSON.stringify(holdings), 'utf8')
    await writeTrackedStocksSnapshot(
      'me',
      buildTrackedStocksSnapshot({
        portfolioId: 'me',
        stocks: codes.map((code) => ({ code, name: `Stock${code}`, type: '股票' })),
        now: monday,
      })
    )

    const payload = {
      date: day,
      asOf: `${day}T13:30:00+08:00`,
      prices: Object.fromEntries(
        codes.map((code) => [
          code,
          {
            close: 100,
            ts: code === offDateCode ? `${prevDay}T13:30:00+08:00` : `${day}T13:30:00+08:00`,
            exchange: 'TSE',
          },
        ])
      ),
      errors: [],
    }
    fs.writeFileSync(
      path.join(root, 'collector'),
      `#!/bin/sh\necho '${JSON.stringify(payload)}'\n`,
      { mode: 0o700 }
    )

    const reports = []
    expect(await runCron(['collect-close'], { now: monday, report: (l) => reports.push(l) })).toBe(
      0
    )
    expect(reports).toEqual([expectedReport])

    const receipt = JSON.parse(
      fs.readFileSync(path.join(root, 'cron-runs', 'collect-close', `${day}.json`), 'utf8')
    )
    if (expectedMissingCount === undefined) {
      expect(Object.hasOwn(receipt, 'missingCloseCount')).toBe(false)
    } else {
      expect(receipt.missingCloseCount).toBe(expectedMissingCount)
    }
    const serialized = JSON.stringify(receipt) + reports.join('\n')
    for (const code of codes) expect(serialized).not.toContain(code)
  }
)

function seedLocalAuditFixtures(dir, marketDate, yesterday, { omit = [] } = {}) {
  const skip = new Set(omit)
  const put = (rel, value) => {
    const file = path.join(dir, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(value))
  }
  if (!skip.has('close-price')) put(`close-price/${marketDate}.json`, { date: marketDate })
  if (!skip.has('daily-snapshot')) {
    put(`snapshot/daily-manifest/${yesterday}.json`, { snapshotDate: yesterday })
  }
  if (!skip.has('daily-analysis')) {
    put('analysis-history-index.json', {
      reports: [
        { finmindConfirmation: { expectedMarketDate: marketDate }, analysisStatus: 'succeeded' },
      ],
    })
  }
  if (!skip.has('morning-note')) {
    put(`snapshot/morning-note/${marketDate}.json`, {
      marketDate,
      status: 'fresh',
      portfolios: {
        me: {
          format: 'fixed-blocks',
          staleStatus: 'fresh',
          blocks: [{ id: 'summary', type: 'summary', text: '1/1 檔有報價。' }],
        },
      },
    })
  }
  if (!skip.has('news')) put('news-feed/latest.json', { collectedAt: marketDate })
  if (!skip.has('events')) {
    put('daily-events/latest.json', { generatedAt: marketDate, stockCodes: ['2330'] })
  }
  if (!skip.has('finmind')) {
    put('finmind-health/finmind-tier-health.json', { updatedAt: yesterday })
  }
  if (!skip.has('chips')) {
    put('chips-correctness/latest.json', { targetDate: marketDate, ran: true, status: 'live' })
  }
  for (const dataset of ['price', 'institutional', 'margin', 'valuation', 'shareholding']) {
    if (skip.has(`warm-${dataset}`)) continue
    put(`last-success-warm-finmind-${dataset}.json`, { lastSuccessAt: `${marketDate}T12:00:00Z` })
  }
}

it.each(['server-health', 'deep-scan'])(
  '%s appends 報告已寫好 summary on stdout while keeping exit 3 and stderr unchanged',
  (job) => {
    const day = '2026-12-14'
    const marketDate = '2026-12-11'
    const yesterday = '2026-12-13'
    const clock = `const RealDate = Date
      const at = RealDate.parse('${day}T02:00:00+08:00')
      globalThis.Date = class extends RealDate {
        constructor(...args) { super(...(args.length ? args : [at])) }
        static now() { return at }
      }
      globalThis.fetch = async () => { throw new Error('offline') }`
    const runAuditCli = () =>
      spawnSync(
        process.execPath,
        [
          '--import',
          'data:text/javascript,' + encodeURIComponent(clock),
          'scripts/cron/run-cron.mjs',
          job,
        ],
        {
          env: { PD_STORAGE_LOCAL_ONLY: '1', STORAGE_LOCAL_DATA_DIR: root },
          encoding: 'utf8',
          timeout: 10000,
        }
      )

    seedLocalAuditFixtures(root, marketDate, yesterday, {
      omit: ['daily-analysis', 'morning-note', 'warm-shareholding'],
    })
    const failing = runAuditCli()
    expect(failing.status, failing.stderr).toBe(3)
    const dailyJobLines = failing.stderr
      .split(/\r?\n/)
      .filter((line) => line.includes('daily job:'))
    expect(dailyJobLines).toHaveLength(1)
    expect(dailyJobLines[0]).toMatch(
      new RegExp(
        `^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}\\+08:00 \\[cron:${job}\\] daily job: incomplete or deferred$`
      )
    )
    expect(failing.stdout).toContain(
      `${job} ${day} stopped (exit 3)（報告已寫好，13 項有 3 項沒過）`
    )
    expect(fs.existsSync(path.join(root, job, `${day}.json`))).toBe(true)

    seedLocalAuditFixtures(root, marketDate, yesterday)
    const passing = runAuditCli()
    expect(passing.status, passing.stderr).toBe(0)
    expect(passing.stderr).not.toContain('daily job:')
    expect(passing.stdout.trim()).toBe(`${job} ${day} completed`)
  },
  30000
)
