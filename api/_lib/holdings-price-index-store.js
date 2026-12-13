// @ts-check
/**
 * HPI v1 store — decision docs/decisions/2026-09-09-holdings-price-index.md §3.1 / §3.5 (PR-HPI-3c).
 *
 * Two hybrid keyspaces with the same layout under `…/portfolios/{pid}/`:
 *   shadow    `holdings_price_index_shadow` (env prefix HOLDINGS_PRICE_INDEX_SHADOW, root holdings-price-index-shadow)
 *   canonical `holdings_price_index`        (env prefix HOLDINGS_PRICE_INDEX,        root holdings-price-index)
 * Both are remote-only (`authoritySource: 'remote'`, gcs primary): a local-authority `writeIfVersion` is a
 * process lock, not a generation-0 CAS, so any other effective primary is refused at construction and at
 * every call (the runner turns that refusal into `prerequisite_missing`, §3.1).
 *
 * `{pid}` (§3.1): every public I/O wrapper accepts only a storage key that `resolveMetricStoragePolicyId`
 * maps to a policy id (`portfolio_not_scoped` otherwise), before any I/O; the pure key builders only do
 * path safety. Tests inject the resolver.
 *
 * Object classes (§3.5 — there is no third kind):
 *   create-only (`writeIfVersion(…, null)`, never overwritten): pipeline.json, observations, conflicts,
 *                stale markers, run receipts
 *   CAS documents (`readWithVersion` → `writeIfVersion(…, token)`): plan.json, heads/current.json
 * Every payload is validated against its exact §3.1 / §3.5 shape on write AND on read, and bound to the
 * key it lives under (pid / planHash / date / inputHash / stale locator / runId), through one anchored
 * key grammar. A collision read-back and a plan CAS read-back must be AUTHORITATIVE (a GCS generation,
 * never the breaker-open local cache) and schema-valid.
 *
 * Timestamps are `Date#toISOString()` bytes (v26); a plan lease is exactly 240 s from `updatedAt` (v26).
 * `options.signal` is forwarded to the hybrid store (honoured down to the transport by PR-HPI-3d).
 */
import { localOnly, supportsConditionalWrite, isLocalVersion } from './local-authority.js'
import path from 'node:path'
import { createHybridStore } from './hybrid-store.js'
import { isTransientIoShape } from './io-transient.js'
import { hashRecord, isCalendarDate } from './jcs.js'
import { assertRecordShape, isIsoInstant } from './holdings-price-index-record.js'
import { resolveMetricStoragePolicyId } from './portfolio-policy.js'

export const HPI_MODES = Object.freeze(['shadow', 'canonical'])
export const HPI_KEYSPACES = Object.freeze({
  shadow: Object.freeze({
    keyspaceId: 'holdings_price_index_shadow',
    envPrefix: 'HOLDINGS_PRICE_INDEX_SHADOW',
    root: 'holdings-price-index-shadow',
    loggerPrefix: 'holdings-price-index-shadow-store',
  }),
  canonical: Object.freeze({
    keyspaceId: 'holdings_price_index',
    envPrefix: 'HOLDINGS_PRICE_INDEX',
    root: 'holdings-price-index',
    loggerPrefix: 'holdings-price-index-store',
  }),
})
export const HPI_AUTHORITY_SOURCE = 'remote'
export const PLAN_HASH_SCHEMA = 'hpi-plan-v1'
export const PLAN_STATUSES = Object.freeze(['active', 'done', 'abandoned'])
export const ABANDON_REASONS = Object.freeze([
  'evidence_changed_mid_rebuild',
  'superseded_by_version_upgrade',
])
export const RUN_MODES = Object.freeze(['shadow', 'promote'])
export const PORTFOLIO_STAGES = Object.freeze([
  'pipeline',
  'head_read',
  'version_check',
  'revision_scan',
  'repair',
  'catch_up',
  'revision',
  'done',
])
export const DATE_STAGES = Object.freeze([
  'builder_abort',
  'storage_error',
  'written',
  'same_input_noop',
  'resumed',
  'same_day_input_conflict',
  'cas_conflict',
])
export const RECORD_KINDS = Object.freeze(['candidate', 'rejected'])
/** §3.1 portfolio outcome → class (process exit = max class) */
export const OUTCOME_CLASSES = Object.freeze({
  written: 0,
  same_input_noop: 0,
  resumed: 0,
  up_to_date: 0,
  same_day_input_conflict: 0,
  plan_busy: 2,
  prerequisite_missing: 2,
  storage_unavailable: 2,
  cas_conflict: 2,
  builder_abort: 1,
  target_behind_head: 1,
  runner_bug: 1,
})
// v28 (§3.7 C): `invalid_target` is invocation-level (journal receipt only) — not a portfolio outcome
export const HEAD_READBACKS = Object.freeze(['verified', 'advanced', 'failed', 'not_attempted'])
export const HEAD_READBACK_FAILED_DETAILS = Object.freeze([
  'timeout',
  'schema',
  'head_absent_after_clean_success',
  'not_dominating',
])
export const CLEAN_SUCCESS_OUTCOMES = Object.freeze([
  'written',
  'same_input_noop',
  'resumed',
  'up_to_date',
])
export const REPAIR_SCANS = Object.freeze(['complete', 'failed_transient', 'failed_bug'])
export const REPAIR_ACTION_KINDS = Object.freeze(['retire', 'abandon'])
export const REPAIR_ACTION_STATUSES = Object.freeze([
  'done',
  'noop',
  'deferred',
  'failed_transient',
  'failed_bug',
])
export const REPAIR_STATUS_CLASSES = Object.freeze({
  done: 0,
  noop: 0,
  deferred: 0,
  failed_bug: 1,
  failed_transient: 2,
})
export const REPAIR_SCAN_CLASSES = Object.freeze({
  complete: 0,
  failed_bug: 1,
  failed_transient: 2,
})
export const LEASE_MS = 240_000

export const HPI_STORE_NOT_REMOTE = 'hpi_store_not_remote'
export const HPI_PORTFOLIO_NOT_SCOPED = 'portfolio_not_scoped'
export const HPI_KEY_INVALID = 'hpi_key_invalid'
export const HPI_PAYLOAD_INVALID = 'hpi_payload_invalid'
export const HPI_READBACK_MISMATCH = 'hpi_readback_mismatch'
export const HPI_READBACK_NOT_AUTHORITATIVE = 'hpi_readback_not_authoritative'
export const HPI_PLAN_TRANSITION_INVALID = 'hpi_plan_transition_invalid'
export const STORAGE_UNAVAILABLE = 'storage_unavailable'
export const VERSION_CONFLICT = 'VERSION_CONFLICT'

function typedError(code, detail) {
  const error = new Error(`[holdings-price-index-store] ${detail}`)
  // @ts-ignore typed code for callers
  error.code = code
  // @ts-ignore
  error.reason = code
  return error
}
const invalidKey = (detail) => typedError(HPI_KEY_INVALID, detail)
const invalidPayload = (detail) => typedError(HPI_PAYLOAD_INVALID, detail)
const mismatch = (detail) => typedError(HPI_READBACK_MISMATCH, detail)

// ---------- grammars ----------

