// @ts-check
/**
 * Retention and archive rotation helpers for Agent Bridge.
 *
 * The live stores intentionally stay simple (`tasks.json` plus one dispatch
 * JSON file per task id). These helpers keep those live stores bounded while
 * preserving the old records in month rollup archives for operator spelunking.
 */
import fs from 'node:fs'
import path from 'node:path'
import { parseRetentionDays } from '../../api/_lib/retention-days.js'

export const DEFAULT_DISPATCH_RETENTION_DAYS = 90
export const DEFAULT_DISPATCH_RETENTION_MIN_KEEP = 100
export const DEFAULT_DISPATCH_RETENTION_INTERVAL_HOURS = 6
export const DEFAULT_TASK_ARCHIVE_DAYS = 60
export const DEFAULT_TASK_ARCHIVE_INTERVAL_HOURS = 24

const MS_PER_DAY = 24 * 60 * 60 * 1000
const MS_PER_HOUR = 60 * 60 * 1000
const DISPATCH_ARCHIVE_RE = /^dispatches-archive-(\d{4}-\d{2})\.json$/
const TASK_ARCHIVE_RE = /^tasks-archive-(\d{4}-\d{2})\.json$/

let lastRotationAt = null

/**
 * @param {string} value
 */
export function safeFileName(value) {
  return String(value || 'dispatch').replace(/[^a-zA-Z0-9._-]/g, '_')
}

/**
 * @param {unknown} value
 * @param {number} fallback
 */
export function readPositiveInteger(value, fallback) {
  return parseRetentionDays(value, fallback, { allowZero: false, integer: true })
}

/**
 * @param {NodeJS.ProcessEnv|Record<string, string|undefined>} [env]
 */
export function readDispatchRetentionConfig(env = process.env) {
  return {
    retentionDays: readPositiveInteger(
      env.BRIDGE_DISPATCH_RETENTION_DAYS,
      DEFAULT_DISPATCH_RETENTION_DAYS,
    ),
    minKeep: readPositiveInteger(
      env.BRIDGE_DISPATCH_RETENTION_MIN_KEEP,
      DEFAULT_DISPATCH_RETENTION_MIN_KEEP,
    ),
    intervalHours: readPositiveInteger(
      env.BRIDGE_DISPATCH_RETENTION_INTERVAL_HOURS,
      DEFAULT_DISPATCH_RETENTION_INTERVAL_HOURS,
    ),
  }
}

/**
 * @param {NodeJS.ProcessEnv|Record<string, string|undefined>} [env]
 */
export function readTaskArchiveConfig(env = process.env) {
  return {
    archiveDays: readPositiveInteger(env.BRIDGE_TASK_ARCHIVE_DAYS, DEFAULT_TASK_ARCHIVE_DAYS),
    intervalHours: readPositiveInteger(
      env.BRIDGE_TASK_ARCHIVE_INTERVAL_HOURS,
      DEFAULT_TASK_ARCHIVE_INTERVAL_HOURS,
    ),
  }
}

/**
 * @param {unknown} raw
 * @param {unknown} [fallback]
 */
function safeJsonParse(raw, fallback = null) {
  try {
    return JSON.parse(String(raw))
  } catch {
    return fallback
  }
}

/**
 * @param {string} dir
 */
function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
}

/**
 * @param {string} filePath
 */
function readJsonObject(filePath) {
  if (!fs.existsSync(filePath)) return {}
  const parsed = safeJsonParse(fs.readFileSync(filePath, 'utf8'), {})
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
}

/**
 * @param {string} filePath
 * @param {Record<string, unknown>} payload
 */
