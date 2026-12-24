// @ts-check
import { readFileSync } from 'node:fs'
import YAML from 'yaml'
import picomatch from 'picomatch'
import { describe, expect, it } from 'vitest'

// 2026-08-25 · Codex R4 P1-6。
//
// 每一支 gate 都掛在 `verify:local:static` 上，而那一步被 `detect-paths` 的
// `dashboard` filter 守著。**filter 沒命中 = gate 不跑 = PR 綠燈是空的**。
// 這種形狀在本 repo 已經發生過三次（`CLAUDE.md` #833/#818/#556、
// `.gitignore`/`.prettierignore` 2026-08-04、`.github/README-workflows.md` 2026-08-05），
// 每次都是「只改那類檔案的 PR」靜默 SKIP 掉整個 static 驗證。
//
// 前兩次修法都只是往 filter 加一行。加了之後**沒有任何東西保護那一行**——
// 刪掉 `- '.github/**'`，`node scripts/check-workflow-readme-matches-ci.mjs` 仍回 0、
// 整個 test suite 仍全綠。Codex R4 就是指這個：修了現在式，沒修未來式。
//
// 這支測試把「gate 的輸入檔案類別」跟「filter pattern」用 picomatch 真的對一次。

const CI = '.github/workflows/ci.yml'

/** 某個 filter 的 pattern 清單（從 ci.yml 讀，不是抄的）。 */
function filterPatterns(name) {
  const doc = YAML.parse(readFileSync(CI, 'utf8'))
  const steps = doc?.jobs?.['detect-paths']?.steps ?? []
  const filterStep = steps.find((s) => s?.id === 'filter')
  if (!filterStep) throw new Error(`${CI}: detect-paths 裡找不到 id: filter 的 step`)
  const filters = YAML.parse(String(filterStep.with?.filters ?? ''))
  const patterns = filters?.[name]
  if (!Array.isArray(patterns) || patterns.length === 0) {
    throw new Error(`${CI}: ${name} filter 是空的或不是清單`)
  }
  return patterns
}

/** dashboard filter 的 pattern 清單。 */
function dashboardPatterns() {
  return filterPatterns('dashboard')
}

// 每一條 = 一支 gate 真的會去讀的檔案，以及「為什麼漏了它會出事」。
// 新增 gate 時要在這裡加一行——那一步就是「這支 gate 的觸發條件想過了嗎」的檢查點。
const GATE_INPUTS = [
  ['.github/workflows/ci.yml', 'check-workflow-readme-matches-ci 的兩個輸入之一'],
  ['.github/README-workflows.md', '同上；2026-08-05 就是 filter 只列具名 yml，漏掉這份'],
  ['.github/workflows/pr-scope.yml', 'pr-scope gate 自己'],
  ['CLAUDE.md', 'check:claude-md-size；2026-07-25 漏過（#833/#818/#556）'],
  ['.gitignore', 'boundary gate 的設定檔；2026-08-04 漏過'],
  ['.prettierignore', '同上'],
  ['scripts/check-doc-link-targets.mjs', 'doc-link gate 本體'],
  ['scripts/check-dead-invocations.mjs', 'dead-invocation gate 本體'],
  ['scripts/check-hooks-wired.mjs', 'hooks-wired gate 本體'],
  ['docs/decisions/index.md', 'doc-link gate 掃的文件'],
  ['tests/deploy/vm-address-drift.test.js', 'VM 位址漂移 gate'],
  ['deploy/nginx-jcv.conf', 'vm-address-drift gate 掃的就是 deploy/'],
  ['deploy/install-cron-systemd.sh', 'timer inventory 的 source of truth'],
  ['ops/anything.sh', 'check-dead-invocations 的掃描範圍含 ops/'],
  [
    'config/ignored-pollution-policy.tsv',
    '決定「什麼算污染」的判準；2026-09-02 漏過（PR-0c 加的檔落在列舉之外）',
  ],
  ['config/raw-number-ratchet-baseline.json', 'coercion debt baseline，gate 的可執行輸入'],
  ['config/finite-flow-ratchet-baseline.json', '同上'],
  [
    'api/_lib/storage-keyspace-registry.js',
    'check:storage-keyspace-registry 的手寫宣告表（#1119 A0）',
  ],
  ['src/lib/market.js', '一般 app code（filter 的本業，當金絲雀）'],
  // #935：check:parseable 擴到 tracked .js／.py；下面這些原本不在任何 filter 裡。
  [
    'eslint-rules/no-component-trycatch.js',
    'check:parseable 掃的 .js；eslint-rules/ 原本沒被任何 filter 命中',
  ],
  ['index.js', 'check:parseable 掃的根目錄 .js'],
  ['some-new-dir/tool.py', 'check:parseable 掃的 .py；新目錄也要命中，不靠列舉'],
]

