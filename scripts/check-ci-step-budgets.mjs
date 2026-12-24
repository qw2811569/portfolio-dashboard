#!/usr/bin/env node
// @ts-check
//
// verify-local 的時間預算與步驟契約（docs/decisions/2026-10-04-ci-step-budgets.md）。
//
// ## 為什麼
//
// verify-local 原本只有一個 job 上限：2026-07-29 #902 從 30 調到 50，註解寫「backstop, not a budget……
// revisit」。2026-10-04 兩次撞線（run 37175991563、37178653738）——每一步都成功，加總超過 50 分被系統取消；
// 綠 run 已用掉 88–92%。同一個上限第二次被穿過（鐵律 16），所以改成每一步有自己的原生 timeout，
// job 上限由步驟預算推導。這支 gate 守住那個推導不會漂：
//
//   1. 每一步有 id，`timeout-minutes` 只能是 `${{ fromJSON(env.BUDGET_<ID>_MIN) }}`，預算表在 job env，
//      值是 1–360 的整數字串；沒有步驟用到的預算、步驟或 workflow 層重新定義 BUDGET_*，都紅。
//   2. job `timeout-minutes` 必須**等於**步驟預算總和＋reserve——只調高 job 上限、不交代是哪一步變胖，紅；
//      加了步驟或調了某步預算卻沒調 job 上限，也紅。
//   3. job 與步驟都不准有 `continue-on-error`：它會把原生 timeout 轉成綠，直接抵銷預算。
//   4. 步驟順序、id、name、if 與整步內容（不含 timeout）必須等於 config/ci-verify-local-steps.json 的宣告。
//      內容一改 sha256 就不符，必須在 PR 裡明著改宣告——這是審查點，不提供自動更新。
//   5. 每一步的 if 必須是最後一步判得懂的形狀（scripts/lib/ci-verify-local-steps.mjs 的 parseCondition）。
//   6. shell 政策**寫在這裡、不寫在步驟宣告**（Codex R6 F2／F3：`|| true` 或 `>> "$GITHUB_ENV"` 跟著宣告的
//      sha 一起改，第 4 條就全綠）。**每一個 `||` 都算一處 fallback**（引號內不算），背景化（`&`）同樣算；
//      只有 SHELL_EXCEPTIONS 列的步驟與次數放行。`set +e`、shell 函式定義、trap／source／.／eval 一律不准；
//      任何步驟不准碰 GITHUB_ENV（它能在執行期改 BUDGET_*，繞過單一預算來源）。
//      曾經想放行「證得出會以非零結束」的 fallback（`|| exit 1`、`|| { …; exit 1; }`），那張白名單在 R8 F6、
//      R10 F9、R12 F10、R14 F11、R16 F13／F14 一路被不同 shell 寫法穿過，而必跑步驟根本沒用到它——
//      依鐵律 16 換模型：拿掉「證得出」，全部算。真的需要時把那一步列進 SHELL_EXCEPTIONS，在 PR 裡審。
//      斷詞沿用 scripts/check-workflow-readme-matches-ci.mjs 的 tokenizeShell／shellRisks；函式與 trap 的判斷
//      在 shellSkeleton（一個引號／跳脫／註解／詞邊界狀態機）上做。
//
// 驗不到的：GitHub 實際會不會照 timeout 殺掉程序、steps context 的 outcome 長什麼樣——那是隔離 fixture
// 與真 CI run 的證據（decision 的 GO 收據），不是這支 static gate 能證的。
import { readFileSync } from 'node:fs'
import process from 'node:process'
import YAML from 'yaml'
import { shellRisks, tokenizeShell } from './check-workflow-readme-matches-ci.mjs'
import {
  REQUIRED_SEGMENT_STEPS,
  SHARED_STEP_IDS,
  VERIFY_GATE_JOB,
  VERIFY_SEGMENT_JOBS,
  budgetKey,
  manifestJobs,
  parseCondition,
  readManifest,
  resolveBudgetLane,
  stepShape,
  stepsForJob,
  timeoutExpression,
} from './lib/ci-verify-local-steps.mjs'

const LABEL = '[check-ci-step-budgets]'
const WORKFLOW = '.github/workflows/ci.yml'
const MAX_MINUTES = 360
const READY_CONDITION =
  "github.event_name != 'pull_request' && !inputs.source_run || github.event_name == 'pull_request' && github.event.action == 'labeled' && github.event.label.name == 'ci:merge-ready'"
