// @ts-check
//
// Turn contract 的存放位置。
//
// 放在 `$(git rev-parse --git-common-dir)/claude-turn-contracts/` 而不是 `.tmp/`：
// `.tmp/` 在本 repo 是討論過程的暫存區，會被隨手清掉，而 contract 被清掉等於 guard 消失。
// git common dir 對所有 worktree 共用、不進版控、也不會被 `.tmp` 清理波及。

import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const DIR = 'claude-turn-contracts'

/** @returns {string|null} contract 根目錄，取不到 git dir 時回 null（呼叫端據此放行） */
export function contractRoot(cwd = process.cwd()) {
  if (process.env.CLAUDE_TURN_CONTRACT_ROOT) return process.env.CLAUDE_TURN_CONTRACT_ROOT
  try {
    const gitDir = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    if (!gitDir) return null
    return path.resolve(cwd, gitDir, DIR)
  } catch {
    return null
  }
}

/** 同一個 session 只有一份 active contract；turn 級歷史另存，不影響裁決。 */
export function contractPathFor(sessionId, cwd = process.cwd()) {
  const root = contractRoot(cwd)
  if (!root) return null
  const safe = String(sessionId || 'no-session').replace(/[^A-Za-z0-9_-]/gu, '_')
  return path.join(root, `${safe}.json`)
}

/**
 * 原子寫入 contract：先寫暫存檔、`fsync`、再 `rename` 蓋過去。
 *
 * 2026-08-25 Codex R7：三處都是直接 `writeFileSync(file, json)`
 * （`turn-contract.mjs:91`、`turn-contract-autostart.mjs:118`、
 * `claude-stop-guard.mjs:140` 的 `persistIntervention`）。`writeFileSync` 會**先把
 * 檔案 truncate 成 0 再寫**——中途被 kill／磁碟滿／process 被 hook timeout 砍掉，
 * 留下的就是半截 JSON。
 *
 * 我上一輪才為「contract 讀不出來會把 session 卡死」加了逃生口，那是治症狀；
 * **這裡是 corrupt 的來源**。同 `rename` 在同一個檔案系統上是原子的：
 * 讀者要嘛看到舊的完整內容、要嘛看到新的完整內容，不會看到半截。
 *
 * 暫存檔名帶 pid：兩個 process 同時寫不會互相截斷對方的暫存檔
 * （`rename` 誰後到誰贏，那是 last-write-wins，本來就是這個設計的語意）。
 *
 * @param {string} file 目標路徑
 * @param {string} data 完整內容（呼叫端自己帶結尾換行）
 * @param {{ beforeRename?: (tmp: string) => void }} [hooks] 只給測試用：
 *   在 `rename` **之前**呼叫，讓測試能觀察「暫存檔已寫好、目標檔還沒被動」
 *   這個中間狀態。沒有這個口，atomic 這件事只能靠讀 code 相信——
 *   而「相信」不是 witness（`feedback_assertion_on_an_unreached_path_is_empty`）。
 */
export function writeContractAtomic(file, data, hooks = {}) {
  const tmp = `${file}.tmp.${process.pid}`
  reapOrphanTemps(file)

  let fd
  try {
    fd = openSync(tmp, 'w')
    writeFileSync(fd, data)
    // fsync 之後才 rename：沒有 flush 的話 crash 可能留下 rename 完成但內容是空的檔。
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    hooks.beforeRename?.(tmp)
    renameSync(tmp, file)
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        /* 已經關掉了 */
      }
    }
    // rename 成功的話 tmp 已經不存在；失敗的話不要留半截檔案在那裡。
    try {
      rmSync(tmp, { force: true })
    } catch {
      /* 清不掉不影響正確性 */
    }
  }
}

