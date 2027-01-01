import { isUsableDailyReport } from '../../src/lib/dailyReportContract.js'
import {
  ANALYSIS_HISTORY_INDEX_KEY,
  ANALYSIS_HISTORY_PREFIX,
  analysisHistoryStore,
  deleteAnalysisHistoryObject,
  getAnalysisHistoryKey,
  listAnalysisHistoryObjects,
  normalizeAnalysisHistoryIndexPayload,
  readAnalysisHistoryIndexWithVersion,
  readAnalysisHistoryObject,
  writeAnalysisHistoryIndexIfVersion,
  writeAnalysisHistoryRecord,
} from './analysis-history-store.js'

const ANALYSIS_HISTORY_LIMIT = 30
export const ANALYSIS_HISTORY_INDEX_MAX_AGE_MS = 6 * 60 * 60 * 1000

export { ANALYSIS_HISTORY_INDEX_KEY, ANALYSIS_HISTORY_PREFIX, getAnalysisHistoryKey }

function normalizeAnalysisHistoryStage(stage) {
  const normalized = String(stage || '').trim()
  return normalized || 'legacy'
}

function normalizeAnalysisHistoryPortfolioId(portfolioId) {
  const normalized = String(portfolioId || '').trim()
  return normalized || 'me'
}

function normalizeAnalysisHistoryFormat(reportFormat) {
  return String(reportFormat || '').trim()
}

function normalizeAnalysisHistoryId(id) {
  return String(id ?? '').trim()
}

function createInvalidAnalysisHistoryDateError(date) {
  const error = new Error(`[analysis-history] invalid date format: ${String(date || '').trim()}`)
  error.code = 'INVALID_DATE_FORMAT'
  return error
}

function normalizeAnalysisHistoryDateKey(date, { strict = false } = {}) {
  const raw = String(date || '').trim()
  if (!raw) {
    if (strict) throw createInvalidAnalysisHistoryDateError(date)
    return ''
  }

  const match = raw.match(/^(\d{4})[/-](\d{2})[/-](\d{2})$/)
  if (match) return `${match[1]}/${match[2]}/${match[3]}`
  if (strict) throw createInvalidAnalysisHistoryDateError(date)
  return raw
}

function getAnalysisHistoryRecordKey(report) {
  const id = normalizeAnalysisHistoryId(report?.id)
  if (id) return `id:${id}`
  const generated = String(report?.generatedAt || report?.time || '').trim()
  if (!generated) {
    // Unidentifiable reports must be visibly over-retained, not silently merged.
    return [
      'fp-unkeyable',
      normalizeAnalysisHistoryDateKey(report?.date),
      normalizeAnalysisHistoryStage(report?.analysisStage),
      Math.max(1, Number(report?.analysisVersion) || 1),
      Math.random().toString(36).slice(2, 10),
    ].join('|')
  }
  return [
    'fp',
    normalizeAnalysisHistoryDateKey(report?.date),
    normalizeAnalysisHistoryStage(report?.analysisStage),
    Math.max(1, Number(report?.analysisVersion) || 1),
    generated,
  ].join('|')
}

export function normalizeHistoryReports(reports) {
  const byRecord = new Map()
  ;(Array.isArray(reports) ? reports : []).forEach((report) => {
    if (!report || typeof report !== 'object') return
    const key = getAnalysisHistoryRecordKey(report)
    const prev = byRecord.get(key)
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    const reportId = Number(report.id) || 0
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    const prevId = Number(prev?.id) || 0
    if (!prev || reportId > prevId) {
      byRecord.set(key, report)
    }
  })
  return (
    Array.from(byRecord.values())
      // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
      .sort((a, b) => (Number(b?.id) || 0) - (Number(a?.id) || 0))
      .slice(0, ANALYSIS_HISTORY_LIMIT)
  )
}

export function isAnalysisHistoryIndexCacheFresh(syncedAt, { now = new Date() } = {}) {
  const syncedMs = Date.parse(String(syncedAt || ''))
  const nowMs = new Date(now).getTime()
  if (!Number.isFinite(syncedMs) || !Number.isFinite(nowMs)) return false
  return nowMs - syncedMs <= ANALYSIS_HISTORY_INDEX_MAX_AGE_MS
}

function hasStoragePriorEvidence(storage) {
  return storage?.remoteGeneration != null || storage?.cacheUpdatedAt != null
}

