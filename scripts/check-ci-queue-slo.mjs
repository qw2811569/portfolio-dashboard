#!/usr/bin/env node
// @ts-check
/**
 * 量 CI job 的排隊時間，跟門檻比，過不了就非零退出。
 *
 * ## 為什麼存在
 *
 * 2026-08-01 把 `detect-paths` 從 self-hosted 搬到 GitHub-hosted，理由是實測
 * queue p90 **35:53**（一支 10 秒的 job 在等 26 分鐘的 `verify-local` 讓出
 * 唯一的 self-hosted slot）。搬完之後的驗收條件本來寫成散文，沒有 owner、
 * 沒有指令、沒有 schedule、沒有 artifact（Codex review #931 F3）。鐵律 15：
 * 輸出由輸入完全決定、而且會再跑的東西，做成一支可重跑指令並接上 CLI／CI／timer。
 *
 * ## 為什麼量 self-hosted 的 job，而且只量它（#1064）
 *
 * 這支原本量 `detect-paths`。它搬到 hosted 之後**結構上不會排隊**，於是
 * 2026-08-30 印出「p90 0:05 ✓ 目標達成」的同時，`verify-local` 從 run 建立到
 * 真正開始排了 **3:05:00**。佇列沒被修好，是被量的對象換了——佇列原封不動
 * 搬到 self-hosted 的 heavy job 上。一個印綠燈而底下有 3 小時佇列的儀表，
 * 會讓人不再去看真正的等待時間，比沒有量更糟。
 *
 * 所以現在：
 *
 * - 預設量 `verify-local`（ruleset 唯一 require 的 check，跑在 self-hosted）。
 * - **只收實際跑在 self-hosted 的樣本**，依 jobs API 每個 job 的 `labels`
 *   （requested labels）判定，並用 `runner_group_name` 交叉檢查。不在腳本裡
 *   重寫 `runs-on` 求值器——heavy lane 的路由是 `detect-paths` 輸出的動態 pool。
 * - 樣本期間**沒有任何 self-hosted 樣本** → exit 2。下次有人把被量的 job 搬到
 *   hosted，這支會大聲說「量不到」，而不是靜靜量一個不會排隊的東西。
 * - `labels` 缺漏、或 labels 與 runner group 互相矛盾 → exit 2。判斷不了它在
 *   哪個池，就不猜。
 *
 * ## 量的是什麼
 *
 * `started_at - 排隊起點`，排隊起點 = max(job 自己的 `created_at`, 每個 `needs`
 * 依賴 job 的 `completed_at`)。
 *
 * 不用 `run.created_at`：那會把兩件不是「等 runner」的事算進來——
 *   1. `needs` 依賴還在跑的時間（detect-paths 慢 40 分鐘，verify-local 就被記成
 *      排隊 40 分鐘）；
 *   2. re-run：`run.created_at` 是第一次建立的時間，隔天 re-run 會被記成排隊一整天。
 * 依賴 job 不在同一個 run 的 jobs 裡（或沒有 `completed_at`）時，該樣本記為
 * 「量不到」排除並計數，不拿 run 建立時間硬算。
 *
 * 只看 `pull_request` 事件的 run：`workflow_dispatch` 與 `schedule` 的排隊行為
 * 跟開發者實際在等的東西不一樣，混進去會把數字洗好看。
 *
 * ## 掃哪些 run（2026-12-04）
 *
 * 只掃 `.github/workflows/ci.yml`（被量的 job 只住在這支）的 pull_request run，
 * 依建立時間新到舊、真的分頁，掃到 `--limit` 筆或 `--since` 下界為止。
 *
 * 之前是 repo 層 `actions/runs?event=pull_request&per_page=min(limit,100)` 單頁：
 * PR scope、Visual Canonical Gate 的 PR run 吃掉約 65% 的 100 筆，窗口只剩
 * 1–3 天的 CI run（自然 45138154609／46388276250 各 13 樣本、dispatch 47317158899
 * 14 樣本，都是 exit 2）；`--limit` 傳超過 100 也只拿一頁。樣本定義（job、
 * self-hosted、起點、排除 skipped）、20 樣本下限與門檻都沒變。
 *
 * `--limit` 是**上限**，不是「拿到夠為止」：到上限時最後一頁是滿的（可能還有更舊的
 * run，保守視為有）就標 `truncated`，樣本不足照樣 exit 2。跨頁重複（分頁期間新 run 插入）以 run id 防重並計數；
 * API 回應形狀不對（缺陣列、混入別的 workflow／event）→ exit 2，不猜。
 *
 * PD-23 之後非 merge-ready 的 PR run，verify-local 不求值、jobs API 回的名稱是
 * 原始表達式而不是 `verify-local`；這些 run 記在 `runsWithoutJob`，不是樣本、也不會消失。
 *
 * ## 跑法
 *
 *     node scripts/check-ci-queue-slo.mjs                          # 預設 verify-local
 *     node scripts/check-ci-queue-slo.mjs --job verify-agent-bridge
 *     node scripts/check-ci-queue-slo.mjs --threshold 1200 --since 2026-10-01 --json
 *
 * exit 0 = p90 在門檻內，1 = 超過或有 job 拿不到 runner，2 = 量不到
 * （樣本不足／沒有 self-hosted 樣本／判斷不了 runner 池）。
 *
 * **量不到回 2 不回 0**：「量不到」跟「量過而且合格」必須長得不一樣，
 * 否則這支會在 CI 完全沒跑、或量錯對象的時候給出綠燈。
 */