const SHA256_RE = /^[0-9a-f]{64}$/u
const SERIES_ID_RE = /^[0-9a-f]{16}$/u
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/u
const RUN_ID_RE = /^(\d{4}-\d{2}-\d{2})-(\d{4}-\d{2}-\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z$/u

/** `{targetDate}-{startedAt without : and .}` (§3.1) — the one runId grammar shared by every field that carries a run id */
export function runIdFrom(targetDate, startedAt) {
  if (!isCalendarDate(targetDate))
    throw invalidKey('runId: targetDate must be a real calendar date')
  if (!isIsoInstant(startedAt))
    throw invalidKey('runId: startedAt must be Date#toISOString() bytes')
  return `${targetDate}-${startedAt.replace(/[:.]/gu, '')}`
}
/** parse a runId back into { targetDate, startedAt }, or null */
export function parseRunId(runId) {
  const match = RUN_ID_RE.exec(String(runId ?? ''))
  if (!match) return null
  const [, targetDate, day, hh, mm, ss, ms] = match
  const startedAt = `${day}T${hh}:${mm}:${ss}.${ms}Z`
  if (!isCalendarDate(targetDate) || !isIsoInstant(startedAt)) return null
  return { targetDate, startedAt }
}

// ---------- keys (§3.1) ----------

/** path safety only: a non-empty segment without `/`, `..`, or a leading dot */
export function assertPortfolioId(pid) {
  if (
    typeof pid !== 'string' ||
    !pid ||
    pid.includes('/') ||
    pid.includes('..') ||
    pid.startsWith('.') ||
    /[\s\\]/u.test(pid)
  )
    throw invalidKey(
      `portfolioId ${JSON.stringify(pid)} is not a storage key (no /, no .., no leading dot, no whitespace)`
    )
  return pid
}
/** §3.1: the store only serves a storage key that maps to a policy id (checked before any I/O) */
export function assertScopedPortfolioId(pid, options = {}) {
  assertPortfolioId(pid)
  const resolve = options.resolvePolicyIdImpl || resolveMetricStoragePolicyId
  if (!resolve(pid))
    throw typedError(HPI_PORTFOLIO_NOT_SCOPED, `portfolio ${pid} maps to no metric policy id`)
  return pid
}
function assertMode(mode) {
  if (!HPI_MODES.includes(mode))
    throw invalidKey(`mode must be ${HPI_MODES.join(' | ')}, got ${JSON.stringify(mode)}`)
  return mode
}
function assertSha(value, label) {
  if (typeof value !== 'string' || !SHA256_RE.test(value))
    throw invalidKey(`${label} must be sha256 hex`)
  return value
}
function assertDate(value, label) {
  if (!isCalendarDate(value)) throw invalidKey(`${label} must be a real calendar date YYYY-MM-DD`)
  return value
}
function assertAttempt(value) {
  if (!Number.isSafeInteger(value) || value < 1)
    throw invalidKey('attempt must be a safe integer ≥ 1')
  return value
}

export function portfolioRoot(mode, pid) {
  return `${HPI_KEYSPACES[assertMode(mode)].root}/portfolios/${assertPortfolioId(pid)}`
}
export const pipelineKey = (mode, pid) => `${portfolioRoot(mode, pid)}/pipeline.json`
export const headKey = (mode, pid) => `${portfolioRoot(mode, pid)}/heads/current.json`
export const generationRoot = (mode, pid, planHash) =>
  `${portfolioRoot(mode, pid)}/generations/${assertSha(planHash, 'planHash')}`
export const planKey = (mode, pid, planHash) => `${generationRoot(mode, pid, planHash)}/plan.json`
export const observationKey = (mode, pid, planHash, economicDate) =>
  `${generationRoot(mode, pid, planHash)}/observations/${assertDate(economicDate, 'economicDate')}.json`
export const conflictKey = (mode, pid, planHash, economicDate, inputHash) =>
  `${generationRoot(mode, pid, planHash)}/conflicts/${assertDate(economicDate, 'economicDate')}/${assertSha(inputHash, 'inputHash')}.json`
export const staleDirectory = (mode, pid, planHash) =>
  `${generationRoot(mode, pid, planHash)}/stale/`
export const staleKey = (mode, pid, planHash, rootObservationDate, scanDigest, attempt) =>
  `${staleDirectory(mode, pid, planHash)}${assertDate(rootObservationDate, 'rootObservationDate')}-${assertSha(scanDigest, 'scanDigest')}-${assertAttempt(attempt)}.json`
export function runKey(mode, pid, runId) {
  if (!parseRunId(runId))
    throw invalidKey(
      `runId ${JSON.stringify(runId)} must be {targetDate}-{startedAt without : and .}`
    )
  return `${portfolioRoot(mode, pid)}/runs/${runId}.json`
}

/**
 * The one anchored key grammar. `parseKey(key)` → `{ mode, pid, kind, planHash?, economicDate?,
 * inputHash?, rootObservationDate?, scanDigest?, attempt?, runId? }` or null when the key is not an HPI key.
 */
const PID_SEGMENT = '([^/\\s\\\\]+)'
const KEY_RE = new RegExp(
  `^(holdings-price-index(?:-shadow)?)/portfolios/${PID_SEGMENT}/(?:` +
    'pipeline\\.json|heads/current\\.json|' +
    'generations/([0-9a-f]{64})/(?:plan\\.json|observations/(\\d{4}-\\d{2}-\\d{2})\\.json|conflicts/(\\d{4}-\\d{2}-\\d{2})/([0-9a-f]{64})\\.json|stale/(\\d{4}-\\d{2}-\\d{2})-([0-9a-f]{64})-([1-9][0-9]*)\\.json)|' +
    'runs/([^/]+)\\.json)$',
  'u'
)
export function parseKey(key) {
  const text = String(key ?? '')
  const match = KEY_RE.exec(text)
  if (!match) return null
  const [
    ,
    root,
    pid,
    planHash,
    obsDate,
    conflictDate,
    inputHash,
    staleDate,
    scanDigest,
    attemptText,
    runId,
  ] = match
  const mode = root === 'holdings-price-index-shadow' ? 'shadow' : 'canonical'
  if (pid.includes('..') || pid.startsWith('.')) return null
  const base = { mode, pid }
  if (text.endsWith('/pipeline.json')) return { ...base, kind: 'pipeline' }
  if (text.endsWith('/heads/current.json')) return { ...base, kind: 'head' }
  if (runId !== undefined) return parseRunId(runId) ? { ...base, kind: 'run', runId } : null
  if (obsDate !== undefined)
    return isCalendarDate(obsDate)
      ? { ...base, kind: 'observation', planHash, economicDate: obsDate }
      : null
  if (conflictDate !== undefined)
    return isCalendarDate(conflictDate)
      ? { ...base, kind: 'conflict', planHash, economicDate: conflictDate, inputHash }
      : null
  if (staleDate !== undefined) {
    const attempt = Number(attemptText)
    return isCalendarDate(staleDate) && Number.isSafeInteger(attempt)
      ? { ...base, kind: 'stale', planHash, rootObservationDate: staleDate, scanDigest, attempt }
      : null
  }
  return { ...base, kind: 'plan', planHash }
}

// ---------- exact shapes (§3.1 / §3.5) ----------

function exactKeys(value, expected, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw invalidPayload(`${label} must be an object`)
  const keys = Object.keys(value).sort()
  const want = [...expected].sort()
  if (keys.length !== want.length || keys.some((key, index) => key !== want[index]))
    throw invalidPayload(`${label} keys must be exactly [${want.join(', ')}]`)
}
function assertInstant(value, label) {
  if (!isIsoInstant(value)) throw invalidPayload(`${label} must be Date#toISOString() bytes (v26)`)
}
function assertNullableDate(value, label) {
  if (value !== null && !isCalendarDate(value))
    throw invalidPayload(`${label} must be null or a real calendar date`)
}
function assertNullableSha(value, label) {
  if (value !== null && !(typeof value === 'string' && SHA256_RE.test(value)))
    throw invalidPayload(`${label} must be null or sha256 hex`)
}
function assertNonNegativeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw invalidPayload(`${label} must be a non-negative integer`)
}
function assertRunIdField(value, label) {
  if (!parseRunId(value))
    throw invalidPayload(`${label} must be a runId ({targetDate}-{startedAt without : and .})`)
}

