import { captureClientDiagnostic } from '../lib/runtimeLogger.js'
// @arch-page: docs/architecture/pages.md#1-dailypage--daily
// @arch-decisions: 2026-04-11-staged-daily-analysis · 2026-05-13-daily-analysis-state-contract · 2026-05-29-row-kind-required · 2026-05-29-failed-report-tag-not-drop · 2026-05-20-conviction-tier-three-state-contract · 2026-04-18-appshell-state-ownership
// HIGH-RISK SURFACE: this hook owns runDailyAnalysis · 4 serial AI call topology (blind / main streaming / signals repair / fallback brain) · auto-confirm probe · auto-retry · _diagnosticOnly tag write. Changes to trigger sources, fallback async-ness, or stock signal repair flow directly affect staged T0/T1 contract and rowKind enforcement. Read decisions before any control-flow change.
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import {
  OWNER_PORTFOLIO_ID,
  POST_CLOSE_SYNC_MINUTES,
  REPORT_REFRESH_DAILY_LIMIT,
} from '../constants.js'
import { selectDayCloses } from '../lib/dayValuation.js'
import { headlineTargetSession } from '../lib/portfolioHeadlineEnvelope.js'
import { isTradingDay } from '../lib/market.js'
import { API_ENDPOINTS } from '../lib/apiEndpoints.js'
import { summarizeTodayPnlCoverage } from '../lib/dailyPnlAggregate.js'
import { formatHoldingDisplayValue, getHoldingDisplayMetric } from '../lib/holdingDisplayMetrics.js'
import {
  calculateHoldingCostBasis,
  calculateHoldingMarketValue,
  calculateHoldingUnrealizedPnl,
  roundReturnPct,
} from '../lib/holdingMath.js'
import {
  parseFormattedNumber,
  roundDecimal,
  roundForSignedDisplay,
  toNullableNumber,
} from '../lib/numericUtils.js'
import { INSTITUTIONAL_WINDOW_DAYS, sumInstitutionalNetShares } from '../lib/institutionalUnits.js'
import { formatTaipeiClockHHMM, getTaipeiClock } from '../lib/datetime.js'
import { APP_STATUS_MESSAGES } from '../lib/appMessages.js'
import {
  MAX_AUTO_RETRY_COUNT,
  clampRetryCount,
  isRetryEligible,
  resolveNextRetryAt,
} from '../lib/analysisRetry.js'
import { inferAnalysisStatus } from '../lib/analysisStatus.js'
import {
  ANALYZE_EMPTY_TEXT_MESSAGE,
  ANALYZE_REQUEST_TIMEOUT_MS,
  normalizeAnalyzeError,
  requestAnalyzeWithFallback,
} from '../lib/analyzeRequest.js'
import {
  AI_NOT_CONFIGURED_CODE,
  AI_NOT_CONFIGURED_MESSAGE,
  isAiNotConfiguredError,
} from '../lib/safeErrorMessage.js'
import {
  STOCK_SIGNALS_PRIMARY_BATCH_SIZE,
  buildBatchTargetContextLines,
  chunkStockSignalTargets,
} from '../lib/stockSignalsBatch.js'
import {
  STOCK_SIGNAL_SEMANTIC_FAILURE_DETAIL,
  STOCK_SIGNAL_SEMANTIC_FAILURE_REASON,
  runProactiveStockSignalsParallel,
  requestStockSignalsBatchWithSplitFallback,
} from '../lib/stockSignalBatchRunner.js'
import { buildStockSignalConvictionGateFields } from '../lib/stockSignalGate.js'
import {
  FINMIND_CACHE_STALE_MS,
  fetchStockDossierData as defaultFetchStockDossierData,
  fetchStockDossierDataState as defaultFetchStockDossierDataState,
  peekCachedDossierAge,
} from '../lib/dataAdapters/finmindAdapter.js'
import { buildHoldingCoverageContext } from '../lib/dossierUtils.js'
import {
  hasFinMindPromptData,
  FINMIND_PROMPT_DATASET_KEYS,
  FINMIND_DAILY_CONFIRMATION_DATASET_KEYS,
  hydrateDossiersWithFinMind,
  normalizeFinMindStateResult,
  resolveFinMindDailyConfirmationMarketDate,
  summarizeFinMindDailyConfirmation,
} from '../lib/finmindPromptRuntime.js'
import {
  collectInjectedKnowledgeIdsFromDossiers,
  collectInjectedKnowledgeItemsFromDossiers,
} from '../lib/knowledgeBase.js'
import { buildKnowledgeDataAvailability } from '../lib/knowledgeAvailability.js'
import {
  buildCrossPortfolioEventMatrix,
  formatCrossPortfolioEventsForPrompt,
} from '../lib/crossPortfolioEvents.js'
import {
  buildAnalysisDossiers,
  buildBlindPredictionBlock,
  buildDailyFinancialEvidenceMap,
  buildBlindPredictionRequest,
  auditAccuracyDebriefCompliance,
  buildAccuracyDebriefContext,
  buildDailyAnalysisRequest,
  buildConcentrationRiskContext,
  buildDailyChanges,
  buildDailyEventCollections,
  buildDailyReport,
  buildFallbackBrainUpdateRequest,
  buildDisabledStockSignalMeta,
  buildMarketContextFromIndexData,
  buildPreviousPredictionReviewBlock,
  buildStockBreakdownRowsFromChanges,
  calculatePredictionScores,
  extractDailyEventAssessments,
  extractDailyStockSignals,
  extractTomorrowActionCard,
  stripDailyAnalysisEmbeddedBlocks,
  buildTaiwanMarketSignals,
  formatStockSignalTargets,
  formatLeaderDimensionsForPrompt,
  formatTaiwanMarketSignals,
  formatHistoricalAnalogsForPrompt,
  formatRiskStatusForPrompt,
  getStockSignalsSource,
  isStockSignalsContractEnabled,
  mergeStockSignalsIntoChanges,
} from '../lib/dailyAnalysisRuntime.js'
import {
  computeInstitutionalStreak,
  getDominantInstitutionalStreakDays,
} from '../lib/institutionalStreak.js'
import {
  selectAnalysisFramework,
  formatFrameworkSections,
  formatReliabilityContext,
  getBacktestReliability,
} from '../lib/analysisFramework.js'
import { formatPersonaContext, selectPersona, scoreByPersona } from '../lib/personaEngine.js'
import { readEventStream } from '../lib/eventStream.js'
import {
  selectDailyPromptNewsEvents,
  shouldIncludeDailyPromptNewsEvent,
} from '../lib/dailyPromptEventSelector.js'
import {
  buildBudgetedBrainContext,
  buildBudgetedCoverageContext,
  buildBudgetedHoldingSummary,
  formatRecentLessons,
} from '../lib/promptBudget.js'
import { findHistoricalAnalogs } from '../lib/brainRuntime.js'
import { logAnalysisObservation } from '../lib/knowledgeEvolutionRuntime.js'
import {
  normalizeAnalysisHistoryEntries,
  normalizeDailyReportEntry,
  normalizeReportDateKey,
} from '../lib/reportUtils.js'
import { createTrustedPublicError } from '../lib/safeErrorMessage.js'
import {
  buildPersonaMarketSignals,
  prefetchPersonaMAPriceHistory,
  selectHighTierPersonaMAPrefetchCodes,
} from '../lib/personaSignalWiring.js'

function shouldIncludePromptPendingEvent(event) {
  const recordType = String(event?.recordType || '').trim()
  const canonicalSource = String(event?.canonicalSource || '').trim()
  if (recordType !== 'news' && canonicalSource !== 'news-feed') return true
  return shouldIncludeDailyPromptNewsEvent(event)
}

function shouldRunBlindPrediction(triggerSource) {
  if (triggerSource === 'auto-confirm' || triggerSource === 'auto-retry') return true
  if (triggerSource === 'manual') return false
  return true
}

function createDailyAnalysisAbortError(reason = 'Daily analysis run aborted') {
  if (typeof DOMException === 'function') {
    return new DOMException(reason, 'AbortError')
  }
  const error = new Error(reason)
  error.name = 'AbortError'
  return error
}

function isDailyAnalysisAbortError(error) {
  // safe-error-render: internal abort detection · never rendered to UI
  return error?.name === 'AbortError' || /abort/i.test(String(error?.message || ''))
}

export const DAILY_MARKET_INDEX_TIMEOUT_MS = 8_000

function createMarketIndexTimeoutError() {
  const error = new Error('Market index request timed out')
  error.name = 'TimeoutError'
  error.code = 'market_index_timeout'
  return error
}

async function fetchMarketIndexJsonWithDeadline(
  input,
  { timeoutMs = DAILY_MARKET_INDEX_TIMEOUT_MS, signal = null, fetchImpl = globalThis.fetch } = {}
) {
  const requestController = new AbortController()
  let timeoutId = null
  let removeParentAbort = () => {}

  const timeoutPromise = new Promise((_resolve, reject) => {
    timeoutId = setTimeout(() => {
      const error = createMarketIndexTimeoutError()
      requestController.abort(error)
      reject(error)
    }, timeoutMs)
  })

  const parentAbortPromise = signal
    ? new Promise((_resolve, reject) => {
        const abortFromParent = () => {
          const error = signal.reason || createDailyAnalysisAbortError()
          requestController.abort(error)
          reject(error)
        }
        if (signal.aborted) {
          abortFromParent()
          return
        }
        signal.addEventListener('abort', abortFromParent, { once: true })
        removeParentAbort = () => signal.removeEventListener('abort', abortFromParent)
      })
    : null

  const requestPromise = Promise.resolve().then(async () => {
    const response = await fetchImpl(input, { signal: requestController.signal })
    return response.json()
  })

  try {
    return await Promise.race([requestPromise, timeoutPromise, parentAbortPromise].filter(Boolean))
  } finally {
    if (timeoutId != null) clearTimeout(timeoutId)
    removeParentAbort()
  }
}

/**
 * @param {Response} response
 * @param {{onDelta?: (full: string, delta: string) => void, onMeta?: (meta: any) => void}} [options]
 */
async function consumeStreamingAnalyzeResponse(
  response,
  { onDelta = (_full, _delta) => {}, onMeta = (_meta) => {} } = {}
) {
  let fullText = ''

  await readEventStream(response, {
    onEvent: async (event, payload) => {
      if (event === 'meta') {
        onMeta(payload)
        return
      }

      if (event === 'delta') {
        const text = String(payload?.text || '')
        if (!text) return
        fullText += text
        onDelta(fullText, text)
        return
      }

      if (event === 'done') {
        const text = String(payload?.text || '')
        if (text && text.length >= fullText.length) {
          fullText = text
        }
        return
      }

      if (event === 'error') {
        throw new Error(payload?.detail || payload?.error || 'AI 串流分析失敗')
      }
    },
  })

  return fullText || null
}

