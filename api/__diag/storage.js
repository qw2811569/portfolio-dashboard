import { localOnly, SSD_POLICY } from '../_lib/local-authority.js'
import { timingSafeEqual } from 'node:crypto'
import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import path from 'node:path'

import { resolveDivergenceLogDir } from '../_lib/storage-divergence-log.js'
import { getGcsReadBreakerDiagnostics } from '../_lib/hybrid-store.js'
import { APPEND_LOG_KEYSPACES, normalizeAppendLogStoragePolicy } from '../_lib/append-log-store.js'

const STORAGE_POLICY_PREFIXES = [
  'ANALYST_REPORTS',
  'ANALYSIS_HISTORY',
  'BENCHMARK_SNAPSHOTS',
  'BRAIN',
  'CLOSE_PRICE',
  'CORPORATE_ACTION_MANIFESTS',
  'CORPORATE_ACTION_PREANNOUNCEMENTS',
  'DAILY_EVENTS',
  'DAILY_SNAPSHOT_LOG',
  'EX_RIGHTS',
  'HOLDINGS_EVIDENCE',
  'MORNING_NOTE',
  'MORNING_NOTE_LOG',
  'NEWS_FEED',
  'OPS_LAST_SUCCESS_PUBLIC',
  'OPS_LAST_SUCCESS_PRIVATE',
  'PORTFOLIO_SNAPSHOTS',
  'PORTFOLIO_EVENTS',
  'PORTFOLIO_HOLDINGS',
  'PORTFOLIO_TRACKED_STOCKS',
  'RESEARCH',
  'RESTORE_REHEARSAL_LOG',
  'SNAPSHOT_BRAIN',
  'SNAPSHOT_PORTFOLIO_STATE',
  'SNAPSHOT_RESEARCH',
  'TARGET_PRICES',
  'TELEMETRY',
  'VALUATION',
]
const APPEND_LOG_PREFIXES = new Set(
  Object.values(APPEND_LOG_KEYSPACES).map((config) => config.envPrefix)
)
const DEFAULT_DIVERGENCE_RECENT_LIMIT = 20
const DEFAULT_DIVERGENCE_TAIL_BYTES = 128 * 1024

function readBoolEnv(env, key) {
  const raw = String(env[key] || '').trim()
  if (!raw) return { configured: false, value: false }
  return { configured: true, value: raw.toLowerCase() === 'true' }
}

// Keyspaces whose store treats an UNSET primary as gcs (remote-only, they refuse anything else): the
// diagnostic must report the same effective primary the store runs under, not the generic vercel
// default (Codex R14 on PR-HPI-2b).
const GCS_DEFAULT_PREFIXES = new Set([
  'HOLDINGS_EVIDENCE',
  'CORPORATE_ACTION_MANIFESTS',
  'CORPORATE_ACTION_PREANNOUNCEMENTS',
])

function readStoragePolicy(env, prefix) {
  const primaryKey = `STORAGE_PRIMARY_${prefix}`
  const shadowReadKey = `STORAGE_SHADOW_READ_${prefix}`
  const shadowWriteKey = `STORAGE_SHADOW_WRITE_${prefix}`
  const primaryRaw = String(env[primaryKey] || '').trim()
  const shadowRead = readBoolEnv(env, shadowReadKey)
  const shadowWrite = readBoolEnv(env, shadowWriteKey)

  const policy = {
    prefix,
    primary: primaryRaw || (GCS_DEFAULT_PREFIXES.has(prefix) ? 'gcs' : 'vercel'),
    primaryConfigured: Boolean(primaryRaw),
    shadowRead: shadowRead.value,
    shadowReadConfigured: shadowRead.configured,
    shadowWrite: shadowWrite.value,
    shadowWriteConfigured: shadowWrite.configured,
  }
  if (localOnly(env)) return { ...policy, ...SSD_POLICY, valid: true }
  if (!APPEND_LOG_PREFIXES.has(prefix)) return policy
  try {
    const effective = normalizeAppendLogStoragePolicy(
      {
        primary: primaryRaw,
        shadowRead: env[shadowReadKey],
        shadowWrite: env[shadowWriteKey],
      },
      { source: prefix, envName: primaryKey }
    )
    return { ...policy, ...effective, valid: true }
  } catch (error) {
    return {
      ...policy,
      primary: null,
      configuredPrimary: primaryRaw,
      valid: false,
      error: { code: error.code || 'APPEND_LOG_INVALID_POLICY', message: error.message },
    }
  }
}

function countPrimaryPolicies(policies) {
  return policies.reduce(
    (acc, policy) => {
      const primary = policy.valid === false ? 'invalid' : policy.primary
      acc[primary] = (acc[primary] || 0) + 1
      return acc
    },
    { gcs: 0, vercel: 0 }
  )
}

function readDiagToken(env) {
  return String(env.STORAGE_DIAG_TOKEN || env.DIAG_TOKEN || '').trim()
}

function readRequestToken(req) {
  const headerToken = String(
    req.headers?.['x-storage-diag-token'] || req.headers?.['x-diag-token'] || ''
  ).trim()
  if (headerToken) return headerToken
  const auth = String(req.headers?.authorization || '').trim()
  const bearer = auth.match(/^Bearer\s+(.+)$/iu)
  return bearer ? bearer[1].trim() : ''
}

function constantTimeEqual(a, b) {
  const left = Buffer.from(String(a || ''))
  const right = Buffer.from(String(b || ''))
  return left.length === right.length && timingSafeEqual(left, right)
}

