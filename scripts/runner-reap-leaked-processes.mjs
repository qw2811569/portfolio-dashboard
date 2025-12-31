#!/usr/bin/env node
// @ts-check
//
// 回收 CI job 漏掉的 test 行程，並在回收不乾淨時留下 leak marker。
//
// 為什麼存在（2026-08-02 → 08-04 真實事故，40 小時）：
// PR #921 的 CI run 30743201699 被 concurrency `cancel-in-progress` 砍掉時，
// `tests/agent-bridge/auth-tiers.test.mjs` 起的 bridge test server 沒被回收。
// 那支 `node agent-bridge-standalone/server.mjs` 以 PPID=1 存活，
// **連續吃滿一顆核心 40 小時**（4 核 VM 少掉 1/4），直到人工 SSH 才發現。
//
// 為什麼既有機制擋不住：
//   - `job-completed-cleanup.sh` 只清磁碟，完全不看行程
//   - runner unit 是 `KillMode=process`，restart 不保證清掉整個 cgroup
//   - `afterEach` 清 child 只在測試正常跑完時有效；parent 被強殺時不會執行
//
// **設計上的分工**（這點是刻意的，不要合併）：
//   - **回收**掛在 job-completed，維持非阻塞：清理失敗不該讓已經跑完的 job 變紅
//   - **偵測**寫成 marker，由 pre-job hook fail-closed 擋**下一個** job
//     ——沒有這一半，回收失敗就只是 log 裡一行沒人看的字
//
// 身分比對必須精確。**禁止 `pkill node`**：這台 VM 上同時有
// production PM2 的 `agent-bridge`、`jcv-api`、`jcv-deploy-webhook`。
// 2026-08-04 人工回收時就是靠 cwd + NODE_ENV + loopback port 三者才敢動手。
//
// 用法：
//   node scripts/runner-reap-leaked-processes.mjs --run-id <id> --runner-root <path>
//   node scripts/runner-reap-leaked-processes.mjs --dry-run          # 只報告不殺
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const arg = (n) => {
  const i = process.argv.indexOf(n)
  return i !== -1 ? process.argv[i + 1] : null
}
const has = (n) => process.argv.includes(n)

/**
 * 從 /proc 讀一個行程的身分。environ 或非預期錯誤讀不到就回 null。
 * 預期的 cwd／cmdline 錯誤保留未知值；所有讀取錯誤只回報給呼叫端，不印 log。
 * @param {string} pid
 * @param {{procRoot?: string, onReadError?: (failure: {file: string, code: string, category: 'permission'|'ended'|'other'}) => void}} [opts]
 */
export function readProcIdentity(pid, opts = {}) {
  const procRoot = opts.procRoot ?? '/proc'
  let unexpectedError = false
  const report = (error, file) => {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code ?? 'UNKNOWN'
    const category = code === 'EACCES' || code === 'EPERM' ? 'permission'
      : code === 'ENOENT' || code === 'ESRCH' ? 'ended' : 'other'
    if (category === 'other') unexpectedError = true
    opts.onReadError?.({ file, code, category })
  }
  const read = (f) => {
    try {
      return readFileSync(path.join(procRoot, pid, f), 'latin1')
    } catch (error) {
      report(error, f)
      return null
    }
  }
  const environRaw = read('environ')
  if (environRaw === null) return null
  /** @type {Record<string,string>} */
  const env = {}
  for (const kv of environRaw.split('\0')) {
    if (!kv) continue
    const eq = kv.indexOf('=')
    if (eq > 0) env[kv.slice(0, eq)] = kv.slice(eq + 1)
  }
  let cwd = null
  try {
    cwd = readlinkSync(path.join(procRoot, pid, 'cwd'))
  } catch (error) {
    /* 沒權限就當作未知，讓下面的判定 fail-safe 地放過 */
    report(error, 'cwd')
  }
  const cmdlineRaw = read('cmdline')
  if (unexpectedError) return null
  return { pid, env, cwd, cmdline: (cmdlineRaw ?? '').split('\0').filter(Boolean).join(' ') }
}