function classifyAnalysisHistoryReadError(error) {
  if (error?.code === 'REMOTE_CORRUPT') return 'remote-corrupt'
  if (error instanceof SyntaxError) return 'corrupt-json'
  const numericCode = Number(error?.code || error?.status || error?.statusCode)
  if ([401, 403].includes(numericCode)) return 'permission'
  if (Number.isFinite(numericCode) && numericCode >= 500) return 'transient'
  const text = [error?.code, error?.name, error?.message].filter(Boolean).join(' ').toLowerCase()
  if (
    [
      'transient',
      'retry',
      'unavailable',
      'timeout',
      'timedout',
      'network',
      'socket hang up',
      'econnreset',
      'service unavailable',
    ].some((needle) => text.includes(needle))
  ) {
    return 'transient'
  }
  return 'remote-error'
}

function normalizeAnalysisHistoryStorage(storage = {}, overrides = {}) {
  return {
    source: storage?.source || 'analysis-history',
    degraded: storage?.degraded === true,
    degradedReason: storage?.degradedReason || null,
    asOf: storage?.asOf || null,
    cacheUpdatedAt: storage?.cacheUpdatedAt || null,
    remoteGeneration: storage?.remoteGeneration ?? null,
    writable: storage?.writable !== false,
    ...overrides,
  }
}

function createUnavailableAnalysisHistoryResult(storage, error, fallbackHistory = null) {
  const history = Array.isArray(fallbackHistory) ? fallbackHistory : null
  return {
    history,
    storage: normalizeAnalysisHistoryStorage(storage, {
      degraded: true,
      degradedReason: storage?.degradedReason || classifyAnalysisHistoryReadError(error),
      writable: false,
      lastKnown: history != null,
    }),
  }
}

function normalizeIndexHistoryForMetaRead(indexResult, options = {}) {
  const normalizedPayload = normalizeAnalysisHistoryIndexPayload(indexResult?.payload)
  const reports = Array.isArray(normalizedPayload.reports) ? normalizedPayload.reports : []
  const normalized = normalizeHistoryReports(reports)
  const fresh =
    !normalizedPayload.legacy &&
    isAnalysisHistoryIndexCacheFresh(normalizedPayload.syncedAt, {
      now: options.now || new Date(),
    })

  return {
    history: normalized,
    fresh,
  }
}

export async function readNormalizedAnalysisHistoryIndex(options = {}) {
  const cachedResult = await readAnalysisHistoryIndexWithVersion(options)
  const cached = cachedResult?.payload || []
  if (!Array.isArray(cached) || cached.length === 0) return []
  if (
    cachedResult?.legacy ||
    !isAnalysisHistoryIndexCacheFresh(cachedResult?.syncedAt, { now: options.now || new Date() })
  ) {
    return []
  }

  const normalized = normalizeHistoryReports(cached)
  return normalized
}

export async function readRecentAnalysisHistory(options = {}) {
  const cached = await readNormalizedAnalysisHistoryIndex(options)
  if (cached.length > 0) return cached

  const items = await listAnalysisHistoryObjects(ANALYSIS_HISTORY_PREFIX, options)
  if (items.length === 0) return []

  const history = []
  for (const item of items
    .slice()
    .sort(
      (left, right) =>
        new Date(right?.uploadedAt || 0).getTime() - new Date(left?.uploadedAt || 0).getTime()
    )
    .slice(0, ANALYSIS_HISTORY_LIMIT)) {
    const report = await readAnalysisHistoryObject(item.key, options)
    if (report) history.push(report)
  }

  const normalized = normalizeHistoryReports(history)
  return normalized
}

