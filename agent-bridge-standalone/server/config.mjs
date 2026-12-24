// @ts-check

import path from 'node:path'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { loadDotEnvLocal } from '../../scripts/vercel-api-server-runtime.mjs'
import { parseRetentionDays } from '../../api/_lib/retention-days.js'

const explicitDeployEnvDir = String(process.env.DEPLOY_ENV_DIR || '').trim()
if (explicitDeployEnvDir) {
  loadDotEnvLocal({ repoDir: path.resolve(explicitDeployEnvDir) })
}

export function readPositiveInteger(value, fallback) {
  return parseRetentionDays(value, fallback, { allowZero: false, integer: true })
}

export const SERVER_MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))
export const STANDALONE_ROOT = path.resolve(SERVER_MODULE_DIR, '..')
export const SERVER_ENTRY_FILE = path.join(STANDALONE_ROOT, 'server.mjs')

/**
 * The launch-entry path, robust to how the process was started.
 *
 * `node server.mjs` — and child_process.spawn('node', [server.mjs]) — gives a clean
 * `process.argv = [execPath, server.mjs]`, so argv[1] is the script.
 *
 * PM2 fork mode does NOT run our script directly. PM2 6.0.14 spawns
 * `node .../lib/ProcessContainerFork.js`, and THAT wrapper overwrites `process.title` to
 * "node <script>" (which is all `/proc/<pid>/cmdline` then shows — the source that misled the first
 * attempt at this fix) and loads the real entry via `import(process.env.pm_exec_path)`. So inside
 * server.mjs `process.argv[1]` is the wrapper, not our script, and the reliable signal for "what PM2
 * was told to run" is `process.env.pm_exec_path`. Verified on jcv-dev 2026-07-16: the agent-bridge
 * process's environ had `pm_exec_path=…/agent-bridge-standalone/server.mjs`.
 *
 * With argv[1]=wrapper, the old `argv[1] === SERVER_ENTRY_FILE` check was false → startServer() never
 * ran → nothing listened on 9527 (empty logs, HTTP 000) since the 2026-06-15 deploy.
 *
 * @param {{ argv?: string[], pmExecPath?: string | undefined }} [opts]
 */
/**
 * PM2 process wrappers whose argv[1] we must NOT treat as the entry — the real entry is in
 * process.env.pm_exec_path. Fork mode (the ecosystem default) uses ProcessContainerFork*, cluster
 * mode uses ProcessContainer*. Listed so a future switch to cluster mode does not silently rebreak
 * startup. (PM2 6.0.14: lib/ProcessContainerFork.js, lib/ProcessContainer.js and the Bun variants.)
 */
const PM2_WRAPPER_BASENAMES = new Set([
  'ProcessContainerFork.js',
  'ProcessContainerForkBun.js',
  'ProcessContainer.js',
  'ProcessContainerBun.js',
])

export function resolveLaunchEntry({ argv = process.argv, pmExecPath = process.env.pm_exec_path } = {}) {
  const arg1 = argv[1]
  // No argv[1] at all (node --eval / REPL): there is no script entry, so this is never our server.
  // Do NOT trust an inherited pm_exec_path here — env can leak across unrelated processes, and only
  // a genuine PM2 wrapper identity (below) justifies believing pm_exec_path is what we run.
  if (!arg1) return null
  // Trust pm_exec_path only when argv[1] is demonstrably a PM2 wrapper; otherwise a legitimate
  // `node wrapper.mjs SERVER_ENTRY_FILE` or a stray inherited env var could false-positive to main.
  if (pmExecPath && PM2_WRAPPER_BASENAMES.has(path.basename(arg1))) {
    return pmExecPath
  }
  return arg1
}

/**
 * Whether this process is running server.mjs as its main entry (vs. being imported by a test/other
 * module). Exported as a pure function so the PM2 shape can be tested without spawning PM2.
 *
 * @param {{ argv?: string[], pmExecPath?: string | undefined }} [opts]
 */
export function isMainModule(opts = {}) {
  const entry = resolveLaunchEntry(opts)
  if (!entry) return false
  const canonicalize = (candidate) => {
    try {
      return realpathSync(candidate)
    } catch {
      return path.resolve(candidate)
    }
  }
  // PM2 deliberately stores the literal /current entry. Node's ESM loader resolves that symlink
  // before deriving import.meta.url, so compare filesystem identities rather than path spellings.
  return canonicalize(entry) === canonicalize(SERVER_ENTRY_FILE)
}

export const IS_MAIN_MODULE = isMainModule()

