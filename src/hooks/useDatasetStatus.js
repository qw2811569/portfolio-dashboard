// @ts-check
/**
 * useDatasetStatus · Wave 6.3b.
 *
 * Polls /api/status-datasets to surface per-dataset cadence / freshness /
 * next-batch info. UI consumers (timeline strip, freshness chips, homepage
 * copy) read derived helpers so they never have to parse the raw payload.
 *
 * Polling interval is intentionally modest (60s default · 5min when no
 * datasets are applicable today) to avoid hammering the VM during user
 * sessions. SWR-style behavior without the dependency — we keep the
 * previous payload during refresh so UI doesn't flash.
 *
 * Exposes:
 *   - `data` (raw payload) for advanced consumers
 *   - `byDataset` (Map<dataset, status>) for O(1) lookups
 *   - `getFreshnessLabel(dataset, locale)` — i18n-ready chip copy
 *   - `getNextBatchLabel(dataset, locale)` — "公布時段 17:45" string
 *
 * @typedef {{
 *   dataset: string,
 *   cadence: string,
 *   uiLabel: { 'zh-TW': string, en: string },
 *   publishWindowTPE: { hour?: number, minute?: number, monthDays?: number[] },
 *   nextRunAt: string | null,
 *   applicableToday: boolean,
 *   statusTtlMs: number,
 *   canonicalCacheRange: { days?: number, months?: number, snapshot?: true } | null,
 *   coverage: { expectedDays: number } | null,
 *   lastWarmerSuccessAt: string | null,
 *   markerReadError: boolean,
 *   dayCacheEligible: boolean,
 * }} DatasetStatus
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { API_ENDPOINTS } from '../lib/apiEndpoints.js'

const DEFAULT_POLL_INTERVAL_MS = 60 * 1000
const IDLE_POLL_INTERVAL_MS = 5 * 60 * 1000

function formatHourMinute(hour, minute) {
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const h = String(Math.max(0, Math.min(23, Number(hour) || 0))).padStart(2, '0')
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const m = String(Math.max(0, Math.min(59, Number(minute) || 0))).padStart(2, '0')
  return `${h}:${m}`
}

function safeParseIso(value) {
  if (!value) return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d
}

/**
 * @param {{
 *   fetchImpl?: typeof fetch,
 *   pollIntervalMs?: number,
 *   nowImpl?: () => Date,
 * }} [opts]
 */
