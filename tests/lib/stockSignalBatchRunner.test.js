import { describe, expect, it, vi } from 'vitest'
import {
  STOCK_SIGNAL_SEMANTIC_FAILURE_DETAIL,
  STOCK_SIGNAL_SEMANTIC_FAILURE_REASON,
  runProactiveStockSignalsParallel,
  requestStockSignalsBatchWithRetry,
  requestStockSignalsBatchWithSplitFallback,
} from '../../src/lib/stockSignalBatchRunner.js'

function makeTargets(count) {
  return Array.from({ length: count }, (_, index) => ({
    code: index === 0 ? '6274' : String(2300 + index),
    name: `測試股${index + 1}`,
  }))
}

function responseFor(rows) {
  return {
    rawText: JSON.stringify({
      schemaVersion: 1,
      STOCK_SIGNALS: rows,
    }),
  }
}

async function runBatch({ targets, rows, maxRetries = 0 }) {
  return requestStockSignalsBatchWithRetry({
    batchTargets: targets,
    requestAnalyze: vi.fn().mockResolvedValue(responseFor(rows)),
    sleepFn: vi.fn(async () => {}),
    retryDelays: [0, 0, 0],
    maxRetries,
    logger: { warn: vi.fn() },
  })
}

describe('lib/stockSignalBatchRunner semantic validation', () => {
  it('ignores boolean root validCount, recounts valid rows, and writes numeric meta', async () => {
    const requestAnalyze = vi.fn().mockResolvedValue({
      rawText: JSON.stringify({
        schemaVersion: 1,
        validCount: true,
        STOCK_SIGNALS: [{ code: '2330', name: '台積電', signal: '穩 · 按計畫檢查' }],
      }),
    })
    const result = await requestStockSignalsBatchWithRetry({
      batchTargets: [{ code: '2330', name: '台積電' }],
      requestAnalyze,
      sleepFn: vi.fn(async () => {}),
      maxRetries: 3,
      logger: { warn: vi.fn() },
    })

    expect(result.failed).toBe(false)
    expect(result.result.meta).toMatchObject({ targetCount: 1, validCount: 1, missingCount: 0 })
    expect(typeof result.result.meta.validCount).toBe('number')
    expect(result.result.rows).toEqual([
      expect.objectContaining({ code: '2330', signal: '穩 · 按計畫檢查' }),
    ])
    expect(requestAnalyze).toHaveBeenCalledTimes(1)
  })

  it('treats targetCount=20 validCount=0 invalid labels as failed', async () => {
    const targets = makeTargets(20)
    const result = await runBatch({
      targets,
      rows: targets.map((target) => ({
        code: target.code,
        name: target.name,
        signal: '減碼 1/3',
      })),
    })

    expect(result.failed).toBe(true)
    expect(result.reason).toBe(STOCK_SIGNAL_SEMANTIC_FAILURE_REASON)
    expect(result.result.meta).toMatchObject({
      source: 'ai-batch-failed',
      status: 'ai-batch-failed',
      targetCount: 20,
      parsedCount: 20,
      validCount: 0,
      missingCount: 20,
      invalidCount: 20,
      failureReason: STOCK_SIGNAL_SEMANTIC_FAILURE_DETAIL,
    })
  })

  it('treats wrong-code rows as failed', async () => {
    const result = await runBatch({
      targets: [
        { code: '2330', name: '台積電' },
        { code: '2454', name: '聯發科' },
      ],
      rows: [{ code: '9999', name: '錯誤代碼', signal: '順風 · 加碼有理' }],
    })

    expect(result.failed).toBe(true)
    expect(result.reason).toBe(STOCK_SIGNAL_SEMANTIC_FAILURE_REASON)
    expect(result.result.meta).toMatchObject({
      source: 'ai-batch-failed',
      status: 'ai-batch-failed',
      targetCount: 2,
      parsedCount: 1,
      validCount: 0,
      extraCount: 1,
    })
  })

  it('keeps partial valid rows as partial success', async () => {
    const targets = makeTargets(20)
    const result = await runBatch({
      targets,
      rows: targets.map((target, index) => ({
        code: target.code,
        name: target.name,
        signal: index < 5 ? '穩 · 按計畫檢查' : '減碼 1/3',
      })),
    })

    expect(result.failed).toBe(false)
    expect(result.result.meta.validCount).toBe(5)
    expect(result.result.rows.filter((row) => row.signal)).toHaveLength(5)
  })

  it('after retry exhaustion returns ai-batch-failed not missing-stock-signals-block', async () => {
    const targets = [
      { code: '2330', name: '台積電' },
      { code: '2454', name: '聯發科' },
    ]
    const requestAnalyze = vi.fn().mockResolvedValue(
      responseFor(
        targets.map((target) => ({
          code: target.code,
          name: target.name,
          signal: '減碼 1/3',
        }))
      )
    )

    const result = await requestStockSignalsBatchWithRetry({
      batchTargets: targets,
      requestAnalyze,
      sleepFn: vi.fn(async () => {}),
      retryDelays: [0, 0, 0],
      maxRetries: 3,
      logger: { warn: vi.fn() },
    })

    expect(requestAnalyze).toHaveBeenCalledTimes(4)
    expect(result.failed).toBe(true)
    expect(result.reason).toBe(STOCK_SIGNAL_SEMANTIC_FAILURE_REASON)
    expect(result.result.meta).toMatchObject({
      source: 'ai-batch-failed',
      status: 'ai-batch-failed',
      validCount: 0,
      failureReason: STOCK_SIGNAL_SEMANTIC_FAILURE_DETAIL,
    })
    expect(result.result.meta.source).not.toBe('missing-stock-signals-block')
    expect(result.result.rows.every((row) => row.signalStatus === 'ai-batch-failed')).toBe(true)
  })
})

