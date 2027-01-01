// @ts-check

import { supportsConditionalWrite } from './local-authority.js'
import { readdir, unlink } from 'node:fs/promises'
import { assertCloseEvidence } from './close-price-evidence.js'
import path from 'node:path'

import { createFlatDataPathResolver, createHybridStore } from './hybrid-store.js'
import { hashRecord, jcsStringify } from './jcs.js'
import { createNestedDataPathResolver } from './local-json-store.js'
import { resolveStorageDataDir } from './local-data-root.js'

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const CLOSE_PRICE_PREFIX = 'close-price'
const CLOSE_PRICE_SUPERSESSION_PREFIX = `${CLOSE_PRICE_PREFIX}/supersessions`
const SHA256_HEX = /^[0-9a-f]{64}$/u

/**
 * The only reason the new collector's write path may report for a payload that
 * violates the canonical WRITE schema (HPI decision §2.2 v11): it is checked
 * BEFORE the production write, so it is never rewritten as `snapshot_write_failed`.
 */
export const COLLECTOR_BUG = 'collector_bug'
export const CLOSE_PRICE_WRITE_SCHEMA_CODE = 'CLOSE_PRICE_WRITE_SCHEMA'
export const CLOSE_PRICE_SUPERSESSION_SCHEMA_VERSION = 1

/**
 * Canonical close-price schema (HPI decision §2.2 v10/v11, pinned from the
 * collector's own writes). Two top-level sets:
 * - READ allowlist `{ date, asOf, basis, prices, meta }` + optional `errors`
 *   (absent ⇒ `[]`); any other key is rejected;
 * - WRITE required set `{ date, asOf, basis, prices, errors, meta }`, and
 *   `meta.universeCoverage` is REQUIRED on write, optional on read (historical
 *   snapshots predate it; the report's read-time validation must keep reading
 *   them). When present it is exact.
 * `errors[]` items are objects with unconstrained keys — the collector spreads
 * the Python collector's error objects and its own `{ code:null, stage, message }`
 * verbatim; this is the ONE documented exception to `additionalProperties:false`.
 * `meta.diagnostics` is a non-negative integer (the collector writes a count).
 */
const READ_TOP_LEVEL_KEYS = Object.freeze(['date', 'asOf', 'basis', 'prices', 'meta'])
const WRITE_TOP_LEVEL_KEYS = Object.freeze([...READ_TOP_LEVEL_KEYS, 'errors'])
const PRICE_ROW_KEYS = Object.freeze(['close', 'ts', 'exchange'])
const PRICE_ROW_OPTIONAL_KEYS = Object.freeze(['previousClose'])
const META_KEYS = Object.freeze([
  'source',
  'sourceUniverse',
  'collector',
  'collectedAt',
  'universeCount',
  'trackedTotal',
  'skippedNonEquity',
  'noDataSkips',
  'noDataSkipCodes',
  'diagnostics',
  'priceCount',
  'errorCount',
  'readOnly',
])
const META_OPTIONAL_KEYS = Object.freeze(['universeCoverage'])
/**
 * The FINITE set of `meta` shapes a stored snapshot may carry (HPI §2.2 v12; Codex
 * R2 on #1125: "any subset" is not a contract). Each is the exact key set one
 * collector version wrote — the four count keys entered in separate commits on
 * 2026-06-18 and the report's walk-back still reads those days:
 *   S0 (< 41b610e6)  S1 (41b610e6 +skippedNonEquity)
 *   S2 (8ff20913 +trackedTotal +noDataSkips +noDataSkipCodes)  S3 (+diagnostics = current)
 * S4 is S3 + exact closeEvidence. Coverage may accompany S3/S4; WRITE requires coverage.
 * Reader rollback must retain S4 support after any S4 write.
 */
