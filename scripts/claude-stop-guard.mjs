#!/usr/bin/env node
// @ts-check
//
// Claude Code Stop hook adapter：讀 stdin → 呼叫純本機 verifier → 輸出 hook JSON。
//
// **刻意不併進 `scripts/claude-code-hook.sh idle`**：那支碰 network、吞掉所有失敗、
// 固定 `exit 0`，實測中位數 5,115ms 而 hook timeout 是 5 秒。enforcement 要純本機、
// 短、fail loud——把裁決放進一支會吞錯的 telemetry 腳本裡，等於沒有裁決。
//
// 現況量測（2026-08-25，Codex 對本 session transcript）：Stop hook 跑了 113 次，
// `preventedContinuation:true` **0 次**、`hasOutput:true` **0 次**。
// seam 一直在跑，但它從來沒有裁決過任何事。
//
// ## 模式
//
//   shadow （預設）：永遠 allow，只把 verdict 寫進 log。累積 corpus 用。
//   enforce         ：verdict 不過就回 `{"decision":"block"}` 讓 Claude 繼續動作。
//
// 由 contract 自己的 `mode` 欄決定；`CLAUDE_STOP_GUARD_MODE` 可覆寫（測試與緊急關閉用）。
//
// ## 為什麼 fail closed 於「contract 壞掉」
//
// 若把「讀不到／解析失敗」當成「沒有 contract」而放行，那把檔案弄壞就是繞過 guard
// 最省事的方法。所以：**沒有 contract 檔 = 放行（普通問答）；有檔但壞掉 = 不放行**。
//
// Run: node scripts/claude-stop-guard.mjs   （stdin 吃 Claude Code 的 Stop payload）

import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { evaluate, shouldGiveUp, stateHash } from './lib/turn-contract.mjs'
import {
  HOOK_LOCK_TIMEOUT_MS,
  appendLogLine,
  contractPathFor,
  contractRoot,
  updateContractAtomic,
} from './lib/turn-contract-store.mjs'

const readStdin = () =>
  new Promise((resolve) => {
    let buf = ''
    if (process.stdin.isTTY) return resolve('')
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (c) => {
      buf += c
    })
    process.stdin.on('end', () => resolve(buf))
    setTimeout(() => resolve(buf), 2000).unref?.()
  })

