// @ts-check
import { STOCK_SIGNAL_PARSER_VERSION, STOCK_SIGNAL_SCHEMA_VERSION } from './stockSignalContract.js'
import { buildStockSignalConvictionGateFields } from './stockSignalGate.js'
import {
  STOCK_SIGNALS_PRIMARY_BATCH_SIZE,
  STOCK_SIGNALS_SPLIT_BATCH_SIZE,
  buildProactiveStockSignalsRequest,
  buildStockSignalsBatchRequest,
  chunkStockSignalTargets,
} from './stockSignalsBatch.js'
import { ANALYZE_REQUEST_TIMEOUT_MS } from './analyzeRequest.js'
import { buildAiBatchFailedStockSignals, extractDailyStockSignals } from './dailyAnalysisRuntime.js'
import { toNullableNumber } from './numericUtils.js'

export const STOCK_SIGNAL_BATCH_RETRY_DELAYS_MS = [200, 1000, 5000]
export const STOCK_SIGNAL_BATCH_MAX_RETRIES = 3
export const STOCK_SIGNAL_SEMANTIC_FAILURE_REASON = 'semantic-zero-valid'
export const STOCK_SIGNAL_SEMANTIC_FAILURE_DETAIL = 'all-rows-invalid-or-wrong-code'

function normalizeText(value) {
  return String(value || '').trim()
}

function createAbortError(reason = 'STOCK_SIGNALS batch aborted') {
  if (typeof DOMException === 'function') {
    return new DOMException(reason, 'AbortError')
  }
  const error = new Error(reason)
  error.name = 'AbortError'
  return error
}

function isAbortError(error) {
  return (
    error?.name === 'AbortError' ||
    error?.code === 'ABORT_ERR' ||
    // safe-error-render: internal abort classifier · never rendered to UI
    /abort/i.test(normalizeText(error?.message || error?.reason))
  )
}

function throwIfAborted(signal) {
  if (!signal?.aborted) return
  throw signal.reason || createAbortError()
}

function sleep(ms, signal = null) {
  throwIfAborted(signal)
  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timeoutId)
      signal?.removeEventListener?.('abort', onAbort)
      reject(signal?.reason || createAbortError())
    }
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

async function waitForRetry(delay, { sleepFn, signal }) {
  throwIfAborted(signal)
  if (delay <= 0) return
  if (signal) {
    await sleepFn(delay, signal)
  } else {
    await sleepFn(delay)
  }
  throwIfAborted(signal)
}

function readErrorStatus(error) {
  const status = Number(error?.status)
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : null
}

function readErrorText(error) {
  return normalizeText(error?.serverMessage || error?.message || error?.name || error)
}

function safeErrorMessage(error) {
  return readErrorText(error).slice(0, 160)
}

function readSemanticCount(result, key) {
  const value = result?.[key] ?? result?.meta?.[key]
  return toNullableNumber(value) ?? 0
}

export function isSemanticFailure(result = {}) {
  const targetCount = readSemanticCount(result, 'targetCount')
  const validCount = readSemanticCount(result, 'validCount')
  if (!targetCount || targetCount <= 0) return false
  if (validCount > 0) return false
  return true
}

function buildSemanticFailedStockSignals(targets, result) {
  const fallback = buildAiBatchFailedStockSignals(targets, {
    parseError: result?.meta?.parseError || STOCK_SIGNAL_SEMANTIC_FAILURE_REASON,
    reason: STOCK_SIGNAL_SEMANTIC_FAILURE_REASON,
  })

  return {
    ...fallback,
    meta: {
      ...fallback.meta,
      parsedCount: readSemanticCount(result, 'parsedCount'),
      invalidCount: readSemanticCount(result, 'invalidCount'),
      extraCount: readSemanticCount(result, 'extraCount'),
      parseRepairApplied: Boolean(result?.meta?.parseRepairApplied),
      failureReason: STOCK_SIGNAL_SEMANTIC_FAILURE_DETAIL,
    },
  }
}

