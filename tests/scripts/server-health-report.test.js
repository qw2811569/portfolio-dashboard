import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const notifyAlertMock = vi.hoisted(() => vi.fn(async () => ({ ok: true })))

vi.mock('../../scripts/notify-alert.mjs', () => ({
  notifyAlert: notifyAlertMock,
}))

import {
  CRON_MARKER_JOBS,
  checkGithubTokenExpiry,
  discoverRequiredTimers,
  REQUIRED_TIMERS,
  renderMarkdownReport,
  evaluateRestartVelocity,
  runServerHealthReport,
} from '../../scripts/server-health-report.mjs'

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function textResponse(text, status = 200) {
  return new Response(text, {
    status,
    headers: { 'content-type': 'text/html' },
  })
}

function createRunCommand({
  pm2Status = 'online',
  pm2Restarts = 3,
  missingTimers = [],
  failedUnits = [],
  journal = '',
  journalOk = true,
  journalError = '',
} = {}) {
  return async (command, args = []) => {
    if (command === 'pm2') {
      return {
        ok: true,
        exitCode: 0,
        stdout: JSON.stringify([
          {
            name: 'jcv-api',
            pm2_env: {
              status: pm2Status,
              restart_time: pm2Restarts,
              pm_cwd: '/home/chenkuichen/app/portfolio-dashboard',
              pm_exec_path:
                '/home/chenkuichen/app/portfolio-dashboard/scripts/vercel-api-server.mjs',
            },
          },
        ]),
        stderr: '',
        error: null,
      }
    }

    if (command === 'systemctl') {
      if (args[0] === 'is-failed') {
        const units = args.slice(1)
        const stdout = units
          .map((unit) => (failedUnits.includes(unit) ? 'failed' : 'inactive'))
          .join('\n')
        return { ok: true, exitCode: 0, stdout, stderr: '', error: null }
      }

      const stdout = REQUIRED_TIMERS.filter((timer) => !missingTimers.includes(timer))
        .map((timer) => `${timer}.timer loaded active waiting ${timer}.service`)
        .join('\n')
      return { ok: true, exitCode: 0, stdout, stderr: '', error: null }
    }

    if (command === 'journalctl') {
      return {
        ok: journalOk,
        exitCode: journalOk ? 0 : 1,
        stdout: journal,
        stderr: journalError,
        error: journalOk ? null : journalError || 'journalctl failed',
      }
    }

    return { ok: false, exitCode: 127, stdout: '', stderr: 'unexpected command', error: command }
  }
}

const DEFAULT_WEBHOOK_COMMIT = 'c7159aba6f1dff483d597e5956c2f2cc9e77cdd3'

function createFetch({
  snapshotOk = true,
  morningOk = true,
  morningPayload = null,
  publicHealthOk = true,
  webhook = {},
} = {}) {
  const {
    localCommit = DEFAULT_WEBHOOK_COMMIT,
    githubMain = DEFAULT_WEBHOOK_COMMIT,
    mainCommitAt = new Date().toISOString(),
    healthzCommitOk = true,
    githubMainOk = true,
    githubCommitDateOk = true,
  } = webhook
  return async (input) => {
    const url = new URL(String(input))
    if (url.hostname === 'api.github.com') {
      if (url.pathname.endsWith('/git/refs/heads/main')) {
        if (!githubMainOk) return jsonResponse({ message: 'Not Found' }, 404)
        return jsonResponse({ object: { sha: githubMain } })
      }
      if (url.pathname.includes('/commits/')) {
        if (!githubCommitDateOk) return jsonResponse({ message: 'Not Found' }, 404)
        return jsonResponse({ commit: { committer: { date: mainCommitAt } } })
      }
    }
    if (url.pathname === '/healthz') {
      if (!publicHealthOk) return textResponse('<html>spa</html>', 200)
      if (healthzCommitOk) return jsonResponse({ ok: true, gitCommit: localCommit })
      return jsonResponse({ ok: true })
    }
    if (url.pathname === '/') return textResponse('<html>app</html>')
    if (url.pathname === '/api/daily-snapshot-status') {
      return jsonResponse(
        snapshotOk
          ? { ok: true, stale: false, status: 'fresh' }
          : { ok: false, stale: true, status: 'missing' }
      )
    }
    if (url.pathname === '/api/morning-note') {
      if (morningPayload) return jsonResponse(morningPayload)
      return jsonResponse(
        morningOk
          ? { ok: true, snapshotStatus: 'ready', note: { headline: 'ready' } }
          : { ok: false, snapshotStatus: 'missing', note: { reason: 'snapshot_missing' } }
      )
    }
    throw new Error(`unexpected fetch: ${String(input)}`)
  }
}

function freshMarker(now) {
  return {
    lastSuccessAt: new Date(now.getTime() - 6 * 60 * 60 * 1000).toISOString(),
    lastAttemptAt: new Date(now.getTime() - 6 * 60 * 60 * 1000).toISOString(),
    lastAttemptStatus: 'success',
  }
}

function freshChipsCorrectnessArtifact(now, overrides = {}) {
  const targetDate = dateKeyDaysAgo(now, 0)
  return {
    path: '.tmp/chips-correctness/latest.json',
    modifiedAt: overrides.modifiedAt || now,
    report: {
      generatedAt: now.toISOString(),
      targetDate,
      newestSnapshotDate: targetDate,
      dryRun: true,
      ran: true,
      realMutationCount: 0,
      skipReason: null,
      ...overrides.report,
    },
    recentReports: overrides.recentReports || [],
  }
}

function dateKeyDaysAgo(baseDate, daysAgo) {
  const dt = new Date(baseDate)
  dt.setUTCDate(dt.getUTCDate() - daysAgo)
  return dt.toISOString().slice(0, 10)
}

function createStatfs({ fullPercent = 50 } = {}) {
  const blocks = 1000
  const bsize = 1024
  const freeBlocks = Math.max(0, Math.round(blocks * ((100 - fullPercent) / 100)))
  return async () => ({
    bsize,
    blocks,
    bavail: freeBlocks,
    bfree: freeBlocks,
  })
}

async function seedDatedReports(outputDir, baseDate, daysAgoList) {
  const dateKeys = {}
  for (const daysAgo of daysAgoList) {
    const dateKey = dateKeyDaysAgo(baseDate, daysAgo)
    dateKeys[daysAgo] = dateKey
    await writeFile(path.join(outputDir, `${dateKey}.json`), '{}', 'utf8')
    await writeFile(path.join(outputDir, `${dateKey}.md`), '# old report\n', 'utf8')
  }
  return dateKeys
}

async function seedHealthStatusReports(outputDir, baseDate, entries) {
  for (const [daysAgo, ok] of entries) {
    const dateKey = dateKeyDaysAgo(baseDate, daysAgo)
    await writeFile(
      path.join(outputDir, `${dateKey}.json`),
      `${JSON.stringify({
        ok,
        summary: { ok, total: 1, passed: ok ? 1 : 0, failed: ok ? 0 : 1 },
        checks: [],
      })}\n`,
      'utf8'
    )
  }
}

function passingReportOptions(now, outputDir) {
  const dataDir = path.join(outputDir, 'data')
  return {
    now,
    outputDir,
    dataDir,
    // Fixtures use synthetic pm2 paths; the pin-existence signal has its own
    // cases rather than tripping every unrelated test.
    pm2PinExistsImpl: () => true,
    finmindCacheDir: path.join(dataDir, 'finmind-cache'),
    researchDir: path.join(dataDir, 'research'),
    statfs: createStatfs(),
    apiOrigin: 'http://127.0.0.1:3000',
    publicOrigin: 'http://34.80.207.76',
    fetchImpl: createFetch(),
    runCommand: createRunCommand(),
    readMarker: async () => freshMarker(now),
    readChipsCorrectnessArtifact: async () => freshChipsCorrectnessArtifact(now),
  }
}

