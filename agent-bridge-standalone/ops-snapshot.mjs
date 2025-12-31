import { execFile, spawnSync } from 'node:child_process'
import fsPromises from 'node:fs/promises'
import path from 'node:path'
import {
  getLastSuccessScopeDescriptor,
  readLastSuccess,
} from '../api/_lib/last-success-store.js'
import { buildSilentDropLogSummary } from '../api/_lib/silent-drop-log-summary.js'

export const OPS_SNAPSHOT_CACHE_TTL_MS = 60_000
const FETCH_TIMEOUT_MS = 5_000
const WEBHOOK_HEALTH_URL = 'http://127.0.0.1:3010/healthz'
const DEFAULT_LOCAL_ACTIVITY_TTL_MS = 4 * 60 * 60 * 1000
const DEFAULT_FRESHNESS_THRESHOLDS = Object.freeze({ degraded: 12, critical: 24 })
// Schedule freshness windows assume systemd timer cadences defined in deploy/systemd/*.timer.
// Update when adding/removing timers or changing OnCalendar cadence.
const DEFAULT_SCHEDULE_FRESHNESS_WINDOWS_HOURS = Object.freeze({ grace: 1, critical: 24 })
const WEEKLY_SCHEDULE_FRESHNESS_WINDOWS_HOURS = Object.freeze({ grace: 24, critical: 48 })
const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000

const STATUS_ICON = Object.freeze({
  healthy: '✅',
  degraded: '⚠️',
  down: '❌',
  active: '✅',
  stale: '⚠️',
  'not-configured': '⏸',
  'not-deployed': '⏸',
  'not-tracked': '⏸',
  info: '⏸',
})

const INFO_STATUSES = new Set(['not-configured', 'not-deployed', 'not-tracked', 'info'])
const GITHUB_TOKEN_HINT = 'set GITHUB_TOKEN to enable diff'
const GITHUB_ANONYMOUS_NOTE = 'anonymous · GITHUB_TOKEN can extend rate-limit'
const HEARTBEAT_NOT_CONFIGURED_MESSAGE =
  'hooks not installed yet · see .claude/HOOKS-INSTALL.md'

const VM_HEALTH_TARGETS = Object.freeze([
  {
    id: 'jcv-dev',
    label: 'jcv-dev',
    bridgeUrl: 'http://34.80.207.76/agent-bridge/api/health',
    pm2StatsUrl: 'http://34.80.207.76/agent-bridge/api/pm2-stats',
    apiHealthUrl: 'http://34.80.207.76/healthz',
  },
  {
    id: 'bigstock',
    label: 'bigstock',
    bridgeUrl: 'https://35.236.155.62.sslip.io/agent-bridge/api/health',
    pm2StatsUrl: 'https://35.236.155.62.sslip.io/agent-bridge/api/pm2-stats',
    apiHealthUrl: 'https://35.236.155.62.sslip.io/healthz',
  },
])

const ANALYSIS_RUN_TARGETS = Object.freeze([
  {
    id: 'deep-scan',
    label: 'deep-scan',
    source: 'file',
    relativePath: path.join('.tmp', 'deep-scan', 'latest.json'),
    schedule: Object.freeze({
      cadence: 'weekly',
      weekdays: [1],
      hour: 2,
      minute: 30,
      timeZone: 'Asia/Taipei',
      label: 'Mon 02:30 TPE',
    }),
    _freshness_threshold_hours: DEFAULT_FRESHNESS_THRESHOLDS,
  },
  {
    id: 'collect-target-prices',
    label: 'target-prices cron',
    scope: 'collect-target-prices',
    schedule: Object.freeze({
      cadence: 'weekday',
      weekdays: [1, 2, 3, 4, 5],
      hour: 9,
      minute: 30,
      timeZone: 'UTC',
      label: 'Mon-Fri 09:30 UTC',
    }),
    _freshness_threshold_hours: DEFAULT_FRESHNESS_THRESHOLDS,
  },
  {
    id: 'collect-chips',
    label: 'chips snapshot cron',
    scope: 'collect-chips',
    schedule: Object.freeze({
      cadence: 'weekday',
      weekdays: [1, 2, 3, 4, 5],
      hour: 14,
      minute: 0,
      timeZone: 'UTC',
      label: 'Mon-Fri 14:00 UTC',
    }),
    _freshness_threshold_hours: DEFAULT_FRESHNESS_THRESHOLDS,
  },
  {
    id: 'compute-valuations',
    label: 'valuation-compute cron',
    scope: 'compute-valuations',
    schedule: Object.freeze({
      cadence: 'daily',
      hour: 22,
      minute: 0,
      timeZone: 'UTC',
      label: 'Daily 22:00 UTC',
    }),
    _freshness_threshold_hours: DEFAULT_FRESHNESS_THRESHOLDS,
  },
  {
    id: 'collect-daily-events',
    label: '每日事件 / collect-daily-events',
    scope: 'collect-daily-events',
    schedule: Object.freeze({
      cadence: 'weekday',
      weekdays: [1, 2, 3, 4, 5],
      hour: 8,
      minute: 0,
      timeZone: 'UTC',
      label: 'Mon-Fri 08:00 UTC',
    }),
    _freshness_threshold_hours: DEFAULT_FRESHNESS_THRESHOLDS,
  },
  {
    id: 'morning-note',
    label: 'morning-note',
    scope: 'morning-note',
    schedule: Object.freeze({
      cadence: 'weekday',
      weekdays: [1, 2, 3, 4, 5],
      hour: 8,
      minute: 30,
      timeZone: 'Asia/Taipei',
      label: 'Mon-Fri 08:30 TPE',
    }),
    _freshness_threshold_hours: DEFAULT_FRESHNESS_THRESHOLDS,
  },
  {
    id: 'daily-snapshot',
    label: 'daily-snapshot',
    scope: 'daily-snapshot',
    schedule: Object.freeze({
      cadence: 'daily',
      hour: 3,
      minute: 0,
      timeZone: 'Asia/Taipei',
      label: 'Daily 03:00 TPE',
    }),
    _freshness_threshold_hours: DEFAULT_FRESHNESS_THRESHOLDS,
  },
])

const HEARTBEAT_AGENTS = Object.freeze([
  { id: 'claude', label: 'Claude', patterns: [/claude/i, /anthropic/i] },
  { id: 'codex', label: 'Codex', patterns: [/codex/i, /openai/i] },
  { id: 'qwen', label: 'Qwen', patterns: [/qwen/i, /tongyi/i] },
])

