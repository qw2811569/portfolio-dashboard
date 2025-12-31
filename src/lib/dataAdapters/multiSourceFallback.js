// @ts-check

// SWEEP-40: 'live' + 'fallback' are valid SourceFreshness states (see
// SOURCE_FRESHNESS_STATES in sourceAdapter.js). Without them here, normalizeFreshness
// folds a degraded 'fallback' back into 'fresh', re-hiding the degradation.
const FRESHNESS_STATES = new Set(['live', 'fresh', 'cached', 'stale', 'fallback', 'unpublished'])

function toIsoTimestamp(value = null) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString()
  const text = String(value || '').trim()
  if (text) {
    const date = new Date(text)
    if (!Number.isNaN(date.getTime())) return date.toISOString()
  }
  return new Date().toISOString()
}

function normalizeFreshness(value, fallback = 'fresh') {
  const normalized = String(value || '').trim()
  return FRESHNESS_STATES.has(normalized) ? normalized : fallback
}

function normalizeErrorReason(error) {
  const text = String(error?.reason || error?.message || error || '').trim()
  if (/quota|rate|429|limit/i.test(text)) return 'rate-limited'
  if (/unpublished|publish|not yet|查無|no data/i.test(text)) return 'unpublished'
  return 'parse-error'
}

export function isNonEmptySourceValue(value) {
  if (value == null) return false
  if (Array.isArray(value)) return value.length > 0
  return true
}

export function normalizeSourceFetchOutcome(source, raw = {}, defaults = {}) {
  const record = raw && typeof raw === 'object' ? raw : { value: raw }
  const hasStructuredRevenue =
    record.revenue != null ||
    record.revenueYoY != null ||
    record.revenueMoM != null ||
    record.period != null ||
    record.revenuePeriod != null
  const value = Object.hasOwn(record, 'value')
    ? record.value == null
      ? null
      : typeof record.value === 'object'
        ? record.value
        : hasStructuredRevenue
          ? record
          : record.value
    : record
  const freshness = normalizeFreshness(record.freshness, defaults.freshness || 'fresh')
  const reason = String(record.reason || defaults.reason || '').trim() || null
  const fetchedAt = toIsoTimestamp(record.fetchedAt || defaults.fetchedAt)
  const period = String(record.period || value?.period || value?.revenuePeriod || '').trim()

  return {
    value: isNonEmptySourceValue(value) ? value : null,
    source: String(record.source || source || '').trim(),
    fetchedAt,
    freshness,
    error: record.error == null ? null : String(record.error),
    reason,
    ...(period ? { period } : {}),
  }
}

function outcomeIsSuccess(outcome) {
  return (
    isNonEmptySourceValue(outcome?.value) &&
    outcome?.error == null &&
    outcome?.freshness !== 'unpublished'
  )
}

/**
 * Run sources in priority order; return first non-empty success.
 *
 * SLA note for monthly revenue callers: `tryMultiSource` resolves the primary
 * priority chain synchronously. Optional shadow cross-checks are layered by
 * `fetchMonthlyRevenueMultiSource` with a small bounded wait (default 500ms),
 * so total wall-time is capped by max(primary fetch, shadow budget) plus small
 * overhead when MOPS succeeds as primary.
 *
 * @param {Array<{ name: string, fetch: () => Promise<{value?: any, fetchedAt?: string|null, freshness?: 'live'|'fresh'|'cached'|'stale'|'fallback'|'unpublished', reason?: string|null, error?: string|null}>, ttlMs?: number }>} sources
 * @returns {Promise<{
 *   value: any,
 *   source: string,
 *   fetchedAt: string|null,
 *   freshness: 'live'|'fresh'|'cached'|'stale'|'fallback'|'unpublished',
 *   error: string|null,
 *   reason: string|null,
 *   fallbackRank: number,
 *   shadowSources: Array<any>,
 * }>}
 */
export async function tryMultiSource(sources) {
  const attempted = []
  const sourceList = Array.isArray(sources) ? sources : []

  for (let index = 0; index < sourceList.length; index += 1) {
    const source = sourceList[index]
    const name = String(source?.name || '').trim()
    if (!name || typeof source?.fetch !== 'function') continue

    let outcome
    try {
      outcome = normalizeSourceFetchOutcome(name, await source.fetch())
    } catch (error) {
      outcome = normalizeSourceFetchOutcome(
        name,
        {
          value: null,
          fetchedAt: new Date().toISOString(),
          freshness: 'stale',
          // safe-error-render: internal adapter provenance/log metadata, not user UI.
          error: String(error?.message || error || 'source failed'),
          reason: normalizeErrorReason(error),
        },
        { freshness: 'stale' }
      )
      console.warn(`[multiSourceFallback] ${name} failed`, {
        source: name,
        reason: outcome.reason,
        error: outcome.error,
      })
    }

    attempted.push(outcome)
    if (outcomeIsSuccess(outcome)) {
      return {
        ...outcome,
        fallbackRank: index,
        shadowSources: attempted.slice(0, -1),
      }
    }
  }

  const first = attempted[0] || {
    value: null,
    source: sourceList[0]?.name || 'unknown',
    fetchedAt: new Date().toISOString(),
    freshness: 'unpublished',
    error: null,
    reason: 'unpublished',
  }

  return {
    ...first,
    value: null,
    fallbackRank: -1,
    shadowSources: attempted,
  }
}