import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { argv } from 'node:process'
import { fileURLToPath } from 'node:url'

// 預設是開發機的 Homebrew 路徑。**在別的環境跑一定要設 `GH_BIN`**——
// hosted runner 的 gh 在 PATH 上（`.github/workflows/ci-queue-slo.yml` 設成 `gh`），
// 沒設的話會 spawn 失敗，而那個失敗看起來像「量不到」而不是「工具壞了」。
const GH = process.env.GH_BIN || '/opt/homebrew/bin/gh'
const REPOSITORY = 'qw2811569/portfolio-dashboard'

/** self-hosted heavy job 的共用處置。超過門檻時印給被叫醒的人看。 */
const SELF_HOSTED_REMEDY =
  '佇列深度＝單一 pool 的吞吐上限。查 `gh run list --status queued` 確認深度；' +
  '處置是加 self-hosted 容量或縮短 verify:local（docs/decisions/2026-10-04-ci-step-budgets.md），' +
  '不是放寬本門檻。' +
  '若 hosted 額度用盡，將 repo variable CI_HOSTED_AVAILABLE 設為 false（或刪除），' +
  '讓 PR detect-paths／pr-scope 使用 [self-hosted, jcv-code-dev-ci]，再重跑失敗的 PR workflows；免 hosted 額度。' +
  'dispatch runner=self-hosted 也可單次覆寫 detect-paths。' +
  'hosted 額度恢復後，將 CI_HOSTED_AVAILABLE 設為 true，讓 PR detect-paths／pr-scope 回到 hosted；' +
  '這只切換 light jobs，verify-local／verify-agent-bridge 仍在 self-hosted，不會解除 heavy pool 排隊。'

/**
 * 每個受監控 job 的門檻、依賴與處置。新增 job 就在這裡加一列。
 *
 * **只收 self-hosted 的 job。** hosted job 結構上不會排隊，量它就是 #1064。
 * `needs` 必須與 `.github/workflows/ci.yml` 該 job 的 `needs` 一致（測試守）。
 *
 * 門檻 1800 秒（30:00）：約等於一支 `verify:local` 的時長（#1064：每支 25–30 分鐘）。
 * p90 超過它＝常態下前面至少排著一整支 heavy job。這是**依 self-hosted 現實
 * 起算的初值、待線上實測校準**；校準只能依同口徑實測，不得為了讓它綠而放寬。
 */
