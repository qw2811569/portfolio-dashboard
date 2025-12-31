#!/usr/bin/env node
// @ts-check
/**
 * verify-local 的 dev server 啟停（#35；設計 `.tmp/ci-dev-server-cleanup/discussion.md` R1–R8，Codex R8 設計鎖定）。
 *
 * 為什麼：舊的 stop 是 `kill $(cat .tmp/vite-ci.pid) || true`，pid 檔記的是 `npm` 父程序；佔 3002 的 vite（與 esbuild）
 * 是它的子孫，stop 印 success、server 還在聽（隔離 fixture run 37198367155：`witness: port 3002 STILL SERVING`）。
 *
 *   start：由核心挑選 loopback port，將它傳給 detached 的 `npm run dev -- --port <port>`。子程序自己 setsid()，所以 child pid＝新 session＝
 *          新群組號；不繼承 controlling terminal，不用 `set -m`。spawn 前產生本次 nonce（`CI_DEV_SERVER_OWNER`），
 *          當場核對 /proc 的 pgrp／sid／environ，原子發布含 port 的 state。readiness（30 秒）要求本群組持有 LISTEN socket 且 HTTP 回 2xx，
 *          ready 才把網址寫進步驟輸出 `url`（GITHUB_OUTPUT）。
 *   stop： 讀 state、核對本 job 身分與群組 ownership，對整組送 SIGTERM，10 秒內用 /proc 觀察「群組沒有任何程序
 *          （含 zombie）、本 network namespace 沒有任何 socket LISTEN 該 job 的 port」。確認不了就紅。
 *
 * 判定（R4／R6 表）：
 *   - START_OUTCOME=skipped：本輪未啟動，exit 0，不讀舊 state、不送 signal。
 *   - start 執行過但沒有可用 state、state 壞掉、或不是本 job 的 → 紅，不猜目標。
 *   - 群組空且 listener 空 → 不送 signal、成功。群組空但有 listener → 不依 port 殺，只輪詢到期限。
 *   - 群組非空：leader 在 → starttime 相同且 pgrp＝sid＝pgid；leader 不在 → 每個成員 pgrp＝sid＝pgid 且 environ 精確含
 *     本次 nonce 與本 job 的 GITHUB_RUN_ID／GITHUB_RUN_ATTEMPT／GITHUB_JOB。任一不符或讀不到 → 紅、不送 signal。
 *   - SIGTERM 的 ESRCH 不算錯（交給觀察）；其他 error code 固定紅，之後觀察清空也不洗綠。
 *   - 讀 /proc 失敗（單一 pid 消失的 ENOENT／ESRCH 除外，那次掃描作廢重掃）、解析失敗 → 紅。
 *   - 期限（stop 10 秒、回滾 5 秒、readiness 30 秒）約束每一筆 I/O：開始前沒剩時間就不做、做的時候最多等到期限、
 *     完成時已到期限就作廢（`within`）。讀取是非同步的，所以卡住的讀取不會卡住判定（R12）。
 * 界線：只在 Linux（/proc）跑；核對到送 signal 之間有 TOCTOU；後代若自己另開 session 不在這個群組裡；
 *       期限是判定期限，不是硬即時保證（event loop 排程會晚幾毫秒），step 原生 timeout 是 backstop。
 *
 * 用法：node scripts/ci-dev-server.mjs start | stop
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'

export const STATE_FILE = '.tmp/vite-ci.state.json'
export const LOG_FILE = '.tmp/vite-ci.log'
const HOST = '127.0.0.1'
export const OWNER_ENV = 'CI_DEV_SERVER_OWNER'
export const READY_MS = 30_000
export const STOP_MS = 10_000
export const ROLLBACK_MS = 5_000
const POLL_MS = 200

// ── /proc 解析（純函式）──────────────────────────────────────────────

/**
 * `/proc/<pid>/stat`。comm 在括號裡、本身可能含空白與括號，所以從**最後一個** `)` 之後才切欄位。
 * @param {string} text
 * @returns {{ pid: number, state: string, pgrp: number, sid: number, starttime: string }}
 */
export function parseStat(text) {
  const open = text.indexOf('(')
  const close = text.lastIndexOf(')')
  if (open < 1 || close < open) throw new Error('stat 格式不對（找不到 comm 的括號）')
  const pidText = text.slice(0, open).trim()
  const rest = text
    .slice(close + 1)
    .trim()
    .split(/\s+/u)
  // rest[0]＝第 3 欄 state，rest[2]＝第 5 欄 pgrp，rest[3]＝第 6 欄 session，rest[19]＝第 22 欄 starttime
  if (!/^\d+$/u.test(pidText) || rest.length < 20) throw new Error('stat 欄位數不對')
  const int = (/** @type {string} */ s) => {
    if (!/^-?\d+$/u.test(s)) throw new Error(`stat 欄位不是整數：${s}`)
    return Number(s)
  }
  if (!/^[A-Za-z]$/u.test(rest[0])) throw new Error(`stat 的 state 不對：${rest[0]}`)
  if (!/^\d+$/u.test(rest[19])) throw new Error(`stat 的 starttime 不對：${rest[19]}`)
  return {
    pid: Number(pidText),
    state: rest[0],
    pgrp: int(rest[2]),
    sid: int(rest[3]),
    starttime: rest[19],
  }
}

