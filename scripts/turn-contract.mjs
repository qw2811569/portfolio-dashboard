#!/usr/bin/env node
// @ts-check
//
// Turn contract 的 **producer** CLI。
//
// `scripts/lib/turn-contract.mjs`（裁決）與 `scripts/claude-stop-guard.mjs`（Stop hook adapter）
// 2026-08-25 隨 PR #1025 進來，但**沒有東西會寫 contract**——於是 guard 每次都走
// `NO_ACTIVE_CONTRACT` 放行，seam 在跑而從未裁決過任何事。這支補上寫入端。
//
// ## 為什麼 producer 與 verifier 分開
//
// `docs/decisions/2026-07-27-wed-fri-production-capability.md` §D1 明文推翻「一個 seam」：
// produce 與 verify 要互相制衡，producer 不得自判 PASS。所以這支只**登記事實**
// （有哪些 item、誰持有、terminal 提案是什麼），能不能停由 verifier 說了算。
// `check` 子指令印出的 verdict 是給人看的預覽，不是授權。
//
// ## 用法
//
//   node scripts/turn-contract.mjs init --goal '把 backlog 清完' [--mode shadow|enforce]
//   node scripts/turn-contract.mjs add W1 'poll PR #1030' [--state ready] [--owner runner:x] [--depends W0]
//   node scripts/turn-contract.mjs state W1 done
//   node scripts/turn-contract.mjs lease L1 ci --receipt bqz123     # 登記背景工作
//   node scripts/turn-contract.mjs lease-done L1
//   node scripts/turn-contract.mjs deliverable docs/x.md [--optional]
//   node scripts/turn-contract.mjs terminal complete
//   node scripts/turn-contract.mjs terminal awaiting_user_authorization --action '回 Mac mini 貼 token' --question 'token 放好了嗎？'
//   node scripts/turn-contract.mjs check      # 預覽 verdict（非授權）
//   node scripts/turn-contract.mjs show
//   node scripts/turn-contract.mjs clear
//   node scripts/turn-contract.mjs unlock    # 逃生口：打掉卡住的鎖（見下）
//
// ## 鎖卡住了怎麼辦
//
// 寫入走 `<contract>.json.lock` 互斥。持有者證實已死、或鎖超過 30 秒，下一個
// writer 就會回收它。不想等就跑：
//
//   node scripts/turn-contract.mjs unlock    # 印出原持有者並打掉鎖，然後重跑你的指令
//
// 上一版沒有這一段，也沒有 `unlock`：鎖是靠「持有者 pid 還活著嗎」判斷的，
// pid 被重用就永遠搶不到，而 `clear` 和 `init --force` 也都在鎖後面——
// 使用者唯一的出路是自己去 rm 一個沒有寫進任何文件的路徑。
//
// ⚠️ **「不會永久卡死」這句話不成立**，所以這裡不寫。鎖的年齡是
// `Date.now() - mtime`，mtime 在未來（時鐘往回調 / NFS skew）就永遠不算過期：
//
//   printf '<活著的 pid> tok' > "$R/s.json.lock"
//   python3 -c "import os,time; t=time.time()+600; os.utime('$R/s.json.lock',(t,t))"
//   node scripts/turn-contract.mjs add W2 x   # rc=2 CONTRACT_LOCK_TIMEOUT，等多久都一樣
//   node scripts/turn-contract.mjs unlock     # rc=0
//
// 2026-08-28 R17：R16 有一個 `--break-lock` 旗標掛在每個寫入指令上，**刪掉了**。
// `parseArgs` 的布林旗標語意是「後面接 `--flag` 才算布林」，所以
// `add --break-lock W1 '標題'` 會把 `W1` 吃掉當旗標的值，沒有鎖時 rc=0 卻寫出
// `{"id":"標題","title":"標題"}`——W1 憑空消失，而那正是使用者慌張時會打的那一行。
// 逃生口只留 `unlock`：它沒有 positional，打錯不會靜默改寫別的東西。
//
// session id 取自 `CLAUDE_CODE_SESSION_ID`，沒有就用 `--session`，再沒有就 `local`。
//
// ⚠️ 2026-08-25 Codex R7：這裡本來讀 `CLAUDE_SESSION_ID`——**那個變數不存在**。
// 官方是 `CLAUDE_CODE_SESSION_ID`，而且明訂它與 hook payload 的 `session_id` 相同
// （同 repo 的 `scripts/claude-coordinate.mjs:129` 一直都用對的那個）。
// 後果是整條鏈斷開，實測：
//
//   CLAUDE_CODE_SESSION_ID=real-session-uuid  init  →  寫出 local.json
//   Stop guard 收到 session_id=real-session-uuid   →  找 real-session-uuid.json
//                                                  →  NO_ACTIVE_CONTRACT · exit 0 · stdout 空
//
// producer 寫的檔 guard 永遠讀不到。**這支 PR 的標題是「把 turn contract 接上電」。**
// 所有既有測試都硬塞 `--session test`，所以一路綠燈——那正是「宣告了但沒接電」
// （`docs/decisions/2026-07-29-stale-green-and-declared-but-unwired-controls.md`）。

