#!/usr/bin/env node
// @ts-check
//
// `.claude/hooks-template.json` 指到的每支 hook 腳本都必須存在、可執行、且真的被掛上。
//
// ## 為什麼
//
// `docs/decisions/2026-07-29-stale-green-and-declared-but-unwired-controls.md` 講的就是這件事：
// 「宣告了但沒接電」的控制項比沒有更糟——它讓人以為有守門。turn contract 自己差一點就是：
// PR #1025 帶進 verifier 與 Stop adapter，但沒有任何 hook 設定指向 `claude-stop-guard.mjs`，
// 也沒有東西會寫 contract，於是 seam 每次都走 `NO_ACTIVE_CONTRACT` 放行。
//
// 這支擋三件事：
//
//   1. template 指到的腳本不存在      → hook 靜默失敗，沒人知道
//   2. 指到的腳本沒有執行權限          → 同上
//   3. 該掛的控制項不在 template 裡    → 控制項存在但沒接電
//
// 只檢查 template（tracked）。`settings.local.json` 是 gitignore 的個人設定，
// gate 讀不到也不該讀——安裝步驟寫在 `.claude/HOOKS-INSTALL.md`。
//
// ## 順帶擋同一個 class 的另一半：定義了卻沒人跑的 `check:*`
//
// hook 沒接電只是一種形狀。另一種是 `package.json` 定義了 `check:xxx`，卻不在
// `verify:local` 的可達 graph 裡、也不在任何 workflow 的 `run:` 裡——寫了、有測試、
// 永遠不跑。實測 main 上 29 支 `check:*` 目前 0 孤兒（`check:tscheck-new` 與
// `check:pre-delete` 直接掛在 `ci.yml` 的 step，`check:ci-queue-slo` 有自己的
// workflow），所以判準必須是「verify chain **或** workflow」——只看 verify chain
// 會把那三支誤報成孤兒，而誤報會殺掉 gate。
//
// Run: node scripts/check-hooks-wired.mjs

import { isMainModule } from './lib/is-main-module.mjs'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { execSync } from 'node:child_process'
import YAML from 'yaml'
import process from 'node:process'

const TEMPLATE = '.claude/hooks-template.json'

/** 必須被掛上的控制項：腳本路徑 → 該出現在哪個 hook event。 */
const REQUIRED_WIRING = Object.freeze({
  'scripts/claude-stop-guard.mjs': 'Stop',
  'scripts/turn-contract-autostart.mjs': 'UserPromptSubmit',
})

const PROJECT_DIR_RE = /^\$\{CLAUDE_PROJECT_DIR\}\//u

/** @returns {{event: string, path: string}[]} template 掛上的所有專案內腳本 */
export function wiredScripts(template) {
  const out = []
  for (const [event, groups] of Object.entries(template.hooks || {})) {
    for (const group of groups || []) {
      for (const hook of group.hooks || []) {
        const cmd = String(hook.command || '')
        if (!PROJECT_DIR_RE.test(cmd)) continue
        out.push({ event, path: cmd.replace(PROJECT_DIR_RE, '') })
      }
    }
  }
  return out
}

export function collectProblems(template, stat) {
  const problems = []
  const wired = wiredScripts(template)

  for (const { event, path: p } of wired) {
    let st
    try {
      st = stat(p)
    } catch {
      problems.push(`${event} 掛了 ${p}，但檔案不存在——hook 會靜默失敗`)
      continue
    }
    if ((st.mode & 0o111) === 0) {
      problems.push(`${event} 掛了 ${p}，但沒有執行權限（chmod +x）`)
    }
  }

  for (const [p, event] of Object.entries(REQUIRED_WIRING)) {
    if (!wired.some((w) => w.path === p && w.event === event)) {
      problems.push(`${p} 應該掛在 ${event} 卻不在 ${TEMPLATE} 裡——控制項存在但沒接電`)
    }
  }
  return problems
}

/** `|| true` / `|| exit 0` / `; true` —— 跑了也不會擋。 */
function swallowsFailure(run) {
  return /\|\|\s*(?:true\b|exit\s+0\b|:(?:\s|$))/u.test(run) || /;\s*(?:true|:)\s*$/mu.test(run)
}

