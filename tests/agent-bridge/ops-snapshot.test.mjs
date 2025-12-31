// @ts-check

import { describe, expect, it, vi } from 'vitest'
import { createOpsSnapshotBuilder } from '../../agent-bridge-standalone/ops-snapshot.mjs'

const LOCAL_HEAD = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const MAIN_HEAD = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

function jsonResponse(body, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    async json() {
      return body
    },
  }
}

// TODO(ip-as-identity): the IP-string sentinel below ties fixture identity to
// a specific VM IP. Migrate to a `vmProfile` argument (jcv-dev / bigstock) in
// a follow-up so future IP changes don't require touching the test logic.
function createFetchImpl() {
  return vi.fn(async (url) => {
    const value = String(url)
    if (value.includes('/agent-bridge/api/pm2-stats')) {
      return jsonResponse({
        ok: true,
        processes: [
          {
            name: 'agent-bridge',
            status: 'online',
            uptimeSeconds: value.includes('34.80.207.76') ? 3_700 : 7_300,
            memoryMB: value.includes('34.80.207.76') ? 128 : 142,
            restarts: value.includes('34.80.207.76') ? 2 : 1,
            lastRestartAt: value.includes('34.80.207.76')
              ? '2026-05-27T23:00:00.000Z'
              : '2026-05-27T22:00:00.000Z',
          },
          { name: 'jcv-api', status: 'online', uptimeSeconds: 4_000, memoryMB: 96, restarts: 0 },
          {
            name: 'jcv-deploy-webhook',
            status: 'online',
            uptimeSeconds: 4_200,
            memoryMB: 72,
            restarts: 0,
          },
        ],
        serviceHealth: [
          {
            id: 'jcv-deploy-webhook',
            label: 'jcv-deploy-webhook',
            status: 'healthy',
            ok: true,
            httpStatus: 200,
            responseTimeMs: 14,
            uptimeSeconds: 4_200,
            checkedAt: '2026-05-28T02:00:00.000Z',
          },
        ],
      })
    }
    if (value.includes('/agent-bridge/api/health') && value.includes('34.80.207.76')) {
      return jsonResponse({ ok: true, uptime: 3_600 })
    }
    if (value.includes('/agent-bridge/api/health') && value.includes('35.236.155.62.sslip.io')) {
      return jsonResponse({ ok: true, uptime: 7_200 })
    }
    if (value.endsWith('/healthz') && value.includes('34.80.207.76')) {
      return jsonResponse({ ok: true, uptime: 5_000 })
    }
    if (value.endsWith('/healthz') && value.includes('35.236.155.62.sslip.io')) {
      return jsonResponse({ ok: true, uptime: 6_000 })
    }
    if (value.includes('api.github.com') && value.includes('/compare/')) {
      return jsonResponse({
        ahead_by: 3,
        status: 'ahead',
        commits: [
          {
            sha: 'cccccccccccccccccccccccccccccccccccccccc',
            commit: {
              message: 'Deploy ops snapshot enrich',
              author: { name: 'Codex', date: '2026-05-28T01:30:00.000Z' },
            },
          },
          {
            sha: 'dddddddddddddddddddddddddddddddddddddddd',
            commit: {
              message: 'Expose pm2 stats',
              author: { name: 'Claude', date: '2026-05-28T01:20:00.000Z' },
            },
          },
          {
            sha: MAIN_HEAD,
            commit: {
              message: 'Enrich dashboard deploy card',
              author: { name: 'Codex', date: '2026-05-28T01:10:00.000Z' },
            },
          },
        ],
      })
    }
    if (value.includes('api.github.com')) {
      return jsonResponse({
        sha: MAIN_HEAD,
        commit: {
          message: 'Enrich dashboard deploy card\n\nDetails',
          author: { name: 'Codex', date: '2026-05-28T01:10:00.000Z' },
        },
        author: { login: 'codex' },
      })
    }
    if (value.includes('127.0.0.1:3010/healthz')) {
      return jsonResponse({
        ok: true,
        recentDeployments: [
          {
            id: 12,
            status: 'succeeded',
            startedAt: '2026-05-28T01:00:00.000Z',
            finishedAt: '2026-05-28T01:02:00.000Z',
            branch: 'main',
            commit: MAIN_HEAD,
          },
        ],
      })
    }
    throw new Error(`unexpected fetch: ${value}`)
  })
}