/** `/proc/<pid>/environ`：NUL 分隔的 `KEY=VALUE`，回 Map（同 key 取第一個） */
export function parseEnviron(/** @type {Buffer | string} */ raw) {
  /** @type {Map<string, string>} */
  const env = new Map()
  for (const entry of String(raw).split('\0')) {
    const eq = entry.indexOf('=')
    if (eq <= 0) continue
    const key = entry.slice(0, eq)
    if (!env.has(key)) env.set(key, entry.slice(eq + 1))
  }
  return env
}

/**
 * `/proc/net/tcp`／`tcp6`：數 state 0A（LISTEN）、local port＝port 的列。格式不對就丟錯（不能把讀不懂當沒有）。
 * @param {string} text
 * @param {number} port
 */
export function countListeners(text, port) {
  return listeningInodes(text, port).length
}

function listeningInodes(/** @type {string} */ text, /** @type {number} */ port) {
  const lines = text.split('\n').filter((l) => l.trim())
  // 表頭：/proc/net/tcp 寫 rem_address、/proc/net/tcp6 寫 remote_address（Linux fixture run 37244409707 抓到）
  if (!lines.length || !/^\s*sl\s+local_address\s+(?:rem|remote)_address\s+st\b/u.test(lines[0])) {
    throw new Error('tcp 表的表頭不對')
  }
  const inodes = []
  for (const line of lines.slice(1)) {
    const cols = line.trim().split(/\s+/u)
    const m = /^[0-9A-Fa-f]+:([0-9A-Fa-f]{4})$/u.exec(cols[1] ?? '')
    if (!m || !/^[0-9A-Fa-f]{2}$/u.test(cols[3] ?? ''))
      throw new Error(`tcp 表的列格式不對：${line.trim()}`)
    if (cols[3].toUpperCase() === '0A' && parseInt(m[1], 16) === port) {
      if (!/^\d+$/u.test(cols[9] ?? '')) throw new Error('tcp LISTEN 列的 inode 格式不對')
      inodes.push(cols[9])
    }
  }
  return inodes
}

// ── 系統介面（測試注入）────────────────────────────────────────────

/**
 * readFile／readdir 可以回 Promise（正式版走 libuv threadpool）或直接回值（測試注入）。
 * timer：排一個 ms 後的回呼，回傳取消函式——`within` 用它在期限到時不再等。
 * @typedef {{
 *   readFile: (p: string) => Buffer | Promise<Buffer>,
 *   readdir: (p: string) => string[] | Promise<string[]>,
 *   readlink: (p: string) => string | Promise<string>,
 *   allocatePort: () => Promise<number>,
 *   kill: (pid: number, signal: string) => void,
 *   now: () => number,
 *   sleep: (ms: number) => Promise<void>,
 *   timer: (ms: number, fn: () => void) => () => void,
 *   env: Record<string, string | undefined>,
 *   log: (line: string) => void,
 *   root: string,
 * }} Sys
 */
/** @type {Sys} */
export const realSys = {
  readFile: (p) => fs.promises.readFile(p),
  readdir: (p) => fs.promises.readdir(p),
  readlink: (p) => fs.promises.readlink(p),
  allocatePort: () =>
    new Promise((resolve, reject) => {
      const server = net.createServer()
      server.once('error', reject)
      server.listen(0, HOST, () => {
        const { port } = /** @type {net.AddressInfo} */ (server.address())
        server.close((error) => (error ? reject(error) : resolve(port)))
      })
    }),
  kill: (pid, signal) => process.kill(pid, /** @type {NodeJS.Signals} */ (signal)),
  now: () => performance.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  timer: (ms, fn) => {
    const handle = setTimeout(fn, ms)
    return () => clearTimeout(handle)
  },
  env: process.env,
  log: (line) => console.log(line),
  root: process.cwd(),
}

const isProcessGone = (/** @type {unknown} */ e) =>
  ['ENOENT', 'ESRCH'].includes(/** @type {any} */ (e)?.code)

/** 判定期限到了：這筆 I/O 不做、不再等、或結果作廢（R10-F1、R12） */
export class DeadlinePassed extends Error {}

