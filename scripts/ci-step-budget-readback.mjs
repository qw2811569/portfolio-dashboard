#!/usr/bin/env node
// @ts-check
/**
 * verify-local 每一步用了預算的幾成——run 結束後從 GitHub 讀回（docs/decisions/2026-10-04-ci-step-budgets.md）。
 *
 * ## 為什麼存在
 *
 * 最後一步（scripts/ci-verify-local-final.mjs）的報表只看得到它**之前已完成**的步驟：它自己、post 步驟與
 * job 總時間要等 run 結束才有。Codex R6：外部 completed-run readback 要做成可重跑的 consumer，不能留
 * 「之後臨時寫腳本」。這支就是那個 consumer——同一份預算，在 run 結束後讀完整。
 *
 * ## 讀什麼、不讀什麼
 *
 * - 預算與步驟宣告讀 **run 的 head commit 那一版**（contents API），不讀執行期環境——
 *   執行期能被 GITHUB_ENV 改寫，commit 裡的才是宣告。
 * - jobs 讀**指定 attempt**，`total_count` 核對讀完；目標 job（預設三段）必須各自唯一，且 run_id／run_attempt／
 *   head_sha 都是這個 run 的。對不上就是量不到（exit 2），不從不完整或不對的資料算出數字。
 * - 「Set up job」、「Post …」、「Complete job」沒有預算，照列秒數；job 總秒數對 job 上限。
 *
 * ## 跑法
 *
 *     node scripts/ci-step-budget-readback.mjs --run <id> [--attempt N] [--json]
 *     node scripts/ci-step-budget-readback.mjs --recent 10      # 最近 10 個完成的 pull_request CI run
 *     # 拆三段前的舊 run 須明確指定 --job verify-local
 *     # 隔離 fixture：--workflow-path .github/workflows/ci-budget-fixture-pass.yml --manifest-path fixtures/ci-budget/pass.json
 *
 * exit 0 = 每一步與 job 都在預算 80% 內；1 = 有步驟或 job ≥80%（≥100% 標「超過」）；
 * 2 = 量不到（run 沒完成、資料不完整、身分不符、該版沒有步驟預算）。量不到跟合格必須長得不一樣。
 * 在開發機以外跑要設 `GH_BIN`（同 scripts/check-ci-queue-slo.mjs）。
 */
import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { argv } from 'node:process'
import { fileURLToPath } from 'node:url'
import YAML from 'yaml'
import { budgetKey, resolveBudgetLane } from './lib/ci-verify-local-steps.mjs'

const GH = process.env.GH_BIN || '/opt/homebrew/bin/gh'
const REPOSITORY = process.env.GITHUB_REPOSITORY || 'qw2811569/portfolio-dashboard'
const WARN_AT = 0.8
export const DEFAULT_JOBS = Object.freeze(['verify-static', 'verify-tests', 'verify-browser'])

/** @typedef {(path: string) => any} Api  repo 內的 REST 路徑（不含 `repos/<owner>/<repo>/`）→ JSON */

/** @type {Api} */
function ghApi(path) {
  const result = spawnSync(GH, ['api', `repos/${REPOSITORY}/${path}`], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.status !== 0)
    throw new Error(`gh api ${path} 失敗：${(result.stderr || result.stdout).trim()}`)
  return JSON.parse(result.stdout)
}

/** 起訖都在、可解析、而且不倒退才回秒數（0 秒合法：API 只到秒）；否則 null（Codex R8 F7） */
const seconds = (/** @type {any} */ from, /** @type {any} */ to) => {
  const a = Date.parse(from)
  const b = Date.parse(to)
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? Math.round((b - a) / 1000) : null
}
const level = (/** @type {number} */ usage) =>
  usage >= 1 ? 'over' : usage >= WARN_AT ? 'warn' : 'ok'

/**
 * head commit 那一版的預算表、job 上限與步驟宣告
 * @param {Api} api
 */