export const WATCHED = Object.freeze({
  'verify-static': Object.freeze({
    thresholdSeconds: 1800,
    needs: Object.freeze(['detect-paths']),
    baseline:
      '本口徑（self-hosted、起點＝依賴完成、排除 skipped）原 verify-local 2026-10-01 起實測 p50 3:18 · p90 59:59 · max 94:18 / 39 樣本' +
      '（2026-10-16 量）；2026-08-30 單點 run 建立→開始 3:05:00、佇列一度 16 深（#1064）；拆三段後個別重基線',
    remedy: SELF_HOSTED_REMEDY,
  }),
  'verify-tests': Object.freeze({
    thresholdSeconds: 1800,
    needs: Object.freeze(['detect-paths']),
    baseline:
      '本口徑（self-hosted、起點＝依賴完成、排除 skipped）原 verify-local 2026-10-01 起實測 p50 3:18 · p90 59:59 · max 94:18 / 39 樣本' +
      '（2026-10-16 量）；2026-08-30 單點 run 建立→開始 3:05:00、佇列一度 16 深（#1064）；拆三段後個別重基線',
    remedy: SELF_HOSTED_REMEDY,
  }),
  'verify-browser': Object.freeze({
    thresholdSeconds: 1800,
    needs: Object.freeze(['detect-paths']),
    baseline:
      '本口徑（self-hosted、起點＝依賴完成、排除 skipped）原 verify-local 2026-10-01 起實測 p50 3:18 · p90 59:59 · max 94:18 / 39 樣本' +
      '（2026-10-16 量）；2026-08-30 單點 run 建立→開始 3:05:00、佇列一度 16 深（#1064）；拆三段後個別重基線',
    remedy: SELF_HOSTED_REMEDY,
  }),
  'verify-agent-bridge': Object.freeze({
    thresholdSeconds: 1800,
    needs: Object.freeze(['detect-paths']),
    baseline:
      '本口徑（排除 skipped）2026-10-01 起實測 p50 4:17 · p90 55:49 · max 113:47 / 19 樣本（2026-10-16 量，未達 20 樣本門檻）；' +
      '與 verify-static／verify-tests／verify-browser 共用 self-hosted heavy pool',
    remedy: SELF_HOSTED_REMEDY,
  }),
})

export const DEFAULT_JOBS = Object.freeze(['verify-static', 'verify-tests', 'verify-browser'])
export const DEFAULT_JOB = 'verify-static'

/** GitHub-hosted runner 在 jobs API 的 `runner_group_name`。 */
const HOSTED_RUNNER_GROUP = 'GitHub Actions'

/**
 * 這支 job 跑在哪個 runner 池：`self-hosted`／`hosted`／`unknown`。
 *
 * 依據是 jobs API 的 `labels`（`runs-on` 求值後的 requested labels），不是
 * 重新求值 workflow YAML。已起跑且有 `runner_group_name` 時再交叉檢查一次：
 * labels 說 self-hosted 卻被 GitHub hosted group 接走（或反過來）＝資料矛盾，
 * 回 `unknown`，由呼叫端 fail closed。
 * @param {{labels?: unknown, started_at?: string|null, runner_group_name?: string|null}} entry
 * @returns {'self-hosted'|'hosted'|'unknown'}
 */
export function runnerPool(entry) {
  const labels = entry.labels
  if (!Array.isArray(labels) || labels.length === 0) return 'unknown'
  const requested = labels.includes('self-hosted') ? 'self-hosted' : 'hosted'
  if (entry.started_at && entry.runner_group_name) {
    const actual = entry.runner_group_name === HOSTED_RUNNER_GROUP ? 'hosted' : 'self-hosted'
    if (actual !== requested) return 'unknown'
  }
  return requested
}

/**
 * 排隊起點（epoch ms）：max(job.created_at, 每個依賴 job 的 completed_at)。
 * 任何一個錨點缺漏就回 NaN——「量不到」，不退回 run.created_at 硬算。
 * @param {{created_at?: string|null}} entry
 * @param {{name: string, completed_at?: string|null}[]} siblings 同一個 run 的 jobs
 * @param {readonly string[]} needs
 */