function createSpawnImpl({ localHead = LOCAL_HEAD, revListCount = '3' } = {}) {
  return vi.fn((command, args) => {
    expect(command).toBe('git')
    if (args[0] === 'show' && args.at(-1) === 'HEAD') {
      return {
        status: 0,
        stdout: `${localHead}\x01Local VM deploy\x01Qwen\x012026-05-28T00:50:00.000Z\n`,
        stderr: '',
      }
    }
    if (args[0] === 'rev-list' && args[1] === '--count') {
      return { status: 0, stdout: `${revListCount}\n`, stderr: '' }
    }
    return { status: 1, stdout: '', stderr: `unexpected git args: ${args.join(' ')}` }
  })
}

function createExecFileImpl({ mainHead = MAIN_HEAD, fail = false, showResult = null } = {}) {
  return vi.fn((command, args, _options, callback) => {
    expect(command).toBe('git')
    if (args[0] === 'ls-remote' && args[1] === 'origin' && args[2] === 'refs/heads/main') {
      if (fail) {
        callback(new Error('git ls-remote failed'), '', 'git ls-remote failed')
        return
      }
      callback(null, `${mainHead}\trefs/heads/main\n`, '')
      return
    }
    if (args[0] === 'show' && args[1] === '-s' && showResult) {
      callback(
        null,
        `${showResult.subject}\x01${showResult.author}\x01${showResult.committedAt}\n`,
        '',
      )
      return
    }
    callback(new Error(`unexpected git args: ${args.join(' ')}`), '', '')
  })
}

function createReadLastSuccessImpl() {
  return vi.fn(async (scope) => ({
    job: scope,
    lastSuccessAt:
      scope === 'morning-note'
        ? '2026-05-28T00:30:00.000Z'
        : scope === 'collect-target-prices'
          ? '2026-05-28T00:20:00.000Z'
          : scope === 'compute-valuations'
            ? '2026-05-27T22:00:00.000Z'
            : scope === 'collect-daily-events'
              ? '2026-05-28T00:10:00.000Z'
        : '2026-05-28T00:40:00.000Z',
    lastAttemptStatus: 'success',
  }))
}

function createReadFileImpl() {
  return vi.fn(async () =>
    JSON.stringify({
      generatedAt: '2026-05-28T00:00:00.000Z',
      summary: { blocksDeploy: false, p0Count: 0, p1Count: 0, p2Count: 0 },
    })
  )
}

function createBuilder(overrides = {}) {
  let nowMs = Object.prototype.hasOwnProperty.call(overrides, 'nowMs')
    ? overrides.nowMs
    : Date.parse('2026-05-28T02:00:00.000Z')
  const fetchImpl = overrides.fetchImpl || createFetchImpl()
  const spawnImpl = overrides.spawnImpl || createSpawnImpl()
  const execFileImpl = overrides.execFileImpl || createExecFileImpl({ fail: true })
  const readLastSuccessImpl = overrides.readLastSuccessImpl || createReadLastSuccessImpl()
  const readFileImpl = overrides.readFileImpl || createReadFileImpl()
  const githubToken = Object.prototype.hasOwnProperty.call(overrides, 'githubToken')
    ? overrides.githubToken
    : 'test-token'
  const pendingDecisionsProvider =
    overrides.pendingDecisionsProvider ||
    vi.fn(async () => ({
      decisions: [
        {
          id: 'd1',
          status: 'pending',
          createdAt: '2026-05-27T22:00:00.000Z',
        },
      ],
      summary: {
        pendingCount: 1,
        nextExpectedDecisionAt: '預計 3 天後',
      },
    }))
  const localActivityProvider =
    overrides.localActivityProvider ||
    vi.fn(() => [
      {
        agent: 'Claude-Code',
        status: 'working',
        message: 'editing dashboard',
        timestamp: nowMs - 10_000,
        host: 'mac',
      },
      {
        agent: 'Codex CLI',
        status: 'working',
        message: 'running tests',
        timestamp: nowMs - 20_000,
        host: 'vm',
      },
      {
        agent: 'Qwen',
        status: 'idle',
        message: 'standby',
        timestamp: nowMs - 30_000,
        host: 'vm',
      },
    ])

  const build = createOpsSnapshotBuilder({
    fetchImpl,
    execFileImpl,
    spawnImpl,
    readLastSuccessImpl,
    readFileImpl,
    pendingDecisionsProvider,
    localActivityProvider,
    localActivityTtlMs: 4 * 60 * 60 * 1000,
    nowImpl: () => nowMs,
    workspaceRoot: '/repo',
    githubRepo: 'owner/repo',
    githubToken,
  })
  return {
    build,
    fetchImpl,
    execFileImpl,
    spawnImpl,
    readLastSuccessImpl,
    readFileImpl,
    pendingDecisionsProvider,
    localActivityProvider,
    advance(ms) {
      nowMs += ms
    },
  }
}

