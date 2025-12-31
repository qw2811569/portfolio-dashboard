// Slice 2：契約本體。
//
// Seam（用戶 2026-07-28 確認）：
//   owner process 被 SIGKILL 後，direct child 於 5 秒內停止服務且原 PID 消失。
//
// 這支測試只能在 Linux 跑（PR_SET_PDEATHSIG 是 Linux-only）。
// 非 Linux 的「不得靜默宣稱驗過」由 slice 1（managed-spawn.test.mjs）守住：
// 那支在非 Linux 斷言 spawnManaged 必須拋 unsupported 而不是給出無保護的 child。
//
// 為什麼要 sacrificial parent 而不是直接 kill 測試自己：
// 契約講的是「owner 死亡」。用 vitest worker 當 owner 會連測試一起殺掉，
// 拿不到斷言機會；所以 fork 一層專門用來被殺的 parent，測試留在外面觀察。
//
// 為什麼身分要用 (pid, starttime) 而不是單獨 pid：
// 讀 /proc/<pid>/stat 是 OS 層查詢，不是重算實作邏輯；配上 starttime 才能區分
// 「同一個 process 還活著」與「它死了但 pid 被別人拿去用」。後者會讓 finally
// 的收屍碼殺到無關 process —— 做孤兒防治的測試自己誤傷，是最難看的失敗。
// 期望值來自事故本身：PID 4013155 在 owner 死後仍然存在，正是這裡要禁止的狀態。

import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

const CONTRACT_DEADLINE_MS = 5_000
const POLL_INTERVAL_MS = 100
const LINUX_ONLY_REASON =
  'PR_SET_PDEATHSIG 與 /proc process identity 都是 Linux-only；非 Linux 僅驗 fail-unsupported，不宣稱 kernel 契約已驗。'

if (process.platform !== 'linux') {
  console.warn(`[managed-spawn] SKIP parent-death contract: ${LINUX_ONLY_REASON}`)
}

/** @typedef {{kind: 'present', starttime: string} | {kind: 'gone'} | {kind: 'unknown'}} ProcessSnapshot */
/** @typedef {(path: string, encoding: 'utf8') => string} ReadStat */

// 身分＝(pid, starttime) 配對，不是單獨的 pid。
// 只用 process.kill(pid, 0) 認身分會踩 PID 重用：原 process 早就死了、pid 被別人拿去用，
// 我們會誤判「還活著」，而 finally 的收屍碼會把那個無關的 process 殺掉。
// container 化的 runner pid_max 可能只有 32768，重用不是理論潔癖。
//
// /proc/<pid>/stat 第 22 欄是 starttime。必須從**最後一個 `)`** 之後切 ——
// comm 欄位可以含空白與右括號，naive 的 awk '{print $22}' 會解錯。
/**
 * 只有 ENOENT 能證明 pid 已不存在；權限、I/O、格式錯誤都只能說「驗不了」。
 * @param {number} pid
 * @param {ReadStat} [readStat]
 * @returns {ProcessSnapshot}
 */
function readProcessSnapshot(pid, readStat = readFileSync) {
  try {
    const stat = readStat(`/proc/${pid}/stat`, 'utf8')
    const commEnd = stat.lastIndexOf(')')
    if (commEnd < 0) return { kind: 'unknown' }

    const afterComm = stat.slice(commEnd + 1).trim()
    const starttime = afterComm.split(/\s+/)[19]
    return starttime && /^\d+$/.test(starttime)
      ? { kind: 'present', starttime }
      : { kind: 'unknown' }
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return { kind: 'gone' }
    }
    return { kind: 'unknown' }
  }
}

/** @param {number} pid @returns {string|null} */
function pidStarttime(pid) {
  const snapshot = readProcessSnapshot(pid)
  return snapshot.kind === 'present' ? snapshot.starttime : null
}

/**
 * @param {ProcessSnapshot} snapshot
 * @param {string|null} startedAt
 * @returns {'alive'|'gone'|'unknown'}
 */
function classifyProcessSnapshot(snapshot, startedAt) {
  if (snapshot.kind === 'gone') return 'gone'
  if (snapshot.kind === 'unknown' || startedAt === null) return 'unknown'
  return snapshot.starttime === startedAt ? 'alive' : 'gone'
}

/**
 * 三態，不是 boolean —— 「讀不到」必須跟「不在」分開。
 * 把 unknown 併進 gone 會讓契約測試在 /proc 讀不到時直接算通過＝假綠；
 * 把 unknown 併進 alive 會讓收屍碼對回收的 pid 送 SIGKILL＝殺錯人。
 * 兩個方向的保守答案相反，所以呼叫端各自決定怎麼處理 unknown。
 * @param {number} pid @param {string|null} startedAt
 * @returns {'alive'|'gone'|'unknown'}
 */
function processIdentity(pid, startedAt) {
  return classifyProcessSnapshot(readProcessSnapshot(pid), startedAt)
}

/**
 * 等到身分確定消失。unknown **不算消失** —— 讀不到 /proc 不等於契約成立，
 * 那樣會把「驗不了」當成「驗過了」。unknown 一路到 deadline 就回 null（＝測試紅）。
 * @param {number} pid @param {string|null} startedAt @param {number} deadlineMs
 */
async function waitForProcessGone(pid, startedAt, deadlineMs) {
  const start = Date.now()
  while (Date.now() - start < deadlineMs) {
    if (processIdentity(pid, startedAt) === 'gone') return Date.now() - start
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
  }
  return null
}

