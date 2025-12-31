// @ts-check

import { classifyChipRecordGap } from './chipsSourceResult.js'

// #1335 S1: source-declared completeness, never trading-window verification.
export const CHIPS_CORE_DOMAIN_SCHEMA_VERSION = 1
// v2 (#1109 residual 1): an institutional window with any unknown actor-day is null,
// never a partial sum. v1 rows and domain-less legacy rows were aggregated with the
// partial-sum/''-as-0 rule, so they can neither be served nor outrank a v2 row.
export const CHIPS_CORE_AGGREGATION_VERSION = 'chips-core-v2'
// Versions whose numbers a later version WITHDREW (decision 2026-10-11 §2.1). Only these
// migrate; any other non-current version (e.g. a newer one met after a rollback) is not
// proven older and stays domain-incomparable. A version bump alone withdraws nothing: a
// predecessor joins this list only with an explicit withdrawal ruling in §2.1.
export const CHIPS_CORE_WITHDRAWN_AGGREGATION_VERSIONS = Object.freeze(['chips-core-v1'])
export const CHIPS_PRICE_AGGREGATION_VERSION = 'chips-price-sanity-v1'
const GAP = new Set(['partial', 'empty', 'failed'])
const COMPLETE = new Set(['ok', 'fallback'])
const object = (value) => value && typeof value === 'object' && !Array.isArray(value)

export function isChipsCoreDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function chipsCoreFiniteQuality(row) {
  if (!row || row.status === 'fetch_failed') return 0
  return (
    1 + 2 * Number.isFinite(row.inst) + 2 * Number.isFinite(row.margin) + Number.isFinite(row.big)
  )
}

export function classifyChipsCore(row) {
  if (
    !row ||
    row.status === 'fetch_failed' ||
    !Number.isFinite(row.inst) ||
    !Number.isFinite(row.margin)
  )
    return 'F'
  const core = [row.sources?.institutional, row.sources?.margin]
  if (
    core.some((source) => object(source) && (GAP.has(source.status) || source.isPartial === true))
  )
    return 'P'
  const complete = core.every(
    (source) =>
      object(source) &&
      COMPLETE.has(source.status) &&
      source.isPartial === false &&
      (source.errors == null || (Array.isArray(source.errors) && source.errors.length === 0))
  )
  // LOCK 5.1 owns TDCC-only gaps, including insufficient TDCC history with status ok.
  if (
    complete &&
    !['no_coverage', 'demo'].includes(row.status) &&
    classifyChipRecordGap(row) !== 'core'
  )
    return 'C'
  return 'U'
}

/** Identity is built from resolved inputs, not actual aggregation windows. */
export function createChipsCoreDomain(
  code,
  {
    date,
    startDate = date,
    endDate = date,
    includePriceSanity = false,
    priceStartDate = null,
    priceEndDate = null,
  }
) {
  return {
    schemaVersion: CHIPS_CORE_DOMAIN_SCHEMA_VERSION,
    snapshotDay: date,
    code,
    requestedStartDate: startDate,
    requestedEndDate: endDate,
    aggregationVersion: CHIPS_CORE_AGGREGATION_VERSION,
    includePriceSanity,
    priceStartDate: includePriceSanity ? priceStartDate : null,
    priceEndDate: includePriceSanity ? priceEndDate : null,
    priceAggregationVersion: CHIPS_PRICE_AGGREGATION_VERSION,
  }
}

const DOMAIN_FIELDS = [
  'schemaVersion',
  'snapshotDay',
  'code',
  'requestedStartDate',
  'requestedEndDate',
  'aggregationVersion',
  'includePriceSanity',
  'priceStartDate',
  'priceEndDate',
  'priceAggregationVersion',
]

/** Validate the owning store key as well as the requested identity; never backfill legacy. */
export function chipsCoreDomainState(row, { date, code }) {
  if (row?.code !== code || !isChipsCoreDate(date)) return 'invalid'
  const domain = row?.coreBuild?.domain
  if (domain == null) return 'unknown'
  if (
    !object(domain) ||
    domain.schemaVersion !== CHIPS_CORE_DOMAIN_SCHEMA_VERSION ||
    domain.snapshotDay !== date ||
    domain.code !== code ||
    !isChipsCoreDate(domain.requestedStartDate) ||
    !isChipsCoreDate(domain.requestedEndDate) ||
    domain.requestedStartDate > domain.requestedEndDate ||
    typeof domain.aggregationVersion !== 'string' ||
    !domain.aggregationVersion ||
    typeof domain.includePriceSanity !== 'boolean' ||
    typeof domain.priceAggregationVersion !== 'string' ||
    !domain.priceAggregationVersion
  )
    return 'invalid'
  if (
    domain.includePriceSanity
      ? !isChipsCoreDate(domain.priceStartDate) ||
        !isChipsCoreDate(domain.priceEndDate) ||
        domain.priceStartDate > domain.priceEndDate
      : domain.priceStartDate !== null || domain.priceEndDate !== null
  )
    return 'invalid'
  return 'valid'
}

export function sameChipsCoreDomain(a, b) {
  return DOMAIN_FIELDS.every((field) => a?.[field] === b?.[field])
}

/**
 * A row aggregated under a withdrawn rule: domain-less legacy (every such row predates
 * the v2 producer, which always stamps a domain) or a valid domain stamped with a
 * withdrawn aggregationVersion. Its numbers cannot be re-derived (raw components were
 * not persisted as numbers), so it is never certified again.
 */
export function chipsCoreAggregationStale(row, { date, code }) {
  const state = chipsCoreDomainState(row, { date, code })
  return (
    state === 'unknown' ||
    (state === 'valid' &&
      CHIPS_CORE_WITHDRAWN_AGGREGATION_VERSIONS.includes(row.coreBuild.domain.aggregationVersion))
  )
}

/** Only an exact current-domain match is a request hit; stale/legacy/invalid never are. */
export function chipsCoreApplicable(row, requestedDomain) {
  const state = chipsCoreDomainState(row, {
    date: requestedDomain.snapshotDay,
    code: requestedDomain.code,
  })
  return state === 'valid' && sameChipsCoreDomain(row.coreBuild.domain, requestedDomain)
}

/** Per-row S2 consistency; owning-day bounds are enforced separately by DC v1. */
export function chipsCoreWindowConsistent(row) {
  const dates = (value, size = null) =>
    Array.isArray(value) &&
    value.length > 0 &&
    (size === null || value.length === size) &&
    value.every(isChipsCoreDate) &&
    new Set(value).size === value.length
  const inst = row?.asOfWindow?.inst
  const margin = row?.asOfWindow?.margin
  return Boolean(
    dates(inst) &&
    dates(margin, 2) &&
    margin[0] > margin[1] &&
    isChipsCoreDate(row.asOf?.inst) &&
    isChipsCoreDate(row.asOf?.margin) &&
    row.asOf.inst === [...inst].sort().at(-1) &&
    row.asOf.margin === [...margin].sort().at(-1)
  )
}
