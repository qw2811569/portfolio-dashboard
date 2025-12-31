import fs from 'node:fs'
import path from 'node:path'
import dns from 'node:dns/promises'
import net from 'node:net'
import { spawn, spawnSync } from 'node:child_process'
import { blobPut } from '../../api/_lib/vercel-blob-store.js'
import { redactSecrets } from './redact-secrets.mjs'
import { createDispatchRetentionScheduler } from '../lib/retention.mjs'

const LOG_BATCH_INTERVAL_MS = 400
const MAX_LOG_LINES = 2000
const MAX_RECENT_LINES = 120
const DEFAULT_MAX_LOG_LINE_BYTES = 8 * 1024
const DEFAULT_MAX_LOG_BATCH_BYTES = 64 * 1024
const DEFAULT_DISPATCH_TIMEOUT_MS = 30 * 60 * 1000
const DEFAULT_ARTIFACT_UPLOAD_TIMEOUT_MS = 15 * 1000
const DEFAULT_CALLBACK_TIMEOUT_MS = 10 * 1000
const DISPATCH_KILL_GRACE_MS = 5000

function stripAnsi(str) {
  return str.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
    .replace(/\x1b\][^\x07]*\x07/g, '')
    .replace(/[\x00-\x09\x0b\x0c\x0e-\x1f]/g, '')
}

function norm(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function clipWords(value, limit = 250) {
  const words = String(value || '').trim().split(/\s+/).filter(Boolean)
  if (words.length <= limit) return words.join(' ')
  return `${words.slice(0, limit).join(' ')}...`
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
}

function safeFileName(value) {
  return String(value || 'dispatch').replace(/[^a-zA-Z0-9._-]/g, '_')
}

function safeJsonParse(raw, fallback = null) {
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

function readPositiveMs(value, fallback) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function readPositiveInteger(value, fallback) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback
}

async function withTimeout(promise, timeoutMs, message) {
  let timer = null
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function collectChangedFiles(workspaceRoot, baseline = []) {
  const result = spawnSync('git', ['status', '--short'], {
    cwd: workspaceRoot,
    encoding: 'utf8',
  })
  if (result.status !== 0) return []
  const before = new Set(baseline)
  return result.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.slice(3).trim())
    .filter((file) => file && !before.has(file))
    .filter((file) => !file.startsWith('agent-bridge-standalone/data/dispatches'))
}

function readGitStatusBaseline(workspaceRoot) {
  const result = spawnSync('git', ['status', '--short'], {
    cwd: workspaceRoot,
    encoding: 'utf8',
  })
  if (result.status !== 0) return []
  return result.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.slice(3).trim())
    .filter(Boolean)
}

function readHeadCommit(workspaceRoot) {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd: workspaceRoot,
    encoding: 'utf8',
  })
  return result.status === 0 ? result.stdout.trim() : ''
}

function buildCommand(agent, brief, env) {
  const geminiModel = norm(env.GEMINI_MODEL) || 'gemini-2.5-flash'
  switch (agent) {
    case 'codex':
      return {
        command: 'codex',
        // `--ephemeral` 不寫 session rollout 到 ~/.codex/sessions。2026-08-27 實測：
        // 帶旗標 14→14 個檔（差 0），不帶 14→15（差 +1）。這條路徑漏掉的話，
        // remote dispatch 每一輪都在累積——`~/.codex/sessions` 當時已經 1.6G。
        args: [
          'exec',
          '--dangerously-bypass-approvals-and-sandbox',
          '--skip-git-repo-check',
          ...(norm(env.CODEX_KEEP_SESSION) === '1' ? [] : ['--ephemeral']),
          '-',
        ],
        stdin: brief,
      }
    case 'qwen':
      return {
        command: 'qwen',
        args: ['--auth-type', 'qwen-oauth', '-y', '-p', brief],
        stdin: '',
      }
    case 'gemini':
      return {
        command: 'gemini',
        args: ['-m', geminiModel, '-p', brief],
        stdin: '',
      }
    default:
      throw new Error(`Unsupported agent: ${agent}`)
  }
}

