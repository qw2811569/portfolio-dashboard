// `globalTapTargets` 平行化的接線 witness。
//
// 為什麼需要：平行化有兩個獨立的失效面，各自都不會讓測試變紅。
//
//   1. spec 設了 `mode: 'parallel'`，但指令沒給 `--workers>=2`
//      → 實際仍是 1 worker，13.1 分鐘一分沒省，而 84 個 case 全部通過
//   2. 指令給了 workers，但 spec 沒設 parallel
//      → 同上，Playwright 預設 `fullyParallel: false`（`playwright.config.mjs`）
//
// 兩者都是「以為加速了、其實沒有」。spec 內另有一條 afterAll barrier
// 斷言實際觀察到 >= 2 個 workerIndex；這裡守的是**指令那一半**，
// 因為 barrier 只有在測試真的被跑起來時才會執行，
// 而有人若把 `--workers=2` 拿掉，CI 仍會跑、仍會綠，只是慢回去。
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

const REPO = process.cwd()
const SPEC = path.join(REPO, 'tests/e2e/globalTapTargets.spec.mjs')

describe('globalTapTargets 平行化接線', () => {
  it('npm script 明確給 --workers>=2', () => {
    const pkg = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8'))
    const cmd = String(pkg.scripts['test:e2e:global-tap-targets'] ?? '')
    const m = cmd.match(/--workers[= ](\d+)/)
    expect(m, `指令沒有 --workers：${cmd}`).not.toBeNull()
    expect(Number(m[1]), '--workers < 2，平行化沒有生效').toBeGreaterThanOrEqual(2)
  })

  it('spec 有設 describe 層的 parallel mode', () => {
    const src = readFileSync(SPEC, 'utf8')
    // playwright.config.mjs 是 fullyParallel:false，所以一定要在 describe 層明確開
    expect(src).toMatch(/test\.describe\.configure\(\s*\{\s*mode:\s*'parallel'/)
  })

  it('spec 把 workerIndex 寫進**跨 process** 的檔，而不是 module 層 Set', () => {
    const src = readFileSync(SPEC, 'utf8')
    // 2026-08-05 CI 實測踩過：module 層 Set 在每個 worker process 各自獨立，
    // size 永遠是 1，那條 afterAll 斷言在任何情況下都會紅
    // （`Running 39 tests using 2 workers` / `37 passed (6.7m)` 卻被判失敗兩次）。
    expect(src, '又用回 module 層 Set 了').not.toContain('observedWorkers')
    expect(src).toContain('appendFileSync')
    expect(src).toContain('WORKER_LOG')
  })

  it('e2e 指令跑完會接一支獨立檢查器驗真的分到 >= 2 worker', () => {
    const pkg = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8'))
    const cmd = String(pkg.scripts['test:e2e:global-tap-targets'] ?? '')
    expect(cmd, '缺少 parallel worker 檢查器——平行化被拿掉不會有人講').toContain(
      'check-parallel-workers-used.mjs',
    )
    // 必須是 `&&` 串接：用 `;` 的話 playwright 失敗仍會跑檢查器並可能蓋掉退出碼
    expect(cmd).toMatch(/&&\s*node scripts\/check-parallel-workers-used\.mjs/)
  })

  it('檢查器對「log 不存在」也判 FAIL —— 沒量到不等於沒違規', () => {
    const src = readFileSync(path.join(REPO, 'scripts/check-parallel-workers-used.mjs'), 'utf8')
    // 「找不到 log 就當通過」是最常見的 vacuous pass 形狀
    expect(src).toContain('不得視為通過')
  })

  it('失敗收集器是 per-test，不是 module 層單一可變變數', () => {
    const src = readFileSync(SPEC, 'utf8')
    // 舊寫法 `let activeAuditFailures = null` 在同 worker 序列執行下「剛好」安全，
    // 但那是巧合不是設計。平行化之後這個巧合不該被依賴。
    expect(src, '還留著 module 層的 activeAuditFailures').not.toMatch(
      /^let activeAuditFailures/m,
    )
    expect(src).toContain('auditFailuresByTest')
  })

  it('config 仍是 fullyParallel:false —— 本次只放行這一個 describe', () => {
    // 全域打開 fullyParallel 會讓其他 e2e spec 一起變平行，那是另一個風險範圍。
    // 這條釘住「本 PR 沒有順手改全域」。
    const cfg = readFileSync(path.join(REPO, 'playwright.config.mjs'), 'utf8')
    expect(cfg).toMatch(/fullyParallel:\s*false/)
  })
})
