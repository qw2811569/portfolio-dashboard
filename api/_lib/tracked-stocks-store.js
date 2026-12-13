import { localOnly, SSD_POLICY } from './local-authority.js'
import { blobHead, blobPut } from './vercel-blob-store.js'
import { getPrivateBlobToken } from './blob-tokens.js'
import { gcsHead, gcsReadWithVersion, gcsWriteIfGeneration } from './gcs-storage.js'
import {
  appendStorageDivergenceMetric,
  bufferToUtf8,
  defaultScheduleBackgroundTask,
  sha256,
  stableJsonStringify,
} from './storage-divergence-log.js'
import { withLocalWriteLock } from './local-write-lock.js'
import { resolveStorageLocalDataDir } from './local-data-root.js'
import { assertWritableTrackedStocksPayload } from './tracked-stocks-grammar.js'
import { extractBlobPathname, fetchSignedBlobJson } from './signed-url.js'
import path from 'node:path'
import {
  createRemoteCorruptError,
  createStoredNullPayloadError,
  isRemoteParseFailure,
} from './store-read-errors.js'
import {
  createLocalCorruptError,
  createFlatDataPathResolver,
  createLocalVersionToken,
  readJsonFileWithVersion,
  writeJsonFile,
} from './local-json-store.js'

const DEFAULT_PRIMARY_STORE = 'vercel'
// 'local' is the GCS-billing-absent workaround backend (writes to the VM filesystem),
// mirroring the local adapters added to the singleton/hybrid stores in PR #488. Without it,
// STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS=local threw at config-parse time → every
// /api/tracked-stocks POST 500'd (audit: incomplete local migration, 2026-06-15).
const PRIMARY_STORES = new Set(['vercel', 'gcs', 'local'])
const KEYSPACE = 'portfolio.tracked-stocks'
const CONTENT_TYPE = 'application/json'
const CACHE_CONTROL = 'no-store'
const TRACKED_STOCKS_PREFIX = 'tracked-stocks/'

function assertPortfolioId(portfolioId) {
  const normalized = String(portfolioId || '').trim()
  if (!normalized) throw new Error('[tracked-stocks-store] portfolioId is required')
  return normalized
}

function getTrackedStocksKey(portfolioId) {
  return `${TRACKED_STOCKS_PREFIX}${assertPortfolioId(portfolioId)}/latest.json`
}

function parsePrimaryStore(value, { envName, fallback = DEFAULT_PRIMARY_STORE } = {}) {
  const candidate = String(value || '').trim()
  if (!candidate) return fallback
  if (PRIMARY_STORES.has(candidate)) return candidate
  throw new Error(
    `[tracked-stocks-store] ${envName} must be "vercel" or "gcs"; received "${candidate}"`
  )
}

function parseShadowToggle(value, { envName, fallback = false } = {}) {
  const candidate = String(value || '')
    .trim()
    .toLowerCase()
  if (!candidate) return fallback
  if (candidate === 'true') return true
  if (candidate === 'false') return false
  throw new Error(
    `[tracked-stocks-store] ${envName} must be "true" or "false"; received "${String(value)}"`
  )
}

function normalizeStoragePolicy(policy, { source = 'storagePolicyOverride' } = {}) {
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) {
    throw new Error(`[tracked-stocks-store] ${source} must be an object`)
  }

  return {
    primary: parsePrimaryStore(policy.primary, {
      envName: `${source}.primary`,
      fallback: DEFAULT_PRIMARY_STORE,
    }),
    shadowRead:
      typeof policy.shadowRead === 'boolean'
        ? policy.shadowRead
        : parseShadowToggle(policy.shadowRead, {
            envName: `${source}.shadowRead`,
            fallback: false,
          }),
    shadowWrite:
      typeof policy.shadowWrite === 'boolean'
        ? policy.shadowWrite
        : parseShadowToggle(policy.shadowWrite, {
            envName: `${source}.shadowWrite`,
            fallback: false,
          }),
  }
}

