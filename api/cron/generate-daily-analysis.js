// @ts-check
import os from 'node:os'
import { readTargetEligibility } from '../../src/lib/targetEligibility.js'
import { buildInternalAuthHeaders } from '../_lib/auth-middleware.js'
import { getPrivateBlobToken } from '../_lib/blob-tokens.js'
import { isLockStale } from '../_lib/cron-lock.js'
import { withUpstreamTimeout } from '../_lib/upstream-timeout.js'
import { PORTFOLIO_STATE_FIELD_SPECS } from '../_lib/daily-snapshot.js'
import { readLastSuccess, writeLastSuccess } from '../_lib/last-success-store.js'
import { loadLocalEnvIfPresent } from '../_lib/local-env.js'
import { getPortfolioPolicy, signAuthClaim } from '../_lib/portfolio-policy.js'
import { resolveInternalApiOrigin } from '../_lib/signed-url.js'
import {
  adoptUnindexedAnalysisHistoryReport,
  readRecentAnalysisHistory,
  saveAnalysisHistoryReport,
} from '../_lib/analysis-history.js'
import {
  listSnapshotPortfolioStateObjects,
  readSnapshotPortfolioStateObject,
} from '../_lib/snapshot-portfolio-state-store.js'
import {
  assertNeverSnapshotWalkbackStatus,
  readLatestAvailableSnapshot,
} from '../_lib/snapshot-walkback.js'
import { createRemoteCorruptError } from '../_lib/store-read-errors.js'
import { createEnvStoragePolicyResolver, DEFAULT_PRIMARY_STORE } from '../_lib/singleton-store.js'
import { readTargetPriceSnapshot } from '../_lib/target-prices-store.js'
import { blobGet, blobList } from '../_lib/vercel-blob-store.js'
import {
  fetchDailyConfirmationDossier,
  fetchMonthlyAvailabilityDossier,
} from './confirm-daily-report.js'
import { loadActivePortfolioIds } from './snapshot-portfolios.js'

import { MAX_AUTO_RETRY_COUNT, clampRetryCount } from '../../src/lib/analysisRetry.js'
import { inferAnalysisStatus } from '../../src/lib/analysisStatus.js'
import { ANALYZE_REQUEST_TIMEOUT_MS } from '../../src/lib/analyzeRequest.js'
import {
  selectAnalysisFramework,
  formatFrameworkSections,
  formatReliabilityContext,
} from '../../src/lib/analysisFramework.js'
import {
  createEmptyBrainAudit,
  findHistoricalAnalogs,
  formatBrainChecklistsForPrompt,
  formatBrainRulesForValidationPrompt,
  normalizeStrategyBrain,
} from '../../src/lib/brainRuntime.js'
import { markCronOutcome } from '../../src/lib/cronLastSuccess.js'
import {
  buildCrossPortfolioEventMatrix,
  formatCrossPortfolioEventsForPrompt,
} from '../../src/lib/crossPortfolioEvents.js'
import {
  auditAccuracyDebriefCompliance,
  buildAccuracyDebriefContext,
  buildAnalysisDossiers,
  buildBlindPredictionBlock,
  buildConcentrationRiskContext,
  buildDailyAnalysisRequest,
  buildDailyChanges,
  buildDailyEventCollections,
  buildDailyFinancialEvidenceMap,
  buildDailyReport,
  buildDisabledStockSignalMeta,
  buildMarketContextFromIndexData,
  buildPreviousPredictionReviewBlock,
  buildStockBreakdownRowsFromChanges,
  buildTaiwanMarketSignals,
  calculatePredictionScores,
  extractDailyEventAssessments,
  extractDailyStockSignals,
  extractTomorrowActionCard,
  formatHistoricalAnalogsForPrompt,
  formatLeaderDimensionsForPrompt,
  formatRiskStatusForPrompt,
  formatStockSignalTargets,
  formatTaiwanMarketSignals,
  getStockSignalsSource,
  isStockSignalsContractEnabled,
  mergeStockSignalsIntoChanges,
  stripDailyAnalysisEmbeddedBlocks,
} from '../../src/lib/dailyAnalysisRuntime.js'
import { summarizeTodayPnlCoverage } from '../../src/lib/dailyPnlAggregate.js'
import { isDatasetApplicableNow } from '../../src/lib/dataAdapters/finmindDatasetRegistry.js'
import { mapFinMindToFundamentals } from '../../src/lib/dataAdapters/finmindFundamentalsMapper.js'
import { fetchMonthlyRevenueMultiSource as fetchMonthlyRevenueMultiSourceDefault } from '../../src/lib/dataAdapters/sourceAdapter.js'
import { buildDailyHoldingDossierContext } from '../../src/lib/dossierUtils.js'
import { loadSharedResearchPacket, selectSharedResearchRecords } from '../_lib/shared-research.js'
import { loadFixedMarketNoteData } from '../_lib/fixed-market-note-data.js'
import { compareDailyReportsByCanonicalPriority } from '../../src/lib/dailyReportContract.js'
import {
  FIXED_DAILY_REPORT_FORMAT,
  buildFixedClosingReport,
  compareFixedClosingReports,
  evaluateFixedClosingCoverage,
  isFixedFormatDailyReport,
} from '../../src/lib/fixedClosingReport.js'
import { formatTaipeiClockHHMM, formatTaipeiDate, getTaipeiClock } from '../../src/lib/datetime.js'
import { buildOfficialCloseQuotes } from '../../src/lib/officialCloseOverlay.js'
import { filterOutBuiltInSeedEvents, isClosedEvent } from '../../src/lib/eventUtils.js'
import {
  FINMIND_DAILY_CONFIRMATION_DATASET_KEYS,
  FINMIND_MONTHLY_AVAILABILITY_DATASET_KEYS,
  FINMIND_PROMPT_DATASET_KEYS,
  resolveFinMindDailyConfirmationMarketDate,
  summarizeFinMindDailyConfirmation,
} from '../../src/lib/finmindPromptRuntime.js'
import {
  getHoldingReturnPct,
  getHoldingUnrealizedPnl,
  normalizeHoldings,
  resolveHoldingPrice,
} from '../../src/lib/holdings.js'
import { isSkippedTargetPriceInstrumentType } from '../../src/lib/instrumentTypes.js'
import { buildKnowledgeDataAvailability } from '../../src/lib/knowledgeAvailability.js'
import {
  collectInjectedKnowledgeIdsFromDossiers,
  collectInjectedKnowledgeItemsFromDossiers,
} from '../../src/lib/knowledgeBase.js'
import {
  extractBestPrice,
  extractYesterday,
  getCachedQuotesForCodes,
} from '../../src/lib/market.js'
import { isMarketHoliday } from '../../src/lib/twse-holidays.js'
import {
  buildTwseBatchQueries,
  extractQuotesFromTwsePayload,
} from '../../src/lib/marketSyncRuntime.js'
import { formatPersonaContext } from '../../src/lib/personaEngine.js'
import { formatPortfolioNotesContext, pfKey } from '../../src/lib/portfolioUtils.js'
import { projectStoredPortfolioTargetDates } from '../../src/lib/portfolioReadings.js'
import {
  buildBudgetedBrainContext,
  buildBudgetedCoverageContext,
  buildBudgetedHoldingSummary,
  formatRecentLessons,
} from '../../src/lib/promptBudget.js'
import { normalizeDailyReportEntry } from '../../src/lib/reportUtils.js'
import {
  buildBatchTargetContextLines,
  chunkStockSignalTargets,
} from '../../src/lib/stockSignalsBatch.js'
import {
  STOCK_SIGNAL_SEMANTIC_FAILURE_DETAIL,
  STOCK_SIGNAL_SEMANTIC_FAILURE_REASON,
  requestStockSignalsBatchWithSplitFallback,
} from '../../src/lib/stockSignalBatchRunner.js'
import {
  buildStockSignalConvictionGateFields,
  stripStockSignalConvictionGateMeta,
} from '../../src/lib/stockSignalGate.js'

const CRON_JOB = 'generate-daily-analysis'
const OWNER_PORTFOLIO_ID = 'me'
const SNAPSHOT_LOCAL_STORAGE_PREFIX = 'snapshot/localStorage-checkpoint/'
const SNAPSHOT_PORTFOLIO_STATE_PREFIX = 'snapshot/portfolio-state/'
const SNAPSHOT_PORTFOLIO_STATE_MAX_WALKBACK_DAYS = 16
const SNAPSHOT_DRIVEN_FRESHNESS_STATUS = 'latest_complete_snapshot'
const STOCK_SIGNALS_PRIMARY_BATCH_SIZE = 5
const REVERSAL_CONTEXT_MAX_ENTRIES = 8
const CONCURRENT_RUN_WINDOW_MS = 10 * 60 * 1000
const SNAPSHOT_MAX_AGE_MS = 24 * 60 * 60 * 1000
const DAILY_FINMIND_HYDRATION_TIMEOUT_MS = 10_000
const DAILY_FINMIND_HYDRATION_CONCURRENCY = 5
const HYDRATION_TIMEOUT_CODE = 'HYDRATION_TIMEOUT'
const SNAPSHOT_PORTFOLIO_STATE_FILE_TO_SUFFIX = Object.freeze(
  Object.fromEntries(PORTFOLIO_STATE_FIELD_SPECS.map((spec) => [spec.fileName, spec.suffix]))
)
const SNAPSHOT_PORTFOLIO_STATE_REQUIRED_FILES = Object.freeze(
  PORTFOLIO_STATE_FIELD_SPECS.map((spec) => spec.fileName)
)
const resolveSnapshotPortfolioStateStoragePolicy = createEnvStoragePolicyResolver({
  envPrefix: 'SNAPSHOT_PORTFOLIO_STATE',
  fallback: DEFAULT_PRIMARY_STORE,
  loggerPrefix: 'snapshot-portfolio-state-store',
})

function getBlobToken() {
  return getPrivateBlobToken()
}

function getCronSecret() {
  return String(process.env.CRON_SECRET || '').trim()
}

function dedupeStrings(values = []) {
  return Array.from(
    new Set(
      (Array.isArray(values) ? values : [])
        .map((value) => String(value || '').trim())
        .filter(Boolean)
    )
  )
}

function normalizeReportDateKey(value = '') {
  return String(value || '')
    .trim()
    .replace(/-/g, '/')
    .slice(0, 10)
}

function normalizeMarketDate(value = '') {
  const normalized = String(value || '')
    .trim()
    .replace(/\//g, '-')
    .slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(normalized) ? normalized : ''
}

function createHydrationTimeoutError() {
  const error = new Error('hydration timeout')
  error.code = HYDRATION_TIMEOUT_CODE
  return error
}

function createPromiseLimit(limit = DAILY_FINMIND_HYDRATION_CONCURRENCY) {
  const concurrency = Math.max(1, Math.floor(Number(limit) || DAILY_FINMIND_HYDRATION_CONCURRENCY))
  let active = 0
  const queue = []
  const runNext = () => {
    if (active >= concurrency || queue.length === 0) return
    const next = queue.shift()
    active += 1
    Promise.resolve()
      .then(next.fn)
      .then(next.resolve, next.reject)
      .finally(() => {
        active -= 1
        runNext()
      })
  }
  return (fn) =>
    new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject })
      runNext()
    })
}

async function runWithHydrationTimeout(fn, timeoutMs = DAILY_FINMIND_HYDRATION_TIMEOUT_MS) {
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const timeout = Math.max(0, Number(timeoutMs) || 0)
  if (timeout <= 0) return fn()

  const controller = new AbortController()
  let timeoutId = null
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      const error = createHydrationTimeoutError()
      reject(error)
      controller.abort(error)
    }, timeout)
  })

  try {
    return await Promise.race([fn(controller.signal), timeoutPromise])
  } finally {
    if (timeoutId) clearTimeout(timeoutId)
  }
}

function toSlashDate(value = new Date()) {
  return formatTaipeiDate(value).replace(/-/g, '/')
}

function getBlobUploadedAtMs(blob = {}) {
  const uploadedAt = blob?.uploadedAt || blob?.uploaded_at || blob?.createdAt || ''
  const parsed = Date.parse(String(uploadedAt || ''))
  if (Number.isFinite(parsed)) return parsed
  const match = String(blob?.pathname || '').match(/(\d{4}-\d{2}-\d{2})/)
  return match ? Date.parse(`${match[1]}T00:00:00.000Z`) : 0
}

function readBlobText(blobResult) {
  if (!blobResult?.stream) return ''
  return new Response(blobResult.stream).text()
}

async function readBlobJson(pathname, { token, getImpl = blobGet } = {}) {
  if (!token || !pathname) return null
  const result = await getImpl(pathname, { token, access: 'private', useCache: false })
  const text = await readBlobText(result)
  return text ? JSON.parse(text) : null
}

function resolveSnapshotPortfolioStatePrimary(options = {}) {
  return resolveSnapshotPortfolioStateStoragePolicy(
    { keyspace: 'snapshot.portfolio_state' },
    options
  ).primary
}

function parseSnapshotPortfolioStateKey(value = '') {
  const normalized = String(value || '').trim()
  const match = normalized.match(
    /^snapshot\/portfolio-state\/(\d{4}-\d{2}-\d{2})\/([^/]+)\/([^/]+\.json)$/
  )
  if (!match) return null
  return {
    date: match[1],
    portfolioId: match[2],
    fileName: match[3],
  }
}

function groupSnapshotPortfolioStateItemsByDate(items = []) {
  const byDate = new Map()
  for (const item of Array.isArray(items) ? items : []) {
    const key = String(item?.key || item?.pathname || '').trim()
    const parsed = parseSnapshotPortfolioStateKey(key)
    if (!parsed) continue
    const current = byDate.get(parsed.date) || []
    current.push({ ...item, key, pathname: key, parsed })
    byDate.set(parsed.date, current)
  }
  return byDate
}

function hasCompleteOwnerPortfolioState(items = []) {
  const ownerFiles = new Set(
    (Array.isArray(items) ? items : [])
      .filter((item) => item?.parsed?.portfolioId === OWNER_PORTFOLIO_ID)
      .map((item) => item?.parsed?.fileName)
      .filter(Boolean)
  )
  return SNAPSHOT_PORTFOLIO_STATE_REQUIRED_FILES.every((fileName) => ownerFiles.has(fileName))
}

function sortPortfolioIds(ids = []) {
  return Array.from(new Set(ids.map((id) => String(id || '').trim()).filter(Boolean))).sort(
    (left, right) => {
      if (left === OWNER_PORTFOLIO_ID) return -1
      if (right === OWNER_PORTFOLIO_ID) return 1
      return left.localeCompare(right)
    }
  )
}

function getLatestUploadedAt(items = []) {
  return (
    (Array.isArray(items) ? items : [])
      .map((item) => String(item?.uploadedAt || item?.uploaded_at || item?.createdAt || '').trim())
      .filter(Boolean)
      .sort((left, right) => parseTimestampMs(right) - parseTimestampMs(left))[0] || null
  )
}

async function listAllSnapshotPortfolioStateItems({
  token,
  listImpl,
  localDataDir,
  storagePolicyOverride,
  logger = console,
  listSnapshotPortfolioStateObjectsImpl = listSnapshotPortfolioStateObjects,
} = {}) {
  const items = []
  let cursor = null
  do {
    const page = await listSnapshotPortfolioStateObjectsImpl(
      {
        prefix: '',
        cursor,
        limit: 1000,
      },
      {
        token,
        listImpl,
        localDataDir,
        storagePolicyOverride,
        logger,
      }
    )
    items.push(...(Array.isArray(page?.items) ? page.items : []))
    cursor = page?.hasMore ? page.nextCursor || null : null
  } while (cursor)
  return items
}