export async function readRecentAnalysisHistoryWithMeta(options = {}) {
  let indexResult
  try {
    indexResult = await analysisHistoryStore.readWithMeta(ANALYSIS_HISTORY_INDEX_KEY, {
      includeSidecarOnMiss: true,
      ...options,
    })
  } catch (error) {
    return createUnavailableAnalysisHistoryResult(
      { source: 'analysis-history-index', degraded: true, writable: false },
      error
    )
  }

  const indexStorage = normalizeAnalysisHistoryStorage(indexResult?.meta)
  const indexHistory = normalizeIndexHistoryForMetaRead(indexResult, options)
  const fallbackHistory = indexHistory.history.length > 0 ? indexHistory.history : null

  if (indexStorage.degraded === true) {
    return {
      history: fallbackHistory,
      storage: normalizeAnalysisHistoryStorage(indexStorage, {
        writable: false,
        lastKnown: fallbackHistory != null,
      }),
    }
  }

  if (indexStorage.source === 'remote-miss' && hasStoragePriorEvidence(indexStorage)) {
    return {
      history: null,
      storage: normalizeAnalysisHistoryStorage(indexStorage, {
        degraded: true,
        degradedReason: 'remote-miss-with-sidecar',
        writable: false,
        lastKnown: false,
      }),
    }
  }

  if (indexHistory.fresh && indexHistory.history.length > 0) {
    return {
      history: indexHistory.history,
      storage: normalizeAnalysisHistoryStorage(indexStorage, { lastKnown: false }),
    }
  }

  let items
  try {
    items = await listAnalysisHistoryObjects(ANALYSIS_HISTORY_PREFIX, options)
  } catch (error) {
    return createUnavailableAnalysisHistoryResult(
      normalizeAnalysisHistoryStorage(indexStorage, {
        source: 'analysis-history-list',
      }),
      error,
      fallbackHistory
    )
  }

  if (!Array.isArray(items) || items.length === 0) {
    return {
      history: [],
      storage: normalizeAnalysisHistoryStorage(indexStorage, { lastKnown: false }),
    }
  }

  const history = []
  try {
    for (const item of items
      .slice()
      .sort(
        (left, right) =>
          new Date(right?.uploadedAt || 0).getTime() - new Date(left?.uploadedAt || 0).getTime()
      )
      .slice(0, ANALYSIS_HISTORY_LIMIT)) {
      const report = await readAnalysisHistoryObject(item.key, options)
      if (report) history.push(report)
    }
  } catch (error) {
    return createUnavailableAnalysisHistoryResult(
      normalizeAnalysisHistoryStorage(indexStorage, {
        source: 'analysis-history-record',
      }),
      error,
      fallbackHistory
    )
  }

  return {
    history: normalizeHistoryReports(history),
    storage: normalizeAnalysisHistoryStorage(indexStorage, { lastKnown: false }),
  }
}

export async function updateAnalysisHistoryIndex(report, options = {}) {
  let attempts = 0
  while (attempts++ < 3) {
    const current = await readAnalysisHistoryIndexWithVersion(options)
    const next = normalizeHistoryReports([report, ...(current?.payload || [])])
    try {
      await writeAnalysisHistoryIndexIfVersion(next, current?.versionToken || null, options)
      return next
    } catch (error) {
      if (error?.code === 'VERSION_CONFLICT' && attempts < 3) continue
      throw error
    }
  }

  throw new Error('[analysis-history] failed to update analysis history index after CAS retries')
}

function assertAnalysisHistoryObjectDeleteSucceeded(report, result, options = {}) {
  const primary = getAnalysisHistoryPrimaryStore(options)
  if (primary === 'local' && ['deleted', 'missing'].includes(result?.localResult?.status)) return
  const remoteResults = Array.isArray(result?.remoteResults) ? result.remoteResults : []
  const confirmedPrimaryDelete = remoteResults.some(
    (item) => item?.backend === primary && ['deleted', 'missing'].includes(item?.status)
  )
  const remoteErrors = filterConfirmedShadowRemoteErrors(
    Array.isArray(result?.remoteErrors) ? result.remoteErrors : [],
    primary,
    confirmedPrimaryDelete
  )
  if (remoteErrors.length === 0 && confirmedPrimaryDelete) return

  const error = new Error(
    `[analysis-history] failed to delete report object ${getAnalysisHistoryKey(report)}`
  )
  error.code = 'DELETE_FAILED'
  error.remoteErrors = remoteErrors
  error.cause =
    remoteErrors[0]?.error ||
    new Error(`[analysis-history] primary ${primary} delete was not confirmed`)
  throw error
}

function getAnalysisHistoryPrimaryStore(options = {}) {
  return analysisHistoryStore.resolveStoragePolicy(options).primary
}

function resolveAnalysisHistoryShadowBackendName(primary) {
  return primary === 'gcs' ? 'vercel' : 'gcs'
}

function filterConfirmedShadowRemoteErrors(remoteErrors, primary, confirmedPrimaryOperation) {
  if (!confirmedPrimaryOperation) return remoteErrors
  const shadowBackend = resolveAnalysisHistoryShadowBackendName(primary)
  return remoteErrors.filter((item) => item?.backend !== shadowBackend)
}