/**
 * 判斷一個行程是不是「這個 CI run 漏掉的測試行程」。
 *
 * 四個條件**全部**成立才算。少任何一條就放過——
 * 誤殺 production 的代價遠高於多留一支 orphan 一輪。
 *
 * @param {{env: Record<string,string>, cwd: string|null}} proc
 * @param {{runId: string, runnerRoot: string}} ctx
 */
export function isLeakedTestProcess(proc, ctx) {
  if (!proc || !proc.env) return false
  // 1) 必須是這個 run 的產物。沒有 GITHUB_RUN_ID 的一律不動。
  if (!ctx.runId || proc.env.GITHUB_RUN_ID !== ctx.runId) return false
  // 2) 必須自報 test 環境。production 的 PM2 行程不會有 NODE_ENV=test。
  if (proc.env.NODE_ENV !== 'test') return false
  // 3) cwd 必須在 runner 的工作區底下。production 的 cwd 是 /var/www/app/current。
  // ⚠️ 不能用裸 `startsWith`：那會把**同層兄弟目錄**當成底下。
  // `/home/x/actions-runner/_work-evil/other` 的開頭確實是 `/home/x/actions-runner/_work`，
  // 於是一個完全不相干的目錄就滿足了這一條（Codex R67 · C2 實測）。
  // 要求邊界：要嘛正好是 root 本身，要嘛下一個字元是分隔符。
  if (!proc.cwd || !ctx.runnerRoot) return false
  const root = ctx.runnerRoot.endsWith('/') ? ctx.runnerRoot.slice(0, -1) : ctx.runnerRoot
  if (proc.cwd !== root && !proc.cwd.startsWith(`${root}/`)) return false
  // 4) 不得帶 PM2 的 daemon 標記——PM2 管的東西一律不碰。
  if (proc.env.pm_id !== undefined || proc.env.PM2_HOME !== undefined) return false
  return true
}

/**
 * @param {string} [procRoot]
 * @param {(code: string) => void} [onReadError]
 * @returns {string[]} 目前 /proc 底下的 pid
 */
const listPids = (procRoot = '/proc', onReadError = () => {}) => {
  try {
    return readdirSync(procRoot).filter((n) => /^\d+$/.test(n))
  } catch (error) {
    onReadError(/** @type {NodeJS.ErrnoException} */ (error).code ?? 'UNKNOWN')
    return []
  }
}