const META_BASE_KEYS = Object.freeze([
  'source',
  'sourceUniverse',
  'collector',
  'collectedAt',
  'universeCount',
  'priceCount',
  'errorCount',
  'readOnly',
])
const META_SHAPES = Object.freeze([
  Object.freeze({ label: 'S0 (pre-2026-06-18)', keys: META_BASE_KEYS }),
  Object.freeze({
    label: 'S1 (41b610e6)',
    keys: Object.freeze([...META_BASE_KEYS, 'skippedNonEquity']),
  }),
  Object.freeze({
    label: 'S2 (8ff20913)',
    keys: Object.freeze([
      ...META_BASE_KEYS,
      'skippedNonEquity',
      'trackedTotal',
      'noDataSkips',
      'noDataSkipCodes',
    ]),
  }),
  Object.freeze({ label: 'S3 (legacy current)', keys: META_KEYS }),
  Object.freeze({
    label: 'S4 (row evidence)',
    keys: Object.freeze([...META_KEYS, 'closeEvidence']),
  }),
])
const META_COUNT_KEYS = Object.freeze([
  'universeCount',
  'trackedTotal',
  'skippedNonEquity',
  'noDataSkips',
  'diagnostics',
  'priceCount',
  'errorCount',
])
const META_STRING_KEYS = Object.freeze(['source', 'sourceUniverse', 'collector', 'collectedAt'])
const READ_ONLY_KEYS = Object.freeze(['SHIOAJI_READONLY', 'SHIOAJI_ALLOW_ORDER'])
const UNIVERSE_COVERAGE_KEYS = Object.freeze([
  'status',
  'missingHoldingsPortfolios',
  'conflictingHoldingsPortfolios',
  'unresolvedIdentityCodes',
])
const UNIVERSE_COVERAGE_STATUSES = new Set(['complete', 'partial'])
const SUPERSESSION_KEYS = Object.freeze([
  'schemaVersion',
  'marketDate',
  'sourceKey',
  'supersededSha256',
  'reason',
  'createdBy',
  'createdAt',
])

export const CLOSE_PRICE_AUTHORITY_SOURCE = 'remote'
const CLOSE_PRICE_PRIMARY_FALLBACK = 'gcs'
const configuredClosePricePrimary = String(process.env.STORAGE_PRIMARY_CLOSE_PRICE || '').trim()

if (
  CLOSE_PRICE_AUTHORITY_SOURCE === 'remote' &&
  process.env.NODE_ENV !== 'test' &&
  configuredClosePricePrimary &&
  configuredClosePricePrimary !== 'gcs'
) {
  console.warn(
    '[close-price-store] authoritySource=remote but STORAGE_PRIMARY_CLOSE_PRICE is explicitly set to a non-gcs backend - reads/writes use it (rollback/emergency mode); unset defaults to gcs'
  )
}

export const CLOSE_PRICE_STORE_NOT_REMOTE = 'close_price_store_not_remote'

function createClosePriceNotRemoteError(detail) {
  const error = new Error(`[close-price-store] ${detail}`)
  error.code = CLOSE_PRICE_STORE_NOT_REMOTE
  error.reason = CLOSE_PRICE_STORE_NOT_REMOTE
  return error
}

function normalizeDate(date) {
  const normalized = String(date || '').trim()
  if (!ISO_DATE_PATTERN.test(normalized)) {
    throw new Error('[close-price-store] date must be YYYY-MM-DD')
  }
  return normalized
}

function closePriceDataDir() {
  return resolveStorageDataDir('CLOSE_PRICE_DATA_DIR', 'close-price')
}

function isSupersessionKey(key) {
  return String(key || '').startsWith(`${CLOSE_PRICE_SUPERSESSION_PREFIX}/`)
}

function resolveClosePriceDataPath(key = '') {
  const normalized = String(key || '')
    .trim()
    .replace(/^close-price\//, '')
  // supersessions live in a sub-directory the dated-snapshot enumerators never list
  if (isSupersessionKey(key)) return createNestedDataPathResolver(closePriceDataDir())(normalized)
  return createFlatDataPathResolver(closePriceDataDir())(normalized)
}

function assertKeySet(value, label, required, optional = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`[close-price-store] ${label} must be an object`)
  }
  const allowed = new Set([...required, ...optional])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key))
      throw new Error(`[close-price-store] ${label} has unexpected key '${key}'`)
  }
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      throw new Error(`[close-price-store] ${label} is missing '${key}'`)
    }
  }
}

function isNonNegativeInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function assertSortedUniqueStrings(list, label) {
  if (!Array.isArray(list)) throw new Error(`[close-price-store] ${label} must be an array`)
  let previous = null
  for (const item of list) {
    if (typeof item !== 'string' || !item.trim()) {
      throw new Error(`[close-price-store] ${label} items must be non-empty strings`)
    }
    if (previous !== null && !(previous < item)) {
      throw new Error(`[close-price-store] ${label} must be sorted ascending without duplicates`)
    }
    previous = item
  }
}

export function assertUniverseCoverage(coverage) {
  assertKeySet(coverage, 'meta.universeCoverage', UNIVERSE_COVERAGE_KEYS)
  if (!UNIVERSE_COVERAGE_STATUSES.has(coverage.status)) {
    throw new Error(
      "[close-price-store] meta.universeCoverage.status must be 'complete' | 'partial'"
    )
  }
  assertSortedUniqueStrings(
    coverage.missingHoldingsPortfolios,
    'meta.universeCoverage.missingHoldingsPortfolios'
  )
  assertSortedUniqueStrings(
    coverage.conflictingHoldingsPortfolios,
    'meta.universeCoverage.conflictingHoldingsPortfolios'
  )
  assertSortedUniqueStrings(
    coverage.unresolvedIdentityCodes,
    'meta.universeCoverage.unresolvedIdentityCodes'
  )
  if (coverage.status === 'partial' && coverage.missingHoldingsPortfolios.length === 0) {
    throw new Error(
      "[close-price-store] meta.universeCoverage 'partial' needs at least one missing portfolio"
    )
  }
  if (coverage.status === 'complete' && coverage.missingHoldingsPortfolios.length > 0) {
    throw new Error(
      "[close-price-store] meta.universeCoverage 'complete' cannot list missing portfolios"
    )
  }
}

function sameKeySet(keys, shape) {
  return keys.size === shape.length && shape.every((key) => keys.has(key))
}

/**
 * `meta` on READ: the key set must be EXACTLY one of the finite legacy shapes (or the
 * current one, optionally with `universeCoverage`); every present key well-typed;
 * `universeCoverage` exact when present. On WRITE (`requireAll`) the shape must be
 * the current one.
 */
function assertMeta(meta, { requireAll = false } = {}) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
    throw new Error('[close-price-store] payload.meta must be an object')
  }
  const keys = new Set(Object.keys(meta))
  const hasCoverage = keys.delete('universeCoverage')
  const shape = META_SHAPES.find((candidate) => sameKeySet(keys, candidate.keys))
  const current = META_SHAPES[META_SHAPES.length - 1]
  if (!shape) {
    throw new Error(
      `[close-price-store] payload.meta keys {${[...keys].sort().join(', ')}} match none of the known snapshot shapes (${META_SHAPES.map((c) => c.label).join(' | ')})`
    )
  }
  const currentCompatible = shape === current || shape === META_SHAPES[3]
  if (requireAll && !currentCompatible) {
    throw new Error(
      `[close-price-store] payload.meta must carry the current key set on write, got ${shape.label}`
    )
  }
  if (hasCoverage && !currentCompatible) {
    throw new Error(
      `[close-price-store] payload.meta.universeCoverage only exists on the current shape, got ${shape.label}`
    )
  }
  const has = (key) => Object.prototype.hasOwnProperty.call(meta, key)
  for (const key of META_STRING_KEYS) {
    if (has(key) && (typeof meta[key] !== 'string' || !meta[key])) {
      throw new Error(`[close-price-store] meta.${key} must be a non-empty string`)
    }
  }
  for (const key of META_COUNT_KEYS) {
    if (has(key) && !isNonNegativeInteger(meta[key])) {
      throw new Error(`[close-price-store] meta.${key} must be a non-negative integer`)
    }
  }
  if (
    has('noDataSkipCodes') &&
    (!Array.isArray(meta.noDataSkipCodes) ||
      meta.noDataSkipCodes.some((c) => typeof c !== 'string'))
  ) {
    throw new Error('[close-price-store] meta.noDataSkipCodes must be an array of strings')
  }
  if (has('readOnly')) {
    assertKeySet(meta.readOnly, 'meta.readOnly', READ_ONLY_KEYS)
    for (const key of READ_ONLY_KEYS) {
      if (typeof meta.readOnly[key] !== 'string') {
        throw new Error(`[close-price-store] meta.readOnly.${key} must be a string`)
      }
    }
  }
  if (has('universeCoverage')) assertUniverseCoverage(meta.universeCoverage)
  if (has('closeEvidence')) assertCloseEvidence(meta.closeEvidence)
}

