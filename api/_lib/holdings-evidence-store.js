// @ts-check
/**
 * Holdings evidence — the immutable, per-portfolio, per-economic-date record of
 * what was held at the 22:00 Asia/Taipei registration cut-off. HPI's `holdings`
 * input (docs/decisions/2026-09-09-holdings-price-index.md §2.1).
 *
 * - keyspace `holdings_evidence`, env prefix `HOLDINGS_EVIDENCE`, remote authority:
 *   the store must be `authoritySource:'remote'` on a `gcs` primary, because only
 *   that path is a real generation-0 CAS (`writeIfVersion(…, null)` ⇒
 *   `ifGenerationMatch: 0`, create-only). Anything else throws
 *   `evidence_store_not_remote` at construction and the collector records that
 *   reason instead of sealing.
 * - key `holdings-evidence/portfolios/{pid}/{economicDate}.json`, payload EXACT
 *   `{ schemaVersion:1, portfolioId, economicDate, sealedAt, runId, sourceKind,
 *   sourceSha256, rows:[{ code, qty }] }`; rows sorted by `code` bytewise, one row
 *   per code (lots summed with BigInt), `qty` a positive-integer decimal string.
 * - sealing has four outcomes: `sealed` / `sealed_noop` (the existing rows hash the
 *   same) / `sealed_conflict` (first-sealed is canonical; this attempt only goes
 *   into the receipt) / the caller's `holdings_unavailable` when its loader threw.
 * - the ONLY correction path is the append-only supersession lane
 *   `…/{pid}/supersessions/{economicDate}.json`, written by a human through
 *   scripts/hpi-supersede-evidence.mjs with the hash of the evidence it supersedes
 *   bound in; nothing is ever deleted.
 */
import { localOnly, supportsConditionalWrite } from './local-authority.js'
import { createHybridStore } from './hybrid-store.js'
import { hashRecord, jcsStringify, sha256Hex } from './jcs.js'
import { createNestedDataPathResolver } from './local-json-store.js'
import { resolveStorageDataDir } from './local-data-root.js'

export const HOLDINGS_EVIDENCE_PREFIX = 'holdings-evidence'
export const HOLDINGS_EVIDENCE_KEYSPACE = 'holdings_evidence'
export const HOLDINGS_EVIDENCE_ENV_PREFIX = 'HOLDINGS_EVIDENCE'
export const HOLDINGS_EVIDENCE_AUTHORITY_SOURCE = 'remote'
export const HOLDINGS_EVIDENCE_SCHEMA_VERSION = 1
export const EVIDENCE_STORE_NOT_REMOTE = 'evidence_store_not_remote'
export const HOLDINGS_EVIDENCE_INVALID = 'holdings_evidence_invalid'

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u
const QTY_CANONICAL = /^[1-9][0-9]*$/u
/** string lane: digits, optionally `.0+`; leading zeros and the fraction are stripped */
const QTY_STRING_LANE = /^[0-9]+(?:\.0+)?$/u
const SOURCE_KINDS = new Set(['brain', 'portfolio-blob'])
const SHA256_HEX = /^[0-9a-f]{64}$/u
const EVIDENCE_KEYS = Object.freeze([
  'schemaVersion',
  'portfolioId',
  'economicDate',
  'sealedAt',
  'runId',
  'sourceKind',
  'sourceSha256',
  'rows',
])
const SUPERSESSION_KEYS = Object.freeze([
  'schemaVersion',
  'portfolioId',
  'economicDate',
  'sourceKey',
  'supersededSha256',
  'reason',
  'createdBy',
  'createdAt',
])

export { hashRecord, jcsStringify, sha256Hex }

function bytewiseCompare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

export function assertSafePathSegment(value, label) {
  const text = String(value ?? '')
  if (!text.trim() || text !== text.trim()) {
    throw new Error(`[holdings-evidence] ${label} must be a non-empty trimmed string`)
  }
  if (
    text.includes('/') ||
    text.includes('\\') ||
    text === '.' ||
    text === '..' ||
    text.includes('..')
  ) {
    throw new Error(`[holdings-evidence] ${label} must not contain path separators or '..'`)
  }
  return text
}

