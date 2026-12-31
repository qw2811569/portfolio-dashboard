import { withPrimaryAccountOwnerAuth } from './_lib/primary-account-auth.js'
import { parseFormattedNumber } from '../src/lib/numericUtils.js'
// Vercel Serverless Function — 策略大腦讀寫
// 本地檔案優先，Blob 為備份
import {
  deleteStoredAnalysisHistoryReport,
  readRecentAnalysisHistoryWithMeta,
  saveAnalysisHistoryReport,
} from './_lib/analysis-history.js'
import {
  LEGACY_EVENTS_KEY,
  LEGACY_HOLDINGS_KEY,
  STRATEGY_BRAIN_KEY,
  appendHoldingsTradeReceipt,
  backupHoldingsBeforeWrite,
  backupPersistentStateBeforeWrite,
  hasHoldingsBackupForPortfolio,
  isHoldingsRemoteAuthorityMisconfigured,
  readBrainObjectWithMeta,
  readBrainWithMeta,
  readHoldingsTradeReceipts,
  writeBrain,
  writeBrainObject,
  writePortfolioHoldingsIfVersion,
} from './_lib/brain-store.js'

const OWNER_PORTFOLIO_ID = 'me'

const EMPTY_BRAIN = {
  version: 4,
  rules: [],
  candidateRules: [],
  checklists: { preEntry: [], preAdd: [], preExit: [] },
  lessons: [],
  commonMistakes: [],
  stats: {},
  lastUpdate: null,
  coachLessons: [],
  evolution: '',
}

const SEED_FALLBACK_FLAG = '__seedFallback'

const MAX_TRADE_BATCH_ITEMS = 200
const MAX_TRADE_BATCH_LENGTH = 40

