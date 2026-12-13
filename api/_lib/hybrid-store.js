import { localOnly, SSD_POLICY } from './local-authority.js'
import { withLocalWriteLock } from './local-write-lock.js'
import { blobDel, blobGet, blobList, blobPut } from './vercel-blob-store.js'
import path from 'node:path'

import { getPrivateBlobToken } from './blob-tokens.js'
import {
  createEnvStoragePolicyResolver,
  DEFAULT_PRIMARY_STORE,
  normalizeStoragePolicy,
} from './singleton-store.js'
import {
  gcsDeleteMany,
  gcsListPrefix,
  gcsRead,
  gcsReadWithVersion,
  gcsWrite,
  gcsWriteIfGeneration,
  readPositiveIntegerEnv,
} from './gcs-storage.js'
import {
  clearLocalSidecar,
  clearLocalTombstone,
  createLocalCorruptError,
  createLocalVersionToken,
  deleteLocalFile,
  hasLocalTombstone,
  headLocalFile,
  readLocalSidecar,
  readJsonFileWithVersion,
  serializeJsonPayload as serializePayload,
  walkLocalFiles,
  writeLocalSidecar,
  writeJsonFile,
  writeLocalTombstone,
} from './local-json-store.js'
import {
  appendStorageDivergenceMetric,
  sha256,
  stableJsonStringify,
} from './storage-divergence-log.js'
import { extractBlobPathname } from './signed-url.js'
import { createRemoteCorruptError, createStoredNullPayloadError } from './store-read-errors.js'

export { createFlatDataPathResolver } from './local-json-store.js'