function createAnalysisHistoryCasRetriesExhaustedError(action, report, attemptCount, cause) {
  const reportId = normalizeAnalysisHistoryId(report?.id)
  const reportKey = report?.date && reportId ? getAnalysisHistoryKey(report) : null
  const error = new Error(
    `[analysis-history] failed to ${action} after ${attemptCount} CAS retries for report ${reportId || 'unknown'}`
  )
  error.code = 'VERSION_CONFLICT_RETRIES_EXHAUSTED'
  error.cause = cause
  error.reportId = reportId || null
  error.reportKey = reportKey
  error.attemptCount = attemptCount
  error.context = {
    action,
    reportId: error.reportId,
    reportKey,
    attemptCount,
    lastErrorCode: cause?.code || null,
  }
  return error
}

function getFatalAnalysisHistoryRemoteErrors(result, options = {}) {
  const primary = getAnalysisHistoryPrimaryStore(options)
  const remoteResults = Array.isArray(result?.remoteResults) ? result.remoteResults : []
  const confirmedPrimaryWrite = remoteResults.some(
    (item) => item?.backend === primary && item?.status === 'written'
  )
  return filterConfirmedShadowRemoteErrors(
    Array.isArray(result?.remoteErrors) ? result.remoteErrors : [],
    primary,
    confirmedPrimaryWrite
  )
}

function assertAnalysisHistoryRemoteWriteSucceeded(action, result, options = {}) {
  const primary = getAnalysisHistoryPrimaryStore(options)
  if (primary === 'local' && result?.localResult?.status === 'written') return
  const remoteResults = Array.isArray(result?.remoteResults) ? result.remoteResults : []
  const remoteErrors = getFatalAnalysisHistoryRemoteErrors(result, options)
  const confirmedPrimaryWrite = remoteResults.some(
    (item) => item?.backend === primary && item?.status === 'written'
  )
  if (remoteErrors.length === 0 && confirmedPrimaryWrite) return

  const error = new Error(`[analysis-history] failed to ${action}`)
  error.code = 'REMOTE_WRITE_FAILED'
  error.remoteErrors = remoteErrors
  error.cause =
    remoteErrors[0]?.error ||
    new Error(`[analysis-history] primary ${primary} write was not confirmed`)
  throw error
}

export async function restoreAnalysisHistoryIndexRecords(reports, options = {}) {
  const records = (Array.isArray(reports) ? reports : [reports]).filter(
    (report) => report && typeof report === 'object'
  )
  if (records.length === 0) return { restored: false, reports: [] }

  let attempts = 0
  while (attempts++ < 3) {
    const current = await readAnalysisHistoryIndexWithVersion(options)
    const currentReports = Array.isArray(current?.payload) ? current.payload : []
    const currentRecordKeys = new Set(
      currentReports.map((item) => getAnalysisHistoryRecordKey(item))
    )
    const missingRecords = records.filter(
      (report) => !currentRecordKeys.has(getAnalysisHistoryRecordKey(report))
    )
    if (missingRecords.length === 0) {
      return { restored: false, reports: currentReports }
    }

    const next = normalizeHistoryReports([...missingRecords, ...currentReports])
    try {
      const result = await writeAnalysisHistoryIndexIfVersion(
        next,
        current?.versionToken || null,
        options
      )
      assertAnalysisHistoryRemoteWriteSucceeded(
        'restore deleted reports in analysis history index',
        result,
        options
      )
      return { restored: true, reports: next }
    } catch (error) {
      if (error?.code === 'VERSION_CONFLICT' && attempts < 3) continue
      throw error
    }
  }

  throw new Error('[analysis-history] failed to restore analysis history index after CAS retries')
}

export async function restoreAnalysisHistoryIndexRecord(report, options = {}) {
  return restoreAnalysisHistoryIndexRecords([report], options)
}

