// @ts-check
import { spawn } from 'node:child_process'
import { isMainThread } from 'node:worker_threads'

/**
 * 由 setpriv exec 起來的 recheck —— 也就是跑在 prctl **之後**。
 * owner 若死在 prctl 之前，此時 child 已被 reparent，$PPID 不會等於 expected。
 * exit 9 是「TOCTOU 窗口內 owner 已死」的專屬碼，方便測試與事後判讀。
 */
const RECHECK_SCRIPT = '[ "$PPID" = "$MANAGED_SPAWN_EXPECTED_PPID" ] || exit 9; exec "$@"'

/**
 * 匯出給 TOCTOU 回歸測試用。測試必須組出與 production **同一份** script，
 * 否則它驗的是自己抄的字串，改了 production 也不會紅。
 */
export const RECHECK_SCRIPT_FOR_TEST = RECHECK_SCRIPT

/**
 * managed-spawn — 產出「owner 死了就一定跟著死」的 direct child。
 *
 * 契約（seam，用戶 2026-07-28 確認）：
 *   owner process 被 SIGKILL 後，direct child 於 5 秒內停止服務且原 PID 消失。
 *
 * 為什麼契約必須由 kernel 執行、不能靠 JS callback：
 * 2026-07-27 在 jcv-dev 抓到 PID 4013155，來自 2026-07-02 一支被取消的 CI run，
 * 活了 24 天、在四核機器上吃掉約 1/4 CPU。它的 SIGTERM handler 已註冊
 * （agent-bridge-standalone/server.mjs:87-88），但實測送 SIGTERM 五秒不退、
 * SIGKILL 才收 —— 那個 process 的 event loop 已經卡死。
 *
 * 所以任何走 event loop 的收屍法在該狀態下都失效：
 *   - 測試的 afterEach cleanup（parent 被 kill 時根本不會跑）
 *   - child 的 stdin EOF handler（跟 SIGTERM handler 同一個 event loop）
 *   - child 的 SIGTERM handler（實證無效）
 * 只有 kernel 的 PR_SET_PDEATHSIG 不經過 event loop。
 *
 * 三方共識全文：.tmp/orphan-tdd/consensus.md
 */

/**
 * 這個平台是否給得出 kernel 層的 parent-death 保證。
 * PR_SET_PDEATHSIG 是 Linux-only。
 * @returns {boolean}
 */
export function parentDeathSupported() {
  return process.platform === 'linux'
}

/**
 * 產出一個受 kernel parent-death 保護的 direct child。
 *
 * 無法保證契約時**拋錯而不 spawn**：呼叫端寧可拿到明確錯誤，
 * 也不要拿到一個沒有保護的長命 process —— 那正是事故那隻孤兒的來歷。
 *
 * @param {string} command
 * @param {readonly string[]} [args]
 * @param {import('node:child_process').SpawnOptions} [options]
 * @returns {import('node:child_process').ChildProcess}
 */
export function spawnManaged(command, args = [], options = {}) {
  if (!parentDeathSupported()) {
    throw new Error(
      `managed-spawn: unsupported platform "${process.platform}" — ` +
        'kernel parent-death enforcement (PR_SET_PDEATHSIG) is Linux-only. ' +
        '此平台無法保證 owner 死亡時 child 一定跟著死，因此拒絕 spawn。' +
        '請在 Linux CI 上執行需要此契約的測試，不要在此平台宣稱已驗證。'
    )
  }

  // PDEATHSIG 武裝的是「建立這個 process 的 **thread**」，不是 process
  // （man 2 prctl：「the "parent" in this case is considered to be the *thread*
  //  that created this process」，kernel bugzilla 43300）。
  // 非 main thread 呼叫時，kernel 盯的是那條 thread 的 TID，而 recheck 讀的
  // `$PPID` 是 TGID —— 兩者會分叉，recheck 在語意上補不起來，只能拒絕。
  if (!isMainThread) {
    throw new Error(
      'managed-spawn: 只能從 main thread 呼叫。PR_SET_PDEATHSIG 綁的是建立 child 的 thread，' +
        'worker thread 結束時 kernel 會殺掉 child 但 owner process 還活著，而 getppid() 看不到那個 thread 已死。'
    )
  }

  // shell:true 會多插一層 process，child 就不是 owner 的 direct child，
  // recheck 的 expected parent 會對不上；uid/gid 改變 credential 會讓 kernel
  // 清掉 pdeathsig（man 2 prctl）。兩者都讓契約失效，直接拒絕而不是默默降級。
  if (options.shell) {
    throw new Error('managed-spawn: 不支援 shell:true（多一層 process 會讓 direct-child 前提破掉）')
  }
  if (options.uid != null || options.gid != null) {
    throw new Error('managed-spawn: 不支援 uid/gid（credential 變更會讓 kernel 清掉 pdeathsig）')
  }

  // 時間軸被兩段無縫貼滿，中間沒有縫：
  //   owner 死在 prctl **之後** → kernel 送 SIGKILL，不經 event loop
  //   owner 死在 prctl **之前** → 沒有 signal，但 sh 起來時 child 已被 reparent，
  //                              $PPID ≠ expected → exit 9 自殺
  // 之所以沒縫，是因為 sh 讀 $PPID 這件事發生在 prctl 之後（setpriv exec 它）。
  //
  // 順序不可換：先 prctl 再 recheck。反過來寫（sh 先檢查再 exec setpriv）
  // 實測仍會漏孤兒 —— 那樣 recheck 落在窗口之前，等於沒檢查。
  //
  // 三次 exec、零次 fork，所以 spawn 回傳的 child.pid 從頭到尾就是 target 的 pid。
  // argv 用位置參數傳（`sh -c SCRIPT sh "$@"`），內容含空白／$／引號／glob／空字串
  // 都原樣通過；**絕對不可**把 command/args 字串內插進 RECHECK。
  return spawn(
    'setpriv',
    ['--pdeathsig', 'SIGKILL', '--', '/bin/sh', '-c', RECHECK_SCRIPT, 'sh', command, ...args],
    {
      ...options,
      env: {
        ...(options.env ?? process.env),
        MANAGED_SPAWN_EXPECTED_PPID: String(process.pid),
      },
    }
  )
}
