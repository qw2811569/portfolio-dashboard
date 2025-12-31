// @ts-check

import fsPromises from 'node:fs/promises'
import fs from 'node:fs'
import path from 'node:path'
import { exec } from 'node:child_process'
import { listPendingDecisions } from '../../api/_lib/pending-decisions-store.js'
import { createOpsSnapshotBuilder } from '../ops-snapshot.mjs'
import {
  DASHBOARD_POSTER_AGENT_ORDER,
  DASHBOARD_PROGRESS_CANDIDATE_PATHS,
  DASHBOARD_SNAPSHOT_COMMIT_DAYS,
  DASHBOARD_SNAPSHOT_RECENT_COMMITS_LIMIT,
  AUTH_TOKEN,
  BRIDGE_TELEMETRY_URL,
  LOCAL_ACTIVITY_TTL_MS,
  TASK_PERSIST_PATH,
  VM_PROJECT_PATH,
  WORKSPACE_ROOT,
} from './config.mjs'
import { sessions, tasks } from './state.mjs'
import { serializeLocalActivity } from './local-activity.mjs'
import {
  AGENT_PROFILES,
  detectAgent,
  serializeSession,
} from './sessions.mjs'
import { serializeTaskPublic } from './task-store.mjs'

const RECENT_CLIENT_ERROR_KINDS = new Set([
  'error-boundary',
  'window-error',
  'unhandled-rejection',
])
const RECENT_CLIENT_ERROR_LIMIT = 20
const TELEMETRY_FETCH_TIMEOUT_MS = 2000

function buildTelemetryUnavailable(message, fetchedAt = new Date().toISOString()) {
  return {
    entries: [],
    error: String(message || 'telemetry unavailable'),
    fetchedAt,
  }
}

function normalizeTelemetryUrl(rawUrl = BRIDGE_TELEMETRY_URL) {
  const url = new URL(String(rawUrl || '').trim())
  url.searchParams.set('action', 'recent')
  return url.toString()
}

function normalizeTelemetryText(value) {
  return String(value ?? '').trim()
}

function telemetryEntryTimestamp(value) {
  const parsed = Date.parse(String(value || ''))
  return Number.isFinite(parsed) ? parsed : 0
}

export function normalizeRecentClientErrorEntry(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const kind = normalizeTelemetryText(value.kind)
  const level = normalizeTelemetryText(value.level)
  if (!RECENT_CLIENT_ERROR_KINDS.has(kind) || level !== 'error') return null

  const error = value.error && typeof value.error === 'object' && !Array.isArray(value.error)
    ? value.error
    : {}
  const context = value.context && typeof value.context === 'object' && !Array.isArray(value.context)
    ? value.context
    : {}
  const timestamp = normalizeTelemetryText(value.timestamp)
  return {
    id: normalizeTelemetryText(value.id) || `${timestamp || 'unknown'}:${kind}`,
    timestamp,
    kind,
    level,
    error: {
      name: normalizeTelemetryText(error.name) || 'Error',
      message: normalizeTelemetryText(error.message || value.message) || 'unknown error',
    },
    context: {
      scope: normalizeTelemetryText(context.scope),
      title: normalizeTelemetryText(context.title),
    },
  }
}

export function normalizeRecentClientErrorsPayload(payload) {
  const entries = Array.isArray(payload?.entries) ? payload.entries : []
  return entries
    .map((value, index) => ({
      entry: normalizeRecentClientErrorEntry(value),
      receivedAt: telemetryEntryTimestamp(value?.receivedAt),
      index,
    }))
    .filter(({ entry }) => Boolean(entry))
    .sort((left, right) => {
      // The API server owns `receivedAt`; client `timestamp` is untrusted event
      // context. Never let a future client timestamp undo the server's ordering.
      if (left.receivedAt && right.receivedAt) {
        return right.receivedAt - left.receivedAt || left.index - right.index
      }
      if (left.receivedAt) return -1
      if (right.receivedAt) return 1

      // Pre-tenancy legacy rows do not have receivedAt. Preserve their previous
      // event-time ordering, but always place them after server-stamped rows.
      return (
        telemetryEntryTimestamp(right.entry.timestamp) -
          telemetryEntryTimestamp(left.entry.timestamp) || left.index - right.index
      )
    })
    .slice(0, RECENT_CLIENT_ERROR_LIMIT)
    .map(({ entry }) => entry)
}