describe('CI path filter 必須命中每一支 gate 的輸入', () => {
  const patterns = dashboardPatterns()
  const isMatch = picomatch(patterns, { dot: true })

  it.each(GATE_INPUTS)('%s 有 filter 命中（%s）', (file) => {
    expect(
      isMatch(file),
      `${file} 不被 dashboard filter 的任何 pattern 命中。\n` +
        `只改這個檔案的 PR 會 SKIP 掉 verify:local:static——綠燈是空的。\n` +
        `目前 pattern：\n  ${patterns.join('\n  ')}`
    ).toBe(true)
  })

  it('filter 不是「什麼都中」——否則這支測試沒有鑑別力', () => {
    // 有東西不被命中，才證明上面那些 pass 是真的比對出來的。
    expect(isMatch('agent-bridge-standalone/data/tasks.json')).toBe(false)
  })
})

// 2026-09-30 · Codex PR #1217 R2。瀏覽器 gate（a11y e2e、HPI consumers e2e）只在
// `app-changed || a11y-e2e` 時跑；下面這些檔案被它們讀，卻不在 app-changed 裡——只改它們
// 的 PR 要靠 a11y-e2e 觸發，否則 Chromium 不裝、step 不跑，綠燈是空的。
// `playwright.config.mjs` 就是 R2 找到的洞：它定義 testDir、chromium project 與 retries，
// 單獨改它原本兩個瀏覽器 gate 都不會跑。
const BROWSER_GATE_INPUTS = [
  ['tests/e2e/a11yLiveBrowser.spec.mjs', 'a11y e2e 本體'],
  ['tests/e2e/hpiConsumersEndToEnd.spec.mjs', 'HPI consumers e2e 本體（#1203）'],
  [
    'tests/e2e/chipsVerdictTrack.spec.mjs',
    'chips verdict geometry／request boundary consumer wiring（#1318／#1374）',
  ],
  ['tests/e2e/portfolioBackupReadings.spec.mjs', 'history／notes 備份 readings e2e 本體（#1370）'],
  ['tests/e2e/bug-repros/mdd-cash-flow-unadjusted/storage.json', 'HPI e2e 的 storage 種子'],
  [
    'tests/e2e/bug-repros/mdd-cash-flow-unadjusted/api/holdings-price-index.json',
    'HPI e2e 的 unavailable 回應',
  ],
  ['tests/fixtures/dailyReports.js', 'HPI e2e 的日報 fixture'],
  ['tests/e2e-evidence-witness/evidence.spec.mjs', 'evidence-output 瀏覽器見證的 spec（#18）'],
  ['tests/e2e-evidence-witness/playwright.config.mjs', '同上的 config（#18）'],
  ['tests/e2e/support/evidenceOutput.mjs', '見證驅動的 guard 本體（#18）'],
  ['tests/e2e/support/qaHelpers.mjs', '見證驅動的 helper（#18）'],
  ['tests/e2e/uxSimulation.spec.mjs', '改走同一個 guard 的 UX writer（#18 D3）'],
  ['tests/e2e/support/heroPosterEvidence.mjs', '見證執行的 hero 證據步驟（#18 R13）'],
  ['tests/e2e/support/evidenceConsumers.mjs', '同上用到的比對後拍照 helper（#18 R13）'],
  [
    'tests/e2e/support/screenshotChokepoint.mjs',
    '每個 Playwright 設定檔先載入的 screenshot chokepoint（#18 R20）',
  ],
  ['scripts/e2e-evidence-witness.mjs', '見證的父程序 runner（#18）'],
  ['playwright.config.mjs', 'testDir／chromium project／retries（Codex #1217 R2）'],
]