/** @param {object} payload */
export function decide(payload, deps = {}) {
  const readFile = deps.readFile || ((p) => readFileSync(p, 'utf8'))
  const fileExists = deps.fileExists || ((p) => existsSync(p))
  const pathExists = deps.pathExists || ((p) => existsSync(p))

  const file = deps.contractPath || contractPathFor(payload?.session_id)
  if (!file || !fileExists(file)) {
    // 沒有 active contract：普通問答，不干涉。這是避免誤報的第一道。
    return { allow: true, why: 'NO_ACTIVE_CONTRACT', verdict: null, file }
  }

  /**
   * contract 讀不出來時的**逃生口**。
   *
   * 2026-08-25 Codex R5 指出、實測確認的 wedge：contract 檔案一旦壞掉，
   *   - stop-guard `JSON.parse` 失敗 → `CONTRACT_UNREADABLE` → enforce 下永遠 block
   *   - `STOP_GUARD_STALLED` 逃生口不通——它要讀 `contract.lastStateHash`，而 contract 就是讀不出來的那個
   *   - autostart 的 `isSettled` 讀不出來回 false → `ALREADY_ACTIVE` → **開不了新帳**
   * 三條路同時堵死，session 卡死且無法自我修復。
   *
   * 「第二次」由 `alreadyBlockedForUnreadable()` 認（讀本 guard 自己的 append-only log），
   * 不是 `stop_hook_active`——那是別人的訊號。對稱於 `STOP_GUARD_STALLED`：
   * **block 一次讓人看到，第二次明講機械失敗並放行。**
   *
   * ⚠️ 2026-08-25 Codex R8：這裡本來在解析 `mode` **之前**就 return，於是
   * **shadow 模式（預設）也會 block**——而 header、decision doc、HOOKS-INSTALL
   * 三處都寫著「shadow 永遠放行，只把 verdict 寫進 log」。實測預設環境餵一份
   * 壞掉的 contract：
   *
   *     {"decision":"block","reason":"TURN_CONTRACT_PENDING [INVALID_RECEIPT] …"}
   *
   * 契約與行為分家，而且是**最容易被信任**的那種：三份文件講同一件事、都錯。
   * mode 現在在這個 closure 之前就解析好，unreadable 一樣尊重它。
   *
   * 為什麼不乾脆第一次就放行：那會讓「把 contract 弄壞」變成繞過 guard 最省事的方法。
   * 為什麼不永遠 block：壞掉的 receipt 不是「你還有事沒做」的證據——
   * 拿它當證據等於憑空發明未完成項。fail-closed 的對象是「有證據顯示沒做完」，
   * 不是「證據本身讀不出來」。
   *
   * @returns {object} 裁決
   */
  // contract 讀不出來時拿不到 `contract.mode`，但 env / deps 的 mode 仍然有效——
  // shadow 是整支 guard 的全域開關，不該因為 contract 壞掉就失效。
  const modeForUnreadable = deps.mode || process.env.CLAUDE_STOP_GUARD_MODE || 'shadow'

  const unreadable = (actionable) => {
    const escaped = alreadyBlockedForUnreadable(file, deps)
    const verdict = { ok: false, codes: ['INVALID_RECEIPT'], actionable }
    // shadow：永遠放行，只把 verdict 寫進 log（與 header/decision/HOOKS-INSTALL 一致）。
    if (modeForUnreadable !== 'enforce') {
      return { allow: true, why: 'CONTRACT_UNREADABLE', verdict, file, mode: modeForUnreadable }
    }
    return {
      allow: escaped,
      why: escaped ? 'CONTRACT_UNREADABLE_GAVE_UP' : 'CONTRACT_UNREADABLE',
      verdict,
      file,
      mode: modeForUnreadable,
      ...(escaped ? { stalled: true } : {}),
    }
  }

  let contract
  try {
    contract = JSON.parse(readFile(file))
  } catch (error) {
    return unreadable([
      `contract 不是合法 JSON：${String(error?.message || error)}`,
      `檔案：${file}——修好它或刪掉它（刪掉會在下一個確定性入口重開一份）。`,
    ])
  }

  // evaluate 丟錯 = guard 整支 crash = Stop hook 壞掉 = **靜默放行**。
  // 這是 fail-open，比誤 block 嚴重得多，所以任何 throw 一律收斂成 INVALID_RECEIPT。
  // （2026-08-25：`items: {}` 就是這樣把 guard 炸掉的。根因已在 turn-contract.mjs
  // 修掉，這層是「下一個沒想到的 shape」的網。）
  let verdict
  try {
    verdict = evaluate(contract, payload || {}, pathExists)
  } catch (error) {
    return unreadable([
      `evaluate 丟錯（contract 結構壞掉）：${String(error?.message || error)}`,
      `檔案：${file}——修好它或刪掉它（刪掉會在下一個確定性入口重開一份）。`,
    ])
  }
  const mode = deps.mode || process.env.CLAUDE_STOP_GUARD_MODE || contract.mode || 'shadow'

  if (verdict.ok) return { allow: true, why: 'VERDICT_OK', verdict, file, contract, mode }

  // 自激迴圈保護：連續至少兩次 Stop 而狀態毫無進展 → 誠實故障，不再 block。
  // 「連續」＝中間 state 變過一次就重新起算，兩個來源都是（見 `loggedInterventions`）。
  //
  // ── 2026-08-28 R16：計數器不能住在「會壞掉的那條路」上 ──────────────────
  //
  // 上一版只看 `contract.interventionCount`，而那一欄唯一的 producer 是
  // `persistIntervention()` → `updateContractAtomic()` → **鎖**。鎖一卡死，
  // 寫回永遠失敗、`interventionCount` 永遠 0、`>= 1` 永遠 false，
  // `STOP_GUARD_STALLED` 就**又變成結構性不可達**——那正是 R4 修掉的那個 bug
  // 的第二次發生。同一個 class 穿過兩次＝停下重審模型（鐵律 16）。
  //
  // 重審的結論：自激迴圈保護的計數器**不可以跟被保護的東西共用儲存**。
  // 第二個來源用 append-only log：`appendLogLine` 是 `flag: 'a'`，不上鎖、
  // 不 read-modify-write，contract 寫不進去的時候它照樣寫得進去。
  // 這跟 `alreadyBlockedForUnreadable` 是同一個手法（那條也是「contract 壞掉時
  // 唯一還能信的東西」），差別只在它數的是 pending 而不是 unreadable。
  //
  // 兩個來源是 OR：任一個說「同一個狀態已經擋過一次」就放行。
  const current = stateHash(contract)
  const fromContract = shouldGiveUp(contract, contract.lastStateHash, current)
  const fromLog = loggedInterventions(file, current, deps) >= 1
  if (payload?.stop_hook_active && (fromContract || fromLog)) {
    return {
      allow: true,
      why: 'STOP_GUARD_STALLED',
      verdict,
      file,
      contract,
      mode,
      current,
      stalled: true,
      // 哪一個來源救的：contract 欄位壞掉時只剩 log，那件事本身要看得見。
      stallSource: fromContract ? 'contract' : 'log',
    }
  }

  return { allow: mode !== 'enforce', why: 'VERDICT_PENDING', verdict, file, contract, mode, current }
}