function envStoragePolicy() {
  return {
    primary: parsePrimaryStore(process.env.STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS, {
      envName: 'STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS',
      fallback: DEFAULT_PRIMARY_STORE,
    }),
    shadowRead: parseShadowToggle(process.env.STORAGE_SHADOW_READ_PORTFOLIO_TRACKED_STOCKS, {
      envName: 'STORAGE_SHADOW_READ_PORTFOLIO_TRACKED_STOCKS',
      fallback: false,
    }),
    shadowWrite: parseShadowToggle(process.env.STORAGE_SHADOW_WRITE_PORTFOLIO_TRACKED_STOCKS, {
      envName: 'STORAGE_SHADOW_WRITE_PORTFOLIO_TRACKED_STOCKS',
      fallback: false,
    }),
  }
}

/**
 * A PARTIAL override keeps the env for every field it does not name (Codex R18 on #1125:
 * `{ shadowRead: false }` used to normalise with `primary` falling to the default
 * `vercel`, silently overriding a GCS env primary). One merge for the read/write path and
 * for `getTrackedStocksStorageMode`.
 */
function mergeStoragePolicyOverride(envPolicy, override, source) {
  if (typeof override === 'string') {
    return normalizeStoragePolicy({ ...envPolicy, primary: override }, { source })
  }
  if (!override || typeof override !== 'object' || Array.isArray(override)) {
    throw new Error(`[tracked-stocks-store] ${source} must be an object or string`)
  }
  const has = (key) => Object.prototype.hasOwnProperty.call(override, key)
  // a field that is PRESENT but nullish / blank is not "inherit the env" — it is a
  // caller bug that used to fall to the default primary (`vercel`) over a GCS env
  // (Codex R20 on #1125: `{ primary: maybeUndefined, shadowRead: false }`)
  for (const key of ['primary', 'shadowRead', 'shadowWrite']) {
    if (!has(key)) continue
    const value = override[key]
    if (value == null || (typeof value === 'string' && !value.trim())) {
      throw new Error(
        `[tracked-stocks-store] ${source}.${key} is present but empty — omit the field to inherit the env policy`
      )
    }
  }
  return normalizeStoragePolicy(
    {
      primary: has('primary') ? override.primary : envPolicy.primary,
      shadowRead: has('shadowRead') ? override.shadowRead : envPolicy.shadowRead,
      shadowWrite: has('shadowWrite') ? override.shadowWrite : envPolicy.shadowWrite,
    },
    { source }
  )
}

function resolveStoragePolicy(options = {}) {
  if (localOnly()) return SSD_POLICY
  const envPolicy = envStoragePolicy()
  if (options.storagePolicyOverride == null) return envPolicy
  return mergeStoragePolicyOverride(
    envPolicy,
    options.storagePolicyOverride,
    'storagePolicyOverride'
  )
}

function resolveShadowBackendName(primary) {
  // local is the terminal workaround backend — never pair it with a remote shadow (the remote
  // is exactly what's down). Shadow toggles are also disabled in .env.local for local primary.
  if (primary === 'local') return null
  return primary === 'gcs' ? 'vercel' : 'gcs'
}

function resolvePrimaryAndShadow(policy, operation) {
  const shadowEnabled = operation === 'read' ? policy.shadowRead : policy.shadowWrite
  return {
    primary: policy.primary,
    shadow: shadowEnabled ? resolveShadowBackendName(policy.primary) : null,
  }
}

function resolveDescriptor(portfolioId) {
  return {
    portfolioId: assertPortfolioId(portfolioId),
    key: getTrackedStocksKey(portfolioId),
    bucketName: String(process.env.GCS_BUCKET_PRIVATE || '').trim(),
    contentType: CONTENT_TYPE,
    cacheControl: CACHE_CONTROL,
    keyspace: KEYSPACE,
  }
}

function resolveVercelToken(override) {
  const token = String(override || '').trim() || getPrivateBlobToken()
  if (!token) {
    throw new Error('BLOB_READ_WRITE_TOKEN is required for tracked-stocks reads/writes')
  }
  return token
}