function normalizeTelemetryStoragePayload(payload) {
  const storage = payload?.storage && typeof payload.storage === 'object' ? payload.storage : {}
  const degraded = payload?.degraded === true || storage.degraded === true
  const freshness =
    storage.freshness && typeof storage.freshness === 'object'
      ? {
          status: normalizeTelemetryText(storage.freshness.status),
          action: normalizeTelemetryText(storage.freshness.action),
          asOf: normalizeTelemetryText(storage.freshness.asOf),
          reason: normalizeTelemetryText(storage.freshness.reason),
        }
      : null
  return {
    degraded,
    source: normalizeTelemetryText(storage.source),
    degradedReason: normalizeTelemetryText(storage.degradedReason),
    lastKnown: storage.lastKnown === true,
    cacheUpdatedAt: normalizeTelemetryText(storage.cacheUpdatedAt),
    freshness,
  }
}

async function readTelemetryErrorBody(response) {
  try {
    const data = await response.json()
    const message = normalizeTelemetryText(data?.error || data?.message || data?.reason)
    return message ? `: ${message}` : ''
  } catch {
    return ''
  }
}

export async function fetchRecentClientErrors({
  telemetryUrl = BRIDGE_TELEMETRY_URL,
  authToken = AUTH_TOKEN,
  fetchImpl = globalThis.fetch,
  timeoutMs = TELEMETRY_FETCH_TIMEOUT_MS,
} = {}) {
  const fetchedAt = new Date().toISOString()
  const token = normalizeTelemetryText(authToken)
  if (!token) return buildTelemetryUnavailable('BRIDGE_AUTH_TOKEN not configured', fetchedAt)
  if (typeof fetchImpl !== 'function') {
    return buildTelemetryUnavailable('global fetch unavailable; Node 18+ is required', fetchedAt)
  }

  let url
  try {
    url = normalizeTelemetryUrl(telemetryUrl)
  } catch (error) {
    return buildTelemetryUnavailable(
      `invalid telemetry URL: ${error?.message || 'unknown URL error'}`,
      fetchedAt
    )
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchImpl(url, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
      cache: 'no-store',
      signal: controller.signal,
    })
    if (!response?.ok) {
      const status = Number(response?.status) || 0
      const statusText = normalizeTelemetryText(response?.statusText)
      const detail = response ? await readTelemetryErrorBody(response) : ''
      throw new Error(
        `HTTP ${status || 'error'}${statusText ? ` ${statusText}` : ''}${detail}`.trim()
      )
    }
    const data = await response.json()
    const storage = normalizeTelemetryStoragePayload(data)
    return {
      entries: normalizeRecentClientErrorsPayload(data),
      error: '',
      fetchedAt,
      degraded: storage.degraded,
      storage,
    }
  } catch (error) {
    const message = error?.name === 'AbortError'
      ? `telemetry fetch timed out after ${timeoutMs}ms`
      : error?.message || 'telemetry fetch failed'
    return buildTelemetryUnavailable(message, fetchedAt)
  } finally {
    clearTimeout(timer)
  }
}

export function execCommand(command, { cwd = WORKSPACE_ROOT, timeoutMs = 5000 } = {}) {
  return new Promise((resolve) => {
    const child = exec(command, { cwd, timeout: timeoutMs, killSignal: 'SIGKILL' }, (error, stdout, stderr) => {
      if (error) {
        const isTimeout = error.killed && error.signal === 'SIGKILL'
        resolve({
          ok: false,
          stdout: stdout || '',
          stderr: stderr || error.message,
          timedOut: isTimeout,
        })
        return
      }
      resolve({ ok: true, stdout: stdout || '', stderr: stderr || '' })
    })
    const watchdog = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
    }, timeoutMs + 500)
    child.on('exit', () => clearTimeout(watchdog))
  })
}

export function parseTaskSummaryFromRecords(records) {
  const summary = { total: 0, active: 0, done: 0 }
  for (const record of records) {
    if (!record || typeof record !== 'object') continue
    summary.total += 1
    const status = String(record.status || '').trim().toLowerCase()
    if (status === 'completed' || status === 'done') summary.done += 1
    else summary.active += 1
  }
  return summary
}