function assertErrors(errors) {
  if (!Array.isArray(errors)) throw new Error('[close-price-store] payload.errors must be an array')
  for (const item of errors) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('[close-price-store] payload.errors items must be objects')
    }
  }
}

function assertPriceRow(code, row) {
  assertKeySet(row, `prices.${code}`, PRICE_ROW_KEYS, PRICE_ROW_OPTIONAL_KEYS)
  // a NUMBER, not something Number() would coerce (Codex R6: `true`, `"1"`, `[1]` passed)
  if (typeof row.close !== 'number' || !Number.isFinite(row.close) || row.close <= 0) {
    throw new Error(`[close-price-store] prices.${code}.close must be a positive number`)
  }
  if (typeof row.ts !== 'string' || !row.ts) {
    throw new Error(`[close-price-store] prices.${code}.ts is required`)
  }
  if (typeof row.exchange !== 'string' || !row.exchange) {
    throw new Error(`[close-price-store] prices.${code}.exchange is required`)
  }
  // Optional prior-session close (genuine yesterday, for the daily delta). Present
  // → must be a positive number; absent is fine (single-session kbar window).
  // optional means ABSENT, not present-null (Codex R8): a key that exists must carry a number
  if (Object.prototype.hasOwnProperty.call(row, 'previousClose')) {
    const prev = row.previousClose
    if (typeof prev !== 'number' || !Number.isFinite(prev) || prev <= 0) {
      throw new Error(
        `[close-price-store] prices.${code}.previousClose must be a positive number when present`
      )
    }
  }
}

/** READ-side validator: the allowlist above; `errors` and `meta.universeCoverage` optional. */
export function assertClosePricePayload(payload) {
  assertKeySet(payload, 'payload', READ_TOP_LEVEL_KEYS, ['errors'])
  if (!ISO_DATE_PATTERN.test(String(payload.date || '').trim())) {
    throw new Error('[close-price-store] payload.date must be YYYY-MM-DD')
  }
  if (typeof payload.asOf !== 'string' || !payload.asOf) {
    throw new Error('[close-price-store] payload.asOf is required')
  }
  if (String(payload.basis || '') !== 'shioaji-raw') {
    throw new Error('[close-price-store] payload.basis must be shioaji-raw')
  }
  if (!payload.prices || typeof payload.prices !== 'object' || Array.isArray(payload.prices)) {
    throw new Error('[close-price-store] payload.prices must be a { code: price } map')
  }
  for (const [code, row] of Object.entries(payload.prices)) {
    assertPriceRow(code, row)
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'errors')) assertErrors(payload.errors)
  assertMeta(payload.meta)
}

/**
 * WRITE-side validator for the collector's production write path: the read
 * checks plus the required set — `errors` and `meta.universeCoverage` must be
 * present. Throws with `code: CLOSE_PRICE_WRITE_SCHEMA_CODE`; the collector maps
 * that to the receipt reason `collector_bug` and does not write.
 */
