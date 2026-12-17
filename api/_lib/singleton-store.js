import { localOnly, SSD_POLICY } from './local-authority.js'
import { withLocalWriteLock } from './local-write-lock.js'
import { blobGet, blobHead, blobList, blobPut } from './vercel-blob-store.js'
import path from 'node:path'
import { withUpstreamTimeout, raceDeadline, UPSTREAM_FETCH_TIMEOUT_MS } from './upstream-timeout.js'
import {
  RemoteCorruptError,
  createStoredNullPayloadError,
  createRemoteCorruptError,
  isRemoteParseFailure,
} from './store-read-errors.js'

export { RemoteCorruptError }

import { getPrivateBlobToken } from './blob-tokens.js'
import { gcsHead, gcsListPrefix, gcsRead, gcsWrite, gcsWriteIfGeneration } from './gcs-storage.js'
import {
  createLocalCorruptError,
  createNestedDataPathResolver,
  headLocalFile,
  listLocalFiles,
  readTextFileWithVersion,
  writeTextFile,
} from './local-json-store.js'
import { extractBlobPathname } from './signed-url.js'
import {
  appendStorageDivergenceMetric,
  bufferToUtf8,
  defaultScheduleBackgroundTask,
  sha256,
  stableJsonStringify,
} from './storage-divergence-log.js'
import { resolveStorageLocalDataDir } from './local-data-root.js'
import { isProductionRuntimeEnv } from './runtime-env.js'

export const DEFAULT_PRIMARY_STORE = 'vercel'
export const PRIMARY_STORES = new Set(['vercel', 'gcs', 'local'])
export const PRIMARY_STORE_NOT_CONFIGURED_CODE = 'STORAGE_PRIMARY_NOT_CONFIGURED'
const PRIMARY_STORE_ERROR_MESSAGE = '"vercel", "gcs", or "local"'
const DEFAULT_SHADOW_SAMPLE_SIZE = 5

function getPublicBlobToken() {
  return String(process.env.PUB_BLOB_READ_WRITE_TOKEN || '').trim()
}

export function createPrimaryStoreNotConfiguredError(envName, loggerPrefix = 'singleton-store') {
  const error = new Error(
    `[${loggerPrefix}] ${envName || 'STORAGE_PRIMARY'} must be explicitly configured (${PRIMARY_STORE_ERROR_MESSAGE}) in production; refusing silent fallback to "vercel"`
  )
  error.name = 'PrimaryStoreNotConfiguredError'
  error.code = PRIMARY_STORE_NOT_CONFIGURED_CODE
  return error
}

export function parsePrimaryStore(
  value,
  { envName, fallback = DEFAULT_PRIMARY_STORE, loggerPrefix = 'singleton-store' } = {}
) {
  const candidate = String(value || '').trim()
  if (!candidate) {
    if (!fallback || (isProductionRuntimeEnv(process.env) && fallback === 'vercel')) {
      throw createPrimaryStoreNotConfiguredError(envName, loggerPrefix)
    }
    return fallback
  }
  if (PRIMARY_STORES.has(candidate)) return candidate
  throw new Error(
    `[${loggerPrefix}] ${envName} must be ${PRIMARY_STORE_ERROR_MESSAGE}; received "${candidate}"`
  )
}

export function parseShadowToggle(
  value,
  { envName, fallback = false, loggerPrefix = 'singleton-store' } = {}
) {
  const candidate = String(value || '')
    .trim()
    .toLowerCase()
  if (!candidate) return fallback
  if (candidate === 'true') return true
  if (candidate === 'false') return false
  throw new Error(
    `[${loggerPrefix}] ${envName} must be "true" or "false"; received "${String(value)}"`
  )
}

export function normalizeStoragePolicy(
  policy,
  {
    source = 'storage policy',
    fallback = DEFAULT_PRIMARY_STORE,
    loggerPrefix = 'singleton-store',
  } = {}
) {
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) {
    throw new Error(`[${loggerPrefix}] ${source} must be an object`)
  }

  return {
    primary: parsePrimaryStore(policy.primary, {
      envName: `${source}.primary`,
      fallback,
      loggerPrefix,
    }),
    shadowRead:
      typeof policy.shadowRead === 'boolean'
        ? policy.shadowRead
        : parseShadowToggle(policy.shadowRead, {
            envName: `${source}.shadowRead`,
            fallback: false,
            loggerPrefix,
          }),
    shadowWrite:
      typeof policy.shadowWrite === 'boolean'
        ? policy.shadowWrite
        : parseShadowToggle(policy.shadowWrite, {
            envName: `${source}.shadowWrite`,
            fallback: false,
            loggerPrefix,
          }),
  }
}

export function createEnvStoragePolicyResolver({
  envPrefix,
  fallback = DEFAULT_PRIMARY_STORE,
  loggerPrefix = 'singleton-store',
}) {
  const normalizedEnvPrefix = String(envPrefix || '').trim()
  if (!normalizedEnvPrefix) {
    throw new Error(`[${loggerPrefix}] envPrefix is required`)
  }

  return function resolveStoragePolicy(_descriptor, options = {}) {
    if (localOnly()) return SSD_POLICY
    if (options.storagePolicyOverride) {
      return normalizeStoragePolicy(options.storagePolicyOverride, {
        source: 'options.storagePolicyOverride',
        fallback,
        loggerPrefix,
      })
    }

    return {
      primary: parsePrimaryStore(process.env[`STORAGE_PRIMARY_${normalizedEnvPrefix}`], {
        envName: `STORAGE_PRIMARY_${normalizedEnvPrefix}`,
        fallback,
        loggerPrefix,
      }),
      shadowRead: parseShadowToggle(process.env[`STORAGE_SHADOW_READ_${normalizedEnvPrefix}`], {
        envName: `STORAGE_SHADOW_READ_${normalizedEnvPrefix}`,
        fallback: false,
        loggerPrefix,
      }),
      shadowWrite: parseShadowToggle(process.env[`STORAGE_SHADOW_WRITE_${normalizedEnvPrefix}`], {
        envName: `STORAGE_SHADOW_WRITE_${normalizedEnvPrefix}`,
        fallback: false,
        loggerPrefix,
      }),
    }
  }
}