/**
 * 清掉**已死 writer** 留下的暫存檔。
 *
 * 2026-08-25 Codex R9：`writeContractAtomic` 的 `finally` 只在同一個 process 內
 * 有效——被 `SIGKILL` 的那個路徑（正是我補的 crash witness 證明的那條）
 * `finally` 根本跑不到，暫存檔就永遠留在那裡。我當時在測試註解裡寫
 * 「可接受」，他指出那不符合 failure-domain 外 reaper 規則
 * （`docs/decisions/2026-07-31-incident-fix-needs-end-to-end-witness.md`）：
 * **清理要在它要清理的那個失敗模式裡也跑得到**，`finally` 只能是 fast path。
 *
 * 所以清理改在**下一次寫入時**做（next-run reaper）：它不在崩掉的那個 process
 * 裡，所以那個失敗模式殺不掉它。邊界寫清楚——**「只要還有下一次寫入」**：
 * 從此再也沒有人寫這份 contract 的話，暫存檔就留在那裡（那時也沒有人在等它）。
 *
 * **只清 PID 已經不存在的**：`process.kill(pid, 0)` 不送訊號、只檢查存在性。
 * 另一個 process 正在寫的暫存檔絕對不能刪，否則就是我自己造出 corrupt
 * （`feedback_my_fix_created_the_bug_i_was_fixing`）。
 * PID 存在但屬於別人（PID 重用）時保守不刪：多留一個孤兒檔遠比刪掉 live writer 好。
 *
 * @param {string} file 目標 contract 路徑（用它的目錄與檔名前綴找孤兒）
 */
function reapOrphanTemps(file) {
  try {
    const dir = path.dirname(file)
    const base = `${path.basename(file)}.tmp.`
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(base)) continue
      // **嚴格 canonical decimal**：`Number()` 太寬鬆。2026-08-26 Codex R10 實測
      // `+999999` 被當成合法 PID 並在該 PID 不存在時**刪掉別人的檔案**。
      // 同類還有 `0x1F`→31、`1e3`→1000、前導空白。
      // 我們自己寫的檔名一定是 `${file}.tmp.${process.pid}`——純十進位、無前綴、
      // 無前導零。長得不一樣就**不是我們的檔**，一律不碰。
      const suffix = name.slice(base.length)
      if (!/^[1-9]\d*$/u.test(suffix)) continue
      const pid = Number(suffix)
      // 上面的 regex 已經保證是正整數十進位；這行是 defensive 的第二道。
      if (!Number.isInteger(pid) || pid <= 0) continue
      if (pid === process.pid) continue // 自己的
      try {
        process.kill(pid, 0)
        continue // 還活著 —— 可能正在寫，不能刪
      } catch (err) {
        // ESRCH = 沒有這個 process；EPERM = 存在但不是我的（PID 重用）→ 保守不刪
        if (/** @type {any} */ (err)?.code !== 'ESRCH') continue
      }
      try {
        rmSync(path.join(dir, name), { force: true })
      } catch {
        /* 清不掉不影響正確性 */
      }
    }
  } catch {
    /* 目錄讀不到就算了——reaper 失敗不得影響寫入 */
  }
}

/**
 * Append 一行到 guard 的裁決 log。
 *
 * 為什麼連 append 也要住在這裡：2026-08-25 Codex R9 打出
 * `appendFileSync(file, json, { flag: 'w' })` —— **append API 加一個 flag 就變成
 * truncating write**，而我的 gate 掃的是 API 名字，所以 37/37 全綠。那是同一個
 * semantic class 第三次穿過（`writeFileSync` 名字 → 6 個名字 → 還是名字），
 * 鐵律 16 說這時候要停下重審模型、不是再加一條窄 gate
 * （`docs/decisions/2026-07-31-incident-fix-needs-end-to-end-witness.md`）。
 *
 * 新模型改問「能拿到什麼」而不是「用了什麼」：被發現的 producer 不 import 任何
 * write-capable 的 `node:fs` primitive，寫入走這個模組的兩個出口。gate 驗的是
 * import binding 的**允許讀取名單**——未知的新 fs API 預設被擋，不需要有人先想到它。
 *
 * ⚠️ 2026-08-28 R17 縮小宣稱：這仍然是**偵測**，不是能力封閉。它擋得住「用正常
 * 寫法拿到 fs」，擋不住 `process.getBuiltinModule`、借 `node:child_process` 的殼、
 * 或把 fs 藏進一支不碰 contract 路徑的 helper。四種已知漏報都用可重跑的反例釘在
 * `tests/scripts/turn-contract-producer.test.js` 的「已知漏報」那組。
 *
 * @param {string} file log 路徑
 * @param {string} line 已經帶好結尾換行的一行
 */
