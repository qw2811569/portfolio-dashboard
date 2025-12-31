// @ts-check
//
// 拿著 contract 的鎖不放，讓**別的 process** 從外面觀察鎖檔。
//
// 為什麼要一支真的 fixture：鎖檔內容（持有者 pid）是「別人判斷我死了沒」唯一
// 的依據，但既有測試全都是自己 `writeFileSync(lock, String(process.pid))` 假造
// 鎖檔——於是 production 那一行 `writeFileSync(fd, token)` 改成寫空字串也全綠
// （2026-08-28 複審的 mutant N3）。斷言要打在**產品真的寫出去的那個值**上，
// 不是打在測試自己寫的值上（`feedback_test_teeth_assert_the_value_not_the_call`）。
//
// 用法：node tests/fixtures/contract-lock-holder.mjs <contract 路徑> [持有 ms]

import process from 'node:process'
import { withContractLock } from '../../scripts/lib/turn-contract-store.mjs'

const file = process.argv[2]
const holdMs = Number(process.argv[3] || 1500)

withContractLock(file, () => {
  // 同步佔住臨界區：呼叫端靠輪詢鎖檔（不是靠 stdout，pipe 上的 stdout 是非同步的）
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, holdMs)
})
