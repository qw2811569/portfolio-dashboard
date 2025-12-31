import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const notifyAlertMock = vi.hoisted(() => vi.fn(async () => ({ ok: true })))

vi.mock('../../scripts/notify-alert.mjs', () => ({
  notifyAlert: notifyAlertMock,
}))

import { runDeepScan } from '../../scripts/deep-scan.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const now = new Date('2026-05-14T00:00:00.000Z')
const target = {
  name: 'jcv-dev',
  publicOrigin: 'http://34.80.207.76',
  apiOrigin: 'http://127.0.0.1:3000',
}

function response(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function runnerForChecks(checks) {
  return async () => ({
    report: {
      ok: checks.every((check) => check.status !== 'fail'),
      generatedAt: now.toISOString(),
      summary: {
        total: checks.length,
        passed: checks.filter((check) => check.status !== 'fail').length,
        failed: checks.filter((check) => check.status === 'fail').length,
      },
      checks,
    },
    output: null,
    exitCode: checks.some((check) => check.status === 'fail') ? 1 : 0,
  })
}

function morningNoteStatusCheck({
  marketDate = '2026-05-29',
  fallbackMessage = '今天還沒到開盤時間，請於 09:00 後再查看。',
  note: noteOverride = null,
  apiStatus,
} = {}) {
  const note = noteOverride ? { ...noteOverride } : {}
  if (fallbackMessage !== undefined) note.fallbackMessage = fallbackMessage
  return {
    id: 'morning-note-status',
    label: 'morning note endpoint responds with usable snapshot',
    status: 'fail',
    details: {
      status: 200,
      json: {
        marketDate,
        ...(apiStatus ? { status: apiStatus } : {}),
        note,
      },
    },
  }
}

async function minimalServerHealthRunner({ apiOrigin, fetchImpl: wrappedFetch }) {
  const result = await wrappedFetch(`${apiOrigin}/healthz`)
  return {
    report: {
      ok: result.ok,
      generatedAt: now.toISOString(),
      summary: { total: 1, passed: result.ok ? 1 : 0, failed: result.ok ? 0 : 1 },
      checks: [
        {
          id: 'api-healthz',
          label: 'loopback API /healthz returns JSON ok',
          status: result.ok ? 'pass' : 'fail',
          details: { status: result.status },
        },
      ],
    },
    output: null,
    exitCode: result.ok ? 0 : 1,
  }
}

function expectProblemShape(problem) {
  expect(problem).toEqual({
    id: expect.any(String),
    severity: expect.stringMatching(/^P[0-2]$/),
    blocksDeploy: expect.any(Boolean),
    area: expect.stringMatching(/^(cron|api|storage|ui-smoke|data-quality|security)$/),
    summary: expect.any(String),
    rootCause: expect.any(String),
    recommendation: expect.any(String),
    evidence: expect.objectContaining({
      command: expect.any(String),
      output: expect.any(Object),
    }),
  })
}

function dateKeyDaysAgo(baseDate, daysAgo) {
  const dt = new Date(baseDate)
  dt.setUTCDate(dt.getUTCDate() - daysAgo)
  return dt.toISOString().slice(0, 10)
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

describe('scripts/deep-scan.mjs', () => {
  beforeEach(() => {
    notifyAlertMock.mockClear()
    notifyAlertMock.mockResolvedValue({ ok: true })
  })

  it('writes empty pass reports when all VM checks pass', async () => {
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'deep-scan-pass-'))
    const result = await runDeepScan({
      now,
      targets: [target],
      serverHealthRunner: runnerForChecks([
        { id: 'api-healthz', label: 'loopback API /healthz returns JSON ok', status: 'pass' },
        { id: 'public-healthz', label: 'public /healthz reaches API JSON', status: 'pass' },
      ]),
      writeFiles: true,
      outputDir,
    })

    expect(result.exitCode).toBe(0)
    expect(result.report.problems).toEqual([])
    expect(result.report.summary).toEqual({
      p0Count: 0,
      p1Count: 0,
      p2Count: 0,
      infoCount: 0,
      blocksDeploy: false,
    })
    expect(result.report.origin).toEqual({ public: target.publicOrigin, api: target.apiOrigin })
    expect(result.report.divergence).toEqual({ compared: false, jcvDev: null, bigstock: null })

    const json = JSON.parse(await readFile(path.join(outputDir, 'latest.json'), 'utf8'))
    const markdown = await readFile(path.join(outputDir, 'latest.md'), 'utf8')
    await stat(path.join(outputDir, '2026-05-14.json'))
    await stat(path.join(outputDir, '2026-05-14.md'))
    expect(json.problems).toEqual([])
    expect(markdown).toContain('Status: PASS')
    expect(markdown).toContain('Blocks deploy: false')
  })

  it('prunes dated reports older than the default 90-day retention window', async () => {
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'deep-scan-retention-'))
    const dateKeys = await seedDatedReports(outputDir, now, [200, 100, 90, 30, 5])
    await writeFile(path.join(outputDir, 'latest.json'), '{}', 'utf8')
    await writeFile(path.join(outputDir, 'latest.md'), '# latest\n', 'utf8')

    await runDeepScan({
      now,
      targets: [target],
      serverHealthRunner: runnerForChecks([
        { id: 'api-healthz', label: 'loopback API /healthz returns JSON ok', status: 'pass' },
      ]),
      writeFiles: true,
      outputDir,
    })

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
    expect(remaining.filter((name) => /^\d{4}-\d{2}-\d{2}\.(json|md)$/u.test(name))).toHaveLength(8)
  })

  it('honors DEEP_SCAN_RETENTION_DAYS env override', async () => {
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'deep-scan-retention-env-'))
    const dateKeys = await seedDatedReports(outputDir, now, [31, 30, 5])
    process.env.DEEP_SCAN_RETENTION_DAYS = '30'
    try {
      await runDeepScan({
        now,
        targets: [target],
        serverHealthRunner: runnerForChecks([
          { id: 'api-healthz', label: 'loopback API /healthz returns JSON ok', status: 'pass' },
        ]),
        writeFiles: true,
        outputDir,
      })
    } finally {
      delete process.env.DEEP_SCAN_RETENTION_DAYS
    }

    const remaining = await readdir(outputDir)
    expect(remaining).not.toContain(`${dateKeys[31]}.json`)
    expect(remaining).not.toContain(`${dateKeys[31]}.md`)
    expect(remaining).toContain(`${dateKeys[30]}.json`)
    expect(remaining).toContain(`${dateKeys[30]}.md`)
    expect(remaining).toContain(`${dateKeys[5]}.json`)
    expect(remaining).toContain(`${dateKeys[5]}.md`)
  })

  it('falls back to 90 days when DEEP_SCAN_RETENTION_DAYS is zero', async () => {
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'deep-scan-retention-zero-'))
    const dateKeys = await seedDatedReports(outputDir, now, [100, 5])
    process.env.DEEP_SCAN_RETENTION_DAYS = '0'
    try {
      await runDeepScan({
        now,
        targets: [target],
        serverHealthRunner: runnerForChecks([
          { id: 'api-healthz', label: 'loopback API /healthz returns JSON ok', status: 'pass' },
        ]),
        writeFiles: true,
        outputDir,
      })
    } finally {
      delete process.env.DEEP_SCAN_RETENTION_DAYS
    }

    const remaining = await readdir(outputDir)
    expect(remaining).not.toContain(`${dateKeys[100]}.json`)
    expect(remaining).not.toContain(`${dateKeys[100]}.md`)
    expect(remaining).toContain(`${dateKeys[5]}.json`)
    expect(remaining).toContain(`${dateKeys[5]}.md`)
  })

  it('does not fail the report when retention unlink fails', async () => {
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'deep-scan-retention-unlink-'))
    const staleDirName = `${dateKeyDaysAgo(now, 200)}.json`
    await mkdir(path.join(outputDir, staleDirName))

    const result = await runDeepScan({
      now,
      targets: [target],
      serverHealthRunner: runnerForChecks([
        { id: 'api-healthz', label: 'loopback API /healthz returns JSON ok', status: 'pass' },
      ]),
      writeFiles: true,
      outputDir,
    })

    expect(result.exitCode).toBe(0)
    expect((await stat(path.join(outputDir, staleDirName))).isDirectory()).toBe(true)
  })

  it('marks deployment blocked when a P0 VM problem is detected', async () => {
    const result = await runDeepScan({
      now,
      targets: [target],
      serverHealthRunner: runnerForChecks([
        {
          id: 'api-healthz',
          label: 'loopback API /healthz returns JSON ok',
          status: 'fail',
          details: { status: 503, text: 'restart' },
        },
      ]),
      writeFiles: false,
    })

    expect(result.report.summary).toMatchObject({
      p0Count: 1,
      p1Count: 0,
      p2Count: 0,
      blocksDeploy: true,
    })
    expect(result.report.problems).toHaveLength(1)
    expect(result.report.problems[0]).toMatchObject({
      id: 'DEEP-2026-05-14-001',
      severity: 'P0',
      blocksDeploy: true,
      area: 'api',
    })
    expectProblemShape(result.report.problems[0])
  })

  it('notifies GitHub Issue alert when blocksDeploy=true', async () => {
    await runDeepScan({
      now,
      targets: [target],
      serverHealthRunner: runnerForChecks([
        {
          id: 'api-healthz',
          label: 'loopback API /healthz returns JSON ok',
          status: 'fail',
          details: { status: 503 },
        },
      ]),
      writeFiles: false,
    })

    expect(notifyAlertMock).toHaveBeenCalledTimes(1)
    expect(notifyAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'deep-scan 1 P0 problems blocking deploy',
        severity: 'P0',
        dedupeKey: 'deep-scan-blocks-deploy-2026-05',
        labels: expect.arrayContaining(['ops-alert', 'P0', 'deep-scan']),
        body: expect.stringContaining('## Problems'),
      })
    )
  })

  it('reports P1 and P2 problems without blocking deployment when no P0 exists', async () => {
    const result = await runDeepScan({
      now,
      targets: [target],
      serverHealthRunner: runnerForChecks([
        {
          id: 'public-healthz',
          label: 'public /healthz reaches API JSON',
          status: 'fail',
          details: { status: 502 },
        },
        {
          id: 'unclassified-low-signal',
          label: 'unclassified low signal',
          status: 'fail',
          details: { sample: true },
        },
      ]),
      writeFiles: false,
    })

    expect(result.report.problems.map((problem) => problem.severity)).toEqual(['P1', 'P2'])
    expect(result.report.summary).toMatchObject({
      p0Count: 0,
      p1Count: 1,
      p2Count: 1,
      blocksDeploy: false,
    })
    expect(result.report.problems.every((problem) => problem.blocksDeploy === false)).toBe(true)
  })

  it('classifies same-day morning-note pre-market fallback as info without emitting P1', async () => {
    const preMarketNow = new Date('2026-05-29T00:59:00.000Z')
    const result = await runDeepScan({
      now: preMarketNow,
      targets: [target],
      serverHealthRunner: runnerForChecks([morningNoteStatusCheck()]),
      writeFiles: false,
    })

    expect(result.report.problems).toEqual([])
    expect(result.report.infoFindings).toEqual([
      expect.objectContaining({
        id: 'morning-note-status',
        label: 'morning note endpoint responds with usable snapshot',
        type: 'pre-market-temporal',
        target: 'jcv-dev',
        marketDate: '2026-05-29',
        message: expect.stringContaining('今天還沒到開盤時間'),
        generatedAt: preMarketNow.toISOString(),
      }),
    ])
    expect(result.report.summary).toMatchObject({
      p0Count: 0,
      p1Count: 0,
      p2Count: 0,
      infoCount: 1,
      blocksDeploy: false,
    })
  })

  it('keeps same-day morning-note fallback as P1 at the 09:00 Taipei cutoff', async () => {
    const result = await runDeepScan({
      now: new Date('2026-05-29T01:00:00.000Z'),
      targets: [target],
      serverHealthRunner: runnerForChecks([morningNoteStatusCheck()]),
      writeFiles: false,
    })

    expect(result.report.infoFindings).toEqual([])
    expect(result.report.problems).toHaveLength(1)
    expect(result.report.problems[0]).toMatchObject({
      severity: 'P1',
      area: 'data-quality',
      evidence: expect.objectContaining({
        checkId: 'morning-note-status',
      }),
    })
    expect(result.report.summary.p1Count).toBeGreaterThanOrEqual(1)
    expect(result.report.summary.infoCount).toBe(0)
  })

  it('keeps stale yesterday marketDate morning-note fallback as P1 before market open', async () => {
    const result = await runDeepScan({
      now: new Date('2026-05-29T00:59:00.000Z'),
      targets: [target],
      serverHealthRunner: runnerForChecks([morningNoteStatusCheck({ marketDate: '2026-05-28' })]),
      writeFiles: false,
    })

    expect(result.report.infoFindings).toEqual([])
    expect(result.report.problems).toHaveLength(1)
    expect(result.report.problems[0]).toMatchObject({
      severity: 'P1',
      evidence: expect.objectContaining({
        checkId: 'morning-note-status',
      }),
    })
    expect(result.report.summary.p1Count).toBe(1)
  })

  it('keeps read-error LKG payloads as P1 instead of treating UI continuity as health', async () => {
    const result = await runDeepScan({
      now: new Date('2026-05-29T00:59:00.000Z'),
      targets: [target],
      serverHealthRunner: runnerForChecks([
        morningNoteStatusCheck({
          apiStatus: 'read-error',
          fallbackMessage: null,
          note: {
            headline: '上一份晨報',
            resolvedTradingDay: '2026-05-28',
            loadAvailability: 'temporarily-unavailable',
          },
        }),
      ]),
      writeFiles: false,
    })

    expect(result.report.infoFindings).toEqual([])
    expect(result.report.problems).toHaveLength(1)
    expect(result.report.problems[0]).toMatchObject({
      severity: 'P1',
      evidence: expect.objectContaining({
        checkId: 'morning-note-status',
      }),
    })
    expect(result.report.summary.p1Count).toBe(1)
  })

  it('does not notify GitHub Issue alert when blocksDeploy=false', async () => {
    await runDeepScan({
      now,
      targets: [target],
      serverHealthRunner: runnerForChecks([
        {
          id: 'public-healthz',
          label: 'public /healthz reaches API JSON',
          status: 'fail',
          details: { status: 502 },
        },
      ]),
      writeFiles: false,
    })

    expect(notifyAlertMock).not.toHaveBeenCalled()
  })

  it('does not contain legacy self-dispatch, git, docs status, bus, or pm2 restart hooks', () => {
    const forbidden = [
      'launch-codex.sh',
      'launch-qwen.sh',
      'launch-gemini.sh',
      'dispatch-llm.sh',
      'ai-status.sh',
      'coordination/llm-bus',
      'docs/status/',
      'git commit',
      'git push',
      'git add',
      'pm2 restart',
      'pm2 reload',
    ]
    const scriptPaths = ['scripts/deep-scan.mjs', 'scripts/auto-evolve.sh']

    for (const scriptPath of scriptPaths) {
      const source = fs.readFileSync(path.join(repoRoot, scriptPath), 'utf8')
      for (const token of forbidden) {
        expect(source, `${scriptPath} must not contain ${token}`).not.toContain(token)
      }
    }
  })

  it('scripts/auto-loop.sh is deprecated and exits non-zero immediately', () => {
    const scriptPath = path.join(repoRoot, 'scripts/auto-loop.sh')
    // Source-level guard: the deprecation header + explicit `exit 1` must stay
    // so future readers can't lose intent silently.
    const source = fs.readFileSync(scriptPath, 'utf8')
    expect(source).toMatch(/DEPRECATED/)
    expect(source).toMatch(/^exit 1$/m)
    // Behavior lock: actually spawn the script and confirm it exits 1 with
    // the deprecation banner on stderr. Catches "exit 1 moved into a
    // comment" regressions that pure string assertions would miss.
    const result = spawnSync('bash', [scriptPath], { encoding: 'utf8', timeout: 10_000 })
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/\[DEPRECATED\]/)
    expect(result.stdout).toBe('')
  })

  it('records VM restart grace retry evidence without reporting P0 when retry succeeds', async () => {
    let calls = 0
    const fetchImpl = async (input) => {
      if (String(input).endsWith('/healthz')) {
        calls += 1
        if (calls === 1) throw new Error('ECONNRESET during restart')
        return response({ ok: true })
      }
      throw new Error(`unexpected fetch ${String(input)}`)
    }
    const serverHealthRunner = async ({ apiOrigin, fetchImpl: wrappedFetch }) => {
      const result = await wrappedFetch(`${apiOrigin}/healthz`)
      return {
        report: {
          ok: result.ok,
          generatedAt: now.toISOString(),
          summary: { total: 1, passed: result.ok ? 1 : 0, failed: result.ok ? 0 : 1 },
          checks: [
            {
              id: 'api-healthz',
              label: 'loopback API /healthz returns JSON ok',
              status: result.ok ? 'pass' : 'fail',
              details: { status: result.status },
            },
          ],
        },
        output: null,
        exitCode: result.ok ? 0 : 1,
      }
    }

    const result = await runDeepScan({
      now,
      targets: [target],
      fetchImpl,
      serverHealthRunner,
      retryDelayMs: 0,
      writeFiles: false,
    })

    expect(calls).toBe(2)
    expect(result.report.problems).toEqual([])
    expect(result.report.summary.blocksDeploy).toBe(false)
    expect(result.report.evidence.httpProbes).toEqual([
      expect.objectContaining({
        target: 'jcv-dev',
        url: 'http://127.0.0.1:3000/healthz',
        retried: true,
        retryDelayMs: 0,
        attempts: [
          expect.objectContaining({ attempt: 1, error: 'ECONNRESET during restart' }),
          expect.objectContaining({ attempt: 2, status: 200, ok: true }),
        ],
      }),
    ])
  })

  it('retries up to 3 times across pm2 restart window before reporting P0', async () => {
    let calls = 0
    const fetchImpl = async () => {
      calls += 1
      if (calls < 3) return response({ ok: false }, 503)
      return response({ ok: true })
    }

    const result = await runDeepScan({
      now,
      targets: [target],
      fetchImpl,
      serverHealthRunner: minimalServerHealthRunner,
      retryDelayMs: 0,
      maxAttempts: 3,
      writeFiles: false,
    })

    expect(calls).toBe(3)
    expect(result.report.problems).toEqual([])
    expect(result.report.evidence.httpProbes[0].attempts).toHaveLength(3)
  })

  it('reports the failure after retry when 5xx persists across both attempts', async () => {
    let calls = 0
    const fetchImpl = async (input) => {
      if (String(input).endsWith('/healthz')) {
        calls += 1
        return response({ ok: false }, 503)
      }
      throw new Error(`unexpected fetch ${String(input)}`)
    }
    const serverHealthRunner = async ({ apiOrigin, fetchImpl: wrappedFetch }) => {
      const result = await wrappedFetch(`${apiOrigin}/healthz`)
      return {
        report: {
          ok: result.ok,
          generatedAt: now.toISOString(),
          summary: { total: 1, passed: result.ok ? 1 : 0, failed: result.ok ? 0 : 1 },
          checks: [
            {
              id: 'api-healthz',
              label: 'loopback API /healthz returns JSON ok',
              status: result.ok ? 'pass' : 'fail',
              details: { status: result.status },
            },
          ],
        },
        output: null,
        exitCode: result.ok ? 0 : 1,
      }
    }

    const result = await runDeepScan({
      now,
      targets: [target],
      fetchImpl,
      serverHealthRunner,
      retryDelayMs: 0,
      maxAttempts: 2,
      writeFiles: false,
    })

    expect(calls).toBe(2)
    expect(result.report.summary.blocksDeploy).toBe(true)
    expect(result.report.problems[0].severity).toBe('P0')
    expect(result.report.evidence.httpProbes[0].attempts).toHaveLength(2)
  })

  it('records retry probe evidence for /api/daily-snapshot-status during transient 503', async () => {
    let calls = 0
    const fetchImpl = async (input) => {
      const urlStr = String(input)
      if (urlStr.endsWith('/api/daily-snapshot-status?portfolioId=me')) {
        calls += 1
        if (calls === 1) return response({ ok: false }, 503)
        return response({ ok: true, snapshotDate: '2026-05-14' })
      }
      throw new Error(`unexpected fetch ${urlStr}`)
    }
    const serverHealthRunner = async ({ apiOrigin, fetchImpl: wrappedFetch }) => {
      const result = await wrappedFetch(`${apiOrigin}/api/daily-snapshot-status?portfolioId=me`)
      return {
        report: {
          ok: result.ok,
          generatedAt: now.toISOString(),
          summary: { total: 1, passed: result.ok ? 1 : 0, failed: result.ok ? 0 : 1 },
          checks: [
            {
              id: 'daily-snapshot-status',
              label: 'daily snapshot status endpoint responds with fresh data',
              status: result.ok ? 'pass' : 'fail',
              details: { status: result.status },
            },
          ],
        },
        output: null,
        exitCode: result.ok ? 0 : 1,
      }
    }

    const result = await runDeepScan({
      now,
      targets: [target],
      fetchImpl,
      serverHealthRunner,
      retryDelayMs: 0,
      writeFiles: false,
    })

    expect(calls).toBe(2)
    expect(result.report.problems).toEqual([])
    expect(result.report.evidence.httpProbes[0]).toMatchObject({
      url: 'http://127.0.0.1:3000/api/daily-snapshot-status?portfolioId=me',
      retried: true,
    })
  })

  it('keeps the fixed report schema including divergence metadata', async () => {
    const result = await runDeepScan({
      now,
      targets: [target],
      serverHealthRunner: runnerForChecks([
        {
          id: 'journal-24h',
          label: 'recent jcv journal has no failed/timeout/500 entries',
          status: 'fail',
          details: { matches: ['failure'] },
        },
      ]),
      writeFiles: false,
    })

    expect(result.report).toMatchObject({
      generatedAt: now.toISOString(),
      origin: { public: target.publicOrigin, api: target.apiOrigin },
      problems: expect.any(Array),
      summary: {
        p0Count: expect.any(Number),
        p1Count: expect.any(Number),
        p2Count: expect.any(Number),
        infoCount: expect.any(Number),
        blocksDeploy: expect.any(Boolean),
      },
      divergence: {
        compared: false,
        jcvDev: null,
        bigstock: null,
      },
    })
    expect(result.report.blocksDeployRule).toBe('blocksDeploy is true when p0Count > 0.')
    expectProblemShape(result.report.problems[0])
  })

  it('marks bigstock divergence without replacing the primary jcv-dev result', async () => {
    const bigstockTarget = {
      name: 'bigstock',
      publicOrigin: 'http://bigstock.example.test',
      apiOrigin: 'http://10.0.0.2:3000',
    }
    const serverHealthRunner = async ({ publicOrigin }) => {
      const checks =
        publicOrigin === bigstockTarget.publicOrigin
          ? [
              {
                id: 'public-healthz',
                label: 'public /healthz reaches API JSON',
                status: 'fail',
                details: { status: 502 },
              },
            ]
          : [{ id: 'public-healthz', label: 'public /healthz reaches API JSON', status: 'pass' }]

      return runnerForChecks(checks)()
    }

    const result = await runDeepScan({
      now,
      targets: [target, bigstockTarget],
      serverHealthRunner,
      writeFiles: false,
    })

    expect(result.report.target).toBe('jcv-dev')
    expect(result.report.problems).toEqual([])
    expect(result.report.summary.blocksDeploy).toBe(false)
    expect(result.report.divergence).toMatchObject({
      compared: true,
      differs: true,
      jcvDev: { signatures: [] },
      bigstock: { signatures: ['P1:api:public /healthz reaches API JSON'] },
    })
  })
})

// 2026-08-23 · Codex round 3 §4.1：`github-token` lane 合進 main 時，它不擋 deploy
// **純粹是因為 unknown check 預設落在 P2**，沒有任何地方寫下「這條不該擋 deploy」。
// 安全性不該是預設值的副作用——所以把它明文寫進 CHECK_RULES，並用這支測試釘住。
describe('deep-scan CHECK_RULES 明文覆蓋 github-token', () => {
  it('github-token 有明文 severity，不吃 unknown 預設', async () => {
    const source = readFileSync(path.join(process.cwd(), 'scripts/deep-scan.mjs'), 'utf8')
    expect(source).toMatch(/'github-token':\s*\{[\s\S]{0,200}?severity:\s*'P1'/u)
  })

  it('刻意不是 P0：擋住 deploy 會讓修這條 lane 的 PR 自己也進不來', async () => {
    const source = readFileSync(path.join(process.cwd(), 'scripts/deep-scan.mjs'), 'utf8')
    expect(source).not.toMatch(/'github-token':\s*\{[\s\S]{0,200}?severity:\s*'P0'/u)
  })
})