export function appendLogLine(file, line) {
  writeFileSync(file, line, { flag: 'a' })
}

/**
 * 移除 contract（`turn-contract clear` 專用）。
 *
 * 2026-08-26 Codex R10：`rmSync` 原本留在 producer 的允許名單裡，理由是
 * 「動檔案系統但不寫檔案內容」。他指出那個理由**不足以排除它**——
 * producer 可以在 atomic save 前 `rmSync(file)`，中間就有一刻檔案不存在，
 * old-or-new 保證直接破掉。而且讀者那一刻看到的是 `NO_ACTIVE_CONTRACT`，
 * 比 corrupt 更糟：它看起來像「沒有工作帳」而不是「有東西壞了」。
 *
 * 所以刪除也收進 store 成為具名操作，`rmSync` 從 producer 的允許名單裡拿掉——
 * 「能拿到什麼」的邊界要涵蓋破壞的方式，不只是「寫入」那一種。
 * （涵蓋到什麼程度見 `appendLogLine` 上面那段的 R17 縮小宣稱。）
 *
 * @param {string} file
 * @returns {boolean} 有沒有真的刪掉
 */
export function removeContract(file) {
  if (!file || !existsSync(file)) return false
  rmSync(file)
  return true
}

// ── Compare-and-swap：contract 有第三個 writer，而它會蓋掉別人的工作 ────────
//
// 2026-08-28 Codex R15：`isSettled` 已經被 CLI 與 autostart 共用，但
// `claude-stop-guard.mjs` 的 `persistIntervention()` 是**第三個 writer**——
// 讀一次、算一次、rename 一次，中間**沒有鎖也沒有 CAS**。他給的確定性交錯：
// 在 read 之後、rename 之前插入一筆 `turn-contract add W1 ready`，最後檔案是
//
//     {"itemsAfter":[],"interventionCount":1}
//
// 那筆 W1 憑空消失。`writeContractAtomic` 的 rename 只保證讀者不會看到**半截
// JSON**；它對「拿舊快照蓋掉新狀態」完全沒有意見——atomicity 不是 isolation。
//
// 修法有兩層，兩層都必要：
//
//   1. **互斥鎖**（`withContractLock`）：合作的 writer 根本不會交錯。
//      `O_EXCL` 建 `<contract>.lock`，內容是持有者 pid；持有者死了才准搶
//      （同 `reapOrphanTemps` 的嚴格 canonical decimal 判準）。
//   2. **CAS**（`updateContractAtomic`）：寫回前重讀，內容跟讀到的那份不一樣
//      就**重讀重算**，不盲蓋。這一層擋的是「不走鎖的 writer」——例如手動
//      `cat > contract.json`、或未來某支忘了走正門的程式。
//
// 誠實邊界：CAS 的重讀與 rename 之間仍有一個殘餘視窗，非合作 writer 若正好
// 落在那個視窗內還是會被蓋掉。鎖關掉的是合作 writer 的整段視窗；CAS 把非合作
// writer 的視窗從「整個 read-modify-write」縮到「兩個 syscall」。這不是零，
// 所以寫在這裡，不寫成 commit message 裡的「已解決」。

/**
 * 這個 process 目前持有的鎖：`lock 路徑 → 我寫進去的 token`。
 * `process.exit()` 會跳過 `finally`（`fail()` 就是這樣走的），靠 exit hook 收。
 *
 * 存 token 而不只是路徑：鎖可能在我還握著的時候被別人**依時間**搶走
 * （見 `reapStaleLock`）。那時候鎖檔已經是別人的了，我收工時再 `rmSync`
 * 就是把別人的鎖刪掉——那正是「我的修法造出我在修的那個 bug」。
 * @type {Map<string, string>}
 */
const HELD_LOCKS = new Map()
let exitHookInstalled = false

/** 只有鎖檔內容還是我寫的那個 token 才刪。 */
function releaseLock(lock, token) {
  try {
    if (readFileSync(lock, 'utf8') !== token) return false
  } catch {
    return false // 已經不在了
  }
  try {
    rmSync(lock, { force: true })
    return true
  } catch {
    return false
  }
}

