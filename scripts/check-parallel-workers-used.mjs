#!/usr/bin/env node
// @ts-check
//
// 驗 `globalTapTargets` 那支 e2e 真的分到 >= 2 個 Playwright worker。
//
// 為什麼需要獨立一支、而不是在 spec 裡斷言（2026-08-05 實測踩到）：
// 第一版把 `observedWorkers` 寫成 spec 的 module 層 Set，在 `afterAll` 斷言 size >= 2。
// **那條在任何情況下都會紅**——Playwright 的 worker 是獨立 process，
// 每個 worker 的 module 狀態互不相通，所以每個 worker 只看得到自己那一個 index。
//
// CI 實測輸出正好證明這件事：
//     Running 39 tests using 2 workers
//     37 passed (6.7m)
//     Error: global tap-target gate 只跑在 1 個 worker 上（期望 >= 2）   ← 兩個 worker 各紅一次
// 平行化其實成功了（13.1 分 → 6.7 分），是 witness 自己壞掉。
//
// 正確做法：每個 test 把自己的 workerIndex **append 到共用檔**（跨 process 可見），
// 跑完之後由這支獨立檢查。這也順便讓「有沒有真的平行」變成可重跑的指令，
// 而不是埋在測試檔裡的一條斷言。
//
// 用法：
//   node scripts/check-parallel-workers-used.mjs            # 讀預設路徑
//   node scripts/check-parallel-workers-used.mjs --log <p> --min 2
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const arg = (n) => {
  const i = process.argv.indexOf(n)
  return i !== -1 ? process.argv[i + 1] : null
}

export const DEFAULT_WORKER_LOG = path.join(tmpdir(), 'global-tap-target-workers.log')

/**
 * @param {string} raw log 檔內容，一行一個 workerIndex
 * @returns {{indices: number[], distinct: number}}
 */
export function parseWorkerLog(raw) {
  const indices = raw
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^\d+$/.test(l))
    .map(Number)
  return { indices, distinct: new Set(indices).size }
}

const logPath = arg('--log') ?? process.env.TAP_TARGET_WORKER_LOG ?? DEFAULT_WORKER_LOG
const min = Number(arg('--min') ?? 2)

if (!existsSync(logPath)) {
  // 沒有 log ＝ 測試根本沒跑，或 spec 沒在寫。兩種都不能當成通過——
  // 這正是「跑 0 個測試而回綠燈」那類假象。
  console.error(`[parallel-workers] FAIL：找不到 worker log（${logPath}）`)
  console.error('  代表 e2e 沒跑，或 spec 沒有把 workerIndex 寫出來。')
  console.error('  這不是「沒有違規」，是「沒有量到」——不得視為通過。')
  process.exit(1)
}

const { indices, distinct } = parseWorkerLog(readFileSync(logPath, 'utf8'))

if (indices.length === 0) {
  console.error(`[parallel-workers] FAIL：worker log 是空的（${logPath}）`)
  process.exit(1)
}

if (distinct < min) {
  console.error(
    `[parallel-workers] FAIL：${indices.length} 個 test 只跑在 ${distinct} 個 worker 上（期望 >= ${min}）`,
  )
  console.error("  mode:'parallel' 需要指令同時給 --workers>=2，否則平行化沒有生效。")
  console.error('  也要確認 playwright.config 沒有在 CI 下把 workers 壓成 1。')
  process.exit(1)
}

console.log(
  `[parallel-workers] OK — ${indices.length} 個 test 分佈在 ${distinct} 個 worker（>= ${min}）`,
)

// 清掉，避免下一次跑讀到上一輪的殘留而假通過
rmSync(logPath, { force: true })