export function queueStartMs(entry, siblings, needs) {
  const anchors = [Date.parse(entry.created_at ?? '')]
  for (const dependency of needs) {
    const upstream = siblings.find((candidate) => candidate.name === dependency)
    anchors.push(Date.parse(upstream?.completed_at ?? ''))
  }
  return anchors.some((value) => !Number.isFinite(value)) ? NaN : Math.max(...anchors)
}

export const MIN_SAMPLES = 20

/** 被量的 job 所在的 workflow。只掃它的 run，別的 workflow 不得吃掉 `--limit`。 */
export const CI_WORKFLOW = '.github/workflows/ci.yml'
/** `--limit` 上限：單次最多掃 1000 個 run（10 頁 + 每 run 一次 jobs 呼叫）。 */
export const MAX_LIMIT = 1000
const PER_PAGE = 100

/** API 回應形狀不對：量不到，exit 2。 */
export class ApiShapeError extends Error {}

/**
 * 依建立時間新到舊分頁收 CI workflow 的 pull_request run。
 *
 * - 掃到 `limit` 筆、或某頁不滿（窗口已盡）為止；`truncated` = 到上限時還有更舊的 run。
 * - 跨頁重複以 run id 防重並計數（分頁期間新 run 插入會把上一頁最後一筆推到下一頁）。
 * - 每筆必須是 `CI_WORKFLOW` 的 `pull_request` run，否則 `ApiShapeError`。
 * - 回傳依 created_at 新到舊、id 大到小穩定排序。
 * @param {(page: number, perPage: number) => any} fetchPage
 * @param {{limit: number}} options
 */
export function collectRuns(fetchPage, { limit }) {
  const perPage = Math.min(limit, PER_PAGE)
  /** @type {Map<number, any>} */
  const byId = new Map()
  let duplicateRuns = 0
  let exhausted = false
  const maxPages = Math.ceil(MAX_LIMIT / PER_PAGE) + 2
  for (let page = 1; byId.size < limit; page += 1) {
    if (page > maxPages) throw new ApiShapeError(`分頁超過 ${maxPages} 頁仍未結束`)
    const payload = fetchPage(page, perPage)
    const list = payload?.workflow_runs
    if (!Array.isArray(list)) throw new ApiShapeError(`runs 第 ${page} 頁缺 workflow_runs 陣列`)
    for (const run of list) {
      if (!Number.isSafeInteger(run?.id) || !Number.isFinite(Date.parse(run?.created_at ?? ''))) {
        throw new ApiShapeError(`runs 第 ${page} 頁有缺 id／created_at 的 run`)
      }
      if (run.path !== CI_WORKFLOW || run.event !== 'pull_request') {
        throw new ApiShapeError(
          `runs 第 ${page} 頁混入 ${run.path ?? '?'}／${run.event ?? '?'} 的 run ${run.id}`
        )
      }
      if (byId.has(run.id)) duplicateRuns += 1
      else byId.set(run.id, run)
    }
    if (list.length < perPage) {
      exhausted = true
      break
    }
  }
  const sorted = [...byId.values()].sort(
    (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id
  )
  const runs = sorted.slice(0, limit)
  return { runs, duplicateRuns, truncated: sorted.length > limit || !exhausted }
}

function parseArgs() {
  const argv = process.argv.slice(2)
  const value = (flag, fallback) => {
    const index = argv.indexOf(flag)
    return index === -1 ? fallback : argv[index + 1]
  }
  const jobs = []
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--job' && argv[i + 1]) {
      for (const name of argv[i + 1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean))
        jobs.push(name)
      i += 1
    }
  }
  const targets = jobs.length > 0 ? jobs : [...DEFAULT_JOBS]
  const rawThreshold = value('--threshold', undefined)
  return {
    jobs: targets,
    explicitThreshold: rawThreshold === undefined ? undefined : Number(rawThreshold),
    since: value('--since', null),
    limit: value('--limit', '100'),
    json: argv.includes('--json'),
  }
}