function installLockExitHook() {
  if (exitHookInstalled) return
  exitHookInstalled = true
  process.on('exit', () => {
    for (const [lock, token] of HELD_LOCKS) releaseLock(lock, token)
  })
}

/** 同步 sleep。`Atomics.wait` 是真的讓出 CPU，不是 busy loop。 */
function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  } catch {
    const until = Date.now() + ms
    while (Date.now() < until) {
      /* 沒有 SharedArrayBuffer 時的退路 */
    }
  }
}

/**
 * @param {string} file contract 路徑
 * @returns {string} 它的鎖檔路徑
 */
export function lockPathFor(file) {
  return `${file}.lock`
}

/**
 * 這把鎖可以搶了嗎？
 *
 * ── 2026-08-28 R16：**判準換單位** ─────────────────────────────────────────
 *
 * 上一版問的是「持有者還活著嗎」。那個問題**沒有上界**：pid 會被重用（重開機
 * 之後幾乎必然），於是一把死掉的鎖被一個毫無關係的活 process 認領，`add` /
 * `clear` / `init --force` 全部永久 rc=2，而 CLI 當時連一條救援指令都沒有。
 * 修法前根本沒有鎖，所以這個卡死是**修法自己造出來的**，比它修掉的 lost-update
 * 更難救（鐵律 16：同一 class 連續穿過修法就停下重審模型，不是再列舉一種形狀）。
 *
 * 現在問的是「這把鎖有沒有超過它的壽命」。pid 存活性降級成**加速條件**：
 * 持有者已經證實死了就不必等滿 `staleMs`。兩條是 OR，不是 AND：
 *
 *   持有者證實已死            → 立刻可搶
 *   鎖比 staleMs 舊           → 可搶（不管 pid 說什麼；pid 重用不再能鎖死）
 *   其餘（活著且還新）        → 不可搶
 *
 * ## 已知缺口（2026-08-28 R17：上一版這一段講反了，這裡改成實測成立的版本）
 *
 * **(1) 被搶就會靜默掉資料。** 上一版寫「被搶不等於資料被蓋掉——release 會比對
 * token，CAS 也還在」。實測相反：token 比對只保住鎖檔的歸屬，保不住 contract 的
 * 內容；CAS 只縮小視窗、不消滅它（同檔 `updateContractAtomic` 的說明自己就寫了
 * 這件事）。可重跑的反例——同一份 contract 八個並行 `add`，只改 staleMs：
 *
 *     staleMs=0     → 落地 4/8、5/8（三次量測），八個子行程 rc **全部 0**
 *     staleMs=1     → 6/8、8/8
 *     staleMs=30000 → 8/8（預設值；三次量測都是 8/8）
 *
 * 所以 `staleMs` **不再是可以從環境變數調的旋鈕**（R16 一度是；那是把一個會靜默
 * 吃掉資料的開關交給正在慌張的人）。它是下面的模組常數，只有測試能用
 * `opts.lockStaleMs` 注入。人的逃生口是 `turn-contract unlock`——那條是明講的、
 * 一次性的、而且會把原持有者印出來。
 *
 * **(2) 「任何鎖最遲 staleMs 之後一定可以搶」是錯的。** 年齡是
 * `Date.now() - statSync(lock).mtimeMs`，mtime 在未來就永遠不算過期。反例：
 *
 *     printf '<活著的 pid> tok' > "$R/s.json.lock"
 *     python3 -c "import os,time; t=time.time()+600; os.utime('$R/s.json.lock',(t,t))"
 *     node scripts/turn-contract.mjs add W2 x     # → rc=2 CONTRACT_LOCK_TIMEOUT，永遠
 *     node scripts/turn-contract.mjs unlock       # → rc=0，救得回來
 *
 * 時鐘往回調、NFS skew 都到得了這個狀態。`statSync` 失敗那條 `return false` 同理。
 * 這一條**沒有修**，只有 `unlock` 這條救援路徑，並由測試釘住現況。
 *
 * 邊界：臨界區跑超過 `staleMs`（30s）的持有者會被搶。這裡的臨界區是
 * 「讀一次 + JSON mutate + 一次 atomic write」，量級是毫秒；預設等鎖上限才 3s。
 * 「毫秒級」是**現況觀察不是機制保證**——沒有東西擋住有人把臨界區寫長。
 *
 * pid 判準仍跟 `reapOrphanTemps` 一致：**嚴格 canonical decimal 才當成 pid**
 * （`+999999` / `0x1F` / `1e3` 都不是我們寫的）。鎖內容是 `<pid> <token>`，
 * 取第一個欄位當 pid——舊格式（只有 pid）照樣讀得動。
 *
 * @param {string} lock
 * @param {number} staleMs 鎖的壽命上限（毫秒）
 * @returns {boolean} 有沒有真的清掉
 */