function writeJsonObject(filePath, payload) {
  ensureDir(path.dirname(filePath))
  fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`)
}

/**
 * @param {unknown} value
 */
function toMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

/**
 * @param {Record<string, unknown>} record
 * @param {string[]} fields
 */
function latestTimestamp(record, fields) {
  const values = fields
    .map((field) => toMs(record[field]))
    .filter((value) => typeof value === 'number')
  return values.length ? Math.max(...values) : null
}

/**
 * @param {number} timestampMs
 */
function archiveMonth(timestampMs) {
  return new Date(timestampMs).toISOString().slice(0, 7)
}

/**
 * @param {number} timestampMs
 */
function iso(timestampMs) {
  return new Date(timestampMs).toISOString()
}

/**
 * @param {unknown} value
 */
function normId(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * @param {Map<string, unknown>|Record<string, unknown>|undefined|null} records
 */
function mapEntries(records) {
  if (!records) return []
  if (records instanceof Map) return Array.from(records.entries())
  if (typeof records === 'object' && !Array.isArray(records)) return Object.entries(records)
  return []
}

/**
 * @param {Map<string, unknown>|Record<string, unknown>} records
 * @param {string} id
 */
function deleteRecord(records, id) {
  if (records instanceof Map) records.delete(id)
  else delete records[id]
}

/**
 * @param {object} opts
 * @param {Map<string, unknown>|Record<string, unknown>} [opts.dispatches]
 * @param {string} opts.dispatchDir
 */
function readDispatchEntries({ dispatches, dispatchDir }) {
  const entries = []
  if (dispatches) {
    for (const [fallbackId, rawRecord] of mapEntries(dispatches)) {
      if (!rawRecord || typeof rawRecord !== 'object' || Array.isArray(rawRecord)) continue
      const record = /** @type {Record<string, unknown>} */ (rawRecord)
      const id = normId(record.taskId) || normId(record.id) || fallbackId
      if (!id) continue
      entries.push({
        id,
        record,
        filePath: path.join(dispatchDir, `${safeFileName(id)}.json`),
      })
    }
    return entries
  }

  if (!fs.existsSync(dispatchDir)) return entries
  for (const file of fs.readdirSync(dispatchDir)) {
    if (!file.endsWith('.json')) continue
    const filePath = path.join(dispatchDir, file)
    const parsed = safeJsonParse(fs.readFileSync(filePath, 'utf8'), null)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
    const record = /** @type {Record<string, unknown>} */ (parsed)
    const id = normId(record.taskId) || normId(record.id) || path.basename(file, '.json')
    if (!id) continue
    entries.push({ id, record, filePath })
  }
  return entries
}

/**
 * @param {Record<string, unknown>} record
 */
function dispatchTimestamp(record) {
  return latestTimestamp(record, ['updatedAt', 'finishedAt', 'startedAt', 'createdAt'])
}

/**
 * @param {object} opts
 * @param {{id: string, record: Record<string, unknown>, filePath?: string}[]} opts.entries
 * @param {number} opts.now
 * @param {number} opts.retentionDays
 * @param {number} opts.minKeep
 * @param {Iterable<string>} [opts.excludeIds]
 */
function planDispatchEntries({ entries, now, retentionDays, minKeep, excludeIds = [] }) {
  const cutoffMs = now - retentionDays * MS_PER_DAY
  const excluded = new Set(Array.from(excludeIds).filter(Boolean))
  const sorted = entries
    .map((entry) => ({
      ...entry,
      timestampMs: dispatchTimestamp(entry.record),
    }))
    .sort((a, b) => {
      const at = typeof a.timestampMs === 'number' ? a.timestampMs : 0
      const bt = typeof b.timestampMs === 'number' ? b.timestampMs : 0
      if (bt !== at) return bt - at
      return a.id.localeCompare(b.id)
    })
  const keepIds = new Set(sorted.slice(0, minKeep).map((entry) => entry.id))
  const archiveEntries = sorted.filter((entry) => (
    typeof entry.timestampMs === 'number'
    && entry.timestampMs < cutoffMs
    && !keepIds.has(entry.id)
    && !excluded.has(entry.id)
  ))
  /** @type {Record<string, string[]>} */
  const archiveByMonth = {}
  for (const entry of archiveEntries) {
    const month = archiveMonth(/** @type {number} */ (entry.timestampMs))
    archiveByMonth[month] ||= []
    archiveByMonth[month].push(entry.id)
  }
  return {
    kind: 'dispatch',
    retentionDays,
    minKeep,
    cutoffAt: iso(cutoffMs),
    scannedCount: entries.length,
    keepCount: entries.length - archiveEntries.length,
    archiveCount: archiveEntries.length,
    archiveIds: archiveEntries.map((entry) => entry.id),
    archiveByMonth,
    archiveEntries,
  }
}

/**
 * @param {object} opts
 * @param {Map<string, unknown>|Record<string, unknown>} [opts.dispatches]
 * @param {string} opts.dispatchDir
 * @param {string} [opts.dataRoot]
 * @param {number} [opts.retentionDays]
 * @param {number} [opts.minKeep]
 * @param {number} [opts.now]
 * @param {boolean} [opts.dryRun]
 * @param {Iterable<string>} [opts.excludeIds]
 * @param {(record: unknown) => Record<string, unknown>} [opts.serializeDispatch]
 */
export function rotateDispatchRetention({
  dispatches,
  dispatchDir,
  dataRoot = path.dirname(dispatchDir),
  retentionDays = DEFAULT_DISPATCH_RETENTION_DAYS,
  minKeep = DEFAULT_DISPATCH_RETENTION_MIN_KEEP,
  now = Date.now(),
  dryRun = false,
  excludeIds = [],
  serializeDispatch = (record) => /** @type {Record<string, unknown>} */ (record),
}) {
  if (!dryRun) ensureDir(dispatchDir)
  const entries = readDispatchEntries({ dispatches, dispatchDir })
  const plan = planDispatchEntries({ entries, now, retentionDays, minKeep, excludeIds })
  if (dryRun) return { ...plan, dryRun: true, mutated: false }

  const dispatchArchives = new Map()
  for (const entry of plan.archiveEntries) {
    const month = archiveMonth(/** @type {number} */ (entry.timestampMs))
    const archivePath = path.join(dataRoot, `dispatches-archive-${month}.json`)
    const archive = dispatchArchives.get(archivePath) || readJsonObject(archivePath)
    archive[entry.id] = serializeDispatch(entry.record)
    dispatchArchives.set(archivePath, archive)
  }
  for (const [archivePath, archive] of dispatchArchives) {
    writeJsonObject(archivePath, archive)
  }
  for (const entry of plan.archiveEntries) {
    if (entry.filePath && fs.existsSync(entry.filePath)) fs.unlinkSync(entry.filePath)
    if (dispatches) deleteRecord(dispatches, entry.id)
  }
  lastRotationAt = iso(now)
  return { ...plan, dryRun: false, mutated: plan.archiveCount > 0 }
}

/**
 * @param {Record<string, unknown>} task
 */
function shouldArchiveTask(task, cutoffMs) {
  const completedAt = toMs(task.completedAt)
  return task.status === 'completed'
    && typeof completedAt === 'number'
    && completedAt < cutoffMs
}

/**
 * @param {object} opts
 * @param {Map<string, unknown>|Record<string, unknown>} opts.tasks
 * @param {string} opts.dataRoot
 * @param {number} [opts.archiveDays]
 * @param {number} [opts.now]
 * @param {boolean} [opts.dryRun]
 */
export function rotateTaskArchive({
  tasks,
  dataRoot,
  archiveDays = DEFAULT_TASK_ARCHIVE_DAYS,
  now = Date.now(),
  dryRun = false,
}) {
  if (!dryRun) ensureDir(dataRoot)
  const cutoffMs = now - archiveDays * MS_PER_DAY
  const archiveEntries = []
  for (const [fallbackId, rawTask] of mapEntries(tasks)) {
    if (!rawTask || typeof rawTask !== 'object' || Array.isArray(rawTask)) continue
    const task = /** @type {Record<string, unknown>} */ (rawTask)
    const id = normId(task.id) || fallbackId
    if (!id || !shouldArchiveTask(task, cutoffMs)) continue
    const completedAt = /** @type {number} */ (toMs(task.completedAt))
    archiveEntries.push({ id, task, completedAt })
  }
  archiveEntries.sort((a, b) => a.completedAt - b.completedAt || a.id.localeCompare(b.id))
  /** @type {Record<string, string[]>} */
  const archiveByMonth = {}
  for (const entry of archiveEntries) {
    const month = archiveMonth(entry.completedAt)
    archiveByMonth[month] ||= []
    archiveByMonth[month].push(entry.id)
  }
  const plan = {
    kind: 'task',
    archiveDays,
    cutoffAt: iso(cutoffMs),
    scannedCount: mapEntries(tasks).length,
    keepCount: mapEntries(tasks).length - archiveEntries.length,
    archiveCount: archiveEntries.length,
    archiveIds: archiveEntries.map((entry) => entry.id),
    archiveByMonth,
    archiveEntries,
  }
  if (dryRun) return { ...plan, dryRun: true, mutated: false }

  const taskArchives = new Map()
  for (const entry of archiveEntries) {
    const month = archiveMonth(entry.completedAt)
    const archivePath = path.join(dataRoot, `tasks-archive-${month}.json`)
    const archive = taskArchives.get(archivePath) || readJsonObject(archivePath)
    archive[entry.id] = entry.task
    taskArchives.set(archivePath, archive)
  }
  for (const [archivePath, archive] of taskArchives) {
    writeJsonObject(archivePath, archive)
  }
  for (const entry of archiveEntries) deleteRecord(tasks, entry.id)
  lastRotationAt = iso(now)
  return { ...plan, dryRun: false, mutated: archiveEntries.length > 0 }
}

/**
 * @param {object} opts
 * @param {Map<string, unknown>|Record<string, unknown>} opts.dispatches
 * @param {string} opts.dispatchDir
 * @param {string} opts.dataRoot
 * @param {NodeJS.ProcessEnv|Record<string, string|undefined>} [opts.env]
 * @param {() => number} [opts.now]
 * @param {(message: string) => void} [opts.log]
 * @param {() => Iterable<string>} [opts.excludeIds]
 * @param {(record: unknown) => Record<string, unknown>} [opts.serializeDispatch]
 * @param {(plan: ReturnType<typeof rotateDispatchRetention>) => void} [opts.afterRun]
 */
export function createDispatchRetentionScheduler({
  dispatches,
  dispatchDir,
  dataRoot,
  env = process.env,
  now = () => Date.now(),
  log = () => {},
  excludeIds = () => [],
  serializeDispatch,
  afterRun = () => {},
}) {
  const config = readDispatchRetentionConfig(env)
  let timer = null
  const runOnce = (overrides = {}) => {
    const plan = rotateDispatchRetention({
      dispatches,
      dispatchDir,
      dataRoot,
      retentionDays: config.retentionDays,
      minKeep: config.minKeep,
      now: now(),
      excludeIds: excludeIds(),
      serializeDispatch,
      ...overrides,
    })
    if (!plan.dryRun && plan.archiveCount > 0) {
      log(`Dispatch retention archived ${plan.archiveCount} record(s) through ${plan.cutoffAt}`)
    }
    afterRun(plan)
    return plan
  }
  const start = () => {
    if (timer) return timer
    timer = setInterval(runOnce, config.intervalHours * MS_PER_HOUR)
    timer.unref?.()
    return timer
  }
  const stop = () => {
    if (!timer) return
    clearInterval(timer)
    timer = null
  }
  return { config, runOnce, start, stop }
}

/**
 * @param {object} opts
 * @param {Map<string, unknown>|Record<string, unknown>} opts.tasks
 * @param {string} opts.dataRoot
 * @param {NodeJS.ProcessEnv|Record<string, string|undefined>} [opts.env]
 * @param {() => number} [opts.now]
 * @param {(message: string) => void} [opts.log]
 * @param {() => void} [opts.persistTasks]
 * @param {(plan: ReturnType<typeof rotateTaskArchive>) => void} [opts.afterRun]
 */
export function createTaskArchiveScheduler({
  tasks,
  dataRoot,
  env = process.env,
  now = () => Date.now(),
  log = () => {},
  persistTasks = () => {},
  afterRun = () => {},
}) {
  const config = readTaskArchiveConfig(env)
  let timer = null
  const runOnce = (overrides = {}) => {
    const plan = rotateTaskArchive({
      tasks,
      dataRoot,
      archiveDays: config.archiveDays,
      now: now(),
      ...overrides,
    })
    if (!plan.dryRun && plan.archiveCount > 0) {
      persistTasks()
      log(`Task archive rotation moved ${plan.archiveCount} completed task(s) through ${plan.cutoffAt}`)
    }
    afterRun(plan)
    return plan
  }
  const start = () => {
    if (timer) return timer
    timer = setInterval(runOnce, config.intervalHours * MS_PER_HOUR)
    timer.unref?.()
    return timer
  }
  const stop = () => {
    if (!timer) return
    clearInterval(timer)
    timer = null
  }
  return { config, runOnce, start, stop }
}

/**
 * @param {string} dataRoot
 */
export function listArchivedMonths(dataRoot) {
  if (!fs.existsSync(dataRoot)) return []
  const months = new Set()
  for (const file of fs.readdirSync(dataRoot)) {
    const dispatchMatch = file.match(DISPATCH_ARCHIVE_RE)
    const taskMatch = file.match(TASK_ARCHIVE_RE)
    const month = dispatchMatch?.[1] || taskMatch?.[1]
    if (month) months.add(month)
  }
  return Array.from(months).sort()
}

export function getLastRetentionRotationAt() {
  return lastRotationAt
}

/**
 * @param {object} opts
 * @param {string} opts.dataRoot
 * @param {number} opts.dispatchCount
 * @param {number} opts.taskCount
 * @param {string|null} [opts.lastRotationAt]
 */
export function buildRetentionStatus({
  dataRoot,
  dispatchCount,
  taskCount,
  lastRotationAt: lastRotation = getLastRetentionRotationAt(),
}) {
  return {
    dispatchCount,
    taskCount,
    archivedMonths: listArchivedMonths(dataRoot),
    lastRotationAt: lastRotation,
  }
}

/**
 * Convenience for CLI reporting.
 *
 * @param {object} opts
 * @param {string} opts.dataRoot
 * @param {string} opts.dispatchDir
 * @param {string} opts.tasksPath
 * @param {NodeJS.ProcessEnv|Record<string, string|undefined>} [opts.env]
 * @param {number} [opts.now]
 */
export function buildRetentionDryRunReport({
  dataRoot,
  dispatchDir,
  tasksPath,
  env = process.env,
  now = Date.now(),
}) {
  const dispatchConfig = readDispatchRetentionConfig(env)
  const taskConfig = readTaskArchiveConfig(env)
  const tasks = readJsonObject(tasksPath)
  return {
    dispatch: rotateDispatchRetention({
      dispatchDir,
      dataRoot,
      retentionDays: dispatchConfig.retentionDays,
      minKeep: dispatchConfig.minKeep,
      now,
      dryRun: true,
    }),
    tasks: rotateTaskArchive({
      tasks,
      dataRoot,
      archiveDays: taskConfig.archiveDays,
      now,
      dryRun: true,
    }),
    status: buildRetentionStatus({
      dataRoot,
      dispatchCount: fs.existsSync(dispatchDir)
        ? fs.readdirSync(dispatchDir).filter((file) => file.endsWith('.json')).length
        : 0,
      taskCount: Object.keys(tasks).length,
    }),
  }
}
