// @vitest-environment node
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { schedule } from '../../scripts/cron/schedule.mjs'
import { getDatasetPublishWindow } from '../../src/lib/dataAdapters/finmindDatasetRegistry.js'

// Independent contract for the IDs that carry a freshness deadline in the CLI.
const producers = {
  'close-price': ['collect-close'],
  'target-prices': ['collect-target-prices'],
  valuation: ['compute-valuations'],
  'analyst-reports': ['collect-target-prices'],
  'finmind-day-cache': ['price', 'institutional', 'margin', 'valuation', 'shareholding'].map(
    (key) => 'warm-finmind-dataset@' + key
  ),
  hpi: ['holdings-price-index'],
  benchmark: ['daily-snapshot', 'benchmark-lane-verify'],
  'page-daily': ['generate-daily-analysis', 'confirm-daily-report'],
  'page-chips': ['collect-chips'],
  'page-news': ['collect-news'],
  'morning-note': ['morning-note'],
  'daily-events': ['collect-daily-events'],
  'portfolio-snapshots': ['daily-snapshot'],
  'holdings-evidence': ['collect-close'],
  'corporate-actions': ['collect-corporate-action-preannouncements'],
  'finmind-health': ['finmind-health'],
  'ops-health': ['server-health'],
}

let root
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'check-schedule-'))
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

function write(rel, value) {
  const file = path.join(root, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value))
}

function check(at = '2026-12-14T01:00:00+08:00', preload = '') {
  const offline = "globalThis.fetch = async () => { throw new Error('offline') }"
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [
      '--import', 'data:text/javascript,' + encodeURIComponent(offline + '\n' + preload),
      'scripts/prod-check.mjs',
      '--data-dir', path.join(root, 'data'),
      '--log-dir', path.join(root, 'logs'),
      '--now', at,
    ],
    { env: { HOME: root, TZ: 'UTC' }, encoding: 'utf8', timeout: 6000 }
  )
  expect(status, stderr).toBe(0)
  return Object.fromEntries(JSON.parse(stdout).items.map((item) => [item.id, item]))
}

it.each([
  ['06:00', 'benchmark', '2026-12-13', 'ok'],
  ['07:10', 'valuation', '2026-12-13', 'ok'],
  ['07:10', 'finmind-health', '2026-12-13', 'ok'],
  ['23:30', 'benchmark', '2026-12-14', 'stale'],
])('mac-mini %s %s expects %s (%s with yesterday’s data)', (time, id, expected, status) => {
  const latest = '2026-12-13'
  write('data/benchmark-snapshots/snapshot__benchmark__2026-12-13.json', { date: latest })
  write('data/valuation/sample.json', { computedAt: latest })
  write('data/finmind-health/finmind-tier-health.json', {
    schemaVersion: 1,
    updatedAt: latest + 'T07:05:00+08:00',
    markers: {
      'finmind-tier-status': {
        key: 'finmind-tier-status',
        status: 'healthy',
        severity: 'info',
        checkedAt: latest + 'T07:05:00+08:00',
        levelTitle: 'SponsorYear',
        expiresAt: null,
      },
    },
  })
  expect(check('2026-12-14T' + time + ':00+08:00')[id]).toMatchObject({ latest, expected, status })
})

it('mac-mini only dates scheduled outputs and validates every job definition', () => {
  expect(new Set(schedule.map(({ job }) => job)).size).toBe(schedule.length)
  for (const job of ['deep-scan', 'chips-correctness-gate'])
    expect(schedule.some((row) => row.job === job), job).toBe(true)
  // Independent of the schedule, matching the runner's weekday gates.
  const daily = [
    'daily-snapshot',
    'compute-valuations',
    'finmind-health',
    'server-health',
    'benchmark-lane-verify',
    'holdings-price-index',
  ]
  expect(schedule.filter((row) => row.days === 'daily').map((row) => row.job).sort()).toEqual(daily.sort())
  for (const row of schedule) {
    expect(row.time).toMatch(/^([01]\d|2[0-3]):[0-5]\d$/)
    if (!daily.includes(row.job)) expect(row.days).toBe(row.job === 'deep-scan' ? 'monday' : 'trading')
    expect(Number.isInteger(row.limitMinutes) && row.limitMinutes > 0).toBe(true)
  }
  const items = Object.values(check()).filter((item) => item.expected !== null)
  expect(items.map((item) => item.id).sort()).toEqual(Object.keys(producers).sort())
})

