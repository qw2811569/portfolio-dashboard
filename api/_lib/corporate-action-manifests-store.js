// @ts-check
/**
 * Corporate-action coverage manifests + content-addressed raw evidence (PR-HPI-2,
 * docs/decisions/2026-09-09-holdings-price-index.md §2.4 v20).
 *
 * Two immutable lanes, one keyspace (`corporate_action_manifests`, env prefix
 * `CORPORATE_ACTION_MANIFESTS`, remote authority on a `gcs` primary — the same
 * per-operation gate as the holdings-evidence store, but its own domain module):
 *
 * - raw objects `corporate-action-raw/{sha256}.json` — the bytes a coverage or an event
 *   was read from (an official summary/result response, a detail row bundle, a FinMind
 *   row set), keyed by the SHA-256 of the body; create-only, the same content is a noop;
 * - manifests `corporate-action-manifests/{market}/{code}/{periodStart}_{periodEnd}/{source}/v{N}.json`
 *   — one AGGREGATE manifest per source (`official` | `finmind`) holding every applicable
 *   coverage for the `(market, instrumentType)`; immutable once written; `head.json` in the
 *   same directory is a CAS pointer `{ version, manifestKey, manifestHash }` that only
 *   locates the CURRENT version. A certificate pins `sources[].sourceKey` to the immutable
 *   `v{N}` key and `sourceRecordHash` to its JCS SHA-256 — never to the head.
 *
 * Nothing here fetches, normalises or reconciles: those live in the adapters and in
 * `quantity-action-certificates.js`. This module only guarantees that whatever they
 * publish can be replayed byte-for-byte later.
 */
import { localOnly, supportsConditionalWrite } from './local-authority.js'
import path from 'node:path'
import { createHybridStore } from './hybrid-store.js'
import { hashRecord, isCalendarDate, jcsStringify, sha256Hex } from './jcs.js'

export const CORPORATE_ACTION_MANIFESTS_KEYSPACE = 'corporate_action_manifests'
export const CORPORATE_ACTION_MANIFESTS_ENV_PREFIX = 'CORPORATE_ACTION_MANIFESTS'
export const CORPORATE_ACTION_MANIFESTS_AUTHORITY_SOURCE = 'remote'
export const MANIFEST_STORE_NOT_REMOTE = 'manifest_store_not_remote'
export const MANIFEST_INVALID = 'manifest_invalid'
export const RAW_OBJECT_INVALID = 'raw_object_invalid'
export const RAW_OBJECT_HASH_MISMATCH = 'raw_object_hash_mismatch'
export const MANIFEST_RAW_MISSING = 'manifest_raw_missing'
export const MANIFEST_HEAD_CONFLICT = 'manifest_head_conflict'
export const MANIFEST_REPLAY_MISMATCH = 'manifest_replay_mismatch'

export const RAW_PREFIX = 'corporate-action-raw'
export const MANIFEST_PREFIX = 'corporate-action-manifests'

/** §2.4 v17 family enum — one vocabulary, `split` / `reverseSplit` are SEPARATE members */
export const QUANTITY_ACTION_FAMILIES = Object.freeze([
  'stockDividend',
  'capitalReduction',
  'parValueChange',
  'split',
  'reverseSplit',
])
export const MANIFEST_SOURCES = Object.freeze(['official', 'finmind'])
export const MARKETS = Object.freeze(['twse', 'tpex'])

const SHA256_RE = /^[0-9a-f]{64}$/u
const CODE_RE = /^[0-9]{4,6}[A-Z]?[0-9]?$/u
const MANIFEST_KEYS = Object.freeze([
  'source',
  'market',
  'code',
  'periodStart',
  'periodEnd',
  'manifestVersion',
  'coverages',
])
const COVERAGE_KEYS = Object.freeze([
  'family',
  'endpointOrDataset',
  'requestRange',
  'echoedRange',
  'schemaFingerprint',
  'filterRule',
  'coverageObjectKey',
  'rawObjectKeys',
  'orderedRowHashes',
  'zeroEventAssertion',
])
const RANGE_KEYS = Object.freeze(['start', 'end'])