import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { ITEM_STATES, TERMINAL_REASONS, USER_BLOCKER_REASONS, emptyContract, evaluate, isSettled, validateShape } from './lib/turn-contract.mjs'
import {
  breakContractLock,
  contractPathFor,
  lockPathFor,
  updateContractAtomic,
  withContractLock,
  writeContractAtomic,
  removeContract,
} from './lib/turn-contract-store.mjs'

const nowIso = () => new Date().toISOString()

export function parseArgs(argv) {
  const positional = []
  const flags = {}
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const key = a.slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) flags[key] = true
      else {
        flags[key] = next
        i += 1
      }
    } else positional.push(a)
  }
  return { positional, flags }
}

function fail(msg) {
  console.error(`[turn-contract] ${msg}`)
  process.exit(2)
}

function sessionId(flags) {
  return String(flags.session || process.env.CLAUDE_CODE_SESSION_ID || 'local')
}

function load(file) {
  if (!existsSync(file)) fail(`還沒有 contract：先跑 \`init\`（${file}）`)
  return JSON.parse(readFileSync(file, 'utf8'))
}

function save(file, contract) {
  contract.updatedAt = nowIso()
  const bad = validateShape(contract)
  if (bad.length > 0) fail(`寫出去的 contract 結構不合法：\n  ${bad.join('\n  ')}`)
  mkdirSync(path.dirname(file), { recursive: true })
  writeContractAtomic(file, `${JSON.stringify(contract, null, 2)}\n`)
}

/**
 * **這支 CLI 修改既有 contract 內容時的唯一入口**（`init` 的整份覆蓋與 `clear`
 * 的刪除走 `locked()` 直接寫，它們不 modify 既有內容）。
 *
 * 2026-08-28 Codex R15：原本每個指令都是 `load()` 讀一次、改記憶體裡那份、
 * `save()` 蓋回去。那是 last-write-wins：Stop guard 的 `persistIntervention()`
 * 或另一個 shell 只要在 load 與 save 之間寫過一次，那次寫入就被吃掉。
 *
 * 現在改走 `updateContractAtomic`：鎖 → 讀 → `fn` → CAS → atomic write。
 * `fn` 拿到的是**剛從硬碟讀出來的那份**（不是呼叫端的舊快照），CAS 失敗會
 * 重讀重跑 `fn`——所以每個指令的檢查（重複 id、item 存不存在）也一併變成
 * 對最新狀態做的，不是對進 process 那一刻的快照做的。
 *
 * @template {Record<string, any>} C
 * @param {string} file
 * @param {(current: C) => C} fn
 * @returns {C}
 */
/** 拿鎖跑 `fn`；搶不到／出錯一律走 `fail()`，不把 stack trace 噴給使用者。 */
function locked(file, fn) {
  try {
    return withContractLock(file, fn)
  } catch (error) {
    return fail(`拿不到 contract 的鎖：${String(/** @type {any} */ (error)?.message || error)}`)
  }
}

function mutate(file, fn) {
  if (!file) fail('取不到 git common dir，無法決定 contract 位置')
  if (!existsSync(file)) fail(`還沒有 contract：先跑 \`init\`（${file}）`)
  try {
    return updateContractAtomic(file, (current) => {
      const next = fn(current)
      next.updatedAt = nowIso()
      const bad = validateShape(next)
      if (bad.length > 0) fail(`寫出去的 contract 結構不合法：\n  ${bad.join('\n  ')}`)
      return next
    })
  } catch (error) {
    // 搶不到鎖 / CAS 一直失敗 / contract 讀不出來：一律**不寫**並明講。
    // 盲蓋會把別人剛登記的工作吃掉，那正是 R15 抓到的症狀。
    return fail(`contract 寫不進去：${String(/** @type {any} */ (error)?.message || error)}`)
  }
}