describe('scripts/server-health-report.mjs', () => {
  beforeEach(() => {
    notifyAlertMock.mockClear()
    notifyAlertMock.mockResolvedValue({ ok: true })
    // 這一整支測的是別的 lane。github-token lane 在 token 缺席時是 fail（那正是它的用途），
    // 沒有這一行的話它會把每一個 exitCode 斷言都染紅。lane 自己的測試在檔尾單獨跑。
    vi.stubEnv('GITHUB_TOKEN', 'test-token')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('discovers every jcv timer from the registry directory, including a newly added unit', async () => {
    const timerDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-timers-'))
    await Promise.all([
      writeFile(path.join(timerDir, 'jcv-existing.timer'), '[Timer]\n', 'utf8'),
      writeFile(path.join(timerDir, 'jcv-new-job.timer'), '[Timer]\n', 'utf8'),
      writeFile(path.join(timerDir, 'jcv-warm-finmind-dataset@price.timer'), '[Timer]\n', 'utf8'),
      writeFile(path.join(timerDir, 'not-jcv.timer'), '[Timer]\n', 'utf8'),
      writeFile(path.join(timerDir, 'jcv-not-a-timer.service'), '[Service]\n', 'utf8'),
    ])

    expect(discoverRequiredTimers(timerDir)).toEqual([
      'jcv-existing',
      'jcv-new-job',
      'jcv-warm-finmind-dataset@price',
    ])
  })

  it('fails closed when timer directory is empty', async () => {
    const timerDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-empty-timers-'))

    expect(() => discoverRequiredTimers(timerDir)).toThrowError(
      `[server-health] no jcv-*.timer files found in ${timerDir}; refusing to report healthy with empty registry`
    )
  })

  it('fails closed when directory has only non-jcv files', async () => {
    const timerDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-non-jcv-timers-'))
    await Promise.all([
      writeFile(path.join(timerDir, 'not-jcv.timer'), '[Timer]\n', 'utf8'),
      writeFile(path.join(timerDir, 'jcv-not-a-timer.service'), '[Service]\n', 'utf8'),
    ])

    expect(() => discoverRequiredTimers(timerDir)).toThrowError(
      `[server-health] no jcv-*.timer files found in ${timerDir}; refusing to report healthy with empty registry`
    )
  })

  it('REQUIRED_TIMERS is generated from every deployed jcv timer', () => {
    const canonicalTimerDir = path.resolve('deploy/systemd')

    expect(REQUIRED_TIMERS).toEqual(discoverRequiredTimers(canonicalTimerDir))
    // 18 core (including the HPI runner and benchmark lane verifier) + 5 FinMind warmers
    expect(REQUIRED_TIMERS).toHaveLength(23)
    expect(REQUIRED_TIMERS).toContain('jcv-holdings-price-index')
    expect(REQUIRED_TIMERS).toContain('jcv-benchmark-lane-verify')
    expect(REQUIRED_TIMERS).toContain('jcv-generate-daily-analysis')
    expect(REQUIRED_TIMERS).toContain('jcv-finmind-health')
    expect(REQUIRED_TIMERS).toContain('jcv-podcast-snapshot')
    expect(REQUIRED_TIMERS).toContain('jcv-warm-finmind-dataset@valuation')
    expect(REQUIRED_TIMERS).toContain('jcv-collect-corporate-action-preannouncements')
  })

  it('PR-HPI-2b: the preannouncement archive has a weekday-daily marker freshness check (an installed but silent timer is not healthy)', () => {
    expect(CRON_MARKER_JOBS).toContainEqual({ job: 'collect-corporate-action-preannouncements', cadence: 'weekday-daily', maxWeekdayGap: 1, access: 'private' })
  })

  it('writes pass reports when VM health signals are clean', async () => {
    const now = new Date('2026-05-14T00:00:00.000Z')
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-pass-'))
    const outputDir = path.join(tempDir, 'nested', 'server-health')

    const result = await runServerHealthReport({
      ...passingReportOptions(now, outputDir),
    })

    expect(result.exitCode).toBe(0)
    expect(result.report.ok).toBe(true)
    // ROOT-C: +1 check (holiday-calendar-coverage), family-I: +1 (fomc-calendar-coverage).
    // now=2026-05-14 is well within both coverages so they pass → failed stays 0, total 21 → 23.
    // 2026-08-23: +1 (github-token) —— beforeEach 塞了 token，probe 走 mock fetch 不進 fail 分支。
    // PR-HPI-2b: +1 (cron-marker-collect-corporate-action-preannouncements) → 26.
    // Each of the five warm datasets reports its own failure.
    expect(result.report.summary).toMatchObject({ failed: 0, total: 31 })
    // family-I: the FOMC silent-exhaustion guard runs and passes (covered through 2027).
    const coverageChecks = new Map(result.report.checks.map((check) => [check.id, check]))
    expect(coverageChecks.get('fomc-calendar-coverage')).toMatchObject({
      status: 'pass',
      details: { coveredThrough: '2027-12-31', pastCoverage: false },
    })
    expect(result.output.jsonPath).toBe(path.join(outputDir, '2026-05-14.json'))

    const json = JSON.parse(await readFile(result.output.jsonPath, 'utf8'))
    const markdown = await readFile(result.output.mdPath, 'utf8')
    expect(json.ok).toBe(true)
    expect(markdown).toContain('Status: PASS')
    expect(markdown).toContain('[PASS] pm2 jcv-api control plane is healthy')
    expect(markdown).toContain('df data:')
    expect(markdown).toContain('cache-size finmind-cache:')
  })

  it('reports chips correctness artifact freshness and summary fields', async () => {
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-chips-'))
    const result = await runServerHealthReport({
      ...passingReportOptions(now, outputDir),
      writeFiles: false,
      readChipsCorrectnessArtifact: async () =>
        freshChipsCorrectnessArtifact(now, {
          report: {
            dryRun: true,
            ran: true,
            realMutationCount: 2,
            skipReason: null,
          },
        }),
    })

    const checks = new Map(result.report.checks.map((check) => [check.id, check]))
    expect(result.exitCode).toBe(0)
    expect(checks.get('chips-correctness-artifact')).toMatchObject({
      status: 'pass',
      details: {
        freshness: 'fresh',
        ran: true,
        dryRun: true,
        realMutationCount: 2,
        skipReason: null,
      },
    })
  })

  it('warns at 90% data disk usage and notifies at 92%', async () => {
    const now = new Date('2026-05-14T00:00:00.000Z')
    const warnDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-disk-warn-'))
    await mkdir(path.join(warnDir, 'data', 'finmind-cache'), { recursive: true })
    await mkdir(path.join(warnDir, 'data', 'research'), { recursive: true })
    await writeFile(
      path.join(warnDir, 'data', 'finmind-cache', 'api-a-b-2026-01-01-2026-01-02.json'),
      'abcd',
      'utf8'
    )
    await writeFile(path.join(warnDir, 'data', 'research', 'r.json'), 'abcdef', 'utf8')

    const warned = await runServerHealthReport({
      ...passingReportOptions(now, warnDir),
      writeFiles: false,
      statfs: createStatfs({ fullPercent: 91 }),
    })
    const warnCheck = warned.report.checks.find((check) => check.id === 'data-disk-free-space')
    expect(warned.exitCode).toBe(0)
    expect(warnCheck).toMatchObject({
      status: 'warn',
      severity: 'warn',
      details: {
        filesystem: { fullPercent: 91, freePercent: 9 },
        sizes: {
          finmindCache: { totalBytes: 4, fileCount: 1 },
          research: { totalBytes: 6, fileCount: 1 },
        },
      },
    })
    expect(notifyAlertMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ topic: 'data-disk-pressure' })
    )

    const alerted = await runServerHealthReport({
      ...passingReportOptions(now, warnDir),
      writeFiles: false,
      statfs: createStatfs({ fullPercent: 93 }),
    })
    expect(alerted.exitCode).toBe(0)
    expect(notifyAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'P1',
        topic: 'data-disk-pressure',
        dedupeKey: 'data-disk-pressure-2026-05-14',
      })
    )
  })

  it('surfaces data disk notify delivery failures as a fail-level child signal', async () => {
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-disk-notify-fail-'))
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    notifyAlertMock.mockRejectedValueOnce(new Error('slack webhook down'))

    try {
      const result = await runServerHealthReport({
        ...passingReportOptions(now, outputDir),
        writeFiles: false,
        statfs: createStatfs({ fullPercent: 93 }),
      })
      const checks = new Map(result.report.checks.map((check) => [check.id, check]))

      expect(result.exitCode).toBe(1)
      expect(result.report.ok).toBe(false)
      expect(checks.get('data-disk-free-space')).toMatchObject({
        status: 'warn',
        severity: 'warn',
      })
      expect(checks.get('data-disk-notify-delivery')).toMatchObject({
        status: 'fail',
        severity: 'error',
        details: {
          topic: 'data-disk-pressure',
          error: 'slack webhook down',
        },
      })
      expect(notifyAlertMock).toHaveBeenCalledWith(
        expect.objectContaining({ topic: 'data-disk-pressure' })
      )
      expect(warnSpy).toHaveBeenCalledWith(
        '[server-health] data disk notify failed: slack webhook down'
      )
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('gracefully warns when statfs is unavailable', async () => {
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-statfs-missing-'))
    const result = await runServerHealthReport({
      ...passingReportOptions(now, outputDir),
      writeFiles: false,
      statfs: 'missing',
    })
    const check = result.report.checks.find((candidate) => candidate.id === 'data-disk-free-space')
    const markdown = renderMarkdownReport(result.report)

    expect(result.exitCode).toBe(0)
    expect(check).toMatchObject({
      status: 'warn',
      details: {
        filesystem: { available: false, reason: 'statfs-unavailable' },
      },
    })
    expect(markdown).toContain('df data: unavailable')
    expect(markdown).toContain('cache-size finmind-cache:')
  })

  it('fails chips correctness artifact when stale or repeatedly missing today snapshot', async () => {
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-chips-bad-'))
    const baseOptions = {
      ...passingReportOptions(now, outputDir),
      writeFiles: false,
    }

    const stale = await runServerHealthReport({
      ...baseOptions,
      readChipsCorrectnessArtifact: async () =>
        freshChipsCorrectnessArtifact(now, {
          modifiedAt: new Date(now.getTime() - 49 * 60 * 60 * 1000),
        }),
    })
    const staleCheck = stale.report.checks.find(
      (check) => check.id === 'chips-correctness-artifact'
    )
    expect(stale.exitCode).toBe(1)
    expect(staleCheck).toMatchObject({
      status: 'fail',
      details: {
        freshness: 'stale',
        staleAfterHours: 48,
      },
    })

    const previousTargetDate = dateKeyDaysAgo(now, 1)
    const repeatedSkip = await runServerHealthReport({
      ...baseOptions,
      readChipsCorrectnessArtifact: async () =>
        freshChipsCorrectnessArtifact(now, {
          report: {
            ran: false,
            skipReason: 'no_today_snapshot',
            newestSnapshotDate: previousTargetDate,
          },
          recentReports: [
            {
              targetDate: previousTargetDate,
              ran: false,
              skipReason: 'no_today_snapshot',
            },
          ],
        }),
    })
    const skipCheck = repeatedSkip.report.checks.find(
      (check) => check.id === 'chips-correctness-artifact'
    )
    expect(repeatedSkip.exitCode).toBe(1)
    expect(skipCheck).toMatchObject({
      status: 'fail',
      details: {
        freshness: 'degraded',
        ran: false,
        skipReason: 'no_today_snapshot',
        consecutiveNoTodaySnapshot: true,
      },
    })
  })

  it('HOSTILE: empty/missing-field chips artifact report does not throw or false-degrade', async () => {
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-chips-empty-'))
    // `{}` report — no ran/dryRun/skipReason/targetDate. Must summarize to nulls,
    // not throw, and NOT be flagged as a consecutive-no_today_snapshot degrade.
    const result = await runServerHealthReport({
      ...passingReportOptions(now, outputDir),
      writeFiles: false,
      readChipsCorrectnessArtifact: async () => freshChipsCorrectnessArtifact(now, { report: {} }),
    })
    const check = result.report.checks.find((c) => c.id === 'chips-correctness-artifact')
    expect(check).toBeTruthy()
    expect(check.details?.freshness).toBe('fresh')
    expect(check.details?.consecutiveNoTodaySnapshot).not.toBe(true)
  })

  it('HOSTILE: unreadable chips artifact (read throws) is reported, not crashing the whole run', async () => {
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-chips-unreadable-'))
    const result = await runServerHealthReport({
      ...passingReportOptions(now, outputDir),
      writeFiles: false,
      readChipsCorrectnessArtifact: async () => {
        throw new Error('invalid chips correctness artifact JSON')
      },
    })
    // The whole report still produces; the artifact check surfaces the failure.
    const check = result.report.checks.find((c) => c.id === 'chips-correctness-artifact')
    expect(check).toBeTruthy()
    expect(check.status).not.toBe('pass')
  })

  it('prunes dated reports older than the default 90-day retention window', async () => {
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-retention-'))
    const dateKeys = await seedDatedReports(outputDir, now, [200, 100, 90, 30, 5])
    await writeFile(path.join(outputDir, 'latest.json'), '{}', 'utf8')
    await writeFile(path.join(outputDir, 'latest.md'), '# latest\n', 'utf8')

    await runServerHealthReport(passingReportOptions(now, outputDir))

    const remaining = await readdir(outputDir)
    expect(remaining).not.toContain(`${dateKeys[200]}.json`)
    expect(remaining).not.toContain(`${dateKeys[200]}.md`)
    expect(remaining).not.toContain(`${dateKeys[100]}.json`)
    expect(remaining).not.toContain(`${dateKeys[100]}.md`)
    expect(remaining).toEqual(expect.arrayContaining(['latest.json', 'latest.md']))
    for (const daysAgo of [90, 30, 5]) {
      expect(remaining).toContain(`${dateKeys[daysAgo]}.json`)
      expect(remaining).toContain(`${dateKeys[daysAgo]}.md`)
    }
    expect(remaining.filter((name) => /^\d{4}-\d{2}-\d{2}\.(json|md)$/u.test(name))).toHaveLength(7)
  })

  it('honors SERVER_HEALTH_RETENTION_DAYS env override', async () => {
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-retention-env-'))
    const dateKeys = await seedDatedReports(outputDir, now, [31, 30, 5])
    process.env.SERVER_HEALTH_RETENTION_DAYS = '30'
    try {
      await runServerHealthReport(passingReportOptions(now, outputDir))
    } finally {
      delete process.env.SERVER_HEALTH_RETENTION_DAYS
    }

    const remaining = await readdir(outputDir)
    expect(remaining).not.toContain(`${dateKeys[31]}.json`)
    expect(remaining).not.toContain(`${dateKeys[31]}.md`)
    expect(remaining).toContain(`${dateKeys[30]}.json`)
    expect(remaining).toContain(`${dateKeys[30]}.md`)
    expect(remaining).toContain(`${dateKeys[5]}.json`)
    expect(remaining).toContain(`${dateKeys[5]}.md`)
  })

  it('falls back to 90 days when SERVER_HEALTH_RETENTION_DAYS is zero', async () => {
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-retention-zero-'))
    const dateKeys = await seedDatedReports(outputDir, now, [100, 5])
    process.env.SERVER_HEALTH_RETENTION_DAYS = '0'
    try {
      await runServerHealthReport(passingReportOptions(now, outputDir))
    } finally {
      delete process.env.SERVER_HEALTH_RETENTION_DAYS
    }

    const remaining = await readdir(outputDir)
    expect(remaining).not.toContain(`${dateKeys[100]}.json`)
    expect(remaining).not.toContain(`${dateKeys[100]}.md`)
    expect(remaining).toContain(`${dateKeys[5]}.json`)
    expect(remaining).toContain(`${dateKeys[5]}.md`)
  })

  it('does not fail the report when retention unlink fails', async () => {
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-retention-unlink-'))
    const staleDirName = `${dateKeyDaysAgo(now, 200)}.json`
    await mkdir(path.join(outputDir, staleDirName))

    const result = await runServerHealthReport(passingReportOptions(now, outputDir))

    expect(result.exitCode).toBe(0)
    expect((await stat(path.join(outputDir, staleDirName))).isDirectory()).toBe(true)
  })

  it.each(['local', 'standard'])('warm health rejects missing success and failed attempts (%s)', async mode => {
    const now = new Date('2026-12-14T02:00:00+08:00')
    const root = await mkdtemp(path.join(os.tmpdir(), 'health-warm-'))
    const markers = {
      'warm-finmind-price': { lastSuccessAt: null },
      'warm-finmind-institutional': freshMarker(now),
      'warm-finmind-valuation': freshMarker(now),
      'warm-finmind-margin': freshMarker(now),
      'warm-finmind-shareholding': {
        ...freshMarker(now), lastAttemptStatus: 'failed', error: 'PRIVATE_MARKER',
        reason: { unknownEmpty: { count: 1, missingDays: ['PRIVATE_MARKER'] } },
      },
    }
    try {
      for (const [job, marker] of Object.entries(markers))
        await writeFile(path.join(root, 'last-success-' + job + '.json'), JSON.stringify(marker))
      const { report, exitCode } = await runServerHealthReport({
        ...passingReportOptions(now, root),
        writeFiles: false,
        ...(mode === 'local' ? { localRoot: root } : {
          readMarker: async job => markers[job] ?? freshMarker(now),
        }),
      })
      const checks = new Map(report.checks.map(check => [check.id, check]))
      for (const job of Object.keys(markers)) {
        const check = checks.get('cron-marker-' + job)
        expect(check?.status, job).toBe(markers[job].lastSuccessAt && markers[job].lastAttemptStatus !== 'failed' ? 'pass' : 'fail')
      }
      expect(exitCode).toBe(1)
      expect(JSON.stringify(report)).not.toContain('PRIVATE_MARKER')
      expect(renderMarkdownReport(report)).toContain('last_attempt_failed')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('surfaces a snapshot-portfolios failure without dragging the daily-snapshot lane red', async () => {
    // The snapshot worker writes the artifact lane's `daily-snapshot` marker even when
    // canonical portfolio pricing fails, so the outer green marker hid an all-day
    // pricing outage. The two lanes carry different meanings and must stay separable.
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-portfolios-'))

    const result = await runServerHealthReport({
      ...passingReportOptions(now, outputDir),
      writeFiles: false,
      readMarker: async (job) =>
        job === 'snapshot-portfolios'
          ? {
              lastSuccessAt: '2026-05-13T00:00:00.000Z',
              lastAttemptAt: '2026-05-14T00:00:00.000Z',
              lastAttemptStatus: 'failed',
              error: 'portfolio pricing unavailable',
            }
          : {
              lastSuccessAt: '2026-05-14T00:00:00.000Z',
              lastAttemptAt: '2026-05-14T00:00:00.000Z',
              lastAttemptStatus: 'success',
            },
    })

    const checks = new Map(result.report.checks.map((check) => [check.id, check]))
    expect(checks.get('cron-marker-snapshot-portfolios')).toBeDefined()
    expect(checks.get('cron-marker-snapshot-portfolios').status).toBe('fail')
    expect(checks.get('cron-marker-snapshot-portfolios').details.reason).toBe('last_attempt_failed')
    expect(checks.get('cron-marker-daily-snapshot').status).toBe('pass')
    expect(result.exitCode).toBe(1)
  })

  it('fails closed for timer gaps, stale markers, missing snapshots, and recent failures', async () => {
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-fail-'))

    const result = await runServerHealthReport({
      ...passingReportOptions(now, outputDir),
      fetchImpl: createFetch({ snapshotOk: false, morningOk: false }),
      runCommand: createRunCommand({
        pm2Status: 'stopped',
        missingTimers: ['jcv-morning-note', 'jcv-server-health'],
        journal: 'May 14 jcv-collect-target-prices failed with HTTP 500 timeout',
      }),
      readMarker: async (job) =>
        job === 'collect-target-prices'
          ? {
              lastSuccessAt: '2026-05-13T00:00:00.000Z',
              lastAttemptAt: '2026-05-14T00:00:00.000Z',
              lastAttemptStatus: 'failed',
              error: 'timeout',
            }
          : {
              lastSuccessAt: '2026-05-01T00:00:00.000Z',
              lastAttemptAt: '2026-05-01T00:00:00.000Z',
              lastAttemptStatus: 'success',
            },
    })

    const checks = new Map(result.report.checks.map((check) => [check.id, check]))
    expect(result.exitCode).toBe(1)
    expect(result.report.ok).toBe(false)
    expect(checks.get('pm2-api-online').status).toBe('fail')
    expect(checks.get('systemd-jcv-timers').details.missing).toEqual([
      'jcv-morning-note',
      'jcv-server-health',
    ])
    expect(checks.get('cron-marker-collect-target-prices').details.reason).toBe(
      'last_attempt_failed'
    )
    expect(checks.get('daily-snapshot-status').status).toBe('fail')
    expect(checks.get('morning-note-status').status).toBe('fail')
    expect(checks.get('journal-24h').details.matches).toHaveLength(1)

    const markdown = await readFile(result.output.mdPath, 'utf8')
    expect(markdown).toContain('Status: FAIL')
    expect(markdown).toContain('[FAIL] systemd has all required jcv timers')
  })

  it('surfaces a failed chips-correctness-gate marker by its exact job id', async () => {
    // The chips correctness cron marks failure when today's snapshot leaves nothing
    // to check. That only reaches an operator if this report carries the job under
    // the name the registry uses — a renamed or dropped entry would leave the run
    // looking healthy while the chips signal went unchecked.
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-chips-'))
    try {
      const result = await runServerHealthReport({
        ...passingReportOptions(now, outputDir),
        readMarker: async (job) =>
          job === 'chips-correctness-gate'
            ? {
                lastSuccessAt: '2026-05-13T00:00:00.000Z',
                lastAttemptAt: '2026-05-14T00:00:00.000Z',
                lastAttemptStatus: 'failed',
                error: 'chips newest snapshot unusable: no_usable_newest_metrics',
              }
            : {
                lastSuccessAt: '2026-05-14T00:00:00.000Z',
                lastAttemptAt: '2026-05-14T00:00:00.000Z',
                lastAttemptStatus: 'success',
              },
      })

      const checks = new Map(result.report.checks.map((check) => [check.id, check]))
      const chipsCheck = checks.get('cron-marker-chips-correctness-gate')
      expect(chipsCheck).toBeTruthy()
      expect(chipsCheck.details.reason).toBe('last_attempt_failed')
      expect(chipsCheck.status).toBe('fail')
      expect(result.report.ok).toBe(false)
      expect(result.exitCode).toBe(1)
    } finally {
      await rm(outputDir, { recursive: true, force: true })
    }
  })

  it('keeps a read-error morning-note payload unhealthy even when it carries LKG content', async () => {
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-morning-lkg-'))
    const morningPayload = {
      ok: false,
      status: 'read-error',
      snapshotStatus: 'failed',
      historyStatus: 'unknown',
      loadAvailability: 'temporarily-unavailable',
      note: {
        headline: '上一份晨報',
        resolvedTradingDay: '2026-05-13',
        loadAvailability: 'temporarily-unavailable',
      },
    }

    const result = await runServerHealthReport({
      ...passingReportOptions(now, outputDir),
      fetchImpl: createFetch({ morningPayload }),
    })
    const check = result.report.checks.find((item) => item.id === 'morning-note-status')

    expect(check.status).toBe('fail')
    expect(check.details.json).toEqual(morningPayload)
    expect(result.exitCode).toBe(1)
  })

  it('marks expired fallback morning-note API payloads unhealthy even when ok is true', async () => {
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-morning-stale-'))
    const morningPayload = {
      ok: true,
      status: 'walkback-resolved',
      snapshotStatus: 'fresh',
      isFallback: true,
      resolvedTradingDay: '2026-05-11',
      note: {
        format: 'fixed-blocks',
        blocks: [{ id: 'summary', type: 'summary', text: '2/2 檔有報價。' }],
      },
    }

    const result = await runServerHealthReport({
      ...passingReportOptions(now, outputDir),
      fetchImpl: createFetch({ morningPayload }),
    })
    const check = result.report.checks.find((item) => item.id === 'morning-note-status')
    expect(check.status).toBe('fail')
  })

  it('notifies when server-health has 3 consecutive failed dated reports', async () => {
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-streak-3-'))
    await seedHealthStatusReports(outputDir, now, [
      [1, false],
      [2, false],
    ])

    await runServerHealthReport({
      ...passingReportOptions(now, outputDir),
      fetchImpl: createFetch({ snapshotOk: false }),
    })

    expect(notifyAlertMock).toHaveBeenCalledTimes(1)
    expect(notifyAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'server-health failing for 3 consecutive days',
        severity: 'P1',
        dedupeKey: 'server-health-streak-2026-05',
        labels: expect.arrayContaining(['ops-alert', 'P1', 'server-health']),
        body: expect.stringContaining('Fail streak: 3 days'),
      })
    )
  })

  it('does not notify when recent failed reports are interrupted by an ok day', async () => {
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-streak-ok-break-'))
    await seedHealthStatusReports(outputDir, now, [
      [1, true],
      [2, false],
    ])

    await runServerHealthReport({
      ...passingReportOptions(now, outputDir),
      fetchImpl: createFetch({ snapshotOk: false }),
    })

    expect(notifyAlertMock).not.toHaveBeenCalled()
  })

  it('escalates server-health fail streaks of 7 consecutive days to P0', async () => {
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-streak-7-'))
    await seedHealthStatusReports(outputDir, now, [
      [1, false],
      [2, false],
      [3, false],
      [4, false],
      [5, false],
      [6, false],
    ])

    await runServerHealthReport({
      ...passingReportOptions(now, outputDir),
      fetchImpl: createFetch({ snapshotOk: false }),
    })

    expect(notifyAlertMock).toHaveBeenCalledTimes(1)
    expect(notifyAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'server-health failing for 7 consecutive days',
        severity: 'P0',
        dedupeKey: 'server-health-streak-2026-05',
        labels: expect.arrayContaining(['ops-alert', 'P0', 'server-health']),
      })
    )
  })

  it('fails closed when journalctl cannot read recent service logs', async () => {
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-journal-denied-'))

    const result = await runServerHealthReport({
      ...passingReportOptions(now, outputDir),
      writeFiles: false,
      runCommand: createRunCommand({
        journalOk: false,
        journalError: 'Failed to open journal: Permission denied',
      }),
      readMarker: async () => freshMarker(now),
      readChipsCorrectnessArtifact: async () => freshChipsCorrectnessArtifact(now),
    })

    const checks = new Map(result.report.checks.map((check) => [check.id, check]))
    expect(result.exitCode).toBe(1)
    expect(checks.get('journal-24h')).toMatchObject({
      status: 'fail',
      details: {
        commandOk: false,
        stderr: expect.stringContaining('Permission denied'),
      },
    })
  })

  it('detects bare 500 journal lines without flagging zero-count summaries', async () => {
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-journal-500-'))
    const baseOptions = {
      ...passingReportOptions(now, outputDir),
      writeFiles: false,
    }

    const failed = await runServerHealthReport({
      ...baseOptions,
      runCommand: createRunCommand({
        journal: 'May 14 jcv-api upstream returned 500 while refreshing target prices',
      }),
    })
    const failedChecks = new Map(failed.report.checks.map((check) => [check.id, check]))
    expect(failed.exitCode).toBe(1)
    expect(failedChecks.get('journal-24h').details.matches).toEqual([
      'May 14 jcv-api upstream returned 500 while refreshing target prices',
    ])

    const clean = await runServerHealthReport({
      ...baseOptions,
      runCommand: createRunCommand({
        journal: 'May 14 jcv-worker summary failed=0 failure_count=0 timeout_count=0',
      }),
    })
    const cleanChecks = new Map(clean.report.checks.map((check) => [check.id, check]))
    expect(clean.exitCode).toBe(0)
    expect(cleanChecks.get('journal-24h').status).toBe('pass')

    const punctuated = await runServerHealthReport({
      ...baseOptions,
      runCommand: createRunCommand({
        journal: 'May 14 jcv-api upstream: 500, refreshing target prices',
      }),
    })
    const punctuatedChecks = new Map(punctuated.report.checks.map((check) => [check.id, check]))
    expect(punctuated.exitCode).toBe(1)
    expect(punctuatedChecks.get('journal-24h').details.matches).toEqual([
      'May 14 jcv-api upstream: 500, refreshing target prices',
    ])
  })

  it('does not self-poison on previous server-health failures', async () => {
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-self-poison-'))

    const result = await runServerHealthReport({
      ...passingReportOptions(now, outputDir),
      writeFiles: false,
      runCommand: createRunCommand({
        journal: [
          'May 14 jcv-dev env[80063]: - [FAIL] recent jcv journal has no failed/timeout/500 entries',
          "May 14 jcv-dev systemd[1]: jcv-server-health.service: Failed with result 'exit-code'.",
        ].join('\n'),
      }),
    })

    const checks = new Map(result.report.checks.map((check) => [check.id, check]))
    expect(result.exitCode).toBe(0)
    expect(checks.get('journal-24h')).toMatchObject({
      status: 'pass',
      details: { matches: [] },
    })
  })

  it('keeps recovered systemd failures in details without failing the report', async () => {
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-recovered-journal-'))
    const journal =
      "May 14 jcv-dev systemd[1]: jcv-daily-snapshot.service: Failed with result 'exit-code'."
    const baseOptions = {
      ...passingReportOptions(now, outputDir),
      writeFiles: false,
    }

    const recovered = await runServerHealthReport({
      ...baseOptions,
      runCommand: createRunCommand({ journal }),
    })
    const recoveredChecks = new Map(recovered.report.checks.map((check) => [check.id, check]))
    expect(recovered.exitCode).toBe(0)
    expect(recoveredChecks.get('journal-24h')).toMatchObject({
      status: 'pass',
      details: {
        matches: [],
        recoveredMatches: [journal],
      },
    })

    const stillFailed = await runServerHealthReport({
      ...baseOptions,
      runCommand: createRunCommand({
        failedUnits: ['jcv-daily-snapshot.service'],
        journal,
      }),
    })
    const failedChecks = new Map(stillFailed.report.checks.map((check) => [check.id, check]))
    expect(stillFailed.exitCode).toBe(1)
    expect(failedChecks.get('journal-24h').details.matches).toEqual([journal])
  })

  it('treats a recovered templated unit as recovered, not as an unattributed failure', async () => {
    // 5 of the 20 required timers are systemd template instances
    // (`jcv-warm-finmind-dataset@price` and friends). Their journal lines carry
    // an `@instance` segment, which the unit extractor has to survive: a line it
    // cannot attribute counts as a failure unconditionally, so a warmer that
    // already recovered would keep the report red for a full 24 hours.
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-templated-journal-'))
    const journal =
      "May 14 jcv-dev systemd[1]: jcv-warm-finmind-dataset@price.service: Failed with result 'exit-code'."
    const baseOptions = {
      ...passingReportOptions(now, outputDir),
      writeFiles: false,
    }

    const recovered = await runServerHealthReport({
      ...baseOptions,
      runCommand: createRunCommand({ journal }),
    })
    const recoveredChecks = new Map(recovered.report.checks.map((check) => [check.id, check]))
    expect(recoveredChecks.get('journal-24h')).toMatchObject({
      status: 'pass',
      details: {
        matches: [],
        recoveredMatches: [journal],
      },
    })
    expect(recovered.exitCode).toBe(0)

    const stillFailed = await runServerHealthReport({
      ...baseOptions,
      runCommand: createRunCommand({
        failedUnits: ['jcv-warm-finmind-dataset@price.service'],
        journal,
      }),
    })
    const failedChecks = new Map(stillFailed.report.checks.map((check) => [check.id, check]))
    expect(failedChecks.get('journal-24h').details.matches).toEqual([journal])
    expect(stillFailed.exitCode).toBe(1)
  })

  it('asks journalctl to attribute every line to its unit', async () => {
    // The check already passes `-u <unit>` for every required timer, so journald
    // knows which unit each line belongs to. Without `--output=with-unit` that
    // knowledge is dropped and the unit has to be guessed from the message text,
    // which fails for anything logged under a child process's syslog identifier
    // (`curl[1388759]: curl: (22) ...`). An unattributable line counts as a
    // failure unconditionally, so a recovered unit stays red on its own stderr.
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-journal-argv-'))
    const inner = createRunCommand({})
    const journalArgs = []
    const runCommand = async (command, args = []) => {
      if (command === 'journalctl') journalArgs.push(args)
      return inner(command, args)
    }

    await runServerHealthReport({
      ...passingReportOptions(now, outputDir),
      writeFiles: false,
      runCommand,
    })

    expect(journalArgs).toHaveLength(1)
    expect(journalArgs[0]).toContain('--output=with-unit')
  })

  it('attributes a child-process log line to the unit journald names for it', async () => {
    // `--output=with-unit` shape: the syslog identifier is replaced by the unit,
    // so the failing `curl` line below is attributable even though its message
    // never mentions a unit. Recovered unit therefore stays out of `matches`.
    const now = new Date('2026-05-14T00:00:00.000Z')
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'server-health-child-journal-'))
    const journal =
      'Fri 2026-05-14 02:06:55 UTC jcv-dev jcv-collect-chips.service[1388759]: curl: (22) The requested URL returned error: 500'
    const baseOptions = {
      ...passingReportOptions(now, outputDir),
      writeFiles: false,
    }

    const recovered = await runServerHealthReport({
      ...baseOptions,
      runCommand: createRunCommand({ journal }),
    })
    const recoveredChecks = new Map(recovered.report.checks.map((check) => [check.id, check]))
    expect(recoveredChecks.get('journal-24h')).toMatchObject({
      status: 'pass',
      details: { matches: [], recoveredMatches: [journal] },
    })

    const stillFailed = await runServerHealthReport({
      ...baseOptions,
      runCommand: createRunCommand({
        failedUnits: ['jcv-collect-chips.service'],
        journal,
      }),
    })
    const failedChecks = new Map(stillFailed.report.checks.map((check) => [check.id, check]))
    expect(failedChecks.get('journal-24h').details.matches).toEqual([journal])
  })

  describe('webhook-deploy-freshness', () => {
    const SAME_COMMIT = 'c7159aba6f1dff483d597e5956c2f2cc9e77cdd3'
    const NEW_COMMIT = '8dd97c9f14a4e767189659c598660ebacf7b7928'

    function findWebhookCheck(report) {
      return report.checks.find((check) => check.id === 'webhook-deploy-freshness')
    }

    function setupOptions(tmpDir, now, overrides = {}) {
      return {
        ...passingReportOptions(now, tmpDir),
        fetchImpl: createFetch(overrides.fetchOptions || {}),
        sleepMs: vi.fn(async () => {}),
        webhookRetryDelaysMs: [10, 20, 30],
        webhookRepoSlug: 'qw2811569/portfolio-dashboard',
        ...overrides.options,
      }
    }

    it('passes when local /healthz commit matches GitHub main HEAD', async () => {
      const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'health-webhook-pass-'))
      const now = new Date('2026-06-08T08:00:00Z')
      const { report, exitCode } = await runServerHealthReport(
        setupOptions(tmpDir, now, {
          fetchOptions: {
            webhook: { localCommit: SAME_COMMIT, githubMain: SAME_COMMIT },
          },
        })
      )
      const check = findWebhookCheck(report)
      expect(check.status).toBe('pass')
      expect(check.details.severity).toBe('info')
      expect(check.details.stalenessHours).toBe(0)
      expect(check.details.localCommit).toBe(SAME_COMMIT.slice(0, 12))
      expect(check.details.githubMain).toBe(SAME_COMMIT.slice(0, 12))
      expect(exitCode).toBe(0)
      expect(notifyAlertMock).not.toHaveBeenCalledWith(
        expect.objectContaining({ topic: 'webhook-deploy-stale' })
      )
    })

    it('passes when divergence is within 12h grace window (recent push)', async () => {
      const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'health-webhook-grace-'))
      const now = new Date('2026-06-08T08:00:00Z')
      const mainCommitAt = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString()
      const { report } = await runServerHealthReport(
        setupOptions(tmpDir, now, {
          fetchOptions: {
            webhook: { localCommit: SAME_COMMIT, githubMain: NEW_COMMIT, mainCommitAt },
          },
        })
      )
      const check = findWebhookCheck(report)
      expect(check.status).toBe('pass')
      expect(check.details.stalenessHours).toBeCloseTo(2, 1)
      expect(notifyAlertMock).not.toHaveBeenCalledWith(
        expect.objectContaining({ topic: 'webhook-deploy-stale' })
      )
    })

    it('FAILS when the probe throws — the 2026-07-20 shape, where this check was the one hiding the outage', async () => {
      // jcv-api sat in a crash loop from 2026-07-20 to 2026-08-21. Every probe
      // here threw because the API was unreachable, and the catch branch
      // recorded ok:true for a month. The single check whose job is to notice a
      // stalled auto-deploy was the reason nobody noticed.
      const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'health-webhook-throw-'))
      const now = new Date('2026-06-08T08:00:00Z')
      const base = passingReportOptions(now, tmpDir)
      const inner = createFetch({})
      const { report } = await runServerHealthReport({
        ...base,
        sleepMs: vi.fn(async () => {}),
        webhookRetryDelaysMs: [1, 1, 1],
        webhookRepoSlug: 'qw2811569/portfolio-dashboard',
        fetchImpl: async (input, init) => {
          const url = new URL(typeof input === 'string' ? input : input.url)
          // Only the local API is down; GitHub is reachable. That is exactly the
          // production shape — nginx 502 in front of a crash-looping node.
          if (url.hostname !== 'api.github.com' && url.pathname.includes('/healthz')) {
            throw new Error('connect ECONNREFUSED 127.0.0.1:3000')
          }
          return inner(input, init)
        },
      })
      const check = findWebhookCheck(report)
      expect(check.status).not.toBe('pass')
      expect(check.details.probeFailed).toBe(true)
      expect(check.details.error).toContain('ECONNREFUSED')
    })

    it('fails and notifies P1 when main HEAD is >12h ahead of /healthz', async () => {
      const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'health-webhook-stale-'))
      const now = new Date('2026-06-08T08:00:00Z')
      const mainCommitAt = new Date(now.getTime() - 18 * 60 * 60 * 1000).toISOString()
      const { report, exitCode } = await runServerHealthReport(
        setupOptions(tmpDir, now, {
          fetchOptions: {
            webhook: { localCommit: SAME_COMMIT, githubMain: NEW_COMMIT, mainCommitAt },
          },
        })
      )
      const check = findWebhookCheck(report)
      expect(check.status).toBe('fail')
      expect(check.details.severity).toBe('critical')
      expect(check.details.stalenessHours).toBeCloseTo(18, 1)
      expect(exitCode).toBe(1)
      expect(notifyAlertMock).toHaveBeenCalledWith(
        expect.objectContaining({
          severity: 'P1',
          topic: 'webhook-deploy-stale',
          dedupeKey: expect.stringContaining(NEW_COMMIT.slice(0, 12)),
        })
      )
    })

    it('retries via exponential backoff before declaring stale', async () => {
      const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'health-webhook-retry-'))
      const now = new Date('2026-06-08T08:00:00Z')
      const sleepMs = vi.fn(async () => {})
      // mainCommitAt 24h ago → > 12h threshold → unhealthy until /healthz catches up
      const oldMainCommitAt = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString()
      let attempt = 0
      // checkHttp consumes 2 /healthz calls (api-healthz + public-healthz) before webhook probe
      // → keep SAME_COMMIT for attempts 1-4 (2 checkHttp + 2 stale probe rounds) · deploy completes on attempt 5+
      const fetchImpl = async (input) => {
        const url = new URL(String(input))
        if (url.pathname === '/healthz') {
          attempt += 1
          if (attempt <= 4) {
            return jsonResponse({ ok: true, gitCommit: SAME_COMMIT })
          }
          return jsonResponse({ ok: true, gitCommit: NEW_COMMIT })
        }
        if (url.hostname === 'api.github.com') {
          if (url.pathname.endsWith('/git/refs/heads/main')) {
            return jsonResponse({ object: { sha: NEW_COMMIT } })
          }
          if (url.pathname.includes('/commits/')) {
            return jsonResponse({ commit: { committer: { date: oldMainCommitAt } } })
          }
        }
        if (url.pathname === '/') return textResponse('<html>app</html>')
        if (url.pathname === '/api/daily-snapshot-status') {
          return jsonResponse({ ok: true, stale: false, status: 'fresh' })
        }
        if (url.pathname === '/api/morning-note') {
          return jsonResponse({ ok: true, snapshotStatus: 'ready', note: { headline: 'r' } })
        }
        throw new Error(`unexpected fetch: ${String(input)}`)
      }
      const { report } = await runServerHealthReport({
        ...passingReportOptions(now, tmpDir),
        fetchImpl,
        sleepMs,
        webhookRetryDelaysMs: [10, 20, 30],
      })
      const check = findWebhookCheck(report)
      expect(check.status).toBe('pass')
      expect(sleepMs).toHaveBeenCalled()
      expect(attempt).toBeGreaterThanOrEqual(5)
    })

    it('warns instead of failing when GitHub API is unreachable', async () => {
      const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'health-webhook-warn-'))
      const now = new Date('2026-06-08T08:00:00Z')
      const { report, exitCode } = await runServerHealthReport(
        setupOptions(tmpDir, now, {
          fetchOptions: {
            webhook: { githubMainOk: false },
          },
        })
      )
      const check = findWebhookCheck(report)
      expect(check.status).toBe('pass')
      expect(check.details.warn).toBe(true)
      expect(check.details.error).toMatch(/GitHub API/)
      expect(exitCode).toBe(0)
    })

    it('warns when /healthz is missing gitCommit (degraded API)', async () => {
      const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'health-webhook-degraded-'))
      const now = new Date('2026-06-08T08:00:00Z')
      const { report } = await runServerHealthReport(
        setupOptions(tmpDir, now, {
          fetchOptions: {
            webhook: { healthzCommitOk: false },
          },
        })
      )
      const check = findWebhookCheck(report)
      expect(check.status).toBe('pass')
      expect(check.details.warn).toBe(true)
      expect(check.details.error).toMatch(/healthz/)
    })

    it('dedupes webhook stale notifications per main sha per day', async () => {
      const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'health-webhook-dedupe-'))
      const now = new Date('2026-06-08T08:00:00Z')
      const mainCommitAt = new Date(now.getTime() - 18 * 60 * 60 * 1000).toISOString()
      await runServerHealthReport(
        setupOptions(tmpDir, now, {
          fetchOptions: {
            webhook: { localCommit: SAME_COMMIT, githubMain: NEW_COMMIT, mainCommitAt },
          },
        })
      )
      const dedupeCall = notifyAlertMock.mock.calls.find(
        ([arg]) => arg?.topic === 'webhook-deploy-stale'
      )
      expect(dedupeCall).toBeTruthy()
      const dedupeKey = dedupeCall[0].dedupeKey
      expect(dedupeKey).toMatch(/webhook-deploy-stale-/)
      expect(dedupeKey).toContain(NEW_COMMIT.slice(0, 12))
      expect(dedupeKey).toMatch(/2026-06-08$/)
    })
  })
})

