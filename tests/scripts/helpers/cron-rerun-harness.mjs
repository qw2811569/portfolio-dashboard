// @ts-check
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

const WORKER_PATH = path.resolve(process.cwd(), 'tests/fixtures/cron-rerun-kill-worker.mjs')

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
      ? path.join(path.dirname(dataRoot), `kill-signal-${Date.now()}-${Math.random().toString(36).slice(2)}.json`)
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

  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk) => {
    stdout += String(chunk)
  })
  child.stderr.on('data', (chunk) => {
    stderr += String(chunk)
  })

  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }))
  })

  let killInfo = null
  if (killAfterWrite > 0) {
    const deadline = Date.now() + 20_000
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

const TIMESTAMP_KEYS = new Set([
  'finishedAt',
  'generatedAt',
  'exportedAt',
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
  'runId',
  'time',
  'id',
  'checksum',
  'manifestChecksum',
  'sizeBytes',
  'fixedContentFingerprint',
  'requestStartedAt',
  'requestFinishedAt',
  'rowBindingHash',
  'updatedAt',
])

function stripVolatileValue(value, key = '') {
  if (TIMESTAMP_KEYS.has(key)) return '<VOLATILE>'
  if (Array.isArray(value)) {
    return value.map((item) => stripVolatileValue(item))
  }
  if (value && typeof value === 'object') {
    const out = {}
    for (const k of Object.keys(value).sort()) {
      out[k] = stripVolatileValue(value[k], k)
    }
    return out
  }
  return value
}

/**
 * Snapshot all non-lock, non-tmp files under `dataRoot` into a sorted map of
 * relativePath -> normalized content (with timestamps/runIds masked).
 */
export function snapshotDataTree(
  dataRoot,
  { ignorePaths = [], normalizeAnalysisHistoryKeys = false } = {}
) {
  const ignoreSet = new Set(ignorePaths)
  const tree = {}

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

      const mapKey = normalizeAnalysisHistoryKeys
        ? rel.replace(
            /^(analysis-history__\d{4}__\d{2}__\d{2}-)\d+(\.json)$/,
            '$1<ID>$2'
          )
        : rel

      const raw = readFileSync(full, 'utf8')
      if (rel.endsWith('.json')) {
        tree[mapKey] = stripVolatileValue(JSON.parse(raw))
      } else if (rel.endsWith('.jsonl')) {
        tree[mapKey] = raw
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => stripVolatileValue(JSON.parse(line)))
      } else if (rel.endsWith('.txt')) {
        tree[mapKey] = '<TEXT_TIMESTAMP>'
      } else {
        tree[mapKey] = raw
      }
    }
  }

  walk(dataRoot)
  return Object.fromEntries(Object.keys(tree).sort().map((key) => [key, tree[key]]))
}
