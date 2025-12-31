// @ts-check
import { createFlatDataPathResolver, createHybridStore } from './hybrid-store.js'
import { resolveStorageLocalDataDir } from './local-data-root.js'

export const ANALYSIS_HISTORY_PREFIX = 'analysis-history/'
export const ANALYSIS_HISTORY_INDEX_KEY = 'analysis-history-index.json'
const ANALYSIS_HISTORY_AUTHORITY_SOURCE = 'remote'
export const ANALYSIS_HISTORY_PRIMARY_FALLBACK = 'gcs'

if (
  ANALYSIS_HISTORY_AUTHORITY_SOURCE === 'remote' &&
  process.env.NODE_ENV !== 'test' &&
  String(process.env.STORAGE_PRIMARY_ANALYSIS_HISTORY || '').trim() &&
  String(process.env.STORAGE_PRIMARY_ANALYSIS_HISTORY || '').trim() !== 'gcs'
) {
  console.warn(
    `[analysis-history-store] authoritySource=remote but STORAGE_PRIMARY_ANALYSIS_HISTORY=${String(process.env.STORAGE_PRIMARY_ANALYSIS_HISTORY).trim()}; explicit non-GCS authority override is active`
  )
}

function normalizeKey(key) {
  return String(key || '').trim()
}

function resolveDataPath(key = '') {
  return createFlatDataPathResolver(resolveStorageLocalDataDir())(key)
}

function normalizeReportDate(date) {
  const normalized = String(date || '').trim()
  if (!normalized) throw new Error('[analysis-history-store] date is required')
  return normalized
}

function normalizeReportId(id) {
  const normalized = String(id || '').trim()
  if (!normalized) throw new Error('[analysis-history-store] id is required')
  return normalized
}

export function getAnalysisHistoryKey(reportOrDate, reportId) {
  if (reportOrDate && typeof reportOrDate === 'object' && !Array.isArray(reportOrDate)) {
    return getAnalysisHistoryKey(reportOrDate.date, reportOrDate.id)
  }

  return `${ANALYSIS_HISTORY_PREFIX}${normalizeReportDate(reportOrDate)}-${normalizeReportId(reportId)}.json`
}

export function normalizeAnalysisHistoryIndexPayload(payload) {
  if (Array.isArray(payload)) {
    return {
      reports: payload,
      syncedAt: null,
      legacy: true,
    }
  }

  if (payload && typeof payload === 'object') {
    const reports = Array.isArray(payload.reports)
      ? payload.reports
      : Array.isArray(payload.items)
        ? payload.items
        : []
    return {
      reports,
      syncedAt: String(payload.syncedAt || '').trim() || null,
      legacy: false,
    }
  }

  return {
    reports: [],
    syncedAt: null,
    legacy: false,
  }
}

export function buildAnalysisHistoryIndexPayload(reports, { now = new Date() } = {}) {
  return {
    schemaVersion: 1,
    syncedAt: new Date(now).toISOString(),
    reports: Array.isArray(reports) ? reports : [],
  }
}

export const analysisHistoryStore = createHybridStore({
  keyspaceId: 'analysis_history',
  loggerPrefix: 'analysis-history-store',
  envPrefix: 'ANALYSIS_HISTORY',
  localPath: (key) => resolveDataPath(normalizeKey(key)),
  vercelKey: (key) => normalizeKey(key),
  gcsKey: (key) => normalizeKey(key),
  bucketClass: 'private',
  authoritySource: ANALYSIS_HISTORY_AUTHORITY_SOURCE,
  storagePolicyFallback: ANALYSIS_HISTORY_PRIMARY_FALLBACK,
  promoteOnFallback: true,
})

export async function readAnalysisHistoryObject(key, options = {}) {
  return analysisHistoryStore.read(normalizeKey(key), options)
}

export async function writeAnalysisHistoryObject(key, payload, options = {}) {
  return analysisHistoryStore.write(normalizeKey(key), payload, options)
}

export async function deleteAnalysisHistoryObject(key, options = {}) {
  return analysisHistoryStore.delete(normalizeKey(key), options)
}

export async function listAnalysisHistoryObjects(prefix = ANALYSIS_HISTORY_PREFIX, options = {}) {
  return analysisHistoryStore.list(normalizeKey(prefix), options)
}

export async function readAnalysisHistoryIndex(options = {}) {
  const payload = await readAnalysisHistoryObject(ANALYSIS_HISTORY_INDEX_KEY, options)
  return normalizeAnalysisHistoryIndexPayload(payload).reports
}

export async function readAnalysisHistoryIndexWithMeta(options = {}) {
  const result = await analysisHistoryStore.readWithMeta(ANALYSIS_HISTORY_INDEX_KEY, {
    includeSidecarOnMiss: true,
    ...options,
  })
  const normalized = normalizeAnalysisHistoryIndexPayload(result?.payload)
  return {
    ...result,
    rawPayload: result?.payload ?? null,
    payload: normalized.reports,
    syncedAt: normalized.syncedAt,
    legacy: normalized.legacy,
  }
}

export async function writeAnalysisHistoryIndex(payload, options = {}) {
  return writeAnalysisHistoryObject(
    ANALYSIS_HISTORY_INDEX_KEY,
    buildAnalysisHistoryIndexPayload(payload, { now: options.now }),
    options
  )
}

export async function readAnalysisHistoryIndexWithVersion(options = {}) {
  const result = await analysisHistoryStore.readWithVersion(ANALYSIS_HISTORY_INDEX_KEY, options)
  if (!result) return null
  const normalized = normalizeAnalysisHistoryIndexPayload(result.payload)
  return {
    ...result,
    payload: normalized.reports,
    syncedAt: normalized.syncedAt,
    legacy: normalized.legacy,
  }
}

export async function writeAnalysisHistoryIndexIfVersion(payload, versionToken, options = {}) {
  return analysisHistoryStore.writeIfVersion(
    ANALYSIS_HISTORY_INDEX_KEY,
    buildAnalysisHistoryIndexPayload(payload, { now: options.now }),
    versionToken,
    {
      ...options,
      remoteCas: options.remoteCas ?? true,
    }
  )
}

export async function readAnalysisHistoryRecord(reportOrDate, reportId, options = {}) {
  return readAnalysisHistoryObject(getAnalysisHistoryKey(reportOrDate, reportId), options)
}

export async function readAnalysisHistoryRecordWithMeta(reportOrDate, reportId, options = {}) {
  return analysisHistoryStore.readWithMeta(getAnalysisHistoryKey(reportOrDate, reportId), {
    includeSidecarOnMiss: true,
    ...options,
  })
}

export async function writeAnalysisHistoryRecord(reportOrDate, reportId, payload, options = {}) {
  const key =
    reportOrDate && typeof reportOrDate === 'object' && !Array.isArray(reportOrDate)
      ? getAnalysisHistoryKey(reportOrDate)
      : getAnalysisHistoryKey(reportOrDate, reportId)

  const body =
    reportOrDate && typeof reportOrDate === 'object' && !Array.isArray(reportOrDate)
      ? reportOrDate
      : payload

  return writeAnalysisHistoryObject(key, body, options)
}

export async function deleteAnalysisHistoryRecord(reportOrDate, reportId, options = {}) {
  return deleteAnalysisHistoryObject(getAnalysisHistoryKey(reportOrDate, reportId), options)
}