describe('control-plane check does not trust pm2 status alone', () => {
  /**
   * The 2026-07-20 outage ran 3.4 restarts per second for 32 days. A process
   * existed at every sampling instant, so the old `status === 'online'` test
   * printed [PASS] the entire time. Two independent signals replace it — a
   * crash loop trips restart velocity, a deleted release trips the pin check,
   * and either alone is enough.
   */
  it('flags a crash loop from restart velocity even while status is online', () => {
    const previous = { restarts: 1000, at: '2026-08-20T00:00:00Z' }
    // 32 restarts in ten seconds ≈ 276k/day — the observed outage rate.
    const verdict = evaluateRestartVelocity(previous, 1032, 10_000)
    expect(verdict.verdict).toBe('fail')
  })

  it('treats a steady service as ok', () => {
    const previous = { restarts: 4, at: '2026-08-20T00:00:00Z' }
    expect(evaluateRestartVelocity(previous, 4, 86_400_000).verdict).toBe('ok')
  })

  it('warns before failing', () => {
    const previous = { restarts: 0, at: '2026-08-20T00:00:00Z' }
    expect(evaluateRestartVelocity(previous, 25, 86_400_000).verdict).toBe('warn')
  })

  it('rebaselines instead of judging when the counter goes backwards', () => {
    // A backwards counter means the PM2 entry was deleted and recreated, which
    // is exactly what the incident repair did. Reading that as "healthy" or
    // "unhealthy" would both be wrong.
    const previous = { restarts: 97_000, at: '2026-08-20T00:00:00Z' }
    expect(evaluateRestartVelocity(previous, 0, 86_400_000).verdict).toBe('baseline')
  })

  it('rebaselines on the first run, with no previous sample', () => {
    expect(evaluateRestartVelocity(null, 10, 86_400_000).verdict).toBe('baseline')
  })
})

