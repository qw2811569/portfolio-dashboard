// @ts-check
/**
 * podcast-cron-notify.mjs
 *
 * Per plan v0.2 §7.2 + Codex R1 pushback合併方案:
 *   - L1 SOURCE_DEGRADED → silent
 *   - L2 DATA_PARTIAL → 累積 ≤ 1 則,錄製日前一次摘要
 *   - L3 STALE_HOLD → 每週 ≤ 1 則,連 2 次惡化才即時 escalate
 *   - L4 / BLOCK → 立即 issue + dedupe
 *   - Quality Gate trip(非 group catalyst) → 即時 issue
 *
 * dedupe key: `podcast-cron:<level>:<failure_signature>:<YYYYwwd>`
 *   - failure_signature = sha1(level + sorted_failed_sources + sorted_failed_fields)[:8]
 *   - YYYYww = ISO week, d = day-of-week (1-7)
 *
 * Side effects:
 *   - shell out to `gh issue create` for active notifications
 *   - check existing open issues for dedupe match (idempotent)
 *
 * Per memory feedback_codex_forgets_tscheck_directive: @ts-check directive at top.
 * Per memory feedback_number_null_zero_trap: explicit null guards.
 */
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileP = promisify(execFile)
const GH_BIN = process.env.GH_BIN || '/opt/homebrew/bin/gh'

/* ───────── ISO week + day ───────── */

/**
 * @param {Date} d
 * @returns {{ year: number, week: number, dow: number }}
 */
export function isoWeekParts(d) {
  // ISO week: Thursday determines year. day-of-week 1-7 (Mon-Sun).
  const target = new Date(d.valueOf())
  const dow = (target.getUTCDay() + 6) % 7 // 0=Mon
  target.setUTCDate(target.getUTCDate() - dow + 3)
  const firstThursday = target.valueOf()
  target.setUTCMonth(0, 1)
  if (target.getUTCDay() !== 4) {
    target.setUTCMonth(0, 1 + ((4 - target.getUTCDay()) + 7) % 7)
  }
  const week = 1 + Math.ceil((firstThursday - target.valueOf()) / 604800000)
  return { year: target.getUTCFullYear(), week, dow: dow + 1 }
}

/**
 * @param {Date} d
 * @returns {string} YYYYWWD (e.g. 2026W221 = 2026 ISO week 22, Monday)
 */
export function isoWeekDayKey(d) {
  const { year, week, dow } = isoWeekParts(d)
  return `${year}W${String(week).padStart(2, '0')}${dow}`
}

/* ───────── Failure signature ───────── */

/**
 * @param {string} level
 * @param {string[]} failedSources
 * @param {string[]} failedFields
 */
export function failureSignature(level, failedSources, failedFields) {
  const canonical = [
    level,
    [...failedSources].sort().join(','),
    [...failedFields].sort().join(','),
  ].join('|')
  return createHash('sha1').update(canonical).digest('hex').slice(0, 8)
}

/**
 * @param {string} level
 * @param {string} signature
 * @param {Date} now
 */
export function buildDedupeKey(level, signature, now) {
  return `podcast-cron:${level}:${signature}:${isoWeekDayKey(now)}`
}

/* ───────── Notification gating per level ───────── */

/**
 * Decide whether this level + signature should fire an active notification
 * (vs silent or accumulate).
 *
 * @param {{
 *   level: 'L0'|'L1'|'L2'|'L3'|'L4'|'BLOCK',
 *   qualityGateTrip: boolean,
 *   qualityGateCatalystOnly: boolean,
 *   recentL3Failures: number,
 *   isRecordingDayPrev: boolean,
 * }} input
 * @returns {{ should_fire: boolean, mode: 'silent'|'accumulate'|'immediate'|'summary', reason: string }}
 */
export function decideNotificationMode(input) {
  // BLOCK / L4: always immediate
  if (input.level === 'BLOCK' || input.level === 'L4') {
    return { should_fire: true, mode: 'immediate', reason: `${input.level} requires immediate issue` }
  }
  // Quality Gate trip (non-catalyst): immediate
  if (input.qualityGateTrip && !input.qualityGateCatalystOnly) {
    return { should_fire: true, mode: 'immediate', reason: 'Quality Gate non-catalyst trip' }
  }
  // L3: weekly ≤ 1, escalate after 2 consecutive
  if (input.level === 'L3') {
    if (input.recentL3Failures >= 2) {
      return { should_fire: true, mode: 'immediate', reason: 'L3 ≥ 2 consecutive — escalate' }
    }
    return { should_fire: true, mode: 'accumulate', reason: 'L3 weekly summary' }
  }
  // L2: pre-recording-day summary
  if (input.level === 'L2') {
    if (input.isRecordingDayPrev) {
      return { should_fire: true, mode: 'summary', reason: 'L2 pre-recording-day summary' }
    }
    return { should_fire: false, mode: 'accumulate', reason: 'L2 accumulating' }
  }
  // L1: silent
  if (input.level === 'L1') {
    return { should_fire: false, mode: 'silent', reason: 'L1 source degraded' }
  }
  return { should_fire: false, mode: 'silent', reason: 'L0 no notification needed' }
}

