// Slice 3：TOCTOU recheck 的回歸門檻。
//
// 為什麼這支必須存在（Qwen 2026-07-30 review M1）：
// slice 2 的契約測試在 child 回報 pid **之後**才殺 owner，那時 recheck 早就過了，
// 所以它只驗到 pdeathsig 那條路。實測把 `|| exit 9` 從 RECHECK_SCRIPT 刪掉，
// slice 2 依舊全綠 —— 整支 managed-spawn 相對 naive pdeathsig 的唯一新增價值
// （TOCTOU recheck）當時沒有任何自動門檻守著。
//
// 這支就是那道門檻。
//
// 怎麼確定性觸發而不賭 race：
// TOCTOU 的本質是「owner 在 prctl 之前就死了」。與其去搶那 0.2-0.4ms 的窗，
// 直接把 owner 的死亡搬到 spawn **之前** —— 用一個已經結束的 process 的 pid
// 當 expected parent。這樣 recheck 必然看到 $PPID ≠ expected，
// 等價於「窗內 owner 已死」，而且 100% 重現。
//
// 這不是模擬 kernel 行為：真的跑 setpriv、真的跑 sh、真的比對 $PPID。
// 唯一被固定的是「expected 不等於實際 parent」這個條件本身。

import { spawn } from 'node:child_process'

import { describe, expect, it } from 'vitest'

const RECHECK_EXIT_CODE = 9
const TIMEOUT_MS = 10_000
const LINUX_ONLY_REASON =
  'setpriv --pdeathsig 與 PR_SET_PDEATHSIG 是 Linux-only；非 Linux 不執行 TOCTOU 契約，也不宣稱已驗。'

if (process.platform !== 'linux') {
  console.warn(`[managed-spawn] SKIP TOCTOU contract: ${LINUX_ONLY_REASON}`)
}

/** @param {import('node:child_process').ChildProcess} child */
async function killAndWait(child) {
  if (child.exitCode !== null || child.signalCode !== null) return

  const exited = new Promise((resolve) => child.once('exit', resolve))
  if (child.exitCode !== null || child.signalCode !== null) return

  try {
    if (!child.kill('SIGKILL')) {
      throw new Error(`無法對 mutation child pid=${child.pid ?? 'unknown'} 送出 SIGKILL`)
    }
  } catch (error) {
    if (child.exitCode !== null || child.signalCode !== null) return
    throw error
  }

  const observedExit = await Promise.race([
    exited.then(() => true),
    new Promise((resolve) => setTimeout(() => resolve(false), 1_000)),
  ])
  if (!observedExit && child.exitCode === null && child.signalCode === null) {
    throw new Error(`mutation child pid=${child.pid ?? 'unknown'} 收到 SIGKILL 後仍未退出`)
  }
}

/** 取一個保證不是本 process 的 pid（起一個 process 讓它結束，回收它的 pid）。 */
async function deadPid() {
  const doomed = spawn('/bin/true', [], { stdio: 'ignore' })
  const pid = doomed.pid
  await new Promise((resolve) => doomed.on('exit', resolve))
  return pid
}

describe('managed-spawn TOCTOU recheck（Linux only）', () => {
  it.skipIf(process.platform !== 'linux')(
    `expected parent 不是實際 parent 時，child 必須自殺而不是活下來；skip reason: ${LINUX_ONLY_REASON}`,
    async () => {
      // 直接組 production 的 argv 形狀，但把 expected ppid 換成一個已死的 pid。
      // 這等價於「owner 死在 prctl 之前」——recheck 是唯一能救的機制。
      const { RECHECK_SCRIPT_FOR_TEST } = await import('../../scripts/lib/managed-spawn.mjs')
      const stalePpid = await deadPid()

      const child = spawn(
        'setpriv',
        [
          '--pdeathsig',
          'SIGKILL',
          '--',
          '/bin/sh',
          '-c',
          RECHECK_SCRIPT_FOR_TEST,
          'sh',
          process.execPath,
          '-e',
          'setInterval(() => {}, 1000)',
        ],
        {
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, MANAGED_SPAWN_EXPECTED_PPID: String(stalePpid) },
        }
      )

      try {
        const exitCode = await new Promise((resolve, reject) => {
          const timer = setTimeout(
            () =>
              reject(new Error(`child 在 ${TIMEOUT_MS}ms 內沒退出＝recheck 沒擋住＝TOCTOU 洞開著`)),
            TIMEOUT_MS
          )
          child.on('exit', (code) => {
            clearTimeout(timer)
            resolve(code)
          })
          child.on('error', (error) => {
            clearTimeout(timer)
            reject(error)
          })
        })

        // 斷言的是 recheck 自己的專屬離開碼，不是「反正它死了」——
        // 後者用 /bin/false 當 target 也會過，那就驗不到 recheck。
        expect(
          exitCode,
          `expected ppid 對不上時 child 必須以 ${RECHECK_EXIT_CODE} 離開；` +
            `實得 ${exitCode}。若為 0 代表 recheck 被拿掉或失效，TOCTOU 窗重新打開。`
        ).toBe(RECHECK_EXIT_CODE)
      } finally {
        // mutation 讓 recheck 失效時，這個 child 會活到 timeout；紅測試也不能留孤兒。
        await killAndWait(child)
      }
    },
    TIMEOUT_MS + 5_000
  )

  it.skipIf(process.platform !== 'linux')(
    `反向：expected parent 正確時，child 必須活下來（recheck 不得誤殺）；skip reason: ${LINUX_ONLY_REASON}`,
    async () => {
      // 沒有這一半，上面那條可以用「recheck 恆殺」通過 —— 那是另一種假綠。
      const { spawnManaged } = await import('../../scripts/lib/managed-spawn.mjs')
      const child = spawnManaged(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        stdio: ['ignore', 'pipe', 'pipe'],
      })

      const earlyExit = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(null), 1_500)
        child.on('exit', (code) => {
          clearTimeout(timer)
          resolve(code)
        })
      })

      try {
        expect(
          earlyExit,
          `owner 還活著，child 不該退出；實得 exit code ${earlyExit}` +
            `${earlyExit === RECHECK_EXIT_CODE ? '（正是 recheck 的碼＝recheck 誤殺合法 child）' : ''}`
        ).toBeNull()
      } finally {
        await killAndWait(child)
      }
    },
    10_000
  )
})