function nowIso(nowMs) {
  return new Date(nowMs).toISOString()
}

function iconFor(status) {
  return STATUS_ICON[status] || STATUS_ICON.degraded
}

function isInfoStatus(status) {
  return INFO_STATUSES.has(String(status || '').trim())
}

function normalizeError(error) {
  return error?.message || String(error || 'unknown error')
}

function isPromiseSettledRejected(result) {
  return result?.status === 'rejected'
}

function buildCardFailure(error, nowMs) {
  return {
    status: 'down',
    icon: STATUS_ICON.down,
    error: normalizeError(error),
    updatedAt: nowIso(nowMs),
  }
}

function resolveOverallStatus(
  items,
  { emptyStatus = 'down', allInfoStatus = 'not-configured' } = {}
) {
  if (!items.length) return emptyStatus
  const accountableItems = items.filter((item) => !isInfoStatus(item?.status))
  if (!accountableItems.length) return allInfoStatus
  if (accountableItems.some((item) => item?.status === 'down')) return 'down'
  if (accountableItems.some((item) => item?.status === 'degraded' || item?.status === 'stale')) {
    return 'degraded'
  }
  return 'healthy'
}

function makeFetchTimeoutSignal(timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  return { signal: controller.signal, clear: () => clearTimeout(timer) }
}

async function fetchJsonWithTimeout(
  fetchImpl,
  url,
  { timeoutMs = FETCH_TIMEOUT_MS, headers = {} } = {}
) {
  if (typeof fetchImpl !== 'function') throw new Error('fetch is unavailable')
  const timeout = makeFetchTimeoutSignal(timeoutMs)
  const startedAtMs = Date.now()
  try {
    const response = await fetchImpl(url, {
      signal: timeout.signal,
      cache: 'no-store',
      headers: { accept: 'application/json', ...headers },
    })
    let body = null
    try {
      body = typeof response?.json === 'function' ? await response.json() : null
    } catch {
      body = null
    }
    return { response, body, durationMs: Math.max(0, Date.now() - startedAtMs) }
  } finally {
    timeout.clear()
  }
}

function normalizeSpawnOutput(output) {
  if (Buffer.isBuffer(output)) return output.toString('utf8')
  return String(output || '')
}