export function assertClosePriceWritePayload(payload) {
  try {
    assertKeySet(payload, 'payload', WRITE_TOP_LEVEL_KEYS)
    assertClosePricePayload(payload)
    assertMeta(payload.meta, { requireAll: true })
    if (!Object.prototype.hasOwnProperty.call(payload.meta, 'universeCoverage')) {
      throw new Error('[close-price-store] payload.meta.universeCoverage is required on write')
    }
  } catch (error) {
    const wrapped = new Error(String(error?.message || error))
    wrapped.code = CLOSE_PRICE_WRITE_SCHEMA_CODE
    wrapped.reason = COLLECTOR_BUG
    wrapped.cause = error
    throw wrapped
  }
}

export function assertClosePriceSupersession(record) {
  assertKeySet(record, 'close-price supersession', SUPERSESSION_KEYS)
  if (record.schemaVersion !== CLOSE_PRICE_SUPERSESSION_SCHEMA_VERSION) {
    throw new Error('[close-price-store] supersession schemaVersion must be 1')
  }
  normalizeDate(record.marketDate)
  if (record.sourceKey !== getClosePriceKey(record.marketDate)) {
    throw new Error(
      '[close-price-store] supersession sourceKey must name the snapshot it supersedes'
    )
  }
  if (typeof record.supersededSha256 !== 'string' || !SHA256_HEX.test(record.supersededSha256)) {
    throw new Error('[close-price-store] supersededSha256 must be 64 lowercase hex chars')
  }
  for (const field of ['reason', 'createdBy', 'createdAt']) {
    if (typeof record[field] !== 'string' || !record[field].trim()) {
      throw new Error(`[close-price-store] supersession ${field} must be a non-empty string`)
    }
  }
}

function assertStoredPayload(payload, descriptor) {
  if (isSupersessionKey(descriptor?.key)) assertClosePriceSupersession(payload)
  else assertClosePricePayload(payload)
}

export function getClosePriceKey(date) {
  return `${CLOSE_PRICE_PREFIX}/${normalizeDate(date)}.json`
}

export function getClosePriceSupersessionKey(date) {
  return `${CLOSE_PRICE_SUPERSESSION_PREFIX}/${normalizeDate(date)}.json`
}

export const closePriceStore = createHybridStore({
  keyspaceId: 'close_price.daily',
  loggerPrefix: 'close-price-store',
  envPrefix: 'CLOSE_PRICE',
  storagePolicyFallback: CLOSE_PRICE_PRIMARY_FALLBACK,
  localPath: (key) => resolveClosePriceDataPath(String(key || '').trim()),
  vercelKey: (key) => String(key || '').trim(),
  gcsKey: (key) => String(key || '').trim(),
  bucketClass: 'private',
  authoritySource: CLOSE_PRICE_AUTHORITY_SOURCE,
  promoteOnFallback: true,
  assertPayload: assertStoredPayload,
})

/** READ normalisation (§2.2): `errors` absent on a legacy snapshot reads as `[]`; the stored bytes are untouched. */
function normalizeClosePriceErrors(errors) {
  return Array.isArray(errors) ? errors : []
}

function normalizeReadPayload(payload) {
  return {
    ...payload,
    basis: payload.basis || 'shioaji-raw',
    errors: normalizeClosePriceErrors(payload.errors),
  }
}

export async function readClosePrices(date, options = {}) {
  const payload = await closePriceStore.read(getClosePriceKey(date), options)
  if (!payload) return null
  return normalizeReadPayload(payload)
}

export async function readClosePricesWithMeta(date, options = {}) {
  const result = await closePriceStore.readWithMeta(getClosePriceKey(date), options)
  const payload = result?.payload
  return {
    payload: payload ? normalizeReadPayload(payload) : null,
    meta: result?.meta || null,
  }
}

export async function writeClosePrices(date, payload, options = {}) {
  const result = await closePriceStore.write(getClosePriceKey(date), payload, options)
  assertClosePriceRemoteWriteSucceeded(result, options)
  return result
}