function gh(args) {
  const result = spawnSync(GH, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (result.status !== 0) {
    throw new ApiShapeError(
      `gh ${args.slice(0, 3).join(' ')} … failed:\n${result.error?.message ?? ''}${result.stderr || result.stdout || ''}`
    )
  }
  try {
    return JSON.parse(result.stdout)
  } catch {
    throw new ApiShapeError(`gh ${args.slice(0, 2).join(' ')} 回的不是 JSON`)
  }
}

/**
 * CI workflow 最近的 pull_request runs（分頁、防重、上限）。
 * @param {{since: string|null, limit: number}} options
 */
function recentRuns({ since, limit }) {
  const workflowFile = CI_WORKFLOW.split('/').pop()
  return collectRuns(
    (page, perPage) => {
      const query = [
        `per_page=${perPage}`,
        `page=${page}`,
        'event=pull_request',
        since ? `created=>=${since}` : null,
      ]
        .filter(Boolean)
        .join('&')
      return gh(['api', `repos/${REPOSITORY}/actions/workflows/${workflowFile}/runs?${query}`])
    },
    { limit }
  )
}

/**
 * 線性內插的百分位。排序後取 `p` 分位。
 *
 * 用內插而不是「取第 ceil(p*n) 個」：樣本少的時候後者會跳很大一階，
 * 讓「是不是過門檻」變成看樣本數而不是看實際延遲。
 * @param {number[]} values
 * @param {number} p 0..1
 */
export function percentile(values, p) {
  if (values.length === 0) return NaN
  const sorted = [...values].sort((a, b) => a - b)
  if (sorted.length === 1) return sorted[0]
  const position = (sorted.length - 1) * p
  const lower = Math.floor(position)
  const upper = Math.ceil(position)
  if (lower === upper) return sorted[lower]
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower)
}