const EXPECTED_GATE_NEEDS = Object.freeze(['detect-paths', ...VERIFY_SEGMENT_JOBS].sort())
const EXPECTED_GATE_IF = `\${{ !cancelled() && (${READY_CONDITION}) }}`
const EXPECTED_GATE_NAME = `\${{ (${READY_CONDITION}) && 'verify-local' || 'verify-local-deferred' }}`
const EXPECTED_GATE_STEP_SHA256 = 'cbec7080c4becdcc4a7c6bf6689f37efbc57b62cfaa89bb03509f947ecc07429'
const normalizeExpr = (/** @type {unknown} */ v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/gu, ' ')

/**
 * 把 run 文字裡的引號內容與註解換掉，留下 shell 結構（R14 F12：先剝單引號、再剝雙引號是兩個獨立狀態，
 * 雙引號 log 裡的 `it's` 會讓單引號 regex 一路吃到下一個 `'`，連中間真正的函式定義一起剝掉）。
 * 一個狀態機：單引號到下一個 `'`；雙引號到下一個未跳脫的 `"`；引號外的 `\x` 跳過下一字元；
 * 引號外、字首的 `#` 到行尾是註解。引號沒收尾、或出現 heredoc（`<<`）→ 回 null（判斷不了，呼叫端 fail closed）。
 * @param {string} text
 * @returns {string | null}
 */
export function shellSkeleton(text) {
  let out = ''
  let i = 0
  // R16 F13：`#` 是不是註解要看「這裡是不是一個詞的開頭」，不能看原始文字前一個字元——
  // `report\ #1` 的空白被跳脫、# 在詞中間；`true;# f() {…}` 的 `;` 後面就是新詞，# 是註解。
  let atWordStart = true
  while (i < text.length) {
    const c = text[i]
    if (c === '\\') {
      // `\<換行>` 是續行：bash 整個拿掉、前後接成同一個詞（R18：補兩個空白會把 `tr\<換行>ap` 拆成兩個詞）
      if (text[i + 1] !== '\n') {
        atWordStart = false
        out += '  '
      }
      i += 2
      continue
    }
    if (c === "'") {
      const end = text.indexOf("'", i + 1)
      if (end < 0) return null
      out += "''"
      i = end + 1
      atWordStart = false
      continue
    }
    if (c === '"') {
      let j = i + 1
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1
      if (j >= text.length) return null
      out += '""'
      i = j + 1
      atWordStart = false
      continue
    }
    if (c === '#' && atWordStart) {
      const nl = text.indexOf('\n', i)
      i = nl < 0 ? text.length : nl
      continue
    }
    if (c === '<' && text[i + 1] === '<') return null
    out += c
    i++
    atWordStart = /[\s;&|()<>]/u.test(c)
  }
  return out
}

/** 這些詞之後接的是一個新命令 */
const COMMAND_INTRODUCERS = new Set([
  'then',
  'do',
  'else',
  'elif',
  'if',
  'while',
  'until',
  '!',
  'time',
])
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u
const REDIRECTION = /^[0-9]*(?:[<>]|&>)/u

/**
 * 每個命令位置上的命令名稱（R18 F16／F17：用 tokenizeShell 的結構，不比對文字）。命令位置＝開頭、運算子
 * （`;` 換行 `&&` `||` `|` `&`）或 open 之後、`then`／`do`／`if`／`!` 等之後。在命令位置先跳過 `NAME=value` 與
 * 獨立的重導向詞，剩下的第一個詞是命令名稱；黏在名稱後的重導向（`trap>/dev/null`）切掉。tokenizeShell 已把
 * 引號拿掉（`'trap'` → trap）、續行接起來（`tr\<換行>ap` → trap）。`!` 本身另記成 negation。
 * @param {unknown} runText
 * @returns {{ commands: string[], negations: number }}
 */
export function commandPositions(runText) {
  const toks = tokenizeShell(String(runText ?? ''))
  const commands = []
  let negations = 0
  let atStart = true
  for (const t of toks) {
    if (t.kind === 'op' || t.kind === 'open') {
      atStart = true
      continue
    }
    if (t.kind === 'close') {
      atStart = false
      continue
    }
    if (!atStart) continue
    if (t.text === '!') {
      negations++
      continue
    }
    if (ASSIGNMENT.test(t.text) || REDIRECTION.test(t.text)) continue
    const name = t.text.split(/[<>]/u)[0]
    commands.push(name)
    atStart = COMMAND_INTRODUCERS.has(name)
  }
  return { commands, negations }
}

