// @ts-check

// HPI §2.3 v30 writer contract (PR-HPI-3f): the benchmark snapshot's raw price-return lane.
// Decision: docs/decisions/2026-09-09-holdings-price-index.md §2.3 v30.

import { supportsConditionalWrite, localOnly, isLocalVersion } from './local-authority.js'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { isTradingDay, resolveLastTradingDayKey } from '../../src/lib/market.js'
import { HOLIDAY_CALENDAR_COVERED_THROUGH } from '../../src/lib/twse-holidays.js'
import {
  CALENDAR_FINGERPRINT_ALGORITHM,
  CALENDAR_FINGERPRINT_FILES,
  CALENDAR_FINGERPRINT_SCHEMA_VERSION,
  PRICE_RETURN_WRITE_SCHEMA_VERSION,
  isIsoDate,
  normalizeBenchmarkSnapshot,
  normalizePriceReturnLane,
  normalizePriceReturnWrite,
} from './benchmark-snapshots.js'
import { benchmarkSnapshotStore, getBenchmarkSnapshotStoreKey } from './benchmark-snapshot-store.js'
import { formatDailySnapshotDate } from './daily-snapshot.js'

export const BENCHMARK_LANE_CAS_ATTEMPTS = 3
const GCS_GENERATION = /^\d+$/u
const RELEASE_MANIFEST = '.jcv-release-manifest.json'

function previousCalendarDayKey(dateKey) {
  const cursor = new Date(`${dateKey}T00:00:00Z`)
  cursor.setUTCDate(cursor.getUTCDate() - 1)
  return cursor.toISOString().slice(0, 10)
}

/**
 * The observation a storage date owns: `T` = last trading day before S, `P` = last trading day
 * before T (the same calendar rule as the HPI runner target, §3.7 G8). Every day the resolver
 * walks is at or before its start key, so checking the start key against `coveredThrough` covers
 * every day it looked at. The resolver's 16-day guard returns its input even when that is not a
 * trading day — that result is rejected here, not used.
 */
export function resolvePriceReturnObservation(
  storageDate,
  { coveredThrough = HOLIDAY_CALENDAR_COVERED_THROUGH } = {}
) {
  const unresolved = { target: null, previous: null, reason: 'calendar_unresolved' }
  if (!isIsoDate(storageDate) || !isIsoDate(coveredThrough)) return unresolved
  const targetStart = previousCalendarDayKey(storageDate)
  if (targetStart > coveredThrough) return unresolved
  const target = resolveLastTradingDayKey(targetStart)
  if (!isIsoDate(target) || target > targetStart || !isTradingDay(target)) return unresolved
  const previousStart = previousCalendarDayKey(target)
  const previous = resolveLastTradingDayKey(previousStart)
  if (!isIsoDate(previous) || previous > previousStart || !isTradingDay(previous)) return unresolved
  return { target, previous, reason: null }
}

/** `<path>\0<decimal byte length>\0<bytes>` per file, in the fixed order, then sha256. */
export function computeCalendarFingerprint(
  releaseRoot,
  { readFile = readFileSync, coveredThrough = HOLIDAY_CALENDAR_COVERED_THROUGH } = {}
) {
  const hash = createHash('sha256')
  for (const file of CALENDAR_FINGERPRINT_FILES) {
    let bytes
    try {
      bytes = readFile(path.join(releaseRoot, file))
    } catch {
      return null
    }
    const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
    hash.update(`${file}\0${buffer.length}\0`, 'utf8')
    hash.update(buffer)
  }
  return {
    schemaVersion: CALENDAR_FINGERPRINT_SCHEMA_VERSION,
    algorithm: CALENDAR_FINGERPRINT_ALGORITHM,
    files: [...CALENDAR_FINGERPRINT_FILES],
    digest: hash.digest('hex'),
    coveredThrough,
  }
}

/** The running release's own manifest; never the working tree's git. Absent or malformed → null. */
export function readReleaseSha(releaseRoot, { readFile = readFileSync } = {}) {
  try {
    const manifest = JSON.parse(String(readFile(path.join(releaseRoot, RELEASE_MANIFEST), 'utf8')))
    const sha = String(manifest?.targetSha || '').trim()
    return /^[0-9a-f]{40}$/u.test(sha) ? sha : null
  } catch {
    return null
  }
}

export function resolveBenchmarkWriterIdentity(releaseRoot, options = {}) {
  return {
    releaseSha: readReleaseSha(releaseRoot, options),
    calendarFingerprint: computeCalendarFingerprint(releaseRoot, options),
  }
}

/**
 * Pure merge of one CAS attempt. `existing` is the raw object read from the key (or null),
 * `incoming` the adjusted snapshot for the same date. The lane rules, in order:
 *   - an existing non-null lane that fails the exact normaliser → do not write this key;
 *   - not the wall-clock day → keep the existing lane and laneOrigin as they are;
 *   - existing exact lane → keep it and its origin, whatever this attempt computed;
 *   - otherwise (no key, or a null lane) → this attempt's lane, with a new origin if exact.
 */