function getBucketName(bucketClass) {
  switch (bucketClass) {
    case 'public':
      return String(process.env.GCS_BUCKET_PUBLIC || '').trim()
    case 'archive':
      return String(process.env.GCS_BUCKET_ARCHIVE || '').trim()
    case 'private':
    default:
      return String(process.env.GCS_BUCKET_PRIVATE || '').trim()
  }
}

function resolveShadowBackendName(primary) {
  return primary === 'gcs' ? 'vercel' : 'gcs'
}

function resolvePrimaryAndShadow(policy, operation) {
  const shadowEnabled = operation === 'read' ? policy.shadowRead : policy.shadowWrite
  return {
    primary: policy.primary,
    shadow: shadowEnabled ? resolveShadowBackendName(policy.primary) : null,
  }
}

function resolveVercelToken(access, override) {
  const normalizedOverride = String(override || '').trim()
  if (normalizedOverride) return normalizedOverride
  return access === 'public' ? getPublicBlobToken() : getPrivateBlobToken()
}

function resolveLocalDataDir(options = {}) {
  return String(options.localDataDir || '').trim() || resolveStorageLocalDataDir()
}

function resolveLocalFilePath(descriptor, options = {}) {
  return createNestedDataPathResolver(resolveLocalDataDir(options))(descriptor.vercelKey)
}

async function readLocalObject(descriptor, options = {}) {
  const filePath = resolveLocalFilePath(descriptor, options)
  const loggerPrefix = options.loggerPrefix || descriptor.keyspace || 'singleton-store'
  const localResult = await readTextFileWithVersion(filePath, {
    logger: options.logger || console,
    loggerPrefix,
  })
  if (!localResult) return null

  let body
  try {
    body = parseStoredBody(localResult.rawBody, descriptor, loggerPrefix)
  } catch (error) {
    throw createLocalCorruptError(filePath, error, loggerPrefix)
  }

  return {
    body,
    rawBody: localResult.rawBody,
    comparableText: resolveComparableText(body, descriptor),
    versionToken: localResult.versionToken,
  }
}

async function writeLocalObject(descriptor, payload, options = {}) {
  return writeTextFile(
    resolveLocalFilePath(descriptor, options),
    serializePayload(payload, descriptor),
    {
      logger: options.logger || console,
      loggerPrefix: options.loggerPrefix || descriptor.keyspace || 'singleton-store',
    }
  )
}

async function headLocalObject(descriptor, options = {}) {
  return headLocalFile(resolveLocalFilePath(descriptor, options), {
    key: descriptor.vercelKey,
    pathname: descriptor.vercelKey,
    contentType: descriptor.contentType,
    source: 'local',
  })
}

async function listLocalObjects(descriptor, options = {}) {
  return listLocalFiles(resolveLocalDataDir(options), {
    prefix: descriptor.vercelPrefix || descriptor.prefix || '',
    matcher: descriptor.matcher || descriptor.matchKey,
    contentType: descriptor.contentType,
    source: 'local',
    loggerPrefix: options.loggerPrefix || descriptor.keyspace || 'singleton-store',
  })
}

async function readPublicBlobTextViaList(
  key,
  {
    token,
    fetchImpl = fetch,
    listImpl = blobList,
    errorLabel = 'singleton-store',
    loggerPrefix = 'singleton-store',
  } = {}
) {
  const resolvedToken = resolveVercelToken('public', token)
  if (!resolvedToken) {
    throw new Error(`PUB_BLOB_READ_WRITE_TOKEN is required for public ${errorLabel} reads`)
  }

  // raceDeadline (not just an abortSignal): @vercel/blob list retries a TimeoutError ~1000s, so only abandoning
  // the promise bounds a stalled list before it can hang a cron that reads through this path.
  const { blobs } = await raceDeadline(
    listImpl({ prefix: key, limit: 1, token: resolvedToken }),
    UPSTREAM_FETCH_TIMEOUT_MS,
    `public list ${key}`
  )
  if (!Array.isArray(blobs) || blobs.length === 0) return null

  const response = await fetchImpl(blobs[0].url, withUpstreamTimeout())
  if (!response?.ok) {
    throw new Error(`public ${errorLabel} read failed (${response?.status || 'unknown'})`)
  }

  if (typeof response.text === 'function') return response.text()
  if (typeof response.json === 'function') {
    // json()-only responses parse before parseRemoteStoredBody ever sees the
    // bytes, so this boundary must type the failure itself (#1080 R2).
    let parsed
    try {
      parsed = await response.json()
    } catch (error) {
      // Only a parse failure is content corruption; a transport failure raised
      // while reading the body keeps its own identity (Codex R4 on #1108).
      if (isRemoteParseFailure(error)) {
        throw createRemoteCorruptError('vercel', key, error, loggerPrefix)
      }
      throw error
    }
    if (parsed === null) {
      throw createRemoteCorruptError(
        'vercel',
        key,
        createStoredNullPayloadError(key, loggerPrefix),
        loggerPrefix
      )
    }
    return JSON.stringify(parsed)
  }

  throw new Error(`public ${errorLabel} response did not expose text() or json()`)
}