// Server 與 browser gates 共用條件；#1126 的 Chromium 安裝還必須涵蓋 tests-only。
const BROWSER_STEPS = [
  'Start local dev server',
  'a11y e2e (browser accessibility tree)',
  'HPI consumers e2e (hook to three surfaces)',
  'e2e evidence output witness (screenshots stay out of tracked trees)',
]
const BROWSER_IF =
  "steps.npm-ci.outputs.reuse != 'true' && (needs.detect-paths.outputs.app-changed == 'true' || needs.detect-paths.outputs.a11y-e2e == 'true')"

describe('瀏覽器 gate 的輸入必須觸發瀏覽器 step', () => {
  const isBrowser = picomatch([...filterPatterns('a11y-e2e'), ...filterPatterns('app-changed')], {
    dot: true,
  })

  it.each(BROWSER_GATE_INPUTS)('%s 會讓瀏覽器 step 跑（%s）', (file) => {
    expect(
      isBrowser(file),
      `${file} 不被 a11y-e2e 或 app-changed 命中；只改它的 PR 不會裝 Chromium、不會跑瀏覽器 gate。`
    ).toBe(true)
  })

  it('docs-only 不會觸發——否則上面那些 pass 沒有鑑別力', () => {
    expect(isBrowser('docs/decisions/index.md')).toBe(false)
  })

  it('#1126 Vitest Chromium witness edits trigger tests and browser installation', () => {
    const file = 'tests/scripts/check-no-test-fixtures-in-build.test.mjs'
    expect(picomatch(filterPatterns('tests-changed'), { dot: true })(file)).toBe(true)
    const doc = YAML.parse(readFileSync(CI, 'utf8'))
    for (const seg of ['verify-tests', 'verify-browser']) {
      const install = doc.jobs[seg].steps.find((step) => step.id === 'playwright-install')
      expect(install, `${CI}: ${seg} 找不到 playwright-install`).toBeTruthy()
      expect(install.if).toBe(
        "steps.npm-ci.outputs.reuse != 'true' && (needs.detect-paths.outputs.app-changed == 'true' || needs.detect-paths.outputs.tests-changed == 'true' || needs.detect-paths.outputs.a11y-e2e == 'true')"
      )
    }
  })

  it.each(BROWSER_STEPS)('「%s」的 if 與其他瀏覽器 step 相同', (name) => {
    const doc = YAML.parse(readFileSync(CI, 'utf8'))
    const step = (doc?.jobs?.['verify-browser']?.steps ?? []).find((s) => s?.name === name)
    expect(step, `${CI}: verify-browser 找不到 step「${name}」`).toBeTruthy()
    expect(step.if).toBe(BROWSER_IF)
  })
})

describe('A1 runtime wrapper CI routing', () => {
  it.each([
    'config/test-output-isolation-policy.tsv',
    'scripts/check-test-output-isolation.mjs',
    'scripts/lib/signal-forwarding-controller.mjs',
    'tests/scripts/check-test-output-isolation.test.mjs',
  ])('%s triggers the tests step', (file) => {
    const app = picomatch(filterPatterns('app-changed'), { dot: true })
    const tests = picomatch(filterPatterns('tests-changed'), { dot: true })
    expect(app(file) || tests(file)).toBe(true)
  })
})
