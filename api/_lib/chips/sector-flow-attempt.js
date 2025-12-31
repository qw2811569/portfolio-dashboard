// @ts-check
import { isVerifiedSectorFlow } from '../../../src/lib/chipsProvenance.js'

const SOURCE_IDS = {
  catalog: 'twse:t187ap03_L',
  close: 'finmind:TaiwanStockPrice',
  institutional: 'twse:T86',
}
const SAFE_REASONS = new Set([
  'shape-mismatch',
  'catalog-empty',
  'timeout',
  'rate_limited',
  'close_fetch_failed',
  't86_fetch_failed',
  'missing_close',
  'missing_t86',
  'no_joined_rows',
])

/** @param {unknown} reason */
function safeReason(reason) {
  if (reason === 'shape_mismatch') return 'shape-mismatch'
  return SAFE_REASONS.has(/** @type {string} */ (reason)) ? reason : 'unknown-source-error'
}

/**
 * Compact outcome only. Never persist raw errors or infer sources from plans.
 * The canonical row predicate also accepts real zero/null amounts; completeness
 * is a separate axis and an unknown window can accompany a verified new build.
 * @param {{ attemptId: string, requestedTradingDay: string, attemptedAt: string,
 *   completedAt: string, sectorFlow?: any, error?: any, failedStage?: 'catalog'|'build',
 *   skipped?: boolean, sources?: any }} input
 */
export function buildSectorFlowAttempt(input) {
  const { sectorFlow, requestedTradingDay } = input
  const mode = sectorFlow?.provenance?.coverage?.mode
  const isPartial =
    mode === 'full' ? false : ['partial', 'partial_missing_stocks'].includes(mode) ? true : null
  const verified = isVerifiedSectorFlow({ ...sectorFlow, resolvedTradingDay: requestedTradingDay })
  let status = verified
    ? isPartial === false
      ? 'ok'
      : isPartial === true
        ? 'partial'
        : 'unknown'
    : 'empty'
  let failedStage = null
  const dropped = sectorFlow?.provenance?.contributingDates?.dropped
  let errors = (Array.isArray(dropped) ? dropped : []).map((entry) => ({
    date: /^\d{4}-\d{2}-\d{2}$/.test(entry?.date) ? entry.date : null,
    reason: safeReason(entry?.reason),
  }))
  if (input.skipped) {
    status = 'skipped'
    errors = [{ date: requestedTradingDay, reason: 'budget-exhausted' }]
  } else if (input.error) {
    status = 'failed'
    failedStage = input.failedStage ?? 'build'
    const code = input.error.reason ?? input.error.code
    const reason = typeof code === 'string' && code ? safeReason(code) : 'sector-build-failed'
    errors = [{ date: requestedTradingDay, reason }]
  }
  // The builder declares planned IDs even when every close fetch fails and
  // T86 never runs. Only verified rows certify that those datasets were joined;
  // otherwise use the sources actually observed by cron (catalog), or null.
  const declaredSources = verified ? sectorFlow?.provenance?.sources : input.sources
  const sources = Object.fromEntries(
    Object.entries(SOURCE_IDS).map(([key, id]) => [key, declaredSources?.[key] === id ? id : null])
  )
  return {
    schemaVersion: 1,
    attemptId: input.attemptId,
    requestedTradingDay,
    attemptedAt: input.attemptedAt,
    completedAt: input.completedAt,
    status,
    isPartial: input.skipped || input.error ? null : isPartial,
    failedStage,
    errors,
    sources,
  }
}

/** @param {any} sectorFlow @param {ReturnType<typeof buildSectorFlowAttempt>} attempt */
export function sectorFlowAttemptFields(sectorFlow, attempt) {
  if (
    ['failed', 'skipped', 'empty'].includes(attempt.status) ||
    !sectorFlow ||
    !isVerifiedSectorFlow({ ...sectorFlow, resolvedTradingDay: attempt.requestedTradingDay })
  ) {
    return { sectorFlowSource: attempt }
  }
  // Market data never owns request/portfolio overlays.
  const { heldHero: _heldHero, ...marketFlow } = sectorFlow
  const rows = sectorFlow.rows.map((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return row
    const { held: _held, ...marketRow } = row
    return marketRow
  })
  return {
    sectorFlow: {
      ...marketFlow,
      rows,
      provenance: { ...sectorFlow.provenance, buildResult: attempt },
    },
    sectorFlowSource: attempt,
  }
}
