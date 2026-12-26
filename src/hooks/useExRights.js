// @ts-check
import { useEffect, useState } from 'react'
import { API_ENDPOINTS } from '../lib/apiEndpoints.js'

/**
 * Fetch ex-rights records for the active portfolio's holdings.
 * @param {string} portfolioId
 * @param {string[]} codes
 */
export function useExRights(portfolioId, codes = []) {
  const normalizedCodes = Array.isArray(codes)
    ? [...new Set(codes.map((c) => String(c || '').trim()).filter(Boolean))].sort().join(',')
    : ''
  const requestKey = portfolioId && normalizedCodes ? `${portfolioId}:${normalizedCodes}` : null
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
    const params = new URLSearchParams({ portfolioId, codes: normalizedCodes })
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
  }, [normalizedCodes, portfolioId, requestKey])

  if (!requestKey) return { status: 'idle', data: null, error: null, loading: false }
  if (result.requestKey !== requestKey)
    return { status: 'loading', data: null, error: null, loading: true }
  return { status: result.status, data: result.data, error: result.error, loading: false }
}
