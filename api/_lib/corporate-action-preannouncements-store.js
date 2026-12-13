// @ts-check
/**
 * Corporate-action PREANNOUNCEMENT snapshot archive (PR-HPI-2b, decision
 * docs/decisions/2026-09-09-holdings-price-index.md §6 PR-HPI-2b v19–v20).
 *
 * The current-only official tables (TWSE `TWTC9U` / `TWTB7U`, TPEx `pvChgAnn` / `decap`)
 * carry the exact quantity ratio but answer only for "now": they never prove historical
 * coverage. This archive captures them daily so the ratio a preannouncement carried BEFORE
 * an effective date can be replayed later.
 *
 * Canonical layout (v19, the only one):
 * - capture object  `corporate-action-preannouncements/{market}/{table}/{capturedDate}/{contentSha256}.json`
 *   content-addressed, immutable, create-only (the same bytes on the same day are ONE object);
 * - same-day index  `corporate-action-preannouncements/{market}/{table}/{capturedDate}/index.json`
 *   appended by CAS with entries `{ captureSeq, capturedAt, runId, contentSha256, objectKey }`
 *   (`captureSeq` = 4-digit zero-padded position, `objectKey` = the capture key above).
 *   ORDER comes from the index — the CAS commit order — and nothing else: `capturedAt` is
 *   metadata (two writers' clocks are not ordered by who wins the CAS); the content hash is
 *   only identity. An append is idempotent per `(runId, contentSha256)`: a retry of the same
 *   attempt after an ambiguous commit (the CAS landed, the response was lost) finds its own
 *   entry and does not add a second one (Codex R2 on PR-HPI-2b).
 *
 * Crash-safe write order (v20): create (or read back the already-stored) immutable object
 * and verify its hash, THEN CAS-append the index entry. An object no index entry references
 * is a crash orphan: not part of any projection, retryable. An index may never commit an
 * entry whose `objectKey` is missing or fails its hash.
 *
 * Keyspace `corporate_action_preannouncements`, env prefix `CORPORATE_ACTION_PREANNOUNCEMENTS`,
 * remote authority on a `gcs` primary — the same contract as the manifests store.
 */
import { localOnly, supportsConditionalWrite } from './local-authority.js'
import path from 'node:path'
import { createHybridStore } from './hybrid-store.js'
import { sha256Hex } from './jcs.js'

export const CORPORATE_ACTION_PREANNOUNCEMENTS_KEYSPACE = 'corporate_action_preannouncements'
export const CORPORATE_ACTION_PREANNOUNCEMENTS_ENV_PREFIX = 'CORPORATE_ACTION_PREANNOUNCEMENTS'
export const CORPORATE_ACTION_PREANNOUNCEMENTS_AUTHORITY_SOURCE = 'remote'
export const PREANNOUNCEMENT_PREFIX = 'corporate-action-preannouncements'

export const PREANNOUNCEMENT_STORE_NOT_REMOTE = 'preannouncement_store_not_remote'
export const CAPTURE_INVALID = 'preannouncement_capture_invalid'
export const CAPTURE_HASH_MISMATCH = 'preannouncement_capture_hash_mismatch'
export const CAPTURE_INDEX_INVALID = 'preannouncement_index_invalid'
export const CAPTURE_INDEX_CONFLICT = 'preannouncement_index_conflict'
export const CAPTURE_OBJECT_MISSING = 'preannouncement_capture_missing'

/** the current-only tables the archive knows, per market (the table name IS the key segment) */
export const PREANNOUNCEMENT_TABLES = Object.freeze({
  twse: Object.freeze(['TWTC9U', 'TWTB7U']),
  tpex: Object.freeze(['pvChgAnn', 'decap']),
})
export const MARKETS = Object.freeze(Object.keys(PREANNOUNCEMENT_TABLES))