function normalizeMarketDateKey(value = '') {
  const normalized = String(value || '')
    .trim()
    .replace(/\//g, '-')
    .slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(normalized) ? normalized : ''
}

const AUTO_CONFIRM_PROBE_COOLDOWN_MS = 5 * 60 * 1000
const AUTO_CONFIRM_RETRY_HOUR_TPE = 21
const AUTO_CONFIRM_RETRY_MINUTE_TPE = 30
export const DAILY_FINMIND_HYDRATION_BUDGET_MS = 12_000

async function shouldForceFreshAutoConfirmDossier(code) {
  const cached = await peekCachedDossierAge(code)
  return !cached || cached.ageMs > FINMIND_CACHE_STALE_MS
}

function buildTaipeiDateTimeMs(dateKey, hour, minute) {
  const marketDate = normalizeMarketDateKey(dateKey)
  if (!marketDate) return null

  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const safeHour = String(Math.max(0, Math.min(23, Number(hour) || 0))).padStart(2, '0')
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const safeMinute = String(Math.max(0, Math.min(59, Number(minute) || 0))).padStart(2, '0')
  const timestamp = Date.parse(`${marketDate}T${safeHour}:${safeMinute}:00+08:00`)
  return Number.isFinite(timestamp) ? timestamp : null
}

function collectReportPublishCutoffTimes(report = null) {
  const coverage = Array.isArray(report?.finmindConfirmation?.coverage)
    ? report.finmindConfirmation.coverage
    : []

  return coverage.flatMap((item) =>
    Object.values(item?.datasets || {})
      .map((dataset) => Date.parse(String(dataset?.publishCutoffTpe || '')))
      .filter((timestamp) => Number.isFinite(timestamp))
  )
}

function resolveDailyAutoConfirmRetryAt(report = null) {
  const baseCutoff = buildTaipeiDateTimeMs(
    report?.date,
    AUTO_CONFIRM_RETRY_HOUR_TPE,
    AUTO_CONFIRM_RETRY_MINUTE_TPE
  )
  if (baseCutoff == null) return null

  const publishCutoffs = collectReportPublishCutoffTimes(report)
  return Math.max(baseCutoff, ...publishCutoffs)
}

function buildAutoConfirmProbeKey(report = null) {
  return `${normalizeReportDateKey(report?.date)}:v${Math.max(
    1,
    Number(report?.analysisVersion) || 1
  )}`
}

function normalizeDailyAiErrorState(error) {
  const normalized = normalizeAnalyzeError(error)
  const publicMessage =
    error && typeof error === 'object'
      ? String(/** @type {{ publicMessage?: unknown }} */ (error).publicMessage || '').trim()
      : ''
  return publicMessage ? { ...normalized, publicMessage } : normalized
}

function normalizeHydrationCodes(codes = []) {
  return Array.from(
    new Set(
      (Array.isArray(codes) ? codes : []).map((code) => String(code || '').trim()).filter(Boolean)
    )
  )
}

function buildFinMindCoverageByKey(coverageRows, requestedCodes = []) {
  const requestedCount = new Set(normalizeHydrationCodes(requestedCodes)).size

  return Object.fromEntries(
    FINMIND_PROMPT_DATASET_KEYS.map((datasetKey) => {
      const hit = Array.isArray(coverageRows)
        ? coverageRows.reduce(
            (count, row) => (Number(row?.datasets?.[datasetKey]) > 0 ? count + 1 : count),
            0
          )
        : 0
      return [datasetKey, { hit, miss: Math.max(0, requestedCount - hit) }]
    })
  )
}

function buildFinMindHydrationForceFresh(shouldForceFresh = false) {
  const confirmationKeys = new Set(FINMIND_DAILY_CONFIRMATION_DATASET_KEYS)
  return Object.fromEntries(
    FINMIND_PROMPT_DATASET_KEYS.map((datasetKey) => [
      datasetKey,
      confirmationKeys.has(datasetKey) && shouldForceFresh ? 'cache-stale-only' : false,
    ])
  )
}

async function hydrateDossiersWithBudget({
  hydrateDossierFinMind,
  codes,
  dossierByCode,
  timeoutMs,
  ...rest
}) {
  const requestedCodes = normalizeHydrationCodes(codes)
  const explicitSignal = rest?.signal instanceof AbortSignal ? rest.signal : null
  const timeoutSignalController = explicitSignal ? null : new AbortController()
  const hydrationSignal = timeoutSignalController ? timeoutSignalController.signal : explicitSignal
  const timeoutBudget = Number(timeoutMs)
  const budgetMs = explicitSignal
    ? 0
    : Number.isFinite(timeoutBudget) && timeoutBudget > 0
      ? timeoutBudget
      : 0
  const timeoutId = budgetMs
    ? setTimeout(() => {
        if (!hydrationSignal.aborted) {
          hydrationSignal.abort(new DOMException('Hydration timeout', 'AbortError'))
        }
      }, budgetMs)
    : null
  const hydrated = await hydrateDossierFinMind({
    codes: requestedCodes,
    dossierByCode,
    ...rest,
    fetchOptions: {
      ...(rest?.fetchOptions || {}),
      signal: hydrationSignal,
    },
  })
  if (timeoutId) clearTimeout(timeoutId)

  return {
    ...hydrated,
    timedOut: hydrationSignal.aborted,
  }
}

function buildPostCloseRitualMode({
  triggerSource = 'manual',
  analysisStage = 't0-preliminary',
} = {}) {
  return {
    mode: 'post-close',
    label: '收盤後儀式模式',
    triggerSource,
    status: analysisStage === 't1-confirmed' ? 'confirmed-rerun' : 'primary-pass',
    checklist: ['同步收盤價', '回看今日偏差', '排定明日動作'],
  }
}

function formatSignedPercent(value, digits = 2, fallback = '無漲跌資料') {
  const rounded = roundForSignedDisplay(value, digits)
  if (rounded == null) return fallback
  return `${rounded >= 0 ? '+' : ''}${rounded.toFixed(digits)}%`
}

/**
 * Merge one quote into the persisted holding shape without manufacturing cost-derived metrics.
 * This helper is exported so standalone callers/tests exercise the same pre-normalization value
 * that `setHoldings` receives; downstream normalization is not allowed to be the thing that erases
 * a temporary fake 0%.
 *
 * @param {Record<string, any>} holding
 * @param {Record<string, any> | null | undefined} marketPrice
 * @param {(holding: Record<string, any>) => number} [resolveHoldingPrice]
 */
export function mergeDailyQuoteIntoHolding(holding, marketPrice, resolveHoldingPrice = () => 0) {
  if (!marketPrice) return holding
  const price = parseFormattedNumber(marketPrice.price) ?? resolveHoldingPrice(holding)
  const qty = parseFormattedNumber(holding.qty) ?? 0
  const cost = parseFormattedNumber(holding.cost)
  const newValue = roundDecimal(calculateHoldingMarketValue(price, qty), 0) ?? 0
  const rawPnl = cost == null ? null : calculateHoldingUnrealizedPnl(price, qty, cost)
  const newPnl = rawPnl == null ? null : roundDecimal(rawPnl, 0)
  const pctQty = qty > 0 ? qty : 1
  const pctPnl =
    cost != null && cost > 0
      ? qty > 0
        ? rawPnl
        : calculateHoldingUnrealizedPnl(price, pctQty, cost)
      : null
  const newPct =
    cost != null && cost > 0
      ? roundReturnPct(pctPnl, calculateHoldingCostBasis(cost, pctQty))
      : null
  return {
    ...holding,
    price,
    value: newValue,
    pnl: newPnl,
    pct: newPct,
  }
}

function getAnalysisNowMs() {
  return typeof globalThis.performance?.now === 'function'
    ? globalThis.performance.now()
    : Date.now()
}

function toTraceOffsetMs(value, runStartMs) {
  return Math.max(0, Math.round(Number(value) - Number(runStartMs)))
}

function recordTimedStep(traceSteps, key, runStartMs, startNowMs, extra = {}) {
  const endNowMs = getAnalysisNowMs()
  traceSteps[key] = {
    startMs: toTraceOffsetMs(startNowMs, runStartMs),
    endMs: toTraceOffsetMs(endNowMs, runStartMs),
    ms: Math.max(0, Math.round(endNowMs - startNowMs)),
    ...extra,
  }
  return traceSteps[key]
}

function countPromptChars(requestBody = {}) {
  return (
    String(requestBody?.systemPrompt || '').length +
    String(requestBody?.userPrompt || '').length +
    String(requestBody?.prompt || '').length
  )
}

function normalizeAnalyzeMode(mode) {
  return mode === 'stream' ? 'stream' : 'non-stream'
}

function readDailyAiTraceErrorText(error) {
  if (!error) return ''
  if (typeof error !== 'object') return String(error || '').trim()
  return String(
    error.serverMessage || error.publicMessage || error.message || error.name || error.code || ''
  ).trim()
}

function classifyDailyAiTraceError(error) {
  const explicit = String(error?.classification || '')
    .trim()
    .toLowerCase()
  const status = Number(error?.status)
  const code = String(error?.code || '').trim()
  const name = String(error?.name || '').trim()
  const text = `${explicit} ${code} ${name} ${readDailyAiTraceErrorText(error)}`

  if (/stale daily analysis|superseded daily analysis|hook unmounted/i.test(text)) return 'abort'
  if (explicit === 'timeout' || status === 504 || /timeout|timed out|etimedout|逾時/i.test(text)) {
    return 'timeout'
  }
  if (explicit === 'network' || /network|load failed|fetch failed|econnreset/i.test(text)) {
    return 'network'
  }
  if (status >= 500) return 'network'
  if (status === 401 || status === 403 || /auth|forbidden|unauthorized/i.test(text)) return 'auth'
  if (status === 402 || status === 429 || /quota|credit|billing|rate limit/i.test(text)) {
    return 'quota'
  }
  if (/abort/i.test(text)) return 'abort'
  return explicit || 'unknown'
}

function shouldRunStockSignalRepairForMainAiError(error) {
  if (isDailyAnalysisAbortError(error)) {
    const text = readDailyAiTraceErrorText(error)
    if (/stale daily analysis|superseded daily analysis|hook unmounted/i.test(text)) return false
  }
  const errorClass = classifyDailyAiTraceError(error)
  return errorClass === 'timeout' || errorClass === 'network'
}

function normalizeAiTraceEndpointClass(mode) {
  return mode === 'stream' ? 'streaming' : 'sync'
}

function buildDailyAiCallTrace({
  model = '',
  endpointClass = 'sync',
  mode = 'primary',
  durationMs = 0,
  timeoutMs = ANALYZE_REQUEST_TIMEOUT_MS,
  firstDeltaMs = 0,
  error = null,
  rawText = '',
  rawSafeLength = null,
  batchIndex = null,
  attempt = null,
  splitFromBatchIndex = null,
  targetCodes = null,
} = {}) {
  const errorClass = error ? classifyDailyAiTraceError(error) : null
  const safeText = String(rawText || '')
  const resolvedRawSafeLength =
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    rawSafeLength == null ? safeText.length : Math.max(0, Math.round(Number(rawSafeLength) || 0))
  return {
    model: String(model || '').slice(0, 80),
    endpointClass: endpointClass === 'streaming' ? 'streaming' : 'sync',
    mode: mode === 'repair-batch' ? 'repair-batch' : 'primary',
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    durationMs: Math.max(0, Math.round(Number(durationMs) || 0)),
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    timeoutMs: Math.max(0, Math.round(Number(timeoutMs) || 0)),
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    firstDeltaMs: Math.max(0, Math.round(Number(firstDeltaMs) || 0)),
    errorClass,
    rawSafeLength: resolvedRawSafeLength,
    ...(error ? { errorMessage: readDailyAiTraceErrorText(error).slice(0, 160) } : {}),
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    ...(batchIndex == null ? {} : { batchIndex: Number(batchIndex) || 0 }),
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    ...(attempt == null ? {} : { attempt: Number(attempt) || 0 }),
    ...(splitFromBatchIndex == null
      ? {}
      : // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
        { splitFromBatchIndex: Number(splitFromBatchIndex) || 0 }),
    ...(Array.isArray(targetCodes)
      ? { targetCodes: targetCodes.map((code) => String(code || '')).filter(Boolean) }
      : {}),
  }
}

function buildBatchAnalysisCallTrace(trace = {}) {
  return buildDailyAiCallTrace({
    model: trace?.model || '',
    endpointClass: trace?.endpointClass || 'sync',
    mode: 'repair-batch',
    durationMs: trace?.durationMs,
    timeoutMs: trace?.timeoutMs || ANALYZE_REQUEST_TIMEOUT_MS,
    firstDeltaMs: trace?.firstDeltaMs,
    error:
      trace?.errorClass || trace?.errorMessage || trace?.parseError || trace?.reason
        ? {
            classification: trace?.errorClass || null,
            message: trace?.errorMessage || trace?.parseError || trace?.reason || '',
          }
        : null,
    rawSafeLength: trace?.rawSafeLength ?? trace?.rawLength,
    batchIndex: trace?.batchIndex,
    attempt: trace?.attempt,
    splitFromBatchIndex: trace?.splitFromBatchIndex,
    targetCodes: trace?.targetCodes,
  })
}

function buildAnalysisTraceSnapshot({
  runStartEpochMs,
  runStartMs,
  traceSteps,
  promptSizes,
  aiCallTraceState,
  finishedNowMs = getAnalysisNowMs(),
}) {
  const totalMs = Math.max(0, Math.round(finishedNowMs - runStartMs))
  return {
    startedAt: Math.round(runStartEpochMs),
    finishedAt: Math.round(runStartEpochMs + totalMs),
    totalMs,
    main: aiCallTraceState?.main || null,
    batches: Array.isArray(aiCallTraceState?.batches) ? aiCallTraceState.batches.slice(0, 32) : [],
    steps: {
      ...traceSteps,
      promptBuild: {
        blindChars: promptSizes.blindChars || 0,
        mainChars: promptSizes.mainChars || 0,
        fallbackChars: promptSizes.fallbackChars || 0,
      },
    },
    promptSizes: {
      blindChars: promptSizes.blindChars || 0,
      mainChars: promptSizes.mainChars || 0,
      fallbackChars: promptSizes.fallbackChars || 0,
    },
  }
}

/**
 * @param {Record<string, any>} options - 50+ injected dependencies; typed as any
 *   intentionally so default `() => {}` placeholders don't fight call sites that
 *   pass actual setters/data. Runtime has duck-typing guards (typeof checks).
 */
export function useDailyAnalysisWorkflow({
  analyzing = false,
  setAnalyzing = () => {},
  setAnalyzeStep = () => {},
  holdings: allHoldings = [],
  losers: allLosers = [],
  newsEvents = [],
  defaultNewsEvents = [],
  portfolios = [],
  allPortfolioEvents = [],
  dailyReport = null,
  analysisHistory = [],
  strategyBrain = null,
  portfolioNotes = {},
  reversalConditions = {},
  reportRefreshMeta = {},
  todayRefreshKey = '',
  dailyConfirmationMarketDate = '',
  dossierByCode = new Map(),
  fetchStockDossierData = defaultFetchStockDossierData,
  fetchStockDossierDataState = null,
  hydrateDossierFinMind = hydrateDossiersWithFinMind,
  finmindHydrationTimeoutMs = DAILY_FINMIND_HYDRATION_BUDGET_MS,
  activePortfolioId = OWNER_PORTFOLIO_ID,
  // Optional SHARED latest-value ref for the active portfolio. When provided (production wires the
  // app-level ref that setActivePortfolioId updates synchronously at switch-intent), the run guard
  // reads it so a mid-run switch is seen before React commits — closing the enqueue-before-commit
  // cross-write window. Without it (tests / standalone) we fall back to a local layout-effect ref.
  activePortfolioIdRef: sharedActivePortfolioIdRef = null,
  canUseCloud = false,
  getMarketQuotesForCodes = async () => ({}),
  resolveHoldingPrice = () => 0,
  getHoldingUnrealizedPnl = () => 0,
  getHoldingReturnPct = () => 0,
  buildDailyHoldingDossierContext = () => '',
  formatPortfolioNotesContext = () => '',
  formatBrainChecklistsForPrompt = () => '',
  formatBrainRulesForValidationPrompt = () => '',
  normalizeStrategyBrain = (value) => value,
  createEmptyBrainAudit = () => ({ validatedRules: [], staleRules: [], invalidatedRules: [] }),
  ensureBrainAuditCoverage = (brainAudit) => brainAudit,
  enforceTaiwanHardGatesOnBrainAudit = (brainAudit) => brainAudit,
  mergeBrainWithAuditLifecycle = (_rawBrain, currentBrain) => currentBrain,
  appendBrainValidationCases = (prev) => prev,
  normalizeHoldings = (rows) => rows,
  isClosedEvent = () => false,
  toSlashDate = () => new Date().toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' }),
  setDailyReport = () => {},
  setAnalysisHistory = () => {},
  setStrategyBrain = () => {},
  setBrainValidation = () => {},
  setHoldings = () => {},
  setLastUpdate = () => {},
  setSaved = () => {},
  notifySaved = null,
  refreshAnalystReportsRef = { current: async () => false },
  importPause = null,
}) {
  const autoConfirmProbeRef = useRef(new Map())
  const dailyAnalysisRunRef = useRef({ id: 0, controller: null })
  // Latest-value ref for the active portfolio. A mid-run portfolio switch neither aborts the
  // run nor bumps runId, so without this an in-flight run's completion writers (setDailyReport /
  // setAnalysisHistory) would land portfolio A's freshly-computed report into portfolio B's now-
  // active shared state — and usePortfolioPersistence would durably save it under B. isCurrentRun()
  // reads this so those writers no-op the instant the active portfolio changes.
  // Prefer the shared ref (production: synchronously updated at switch-intent) so the guard sees a
  // mid-run switch before React commits. Fall back to a local ref (tests / standalone), updated in a
  // useLayoutEffect (commit-synchronous, tighter than a passive effect) — this fallback still has the
  // enqueue-before-commit window, which only the shared synchronous ref fully closes (Codex #753 R3).
  const localActivePortfolioIdRef = useRef(activePortfolioId)
  useLayoutEffect(() => {
    localActivePortfolioIdRef.current = activePortfolioId
  }, [activePortfolioId])
  const activePortfolioIdRef = sharedActivePortfolioIdRef || localActivePortfolioIdRef
  const effectiveFetchStockDossierDataState =
    typeof fetchStockDossierDataState === 'function'
      ? fetchStockDossierDataState
      : fetchStockDossierData === defaultFetchStockDossierData
        ? defaultFetchStockDossierDataState
        : null
  const fetchStockDossierForFinMindState =
    effectiveFetchStockDossierDataState || fetchStockDossierData

  const emitSaved = useCallback(
    (message, timeout) => {
      if (typeof notifySaved === 'function') {
        notifySaved(message, timeout)
        return
      }
      setSaved(message)
      if (timeout != null) {
        setTimeout(() => setSaved(''), timeout)
      }
    },
    [notifySaved, setSaved]
  )

  const autoRefusedDayRef = useRef(null)
  const autoRetryInFlightRef = useRef(false)
  const runDailyAnalysis = useCallback(
    async ({ triggerSource = 'manual' } = {}) => {
      if (analyzing) return
      const closeClock = getTaipeiClock(new Date())
      const closeDay = headlineTargetSession(closeClock, null, POST_CLOSE_SYNC_MINUTES)
      if (closeDay !== closeClock.marketDate) {
        if (String(triggerSource).startsWith('manual')) {
          emitSaved(
            isTradingDay(closeClock.marketDate)
              ? '今天還沒收盤，13:35 以後再按分析'
              : '今天沒有開市，沒有新的收盤可以分析',
            5000
          )
        }
        return { ok: false, reason: 'session-not-closed' }
      }
      dailyAnalysisRunRef.current.controller?.abort?.(
        createDailyAnalysisAbortError('Superseded daily analysis run')
      )
      const runController = new AbortController()
      // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
      const runId = Number(dailyAnalysisRunRef.current.id || 0) + 1
      // Bind this run to the portfolio it computes for; a switch to another portfolio mid-run must
      // stop the completion writers from cross-writing (see activePortfolioIdRef note above). Capture
      // from the guard ref (its source of truth), not the prop, so capture and comparison agree.
      const runPortfolioId = activePortfolioIdRef.current
      // #1387: the run computes from values captured now (brain, history, report); a backup
      // import that pauses after this capture voids its data writers and cloud saves.
      const runImportEpoch = importPause ? importPause.captureEpoch() : null
      const importCurrent = () => !importPause || importPause.isEpochCurrent(runImportEpoch)
      dailyAnalysisRunRef.current = { id: runId, controller: runController }
      // Two guards. isRunAlive = this run still owns the shared analyzing/step LIFECYCLE (identity +
      // not superseded/aborted). isCurrentRun = identity AND still the active portfolio — the gate for
      // DATA writers (report/history/holdings), so a mid-run switch can't cross-write. Lifecycle
      // cleanup (clearing analyzing/step) must fire on run-end even after a switch, else the
      // switched-to portfolio is stuck with analyzing=true and can't start its own run (Codex #753 R1).
      const isRunAlive = () =>
        dailyAnalysisRunRef.current.id === runId && !runController.signal.aborted
      const isCurrentRun = () =>
        isRunAlive() && activePortfolioIdRef.current === runPortfolioId && importCurrent()
      const ensureCurrentRun = () => {
        if (isCurrentRun()) return
        throw createDailyAnalysisAbortError('Stale daily analysis run')
      }
      const applyIfCurrent = (fn) => {
        if (!isCurrentRun()) return undefined
        return fn()
      }
      const applyIfRunAlive = (fn) => {
        if (!isRunAlive()) return undefined
        return fn()
      }
      const setAnalyzeStepForRun = (...args) => applyIfCurrent(() => setAnalyzeStep(...args))
      const setDailyReportForRun = (...args) => applyIfCurrent(() => setDailyReport(...args))
      const setAnalysisHistoryForRun = (...args) =>
        applyIfCurrent(() => setAnalysisHistory(...args))
      setAnalyzing(true)
      const runStartEpochMs = Date.now()
      const runStartMs = getAnalysisNowMs()
      const traceSteps = {
        aiSignalsRepair: { triggered: false, missingTargets: 0, batches: [], totalMs: 0 },
      }
      const promptSizes = { blindChars: 0, mainChars: 0, fallbackChars: 0 }
      const aiCallTraceState = { main: null, batches: [] }
      let report = null
      let reportForPersistence = null
      let totalTodayPnl = null
      let missingTodayPnlCount = 0
      // SWEEP-41 (missing-price boundary): holdings with a REAL today P&L (see runtime builder).
      let pricedTodayPnlCount = null
      let today = ''
      let aiInsight = null
      let brainAudit = createEmptyBrainAudit()
      let finalBrainForValidation = normalizeStrategyBrain(strategyBrain, { allowEmpty: true })
      let analysisDossiers = []
      const buildCurrentAnalysisTrace = (finishedNowMs = getAnalysisNowMs()) =>
        buildAnalysisTraceSnapshot({
          runStartEpochMs,
          runStartMs,
          traceSteps,
          promptSizes,
          aiCallTraceState,
          finishedNowMs,
        })
      setAnalyzeStepForRun(APP_STATUS_MESSAGES.dailyLoadingMarketCache)
      let clearedStaleAiError = false
      const clearStaleAiErrorOnce = () => {
        if (clearedStaleAiError) return
        clearedStaleAiError = true
        setDailyReportForRun((prev) =>
          prev && typeof prev === 'object' && prev.aiError ? { ...prev, aiError: null } : prev
        )
      }

      // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
      try {
        const codes = allHoldings.map((holding) => holding.code)
        const quoteSyncStartMs = getAnalysisNowMs()
        const rawPriceMap = await getMarketQuotesForCodes(codes)
        recordTimedStep(traceSteps, 'quoteSync', runStartMs, quoteSyncStartMs)
        const closes = selectDayCloses(allHoldings, rawPriceMap, closeDay)
        if (closes.stockCount > 0 && closes.closeCount === 0) {
          applyIfRunAlive(() => setAnalyzing(false))
          applyIfRunAlive(() => setAnalyzeStep(''))
          if (String(triggerSource).startsWith('manual')) {
            emitSaved('今天的收盤價還沒抓到，先按更新再分析', 5000)
          } else {
            autoRefusedDayRef.current = closeDay
          }
          return { ok: false, reason: 'no-session-close' }
        }
        const { priceMap, holdings } = closes
        const losers = allLosers.filter((row) =>
          holdings.some((h) => h.code === row.code && h.price != null)
        )
        const changes = buildDailyChanges({
          holdings,
          priceMap,
          resolveHoldingPrice,
          getHoldingUnrealizedPnl,
          getHoldingReturnPct,
        })

        // Same tri-state contract as the nightly producer and compressed consumer: partial
        // coverage keeps the priced-subset subtotal, while an all-missing non-empty portfolio is
        // null rather than a fabricated +0. Genuine flat rows remain numeric 0.
        const todayPnlSummary = summarizeTodayPnlCoverage(changes)
        totalTodayPnl = todayPnlSummary.totalTodayPnl
        missingTodayPnlCount = todayPnlSummary.missingTodayPnlCount
        pricedTodayPnlCount = todayPnlSummary.pricedTodayPnlCount

        let marketContext = ''
        const indexFetchStartMs = getAnalysisNowMs()
        let indexFetchStatus = 'ok'
        // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
        try {
          const indexData = await fetchMarketIndexJsonWithDeadline(
            `${API_ENDPOINTS.TWSE}?ex_ch=tse_t00.tw|tse_t01.tw`,
            {
              timeoutMs: DAILY_MARKET_INDEX_TIMEOUT_MS,
              signal: runController.signal,
            }
          )
          marketContext = buildMarketContextFromIndexData(indexData)
        } catch (indexError) {
          if (runController.signal.aborted) throw indexError
          indexFetchStatus =
            indexError?.code === 'market_index_timeout'
              ? 'timeout-recoverable'
              : 'unavailable-recoverable'
          console.warn('大盤指數取得失敗（不影響分析）:', indexError)
        } finally {
          recordTimedStep(traceSteps, 'indexFetch', runStartMs, indexFetchStartMs, {
            status: indexFetchStatus,
            timeoutMs: DAILY_MARKET_INDEX_TIMEOUT_MS,
          })
        }

        today = toSlashDate()
        const analysisNow = new Date()
        const todayMarketDate = String(today || '').replace(/\//g, '-')
        const preferredConfirmationMarketDate = normalizeMarketDateKey(closeDay)
        const existingTodayReport = (Array.isArray(analysisHistory) ? analysisHistory : []).find(
          (entry) => normalizeReportDateKey(entry?.date) === normalizeReportDateKey(today)
        )
        const shouldForceFreshFinMind = Boolean(
          existingTodayReport && existingTodayReport.analysisStage !== 't1-confirmed'
        )
        const { pendingEvents, eventCorrelations, anomalies, needsReview } =
          buildDailyEventCollections({
            newsEvents,
            defaultNewsEvents,
            isClosedEvent,
            changes,
            today,
          })

        setAnalyzeStepForRun(APP_STATUS_MESSAGES.dailyPreparingPromptData)
        // Sprint 5 Phase 2 C1 R1 (Codex review fix #3) — outer-scope so
        // both the prompt builder (inner block) and the post-AI audit
        // (also outer block) can reference the same text.
        let accuracyDebriefContextText = ''
        /** @type {{ message: string, status: number | null, code: string | null, publicMessage?: string } | null} */
        let aiError = null
        let eventAssessments = []
        finalBrainForValidation = normalizeStrategyBrain(strategyBrain, { allowEmpty: true })
        let injectedKnowledgeIds = []
        let injectedKnowledgeItems = []
        let promptEvents = []
        let crossPortfolioEvents = []
        let blindPredictions = []
        let finmindDataCount = 0
        let finmindConfirmation = null
        let analysisStage = 't0-preliminary'
        let analysisStageLabel = '收盤快版'
        const stockSignalsContractEnabled = isStockSignalsContractEnabled()
        const stockSignalsSource = getStockSignalsSource()
        const stockSignalsMainEnabled = stockSignalsContractEnabled && stockSignalsSource === 'main'
        const stockSignalsProactiveEnabled =
          stockSignalsContractEnabled && stockSignalsSource === 'proactive'
        /** @type {Array<{batchIndex: number, targetCodes: string[], rawLength: number, hasStockSignalsHeading: boolean, hasJsonFence: boolean, parseError: string | null}>} */
        let stockSignalBatchTraces = []
        let mainAiAttempted = false
        let mainAiCompleted = false
        let runStockSignalRepairBatches = async () => null
        let stockSignalResult = {
          rows: [],
          meta: stockSignalsContractEnabled
            ? {
                ...buildDisabledStockSignalMeta(changes),
                contractEnabled: true,
                source: stockSignalsProactiveEnabled
                  ? 'ai-stock-signals-proactive-pending'
                  : 'missing-stock-signals-block',
              }
            : buildDisabledStockSignalMeta(changes),
        }
        let financialEvidenceByCode = new Map()
        const analysisVersion = existingTodayReport
          ? (existingTodayReport.analysisVersion || 1) + 1
          : 1
        let rerunReason = existingTodayReport ? 'manual-rerun' : null
        let ritualMode = buildPostCloseRitualMode({ triggerSource, analysisStage })

        // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
        try {
          let promptDossierByCode = dossierByCode
          const promptCodes = changes.map((item) => item.code)
          const finmindRequestedCodes = normalizeHydrationCodes(promptCodes)
          let finmindCoverageByCode = []
          let finmindMissingCodes = finmindRequestedCodes.filter((code) => {
            const dossier = dossierByCode?.get?.(code)
            return dossier && !hasFinMindPromptData(dossier.finmind)
          })
          let finmindTimedOut = false
          const finmindHydrationStartMs = getAnalysisNowMs()

          if (promptCodes.length > 0) {
            setAnalyzeStepForRun(
              `整理 FinMind 資料中（FinMind ${Math.max(
                0,
                finmindRequestedCodes.length - finmindMissingCodes.length
              )}/${finmindRequestedCodes.length}）...`
            )
            // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
            try {
              const hydrationController = new AbortController()
              const hydrationTimeoutMs = Number(finmindHydrationTimeoutMs)
              const hydrationTimeoutId =
                Number.isFinite(hydrationTimeoutMs) && hydrationTimeoutMs > 0
                  ? setTimeout(() => {
                      hydrationController.abort(new DOMException('Hydration timeout', 'AbortError'))
                    }, hydrationTimeoutMs)
                  : null

              try {
                const hydrated = await hydrateDossiersWithBudget({
                  hydrateDossierFinMind,
                  codes: promptCodes,
                  dossierByCode,
                  fetchStockDossierData: fetchStockDossierForFinMindState,
                  fetchOptions: {
                    datasetKeys: FINMIND_PROMPT_DATASET_KEYS,
                    forceFresh: buildFinMindHydrationForceFresh(shouldForceFreshFinMind),
                    // Hit the warm server day-cache (cache_ok=1). This is a POST-CLOSE report, so
                    // the publish-window day-cache (last complete trading day) is exactly the right
                    // source; without it the browser daily hydration cold-fetched institutional/
                    // margin per stock (1503 ~13-21s) → 「目標價/外資買賣超 資料補齊中」. The gentle
                    // forceFresh map (never 'unconditional') still governs the client cache layer
                    // and falls through to a live fetch when the day-cache is genuinely incomplete.
                    cacheOk: true,
                  },
                  contextLabel: 'daily-analysis',
                  signal: hydrationController.signal,
                  timeoutMs: finmindHydrationTimeoutMs,
                })
                if (hydrated?.dossierByCode instanceof Map) {
                  promptDossierByCode = hydrated.dossierByCode
                }
                if (Array.isArray(hydrated?.missingCodes)) {
                  finmindMissingCodes = hydrated.missingCodes
                }
                if (Array.isArray(hydrated?.coverage)) {
                  finmindCoverageByCode = hydrated.coverage
                }
                finmindTimedOut = Boolean(hydrated?.timedOut)
                if (hydrated?.timedOut) {
                  console.warn('收盤分析 FinMind prompt hydration 超過時間預算，先產出收盤快版。', {
                    requestedCodes: hydrated.requestedCodes,
                    missingCodes: hydrated.missingCodes,
                    timeoutMs: finmindHydrationTimeoutMs,
                  })
                }
              } finally {
                if (hydrationTimeoutId) {
                  clearTimeout(hydrationTimeoutId)
                }
              }
            } catch (finmindError) {
              console.warn(
                '收盤分析 FinMind prompt hydration 失敗（改用既有 dossier）:',
                finmindError
              )
            }
          }

          const finmindCoverageByKey = buildFinMindCoverageByKey(
            finmindCoverageByCode,
            finmindRequestedCodes
          )
          recordTimedStep(traceSteps, 'finmindHydration', runStartMs, finmindHydrationStartMs, {
            requestedCodes: finmindRequestedCodes.length,
            missingCodes: finmindMissingCodes.length,
            timedOut: finmindTimedOut,
            datasets: {
              requested: finmindRequestedCodes,
              missing: finmindMissingCodes,
              coverage: finmindCoverageByKey,
            },
          })

          const dailyDossiers = buildAnalysisDossiers({
            changes,
            dossierByCode: promptDossierByCode,
          })
          analysisDossiers = dailyDossiers
          financialEvidenceByCode = buildDailyFinancialEvidenceMap({
            dossiers: dailyDossiers,
            changes,
            holdings,
            today: todayMarketDate,
          })
          injectedKnowledgeIds = collectInjectedKnowledgeIdsFromDossiers(dailyDossiers, {
            getDataAvailability: (dossier) =>
              buildKnowledgeDataAvailability({
                finmind: dossier?.finmind || {},
                dossier,
              }),
          })
          injectedKnowledgeItems = collectInjectedKnowledgeItemsFromDossiers(dailyDossiers, {
            getDataAvailability: (dossier) =>
              buildKnowledgeDataAvailability({
                finmind: dossier?.finmind || {},
                dossier,
              }),
          })
          crossPortfolioEvents = buildCrossPortfolioEventMatrix({
            events: allPortfolioEvents,
            portfolios,
            activePortfolioId,
          })
          const confirmationMarketDate = resolveFinMindDailyConfirmationMarketDate(
            dailyDossiers,
            preferredConfirmationMarketDate,
            todayMarketDate
          )
          finmindConfirmation = summarizeFinMindDailyConfirmation(
            dailyDossiers,
            confirmationMarketDate
          )
          const isFinmindConfirmed = Boolean(finmindConfirmation.coreConfirmed)
          analysisStage = isFinmindConfirmed ? 't1-confirmed' : 't0-preliminary'
          analysisStageLabel = isFinmindConfirmed ? '資料確認版' : '收盤快版'
          rerunReason = !existingTodayReport
            ? null
            : isFinmindConfirmed && existingTodayReport.analysisStage === 't0-preliminary'
              ? triggerSource === 'auto-confirm'
                ? 'finmind-auto-confirmed'
                : 'finmind-confirmed'
              : 'manual-rerun'
          ritualMode = buildPostCloseRitualMode({ triggerSource, analysisStage })

          // Calculate FinMind data count across all dossiers
          finmindDataCount = dailyDossiers.reduce((sum, dossier) => {
            const finmind = dossier?.finmind
            if (!finmind) return sum
            let count = 0
            if (Array.isArray(finmind.institutional)) count += finmind.institutional.length
            if (Array.isArray(finmind.valuation)) count += finmind.valuation.length
            if (Array.isArray(finmind.margin)) count += finmind.margin.length
            if (Array.isArray(finmind.revenue)) count += finmind.revenue.length
            if (Array.isArray(finmind.balanceSheet)) count += finmind.balanceSheet.length
            if (Array.isArray(finmind.cashFlow)) count += finmind.cashFlow.length
            if (Array.isArray(finmind.shareholding)) count += finmind.shareholding.length
            return sum + count
          }, 0)

          // ── 分群提速：高可信度股票走量化快掃，不送 AI ──
          const highTierQuickScan = []
          const aiAnalysisDossiers = []
          const highTierReliabilityByCode = new Map()
          const getReliabilityForQuickScan = (code) => {
            const key = String(code || '')
            if (!highTierReliabilityByCode.has(key)) {
              highTierReliabilityByCode.set(key, getBacktestReliability(key))
            }
            return highTierReliabilityByCode.get(key)
          }
          const highTierQuickScanCodes = selectHighTierPersonaMAPrefetchCodes(
            dailyDossiers,
            getReliabilityForQuickScan
          )
          const personaMAPriceHistoryByCode =
            await prefetchPersonaMAPriceHistory(highTierQuickScanCodes)

          dailyDossiers.forEach((dossier) => {
            const change = changes.find((item) => item.code === dossier.code)
            const reliability = getReliabilityForQuickScan(dossier.code)
            const persona = selectPersona(dossier?.stockMeta || dossier?.meta || {})

            if (reliability.tier === 'high') {
              // 高可信度：量化打分，不送 AI
              const fm = dossier?.finmind || {}
              const latestRevenue = fm.revenue?.[0]
              const latestValuation = fm.valuation?.[0]
              const latestBalance = fm.balanceSheet?.[0]
              const institutionalRows = fm.institutional || []
              const foreignSum = sumInstitutionalNetShares(
                institutionalRows,
                'foreign',
                INSTITUTIONAL_WINDOW_DAYS
              )
              const trustSum = sumInstitutionalNetShares(
                institutionalRows,
                'investment',
                INSTITUTIONAL_WINDOW_DAYS
              )
              const institutionalStreak = computeInstitutionalStreak(fm.institutional || [])
              const marginArr = fm.margin || []
              // Audit Phase 2A R2 (Codex P1 #4) — `marginBalance || 0`
              // accepted boolean `true → 1` and collapsed `null` (no
              // data) into `0`. Route both endpoints through
              // `toNullableNumber`; only compute delta when BOTH days
              // have real numbers (null marginBalance is no-op, not 0).
              const latestMarginBalance = toNullableNumber(marginArr[0]?.marginBalance)
              const previousMarginBalance = toNullableNumber(marginArr[1]?.marginBalance)
              const marginDelta =
                marginArr.length > 1 && latestMarginBalance != null && previousMarginBalance != null
                  ? latestMarginBalance - previousMarginBalance
                  : null // ROOT-A: unknown, not 0 (personaEngine compares > 0, so null≡0 here;
              // null keeps the contract honest for any future consumer / `?? 'NA'` formatter).
              // Codex R4 persona-adj IMPL - MA basis='adjusted close'.
              // TaiwanStockPriceAdj is back-adjusted to the latest raw-price
              // scale, so raw current quote can be compared to adjusted MA
              // while ex-dividend gaps are removed from the lookback window.
              const personaMarketSignals = buildPersonaMarketSignals({
                code: dossier.code,
                price: change?.price,
                priceHistory: personaMAPriceHistoryByCode.get(String(dossier.code)),
                pendingEvents,
                today,
              })

              const signals = {
                // SWEEP-45: preserve null for a missing today change (matches the marginBalance
                // ROOT-A pattern below). personaEngine currently reads the separate sign-only
                // `priceChange` field, but a fabricated 0 here would mislead any future consumer.
                changePct: change?.changePct ?? null,
                // A missing quote/position price is unknown, not a real zero. Preserve an explicit
                // 0 so malformed upstream data remains observable instead of silently falling
                // through; only absence falls back to the dossier and ultimately null.
                price: change?.price ?? dossier?.position?.price ?? null,
                cost: dossier?.position?.cost ?? null,
                qty: dossier?.position?.qty || 0,
                // ROOT-A: missing daily P&L is not a flat day. Keep a genuine 0, but preserve
                // missing quote/delta data as null. personaEngine does not currently score this
                // field; retaining the honest contract protects downstream/future consumers.
                todayPnl: change?.todayPnl ?? null,
                // Audit Phase 1 R8 (Codex R7 P1) — preserve `null` for
                // FinMind metrics where missing data is semantically
                // distinct from a real zero. The previous `Number(x) || 0`
                // turned unpublished pbr/roe/debtRatio/per/YoY/MoM into
                // `0`, which `personaEngine.js:345` then used to emit
                // false "PBR低估+ROE佳" verdicts when only ROE was
                // present. Pass nullable; personaEngine must require
                // `value != null` before applying valuation rules.
                revenueYoY: toNullableNumber(latestRevenue?.revenueYoY),
                revenueMoM: toNullableNumber(latestRevenue?.revenueMoM),
                // 法人
                foreignBuy: foreignSum,
                trustBuy: trustSum,
                foreignShort5d: foreignSum,
                institutionalStreakDays: getDominantInstitutionalStreakDays(institutionalStreak),
                foreignStreakDays: institutionalStreak.foreignStreakDays,
                trustStreakDays: institutionalStreak.trustStreakDays,
                dealerStreakDays: institutionalStreak.dealerStreakDays,
                // 估值
                per: toNullableNumber(latestValuation?.per),
                pbr: toNullableNumber(latestValuation?.pbr),
                // 融資
                marginDelta,
                // null = no quote today (honest), not a fabricated flat 0. The sole consumer
                // (personaEngine `priceChange < 0`) is sign-only so null and 0 behave identically
                // today, but `toNullableNumber` keeps it honest + future-proof if a magnitude
                // threshold is ever added (deep-scan R2 Number(null) sweep / Qwen verify).
                priceChange: toNullableNumber(change?.changePct),
                // 財務
                debtRatio: toNullableNumber(latestBalance?.debtRatio),
                roe: toNullableNumber(latestBalance?.roe),
                ...personaMarketSignals,
                asOfDate: todayMarketDate,
              }
              const result = scoreByPersona(persona, signals)
              highTierQuickScan.push({
                code: dossier.code,
                name: dossier.name,
                persona: persona.label,
                reliability: reliability.rate,
                score: result.score,
                verdict: result.verdict,
                reasons: result.reasons,
              })
            } else {
              // 中低可信度：送 AI 深度分析
              aiAnalysisDossiers.push(dossier)
            }
          })

          const holdingPromptEntries = aiAnalysisDossiers.map((dossier) => {
            const change = changes.find((item) => item.code === dossier.code)
            return {
              key: dossier.code,
              code: dossier.code,
              name: dossier.name,
              weight:
                Number(dossier?.position?.value) ||
                // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
                Number(change?.price || dossier?.position?.price || 0) *
                  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
                  Number(dossier?.position?.qty || 0),
              text: buildDailyHoldingDossierContext(dossier, change, {
                compact: true,
                now: analysisNow,
              }),
            }
          })
          const holdingSummaryBudget =
            holdingPromptEntries.length > 0
              ? buildBudgetedHoldingSummary(holdingPromptEntries, {
                  maxChars: 2200,
                  maxEntries: 5,
                })
              : { text: '目前沒有持股 dossier。', retainedKeys: [] }
          const holdingSummary = holdingSummaryBudget.text
          const retainedCoverageEntries = aiAnalysisDossiers
            .filter(
              (dossier) =>
                holdingPromptEntries.length > 0 &&
                holdingSummaryBudget.retainedKeys.includes(dossier.code)
            )
            .map((dossier) => {
              const change = changes.find((item) => item.code === dossier.code)
              return {
                key: dossier.code,
                code: dossier.code,
                name: dossier.name,
                weight:
                  Number(dossier?.position?.value) ||
                  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
                  Number(change?.price || dossier?.position?.price || 0) *
                    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
                    Number(dossier?.position?.qty || 0),
                text: buildHoldingCoverageContext(dossier),
              }
            })
            .filter((entry) => entry.text)
          const coverageContext =
            retainedCoverageEntries.length > 0
              ? buildBudgetedCoverageContext(retainedCoverageEntries, {
                  maxChars: 700,
                  maxEntries: 4,
                }).text
              : ''

          // 合併手動事件 + 自動事件，注入知識引擎預測
          const promptPendingEvents = pendingEvents.filter(shouldIncludePromptPendingEvent)
          const promptNewsEvents = selectDailyPromptNewsEvents({ newsEvents, defaultNewsEvents })
          promptEvents = [...promptPendingEvents, ...promptNewsEvents]
          const allEvents = [
            ...promptPendingEvents.map((event) => {
              const predLabel =
                event.pred === 'up' ? '看漲' : event.pred === 'down' ? '看跌' : '中性'
              const predSource = event.predSource === 'knowledge-engine' ? '（知識引擎）' : ''
              const predReasons = (event.predReasons || []).join('、')
              return `[eventId:${event.id}] [${event.date}] ${event.title} — 預測:${predLabel}${predSource} ${predReasons ? '因為:' + predReasons : ''} — 狀態:${event.status}`
            }),
            ...promptNewsEvents.map((event) => {
              const predLabel =
                event.pred === 'up'
                  ? '看漲'
                  : event.pred === 'down'
                    ? '看跌'
                    : event.pred === 'flat'
                      ? '持平'
                      : ''
              return `[auto] [${event.date || ''}] ${event.title || event.type || ''} — 來源:${event.source || 'auto'} ${predLabel ? '— 知識引擎預測:' + predLabel : ''}`
            }),
          ]
          const eventSummary = allEvents.join('\n')
          const crossPortfolioEventSummary =
            formatCrossPortfolioEventsForPrompt(crossPortfolioEvents)

          const anomalySummary =
            anomalies.length > 0
              ? anomalies
                  .map((item) => `${item.name} ${formatSignedPercent(item.changePct)}`)
                  .join(', ')
              : '無'

          const brain = strategyBrain
          const notesContext = formatPortfolioNotesContext(portfolioNotes)
          const coachContext =
            activePortfolioId === OWNER_PORTFOLIO_ID && (brain?.coachLessons || []).length > 0
              ? `
跨組合教練教訓：
${brain.coachLessons
  .slice(-5)
  .map((item) => `- [${item.date}] ${item.source || item.sourcePortfolioId}：${item.text}`)
  .join('\n')}
`
              : ''
          const userRules = (brain?.rules || []).filter((rule) => rule?.source === 'user')
          const aiRules = (brain?.rules || []).filter((rule) => rule?.source !== 'user')
          const candidateRules = brain?.candidateRules || []
          const checklistText = formatBrainChecklistsForPrompt(brain?.checklists)

          const fullBrainContext = brain
            ? `
══ 策略大腦（累積知識庫）══
${
  userRules.length > 0
    ? `✅ 已驗證規則（用戶確認）：
${formatBrainRulesForValidationPrompt(userRules, { limit: 8 })}

`
    : ''
}🤖 核心規則（AI/系統整理，confidence ≥ 0.5）：
${formatBrainRulesForValidationPrompt(aiRules, { limit: 10, minConfidence: 0.5 })}

🧪 候選規則（需持續驗證，confidence ≥ 0.5）：
${formatBrainRulesForValidationPrompt(candidateRules, { limit: 6, minConfidence: 0.5 })}

📋 決策檢查表：
${checklistText}

⚠️ 今日任務不是盲目沿用規則，而是先驗證這些規則今天是否仍成立；只有當現有規則無法解釋今日表現時，才新增少量候選規則。
⚠️ 注意：AI 建議規則可能存在確認偏差，不要因為「策略大腦這樣說」就不加質疑地套用。
⚠️ 驗證規則時，要盡量對照過往台股相似案例；若結果失準，需分清楚是規則失準，還是個股 / 流動性 / 市場節奏差異。

歷史教訓：
${(brain.lessons || [])
  .slice(-10)
  .map((lesson) => `- [${lesson.date}] ${lesson.text}`)
  .join('\n')}

勝率統計：${brain.stats?.hitRate || '尚無'}
常犯錯誤：${(brain.commonMistakes || []).join('、') || '尚無'}
${coachContext}
══════════════════════════`
            : ''
          const brainContext = brain
            ? buildBudgetedBrainContext({
                fullText: fullBrainContext,
                userRulesText: formatBrainRulesForValidationPrompt(userRules, { limit: 6 }),
                recentLessonsText: formatRecentLessons(brain.lessons || [], { limit: 3 }),
                maxChars: 1000,
              }).text
            : ''

          const revContext =
            losers.length > 0
              ? `
反轉追蹤持股：
${losers
  .map((holding) => {
    const reversal = (reversalConditions || {})[holding.code]
    const metric = getHoldingDisplayMetric(holding)
    const pctText = formatHoldingDisplayValue(metric.pct, (pct) => formatSignedPercent(pct))
    return `${holding.name}(${holding.code}) ${pctText} | 反轉條件：${reversal?.signal || '未設定'} | 停損：${reversal?.stopLoss || '未設定'}`
  })
  .join('\n')}`
              : ''

          const shouldRunBlind = shouldRunBlindPrediction(triggerSource)
          if (shouldRunBlind) {
            setAnalyzeStepForRun(APP_STATUS_MESSAGES.dailyBlindPrediction)
            const blindHoldingSummary =
              holdingPromptEntries.length > 0
                ? buildBudgetedHoldingSummary(
                    dailyDossiers.map((dossier) => {
                      const change = changes.find((item) => item.code === dossier.code)
                      return {
                        key: dossier.code,
                        code: dossier.code,
                        name: dossier.name,
                        weight:
                          Number(dossier?.position?.value) ||
                          // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
                          Number(change?.price || dossier?.position?.price || 0) *
                            // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
                            Number(dossier?.position?.qty || 0),
                        text: buildDailyHoldingDossierContext(dossier, change, {
                          blind: true,
                          compact: true,
                          now: analysisNow,
                        }),
                      }
                    }),
                    {
                      maxChars: 1800,
                      maxEntries: 5,
                    }
                  ).text
                : '目前沒有持股 dossier。'

            blindPredictions = []
            const blindRequestBody = buildBlindPredictionRequest({
              today,
              notesContext,
              brainContext,
              blindHoldingSummary,
              eventSummary,
            })
            promptSizes.blindChars = countPromptChars(blindRequestBody)
            const blindAiStartMs = getAnalysisNowMs()
            // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
            try {
              const blindResponse = await fetch(API_ENDPOINTS.ANALYZE, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: runController.signal,
                body: JSON.stringify({
                  ...blindRequestBody,
                  portfolioId: activePortfolioId,
                }),
              })
              const blindData = await blindResponse.json()
              if (blindResponse.ok === false) {
                const blindError = Object.assign(
                  new Error(String(blindData?.error || `HTTP ${blindResponse.status}`)),
                  {
                    status: blindResponse.status,
                    code: blindData?.code || null,
                  }
                )
                if (isAiNotConfiguredError(blindError)) {
                  throw blindError
                }
              } else {
                clearStaleAiErrorOnce()
              }
              const blindText = blindData.content?.[0]?.text || ''
              const jsonMatch =
                blindText.match(/```json\s*([\s\S]*?)```/) || blindText.match(/\[[\s\S]*\]/)
              if (jsonMatch) {
                const parsed = JSON.parse(jsonMatch[1] || jsonMatch[0])
                if (Array.isArray(parsed)) blindPredictions = parsed
              }
            } catch (blindError) {
              if (isAiNotConfiguredError(blindError)) throw blindError
              console.warn('盲測預測失敗（不影響主分析）:', blindError)
            } finally {
              recordTimedStep(traceSteps, 'aiBlind', runStartMs, blindAiStartMs, {
                mode: 'non-stream',
                // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
                maxTokens: Number(blindRequestBody.maxTokens) || 0,
              })
            }
          } else {
            blindPredictions = null
            traceSteps.aiBlind = {
              skipped: true,
              reason: 'manual-rerun',
            }
          }

          const prevReport = (analysisHistory || [])[0]
          const prevReviewBlock = buildPreviousPredictionReviewBlock(prevReport)
          const blindPredBlock = buildBlindPredictionBlock(blindPredictions)

          setAnalyzeStepForRun(APP_STATUS_MESSAGES.dailyAiAnalysis)
          const historicalEvents = (newsEvents || defaultNewsEvents).filter(isClosedEvent)
          const hits = historicalEvents.filter((event) => event.correct === true).length
          const total = historicalEvents.filter((event) => event.correct !== null).length
          const streamStockSignalMeta = {
            ...buildDisabledStockSignalMeta(changes),
            contractEnabled: stockSignalsContractEnabled,
            source: 'stream-preview',
          }
          const streamPreviewBase = {
            id: Date.now(),
            date: today,
            time: formatTaipeiClockHHMM(),
            totalTodayPnl,
            changes,
            stockBreakdownRows: buildStockBreakdownRowsFromChanges(changes, streamStockSignalMeta, {
              financialEvidenceByCode,
            }),
            stockSignalMeta: streamStockSignalMeta,
            anomalies,
            eventCorrelations,
            needsReview,
            blindPredictions,
            injectedKnowledgeIds,
            injectedKnowledgeItems,
            crossPortfolioEvents,
            finmindDataCount,
            analysisStage,
            analysisStageLabel,
            analysisVersion,
            rerunReason,
            finmindConfirmation,
            ritualMode,
          }
          const taiwanMarketSignals = buildTaiwanMarketSignals({
            holdings,
            dossiers: analysisDossiers,
            newsEvents: newsEvents || defaultNewsEvents,
            today,
          })
          const historicalAnalogs = Object.fromEntries(
            analysisDossiers.map((dossier) => [
              dossier.code,
              findHistoricalAnalogs(
                { code: dossier.code, name: dossier.name, sector: dossier?.meta?.industry },
                {
                  eventType: (dossier?.events?.pending || [])[0]?.type || '',
                  title:
                    (dossier?.events?.pending || [])[0]?.title || dossier?.thesis?.summary || '',
                  thesis: dossier?.thesis?.summary || '',
                  summary: `${dossier?.meta?.strategy || ''} ${dossier?.meta?.industry || ''}`,
                }
              ),
            ])
          )
          // Sprint 4 §2 R1 (Codex review) — order analogs by portfolio
          // weight so the「per-stock top 2 × portfolio top 3」 cap
          // actually picks the user's biggest positions, not whatever
          // happens to be first in the dossier array.
          const historicalAnalogOrderedCodes = analysisDossiers
            .map((dossier) => ({
              code: dossier?.code,
              // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
              weight: Number(dossier?.position?.value) || 0,
            }))
            .filter((entry) => entry.code)
            .sort((a, b) => b.weight - a.weight || String(a.code).localeCompare(String(b.code)))
            .map((entry) => entry.code)

          // 為每檔持股選分析框架，組成整體 context
          const frameworksByStock = analysisDossiers.map((dossier) => {
            const meta = dossier?.meta || dossier?.stockMeta || {}
            const stockEvents = (dossier?.events?.pending || []).concat(
              dossier?.events?.tracking || []
            )
            const framework = selectAnalysisFramework(meta, dossier, stockEvents)
            return {
              code: dossier.code,
              name: dossier.name,
              framework,
              leaderDimensions:
                framework?.leaderDimensions || dossier?.classification?.leaderDimensions || null,
            }
          })
          const analysisFrameworkContext = [
            frameworksByStock
              .map(
                ({ code, name, framework }, index) =>
                  `${code} ${name}：${framework.mode}（${framework.reason}）\n${formatFrameworkSections(framework, analysisDossiers[index] || {})}`
              )
              .join('\n\n'),
            '',
            formatReliabilityContext(analysisDossiers),
            '',
            formatPersonaContext(analysisDossiers),
          ].join('\n')
          const stockSignalTargets = stockSignalsContractEnabled
            ? formatStockSignalTargets({
                changes,
                frameworksByStock,
                taiwanMarketSignals,
              })
            : { text: '', targetCodes: [], meta: { targetCount: changes.length } }
          const portfolioRiskSummary = buildConcentrationRiskContext({
            holdings,
            resolveHoldingPrice,
          })
          const formattedTaiwanMarketSignals = formatTaiwanMarketSignals(taiwanMarketSignals, {
            now: analysisNow,
          })

          // Sprint 5 Phase 2 C1 R1 (Codex review fix #3) — assign to the
          // outer-scope var declared above so the post-AI audit can read
          // the same text after this inner block exits.
          accuracyDebriefContextText = buildAccuracyDebriefContext(analysisHistory)
          const analysisRequestBody = buildDailyAnalysisRequest({
            today,
            prevReviewBlock,
            blindPredBlock,
            totalTodayPnl,
            missingTodayPnlCount,
            pricedTodayPnlCount,
            marketContext,
            notesContext,
            brainContext,
            revContext,
            holdingSummary,
            coverageContext,
            anomalySummary,
            eventSummary,
            crossPortfolioEvents: crossPortfolioEventSummary,
            blindPredictions,
            predictionHitRate: total > 0 ? `${hits}/${total}` : '',
            taiwanMarketSignals: formattedTaiwanMarketSignals,
            historicalAnalogs: formatHistoricalAnalogsForPrompt(historicalAnalogs, {
              orderedCodes: historicalAnalogOrderedCodes,
            }),
            riskStatusContext: formatRiskStatusForPrompt(analysisDossiers),
            analysisFrameworkContext,
            leaderDimensionsContext: formatLeaderDimensionsForPrompt(frameworksByStock),
            stockSignalTargets: stockSignalTargets.text,
            stockSignalsContractEnabled,
            stockSignalsSource,
            concentrationRiskContext: portfolioRiskSummary,
            // Sprint 5 Phase 2 C1 — past 7-day wrong predictions injected
            // as `<accuracy_debrief>` so the AI can learn from concrete
            // mistakes rather than just being told a hit-rate number.
            // Returns '' when no wrong predictions in the window, in
            // which case the prompt builder skips the section entirely.
            accuracyDebriefContext: accuracyDebriefContextText,
          })
          analysisRequestBody.portfolioId = activePortfolioId
          promptSizes.mainChars = countPromptChars(analysisRequestBody)

          let proactiveStockSignalsPromise = null
          const dispatchProactiveStockSignals = () => {
            if (
              !stockSignalsProactiveEnabled ||
              proactiveStockSignalsPromise ||
              changes.length === 0
            ) {
              return proactiveStockSignalsPromise
            }
            const dispatchStartMs = getAnalysisNowMs()
            const dossierByCodeForBatch = new Map(
              (analysisDossiers || [])
                .filter((dossier) => dossier?.code)
                .map((dossier) => [String(dossier.code), dossier])
            )
            const frameworkByCode = new Map(
              (frameworksByStock || [])
                .filter((entry) => entry?.code)
                .map((entry) => [String(entry.code), entry])
            )
            const contextLinesByCode = new Map(
              changes
                .filter((change) => change?.code)
                .map((change) => {
                  const code = String(change.code)
                  const dossier = dossierByCodeForBatch.get(code) || null
                  const framework = frameworkByCode.get(code)?.framework || null
                  const persona = selectPersona(dossier?.stockMeta || dossier?.meta || {})
                  const baseContext = buildBatchTargetContextLines({
                    dossier,
                    change,
                    now: analysisNow,
                  })
                  const frameworkLine = framework?.mode
                    ? `框架 ${framework.mode}${framework.reason ? `：${framework.reason}` : ''}`
                    : ''
                  const personaLine = persona?.label ? `人格 ${persona.label}` : ''
                  return [
                    code,
                    [frameworkLine, personaLine, baseContext].filter(Boolean).join('\n'),
                  ]
                })
            )
            traceSteps.aiSignalsProactive = {
              dispatchedAtMs: toTraceOffsetMs(dispatchStartMs, runStartMs),
              parallelDegree: 2,
              aggregateValidCount: 0,
              batches: [],
            }
            setAnalyzeStepForRun(
              `個股 STOCK_SIGNALS 並行分析中（${changes.length} 檔 / concurrency 2）`
            )
            proactiveStockSignalsPromise = runProactiveStockSignalsParallel({
              changes: changes.map((change) => {
                const framework = frameworkByCode.get(String(change.code))?.framework || null
                const dossier = dossierByCodeForBatch.get(String(change.code)) || null
                const persona = selectPersona(dossier?.stockMeta || dossier?.meta || {})
                return {
                  ...change,
                  framework: framework?.mode || '',
                  persona: persona?.label || '',
                }
              }),
              contextLines: contextLinesByCode,
              portfolioRiskSummary,
              signal: runController.signal,
              today,
              marketContextText: formattedTaiwanMarketSignals,
              parallelDegree: 2,
              requestAnalyze: (requestBody, requestOptions = {}) =>
                requestAnalyzeWithFallback({
                  requestBody,
                  signal: requestOptions?.signal || runController.signal,
                  consumeStream: consumeStreamingAnalyzeResponse,
                  onFallback: () => {},
                }),
            }).then((proactiveRun) => {
              if (!isCurrentRun() || proactiveRun?.aborted) return proactiveRun
              traceSteps.aiSignalsProactive = {
                dispatchedAtMs: toTraceOffsetMs(dispatchStartMs, runStartMs),
                parallelDegree: proactiveRun.parallelDegree,
                aggregateValidCount: proactiveRun.aggregateValidCount,
                batches: proactiveRun.batches,
              }
              return proactiveRun
            })
            return proactiveStockSignalsPromise
          }

          runStockSignalRepairBatches = async (
            missingTargets,
            { stepPrefix = '補跑個股 STOCK_SIGNALS' } = {}
          ) => {
            const targets = Array.isArray(missingTargets)
              ? missingTargets.filter((target) => target?.code)
              : []
            traceSteps.aiSignalsRepair = {
              triggered: targets.length > 0,
              missingTargets: targets.length,
              batches: [],
              totalMs: 0,
            }
            if (targets.length === 0) return null

            const repairStartMs = getAnalysisNowMs()
            const dossierByCodeForBatch = new Map(
              (analysisDossiers || [])
                .filter((dossier) => dossier?.code)
                .map((dossier) => [String(dossier.code), dossier])
            )
            const changeByCodeForBatch = new Map(
              changes
                .filter((change) => change?.code)
                .map((change) => [String(change.code), change])
            )
            const enrichedMissingTargets = targets.map((target) => {
              const code = String(target.code)
              const dossier = dossierByCodeForBatch.get(code) || null
              const change = changeByCodeForBatch.get(code) || null
              const contextLines = buildBatchTargetContextLines({
                dossier,
                change,
                now: analysisNow,
              })
              return { ...target, contextLines }
            })
            const batches = chunkStockSignalTargets(
              enrichedMissingTargets,
              STOCK_SIGNALS_PRIMARY_BATCH_SIZE
            )
            setAnalyzeStepForRun(`${stepPrefix}（${targets.length} 檔 / ${batches.length} 批並行）`)
            const marketContextText = formatTaiwanMarketSignals(
              buildTaiwanMarketSignals({
                today: todayMarketDate,
                holdings: changes.map((change) => ({ code: change.code, name: change.name })),
                dossiers: analysisDossiers,
                newsEvents,
              }),
              { now: analysisNow }
            )
            const batchTraces = []
            const repairBatchTimings = []
            let completedRepairBatches = 0
            const settled = await Promise.allSettled(
              batches.map(async (batchTargets, batchIndex) => {
                const batchStartMs = getAnalysisNowMs()
                // eslint-disable-next-line codebase-rules/no-component-trycatch -- instrumentation records rejected batch timing then rethrows
                try {
                  const batchRun = await requestStockSignalsBatchWithSplitFallback({
                    batchTargets,
                    batchIndex,
                    today,
                    marketContextText,
                    requestAnalyze: (requestBody) =>
                      requestAnalyzeWithFallback({
                        requestBody,
                        signal: runController.signal,
                        consumeStream: consumeStreamingAnalyzeResponse,
                        onFallback: () => {},
                      }),
                  })
                  batchTraces.push(...batchRun.traces)
                  const batchRows = Array.isArray(batchRun?.result?.rows)
                    ? batchRun.result.rows
                    : []
                  repairBatchTimings[batchIndex] = {
                    size: batchTargets.length,
                    ms: Math.max(0, Math.round(getAnalysisNowMs() - batchStartMs)),
                    attempts: Array.isArray(batchRun?.traces) ? batchRun.traces.length : 1,
                    succeeded: !batchRun?.failed && batchRows.some((row) => row?.signal),
                  }
                  return batchRun
                } catch (batchError) {
                  repairBatchTimings[batchIndex] = {
                    size: batchTargets.length,
                    ms: Math.max(0, Math.round(getAnalysisNowMs() - batchStartMs)),
                    attempts: 0,
                    succeeded: false,
                  }
                  throw batchError
                } finally {
                  completedRepairBatches += 1
                  setAnalyzeStepForRun(
                    `${stepPrefix}（Batch ${completedRepairBatches}/${batches.length} · ${targets.length} 檔）`
                  )
                }
              })
            )
            traceSteps.aiSignalsRepair = {
              triggered: true,
              missingTargets: targets.length,
              batches: repairBatchTimings.filter(Boolean),
              totalMs: Math.max(0, Math.round(getAnalysisNowMs() - repairStartMs)),
            }
            const mergedByCode = new Map(
              (stockSignalResult.rows || []).map((row) => [String(row.code), row])
            )
            let realAiParsedCount = 0
            let hasBatchFailure = false
            let hasSemanticBatchFailure = false
            const rejectedCodes = []
            const rejectedReasons = []
            settled.forEach((entry, index) => {
              if (entry.status !== 'fulfilled') {
                console.warn('STOCK_SIGNALS batch runner rejected:', entry.reason)
                const reasonCode = entry.reason?.code ?? entry.reason?.message ?? 'unknown'
                const reasonText = String(reasonCode).trim() || 'unknown'
                rejectedReasons.push(reasonText)
                ;(batches[index] || []).forEach((target) => {
                  rejectedCodes.push(String(target?.code || 'unknown'))
                })
                return
              }
              const batchRun = entry.value
              const batchResult = batchRun?.result || {}
              const batchMeta = batchResult?.meta || {}
              // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
              realAiParsedCount += Number(batchMeta?.parsedCount) || 0
              if (
                batchRun?.failed ||
                batchMeta?.source === 'ai-batch-failed' ||
                batchMeta?.status === 'ai-batch-failed'
              ) {
                hasBatchFailure = true
              }
              if (
                batchRun?.reason === STOCK_SIGNAL_SEMANTIC_FAILURE_REASON ||
                batchMeta?.failureReason === STOCK_SIGNAL_SEMANTIC_FAILURE_DETAIL
              ) {
                hasSemanticBatchFailure = true
              }
              ;(batchResult?.rows || []).forEach((row) => {
                if (!row?.code) return
                const existing = mergedByCode.get(String(row.code))
                if (!existing || !existing.signal) {
                  mergedByCode.set(String(row.code), row)
                }
              })
            })
            const mergedRows = changes
              .map((change) => mergedByCode.get(String(change.code)))
              .filter(Boolean)
            const validCount = mergedRows.filter((row) => row?.signal).length
            const failedCount = mergedRows.filter(
              (row) =>
                row?.aiStatus === 'ai-batch-failed' || row?.signalStatus === 'ai-batch-failed'
            ).length
            const failedCodes = Array.from(
              new Set(
                [
                  ...mergedRows
                    .filter(
                      (row) =>
                        row?.aiStatus === 'ai-batch-failed' ||
                        row?.signalStatus === 'ai-batch-failed'
                    )
                    .map((row) => String(row?.code || '').trim()),
                  ...rejectedCodes,
                ].filter(Boolean)
              )
            )
            const rejectedCount = rejectedReasons.length
            const hasAnyFailure = failedCount > 0 || rejectedCount > 0 || hasBatchFailure
            const hasZeroValidBatchFailure = validCount === 0 && hasAnyFailure
            const parseError = batchTraces
              .map((trace) => trace.parseError || trace.reason)
              .concat(rejectedReasons)
              .filter(Boolean)
              .slice(0, 3)
              .join(' | ')
            const convictionFields = buildStockSignalConvictionGateFields(mergedRows)
            stockSignalResult = {
              rows: mergedRows,
              meta: {
                ...stockSignalResult.meta,
                parsedCount: realAiParsedCount,
                validCount,
                missingCount: Math.max(0, changes.length - validCount),
                status: hasZeroValidBatchFailure
                  ? 'ai-batch-failed'
                  : hasAnyFailure
                    ? 'partial-success'
                    : '',
                parseError: parseError || stockSignalResult.meta.parseError || null,
                source:
                  validCount > 0
                    ? 'ai-stock-signals-batched'
                    : hasZeroValidBatchFailure
                      ? 'ai-batch-failed'
                      : stockSignalResult.meta.source,
                ...(failedCodes.length > 0 ? { failedCodes } : {}),
                ...(rejectedCount > 0 ? { rejectedCount } : {}),
                ...(hasSemanticBatchFailure
                  ? { failureReason: STOCK_SIGNAL_SEMANTIC_FAILURE_DETAIL }
                  : {}),
                ...convictionFields,
              },
            }
            stockSignalBatchTraces = batchTraces
            aiCallTraceState.batches = stockSignalBatchTraces.map(buildBatchAnalysisCallTrace)
            return stockSignalResult
          }

          const aiMainStartMs = getAnalysisNowMs()
          let aiMainFirstDeltaMs = null
          let aiMainMode = 'non-stream'
          let aiMainStreamError = false
          let rawInsight = null
          let aiMainResult = null
          let aiMainError = null
          // eslint-disable-next-line codebase-rules/no-component-trycatch -- daily AI call trace must capture main timeout before legacy report persistence
          try {
            mainAiAttempted = true
            const aiMainPromise = requestAnalyzeWithFallback({
              requestBody: analysisRequestBody,
              signal: runController.signal,
              consumeStream: consumeStreamingAnalyzeResponse,
              onMeta: () => {
                clearStaleAiErrorOnce()
                dispatchProactiveStockSignals()
                setAnalyzeStepForRun(APP_STATUS_MESSAGES.dailyAiStreaming)
              },
              onDelta: (fullText) => {
                clearStaleAiErrorOnce()
                dispatchProactiveStockSignals()
                if (aiMainFirstDeltaMs == null) {
                  aiMainFirstDeltaMs = Math.max(0, Math.round(getAnalysisNowMs() - aiMainStartMs))
                }
                const previewInsight = stripDailyAnalysisEmbeddedBlocks(
                  /** @type {string} */ (fullText)
                )
                setDailyReportForRun(
                  normalizeDailyReportEntry({
                    ...streamPreviewBase,
                    analysisTrace: buildCurrentAnalysisTrace(),
                    aiInsight: previewInsight,
                    aiError: null,
                    eventAssessments: [],
                    brainAudit: null,
                    tomorrowActionCard: extractTomorrowActionCard(previewInsight),
                  })
                )
              },
              onFallback: (streamError) => {
                aiMainStreamError = true
                console.warn('收盤分析串流失敗，改走非串流 fallback:', streamError)
                setAnalyzeStepForRun('AI 串流失敗，切換一般模式重試...')
              },
            })
            dispatchProactiveStockSignals()
            aiMainResult = await aiMainPromise
            ensureCurrentRun()
            rawInsight = aiMainResult.rawText
            aiMainMode = normalizeAnalyzeMode(aiMainResult.mode)
            aiMainStreamError = aiMainStreamError || Boolean(aiMainResult.streamError)
            mainAiCompleted = true
          } catch (mainError) {
            aiMainError = mainError
            throw mainError
          } finally {
            const aiMainStep = recordTimedStep(traceSteps, 'aiMain', runStartMs, aiMainStartMs, {
              mode: aiMainMode,
              // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
              maxTokens: Number(analysisRequestBody.maxTokens) || 0,
              firstDeltaMs: aiMainFirstDeltaMs == null ? 0 : aiMainFirstDeltaMs,
              streamError: aiMainStreamError,
            })
            aiCallTraceState.main = buildDailyAiCallTrace({
              model:
                aiMainResult?.model ||
                aiMainResult?.providerModel ||
                analysisRequestBody?.model ||
                '',
              endpointClass: normalizeAiTraceEndpointClass(aiMainMode),
              mode: 'primary',
              durationMs: aiMainStep.ms,
              timeoutMs: ANALYZE_REQUEST_TIMEOUT_MS,
              firstDeltaMs: aiMainFirstDeltaMs == null ? 0 : aiMainFirstDeltaMs,
              error: aiMainError,
              rawText: rawInsight,
            })
          }
          setAnalyzeStepForRun(APP_STATUS_MESSAGES.dailyAiPostProcess)

          if (!rawInsight) {
            aiError = normalizeDailyAiErrorState(
              createTrustedPublicError(ANALYZE_EMPTY_TEXT_MESSAGE)
            )
          } else {
            const displayText = rawInsight
            const stockSignalsParseStartMs = getAnalysisNowMs()
            try {
              eventAssessments = extractDailyEventAssessments(displayText)
              stockSignalResult = stockSignalsMainEnabled
                ? extractDailyStockSignals(displayText, {
                    targetRows: changes,
                    targetCodes: changes.map((item) => item.code),
                    contractEnabled: true,
                  })
                : stockSignalsProactiveEnabled
                  ? {
                      rows: [],
                      meta: {
                        ...buildDisabledStockSignalMeta(changes),
                        contractEnabled: true,
                        source: 'ai-stock-signals-proactive-pending',
                      },
                    }
                  : { rows: [], meta: buildDisabledStockSignalMeta(changes) }
            } finally {
              recordTimedStep(traceSteps, 'stockSignalsParse', runStartMs, stockSignalsParseStartMs)
            }

            if (stockSignalsProactiveEnabled && changes.length > 0) {
              const proactivePromise =
                proactiveStockSignalsPromise || dispatchProactiveStockSignals()
              const proactiveRun = proactivePromise ? await proactivePromise : null
              ensureCurrentRun()
              if (proactiveRun?.result && !proactiveRun.aborted) {
                stockSignalResult = proactiveRun.result
                stockSignalBatchTraces = proactiveRun.traces || []
                aiCallTraceState.batches = stockSignalBatchTraces.map(buildBatchAnalysisCallTrace)
              }
            }

            if (stockSignalsMainEnabled && changes.length > 0) {
              const validCodes = new Set(
                (stockSignalResult.rows || [])
                  .filter((row) => row?.signal)
                  .map((row) => String(row.code))
              )
              const missingTargets = changes.filter(
                (change) => change?.code && !validCodes.has(String(change.code))
              )
              await runStockSignalRepairBatches(missingTargets)
            }

            aiInsight = stripDailyAnalysisEmbeddedBlocks(displayText)
          }

          // 附加量化快掃結果（高可信度股票不送 AI，直接打分）
          if (highTierQuickScan.length > 0) {
            const quickScanText = highTierQuickScan
              .map(
                (item) =>
                  // SWEEP-45: guard the reliability % — an untabled stock now has rate:null, and
                  // `${null}%` would print "回測準確度 null%". (Currently only tabled high-tier stocks
                  // reach here, but this keeps it honest if that ever changes.)
                  `**${item.code} ${item.name}**（${item.persona}，${typeof item.reliability === 'number' ? `回測準確度 ${item.reliability}%` : '無回測資料'}）\n` +
                  `- 判定：${item.verdict}（分數 ${item.score}）\n` +
                  `- 依據：${item.reasons.join('、') || '無特殊訊號'}`
              )
              .join('\n\n')
            aiInsight =
              (aiInsight || '') +
              '\n\n---\n\n## 📊 量化快掃（高可信度持股，不經 AI）\n\n' +
              quickScanText
          }
        } catch (analysisError) {
          aiError = normalizeDailyAiErrorState(analysisError)
          if (isAiNotConfiguredError(analysisError)) {
            applyIfRunAlive(() => setAnalyzing(false))
            applyIfRunAlive(() => setAnalyzeStep(''))
            applyIfCurrent(() => emitSaved(AI_NOT_CONFIGURED_MESSAGE, 5000))
            return {
              ok: false,
              reason: AI_NOT_CONFIGURED_CODE,
              error: aiError,
            }
          }
          if (
            mainAiAttempted &&
            !mainAiCompleted &&
            shouldRunStockSignalRepairForMainAiError(analysisError) &&
            stockSignalsMainEnabled &&
            changes.length > 0
          ) {
            // eslint-disable-next-line codebase-rules/no-component-trycatch -- decoupled repair failure must not hide the original main AI timeout
            try {
              await runStockSignalRepairBatches(changes, {
                stepPrefix: '主分析逾時，補跑個股 STOCK_SIGNALS',
              })
            } catch (repairError) {
              console.warn('主分析失敗後補跑 STOCK_SIGNALS 也失敗:', repairError)
            }
          }
        }

        const enrichedChanges = stockSignalsContractEnabled
          ? mergeStockSignalsIntoChanges(changes, stockSignalResult.rows)
          : changes
        const inferredAnalysisStatus = inferAnalysisStatus({
          aiInsight,
          aiError,
          stockSignalMeta: stockSignalResult.meta,
        })
        // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
        const stockSignalTargetCount = Number(stockSignalResult?.meta?.targetCount) || 0
        // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
        const stockSignalValidCount = Number(stockSignalResult?.meta?.validCount) || 0
        const analysisStatus =
          !aiInsight && aiError && stockSignalTargetCount > 0 && stockSignalValidCount > 0
            ? 'partial'
            : !aiInsight && aiError && stockSignalTargetCount > 0 && stockSignalValidCount === 0
              ? 'failed'
              : inferredAnalysisStatus
        const stockBreakdownRows = buildStockBreakdownRowsFromChanges(
          enrichedChanges,
          stockSignalResult.meta,
          {
            analysisStatus,
            aiError,
            hasInsight: Boolean(aiInsight),
            financialEvidenceByCode,
          }
        )
        const predictionScores = calculatePredictionScores(blindPredictions, enrichedChanges)
        const tomorrowActionCard = extractTomorrowActionCard(aiInsight)
        // Sprint 5 Phase 2 C1 R1 (Codex review fix #3) — audit whether the
        // AI actually cited any debrief item. Saved on the report so UI /
        // print renderer / Claude follow-up review can detect "AI was
        // given the debrief but ignored the instruction".
        const accuracyDebriefAudit = auditAccuracyDebriefCompliance(
          aiInsight || '',
          accuracyDebriefContextText
        )
        const isAutoRetry = triggerSource === 'auto-retry'
        const isManualRetry =
          triggerSource === 'manual-retry' ||
          (triggerSource === 'manual' && existingTodayReport?.analysisStatus === 'failed')
        const isRetry = isAutoRetry || isManualRetry
        const priorRetryCount = clampRetryCount(existingTodayReport?.retryCount)
        const nextRetryCount =
          analysisStatus === 'failed'
            ? Math.min(MAX_AUTO_RETRY_COUNT, priorRetryCount + (isRetry ? 1 : 0))
            : 0
        const nextLastRetryAt = analysisStatus === 'failed' ? Date.now() : null
        const nextRetryable = analysisStatus === 'failed' && nextRetryCount < MAX_AUTO_RETRY_COUNT
        report = buildDailyReport({
          today,
          totalTodayPnl,
          missingTodayPnlCount,
          pricedTodayPnlCount,
          changes: enrichedChanges,
          anomalies,
          eventCorrelations,
          needsReview,
          aiInsight,
          aiError,
          eventAssessments,
          blindPredictions,
          predictionScores,
          brainAudit,
          injectedKnowledgeIds,
          injectedKnowledgeItems,
          promptEvents,
          crossPortfolioEvents,
          finmindDataCount,
          analysisStage,
          analysisStageLabel,
          analysisStatus,
          analysisVersion,
          rerunReason,
          finmindConfirmation,
          ritualMode,
          tomorrowActionCard,
          stockBreakdownRows,
          stockSignalMeta: stockSignalResult.meta,
          stockSignalBatchTraces,
          accuracyDebriefAudit,
          retryCount: nextRetryCount,
          lastRetryAt: nextLastRetryAt,
          retryable: nextRetryable,
          analysisTrace: buildCurrentAnalysisTrace(),
        })

        reportForPersistence =
          analysisStatus === 'failed' ? { ...report, _diagnosticOnly: true } : report

        const persistenceStartMs = getAnalysisNowMs()
        setDailyReportForRun(normalizeDailyReportEntry(reportForPersistence))
        setAnalysisHistoryForRun((prev) =>
          normalizeAnalysisHistoryEntries([reportForPersistence, ...(prev || [])])
        )
        ;(analysisDossiers || []).forEach((dossier) => {
          logAnalysisObservation({
            ruleIds: injectedKnowledgeIds,
            stockCode: dossier?.code,
            date: today,
            outcome: aiError ? 'negative' : 'positive',
            evidenceRefs: Array.isArray(dossier?.events) ? dossier.events.slice(0, 3) : [],
          })
        })
        recordTimedStep(traceSteps, 'persistence', runStartMs, persistenceStartMs, {
          observationCount: (analysisDossiers || []).length,
        })

        // A caught stale-run abort still reaches here, so the save checks the import itself.
        if (canUseCloud && importCurrent()) {
          fetch(API_ENDPOINTS.BRAIN, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'save-analysis', data: reportForPersistence }),
          }).catch((error) => {
            console.warn('[pf] daily analysis persistence failed', error)
          })
        }

        if (aiInsight) {
          traceSteps.aiFallbackBrain = {
            ...traceSteps.aiFallbackBrain,
            status: 'queued',
            fallbackMode: true,
          }
        }

        if (analysisDossiers.length > 0 && finalBrainForValidation) {
          applyIfCurrent(() =>
            setBrainValidation((prev) =>
              appendBrainValidationCases(prev, {
                portfolioId: activePortfolioId,
                sourceType: 'dailyAnalysis',
                sourceRefId: String(report.id),
                dossiers: analysisDossiers,
                brain: finalBrainForValidation,
                brainAudit,
                capturedAt: `${report.date} ${report.time}`,
              })
            )
          )
        }

        applyIfCurrent(() =>
          setHoldings((prev) =>
            normalizeHoldings(
              (prev || []).map((holding) => {
                const marketPrice = priceMap[holding.code]
                return mergeDailyQuoteIntoHolding(holding, marketPrice, resolveHoldingPrice)
              }),
              priceMap
            )
          )
        )

        applyIfCurrent(() => setLastUpdate(new Date()))
        if (reportRefreshMeta?.__daily?.date !== todayRefreshKey) {
          refreshAnalystReportsRef
            .current({ silent: true, limit: Math.min(3, REPORT_REFRESH_DAILY_LIMIT) })
            .catch((error) => {
              captureClientDiagnostic(
                'daily-report-refresh-failed',
                new Error('daily-report-refresh-failed'),
                { errorName: error?.name ?? 'unknown' }
              )
            })
        }
      } catch (error) {
        if (!isDailyAnalysisAbortError(error)) {
          captureClientDiagnostic('daily-analysis-failed', new Error('daily-analysis-failed'), {
            errorName: error?.name ?? 'unknown',
          })
          applyIfCurrent(() => emitSaved('❌ 分析失敗', 3000))
        }
      }

      applyIfRunAlive(() => setAnalyzing(false))
      if (isCurrentRun() && traceSteps.aiFallbackBrain?.status === 'queued') {
        void (async () => {
          const fallbackBrainStartMs = getAnalysisNowMs()
          traceSteps.aiFallbackBrain = {
            ...(traceSteps.aiFallbackBrain || {}),
            status: 'running',
            startedAtMs: fallbackBrainStartMs,
          }
          let fallbackBrainError
          // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
          try {
            setAnalyzeStepForRun('策略大腦進化中（fallback）...')
            const historicalEvents = (newsEvents || defaultNewsEvents).filter(isClosedEvent)
            const hits = historicalEvents.filter((event) => event.correct === true).length
            const total = historicalEvents.filter((event) => event.correct !== null).length
            const fallbackBrainRequestBody = buildFallbackBrainUpdateRequest({
              aiInsight,
              strategyBrain,
              hits,
              total,
              totalTodayPnl,
              missingTodayPnlCount,
              pricedTodayPnlCount,
            })
            promptSizes.fallbackChars = countPromptChars(fallbackBrainRequestBody)

            const brainResponse = await fetch(API_ENDPOINTS.ANALYZE, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: runController.signal,
              body: JSON.stringify({
                ...fallbackBrainRequestBody,
                portfolioId: activePortfolioId,
              }),
            })
            const brainData = await brainResponse.json()
            const brainText = brainData.content?.[0]?.text || ''
            const cleanBrain = brainText.replace(/```json|```/g, '').trim()
            const rawBrain = JSON.parse(cleanBrain)
            brainAudit = ensureBrainAuditCoverage(rawBrain, strategyBrain)
            brainAudit = enforceTaiwanHardGatesOnBrainAudit(brainAudit, strategyBrain, {
              dossiers: analysisDossiers,
              defaultLastValidatedAt: today,
            })
            const newBrain = mergeBrainWithAuditLifecycle(rawBrain, strategyBrain, brainAudit)
            finalBrainForValidation = newBrain
            applyIfCurrent(() => setStrategyBrain(newBrain))
            if (reportForPersistence) {
              reportForPersistence = { ...reportForPersistence, brainAudit }
            }
            setDailyReportForRun((prev) =>
              prev ? normalizeDailyReportEntry({ ...prev, brainAudit }) : prev
            )
          } catch (error) {
            fallbackBrainError = error
            captureClientDiagnostic(
              'daily-brain-fallback-failed',
              new Error('daily-brain-fallback-failed'),
              { errorName: error?.name ?? 'unknown' }
            )
          } finally {
            const fallbackTiming = recordTimedStep(
              traceSteps,
              'aiFallbackBrain',
              runStartMs,
              fallbackBrainStartMs,
              {
                fallbackMode: true,
              }
            )
            traceSteps.aiFallbackBrain = {
              ...(traceSteps.aiFallbackBrain || {}),
              ...fallbackTiming,
              status: fallbackBrainError ? 'failed' : 'success',
              startedAtMs: Number(traceSteps.aiFallbackBrain?.startedAtMs || fallbackBrainStartMs),
              endedAtMs: getAnalysisNowMs(),
            }
            if (reportForPersistence && typeof reportForPersistence === 'object') {
              const fallbackReport = normalizeDailyReportEntry({
                ...reportForPersistence,
                analysisTrace: buildCurrentAnalysisTrace(),
              })
              reportForPersistence = fallbackReport
              setDailyReportForRun(fallbackReport)
              setAnalysisHistoryForRun((prev) =>
                normalizeAnalysisHistoryEntries([
                  fallbackReport,
                  ...(prev || []).filter((entry) => entry?.id !== fallbackReport.id),
                ])
              )
              if (canUseCloud && importCurrent()) {
                fetch(API_ENDPOINTS.BRAIN, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ action: 'save-analysis', data: fallbackReport }),
                }).catch((error) => {
                  console.warn('[pf] fallback daily analysis persistence failed', error)
                })
              }
            }
          }
        })()
      }
      const analysisFinishedNowMs = getAnalysisNowMs()
      if (reportForPersistence && typeof reportForPersistence === 'object') {
        const finalReportForPersistence = normalizeDailyReportEntry({
          ...reportForPersistence,
          analysisTrace: buildCurrentAnalysisTrace(analysisFinishedNowMs),
        })
        setDailyReportForRun(finalReportForPersistence)
        setAnalysisHistoryForRun((prev) =>
          normalizeAnalysisHistoryEntries([
            finalReportForPersistence,
            ...(prev || []).filter((entry) => entry?.id !== finalReportForPersistence.id),
          ])
        )
      }
      applyIfRunAlive(() => setAnalyzeStep(''))
    },
    [
      activePortfolioId,
      activePortfolioIdRef,
      allPortfolioEvents,
      analysisHistory,
      analyzing,
      appendBrainValidationCases,
      buildDailyHoldingDossierContext,
      canUseCloud,
      createEmptyBrainAudit,
      defaultNewsEvents,
      dossierByCode,
      fetchStockDossierForFinMindState,
      finmindHydrationTimeoutMs,
      enforceTaiwanHardGatesOnBrainAudit,
      formatBrainChecklistsForPrompt,
      formatBrainRulesForValidationPrompt,
      formatPortfolioNotesContext,
      getHoldingReturnPct,
      getHoldingUnrealizedPnl,
      getMarketQuotesForCodes,
      allHoldings,
      isClosedEvent,
      allLosers,
      mergeBrainWithAuditLifecycle,
      newsEvents,
      normalizeHoldings,
      normalizeStrategyBrain,
      portfolioNotes,
      portfolios,
      hydrateDossierFinMind,
      importPause,
      refreshAnalystReportsRef,
      reportRefreshMeta,
      resolveHoldingPrice,
      reversalConditions,
      setAnalysisHistory,
      setAnalyzeStep,
      setAnalyzing,
      setBrainValidation,
      setDailyReport,
      setHoldings,
      setLastUpdate,
      setStrategyBrain,
      strategyBrain,
      toSlashDate,
      todayRefreshKey,
      ensureBrainAuditCoverage,
      emitSaved,
    ]
  )

  useEffect(
    () => () => {
      dailyAnalysisRunRef.current.controller?.abort?.(
        createDailyAnalysisAbortError('Daily analysis hook unmounted')
      )
      dailyAnalysisRunRef.current = {
        // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
        id: Number(dailyAnalysisRunRef.current.id || 0) + 1,
        controller: null,
      }
    },
    []
  )

  const maybeAutoConfirmDailyReport = useCallback(
    async (currentReport) => {
      const normalizedReport = normalizeDailyReportEntry(currentReport)
      const todayKey = normalizeReportDateKey(toSlashDate())
      const preferredConfirmationMarketDate = normalizeMarketDateKey(dailyConfirmationMarketDate)
      const reportDateKey = normalizeReportDateKey(normalizedReport?.date)
      if (!normalizedReport || normalizedReport.analysisStage !== 't0-preliminary') {
        return { status: 'skipped', reason: 'not-preliminary' }
      }
      if (reportDateKey !== todayKey) {
        return { status: 'skipped', reason: 'not-today' }
      }
      if (analyzing) {
        return { status: 'skipped', reason: 'analyzing' }
      }

      const hasConfirmedSameDay = (Array.isArray(analysisHistory) ? analysisHistory : []).some(
        (entry) =>
          normalizeReportDateKey(entry?.date) === reportDateKey &&
          entry?.analysisStage === 't1-confirmed'
      )
      if (hasConfirmedSameDay) {
        return { status: 'skipped', reason: 'already-confirmed' }
      }

      const probeKey = buildAutoConfirmProbeKey(normalizedReport)
      const now = Date.now()
      const lastProbeAt = autoConfirmProbeRef.current.get(probeKey) || 0
      if (lastProbeAt && now - lastProbeAt < AUTO_CONFIRM_PROBE_COOLDOWN_MS) {
        return {
          status: 'cooldown',
          reason: 'probe-cooldown',
          nextProbeAt: lastProbeAt + AUTO_CONFIRM_PROBE_COOLDOWN_MS,
        }
      }
      autoConfirmProbeRef.current.set(probeKey, now)

      const reportChanges = Array.isArray(normalizedReport?.changes) ? normalizedReport.changes : []
      const pendingCodes = Array.from(
        new Set(
          (Array.isArray(normalizedReport?.finmindConfirmation?.pendingCodes)
            ? normalizedReport.finmindConfirmation.pendingCodes
            : reportChanges.map((change) => change?.code)
          )
            .map((code) => String(code || '').trim())
            .filter(Boolean)
        )
      )

      if (pendingCodes.length === 0) {
        await runDailyAnalysis({ triggerSource: 'auto-confirm' })
        return { status: 'triggered', reason: 'no-pending-codes' }
      }

      const freshResults = await Promise.allSettled(
        pendingCodes.map(async (code) => {
          const forceFresh = await shouldForceFreshAutoConfirmDossier(code)
          const result = await fetchStockDossierForFinMindState(code, { forceFresh })
          const { finmind } = normalizeFinMindStateResult(result)
          return {
            code,
            finmind,
          }
        })
      )

      const failedProbes = freshResults
        .map((result, index) =>
          result.status === 'rejected'
            ? {
                code: pendingCodes[index],
                message: String(result.reason?.message || result.reason || '').trim(),
              }
            : null
        )
        .filter(Boolean)

      if (failedProbes.length > 0) {
        console.warn('FinMind auto-confirm probe failed; keeping preliminary report pending.', {
          failedProbes,
        })
      }

      const freshByCode = new Map(
        freshResults
          .filter((result) => result.status === 'fulfilled')
          .map((result) => [result.value.code, result.value.finmind || null])
      )

      const probeDossiers = pendingCodes.map((code) => {
        const base = dossierByCode.get(code)
        const fallbackChange = reportChanges.find((change) => change?.code === code)
        return {
          ...(base || {}),
          code,
          name: base?.name || fallbackChange?.name || code,
          finmind: freshByCode.has(code) ? freshByCode.get(code) : base?.finmind || null,
        }
      })

      const confirmationMarketDate = resolveFinMindDailyConfirmationMarketDate(
        probeDossiers,
        preferredConfirmationMarketDate ||
          normalizeMarketDateKey(normalizedReport?.finmindConfirmation?.expectedMarketDate),
        todayKey
      )
      const confirmation = summarizeFinMindDailyConfirmation(probeDossiers, confirmationMarketDate)
      const fullyConfirmed = Boolean(confirmation.coreConfirmed)

      if (failedProbes.length > 0 && !fullyConfirmed) {
        return {
          status: 'waiting',
          reason: 'probe-failed',
          failedCodes: failedProbes.map((probe) => probe.code),
          confirmation,
        }
      }

      if (!fullyConfirmed) {
        return {
          status: 'waiting',
          reason: 'datasets-not-ready',
          confirmation,
        }
      }

      await runDailyAnalysis({ triggerSource: 'auto-confirm' })
      return {
        status: 'triggered',
        reason: 'confirmed-and-reran',
        confirmation,
      }
    },
    [
      analysisHistory,
      analyzing,
      dailyConfirmationMarketDate,
      dossierByCode,
      fetchStockDossierForFinMindState,
      runDailyAnalysis,
      toSlashDate,
    ]
  )

  const maybeRetryFailedAnalysis = useCallback(
    async (currentReport) => {
      const normalizedReport = normalizeDailyReportEntry(currentReport)
      if (!normalizedReport) return { status: 'skipped', reason: 'no-report' }
      if (analyzing || autoRetryInFlightRef.current) {
        return { status: 'skipped', reason: 'analyzing' }
      }
      if (autoRefusedDayRef.current === getTaipeiClock(new Date()).marketDate) {
        return { status: 'skipped', reason: 'no-session-close' }
      }
      const todayKey = normalizeReportDateKey(toSlashDate())
      const reportDateKey = normalizeReportDateKey(normalizedReport.date)
      if (reportDateKey !== todayKey) return { status: 'skipped', reason: 'not-today' }
      if (!isRetryEligible({ report: normalizedReport, now: Date.now() })) {
        return { status: 'skipped', reason: 'not-eligible' }
      }
      autoRetryInFlightRef.current = true
      try {
        await runDailyAnalysis({ triggerSource: 'auto-retry' })
      } finally {
        autoRetryInFlightRef.current = false
      }
      return { status: 'triggered', reason: 'failed-retry' }
    },
    [analyzing, runDailyAnalysis, toSlashDate]
  )

  useEffect(() => {
    if (activePortfolioId === OWNER_PORTFOLIO_ID) return undefined
    if (autoRefusedDayRef.current === getTaipeiClock(new Date()).marketDate) return undefined

    const normalizedReport = normalizeDailyReportEntry(dailyReport)
    const todayKey = normalizeReportDateKey(toSlashDate())
    const reportDateKey = normalizeReportDateKey(normalizedReport?.date)
    if (
      !normalizedReport ||
      reportDateKey !== todayKey ||
      normalizedReport.analysisStatus !== 'failed' ||
      normalizedReport.retryable === false ||
      clampRetryCount(normalizedReport.retryCount) >= MAX_AUTO_RETRY_COUNT
    ) {
      return undefined
    }

    const retryAt = resolveNextRetryAt({
      retryCount: clampRetryCount(normalizedReport.retryCount),
      lastRetryAt: normalizedReport.lastRetryAt,
      now: Date.now(),
    })
    if (retryAt == null) return undefined

    let active = true
    let timeoutId = null
    const fireRetry = () => {
      if (!active) return
      if (autoRefusedDayRef.current === getTaipeiClock(new Date()).marketDate) return
      maybeRetryFailedAnalysis(normalizedReport).catch((error) => {
        console.warn('[pf] automatic daily analysis retry failed', error)
      })
    }
    const delayMs = retryAt - Date.now()
    if (delayMs <= 0) {
      fireRetry()
    } else {
      timeoutId = setTimeout(fireRetry, delayMs)
    }
    return () => {
      active = false
      if (timeoutId) clearTimeout(timeoutId)
    }
  }, [activePortfolioId, dailyReport, maybeRetryFailedAnalysis, toSlashDate])

  useEffect(() => {
    if (activePortfolioId === OWNER_PORTFOLIO_ID) return undefined

    const normalizedReport = normalizeDailyReportEntry(dailyReport)
    const todayKey = normalizeReportDateKey(toSlashDate())
    const reportDateKey = normalizeReportDateKey(normalizedReport?.date)
    if (
      !normalizedReport ||
      normalizedReport.analysisStage !== 't0-preliminary' ||
      reportDateKey !== todayKey
    ) {
      return undefined
    }

    const retryAt = resolveDailyAutoConfirmRetryAt(normalizedReport)
    if (retryAt == null) return undefined

    let active = true
    let timeoutId = null
    const retry = () => {
      if (!active) return
      maybeAutoConfirmDailyReport(normalizedReport).catch((error) => {
        console.warn('[pf] automatic daily analysis confirmation failed', error)
      })
    }

    const delayMs = retryAt - Date.now()
    if (delayMs <= 0) {
      retry()
    } else {
      timeoutId = setTimeout(retry, delayMs)
    }

    return () => {
      active = false
      if (timeoutId) clearTimeout(timeoutId)
    }
  }, [activePortfolioId, dailyReport, maybeAutoConfirmDailyReport, toSlashDate])

  return { runDailyAnalysis, maybeAutoConfirmDailyReport, maybeRetryFailedAnalysis }
}
