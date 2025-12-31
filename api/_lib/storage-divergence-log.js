import { appendFile, mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const DEFAULT_DIVERGENCE_LOG_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'logs'
)

/**
 * Resolve the divergence-log directory.
 *
 * With WORKSPACE_ROOT set (release-cwd model — PM2 injects the source repo, see
 * deploy/pm2-ecosystem.config.cjs) the log lives at `<source>/logs` so diagnostic
 * history survives release swaps instead of drifting with each immutable release dir.
 * With no WORKSPACE_ROOT (legacy cwd=source) it falls back to the code-relative default,
 * byte-identical to the previous behaviour. Writer and reader MUST share this resolver
 * so the diag endpoint reads the same file the metric writer appends to.
 *
 * @param {{ env?: NodeJS.ProcessEnv }} [options]
 */
export function resolveDivergenceLogDir({ env = process.env } = {}) {
  // 專屬 override 優先於整個 workspace root —— 跟 `resolveStorageDataDir()`
  // （`api/_lib/local-data-root.js:32`）同一個順序：窄的贏寬的。
  //
  // 為什麼需要它（issue #1069）：這份 log 的預設路徑是**程式碼相對**的
  // （`api/_lib/../../logs`），所以換 cwd 改不掉它，只有 `WORKSPACE_ROOT` 能改；
  // 而 `WORKSPACE_ROOT` 同時被 knowledge / pending-decisions / trade-audit /
  // morning-note 當成 workspace root，測試要用它隔離就會順手把那四個也指到空目錄。
  // 逐檔設又是 allowlist（沒列到的預設放行，而且忘了列不會有東西叫）。
  //
  // 值照字面用，跟 `resolveStorageDataDir()` 同語意：相對路徑相對於寫入當下的
  // process cwd、`~` 不展開（是名為 `~` 的子目錄）、空白當成沒設。沒設時行為與
  // 加這個 override 之前完全相同；production 沒有任何 tracked 設定會設它，但
  // `.env.local` 的 loader 接受任意大寫 key，所以「設了就生效」在 production 也成立。
  const explicit = String(env.STORAGE_DIVERGENCE_LOG_DIR || '').trim()
  if (explicit) return explicit
  const workspaceRoot = String(env.WORKSPACE_ROOT || '').trim()
  return workspaceRoot ? path.join(workspaceRoot, 'logs') : DEFAULT_DIVERGENCE_LOG_DIR
}

export function bufferToUtf8(value) {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (Buffer.isBuffer(value)) return value.toString('utf8')
  if (value instanceof Uint8Array) return Buffer.from(value).toString('utf8')
  return String(value)
}

export function stableJsonStringify(value) {
  return JSON.stringify(sortJsonValue(value))
}

function sortJsonValue(value) {
  if (Array.isArray(value)) return value.map(sortJsonValue)
  if (!value || typeof value !== 'object') return value

  return Object.keys(value)
    .sort((left, right) => left.localeCompare(right))
    .reduce((accumulator, key) => {
      accumulator[key] = sortJsonValue(value[key])
      return accumulator
    }, {})
}

export function sha256(value) {
  return createHash('sha256')
    .update(String(value || ''), 'utf8')
    .digest('hex')
}

export function defaultScheduleBackgroundTask(task) {
  const runner = () => {
    void Promise.resolve().then(task)
  }

  if (typeof setImmediate === 'function') {
    setImmediate(runner)
    return
  }

  if (typeof queueMicrotask === 'function') {
    queueMicrotask(runner)
    return
  }

  setTimeout(runner, 0)
}

export async function appendStorageDivergenceMetric(
  record,
  {
    now = new Date(),
    logDir = resolveDivergenceLogDir(),
    appendMetricImpl = appendFile,
    mkdirImpl = mkdir,
  } = {}
) {
  const monthStamp = new Date(now).toISOString().slice(0, 7)
  const filePath = path.join(logDir, `storage-divergence-${monthStamp}.jsonl`)
  await mkdirImpl(path.dirname(filePath), { recursive: true })
  await appendMetricImpl(
    filePath,
    `${JSON.stringify({
      ts: new Date(now).toISOString(),
      ...record,
    })}\n`,
    'utf8'
  )
}
