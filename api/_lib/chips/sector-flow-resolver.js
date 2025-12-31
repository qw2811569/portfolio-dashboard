// @ts-check

import { CHIPS_BASELINE_CALENDAR_DAYS } from '../chips-snapshot-store.js'
import {
  isVerifiedSectorFlow,
  isSectorFlowCertifiedForRequest,
  isCanonicalSectorTradingDay,
  normalizeChipsTradingDay,
  readSectorFlowAttempt,
} from '../../../src/lib/chipsProvenance.js'

export const SECTOR_FLOW_TIER_LIVE = 'tier1'
export const SECTOR_FLOW_TIER_LKG = 'tier2'
export const SECTOR_FLOW_TIER_UNAVAILABLE = 'tier3'

const NO_VERIFIED_HISTORY = 'no-verified-sector-history'
const HISTORY_READ_ERROR = 'history-read-error'
const OWNING_DATE_MISMATCH = 'SECTOR_FLOW_OWNING_DATE_MISMATCH'

/**
 * @param {unknown} value
 * @returns {Record<string, any>}
 */
function objectOrEmpty(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function errorCode(error) {
  return ['SECTOR_FLOW_INVENTORY_READ_ERROR', 'SECTOR_FLOW_OWNING_DATE_MISMATCH'].includes(
    error?.code
  )
    ? error.code
    : 'SECTOR_FLOW_HISTORY_READ_ERROR'
}

/**
 * @param {Array<{ date?: unknown, errorCode?: unknown }> | undefined} errors
 */
function copyScanErrors(errors) {
  return (Array.isArray(errors) ? errors : []).map((error) => ({
    date: normalizeChipsTradingDay(error?.date),
    errorCode: String(error?.errorCode || 'SECTOR_FLOW_HISTORY_READ_ERROR').slice(0, 80),
  }))
}

/**
 * @param {unknown} value
 * @returns {number}
 */
function normalizeRetentionDays(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric <= 0) return CHIPS_BASELINE_CALENDAR_DAYS
  return Math.max(1, Math.trunc(numeric))
}

/**
 * The shared 20-day authority is a count of calendar dates, inclusive of the
 * requested day. This request-relative range is not the prune wall-clock
 * millisecond cutoff; physical objects outside it are not reader authority.
 *
 * @param {string} requestedTradingDay
 * @param {number} retentionDays
 * @returns {string | null}
 */
function retentionStartDate(requestedTradingDay, retentionDays) {
  const [year, month, day] = requestedTradingDay.split('-').map(Number)
  const base = new Date(Date.UTC(year, month - 1, day))
  if (!Number.isFinite(base.getTime()) || base.toISOString().slice(0, 10) !== requestedTradingDay) {
    return null
  }
  base.setUTCDate(base.getUTCDate() - (retentionDays - 1))
  return base.toISOString().slice(0, 10)
}

/**
 * Convert an authority snapshot into the only shape accepted by
 * isVerifiedSectorFlow. The owning day is the snapshot key/date intersection,
 * never `sectorFlow.asOf` and never the request date.
 *
 * @param {any} snapshot
 * @param {unknown} snapshotKeyDate
 * @param {{ storage?: any }} [options]
 * @returns {any | null}
 */
export function sectorFlowCandidateFromSnapshot(snapshot, snapshotKeyDate, options = {}) {
  const sectorFlow = objectOrEmpty(snapshot?.sectorFlow)
  if (Object.keys(sectorFlow).length === 0) return null

  const keyDate = normalizeChipsTradingDay(snapshotKeyDate)
  const snapshotDate = normalizeChipsTradingDay(snapshot?.date)
  const resolvedTradingDay = keyDate !== null && snapshotDate === keyDate ? keyDate : null
  const sourceProvenance = objectOrEmpty(sectorFlow.provenance)
  const storage = options.storage ?? sourceProvenance.storage ?? null

  return {
    ...sectorFlow,
    rows: sectorFlow.rows,
    resolvedTradingDay,
    provenance: {
      ...sourceProvenance,
      ...(storage ? { storage } : {}),
    },
  }
}

/**
 * @param {any} candidate
 * @param {any} storage
 * @returns {boolean}
 */
function candidateIsDegraded(candidate, storage) {
  return (
    candidate?.provenance?.status === 'degraded' ||
    candidate?.provenance?.storage?.degraded === true ||
    storage?.degraded === true
  )
}

/**
 * Classify one already source-gated, normalized candidate. A verified candidate
 * is tier 1 only when its own day matches the response day and the response and
 * source are both live; every other verified candidate is tier 2.
 *
 * @param {any} candidate
 * @param {{
 *   responseResolvedTradingDay?: unknown,
 *   responseStatus?: unknown,
 *   storage?: any,
 *   forceDegraded?: boolean,
 * }} [options]
 * @returns {{ tier: 'tier1'|'tier2', status: 'live'|'fallback'|'degraded' } | null}
 */