describe('control-plane check fails the report on a crash loop', () => {
  it('status=online plus a runaway restart counter is a FAIL, not a PASS', async () => {
    // End-to-end version of the outage: PM2 reports `online` because a process
    // exists at every instant, while the counter climbs thousands per hour.
    // Asserting only the pure helper would leave the wiring untested — an
    // earlier mutation that made the verdict ignore velocity entirely kept the
    // whole suite green.
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'health-crashloop-'))
    const now = new Date('2026-06-08T08:00:00Z')
    await mkdir(outputDir, { recursive: true })
    await writeFile(
      path.join(outputDir, 'pm2-watch.json'),
      JSON.stringify({
        'jcv-api': { restarts: 1000, at: new Date(now.getTime() - 3_600_000).toISOString() },
      })
    )
    const { report } = await runServerHealthReport({
      ...passingReportOptions(now, outputDir),
      runCommand: createRunCommand({ pm2Restarts: 20_000 }),
    })
    const check = report.checks.find((item) => item.id === 'pm2-api-online')
    expect(check.status).toBe('fail')
    expect(check.details.restartVelocity.verdict).toBe('fail')
  })

  it('a pinned release that no longer exists is a FAIL', async () => {
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'health-deadpin-'))
    const now = new Date('2026-06-08T08:00:00Z')
    const { report } = await runServerHealthReport({
      ...passingReportOptions(now, outputDir),
      pm2PinExistsImpl: () => false,
    })
    const check = report.checks.find((item) => item.id === 'pm2-api-online')
    expect(check.status).toBe('fail')
    expect(check.details.deadPins.length).toBeGreaterThan(0)
  })
})