/** `portfolios/{pid}/pipeline.json` exact */
export function assertPipeline(value) {
  exactKeys(value, ['pipelineStartDate', 'createdAt', 'createdByRunId'], 'pipeline')
  if (!isCalendarDate(value.pipelineStartDate))
    throw invalidPayload('pipeline.pipelineStartDate must be a real calendar date')
  assertInstant(value.createdAt, 'pipeline.createdAt')
  assertRunIdField(value.createdByRunId, 'pipeline.createdByRunId')
  return value
}

/**
 * `heads/current.json` exact — a STORED head: it exists only after the first observation (§3.5), so the
 * latest fields are never null; a candidate latest record carries its series; the series starts on or
 * before the latest observation.
 */
export function assertHead(value) {
  exactKeys(
    value,
    [
      'planHash',
      'latestObservationDate',
      'latestRecordKind',
      'latestRecordHash',
      'seriesId',
      'seriesStartDate',
      'previousSeriesCount',
      'stalePending',
      'updatedAt',
    ],
    'head'
  )
  if (!SHA256_RE.test(String(value.planHash)))
    throw invalidPayload('head.planHash must be sha256 hex')
  if (!isCalendarDate(value.latestObservationDate))
    throw invalidPayload(
      'head.latestObservationDate must be a real calendar date (a head is stored only after the first observation)'
    )
  if (!RECORD_KINDS.includes(value.latestRecordKind))
    throw invalidPayload('head.latestRecordKind must be candidate | rejected')
  if (!SHA256_RE.test(String(value.latestRecordHash)))
    throw invalidPayload('head.latestRecordHash must be sha256 hex')
  if (
    value.seriesId !== null &&
    !(typeof value.seriesId === 'string' && SERIES_ID_RE.test(value.seriesId))
  )
    throw invalidPayload('head.seriesId must be null or 16 hex chars')
  assertNullableDate(value.seriesStartDate, 'head.seriesStartDate')
  if ((value.seriesId === null) !== (value.seriesStartDate === null))
    throw invalidPayload('head.seriesId and head.seriesStartDate must both be set or both be null')
  if (value.latestRecordKind === 'candidate' && value.seriesId === null)
    throw invalidPayload(
      'a candidate latest record carries its series (head.seriesId / seriesStartDate)'
    )
  if (value.seriesStartDate !== null && !(value.seriesStartDate <= value.latestObservationDate))
    throw invalidPayload('head.seriesStartDate must not be after latestObservationDate')
  assertNonNegativeInteger(value.previousSeriesCount, 'head.previousSeriesCount')
  if (typeof value.stalePending !== 'boolean')
    throw invalidPayload('head.stalePending must be a boolean')
  assertInstant(value.updatedAt, 'head.updatedAt')
  return value
}

/** the head the runner uses when none is stored yet (§3.5): initial plan, nothing observed — never written as is */
export function virtualHead(initialPlanHash) {
  return {
    planHash: assertSha(initialPlanHash, 'planHash'),
    latestObservationDate: null,
    latestRecordKind: null,
    latestRecordHash: null,
    seriesId: null,
    seriesStartDate: null,
    previousSeriesCount: 0,
    stalePending: false,
  }
}

/**
 * §3.5 `planIdentityProjection(plan)` — reads plan bytes only; status / lease / timestamps /
 * abandonReason / supersedes.previousSeriesCount are NOT part of the identity.
 */
export function planIdentityProjection(plan) {
  return {
    hashSchema: PLAN_HASH_SCHEMA,
    calcVersion: plan.calcVersion,
    policyHash: plan.policyHash,
    portfolioId: plan.portfolioId,
    pipelineStartDate: plan.pipelineStartDate,
    revisionOf:
      plan.revisionOf === null
        ? null
        : {
            oldPlanHash: plan.revisionOf.oldPlanHash,
            rootObservationDate: plan.revisionOf.rootObservationDate,
            scanDigest: plan.revisionOf.scanDigest,
            attempt: plan.revisionOf.attempt,
          },
    supersedes: plan.supersedes === null ? null : { oldPlanHash: plan.supersedes.oldPlanHash },
  }
}
export const planHashOf = (plan) => hashRecord(planIdentityProjection(plan))

/** `generations/{planHash}/plan.json` exact, hash-consistent, lease exactly 240 s; `pid` / `planHash` bind the key */
export function assertPlan(value, { pid = null, planHash = null } = {}) {
  exactKeys(
    value,
    [
      'planHash',
      'portfolioId',
      'pipelineStartDate',
      'calcVersion',
      'policyHash',
      'revisionOf',
      'supersedes',
      'status',
      'abandonReason',
      'leaseOwner',
      'leaseExpiresAt',
      'createdAt',
      'updatedAt',
    ],
    'plan'
  )
  assertPortfolioId(value.portfolioId)
  if (!isCalendarDate(value.pipelineStartDate))
    throw invalidPayload('plan.pipelineStartDate must be a real calendar date')
  if (typeof value.calcVersion !== 'string' || !value.calcVersion)
    throw invalidPayload('plan.calcVersion must be a non-empty string')
  if (!SHA256_RE.test(String(value.policyHash)))
    throw invalidPayload('plan.policyHash must be sha256 hex')
  if (value.revisionOf !== null) {
    exactKeys(
      value.revisionOf,
      ['oldPlanHash', 'rootObservationDate', 'scanDigest', 'attempt'],
      'plan.revisionOf'
    )
    if (
      !SHA256_RE.test(String(value.revisionOf.oldPlanHash)) ||
      !SHA256_RE.test(String(value.revisionOf.scanDigest))
    )
      throw invalidPayload('plan.revisionOf hashes must be sha256 hex')
    if (!isCalendarDate(value.revisionOf.rootObservationDate))
      throw invalidPayload('plan.revisionOf.rootObservationDate must be a real calendar date')
    if (!Number.isSafeInteger(value.revisionOf.attempt) || value.revisionOf.attempt < 1)
      throw invalidPayload('plan.revisionOf.attempt must be a safe integer ≥ 1')
  }
  if (value.supersedes !== null) {
    exactKeys(value.supersedes, ['oldPlanHash', 'previousSeriesCount'], 'plan.supersedes')
    if (!SHA256_RE.test(String(value.supersedes.oldPlanHash)))
      throw invalidPayload('plan.supersedes.oldPlanHash must be sha256 hex')
    assertNonNegativeInteger(
      value.supersedes.previousSeriesCount,
      'plan.supersedes.previousSeriesCount'
    )
  }
  if (value.revisionOf !== null && value.supersedes !== null)
    throw invalidPayload('plan cannot be both a revision and a version upgrade')
  if (!PLAN_STATUSES.includes(value.status))
    throw invalidPayload(`plan.status must be ${PLAN_STATUSES.join(' | ')}`)
  if (
    value.status === 'abandoned'
      ? !ABANDON_REASONS.includes(value.abandonReason)
      : value.abandonReason !== null
  )
    throw invalidPayload(
      'plan.abandonReason must be set (to a known reason) exactly when status is abandoned'
    )
  assertRunIdField(value.leaseOwner, 'plan.leaseOwner')
  assertInstant(value.leaseExpiresAt, 'plan.leaseExpiresAt')
  assertInstant(value.createdAt, 'plan.createdAt')
  assertInstant(value.updatedAt, 'plan.updatedAt')
  if (Date.parse(value.updatedAt) < Date.parse(value.createdAt))
    throw invalidPayload('plan.updatedAt must not precede createdAt')
  if (
    value.status === 'active' &&
    Date.parse(value.leaseExpiresAt) - Date.parse(value.updatedAt) !== LEASE_MS
  )
    throw invalidPayload(
      `an active plan's lease expires exactly ${LEASE_MS / 1000} s after updatedAt (v26)`
    )
  const expected = planHashOf(value)
  if (value.planHash !== expected)
    throw invalidPayload(
      `plan.planHash ${value.planHash} is not the hash of its identity projection ${expected}`
    )
  if (planHash !== null && value.planHash !== planHash)
    throw mismatch(`plan under key ${planHash} carries planHash ${value.planHash}`)
  if (pid !== null && value.portfolioId !== pid)
    throw mismatch(`plan under portfolio ${pid} carries portfolioId ${value.portfolioId}`)
  return value
}