export function assertEconomicDate(value) {
  const text = String(value ?? '')
  if (!ISO_DATE.test(text)) throw new Error('[holdings-evidence] economicDate must be YYYY-MM-DD')
  return text
}

/**
 * Raw lot grammar (§2.1 v7). Returns the canonical qty as a BigInt or a reason.
 * @param {unknown} qty
 * @returns {{ ok: true, qty: bigint } | { ok: false, why: string }}
 */
export function parseLotQuantity(qty) {
  if (typeof qty === 'number') {
    if (!Number.isSafeInteger(qty)) return { ok: false, why: 'number lane: not a safe integer' }
    if (qty <= 0) return { ok: false, why: 'number lane: not positive' }
    return { ok: true, qty: BigInt(qty) }
  }
  if (typeof qty === 'string') {
    // the RAW string must match — no trim, no width folding (Codex R2: ' 1000 ' is not a lot)
    const text = qty
    if (!QTY_STRING_LANE.test(text)) return { ok: false, why: 'string lane: not ^[0-9]+(\\.0+)?$' }
    const integer = text.replace(/\.0+$/u, '').replace(/^0+(?=\d)/u, '')
    if (!QTY_CANONICAL.test(integer))
      return { ok: false, why: 'string lane: not a positive integer' }
    return { ok: true, qty: BigInt(integer) }
  }
  return { ok: false, why: `unsupported qty type ${qty === null ? 'null' : typeof qty}` }
}

/**
 * Canonicalize raw holdings lots into evidence rows: valid lots only, lots of the
 * same code summed with BigInt, one row per code sorted bytewise, decimal strings.
 * Any invalid lot makes the WHOLE portfolio invalid (the day is not sealed).
 * @param {unknown} lots
 * @returns {{ ok: true, rows: { code: string, qty: string }[] } | { ok: false, reason: 'holdings_evidence_invalid', detail: string }}
 */
export function canonicalizeHoldingsRows(lots) {
  if (!Array.isArray(lots)) {
    return { ok: false, reason: HOLDINGS_EVIDENCE_INVALID, detail: 'holdings is not an array' }
  }
  /** @type {Map<string, bigint>} */
  const byCode = new Map()
  for (let index = 0; index < lots.length; index += 1) {
    const lot = lots[index]
    if (!lot || typeof lot !== 'object' || Array.isArray(lot)) {
      return {
        ok: false,
        reason: HOLDINGS_EVIDENCE_INVALID,
        detail: `lot[${index}] is not an object`,
      }
    }
    const code = typeof lot.code === 'string' ? lot.code.trim() : ''
    if (!code) {
      return {
        ok: false,
        reason: HOLDINGS_EVIDENCE_INVALID,
        detail: `lot[${index}] has an empty code`,
      }
    }
    const rawQty = Object.prototype.hasOwnProperty.call(lot, 'qty') ? lot.qty : lot.quantity
    const parsed = parseLotQuantity(rawQty)
    if (!parsed.ok) {
      return {
        ok: false,
        reason: HOLDINGS_EVIDENCE_INVALID,
        detail: `lot[${index}] ${code}: ${parsed.why}`,
      }
    }
    byCode.set(code, (byCode.get(code) ?? 0n) + parsed.qty)
  }
  const rows = Array.from(byCode.entries())
    .sort(([a], [b]) => bytewiseCompare(a, b))
    .map(([code, qty]) => ({ code, qty: qty.toString(10) }))
  return { ok: true, rows }
}

function assertExactKeys(payload, keys, label) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(`[holdings-evidence] ${label} must be an object`)
  }
  const actual = Object.keys(payload).sort()
  const expected = [...keys].sort()
  if (actual.length !== expected.length || actual.some((k, i) => k !== expected[i])) {
    throw new Error(
      `[holdings-evidence] ${label} keys must be exactly {${expected.join(',')}}, got {${actual.join(',')}}`
    )
  }
}