function reapStaleLock(lock, staleMs) {
  let raw
  try {
    raw = readFileSync(lock, 'utf8').trim()
  } catch {
    return false // 已經不見了：下一輪 openSync 自然會成功
  }

  let ageMs = Number.POSITIVE_INFINITY
  try {
    ageMs = Date.now() - statSync(lock).mtimeMs
  } catch {
    return false // 讀不到 mtime 就不敢動
  }
  const expired = ageMs >= staleMs

  const pidField = raw.split(/\s+/u)[0]
  if (/^[1-9]\d*$/u.test(pidField)) {
    const pid = Number(pidField)
    if (pid !== process.pid) {
      let alive = true
      try {
        process.kill(pid, 0)
      } catch (err) {
        // ESRCH = 沒有這個 process；EPERM = 存在但不是我的（pid 重用）→ 當成活著
        alive = /** @type {any} */ (err)?.code !== 'ESRCH'
      }
      // 活著就只能等它過期。跟上一版的關鍵差別是「有一條會過期的路」，
      // **不是**「一定等得到」——mtime 在未來時這條路不通（見檔頭「已知缺口 (2)」，
      // 那時的救援是 `turn-contract unlock`）。
      if (alive && !expired) return false
    }
    // pid 是自己卻不在 HELD_LOCKS 裡 = 上一輪洩漏的（exit hook 沒跑到），清掉
  } else if (!expired) {
    // 內容不是 pid：只有夠舊才敢動（持有者在寫 pid 之前就被砍掉的空檔）
    return false
  }

  try {
    rmSync(lock, { force: true })
    return true
  } catch {
    return false
  }
}

/**
 * **逃生口**：無條件把鎖打掉，回報原本是誰持有。
 *
 * 2026-08-28 R16：上一版沒有這個。鎖一旦卡死，`clear` 與 `init --force` 也都在
 * 鎖後面，使用者只剩「自己去 `rm` 一個沒寫進任何文件的路徑」。控制項要有人
 * 救得回來才算控制項，不然它只是另一種當機。
 *
 * @param {string} file contract 路徑
 * @returns {string|null} 原本的鎖內容（沒有鎖就是 null）
 */
export function breakContractLock(file) {
  const lock = lockPathFor(file)
  let holder = null
  try {
    holder = readFileSync(lock, 'utf8').trim()
  } catch {
    return null
  }
  try {
    rmSync(lock, { force: true })
  } catch {
    return null
  }
  HELD_LOCKS.delete(lock)
  return holder || '(空白)'
}

/**
 * hook 路徑（`UserPromptSubmit` autostart、`Stop` guard）的等鎖上限。
 *
 * 2026-08-28 R16：這兩支跑在**每一次 prompt / 每一次 Stop** 上，而預設等鎖是
 * 3000ms。鎖一卡死，使用者拿到的是每次 prompt 安靜多等 3 秒——沒有任何訊息，
 * 只有「Claude 好像變慢了」。hook 的預算是 5 秒，一支 fail-open 的 hook 花掉
 * 其中 3 秒買一個它本來就會放棄的東西，是純虧損。
 *
 * 這兩支搶不到鎖的正確行為是**立刻放棄**：autostart 不開帳（下一次 prompt 再開），
 * stop-guard 不寫回（改由 append-only log 記帳，見 `claude-stop-guard.mjs`）。
 */