function normalizeVersionToken(value) {
  const token = String(value || '').trim()
  return token || null
}

function parseGcsGeneration(versionToken) {
  if (versionToken == null || String(versionToken).trim() === '') return 0

  const generation = Number(versionToken)
  if (!Number.isFinite(generation) || generation < 0) {
    throw new Error(
      `[tracked-stocks-store] GCS version token must be a numeric generation; received "${versionToken}"`
    )
  }

  return generation
}

function serializePayload(payload) {
  return JSON.stringify(payload, null, 2)
}

function hashPayload(payload) {
  return sha256(stableJsonStringify(payload))
}

function hashVersion(versionToken) {
  return versionToken ? sha256(versionToken) : null
}

function createVersionConflictError(key, error) {
  const conflict = new Error(`[tracked-stocks-store] version conflict for ${key}`)
  conflict.name = 'VersionConflictError'
  conflict.code = 'VERSION_CONFLICT'
  conflict.status = 409
  conflict.cause = error
  return conflict
}

function isVercelVersionConflict(error) {
  return ['BlobPreconditionFailedError', 'BlobAlreadyExistsError'].includes(
    String(error?.name || '').trim()
  )
}

function classifyShadowRead(primaryResult, shadowResult, { primary, shadow }) {
  if (!primaryResult && !shadowResult) {
    return {
      matches: true,
      result: 'match',
      primaryHash: null,
      shadowHash: null,
      primaryVersionHash: null,
      shadowVersionHash: null,
      versionComparable: primary === shadow,
      versionResult: 'both-missing',
    }
  }

  if (!primaryResult && shadowResult) {
    return {
      matches: false,
      result: 'primary-miss-shadow-hit',
      primaryHash: null,
      shadowHash: hashPayload(shadowResult.payload),
      primaryVersionHash: null,
      shadowVersionHash: hashVersion(shadowResult.versionToken),
      versionComparable: primary === shadow,
      versionResult: shadowResult.versionToken ? 'shadow-only' : 'shadow-version-missing',
    }
  }

  if (primaryResult && !shadowResult) {
    return {
      matches: false,
      result: 'shadow-miss',
      primaryHash: hashPayload(primaryResult.payload),
      shadowHash: null,
      primaryVersionHash: hashVersion(primaryResult.versionToken),
      shadowVersionHash: null,
      versionComparable: primary === shadow,
      versionResult: primaryResult.versionToken ? 'primary-only' : 'primary-version-missing',
    }
  }

  const primaryHash = hashPayload(primaryResult.payload)
  const shadowHash = hashPayload(shadowResult.payload)
  const primaryVersionHash = hashVersion(primaryResult.versionToken)
  const shadowVersionHash = hashVersion(shadowResult.versionToken)
  const versionComparable = primary === shadow

  if (primaryHash !== shadowHash) {
    return {
      matches: false,
      result: 'mismatch',
      primaryHash,
      shadowHash,
      primaryVersionHash,
      shadowVersionHash,
      versionComparable,
      versionResult: 'payload-mismatch',
    }
  }

  if (!primaryVersionHash || !shadowVersionHash) {
    return {
      matches: false,
      result: 'version-missing',
      primaryHash,
      shadowHash,
      primaryVersionHash,
      shadowVersionHash,
      versionComparable,
      versionResult: 'missing',
    }
  }

  if (versionComparable && primaryVersionHash !== shadowVersionHash) {
    return {
      matches: false,
      result: 'version-mismatch',
      primaryHash,
      shadowHash,
      primaryVersionHash,
      shadowVersionHash,
      versionComparable,
      versionResult: 'mismatch',
    }
  }

  return {
    matches: true,
    result: 'match',
    primaryHash,
    shadowHash,
    primaryVersionHash,
    shadowVersionHash,
    versionComparable,
    versionResult: versionComparable ? 'match' : 'cross-backend-not-compared',
  }
}

function corruptReadError(backend, descriptor, cause, options = {}) {
  if (backend === 'local') {
    return createLocalCorruptError(
      resolveLocalFilePath(descriptor, options),
      cause,
      'tracked-stocks-store'
    )
  }
  return createRemoteCorruptError(backend, descriptor.key, cause, 'tracked-stocks-store')
}

