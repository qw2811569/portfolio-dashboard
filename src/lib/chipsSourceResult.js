// @ts-check

const CORE_GAPS = new Set(['partial', 'empty', 'failed'])
const SOURCES = new Set(['twse', 'tpex', 'finmind', 'fallback'])
const FRESHNESS = new Set(['live', 'fresh', 'cached', 'stale', 'fallback', 'unpublished'])
const COMPLETE = new Set(['ok', 'fallback'])
const FAILURE_REASONS = new Set([
  'twse-failed',
  'tpex-failed',
  'shape-mismatch',
  'parse-failed',
  'http-5xx',
  'timeout',
  'quota-exhausted',
  'invalid-provenance-shape',
])

function matchingRows(rows, data) {
  if (!Array.isArray(rows)) return false
  try {
    return JSON.stringify(rows) === JSON.stringify(data ?? [])
  } catch {
    return false
  }
}

/** Compact, JSON-safe failure evidence; never manufacture producer provenance. */
export function failedChipSource(reason = 'failed') {
  return { status: 'failed', errors: [{ date: null, reason }] }
}

/**
 * Classify an official SourceResult, not transport success. Unknown legacy
 * metadata can retain rows; failed/empty data must never feed aggregation.
 * @param {any} result
 * @returns {{ rows: any[], source: any }}
 */
export function classifyChipSourceResult(result) {
  const data = result?.data
  const invalid =
    !result ||
    typeof result !== 'object' ||
    Array.isArray(result) ||
    (data !== null && !Array.isArray(data)) ||
    (result.rows !== undefined && !matchingRows(result.rows, data))
  if (invalid) return { rows: [], source: failedChipSource('invalid-source-result') }
  const rows = data ?? []
  const provenance = result.provenance
  const source = {
    ...(typeof provenance?.source === 'string' ? { source: provenance.source } : {}),
    ...(typeof provenance?.freshness === 'string' ? { freshness: provenance.freshness } : {}),
    ...(provenance?.fallbackReason !== undefined
      ? { fallbackReason: provenance.fallbackReason }
      : {}),
    ...(typeof result.isPartial === 'boolean' ? { isPartial: result.isPartial } : {}),
    errors: Array.isArray(result.errors) ? result.errors : [],
    ...(result.rangeCoverage ? { rangeCoverage: result.rangeCoverage } : {}),
    ...(result.coreObservations !== undefined ? { coreObservations: result.coreObservations } : {}),
    status: 'unknown',
  }
  if (rows.length === 0) {
    source.status =
      source.errors.length || FAILURE_REASONS.has(source.fallbackReason) ? 'failed' : 'empty'
  } else if (result.isPartial === true) source.status = 'partial'
  else if (
    typeof result.isPartial !== 'boolean' ||
    !SOURCES.has(source.source) ||
    !FRESHNESS.has(source.freshness)
  )
    source.status = 'unknown'
  else source.status = source.freshness === 'fallback' ? 'fallback' : 'ok'
  return { rows: ['failed', 'empty'].includes(source.status) ? [] : rows, source }
}

/** LOCK 5.1: metadata-only uncertainty is not a new gap on complete legacy rows. */
export function classifyChipRecordGap(record) {
  if (['fetch_failed', 'no_coverage', 'demo'].includes(record?.status)) return null
  const core = [record?.sources?.institutional, record?.sources?.margin]
  const complete = core.every(
    (s) =>
      s &&
      typeof s === 'object' &&
      !Array.isArray(s) &&
      COMPLETE.has(s.status) &&
      s.isPartial === false
  )
  const explicitGap = core.some(
    (s) => s && typeof s === 'object' && (CORE_GAPS.has(s.status) || s.isPartial === true)
  )
  const coreFinite = Number.isFinite(record?.inst) && Number.isFinite(record?.margin)
  const bigFinite = Number.isFinite(record?.big)
  if (!coreFinite || explicitGap) return 'core'
  if (record?.status === 'partial' && !bigFinite && complete) return 'tdcc'
  if (record?.status === 'partial' || !bigFinite) return 'core'
  return null
}