export function budgetsAt(api, headSha, workflowPath, manifestPath, jobName, observedJob = null) {
  const read = (/** @type {string} */ path) => {
    const body = api(`contents/${path}?ref=${headSha}`)
    if (body?.encoding !== 'base64' || typeof body.content !== 'string')
      throw new Error(`${path}@${headSha.slice(0, 8)} 讀不到內容`)
    return Buffer.from(body.content, 'base64').toString('utf8')
  }
  const workflow = YAML.parse(read(workflowPath))
  const original = workflow?.jobs?.[jobName]
  const conditional = [original?.['timeout-minutes'], ...Object.values(original?.env ?? {})].some(
    (value) => typeof value === 'string' && value.includes('vars.CI_HOSTED_AVAILABLE')
  )
  let hosted = false
  if (conditional) {
    const labels = observedJob?.labels
    if (!Array.isArray(labels))
      throw new Error('conditional budget requires observed runner labels')
    // 2026-11-16 (PD-31): retain historical run labels for exact-head budget readback;
    // new workflows select ubuntu-24.04. This classification does not route jobs.
    if (labels.includes('self-hosted')) hosted = false
    else if (
      labels.some((label) => ['ubuntu-latest', 'ubuntu-24.04', 'ubuntu-22.04'].includes(label))
    )
      hosted = true
    else throw new Error('conditional budget runner is unknown')
  }
  const job = resolveBudgetLane(workflow, hosted, jobName)?.jobs?.[jobName]
  if (!job) throw new Error(`${workflowPath}@${headSha.slice(0, 8)} 沒有 job ${jobName}`)
  const env = job.env ?? {}
  if (!Object.keys(env).some((key) => key.startsWith('BUDGET_')))
    throw new Error(`${workflowPath}@${headSha.slice(0, 8)} 沒有步驟預算（這個 commit 早於預算表）`)
  const manifest = JSON.parse(read(manifestPath))
  /** @type {Map<string, { id: string, budget: number }>} */
  const byName = new Map()
  for (const key of /** @type {const} */ (['id', 'name'])) {
    const values = (manifest.steps ?? []).map((/** @type {any} */ step) => step?.[key])
    const dup = values.find(
      (/** @type {unknown} */ v, /** @type {number} */ i) => values.indexOf(v) !== i
    )
    if (dup !== undefined) throw new Error(`步驟宣告的 ${key}「${dup}」重複——按名稱綁預算會綁錯`)
  }
  const declaredSteps = Array.isArray(manifest.jobs)
    ? (() => {
        if (!manifest.jobs.includes(jobName))
          throw new Error(`manifest 沒有宣告 job ${jobName}`)
        return (manifest.steps ?? []).filter(
          (/** @type {any} */ step) => Array.isArray(step?.jobs) && step.jobs.includes(jobName)
        )
      })()
    : (manifest.steps ?? [])
  for (const step of declaredSteps) {
    const budget = Number(env[budgetKey(step.id)])
    if (!Number.isInteger(budget) || budget < 1)
      throw new Error(`${step.id} 的預算 ${budgetKey(step.id)} 不是正整數`)
    byName.set(step.name, { id: step.id, budget })
  }
  const cap = job['timeout-minutes']
  if (!Number.isInteger(cap)) throw new Error(`${jobName} 的 timeout-minutes 不是整數`)
  return { byName, cap }
}

/**
 * 指定 attempt 的 jobs，`total_count` 核對讀完（最多 10 頁）
 * @param {Api} api
 */
export function jobsOf(api, runId, attempt) {
  const jobs = []
  let total = -1
  for (let page = 1; page <= 10; page++) {
    const body = api(`actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100&page=${page}`)
    if (!Array.isArray(body?.jobs)) throw new Error('jobs 回應沒有 jobs 陣列')
    if (page === 1) {
      if (!Number.isInteger(body.total_count)) throw new Error('jobs 回應沒有 total_count')
      total = body.total_count
    }
    jobs.push(...body.jobs)
    if (jobs.length >= total || body.jobs.length < 100) break
  }
  if (jobs.length !== total)
    throw new Error(`jobs 清單不完整（total_count ${total}，讀到 ${jobs.length}）`)
  return jobs
}

/**
 * 一個 run 的讀回。量不到時 `unmeasurable` 有原因，其他欄位不可信。
 * @param {Api} api
 * @param {{ attempt?: number, workflowPath?: string, manifestPath?: string, jobName?: string }} [options]
 */
