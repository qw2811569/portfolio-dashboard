// @ts-check
/**
 * podcast-cron-history.mjs
 *
 * Per R1 self-review S4 fix:
 * - Computes recentL3Failures by scanning past N days of run.log.jsonl
 *   across all docs/podcast/YYYY-MM-DD/ directories.
 *
 * Used by podcast-cron.mjs to pipe into notifyForRun() so L3 escalation
 * after 2 consecutive failures actually fires.
 */
import { readdir, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'

/**
 * @param {string} podcastDir
 * @param {number} lookbackDays
 */
export async function readRecentRunLogs(podcastDir, lookbackDays = 14) {
  if (!existsSync(podcastDir)) return []
  const entries = await readdir(podcastDir, { withFileTypes: true })
  const days = entries
    .filter((e) => e.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(e.name))
    .map((e) => e.name)
    .sort()
    .reverse()
    .slice(0, lookbackDays)

  const all = []
  for (const day of days) {
    const logPath = path.join(podcastDir, day, 'run.log.jsonl')
    if (!existsSync(logPath)) continue
    try {
      const raw = await readFile(logPath, 'utf8')
      for (const line of raw.split('\n').filter(Boolean)) {
        try {
          all.push(JSON.parse(line))
        } catch {
          // skip malformed
        }
      }
    } catch {
      // skip unreadable
    }
  }
  return all
}

/**
 * Count consecutive calendar days whose latest attempt was L3 (or worse),
 * most recent day first. Multiple retries on one day are one outcome: the
 * newest attempt for that day wins.
 *
 * @param {Array<{level?:string, as_of?:string, attempt_id?:string, run_id?:string}>} logs
 */
export function countConsecutiveL3OrWorse(logs) {
  // E-#140 (refactor for correctness + clarity):
  //
  // 1. Sort newest-first by (as_of, attempt_id) so the HEAD of each day bucket
  //    is the terminal verdict for that day.
  // 2. Bucket by calendar day — a day with three retry rows still counts as
  //    ONE consecutive failure day (this is the pre-existing fix from the prior
  //    sweep; kept here with explicit bucket semantics).
  // 3. Count L3/L4/BLOCK days until the first day whose terminal verdict is
  //    L0/L1/L2. Mixed same-day outcomes (retry-success-after-failure) are
  //    decided by the LAST attempt, not the first — a day that recovered to
  //    L0 is NOT an L3 day.
  const sorted = sortRunsByRecencyDesc(logs)
  const days = []
  const seen = new Set()
  for (const [index, e] of sorted.entries()) {
    const compactDay = String(e?.attempt_id || e?.run_id || '').match(/^(\d{4})(\d{2})(\d{2})/)
    const isoDay = String(e?.as_of || '').match(/^(\d{4}-\d{2}-\d{2})/)?.[1]
    const day =
      (compactDay ? `${compactDay[1]}-${compactDay[2]}-${compactDay[3]}` : isoDay) ||
      `undated-${index}`
    if (seen.has(day)) continue
    seen.add(day)
    days.push({ day, level: e?.level })
  }

  let count = 0
  for (const { level } of days) {
    if (level === 'L3' || level === 'L4' || level === 'BLOCK') {
      count += 1
    } else {
      break
    }
  }
  return count
}

/**
 * @param {string} podcastDir
 * @param {{ lookbackDays?: number }} [opts]
 */
export async function computeRecentL3Failures(podcastDir, opts = {}) {
  const logs = await readRecentRunLogs(podcastDir, opts.lookbackDays || 14)
  return countConsecutiveL3OrWorse(logs)
}

/**
 * Project a raw run.log.jsonl entry into the compact `last_5_runs` shape
 * defined by schemas/podcast-cron-health.schema.json. Pure — no I/O.
 *
 * @param {Record<string, any>} entry
 * @returns {{ run_id: string, attempt_id: string, level: string, verdict: string, duration_s: number, as_of: string }}
 */
export function toRunSummary(entry) {
  // Per memory feedback_number_null_zero_trap: guard before Number() coerce.
  const durationRaw = entry?.duration_s
  const duration_s =
    durationRaw == null || Number.isNaN(Number(durationRaw)) ? 0 : Number(durationRaw)
  return {
    run_id: typeof entry?.run_id === 'string' ? entry.run_id : '',
    attempt_id: typeof entry?.attempt_id === 'string' ? entry.attempt_id : '',
    level: typeof entry?.level === 'string' ? entry.level : '',
    verdict: typeof entry?.verdict === 'string' ? entry.verdict : '',
    duration_s,
    as_of: typeof entry?.as_of === 'string' ? entry.as_of : '',
  }
}

/**
 * Sort raw run-log entries newest-first.
 *
 * Sort by `as_of` desc with `attempt_id` as a stable tiebreaker so two runs in
 * the same minute (a01/a02) keep a deterministic order even if `as_of` ties.
 * Pure — does not mutate the input.
 *
 * Tiebreak (#1421): every entry gets its own sort key up front and the
 * comparator only compares keys lexicographically — it never switches rules
 * based on the pair, so the order is a total preorder (transitive) and the
 * output does not depend on input order. The attempt sequence has no upper
 * bound (plan §4.3), so it is compared as an exact decimal (a100 is newer than
 * a99). On equal `as_of` the buckets come out in a fixed order:
 *   1. valid — run_id string desc → sequence value desc → raw string desc
 *      (a01 vs a001 tie on value; the raw string breaks it).
 *   2. invalid — `attempt_id` is a string not matching `<run_id>-a<digits>`;
 *      raw string desc.
 *   3. missing — `attempt_id` absent, empty or not a string; tied.
 * Valid ids come first so a malformed id can never take the "newest attempt"
 * slot from a real one (streak and last_5_runs read that slot).
 * Compatibility: an invalid id no longer keeps its old whole-string position
 * relative to valid ids (e.g. `garbage` used to sort before them, a
 * digit-leading invalid id used to land between them); it now always sorts
 * after every valid id with the same `as_of`.
 *
 * @param {Array<Record<string, any>>} logs
 */
export function sortRunsByRecencyDesc(logs) {
  return logs
    .map((entry) => ({ entry, key: recencySortKey(entry) }))
    .sort((a, b) => compareRecencyKeys(a.key, b.key))
    .map(({ entry }) => entry)
}

const ATTEMPT_ID_RE = /^(.*)-a(\d+)$/

/** Bucket ranks in output order (ascending rank = earlier). */
const ATTEMPT_BUCKET_VALID = 0
const ATTEMPT_BUCKET_INVALID = 1
const ATTEMPT_BUCKET_MISSING = 2

/**
 * Per-entry sort key; depends on this entry only. Unused fields stay at their
 * neutral value so every key has the same shape.
 *
 * @param {Record<string, any>} entry
 * @returns {{ asOf: string, bucket: number, runId: string, seqLen: number, seq: string, raw: string }}
 */
function recencySortKey(entry) {
  const asOf = `${entry?.as_of || ''}`
  const id = entry?.attempt_id
  if (typeof id !== 'string' || id === '') {
    return { asOf, bucket: ATTEMPT_BUCKET_MISSING, runId: '', seqLen: 0, seq: '', raw: '' }
  }
  const m = id.match(ATTEMPT_ID_RE)
  if (!m) {
    return { asOf, bucket: ATTEMPT_BUCKET_INVALID, runId: '', seqLen: 0, seq: '', raw: id }
  }
  // Exact decimal without Number/BigInt: strip leading zeros, compare length
  // then digits. No precision ceiling.
  const seq = m[2].replace(/^0+(?=\d)/, '')
  return { asOf, bucket: ATTEMPT_BUCKET_VALID, runId: m[1], seqLen: seq.length, seq, raw: id }
}

/**
 * Lexicographic compare of two keys, newest first:
 * asOf desc → bucket asc → runId desc → seqLen desc → seq desc → raw desc.
 *
 * @param {ReturnType<typeof recencySortKey>} a
 * @param {ReturnType<typeof recencySortKey>} b
 */
function compareRecencyKeys(a, b) {
  if (a.asOf !== b.asOf) return a.asOf < b.asOf ? 1 : -1
  if (a.bucket !== b.bucket) return a.bucket - b.bucket
  if (a.runId !== b.runId) return a.runId < b.runId ? 1 : -1
  if (a.seqLen !== b.seqLen) return b.seqLen - a.seqLen
  if (a.seq !== b.seq) return a.seq < b.seq ? 1 : -1
  if (a.raw !== b.raw) return a.raw < b.raw ? 1 : -1
  return 0
}

/**
 * Collect the most recent N *full* run-log entries across all day dirs,
 * newest first. Used by the dashboard's View 2 so it shows true cross-day
 * history (version + quality_gate columns intact), not just the latest day's
 * attempts (per 2026-06-05 decision §D3).
 *
 * Design: scan day dirs (run logs are the source of truth) rather than
 * maintaining a separate mutable rolling-history file.
 *
 * @param {string} podcastDir
 * @param {{ limit?: number, lookbackDays?: number }} [opts]
 * @returns {Promise<Array<Record<string, any>>>}
 */
export async function collectRecentRunEntries(podcastDir, opts = {}) {
  const limit = opts.limit || 5
  const logs = await readRecentRunLogs(podcastDir, opts.lookbackDays || 14)
  return sortRunsByRecencyDesc(logs).slice(0, limit)
}

/**
 * Collect the most recent N run *summaries* (compact `last_5_runs` shape) across
 * all day dirs, newest first. Written into the health JSON by the cron.
 *
 * @param {string} podcastDir
 * @param {{ limit?: number, lookbackDays?: number }} [opts]
 * @returns {Promise<Array<ReturnType<typeof toRunSummary>>>}
 */
export async function collectRecentRuns(podcastDir, opts = {}) {
  const entries = await collectRecentRunEntries(podcastDir, opts)
  return entries.map(toRunSummary)
}