/**
 * §3.5 transitions only: create (`active`) · active→active (renewal / takeover) · active→done ·
 * active→abandoned (with a reason). `done` and `abandoned` are terminal. Identity, `supersedes`
 * (including its carried previousSeriesCount) and `createdAt` never change. active→active with another
 * leaseOwner is a takeover, allowed only once the held lease has expired at the taker's `updatedAt` (§3.5).
 */
export function assertPlanTransition(previous, next) {
  assertPlan(previous)
  assertPlan(next)
  if (previous.planHash !== next.planHash)
    throw typedError(HPI_PLAN_TRANSITION_INVALID, 'a transition must keep the plan identity')
  if (previous.status !== 'active')
    throw typedError(
      HPI_PLAN_TRANSITION_INVALID,
      `plan is ${previous.status} (terminal); no transition allowed`
    )
  if (previous.createdAt !== next.createdAt)
    throw typedError(HPI_PLAN_TRANSITION_INVALID, 'createdAt is immutable')
  if (
    hashRecord(previous.supersedes) !== hashRecord(next.supersedes) ||
    hashRecord(previous.revisionOf) !== hashRecord(next.revisionOf)
  )
    throw typedError(
      HPI_PLAN_TRANSITION_INVALID,
      'supersedes / revisionOf (including the carried previousSeriesCount) are immutable'
    )
  if (Date.parse(next.updatedAt) < Date.parse(previous.updatedAt))
    throw typedError(HPI_PLAN_TRANSITION_INVALID, 'updatedAt must not move backwards')
  if (
    next.status === 'active' &&
    next.leaseOwner !== previous.leaseOwner &&
    !(Date.parse(previous.leaseExpiresAt) < Date.parse(next.updatedAt))
  )
    throw typedError(
      HPI_PLAN_TRANSITION_INVALID,
      `takeover by ${next.leaseOwner}: the lease held by ${previous.leaseOwner} has not expired at ${next.updatedAt}`
    )
  return next
}

/** `stale/{root}-{scanDigest}-{attempt}.json` exact; bound to its key locator and generation when given */
export function assertStaleMarker(value, { planHash = null, locator = null } = {}) {
  exactKeys(
    value,
    [
      'rootObservationDate',
      'oldPlanHash',
      'newPlanHash',
      'scanDigest',
      'attempt',
      'affectedDates',
      'createdAt',
    ],
    'stale marker'
  )
  if (!isCalendarDate(value.rootObservationDate))
    throw invalidPayload('stale.rootObservationDate must be a real calendar date')
  if (
    !SHA256_RE.test(String(value.oldPlanHash)) ||
    !SHA256_RE.test(String(value.newPlanHash)) ||
    !SHA256_RE.test(String(value.scanDigest))
  )
    throw invalidPayload('stale hashes must be sha256 hex')
  if (value.oldPlanHash === value.newPlanHash)
    throw invalidPayload('stale.newPlanHash must differ from oldPlanHash')
  if (!Number.isSafeInteger(value.attempt) || value.attempt < 1)
    throw invalidPayload('stale.attempt must be a safe integer ≥ 1')
  if (
    !Array.isArray(value.affectedDates) ||
    value.affectedDates.length === 0 ||
    value.affectedDates[0] !== value.rootObservationDate
  )
    throw invalidPayload('stale.affectedDates must start at rootObservationDate')
  for (const [index, date] of value.affectedDates.entries()) {
    if (!isCalendarDate(date))
      throw invalidPayload(`stale.affectedDates[${index}] must be a real calendar date`)
    if (index > 0 && !(value.affectedDates[index - 1] < date))
      throw invalidPayload('stale.affectedDates must be strictly ascending')
  }
  assertInstant(value.createdAt, 'stale.createdAt')
  if (planHash !== null && value.oldPlanHash !== planHash)
    throw mismatch(
      `stale marker under generation ${planHash} carries oldPlanHash ${value.oldPlanHash}`
    )
  if (
    locator !== null &&
    (value.rootObservationDate !== locator.rootObservationDate ||
      value.scanDigest !== locator.scanDigest ||
      value.attempt !== locator.attempt)
  )
    throw mismatch('stale marker payload does not match its key locator')
  return value
}

/** an observation / conflict object: the builder's exact record (§3.3 shape, recordHash recomputed), bound to its key */
export function assertRecord(value, { economicDate = null, inputHash = null } = {}) {
  try {
    assertRecordShape(value)
  } catch (error) {
    throw invalidPayload(error instanceof Error ? error.message : String(error))
  }
  if (economicDate !== null && value.payload.observationDate !== economicDate)
    throw mismatch(`record under ${economicDate} observes ${value.payload.observationDate}`)
  if (inputHash !== null && value.inputHash !== inputHash)
    throw mismatch(`record under inputHash ${inputHash} carries ${value.inputHash}`)
  return value
}

