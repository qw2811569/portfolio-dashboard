// @vitest-environment node

// #1386 · A closed day that collect-chips skips is normal to the correctness gate and to
// server-health, and does not hide a trading day that really is missing. Real collector,
// real gate cron and real health report; only transports and unrelated checks are stubbed.

import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../scripts/notify-alert.mjs', () => ({ notifyAlert: async () => ({ ok: true }) }))

import { handleCollectChips } from '../../api/cron/collect-chips.js'
import { runChipsCorrectnessCron } from '../../scripts/chips-correctness-cron.mjs'
import { runServerHealthReport } from '../../scripts/server-health-report.mjs'

let root
let latest
const quiet = { info() {}, warn() {}, error() {} }

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'chips-closed-health-'))
  latest = path.join(root, 'latest.json')
  vi.stubEnv('CRON_SECRET', 'closed-health-secret')
  vi.stubEnv('GITHUB_TOKEN', 'test-token')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.useFakeTimers({ toFake: ['Date'] })
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

/** The 22:30 Taipei gate run of `day`; `stored` are the days that have a snapshot. */
async function runGate(day, stored, readRecent) {
  const now = new Date(`${day}T22:30:00+08:00`)
  vi.setSystemTime(now)
  const marks = []
  const report = await runChipsCorrectnessCron({
    now,
    reconcile: false,
    deps: {
      logger: quiet,
      readRecentSnapshots:
        readRecent || (async () => stored.map((date) => ({ date, holdings: {} }))),
      readCollectMarker: async () => null,
      markSuccess: async () => marks.push('success'),
      markFailure: async () => marks.push('failed'),
      writeArtifact: async (artifact) => {
        for (const file of [latest, path.join(root, `${artifact.targetDate}.json`)]) {
          await writeFile(file, JSON.stringify(artifact))
          await utimes(file, now, now)
        }
      },
    },
  })
  return { report, marks }
}

/** The 02:00 Taipei health report of `day`. */
async function health(day, readMarker = async () => null) {
  const now = new Date(`${day}T02:00:00+08:00`)
  vi.setSystemTime(now)
  const { report } = await runServerHealthReport({
    now,
    outputDir: path.join(root, 'out'),
    dataDir: root,
    writeFiles: false,
    fetchImpl: async () => new Response('{}', { status: 200 }),
    runCommand: async () => ({ ok: true, exitCode: 0, stdout: '', stderr: '', error: null }),
    webhookRetryDelaysMs: [],
    readMarker,
    chipsCorrectnessArtifactPath: latest,
  })
  return (id) => report.checks.find((check) => check.id === id)
}