/**
 * 上一次對**同一份** contract 是不是也判了 `CONTRACT_UNREADABLE`。
 *
 * 2026-08-25 Codex R7：我原本用 `payload.stop_hook_active` 當重試計數器。他指出
 * 那個欄位的語意是「**某個** Stop hook 已令 Claude 繼續」——不專屬這支 guard，
 * 而且所有 matching hooks 是並行執行的。拿別人的訊號當自己的計數器，
 * 會在「另一支 hook 剛好也 block 過」時提早放行。
 *
 * 改讀 `stop-guard.log.jsonl`：它是**本 guard 自己寫的**，而且是 `flag: 'a'` 的
 * append-only——append 不會 truncate，所以先前寫進去的行不會被後來的寫入毀掉
 * （最壞情況是最後一行不完整，前面的行仍完整；寫不進去時 `appendLogLine` 自己
 * 會丟錯，讀不到時這裡回 false）。這正好是 contract 檔壞掉時最值得信的東西。
 *
 * 讀不到 log（第一次跑、權限問題、root 取不到）就回 false = 擋——保守方向。
 * 這不會退回永久卡死：下一輪 log 有了那筆記錄，第二次就放行。
 *
 * @param {string} file 這一輪的 contract 路徑
 * @returns {boolean} 上一筆同檔的裁決是不是 unreadable
 */
function alreadyBlockedForUnreadable(file, deps = {}) {
  try {
    const root = deps.contractRoot ? deps.contractRoot() : contractRoot()
    if (!root) return false
    const read = deps.readLog || ((p) => readFileSync(p, 'utf8'))
    const lines = read(path.join(root, 'stop-guard.log.jsonl')).trim().split('\n')
    // 由新到舊找同一份 contract 的**上一筆**裁決
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      let row
      try {
        row = JSON.parse(lines[i])
      } catch {
        continue // 半截的最後一行：跳過，不是致命的
      }
      if (row?.file !== file) continue
      // **必須是真的擋過**。shadow 模式下 why 一樣是 CONTRACT_UNREADABLE 但 allow=true——
      // 那不算「使用者已經看到過」。2026-08-25：修好 shadow 之後立刻自己撞到這個：
      // 先跑一次 shadow（放行、寫 log），再跑 enforce，第一次就被當成第二次直接放行。
      // 這是 Codex R8「本 guard 從未 block 過，卻當成第二次」的同型問題。
      return row.why === 'CONTRACT_UNREADABLE' && row.allow === false
    }
    return false
  } catch {
    return false
  }
}