/**
 * 期限到了就不再等、而且到現在還沒回來的 I/O 筆數。期限那一刻剛好在路上、幾微秒後就回來的不算——
 * fixture r5 的 term-ignore 格在觀察最後一輪碰到這種情況，原本被算成「卡住」而以 143 結束（應是 1）。
 * main 依它決定怎麼結束程序。
 */
let stuck = 0
export const stuckIo = () => stuck

/**
 * 一筆 I/O 受判定期限約束（R8「讀取或等待不得無界」、Codex R12 §1）：
 * - 開始前：沒有剩餘時間就不做；入口到真的呼叫 fn 之間隔一個 microtask，呼叫前再查一次（R14-F1）。
 * - 進行中：跟剩餘時間賽跑，期限到了就不再等——讀取本身留在 threadpool 裡（`stuckIo` 記到它回來為止）。
 * - 完成時（成功或失敗）已到期限：這筆結果作廢，原因寫進訊息。
 * @template T
 * @param {Sys} sys
 * @param {number} deadline performance.now() 的時間點，必須是有限值
 * @param {string} what
 * @param {() => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function within(sys, deadline, what, fn) {
  if (!Number.isFinite(deadline)) throw new Error(`${what}：判定期限必須是有限值`)
  const left = deadline - sys.now()
  if (!(left > 0)) throw new DeadlinePassed(`${what} 開始前就到了判定期限`)
  let cancel = () => {}
  /** @type {{ ok: boolean, value?: T, error?: unknown }} */
  let settled
  try {
    settled = await new Promise((resolve, reject) => {
      // started：fn 真的開始了沒；fired：timer 已經響了沒。讀取回來後同一輪 microtask 就會 cancel timer，
      // 所以 timer 響的時候，已開始的讀取一定還沒回來——只有那種才算卡住（R13b）
      let started = false
      let fired = false
      let gaveUp = false
      cancel = sys.timer(left, () => {
        fired = true
        if (started) {
          gaveUp = true
          stuck += 1
        }
        reject(new DeadlinePassed(`${what} 等到判定期限還沒完成，不再等`))
      })
      const land = () => {
        if (gaveUp) stuck -= 1
      }
      Promise.resolve().then(() => {
        // 入口查完到這裡隔了一個 microtask：真的開 I/O 前再查一次，期限到了（或 timer 已響）就不開（R14-F1）
        if (fired) return
        if (!(deadline - sys.now() > 0)) {
          reject(new DeadlinePassed(`${what} 開始前就到了判定期限`))
          return
        }
        started = true
        /** @type {Promise<T>} */
        let pending
        try {
          pending = Promise.resolve(fn())
        } catch (error) {
          resolve({ ok: false, error })
          return
        }
        pending.then(
          (value) => {
            land()
            resolve({ ok: true, value })
          },
          (error) => {
            land()
            resolve({ ok: false, error })
          }
        )
      })
    })
  } finally {
    cancel()
  }
  if (sys.now() >= deadline) {
    const cause = settled.ok
      ? ''
      : `（${/** @type {Error} */ (settled.error)?.message ?? settled.error}）`
    throw new DeadlinePassed(`${what} 完成時已到判定期限，結果作廢${cause}`)
  }
  if (!settled.ok) throw settled.error
  return /** @type {T} */ (settled.value)
}

/** 讀一個 pid 的 stat；pid 已消失回 null，其他錯誤（含 DeadlinePassed）往外丟 */
export async function readStat(
  /** @type {Sys} */ sys,
  /** @type {number} */ pid,
  /** @type {number} */ deadline
) {
  const file = `/proc/${pid}/stat`
  try {
    return parseStat(String(await within(sys, deadline, `讀 ${file}`, () => sys.readFile(file))))
  } catch (e) {
    if (isProcessGone(e)) return null
    throw e
  }
}

/** 一次掃描遇到 pid 消失就重掃，最多掃這麼多次 */
export const SCANS = 3

/**
 * 整組快照：pgrp＝pgid 的所有程序（含 zombie）。readdir 與每個 pid 的 stat 都走 `within`。
 * 掃描中某個 pid 消失（ENOENT／ESRCH）是退出 race：掃完這一輪（其他 pid 的錯誤照樣往外丟），從 readdir 重掃
 * （R5「單一 PID 的 ENOENT 視為退出 race 並重掃」）。最多 SCANS 次；最後一次仍有 race 就用它——消失的 pid
 * 已經不在，不算成員。重掃是有限的，不是原子快照。
 * scans：readiness 找 listener 的持有者只掃一輪——消失的程序不可能還握著 socket，重掃沒有鑑別力，
 * 高負載時只會吃掉跟 Vite 啟動共用的 30 秒（PD-42 審查 n4）。
 */