async function buildLocalStorageSnapshotFromPortfolioStateItems(
  snapshotDate,
  items = [],
  {
    token,
    getImpl,
    localDataDir,
    storagePolicyOverride,
    logger = console,
    readSnapshotPortfolioStateObjectImpl = readSnapshotPortfolioStateObject,
  } = {}
) {
  const storage = {
    'pf-active-portfolio-v1': OWNER_PORTFOLIO_ID,
    'pf-view-mode-v1': 'portfolio',
    'pf-schema-version': 3,
  }
  const portfolioIds = new Set([OWNER_PORTFOLIO_ID])

  for (const item of Array.isArray(items) ? items : []) {
    const parsed = item?.parsed || parseSnapshotPortfolioStateKey(item?.key || item?.pathname)
    const suffix = SNAPSHOT_PORTFOLIO_STATE_FILE_TO_SUFFIX[parsed?.fileName]
    if (!parsed || !suffix) continue
    const payload = await readSnapshotPortfolioStateObjectImpl(item.key || item.pathname, {
      token,
      getImpl,
      localDataDir,
      storagePolicyOverride,
      logger,
    })
    portfolioIds.add(parsed.portfolioId)
    storage[pfKey(parsed.portfolioId, suffix)] = payload
  }

  storage['pf-portfolios-v1'] = sortPortfolioIds(Array.from(portfolioIds)).map((id) => ({
    id,
    name: id === OWNER_PORTFOLIO_ID ? '我' : id,
  }))

  const uploadedAt = getLatestUploadedAt(items)
  return {
    pathname: `${SNAPSHOT_PORTFOLIO_STATE_PREFIX}${snapshotDate}/`,
    uploadedAt,
    snapshotUploadedAt: uploadedAt,
    snapshotDate,
    resolvedDate: snapshotDate,
    source: 'local-portfolio-state',
    freshnessStatus: SNAPSHOT_DRIVEN_FRESHNESS_STATUS,
    payload: {
      source: 'local-portfolio-state',
      snapshotDate,
      storage,
    },
    storage,
  }
}

async function loadLatestPortfolioStateSnapshot({
  token,
  listImpl,
  getImpl,
  localDataDir,
  storagePolicyOverride,
  now = new Date(),
  logger = console,
  maxBack = SNAPSHOT_PORTFOLIO_STATE_MAX_WALKBACK_DAYS,
  listSnapshotPortfolioStateObjectsImpl = listSnapshotPortfolioStateObjects,
  readSnapshotPortfolioStateObjectImpl = readSnapshotPortfolioStateObject,
} = {}) {
  const items = await listAllSnapshotPortfolioStateItems({
    token,
    listImpl,
    localDataDir,
    storagePolicyOverride,
    logger,
    listSnapshotPortfolioStateObjectsImpl,
  })
  const byDate = groupSnapshotPortfolioStateItemsByDate(items)
  const endDate = formatTaipeiDate(now)
  const result = await readLatestAvailableSnapshot(
    async (date) => {
      const dateItems = byDate.get(date) || []
      if (!hasCompleteOwnerPortfolioState(dateItems)) return null
      return buildLocalStorageSnapshotFromPortfolioStateItems(date, dateItems, {
        token,
        getImpl,
        localDataDir,
        storagePolicyOverride,
        logger,
        readSnapshotPortfolioStateObjectImpl,
      })
    },
    endDate,
    { maxBack }
  )

  switch (result.status) {
    case 'resolved':
    case 'walkback-resolved':
      if (!result.snapshot || !result.resolvedDate) {
        throw new Error('[generate-daily-analysis] resolved walkback result violated its invariant')
      }
      return {
        ...result.snapshot,
        resolvedDate: result.resolvedDate,
        isFallback: result.isFallback,
        scannedDates: result.scannedDates,
      }
    case 'window-exhausted':
      return null
    case 'read-error':
    case 'invalid-snapshot': {
      logger.error?.('[generate-daily-analysis] portfolio-state walkback failed:', {
        status: result.status,
        failedDate: result.failedDate,
        scannedDates: result.scannedDates,
        errorCode: result.errorCode,
        cause: result.cause,
      })
      if (result.cause instanceof Error) throw result.cause
      throw new Error(String(result.cause || 'portfolio-state snapshot read failed'))
    }
    case 'invalid-request':
      logger.error?.('[generate-daily-analysis] invalid portfolio-state walkback request:', {
        requestedDate: result.requestedDate,
      })
      throw new Error('[generate-daily-analysis] invalid portfolio-state walkback request')
    default:
      logger.error?.(
        '[generate-daily-analysis] unexpected portfolio-state walkback status:',
        result.status
      )
      assertNeverSnapshotWalkbackStatus(result.status, 'generate-daily-analysis')
  }
}

export async function loadLatestLocalStorageSnapshot({
  token = getBlobToken(),
  listImpl = blobList,
  getImpl = blobGet,
  now = new Date(),
  localDataDir,
  storagePolicyOverride,
  logger = console,
  listSnapshotPortfolioStateObjectsImpl = listSnapshotPortfolioStateObjects,
  readSnapshotPortfolioStateObjectImpl = readSnapshotPortfolioStateObject,
} = {}) {
  try {
    const snapshotPrimary = resolveSnapshotPortfolioStatePrimary({ storagePolicyOverride })
    if (snapshotPrimary === 'local') {
      return loadLatestPortfolioStateSnapshot({
        token,
        listImpl,
        getImpl,
        now,
        localDataDir,
        storagePolicyOverride,
        logger,
        listSnapshotPortfolioStateObjectsImpl,
        readSnapshotPortfolioStateObjectImpl,
      })
    }

    if (!token) return null
    const blobs = []
    let cursor = null
    do {
      const page = await listImpl({
        prefix: SNAPSHOT_LOCAL_STORAGE_PREFIX,
        token,
        limit: 1000,
        ...(cursor ? { cursor } : {}),
      })
      blobs.push(...(Array.isArray(page?.blobs) ? page.blobs : []))
      cursor = page?.cursor || null
    } while (cursor)
    const blob = blobs
      .filter((item) => item?.pathname)
      .sort(
        (left, right) =>
          getBlobUploadedAtMs(right) - getBlobUploadedAtMs(left) ||
          String(right.pathname).localeCompare(String(left.pathname))
      )[0]
    if (!blob?.pathname) return null
    const payload = await readBlobJson(blob.pathname, { token, getImpl })
    const storage =
      payload?.storage && typeof payload.storage === 'object' && !Array.isArray(payload.storage)
        ? payload.storage
        : null
    return storage
      ? {
          pathname: blob.pathname,
          uploadedAt: blob.uploadedAt || blob.uploaded_at || blob.createdAt || null,
          payload,
          storage,
        }
      : null
  } catch (error) {
    logger.warn?.('[generate-daily-analysis] latest localStorage snapshot unavailable:', error)
    return null
  }
}

function readPortfolioField(storage = {}, portfolioId = OWNER_PORTFOLIO_ID, suffix = '') {
  if (!storage || typeof storage !== 'object') return undefined
  return projectStoredPortfolioTargetDates(suffix, storage[pfKey(portfolioId, suffix)])
}

function normalizePortfoliosFromStorage(storage = {}, fallbackIds = []) {
  const declared = Array.isArray(storage?.['pf-portfolios-v1']) ? storage['pf-portfolios-v1'] : []
  const byId = new Map()
  for (const item of declared) {
    const id = String(item?.id || '').trim()
    if (!id) continue
    byId.set(id, {
      id,
      name: String(item?.name || item?.displayName || id).trim() || id,
      holdings: [],
      newsEvents: [],
    })
  }
  for (const id of dedupeStrings([OWNER_PORTFOLIO_ID, ...fallbackIds])) {
    if (!byId.has(id)) {
      byId.set(id, {
        id,
        name: id === OWNER_PORTFOLIO_ID ? '我' : id,
        holdings: [],
        newsEvents: [],
      })
    }
  }
  return Array.from(byId.values())
}

function createDossierByCode({
  holdings = [],
  holdingDossiers = [],
  targets = {},
  fundamentals = {},
} = {}) {
  const byCode = new Map()
  const stored = Array.isArray(holdingDossiers) ? holdingDossiers : []
  for (const dossier of stored) {
    const code = String(dossier?.code || '').trim()
    if (code) byCode.set(code, dossier)
  }

  for (const holding of Array.isArray(holdings) ? holdings : []) {
    const code = String(holding?.code || '').trim()
    if (!code) continue
    const existing = byCode.get(code) || {}
    const targetRows = Array.isArray(targets?.[code])
      ? targets[code]
      : targets?.[code]
        ? [targets[code]]
        : existing.targets || []
    byCode.set(code, {
      code,
      name: String(existing.name || holding.name || code).trim() || code,
      type: existing.type || holding.type || '股票',
      stockMeta: existing.stockMeta ||
        existing.meta || { code, name: holding.name, strategy: holding.type },
      meta: existing.meta ||
        existing.stockMeta || { code, name: holding.name, strategy: holding.type },
      thesis: existing.thesis || null,
      targets: targetRows,
      fundamentals: existing.fundamentals || fundamentals?.[code] || {},
      events: existing.events || [],
      brainContext: existing.brainContext || {},
      finmind: existing.finmind || {},
      freshness: existing.freshness || {},
      position: {
        ...(existing.position || {}),
        code,
        name: holding.name || existing.name || code,
        type: holding.type || existing.type || '股票',
        qty: holding.qty,
        cost: holding.cost,
        price: resolveHoldingPrice(holding),
        // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
        value: Number(holding.value) || 0,
        pnl: getHoldingUnrealizedPnl(holding),
        pct: getHoldingReturnPct(holding),
      },
    })
  }
  return byCode
}

export function isCompanyStockHolding(holding = {}) {
  return !isSkippedTargetPriceInstrumentType(holding)
}

function normalizeTargetPriceSnapshot(snapshot = null) {
  const targets =
    snapshot?.targets && typeof snapshot.targets === 'object' ? snapshot.targets : null
  if (!targets) return null

  const reports = Array.isArray(targets.reports) ? targets.reports : []
  const aggregate =
    targets.aggregate && typeof targets.aggregate === 'object' && !Array.isArray(targets.aggregate)
      ? targets.aggregate
      : null
  if (reports.length === 0 && !aggregate) return null

  return {
    reports,
    aggregate,
    source: String(targets.source || snapshot?.source || '').trim() || 'target-prices',
    updatedAt:
      String(targets.updatedAt || snapshot?.collectedAt || snapshot?.fetchedAt || '').trim() ||
      null,
  }
}

export async function hydrateDailyDossierTargetPrices({
  dossierByCode = new Map(),
  holdings = [],
  readTargetSnapshot = readTargetPriceSnapshot,
  today = null,
  logger = console,
} = {}) {
  const startedAt = Date.now()
  const stockCodes = Array.from(
    new Set(
      (Array.isArray(holdings) ? holdings : [])
        .filter(isCompanyStockHolding)
        .map((holding) => String(holding?.code || '').trim())
        .filter(Boolean)
    )
  )
  const codes =
    stockCodes.length > 0
      ? stockCodes
      : Array.from(dossierByCode.keys())
          .map((code) => String(code || '').trim())
          .filter(Boolean)
  const stats = {
    durationMs: 0,
    ms: 0,
    requestedCodes: codes,
    ok: 0,
    missing: 0,
    failed: 0,
    byCode: {},
  }

  await Promise.all(
    codes.map(async (code) => {
      try {
        const snapshot = await readTargetSnapshot(code, { logger })
        const normalized = normalizeTargetPriceSnapshot(snapshot)
        if (!normalized) {
          stats.missing += 1
          stats.byCode[code] = { status: 'missing' }
          return
        }

        const existing = dossierByCode.get(code) || { code }
        const existingFreshness =
          existing.freshness && typeof existing.freshness === 'object' ? existing.freshness : {}
        dossierByCode.set(code, {
          ...existing,
          code: existing.code || code,
          targets: normalized.reports,
          targetAggregate: normalized.aggregate || existing.targetAggregate || null,
          targetSource: normalized.source,
          freshness: {
            ...existingFreshness,
            targets: readTargetEligibility(
              {
                ...existing,
                code,
                targets: normalized.reports,
                targetAggregate: normalized.aggregate || existing.targetAggregate,
              },
              { today }
            ).freshness,
          },
        })
        stats.ok += 1
        stats.byCode[code] = {
          status: 'ok',
          reports: normalized.reports.length,
          aggregate: Boolean(normalized.aggregate),
          updatedAt: normalized.updatedAt,
        }
      } catch (error) {
        stats.failed += 1
        stats.byCode[code] = {
          status: 'failed',
          error: String(error?.message || error || '').slice(0, 200),
        }
        logger.warn?.('[generate-daily-analysis] target-price hydration failed', {
          code,
          error: String(error?.message || error),
        })
      }
    })
  )

  stats.durationMs = Math.max(0, Date.now() - startedAt)
  stats.ms = stats.durationMs
  return stats
}

export async function hydrateDailyDossierFinMind({
  dossierByCode = new Map(),
  marketDate = '',
  now = new Date(),
  origin = 'http://127.0.0.1:3002',
  fetchImpl = fetch,
  fetchDossierData = fetchDailyConfirmationDossier,
  fetchMonthlyDossierData = fetchMonthlyAvailabilityDossier,
  hydrationTimeoutMs = DAILY_FINMIND_HYDRATION_TIMEOUT_MS,
  hydrationConcurrency = DAILY_FINMIND_HYDRATION_CONCURRENCY,
} = {}) {
  const startedAt = Date.now()
  const codes = Array.from(dossierByCode.keys())
    .map((code) => String(code || '').trim())
    .filter(Boolean)
  const stats = {
    durationMs: 0,
    ms: 0,
    requestedCodes: codes,
    missingCodes: [],
    timedOut: false,
    timedOutCount: 0,
    timedOutCodes: [],
    ok: 0,
    partial: 0,
    failed: 0,
    datasets: Object.fromEntries(
      FINMIND_DAILY_CONFIRMATION_DATASET_KEYS.map((key) => [
        key,
        { ok: 0, failed: 0, errorCount: 0, rowCount: 0 },
      ])
    ),
    monthlyAvailability: {
      timedOut: false,
      timedOutCount: 0,
      timedOutCodes: [],
      ...Object.fromEntries(
        FINMIND_MONTHLY_AVAILABILITY_DATASET_KEYS.map((key) => [
          key,
          createMonthlyAvailabilityStatsBucket(key),
        ])
      ),
    },
    fundamentalHydration: {
      byMetric: {},
      byCode: {},
    },
  }
  stats.perDataset = stats.datasets

  if (codes.length === 0) {
    stats.durationMs = Math.max(0, Date.now() - startedAt)
    stats.ms = stats.durationMs
    return stats
  }

  const limit = createPromiseLimit(hydrationConcurrency)
  const settledResults = await Promise.all(
    codes.map((code) =>
      limit(async () => {
        const dailyPromise = runWithHydrationTimeout(
          (signal) =>
            fetchDossierData(code, {
              origin,
              fetchImpl,
              marketDate,
              report: null,
              signal,
            }),
          hydrationTimeoutMs
        )
        const monthlyPromise =
          typeof fetchMonthlyDossierData === 'function'
            ? runWithHydrationTimeout(
                (signal) =>
                  fetchMonthlyDossierData(code, {
                    origin,
                    fetchImpl,
                    marketDate,
                    report: null,
                    signal,
                  }),
                hydrationTimeoutMs
              )
            : Promise.resolve(null)
        const [daily, monthly] = await Promise.allSettled([dailyPromise, monthlyPromise])
        return { code, daily, monthly }
      })
    )
  )

  for (let index = 0; index < settledResults.length; index += 1) {
    const settled = settledResults[index]
    const code = settled?.code || codes[index] || ''
    const daily = settled?.daily || {
      status: 'rejected',
      reason: new Error('missing daily result'),
    }
    const monthly = settled?.monthly || { status: 'fulfilled', value: null }
    let dailyFinmind = {}
    let monthlyFinmind = {}

    if (monthly.status === 'fulfilled') {
      monthlyFinmind = monthly.value?.finmind || {}
      recordMonthlyAvailabilityStats(stats.monthlyAvailability, monthlyFinmind, code)
    } else {
      recordMonthlyAvailabilityFailure(stats.monthlyAvailability, {
        code,
        error: monthly.reason,
      })
    }

    if (daily.status !== 'fulfilled') {
      stats.failed += 1
      if (code) stats.missingCodes.push(code)
      if (daily.reason?.code === HYDRATION_TIMEOUT_CODE) {
        stats.timedOut = true
        stats.timedOutCount += 1
        if (code) stats.timedOutCodes.push(code)
      }
      for (const key of FINMIND_DAILY_CONFIRMATION_DATASET_KEYS) {
        stats.datasets[key].failed += 1
        stats.datasets[key].errorCount += 1
      }
      if (code && Object.keys(monthlyFinmind).length > 0) {
        const existing = dossierByCode.get(code) || {}
        const mergedFinmind = mergeFinmindPreservingExisting(existing.finmind || {}, monthlyFinmind)
        const existingFundamentals =
          existing.fundamentals && typeof existing.fundamentals === 'object'
            ? existing.fundamentals
            : {}
        const promoted = buildQuarterlyFundamentalsPromotion({
          code,
          finmind: mergedFinmind,
          existing: existingFundamentals,
          now,
        })
        mergeFundamentalMetricTrace(stats.fundamentalHydration, code, promoted.byMetric)
        dossierByCode.set(code, {
          ...existing,
          finmind: mergedFinmind,
          fundamentals: promoted.fundamentals,
        })
      }
      continue
    }

    dailyFinmind = daily.value?.finmind || {}
    let succeededDatasets = 0
    let erroredDatasets = 0
    for (const key of FINMIND_DAILY_CONFIRMATION_DATASET_KEYS) {
      const rows = Array.isArray(dailyFinmind?.[key]) ? dailyFinmind[key] : []
      const errored = Boolean(dailyFinmind?.datasets?.[key]?.error)
      stats.datasets[key].rowCount += rows.length
      if (errored) {
        stats.datasets[key].failed += 1
        stats.datasets[key].errorCount += 1
        erroredDatasets += 1
      } else if (rows.length > 0) {
        stats.datasets[key].ok += 1
        succeededDatasets += 1
      }
    }

    if (succeededDatasets > 0 && erroredDatasets === 0) {
      stats.ok += 1
    } else if (succeededDatasets > 0 && erroredDatasets > 0) {
      stats.partial += 1
    } else {
      stats.failed += 1
      stats.missingCodes.push(code)
    }

    const existing = dossierByCode.get(code) || {}
    const mergedFinmind = mergeFinmindPreservingExisting(
      existing.finmind || {},
      mergeFetchedFinmindSlices(dailyFinmind, monthlyFinmind)
    )
    const existingFundamentals =
      existing.fundamentals && typeof existing.fundamentals === 'object'
        ? existing.fundamentals
        : {}
    const promoted = buildQuarterlyFundamentalsPromotion({
      code,
      finmind: mergedFinmind,
      existing: existingFundamentals,
      now,
    })
    mergeFundamentalMetricTrace(stats.fundamentalHydration, code, promoted.byMetric)
    dossierByCode.set(code, {
      ...existing,
      finmind: mergedFinmind,
      fundamentals: promoted.fundamentals,
    })
  }

  stats.durationMs = Math.max(0, Date.now() - startedAt)
  stats.ms = stats.durationMs
  return stats
}

