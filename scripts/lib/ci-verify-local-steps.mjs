// @ts-check
// verify-local 的步驟契約（docs/decisions/2026-10-04-ci-step-budgets.md）：
// config/ci-verify-local-steps.json 宣告每一步的 id、name、if 與整步內容的 sha256，
// scripts/check-ci-step-budgets.mjs（static）核對 ci.yml 與它一致，
// scripts/ci-verify-local-final.mjs（CI 最後一步）用同一份 if 判定哪些步驟該跑。
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { REUSE_CONDITION } from '../ci-reuse-pr-verification.mjs'

export const MANIFEST_PATH = 'config/ci-verify-local-steps.json'
export const VERIFY_GATE_JOB = 'verify-local'
export const VERIFY_SEGMENT_JOBS = Object.freeze([
  'verify-static',
  'verify-tests',
  'verify-browser',
])
export const SHARED_STEP_IDS = Object.freeze(
  new Set([
    'detect-guard',
    'checkout',
    'setup-node',
    'runner-profile',
    'npm-ci',
    'tscheck-new',
    'playwright-install',
    'final-guard',
  ])
)
export const REQUIRED_SEGMENT_STEPS = Object.freeze([
  'detect-guard',
  'checkout',
  'setup-node',
  'runner-profile',
  'npm-ci',
  'tscheck-new',
  'final-guard',
])

/** verify-local 用到的 detect-paths filter，與 ci.yml 的 DETECT_* env 一一對應 */
export const FILTERS = Object.freeze({
  dashboard: 'DETECT_DASHBOARD',
  'app-changed': 'DETECT_APP_CHANGED',
  'tests-changed': 'DETECT_TESTS_CHANGED',
  'a11y-e2e': 'DETECT_A11Y_E2E',
  'backlog-tracker': 'DETECT_BACKLOG_TRACKER',
})

/** 步驟 id → 預算 env 名稱：`dev-server-start` → `BUDGET_DEV_SERVER_START_MIN` */
export const budgetKey = (/** @type {string} */ id) =>
  `BUDGET_${id.toUpperCase().replace(/-/g, '_')}_MIN`

/** 步驟唯一允許的 timeout 寫法 */
export const timeoutExpression = (/** @type {string} */ id) =>
  `\${{ fromJSON(env.${budgetKey(id)}) }}`

/** Resolve one literal or the exact opt-in expression; never execute workflow code.
 * @param {any} raw
 * @param {boolean} hosted
 * @param {boolean} quoted
 */
export function resolveBudgetValue(raw, hosted, quoted) {
  if (typeof raw !== 'string' || !raw.includes('${{')) return raw
  const pattern = quoted
    ? /^\$\{\{ vars\.CI_HOSTED_AVAILABLE == 'true' && '([1-9][0-9]*)' \|\| '([1-9][0-9]*)' \}\}$/u
    : /^\$\{\{ vars\.CI_HOSTED_AVAILABLE == 'true' && ([1-9][0-9]*) \|\| ([1-9][0-9]*) \}\}$/u
  const match = pattern.exec(raw)
  if (!match) throw new Error(`unsupported hosted budget expression: ${raw}`)
  return quoted ? match[hosted ? 1 : 2] : Number(match[hosted ? 1 : 2])
}

/** Resolve only PD-22's exact opt-in budget shape, without executing expressions.
 * When jobName is omitted, resolves every segment job and the gate job present in the workflow.
 * @param {any} workflow
 * @param {boolean} hosted
 * @param {string} [jobName]
 */
export function resolveBudgetLane(workflow, hosted, jobName = undefined) {
  const resolved = structuredClone(workflow)
  const targets = jobName ? [jobName] : [...VERIFY_SEGMENT_JOBS, VERIFY_GATE_JOB]
  for (const name of targets) {
    const job = resolved?.jobs?.[name]
    if (!job) continue
    job['timeout-minutes'] = resolveBudgetValue(job['timeout-minutes'], hosted, false)
    for (const key of Object.keys(job.env ?? {}))
      if (key.startsWith('BUDGET_')) job.env[key] = resolveBudgetValue(job.env[key], hosted, true)
  }
  return resolved
}

const OUTPUT = /^needs\.detect-paths\.outputs\.([a-z0-9-]+) == 'true'$/

/**
 * 把步驟的 `if` 解析成「什麼時候該跑」。只認得四種形狀，其他一律丟錯（fail closed）：
 * 沒有 if（null）／`always()`／`needs.detect-paths.outputs.X == 'true'` 以 ` || ` 串接（可整段加括號）／
 * 前面再加 `always() && `。PD-32 另允許固定的 npm-ci reuse output 前綴，
 * 呼叫者必須先驗明 main push 與獨立證明步驟，才可傳入 reused=true。
 * @param {string | null} condition
 * @returns {{ always: boolean, anyOf: string[] | null, unlessReused?: boolean }} anyOf 為 null＝不看 filter、一定該跑
 */
export function parseCondition(condition) {
  if (condition === null) return { always: false, anyOf: null }
  if (typeof condition !== 'string') throw new Error(`if 不是字串：${JSON.stringify(condition)}`)
  let rest = condition.trim()
  if (rest === 'always()') return { always: true, anyOf: null }
  let always = false
  if (rest.startsWith('always() && ')) {
    always = true
    rest = rest.slice('always() && '.length)
  }
  let unlessReused = false
  if (rest.startsWith(REUSE_CONDITION)) {
    unlessReused = true
    rest = rest.slice(REUSE_CONDITION.length)
  }
  if (rest.startsWith('(') && rest.endsWith(')')) rest = rest.slice(1, -1)
  const anyOf = rest.split(' || ').map((part) => {
    const match = OUTPUT.exec(part)
    if (!match || !Object.hasOwn(FILTERS, match[1]))
      throw new Error(
        `認不得的 if 形狀「${condition}」（只接受 detect-paths filter == 'true' 以 || 串接）`
      )
    return match[1]
  })
  if (new Set(anyOf).size !== anyOf.length)
    throw new Error(`if 重複同一個 filter：「${condition}」`)
  return { always, anyOf, ...(unlessReused ? { unlessReused } : {}) }
}