export async function groupMembers(
  /** @type {Sys} */ sys,
  /** @type {number} */ pgid,
  /** @type {number} */ deadline,
  scans = SCANS
) {
  for (let scan = 1; ; scan += 1) {
    const names = await within(sys, deadline, '列 /proc', () => sys.readdir('/proc'))
    const out = []
    let raced = false
    for (const name of names) {
      if (!/^\d+$/u.test(name)) continue
      const stat = await readStat(sys, Number(name), deadline)
      if (!stat) raced = true
      else if (stat.pgrp === pgid) out.push(stat)
    }
    if (!raced || scan >= scans) return out
  }
}

/** 本 network namespace 的 tcp＋tcp6 裡 LISTEN 本 job port 的 inode；兩個表各走 `within` */
async function listeners(
  /** @type {Sys} */ sys,
  /** @type {number} */ port,
  /** @type {number} */ deadline
) {
  const inodes = []
  for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
    inodes.push(
      ...listeningInodes(
        String(await within(sys, deadline, `讀 ${file}`, () => sys.readFile(file))),
        port
      )
    )
  }
  return inodes
}

/** 讀 environ；讀不到回 null（呼叫端當「無法核對」處理，不猜）；期限到了往外丟 */
async function readEnviron(
  /** @type {Sys} */ sys,
  /** @type {number} */ pid,
  /** @type {number} */ deadline
) {
  const file = `/proc/${pid}/environ`
  try {
    return parseEnviron(await within(sys, deadline, `讀 ${file}`, () => sys.readFile(file)))
  } catch (e) {
    if (e instanceof DeadlinePassed) throw e
    return null
  }
}

// ── state ──────────────────────────────────────────────────────────

/**
 * @typedef {{ pgid: number, port: number, starttime: string, nonce: string, run_id: string, run_attempt: string, job: string, started_at: string }} State
 */
/** 驗 state 的形狀；不對就丟錯 */
export function validateState(/** @type {any} */ s) {
  const ok =
    s &&
    Number.isInteger(s.pgid) &&
    s.pgid > 1 &&
    isPort(s.port) &&
    typeof s.starttime === 'string' &&
    /^\d+$/u.test(s.starttime) &&
    typeof s.nonce === 'string' &&
    /^[0-9a-f-]{36}$/u.test(s.nonce) &&
    ['run_id', 'run_attempt', 'job'].every((k) => typeof s[k] === 'string' && s[k].length > 0)
  if (!ok) throw new Error('state 的欄位不對')
  return /** @type {State} */ (s)
}

const isPort = (/** @type {number} */ port) => Number.isInteger(port) && port > 0 && port <= 65535

/** 本 job 的身分（state 要跟它一致） */
const jobIdentity = (/** @type {Sys} */ sys) => ({
  run_id: sys.env.GITHUB_RUN_ID ?? '',
  run_attempt: sys.env.GITHUB_RUN_ATTEMPT ?? '',
  job: sys.env.GITHUB_JOB ?? '',
})

// ── 觀察到期限 ─────────────────────────────────────────────────────

/**
 * 輪詢到 deadline（R10-F1、R12：期限約束每一筆 I/O）。
 * - 一次觀察＝群組快照＋listener 兩個表；每一筆讀取都走 `within`（開始前沒剩時間就不做、最多等到期限、
 *   完成時已到期限就作廢），任何一筆作廢＝這次觀察不算數。
 * - 只有每一筆都在期限內完成、而且群組空＋listener 空的觀察才算清空。
 * - 睡眠只睡到剩餘時間。讀取錯誤（DeadlinePassed 以外）往外丟。
 * @param {Sys} sys
 * @param {number} pgid
 * @param {number} port
 * @param {number} deadline performance.now() 的時間點
 * @returns {Promise<{ clear: boolean, members: Array<{ pid: number, state: string }>, listening: number, expired: boolean, why?: string }>}
 */
async function observeUntilClear(sys, pgid, port, deadline) {
  let last = { members: /** @type {any[]} */ ([]), listening: 0 }
  for (;;) {
    let members
    let listening
    try {
      members = await groupMembers(sys, pgid, deadline)
      listening = (await listeners(sys, port, deadline)).length
    } catch (e) {
      if (e instanceof DeadlinePassed)
        return { clear: false, ...last, expired: true, why: e.message }
      throw e
    }
    if (members.length === 0 && listening === 0)
      return { clear: true, members, listening, expired: false }
    last = { members, listening }
    const left = deadline - sys.now()
    if (left <= 0) return { clear: false, members, listening, expired: true }
    await sys.sleep(Math.min(POLL_MS, left))
  }
}

// ── stop ───────────────────────────────────────────────────────────

/**
 * @param {Sys} sys
 * @returns {Promise<{ code: number, lines: string[] }>}
 */