const SHA256_RE = /^[0-9a-f]{64}$/u
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/u
const SEQ_RE = /^\d{4}$/u
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u
const RUN_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/u
const INDEX_KEYS = Object.freeze(['market', 'table', 'capturedDate', 'entries'])
const ENTRY_KEYS = Object.freeze(['captureSeq', 'capturedAt', 'runId', 'contentSha256', 'objectKey'])

function typedError(code, detail) {
  const error = new Error(`[corporate-action-preannouncements] ${detail}`)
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
  if (!isPlainObject(value)) throw typedError(CAPTURE_INDEX_INVALID, `${label} must be an object`)
  const own = Object.keys(value).sort()
  const expected = [...keys].sort()
  if (own.length !== expected.length || own.some((key, index) => key !== expected[index])) {
    throw typedError(CAPTURE_INDEX_INVALID, `${label} keys must be exactly [${expected.join(', ')}], got [${own.join(', ')}]`)
  }
}

/** `{ market, table, capturedDate }` — the only locator shape; the table must be one of the market's */
export function assertLocator(locator) {
  if (!isPlainObject(locator)) throw typedError(CAPTURE_INVALID, 'locator must be an object')
  const { market, table, capturedDate } = locator
  if (!MARKETS.includes(market)) throw typedError(CAPTURE_INVALID, `market must be one of ${MARKETS.join(' | ')}, got ${JSON.stringify(market)}`)
  if (!PREANNOUNCEMENT_TABLES[market].includes(table)) throw typedError(CAPTURE_INVALID, `table ${JSON.stringify(table)} is not a ${market} preannouncement table`)
  if (!DATE_RE.test(String(capturedDate))) throw typedError(CAPTURE_INVALID, `capturedDate must be YYYY-MM-DD, got ${JSON.stringify(capturedDate)}`)
  return { market, table, capturedDate }
}

export function getCaptureDirectory(locator) {
  const { market, table, capturedDate } = assertLocator(locator)
  return `${PREANNOUNCEMENT_PREFIX}/${market}/${table}/${capturedDate}`
}

/** `corporate-action-preannouncements/{market}/{table}/{capturedDate}/{contentSha256}.json` */
export function getCaptureKey(locator, contentSha256) {
  if (!SHA256_RE.test(String(contentSha256))) throw typedError(CAPTURE_INVALID, `contentSha256 must be 64 lowercase hex chars, got ${JSON.stringify(contentSha256)}`)
  return `${getCaptureDirectory(locator)}/${contentSha256}.json`
}

/** `corporate-action-preannouncements/{market}/{table}/{capturedDate}/index.json` */
export function getCaptureIndexKey(locator) {
  return `${getCaptureDirectory(locator)}/index.json`
}

const CAPTURE_KEY_RE = new RegExp(`^${PREANNOUNCEMENT_PREFIX}/(twse|tpex)/([A-Za-z0-9]+)/(\\d{4}-\\d{2}-\\d{2})/([0-9a-f]{64})\\.json$`, 'u')

/** the `(market, table, capturedDate, contentSha256)` a capture key names; null when not one */
export function parseCaptureKey(key) {
  const match = CAPTURE_KEY_RE.exec(String(key ?? ''))
  if (!match) return null
  const locator = { market: match[1], table: match[2], capturedDate: match[3] }
  try {
    assertLocator(locator)
  } catch {
    return null
  }
  return { ...locator, contentSha256: match[4] }
}

export const CAPTURE_CONTENT_TYPES = Object.freeze(['json', 'html', 'text'])

/**
 * The stored shape of a capture: the response bytes as UTF-8 text plus their own hash. The
 * content type is what the bytes ARE (a maintenance page is `html`, not a `json` pretending).
 */
export function buildCapture(body, { contentType = 'json' } = {}) {
  if (typeof body !== 'string' || body.length === 0) throw typedError(CAPTURE_INVALID, 'capture body must be a non-empty string')
  if (!CAPTURE_CONTENT_TYPES.includes(contentType)) throw typedError(CAPTURE_INVALID, `capture contentType must be one of ${CAPTURE_CONTENT_TYPES.join(' | ')}, got ${JSON.stringify(contentType)}`)
  return Object.freeze({ sha256: sha256Hex(body), contentType, body })
}

