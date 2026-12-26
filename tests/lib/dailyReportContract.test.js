// @ts-check
import { describe, expect, it, vi } from 'vitest'

import {
  DAILY_REPORT_USABLE_TIER,
  compareDailyReportsByCanonicalPriority,
  countAcceptedStockSignalRows,
  filterDailyReportsByUsability,
  getDailyReportStockSignalValidCount,
  getReportUsableTier,
  inferRowKind,
  isDiagnosticDailyReport,
  isExportableDailyReport,
  isFullUsableDailyReport,
  isNewerVersionOfSameReport,
  isSameDailyReportVersion,
  isSummaryUsableDailyReport,
  isUsableDailyReport,
  selectLatestDailyReport,
  withDailyReportUsability,
} from '../../src/lib/dailyReportContract.js'
import {
  BAD_DAILY_REPORT_2026_05_13,
  GOOD_DAILY_REPORT_2026_05_12,
} from '../fixtures/dailyReports.js'

describe('lib/dailyReportContract.js', () => {
  it.each([
    ['explicit ai', { rowKind: 'ai' }, 'ai'],
    ['explicit fallback', { rowKind: 'fallback' }, 'fallback'],
    ['explicit error', { rowKind: 'error' }, 'error'],
    ['explicit legacy', { rowKind: 'legacy' }, 'legacy'],
    ['legacy signal alias', { rowKind: 'signal' }, 'ai'],
    ['parserError', { parserError: 'bad json' }, 'error'],
    ['parseError', { parseError: 'bad json' }, 'error'],
    ['batch failed status', { aiStatus: 'ai-batch-failed' }, 'error'],
    ['invalid label status', { signalStatus: 'invalid-ai-label' }, 'error'],
    ['missing signal status', { coverageStatus: 'missing-ai-signal' }, 'error'],
    ['batch failed fallback reason', { fallbackReason: 'ai-batch-failed' }, 'error'],
    ['timeout fallback reason', { fallbackReason: 'timeout' }, 'fallback'],
    ['not-run fallback reason', { fallbackReason: 'not-run' }, 'fallback'],
    ['disabled-by-flag status', { aiStatus: 'disabled-by-flag' }, 'fallback'],
    ['missing-ai-row status', { signalStatus: 'missing-ai-row' }, 'fallback'],
    ['no-signal status', { aiStatus: 'no-signal-for-this-stock' }, 'fallback'],
    ['valid ok signal', { signal: '穩 · 按計畫檢查', aiStatus: 'ok', signalStatus: 'ok' }, 'ai'],
    ['legacy missing status', { signalStatus: 'legacy-missing-ai' }, 'legacy'],
    ['unmarked signal fails closed', { signal: '穩 · 按計畫檢查' }, 'legacy'],
    ['empty row fails closed', {}, 'legacy'],
  ])('infers rowKind: %s', (_label, row, expected) => {
    expect(inferRowKind(row)).toBe(expected)
  })

  it('counts accepted stock signal rows from row-level evidence only', () => {
    const report = {
      stockSignalMeta: { validCount: 99 },
      stockBreakdownRows: [
        { code: '2330', rowKind: 'ai', signal: '順風 · 加碼有理' },
        { code: '2454', rowKind: 'signal', signal: '穩 · 按計畫檢查' },
        { code: '3008', aiStatus: 'ok', signalStatus: 'ok', signal: '逆風 · 留意停損' },
        { code: '1101', rowKind: 'fallback', signal: '順風 · 加碼有理' },
        { code: '1216', rowKind: 'error', signal: '順風 · 加碼有理' },
        { code: '2317', rowKind: 'ai', signal: '' },
        { code: '2412', signal: '穩 · 按計畫檢查' },
      ],
    }

    expect(countAcceptedStockSignalRows(report, ['ai'])).toBe(3)
    expect(countAcceptedStockSignalRows(report, ['ai', 'fallback'])).toBe(4)
    expect(countAcceptedStockSignalRows(report, ['legacy'])).toBe(1)
  })

  it('classifies the 2026-05-13 live failed report as unusable', () => {
    expect(getReportUsableTier(BAD_DAILY_REPORT_2026_05_13)).toBe(DAILY_REPORT_USABLE_TIER.UNUSABLE)
    expect(isFullUsableDailyReport(BAD_DAILY_REPORT_2026_05_13)).toBe(false)
    expect(getDailyReportStockSignalValidCount(BAD_DAILY_REPORT_2026_05_13)).toBe(0)
  })

  it('classifies the previous succeeded report as full usable', () => {
    expect(getReportUsableTier(GOOD_DAILY_REPORT_2026_05_12)).toBe(DAILY_REPORT_USABLE_TIER.FULL)
    expect(isFullUsableDailyReport(GOOD_DAILY_REPORT_2026_05_12)).toBe(true)
    expect(getDailyReportStockSignalValidCount(GOOD_DAILY_REPORT_2026_05_12)).toBe(20)
  })

  it('treats insight-only reports without valid stock signals as summary usable', () => {
    const report = {
      id: 1,
      date: '2026/05/14',
      analysisStatus: 'partial',
      aiInsight: '組合層摘要已完成，但個股判定尚未補齊。',
      stockSignalMeta: { targetCount: 2, validCount: 0 },
    }

    expect(getReportUsableTier(report)).toBe(DAILY_REPORT_USABLE_TIER.SUMMARY)
    expect(isSummaryUsableDailyReport(report)).toBe(true)
    expect(isFullUsableDailyReport(report)).toBe(false)
    // 2026-06-09 dogfood fix · SUMMARY archive must still be exportable as PDF.
    expect(isExportableDailyReport(report)).toBe(true)
  })

  it('isExportableDailyReport accepts FULL and SUMMARY tiers but blocks DATA_ONLY / UNUSABLE', () => {
    expect(isExportableDailyReport(GOOD_DAILY_REPORT_2026_05_12)).toBe(true)

    expect(
      isExportableDailyReport({
        date: '2026/05/14',
        analysisStatus: 'partial',
        aiInsight: '組合層摘要已完成，但個股判定尚未補齊。',
        stockSignalMeta: { targetCount: 2, validCount: 0 },
      })
    ).toBe(true)

    expect(
      isExportableDailyReport({
        date: '2026/05/14',
        analysisStatus: 'succeeded',
        aiInsight: null,
        stockSignalMeta: { targetCount: 2, validCount: 1 },
        rows: [{ code: '2330', rowKind: 'ai', signalLabel: '順風 +1.2%' }],
      })
    ).toBe(false)

    expect(isExportableDailyReport({})).toBe(false)
    expect(isExportableDailyReport(null)).toBe(false)
  })

  it('classifies data-only tier when validCount > 0 but no aiInsight', () => {
    expect(
      getReportUsableTier({
        aiInsight: null,
        analysisStatus: 'succeeded',
        stockSignalMeta: { contractEnabled: true, validCount: 5 },
      })
    ).toBe(DAILY_REPORT_USABLE_TIER.DATA_ONLY)
  })

  it('does not classify applicable-only FinMind confirmation as data-only evidence', () => {
    expect(
      getReportUsableTier({
        aiInsight: null,
        analysisStatus: 'succeeded',
        stockSignalMeta: { contractEnabled: true, validCount: 0 },
        finmindConfirmation: {
          confirmedDatasets: 0,
          applicableDatasets: 4,
        },
      })
    ).toBe(DAILY_REPORT_USABLE_TIER.UNUSABLE)
  })

  it('surfaces a FinMind-confirmed day as DATA_ONLY even when the AI step failed (freshness carve-out)', () => {
    // Real jcv-dev shape 2026-07-09: the AI narrative sub-step failed (aiError +
    // analysisStatus 'failed' + _diagnosticOnly) but FinMind numbers are fully
    // confirmed with 20 per-stock rows. It must surface (DATA_ONLY) so the daily
    // page walks back to the last COMPLETE trading day instead of freezing 16
    // days earlier at the last AI-narrated report.
    const confirmedButAiFailed = {
      marketDate: '2026-07-09',
      analysisStatus: 'failed',
      _diagnosticOnly: true,
      aiInsight: null,
      aiError: { message: 'Missing or invalid auth claim' },
      finmindConfirmation: { status: 'confirmed', confirmedDatasets: 65 },
      stockBreakdownRows: [{ code: '2330', signal: '順風' }],
    }
    expect(getReportUsableTier(confirmedButAiFailed)).toBe(DAILY_REPORT_USABLE_TIER.DATA_ONLY)
    expect(isDiagnosticDailyReport(confirmedButAiFailed)).toBe(false)
    // Still NOT exportable — no aiInsight, so PDF export + READY headline stay blocked.
    expect(isExportableDailyReport(confirmedButAiFailed)).toBe(false)
  })

  it('does NOT surface an intraday/preliminary day (confirmedDatasets 0) — stays hidden per R2', () => {
    // Real jcv-dev shape 2026-07-10: intraday, finmindConfirmation status
    // 'preliminary' + confirmedDatasets 0. The carve-out must NOT fire, so the
    // half-baked in-progress day is never surfaced over the confirmed 07-09.
    const preliminary = {
      marketDate: '2026-07-10',
      analysisStatus: 'failed',
      _diagnosticOnly: true,
      aiInsight: null,
      aiError: { message: 'Missing or invalid auth claim' },
      finmindConfirmation: { status: 'preliminary', confirmedDatasets: 0 },
      stockBreakdownRows: [{ code: '2330', signal: '順風' }],
    }
    expect(getReportUsableTier(preliminary)).toBe(DAILY_REPORT_USABLE_TIER.UNUSABLE)
    expect(isDiagnosticDailyReport(preliminary)).toBe(true)
  })

  it('keeps in-flight (pending/running) reports UNUSABLE even when FinMind is confirmed', () => {
    // The carve-out exempts only 'failed' + aiError — a still-running day must
    // not surface early just because its FinMind datasets already confirmed.
    const runningConfirmed = {
      marketDate: '2026-07-10',
      analysisStatus: 'running',
      aiInsight: null,
      finmindConfirmation: { status: 'confirmed', confirmedDatasets: 65 },
      stockBreakdownRows: [{ code: '2330', signal: '順風' }],
    }
    expect(getReportUsableTier(runningConfirmed)).toBe(DAILY_REPORT_USABLE_TIER.UNUSABLE)
  })

  it('data-only beats UNUSABLE in compare', () => {
    const dataOnly = {
      id: 1,
      marketDate: '2026-05-16',
      analysisStatus: 'succeeded',
      aiInsight: null,
      stockSignalMeta: { contractEnabled: true, validCount: 5 },
    }
    const unusable = {
      id: 2,
      marketDate: '2026-05-16',
      analysisStatus: 'failed',
      aiInsight: null,
      stockSignalMeta: { contractEnabled: true, validCount: 0 },
    }

    expect(compareDailyReportsByCanonicalPriority(dataOnly, unusable)).toBeLessThan(0)
  })

  it('requiredLevel=data-only filters out only unusable reports', () => {
    const dataOnly = {
      id: 1,
      analysisStatus: 'succeeded',
      aiInsight: null,
      stockSignalMeta: { contractEnabled: true, validCount: 5 },
    }
    const reports = [BAD_DAILY_REPORT_2026_05_13, dataOnly, GOOD_DAILY_REPORT_2026_05_12]

    expect(isUsableDailyReport(dataOnly, 'data-only')).toBe(true)
    expect(filterDailyReportsByUsability(reports, { requiredLevel: 'data-only' })).toEqual([
      dataOnly,
      GOOD_DAILY_REPORT_2026_05_12,
    ])
  })

  it('selects the latest full usable report instead of a newer failed head', () => {
    const selected = selectLatestDailyReport({
      dailyReport: BAD_DAILY_REPORT_2026_05_13,
      history: [BAD_DAILY_REPORT_2026_05_13, GOOD_DAILY_REPORT_2026_05_12],
      requiredLevel: 'full',
    })

    expect(selected).toMatchObject({
      id: GOOD_DAILY_REPORT_2026_05_12.id,
      usableTier: DAILY_REPORT_USABLE_TIER.FULL,
      usable: true,
      canonical: true,
    })
  })

  it('recognizes diagnostic report aliases for tagged and legacy failed reports', () => {
    expect(isDiagnosticDailyReport({ _diagnosticOnly: true })).toBe(true)
    expect(isDiagnosticDailyReport({ historyVisibility: 'diagnostic' })).toBe(true)
    expect(isDiagnosticDailyReport({ analysisStatus: 'failed' })).toBe(true)
    expect(isDiagnosticDailyReport({ analysisStatus: 'succeeded' })).toBe(false)
  })

  it('excludes diagnostic reports from latest selection by default', () => {
    const olderUsable = {
      id: 'older-usable',
      marketDate: '2026-05-15',
      analysisStatus: 'succeeded',
      aiInsight: 'older usable',
      stockSignalMeta: { contractEnabled: true, validCount: 1, source: 'ai-stock-signals' },
      stockBreakdownRows: [{ code: '2330', signal: '穩 · 按計畫檢查', rowKind: 'ai' }],
    }
    const taggedDiagnostic = {
      ...olderUsable,
      id: 'tagged-diagnostic',
      marketDate: '2026-05-16',
      _diagnosticOnly: true,
      aiInsight: 'newer diagnostic',
    }

    const selected = selectLatestDailyReport({
      history: [taggedDiagnostic, olderUsable],
      requiredLevel: 'summary',
    })

    expect(selected?.id).toBe('older-usable')
    expect(
      selectLatestDailyReport({
        history: [taggedDiagnostic, olderUsable],
        requiredLevel: 'summary',
        excludeDiagnostic: false,
      })?.id
    ).toBe('tagged-diagnostic')
  })

  it('treats legacy failed reports as diagnostic unless explicitly included', () => {
    const olderUsable = {
      id: 'older-usable',
      marketDate: '2026-05-15',
      analysisStatus: 'succeeded',
      aiInsight: 'older usable',
      stockSignalMeta: { contractEnabled: true, validCount: 1, source: 'ai-stock-signals' },
      stockBreakdownRows: [{ code: '2330', signal: '穩 · 按計畫檢查', rowKind: 'ai' }],
    }
    const legacyFailed = {
      id: 'legacy-failed',
      marketDate: '2026-05-16',
      analysisStatus: 'failed',
      aiError: { message: 'AI failed' },
    }

    expect(
      selectLatestDailyReport({
        history: [legacyFailed, olderUsable],
        requiredLevel: 'any',
      })?.id
    ).toBe('older-usable')
    expect(
      selectLatestDailyReport({
        history: [legacyFailed, olderUsable],
        requiredLevel: 'any',
        excludeDiagnostic: false,
      })?.id
    ).toBe('legacy-failed')
  })

  it('prefers newer summary over older full when summary is acceptable', () => {
    const oldFull = {
      id: 100,
      marketDate: '2026-04-15',
      analysisStatus: 'succeeded',
      aiInsight: 'old full',
      stockSignalMeta: { contractEnabled: true, validCount: 20, source: 'ai-stock-signals' },
    }
    const newSummary = {
      id: 20,
      marketDate: '2026-05-15',
      analysisStatus: 'partial',
      aiInsight: 'new summary',
      stockSignalMeta: { contractEnabled: true, validCount: 0 },
    }

    const selected = selectLatestDailyReport({
      history: [oldFull, newSummary],
      requiredLevel: 'summary',
    })

    expect(selected).toMatchObject({
      id: 20,
      marketDate: '2026-05-15',
      usableTier: DAILY_REPORT_USABLE_TIER.SUMMARY,
    })
  })

  it('prefers newer full over older full by report date before id', () => {
    const oldFull = {
      id: 200,
      marketDate: '2026-05-14',
      analysisStatus: 'succeeded',
      aiInsight: 'old full',
      stockSignalMeta: { contractEnabled: true, validCount: 20, source: 'ai-stock-signals' },
    }
    const newFull = {
      id: 100,
      marketDate: '2026-05-15',
      analysisStatus: 'succeeded',
      aiInsight: 'new full',
      stockSignalMeta: { contractEnabled: true, validCount: 20, source: 'ai-stock-signals' },
    }

    const selected = selectLatestDailyReport({
      history: [oldFull, newFull],
      requiredLevel: 'summary',
    })

    expect(selected).toMatchObject({
      id: 100,
      marketDate: '2026-05-15',
      usableTier: DAILY_REPORT_USABLE_TIER.FULL,
    })
  })

  it('prefers higher tier within the same report date', () => {
    const sameDaySummary = {
      id: 200,
      marketDate: '2026-05-15',
      analysisStatus: 'partial',
      aiInsight: 'same-day summary',
      stockSignalMeta: { contractEnabled: true, validCount: 0 },
    }
    const sameDayFull = {
      id: 100,
      marketDate: '2026-05-15',
      analysisStatus: 'succeeded',
      aiInsight: 'same-day full',
      stockSignalMeta: { contractEnabled: true, validCount: 20, source: 'ai-stock-signals' },
    }

    const selected = selectLatestDailyReport({
      history: [sameDaySummary, sameDayFull],
      requiredLevel: 'summary',
    })

    expect(selected).toMatchObject({
      id: 100,
      marketDate: '2026-05-15',
      usableTier: DAILY_REPORT_USABLE_TIER.FULL,
    })
  })

  it('prefers confirmed over preliminary within the same date and tier', () => {
    const preliminaryFull = {
      id: 200,
      marketDate: '2026-05-15',
      analysisStage: 't0-preliminary',
      analysisStatus: 'succeeded',
      aiInsight: 'preliminary full',
      stockSignalMeta: { contractEnabled: true, validCount: 20, source: 'ai-stock-signals' },
    }
    const confirmedFull = {
      id: 100,
      marketDate: '2026-05-15',
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      aiInsight: 'confirmed full',
      stockSignalMeta: { contractEnabled: true, validCount: 20, source: 'ai-stock-signals' },
    }

    const selected = selectLatestDailyReport({
      history: [preliminaryFull, confirmedFull],
      requiredLevel: 'summary',
    })

    expect(selected).toMatchObject({
      id: 100,
      analysisStage: 't1-confirmed',
      usableTier: DAILY_REPORT_USABLE_TIER.FULL,
    })
  })

  it('selects t1-confirmed for a preferred date when retained t0 and t1 both exist', () => {
    const preliminaryFull = {
      id: 300,
      date: '2026/06/05',
      analysisStage: 't0-preliminary',
      analysisStatus: 'succeeded',
      aiInsight: 'preliminary same-day report',
      stockSignalMeta: { contractEnabled: true, validCount: 20, source: 'ai-stock-signals' },
    }
    const confirmedFull = {
      id: 301,
      date: '2026/06/05',
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      aiInsight: 'confirmed same-day report',
      stockSignalMeta: { contractEnabled: true, validCount: 20, source: 'ai-stock-signals' },
    }

    const selected = selectLatestDailyReport({
      dailyReport: preliminaryFull,
      history: [confirmedFull],
      preferredDate: '2026-06-05',
      requiredLevel: 'summary',
    })

    expect(selected).toMatchObject({
      id: 301,
      analysisStage: 't1-confirmed',
      usableTier: DAILY_REPORT_USABLE_TIER.FULL,
    })
  })

  it('dedupes reports without id using marketDate + generatedAt fingerprint', () => {
    const baseFingerprint = {
      marketDate: '2026-05-14',
      generatedAt: '2026-05-14T08:30:00Z',
    }
    const firstReport = {
      ...baseFingerprint,
      analysisStatus: 'partial',
      aiInsight: 'first summary copy',
      stockSignalMeta: { targetCount: 1, validCount: 0 },
    }
    const duplicateReport = {
      ...baseFingerprint,
      analysisStatus: 'succeeded',
      aiInsight: 'duplicate full copy',
      stockSignalMeta: { targetCount: 1, validCount: 1, source: 'ai-stock-signals' },
      stockBreakdownRows: [{ code: '2330', signal: '穩 · 按計畫檢查', rowKind: 'ai' }],
    }

    const selected = selectLatestDailyReport({
      dailyReport: firstReport,
      history: [duplicateReport],
      requiredLevel: 'any',
    })

    expect(selected).toMatchObject({
      aiInsight: 'first summary copy',
      usableTier: DAILY_REPORT_USABLE_TIER.SUMMARY,
    })
  })

  it('selects the best candidate without sorting all eligible reports', () => {
    const sortSpy = vi.spyOn(Array.prototype, 'sort')

    try {
      const selected = selectLatestDailyReport({
        dailyReport: {
          id: 10,
          date: '2026/05/10',
          analysisStatus: 'partial',
          aiInsight: 'older summary',
          stockSignalMeta: { targetCount: 1, validCount: 0 },
        },
        history: [
          {
            id: 20,
            date: '2026/05/11',
            analysisStatus: 'succeeded',
            aiInsight: 'newer full',
            stockSignalMeta: { targetCount: 1, validCount: 1, source: 'ai-stock-signals' },
            stockBreakdownRows: [{ code: '2330', signal: '穩 · 按計畫檢查', rowKind: 'ai' }],
          },
        ],
        requiredLevel: 'summary',
      })

      expect(sortSpy).not.toHaveBeenCalled()
      expect(selected).toMatchObject({ id: 20, usableTier: DAILY_REPORT_USABLE_TIER.FULL })
    } finally {
      sortSpy.mockRestore()
    }
  })

  it('annotates failed reports as non-canonical when they must remain in history', () => {
    expect(withDailyReportUsability(BAD_DAILY_REPORT_2026_05_13)).toMatchObject({
      usableTier: DAILY_REPORT_USABLE_TIER.UNUSABLE,
      usable: false,
      canonical: false,
    })
  })

  it('filters failed reports out of product-facing history inputs', () => {
    const reports = [BAD_DAILY_REPORT_2026_05_13, GOOD_DAILY_REPORT_2026_05_12]

    expect(isUsableDailyReport(BAD_DAILY_REPORT_2026_05_13, 'summary')).toBe(false)
    expect(filterDailyReportsByUsability(reports, { requiredLevel: 'summary' })).toEqual([
      GOOD_DAILY_REPORT_2026_05_12,
    ])
  })

  describe('Audit Phase 2A trust-layer (Codex A1+A2)', () => {
    it('does NOT mint FULL for legacy-upgrade source even with positive meta count', () => {
      // Pre-Phase-2A, persisted legacy reports with `stockSignalMeta:
      // { source: 'legacy-upgrade', validCount: 1 }` (a placeholder mint
      // from the removed upgradeLegacyT1ReportContract path) would pass
      // the FULL tier gate and surface fake "順風 +X%" verdicts. Now
      // legacy-upgrade is rejected as non-genuine; tier drops to SUMMARY.
      const legacyMinted = {
        id: 'legacy-minted',
        marketDate: '2026-05-14',
        analysisStatus: 'succeeded',
        aiInsight: '組合層摘要存在，但個股訊號是 legacy 升級補的。',
        stockSignalMeta: {
          contractEnabled: true,
          source: 'legacy-upgrade',
          targetCount: 1,
          validCount: 1,
        },
        stockBreakdownRows: [],
      }
      expect(getReportUsableTier(legacyMinted)).toBe(DAILY_REPORT_USABLE_TIER.SUMMARY)
      expect(isFullUsableDailyReport(legacyMinted)).toBe(false)
    })

    it('does NOT mint FULL for legacy-t1-compatible source either', () => {
      const legacyT1Compat = {
        id: 'legacy-t1',
        marketDate: '2026-05-14',
        analysisStatus: 'succeeded',
        aiInsight: '組合層摘要 OK。',
        stockSignalMeta: {
          contractEnabled: true,
          source: 'legacy-t1-compatible',
          targetCount: 2,
          validCount: 2,
        },
        stockBreakdownRows: [],
      }
      expect(getReportUsableTier(legacyT1Compat)).toBe(DAILY_REPORT_USABLE_TIER.SUMMARY)
    })

    it('does NOT mint FULL when stockBreakdownRows are all fallback / error rows', () => {
      // Even with non-legacy source, if every row is a placeholder
      // (rowKind=fallback or error), there is no genuine AI signal.
      // hasGenuineAiStockSignals falls back to meta.validCount; if meta
      // claims 0 we route to SUMMARY (insight-only). If meta claims a
      // positive count without genuine source, the gate still demands
      // real evidence — but since the original meta source path here is
      // 'ai-stock-signals' with validCount === 0, we land at SUMMARY.
      const allFallbackRows = {
        id: 'fallback-only',
        marketDate: '2026-05-14',
        analysisStatus: 'succeeded',
        aiInsight: '組合層摘要 OK，但個股 row 全是 fallback。',
        stockSignalMeta: {
          contractEnabled: true,
          source: 'ai-stock-signals',
          targetCount: 2,
          validCount: 0,
        },
        stockBreakdownRows: [
          { code: '2330', signal: '穩 · 按計畫檢查', rowKind: 'fallback' },
          { code: '2454', signal: '順風 · 加碼有理', rowKind: 'error' },
        ],
      }
      expect(getReportUsableTier(allFallbackRows)).toBe(DAILY_REPORT_USABLE_TIER.SUMMARY)
    })

    it('mints FULL when at least one stockBreakdownRow is a genuine whitelist signal', () => {
      const oneGenuineRow = {
        id: 'one-genuine',
        marketDate: '2026-05-14',
        analysisStatus: 'succeeded',
        aiInsight: '組合層摘要 OK · 至少一檔有 AI 訊號。',
        stockSignalMeta: {
          contractEnabled: true,
          source: 'ai-stock-signals',
          targetCount: 2,
          validCount: 1,
        },
        stockBreakdownRows: [
          { code: '2330', signal: '順風 · 加碼有理', rowKind: 'ai' },
          { code: '2454', signal: '穩 · 按計畫檢查', rowKind: 'fallback' },
        ],
      }
      expect(getReportUsableTier(oneGenuineRow)).toBe(DAILY_REPORT_USABLE_TIER.FULL)
      expect(isFullUsableDailyReport(oneGenuineRow)).toBe(true)
    })

    it('still preserves DATA_ONLY tier for persisted history reports without rows but with legacy meta source', () => {
      // The normalizeDailyReportEntry path defaults `source:
      // 'legacy-upgrade'` on persistence. Pre-Phase-2A, a DATA_ONLY
      // report (validCount > 0, no aiInsight) could be incorrectly
      // demoted to UNUSABLE by an over-aggressive recount-from-rows
      // gate. We keep DATA_ONLY for the canonical persisted shape.
      const persistedDataOnly = {
        id: 'data-only-persisted',
        marketDate: '2026-05-12',
        analysisStatus: 'succeeded',
        aiInsight: null,
        stockSignalMeta: {
          contractEnabled: true,
          source: 'legacy-upgrade',
          validCount: 5,
        },
      }
      expect(getReportUsableTier(persistedDataOnly)).toBe(DAILY_REPORT_USABLE_TIER.DATA_ONLY)
    })
  })

  // Audit Phase 2A R2 — Codex strict review found 2 P1 bypasses still
  // open after R1. These tests pin the closed bypasses.
  describe('Audit Phase 2A R2 strict trust gate (Codex P1)', () => {
    it('rejects FULL when rows are present but all rowKinds are fallback/error (Codex R1 P1 #1)', () => {
      // Even with `source: 'ai-stock-signals'` and positive
      // `meta.validCount`, populated rows that are all fallback/error
      // are explicit row-level evidence of failure. Stale meta cannot
      // override.
      const stale = {
        analysisStatus: 'succeeded',
        aiInsight: '組合層摘要 OK，但個股 row 全是 fallback。',
        stockSignalMeta: {
          source: 'ai-stock-signals',
          contractEnabled: true,
          validCount: 2,
          targetCount: 2,
        },
        stockBreakdownRows: [
          { code: '2330', signal: '順風 · 加碼有理', rowKind: 'fallback' },
          { code: '2454', signal: '逆風 · 留意停損', rowKind: 'error' },
        ],
      }
      expect(getReportUsableTier(stale)).toBe(DAILY_REPORT_USABLE_TIER.SUMMARY)
      expect(isFullUsableDailyReport(stale)).toBe(false)
    })

    it('rejects FULL for rowless reports with unknown / unset source (Codex R1 P1 #2)', () => {
      // Future legacy variants must not sneak through. Only the
      // explicit genuine allow-list mints FULL from meta count.
      const rowlessUnknown = {
        analysisStatus: 'succeeded',
        aiInsight: '組合層摘要 OK。',
        stockSignalMeta: {
          contractEnabled: true,
          validCount: 2,
          targetCount: 2,
        },
      }
      expect(getReportUsableTier(rowlessUnknown)).toBe(DAILY_REPORT_USABLE_TIER.SUMMARY)

      const rowlessFutureLegacy = {
        analysisStatus: 'succeeded',
        aiInsight: '組合層摘要 OK。',
        stockSignalMeta: {
          contractEnabled: true,
          source: 'legacy-v3-unknown-future',
          validCount: 2,
        },
      }
      expect(getReportUsableTier(rowlessFutureLegacy)).toBe(DAILY_REPORT_USABLE_TIER.SUMMARY)
    })

    it('accepts FULL for rowless reports with genuine allow-list source + meta count', () => {
      // Pre-normalization shape (fresh runtime output without yet
      // emitting rows) still mints FULL when source is genuine.
      const rowlessGenuine = {
        analysisStatus: 'succeeded',
        aiInsight: '組合層摘要 OK。',
        stockSignalMeta: {
          contractEnabled: true,
          source: 'ai-stock-signals',
          validCount: 5,
        },
      }
      expect(getReportUsableTier(rowlessGenuine)).toBe(DAILY_REPORT_USABLE_TIER.FULL)
    })

    it('does not mint FULL from a rowless genuine source whose validCount is boolean', () => {
      const malformedMeta = {
        analysisStatus: 'succeeded',
        aiInsight: '組合層摘要存在，但 meta count 型別壞掉。',
        stockSignalMeta: {
          contractEnabled: true,
          source: 'ai-stock-signals',
          targetCount: 1,
          validCount: true,
        },
      }

      expect(getReportUsableTier(malformedMeta)).toBe(DAILY_REPORT_USABLE_TIER.SUMMARY)
      expect(isFullUsableDailyReport(malformedMeta)).toBe(false)
    })

    it('accepts FULL for the ai-stock-signals-partial source variant', () => {
      const partialRun = {
        analysisStatus: 'succeeded',
        aiInsight: 'partial run OK',
        stockSignalMeta: {
          source: 'ai-stock-signals-partial',
          contractEnabled: true,
          validCount: 3,
        },
      }
      expect(getReportUsableTier(partialRun)).toBe(DAILY_REPORT_USABLE_TIER.FULL)
    })

    // Audit Phase 2B C1 — `ANALYSIS_STAGE_RANK` now correctly ranks
    // `t0-preliminary > legacy`. Previously legacy was ranked above
    // preliminary, so today's real preliminary run could be silently
    // hidden behind yesterday's legacy archive when both shared the
    // same date and tier.
    it('prefers today preliminary over today legacy at the same date/tier (Phase 2B C1)', () => {
      const preliminaryToday = {
        id: 100,
        marketDate: '2026-05-15',
        analysisStage: 't0-preliminary',
        analysisStatus: 'succeeded',
        aiInsight: 'preliminary today',
        stockSignalMeta: {
          contractEnabled: true,
          validCount: 20,
          source: 'ai-stock-signals',
        },
      }
      const legacyToday = {
        id: 200,
        marketDate: '2026-05-15',
        analysisStage: 'legacy',
        analysisStatus: 'succeeded',
        aiInsight: 'legacy today',
        stockSignalMeta: { contractEnabled: true, validCount: 20 },
      }
      const selected = selectLatestDailyReport({
        history: [legacyToday, preliminaryToday],
        requiredLevel: 'summary',
      })
      expect(selected).toMatchObject({
        id: 100,
        analysisStage: 't0-preliminary',
      })
    })

    it('accepts FULL for the ai-stock-signals-batched-split source variant (Qwen R2 P1)', () => {
      // Split-batch retry path (stockSignalBatchRunner.js:388) for
      // portfolios exceeding STOCK_SIGNALS_SPLIT_BATCH_SIZE. Pre-R4
      // this source was missing from the allow-list, causing false
      // FULL → SUMMARY demotion on successful split-batch returns.
      const splitBatch = {
        analysisStatus: 'succeeded',
        aiInsight: 'split batch OK',
        stockSignalMeta: {
          source: 'ai-stock-signals-batched-split',
          contractEnabled: true,
          validCount: 4,
        },
      }
      expect(getReportUsableTier(splitBatch)).toBe(DAILY_REPORT_USABLE_TIER.FULL)
    })

    it('compares stage and generatedAt for same-id reports in either order', () => {
      const prelim = {
        id: 501,
        marketDate: '2026-12-23',
        analysisStage: 't0-preliminary',
        analysisStatus: 'partial',
        reportFormat: 'fixed',
        fixedMarketNote: {
          schemaVersion: 1,
          kind: 'closing',
          dataDate: '2026-12-23',
          blocks: [{}],
        },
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

      expect(isNewerVersionOfSameReport(confirmed, prelim)).toBe(true)
      expect(isNewerVersionOfSameReport(prelim, confirmed)).toBe(false)
      expect(isNewerVersionOfSameReport(prelimNewer, prelim)).toBe(true)
      expect(isNewerVersionOfSameReport(prelim, prelimNewer)).toBe(false)
      expect(isNewerVersionOfSameReport({ ...confirmed, id: 502 }, prelim)).toBe(false)

      expect(isSameDailyReportVersion(confirmed, { ...confirmed })).toBe(true)
      expect(isSameDailyReportVersion(confirmed, prelim)).toBe(false)
      expect(isSameDailyReportVersion(prelimNewer, prelim)).toBe(false)
      expect(isSameDailyReportVersion(confirmed, { ...confirmed, id: 502 })).toBe(false)

      // selectLatestDailyReport keeps newer version regardless of input order
      expect(
        selectLatestDailyReport({
          dailyReport: prelim,
          history: [confirmed],
          requiredLevel: 'summary',
        })?.analysisStage
      ).toBe('t1-confirmed')
      expect(
        selectLatestDailyReport({
          dailyReport: confirmed,
          history: [prelim],
          requiredLevel: 'summary',
        })?.analysisStage
      ).toBe('t1-confirmed')
      expect(
        selectLatestDailyReport({
          dailyReport: prelim,
          history: [prelimNewer],
          requiredLevel: 'summary',
        })?.generatedAt
      ).toBe('2026-12-23T14:50:00.000Z')
      expect(
        selectLatestDailyReport({
          dailyReport: prelimNewer,
          history: [prelim],
          requiredLevel: 'summary',
        })?.generatedAt
      ).toBe('2026-12-23T14:50:00.000Z')
    })

    it.each([
      ['missing', undefined],
      ['null', null],
      ['empty string', ''],
      ['em-dash', '—'],
      ['formatted 1,234', '1,234'],
    ])(
      'PD-85 #17: picks newer same-day report (+999) over id=100 (+100) when id=%s',
      (_label, badId) => {
        const older = {
          id: 100,
          date: '2026/05/16',
          time: '14:30',
          analysisStage: 't1-confirmed',
          analysisStatus: 'succeeded',
          aiInsight: 'older report',
          totalTodayPnl: 100,
          stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
          stockBreakdownRows: [
            { code: '2330', name: '台積電', signal: '穩 · 按計畫檢查', rowKind: 'ai' },
          ],
        }
        const newer = {
          date: '2026/05/16',
          time: '18:40',
          analysisStage: 't1-confirmed',
          analysisStatus: 'succeeded',
          aiInsight: 'newer report',
          totalTodayPnl: 999,
          stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
          stockBreakdownRows: [
            { code: '2330', name: '台積電', signal: '穩 · 按計畫檢查', rowKind: 'ai' },
          ],
        }
        if (badId !== undefined) newer.id = badId

        const picked = selectLatestDailyReport({
          dailyReport: older,
          history: [older, newer],
          requiredLevel: 'full',
        })
        expect(picked?.totalTodayPnl).toBe(999)
      }
    )

    it('PD-85 #17: preserves original order when version, savedTime, stage, and id are all unreadable', () => {
      const first = {
        date: '2026/05/16',
        analysisStage: 'legacy',
        analysisStatus: 'succeeded',
        aiInsight: 'first',
        totalTodayPnl: 111,
      }
      const second = {
        date: '2026/05/16',
        analysisStage: 'legacy',
        analysisStatus: 'succeeded',
        aiInsight: 'second',
        totalTodayPnl: 222,
      }
      expect(compareDailyReportsByCanonicalPriority(first, second)).toBe(0)
    })
  })
})