export function classifyVerifiedSectorFlow(candidate, options = {}) {
  if (!isVerifiedSectorFlow(candidate)) return null

  const responseResolvedTradingDay = normalizeChipsTradingDay(options.responseResolvedTradingDay)
  const responseStatus = String(options.responseStatus || '').trim()
  const degraded = options.forceDegraded === true || candidateIsDegraded(candidate, options.storage)
  const isLive =
    !degraded &&
    responseStatus === 'live' &&
    candidate.resolvedTradingDay === responseResolvedTradingDay

  return isLive
    ? { tier: SECTOR_FLOW_TIER_LIVE, status: 'live' }
    : {
        tier: SECTOR_FLOW_TIER_LKG,
        status: degraded || responseStatus === 'degraded' ? 'degraded' : 'fallback',
      }
}

/**
 * @param {any} candidate
 * @param {{ tier: 'tier1'|'tier2', status: 'live'|'fallback'|'degraded' }} classification
 * @param {{
 *   scannedDates: string[],
 *   storage?: any,
 *   failedDate?: string | null,
 *   failureCode?: string | null,
 *   errors?: Array<{ date: string | null, errorCode: string }>,
 * }} context
 */
function resolvedResult(candidate, classification, context) {
  const storage = context.storage ?? candidate?.provenance?.storage ?? null
  const errors = copyScanErrors(context.errors)
  const provenance = {
    tier: classification.tier,
    status: classification.status,
    resolvedTradingDay: candidate.resolvedTradingDay,
    historyStatus: errors.length ? 'unknown' : 'has-history',
    reason: null,
    isFallback: classification.tier === SECTOR_FLOW_TIER_LKG,
    scannedDates: [...context.scannedDates],
    failedDate: context.failedDate ?? null,
    errorCode: context.failureCode ?? null,
    errors,
    skippedCorruptCount: errors.filter((error) => error.errorCode === OWNING_DATE_MISMATCH).length,
    storage,
  }
  return {
    tier: classification.tier,
    status: classification.status,
    sectorFlow: {
      ...candidate,
      provenance: {
        ...objectOrEmpty(candidate?.provenance),
        ...provenance,
      },
    },
    provenance,
  }
}

/**
 * @param {{
 *   reason: 'no-verified-sector-history'|'history-read-error',
 *   scannedDates: string[],
 *   failedDate?: string | null,
 *   failureCode?: string | null,
 *   errors?: Array<{ date: string | null, errorCode: string }>,
 * }} context
 */
function unavailableResult(context) {
  const errors = copyScanErrors(context.errors)
  const provenance = {
    tier: SECTOR_FLOW_TIER_UNAVAILABLE,
    status: 'unavailable',
    resolvedTradingDay: null,
    historyStatus: context.reason === NO_VERIFIED_HISTORY ? 'zero-history' : 'unknown',
    reason: context.reason,
    isFallback: false,
    scannedDates: [...context.scannedDates],
    failedDate: context.failedDate ?? null,
    errorCode: context.failureCode ?? null,
    errors,
    skippedCorruptCount: errors.filter((error) => error.errorCode === OWNING_DATE_MISMATCH).length,
    storage: null,
  }
  return {
    tier: SECTOR_FLOW_TIER_UNAVAILABLE,
    status: 'unavailable',
    sectorFlow: null,
    provenance,
  }
}

/**
 * @param {any} candidate
 * @returns {boolean}
 */
function hasRowsWithoutOwningDay(candidate) {
  return (
    Array.isArray(candidate?.rows) &&
    candidate.rows.length > 0 &&
    normalizeChipsTradingDay(candidate?.resolvedTradingDay) === null
  )
}

/**
 * Independently resolve sectorFlow from the authority inventory. The already
 * read seed is optional; all remaining candidates are searched newest→oldest
 * within the shared snapshot-retention authority.
 *
 * @param {{
 *   requestedTradingDay: unknown,
 *   responseResolvedTradingDay: unknown,
 *   responseStatus: unknown,
 *   seedSnapshot?: {
 *     keyDate?: unknown,
 *     payload?: any,
 *     storage?: any,
 *     readError?: unknown,
 *   } | null,
 *   listSnapshotDates: () => Promise<string[]>,
 *   readSnapshot: (date: string) => Promise<{ payload?: any, storage?: any } | any | null>,
 *   retentionDays?: number,
 * }} input
 */