export function assertHoldingsEvidencePayload(payload) {
  assertExactKeys(payload, EVIDENCE_KEYS, 'evidence payload')
  if (payload.schemaVersion !== HOLDINGS_EVIDENCE_SCHEMA_VERSION) {
    throw new Error('[holdings-evidence] schemaVersion must be 1')
  }
  assertSafePathSegment(payload.portfolioId, 'portfolioId')
  assertEconomicDate(payload.economicDate)
  for (const field of ['sealedAt', 'runId']) {
    if (typeof payload[field] !== 'string' || !payload[field].trim()) {
      throw new Error(`[holdings-evidence] ${field} must be a non-empty string`)
    }
  }
  if (!SOURCE_KINDS.has(payload.sourceKind)) {
    throw new Error("[holdings-evidence] sourceKind must be 'brain' | 'portfolio-blob'")
  }
  if (typeof payload.sourceSha256 !== 'string' || !SHA256_HEX.test(payload.sourceSha256)) {
    throw new Error('[holdings-evidence] sourceSha256 must be 64 lowercase hex chars')
  }
  if (!Array.isArray(payload.rows)) throw new Error('[holdings-evidence] rows must be an array')
  let previous = null
  for (const row of payload.rows) {
    assertExactKeys(row, ['code', 'qty'], 'evidence row')
    if (typeof row.code !== 'string' || !row.code.trim() || row.code !== row.code.trim()) {
      throw new Error('[holdings-evidence] row.code must be a non-empty trimmed string')
    }
    if (typeof row.qty !== 'string' || !QTY_CANONICAL.test(row.qty)) {
      throw new Error(`[holdings-evidence] row.qty for ${row.code} must match ^[1-9][0-9]*$`)
    }
    if (previous !== null && bytewiseCompare(previous, row.code) >= 0) {
      throw new Error('[holdings-evidence] rows must be sorted by code bytewise with no duplicates')
    }
    previous = row.code
  }
}

export function assertHoldingsEvidenceSupersession(record) {
  assertExactKeys(record, SUPERSESSION_KEYS, 'supersession record')
  if (record.schemaVersion !== HOLDINGS_EVIDENCE_SCHEMA_VERSION) {
    throw new Error('[holdings-evidence] supersession schemaVersion must be 1')
  }
  assertSafePathSegment(record.portfolioId, 'portfolioId')
  assertEconomicDate(record.economicDate)
  if (record.sourceKey !== getHoldingsEvidenceKey(record.portfolioId, record.economicDate)) {
    throw new Error(
      '[holdings-evidence] supersession sourceKey must name the evidence it supersedes'
    )
  }
  if (typeof record.supersededSha256 !== 'string' || !SHA256_HEX.test(record.supersededSha256)) {
    throw new Error('[holdings-evidence] supersededSha256 must be 64 lowercase hex chars')
  }
  for (const field of ['reason', 'createdBy', 'createdAt']) {
    if (typeof record[field] !== 'string' || !record[field].trim()) {
      throw new Error(`[holdings-evidence] supersession ${field} must be a non-empty string`)
    }
  }
}

function assertStoredPayload(payload, descriptor) {
  const key = String(descriptor?.key || '')
  if (key.includes('/supersessions/')) assertHoldingsEvidenceSupersession(payload)
  else assertHoldingsEvidencePayload(payload)
}

export function getHoldingsEvidenceKey(portfolioId, economicDate) {
  return `${HOLDINGS_EVIDENCE_PREFIX}/portfolios/${assertSafePathSegment(portfolioId, 'portfolioId')}/${assertEconomicDate(economicDate)}.json`
}

export function getHoldingsEvidenceSupersessionKey(portfolioId, economicDate) {
  return `${HOLDINGS_EVIDENCE_PREFIX}/portfolios/${assertSafePathSegment(portfolioId, 'portfolioId')}/supersessions/${assertEconomicDate(economicDate)}.json`
}

function evidenceDataDir() {
  return resolveStorageDataDir('HOLDINGS_EVIDENCE_DATA_DIR', 'holdings-evidence')
}

function resolveLocalPath(key) {
  const relative = String(key || '')
    .trim()
    .replace(new RegExp(`^${HOLDINGS_EVIDENCE_PREFIX}/`, 'u'), '')
  return createNestedDataPathResolver(evidenceDataDir())(relative)
}

function createNotRemoteError(detail) {
  const error = new Error(`[holdings-evidence] ${detail}`)
  error.code = EVIDENCE_STORE_NOT_REMOTE
  error.reason = EVIDENCE_STORE_NOT_REMOTE
  return error
}