export async function readTaskSummary() {
  try {
    const raw = await fsPromises.readFile(TASK_PERSIST_PATH, 'utf-8')
    const parsed = JSON.parse(raw)
    const records = parsed && typeof parsed === 'object' ? Object.values(parsed) : []
    return parseTaskSummaryFromRecords(records)
  } catch {
    return parseTaskSummaryFromRecords(Array.from(tasks.values()))
  }
}

export function computeAgentBreakdown(entries) {
  const breakdown = { codex: 0, qwen: 0, gemini: 0 }
  for (const entry of entries) {
    const agentId = detectAgent(entry?.agent || '').id
    if (agentId in breakdown) breakdown[agentId] += 1
  }
  return breakdown
}

export async function readTodayCommits() {
  const result = await execCommand("git log --since='24 hours ago' --oneline")
  if (!result.ok) return 0
  return result.stdout.split('\n').filter(Boolean).length
}

export async function readRecentCommits(limit = 10) {
  const result = await execCommand(
    `git log --since='24 hours ago' --shortstat --pretty=format:'COMMIT|%h|%cI|%s' -n ${limit}`,
  )
  if (!result.ok) return []

  const lines = result.stdout.split('\n').filter((l) => l.trim() || l === '')
  const commits = []
  let current = null
  for (const line of lines) {
    if (line.startsWith('COMMIT|')) {
      if (current) commits.push(current)
      const [, hash, time, ...msgParts] = line.split('|')
      current = {
        hash,
        time,
        message: msgParts.join('|'),
        filesChanged: 0,
        insertions: 0,
        deletions: 0,
      }
    } else if (current && line.includes('changed')) {
      const filesMatch = line.match(/(\d+) files? changed/)
      const insMatch = line.match(/(\d+) insertions?/)
      const delMatch = line.match(/(\d+) deletions?/)
      if (filesMatch) current.filesChanged = Number(filesMatch[1])
      if (insMatch) current.insertions = Number(insMatch[1])
      if (delMatch) current.deletions = Number(delMatch[1])
    }
  }
  if (current) commits.push(current)
  return commits
}

export async function readPendingPush() {
  const dirtyResult = await execCommand('git status --porcelain')
  const dirtyCount = dirtyResult.ok ? dirtyResult.stdout.split('\n').filter(Boolean).length : 0
  const upstreamResult = await execCommand('git rev-parse --abbrev-ref --symbolic-full-name @{upstream}')
  if (!upstreamResult.ok) return dirtyCount
  const upstream = upstreamResult.stdout.trim()
  if (!upstream) return dirtyCount
  const unpushedResult = await execCommand(`git rev-list --count ${upstream}..HEAD`)
  const unpushedCount = unpushedResult.ok ? Number(unpushedResult.stdout.trim()) || 0 : 0
  return dirtyCount + unpushedCount
}

export function resolveGitCwd() {
  const candidates = [WORKSPACE_ROOT, VM_PROJECT_PATH]
  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      if (fs.existsSync(path.join(candidate, '.git'))) return candidate
    } catch {}
  }
  return WORKSPACE_ROOT
}