export async function stop(sys) {
  const lines = []
  const say = (/** @type {string} */ l) => lines.push(l)
  const fail = (/** @type {string} */ l) => {
    say(`::error::ci-dev-server stop：${l}`)
    return { code: 1, lines }
  }
  const deadline = sys.now() + STOP_MS
  if (sys.env.START_OUTCOME === 'skipped') {
    say(
      'ci-dev-server stop：本輪 dev-server-start 被跳過，沒有啟動任何程序；不讀舊 state、不送 signal'
    )
    return { code: 0, lines }
  }
  /** @type {State} */
  let state
  try {
    const file = path.join(sys.root, STATE_FILE)
    state = validateState(
      JSON.parse(String(await within(sys, deadline, '讀 state', () => sys.readFile(file))))
    )
  } catch (e) {
    return fail(
      `start 執行過（outcome=${sys.env.START_OUTCOME ?? '未知'}）但沒有可用 state（${/** @type {Error} */ (e).message}）；不猜目標`
    )
  }
  const job = jobIdentity(sys)
  for (const k of /** @type {const} */ (['run_id', 'run_attempt', 'job'])) {
    if (state[k] !== job[k])
      return fail(`state 不是本 job 的（${k}：state=${state[k]}，本 job=${job[k]}）；不送 signal`)
  }
  const { pgid, port } = state
  /** @type {string[]} */
  const errors = []
  const withErrors = (/** @type {string} */ l) => (errors.length ? `${l}；${errors.join('；')}` : l)
  try {
    const members = await groupMembers(sys, pgid, deadline)
    if (members.length === 0) {
      say(`ci-dev-server stop：群組 ${pgid} 已經沒有程序，不送 signal`)
    } else {
      const problem = await ownershipProblem(sys, state, members, deadline)
      if (problem) return fail(`群組 ${pgid} 的 ownership 不符（${problem}）；不送 signal`)
      // 核對做完已過期限：不送 signal（R10-F1）
      if (sys.now() >= deadline)
        return fail('10 秒判定期限在送 signal 前就到了；不送 signal、確認不了')
      try {
        sys.kill(-pgid, 'SIGTERM')
        say(`ci-dev-server stop：SIGTERM 送給群組 ${pgid}（${members.length} 個程序）`)
      } catch (e) {
        const code = /** @type {any} */ (e)?.code ?? 'UNKNOWN'
        if (code === 'ESRCH')
          say(`ci-dev-server stop：SIGTERM 時群組 ${pgid} 已不在（ESRCH），交給觀察`)
        else errors.push(`SIGTERM 失敗（${code}）`)
      }
    }
    const seen = await observeUntilClear(sys, pgid, port, deadline)
    if (!seen.clear) {
      const pids = seen.members.map((m) => `${m.pid}(${m.state})`).join(' ')
      return fail(
        withErrors(
          `10 秒判定期限內沒有觀察到清空${seen.expired ? `（期限到，不再觀察${seen.why ? `：${seen.why}` : ''}）` : ''}：最後一次群組剩 [${pids}]、LISTEN ${port} 有 ${seen.listening} 個`
        )
      )
    }
  } catch (e) {
    if (e instanceof DeadlinePassed)
      return fail(withErrors(`10 秒判定期限在核對時就到了（${e.message}）；不送 signal、確認不了`))
    return fail(withErrors(`讀 /proc 失敗（${/** @type {Error} */ (e).message}）；確認不了`))
  }
  if (errors.length) return fail(`${errors.join('；')}（之後觀察到清空，但 signal 錯誤不洗綠）`)
  say(
    `ci-dev-server stop：10 秒判定期限內觀察到群組 ${pgid} 沒有程序、本 network namespace 沒有 socket LISTEN ${port}`
  )
  return { code: 0, lines }
}

/**
 * 全部必要條件同時成立才放行；回 null＝通過，否則回原因。
 * @param {Sys} sys
 * @param {State} state
 * @param {Array<{ pid: number, pgrp: number, sid: number, starttime: string }>} members
 * @param {number} deadline leader stat 與每個成員的 environ 都走 `within`
 */
export async function ownershipProblem(sys, state, members, deadline) {
  const { pgid } = state
  const leader = await readStat(sys, pgid, deadline)
  if (leader) {
    if (leader.starttime !== state.starttime)
      return `pid ${pgid} 還在但 starttime 不同（${leader.starttime}≠${state.starttime}）`
    if (leader.pgrp !== pgid || leader.sid !== pgid) return `leader 的 pgrp／sid 不是 ${pgid}`
    return null
  }
  const job = jobIdentity(sys)
  for (const m of members) {
    if (m.pgrp !== pgid || m.sid !== pgid) return `成員 ${m.pid} 的 pgrp／sid 不是 ${pgid}`
    const env = await readEnviron(sys, m.pid, deadline)
    if (!env) return `成員 ${m.pid} 的 environ 讀不到`
    if (env.get(OWNER_ENV) !== state.nonce) return `成員 ${m.pid} 不是本次啟動（nonce 不符）`
    if (
      env.get('GITHUB_RUN_ID') !== job.run_id ||
      env.get('GITHUB_RUN_ATTEMPT') !== job.run_attempt ||
      env.get('GITHUB_JOB') !== job.job
    ) {
      return `成員 ${m.pid} 的 run／attempt／job 不是本 job`
    }
  }
  return null
}