async function readVercelBlobText(
  descriptor,
  {
    token,
    getImpl = blobGet,
    fetchImpl = fetch,
    listImpl = blobList,
    errorLabel = 'singleton-store',
    loggerPrefix = errorLabel,
  } = {}
) {
  if (descriptor.readMethod === 'list-fetch') {
    return readPublicBlobTextViaList(descriptor.vercelKey, {
      token,
      fetchImpl,
      listImpl,
      errorLabel,
      loggerPrefix,
    })
  }

  const resolvedToken = resolveVercelToken(descriptor.access, token)
  if (!resolvedToken) {
    throw new Error(
      descriptor.access === 'public'
        ? `PUB_BLOB_READ_WRITE_TOKEN is required for public ${errorLabel} reads`
        : `BLOB_READ_WRITE_TOKEN is required for private ${errorLabel} reads`
    )
  }

  try {
    const blobResult = await getImpl(descriptor.vercelKey, {
      access: descriptor.access,
      token: resolvedToken,
      ...(descriptor.useCache === undefined ? {} : { useCache: descriptor.useCache }),
    })
    if (!blobResult) return null
    return new Response(blobResult.stream).text()
  } catch (error) {
    if (error?.name === 'BlobNotFoundError') return null
    throw error
  }
}

// Backend-aware wrap (Codex R14 on #1108): an injected `localBackend` is the local
// lane, so its parse failures are LOCAL_CORRUPT (same shape as readLocalObject),
// never a RemoteCorruptError wearing `backend: 'local'`. Used for both a
// backend-thrown parse error and a returned corrupt / null body.
function createCorruptErrorForBackend(storeName, descriptor, cause, loggerPrefix, options = {}) {
  if (storeName === 'local') {
    return createLocalCorruptError(resolveLocalFilePath(descriptor, options), cause, loggerPrefix)
  }
  return createRemoteCorruptError(storeName, descriptor.key, cause, loggerPrefix)
}

function parseStoredBody(rawBody, descriptor, loggerPrefix = 'singleton-store') {
  if (descriptor.format === 'text') return rawBody
  const parsed = JSON.parse(rawBody)
  if (parsed === null) throw createStoredNullPayloadError(descriptor.key, loggerPrefix)
  return parsed
}

function parseRemoteStoredBody(rawBody, descriptor, storeName, loggerPrefix, options = {}) {
  try {
    return parseStoredBody(rawBody, descriptor, loggerPrefix)
  } catch (error) {
    throw createCorruptErrorForBackend(storeName, descriptor, error, loggerPrefix, options)
  }
}

function resolveComparableText(value, descriptor) {
  if (value == null) return null
  if (descriptor.format === 'text') return String(value)
  return stableJsonStringify(value)
}

function normalizeReadResult(
  rawResult,
  descriptor,
  storeName = 'remote',
  loggerPrefix,
  options = {}
) {
  if (!rawResult) return null

  if (Object.prototype.hasOwnProperty.call(rawResult, 'rawBody')) {
    // A pre-parsed result is only trusted for its bytes: the body is re-derived
    // from `rawBody` so a backend handing over `{ rawBody: 'null', body: null }`
    // cannot smuggle a clean miss past the corrupt check (#1080 R2).
    const rawBody =
      typeof rawResult.rawBody === 'string' ? rawResult.rawBody : bufferToUtf8(rawResult.rawBody)
    const body = parseRemoteStoredBody(rawBody, descriptor, storeName, loggerPrefix, options)
    return {
      ...rawResult,
      rawBody,
      body,
      comparableText: resolveComparableText(body, descriptor),
    }
  }

  const rawBody = bufferToUtf8(rawResult.body)
  const body = parseRemoteStoredBody(rawBody, descriptor, storeName, loggerPrefix, options)
  return {
    ...rawResult,
    rawBody,
    body,
    comparableText: resolveComparableText(body, descriptor),
  }
}

function serializePayload(payload, descriptor) {
  if (descriptor.format === 'text') return String(payload ?? '')
  return JSON.stringify(payload, null, 2)
}

function createInvalidPayloadError(key, loggerPrefix) {
  const error = new Error(`[${loggerPrefix}] InvalidPayload for ${key}`)
  error.name = 'InvalidPayload'
  error.code = 'INVALID_PAYLOAD'
  return error
}

function classifyShadowRead(primaryResult, shadowResult) {
  if (!primaryResult && !shadowResult) {
    return { matches: true, result: 'match', primaryHash: null, shadowHash: null }
  }

  if (!primaryResult && shadowResult) {
    return {
      matches: false,
      result: 'primary-miss-shadow-hit',
      primaryHash: null,
      shadowHash: sha256(shadowResult.comparableText),
    }
  }

  if (primaryResult && !shadowResult) {
    return {
      matches: false,
      result: 'shadow-miss',
      primaryHash: sha256(primaryResult.comparableText),
      shadowHash: null,
    }
  }

  const primaryHash = sha256(primaryResult.comparableText)
  const shadowHash = sha256(shadowResult.comparableText)

  return {
    matches: primaryHash === shadowHash,
    result: primaryHash === shadowHash ? 'match' : 'mismatch',
    primaryHash,
    shadowHash,
  }
}