function requireStoredPayload(payload, backend, descriptor, options = {}) {
  if (payload === null) {
    throw corruptReadError(
      backend,
      descriptor,
      createStoredNullPayloadError(descriptor.key, 'tracked-stocks-store'),
      options
    )
  }
  return payload
}

// Default adapters wrap only their stored-body parser. Injected adapters own
// their parser, so use the same provenance rule as singleton on their throws.
async function readBackend(backend, descriptor, options = {}) {
  const injected = options[`${backend}Backend`]
  let result
  try {
    result = await getBackend(backend, options).read(descriptor, options)
  } catch (error) {
    if (injected && isRemoteParseFailure(error)) {
      throw corruptReadError(backend, descriptor, error, options)
    }
    throw error
  }
  if (result === null) return null
  requireStoredPayload(result.payload, backend, descriptor, options)
  return result
}

const defaultVercelBackend = {
  async read(descriptor, { token, headImpl = blobHead, fetchImpl = fetch, origin } = {}) {
    const resolvedToken = resolveVercelToken(token)

    let blob
    try {
      blob = await headImpl(descriptor.key, { token: resolvedToken, access: 'private' })
    } catch (error) {
      if (error?.name === 'BlobNotFoundError') return null
      throw error
    }
    const pathname = extractBlobPathname(blob?.pathname || blob?.url) || descriptor.key
    const payload = await fetchSignedBlobJson(pathname, {
      origin,
      fetchImpl,
      errorKey: descriptor.key,
    })
    return {
      payload: requireStoredPayload(payload, 'vercel', descriptor),
      versionToken: normalizeVersionToken(blob?.etag),
    }
  },

  async readVersion(descriptor, { token, headImpl = blobHead } = {}) {
    const resolvedToken = resolveVercelToken(token)

    try {
      const blob = await headImpl(descriptor.key, {
        token: resolvedToken,
        access: 'private',
      })
      return normalizeVersionToken(blob?.etag)
    } catch (error) {
      if (error?.name === 'BlobNotFoundError') return null
      throw error
    }
  },

  async write(descriptor, payload, expectedVersionToken, { token, putImpl = blobPut } = {}) {
    const resolvedToken = resolveVercelToken(token)
    const normalizedExpectedVersion = normalizeVersionToken(expectedVersionToken)
    const writeOptions = {
      token: resolvedToken,
      addRandomSuffix: false,
      access: 'private',
      contentType: descriptor.contentType,
    }

    if (normalizedExpectedVersion) {
      writeOptions.allowOverwrite = true
      writeOptions.ifMatch = normalizedExpectedVersion
    }

    try {
      await putImpl(descriptor.key, serializePayload(payload), writeOptions)
      return {
        payload,
        versionToken: null,
      }
    } catch (error) {
      if (isVercelVersionConflict(error)) {
        throw createVersionConflictError(descriptor.key, error)
      }
      throw error
    }
  },
}