function sanitizeTradeBatches(raw) {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_TRADE_BATCH_ITEMS) return null
  const seen = new Set()
  const out = []
  for (const item of raw) {
    if (typeof item !== 'string') return null
    const trimmed = item.trim()
    if (!trimmed || trimmed.length > MAX_TRADE_BATCH_LENGTH) return null
    if (seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out.length > 0 ? out : null
}

function getHoldingsPayload(data) {
  if (Array.isArray(data)) return data
  if (Array.isArray(data?.holdings)) return data.holdings
  return data
}

function hasSeedFallbackFlag(value) {
  if (value?.[SEED_FALLBACK_FLAG] === true) return true
  if (!Array.isArray(value)) return false
  return value.some((item) => item?.[SEED_FALLBACK_FLAG] === true)
}

function toPositiveNumber(value) {
  const parsed = parseFormattedNumber(value)
  return parsed != null && parsed > 0 ? parsed : 0
}

function countLiveHoldings(rows) {
  if (!Array.isArray(rows)) return 0
  return rows.filter((item) => {
    const code = String(item?.code || item?.ticker || '').trim()
    return code && toPositiveNumber(item?.qty) > 0
  }).length
}

function createHoldingsGuardError(message, status = 409) {
  const error = new Error(message)
  error.status = status
  return error
}

function hasStoragePriorEvidence(storage) {
  return storage?.remoteGeneration != null || storage?.cacheUpdatedAt != null
}

function normalizeStorageMarker(storage = {}, overrides = {}) {
  return {
    source: storage?.source || 'unknown',
    degraded: storage?.degraded === true,
    degradedReason: storage?.degradedReason || null,
    asOf: storage?.asOf || null,
    cacheUpdatedAt: storage?.cacheUpdatedAt || null,
    remoteGeneration: storage?.remoteGeneration ?? null,
    writable: storage?.writable !== false,
    ...overrides,
  }
}

function createStorageUnavailableBody(storage) {
  return {
    ok: false,
    error: 'storage-unavailable',
    degraded: true,
    storage: normalizeStorageMarker(storage, {
      degraded: true,
      degradedReason: storage?.degradedReason || 'unavailable',
      writable: false,
      lastKnown: false,
    }),
  }
}

function createStorageUnavailableError(message, storage) {
  const error = new Error(message)
  error.status = 503
  error.code = 'STORAGE_UNAVAILABLE'
  error.publicError = 'storage-unavailable'
  if (storage?.publicMessage) error.publicMessage = storage.publicMessage
  error.storage = normalizeStorageMarker(storage, {
    degraded: true,
    degradedReason: storage?.degradedReason || 'unavailable',
    writable: false,
    lastKnown: false,
  })
  return error
}

function createReadThrowResult(error) {
  return {
    payload: null,
    meta: normalizeStorageMarker({
      source: 'read-error',
      degraded: true,
      degradedReason: error?.message || 'read-error',
      writable: false,
    }),
  }
}

function payloadExists(payload) {
  return payload != null
}

function toOpaqueHoldingsVersion(value) {
  return value == null ? null : String(value)
}

function createHoldingsVersionConflictError() {
  const error = new Error('version-conflict')
  error.status = 409
  error.code = 'VERSION_CONFLICT'
  return error
}

function createHoldingsVersionRequiredError() {
  const error = new Error('version-required')
  error.status = 428
  error.code = 'VERSION_REQUIRED'
  return error
}

function assertExpectedHoldingsVersion(previousResult, expectedVersion) {
  const storage = normalizeStorageMarker(previousResult?.meta)
  if (storage.degraded === true || storage.writable === false) return

  const currentVersion = toOpaqueHoldingsVersion(storage.remoteGeneration)
  if (toOpaqueHoldingsVersion(expectedVersion) !== currentVersion) {
    throw createHoldingsVersionConflictError()
  }
}

function mapMetaReadResult({ payload, meta, field, emptyValue }) {
  const storage = normalizeStorageMarker(meta)
  const remoteMissWithPriorEvidence =
    storage.source === 'remote-miss' && hasStoragePriorEvidence(storage)

  if (storage.degraded === true) {
    if (payloadExists(payload)) {
      return {
        status: 200,
        available: true,
        value: payload,
        storage: normalizeStorageMarker(storage, { writable: false, lastKnown: true }),
        body: {
          [field]: payload,
          degraded: true,
          storage: normalizeStorageMarker(storage, { writable: false, lastKnown: true }),
        },
      }
    }

    const body = createStorageUnavailableBody(storage)
    return {
      status: 503,
      available: false,
      value: null,
      storage: body.storage,
      body,
    }
  }

  if (remoteMissWithPriorEvidence) {
    const body = createStorageUnavailableBody({
      ...storage,
      degradedReason: 'remote-miss-with-sidecar',
    })
    return {
      status: 503,
      available: false,
      value: null,
      storage: body.storage,
      body,
    }
  }

  return {
    status: 200,
    available: true,
    value: payloadExists(payload) ? payload : emptyValue,
    storage: normalizeStorageMarker(storage, { lastKnown: false }),
    body: {
      [field]: payloadExists(payload) ? payload : emptyValue,
    },
  }
}

async function mapReadAction({ read, field, emptyValue }) {
  let result
  try {
    result = await read()
  } catch (error) {
    result = createReadThrowResult(error)
  }

  return mapMetaReadResult({
    payload: result?.payload,
    meta: result?.meta,
    field,
    emptyValue,
  })
}

function mapHoldingsMetaReadResult({ payload, meta }) {
  const result = mapMetaReadResult({ payload, meta, field: 'holdings', emptyValue: [] })
  const storage = normalizeStorageMarker(meta)
  const version =
    result.status === 200 && storage.degraded !== true && storage.writable !== false
      ? toOpaqueHoldingsVersion(storage.remoteGeneration)
      : null

  return {
    ...result,
    body: {
      ...result.body,
      version,
    },
  }
}

export async function mapHoldingsReadAction() {
  let result
  try {
    result = await readBrainObjectWithMeta(LEGACY_HOLDINGS_KEY, {
      includeSidecarOnMiss: true,
    })
  } catch (error) {
    result = createReadThrowResult(error)
  }

  // Local-only mode reports `source: 'local'` when `holdings.json` is absent.
  // Distinguish a genuinely new portfolio (no backups ever) from a vanished file (backups exist).
  // `LEGACY_HOLDINGS_KEY` is always the single owner holdings file, so check owner backups only.
  const storage = normalizeStorageMarker(result?.meta)
  if (result?.payload == null && storage.degraded !== true && storage.source === 'local') {
    let hasBackup = false
    try {
      hasBackup = await hasHoldingsBackupForPortfolio(OWNER_PORTFOLIO_ID)
    } catch (error) {
      const body = createStorageUnavailableBody({
        ...storage,
        degradedReason: error?.message || 'holdings-backup-check-failed',
      })
      return {
        status: 503,
        available: false,
        value: null,
        storage: body.storage,
        body: { ...body, version: null },
      }
    }
    if (hasBackup) {
      const body = createStorageUnavailableBody({
        ...storage,
        degradedReason: 'holdings-file-missing-with-backup',
      })
      return {
        status: 503,
        available: false,
        value: null,
        storage: body.storage,
        body: { ...body, version: null },
      }
    }
  }

  const mapped = mapHoldingsMetaReadResult({
    payload: result?.payload,
    meta: result?.meta,
  })
  if (mapped.status === 200) {
    let tradeReceipts = null
    if (!mapped.body.degraded) {
      try {
        tradeReceipts = await readHoldingsTradeReceipts()
      } catch {
        tradeReceipts = null
      }
    }
    return {
      ...mapped,
      body: {
        ...mapped.body,
        tradeReceipts,
      },
    }
  }
  return mapped
}

async function mapHistoryReadAction() {
  let result
  try {
    result = await readRecentAnalysisHistoryWithMeta()
  } catch (error) {
    result = {
      history: null,
      storage: createReadThrowResult(error).meta,
    }
  }

  return mapMetaReadResult({
    payload: result?.history,
    meta: result?.storage,
    field: 'history',
    emptyValue: [],
  })
}

function respondWithReadResult(res, result) {
  return res.status(result.status).json(result.body)
}

function assertHoldingsBackupSafe(backupResult) {
  const failed =
    backupResult?.ok === false ||
    (Array.isArray(backupResult?.remoteErrors) && backupResult.remoteErrors.length > 0)

  if (!failed) return

  throw createStorageUnavailableError('save-holdings blocked: holdings backup failed', {
    source: 'holdings-backup',
    degraded: true,
    degradedReason: 'backup-failed',
    writable: false,
  })
}

function assertPersistentStateBackupSafe(backupResult, action) {
  const failed =
    backupResult?.ok === false ||
    (Array.isArray(backupResult?.remoteErrors) && backupResult.remoteErrors.length > 0)

  if (!failed) return

  throw createStorageUnavailableError(`${action} blocked: previous-state backup failed`, {
    source: 'persistent-state-backup',
    degraded: true,
    degradedReason: 'backup-failed',
    writable: false,
  })
}

function assertPersistentStateWriteSafe(writeResult, action) {
  if (!Array.isArray(writeResult?.remoteErrors) || writeResult.remoteErrors.length === 0) return

  throw createStorageUnavailableError(`${action} failed: authoritative remote write failed`, {
    source: 'persistent-state-write',
    degraded: true,
    degradedReason: 'remote-write-failed',
    writable: false,
  })
}

function isExpectedPersistentStateShape(value, expectedKind) {
  if (expectedKind === 'array') return Array.isArray(value)
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

const EMPTY_METADATA_KEYS = new Set([
  SEED_FALLBACK_FLAG,
  'version',
  'schemaVersion',
  'createdAt',
  'updatedAt',
  'lastUpdate',
])

function isStructurallyEmptyPersistentState(value) {
  if (value == null) return true
  if (typeof value === 'string') return value.trim() === ''
  if (Array.isArray(value)) {
    return value.length === 0 || value.every((item) => isStructurallyEmptyPersistentState(item))
  }
  if (typeof value !== 'object') return false

  const entries = Object.entries(value).filter(([key]) => !EMPTY_METADATA_KEYS.has(key))
  return (
    entries.length === 0 ||
    entries.every(([, itemValue]) => isStructurallyEmptyPersistentState(itemValue))
  )
}

function createPersistentStateGuardError(message, status = 409) {
  const error = new Error(message)
  error.status = status
  return error
}

function assertPersistentStatePreviousSafe(previousResult, { action, expectedKind }) {
  const storage = normalizeStorageMarker(previousResult?.meta)
  const previousPayload = previousResult?.payload ?? null

  if (storage.degraded === true || storage.writable === false) {
    throw createStorageUnavailableError(`${action} blocked: previous read degraded`, {
      ...storage,
      degradedReason: storage.degradedReason || 'previous-read-degraded',
    })
  }

  if (hasStoragePriorEvidence(storage) && previousPayload == null) {
    throw createStorageUnavailableError(`${action} blocked: previous object vanished`, {
      ...storage,
      degradedReason: 'previous-object-vanished',
    })
  }

  if (previousPayload != null && !isExpectedPersistentStateShape(previousPayload, expectedKind)) {
    throw createStorageUnavailableError(`${action} blocked: previous payload shape is unsafe`, {
      ...storage,
      degradedReason: 'previous-payload-invalid',
    })
  }

  return previousPayload
}

export function validatePersistentStateOverwrite(
  incomingPayload,
  { previousPayload = null, expectedKind, action, confirmOverwrite = false } = {}
) {
  if (hasSeedFallbackFlag(incomingPayload)) {
    throw createPersistentStateGuardError(`${action} rejected seed fallback payload`, 400)
  }

  if (!isExpectedPersistentStateShape(incomingPayload, expectedKind)) {
    throw createPersistentStateGuardError(
      `${action} data must be ${expectedKind === 'array' ? 'an array' : 'an object'}`,
      400
    )
  }

  const destructive =
    !isStructurallyEmptyPersistentState(previousPayload) &&
    isStructurallyEmptyPersistentState(incomingPayload)
  if (destructive && confirmOverwrite !== true) {
    throw createPersistentStateGuardError(
      `${action} blocked: empty payload would overwrite non-empty state. Set confirmOverwrite: true to proceed.`
    )
  }

  return { destructive }
}

async function writeNonDestructivePersistentState({
  action,
  sourceKey,
  incomingPayload,
  expectedKind,
  confirmOverwrite,
  readPrevious,
  write,
}) {
  let previousResult
  try {
    previousResult = await readPrevious()
  } catch (error) {
    throw createStorageUnavailableError(`${action} blocked: previous read failed`, {
      source: 'persistent-state-read',
      degraded: true,
      degradedReason: error?.message || 'previous-read-failed',
      writable: false,
    })
  }

  const previousPayload = assertPersistentStatePreviousSafe(previousResult, {
    action,
    expectedKind,
  })
  validatePersistentStateOverwrite(incomingPayload, {
    previousPayload,
    expectedKind,
    action,
    confirmOverwrite,
  })
  const backupResult = await backupPersistentStateBeforeWrite({
    sourceKey,
    previousPayload,
  })
  assertPersistentStateBackupSafe(backupResult, action)
  const writeResult = await write(incomingPayload)
  assertPersistentStateWriteSafe(writeResult, action)
  return writeResult
}

function assertHoldingsRemoteAuthorityConfigured() {
  if (!isHoldingsRemoteAuthorityMisconfigured()) return

  const publicMessage =
    'holdings is remote authority but STORAGE_PRIMARY_PORTFOLIO_HOLDINGS is not gcs; refusing save-holdings to prevent fail-open destructive write.'
  throw createStorageUnavailableError(publicMessage, {
    source: 'holdings-authority',
    degraded: true,
    degradedReason: 'holdings-authority-misconfigured',
    writable: false,
    publicMessage,
  })
}

function assertHoldingsPreviousStateSafe(previousResult, { confirmEmpty = false } = {}) {
  const storage = normalizeStorageMarker(previousResult?.meta)
  const previousPayload = getHoldingsPayload(previousResult?.payload)
  const hasPriorEvidence = hasStoragePriorEvidence(storage)

  if (storage.degraded === true || storage.writable === false) {
    throw createStorageUnavailableError('save-holdings blocked: holdings previous read degraded', {
      ...storage,
      degradedReason: storage.degradedReason || 'previous-read-degraded',
    })
  }

  if (hasPriorEvidence && previousPayload == null) {
    throw createStorageUnavailableError('save-holdings blocked: holdings object vanished', {
      ...storage,
      degradedReason: 'holdings-vanished',
    })
  }

  if (
    hasPriorEvidence &&
    Array.isArray(previousPayload) &&
    previousPayload.length === 0 &&
    confirmEmpty !== true
  ) {
    throw createHoldingsGuardError(
      'save-holdings blocked: prior holdings evidence exists but current payload is empty. Set confirmEmpty: true to proceed.'
    )
  }

  return {
    previousHoldings: Array.isArray(previousPayload) ? previousPayload : [],
  }
}

export function validateHoldingsOverwrite(
  incomingHoldings,
  { previousHoldings = [], confirmOverwrite = false } = {}
) {
  if (hasSeedFallbackFlag(incomingHoldings)) {
    throw createHoldingsGuardError('拒絕寫入 seed fallback holdings', 400)
  }

  if (!Array.isArray(incomingHoldings)) {
    throw createHoldingsGuardError('save-holdings data 必須是 holdings array', 400)
  }

  const previousCount = countLiveHoldings(previousHoldings)
  const incomingCount = countLiveHoldings(incomingHoldings)
  const destructiveReasons = []

  if (incomingHoldings.length === 0 || incomingCount === 0) {
    destructiveReasons.push('empty holdings overwrite')
  }

  if (previousCount > 0 && incomingCount < previousCount / 2) {
    destructiveReasons.push(`holdings count drops from ${previousCount} to ${incomingCount}`)
  }

  if (destructiveReasons.length > 0 && confirmOverwrite !== true) {
    throw createHoldingsGuardError(
      `save-holdings blocked: ${destructiveReasons.join('; ')}. Set confirmOverwrite: true to proceed.`
    )
  }

  return {
    previousCount,
    incomingCount,
    destructive: destructiveReasons.length > 0,
    reasons: destructiveReasons,
  }
}

async function handler(req, res) {
  try {
    // GET — 讀取
    if (req.method === 'GET') {
      const { action } = req.query

      if (action === 'brain') {
        const result = await mapReadAction({
          read: () => readBrainWithMeta(),
          field: 'brain',
          emptyValue: EMPTY_BRAIN,
        })
        return respondWithReadResult(res, result)
      }

      if (action === 'history') {
        return respondWithReadResult(res, await mapHistoryReadAction())
      }

      if (action === 'all') {
        const brainResult = await mapReadAction({
          read: () => readBrainWithMeta(),
          field: 'brain',
          emptyValue: EMPTY_BRAIN,
        })
        const historyResult = await mapHistoryReadAction()

        if (!brainResult.available && !historyResult.available) {
          return res.status(503).json({
            ok: false,
            error: 'storage-unavailable',
            degraded: true,
            brain: null,
            history: null,
            brainStorage: brainResult.storage,
            historyStorage: historyResult.storage,
          })
        }

        return res.status(200).json({
          brain: brainResult.available ? brainResult.value : null,
          history: historyResult.available ? historyResult.value : null,
          brainStorage: brainResult.storage,
          historyStorage: historyResult.storage,
          degraded:
            brainResult.storage?.degraded === true || historyResult.storage?.degraded === true,
        })
      }

      return res.status(400).json({ error: '需要 action 參數 (brain/history/all)' })
    }

    // POST — 寫入
    if (req.method === 'POST') {
      const { action, data } = req.body

      if (action === 'save-brain') {
        await writeNonDestructivePersistentState({
          action,
          sourceKey: STRATEGY_BRAIN_KEY,
          incomingPayload: data,
          expectedKind: 'object',
          confirmOverwrite: req.body?.confirmOverwrite === true,
          readPrevious: () => readBrainWithMeta(),
          write: (payload) => writeBrain(payload),
        })
        return res.status(200).json({ ok: true })
      }

      if (action === 'save-analysis') {
        if (!data?.id || !data?.date) {
          return res.status(400).json({ error: '缺少要儲存的分析記錄資訊' })
        }
        await saveAnalysisHistoryReport(data)
        return res.status(200).json({ ok: true })
      }

      if (action === 'delete-analysis') {
        if (!data?.id || !data?.date) {
          return res.status(400).json({ error: '缺少要刪除的分析記錄資訊' })
        }
        await deleteStoredAnalysisHistoryReport(data)
        return res.status(200).json({ ok: true })
      }

      if (action === 'save-events') {
        await writeNonDestructivePersistentState({
          action,
          sourceKey: LEGACY_EVENTS_KEY,
          incomingPayload: data,
          expectedKind: 'array',
          confirmOverwrite: req.body?.confirmOverwrite === true,
          readPrevious: () =>
            readBrainObjectWithMeta(LEGACY_EVENTS_KEY, { includeSidecarOnMiss: true }),
          write: (payload) => writeBrainObject(LEGACY_EVENTS_KEY, payload),
        })
        return res.status(200).json({ ok: true })
      }

      if (action === 'load-events') {
        const result = await mapReadAction({
          read: () => readBrainObjectWithMeta(LEGACY_EVENTS_KEY, { includeSidecarOnMiss: true }),
          field: 'events',
          emptyValue: [],
        })
        return respondWithReadResult(res, result)
      }

      if (action === 'save-holdings') {
        const holdings = getHoldingsPayload(data)
        const hasExpectedVersion = Object.prototype.hasOwnProperty.call(
          req.body || {},
          'expectedVersion'
        )
        if (!hasExpectedVersion) throw createHoldingsVersionRequiredError()
        const expectedVersion = toOpaqueHoldingsVersion(req.body.expectedVersion)
        assertHoldingsRemoteAuthorityConfigured()
        const previousResult = await readBrainObjectWithMeta(LEGACY_HOLDINGS_KEY, {
          includeSidecarOnMiss: true,
        })
        const previousStorage = normalizeStorageMarker(previousResult?.meta)
        if (
          previousResult?.payload == null &&
          previousStorage.degraded !== true &&
          previousStorage.source === 'local'
        ) {
          const hasBackup = await hasHoldingsBackupForPortfolio(OWNER_PORTFOLIO_ID)
          if (hasBackup) {
            throw createStorageUnavailableError('save-holdings blocked: holdings object vanished', {
              ...previousStorage,
              degradedReason: 'holdings-file-missing-with-backup',
            })
          }
        }
        assertExpectedHoldingsVersion(previousResult, expectedVersion)
        const { previousHoldings } = assertHoldingsPreviousStateSafe(previousResult, {
          confirmEmpty: req.body?.confirmEmpty === true || data?.confirmEmpty === true,
        })
        validateHoldingsOverwrite(holdings, {
          previousHoldings,
          confirmOverwrite: req.body?.confirmOverwrite === true || data?.confirmOverwrite === true,
        })
        const backupResult = await backupHoldingsBeforeWrite({
          portfolioId: req.body?.portfolioId || data?.portfolioId || 'me',
          previousHoldings,
          nextHoldings: holdings,
        })
        assertHoldingsBackupSafe(backupResult)
        const writeResult = await writePortfolioHoldingsIfVersion(holdings, expectedVersion)
        const version = toOpaqueHoldingsVersion(writeResult?.versionToken)
        if (version == null) {
          throw new Error('save-holdings CAS write did not return a version')
        }
        const tradeBatches = sanitizeTradeBatches(req.body?.tradeBatches)
        if (tradeBatches) {
          try {
            await appendHoldingsTradeReceipt({
              batches: tradeBatches,
              version,
              savedAt: new Date().toISOString(),
            })
          } catch (receiptError) {
            console.warn(
              '[api/brain] trade receipt write failed:',
              receiptError?.code || receiptError?.message || 'unknown-error'
            )
          }
        }
        return res.status(200).json({ ok: true, version })
      }

      if (action === 'load-holdings') {
        return respondWithReadResult(res, await mapHoldingsReadAction())
      }

      return res.status(400).json({ error: '未知 action' })
    }

    return res.status(405).json({ error: 'Method not allowed' })
  } catch (err) {
    const status = Number(err?.status || err?.statusCode) || 500
    if (req.body?.action === 'save-holdings' && err?.code === 'VERSION_CONFLICT') {
      return res.status(409).json({ error: 'version-conflict' })
    }
    if (req.body?.action === 'save-holdings' && err?.code === 'VERSION_REQUIRED') {
      return res.status(428).json({ error: 'version-required' })
    }
    if (err?.publicError === 'storage-unavailable' || err?.code === 'STORAGE_UNAVAILABLE') {
      const body = {
        ok: false,
        error: 'storage-unavailable',
        degraded: true,
        storage: err.storage,
      }
      if (err?.publicMessage) body.message = err.publicMessage
      return res.status(status).json(body)
    }
    console.error('[api/brain] write request failed:', err)
    return res.status(status).json({
      ok: false,
      error: err?.message || 'brain request failed',
    })
  }
}

export default withPrimaryAccountOwnerAuth(handler)