describe('nginx-root treats a Basic-auth challenge as healthy', () => {
  /**
   * The 2026-07-17 login incident was fixed by putting `location /` behind Basic
   * auth. An unauthenticated probe therefore MUST get 401 + WWW-Authenticate.
   * Reporting that as a failure printed a permanent red line for the protection
   * working, and a report with a permanent red line teaches the reader to skim
   * past every red line — which is how the 2026-07-20 outage went unnoticed for
   * 32 days.
   */
  function rootResponder(status, headers = {}) {
    const inner = createFetch({})
    return async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.url)
      if (url.pathname === '/' && url.hostname !== 'api.github.com') {
        return new Response('<html>nope</html>', { status, headers })
      }
      return inner(input, init)
    }
  }

  it('accepts 401 when nginx sends a Basic challenge', async () => {
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'health-root-401-'))
    const { report } = await runServerHealthReport({
      ...passingReportOptions(new Date('2026-06-08T08:00:00Z'), outputDir),
      fetchImpl: rootResponder(401, { 'www-authenticate': 'Basic realm="jcv"' }),
    })
    const check = report.checks.find((item) => item.id === 'nginx-root')
    expect(check.status).toBe('pass')
    expect(check.details.authChallenge).toBe(true)
  })

  it('still fails on a 401 with no challenge header', async () => {
    // That is not nginx asking for credentials — it is something else refusing.
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'health-root-bare401-'))
    const { report } = await runServerHealthReport({
      ...passingReportOptions(new Date('2026-06-08T08:00:00Z'), outputDir),
      fetchImpl: rootResponder(401),
    })
    const check = report.checks.find((item) => item.id === 'nginx-root')
    expect(check.status).toBe('fail')
  })

  it('still fails on 502', async () => {
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'health-root-502-'))
    const { report } = await runServerHealthReport({
      ...passingReportOptions(new Date('2026-06-08T08:00:00Z'), outputDir),
      fetchImpl: rootResponder(502),
    })
    const check = report.checks.find((item) => item.id === 'nginx-root')
    expect(check.status).toBe('fail')
  })
})

