// @ts-check
import { spawn } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { formatTaipeiDate } from '../../../src/lib/datetime.js'

const WORKER_PATH = path.resolve(process.cwd(), 'tests/fixtures/cron-rerun-kill-worker.mjs')
const activeChildren = new Set()

export function killActiveCronChildren() {
  for (const child of activeChildren) {
    try {
      child.kill('SIGKILL')
    } catch {
      // ignore
    }
  }
  activeChildren.clear()
}

export const FIXED_DAY = '2026-12-30'
export const FIXED_NOW_RUN1 = '2026-12-30T22:15:00+08:00'
export const FIXED_NOW_RUN2 = '2026-12-30T22:16:00+08:00'

export function createIsolatedDataRoot(prefix = 'pd-rerun-') {
  const base = mkdtempSync(path.join(os.tmpdir(), prefix))
  const dataRoot = path.join(base, 'data')
  mkdirSync(dataRoot, { recursive: true })
  return { base, dataRoot }
}

export function writeJsonInRoot(dataRoot, relPath, value) {
  const full = path.join(dataRoot, relPath)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, JSON.stringify(value, null, 2), 'utf8')
}

export function readJsonInRoot(dataRoot, relPath) {
  return JSON.parse(readFileSync(path.join(dataRoot, relPath), 'utf8'))
}

/**
 * Spawn the real cron child process. When `killAfterWrite > 0`, waits for the
 * child's signal file written at exact write N, sends SIGKILL, and returns the
 * captured signal info.
 */
export async function runCronChild({
  job,
  dataRoot,
  workspaceRoot = path.dirname(dataRoot),
  nowIso = FIXED_NOW_RUN1,
  env = {},
  killAfterWrite = 0,
  writeLogFile = '',
}) {
  const signalFile =
    killAfterWrite > 0
      ? path.join(
          path.dirname(dataRoot),
          `kill-signal-${Date.now()}-${Math.random().toString(36).slice(2)}.json`
        )
      : ''

  const child = spawn(process.execPath, [WORKER_PATH, job], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      TZ: 'Asia/Taipei',
      NODE_ENV: 'test',
      PD_STORAGE_LOCAL_ONLY: '1',
      STORAGE_LOCAL_DATA_DIR: dataRoot,
      WORKSPACE_ROOT: workspaceRoot,
      FINMIND_CACHE_DIR: '',
      HOLDINGS_EVIDENCE_DATA_DIR: '',
      CLOSE_PRICE_DATA_DIR: '',
      CRON_LOCK_DIR: '',
      TELEGRAM_BOT_TOKEN: '',
      TELEGRAM_CHAT_ID: '',
      TEST_CRON_JOB: job,
      TEST_FIXED_NOW_ISO: nowIso,
      TEST_KILL_AFTER_WRITE: killAfterWrite > 0 ? String(killAfterWrite) : '',
      TEST_SIGNAL_FILE: signalFile,
      TEST_WRITE_LOG_FILE: writeLogFile,
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  activeChildren.add(child)

  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk) => {
    stdout += String(chunk)
  })
  child.stderr.on('data', (chunk) => {
    stderr += String(chunk)
  })

  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      activeChildren.delete(child)
      resolve({ code, signal })
    })
  })

  let killInfo = null
  if (killAfterWrite > 0) {
    const deadline = Date.now() + 45_000
    let exitedEarly = false
    exitPromise.then(() => {
      exitedEarly = true
    })
    while (!existsSync(signalFile) && !exitedEarly && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 15))
    }
    if (existsSync(signalFile)) {
      killInfo = JSON.parse(readFileSync(signalFile, 'utf8'))
      child.kill('SIGKILL')
    } else if (!exitedEarly) {
      child.kill('SIGKILL')
    }
  }

  const exit = await exitPromise
  return {
    code: exit.code,
    signal: exit.signal,
    stdout,
    stderr,
    killInfo,
  }
}