function normalizeTailBytes(value = DEFAULT_DIVERGENCE_TAIL_BYTES) {
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  return Math.max(0, Math.trunc(Number(value) || 0))
}

function createEmptyDivergenceSummary(tailBytes = DEFAULT_DIVERGENCE_TAIL_BYTES) {
  return {
    tailWindowEntries: 0,
    tailBytes: normalizeTailBytes(tailBytes),
    byStore: {},
    byResult: {},
    recent: [],
  }
}

function monthStamp(now = new Date()) {
  return new Date(now).toISOString().slice(0, 7)
}

function readTailUtf8(filePath, tailBytes = DEFAULT_DIVERGENCE_TAIL_BYTES) {
  let fd = null
  try {
    fd = openSync(filePath, 'r')
    const size = fstatSync(fd).size
    if (size <= 0) return ''

    const length = Math.min(size, normalizeTailBytes(tailBytes))
    if (length <= 0) return ''

    const buffer = Buffer.alloc(length)
    readSync(fd, buffer, 0, length, size - length)
    const text = buffer.toString('utf8')
    if (length === size) return text

    const firstNewline = text.indexOf('\n')
    return firstNewline >= 0 ? text.slice(firstNewline + 1) : ''
  } catch {
    return ''
  } finally {
    if (fd != null) {
      try {
        closeSync(fd)
      } catch {
        /* best-effort diagnostics read */
      }
    }
  }
}

function incrementCounter(counter, rawKey) {
  const key = String(rawKey || '').trim() || 'unknown'
  counter[key] = (counter[key] || 0) + 1
}

function resolveDivergenceStore(record) {
  return record?.store || record?.keyspace || record?.primary || 'unknown'
}

export function collectDivergenceSummary({
  now = new Date(),
  logDir = resolveDivergenceLogDir(),
  recentLimit = DEFAULT_DIVERGENCE_RECENT_LIMIT,
  tailBytes = DEFAULT_DIVERGENCE_TAIL_BYTES,
} = {}) {
  const safeTailBytes = normalizeTailBytes(tailBytes)
  const summary = createEmptyDivergenceSummary(safeTailBytes)
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const safeRecentLimit = Math.max(0, Math.trunc(Number(recentLimit) || 0))
  const filePath = path.join(logDir, `storage-divergence-${monthStamp(now)}.jsonl`)
  const tail = readTailUtf8(filePath, safeTailBytes)
  if (!tail) return summary

  const records = []
  for (const line of tail.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue

    try {
      records.push(JSON.parse(trimmed))
    } catch {
      /* ignore partial or malformed diagnostic lines */
    }
  }

  for (const record of records) {
    incrementCounter(summary.byStore, resolveDivergenceStore(record))
    incrementCounter(summary.byResult, record?.result)
  }

  summary.tailWindowEntries = records.length
  summary.recent = safeRecentLimit > 0 ? records.slice(-safeRecentLimit) : []
  return summary
}

function authorizeStorageDiagnostics(req, env = process.env) {
  const expected = readDiagToken(env)
  if (!expected) {
    return String(env.NODE_ENV || '').trim() === 'production'
      ? { ok: false, status: 503, error: 'diagnostics token not configured' }
      : { ok: true, status: 200, error: null }
  }

  if (!constantTimeEqual(readRequestToken(req), expected)) {
    return { ok: false, status: 401, error: 'unauthorized diagnostics request' }
  }

  return { ok: true, status: 200, error: null }
}

export function collectStorageDiagnostics(
  env = process.env,
  {
    now = new Date(),
    divergenceLogDir = resolveDivergenceLogDir({ env }),
    divergenceRecentLimit = DEFAULT_DIVERGENCE_RECENT_LIMIT,
    divergenceTailBytes = DEFAULT_DIVERGENCE_TAIL_BYTES,
  } = {}
) {
  const policies = STORAGE_POLICY_PREFIXES.map((prefix) => readStoragePolicy(env, prefix))
  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    runtime: {
      nodeEnv: String(env.NODE_ENV || '').trim() || null,
    },
    gcs: {
      projectConfigured: Boolean(String(env.GCS_PROJECT || '').trim()),
      buckets: {
        privateConfigured: Boolean(String(env.GCS_BUCKET_PRIVATE || '').trim()),
        publicConfigured: Boolean(String(env.GCS_BUCKET_PUBLIC || '').trim()),
        archiveConfigured: Boolean(String(env.GCS_BUCKET_ARCHIVE || '').trim()),
      },
    },
    vercelBlob: {
      privateTokenConfigured: Boolean(String(env.BLOB_READ_WRITE_TOKEN || '').trim()),
      publicTokenConfigured: Boolean(String(env.PUB_BLOB_READ_WRITE_TOKEN || '').trim()),
    },
    primarySummary: countPrimaryPolicies(policies),
    divergenceSummary: collectDivergenceSummary({
      now,
      logDir: divergenceLogDir,
      recentLimit: divergenceRecentLimit,
      tailBytes: divergenceTailBytes,
    }),
    gcsReadBreaker: getGcsReadBreakerDiagnostics(env),
    policies,
  }
}

export default function handler(req, res) {
  if (req.method && req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ error: 'Method not allowed' })
  }

  res.setHeader('Cache-Control', 'no-store')
  const auth = authorizeStorageDiagnostics(req)
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error })

  return res.status(200).json(collectStorageDiagnostics())
}