// 2026-08-23 · github-token lane。
// 事故形狀：ops alert 鏈在 `GITHUB_TOKEN` 缺席時回 `{skipped:true, reason:'missing_github_token'}`
// 而**不報錯**——告警機制存在、但送不出任何一則，沒有任何訊號。token 過期會製造一模一樣的靜默，
// 而且是在幾個月後沒人記得的時候。這一格把那種靜默變成報告上的紅字。
describe('github-token lane', () => {
  const LABEL = 'GitHub token（ops alert 鏈的鑰匙）'
  const now = new Date('2026-08-23T00:00:00Z')
  const headersWith = (value) => ({ get: (name) => (name === 'github-authentication-token-expiration' ? value : null) })
  const run = async (env, fetchImpl) => {
    const checks = []
    await checkGithubTokenExpiry(checks, { fetchImpl, env, now })
    return checks[0]
  }

  it('token 缺席 = fail，而且說出後果（不是只說「缺了」）', async () => {
    const check = await run({}, async () => { throw new Error('should not probe') })
    expect(check).toMatchObject({ id: 'github-token', label: LABEL, status: 'fail' })
    expect(check.details.reason).toBe('missing')
    expect(check.details.impact).toMatch(/missing_github_token/)
  })

  // 2026-08-23 修正：第一版這支斷言「GH_TOKEN 也算數（notify-alert 兩個都吃）」並且是綠的。
  // 那句註解本身就是錯的——`scripts/notify-alert.mjs:419` 只讀 `GITHUB_TOKEN`。
  // 於是「只設了 GH_TOKEN」會讓這一格說 PASS，而告警仍然 skipped:missing_github_token。
  // 一個專門偵測靜默的 lane 自己製造同一種靜默，而且是我自己寫的測試在背書。
  it('只設 GH_TOKEN → fail，並說出「設錯變數名」而不是「缺 token」', async () => {
    const check = await run({ GH_TOKEN: 't' }, async () => {
      throw new Error('should not probe')
    })
    expect(check).toMatchObject({ status: 'fail', details: { reason: 'wrong_env_var' } })
    expect(check.details.impact).toMatch(/GITHUB_TOKEN/)
  })

  // behavior parity（lane ⇔ 真正的 notifyAlert）住在 tests/scripts/github-token-parity.test.js，
  // 因為這支檔案 mock 掉了 notify-alert，驗不到真行為。
  // 2026-08-23 複審後改判：child env 已被 canonicalize 成同一把 GITHUB_TOKEN，
  // 所以「兩個都設但值不同」不會讓告警送錯 token——它只是誤導 operator。
  // 對不會壞事的東西報 fail 是假紅，降成 warn 並把文案改成描述真實行為。
  it('兩個變數都設但值不同 → warn，說明你設的 GH_TOKEN 會被忽略', async () => {
    const check = await run({ GITHUB_TOKEN: 'a', GH_TOKEN: 'b' }, async () => {
      throw new Error('should not probe')
    })
    expect(check).toMatchObject({
      status: 'warn',
      details: { reason: 'conflicting_tokens', ignoredSource: 'GH_TOKEN' },
    })
    expect(check.details.impact).toMatch(/不會被使用/)
  })

  it('PASS 的 details 必須帶承諾範圍（operator 看得到，不是只寫在註解）', async () => {
    const check = await run({ GITHUB_TOKEN: 'a' }, async () => ({
      ok: true,
      headers: headersWith('2026-09-22 05:00:00 UTC'),
    }))
    expect(check.status).toBe('pass')
    expect(check.details.verified).toMatch(/routing-parity/)
    expect(check.details.notVerified).toMatch(/issues:write/)
  })

  it('兩個變數都設且相同 → 照常驗到期', async () => {
    const check = await run({ GITHUB_TOKEN: 'a', GH_TOKEN: 'a' }, async () => ({
      ok: true,
      headers: headersWith('2026-09-22 05:00:00 UTC'),
    }))
    expect(check).toMatchObject({ status: 'pass', details: { daysLeft: 30 } })
  })

  it('30 天後到期 = pass，並記下天數', async () => {
    const check = await run(
      { GITHUB_TOKEN: 't' },
      async () => ({ ok: true, headers: headersWith('2026-09-22 05:00:00 UTC') })
    )
    expect(check).toMatchObject({ status: 'pass' })
    expect(check.details.daysLeft).toBe(30)
  })

  it('13 天後到期 = warn（門檻 14 天，還來得及換）', async () => {
    const check = await run(
      { GITHUB_TOKEN: 't' },
      async () => ({ ok: true, headers: headersWith('2026-09-05 05:00:00 UTC') })
    )
    expect(check).toMatchObject({ status: 'warn' })
    expect(check.details.daysLeft).toBe(13)
  })

  it('已過期 = fail', async () => {
    const check = await run(
      { GITHUB_TOKEN: 't' },
      async () => ({ ok: true, headers: headersWith('2026-08-01 05:00:00 UTC') })
    )
    expect(check.status).toBe('fail')
    expect(check.details.daysLeft).toBeLessThan(0)
  })

  it('沒有到期 header = 不會過期的 token，pass 並寫明理由', async () => {
    const check = await run({ GITHUB_TOKEN: 't' }, async () => ({ ok: true, headers: headersWith(null) }))
    expect(check).toMatchObject({ status: 'pass', details: { expiresAt: null } })
    expect(check.details.note).toMatch(/不會過期/)
  })

  it('401 = fail 不是 warn —— 被撤銷的 token 跟過期一樣讓整條鏈靜默', async () => {
    const check = await run({ GITHUB_TOKEN: 't' }, async () => ({ ok: false, status: 401 }))
    expect(check).toMatchObject({ status: 'fail', details: { reason: 'rejected', httpStatus: 401 } })
  })

  it('網路打不通 = warn（查不出來不等於壞了）', async () => {
    const check = await run({ GITHUB_TOKEN: 't' }, async () => { throw new Error('ENOTFOUND') })
    expect(check).toMatchObject({ status: 'warn', details: { reason: 'probe_failed' } })
    expect(check.details.error).toMatch(/ENOTFOUND/)
  })

  it('header 解不出來 = warn 並附原文（不要靜靜當成沒到期）', async () => {
    const check = await run({ GITHUB_TOKEN: 't' }, async () => ({ ok: true, headers: headersWith('someday soon') }))
    expect(check).toMatchObject({ status: 'warn', details: { reason: 'unparseable_expiry', header: 'someday soon' } })
  })
})