/**
 * Build the store. Refuses anything but remote authority on a gcs primary at
 * construction, because a local-authority `writeIfVersion` is a process-local lock
 * plus a plain remote write, not a generation-0 CAS (§2.1).
 * @param {{ authoritySource?: string, env?: NodeJS.ProcessEnv, createHybridStoreImpl?: typeof createHybridStore }} [options]
 */
export function createHoldingsEvidenceStore({
  authoritySource = HOLDINGS_EVIDENCE_AUTHORITY_SOURCE,
  env = process.env,
  createHybridStoreImpl = createHybridStore,
} = {}) {
  if (authoritySource !== 'remote') {
    throw createNotRemoteError(`authoritySource must be 'remote', got '${authoritySource}'`)
  }
  const configuredPrimary = String(env[`STORAGE_PRIMARY_${HOLDINGS_EVIDENCE_ENV_PREFIX}`] || '')
    .trim()
    .toLowerCase()
  if (
    configuredPrimary &&
    configuredPrimary !== 'gcs' &&
    !(configuredPrimary === 'local' && localOnly(env))
  ) {
    throw createNotRemoteError(
      `STORAGE_PRIMARY_${HOLDINGS_EVIDENCE_ENV_PREFIX} must be gcs (or unset) outside SSD mode, got '${configuredPrimary}'`
    )
  }
  return createHybridStoreImpl({
    keyspaceId: HOLDINGS_EVIDENCE_KEYSPACE,
    loggerPrefix: 'holdings-evidence-store',
    envPrefix: HOLDINGS_EVIDENCE_ENV_PREFIX,
    storagePolicyFallback: 'gcs',
    localPath: (key) => resolveLocalPath(key),
    vercelKey: (key) => String(key || '').trim(),
    gcsKey: (key) => String(key || '').trim(),
    bucketClass: 'private',
    authoritySource: 'remote',
    promoteOnFallback: false,
    assertPayload: assertStoredPayload,
  })
}

/** @type {ReturnType<typeof createHybridStore> | null} */
let defaultStore = null
function getStore(options = {}) {
  const store = options.store || defaultStore || (defaultStore = createHoldingsEvidenceStore())
  assertRemotePolicy(store, options)
  return store
}

/**
 * The remote-only invariant holds per OPERATION, not only at construction (Codex R4
 * on #1125): the hybrid store honours a per-call `storagePolicyOverride`, and only a
 * `gcs` primary is a generation-0 CAS. Anything else — or a store that cannot say —
 * is refused with `evidence_store_not_remote`.
 */
function assertRemotePolicy(store, options = {}) {
  const policy =
    typeof store?.resolveStoragePolicy === 'function' ? store.resolveStoragePolicy(options) : null
  if (!policy) throw createNotRemoteError('store cannot report its effective storage policy')
  if (!supportsConditionalWrite(policy.primary)) {
    throw createNotRemoteError(
      `effective storage primary must be gcs outside SSD mode, got '${policy.primary || 'unknown'}' (${policy.source || 'policy'})`
    )
  }
}

/** Test seam: forget the lazily built default store. */
export function __resetHoldingsEvidenceStoreForTest() {
  defaultStore = null
}

function isVersionConflict(error) {
  return error?.code === 'VERSION_CONFLICT' || error?.name === 'VersionConflictError'
}

export function buildHoldingsEvidencePayload({
  portfolioId,
  economicDate,
  sealedAt,
  runId,
  sourceKind,
  sourceSha256,
  rows,
}) {
  const payload = {
    schemaVersion: HOLDINGS_EVIDENCE_SCHEMA_VERSION,
    portfolioId,
    economicDate,
    sealedAt,
    runId,
    sourceKind,
    sourceSha256,
    rows,
  }
  assertHoldingsEvidencePayload(payload)
  return payload
}

/**
 * Read the sealed evidence for a day.
 * @returns {Promise<null | { sourceKey: string, sourceRecordHash: string, payload: object, versionToken: string | null }>}
 */