function isVersionConflict(error) {
  return error?.code === 'VERSION_CONFLICT' || error?.name === 'VersionConflictError'
}

const CLOSE_PRICE_VOLATILE_META_KEYS = new Set(['collectedAt', 'runId'])
const CLOSE_EVIDENCE_VOLATILE_OBSERVATION_KEYS = new Set([
  'requestStartedAt',
  'requestFinishedAt',
  'rowBindingHash',
])

function canonicalizeCloseEvidenceForComparison(closeEvidence) {
  if (!closeEvidence || typeof closeEvidence !== 'object' || Array.isArray(closeEvidence)) {
    return closeEvidence
  }
  const rows =
    closeEvidence.rows && typeof closeEvidence.rows === 'object' && !Array.isArray(closeEvidence.rows)
      ? Object.fromEntries(
          Object.entries(closeEvidence.rows).map(([code, proof]) => {
            if (!proof || typeof proof !== 'object' || Array.isArray(proof)) return [code, proof]
            const obs = proof.observation
            const normalizedObs =
              obs && typeof obs === 'object' && !Array.isArray(obs)
                ? Object.fromEntries(
                    Object.entries(obs).filter(
                      ([key]) => !CLOSE_EVIDENCE_VOLATILE_OBSERVATION_KEYS.has(key)
                    )
                  )
                : obs
            return [code, { ...proof, observation: normalizedObs }]
          })
        )
      : closeEvidence.rows
  return { ...closeEvidence, rows }
}

/**
 * Exclude run-time-only fields (`meta.collectedAt`, `meta.runId`, and per-request
 * acquisition timestamps inside optional row evidence) when deciding `sealed_noop`
 * vs `sealed_conflict`. Stored bytes and `sourceRecordHash` always hash the full record.
 */
function canonicalizeClosePriceForComparison(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload
  const meta = payload.meta
  const normalizedMeta =
    meta && typeof meta === 'object' && !Array.isArray(meta)
      ? Object.fromEntries(
          Object.entries(meta)
            .filter(([key]) => !CLOSE_PRICE_VOLATILE_META_KEYS.has(key))
            .map(([key, value]) => [
              key,
              key === 'closeEvidence' ? canonicalizeCloseEvidenceForComparison(value) : value,
            ])
        )
      : meta
  return {
    ...payload,
    errors: normalizeClosePriceErrors(payload.errors),
    meta: normalizedMeta,
  }
}

function hashClosePriceSemanticContent(payload) {
  return hashRecord(canonicalizeClosePriceForComparison(payload))
}

/**
 * Create-only write (HPI decision §2.2): `writeIfVersion(…, null)` — on a gcs
 * primary a generation-0 CAS. The snapshot is never overwritten; a second write
 * for the same day is `sealed_noop` when its semantic content (prices, date,
 * coverage, excluding run-time collection metadata) matches and `sealed_conflict`
 * otherwise (first-sealed stays canonical, the only correction path is the
 * supersession lane). Returns the full stored record hash that goes into the
 * receipt as `sourceRecordHash`.
 */
export async function writeClosePricesCreateOnly(date, payload, options = {}) {
  assertClosePriceSealPolicy(options)
  const key = getClosePriceKey(date)
  const attemptedSourceRecordHash = hashRecord(payload)
  try {
    const result = await closePriceStore.writeIfVersion(key, payload, null, options)
    assertClosePriceRemoteWriteSucceeded(result, options)
    return {
      outcome: 'sealed',
      sourceKey: key,
      sourceRecordHash: attemptedSourceRecordHash,
      existingSourceRecordHash: null,
      attemptedSourceRecordHash,
      versionToken: result?.versionToken ?? null,
      result,
    }
  } catch (error) {
    if (!isVersionConflict(error)) throw error
  }
  const existing = await closePriceStore.readWithVersion(key, options)
  if (!existing?.payload) {
    const error = new Error(
      `[close-price-store] ${key}: create refused (exists) but readback returned nothing`
    )
    error.code = 'CLOSE_PRICE_READBACK_MISSING'
    throw error
  }
  const existingSourceRecordHash = hashRecord(existing.payload)
  const sameSemanticContent =
    hashClosePriceSemanticContent(existing.payload) === hashClosePriceSemanticContent(payload)
  return {
    outcome: sameSemanticContent ? 'sealed_noop' : 'sealed_conflict',
    sourceKey: key,
    sourceRecordHash: existingSourceRecordHash,
    existingSourceRecordHash,
    attemptedSourceRecordHash,
    versionToken: existing.versionToken ?? null,
    result: null,
  }
}

