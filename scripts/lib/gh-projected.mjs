// @ts-check
/**
 * The only door between merge-pr and GitHub's raw answers (#1139).
 * Design: `.tmp/merge-pr-transient/discussion.md` — A (R4), B′／E′ (R6), C‴／C⁗ (R10–R14),
 * D⁗ module boundary (R20), schema language (R22), ghMutate output (R24). Codex R25: GO.
 *
 * merge-pr.mjs never sees a raw response. Each read is `readProjected(args, SCHEMA, clock, what)`:
 *   gh (read-only, bounded retry) → strict JSON (scripts/lib/strict-json-projection.mjs) → schema
 * and gets back a frozen object holding only declared, type-checked values. The single mutation,
 * `gh pr merge`, goes through `ghMutate`, which never retries and returns its raw output only to be
 * PRINTED. A guard test pins the export list below and keeps the raw-parsing names out of
 * merge-pr.mjs; that blocks accidents, not deliberate obfuscation (threat model, Codex R21).
 *
 * RETRY (reads only). One read is tried at most 4 times — first try, then after 5／15／30 s — and
 * only when the failed call's STDERR (never stdout) shows a recognised transient transport error:
 *   observed in incidents: `net/http: TLS handshake timeout` (#1136), `: connection reset by peer` (#1233)
 *   candidates:            `net/http: timeout awaiting response headers`, `: i/o timeout`,
 *                          `(HTTP 502|503|504)` and `gh: HTTP 502|503|504` (the two gh 2.95 forms)
 * A bare `503` or the word `EOF` is not enough. Rate limits (`rate limit exceeded`, `secondary rate
 * limit`, HTTP 429) are refused at once: they need header-aware waiting this tool does not do. A
 * plain 403 is NOT a rate limit — a ruleset read can 403 for plan reasons and must keep its cause.
 * Every attempt and every sleep spends the caller's single clock; a spawn is killed at the deadline.
 */
import { spawnSync } from 'node:child_process'

import {
  BudgetExhaustedError,
  GhLaunchError,
  GhPermanentError,
  MergePrReadError,
  PolicyConflictError,
  RateLimitedGhError,
  ResponseShapeError,
  TransientGhError,
} from './gh-read-errors.mjs'
import {
  BOOLEAN,
  CONTEXT_STRING,
  GRAPHQL_NAME,
  INT32,
  NULLABLE_STRING,
  SAFE_INT,
  SHA,
  STRING,
  TIMESTAMP,
  arrayOf,
  byTypename,
  enumOf,
  exactObj,
  graphqlEnvelope,
  nullable,
  obj,
  parseStrictJson,
  project,
} from './strict-json-projection.mjs'

export {
  BudgetExhaustedError,
  GhLaunchError,
  GhPermanentError,
  MergePrReadError,
  PolicyConflictError,
  RateLimitedGhError,
  ResponseShapeError,
  TransientGhError,
}

const GH = process.env.GH_BIN || 'gh'
const READ_MAX_BUFFER = 64 * 1024 * 1024
const MUTATE_MAX_BUFFER = 16 * 1024 * 1024

/**
 * Seconds to wait before the 2nd, 3rd, 4th attempt; tests set MERGE_PR_READ_RETRY_SLEEP_SECONDS. Read at call time,
 * not at import: a malformed value is a configuration error that merge-pr reports before any I/O (Codex R27), and
 * importing this module must never throw for it.
 * @returns {number[]}
 */
function retryDelaysSeconds() {
  const override = process.env.MERGE_PR_READ_RETRY_SLEEP_SECONDS
  if (override === undefined) return [5, 15, 30]
  const seconds = Number(override)
  if (override.trim() === '' || !Number.isFinite(seconds) || seconds < 0) {
    throw new Error(
      `MERGE_PR_READ_RETRY_SLEEP_SECONDS must be a non-negative number, got ${override}`
    )
  }
  return [seconds, seconds, seconds]
}

const RATE_LIMITED = [
  /rate limit exceeded/i,
  /secondary rate limit/i,
  /\(HTTP 429\)/,
  /(?:^|\s)gh: HTTP 429(?!\d)/m,
]
const TRANSIENT = [
  /net\/http: TLS handshake timeout/,
  /: connection reset by peer/,
  /net\/http: timeout awaiting response headers/,
  /: i\/o timeout/,
  /\(HTTP 50[234]\)/,
  /(?:^|\s)gh: HTTP 50[234](?!\d)/m,
]

