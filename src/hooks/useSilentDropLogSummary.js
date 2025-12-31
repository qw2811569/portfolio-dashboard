// @ts-check
import { useCallback, useEffect, useRef, useState } from 'react'
import { API_ENDPOINTS, buildApiUrl } from '../lib/apiEndpoints.js'

export const SILENT_DROP_LOG_SUMMARY_POLL_INTERVAL_MS = 60 * 1000

function normalizeOptions(opts = {}) {
  if (typeof opts === 'string') return { date: opts }
  return opts || {}
}

function formatFetchError(payload, res) {
  if (payload?.error === 'summary-stale') {
    const asOf = payload?.freshness?.asOf || payload?.storage?.freshness?.asOf
    return asOf ? `摘要資料過舊（截至 ${asOf}，超出容許範圍）` : '摘要資料過舊（超出容許範圍）'
  }
  return payload?.error || `silent-drop-log-summary failed (${res?.status || 'unknown'})`
}

/**
 * Dependency-free polling hook for /api/silent-drop-log-summary.
 *
 * Keeps the previous successful payload during refresh/error so mounted
 * surfaces can collapse quietly instead of throwing or flashing empty state.
 *
 * @param {{
 *   date?: string,
 *   enabled?: boolean,
 *   fetchImpl?: typeof fetch,
 *   pollIntervalMs?: number,
 * }} [opts]
 */
export function useSilentDropLogSummary(opts = {}) {
  const {
    date = 'today',
    enabled = true,
    fetchImpl = typeof globalThis !== 'undefined' ? globalThis.fetch : undefined,
    pollIntervalMs = SILENT_DROP_LOG_SUMMARY_POLL_INTERVAL_MS,
  } = normalizeOptions(opts)

  const [state, setState] = useState({
    status: 'idle',
    data: null,
    error: null,
    lastFetchedAt: null,
  })
  const stateRef = useRef(state)
  stateRef.current = state

  const fetchOnce = useCallback(
    async (signal) => {
      if (typeof fetchImpl !== 'function') return
      setState((prev) => ({
        ...prev,
        status: 'loading',
        error: null,
      }))

      // eslint-disable-next-line codebase-rules/no-component-trycatch -- ticket=p2-5-r2 reason=polling-hook-must-swallow-network-errors
      try {
        const res = await fetchImpl(buildApiUrl(API_ENDPOINTS.SILENT_DROP_LOG_SUMMARY, { date }), {
          headers: { Accept: 'application/json' },
          credentials: 'same-origin',
          signal,
        })
        const payload = await res.json().catch(() => null)
        if (signal?.aborted) return
        if (!res.ok || !payload?.ok) {
          setState((prev) => ({
            ...prev,
            status: 'error',
            error: formatFetchError(payload, res),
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
          // safe-error-render: internal hook state · UI consumer reads { status } only
          error: String(err?.message || err || 'fetch failed'),
          lastFetchedAt: new Date().toISOString(),
        }))
      }
    },
    [date, fetchImpl]
  )

  useEffect(() => {
    if (!enabled || typeof fetchImpl !== 'function') return undefined
    let alive = true
    let timeoutId = null
    let controller = null

    const interval =
      typeof pollIntervalMs === 'number' && pollIntervalMs > 0
        ? pollIntervalMs
        : SILENT_DROP_LOG_SUMMARY_POLL_INTERVAL_MS

    const run = async () => {
      if (!alive) return
      controller = typeof AbortController === 'function' ? new AbortController() : null
      await fetchOnce(controller?.signal)
      if (!alive) return
      timeoutId = setTimeout(run, interval)
    }

    run()

    return () => {
      alive = false
      controller?.abort()
      if (timeoutId) clearTimeout(timeoutId)
    }
  }, [enabled, fetchImpl, fetchOnce, pollIntervalMs])

  return {
    status: state.status,
    data: state.data,
    summary: state.data,
    error: state.error,
    lastFetchedAt: state.lastFetchedAt,
    isDegraded: state.data?.degraded === true || state.data?.storage?.degraded === true,
    degradedReason: state.data?.degradedReason || state.data?.storage?.degradedReason || null,
    isLoading: state.status === 'loading' && !state.data,
    isRefreshing: state.status === 'loading' && Boolean(state.data),
    isError: state.status === 'error',
  }
}

export default useSilentDropLogSummary