describe('fixed-format closing analysis health checks', () => {
  it('passes local daily-analysis for a fixed-format t1-confirmed report, rejects stuck t0-preliminary & diagnostic/failed, and respects 12/25 & 1/1 holidays', async () => {
    const localRoot = await mkdtemp(path.join(os.tmpdir(), 'health-fixed-daily-'))
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'health-fixed-out-'))
    try {
      await writeFile(
        path.join(localRoot, 'analysis-history-index.json'),
        JSON.stringify({
          reports: [
            {
              reportFormat: 'fixed',
              fixedMarketNote: { dataDate: '2026-12-24' },
              analysisStage: 't1-confirmed',
              analysisStatus: 'succeeded',
            },
          ],
        })
      )
      // On 2026-12-26 morning (day after Christmas holiday 2026-12-25), expected trading day is 2026-12-24
      const holidayRun = await runServerHealthReport({
        now: new Date('2026-12-26T00:30:00+08:00'),
        localRoot,
        outputDir,
        writeFiles: false,
      })
      const holidayCheck = holidayRun.report.checks.find((c) => c.id === 'daily-analysis')
      expect(holidayCheck.status).toBe('pass')

      // New Year's Day 2027-01-01 closure -> on 2027-01-02 expected trading day is 2026-12-31
      await writeFile(
        path.join(localRoot, 'analysis-history-index.json'),
        JSON.stringify({
          reports: [
            {
              reportFormat: 'fixed',
              fixedMarketNote: { dataDate: '2026-12-31' },
              analysisStage: 't1-confirmed',
              analysisStatus: 'succeeded',
            },
          ],
        })
      )
      const newYearRun = await runServerHealthReport({
        now: new Date('2027-01-02T00:30:00+08:00'),
        localRoot,
        outputDir,
        writeFiles: false,
      })
      const newYearCheck = newYearRun.report.checks.find((c) => c.id === 'daily-analysis')
      expect(newYearCheck.status).toBe('pass')

      // Stuck at t0-preliminary must fail with explicit 22:55 confirm message
      await writeFile(
        path.join(localRoot, 'analysis-history-index.json'),
        JSON.stringify({
          reports: [
            {
              reportFormat: 'fixed',
              fixedMarketNote: { dataDate: '2026-12-31' },
              analysisStage: 't0-preliminary',
              analysisStatus: 'partial',
            },
          ],
        })
      )
      const stuckRun = await runServerHealthReport({
        now: new Date('2027-01-02T00:30:00+08:00'),
        localRoot,
        outputDir,
        writeFiles: false,
      })
      const stuckCheck = stuckRun.report.checks.find((c) => c.id === 'daily-analysis')
      expect(stuckCheck.status).toBe('fail')
      expect(stuckCheck.label).toBe('收盤分析停在收盤版，22:55 沒有補成確認版')

      // Stuck with dataCoverage counts must include close/chips counts
      await writeFile(
        path.join(localRoot, 'analysis-history-index.json'),
        JSON.stringify({
          reports: [
            {
              reportFormat: 'fixed',
              fixedMarketNote: { dataDate: '2026-12-31' },
              analysisStage: 't0-preliminary',
              analysisStatus: 'partial',
              dataCoverage: {
                closeCoveredCount: 17,
                closeExpectedCount: 17,
                chipsCoveredCount: 15,
                chipsExpectedCount: 16,
              },
            },
          ],
        })
      )
      const stuckWithCountsRun = await runServerHealthReport({
        now: new Date('2027-01-02T00:30:00+08:00'),
        localRoot,
        outputDir,
        writeFiles: false,
      })
      const stuckWithCountsCheck = stuckWithCountsRun.report.checks.find(
        (c) => c.id === 'daily-analysis'
      )
      expect(stuckWithCountsCheck.status).toBe('fail')
      expect(stuckWithCountsCheck.label).toBe(
        '收盤分析停在收盤版（收盤 17/17 檔、籌碼 15/16 檔），22:55 沒有補成確認版'
      )

      // Diagnostic-only report must fail even if date matches
      await writeFile(
        path.join(localRoot, 'analysis-history-index.json'),
        JSON.stringify({
          reports: [
            {
              reportFormat: 'fixed',
              fixedMarketNote: { dataDate: '2026-12-31' },
              analysisStage: 't1-confirmed',
              analysisStatus: 'succeeded',
              _diagnosticOnly: true,
            },
          ],
        })
      )
      const diagRun = await runServerHealthReport({
        now: new Date('2027-01-02T00:30:00+08:00'),
        localRoot,
        outputDir,
        writeFiles: false,
      })
      const diagCheck = diagRun.report.checks.find((c) => c.id === 'daily-analysis')
      expect(diagCheck.status).toBe('fail')
    } finally {
      await rm(localRoot, { recursive: true, force: true })
      await rm(outputDir, { recursive: true, force: true })
    }
  })
})
