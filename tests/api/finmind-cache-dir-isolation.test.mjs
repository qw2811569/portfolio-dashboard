// Codex R69 對 #1087 的 NO-GO：`tests/api/finmind.test.js` 舊版直接沿用
// 繼承來的 `FINMIND_CACHE_DIR`，`getApiCachePath()` 又是固定規則算檔名——
// 外部呼叫端只要把這個 env 指到一個「剛好有同名檔案」的目錄，那支測試會
// `writeFile()` 蓋掉它、`afterEach` 再 `rm()` 掉它。對測試自己完全無感，
// 對外部那個目錄卻是真的資料被吃掉。Codex 的原始重現：
//
//   FINMIND_CACHE_DIR="$E" ./node_modules/.bin/vitest run \
//     tests/api/finmind.test.js \
//     -t 'honors cache_ok=1 with a fresh server-side transformed cache hit'
//
// 結果 sentinel 檔被覆寫又被刪掉。這支測試就是把這條重現步驟釘進 CI。
//
// 用 spawn 一個 child vitest 而不是在同一個 worker 裡 import：要驗的正是
// 「外部先設好 env、finmind.test.js 在 module load 時接手」這個時序——
// 同一個 process 裡跑，這個檔案自己的 import 順序會干擾被驗的那個時序。
// 跟 `tests/scripts/vitest-tempdir-isolation.test.js` 同一個理由、同一個做法。
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const REPO = process.cwd()

describe('finmind.test.js 對外部 FINMIND_CACHE_DIR 的隔離（Codex R69 回歸）', () => {
  it(
    '外部目錄裡跟測試算出來同名的既有檔案，跑完 finmind.test.js 之後仍在、內容不變',
    () => {
      const external = mkdtempSync(path.join(os.tmpdir(), 'finmind-external-cache-'))
      try {
        // 跟 finmind.test.js 裡 getApiCachePath('institutional','ZZ99',
        // {startDate:'2026-03-20',endDate:'2026-03-31'}) 算出來的檔名完全
        // 一樣——這正是舊版會撞名、覆寫、再刪掉的那個路徑。
        const sentinelPath = path.join(
          external,
          'api-institutional-ZZ99-2026-03-20-2026-03-31.json'
        )
        const sentinelContent = 'SENTINEL-DO-NOT-TOUCH\n'
        writeFileSync(sentinelPath, sentinelContent, 'utf8')

        execFileSync(
          'npx',
          [
            'vitest',
            'run',
            'tests/api/finmind.test.js',
            '-t',
            'honors cache_ok=1 with a fresh server-side transformed cache hit',
          ],
          {
            cwd: REPO,
            encoding: 'utf8',
            stdio: 'pipe',
            env: { ...process.env, FINMIND_CACHE_DIR: external },
          }
        )

        expect(existsSync(sentinelPath), '外部檔案被刪掉了 —— 隔離沒有生效').toBe(true)
        expect(
          readFileSync(sentinelPath, 'utf8'),
          '外部檔案內容被覆寫了 —— 隔離沒有生效'
        ).toBe(sentinelContent)
      } finally {
        rmSync(external, { recursive: true, force: true })
      }
    },
    30000
  )
})