export function classifyStockSignalBatchError(error) {
  const status = readErrorStatus(error)
  const name = normalizeText(error?.name)
  const text = readErrorText(error)
  const combinedText = `${name} ${text}`

  if (isAbortError(error)) {
    return { retryable: false, reason: 'abort' }
  }
  if (
    status === 402 ||
    status === 429 ||
    /quota|credit|billing|insufficient[_ -]?quota|rate limit|too many requests|額度|月費|點數/i.test(
      combinedText
    )
  ) {
    return { retryable: false, reason: status ? `http-${status}` : 'quota-credit' }
  }

  if (status != null && status >= 500) {
    return { retryable: true, reason: `http-${status}` }
  }
  if (
    /abort|timeout|timed out|network|load failed|fetch failed|econnreset|etimedout|逾時/i.test(
      combinedText
    )
  ) {
    return { retryable: true, reason: name || 'network-timeout' }
  }
  if (status != null && status >= 400 && status < 500) {
    return { retryable: false, reason: `http-${status}` }
  }
  return { retryable: false, reason: text || 'unknown' }
}

function classifyTraceErrorClass(reason = '', error = null) {
  const status = readErrorStatus(error)
  const text = `${normalizeText(reason)} ${normalizeText(error?.name)} ${readErrorText(error)}`

  if (/semantic-zero-valid|all-rows-invalid-or-wrong-code|semantic/i.test(text)) return 'semantic'
  if (/parse|json|format/i.test(text)) return 'parse'
  if (status === 504 || /timeout|timed out|etimedout|逾時/i.test(text)) return 'timeout'
  if (/network|load failed|fetch failed|econnreset/i.test(text)) return 'network'
  if (status != null && status >= 500) return 'network'
  if (status === 401 || status === 403 || /auth|forbidden|unauthorized/i.test(text)) return 'auth'
  if (status === 402 || status === 429 || /quota|credit|billing|rate limit/i.test(text)) {
    return 'quota'
  }
  if (/abort/i.test(text)) return 'abort'
  return normalizeText(reason) || 'unknown'
}

function normalizeEndpointClass(mode = '') {
  return String(mode || '').trim() === 'stream' ? 'streaming' : 'sync'
}

function createTrace({
  batchIndex,
  attempt,
  targetCodes,
  rawText = '',
  parseError = null,
  reason = null,
  splitFromBatchIndex = null,
  durationMs = 0,
  timeoutMs = ANALYZE_REQUEST_TIMEOUT_MS,
  endpointClass = 'sync',
  model = '',
  firstDeltaMs = 0,
  errorClass = null,
  errorMessage = null,
}) {
  const text = String(rawText || '')
  const resolvedErrorClass =
    errorClass || (parseError || reason ? classifyTraceErrorClass(parseError || reason) : null)
  return {
    batchIndex,
    attempt,
    splitFromBatchIndex,
    targetCodes,
    rawLength: text.length,
    rawSafeLength: text.length,
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    durationMs: Math.max(0, Math.round(Number(durationMs) || 0)),
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    timeoutMs: Math.max(0, Math.round(Number(timeoutMs) || 0)),
    endpointClass: endpointClass === 'streaming' ? 'streaming' : 'sync',
    mode: 'repair-batch',
    model: normalizeText(model).slice(0, 80),
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    firstDeltaMs: Math.max(0, Math.round(Number(firstDeltaMs) || 0)),
    errorClass: resolvedErrorClass ? String(resolvedErrorClass).slice(0, 40) : null,
    errorMessage: errorMessage ? String(errorMessage).slice(0, 160) : null,
    hasStockSignalsHeading: /\bSTOCK_SIGNALS\b/i.test(text),
    hasJsonFence: /```\s*(?:json)?[\s\S]*?```/i.test(text),
    // Batch-run diagnostic for tail/log inspection + analysis-history
    // retro; truncated to 120 chars before storage. Not rendered as
    // user copy; formatters wrap it when surfaced.
    // safe-error-render: batch diagnostic, truncated + formatter-wrapped
    parseError: parseError ? String(parseError).slice(0, 120) : null,
    reason: reason ? String(reason).slice(0, 80) : null,
  }
}

function annotateRejectedBatchError(error, metadata) {
  if (!error || typeof error !== 'object') return error
  try {
    Object.defineProperty(error, '__stockSignalBatchTrace', {
      value: metadata,
      configurable: true,
    })
  } catch {
    error.__stockSignalBatchTrace = metadata
  }
  return error
}