function runGit(spawnImpl, args, { cwd, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  const result = spawnImpl('git', args, {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 1024 * 1024,
  })
  if (result?.error) throw result.error
  if (result?.status !== 0) {
    throw new Error(normalizeSpawnOutput(result?.stderr) || `git ${args.join(' ')} failed`)
  }
  return normalizeSpawnOutput(result?.stdout).trim()
}

function shortSha(value) {
  const text = String(value || '').trim()
  return text ? text.slice(0, 7) : ''
}

function parseCommitLine(value) {
  const [sha = '', subject = '', author = '', committedAt = ''] = String(value || '').split('\x01')
  return {
    sha,
    shortSha: shortSha(sha),
    subject,
    author,
    committedAt,
  }
}

function readGitCommit(spawnImpl, { cwd, ref = 'HEAD' }) {
  const output = runGit(spawnImpl, ['show', '-s', '--format=%H%x01%s%x01%an%x01%cI', ref], {
    cwd,
  })
  return parseCommitLine(output)
}

function execGit(execFileImpl, args, { cwd }) {
  return new Promise((resolve, reject) => {
    execFileImpl('git', args, {
      cwd,
      encoding: 'utf8',
      timeout: FETCH_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    }, (error, stdoutValue, stderrValue) => {
      if (error) {
        reject(error)
        return
      }
      resolve({ stdout: stdoutValue, stderr: stderrValue })
    })
  })
}

async function readGitRemoteMainHead(execFileImpl, { cwd, githubRepo, nowMs }) {
  const { stdout } = await execGit(execFileImpl, ['ls-remote', 'origin', 'refs/heads/main'], { cwd })
  const sha = String(stdout || '').trim().split(/\s+/)[0] || ''
  if (!/^[a-f0-9]{40}$/i.test(sha)) {
    throw new Error('git ls-remote main HEAD unavailable')
  }
  let subject = ''
  let author = ''
  let committedAt = ''
  try {
    const { stdout: showOut } = await execGit(
      execFileImpl,
      ['show', '-s', '--format=%s%x01%an%x01%cI', sha],
      { cwd },
    )
    const parts = String(showOut || '').trim().split('\x01')
    subject = parts[0] || ''
    author = parts[1] || ''
    committedAt = parts[2] || ''
  } catch {
    // SHA not in local object store yet — leave fields empty
  }
  return {
    sha,
    shortSha: shortSha(sha),
    subject,
    message: subject || null,
    date: committedAt || null,
    author: author || null,
    committedAt: committedAt || null,
    fetchedAt: nowIso(nowMs),
    repo: githubRepo || null,
    authMode: 'git-ls-remote',
    source: 'local git',
  }
}

function normalizeRepoSlug(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  const sshMatch = raw.match(/^git@github\.com:([^/]+\/[^/]+?)(?:\.git)?$/)
  if (sshMatch) return sshMatch[1].replace(/\.git$/i, '')
  const httpsMatch = raw.match(/^https:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?$/)
  if (httpsMatch) return httpsMatch[1].replace(/\.git$/i, '')
  return raw.includes('/') && !raw.includes(' ') ? raw.replace(/\.git$/i, '') : ''
}

function resolveGitHubRepo(spawnImpl, { cwd, explicitRepo }) {
  const explicit = normalizeRepoSlug(explicitRepo || process.env.GITHUB_REPOSITORY)
  if (explicit) return explicit
  try {
    return normalizeRepoSlug(runGit(spawnImpl, ['remote', 'get-url', 'origin'], { cwd }))
  } catch {
    return ''
  }
}

function normalizeNumber(value, fallback = null) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

function normalizeServiceHealthPayload(service, { fallbackId, fallbackLabel, fallbackUrl } = {}) {
  const id = service?.id || fallbackId || 'service'
  const ok = service?.ok === true
  const status = service?.status || (ok ? 'healthy' : service?.ok === false ? 'down' : 'degraded')
  return {
    id,
    label: service?.label || fallbackLabel || id,
    url: service?.url || fallbackUrl || null,
    status,
    icon: iconFor(status),
    ok: service?.ok === null || service?.ok === undefined ? null : ok,
    httpStatus: normalizeNumber(service?.httpStatus),
    responseTimeMs: normalizeNumber(service?.responseTimeMs),
    uptimeSeconds: normalizeNumber(service?.uptimeSeconds),
    checkedAt: service?.checkedAt || null,
    error: service?.error || null,
  }
}

async function readHttpServiceHealth(service, { fetchImpl, nowMs }) {
  const { response, body, durationMs } = await fetchJsonWithTimeout(fetchImpl, service.url)
  const uptimeSeconds = Number(body?.uptime)
  const endpointOk = Boolean(response?.ok) && body?.ok !== false
  const status = !endpointOk
    ? 'down'
    : Number.isFinite(uptimeSeconds) && uptimeSeconds < 30
      ? 'degraded'
      : 'healthy'
  return {
    id: service.id,
    label: service.label,
    url: service.url,
    status,
    icon: iconFor(status),
    ok: endpointOk,
    httpStatus: Number(response?.status) || null,
    responseTimeMs: durationMs,
    uptimeSeconds: Number.isFinite(uptimeSeconds) ? uptimeSeconds : null,
    checkedAt: nowIso(nowMs),
  }
}

function buildFailedServiceHealth(service, error, nowMs) {
  return {
    id: service.id,
    label: service.label,
    url: service.url,
    status: 'down',
    icon: STATUS_ICON.down,
    ok: false,
    httpStatus: null,
    responseTimeMs: null,
    uptimeSeconds: null,
    checkedAt: nowIso(nowMs),
    error: normalizeError(error),
  }
}

function findPm2Process(processes, names) {
  const wanted = new Set(names.map((name) => String(name).toLowerCase()))
  return processes.find((item) => wanted.has(String(item?.name || '').toLowerCase())) || null
}

function normalizePm2Process(process) {
  if (!process) return null
  return {
    name: process.name || null,
    status: process.status || null,
    uptimeSeconds: normalizeNumber(process.uptimeSeconds),
    memoryMB: normalizeNumber(process.memoryMB),
    restarts: normalizeNumber(process.restarts, 0),
    lastRestartAt: process.lastRestartAt || null,
  }
}

async function readVmPm2Stats(target, { fetchImpl }) {
  const { response, body } = await fetchJsonWithTimeout(fetchImpl, target.pm2StatsUrl)
  if (response?.status === 404) {
    return {
      ok: null,
      status: 'not-deployed',
      message: 'pm2-stats not yet deployed',
      processes: [],
      serviceHealth: [],
    }
  }
  if (!response?.ok) {
    throw new Error(`pm2 stats unavailable (${response?.status || 'unknown'})`)
  }
  return {
    status: body?.pm2Error ? 'degraded' : 'healthy',
    ...(body || {}),
  }
}

async function readVmHealthTarget(target, { fetchImpl, nowMs }) {
  const services = [
    { id: 'bridge', label: 'bridge', url: target.bridgeUrl },
    { id: 'jcv-api', label: 'jcv-api', url: target.apiHealthUrl },
  ]
  const serviceSettled = await Promise.allSettled(
    services.map((service) => readHttpServiceHealth(service, { fetchImpl, nowMs }))
  )
  const serviceHealth = serviceSettled.map((result, index) =>
    isPromiseSettledRejected(result)
      ? buildFailedServiceHealth(services[index], result.reason, nowMs)
      : result.value
  )

  let pm2Stats = null
  let pm2Error = null
  let pm2Status = 'unknown'
  let pm2Message = null
  try {
    pm2Stats = await readVmPm2Stats(target, { fetchImpl })
    pm2Status = pm2Stats?.status || (pm2Stats?.pm2Error ? 'degraded' : 'healthy')
    if (pm2Stats?.message) pm2Message = String(pm2Stats.message)
    if (pm2Stats?.pm2Error) pm2Error = String(pm2Stats.pm2Error)
  } catch (error) {
    pm2Status = 'degraded'
    pm2Error = normalizeError(error)
  }
  const pm2NotDeployed = pm2Status === 'not-deployed'

  const pm2Processes = Array.isArray(pm2Stats?.processes)
    ? pm2Stats.processes.map(normalizePm2Process).filter(Boolean)
    : []
  const pm2ServiceHealth = Array.isArray(pm2Stats?.serviceHealth)
    ? pm2Stats.serviceHealth.map((service) => normalizeServiceHealthPayload(service))
    : []
  const webhookService =
    pm2ServiceHealth.find((service) => service.id === 'jcv-deploy-webhook') ||
    (pm2Error
      ? {
          id: 'jcv-deploy-webhook',
          label: 'jcv-deploy-webhook',
          url: null,
          status: 'degraded',
          icon: STATUS_ICON.degraded,
          ok: null,
          httpStatus: null,
          responseTimeMs: null,
          uptimeSeconds: null,
          checkedAt: nowIso(nowMs),
          error: pm2Error,
        }
      : null)
  if (webhookService) serviceHealth.push(webhookService)

  const bridgeHealth = serviceHealth.find((service) => service.id === 'bridge') || null
  const bridgePm2 = normalizePm2Process(findPm2Process(pm2Processes, ['agent-bridge', 'bridge']))
  const serviceStatus = resolveOverallStatus(serviceHealth, {
    emptyStatus: 'healthy',
    allInfoStatus: 'healthy',
  })
  const status = serviceStatus === 'down'
    ? 'down'
    : pm2Error ||
        (!pm2NotDeployed && !bridgePm2) ||
        serviceStatus === 'degraded'
      ? 'degraded'
      : 'healthy'

  return {
    id: target.id,
    label: target.label,
    url: target.bridgeUrl,
    bridgeUrl: target.bridgeUrl,
    pm2StatsUrl: target.pm2StatsUrl,
    apiHealthUrl: target.apiHealthUrl,
    status,
    icon: iconFor(status),
    ok: status !== 'down',
    httpStatus: bridgeHealth?.httpStatus || null,
    responseTimeMs: bridgeHealth?.responseTimeMs ?? null,
    uptimeSeconds: bridgeHealth?.uptimeSeconds ?? null,
    bridgeRestartAt: bridgePm2?.lastRestartAt || null,
    pm2: {
      status: pm2Status,
      icon: iconFor(pm2Status),
      bridge: bridgePm2,
      processes: pm2Processes,
      error: pm2Error,
      message: pm2Message,
    },
    services: serviceHealth,
    checkedAt: nowIso(nowMs),
  }
}

async function readVmHealth({ fetchImpl, nowMs }) {
  const settled = await Promise.allSettled(
    VM_HEALTH_TARGETS.map((target) => readVmHealthTarget(target, { fetchImpl, nowMs }))
  )
  const hosts = settled.map((result, index) => {
    if (!isPromiseSettledRejected(result)) return result.value
    const target = VM_HEALTH_TARGETS[index]
    return {
      id: target.id,
      label: target.label,
      url: target.bridgeUrl,
      bridgeUrl: target.bridgeUrl,
      pm2StatsUrl: target.pm2StatsUrl,
      apiHealthUrl: target.apiHealthUrl,
      status: 'down',
      icon: STATUS_ICON.down,
      ok: false,
      httpStatus: null,
      responseTimeMs: null,
      uptimeSeconds: null,
      bridgeRestartAt: null,
      pm2: {
        bridge: null,
        processes: [],
        error: normalizeError(result.reason),
      },
      services: [],
      checkedAt: nowIso(nowMs),
      error: normalizeError(result.reason),
    }
  })
  const status = resolveOverallStatus(hosts)
  return {
    status,
    icon: iconFor(status),
    updatedAt: nowIso(nowMs),
    hosts,
  }
}

async function readGitHubMainHead({ fetchImpl, githubRepo, githubToken, githubCache, nowMs }) {
  if (!githubRepo) throw new Error('GitHub repository unknown')
  const authMode = githubToken ? 'token' : 'anonymous'
  if (
    githubCache.value &&
    githubCache.repo === githubRepo &&
    githubCache.authMode === authMode &&
    nowMs - githubCache.fetchedAtMs < OPS_SNAPSHOT_CACHE_TTL_MS
  ) {
    return githubCache.value
  }

  const headers = {
    'user-agent': 'agent-bridge-ops-snapshot',
  }
  if (githubToken) headers.authorization = `Bearer ${githubToken}`
  const { response, body } = await fetchJsonWithTimeout(
    fetchImpl,
    `https://api.github.com/repos/${githubRepo}/commits/main`,
    { headers }
  )
  if (!response?.ok || !body?.sha) {
    throw new Error(`GitHub main HEAD unavailable (${response?.status || 'unknown'})`)
  }
  const subject = String(body?.commit?.message || '').split('\n')[0] || ''
  const value = {
    sha: String(body.sha),
    shortSha: shortSha(body.sha),
    subject,
    author: body?.commit?.author?.name || body?.author?.login || '',
    committedAt: body?.commit?.author?.date || null,
    fetchedAt: nowIso(nowMs),
    repo: githubRepo,
    authMode,
  }
  githubCache.repo = githubRepo
  githubCache.authMode = authMode
  githubCache.value = value
  githubCache.fetchedAtMs = nowMs
  return value
}

async function readMainHead({
  fetchImpl,
  execFileImpl,
  workspaceRoot,
  githubRepo,
  githubToken,
  githubCache,
  nowMs,
}) {
  const hasGithubToken = Boolean(String(githubToken || '').trim())
  if (!hasGithubToken) {
    try {
      return await readGitRemoteMainHead(execFileImpl, {
        cwd: workspaceRoot,
        githubRepo,
        nowMs,
      })
    } catch {
      throw new Error(GITHUB_TOKEN_HINT)
    }
  }

  try {
    return await readGitHubMainHead({
      fetchImpl,
      githubRepo,
      githubToken,
      githubCache,
      nowMs,
    })
  } catch (error) {
    try {
      return await readGitRemoteMainHead(execFileImpl, {
        cwd: workspaceRoot,
        githubRepo,
        nowMs,
      })
    } catch {
      throw error
    }
  }
}

async function readGitHubCompare({ fetchImpl, githubRepo, githubToken, localHead, nowMs }) {
  if (!githubRepo) throw new Error('GitHub repository unknown')
  if (!githubToken) throw new Error('set GITHUB_TOKEN to enable diff')
  if (!localHead) return { behindBy: null, commits: [], fetchedAt: nowIso(nowMs) }
  const { response, body } = await fetchJsonWithTimeout(
    fetchImpl,
    `https://api.github.com/repos/${githubRepo}/compare/${localHead}...main`,
    {
      headers: {
        'user-agent': 'agent-bridge-ops-snapshot',
        authorization: `Bearer ${githubToken}`,
      },
    }
  )
  if (!response?.ok) {
    throw new Error(`GitHub compare unavailable (${response?.status || 'unknown'})`)
  }
  const commits = Array.isArray(body?.commits)
    ? body.commits.slice(0, 5).map((commit) => ({
        sha: String(commit?.sha || ''),
        shortSha: shortSha(commit?.sha),
        subject: String(commit?.commit?.message || '').split('\n')[0] || '',
        author: commit?.commit?.author?.name || commit?.author?.login || '',
        committedAt: commit?.commit?.author?.date || null,
      }))
    : []
  const behindBy = Number(body?.ahead_by)
  return {
    behindBy: Number.isFinite(behindBy) ? behindBy : commits.length,
    commits,
    status: body?.status || null,
    fetchedAt: nowIso(nowMs),
  }
}

function readBehindCount(spawnImpl, { cwd, localHead, mainHead }) {
  if (!localHead || !mainHead) return null
  if (localHead === mainHead) return 0

  const candidates = [
    [localHead, mainHead],
    ['HEAD', 'origin/main'],
  ]
  for (const [left, right] of candidates) {
    try {
      const value = runGit(spawnImpl, ['rev-list', '--count', `${left}..${right}`], { cwd })
      const count = Number(value)
      if (Number.isFinite(count)) return count
    } catch {}
  }
  return null
}

async function readWebhookHealth(fetchImpl) {
  const { response, body } = await fetchJsonWithTimeout(fetchImpl, WEBHOOK_HEALTH_URL)
  if (!response?.ok) throw new Error(`webhook health unavailable (${response?.status || 'unknown'})`)
  return body || {}
}

function pickLatestWebhookDeploy(webhookPayload) {
  const recent = Array.isArray(webhookPayload?.recentDeployments)
    ? webhookPayload.recentDeployments
    : []
  const latest = webhookPayload?.activeDeployment || recent[0] || null
  if (!latest || typeof latest !== 'object') return null
  const startedMs = Date.parse(latest.startedAt || '')
  const finishedMs = Date.parse(latest.finishedAt || '')
  const durationMs =
    Number.isFinite(startedMs) && Number.isFinite(finishedMs)
      ? Math.max(0, finishedMs - startedMs)
      : normalizeNumber(latest.durationMs)
  return {
    id: latest.id ?? null,
    status: latest.status || 'unknown',
    outcome: latest.outcome || latest.status || 'unknown',
    startedAt: latest.startedAt || null,
    finishedAt: latest.finishedAt || null,
    durationMs,
    commit: latest.commit || null,
    branch: latest.branch || null,
    delivery: latest.delivery || null,
    error: latest.error || null,
  }
}

async function readDeploy({
  fetchImpl,
  execFileImpl,
  spawnImpl,
  workspaceRoot,
  githubRepo,
  githubToken,
  githubCache,
  nowMs,
}) {
  const localCommit = readGitCommit(spawnImpl, { cwd: workspaceRoot, ref: 'HEAD' })
  const localHead = localCommit.sha
  const repo = resolveGitHubRepo(spawnImpl, { cwd: workspaceRoot, explicitRepo: githubRepo })
  const hasGithubToken = Boolean(String(githubToken || '').trim())
  let mainCommit = null
  let compare = null
  let githubError = null
  try {
    mainCommit = await readMainHead({
      fetchImpl,
      execFileImpl,
      workspaceRoot,
      githubRepo: repo,
      githubToken,
      githubCache,
      nowMs,
    })
  } catch (error) {
    githubError = normalizeError(error)
  }
  if (mainCommit) {
    if (localHead === mainCommit.sha) {
      compare = { behindBy: 0, commits: [], status: 'identical', fetchedAt: nowIso(nowMs) }
    } else if (hasGithubToken && mainCommit.authMode !== 'git-ls-remote') {
      try {
        compare = await readGitHubCompare({
          fetchImpl,
          githubRepo: repo,
          githubToken,
          localHead,
          nowMs,
        })
      } catch (error) {
        githubError = normalizeError(error)
      }
    }
  }
  const behindBy = compare
    ? compare.behindBy
    : mainCommit
      ? readBehindCount(spawnImpl, {
          cwd: workspaceRoot,
          localHead,
          mainHead: mainCommit.sha,
        })
      : null

  let webhook = null
  let webhookError = null
  try {
    webhook = await readWebhookHealth(fetchImpl)
  } catch (error) {
    webhookError = normalizeError(error)
  }
  const latestWebhookDeploy = pickLatestWebhookDeploy(webhook)
  const webhookStatus = webhookError
    ? 'unavailable'
    : latestWebhookDeploy?.status || 'idle'
  const webhookEmptyState =
    !webhookError && !latestWebhookDeploy ? 'no-record-since-restart' : null
  const status = githubError || behindBy == null || webhookError
    ? 'degraded'
    : behindBy > 5
      ? 'degraded'
      : 'healthy'

  return {
    status,
    icon: iconFor(status),
    updatedAt: nowIso(nowMs),
    localHead,
    localCommit,
    jcvDevHead: localHead,
    jcvDevCommit: localCommit,
    mainHead: mainCommit?.sha || null,
    mainCommit,
    mainHeadFetchedAt: mainCommit?.fetchedAt || null,
    mainEqualsJcvDev: Boolean(mainCommit?.sha && localHead && mainCommit.sha === localHead),
    githubRepo: repo,
    githubError,
    githubHint: githubError === GITHUB_TOKEN_HINT ? githubError : null,
    githubAuthMode: mainCommit?.authMode || (hasGithubToken ? 'token' : 'anonymous'),
    githubNote:
      mainCommit?.authMode === 'git-ls-remote'
        ? 'git ls-remote (no API access)'
        : mainCommit?.authMode === 'anonymous'
          ? GITHUB_ANONYMOUS_NOTE
          : null,
    behindBy,
    commitsBehind: behindBy,
    behindThreshold: 5,
    behindCommits: compare?.commits || [],
    compareStatus: compare?.status || null,
    webhookStatus,
    lastWebhookDeployAt: latestWebhookDeploy?.finishedAt || latestWebhookDeploy?.startedAt || null,
    lastWebhookDelivery: latestWebhookDeploy,
    latestWebhookDeploy,
    webhookEmptyState,
    webhookNote: webhookEmptyState ? 'webhook no record since restart' : null,
    webhookError,
  }
}

function normalizeMarkerSuccess(marker) {
  if (!marker || typeof marker !== 'object') return false
  if (String(marker.lastAttemptStatus || '').toLowerCase() === 'failed') return false
  if (marker.ok === false) return false
  return Boolean(marker.lastSuccessAt)
}

function normalizeThresholds(target) {
  const thresholds = target?._freshness_threshold_hours || DEFAULT_FRESHNESS_THRESHOLDS
  const degraded = Number(thresholds.degraded ?? thresholds.warning ?? thresholds)
  const critical = Number(thresholds.critical ?? 24)
  return {
    degraded: Number.isFinite(degraded) && degraded > 0 ? degraded : 12,
    critical: Number.isFinite(critical) && critical > 0 ? critical : 24,
  }
}

function normalizeScheduleFreshnessWindows(target) {
  const defaults =
    target?.schedule?.cadence === 'weekly'
      ? WEEKLY_SCHEDULE_FRESHNESS_WINDOWS_HOURS
      : DEFAULT_SCHEDULE_FRESHNESS_WINDOWS_HOURS
  const windows = target?._schedule_freshness_window_hours || defaults
  const grace = Number(windows.grace ?? defaults.grace)
  const critical = Number(windows.critical ?? windows.degraded ?? defaults.critical)
  const normalizedGrace = Number.isFinite(grace) && grace >= 0 ? grace : defaults.grace
  const normalizedCritical =
    Number.isFinite(critical) && critical > normalizedGrace ? critical : defaults.critical
  return {
    grace: normalizedGrace,
    critical: normalizedCritical,
  }
}

function zonedPartsFromMs(ms, timeZone) {
  if (timeZone === 'UTC') {
    const date = new Date(ms)
    return {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      weekday: date.getUTCDay(),
    }
  }
  const shifted = new Date(ms + TAIPEI_OFFSET_MS)
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    weekday: shifted.getUTCDay(),
  }
}