// ── start ──────────────────────────────────────────────────────────

/**
 * 回滾：只有辨識得出「這次 spawn」才送 signal（pgrp＝sid＝pid、environ 精確含本次 nonce、已讀到的 starttime 相同）。
 * 期限 5 秒（從回滾開始），收據誠實寫已清空／未證實／TERM 曾失敗。
 * @param {Sys} sys
 * @param {number} pid
 * @param {string} nonce
 * @param {string | null} starttime
 * @param {number} port
 */
export async function rollback(sys, pid, nonce, starttime, port) {
  const deadline = sys.now() + ROLLBACK_MS
  let stat
  let env
  try {
    stat = await readStat(sys, pid, deadline)
    // 辨識的每一筆讀取都受 5 秒期限約束：stat 完成時已到期限就不再讀 environ（R12 §1）
    if (stat) env = await readEnviron(sys, pid, deadline)
  } catch (e) {
    if (e instanceof DeadlinePassed)
      return `cleanup 未證實（5 秒期限在送 signal 前就到了：${e.message}；不送 signal）`
    return `cleanup 未證實（讀不到 ${pid} 的 stat：${/** @type {Error} */ (e).message}）`
  }
  if (!stat) return 'cleanup 未證實（目標已不在，無法確認群組；不猜）'
  if (
    stat.pgrp !== pid ||
    stat.sid !== pid ||
    !env ||
    env.get(OWNER_ENV) !== nonce ||
    (starttime && stat.starttime !== starttime)
  ) {
    return 'cleanup 未證實（目標無法辨識為本次 spawn；不送 signal）'
  }
  // 辨識做完已過期限：不送 signal（R10-F1）
  if (sys.now() >= deadline) return 'cleanup 未證實（5 秒期限在送 signal 前就到了；不送 signal）'
  let termError = ''
  try {
    sys.kill(-pid, 'SIGTERM')
  } catch (e) {
    const code = /** @type {any} */ (e)?.code ?? 'UNKNOWN'
    if (code !== 'ESRCH') termError = code
  }
  // TERM 的錯誤在每一種結局都保留（R10-F2）
  const tail = termError ? `；TERM 曾失敗（${termError}）` : ''
  try {
    const seen = await observeUntilClear(sys, pid, port, deadline)
    return seen.clear
      ? `回滾：已觀察清空${tail}`
      : `cleanup 未證實（5 秒期限內沒有觀察到清空${seen.why ? `：${seen.why}` : ''}）${tail}`
  } catch (e) {
    return `cleanup 未證實（觀察失敗：${/** @type {Error} */ (e).message}）${tail}`
  }
}

/** 原子發布 state：同目錄暫存檔寫完 fsync 後 rename */
function publishState(/** @type {string} */ file, /** @type {State} */ state) {
  const tmp = `${file}.${process.pid}.tmp`
  const fd = fs.openSync(tmp, 'w')
  try {
    fs.writeSync(fd, `${JSON.stringify(state)}\n`)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmp, file)
}

/**
 * 對 http://127.0.0.1:<port>/ 發一次 GET；2xx 算 ready。不留 keep-alive socket。
 * - 整次探測有絕對時限 timeoutMs（R12-F2）：HTTP 的 `timeout` 選項是 socket 閒置 timeout，server 持續送一點點
 *   header 就永遠不觸發，所以改用自己的 timer。
 * - 結束（2xx／非 2xx／error／逾時）一律收掉 timer、response 與 request——dev server 回持續傳輸的 body 時，
 *   不拆會留著 socket（R10-F3）。
 * @returns {Promise<boolean>}
 */
export function probeOnce(/** @type {number} */ timeoutMs, /** @type {number} */ port) {
  return new Promise((resolve) => {
    let done = false
    /** @type {import('node:http').IncomingMessage | null} */
    let res = null
    /** @type {import('node:http').ClientRequest | null} */
    let req = null
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timer = null
    const finish = (/** @type {boolean} */ ok) => {
      if (done) return
      done = true
      if (timer) clearTimeout(timer)
      res?.destroy()
      req?.destroy()
      resolve(ok)
    }
    timer = setTimeout(() => finish(false), Math.max(1, timeoutMs))
    req = http.get({ host: HOST, port, path: '/', agent: false }, (r) => {
      res = r
      finish((r.statusCode ?? 0) >= 200 && (r.statusCode ?? 0) < 300)
    })
    req.on('error', () => finish(false))
  })
}