/**
 * 鎖的壽命上限。**刻意不是環境變數**（2026-08-28 R17）。
 *
 * R16 讓它吃 `CLAUDE_TURN_CONTRACT_LOCK_STALE_MS`，並在三份文件裡寫成「使用者
 * 可調的緊急旋鈕」。實測（八個並行 `add`，只改這一個值）：
 *
 *     staleMs=0     → 落地 4/8、5/8，子行程 rc 全部 0（靜默掉資料）
 *     staleMs=30000 → 8/8
 *
 * 調小它不會讓人更快拿到鎖，只會讓互斥退化成 CAS 而 CAS 只縮小視窗。給正在
 * 慌張的人的旋鈕不可以是「讓寫入互相蓋掉」的那一個——所以這條路整個拿掉，
 * 逃生口只留 `turn-contract unlock`（明講、一次性、會印出原持有者）。
 * 測試要短壽命時用 `opts.lockStaleMs` 注入，或直接把鎖檔的 mtime 調舊。
 */
const LOCK_STALE_MS = 30000

export const HOOK_LOCK_TIMEOUT_MS = 250

/**
 * 拿著 contract 的互斥鎖跑 `fn`。搶不到就丟錯——**盲蓋比失敗嚴重**。
 *
 * @template T
 * @param {string} file contract 路徑
 * @param {() => T} fn 臨界區
 * @param {{lockTimeoutMs?: number, lockStaleMs?: number, lockPollMs?: number}} [opts]
 *   `lockStaleMs` **只給測試注入**：它一調小就會靜默掉資料（見 `reapStaleLock`
 *   的「已知缺口 (1)」的實測數字），所以刻意沒有對應的環境變數。
 * @returns {T}
 */
export function withContractLock(file, fn, opts = {}) {
  const lock = lockPathFor(file)
  // 不可重入：自己等自己是永遠等不到的死鎖，寧可立刻炸給人看。
  if (HELD_LOCKS.has(lock)) throw new Error(`CONTRACT_LOCK_REENTRANT：${lock}`)

  // **等鎖時間** env 優先於 opts：env 是人在現場的旋鈕（也是測試用的），
  // opts 只是呼叫端的預設值。反過來的話 hook 路徑寫死的 250ms 會讓人連調都調不動。
  // 2026-08-28 R17：**鎖的壽命（staleMs）沒有 env 旋鈕**——調小它不會讓人更快
  // 拿到鎖，只會讓並行的寫入互相蓋掉而且 rc 全 0（實測數字在 `reapStaleLock`）。
  // 「慌張的人手上的旋鈕」和「會靜默毀資料的旋鈕」不可以是同一個。
  const timeoutMs = Number(
    process.env.CLAUDE_TURN_CONTRACT_LOCK_TIMEOUT_MS ?? opts.lockTimeoutMs ?? 3000,
  )
  const staleMs = Number(opts.lockStaleMs ?? LOCK_STALE_MS)
  const pollMs = Number(opts.lockPollMs ?? 20)
  const deadline = Date.now() + timeoutMs

  mkdirSync(path.dirname(file), { recursive: true })
  installLockExitHook()

  // 鎖內容 = `<pid> <token>`：pid 讓別人判斷持有者死沒死，token 讓**我**判斷
  // 這把鎖還是不是我的（過期被搶走之後就不是了）。
  const token = `${process.pid} ${randomUUID()}`

  let fd
  let reaped = 0
  for (;;) {
    try {
      fd = openSync(lock, 'wx')
      break
    } catch (err) {
      if (/** @type {any} */ (err)?.code !== 'EEXIST') throw err
      if (reaped < 5 && reapStaleLock(lock, staleMs)) {
        reaped += 1
        continue
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `CONTRACT_LOCK_TIMEOUT：${lock} 被別的 writer 持有超過 ${timeoutMs}ms。` +
            '搶不到鎖就不寫——盲蓋會把對方剛登記的工作吃掉。' +
            `\n  正常情況下這把鎖會在 ${staleMs}ms 之後被下一個 writer 判定過期並回收，` +
            '**但那不保證**：判定用的是鎖檔的 mtime，mtime 在未來就永遠不算過期；' +
            '而且「回收」只在有下一個 writer 來搶的時候才發生（見本檔 §(2)）。' +
            '\n  不想等、或它根本不會過期，就跑 `node scripts/turn-contract.mjs unlock`' +
            '（會印出原本的持有者）。',
        )
      }
      sleepSync(pollMs)
    }
  }

  HELD_LOCKS.set(lock, token)
  try {
    writeFileSync(fd, token)
    closeSync(fd)
    fd = undefined
    return fn()
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        /* 已經關掉了 */
      }
    }
    HELD_LOCKS.delete(lock)
    releaseLock(lock, token)
  }
}

