// @ts-check
import { describe, expect, it } from 'vitest'

import {
  DATASET_CADENCE,
  FINMIND_DATASET_KEYS,
  FINMIND_DATASET_REGISTRY,
  getCanonicalCacheRange,
  getDatasetCadence,
  getDatasetDependencies,
  getDatasetPublishWindow,
  getDatasetStatusTtlMs,
  getDatasetUiLabel,
  isDatasetApplicableNow,
  topologicalDatasetOrder,
} from '../../../src/lib/dataAdapters/finmindDatasetRegistry.js'

describe('Wave 6.0 dataset cadence contract', () => {
  describe('per-dataset metadata completeness', () => {
    it.each(FINMIND_DATASET_KEYS)('%s declares all Wave 6.0 fields', (key) => {
      const config = FINMIND_DATASET_REGISTRY[key]
      expect(config).toBeDefined()
      expect(config.cadence).toMatch(
        /^(daily-trading|daily-continuous|weekly|monthly|quarterly|annual|event-driven)$/
      )
      expect(config.publishWindowTPE).toBeDefined()
      expect(config.canonicalCacheRange).toBeDefined()
      expect(Number.isFinite(config.statusTtlMs)).toBe(true)
      expect(config.statusTtlMs).toBeGreaterThan(0)
      expect(Array.isArray(config.dependsOn)).toBe(true)
      expect(config.uiLabel?.['zh-TW']).toBeTypeOf('string')
      expect(config.uiLabel?.en).toBeTypeOf('string')
      expect(config.applicability).toBeDefined()
    })
  })

  describe('cadence accessors', () => {
    it('getDatasetCadence returns declared cadence', () => {
      expect(getDatasetCadence('price')).toBe(DATASET_CADENCE.DAILY_TRADING)
      expect(getDatasetCadence('adjustedPrice')).toBe(DATASET_CADENCE.DAILY_TRADING)
      expect(getDatasetCadence('revenue')).toBe(DATASET_CADENCE.MONTHLY)
      expect(getDatasetCadence('financials')).toBe(DATASET_CADENCE.QUARTERLY)
      expect(getDatasetCadence('dividend')).toBe(DATASET_CADENCE.ANNUAL)
      expect(getDatasetCadence('news')).toBe(DATASET_CADENCE.DAILY_CONTINUOUS)
      // TaiwanStockShareholding is the daily foreign-shareholding feed
      expect(getDatasetCadence('shareholding')).toBe(DATASET_CADENCE.DAILY_TRADING)
    })

    it('getDatasetCadence falls back gracefully for unknown key', () => {
      expect(getDatasetCadence('nonexistent')).toBe(DATASET_CADENCE.DAILY_TRADING)
    })

    it('getDatasetPublishWindow returns declared window (margin reverted to 21:00 per R2 live evidence)', () => {
      // Aligned with TWSE actual ready times. Wave 6.4a R2 (2026-05-18):
      // Codex R2 live-probed TWSE MI_MARGN at 19:50 CST and 2026-05-18 still
      // had no rows. The 18:00 plan was unsafe (would write empty-day
      // markers to day-cache before TWSE had today's data). Reverted to
      // 21:00 until publish readiness is empirically proven.
      expect(getDatasetPublishWindow('price')).toEqual({ hour: 15, minute: 30 })
      expect(getDatasetPublishWindow('adjustedPrice')).toEqual({ hour: 17, minute: 30 })
      expect(getDatasetPublishWindow('institutional')).toEqual({ hour: 16, minute: 30 })
      expect(getDatasetPublishWindow('valuation')).toEqual({ hour: 18, minute: 0 })
      expect(getDatasetPublishWindow('margin')).toEqual({ hour: 21, minute: 0 })
      expect(getDatasetPublishWindow('shareholding')).toEqual({ hour: 16, minute: 30 })
      expect(getDatasetPublishWindow('revenue')).toEqual({
        hour: 19,
        minute: 30,
        monthDays: [10, 11, 12, 13, 14, 15],
      })
    })

    it('getCanonicalCacheRange returns declared range', () => {
      expect(getCanonicalCacheRange('price')).toEqual({ days: 20 })
      expect(getCanonicalCacheRange('adjustedPrice')).toEqual({ days: 90 })
      expect(getCanonicalCacheRange('valuation')).toEqual({ days: 1825 })
      expect(getCanonicalCacheRange('revenue')).toEqual({ months: 24 })
      expect(getCanonicalCacheRange('risk')).toEqual({ snapshot: true })
    })

    it('getDatasetStatusTtlMs returns declared TTL', () => {
      expect(getDatasetStatusTtlMs('price')).toBe(24 * 60 * 60 * 1000)
      // Quarterly TTL is half-a-quarter (45 days) so freshness expires
      // before the next filing window opens.
      expect(getDatasetStatusTtlMs('financials')).toBe(45 * 24 * 60 * 60 * 1000)
      expect(getDatasetStatusTtlMs('news')).toBe(30 * 60 * 1000)
    })

    it('getDatasetUiLabel returns localized label', () => {
      expect(getDatasetUiLabel('institutional', 'zh-TW')).toBe('三大法人')
      expect(getDatasetUiLabel('institutional', 'en')).toBe('Institutional Flow')
      expect(getDatasetUiLabel('institutional')).toBe('三大法人')
    })

    it('getDatasetUiLabel falls back to key for unknown', () => {
      expect(getDatasetUiLabel('nonexistent')).toBe('nonexistent')
    })
  })

  describe('dependency graph', () => {
    it('valuation depends on price, financials, and revenue', () => {
      const deps = getDatasetDependencies('valuation')
      expect(deps).toContain('price')
      expect(deps).toContain('financials')
      expect(deps).toContain('revenue')
    })

    it('dividendResult depends on dividend', () => {
      expect(getDatasetDependencies('dividendResult')).toContain('dividend')
    })

    it('topologicalDatasetOrder respects dependencies', () => {
      const order = topologicalDatasetOrder()
      const priceIdx = order.indexOf('price')
      const valuationIdx = order.indexOf('valuation')
      expect(priceIdx).toBeLessThan(valuationIdx)

      const dividendIdx = order.indexOf('dividend')
      const dividendResultIdx = order.indexOf('dividendResult')
      expect(dividendIdx).toBeLessThan(dividendResultIdx)
    })

    it('topologicalDatasetOrder includes all registered datasets', () => {
      const order = topologicalDatasetOrder()
      for (const key of FINMIND_DATASET_KEYS) {
        expect(order).toContain(key)
      }
    })

    it('topologicalDatasetOrder filters to subset when requested', () => {
      const order = topologicalDatasetOrder([
        'valuation',
        'price',
        'margin',
        'financials',
        'revenue',
      ])
      const priceIdx = order.indexOf('price')
      const financialsIdx = order.indexOf('financials')
      const revenueIdx = order.indexOf('revenue')
      const valuationIdx = order.indexOf('valuation')
      expect(priceIdx).toBeLessThan(valuationIdx)
      expect(financialsIdx).toBeLessThan(valuationIdx)
      expect(revenueIdx).toBeLessThan(valuationIdx)
    })
  })

  describe('applicability rules', () => {
    it('price applies on weekdays (trading days)', () => {
      const monday = new Date('2026-05-18T10:00:00.000Z')
      expect(isDatasetApplicableNow('price', { now: monday })).toBe(true)
    })

    it('price does NOT apply on weekends by default', () => {
      const saturday = new Date('2026-05-16T10:00:00.000Z')
      expect(isDatasetApplicableNow('price', { now: saturday })).toBe(false)
    })

    it('price respects custom isTradingDay predicate', () => {
      const someDay = new Date('2026-05-18T10:00:00.000Z')
      expect(isDatasetApplicableNow('price', { now: someDay, isTradingDay: () => false })).toBe(
        false
      )
      expect(isDatasetApplicableNow('price', { now: someDay, isTradingDay: () => true })).toBe(true)
    })

    it('revenue applies only on month-days 10-15', () => {
      expect(isDatasetApplicableNow('revenue', { now: new Date('2026-05-12T10:00:00.000Z') })).toBe(
        true
      )
      expect(isDatasetApplicableNow('revenue', { now: new Date('2026-05-09T10:00:00.000Z') })).toBe(
        false
      )
      expect(isDatasetApplicableNow('revenue', { now: new Date('2026-05-16T10:00:00.000Z') })).toBe(
        false
      )
    })

    it('dividend applies during May-Sep ex-dividend season', () => {
      // May–Sep covers peak (Jun–Aug) plus early/late declarations.
      expect(
        isDatasetApplicableNow('dividend', { now: new Date('2026-05-15T10:00:00.000Z') })
      ).toBe(true)
      expect(
        isDatasetApplicableNow('dividend', { now: new Date('2026-07-15T10:00:00.000Z') })
      ).toBe(true)
      expect(
        isDatasetApplicableNow('dividend', { now: new Date('2026-09-15T10:00:00.000Z') })
      ).toBe(true)
      expect(
        isDatasetApplicableNow('dividend', { now: new Date('2026-03-15T10:00:00.000Z') })
      ).toBe(false)
      expect(
        isDatasetApplicableNow('dividend', { now: new Date('2026-11-15T10:00:00.000Z') })
      ).toBe(false)
    })

    it('isDatasetApplicableNow uses Asia/Taipei calendar for day-of-week', () => {
      // 2026-05-17 in UTC is a Sunday; in Asia/Taipei it is also Sunday.
      // But 2026-05-17T22:00:00.000Z is Sunday UTC / Monday 06:00 TPE — must be applicable.
      const utcSundayButTpeMonday = new Date('2026-05-17T22:00:00.000Z')
      expect(isDatasetApplicableNow('price', { now: utcSundayButTpeMonday })).toBe(true)
    })

    it('news has no applicability restriction', () => {
      expect(isDatasetApplicableNow('news', { now: new Date('2026-05-18T10:00:00.000Z') })).toBe(
        true
      )
      expect(isDatasetApplicableNow('news', { now: new Date('2026-05-16T10:00:00.000Z') })).toBe(
        true
      )
    })

    it('unknown dataset returns false', () => {
      expect(isDatasetApplicableNow('nonexistent')).toBe(false)
    })
  })

  describe('backward compatibility', () => {
    it('FINMIND_DOSSIER_DATASET_PLAN still excludes price (includeInDossier:false)', async () => {
      const { FINMIND_DOSSIER_DATASET_PLAN } =
        await import('../../../src/lib/dataAdapters/finmindDatasetRegistry.js')
      const keys = FINMIND_DOSSIER_DATASET_PLAN.map((entry) => entry.datasetKey)
      expect(keys).not.toContain('price')
      expect(keys).not.toContain('adjustedPrice')
      expect(keys).not.toContain('capitalReductionReferencePrice')
      expect(keys).toContain('institutional')
      expect(keys).toContain('valuation')
    })

    it('existing resolveFinMindDatasetRequest still works', async () => {
      const { resolveFinMindDatasetRequest } =
        await import('../../../src/lib/dataAdapters/finmindDatasetRegistry.js')
      const result = resolveFinMindDatasetRequest('price', { days: 30 }, new Date('2026-05-18'))
      expect(result.datasetKey).toBe('price')
      expect(result.finmindDataset).toBe('TaiwanStockPrice')
      expect(result.startDate).toBe('2026-04-18')

      const adjusted = resolveFinMindDatasetRequest(
        'adjustedPrice',
        { days: 90 },
        new Date('2026-05-18')
      )
      expect(adjusted.datasetKey).toBe('adjustedPrice')
      expect(adjusted.finmindDataset).toBe('TaiwanStockPriceAdj')
      expect(adjusted.startDate).toBe('2026-02-17')
    })
  })
})