function typedError(code, detail) {
  const error = new Error(`[corporate-action-manifests] ${detail}`)
  // @ts-ignore typed code for callers
  error.code = code
  // @ts-ignore
  error.reason = code
  return error
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function exactKeys(value, keys, label) {
  if (!isPlainObject(value)) throw typedError(MANIFEST_INVALID, `${label} must be an object`)
  const own = Object.keys(value).sort()
  const expected = [...keys].sort()
  if (own.length !== expected.length || own.some((key, index) => key !== expected[index])) {
    throw typedError(
      MANIFEST_INVALID,
      `${label} keys must be exactly [${expected.join(', ')}], got [${own.join(', ')}]`
    )
  }
}

function nonEmptyString(value, label) {
  if (typeof value !== 'string' || value.trim() === '' || value !== value.trim()) {
    throw typedError(MANIFEST_INVALID, `${label} must be a trimmed non-empty string`)
  }
  return value
}

/** `{ start, end }` of ISO dates, or `null` for a current-only table (no echo) */
function assertRange(value, label, { allowNull }) {
  if (value === null) {
    if (allowNull) return
    throw typedError(MANIFEST_INVALID, `${label} must not be null`)
  }
  exactKeys(value, RANGE_KEYS, label)
  for (const key of RANGE_KEYS) {
    if (!isCalendarDate(value[key])) throw typedError(MANIFEST_INVALID, `${label}.${key} must be a real calendar date (YYYY-MM-DD)`)
  }
  if (value.start > value.end) throw typedError(MANIFEST_INVALID, `${label}.start must be ≤ ${label}.end`)
}

/** `corporate-action-raw/{sha256}.json` */
export function getRawObjectKey(sha256) {
  if (!SHA256_RE.test(String(sha256))) throw typedError(RAW_OBJECT_INVALID, `sha256 must be 64 lowercase hex chars, got ${JSON.stringify(sha256)}`)
  return `${RAW_PREFIX}/${sha256}.json`
}

/** the stored shape of a raw object: the body bytes as UTF-8 text plus its own hash */
export function buildRawObject(body, { contentType }) {
  if (typeof body !== 'string' || body.length === 0) throw typedError(RAW_OBJECT_INVALID, 'body must be a non-empty string')
  if (contentType !== 'json' && contentType !== 'html') throw typedError(RAW_OBJECT_INVALID, `contentType must be json | html, got ${JSON.stringify(contentType)}`)
  return Object.freeze({ sha256: sha256Hex(body), contentType, body })
}

export function assertRawObject(value) {
  exactKeys(value, ['sha256', 'contentType', 'body'], 'raw object')
  if (typeof value.body !== 'string' || value.body.length === 0) throw typedError(RAW_OBJECT_INVALID, 'raw object body must be a non-empty string')
  if (value.contentType !== 'json' && value.contentType !== 'html') throw typedError(RAW_OBJECT_INVALID, 'raw object contentType must be json | html')
  if (sha256Hex(value.body) !== value.sha256) throw typedError(RAW_OBJECT_HASH_MISMATCH, `raw object sha256 ${value.sha256} does not match its body`)
  return value
}

function assertKeyPart(value, label) {
  const text = nonEmptyString(value, label)
  if (!/^[A-Za-z0-9._-]+$/u.test(text)) throw typedError(MANIFEST_INVALID, `${label} must be a safe path segment, got ${JSON.stringify(value)}`)
  return text
}

export function getManifestDirectory({ market, code, periodStart, periodEnd, source }) {
  if (!MARKETS.includes(market)) throw typedError(MANIFEST_INVALID, `market must be one of ${MARKETS.join(' | ')}, got ${JSON.stringify(market)}`)
  if (!CODE_RE.test(String(code))) throw typedError(MANIFEST_INVALID, `code ${JSON.stringify(code)} is not a security code`)
  if (!isCalendarDate(periodStart) || !isCalendarDate(periodEnd)) throw typedError(MANIFEST_INVALID, 'periodStart / periodEnd must be real calendar dates (YYYY-MM-DD)')
  if (periodStart > periodEnd) throw typedError(MANIFEST_INVALID, 'periodStart must be ≤ periodEnd')
  if (!MANIFEST_SOURCES.includes(source)) throw typedError(MANIFEST_INVALID, `source must be one of ${MANIFEST_SOURCES.join(' | ')}, got ${JSON.stringify(source)}`)
  return `${MANIFEST_PREFIX}/${market}/${code}/${periodStart}_${periodEnd}/${source}`
}

export function getManifestVersionKey(locator, version) {
  if (!Number.isInteger(version) || version < 1) throw typedError(MANIFEST_INVALID, `version must be a positive integer, got ${JSON.stringify(version)}`)
  return `${getManifestDirectory(locator)}/v${version}.json`
}

export function getManifestHeadKey(locator) {
  return `${getManifestDirectory(locator)}/head.json`
}

/**
 * Exact v20 manifest schema. `coverages` must be canonically sorted by
 * `(family, endpointOrDataset)`; every `coverageObjectKey` / `rawObjectKeys[]` entry is a
 * raw key; `orderedRowHashes` are SHA-256 hex; `zeroEventAssertion` is a boolean that must
 * agree with `rawObjectKeys` being empty.
 */
export function assertManifest(manifest) {
  exactKeys(manifest, MANIFEST_KEYS, 'manifest')
  getManifestDirectory(manifest)
  if (!Number.isInteger(manifest.manifestVersion) || manifest.manifestVersion < 1) throw typedError(MANIFEST_INVALID, 'manifestVersion must be a positive integer')
  if (!Array.isArray(manifest.coverages) || manifest.coverages.length === 0) throw typedError(MANIFEST_INVALID, 'coverages must be a non-empty array')
  const seen = new Set()
  manifest.coverages.forEach((coverage, index) => {
    const label = `coverages[${index}]`
    exactKeys(coverage, COVERAGE_KEYS, label)
    if (!QUANTITY_ACTION_FAMILIES.includes(coverage.family)) throw typedError(MANIFEST_INVALID, `${label}.family must be one of ${QUANTITY_ACTION_FAMILIES.join(' | ')}, got ${JSON.stringify(coverage.family)}`)
    nonEmptyString(coverage.endpointOrDataset, `${label}.endpointOrDataset`)
    assertRange(coverage.requestRange, `${label}.requestRange`, { allowNull: false })
    assertRange(coverage.echoedRange, `${label}.echoedRange`, { allowNull: true })
    nonEmptyString(coverage.schemaFingerprint, `${label}.schemaFingerprint`)
    nonEmptyString(coverage.filterRule, `${label}.filterRule`)
    if (!isRawKey(coverage.coverageObjectKey)) throw typedError(MANIFEST_INVALID, `${label}.coverageObjectKey must be a raw object key`)
    if (!Array.isArray(coverage.rawObjectKeys) || !coverage.rawObjectKeys.every(isRawKey)) throw typedError(MANIFEST_INVALID, `${label}.rawObjectKeys must be raw object keys`)
    if (!Array.isArray(coverage.orderedRowHashes) || !coverage.orderedRowHashes.every((hash) => SHA256_RE.test(String(hash)))) throw typedError(MANIFEST_INVALID, `${label}.orderedRowHashes must be sha256 hex`)
    if (coverage.orderedRowHashes.length !== coverage.rawObjectKeys.length) throw typedError(MANIFEST_INVALID, `${label}.orderedRowHashes must pair with rawObjectKeys`)
    // the pairing is positional AND by identity: the i-th raw object IS the bytes whose hash is the i-th row hash
    coverage.orderedRowHashes.forEach((hash, position) => {
      if (coverage.rawObjectKeys[position] !== getRawObjectKey(hash)) throw typedError(MANIFEST_INVALID, `${label}.rawObjectKeys[${position}] must be the raw key of orderedRowHashes[${position}]`)
    })
    if (typeof coverage.zeroEventAssertion !== 'boolean') throw typedError(MANIFEST_INVALID, `${label}.zeroEventAssertion must be a boolean`)
    if (coverage.zeroEventAssertion !== (coverage.rawObjectKeys.length === 0)) throw typedError(MANIFEST_INVALID, `${label}.zeroEventAssertion must agree with rawObjectKeys`)
    const sortKey = `${coverage.family} ${coverage.endpointOrDataset}`
    if (seen.has(sortKey)) throw typedError(MANIFEST_INVALID, `${label} duplicates (family, endpointOrDataset)`)
    seen.add(sortKey)
  })
  const sorted = [...manifest.coverages].sort((a, b) => compareCoverage(a, b))
  if (sorted.some((coverage, index) => coverage !== manifest.coverages[index])) throw typedError(MANIFEST_INVALID, 'coverages must be canonically sorted by (family, endpointOrDataset)')
  return manifest
}

function compareCoverage(a, b) {
  if (a.family !== b.family) return a.family < b.family ? -1 : 1
  if (a.endpointOrDataset !== b.endpointOrDataset) return a.endpointOrDataset < b.endpointOrDataset ? -1 : 1
  return 0
}

export function isRawKey(value) {
  return typeof value === 'string' && new RegExp(`^${RAW_PREFIX}/[0-9a-f]{64}\\.json$`, 'u').test(value)
}

/** sort coverages canonically (a helper for producers; `assertManifest` still demands it) */
export function sortCoverages(coverages) {
  return [...coverages].sort(compareCoverage)
}

function createNotRemoteError(detail) {
  return typedError(MANIFEST_STORE_NOT_REMOTE, detail)
}

function assertStoredPayload(payload, descriptor) {
  const key = String(descriptor?.key || '')
  if (key.startsWith(`${RAW_PREFIX}/`)) return assertRawObject(payload)
  if (key.endsWith('/head.json')) return assertHead(payload)
  return assertManifest(payload)
}

export function assertHead(head) {
  exactKeys(head, ['version', 'manifestKey', 'manifestHash'], 'head')
  if (!Number.isInteger(head.version) || head.version < 1) throw typedError(MANIFEST_INVALID, 'head.version must be a positive integer')
  nonEmptyString(head.manifestKey, 'head.manifestKey')
  if (!SHA256_RE.test(String(head.manifestHash))) throw typedError(MANIFEST_INVALID, 'head.manifestHash must be sha256 hex')
  return head
}

function resolveLocalPath(key) {
  const root = process.env.STORAGE_LOCAL_DATA_DIR || path.join(process.cwd(), 'data')
  return path.join(root, 'corporate-actions', String(key || '').replace(/^\/+/u, ''))
}

/**
 * Build the store — remote authority on a gcs primary, refused at construction otherwise
 * (a local-authority `writeIfVersion` is a process lock, not a generation-0 CAS).
 * @param {{ authoritySource?: string, env?: NodeJS.ProcessEnv, createHybridStoreImpl?: typeof createHybridStore }} [options]
 */
export function createCorporateActionManifestsStore({
  authoritySource = CORPORATE_ACTION_MANIFESTS_AUTHORITY_SOURCE,
  env = process.env,
  createHybridStoreImpl = createHybridStore,
} = {}) {
  if (authoritySource !== 'remote') throw createNotRemoteError(`authoritySource must be 'remote', got '${authoritySource}'`)
  const configuredPrimary = String(env[`STORAGE_PRIMARY_${CORPORATE_ACTION_MANIFESTS_ENV_PREFIX}`] || '').trim().toLowerCase()
  if (configuredPrimary && configuredPrimary !== 'gcs' && !(configuredPrimary === 'local' && localOnly(env))) {
    throw createNotRemoteError(`STORAGE_PRIMARY_${CORPORATE_ACTION_MANIFESTS_ENV_PREFIX} must be gcs (or unset) outside SSD mode, got '${configuredPrimary}'`)
  }
  return createHybridStoreImpl({
    keyspaceId: CORPORATE_ACTION_MANIFESTS_KEYSPACE,
    loggerPrefix: 'corporate-action-manifests-store',
    envPrefix: CORPORATE_ACTION_MANIFESTS_ENV_PREFIX,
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
  const store = options.store || defaultStore || (defaultStore = createCorporateActionManifestsStore())
  const policy = typeof store?.resolveStoragePolicy === 'function' ? store.resolveStoragePolicy(options) : null
  if (!policy) throw createNotRemoteError('store cannot report its effective storage policy')
  if (!supportsConditionalWrite(policy.primary)) {
    throw createNotRemoteError(`effective storage primary must be gcs outside SSD mode, got '${policy.primary || 'unknown'}' (${policy.source || 'policy'})`)
  }
  return store
}

/** Test seam: forget the lazily built default store. */
export function __resetCorporateActionManifestsStoreForTest() {
  defaultStore = null
}

function isVersionConflict(error) {
  return error?.code === 'VERSION_CONFLICT' || error?.name === 'VersionConflictError'
}

/**
 * Content-addressed, create-only. The same bytes are a noop; a key collision with
 * DIFFERENT bytes is a storage error (the key IS the hash — it cannot happen honestly).
 * Always reads back and verifies the hash before returning the key.
 * @returns {Promise<{ outcome: 'created' | 'exists', key: string, sha256: string }>}
 */
export async function putRawObject(rawObject, options = {}) {
  assertRawObject(rawObject)
  const key = getRawObjectKey(rawObject.sha256)
  const store = getStore(options)
  let outcome = 'created'
  try {
    await store.writeIfVersion(key, rawObject, null, options)
  } catch (error) {
    if (!isVersionConflict(error)) throw error
    outcome = 'exists'
  }
  const stored = await readRawObject(rawObject.sha256, options)
  if (!stored) throw typedError(MANIFEST_RAW_MISSING, `${key}: created / exists but readback returned nothing`)
  if (stored.body !== rawObject.body) throw typedError(RAW_OBJECT_HASH_MISMATCH, `${key}: stored body differs from the attempted body under the same hash`)
  return { outcome, key, sha256: rawObject.sha256 }
}

/** readback + hash verification; `null` when absent */
export async function readRawObject(sha256, options = {}) {
  const key = getRawObjectKey(sha256)
  const result = await getStore(options).readWithVersion(key, options)
  if (!result?.payload) return null
  const stored = assertRawObject(result.payload)
  if (stored.sha256 !== sha256) throw typedError(RAW_OBJECT_HASH_MISMATCH, `${key}: stored sha256 ${stored.sha256} differs from the key`)
  return stored
}

/** current head or `null` */
export async function readManifestHead(locator, options = {}) {
  const key = getManifestHeadKey(locator)
  const result = await getStore(options).readWithVersion(key, options)
  if (!result?.payload) return null
  return { key, head: assertHead(result.payload), versionToken: result.versionToken ?? null }
}

const VERSION_KEY_RE = new RegExp(`^${MANIFEST_PREFIX}/(twse|tpex)/([A-Za-z0-9._-]+)/(\\d{4}-\\d{2}-\\d{2})_(\\d{4}-\\d{2}-\\d{2})/(official|finmind)/v([1-9][0-9]*)\\.json$`, 'u')

/** the `(market, code, periodStart, periodEnd, source, version)` tuple an immutable version key names; null when not one */
export function parseManifestVersionKey(sourceKey) {
  const match = VERSION_KEY_RE.exec(String(sourceKey ?? ''))
  if (!match || !isCalendarDate(match[3]) || !isCalendarDate(match[4])) return null
  return { market: match[1], code: match[2], periodStart: match[3], periodEnd: match[4], source: match[5], version: Number(match[6]) }
}

/**
 * An immutable version, hash-verified against the caller's expectation when given. The
 * payload must name the same `(market, code, period, source, version)` tuple as the key it
 * was read from — a manifest stored under a foreign locator is not that locator's manifest.
 */
export async function readManifestVersion(sourceKey, options = {}) {
  const locator = parseManifestVersionKey(sourceKey)
  if (!locator) throw typedError(MANIFEST_INVALID, `${sourceKey} is not an immutable manifest version key`)
  const result = await getStore(options).readWithVersion(sourceKey, options)
  if (!result?.payload) return null
  const manifest = assertManifest(result.payload)
  for (const [field, expected] of [['market', locator.market], ['code', locator.code], ['periodStart', locator.periodStart], ['periodEnd', locator.periodEnd], ['source', locator.source], ['manifestVersion', locator.version]]) {
    if (manifest[field] !== expected) throw typedError(MANIFEST_INVALID, `${sourceKey}: payload ${field} ${JSON.stringify(manifest[field])} ≠ key ${JSON.stringify(expected)}`)
  }
  const sourceRecordHash = hashRecord(manifest)
  if (options.expectedHash && options.expectedHash !== sourceRecordHash) {
    throw typedError(RAW_OBJECT_HASH_MISMATCH, `${sourceKey}: manifest hash ${sourceRecordHash} ≠ expected ${options.expectedHash}`)
  }
  return { sourceKey, sourceRecordHash, manifest, versionToken: result.versionToken ?? null }
}

/**
 * Publish the next immutable version and move the head (§2.4 v18–v20):
 * 1. every raw key the manifest references must exist and verify (a manifest may not point
 *    at evidence that cannot be replayed), and the caller's `options.replayCoverage`
 *    (REQUIRED — a manifest is not publishable without a replay) must re-derive each
 *    coverage's matched rows from the stored coverage bytes and agree with the manifest's
 *    raw arrays (`{ ok: true }`), so a coverage whose bytes carry a target event cannot be
 *    published as empty;
 * 2. `manifestVersion` must be exactly head.version + 1 (or 1 with no head);
 *    With reuseUnchanged, identical replayed content returns the verified current pin instead.
 * 3. create `v{N}.json` create-only (a second writer racing for the same N loses: conflict);
 * 4. CAS the head from the version token read in step 2 — a head that moved meanwhile is
 *    `manifest_head_conflict` (the immutable version stays; the caller re-reads and republishes
 *    as N+1 if it still wants to).
 * @returns {Promise<{ sourceKey: string, sourceRecordHash: string, version: number }>}
 */
export async function publishManifest(manifest, options = {}) {
  assertManifest(manifest)
  if (typeof options.replayCoverage !== 'function') throw typedError(MANIFEST_INVALID, 'publishManifest requires options.replayCoverage (a manifest is not publishable without a replay)')
  const store = getStore(options)
  const rawKeys = new Set()
  for (const coverage of manifest.coverages) {
    rawKeys.add(coverage.coverageObjectKey)
    for (const key of coverage.rawObjectKeys) rawKeys.add(key)
  }
  /** @type {Map<string, string>} */
  const bodies = new Map()
  for (const key of rawKeys) {
    const sha256 = key.slice(RAW_PREFIX.length + 1, -'.json'.length)
    const stored = await readRawObject(sha256, options)
    if (!stored) throw typedError(MANIFEST_RAW_MISSING, `manifest references ${key} which is not stored`)
    bodies.set(key, stored.body)
  }
  manifest.coverages.forEach((coverage, index) => {
    const verdict = options.replayCoverage(coverage, bodies.get(coverage.coverageObjectKey), coverage.rawObjectKeys.map((key) => bodies.get(key)))
    if (!verdict || verdict.ok !== true) throw typedError(MANIFEST_REPLAY_MISMATCH, `coverages[${index}] (${coverage.family}/${coverage.endpointOrDataset}): replay of the stored coverage bytes disagrees with the manifest (${verdict?.why ?? 'no verdict'})`)
  })
  const current = await readManifestHead(manifest, options)
  const expectedVersion = current ? current.head.version + 1 : 1
  if (manifest.manifestVersion !== expectedVersion) {
    throw typedError(MANIFEST_HEAD_CONFLICT, `manifestVersion must be ${expectedVersion} (head is ${current ? current.head.version : 'absent'}), got ${manifest.manifestVersion}`)
  }
  // A scan is not a correction. Compare all bytes except the proposed version, after
  // replay and the version fence. Never pin the mutable head or trust it without readback.
  if (options.reuseUnchanged && current) {
    const { version, manifestKey, manifestHash } = current.head
    if (hashRecord({ ...manifest, manifestVersion: version }) === manifestHash) {
      if (manifestKey !== getManifestVersionKey(manifest, version))
        throw typedError(MANIFEST_INVALID, 'head does not name the expected manifest version')
      const pinned = await readManifestVersion(manifestKey, { ...options, expectedHash: manifestHash })
      if (!pinned) throw typedError(MANIFEST_RAW_MISSING, `${manifestKey}: head references a missing version`)
      return { sourceKey: manifestKey, sourceRecordHash: manifestHash, version }
    }
  }
  const sourceKey = getManifestVersionKey(manifest, manifest.manifestVersion)
  const sourceRecordHash = hashRecord(manifest)
  try {
    await store.writeIfVersion(sourceKey, manifest, null, options)
  } catch (error) {
    if (!isVersionConflict(error)) throw error
    throw typedError(MANIFEST_HEAD_CONFLICT, `${sourceKey} already exists: another writer published version ${manifest.manifestVersion}`)
  }
  const written = await readManifestVersion(sourceKey, { ...options, expectedHash: sourceRecordHash })
  if (!written) throw typedError(MANIFEST_RAW_MISSING, `${sourceKey}: created but readback returned nothing`)
  const head = { version: manifest.manifestVersion, manifestKey: sourceKey, manifestHash: sourceRecordHash }
  try {
    await store.writeIfVersion(getManifestHeadKey(manifest), head, current ? current.versionToken : null, options)
  } catch (error) {
    if (!isVersionConflict(error)) throw error
    throw typedError(MANIFEST_HEAD_CONFLICT, `head moved while publishing ${sourceKey}; the immutable version is stored, the head was not advanced`)
  }
  return { sourceKey, sourceRecordHash, version: manifest.manifestVersion }
}

export { hashRecord, jcsStringify, sha256Hex }