function createRejectedSubBatchTrace({ subBatch, subIndex, parentBatchIndex, error }) {
  const metadata = error?.__stockSignalBatchTrace || {}
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const batchIndex = Number(parentBatchIndex || 0) * 100 + subIndex + 1
  const reason = error?.message || error?.reason || 'sub-batch-rejected'
  return createTrace({
    batchIndex,
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    attempt: Math.max(0, Math.round(Number(metadata.attempts) || 0)),
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    splitFromBatchIndex: Number(parentBatchIndex || 0),
    targetCodes: (Array.isArray(subBatch) ? subBatch : [])
      .filter((target) => target?.code)
      .map((target) => String(target.code)),
    parseError: reason,
    reason: 'sub-batch-rejected',
    durationMs: metadata.durationMs,
    errorClass: classifyTraceErrorClass(reason, error),
    errorMessage: safeErrorMessage(error) || String(reason).slice(0, 160),
  })
}

function buildCombinedResult(batchTargets, results, source) {
  const byCode = new Map()
  results.forEach((result) => {
    ;(result?.rows || []).forEach((row) => {
      if (!row?.code) return
      byCode.set(String(row.code), row)
    })
  })

  const failedFallback = buildAiBatchFailedStockSignals(batchTargets, {
    parseError: 'sub-batch-missing-result',
  })
  const fallbackByCode = new Map(failedFallback.rows.map((row) => [String(row.code), row]))
  const rows = batchTargets
    .map((target) => byCode.get(String(target.code)) || fallbackByCode.get(String(target.code)))
    .filter(Boolean)
  const validCount = rows.filter((row) => row?.signal).length
  const failedCount = rows.filter(
    (row) => row?.aiStatus === 'ai-batch-failed' || row?.signalStatus === 'ai-batch-failed'
  ).length
  const parseErrors = results
    .map((result) => normalizeText(result?.meta?.parseError))
    .filter(Boolean)
    .slice(0, 3)
  const hasSemanticFailure = results.some(
    (result) => result?.meta?.failureReason === STOCK_SIGNAL_SEMANTIC_FAILURE_DETAIL
  )

  const convictionFields = buildStockSignalConvictionGateFields(rows)

  return {
    rows,
    meta: {
      schemaVersion: STOCK_SIGNAL_SCHEMA_VERSION,
      parserVersion: STOCK_SIGNAL_PARSER_VERSION,
      contractEnabled: true,
      targetCount: batchTargets.length,
      parsedCount: results.reduce(
        // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
        (sum, result) => sum + (Number(result?.meta?.parsedCount) || 0),
        0
      ),
      validCount,
      missingCount: Math.max(0, batchTargets.length - validCount),
      invalidCount: results.reduce(
        // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
        (sum, result) => sum + (Number(result?.meta?.invalidCount) || 0),
        0
      ),
      // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
      extraCount: results.reduce((sum, result) => sum + (Number(result?.meta?.extraCount) || 0), 0),
      source: validCount > 0 ? source : failedCount > 0 ? 'ai-batch-failed' : source,
      status: failedCount > 0 && validCount === 0 ? 'ai-batch-failed' : '',
      parseError: parseErrors.join(' | ') || null,
      parseRepairApplied: results.some((result) => Boolean(result?.meta?.parseRepairApplied)),
      ...(hasSemanticFailure ? { failureReason: STOCK_SIGNAL_SEMANTIC_FAILURE_DETAIL } : {}),
      ...convictionFields,
    },
  }
}

async function runWithConcurrency(items, limit, worker, signal = null) {
  const list = Array.isArray(items) ? items : []
  const parsedLimit = Math.floor(Number(limit))
  const parallelDegree = Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 1
  const results = new Array(list.length)
  let nextIndex = 0

  async function runNext() {
    while (nextIndex < list.length) {
      throwIfAborted(signal)
      const index = nextIndex
      nextIndex += 1
      try {
        results[index] = { status: 'fulfilled', value: await worker(list[index], index) }
      } catch (error) {
        if (signal?.aborted || isAbortError(error)) throw signal?.reason || error
        results[index] = { status: 'rejected', reason: error }
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(parallelDegree, list.length) }, () => runNext()))
  return results
}