const defaultGcsBackend = {
  async read(descriptor, { gcsReadWithVersionImpl = gcsReadWithVersion } = {}) {
    if (!descriptor.bucketName) {
      throw new Error('GCS_BUCKET_PRIVATE is required for tracked-stocks reads')
    }

    const result = await gcsReadWithVersionImpl(descriptor.bucketName, descriptor.key)
    if (!result) return null

    const rawBody = bufferToUtf8(result.body)
    let payload
    try {
      payload = JSON.parse(rawBody)
    } catch (error) {
      throw corruptReadError('gcs', descriptor, error)
    }
    return {
      payload: requireStoredPayload(payload, 'gcs', descriptor),
      versionToken: normalizeVersionToken(result.generation),
    }
  },

  async readVersion(descriptor, { gcsHeadImpl = gcsHead } = {}) {
    if (!descriptor.bucketName) {
      throw new Error('GCS_BUCKET_PRIVATE is required for tracked-stocks reads')
    }

    const result = await gcsHeadImpl(descriptor.bucketName, descriptor.key)
    return normalizeVersionToken(result?.generation)
  },

  async write(
    descriptor,
    payload,
    expectedVersionToken,
    { gcsWriteIfGenerationImpl = gcsWriteIfGeneration } = {}
  ) {
    if (!descriptor.bucketName) {
      throw new Error('GCS_BUCKET_PRIVATE is required for tracked-stocks writes')
    }

    try {
      const result = await gcsWriteIfGenerationImpl(
        descriptor.bucketName,
        descriptor.key,
        serializePayload(payload),
        parseGcsGeneration(expectedVersionToken),
        {
          contentType: descriptor.contentType,
          cacheControl: descriptor.cacheControl,
          public: false,
        }
      )

      return {
        payload,
        versionToken: normalizeVersionToken(result?.generation),
      }
    } catch (error) {
      if (error?.code === 'PRECONDITION_FAILED') {
        throw createVersionConflictError(descriptor.key, error)
      }
      throw error
    }
  },
}

function resolveLocalDataDir(options = {}) {
  return String(options.localDataDir || '').trim() || resolveStorageLocalDataDir()
}

function resolveLocalFilePath(descriptor, options = {}) {
  // Flat resolver (key `/`→`__`), matching the other local-migrated hybrid stores
  // (analysis-history-store, brain-store, chips-snapshot-store).
  return createFlatDataPathResolver(resolveLocalDataDir(options))(descriptor.key)
}

async function readLocalTrackedStocks(descriptor, options = {}) {
  const result = await readJsonFileWithVersion(resolveLocalFilePath(descriptor, options), {
    logger: options.logger || console,
    loggerPrefix: 'tracked-stocks-store',
  })
  if (!result) return null
  return { payload: result.payload, versionToken: result.versionToken }
}

// Local filesystem backend (GCS-billing-absent workaround). Approximates the remote backends'
// compare-and-swap with a content-hash version token: read current version, reject on mismatch,
// then atomic-write. The single-VM tracked-stocks write rate is low and the caller retries on
// conflict (api/tracked-stocks.js), so the read-compare-write window is acceptable.
const defaultLocalBackend = {
  async read(descriptor, options = {}) {
    return readLocalTrackedStocks(descriptor, options)
  },

  async readVersion(descriptor, options = {}) {
    const result = await readLocalTrackedStocks(descriptor, options)
    return result ? result.versionToken : null
  },

  async write(descriptor, payload, expectedVersionToken, options = {}) {
    const commit = async () => {
      const current = await readLocalTrackedStocks(descriptor, options)
      const currentVersion = current ? current.versionToken : null
      const expected = normalizeVersionToken(expectedVersionToken)
      if (expected !== currentVersion) {
        throw createVersionConflictError(
          descriptor.key,
          new Error(
            `local version mismatch (expected ${expected || 'none'}, found ${currentVersion || 'none'})`
          )
        )
      }
      await writeJsonFile(resolveLocalFilePath(descriptor, options), payload, {
        logger: options.logger || console,
        loggerPrefix: 'tracked-stocks-store',
      })
      return { payload, versionToken: createLocalVersionToken(serializePayload(payload)) }
    }
    return localOnly()
      ? withLocalWriteLock(resolveLocalFilePath(descriptor, options), commit)
      : commit()
  },
}

function getBackend(name, overrides = {}) {
  if (name === 'gcs') return overrides.gcsBackend || defaultGcsBackend
  if (name === 'local') return overrides.localBackend || defaultLocalBackend
  return overrides.vercelBackend || defaultVercelBackend
}

async function appendDivergenceForShadowWrite(
  descriptor,
  payload,
  primary,
  shadow,
  shadowVersionToken,
  error,
  options
) {
  const logger = options.logger || console

  try {
    await appendStorageDivergenceMetric(
      {
        keyspace: descriptor.keyspace,
        portfolioId: descriptor.portfolioId,
        key: descriptor.key,
        primary,
        shadow,
        op: 'write',
        result:
          error?.code === 'VERSION_CONFLICT' ? 'shadow-version-conflict' : 'shadow-write-failed',
        payloadHash: hashPayload(payload),
        shadowVersionHash: hashVersion(shadowVersionToken),
      },
      options
    )
  } catch (metricError) {
    logger.warn?.(
      `[tracked-stocks-store] failed to append divergence metric for ${descriptor.key}:`,
      metricError
    )
  }
}