export function readWriteLog(writeLogFile) {
  if (!existsSync(writeLogFile)) return []
  return readFileSync(writeLogFile, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

// Narrow mask: only genuine timestamps and run-time identifiers.
// Never mask `id`, `sizeBytes`, `fixedContentFingerprint`, or static file checksums.
const TIMESTAMP_KEYS = new Set([
  'finishedAt',
  'generatedAt',
  'exportedAt',
  'fetchedAt',
  'collectedAt',
  'sealedAt',
  'syncedAt',
  'lastSuccessAt',
  'lastAttemptAt',
  'attemptedAt',
  'completedAt',
  'lastCompletedAt',
  'previousSuccessAt',
  'writtenAt',
  'at',
  'ts',
  'time',
  'runId',
  'requestStartedAt',
  'requestFinishedAt',
  'updatedAt',
])

const TIMESTAMP_EMBEDDED_MANIFEST_PATH_RE =
  /^snapshot\/(?:localStorage-checkpoint|benchmark)\/\d{4}-\d{2}-\d{2}\.json$/
const ANALYSIS_HISTORY_FILE_RE =
  /^analysis-history__(?:(\d{4})__(\d{2})__(\d{2})|(\d{4})-(\d{2})-(\d{2}))-(.+)\.json$/
const DATED_TXT_MARKER_RE = /^last-success\/daily-snapshot\/(\d{4}-\d{2}-\d{2})\.txt$/

function normalizeSlashDate(value) {
  const match = String(value || '')
    .trim()
    .match(/^(\d{4})[/-](\d{2})[/-](\d{2})$/)
  return match ? `${match[1]}/${match[2]}/${match[3]}` : ''
}

function collectNonTempDataEntries(dataRoot, ignorePaths = []) {
  const ignoreSet = new Set(ignorePaths)
  const rawEntries = []

  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      const rel = path.relative(dataRoot, full).replace(/\\/g, '/')
      if (entry.isDirectory()) {
        if (rel === 'cron-locks' || entry.name.endsWith('.tmp')) continue
        walk(full)
        continue
      }
      if (
        entry.name.endsWith('.tmp') ||
        entry.name.endsWith('.lock') ||
        entry.name.endsWith('.reclaim') ||
        entry.name.endsWith('.gcsmeta') ||
        entry.name.endsWith('.tombstone')
      ) {
        continue
      }
      if (ignoreSet.has(rel)) continue
      rawEntries.push({ rel, full })
    }
  }

  walk(dataRoot)
  rawEntries.sort((left, right) => left.rel.localeCompare(right.rel))
  return rawEntries
}

/**
 * Bidirectionally verify that every analysis-history report file on disk
 * (both slash-flattened `YYYY__MM__DD-ID.json` and hyphen `YYYY-MM-DD-ID.json`
 * formats, with any non-empty ID) matches its payload (date, id) AND matches
 * `analysis-history-index.json` 1-to-1. A missing index file is treated as an
 * empty index so any unindexed report file on disk throws unless explicitly
 * listed in `allowUnindexed` (and every `allowUnindexed` entry must exist on
 * disk and actually be unindexed).
 */
export function assertAnalysisHistoryTreeConsistent(dataRoot, { allowUnindexed = [] } = {}) {
  const rawEntries = collectNonTempDataEntries(dataRoot)
  const diskReports = []
  const diskDateIdSet = new Set()
  const diskPairByRel = new Map()
  const diskRelByPair = new Map()

  for (const { rel, full } of rawEntries) {
    const match = rel.match(ANALYSIS_HISTORY_FILE_RE)
    if (!match) continue
    const year = match[1] || match[4]
    const month = match[2] || match[5]
    const day = match[3] || match[6]
    const fileId = match[7]
    const fileDate = `${year}/${month}/${day}`
    const prefix = `analysis-history__${year}__${month}__${day}-`
    const parsed = JSON.parse(readFileSync(full, 'utf8'))
    const payloadDate = normalizeSlashDate(parsed?.date || parsed?.marketDate)
    const payloadId = parsed?.id == null ? '' : String(parsed.id)
    if (payloadDate !== fileDate) {
      throw new Error(
        `analysis-history filename date (${fileDate}) does not match payload date (${payloadDate}) in ${rel}`
      )
    }
    if (!fileId || payloadId !== fileId) {
      throw new Error(
        `analysis-history filename id (${fileId}) does not match payload.id (${parsed?.id}) in ${rel}`
      )
    }
    const pair = `${fileDate}|${fileId}`
    if (diskDateIdSet.has(pair)) {
      throw new Error(
        `duplicate analysis-history file for (${pair}): ${rel} conflicts with ${diskRelByPair.get(pair)}`
      )
    }
    diskDateIdSet.add(pair)
    diskPairByRel.set(rel, pair)
    diskRelByPair.set(pair, rel)
    diskReports.push({ rel, fileDate, fileId, prefix })
  }

  const indexEntry = rawEntries.find((item) => item.rel === 'analysis-history-index.json')
  const indexJson = indexEntry ? JSON.parse(readFileSync(indexEntry.full, 'utf8')) : { reports: [] }
  const indexReports = Array.isArray(indexJson?.reports) ? indexJson.reports : []
  const indexDateIdSet = new Set()

  for (const report of indexReports) {
    const rid = report?.id == null ? '' : String(report.id)
    const rdate = normalizeSlashDate(report?.date || report?.marketDate)
    const pair = `${rdate}|${rid}`
    if (!rid || !rdate || !diskDateIdSet.has(pair)) {
      throw new Error(
        `analysis-history-index.json references (${rdate}, id=${rid}) without matching file on disk`
      )
    }
    if (indexDateIdSet.has(pair)) {
      throw new Error(`duplicate analysis-history-index.json entry for (${pair})`)
    }
    indexDateIdSet.add(pair)
  }

  const allowedSet = new Set(allowUnindexed)
  for (const allowedRel of allowedSet) {
    if (!diskPairByRel.has(allowedRel)) {
      throw new Error(`allowUnindexed entry (${allowedRel}) does not exist on disk`)
    }
    const allowedPair = diskPairByRel.get(allowedRel)
    if (indexDateIdSet.has(allowedPair)) {
      throw new Error(`allowUnindexed entry (${allowedRel}) is already present in index`)
    }
  }

  for (const pair of diskDateIdSet) {
    const rel = diskRelByPair.get(pair)
    if (!indexDateIdSet.has(pair) && !allowedSet.has(rel)) {
      throw new Error(
        `analysis-history file (${pair}, ${rel}) exists on disk without a matching entry in analysis-history-index.json`
      )
    }
  }

  return { diskReports, diskDateIdSet, indexDateIdSet }
}