function toRevenueNumber(value) {
  if (value == null || value === '' || value === '-' || value === '--') return null
  const number = Number(String(value).replace(/,/g, '').replace(/[%％]/g, '').trim())
  return Number.isFinite(number) ? number : null
}

function formatRevenuePeriod(year, month) {
  return `${Number(year)}-${String(Number(month)).padStart(2, '0')}`
}

function resolveLatestRevenuePeriod(marketDate = '') {
  const normalized = String(marketDate || '')
    .replace(/\//g, '-')
    .slice(0, 10)
  const date = /^\d{4}-\d{2}-\d{2}$/.test(normalized)
    ? new Date(`${normalized}T00:00:00Z`)
    : new Date()
  const revenueDate = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1))
  return {
    year: revenueDate.getUTCFullYear(),
    month: revenueDate.getUTCMonth() + 1,
    period: formatRevenuePeriod(revenueDate.getUTCFullYear(), revenueDate.getUTCMonth() + 1),
  }
}

function shiftRevenuePeriod(year, month, deltaMonths = 0) {
  const date = new Date(Date.UTC(Number(year), Number(month) - 1 + Number(deltaMonths), 1))
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    period: formatRevenuePeriod(date.getUTCFullYear(), date.getUTCMonth() + 1),
  }
}

function getRevenuePublishWindowLabel(year, month) {
  const publishMonth = Number(month) === 12 ? 1 : Number(month) + 1
  return `${publishMonth}/1-10`
}

function normalizeCanonicalRevenue(value = null) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const revenue = toRevenueNumber(value.value ?? value.revenue)
  const revenueYoY = toRevenueNumber(value.revenueYoY ?? value.yoy)
  const revenueMoM = toRevenueNumber(value.revenueMoM ?? value.mom)
  const period = String(
    value.period || value.revenuePeriod || value.revenueMonth || value.date || ''
  )
    .replace(/\//g, '-')
    .slice(0, 7)
  if (!period && revenue == null && revenueYoY == null && revenueMoM == null) return null
  return {
    value: revenue,
    revenue,
    revenueYoY,
    revenueMoM,
    period,
    source: String(value.source || 'mops').toLowerCase(),
    fetchedAt: String(value.fetchedAt || '').trim() || null,
    freshness: String(value.freshness || 'fresh').trim() || 'fresh',
  }
}

function normalizeFinmindRevenueRow(row = null) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  return normalizeCanonicalRevenue({
    value: row.revenue,
    revenue: row.revenue,
    revenueYoY: row.revenueYoY,
    revenueMoM: row.revenueMoM,
    period: row.revenuePeriod || row.date || row.revenueMonth,
    source: 'finmind',
    fetchedAt: row.announcedAt || row.date || null,
    freshness: 'fresh',
  })
}

function extractRevenueComparisonValue(value = null) {
  if (value == null) return null
  if (typeof value !== 'object') return toRevenueNumber(value)
  const nestedValue =
    value.value && typeof value.value === 'object' && !Array.isArray(value.value)
      ? value.value
      : null
  return toRevenueNumber(
    value.revenueYoY ??
      value.yoy ??
      nestedValue?.revenueYoY ??
      nestedValue?.yoy ??
      (typeof value.value === 'number' ? value.value : value.revenue)
  )
}

function extractRevenueAmount(value = null) {
  if (value == null) return null
  if (typeof value !== 'object') return toRevenueNumber(value)
  const nestedValue =
    value.value && typeof value.value === 'object' && !Array.isArray(value.value)
      ? value.value
      : null
  return toRevenueNumber(
    value.revenue ??
      nestedValue?.revenue ??
      (typeof value.value === 'number' ? value.value : nestedValue?.value)
  )
}

function normalizeDisagreement(value = null) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const abs = toRevenueNumber(value.abs)
  const rel = toRevenueNumber(value.rel)
  if (abs == null && rel == null) return null
  return {
    abs,
    rel,
    ...(String(value.primarySource || '').trim()
      ? { primarySource: String(value.primarySource).trim() }
      : {}),
  }
}

function normalizeShadowSourceForTrace(shadow = {}, metric = 'revenue', primary = {}) {
  const status = String(shadow.status || shadow.freshness || '').trim() || 'unknown'
  const value = Object.hasOwn(shadow, 'value') ? shadow.value : null
  const primaryValue =
    shadow.primaryValue ?? primary.value ?? extractRevenueComparisonValue(primary.rawValue)
  const shadowMetricValue =
    metric === 'revenue' ? extractRevenueComparisonValue(value) : toRevenueNumber(value)
  const normalizedPrimaryValue = toRevenueNumber(primaryValue)
  const computedDisagreement =
    shadowMetricValue != null && normalizedPrimaryValue != null
      ? {
          abs: Math.abs(shadowMetricValue - normalizedPrimaryValue),
          rel:
            normalizedPrimaryValue !== 0
              ? Math.abs(shadowMetricValue - normalizedPrimaryValue) /
                Math.abs(normalizedPrimaryValue)
              : null,
          primarySource: primary.source || null,
        }
      : null
  return {
    source: String(shadow.source || '').trim(),
    status,
    reason: String(shadow.reason || '').trim() || null,
    fetchedAt: String(shadow.fetchedAt || '').trim() || null,
    value,
    primaryValue: normalizedPrimaryValue,
    disagreement: normalizeDisagreement(shadow.disagreement) || computedDisagreement,
  }
}