// Times observed or documented for the provider, not read from the schedule.
it.each([
  ['price', '17:30'],
  ['institutional', '18:00'],
  ['shareholding', '21:05'],
  ['margin', '21:05'],
])('warms %s after the provider has the same day, and before the closing analysis', (key, published) => {
  const start = (job) => schedule.find((row) => row.job === job).time
  expect(start('warm-finmind-dataset@' + key) > published).toBe(true)
  expect(start('warm-finmind-dataset@' + key) < start('generate-daily-analysis')).toBe(true)
})

// api/finmind.js does not save today's row until 60 minutes after the registered time.
it.each(['price', 'institutional', 'shareholding', 'valuation', 'margin'])(
  'warms %s when the API already saves the row of the same day',
  (key) => {
    const [hour, minute] = schedule
      .find((row) => row.job === 'warm-finmind-dataset@' + key)
      .time.split(':')
      .map(Number)
    const published = getDatasetPublishWindow(key)
    expect(hour * 60 + minute).toBeGreaterThanOrEqual(published.hour * 60 + published.minute + 60)
  }
)

it.each(Object.entries(producers))('mac-mini %s waits for its producers and grace', (id, jobs) => {
  // Monday follows a closed weekend. Compute the boundary independently of the CLI.
  const runDay = id === 'hpi' ? '2026-12-15' : '2026-12-14'
  const runs = jobs.map((job) => {
    const row = schedule.find((entry) => entry.job === job)
    expect(row, job).toBeDefined()
    const start = Date.parse(runDay + 'T' + row.time + ':00+08:00')
    const grace = job === 'benchmark-lane-verify' ? 10 : 15
    return { due: start + (row.limitMinutes + grace) * 60000, days: row.days }
  })
  const deadline = Math.max(...runs.map((run) => run.due))
  const previous =
    id === 'hpi' || runs.some((run) => run.days === 'trading') ? '2026-12-11' : '2026-12-13'
  expect(check(new Date(deadline - 1000).toISOString())[id].expected).toBe(previous)
  expect(check(new Date(deadline).toISOString())[id].expected).toBe('2026-12-14')
}, 20000)

it.each([
  ['2027-01-05T10:00:00+08:00', '2026-12-31'],
  ['2027-01-06T00:04:00+08:00', '2026-12-31'],
  ['2027-01-06T00:06:00+08:00', '2027-01-04'],
])('Q4: mac-mini hpi at %s expects %s', (at, expected) => {
  expect(check(at).hpi.expected).toBe(expected)
})

it('mac-mini TDCC has no Saturday refresh guarantee and still checks both dates', () => {
  const at = '2026-12-20T23:00:00+08:00'
  const file = 'data/tdcc-large-holder/tdcc-large-holder-snapshot.json'
  for (const incomplete of [{ updatedAt: '2026-12-17' }, { snapshots: [{ asOf: '2026-12-11' }] }]) {
    write(file, incomplete)
    expect(check(at).tdcc.status).toBe('empty')
  }
  write(file, { updatedAt: '2026-12-17', snapshots: [{ asOf: '2026-12-11' }] })
  expect(check(at).tdcc).toMatchObject({
    expected: null,
    latest: '2026-12-17',
    detail: expect.stringContaining('資料日 2026-12-11'),
    status: 'ok',
  })
}, 20000)

it('uses the last dataset window even if rescheduled past midnight', () => {
  const url = pathToFileURL(path.resolve('scripts/cron/schedule.mjs'))
  const preload = `
    import { schedule } from ${JSON.stringify(url.href)}
    schedule.find(row => row.job === 'warm-finmind-dataset@price').time = '23:30'
  `
  // Monday's price job plus 35 + 15 minutes is due on Tuesday at 00:20.
  const cache = (at) => check('2026-12-15T' + at + '+08:00', preload)['finmind-day-cache']
  expect(cache('00:19:59').expected).toBe('2026-12-11')
  expect(cache('00:20:00').expected).toBe('2026-12-14')
})