const RUN_HEAD_KEYS = ['planHash', 'versionToken', 'latestObservationDate', 'latestRecordHash']
function isStrictlyAscending(values, label) {
  for (let index = 1; index < values.length; index += 1)
    if (!(values[index - 1] < values[index]))
      throw invalidPayload(`${label} must be strictly bytewise ascending and unique`)
}
function assertVersionTokenOrNull(value, label) {
  if (
    value !== null &&
    !(typeof value === 'string' && (GCS_GENERATION_RE.test(value) || isLocalVersion(value)))
  )
    throw invalidPayload(`${label} must be null or a positive decimal generation token`)
}
/** §3.7 C portfolio entry `head` — null iff not observed; virtual = three nulls, stored = three non-nulls */
function assertReceiptHead(value, label) {
  exactKeys(value, RUN_HEAD_KEYS, label)
  if (!SHA256_RE.test(String(value.planHash)))
    throw invalidPayload(`${label}.planHash must be sha256 hex`)
  assertVersionTokenOrNull(value.versionToken, `${label}.versionToken`)
  if (value.latestObservationDate !== null && !isCalendarDate(value.latestObservationDate))
    throw invalidPayload(`${label}.latestObservationDate must be null or a real calendar date`)
  assertNullableSha(value.latestRecordHash, `${label}.latestRecordHash`)
  const nulls = [value.versionToken, value.latestObservationDate, value.latestRecordHash].map(
    (field) => field === null
  )
  if (!(nulls.every(Boolean) || nulls.every((flag) => !flag)))
    throw invalidPayload(`${label} must be virtual (three nulls) or stored (three non-nulls)`)
  return value
}
function assertReceiptBasis(value, label) {
  exactKeys(value, ['planHash', 'versionToken'], label)
  if (!SHA256_RE.test(String(value.planHash)))
    throw invalidPayload(`${label}.planHash must be sha256 hex`)
  assertVersionTokenOrNull(value.versionToken, `${label}.versionToken`)
  return value
}
/** §3.7 C `repair` — scan + at most one retire and one abandon action, each with its fence evidence */
function assertReceiptRepair(value, label) {
  exactKeys(value, ['scan', 'actions', 'cleanupClass'], label)
  if (!REPAIR_SCANS.includes(value.scan))
    throw invalidPayload(`${label}.scan must be ${REPAIR_SCANS.join(' | ')}`)
  if (!Array.isArray(value.actions)) throw invalidPayload(`${label}.actions must be an array`)
  if (value.scan !== 'complete' && value.actions.length !== 0)
    throw invalidPayload(`${label}.actions must be empty when the scan did not complete`)
  const kinds = new Set()
  let maxClass = 0
  for (const [index, action] of value.actions.entries()) {
    const actionLabel = `${label}.actions[${index}]`
    exactKeys(action, ['target', 'kind', 'status', 'reason', 'detail', 'fence'], actionLabel)
    if (!SHA256_RE.test(String(action.target)))
      throw invalidPayload(`${actionLabel}.target must be sha256 hex`)
    if (!REPAIR_ACTION_KINDS.includes(action.kind))
      throw invalidPayload(`${actionLabel}.kind must be retire | abandon`)
    if (kinds.has(action.kind))
      throw invalidPayload(`${label}.actions may hold at most one ${action.kind}`)
    kinds.add(action.kind)
    if (!REPAIR_ACTION_STATUSES.includes(action.status))
      throw invalidPayload(`${actionLabel}.status must be ${REPAIR_ACTION_STATUSES.join(' | ')}`)
    if (action.kind === 'retire' && action.reason !== null)
      throw invalidPayload(`${actionLabel}.reason must be null for a retire`)
    if (action.kind === 'abandon' && !ABANDON_REASONS.includes(action.reason))
      throw invalidPayload(
        `${actionLabel}.reason must be ${ABANDON_REASONS.join(' | ')} for an abandon`
      )
    if (['done', 'noop'].includes(action.status) && action.detail !== null)
      throw invalidPayload(`${actionLabel}.detail must be null for ${action.status}`)
    if (action.status === 'deferred' && action.detail !== 'cas_conflict')
      throw invalidPayload(`${actionLabel}.detail must be 'cas_conflict' for deferred`)
    if (
      action.status.startsWith('failed_') &&
      !(typeof action.detail === 'string' && action.detail.length > 0)
    )
      throw invalidPayload(`${actionLabel}.detail must be a non-empty string for ${action.status}`)
    exactKeys(
      action.fence,
      ['headPlanHash', 'versionTokenAtRead1', 'versionTokenAtRead3'],
      `${actionLabel}.fence`
    )
    if (!SHA256_RE.test(String(action.fence.headPlanHash)))
      throw invalidPayload(`${actionLabel}.fence.headPlanHash must be sha256 hex`)
    assertVersionTokenOrNull(
      action.fence.versionTokenAtRead1,
      `${actionLabel}.fence.versionTokenAtRead1`
    )
    assertVersionTokenOrNull(
      action.fence.versionTokenAtRead3,
      `${actionLabel}.fence.versionTokenAtRead3`
    )
    maxClass = Math.max(maxClass, REPAIR_STATUS_CLASSES[action.status])
  }
  isStrictlyAscending(
    value.actions.map((action) => action.target),
    `${label}.actions[].target`
  )
  const expectedClass = value.scan === 'complete' ? maxClass : REPAIR_SCAN_CLASSES[value.scan]
  if (value.cleanupClass !== expectedClass)
    throw invalidPayload(`${label}.cleanupClass must be ${expectedClass}`)
  return value
}
const SUCCESS_DATE_STAGES = ['written', 'same_input_noop', 'resumed']
/**
 * One `portfolios[]` entry of a run receipt (§3.7 C): the same grammar serves the GCS receipt, the journal
 * receipt and the worker's `portfolio_done` frame — one validator, three surfaces.
 */