/**
 * 同一份 contract，**從上一次狀態改變到現在**，連續擋過幾次（讀 append-only log）。
 *
 * 2026-08-28 R16：這是 `interventionCount` 之外的第二個計數來源，存在的理由是
 * 第一個來源住在會卡死的寫入路徑上（見 `decide()` 裡的說明）。
 *
 * ── 2026-08-28 R17：**計數單位從「總共」改成「連續」** ────────────────────
 *
 * R16 的版本掃整份 log 數「這個 file+hash 曾經擋過幾次」，**永遠不 reset**。
 * `persistIntervention` 的 contract 版在 hash 變動時會歸 1，log 版不會，OR 起來
 * 之後 contract 那條的 reset 語意就被抵銷掉了。實測（enforce，同一份 contract）：
 *
 *     Stop#1(active=false) → block；`state W1 done`（H0→H1）
 *     Stop#2(active=true)  → block；`state W1 ready`（H1→H0，回訪舊狀態）
 *     Stop#3(active=true)  → parent c241caa4：block
 *                            R16 2010d1b6：**放行 STOP_GUARD_STALLED**
 *
 * 這條 trace 中間明明有進展，卻被當成「毫無進展」——方向是 fail-open（guard 少
 * 擋一輪），而且印出去的話（`STOP_GUARD_STALLED：連續兩次 Stop 而 turn contract
 * 狀態毫無進展`）是**假的**。
 *
 * 現在由新到舊走，碰到第一筆「這份 contract 當時是別的狀態」的紀錄就停：那筆就是
 * 進展的證據。沒有 `current` 的列（`NO_ACTIVE_CONTRACT` / `VERDICT_OK` /
 * `CONTRACT_UNREADABLE`）不算證據，跳過但不中斷。這樣數出來的就是訊息講的那件事。
 *
 * **只數 `allow === false` 的**——跟 `alreadyBlockedForUnreadable` 同一條規矩：
 * shadow 模式下 `why` 一樣是 `VERDICT_PENDING` 但根本沒擋，那不算「使用者已經
 * 看到過」。少了這個條件，一份在 shadow 下累積了幾十筆 log 的 contract 一改成
 * enforce 就會第一次 Stop 直接放行——把逃生口變成後門。
 *
 * @param {string} file 這一輪的 contract 路徑
 * @param {string} currentHash 這一輪的狀態指紋
 * @returns {number} 從上一次狀態改變到現在，連續擋過的次數
 */
export function loggedInterventions(file, currentHash, deps = {}) {
  if (!file || !currentHash) return 0
  try {
    const root = deps.contractRoot ? deps.contractRoot() : contractRoot()
    if (!root) return 0
    const read = deps.readLog || ((p) => readFileSync(p, 'utf8'))
    const lines = read(path.join(root, 'stop-guard.log.jsonl')).trim().split('\n')
    let n = 0
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      let row
      try {
        row = JSON.parse(lines[i])
      } catch {
        continue // 半截的最後一行：跳過，不是致命的
      }
      if (row?.file !== file) continue
      // 同一份 contract 當時是**別的**狀態 → 中間有過進展 → 更早的都不算「連續」
      if (typeof row?.current === 'string' && row.current !== currentHash) break
      if (row?.why !== 'VERDICT_PENDING' || row?.allow !== false) continue
      if (row?.current !== currentHash) continue
      n += 1
    }
    return n
  } catch {
    return 0
  }
}

/**
 * 把「這一輪 guard 介入過」寫回 contract。**這是 `lastStateHash` 與
 * `interventionCount` 唯一的 producer。**
 *
 * 2026-08-25 Codex R4：在此之前全 repo 只有 consumer——`shouldGiveUp()` 讀
 * `contract.lastStateHash`（永遠 undefined）和 `interventionCount`（永遠 0），
 * 於是 `>= 1` 永遠 false，`STOP_GUARD_STALLED` **結構性不可達**：自激迴圈保護
 * 是死的，寫在那裡只是看起來有。
 *
 * `stateHash()` 不含這兩欄，所以寫回不會改變下一輪的指紋（否則永遠不相等，
 * 保護一樣死，只是換個死法）。
 *
 * @returns {{count: number|null, hash: string, persisted: boolean, error?: string}|null}
 *   實際寫下的值；`persisted: false` = 沒寫進去（**不是靜默的 null**，見下）。
 *   缺欄位（根本沒有要記的事）才回 null。
 */
