#!/usr/bin/env node
// @ts-check
//
// `UserPromptSubmit` hook：在**確定性入口**自動開一份 turn contract。
//
// ## 為什麼需要自動啟動
//
// producer（`scripts/turn-contract.mjs`）要人記得跑 `init`。而「規則不能靠記憶」正是這整套
// 東西存在的原因——忘記 init 的那一輪，就是最需要它的那一輪。沒有自動啟動，這支 guard 會變成
// 又一個「宣告了但沒接電」的控制項（`docs/decisions/2026-07-29-stale-green-and-declared-but-unwired-controls.md`）。
//
// ## 什麼算確定性入口
//
// Codex 的分析（`.tmp/stop-habit/codex-diagnosis.md` §3.4）分兩階段：確定性入口直接 enforce，
// 自由聊天先 shadow 累積 corpus。這支只做**啟動**，一律開 `shadow`——
// 要不要 enforce 是後面的決定，不在這裡偷渡。
//
//   /loop · /goal · continuation 指令   → 開 contract（這類 prompt 明示「持續推進」）
//   已有 contract                        → 不動（不覆蓋進行中的工作帳）
//   其餘                                 → 不開（普通問答不干涉，這是避免誤報的第一道）
//
// ## fail-open
//
// 這支跑在每一次 prompt 上。它壞掉不得影響 session：任何例外都吞掉、`exit 0`、不輸出。
// 它只負責「開帳」，真正的裁決在 Stop hook，而 Stop hook 是 fail-loud 的。
//
// Run: node scripts/turn-contract-autostart.mjs   （stdin 吃 UserPromptSubmit payload）

import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { emptyContract, isSettled } from './lib/turn-contract.mjs'
import {
  HOOK_LOCK_TIMEOUT_MS,
  contractPathFor,
  withContractLock,
  writeContractAtomic,
} from './lib/turn-contract-store.mjs'

/** prompt 開頭的 slash command，用來判斷確定性入口。 */
const CONTINUATION_COMMANDS = new Set(['loop', 'goal', 'backlog', 'continue'])

/** @returns {string|null} 觸發原因；null = 不開 contract */
export function entryReason(prompt) {
  if (typeof prompt !== 'string') return null
  const trimmed = prompt.trim()
  if (!trimmed.startsWith('/')) return null
  const name = trimmed.slice(1).split(/[\s　]/u, 1)[0].toLowerCase()
  return CONTINUATION_COMMANDS.has(name) ? `/${name}` : null
}

/** root goal 取 prompt 原文（截斷），不做語意改寫——改寫會把使用者的話變成我的話。 */
export function rootGoalFrom(prompt, max = 400) {
  const one = String(prompt).replace(/\s+/gu, ' ').trim()
  return one.length <= max ? one : `${one.slice(0, max - 1)}…`
}

export function decide(payload, deps = {}) {
  const fileExists = deps.fileExists || ((p) => existsSync(p))
  const readFile = deps.readFile || ((p) => readFileSync(p, 'utf8'))
  const file = deps.contractPath || contractPathFor(payload?.session_id)
  if (!file) return { create: false, why: 'NO_CONTRACT_ROOT' }
  if (fileExists(file) && !isSettled(file, readFile, fileExists)) {
    return { create: false, why: 'ALREADY_ACTIVE', file }
  }

  const reason = entryReason(payload?.prompt)
  if (!reason) return { create: false, why: 'NOT_A_DETERMINISTIC_ENTRY', file }

  return {
    create: true,
    why: reason,
    file,
    contract: emptyContract({
      sessionId: String(payload?.session_id || 'local'),
      turnId: String(payload?.transcript_path || reason),
      rootGoal: rootGoalFrom(payload.prompt),
      mode: 'shadow',
      now: new Date().toISOString(),
    }),
  }
}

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

/**
 * 「拿鎖 → 在鎖內重新判斷 → 要開才開」這一整段。
 *
 * 為什麼是獨立的 export：這段邏輯在 R15 之前**沒有任何測試跑過**（測試只打
 * `decide()`），而「鎖內重判」正是 check-then-act 那個洞的修法本體。
 * 藏在 `isMain` 裡的話，把它改回 check-then-act 的 mutant 是全綠的——
 * 那個守衛只是看起來有（`feedback_assertion_on_an_unreached_path_is_empty`）。
 *
 * @param {object} payload UserPromptSubmit payload
 * @param {{afterLock?: () => void}} [deps] `afterLock` 是**測試專用**的交錯注入點：
 *   在「鎖已經拿到、還沒重新判斷」那一刻呼叫，讓「別人在我等鎖的時候開了帳」
 *   這個情境可以被確定性重現。
 * @returns {'CREATED'|'SKIPPED'|'NO_FILE'} 這一輪做了什麼
 */
export function autostartOnce(payload, deps = {}) {
  // 第一次 decide 只是為了拿到路徑（沒有路徑就沒有鎖可拿）。
  const probe = decide(payload)
  if (!probe.file) return 'NO_FILE'

  return withContractLock(
    probe.file,
    () => {
      deps.afterLock?.()
      // 2026-08-28 Codex R15：`decide()` 讀完到 `writeContractAtomic()` 寫下去
      // 之間，別的 writer（CLI 的 `add`、Stop guard 的 `persistIntervention`）
      // 可以插進來。那是 check-then-act：ALREADY_ACTIVE 的判斷用的是舊快照，
      // 開新帳就會把那次寫入整個蓋掉。
      //
      // 所以拿到鎖之後**重跑一次 decide**，用鎖內讀到的狀態決定要不要開。
      // 直接沿用 `probe` 的話，等鎖那段時間裡發生的事全部看不到。
      const d = decide(payload)
      if (!d.create) return 'SKIPPED'
      mkdirSync(path.dirname(d.file), { recursive: true })
      writeContractAtomic(d.file, `${JSON.stringify(d.contract, null, 2)}\n`)
      return 'CREATED'
    },
    // hook 路徑：搶不到鎖就**立刻**放棄，下一次 prompt 再開。這支跑在每一次
    // prompt 上，等滿 3 秒只是讓使用者覺得變慢——而且它本來就會放棄
    // （fail-open），那 3 秒買不到任何東西（2026-08-28 R16）。
    { lockTimeoutMs: HOOK_LOCK_TIMEOUT_MS },
  )
}

const isMain = process.argv[1] && process.argv[1].endsWith('turn-contract-autostart.mjs')
if (isMain) {
  try {
    const raw = await readStdin()
    autostartOnce(raw ? JSON.parse(raw) : {})
  } catch {
    // fail-open：這支壞掉不得影響 session
  }
  process.exit(0)
}