/** 必跑步驟不准執行的命令：能從群組外改掉最終結束碼、或帶進看不到的定義（R16 F15） */
const STATE_COMMANDS = new Set(['trap', 'source', '.', 'eval'])

/**
 * run 文字裡 `||` 的處數（引號內、`$( )` 內的不算——tokenizeShell 把它們當成一個詞）。
 * 不判斷哪種 fallback「安全」：每一處都算（見檔頭第 6 條為什麼）。
 * @param {unknown} runText
 */
export function orFallbacks(runText) {
  return tokenizeShell(String(runText ?? '')).filter((t) => t.kind === 'op' && t.text === '||')
    .length
}

/**
 * 審過的 shell 例外（步驟 id → 允許的次數）。改這張表要改 gate 本身，不能靠同一支 PR 改步驟宣告解除。
 * 2026-10-05（#35）：dev server 改由 scripts/ci-dev-server.mjs 起停（背景化在 Node 的 detached spawn 裡，
 * 不在 shell；stop 不再 `kill … || true`），兩筆例外都歸零，表空了。要再加例外，在 PR 裡審。
 */
export const SHELL_EXCEPTIONS = Object.freeze({})

/**
 * Check one segment job's budgets, shell policy, and declared step order/content.
 * @param {any} workflow
 * @param {string} jobName
 * @param {import('./lib/ci-verify-local-steps.mjs').Manifest} manifest
 * @param {string[]} problems
 * @returns {{ steps: number, sum: number, cap: unknown }}
 */
