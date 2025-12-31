import { formatDailySnapshotDate, formatYearMonth } from './daily-snapshot.js'
import { createFlatDataPathResolver, createHybridStore } from './hybrid-store.js'
import { resolveStorageLocalDataDir } from './local-data-root.js'

export const SILENT_DROP_LOG_PREFIX = 'silent-drop-log'
export const SILENT_DROP_MAX_BYTES = 5 * 1024 * 1024
export const SILENT_DROP_LOG_READ_FAILED = 'LOG_READ_FAILED'
const SILENT_DROP_LOG_AUTHORITY_SOURCE = 'remote'

if (
  SILENT_DROP_LOG_AUTHORITY_SOURCE === 'remote' &&
  process.env.NODE_ENV !== 'test' &&
  String(process.env.STORAGE_PRIMARY_SILENT_DROP_LOG || '').trim() !== 'gcs'
) {
  console.warn(
    '[silent-drop-log] authoritySource=remote but STORAGE_PRIMARY_SILENT_DROP_LOG!=gcs; remote-authority degraded GCS path will NOT activate'
  )
}

function normalizeKey(value = '') {
  return String(value || '').trim()
}

function resolveDataPath(key = '') {
  return createFlatDataPathResolver(resolveStorageLocalDataDir())(normalizeKey(key))
}

export const silentDropStore = createHybridStore({
  keyspaceId: 'silent_drop_log',
  loggerPrefix: 'silent-drop-log',
  envPrefix: 'SILENT_DROP_LOG',
  localPath: (key) => resolveDataPath(key),
  vercelKey: (key) => normalizeKey(key),
  gcsKey: (key) => normalizeKey(key),
  bucketClass: 'private',
  authoritySource: SILENT_DROP_LOG_AUTHORITY_SOURCE,
  promoteOnFallback: true,
})

function truncateText(value, limit) {
  const text = String(value || '').trim()
  if (text.length <= limit) return text
  return `${text.slice(0, Math.max(0, limit - 3)).trimEnd()}...`
}