export function persistIntervention(decision, deps = {}) {
  if (!decision?.file || !decision?.current || !decision?.contract) return null
  try {
    // 2026-08-28 Codex R15：這裡本來自己做 read-modify-write——讀一次、算一次、
    // `writeContractAtomic` 蓋回去，中間**沒有鎖也沒有 CAS**。他給的確定性交錯
    // （read 之後、rename 之前插一筆 `add W1 ready`）會產出
    //
    //     {"itemsAfter":[],"interventionCount":1}
    //
    // 那筆 W1 憑空消失。atomic rename 只防半截 JSON，不防 stale writer 蓋掉新工作。
    //
    // 現在跟 CLI、autostart 走**同一條路**：`updateContractAtomic` 負責鎖 + CAS，
    // 這裡只留「這一輪要怎麼改」的純函式。它會在 CAS 失敗時被重跑，所以不能有
    // 副作用——`count` 一定從**當下讀到的** fresh 算，不從外面帶進來。
    const written = updateContractAtomic(
      decision.file,
      (fresh) => {
        const same = fresh.lastStateHash === decision.current
        // hash 變了 = 有進展 = 重新數。不 reset 的話 count 只是「總共 block 過幾次」，
        // 跟「卡在同一個狀態幾次」不是同一件事。
        fresh.interventionCount = same ? (Number(fresh.interventionCount) || 0) + 1 : 1
        fresh.lastStateHash = decision.current
        return fresh
      },
      {
        readFile: deps.readFile,
        writeFile: deps.writeFile,
        beforeWrite: deps.beforeWrite,
        // hook 路徑：搶不到鎖就**立刻**放棄。這支跑在每一次 Stop 上，
        // 花 3 秒等一個等不到的東西只是讓使用者覺得變慢（2026-08-28 R16）。
        lockTimeoutMs: HOOK_LOCK_TIMEOUT_MS,
      },
    )
    // `updateContractAtomic` 的回傳型別是 nullable（mutate 可以回 null 放棄）。
    // 這裡的 mutate 永遠回物件，所以這條是型別閘、不是宣稱得到的行為。
    if (!written) return { count: null, hash: decision.current, persisted: false, error: 'mutate 放棄了寫入' }
    return { count: written.interventionCount, hash: decision.current, persisted: true }
  } catch (error) {
    // ── 2026-08-28 R16：這裡本來是**裸 catch return null** ──────────────
    //
    // 上一輪的修法把寫回放到鎖後面，於是鎖一卡死，`CONTRACT_LOCK_TIMEOUT`
    // 就被這個 catch 整個吞掉：`interventionCount` 永遠 0、
    // `STOP_GUARD_STALLED` 永遠不可達，而 log 裡一個字都沒有。
    // 「壞掉了但沒人看得到」比「壞掉了」嚴重——它讓下一個人查不出原因。
    //
    // 現在：失敗照樣不影響裁決（fail-open 的部分沒變），但它會
    //   1. 進 append-only log（`INTERVENTION_PERSIST_FAILED`），
    //   2. 進 stderr（hook 的 stdout 是 JSON 協定，不能塞人話），
    //   3. 從回傳值看得出來（`persisted: false`，不是不可分辨的 null）。
    // 而且自激迴圈保護不再靠這條路記帳（見 `loggedInterventions`）。
    const note = String(/** @type {any} */ (error)?.message || error)
    ;(deps.onPersistFailure || reportPersistFailure)(decision, note)
    return { count: null, hash: decision.current, persisted: false, error: note }
  }
}

/** 寫回失敗的可觀察出口：append-only log + stderr。 */
function reportPersistFailure(decision, note) {
  try {
    console.error(
      `[stop-guard] ⚠ 介入記錄寫不回 contract（${decision.file}）：${note}\n` +
        '  自激迴圈保護改由 stop-guard.log.jsonl 記帳，裁決不受影響。\n' +
        '  鎖卡住的話跑 `node scripts/turn-contract.mjs unlock`。',
    )
  } catch {
    /* stderr 壞掉不影響裁決 */
  }
  try {
    const root = contractRoot()
    if (!root) return
    appendLogLine(
      path.join(root, 'stop-guard.log.jsonl'),
      JSON.stringify({
        at: new Date().toISOString(),
        file: decision.file ?? null,
        why: 'INTERVENTION_PERSIST_FAILED',
        current: decision.current ?? null,
        error: note,
      }) + '\n',
    )
  } catch {
    /* log 失敗不影響裁決 */
  }
}