/** The sealed snapshot with its content hash (what the supersession lane binds to). */
export async function readClosePricesWithHash(date, options = {}) {
  const key = getClosePriceKey(date)
  const result = await closePriceStore.readWithVersion(key, options)
  if (!result?.payload) return null
  return {
    sourceKey: key,
    // the hash is of the STORED record; the returned payload is read-normalised
    sourceRecordHash: hashRecord(result.payload),
    payload: normalizeReadPayload(result.payload),
    versionToken: result.versionToken ?? null,
  }
}

export async function readClosePriceSupersession(date, options = {}) {
  const key = getClosePriceSupersessionKey(date)
  const result = await closePriceStore.readWithVersion(key, options)
  if (!result?.payload) return null
  return { sourceKey: key, record: result.payload, versionToken: result.versionToken ?? null }
}

/**
 * Append-only close supersession (§2.2 v10): the record's `supersededSha256`
 * must be the hash of the snapshot currently sealed for that day — bound by the
 * script that reads it, refused here against the live record.
 */
export async function writeClosePriceSupersession(record, options = {}) {
  assertClosePriceSealPolicy(options)
  assertClosePriceSupersession(record)
  const current = await readClosePricesWithHash(record.marketDate, options)
  if (!current) {
    throw new Error(
      `[close-price-store] cannot supersede ${record.sourceKey}: no snapshot sealed for that day`
    )
  }
  if (current.sourceRecordHash !== record.supersededSha256) {
    const error = new Error(
      `[close-price-store] supersededSha256 does not match the sealed snapshot (${current.sourceRecordHash})`
    )
    error.code = 'SUPERSESSION_HASH_MISMATCH'
    throw error
  }
  const key = getClosePriceSupersessionKey(record.marketDate)
  try {
    const result = await closePriceStore.writeIfVersion(key, record, null, options)
    return { outcome: 'written', sourceKey: key, versionToken: result?.versionToken ?? null }
  } catch (error) {
    if (isVersionConflict(error)) {
      const existing = await readClosePriceSupersession(record.marketDate, options)
      return { outcome: 'exists', sourceKey: key, versionToken: existing?.versionToken ?? null }
    }
    throw error
  }
}

export { jcsStringify }

/**
 * Sealed snapshots and supersessions are immutable only on a gcs primary, where
 * `writeIfVersion(…, null)` is a generation-0 CAS. Checked per call — env and a per-call
 * `storagePolicyOverride` both feed the effective policy — and before any backend is written:
 * a local primary with shadowWrite would create-only locally, then overwrite the sealed GCS
 * object through the shadow (#1119 F1). Reads stay available for a local rollback.
 */
function assertClosePriceSealPolicy(options = {}) {
  const policy = closePriceStore.resolveStoragePolicy(options)
  if (!supportsConditionalWrite(policy?.primary)) {
    throw createClosePriceNotRemoteError(
      `sealed writes require an effective gcs primary, got '${policy?.primary || 'unknown'}' (${policy?.source || 'policy'})`
    )
  }
}

function isRemoteBackend(primary) {
  return primary === 'gcs' || primary === 'vercel'
}