function checkSegmentJob(workflow, jobName, manifest, problems) {
  const job = workflow?.jobs?.[jobName]
  if (!job) {
    problems.push(`${WORKFLOW}: 找不到 job ${jobName}`)
    return { steps: 0, sum: 0, cap: null }
  }
  const tag = `[${jobName}]`
  if (Object.hasOwn(job, 'continue-on-error'))
    problems.push(`${tag} 有 job 層 continue-on-error——它會把原生 timeout 變成綠`)
  if (Object.hasOwn(job, 'name'))
    problems.push(`${tag} 不准宣告 name:——收尾腳本用 GITHUB_JOB 對齊 jobs API 的 job name`)
  const needs = [job.needs ?? []].flat()
  if (JSON.stringify(needs) !== JSON.stringify(['detect-paths']))
    problems.push(`${tag} 的 needs 必須恰為 ["detect-paths"]，實際是 ${JSON.stringify(needs)}`)
  if (normalizeExpr(job.if) !== normalizeExpr(EXPECTED_GATE_IF))
    problems.push(
      `${tag} 的 if 必須是 ${EXPECTED_GATE_IF}（不准加路徑條件），實際是 ${JSON.stringify(job.if)}`
    )
  if (/needs\.detect-paths\.outputs/u.test(String(job.if ?? '')))
    problems.push(`${tag} 的 if 不准包含路徑條件 needs.detect-paths.outputs`)

  const env = job.env ?? {}
  const steps = Array.isArray(job.steps) ? job.steps : []
  /** @type {Set<string>} */
  const used = new Set()
  let sum = 0
  steps.forEach((step, index) => {
    const where = `${tag} 步驟 ${index + 1}「${step?.name ?? '(無名)'}」`
    const id = step?.id
    if (typeof id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(id)) {
      problems.push(`${where} 沒有 id 或 id 不是小寫 kebab-case`)
      return
    }
    if (Object.hasOwn(step, 'continue-on-error'))
      problems.push(`${where} 有 continue-on-error——它會把原生 timeout 變成綠`)
    for (const key of Object.keys(step.env ?? {}))
      if (key.startsWith('BUDGET_')) problems.push(`${where} 在步驟 env 重新定義 ${key}`)
    if (typeof step.run === 'string') {
      const risks = shellRisks(step.run)
      const allowed = SHELL_EXCEPTIONS[/** @type {keyof typeof SHELL_EXCEPTIONS} */ (id)] ?? {
        fallback: 0,
        background: 0,
      }
      const fallbacks = orFallbacks(step.run)
      if (fallbacks > allowed.fallback)
        problems.push(
          `${where} 有 ${fallbacks} 處 \`||\`（允許 ${allowed.fallback}）——必跑步驟的失敗不准接 fallback，例外要列進 SHELL_EXCEPTIONS`
        )
      if (risks.background > allowed.background)
        problems.push(
          `${where} 有 ${risks.background} 處 \`&\` 背景化（允許 ${allowed.background}）——這一步不等結果就結束`
        )
      if (risks.errexitOff > 0)
        problems.push(`${where} 用 \`set +e\` 關掉 errexit——中間的失敗不會讓這一步紅`)
      // R12 F10 延伸：被呼叫的函式名稱可以藏一個 `exit 0`，群組判準看不到；必跑步驟不准定義函式
      // 引號內是資料不是 shell（`node -e '…function walk(s) {…'` 是 JS）；用同一個狀態機剝（R14 F12）
      const skeleton = shellSkeleton(step.run)
      if (skeleton === null)
        problems.push(`${where} 的引號沒收尾或用了 heredoc——判斷不了有沒有定義 shell 函式`)
      else if (
        /(^|[\s;&|(){}])function\s+[A-Za-z_][\w-]*|(^|[\s;&|(){}])[A-Za-z_][\w-]*\s*\(\s*\)/mu.test(
          skeleton
        )
      )
        problems.push(`${where} 定義 shell 函式——呼叫處看不出它會不會提早以 0 離開`)
      // R16 F15／R18 F16：trap／source／.／eval 一律不准——在**命令位置**判斷（重導向黏在後面、續行拆字、
      // 引號包名稱都認得出；`printf trap` 的 trap 是參數、不算）。R18 F17：`! guard` 把失敗反轉成 0，命令位置的 `!` 一律不准。
      const { commands, negations } = commandPositions(step.run)
      const state = commands.filter((name) => STATE_COMMANDS.has(name))
      if (state.length)
        problems.push(
          `${where} 執行 ${[...new Set(state)].join('／')}——它們能從群組外改掉失敗傳播或帶進看不到的定義`
        )
      if (negations) problems.push(`${where} 有 ${negations} 處命令位置的 \`!\`——它把失敗反轉成 0`)
      if (/GITHUB_ENV/u.test(step.run))
        problems.push(`${where} 寫 GITHUB_ENV——它能在執行期改 BUDGET_*，繞過單一預算來源`)
    }
    const key = budgetKey(id)
    if (step['timeout-minutes'] !== timeoutExpression(id))
      problems.push(
        `${where} 的 timeout-minutes 必須是 \`${timeoutExpression(id)}\`，實際是 ${JSON.stringify(step['timeout-minutes'])}`
      )
    const raw = env[key]
    if (typeof raw !== 'string' || !/^[1-9][0-9]*$/.test(raw) || Number(raw) > MAX_MINUTES) {
      problems.push(
        `${where} 的預算 ${key} 必須是 1–${MAX_MINUTES} 的整數字串，實際是 ${JSON.stringify(raw)}`
      )
      return
    }
    if (used.has(key)) problems.push(`${where} 與另一步共用 ${key}——每步一個預算`)
    used.add(key)
    sum += Number(raw)
  })
  for (const key of Object.keys(env))
    if (key.startsWith('BUDGET_') && !used.has(key))
      problems.push(`${tag} job env 的 ${key} 沒有步驟使用`)

  // Codex R8 F8：預算是按步驟名稱對到 API 的，同名就會綁錯、被蓋掉的那一步連「缺步驟」都查不到
  const names = steps.map((step) => step?.name)
  for (const name of new Set(names.filter((n, i) => names.indexOf(n) !== i)))
    problems.push(`${tag} 步驟名稱「${name}」出現不只一次——使用率按名稱對到 API，同名會綁錯預算`)

  const cap = job['timeout-minutes']
  const expected = sum + manifest.reserveMinutes
  if (typeof cap === 'number' && cap > MAX_MINUTES)
    problems.push(`${jobName} 的 timeout-minutes 超過 GitHub 的 ${MAX_MINUTES} 分鐘上限`)
  if (cap !== expected)
    problems.push(
      `${jobName} 的 timeout-minutes 是 ${JSON.stringify(cap)}，必須等於步驟預算總和 ${sum} ＋ reserve ${manifest.reserveMinutes} ＝ ${expected}` +
        '（只調高 job 上限不算修好：找出是哪一步變胖、調那一步的預算）'
    )

  const declared = stepsForJob(manifest, jobName)
  if (steps.length !== declared.length)
    problems.push(
      `${jobName} 有 ${steps.length} 步，config/ci-verify-local-steps.json 宣告 ${declared.length} 步`
    )
  declared.forEach((want, index) => {
    const step = steps[index]
    if (!step) return
    const where = `${tag} 第 ${index + 1} 步`
    if (step.id !== want.id)
      problems.push(
        `${where} 是 ${JSON.stringify(step.id)}，宣告是 ${JSON.stringify(want.id)}（順序或 id 變了）`
      )
    if (step.name !== want.name)
      problems.push(
        `${where}（${want.id}）的 name 是 ${JSON.stringify(step.name)}，宣告是 ${JSON.stringify(want.name)}`
      )
    const condition = step.if === undefined ? null : step.if
    if (condition !== want.if)
      problems.push(
        `${where}（${want.id}）的 if 是 ${JSON.stringify(condition)}，宣告是 ${JSON.stringify(want.if)}`
      )
    try {
      parseCondition(condition)
    } catch (error) {
      problems.push(`${where}（${want.id}）：${/** @type {Error} */ (error).message}`)
    }
    const shape = stepShape(step)
    if (shape !== want.sha256)
      problems.push(
        `${where}（${want.id}）的內容與宣告不同（sha256 ${shape}）。審過改動後，把 config/ci-verify-local-steps.json 這一步的 sha256 改成它`
      )
  })
  return { steps: steps.length, sum, cap }
}

