// @ts-check
import { describe, expect, it } from 'vitest'
import {
  buildFreshnessResult,
  resolveLatestAvailableClient,
} from '../../src/lib/freshnessResult.js'
import { resolveRuntimeDailyReportFreshness } from '../../src/lib/dailyReportRuntimeSelection.js'
import { summarizeHoldingsGlance } from '../../src/lib/holdingsGlanceMetrics.js'
import { resolveRouteMarketAsOf } from '../../src/hooks/useRouteMarketAsOf.js'

function buildDataOnlyReport(date, changes = []) {
  return {
    id: date,
    date,
    analysisStatus: 'succeeded',
    stockSignalMeta: {
      validCount: 1,
      source: 'ai-stock-signals',
      status: 'ok',
    },
    changes,
  }
}

describe('lib/freshnessResult', () => {
  it('builds fallback and same-day FreshnessResult values', () => {
    expect(
      buildFreshnessResult({
        data: { ok: true },
        resolvedTradingDay: '2026/06/17',
        serverToday: '2026/06/18',
        source: 'unit',
        staleReportTradingDay: '2026/06/11',
        staleReportTradingDayLag: 4,
      })
    ).toMatchObject({
      data: { ok: true },
      resolvedTradingDay: '2026/06/17',
      isFallback: true,
      emptyReason: null,
      source: 'unit',
      staleReportTradingDay: null,
      staleReportTradingDayLag: null,
    })

    expect(
      buildFreshnessResult({
        data: { ok: true },
        resolvedTradingDay: '2026/06/18',
        serverToday: '2026/06/18',
      }).isFallback
    ).toBe(false)
  })

  it('keeps FreshnessResult fallback trading-day-aware', () => {
    expect(
      buildFreshnessResult({
        data: { ok: true },
        resolvedTradingDay: '2026/06/12',
        serverToday: '2026-06-13',
      }).isFallback
    ).toBe(false)

    expect(
      buildFreshnessResult({
        data: { ok: true },
        resolvedTradingDay: '2026/06/12',
        serverToday: '2026-06-15',
      }).isFallback
    ).toBe(true)
  })

  it('emits tradingDayLag as additive display metadata, consistent with isFallback (G3 F3/F8)', () => {
    // same-day → not fallback → lag 0
    expect(
      buildFreshnessResult({
        data: { ok: true },
        resolvedTradingDay: '2026-06-18',
        serverToday: '2026-06-18',
        source: 'unit',
      })
    ).toMatchObject({
      isFallback: false,
      tradingDayLag: 0,
      staleReportTradingDay: null,
      staleReportTradingDayLag: null,
    })
    // one trading day behind → the canonical 前一交易日 → lag 1
    expect(
      buildFreshnessResult({
        data: { ok: true },
        resolvedTradingDay: '2026-06-17',
        serverToday: '2026-06-18',
        source: 'unit',
      })
    ).toMatchObject({ isFallback: true, tradingDayLag: 1 })
    // three trading days behind → genuinely stale → lag 3
    expect(
      buildFreshnessResult({
        data: { ok: true },
        resolvedTradingDay: '2026-06-15',
        serverToday: '2026-06-18',
        source: 'unit',
      })
    ).toMatchObject({ isFallback: true, tradingDayLag: 3 })
    // null data (no snapshot) → not fallback → lag 0 (never a phantom stale marker)
    expect(
      buildFreshnessResult({
        data: null,
        resolvedTradingDay: '2026-06-15',
        serverToday: '2026-06-18',
        source: 'unit',
        emptyReason: 'no-data',
      })
    ).toMatchObject({
      isFallback: false,
      tradingDayLag: 0,
      staleReportTradingDay: null,
      staleReportTradingDayLag: null,
    })
  })

  it('matches market-close fallback state for the same displayed date and serverToday', () => {
    const daily = buildFreshnessResult({
      data: { ok: true },
      resolvedTradingDay: '2026/06/12',
      serverToday: '2026-06-13',
    })
    const marketClose = resolveRouteMarketAsOf({
      marketPriceCache: { marketDate: '2026-06-12' },
      marketPriceSync: { serverToday: '2026-06-13' },
    })

    expect(daily.isFallback).toBe(marketClose.asOfIsFallback)
  })

  it('requires emptyReason when data is null', () => {
    expect(
      buildFreshnessResult({
        data: null,
        resolvedTradingDay: null,
        serverToday: '2026/06/18',
        emptyReason: 'zero-history',
        staleReportTradingDay: '2026/06/11',
        staleReportTradingDayLag: 4,
      })
    ).toMatchObject({
      data: null,
      resolvedTradingDay: null,
      isFallback: false,
      emptyReason: 'zero-history',
      staleReportTradingDay: null,
      staleReportTradingDayLag: null,
    })

    expect(() =>
      buildFreshnessResult({
        data: null,
        resolvedTradingDay: null,
        serverToday: '2026/06/18',
      })
    ).toThrow(/emptyReason/)
  })

  it('walks back client snapshots from today to the latest available date', () => {
    const snapshots = new Map([['2026-06-17', { pnl: 1680 }]])
    const result = resolveLatestAvailableClient(
      (date) => snapshots.get(date) || null,
      '2026-06-18',
      { maxBack: 2 }
    )

    expect(result).toEqual({
      data: { pnl: 1680 },
      resolvedTradingDay: '2026-06-17',
      isFallback: true,
      scannedDates: ['2026-06-18', '2026-06-17'],
    })
  })

  it('returns null when no client snapshot exists in the scan window', async () => {
    const result = await resolveLatestAvailableClient(async () => null, '2026-06-18', {
      maxBack: 1,
    })

    expect(result).toEqual({
      data: null,
      resolvedTradingDay: null,
      isFallback: false,
      scannedDates: ['2026-06-18', '2026-06-17'],
    })
  })

  it('wraps runtime daily report selection in FreshnessResult', () => {
    const result = resolveRuntimeDailyReportFreshness({
      dailyReport: {
        id: 'current-empty',
        date: '2026/06/18',
        analysisStatus: 'succeeded',
        changes: [],
      },
      history: [
        buildDataOnlyReport('2026/06/17', [
          { code: '2330', name: '台積電', todayPnl: 1680, changePct: 1.2 },
        ]),
      ],
      serverToday: '2026-06-18',
    })

    expect(result).toMatchObject({
      resolvedTradingDay: '2026/06/17',
      isFallback: true,
      emptyReason: null,
      source: 'daily-report-runtime',
    })
    expect(result.data?.changes?.[0]).toMatchObject({ code: '2330', todayPnl: 1680 })
  })

  it('does not mark normal weekend daily-report walk-back as fallback', () => {
    const result = resolveRuntimeDailyReportFreshness({
      dailyReport: {
        id: 'current-empty',
        date: '2026/06/13',
        analysisStatus: 'succeeded',
        changes: [],
      },
      history: [
        buildDataOnlyReport('2026/06/12', [
          { code: '2330', name: '台積電', todayPnl: 1680, changePct: 1.2 },
        ]),
      ],
      serverToday: '2026-06-13',
    })

    expect(result.resolvedTradingDay).toBe('2026/06/12')
    expect(result.isFallback).toBe(false)
  })

  it('marks weekday daily-report walk-back as fallback', () => {
    const result = resolveRuntimeDailyReportFreshness({
      dailyReport: {
        id: 'current-empty',
        date: '2026/06/15',
        analysisStatus: 'succeeded',
        changes: [],
      },
      history: [
        buildDataOnlyReport('2026/06/12', [
          { code: '2330', name: '台積電', todayPnl: 1680, changePct: 1.2 },
        ]),
      ],
      serverToday: '2026-06-15',
    })

    expect(result.resolvedTradingDay).toBe('2026/06/12')
    expect(result.isFallback).toBe(true)
  })

  it('rejects a row-P&L report that is more than one trading day behind the market date', () => {
    const result = resolveRuntimeDailyReportFreshness({
      dailyReport: {
        id: 'daily-2026-07-14-without-row-pnl',
        date: '2026/07/14',
        analysisStatus: 'succeeded',
        aiInsight: '7/14 tier-valid summary',
        totalTodayPnl: 520,
        changes: [{ code: '2330', name: '台積電', changePct: 0.8 }],
      },
      history: [
        {
          ...buildDataOnlyReport('2026/06/11', [
            { code: '2330', name: '台積電', todayPnl: 1680, changePct: 1.2 },
          ]),
          aiInsight: '6/11 tier-valid summary',
          totalTodayPnl: 1680,
        },
      ],
      serverToday: '2026/07/14',
      requireRowTodayPnl: true,
    })

    expect(result).toMatchObject({
      data: null,
      resolvedTradingDay: null,
      isFallback: false,
      tradingDayLag: 0,
      emptyReason: 'stale-report',
      staleReportTradingDay: '2026/06/11',
      staleReportTradingDayLag: 22,
    })
  })

  it('keeps a one-trading-day Lunar New Year walk-back and clears stale metadata', () => {
    const report = buildDataOnlyReport('2026/02/11', [
      { code: '2330', name: '台積電', todayPnl: 1680, changePct: 1.2 },
    ])
    const result = resolveRuntimeDailyReportFreshness({
      dailyReport: report,
      history: [],
      serverToday: '2026/02/23',
      requireRowTodayPnl: true,
    })

    expect(result).toMatchObject({
      data: report,
      resolvedTradingDay: '2026/02/11',
      isFallback: true,
      tradingDayLag: 1,
      emptyReason: null,
      staleReportTradingDay: null,
      staleReportTradingDayLag: null,
    })
  })

  it('rejects the same Lunar New Year report once it is two trading days behind', () => {
    const result = resolveRuntimeDailyReportFreshness({
      dailyReport: buildDataOnlyReport('2026/02/11', [
        { code: '2330', name: '台積電', todayPnl: 1680, changePct: 1.2 },
      ]),
      history: [],
      serverToday: '2026/02/24',
      requireRowTodayPnl: true,
    })

    expect(result).toMatchObject({
      data: null,
      resolvedTradingDay: null,
      isFallback: false,
      tradingDayLag: 0,
      emptyReason: 'stale-report',
      staleReportTradingDay: '2026/02/11',
      staleReportTradingDayLag: 2,
    })
  })

  it('keeps the same-day row-P&L report selectable', () => {
    const report = {
      ...buildDataOnlyReport('2026/07/14', [
        { code: '2330', name: '台積電', todayPnl: 1680, changePct: 1.2 },
      ]),
      aiInsight: '7/14 tier-valid summary',
      totalTodayPnl: 1680,
    }
    const result = resolveRuntimeDailyReportFreshness({
      dailyReport: report,
      history: [],
      serverToday: '2026/07/14',
      requireRowTodayPnl: true,
    })

    expect(result).toMatchObject({
      data: report,
      resolvedTradingDay: '2026/07/14',
      isFallback: false,
      staleReportTradingDay: null,
      staleReportTradingDayLag: null,
    })
  })

  it('keeps a Friday row-P&L report current when serverToday is Saturday', () => {
    const result = resolveRuntimeDailyReportFreshness({
      dailyReport: {
        id: 'weekend-head',
        date: '2026/07/18',
        analysisStatus: 'succeeded',
        aiInsight: 'weekend head without row P&L',
        totalTodayPnl: 1680,
        changes: [],
      },
      history: [
        buildDataOnlyReport('2026/07/17', [
          { code: '2330', name: '台積電', todayPnl: 1680, changePct: 1.2 },
        ]),
      ],
      serverToday: '2026/07/18',
      requireRowTodayPnl: true,
    })

    expect(result.data?.id).toBe('2026/07/17')
    expect(result.resolvedTradingDay).toBe('2026/07/17')
    expect(result.isFallback).toBe(false)
  })

  describe('PD-93 fix-3 · requireRowTodayPnl normalizes legacy fake-zero rows', () => {
    it('returns no subtotal in summarizeHoldingsGlance for previous-day 20-row all fake-zero report without mutating', () => {
      const holdings = Array.from({ length: 20 }, (_, i) => ({
        code: String(2300 + i),
        name: `測試股${i}`,
        qty: 100,
        price: 100,
        cost: 90,
      }))
      const report = buildDataOnlyReport(
        '2026/07/14',
        holdings.map((h) => ({
          code: h.code,
          name: h.name,
          price: 100,
          change: null,
          changePct: null,
          todayPnl: 0,
        }))
      )
      report.totalTodayPnl = 0
      const before = structuredClone(report)

      const result = resolveRuntimeDailyReportFreshness({
        dailyReport: report,
        history: [],
        serverToday: '2026/07/15',
        requireRowTodayPnl: true,
      })
      const summary = summarizeHoldingsGlance(holdings, result.data, 'today')

      expect(summary).toMatchObject({
        coveredCount: 0,
        expectedCount: 20,
        missingCount: 20,
        hasAnyPnl: false,
        netPnl: null,
      })
      expect(report).toEqual(before)
    })

    it('reports 15/20 coverage in summarizeHoldingsGlance for 15 priced + 5 legacy fake-zero rows', () => {
      const holdings = Array.from({ length: 20 }, (_, i) => ({
        code: String(2300 + i),
        name: `測試股${i}`,
        qty: 100,
        price: 100,
        cost: 90,
      }))
      const report = buildDataOnlyReport(
        '2026/07/14',
        holdings.map((h, i) =>
          i < 15
            ? { code: h.code, name: h.name, price: 100, change: 1, changePct: 1, todayPnl: 100 }
            : { code: h.code, name: h.name, price: 100, change: null, changePct: null, todayPnl: 0 }
        )
      )
      report.totalTodayPnl = 1500

      const result = resolveRuntimeDailyReportFreshness({
        dailyReport: report,
        history: [],
        serverToday: '2026/07/15',
        requireRowTodayPnl: true,
      })
      const summary = summarizeHoldingsGlance(holdings, result.data, 'today')

      expect(summary).toMatchObject({
        coveredCount: 15,
        expectedCount: 20,
        missingCount: 5,
        isFullyCovered: false,
        hasAnyPnl: true,
        netPnl: 1500,
      })
    })

    it('returns the un-normalized report (same changes ref, no stamped counts) when requireRowTodayPnl is omitted', () => {
      const report = {
        ...buildDataOnlyReport('2026/07/14', [
          { code: '2330', name: '台積電', price: 950, change: null, changePct: null, todayPnl: 0 },
        ]),
        canonical: false,
        usable: true,
        usableTier: 'data-only',
      }
      const result = resolveRuntimeDailyReportFreshness({
        dailyReport: report,
        history: [],
        serverToday: '2026/07/15',
        normalizeDailyReportEntry: (x) => x,
      })
      expect(result.data).toStrictEqual(report)
      expect(result.data.changes).toBe(report.changes)
      expect(result.data.pricedTodayPnlCount).toBeUndefined()
      expect(result.data.missingTodayPnlCount).toBeUndefined()
      expect(result.data.changes[0].todayPnl).toBe(0)
    })
  })
})