function getFatalClosePriceRemoteErrors(result, primary, confirmedPrimaryWrite) {
  const remoteErrors = Array.isArray(result?.remoteErrors) ? result.remoteErrors : []
  if (!confirmedPrimaryWrite) return remoteErrors

  const shadowBackend = primary === 'gcs' ? 'vercel' : 'gcs'
  return remoteErrors.filter((item) => item?.backend !== shadowBackend)
}

export function assertClosePriceRemoteWriteSucceeded(result, options = {}) {
  const policy = closePriceStore.resolveStoragePolicy(options)
  const primary = policy.primary
  if (!(CLOSE_PRICE_AUTHORITY_SOURCE === 'remote' && isRemoteBackend(primary))) return
  if (!result || typeof result !== 'object') return

  const remoteResults = Array.isArray(result?.remoteResults) ? result.remoteResults : []
  const confirmedPrimaryWrite = remoteResults.some(
    (item) => item?.backend === primary && item?.status === 'written'
  )
  const remoteErrors = getFatalClosePriceRemoteErrors(result, primary, confirmedPrimaryWrite)
  if (remoteErrors.length === 0 && confirmedPrimaryWrite) return

  const error = new Error('[close-price-store] primary close-price write failed')
  error.code = 'REMOTE_WRITE_FAILED'
  error.remoteErrors = remoteErrors
  error.cause =
    remoteErrors[0]?.error ||
    new Error(`[close-price-store] primary ${primary} write was not confirmed`)
  throw error
}

async function listLocalClosePriceKeys() {
  let files = []
  try {
    files = await readdir(closePriceDataDir())
  } catch {
    return []
  }
  return (Array.isArray(files) ? files : [])
    .filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name))
    .map((key) => ({ key }))
}

async function sweepStaleTombstones(cutoffMs) {
  let files = []
  try {
    files = await readdir(closePriceDataDir())
  } catch {
    return 0
  }

  let swept = 0
  for (const name of Array.isArray(files) ? files : []) {
    const match = name.match(/^(\d{4}-\d{2}-\d{2})\.json\.tombstone$/)
    if (!match) continue
    const t = Date.parse(`${match[1]}T00:00:00Z`)
    if (!Number.isFinite(t) || t >= cutoffMs) continue
    try {
      await unlink(path.join(closePriceDataDir(), name))
      swept += 1
    } catch {
      /* best-effort */
    }
  }
  return swept
}

/**
 * Close snapshots are immutable inputs of the HPI (§2.2 v13, Codex R10 on #1125): a
 * dated `close-price/YYYY-MM-DD.json` is NEVER deleted — a supersession record binds to
 * its bytes by hash and the index replays from the series start. What used to be the
 * retention prune now only REPORTS the snapshots older than `retainDays` it retained
 * (`immutableRetained`, for the run receipt) and sweeps the stale LOCAL tombstones the
 * pre-v13 prune left behind. A retention exception needs its own decision.
 */
export async function pruneOldClosePrices(retainDays = 2557, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date()
  const safeRetainDays = Number.isFinite(retainDays) && retainDays >= 0 ? retainDays : 2557
  const usingDefaultEnumerator = !options.list
  const list = options.list || listLocalClosePriceKeys
  const cutoffMs = now.getTime() - safeRetainDays * 24 * 60 * 60 * 1000
  const immutableRetained = []
  let items = []

  try {
    items = await list()
  } catch {
    return { deleted: [], immutableRetained }
  }

  for (const item of Array.isArray(items) ? items : []) {
    const key = String(item?.key || '')
    const match = key.match(/(?:^|\/)(\d{4}-\d{2}-\d{2})\.json$/)
    if (!match) continue
    const t = Date.parse(`${match[1]}T00:00:00Z`)
    if (!Number.isFinite(t) || t >= cutoffMs) continue
    immutableRetained.push(key)
  }

  if (usingDefaultEnumerator) {
    return { deleted: [], immutableRetained, tombstonesSwept: await sweepStaleTombstones(cutoffMs) }
  }
  return { deleted: [], immutableRetained }
}