async function restoreDeletedAnalysisHistoryReport(report, options = {}) {
  let objectWriteResult = null
  try {
    objectWriteResult = await writeAnalysisHistoryRecord(report, null, null, options)
    assertAnalysisHistoryRemoteWriteSucceeded(
      'restore deleted analysis history report object',
      objectWriteResult,
      options
    )
  } catch (error) {
    throw error
  }

  try {
    await restoreAnalysisHistoryIndexRecord(report, options)
  } catch (error) {
    const restoredKey = getAnalysisHistoryKey(report)
    const wrapped = new Error(
      '[analysis-history] restored report object but failed to restore analysis history index'
    )
    wrapped.code = 'RESTORE_INDEX_FAILED_AFTER_OBJECT_RESTORE'
    wrapped.cause = error
    wrapped.restoredKey = restoredKey
    wrapped.objectWriteResult = objectWriteResult

    try {
      const rollbackResult = await deleteAnalysisHistoryObject(restoredKey, options)
      assertAnalysisHistoryObjectDeleteSucceeded(report, rollbackResult, options)
      wrapped.objectRollbackResult = rollbackResult
    } catch (rollbackError) {
      const orphan = new Error(
        '[analysis-history] restored report object but failed to restore analysis history index and failed to delete the restored object'
      )
      orphan.code = 'DELETE_ROLLBACK_ORPHAN_CREATED'
      orphan.cause = error
      orphan.indexRestoreError = error
      orphan.objectRollbackError = rollbackError
      orphan.restoredKey = restoredKey
      orphan.objectWriteResult = objectWriteResult
      throw orphan
    }

    throw wrapped
  }
}

async function rollbackDeletedAnalysisHistoryReports(
  reports,
  successfulDeletes,
  failedDeletes,
  options = {}
) {
  const rollbackErrors = []
  for (const report of reports) {
    try {
      await restoreDeletedAnalysisHistoryReport(report, options)
    } catch (error) {
      rollbackErrors.push({ report, error })
    }
  }

  if (rollbackErrors.length > 0) {
    const confirmedDeletedKeys = successfulDeletes.map((report) => getAnalysisHistoryKey(report))
    const confirmedDeletedKeySet = new Set(confirmedDeletedKeys)
    const rollbackReportKeys = rollbackErrors.map(({ report }) => getAnalysisHistoryKey(report))
    const lostKeys = rollbackReportKeys.filter((key) => confirmedDeletedKeySet.has(key))
    const error = new Error(
      '[analysis-history] failed to restore analysis history after report delete failure'
    )
    error.code = lostKeys.length > 0 ? 'DELETE_ROLLBACK_PARTIAL_LOSS' : 'DELETE_ROLLBACK_FAILED'
    error.cause = rollbackErrors[0].error
    error.deleteError = failedDeletes[0]?.error || null
    error.deleteErrors = failedDeletes.map((item) => item.error)
    error.failedDeleteKeys = failedDeletes.map(({ report }) => getAnalysisHistoryKey(report))
    error.confirmedDeletedKeys = confirmedDeletedKeys
    error.lostKeys = lostKeys
    error.rollbackErrors = rollbackErrors.map((item) => item.error)
    error.rollbackFailures = rollbackErrors.map(({ report, error }) => ({
      key: getAnalysisHistoryKey(report),
      error,
    }))
    error.rollbackReportKeys = rollbackReportKeys
    throw error
  }
}

export async function deleteAnalysisHistoryReportsByDate(date, keepId, options = {}) {
  const targetDate = normalizeAnalysisHistoryDateKey(date, { strict: true })
  if (!targetDate) return []

  const keepRecordId = normalizeAnalysisHistoryId(keepId)

  let attempts = 0
  while (attempts++ < 3) {
    const current = await readAnalysisHistoryIndexWithVersion(options)
    const currentReports = Array.isArray(current?.payload) ? current.payload : []
    const isSameDate = (item) => normalizeAnalysisHistoryDateKey(item?.date) === targetDate
    const isKeptRecord = (item) =>
      keepRecordId && normalizeAnalysisHistoryId(item?.id) === keepRecordId
    const targetReports = currentReports.filter((item) => isSameDate(item) && !isKeptRecord(item))
    if (targetReports.length === 0) return []
    const targetRecordKeys = new Set(targetReports.map((item) => getAnalysisHistoryRecordKey(item)))

    const next = normalizeHistoryReports(
      currentReports.filter((item) => !targetRecordKeys.has(getAnalysisHistoryRecordKey(item)))
    )

    let indexWriteResult = null
    try {
      const result = await writeAnalysisHistoryIndexIfVersion(
        next,
        current?.versionToken || null,
        options
      )
      indexWriteResult = result
      assertAnalysisHistoryRemoteWriteSucceeded(
        'write analysis history index before deleting reports',
        result,
        options
      )
    } catch (error) {
      if (error?.code === 'VERSION_CONFLICT' && attempts < 3) continue
      if (error?.code === 'REMOTE_WRITE_FAILED' && indexWriteResult?.versionToken) {
        try {
          await restoreAnalysisHistoryIndexRecords(targetReports, options)
        } catch (rollbackError) {
          error.rollbackError = rollbackError
        }
      }
      throw error
    }

    const successfulDeletes = []
    const failedDeletes = []
    for (const report of targetReports) {
      try {
        const result = await deleteAnalysisHistoryObject(getAnalysisHistoryKey(report), options)
        assertAnalysisHistoryObjectDeleteSucceeded(report, result, options)
        successfulDeletes.push(report)
      } catch (error) {
        failedDeletes.push({ report, error })
      }
    }

    if (failedDeletes.length > 0) {
      await rollbackDeletedAnalysisHistoryReports(
        targetReports,
        successfulDeletes,
        failedDeletes,
        options
      )
      const error = new Error(
        `[analysis-history] failed to delete ${failedDeletes.length} report object(s)`
      )
      error.code = 'DELETE_FAILED'
      error.cause = failedDeletes[0].error?.cause || failedDeletes[0].error
      error.deleteErrors = failedDeletes.map((item) => item.error)
      error.failedDeleteKeys = failedDeletes.map(({ report }) => getAnalysisHistoryKey(report))
      throw error
    }

    return targetReports
  }

  throw new Error('[analysis-history] failed to delete analysis history by date after CAS retries')
}