/**
 * @param {object} options
 * @param {Array<any>} options.batchTargets
 * @param {number} [options.batchIndex]
 * @param {string} [options.today]
 * @param {string} [options.marketContextText]
 * @param {(requestBody: any) => Promise<{ rawText?: string | null }>} options.requestAnalyze
 * @param {(ms: number) => Promise<any>} [options.sleepFn]
 * @param {number} [options.maxRetries]
 * @param {Array<number>} [options.retryDelays]
 * @param {Console | { warn?: (...args: any[]) => void }} [options.logger]
 * @param {number | null} [options.splitFromBatchIndex]
 * @param {AbortSignal | null} [options.signal]
 * @param {(targets: Array<any>, context: any) => any} [options.buildRequest]
 * @param {Record<string, any>} [options.requestContext]
 * @returns {Promise<{ result: any, traces: Array<any>, failed: boolean, retryable: boolean, reason: string | null }>}
 */
export async function requestStockSignalsBatchWithRetry({
  batchTargets,
  batchIndex = 0,
  today = '',
  marketContextText = '',
  requestAnalyze,
  sleepFn = sleep,
  maxRetries = STOCK_SIGNAL_BATCH_MAX_RETRIES,
  retryDelays = STOCK_SIGNAL_BATCH_RETRY_DELAYS_MS,
  logger = console,
  splitFromBatchIndex = null,
  signal = null,
  buildRequest = null,
  requestContext = {},
}) {
  const targets = Array.isArray(batchTargets) ? batchTargets.filter((target) => target?.code) : []
  const targetCodes = targets.map((target) => String(target.code))
  const traces = []
  let lastReason = null

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    throwIfAborted(signal)
    const attemptStartMs = Date.now()
    const request =
      typeof buildRequest === 'function'
        ? buildRequest(targets, {
            today,
            marketContextText,
            ...requestContext,
          })
        : buildStockSignalsBatchRequest({
            batchTargets: targets,
            today,
            marketContextText,
            ...requestContext,
          })
    try {
      const analyzeResult = await requestAnalyze(request, { signal })
      const { rawText } = analyzeResult || {}
      const textStr = typeof rawText === 'string' ? rawText : ''
      const result = extractDailyStockSignals(textStr, {
        targetRows: targets,
        targetCodes,
        contractEnabled: true,
        allowBareRows: true,
      })
      const parseError = result?.meta?.parseError || null
      const parseFailed = result?.meta?.source === 'stock-signals-parse-failed'
      const semanticFailed = !parseFailed && isSemanticFailure(result)
      traces.push(
        createTrace({
          batchIndex,
          attempt: attempt + 1,
          splitFromBatchIndex,
          targetCodes,
          rawText: textStr,
          parseError,
          reason: parseFailed
            ? 'parse-error'
            : semanticFailed
              ? STOCK_SIGNAL_SEMANTIC_FAILURE_REASON
              : null,
          durationMs: Date.now() - attemptStartMs,
          endpointClass: normalizeEndpointClass(analyzeResult?.mode),
          model: analyzeResult?.model || analyzeResult?.providerModel || '',
          errorClass: parseFailed ? 'parse' : semanticFailed ? 'semantic' : null,
          errorMessage: parseError,
        })
      )

      if (parseFailed) {
        return {
          result,
          traces,
          failed: true,
          retryable: false,
          reason: 'parse-error',
        }
      }

      if (semanticFailed) {
        lastReason = STOCK_SIGNAL_SEMANTIC_FAILURE_REASON
        if (attempt >= maxRetries) {
          if (typeof logger?.warn === 'function') {
            logger.warn('STOCK_SIGNALS batch semantic failure:', {
              batchIndex,
              attempt: attempt + 1,
              targetCodes,
              reason: STOCK_SIGNAL_SEMANTIC_FAILURE_REASON,
            })
          }
          return {
            result: buildSemanticFailedStockSignals(targets, result),
            traces,
            failed: true,
            retryable: true,
            reason: STOCK_SIGNAL_SEMANTIC_FAILURE_REASON,
          }
        }

        const delay = retryDelays[attempt] ?? retryDelays[retryDelays.length - 1] ?? 0
        if (typeof logger?.warn === 'function') {
          logger.warn('STOCK_SIGNALS batch semantic retry scheduled:', {
            batchIndex,
            attempt: attempt + 1,
            nextAttempt: attempt + 2,
            delayMs: delay,
            reason: STOCK_SIGNAL_SEMANTIC_FAILURE_REASON,
          })
        }
        await waitForRetry(delay, { sleepFn, signal })
        continue
      }

      return { result, traces, failed: false, retryable: false, reason: null }
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) {
        throw signal?.reason || error || createAbortError()
      }
      const classification = classifyStockSignalBatchError(error)
      lastReason = classification.reason
      traces.push(
        createTrace({
          batchIndex,
          attempt: attempt + 1,
          splitFromBatchIndex,
          targetCodes,
          parseError: classification.reason,
          reason: classification.retryable ? 'retryable-error' : 'non-retryable-error',
          durationMs: Date.now() - attemptStartMs,
          errorClass: classifyTraceErrorClass(classification.reason, error),
          errorMessage: safeErrorMessage(error) || classification.reason,
        })
      )

      if (!classification.retryable || attempt >= maxRetries) {
        if (typeof logger?.warn === 'function') {
          logger.warn('STOCK_SIGNALS batch failed:', {
            batchIndex,
            attempt: attempt + 1,
            targetCodes,
            reason: classification.reason,
            retryable: classification.retryable,
          })
        }
        return {
          result: buildAiBatchFailedStockSignals(targets, {
            parseError: classification.reason,
            reason: classification.reason,
          }),
          traces,
          failed: true,
          retryable: classification.retryable,
          reason: classification.reason,
        }
      }

      const delay = retryDelays[attempt] ?? retryDelays[retryDelays.length - 1] ?? 0
      if (typeof logger?.warn === 'function') {
        logger.warn('STOCK_SIGNALS batch retry scheduled:', {
          batchIndex,
          attempt: attempt + 1,
          nextAttempt: attempt + 2,
          delayMs: delay,
          reason: classification.reason,
        })
      }
      await waitForRetry(delay, { sleepFn, signal })
    }
  }

  return {
    result: buildAiBatchFailedStockSignals(targets, {
      parseError: lastReason || 'retry-exhausted',
    }),
    traces,
    failed: true,
    retryable: true,
    reason: lastReason || 'retry-exhausted',
  }
}

