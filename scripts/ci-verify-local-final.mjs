#!/usr/bin/env node
// @ts-check
//
// verify-local 的最後一步（`if: always()`；docs/decisions/2026-10-04-ci-step-budgets.md）。兩件事，分開判：
//
// ① 成功守門（決定 exit code）：依 config/ci-verify-local-steps.json 每一步的 if 與 DETECT_* 五個 filter，
//    算出哪些步驟該跑。該跑的 `steps.<id>.outcome` 必須是 success，不該跑的必須是 skipped；
//    缺 id、未知 outcome、filter 不是 'true'／'false'，一律紅。`outcome` 是 continue-on-error 生效前的值。
//    這擋的是「if 被改成恆假、該跑的步驟被跳過、job 綠著結束」——原生結論看不到這種假綠。
//
// ② 使用率（只印、不決定成敗）：讀本 run／attempt 的 jobs API，逐步印實際秒數／預算／使用率，≥80% 發
//    warning。讀不到（API 失敗、找不到 job、步驟還沒完成）印「無法量測」並 warning，**不當作 0%**。
//    jobs API 比步驟本身慢：隔離 fixture（run 37192951915）裡前一步已完成、API 還是 in_progress，
//    被跳過的步驟是 pending。所以先等「steps context 說已跑完的步驟」在 API 也 completed（有上限），
//    被跳過的步驟以 steps context 為準，不看 API 的 pending。
//    它只看得到此前已完成的步驟；本步、post 步驟與 job 總秒數要等 run 結束後從 API 讀回。
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import process from 'node:process'
import { parseProof } from './ci-reuse-pr-verification.mjs'
import {
  FILTERS,
  budgetKey,
  parseCondition,
  readManifest,
  shouldRun,
  stepsForJob,
} from './lib/ci-verify-local-steps.mjs'

const LABEL = '[verify-local final]'
const WARN_AT = 0.8
const SELF = 'final-guard'

/**
 * @param {Record<string, string | undefined>} env
 * @returns {{ filters: Record<string, boolean> | null, problems: string[] }}
 */
export function readFilters(env) {
  /** @type {Record<string, boolean>} */
  const filters = {}
  const problems = []
  for (const [name, variable] of Object.entries(FILTERS)) {
    const value = env[variable]
    if (value === 'true' || value === 'false') filters[name] = value === 'true'
    else
      problems.push(
        `detect-paths 的 ${name}（${variable}）是 ${JSON.stringify(value ?? null)}，不是 'true'／'false'`
      )
  }
  return { filters: problems.length ? null : filters, problems }
}

/**
 * @param {import('./lib/ci-verify-local-steps.mjs').ManifestStep[]} steps
 * @param {Record<string, boolean>} filters
 * @param {unknown} outcomes `toJSON(steps)` 的內容
 * @param {Record<string, string | undefined>} env
 * @returns {{ rows: { id: string, expected: string, outcome: string, ok: boolean }[], problems: string[] }}
 */
export function checkOutcomes(steps, filters, outcomes, env = {}) {
  const rows = []
  const problems = []
  const table =
    outcomes && typeof outcomes === 'object' ? /** @type {Record<string, any>} */ (outcomes) : null
  if (!table) problems.push('STEP_OUTCOMES 不是物件——讀不到前面步驟的結果')
  let reused = false
  if (table?.['npm-ci']?.outputs?.reuse === 'true') {
    try {
      const proof = parseProof(table['npm-ci'].outputs.proof)
      if (
        env.GITHUB_EVENT_NAME !== 'push' ||
        env.GITHUB_REF !== 'refs/heads/main' ||
        env.GITHUB_SHA !== proof.mainSha ||
        env.GITHUB_REPOSITORY !== proof.repo ||
        table['tscheck-new']?.outputs?.proof !== table['npm-ci'].outputs.proof
      )
        throw new Error('reuse proof is not bound to this main push and proof step')
      reused = true
    } catch (error) {
      problems.push(`PR tree reuse refused: ${error.message}`)
    }
  }
  for (const step of steps) {
    if (step.id === SELF) continue
    const expected = shouldRun(parseCondition(step.if), filters, reused) ? 'success' : 'skipped'
    const entry = table?.[step.id]
    const outcome = entry && typeof entry.outcome === 'string' ? entry.outcome : '(缺)'
    const ok = outcome === expected
    rows.push({ id: step.id, expected, outcome, ok })
    if (!ok)
      problems.push(
        outcome === '(缺)'
          ? `${step.id}：steps context 裡沒有這一步的 outcome`
          : expected === 'success'
            ? `${step.id} 該跑（if 成立），outcome 卻是 ${outcome}`
            : `${step.id} 不該跑（if 不成立），outcome 卻是 ${outcome}`
      )
  }
  return { rows, problems }
}