/**
 * @param {{ anyOf: string[] | null, unlessReused?: boolean }} parsed
 * @param {Record<string, boolean>} filters
 */
export const shouldRun = (parsed, filters, reused = false) =>
  !(parsed.unlessReused && reused) &&
  (parsed.anyOf === null || parsed.anyOf.some((name) => filters[name] === true))

/** 依 key 排序的 JSON（巢狀物件也排序），讓同一個步驟不論 key 順序都得到同一個 hash */
export function canonicalJson(/** @type {unknown} */ value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(/** @type {any} */ (value)[key])}`)
      .join(',')}}`
  return JSON.stringify(value)
}

/** 整步內容（不含 timeout-minutes，它由預算表單獨管）的 sha256 */
export function stepShape(/** @type {Record<string, unknown>} */ step) {
  const { 'timeout-minutes': _ignored, ...rest } = step
  return createHash('sha256').update(canonicalJson(rest)).digest('hex')
}

/**
 * @typedef {{ id: string, name: string, if: string | null, sha256: string, jobs?: string[] }} ManifestStep
 * @typedef {{ job: string, jobs?: string[], reserveMinutes: number, steps: ManifestStep[] }} Manifest
 */

/** @param {Manifest} manifest */
export const manifestJobs = (manifest) =>
  Array.isArray(manifest?.jobs) ? manifest.jobs : [manifest.job]

/**
 * 選出指定 job 的步驟清單（相容舊單 job 清單）。
 * @param {Manifest} manifest
 * @param {string} jobName
 * @returns {ManifestStep[]}
 */
export function stepsForJob(manifest, jobName) {
  if (Array.isArray(manifest?.jobs)) {
    if (!manifest.jobs.includes(jobName)) throw new Error(`manifest 沒有宣告 job「${jobName}」`)
    return manifest.steps.filter((step) => Array.isArray(step.jobs) && step.jobs.includes(jobName))
  }
  if (manifest?.job !== jobName)
    throw new Error(`manifest job 是「${manifest?.job}」，不是「${jobName}」`)
  return manifest.steps
}

/** @returns {Manifest} */
export function readManifest(path = MANIFEST_PATH) {
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  if (manifest?.job !== VERIFY_GATE_JOB) throw new Error(`${path}: job 必須是 ${VERIFY_GATE_JOB}`)
  if (!Number.isInteger(manifest.reserveMinutes) || manifest.reserveMinutes < 1)
    throw new Error(`${path}: reserveMinutes 必須是正整數`)
  if (!Array.isArray(manifest.steps) || manifest.steps.length === 0)
    throw new Error(`${path}: steps 是空的`)
  if (
    !Array.isArray(manifest.jobs) ||
    manifest.jobs.length !== VERIFY_SEGMENT_JOBS.length ||
    !VERIFY_SEGMENT_JOBS.every((name, i) => manifest.jobs[i] === name)
  )
    throw new Error(`${path}: jobs 必須恰為 ${JSON.stringify(VERIFY_SEGMENT_JOBS)}`)
  for (const key of /** @type {const} */ (['id', 'name'])) {
    const values = manifest.steps.map((/** @type {any} */ step) => step?.[key])
    const dup = values.find((v, i) => values.indexOf(v) !== i)
    if (dup !== undefined)
      throw new Error(`${path}: 步驟 ${key}「${dup}」重複（Codex R8 F8：按名稱綁預算，重複會綁錯）`)
  }
  for (const step of manifest.steps) {
    if (
      typeof step?.id !== 'string' ||
      typeof step?.name !== 'string' ||
      !/^[0-9a-f]{64}$/.test(step?.sha256)
    )
      throw new Error(`${path}: 步驟格式不符：${JSON.stringify(step)}`)
    if (step.if !== null && typeof step.if !== 'string')
      throw new Error(`${path}: ${step.id} 的 if 必須是字串或 null`)
    if (
      !Array.isArray(step.jobs) ||
      step.jobs.length === 0 ||
      step.jobs.some(
        (/** @type {unknown} */ j) => typeof j !== 'string' || !manifest.jobs.includes(j)
      )
    )
      throw new Error(
        `${path}: 步驟 ${step.id} 的 jobs 必須是 ${JSON.stringify(manifest.jobs)} 的非空子集合`
      )
    if (new Set(step.jobs).size !== step.jobs.length)
      throw new Error(`${path}: 步驟 ${step.id} 的 jobs 有重複`)
    if (step.jobs.length > 1 && !SHARED_STEP_IDS.has(step.id))
      throw new Error(`${path}: 步驟 ${step.id} 不在共用白名單，只能屬於一個 job`)
    parseCondition(step.if)
  }
  for (const requiredId of REQUIRED_SEGMENT_STEPS) {
    const found = manifest.steps.find((/** @type {any} */ step) => step.id === requiredId)
    if (!found || !VERIFY_SEGMENT_JOBS.every((j) => found.jobs.includes(j)))
      throw new Error(`${path}: 共用步驟 ${requiredId} 必須出現在所有分段 job`)
  }
  return manifest
}