/**
 * `init` 要覆蓋一份既有 contract 之前的守門。**呼叫端必須已經持有鎖。**
 *
 * 兩種擋法，兩種都有 `--force` 逃生口：
 *
 *   1. **讀不出來**（2026-08-28 Codex R15）：原本 `isSettled()` 對 corrupt
 *      contract 回 false → 進到 unfinished 分支 → 第二次 `JSON.parse` 直接
 *      throw，**連 `--force` 都救不了**。實測：
 *
 *        printf '{broken\n' > bad.json
 *        turn-contract init --goal replacement --force   → rc=1、stack trace、
 *                                                          檔案原封不動
 *
 *      `--force` 的存在意義就是處理這種狀況。現在讀不出來時：沒 `--force` 擋下
 *      並告訴使用者用 `--force`；有 `--force` 就覆蓋，並在 stderr 說明原本那份
 *      讀不出來。
 *   2. **讀得出來但沒結案**（Codex R14）：維持原本的行為。
 *
 * 為什麼「讀不出來」不能直接放行：那會讓「把 contract 弄壞」變成繞過 guard
 * 最省事的方法——跟 `claude-stop-guard.mjs` 的 fail-closed 是同一個理由。
 * 差別只在這裡有一個**人明講的** `--force`，而 Stop hook 沒有人可以問。
 */
function guardExistingContract(file, flags) {
  let current
  let unreadable = null
  try {
    current = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    unreadable = String(/** @type {any} */ (error)?.message || error)
  }

  // 2026-08-28 R16：上一版到這裡就認為「parse 得動 = 是一份 contract」，然後
  // 直接 `(current.items ?? []).filter(...)`。**JSON 合法不等於形狀合法**：
  //
  //     printf 'null\n'          → Cannot read properties of null (reading 'items')
  //     printf '{"items":"x"}\n' → (current.items ?? []).filter is not a function
  //
  // 症狀跟上一輪修掉的 corrupt 一字不差（rc=2、檔案沒動、`--force` 無效），
  // 只是換一個值——同一個 class 換件衣服再穿過來一次。而 `asArray()` 本來就是
  // R4 為了「驗證器在報告違規的下一行殺掉自己」而加的，這裡等於把那個 pattern
  // 寫了回來。
  //
  // 正解不是再列舉 null / string / number，是**先驗形狀再迭代**：
  // 「讀不出來」與「讀得出來但不是 contract」都歸進同一個 `--force` 逃生口，
  // 兩者的訊息分開，使用者才知道自己在丟掉什麼。
  const shapeErrors = unreadable ? [] : validateShape(current)
  const broken = unreadable
    ? { what: '讀不出來', detail: unreadable }
    : shapeErrors.length > 0
      ? { what: '結構不合法', detail: shapeErrors.join('；') }
      : null

  if (broken) {
    if (flags.force !== true) {
      fail(
        `已經有一份 contract，但**${broken.what}**：${file}\n` +
          `  ${broken.detail}\n` +
          `  它${broken.what}不代表裡面沒有工作，所以不自動覆蓋。\n` +
          '  想留下來查就先備份；確定要丟掉，明講 `--force`（訊息會留在紀錄裡）。',
      )
    }
    console.error(
      `[turn-contract] ⚠ --force：原本那份 contract ${broken.what}（${broken.detail}），已覆蓋：${file}`,
    )
    return
  }

  // 判準只有一份，跟 autostart 共用（鐵律 16：settlement 不跟著呼叫端走）。
  if (isSettled(file, readFileSync.bind(null), existsSync)) return

  // 到這裡 `validateShape` 已經保證 items 是陣列——不再需要 `?? []` 這種
  // 「猜一個安全值」的寫法，那正是把壞形狀藏起來的東西。
  const unfinished = current.items.filter((i) => i?.state !== 'done')
  if (flags.force !== true) {
    fail(
      `已經有一份還沒結案的 contract：${file}\n` +
        `  goal=${JSON.stringify(current.rootGoal)} mode=${current.mode}\n` +
        `  未完成 item ${unfinished.length} 筆：${unfinished.map((i) => `${i.id}(${i.state})`).join(' ') || '（無，但 verifier 仍判未結案）'}\n` +
        '  再 init 會把它整個蓋掉。要繼續用它就直接 add/done；\n' +
        '  確定要丟掉那份工作，明講 `--force`（訊息會留在紀錄裡）。',
    )
  }
  console.error(
    `[turn-contract] ⚠ --force：丟掉未結案的 contract（goal=${JSON.stringify(current.rootGoal)}、未完成 ${unfinished.length} 筆）`,
  )
}

/** 把 verdict 印成人看得懂的形狀。**這不是授權**——授權在 Stop hook。 */
export function formatVerdict(verdict) {
  if (verdict.ok) return '可以停：verifier 沒有未解 code。'
  const lines = [`不能停 [${verdict.codes.join(', ')}]`]
  for (const a of verdict.actionable) lines.push(`  - ${a}`)
  return lines.join('\n')
}