export function getTrackedStocksStorageMode(override) {
  if (localOnly()) return SSD_POLICY
  const envPolicy = envStoragePolicy()
  if (override == null) return envPolicy
  return mergeStoragePolicyOverride(envPolicy, override, 'override')
}

async function readShadowVersionToken(shadowBackend, descriptor, options) {
  const shadowResult =
    typeof shadowBackend.readVersion === 'function'
      ? await shadowBackend.readVersion(descriptor, options)
      : (await shadowBackend.read(descriptor, options))?.versionToken || null

  return normalizeVersionToken(shadowResult)
}

// (the shadow drain never reads the primary: the per-key slot IS the latest primary success —
// Codex R22 on #1125 — so there is no reconcile read left whose null / malformed result
// could be copied to the shadow)

/**
 * One shadow-write DRAIN per key PER PROCESS (Codex R22 / R24 on #1125): a module-level
 * map, keyed by descriptor key only — the scheduler is not part of the identity. Every
 * successful primary write only replaces the key's `latest` slot; the first one schedules
 * a drain, later ones do not schedule a second task that could overtake it. The drain
 * writes the slot's payload and loops (after success AND after failure) while a newer
 * primary success replaced the slot meanwhile — so the shadow converges on the newest
 * primary this process wrote, whatever order tasks start in; there is no primary read at
 * all. The guarantee is PER PROCESS: it holds only while exactly one writer process owns
 * a key. Two processes writing the same key can leave the shadow one revision behind
 * WITHOUT any divergence metric — `writeShadowOnce` below treats a conflict whose retry
 * succeeds as `{ ok: true }` (Codex R26 on #1125; witness in tests/api/tracked-stocks-store
 * .test.js "two writer PROCESSES"). Enforcement is the jcv-api process topology: PM2 pins
 * one fork instance (deploy/pm2-ecosystem.config.cjs) and the server refuses to boot as a
 * cluster worker / second instance (scripts/vercel-api-server-topology.mjs). A second
 * writer under another supervisor or VM needs shared-store per-key fencing (decision §2.2).
 */
async function writeShadowOnce(shadowBackend, descriptor, payload, options) {
  let versionToken = null
  try {
    versionToken = await readShadowVersionToken(shadowBackend, descriptor, options)
    await shadowBackend.write(descriptor, payload, versionToken, options)
    return { ok: true }
  } catch (error) {
    if (error?.code !== 'VERSION_CONFLICT') return { ok: false, error, versionToken }
    try {
      versionToken = await readShadowVersionToken(shadowBackend, descriptor, options)
      await shadowBackend.write(descriptor, payload, versionToken, options)
      return { ok: true }
    } catch (retryError) {
      return { ok: false, error: retryError, versionToken }
    }
  }
}

const drainSlots = new Map()
function drainSlotFor(key) {
  if (!drainSlots.has(key)) drainSlots.set(key, { latest: null, running: false })
  return drainSlots.get(key)
}
/** tests only: forget every drain slot (a test that never ran its captured task would otherwise leave `running` set) */
export function __resetTrackedStocksShadowDrainsForTests() {
  drainSlots.clear()
}