export async function requestStockSignalsBatchWithSplitFallback(options) {
  const primary = await requestStockSignalsBatchWithRetry(options)
  const targets = Array.isArray(options.batchTargets) ? options.batchTargets : []
  if (!primary.failed || !primary.retryable || targets.length <= STOCK_SIGNALS_SPLIT_BATCH_SIZE) {
    return primary
  }

  const subBatches = chunkStockSignalTargets(targets, STOCK_SIGNALS_SPLIT_BATCH_SIZE)
  const settled = await runWithConcurrency(
    subBatches,
    options.parallelDegree || 2,
    async (subBatch, subIndex) => {
      const subBatchStartedAt = Date.now()
      try {
        return await requestStockSignalsBatchWithRetry({
          ...options,
          batchTargets: subBatch,
          // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
          batchIndex: Number(options.batchIndex || 0) * 100 + subIndex + 1,
          // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
          splitFromBatchIndex: Number(options.batchIndex || 0),
        })
      } catch (error) {
        throw annotateRejectedBatchError(error, {
          durationMs: Date.now() - subBatchStartedAt,
          attempts: 1,
        })
      }
    },
    options.signal
  )
  const fulfilled = settled
    .filter((entry) => entry?.status === 'fulfilled')
    .map((entry) => entry.value)
  const rejected = settled
    .map((entry, index) => ({ ...entry, index }))
    .filter((entry) => entry?.status === 'rejected')
  const rejectedFallbackResults = rejected.map((entry) =>
    buildAiBatchFailedStockSignals(subBatches[entry.index] || [], {
      parseError: entry?.reason?.message || 'sub-batch-rejected',
      reason: entry?.reason?.message || 'sub-batch-rejected',
    })
  )
  const rejectedTraces = rejected.map((entry) =>
    createRejectedSubBatchTrace({
      subBatch: subBatches[entry.index] || [],
      subIndex: entry.index,
      // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
      parentBatchIndex: Number(options.batchIndex || 0),
      error: entry.reason,
    })
  )
  const combinedEntries = [...fulfilled.map((entry) => entry.result), ...rejectedFallbackResults]
  return {
    result: buildCombinedResult(targets, combinedEntries, 'ai-stock-signals-batched-split'),
    traces: [...primary.traces, ...fulfilled.flatMap((entry) => entry.traces), ...rejectedTraces],
    failed: fulfilled.length === 0 || fulfilled.every((entry) => entry.failed),
    retryable: fulfilled.some((entry) => entry.retryable),
    reason: [...fulfilled.map((entry) => entry.reason), ...rejected.map((entry) => entry.reason)]
      .filter(Boolean)
      .join(' | '),
  }
}