/** what a response body is: JSON that parses, otherwise html when it looks like markup, otherwise text */
export function sniffContentType(body) {
  try {
    JSON.parse(body)
    return 'json'
  } catch {
    return /<\s*(?:!doctype|html|body|table)\b/iu.test(String(body)) ? 'html' : 'text'
  }
}

export function assertCapture(value) {
  if (!isPlainObject(value)) throw typedError(CAPTURE_INVALID, 'capture must be an object')
  const own = Object.keys(value).sort()
  if (own.join(',') !== 'body,contentType,sha256') throw typedError(CAPTURE_INVALID, `capture keys must be exactly [body, contentType, sha256], got [${own.join(', ')}]`)
  if (typeof value.body !== 'string' || value.body.length === 0) throw typedError(CAPTURE_INVALID, 'capture body must be a non-empty string')
  if (!CAPTURE_CONTENT_TYPES.includes(value.contentType)) throw typedError(CAPTURE_INVALID, `capture contentType must be one of ${CAPTURE_CONTENT_TYPES.join(' | ')}`)
  if (sha256Hex(value.body) !== value.sha256) throw typedError(CAPTURE_HASH_MISMATCH, `capture sha256 ${value.sha256} does not match its body`)
  return value
}

/** exact index grammar: consecutive 4-digit `captureSeq` from 0001, each `objectKey` = the capture key of its hash */
export function assertCaptureIndex(index) {
  exactKeys(index, INDEX_KEYS, 'index')
  const locator = assertLocator({ market: index.market, table: index.table, capturedDate: index.capturedDate })
  if (!Array.isArray(index.entries)) throw typedError(CAPTURE_INDEX_INVALID, 'index.entries must be an array')
  index.entries.forEach((entry, position) => {
    const label = `index.entries[${position}]`
    exactKeys(entry, ENTRY_KEYS, label)
    if (!SEQ_RE.test(String(entry.captureSeq)) || Number(entry.captureSeq) !== position + 1) throw typedError(CAPTURE_INDEX_INVALID, `${label}.captureSeq must be ${String(position + 1).padStart(4, '0')}`)
    if (!ISO_DATETIME_RE.test(String(entry.capturedAt))) throw typedError(CAPTURE_INDEX_INVALID, `${label}.capturedAt must be an ISO UTC datetime`)
    if (!RUN_ID_RE.test(String(entry.runId))) throw typedError(CAPTURE_INDEX_INVALID, `${label}.runId must be a short identifier`)
    if (!SHA256_RE.test(String(entry.contentSha256))) throw typedError(CAPTURE_INDEX_INVALID, `${label}.contentSha256 must be sha256 hex`)
    if (entry.objectKey !== getCaptureKey(locator, entry.contentSha256)) throw typedError(CAPTURE_INDEX_INVALID, `${label}.objectKey must be the capture key of its contentSha256 under this index`)
    // no monotonic `capturedAt`: the CAS decides the order, a later clock may legitimately commit first
  })
  return index
}

function assertStoredPayload(payload, descriptor) {
  const key = String(descriptor?.key || '')
  if (key.endsWith('/index.json')) return assertCaptureIndex(payload)
  return assertCapture(payload)
}

function resolveLocalPath(key) {
  const root = process.env.STORAGE_LOCAL_DATA_DIR || path.join(process.cwd(), 'data')
  return path.join(root, 'corporate-actions', String(key || '').replace(/^\/+/u, ''))
}

function createNotRemoteError(detail) {
  return typedError(PREANNOUNCEMENT_STORE_NOT_REMOTE, detail)
}

/**
 * Build the store — remote authority on a gcs primary, refused at construction otherwise
 * (a local-authority `writeIfVersion` is a process lock, not a generation-0 CAS).
 * @param {{ authoritySource?: string, env?: NodeJS.ProcessEnv, createHybridStoreImpl?: typeof createHybridStore }} [options]
 */