/**
 * **contract 內容 read-modify-write 的唯一入口**：鎖 → 讀 → `mutate` → CAS →
 * atomic write。
 *
 * 「唯一」的範圍要講精確（2026-08-28 R17）：`init` 的整份覆蓋與 `clear` 的刪除
 * 走 `withContractLock` 直接寫——它們不 modify 既有內容，所以不經這裡。而且這是
 * **慣例，不是機制**：沒有 gate 擋住有人在鎖外面自己 `writeContractAtomic`。
 *
 * `mutate` 拿到的**一定是剛從硬碟讀出來的那份**，不是呼叫端記憶體裡的舊快照；
 * CAS 失敗（寫回前檔案已經被改）就丟掉這次結果、重讀重跑 `mutate`。所以
 * `mutate` 必須是 pure 的（同樣輸入同樣輸出、不要有副作用），它會被重跑。
 *
 * `revision` 由這裡單調遞增：它是給人與測試看的「這份被寫過幾次」，
 * CAS 本身比對的是**整份原始內容**（比 revision 強：涵蓋所有欄位，也擋得住
 * 「有人改了內容但沒動 revision」）。
 *
 * @template {Record<string, any>} C
 * @param {string} file
 * @param {(current: C, ctx: {attempt: number}) => C|null} mutate 回傳 null = 放棄這次寫入
 * @param {{
 *   readFile?: (p: string) => string,
 *   writeFile?: (p: string, data: string) => void,
 *   beforeWrite?: (ctx: {file: string, attempt: number, before: string}) => void,
 *   maxAttempts?: number,
 *   lock?: boolean,
 *   lockTimeoutMs?: number, lockStaleMs?: number, lockPollMs?: number,
 * }} [opts] `readFile`/`writeFile` 只給測試注入假硬碟用——注入時沒有真檔案可鎖，
 *   所以自動跳過 OS 鎖，CAS 仍然照跑。`beforeWrite` 是**測試專用**的交錯注入點：
 *   在「讀完、算完、還沒寫」的那一刻呼叫，讓 lost-update 可以被確定性重現。
 * @returns {C|null} 實際寫下去的內容；`mutate` 放棄時回 null
 */
export function updateContractAtomic(file, mutate, opts = {}) {
  const injectedIo = Boolean(opts.readFile || opts.writeFile)
  const readFile = opts.readFile || ((p) => readFileSync(p, 'utf8'))
  const writeFile = opts.writeFile || ((p, data) => writeContractAtomic(p, data))
  const maxAttempts = Number(opts.maxAttempts ?? 5)

  const body = () => {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const before = readFile(file)
      const current = JSON.parse(before)
      const next = mutate(current, { attempt })
      if (next == null) return null
      next.revision = (Number.isInteger(current?.revision) ? current.revision : 0) + 1
      const data = `${JSON.stringify(next, null, 2)}\n`

      opts.beforeWrite?.({ file, attempt, before })

      // CAS：寫回前確認檔案還是我們讀到的那一份。不一樣 = 有人插隊 → 重讀重算。
      let after
      try {
        after = readFile(file)
      } catch {
        after = undefined
      }
      if (after !== before) continue

      writeFile(file, data)
      return next
    }
    throw new Error(
      `CONTRACT_CAS_EXHAUSTED：${file} 在 ${maxAttempts} 次嘗試內一直被別的 writer 改動——` +
        '寧可不寫也不要拿舊快照蓋掉它。',
    )
  }

  if (opts.lock === false || injectedIo) return body()
  return withContractLock(file, body, opts)
}