describe('/api/ops-snapshot aggregation', () => {
  it('returns the five card response shape', async () => {
    const { build } = createBuilder()

    const snapshot = await build()

    expect(snapshot).toMatchObject({
      vmHealth: expect.any(Object),
      deploy: expect.any(Object),
      analysis: expect.any(Object),
      pending: expect.any(Object),
      heartbeat: expect.any(Object),
    })
    expect(Object.keys(snapshot)).toEqual(
      expect.arrayContaining(['vmHealth', 'deploy', 'analysis', 'pending', 'heartbeat'])
    )
    expect(snapshot.vmHealth.hosts).toHaveLength(2)
    expect(snapshot.deploy.behindBy).toBe(3)
    expect(snapshot.analysis.runs.map((run) => run.id)).toEqual([
      'deep-scan',
      'collect-target-prices',
      'collect-chips',
      'compute-valuations',
      'collect-daily-events',
      'morning-note',
      'daily-snapshot',
    ])
  })

  it('returns enriched vm/deploy/analysis payload details', async () => {
    const { build } = createBuilder()

    const snapshot = await build()
    const jcvDev = snapshot.vmHealth.hosts.find((host) => host.id === 'jcv-dev')

    expect(jcvDev).toMatchObject({
      uptimeSeconds: 3_600,
      responseTimeMs: expect.any(Number),
      bridgeRestartAt: '2026-05-27T23:00:00.000Z',
      pm2: {
        bridge: {
          uptimeSeconds: 3_700,
          memoryMB: 128,
          restarts: 2,
          lastRestartAt: '2026-05-27T23:00:00.000Z',
        },
      },
    })
    expect(jcvDev.services.map((service) => service.id)).toEqual([
      'bridge',
      'jcv-api',
      'jcv-deploy-webhook',
    ])
    expect(jcvDev.services.find((service) => service.id === 'jcv-api')).toMatchObject({
      httpStatus: 200,
      responseTimeMs: expect.any(Number),
    })
    expect(snapshot.deploy).toMatchObject({
      localHead: LOCAL_HEAD,
      mainHead: MAIN_HEAD,
      mainCommit: {
        subject: 'Enrich dashboard deploy card',
        author: 'Codex',
      },
      localCommit: {
        subject: 'Local VM deploy',
        author: 'Qwen',
      },
      behindCommits: expect.arrayContaining([
        expect.objectContaining({ subject: 'Deploy ops snapshot enrich' }),
      ]),
      lastWebhookDelivery: expect.objectContaining({
        outcome: 'succeeded',
        durationMs: 120_000,
      }),
    })
    expect(snapshot.analysis.runs.find((run) => run.id === 'collect-target-prices')).toMatchObject({
      runStatus: 'success',
      nextDueAt: expect.any(String),
      _freshness_threshold_hours: { degraded: 12, critical: 24 },
    })
  })

  it('treats a 404 pm2-stats endpoint as not-deployed info', async () => {
    const baseFetch = createFetchImpl()
    const fetchImpl = vi.fn(async (url, options) => {
      const value = String(url)
      if (
        value.includes('35.236.155.62.sslip.io') &&
        value.includes('/agent-bridge/api/pm2-stats')
      ) {
        return jsonResponse({ error: 'not found' }, { ok: false, status: 404 })
      }
      return baseFetch(url, options)
    })
    const { build } = createBuilder({ fetchImpl })

    const snapshot = await build()
    const bigstock = snapshot.vmHealth.hosts.find((host) => host.id === 'bigstock')

    expect(bigstock).toMatchObject({
      status: 'healthy',
      icon: '✅',
      pm2: {
        status: 'not-deployed',
        icon: '⏸',
        bridge: null,
        error: null,
        message: 'pm2-stats not yet deployed',
      },
    })
    expect(snapshot.vmHealth.status).toBe('healthy')
    expect(bigstock.services.map((service) => service.id)).toEqual(['bridge', 'jcv-api'])
  })

  it('uses git ls-remote main fallback when GITHUB_TOKEN is missing', async () => {
    const execFileImpl = createExecFileImpl()
    const { build, fetchImpl } = createBuilder({
      githubToken: '',
      execFileImpl,
      spawnImpl: createSpawnImpl({ localHead: MAIN_HEAD, revListCount: '0' }),
    })

    const snapshot = await build()

    expect(snapshot.deploy).toMatchObject({
      githubError: null,
      githubHint: null,
      githubAuthMode: 'git-ls-remote',
      githubNote: 'git ls-remote (no API access)',
      mainHead: MAIN_HEAD,
      mainCommit: {
        sha: MAIN_HEAD,
        authMode: 'git-ls-remote',
        source: 'local git',
        message: null,
        date: null,
        author: null,
      },
      mainEqualsJcvDev: true,
      behindBy: 0,
      commitsBehind: 0,
    })
    expect(execFileImpl).toHaveBeenCalledWith(
      'git',
      ['ls-remote', 'origin', 'refs/heads/main'],
      expect.objectContaining({ cwd: '/repo' }),
      expect.any(Function)
    )
    expect(fetchImpl.mock.calls.some(([url]) => String(url).includes('api.github.com'))).toBe(false)
    expect(fetchImpl.mock.calls.some(([url]) => String(url).includes('/compare/'))).toBe(false)
  })

  it('uses git ls-remote main fallback when GitHub fetch rejects', async () => {
    const baseFetch = createFetchImpl()
    const fetchImpl = vi.fn(async (url, options) => {
      if (String(url).includes('api.github.com')) {
        throw new Error('GitHub API failed')
      }
      return baseFetch(url, options)
    })
    const execFileImpl = createExecFileImpl()
    const { build } = createBuilder({
      fetchImpl,
      execFileImpl,
      spawnImpl: createSpawnImpl({ localHead: MAIN_HEAD, revListCount: '0' }),
    })

    const snapshot = await build()

    expect(snapshot.deploy).toMatchObject({
      githubError: null,
      githubHint: null,
      githubAuthMode: 'git-ls-remote',
      githubNote: 'git ls-remote (no API access)',
      mainHead: MAIN_HEAD,
      mainEqualsJcvDev: true,
      behindBy: 0,
    })
  })

  it('enriches main commit with subject/author/date from local git show after ls-remote', async () => {
    const execFileImpl = createExecFileImpl({
      showResult: {
        subject: 'Merge pull request #261 from qw2811569/feat/d-enrich-fixes-2',
        author: 'chenkuichen',
        committedAt: '2026-05-28T15:00:00Z',
      },
    })
    const { build } = createBuilder({
      githubToken: '',
      execFileImpl,
      spawnImpl: createSpawnImpl({ localHead: MAIN_HEAD, revListCount: '0' }),
    })

    const snapshot = await build()

    expect(snapshot.deploy.mainCommit).toMatchObject({
      sha: MAIN_HEAD,
      authMode: 'git-ls-remote',
      source: 'local git',
      message: 'Merge pull request #261 from qw2811569/feat/d-enrich-fixes-2',
      author: 'chenkuichen',
      date: '2026-05-28T15:00:00Z',
    })
  })

  it('asks for GITHUB_TOKEN only after git ls-remote fallback fails without API access', async () => {
    const execFileImpl = createExecFileImpl({ fail: true })
    const { build } = createBuilder({ githubToken: '', execFileImpl })

    const snapshot = await build()

    expect(snapshot.deploy).toMatchObject({
      githubError: 'set GITHUB_TOKEN to enable diff',
      githubHint: 'set GITHUB_TOKEN to enable diff',
      mainHead: null,
      behindBy: null,
    })
  })

  it('marks missing deep-scan output as not-configured without degrading analysis', async () => {
    const readFileImpl = vi.fn(async () => {
      const error = new Error('missing latest.json')
      error.code = 'ENOENT'
      throw error
    })
    const { build } = createBuilder({ readFileImpl })

    const snapshot = await build()
    const deepScan = snapshot.analysis.runs.find((run) => run.id === 'deep-scan')

    expect(deepScan).toMatchObject({
      status: 'not-configured',
      icon: '⏸',
      runStatus: 'not-configured',
      freshness: 'not-configured',
      note: 'no .tmp/deep-scan/latest.json found',
    })
    expect(snapshot.analysis.status).toBe('healthy')
  })

  it('keeps configured deep-scan partial output as degraded', async () => {
    const readFileImpl = vi.fn(async () =>
      JSON.stringify({
        generatedAt: '2026-05-28T00:00:00.000Z',
        summary: { blocksDeploy: false, p0Count: 0, p1Count: 1, p2Count: 0 },
      })
    )
    const { build } = createBuilder({ readFileImpl })

    const snapshot = await build()
    const deepScan = snapshot.analysis.runs.find((run) => run.id === 'deep-scan')

    expect(deepScan).toMatchObject({
      status: 'degraded',
      runStatus: 'partial',
      freshness: 'fresh',
    })
    expect(snapshot.analysis.status).toBe('degraded')
  })

  it('keeps scheduled daily success healthy before the next due time plus grace', async () => {
    const { build } = createBuilder({
      nowMs: Date.parse('2026-05-28T14:00:00.000Z'),
      readLastSuccessImpl: vi.fn(async (scope) => ({
        job: scope,
        lastSuccessAt:
          scope === 'compute-valuations'
            ? '2026-05-27T22:00:00.000Z'
            : '2026-05-28T00:40:00.000Z',
        lastAttemptStatus: 'success',
      })),
    })

    const snapshot = await build()
    const valuationRun = snapshot.analysis.runs.find((run) => run.id === 'compute-valuations')

    expect(valuationRun).toMatchObject({
      status: 'healthy',
      freshness: 'fresh',
      ageHours: 16,
      freshnessDueAt: '2026-05-28T22:00:00.000Z',
      latenessHours: -8,
      _schedule_freshness_window_hours: { grace: 1, critical: 24 },
    })
  })

  it('marks scheduled daily success degraded after a missed due grace window', async () => {
    const { build } = createBuilder({
      nowMs: Date.parse('2026-05-29T04:00:00.000Z'),
      readLastSuccessImpl: vi.fn(async (scope) => ({
        job: scope,
        lastSuccessAt:
          scope === 'compute-valuations'
            ? '2026-05-27T22:00:00.000Z'
            : '2026-05-29T00:40:00.000Z',
        lastAttemptStatus: 'success',
      })),
    })

    const snapshot = await build()
    const valuationRun = snapshot.analysis.runs.find((run) => run.id === 'compute-valuations')

    expect(valuationRun).toMatchObject({
      status: 'degraded',
      freshness: 'degraded',
      ageHours: 30,
      freshnessDueAt: '2026-05-28T22:00:00.000Z',
      latenessHours: 6,
    })
  })

  it('marks scheduled daily success down after the critical missed-due window', async () => {
    const { build } = createBuilder({
      nowMs: Date.parse('2026-05-30T00:00:00.000Z'),
      readLastSuccessImpl: vi.fn(async (scope) => ({
        job: scope,
        lastSuccessAt:
          scope === 'compute-valuations'
            ? '2026-05-27T22:00:00.000Z'
            : '2026-05-30T00:40:00.000Z',
        lastAttemptStatus: 'success',
      })),
    })

    const snapshot = await build()
    const valuationRun = snapshot.analysis.runs.find((run) => run.id === 'compute-valuations')

    expect(valuationRun).toMatchObject({
      status: 'down',
      freshness: 'critical',
      ageHours: 50,
      freshnessDueAt: '2026-05-28T22:00:00.000Z',
      latenessHours: 26,
    })
  })

  it('keeps weekly deep-scan partial output degraded instead of critical before the next weekly due', async () => {
    const readFileImpl = vi.fn(async () =>
      JSON.stringify({
        generatedAt: '2026-05-24T18:30:00.000Z',
        summary: { blocksDeploy: false, p0Count: 0, p1Count: 2, p2Count: 0 },
      })
    )
    const { build } = createBuilder({
      nowMs: Date.parse('2026-05-28T13:30:00.000Z'),
      readFileImpl,
    })

    const snapshot = await build()
    const deepScan = snapshot.analysis.runs.find((run) => run.id === 'deep-scan')

    expect(deepScan).toMatchObject({
      status: 'degraded',
      runStatus: 'partial',
      freshness: 'fresh',
      ageHours: 91,
      freshnessDueAt: '2026-05-31T18:30:00.000Z',
      latenessHours: -77,
      _schedule_freshness_window_hours: { grace: 24, critical: 48 },
    })
  })

  it('marks unsupported last-success scopes as not-tracked instead of unknown errors', async () => {
    const baseReadLastSuccessImpl = createReadLastSuccessImpl()
    const readLastSuccessImpl = vi.fn(async (scope) => {
      if (scope === 'compute-valuations') {
        throw new Error('[last-success-store] unsupported last-success scope: compute-valuations')
      }
      return baseReadLastSuccessImpl(scope)
    })
    const { build } = createBuilder({ readLastSuccessImpl })

    const snapshot = await build()
    const valuationRun = snapshot.analysis.runs.find((run) => run.id === 'compute-valuations')

    expect(valuationRun).toMatchObject({
      status: 'not-tracked',
      icon: '⏸',
      runStatus: 'not-tracked',
      note: 'worker exists but does not write last-success',
    })
    expect(snapshot.analysis.status).toBe('healthy')
  })

  it('tracks collect-daily-events instead of the uninstalled tw-events-worker row', async () => {
    const { build } = createBuilder()

    const snapshot = await build()
    const ids = snapshot.analysis.runs.map((run) => run.id)
    const dailyEvents = snapshot.analysis.runs.find((run) => run.id === 'collect-daily-events')

    expect(ids).toContain('collect-daily-events')
    expect(ids).not.toContain('tw-events-worker')
    expect(dailyEvents).toMatchObject({
      label: '每日事件 / collect-daily-events',
      key: 'last-success-collect-daily-events.json',
      scheduleLabel: 'Mon-Fri 08:00 UTC',
    })
  })

  it('labels empty webhook memory as no record since webhook restart', async () => {
    const baseFetch = createFetchImpl()
    const fetchImpl = vi.fn(async (url, options) => {
      if (String(url).includes('127.0.0.1:3010/healthz')) {
        return jsonResponse({
          ok: true,
          activeDeployment: null,
          recentDeployments: [],
        })
      }
      return baseFetch(url, options)
    })
    const { build } = createBuilder({ fetchImpl })

    const snapshot = await build()

    expect(snapshot.deploy).toMatchObject({
      webhookStatus: 'idle',
      lastWebhookDeployAt: null,
      lastWebhookDelivery: null,
      webhookEmptyState: 'no-record-since-restart',
      webhookNote: 'webhook no record since restart',
    })
  })

  it('uses allSettled so one card failure does not block the others', async () => {
    const { build } = createBuilder({
      pendingDecisionsProvider: vi.fn(async () => {
        throw new Error('pending jsonl unavailable')
      }),
    })

    const snapshot = await build()

    expect(snapshot.pending).toMatchObject({
      status: 'down',
      error: 'pending jsonl unavailable',
    })
    expect(snapshot.vmHealth.hosts).toHaveLength(2)
    expect(snapshot.deploy.localHead).toBe(LOCAL_HEAD)
    expect(snapshot.analysis.runs.find((run) => run.id === 'morning-note')?.status).toBe('healthy')
    expect(snapshot.heartbeat.agents).toHaveLength(3)
  })

  it('separates heartbeat not-configured agents from stale agents', async () => {
    const nowMs = Date.parse('2026-05-28T02:00:00.000Z')
    const { build } = createBuilder({
      localActivityProvider: vi.fn(() => [
        {
          agent: 'Claude-Code',
          status: 'idle',
          message: 'waiting',
          timestamp: nowMs - 5 * 60 * 60 * 1000,
          host: 'mac',
        },
        {
          agent: 'Codex CLI',
          status: 'working',
          message: 'running tests',
          timestamp: nowMs - 15 * 60 * 1000,
          host: 'vm',
        },
      ]),
    })

    const snapshot = await build()
    const byId = Object.fromEntries(snapshot.heartbeat.agents.map((agent) => [agent.id, agent]))

    expect(snapshot.heartbeat.status).toBe('degraded')
    expect(byId.claude).toMatchObject({
      status: 'stale',
      icon: '⚠️',
      stale: true,
      lastActivityAt: '2026-05-27T21:00:00.000Z',
      staleSinceAt: '2026-05-28T01:00:00.000Z',
      message: 'waiting',
    })
    expect(byId.codex).toMatchObject({
      status: 'active',
      icon: '✅',
      stale: false,
      lastActivityAt: '2026-05-28T01:45:00.000Z',
      message: 'running tests',
    })
    expect(byId.qwen).toMatchObject({
      status: 'not-configured',
      icon: '⏸',
      stale: false,
      lastActivityAt: null,
      message: 'hooks not installed yet · see .claude/HOOKS-INSTALL.md',
    })
  })

  it('uses a gray not-configured aggregate when no heartbeat hooks are installed', async () => {
    const { build } = createBuilder({
      localActivityProvider: vi.fn(() => []),
    })

    const snapshot = await build()

    expect(snapshot.heartbeat).toMatchObject({
      status: 'not-configured',
      icon: '⏸',
    })
    expect(snapshot.heartbeat.agents.every((agent) => agent.status === 'not-configured')).toBe(true)
  })

  it('caches the full snapshot for 60 seconds', async () => {
    const tools = createBuilder()

    await tools.build()
    await tools.build()

    expect(tools.fetchImpl).toHaveBeenCalledTimes(9)
    expect(tools.spawnImpl).toHaveBeenCalledTimes(1)
    expect(tools.readLastSuccessImpl).toHaveBeenCalledTimes(6)
    expect(tools.readFileImpl).toHaveBeenCalledTimes(1)

    tools.advance(59_000)
    await tools.build()

    expect(tools.fetchImpl).toHaveBeenCalledTimes(9)
    expect(tools.spawnImpl).toHaveBeenCalledTimes(1)
    expect(tools.readLastSuccessImpl).toHaveBeenCalledTimes(6)
    expect(tools.readFileImpl).toHaveBeenCalledTimes(1)

    tools.advance(1_001)
    await tools.build()

    expect(tools.fetchImpl).toHaveBeenCalledTimes(18)
    expect(tools.spawnImpl).toHaveBeenCalledTimes(2)
    expect(tools.readLastSuccessImpl).toHaveBeenCalledTimes(12)
    expect(tools.readFileImpl).toHaveBeenCalledTimes(2)
  })
})