const main = () => {
  const runId = arg('--run-id') ?? process.env.GITHUB_RUN_ID ?? ''
  const runnerRoot = arg('--runner-root') ?? process.env.RUNNER_WORKSPACE ?? ''
  const markerDir = arg('--marker-dir') ?? path.join(runnerRoot || '/tmp', '.leak-markers')
  const procRoot = arg('--proc-root') ?? '/proc'
  const dryRun = has('--dry-run')

  if (!runId || !runnerRoot) {
    // 拿不到身分就**什麼都不做**。寧可漏收，也不能在身分不明時去殺行程。
    console.log('[reap] 沒有 GITHUB_RUN_ID 或 runner root —— 身分不明，不動任何行程')
    process.exit(0)
  }

  // 每個 pid 只計一次；多種失敗以 other > permission > ended 分類。
  const unreadable = { permission: 0, ended: 0, other: 0 }
  const otherErrors = new Map()
  /** @type {string|null} */
  let listError = null
  const printReadSummary = () => {
    const total = unreadable.permission + unreadable.ended + unreadable.other
    console.log(`[reap] run ${runId}：${total} 個行程身分讀取不完整（沒權限 ${unreadable.permission}、已結束 ${unreadable.ended}、其他錯誤 ${unreadable.other}）`)
    if (unreadable.other > 0) {
      const codes = [...otherErrors].sort(([a], [b]) => a.localeCompare(b))
        .map(([code, count]) => `${code}=${count}`).join('、')
      console.error(`[reap] ⚠ run ${runId}：身分讀取異常（${codes}）；已放過，回收結果不完整`)
    }
    if (listError !== null) {
      console.error(`[reap] ⚠ run ${runId}：無法列出行程（${listError}）；未完成掃描，無殘留不代表已驗證乾淨`)
    }
  }
  const candidates = []
  for (const pid of listPids(procRoot, (code) => { listError = code })) {
    /** @type {{file: string, code: string, category: 'permission'|'ended'|'other'}[]} */
    const failures = []
    const proc = readProcIdentity(pid, { procRoot, onReadError: (failure) => failures.push(failure) })
    if (failures.length) {
      const category = failures.some((f) => f.category === 'other') ? 'other'
        : failures.some((f) => f.category === 'permission') ? 'permission' : 'ended'
      unreadable[category]++
      // 同一 pid 的同一錯誤碼只計一次，不讓 cwd／cmdline 重複灌大數字。
      for (const code of new Set(failures.filter((f) => f.category === 'other').map((f) => f.code))) {
        otherErrors.set(code, (otherErrors.get(code) ?? 0) + 1)
      }
    }
    if (proc && isLeakedTestProcess(proc, { runId, runnerRoot })) candidates.push(proc)
  }

  if (!candidates.length) {
    console.log(`[reap] run ${runId}：無殘留行程`)
    printReadSummary()
    process.exit(0)
  }

  console.log(`[reap] run ${runId}：發現 ${candidates.length} 支殘留`)
  for (const c of candidates) console.log(`  pid=${c.pid} cwd=${c.cwd} cmd=${c.cmdline.slice(0, 100)}`)
  if (dryRun) {
    console.log('[reap] --dry-run：不殺')
    printReadSummary()
    process.exit(0)
  }

  // TERM → 有上限的等待 → KILL。2026-08-04 實測那支 orphan 在 98.5% CPU 的
  // busy loop 下**不理 SIGTERM**，等了 4 秒仍在 LISTEN，最後是 SIGKILL 收掉的。
  for (const c of candidates) {
    try { process.kill(Number(c.pid), 'SIGTERM') } catch { /* 已消失 */ }
  }
  execFileSync('sleep', ['5'])
  const survivors = candidates.filter((c) => {
    try { process.kill(Number(c.pid), 0); return true } catch { return false }
  })
  for (const c of survivors) {
    try { process.kill(Number(c.pid), 'SIGKILL') } catch { /* 已消失 */ }
  }
  execFileSync('sleep', ['2'])

  // 驗屍：再掃一次，還在的就是回收失敗。
  const stillAlive = candidates.filter((c) => {
    try { process.kill(Number(c.pid), 0); return true } catch { return false }
  })

  if (stillAlive.length) {
    // ⚠ 這裡**不 exit 非 0**——job 已經跑完，把它變紅沒有意義且會混淆。
    // 改成留 marker，由 pre-job hook 擋下一個 job。這樣「回收失敗」才會有人看到。
    mkdirSync(markerDir, { recursive: true })
    const marker = path.join(markerDir, `${runId}.json`)
    writeFileSync(
      marker,
      `${JSON.stringify(
        {
          run_id: runId,
          detected_at: new Date().toISOString(),
          survivors: stillAlive.map((c) => ({ pid: c.pid, cwd: c.cwd, cmdline: c.cmdline })),
          _why: 'SIGTERM→SIGKILL 之後仍存活。下一個 job 的 pre-job hook 會 fail-closed。',
          _clear: `確認行程已清除後刪掉這個檔：rm ${marker}`,
        },
        null,
        2,
      )}\n`,
    )
    console.error(`[reap] ⚠ ${stillAlive.length} 支殺不掉，已寫 leak marker：${marker}`)
    console.error('[reap] 下一個 job 會被 pre-job hook 擋下，直到有人處理')
  } else {
    console.log(`[reap] run ${runId}：${candidates.length} 支已回收，驗屍乾淨`)
  }
  printReadSummary()
  process.exit(0)
}

if (process.argv[1] && process.argv[1].endsWith('runner-reap-leaked-processes.mjs')) main()