/**
 * Validate the verify-local gate job: no path filters, !cancelled(), deferred name, single
 * unconditional jq step checking all four needs are exact and success.
 * @param {any} workflow
 * @param {string[]} problems
 */
function checkVerifyGate(workflow, problems) {
  const gate = workflow?.jobs?.[VERIFY_GATE_JOB]
  if (!gate) {
    problems.push(`${WORKFLOW}: 找不到 job ${VERIFY_GATE_JOB}`)
    return
  }
  const tag = `[${VERIFY_GATE_JOB}]`
  if (Object.hasOwn(gate, 'continue-on-error'))
    problems.push(`${tag} 有 job 層 continue-on-error——它會把紅燈變成綠`)
  const needs = [gate.needs ?? []].flat().sort()
  if (JSON.stringify(needs) !== JSON.stringify(EXPECTED_GATE_NEEDS))
    problems.push(
      `${tag} 的 needs 必須恰為 ${JSON.stringify(EXPECTED_GATE_NEEDS)}，實際是 ${JSON.stringify(needs)}`
    )
  if (normalizeExpr(gate.if) !== normalizeExpr(EXPECTED_GATE_IF))
    problems.push(`${tag} 的 if 必須是 ${EXPECTED_GATE_IF}，實際是 ${JSON.stringify(gate.if)}`)
  if (/needs\.detect-paths\.outputs/u.test(String(gate.if ?? '')))
    problems.push(`${tag} 的 if 不准包含路徑條件 needs.detect-paths.outputs`)
  if (normalizeExpr(gate.name) !== normalizeExpr(EXPECTED_GATE_NAME))
    problems.push(
      `${tag} 的 name 必須是 ${EXPECTED_GATE_NAME}，實際是 ${JSON.stringify(gate.name)}`
    )
  const steps = Array.isArray(gate.steps) ? gate.steps : []
  if (steps.length !== 1) {
    problems.push(`${tag} 必須恰有 1 步（總開關），實際有 ${steps.length} 步`)
    return
  }
  const step = steps[0]
  if (step?.if !== undefined) problems.push(`${tag} 總開關步驟不准加 if:`)
  if (Object.hasOwn(step ?? {}, 'continue-on-error'))
    problems.push(`${tag} 總開關步驟不准有 continue-on-error`)
  if (step?.env?.NEEDS !== '${{ toJSON(needs) }}')
    problems.push(`${tag} 總開關步驟的 env.NEEDS 必須是 \${{ toJSON(needs) }}`)
  const run = String(step?.run ?? '')
  if (
    !run.includes('jq -en') ||
    !run.includes('keys == ["detect-paths", "verify-browser", "verify-static", "verify-tests"]') ||
    !run.includes('all(.[]; .result == "success")')
  )
    problems.push(`${tag} 總開關步驟必須用 jq -en 確認四個 needs 都在且全為 success`)
  const gateShape = stepShape(step)
  if (gateShape !== EXPECTED_GATE_STEP_SHA256)
    problems.push(
      `${tag} 總開關步驟內容與釘死的 sha256 不符（實際 ${gateShape}，預期 ${EXPECTED_GATE_STEP_SHA256}）`
    )
}