/**
 * @param {import('./lib/ci-verify-local-steps.mjs').ManifestStep[]} steps
 * @param {Record<string, string | undefined>} env
 * @param {any} job jobs API 的那一筆，null＝找不到
 * @returns {{ lines: string[], warnings: string[] }}
 */
export function usageReport(steps, env, job, outcomes = null) {
  const lines = []
  const warnings = []
  if (!job) {
    warnings.push('使用率無法量測：jobs API 裡找不到本 job（不是 0%）')
    return { lines, warnings }
  }
  const apiSteps = Array.isArray(job.steps) ? job.steps : []
  const context =
    outcomes && typeof outcomes === 'object' ? /** @type {Record<string, any>} */ (outcomes) : {}
  for (const step of steps) {
    const budget = Number(env[budgetKey(step.id)])
    if (step.id === SELF) {
      lines.push(`${step.id}\t預算 ${budget} 分\t本步執行中（run 結束後讀 API）`)
      continue
    }
    if (context[step.id]?.outcome === 'skipped') {
      lines.push(`${step.id}\t預算 ${budget} 分\t未執行（skipped）`)
      continue
    }
    const found = apiSteps.filter((s) => s?.name === step.name)
    if (found.length !== 1) {
      lines.push(`${step.id}\t預算 ${budget} 分\t無法量測（API 裡同名步驟 ${found.length} 筆）`)
      warnings.push(`${step.id} 使用率無法量測：API 裡同名步驟 ${found.length} 筆`)
      continue
    }
    const api = found[0]
    if (api.conclusion === 'skipped') {
      lines.push(`${step.id}\t預算 ${budget} 分\t未執行（skipped）`)
      continue
    }
    const start = Date.parse(api.started_at)
    const end = Date.parse(api.completed_at)
    if (api.status !== 'completed' || !Number.isFinite(start) || !Number.isFinite(end)) {
      lines.push(`${step.id}\t預算 ${budget} 分\t無法量測（status ${api.status}）`)
      warnings.push(`${step.id} 使用率無法量測：status ${api.status}`)
      continue
    }
    const seconds = Math.round((end - start) / 1000)
    const usage = seconds / (budget * 60)
    lines.push(
      `${step.id}\t預算 ${budget} 分\t實際 ${seconds} 秒\t${(usage * 100).toFixed(0)}%\t${api.conclusion}`
    )
    if (usage >= 1)
      warnings.push(
        `${step.id} 超過預算：${seconds} 秒／${budget} 分（${(usage * 100).toFixed(0)}%）——原生 timeout 已觸發或即將觸發`
      )
    else if (usage >= WARN_AT)
      warnings.push(
        `${step.id} 用了預算的 ${(usage * 100).toFixed(0)}%（${seconds} 秒／${budget} 分）——接近原生 timeout`
      )
  }
  return { lines, warnings }
}

/**
 * 本 run／attempt 的 jobs，找出本 job。
 * - 整個讀取一個總時限 `deadlineMs`（Codex R6 F1：每個 request、讀 body、換頁、重試、等待都算在內），
 *   每個 request 只給剩下的時間（AbortSignal.timeout）；時限到就停，有找到的 job 照現況回傳。
 * - 清單要完整（F5）：用第一頁的 `total_count` 核對讀到的筆數，最多 10 頁；讀不完就算失敗，不從不完整的清單挑。
 * - 身分要對（F5）：唯一的 `verify-local`（同 runner）還要 `run_id`／`run_attempt`／`head_sha` 都是本 run 的。
 * - 401／403／404 不重試；其他失敗重試 `retries` 次。找到後 API 還沒跟上（`settled` 不成立）再等，最多 `settleRetries` 次。
 * @param {Record<string, string | undefined>} env
 * @param {typeof fetch} fetchImpl
 * @param {{ retries?: number, waitMs?: number, settleRetries?: number, settled?: (job: any) => boolean, deadlineMs?: number }} [options]
 */