export function mergeBenchmarkSnapshotForWrite({
  existing = null,
  incoming,
  lane = null,
  laneReason = null,
  observation = { target: null, previous: null },
  isCurrentDate,
  identity = { releaseSha: null, calendarFingerprint: null },
  attemptAt,
}) {
  const rawExistingLane = existing?.priceReturn ?? null
  const existingLane = normalizePriceReturnLane(rawExistingLane)
  if (rawExistingLane !== null && !existingLane) {
    return { write: false, status: 'degraded', reason: 'existing_lane_invalid' }
  }
  const existingWrite = existing
    ? normalizePriceReturnWrite(existing.priceReturnWrite, { lane: existingLane })
    : null
  const existingOrigin = existingWrite?.laneOrigin ?? null

  let finalLane
  let laneOrigin
  let status
  let reason = null
  if (!isCurrentDate) {
    finalLane = existingLane
    laneOrigin = existingOrigin
    status = 'not_current_date'
  } else if (existingLane) {
    finalLane = existingLane
    laneOrigin = existingOrigin
    if (lane && lane.sourceRecordHash !== existingLane.sourceRecordHash) {
      status = 'source_conflict'
    } else if (lane) {
      status = 'ready'
    } else {
      status = 'kept_existing'
      reason = laneReason
    }
  } else if (lane) {
    finalLane = lane
    laneOrigin = {
      releaseSha: identity.releaseSha,
      calendarFingerprint: identity.calendarFingerprint,
      laneHash: lane.sourceRecordHash,
      writtenAt: attemptAt,
    }
    status = 'ready'
  } else {
    finalLane = null
    laneOrigin = null
    status = 'missing'
    reason = laneReason
  }

  const priceReturnWrite = {
    schemaVersion: PRICE_RETURN_WRITE_SCHEMA_VERSION,
    laneOrigin,
    lastAttempt: {
      at: attemptAt,
      releaseSha: identity.releaseSha,
      calendarFingerprint: identity.calendarFingerprint,
      target: observation.target ?? null,
      previous: observation.previous ?? null,
      status,
      reason,
    },
  }
  const payload = normalizeBenchmarkSnapshot({
    ...incoming,
    priceReturn: finalLane,
    priceReturnWrite,
  })
  // One normalise, then prove nothing was dropped on the way out.
  if (!payload || (finalLane && !payload.priceReturn) || !payload.priceReturnWrite) {
    return { write: false, status: 'degraded', reason: 'payload_invalid' }
  }
  return {
    write: true,
    payload,
    status,
    reason,
    // `wrote`: this attempt put a new lane in (null → exact). `preserved`: an existing key's lane
    // was left as it was (for a non-current date that is simply "the key existed").
    wrote: isCurrentDate && !existingLane && Boolean(lane),
    preserved: isCurrentDate ? Boolean(existingLane) : Boolean(existing),
  }
}

function isVersionConflict(error) {
  return error?.code === 'VERSION_CONFLICT'
}

/**
 * CAS-write the benchmark key. Every attempt re-reads the wall clock, re-reads the key and
 * re-merges from scratch; a 412 never reuses the previous attempt's payload. Returns the
 * `benchmarkLane` receipt; `keyWritten:false` means the key was left exactly as it was.
 */
export async function writeBenchmarkSnapshotCas({
  incoming,
  lane = null,
  laneReason = null,
  observation = { target: null, previous: null },
  identity,
  wallClock = () => new Date(),
  store = benchmarkSnapshotStore,
  maxAttempts = BENCHMARK_LANE_CAS_ATTEMPTS,
  ...options
}) {
  const storageDate = incoming?.date
  const key = getBenchmarkSnapshotStoreKey(storageDate)
  const receipt = (fields) => ({
    storageDate,
    target: observation.target ?? null,
    previous: observation.previous ?? null,
    ...fields,
  })

  if (!supportsConditionalWrite(store.resolveStoragePolicy(options).primary)) {
    return receipt({
      status: 'degraded',
      reason: 'authority_not_gcs',
      wrote: false,
      preserved: false,
      keyWritten: false,
    })
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let read
    try {
      read = await store.readWithVersion(key, options)
    } catch (error) {
      return receipt({
        status: 'degraded',
        reason: 'read_failed',
        wrote: false,
        preserved: false,
        keyWritten: false,
        error: error?.message || String(error),
      })
    }
    const token = read?.versionToken ?? null
    if (
      token !== null &&
      !(localOnly() ? isLocalVersion(token) : GCS_GENERATION.test(String(token)))
    ) {
      return receipt({
        status: 'degraded',
        reason: 'non_gcs_token',
        wrote: false,
        preserved: false,
        keyWritten: false,
      })
    }

    // Read the clock after the key: a slow read that crosses Taipei midnight must not carry
    // the previous day's "is current" into this write (Codex R17).
    const now = wallClock()
    const isCurrentDate = formatDailySnapshotDate(now) === storageDate

    const merged = mergeBenchmarkSnapshotForWrite({
      existing: read?.payload ?? null,
      incoming,
      lane,
      laneReason,
      observation,
      isCurrentDate,
      identity,
      attemptAt: new Date(now).toISOString(),
    })
    if (!merged.write) {
      return receipt({
        status: merged.status,
        reason: merged.reason,
        wrote: false,
        preserved: false,
        keyWritten: false,
      })
    }

    try {
      await store.writeIfVersion(key, merged.payload, token, options)
    } catch (error) {
      if (isVersionConflict(error)) continue
      return receipt({
        status: 'degraded',
        reason: 'write_failed',
        wrote: false,
        preserved: false,
        keyWritten: false,
        error: error?.message || String(error),
      })
    }
    return receipt({
      status: merged.status,
      reason: merged.reason,
      wrote: merged.wrote,
      preserved: merged.preserved,
      keyWritten: true,
      payload: merged.payload,
    })
  }

  return receipt({
    status: 'degraded',
    reason: 'cas_exhausted',
    wrote: false,
    preserved: false,
    keyWritten: false,
  })
}