// Sprint 4 §1 R2 (Codex review) — conviction-tier gate must survive the
// non-split happy path too: when a single batch returns rows with
// `convictionTier`, the meta surfaces the gate status downstream.
describe('lib/stockSignalBatchRunner happy-path conviction gate', () => {
  it('surfaces convictionHighCount + convictionGateStatus when AI rows carry convictionTier', async () => {
    const targets = makeTargets(5)
    const rows = targets.map((target, i) => ({
      code: target.code,
      name: target.name,
      signal: '順風 · 加碼有理',
      convictionTier: i < 4 ? 'high' : 'medium',
      coverageStatus: 'ok',
      verdict: 'v',
    }))
    const result = await runBatch({ targets, rows })
    expect(result.result.meta.convictionHighCount).toBe(4)
    expect(result.result.meta.convictionGateLimit).toBe(3)
    expect(result.result.meta.convictionGateStatus).toBe('too-many-high-conviction')
  })

  it('omits conviction meta when AI rows have no convictionTier (legacy output)', async () => {
    const targets = makeTargets(3)
    const rows = targets.map((target) => ({
      code: target.code,
      name: target.name,
      signal: '順風 · 加碼有理',
      coverageStatus: 'ok',
      verdict: 'v',
    }))
    const result = await runBatch({ targets, rows })
    expect(result.result.meta.convictionHighCount).toBeUndefined()
    expect(result.result.meta.convictionGateStatus).toBeUndefined()
  })
})

describe('lib/stockSignalBatchRunner split fallback trace coverage', () => {
  it('records an error trace when a split sub-batch rejects outside retry handling', async () => {
    const targets = Array.from({ length: 8 }, (_, index) => ({
      code: String(2300 + index),
      name: `測試股${index + 1}`,
    }))
    const requestAnalyze = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('server timed out'), { status: 503 }))
      .mockResolvedValueOnce(
        responseFor(
          targets.slice(0, 4).map((target) => ({
            code: target.code,
            signal: '穩 · 按計畫檢查',
          }))
        )
      )
    const buildRequest = (targetsForRequest) => {
      if (
        targetsForRequest.length === 4 &&
        targetsForRequest.some((target) => target.code === '2304')
      ) {
        throw Object.assign(new Error('sub-batch builder timed out'), { status: 504 })
      }
      return {
        systemPrompt: 'STOCK_SIGNALS',
        userPrompt: targetsForRequest.map((target) => target.code).join(','),
      }
    }

    const result = await requestStockSignalsBatchWithSplitFallback({
      batchTargets: targets,
      batchIndex: 0,
      requestAnalyze,
      sleepFn: vi.fn(async () => {}),
      logger: { warn: vi.fn() },
      maxRetries: 0,
      buildRequest,
    })

    expect(result.traces).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          batchIndex: 2,
          attempt: 1,
          splitFromBatchIndex: 0,
          targetCodes: ['2304', '2305', '2306', '2307'],
          reason: 'sub-batch-rejected',
          errorClass: 'timeout',
          errorMessage: 'sub-batch builder timed out',
          rawSafeLength: 0,
          durationMs: expect.any(Number),
        }),
      ])
    )
    expect(result.result.meta.validCount).toBe(4)
    expect(result.result.rows.filter((row) => row.signalStatus === 'ai-batch-failed')).toHaveLength(
      4
    )
  })
})