/**
 * 只在身分**確定吻合**時送 signal。unknown 一律放手 ——
 * 寧可留下一隻要人手動清的 process，也不要對回收的 pid 開槍。
 * @param {number} pid @param {string|null} startedAt
 */
function killIfSameProcess(pid, startedAt) {
  if (processIdentity(pid, startedAt) !== 'alive') return
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    /* 剛好在這瞬間結束就算了 */
  }
}

// helper 的絕對路徑：不要用 new URL(...).pathname —— vitest 轉換後 import.meta.url
// 解出來的是根相對路徑（實測 /scripts/lib/managed-spawn.mjs），犧牲 parent 會 ERR_MODULE_NOT_FOUND。
// 從 repo root 推導才穩：vitest 的 cwd 固定是 repo root。
const HELPER_PATH = path.resolve(process.cwd(), 'scripts/lib/managed-spawn.mjs')

// 犧牲 parent：用 managed-spawn 起一個長命 child，把 child pid 印到 stdout 後就發呆等死。
const SACRIFICIAL_PARENT = `
import { spawnManaged } from '${HELPER_PATH}'
const child = spawnManaged(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
process.stdout.write(String(child.pid) + '\\n')
setInterval(() => {}, 1000)
`

describe('managed-spawn process identity fail-closed helpers', () => {
  it('非 ENOENT 的 /proc 讀取失敗是 unknown，不得冒充 process 已消失', () => {
    const denied = Object.assign(new Error('denied'), { code: 'EACCES' })
    const snapshot = readProcessSnapshot(123, () => {
      throw denied
    })

    expect(snapshot).toEqual({ kind: 'unknown' })
    expect(classifyProcessSnapshot(snapshot, 'known-starttime')).toBe('unknown')
    expect(
      readProcessSnapshot(123, () => `malformed ${'field '.repeat(30)}`),
      '缺少 comm 結尾括號的 malformed stat 不得碰巧被解析成 present'
    ).toEqual({ kind: 'unknown' })
  })

  it('只有 ENOENT 算 gone；相同／不同 starttime 分別算 alive／gone', () => {
    const missing = Object.assign(new Error('missing'), { code: 'ENOENT' })
    const gone = readProcessSnapshot(123, () => {
      throw missing
    })

    expect(classifyProcessSnapshot(gone, 'known-starttime')).toBe('gone')
    expect(classifyProcessSnapshot({ kind: 'present', starttime: '42' }, '42')).toBe('alive')
    expect(classifyProcessSnapshot({ kind: 'present', starttime: '43' }, '42')).toBe('gone')
    expect(classifyProcessSnapshot({ kind: 'present', starttime: '42' }, null)).toBe('unknown')
  })
})

describe('managed-spawn parent-death 契約（Linux only）', () => {
  it.skipIf(process.platform !== 'linux')(
    `owner 被 SIGKILL 後，direct child 於 5 秒內消失；skip reason: ${LINUX_ONLY_REASON}`,
    async () => {
      expect(
        processIdentity(process.pid, pidStarttime(process.pid)),
        'Linux 契約測試開始前必須能從 /proc 確認測試 process 身分；否則 fail closed'
      ).toBe('alive')

      const parent = spawn(process.execPath, ['--input-type=module', '-e', SACRIFICIAL_PARENT], {
        stdio: ['ignore', 'pipe', 'pipe'],
      })

      /** @type {number|null} */
      let childPid = null
      /** @type {string|null} */
      let childStartedAt = null
      const parentStartedAt = parent.pid ? pidStarttime(parent.pid) : null
      let stderr = ''
      parent.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8')
      })

      try {
        childPid = await new Promise((resolve, reject) => {
          let buffered = ''
          const timer = setTimeout(
            () => reject(new Error(`犧牲 parent 沒有回報 child pid；stderr=${stderr}`)),
            10_000
          )
          parent.stdout.on('data', (chunk) => {
            buffered += chunk.toString('utf8')
            const line = buffered.split('\n')[0]
            if (line && Number(line) > 0) {
              clearTimeout(timer)
              resolve(Number(line))
            }
          })
          parent.on('exit', (code) => {
            clearTimeout(timer)
            reject(new Error(`犧牲 parent 提早退出 code=${code}；stderr=${stderr}`))
          })
        })

        childStartedAt = pidStarttime(childPid)
        expect(
          processIdentity(childPid, childStartedAt),
          'kill owner 之前 child 必須是**確定**活著；unknown 也不行，那代表這輪沒驗到東西'
        ).toBe('alive')

        // 硬殺 owner：不給任何 JS callback 執行機會，複現 CI job 被取消的情境。
        process.kill(parent.pid, 'SIGKILL')

        const elapsed = await waitForProcessGone(childPid, childStartedAt, CONTRACT_DEADLINE_MS)

        expect(
          elapsed,
          `owner 被 SIGKILL 後 ${CONTRACT_DEADLINE_MS}ms 內 child pid ${childPid} 仍存在＝孤兒契約破裂`
        ).not.toBeNull()
      } finally {
        // 測試自己不得留下孤兒——不管上面成功或失敗。
        if (childPid) killIfSameProcess(childPid, childStartedAt)
        if (parent.pid) killIfSameProcess(parent.pid, parentStartedAt)
      }
    },
    20_000
  )
})
