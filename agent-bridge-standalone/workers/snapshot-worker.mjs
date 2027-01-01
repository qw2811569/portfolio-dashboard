// @ts-check
import { resolveStorageLocalDataDir } from '../../api/_lib/local-data-root.js'
import { localOnly } from '../../api/_lib/local-authority.js'

import { realpathSync } from 'node:fs'
import fsPromises from 'node:fs/promises'
import path from 'node:path'
import { isMainModule } from '../../scripts/lib/is-main-module.mjs'
import { resolveWorkspaceRoot } from '../../scripts/lib/workspace-root.mjs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import {
  appendBlobJsonLine,
  buildManifestFileRecord,
  DAILY_SNAPSHOT_COLD_RETENTION_DAYS,
  DAILY_SNAPSHOT_SCHEMA_VERSION,
  DAILY_SNAPSHOT_STALE_AFTER_HOURS,
  DAILY_SNAPSHOT_TIMEZONE,
  evaluateDailySnapshotRun,
  extractPortfolioStateFromBackup,
  formatDailySnapshotDate,
  getDailySnapshotDatedMarkerKey,
  getDailySnapshotLocalStorageKey,
  getDailySnapshotLogKey,
  getDailySnapshotManifestKey,
  inferArtifactSchemaVersion,
  readBlobText,
  resolveDailySnapshotColdRetentionDays,
  resolveDailySnapshotHotRetentionDays,
} from '../../api/_lib/daily-snapshot.js'
import { parseRetentionDays } from '../../api/_lib/retention-days.js'
import {
  DEFAULT_BENCHMARK_CODE,
  DEFAULT_BENCHMARK_LABEL,
  DEFAULT_BENCHMARK_PROXY_FOR,
  DEFAULT_BENCHMARK_SOURCE,
  buildAdjustedBenchmarkSnapshot,
  buildPriceReturnLaneForTarget,
  getBenchmarkSnapshotKey,
} from '../../api/_lib/benchmark-snapshots.js'
import {
  resolveBenchmarkWriterIdentity,
  resolvePriceReturnObservation,
  writeBenchmarkSnapshotCas,
} from '../../api/_lib/benchmark-price-return-writer.js'
import {
  benchmarkSnapshotStore,
  deleteBenchmarkSnapshot,
  listBenchmarkSnapshotKeys,
} from '../../api/_lib/benchmark-snapshot-store.js'
import { getPrivateBlobToken } from '../../api/_lib/blob-tokens.js'
import { queryFinMindDataset } from '../../api/_lib/finmind-governor.js'
import { loadLocalEnvIfPresent } from '../../api/_lib/local-env.js'
import { blobDel, blobGet, blobList, blobPut } from '../../api/_lib/vercel-blob-store.js'
import {
  buildPortfolioSnapshot,
  loadActivePortfolioIds,
  loadPortfolioHoldings,
  resolveSnapshotQuotes,
} from '../../api/cron/snapshot-portfolios.js'
import {
  getPortfolioSnapshotKey,
  writePortfolioSnapshot,
} from '../../api/_lib/portfolio-snapshots.js'
import {
  deleteSnapshotBrainObjects,
  getSnapshotBrainPrefix,
  listSnapshotBrainObjects,
  writeSnapshotBrainObject,
} from '../../api/_lib/snapshot-brain-store.js'
import {
  deleteSnapshotPortfolioStateObjects,
  getSnapshotPortfolioStatePrefix,
  listSnapshotPortfolioStateObjects,
  writeSnapshotPortfolioStateObject,
} from '../../api/_lib/snapshot-portfolio-state-store.js'
import {
  deleteSnapshotResearchObjects,
  getSnapshotResearchPrefix,
  listSnapshotResearchObjects,
  writeSnapshotResearchObject,
} from '../../api/_lib/snapshot-research-store.js'
import {
  getLastSuccessBlobKey,
  markCronFailure,
  markCronSuccess,
} from '../../src/lib/cronLastSuccess.js'
import { checkDailySnapshotFreshnessAlert } from '../../scripts/notify-alert.mjs'

const SNAPSHOT_JOB = 'daily-snapshot'
const SNAPSHOT_RETRY_LIMIT = 3
const RETRY_BASE_DELAY_MS = 1000
const ALERTS_RELATIVE_PATH = path.join('coordination', 'llm-bus', 'alerts.jsonl')
const LOCAL_STORAGE_CHECKPOINT_PATH = path.join('.tmp', 'localstorage-backups', 'latest.json')
const DEFAULT_SNAPSHOT_API_ORIGIN = 'http://127.0.0.1:3000'
const DATA_DIR = 'data'
function dataRoot(repoRoot) {
  return localOnly() ? resolveStorageLocalDataDir() : path.join(repoRoot, DATA_DIR)
}
const ANALYSIS_HISTORY_PREFIX = 'analysis-history/'
const BENCHMARK_TIMEOUT_MS = 8000
const BENCHMARK_WALKBACK_DAYS = 14
const OWNER_PORTFOLIO_ID = 'me'
const SNAPSHOT_PORTFOLIOS_JOB = 'snapshot-portfolios'
const PORTFOLIO_VIEW_MODE = 'portfolio'
const CURRENT_PORTFOLIO_SCHEMA_VERSION = 3
const PORTFOLIOS_KEY = 'pf-portfolios-v1'
const ACTIVE_PORTFOLIO_KEY = 'pf-active-portfolio-v1'
const VIEW_MODE_KEY = 'pf-view-mode-v1'
const SCHEMA_VERSION_KEY = 'pf-schema-version'

function resolveRepoRoot() {
  // This root locates `data/`, the localStorage checkpoint and alerts.jsonl.
  // Deriving it from import.meta.url would move all three into the release
  // directory once this unit execs from /var/www/app/current, and
  // cleanup_releases deletes old releases. See scripts/lib/workspace-root.mjs.
  return resolveWorkspaceRoot(import.meta.url, 2)
}

function resolveReleaseRoot() {
  // HPI §2.3 v30: the benchmark lane's provenance (release manifest, calendar files) is read
  // from the release actually executing — unlike the workspace root above.
  return path.resolve(path.dirname(realpathSync(fileURLToPath(import.meta.url))), '..', '..')
}

function getBlobToken() {
  return getPrivateBlobToken()
}

function resolveSnapshotApiOrigin() {
  return (
    String(process.env.SNAPSHOT_WORKER_API_ORIGIN || '').trim() ||
    String(process.env.INTERNAL_API_ORIGIN || '').trim() ||
    String(process.env.JCV_API_ORIGIN || '').trim() ||
    DEFAULT_SNAPSHOT_API_ORIGIN
  ).replace(/\/+$/, '')
}

function buildAlertPath(repoRoot) {
  if (localOnly()) return path.join(dataRoot(repoRoot), 'alerts.jsonl')
  return path.join(repoRoot, ALERTS_RELATIVE_PATH)
}

