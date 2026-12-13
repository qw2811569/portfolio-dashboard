// @ts-check

// HPI §2.3 v31 (PR-HPI-3g): the verifier of the benchmark price-return lane written by 3f.
// Decision: docs/decisions/2026-09-09-holdings-price-index.md §2.3 v30 (3g contract) + v31.
// Everything here is pure: the CLI in scripts/verify-benchmark-price-return.mjs does the I/O.

import { localOnly, isLocalVersion } from './local-authority.js'
import { hashRecord } from './jcs.js'
import { isTradingDay, resolveLastTradingDayKey } from '../../src/lib/market.js'
import { toNullableNumber } from '../../src/lib/numericUtils.js'
import { HOLIDAY_CALENDAR_COVERED_THROUGH } from '../../src/lib/twse-holidays.js'
import {
  PRICE_RETURN_WRITE_SCHEMA_VERSION,
  isIsoDate,
  normalizePriceReturnLane,
  normalizePriceReturnWrite,
} from './benchmark-snapshots.js'

export const BENCHMARK_VERDICT_SCHEMA_VERSION = 1
export const BENCHMARK_VERDICTS = Object.freeze([
  'verified',
  'missing_key',
  'missing_lane',
  'mismatch',
  'source_unverifiable',
  'identity_unknown',
])
export const BENCHMARK_VERDICT_MAX_AGE_MS = 48 * 60 * 60 * 1000
const isAuthoritativeVersion = (token) =>
  localOnly() ? isLocalVersion(token) : /^\d+$/u.test(token)

function previousCalendarDayKey(dateKey) {
  const cursor = new Date(`${dateKey}T00:00:00Z`)
  cursor.setUTCDate(cursor.getUTCDate() - 1)
  return cursor.toISOString().slice(0, 10)
}

/**
 * Frozen v1 rules (§2.3 v30 + the v1 algorithm definition). A later change of meaning is a v2
 * entry here, never an edit of v1. This is its own copy on purpose: the verifier must not share
 * the writer's builder, or a builder bug would verify itself.
 */
const RULES_V1 = Object.freeze({
  /** (P,T) for storage date S with the runner's CURRENT calendar (A1). */
  resolveObservation(storageDate, calendar) {
    const { resolveLastTradingDay, isTradingDayKey, coveredThrough } = calendar
    const targetStart = previousCalendarDayKey(storageDate)
    if (!isIsoDate(coveredThrough) || targetStart > coveredThrough) return null
    const target = resolveLastTradingDay(targetStart)
    if (!isIsoDate(target) || target > targetStart || !isTradingDayKey(target)) return null
    const previousStart = previousCalendarDayKey(target)
    const previous = resolveLastTradingDay(previousStart)
    if (!isIsoDate(previous) || previous > previousStart || !isTradingDayKey(previous)) return null
    return { previousDate: previous, date: target }
  },

  /**
   * Re-derive the lane's hash from the raw rows. Only a complete, parseable fetch can say
   * `mismatch`; anything that stops the endpoints from being read is `source_unverifiable`.
   */
  recheckLane({ previousDate, date }, rows) {
    const dated = (Array.isArray(rows) ? rows : []).filter((row) => isIsoDate(row?.date))
    const atT = dated.filter((row) => String(row.date) === date)
    const atP = dated.filter((row) => String(row.date) === previousDate)
    if (atT.length === 0 || atP.length === 0) {
      return { verdict: 'source_unverifiable', reason: 'raw_endpoint_missing' }
    }
    if (atT.length > 1 || atP.length > 1) {
      return { verdict: 'source_unverifiable', reason: 'raw_duplicate' }
    }
    if (dated.some((row) => String(row.date) > previousDate && String(row.date) < date)) {
      return { verdict: 'mismatch', reason: 'calendar_conflict' }
    }
    const close = toNullableNumber(atT[0].close)
    const prevClose = toNullableNumber(atP[0].close)
    if (close == null || prevClose == null || close <= 0 || prevClose <= 0) {
      return { verdict: 'mismatch', reason: 'raw_invalid_close' }
    }
    return {
      verdict: null,
      reason: null,
      hash: hashRecord({
        source: 'finmind:TaiwanStockPrice',
        previous: { date: previousDate, close: prevClose },
        matched: { date, close },
      }),
    }
  },
})