export function assertPortfolioEntry(portfolio, { targetDate, label = 'portfolio' }) {
  exactKeys(
    portfolio,
    [
      'portfolioId',
      'outcome',
      'outcomeClass',
      'stage',
      'detail',
      'headObserved',
      'head',
      'headReadback',
      'basisHead',
      'repair',
      'dates',
    ],
    label
  )
  assertPortfolioId(portfolio.portfolioId)
  if (!Object.hasOwn(OUTCOME_CLASSES, portfolio.outcome))
    throw invalidPayload(
      `${label}.outcome must be one of ${Object.keys(OUTCOME_CLASSES).join(' | ')}`
    )
  if (!PORTFOLIO_STAGES.includes(portfolio.stage))
    throw invalidPayload(`${label}.stage must be one of ${PORTFOLIO_STAGES.join(' | ')}`)
  if (portfolio.detail !== null && typeof portfolio.detail !== 'string')
    throw invalidPayload(`${label}.detail must be null or a string`)
  if (typeof portfolio.headObserved !== 'boolean')
    throw invalidPayload(`${label}.headObserved must be a boolean`)
  if ((portfolio.head === null) !== !portfolio.headObserved)
    throw invalidPayload(`${label}.head must be null iff headObserved is false`)
  if ((portfolio.basisHead === null) !== !portfolio.headObserved)
    throw invalidPayload(`${label}.basisHead must be null iff headObserved is false`)
  if (portfolio.head !== null) assertReceiptHead(portfolio.head, `${label}.head`)
  if (portfolio.basisHead !== null) assertReceiptBasis(portfolio.basisHead, `${label}.basisHead`)
  if (!HEAD_READBACKS.includes(portfolio.headReadback))
    throw invalidPayload(`${label}.headReadback must be ${HEAD_READBACKS.join(' | ')}`)
  const cleanSuccess = CLEAN_SUCCESS_OUTCOMES.includes(portfolio.outcome)
  if (
    portfolio.headReadback === 'not_attempted' &&
    cleanSuccess &&
    !(portfolio.outcome === 'resumed' && portfolio.stage === 'revision')
  ) {
    // clean-success paths read the head at the end; only the concurrent-completion `resumed` (dates: []) skips it via cas arbitration
    throw invalidPayload(
      `${label}.headReadback must be attempted for the clean-success outcome ${portfolio.outcome}`
    )
  }
  if (
    portfolio.headReadback !== 'not_attempted' &&
    !cleanSuccess &&
    !['storage_unavailable', 'runner_bug'].includes(portfolio.outcome)
  )
    throw invalidPayload(
      `${label}.headReadback is only attempted on clean-success paths (or their terminal-read failures)`
    )
  if (
    portfolio.headReadback === 'failed' &&
    !HEAD_READBACK_FAILED_DETAILS.includes(portfolio.detail)
  )
    throw invalidPayload(
      `${label}.detail must be ${HEAD_READBACK_FAILED_DETAILS.join(' | ')} when headReadback is failed`
    )
  if (portfolio.repair !== null) assertReceiptRepair(portfolio.repair, `${label}.repair`)
  const cleanupClass = portfolio.repair === null ? 0 : portfolio.repair.cleanupClass
  const expectedClass = Math.max(OUTCOME_CLASSES[portfolio.outcome], cleanupClass)
  if (portfolio.outcomeClass !== expectedClass)
    throw invalidPayload(
      `${label}.outcomeClass must be max(outcome class ${OUTCOME_CLASSES[portfolio.outcome]}, cleanup class ${cleanupClass}) = ${expectedClass}`
    )
  if (!Array.isArray(portfolio.dates)) throw invalidPayload(`${label}.dates must be an array`)
  if (!portfolio.headObserved && portfolio.dates.length !== 0)
    throw invalidPayload(`${label}.dates must be empty when no head was observed`)
  let sawFailure = false
  for (const [dateIndex, row] of portfolio.dates.entries()) {
    const rowLabel = `${label}.dates[${dateIndex}]`
    exactKeys(
      row,
      ['observationDate', 'stage', 'kind', 'recordHash', 'detail', 'planHash', 'basis'],
      rowLabel
    )
    if (!isCalendarDate(row.observationDate))
      throw invalidPayload(`${rowLabel}.observationDate must be a real calendar date`)
    if (row.observationDate > targetDate)
      throw invalidPayload(`${rowLabel}.observationDate must not exceed run.targetDate`)
    if (!DATE_STAGES.includes(row.stage))
      throw invalidPayload(`${rowLabel}.stage must be one of ${DATE_STAGES.join(' | ')}`)
    if (sawFailure) throw invalidPayload(`${rowLabel}: no row may follow a failure row`)
    if (row.kind !== null && !RECORD_KINDS.includes(row.kind))
      throw invalidPayload(`${rowLabel}.kind must be null | candidate | rejected`)
    assertNullableSha(row.recordHash, `${rowLabel}.recordHash`)
    const success = SUCCESS_DATE_STAGES.includes(row.stage)
    if (success && (row.kind === null || row.recordHash === null))
      throw invalidPayload(`${rowLabel}.kind and recordHash must be set on a ${row.stage} row`)
    if (!success && (row.kind !== null || row.recordHash !== null))
      throw invalidPayload(`${rowLabel}.kind and recordHash must be null on a ${row.stage} row`)
    if (
      row.stage === 'same_day_input_conflict' &&
      !(typeof row.detail === 'string' && SHA256_RE.test(row.detail))
    )
      throw invalidPayload(
        `${rowLabel}.detail must be the 64-hex newInputHash on a same_day_input_conflict row`
      )
    if (row.detail !== null && typeof row.detail !== 'string')
      throw invalidPayload(`${rowLabel}.detail must be null or a string`)
    if (!SHA256_RE.test(String(row.planHash)))
      throw invalidPayload(`${rowLabel}.planHash must be sha256 hex`)
    assertReceiptBasis(row.basis, `${rowLabel}.basis`)
    if (!success) sawFailure = true
  }
  isStrictlyAscending(
    portfolio.dates.map((row) => row.observationDate),
    `${label}.dates[].observationDate`
  )
  const stages = portfolio.dates.map((row) => row.stage)
  const last = stages[stages.length - 1] ?? null
  const allSuccess = stages.every((stage) => SUCCESS_DATE_STAGES.includes(stage))
  switch (portfolio.outcome) {
    case 'written':
      if (
        portfolio.stage !== 'done' ||
        !stages.length ||
        !allSuccess ||
        !stages.includes('written')
      )
        throw invalidPayload(
          `${label}: written needs stage done and success rows with at least one written row`
        )
      break
    case 'same_input_noop':
      if (
        portfolio.stage !== 'done' ||
        !stages.length ||
        !allSuccess ||
        stages.includes('written') ||
        stages.includes('resumed')
      )
        throw invalidPayload(
          `${label}: same_input_noop needs stage done and only same_input_noop rows`
        )
      break
    case 'resumed':
      if (portfolio.stage === 'revision') {
        if (stages.length || portfolio.detail !== 'completed_by_another_run')
          throw invalidPayload(
            `${label}: a concurrent-completion resumed has no rows and detail completed_by_another_run`
          )
      } else if (
        portfolio.stage !== 'done' ||
        !stages.length ||
        !allSuccess ||
        stages.includes('written') ||
        !stages.includes('resumed')
      )
        throw invalidPayload(
          `${label}: resumed needs stage done and success rows with a resumed row and no written row`
        )
      break
    case 'up_to_date':
      if (portfolio.stage !== 'done' || stages.length)
        throw invalidPayload(`${label}: up_to_date needs stage done and no rows`)
      break
    case 'same_day_input_conflict':
      if (portfolio.stage !== 'catch_up' || last !== 'same_day_input_conflict')
        throw invalidPayload(
          `${label}: same_day_input_conflict needs stage catch_up and a final conflict row`
        )
      break
    case 'builder_abort':
      if (!['catch_up', 'revision'].includes(portfolio.stage) || last !== 'builder_abort')
        throw invalidPayload(
          `${label}: builder_abort needs stage catch_up | revision and a final builder_abort row`
        )
      break
    case 'plan_busy':
      if (!['head_read', 'revision', 'version_check'].includes(portfolio.stage) || stages.length)
        throw invalidPayload(
          `${label}: plan_busy needs stage head_read | revision | version_check and no rows`
        )
      break
    case 'prerequisite_missing':
      if (
        portfolio.stage !== 'pipeline' ||
        stages.length ||
        portfolio.headObserved ||
        portfolio.repair !== null
      )
        throw invalidPayload(
          `${label}: prerequisite_missing needs stage pipeline, no head, no repair, no rows`
        )
      break
    case 'target_behind_head':
      if (
        portfolio.stage !== 'head_read' ||
        stages.length ||
        !portfolio.headObserved ||
        portfolio.repair !== null
      )
        throw invalidPayload(
          `${label}: target_behind_head needs stage head_read, an observed head, no repair, no rows`
        )
      break
    case 'storage_unavailable':
      if (['catch_up', 'revision'].includes(portfolio.stage)) {
        if (last !== 'storage_error')
          throw invalidPayload(
            `${label}: storage_unavailable inside the loop needs a final storage_error row`
          )
      } else if (portfolio.stage === 'done') {
        if (!allSuccess || portfolio.headReadback !== 'failed' || portfolio.detail !== 'timeout')
          throw invalidPayload(
            `${label}: storage_unavailable at done is a terminal-read timeout over success rows`
          )
      } else if (stages.length)
        throw invalidPayload(`${label}: storage_unavailable before the loop has no rows`)
      if (portfolio.stage === 'pipeline' && portfolio.headObserved)
        throw invalidPayload(`${label}: storage_unavailable at pipeline has no observed head`)
      break
    case 'cas_conflict':
      if (['head_read', 'repair'].includes(portfolio.stage)) {
        if (stages.length)
          throw invalidPayload(`${label}: cas_conflict at ${portfolio.stage} has no rows`)
      } else if (portfolio.stage === 'catch_up') {
        if (last !== 'cas_conflict')
          throw invalidPayload(
            `${label}: cas_conflict inside catch-up needs a final cas_conflict row`
          )
      } else if (['revision', 'version_check'].includes(portfolio.stage)) {
        if (!allSuccess)
          throw invalidPayload(`${label}: cas_conflict at a head switch keeps only success rows`)
      } else
        throw invalidPayload(
          `${label}: cas_conflict stage must be head_read | repair | catch_up | revision | version_check`
        )
      break
    case 'runner_bug':
      if (portfolio.headReadback === 'failed') {
        if (!allSuccess || portfolio.stage !== 'done')
          throw invalidPayload(
            `${label}: a runner_bug from the terminal read keeps success rows at stage done`
          )
      } else if (!allSuccess) throw invalidPayload(`${label}: runner_bug keeps only success rows`)
      break
    default:
      throw invalidPayload(`${label}.outcome ${portfolio.outcome} has no surface rule`)
  }
  return portfolio
}
/**
 * `runs/{runId}.json` exact (§3.7 C, v28): outer object + gates, portfolio entries with head / basisHead / repair,
 * rows with generation + basis, clean-success cardinality, failure-row-last, outcomeClass = max(outcome, cleanup),
 * exitCode = max outcomeClass, runId canonical.
 */