export async function fetchThisJob(
  env,
  fetchImpl,
  { retries = 3, waitMs = 5000, settleRetries = 12, settled = () => true, deadlineMs = 75000 } = {}
) {
  const {
    GITHUB_API_URL,
    GITHUB_REPOSITORY,
    GITHUB_RUN_ID,
    GITHUB_RUN_ATTEMPT,
    GITHUB_TOKEN,
    RUNNER_NAME,
    EXPECTED_HEAD_SHA,
  } = env
  const jobName = env.GITHUB_JOB || 'verify-local'
  if (
    !GITHUB_API_URL ||
    !GITHUB_REPOSITORY ||
    !GITHUB_RUN_ID ||
    !GITHUB_RUN_ATTEMPT ||
    !GITHUB_TOKEN
  )
    return { job: null, reason: '缺 GITHUB_API_URL／REPOSITORY／RUN_ID／RUN_ATTEMPT／TOKEN' }
  const base = `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/attempts/${GITHUB_RUN_ATTEMPT}/jobs?per_page=100`
  const deadline = Date.now() + deadlineMs
  const remaining = () => deadline - Date.now()
  let failures = 0
  let waits = 0
  /** @type {any} */
  let found = null
  let reason = ''
  for (;;) {
    if (remaining() <= 0)
      return {
        job: found,
        reason: found ? '' : `超過讀取時限 ${deadlineMs} ms（${reason || '沒有回應'}）`,
      }
    reason = ''
    try {
      const jobs = []
      let total = -1
      for (let page = 1; page <= 10; page++) {
        const response = await fetchImpl(`${base}&page=${page}`, {
          headers: {
            authorization: `Bearer ${GITHUB_TOKEN}`,
            accept: 'application/vnd.github+json',
          },
          signal: AbortSignal.timeout(Math.max(1, remaining())),
        })
        if ([401, 403, 404].includes(response.status))
          return { job: null, reason: `HTTP ${response.status}` }
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const body = await response.json()
        if (!Array.isArray(body?.jobs)) throw new Error('回應沒有 jobs 陣列')
        if (page === 1) {
          if (!Number.isInteger(body.total_count)) throw new Error('回應沒有 total_count')
          total = body.total_count
        }
        jobs.push(...body.jobs)
        if (jobs.length >= total || body.jobs.length < 100) break
      }
      if (jobs.length !== total)
        throw new Error(`jobs 清單不完整（total_count ${total}，讀到 ${jobs.length}）`)
      const mine = jobs.filter(
        (job) => job?.name === jobName && (!RUNNER_NAME || job?.runner_name === RUNNER_NAME)
      )
      if (mine.length !== 1)
        throw new Error(`本 attempt 的 jobs 裡 ${jobName} 有 ${mine.length} 筆`)
      const job = mine[0]
      if (
        String(job.run_id) !== GITHUB_RUN_ID ||
        String(job.run_attempt) !== GITHUB_RUN_ATTEMPT ||
        (EXPECTED_HEAD_SHA && job.head_sha !== EXPECTED_HEAD_SHA)
      )
        throw new Error(
          `找到的 job 不是本 run 的（run ${job.run_id} attempt ${job.run_attempt} head ${job.head_sha}）`
        )
      found = job
      if (settled(job) || waits >= settleRetries) return { job, reason: '' }
      waits++
    } catch (error) {
      const err = /** @type {Error} */ (error)
      reason =
        err.name === 'TimeoutError' || err.name === 'AbortError'
          ? `讀取逾時（${err.message}）`
          : String(err.message)
      failures++
      if (failures > retries) return { job: null, reason }
    }
    const pause = Math.min(waitMs, remaining())
    if (pause > 0) await new Promise((resolve) => setTimeout(resolve, pause))
  }
}

/**
 * API 是否已跟上：steps context 說已跑完（不是 skipped）的每一步，API 裡同名那一步都是 completed
 * @param {import('./lib/ci-verify-local-steps.mjs').ManifestStep[]} steps
 * @param {unknown} outcomes
 */
export function apiCaughtUp(steps, outcomes) {
  const context =
    outcomes && typeof outcomes === 'object' ? /** @type {Record<string, any>} */ (outcomes) : {}
  const finished = steps.filter(
    (step) =>
      step.id !== SELF && ['success', 'failure', 'cancelled'].includes(context[step.id]?.outcome)
  )
  return (/** @type {any} */ job) =>
    finished.every((step) => {
      const found = (Array.isArray(job?.steps) ? job.steps : []).filter(
        (s) => s?.name === step.name
      )
      return found.length === 1 && found[0].status === 'completed'
    })
}

const readGitHead = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()

/**
 * checkout 的 HEAD 必須就是要驗的那個 commit（Codex R6 F4：只印不比等於沒驗）。
 * EXPECTED_HEAD_SHA 是 PR 的 head sha（pull_request）或 github.sha（workflow_dispatch——checkout 用的是會動的
 * github.ref，分支在觸發後前進就對不上，這時紅是對的：跑的不是 run 宣稱的那個 commit）。
 * @param {string | undefined} expected
 * @param {() => string} readHead
 * @returns {{ head: string, problem: string | null }}
 */