function resolveListedItemKey(item) {
  if (!item || typeof item !== 'object') return null

  const candidate =
    String(item.key || '').trim() ||
    String(item.pathname || '').trim() ||
    String(item.url || '').trim()

  return candidate ? extractBlobPathname(candidate) : null
}

function normalizeListedKeys(items = []) {
  return Array.from(
    new Set(
      (Array.isArray(items) ? items : []).map((item) => resolveListedItemKey(item)).filter(Boolean)
    )
  ).sort((left, right) => left.localeCompare(right))
}

function resolveShadowSampleSize(value = process.env.STORAGE_SHADOW_SAMPLE_SIZE) {
  if (value == null || value === '') return DEFAULT_SHADOW_SAMPLE_SIZE

  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric < 0) return DEFAULT_SHADOW_SAMPLE_SIZE
  return Math.trunc(numeric)
}

function pickSampleKeys(keys = [], sampleSize, randomImpl = Math.random) {
  if (sampleSize <= 0) return []

  const remaining = Array.from(
    new Set(
      (Array.isArray(keys) ? keys : []).map((key) => String(key || '').trim()).filter(Boolean)
    )
  )
  const samples = []

  while (remaining.length > 0 && samples.length < sampleSize) {
    const index = Math.max(
      0,
      Math.min(remaining.length - 1, Math.floor(randomImpl() * remaining.length))
    )
    samples.push(remaining.splice(index, 1)[0])
  }

  return samples.sort((left, right) => left.localeCompare(right))
}

function classifyShadowList(primaryItems, shadowItems) {
  const primaryKeys = normalizeListedKeys(primaryItems)
  const shadowKeys = normalizeListedKeys(shadowItems)
  const shadowKeySet = new Set(shadowKeys)
  const primaryKeySet = new Set(primaryKeys)
  const primaryOnlyKeys = primaryKeys.filter((key) => !shadowKeySet.has(key))
  const shadowOnlyKeys = shadowKeys.filter((key) => !primaryKeySet.has(key))
  const sharedKeys = primaryKeys.filter((key) => shadowKeySet.has(key))
  const matches = primaryOnlyKeys.length === 0 && shadowOnlyKeys.length === 0

  let result = 'match'
  if (!matches) {
    result =
      shadowOnlyKeys.length > 0 && primaryOnlyKeys.length === 0
        ? 'primary-missing-keys'
        : primaryOnlyKeys.length > 0 && shadowOnlyKeys.length === 0
          ? 'shadow-missing-keys'
          : 'inventory-mismatch'
  }

  return {
    matches,
    result,
    primaryCount: primaryKeys.length,
    shadowCount: shadowKeys.length,
    primaryOnlyKeys,
    shadowOnlyKeys,
    sharedKeys,
  }
}

function normalizeDescriptor(descriptor, keyspaceId) {
  if (!descriptor || typeof descriptor !== 'object' || Array.isArray(descriptor)) {
    throw new Error('[singleton-store] descriptor must be an object')
  }

  const vercelKey = String(descriptor.vercelKey || descriptor.key || '').trim()
  const gcsKey = String(descriptor.gcsKey || descriptor.key || vercelKey).trim()
  if (!vercelKey || !gcsKey) throw new Error('[singleton-store] descriptor key is required')

  const access = String(descriptor.access || '').trim() || 'private'
  const bucketClass = String(descriptor.bucketClass || access || 'private').trim()
  const prefix = String(descriptor.prefix || descriptor.vercelPrefix || '').trim() || null

  return {
    ...descriptor,
    keyspace: String(descriptor.keyspace || keyspaceId || '').trim() || keyspaceId,
    key: vercelKey,
    vercelKey,
    gcsKey,
    access,
    format: descriptor.format === 'text' ? 'text' : 'json',
    bucketClass,
    bucketName: String(descriptor.bucketName || '').trim() || getBucketName(bucketClass),
    contentType:
      String(descriptor.contentType || '').trim() ||
      (descriptor.format === 'text' ? 'text/plain; charset=utf-8' : 'application/json'),
    cacheControl:
      String(descriptor.cacheControl || '').trim() ||
      (access === 'public' ? 'public, max-age=0, must-revalidate' : 'no-store'),
    readMethod: descriptor.readMethod === 'list-fetch' ? 'list-fetch' : 'get',
    useCache: descriptor.useCache,
    prefix,
    vercelPrefix: String(descriptor.vercelPrefix || prefix || '').trim() || null,
    gcsPrefix: String(descriptor.gcsPrefix || prefix || '').trim() || null,
  }
}

function buildDescriptorResolver({
  keyspaceId,
  resolveDescriptor,
  vercelKey,
  gcsKey,
  access = 'private',
  bucketClass = access,
  contentType,
  cacheControl,
  format = 'json',
  readMethod = 'get',
  useCache,
  resolveListDescriptor,
}) {
  const descriptorFactory =
    typeof resolveDescriptor === 'function'
      ? resolveDescriptor
      : (params) => ({
          keyspace: keyspaceId,
          vercelKey: typeof vercelKey === 'function' ? vercelKey(params) : vercelKey,
          gcsKey:
            typeof gcsKey === 'function'
              ? gcsKey(params)
              : gcsKey || (typeof vercelKey === 'function' ? vercelKey(params) : vercelKey),
          access,
          bucketClass,
          contentType,
          cacheControl,
          format,
          readMethod,
          useCache,
        })

  const listDescriptorFactory =
    typeof resolveListDescriptor === 'function' ? resolveListDescriptor : null

  return {
    resolve(params) {
      return normalizeDescriptor(descriptorFactory(params), keyspaceId)
    },
    resolveList(params) {
      if (!listDescriptorFactory) return null
      return normalizeDescriptor(listDescriptorFactory(params), keyspaceId)
    },
  }
}