export const PRICE_RETURN_VERIFY_RULES = Object.freeze({ 1: RULES_V1 })

export const DEFAULT_VERIFIER_CALENDAR = Object.freeze({
  resolveLastTradingDay: resolveLastTradingDayKey,
  isTradingDayKey: isTradingDay,
  coveredThrough: HOLIDAY_CALENDAR_COVERED_THROUGH,
})

/** The (P,T) a storage date needs raw rows for, or null when the calendar cannot say. */
export function observationForStorageDate(
  storageDate,
  { calendar = DEFAULT_VERIFIER_CALENDAR } = {}
) {
  if (!isIsoDate(storageDate)) return null
  return RULES_V1.resolveObservation(storageDate, calendar)
}

/**
 * Classify one storage date (§2.3 v31 G4). `benchmark` is the authoritative read of the key:
 * `null` when the key does not exist, otherwise `{ payload, versionToken }`. `raw` is either
 * `{ rows }` or `{ error }` for the one raw fetch covering the window.
 */
export function classifyStorageDate({
  storageDate,
  benchmark,
  raw,
  calendar = DEFAULT_VERIFIER_CALENDAR,
}) {
  const result = (verdict, reason, extra = {}) => ({
    storageDate,
    verdict,
    reason,
    observation: null,
    laneHash: null,
    benchmarkGeneration: benchmark ? String(benchmark.versionToken ?? '') || null : null,
    ...extra,
  })

  if (!benchmark) return result('missing_key', null)
  const payload =
    benchmark.payload && typeof benchmark.payload === 'object' ? benchmark.payload : {}

  // Judge the RAW field before any normaliser: a broken lane would otherwise read as null.
  const rawLane = Object.hasOwn(payload, 'priceReturn') ? payload.priceReturn : null
  if (rawLane === null) {
    const write = normalizePriceReturnWrite(payload.priceReturnWrite, { lane: null })
    return result('missing_lane', write?.lastAttempt?.reason ?? null)
  }
  const lane = normalizePriceReturnLane(rawLane)
  if (!lane) return result('identity_unknown', 'invalid_lane')
  const bound = {
    observation: { previousDate: lane.previousDate, date: lane.date },
    laneHash: lane.sourceRecordHash,
  }

  const rawWrite = payload.priceReturnWrite
  if (
    !rawWrite ||
    typeof rawWrite !== 'object' ||
    rawWrite.schemaVersion !== PRICE_RETURN_WRITE_SCHEMA_VERSION ||
    !PRICE_RETURN_VERIFY_RULES[rawWrite.schemaVersion]
  ) {
    return result('identity_unknown', 'unsupported_version', bound)
  }
  const write = normalizePriceReturnWrite(rawWrite, { lane })
  if (!write) return result('identity_unknown', 'provenance_invalid', bound)
  if (!write.laneOrigin) return result('identity_unknown', 'origin_unknown', bound)

  const rules = PRICE_RETURN_VERIFY_RULES[rawWrite.schemaVersion]
  const expected = rules.resolveObservation(storageDate, calendar)
  if (!expected) return result('identity_unknown', 'calendar_unresolved', bound)
  if (expected.previousDate !== lane.previousDate || expected.date !== lane.date) {
    return result('identity_unknown', 'observation_changed', bound)
  }

  if (!raw || raw.error) return result('source_unverifiable', 'fetch_failed', bound)
  const recheck = rules.recheckLane(expected, raw.rows)
  if (recheck.verdict) return result(recheck.verdict, recheck.reason, bound)
  if (recheck.hash !== lane.sourceRecordHash) return result('mismatch', 'hash_mismatch', bound)
  return result('verified', null, bound)
}

function isIsoInstant(value) {
  return typeof value === 'string' && value !== '' && !Number.isNaN(Date.parse(value))
}

function hasExactKeys(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const actual = Object.keys(value).sort()
  const expected = [...keys].sort()
  return actual.length === expected.length && actual.every((key, i) => key === expected[i])
}