export async function deleteSupersededAnalysisHistoryReports(report, options = {}) {
  const date = normalizeAnalysisHistoryDateKey(report?.date)
  if (!date) return []

  const incomingId = normalizeAnalysisHistoryId(report?.id)
  const incomingStage = normalizeAnalysisHistoryStage(report?.analysisStage)
  let attempts = 0

  while (attempts++ < 3) {
    const current = await readAnalysisHistoryIndexWithVersion(options)
    const currentReports = Array.isArray(current?.payload) ? current.payload : []
    const supersededKeys = new Set()
    const supersededReports = []

    for (const item of currentReports) {
      if (!item || typeof item !== 'object') continue
      if (normalizeAnalysisHistoryDateKey(item?.date) !== date) continue
      if (normalizeAnalysisHistoryStage(item?.analysisStage) !== incomingStage) continue
      if (incomingId && normalizeAnalysisHistoryId(item?.id) === incomingId) continue
      supersededKeys.add(getAnalysisHistoryRecordKey(item))
      supersededReports.push(item)
    }

    if (supersededReports.length === 0) return []

    const next = normalizeHistoryReports(
      currentReports.filter((item) => !supersededKeys.has(getAnalysisHistoryRecordKey(item)))
    )

    try {
      const result = await writeAnalysisHistoryIndexIfVersion(
        next,
        current?.versionToken || null,
        options
      )
      assertAnalysisHistoryRemoteWriteSucceeded(
        'write analysis history index before deleting superseded reports',
        result,
        options
      )
    } catch (error) {
      if (error?.code === 'VERSION_CONFLICT' && attempts < 3) continue
      if (error?.code === 'REMOTE_WRITE_FAILED') {
        try {
          await restoreAnalysisHistoryIndexRecords(supersededReports, options)
        } catch (rollbackError) {
          error.rollbackError = rollbackError
        }
      }
      throw error
    }

    const successfulDeletes = []
    const failedDeletes = []
    for (const supersededReport of supersededReports) {
      if (!supersededReport?.date || !normalizeAnalysisHistoryId(supersededReport?.id)) continue
      try {
        const result = await deleteAnalysisHistoryObject(
          getAnalysisHistoryKey(supersededReport),
          options
        )
        assertAnalysisHistoryObjectDeleteSucceeded(supersededReport, result, options)
        successfulDeletes.push(supersededReport)
      } catch (error) {
        failedDeletes.push({ report: supersededReport, error })
      }
    }

    if (failedDeletes.length > 0) {
      await rollbackDeletedAnalysisHistoryReports(
        supersededReports,
        successfulDeletes,
        failedDeletes,
        options
      )
      const error = new Error(
        `[analysis-history] failed to delete ${failedDeletes.length} superseded report object(s)`
      )
      error.code = 'DELETE_FAILED'
      error.cause = failedDeletes[0].error?.cause || failedDeletes[0].error
      error.deleteErrors = failedDeletes.map((item) => item.error)
      error.failedDeleteKeys = failedDeletes.map(({ report }) => getAnalysisHistoryKey(report))
      throw error
    }

    return supersededReports
  }

  throw new Error(
    '[analysis-history] failed to prune superseded analysis history after CAS retries'
  )
}

