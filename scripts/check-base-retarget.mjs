#!/usr/bin/env node
// @ts-check
/**
 * PR 的 base 被改掉時拒絕沿用舊綠燈。
 *
 * ## 為什麼是一支 script 而不是 workflow 裡的 `if:`
 *
 * 這個判斷原本寫成 `pr-scope.yml` 的一行 step condition：
 *
 *     if: github.event.action == 'edited' && github.event.changes.base != null
 *
 * 而 witness 是「parse 那個 YAML、比對條件字串」。那條路擋不住**靜態繳械**：
 *
 *     continue-on-error: true                    步驟失敗、job 照樣通過
 *     if: false && <原條件>                       步驟永遠不執行
 *     if: action == 'synchronize' && action == 'edited' && ...
 *                                                互斥但**保留所有既有子串**，
 *                                                guard 永遠不可達，21/21 仍綠
 *
 * 第三個是 Codex 打出來的：我把前兩個加進 `staticallyDefeated()` 的 regex
 * allowlist 之後，他換一個形狀就繞過去了。**繼續擴 allowlist 是輸的遊戲**
 * ——那是拿 source assertion 修 source assertion。
 *
 * 收斂方式：把判斷搬進這支 script，吃真的 event payload。workflow 只剩
 * 「跑這支」的薄接線，而測試餵 fixture JSON 驗**行為**——條件寫成什麼形狀
 * 都不影響，因為測的是「這個 event 進來會不會拒絕」。
 *
 * ## 契約
 *
 * 讀 `GITHUB_EVENT_PATH`（或 `--event <path>`）。
 *
 *   action=edited 且 changes.base 存在  → exit 1（base 被改掉了）
 *   其餘                                → exit 0
 *
 * exit 0 也會印一行說明它看到什麼，不要靜靜通過——「沒印東西」跟
 * 「根本沒跑」在 CI log 裡長得一樣。
 */
import { readFileSync, realpathSync } from 'node:fs'
import { argv } from 'node:process'
import { fileURLToPath } from 'node:url'

/**
 * @param {any} event
 * @returns {{retargeted: boolean, from: string|null, to: string|null, action: string|null}}
 */
export function classifyEvent(event) {
  const action = typeof event?.action === 'string' ? event.action : null
  // `changes.base` 只有在 base 真的被改時才存在。`edited` 也會因為改 title／body
  // 而觸發，那兩種不該擋（改 body 重跑 scope 是這支 workflow 的正常用途）。
  const baseChange = event?.changes?.base
  const retargeted = action === 'edited' && baseChange != null
  return {
    retargeted,
    from: retargeted ? (baseChange?.ref?.from ?? null) : null,
    to: retargeted ? (event?.pull_request?.base?.ref ?? null) : null,
    action,
  }
}

function main() {
  const argv = process.argv.slice(2)
  const flagIndex = argv.indexOf('--event')
  const eventPath = flagIndex === -1 ? process.env.GITHUB_EVENT_PATH : argv[flagIndex + 1]

  if (!eventPath) {
    // 讀不到 event 就拒絕。「不知道發生什麼事」不能當成「沒事」。
    console.error('[check-base-retarget] 沒有 event payload（GITHUB_EVENT_PATH 或 --event）')
    process.exit(2)
  }

  /** @type {any} */
  let event
  try {
    event = JSON.parse(readFileSync(eventPath, 'utf8'))
  } catch (error) {
    console.error(`[check-base-retarget] event payload 讀不動：${error}`)
    process.exit(2)
  }

  const { retargeted, from, to, action } = classifyEvent(event)

  if (!retargeted) {
    console.log(`[check-base-retarget] action=${action ?? '(無)'}，base 沒有被改動 —— 放行`)
    return
  }

  console.error(`::error::PR base 被改掉了（${from ?? '?'} → ${to ?? '?'}）。`)
  console.error('::error::heavy CI 的綠燈是在舊 base 上拿到的，對新 base 不成立。')
  console.error(
    '::error::請推一個 commit（可以是 --allow-empty）讓 verify-local 在新 base 上重跑。'
  )
  process.exit(1)
}

// import 進來只拿 `classifyEvent`，不要順便跑 CLI。
// realpath 比對，不是 basename 比對——後者對 symlink／同名檔案會誤判，
// 而誤判的方向是「main() 不跑、安靜 exit 0」（今天已經在別的 gate 上踩過同型）。
const invokedDirectly = (() => {
  try {
    return realpathSync(argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()

if (invokedDirectly) main()