/** 去掉只是把指令「印出來」的行——`echo` / `printf` 不是執行。 */
function stripEchoLines(run) {
  return run
    .split('\n')
    .filter((l) => !/^\s*(?:#|@?\s*(?:echo|printf)\b)/u.test(l))
    .join('\n')
}

/** 恆假的 `if`，step 或 job 都算。 */
function deadIf(cond) {
  if (cond === undefined || cond === null) return false
  const c = String(cond).trim()
  return /^false$/iu.test(c) || /^\$\{\{\s*false\s*\}\}$/u.test(c)
}

/**
 * 某個 npm script 是否**真的會被某支 workflow 執行、且失敗會擋**。
 *
 * 走 YAML AST 而不是字串包含：註解、echo、prefix 撞名、`|| true`、恆假 if
 * 都不算數（見檔頭）。parse 不了的 workflow **不採信**——寧可誤報成孤兒讓人來看，
 * 也不要因為讀不懂就當它有接上。
 */
export function workflowRunsCheck(workflowTexts, name, scriptBody = '') {
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  // workflow 可能寫 `npm run check:x`，也可能**直接跑底層腳本**
  // （`ci-queue-slo.yml` 就是 `node scripts/check-ci-queue-slo.mjs`）。
  // 只認前者會把它誤報成孤兒——誤報會殺掉 gate。
  const patterns = [new RegExp(`\\bnpm run ${esc(name)}(?![\\w:-])`, 'u')]
  const direct = /(?:^|\s)(?:node|bash|sh|npx)\s+([\w./-]+\.(?:mjs|cjs|js|sh))/u.exec(scriptBody)
  if (direct) patterns.push(new RegExp(`(?:^|\\s)${esc(direct[1])}(?![\\w./-])`, 'mu'))
  const needle = { test: (run) => patterns.some((re) => re.test(run)) }
  for (const text of workflowTexts) {
    let doc
    try {
      doc = YAML.parse(text)
    } catch {
      continue
    }
    for (const job of Object.values(doc?.jobs || {})) {
      if (deadIf(job?.if)) continue
      for (const step of job?.steps || []) {
        if (deadIf(step?.if)) continue
        // `echo "npm run check:x"` 只是把字串印出來，不是執行。
        // 逐行看：命中的那一行如果本身是 echo/printf，不算數。
        const run = stripEchoLines(String(step?.run ?? ''))
        if (!needle.test(run)) continue
        if (swallowsFailure(run)) continue
        if (step?.['continue-on-error'] === true || String(step?.['continue-on-error']) === 'true')
          continue
        return true
      }
    }
  }
  return false
}

/**
 * 定義了卻沒人跑的 `check:*`。
 * @param {Record<string,string>} scripts package.json 的 scripts
 * @param {string[]} workflowTexts 所有 workflow yaml 的內容
 */
export function orphanChecks(scripts, workflowTexts) {
  const seen = new Set()
  const walk = (name) => {
    if (seen.has(name) || !scripts[name]) return
    seen.add(name)
    for (const m of scripts[name].matchAll(/npm run ([A-Za-z0-9:_-]+)/gu)) walk(m[1])
  }
  walk('verify:local')

  const inWorkflow = (name) => workflowRunsCheck(workflowTexts, name, scripts[name] || '')

  // Preserve the standalone CLI alias only while the verify chain still runs the
  // same test. Accept only a direct Vitest file list (plus its worker limit).
  const repairTest = 'tests/lib/portfolioUtils.test.js'
  const portfolioReadings = scripts['check:portfolio-readings'] || ''
  const hasRepairCoverage =
    scripts['check:owner-holdings-repair'] === `vitest run ${repairTest}` &&
    seen.has('check:portfolio-readings') &&
    /^vitest run(?: tests\/[\w./-]+)+(?: --maxWorkers=\d+)?$/u.test(portfolioReadings) &&
    portfolioReadings.split(' ').includes(repairTest)

  return Object.keys(scripts)
    .filter((k) => k.startsWith('check:'))
    .filter((k) => !seen.has(k) && !inWorkflow(k))
    .filter((k) => k !== 'check:owner-holdings-repair' || !hasRepairCoverage)
}

/**
 * 反向的孤兒檢查：**檔案在，但沒有任何東西呼叫它。**
 *
 * `orphanChecks` 只看得到「`check:*` 還在 package.json、卻不在可達 graph」。
 * 2026-08-25 校準時發現：**同時**刪掉 script 定義與 `verify:local:static` 的引用，
 * `check-hooks-wired` 回 exit 0 全綠——`scripts/check-claude-md-size.mjs` 就這樣
 * 變成沒人呼叫的孤兒，CLAUDE.md 的 200 行 hard cap 從此失效，沒有東西會紅。
 *
 * 一次改動能同時拆掉「控制項」與「發現控制項不見了的機制」，那個控制項就等於沒有。
 *
 * **測試引用不算接上電。** 第一版把測試也算進來，於是
 * `scripts/check-consensus-round.mjs` 被判成「有人呼叫」——但那支測試每次只餵它
 * 一個 **fixture 檔**（`execFileSync('node', [SCRIPT, file, ...flags])`），
 * **真的 consensus doc 從來沒被它檢查過**。測試證明的是「這支程式對 fixture 的
 * 行為正確」，不是「它在守這個 repo」。兩件事混為一談就會得到一個永遠綠的 gate。
 *
 * 反例（所以有 allowlist）：`check-serif-fontweight-conflict.mjs` 的測試是
 * `execSync('node scripts/check-serif-fontweight-conflict.mjs')`——**不帶參數、
 * 掃真 source tree、期望 `OK`**。那支的 runner 就是 vitest，算接上電。
 * 差別在「跑的是真 repo 還是 fixture」，不在「誰呼叫它」。
 *
 * @param {string[]} checkFiles `scripts/check-*.{mjs,js,sh}` 的 tracked 路徑
 * @param {string} haystack npm script / workflow / hook / deploy 的內容（**不含測試**）
 * @param {Map<string, string>} [allowlist] 檔案 → 為什麼它不需要非測試呼叫者
 * @returns {string[]} 沒有任何呼叫者的檔案
 */
export function undeclaredCheckScripts(checkFiles, manifest = RUNNER_MANIFEST) {
  return checkFiles.filter((f) => !manifest.has(f))
}

/**
 * 每支 `scripts/check-*` 的 runner **宣告清單（declaration inventory）**。
 *
 * ⚠️ 名字很重要：這是 **inventory**，不是 caller 分析。
 * 2026-08-25 Codex R9：函式原本叫 `uncalledCheckScripts`、JSDoc 寫「沒有任何
 * npm script / workflow 呼叫它」——**那是 execution 的語氣，而這支只驗宣告**。
 * 他實測把某個 npm runner 的內容改成 `node --version`，gate 仍 exit 0、25/25 全綠：
 * 宣告的 key 在、目標存在，但那個 runner 根本不跑這支 gate。
 * 名字寫成 caller 就是在暗示一個沒有做到的保證，所以改成 `undeclaredCheckScripts`。
 *
 * ## 為什麼是宣告，不是偵測
 *
 * 前兩版都在偵測「哪一行會執行這個檔」，兩次都被打穿：
 *   R7：`haystack.includes(f)` —— 一行 `# TODO: scripts/x.mjs needs a runner` 就洗白
 *   R8：加了 `VAR=path` 形狀（為了不誤報 `pr-scope.yml` 的間接呼叫）之後，
 *       **保留賦值、刪掉真正執行的 `node "$gate_source"`，仍然 exit 0**
 *
 * Codex R8 列了一串偵測追不完的真實形狀：`node --no-warnings x.mjs`、
 * `/usr/bin/node /abs/x.mjs`、`bash -eu x.mjs`、`GATE=…; node "$GATE"`、
 * `spawnSync(process.execPath, [GATE])`。他的結論我接受：**不要再擴 regex。**
 *
 * ## 這支 gate 證明什麼、不證明什麼
 *
 * ✅ 證明：每一支 `scripts/check-*` 都在下表有一筆（新增 gate 忘了接線 → 紅），
 *    且宣告的目標**真的存在**（npm script key 在 `package.json`、
 *    workflow 檔在 `.github/workflows/`、測試檔在版控裡）。
 *
 * ❌ **不證明那個 runner 真的會執行它。** 要證明那件事得真的跑一次 CI 並從外部觀察，
 *    這支 static gate 做不到。寫在這裡而不是假裝封閉——
 *    `feedback_fake_honesty_signal_worse_than_none`：量錯東西的 gate 會主動帶壞品質。
 *
 * 每一筆的 `why` 是給人看的：為什麼是這個 runner、什麼時候該改。
 *
 * @type {Map<string, {runner: string, kind: 'npm'|'workflow'|'test'|'debt', why: string}>}
 */
export const RUNNER_MANIFEST = new Map([
  [
    'scripts/check-entry-guard.mjs',
    {
      kind: 'npm',
      runner: 'check:entry-guard',
      why: 'Require symlink-safe entry points for launchd and documented commands in verify:local:static',
    },
  ],
  [
    'scripts/check-launcher-disk-wiring.mjs',
    {
      kind: 'npm',
      runner: 'check:launcher-disk-wiring',
      why: '#1517 tracked shell disk implementation and declarative entry contracts; required in verify:local:static',
    },
  ],
  [
    'scripts/check-header-price-sync.mjs',
    {
      kind: 'npm',
      runner: 'check:header-price-sync',
      why: '#1416 NAV-HEADER contract 10: real price producer, Header UI and natural runtime wiring; verify:local:static',
    },
  ],
  [
    'scripts/check-main-health.mjs',
    {
      kind: 'npm',
      runner: 'pr:queue',
      why: 'main-health is called before each pinned rebase/push by merge-queue; fixture witnesses run via test:merge-queue in verify:local:static. Keep while queue prepares branches.',
    },
  ],
  [
    'scripts/check-missing-data-sinks.mjs',
    {
      kind: 'debt',
      runner: 'report:missing-data-sinks',
      why: '#1124 PR-1a NOT GATING 債報表。退出條件：PR-1b 完成 F-4 身分與映射雙簽、246 筆未知處理或 decision 雙簽修訂、Claude 全表逐列分類與初始化核對後，才接回 strict。',
    },
  ],
  [
    'scripts/check-launcher-deny-read.py',
    {
      kind: 'npm',
      runner: 'check:launcher-deny-read',
      why: '#1361 strict launcher deny-read wiring and explicit closure; native evidence is separate',
    },
  ],
  [
    'scripts/ci-static-without-launcher.mjs',
    {
      kind: 'workflow',
      runner: '.github/workflows/ci.yml',
      why: 'PR-1: verify-local static runs the reviewed chain minus exactly launcher; local static remains full',
    },
  ],
  [
    'scripts/check-no-test-fixtures-in-build.mjs',
    {
      kind: 'npm',
      runner: 'check:no-test-fixtures-in-build',
      why: '#1126 FIX3: reads the module manifest vite.config.js writes (main + worker builds) and scans dist/ for test-fixture markers; verify:local:build right after `npm run build` (CI build step)',
    },
  ],
  [
    'scripts/check-test-output-isolation.mjs',
    {
      kind: 'npm',
      runner: 'verify:local:tests',
      why: '#1087 A1: test:run / verify:local:tests direct-child wrapper; CI tests step',
    },
  ],
  [
    'scripts/check-seed-security-codes.mjs',
    {
      kind: 'npm',
      runner: 'check:seed-security-codes',
      why: '#1407 offline official code/name identity gate for tracked seed and event surfaces; verify:local:static',
    },
  ],
  [
    'scripts/check-podcast-valuation-disclosure.mjs',
    {
      kind: 'npm',
      runner: 'check:podcast-valuation-disclosure',
      why: 'PR-T legacy header/cell/legend and offline real-renderer witness in verify:local:static',
    },
  ],
  [
    'scripts/check-valuation-official-b1.mjs',
    {
      kind: 'npm',
      runner: 'check:valuation-official-b1',
      why: 'B1 official acquisition/identity/raw-ledger offline witnesses; verify:local:static',
    },
  ],
  [
    'scripts/check-target-read-eligibility.mjs',
    {
      kind: 'npm',
      runner: 'check:target-read-eligibility',
      why: '#1170 PR1 target read boundary: consumer ratchet plus eligibility witnesses; verify:local:static',
    },
  ],
  [
    'scripts/check-target-report-merge.mjs',
    {
      kind: 'npm',
      runner: 'check:target-report-merge',
      why: '#1170 PR2 target merge identity, atomic transaction, persistence and UI receipts; verify:local:static',
    },
  ],
  [
    'scripts/check-target-provenance-writers.mjs',
    {
      kind: 'npm',
      runner: 'check:target-provenance-writers',
      why: '#1170 PR1 target writer boundary: personal origin/OCR scalar ratchet plus hook witnesses; verify:local:static',
    },
  ],
  [
    'scripts/check-chips-sector-flow-outcome-contract.mjs',
    {
      kind: 'npm',
      runner: 'check:chips-sector-flow-outcome-contract',
      why: '#1296 writer CAS, resolver/API, real hook, UI/fidelity; verify:local:static; chipsVerdictTrack browser CI checked by wiring witness',
    },
  ],
  [
    'scripts/check-historical-market-calendar.mjs',
    {
      kind: 'npm',
      runner: 'check:historical-market-calendar',
      why: '#1327 official raw replay, historical coverage, annual rollover and consumer witnesses; verify:local:static',
    },
  ],
  [
    'scripts/check-chips-focus-owning-day.mjs',
    {
      kind: 'npm',
      runner: 'check:chips-focus-owning-day',
      why: '#1386 single focus reader and closed-day producer gate, plus producer/reader/health/end-to-end witnesses; verify:local:static. Retrace when the focus field, the collector entry or the closed-day gate moves.',
    },
  ],
  [
    'scripts/check-chips-reason-classification.mjs',
    {
      kind: 'npm',
      runner: 'check:chips-reason-classification',
      why: '#1525 production close/T86 reason coverage and throw-site mutations; verify:local:static and CI static replay. Retrace when default dependencies or code propagation change.',
    },
  ],
  [
    'scripts/check-chips-source-result-contract.mjs',
    {
      kind: 'npm',
      runner: 'check:chips-source-result-contract',
      why: '#1292 source classification and builder/cron/handler/UI witnesses; verify:local:static',
    },
  ],
  [
    'scripts/check-signed-direct-consumer-provenance.mjs',
    {
      kind: 'npm',
      runner: 'check:signed-direct-consumer-provenance',
      why: '#1107 D1 native signed parser/direct consumer provenance; verify:local:static',
    },
  ],
  [
    'scripts/check-prefix-store-read-contract.mjs',
    {
      kind: 'npm',
      runner: 'check:prefix-store-read-contract',
      why: '#1107 B prefix parser, factory grammar and consumer witnesses in verify:local:static',
    },
  ],
  [
    'scripts/check-hybrid-store-read-contract.mjs',
    {
      kind: 'npm',
      runner: 'check:hybrid-store-read-contract',
      why: '#1107 C1 native parsers, null grammar, typed reasons and compatibility witnesses in verify:local:static',
    },
  ],
  [
    'scripts/check-storage-keyspace-registry.mjs',
    {
      kind: 'npm',
      runner: 'check:storage-keyspace-registry',
      why: '#1119 A0 storage keyspace registry: construction-site/env-name coverage, CAS⇒remote, effective primary and diag drift in verify:local:static',
    },
  ],
  [
    'scripts/check-finmind-snapshot-fallback-read-contract.mjs',
    {
      kind: 'npm',
      runner: 'check:finmind-snapshot-fallback-read-contract',
      why: '#1107 E retained helper contract; #900 private independence, range-cache and caller witnesses; static chain',
    },
  ],
  [
    'scripts/check-tracked-signed-aggregate-honesty.mjs',
    {
      kind: 'npm',
      runner: 'check:tracked-signed-aggregate-honesty',
      why: '#1107 D2 tracked aggregate fail-closed and real warm failure receipt; verify:local:static',
    },
  ],
  [
    'scripts/check-backfill-marker-scope.mjs',
    {
      kind: 'npm',
      runner: 'check:backfill-marker-scope',
      why: '#1282 repair scope isolation, CLI/HTTP/marker/monitor and canonical worker witnesses; verify:local:static',
    },
  ],
  [
    'scripts/check-valuation-rulers-v1.mjs',
    {
      kind: 'npm',
      runner: 'check:valuation-rulers-v1',
      why: '#1409 PR-A pure ruler types, offline anchor/boundary and legacy witnesses; verify:local:static. Keep until the v1 contract is superseded by reviewed authority.',
    },
  ],
  [
    'scripts/check-snapshot-http-outcome.mjs',
    {
      kind: 'npm',
      runner: 'check:snapshot-http-outcome',
      why: '#1298 real HTTP/data/marker/server-health witnesses; verify:local:static',
    },
  ],
  [
    'scripts/check-tracked-stocks-read-contract.mjs',
    {
      kind: 'npm',
      runner: 'check:tracked-stocks-read-contract',
      why: '#1107 A runtime read witnesses; verify:local:static runs the named gate',
    },
  ],
  [
    'scripts/check-no-promise-copy.mjs',
    {
      kind: 'npm',
      runner: 'check:no-promise-copy',
      why: '#1116 R4 known-family guard in verify:local:static',
    },
  ],
  [
    'scripts/check-agent-skill-adapters.mjs',
    {
      kind: 'npm',
      runner: 'check:agent-skill-adapters',
      why: 'package.json 的 `check:agent-skill-adapters`',
    },
  ],
  [
    'scripts/check-b2-checkjs.mjs',
    { kind: 'npm', runner: 'typecheck:b2-ledger', why: 'package.json 的 `typecheck:b2-ledger`' },
  ],
  [
    'scripts/check-critical-checkjs.mjs',
    {
      kind: 'npm',
      runner: 'typecheck:js-critical',
      why: '#1087 B: exact roots, effective options and runtime import closure; verify:local:static runs the blocking compiler gate',
    },
  ],
  [
    'scripts/check-base-retarget.mjs',
    {
      kind: 'workflow',
      runner: '.github/workflows/pr-scope.yml',
      why: '由 pr-scope workflow 直接跑（不經 npm script）。退出條件：改由 npm script 呼叫時改成 kind:npm。',
    },
  ],
  [
    'scripts/check-chips-lock-anchor.mjs',
    {
      kind: 'npm',
      runner: 'check:chips-lock-anchor',
      why: 'package.json 的 `check:chips-lock-anchor`',
    },
  ],
  [
    'scripts/check-e2e-evidence-output.mjs',
    {
      kind: 'npm',
      runner: 'check:e2e-evidence-output',
      why: 'package.json 的 `check:e2e-evidence-output`（掛在 verify:local:static，緊接 check:hpi-history-audit；#18 E2E 證據截圖不寫回受版控的樹）',
    },
  ],
  [
    'scripts/check-podcast-context-contract.mjs',
    {
      kind: 'npm',
      runner: 'check:podcast-context-contract',
      why: 'package.json 的 `check:podcast-context-contract`（掛在 verify:local:static 鏈上）',
    },
  ],
  [
    'scripts/check-ci-queue-slo.mjs',
    { kind: 'npm', runner: 'check:ci-queue-slo', why: 'package.json 的 `check:ci-queue-slo`' },
  ],
  [
    'scripts/check-news-empty-reason-copy.mjs',
    {
      kind: 'npm',
      runner: 'check:news-empty-reason-copy',
      why: 'package.json 的 `check:news-empty-reason-copy`——#1081 emptyReason 文案單一權威 gate（隨 PR #1112 進 main）',
    },
  ],
  [
    'scripts/check-self-hosted-checkout-depth.mjs',
    {
      kind: 'npm',
      runner: 'check:self-hosted-checkout-depth',
      why: 'package.json 的 `check:self-hosted-checkout-depth`（verify:local:static 鏈）；self-hosted 共用 .git 的 shallow/unshallow 疊 pack（#1137）',
    },
  ],
  [
    'scripts/check-unreachable-src-modules.mjs',
    {
      kind: 'npm',
      runner: 'check:unreachable-src-modules',
      why: 'package.json 的 `check:unreachable-src-modules`——#894 unreachable src module manifest gate（隨 PR #1117 進 main）',
    },
  ],
  [
    'scripts/check-contracts-cjs-twin.mjs',
    {
      kind: 'npm',
      runner: 'check:contracts-cjs-twin',
      why: 'package.json 的 `check:contracts-cjs-twin`——src/lib/contracts/index.js 必須是 index.mjs 的機械 transform（單一 authority，Codex R12 on #1117）',
    },
  ],
  [
    'scripts/check-append-only-prettier-stable.mjs',
    {
      kind: 'npm',
      runner: 'check:append-only-prettier-stable',
      why: 'package.json 的 `check:append-only-prettier-stable`（隨 #1032 進 main）',
    },
  ],
  [
    'scripts/check-dead-invocations.mjs',
    {
      kind: 'npm',
      runner: 'check:dead-invocations',
      why: 'package.json 的 `check:dead-invocations`（隨 #1031 進 main）',
    },
  ],
  [
    'scripts/check-corporate-action-fixture-provenance.mjs',
    {
      kind: 'npm',
      runner: 'check:corporate-action-fixture-provenance',
      why: 'package.json 的 `check:corporate-action-fixture-provenance`（verify:local:static；fixture MANIFEST/README 的 bytes/sha256/capture-date 宣告對實檔驗證，Codex R16 on PR-HPI-2b）',
    },
  ],
  [
    'scripts/check-claude-md-size.mjs',
    { kind: 'npm', runner: 'check:claude-md-size', why: 'package.json 的 `check:claude-md-size`' },
  ],
  [
    'scripts/check-consensus-round.mjs',
    {
      kind: 'debt',
      runner: '',
      why: '⚠️ 欠債。鐵律 12 的機械驗，但唯一執行它的是測試、且每次只餵 fixture——真的 consensus doc 從沒被檢查過。正確 runner 是派工流程（doc 住 .tmp/，CI 掃不到），但 dispatch-supervise.sh 沒有掛點、scripts/loop/trio-verdict.mjs 同樣沒有 runner。退出條件：派工流程接上它之後改成對應 kind。',
    },
  ],
  [
    'scripts/check-content-boundary.mjs',
    {
      kind: 'npm',
      runner: 'check:content-boundary',
      why: 'package.json 的 `check:content-boundary`',
    },
  ],
  [
    'scripts/check-owner-decision-refs.mjs',
    {
      kind: 'npm',
      runner: 'check:owner-decision-refs',
      why: 'package.json 的 `check:owner-decision-refs`（掛在 verify:local:static，緊接 check:decisions-indexed）',
    },
  ],
  [
    'scripts/check-no-cross-portfolio-today-verdict.mjs',
    {
      kind: 'npm',
      runner: 'check:no-cross-portfolio-today-verdict',
      why: 'package.json 的 `check:no-cross-portfolio-today-verdict`（掛在 verify:local:static，緊接 check:owner-decision-refs；#1099 退役 compare strip 後防它的 symbol 與已知字面回來）',
    },
  ],
  [
    'scripts/check-backlog-triage-anchors.mjs',
    {
      kind: 'npm',
      runner: 'check:backlog-triage-anchors',
      why: 'package.json 的 `check:backlog-triage-anchors`（掛在 verify:local:static，緊接 check:decisions-indexed）',
    },
  ],
  [
    'scripts/check-decisions-indexed.mjs',
    {
      kind: 'npm',
      runner: 'check:decisions-indexed',
      why: 'package.json 的 `check:decisions-indexed`',
    },
  ],
  [
    'scripts/check-doc-link-targets.mjs',
    {
      kind: 'npm',
      runner: 'check:doc-link-targets',
      why: 'package.json 的 `check:doc-link-targets`（隨 #1030 進 main）',
    },
  ],
  [
    'scripts/check-workflow-readme-matches-ci.mjs',
    {
      kind: 'npm',
      runner: 'check:workflow-readme',
      why: 'package.json 的 `check:workflow-readme`（隨 #1033 進 main）',
    },
  ],
  [
    'scripts/check-ci-development-routing.mjs',
    {
      kind: 'npm',
      runner: 'check:ci-development-routing',
      why: 'package.json 的 `check:ci-development-routing`，在 verify:local:static；CI 路由改動須同步全 job 處置清單，真實 runner 驗收另做',
    },
  ],
  [
    'scripts/check-ci-merge-ready.mjs',
    {
      kind: 'npm',
      runner: 'check:ci-merge-ready',
      why: 'PD-23 merge-time demand and exact-head cancellation contract',
    },
  ],
  [
    'scripts/check-workflow-runner-routing.mjs',
    {
      kind: 'npm',
      runner: 'check:workflow-runner-routing',
      why: 'PD-22：verify:local:static 與 CI split static 都執行；守 PR hosted 路由及未啟用時的固定基準，hosted/native 實跑另驗',
    },
  ],
  [
    'scripts/check-ci-step-budgets.mjs',
    {
      kind: 'npm',
      runner: 'check:ci-step-budgets',
      why: 'package.json 的 `check:ci-step-budgets`，在 verify:local:static；改 .github／config／scripts 都觸發 dashboard filter，所以 ci.yml 或步驟宣告一改它就會跑（#34，docs/decisions/2026-10-04-ci-step-budgets.md）',
    },
  ],
  [
    'scripts/check-doc-freshness-stamp.mjs',
    {
      kind: 'npm',
      runner: 'check:doc-freshness-stamp',
      why: 'package.json 的 `check:doc-freshness-stamp`',
    },
  ],
  [
    'scripts/check-weekly-export-cumulative-labels.mjs',
    {
      kind: 'npm',
      runner: 'check:weekly-export-cumulative-labels',
      why: 'package.json 的 `check:weekly-export-cumulative-labels`（掛在 verify:local:static，緊接 check:weekly-export-model-contract；#1187 週報把累計數字標成「本週」的已知字面與句型不能回來）',
    },
  ],
  [
    'scripts/check-eslint-disable-expiry.mjs',
    {
      kind: 'workflow',
      runner: '.github/workflows/nightly-health.yml',
      why: 'nightly-health 用 `node … || true` 跑——失敗被吞是**刻意的**：該 step 標著 warn-only · per governance §3。退出條件：governance 改成 blocking 時拿掉 || true。',
    },
  ],
  [
    'scripts/check-facade-alias.mjs',
    { kind: 'npm', runner: 'check:facade-alias', why: 'package.json 的 `check:facade-alias`' },
  ],
  [
    'scripts/check-fast-refresh-boundaries.mjs',
    { kind: 'npm', runner: 'check:fast-refresh', why: 'package.json 的 `check:fast-refresh`' },
  ],
  [
    'scripts/check-fidelity-skips.mjs',
    {
      kind: 'npm',
      runner: 'check:fidelity-skips',
      why: 'package.json 的 `check:fidelity-skips`；封住 overlay browser entry 與 verify:local:build 連接（#1057）',
    },
  ],
  [
    'scripts/check-finite-flow-ratchet.mjs',
    {
      kind: 'npm',
      runner: 'check:finite-flow-ratchet',
      why: 'package.json 的 `check:finite-flow-ratchet`',
    },
  ],
  [
    'scripts/check-finmind-number-coercion.mjs',
    {
      kind: 'npm',
      runner: 'check:finmind-number-coercion',
      why: 'package.json 的 `check:finmind-number-coercion`',
    },
  ],
  [
    'scripts/check-freshness-banned-copy.mjs',
    { kind: 'npm', runner: 'check:freshness-copy', why: 'package.json 的 `check:freshness-copy`' },
  ],
  [
    'scripts/check-global-tap-target-inventory.mjs',
    {
      kind: 'npm',
      runner: 'check:global-tap-target-inventory',
      why: 'package.json 的 `check:global-tap-target-inventory`',
    },
  ],
  [
    'scripts/check-hooks-wired.mjs',
    { kind: 'npm', runner: 'check:hooks-wired', why: 'package.json 的 `check:hooks-wired`' },
  ],
  [
    'scripts/check-log-audit-honesty.mjs',
    {
      kind: 'npm',
      runner: 'check:log-audit-honesty',
      why: 'package.json 的 `check:log-audit-honesty`',
    },
  ],
  [
    'scripts/check-new-file-has-tscheck.mjs',
    { kind: 'npm', runner: 'check:tscheck-new', why: 'package.json 的 `check:tscheck-new`' },
  ],
  [
    'scripts/check-no-gitlink-entries.mjs',
    {
      kind: 'npm',
      runner: 'check:no-gitlink-entries',
      why: 'package.json 的 `check:no-gitlink-entries`',
    },
  ],
  [
    'scripts/check-no-raw-error-ui.mjs',
    {
      kind: 'npm',
      runner: 'check:no-raw-error-ui',
      why: 'package.json 的 `check:no-raw-error-ui`',
    },
  ],
  [
    'scripts/check-parallel-workers-used.mjs',
    {
      kind: 'npm',
      runner: 'test:e2e:global-tap-targets',
      why: 'package.json 的 `test:e2e:global-tap-targets`',
    },
  ],
  [
    'scripts/check-parseable.mjs',
    { kind: 'npm', runner: 'check:parseable', why: 'package.json 的 `check:parseable`' },
  ],
  [
    'scripts/check-pr-scope.mjs',
    {
      kind: 'workflow',
      runner: '.github/workflows/pr-scope.yml',
      why: '由 pr-scope workflow 以 `gate_path=` 賦值 + `node "$gate_source"` 間接執行（刻意從 base ref 取 gate 原始碼）。退出條件：改成直接呼叫時更新本筆。',
    },
  ],
  [
    'scripts/check-primary-account-store.mjs',
    {
      kind: 'npm',
      runner: 'check:primary-account-store',
      why: 'package.json 的 `check:primary-account-store`',
    },
  ],
  [
    'scripts/check-raw-number-ratchet.mjs',
    {
      kind: 'npm',
      runner: 'check:raw-number-ratchet',
      why: 'package.json 的 `check:raw-number-ratchet`',
    },
  ],
  [
    'scripts/check-reference-surface.mjs',
    {
      kind: 'npm',
      runner: 'check:reference-surface',
      why: 'package.json 的 `check:reference-surface`',
    },
  ],
  [
    'scripts/check-generated-date-sinks.mjs',
    {
      kind: 'npm',
      runner: 'check:generated-date-contract',
      why: 'package.json 的 `check:generated-date-contract`（接在 verify:local:static）；#1105 研究日期不得以 ISO 字串切片取 UTC 日',
    },
  ],
  [
    'scripts/check-roster-policy-parity.mjs',
    {
      kind: 'npm',
      runner: 'check:roster-policy-parity',
      why: 'package.json 的 `check:roster-policy-parity`',
    },
  ],
  [
    'scripts/check-runtime-entry.mjs',
    { kind: 'npm', runner: 'check:runtime-entry', why: 'package.json 的 `check:runtime-entry`' },
  ],
  [
    'scripts/check-systemd-inventory.mjs',
    {
      kind: 'npm',
      runner: 'check:systemd-inventory',
      why: 'package.json 的 `check:systemd-inventory`（verify:local:static；釘住 systemd unit set 與 HPI restart/alert 契約）',
    },
  ],
  [
    'scripts/check-serif-fontweight-conflict.mjs',
    {
      kind: 'test',
      runner: 'tests/lib/serifTypographyContract.test.js',
      why: '測試用 `execSync` **不帶參數**跑它、掃真 source tree 並斷言輸出 `OK`——vitest 就是它的 runner。退出條件：那支測試改成餵 fixture 時改成 kind:debt。',
    },
  ],
  [
    'scripts/check-stale-chips-navigation-copy.mjs',
    {
      kind: 'npm',
      runner: 'check:chips-navigation-copy',
      why: 'package.json 的 `check:chips-navigation-copy`',
    },
  ],
  [
    'scripts/check-local-chips.mjs',
    {
      kind: 'test',
      runner: 'tests/api/chips-local-ssd.test.js',
      why: '裝機時人工傳入快照目錄。CI 只用合成檔執行相同入口，私人快照不得進版控或 CI。',
    },
  ],
  [
    'scripts/check-storage-env-names.mjs',
    {
      kind: 'test',
      runner: 'tests/scripts/check-storage-env-names.test.mjs',
      why: '換版前檢查工具（手動對 --env-dir 執行，只檢查 .env.local 缺少的 primary store 設定名稱）；由 tests/scripts/check-storage-env-names.test.mjs 透過 vitest 驗證其輸出、值保護與覆蓋率。',
    },
  ],
  [
    'scripts/check-user-facing-locale.mjs',
    { kind: 'npm', runner: 'check:locale', why: 'package.json 的 `check:locale`' },
  ],
])

if (isMainModule(import.meta.url)) {
  const template = JSON.parse(readFileSync(TEMPLATE, 'utf8'))
  const problems = collectProblems(template, (p) => statSync(p))

  const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts || {}
  const workflowTexts = readdirSync('.github/workflows')
    .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
    .map((f) => readFileSync(`.github/workflows/${f}`, 'utf8'))
  for (const o of orphanChecks(scripts, workflowTexts)) {
    problems.push(
      `package.json 定義了 \`${o}\`，但它不在 verify:local 的可達 graph、也不在任何 workflow 裡——寫了永遠不跑`
    )
  }

  // 反向：檔案在但沒人呼叫。oracle 用 `git ls-files`——作者端的 `existsSync`
  // 對還沒 `git add` 的檔案永遠 true，clone 端卻讀不到（見
  // `docs/decisions/2026-07-31-incident-fix-needs-end-to-end-witness.md`）。
  const trackedTests = execSync('git ls-files -z tests/', { maxBuffer: 1 << 28 })
    .toString()
    .split('\0')
    .filter(Boolean)
  const trackedScripts = execSync('git ls-files -z scripts/', { maxBuffer: 1 << 28 })
    .toString()
    .split('\0')
    .filter(Boolean)
  const trackedChecks = trackedScripts.filter((f) =>
    /^scripts\/check-[a-z0-9-]+\.(mjs|js|sh)$/u.test(f)
  )
  for (const f of undeclaredCheckScripts(trackedChecks)) {
    problems.push(
      `\`${f}\` 在版控裡，但 RUNNER_MANIFEST 沒有它——新增 gate 忘了**宣告** runner。` +
        '\n    在 `scripts/check-hooks-wired.mjs` 的 RUNNER_MANIFEST 加一筆：' +
        'kind（npm/workflow/test/debt）＋ runner ＋ why（為什麼是這個 runner、何時該改）。'
    )
  }

  // manifest 宣告的目標必須真的存在。**這一段不證明 runner 真的會執行那支 gate**
  // ——那要真的跑一次 CI 並從外部觀察，static gate 做不到。寫明比假裝封閉好。
  for (const [file, spec] of RUNNER_MANIFEST) {
    if (!trackedScripts.includes(file)) {
      problems.push(`RUNNER_MANIFEST 有 \`${file}\` 但版控裡沒有這個檔——過期的宣告要刪掉`)
      continue
    }
    if (!String(spec?.why || '').trim()) {
      problems.push(`RUNNER_MANIFEST 的 \`${file}\` 沒寫 why——那一欄是給下一個人看的`)
    }
    if (spec?.kind === 'npm' && !scripts[spec.runner]) {
      problems.push(
        `RUNNER_MANIFEST 說 \`${file}\` 由 npm script \`${spec.runner}\` 跑，但 package.json 沒有這個 key`
      )
    }
    if (spec?.kind === 'workflow' && !existsSync(spec.runner)) {
      problems.push(
        `RUNNER_MANIFEST 說 \`${file}\` 由 \`${spec.runner}\` 跑，但那個 workflow 檔不存在`
      )
    }
    if (spec?.kind === 'test' && !trackedTests.includes(spec.runner)) {
      problems.push(
        `RUNNER_MANIFEST 說 \`${file}\` 靠測試 \`${spec.runner}\` 跑，但版控裡沒有那個測試檔`
      )
    }
    if (spec?.kind === 'debt' && !/退出條件/u.test(String(spec.why))) {
      problems.push(
        `RUNNER_MANIFEST 的 \`${file}\` 標成 debt，必須寫退出條件——否則它會永遠留在那裡`
      )
    }
  }

  if (problems.length === 0) {
    // 訊息要跟 gate 真的驗過的東西對齊。「都有東西會跑它」是這支 gate **不**證明的事
    // （見 RUNNER_MANIFEST 的說明）——印一句比實際保證更強的話，就是在製造假信心。
    const debt = [...RUNNER_MANIFEST.values()].filter((v) => v.kind === 'debt').length
    console.log(
      `[check-hooks-wired] OK — ${TEMPLATE} 掛的 ${wiredScripts(template).length} 支腳本都存在、可執行；` +
        `${Object.keys(scripts).filter((k) => k.startsWith('check:')).length} 支 check:* 都有接線或由可達的檢查涵蓋；` +
        `${RUNNER_MANIFEST.size} 支 scripts gate/runner 都宣告了 runner 且宣告的目標存在` +
        (debt > 0 ? `（其中 ${debt} 支標為 debt·尚未接線）` : '') +
        '。\n  ⚠️ 本 gate **不**證明那些 runner 真的會執行它們——那要跑一次 CI 從外部觀察。'
    )
    process.exit(0)
  }
  console.error('[check-hooks-wired] FAIL:\n')
  for (const p of problems) console.error(`  - ${p}`)
  process.exit(1)
}