/** @param {Sys} sys @param {State} state @param {number} deadline */
async function ownsListener(sys, state, deadline) {
  const inodes = new Set(await listeners(sys, state.port, deadline))
  if (!inodes.size) return false

  const members = await groupMembers(sys, state.pgid, deadline, 1)
  const problem = await ownershipProblem(sys, state, members, deadline)
  if (problem) throw new Error(`群組 ${state.pgid} 的 ownership 不符（${problem}）`)
  // /proc/net 的 inode 必須真的出現在本群組的 socket FD。就算有別的程序
  // 用 SO_REUSEPORT 同時監聽，也要先證明相同 port 的每個 listener 都屬於本群組。
  for (const member of members) {
    const dir = `/proc/${member.pid}/fd`
    let fds
    try {
      fds = await within(sys, deadline, `列 ${dir}`, () => sys.readdir(dir))
    } catch (e) {
      if (isProcessGone(e)) continue
      throw e
    }
    for (const fd of fds) {
      const file = `${dir}/${fd}`
      let link
      try {
        link = await within(sys, deadline, `讀 ${file}`, () => sys.readlink(file))
      } catch (e) {
        if (isProcessGone(e)) continue
        throw e
      }
      const socket = /^socket:\[(\d+)\]$/u.exec(link)
      if (socket) inodes.delete(socket[1])
      if (!inodes.size) return true
    }
  }
  throw new Error(`LISTEN ${state.port} 不屬於本 job 的程序群組 ${state.pgid}`)
}

/**
 * @param {Sys} sys
 * @param {{ spawn?: typeof nodeSpawn, probe?: (ms: number, port: number) => Promise<boolean>, publish?: (file: string, state: State) => void }} [deps]
 * @returns {Promise<{ code: number, lines: string[] }>}
 */