export function readbackRun(api, runId, options = {}) {
  const {
    workflowPath = '.github/workflows/ci.yml',
    manifestPath = 'config/ci-verify-local-steps.json',
    jobName = 'verify-local',
  } = options
  /** @type {{ runId: number, jobName: string, attempt: number | null, headSha: string | null, rows: any[], job: any, unmeasurable: string | null }} */
  const base = {
    runId: Number(runId),
    jobName,
    attempt: null,
    headSha: null,
    rows: [],
    job: null,
    unmeasurable: null,
  }
  try {
    const run = api(`actions/runs/${runId}`)
    if (run?.status !== 'completed')
      return { ...base, unmeasurable: `run 還沒完成（status ${run?.status}）` }
    const attempt = options.attempt ?? run.run_attempt
    const headSha = run.head_sha
    base.attempt = attempt
    base.headSha = headSha
    const mine = jobsOf(api, runId, attempt).filter((job) => job?.name === jobName)
    if (mine.length !== 1)
      return {
        ...base,
        attempt,
        headSha,
        unmeasurable: `attempt ${attempt} 的 ${jobName} 有 ${mine.length} 筆`,
      }
    const job = mine[0]
    if (
      String(job.run_id) !== String(runId) ||
      String(job.run_attempt) !== String(attempt) ||
      job.head_sha !== headSha
    )
      return {
        ...base,
        attempt,
        headSha,
        unmeasurable: `job 身分不符（run ${job.run_id} attempt ${job.run_attempt} head ${job.head_sha}）`,
      }
    if (job.status !== 'completed')
      return { ...base, attempt, headSha, unmeasurable: `${jobName} 還沒完成` }
    const { byName, cap } = budgetsAt(api, headSha, workflowPath, manifestPath, jobName, job)
    const apiSteps = Array.isArray(job.steps) ? job.steps : []
    for (const [name, declared] of byName) {
      const hits = apiSteps.filter((/** @type {any} */ step) => step?.name === name).length
      if (hits !== 1)
        return {
          ...base,
          unmeasurable: `宣告的步驟 ${declared.id}（「${name}」）在 API 有 ${hits} 筆——沒有就是缺，多筆就綁不準`,
        }
    }
    const rows = apiSteps.map((/** @type {any} */ step) => {
      const declared = byName.get(step.name)
      const skipped = step.conclusion === 'skipped'
      const secs = skipped ? null : seconds(step.started_at, step.completed_at)
      const usage = declared && secs !== null ? secs / (declared.budget * 60) : null
      return {
        name: step.name,
        id: declared?.id ?? null,
        status: step.status,
        conclusion: step.conclusion,
        seconds: secs,
        budget: declared?.budget ?? null,
        usage,
        level: usage === null ? null : level(usage),
      }
    })
    const broken = rows.filter(
      (r) => r.conclusion !== 'skipped' && (r.status !== 'completed' || r.seconds === null)
    )
    if (broken.length)
      return {
        ...base,
        rows,
        unmeasurable: `有執行的步驟時間不完整、倒退或未完成：${broken.map((r) => `「${r.name}」`).join('、')}`,
      }
    const jobSeconds = seconds(job.started_at, job.completed_at)
    if (jobSeconds === null)
      return { ...base, attempt, headSha, rows, unmeasurable: 'job 起訖時間缺、無法解析或倒退' }
    const jobUsage = jobSeconds / (cap * 60)
    return {
      ...base,
      attempt,
      headSha,
      rows,
      job: {
        id: job.id,
        conclusion: job.conclusion,
        seconds: jobSeconds,
        cap,
        usage: jobUsage,
        level: level(jobUsage),
      },
    }
  } catch (error) {
    return { ...base, unmeasurable: String(/** @type {Error} */ (error).message) }
  }
}

/**
 * 讀回同一個 run 的多個分段 job（預設三段）。
 * @param {Api} api
 * @param {string | number} runId
 * @param {{ attempt?: number, workflowPath?: string, manifestPath?: string, jobNames?: readonly string[] }} [options]
 */
export function readbackRunJobs(api, runId, options = {}) {
  const { jobNames = DEFAULT_JOBS, ...rest } = options
  return jobNames.map((jobName) => readbackRun(api, runId, { ...rest, jobName }))
}

