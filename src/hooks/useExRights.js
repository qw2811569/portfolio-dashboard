// @ts-check
import { useEffect, useState } from 'react'
import { API_ENDPOINTS } from '../lib/apiEndpoints.js'
import { canFetchExRights } from '../lib/exRightsNote.js'
import { isViewModeEnabled } from '../lib/viewModeContract.js'

/**
 * Fetch ex-rights records only for owner portfolio `me` when row-level display is enabled.
 * @param {string} portfolioId
 * @param {string[]} codes
 * @param {{ viewMode?: string, refreshKey?: string }} [options]
 */
export function useExRights(
  portfolioId,
  codes = [],
  { viewMode = 'retail', refreshKey = '' } = {}
) {
  const pid = String(portfolioId || '').trim()
  const showRows = isViewModeEnabled('showHoldingsRows', viewMode)
  const allowed = canFetchExRights(pid, viewMode)
  const normalizedCodes =
    allowed && Array.isArray(codes)
      ? [...new Set(codes.map((c) => String(c || '').trim()).filter(Boolean))].sort().join(',')
      : ''
  const requestKey =
    allowed && normalizedCodes ? `${pid}:${normalizedCodes}:${String(refreshKey || '')}` : null
  const [result, setResult] = useState({
    requestKey: null,
    status: 'idle',
    data: null,
    error: null,
  })

  useEffect(() => {
    if (!requestKey) return undefined
    let active = true
    const controller = new AbortController()
    const params = new URLSearchParams({ portfolioId: pid, codes: normalizedCodes })
    fetch(`${API_ENDPOINTS.EX_RIGHTS}?${params.toString()}`, { signal: controller.signal })
      .then(async (response) => {
        const payload = await response.json().catch(() => null)
        if (!response.ok) throw new Error(payload?.error || `HTTP ${response.status}`)
        if (!active || controller.signal.aborted) return
        const status = payload?.status === 'ready' ? 'ready' : 'missing'
        setResult({ requestKey, status, data: payload, error: null })
      })
      .catch((error) => {
        if (!active || controller.signal.aborted || error?.name === 'AbortError') return
        setResult({ requestKey, status: 'error', data: null, error })
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [normalizedCodes, pid, requestKey])

  if (!pid || !showRows) return { status: 'idle', data: null, error: null, loading: false }
  if (!allowed) {
    return {
      status: 'ready',
      data: {
        status: 'ready',
        portfolioId: pid,
        startDate: null,
        results: [],
        sources: { twse: null, tpex: null },
      },
      error: null,
      loading: false,
    }
  }
  if (!requestKey) return { status: 'idle', data: null, error: null, loading: false }
  if (result.requestKey !== requestKey)
    return { status: 'loading', data: null, error: null, loading: true }
  return { status: result.status, data: result.data, error: result.error, loading: false }
}