export const PORT = Number(process.env.BRIDGE_PORT) || 9527
// Loopback by default. The bearer limiter added in B1 #12 only trusts `X-Real-IP` when the
// socket peer is loopback (i.e. nginx) — binding every interface by default would mean a
// direct :9527 connection sets its own X-Real-IP and the limiter keys on attacker-controlled
// input. deploy/pm2-ecosystem.config.cjs:58 already pins 127.0.0.1, so production is
// unaffected; this makes the trust assumption true by default instead of true only when the
// deployment remembers to set it (e.g. someone running `node server.mjs` to debug on the VM
// used to expose an untls'd bridge on every interface). Set BRIDGE_HOST explicitly to widen.
export const HOST = process.env.BRIDGE_HOST || '127.0.0.1'
export const AUTH_TOKEN = process.env.BRIDGE_AUTH_TOKEN || ''
export const AUTH_TOKEN_PREVIEW = process.env.BRIDGE_AUTH_TOKEN_PREVIEW || ''
export const INTERNAL_TOKEN = process.env.BRIDGE_INTERNAL_TOKEN || ''
export const BRIDGE_TELEMETRY_URL = String(
  process.env.BRIDGE_TELEMETRY_URL || 'http://34.80.207.76:3000/api/telemetry'
).trim()
export const DASHBOARD_PIN = String(process.env.BRIDGE_DASHBOARD_PIN || '').trim()
export const VALID_TOKENS = new Set([AUTH_TOKEN, AUTH_TOKEN_PREVIEW, INTERNAL_TOKEN].filter(Boolean))
export const RAW_AUTH_PROFILE = String(process.env.BRIDGE_AUTH_PROFILE || 'production').trim().toLowerCase()
export const AUTH_PROFILE = RAW_AUTH_PROFILE === 'development' ? 'development' : 'production'
export const WORKSPACE_ROOT = process.env.WORKSPACE_ROOT || process.cwd()
export const AGENT_BRIDGE_DATA_ROOT = path.resolve(
  process.env.AGENT_BRIDGE_DATA_ROOT || path.join(STANDALONE_ROOT, 'data')
)

export const PROCESS_STARTED_AT = new Date()
// task 佇列唯一來源 = TASK_PERSIST_PATH（data/tasks.json·2026-05-05 S6 canonical）。
// 舊 coordination/llm-bus/agent-bridge-tasks.json 已 deprecated——2026-07-26 前 loadTasks
// 每次開機仍 overlay 它且 raw 優先，stale 14-task 名單會把 canonical 的編輯「還魂」蓋回。
// 佇列檔不存在 = 空 queue（CLAUDE.md session 首讀語意），不做任何 seed 回填。
export const TASK_PERSIST_PATH = path.join(AGENT_BRIDGE_DATA_ROOT, 'tasks.json')
export const LOCAL_ACTIVITY_PERSIST_PATH = path.join(AGENT_BRIDGE_DATA_ROOT, 'local-activity.json')
export const HARD_GATES_ENABLED = process.env.AGENT_BRIDGE_HARD_GATES === '1'
export const MAX_BUFFER_LINES = 500
export const DEFAULT_MAX_BODY_BYTES = 256 * 1024
export const MAX_BODY_BYTES = readPositiveInteger(process.env.BRIDGE_MAX_BODY_BYTES, DEFAULT_MAX_BODY_BYTES)
export const DISPATCH_DATA_ROOT = AGENT_BRIDGE_DATA_ROOT
export const DEFAULT_LOCAL_ACTIVITY_TTL_MS = 4 * 60 * 60 * 1000
export const LOCAL_ACTIVITY_TTL_MS = readPositiveInteger(
  process.env.BRIDGE_LOCAL_ACTIVITY_TTL_MS,
  DEFAULT_LOCAL_ACTIVITY_TTL_MS,
)
export const LOCAL_ACTIVITY_RETENTION_MS = readPositiveInteger(
  process.env.BRIDGE_LOCAL_ACTIVITY_RETENTION_MS,
  Math.max(24 * 60 * 60 * 1000, LOCAL_ACTIVITY_TTL_MS * 3),
)
export const LOCAL_ACTIVITY_WRITE_DEBOUNCE_MS = 5000
export const PM2_STATS_TIMEOUT_MS = 3000
export const PM2_SERVICE_HEALTH_TIMEOUT_MS = 2500
export const PM2_PROCESS_NAMES = Object.freeze(['agent-bridge', 'jcv-api', 'jcv-deploy-webhook'])
export const DASHBOARD_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const DASHBOARD_COOKIE_NAME = 'dashboard_token'
export const VM_PROJECT_PATH = process.env.VM_PROJECT_PATH || path.join(process.env.HOME || '/home/chenkuichen', 'portfolio-dashboard')
export const VM_LLM_CLI = process.env.VM_LLM_CLI || 'qwen'
export const VM_LLM_MODEL = String(process.env.VM_LLM_MODEL || '').trim()
export const VM_WAKE_LOG_DIR = process.env.VM_WAKE_LOG_DIR || '/tmp'
export const WAKE_LOG_TAIL_BYTES = 5000
export const DEFAULT_WAKE_CONTINUE_PROMPT = process.env.VM_WAKE_CONTINUE_PROMPT
  || '讀 docs/portfolio-spec-report/todo.md，找下一條 L0/L1 未完 TODO。先做診斷或最小安全修補，執行必要 verify，最後回報結果與下一步。不要 commit、不要 push、不要啟動長時間背景 daemon。'
export const DASHBOARD_PROGRESS_CANDIDATE_PATHS = [
  path.join(WORKSPACE_ROOT, 'docs', 'portfolio-spec-report', 'progress.json'),
  '/var/www/app/current/dist/portfolio-report/progress.json',
  '/var/www/portfolio-report/progress.json',
]
export const DASHBOARD_SNAPSHOT_COMMIT_DAYS = 7
export const DASHBOARD_SNAPSHOT_RECENT_COMMITS_LIMIT = 5
export const DASHBOARD_POSTER_AGENT_ORDER = ['codex', 'claude', 'qwen', 'gemini']