function readTargetContextLines(contextLines, target) {
  const code = normalizeText(target?.code)
  if (contextLines instanceof Map) return normalizeText(contextLines.get(code))
  if (typeof contextLines === 'function') return normalizeText(contextLines(target))
  if (contextLines && typeof contextLines === 'object') return normalizeText(contextLines[code])
  return normalizeText(target?.contextLines)
}

function mergeBatchRunResults({ targets, batches, settled, traces, source }) {
  const fulfilled = settled
    .filter((entry) => entry?.status === 'fulfilled')
    .map((entry) => entry.value)
  const rejected = settled
    .map((entry, index) => ({ ...entry, index }))
    .filter((entry) => entry?.status === 'rejected')
  const rejectedFallbacks = rejected.map((entry) =>
    buildAiBatchFailedStockSignals(batches[entry.index] || [], {
      parseError: entry?.reason?.message || 'batch-rejected',
      reason: entry?.reason?.message || 'batch-rejected',
    })
  )
  const result = buildCombinedResult(
    targets,
    [...fulfilled.map((entry) => entry.result), ...rejectedFallbacks],
    source
  )
  const failedCodes = Array.from(
    new Set(
      (result.rows || [])
        .filter(
          (row) => row?.aiStatus === 'ai-batch-failed' || row?.signalStatus === 'ai-batch-failed'
        )
        .map((row) => normalizeText(row?.code))
        .filter(Boolean)
    )
  )
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const validCount = Number(result?.meta?.validCount) || 0
  const hasFailure =
    failedCodes.length > 0 ||
    rejected.length > 0 ||
    fulfilled.some((entry) => entry?.failed || entry?.result?.meta?.status === 'ai-batch-failed')
  const status =
    validCount === 0 && hasFailure ? 'ai-batch-failed' : hasFailure ? 'partial-success' : ''

  return {
    ...result,
    meta: {
      ...result.meta,
      source: validCount > 0 ? source : hasFailure ? 'ai-batch-failed' : source,
      status,
      ...(failedCodes.length > 0 ? { failedCodes } : {}),
      ...(rejected.length > 0 ? { rejectedCount: rejected.length } : {}),
      parseError:
        traces
          .map((trace) => trace.parseError || trace.reason)
          .filter(Boolean)
          .slice(0, 3)
          .join(' | ') || result.meta.parseError,
    },
  }
}

/**
 * Proactive primary STOCK_SIGNALS path. Batches all changed holdings, runs at
 * bounded concurrency, and returns one aggregate result suitable for merging
 * into DailyReport once the main prose analysis has completed.
 *
 * @param {object} options
 * @param {Array<any>} options.changes
 * @param {Map<string, string> | Record<string, string> | ((target: any) => string)} [options.contextLines]
 * @param {string} [options.portfolioRiskSummary]
 * @param {AbortSignal | null} [options.signal]
 * @param {(requestBody: any, options?: { signal?: AbortSignal | null }) => Promise<{ rawText?: string | null }>} options.requestAnalyze
 * @param {string} [options.today]
 * @param {string} [options.marketContextText]
 * @param {number} [options.parallelDegree]
 * @param {number} [options.maxRetries]
 * @param {Array<number>} [options.retryDelays]
 * @param {(ms: number, signal?: AbortSignal | null) => Promise<any>} [options.sleepFn]
 * @param {Console | { warn?: (...args: any[]) => void }} [options.logger]
 * @returns {Promise<{ result: any, traces: Array<any>, batches: Array<any>, parallelDegree: number, aggregateValidCount: number, aborted: boolean }>}
 */