export function checkHead(expected, readHead = readGitHead) {
  let head = ''
  try {
    head = readHead()
  } catch {}
  if (!/^[0-9a-f]{40}$/u.test(expected ?? ''))
    return {
      head: head || '(讀不到)',
      problem: `EXPECTED_HEAD_SHA 缺或不是 40 位 hex：${JSON.stringify(expected ?? null)}`,
    }
  if (!/^[0-9a-f]{40}$/u.test(head)) return { head: '(讀不到)', problem: 'checkout 的 HEAD 讀不到' }
  if (head !== expected) return { head, problem: `checkout 的 HEAD ${head} 不是要驗的 ${expected}` }
  return { head, problem: null }
}

/**
 * @param {{ env: Record<string, string | undefined>, fetchImpl: typeof fetch, manifestPath?: string, out?: (line: string) => void, waitMs?: number, deadlineMs?: number, readHead?: () => string }} io
 * @returns {Promise<number>} exit code
 */
export async function run({
  env,
  fetchImpl,
  manifestPath,
  out = (line) => console.log(line),
  waitMs,
  deadlineMs,
  readHead = readGitHead,
}) {
  const manifest = readManifest(manifestPath)
  const jobName = env.GITHUB_JOB
  if (
    Array.isArray(manifest.jobs) &&
    (typeof jobName !== 'string' || !manifest.jobs.includes(jobName))
  ) {
    out(
      `::error::GITHUB_JOB 是 ${JSON.stringify(jobName ?? null)}，不在宣告的分段 ${JSON.stringify(manifest.jobs)} 裡`
    )
    out(`${LABEL} FAILED (1)`)
    return 1
  }
  const steps = Array.isArray(manifest.jobs)
    ? stepsForJob(manifest, /** @type {string} */ (jobName))
    : manifest.steps
  const problems = []
  const { filters, problems: filterProblems } = readFilters(env)
  problems.push(...filterProblems)
  /** @type {unknown} */
  let outcomes = null
  try {
    outcomes = JSON.parse(env.STEP_OUTCOMES ?? '')
  } catch {
    problems.push('STEP_OUTCOMES 不是 JSON')
  }
  if (filters) {
    const result = checkOutcomes(steps, filters, outcomes, env)
    problems.push(...result.problems)
    out(
      `${LABEL} 步驟結果（${jobName ?? manifest.job}，依 config/ci-verify-local-steps.json 的 if 與 detect-paths filter）：`
    )
    for (const row of result.rows)
      out(`  ${row.ok ? 'ok ' : 'BAD'} ${row.id}\t該是 ${row.expected}\t實際 ${row.outcome}`)
  }

  const { head, problem: headProblem } = checkHead(env.EXPECTED_HEAD_SHA, readHead)
  if (headProblem) problems.push(headProblem)
  out(
    `${LABEL} run ${env.GITHUB_RUN_ID ?? '?'} attempt ${env.GITHUB_RUN_ATTEMPT ?? '?'} · checkout HEAD ${head} · 預期 head ${env.EXPECTED_HEAD_SHA ?? '?'}`
  )
  const { job, reason } = await fetchThisJob(env, fetchImpl, {
    ...(waitMs === undefined ? {} : { waitMs }),
    ...(deadlineMs === undefined ? {} : { deadlineMs }),
    settled: apiCaughtUp(steps, outcomes),
  })
  if (!job) out(`::warning::使用率無法量測：${reason}（不是 0%）`)
  else {
    out(
      `${LABEL} 使用率（job id ${job.id}；只含此前已完成的步驟，本步與 job 總時間要等 run 結束後讀 API）：`
    )
    const report = usageReport(steps, env, job, outcomes)
    for (const line of report.lines) out(`  ${line}`)
    for (const warning of report.warnings) out(`::warning::${warning}`)
    if (env.GITHUB_STEP_SUMMARY) {
      try {
        appendFileSync(
          env.GITHUB_STEP_SUMMARY,
          [`### ${jobName ?? manifest.job} 時間預算`, '', '```', ...report.lines, '```', ''].join(
            '\n'
          )
        )
      } catch {}
    }
  }

  if (problems.length) {
    for (const problem of problems) out(`::error::${problem}`)
    out(`${LABEL} FAILED (${problems.length})`)
    return 1
  }
  out(`${LABEL} OK · checkout 是要驗的 commit · 該跑的步驟都 success、不該跑的都 skipped`)
  return 0
}

if (process.argv[1] && process.argv[1].endsWith('ci-verify-local-final.mjs'))
  run({ env: process.env, fetchImpl: fetch }).then((code) => process.exit(code))