async function appendJsonLine(filePath, payload) {
  await fsPromises.mkdir(path.dirname(filePath), { recursive: true })
  await fsPromises.appendFile(filePath, `${JSON.stringify(payload)}\n`, 'utf8')
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function shiftIsoDate(date, days) {
  const value = new Date(`${String(date || '').trim()}T00:00:00Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

async function retryAsync(
  label,
  fn,
  { attempts = SNAPSHOT_RETRY_LIMIT, baseDelayMs = RETRY_BASE_DELAY_MS, logger = console } = {}
) {
  let lastError = null

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fn(attempt)
    } catch (error) {
      lastError = error
      logger.warn?.(`[snapshot-worker] ${label} failed on attempt ${attempt}/${attempts}:`, error)
      if (attempt >= attempts) break
      await sleep(baseDelayMs * 2 ** (attempt - 1))
    }
  }

  throw lastError || new Error(`${label} failed`)
}

async function readTextFile(targetPath) {
  return fsPromises.readFile(targetPath, 'utf8')
}

async function readJsonFile(targetPath) {
  return JSON.parse(await readTextFile(targetPath))
}

async function readBlobJson(pathname, { token, getImpl = blobGet } = {}) {
  const text = await readBlobText(pathname, { token, getImpl })
  return text ? JSON.parse(text) : null
}

async function readRequiredJsonArtifact(
  localPath,
  blobPath,
  missingCode,
  { token, getImpl = blobGet } = {}
) {
  try {
    return await readJsonFile(localPath)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }

  if (localOnly()) {
    throw Object.assign(new Error('missing local snapshot input'), { code: missingCode })
  }
  const payload = await readBlobJson(blobPath, { token, getImpl })
  if (payload == null) {
    throw Object.assign(new Error(`missing required artifact: ${localPath} / ${blobPath}`), {
      code: missingCode,
    })
  }
  return payload
}

async function listAllBlobs(prefix, { token, listImpl = blobList } = {}) {
  const blobs = []
  let cursor

  do {
    const page = await listImpl({
      prefix,
      token,
      cursor,
      limit: 1000,
    })

    blobs.push(...(Array.isArray(page?.blobs) ? page.blobs : []))
    cursor = page?.cursor || null
  } while (cursor)

  return blobs
}

export async function listAllPrefixStoreObjects(listObjects, { token, listImpl = blobList } = {}) {
  const items = []
  let cursor = null

  do {
    const page = await listObjects(
      {
        prefix: '',
        cursor,
        limit: 1000,
      },
      {
        token,
        listImpl,
      }
    )

    items.push(...page.items)
    cursor = page.nextCursor
  } while (cursor)

  return items
}

function analysisHistoryFileNameToPathname(fileName = '') {
  return String(fileName || '').replace(/__/g, '/')
}

function sha256Text(value) {
  return createHash('sha256')
    .update(String(value || ''), 'utf8')
    .digest('hex')
}

function inferJsonSchemaVersion(value, fallback = DAILY_SNAPSHOT_SCHEMA_VERSION) {
  const inferred = inferArtifactSchemaVersion(value)
  return inferred ?? fallback
}

async function loadAnalysisHistoryArtifacts(
  repoRoot,
  { token, listImpl = blobList, getImpl = blobGet } = {}
) {
  const dataDir = dataRoot(repoRoot)
  const artifacts = []

  try {
    const entries = await fsPromises.readdir(dataDir)
    for (const fileName of entries) {
      if (!fileName.startsWith('analysis-history__') || !fileName.endsWith('.json')) continue
      const pathname = analysisHistoryFileNameToPathname(fileName)
      artifacts.push({
        pathname,
        payload: await readJsonFile(path.join(dataDir, fileName)),
        source: `local:${path.join(DATA_DIR, fileName)}`,
      })
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }

  if (localOnly() || artifacts.length > 0) {
    return artifacts.sort((left, right) => left.pathname.localeCompare(right.pathname))
  }

  const blobs = await listAllBlobs(ANALYSIS_HISTORY_PREFIX, { token, listImpl })
  const remoteArtifacts = []
  for (const blob of blobs) {
    remoteArtifacts.push({
      pathname: blob.pathname,
      payload: await readBlobJson(blob.pathname, { token, getImpl }),
      source: `blob:${blob.pathname}`,
    })
  }

  return remoteArtifacts.sort((left, right) => left.pathname.localeCompare(right.pathname))
}

function buildPortfolioRegistry(portfolioIds = [], snapshotDate = '') {
  return portfolioIds.map((portfolioId) => ({
    id: portfolioId,
    name: portfolioId === OWNER_PORTFOLIO_ID ? '我' : portfolioId,
    isOwner: portfolioId === OWNER_PORTFOLIO_ID,
    createdAt: snapshotDate,
  }))
}

function extractCheckpointPortfolioIds(storage = {}) {
  const ids = new Set([OWNER_PORTFOLIO_ID])
  const declared = Array.isArray(storage?.[PORTFOLIOS_KEY]) ? storage[PORTFOLIOS_KEY] : []
  for (const portfolio of declared) {
    const id = String(portfolio?.id || '').trim()
    if (id) ids.add(id)
  }

  for (const key of Object.keys(storage || {})) {
    const match = key.match(/^pf-(.+)-holdings-v2$/)
    if (match?.[1]) ids.add(match[1])
  }

  return Array.from(ids)
}

function findMissingCheckpointHoldingsKeys(storage = {}) {
  return extractCheckpointPortfolioIds(storage).filter(
    (portfolioId) => !Object.prototype.hasOwnProperty.call(storage, `pf-${portfolioId}-holdings-v2`)
  )
}

async function buildSyntheticLocalStorageCheckpoint({
  now = new Date(),
  token,
  listImpl = blobList,
  fetchImpl = fetch,
  origin = resolveSnapshotApiOrigin(),
  logger = console,
} = {}) {
  const snapshotDate = formatDailySnapshotDate(now)
  const portfolioIds = await loadActivePortfolioIds({
    token,
    listImpl,
    fetchImpl,
    origin,
    logger,
  })
  const storage = {
    [PORTFOLIOS_KEY]: buildPortfolioRegistry(portfolioIds, snapshotDate),
    [ACTIVE_PORTFOLIO_KEY]: portfolioIds.includes(OWNER_PORTFOLIO_ID)
      ? OWNER_PORTFOLIO_ID
      : portfolioIds[0] || OWNER_PORTFOLIO_ID,
    [VIEW_MODE_KEY]: PORTFOLIO_VIEW_MODE,
    [SCHEMA_VERSION_KEY]: CURRENT_PORTFOLIO_SCHEMA_VERSION,
  }
  let nonEmptyHoldingsCount = 0

  for (const portfolioId of portfolioIds) {
    const holdings = await loadPortfolioHoldings(portfolioId, {
      origin,
      token,
      listImpl,
      fetchImpl,
      logger,
    })
    if (Array.isArray(holdings) && holdings.length > 0) nonEmptyHoldingsCount += 1

    storage[`pf-${portfolioId}-holdings-v2`] = Array.isArray(holdings) ? holdings : []
    storage[`pf-${portfolioId}-log-v2`] = []
    storage[`pf-${portfolioId}-targets-v1`] = {}
    storage[`pf-${portfolioId}-fundamentals-v1`] = {}
    storage[`pf-${portfolioId}-news-events-v1`] = []
    storage[`pf-${portfolioId}-research-history-v1`] = []
  }

  if (nonEmptyHoldingsCount === 0) {
    throw Object.assign(
      new Error(`${LOCAL_STORAGE_CHECKPOINT_PATH} is missing and server holdings are unavailable`),
      { code: 'MISSING_SERVER_HOLDINGS' }
    )
  }

  const payload = {
    version: DAILY_SNAPSHOT_SCHEMA_VERSION,
    app: 'portfolio-dashboard',
    source: 'server-synthesized',
    exportedAt: new Date(now).toISOString(),
    storage,
  }

  return {
    checkpointPath: null,
    source: 'server-synthesized:/api/brain+portfolio-blobs',
    text: JSON.stringify(payload, null, 2),
    payload,
  }
}

async function loadLocalStorageCheckpoint(
  repoRoot,
  {
    now = new Date(),
    token,
    listImpl = blobList,
    fetchImpl = fetch,
    origin = resolveSnapshotApiOrigin(),
    logger = console,
  } = {}
) {
  // Never price an old browser export as current SSD holdings.
  if (localOnly())
    return buildSyntheticLocalStorageCheckpoint({ now, token, listImpl, fetchImpl, origin, logger })
  const checkpointPath = path.join(repoRoot, LOCAL_STORAGE_CHECKPOINT_PATH)
  let text
  try {
    text = await readTextFile(checkpointPath)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    return buildSyntheticLocalStorageCheckpoint({
      now,
      token,
      listImpl,
      fetchImpl,
      origin,
      logger,
    })
  }
  let payload
  try {
    payload = JSON.parse(text)
    if (
      !payload ||
      typeof payload !== 'object' ||
      Array.isArray(payload) ||
      !payload.storage ||
      typeof payload.storage !== 'object' ||
      Array.isArray(payload.storage)
    ) {
      throw new Error('checkpoint payload missing storage key or wrong type')
    }
  } catch (parseError) {
    logger.warn?.(
      `[snapshot-worker] local checkpoint at ${checkpointPath} is unreadable (${parseError.message}); falling back to server synthesis`
    )
    return buildSyntheticLocalStorageCheckpoint({
      now,
      token,
      listImpl,
      fetchImpl,
      origin,
      logger,
    })
  }
  const missingHoldingsKeys = findMissingCheckpointHoldingsKeys(payload.storage)
  if (missingHoldingsKeys.length > 0) {
    logger.warn?.(
      `[snapshot-worker] local checkpoint at ${checkpointPath} is missing holdings keys (${missingHoldingsKeys.join(', ')}); falling back to server synthesis`
    )
    return buildSyntheticLocalStorageCheckpoint({
      now,
      token,
      listImpl,
      fetchImpl,
      origin,
      logger,
    })
  }
  return {
    checkpointPath,
    source: `local:${LOCAL_STORAGE_CHECKPOINT_PATH}`,
    text,
    payload,
  }
}

function buildResearchArtifactRecords({ snapshotDate, researchIndex, backupState }) {
  const prefix = getSnapshotResearchPrefix(snapshotDate)
  const records = [
    buildManifestFileRecord({
      pathname: `${prefix}research-index.json`,
      content: researchIndex,
      schemaVersion: inferJsonSchemaVersion(researchIndex),
      source: 'canonical:research-index.json',
    }),
  ]

  for (const portfolioId of backupState.portfolioIds) {
    const storageKey = `pf-${portfolioId}-research-history-v1`
    records.push(
      buildManifestFileRecord({
        pathname: `${prefix}portfolio-${portfolioId}-research-history.json`,
        content: backupState.storage[storageKey] || [],
        schemaVersion: backupState.global.schemaVersion || DAILY_SNAPSHOT_SCHEMA_VERSION,
        source: `backup:${storageKey}`,
      })
    )
  }

  return records
}

function buildBrainArtifactRecords({
  snapshotDate,
  strategyBrain,
  analysisHistoryIndex,
  analysisHistoryArtifacts,
}) {
  const prefix = getSnapshotBrainPrefix(snapshotDate)
  const records = [
    buildManifestFileRecord({
      pathname: `${prefix}strategy-brain.json`,
      content: strategyBrain,
      schemaVersion: inferJsonSchemaVersion(strategyBrain),
      source: 'canonical:strategy-brain.json',
    }),
    buildManifestFileRecord({
      pathname: `${prefix}analysis-history-index.json`,
      content: analysisHistoryIndex,
      schemaVersion: inferJsonSchemaVersion(analysisHistoryIndex),
      source: 'canonical:analysis-history-index.json',
    }),
  ]

  for (const artifact of analysisHistoryArtifacts) {
    const relativePath = artifact.pathname.replace(/^analysis-history\/?/, '')
    records.push(
      buildManifestFileRecord({
        pathname: `${prefix}analysis-history/${relativePath}`,
        content: artifact.payload,
        schemaVersion: inferJsonSchemaVersion(artifact.payload),
        source: artifact.source,
      })
    )
  }

  return records
}

function buildPortfolioStateArtifactRecords({ snapshotDate, backupState }) {
  const prefix = getSnapshotPortfolioStatePrefix(snapshotDate)
  const records = []
  const sourcePrefix = backupState.source === 'server-synthesized' ? 'synthetic' : 'backup'

  for (const portfolioId of backupState.portfolioIds) {
    const files = backupState.portfolios[portfolioId] || {}
    for (const [fileName, value] of Object.entries(files)) {
      records.push(
        buildManifestFileRecord({
          pathname: `${prefix}${portfolioId}/${fileName}`,
          content: value,
          schemaVersion: backupState.global.schemaVersion || DAILY_SNAPSHOT_SCHEMA_VERSION,
          source: `${sourcePrefix}:pf-${portfolioId}-${fileName.replace(/\.json$/, '')}`,
        })
      )
    }
  }

  return records
}

function buildLocalStorageArtifactRecord({
  snapshotDate,
  checkpointText,
  checkpointPayload,
  checkpointPath,
  checkpointSource = '',
  repoRoot,
}) {
  return buildManifestFileRecord({
    pathname: getDailySnapshotLocalStorageKey(snapshotDate),
    content: checkpointText,
    schemaVersion: Number(checkpointPayload?.version || 0) || DAILY_SNAPSHOT_SCHEMA_VERSION,
    source:
      String(checkpointSource || '').trim() || `local:${path.relative(repoRoot, checkpointPath)}`,
  })
}

function buildBenchmarkArtifactRecord({ snapshotDate, payload }) {
  return buildManifestFileRecord({
    pathname: getBenchmarkSnapshotKey(snapshotDate),
    content: payload,
    schemaVersion: payload?.schemaVersion,
    source: payload?.source || DEFAULT_BENCHMARK_SOURCE,
  })
}

function getPortfolioHoldingsFromBackup(backupState, portfolioId) {
  const holdings = backupState?.portfolios?.[portfolioId]?.['holdings.json']
  return Array.isArray(holdings) ? holdings : []
}

function formatBestEffortError(error) {
  return error?.message || String(error || 'unknown error')
}

function formatErrorCode(error) {
  const code = error?.code ?? error?.statusCode ?? error?.status ?? error?.name ?? null
  return code == null || code === '' ? null : String(code)
}

function resolveBenchmarkShadowBackendName(primary) {
  return primary === 'gcs' ? 'vercel' : 'gcs'
}

function normalizeRemoteErrors(remoteErrors = []) {
  return (Array.isArray(remoteErrors) ? remoteErrors : []).map((item) => ({
    backend: item?.backend || null,
    error: formatBestEffortError(item?.error || item),
    errorCode: formatErrorCode(item?.error || item),
  }))
}

function buildRetentionDeleteFailure(pathname, primary, cause, remoteErrors = []) {
  return {
    pathname,
    primary,
    error: formatBestEffortError(cause),
    errorCode: formatErrorCode(cause),
    remoteErrors: normalizeRemoteErrors(remoteErrors),
  }
}

function getBenchmarkRetentionDeleteFailure(pathname, result, options = {}) {
  const primary = benchmarkSnapshotStore.resolveStoragePolicy(options).primary
  if (primary !== 'gcs' && primary !== 'vercel') return null

  const remoteResults = Array.isArray(result?.remoteResults) ? result.remoteResults : []
  const confirmedPrimaryDelete = remoteResults.some(
    (item) => item?.backend === primary && ['deleted', 'missing'].includes(item?.status)
  )
  const remoteErrors = Array.isArray(result?.remoteErrors) ? result.remoteErrors : []
  const fatalRemoteErrors = confirmedPrimaryDelete
    ? remoteErrors.filter((item) => item?.backend !== resolveBenchmarkShadowBackendName(primary))
    : remoteErrors

  if (fatalRemoteErrors.length === 0 && confirmedPrimaryDelete) return null

  const cause =
    fatalRemoteErrors[0]?.error ||
    new Error(`[snapshot-worker] primary ${primary} delete was not confirmed for ${pathname}`)
  return buildRetentionDeleteFailure(pathname, primary, cause, fatalRemoteErrors)
}

// Exported for tests: this is the PRODUCTION daily-snapshot write path, but it had no direct test
// coverage, which is how the 32-day 假平線 (quotes=null) survived a month of code review. Mirrors
// api/cron/snapshot-portfolios.js, which likewise exports its internals for testing.
export async function writeCanonicalPortfolioSnapshots({
  snapshotDate,
  now,
  backupState,
  token,
  putImpl,
  getImpl = blobGet,
  listImpl = blobList,
  resolveQuotesImpl = resolveSnapshotQuotes,
  writeSnapshotImpl = writePortfolioSnapshot,
  logger = console,
} = {}) {
  const result = {
    processed: 0,
    succeeded: 0,
    skipped: 0,
    failed: 0,
    files: [],
    portfolioIds: [],
    errors: [],
    markerKey: null,
    markerError: null,
    error: null,
  }

  const pending = []
  for (const portfolioId of backupState?.portfolioIds || []) {
    result.processed += 1
    const holdings = getPortfolioHoldingsFromBackup(backupState, portfolioId)
    if (holdings.length === 0) {
      result.skipped += 1
      continue
    }
    pending.push({ portfolioId, holdings })
  }

  // 假平線 (2026-07-16): this path used to call buildPortfolioSnapshot(id, holdings, null, date) —
  // with quotes=null AND no options.pricing, buildPortfolioSnapshot falls back to the price already
  // stored on each holding, so every snapshot re-priced the book at whatever the last sync wrote.
  // Production ran 32 consecutive days (2026-06-15..07-16) with an identical totalValue of 93,926 and
  // a lying pricedCount=20 / missingPriceCount=0, and portfolio-benchmark-zscore charted that frozen
  // line against a live 0050 — rendering a fabricated "portfolio 0%" in 今天漲跌正常嗎？.
  // resolveSnapshotQuotes is the canonical resolver api/cron/snapshot-portfolios.js:476-502 already
  // uses; it hard-fails (NO_CLOSE_PRICE_SNAPSHOT) rather than inventing prices, per the D2/R1 contract
  // documented at snapshot-portfolios.js:347-352. Resolve once per run (quotes are per-date, not
  // per-portfolio) and fail the whole step rather than write a fresh-looking lie.
  let priceResolution = null
  if (pending.length > 0) {
    try {
      priceResolution = await resolveQuotesImpl({ seedDate: snapshotDate })
    } catch (error) {
      const message = formatBestEffortError(error)
      result.failed += pending.length
      result.error = message
      for (const item of pending) {
        result.errors.push({ portfolioId: item.portfolioId, error: message })
      }
      logger.warn?.(
        `[snapshot-worker] canonical portfolio snapshots aborted for ${snapshotDate}: ${message}`
      )
      pending.length = 0
    }
  }

  for (const item of pending) {
    try {
      const snapshot = buildPortfolioSnapshot(
        item.portfolioId,
        item.holdings,
        priceResolution.quotes,
        snapshotDate,
        { pricing: priceResolution.pricing }
      )
      await writeSnapshotImpl(item.portfolioId, snapshot, {})
      result.succeeded += 1
      result.portfolioIds.push(item.portfolioId)
      result.files.push(getPortfolioSnapshotKey(item.portfolioId, snapshotDate))
    } catch (error) {
      result.failed += 1
      const message = formatBestEffortError(error)
      result.errors.push({ portfolioId: item.portfolioId, error: message })
      logger.warn?.(
        `[snapshot-worker] canonical portfolio snapshot skipped for ${item.portfolioId}/${snapshotDate}: ${message}`
      )
    }
  }

  // Freshness contract (3-state) — this worker (NOT api/cron/snapshot-portfolios.js) is the PRODUCTION
  // daily-snapshot path (deploy/systemd/jcv-daily-snapshot.service). succeeded>0 → advance the
  // snapshot-portfolios marker; every attempted write failed (succeeded 0, failed>0) → mark FAILURE
  // rather than leave a stale-green marker; all-skipped (empty holdings) → leave the marker untouched.
  //
  // Scope of that FAILURE marker, stated exactly (2026-07-18 fix ⑥):
  // NOTHING CONSUMES IT YET.
  //   - `scripts/server-health-report.mjs` CRON_MARKER_JOBS does not enumerate `snapshot-portfolios`
  //     (grep: 0 hits), so server-health never reads this marker.
  //   - Marker I/O now goes through api/_lib/last-success-store.js. With the production GCS primary,
  //     the low-level Blob impls passed below are ignored and the marker lands in GCS.
  // Wiring a consumer remains separate work; canonical backend routing is fixed by fix ⑥.
  // Until a consumer is wired, an all-day pricing outage is NOT surfaced to ops by this marker; the run-level
  // `ok:false, status:'degraded'` is written to the daily-snapshot log but daily-snapshot's own
  // marker still advances. Stated so the remaining gap is tracked, not papered over.
  // Failure-first (2026-07-16 review, Codex R2 blocker #1). This used to read
  // `if (succeeded > 0) markCronSuccess`, which wins the branch on a PARTIAL failure: two
  // portfolios where one write throws yields succeeded:1 / failed:1 and still advanced a green
  // marker, while the manifest and run status for the same run said degraded. The failed
  // portfolio silently has no snapshot for that day. Matches api/cron/snapshot-portfolios.js.
  if (result.failed === 0 && result.succeeded > 0) {
    result.markerKey = getLastSuccessBlobKey(SNAPSHOT_PORTFOLIOS_JOB)
    try {
      await markCronSuccess(SNAPSHOT_PORTFOLIOS_JOB, {
        token,
        now,
        expectedCadence: 'daily',
        maxDayGap: 1,
        access: 'private',
        getImpl,
        listImpl,
        putImpl,
        logger,
      })
    } catch (error) {
      result.markerError = formatBestEffortError(error)
      logger.warn?.(
        `[snapshot-worker] canonical portfolio snapshot marker failed for ${snapshotDate}: ${result.markerError}`
      )
    }
  } else if (result.failed > 0) {
    result.markerKey = getLastSuccessBlobKey(SNAPSHOT_PORTFOLIOS_JOB)
    try {
      await markCronFailure(SNAPSHOT_PORTFOLIOS_JOB, {
        token,
        now,
        expectedCadence: 'daily',
        maxDayGap: 1,
        access: 'private',
        getImpl,
        listImpl,
        putImpl,
        logger,
        error: new Error(
          // "N of M" not "all N": after the failure-first marker change this branch also fires on a
          // PARTIAL failure (e.g. 1 failed of 2), where "all 1 failed" would misstate the outcome.
          `${result.failed} of ${result.succeeded + result.failed} canonical portfolio snapshot write(s) failed for ${snapshotDate}`
        ),
      })
    } catch (error) {
      result.markerError = formatBestEffortError(error)
      logger.warn?.(
        `[snapshot-worker] canonical portfolio snapshot FAILURE marker write failed for ${snapshotDate}: ${result.markerError}`
      )
    }
  }

  const errorParts = result.errors.map((entry) => `${entry.portfolioId}: ${entry.error}`)
  if (result.markerError) errorParts.push(`marker: ${result.markerError}`)
  result.error = errorParts.length > 0 ? errorParts.join('; ') : null

  // Emit a success summary so daily canonical-snapshot accumulation is auditable
  // straight from journalctl (previously the producer logged ONLY on .warn for
  // per-portfolio failures, so a healthy run — or one that silently skipped every
  // portfolio for empty holdings — left zero journal trace). Routed through .warn
  // when anything failed so the line surfaces at the same level as the failures.
  const summary =
    `[snapshot-worker] canonical portfolio snapshots for ${snapshotDate}: ` +
    `processed=${result.processed} succeeded=${result.succeeded} ` +
    `skipped=${result.skipped} failed=${result.failed}` +
    (result.portfolioIds.length > 0 ? ` ids=${result.portfolioIds.join(',')}` : '')
  if (result.failed > 0) logger.warn?.(summary)
  else (logger.info || logger.log)?.(summary)

  return result
}

function deriveLaneCounts(artifacts) {
  const counts = {}
  for (const artifact of artifacts || []) {
    const pathname = String(artifact?.pathname || '').trim()
    if (!pathname) continue
    const lane = `${pathname.split('/').slice(0, -1).join('/')}/`
    counts[lane] = (counts[lane] || 0) + 1
  }
  return counts
}

async function buildBenchmarkSnapshotPayload(snapshotDate) {
  const observation = resolvePriceReturnObservation(snapshotDate)
  const adjustedQuery = queryFinMindDataset('adjustedPrice', {
    code: DEFAULT_BENCHMARK_CODE,
    startDate: shiftIsoDate(snapshotDate, -BENCHMARK_WALKBACK_DAYS),
    endDate: snapshotDate,
    timeoutMs: BENCHMARK_TIMEOUT_MS,
  })
  // HPI §2.3 v30: the raw window starts at this storage date's own `P`; no calendar, no query.
  const rawQuery = observation.previous
    ? queryFinMindDataset('price', {
        code: DEFAULT_BENCHMARK_CODE,
        startDate: observation.previous,
        endDate: snapshotDate,
        timeoutMs: BENCHMARK_TIMEOUT_MS,
      })
    : null
  const [adjusted, raw] = await Promise.allSettled([adjustedQuery, rawQuery])
  if (adjusted.status === 'rejected') throw adjusted.reason

  const snapshot = buildAdjustedBenchmarkSnapshot({ rows: adjusted.value, snapshotDate })
  if (!snapshot) return null

  let lane = null
  let laneReason = observation.reason
  if (!laneReason) {
    if (raw.status === 'rejected') {
      laneReason = 'fetch_failed'
    } else {
      ;({ lane, reason: laneReason } = buildPriceReturnLaneForTarget({
        rows: raw.value,
        target: observation.target,
        previous: observation.previous,
      }))
    }
  }
  return { snapshot, lane, laneReason, observation }
}

function buildSnapshotManifest({
  snapshotDate,
  now,
  backupState,
  files,
  retention,
  portfolioSnapshotResult = null,
  benchmarkLane = null,
}) {
  const researchPrefix = getSnapshotResearchPrefix(snapshotDate)
  const brainPrefix = getSnapshotBrainPrefix(snapshotDate)
  const portfolioStatePrefix = getSnapshotPortfolioStatePrefix(snapshotDate)
  const artifactFailures = files
    .filter((file) => file?.writeFailed)
    .map(({ pathname, source, error, errorCode }) => ({
      pathname,
      source,
      status: 'failed',
      error,
      errorCode: errorCode || null,
    }))

  // 假平線 review (2026-07-16, Codex blocker #2) + PD-101 S1: manifest status shares
  // the single run-outcome predicate so benchmark/portfolio/artifact failures cannot
  // produce a contradictory `complete` manifest.
  const portfolioSnapshotsFailed = Number(portfolioSnapshotResult?.failed) > 0
  const manifestOutcome = evaluateDailySnapshotRun({
    snapshotDate,
    artifactFailures,
    retentionFailures: retention?.failedPathnames || [],
    portfolioSnapshotFailureCount: portfolioSnapshotsFailed ? 1 : 0,
    benchmarkLane,
  })

  return {
    schemaVersion: DAILY_SNAPSHOT_SCHEMA_VERSION,
    snapshotDate,
    generatedAt: new Date(now).toISOString(),
    status: manifestOutcome.ok ? 'complete' : 'degraded',
    timeZone: DAILY_SNAPSHOT_TIMEZONE,
    source: 'vm-worker',
    staleAfterHours: DAILY_SNAPSHOT_STALE_AFTER_HOURS,
    retention,
    portfolios: backupState.portfolioIds,
    portfolioSnapshotFiles: portfolioSnapshotResult?.files || [],
    portfolioSnapshotError: portfolioSnapshotResult?.error || null,
    canonicalPortfolioSnapshots: portfolioSnapshotResult
      ? {
          processed: portfolioSnapshotResult.processed,
          succeeded: portfolioSnapshotResult.succeeded,
          skipped: portfolioSnapshotResult.skipped,
          failed: portfolioSnapshotResult.failed,
          portfolioIds: portfolioSnapshotResult.portfolioIds,
          markerKey: portfolioSnapshotResult.markerKey,
          markerError: portfolioSnapshotResult.markerError,
          errors: portfolioSnapshotResult.errors,
        }
      : null,
    artifactFailures,
    // HPI §2.3 v30: diagnostic only; the benchmark key itself carries the provenance.
    benchmarkLane,
    expectedLaneCounts: deriveLaneCounts(files),
    counts: {
      totalFiles: files.length,
      failedFiles: artifactFailures.length,
      researchFiles: files.filter((file) => file.pathname.startsWith(researchPrefix)).length,
      brainFiles: files.filter((file) => file.pathname.startsWith(brainPrefix)).length,
      portfolioStateFiles: files.filter((file) => file.pathname.startsWith(portfolioStatePrefix))
        .length,
      checkpointFiles: files.filter(
        (file) => file.pathname === getDailySnapshotLocalStorageKey(snapshotDate)
      ).length,
      benchmarkFiles: files.filter(
        (file) => file.pathname === getBenchmarkSnapshotKey(snapshotDate)
      ).length,
    },
    files: files.map(
      ({
        pathname,
        checksum,
        url,
        schemaVersion,
        sizeBytes,
        source,
        contentType,
        writeStatus,
        writeFailed,
        error,
        errorCode,
      }) => ({
        pathname,
        checksum,
        url,
        schemaVersion,
        sizeBytes,
        source,
        contentType,
        writeStatus: writeStatus || (writeFailed ? 'failed' : 'written'),
        writeFailed: Boolean(writeFailed),
        error: error || null,
        errorCode: errorCode || null,
      })
    ),
  }
}

function parseDateFromPathname(pathname = '') {
  const normalized = String(pathname || '').trim()
  const match =
    normalized.match(/^snapshot\/(?:research|brain|portfolio-state)\/(\d{4}-\d{2}-\d{2})\//) ||
    normalized.match(/^snapshot\/benchmark\/(\d{4}-\d{2}-\d{2})\.json$/) ||
    normalized.match(
      /^snapshot\/(?:localStorage-checkpoint|daily-manifest)\/(\d{4}-\d{2}-\d{2})\.json$/
    ) ||
    normalized.match(/^last-success\/daily-snapshot\/(\d{4}-\d{2}-\d{2})\.txt$/)
  return match ? match[1] : ''
}

function daysBetween(fromDate, toDate) {
  const from = Date.parse(`${String(fromDate || '').trim()}T00:00:00.000Z`)
  const to = Date.parse(`${String(toDate || '').trim()}T00:00:00.000Z`)
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return 0
  return Math.floor((to - from) / (24 * 60 * 60 * 1000))
}

export async function purgeExpiredDailySnapshots({
  now = new Date(),
  token = getBlobToken(),
  keepDays = resolveDailySnapshotColdRetentionDays(),
  listImpl = blobList,
  delImpl = blobDel,
  logger = console,
  dryRun = false,
} = {}) {
  if (!token && !localOnly()) {
    throw new Error('BLOB_READ_WRITE_TOKEN is required for daily snapshot retention')
  }

  const effectiveKeepDays = parseRetentionDays(keepDays, DAILY_SNAPSHOT_COLD_RETENTION_DAYS)
  const today = formatDailySnapshotDate(now)
  const researchCandidates = []
  const brainCandidates = []
  const portfolioStateCandidates = []
  const benchmarkCandidates = []
  const genericCandidates = []

  for (const item of await listAllPrefixStoreObjects(listSnapshotResearchObjects, {
    token,
    listImpl,
  })) {
    const snapshotDate = parseDateFromPathname(item.pathname)
    if (!snapshotDate) continue
    if (daysBetween(snapshotDate, today) <= effectiveKeepDays) continue
    researchCandidates.push(item.pathname)
  }

  for (const item of await listAllPrefixStoreObjects(listSnapshotBrainObjects, {
    token,
    listImpl,
  })) {
    const snapshotDate = parseDateFromPathname(item.pathname)
    if (!snapshotDate) continue
    if (daysBetween(snapshotDate, today) <= effectiveKeepDays) continue
    brainCandidates.push(item.pathname)
  }

  for (const item of await listAllPrefixStoreObjects(listSnapshotPortfolioStateObjects, {
    token,
    listImpl,
  })) {
    const snapshotDate = parseDateFromPathname(item.pathname)
    if (!snapshotDate) continue
    if (daysBetween(snapshotDate, today) <= effectiveKeepDays) continue
    portfolioStateCandidates.push(item.pathname)
  }

  const benchmarkKeys = await listBenchmarkSnapshotKeys({ token, listImpl, logger })
  for (const key of benchmarkKeys) {
    const snapshotDate = parseDateFromPathname(key)
    if (!snapshotDate) continue
    if (daysBetween(snapshotDate, today) <= effectiveKeepDays) continue
    benchmarkCandidates.push(key)
  }

  const genericPrefixes = [
    'snapshot/localStorage-checkpoint/',
    'snapshot/daily-manifest/',
    'last-success/daily-snapshot/',
  ]

  for (const prefix of genericPrefixes) {
    const blobs = await listAllBlobs(prefix, { token, listImpl })
    for (const blob of blobs) {
      const snapshotDate = parseDateFromPathname(blob.pathname)
      if (!snapshotDate) continue
      if (daysBetween(snapshotDate, today) <= effectiveKeepDays) continue
      genericCandidates.push(blob.pathname)
    }
  }

  const candidates = [
    ...researchCandidates,
    ...brainCandidates,
    ...portfolioStateCandidates,
    ...benchmarkCandidates,
    ...genericCandidates,
  ]
  const confirmedBenchmarkDeletes = []
  const retentionFailures = []

  if (!dryRun && candidates.length > 0) {
    for (let index = 0; index < researchCandidates.length; index += 100) {
      await deleteSnapshotResearchObjects(researchCandidates.slice(index, index + 100), {
        token,
        delImpl,
        listImpl,
        logger,
      })
    }

    for (let index = 0; index < brainCandidates.length; index += 100) {
      await deleteSnapshotBrainObjects(brainCandidates.slice(index, index + 100), {
        token,
        delImpl,
        listImpl,
        logger,
      })
    }

    for (let index = 0; index < portfolioStateCandidates.length; index += 100) {
      await deleteSnapshotPortfolioStateObjects(
        portfolioStateCandidates.slice(index, index + 100),
        {
          token,
          delImpl,
          listImpl,
          logger,
        }
      )
    }

    for (const key of benchmarkCandidates) {
      const snapshotDate = parseDateFromPathname(key)
      if (!snapshotDate) continue
      const deleteOptions = { token, delImpl, listImpl, logger }
      let deleteResult
      try {
        deleteResult = await deleteBenchmarkSnapshot(snapshotDate, deleteOptions)
      } catch (error) {
        const primary = benchmarkSnapshotStore.resolveStoragePolicy(deleteOptions).primary
        const failure = buildRetentionDeleteFailure(key, primary, error, [
          { backend: primary, error },
        ])
        retentionFailures.push(failure)
        logger.error?.(
          `[snapshot-worker] failed to purge benchmark snapshot ${key} from primary ${primary}: ${failure.error}`
        )
        continue
      }

      const failure = getBenchmarkRetentionDeleteFailure(key, deleteResult, deleteOptions)
      if (failure) {
        retentionFailures.push(failure)
        logger.error?.(
          `[snapshot-worker] failed to purge benchmark snapshot ${key} from primary ${failure.primary}: ${failure.error}`
        )
        continue
      }

      confirmedBenchmarkDeletes.push(key)
    }

    for (let index = 0; index < genericCandidates.length; index += 100) {
      await delImpl(genericCandidates.slice(index, index + 100), { token })
    }
  }

  const deletedPathnames = dryRun
    ? candidates
    : [
        ...researchCandidates,
        ...brainCandidates,
        ...portfolioStateCandidates,
        ...confirmedBenchmarkDeletes,
        ...genericCandidates,
      ]

  if (candidates.length > 0) {
    const failureSuffix = retentionFailures.length > 0 ? `; ${retentionFailures.length} failed` : ''
    logger.info?.(
      `[snapshot-worker] ${dryRun ? 'would purge' : 'purged'} ${deletedPathnames.length} daily snapshot artifact(s) older than ${effectiveKeepDays} days${failureSuffix}`
    )
  }

  return {
    dryRun,
    keepDays: effectiveKeepDays,
    deletedCount: deletedPathnames.length,
    deletedPathnames,
    failedCount: retentionFailures.length,
    failedPathnames: retentionFailures.map((failure) => failure.pathname),
    retentionFailures,
  }
}

async function writeSnapshotArtifacts(
  records,
  {
    token,
    putImpl = blobPut,
    logger = console,
    wallClock = () => new Date(),
    writerIdentity = { releaseSha: null, calendarFingerprint: null },
  } = {}
) {
  const written = []
  let benchmarkLane = null

  for (const record of records) {
    let result

    if (record.pathname.startsWith('snapshot/research/')) {
      // Intentional: prefix-store JSON writes canonicalize payloads.
      // Migration may raw-copy historical bytes into GCS, so drift checks
      // should compare normalized JSON semantics instead of raw bytes.
      result = await writeSnapshotResearchObject(record.pathname, JSON.parse(record.content), {
        token,
        putImpl,
      })
    } else if (record.pathname.startsWith('snapshot/brain/')) {
      result = await writeSnapshotBrainObject(record.pathname, JSON.parse(record.content), {
        token,
        putImpl,
      })
    } else if (record.pathname.startsWith('snapshot/portfolio-state/')) {
      result = await writeSnapshotPortfolioStateObject(
        record.pathname,
        JSON.parse(record.content),
        {
          token,
          putImpl,
        }
      )
    } else if (record.pathname.startsWith('snapshot/benchmark/')) {
      const { benchmarkLaneInput, ...artifact } = record
      const receipt = await writeBenchmarkSnapshotCas({
        incoming: JSON.parse(record.content),
        lane: benchmarkLaneInput?.lane ?? null,
        laneReason: benchmarkLaneInput?.laneReason ?? null,
        observation: benchmarkLaneInput?.observation,
        identity: writerIdentity,
        wallClock,
        token,
        logger,
      })
      const { payload: _payload, error: laneError, ...laneReceipt } = receipt
      benchmarkLane = laneReceipt
      logger.info?.(
        `[snapshot-worker] benchmark priceReturn storageDate=${receipt.storageDate} target=${receipt.target} status=${receipt.status} reason=${receipt.reason} wrote=${receipt.wrote} preserved=${receipt.preserved}`
      )
      if (!receipt.keyWritten) {
        const message = laneError || `benchmark key not written: ${receipt.reason}`
        logger.error?.(
          `[snapshot-worker] benchmark snapshot write failed for ${record.pathname}: ${message}`
        )
        written.push({
          ...artifact,
          url: null,
          writeStatus: 'failed',
          writeFailed: true,
          error: message,
          errorCode: receipt.reason,
        })
        continue
      }
      written.push({ ...artifact, url: null })
      continue
    } else {
      result = await putImpl(record.pathname, record.content, {
        token,
        addRandomSuffix: false,
        allowOverwrite: true,
        access: 'private',
        contentType: record.contentType,
      })
    }

    written.push({
      ...record,
      url: result?.url || null,
    })
  }

  return { written, benchmarkLane }
}

async function generateSnapshotBundle({
  now = new Date(),
  repoRoot = resolveRepoRoot(),
  token = getBlobToken(),
  listImpl = blobList,
  getImpl = blobGet,
  fetchImpl = fetch,
  logger = console,
} = {}) {
  if (!token && !localOnly()) {
    throw new Error('BLOB_READ_WRITE_TOKEN is required for daily snapshot worker')
  }

  const snapshotDate = formatDailySnapshotDate(now)
  const checkpoint = await loadLocalStorageCheckpoint(repoRoot, {
    now,
    token,
    listImpl,
    fetchImpl,
    logger,
  })
  const backupState = extractPortfolioStateFromBackup(checkpoint.payload)
  const researchIndex = await readRequiredJsonArtifact(
    path.join(dataRoot(repoRoot), 'research-index.json'),
    'research-index.json',
    'MISSING_RESEARCH_INDEX',
    { token, getImpl }
  )
  const strategyBrain = await readRequiredJsonArtifact(
    path.join(dataRoot(repoRoot), 'strategy-brain.json'),
    'strategy-brain.json',
    'MISSING_STRATEGY_BRAIN',
    { token, getImpl }
  )
  const analysisHistoryIndex = await readRequiredJsonArtifact(
    path.join(dataRoot(repoRoot), 'analysis-history-index.json'),
    'analysis-history-index.json',
    'MISSING_ANALYSIS_HISTORY_INDEX',
    { token, getImpl }
  )
  const analysisHistoryArtifacts = await loadAnalysisHistoryArtifacts(repoRoot, {
    token,
    listImpl,
    getImpl,
  })

  try {
    await checkDailySnapshotFreshnessAlert(
      {
        visibleReport: backupState.storage[`pf-${OWNER_PORTFOLIO_ID}-daily-report-v1`] || null,
        analysisHistory: analysisHistoryIndex,
      },
      { now, logger }
    )
  } catch (error) {
    logger.warn?.(`[snapshot-worker] freshness alert check failed: ${error.message}`)
  }

  const records = [
    ...buildResearchArtifactRecords({
      snapshotDate,
      researchIndex,
      backupState,
    }),
    ...buildBrainArtifactRecords({
      snapshotDate,
      strategyBrain,
      analysisHistoryIndex,
      analysisHistoryArtifacts,
    }),
    ...buildPortfolioStateArtifactRecords({
      snapshotDate,
      backupState,
    }),
    buildLocalStorageArtifactRecord({
      snapshotDate,
      checkpointText: checkpoint.text,
      checkpointPayload: checkpoint.payload,
      checkpointPath: checkpoint.checkpointPath,
      checkpointSource: checkpoint.source,
      repoRoot,
    }),
  ]

  try {
    const benchmark = await buildBenchmarkSnapshotPayload(snapshotDate)
    if (benchmark) {
      records.push({
        ...buildBenchmarkArtifactRecord({ snapshotDate, payload: benchmark.snapshot }),
        benchmarkLaneInput: {
          lane: benchmark.lane,
          laneReason: benchmark.laneReason,
          observation: benchmark.observation,
        },
      })
    } else {
      logger.warn?.(`[snapshot-worker] benchmark snapshot missing for ${snapshotDate}; skipping`)
    }
  } catch (error) {
    logger.warn?.(`[snapshot-worker] benchmark snapshot skipped for ${snapshotDate}:`, error)
  }

  return {
    snapshotDate,
    backupState,
    records,
  }
}

function buildAlertPayload({ error, now, snapshotDate, attempts }) {
  return {
    ts: new Date(now).toISOString(),
    kind: SNAPSHOT_JOB,
    level: 'error',
    status: 'failed',
    snapshotDate: snapshotDate || formatDailySnapshotDate(now),
    attempts,
    error: error?.message || 'snapshot worker failed',
  }
}

export async function runSnapshotWorker({
  now = new Date(),
  repoRoot = resolveRepoRoot(),
  token = getBlobToken(),
  putImpl = blobPut,
  getImpl = blobGet,
  fetchImpl = fetch,
  listImpl = blobList,
  delImpl = blobDel,
  // Injectable so suites exercising the manifest/marker tree don't have to stand up a full
  // close-price snapshot just to get past pricing. Production always uses the real resolver.
  resolveQuotesImpl = resolveSnapshotQuotes,
  // HPI §2.3 v30: the lane is written only on the wall-clock day. `now` can be forged by
  // `--date`, so the wall clock is its own injection and is never derived from `now`.
  wallClock = () => new Date(),
  releaseRoot = resolveReleaseRoot(),
  logger = console,
} = {}) {
  if (!token && !localOnly()) {
    throw new Error('BLOB_READ_WRITE_TOKEN is required for daily snapshot worker')
  }

  const attemptState = { count: 0, snapshotDate: formatDailySnapshotDate(now) }
  const writerIdentity = resolveBenchmarkWriterIdentity(releaseRoot)

  try {
    const writtenRecords = await retryAsync(
      'daily snapshot',
      async (attempt) => {
        attemptState.count = attempt
        const bundle = await generateSnapshotBundle({
          now,
          repoRoot,
          token,
          listImpl,
          getImpl,
          fetchImpl,
          logger,
        })
        attemptState.snapshotDate = bundle.snapshotDate

        const { written: writtenArtifacts, benchmarkLane: writtenBenchmarkLane } =
          await writeSnapshotArtifacts(bundle.records, {
            token,
            putImpl,
            logger,
            wallClock,
            writerIdentity,
          })
        // No benchmark record at all (adjusted fetch failed or empty): still a receipt, never null.
        const benchmarkLane = writtenBenchmarkLane ?? {
          storageDate: bundle.snapshotDate,
          target: null,
          previous: null,
          status: 'degraded',
          reason: 'adjusted_unavailable',
          wrote: false,
          preserved: false,
          keyWritten: false,
        }
        let portfolioSnapshotResult = null
        try {
          portfolioSnapshotResult = await writeCanonicalPortfolioSnapshots({
            snapshotDate: bundle.snapshotDate,
            now,
            backupState: bundle.backupState,
            token,
            putImpl,
            getImpl,
            listImpl,
            resolveQuotesImpl,
            logger,
          })
        } catch (error) {
          const message = formatBestEffortError(error)
          portfolioSnapshotResult = {
            processed: bundle.backupState.portfolioIds.length,
            succeeded: 0,
            skipped: 0,
            failed: bundle.backupState.portfolioIds.length,
            files: [],
            portfolioIds: [],
            errors: [{ portfolioId: '*', error: message }],
            markerKey: null,
            markerError: null,
            error: message,
          }
          logger.warn?.(
            `[snapshot-worker] canonical portfolio snapshots skipped for ${bundle.snapshotDate}: ${message}`
          )
        }
        const retention = await purgeExpiredDailySnapshots({
          now,
          token,
          listImpl,
          delImpl,
          logger,
        })
        const manifest = buildSnapshotManifest({
          snapshotDate: bundle.snapshotDate,
          now,
          backupState: bundle.backupState,
          files: writtenArtifacts,
          retention: {
            hotDays: resolveDailySnapshotHotRetentionDays(),
            coldDays: resolveDailySnapshotColdRetentionDays(),
            purgeAfterDays: retention.keepDays ?? resolveDailySnapshotColdRetentionDays(),
            mode: 'manual-purge-script',
            deletedOnThisRun: retention.deletedCount,
            failedOnThisRun: retention.failedCount || 0,
            failedPathnames: retention.failedPathnames || [],
          },
          portfolioSnapshotResult,
          benchmarkLane,
        })

        const portfolioSnapshotFailures =
          Number(manifest.canonicalPortfolioSnapshots?.failed) || 0
        const outcome = evaluateDailySnapshotRun({
          snapshotDate: bundle.snapshotDate,
          artifactFailures: manifest.artifactFailures || [],
          retentionFailures: retention.retentionFailures || [],
          portfolioSnapshotFailureCount: portfolioSnapshotFailures,
          benchmarkLane,
        })

        let manifestKey = null
        let manifestUrl = null
        let manifestChecksum = null
        if (outcome.ok) {
          const manifestText = JSON.stringify(manifest, null, 2)
          manifestKey = getDailySnapshotManifestKey(bundle.snapshotDate)
          const manifestResult = await putImpl(manifestKey, manifestText, {
            token,
            addRandomSuffix: false,
            allowOverwrite: true,
            access: 'private',
            contentType: 'application/json',
          })
          manifestUrl = manifestResult?.url || null
          manifestChecksum = sha256Text(manifestText)

          const markerText = `${new Date(now).toISOString()}\n`
          await putImpl(getDailySnapshotDatedMarkerKey(bundle.snapshotDate), markerText, {
            token,
            addRandomSuffix: false,
            allowOverwrite: true,
            access: 'private',
            contentType: 'text/plain; charset=utf-8',
          })
        }

        return {
          bundle,
          writtenArtifacts,
          benchmarkLane,
          outcome,
          portfolioSnapshotFailures,
          manifest: {
            ...manifest,
            manifestKey,
            manifestUrl,
            manifestChecksum,
          },
          retention,
        }
      },
      { attempts: SNAPSHOT_RETRY_LIMIT, logger }
    )

    const artifactFailures = writtenRecords.manifest.artifactFailures || []
    const retentionFailures = writtenRecords.retention.retentionFailures || []
    const portfolioSnapshotFailures = writtenRecords.portfolioSnapshotFailures
    const outcome = writtenRecords.outcome
    const runStatus = outcome.status

    await appendBlobJsonLine(
      getDailySnapshotLogKey(now),
      {
        ts: new Date(now).toISOString(),
        snapshotDate: writtenRecords.bundle.snapshotDate,
        status: runStatus,
        ...(outcome.ok ? {} : { reason: outcome.reason, reasons: outcome.reasons }),
        attempts: attemptState.count,
        fileCount: writtenRecords.manifest.counts.totalFiles,
        artifactFailureCount: artifactFailures.length,
        artifactFailures,
        manifestKey: writtenRecords.manifest.manifestKey,
        manifestChecksum: writtenRecords.manifest.manifestChecksum,
        retentionDeletedCount: writtenRecords.retention.deletedCount,
        retentionFailedCount: retentionFailures.length,
        retentionFailures,
        portfolios: writtenRecords.bundle.backupState.portfolioIds,
        benchmarkLane: writtenRecords.benchmarkLane,
      },
      { token, getImpl, putImpl }
    )

    if (outcome.ok) {
      await markCronSuccess(SNAPSHOT_JOB, {
        token,
        now,
        expectedCadence: 'daily',
        maxDayGap: 1,
        access: 'private',
        getImpl,
        listImpl,
        putImpl,
        logger,
      })
    } else {
      const failureError = Object.assign(
        new Error(`daily-snapshot incomplete (${outcome.reasons.join(', ')})`),
        { reason: outcome.reason }
      )
      await markCronFailure(SNAPSHOT_JOB, {
        token,
        now,
        expectedCadence: 'daily',
        maxDayGap: 1,
        access: 'private',
        getImpl,
        listImpl,
        putImpl,
        logger,
        error: failureError,
      })
    }

    logger.info?.(
      outcome.ok
        ? `[snapshot-worker] completed ${writtenRecords.bundle.snapshotDate} (${writtenRecords.manifest.counts.totalFiles} files)`
        : `[snapshot-worker] failed ${writtenRecords.bundle.snapshotDate} (${outcome.reasons.join(', ')}; ${writtenRecords.manifest.counts.totalFiles} files, ${artifactFailures.length} artifact failed, ${retentionFailures.length} retention failed, ${portfolioSnapshotFailures} portfolio failed)`
    )

    return {
      ok: outcome.ok,
      status: runStatus,
      ...(outcome.ok ? {} : { reason: outcome.reason, reasons: outcome.reasons }),
      portfolioSnapshotFailureCount: portfolioSnapshotFailures,
      portfolioSnapshotError: writtenRecords.manifest.portfolioSnapshotError || null,
      snapshotDate: writtenRecords.bundle.snapshotDate,
      attempts: attemptState.count,
      manifestKey: writtenRecords.manifest.manifestKey,
      manifestUrl: writtenRecords.manifest.manifestUrl,
      fileCount: writtenRecords.manifest.counts.totalFiles,
      artifactFailureCount: artifactFailures.length,
      artifactFailures,
      retentionDeletedCount: writtenRecords.retention.deletedCount,
      retentionFailedCount: retentionFailures.length,
      retentionFailures,
      benchmarkLane: writtenRecords.benchmarkLane,
    }
  } catch (error) {
    try {
      await markCronFailure(SNAPSHOT_JOB, {
        token,
        now,
        expectedCadence: 'daily',
        maxDayGap: 1,
        access: 'private',
        getImpl,
        listImpl,
        putImpl,
        logger,
        error,
      })
    } catch (markError) {
      logger.error?.(`[snapshot-worker] markCronFailure failed: ${markError?.message || markError}`)
    }

    try {
      await appendJsonLine(
        buildAlertPath(repoRoot),
        buildAlertPayload({
          error,
          now,
          snapshotDate: attemptState.snapshotDate,
          attempts: attemptState.count || SNAPSHOT_RETRY_LIMIT,
        })
      )
    } catch (alertError) {
      logger.error?.(`[snapshot-worker] appendAlert failed: ${alertError?.message || alertError}`)
    }

    throw error
  }
}

function parseCliArgs(argv = []) {
  const parsed = {}

  for (const arg of argv) {
    if (arg.startsWith('--date=')) parsed.date = arg.slice('--date='.length).trim()
    if (arg === '--retention-dry-run') parsed.retentionDryRun = true
  }

  return parsed
}

function resolveCliDate(value) {
  const normalized = String(value || '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) return new Date()
  return new Date(`${normalized}T03:00:00+08:00`)
}

async function main() {
  const repoRoot = resolveRepoRoot()
  loadLocalEnvIfPresent({ cwd: repoRoot })
  const args = parseCliArgs(process.argv.slice(2))

  try {
    if (args.retentionDryRun) {
      const result = await purgeExpiredDailySnapshots({
        now: resolveCliDate(args.date),
        repoRoot,
        dryRun: true,
      })
      console.log(JSON.stringify(result, null, 2))
      return
    }

    const result = await runSnapshotWorker({
      now: resolveCliDate(args.date),
      repoRoot,
      logger: console,
    })
    console.log(JSON.stringify(result, null, 2))
    if (result?.benchmarkLane?.status === 'not_current_date') {
      console.log(
        `[snapshot-worker] benchmark lane NOT filled for ${result.benchmarkLane.storageDate}: 跨日補 lane 不在本工具範圍 — a successful run here does not mean the lane was written.`
      )
    }
  } catch (error) {
    console.error('[snapshot-worker] fatal error:', error)
    process.exitCode = 1
  }
}

if (isMainModule(import.meta.url)) {
  main()
}