function epochFromZonedDate(parts, timeZone) {
  const utcMs = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, 0)
  return timeZone === 'UTC' ? utcMs : utcMs - TAIPEI_OFFSET_MS
}

function addLocalDays(parts, days) {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days))
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    weekday: date.getUTCDay(),
  }
}

function computeNextDueMsAfter(schedule, afterMs) {
  if (!schedule) return null
  const timeZone = schedule.timeZone || 'UTC'
  const allowedWeekdays = Array.isArray(schedule.weekdays)
    ? new Set(schedule.weekdays)
    : schedule.cadence === 'weekday'
      ? new Set([1, 2, 3, 4, 5])
      : null
  const today = zonedPartsFromMs(afterMs, timeZone)
  for (let dayOffset = 0; dayOffset < 14; dayOffset += 1) {
    const parts = addLocalDays(today, dayOffset)
    if (allowedWeekdays && !allowedWeekdays.has(parts.weekday)) continue
    const candidateMs = epochFromZonedDate(
      { ...parts, hour: schedule.hour || 0, minute: schedule.minute || 0 },
      timeZone
    )
    if (candidateMs > afterMs) return candidateMs
  }
  return null
}

function computeNextDueAt(schedule, nowMs) {
  const dueMs = computeNextDueMsAfter(schedule, nowMs)
  return dueMs == null ? null : nowIso(dueMs)
}