export function createCorporateActionPreannouncementsStore({
  authoritySource = CORPORATE_ACTION_PREANNOUNCEMENTS_AUTHORITY_SOURCE,
  env = process.env,
  createHybridStoreImpl = createHybridStore,
} = {}) {
  if (authoritySource !== 'remote') throw createNotRemoteError(`authoritySource must be 'remote', got '${authoritySource}'`)
  const configuredPrimary = String(env[`STORAGE_PRIMARY_${CORPORATE_ACTION_PREANNOUNCEMENTS_ENV_PREFIX}`] || '').trim().toLowerCase()
  if (configuredPrimary && configuredPrimary !== 'gcs' && !(configuredPrimary === 'local' && localOnly(env))) {
    throw createNotRemoteError(`STORAGE_PRIMARY_${CORPORATE_ACTION_PREANNOUNCEMENTS_ENV_PREFIX} must be gcs (or unset) outside SSD mode, got '${configuredPrimary}'`)
  }
  return createHybridStoreImpl({
    keyspaceId: CORPORATE_ACTION_PREANNOUNCEMENTS_KEYSPACE,
    loggerPrefix: 'corporate-action-preannouncements-store',
    envPrefix: CORPORATE_ACTION_PREANNOUNCEMENTS_ENV_PREFIX,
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
  const store = options.store || defaultStore || (defaultStore = createCorporateActionPreannouncementsStore())
  const policy = typeof store?.resolveStoragePolicy === 'function' ? store.resolveStoragePolicy(options) : null
  if (!policy) throw createNotRemoteError('store cannot report its effective storage policy')
  if (!supportsConditionalWrite(policy.primary)) {
    throw createNotRemoteError(`effective storage primary must be gcs outside SSD mode, got '${policy.primary || 'unknown'}' (${policy.source || 'policy'})`)
  }
  return store
}

/** Test seam: forget the lazily built default store. */
export function __resetCorporateActionPreannouncementsStoreForTest() {
  defaultStore = null
}

function isVersionConflict(error) {
  return error?.code === 'VERSION_CONFLICT' || error?.name === 'VersionConflictError'
}

/**
 * Step 1 of the write order: create the immutable capture object (the same bytes on the
 * same day are a noop: `exists`), then read it back and verify the hash. A key collision
 * with different bytes is a storage error (the key IS the hash).
 * @returns {Promise<{ outcome: 'created' | 'exists', objectKey: string, contentSha256: string }>}
 */
export async function putCapture(locator, capture, options = {}) {
  assertCapture(capture)
  const objectKey = getCaptureKey(locator, capture.sha256)
  const store = getStore(options)
  let outcome = 'created'
  try {
    await store.writeIfVersion(objectKey, capture, null, options)
  } catch (error) {
    if (!isVersionConflict(error)) throw error
    outcome = 'exists'
  }
  // readback verifies sha256(body) === stored.sha256 === the key's hash, which is what pins the stored
  // body to the attempted one (a separate body comparison here was a dominated check: ledger m06)
  const stored = await readCapture(locator, capture.sha256, options)
  if (!stored) throw typedError(CAPTURE_OBJECT_MISSING, `${objectKey}: created / exists but readback returned nothing`)
  return { outcome, objectKey, contentSha256: capture.sha256 }
}

/** readback + hash verification; `null` when absent */
export async function readCapture(locator, contentSha256, options = {}) {
  const objectKey = getCaptureKey(locator, contentSha256)
  const result = await getStore(options).readWithVersion(objectKey, options)
  if (!result?.payload) return null
  const stored = assertCapture(result.payload)
  if (stored.sha256 !== contentSha256) throw typedError(CAPTURE_HASH_MISMATCH, `${objectKey}: stored sha256 ${stored.sha256} differs from the key`)
  return stored
}

/** the same-day index with its CAS token; `null` when no capture was committed that day */
export async function readCaptureIndex(locator, options = {}) {
  const key = getCaptureIndexKey(locator)
  const result = await getStore(options).readWithVersion(key, options)
  if (!result?.payload) return null
  return { key, index: assertCaptureIndex(result.payload), versionToken: result.versionToken ?? null }
}

/**
 * Step 2 of the write order: CAS-append one entry for an object that is ALREADY stored and
 * verifies (an entry may never point at a missing or mismatched object). A concurrent
 * append moves the index: `preannouncement_index_conflict` — the caller re-reads and retries.
 * @param {{ market: string, table: string, capturedDate: string }} locator
 * @param {{ capturedAt: string, runId: string, contentSha256: string }} entry
 * @returns {Promise<{ entry: any, index: any, indexKey: string }>}
 */
export async function appendCaptureIndexEntry(locator, { capturedAt, runId, contentSha256 }, options = {}) {
  const loc = assertLocator(locator)
  const stored = await readCapture(loc, contentSha256, options)
  if (!stored) throw typedError(CAPTURE_OBJECT_MISSING, `${getCaptureKey(loc, contentSha256)} is not stored: the index may not reference it`)
  const current = await readCaptureIndex(loc, options)
  const entries = current ? [...current.index.entries] : []
  // idempotent per attempt: the same (runId, contentSha256) already committed — an ambiguous commit
  // (CAS landed, response lost) retried by the same attempt must not become a second entry
  const existing = entries.find((candidate) => candidate.runId === runId && candidate.contentSha256 === contentSha256)
  if (existing) return { entry: existing, index: current.index, indexKey: getCaptureIndexKey(loc), reused: true }
  const entry = {
    captureSeq: String(entries.length + 1).padStart(4, '0'),
    capturedAt,
    runId,
    contentSha256,
    objectKey: getCaptureKey(loc, contentSha256),
  }
  const index = assertCaptureIndex({ ...loc, entries: [...entries, entry] })
  const indexKey = getCaptureIndexKey(loc)
  try {
    await getStore(options).writeIfVersion(indexKey, index, current ? current.versionToken : null, options)
  } catch (error) {
    if (!isVersionConflict(error)) throw error
    throw typedError(CAPTURE_INDEX_CONFLICT, `${indexKey} moved while appending ${entry.captureSeq}; re-read and retry`)
  }
  return { entry, index, indexKey, reused: false }
}

/**
 * The whole write order for one capture: object first (crash after this step leaves a
 * retryable orphan), index entry second; a CAS conflict is retried from a fresh read.
 * @returns {Promise<{ outcome: 'created' | 'exists', entry: any, objectKey: string }>}
 */
export async function recordCapture(locator, body, { capturedAt, runId, contentType = 'json', maxAttempts = 3 } = {}, options = {}) {
  const capture = buildCapture(body, { contentType })
  const put = await putCapture(locator, capture, options)
  let lastError = null
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const appended = await appendCaptureIndexEntry(locator, { capturedAt, runId, contentSha256: capture.sha256 }, options)
      return { outcome: put.outcome, entry: appended.entry, objectKey: put.objectKey, reused: appended.reused }
    } catch (error) {
      if (error?.code !== CAPTURE_INDEX_CONFLICT) throw error
      lastError = error
    }
  }
  throw lastError
}

/**
 * Every committed capture of one day, in index order, with its verified bytes. An index
 * entry whose object is missing or fails its hash is corruption (the write order forbids
 * it): the whole read fails closed.
 * @returns {Promise<Array<{ entry: any, body: string }>>}
 */
export async function listCommittedCaptures(locator, options = {}) {
  const current = await readCaptureIndex(locator, options)
  if (!current) return []
  const out = []
  for (const entry of current.index.entries) {
    const stored = await readCapture(locator, entry.contentSha256, options)
    if (!stored) throw typedError(CAPTURE_OBJECT_MISSING, `${entry.objectKey} is referenced by ${current.key} but not stored`)
    out.push({ entry, body: stored.body })
  }
  return out
}

export { sha256Hex }