function extractTaggedValue(lines, prefix) {
  const upper = prefix.toUpperCase()
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = String(lines[i] || '').trim()
    if (line.toUpperCase().startsWith(`${upper}:`)) {
      return line.slice(prefix.length + 1).trim()
    }
  }
  return ''
}

function summarizeLines(lines) {
  const joined = lines.slice(-80).join('\n')
  const paragraphs = joined
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !/^(>|\$|❯|warning:|note:)/i.test(line))
  if (!paragraphs.length) return ''
  return clipWords(paragraphs.slice(-8).join(' '), 250)
}

function inferVerdict(exitCode, lines) {
  const explicit = extractTaggedValue(lines, 'VERDICT').toLowerCase()
  if (['shipped', 'blocked', 'failed'].includes(explicit)) return explicit
  const tail = lines.slice(-30).join('\n').toLowerCase()
  if (/\bblocked\b/.test(tail)) return 'blocked'
  if (exitCode === 0) return 'shipped'
  return 'failed'
}

function parseAllowedCallbackOrigins(raw) {
  const origins = new Set()
  for (const entry of String(raw || '').split(',')) {
    const value = entry.trim()
    if (!value) continue
    try {
      const parsed = new URL(value)
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        origins.add(parsed.origin)
      }
    } catch {}
  }
  return origins
}

function normalizeIpAddress(value) {
  let host = String(value || '').trim().toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  const zoneIndex = host.indexOf('%')
  if (zoneIndex >= 0) host = host.slice(0, zoneIndex)
  if (host.startsWith('::ffff:')) {
    const mapped = host.slice('::ffff:'.length)
    if (net.isIP(mapped) === 4) return mapped
  }
  return host
}

function isPrivateOrLinkLocalIp(value) {
  const ip = normalizeIpAddress(value)
  const family = net.isIP(ip)
  if (family === 4) {
    const octets = ip.split('.').map((part) => Number(part))
    if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part))) return true
    const [a, b] = octets
    return a === 10
      || a === 127
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
  }
  if (family === 6) {
    if (ip === '::1' || ip === '::') return true
    const firstHextet = parseInt(ip.split(':')[0] || '0', 16)
    if (!Number.isFinite(firstHextet)) return true
    return (firstHextet & 0xffc0) === 0xfe80
      || (firstHextet & 0xfe00) === 0xfc00
  }
  return true
}

async function assertCallbackHostIsPublic(hostname) {
  const host = normalizeIpAddress(hostname)
  if (net.isIP(host)) {
    if (isPrivateOrLinkLocalIp(host)) throw new Error('callback host resolves to a private/link-local address')
    return
  }
  const records = await dns.lookup(host, { all: true, verbatim: true })
  if (!records.length) throw new Error('callback host did not resolve')
  for (const record of records) {
    if (isPrivateOrLinkLocalIp(record.address)) {
      throw new Error('callback host resolves to a private/link-local address')
    }
  }
}

async function validateCallbackUrl(url, allowedOrigins) {
  if (!allowedOrigins.size) {
    throw new Error('callback origin is not allowed: BRIDGE_CALLBACK_ALLOWED_ORIGINS is empty')
  }
  let parsed = null
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('callback URL is invalid')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('callback URL must use http or https')
  }
  // URL.origin includes the scheme, so http only passes when it is explicitly allowlisted.
  if (!allowedOrigins.has(parsed.origin)) {
    throw new Error('callback origin is not allowed')
  }
  if (parsed.username || parsed.password) {
    throw new Error('callback URL must not include credentials')
  }
  await assertCallbackHostIsPublic(parsed.hostname)
  return parsed.toString()
}