function logVerdict(decision) {
  try {
    const root = contractRoot()
    if (!root) return
    mkdirSync(root, { recursive: true })
    const line =
      JSON.stringify({
        at: new Date().toISOString(),
        // file 要記：retry identity 靠它分辨「上一次 unreadable 的是不是同一份」。
        file: decision.file ?? null,
        why: decision.why,
        mode: decision.mode ?? null,
        allow: decision.allow,
        // 狀態指紋要記：log 版的自激迴圈計數器靠它分辨「還是卡在同一個狀態嗎」。
        // 少了這一欄，`loggedInterventions` 會退化成「擋過幾次」，那跟
        // 「卡在同一個狀態幾次」不是同一件事（同 `persistIntervention` 的 reset）。
        current: decision.current ?? null,
        // 2026-08-28 R17：`stallSource` 本來只活在 `decide()` 的回傳值裡，
        // 而它的註解寫著「那件事本身要看得見」——production 沒有任何人看得見，
        // 只有測試看得見。宣稱比實作大就是這種形狀，補這一欄讓它成立。
        stallSource: decision.stallSource ?? null,
        codes: decision.verdict?.codes ?? [],
        actionable: decision.verdict?.actionable ?? [],
      }) + '\n'
    const logPath = path.join(root, 'stop-guard.log.jsonl')
    appendLogLine(logPath, line)
  } catch {
    // log 失敗不得影響裁決
  }
}

/**
 * 誠實故障時對使用者說的那句話。
 *
 * **抽成具名 export 是為了讓測試斷言得到它**（2026-08-28 複審 F4）：
 * 上一輪的 commit message 有一列 mutation 寫著「STALLED 訊息退回『連續兩次』→ 1 紅」，
 * 實測只改措辭是 224 全綠——當時全檔對 STALLED 的斷言都只 `toMatch(/STOP_GUARD_STALLED/u)`，
 * 沒有一條碰措辭，那顆 mutant 的紅來自同時被改的 `stallSource` 欄。
 * 訊息內嵌在 `isMain` 區塊裡，單元測試根本呼叫不到它，所以那句話從來沒有牙。
 *
 * 措辭本身有意義：判準是 `>= 1` 加上「回訪舊狀態不重設」的 log 計數器，
 * 實際可能在**第二次以上**才觸發，所以不能寫死「連續兩次」。
 *
 * @param {{ why: string, file?: string, stallSource?: string, verdict?: { codes?: string[] } }} decision
 * @returns {string}
 */
export function stopReasonFor(decision) {
  if (decision.why === 'CONTRACT_UNREADABLE_GAVE_UP') {
    return (
      `CONTRACT_UNREADABLE_GAVE_UP：turn contract 連續兩次讀不出來（${decision.file}）。` +
      '這是機械失敗，不是完成——修好或刪掉那個檔，下一個確定性入口會重開一份。'
    )
  }
  return (
    'STOP_GUARD_STALLED：連續至少兩次 Stop 而 turn contract 狀態毫無進展' +
    `（判準來源：${decision.stallSource ?? '?'}）。` +
    `未解 codes=${(decision.verdict?.codes || []).join(',')}。這是機械失敗，不是完成。`
  )
}

const isMain = process.argv[1] && process.argv[1].endsWith('claude-stop-guard.mjs')
if (isMain) {
  const raw = await readStdin()
  let payload = {}
  try {
    payload = raw ? JSON.parse(raw) : {}
  } catch {
    payload = {}
  }

  const decision = decide(payload)
  logVerdict(decision)
  // 只在真的介入（block 或 pending）時記帳；VERDICT_OK / NO_ACTIVE_CONTRACT 不算。
  if (decision.why === 'VERDICT_PENDING') persistIntervention(decision)

  if (decision.allow) {
    if (decision.stalled) {
      // 誠實故障：明講機械失敗，不要靜默放行、更不要叫它 complete。
      // 訊息要跟實際的 why 對上——寫死「狀態毫無進展」會在 contract 根本讀不出來時
      // 報一個假的原因，那正是這整套東西要防的事。
      console.log(JSON.stringify({ continue: false, stopReason: stopReasonFor(decision) }))
    }
    process.exit(0)
  }

  const codes = (decision.verdict?.codes || []).join(', ')
  const actions = (decision.verdict?.actionable || []).slice(0, 6)
  console.log(
    JSON.stringify({
      decision: 'block',
      reason:
        `TURN_CONTRACT_PENDING [${codes}]\n` +
        actions.map((a, i) => `  ${i + 1}. ${a}`).join('\n') +
        '\n現在就做下一個動作；不要再送一份進度報告。',
    })
  )
  process.exit(0)
}
