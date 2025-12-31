// @ts-check

import { describe, expect, it } from 'vitest'

import { resolveDegradedFreshness } from '../../src/lib/freshness.js'

const MONDAY_AFTER_FRIDAY = '2026-06-15T16:00:00+08:00'

describe('src/lib/freshness.js resolveDegradedFreshness', () => {
  describe('daily stores', () => {
    it('marks same-day payloads fresh', () => {
      expect(
        resolveDegradedFreshness({
          payload: { date: '2026-06-15' },
          sidecar: { updatedAt: '2026-06-15T15:00:00+08:00' },
          storeType: 'daily',
          now: MONDAY_AFTER_FRIDAY,
        })
      ).toEqual({
        status: 'fresh',
        action: 'serve',
        asOf: '2026-06-15',
        reason: 'fresh',
      })
    })

    it('treats Friday data as fresh on Monday instead of 3 calendar days stale', () => {
      expect(
        resolveDegradedFreshness({
          payload: { date: '2026-06-12' },
          sidecar: { updatedAt: '2026-06-12T16:00:00+08:00' },
          storeType: 'daily',
          now: MONDAY_AFTER_FRIDAY,
        })
      ).toEqual({
        status: 'fresh',
        action: 'serve',
        asOf: '2026-06-12',
        reason: 'fresh',
      })
    })

    it('serves stale data up to 3 trading days old', () => {
      expect(
        resolveDegradedFreshness({
          payload: { asOf: '2026-06-12' },
          sidecar: { updatedAt: '2026-06-12T16:00:00+08:00' },
          storeType: 'daily',
          now: '2026-06-17T16:00:00+08:00',
        })
      ).toEqual({
        status: 'stale',
        action: 'serve',
        asOf: '2026-06-12',
        reason: 'business-stale',
      })
    })

    it('rejects daily data older than 3 trading days', () => {
      expect(
        resolveDegradedFreshness({
          payload: { generatedAt: '2026-06-12T15:30:00+08:00' },
          sidecar: { updatedAt: '2026-06-12T16:00:00+08:00' },
          storeType: 'daily',
          now: '2026-06-18T16:00:00+08:00',
        })
      ).toEqual({
        status: 'missing',
        action: 'reject',
        asOf: '2026-06-12',
        reason: 'business-too-old',
      })
    })

    it('keeps Lunar New Year holiday data fresh on the first trading day back', () => {
      expect(
        resolveDegradedFreshness({
          payload: { date: '2026-02-11' },
          sidecar: { updatedAt: '2026-02-11T16:00:00+08:00' },
          storeType: 'daily',
          now: '2026-02-23T16:00:00+08:00',
        })
      ).toEqual({
        status: 'fresh',
        action: 'serve',
        asOf: '2026-02-11',
        reason: 'fresh',
      })
    })

    it('keeps New Year holiday data fresh across the 2026 market closure', () => {
      expect(
        resolveDegradedFreshness({
          payload: { date: '2025-12-31' },
          sidecar: { updatedAt: '2025-12-31T16:00:00+08:00' },
          storeType: 'daily',
          now: '2026-01-02T16:00:00+08:00',
        })
      ).toEqual({
        status: 'fresh',
        action: 'serve',
        asOf: '2025-12-31',
        reason: 'fresh',
      })
    })

    it('keeps Dragon Boat holiday data fresh through the next trading day', () => {
      expect(
        resolveDegradedFreshness({
          payload: { date: '2026-06-18' },
          sidecar: { updatedAt: '2026-06-18T16:00:00+08:00' },
          storeType: 'daily',
          now: '2026-06-22T16:00:00+08:00',
        })
      ).toEqual({
        status: 'fresh',
        action: 'serve',
        asOf: '2026-06-18',
        reason: 'fresh',
      })
    })

    it('rejects payloads without parseable business asOf', () => {
      expect(
        resolveDegradedFreshness({
          payload: { rows: [] },
          sidecar: { updatedAt: '2026-06-15T15:00:00+08:00' },
          storeType: 'daily',
          now: MONDAY_AFTER_FRIDAY,
        })
      ).toEqual({
        status: 'missing',
        action: 'reject',
        asOf: null,
        reason: 'as-of-missing',
      })
    })

    it('rejects double-stale cache when storage age crosses the 3-trading-day cap', () => {
      expect(
        resolveDegradedFreshness({
          payload: { date: '2026-06-11' },
          sidecar: { updatedAt: '2026-06-09T16:00:00+08:00' },
          storeType: 'daily',
          now: MONDAY_AFTER_FRIDAY,
        })
      ).toEqual({
        status: 'missing',
        action: 'reject',
        asOf: '2026-06-11',
        reason: 'storage-too-old',
      })
    })
  })

  describe('weekly TDCC stores', () => {
    it('marks payloads fresh through 7 calendar days', () => {
      expect(
        resolveDegradedFreshness({
          payload: { date: '2026-06-08' },
          sidecar: { updatedAt: '2026-06-08T10:00:00+08:00' },
          storeType: 'weekly',
          now: MONDAY_AFTER_FRIDAY,
        })
      ).toEqual({
        status: 'fresh',
        action: 'serve',
        asOf: '2026-06-08',
        reason: 'fresh',
      })
    })

    it('marks payloads stale after the 7-day freshness boundary', () => {
      expect(
        resolveDegradedFreshness({
          payload: { date: '2026-06-07' },
          sidecar: { updatedAt: '2026-06-07T10:00:00+08:00' },
          storeType: 'weekly',
          now: MONDAY_AFTER_FRIDAY,
        })
      ).toEqual({
        status: 'stale',
        action: 'serve',
        asOf: '2026-06-07',
        reason: 'business-stale',
      })
    })

    it('serves stale weekly payloads through 14 calendar days', () => {
      expect(
        resolveDegradedFreshness({
          payload: { asOf: '2026-06-01' },
          sidecar: { updatedAt: '2026-06-01T10:00:00+08:00' },
          storeType: 'weekly',
          now: MONDAY_AFTER_FRIDAY,
        })
      ).toEqual({
        status: 'stale',
        action: 'serve',
        asOf: '2026-06-01',
        reason: 'business-stale',
      })
    })

    it('rejects weekly payloads after 15 calendar days', () => {
      expect(
        resolveDegradedFreshness({
          payload: { date: '2026-05-31' },
          sidecar: { updatedAt: '2026-05-31T10:00:00+08:00' },
          storeType: 'weekly',
          now: MONDAY_AFTER_FRIDAY,
        })
      ).toEqual({
        status: 'missing',
        action: 'reject',
        asOf: '2026-05-31',
        reason: 'business-too-old',
      })
    })

    it('rejects weekly payloads after the 14-day boundary', () => {
      expect(
        resolveDegradedFreshness({
          payload: { generatedAt: '2026-05-31T12:00:00+08:00' },
          sidecar: { updatedAt: '2026-05-31T12:00:00+08:00' },
          storeType: 'weekly',
          now: MONDAY_AFTER_FRIDAY,
        })
      ).toEqual({
        status: 'missing',
        action: 'reject',
        asOf: '2026-05-31',
        reason: 'business-too-old',
      })
    })
  })

  // Reserved for future callers; no production endpoint currently passes storeType='intraday'.
  describe('intraday stores (reserved · no production caller yet)', () => {
    it('marks recent generatedAt payloads fresh', () => {
      expect(
        resolveDegradedFreshness({
          payload: { generatedAt: '2026-06-15T15:50:00+08:00' },
          sidecar: { updatedAt: '2026-06-15T15:51:00+08:00' },
          storeType: 'intraday',
          now: MONDAY_AFTER_FRIDAY,
        })
      ).toEqual({
        status: 'fresh',
        action: 'serve',
        asOf: '2026-06-15',
        reason: 'fresh',
      })
    })

    it('serves intraday stale data within the custom 60-minute cap', () => {
      expect(
        resolveDegradedFreshness({
          payload: { generatedAt: '2026-06-15T15:20:00+08:00' },
          sidecar: { updatedAt: '2026-06-15T15:20:00+08:00' },
          storeType: 'intraday',
          now: MONDAY_AFTER_FRIDAY,
        })
      ).toEqual({
        status: 'stale',
        action: 'serve',
        asOf: '2026-06-15',
        reason: 'business-stale',
      })
    })

    it('rejects intraday data after the custom 60-minute cap', () => {
      expect(
        resolveDegradedFreshness({
          payload: { generatedAt: '2026-06-15T14:59:00+08:00' },
          sidecar: { updatedAt: '2026-06-15T14:59:00+08:00' },
          storeType: 'intraday',
          now: MONDAY_AFTER_FRIDAY,
        })
      ).toEqual({
        status: 'missing',
        action: 'reject',
        asOf: '2026-06-15',
        reason: 'business-too-old',
      })
    })
  })
})
