// @vitest-environment jsdom
// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { useDatasetStatus } from '../../src/hooks/useDatasetStatus.js'

function buildStatusPayload(overrides = {}) {
  return {
    ok: true,
    now: '2026-05-18T08:00:00.000Z',
    timezone: 'Asia/Taipei',
    datasets: [
      {
        dataset: 'institutional',
        cadence: 'daily-trading',
        uiLabel: { 'zh-TW': '三大法人', en: 'Institutional Flow' },
        publishWindowTPE: { hour: 16, minute: 30 },
        nextRunAt: '2026-05-18T08:30:00.000Z', // TPE 16:30
        applicableToday: true,
        statusTtlMs: 24 * 60 * 60 * 1000,
        canonicalCacheRange: { days: 20 },
        coverage: { expectedDays: 21 },
        lastWarmerSuccessAt: '2026-05-17T08:30:00.000Z',
        markerReadError: false,
        dayCacheEligible: true,
      },
      {
        dataset: 'revenue',
        cadence: 'monthly',
        uiLabel: { 'zh-TW': '月營收', en: 'Monthly Revenue' },
        publishWindowTPE: { hour: 19, minute: 30, monthDays: [10, 11, 12, 13, 14, 15] },
        nextRunAt: '2026-06-10T11:30:00.000Z',
        applicableToday: false,
        statusTtlMs: 31 * 24 * 60 * 60 * 1000,
        canonicalCacheRange: { months: 12 },
        coverage: null,
        lastWarmerSuccessAt: null,
        markerReadError: false,
        dayCacheEligible: false,
      },
    ],
    ...overrides,
  }
}

