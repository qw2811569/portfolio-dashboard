// @vitest-environment node
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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
    '2026-12-14',
    '2026-12-14',
  ])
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
  const preload = path.join(root, 'offline.mjs')
  fs.writeFileSync(
    preload,
    `
    const RealDate = Date
    globalThis.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : ['2026-12-14T16:10:00+08:00'])) }
    }
    globalThis.fetch = () => { throw new Error('offline') }
  `
  )
  const run = () =>
    spawnSync(
      process.execPath,
      ['--import', preload, 'scripts/cron/run-cron.mjs', 'collect-daily-events'],
      {
        env: { PD_STORAGE_LOCAL_ONLY: '1', STORAGE_LOCAL_DATA_DIR: root },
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