function buildRevenueTraceEntry(result = {}, canonicalRevenue = null) {
  const source = String(result.source || canonicalRevenue?.source || 'mops').trim()
  const fetchedAt = String(result.fetchedAt || canonicalRevenue?.fetchedAt || '').trim() || null
  const period = String(
    result.period || canonicalRevenue?.period || result.value?.period || ''
  ).trim()
  const originalRequestedMonth =
    String(result.originalRequestedMonth || canonicalRevenue?.originalRequestedMonth || period)
      .replace(/\//g, '-')
      .slice(0, 7) || null
  const effectiveMonth =
    String(result.effectiveMonth || canonicalRevenue?.effectiveMonth || period)
      .replace(/\//g, '-')
      .slice(0, 7) || null
  const monthsBack = Number.isFinite(Number(result.monthsBack ?? canonicalRevenue?.monthsBack))
    ? Number(result.monthsBack ?? canonicalRevenue?.monthsBack)
    : 0
  const freshness = String(result.freshness || canonicalRevenue?.freshness || 'unpublished').trim()
  const fallbackRank = Number.isFinite(Number(result.fallbackRank))
    ? Number(result.fallbackRank)
    : -1
  const value = extractRevenueAmount(canonicalRevenue || result.value || result)
  const metricSource =
    canonicalRevenue && typeof canonicalRevenue === 'object'
      ? canonicalRevenue
      : result.value || result
  const metricNestedValue =
    metricSource?.value &&
    typeof metricSource.value === 'object' &&
    !Array.isArray(metricSource.value)
      ? metricSource.value
      : null
  const revenueYoY = toRevenueNumber(
    metricSource?.revenueYoY ?? metricSource?.yoy ?? metricNestedValue?.revenueYoY
  )
  const revenueMoM = toRevenueNumber(
    metricSource?.revenueMoM ?? metricSource?.mom ?? metricNestedValue?.revenueMoM
  )
  const primaryValue = extractRevenueComparisonValue(result.value || canonicalRevenue)
  const shadowSources = (Array.isArray(result.shadowSources) ? result.shadowSources : [])
    .map((shadow) =>
      normalizeShadowSourceForTrace(shadow, 'revenue', {
        value: primaryValue,
        rawValue: result.value || canonicalRevenue,
        source,
      })
    )
    .filter((entry) => entry.source)
  return {
    source,
    fetchedAt,
    period,
    freshness,
    fallbackRank,
    shadowSources,
    value,
    originalRequestedMonth,
    effectiveMonth,
    monthsBack,
    revenueYoY,
    revenueMoM,
    provenance: {
      source,
      fetchedAt,
      period,
      freshness,
      fallbackRank,
      value,
      originalRequestedMonth,
      effectiveMonth,
      monthsBack,
      shadowSources,
    },
  }
}

function buildPublishedRevenueFromResult(result = {}) {
  const value = result?.value && typeof result.value === 'object' ? result.value : result
  const revenue = toRevenueNumber(value.value ?? value.revenue)
  const revenueYoY = toRevenueNumber(value.revenueYoY)
  const revenueMoM = toRevenueNumber(value.revenueMoM)
  const period = String(value.period || result.period || '')
    .replace(/\//g, '-')
    .slice(0, 7)
  if (revenue == null || !period) return null
  return {
    value: revenue,
    revenue,
    revenueYoY,
    revenueMoM,
    period,
    source: String(result.source || value.source || 'mops').toLowerCase(),
    fetchedAt: String(result.fetchedAt || value.fetchedAt || '').trim() || null,
    freshness: String(result.freshness || value.freshness || 'fresh').trim() || 'fresh',
    fallbackRank: Number.isFinite(Number(result.fallbackRank)) ? Number(result.fallbackRank) : 0,
    shadowSources: Array.isArray(result.shadowSources) ? result.shadowSources : [],
    originalRequestedMonth: String(result.originalRequestedMonth || period)
      .replace(/\//g, '-')
      .slice(0, 7),
    effectiveMonth: String(result.effectiveMonth || period)
      .replace(/\//g, '-')
      .slice(0, 7),
    monthsBack: Number.isFinite(Number(result.monthsBack)) ? Number(result.monthsBack) : 0,
  }
}

function buildUnpublishedRevenueFromResult(result = {}, existingRevenue = null, target = {}) {
  const period = String(
    result.originalRequestedMonth || target.period || result.period || ''
  ).trim()
  return {
    value: null,
    revenue: null,
    revenueYoY: null,
    revenueMoM: null,
    period,
    source: String(result.source || 'mops').toLowerCase(),
    fetchedAt: String(result.fetchedAt || '').trim() || null,
    freshness: 'unpublished',
    reason: String(result.reason || 'before-publish-window').trim(),
    publishWindow: getRevenuePublishWindowLabel(target.year, target.month),
    latestPublished: existingRevenue,
    fallbackRank: Number.isFinite(Number(result.fallbackRank)) ? Number(result.fallbackRank) : -1,
    shadowSources: Array.isArray(result.shadowSources) ? result.shadowSources : [],
    originalRequestedMonth: String(result.originalRequestedMonth || target.period || period)
      .replace(/\//g, '-')
      .slice(0, 7),
    effectiveMonth: String(result.effectiveMonth || result.period || period)
      .replace(/\//g, '-')
      .slice(0, 7),
    monthsBack: Number.isFinite(Number(result.monthsBack)) ? Number(result.monthsBack) : 0,
  }
}

// Only the HTTP entry point can pass its socket-aware, server-resolved origin down.
const trustedRevenueOrigin = Symbol('trustedRevenueOrigin')

export async function fetchMonthlyRevenueWithFallback({
  code = '',
  year,
  month,
  origin = '',
  [trustedRevenueOrigin]: trustedOrigin = resolveInternalApiOrigin(),
  fetchImpl = fetch,
  fetchMonthlyRevenueMultiSource = fetchMonthlyRevenueMultiSourceDefault,
  retries = 3,
} = {}) {
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const maxRetries = Math.max(0, Math.floor(Number(retries) || 0))
  const original = shiftRevenuePeriod(year, month, 0)
  const revenueOrigin = origin || trustedOrigin
  const internalOrigin = new URL(trustedOrigin).origin
  const fetchRevenue = (input, init) => {
    const url = new URL(input.url ?? input, revenueOrigin)
    // Only these internal routes may receive the cron's credential, never an upstream or redirect.
    if (
      url.origin !== internalOrigin ||
      !['/api/mops-revenue', '/api/finmind'].includes(url.pathname)
    ) {
      return fetchImpl(input, init)
    }
    const { Authorization } = buildInternalAuthHeaders()
    if (!Authorization) return fetchImpl(input, init)
    const headers = new Headers(init?.headers ?? input.headers)
    headers.set('Authorization', Authorization)
    return fetchImpl(input, { ...init, headers, redirect: 'error' })
  }
  let lastResult = null

  for (let monthsBack = 0; monthsBack <= maxRetries; monthsBack += 1) {
    const target = shiftRevenuePeriod(year, month, -monthsBack)
    const result = await fetchMonthlyRevenueMultiSource(code, target.year, target.month, {
      origin: revenueOrigin,
      fetchImpl: fetchRevenue,
    })
    const annotated = {
      ...result,
      originalRequestedMonth: original.period,
      effectiveMonth: target.period,
      monthsBack,
    }
    lastResult = annotated

    if (buildPublishedRevenueFromResult(annotated) && annotated.freshness !== 'unpublished') {
      return annotated
    }
  }

  return lastResult
}

export async function hydrateMultiSourceRevenue({
  dossierByCode = new Map(),
  marketDate = '',
  origin = 'http://127.0.0.1:3002',
  [trustedRevenueOrigin]: trustedOrigin,
  fetchImpl = fetch,
  logger = console,
  fetchMonthlyRevenueMultiSource = fetchMonthlyRevenueMultiSourceDefault,
} = {}) {
  const startedAt = Date.now()
  const target = resolveLatestRevenuePeriod(marketDate)
  const codes = Array.from(dossierByCode.keys())
    .map((code) => String(code || '').trim())
    .filter(Boolean)
  const stats = {
    durationMs: 0,
    ms: 0,
    requestedCodes: codes,
    ok: 0,
    unpublished: 0,
    failed: 0,
    byMetric: {},
    byCode: {},
  }

  await Promise.all(
    codes.map(async (code) => {
      const existing = dossierByCode.get(code) || {}
      const existingFundamentals =
        existing.fundamentals && typeof existing.fundamentals === 'object'
          ? existing.fundamentals
          : {}
      const existingRevenue =
        normalizeCanonicalRevenue(existingFundamentals.revenue) ||
        normalizeFinmindRevenueRow(
          Array.isArray(existing.finmind?.revenue) ? existing.finmind.revenue[0] : null
        )
      try {
        const result = await fetchMonthlyRevenueWithFallback({
          code,
          year: target.year,
          month: target.month,
          origin,
          [trustedRevenueOrigin]: trustedOrigin,
          fetchImpl,
          fetchMonthlyRevenueMultiSource,
        })
        const published = buildPublishedRevenueFromResult(result)
        const existingTargetRevenue =
          existingRevenue?.period === target.period && existingRevenue.revenueYoY != null
            ? existingRevenue
            : null
        const canonicalRevenue =
          published ||
          existingTargetRevenue ||
          buildUnpublishedRevenueFromResult(result, existingRevenue, target)
        const traceSource = existingTargetRevenue
          ? {
              source: existingTargetRevenue.source,
              fetchedAt: existingTargetRevenue.fetchedAt,
              freshness: existingTargetRevenue.freshness,
              fallbackRank: 1,
              shadowSources: result.shadowSources || [],
              period: existingTargetRevenue.period,
            }
          : result
        const traceEntry = buildRevenueTraceEntry(traceSource, canonicalRevenue)

        dossierByCode.set(code, {
          ...existing,
          fundamentals: {
            ...existingFundamentals,
            revenue: canonicalRevenue,
            ...(published
              ? {
                  revenueMonth: published.period,
                  revenueYoY: published.revenueYoY,
                  revenueMoM: published.revenueMoM,
                }
              : {}),
          },
        })

        if (published || existingTargetRevenue) stats.ok += 1
        else stats.unpublished += 1
        stats.byCode[code] = { byMetric: { revenue: traceEntry } }
        if (!stats.byMetric.revenue) stats.byMetric.revenue = traceEntry
      } catch (error) {
        stats.failed += 1
        logger.warn?.('[generate-daily-analysis] multi-source revenue hydration failed', {
          code,
          error: String(error?.message || error),
        })
      }
    })
  )

  stats.durationMs = Math.max(0, Date.now() - startedAt)
  stats.ms = stats.durationMs
  return stats
}

function createMonthlyAvailabilityStatsBucket(key = '') {
  const bucket = {
    ok: 0,
    failed: 0,
    rowCount: 0,
    timedOutCount: 0,
    timedOutCodes: [],
  }
  if (String(key || '').trim() === 'revenue') {
    bucket.latestDateByCode = {}
  } else {
    bucket.latestQuarterByCode = {}
  }
  return bucket
}

function extractLatestMonthlyAvailabilityLabel(rows = []) {
  const firstRow = Array.isArray(rows) ? rows[0] : null
  return (
    String(
      firstRow?.revenuePeriod ||
        firstRow?.quarter ||
        firstRow?.season ||
        firstRow?.date ||
        firstRow?.revenueMonth ||
        ''
    ).trim() || null
  )
}

function recordMonthlyAvailabilityStats(monthlyAvailability = {}, finmind = {}, code = '') {
  for (const key of FINMIND_MONTHLY_AVAILABILITY_DATASET_KEYS) {
    const bucket = monthlyAvailability[key]
    if (!bucket) continue
    const rows = Array.isArray(finmind?.[key]) ? finmind[key] : []
    const meta = finmind?.datasets?.[key] || {}
    const errorReason = String(meta?.error?.reason || meta?.error || '').trim()
    const errored = Boolean(meta?.error)
    bucket.rowCount += rows.length

    if (errored) {
      bucket.failed += 1
    } else if (rows.length > 0) {
      bucket.ok += 1
    }

    if (errorReason === 'api-timeout') {
      // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
      bucket.timedOutCount = (Number(bucket.timedOutCount) || 0) + 1
      if (!Array.isArray(bucket.timedOutCodes)) bucket.timedOutCodes = []
      if (code) bucket.timedOutCodes.push(code)
    }

    if (rows.length > 0) {
      const latest = extractLatestMonthlyAvailabilityLabel(rows)
      if (latest && code) {
        if (key === 'revenue') bucket.latestDateByCode[code] = latest
        else bucket.latestQuarterByCode[code] = latest
      }
    }
  }
}

function recordMonthlyAvailabilityFailure(
  monthlyAvailability = {},
  { code = '', error = null } = {}
) {
  for (const key of FINMIND_MONTHLY_AVAILABILITY_DATASET_KEYS) {
    if (monthlyAvailability[key]) monthlyAvailability[key].failed += 1
  }

  if (error?.code !== HYDRATION_TIMEOUT_CODE) return

  monthlyAvailability.timedOut = true
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  monthlyAvailability.timedOutCount = (Number(monthlyAvailability.timedOutCount) || 0) + 1
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  monthlyAvailability._envelopeTimedOut = (Number(monthlyAvailability._envelopeTimedOut) || 0) + 1
  if (!Array.isArray(monthlyAvailability.timedOutCodes)) monthlyAvailability.timedOutCodes = []
  if (!Array.isArray(monthlyAvailability._envelopeTimedOutCodes)) {
    monthlyAvailability._envelopeTimedOutCodes = []
  }
  if (code) {
    monthlyAvailability.timedOutCodes.push(code)
    monthlyAvailability._envelopeTimedOutCodes.push(code)
  }
  for (const key of FINMIND_MONTHLY_AVAILABILITY_DATASET_KEYS) {
    const bucket = monthlyAvailability[key]
    if (!bucket) continue
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    bucket.timedOutCount = (Number(bucket.timedOutCount) || 0) + 1
    if (!Array.isArray(bucket.timedOutCodes)) bucket.timedOutCodes = []
    if (code) bucket.timedOutCodes.push(code)
  }
}

function mergeFetchedFinmindSlices(...slices) {
  const out = {}
  const datasets = {}
  for (const slice of slices) {
    if (!slice || typeof slice !== 'object') continue
    for (const [key, value] of Object.entries(slice)) {
      if (key !== 'datasets') out[key] = value
    }
    if (slice.datasets && typeof slice.datasets === 'object') {
      Object.assign(datasets, slice.datasets)
    }
  }
  if (Object.keys(datasets).length > 0) out.datasets = datasets
  return out
}

function mergeFinmindPreservingExisting(existing = {}, fetched = {}) {
  const out = { ...existing }
  const outDatasets = { ...(existing?.datasets || {}) }
  const mergeKeys = Array.from(
    new Set([...FINMIND_PROMPT_DATASET_KEYS, ...FINMIND_MONTHLY_AVAILABILITY_DATASET_KEYS])
  )

  for (const key of mergeKeys) {
    const existingRows = Array.isArray(existing?.[key]) ? existing[key] : []
    const fetchedRows = Array.isArray(fetched?.[key]) ? fetched[key] : []
    const fetchedDatasetMeta = fetched?.datasets?.[key] || null
    const errored = Boolean(fetchedDatasetMeta?.error)

    if (fetchedRows.length === 0 && errored && existingRows.length > 0) {
      out[key] = existingRows
    } else {
      out[key] = fetchedRows.length > 0 ? fetchedRows : existingRows
      if (fetchedDatasetMeta) outDatasets[key] = fetchedDatasetMeta
    }
  }

  out.datasets = outDatasets
  return out
}

function latestRow(rows = []) {
  return Array.isArray(rows) && rows.length > 0 ? rows[0] : null
}

function normalizeQuarterPeriod(row = null) {
  const quarter = String(row?.quarter || '').trim()
  if (quarter) return quarter
  return String(row?.date || '').trim() || null
}

function readFinmindDatasetMeta(finmind = {}, key = '') {
  return finmind?.datasets?.[key] && typeof finmind.datasets[key] === 'object'
    ? finmind.datasets[key]
    : {}
}

function buildQuarterlyMetricTrace({ finmind = {}, key = '', period = null, value = null } = {}) {
  const meta = readFinmindDatasetMeta(finmind, key)
  const provenance = meta.provenance && typeof meta.provenance === 'object' ? meta.provenance : {}
  const source = String(provenance.source || meta.source || 'finmind').trim() || 'finmind'
  const freshness =
    String(provenance.freshness || meta.freshness || '').trim() ||
    (meta.error?.reason ? 'fallback' : 'fresh')
  const fetchedAt = String(provenance.fetchedAt || meta.fetchedAt || '').trim() || null

  return {
    source,
    period,
    freshness,
    value,
    provenance: {
      ...provenance,
      source,
      period,
      freshness,
      fetchedAt,
      value,
    },
  }
}

function mergeFundamentalMetricTrace(target = {}, code = '', byMetric = {}) {
  const metricEntries = Object.entries(byMetric).filter(([, trace]) => trace)
  if (metricEntries.length === 0) return
  if (!target.byMetric || typeof target.byMetric !== 'object') target.byMetric = {}
  if (!target.byCode || typeof target.byCode !== 'object') target.byCode = {}
  for (const [key, trace] of metricEntries) {
    if (!target.byMetric[key]) target.byMetric[key] = trace
  }
  if (code) {
    const existing = target.byCode[code]?.byMetric || {}
    target.byCode[code] = {
      byMetric: {
        ...existing,
        ...Object.fromEntries(metricEntries),
      },
    }
  }
}

function buildQuarterlyFundamentalsPromotion({ code = '', finmind = {}, existing = {}, now } = {}) {
  const mapped = mapFinMindToFundamentals(
    {
      revenue: Array.isArray(finmind.revenue) ? finmind.revenue : [],
      financials: Array.isArray(finmind.financials) ? finmind.financials : [],
      balanceSheet: Array.isArray(finmind.balanceSheet) ? finmind.balanceSheet : [],
      cashFlow: Array.isArray(finmind.cashFlow) ? finmind.cashFlow : [],
    },
    { code, now }
  )
  if (!mapped) return { fundamentals: existing, byMetric: {} }

  const latestBalanceSheet = latestRow(mapped.balanceSheet)
  const latestCashFlow = latestRow(mapped.cashFlow)
  const quarterly =
    mapped.latestQuarter || mapped.quarterlyEps != null || mapped.quarterlyRoe != null
      ? {
          ...(existing.quarterly && typeof existing.quarterly === 'object'
            ? existing.quarterly
            : {}),
          eps: mapped.quarterlyEps,
          roe: mapped.quarterlyRoe,
          period: mapped.latestQuarter || null,
          source: 'finmind',
          roePolicy: 'quarterly net income / same-quarter equity',
          ...(mapped.provenance?.roe ? { provenance: { roe: mapped.provenance.roe } } : {}),
        }
      : existing.quarterly

  const fundamentals = {
    ...existing,
    ...(quarterly ? { quarterly } : {}),
    ...(mapped.entry
      ? {
          quarter: mapped.entry.quarter,
          eps: mapped.entry.eps,
          roe: mapped.entry.roe,
          grossMargin: mapped.entry.grossMargin,
        }
      : {}),
    ...(mapped.balanceSheet.length > 0 ? { balanceSheet: mapped.balanceSheet } : {}),
    ...(mapped.cashFlow.length > 0 ? { cashFlow: mapped.cashFlow } : {}),
  }

  const byMetric = {}
  if (mapped.latestQuarter || mapped.quarterlyEps != null || mapped.quarterlyRoe != null) {
    byMetric.financials = buildQuarterlyMetricTrace({
      finmind,
      key: 'financials',
      period: mapped.latestQuarter || null,
      value: { eps: mapped.quarterlyEps, roe: mapped.quarterlyRoe },
    })
    if (mapped.provenance?.roe) {
      byMetric.financials.provenance.roe = mapped.provenance.roe
    }
  }
  if (latestBalanceSheet) {
    byMetric.balanceSheet = buildQuarterlyMetricTrace({
      finmind,
      key: 'balanceSheet',
      period: normalizeQuarterPeriod(latestBalanceSheet),
      value: {
        totalAssets: latestBalanceSheet.totalAssets,
        totalLiabilities: latestBalanceSheet.totalLiabilities,
        shareholderEquity: latestBalanceSheet.shareholderEquity,
        debtRatio: latestBalanceSheet.debtRatio,
        equityRatio: latestBalanceSheet.equityRatio,
      },
    })
  }
  if (latestCashFlow) {
    byMetric.cashFlow = buildQuarterlyMetricTrace({
      finmind,
      key: 'cashFlow',
      period: normalizeQuarterPeriod(latestCashFlow),
      value: {
        operatingCF: latestCashFlow.operatingCF,
        investingCF: latestCashFlow.investingCF,
        financingCF: latestCashFlow.financingCF,
        cashEndOfPeriod: latestCashFlow.cashEndOfPeriod,
      },
    })
  }

  return { fundamentals, byMetric }
}

function mergeFundamentalHydrationStats(...statsList) {
  const merged = {
    durationMs: 0,
    ms: 0,
    requestedCodes: [],
    ok: 0,
    unpublished: 0,
    failed: 0,
    byMetric: {},
    byCode: {},
  }

  for (const stats of statsList) {
    if (!stats || typeof stats !== 'object') continue
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    merged.durationMs += Number(stats.durationMs) || 0
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    merged.ms += Number(stats.ms) || 0
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    merged.ok += Number(stats.ok) || 0
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    merged.unpublished += Number(stats.unpublished) || 0
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    merged.failed += Number(stats.failed) || 0
    if (Array.isArray(stats.requestedCodes)) {
      merged.requestedCodes = Array.from(
        new Set([...merged.requestedCodes, ...stats.requestedCodes])
      )
    }
    if (stats.byMetric && typeof stats.byMetric === 'object') {
      merged.byMetric = { ...merged.byMetric, ...stats.byMetric }
    }
    if (stats.byCode && typeof stats.byCode === 'object') {
      for (const [code, trace] of Object.entries(stats.byCode)) {
        const existingMetrics = merged.byCode[code]?.byMetric || {}
        const incomingMetrics =
          trace?.byMetric && typeof trace.byMetric === 'object' ? trace.byMetric : {}
        merged.byCode[code] = {
          byMetric: {
            ...existingMetrics,
            ...incomingMetrics,
          },
        }
      }
    }
  }

  return merged
}

function normalizeStoragePortfolioState({
  portfolioId,
  storage = {},
  priceMap = {},
  history = [],
  portfolios = [],
} = {}) {
  const rawHoldings = readPortfolioField(storage, portfolioId, 'holdings-v2') || []
  const holdings = normalizeHoldings(rawHoldings, priceMap)
  const holdingDossiers = readPortfolioField(storage, portfolioId, 'holding-dossiers-v1') || []
  const targets = readPortfolioField(storage, portfolioId, 'targets-v1') || {}
  const fundamentals = readPortfolioField(storage, portfolioId, 'fundamentals-v1') || {}
  const newsEvents = filterOutBuiltInSeedEvents(
    readPortfolioField(storage, portfolioId, 'news-events-v1') || []
  )
  const reversalConditions = readPortfolioField(storage, portfolioId, 'reversal-v1') || {}
  const strategyBrain = normalizeStrategyBrain(
    readPortfolioField(storage, portfolioId, 'brain-v1'),
    {
      allowEmpty: true,
    }
  )
  const portfolioNotes = readPortfolioField(storage, portfolioId, 'notes-v1') || {}
  const allPortfolios = portfolios.map((portfolio) => ({
    ...portfolio,
    holdings: readPortfolioField(storage, portfolio.id, 'holdings-v2') || [],
    newsEvents: filterOutBuiltInSeedEvents(
      readPortfolioField(storage, portfolio.id, 'news-events-v1') || []
    ),
  }))
  return {
    portfolioId,
    holdings,
    targets,
    fundamentals,
    newsEvents: Array.isArray(newsEvents) ? newsEvents : [],
    reversalConditions,
    strategyBrain,
    portfolioNotes,
    history: Array.isArray(history) ? history : [],
    portfolios: allPortfolios,
    allPortfolioEvents: allPortfolios.flatMap((portfolio) =>
      (Array.isArray(portfolio.newsEvents) ? portfolio.newsEvents : []).map((event) => ({
        ...event,
        portfolioId: portfolio.id,
        portfolioName: portfolio.name,
      }))
    ),
    dossierByCode: createDossierByCode({ holdings, holdingDossiers, targets, fundamentals }),
  }
}

function createSummary(portfolioIds = []) {
  return {
    processed: 0,
    generated: 0,
    retried: 0,
    skipped: 0,
    failed: 0,
    requestedPortfolioIds: portfolioIds,
    portfolioIds: [],
    reasons: {},
    results: [],
  }
}

function recordReason(summary, reason) {
  const key = String(reason || 'unknown').trim() || 'unknown'
  summary.reasons[key] = (summary.reasons[key] || 0) + 1
}

function recordWholeRunSkip(summary, reason, details = {}) {
  const result = {
    portfolioId: OWNER_PORTFOLIO_ID,
    status: 'skipped',
    reason,
    ...details,
  }
  summary.skipped = 1
  summary.results.push(result)
  recordReason(summary, reason)
  return summary
}

function findTodayReport(history = [], dateSlash = '') {
  return (
    (Array.isArray(history) ? history : [])
      .filter((report) => normalizeReportDateKey(report?.date || report?.marketDate) === dateSlash)
      // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
      .sort((left, right) => (Number(right?.id) || 0) - (Number(left?.id) || 0))[0]
  )
}

function findBestTodayReport(history = [], dateSlash = '') {
  const matches = (Array.isArray(history) ? history : []).filter(
    (report) => normalizeReportDateKey(report?.date || report?.marketDate) === dateSlash
  )
  if (matches.length === 0) return null
  return matches.slice().sort(compareDailyReportsByCanonicalPriority)[0] || null
}

/**
 * Generate today's closing analysis using the shared fixed format (no AI, no predictions).
 * Never saves a walked-back prior trading day's close as today, and never overwrites a
 * better same-day report with a worse one.
 */
function isCorruptHoldingsError(error) {
  if (!error || typeof error !== 'object') return false
  return (
    error.name === 'RemoteCorruptError' ||
    error.name === 'LocalCorruptError' ||
    error.code === 'REMOTE_CORRUPT' ||
    error.code === 'LOCAL_CORRUPT' ||
    error.code === 'SNAPSHOT_READ_ERROR'
  )
}

export async function generateFixedDailyAnalysisForPortfolio(
  portfolioId,
  {
    now = new Date(),
    history = [],
    loadFixedData = loadFixedMarketNoteData,
    saveReport = saveAnalysisHistoryReport,
    logger = console,
  } = {}
) {
  if (portfolioId !== OWNER_PORTFOLIO_ID) {
    return { portfolioId, status: 'skipped', reason: 'unsupported_portfolio_storage' }
  }

  const todayMarketDate = formatTaipeiDate(now)
  const dateSlash = todayMarketDate.replace(/-/g, '/')
  const loaded = await loadFixedData({
    portfolioKey: portfolioId,
    targetDate: todayMarketDate,
    kind: 'closing',
    logger,
  })
  if (!loaded || loaded.ok === false) {
    const code = String(loaded?.failureCode || 'no_price_data')
    if (code === 'holdings_unreadable') {
      const corruptError =
        loaded?.readError instanceof Error
          ? loaded.readError
          : createRemoteCorruptError(
              'local',
              'holdings.json',
              new Error('holdings_unreadable'),
              'generate-daily-analysis'
            )
      logger.error?.('[generate-daily-analysis] holdings read failed:', {
        portfolioId,
        errorCode: 'SNAPSHOT_READ_ERROR',
        cause: corruptError,
        failedDate: todayMarketDate,
      })
      throw corruptError
    }
    if (code === 'holdings_missing') {
      return { portfolioId, status: 'skipped', reason: 'no_holdings' }
    }
    if (code === 'close_prices_missing') {
      return {
        portfolioId,
        status: 'skipped',
        reason: 'no_price_data',
        expectedDataDate: loaded?.expectedDataDate || todayMarketDate,
      }
    }
    return { portfolioId, status: 'skipped', reason: code }
  }

  // Never persist a walked-back prior session's close as today's closing analysis.
  if (loaded.dataDate !== todayMarketDate || loaded.closeIsStale) {
    return {
      portfolioId,
      status: 'skipped',
      reason: 'close_price_not_today',
      expectedDataDate: todayMarketDate,
      lastCloseDate: loaded.dataDate || null,
    }
  }

  const coverage = evaluateFixedClosingCoverage({
    holdings: loaded.holdings,
    closePrices: loaded.closePrices,
    chips: loaded.chips ?? null,
    chipsDate: loaded.chipsDate ?? null,
    dataDate: todayMarketDate,
  })
  // If zero eligible holdings have today's close price, treat close as missing and do not save.
  if (!coverage.hasAnyClose) {
    return {
      portfolioId,
      status: 'skipped',
      reason: 'no_price_data',
      expectedDataDate: todayMarketDate,
      closeCoveredCount: 0,
      closeExpectedCount: coverage.eligibleCount,
    }
  }

  const loadedAny = /** @type {any} */ (loaded)
  let effectiveHistory = history
  if (saveReport === saveAnalysisHistoryReport) {
    const targetStage = coverage.isConfirmed ? 't1-confirmed' : 't0-preliminary'
    const adoption = await adoptUnindexedAnalysisHistoryReport(
      {
        date: dateSlash,
        portfolioId,
        analysisStage: targetStage,
        reportFormat: FIXED_DAILY_REPORT_FORMAT,
      },
      { now, logger }
    )
    if (adoption.adopted) {
      effectiveHistory =
        adoption.reports.length > 0 ? adoption.reports : [adoption.adopted, ...history]
    }
  }
  const existing = findBestTodayReport(effectiveHistory, dateSlash)
  const reportId = existing && isFixedFormatDailyReport(existing) ? existing.id : now.getTime()
  const candidate = buildFixedClosingReport({
    dataDate: todayMarketDate,
    targetDate: loadedAny.targetDate || todayMarketDate,
    expectedDataDate: loadedAny.expectedDataDate || todayMarketDate,
    closeDate: loaded.closeDate || todayMarketDate,
    complianceMode: loaded.complianceMode === 'insider' ? 'insider' : 'retail',
    holdings: loaded.holdings,
    holdingsSource: loaded.holdingsSource,
    holdingsLastChangedDate: loaded.holdingsLastChangedDate ?? null,
    holdingsLastChangedExact: loaded.holdingsLastChangedExact,
    closePrices: loaded.closePrices,
    chips: loaded.chips ?? null,
    chipsDate: loaded.chipsDate ?? null,
    previousChips: loaded.previousChips ?? null,
    previousChipsDate: loaded.previousChipsDate ?? null,
    valuations: loaded.valuations ?? null,
    newsItems: loaded.newsItems ?? null,
    newsCollectedDate: loadedAny.newsCollectedDate ?? null,
    newsCollectedAt: loadedAny.newsCollectedAt ?? null,
    events: loaded.events ?? null,
    sameDayCorporateActions: loadedAny.sameDayCorporateActions ?? [],
    eventsGeneratedDate: loadedAny.eventsGeneratedDate ?? null,
    eventsStatus: loaded.eventsStatus,
    eventsCoverage: loadedAny.eventsCoverage ?? null,
    analysisStage: coverage.isConfirmed ? 't1-confirmed' : 't0-preliminary',
    analysisStatus: coverage.isConfirmed ? 'succeeded' : 'partial',
    id: reportId,
    time: formatTaipeiClockHHMM(now),
    generatedAt: now.toISOString(),
    triggerSource: 'cron',
    rerunReason: existing ? 'cron-rerun' : null,
  })

  if (existing) {
    const comparison = compareFixedClosingReports(existing, candidate)
    if (comparison === 'same') {
      return {
        portfolioId,
        status: 'skipped',
        reason: 'already_generated',
        reportId: existing.id || null,
      }
    }
    if (comparison === 'regressed' || comparison === 'tie') {
      return {
        portfolioId,
        status: 'skipped',
        reason: 'existing_report_better',
        reportId: existing.id || null,
      }
    }
  }

  await saveReport(candidate)
  return {
    portfolioId,
    status: existing ? 'retried' : 'generated',
    reason: candidate.analysisStatus,
    reportId: candidate.id || null,
    analysisStatus: candidate.analysisStatus,
    reportFormat: candidate.reportFormat,
    dataDate: candidate.marketDate,
  }
}

function isTradingGenerationDay(now = new Date(), { isTradingDay } = {}) {
  if (typeof isTradingDay === 'function') return Boolean(isTradingDay(now))
  return isDatasetApplicableNow('price', { now })
}

function parseTimestampMs(value) {
  const parsed = Date.parse(String(value || ''))
  return Number.isFinite(parsed) ? parsed : 0
}

function isConcurrentRunActive(marker = null, now = new Date()) {
  if (!marker || typeof marker !== 'object') return false
  const attemptMs = parseTimestampMs(marker.attemptedAt || marker.lastAttemptAt)
  if (!attemptMs) return false

  const status = String(marker.lastAttemptStatus || marker.attemptStatus || '').trim()
  if (status === 'success' || status === 'failed' || status === 'skipped') return false

  const completedMs = Math.max(
    parseTimestampMs(marker.completedAt),
    parseTimestampMs(marker.lastCompletedAt),
    parseTimestampMs(marker.lastSuccessAt)
  )
  if (completedMs >= attemptMs) return false

  const nowMs = new Date(now).getTime()
  if (!Number.isFinite(nowMs)) return false

  const hasPid = typeof marker.pid === 'number' && Number.isInteger(marker.pid) && marker.pid > 0
  const hostname = typeof marker.hostname === 'string' ? marker.hostname.trim() : ''
  if (hasPid && hostname) {
    return !isLockStale(
      {
        pid: marker.pid,
        hostname,
        acquiredAt: attemptMs,
        expiresAt: attemptMs + CONCURRENT_RUN_WINDOW_MS,
        token: '',
        name: CRON_JOB,
      },
      nowMs
    )
  }

  return attemptMs > nowMs - CONCURRENT_RUN_WINDOW_MS
}

async function readDailyAnalysisRunMarker({
  token,
  readLastSuccessImpl = readLastSuccess,
  logger = console,
} = {}) {
  return readLastSuccessImpl(CRON_JOB, null, {
    token,
    accessOverride: 'private',
    logger,
  }).catch((error) => {
    logger.warn?.('[generate-daily-analysis] run marker unavailable:', error)
    return null
  })
}

async function writeDailyAnalysisAttemptMarker({
  previousMarker = null,
  token,
  now = new Date(),
  pid = process.pid,
  hostname = os.hostname(),
  writeLastSuccessImpl = writeLastSuccess,
  logger = console,
} = {}) {
  const attemptedAt = now.toISOString()
  const payload = {
    job: CRON_JOB,
    lastSuccessAt: String(previousMarker?.lastSuccessAt || '').trim() || null,
    lastAttemptAt: attemptedAt,
    lastAttemptStatus: 'running',
    attemptedAt,
    pid,
    hostname,
    expectedCadence: 'weekday-daily',
  }
  try {
    await writeLastSuccessImpl(CRON_JOB, null, payload, {
      token,
      accessOverride: 'private',
      logger,
    })
    return payload
  } catch (error) {
    logger.warn?.('[generate-daily-analysis] run marker write unavailable:', error)
    return null
  }
}

function getSnapshotUploadedAtMs(snapshot = null) {
  if (!snapshot || typeof snapshot !== 'object') return 0
  return Math.max(
    parseTimestampMs(snapshot.uploadedAt),
    parseTimestampMs(snapshot.uploaded_at),
    parseTimestampMs(snapshot.createdAt),
    parseTimestampMs(snapshot.payload?.uploadedAt),
    parseTimestampMs(snapshot.payload?.uploaded_at),
    parseTimestampMs(snapshot.payload?.createdAt)
  )
}

export function isLocalStorageSnapshotStale(snapshot = null, now = new Date()) {
  if (snapshot?.freshnessStatus === SNAPSHOT_DRIVEN_FRESHNESS_STATUS) return false
  const uploadedAtMs = getSnapshotUploadedAtMs(snapshot)
  if (!uploadedAtMs) return false
  const nowMs = new Date(now).getTime()
  if (!Number.isFinite(nowMs)) return false
  return nowMs - uploadedAtMs > SNAPSHOT_MAX_AGE_MS
}

async function fetchJsonSafely(fetchImpl, url, init) {
  // Bound EVERY internal fetch routed through here (/api/twse quote + market-context) so a stalled upstream can't
  // pin the daily-analysis cron open past its systemd deadline before it writes its failure outcome. Merges with
  // any caller signal (e.g. the official-close AbortController) via withUpstreamTimeout — the tighter one wins.
  const response = await fetchImpl(url, withUpstreamTimeout(init))
  const payload = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(payload?.error || payload?.message || `HTTP ${response.status}`)
  }
  return payload
}

const OFFICIAL_CLOSE_TIMEOUT_MS = 8000

export async function loadMarketQuotesViaApi(
  codes = [],
  { origin = 'http://127.0.0.1:3002', fetchImpl = fetch } = {}
) {
  const quotes = {}
  const priceRows = {}
  let marketDate = null
  for (const batch of buildTwseBatchQueries(codes)) {
    // Query BOTH exchanges per code: TWSE mis requires the right prefix
    // (`tse_` = 上市, `otc_` = 上櫃). Querying only `tse_` silently returns
    // nothing for every 上櫃 holding, so the daily report's change/todayPnl came
    // back null and the「本日」holdings view rendered「—」for OTC stocks even
    // though prices existed. Mirrors the client sync contract
    // (src/hooks/useMarketData.js — `[tse_${code}.tw, otc_${code}.tw]`).
    // extractQuotesFromTwsePayload keys accepted rows by `item.c`, so the
    // empty wrong-exchange rows are harmless.
    const exCh = batch
      .flatMap((code) => {
        const c = String(code).trim()
        return c ? [`tse_${c}.tw`, `otc_${c}.tw`] : []
      })
      .join('|')
    if (!exCh) continue
    const url = new URL('/api/twse', origin)
    url.searchParams.set('ex_ch', exCh)
    const payload = await fetchJsonSafely(fetchImpl, url, {
      headers: buildInternalAuthHeaders(),
    })
    const extracted = extractQuotesFromTwsePayload(payload, {
      extractBestPrice,
      extractYesterday,
      includeEvidence: true,
    })
    Object.assign(quotes, extracted.quotes)
    for (const [code, evidence] of Object.entries(extracted.priceRows || {})) {
      // A reference-kind MIS observation may be yesterday-only; its session day is not a price day.
      priceRows[code] = {
        ...evidence,
        asOf: evidence.priceKind === 'intraday' ? evidence.asOf : null,
      }
    }
    if (extracted.marketDate) marketDate = extracted.marketDate
  }

  // ROOT-B (cron/live parity): apply the SAME 永豐 official-close overlay the live
  // holdings view uses (src/hooks/useMarketData.js → buildOfficialCloseQuotes). TWSE
  // mis can drop an 上櫃 (otc_) row even with the right prefix; without this the cron
  // left that code missing → the daily report rendered「—」/null todayPnl while the
  // live view rescued it from 永豐. Tier-1 also aligns the report's 漲跌幅/本日損益 to
  // the authoritative settlement close (vs raw TWSE `y`) on 除權息 days. Non-throwing
  // and SAME-TRADING-DAY guarded inside buildOfficialCloseQuotes (only applies when
  // official.asOf === the TWSE marketDate), so a missing/stale 永豐 snapshot is a no-op.
  const requestedCodes = codes.map((code) => String(code || '').trim()).filter(Boolean)
  if (requestedCodes.length > 0) {
    // Bound the fetch with a local timeout (Codex #601 review): HTTP errors are
    // caught, but a never-settling /api/close-price would otherwise hang the whole
    // cron. Mirrors the live view's AbortController in fetchOfficialClosePrices.
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), OFFICIAL_CLOSE_TIMEOUT_MS)
    try {
      const url = new URL('/api/close-price', origin)
      const official = await fetchJsonSafely(fetchImpl, url, {
        headers: buildInternalAuthHeaders(),
        signal: controller.signal,
      })
      if (official?.prices) {
        // Normal case: TWSE gave a marketDate → the same-day guard validates 永豐
        // against it. Total TWSE outage (marketDate null): fall back to 永豐 as the
        // authoritative source, but ONLY when its snapshot is the CURRENT close
        // (not a walked-back fallback) — else we'd stamp a stale prior-day close
        // onto today's report. (buildOfficialCloseQuotes normalizes both sides, so
        // passing official.asOf raw makes the guard trivially pass for that path.)
        const observedMarketDate = marketDate || (official.isFallback ? null : official.asOf)
        const result = buildOfficialCloseQuotes({
          quotes,
          official,
          requestedCodes: new Set(requestedCodes),
          observedMarketDate,
          failedCodes: requestedCodes.filter((code) => !quotes[code]),
        })
        if (!result.skippedStale && result.officialAsOf) {
          for (const code of requestedCodes) {
            const quote = quotes[code]
            const officialRow = official.prices[code]
            if (quote?.officialClose && quote.price === Number(officialRow?.close)) {
              priceRows[code] = { code, price: quote.price, asOf: result.officialAsOf }
            }
          }
        }
        if (!marketDate && (result.overrides > 0 || result.rescued > 0)) {
          marketDate = result.officialAsOf
        }
      }
    } catch {
      // Non-throwing: 永豐 overlay is best-effort; TWSE quotes stand on failure.
    } finally {
      clearTimeout(timer)
    }
  }

  return { quotes, marketDate, priceRows }
}

async function loadMarketContextViaApi({
  origin = 'http://127.0.0.1:3002',
  fetchImpl = fetch,
  logger = console,
} = {}) {
  try {
    const url = new URL('/api/twse', origin)
    url.searchParams.set('ex_ch', 'tse_t00.tw|tse_t01.tw')
    const payload = await fetchJsonSafely(fetchImpl, url, {
      headers: buildInternalAuthHeaders(),
    })
    return buildMarketContextFromIndexData(payload)
  } catch (error) {
    logger.warn?.('[generate-daily-analysis] market context unavailable:', error)
    return ''
  }
}

export async function requestAnalyzeViaInternalApi(
  requestBody,
  { origin = 'http://127.0.0.1:3002', fetchImpl = fetch, signal = null } = {}
) {
  const headers = buildAnalyzeInternalAuthHeaders(requestBody, {
    baseHeaders: { 'Content-Type': 'application/json' },
  })
  const response = await fetchImpl(new URL('/api/analyze', origin), {
    method: 'POST',
    headers,
    body: JSON.stringify(requestBody),
    signal,
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok) {
    const error = new Error(
      payload?.detail || payload?.error || `AI analysis failed (${response.status})`
    )
    error.status = response.status
    error.serverMessage = payload?.detail || payload?.error || ''
    throw error
  }
  return {
    rawText:
      String(payload?.content?.[0]?.text || payload?.text || payload?.rawText || '').trim() || '',
    model: String(payload?.model || payload?.providerModel || '').trim(),
    providerModel: String(payload?.providerModel || payload?.model || '').trim(),
    mode: 'non-stream',
  }
}

export function buildAnalyzeInternalAuthHeaders(
  requestBody,
  { baseHeaders = {}, secret = process.env.PORTFOLIO_AUTH_SECRET } = {}
) {
  const headers = buildInternalAuthHeaders(baseHeaders)
  const normalizedSecret = String(secret || '').trim()
  if (!normalizedSecret) return headers

  const portfolio = getPortfolioPolicy(requestBody?.portfolioId)
  if (!portfolio?.owner) return headers

  const claim = signAuthClaim(
    { userId: portfolio.owner, role: 'user' },
    { secret: normalizedSecret, ttlSeconds: 900 }
  )
  const claimCookie = `pf_auth_claim=${encodeURIComponent(claim)}`
  const existingCookie = String(headers.Cookie || headers.cookie || '').trim()
  const cookie = existingCookie ? `${existingCookie}; ${claimCookie}` : claimCookie

  return { ...headers, Cookie: cookie }
}

function buildBrainContext(strategyBrain = null) {
  const brain = normalizeStrategyBrain(strategyBrain, { allowEmpty: true })
  if (!brain) return ''
  const userRules = (brain.rules || []).filter((rule) => rule?.source === 'user')
  const aiRules = (brain.rules || []).filter((rule) => rule?.source !== 'user')
  const candidateRules = brain.candidateRules || []
  const fullText = [
    '══ 策略大腦（累積知識庫）══',
    userRules.length
      ? `✅ 已驗證規則（用戶確認）：\n${formatBrainRulesForValidationPrompt(userRules, { limit: 8 })}`
      : '',
    `🤖 核心規則（AI/系統整理，confidence ≥ 0.5）：\n${formatBrainRulesForValidationPrompt(aiRules, { limit: 10, minConfidence: 0.5 })}`,
    `🧪 候選規則（需持續驗證，confidence ≥ 0.5）：\n${formatBrainRulesForValidationPrompt(candidateRules, { limit: 6, minConfidence: 0.5 })}`,
    `📋 決策檢查表：\n${formatBrainChecklistsForPrompt(brain.checklists)}`,
    `歷史教訓：\n${(brain.lessons || [])
      .slice(-10)
      .map((lesson) => `- [${lesson.date}] ${lesson.text}`)
      .join('\n')}`,
    `勝率統計：${brain.stats?.hitRate || '尚無'}`,
    `常犯錯誤：${(brain.commonMistakes || []).join('、') || '尚無'}`,
  ]
    .filter(Boolean)
    .join('\n\n')
  return buildBudgetedBrainContext({
    fullText,
    userRulesText: formatBrainRulesForValidationPrompt(userRules, { limit: 6 }),
    recentLessonsText: formatRecentLessons(brain.lessons || [], { limit: 3 }),
    maxChars: 1000,
  }).text
}

function buildReversalContext({ holdings = [], reversalConditions = {} } = {}) {
  const losers = holdings
    .map((holding) => ({ holding, pct: getHoldingReturnPct(holding) }))
    .filter(({ pct }) => Number.isFinite(pct) && pct < 0)
  if (losers.length === 0) return ''
  return `\n反轉追蹤持股：\n${losers
    .slice(0, REVERSAL_CONTEXT_MAX_ENTRIES)
    .map(({ holding, pct }) => {
      const reversal = reversalConditions?.[holding.code]
      return `${holding.name}(${holding.code}) ${pct.toFixed(2)}% | 反轉條件：${reversal?.signal || '未設定'} | 停損：${reversal?.stopLoss || '未設定'}`
    })
    .join('\n')}`
}

function buildHoldingPrompt({
  dossiers = [],
  changes = [],
  blind = false,
  maxChars = 2200,
  maxEntries = 5,
  now = null,
  referenceDate = null,
} = {}) {
  const entries = dossiers.map((dossier) => {
    const change = changes.find((item) => item.code === dossier.code)
    // 共用研究不在這裡嵌入——它是獨立、獨立預算的一段（見呼叫端 sharedResearchContext），
    // 不跟著這裡的持股權重排序被砍掉。見 shared-research.js R6 fix #3。
    const text = buildDailyHoldingDossierContext(dossier, change, {
      blind,
      compact: true,
      now,
      referenceDate,
    })
    return {
      key: dossier.code,
      code: dossier.code,
      name: dossier.name,
      weight:
        Number(dossier?.position?.value) ||
        // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
        Number(change?.price || 0) * Number(dossier?.position?.qty || 0),
      text,
    }
  })
  return entries.length > 0
    ? buildBudgetedHoldingSummary(entries, { maxChars, maxEntries }).text
    : '目前沒有持股 dossier。'
}

function buildCoverageContext({ dossiers = [], changes = [] } = {}) {
  const entries = dossiers
    .map((dossier) => {
      const change = changes.find((item) => item.code === dossier.code)
      return {
        key: dossier.code,
        code: dossier.code,
        name: dossier.name,
        weight:
          Number(dossier?.position?.value) ||
          // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
          Number(change?.price || 0) * Number(dossier?.position?.qty || 0),
        text: [
          dossier?.freshness?.fundamentals ? `財報:${dossier.freshness.fundamentals}` : '',
          dossier?.freshness?.targets ? `目標價:${dossier.freshness.targets}` : '',
          dossier?.sources?.finmind?.freshness
            ? `FinMind:${dossier.sources.finmind.freshness}`
            : '',
        ]
          .filter(Boolean)
          .join(' | '),
      }
    })
    .filter((entry) => entry.text)
  return entries.length > 0
    ? buildBudgetedCoverageContext(entries, { maxChars: 700, maxEntries: 4 }).text
    : ''
}

function buildFrameworks(dossiers = []) {
  return dossiers.map((dossier) => {
    const meta = dossier?.meta || dossier?.stockMeta || {}
    const stockEvents = Array.isArray(dossier?.events) ? dossier.events : []
    const framework = selectAnalysisFramework(meta, dossier, stockEvents)
    return {
      code: dossier.code,
      name: dossier.name,
      framework,
      leaderDimensions:
        framework?.leaderDimensions || dossier?.classification?.leaderDimensions || null,
    }
  })
}

function buildFrameworkContext(frameworksByStock = [], dossiers = []) {
  return [
    frameworksByStock
      .map(
        ({ code, name, framework }, index) =>
          `${code} ${name}：${framework.mode}（${framework.reason}）\n${formatFrameworkSections(framework, dossiers[index] || {})}`
      )
      .join('\n\n'),
    '',
    formatReliabilityContext(dossiers),
    '',
    formatPersonaContext(dossiers),
  ].join('\n')
}

async function runStockSignalRepairBatches({
  changes = [],
  dailyDossiers = [],
  initialStockSignalResult = null,
  today = '',
  now = null,
  marketContextText = '',
  requestAnalyze,
  logger = console,
} = {}) {
  const validCodes = new Set(
    (initialStockSignalResult?.rows || [])
      .filter((row) => row?.signal)
      .map((row) => String(row.code))
  )
  const missingTargets = changes.filter(
    (change) => change?.code && !validCodes.has(String(change.code))
  )
  if (missingTargets.length === 0) {
    return { stockSignalResult: initialStockSignalResult, traces: [] }
  }

  const dossierByCode = new Map(
    (dailyDossiers || [])
      .filter((dossier) => dossier?.code)
      .map((dossier) => [String(dossier.code), dossier])
  )
  const enriched = missingTargets.map((target) => {
    const dossier = dossierByCode.get(String(target.code)) || null
    return {
      ...target,
      contextLines: buildBatchTargetContextLines(
        now ? { dossier, change: target, now } : { dossier, change: target, referenceDate: today }
      ),
    }
  })
  const batches = chunkStockSignalTargets(enriched, STOCK_SIGNALS_PRIMARY_BATCH_SIZE)
  const traces = []
  const settled = await Promise.allSettled(
    batches.map((batchTargets, batchIndex) =>
      requestStockSignalsBatchWithSplitFallback({
        batchTargets,
        batchIndex,
        today,
        marketContextText,
        requestAnalyze,
      })
    )
  )

  const mergedByCode = new Map(
    (initialStockSignalResult?.rows || []).map((row) => [String(row.code), row])
  )
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  let parsedCount = Number(initialStockSignalResult?.meta?.parsedCount) || 0
  const rejectedCodes = []
  const rejectedReasons = []

  settled.forEach((entry, index) => {
    if (entry.status !== 'fulfilled') {
      const reason = String(entry.reason?.code || entry.reason?.message || 'unknown')
      rejectedReasons.push(reason)
      ;(batches[index] || []).forEach((target) =>
        rejectedCodes.push(String(target?.code || 'unknown'))
      )
      logger.warn?.('[generate-daily-analysis] STOCK_SIGNALS repair batch rejected:', entry.reason)
      return
    }
    const batchRun = entry.value
    traces.push(...(batchRun?.traces || []))
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    parsedCount += Number(batchRun?.result?.meta?.parsedCount) || 0
    ;(batchRun?.result?.rows || []).forEach((row) => {
      if (!row?.code) return
      const existing = mergedByCode.get(String(row.code))
      if (!existing || !existing.signal) mergedByCode.set(String(row.code), row)
    })
  })

  const rows = changes.map((change) => mergedByCode.get(String(change.code))).filter(Boolean)
  const validCount = rows.filter((row) => row?.signal).length
  const convictionFields = buildStockSignalConvictionGateFields(rows)
  const failedCodes = Array.from(
    new Set(
      [
        ...rows
          .filter(
            (row) => row?.aiStatus === 'ai-batch-failed' || row?.signalStatus === 'ai-batch-failed'
          )
          .map((row) => String(row?.code || '').trim()),
        ...rejectedCodes,
      ].filter(Boolean)
    )
  )
  const hasAnyFailure = failedCodes.length > 0 || rejectedReasons.length > 0
  const hasZeroValidBatchFailure = validCount === 0 && hasAnyFailure
  const initialMeta = stripStockSignalConvictionGateMeta(initialStockSignalResult?.meta || {})
  return {
    stockSignalResult: {
      rows,
      meta: {
        ...initialMeta,
        parsedCount,
        validCount,
        missingCount: Math.max(0, changes.length - validCount),
        status: hasZeroValidBatchFailure
          ? 'ai-batch-failed'
          : hasAnyFailure
            ? 'partial-success'
            : '',
        source:
          validCount > 0
            ? 'ai-stock-signals-batched'
            : hasZeroValidBatchFailure
              ? 'ai-batch-failed'
              : initialStockSignalResult?.meta?.source,
        parseError:
          rejectedReasons.slice(0, 3).join(' | ') ||
          initialStockSignalResult?.meta?.parseError ||
          null,
        ...(failedCodes.length > 0 ? { failedCodes } : {}),
        ...(rejectedReasons.length > 0 ? { rejectedCount: rejectedReasons.length } : {}),
        ...convictionFields,
        ...(hasZeroValidBatchFailure
          ? {
              reason: STOCK_SIGNAL_SEMANTIC_FAILURE_REASON,
              failureReason: STOCK_SIGNAL_SEMANTIC_FAILURE_DETAIL,
            }
          : {}),
      },
    },
    traces,
  }
}

function createAiError(error) {
  return {
    message: String(error?.message || error || '').slice(0, 200),
    status: Number(error?.status) || null,
    code: String(error?.code || '').trim() || null,
  }
}

function buildAnalysisTrace({
  startedAt,
  aiResult = null,
  stockSignalTraces = [],
  error = null,
  steps = {},
} = {}) {
  const finishedAt = Date.now()
  return {
    startedAt,
    finishedAt,
    totalMs: Math.max(0, finishedAt - startedAt),
    main: {
      model: String(aiResult?.model || aiResult?.providerModel || '').slice(0, 80),
      endpointClass: 'sync',
      mode: 'primary',
      durationMs: Math.max(0, finishedAt - startedAt),
      timeoutMs: ANALYZE_REQUEST_TIMEOUT_MS,
      firstDeltaMs: 0,
      errorClass: error ? 'unknown' : null,
      rawSafeLength: String(aiResult?.rawText || '').length,
      ...(error ? { errorMessage: String(error?.message || error).slice(0, 160) } : {}),
    },
    batches: stockSignalTraces,
    steps: {
      promptBuild: {
        mainChars: 0,
        blindChars: 0,
        fallbackChars: 0,
      },
      ...steps,
    },
  }
}

export async function generateDailyAnalysisForPortfolio(
  portfolioId,
  {
    now = new Date(),
    origin = 'http://127.0.0.1:3002',
    [trustedRevenueOrigin]: trustedOrigin,
    storage = {},
    history = [],
    portfolios = [],
    fetchImpl = fetch,
    loadMarketQuotes = loadMarketQuotesViaApi,
    loadMarketContext = loadMarketContextViaApi,
    requestAnalyze = (requestBody, options = {}) =>
      requestAnalyzeViaInternalApi(requestBody, { origin, fetchImpl, ...options }),
    saveReport = saveAnalysisHistoryReport,
    fetchDossierData = fetchDailyConfirmationDossier,
    fetchMonthlyDossierData = fetchMonthlyAvailabilityDossier,
    fetchMonthlyRevenueMultiSource = fetchMonthlyRevenueMultiSourceDefault,
    hydrationTimeoutMs = DAILY_FINMIND_HYDRATION_TIMEOUT_MS,
    logger = console,
  } = {}
) {
  if (portfolioId !== OWNER_PORTFOLIO_ID) {
    return { portfolioId, status: 'skipped', reason: 'unsupported_portfolio_storage' }
  }

  const dateSlash = toSlashDate(now)
  const todayReport = findTodayReport(history, dateSlash)
  // Treat today's report as "already generated" (skip the rerun) ONLY when it is USABLE output — whitelisting
  // known-good statuses, consistent with resolveGenerateCronOutcome. Succeeded/partial are usable; a legacy
  // report predating the analysisStatus field (null/undefined) is trusted as usable. A 'pending' report (empty
  // AI 200), a 'failed' report (handled by the retry path below), or any UNKNOWN/unexpected status is NOT
  // trusted — skipping it here would let resolveGenerateCronOutcome count already_generated as current output
  // (stale-green) and leave the report stuck; instead we re-generate it and the marker honestly reflects the
  // fresh outcome.
  const existingStatus = todayReport?.analysisStatus
  const existingIsUsable =
    existingStatus == null || existingStatus === 'succeeded' || existingStatus === 'partial'
  if (todayReport && existingIsUsable) {
    return {
      portfolioId,
      status: 'skipped',
      reason: 'already_generated',
      reportId: todayReport.id || null,
    }
  }
  const priorRetryCount = clampRetryCount(todayReport?.retryCount)
  if (todayReport?.analysisStatus === 'failed' && priorRetryCount >= MAX_AUTO_RETRY_COUNT) {
    return {
      portfolioId,
      status: 'skipped',
      reason: 'retry_exhausted',
      reportId: todayReport.id || null,
    }
  }

  const rawHoldings = readPortfolioField(storage, portfolioId, 'holdings-v2') || []
  if (!Array.isArray(rawHoldings) || rawHoldings.length === 0) {
    return { portfolioId, status: 'skipped', reason: 'no_holdings' }
  }

  const quoteState = await loadMarketQuotes(
    rawHoldings.map((holding) => holding?.code),
    { now, origin, fetchImpl, logger }
  )
  const priceMap = quoteState?.quotes || quoteState || {}
  const matchedQuotes = getCachedQuotesForCodes(
    { prices: priceMap },
    rawHoldings.map((item) => item?.code)
  )
  if (Object.keys(matchedQuotes).length === 0) {
    return { portfolioId, status: 'skipped', reason: 'no_price_data' }
  }

  const state = normalizeStoragePortfolioState({
    portfolioId,
    storage,
    priceMap: matchedQuotes,
    history,
    portfolios,
  })
  const todayMarketDate = normalizeMarketDate(dateSlash)
  const finmindHydration = await hydrateDailyDossierFinMind({
    dossierByCode: state.dossierByCode,
    marketDate: todayMarketDate,
    now,
    origin,
    fetchImpl,
    fetchDossierData,
    fetchMonthlyDossierData,
    hydrationTimeoutMs,
  })
  const multiSourceRevenueStats = await hydrateMultiSourceRevenue({
    dossierByCode: state.dossierByCode,
    marketDate: todayMarketDate,
    origin,
    [trustedRevenueOrigin]: trustedOrigin,
    fetchImpl,
    logger,
    fetchMonthlyRevenueMultiSource,
  })
  const fundamentalHydrationStats = mergeFundamentalHydrationStats(
    finmindHydration.fundamentalHydration,
    multiSourceRevenueStats
  )
  const holdings = state.holdings
  const targetHydration = await hydrateDailyDossierTargetPrices({
    dossierByCode: state.dossierByCode,
    holdings,
    today: todayMarketDate,
    logger,
  })
  const changes = buildDailyChanges({
    holdings,
    priceMap: matchedQuotes,
    priceRows: quoteState?.priceRows || {},
    resolveHoldingPrice,
    getHoldingUnrealizedPnl,
    getHoldingReturnPct,
  })
  // Shared tri-state boundary with compressed-mode UI: partial coverage sums only priced rows;
  // all-missing persists null, never a fabricated complete-looking 0.
  const { totalTodayPnl, missingTodayPnlCount, pricedTodayPnlCount } =
    summarizeTodayPnlCoverage(changes)
  const { pendingEvents, eventCorrelations, anomalies, needsReview } = buildDailyEventCollections({
    newsEvents: state.newsEvents,
    defaultNewsEvents: [],
    isClosedEvent,
    changes,
    today: dateSlash,
  })
  const dailyDossiers = buildAnalysisDossiers({
    changes,
    dossierByCode: state.dossierByCode,
  })
  const financialEvidenceByCode = buildDailyFinancialEvidenceMap({
    dossiers: dailyDossiers,
    changes,
    holdings,
    today: todayMarketDate,
  })
  const revenueByCode = new Map(
    dailyDossiers
      .map((dossier) => [String(dossier?.code || '').trim(), dossier?.fundamentals?.revenue])
      .filter(([code, revenue]) => code && revenue && typeof revenue === 'object')
  )
  const injectedKnowledgeIds = collectInjectedKnowledgeIdsFromDossiers(dailyDossiers, {
    getDataAvailability: (dossier) =>
      buildKnowledgeDataAvailability({ finmind: dossier?.finmind || {}, dossier }),
  })
  const injectedKnowledgeItems = collectInjectedKnowledgeItemsFromDossiers(dailyDossiers, {
    getDataAvailability: (dossier) =>
      buildKnowledgeDataAvailability({ finmind: dossier?.finmind || {}, dossier }),
  })
  const confirmationMarketDate = resolveFinMindDailyConfirmationMarketDate(
    dailyDossiers,
    todayMarketDate,
    todayMarketDate
  )
  const finmindConfirmation = summarizeFinMindDailyConfirmation(
    dailyDossiers,
    confirmationMarketDate,
    {
      now,
    }
  )
  const isFinmindConfirmed = Boolean(finmindConfirmation.coreConfirmed)
  const analysisStage = isFinmindConfirmed ? 't1-confirmed' : 't0-preliminary'
  const analysisStageLabel = isFinmindConfirmed ? '資料確認版' : '收盤快版'
  const triggerSource = todayReport?.analysisStatus === 'failed' ? 'auto-retry' : 'cron'
  const analysisVersion = todayReport ? (Number(todayReport.analysisVersion) || 1) + 1 : 1
  const frameworksByStock = buildFrameworks(dailyDossiers)
  const taiwanMarketSignals = buildTaiwanMarketSignals({
    holdings,
    dossiers: dailyDossiers,
    newsEvents: state.newsEvents,
    today: dateSlash,
  })
  const formattedTaiwanMarketSignals = formatTaiwanMarketSignals(taiwanMarketSignals, { now })
  const stockSignalsContractEnabled = isStockSignalsContractEnabled()
  const stockSignalsSource = getStockSignalsSource()
  const stockSignalTargets = stockSignalsContractEnabled
    ? formatStockSignalTargets({ changes, frameworksByStock, taiwanMarketSignals })
    : { text: '', targetCodes: [], meta: { targetCount: changes.length } }
  const historicalAnalogs = Object.fromEntries(
    dailyDossiers.map((dossier) => [
      dossier.code,
      findHistoricalAnalogs(
        { code: dossier.code, name: dossier.name, sector: dossier?.meta?.industry },
        {
          eventType: (Array.isArray(dossier?.events) ? dossier.events : [])[0]?.type || '',
          title:
            (Array.isArray(dossier?.events) ? dossier.events : [])[0]?.title ||
            dossier?.thesis?.summary ||
            '',
          thesis: dossier?.thesis?.summary || '',
          summary: `${dossier?.meta?.strategy || ''} ${dossier?.meta?.industry || ''}`,
        }
      ),
    ])
  )
  const orderedCodes = dailyDossiers
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    .map((dossier) => ({ code: dossier.code, weight: Number(dossier?.position?.value) || 0 }))
    .sort(
      (left, right) =>
        right.weight - left.weight || String(left.code).localeCompare(String(right.code))
    )
    .map((entry) => entry.code)
  const crossPortfolioEvents = buildCrossPortfolioEventMatrix({
    events: state.allPortfolioEvents,
    portfolios: state.portfolios,
    activePortfolioId: portfolioId,
  })
  const historicalEvents = state.newsEvents.filter(isClosedEvent)
  const hits = historicalEvents.filter((event) => event.correct === true).length
  const total = historicalEvents.filter((event) => event.correct !== null).length
  const accuracyDebriefContext = buildAccuracyDebriefContext(history)
  // 台北曆日，不用 UTC——跟 shared-research.js 內部 validate/cutoff 用的「今天」對齊
  // （這支 cron 本來就已經 import 了 formatTaipeiDate，UTC 是 R4 沒對齊留下的殘留，
  // Codex R5 追加指出）。
  const sharedResearchAsOf = formatTaipeiDate(now)
  const sharedResearchPacket = await loadSharedResearchPacket().catch((error) => {
    logger.warn?.('[generate-daily-analysis] shared research packet load failed:', error)
    return { status: 'corrupt', source_sha: null, as_of: null, packet: null }
  })
  const sharedResearchCodes = dailyDossiers.map((dossier) => dossier.code).filter(Boolean)
  // 一次涵蓋當天所有持股的 select——不是逐檔各自選再把文字塞進每檔 dossier text，跟著
  // 整檔一起被 buildBudgetedHoldingSummary 依權重砍掉（小部位持股的 dossier 被砍，
  // 裡面夾帶的共用研究也跟著消失，但 receipt 當時還是照樣記「已選」，回報比實際送到
  // prompt 的內容更樂觀——R2 breakage 3 同款教訓換了個入口，Codex R5 抓到）。改成獨立
  // 一段、獨立 1800 字預算，record_ids/excluded 直接就是真正送進 prompt 的內容，
  // 不用再對帳「選了什麼」跟「送到了什麼」是不是同一份。
  const sharedResearchSelection = selectSharedResearchRecords(sharedResearchPacket, {
    codes: sharedResearchCodes,
    asOf: sharedResearchAsOf,
    maxChars: 1800,
  })
  const sharedResearchReceipts = [
    {
      codes: sharedResearchCodes,
      status: sharedResearchSelection.status,
      source_sha: sharedResearchSelection.source_sha,
      as_of: sharedResearchSelection.as_of,
      record_ids: sharedResearchSelection.record_ids,
      excluded: sharedResearchSelection.excluded || [],
    },
  ]
  const analysisRequestBody = buildDailyAnalysisRequest({
    today: dateSlash,
    prevReviewBlock: buildPreviousPredictionReviewBlock(history?.[0]),
    blindPredBlock: buildBlindPredictionBlock([]),
    totalTodayPnl,
    missingTodayPnlCount,
    pricedTodayPnlCount,
    marketContext: await loadMarketContext({ now, origin, fetchImpl, logger }),
    notesContext: formatPortfolioNotesContext(state.portfolioNotes),
    brainContext: buildBrainContext(state.strategyBrain),
    revContext: buildReversalContext({
      holdings,
      reversalConditions: state.reversalConditions,
    }),
    holdingSummary: buildHoldingPrompt({
      dossiers: dailyDossiers,
      changes,
      now,
    }),
    sharedResearchContext:
      sharedResearchSelection.status === 'ok' ? sharedResearchSelection.text : '',
    coverageContext: buildCoverageContext({ dossiers: dailyDossiers, changes }),
    anomalySummary:
      anomalies.length > 0
        ? anomalies
            // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
            .map((item) => `${item.name} ${Number(item.changePct || 0).toFixed(2)}%`)
            .join(', ')
        : '無',
    eventSummary: pendingEvents
      .map(
        (event) =>
          `[eventId:${event.id}] [${event.date}] ${event.title || event.type || ''} — 狀態:${event.status || ''}`
      )
      .join('\n'),
    crossPortfolioEvents: formatCrossPortfolioEventsForPrompt(crossPortfolioEvents),
    blindPredictions: [],
    predictionHitRate: total > 0 ? `${hits}/${total}` : '',
    taiwanMarketSignals: formattedTaiwanMarketSignals,
    historicalAnalogs: formatHistoricalAnalogsForPrompt(historicalAnalogs, { orderedCodes }),
    riskStatusContext: formatRiskStatusForPrompt(dailyDossiers),
    analysisFrameworkContext: buildFrameworkContext(frameworksByStock, dailyDossiers),
    leaderDimensionsContext: formatLeaderDimensionsForPrompt(frameworksByStock),
    stockSignalTargets: stockSignalTargets.text,
    stockSignalsContractEnabled,
    stockSignalsSource,
    concentrationRiskContext: buildConcentrationRiskContext({ holdings, resolveHoldingPrice }),
    accuracyDebriefContext,
  })
  analysisRequestBody.portfolioId = portfolioId

  let aiResult = null
  let aiInsight = ''
  let aiError = null
  let stockSignalResult = {
    rows: [],
    meta: stockSignalsContractEnabled
      ? {
          ...buildDisabledStockSignalMeta(changes),
          contractEnabled: true,
          source: 'missing-stock-signals-block',
        }
      : buildDisabledStockSignalMeta(changes),
  }
  let stockSignalBatchTraces = []
  const startedAt = Date.now()
  try {
    aiResult = await requestAnalyze(analysisRequestBody)
    aiInsight = stripDailyAnalysisEmbeddedBlocks(aiResult?.rawText || '')
    stockSignalResult = stockSignalsContractEnabled
      ? extractDailyStockSignals(aiResult?.rawText || '', {
          targetRows: changes,
          targetCodes: changes.map((item) => item.code),
          contractEnabled: true,
        })
      : { rows: [], meta: buildDisabledStockSignalMeta(changes) }
    if (stockSignalsContractEnabled && changes.length > 0) {
      const repairRun = await runStockSignalRepairBatches({
        changes,
        dailyDossiers,
        initialStockSignalResult: stockSignalResult,
        today: dateSlash,
        now,
        marketContextText: formattedTaiwanMarketSignals,
        requestAnalyze,
        logger,
      })
      stockSignalResult = repairRun.stockSignalResult
      stockSignalBatchTraces = repairRun.traces
    }
  } catch (error) {
    logger.error?.('[generate-daily-analysis] AI generation failed:', error)
    aiError = createAiError(error)
  }

  const enrichedChanges = stockSignalsContractEnabled
    ? mergeStockSignalsIntoChanges(changes, stockSignalResult.rows)
    : changes
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const stockSignalTargetCount = Number(stockSignalResult?.meta?.targetCount) || 0
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const stockSignalValidCount = Number(stockSignalResult?.meta?.validCount) || 0
  const inferredStatus = inferAnalysisStatus({
    aiInsight,
    aiError,
    stockSignalMeta: stockSignalResult.meta,
  })
  const analysisStatus =
    !aiInsight && aiError && stockSignalTargetCount > 0 && stockSignalValidCount > 0
      ? 'partial'
      : !aiInsight && aiError && stockSignalTargetCount > 0 && stockSignalValidCount === 0
        ? 'failed'
        : inferredStatus
  const isRetry = triggerSource === 'auto-retry'
  const retryCount =
    analysisStatus === 'failed'
      ? Math.min(MAX_AUTO_RETRY_COUNT, priorRetryCount + (isRetry ? 1 : 0))
      : 0
  const report = buildDailyReport({
    today: dateSlash,
    totalTodayPnl,
    missingTodayPnlCount,
    pricedTodayPnlCount,
    changes: enrichedChanges,
    anomalies,
    eventCorrelations,
    needsReview,
    aiInsight,
    aiError,
    eventAssessments: extractDailyEventAssessments(aiResult?.rawText || ''),
    blindPredictions: [],
    predictionScores: calculatePredictionScores([], enrichedChanges),
    brainAudit: createEmptyBrainAudit(),
    injectedKnowledgeIds,
    injectedKnowledgeItems,
    promptEvents: pendingEvents,
    crossPortfolioEvents,
    finmindDataCount: dailyDossiers.reduce((sum, dossier) => {
      const finmind = dossier?.finmind || {}
      return (
        sum +
        [
          'institutional',
          'valuation',
          'margin',
          'revenue',
          'balanceSheet',
          'cashFlow',
          'shareholding',
        ].reduce((count, key) => count + (Array.isArray(finmind[key]) ? finmind[key].length : 0), 0)
      )
    }, 0),
    analysisStage,
    analysisStageLabel,
    analysisStatus,
    analysisVersion,
    rerunReason: todayReport ? (isRetry ? 'auto-retry' : 'cron-rerun') : null,
    finmindConfirmation,
    ritualMode: {
      mode: 'post-close',
      label: '收盤後儀式模式',
      triggerSource,
      status: analysisStage === 't1-confirmed' ? 'confirmed-rerun' : 'primary-pass',
      checklist: ['同步收盤價', '回看今日偏差', '排定明日動作'],
    },
    tomorrowActionCard: extractTomorrowActionCard(aiInsight),
    stockBreakdownRows: buildStockBreakdownRowsFromChanges(
      enrichedChanges,
      stockSignalResult.meta,
      {
        analysisStatus,
        aiError,
        hasInsight: Boolean(aiInsight),
        financialEvidenceByCode,
        revenueByCode,
        targetHydration,
      }
    ),
    stockSignalMeta: stockSignalResult.meta,
    stockSignalBatchTraces,
    accuracyDebriefAudit: auditAccuracyDebriefCompliance(aiInsight || '', accuracyDebriefContext),
    retryCount,
    lastRetryAt: analysisStatus === 'failed' ? Date.now() : null,
    retryable: analysisStatus === 'failed' && retryCount < MAX_AUTO_RETRY_COUNT,
    analysisTrace: buildAnalysisTrace({
      startedAt,
      aiResult,
      stockSignalTraces: stockSignalBatchTraces,
      error: aiError,
      steps: { finmindHydration, targetHydration, fundamentalHydration: fundamentalHydrationStats },
    }),
  })

  report.sharedResearchReceipts = sharedResearchReceipts
  const reportForPersistence =
    analysisStatus === 'failed' ? { ...report, _diagnosticOnly: true } : report
  const normalizedReport = normalizeDailyReportEntry(reportForPersistence)
  await saveReport(normalizedReport)

  return {
    portfolioId,
    status: todayReport?.analysisStatus === 'failed' ? 'retried' : 'generated',
    reason: analysisStatus,
    reportId: normalizedReport.id || null,
    analysisStatus,
    retryCount: normalizedReport.retryCount,
  }
}

async function writeCronSkippedMarker(
  job,
  reason,
  { token, now = new Date(), logger = console } = {}
) {
  const previous = await readLastSuccess(job, null, {
    token,
    accessOverride: 'private',
    logger,
  }).catch(() => null)
  const previousSuccessAt = String(previous?.lastSuccessAt || '').trim() || null
  const payload = {
    job,
    lastSuccessAt: previousSuccessAt || now.toISOString(),
    lastAttemptAt: now.toISOString(),
    lastAttemptStatus: 'success',
    skipped: reason,
    expectedCadence: 'weekday-daily',
  }
  await writeLastSuccess(job, null, payload, { token, accessOverride: 'private', logger })
  return payload
}

export async function generateDailyAnalyses({
  portfolioIds = [],
  now = new Date(),
  origin = 'http://127.0.0.1:3002',
  [trustedRevenueOrigin]: trustedOrigin,
  token = getBlobToken(),
  fetchImpl = fetch,
  listImpl = blobList,
  getImpl = blobGet,
  loadActivePortfolioIdsFn = loadActivePortfolioIds,
  loadHistory = readRecentAnalysisHistory,
  loadLatestSnapshot = loadLatestLocalStorageSnapshot,
  loadFixedData = loadFixedMarketNoteData,
  isTradingDay,
  mode = 'fixed',
  generatePortfolio = generateDailyAnalysisForPortfolio,
  generateFixedPortfolio = generateFixedDailyAnalysisForPortfolio,
  readLastSuccessImpl = readLastSuccess,
  writeLastSuccessImpl = writeLastSuccess,
  logger = console,
} = {}) {
  const requestedPortfolioIds = dedupeStrings(portfolioIds)
  const summary = createSummary(requestedPortfolioIds)
  const marketDate = formatTaipeiDate(now)
  if (!isTradingGenerationDay(now, { isTradingDay })) {
    return recordWholeRunSkip(
      summary,
      getTaipeiClock(now).isWeekend ? 'weekend' : 'market_closed_day',
      { marketDate }
    )
  }
  if (isMarketHoliday(marketDate)) {
    return recordWholeRunSkip(summary, 'market_holiday', { marketDate })
  }

  const previousRunMarker = await readDailyAnalysisRunMarker({
    token,
    readLastSuccessImpl,
    logger,
  })
  if (isConcurrentRunActive(previousRunMarker, now)) {
    return recordWholeRunSkip(summary, 'concurrent_run_detected', {
      marketDate,
      attemptedAt: previousRunMarker?.attemptedAt || previousRunMarker?.lastAttemptAt || null,
    })
  }
  await writeDailyAnalysisAttemptMarker({
    previousMarker: previousRunMarker,
    token,
    now,
    writeLastSuccessImpl,
    logger,
  })

  const resolvedPortfolioIds = await loadActivePortfolioIdsFn({
    requestedPortfolioIds,
    token,
    listImpl,
    fetchImpl,
    origin,
  })
  summary.portfolioIds = resolvedPortfolioIds
  let history = []
  try {
    history = await loadHistory({ now })
  } catch (error) {
    logger.warn?.(
      '[generate-daily-analysis] analysis history load failed; continuing without history',
      {
        error: error?.message || String(error),
        code: error?.code || null,
      }
    )
    history = []
  }
  if (mode === 'fixed') {
    for (const portfolioId of resolvedPortfolioIds) {
      summary.processed += 1
      try {
        const result = await generateFixedPortfolio(portfolioId, {
          now,
          history,
          loadFixedData,
          logger,
        })
        summary.results.push(result)
        recordReason(summary, result.reason)
        if (result.status === 'generated') summary.generated += 1
        else if (result.status === 'retried') summary.retried += 1
        else summary.skipped += 1
        logger.info?.(`[generate-daily-analysis] ${portfolioId} ${result.status}:${result.reason}`)
      } catch (error) {
        if (portfolioId === OWNER_PORTFOLIO_ID && isCorruptHoldingsError(error)) {
          throw error
        }
        const reason = isCorruptHoldingsError(error) ? 'holdings_unreadable' : 'exception'
        const result = {
          portfolioId,
          status: 'failed',
          reason,
          error: error?.message || String(error),
        }
        summary.failed += 1
        summary.results.push(result)
        recordReason(summary, result.reason)
        if (isCorruptHoldingsError(error)) {
          logger.error?.('[generate-daily-analysis] non-owner portfolio failed:', {
            portfolioId,
            errorCode: 'SNAPSHOT_READ_ERROR',
            cause: error,
            failedDate: marketDate,
          })
        } else {
          logger.error?.(`[generate-daily-analysis] ${portfolioId} failed:`, error)
        }
      }
    }
    logger.info?.(`[generate-daily-analysis] summary ${JSON.stringify(summary)}`)
    return summary
  }

  const snapshot = await loadLatestSnapshot({ token, listImpl, getImpl, now, logger })
  if (!snapshot) {
    // The upstream daily-snapshot produced NO snapshot (missing, or a read failure that resolved to null).
    // isLocalStorageSnapshotStale(null) is false, so without this guard the run would silently proceed to an
    // all-empty-holdings no-op and leave a stale-green marker. A missing snapshot is a real upstream outage.
    return recordWholeRunSkip(summary, 'snapshot_unavailable', { marketDate })
  }
  if (isLocalStorageSnapshotStale(snapshot, now)) {
    return recordWholeRunSkip(summary, 'stale_snapshot', {
      marketDate,
      snapshotUploadedAt: snapshot?.uploadedAt || snapshot?.uploaded_at || null,
    })
  }
  const storage = snapshot?.storage || {}
  const portfolios = normalizePortfoliosFromStorage(storage, resolvedPortfolioIds)

  for (const portfolioId of resolvedPortfolioIds) {
    summary.processed += 1
    try {
      const result = await generatePortfolio(portfolioId, {
        now,
        origin,
        [trustedRevenueOrigin]: trustedOrigin,
        token,
        storage,
        history,
        portfolios,
        fetchImpl,
        logger,
      })
      summary.results.push(result)
      recordReason(summary, result.reason)
      if (result.status === 'generated') summary.generated += 1
      else if (result.status === 'retried') summary.retried += 1
      else summary.skipped += 1
      logger.info?.(`[generate-daily-analysis] ${portfolioId} ${result.status}:${result.reason}`)
    } catch (error) {
      const result = {
        portfolioId,
        status: 'failed',
        reason: 'exception',
        error: error?.message || String(error),
      }
      summary.failed += 1
      summary.results.push(result)
      recordReason(summary, result.reason)
      logger.error?.(`[generate-daily-analysis] ${portfolioId} failed:`, error)
    }
  }

  logger.info?.(`[generate-daily-analysis] summary ${JSON.stringify(summary)}`)
  return summary
}

/**
 * Freshness-marker decision (3-state), reason-aware and EXHAUSTIVE over the producer's status/reason enum.
 * Pure so the predicate is unit-testable without the handler's mock graph. Called only for a non-wholeRunSkipped
 * run (whole-run skips are handled at the call site).
 *
 * Why not `generated>0`: summary.generated/retried COUNT AI-failed "diagnostic-only" reports (generatePortfolio
 * returns status:'generated'/'retried' with analysisStatus:'failed'|'pending' even when the AI errored or returned
 * an empty 200). So classify from the per-portfolio results, whitelisting only what is genuinely usable output:
 *   • CURRENT OUTPUT (real) = a generated/retried report whose analysisStatus ∈ {succeeded, partial};
 *                             OR a `skipped/already_generated` (today's report already exists and is non-failed).
 *   • HARD FAILURE          = a thrown exception (status:'failed'); a report whose analysisStatus is NOT good
 *                             (failed | pending | unknown — pending = empty AI 200, unusable per
 *                             dailyReportContract); or a skip that means the run could not produce usable output:
 *                             no_price_data / retry_exhausted / unsupported_portfolio_storage.
 *   • PURE NO-OP            = `skipped/no_holdings` only (empty portfolio, nothing to analyse).
 * Return null (leave the marker) when EVERY portfolio is a pure no_holdings no-op — advancing would mask a
 * snapshot-truncation stale-green; a fresh failure would false-alarm on a legitimately empty portfolio.
 * Otherwise mark FAILURE only when NOTHING real was produced AND at least one hard failure occurred.
 *
 * @param {{ processed?: number, results?: Array<{status?: string, reason?: string, analysisStatus?: string}> }} summary
 * @returns {{ produced: boolean, error: Error | null } | null} null = leave marker (pure no-op)
 */
export function resolveGenerateCronOutcome(summary) {
  const results = Array.isArray(summary?.results) ? summary.results : []
  if (results.length === 0) return { produced: true, error: null }
  const isReport = (result) => result?.status === 'generated' || result?.status === 'retried'
  const GOOD_ANALYSIS = new Set(['succeeded', 'partial'])
  const HARD_SKIP_REASONS = new Set([
    'no_price_data',
    'close_price_not_today',
    'holdings_unreadable',
    'retry_exhausted',
    'unsupported_portfolio_storage',
  ])
  const isCurrentOutput = (result) =>
    (isReport(result) && GOOD_ANALYSIS.has(result?.analysisStatus)) ||
    (result?.status === 'skipped' &&
      (result?.reason === 'already_generated' || result?.reason === 'existing_report_better'))
  const isNoOp = (result) => result?.status === 'skipped' && result?.reason === 'no_holdings'
  const isHardFailure = (result) =>
    result?.status === 'failed' ||
    (isReport(result) && !GOOD_ANALYSIS.has(result?.analysisStatus)) ||
    (result?.status === 'skipped' && HARD_SKIP_REASONS.has(result?.reason))

  // Pure no-op: every portfolio was an empty-holdings skip → leave the marker untouched.
  if (results.every(isNoOp)) return null

  const producedReal = results.some(isCurrentOutput)
  const hardFailure = results.some(isHardFailure)
  const totalFailure = !producedReal && hardFailure
  return {
    produced: !totalFailure,
    // Every processed portfolio pushes exactly one result, so results.length === summary.processed.
    error: totalFailure
      ? new Error(
          `no daily analysis produced (processed ${results.length}, all reports diagnostic-only/empty or upstream failed)`
        )
      : null,
  }
}

function isAuthorized(req) {
  const cronSecret = getCronSecret()
  if (!cronSecret) return false
  return req?.headers?.authorization === `Bearer ${cronSecret}`
}

function parsePortfolioIds(req) {
  const bodyIds = dedupeStrings(req.body?.portfolioIds)
  const queryIds = dedupeStrings(String(req.query?.portfolioIds || '').split(','))
  return bodyIds.length > 0 ? bodyIds : queryIds
}

export default async function handler(req, res) {
  loadLocalEnvIfPresent()

  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')

  if (req.method === 'OPTIONS') return res.status(200).end()
  if (!['GET', 'POST'].includes(req.method)) {
    return res.status(405).json({ error: 'Method not allowed' })
  }
  if (!isAuthorized(req)) return res.status(401).json({ error: 'Unauthorized' })

  try {
    const token = getBlobToken()
    const now = new Date()
    const origin = resolveInternalApiOrigin(req)
    const summary = await generateDailyAnalyses({
      portfolioIds: parsePortfolioIds(req),
      origin,
      [trustedRevenueOrigin]: origin,
      token,
      logger: console,
      now,
    })

    let runFailed = false
    if (token) {
      const wholeRunSkipped =
        summary.processed === 0 &&
        summary.results.length === 1 &&
        summary.results[0]?.status === 'skipped'
      const skipReason = wholeRunSkipped ? summary.results[0]?.reason : ''
      if (wholeRunSkipped) {
        if (skipReason === 'stale_snapshot' || skipReason === 'snapshot_unavailable') {
          runFailed = true
          // A stale OR missing input snapshot means the upstream daily-snapshot cron did NOT produce fresh
          // close data, so this run genuinely cannot generate today's analysis. Mark FAILURE (markCronFailure
          // preserves the previous lastSuccessAt) instead of writeCronSkippedMarker, which would stamp
          // lastAttemptStatus 'success' — and, with no prior marker, INVENT a lastSuccessAt of `now`. That is
          // exactly the stale-green this PR exists to kill.
          await markCronOutcome(CRON_JOB, {
            produced: false,
            error: new Error(
              `upstream daily-snapshot ${skipReason}: cannot generate today's analysis`
            ),
            token,
            access: 'private',
            readLastSuccessImpl: readLastSuccess,
            writeLastSuccessImpl: writeLastSuccess,
            logger: console,
            now,
          })
        } else if (skipReason !== 'concurrent_run_detected') {
          await writeCronSkippedMarker(CRON_JOB, skipReason, {
            token,
            now,
            logger: console,
          })
        }
      } else {
        const cronOutcome = resolveGenerateCronOutcome(summary)
        if (cronOutcome) {
          runFailed = cronOutcome.produced === false
          await markCronOutcome(CRON_JOB, {
            ...cronOutcome,
            token,
            access: 'private',
            readLastSuccessImpl: readLastSuccess,
            writeLastSuccessImpl: writeLastSuccess,
            logger: console,
            now,
          })
        } else {
          // null = pure no_holdings no-op. generateDailyAnalyses already wrote a 'running' ATTEMPT marker at
          // the start, so we MUST write a terminal marker or it stays stuck 'running' — which would read as
          // last_attempt_failed AND make the next run inside the concurrency window abort as
          // concurrent_run_detected. writeCronSkippedMarker sets lastAttemptStatus:'success' (clears running)
          // and preserves the prior lastSuccessAt (an empty portfolio has no fresh data to claim).
          await writeCronSkippedMarker(CRON_JOB, 'no_holdings', { token, now, logger: console })
        }
      }
    }

    // Return non-2xx on a total outage (no real analysis produced, or a stale/missing upstream snapshot) so the
    // systemd `curl -f` runner surfaces it immediately — parity with collect-news.
    return res
      .status(runFailed ? 500 : 200)
      .json({ ok: !runFailed && summary.failed === 0, ...summary })
  } catch (error) {
    console.error('[generate-daily-analysis] handler failed:', error)
    // Exception path must mark FAILURE too — otherwise a thrown handler leaves the prior stale-green
    // marker and server-health reports the cron healthy during a full outage.
    const token = getBlobToken()
    if (token) {
      await markCronOutcome(CRON_JOB, {
        produced: false,
        error,
        token,
        access: 'private',
        readLastSuccessImpl: readLastSuccess,
        writeLastSuccessImpl: writeLastSuccess,
        logger: console,
      }).catch((markError) =>
        console.error('[generate-daily-analysis] markCronFailure failed:', markError)
      )
    }
    return res.status(500).json({ error: error?.message || 'generate daily analysis failed' })
  }
}