export async function readTrackedStocks(portfolioId, options = {}) {
  const descriptor = resolveDescriptor(portfolioId)
  const policy = resolveStoragePolicy(options)
  const { primary, shadow } = resolvePrimaryAndShadow(policy, 'read')
  const logger = options.logger || console
  const scheduleBackgroundTask = options.scheduleBackgroundTask || defaultScheduleBackgroundTask

  const shadowReadPromise = shadow
    ? readBackend(shadow, descriptor, options).catch((error) => ({ shadowReadError: error }))
    : null

  const primaryResult = await readBackend(primary, descriptor, options)
  if (!shadowReadPromise) return primaryResult

  scheduleBackgroundTask(async () => {
    try {
      const shadowOutcome = await shadowReadPromise
      if (shadowOutcome?.shadowReadError) {
        logger.warn?.(
          `[tracked-stocks-store] shadow read failed for ${descriptor.key} (${primary} primary -> ${shadow} shadow):`,
          shadowOutcome.shadowReadError
        )
        return
      }

      const comparison = classifyShadowRead(primaryResult, shadowOutcome, { primary, shadow })

      try {
        await appendStorageDivergenceMetric(
          {
            keyspace: descriptor.keyspace,
            portfolioId: descriptor.portfolioId,
            key: descriptor.key,
            primary,
            shadow,
            op: 'read',
            result: comparison.result,
            primaryHash: comparison.primaryHash,
            shadowHash: comparison.shadowHash,
            primaryVersionHash: comparison.primaryVersionHash,
            shadowVersionHash: comparison.shadowVersionHash,
            versionComparable: comparison.versionComparable,
            versionResult: comparison.versionResult,
          },
          options
        )
      } catch (error) {
        logger.warn?.(
          `[tracked-stocks-store] failed to append divergence metric for ${descriptor.key}:`,
          error
        )
      }

      if (!comparison.matches) {
        logger.warn?.(
          `[tracked-stocks-store] shadow read divergence for ${descriptor.key}: payload ${primary}=${comparison.primaryHash || 'miss'} ${shadow}=${comparison.shadowHash || 'miss'} version=${comparison.versionResult}`
        )
      }
    } catch (error) {
      logger.warn?.(
        `[tracked-stocks-store] shadow read compare failed for ${descriptor.key}:`,
        error
      )
    }
  })

  return primaryResult
}

export async function writeTrackedStocksIfVersion(
  portfolioId,
  payload,
  expectedVersionToken,
  options = {}
) {
  const descriptor = resolveDescriptor(portfolioId)
  // the write boundary enforces the reader's grammar: a payload the strict reader would
  // refuse is never persisted (Codex R18 on #1125)
  assertWritableTrackedStocksPayload(payload, { key: descriptor.key })
  const policy = resolveStoragePolicy(options)
  const { primary, shadow } = resolvePrimaryAndShadow(policy, 'write')
  const logger = options.logger || console
  const scheduleBackgroundTask = options.scheduleBackgroundTask || defaultScheduleBackgroundTask

  const primaryBackend = getBackend(primary, options)
  const primaryResult = await primaryBackend.write(
    descriptor,
    payload,
    expectedVersionToken,
    options
  )

  if (!shadow) return primaryResult

  const slot = drainSlotFor(descriptor.key)
  slot.latest = { payload: primaryResult?.payload ?? payload }
  if (slot.running) return primaryResult
  slot.running = true

  scheduleBackgroundTask(async () => {
    const shadowBackend = getBackend(shadow, options)
    for (;;) {
      const target = slot.latest
      const outcome = await writeShadowOnce(shadowBackend, descriptor, target.payload, options)
      if (!outcome.ok) {
        // failed after the one conflict retry: record the divergence and end this drain —
        // the next primary success starts a fresh one
        logger.warn?.(
          `[tracked-stocks-store] shadow write failed for ${descriptor.key} (${primary} primary -> ${shadow} shadow):`,
          outcome.error
        )
        await appendDivergenceForShadowWrite(
          descriptor,
          target.payload,
          primary,
          shadow,
          outcome.versionToken,
          outcome.error,
          options
        )
        // symmetric with the success branch (Codex R24 on #1125): a newer primary success
        // that landed while this write / metric append was in flight was NOT given its
        // own task (`running` was true) — it is ours to drain, not to swallow
        if (slot.latest !== target) continue
        slot.running = false
        return
      }
      // a newer primary success replaced the slot while this write was in flight: loop
      if (slot.latest !== target) continue
      slot.running = false
      return
    }
  })

  return primaryResult
}