function getInjectedBackend(storeName, options = {}) {
  if (storeName === 'gcs') return options.gcsBackend || null
  if (storeName === 'local') return options.localBackend || null
  return options.vercelBackend || null
}

async function readFromStore(storeName, descriptor, options = {}) {
  const loggerPrefix = options.loggerPrefix || descriptor.keyspace || 'singleton-store'
  const backend = getInjectedBackend(storeName, options)
  if (backend?.read) {
    let rawResult
    try {
      rawResult = await backend.read(descriptor, options)
    } catch (error) {
      // A backend that parses on its own side reports content failures the same
      // way this store does; transport failures pass through untouched.
      if (isRemoteParseFailure(error)) {
        throw createCorruptErrorForBackend(storeName, descriptor, error, loggerPrefix, options)
      }
      throw error
    }
    return normalizeReadResult(rawResult, descriptor, storeName, loggerPrefix, options)
  }

  if (storeName === 'local') {
    return readLocalObject(descriptor, options)
  }

  if (storeName === 'gcs') {
    if (!descriptor.bucketName) {
      throw new Error(`GCS bucket is required for ${descriptor.keyspace} reads`)
    }
    return normalizeReadResult(
      await (options.gcsReadImpl || gcsRead)(descriptor.bucketName, descriptor.gcsKey),
      descriptor,
      storeName,
      loggerPrefix
    )
  }

  const rawBody = await readVercelBlobText(descriptor, {
    token: options.token,
    getImpl: options.getImpl,
    fetchImpl: options.fetchImpl,
    listImpl: options.listImpl,
    errorLabel: descriptor.keyspace,
    loggerPrefix,
  })
  if (rawBody == null) return null
  const body = parseRemoteStoredBody(rawBody, descriptor, storeName, loggerPrefix)
  return {
    body,
    rawBody,
    comparableText: resolveComparableText(body, descriptor),
  }
}

async function writeToStore(storeName, descriptor, payload, options = {}) {
  const backend = getInjectedBackend(storeName, options)
  if (backend?.write) {
    return backend.write(descriptor, payload, options)
  }

  if (storeName === 'local') {
    if (localOnly())
      return withLocalWriteLock(resolveLocalFilePath(descriptor, options), () =>
        writeLocalObject(descriptor, payload, options)
      )
    return writeLocalObject(descriptor, payload, options)
  }

  const rawBody = serializePayload(payload, descriptor)

  if (storeName === 'gcs') {
    if (!descriptor.bucketName) {
      throw new Error(`GCS bucket is required for ${descriptor.keyspace} writes`)
    }
    return (options.gcsWriteImpl || gcsWrite)(descriptor.bucketName, descriptor.gcsKey, rawBody, {
      contentType: descriptor.contentType,
      cacheControl: descriptor.cacheControl,
      public: descriptor.access === 'public',
    })
  }

  const resolvedToken = resolveVercelToken(descriptor.access, options.token)
  if (!resolvedToken) {
    throw new Error(
      descriptor.access === 'public'
        ? `PUB_BLOB_READ_WRITE_TOKEN is required for public ${descriptor.keyspace} writes`
        : `BLOB_READ_WRITE_TOKEN is required for private ${descriptor.keyspace} writes`
    )
  }

  return (options.putImpl || blobPut)(descriptor.vercelKey, rawBody, {
    token: resolvedToken,
    addRandomSuffix: false,
    allowOverwrite: true,
    access: descriptor.access,
    contentType: descriptor.contentType,
    cacheControl: descriptor.cacheControl,
  })
}

// GCS uses a numeric object generation as its version. A null/empty token means "expect no object yet"
// (ifGenerationMatch: 0 → create-only), which the CAS retry loop upgrades to a real generation on conflict.
function parseGcsGeneration(versionToken) {
  if (versionToken == null || String(versionToken).trim() === '') return 0
  const generation = Number(versionToken)
  if (!Number.isFinite(generation) || generation < 0) {
    throw new Error(
      `[singleton-store] GCS version token must be a numeric generation; got "${versionToken}"`
    )
  }
  return generation
}