function resolveScheduleFreshness(target, { lastSuccessMs, nowMs }) {
  if (!target?.schedule || !Number.isFinite(lastSuccessMs)) return null
  const dueMs = computeNextDueMsAfter(target.schedule, lastSuccessMs)
  if (!Number.isFinite(dueMs)) return null
  const windows = normalizeScheduleFreshnessWindows(target)
  const latenessHours = (nowMs - dueMs) / 3_600_000
  if (latenessHours < windows.grace) {
    return {
      freshness: 'fresh',
      status: 'healthy',
      dueAt: nowIso(dueMs),
      latenessHours,
      windows,
    }
  }
  if (latenessHours < windows.critical) {
    return {
      freshness: 'degraded',
      status: 'degraded',
      dueAt: nowIso(dueMs),
      latenessHours,
      windows,
    }
  }
  return {
    freshness: 'critical',
    status: 'down',
    dueAt: nowIso(dueMs),
    latenessHours,
    windows,
  }
}

function normalizeRunStatus(marker) {
  const raw = String(marker?.lastAttemptStatus || marker?.status || '').trim().toLowerCase()
  if (raw === 'not-configured') return 'not-configured'
  if (raw === 'not-tracked') return 'not-tracked'
  if (raw === 'failed' || raw === 'fail' || raw === 'error') return 'fail'
  if (raw === 'partial') return 'partial'
  if (raw === 'success' || marker?.ok === true || marker?.lastSuccessAt) return 'success'
  return 'unknown'
}