/* ───────── GH integration ───────── */

/**
 * Check if an open issue already exists with the dedupe key in body.
 * @param {string} dedupeKey
 */
export async function findExistingIssue(dedupeKey) {
  try {
    const { stdout } = await execFileP(GH_BIN, [
      'issue',
      'list',
      '--label',
      'podcast-cron',
      '--state',
      'open',
      '--search',
      dedupeKey,
      '--json',
      'number,title,body',
      '--limit',
      '10',
    ])
    const issues = JSON.parse(stdout)
    return Array.isArray(issues)
      ? issues.find((i) => typeof i.body === 'string' && i.body.includes(dedupeKey))
      : null
  } catch (error) {
    // gh missing or auth fail → return null, caller logs but doesn't crash cron
    return null
  }
}

/**
 * Open a new GH issue with the dedupe key embedded.
 * @param {{ title: string, body: string, dedupeKey: string }} input
 */
export async function openIssue(input) {
  const fullBody = `${input.body}\n\n---\n_dedupe_key: \`${input.dedupeKey}\`_`
  try {
    const { stdout } = await execFileP(GH_BIN, [
      'issue',
      'create',
      '--label',
      'podcast-cron',
      '--title',
      input.title,
      '--body',
      fullBody,
    ])
    return { ok: true, output: stdout.trim() }
  } catch (error) {
    return {
      ok: false,
      output: '',
      error: String(error?.message || error),
    }
  }
}

/* ───────── High-level entry ───────── */

/**
 * Process a podcast-cron run.log entry → notification decision + side effect.
 *
 * @param {{
 *   logEntry: object,
 *   now: Date,
 *   recentL3Failures?: number,
 *   isRecordingDayPrev?: boolean,
 *   dryRun?: boolean,
 *   ghBin?: string,
 * }} input
 */
export async function notifyForRun(input) {
  const e = input.logEntry
  const level = String(e?.level || 'L0')
  const qg = e?.quality_gate || {}
  const qualityGateTrip = Array.isArray(qg.gates_failed) && qg.gates_failed.length > 0
  // Qwen R2 G2 — treat dryRun rows as "informational, do not fire" alongside
  // group-catalyst INFO. Without this filter the new daily_mutation_2sigma
  // gate would spam alerts on day-1 of its staged rollout (Qwen R0 mitigation
  // 5 in PR #421). dryRun and catalyst still keep their distinct flags in the
  // row body — this just unifies their "should we fire?" semantics.
  const qualityGateCatalystOnly =
    qualityGateTrip &&
    qg.gates_failed.every((g) => g?.isGroupCatalyst === true || g?.isDryRun === true)
  const decision = decideNotificationMode({
    level: /** @type any */ (level),
    qualityGateTrip,
    qualityGateCatalystOnly,
    recentL3Failures: Number.isFinite(Number(input.recentL3Failures))
      ? Number(input.recentL3Failures)
      : 0,
    isRecordingDayPrev: !!input.isRecordingDayPrev,
  })

  const signature = failureSignature(
    level,
    Array.isArray(e?.sources_failed) ? e.sources_failed : [],
    Array.isArray(qg.gates_failed) ? qg.gates_failed.map((g) => g.gate) : []
  )
  const dedupeKey = buildDedupeKey(level, signature, input.now)

  const result = {
    level,
    decision,
    signature,
    dedupeKey,
    fired: false,
    deduped: false,
    error: null,
  }

  if (!decision.should_fire) return result
  if (input.dryRun) {
    result.fired = false
    return result
  }

  if (input.ghBin) {
    // allow override for tests
  }
  const existing = await findExistingIssue(dedupeKey)
  if (existing) {
    result.deduped = true
    result.existingIssueNumber = existing.number
    return result
  }

  const title = `[podcast-cron ${level}] ${decision.reason} — ${dedupeKey.slice(-12)}`
  const body =
    `## Podcast cron level ${level}\n\n` +
    `- run_id: \`${e?.run_id || 'unknown'}\`\n` +
    `- attempt_id: \`${e?.attempt_id || 'unknown'}\`\n` +
    `- as_of: ${e?.as_of || 'unknown'}\n` +
    `- duration_s: ${e?.duration_s ?? 'unknown'}\n` +
    `- sources_failed: ${JSON.stringify(e?.sources_failed || [])}\n` +
    `- quality_gate.gates_failed: ${JSON.stringify(qg.gates_failed || [])}\n` +
    `- mode: ${decision.mode}\n` +
    `- reason: ${decision.reason}`

  const openResult = await openIssue({ title, body, dedupeKey })
  if (!openResult.ok) {
    result.error = openResult.error
  } else {
    result.fired = true
    result.issueOutput = openResult.output
  }
  return result
}