describe('chips correctness gate on a closed day', () => {
  it('names the closure instead of a missing snapshot, and stays healthy', async () => {
    const { report, marks } = await runGate('2026-12-25', ['2026-12-24'])
    expect(report).toMatchObject({ ran: false, skipReason: 'market_closed_day' })
    expect(marks).toEqual(['success'])
    expect((await health('2026-12-26'))('chips-correctness-artifact')).toMatchObject({
      status: 'pass',
      details: { freshness: 'fresh', skipReason: 'market_closed_day' },
    })
  })

  it('a missing snapshot on a trading day is still no_today_snapshot', async () => {
    const { report } = await runGate('2026-12-24', ['2026-12-23'])
    expect(report.skipReason).toBe('no_today_snapshot')
  })

  it('an uncovered year is not assumed closed', async () => {
    const { report } = await runGate('2099-01-01', ['2098-12-31'])
    expect(report.skipReason).toBe('no_today_snapshot')
  })

  it('a storage outage on a closed day is still an outage', async () => {
    const { report, marks } = await runGate('2026-12-25', [], async () => ({
      status: 'unavailable',
      snapshots: [],
      coverage: { covered: 0, requested: 20, failed: 20 },
      errors: [],
    }))
    expect(report.skipReason).toBe('baseline_read_unavailable')
    expect(marks).toEqual(['failed'])
  })

  // 2026-09-25(Fri) and 2026-09-28(Mon) are both closed.
  it('two closed weekdays in a row do not degrade health', async () => {
    await runGate('2026-09-25', ['2026-09-24'])
    await runGate('2026-09-28', ['2026-09-24'])
    expect((await health('2026-09-29'))('chips-correctness-artifact')).toMatchObject({
      status: 'pass',
      details: { freshness: 'fresh', consecutiveNoTodaySnapshot: false },
    })
  })

  it('two missing trading days still degrade health across a closed day', async () => {
    await runGate('2026-12-24', ['2026-12-23'])
    await runGate('2026-12-25', ['2026-12-23'])
    await runGate('2026-12-28', ['2026-12-23'])
    expect((await health('2026-12-29'))('chips-correctness-artifact')).toMatchObject({
      status: 'fail',
      details: { freshness: 'degraded', consecutiveNoTodaySnapshot: true },
    })
  })

  it('a closed day as the latest report does not clear two missing trading days', async () => {
    await runGate('2026-12-23', ['2026-12-22'])
    await runGate('2026-12-24', ['2026-12-22'])
    await runGate('2026-12-25', ['2026-12-22'])
    for (const morning of ['2026-12-26', '2026-12-27'])
      expect((await health(morning))('chips-correctness-artifact')).toMatchObject({
        status: 'fail',
        details: {
          freshness: 'degraded',
          skipReason: 'market_closed_day',
          consecutiveNoTodaySnapshot: true,
        },
      })
  })

  // latest.json and 2026-12-24.json are the same report.
  it('one missing trading day is not counted twice', async () => {
    await runGate('2026-12-24', ['2026-12-23'])
    expect((await health('2026-12-25'))('chips-correctness-artifact').details).toMatchObject({
      freshness: 'fresh',
      skipReason: 'no_today_snapshot',
      consecutiveNoTodaySnapshot: false,
    })
  })

  it('one missing trading day before a closed day is not two', async () => {
    await runGate('2026-12-23', ['2026-12-23'])
    await runGate('2026-12-24', ['2026-12-23'])
    await runGate('2026-12-25', ['2026-12-23'])
    expect((await health('2026-12-26'))('chips-correctness-artifact').details).toMatchObject({
      freshness: 'fresh',
      consecutiveNoTodaySnapshot: false,
    })
  })

  it('a storage outage on the closed day neither clears nor separates missing days', async () => {
    const outage = async () => ({
      status: 'unavailable',
      snapshots: [],
      coverage: { covered: 0, requested: 20, failed: 20 },
      errors: [],
    })
    await runGate('2026-12-23', ['2026-12-22'])
    await runGate('2026-12-24', ['2026-12-22'])
    expect((await runGate('2026-12-25', [], outage)).report.skipReason).toBe(
      'baseline_read_unavailable'
    )
    expect((await health('2026-12-26'))('chips-correctness-artifact').details).toMatchObject({
      freshness: 'degraded',
      consecutiveNoTodaySnapshot: true,
    })
    await rm(path.join(root, '2026-12-23.json'))
    await runGate('2026-12-28', ['2026-12-22'])
    expect((await health('2026-12-29'))('chips-correctness-artifact').details).toMatchObject({
      freshness: 'degraded',
      consecutiveNoTodaySnapshot: true,
    })
  })

  it('a closure longer than the five-report window does not hide the missing day before it', async () => {
    await runGate('2026-02-11', ['2026-02-10'])
    for (const day of ['12', '13', '16', '17', '18', '19', '20'])
      expect((await runGate(`2026-02-${day}`, ['2026-02-10'])).report.skipReason).toBe(
        'market_closed_day'
      )
    await runGate('2026-02-23', ['2026-02-10'])
    expect((await health('2026-02-24'))('chips-correctness-artifact').details).toMatchObject({
      freshness: 'degraded',
      consecutiveNoTodaySnapshot: true,
    })
  })
})

describe('collect-chips marker in server-health after a closed day', () => {
  async function skipDay(day, previous) {
    let stored = previous
    vi.setSystemTime(new Date(`${day}T22:00:00+08:00`))
    let body
    await handleCollectChips(
      { method: 'POST', headers: { authorization: 'Bearer closed-health-secret' } },
      {
        setHeader() {},
        status() {
          return this
        },
        json(payload) {
          body = payload
        },
      },
      {
        logger: quiet,
        withCronLock: async (_name, _options, fn) => fn(),
        loadTrackedStocks: async () => {
          throw new Error('a closed day must not load anything')
        },
        readLastSuccessImpl: async () => stored,
        writeLastSuccessImpl: async (_job, _date, payload) => {
          stored = payload
        },
      }
    )
    expect(body.status).toBe('skipped')
    return async (job) => (job === 'collect-chips' ? stored : null)
  }

  it('is fresh on Monday 02:00 after the Friday holiday', async () => {
    const readMarker = await skipDay('2026-12-25', {
      lastSuccessAt: '2026-12-24T14:00:00.000Z',
      lastAttemptStatus: 'success',
    })
    expect((await health('2026-12-28', readMarker))('cron-marker-collect-chips')).toMatchObject({
      status: 'pass',
      details: { ok: true, reason: 'fresh' },
    })
  })

  // A Saturday catch-up run writes nothing for the missed Friday, so it clears nothing.
  it('a Saturday manual run does not clear a Friday that never ran', async () => {
    const readMarker = await skipDay('2026-11-28', {
      lastSuccessAt: '2026-11-26T14:00:00.000Z',
      lastAttemptStatus: 'success',
    })
    expect((await health('2026-11-30', readMarker))('cron-marker-collect-chips')).toMatchObject({
      status: 'fail',
      details: { ok: false, reason: 'stale_marker' },
    })
  })

  it.each([
    [
      'last_attempt_failed',
      { lastSuccessAt: '2026-12-24T14:00:00.000Z', lastAttemptStatus: 'failed' },
    ],
    ['stale_marker', { lastSuccessAt: '2026-12-23T14:00:00.000Z', lastAttemptStatus: 'success' }],
    ['missing_marker', null],
  ])('a gap before the holiday stays visible: %s', async (reason, previous) => {
    const readMarker = await skipDay('2026-12-25', previous)
    expect((await health('2026-12-28', readMarker))('cron-marker-collect-chips')).toMatchObject({
      status: 'fail',
      details: { ok: false, reason },
    })
  })
})