export function assertRunReceipt(value, { runId = null } = {}) {
  exactKeys(
    value,
    [
      'schemaVersion',
      'runId',
      'mode',
      'targetDate',
      'startedAt',
      'finishedAt',
      'exitCode',
      'portfolios',
    ],
    'run receipt'
  )
  if (value.schemaVersion !== 1) throw invalidPayload('run.schemaVersion must be 1')
  if (!RUN_MODES.includes(value.mode))
    throw invalidPayload(`run.mode must be ${RUN_MODES.join(' | ')}`)
  if (!isCalendarDate(value.targetDate))
    throw invalidPayload('run.targetDate must be a real calendar date')
  assertInstant(value.startedAt, 'run.startedAt')
  assertInstant(value.finishedAt, 'run.finishedAt')
  if (Date.parse(value.finishedAt) < Date.parse(value.startedAt))
    throw invalidPayload('run.finishedAt must not precede startedAt')
  if (value.runId !== runIdFrom(value.targetDate, value.startedAt))
    throw invalidPayload(
      `run.runId must be runIdFrom(targetDate, startedAt) = ${runIdFrom(value.targetDate, value.startedAt)}`
    )
  if (![0, 1, 2].includes(value.exitCode)) throw invalidPayload('run.exitCode must be 0 | 1 | 2')
  if (!Array.isArray(value.portfolios)) throw invalidPayload('run.portfolios must be an array')
  let maxClass = 0
  for (const [index, portfolio] of value.portfolios.entries()) {
    assertPortfolioEntry(portfolio, {
      targetDate: value.targetDate,
      label: `run.portfolios[${index}]`,
    })
    maxClass = Math.max(maxClass, portfolio.outcomeClass)
  }
  isStrictlyAscending(
    value.portfolios.map((portfolio) => portfolio.portfolioId),
    'run.portfolios[].portfolioId'
  )
  if (value.exitCode !== maxClass)
    throw invalidPayload(`run.exitCode ${value.exitCode} must be the max outcomeClass ${maxClass}`)
  if (runId !== null && value.runId !== runId)
    throw mismatch(`run receipt under ${runId} carries runId ${value.runId}`)
  return value
}

/** validate any stored payload by the anchored key it lives under (used by the hybrid store on write and read) */
export function assertStoredPayload(payload, descriptor) {
  const key = String(descriptor?.key || '')
  const parsed = parseKey(key)
  if (!parsed) throw invalidKey(`${key} is not an HPI store key`)
  switch (parsed.kind) {
    case 'pipeline':
      return assertPipeline(payload)
    case 'head':
      return assertHead(payload)
    case 'plan':
      return assertPlan(payload, { pid: parsed.pid, planHash: parsed.planHash })
    case 'observation':
      return assertRecord(payload, { economicDate: parsed.economicDate })
    case 'conflict':
      return assertRecord(payload, {
        economicDate: parsed.economicDate,
        inputHash: parsed.inputHash,
      })
    case 'stale':
      return assertStaleMarker(payload, { planHash: parsed.planHash, locator: parsed })
    case 'run':
      return assertRunReceipt(payload, { runId: parsed.runId })
    default:
      throw invalidKey(`${key} is not an HPI store key`)
  }
}

// ---------- store factory (remote-only) ----------

/** the logical key already carries the keyspace root; the local cache mirrors it under the data dir once */
function resolveLocalPath(key) {
  const root = process.env.STORAGE_LOCAL_DATA_DIR || path.join(process.cwd(), 'data')
  return path.join(root, String(key || '').replace(/^\/+/u, ''))
}
const notRemote = (detail) => typedError(HPI_STORE_NOT_REMOTE, detail)

/**
 * Build one keyspace's store — remote authority on a gcs primary, refused at construction otherwise.
 * @param {'shadow' | 'canonical'} mode
 * @param {{ authoritySource?: string, env?: NodeJS.ProcessEnv, createHybridStoreImpl?: typeof createHybridStore }} [options]
 */
export function createHoldingsPriceIndexStore(
  mode,
  {
    authoritySource = HPI_AUTHORITY_SOURCE,
    env = process.env,
    createHybridStoreImpl = createHybridStore,
  } = {}
) {
  const keyspace = HPI_KEYSPACES[assertMode(mode)]
  if (authoritySource !== 'remote')
    throw notRemote(`authoritySource must be 'remote', got '${authoritySource}'`)
  const configuredPrimary = String(env[`STORAGE_PRIMARY_${keyspace.envPrefix}`] || '')
    .trim()
    .toLowerCase()
  if (
    configuredPrimary &&
    configuredPrimary !== 'gcs' &&
    !(configuredPrimary === 'local' && localOnly(env))
  )
    throw notRemote(
      `STORAGE_PRIMARY_${keyspace.envPrefix} must be gcs (or unset) outside SSD mode, got '${configuredPrimary}'`
    )
  return createHybridStoreImpl({
    keyspaceId: keyspace.keyspaceId,
    loggerPrefix: keyspace.loggerPrefix,
    envPrefix: keyspace.envPrefix,
    storagePolicyFallback: 'gcs',
    localPath: resolveLocalPath,
    vercelKey: (key) => String(key || '').trim(),
    gcsKey: (key) => String(key || '').trim(),
    bucketClass: 'private',
    authoritySource: 'remote',
    promoteOnFallback: false,
    assertPayload: assertStoredPayload,
  })
}

/** @type {Record<string, ReturnType<typeof createHybridStore> | null>} */
const defaultStores = { shadow: null, canonical: null }
function getStore(mode, options = {}) {
  assertMode(mode)
  const store =
    options.store ||
    defaultStores[mode] ||
    (defaultStores[mode] = createHoldingsPriceIndexStore(mode))
  const policy =
    typeof store?.resolveStoragePolicy === 'function' ? store.resolveStoragePolicy(options) : null
  if (!policy) throw notRemote('store cannot report its effective storage policy')
  if (!supportsConditionalWrite(policy.primary))
    throw notRemote(
      `effective storage primary must be gcs outside SSD mode, got '${policy.primary || 'unknown'}' (${policy.source || 'policy'})`
    )
  return store
}
/** Test seam: forget the lazily built default stores. */
export function __resetHoldingsPriceIndexStoresForTest() {
  defaultStores.shadow = null
  defaultStores.canonical = null
}

const isVersionConflict = (error) =>
  error?.code === VERSION_CONFLICT || error?.name === 'VersionConflictError'

/**
 * §3.1 I/O boundary classification: a recognisable transient error is `storage_unavailable` (class 2,
 * retried by systemd); anything else (TypeError, schema violation, …) is a runner bug (class 1). The set
 * is the decision's: ENOTFOUND / ETIMEDOUT / ECONNRESET / EAI_AGAIN / HTTP 5xx / 429 / AbortError, plus
 * this store's own "read-back was not authoritative" (a breaker-open cache view). The set itself lives in the
 * leaf `io-transient.js`, shared with the security master's source classifier (#15).
 * @returns {'storage_unavailable' | null}
 */
export function classifyStorageError(error) {
  if (isTransientIoShape(error)) return STORAGE_UNAVAILABLE
  if (error?.code === HPI_READBACK_NOT_AUTHORITATIVE) return STORAGE_UNAVAILABLE
  return null
}

// ---------- authoritative reads, create-only and CAS primitives ----------

/**
 * A GCS generation token is a positive decimal (an existing object never has generation 0; 0 is only a create
 * precondition). Anything else — the breaker-open local cache's `local:…`, a missing generation stringified
 * to `null`, `0`, a non-decimal — is not authority (v26 (h)).
 */
const GCS_GENERATION_RE = /^[1-9][0-9]*$/u
function assertAuthoritativeToken(token, key) {
  const text = String(token ?? '')
  if (!(localOnly() ? isLocalVersion(text) : GCS_GENERATION_RE.test(text)))
    throw typedError(
      HPI_READBACK_NOT_AUTHORITATIVE,
      `read-back of ${key} is not a GCS generation (token ${JSON.stringify(text)}); refusing to decide on a cache view`
    )
  return text
}

/** read + validate; `{ payload: null, versionToken: null }` when absent; the token must be authoritative when present */
async function readOne(mode, key, assert, options) {
  const result = await getStore(mode, options).readWithVersion(key, options)
  if (!result?.payload) return { payload: null, versionToken: null }
  assert(result.payload)
  return {
    payload: result.payload,
    versionToken: assertAuthoritativeToken(result.versionToken, key),
  }
}

/**
 * Create-only write: `writeIfVersion(…, null)`. Three outcomes and no fourth: `created`; `exists`
 * (the same bytes are already there — a noop); `conflict` (different bytes under a key that is never
 * overwritten — the caller decides, e.g. `same_day_input_conflict`). The collision read-back is
 * schema-validated and must be an authoritative GCS read.
 */