export async function start(sys, deps = {}) {
  const spawnFn = deps.spawn ?? nodeSpawn
  const probe = deps.probe ?? probeOnce
  const publish = deps.publish ?? publishState
  const lines = []
  const say = (/** @type {string} */ l) => lines.push(l)
  const fail = (/** @type {string} */ l) => {
    say(`::error::ci-dev-server start：${l}`)
    return { code: 1, lines }
  }
  const stateFile = path.join(sys.root, STATE_FILE)
  const logFile = path.join(sys.root, LOG_FILE)
  fs.mkdirSync(path.dirname(stateFile), { recursive: true })
  try {
    fs.rmSync(stateFile, { force: true })
  } catch (e) {
    return fail(`刪不掉舊 state（${/** @type {Error} */ (e).message}）；不啟動`)
  }
  const githubOutput = sys.env.GITHUB_OUTPUT
  if (sys.env.GITHUB_ACTIONS === 'true' && !githubOutput) return fail('缺少 GITHUB_OUTPUT；不啟動')
  let port
  try {
    port = await sys.allocatePort()
    if (!isPort(port)) throw new Error(`port 無效：${port}`)
  } catch (e) {
    return fail(`無法配置本 job 的 port（${/** @type {Error} */ (e).message}）；不啟動`)
  }
  const url = `http://${HOST}:${port}`
  const nonce = randomUUID()
  const logFd = fs.openSync(logFile, 'w')
  /** @type {import('node:child_process').ChildProcess} */
  let child
  try {
    child = spawnFn('npm', ['run', 'dev', '--', '--port', String(port)], {
      cwd: sys.root,
      detached: true,
      stdio: ['ignore', logFd, logFd],
      // 這個 server 的 API handler 呼叫自己時也要用本 job 的 port：signed-url 認 INTERNAL_API_ORIGIN，
      // 沒有 socket 資訊時認 PORT，兩個都沒有才退回 3002
      env: {
        ...process.env,
        ...sys.env,
        [OWNER_ENV]: nonce,
        INTERNAL_API_ORIGIN: url,
        PORT: String(port),
      },
    })
  } catch (e) {
    fs.closeSync(logFd)
    return fail(`spawn 失敗（${/** @type {Error} */ (e).message}）`)
  }
  fs.closeSync(logFd)
  let exited = /** @type {string | null} */ (null)
  child.on('exit', (code, signal) => {
    exited = `exit ${code ?? ''}${signal ? ` ${signal}` : ''}`.trim()
  })
  const spawnError = await new Promise((resolve) => {
    child.once('error', (e) => resolve(e))
    child.once('spawn', () => resolve(null))
  })
  if (spawnError) return fail(`spawn 失敗（${/** @type {Error} */ (spawnError).message}）`)
  child.unref()
  const pid = /** @type {number} */ (child.pid)

  // 30 秒從 spawn 成功算起，涵蓋核對、發布與 readiness；核對的每一筆讀取都走 `within`（R12 §1）
  const deadline = sys.now() + READY_MS
  // 當場核對：pgrp＝sid＝pid、不是 helper 自己的群組、environ 有本次 nonce
  let starttime = null
  try {
    const stat = await readStat(sys, pid, deadline)
    if (!stat) throw new Error(`pid ${pid} 已不在`)
    if (stat.pgrp !== pid || stat.sid !== pid) throw new Error(`pgrp／sid 不是 ${pid}`)
    const own = await readStat(sys, process.pid, deadline)
    if (own && own.pgrp === pid) throw new Error('跟 helper 同一個群組')
    const env = await readEnviron(sys, pid, deadline)
    if (!env || env.get(OWNER_ENV) !== nonce) throw new Error('environ 沒有本次 nonce')
    starttime = stat.starttime
  } catch (e) {
    const receipt = await rollback(sys, pid, nonce, starttime, port)
    return fail(`起來的程序核對不過（${/** @type {Error} */ (e).message}）；${receipt}`)
  }
  /** @type {State} */
  let state
  try {
    state = validateState({
      pgid: pid,
      port,
      starttime,
      nonce,
      ...jobIdentity(sys),
      started_at: new Date().toISOString(),
    })
    publish(stateFile, state)
  } catch (e) {
    const receipt = await rollback(sys, pid, nonce, starttime, port)
    return fail(`state 寫不進去（${/** @type {Error} */ (e).message}）；${receipt}`)
  }
  say(
    `ci-dev-server start：npm run dev 在新群組 ${pid}（starttime ${starttime}），state 已寫入 ${STATE_FILE}`
  )

  const exitedFail = () => fail(`dev server 在 ready 之前就結束了（${exited}）；log：${LOG_FILE}`)
  const timeoutFail = (/** @type {string} */ why) =>
    fail(`30 秒內 ${url}/ 沒有 ready${why}；state 已寫入，交給 always 的 stop 清；log：${LOG_FILE}`)
  for (;;) {
    if (exited) return exitedFail()
    if (sys.now() >= deadline) return timeoutFail('')
    try {
      if (await ownsListener(sys, state, deadline)) {
        if (exited) return exitedFail()
        // 核對 socket 也花時間。探測前重算剩餘期限，核對歸屬前不送 HTTP。
        const left = deadline - sys.now()
        if (!(left > 0)) return timeoutFail('')
        const ok = await probe(Math.min(1000, left), port)
        if (exited) return exitedFail()
        if (sys.now() >= deadline) return timeoutFail(ok ? '（探測到期限後才回 2xx，不算）' : '')
        if (ok && (await ownsListener(sys, state, deadline))) {
          if (exited) return exitedFail()
          // 步驟輸出，不是 job 環境變數（decision 2026-10-04-ci-step-budgets §2.8）：要用的步驟在 ci.yml 自己宣告 env
          if (githubOutput) {
            await within(sys, deadline, '寫 GITHUB_OUTPUT', () =>
              fs.promises.appendFile(githubOutput, `url=${url}\n`)
            )
          }
          if (exited) return exitedFail()
          const readyMs = Math.round(sys.now() - (deadline - READY_MS))
          say(
            `ci-dev-server start：${url}/ ready（LISTEN 屬於群組 ${pid}；${readyMs} ms，上限 ${READY_MS}）`
          )
          return { code: 0, lines }
        }
      }
    } catch (e) {
      if (e instanceof DeadlinePassed) return timeoutFail(`（${e.message}）`)
      return fail(
        `${url}/ 無法確認 ready（${/** @type {Error} */ (e).message}）；交給 always 的 stop 清；log：${LOG_FILE}`
      )
    }
    await sys.sleep(Math.min(1000, deadline - sys.now()))
  }
}

async function main() {
  const cmd = process.argv[2]
  if (cmd !== 'start' && cmd !== 'stop') {
    console.error('用法：node scripts/ci-dev-server.mjs start | stop')
    process.exitCode = 2
    return
  }
  const result = cmd === 'start' ? await start(realSys) : await stop(realSys)
  const out = [...result.lines]
  if (cmd === 'start' && result.code !== 0) {
    try {
      out.push(String(fs.readFileSync(LOG_FILE)).slice(-4000))
    } catch {
      // log 讀不到不影響結論
    }
  }
  process.stdout.write(`${out.join('\n')}\n`, () => {
    // 收據寫完時還有 I/O 卡著（期限到時已不再等、到現在仍沒回來；R12 §1）：Node 結束時會 join libuv threadpool
    // 等它回來——實測 state 是沒人寫的 FIFO 時，判定 10 秒就印出來，process.exit 卻停在 uv_thread_join。
    // 這種情況判定一定是紅（timer 響＝期限已到），所以用 SIGTERM 結束自己，step 看到 exit 143，仍是紅。
    if (stuckIo() > 0) process.kill(process.pid, 'SIGTERM')
    else process.exit(result.code)
  })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main()
