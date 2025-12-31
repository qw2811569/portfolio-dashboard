// @ts-check

import { hashRecord } from './jcs.js'
import {
  BENCHMARK_SNAPSHOT_AUTHORITY_SOURCE,
  benchmarkSnapshotStore,
  getBenchmarkSnapshotStoreKey,
  listBenchmarkSnapshotKeys,
  readBenchmarkSnapshot,
  writeBenchmarkSnapshotStore,
} from './benchmark-snapshot-store.js'
import {
  FINANCIAL_SERIES_BASES,
  computeBasisMatchedReturn,
  createFinancialPricePoint,
} from '../../scripts/lib/total-return-calc.mjs'

const DEFAULT_TIMEZONE = 'Asia/Taipei'
const DEFAULT_HISTORY_DAYS = 90

export const BENCHMARK_SNAPSHOT_SCHEMA_VERSION = 2
export const BENCHMARK_SNAPSHOT_PREFIX = 'snapshot/benchmark'
export const DEFAULT_BENCHMARK_CODE = '0050'
export const DEFAULT_BENCHMARK_LABEL = '元大台灣50'
export const DEFAULT_BENCHMARK_PROXY_FOR = '^TWII'
export const DEFAULT_BENCHMARK_SOURCE = 'finmind:TaiwanStockPriceAdj'

function formatDateParts(value, timeZone = DEFAULT_TIMEZONE) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value)

  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return {
    year: byType.year,
    month: byType.month,
    day: byType.day,
  }
}

export function formatBenchmarkSnapshotDate(value = new Date(), timeZone = DEFAULT_TIMEZONE) {
  const { year, month, day } = formatDateParts(value, timeZone)
  return `${year}-${month}-${day}`
}

export function isIsoDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || '').trim())
}

function assertSnapshotDate(date) {
  const normalized = String(date || '').trim()
  if (!isIsoDate(normalized)) throw new Error('benchmark snapshot date must be YYYY-MM-DD')
  return normalized
}

