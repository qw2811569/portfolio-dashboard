// @vitest-environment jsdom
// Adversarial fixtures: partial-failure + sub-batch race + UI render verification
// Hotfix R1 challenge — Qwen cross-component blindspot coverage

import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import StockBreakdownSection, {
  normalizeStockBreakdownRows,
} from '../../src/components/reports/StockBreakdownSection.jsx'
import {
  STOCK_SIGNAL_BATCH_FAILED_LABEL,
  STOCK_SIGNAL_BATCH_FAILED_VERDICT,
  STOCK_SIGNAL_PENDING_LABEL,
} from '../../src/lib/stockSignalContract.js'
import {
  STOCK_SIGNAL_SEMANTIC_FAILURE_DETAIL,
  STOCK_SIGNAL_SEMANTIC_FAILURE_REASON,
  requestStockSignalsBatchWithRetry,
  requestStockSignalsBatchWithSplitFallback,
} from '../../src/lib/stockSignalBatchRunner.js'

// ─── helpers ───────────────────────────────────────────────

function makeTargets(count, startCode = 2300) {
  return Array.from({ length: count }, (_, i) => ({
    code: String(startCode + i),
    name: `測試股${i + 1}`,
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

function buildDailyReport(stockBreakdownRows, overrides = {}) {
  return {
    id: 'adversarial-test-report',
    analysisStatus: 'succeeded',
    aiInsight: '個股判定完成。',
    finmindDataCount: stockBreakdownRows.length,
    stockSignalMeta: {
      contractEnabled: true,
      targetCount: stockBreakdownRows.length,
      validCount: stockBreakdownRows.filter((row) => row.signal).length,
    },
    stockBreakdownRows,
    ...overrides,
  }
}

// ─── 1. Mixed-shape partial-failure ────────────────────────
// 10 rows: 3 valid + 5 invalid labels + 2 wrong code
// Should NOT trigger semantic failure because validCount=3 > 0

describe('adversarial: mixed-shape partial failure', () => {
  it('3 valid + 5 invalid + 2 wrong code → partial success, not semantic failure', async () => {
    const targets = makeTargets(10)
    const rows = targets.map((t, i) => {
      if (i < 3) return { code: t.code, name: t.name, signal: '穩 · 按計畫檢查' }
      if (i < 8) return { code: t.code, name: t.name, signal: '減碼 1/3' } // invalid whitelist label
      // i >= 8: wrong codes
      return { code: '9999', name: '錯誤代碼', signal: '順風 · 加碼有理' }
    })

    const result = await requestStockSignalsBatchWithRetry({
      batchTargets: targets,
      requestAnalyze: vi.fn().mockResolvedValue(responseFor(rows)),
      sleepFn: vi.fn(async () => {}),
      retryDelays: [0],
      maxRetries: 0,
      logger: { warn: vi.fn() },
    })

    // partial-success path: NOT failed because validCount=3 > 0
    expect(result.failed).toBe(false)
    expect(result.result.meta.validCount).toBe(3)
    expect(result.result.meta.invalidCount).toBe(5)
    expect(result.result.meta.extraCount).toBe(2)
    // source is 'ai-stock-signals' (non-split path) when partial-valid succeeds
    expect(result.result.meta.source).toBe('ai-stock-signals')
    expect(result.result.meta.status).not.toBe('ai-batch-failed')
    // The 3 valid rows should have signal
    const validRows = result.result.rows.filter((r) => r.signal)
    expect(validRows).toHaveLength(3)
  })

  it('normalized row from mixed fixture: valid row gets correct tone', () => {
    const rows = normalizeStockBreakdownRows(
      [
        { code: '2300', name: '測試股1', signal: '穩 · 按計畫檢查', todayPct: 0.5 },
        { code: '2301', name: '測試股2', signal: '減碼 1/3', todayPct: -2.0 }, // invalid → no signal
        { code: '2302', name: '測試股3', signal: '順風 · 加碼有理', todayPct: 3.5 },
      ],
      buildDailyReport([
        { code: '2300', signal: '穩 · 按計畫檢查', todayPct: 0.5 },
        { code: '2301', signal: '減碼 1/3', todayPct: -2.0 },
        { code: '2302', signal: '順風 · 加碼有理', todayPct: 3.5 },
      ])
    )

    const valid0 = rows.find((r) => r.code === '2300')
    expect(valid0.signal).toBe('穩 · 按計畫檢查')
    expect(valid0.tone).toBe('neutral')

    const invalid1 = rows.find((r) => r.code === '2301')
    // Invalid label → normalizeStockSignalLabel rejects → signal = '' or pending
    expect(invalid1.signal === '' || invalid1.signal === STOCK_SIGNAL_PENDING_LABEL).toBe(true)

    const valid2 = rows.find((r) => r.code === '2302')
    expect(valid2.signal).toBe('順風 · 加碼有理')
    expect(valid2.tone).toBe('pos')
    expect(valid2.tailwind).toBe(true)
  })
})

// ─── 2. Sub-batch race: split fallback merge drift ─────────
// 20-row batch fails → split to 5 sub-batches of 4
// 2 sub-batches fail + 3 succeed → final result should have 12 valid rows

describe('adversarial: sub-batch race merge', () => {
  it('5 sub-batches, 2 fail 3 succeed → final merge has 12 valid, not ai-batch-failed', async () => {
    const targets = makeTargets(20)
    // Each sub-batch gets 4 targets
    // Sub-batches 0,1: all invalid (will fail semantic)
    // Sub-batches 2,3,4: all valid (will succeed)

    const requestAnalyze = vi.fn().mockImplementation(async (request) => {
      // Extract codes from userPrompt: lines like "- 2300 測試股1"
      const userPrompt = request?.userPrompt || ''
      const codeMatch = userPrompt.match(/-\s*(\d{4})/)
      const firstCode = codeMatch ? parseInt(codeMatch[1], 10) : 2300

      // Build rows for the 4 targets in this sub-batch
      const subTargets = makeTargets(4, firstCode)

      if (firstCode < 2308) {
        // Sub-batch 0 (2300-2303) or 1 (2304-2307) → semantic failure
        return responseFor(
          subTargets.map((t) => ({ code: t.code, name: t.name, signal: '減碼 1/3' }))
        )
      }
      // Sub-batch 2,3,4 → valid signals
      return responseFor(
        subTargets.map((t) => ({ code: t.code, name: t.name, signal: '穩 · 按計畫檢查' }))
      )
    })

    const result = await requestStockSignalsBatchWithSplitFallback({
      batchTargets: targets,
      requestAnalyze,
      sleepFn: vi.fn(async () => {}),
      retryDelays: [0],
      maxRetries: 0,
      logger: { warn: vi.fn() },
    })

    // The primary batch fails, then splits into sub-batches
    // 3 sub-batches succeed with 4 valid each = 12 valid
    // 2 sub-batches fail = 8 failed rows
    expect(result.failed).toBe(false) // NOT all failed → 12 valid > 0
    expect(result.result.meta.validCount).toBe(12)
    expect(result.result.meta.source).toMatch(/ai-stock-signals-batched/)
    // No status=ai-batch-failed because we have valid rows
    expect(result.result.meta.status).not.toBe('ai-batch-failed')
  })

  it('ALL sub-batches fail → final result is ai-batch-failed', async () => {
    const targets = makeTargets(8)
    const requestAnalyze = vi.fn().mockImplementation(async () => {
      // Always return invalid labels
      return responseFor([
        { code: '2300', name: '測試股1', signal: '賣出' },
        { code: '2301', name: '測試股2', signal: '賣出' },
        { code: '2302', name: '測試股3', signal: '賣出' },
        { code: '2303', name: '測試股4', signal: '賣出' },
      ])
    })

    const result = await requestStockSignalsBatchWithSplitFallback({
      batchTargets: targets,
      requestAnalyze,
      sleepFn: vi.fn(async () => {}),
      retryDelays: [0],
      maxRetries: 0,
      logger: { warn: vi.fn() },
    })

    // All sub-batches fail → should be ai-batch-failed
    expect(result.failed).toBe(true)
    expect(result.result.meta.source).toBe('ai-batch-failed')
    expect(result.result.meta.validCount).toBe(0)
  })
})

// ─── 3. Retry timing: valid → invalid → valid → keep first valid ──

describe('adversarial: retry validity preservation', () => {
  it('retry 1: valid, retry 2: invalid, retry 3: invalid → returns first valid (no retry after success)', async () => {
    // Once a valid result is returned, the runner should NOT retry
    // because semanticFailed only triggers when validCount === 0
    const targets = [{ code: '2330', name: '台積電' }]
    const requestAnalyze = vi
      .fn()
      .mockResolvedValue(responseFor([{ code: '2330', name: '台積電', signal: '穩 · 按計畫檢查' }]))

    const result = await requestStockSignalsBatchWithRetry({
      batchTargets: targets,
      requestAnalyze,
      sleepFn: vi.fn(async () => {}),
      retryDelays: [0, 0, 0],
      maxRetries: 3,
      logger: { warn: vi.fn() },
    })

    // Should succeed on first attempt, no retries
    expect(requestAnalyze).toHaveBeenCalledTimes(1)
    expect(result.failed).toBe(false)
    expect(result.result.meta.validCount).toBe(1)
  })

  it('retry 1: invalid, retry 2: valid → returns valid from retry 2', async () => {
    const targets = [{ code: '2330', name: '台積電' }]
    let attempt = 0
    const requestAnalyze = vi.fn().mockImplementation(async () => {
      attempt += 1
      if (attempt === 1) {
        // First attempt: invalid label
        return responseFor([{ code: '2330', name: '台積電', signal: '賣出' }])
      }
      // Second attempt: valid
      return responseFor([{ code: '2330', name: '台積電', signal: '穩 · 按計畫檢查' }])
    })

    const result = await requestStockSignalsBatchWithRetry({
      batchTargets: targets,
      requestAnalyze,
      sleepFn: vi.fn(async () => {}),
      retryDelays: [0, 0, 0],
      maxRetries: 3,
      logger: { warn: vi.fn() },
    })

    expect(requestAnalyze).toHaveBeenCalledTimes(2)
    expect(result.failed).toBe(false)
    expect(result.result.meta.validCount).toBe(1)
    expect(result.result.rows[0].signal).toBe('穩 · 按計畫檢查')
  })

  it('retry 1: invalid, retry 2: invalid, retry 3: valid → returns valid from retry 3', async () => {
    const targets = [{ code: '2330', name: '台積電' }]
    let attempt = 0
    const requestAnalyze = vi.fn().mockImplementation(async () => {
      attempt += 1
      if (attempt <= 2) {
        return responseFor([{ code: '2330', name: '台積電', signal: '賣出' }])
      }
      return responseFor([{ code: '2330', name: '台積電', signal: '逆風 · 留意停損' }])
    })

    const result = await requestStockSignalsBatchWithRetry({
      batchTargets: targets,
      requestAnalyze,
      sleepFn: vi.fn(async () => {}),
      retryDelays: [0, 0, 0],
      maxRetries: 3,
      logger: { warn: vi.fn() },
    })

    expect(requestAnalyze).toHaveBeenCalledTimes(3)
    expect(result.failed).toBe(false)
    expect(result.result.meta.validCount).toBe(1)
    expect(result.result.rows[0].signal).toBe('逆風 · 留意停損')
  })
})

// ─── 4. UI render verification: ai-batch-failed DOM ────────

describe('adversarial: UI render ai-batch-failed vs tone-label blindspot', () => {
  it('renders "AI 分析失敗 · 點重試" CTA when stockSignalMeta.source=ai-batch-failed (actual DOM)', () => {
    render(
      <StockBreakdownSection
        holdings={[]}
        acceptedRowKinds={['error']}
        dailyReport={buildDailyReport(
          [
            {
              code: '2330',
              name: '台積電',
              signalStatus: 'ai-batch-failed',
              aiStatus: 'ai-batch-failed',
              todayPct: 3.5, // >=3 → anomaly, visible under default 'anomaly' filter
              weight: 0.28,
            },
          ],
          {
            stockSignalMeta: {
              contractEnabled: true,
              targetCount: 1,
              validCount: 0,
              source: 'ai-batch-failed',
              status: 'ai-batch-failed',
            },
          }
        )}
      />
    )

    // Actual DOM assertion: text must appear
    const ctaText = screen.getByText(STOCK_SIGNAL_BATCH_FAILED_LABEL)
    expect(ctaText).toBeInTheDocument()

    // The compressed card should expose "warn" through the rail data attr.
    const card = ctaText.closest('.stock-breakdown-card')
    expect(card).toHaveAttribute('data-tone', 'warn')

    // Verdict should be the batch-failed verdict
    expect(screen.getByText(STOCK_SIGNAL_BATCH_FAILED_VERDICT)).toBeInTheDocument()
  })

  it('does NOT render "AI 補齊中" tone label when batch failed (not just missing)', () => {
    render(
      <StockBreakdownSection
        holdings={[]}
        acceptedRowKinds={['error']}
        dailyReport={buildDailyReport(
          [
            {
              code: '2330',
              name: '台積電',
              signalStatus: 'ai-batch-failed',
              aiStatus: 'ai-batch-failed',
              todayPct: -3.5, // strong headwind + >=3 → anomaly visible
              weight: 0.28,
            },
          ],
          {
            stockSignalMeta: {
              contractEnabled: true,
              targetCount: 1,
              validCount: 0,
              source: 'ai-batch-failed',
              status: 'ai-batch-failed',
            },
          }
        )}
      />
    )

    // Assert: "AI 補齊中" should NOT appear for ai-batch-failed
    // The legacy path (resolveLegacyMissingAiSignal) should NOT be taken
    expect(screen.queryByText(/AI 補齊中/)).not.toBeInTheDocument()

    // Assert: no legacy headwind tone like "逆風 -3.50% · AI 補齊中"
    expect(screen.queryByText(/逆風.*AI 補齊中/)).not.toBeInTheDocument()

    // Instead, should have the batch-failed label
    expect(screen.getByText(STOCK_SIGNAL_BATCH_FAILED_LABEL)).toBeInTheDocument()
  })

  it('ai-batch-failed row does NOT get tailwind/headwind classification from todayPct', () => {
    const rows = normalizeStockBreakdownRows(
      [
        {
          code: '2330',
          name: '台積電',
          signalStatus: 'ai-batch-failed',
          aiStatus: 'ai-batch-failed',
          todayPct: 5.0, // big tailwind, should NOT classify as tailwind
        },
      ],
      buildDailyReport([
        {
          code: '2330',
          signalStatus: 'ai-batch-failed',
          aiStatus: 'ai-batch-failed',
          todayPct: 5.0,
        },
      ])
    )

    const row = rows[0]
    expect(row.signal).toBe(STOCK_SIGNAL_BATCH_FAILED_LABEL)
    expect(row.tone).toBe('warn') // batch-failed tone, NOT pos
    expect(row.tailwind).toBe(false) // should NOT be classified as tailwind
    expect(row.headwind).toBe(false)
  })

  it('partial-failure mixed rows: valid rows show correct tone, invalid rows show ai-batch-failed', () => {
    const rows = normalizeStockBreakdownRows(
      [
        { code: '2300', name: 'A', signal: '順風 · 加碼有理', todayPct: 2.0 },
        {
          code: '2301',
          name: 'B',
          signalStatus: 'ai-batch-failed',
          aiStatus: 'ai-batch-failed',
          todayPct: -1.0,
        },
        { code: '2302', name: 'C', signal: '穩 · 按計畫檢查', todayPct: 0.3 },
      ],
      buildDailyReport([
        { code: '2300', signal: '順風 · 加碼有理', todayPct: 2.0 },
        {
          code: '2301',
          signalStatus: 'ai-batch-failed',
          aiStatus: 'ai-batch-failed',
          todayPct: -1.0,
        },
        { code: '2302', signal: '穩 · 按計畫檢查', todayPct: 0.3 },
      ])
    )

    const rowA = rows.find((r) => r.code === '2300')
    expect(rowA.signal).toBe('順風 · 加碼有理')
    expect(rowA.tone).toBe('pos')
    expect(rowA.tailwind).toBe(true)

    const rowB = rows.find((r) => r.code === '2301')
    expect(rowB.signal).toBe(STOCK_SIGNAL_BATCH_FAILED_LABEL)
    expect(rowB.tone).toBe('warn')
    expect(rowB.tailwind).toBe(false)
    expect(rowB.headwind).toBe(false)

    const rowC = rows.find((r) => r.code === '2302')
    expect(rowC.signal).toBe('穩 · 按計畫檢查')
    expect(rowC.tone).toBe('neutral')
  })
})
