import { describe, expect, it, vi } from 'vitest'

import { buildAnalysisHistoryIndexPayload } from '../../api/_lib/analysis-history-store.js'
import {
  assessDailySnapshotVisibleFreshness,
  checkDailySnapshotFreshnessAlert,
  countTaiwanTradingDaysAfter,
  resolveAlertDedupeKeys,
} from '../../scripts/notify-alert.mjs'

describe('scripts/notify-alert freshness and fingerprint helpers', () => {
  it('emits stale-visible alert when visibleAge - historyAge > 1 trading day', async () => {
    const notifyAlertImpl = vi.fn().mockResolvedValue({ ok: true, action: 'created' })

    const result = await checkDailySnapshotFreshnessAlert(
      {
        visibleReport: { date: '2026-05-14' },
        analysisHistory: [{ date: '2026-05-18' }],
      },
      {
        notifyAlertImpl,
        now: new Date('2026-05-18T08:00:00.000Z'),
      }
    )

    expect(countTaiwanTradingDaysAfter('2026-05-14', '2026-05-18')).toBe(2)
    expect(result).toMatchObject({
      ok: true,
      stale: true,
      assessment: {
        visibleDate: '2026-05-14',
        historyDate: '2026-05-18',
        tradingLag: 2,
      },
    })
    expect(notifyAlertImpl).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'daily-snapshot stale visible report',
        severity: 'P1',
        source: 'daily-snapshot',
        topic: 'stale-visible',
        dedupeKey: 'daily-snapshot-stale-visible-2026-05',
        labels: expect.arrayContaining(['daily-snapshot-stale-visible']),
      }),
      expect.any(Object)
    )
  })

  it('emits stale-visible alert when analysis history uses index payload shape', async () => {
    const notifyAlertImpl = vi.fn().mockResolvedValue({ ok: true, action: 'created' })
    const analysisHistory = buildAnalysisHistoryIndexPayload(
      [{ date: '2026-05-14' }, { marketDate: '2026-05-18', id: 'newest' }],
      { now: new Date('2026-05-18T01:00:00.000Z') }
    )

    const result = await checkDailySnapshotFreshnessAlert(
      {
        visibleReport: { date: '2026-05-14' },
        analysisHistory,
      },
      {
        notifyAlertImpl,
        now: new Date('2026-05-18T08:00:00.000Z'),
      }
    )

    expect(result).toMatchObject({
      stale: true,
      assessment: {
        visibleDate: '2026-05-14',
        historyDate: '2026-05-18',
        tradingLag: 2,
      },
    })
    expect(notifyAlertImpl).toHaveBeenCalledTimes(1)
  })

  it('assesses array and empty history shapes without throwing', () => {
    expect(
      assessDailySnapshotVisibleFreshness({
        visibleReport: { date: '2026-05-14' },
        analysisHistory: [{ date: '2026-05-18' }],
      })
    ).toMatchObject({
      stale: true,
      historyDate: '2026-05-18',
      tradingLag: 2,
    })

    expect(
      assessDailySnapshotVisibleFreshness({
        visibleReport: { date: '2026-05-14' },
        analysisHistory: { items: [{ date: '2026-05-18' }] },
      })
    ).toMatchObject({
      stale: false,
      historyDate: '',
      tradingLag: 0,
    })
  })

  it('dedupes by failure fingerprint not month bucket', () => {
    const first = resolveAlertDedupeKeys(
      {
        source: 'server-health',
        topic: 'streak',
        failureMessage: 'daily-snapshot failed at 2026-05-16T01:02:03.000Z',
        failureStack: 'Error: daily-snapshot failed\n    at tick (2026-05-16T01:02:03.000Z)',
        dedupeKey: 'server-health-streak-2026-05',
      },
      { now: new Date('2026-05-16T02:00:00.000Z') }
    )
    const second = resolveAlertDedupeKeys(
      {
        source: 'server-health',
        topic: 'streak',
        failureMessage: 'daily-snapshot failed at 2026-05-16T03:04:05.000Z',
        failureStack: 'Error: daily-snapshot failed\n    at tick (2026-05-16T03:04:05.000Z)',
        dedupeKey: 'server-health-streak-2026-05',
      },
      { now: new Date('2026-05-16T04:00:00.000Z') }
    )

    expect(first.dedupeKey).toBe(second.dedupeKey)
    expect(first.dedupeKey).toMatch(/^server-health-streak-[0-9a-f]{16}$/u)
    expect(first.dedupeKey).not.toBe('server-health-streak-2026-05')
    expect(first.fallbackDedupeKey).toBe('server-health-streak-2026-05')
  })
})