describe('lib/stockSignalBatchRunner proactive primary path', () => {
  it('runs proactive batches with bounded concurrency 2 and carries context', async () => {
    const targets = makeTargets(61)
    let inFlight = 0
    let maxInFlight = 0
    const requestAnalyze = vi.fn(async (request) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      expect(request.systemPrompt).toContain('proactive STOCK_SIGNALS primary path')
      expect(request.userPrompt).toContain('<portfolio_risk_summary>')
      expect(request.userPrompt).toContain('組合集中度偏高')
      await new Promise((resolve) => setTimeout(resolve, 5))
      const codes = Array.from(request.userPrompt.matchAll(/^- ([0-9]+)/gm)).map(
        (match) => match[1]
      )
      inFlight -= 1
      return responseFor(codes.map((code) => ({ code, signal: '穩 · 按計畫檢查' })))
    })

    const result = await runProactiveStockSignalsParallel({
      changes: targets,
      contextLines: Object.fromEntries(
        targets.map((target) => [target.code, `價 100\n營收 YoY +10%\n事件 法說會`])
      ),
      portfolioRiskSummary: '組合集中度偏高',
      requestAnalyze,
      logger: { warn: vi.fn() },
    })

    expect(maxInFlight).toBe(2)
    expect(requestAnalyze).toHaveBeenCalledTimes(4)
    expect(result.parallelDegree).toBe(2)
    expect(result.aggregateValidCount).toBe(61)
    expect(result.batches.map((batch) => batch.size)).toEqual([20, 20, 20, 1])
    expect(result.batches.every((batch) => batch.status === 'success')).toBe(true)
  })

  it('short-circuits AbortError without retrying proactive batches', async () => {
    const abortError =
      typeof DOMException === 'function'
        ? new DOMException('cancelled', 'AbortError')
        : Object.assign(new Error('cancelled'), { name: 'AbortError' })
    const requestAnalyze = vi.fn().mockRejectedValue(abortError)
    const sleepFn = vi.fn(async () => {})

    const result = await runProactiveStockSignalsParallel({
      changes: makeTargets(3),
      requestAnalyze,
      sleepFn,
      logger: { warn: vi.fn() },
    })

    expect(requestAnalyze).toHaveBeenCalledTimes(1)
    expect(sleepFn).not.toHaveBeenCalled()
    expect(result.aborted).toBe(true)
    expect(result.aggregateValidCount).toBe(0)
  })

  it('does not retry quota or credit errors', async () => {
    const requestAnalyze = vi.fn().mockRejectedValue(
      Object.assign(new Error('monthly credit exhausted'), {
        status: 429,
      })
    )
    const sleepFn = vi.fn(async () => {})

    const result = await requestStockSignalsBatchWithRetry({
      batchTargets: [{ code: '2330', name: '台積電' }],
      requestAnalyze,
      sleepFn,
      maxRetries: 3,
      logger: { warn: vi.fn() },
    })

    expect(requestAnalyze).toHaveBeenCalledTimes(1)
    expect(sleepFn).not.toHaveBeenCalled()
    expect(result.failed).toBe(true)
    expect(result.retryable).toBe(false)
    expect(result.reason).toBe('http-429')
  })
})