// Conditional (compare-and-swap) write on ONE backend. GCS is a true backend-native atomic CAS via
// ifGenerationMatch (a 412 precondition failure surfaces as ConditionFailed/PRECONDITION_FAILED). Local and
// Vercel have no native precondition here, so they write unconditionally (best-effort) — the caller's
// read-compare still guards them, and production primary is GCS.
async function writeToStoreIfVersion(
  storeName,
  descriptor,
  payload,
  expectedVersionToken,
  options = {}
) {
  const backend = getInjectedBackend(storeName, options)
  if (backend?.writeIfVersion) {
    return backend.writeIfVersion(descriptor, payload, expectedVersionToken, options)
  }
  if (storeName === 'gcs') {
    if (!descriptor.bucketName) {
      throw new Error(`GCS bucket is required for ${descriptor.keyspace} writes`)
    }
    const rawBody = serializePayload(payload, descriptor)
    return (options.gcsWriteIfGenerationImpl || gcsWriteIfGeneration)(
      descriptor.bucketName,
      descriptor.gcsKey,
      rawBody,
      parseGcsGeneration(expectedVersionToken),
      {
        contentType: descriptor.contentType,
        cacheControl: descriptor.cacheControl,
        public: descriptor.access === 'public',
      }
    )
  }
  if (storeName === 'local' && localOnly()) {
    return withLocalWriteLock(resolveLocalFilePath(descriptor, options), async () => {
      const current = await readLocalObject(descriptor, options)
      if ((current?.versionToken ?? null) !== (expectedVersionToken ?? null)) {
        throw Object.assign(new Error('local version conflict'), { code: 'PRECONDITION_FAILED' })
      }
      return writeLocalObject(descriptor, payload, options)
    })
  }
  // local / vercel: no native precondition. A guarded PRODUCTION publish (requireNativeCas) must NOT silently
  // downgrade to a last-writer-wins unconditional write — two overlapping writers would both "succeed" and the
  // later-arriving (possibly older-generation) payload would clobber, while the caller records a CAS that never
  // happened. Fail closed so the caller sees it. Production primary is GCS (native atomic CAS). An explicit
  // unconditional write is still available via guardStale:false (→ store.write), and non-snapshot callers that
  // don't opt into requireNativeCas keep the best-effort unconditional path unchanged.
  if (options.requireNativeCas) {
    const unsupported = new Error(
      `[singleton-store] conditional write (CAS) is not supported on the "${storeName}" primary; ` +
        'a guarded production publish requires the GCS primary (or pass guardStale:false for an explicit unconditional write)'
    )
    unsupported.name = 'CasUnsupportedError'
    unsupported.code = 'CAS_UNSUPPORTED'
    throw unsupported
  }
  // local / vercel: no native precondition → unconditional (best-effort).
  return writeToStore(storeName, descriptor, payload, options)
}

async function headStoreObject(storeName, descriptor, options = {}) {
  const backend = getInjectedBackend(storeName, options)
  if (backend?.head) {
    return backend.head(descriptor, options)
  }

  if (storeName === 'local') {
    return headLocalObject(descriptor, options)
  }

  if (storeName === 'gcs') {
    if (!descriptor.bucketName) {
      throw new Error(`GCS bucket is required for ${descriptor.keyspace} heads`)
    }
    return (options.gcsHeadImpl || gcsHead)(descriptor.bucketName, descriptor.gcsKey)
  }

  const resolvedToken = resolveVercelToken(descriptor.access, options.token)
  if (!resolvedToken) {
    throw new Error(
      descriptor.access === 'public'
        ? `PUB_BLOB_READ_WRITE_TOKEN is required for public ${descriptor.keyspace} heads`
        : `BLOB_READ_WRITE_TOKEN is required for private ${descriptor.keyspace} heads`
    )
  }

  try {
    return (options.headImpl || blobHead)(descriptor.vercelKey, {
      token: resolvedToken,
    })
  } catch (error) {
    if (error?.name === 'BlobNotFoundError') return null
    throw error
  }
}

function matchListedKey(key, matcher) {
  if (!matcher) return true
  if (matcher instanceof RegExp) return matcher.test(key)
  if (typeof matcher === 'function') return Boolean(matcher(key))
  return true
}

async function listStorePrefix(storeName, descriptor, options = {}) {
  const backend = getInjectedBackend(storeName, options)
  if (backend?.list) {
    return backend.list(descriptor, options)
  }

  const matcher = descriptor.matcher || descriptor.matchKey

  if (storeName === 'local') {
    return listLocalObjects(descriptor, options)
  }

  if (storeName === 'gcs') {
    if (!descriptor.bucketName) {
      throw new Error(`GCS bucket is required for ${descriptor.keyspace} list operations`)
    }

    const items = []
    let cursor = null
    do {
      const page = await (options.gcsListPrefixImpl || gcsListPrefix)(
        descriptor.bucketName,
        descriptor.gcsPrefix,
        {
          cursor,
          limit: descriptor.limit || 1000,
        }
      )
      for (const item of Array.isArray(page?.items) ? page.items : []) {
        const key = extractBlobPathname(item.pathname || item.key)
        if (!matchListedKey(key, matcher)) continue
        items.push({
          ...item,
          key,
          pathname: key,
        })
      }
      cursor = page?.cursor || null
    } while (cursor)

    return items.sort((left, right) => left.key.localeCompare(right.key))
  }

  const resolvedToken = resolveVercelToken(descriptor.access, options.token)
  if (!resolvedToken) {
    throw new Error(
      descriptor.access === 'public'
        ? `PUB_BLOB_READ_WRITE_TOKEN is required for public ${descriptor.keyspace} list operations`
        : `BLOB_READ_WRITE_TOKEN is required for private ${descriptor.keyspace} list operations`
    )
  }

  const items = []
  let cursor = null

  do {
    const page = await (options.listImpl || blobList)({
      token: resolvedToken,
      prefix: descriptor.vercelPrefix,
      cursor: cursor || undefined,
      limit: descriptor.limit || 1000,
    })

    for (const blob of Array.isArray(page?.blobs) ? page.blobs : []) {
      const key = extractBlobPathname(blob?.pathname || blob?.url)
      if (!matchListedKey(key, matcher)) continue
      items.push({
        ...blob,
        key,
        pathname: key,
      })
    }

    cursor = page?.cursor || null
  } while (cursor)

  return items.sort((left, right) => left.key.localeCompare(right.key))
}