/**
 * @param {string} yamlText
 * @param {import('./lib/ci-verify-local-steps.mjs').Manifest} manifest
 * @returns {{ problems: string[], jobs: Record<string, { steps: number, sum: number, cap: unknown }>, summary: { steps: number, jobs: Record<string, { steps: number, sum: number, cap: unknown }> } }}
 */
function checkResolvedStepBudgets(yamlText, manifest) {
  /** @type {string[]} */
  const problems = []
  const workflow = YAML.parse(yamlText)
  for (const key of Object.keys(workflow?.env ?? {}))
    if (key.startsWith('BUDGET_'))
      problems.push(`workflow 層的 env 不准定義 ${key}（預算只在各分段 job 的 env）`)

  /** @type {Record<string, { steps: number, sum: number, cap: unknown }>} */
  const jobs = {}
  const segments = manifestJobs(manifest)
  for (const jobName of segments)
    jobs[jobName] = checkSegmentJob(workflow, jobName, manifest, problems)

  // Cross-segment invariants against both manifest and actual workflow steps.
  const actualWhere = new Map()
  for (const jobName of segments) {
    for (const step of Array.isArray(workflow?.jobs?.[jobName]?.steps)
      ? workflow.jobs[jobName].steps
      : []) {
      if (typeof step?.id !== 'string') continue
      const list = actualWhere.get(step.id) ?? []
      list.push(jobName)
      actualWhere.set(step.id, list)
    }
  }
  for (const step of manifest.steps) {
    const hits = actualWhere.get(step.id) ?? []
    if (hits.length === 0) problems.push(`步驟 ${step.id} 沒有出現在任何分段 job`)
    if (hits.length > 1 && !SHARED_STEP_IDS.has(step.id))
      problems.push(`步驟 ${step.id} 不在共用白名單，卻重複出現在 ${hits.join(', ')}`)
    if (new Set(hits).size !== hits.length)
      problems.push(`步驟 ${step.id} 在同一個 job 出現不只一次：${hits.join(', ')}`)
  }
  for (const requiredId of REQUIRED_SEGMENT_STEPS) {
    const hits = actualWhere.get(requiredId) ?? []
    for (const seg of VERIFY_SEGMENT_JOBS) {
      if (!hits.includes(seg))
        problems.push(`共用步驟 ${requiredId} 缺少於 ${seg}（tscheck-new 等共用步驟三段都要有）`)
    }
  }

  checkVerifyGate(workflow, problems)
  return { problems, jobs, summary: { steps: manifest.steps.length, jobs } }
}

/** Run every existing budget/shell/step guard on both lanes, independently.
 * @param {string} yamlText
 * @param {import('./lib/ci-verify-local-steps.mjs').Manifest} manifest
 */
export function checkStepBudgets(yamlText, manifest) {
  try {
    const workflow = YAML.parse(yamlText)
    const results = [false, true].map((hosted) =>
      checkResolvedStepBudgets(YAML.stringify(resolveBudgetLane(workflow, hosted)), manifest)
    )
    return {
      problems: [...new Set(results.flatMap((result) => result.problems))],
      jobs: results[0].jobs,
      hostedJobs: results[1].jobs,
      summary: results[0].summary,
      hostedSummary: results[1].summary,
    }
  } catch (error) {
    return {
      problems: [String(error.message)],
      jobs: {},
      hostedJobs: {},
      summary: { steps: 0, jobs: {} },
      hostedSummary: { steps: 0, jobs: {} },
    }
  }
}

function main() {
  const { problems, jobs, hostedJobs } = checkStepBudgets(
    readFileSync(WORKFLOW, 'utf8'),
    readManifest()
  )
  if (problems.length) {
    for (const problem of problems) console.error(`${LABEL} ${problem}`)
    console.error(`${LABEL} FAILED (${problems.length})`)
    process.exit(1)
  }
  const formatLane = (
    /** @type {Record<string, { steps: number, sum: number, cap: unknown }>} */ lane
  ) =>
    Object.entries(lane)
      .map(([name, s]) => `${name} ${s.steps}步/${s.sum}+3=${s.cap}分`)
      .join(' · ')
  console.log(
    `${LABEL} OK · ${formatLane(jobs)} · verify-local gate OK · 與 config/ci-verify-local-steps.json 一致`
  )
  console.log(`${LABEL} hosted · ${formatLane(hostedJobs)}`)
}

if (process.argv[1] && process.argv[1].endsWith('check-ci-step-budgets.mjs')) main()