export async function resolveVerifiedSectorFlow(input) {
  const requestedTradingDay = normalizeChipsTradingDay(input?.requestedTradingDay)
  const retentionDays = normalizeRetentionDays(input?.retentionDays)
  const startDate =
    requestedTradingDay === null ? null : retentionStartDate(requestedTradingDay, retentionDays)
  if (
    requestedTradingDay === null ||
    startDate === null ||
    !isCanonicalSectorTradingDay(input?.requestedTradingDay)
  ) {
    return unavailableResult({
      reason: HISTORY_READ_ERROR,
      scannedDates: [],
      failureCode: 'INVALID_REQUESTED_TRADING_DAY',
    })
  }

  /** @type {string[]} */
  const scannedDates = []
  const seenDates = new Set()
  let failedDate = null
  let failureCode = null
  let sawReadError = false
  /** @type {Array<{ date: string | null, errorCode: string }>} */
  const errors = []
  /**
   * @param {string | null} date
   * @param {string} code
   */
  const recordScanError = (date, code) => {
    failedDate = date
    failureCode = code
    errors.push({ date, errorCode: code })
  }
  const seed = input?.seedSnapshot
  let latestAttempt = null
  let latestAttemptStatus = 'unknown'
  const finish = (result) => {
    const candidate = result.sectorFlow
    const buildResult = readSectorFlowAttempt(
      candidate?.provenance?.buildResult,
      candidate?.resolvedTradingDay
    )
    const candidateSource =
      buildResult && ['ok', 'partial', 'unknown'].includes(buildResult.status) ? buildResult : null
    const disclosure = {
      latestAttempt,
      latestAttemptStatus,
      candidateSource,
      latestAttemptDiagnostic: latestAttempt ? null : 'LATEST_ATTEMPT_UNCONFIRMED',
    }
    result.provenance = { ...result.provenance, ...disclosure }
    if (candidate)
      result.sectorFlow = {
        ...candidate,
        provenance: { ...candidate.provenance, ...result.provenance, buildResult: candidateSource },
      }
    return result
  }
  let inventoryDates = []
  try {
    inventoryDates = await input.listSnapshotDates()
    if (!Array.isArray(inventoryDates)) {
      throw new Error('Invalid sector inventory')
    }
    inventoryDates = inventoryDates.filter((day) => {
      if (normalizeChipsTradingDay(day) && retentionStartDate(day, 1)) return true
      sawReadError = true
      recordScanError(null, 'SECTOR_FLOW_INVENTORY_READ_ERROR')
      return false
    })
  } catch (error) {
    inventoryDates = []
    sawReadError = true
    recordScanError(null, errorCode(error))
  }
  // Always inspect the request day for latest attempt, including an absent key.
  // Sorting seed and inventory together prevents an older seed winning early.
  const candidates = [
    ...new Set([
      requestedTradingDay,
      ...inventoryDates,
      ...(seed ? [normalizeChipsTradingDay(seed.keyDate)] : []),
    ]),
  ]
    .filter(
      (day) => day && retentionStartDate(day, 1) && day >= startDate && day <= requestedTradingDay
    )
    .sort((left, right) => right.localeCompare(left))
  for (const candidateDate of candidates) {
    seenDates.add(candidateDate)
    scannedDates.push(candidateDate)
    let readResult
    try {
      if (seed && normalizeChipsTradingDay(seed.keyDate) === candidateDate) {
        if (seed.readError) throw seed.readError
        readResult = seed
      } else readResult = await input.readSnapshot(candidateDate)
    } catch (error) {
      sawReadError = true
      recordScanError(candidateDate, errorCode(error))
      continue
    }
    const wrapped =
      readResult &&
      typeof readResult === 'object' &&
      !Array.isArray(readResult) &&
      ('payload' in readResult || 'storage' in readResult)
        ? readResult
        : { payload: readResult, storage: null }
    if (candidateDate === requestedTradingDay && wrapped.payload?.date === candidateDate) {
      latestAttempt = readSectorFlowAttempt(wrapped.payload.sectorFlowSource, candidateDate)
      latestAttemptStatus = latestAttempt?.status ?? 'unknown'
    }
    if (!wrapped.payload) continue
    const candidate = sectorFlowCandidateFromSnapshot(wrapped.payload, candidateDate, {
      storage: wrapped.storage,
    })
    if (
      hasRowsWithoutOwningDay(candidate) ||
      (candidate?.rows?.length > 0 &&
        !isSectorFlowCertifiedForRequest(candidate, requestedTradingDay))
    ) {
      sawReadError = true
      recordScanError(candidateDate, OWNING_DATE_MISMATCH)
      continue
    }
    const buildResult = readSectorFlowAttempt(candidate?.provenance?.buildResult, candidateDate)
    const confirmedLatest =
      latestAttempt &&
      buildResult &&
      ['ok', 'partial', 'unknown'].includes(latestAttempt.status) &&
      JSON.stringify(latestAttempt) === JSON.stringify(buildResult)
    const classification = classifyVerifiedSectorFlow(candidate, {
      responseResolvedTradingDay: input.responseResolvedTradingDay,
      responseStatus: input.responseStatus,
      storage: wrapped.storage,
      forceDegraded: sawReadError || !confirmedLatest,
    })
    if (classification)
      return finish(
        resolvedResult(candidate, classification, {
          scannedDates,
          storage: wrapped.storage,
          failedDate,
          failureCode,
          errors,
        })
      )
  }
  return finish(
    unavailableResult({
      reason: sawReadError ? HISTORY_READ_ERROR : NO_VERIFIED_HISTORY,
      scannedDates,
      failedDate,
      failureCode,
      errors,
    })
  )
}