export function useDatasetStatus(opts = {}) {
  const {
    fetchImpl = typeof globalThis !== 'undefined' ? globalThis.fetch : undefined,
    pollIntervalMs,
    nowImpl,
  } = opts

  const [state, setState] = useState({
    status: 'idle',
    /** @type {{ ok: boolean, now: string, timezone: string, datasets: DatasetStatus[] } | null} */
    data: null,
    error: null,
    lastFetchedAt: null,
  })
  const stateRef = useRef(state)
  stateRef.current = state

  const fetchOnce = useCallback(
    async (signal) => {
      if (typeof fetchImpl !== 'function') return
      // eslint-disable-next-line codebase-rules/no-component-trycatch -- ticket=wave-6.3b reason=poll-status-needs-network-error-recovery
      try {
        const res = await fetchImpl(API_ENDPOINTS.STATUS_DATASETS, {
          headers: { Accept: 'application/json' },
          signal,
        })
        const payload = await res.json().catch(() => null)
        if (signal?.aborted) return
        if (!res.ok || !payload?.ok) {
          setState((prev) => ({
            ...prev,
            status: 'error',
            error: payload?.error || `status-datasets failed (${res?.status || 'unknown'})`,
            lastFetchedAt: new Date().toISOString(),
          }))
          return
        }
        setState({
          status: 'success',
          data: payload,
          error: null,
          lastFetchedAt: new Date().toISOString(),
        })
      } catch (err) {
        if (err?.name === 'AbortError') return
        setState((prev) => ({
          ...prev,
          status: 'error',
          // Dataset-status hook stores fetch error for diagnostic panels
          // (DevDatasetStatus, error toasts via formatters); the raw
          // message is wrapped by display layers, never templated into
          // user-visible copy.
          // safe-error-render: dataset-status diagnostic state, wrapped by formatters
          error: String(err?.message || err || 'fetch failed'),
          lastFetchedAt: new Date().toISOString(),
        }))
      }
    },
    [fetchImpl]
  )

  useEffect(() => {
    if (typeof fetchImpl !== 'function') return undefined
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    let alive = true
    let timeoutId = null

    const scheduleNext = () => {
      if (!alive) return
      const current = stateRef.current
      // Slow down polling when there are no applicable datasets today.
      const hasApplicable = current.data?.datasets?.some((d) => d.applicableToday) ?? false
      const interval =
        typeof pollIntervalMs === 'number' && pollIntervalMs > 0
          ? pollIntervalMs
          : hasApplicable
            ? DEFAULT_POLL_INTERVAL_MS
            : IDLE_POLL_INTERVAL_MS
      timeoutId = setTimeout(async () => {
        if (!alive) return
        await fetchOnce(controller?.signal)
        scheduleNext()
      }, interval)
    }

    fetchOnce(controller?.signal).then(scheduleNext)

    return () => {
      alive = false
      controller?.abort()
      if (timeoutId) clearTimeout(timeoutId)
    }
  }, [fetchImpl, fetchOnce, pollIntervalMs])

  const byDataset = useMemo(() => {
    const map = new Map()
    if (Array.isArray(state.data?.datasets)) {
      for (const entry of state.data.datasets) {
        if (entry?.dataset) map.set(entry.dataset, entry)
      }
    }
    return map
  }, [state.data])

  /**
   * @param {string} dataset
   * @param {'zh-TW' | 'en'} [locale]
   */
  const getFreshnessLabel = useCallback(
    (dataset, locale = 'zh-TW') => {
      // ROOT-H honesty: when the status feed itself is erroring we cannot confirm ANY
      // dataset's freshness. The hook keeps the prior payload during SWR revalidation
      // (...prev on error), so without this guard a previously-known dataset would keep
      // showing a fresh-looking age (e.g. "30 分鐘前更新") even though the feed is down —
      // and on a sustained outage that frozen age silently overstates, since the hook
      // can no longer observe new warmer successes. Show 狀態暫不可知 instead. (This is
      // freshness specifically; getNextBatchLabel keeps serving the static publish
      // schedule, which an outage does not invalidate.)
      if (state.status === 'error') return locale === 'en' ? 'freshness unknown' : '狀態暫不可知'
      const status = byDataset.get(dataset)
      if (!status) {
        // Only call a dataset 無資料 once the endpoint has actually RESPONDED (success)
        // and simply did not include it. Before the first successful poll (idle) we do
        // not know yet — saying 無資料 would falsely claim the dataset is empty.
        if (state.status === 'success') return locale === 'en' ? 'unavailable' : '無資料'
        return locale === 'en' ? 'freshness unknown' : '狀態暫不可知'
      }
      if (status.markerReadError) return locale === 'en' ? 'freshness unknown' : '狀態暫不可知'
      // B-RETRO-222 (full-sweep 2026-05-25): when `/api/status-datasets`
      // emits `degraded: true` (cron tried recently but the upstream
      // returned no data), surface the dedicated `卡住` label so
      // consumers + StaleBadge `degraded` variant can light up.
      // Pre-RETRO this branch was missing — the producer existed
      // but no consumer ever read `status.degraded`, leaving the
      // variant dead-code. Surfaced by `feedback_infra_pr_without_caller_validation`.
      if (status.degraded === true) {
        return locale === 'en' ? 'stuck' : '卡住'
      }
      if (status.lastWarmerSuccessAt) {
        const fetchedAt = safeParseIso(status.lastWarmerSuccessAt)
        const now = typeof nowImpl === 'function' ? nowImpl() : new Date()
        const ageMs = fetchedAt ? Math.max(0, now.getTime() - fetchedAt.getTime()) : null
        if (ageMs == null) {
          return locale === 'en' ? 'ready' : '已就緒'
        }
        const ageMin = Math.round(ageMs / (60 * 1000))
        if (ageMin < 60) return locale === 'en' ? `${ageMin}m ago` : `${ageMin} 分鐘前更新`
        const ageHr = Math.round(ageMs / (60 * 60 * 1000))
        if (ageHr < 24) return locale === 'en' ? `${ageHr}h ago` : `${ageHr} 小時前更新`
        const ageDays = Math.round(ageMs / (24 * 60 * 60 * 1000))
        return locale === 'en' ? `${ageDays}d ago` : `${ageDays} 天前更新`
      }
      if (!status.applicableToday) {
        return locale === 'en' ? 'not applicable today' : '今日不適用'
      }
      return locale === 'en' ? 'pending' : '等待更新'
    },
    [byDataset, nowImpl, state.status]
  )

  /**
   * @param {string} dataset
   * @param {'zh-TW' | 'en'} [locale]
   */
  const getNextBatchLabel = useCallback(
    (dataset, locale = 'zh-TW') => {
      const status = byDataset.get(dataset)
      if (!status?.publishWindowTPE) return ''
      const { hour, minute } = status.publishWindowTPE
      if (typeof hour !== 'number') return ''
      const time = formatHourMinute(hour, minute)
      // `publishWindowTPE` 是上游公布時段，不是受管排程；`nextRunAt` 是排程日，所以不印日期。
      return locale === 'en' ? `publish window ${time}` : `公布時段 ${time}`
    },
    [byDataset]
  )

  return {
    status: state.status,
    data: state.data,
    error: state.error,
    lastFetchedAt: state.lastFetchedAt,
    byDataset,
    getFreshnessLabel,
    getNextBatchLabel,
  }
}