export async function deleteStoredAnalysisHistoryReport(report, options = {}) {
  if (!report?.id || !report?.date) return []

  const targetId = normalizeAnalysisHistoryId(report.id)
  let attempts = 0

  while (attempts++ < 3) {
    const current = await readAnalysisHistoryIndexWithVersion(options)
    const currentReports = Array.isArray(current?.payload) ? current.payload : []
    const targetReports = currentReports.filter(
      (item) => normalizeAnalysisHistoryId(item?.id) === targetId
    )
    const targetKeys = new Set(targetReports.map((item) => getAnalysisHistoryRecordKey(item)))
    const next =
      targetReports.length > 0
        ? normalizeHistoryReports(
            currentReports.filter((item) => !targetKeys.has(getAnalysisHistoryRecordKey(item)))
          )
        : currentReports

    try {
      if (targetReports.length > 0) {
        const result = await writeAnalysisHistoryIndexIfVersion(
          next,
          current?.versionToken || null,
          options
        )
        assertAnalysisHistoryRemoteWriteSucceeded(
          'write analysis history index before deleting a stored report',
          result,
          options
        )
      }
    } catch (error) {
      if (error?.code === 'VERSION_CONFLICT') {
        if (attempts < 3) continue
        throw createAnalysisHistoryCasRetriesExhaustedError(
          'delete stored analysis history',
          report,
          attempts,
          error
        )
      }
      if (error?.code === 'REMOTE_WRITE_FAILED' && targetReports.length > 0) {
        try {
          await restoreAnalysisHistoryIndexRecords(targetReports, options)
        } catch (rollbackError) {
          error.rollbackError = rollbackError
        }
      }
      throw error
    }

    try {
      const result = await deleteAnalysisHistoryObject(getAnalysisHistoryKey(report), options)
      assertAnalysisHistoryObjectDeleteSucceeded(report, result, options)
    } catch (error) {
      if (targetReports.length > 0) {
        try {
          await restoreAnalysisHistoryIndexRecords(targetReports, options)
        } catch (rollbackError) {
          error.rollbackError = rollbackError
        }
      }
      throw error
    }

    return next
  }

  throw createAnalysisHistoryCasRetriesExhaustedError(
    'delete stored analysis history',
    report,
    attempts,
    null
  )
}

function compareUnindexedCandidatesNewestFirst(left, right) {
  const leftMs = Date.parse(String(left?.generatedAt || ''))
  const rightMs = Date.parse(String(right?.generatedAt || ''))
  const leftHasTime = Number.isFinite(leftMs)
  const rightHasTime = Number.isFinite(rightMs)
  if (leftHasTime && rightHasTime && rightMs !== leftMs) return rightMs - leftMs
  if (leftHasTime !== rightHasTime) return rightHasTime ? 1 : -1

  const leftId = typeof left?.id === 'number' && Number.isFinite(left.id) ? left.id : null
  const rightId = typeof right?.id === 'number' && Number.isFinite(right.id) ? right.id : null
  if (leftId != null && rightId != null && rightId !== leftId) return rightId - leftId
  return normalizeAnalysisHistoryId(right?.id).localeCompare(normalizeAnalysisHistoryId(left?.id))
}

/**
 * Scheduled rerun recovery: if a prior run wrote a matching same-date,
 * same-portfolio, same-stage, same-format report file and died before updating
 * `analysis-history-index.json`, adopt that report into the index via CAS
 * without deleting any files. When multiple matching unindexed files exist,
 * adopt the newest `generatedAt`, leave the rest untouched, and log a warning.
 */