export async function runProactiveStockSignalsParallel({
  changes,
  contextLines = {},
  portfolioRiskSummary = '',
  signal = null,
  requestAnalyze,
  today = '',
  marketContextText = '',
  parallelDegree = 2,
  maxRetries = STOCK_SIGNAL_BATCH_MAX_RETRIES,
  retryDelays = STOCK_SIGNAL_BATCH_RETRY_DELAYS_MS,
  sleepFn = sleep,
  logger = console,
} = {}) {
  if (typeof requestAnalyze !== 'function') {
    throw new Error('Proactive STOCK_SIGNALS requestAnalyze implementation unavailable')
  }
  const parsedParallel = Math.floor(Number(parallelDegree))
  const boundedParallel = Math.max(
    1,
    Math.min(2, Number.isFinite(parsedParallel) ? parsedParallel : 2)
  )
  const targets = (Array.isArray(changes) ? changes : [])
    .filter((change) => change?.code)
    .map((change) => ({
      ...change,
      contextLines: readTargetContextLines(contextLines, change),
    }))
  const batches = chunkStockSignalTargets(targets, STOCK_SIGNALS_PRIMARY_BATCH_SIZE)
  const traces = []
  const batchTimings = []

  try {
    const settled = await runWithConcurrency(
      batches,
      boundedParallel,
      async (batchTargets, batchIndex) => {
        throwIfAborted(signal)
        const startedAt = Date.now()
        try {
          const batchRun = await requestStockSignalsBatchWithSplitFallback({
            batchTargets,
            batchIndex,
            today,
            marketContextText,
            requestAnalyze,
            sleepFn,
            maxRetries,
            retryDelays,
            logger,
            signal,
            parallelDegree: boundedParallel,
            buildRequest: (targetsForRequest, requestContext) =>
              buildProactiveStockSignalsRequest(targetsForRequest, {
                ...requestContext,
                portfolioRiskSummary,
                contextLines,
              }),
          })
          traces.push(...batchRun.traces)
          const batchRows = Array.isArray(batchRun?.result?.rows) ? batchRun.result.rows : []
          batchTimings[batchIndex] = {
            size: batchTargets.length,
            ms: Math.max(0, Date.now() - startedAt),
            attempts: Array.isArray(batchRun?.traces) ? batchRun.traces.length : 1,
            status:
              batchRun?.failed || !batchRows.some((row) => row?.signal)
                ? 'failed'
                : batchRun?.result?.meta?.status === 'partial-success'
                  ? 'partial'
                  : 'success',
          }
          return batchRun
        } catch (error) {
          if (signal?.aborted || isAbortError(error)) throw signal?.reason || error
          batchTimings[batchIndex] = {
            size: batchTargets.length,
            ms: Math.max(0, Date.now() - startedAt),
            attempts: 0,
            status: 'rejected',
          }
          throw error
        }
      },
      signal
    )
    const aggregate = mergeBatchRunResults({
      targets,
      batches,
      settled,
      traces,
      source: 'ai-stock-signals-proactive',
    })
    return {
      result: aggregate,
      traces,
      batches: batchTimings.filter(Boolean),
      parallelDegree: boundedParallel,
      // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
      aggregateValidCount: Number(aggregate?.meta?.validCount) || 0,
      aborted: false,
    }
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) {
      return {
        result: buildAiBatchFailedStockSignals(targets, {
          parseError: 'abort',
          reason: 'abort',
          source: 'ai-stock-signals-proactive-aborted',
        }),
        traces,
        batches: batchTimings.filter(Boolean),
        parallelDegree: boundedParallel,
        aggregateValidCount: 0,
        aborted: true,
      }
    }
    throw error
  }
}