function buildInactiveAnalysisRun(
  target,
  { status, runStatus = status, nowMs, sourcePath = null, note = null } = {}
) {
  const thresholds = normalizeThresholds(target)
  return {
    id: target.id,
    label: target.label,
    status,
    icon: iconFor(status),
    ok: null,
    runStatus,
    freshness: status,
    ageHours: null,
    lastRunAt: null,
    lastSuccessAt: null,
    lastAttemptAt: null,
    lastAttemptStatus: null,
    nextDueAt: computeNextDueAt(target.schedule, nowMs),
    scheduleLabel: target.schedule?.label || null,
    keyspace: null,
    key: null,
    sourcePath,
    marker: null,
    note,
    _freshness_threshold_hours: thresholds,
  }
}

function isUnsupportedLastSuccessScopeError(error) {
  return /unsupported last-success scope:/i.test(normalizeError(error))
}

function buildAnalysisRun(target, marker, { descriptor = null, nowMs, sourcePath = null } = {}) {
  const thresholds = normalizeThresholds(target)
  const lastSuccessAt = marker?.lastSuccessAt || null
  const lastAttemptAt = marker?.lastAttemptAt || null
  const lastRunAt = lastAttemptAt || lastSuccessAt || marker?.generatedAt || null
  const lastSuccessMs = Date.parse(lastSuccessAt || '')
  const ageHours = Number.isFinite(lastSuccessMs) ? (nowMs - lastSuccessMs) / 3_600_000 : null
  const runStatus = normalizeRunStatus(marker)
  const scheduleFreshness = resolveScheduleFreshness(target, { lastSuccessMs, nowMs })
  let status = 'healthy'
  if (!marker) status = 'degraded'
  if (ageHours == null) {
    status = status === 'healthy' ? 'degraded' : status
  } else if (scheduleFreshness) {
    if (scheduleFreshness.status === 'down') status = 'down'
    else if (scheduleFreshness.status === 'degraded' && status === 'healthy') status = 'degraded'
  } else if (ageHours > thresholds.critical) {
    status = 'down'
  } else if (ageHours > thresholds.degraded && status === 'healthy') {
    status = 'degraded'
  }
  if (runStatus === 'partial' && status === 'healthy') status = 'degraded'
  if (runStatus === 'fail') status = 'down'
  const fixedFreshness =
    ageHours == null
      ? 'unknown'
      : ageHours > thresholds.critical
        ? 'critical'
        : ageHours > thresholds.degraded
          ? 'degraded'
          : 'fresh'

  return {
    id: target.id,
    label: target.label,
    status,
    icon: iconFor(status),
    ok: status === 'healthy',
    runStatus,
    freshness: scheduleFreshness?.freshness || fixedFreshness,
    ageHours: ageHours == null ? null : Math.round(ageHours * 10) / 10,
    freshnessDueAt: scheduleFreshness?.dueAt || null,
    latenessHours:
      scheduleFreshness?.latenessHours == null
        ? null
        : Math.round(scheduleFreshness.latenessHours * 10) / 10,
    lastRunAt,
    lastSuccessAt,
    lastAttemptAt,
    lastAttemptStatus: marker?.lastAttemptStatus || null,
    nextDueAt: computeNextDueAt(target.schedule, nowMs),
    scheduleLabel: target.schedule?.label || null,
    keyspace: descriptor?.keyspace || null,
    key: descriptor?.key || null,
    sourcePath,
    marker: marker || null,
    _freshness_threshold_hours: thresholds,
    _schedule_freshness_window_hours: scheduleFreshness?.windows || null,
  }
}