describe('useDatasetStatus', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('fetches and exposes data via byDataset map', async () => {
    const payload = buildStatusPayload()
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => payload,
    }))

    const { result } = renderHook(() => useDatasetStatus({ fetchImpl }))

    await waitFor(() => {
      expect(result.current.status).toBe('success')
    })

    expect(result.current.data?.timezone).toBe('Asia/Taipei')
    expect(result.current.byDataset.get('institutional')?.cadence).toBe('daily-trading')
    expect(result.current.byDataset.get('revenue')?.cadence).toBe('monthly')
  })

  it('exposes error state on failed fetch', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 500,
      json: async () => ({ ok: false, error: 'server down' }),
    }))

    const { result } = renderHook(() => useDatasetStatus({ fetchImpl }))

    await waitFor(() => {
      expect(result.current.status).toBe('error')
    })
    expect(result.current.error).toBe('server down')
  })

  it('exposes error state on network throw', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('network down')
    })

    const { result } = renderHook(() => useDatasetStatus({ fetchImpl }))

    await waitFor(() => {
      expect(result.current.status).toBe('error')
    })
    expect(result.current.error).toBe('network down')
  })

  describe('getFreshnessLabel', () => {
    it('returns minutes-ago for recent updates', async () => {
      const payload = buildStatusPayload()
      // Override institutional to be 30 minutes ago
      payload.datasets[0].lastWarmerSuccessAt = new Date('2026-05-18T08:30:00.000Z').toISOString()
      const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => payload }))

      const { result } = renderHook(() =>
        useDatasetStatus({ fetchImpl, nowImpl: () => new Date('2026-05-18T09:00:00.000Z') })
      )

      await waitFor(() => expect(result.current.status).toBe('success'))
      expect(result.current.getFreshnessLabel('institutional')).toBe('30 分鐘前更新')
      expect(result.current.getFreshnessLabel('institutional', 'en')).toBe('30m ago')
    })

    it('returns hours-ago when > 60 min', async () => {
      const payload = buildStatusPayload()
      payload.datasets[0].lastWarmerSuccessAt = new Date('2026-05-18T05:00:00.000Z').toISOString()
      const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => payload }))

      const { result } = renderHook(() =>
        useDatasetStatus({ fetchImpl, nowImpl: () => new Date('2026-05-18T09:00:00.000Z') })
      )

      await waitFor(() => expect(result.current.status).toBe('success'))
      expect(result.current.getFreshnessLabel('institutional')).toBe('4 小時前更新')
    })

    it('returns markerReadError fallback', async () => {
      const payload = buildStatusPayload()
      payload.datasets[0].markerReadError = true
      payload.datasets[0].lastWarmerSuccessAt = null
      const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => payload }))

      const { result } = renderHook(() => useDatasetStatus({ fetchImpl }))

      await waitFor(() => expect(result.current.status).toBe('success'))
      expect(result.current.getFreshnessLabel('institutional')).toBe('狀態暫不可知')
    })

    it('returns "not applicable today" when applicableToday is false', async () => {
      const payload = buildStatusPayload()
      payload.datasets[0].applicableToday = false
      payload.datasets[0].lastWarmerSuccessAt = null
      const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => payload }))

      const { result } = renderHook(() => useDatasetStatus({ fetchImpl }))

      await waitFor(() => expect(result.current.status).toBe('success'))
      expect(result.current.getFreshnessLabel('institutional')).toBe('今日不適用')
    })

    // B-RETRO-222 (full-sweep 2026-05-25): `/api/status-datasets`
    // emits `degraded: true` when the cron tried recently but the
    // upstream returned no data. The hook MUST translate that into
    // a dedicated `卡住 / stuck` label so downstream consumers
    // (StaleBadge + DatasetTimelineStrip) light up the degraded
    // variant. Pre-fix the variant existed in source but no caller
    // surfaced it — surfaced by `feedback_infra_pr_without_caller_validation`.
    it('B-RETRO-222: returns 卡住 / stuck when status.degraded is true', async () => {
      const payload = buildStatusPayload()
      payload.datasets[0].degraded = true
      const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => payload }))

      const { result } = renderHook(() => useDatasetStatus({ fetchImpl }))

      await waitFor(() => expect(result.current.status).toBe('success'))
      expect(result.current.getFreshnessLabel('institutional')).toBe('卡住')
      expect(result.current.getFreshnessLabel('institutional', 'en')).toBe('stuck')
    })

    it('B-RETRO-222: degraded takes precedence over lastWarmerSuccessAt timestamp', async () => {
      // Even with a recent warmer success, an explicit degraded
      // flag wins — that flag is the cron's explicit "upstream
      // returned nothing usable this batch" signal.
      const payload = buildStatusPayload()
      payload.datasets[0].degraded = true
      payload.datasets[0].lastWarmerSuccessAt = new Date().toISOString()
      const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => payload }))

      const { result } = renderHook(() => useDatasetStatus({ fetchImpl }))

      await waitFor(() => expect(result.current.status).toBe('success'))
      expect(result.current.getFreshnessLabel('institutional')).toBe('卡住')
    })

    it('returns "無資料" for unknown dataset', async () => {
      const payload = buildStatusPayload()
      const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => payload }))

      const { result } = renderHook(() => useDatasetStatus({ fetchImpl }))

      await waitFor(() => expect(result.current.status).toBe('success'))
      expect(result.current.getFreshnessLabel('nonexistent')).toBe('無資料')
    })

    it('ROOT-H: returns "狀態暫不可知" (not "無資料") when the status fetch errors', async () => {
      // The /api/status-datasets fetch failing means we do NOT know the freshness — it
      // must not be conflated with the dataset genuinely being empty.
      const fetchImpl = vi.fn(async () => ({ ok: false, status: 503, json: async () => null }))

      const { result } = renderHook(() => useDatasetStatus({ fetchImpl }))

      await waitFor(() => expect(result.current.status).toBe('error'))
      expect(result.current.getFreshnessLabel('institutional')).toBe('狀態暫不可知')
      expect(result.current.getFreshnessLabel('institutional', 'en')).toBe('freshness unknown')
    })

    it('ROOT-H: returns "狀態暫不可知" while the first poll is still in flight (idle, not yet loaded)', () => {
      // Before any response, we have no basis to claim 無資料.
      const fetchImpl = vi.fn(() => new Promise(() => {})) // never resolves

      const { result } = renderHook(() => useDatasetStatus({ fetchImpl }))

      expect(result.current.status).toBe('idle')
      expect(result.current.getFreshnessLabel('institutional')).toBe('狀態暫不可知')
    })

    it('ROOT-H: a previously-known dataset flips to 狀態暫不可知 once the status feed errors (warm error, not a stale fresh-looking age)', async () => {
      // The realistic production failure: a successful load, then the feed blips. The
      // hook keeps the prior payload (...prev), so without the error guard the label
      // would keep showing "30 分鐘前更新" while the feed is actually down. Fake timers
      // make the success→error poll transition deterministic (no real-timer race).
      vi.useFakeTimers()
      try {
        const payload = buildStatusPayload()
        const fetchImpl = vi
          .fn()
          .mockResolvedValueOnce({ ok: true, json: async () => payload })
          .mockResolvedValue({ ok: false, status: 503, json: async () => null })

        const { result } = renderHook(() =>
          useDatasetStatus({
            fetchImpl,
            pollIntervalMs: 1000,
            nowImpl: () => new Date('2026-05-17T09:00:00.000Z'),
          })
        )

        // First poll (on mount) succeeds → the real freshness age shows.
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0)
        })
        expect(result.current.status).toBe('success')
        expect(result.current.getFreshnessLabel('institutional')).toBe('30 分鐘前更新')

        // The next scheduled poll errors → the hook keeps the prior payload, but the
        // label must now be 狀態暫不可知 rather than the stale "30 分鐘前更新".
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1000)
        })
        expect(result.current.status).toBe('error')
        expect(result.current.getFreshnessLabel('institutional')).toBe('狀態暫不可知')
      } finally {
        vi.useRealTimers()
      }
    })
  })

  describe('getNextBatchLabel', () => {
    it('returns same-day time-only label', async () => {
      const payload = buildStatusPayload()
      const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => payload }))

      const { result } = renderHook(() =>
        useDatasetStatus({ fetchImpl, nowImpl: () => new Date('2026-05-18T07:00:00.000Z') })
      )

      await waitFor(() => expect(result.current.status).toBe('success'))
      expect(result.current.getNextBatchLabel('institutional')).toBe('公布時段 16:30')
      expect(result.current.getNextBatchLabel('institutional', 'en')).toBe('publish window 16:30')
    })

    it('prints only the publish window, not the next run date (契約 10.4 D807)', async () => {
      const payload = buildStatusPayload()
      const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => payload }))

      const { result } = renderHook(() =>
        useDatasetStatus({ fetchImpl, nowImpl: () => new Date('2026-05-18T07:00:00.000Z') })
      )

      await waitFor(() => expect(result.current.status).toBe('success'))
      expect(result.current.getNextBatchLabel('revenue')).toBe('公布時段 19:30')
      expect(result.current.getNextBatchLabel('revenue', 'en')).toBe('publish window 19:30')
    })

    it('returns empty string for unknown dataset', async () => {
      const payload = buildStatusPayload()
      const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => payload }))

      const { result } = renderHook(() => useDatasetStatus({ fetchImpl }))

      await waitFor(() => expect(result.current.status).toBe('success'))
      expect(result.current.getNextBatchLabel('nonexistent')).toBe('')
    })
  })

  it('respects custom pollIntervalMs (real timers)', async () => {
    let fetchCount = 0
    const fetchImpl = vi.fn(async () => {
      fetchCount += 1
      return { ok: true, json: async () => buildStatusPayload() }
    })

    renderHook(() => useDatasetStatus({ fetchImpl, pollIntervalMs: 100 }))

    await waitFor(() => expect(fetchCount).toBeGreaterThanOrEqual(1))
    const initialCount = fetchCount

    await new Promise((resolve) => setTimeout(resolve, 250))

    expect(fetchCount).toBeGreaterThan(initialCount)
  })
})