export function formatSeconds(seconds) {
  if (!Number.isFinite(seconds)) return 'n/a'
  const total = Math.round(seconds)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

function main() {
  try {
    measure()
  } catch (error) {
    if (!(error instanceof ApiShapeError)) throw error
    console.error(
      `check-ci-queue-slo: GitHub API 回應不能用（${error.message}）——量不到，不是合格，也不是 p90 紅。`
    )
    process.exit(2)
  }
}

function measure() {
  const { jobs, explicitThreshold, since, limit: rawLimit, json } = parseArgs()
  const limit = Number(rawLimit)
  if (
    !/^\d+$/.test(String(rawLimit)) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > MAX_LIMIT
  ) {
    console.error(
      `check-ci-queue-slo: --limit 必須是 1..${MAX_LIMIT} 的整數（收到 ${JSON.stringify(rawLimit)}）。`
    )
    process.exit(2)
  }

  for (const job of jobs) {
    const watched = WATCHED[job]
    const threshold = explicitThreshold ?? (watched ? watched.thresholdSeconds : NaN)
    if (!Number.isFinite(threshold)) {
      console.error(
        `check-ci-queue-slo: "${job}" 不在受監控清單裡（${Object.keys(WATCHED).join(', ')}），` +
          '要量它請明確傳 --threshold <秒>。'
      )
      process.exit(2)
    }
  }

  const { runs, duplicateRuns, truncated } = recentRuns({ since, limit })
  const runJobs = runs.map((run) => {
    const payload = gh(['api', `repos/${REPOSITORY}/actions/runs/${run.id}/jobs?per_page=100`])
    if (!Array.isArray(payload?.jobs))
      throw new ApiShapeError(`run ${run.id} 的 jobs 回應缺 jobs 陣列`)
    if (Number.isFinite(payload.total_count) && payload.total_count > payload.jobs.length) {
      throw new ApiShapeError(`run ${run.id} 的 jobs 超過一頁（${payload.total_count}）`)
    }
    return { run, siblings: payload.jobs }
  })

  const results = []
  let hasFail = false
  let hasUnmeasurable = false
  const single = jobs.length === 1

  for (const job of jobs) {
    const watched = WATCHED[job]
    const threshold = explicitThreshold ?? (watched ? watched.thresholdSeconds : NaN)
    const needs = watched ? watched.needs : []
    /** @type {{run: number, waited: number}[]} */
    const samples = []
    /** @type {{run: number, conclusion: string}[]} */
    const neverStarted = []
    /** @type {number[]} labels 缺漏或互相矛盾、判斷不了池的 run */
    const unclassified = []
    /** @type {number[]} 有起跑但找不到依賴錨點的 run */
    const unanchored = []
    /** @type {number[]} started 早於排隊起點或時間戳讀不了：資料矛盾，fail closed */
    const invalidWait = []
    let hostedSkipped = 0
    let skipped = 0
    let runsWithoutJob = 0
    let cancelledSamples = 0
    let pending = 0

    for (const { run, siblings } of runJobs) {
      if (!siblings.some((entry) => entry.name === job)) runsWithoutJob += 1
      for (const entry of siblings) {
        if (entry.name !== job) continue
        if (entry.conclusion === 'skipped') {
          skipped += 1
          continue
        }
        const pool = runnerPool(entry)
        if (pool === 'unknown') {
          unclassified.push(run.id)
          continue
        }
        if (pool === 'hosted') {
          hostedSkipped += 1
          continue
        }
        if (!entry.started_at) {
          const conclusion = entry.conclusion ?? entry.status ?? 'unknown'
          if (conclusion === 'failure' || conclusion === 'timed_out') {
            neverStarted.push({ run: run.id, conclusion })
          } else if (entry.status === 'queued' || entry.status === 'in_progress') {
            pending += 1
          }
          continue
        }
        const start = queueStartMs(entry, siblings, needs)
        if (!Number.isFinite(start)) {
          unanchored.push(run.id)
          continue
        }
        const waited = (Date.parse(entry.started_at) - start) / 1000
        if (!Number.isFinite(waited) || waited < 0) {
          invalidWait.push(run.id)
          continue
        }
        samples.push({ run: run.id, waited })
        if (entry.conclusion === 'cancelled') cancelledSamples += 1
      }
    }

    const waits = samples.map((s) => s.waited)
    const result = {
      job,
      workflow: CI_WORKFLOW,
      event: 'pull_request',
      pool: 'self-hosted',
      queueStart: `max(job.created_at, needs[${needs.join(',')}].completed_at)`,
      thresholdSeconds: threshold,
      samples: waits.length,
      hostedSkipped,
      skipped,
      unclassified: unclassified.length,
      unanchored: unanchored.length,
      neverStarted: neverStarted.length,
      invalidWait: invalidWait.length,
      cancelledSamples,
      pending,
      runsScanned: runs.length,
      runsWithoutJob,
      duplicateRuns,
      limit,
      truncated,
      windowNewest: runs[0]?.created_at ?? null,
      windowOldest: runs.at(-1)?.created_at ?? null,
      p50: percentile(waits, 0.5),
      p90: percentile(waits, 0.9),
      max: waits.length ? Math.max(...waits) : NaN,
      since,
    }
    results.push(result)

    if (neverStarted.length > 0) {
      console.error(
        `check-ci-queue-slo: ${job} 有 ${neverStarted.length} 次在 self-hosted 上` +
          '**完全沒有起跑**就結束（拿不到 runner）。這不是排隊慢，是拿不到資源——' +
          'runner 離線、被移除，或 job 在佇列裡等到逾時。'
      )
      for (const { run, conclusion } of neverStarted.slice(0, 10)) {
        console.error(`  ✗ run ${run} — conclusion=${conclusion}, 無 started_at`)
      }
      if (watched) console.error(`  · 處置：${watched.remedy}`)
      hasFail = true
      continue
    }
    if (unclassified.length > 0) {
      console.error(
        `check-ci-queue-slo: ${job} 有 ${unclassified.length} 個 job 的 labels 缺漏或與 ` +
          'runner group 矛盾，判斷不了它跑在哪個 runner 池——不猜，fail closed。' +
          `（run ${unclassified.slice(0, 10).join(', ')}）`
      )
      hasUnmeasurable = true
      continue
    }
    if (invalidWait.length > 0) {
      console.error(
        `check-ci-queue-slo: ${job} 有 ${invalidWait.length} 個 job 的 started_at 早於排隊起點或讀不了——` +
          `資料矛盾，不丟掉也不猜，fail closed。（run ${invalidWait.slice(0, 10).join(', ')}）`
      )
      hasUnmeasurable = true
      continue
    }
    if (waits.length === 0 && hostedSkipped > 0) {
      console.error(
        `check-ci-queue-slo: ${job} 沒有任何 self-hosted 樣本（${hostedSkipped} 個都跑在 hosted）。` +
          'hosted job 結構上不會排隊，量它只會得到假綠燈（#1064）。' +
          '被量的 job 搬了 runs-on 的話，改量真正跑在 self-hosted 的 job。'
      )
      hasUnmeasurable = true
      continue
    }

    const notes =
      (waits.length === 0 ? '（沒有任何 self-hosted 樣本）' : '') +
      (skipped ? `排除 skipped ${skipped} 個。` : '') +
      (unanchored.length
        ? `另有 ${unanchored.length} 個樣本找不到依賴 job（${needs.join(', ')}）的完成時間，已排除。`
        : '') +
      `掃了 ${runs.length} 個 CI pull_request run（${runs.at(-1)?.created_at ?? 'n/a'} ～ ${runs[0]?.created_at ?? 'n/a'}），` +
      `${runsWithoutJob} 個沒有 ${job}（未求值／deferred）。` +
      (truncated ? `已到 --limit ${limit} 上限，更舊的 run 沒掃。` : '')
    if (waits.length < MIN_SAMPLES) {
      console.error(
        `check-ci-queue-slo: ${job} 只有 ${waits.length} 個 self-hosted 樣本（需要 ${MIN_SAMPLES}）——` +
          `判斷不了。這是「量不到」，不是「合格」。${notes}`
      )
      hasUnmeasurable = true
      continue
    }

    const excluded =
      (hostedSkipped ? `；排除 hosted ${hostedSkipped} 個` : '') +
      (skipped ? `；排除 skipped ${skipped} 個` : '') +
      (unanchored.length ? `；排除找不到依賴 job 錨點 ${unanchored.length} 個` : '')
    const line =
      `check-ci-queue-slo: ${job} 排隊 p50 ${formatSeconds(result.p50)} · ` +
      `p90 ${formatSeconds(result.p90)} · max ${formatSeconds(result.max)} ` +
      `（${waits.length} 個 self-hosted pull_request 樣本${excluded}，門檻 ${formatSeconds(threshold)}；` +
      `掃 ${runs.length} 個 CI run ${result.windowOldest} ～ ${result.windowNewest}${truncated ? '，已到 --limit 上限' : ''}）`

    if (result.p90 > threshold) {
      console.error(`${line}\n  ✗ p90 超過門檻。`)
      if (watched) {
        console.error(`  · 基準：${watched.baseline}`)
        console.error(`  · 處置：${watched.remedy}`)
      }
      hasFail = true
      continue
    }
    const say = json ? console.error : console.log
    say(line)
    if (watched) say(`  ✓ 目標達成（基準 ${watched.baseline}）`)
  }

  if (json) {
    const payload = single
      ? results[0]
      : { workflow: CI_WORKFLOW, event: 'pull_request', pool: 'self-hosted', jobs: results }
    console.log(JSON.stringify(payload, null, 2))
  }
  if (hasFail) process.exit(1)
  if (hasUnmeasurable) process.exit(2)
}

// import 進來只拿 helper，不要順便打 GitHub API（測試會被網路綁架，
// 而且 `check-research-reviews` 同型的 run-guard 缺失今天才修過一次）。
const invokedDirectly = (() => {
  try {
    return realpathSync(argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()

if (invokedDirectly) main()