async function readDeepScanRun(target, { readFileImpl, workspaceRoot, nowMs }) {
  const sourcePath = path.join(workspaceRoot, target.relativePath)
  try {
    const raw = await readFileImpl(sourcePath, 'utf-8')
    const report = JSON.parse(raw)
    const generatedAt = report?.generatedAt || null
    const p0Count = Number(report?.summary?.p0Count || 0)
    const p1Count = Number(report?.summary?.p1Count || 0)
    const p2Count = Number(report?.summary?.p2Count || 0)
    const runStatus = p0Count > 0 || report?.summary?.blocksDeploy === true
      ? 'failed'
      : p1Count > 0 || p2Count > 0
        ? 'partial'
        : 'success'
    return buildAnalysisRun(
      target,
      {
        job: target.id,
        lastSuccessAt: generatedAt,
        lastAttemptAt: generatedAt,
        lastAttemptStatus: runStatus,
        generatedAt,
        summary: report?.summary || null,
      },
      { nowMs, sourcePath }
    )
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    return buildInactiveAnalysisRun(target, {
      status: 'not-configured',
      nowMs,
      sourcePath,
      note: 'no .tmp/deep-scan/latest.json found',
    })
  }
}

async function readAnalysisRun(target, { readLastSuccessImpl, readFileImpl, workspaceRoot, nowMs }) {
  if (target.source === 'file') {
    return readDeepScanRun(target, { readFileImpl, workspaceRoot, nowMs })
  }

  let descriptor = null
  try {
    descriptor = getLastSuccessScopeDescriptor(target.scope, null)
  } catch (error) {
    if (!isUnsupportedLastSuccessScopeError(error)) throw error
    return buildInactiveAnalysisRun(target, {
      status: 'not-tracked',
      nowMs,
      note: 'worker exists but does not write last-success',
    })
  }

  let marker = null
  try {
    marker = await readLastSuccessImpl(target.scope, null)
  } catch (error) {
    if (!isUnsupportedLastSuccessScopeError(error)) throw error
    return buildInactiveAnalysisRun(target, {
      status: 'not-tracked',
      nowMs,
      note: 'worker exists but does not write last-success',
    })
  }
  const run = buildAnalysisRun(target, marker, { descriptor, nowMs })
  return {
    ...run,
    ok: normalizeMarkerSuccess(marker) && run.status === 'healthy',
  }
}

async function readAnalysis({ readLastSuccessImpl, readFileImpl, workspaceRoot, nowMs }) {
  const settled = await Promise.allSettled(
    ANALYSIS_RUN_TARGETS.map((target) =>
      readAnalysisRun(target, { readLastSuccessImpl, readFileImpl, workspaceRoot, nowMs })
    )
  )
  const runs = settled.map((result, index) => {
    if (!isPromiseSettledRejected(result)) return result.value
    const target = ANALYSIS_RUN_TARGETS[index]
    return {
      id: target.id,
      label: target.label,
      status: 'down',
      icon: STATUS_ICON.down,
      ok: false,
      runStatus: 'fail',
      freshness: 'unknown',
      ageHours: null,
      lastRunAt: null,
      lastSuccessAt: null,
      lastAttemptAt: null,
      lastAttemptStatus: null,
      nextDueAt: computeNextDueAt(target.schedule, nowMs),
      scheduleLabel: target.schedule?.label || null,
      keyspace: null,
      key: null,
      sourcePath: target.relativePath ? path.join(workspaceRoot, target.relativePath) : null,
      _freshness_threshold_hours: normalizeThresholds(target),
      error: normalizeError(result.reason),
    }
  })
  const status = resolveOverallStatus(runs)
  return {
    status,
    icon: iconFor(status),
    updatedAt: nowIso(nowMs),
    runs,
  }
}

function oldestDecisionTimestamp(decisions) {
  let oldest = null
  for (const decision of decisions) {
    const timestamp = Date.parse(decision?.createdAt || '')
    if (!Number.isFinite(timestamp)) continue
    if (oldest == null || timestamp < oldest) oldest = timestamp
  }
  return oldest
}

function newestDecisionTimestamp(decision) {
  const answered = Date.parse(decision?.answeredAt || '')
  if (Number.isFinite(answered)) return answered
  const created = Date.parse(decision?.createdAt || '')
  return Number.isFinite(created) ? created : 0
}

function summarizeDecision(decision) {
  const subject = String(decision?.question || decision?.context || decision?.id || '')
    .trim()
    .replace(/\s+/g, ' ')
  return {
    id: decision?.id || null,
    createdAt: decision?.createdAt || null,
    answeredAt: decision?.answeredAt || null,
    subject,
    askedBy: decision?.askedBy || null,
    answeredBy: decision?.answeredBy || decision?.resolvedBy || decision?.answerBy || null,
    status: decision?.status || null,
  }
}

async function readPending({ pendingDecisionsProvider, nowMs }) {
  const payload = await pendingDecisionsProvider()
  const decisions = Array.isArray(payload?.decisions) ? payload.decisions : []
  const pendingDecisions = decisions.filter((decision) => decision?.status !== 'answered')
  const pendingCount = Number.isFinite(Number(payload?.summary?.pendingCount))
    ? Number(payload.summary.pendingCount)
    : pendingDecisions.length
  const oldestMs = oldestDecisionTimestamp(pendingDecisions)
  const recentAnswered = decisions
    .filter((decision) => decision?.status === 'answered')
    .sort((left, right) => newestDecisionTimestamp(right) - newestDecisionTimestamp(left))
    .slice(0, 3)
    .map(summarizeDecision)
  const status = pendingCount > 0 ? 'degraded' : 'healthy'
  return {
    status,
    icon: iconFor(status),
    updatedAt: nowIso(nowMs),
    count: pendingCount,
    oldestCreatedAt: oldestMs == null ? null : nowIso(oldestMs),
    nextExpectedDecisionAt: payload?.summary?.nextExpectedDecisionAt || null,
    decisions: pendingDecisions.slice(0, 3).map(summarizeDecision),
    recentAnswered: pendingCount === 0 ? recentAnswered : [],
  }
}

function normalizeLocalActivityEntries(value) {
  if (Array.isArray(value)) return value
  if (value instanceof Map) return Array.from(value.values())
  if (value && typeof value === 'object') return Object.values(value)
  return []
}

function normalizeTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const parsed = Date.parse(value || '')
  return Number.isFinite(parsed) ? parsed : null
}

function findHeartbeatEntry(entries, profile) {
  return entries
    .filter((entry) => profile.patterns.some((pattern) => pattern.test(String(entry?.agent || ''))))
    .map((entry) => ({ entry, timestampMs: normalizeTimestampMs(entry?.timestamp) }))
    .sort((left, right) => (right.timestampMs || 0) - (left.timestampMs || 0))[0] || null
}

function truncateText(text, maxLength) {
  const value = String(text || '')
    .trim()
    .replace(/\s+/g, ' ')
  if (!value) return ''
  return value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}…`
}

function readHeartbeat({ localActivityProvider, localActivityTtlMs, nowMs }) {
  const entries = normalizeLocalActivityEntries(localActivityProvider())
  const ttlMs = Number(localActivityTtlMs) > 0 ? Number(localActivityTtlMs) : DEFAULT_LOCAL_ACTIVITY_TTL_MS
  const agents = HEARTBEAT_AGENTS.map((profile) => {
    const match = findHeartbeatEntry(entries, profile)
    if (!match) {
      return {
        id: profile.id,
        label: profile.label,
        status: 'not-configured',
        icon: iconFor('not-configured'),
        stale: false,
        configured: false,
        agent: profile.label,
        lastActivityAt: null,
        lastActivityMs: null,
        staleSinceAt: null,
        message: HEARTBEAT_NOT_CONFIGURED_MESSAGE,
        activityStatus: 'not-configured',
        host: null,
      }
    }
    const timestampMs = match?.timestampMs || null
    const stale = !timestampMs || nowMs - timestampMs >= ttlMs
    const status = stale ? 'stale' : 'active'
    const staleSinceMs = timestampMs == null ? null : timestampMs + ttlMs
    return {
      id: profile.id,
      label: profile.label,
      status,
      icon: iconFor(status),
      stale,
      configured: true,
      agent: match?.entry?.agent || profile.label,
      lastActivityAt: timestampMs == null ? null : nowIso(timestampMs),
      lastActivityMs: timestampMs,
      staleSinceAt: staleSinceMs == null ? null : nowIso(staleSinceMs),
      message: truncateText(match?.entry?.message || '', 80),
      activityStatus: match?.entry?.status || (stale ? 'idle' : 'active'),
      host: match?.entry?.host || null,
    }
  })
  const staleCount = agents.filter((agent) => agent.status === 'stale').length
  const activeCount = agents.filter((agent) => agent.status === 'active').length
  const notConfiguredCount = agents.filter((agent) => agent.status === 'not-configured').length
  const status =
    notConfiguredCount === agents.length
      ? 'not-configured'
      : staleCount > 0
        ? 'degraded'
        : activeCount === agents.length || activeCount >= notConfiguredCount
          ? 'healthy'
          : 'not-configured'
  return {
    status,
    icon: iconFor(status),
    updatedAt: nowIso(nowMs),
    ttlMs,
    agents,
  }
}

async function readSourceHealth({ buildSilentDropLogSummaryImpl, nowMs }) {
  const summary = await buildSilentDropLogSummaryImpl({
    date: 'today',
    now: new Date(nowMs),
  })
  const alarmEntries = Number(summary?.alarmEntries || 0)
  const mutedEntries = Number(summary?.mutedEntries || 0)
  const status = alarmEntries > 0 ? 'degraded' : 'healthy'
  return {
    status,
    icon: iconFor(status),
    updatedAt: nowIso(nowMs),
    alarmEntries,
    mutedEntries,
    totalEntries: Number(summary?.totalEntries || 0),
    scannedEntries: Number(summary?.scannedEntries || 0),
    summary,
  }
}

export function createOpsSnapshotBuilder(options = {}) {
  const snapshotCache = { value: null, createdAtMs: 0 }
  const githubCache = { repo: '', authMode: '', value: null, fetchedAtMs: 0 }

  const {
    fetchImpl = globalThis.fetch?.bind(globalThis),
    execFileImpl = execFile,
    spawnImpl = spawnSync,
    readLastSuccessImpl = readLastSuccess,
    readFileImpl = fsPromises.readFile,
    pendingDecisionsProvider,
    localActivityProvider = () => [],
    localActivityTtlMs = DEFAULT_LOCAL_ACTIVITY_TTL_MS,
    buildSilentDropLogSummaryImpl = buildSilentDropLogSummary,
    nowImpl = () => Date.now(),
    workspaceRoot = process.cwd(),
    githubRepo = '',
    githubToken = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '',
  } = options

  if (typeof pendingDecisionsProvider !== 'function') {
    throw new Error('pendingDecisionsProvider is required')
  }

  return async function buildOpsSnapshot({ force = false } = {}) {
    const nowMs = nowImpl()
    if (
      !force &&
      snapshotCache.value &&
      nowMs - snapshotCache.createdAtMs < OPS_SNAPSHOT_CACHE_TTL_MS
    ) {
      return snapshotCache.value
    }

    const results = await Promise.allSettled([
      readVmHealth({ fetchImpl, nowMs }),
      readDeploy({
        fetchImpl,
        execFileImpl,
        spawnImpl,
        workspaceRoot,
        githubRepo,
        githubToken,
        githubCache,
        nowMs,
      }),
      readAnalysis({ readLastSuccessImpl, readFileImpl, workspaceRoot, nowMs }),
      readPending({ pendingDecisionsProvider, nowMs }),
      Promise.resolve(readHeartbeat({
        localActivityProvider,
        localActivityTtlMs,
        nowMs,
      })),
      readSourceHealth({ buildSilentDropLogSummaryImpl, nowMs }),
    ])
    const [vmHealth, deploy, analysis, pending, heartbeat, sourceHealth] = results.map((result) =>
      isPromiseSettledRejected(result) ? buildCardFailure(result.reason, nowMs) : result.value
    )

    const snapshot = {
      generatedAt: nowIso(nowMs),
      cacheTtlMs: OPS_SNAPSHOT_CACHE_TTL_MS,
      vmHealth,
      deploy,
      analysis,
      pending,
      heartbeat,
      sourceHealth,
    }
    snapshotCache.value = snapshot
    snapshotCache.createdAtMs = nowMs
    return snapshot
  }
}