export async function readHoldingsEvidence(portfolioId, economicDate, options = {}) {
  const key = getHoldingsEvidenceKey(portfolioId, economicDate)
  const result = await getStore(options).readWithVersion(key, options)
  if (!result?.payload) return null
  return {
    sourceKey: key,
    sourceRecordHash: hashRecord(result.payload),
    payload: result.payload,
    versionToken: result.versionToken ?? null,
  }
}

/**
 * Create-only seal (§2.1). Never overwrites: on a collision the first-sealed
 * payload stays canonical and this attempt is reported, not written.
 * @returns {Promise<{ outcome: 'sealed' | 'sealed_noop' | 'sealed_conflict', sourceKey: string, sourceRecordHash: string, existingSourceRecordHash: string | null, attemptedSourceRecordHash: string, versionToken: string | null }>}
 */
export async function sealHoldingsEvidence(payload, options = {}) {
  assertHoldingsEvidencePayload(payload)
  const key = getHoldingsEvidenceKey(payload.portfolioId, payload.economicDate)
  const attemptedSourceRecordHash = hashRecord(payload)
  const store = getStore(options)
  try {
    const result = await store.writeIfVersion(key, payload, null, options)
    return {
      outcome: 'sealed',
      sourceKey: key,
      sourceRecordHash: attemptedSourceRecordHash,
      existingSourceRecordHash: null,
      attemptedSourceRecordHash,
      versionToken: result?.versionToken ?? null,
      rows: payload.rows,
    }
  } catch (error) {
    if (!isVersionConflict(error)) throw error
  }
  const existing = await store.readWithVersion(key, options)
  if (!existing?.payload) {
    // the CAS said the object exists but the read did not see it: not a seal, not a
    // conflict we can describe — surface it to the caller as a storage error
    const error = new Error(
      `[holdings-evidence] ${key}: create refused (exists) but readback returned nothing`
    )
    error.code = 'EVIDENCE_READBACK_MISSING'
    throw error
  }
  const existingSourceRecordHash = hashRecord(existing.payload)
  const sameRows = jcsStringify(existing.payload.rows) === jcsStringify(payload.rows)
  return {
    outcome: sameRows ? 'sealed_noop' : 'sealed_conflict',
    sourceKey: key,
    sourceRecordHash: existingSourceRecordHash,
    existingSourceRecordHash,
    attemptedSourceRecordHash,
    versionToken: existing.versionToken ?? null,
    // first-sealed is canonical: these are ITS rows, not the attempt's
    rows: existing.payload.rows,
  }
}

export async function readHoldingsEvidenceSupersession(portfolioId, economicDate, options = {}) {
  const key = getHoldingsEvidenceSupersessionKey(portfolioId, economicDate)
  const result = await getStore(options).readWithVersion(key, options)
  if (!result?.payload) return null
  return { sourceKey: key, record: result.payload, versionToken: result.versionToken ?? null }
}

/**
 * Append-only supersession (§2.1 v9/v10). `supersededSha256` must be the hash of the
 * evidence currently sealed for that day — the caller (the script) reads it and binds
 * it; a hand-typed hash is refused here by comparing against the live record.
 */
export async function writeHoldingsEvidenceSupersession(record, options = {}) {
  assertHoldingsEvidenceSupersession(record)
  const current = await readHoldingsEvidence(record.portfolioId, record.economicDate, options)
  if (!current) {
    throw new Error(
      `[holdings-evidence] cannot supersede ${record.sourceKey}: no evidence sealed for that day`
    )
  }
  if (current.sourceRecordHash !== record.supersededSha256) {
    const error = new Error(
      `[holdings-evidence] supersededSha256 does not match the sealed evidence (${current.sourceRecordHash})`
    )
    error.code = 'SUPERSESSION_HASH_MISMATCH'
    throw error
  }
  const key = getHoldingsEvidenceSupersessionKey(record.portfolioId, record.economicDate)
  try {
    const result = await getStore(options).writeIfVersion(key, record, null, options)
    return { outcome: 'written', sourceKey: key, versionToken: result?.versionToken ?? null }
  } catch (error) {
    if (isVersionConflict(error)) {
      const existing = await readHoldingsEvidenceSupersession(
        record.portfolioId,
        record.economicDate,
        options
      )
      return { outcome: 'exists', sourceKey: key, versionToken: existing?.versionToken ?? null }
    }
    throw error
  }
}