/**
 * @typedef {object} ReadClock
 * @property {string} label            human description of the budget, e.g. "--wait 90 分鐘"
 * @property {() => number} remainingMs milliseconds left on the single command-wide deadline
 * @property {(seconds: number) => void} sleep blocks, cut short at the deadline
 */

/** @param {string} text */
function lastLine(text) {
  return (
    String(text)
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1) ?? ''
  )
}

/** @param {ReadClock} clock @param {string} what */
function budgetExhausted(clock, what) {
  return new BudgetExhaustedError(
    `整支命令的讀取預算（${clock.label}）在「${what}」時用完（budget exhausted）`
  )
}

/**
 * One read-only gh call with the bounded retry described in the file header.
 * @param {string[]} args @param {ReadClock} clock @param {string} what
 * @returns {string} stdout of the successful call
 */
function ghRead(args, clock, what) {
  const RETRY_DELAYS_SECONDS = retryDelaysSeconds()
  const attempts = RETRY_DELAYS_SECONDS.length + 1
  /** @type {string[]} */
  const transient = []
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0) clock.sleep(RETRY_DELAYS_SECONDS[attempt - 1])
    const remaining = clock.remainingMs()
    if (remaining <= 0) throw budgetExhausted(clock, what)
    const r = spawnSync(GH, args, {
      encoding: 'utf8',
      timeout: Math.ceil(remaining),
      maxBuffer: READ_MAX_BUFFER,
    })
    if (r.error) {
      const code = /** @type {NodeJS.ErrnoException} */ (r.error).code
      if (code === 'ETIMEDOUT') throw budgetExhausted(clock, what)
      if (code === 'ENOBUFS') {
        throw new ResponseShapeError(`${what}：回應超過 64 MB 上限，沒讀完不判`)
      }
      throw new GhLaunchError(`${what}：本機啟動 gh 失敗，不是網路問題（${r.error.message}）`)
    }
    if (r.status === 0) return r.stdout
    const stderr = r.stderr || ''
    const tail = lastLine(stderr) || '（沒有 stderr）'
    if (r.status === null) throw new GhPermanentError(`${what}：gh 被訊號 ${r.signal} 中止`)
    if (r.status === 4) throw new GhPermanentError(`${what}：gh 認證失敗（exit 4）：${tail}`)
    if (RATE_LIMITED.some((pattern) => pattern.test(stderr))) {
      throw new RateLimitedGhError(`${what}：被 GitHub 限流，稍後重跑（${tail}）`)
    }
    if (!TRANSIENT.some((pattern) => pattern.test(stderr))) {
      throw new GhPermanentError(`${what}：gh exit ${r.status}：${tail}`)
    }
    transient.push(tail)
    if (attempt + 1 < attempts) {
      process.stderr.write(
        `[merge-pr] ${what}：暫時性網路錯誤（第 ${attempt + 1} 次：${tail}），` +
          `${RETRY_DELAYS_SECONDS[attempt]} 秒後重試\n`
      )
    }
  }
  throw new TransientGhError(
    `「${what}」連續 ${attempts} 次暫時性網路錯誤（最後一次：${transient.at(-1)}）`
  )
}

/**
 * The only way merge-pr reads GitHub.
 * @param {string[]} args gh arguments of a READ-ONLY command
 * @param {import('./strict-json-projection.mjs').Schema} schema one of the schemas below
 * @param {ReadClock} clock
 * @param {string} what human label for messages
 * @returns {any} frozen projection
 */
export function readProjected(args, schema, clock, what) {
  return project(schema, parseStrictJson(ghRead(args, clock, what), what), what)
}

/**
 * The single mutation. Never retried. Output is kept whole (16 MB cap via maxBuffer); when the cap
 * or the timeout cut it, `outputComplete` is false and merge-pr prints no fragment as "the output".
 *
 * @param {string[]} args
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Readonly<{ status: number | null, timedOut: boolean, outputComplete: boolean, stdout: string, stderr: string }>}
 */