export const REDACT_REPLACERS = Object.freeze([
  [/(Authorization:\s*Bearer\s+)[^\s'"]+/gi, '$1[redacted]'],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[redacted]'],
  [/(Cookie:\s*)[^\n]+/gi, '$1[redacted]'],
  [/(\btoken\s*=\s*)[^&\s'"]+/gi, '$1[redacted]'],
  [/(\bapi[_-]?key\s*[:=]\s*['"]?)[^&\s'"]+(['"]?)/gi, '$1[redacted]$2'],
  [/(\b(?:sig|signature|x-amz-signature)\s*=\s*)[^&\s'"]+/gi, '$1[redacted]'],
  [/\b([A-Z][A-Z0-9_]*(?:_API_KEY|_TOKEN|_SECRET))=([^\s,'"]+)/g, '$1=[redacted]'],
  [
    /\b((?:GOOGLE_CLOUD_PROJECT|GCLOUD_PROJECT|GCP_PROJECT|PROJECT_ID|project[_-]?id|project)\s*[:=]\s*['"]?)[A-Za-z][A-Za-z0-9-]{4,}(['"]?)/gi,
    '$1[redacted-project]$2',
  ],
  [/\/projects\/[A-Za-z][A-Za-z0-9-]{4,}\b/gi, '/projects/[redacted-project]'],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[redacted-jwt]'],
  [/\bsk_(test|live)_[A-Za-z0-9]+/g, '[redacted-stripe-key]'],
  [/\bsk-[A-Za-z0-9\-_]{20,}/g, '[redacted-api-key]'],
  [/\bAKIA[A-Z0-9]{16}\b/g, '[redacted-aws-key]'],
  [/\b(mailto:)?[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '$1[redacted-email]'],
  [/(\bcode=)[A-Za-z0-9\-_]{8,}/gi, '$1[redacted]'],
  [/(\/Users\/)[^/\s]+(?:\/[^\s)'"]+)*/g, '$1[redacted]/...'],
])

export function redactSensitive(value) {
  if (typeof value !== 'string') return value
  return REDACT_REPLACERS.reduce(
    (text, [pattern, replacement]) => text.replace(pattern, replacement),
    value
  )
}

function redactAndTruncateText(value, limit) {
  return truncateText(redactSensitive(String(value || '')), limit)
}

function normalizeNumberField(value) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(0, Math.round(number)) : null
}

export function redactEndpoint(value) {
  const raw = String(value || '').trim()
  if (!raw) return null

  try {
    const url = new URL(raw, 'https://local.invalid')
    const params = Array.from(url.searchParams.keys())
    const query = params.length
      ? `?${params.map((key) => `${encodeURIComponent(key)}=[redacted]`).join('&')}`
      : ''
    return redactAndTruncateText(`${url.pathname}${query}`, 320) || null
  } catch {
    return redactAndTruncateText(raw.split('?')[0] || raw, 320) || null
  }
}

export function getSilentDropLogKey(value = new Date()) {
  const month = formatYearMonth(value)
  const date = formatDailySnapshotDate(value)
  return `${SILENT_DROP_LOG_PREFIX}/${month}/${date}.json`
}

export function normalizeSilentDropEntry(entry = {}, { now = new Date() } = {}) {
  const error = entry.error || entry.err || null
  const errorMessage = error?.message || entry.errorMessage || entry.error || entry.reason || ''
  return {
    ts: new Date(now).toISOString(),
    context: redactAndTruncateText(entry.context || 'unknown', 160),
    source: redactAndTruncateText(entry.source, 80) || null,
    reason: redactAndTruncateText(entry.reason || 'fetch-failed', 160),
    status: normalizeNumberField(entry.status),
    endpoint: redactEndpoint(entry.endpoint || entry.url),
    method: redactAndTruncateText(String(entry.method || '').toUpperCase(), 16) || null,
    attempts: normalizeNumberField(entry.attempts),
    durationMs: normalizeNumberField(entry.durationMs),
    timeoutMs: normalizeNumberField(entry.timeoutMs),
    code: redactAndTruncateText(entry.code, 40) || null,
    dataset: redactAndTruncateText(entry.dataset, 120) || null,
    error: redactAndTruncateText(errorMessage, 1000) || null,
    stack: redactAndTruncateText(error?.stack || entry.stack, 1200) || null,
  }
}

function normalizePayload(payload, key, now) {
  const entries = Array.isArray(payload?.entries)
    ? payload.entries
    : Array.isArray(payload)
      ? payload
      : []
  const date =
    key
      .split('/')
      .at(-1)
      ?.replace(/\.json$/u, '') || formatDailySnapshotDate(now)
  const month = key.split('/').at(-2) || formatYearMonth(now)
  return {
    schemaVersion: 1,
    key,
    date,
    month,
    updatedAt: new Date(now).toISOString(),
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    truncatedCount: Number(payload?.truncatedCount || 0) || 0,
    entries,
  }
}

function byteLength(value) {
  return Buffer.byteLength(JSON.stringify(value, null, 2), 'utf8')
}

function fitPayloadToLimit(payload, maxBytes) {
  const next = {
    ...payload,
    entries: [...payload.entries],
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    truncatedCount: Number(payload.truncatedCount || 0) || 0,
  }

  while (next.entries.length > 1 && byteLength(next) >= maxBytes) {
    next.entries.shift()
    next.truncatedCount += 1
  }

  if (byteLength(next) >= maxBytes && next.entries.length === 1) {
    next.entries[0] = {
      ...next.entries[0],
      error: truncateText(next.entries[0]?.error, 240),
      stack: truncateText(next.entries[0]?.stack, 240),
    }
  }

  return next
}

async function readCurrentPayload(key, options = {}) {
  try {
    return await silentDropStore.readWithVersion(key, options)
  } catch (error) {
    const logger = options.logger || console
    logger.warn?.(`[silent-drop-log] read failed for ${key}; append skipped:`, error)
    const readError = new Error(`[silent-drop-log] read failed for ${key}`)
    readError.code = SILENT_DROP_LOG_READ_FAILED
    readError.status = error?.status || error?.statusCode || 503
    readError.cause = error
    throw readError
  }
}

export async function appendSilentDropLog(entry, options = {}) {
  const now = options.now || new Date()
  const key = options.key || getSilentDropLogKey(now)
  const normalizedEntry = normalizeSilentDropEntry(entry, { now })
  const maxBytes = Number.isFinite(Number(options.maxBytes))
    ? Math.max(1024, Number(options.maxBytes))
    : SILENT_DROP_MAX_BYTES
  let attempts = 0

  while (attempts++ < 3) {
    const current = await readCurrentPayload(key, options)
    const payload = normalizePayload(current?.payload, key, now)
    payload.entries.push(normalizedEntry)
    const next = fitPayloadToLimit(payload, maxBytes)

    try {
      const result = await silentDropStore.writeIfVersion(
        key,
        next,
        current?.versionToken || null,
        options
      )
      return {
        key,
        entry: normalizedEntry,
        count: next.entries.length,
        truncatedCount: next.truncatedCount,
        result,
      }
    } catch (error) {
      if (error?.code === 'VERSION_CONFLICT' && attempts < 3) continue
      throw error
    }
  }

  throw new Error('[silent-drop-log] failed to append after version retries')
}

export async function recordSilentDrop(entry, options = {}) {
  const logger = options.logger || console
  const shouldWarn = options.quiet !== true
  const error = entry?.error || entry?.err || null
  const payload = {
    context: redactAndTruncateText(entry?.context || 'unknown', 160),
    reason: redactAndTruncateText(entry?.reason || error?.message || 'fetch-failed', 160),
    source: redactAndTruncateText(entry?.source, 80) || null,
    status: normalizeNumberField(entry?.status),
    code: redactAndTruncateText(entry?.code, 40) || null,
    dataset: redactAndTruncateText(entry?.dataset, 120) || null,
    endpoint: redactEndpoint(entry?.endpoint || entry?.url),
    attempts: normalizeNumberField(entry?.attempts),
  }
  if (shouldWarn) logger.warn?.('[silent-drop]', payload)

  const appendOptions = shouldWarn
    ? options
    : {
        ...options,
        logger: {
          ...logger,
          warn: () => {},
        },
      }

  try {
    return await appendSilentDropLog(
      {
        ...entry,
        error,
      },
      appendOptions
    )
  } catch (logError) {
    const readFailed = logError?.code === SILENT_DROP_LOG_READ_FAILED
    if (shouldWarn) {
      logger.warn?.(
        readFailed ? '[silent-drop-log] read failed:' : '[silent-drop-log] write failed:',
        logError
      )
    }
    return {
      skipped: true,
      reason: readFailed ? 'log-read-failed' : 'log-write-failed',
      error: logError?.message || String(logError),
    }
  }
}

export function buildSilentDropFailure(error, extra = {}) {
  return {
    ok: false,
    reason: extra.reason || 'fetch-failed',
    error: error?.message || String(error || 'unknown error'),
    code: extra.code || error?.code || null,
    dataset: extra.dataset || null,
  }
}
