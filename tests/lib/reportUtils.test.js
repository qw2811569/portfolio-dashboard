// @ts-check
import { describe, expect, it } from 'vitest'
import {
  mergeTargetReports,
  normalizeAnalystReportItem,
  normalizeAnalysisHistoryEntries,
  normalizeDailyReportEntry,
  normalizeReportDateKey,
} from '../../src/lib/reportUtils.js'
import {
  normalizeDailyReportEntry as normalizeDailyReportEntryFromUtils,
  normalizeAnalysisHistoryEntries as normalizeAnalysisHistoryEntriesFromUtils,
} from '../../src/utils.js'
import { readStockSignalConvictionGateState } from '../../src/lib/stockSignalContract.js'
import { isRetryEligible } from '../../src/lib/analysisRetry.js'

describe('lib/reportUtils.js', () => {
  it('normalizes unpadded client dates and padded server dates to the same report-day key', () => {
    expect(normalizeReportDateKey('2026/7/8')).toBe('2026/07/08')
    expect(normalizeReportDateKey('2026-07-08T14:05:00+08:00')).toBe('2026/07/08')
    expect(normalizeReportDateKey('2026/7/8')).toBe(normalizeReportDateKey('2026-07-08'))
  })

  it('converts ROC report dates and rejects malformed calendar dates', () => {
    expect(normalizeReportDateKey('113/07/08')).toBe('2024/07/08')
    expect(normalizeReportDateKey('2026/99/99')).toBe('')
    expect(normalizeReportDateKey('2026/02/31')).toBe('')
    expect(normalizeReportDateKey('garbage')).toBe('')
  })

  it('preserves aggregate payloads on analyst report items', () => {
    const item = normalizeAnalystReportItem({
      id: 'agg-1',
      title: '台積電 Cnyes 目標價共識',
      url: 'https://example.com',
      source: 'cnyes_aggregate',
      targetType: 'aggregate',
      aggregate: {
        medianTarget: 2352.5,
        meanTarget: 2390.17,
        min: 1900,
        max: 3030,
        firmsCount: 36,
        numEst: 36,
        rateDate: '2026-04-13',
      },
    })

    expect(item.targetType).toBe('aggregate')
    expect(item.aggregate).toEqual({
      medianTarget: 2352.5,
      meanTarget: 2390.17,
      min: 1900,
      max: 3030,
      firmsCount: 36,
      numEst: 36,
      rateDate: '2026-04-13',
    })
  })

  it('upgrades legacy daily reports with changes into pending stock signal rows', () => {
    const report = normalizeDailyReportEntry({
      id: 'legacy',
      date: '2026/05/11',
      customField: 'keep-me',
      changes: [
        { code: '2330', name: '台積電', changePct: 1.2 },
        { code: '2454', name: '聯發科', action: '減碼', changePct: -2.3 },
      ],
    })

    expect(report.customField).toBe('keep-me')
    expect(report.stockBreakdownRows).toHaveLength(2)
    expect(report.stockBreakdownRows[0]).toMatchObject({
      code: '2330',
      rowKind: 'legacy',
      signal: '',
      signalStatus: 'legacy-missing-ai',
    })
    expect(report.stockSignalMeta).toMatchObject({
      schemaVersion: 1,
      parserVersion: 1,
      targetCount: 2,
      missingCount: 2,
      source: 'legacy-upgrade',
    })
  })

  it('preserves explicit stockBreakdownRows and normalizes invalid labels', () => {
    const report = normalizeDailyReportEntry({
      id: 'explicit',
      changes: [
        { code: '2330', name: '台積電' },
        { code: '2454', name: '聯發科' },
      ],
      stockBreakdownRows: [{ code: '2330', name: '台積電', signal: '看多' }],
      stockSignalMeta: { source: 'legacy-explicit' },
    })

    expect(report.stockBreakdownRows).toHaveLength(1)
    expect(report.stockBreakdownRows[0]).toMatchObject({
      code: '2330',
      rowKind: 'error',
      signal: '',
      signalStatus: 'invalid-ai-label',
    })
    expect(report.stockSignalMeta.source).toBe('legacy-explicit')
    expect(report.stockSignalMeta.targetCount).toBe(1)
  })

  it('preserves explicit rowKind while inferring missing rowKind during stock row upgrade', () => {
    const report = normalizeDailyReportEntry({
      id: 'mixed-row-kind',
      stockBreakdownRows: [
        { code: '2330', name: '台積電', rowKind: 'fallback', signal: '順風 · 加碼有理' },
        { code: '2454', name: '聯發科', signal: '穩 · 按計畫檢查' },
      ],
      stockSignalMeta: { source: 'explicit-rows' },
    })

    expect(report.stockBreakdownRows).toEqual([
      expect.objectContaining({ code: '2330', rowKind: 'fallback' }),
      expect.objectContaining({ code: '2454', rowKind: 'ai', signalStatus: 'ok' }),
    ])
  })

  it('infers analysisStatus=failed for legacy reports with aiError and no insight', () => {
    const report = normalizeDailyReportEntry({
      id: 'timeout-record',
      date: '2026/05/12',
      analysisStage: 't1-confirmed',
      aiInsight: null,
      aiError: { message: 'AI 分析逾時，請稍後再試。', code: '20' },
      changes: [{ code: '2330', name: '台積電' }],
    })
    expect(report.analysisStatus).toBe('failed')
    expect(report.dataStage).toBe('t1-confirmed')
    expect(report.analysisStage).toBe('t1-confirmed')
  })

  it('infers analysisStatus=succeeded for legacy reports with aiInsight present', () => {
    const report = normalizeDailyReportEntry({
      id: 'legacy-success',
      date: '2026/05/11',
      analysisStage: 't1-confirmed',
      aiInsight: '今日收盤摘要 ...',
      changes: [{ code: '2330', name: '台積電' }],
    })
    expect(report.analysisStatus).toBe('succeeded')
  })

  it('honours explicit analysisStatus on the stored payload', () => {
    const report = normalizeDailyReportEntry({
      id: 'with-status',
      date: '2026/05/12',
      analysisStage: 't1-confirmed',
      analysisStatus: 'partial',
      aiInsight: 'summary text',
      changes: [{ code: '2330', name: '台積電' }],
    })
    expect(report.analysisStatus).toBe('partial')
  })

  it('preserves dataStage when explicitly stored', () => {
    const report = normalizeDailyReportEntry({
      id: 'with-data-stage',
      date: '2026/05/12',
      analysisStage: 't1-confirmed',
      dataStage: 't1-confirmed',
      aiInsight: 'summary',
      changes: [{ code: '2330', name: '台積電' }],
    })
    expect(report.dataStage).toBe('t1-confirmed')
  })

  it('legacy upgrade swaps fallback copy to timeout when aiError + no insight', () => {
    const report = normalizeDailyReportEntry({
      id: 'legacy-timeout',
      date: '2026/05/12',
      analysisStage: 't1-confirmed',
      aiInsight: null,
      aiError: { message: 'AI 分析逾時，請稍後再試。', code: '20' },
      changes: [{ code: '2330', name: '台積電' }],
    })
    expect(report.stockBreakdownRows[0].verdict).toBe('沒有個股 AI 判定。')
    expect(report.stockBreakdownRows[0].fallbackReason).toBe('timeout')
    expect(report.stockBreakdownRows[0].rowKind).toBe('legacy')
  })

  it('legacy upgrade keeps pending verdict when aiInsight present (LEGACY reason)', () => {
    const report = normalizeDailyReportEntry({
      id: 'legacy-with-insight',
      date: '2026/05/11',
      analysisStage: 't1-confirmed',
      aiInsight: '今日大盤摘要 ...',
      changes: [{ code: '2330', name: '台積電' }],
    })
    expect(report.stockBreakdownRows[0].verdict).toBe('這檔沒有判定說明。')
    expect(report.stockBreakdownRows[0].fallbackReason).toBe('legacy')
    expect(report.stockBreakdownRows[0].rowKind).toBe('legacy')
  })

  it('legacy upgrade uses not-run copy when nothing has been generated', () => {
    const report = normalizeDailyReportEntry({
      id: 'legacy-empty',
      date: '2026/05/10',
      analysisStage: 't0-preliminary',
      changes: [{ code: '2330', name: '台積電' }],
    })
    expect(report.stockBreakdownRows[0].verdict).toBe('沒有個股 AI 判定。')
    expect(report.stockBreakdownRows[0].fallbackReason).toBe('not-run')
    expect(report.stockBreakdownRows[0].rowKind).toBe('legacy')
  })

  it('infers retryable=true for legacy failed reports without explicit retryCount', () => {
    const report = normalizeDailyReportEntry({
      id: 'legacy-failed',
      date: '2026/05/12',
      analysisStage: 't1-confirmed',
      aiInsight: null,
      aiError: { message: 'AI 分析逾時', code: '20' },
      changes: [{ code: '2330', name: '台積電' }],
    })
    expect(report.analysisStatus).toBe('failed')
    expect(report.retryCount).toBe(0)
    expect(report.retryable).toBe(true)
  })

  it('persists boolean validCount as failed and makes the report eligible only after five minutes', () => {
    const lastRetryAt = Date.parse('2026-04-02T10:00:00.000Z')
    const report = normalizeDailyReportEntry({
      id: 'malformed-ai-meta',
      date: '2026/04/02',
      analysisStage: 't1-confirmed',
      aiInsight: 'AI 摘要存在，但個股 meta 型別錯誤。',
      stockSignalMeta: {
        contractEnabled: true,
        targetCount: 1,
        validCount: true,
        source: 'ai-stock-signals',
      },
      retryCount: 0,
      lastRetryAt,
    })

    expect(report).toMatchObject({
      analysisStatus: 'failed',
      retryCount: 0,
      retryable: true,
      lastRetryAt,
      stockSignalMeta: { targetCount: 1, validCount: null },
    })
    expect(isRetryEligible({ report, now: lastRetryAt + 5 * 60 * 1000 - 1 })).toBe(false)
    expect(isRetryEligible({ report, now: lastRetryAt + 5 * 60 * 1000 })).toBe(true)
  })

  it('respects stored retryCount and retryable on legacy upgrade', () => {
    const report = normalizeDailyReportEntry({
      id: 'legacy-retried-twice',
      date: '2026/05/12',
      analysisStage: 't1-confirmed',
      analysisStatus: 'failed',
      aiInsight: null,
      retryCount: 2,
      lastRetryAt: 1_500_000_000_000,
      changes: [{ code: '2330', name: '台積電' }],
    })
    expect(report.retryCount).toBe(2)
    expect(report.lastRetryAt).toBe(1_500_000_000_000)
    expect(report.retryable).toBe(true)
  })

  it('marks retryable=false when retryCount exhausted', () => {
    const report = normalizeDailyReportEntry({
      id: 'legacy-retried-maxed',
      date: '2026/05/12',
      analysisStage: 't1-confirmed',
      analysisStatus: 'failed',
      aiInsight: null,
      retryCount: 3,
      changes: [{ code: '2330', name: '台積電' }],
    })
    expect(report.retryCount).toBe(3)
    expect(report.retryable).toBe(false)
  })

  it('delegates the legacy src/utils normalizers through reportUtils', () => {
    const normalized = normalizeDailyReportEntryFromUtils({
      id: 'utils-legacy',
      changes: [{ code: '2330', name: '台積電' }],
    })
    const history = normalizeAnalysisHistoryEntriesFromUtils([
      { id: 1, date: '2026/05/11', changes: [{ code: '2330', name: '台積電' }] },
    ])

    expect(normalized.stockSignalMeta.source).toBe('legacy-upgrade')
    expect(history[0].stockBreakdownRows).toHaveLength(1)
  })

  it('keeps same-date same-version t0 and t1 analysis history entries', () => {
    const normalized = normalizeAnalysisHistoryEntries([
      {
        id: 2001,
        date: '2026/06/05',
        time: '14:30',
        analysisStage: 't0-preliminary',
        analysisVersion: 1,
        aiInsight: 'T0 preliminary report',
      },
      {
        id: 2002,
        date: '2026/06/05',
        time: '21:30',
        analysisStage: 't1-confirmed',
        analysisVersion: 1,
        aiInsight: 'T1 confirmed report',
      },
    ])

    expect(normalized.map((entry) => entry.id)).toEqual([2002, 2001])
    expect(normalized.map((entry) => entry.analysisStage)).toEqual([
      't1-confirmed',
      't0-preliminary',
    ])
  })

  it('collapses same-id analysis history entries to the newest stage or generatedAt', () => {
    const prelim = {
      id: 501,
      date: '2026/12/23',
      marketDate: '2026-12-23',
      reportFormat: 'fixed',
      fixedMarketNote: { schemaVersion: 1, kind: 'closing', dataDate: '2026-12-23', blocks: [{}] },
      analysisStage: 't0-preliminary',
      analysisStatus: 'partial',
      generatedAt: '2026-12-23T14:35:00.000Z',
    }
    const prelimNewer = {
      ...prelim,
      generatedAt: '2026-12-23T14:50:00.000Z',
    }
    const confirmed = {
      ...prelim,
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      generatedAt: '2026-12-23T14:55:00.000Z',
    }

    const forward = normalizeAnalysisHistoryEntries([prelim, confirmed])
    expect(forward).toHaveLength(1)
    expect(forward[0].analysisStage).toBe('t1-confirmed')

    const backward = normalizeAnalysisHistoryEntries([confirmed, prelim])
    expect(backward).toHaveLength(1)
    expect(backward[0].analysisStage).toBe('t1-confirmed')

    const sameStageForward = normalizeAnalysisHistoryEntries([prelim, prelimNewer])
    expect(sameStageForward).toHaveLength(1)
    expect(sameStageForward[0].generatedAt).toBe('2026-12-23T14:50:00.000Z')

    const sameStageBackward = normalizeAnalysisHistoryEntries([prelimNewer, prelim])
    expect(sameStageBackward).toHaveLength(1)
    expect(sameStageBackward[0].generatedAt).toBe('2026-12-23T14:50:00.000Z')
  })

  // Sprint 4 §1 R2 (Codex review) — conviction-tier meta survives report
  // normalization + rehydration. Without these fields the gate is
  // observable in the extractor but disappears when the report is
  // saved to history or reloaded across tabs.
  it('preserves convictionHighCount / convictionGateLimit / convictionGateStatus through normalization', () => {
    const normalized = normalizeDailyReportEntry({
      id: 'r1',
      date: '2026/05/20',
      time: '15:00',
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      stockSignalMeta: {
        schemaVersion: 1,
        parserVersion: 1,
        contractEnabled: true,
        source: 'ai-stock-signals',
        convictionHighCount: 4,
        convictionGateLimit: 3,
        convictionGateStatus: 'too-many-high-conviction',
      },
    })
    expect(normalized.stockSignalMeta.convictionHighCount).toBe(4)
    expect(normalized.stockSignalMeta.convictionGateLimit).toBe(3)
    expect(normalized.stockSignalMeta.convictionGateStatus).toBe('too-many-high-conviction')
  })

  it('omits conviction fields when the source meta does not carry them', () => {
    const normalized = normalizeDailyReportEntry({
      id: 'r2',
      date: '2026/05/20',
      time: '15:00',
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      stockSignalMeta: {
        schemaVersion: 1,
        parserVersion: 1,
        contractEnabled: true,
        source: 'ai-stock-signals',
      },
    })
    expect(normalized.stockSignalMeta.convictionHighCount).toBeUndefined()
    expect(normalized.stockSignalMeta.convictionGateStatus).toBeUndefined()
  })

  // Sprint 5 Phase 0 A2 — explicit `null` on conviction fields must NOT
  // coerce to 0 (per memory feedback_number_null_zero_trap, this is the
  // 4th time the codebase has shipped this exact bug pattern). Both
  // `undefined` (field absent) and explicit `null` (field present but
  // unknown) should yield "absent" in the normalized meta — not a fake 0.
  it('treats explicit null on convictionHighCount / convictionGateLimit as absent (not 0)', () => {
    const normalized = normalizeDailyReportEntry({
      id: 'r3',
      date: '2026/05/20',
      time: '15:00',
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      stockSignalMeta: {
        schemaVersion: 1,
        parserVersion: 1,
        contractEnabled: true,
        source: 'ai-stock-signals',
        convictionHighCount: null,
        convictionGateLimit: null,
        convictionGateStatus: null,
      },
    })
    expect(normalized.stockSignalMeta.convictionHighCount).toBeUndefined()
    expect(normalized.stockSignalMeta.convictionGateLimit).toBeUndefined()
    expect(normalized.stockSignalMeta.convictionGateStatus).toBeUndefined()
  })

  it('preserves explicit null on stock-signal counts and omits optional null counts during normalization', () => {
    const normalized = normalizeDailyReportEntry({
      id: 'r-null-counts',
      date: '2026/05/20',
      time: '15:00',
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      stockSignalMeta: {
        schemaVersion: 1,
        parserVersion: 1,
        contractEnabled: true,
        source: 'ai-stock-signals',
        targetCount: null,
        parsedCount: null,
        validCount: null,
        missingCount: null,
        invalidCount: null,
        extraCount: null,
        rejectedCount: null,
        convictionHighCount: null,
        convictionGateLimit: null,
        convictionGateStatus: 'ok',
      },
    })
    expect(normalized.stockSignalMeta.targetCount).toBeNull()
    expect(normalized.stockSignalMeta.parsedCount).toBeNull()
    expect(normalized.stockSignalMeta.validCount).toBeNull()
    expect(normalized.stockSignalMeta.missingCount).toBeNull()
    expect(normalized.stockSignalMeta.invalidCount).toBeNull()
    expect(normalized.stockSignalMeta.extraCount).toBeNull()
    expect(Object.prototype.hasOwnProperty.call(normalized.stockSignalMeta, 'rejectedCount')).toBe(
      false
    )
    expect(normalized.stockSignalMeta.convictionHighCount).toBeUndefined()
    expect(normalized.stockSignalMeta.convictionGateLimit).toBeUndefined()
    expect(normalized.stockSignalMeta.convictionGateStatus).toBeUndefined()
  })

  it('PD-85 #12/#13: preserves null for unreadable finmindDataCount and parses formatted 1,234', () => {
    for (const bad of [undefined, null, '', '—', true]) {
      const input = { id: 'r-bad-fm', date: '2026/05/20', analysisStage: 't1-confirmed' }
      if (bad !== undefined) input.finmindDataCount = bad
      expect(normalizeDailyReportEntry(input).finmindDataCount).toBeNull()
    }
    expect(
      normalizeDailyReportEntry({
        id: 'r-zero-fm',
        date: '2026/05/20',
        analysisStage: 't1-confirmed',
        finmindDataCount: 0,
      }).finmindDataCount
    ).toBe(0)
    expect(
      normalizeDailyReportEntry({
        id: 'r-fmt-fm',
        date: '2026/05/20',
        analysisStage: 't1-confirmed',
        finmindDataCount: '1,234',
        stockSignalMeta: {
          contractEnabled: true,
          targetCount: '1,234',
          validCount: '1,234',
          source: 'ai-stock-signals',
        },
      })
    ).toMatchObject({
      finmindDataCount: 1234,
      stockSignalMeta: { targetCount: 1234, validCount: 1234 },
    })
  })

  it('omits optional stock-signal counts for boolean and garbage values during normalization', () => {
    const normalized = normalizeDailyReportEntry({
      id: 'r-hostile-counts',
      date: '2026/05/20',
      time: '15:00',
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      stockSignalMeta: {
        schemaVersion: 1,
        parserVersion: 1,
        contractEnabled: true,
        source: 'ai-stock-signals',
        rejectedCount: true,
        convictionHighCount: false,
        convictionGateLimit: 'N/A',
        convictionGateStatus: 'too-many-high-conviction',
      },
    })
    expect(Object.prototype.hasOwnProperty.call(normalized.stockSignalMeta, 'rejectedCount')).toBe(
      false
    )
    expect(normalized.stockSignalMeta.convictionHighCount).toBeUndefined()
    expect(normalized.stockSignalMeta.convictionGateLimit).toBeUndefined()
    expect(normalized.stockSignalMeta.convictionGateStatus).toBeUndefined()
  })

  it('preserves explicit string-zero optional stock-signal counts during normalization', () => {
    const normalized = normalizeDailyReportEntry({
      id: 'r-zero-counts',
      date: '2026/05/20',
      time: '15:00',
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      stockSignalMeta: {
        schemaVersion: 1,
        parserVersion: 1,
        contractEnabled: true,
        source: 'ai-stock-signals',
        rejectedCount: '0',
        convictionHighCount: '0',
        convictionGateLimit: '3',
        convictionGateStatus: 'ok',
      },
    })
    expect(normalized.stockSignalMeta.rejectedCount).toBe(0)
    expect(normalized.stockSignalMeta.convictionHighCount).toBe(0)
    expect(normalized.stockSignalMeta.convictionGateLimit).toBe(3)
    expect(normalized.stockSignalMeta.convictionGateStatus).toBe('ok')
  })

  it('keeps the downstream conviction gate helper state-gated after report rehydration', () => {
    const absent = normalizeDailyReportEntry({
      id: 'r-absent-gate',
      date: '2026/05/20',
      time: '15:00',
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      stockSignalMeta: {
        schemaVersion: 1,
        parserVersion: 1,
        contractEnabled: true,
        source: 'ai-stock-signals',
        convictionHighCount: null,
        convictionGateLimit: null,
        convictionGateStatus: null,
      },
    })
    expect(readStockSignalConvictionGateState(absent.stockSignalMeta)).toEqual({ state: 'absent' })

    const failed = normalizeDailyReportEntry({
      id: 'r-failed-gate',
      date: '2026/05/20',
      time: '15:00',
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      stockSignalMeta: {
        schemaVersion: 1,
        parserVersion: 1,
        contractEnabled: true,
        source: 'ai-stock-signals',
        convictionHighCount: '4',
        convictionGateLimit: '3',
        convictionGateStatus: 'too-many-high-conviction',
      },
    })
    expect(readStockSignalConvictionGateState(failed.stockSignalMeta)).toEqual({
      state: 'measured-failed',
      convictionHighCount: 4,
      convictionGateLimit: 3,
    })
  })

  // Sprint 5 Phase 0 R1 (Qwen Phase 0 review fix 4) — atomic tri-state:
  // status-only or count-only meta must NOT emit a partial gate. The A3
  // contract says all three fields are present-together or absent-together;
  // anything else lets the UI render measured-ok for a gate that never ran.
  it('treats status-only meta (count + limit null) as fully Absent', () => {
    const normalized = normalizeDailyReportEntry({
      id: 'r5',
      date: '2026/05/20',
      time: '15:00',
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      stockSignalMeta: {
        schemaVersion: 1,
        parserVersion: 1,
        contractEnabled: true,
        source: 'ai-stock-signals',
        convictionGateStatus: 'ok',
        convictionHighCount: null,
        convictionGateLimit: null,
      },
    })
    // All three must be undefined — status alone is not enough to claim
    // "gate measured + passed".
    expect(normalized.stockSignalMeta.convictionGateStatus).toBeUndefined()
    expect(normalized.stockSignalMeta.convictionHighCount).toBeUndefined()
    expect(normalized.stockSignalMeta.convictionGateLimit).toBeUndefined()
  })

  it('treats count+limit-only meta (status missing) as fully Absent', () => {
    const normalized = normalizeDailyReportEntry({
      id: 'r6',
      date: '2026/05/20',
      time: '15:00',
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      stockSignalMeta: {
        schemaVersion: 1,
        parserVersion: 1,
        contractEnabled: true,
        source: 'ai-stock-signals',
        convictionHighCount: 2,
        convictionGateLimit: 3,
      },
    })
    expect(normalized.stockSignalMeta.convictionHighCount).toBeUndefined()
    expect(normalized.stockSignalMeta.convictionGateLimit).toBeUndefined()
    expect(normalized.stockSignalMeta.convictionGateStatus).toBeUndefined()
  })

  // A1 contract — when the source meta uses the centralized constant,
  // it should still flow through normalization unchanged.
  it('preserves the STOCK_SIGNAL_CONVICTION_HIGH_LIMIT value through normalization', () => {
    const normalized = normalizeDailyReportEntry({
      id: 'r4',
      date: '2026/05/20',
      time: '15:00',
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      stockSignalMeta: {
        schemaVersion: 1,
        parserVersion: 1,
        contractEnabled: true,
        source: 'ai-stock-signals',
        convictionHighCount: 2,
        convictionGateLimit: 3,
        convictionGateStatus: 'ok',
      },
    })
    expect(normalized.stockSignalMeta.convictionGateLimit).toBe(3)
  })

  // Sprint 5 Phase 2 C1 R4 (Codex + Qwen P2 / Codex P3) — schema lock
  // for accuracyDebriefAudit on rehydration.
  describe('accuracyDebriefAudit schema lock', () => {
    it('rehydrates absent field as null (legacy reports)', () => {
      const normalized = normalizeDailyReportEntry({
        id: 'r-no-audit',
        date: '2026-05-20',
        time: '15:00',
        analysisStage: 't1-confirmed',
        analysisStatus: 'succeeded',
      })
      expect(normalized.accuracyDebriefAudit).toBeNull()
    })

    it('preserves a valid runtime-produced shape', () => {
      const normalized = normalizeDailyReportEntry({
        id: 'r-valid-audit',
        date: '2026-05-20',
        time: '15:00',
        analysisStage: 't1-confirmed',
        analysisStatus: 'succeeded',
        accuracyDebriefAudit: {
          provided: true,
          complied: true,
          citedDates: ['2026-05-19'],
          citedTitles: ['聯發科法說'],
        },
      })
      expect(normalized.accuracyDebriefAudit).toEqual({
        provided: true,
        complied: true,
        citedDates: ['2026-05-19'],
        citedTitles: ['聯發科法說'],
      })
    })

    it('enforces tri-state invariant: provided=false → complied=null + empty arrays', () => {
      // R3 finding: a malformed input could rehydrate to
      // { provided: false, complied: true } — impossible in runtime.
      const normalized = normalizeDailyReportEntry({
        id: 'r-impossible',
        date: '2026-05-20',
        time: '15:00',
        analysisStage: 't1-confirmed',
        analysisStatus: 'succeeded',
        accuracyDebriefAudit: {
          provided: 'yes', // not strict-true → coerces to provided=false
          complied: true,
          citedDates: ['2026-05-19'],
          citedTitles: ['聯發科法說'],
        },
      })
      expect(normalized.accuracyDebriefAudit).toEqual({
        provided: false,
        complied: null,
        citedDates: [],
        citedTitles: [],
      })
    })

    it('drops non-string/non-number cited entries (no [object Object] coercion)', () => {
      // R3 Qwen F5: String(object) coerces to "[object Object]" — must drop.
      const normalized = normalizeDailyReportEntry({
        id: 'r-malformed-arrays',
        date: '2026-05-20',
        time: '15:00',
        analysisStage: 't1-confirmed',
        analysisStatus: 'succeeded',
        accuracyDebriefAudit: {
          provided: true,
          complied: true,
          citedDates: [{ fake: 'date' }, '2026-05-19', null, true],
          citedTitles: [{ fake: 'title' }, '聯發科法說', undefined, 123],
        },
      })
      expect(normalized.accuracyDebriefAudit?.citedDates).toEqual(['2026-05-19'])
      expect(normalized.accuracyDebriefAudit?.citedTitles).toEqual(['聯發科法說', '123'])
    })

    it('drops cited date entries that do not match canonical YYYY-MM-DD form', () => {
      const normalized = normalizeDailyReportEntry({
        id: 'r-bad-dates',
        date: '2026-05-20',
        time: '15:00',
        analysisStage: 't1-confirmed',
        analysisStatus: 'succeeded',
        accuracyDebriefAudit: {
          provided: true,
          complied: true,
          // '2026/5/19' is the production storage shape; the audit
          // canonicalizes BEFORE storing, so a non-canonical entry on
          // disk indicates corruption — drop it rather than rendering.
          citedDates: ['2026-05-19', '2026/5/19', '20260519', '', '   '],
          citedTitles: [],
        },
      })
      expect(normalized.accuracyDebriefAudit?.citedDates).toEqual(['2026-05-19'])
    })

    it('idempotent: normalize(normalize(x)) === normalize(x)', () => {
      const input = {
        id: 'r-idempotent',
        date: '2026-05-20',
        time: '15:00',
        analysisStage: 't1-confirmed',
        analysisStatus: 'succeeded',
        accuracyDebriefAudit: {
          provided: true,
          complied: false,
          citedDates: ['2026-05-19'],
          citedTitles: ['聯發科法說'],
        },
      }
      const once = normalizeDailyReportEntry(input)
      const twice = normalizeDailyReportEntry(once)
      expect(twice.accuracyDebriefAudit).toEqual(once.accuracyDebriefAudit)
    })
  })

  describe('PD-85 #14/#17/#18 · analysisVersion and same-day ordering', () => {
    it.each([
      ['missing', undefined],
      ['null', null],
      ['empty string', ''],
      ['em-dash', '—'],
    ])(
      '#14: keeps analysisVersion=null (not 1) when %s and avoids colliding with v1',
      (_label, badVer) => {
        const v1 = {
          id: 101,
          date: '2026/05/16',
          time: '14:03',
          analysisStage: 't0-preliminary',
          analysisVersion: 1,
          totalTodayPnl: 100,
        }
        const noVer = {
          id: 202,
          date: '2026/05/16',
          time: '18:40',
          analysisStage: 't0-preliminary',
          totalTodayPnl: 500,
        }
        if (badVer !== undefined) noVer.analysisVersion = badVer
        expect(normalizeDailyReportEntry(noVer).analysisVersion).toBeNull()
        const entries = normalizeAnalysisHistoryEntries([v1, noVer])
        expect(entries).toHaveLength(2)
        expect(entries.map((e) => e.totalTodayPnl)).toEqual([500, 100])
      }
    )

    it.each([
      ['missing', undefined],
      ['null', null],
      ['empty string', ''],
      ['em-dash', '—'],
      ['formatted 1,234', '1,234'],
    ])(
      '#17: orders newer same-day report (+999) before id=100 (+100) when id=%s',
      (_label, badId) => {
        const older = {
          id: 100,
          date: '2026/05/16',
          time: '14:30',
          analysisStage: 't1-confirmed',
          analysisVersion: 1,
          totalTodayPnl: 100,
        }
        const newer = {
          date: '2026/05/16',
          time: '18:40',
          analysisStage: 't1-confirmed',
          analysisVersion: 1,
          totalTodayPnl: 999,
        }
        if (badId !== undefined) newer.id = badId

        const entries = normalizeAnalysisHistoryEntries([older, newer])
        expect(entries[0].totalTodayPnl).toBe(999)
      }
    )

    it('keeps multi-day history sorted by date descending before version', () => {
      const olderDayV2 = {
        id: 200,
        date: '2026/04/10',
        time: '18:40',
        analysisStage: 't1-confirmed',
        analysisVersion: 2,
      }
      const newerDayV1 = {
        id: 100,
        date: '2026/04/11',
        time: '14:03',
        analysisStage: 't0-preliminary',
        analysisVersion: 1,
      }
      const entries = normalizeAnalysisHistoryEntries([olderDayV2, newerDayV1])
      expect(entries.map((e) => e.date)).toEqual(['2026/04/11', '2026/04/10'])
    })

    it('parses formatted analysisVersion="1,234" as 1234', () => {
      expect(
        normalizeDailyReportEntry({
          id: 300,
          date: '2026/05/16',
          analysisVersion: '1,234',
        }).analysisVersion
      ).toBe(1234)
    })
  })
})

it('target merge compatibility retains unknown dates, distinct values and complete provenance', () => {
  const original = {
    code: 'SYNTH',
    firm: 'Firm A',
    target: 120,
    date: null,
    documentHash: 'one',
    provenance: { evidenceKind: 'unknown' },
  }
  const other = { ...original, target: 140, documentHash: 'two' }
  expect(mergeTargetReports([original], [original, other])).toEqual([original, other])
  expect(
    normalizeAnalystReportItem({ ...original, id: 'fixture', title: 'Synthetic report' }).provenance
  ).toEqual(original.provenance)
})