const COMMANDS = {
  init({ flags }) {
    const file = contractPathFor(sessionId(flags))
    if (!file) fail('取不到 git common dir，無法決定 contract 位置')
    const goal = flags.goal
    if (typeof goal !== 'string' || goal.trim() === '') fail('init 需要 --goal <這個 turn 要達成什麼>')
    const mode = flags.mode === 'enforce' ? 'enforce' : 'shadow'

    // 檢查與覆蓋之間也要互斥：不然「看起來已結案 → 決定覆蓋」與「另一個 writer
    // 剛加了一筆 ready」可以交錯，check-then-act 的洞跟 R15 的 lost-update 同型。
    locked(file, () => {
      if (existsSync(file)) guardExistingContract(file, flags)
      save(file, emptyContract({ sessionId: sessionId(flags), turnId: String(flags.turn || nowIso()), rootGoal: goal, mode, now: nowIso() }))
    })
    console.log(`[turn-contract] init（mode=${mode}）→ ${file}`)
  },

  add({ positional, flags }) {
    const [id, ...titleParts] = positional
    if (!id) fail('add 需要 <id> <title>')
    const state = String(flags.state || 'ready')
    if (!ITEM_STATES.includes(state)) fail(`--state 只能是 ${ITEM_STATES.join(' / ')}`)
    const file = contractPathFor(sessionId(flags))
    mutate(file, (c) => {
      if (c.items.some((i) => i.id === id)) fail(`item ${id} 已存在——要改狀態用 \`state\``)
      c.items.push({
        id,
        title: titleParts.join(' ') || id,
        state,
        owner: flags.owner ? String(flags.owner) : undefined,
        dependsOn: flags.depends ? String(flags.depends).split(',').filter(Boolean) : undefined,
      })
      return c
    })
    console.log(`[turn-contract] + ${id} (${state})`)
  },

  state({ positional, flags }) {
    const [id, next] = positional
    if (!id || !next) fail('state 需要 <id> <state>')
    if (!ITEM_STATES.includes(next)) fail(`state 只能是 ${ITEM_STATES.join(' / ')}`)
    const file = contractPathFor(sessionId(flags))
    mutate(file, (c) => {
      const item = c.items.find((i) => i.id === id)
      if (!item) fail(`沒有 item ${id}`)
      item.state = next
      if (flags.owner) item.owner = String(flags.owner)
      return c
    })
    console.log(`[turn-contract] ${id} → ${next}`)
  },

  lease({ positional, flags }) {
    const [id, kind] = positional
    if (!id || !kind) fail('lease 需要 <id> <kind>（ci / background_task / scheduled_wake / agent）')
    const lease = { id, kind, state: 'running' }
    if (flags.receipt) lease.receipt = String(flags.receipt)
    if (flags.wake) lease.wakeId = String(flags.wake)
    if (!lease.receipt && !lease.wakeId) {
      fail('背景工作要有 --receipt <task id> 或 --wake <wake id>——沒有回程票的 lease 沒有東西會叫醒這個 session')
    }
    const file = contractPathFor(sessionId(flags))
    mutate(file, (c) => {
      if (c.leases.some((l) => l.id === id)) fail(`lease ${id} 已存在`)
      c.leases.push({ ...lease })
      return c
    })
    console.log(`[turn-contract] lease ${id}(${kind}) running`)
  },

  'lease-done'({ positional, flags }) {
    const [id] = positional
    if (!id) fail('lease-done 需要 <id>')
    const file = contractPathFor(sessionId(flags))
    mutate(file, (c) => {
      const lease = c.leases.find((l) => l.id === id)
      if (!lease) fail(`沒有 lease ${id}`)
      lease.state = 'terminal'
      return c
    })
    console.log(`[turn-contract] lease ${id} → terminal`)
  },

  deliverable({ positional, flags }) {
    const [p] = positional
    if (!p) fail('deliverable 需要 <path>')
    const file = contractPathFor(sessionId(flags))
    mutate(file, (c) => {
      c.deliverables.push({ path: p, required: !flags.optional })
      return c
    })
    console.log(`[turn-contract] deliverable ${p}${flags.optional ? '（選用）' : ''}`)
  },

  terminal({ positional, flags }) {
    const [reason] = positional
    if (!reason) fail(`terminal 需要 <reason>，合法值：${TERMINAL_REASONS.join(' / ')}`)
    if (!TERMINAL_REASONS.includes(reason)) {
      fail(`「${reason}」不是合法的 terminal reason。合法值只有 ${TERMINAL_REASONS.join(' / ')}——` + '「CI 還在跑」「先報進度」「我這邊做完了」都不是理由。')
    }
    const t = { reason }
    if (flags.action) t.exactAction = String(flags.action)
    if (flags.question) t.exactQuestion = String(flags.question)
    if (USER_BLOCKER_REASONS.includes(reason) && (!t.exactAction || !t.exactQuestion)) {
      fail(`terminal=${reason} 需要 --action（請他做什麼）與 --question（請他回答什麼）`)
    }
    const file = contractPathFor(sessionId(flags))
    const written = mutate(file, (c) => {
      c.terminal = { ...t }
      return c
    })
    console.log(`[turn-contract] terminal = ${reason}`)
    // verdict 印的是 `mutate()` 回傳的那份，也就是**真的寫下去的那份**。
    //
    // 2026-08-28 R16 誠實修正：上一版的註解把這寫成「不是記憶體裡的舊快照」，
    // 好像擋掉了一個會發生的錯。實際上這裡**根本沒有第二份快照**——
    // `mutate()` 的回傳就是 mutate 收到的那個物件（`updateContractAtomic` 在它
    // 身上補 revision 之後回傳），所以「印錯一份」這件事在這段程式裡不可能發生。
    // 複審把它改成印舊快照的 mutant 全綠，正是因為那個 mutant 必須**先造出**
    // 一份第二快照才有意義。
    //
    // 這個性質是結構性的（只有一個來源），不是被測試釘住的；讓它保持結構性的
    // gate 在 tests/scripts/turn-contract-producer.test.js：terminal 內不得有
    // 第二次讀檔。
    console.log(formatVerdict(evaluate(written, {}, (x) => existsSync(x))))
  },

  check({ flags }) {
    const file = contractPathFor(sessionId(flags))
    const c = load(file)
    const verdict = evaluate(c, {}, (p) => existsSync(p))
    console.log(formatVerdict(verdict))
    process.exit(verdict.ok ? 0 : 1)
  },

  show({ flags }) {
    console.log(readFileSync(contractPathFor(sessionId(flags)), 'utf8'))
  },

  /**
   * **逃生口**：把卡住的鎖打掉。
   *
   * 2026-08-28 R16：上一輪的修法引進互斥鎖，卻沒有引進「鎖壞掉怎麼辦」。
   * 一把被活著的重用 pid 認領的鎖會讓 `add` / `terminal` / `clear` /
   * `init --force` 全部 rc=2——**連逃生口本身都在鎖後面**。
   * 現在鎖**通常**會在 30s 後被下一個 writer 回收——但那不是保證（mtime 在未來就永遠
   * 不算過期，而且沒有下一個 writer 來搶時根本不會發生回收；見
   * `scripts/lib/turn-contract-store.mjs` 的 §(2)）。所以這支不只是「不想等」的
   * 那條路，它是**唯一保證解得開**的那條路。
   *
   * 它刻意**不上鎖**：一個「拿不到鎖時才用得到的指令」如果需要先拿到鎖，
   * 那它就不是逃生口，只是同一個當機換一個名字。
   */
  unlock({ flags }) {
    const file = contractPathFor(sessionId(flags))
    if (!file) fail('取不到 git common dir，無法決定 contract 位置')
    const holder = breakContractLock(file)
    if (holder === null) {
      console.log(`[turn-contract] 沒有鎖：${lockPathFor(file)}`)
      return
    }
    console.log(`[turn-contract] 已打掉鎖 ${lockPathFor(file)}（原持有者：${holder}）`)
  },

  clear({ flags }) {
    const file = contractPathFor(sessionId(flags))
    if (!file) fail('取不到 git common dir，無法決定 contract 位置')
    // 刪除也走鎖：在別人 read-modify-write 的中間把檔案抽掉，讀者會看到
    // NO_ACTIVE_CONTRACT——那比 corrupt 更糟（看起來像「沒有工作帳」）。
    const removed = locked(file, () => removeContract(file))
    if (removed) console.log(`[turn-contract] 已移除 ${file}`)
    else console.log('[turn-contract] 本來就沒有 contract')
  },
}

const isMain = process.argv[1] && process.argv[1].endsWith('turn-contract.mjs') && !process.argv[1].includes('/lib/')
if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2)
  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log(`用法：node scripts/turn-contract.mjs <${Object.keys(COMMANDS).join('|')}> …（詳見檔頭註解）`)
    process.exit(cmd ? 0 : 2)
  }
  const run = COMMANDS[cmd]
  if (!run) fail(`未知指令 ${cmd}。合法：${Object.keys(COMMANDS).join(' / ')}`)
  run(parseArgs(rest))
}
