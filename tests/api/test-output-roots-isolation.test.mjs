// Codex #1264 R1：`tests/setup.js` 舊版對測試輸出根目錄寫成「沒設才設」，所以呼叫端
// 環境裡已經有值時，測試就寫進那個外部目錄。實測：外部先設
// `STORAGE_DIVERGENCE_LOG_DIR`，跑 hybrid-store／tracked-stocks 兩支（44 個測試全綠），
// 外部那份既有 log 從 23 bytes 長到 458 bytes——正常清理也不會還原。
//
// 這支把那條重現釘進測試：四個輸出根目錄全部先指到外部目錄、各放一個 sentinel，
// spawn 一個 child vitest 跑真的 consumer，跑完外部目錄的檔案集合與每個檔的內容
// 都要跟跑之前一模一樣（多一個檔、少一個檔、改一個 byte 都算紅）。
//
// 用 child process 的理由跟 `finmind-cache-dir-isolation.test.mjs` 一樣：要驗的是
// 「外部先設好 env、setup 在 worker 啟動時接手」這個時序，同一個 worker 裡驗不到。
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const REPO = process.cwd()

// 每個根都要有一支真的會寫它、而且**不自己覆寫**那個 env 的 consumer，否則那個根在這條
// witness 裡是空的（Codex #1264 R3：只把 FinMind 或 Bridge 改回「沒設才設」，原本三支都照樣綠）。
// 根與 consumer 寫在同一張表（Codex R5）：搬走一個根就刪掉整列，不會只刪一半。
// agent-bridge 搬到自己的 repo 時，`tests/agent-bridge/` 整個移走：刪掉 AGENT_BRIDGE_DATA_ROOT 那一列。
// consumer 檔不存在、或沒有在 child 裡跑過且通過，都直接紅——不做「檔案存在才檢查」。
const ROOT_CASES = [
  {
    env: 'STORAGE_DIVERGENCE_LOG_DIR',
    consumers: ['tests/api/hybrid-store.test.js', 'tests/api/tracked-stocks.test.js'],
  },
  {
    env: 'HOLDINGS_EVIDENCE_DATA_DIR',
    consumers: ['tests/api/_lib/holdings-evidence-store.test.js'],
  },
  { env: 'FINMIND_CACHE_DIR', consumers: ['tests/api/finmind.officialFirst.test.js'] },
  // cron-lock 的測試會對整個 LOCK_DIR 遞迴刪除（#1271）：沿用外部值時外部 sentinel 整個消失
  { env: 'CRON_LOCK_DIR', consumers: ['tests/api/_lib/cron-lock.test.js'] },
  {
    env: 'AGENT_BRIDGE_DATA_ROOT',
    consumers: ['tests/agent-bridge/task-store-setup-default-root.test.mjs'],
  },
]
const ROOTS = ROOT_CASES.map((c) => c.env)
const CONSUMERS = [...new Set(ROOT_CASES.flatMap((c) => c.consumers))]

function snapshot(dir) {
  /** @type {Record<string, string>} */
  const out = {}
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const full = path.join(entry.parentPath, entry.name)
    out[path.relative(dir, full)] = createHash('sha256').update(readFileSync(full)).digest('hex')
  }
  return out
}

describe('測試輸出根目錄不沿用呼叫端的 env（Codex #1264 R1）', () => {
  it('外部先設好四個輸出根目錄，跑完真 consumer 後外部目錄的檔案集合與內容都不變', () => {
    const external = mkdtempSync(path.join(os.tmpdir(), 'test-output-roots-external-'))
    try {
      /** @type {Record<string, string>} */
      const env = {}
      for (const name of ROOTS) {
        const dir = path.join(external, name)
        mkdirSync(dir, { recursive: true })
        // 每個根放一個既有檔；divergence 那個用 writer 會 append 的月份檔名格式
        writeFileSync(path.join(dir, 'storage-divergence-2026-10.jsonl'), '{"sentinel":true}\n')
        env[name] = dir
      }
      const before = snapshot(external)
      expect(Object.keys(before)).toHaveLength(ROOTS.length)

      const missing = CONSUMERS.filter((f) => !existsSync(path.join(REPO, f)))
      expect(missing, '表上的 consumer 不存在——那個根在這條 witness 裡會變成空的').toEqual([])

      const reportDir = mkdtempSync(path.join(os.tmpdir(), 'test-output-roots-report-'))
      try {
        const report = path.join(reportDir, 'vitest.json')
        const child = spawnSync(
          'npx',
          ['vitest', 'run', ...CONSUMERS, '--reporter=json', `--outputFile=${report}`],
          { cwd: REPO, encoding: 'utf8', env: { ...process.env, ...env } }
        )

        // 先比外部目錄：consumer 自己失敗也不能蓋掉這條（Codex R5：Bridge 原版在寫檔前就 abort，
        // 外部根本沒被碰，紅燈其實不是這條斷言抓到的）
        expect(
          snapshot(external),
          '外部目錄被寫入、改寫或刪檔 —— setup 沿用了呼叫端的 env'
        ).toEqual(before)

        // 每支 consumer 都真的跑了而且通過（零測試、被略過、整檔沒載入都不算）
        const results = JSON.parse(readFileSync(report, 'utf8')).testResults ?? []
        for (const f of CONSUMERS) {
          const r = results.find((t) => path.resolve(t.name) === path.resolve(REPO, f))
          expect(r?.status, `${f} 沒有在 child 裡跑完並通過`).toBe('passed')
          expect(
            (r?.assertionResults ?? []).some((a) => a.status === 'passed'),
            `${f} 沒有任何通過的測試`
          ).toBe(true)
        }
        expect(child.status, child.stderr).toBe(0)
      } finally {
        rmSync(reportDir, { recursive: true, force: true })
      }
    } finally {
      rmSync(external, { recursive: true, force: true })
    }
  }, 180000)
})