export async function adoptUnindexedAnalysisHistoryReport(
  { date, portfolioId = 'me', analysisStage, reportFormat = '' } = {},
  options = {}
) {
  const targetDate = normalizeAnalysisHistoryDateKey(date)
  if (!targetDate) {
    return { adopted: null, restored: false, reports: [], candidateCount: 0 }
  }

  const targetPortfolioId = normalizeAnalysisHistoryPortfolioId(portfolioId)
  const targetStage = normalizeAnalysisHistoryStage(analysisStage)
  const targetFormat = normalizeAnalysisHistoryFormat(reportFormat)
  const slashPrefix = `${ANALYSIS_HISTORY_PREFIX}${targetDate}-`
  const hyphenPrefix = `${ANALYSIS_HISTORY_PREFIX}${targetDate.replace(/\//g, '-')}-`

  const current = await readAnalysisHistoryIndexWithVersion(options)
  const currentReports = Array.isArray(current?.payload) ? current.payload : []
  const indexedRecordKeys = new Set(currentReports.map((item) => getAnalysisHistoryRecordKey(item)))
  const indexedStorageKeys = new Set()
  for (const item of currentReports) {
    if (!item?.date || !normalizeAnalysisHistoryId(item?.id)) continue
    indexedStorageKeys.add(getAnalysisHistoryKey(item))
  }

  let items
  try {
    items = await listAnalysisHistoryObjects(ANALYSIS_HISTORY_PREFIX, options)
  } catch (error) {
    options?.logger?.warn?.(
      '[analysis-history] unindexed report lookup skipped: failed to list objects:',
      error
    )
    return { adopted: null, restored: false, reports: currentReports, candidateCount: 0 }
  }

  const candidateKeys = (Array.isArray(items) ? items : [])
    .map((item) => String(item?.key || '').trim())
    .filter(
      (key) =>
        key &&
        (key.startsWith(slashPrefix) || key.startsWith(hyphenPrefix)) &&
        !indexedStorageKeys.has(key)
    )

  if (candidateKeys.length === 0) {
    return { adopted: null, restored: false, reports: currentReports, candidateCount: 0 }
  }

  const matching = []
  for (const key of candidateKeys) {
    let candidate
    try {
      candidate = await readAnalysisHistoryObject(key, options)
    } catch (error) {
      options?.logger?.warn?.(
        `[analysis-history] unindexed report lookup skipped unreadable candidate ${key}:`,
        error
      )
      continue
    }
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue
    const candidateId = normalizeAnalysisHistoryId(candidate.id)
    if (!candidateId) continue
    if (indexedRecordKeys.has(getAnalysisHistoryRecordKey(candidate))) continue
    if (normalizeAnalysisHistoryDateKey(candidate.date || candidate.marketDate) !== targetDate) {
      continue
    }
    if (normalizeAnalysisHistoryPortfolioId(candidate.portfolioId) !== targetPortfolioId) continue
    if (normalizeAnalysisHistoryStage(candidate.analysisStage) !== targetStage) continue
    if (normalizeAnalysisHistoryFormat(candidate.reportFormat) !== targetFormat) continue

    const keyIdMatch = key.match(/-([^/-]+)\.json$/)
    const fileId = keyIdMatch ? keyIdMatch[1] : ''
    const expectedSlashKey = getAnalysisHistoryKey(targetDate, candidateId)
    const expectedHyphenKey = getAnalysisHistoryKey(targetDate.replace(/\//g, '-'), candidateId)
    if (fileId !== candidateId || (key !== expectedSlashKey && key !== expectedHyphenKey)) {
      options?.logger?.warn?.(
        `[analysis-history] unindexed report skipped (${key}): storage key does not match payload id=${candidateId}`
      )
      continue
    }

    if (!isUsableDailyReport(candidate, 'data-only', { excludeDiagnostic: true })) {
      options?.logger?.warn?.(
        `[analysis-history] unindexed report skipped (${key}): report is unusable (status=${candidate.analysisStatus || 'unknown'})`
      )
      continue
    }
    matching.push(candidate)
  }

  if (matching.length === 0) {
    return { adopted: null, restored: false, reports: currentReports, candidateCount: 0 }
  }

  matching.sort(compareUnindexedCandidatesNewestFirst)
  const chosen = matching[0]
  if (matching.length > 1) {
    options?.logger?.warn?.(
      `[analysis-history] found ${matching.length} unindexed ${targetStage} reports for ${targetDate} (${targetPortfolioId}); adopting newest id=${chosen.id} and leaving the remaining ${matching.length - 1} file(s) untouched`
    )
  }

  const restoredResult = await restoreAnalysisHistoryIndexRecord(chosen, options)
  return {
    adopted: chosen,
    restored: restoredResult.restored,
    reports: restoredResult.reports,
    candidateCount: matching.length,
  }
}

export async function saveAnalysisHistoryReport(report, options = {}) {
  await deleteSupersededAnalysisHistoryReports(report, options)
  await writeAnalysisHistoryRecord(report, null, null, options)
  await updateAnalysisHistoryIndex(report, options)
}