function shiftDate(date, days) {
  const value = new Date(`${date}T00:00:00Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

function toFiniteOrNull(value) {
  if (value == null || typeof value === 'boolean') return null
  if (typeof value === 'string' && value.trim() === '') return null
  const numeric = Number(value)
  return Number.isFinite(numeric) ? numeric : null
}

function normalizeText(value, fallback = null) {
  const text = String(value || '').trim()
  return text || fallback
}

function getDefaultDateRange(now = new Date(), timeZone = DEFAULT_TIMEZONE) {
  const toDate = formatBenchmarkSnapshotDate(now, timeZone)
  const fromDate = shiftDate(toDate, -(DEFAULT_HISTORY_DAYS - 1))
  return { fromDate, toDate }
}

export function getBenchmarkSnapshotKey(date) {
  return getBenchmarkSnapshotStoreKey(assertSnapshotDate(date))
}

/**
 * HPI §2.3 — nested raw-price lane. Exact shape; the existing adjusted→total-return
 * fields are untouched. `sourceRecordHash` is the JCS hash of the two raw rows the
 * lane was computed from, so a reader can bind the observation to its source.
 */
export const PRICE_RETURN_LANE_SOURCE = 'finmind:TaiwanStockPrice'
export const PRICE_RETURN_LANE_KEYS = Object.freeze([
  'source',
  'inputBasis',
  'resultBasis',
  'previousDate',
  'date',
  'prevClose',
  'close',
  'returnPct',
  'sourceRecordHash',
])

/** The frozen 4-decimal price return between two closes. */
function priceReturnPct(prevClose, close) {
  return Math.round((close / prevClose - 1) * 100 * 10000) / 10000
}

/** The content hash a lane must carry: SHA-256(JCS({ source, previous, matched })). */
function priceReturnLaneHash({ previousDate, date, prevClose, close }) {
  return hashRecord({
    source: PRICE_RETURN_LANE_SOURCE,
    previous: { date: String(previousDate), close: prevClose },
    matched: { date: String(date), close },
  })
}

function isPositiveNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/**
 * Exact-shape AND exact-content check (Codex R8 on #1125: a lane whose numbers are
 * strings / arrays, whose `returnPct` is not the return of its endpoints, or whose
 * hash is any 64 hex chars was "exact" by key set only). The three numbers must be
 * finite JSON numbers, `returnPct` must equal the frozen 4-decimal return derived
 * from `prevClose` / `close`, and `sourceRecordHash` must equal the hash recomputed
 * from the endpoints. A malformed lane is dropped (null), never partially trusted.
 */
export function normalizePriceReturnLane(lane) {
  if (!lane || typeof lane !== 'object' || Array.isArray(lane)) return null
  const keys = Object.keys(lane).sort()
  const expected = [...PRICE_RETURN_LANE_KEYS].sort()
  if (keys.length !== expected.length || keys.some((k, i) => k !== expected[i])) return null
  if (
    lane.source !== PRICE_RETURN_LANE_SOURCE ||
    lane.inputBasis !== 'raw' ||
    lane.resultBasis !== 'price-return'
  )
    return null
  if (
    !isIsoDate(lane.date) ||
    !isIsoDate(lane.previousDate) ||
    !(String(lane.previousDate) < String(lane.date))
  )
    return null
  const { prevClose, close, returnPct } = lane
  if (!isPositiveNumber(prevClose) || !isPositiveNumber(close)) return null
  if (typeof returnPct !== 'number' || !Number.isFinite(returnPct)) return null
  if (returnPct !== priceReturnPct(prevClose, close)) return null
  if (typeof lane.sourceRecordHash !== 'string' || !/^[0-9a-f]{64}$/u.test(lane.sourceRecordHash))
    return null
  if (
    lane.sourceRecordHash !==
    priceReturnLaneHash({ previousDate: lane.previousDate, date: lane.date, prevClose, close })
  )
    return null
  return {
    source: PRICE_RETURN_LANE_SOURCE,
    inputBasis: 'raw',
    resultBasis: 'price-return',
    previousDate: String(lane.previousDate),
    date: String(lane.date),
    prevClose,
    close,
    returnPct,
    sourceRecordHash: lane.sourceRecordHash,
  }
}

/**
 * Build the raw-price lane from FinMind `TaiwanStockPrice` rows (`date`, `close`):
 * the last row on/before `snapshotDate` and the row before it. Returns null when
 * either endpoint is missing or non-positive — never a partial lane.
 */
export function buildPriceReturnLane({ rows = [], snapshotDate } = {}) {
  const date = assertSnapshotDate(snapshotDate)
  const sorted = (Array.isArray(rows) ? rows : [])
    .filter((row) => isIsoDate(row?.date) && String(row.date) <= date)
    .sort((left, right) => String(left.date).localeCompare(String(right.date)))
  const matched = sorted.at(-1) || null
  const previous = sorted.at(-2) || null
  if (!matched || !previous) return null
  const close = toFiniteOrNull(matched.close)
  const prevClose = toFiniteOrNull(previous.close)
  if (close == null || prevClose == null || close <= 0 || prevClose <= 0) return null
  const returnPct = priceReturnPct(prevClose, close)
  return normalizePriceReturnLane({
    source: PRICE_RETURN_LANE_SOURCE,
    inputBasis: 'raw',
    resultBasis: 'price-return',
    previousDate: String(previous.date),
    date: String(matched.date),
    prevClose,
    close,
    returnPct,
    sourceRecordHash: priceReturnLaneHash({
      previousDate: previous.date,
      date: matched.date,
      prevClose,
      close,
    }),
  })
}

/**
 * HPI §2.3 v30: the lane for a storage date is the observation `(previous, target)` fixed by the
 * calendar, not "the last two raw rows". Both endpoints need exactly one raw row and nothing may
 * sit between them; anything else is a null lane with a reason, never an older edge.
 */
export function buildPriceReturnLaneForTarget({ rows = [], target, previous } = {}) {
  if (!isIsoDate(target) || !isIsoDate(previous) || !(String(previous) < String(target))) {
    return { lane: null, reason: 'calendar_unresolved' }
  }
  const dated = (Array.isArray(rows) ? rows : []).filter((row) => isIsoDate(row?.date))
  const atTarget = dated.filter((row) => String(row.date) === target)
  const atPrevious = dated.filter((row) => String(row.date) === previous)
  if (atTarget.length === 0) return { lane: null, reason: 'raw_not_ready' }
  if (atPrevious.length === 0) return { lane: null, reason: 'raw_gap' }
  if (atTarget.length > 1 || atPrevious.length > 1) return { lane: null, reason: 'raw_duplicate' }
  if (dated.some((row) => String(row.date) > previous && String(row.date) < target)) {
    return { lane: null, reason: 'calendar_conflict' }
  }
  const close = toFiniteOrNull(atTarget[0].close)
  const prevClose = toFiniteOrNull(atPrevious[0].close)
  if (close == null || prevClose == null || close <= 0 || prevClose <= 0) {
    return { lane: null, reason: 'raw_invalid_close' }
  }
  const lane = normalizePriceReturnLane({
    source: PRICE_RETURN_LANE_SOURCE,
    inputBasis: 'raw',
    resultBasis: 'price-return',
    previousDate: previous,
    date: target,
    prevClose,
    close,
    returnPct: priceReturnPct(prevClose, close),
    sourceRecordHash: priceReturnLaneHash({
      previousDate: previous,
      date: target,
      prevClose,
      close,
    }),
  })
  return lane ? { lane, reason: null } : { lane: null, reason: 'lane_invalid' }
}

export const PRICE_RETURN_WRITE_SCHEMA_VERSION = 1
export const CALENDAR_FINGERPRINT_SCHEMA_VERSION = 1
export const CALENDAR_FINGERPRINT_ALGORITHM = 'sha256-path-prefixed'
export const CALENDAR_FINGERPRINT_FILES = Object.freeze([
  'src/lib/datetime.js',
  'src/lib/market.js',
  'src/lib/twse-holidays.js',
])
export const PRICE_RETURN_WRITE_STATUSES = Object.freeze([
  'ready',
  'kept_existing',
  'missing',
  'source_conflict',
  'not_current_date',
])

const SHA40 = /^[0-9a-f]{40}$/u
const SHA64 = /^[0-9a-f]{64}$/u

function hasExactKeys(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const actual = Object.keys(value).sort()
  const expected = [...keys].sort()
  return actual.length === expected.length && actual.every((key, i) => key === expected[i])
}

function isIsoInstant(value) {
  return typeof value === 'string' && value !== '' && !Number.isNaN(Date.parse(value))
}

function isNullableReleaseSha(value) {
  return value === null || (typeof value === 'string' && SHA40.test(value))
}

/** Exact shape of a calendar fingerprint (v30); anything else is null. */
export function normalizeCalendarFingerprint(value) {
  if (value === null) return null
  if (!hasExactKeys(value, ['schemaVersion', 'algorithm', 'files', 'digest', 'coveredThrough'])) {
    return null
  }
  if (value.schemaVersion !== CALENDAR_FINGERPRINT_SCHEMA_VERSION) return null
  if (value.algorithm !== CALENDAR_FINGERPRINT_ALGORITHM) return null
  if (
    !Array.isArray(value.files) ||
    value.files.length !== CALENDAR_FINGERPRINT_FILES.length ||
    value.files.some((file, i) => file !== CALENDAR_FINGERPRINT_FILES[i])
  ) {
    return null
  }
  if (typeof value.digest !== 'string' || !SHA64.test(value.digest)) return null
  if (!isIsoDate(value.coveredThrough)) return null
  return {
    schemaVersion: value.schemaVersion,
    algorithm: value.algorithm,
    files: [...value.files],
    digest: value.digest,
    coveredThrough: value.coveredThrough,
  }
}

function normalizeNullableFingerprint(value, onInvalid) {
  if (value === null) return null
  const fingerprint = normalizeCalendarFingerprint(value)
  if (!fingerprint) onInvalid()
  return fingerprint
}

/**
 * Exact `priceReturnWrite` (HPI §2.3 v30). `laneOrigin` is who produced the stored lane and is
 * only valid next to that very lane; `lastAttempt` is diagnostic only. Any deviation — extra or
 * missing keys, wrong types, an origin whose `laneHash` is not the lane's hash, an origin next to
 * a null lane — makes the whole field null, which a verifier must read as "identity unknown".
 */
export function normalizePriceReturnWrite(value, { lane = null } = {}) {
  if (!hasExactKeys(value, ['schemaVersion', 'laneOrigin', 'lastAttempt'])) return null
  if (value.schemaVersion !== PRICE_RETURN_WRITE_SCHEMA_VERSION) return null
  let invalid = false
  const markInvalid = () => {
    invalid = true
  }

  let laneOrigin = null
  if (value.laneOrigin !== null) {
    const origin = value.laneOrigin
    if (!hasExactKeys(origin, ['releaseSha', 'calendarFingerprint', 'laneHash', 'writtenAt'])) {
      return null
    }
    if (!isNullableReleaseSha(origin.releaseSha)) return null
    if (typeof origin.laneHash !== 'string' || !SHA64.test(origin.laneHash)) return null
    if (!isIsoInstant(origin.writtenAt)) return null
    if (!lane || origin.laneHash !== lane.sourceRecordHash) return null
    laneOrigin = {
      releaseSha: origin.releaseSha,
      calendarFingerprint: normalizeNullableFingerprint(origin.calendarFingerprint, markInvalid),
      laneHash: origin.laneHash,
      writtenAt: origin.writtenAt,
    }
  }

  const attempt = value.lastAttempt
  if (
    !hasExactKeys(attempt, [
      'at',
      'releaseSha',
      'calendarFingerprint',
      'target',
      'previous',
      'status',
      'reason',
    ])
  ) {
    return null
  }
  if (!isIsoInstant(attempt.at) || !isNullableReleaseSha(attempt.releaseSha)) return null
  if (attempt.target !== null && !isIsoDate(attempt.target)) return null
  if (attempt.previous !== null && !isIsoDate(attempt.previous)) return null
  if (!PRICE_RETURN_WRITE_STATUSES.includes(attempt.status)) return null
  if (attempt.reason !== null && (typeof attempt.reason !== 'string' || attempt.reason === '')) {
    return null
  }
  const lastAttempt = {
    at: attempt.at,
    releaseSha: attempt.releaseSha,
    calendarFingerprint: normalizeNullableFingerprint(attempt.calendarFingerprint, markInvalid),
    target: attempt.target,
    previous: attempt.previous,
    status: attempt.status,
    reason: attempt.reason,
  }
  if (invalid) return null

  return { schemaVersion: value.schemaVersion, laneOrigin, lastAttempt }
}

/**
 * Price-return series from the lanes (HPI §2.3): only exact lanes; when several
 * storage snapshots (a weekend, a holiday) carry the same `(previousDate, date)`
 * observation, only the EARLIEST storage snapshot is kept.
 */
export function buildBenchmarkPriceReturnSeries(snapshots = []) {
  const byObservation = new Map()
  const ordered = (Array.isArray(snapshots) ? snapshots : [])
    .map((snapshot) => normalizeBenchmarkSnapshot(snapshot))
    .filter((snapshot) => snapshot && snapshot.priceReturn)
    .sort((left, right) => left.date.localeCompare(right.date))
  for (const snapshot of ordered) {
    const lane = snapshot.priceReturn
    const key = `${lane.previousDate}→${lane.date}`
    if (byObservation.has(key)) continue
    byObservation.set(key, {
      storageDate: snapshot.date,
      date: lane.date,
      previousDate: lane.previousDate,
      returnPct: lane.returnPct,
      currentValue: lane.close,
      previousValue: lane.prevClose,
      basis: lane.resultBasis,
      inputBasis: lane.inputBasis,
      sourceRecordHash: lane.sourceRecordHash,
    })
  }
  return Array.from(byObservation.values()).sort((left, right) =>
    left.date.localeCompare(right.date)
  )
}

export function normalizeBenchmarkSnapshot(snapshot = {}) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null

  const date = assertSnapshotDate(snapshot.date)
  const close = toFiniteOrNull(snapshot.close)
  const prevClose = toFiniteOrNull(snapshot.prevClose)
  const spread =
    toFiniteOrNull(snapshot.spread) ??
    (close != null && prevClose != null ? Math.round((close - prevClose) * 1000) / 1000 : null)
  const basis =
    snapshot.basis === FINANCIAL_SERIES_BASES.TOTAL_RETURN
      ? FINANCIAL_SERIES_BASES.TOTAL_RETURN
      : null
  const inputBasis =
    snapshot.inputBasis === FINANCIAL_SERIES_BASES.ADJUSTED ? FINANCIAL_SERIES_BASES.ADJUSTED : null
  // Never infer a benchmark return from unlabeled legacy closes. Those closes were
  // raw and turn a mechanical ex-dividend step into a fake market crash.
  const returnPct =
    basis === FINANCIAL_SERIES_BASES.TOTAL_RETURN && inputBasis === FINANCIAL_SERIES_BASES.ADJUSTED
      ? (toFiniteOrNull(snapshot.returnPct) ??
        (close != null && prevClose != null && prevClose > 0
          ? Math.round((close / prevClose - 1) * 100 * 10000) / 10000
          : null))
      : null

  return {
    ...snapshot,
    schemaVersion: Math.max(1, Math.trunc(Number(snapshot.schemaVersion)) || 1),
    date,
    code: normalizeText(snapshot.code, DEFAULT_BENCHMARK_CODE),
    label: normalizeText(snapshot.label, DEFAULT_BENCHMARK_LABEL),
    proxyFor: normalizeText(snapshot.proxyFor, DEFAULT_BENCHMARK_PROXY_FOR),
    source: normalizeText(snapshot.source, DEFAULT_BENCHMARK_SOURCE),
    basis,
    inputBasis,
    previousDate: isIsoDate(snapshot.previousDate) ? String(snapshot.previousDate) : null,
    close,
    prevClose,
    spread,
    returnPct,
    open: toFiniteOrNull(snapshot.open),
    high: toFiniteOrNull(snapshot.high),
    low: toFiniteOrNull(snapshot.low),
    volume: toFiniteOrNull(snapshot.volume),
    fetchedAt: normalizeText(snapshot.fetchedAt),
    // HPI §2.3: pass the raw-price lane through only when it is exact
    priceReturn: normalizePriceReturnLane(snapshot.priceReturn),
    // HPI §2.3 v30: provenance is exact or null (identity unknown); legacy snapshots keep no key
    ...(Object.hasOwn(snapshot, 'priceReturnWrite')
      ? {
          priceReturnWrite: normalizePriceReturnWrite(snapshot.priceReturnWrite, {
            lane: normalizePriceReturnLane(snapshot.priceReturn),
          }),
        }
      : {}),
  }
}

/**
 * Build one benchmark snapshot from a single adjusted-price response vintage.
 * Computing both endpoints from the same response avoids cross-day adjusted-series
 * re-anchoring and makes an ex-dividend day a total-return observation, not a raw
 * price shock.
 */
export function buildAdjustedBenchmarkSnapshot({
  rows = [],
  snapshotDate,
  fetchedAt,
  priceReturn = null,
} = {}) {
  const date = assertSnapshotDate(snapshotDate)
  const sorted = (Array.isArray(rows) ? rows : [])
    .filter((row) => isIsoDate(row?.date) && String(row.date) <= date)
    .sort((left, right) => String(left.date).localeCompare(String(right.date)))
  const matched = sorted.at(-1) || null
  const previous = sorted.at(-2) || null
  if (!matched) return null

  const startPoint = createFinancialPricePoint({
    date: previous?.date ?? null,
    value: previous?.close,
    basis: FINANCIAL_SERIES_BASES.ADJUSTED,
    field: 'close',
  })
  const endPoint = createFinancialPricePoint({
    date: matched.date,
    value: matched.close,
    basis: FINANCIAL_SERIES_BASES.ADJUSTED,
    field: 'close',
  })
  const computed = computeBasisMatchedReturn({
    startPoint,
    endPoint,
    resultBasis: FINANCIAL_SERIES_BASES.TOTAL_RETURN,
  })
  const close = toFiniteOrNull(matched.close)
  const prevClose = toFiniteOrNull(previous?.close)

  return normalizeBenchmarkSnapshot({
    schemaVersion: BENCHMARK_SNAPSHOT_SCHEMA_VERSION,
    date,
    asOf: String(matched.date),
    requestedDate: date,
    sourceDate: String(matched.date),
    previousDate: previous ? String(previous.date) : null,
    isFallback: String(matched.date) !== date,
    code: DEFAULT_BENCHMARK_CODE,
    label: DEFAULT_BENCHMARK_LABEL,
    proxyFor: DEFAULT_BENCHMARK_PROXY_FOR,
    source: DEFAULT_BENCHMARK_SOURCE,
    basis: FINANCIAL_SERIES_BASES.TOTAL_RETURN,
    inputBasis: FINANCIAL_SERIES_BASES.ADJUSTED,
    close,
    prevClose,
    spread:
      close != null && prevClose != null ? Math.round((close - prevClose) * 1000) / 1000 : null,
    returnPct: computed.status === 'ok' ? computed.return_pct : null,
    open: matched.open,
    high: matched.max,
    low: matched.min,
    volume: matched.Trading_Volume,
    fetchedAt: fetchedAt || new Date().toISOString(),
    priceReturn,
  })
}

/**
 * Consume only certified adjusted→total-return observations. Legacy raw snapshots
 * are intentionally skipped instead of silently entering the z-score.
 */
export function buildBenchmarkReturnSeries(snapshots = []) {
  return (Array.isArray(snapshots) ? snapshots : [])
    .map((snapshot) => normalizeBenchmarkSnapshot(snapshot))
    .filter(
      (snapshot) =>
        snapshot &&
        snapshot.basis === FINANCIAL_SERIES_BASES.TOTAL_RETURN &&
        snapshot.inputBasis === FINANCIAL_SERIES_BASES.ADJUSTED &&
        isIsoDate(snapshot.date) &&
        isIsoDate(snapshot.previousDate) &&
        snapshot.returnPct != null &&
        Number.isFinite(snapshot.returnPct)
    )
    .map((snapshot) => ({
      date: snapshot.date,
      previousDate: snapshot.previousDate,
      returnPct: snapshot.returnPct,
      currentValue: snapshot.close,
      previousValue: snapshot.prevClose,
      basis: snapshot.basis,
      inputBasis: snapshot.inputBasis,
    }))
    .sort((left, right) => left.date.localeCompare(right.date))
}

function getFatalBenchmarkSnapshotRemoteErrors(result, primary, confirmedPrimaryWrite) {
  const remoteErrors = Array.isArray(result?.remoteErrors) ? result.remoteErrors : []
  if (!confirmedPrimaryWrite) return remoteErrors

  const shadowBackend = primary === 'gcs' ? 'vercel' : 'gcs'
  return remoteErrors.filter((item) => item?.backend !== shadowBackend)
}

function assertBenchmarkSnapshotRemoteWriteSucceeded(result, options = {}) {
  const policy = benchmarkSnapshotStore.resolveStoragePolicy(options)
  const primary = policy.primary
  if (!(BENCHMARK_SNAPSHOT_AUTHORITY_SOURCE === 'remote' && primary === 'gcs')) return

  const remoteResults = Array.isArray(result?.remoteResults) ? result.remoteResults : []
  const confirmedPrimaryWrite = remoteResults.some(
    (item) => item?.backend === primary && item?.status === 'written'
  )
  const remoteErrors = getFatalBenchmarkSnapshotRemoteErrors(result, primary, confirmedPrimaryWrite)
  if (remoteErrors.length === 0 && confirmedPrimaryWrite) return

  const error = new Error('[benchmark-snapshots] primary benchmark snapshot write failed')
  error.code = 'REMOTE_WRITE_FAILED'
  error.remoteErrors = remoteErrors
  error.cause =
    remoteErrors[0]?.error ||
    new Error(`[benchmark-snapshots] primary ${primary} write was not confirmed`)
  throw error
}

export async function writeBenchmarkSnapshot(snapshot, { token, ...options } = {}) {
  const normalized = normalizeBenchmarkSnapshot(snapshot)
  if (!normalized) throw new Error('benchmark snapshot payload is required')

  const writeResult = await writeBenchmarkSnapshotStore(normalized.date, normalized, {
    token,
    ...options,
  })
  assertBenchmarkSnapshotRemoteWriteSucceeded(writeResult, {
    token,
    ...options,
  })

  return normalized
}

export async function readBenchmarkSnapshots({ fromDate, toDate } = {}, options = {}) {
  const { now = new Date(), timeZone = DEFAULT_TIMEZONE } = options
  const range =
    isIsoDate(fromDate) && isIsoDate(toDate)
      ? { fromDate, toDate }
      : getDefaultDateRange(now, timeZone)

  const keys = await listBenchmarkSnapshotKeys(options)
  const dates = keys
    .map((key) => /^snapshot\/benchmark\/(\d{4}-\d{2}-\d{2})\.json$/.exec(String(key))?.[1] || null)
    .filter((date) => date && date >= range.fromDate && date <= range.toDate)

  const snapshots = await Promise.all(dates.map((date) => readBenchmarkSnapshot(date, options)))

  return snapshots
    .map((snapshot) => normalizeBenchmarkSnapshot(snapshot))
    .filter(Boolean)
    .sort((left, right) => left.date.localeCompare(right.date))
}