async function postCallback(url, payload, { allowedOrigins, timeoutMs }) {
  const callbackUrl = await validateCallbackUrl(url, allowedOrigins)
  const controller = new AbortController()
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  timeout.unref?.()
  let response = null
  try {
    response = await fetch(callbackUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
  } catch (error) {
    if (timedOut) throw new Error(`callback timed out after ${timeoutMs}ms`)
    throw error
  } finally {
    clearTimeout(timeout)
  }
  if (!response.ok) {
    throw new Error(`callback failed (${response.status})`)
  }
}

function truncateToBytes(value, maxBytes) {
  const text = String(value || '')
  const originalBytes = Buffer.byteLength(text, 'utf8')
  if (originalBytes <= maxBytes) return text
  const chars = Array.from(text)
  let best = `[truncated ${originalBytes}B]`
  let low = 0
  let high = chars.length
  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    const prefix = chars.slice(0, mid).join('')
    const prefixBytes = Buffer.byteLength(prefix, 'utf8')
    const marker = `[truncated ${originalBytes - prefixBytes}B]`
    const candidate = prefix ? `${prefix} ${marker}` : marker
    if (Buffer.byteLength(candidate, 'utf8') <= maxBytes) {
      best = candidate
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return best
}

function byteLength(value) {
  return Buffer.byteLength(String(value || ''), 'utf8')
}

async function uploadArtifact(blobToken, key, payload) {
  if (!blobToken) return { blobKey: '', blobUrl: '' }
  const result = await blobPut(key, JSON.stringify(payload, null, 2), {
    access: 'public',
    addRandomSuffix: false,
    // P1: re-dispatching the same taskId should refresh the stable artifact key.
    allowOverwrite: true,
    contentType: 'application/json',
    token: blobToken,
  })
  return { blobKey: key, blobUrl: result.url }
}

async function uploadArtifactWithTimeout(blobToken, key, payload, timeoutMs) {
  if (!blobToken) return { blobKey: '', blobUrl: '' }
  return withTimeout(
    uploadArtifact(blobToken, key, payload),
    timeoutMs,
    `blob upload timed out after ${timeoutMs}ms`,
  )
}

function serializeDispatch(run) {
  return {
    taskId: run.taskId,
    agent: run.agent,
    status: run.status,
    startedAt: run.startedAt,
    updatedAt: run.updatedAt,
    finishedAt: run.finishedAt,
    durationSec: run.durationSec,
    verdict: run.verdict,
    done: run.done,
    summary_250words: run.summary_250words,
    next_step: run.next_step,
    changed_files: run.changed_files,
    commit_hash: run.commit_hash,
    blob_key: run.blob_key,
    blob_url: run.blob_url,
    callback: run.callback,
    callbackDelivered: run.callbackDelivered,
    exitCode: run.exitCode,
    logLineCount: run.logLines.length,
    recentLines: run.logLines.slice(-MAX_RECENT_LINES),
    error: run.error,
  }
}

export function createLlmDispatcher({
  workspaceRoot,
  dataRoot,
  broadcast,
  log,
  env = process.env,
  spawnImpl = spawn,
  retentionEnabled = true,
}) {
  const dispatches = new Map()
  const activeProcesses = new Map()
  const localDispatchDir = path.join(dataRoot, 'dispatches')
  const allowedCallbackOrigins = parseAllowedCallbackOrigins(env.BRIDGE_CALLBACK_ALLOWED_ORIGINS)
  const callbackTimeoutMs = readPositiveMs(env.BRIDGE_CALLBACK_TIMEOUT_MS, DEFAULT_CALLBACK_TIMEOUT_MS)
  const maxLogBatchBytes = readPositiveInteger(env.BRIDGE_MAX_LOG_BATCH_BYTES, DEFAULT_MAX_LOG_BATCH_BYTES)
  const maxLogLineBytes = Math.min(
    readPositiveInteger(env.BRIDGE_MAX_LOG_LINE_BYTES, DEFAULT_MAX_LOG_LINE_BYTES),
    maxLogBatchBytes,
  )
  ensureDir(localDispatchDir)

  function persistDispatch(run) {
    fs.writeFileSync(
      path.join(localDispatchDir, `${safeFileName(run.taskId)}.json`),
      JSON.stringify(serializeDispatch(run), null, 2),
    )
  }

  for (const file of fs.readdirSync(localDispatchDir)) {
    if (!file.endsWith('.json')) continue
    const parsed = safeJsonParse(fs.readFileSync(path.join(localDispatchDir, file), 'utf8'))
    if (parsed?.taskId) {
      dispatches.set(parsed.taskId, {
        ...parsed,
        logLines: Array.isArray(parsed.recentLines) ? parsed.recentLines.slice(-MAX_LOG_LINES) : [],
        gitStatusBaseline: [],
      })
    }
  }

  const dispatchRetentionScheduler = createDispatchRetentionScheduler({
    dispatches,
    dispatchDir: localDispatchDir,
    dataRoot,
    env,
    log,
    excludeIds: () => activeProcesses.keys(),
    serializeDispatch,
    afterRun: (plan) => {
      if (!plan.dryRun && plan.archiveCount > 0) broadcastSnapshot()
    },
  })
  if (retentionEnabled) {
    dispatchRetentionScheduler.runOnce()
    dispatchRetentionScheduler.start()
  }

  function broadcastSnapshot() {
    broadcast({
      type: 'worker:dispatches',
      dispatches: Array.from(dispatches.values())
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
        .map(serializeDispatch),
    })
  }

  async function finalizeRun(run, { exitCode = null, error = '' } = {}) {
    run.updatedAt = Date.now()
    run.finishedAt = run.updatedAt
    run.durationSec = Math.max(0, Math.round((run.finishedAt - run.startedAt) / 1000))
    run.exitCode = exitCode
    run.done = true
    run.status = exitCode === 0 ? 'completed' : 'failed'
    run.error = norm(error)
    run.verdict = inferVerdict(exitCode, run.logLines)
    run.summary_250words = clipWords(
      extractTaggedValue(run.logLines, 'SUMMARY_250WORDS')
        || extractTaggedValue(run.logLines, 'SUMMARY')
        || summarizeLines(run.logLines),
      250,
    )
    run.next_step = extractTaggedValue(run.logLines, 'NEXT_STEP')
    run.changed_files = collectChangedFiles(workspaceRoot, run.gitStatusBaseline)
    run.commit_hash = readHeadCommit(workspaceRoot)

    const artifactKey = `llm-dispatches/${run.taskId}.json`
    const artifactPayload = {
      taskId: run.taskId,
      agent: run.agent,
      brief: redactSecrets(run.brief),
      done: run.done,
      verdict: run.verdict,
      summary_250words: run.summary_250words,
      next_step: run.next_step,
      changed_files: run.changed_files,
      commit_hash: run.commit_hash,
      duration_sec: run.durationSec,
      started_at: new Date(run.startedAt).toISOString(),
      finished_at: new Date(run.finishedAt).toISOString(),
      exit_code: run.exitCode,
      callback: run.callback,
      error: run.error,
      log_lines: run.logLines,
    }

    persistDispatch(run)
    dispatches.set(run.taskId, run)
    broadcast({
      type: 'worker:completed',
      dispatch: serializeDispatch(run),
    })
    broadcastSnapshot()

    try {
      const uploaded = await uploadArtifactWithTimeout(
        env.BLOB_READ_WRITE_TOKEN || env.PUB_BLOB_READ_WRITE_TOKEN || '',
        artifactKey,
        artifactPayload,
        readPositiveMs(env.DISPATCH_ARTIFACT_UPLOAD_TIMEOUT_MS, DEFAULT_ARTIFACT_UPLOAD_TIMEOUT_MS),
      )
      run.blob_key = uploaded.blobKey
      run.blob_url = uploaded.blobUrl
      if (run.blob_key || run.blob_url) {
        run.updatedAt = Date.now()
        persistDispatch(run)
        broadcast({
          type: 'worker:completed',
          dispatch: serializeDispatch(run),
        })
        broadcastSnapshot()
      }
    } catch (blobError) {
      run.error = run.error || `blob upload failed: ${blobError.message}`
      run.updatedAt = Date.now()
      persistDispatch(run)
      broadcast({
        type: 'worker:completed',
        dispatch: serializeDispatch(run),
      })
      broadcastSnapshot()
      log(`Dispatcher blob upload failed for ${run.taskId}: ${blobError.message}`)
    }

    if (run.callback) {
      const payload = {
        taskId: run.taskId,
        agent: run.agent,
        done: run.done,
        verdict: run.verdict,
        summary_250words: run.summary_250words,
        changed_files: run.changed_files,
        commit_hash: run.commit_hash,
        blob_key: run.blob_key,
        duration_sec: run.durationSec,
        next_step: run.next_step,
      }
      try {
        await postCallback(run.callback, payload, {
          allowedOrigins: allowedCallbackOrigins,
          timeoutMs: callbackTimeoutMs,
        })
        run.callbackDelivered = true
        run.updatedAt = Date.now()
        persistDispatch(run)
        broadcastSnapshot()
      } catch (callbackError) {
        run.callbackDelivered = false
        run.error = run.error || callbackError.message
        run.updatedAt = Date.now()
        persistDispatch(run)
        broadcastSnapshot()
        log(`Dispatcher callback failed for ${run.taskId}: ${callbackError.message}`)
      }
    }
  }

  function getDispatch(taskId) {
    return taskId && dispatches.get(taskId) ? serializeDispatch(dispatches.get(taskId)) : null
  }

  function listDispatches() {
    return Array.from(dispatches.values())
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .map(serializeDispatch)
  }

  async function dispatch({ agent, brief, taskId, callback = '' }) {
    const safeAgent = norm(agent).toLowerCase()
    const safeTaskId = norm(taskId) || `dispatch-${Date.now()}`
    const safeBrief = String(brief || '').trim()
    if (!safeBrief) return { ok: false, error: 'brief is required' }
    if (!['codex', 'qwen', 'gemini'].includes(safeAgent)) return { ok: false, error: 'unsupported agent' }
    if (activeProcesses.has(safeTaskId)) return { ok: false, error: 'task already running' }

    const cmd = buildCommand(safeAgent, safeBrief, env)
    const run = {
      taskId: safeTaskId,
      agent: safeAgent,
      brief: safeBrief,
      callback: norm(callback),
      callbackDelivered: false,
      status: 'running',
      done: false,
      verdict: '',
      summary_250words: '',
      next_step: '',
      changed_files: [],
      commit_hash: '',
      blob_key: '',
      blob_url: '',
      startedAt: Date.now(),
      updatedAt: Date.now(),
      finishedAt: null,
      durationSec: null,
      exitCode: null,
      error: '',
      logLines: [],
      gitStatusBaseline: readGitStatusBaseline(workspaceRoot),
    }

    dispatches.set(safeTaskId, run)
    persistDispatch(run)
    broadcast({
      type: 'worker:dispatched',
      dispatch: serializeDispatch(run),
      command: {
        program: cmd.command,
        argCount: cmd.args.length,
      },
    })
    broadcastSnapshot()

    let logBatch = []
    let logBatchBytes = 0
    let flushTimer = null
    let timeoutTimer = null
    let killTimer = null
    let finalized = false
    let timedOut = false
    let child = null
    const flushLogs = () => {
      flushTimer = null
      if (!logBatch.length) return
      broadcast({
        type: 'worker:log',
        taskId: safeTaskId,
        agent: safeAgent,
        lines: logBatch,
        timestamp: Date.now(),
      })
      logBatch = []
      logBatchBytes = 0
    }
    const queueLogLines = (chunk) => {
      if (finalized) return
      const cleaned = stripAnsi(String(chunk || ''))
      if (!cleaned.trim()) return
      const lines = cleaned
        .split('\n')
        .map((line) => line.trimEnd())
        .map((line) => redactSecrets(line))
        .map((line) => truncateToBytes(line, maxLogLineBytes))
        .filter((line) => line.trim())
      if (!lines.length) return
      run.logLines.push(...lines)
      if (run.logLines.length > MAX_LOG_LINES) {
        run.logLines.splice(0, run.logLines.length - MAX_LOG_LINES)
      }
      run.updatedAt = Date.now()
      for (const line of lines) {
        const lineBytes = byteLength(line)
        if (logBatch.length && logBatchBytes + lineBytes > maxLogBatchBytes) flushLogs()
        logBatch.push(line)
        logBatchBytes += lineBytes
        if (logBatchBytes >= maxLogBatchBytes) flushLogs()
      }
      if (!flushTimer) flushTimer = setTimeout(flushLogs, LOG_BATCH_INTERVAL_MS)
    }
    const clearKillTimer = () => {
      if (!killTimer) return
      clearTimeout(killTimer)
      killTimer = null
    }
    const childHasExited = () => !child || child.exitCode !== null || child.signalCode !== null
    const finishOnce = async ({ exitCode = null, error = '', keepKillTimer = false } = {}) => {
      if (finalized) return
      finalized = true
      if (flushTimer) {
        clearTimeout(flushTimer)
        flushTimer = null
      }
      if (timeoutTimer) {
        clearTimeout(timeoutTimer)
        timeoutTimer = null
      }
      if (!keepKillTimer) clearKillTimer()
      flushLogs()
      activeProcesses.delete(safeTaskId)
      await finalizeRun(run, { exitCode, error })
    }
    const terminateTimedOutChild = async () => {
      timedOut = true
      timeoutTimer = null
      const timeoutError = 'dispatch timed out'
      log(`Dispatcher timed out ${safeAgent} for ${safeTaskId}`)
      if (!childHasExited()) {
        try {
          child.kill('SIGTERM')
        } catch (killError) {
          log(`Dispatcher SIGTERM failed for ${safeTaskId}: ${killError.message}`)
        }
        killTimer = setTimeout(() => {
          killTimer = null
          if (childHasExited()) return
          try {
            child.kill('SIGKILL')
          } catch (killError) {
            log(`Dispatcher SIGKILL failed for ${safeTaskId}: ${killError.message}`)
          }
        }, DISPATCH_KILL_GRACE_MS)
        killTimer.unref?.()
      }
      await finishOnce({ exitCode: -1, error: timeoutError, keepKillTimer: true })
    }

    try {
      child = spawnImpl(cmd.command, cmd.args, {
        cwd: workspaceRoot,
        env: { ...env, TERM: 'xterm-256color' },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      activeProcesses.set(safeTaskId, child)
      log(`Dispatcher started ${safeAgent} for ${safeTaskId}`)

      timeoutTimer = setTimeout(
        () => { void terminateTimedOutChild() },
        readPositiveMs(env.DISPATCH_TIMEOUT_MS, DEFAULT_DISPATCH_TIMEOUT_MS),
      )
      timeoutTimer.unref?.()

      child.stdout?.on('data', queueLogLines)
      child.stderr?.on('data', queueLogLines)
      child.on('error', async (spawnError) => {
        await finishOnce({ exitCode: 1, error: spawnError.message })
      })
      child.on('close', async (code) => {
        clearKillTimer()
        await finishOnce({
          exitCode: timedOut ? -1 : (typeof code === 'number' ? code : 1),
          error: timedOut ? 'dispatch timed out' : '',
        })
      })
      child.stdin?.on('error', async (stdinError) => {
        if (!childHasExited()) {
          try {
            child.kill('SIGTERM')
          } catch (killError) {
            log(`Dispatcher stdin cleanup failed for ${safeTaskId}: ${killError.message}`)
          }
        }
        await finishOnce({
          exitCode: 1,
          error: stdinError?.message || stdinError?.code || 'stdin write failed',
        })
      })

      if (cmd.stdin) child.stdin.write(cmd.stdin)
      child.stdin.end()

      return { ok: true, dispatch: serializeDispatch(run) }
    } catch (error) {
      if (!childHasExited()) {
        try {
          child.kill('SIGTERM')
        } catch (killError) {
          log(`Dispatcher cleanup failed for ${safeTaskId}: ${killError.message}`)
        }
      }
      await finishOnce({ exitCode: 1, error: error.message })
      return { ok: false, error: error.message, dispatch: serializeDispatch(run) }
    }
  }

  return {
    dispatch,
    getDispatch,
    listDispatches,
    serializeDispatch,
    broadcastSnapshot,
    runRetention: dispatchRetentionScheduler.runOnce,
    stopRetention: dispatchRetentionScheduler.stop,
  }
}