function stripVolatileValue(value, key = '', { reportIdAliases = null } = {}) {
  if (TIMESTAMP_KEYS.has(key)) return '<TIMESTAMP>'
  if (key === 'manifestChecksum' && typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)) {
    return '<MANIFEST_SHA256>'
  }
  if (key === 'id' && reportIdAliases && reportIdAliases.has(String(value))) {
    return reportIdAliases.get(String(value))
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripVolatileValue(item, '', { reportIdAliases }))
  }
  if (value && typeof value === 'object') {
    const out = {}
    const isVolatileManifestFile =
      typeof value.pathname === 'string' && TIMESTAMP_EMBEDDED_MANIFEST_PATH_RE.test(value.pathname)
    for (const k of Object.keys(value).sort()) {
      if (
        k === 'checksum' &&
        isVolatileManifestFile &&
        typeof value[k] === 'string' &&
        /^[0-9a-f]{64}$/.test(value[k])
      ) {
        out[k] = '<TIME_DEPENDENT_SHA256>'
      } else {
        out[k] = stripVolatileValue(value[k], k, { reportIdAliases })
      }
    }
    return out
  }
  return value
}

/**
 * Snapshot all non-lock, non-tmp files under `dataRoot` into `{ fileCount, files }`.
 * When `normalizeAnalysisHistoryKeys` is true, verifies every analysis-history
 * filename's `<id>` matches the payload `id` AND every indexed entry matches a
 * real file id, then maps each distinct file to a unique slot (`#0`, `#1`, …)
 * so duplicate files can never collide or hide behind normalization.
 */
export function snapshotDataTree(
  dataRoot,
  { ignorePaths = [], normalizeAnalysisHistoryKeys = false } = {}
) {
  const rawEntries = collectNonTempDataEntries(dataRoot, ignorePaths)

  // Build deterministic unique aliases for generated analysis-history report IDs
  // after verifying bidirectional (date, id) consistency between disk files and index.
  const reportIdAliases = normalizeAnalysisHistoryKeys ? new Map() : null
  const fileKeyAliases = new Map()

  if (normalizeAnalysisHistoryKeys) {
    const { diskReports } = assertAnalysisHistoryTreeConsistent(dataRoot)
    const slotCountByPrefix = new Map()
    for (const { rel, fileId, prefix } of diskReports) {
      const slot = slotCountByPrefix.get(prefix) || 0
      slotCountByPrefix.set(prefix, slot + 1)
      const alias = `<REPORT_ID:${prefix}${slot}>`
      reportIdAliases.set(fileId, alias)
      fileKeyAliases.set(rel, `${prefix}#${slot}.json`)
    }
  }

  const files = {}
  for (const { rel, full } of rawEntries) {
    const mapKey = fileKeyAliases.get(rel) || rel
    const raw = readFileSync(full, 'utf8')
    if (rel.endsWith('.json')) {
      files[mapKey] = stripVolatileValue(JSON.parse(raw), '', { reportIdAliases })
    } else if (rel.endsWith('.jsonl')) {
      files[mapKey] = raw
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => stripVolatileValue(JSON.parse(line), '', { reportIdAliases }))
    } else if (rel.endsWith('.txt')) {
      const datedMatch = rel.match(DATED_TXT_MARKER_RE)
      if (datedMatch) {
        const expectedDate = datedMatch[1]
        const trimmed = raw.trim()
        const parsedMs = Date.parse(trimmed)
        if (!trimmed || !Number.isFinite(parsedMs)) {
          throw new Error(
            `dated marker ${rel} has invalid timestamp content: ${JSON.stringify(raw)}`
          )
        }
        const actualDate = formatTaipeiDate(new Date(parsedMs))
        if (actualDate !== expectedDate) {
          throw new Error(
            `dated marker ${rel} timestamp (${trimmed} -> ${actualDate}) does not match ${expectedDate}`
          )
        }
        files[mapKey] = `<DATED_MARKER:${expectedDate}>`
      } else {
        files[mapKey] = raw
      }
    } else {
      files[mapKey] = raw
    }
  }

  const sortedFiles = Object.fromEntries(
    Object.keys(files)
      .sort()
      .map((key) => [key, files[key]])
  )
  return {
    fileCount: rawEntries.length,
    files: sortedFiles,
  }
}