const VERDICT_KEYS = Object.freeze([
  'schemaVersion',
  'storageDate',
  'ruleVersion',
  'runId',
  'checkedAt',
  'benchmarkGeneration',
  'observation',
  'laneHash',
  'verdict',
  'reason',
])

/** Exact verdict payload (§2.3 v31 G2); anything else is null. */
export function normalizeBenchmarkVerdict(value) {
  if (!hasExactKeys(value, VERDICT_KEYS)) return null
  if (value.schemaVersion !== BENCHMARK_VERDICT_SCHEMA_VERSION) return null
  if (!isIsoDate(value.storageDate)) return null
  if (!Number.isInteger(value.ruleVersion) || !PRICE_RETURN_VERIFY_RULES[value.ruleVersion])
    return null
  if (typeof value.runId !== 'string' || value.runId === '') return null
  if (!isIsoInstant(value.checkedAt)) return null
  if (
    value.benchmarkGeneration !== null &&
    !(
      typeof value.benchmarkGeneration === 'string' &&
      isAuthoritativeVersion(value.benchmarkGeneration)
    )
  ) {
    return null
  }
  if (value.observation !== null) {
    if (!hasExactKeys(value.observation, ['previousDate', 'date'])) return null
    if (!isIsoDate(value.observation.previousDate) || !isIsoDate(value.observation.date))
      return null
  }
  if (
    value.laneHash !== null &&
    !(typeof value.laneHash === 'string' && /^[0-9a-f]{64}$/u.test(value.laneHash))
  ) {
    return null
  }
  if (!BENCHMARK_VERDICTS.includes(value.verdict)) return null
  if (value.reason !== null && (typeof value.reason !== 'string' || value.reason === ''))
    return null
  return {
    ...value,
    observation: value.observation ? { ...value.observation } : null,
  }
}

export function buildBenchmarkVerdict(classified, { runId, checkedAt, ruleVersion = 1 }) {
  return {
    schemaVersion: BENCHMARK_VERDICT_SCHEMA_VERSION,
    storageDate: classified.storageDate,
    ruleVersion,
    runId,
    checkedAt,
    benchmarkGeneration: classified.benchmarkGeneration,
    observation: classified.observation,
    laneHash: classified.laneHash,
    verdict: classified.verdict,
    reason: classified.reason,
  }
}

/**
 * Reader admission for one selected storage date (§2.3 v31 G5, HPI-4's contract). Both reads must
 * be authoritative (a GCS generation token); anything short of a fresh `verified` verdict bound to
 * this exact key generation, lane hash and endpoints keeps the observation out of the 20 links.
 */
export function evaluateBenchmarkAdmission({ storageDate, benchmark, verdict, now }) {
  const deny = (reason) => ({ admitted: false, reason })
  if (!benchmark) return deny('benchmark_missing')
  if (!isAuthoritativeVersion(String(benchmark.versionToken ?? '')))
    return deny('benchmark_not_authoritative')
  const lane = normalizePriceReturnLane(benchmark.payload?.priceReturn ?? null)
  if (!lane) return deny('lane_missing')
  if (!verdict) return deny('verdict_missing')
  if (!isAuthoritativeVersion(String(verdict.versionToken ?? '')))
    return deny('verdict_not_authoritative')
  const v = normalizeBenchmarkVerdict(verdict.payload)
  if (!v) return deny('verdict_invalid')
  if (v.verdict !== 'verified') return deny(`verdict_${v.verdict}`)
  if (v.storageDate !== storageDate) return deny('verdict_other_date')
  if (v.benchmarkGeneration !== String(benchmark.versionToken))
    return deny('verdict_other_generation')
  if (v.laneHash !== lane.sourceRecordHash) return deny('verdict_other_lane')
  if (v.observation?.previousDate !== lane.previousDate || v.observation?.date !== lane.date) {
    return deny('verdict_other_observation')
  }
  const age = new Date(now).getTime() - Date.parse(v.checkedAt)
  if (!(age >= 0)) return deny('verdict_from_future')
  if (age > BENCHMARK_VERDICT_MAX_AGE_MS) return deny('verdict_stale')
  return { admitted: true, reason: null }
}