export function formatLocalDateKey(date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function formatDashboardBarLabel(dateKey) {
  if (!dateKey) return '—'
  const [, month = '00', day = '00'] = String(dateKey).split('-')
  return `${Number(month)}/${Number(day)}`
}

export function truncateText(value, max = 48) {
  const text = String(value || '').trim()
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

export function normalizeDashboardTaskStatus(status) {
  const value = String(status || '').trim().toLowerCase().replaceAll('_', '-').replace(/\s+/g, '-')
  if (value === 'completed' || value === 'done') return 'completed'
  if (value === 'in-progress' || value === 'active' || value === 'working') return 'in-progress'
  if (value === 'blocked') return 'blocked'
  if (value === 'waiting-decision' || value === 'waiting-review' || value === 'waiting-approval') return 'waiting-decision'
  if (value === 'queued' || value === 'todo' || value === 'pending') return 'pending'
  return 'pending'
}

export function normalizeDashboardTaskRecord(raw) {
  const task = raw && typeof raw === 'object' ? raw : {}
  return {
    id: String(task.id || '').trim(),
    owner: String(task.owner || task.preferredAgentId || 'unknown').trim() || 'unknown',
    title: String(task.title || 'Untitled').trim() || 'Untitled',
    summary: String(task.summary || '').trim(),
    lane: String(task.lane || 'general').trim() || 'general',
    priority: String(task.priority || 'medium').trim().toLowerCase(),
    status: normalizeDashboardTaskStatus(task.status),
    requiresConsensus: Boolean(task.requiresConsensus),
    consensusState: String(task.consensusState || 'none').trim().toLowerCase() || 'none',
    recommendedSessionId: task.recommendedSessionId || task.assignedSessionId || null,
    recommendedSessionName: task.recommendedSessionName || null,
    assignedSessionId: task.assignedSessionId || null,
    completedAt: typeof task.completedAt === 'number' ? task.completedAt : null,
    createdAt: typeof task.createdAt === 'number' ? task.createdAt : null,
    updatedAt: typeof task.updatedAt === 'number' ? task.updatedAt : null,
  }
}

export async function readDashboardTaskRecords() {
  try {
    const raw = await fsPromises.readFile(TASK_PERSIST_PATH, 'utf-8')
    const parsed = JSON.parse(raw)
    const source = parsed && typeof parsed === 'object' ? Object.values(parsed) : []
    if (Array.isArray(source) && source.length) {
      return source.map(normalizeDashboardTaskRecord)
    }
  } catch {}
  return Array.from(tasks.values()).map(serializeTaskPublic).map(normalizeDashboardTaskRecord)
}

export async function readDashboardProgressSummary() {
  for (const candidate of DASHBOARD_PROGRESS_CANDIDATE_PATHS) {
    try {
      const raw = await fsPromises.readFile(candidate, 'utf-8')
      const parsed = JSON.parse(raw)
      const shipBefore = parsed?.byStatus?.shipBefore || {}
      const items = Array.isArray(parsed?.items) ? parsed.items : []
      const doneThisWeek = items.filter((item) => {
        if (!item?.done || !item?.completedAt) return false
        const completedAt = Date.parse(item.completedAt)
        return Number.isFinite(completedAt) && (Date.now() - completedAt) < (7 * 24 * 60 * 60 * 1000)
      }).length
      return {
        ok: true,
        sourcePath: candidate,
        track: 'shipBefore',
        label: String(shipBefore.label || 'Ship-Before'),
        done: Number(shipBefore.done) || 0,
        total: Number(shipBefore.total) || 0,
        completionPct: Number(parsed?.completionPct) || 0,
        etaDays: Number(parsed?.etaDaysToShipBefore) || null,
        lastUpdatedAt: parsed?.lastUpdatedAt || null,
        doneThisWeek,
      }
    } catch {}
  }
  return {
    ok: false,
    sourcePath: null,
    track: 'shipBefore',
    label: 'Ship-Before',
    done: 0,
    total: 0,
    completionPct: 0,
    etaDays: null,
    lastUpdatedAt: null,
    doneThisWeek: 0,
  }
}

export async function readCommitChart(days = DASHBOARD_SNAPSHOT_COMMIT_DAYS) {
  const gitCwd = resolveGitCwd()
  const buckets = new Map()
  const today = new Date()
  const todayKey = formatLocalDateKey(today)
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = new Date(today)
    date.setDate(today.getDate() - offset)
    buckets.set(formatLocalDateKey(date), 0)
  }

  const result = await execCommand(
    `git log --date=short --pretty=format:'%cd' --since='${days - 1} days ago'`,
    { cwd: gitCwd, timeoutMs: 5000 },
  )
  if (result.ok) {
    for (const line of result.stdout.split('\n')) {
      const key = String(line || '').trim()
      if (!buckets.has(key)) continue
      buckets.set(key, (buckets.get(key) || 0) + 1)
    }
  }

  const entries = Array.from(buckets.entries()).map(([date, count]) => ({
    date,
    label: formatDashboardBarLabel(date),
    count,
    isToday: date === todayKey,
  }))
  const peak = entries.reduce((max, entry) => Math.max(max, entry.count), 0)
  const total = entries.reduce((sum, entry) => sum + entry.count, 0)
  return {
    entries,
    peak,
    total,
    average: entries.length ? total / entries.length : 0,
    todayCount: entries.find((entry) => entry.isToday)?.count || 0,
  }
}

export async function readRecentCommitsForDashboard(limit = DASHBOARD_SNAPSHOT_RECENT_COMMITS_LIMIT) {
  const gitCwd = resolveGitCwd()
  const result = await execCommand(
    `git log --shortstat --pretty=format:'COMMIT|%h|%cI|%an|%s' -n ${limit}`,
    { cwd: gitCwd, timeoutMs: 5000 },
  )
  if (!result.ok) return []

  const commits = []
  let current = null
  for (const line of result.stdout.split('\n')) {
    if (line.startsWith('COMMIT|')) {
      if (current) commits.push(current)
      const [, hash, time, author, ...messageParts] = line.split('|')
      current = {
        hash,
        time,
        author,
        message: messageParts.join('|'),
        filesChanged: 0,
        insertions: 0,
        deletions: 0,
      }
      continue
    }
    if (!current || !line.includes('changed')) continue
    const filesMatch = line.match(/(\d+) files? changed/)
    const insertionsMatch = line.match(/(\d+) insertions?/)
    const deletionsMatch = line.match(/(\d+) deletions?/)
    if (filesMatch) current.filesChanged = Number(filesMatch[1])
    if (insertionsMatch) current.insertions = Number(insertionsMatch[1])
    if (deletionsMatch) current.deletions = Number(deletionsMatch[1])
  }
  if (current) commits.push(current)
  return commits
}

export function dashboardTaskPriorityRank(priority) {
  if (priority === 'critical') return 4
  if (priority === 'high') return 3
  if (priority === 'medium') return 2
  if (priority === 'low') return 1
  return 0
}

export function dashboardTaskStatusRank(status) {
  if (status === 'in-progress') return 4
  if (status === 'waiting-decision') return 3
  if (status === 'blocked') return 2
  if (status === 'pending') return 1
  if (status === 'completed') return 0
  return -1
}

export function pickActiveDashboardTask(taskRecords, sessionRecords = []) {
  const recommendedByOwner = new Map()
  for (const session of sessionRecords) {
    if (!session?.isActive || !session?.agent?.id || recommendedByOwner.has(session.agent.id)) continue
    recommendedByOwner.set(session.agent.id, session)
  }

  const ranked = taskRecords
    .map((task) => {
      const recommendedSession = recommendedByOwner.get(task.owner) || null
      return {
        ...task,
        recommendedSessionId: task.recommendedSessionId || recommendedSession?.id || null,
        recommendedSessionName: task.recommendedSessionName || recommendedSession?.terminalName || null,
      }
    })
    .sort((a, b) => {
      const statusDelta = dashboardTaskStatusRank(b.status) - dashboardTaskStatusRank(a.status)
      if (statusDelta) return statusDelta
      const priorityDelta = dashboardTaskPriorityRank(b.priority) - dashboardTaskPriorityRank(a.priority)
      if (priorityDelta) return priorityDelta
      return (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0)
    })

  const activeTask = ranked.find((task) => dashboardTaskStatusRank(task.status) >= 2)
    || ranked.find((task) => task.status === 'pending')
    || ranked[0]
    || null
  if (!activeTask) return null

  const siblingActiveCount = taskRecords.filter((task) => task.id !== activeTask.id && task.status === 'in-progress').length
  return {
    ...activeTask,
    detail: activeTask.summary
      || `${String(activeTask.owner || 'agent').toUpperCase()} 正在推進這條 task。${siblingActiveCount ? `另外還有 ${siblingActiveCount} 條 active task。` : ''}`.trim(),
    siblingActiveCount,
  }
}

export function buildDashboardAgents({ localEntries, sessionRecords, taskRecords }) {
  const rows = []
  const taskByOwner = new Map()
  for (const task of taskRecords) {
    const current = taskByOwner.get(task.owner)
    if (!current) {
      taskByOwner.set(task.owner, task)
      continue
    }
    const statusDelta = dashboardTaskStatusRank(task.status) - dashboardTaskStatusRank(current.status)
    if (statusDelta > 0 || (statusDelta === 0 && dashboardTaskPriorityRank(task.priority) > dashboardTaskPriorityRank(current.priority))) {
      taskByOwner.set(task.owner, task)
    }
  }

  for (const entry of localEntries) {
    const profile = detectAgent(entry.agent)
    rows.push({
      id: `local:${entry.agent}`,
      agentKey: profile.id,
      label: entry.agent,
      host: String(entry.host || 'mac').toUpperCase(),
      status: entry.status || 'unknown',
      statusTone: entry.status === 'done'
        ? 'up'
        : entry.status === 'failed'
          ? 'down'
          : entry.status === 'blocked'
            ? 'amber'
            : 'active',
      message: entry.message || 'waiting update',
      timestamp: entry.timestamp || 0,
      sessionId: null,
    })
  }

  for (const session of sessionRecords) {
    const relatedTask = taskByOwner.get(session?.agent?.id)
    rows.push({
      id: `session:${session.id}`,
      agentKey: session?.agent?.id || 'unknown',
      label: `${session.agent?.name || 'Agent'} · ${session.terminalName || session.id}`,
      host: 'VM',
      status: session.isActive ? 'active' : 'idle',
      statusTone: session.isActive ? 'active' : 'muted',
      message: relatedTask?.title || session.lastLines?.slice(-1)?.[0] || 'running',
      timestamp: session.lastActivity || 0,
      sessionId: session.id,
    })
  }

  for (const profile of AGENT_PROFILES) {
    if (profile.id === 'unknown' || profile.id === 'copilot') continue
    if (rows.some((row) => row.agentKey === profile.id)) continue
    const task = taskByOwner.get(profile.id)
    rows.push({
      id: `task:${profile.id}`,
      agentKey: profile.id,
      label: profile.name,
      host: task ? String(task.lane || 'task').toUpperCase() : 'QUEUE',
      status: task?.status || 'idle',
      statusTone: task?.status === 'completed'
        ? 'up'
        : task?.status === 'blocked'
          ? 'down'
          : task?.status === 'waiting-decision'
            ? 'amber'
            : task
              ? 'active'
              : 'muted',
      message: task?.title || 'No active lane',
      timestamp: task?.updatedAt || 0,
      sessionId: task?.recommendedSessionId || null,
    })
  }

  const deduped = new Map()
  for (const row of rows.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))) {
    const dedupeKey = row.agentKey && row.agentKey !== 'unknown' ? row.agentKey : row.label
    if (deduped.has(dedupeKey)) continue
    deduped.set(dedupeKey, row)
  }
  return Array.from(deduped.values()).slice(0, 8)
}