export function createSingletonStore({
  keyspaceId,
  loggerPrefix = 'singleton-store',
  envPrefix,
  resolveStoragePolicy = envPrefix
    ? createEnvStoragePolicyResolver({ envPrefix, loggerPrefix })
    : undefined,
  resolveDescriptor,
  resolveListDescriptor,
  vercelKey,
  gcsKey,
  access = 'private',
  bucketClass = access,
  contentType,
  cacheControl,
  format = 'json',
  readMethod = 'get',
  useCache,
  assertPayload,
}) {
  if (typeof resolveStoragePolicy !== 'function') {
    throw new Error(`[${loggerPrefix}] resolveStoragePolicy is required`)
  }

  const descriptorResolver = buildDescriptorResolver({
    keyspaceId,
    resolveDescriptor,
    resolveListDescriptor,
    vercelKey,
    gcsKey,
    access,
    bucketClass,
    contentType,
    cacheControl,
    format,
    readMethod,
    useCache,
  })

  function getPolicy(descriptor, options = {}) {
    if (localOnly()) return SSD_POLICY
    return resolveStoragePolicy(descriptor, options)
  }

  function validatePayload(payload, descriptor) {
    // A singleton never stores JSON null: the read side treats it as corrupt
    // content, so no custom assertPayload may admit it (#1080 R2).
    if (payload == null) {
      throw createInvalidPayloadError(descriptor.key, loggerPrefix)
    }
    if (typeof assertPayload === 'function') {
      assertPayload(payload, descriptor)
    }
  }

  function buildListSampleDescriptor(descriptor, key) {
    return normalizeDescriptor(
      {
        ...descriptor,
        key,
        vercelKey: key,
        gcsKey: key,
        prefix: null,
      },
      keyspaceId
    )
  }

  async function sampleShadowListReads(descriptor, sharedKeys, primary, shadow, options = {}) {
    const sampleKeys = pickSampleKeys(sharedKeys, resolveShadowSampleSize(options.shadowSampleSize))
    if (!shadow || sampleKeys.length === 0) return

    const logger = options.logger || console

    for (const key of sampleKeys) {
      const sampleDescriptor = buildListSampleDescriptor(descriptor, key)

      try {
        const [primaryResult, shadowResult] = await Promise.all([
          readFromStore(primary, sampleDescriptor, options),
          readFromStore(shadow, sampleDescriptor, options),
        ])
        const comparison = classifyShadowRead(primaryResult, shadowResult)
        if (comparison.matches) continue

        try {
          await appendStorageDivergenceMetric(
            {
              type: 'read-divergence',
              keyspace: sampleDescriptor.keyspace,
              key,
              primary,
              shadow,
              op: 'read',
              result: comparison.result,
              primaryHash: comparison.primaryHash,
              shadowHash: comparison.shadowHash,
              ...(sampleDescriptor.scope ? { scope: sampleDescriptor.scope } : {}),
              ...(sampleDescriptor.date ? { date: sampleDescriptor.date } : {}),
            },
            options
          )
        } catch (error) {
          logger.warn?.(
            `[${loggerPrefix}] failed to append sampled read divergence metric for ${key}:`,
            error
          )
        }

        logger.warn?.(
          `[${loggerPrefix}] shadow sampled read divergence for ${key}: ${primary}=${comparison.primaryHash || 'miss'} ${shadow}=${comparison.shadowHash || 'miss'}`
        )
      } catch (error) {
        logger.warn?.(`[${loggerPrefix}] shadow list sample compare failed for ${key}:`, error)
      }
    }
  }

  return {
    async read(params, options = {}) {
      const descriptor = descriptorResolver.resolve(params)
      const policy = getPolicy(descriptor, options)
      const { primary, shadow } = resolvePrimaryAndShadow(policy, 'read')
      const logger = options.logger || console
      const scheduleBackgroundTask = options.scheduleBackgroundTask || defaultScheduleBackgroundTask
      const shadowReadPromise = shadow
        ? readFromStore(shadow, descriptor, options).catch((error) => ({
            shadowReadError: error,
          }))
        : null

      const primaryResult = await readFromStore(primary, descriptor, options)
      if (!shadowReadPromise) return primaryResult?.body ?? null

      scheduleBackgroundTask(async () => {
        try {
          const shadowOutcome = await shadowReadPromise
          if (shadowOutcome?.shadowReadError) {
            logger.warn?.(
              `[${loggerPrefix}] shadow read failed for ${descriptor.key} (${primary} primary -> ${shadow} shadow):`,
              shadowOutcome.shadowReadError
            )
            return
          }

          const shadowResult = normalizeReadResult(shadowOutcome, descriptor, shadow, loggerPrefix)
          const comparison = classifyShadowRead(primaryResult, shadowResult)

          try {
            await appendStorageDivergenceMetric(
              {
                keyspace: descriptor.keyspace,
                key: descriptor.key,
                primary,
                shadow,
                op: 'read',
                result: comparison.result,
                primaryHash: comparison.primaryHash,
                shadowHash: comparison.shadowHash,
                ...(descriptor.scope ? { scope: descriptor.scope } : {}),
                ...(descriptor.date ? { date: descriptor.date } : {}),
              },
              options
            )
          } catch (error) {
            logger.warn?.(
              `[${loggerPrefix}] failed to append divergence metric for ${descriptor.key}:`,
              error
            )
          }

          if (!comparison.matches) {
            logger.warn?.(
              `[${loggerPrefix}] shadow read divergence for ${descriptor.key}: ${primary}=${comparison.primaryHash || 'miss'} ${shadow}=${comparison.shadowHash || 'miss'}`
            )
          }
        } catch (error) {
          logger.warn?.(
            `[${loggerPrefix}] shadow read compare failed for ${descriptor.key}:`,
            error
          )
        }
      })

      return primaryResult?.body ?? null
    },

    async write(params, payload, options = {}) {
      const descriptor = descriptorResolver.resolve(params)
      validatePayload(payload, descriptor)

      const policy = getPolicy(descriptor, options)
      const { primary, shadow } = resolvePrimaryAndShadow(policy, 'write')
      const logger = options.logger || console

      const primaryResult = await writeToStore(primary, descriptor, payload, options)
      if (!shadow) return primaryResult

      try {
        await writeToStore(shadow, descriptor, payload, options)
      } catch (error) {
        logger.warn?.(
          `[${loggerPrefix}] shadow write failed for ${descriptor.key} (${primary} primary -> ${shadow} shadow):`,
          error
        )
      }

      return primaryResult
    },

    // Read the PRIMARY object together with its version token (GCS generation / local version) for a
    // compare-and-swap write. Additive: existing read() callers are unaffected.
    async readWithVersion(params, options = {}) {
      const descriptor = descriptorResolver.resolve(params)
      const policy = getPolicy(descriptor, options)
      const { primary } = resolvePrimaryAndShadow(policy, 'read')
      const primaryResult = await readFromStore(primary, descriptor, options)
      if (!primaryResult) return { body: null, versionToken: null }
      return {
        body: primaryResult.body ?? null,
        versionToken: primaryResult.versionToken ?? primaryResult.generation ?? null,
      }
    },

    // Compare-and-swap write on the PRIMARY (GCS: atomic ifGenerationMatch; a concurrent write surfaces as a
    // ConditionFailed error the caller retries). Shadow is best-effort/unconditional.
    async writeIfVersion(params, payload, expectedVersionToken, options = {}) {
      const descriptor = descriptorResolver.resolve(params)
      validatePayload(payload, descriptor)
      const policy = getPolicy(descriptor, options)
      const { primary, shadow } = resolvePrimaryAndShadow(policy, 'write')
      const logger = options.logger || console

      const primaryResult = await writeToStoreIfVersion(
        primary,
        descriptor,
        payload,
        expectedVersionToken,
        options
      )
      if (!shadow) return primaryResult

      try {
        await writeToStore(shadow, descriptor, payload, options)
      } catch (error) {
        logger.warn?.(
          `[${loggerPrefix}] shadow write failed for ${descriptor.key} (${primary} primary -> ${shadow} shadow):`,
          error
        )
      }

      return primaryResult
    },

    async head(params, options = {}) {
      const descriptor = descriptorResolver.resolve(params)
      const policy = getPolicy(descriptor, options)
      const { primary } = resolvePrimaryAndShadow(policy, 'read')
      return headStoreObject(primary, descriptor, options)
    },

    async list(params, options = {}) {
      const descriptor = descriptorResolver.resolveList(params)
      if (!descriptor) {
        throw new Error(`[${loggerPrefix}] list is not configured for ${keyspaceId}`)
      }

      const policy = getPolicy(descriptor, options)
      const { primary, shadow } = resolvePrimaryAndShadow(policy, 'read')
      const logger = options.logger || console
      const scheduleBackgroundTask = options.scheduleBackgroundTask || defaultScheduleBackgroundTask
      const shadowListPromise = shadow
        ? listStorePrefix(shadow, descriptor, options).catch((error) => ({
            shadowListError: error,
          }))
        : null

      const primaryItems = await listStorePrefix(primary, descriptor, options)
      if (!shadowListPromise) return primaryItems

      scheduleBackgroundTask(async () => {
        try {
          const shadowOutcome = await shadowListPromise
          if (shadowOutcome?.shadowListError) {
            logger.warn?.(
              `[${loggerPrefix}] shadow list failed for ${descriptor.key} (${primary} primary -> ${shadow} shadow):`,
              shadowOutcome.shadowListError
            )
            return
          }

          const comparison = classifyShadowList(primaryItems, shadowOutcome)
          await sampleShadowListReads(descriptor, comparison.sharedKeys, primary, shadow, options)
          if (comparison.matches) return

          try {
            await appendStorageDivergenceMetric(
              {
                type: 'list-divergence',
                keyspace: descriptor.keyspace,
                key: descriptor.key,
                primary,
                shadow,
                op: 'list',
                result: comparison.result,
                primaryCount: comparison.primaryCount,
                shadowCount: comparison.shadowCount,
                primaryOnlyKeys: comparison.primaryOnlyKeys,
                shadowOnlyKeys: comparison.shadowOnlyKeys,
                ...(descriptor.scope ? { scope: descriptor.scope } : {}),
                ...(descriptor.date ? { date: descriptor.date } : {}),
              },
              options
            )
          } catch (error) {
            logger.warn?.(
              `[${loggerPrefix}] failed to append list divergence metric for ${descriptor.key}:`,
              error
            )
          }

          logger.warn?.(
            `[${loggerPrefix}] shadow list divergence for ${descriptor.key}: ${primary}=${comparison.primaryCount} ${shadow}=${comparison.shadowCount} primaryOnly=${comparison.primaryOnlyKeys.length} shadowOnly=${comparison.shadowOnlyKeys.length}`
          )
        } catch (error) {
          logger.warn?.(
            `[${loggerPrefix}] shadow list compare failed for ${descriptor.key}:`,
            error
          )
        }
      })

      return primaryItems
    },
  }
}
