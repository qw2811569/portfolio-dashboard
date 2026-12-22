// @ts-check
import { getDayCacheCoverage } from './finmind-day-cache.js'
import { isSourceProvenance } from '../../src/lib/dataAdapters/sourceAdapter.js'
import { isHealthyInternalJson } from './upstream-timeout.js'

/**
 * A warm confirms this refresh response is available, not that all historical
 * dates are covered. Availability is not period completeness. Reuse #1294's daily absence
 * authority or the provider's explicit successful exact-query empty result.
 * Recompute from raw evidence, never trust a caller-supplied status label.
 * @param {any} payload
 * @param {{ dataset: string, code?: string, startDate: string, endDate: string, now?: Date }} request
 */
export function classifyFinMindWarmResult(payload, request) {
  const failed = (reason) => ({ status: 'failed', complete: false, reason })
  if (payload?.success === false) return failed(payload.error || 'fetch returned non-success')
  if (!isHealthyInternalJson(payload, 'data') || Array.isArray(payload)) {
    return failed('malformed 2xx body (no data array)')
  }
  if (payload.success !== true) return failed('invalid success status')
  if (payload.degraded !== undefined && typeof payload.degraded !== 'boolean') {
    return failed('invalid degraded status')
  }
  if (payload.degraded === true) return failed('degraded upstream (no fresh data)')
  for (const field of ['dataset', 'startDate', 'endDate']) {
    if (payload[field] != null && payload[field] !== request[field]) {
      return failed('response range/dataset mismatch')
    }
  }
  const empty = payload.data.length === 0
  const uncertain = (reason) =>
    empty ? { status: 'unknown-empty', complete: false, reason } : failed(reason)
  const provenance = payload.provenance
  const recoveredPartial = !empty && provenance?.freshness === 'fallback'
  if (
    !isSourceProvenance(provenance) ||
    Array.isArray(provenance) ||
    !Object.hasOwn(provenance, 'fallbackReason') ||
    !['twse', 'tpex', 'finmind'].includes(provenance.source) ||
    (!['live', 'fresh'].includes(provenance.freshness) && !recoveredPartial) ||
    provenance.preliminary !== false
  ) {
    return uncertain('unconfirmed fresh provenance')
  }
  const daily = getDayCacheCoverage(request.dataset, payload.data, request)
  // Empty/inverted/invalid ranges cannot prove absence vacuously.
  if (daily.coverage.total === 0) return uncertain('invalid or empty date range')
  if (!empty && daily.rows.length === 0) return failed('no valid in-range rows')
  const range = payload.rangeCoverage
  const hasErrors =
    (payload.errors !== undefined &&
      (!Array.isArray(payload.errors) || payload.errors.length > 0)) ||
    (payload.isPartial !== undefined && payload.isPartial !== false) ||
    (range !== undefined &&
      (!range ||
        typeof range !== 'object' ||
        Array.isArray(range) ||
        (range.failed !== undefined && !Array.isArray(range.failed)) ||
        (range.notAttempted !== undefined && !Array.isArray(range.notAttempted)) ||
        (range.errors !== undefined && (!Array.isArray(range.errors) || range.errors.length > 0)) ||
        range.failed?.length > 0 ||
        range.notAttempted?.length > 0 ||
        range.notAttemptedByCap ||
        range.stopReason))
  if (empty) {
    const absence = payload.absence
    const providerEmpty =
      provenance.source === 'finmind' &&
      absence &&
      !Array.isArray(absence) &&
      absence.kind === 'provider-reported-empty' &&
      absence.source === 'finmind' &&
      absence.httpStatus === 200 &&
      absence.providerStatus === 200 &&
      absence.count === 0 &&
      typeof request.code === 'string' &&
      request.code.length > 0 &&
      ['dataset', 'code', 'startDate', 'endDate'].every(
        (field) => absence[field] === request[field]
      ) &&
      typeof absence.fetchedAt === 'string' &&
      Number.isFinite(Date.parse(absence.fetchedAt))
    if (provenance.fallbackReason || hasErrors) {
      const result = uncertain('empty fallback or partial upstream')
      // Only a fresh, exact fallback can be checked independently against the
      // warrant table. Never excuse partial or failed requests. Margin does not
      // apply to warrants at all. Institutional flow does (a live warrant can
      // have rows), so its empty answer also needs the provider's own evidence.
      const checkWarrant =
        (request.dataset === 'margin' || (request.dataset === 'institutional' && providerEmpty)) &&
        provenance.source === 'finmind' &&
        !hasErrors &&
        typeof request.code === 'string' &&
        request.code.length > 0 &&
        daily.missingDays.includes(request.endDate) &&
        ['code', 'dataset', 'startDate', 'endDate'].every((key) => payload[key] === request[key])
      return checkWarrant ? { ...result, checkWarrant } : result
    }
    if (providerEmpty) {
      return {
        status: 'confirmed-empty',
        complete: true,
        reason: 'provider-reported-empty',
        coverage: daily.coverage,
        missingDays: daily.missingDays,
      }
    }
    // Only a clean empty response can be checked against end-of-trading evidence.
    if (daily.missingDays.length > 0) {
      return { ...uncertain('no positive absence evidence'), missingDays: daily.missingDays }
    }
    return {
      status: 'confirmed-empty',
      complete: true,
      reason: 'calendar-closed',
      coverage: daily.coverage,
      missingDays: daily.missingDays,
    }
  }
  // A healthy FinMind replacement may carry the earlier official failure
  // reason. Its real rows remain available; per-day errors still block a
  // complete refresh. Historical gaps remain diagnostics: the calendar does
  // not cover every year of valuation history or settlement-only holidays.
  return {
    status: 'available',
    coverageComplete: daily.missingDays.length === 0,
    complete:
      !hasErrors &&
      provenance.freshness !== 'fallback' &&
      daily.rows.length === payload.data.length,
    coverage: daily.coverage,
    missingDays: daily.missingDays,
    reason: hasErrors || recoveredPartial ? 'partial upstream' : 'fresh response',
  }
}