export function dashboardWeekdayLetter(dateKey) {
  if (!dateKey) return '—'
  const parsed = new Date(`${dateKey}T00:00:00`)
  if (Number.isNaN(parsed.getTime())) return '—'
  return ['S', 'M', 'T', 'W', 'T', 'F', 'S'][parsed.getDay()] || '—'
}

export function formatPosterTaskId(taskId) {
  const raw = String(taskId || '').trim()
  if (!raw) return 'QUIET MODE'
  return raw.replace(/-/g, ' ').toUpperCase()
}

export function formatPosterDuration(fromTs, now = Date.now()) {
  const diff = Math.max(0, now - (Number(fromTs) || now))
  const totalMinutes = Math.floor(diff / (60 * 1000))
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours > 0) return `${hours}h ${minutes}m`
  if (totalMinutes > 0) return `${totalMinutes}m`
  return `${Math.floor(diff / 1000)}s`
}

export function buildPosterAgentRows({ localEntries, sessionRecords, taskRecords }) {
  const localByAgent = new Map()
  for (const entry of localEntries) {
    const agentId = detectAgent(entry?.agent || '').id
    if (!agentId || agentId === 'unknown' || localByAgent.has(agentId)) continue
    localByAgent.set(agentId, entry)
  }

  const sessionByAgent = new Map()
  for (const session of sessionRecords
    .filter((record) => record?.agent?.id)
    .sort((a, b) => (b.lastActivity || 0) - (a.lastActivity || 0))) {
    if (sessionByAgent.has(session.agent.id)) continue
    sessionByAgent.set(session.agent.id, session)
  }

  const activeTaskByOwner = new Map()
  for (const task of taskRecords
    .filter((record) => record.status === 'in-progress' || record.status === 'blocked')
    .sort((a, b) => (
      dashboardTaskStatusRank(b.status) - dashboardTaskStatusRank(a.status)
      || dashboardTaskPriorityRank(b.priority) - dashboardTaskPriorityRank(a.priority)
      || (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0)
    ))) {
    if (activeTaskByOwner.has(task.owner)) continue
    activeTaskByOwner.set(task.owner, task)
  }

  return DASHBOARD_POSTER_AGENT_ORDER.map((agentId) => {
    const profile = AGENT_PROFILES.find((entry) => entry.id === agentId) || {
      id: agentId,
      name: agentId.toUpperCase(),
      color: '#A1A1AA',
    }
    const session = sessionByAgent.get(agentId) || null
    const local = localByAgent.get(agentId) || null
    const task = activeTaskByOwner.get(agentId) || null

    let status = 'offline'
    if (session?.isActive) status = 'running'
    else if (local) {
      const raw = String(local.status || '').toLowerCase()
      status = /(run|work|busy|active)/.test(raw) ? 'running' : 'idle'
    } else if (task) {
      status = 'idle'
    }

    const note = session?.lastLines?.slice(-1)?.[0]
      || local?.message
      || task?.title
      || 'No active lane'
    const metaParts = []
    if (task?.status === 'blocked') metaParts.push('blocked')
    else if (task?.status === 'in-progress') metaParts.push('in progress')
    if (session?.terminalName) metaParts.push(session.terminalName)
    if (!metaParts.length && local?.host) metaParts.push(String(local.host).toUpperCase())

    return {
      id: agentId,
      label: agentId.toUpperCase(),
      name: profile.name,
      color: profile.color,
      status,
      sessionId: session?.id || null,
      timestamp: session?.lastActivity || local?.timestamp || task?.updatedAt || 0,
      meta: metaParts.join(' · ') || 'waiting',
      note: truncateText(note, 48),
    }
  })
}