/** 0／1／2，見檔頭 */
export function exitCode(/** @type {ReturnType<typeof readbackRun>[]} */ results) {
  if (results.length === 0 || results.some((r) => r.unmeasurable)) return 2
  const levels = results.flatMap((r) => [r.job?.level, ...r.rows.map((row) => row.level)])
  return levels.some((l) => l === 'warn' || l === 'over') ? 1 : 0
}

export function format(/** @type {ReturnType<typeof readbackRun>} */ result) {
  const head = `run ${result.runId} attempt ${result.attempt ?? '?'} head ${String(result.headSha ?? '?').slice(0, 8)}${result.jobName ? ` (${result.jobName})` : ''}`
  if (result.unmeasurable) return [`${head}：量不到——${result.unmeasurable}`]
  const pct = (/** @type {number | null} */ u) => (u === null ? '' : `${(u * 100).toFixed(0)}%`)
  const mark = (/** @type {string | null} */ l) =>
    l === 'over' ? ' 超過' : l === 'warn' ? ' ≥80%' : ''
  const job = /** @type {NonNullable<typeof result.job>} */ (result.job)
  return [
    `${head}：job ${job.conclusion} ${job.seconds} 秒／上限 ${job.cap} 分 ${pct(job.usage)}${mark(job.level)}`,
    ...result.rows.map(
      (r) =>
        `  ${(r.id ?? '(runner)').padEnd(20)} ` +
        (r.conclusion === 'skipped'
          ? `  未執行${r.budget === null ? '' : `（預算 ${r.budget} 分）`}`
          : `${String(r.seconds).padStart(5)} 秒` +
            (r.budget === null ? '' : `／${r.budget} 分 ${pct(r.usage)}${mark(r.level)}`)) +
        `  ${r.conclusion}  ${r.name}`
    ),
  ]
}

function parseArgs(/** @type {string[]} */ args) {
  const value = (/** @type {string} */ flag) => {
    const index = args.indexOf(flag)
    return index === -1 ? undefined : args[index + 1]
  }
  return {
    run: value('--run'),
    attempt: value('--attempt') === undefined ? undefined : Number(value('--attempt')),
    recent: value('--recent') === undefined ? undefined : Number(value('--recent')),
    workflowPath: value('--workflow-path'),
    manifestPath: value('--manifest-path'),
    jobName: value('--job'),
    json: args.includes('--json'),
  }
}

function main() {
  const options = parseArgs(argv.slice(2))
  /** @type {(string | number)[]} */
  let runIds = []
  if (options.run) runIds = [options.run]
  else if (Number.isInteger(options.recent) && /** @type {number} */ (options.recent) > 0) {
    const workflow = (options.workflowPath ?? '.github/workflows/ci.yml').split('/').pop()
    const body = ghApi(
      `actions/workflows/${workflow}/runs?event=pull_request&status=completed&per_page=${options.recent}`
    )
    runIds = (body.workflow_runs ?? []).map((/** @type {any} */ r) => r.id)
  } else {
    console.error('用法：--run <id> [--attempt N] 或 --recent N（見檔頭）')
    process.exit(2)
  }
  const results = runIds.flatMap((id) => {
    const common = {
      ...(options.attempt === undefined ? {} : { attempt: options.attempt }),
      ...(options.workflowPath ? { workflowPath: options.workflowPath } : {}),
      ...(options.manifestPath ? { manifestPath: options.manifestPath } : {}),
    }
    return options.jobName
      ? [readbackRun(ghApi, id, { ...common, jobName: options.jobName })]
      : readbackRunJobs(ghApi, id, common)
  })
  if (options.json) console.log(JSON.stringify(results, null, 2))
  else for (const result of results) for (const line of format(result)) console.log(line)
  const code = exitCode(results)
  console.log(
    `[ci-step-budget-readback] ${results.length} 個 job 結果 · ${code === 0 ? 'OK，都在 80% 內' : code === 1 ? '有步驟或 job ≥80%' : '有量不到的 job'}`
  )
  process.exit(code)
}

const invokedDirectly = (() => {
  try {
    return realpathSync(argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()

if (invokedDirectly) main()