async function createOnly(mode, key, payload, assert, options) {
  assert(payload)
  const store = getStore(mode, options)
  try {
    const result = await store.writeIfVersion(key, payload, null, options)
    return { outcome: 'created', key, payload, versionToken: result?.versionToken ?? null }
  } catch (error) {
    if (!isVersionConflict(error)) throw error
    const existing = await readOne(mode, key, assert, options)
    if (!existing.payload) throw error
    const same = hashRecord(existing.payload) === hashRecord(payload)
    return {
      outcome: same ? 'exists' : 'conflict',
      key,
      payload: existing.payload,
      versionToken: existing.versionToken,
    }
  }
}

/** @returns {Promise<{ outcome: 'created' | 'exists' | 'conflict', key: string, payload: any, versionToken: any }>} */
export async function createPipeline(mode, pid, pipeline, options = {}) {
  assertScopedPortfolioId(pid, options)
  return createOnly(mode, pipelineKey(mode, pid), pipeline, assertPipeline, options)
}
export async function readPipeline(mode, pid, options = {}) {
  assertScopedPortfolioId(pid, options)
  return readOne(mode, pipelineKey(mode, pid), assertPipeline, options)
}

export async function readHead(mode, pid, options = {}) {
  assertScopedPortfolioId(pid, options)
  return readOne(mode, headKey(mode, pid), assertHead, options)
}
/**
 * CAS the head: `expectedVersionToken === null` creates it (virtual head → first real head); a stale
 * token throws the store's version-conflict error, which the caller maps to a re-read (§3.5).
 */
export async function writeHead(mode, pid, head, expectedVersionToken, options = {}) {
  assertScopedPortfolioId(pid, options)
  assertHead(head)
  const result = await getStore(mode, options).writeIfVersion(
    headKey(mode, pid),
    head,
    expectedVersionToken,
    options
  )
  return { key: headKey(mode, pid), versionToken: result?.versionToken ?? null }
}

export async function readPlan(mode, pid, planHash, options = {}) {
  assertScopedPortfolioId(pid, options)
  return readOne(
    mode,
    planKey(mode, pid, planHash),
    (plan) => assertPlan(plan, { pid, planHash }),
    options
  )
}
/** create-only: an existing plan with the same bytes is `exists`; different bytes under the same planHash is `conflict` */
export async function createPlan(mode, pid, plan, options = {}) {
  assertScopedPortfolioId(pid, options)
  assertPlan(plan, { pid })
  if (plan.status !== 'active')
    throw typedError(HPI_PLAN_TRANSITION_INVALID, 'a plan is created active')
  return createOnly(
    mode,
    planKey(mode, pid, plan.planHash),
    plan,
    (value) => assertPlan(value, { pid, planHash: plan.planHash }),
    options
  )
}
/**
 * CAS a plan transition with the caller's fencing token. The store re-reads the plan AUTHORITATIVELY,
 * requires the stored token to be the caller's token and the stored bytes to be the caller's
 * `previous` (Codex R2: a token proves a generation, not the bytes the caller claims to hold), then
 * checks the transition stored → next and writes with that token.
 */
export async function casPlan(mode, pid, previous, next, expectedVersionToken, options = {}) {
  assertScopedPortfolioId(pid, options)
  assertPlan(previous, { pid })
  assertPlan(next, { pid })
  const key = planKey(mode, pid, next.planHash)
  const stored = await readOne(
    mode,
    key,
    (plan) => assertPlan(plan, { pid, planHash: next.planHash }),
    options
  )
  if (!stored.payload)
    throw typedError(
      VERSION_CONFLICT,
      `plan ${next.planHash} does not exist; nothing to transition`
    )
  if (stored.versionToken !== String(expectedVersionToken ?? ''))
    throw typedError(
      VERSION_CONFLICT,
      `plan ${next.planHash} is at generation ${stored.versionToken}, not the caller's ${expectedVersionToken}`
    )
  if (hashRecord(stored.payload) !== hashRecord(previous))
    throw typedError(
      HPI_PLAN_TRANSITION_INVALID,
      "the caller's previous is not the plan stored under its token"
    )
  assertPlanTransition(stored.payload, next)
  const result = await getStore(mode, options).writeIfVersion(
    key,
    next,
    expectedVersionToken,
    options
  )
  return { key, versionToken: result?.versionToken ?? null }
}

export async function createObservation(mode, pid, planHash, record, options = {}) {
  assertScopedPortfolioId(pid, options)
  const economicDate = record?.payload?.observationDate
  return createOnly(
    mode,
    observationKey(mode, pid, planHash, economicDate),
    record,
    (value) => assertRecord(value, { economicDate }),
    options
  )
}
export async function readObservation(mode, pid, planHash, economicDate, options = {}) {
  assertScopedPortfolioId(pid, options)
  return readOne(
    mode,
    observationKey(mode, pid, planHash, economicDate),
    (value) => assertRecord(value, { economicDate }),
    options
  )
}
export async function createConflict(mode, pid, planHash, record, options = {}) {
  assertScopedPortfolioId(pid, options)
  const economicDate = record?.payload?.observationDate
  const inputHash = record?.inputHash
  return createOnly(
    mode,
    conflictKey(mode, pid, planHash, economicDate, inputHash),
    record,
    (value) => assertRecord(value, { economicDate, inputHash }),
    options
  )
}
export async function createStaleMarker(mode, pid, planHash, marker, options = {}) {
  assertScopedPortfolioId(pid, options)
  const locator = {
    rootObservationDate: marker?.rootObservationDate,
    scanDigest: marker?.scanDigest,
    attempt: marker?.attempt,
  }
  return createOnly(
    mode,
    staleKey(mode, pid, planHash, locator.rootObservationDate, locator.scanDigest, locator.attempt),
    marker,
    (value) => assertStaleMarker(value, { planHash, locator }),
    options
  )
}
export async function readStaleMarker(mode, pid, planHash, locator, options = {}) {
  assertScopedPortfolioId(pid, options)
  return readOne(
    mode,
    staleKey(mode, pid, planHash, locator.rootObservationDate, locator.scanDigest, locator.attempt),
    (value) => assertStaleMarker(value, { planHash, locator }),
    options
  )
}
export async function createRunReceipt(mode, pid, receipt, options = {}) {
  assertScopedPortfolioId(pid, options)
  return createOnly(
    mode,
    runKey(mode, pid, receipt?.runId),
    receipt,
    (value) => assertRunReceipt(value, { runId: receipt?.runId }),
    options
  )
}

/** the stale markers of one generation — direct children only, parsed by the anchored key grammar, sorted by (root, scanDigest, attempt) */
export async function listStaleMarkers(mode, pid, planHash, options = {}) {
  assertScopedPortfolioId(pid, options)
  const prefix = staleDirectory(mode, pid, planHash)
  const items = await getStore(mode, options).list(prefix, options)
  const out = []
  for (const item of Array.isArray(items) ? items : []) {
    const key = typeof item === 'string' ? item : String(item?.key ?? item?.pathname ?? '')
    const parsed = parseKey(key)
    if (
      !parsed ||
      parsed.kind !== 'stale' ||
      parsed.mode !== mode ||
      parsed.pid !== pid ||
      parsed.planHash !== planHash
    )
      continue
    out.push({
      key,
      rootObservationDate: parsed.rootObservationDate,
      scanDigest: parsed.scanDigest,
      attempt: parsed.attempt,
    })
  }
  out.sort((a, b) =>
    a.rootObservationDate !== b.rootObservationDate
      ? a.rootObservationDate < b.rootObservationDate
        ? -1
        : 1
      : a.scanDigest !== b.scanDigest
        ? a.scanDigest < b.scanDigest
          ? -1
          : 1
        : a.attempt - b.attempt
  )
  return out
}