function getPublicBlobToken() {
  return String(process.env.PUB_BLOB_READ_WRITE_TOKEN || '').trim()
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

function normalizeLogicalKey(value, { allowEmpty = false, label = 'key', loggerPrefix } = {}) {
  const normalized = String(value || '')
    .trim()
    .replace(/^\/+/, '')

  if (!normalized && !allowEmpty) {
    throw new Error(`[${loggerPrefix}] ${label} is required`)
  }

  return normalized
}

function resolveShadowBackendName(primary) {
  // For primary='local' this returns 'gcs', i.e. shadow writes (when enabled) go to GCS as a
  // disaster-recovery mirror. That is intentional — but for the GCS-billing-absent recovery
  // the shadow flags must stay false (resolveWriteRemoteBackends drops local from the primary
  // set, so with shadows off a local-primary store makes no remote calls). Qwen PR #488 Finding 2.
  return primary === 'gcs' ? 'vercel' : 'gcs'
}

function isRemoteBackend(storeName) {
  return storeName === 'vercel' || storeName === 'gcs'
}

function resolveWriteRemoteBackends(policy) {
  const backends = []
  if (isRemoteBackend(policy.primary)) backends.push(policy.primary)

  if (policy.shadowWrite) {
    const shadow = resolveShadowBackendName(policy.primary)
    if (isRemoteBackend(shadow)) backends.push(shadow)
  }

  return Array.from(new Set(backends))
}

function resolveDeleteRemoteBackends(policy) {
  if (policy.primary === 'local') return []
  return Array.from(
    new Set([policy.primary, resolveShadowBackendName(policy.primary)].filter(isRemoteBackend))
  )
}

function defaultLocalKeyFromFilePath(filePath, rootPath) {
  return path.relative(rootPath, filePath).replace(/\\/g, '/').replace(/__/g, '/')
}

function normalizeVersionToken(value) {
  const token = String(value || '').trim()
  return token || null
}

function createVersionConflictError(key, error) {
  const conflict = new Error(`[hybrid-store] version conflict for ${key}`)
  conflict.name = 'VersionConflictError'
  conflict.code = 'VERSION_CONFLICT'
  conflict.status = 409
  conflict.cause = error
  return conflict
}

function isGcsPreconditionFailed(error) {
  return (
    error?.code === 'PRECONDITION_FAILED' ||
    error?.code === 412 ||
    error?.status === 412 ||
    error?.statusCode === 412
  )
}

function resolveGcsExpectedGeneration(expectedVersionToken, descriptor) {
  if (expectedVersionToken == null || String(expectedVersionToken).trim() === '') return 0

  if (typeof expectedVersionToken === 'number') {
    if (Number.isFinite(expectedVersionToken) && expectedVersionToken >= 0) {
      return Number(expectedVersionToken)
    }
    throw createVersionConflictError(descriptor.key)
  }

  const token = String(expectedVersionToken).trim()
  if (/^\d+$/.test(token)) return Number(token)

  throw createVersionConflictError(descriptor.key)
}

function normalizeGcsGeneration(value) {
  const generation = Number(value)
  return Number.isFinite(generation) && generation >= 0 ? generation : null
}

function normalizeErrorCode(error) {
  const candidate = error?.code ?? error?.statusCode ?? error?.status ?? error?.name ?? null
  return candidate == null || candidate === '' ? null : candidate
}

function resolveHybridDivergenceSampleSize(value = process.env.STORAGE_DIVERGENCE_SAMPLE_HYBRID) {
  const candidate = String(value ?? '')
    .trim()
    .toLowerCase()
  if (!candidate) return 0
  if (candidate === 'true') return 1
  if (candidate === 'false') return 0

  const numeric = Number(candidate)
  if (!Number.isFinite(numeric) || numeric < 0) return 0
  return Math.trunc(numeric)
}

function shouldSampleHybridDivergence(options = {}) {
  return resolveHybridDivergenceSampleSize(options.hybridDivergenceSampleSize) > 0
}

function normalizeListedItem(item, source) {
  return {
    key: item.key,
    pathname: item.pathname || item.key,
    uploadedAt: item.uploadedAt || null,
    size: item.sizeBytes ?? item.size ?? null,
    sizeBytes: item.sizeBytes ?? item.size ?? null,
    contentType: item.contentType || 'application/json',
    source,
  }
}

function createInvalidPayloadError(keyspaceId, key) {
  const error = new Error(`[hybrid-store] InvalidPayload for ${keyspaceId}:${key}`)
  error.name = 'InvalidPayload'
  error.code = 'INVALID_PAYLOAD'
  return error
}

function createGcsReadBreakerOpenError(descriptor) {
  const error = new Error(
    `[hybrid-store] GCS read circuit breaker is open for ${descriptor.keyspace}:${descriptor.key}`
  )
  error.name = 'GcsReadBreakerOpenError'
  error.code = 503
  error.status = 503
  error.statusCode = 503
  error.reason = 'breaker-open'
  error.degradedReason = 'breaker-open'
  error.transient = true
  return error
}

function createReadMeta(overrides = {}) {
  return {
    source: null,
    degraded: false,
    degradedReason: null,
    asOf: null,
    cacheUpdatedAt: null,
    remoteGeneration: null,
    writable: true,
    ...overrides,
  }
}

function appendLocalCorruptReason(degradedReason) {
  const primaryReason = String(degradedReason || '').trim()
  return primaryReason ? `${primaryReason}+local-corrupt` : 'local-corrupt'
}

function collectErrorSignals(error) {
  const signals = []
  let cursor = error
  while (cursor) {
    signals.push(cursor)
    cursor = cursor.cause
  }
  return signals
}

function classifyRemoteReadError(error) {
  if (error?.code === 'REMOTE_CORRUPT') return 'remote-corrupt'

  const signals = collectErrorSignals(error)
  if (
    signals.some(
      (item) =>
        item?.code === 401 ||
        item?.code === 403 ||
        item?.status === 401 ||
        item?.status === 403 ||
        item?.statusCode === 401 ||
        item?.statusCode === 403
    )
  ) {
    return 'permission'
  }

  if (
    signals.some((item) => {
      const numericCode = Number(item?.code || item?.status || item?.statusCode)
      if (Number.isFinite(numericCode) && numericCode >= 500) return true

      const text = [item?.code, item?.name, item?.message].filter(Boolean).join(' ').toLowerCase()
      return [
        'transient',
        'retry',
        'unavailable',
        'timeout',
        'timedout',
        'network',
        'socket hang up',
        'econnreset',
        'service unavailable',
        'internal error',
        'backend error',
      ].some((needle) => text.includes(needle))
    })
  ) {
    return 'transient'
  }

  return 'remote-error'
}

const DEFAULT_GCS_READ_BREAKER_THRESHOLD = 5
const DEFAULT_GCS_READ_BREAKER_COOLDOWN_MS = 30000
const GCS_READ_BREAKER_COUNTED_FAILURE_REASONS = new Set(['transient', 'permission'])

const gcsReadBreakerByKeyspace = new Map()

function resolveGcsReadBreakerPolicy(env = process.env) {
  return {
    threshold: readPositiveIntegerEnv(
      'STORAGE_GCS_BREAKER_THRESHOLD',
      DEFAULT_GCS_READ_BREAKER_THRESHOLD,
      env
    ),
    cooldownMs: readPositiveIntegerEnv(
      'STORAGE_GCS_BREAKER_COOLDOWN_MS',
      DEFAULT_GCS_READ_BREAKER_COOLDOWN_MS,
      env
    ),
  }
}

function normalizeBreakerKeyspace(keyspace) {
  return String(keyspace || '').trim() || 'unknown'
}

function createClosedBreakerState() {
  return {
    consecutiveFailures: 0,
    openedAtMs: null,
    state: 'closed',
  }
}

function getOrCreateGcsReadBreakerState(keyspace) {
  const normalizedKeyspace = normalizeBreakerKeyspace(keyspace)
  let state = gcsReadBreakerByKeyspace.get(normalizedKeyspace)
  if (!state) {
    state = createClosedBreakerState()
    gcsReadBreakerByKeyspace.set(normalizedKeyspace, state)
  }
  return state
}

function isBreakerOpen(keyspace) {
  const state = gcsReadBreakerByKeyspace.get(normalizeBreakerKeyspace(keyspace))
  if (!state) return false

  if (state.state === 'open') {
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    const openedAtMs = Number(state.openedAtMs || 0)
    const elapsedMs = Date.now() - openedAtMs
    if (elapsedMs >= resolveGcsReadBreakerPolicy().cooldownMs) {
      state.state = 'half-open'
      return false
    }
    return true
  }

  return state.state === 'half-open'
}

function recordRemoteOutcome(keyspace, ok, reason = null) {
  const normalizedKeyspace = normalizeBreakerKeyspace(keyspace)
  const existingState = gcsReadBreakerByKeyspace.get(normalizedKeyspace)

  if (ok) {
    if (!existingState) return
    // A clean 404/miss is still a reachable remote response, so it breaks
    // the consecutive-failure streak instead of tripping a sustained-outage breaker.
    existingState.consecutiveFailures = 0
    existingState.openedAtMs = null
    existingState.state = 'closed'
    return
  }

  if (!GCS_READ_BREAKER_COUNTED_FAILURE_REASONS.has(reason)) return

  const state = existingState || getOrCreateGcsReadBreakerState(normalizedKeyspace)
  const { threshold } = resolveGcsReadBreakerPolicy()
  state.consecutiveFailures += 1

  if (state.state === 'half-open' || state.consecutiveFailures >= threshold) {
    state.openedAtMs = Date.now()
    state.state = 'open'
  }
}

export function getGcsReadBreakerDiagnostics(env = process.env) {
  const keyspaces = {}
  const entries = Array.from(gcsReadBreakerByKeyspace.entries()).sort(([left], [right]) =>
    left.localeCompare(right)
  )

  for (const [keyspace, state] of entries) {
    keyspaces[keyspace] = {
      state: state.state,
      consecutiveFailures: state.consecutiveFailures,
      openedAt: state.openedAtMs == null ? null : new Date(state.openedAtMs).toISOString(),
    }
  }

  return {
    policy: resolveGcsReadBreakerPolicy(env),
    keyspaces,
  }
}

export function __resetGcsBreakerForTest() {
  gcsReadBreakerByKeyspace.clear()
}

const localCasQueues = new Map()

async function withLocalCasLock(lockKey, task) {
  const previous = localCasQueues.get(lockKey) || Promise.resolve()
  let release
  const current = new Promise((resolve) => {
    release = resolve
  })
  const queued = previous.then(
    () => current,
    () => current
  )
  localCasQueues.set(lockKey, queued)

  try {
    await previous.catch(() => {})
    return localOnly() ? await withLocalWriteLock(lockKey, task) : await task()
  } finally {
    release()
    if (localCasQueues.get(lockKey) === queued) {
      localCasQueues.delete(lockKey)
    }
  }
}

export function createHybridStore({
  keyspaceId,
  loggerPrefix = 'hybrid-store',
  envPrefix,
  storagePolicyFallback = DEFAULT_PRIMARY_STORE,
  resolveStoragePolicy = envPrefix
    ? createEnvStoragePolicyResolver({
        envPrefix,
        fallback: storagePolicyFallback,
        loggerPrefix,
      })
    : undefined,
  localPath,
  localRootPath,
  localKeyFromFilePath = defaultLocalKeyFromFilePath,
  vercelKey,
  gcsKey = vercelKey,
  bucketClass = 'private',
  authoritySource = 'local',
  promoteOnFallback = true,
  getVercelToken = bucketClass === 'public' ? getPublicBlobToken : getPrivateBlobToken,
  assertPayload,
}) {
  if (typeof resolveStoragePolicy !== 'function') {
    throw new Error(`[${loggerPrefix}] resolveStoragePolicy is required`)
  }
  if (typeof localPath !== 'function') {
    throw new Error(`[${loggerPrefix}] localPath is required`)
  }
  if (typeof vercelKey !== 'function') {
    throw new Error(`[${loggerPrefix}] vercelKey is required`)
  }
  if (typeof gcsKey !== 'function') {
    throw new Error(`[${loggerPrefix}] gcsKey is required`)
  }

  function getPolicy(options = {}) {
    if (localOnly()) return SSD_POLICY
    if (options.storagePolicyOverride) {
      return normalizeStoragePolicy(options.storagePolicyOverride, {
        source: 'options.storagePolicyOverride',
        fallback: storagePolicyFallback,
        loggerPrefix,
      })
    }

    return resolveStoragePolicy(
      {
        keyspace: keyspaceId,
      },
      options
    )
  }

  function getAccess() {
    return bucketClass === 'public' ? 'public' : 'private'
  }

  function resolveDescriptor(params, label = 'key') {
    const logicalKey = normalizeLogicalKey(vercelKey(params), { label, loggerPrefix })
    const resolvedGcsKey = normalizeLogicalKey(gcsKey(params), { label, loggerPrefix })

    return {
      keyspace: keyspaceId,
      key: logicalKey,
      vercelKey: logicalKey,
      gcsKey: resolvedGcsKey,
      bucketClass,
      bucketName: getBucketName(bucketClass),
      access: getAccess(),
      localFilePath: localPath(params),
    }
  }

  function resolveListDescriptor(prefix) {
    const normalizedPrefix = normalizeLogicalKey(vercelKey(prefix), {
      allowEmpty: true,
      label: 'prefix',
      loggerPrefix,
    })
    const resolvedGcsPrefix = normalizeLogicalKey(gcsKey(prefix), {
      allowEmpty: true,
      label: 'prefix',
      loggerPrefix,
    })

    return {
      keyspace: keyspaceId,
      prefix: normalizedPrefix,
      vercelPrefix: normalizedPrefix,
      gcsPrefix: resolvedGcsPrefix,
      bucketClass,
      bucketName: getBucketName(bucketClass),
      access: getAccess(),
    }
  }

  function resolveToken(override) {
    const token = String(override || '').trim() || String(getVercelToken() || '').trim()
    if (!token) {
      throw new Error(
        descriptorAccessLabel(bucketClass) === 'public'
          ? `PUB_BLOB_READ_WRITE_TOKEN is required for ${keyspaceId} reads/writes`
          : `BLOB_READ_WRITE_TOKEN is required for ${keyspaceId} reads/writes`
      )
    }
    return token
  }

  async function appendHybridDivergenceMetric(record, options = {}) {
    // Complete diagnostic IO before callers can release this operation's resources.
    // Metrics remain best-effort: a log failure must not undo a committed local write.
    try {
      await appendStorageDivergenceMetric(
        {
          keyspace: keyspaceId,
          store: loggerPrefix,
          ...record,
        },
        options
      )
    } catch (error) {
      const logger = options.logger || console
      logger.warn?.(
        `[${loggerPrefix}] failed to append divergence metric for ${record.key}:`,
        error
      )
    }
  }

  async function recordPromoteBodyMismatchIfSampled(
    descriptor,
    payload,
    { localGeneration, incomingGeneration },
    options = {}
  ) {
    if (localGeneration == null || incomingGeneration == null) return
    if (localGeneration < incomingGeneration) return

    const logger = options.logger || console
    try {
      const local = await readJsonFileWithVersion(descriptor.localFilePath, {
        loggerPrefix,
        ...options,
      })
      if (!local) return

      const localHash = sha256(stableJsonStringify(local.payload))
      const remoteHash = sha256(stableJsonStringify(payload))
      if (localHash === remoteHash) return

      await appendHybridDivergenceMetric(
        {
          key: descriptor.key,
          op: 'promote',
          result: 'body-mismatch-same-generation',
          localGeneration: String(localGeneration),
          incomingGeneration: String(incomingGeneration),
          localHash,
          remoteHash,
        },
        options
      )
    } catch (error) {
      logger.warn?.(
        `[${loggerPrefix}] promote divergence compare failed for ${descriptor.key}:`,
        error
      )
    }
  }

  // Call only after backend IO and UTF-8 decoding succeed: SyntaxError from IO is not content.
  function parseRemotePayload(raw, backend, descriptor) {
    let payload
    try {
      payload = JSON.parse(raw)
    } catch (error) {
      throw createRemoteCorruptError(backend, descriptor.key, error, loggerPrefix)
    }
    if (payload === null) {
      throw createRemoteCorruptError(
        backend,
        descriptor.key,
        createStoredNullPayloadError(descriptor.key, loggerPrefix),
        loggerPrefix
      )
    }
    return payload
  }

  async function readFromVercel(descriptor, options = {}) {
    const token = resolveToken(options.token)

    if (descriptor.access === 'public') {
      const page = await (options.listImpl || blobList)({
        token,
        prefix: descriptor.vercelKey,
        limit: 10,
      })
      const blob = (Array.isArray(page?.blobs) ? page.blobs : []).find(
        (item) => extractBlobPathname(item?.pathname || item?.url) === descriptor.vercelKey
      )
      if (!blob) return null

      const response = await (options.fetchImpl || fetch)(blob.url)
      if (!response?.ok) {
        throw new Error(
          `public Vercel read failed (${response?.status || 'unknown'}) for ${descriptor.vercelKey}`
        )
      }

      const raw = await response.text()
      return parseRemotePayload(raw, 'vercel', descriptor)
    }

    try {
      const blob = await (options.getImpl || blobGet)(descriptor.vercelKey, {
        access: descriptor.access,
        token,
        useCache: false,
      })
      if (!blob) return null
      const raw = await new Response(blob.stream).text()
      return parseRemotePayload(raw, 'vercel', descriptor)
    } catch (error) {
      if (error?.name === 'BlobNotFoundError') return null
      throw error
    }
  }

  // PR-HPI-3d: a caller's AbortSignal is forwarded to the GCS impl; without one the existing call shapes
  // (two arguments for reads, the same opts object for writes) are kept byte-for-byte.
  function gcsSignalArgs(options) {
    return options.signal ? [{ signal: options.signal }] : []
  }
  function gcsSignalOpts(options) {
    return options.signal ? { signal: options.signal } : {}
  }

  async function readFromGcs(descriptor, options = {}) {
    if (!descriptor.bucketName) {
      throw new Error(`[${loggerPrefix}] GCS bucket is required for ${descriptor.keyspace}`)
    }

    const result = await (options.gcsReadImpl || gcsRead)(
      descriptor.bucketName,
      descriptor.gcsKey,
      ...gcsSignalArgs(options)
    )
    if (!result) return null
    const raw = result.body.toString('utf8')
    return parseRemotePayload(raw, 'gcs', descriptor)
  }

  async function readFromGcsWithVersion(descriptor, options = {}) {
    if (!descriptor.bucketName) {
      throw new Error(`[${loggerPrefix}] GCS bucket is required for ${descriptor.keyspace}`)
    }

    const result = await (options.gcsReadWithVersionImpl || gcsReadWithVersion)(
      descriptor.bucketName,
      descriptor.gcsKey,
      ...gcsSignalArgs(options)
    )
    if (!result) return null

    const raw = result.body.toString('utf8')
    return {
      payload: parseRemotePayload(raw, 'gcs', descriptor),
      generation: result.generation,
    }
  }

  async function readFromRemote(storeName, descriptor, options = {}) {
    if (storeName === 'gcs') {
      const keyspace = descriptor.keyspace
      if (isBreakerOpen(keyspace)) throw createGcsReadBreakerOpenError(descriptor)

      try {
        const payload = await readFromGcs(descriptor, options)
        recordRemoteOutcome(keyspace, true)
        return payload
      } catch (error) {
        recordRemoteOutcome(keyspace, false, classifyRemoteReadError(error))
        throw error
      }
    }
    return readFromVercel(descriptor, options)
  }

  async function writeToVercel(descriptor, payload, options = {}) {
    const token = resolveToken(options.token)
    return (options.putImpl || blobPut)(descriptor.vercelKey, JSON.stringify(payload, null, 2), {
      token,
      addRandomSuffix: false,
      allowOverwrite: true,
      access: descriptor.access,
      contentType: 'application/json',
      cacheControl: 'no-store',
    })
  }

  async function writeToGcs(descriptor, payload, options = {}) {
    if (!descriptor.bucketName) {
      throw new Error(`[${loggerPrefix}] GCS bucket is required for ${descriptor.keyspace}`)
    }

    return (options.gcsWriteImpl || gcsWrite)(
      descriptor.bucketName,
      descriptor.gcsKey,
      JSON.stringify(payload, null, 2),
      {
        contentType: 'application/json',
        cacheControl: 'no-store',
        public: descriptor.access === 'public',
        ...gcsSignalOpts(options),
      }
    )
  }

  async function writeToRemote(storeName, descriptor, payload, options = {}) {
    const result =
      storeName === 'gcs'
        ? await writeToGcs(descriptor, payload, options)
        : await writeToVercel(descriptor, payload, options)
    return {
      status: 'written',
      backend: storeName,
      key: storeName === 'gcs' ? descriptor.gcsKey : descriptor.vercelKey,
      result,
    }
  }

  async function writeToGcsIfGeneration(descriptor, payload, expectedGeneration, options = {}) {
    if (!descriptor.bucketName) {
      throw new Error(`[${loggerPrefix}] GCS bucket is required for ${descriptor.keyspace}`)
    }

    const result = await (options.gcsWriteIfGenerationImpl || gcsWriteIfGeneration)(
      descriptor.bucketName,
      descriptor.gcsKey,
      JSON.stringify(payload, null, 2),
      expectedGeneration,
      {
        contentType: 'application/json',
        cacheControl: 'no-store',
        public: descriptor.access === 'public',
        ...gcsSignalOpts(options),
      }
    )

    return {
      status: 'written',
      backend: 'gcs',
      key: descriptor.gcsKey,
      result,
    }
  }

  async function deleteFromVercel(descriptor, options = {}) {
    const token = resolveToken(options.token)
    try {
      await (options.delImpl || blobDel)(descriptor.vercelKey, { token })
      return {
        status: 'deleted',
        backend: 'vercel',
        key: descriptor.vercelKey,
      }
    } catch (error) {
      if (error?.name === 'BlobNotFoundError') {
        return {
          status: 'missing',
          backend: 'vercel',
          key: descriptor.vercelKey,
        }
      }
      throw error
    }
  }

  async function deleteFromGcs(descriptor, options = {}) {
    if (!descriptor.bucketName) {
      throw new Error(`[${loggerPrefix}] GCS bucket is required for ${descriptor.keyspace}`)
    }

    const outcome = await (options.gcsDeleteManyImpl || gcsDeleteMany)(descriptor.bucketName, [
      descriptor.gcsKey,
    ])
    const failed = Array.isArray(outcome?.failedKeys) ? outcome.failedKeys[0] : null
    if (failed) throw failed.error

    return {
      status:
        Array.isArray(outcome?.deletedKeys) && outcome.deletedKeys.length > 0
          ? 'deleted'
          : 'missing',
      backend: 'gcs',
      key: descriptor.gcsKey,
    }
  }

  async function deleteFromRemote(storeName, descriptor, options = {}) {
    if (storeName === 'gcs') return deleteFromGcs(descriptor, options)
    return deleteFromVercel(descriptor, options)
  }

  async function listFromVercel(descriptor, options = {}) {
    const token = resolveToken(options.token)
    const items = []
    let cursor = null

    do {
      const page = await (options.listImpl || blobList)({
        token,
        prefix: descriptor.vercelPrefix,
        cursor: cursor || undefined,
        limit: 1000,
      })

      for (const blob of Array.isArray(page?.blobs) ? page.blobs : []) {
        const key = extractBlobPathname(blob?.pathname || blob?.url)
        if (!key.startsWith(descriptor.vercelPrefix)) continue
        items.push(
          normalizeListedItem(
            {
              key,
              pathname: key,
              uploadedAt:
                blob?.uploadedAt instanceof Date
                  ? blob.uploadedAt.toISOString()
                  : blob?.uploadedAt || null,
              size: blob?.size ?? null,
              sizeBytes: blob?.size ?? null,
              contentType: blob?.contentType || 'application/json',
            },
            'vercel'
          )
        )
      }

      cursor = page?.cursor || null
    } while (cursor)

    return items.sort((left, right) => left.key.localeCompare(right.key))
  }

  async function listFromGcs(descriptor, options = {}) {
    if (!descriptor.bucketName) {
      throw new Error(`[${loggerPrefix}] GCS bucket is required for ${descriptor.keyspace}`)
    }

    const items = []
    let cursor = null

    do {
      const page = await (options.gcsListPrefixImpl || gcsListPrefix)(
        descriptor.bucketName,
        descriptor.gcsPrefix,
        {
          cursor,
          limit: 1000,
        }
      )

      for (const item of Array.isArray(page?.items) ? page.items : []) {
        const key = extractBlobPathname(item?.pathname || item?.key)
        if (!key.startsWith(descriptor.gcsPrefix)) continue
        items.push(
          normalizeListedItem(
            {
              key,
              pathname: key,
              uploadedAt: item?.uploadedAt || null,
              size: item?.size ?? null,
              sizeBytes: item?.sizeBytes ?? item?.size ?? null,
              contentType: item?.contentType || 'application/json',
            },
            'gcs'
          )
        )
      }

      cursor = page?.cursor || null
    } while (cursor)

    return items.sort((left, right) => left.key.localeCompare(right.key))
  }

  async function listFromRemote(storeName, descriptor, options = {}) {
    if (storeName === 'gcs') return listFromGcs(descriptor, options)
    return listFromVercel(descriptor, options)
  }

  async function promoteRemotePayload(descriptor, payload, options = {}) {
    if (!promoteOnFallback) return

    try {
      await writeJsonFile(descriptor.localFilePath, payload, options)
    } catch {
      /* local promotion is best-effort */
    }
  }

  async function promoteRemoteWithGeneration(descriptor, payload, generation, options = {}) {
    const logger = options.logger || console
    const incomingGeneration = normalizeGcsGeneration(generation)
    const shouldCheckPromoteDivergence = shouldSampleHybridDivergence(options)

    try {
      await withLocalCasLock(descriptor.localFilePath, async () => {
        try {
          const sidecar = await readLocalSidecar(descriptor.localFilePath)
          const currentGeneration = normalizeGcsGeneration(sidecar?.remoteGeneration)
          if (
            currentGeneration != null &&
            incomingGeneration != null &&
            currentGeneration >= incomingGeneration
          ) {
            if (shouldCheckPromoteDivergence) {
              await recordPromoteBodyMismatchIfSampled(
                descriptor,
                payload,
                {
                  localGeneration: currentGeneration,
                  incomingGeneration,
                },
                options
              )
            }
            logger.warn?.(
              `[${loggerPrefix}] skip older GCS promotion for ${descriptor.key}: current generation ${currentGeneration}, incoming generation ${incomingGeneration}`
            )
            return
          }
        } catch (error) {
          logger.warn?.(`[${loggerPrefix}] local sidecar read failed for ${descriptor.key}:`, error)
        }

        try {
          await writeJsonFile(descriptor.localFilePath, payload, {
            loggerPrefix,
            ...options,
          })
        } catch (error) {
          logger.warn?.(`[${loggerPrefix}] local promotion failed for ${descriptor.key}:`, error)
          return
        }

        try {
          await writeLocalSidecar(
            descriptor.localFilePath,
            {
              remoteGeneration: String(generation),
              remoteBackend: 'gcs',
              updatedAt: new Date().toISOString(),
              gcsKey: descriptor.gcsKey,
              bucketName: descriptor.bucketName,
            },
            {
              loggerPrefix,
              ...options,
            }
          )
        } catch (error) {
          logger.warn?.(
            `[${loggerPrefix}] local sidecar write failed for ${descriptor.key}:`,
            error
          )
        }

        try {
          await clearLocalTombstone(descriptor.localFilePath)
        } catch (error) {
          logger.warn?.(
            `[${loggerPrefix}] local tombstone clear failed for ${descriptor.key}:`,
            error
          )
        }
      })
    } catch (error) {
      logger.warn?.(`[${loggerPrefix}] local promotion lock failed for ${descriptor.key}:`, error)
    }
  }

  async function readLocalWithVersion(descriptor, options = {}) {
    if (
      (localOnly() || authoritySource === 'local') &&
      (await hasLocalTombstone(descriptor.localFilePath))
    ) {
      return null
    }
    const result = await readJsonFileWithVersion(descriptor.localFilePath, options)
    if (result && result.payload === null) {
      throw createLocalCorruptError(
        descriptor.localFilePath,
        createStoredNullPayloadError(descriptor.key, loggerPrefix),
        loggerPrefix
      )
    }
    return result
  }

  async function readLocalPayload(descriptor, options = {}) {
    const result = await readLocalWithVersion(descriptor, options)
    return result?.payload ?? null
  }

  function storedNullUnavailable(error) {
    const local = error.code === 'LOCAL_CORRUPT'
    return {
      payload: null,
      meta: createReadMeta({
        source: local ? 'local-unavailable' : 'remote-unavailable',
        degraded: true,
        degradedReason: local ? 'local-corrupt' : 'remote-corrupt',
        writable: false,
      }),
    }
  }

  async function readRemoteWithVersion(storeName, descriptor, options = {}) {
    if (storeName === 'gcs') {
      const keyspace = descriptor.keyspace
      if (isBreakerOpen(keyspace)) {
        // Token safety: breaker-open reads return a local token only as a degraded cache view.
        // If GCS is still down, a following CAS write fails before the token matters; if GCS
        // has recovered, remote-GCS CAS rejects the local token as VERSION_CONFLICT before
        // issuing the write, so the existing retry path re-reads an authoritative generation.
        return readLocalWithVersion(descriptor, options)
      }

      try {
        const result = await readFromGcsWithVersion(descriptor, options)
        recordRemoteOutcome(keyspace, true)
        if (!result) return null
        await promoteRemoteWithGeneration(descriptor, result.payload, result.generation, options)
        return {
          payload: result.payload,
          versionToken: String(result.generation),
        }
      } catch (error) {
        recordRemoteOutcome(keyspace, false, classifyRemoteReadError(error))
        throw error
      }
    }

    const payload = await readFromRemote(storeName, descriptor, options)
    if (payload == null) return null

    if (promoteOnFallback) {
      const localResult = await writeJsonFile(descriptor.localFilePath, payload, options)
      await clearLocalTombstone(descriptor.localFilePath).catch(() => {})
      return {
        payload,
        versionToken: localResult.versionToken,
      }
    }

    return {
      payload,
      versionToken: createLocalVersionToken(serializePayload(payload)),
    }
  }

  async function readRemoteWithLocalVersion(storeName, descriptor, options = {}) {
    const payload = await readFromRemote(storeName, descriptor, options)
    if (payload == null) return null

    if (promoteOnFallback) {
      const localResult = await writeJsonFile(descriptor.localFilePath, payload, options)
      await clearLocalTombstone(descriptor.localFilePath).catch(() => {})
      return {
        payload,
        versionToken: localResult.versionToken,
      }
    }

    return {
      payload,
      versionToken: createLocalVersionToken(serializePayload(payload)),
    }
  }

  async function assertRemoteVersionMatches(
    primaryBackend,
    descriptor,
    expectedVersionToken,
    options = {}
  ) {
    if (!options.remoteCas) return
    if (!isRemoteBackend(primaryBackend)) return

    // Remote CAS is a preflight compare, not an atomic remote compare-and-swap:
    // simultaneous remote writers can both pass before either write lands.
    // Analysis history accepts this under the current single-VM cron model; see
    // docs/decisions/2026-06-05-analysis-history-cas-semantics.md.
    const remote = await readRemoteWithLocalVersion(primaryBackend, descriptor, {
      loggerPrefix,
      ...options,
    })
    const remoteVersionToken = normalizeVersionToken(remote?.versionToken)
    const normalizedExpectedVersionToken = normalizeVersionToken(expectedVersionToken)

    if (remoteVersionToken !== normalizedExpectedVersionToken) {
      throw createVersionConflictError(descriptor.key)
    }
  }

  async function listLocal(descriptor) {
    const rootPath =
      String(localRootPath || '').trim() || path.resolve(String(localPath('') || '').trim())
    const files = await walkLocalFiles(rootPath)
    const items = []

    for (const filePath of files) {
      if (filePath.endsWith('.tombstone')) continue
      if (localOnly() && (await hasLocalTombstone(filePath))) continue
      if (filePath.endsWith('.gcsmeta')) continue
      const key = normalizeLogicalKey(localKeyFromFilePath(filePath, rootPath), {
        allowEmpty: true,
        label: 'local key',
        loggerPrefix,
      })
      if (!key.startsWith(descriptor.prefix)) continue

      const metadata = await headLocalFile(filePath, {
        key,
        pathname: key,
        contentType: 'application/json',
        source: 'local',
      })
      if (!metadata) continue
      items.push(normalizeListedItem(metadata, 'local'))
    }

    return items.sort((left, right) => left.key.localeCompare(right.key))
  }

  function validatePayload(payload, descriptor) {
    // Null is unsupported even when a descriptor-aware custom validator accepts it.
    if (payload === null) throw createInvalidPayloadError(keyspaceId, descriptor.key)
    if (typeof assertPayload === 'function') {
      assertPayload(payload, descriptor)
      return
    }

    if (payload == null) {
      throw createInvalidPayloadError(keyspaceId, descriptor.key)
    }
  }

  async function readViaAuthority(primaryBackend, shadowBackend, descriptor, options = {}) {
    if (authoritySource === 'remote') {
      if (isRemoteBackend(primaryBackend)) {
        const primaryRemote = await readFromRemote(primaryBackend, descriptor, options)
        if (primaryRemote != null) {
          await promoteRemotePayload(descriptor, primaryRemote, options)
          return primaryRemote
        }
      }

      if (isRemoteBackend(shadowBackend)) {
        const shadowRemote = await readFromRemote(shadowBackend, descriptor, options)
        if (shadowRemote != null) {
          await promoteRemotePayload(descriptor, shadowRemote, options)
          return shadowRemote
        }
      }

      if (primaryBackend === 'gcs') return null

      return readLocalPayload(descriptor, options)
    }

    if (await hasLocalTombstone(descriptor.localFilePath)) return null

    const local = await readLocalPayload(descriptor, options)
    if (local != null) return local

    if (isRemoteBackend(primaryBackend)) {
      const primaryRemote = await readFromRemote(primaryBackend, descriptor, options)
      if (primaryRemote != null) {
        await promoteRemotePayload(descriptor, primaryRemote, options)
        return primaryRemote
      }
    }

    if (!isRemoteBackend(shadowBackend)) return null

    const shadowRemote = await readFromRemote(shadowBackend, descriptor, options)
    if (shadowRemote != null) {
      await promoteRemotePayload(descriptor, shadowRemote, options)
    }
    return shadowRemote
  }

  async function serveLocalDegraded(descriptor, options = {}, { degradedReason } = {}) {
    const sidecar = await readLocalSidecar(descriptor.localFilePath).catch(() => null)

    try {
      const payload = await readLocalPayload(descriptor, options)

      return {
        payload,
        meta: createReadMeta({
          source: 'local-cache',
          degraded: true,
          degradedReason: degradedReason || null,
          cacheUpdatedAt: sidecar?.updatedAt || null,
          remoteGeneration: sidecar?.remoteGeneration ?? null,
          writable: false,
        }),
      }
    } catch (error) {
      const logger = options.logger || console
      logger.warn?.(
        `[${loggerPrefix}] local degraded fallback failed for ${descriptor.key}:`,
        error
      )
      return {
        payload: null,
        meta: createReadMeta({
          source: 'local-cache',
          degraded: true,
          degradedReason: appendLocalCorruptReason(degradedReason),
          cacheUpdatedAt: sidecar?.updatedAt || null,
          remoteGeneration: sidecar?.remoteGeneration ?? null,
          writable: false,
        }),
      }
    }
  }

  async function readRemoteGcsWithMeta(descriptor, options = {}) {
    const keyspace = descriptor.keyspace
    if (isBreakerOpen(keyspace)) {
      return serveLocalDegraded(descriptor, options, { degradedReason: 'breaker-open' })
    }

    try {
      const result = await readFromGcsWithVersion(descriptor, options)
      recordRemoteOutcome(keyspace, true)
      if (!result) {
        // Clean miss (GCS 404). By default the meta is null (Phase 2a contract: a clean
        // miss must not resurrect or surface stale local cache state). Opt-in callers can
        // request the local sidecar so they can tell a genuinely-empty keyspace (never
        // had a remote object → no sidecar) apart from a *vanished* object (a sidecar
        // recorded a prior remoteGeneration → the object we knew about is gone). The
        // payload stays null either way; only advisory metadata is surfaced.
        if (options.includeSidecarOnMiss === true) {
          const missSidecar = await readLocalSidecar(descriptor.localFilePath).catch(() => null)
          return {
            payload: null,
            meta: createReadMeta({
              source: 'remote-miss',
              cacheUpdatedAt: missSidecar?.updatedAt ?? null,
              remoteGeneration: missSidecar?.remoteGeneration ?? null,
            }),
          }
        }
        return {
          payload: null,
          meta: createReadMeta({
            source: 'remote-miss',
          }),
        }
      }

      await promoteRemoteWithGeneration(descriptor, result.payload, result.generation, options)
      const sidecar = await readLocalSidecar(descriptor.localFilePath).catch(() => null)

      return {
        payload: result.payload,
        meta: createReadMeta({
          source: 'remote',
          // Missing sidecar means the cache observation time is unknown; do not fabricate one.
          cacheUpdatedAt: sidecar?.updatedAt ?? null,
          remoteGeneration: result.generation == null ? null : String(result.generation),
        }),
      }
    } catch (error) {
      const degradedReason = classifyRemoteReadError(error)
      recordRemoteOutcome(keyspace, false, degradedReason)
      if (degradedReason === 'remote-corrupt') {
        const logger = options.logger || console
        logger.error?.(`[hybrid-store] remote data corruption for ${descriptor.key}`, {
          key: descriptor.key,
          keyspace: descriptor.keyspace,
          gcsKey: descriptor.gcsKey,
          bucketName: descriptor.bucketName,
          reason: degradedReason,
          error,
        })
      }

      // Present null is unusable authority, never permission to resurrect a cached value.
      if (error?.cause?.code === 'STORED_NULL_PAYLOAD') return storedNullUnavailable(error)
      return serveLocalDegraded(descriptor, options, { degradedReason })
    }
  }

  /**
   * `degraded` only describes remote authority reachability: remote-authority GCS
   * can degrade to local cache, while local authority has no remote source to
   * degrade from. Business staleness is source-agnostic and must be resolved by
   * `resolveDegradedFreshness({ payload, sidecar, storeType })` at the caller boundary.
   */
  async function readWithMetaViaAuthority(primaryBackend, shadowBackend, descriptor, options = {}) {
    if (authoritySource === 'remote' && primaryBackend === 'gcs') {
      return readRemoteGcsWithMeta(descriptor, options)
    }

    try {
      if (localOnly()) {
        const result = await readLocalWithVersion(descriptor, options)
        // Existing clients treat this field as an opaque expectedVersion.
        return {
          payload: result?.payload ?? null,
          meta: createReadMeta({
            source: 'local',
            remoteGeneration: result?.versionToken ?? null,
          }),
        }
      }
      const payload = await readViaAuthority(primaryBackend, shadowBackend, descriptor, options)
      return {
        payload,
        meta: createReadMeta({
          // Label by the backend actually serving the payload, including local rollback.
          source:
            authoritySource === 'local' || !isRemoteBackend(primaryBackend) ? 'local' : 'remote',
        }),
      }
    } catch (error) {
      if (
        ['LOCAL_CORRUPT', 'REMOTE_CORRUPT'].includes(error?.code) &&
        error?.cause?.code === 'STORED_NULL_PAYLOAD'
      ) {
        const logger = options.logger || console
        logger.error?.(`[${loggerPrefix}] stored null is unavailable for ${descriptor.key}`, {
          error,
        })
        return storedNullUnavailable(error)
      }
      throw error
    }
  }

  async function readWithVersionViaAuthority(
    primaryBackend,
    shadowBackend,
    descriptor,
    options = {}
  ) {
    if (authoritySource === 'remote') {
      if (primaryBackend === 'gcs') {
        return readRemoteWithVersion(primaryBackend, descriptor, options)
      }

      if (isRemoteBackend(primaryBackend)) {
        const primaryRemote = await readRemoteWithVersion(primaryBackend, descriptor, options)
        if (primaryRemote) return primaryRemote
      }

      if (isRemoteBackend(shadowBackend)) {
        const shadowRemote = await readRemoteWithVersion(shadowBackend, descriptor, options)
        if (shadowRemote) return shadowRemote
      }

      return readLocalWithVersion(descriptor, options)
    }

    const local = await readLocalWithVersion(descriptor, options)
    if (local) return local
    if (await hasLocalTombstone(descriptor.localFilePath)) return null

    if (isRemoteBackend(primaryBackend)) {
      const primaryRemote = await readRemoteWithLocalVersion(primaryBackend, descriptor, options)
      if (primaryRemote) return primaryRemote
    }

    if (!isRemoteBackend(shadowBackend)) return null
    return readRemoteWithLocalVersion(shadowBackend, descriptor, options)
  }

  function descriptorAccessLabel(targetBucketClass) {
    return targetBucketClass === 'public' ? 'public' : 'private'
  }

  async function clearLocalSidecarBestEffort(descriptor, options = {}) {
    const logger = options.logger || console
    try {
      const result = await clearLocalSidecar(descriptor.localFilePath)
      if (result?.status === 'error') {
        logger.warn?.(
          `[${loggerPrefix}] local sidecar clear failed for ${descriptor.key}:`,
          result.error
        )
      }
      return result
    } catch (error) {
      logger.warn?.(`[${loggerPrefix}] local sidecar clear failed for ${descriptor.key}:`, error)
      return null
    }
  }

  /**
   * Remote+GCS mode: primary GCS CAS failure is a hard throw; local promotion
   * and shadow writes are best-effort warn-only paths. Callers must not depend
   * on shadow/local cache consistency after a successful primary CAS result.
   */
  async function writeIfVersionRemoteGcs(descriptor, payload, expectedVersionToken, options = {}) {
    const expectedGeneration = resolveGcsExpectedGeneration(expectedVersionToken, descriptor)
    let primaryResult

    try {
      primaryResult = await writeToGcsIfGeneration(descriptor, payload, expectedGeneration, options)
    } catch (error) {
      if (isGcsPreconditionFailed(error)) {
        throw createVersionConflictError(descriptor.key, error)
      }
      throw error
    }

    const newGeneration = primaryResult?.result?.generation
    if (newGeneration == null || String(newGeneration).trim() === '') {
      throw new Error(
        `[${loggerPrefix}] GCS write did not return a generation for ${descriptor.key}`
      )
    }

    await promoteRemoteWithGeneration(descriptor, payload, newGeneration, options)

    const remoteResults = [primaryResult]
    const remoteErrors = []
    const logger = options.logger || console

    const policy = getPolicy(options)
    if (policy.shadowWrite) {
      const shadowBackend = resolveShadowBackendName(policy.primary)
      if (isRemoteBackend(shadowBackend)) {
        try {
          remoteResults.push(await writeToRemote(shadowBackend, descriptor, payload, options))
        } catch (error) {
          remoteErrors.push({
            backend: shadowBackend,
            error,
          })
          await appendHybridDivergenceMetric(
            {
              key: descriptor.key,
              op: 'shadow-write',
              result: 'remote-write-failed-local-committed',
              backend: shadowBackend,
              errorCode: normalizeErrorCode(error),
            },
            options
          )
          logger.warn?.(
            `[${loggerPrefix}] shadow write failed for ${descriptor.key} (${shadowBackend}):`,
            error
          )
        }
      }
    }

    return {
      key: descriptor.key,
      localPath: descriptor.localFilePath,
      versionToken: String(newGeneration),
      remoteResults,
      remoteErrors,
    }
  }

  return {
    resolveDescriptor(params) {
      return resolveDescriptor(params)
    },

    resolveListDescriptor(prefix = '') {
      return resolveListDescriptor(prefix)
    },

    resolveStoragePolicy(options = {}) {
      return getPolicy(options)
    },

    async read(params, options = {}) {
      const descriptor = resolveDescriptor(params)
      const policy = getPolicy(options)
      const shadowBackend = policy.shadowRead ? resolveShadowBackendName(policy.primary) : null
      return readViaAuthority(policy.primary, shadowBackend, descriptor, {
        loggerPrefix,
        ...options,
      })
    },

    async readWithMeta(params, options = {}) {
      const descriptor = resolveDescriptor(params)
      const policy = getPolicy(options)
      const shadowBackend = policy.shadowRead ? resolveShadowBackendName(policy.primary) : null
      return readWithMetaViaAuthority(policy.primary, shadowBackend, descriptor, {
        loggerPrefix,
        ...options,
      })
    },

    async readWithVersion(params, options = {}) {
      const descriptor = resolveDescriptor(params)
      const policy = getPolicy(options)
      const shadowBackend = policy.shadowRead ? resolveShadowBackendName(policy.primary) : null
      return readWithVersionViaAuthority(policy.primary, shadowBackend, descriptor, {
        loggerPrefix,
        ...options,
      })
    },

    async write(params, payload, options = {}) {
      const descriptor = resolveDescriptor(params)
      validatePayload(payload, descriptor)

      const policy = getPolicy(options)
      const commit = async () => {
        const written = await writeJsonFile(descriptor.localFilePath, payload, {
          loggerPrefix,
          ...options,
        })
        await clearLocalTombstone(descriptor.localFilePath)
        return written
      }
      const localResult = localOnly()
        ? await withLocalCasLock(descriptor.localFilePath, commit)
        : await commit()
      const backends = resolveWriteRemoteBackends(policy)

      const remoteErrors = []
      const remoteResults = []
      const logger = options.logger || console

      for (const backend of backends) {
        try {
          remoteResults.push(await writeToRemote(backend, descriptor, payload, options))
        } catch (error) {
          remoteErrors.push({
            backend,
            error,
          })
          await appendHybridDivergenceMetric(
            {
              key: descriptor.key,
              op: 'write',
              result: 'remote-write-failed-local-committed',
              backend,
              errorCode: normalizeErrorCode(error),
            },
            options
          )
          logger.warn?.(
            `[${loggerPrefix}] remote write failed for ${descriptor.key} (${backend}):`,
            error
          )
        }
      }

      return {
        key: descriptor.key,
        localPath: descriptor.localFilePath,
        localResult,
        remoteResults,
        remoteErrors,
      }
    },

    /**
     * Remote+GCS mode: primary GCS CAS failure is a hard throw; local promotion
     * and shadow writes are best-effort warn-only paths. Callers must not depend
     * on shadow/local cache consistency after a successful primary CAS result.
     */
    async writeIfVersion(params, payload, expectedVersionToken, options = {}) {
      const descriptor = resolveDescriptor(params)
      validatePayload(payload, descriptor)
      const policy = getPolicy(options)

      if (authoritySource === 'remote' && policy.primary === 'gcs') {
        return writeIfVersionRemoteGcs(descriptor, payload, expectedVersionToken, options)
      }

      if (authoritySource === 'remote' && policy.primary === 'vercel') {
        throw new Error('[hybrid-store] remote-native CAS unsupported for Vercel-primary (Phase 1)')
      }

      await assertRemoteVersionMatches(policy.primary, descriptor, expectedVersionToken, options)

      let localResult
      await withLocalCasLock(descriptor.localFilePath, async () => {
        const current =
          (localOnly() || authoritySource === 'local') &&
          (await hasLocalTombstone(descriptor.localFilePath))
            ? null
            : await readJsonFileWithVersion(descriptor.localFilePath, {
                loggerPrefix,
                ...options,
              })
        const currentVersionToken = normalizeVersionToken(current?.versionToken)
        const normalizedExpectedVersionToken = normalizeVersionToken(expectedVersionToken)

        if (currentVersionToken !== normalizedExpectedVersionToken) {
          throw createVersionConflictError(descriptor.key)
        }

        localResult = await writeJsonFile(descriptor.localFilePath, payload, {
          loggerPrefix,
          ...options,
        })
        await clearLocalTombstone(descriptor.localFilePath)
      })

      const backends = resolveWriteRemoteBackends(policy)

      const remoteErrors = []
      const remoteResults = []
      const logger = options.logger || console

      for (const backend of backends) {
        try {
          remoteResults.push(await writeToRemote(backend, descriptor, payload, options))
        } catch (error) {
          remoteErrors.push({
            backend,
            error,
          })
          await appendHybridDivergenceMetric(
            {
              key: descriptor.key,
              op: 'write-if-version',
              result: 'remote-write-failed-local-committed',
              backend,
              errorCode: normalizeErrorCode(error),
            },
            options
          )
          logger.warn?.(
            `[${loggerPrefix}] remote write failed for ${descriptor.key} (${backend}):`,
            error
          )
        }
      }

      return {
        key: descriptor.key,
        localPath: descriptor.localFilePath,
        localResult,
        versionToken: localResult?.versionToken || null,
        remoteResults,
        remoteErrors,
      }
    },

    async list(prefix = '', options = {}) {
      const descriptor = resolveListDescriptor(prefix)
      const policy = getPolicy(options)
      const shadowBackend = policy.shadowRead ? resolveShadowBackendName(policy.primary) : null

      if (localOnly()) return listLocal(descriptor)
      if (authoritySource === 'remote') {
        if (isRemoteBackend(policy.primary)) {
          const primaryRemote = await listFromRemote(policy.primary, descriptor, options)
          // A successful empty inventory is authoritative. Falling through to a
          // shadow/local cache here would resurrect remotely deleted objects.
          return primaryRemote
        }

        if (isRemoteBackend(shadowBackend)) {
          return listFromRemote(shadowBackend, descriptor, options)
        }

        return listLocal(descriptor)
      }

      const localItems = await listLocal(descriptor)
      if (localItems.length > 0) return localItems

      if (isRemoteBackend(policy.primary)) {
        const primaryRemote = await listFromRemote(policy.primary, descriptor, options)
        if (primaryRemote.length > 0) return primaryRemote
      }
      if (!isRemoteBackend(shadowBackend)) return []
      return listFromRemote(shadowBackend, descriptor, options)
    },

    async delete(params, options = {}) {
      const descriptor = resolveDescriptor(params)
      const policy = getPolicy(options)
      const logger = options.logger || console
      const uniqueRemoteBackends = resolveDeleteRemoteBackends(policy)
      const remoteResults = []
      const remoteErrors = []

      const remove = () =>
        deleteLocalFile(descriptor.localFilePath, {
          loggerPrefix,
          ...options,
        })
      const localResult = localOnly()
        ? await withLocalCasLock(descriptor.localFilePath, remove)
        : await remove()
      await clearLocalSidecarBestEffort(descriptor, options)
      const tombstoneResult =
        authoritySource === 'local'
          ? await writeLocalTombstone(descriptor.localFilePath, {
              loggerPrefix,
              ...options,
            })
          : null
      if (tombstoneResult) {
        await clearLocalSidecarBestEffort(descriptor, options)
      }

      for (const backend of uniqueRemoteBackends) {
        try {
          remoteResults.push(await deleteFromRemote(backend, descriptor, options))
        } catch (error) {
          remoteErrors.push({
            backend,
            error,
          })
          await appendHybridDivergenceMetric(
            {
              key: descriptor.key,
              op: 'delete',
              result: 'remote-delete-failed-local-committed',
              backend,
              errorCode: normalizeErrorCode(error),
            },
            options
          )
          logger.warn?.(
            `[${loggerPrefix}] remote delete failed for ${descriptor.key} (${backend}):`,
            error
          )
        }
      }

      const allRemoteDeletesConfirmed =
        remoteErrors.length === 0 &&
        remoteResults.length === uniqueRemoteBackends.length &&
        remoteResults.every((result) => ['deleted', 'missing'].includes(result?.status))
      if (authoritySource === 'local' && allRemoteDeletesConfirmed) {
        await clearLocalTombstone(descriptor.localFilePath)
      }

      return {
        key: descriptor.key,
        localResult,
        tombstoneResult,
        remoteResults,
        remoteErrors,
      }
    },
  }
}
