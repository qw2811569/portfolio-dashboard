// Phase 2 — standalone chips correctness gate cron.
//
// Runs ~30 min after `collect-chips` (its own systemd timer). Reads the trailing
// daily snapshots, runs the 2σ mutation gate AND the cross-source FinMind
// reconcile in dryRun, and writes an observation artifact + a last-success
// marker. dryRun NEVER alerts (week 1-2 of observation) — promotion to a P1
// alert (dryRun:false) is a later PR once the artifact's mismatch rate is tuned.
//
// Runtime note: this is a standalone node script (like podcast-cron.mjs), NOT an
// API endpoint — a correctness gate is post-cron observability, and keeping it
// out of the user-facing API keeps failure attribution / journald / markers clean.
//
// INVARIANT (Codex review): `readRecentChipsSnapshots` skips missing days, so a
// today-missing snapshot silently falls back to yesterday. We require the newest
// snapshot's date to EQUAL today, else we SKIP (never report a green "all clear"
// over stale data).

import { mkdir, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { isMainModule } from './lib/is-main-module.mjs'

import { computeStartDateForTrailingWindow, todayTaipeiIso } from '../api/_lib/chips/build-record.js'
import { MARKET_CLOSED_DAY_REASON, provenClosedMarketStatus } from '../api/_lib/chips/market-closed-day.js'
import { deriveFinmindChipMetrics } from '../api/_lib/chips/finmind-cross-source.js'
import { queryFinMindDataset } from '../api/_lib/finmind-governor.js'
import {
  CHIPS_BASELINE_CALENDAR_DAYS,
  readRecentChipsSnapshots,
} from '../api/_lib/chips-snapshot-store.js'
import { readLastSuccess, writeLastSuccess } from '../api/_lib/last-success-store.js'
import { markCronFailure, markCronSuccess, readLastSuccessMarker } from '../src/lib/cronLastSuccess.js'
// The project's trading-day calendar. Passed into the gate rather than imported
// there, so the gate stays a pure module while continuity is still judged by the
// one calendar everything else uses (holidays included).
import { countTradingDaysBetween } from '../src/lib/market.js'
import { getBlobToken } from '../api/_lib/tracked-stocks.js'
import { runChipsCorrectnessGate } from './lib/chips-correctness-gate.mjs'
import { CHIPS_GROUP_POLICIES as ROSTER_CHIPS_GROUP_POLICIES } from './lib/roster-group-policies.mjs'
import { notifyAlert } from './notify-alert.mjs'

const GATE_JOB = 'chips-correctness-gate'
const COLLECT_JOB = 'collect-chips'
const ARTIFACT_DIR = path.join(process.cwd(), '.tmp', 'chips-correctness')
// Cross-source reconcile knobs. The FinMind fetch window MUST match the snapshot
// producer's (`collect-chips` uses computeStartDateForTrailingWindow(date, 9)) so
// the FinMind 5-trading-day aggregation pairs the SAME dates the TWSE record drew
// from. Batch + pause + sub-budget mirror collect-chips so a slow upstream can't
// run the gate cron past its window.
const RECONCILE_WINDOW_CALENDAR_DAYS = 9
const FINMIND_BATCH_SIZE = 3
const FINMIND_PAUSE_MS = 250
const FINMIND_BUDGET_MS = 120_000
export { CHIPS_GROUP_POLICIES } from './lib/roster-group-policies.mjs'

/**
 * Gate outcomes where today's snapshot existed but nothing in it could be judged.
 * Distinct from `no_today_snapshot` (a day with no file, which is an honest skip)
 * and from `cold_start` / `insufficient_history` (a short window, which resolves on
 * its own as days accumulate).
 */
const NOTHING_TO_CHECK_REASONS = new Set([
  'empty_newest_snapshot',
  // Not reachable from this cron today — it never passes `codes`, so the newest
  // roster is whatever the snapshot holds. Listed because the gate can produce it
  // for a caller that does scope the run, and a future caller should not have to
  // rediscover that "you asked about stocks that aren't here" is also a failure.
  'no_tracked_codes_in_newest',
  'no_usable_newest_metrics',
  // Stocks and numbers are present, but not one pair could be compared — a missing
  // trading day immediately before today refuses the whole roster at once.
  'no_evaluated_deltas',
])

/**
 * Single completion predicate shared by `runChipsCorrectnessCron` (success/failure
 * marker) and `scripts/cron/jobs.mjs` (`executeJob` exit code). Closed-market skips
 * are handled separately before this check.
 *
 * @param {{ ran?: boolean, status?: string } | null | undefined} report
 */
export function isChipsCorrectnessGateComplete(report) {
  return Boolean(report?.ran && report?.status !== 'degraded')
}

/**
 * CLI exit code for direct execution of `scripts/chips-correctness-cron.mjs`:
 * closed-market skips exit 0; all other runs follow `isChipsCorrectnessGateComplete`.
 *
 * @param {{ ran?: boolean, status?: string, skipReason?: string | null } | null | undefined} report
 */
export function resolveChipsCorrectnessCliExitCode(report) {
  if (report?.skipReason === MARKET_CLOSED_DAY_REASON) return 0
  return isChipsCorrectnessGateComplete(report) ? 0 : 1
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function atomicWriteFile(file, content) {
  const tmp = `${file}.tmp.${process.pid}`
  await writeFile(tmp, content, 'utf8')
  await rename(tmp, file)
}

// Default cross-source fetchers: the SERVER governor (token bucket + per-dataset
// cooldown + absolute FinMind API fetch), NOT the client adapter
// (`fetchInstitutionalChip`) — that proxies through the `/api/finmind` relative
// route which has no origin in a standalone Node cron, and its localStorage cache
// is a no-op here (Codex Round 2; podcast-finmind-fetcher.mjs uses the same
// rationale). queryFinMindDataset returns the RAW FinMind rows array, source-pure
// (no official-first fallback), so the comparison is genuinely cross-source.
const defaultFetchInstitutional = (code, startDate, endDate) =>
  queryFinMindDataset('institutional', { code, startDate, endDate })
const defaultFetchMargin = (code, startDate, endDate) =>
  queryFinMindDataset('margin', { code, startDate, endDate })

/**
 * Two aggregation windows are the same iff they cover the same trading dates in
 * the same order (newest→oldest). Both sides come from the same
 * institutional/marginWindowDates helpers, so an element-wise compare is exact.
 * An empty window never matches (no basis for a cross-source check).
 */
function sameWindow(a, b) {
  return (
    Array.isArray(a) &&
    Array.isArray(b) &&
    a.length > 0 &&
    a.length === b.length &&
    a.every((d, i) => d === b[i])
  )
}

/**
 * Decide whether a FinMind-derived metric is a VALID cross-source check against
 * the snapshot record. A metric is only checked when FinMind produced a finite
 * value AND its latest date AND its FULL window membership equal the snapshot's.
 * Otherwise it is a coverage gap (different trading days drawn), NOT a data error
 * — excluding it (value:null) is what stops a same-latest-date-but-missing-
 * interior-day window from reading as a false cross-source mismatch.
 *
 * @returns {{ value: number|null, reason: 'checked'|'no_finmind'|'asof_mismatch'|'window_gap' }}
 */
function metricCheck(value, finmindAsOf, finmindWindow, recAsOf, recWindow) {
  const hasValue = Number.isFinite(value)
  if (!finmindAsOf && !hasValue) return { value: null, reason: 'no_finmind' }
  if (!finmindAsOf || finmindAsOf !== recAsOf) return { value: null, reason: 'asof_mismatch' }
  if (!sameWindow(finmindWindow, recWindow)) return { value: null, reason: 'window_gap' }
  if (!hasValue) return { value: null, reason: 'no_finmind' }
  return { value, reason: 'checked' }
}

/**
 * Build the `finmindByCode` map the gate's cross-source reconcile consumes, from
 * source-pure FinMind rows. For each snapshot holding that carries a usable
 * metric, fetch FinMind inst/margin over the SAME window the snapshot used and
 * re-derive the two metrics with the IDENTICAL aggregators (via
 * `deriveFinmindChipMetrics`).
 *
 * WINDOW GUARD (Codex Round 2 D + QA R1 blocker): a metric is included ONLY when
 * its FinMind latest date AND its full aggregation-window membership (the actual
 * trading dates drawn) both equal the snapshot record's. Comparing just the
 * latest date is insufficient — two windows can share a latest date yet differ on
 * an interior day, whose value would otherwise read as a (false) cross-source
 * mismatch the tolerance can't absorb (and, once promoted out of dryRun, a false
 * P1 alert). Drops are counted PER METRIC: `asOfMismatch` (latest date differs) +
 * `windowGap` (latest matched but interior days differed).
 *
 * Resilient: fetch failures are PER-DATASET (an inst failure doesn't drop a valid
 * margin check); counted in `fetchErrors`, never throws — the 2σ gate still runs.
 * All I/O is injected so this is unit-testable without FinMind.
 *
 * @param {{ holdings?: Record<string, any> }} today today's snapshot
 * @param {{
 *   targetDate: string,
 *   fetchInstitutional?: (code: string, startDate: string, endDate: string) => Promise<any[]>,
 *   fetchMargin?: (code: string, startDate: string, endDate: string) => Promise<any[]>,
 *   batchSize?: number,
 *   pauseMs?: number,
 *   maxFinmindMs?: number,
 *   clock?: () => number,
 *   sleepFn?: (ms: number) => Promise<void>,
 *   logger?: { info?: Function, warn?: Function, error?: Function },
 * }} options
 * @returns {Promise<{ finmindByCode: Record<string, { inst: number|null, margin: number|null }>, stats: any }>}
 */
export async function buildFinmindReconcileInput(today, options) {
  const holdings = today?.holdings || {}
  const fetchInstitutional = options.fetchInstitutional || defaultFetchInstitutional
  const fetchMargin = options.fetchMargin || defaultFetchMargin
  const batchSize = Number.isFinite(options.batchSize) && options.batchSize > 0 ? options.batchSize : FINMIND_BATCH_SIZE
  const pauseMs = Number.isFinite(options.pauseMs) ? options.pauseMs : FINMIND_PAUSE_MS
  const maxFinmindMs = Number.isFinite(options.maxFinmindMs) ? options.maxFinmindMs : FINMIND_BUDGET_MS
  const clock = options.clock || (() => Date.now())
  const sleepFn = options.sleepFn || sleep
  const logger = options.logger || console

  // Only reconcile codes the snapshot actually carries a usable metric for —
  // reconciling a metric the snapshot itself shows as null is meaningless.
  const codes = Object.keys(holdings).filter((code) => {
    const rec = holdings[code]
    return Number.isFinite(rec?.inst) || Number.isFinite(rec?.margin)
  })
  const windowStart = computeStartDateForTrailingWindow(options.targetDate, RECONCILE_WINDOW_CALENDAR_DAYS)
  const windowEnd = options.targetDate

  /** @type {Record<string, { inst: number|null, margin: number|null }>} */
  const finmindByCode = {}
  // Counters are PER-METRIC (a code with both inst+margin dropped counts 2).
  const stats = {
    candidateCodes: codes.length,
    fetched: 0,
    fetchErrors: 0, // per-DATASET fetch rejections (inst and margin counted separately)
    asOfMismatch: 0, // FinMind latest date != snapshot latest date
    windowGap: 0, // latest date matched but the 5-day window membership differed
    instChecked: 0,
    marginChecked: 0,
    skippedTimeBudget: 0,
    windowStart,
    windowEnd,
  }

  const start = clock()
  for (let offset = 0; offset < codes.length; offset += batchSize) {
    if (clock() - start >= maxFinmindMs) {
      stats.skippedTimeBudget = codes.length - offset
      logger.warn?.(
        `[chips-correctness] FinMind reconcile time budget ${maxFinmindMs}ms reached at ${offset}/${codes.length}`
      )
      break
    }
    const batch = codes.slice(offset, offset + batchSize)
    const results = await Promise.allSettled(
      batch.map(async (code) => {
        // Per-dataset settle: an inst fetch failure must NOT drop a valid margin
        // check for the same code (and vice versa).
        const [instR, marginR] = await Promise.allSettled([
          fetchInstitutional(code, windowStart, windowEnd),
          fetchMargin(code, windowStart, windowEnd),
        ])
        const instRaw = instR.status === 'fulfilled' ? instR.value : []
        const marginRaw = marginR.status === 'fulfilled' ? marginR.value : []
        const datasetErrors =
          (instR.status === 'rejected' ? 1 : 0) + (marginR.status === 'rejected' ? 1 : 0)
        return { code, derived: deriveFinmindChipMetrics(instRaw, marginRaw), datasetErrors }
      })
    )
    for (const res of results) {
      if (res.status !== 'fulfilled') {
        // Inner allSettled never throws, so this is defensive only.
        stats.fetchErrors += 2
        continue
      }
      const { code, derived, datasetErrors } = res.value
      stats.fetched += 1
      stats.fetchErrors += datasetErrors
      const rec = holdings[code]
      const recWin = rec?.asOfWindow || {}
      const instCk = metricCheck(
        derived.inst,
        derived.asOf.inst,
        derived.asOfWindow.inst,
        rec?.asOf?.inst,
        recWin.inst
      )
      const marginCk = metricCheck(
        derived.margin,
        derived.asOf.margin,
        derived.asOfWindow.margin,
        rec?.asOf?.margin,
        recWin.margin
      )
      for (const ck of [instCk, marginCk]) {
        if (ck.reason === 'asof_mismatch') stats.asOfMismatch += 1
        else if (ck.reason === 'window_gap') stats.windowGap += 1
      }
      if (instCk.reason === 'checked') stats.instChecked += 1
      if (marginCk.reason === 'checked') stats.marginChecked += 1
      if (Number.isFinite(instCk.value) || Number.isFinite(marginCk.value)) {
        finmindByCode[code] = { inst: instCk.value, margin: marginCk.value }
      }
    }
    if (offset + batchSize < codes.length && pauseMs > 0) await sleepFn(pauseMs)
  }
  return { finmindByCode, stats }
}

function renderReconcileAlertBody(reconcile, targetDate) {
  const lines = [
    `Chips cross-source reconcile flagged ${reconcile.mismatchCount} stock(s) where the cron's`,
    `TWSE-derived 法人/融資 diverge from FinMind beyond tolerance (as of ${targetDate}).`,
    'One source (or our aggregation) is wrong — verify before trusting the chips signal.',
    '',
    '| code | inst Δ (cron−finmind) | margin Δ |',
    '| --- | --- | --- |',
  ]
  for (const m of reconcile.mismatches || []) {
    lines.push(`| ${m.code} | ${m.instDelta ?? 'n/a'} | ${m.marginDelta ?? 'n/a'} |`)
  }
  return lines.join('\n')
}

function renderReportMarkdown(report) {
  const m = report.mutation || {}
  const lines = [
    `# chips correctness gate — ${report.targetDate}`,
    '',
    `- generatedAt: ${report.generatedAt}`,
    // Per-half promotion state — do NOT read `dryRun` alone: the reconcile half can be LIVE
    // while the overall `dryRun` still defaults true (an operator must see which half pages).
    `- dryRun: ${report.dryRun} · reconcileDryRun: ${report.reconcileDryRun} (live ⇒ pages P1) · mutationDryRun: ${report.mutationDryRun}`,
    `- ran: ${report.ran}${report.skipReason ? ` (skip: ${report.skipReason})` : ''}`,
    `- targetDate: ${report.targetDate} · newestSnapshotDate: ${report.newestSnapshotDate ?? '—'}`,
    `- snapshotDays: ${report.snapshotDays} · collectMarkerAgeMin: ${report.collectMarkerAgeMin ?? '—'}`,
    `- baseline: ${report.baseline?.status ?? 'unknown'} · coverage ${report.baseline?.coverage?.covered ?? '—'}/${report.baseline?.coverage?.requested ?? '—'} · readErrors ${report.baseline?.coverage?.failed ?? '—'}`,
    `- shouldAlert: ${report.shouldAlert} · reconcileShouldAlert: ${report.reconcileShouldAlert} · mutationShouldAlert: ${report.mutationShouldAlert}`,
    report.reconcileAlert
      ? `- reconcileAlert: ${report.reconcileAlert.delivered ? '✅ delivered' : `⚠️ NOT delivered (${report.reconcileAlert.reason})`}${report.reconcileAlert.action ? ` · ${report.reconcileAlert.action}` : ''}`
      : '- reconcileAlert: none due',
  ]
  const rc = report.reconcile
  const rs = report.reconcileStats
  if (report.reconcileEnabled === false) {
    lines.push('- cross-source reconcile: disabled')
  } else if (rs?.error) {
    lines.push(`- cross-source reconcile: FinMind fetch failed (${rs.error}) — 2σ gate still ran`)
  } else if (rc) {
    lines.push(
      `- cross-source reconcile (checked / mismatch): ${rc.checkedCount ?? 0} / ${rc.mismatchCount ?? 0}` +
        (rs
          ? ` · candidates=${rs.candidateCodes} fetched=${rs.fetched} fetchErrors=${rs.fetchErrors} asOfMismatch=${rs.asOfMismatch} windowGap=${rs.windowGap}` +
            (rs.skippedTimeBudget ? ` skippedTimeBudget=${rs.skippedTimeBudget}` : '')
          : '')
    )
    if ((rc.mismatchCount ?? 0) > 0) {
      lines.push('', '## cross-source mismatches (TWSE snapshot vs FinMind)')
      for (const mm of rc.mismatches || []) {
        const bits = []
        if (mm.instMismatch)
          bits.push(`inst Δ=${mm.instDelta?.toFixed?.(1)} (twse ${mm.instCron} vs finmind ${mm.instFinmind})`)
        if (mm.marginMismatch)
          bits.push(
            `margin Δ=${mm.marginDelta?.toFixed?.(2)}pp (twse ${mm.marginCron} vs finmind ${mm.marginFinmind})`
          )
        lines.push(`- ${mm.code} · ${bits.join(' · ')}`)
      }
      lines.push('')
    }
  }
  if (report.ran) {
    // Who the baseline was measured over, and what today's pass declined to judge.
    // A zero-finding artifact is ambiguous without these: nothing moved, or the
    // movers were skipped.
    const pop = m.population || {}
    const suppressionCounts = (m.suppressions || []).reduce((acc, s) => {
      acc[s.reason] = (acc[s.reason] || 0) + 1
      return acc
    }, {})
    // `cadence_unchanged` is what a weekly metric looks like on an ordinary day —
    // TDCC 大戶 only moves once a week, so nine of them every day is the normal
    // state, not a problem. Printed on its own line so it cannot bury the two
    // reasons that DO mean something is missing.
    // Only an unchanged, well-formed weekly key is normal. A missing or unreadable
    // one is a data fault and belongs with the other missing-data reasons.
    const isNormalSkip = (reason) => reason === 'cadence_unchanged'
    const fmt = (entries) =>
      entries.map(([reason, count]) => `${reason}=${count}`).join(' · ')
    const problems = Object.entries(suppressionCounts).filter(([r]) => !isNormalSkip(r))
    const normal = Object.entries(suppressionCounts).filter(([r]) => isNormalSkip(r))
    lines.push(
      `- mutation semantics: ${report.mutationSemanticsVersion ?? '—'}`,
      `- baseline population: ${pop.activeCodeCount ?? '—'} active · ${pop.inactiveCodesExcluded ?? '—'} excluded (no longer tracked) · ${pop.endpointPairsHeldOut ?? '—'} endpoint pairs held out`,
      `- today skipped (data missing): ${fmt(problems) || 'none'}`,
      `- today skipped (normal cadence): ${fmt(normal) || 'none'}`,
      `- 2σ mutations (real / total): ${report.realMutationCount} / ${(m.mutations || []).length}`,
      `- catalystGroups: ${(m.catalystGroups || []).length}`,
      `- gaps (series with a missing day): inst=${m.gaps?.byField?.inst ?? 0} margin=${m.gaps?.byField?.margin ?? 0} big=${m.gaps?.byField?.big ?? 0}`,
      '',
      '## baseline stats (mean/std per pooled field) — watch for suspiciously low std',
      '```json',
      JSON.stringify(m.baselineStats || {}, null, 2),
      '```',
    )
    if (report.realMutationCount > 0) {
      lines.push('', '## real (non-catalyst) 2σ mutations')
      for (const mut of (m.mutations || []).filter((x) => !x.isGroupCatalyst)) {
        // Surface Δ + floor alongside z so a dryRun observer can see WHY a stock
        // tripped (Qwen review 6b) — z alone hides the actual move and floor.
        lines.push(
          `- ${mut.code} · ${mut.field} · Δ=${mut.delta?.toFixed?.(1)} (floor=${mut.absFloor}) · z=${mut.zscore?.toFixed?.(2)}`
        )
      }
    }
  }
  return lines.join('\n') + '\n'
}

function normalizeBaselineRead(value) {
  if (Array.isArray(value)) {
    // Legacy readers return only the snapshots they found, with no read
    // provenance. Treat missing rows as unproven coverage over the canonical
    // window; never let an incomplete array self-declare a smaller live window.
    const snapshots = value.slice(-CHIPS_BASELINE_CALENDAR_DAYS)
    const requested = CHIPS_BASELINE_CALENDAR_DAYS
    const covered = snapshots.length
    const failed = Math.max(0, requested - covered)
    return {
      status: failed === 0 ? 'live' : covered > 0 ? 'degraded' : 'unavailable',
      snapshots,
      coverage: { covered, requested, failed },
      errors: [],
    }
  }
  const raw = value && typeof value === 'object' ? value : {}
  const snapshots = Array.isArray(raw.snapshots) ? raw.snapshots : []
  const errors = Array.isArray(raw.errors) ? raw.errors : []
  const requested = Number.isFinite(raw.coverage?.requested)
    ? Math.max(0, Math.trunc(raw.coverage.requested))
    : CHIPS_BASELINE_CALENDAR_DAYS
  const failed = Number.isFinite(raw.coverage?.failed)
    ? Math.max(0, Math.trunc(raw.coverage.failed))
    : errors.length
  const covered = Number.isFinite(raw.coverage?.covered)
    ? Math.max(0, Math.trunc(raw.coverage.covered))
    : Math.max(0, requested - failed)
  const status = ['live', 'degraded', 'unavailable'].includes(raw.status)
    ? raw.status
    : failed > 0
      ? covered > 0
        ? 'degraded'
        : 'unavailable'
      : 'live'
  return {
    status,
    snapshots,
    coverage: { covered, requested, failed },
    errors,
  }
}

/**
 * Core gate run. All I/O is injectable so this is unit-testable without the VM
 * storage backend.
 *
 * @param {{
 *   now?: string|number|Date,
 *   dryRun?: boolean,
 *   reconcile?: boolean,
 *   baselineOpts?: { minValidPoints?: number },
 *   groupPolicies?: Array<{ groupCodes: string[], catalystSigma: number, minSyncedRatio: number }>,
 *   finmindBatchSize?: number,
 *   finmindPauseMs?: number,
 *   finmindBudgetMs?: number,
 *   deps?: {
 *     readRecentSnapshots?: (targetDate: string) => Promise<any[]|{status:string,snapshots:any[],coverage:any,errors:any[]}>,
 *     readCollectMarker?: () => Promise<any>,
 *     buildReconcileInput?: (today: any, opts: any) => Promise<{ finmindByCode: any, stats: any }>,
 *     fetchInstitutional?: (code: string, startDate: string, endDate: string) => Promise<any[]>,
 *     fetchMargin?: (code: string, startDate: string, endDate: string) => Promise<any[]>,
 *     writeArtifact?: (report: any) => Promise<void>,
 *     markSuccess?: () => Promise<void>,
 *     markFailure?: (err: any) => Promise<void>,
 *     logger?: { info?: Function, warn?: Function, error?: Function },
 *   },
 * }} [options]
 */
export async function runChipsCorrectnessCron(options = {}) {
  const deps = options.deps || {}
  const logger = deps.logger || console
  const runNow = options.now ? new Date(options.now) : new Date()
  const targetDate = todayTaipeiIso(runNow)
  const generatedAt = runNow.toISOString()
  const dryRun = options.dryRun !== false
  // Per-half promotion (Phase 2 → live). The cross-source reconcile was VM-verified clean
  // (0 mismatch / 404 checks), so it goes live and pages on a real mismatch; the 2σ
  // mutation half keeps observing after its delta-metric redesign. Each falls back to the
  // overall dryRun when not explicitly set.
  const reconcileDryRun = options.reconcileDryRun ?? dryRun
  const mutationDryRun = options.mutationDryRun ?? dryRun
  const notifyAlertImpl = deps.notifyAlert || notifyAlert

  const readRecent =
    deps.readRecentSnapshots ||
    ((d) => readRecentChipsSnapshots(d, CHIPS_BASELINE_CALENDAR_DAYS))
  const writeArtifact =
    deps.writeArtifact || ((report) => defaultWriteArtifact(report, options.outputDir))
  const markSuccess = deps.markSuccess || (() => defaultMarkSuccess(runNow))
  const markFailure = deps.markFailure || ((err) => defaultMarkFailure(err, runNow))

  try {
    // collect-chips marker freshness (diagnostic; the newest==target invariant
    // below is the authoritative gate).
    let collectMarker = null
    try {
      collectMarker = await (deps.readCollectMarker || defaultReadCollectMarker)()
    } catch (err) {
      logger.warn?.('[chips-correctness] could not read collect-chips marker:', err?.message || err)
    }
    const markerAt = collectMarker?.lastAttemptAt || collectMarker?.lastSuccessAt || null
    const collectMarkerAgeMin = markerAt
      ? Math.round((runNow.getTime() - new Date(markerAt).getTime()) / 60000)
      : null

    const baseline = normalizeBaselineRead(await readRecent(targetDate))
    const ordered = baseline.snapshots
    const newest = ordered[ordered.length - 1]
    const newestSnapshotDate = newest?.date ?? null

    const base = {
      generatedAt,
      targetDate,
      newestSnapshotDate,
      snapshotDays: ordered.length,
      status: baseline.status,
      baseline: {
        status: baseline.status,
        coverage: baseline.coverage,
        errors: baseline.errors,
      },
      dryRun,
      collectMarkerAgeMin,
    }

    // INVARIANT: must be checking TODAY's snapshot, not a fallback to yesterday.
    if (newestSnapshotDate !== targetDate) {
      const baselineReadUnavailable =
        baseline.status === 'unavailable' && baseline.coverage.failed > 0
      const report = {
        ...base,
        ran: false,
        skipReason: baselineReadUnavailable
          ? 'baseline_read_unavailable'
          : provenClosedMarketStatus(targetDate)
            ? MARKET_CLOSED_DAY_REASON // collect-chips writes no file on a closed day (#1386)
            : 'no_today_snapshot',
      }
      logger.warn?.(
        `[chips-correctness] SKIP — ${report.skipReason}; newest snapshot ${newestSnapshotDate} != target ${targetDate}`
      )
      await writeArtifact(report)
      if (baselineReadUnavailable) {
        const error = Object.assign(new Error('chips baseline reads unavailable'), {
          reason: 'baseline_read_unavailable',
          report,
        })
        await markFailure(error)
      } else if (report.skipReason === MARKET_CLOSED_DAY_REASON) {
        await markSuccess() // closed market day: collect-chips writes no file (#1386)
      } else {
        const error = Object.assign(new Error(`chips snapshot missing for ${targetDate}`), {
          reason: 'no_today_snapshot',
          report,
        })
        await markFailure(error)
      }
      return report
    }

    // Cross-source reconcile: build the source-pure FinMind comparison map
    // (as-of guarded). Resilient — if FinMind is unreachable the map is simply
    // empty and the gate still runs the 2σ check; the gate cron stays healthy
    // (FinMind being down is not the gate's own failure).
    let finmindByCode = {}
    let reconcileStats = null
    const reconcileEnabled = options.reconcile !== false
    if (reconcileEnabled) {
      try {
        const built = await (deps.buildReconcileInput || buildFinmindReconcileInput)(newest, {
          targetDate,
          fetchInstitutional: deps.fetchInstitutional,
          fetchMargin: deps.fetchMargin,
          batchSize: options.finmindBatchSize,
          pauseMs: options.finmindPauseMs,
          maxFinmindMs: options.finmindBudgetMs,
          logger,
        })
        finmindByCode = built.finmindByCode
        reconcileStats = built.stats
      } catch (err) {
        logger.warn?.(
          '[chips-correctness] FinMind reconcile failed (gate still runs 2σ):',
          err?.message || err
        )
        reconcileStats = { error: String(err?.message || err).slice(0, 200) }
      }
    }

    const gate = runChipsCorrectnessGate({
      orderedSnapshots: ordered,
      finmindByCode,
      dryRun,
      reconcileDryRun,
      mutationDryRun,
      baselineOpts: options.baselineOpts,
      groupPolicies: options.groupPolicies ?? ROSTER_CHIPS_GROUP_POLICIES,
      tradingDaysBetween: options.tradingDaysBetween ?? countTradingDaysBetween,
    })
    // Live alerting (per-half). The cross-source half is promoted, so a real mismatch pages
    // P1. Capture the OUTCOME: notifyAlert returns { skipped:true, reason } (NOT a throw)
    // when it can't deliver — missing GITHUB_TOKEN / gh CLI / issue op failed — so a due P1
    // can silently no-op. Persist that in the report so server-health / an operator can see
    // a due-but-undelivered alert. A delivery failure must NOT fail the gate cron: the check
    // itself ran fine (FinMind / the pager being down ≠ the check failing).
    // Dedupe: because source+topic+failureMessage are set, notifyAlert keys the GH issue off
    // a CONTENT fingerprint (source-topic-hash(mismatch list)), NOT the per-day `dedupeKey`
    // below (that is only the fallback). So a *changed* mismatch set opens a new issue (no
    // missed stock), while an identical repeat comments the same issue (no spam).
    let reconcileAlert = null
    if (gate.reconcileShouldAlert) {
      try {
        const res = await notifyAlertImpl(
          {
            title: `chips cross-source mismatch — ${gate.reconcile.mismatchCount} stock(s) diverge from FinMind (${targetDate})`,
            body: renderReconcileAlertBody(gate.reconcile, targetDate),
            severity: 'P1',
            source: 'chips-correctness',
            topic: 'cross-source-mismatch',
            failureMessage: gate.reconcile.mismatches
              .map(
                (m) =>
                  `${m.code}: inst Δ=${m.instDelta ?? 'n/a'} margin Δ=${m.marginDelta ?? 'n/a'}`
              )
              .join('\n'),
            dedupeKey: `chips-reconcile-mismatch-${targetDate}`,
            labels: ['ops-alert', 'P1', 'chips-correctness'],
          },
          { logger }
        )
        reconcileAlert = {
          attempted: true,
          delivered: res?.ok === true,
          skipped: res?.skipped === true,
          reason: res?.reason ?? null,
          action: res?.action ?? null,
        }
        if (res?.skipped) {
          logger.warn?.(`[chips-correctness] a due P1 reconcile alert was SKIPPED: ${res.reason}`)
        }
      } catch (error) {
        reconcileAlert = {
          attempted: true,
          delivered: false,
          skipped: false,
          reason: String(error?.message || error).slice(0, 200),
          action: null,
        }
        logger.warn?.(
          `[chips-correctness] reconcile alert notify failed: ${error?.message || error}`
        )
      }
    }

    const report = {
      ...base,
      ran: gate.mutation.ran,
      skipReason: gate.mutation.ran ? null : gate.mutation.reason,
      realMutationCount: gate.realMutationCount,
      // Which detector produced this artifact. Observation days only count toward
      // promotion within one version — a window collected under the older detector
      // cannot vouch for this one.
      mutationSemanticsVersion: gate.mutation.semanticsVersion ?? null,
      // Surface gap counts at the top level so server-health / a glance at the
      // report can see baseline coverage without digging into `mutation`.
      gapCounts: gate.mutation.gaps ?? null,
      hasFinding: gate.hasFinding,
      reconcileDryRun,
      mutationDryRun,
      reconcileShouldAlert: gate.reconcileShouldAlert,
      mutationShouldAlert: gate.mutationShouldAlert,
      shouldAlert: gate.shouldAlert,
      // null when no alert was due; otherwise { attempted, delivered, skipped, reason, action }.
      reconcileAlert,
      mutation: gate.mutation,
      reconcile: gate.reconcile,
      reconcileEnabled,
      reconcileStats,
    }
    const reconcileUnchecked =
      reconcileEnabled &&
      (Boolean(reconcileStats?.error) || (gate.reconcile?.checkedCount ?? 0) === 0)
    const reconcileFailureReason = reconcileStats?.error
      ? 'reconcile_failed'
      : reconcileStats?.candidateCodes === 0
        ? 'reconcile_no_candidates'
        : 'reconcile_zero_checked'
    // Compute the downgrade classification once so the info log, report status
    // mutation, warning log and failure marker all share the same reason/message.
    const downgrade = NOTHING_TO_CHECK_REASONS.has(gate.mutation.reason)
      ? {
          reason: gate.mutation.reason,
          message: `chips newest snapshot unusable: ${gate.mutation.reason}`,
          warn: `[chips-correctness] newest snapshot ${newestSnapshotDate} left nothing to check (${gate.mutation.reason})`,
        }
      : reconcileUnchecked
        ? {
            reason: reconcileFailureReason,
            message: reconcileStats?.error
              ? `chips FinMind reconcile failed: ${reconcileStats.error}`
              : 'chips FinMind reconcile checked 0 stocks',
            warn: `[chips-correctness] FinMind cross-source reconcile checked 0 stocks (${reconcileFailureReason})`,
          }
        : null
    logger.info?.(
      `[chips-correctness] ran=${report.ran} dryRun=${dryRun} reconcileDryRun=${reconcileDryRun} realMutations=${report.realMutationCount} ` +
        `reconcileChecked=${gate.reconcile?.checkedCount ?? 0} reconcileMismatch=${gate.reconcile?.mismatchCount ?? 0} ` +
        `alert=${reconcileAlert ? (reconcileAlert.delivered ? 'delivered' : `undelivered:${reconcileAlert.reason}`) : 'none'} ` +
        `gaps=${gate.mutation.gaps?.total ?? 0} baseline=${baseline.coverage.covered}/${baseline.coverage.requested}:${baseline.status}` +
        // The baseline read's own status is the INPUT; the run can still be
        // downgraded below. Printing only the input would leave the log saying
        // `live` while the artifact says `degraded`.
        `${downgrade ? ` reportStatus=degraded(${downgrade.reason})` : ''}`
    )
    if (downgrade) {
      report.status = 'degraded'
      logger.warn?.(downgrade.warn)
    }

    await writeArtifact(report)

    if (!isChipsCorrectnessGateComplete(report)) {
      const failure =
        downgrade ??
        (report.status === 'degraded'
          ? { reason: 'baseline_degraded', message: 'chips baseline reads degraded' }
          : {
              reason: report.skipReason || 'gate_incomplete',
              message: `chips correctness gate incomplete: ${report.skipReason || 'gate_incomplete'}`,
            })
      await markFailure(
        Object.assign(new Error(failure.message), { reason: failure.reason, report })
      )
      return report
    }

    await markSuccess()
    return report
  } catch (err) {
    logger.error?.('[chips-correctness] gate run failed:', err)
    await markFailure(err).catch(() => {})
    throw err
  }
}

// --- default (VM) I/O wiring -------------------------------------------------

async function defaultReadCollectMarker() {
  // Use the canonical marker reader (same as server-health) — it handles the
  // date=null single-latest marker + access. Calling the store's
  // `readLastSuccess(scope, date, options)` with options-as-date silently fails.
  return readLastSuccessMarker(COLLECT_JOB, { access: 'private', logger: console })
}

async function defaultWriteArtifact(report, outputDir = ARTIFACT_DIR) {
  await mkdir(outputDir, { recursive: true })
  await atomicWriteFile(path.join(outputDir, 'latest.json'), JSON.stringify(report, null, 2))
  await atomicWriteFile(path.join(outputDir, 'latest.md'), renderReportMarkdown(report))
  await atomicWriteFile(
    path.join(outputDir, `${report.targetDate}.json`),
    JSON.stringify(report, null, 2)
  )
}

function defaultMarkerOptions(now = null) {
  return {
    token: getBlobToken(),
    access: 'private',
    readLastSuccessImpl: readLastSuccess,
    writeLastSuccessImpl: writeLastSuccess,
    logger: console,
    ...(now ? { now } : {}),
  }
}

async function defaultMarkSuccess(now = null) {
  await markCronSuccess(GATE_JOB, defaultMarkerOptions(now))
}

async function defaultMarkFailure(err, now = null) {
  await markCronFailure(GATE_JOB, err, defaultMarkerOptions(now))
}

export { renderReportMarkdown }

// Direct-run entrypoint (systemd ExecStart=node scripts/chips-correctness-cron.mjs).
// Cross-source reconcile is PROMOTED (reconcileDryRun:false → pages P1 on a real
// mismatch, VM-verified clean 0/404); the 2σ mutation half keeps observing
// (mutationDryRun:true) after its delta-metric redesign until ≥10 trading days confirm.
if (isMainModule(import.meta.url)) {
  runChipsCorrectnessCron({ reconcileDryRun: false, mutationDryRun: true })
    .then((r) => {
      console.log(`[chips-correctness] done: ran=${r.ran} skip=${r.skipReason ?? '—'}`)
      process.exit(resolveChipsCorrectnessCliExitCode(r))
    })
    .catch((err) => {
      console.error('[chips-correctness] fatal:', err)
      process.exit(1)
    })
}