export function ghMutate(args, { timeoutMs } = {}) {
  /** @type {import('node:child_process').SpawnSyncOptionsWithStringEncoding} */
  const options = { encoding: 'utf8', maxBuffer: MUTATE_MAX_BUFFER }
  if (timeoutMs !== undefined) options.timeout = Math.max(1, Math.floor(timeoutMs))
  const r = spawnSync(GH, args, options)
  const code = r.error ? /** @type {NodeJS.ErrnoException} */ (r.error).code : undefined
  const launchFailed = Boolean(r.error) && code !== 'ETIMEDOUT' && code !== 'ENOBUFS'
  return Object.freeze({
    status: r.status,
    timedOut: code === 'ETIMEDOUT',
    outputComplete: !r.error,
    stdout: r.stdout || '',
    stderr: r.stderr || (launchFailed && r.error ? r.error.message : ''),
  })
}

// ── the response schemas ────────────────────────────────────────────────────────────────────────

/** `gh pr view --json headRefOid,baseRefName,headRefName,state,…` (first read) */
export const PR_VIEW = obj({
  headRefOid: SHA,
  baseRefName: STRING,
  headRefName: STRING,
  state: enumOf('OPEN', 'CLOSED', 'MERGED'),
})

/** `gh pr view --json headRefOid,baseRefOid` (identity tripwire while waiting) */
export const PR_IDENTITY = obj({ headRefOid: SHA, baseRefOid: SHA })

/** `gh pr view --json headRefOid,body,state,baseRefName` (lane source approval before submission) */
export const LANE_SOURCE = obj({
  headRefOid: SHA,
  body: STRING,
  state: STRING,
  baseRefName: STRING,
})

/**
 * `GET repos/…/commits/<sha>/check-runs` — wait and final verdict share it. `total_count` is read so the caller can
 * refuse a page that is not the whole list (it is declared last, so a wrong-typed run is reported before it).
 */
export const CHECK_RUNS = obj({
  check_runs: arrayOf(
    obj({
      id: SAFE_INT,
      name: STRING,
      status: STRING,
      conclusion: NULLABLE_STRING,
      started_at: TIMESTAMP,
      completed_at: TIMESTAMP,
      app: nullable(obj({ id: SAFE_INT })),
    })
  ),
  total_count: SAFE_INT,
})

/** `GET repos/…/commits/<sha>/status` — with `total_count` for the same completeness check as CHECK_RUNS */
export const COMBINED_STATUS = obj({
  statuses: arrayOf(
    obj({
      id: SAFE_INT,
      context: STRING,
      state: STRING,
      created_at: TIMESTAMP,
      updated_at: TIMESTAMP,
    })
  ),
  total_count: SAFE_INT,
})

/** `gh pr view --json headRefOid,mergeStateStatus` (re-read right before the verdict) */
export const MERGE_STATE = obj({ headRefOid: SHA, mergeStateStatus: STRING })

/** `gh pr view --json state,mergeCommit` (read-back after the single merge call) */
export const AFTER_MERGE = obj({
  state: enumOf('OPEN', 'CLOSED', 'MERGED'),
  mergeCommit: nullable(obj({ oid: SHA })),
})

/** @param {import('./strict-json-projection.mjs').Schema} node */
function connection(node) {
  return exactObj({ pageInfo: exactObj({ hasNextPage: BOOLEAN }), nodes: arrayOf(node) })
}

/**
 * The ruleset GraphQL query (C‴ precise projection): every level's key set is exact, both
 * connections carry `pageInfo` (merge-pr refuses `hasNextPage: true`), `enforcement` is one of
 * GitHub's three values, and a non-RequiredStatusChecks `parameters` may only carry `__typename`.
 */
export const RULESETS = graphqlEnvelope(
  exactObj({
    repository: exactObj({
      rulesets: connection(
        exactObj({
          enforcement: enumOf('ACTIVE', 'DISABLED', 'EVALUATE'),
          rules: connection(
            exactObj({
              parameters: nullable(
                byTypename(
                  {
                    RequiredStatusChecksParameters: exactObj({
                      __typename: GRAPHQL_NAME,
                      requiredStatusChecks: arrayOf(
                        exactObj({ context: CONTEXT_STRING, integrationId: nullable(INT32) })
                      ),
                    }),
                  },
                  exactObj({ __typename: GRAPHQL_NAME })
                )
              ),
            })
          ),
        })
      ),
    }),
  })
)