export function buildPosterNarrative({ focusTask, focusAgent, inProgressCount, waitingCount, recentCommits, shipPct, pendingPush }) {
  const lane = focusTask?.title ? truncateText(focusTask.title, 46) : 'No focus task selected yet'
  const lead = focusAgent
    ? `${focusAgent.label} ${focusAgent.status}`
    : 'No live agent'
  const latestCommit = recentCommits[0]?.message ? truncateText(recentCommits[0].message, 42) : 'No recent commit'
  return `${lane}. ${lead}. ${inProgressCount} running lanes, ${waitingCount} waiting, latest commit: ${latestCommit}, ship-before ${shipPct.toFixed(1)}%, pending push ${pendingPush}.`
}

export async function buildDashboardSnapshot() {
  const [
    progress,
    commitChart,
    recentCommits,
    taskRecords,
    pendingPush,
    recentClientErrors,
  ] = await Promise.all([
    readDashboardProgressSummary(),
    readCommitChart(),
    readRecentCommitsForDashboard(),
    readDashboardTaskRecords(),
    readPendingPush(),
    fetchRecentClientErrors(),
  ])
  const localEntries = serializeLocalActivity()
  const sessionRecords = Array.from(sessions.values()).map(serializeSession)
  const activeTask = pickActiveDashboardTask(taskRecords, sessionRecords)
  const waitingCount = taskRecords.filter((task) => {
    if (task.status === 'waiting-decision' || task.status === 'blocked') return true
    return task.requiresConsensus && task.consensusState !== 'approved'
  }).length
  const inProgressCount = taskRecords.filter((task) => task.status === 'in-progress').length
  const completedThisWeek = progress.doneThisWeek || taskRecords.filter((task) => {
    if (!task.completedAt) return false
    return (Date.now() - task.completedAt) < (7 * 24 * 60 * 60 * 1000)
  }).length
  const posterAgents = buildPosterAgentRows({ localEntries, sessionRecords, taskRecords })
  const focusAgent = posterAgents.find((agent) => agent.id === activeTask?.owner)
    || posterAgents.find((agent) => agent.status === 'running')
    || null
  const activeSessionId = focusAgent?.sessionId
    || activeTask?.recommendedSessionId
    || sessionRecords.find((session) => session.isActive)?.id
    || null
  const shipPct = Number(progress.completionPct) || 0
  const focusTimestamp = activeTask?.updatedAt
    || sessionRecords.find((session) => session.id === activeSessionId)?.lastActivity
    || Date.now()
  const liveAgents = buildDashboardAgents({ localEntries, sessionRecords, taskRecords })
  const parallelCount = inProgressCount
    || taskRecords.filter((task) => (
      task.owner === activeTask?.owner
      && task.status !== 'completed'
      && dashboardTaskPriorityRank(task.priority) >= 3
    )).length
    || waitingCount
    || 1

  return {
    generatedAt: new Date().toISOString(),
    topbar: {
      today: formatLocalDateKey(new Date()),
      syncLabel: activeTask ? '已連線' : '待命中',
    },
    activeTask: activeTask && {
      ...activeTask,
      ownerLabel: String(activeTask.owner || 'agent').toUpperCase(),
    },
    kpi: {
      waitingCount,
      todayCommits: commitChart.todayCount,
      weekDone: completedThisWeek,
      inProgressCount,
      totalTasks: taskRecords.length,
      pendingPush,
    },
    commitChart,
    progress: {
      label: progress.label,
      done: progress.done,
      total: progress.total,
      completionPct: shipPct,
      etaDays: progress.etaDays,
      lastUpdatedAt: progress.lastUpdatedAt,
      sourcePath: progress.sourcePath,
    },
    focus: {
      taskId: activeTask?.id || null,
      sessionId: activeSessionId,
      status: focusAgent?.status || 'idle',
      headline: formatPosterTaskId(activeTask?.id),
      subhead: activeTask?.title || '等待下一條指令',
      detail: activeTask?.detail || activeTask?.summary || 'Bridge is ready for the next task.',
      parallelCount,
      parallelLabel: `${parallelCount} 條並行`,
      statusLabel: `${(focusAgent?.label || activeTask?.owner || 'BRIDGE').toUpperCase()} ${focusAgent?.status || 'idle'}`,
      statusMeta: `${formatPosterDuration(focusTimestamp)} elapsed · ${completedThisWeek} done`,
    },
    today: {
      commits: commitChart.todayCount,
      done: completedThisWeek,
      errors: taskRecords.filter((task) => task.status === 'blocked').length,
      pct: Math.round(shipPct),
      pendingPush,
    },
    commitBars: commitChart.entries.map((entry) => ({
      date: entry.date,
      label: dashboardWeekdayLetter(entry.date),
      count: entry.count,
      isToday: entry.isToday,
    })),
    shipBefore: {
      label: progress.label,
      done: progress.done,
      total: progress.total,
      pct: shipPct / 100,
      pctLabel: `${shipPct.toFixed(1)}%`,
      etaDays: progress.etaDays,
      lastUpdatedAt: progress.lastUpdatedAt,
      sourcePath: progress.sourcePath,
    },
    posterAgents,
    agents: liveAgents,
    posterRecentCommits: recentCommits.map((commit) => ({
      hash: commit.hash,
      shortHash: String(commit.hash || '').slice(0, 4),
      message: truncateText(commit.message, 42),
      author: commit.author,
      time: commit.time,
      filesChanged: commit.filesChanged,
      insertions: commit.insertions,
      deletions: commit.deletions,
    })),
    recentCommits,
    recentClientErrors,
    sessions: sessionRecords
      .filter((session) => session.isActive)
      .map((session) => ({
        id: session.id,
        terminalName: session.terminalName,
        agentId: session.agent?.id || 'unknown',
        agentName: session.agent?.name || session.terminalName,
        lastActivity: session.lastActivity,
      })),
    composer: {
      sessionId: activeSessionId,
      targetLabel: focusAgent?.label || String(activeTask?.owner || 'BRIDGE').toUpperCase(),
      narrative: buildPosterNarrative({
        focusTask: activeTask,
        focusAgent,
        inProgressCount: parallelCount,
        waitingCount,
        recentCommits,
        shipPct,
        pendingPush,
      }),
      placeholder: activeSessionId
        ? `Send a note to ${(focusAgent?.label || activeTask?.owner || 'BRIDGE').toUpperCase()}`
        : 'No live agent session right now',
    },
  }
}

export const buildOpsSnapshot = createOpsSnapshotBuilder({
  workspaceRoot: WORKSPACE_ROOT,
  localActivityProvider: () => serializeLocalActivity({ includeStale: true }),
  localActivityTtlMs: LOCAL_ACTIVITY_TTL_MS,
  pendingDecisionsProvider: () => listPendingDecisions({ includeHistory: true }),
})
