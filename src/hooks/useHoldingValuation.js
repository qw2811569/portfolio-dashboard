// @ts-check
import { useEffect, useState } from 'react'
import { API_ENDPOINTS } from '../lib/apiEndpoints.js'

/**
 * @typedef {{ status?: number } & Error} ErrorWithStatus
 */

/**
 * @typedef {object} HoldingValuationData
 * @property {number | null | undefined} [currentPrice]
 * @property {number | null | undefined} [pe]
 * @property {number | null | undefined} [per]
 * @property {number | null | undefined} [pbr]
 * @property {number | null | undefined} [dividendYield]
 * @property {{ lower?: number | null, upper?: number | null } | null | undefined} [peBand]
 * @property {number | null | undefined} [targetPrice]
 * @property {string | null | undefined} [targetDate]
 * @property {string | null | undefined} [targetSource]
 * @property {string | null | undefined} [updatedAt]
 */

/**
 * @typedef {object} CacheEntry
 * @property {HoldingValuationData} data
 * @property {number} fetchedAtMs
 * @property {number} expiresAtMs
 */

/**
 * @typedef {object} ValuationState
 * @property {'idle' | 'loading' | 'ready' | 'pending' | 'error'} status
 * @property {string} [code]
 * @property {HoldingValuationData | null} [data]
 * @property {ErrorWithStatus | Error | null} [error]
 * @property {boolean} [pending]
 */

// Mirrors api/valuation.js:13 (`Cache-Control: public, max-age=300, s-maxage=300`).
// This is a client payload reuse TTL, not a data-source cooldown; do not copy
// it to FinMind cooldowns. See api/_lib/finmind-governor.js:6-12 for the
// 2026-05-24 incident where a 5-minute FinMind cooldown over-blocked calls.
const VALUATION_CACHE_TTL_MS = 5 * 60 * 1000

/** @type {Map<string, CacheEntry>} */
const valuationCache = new Map()

/**
 * @param {string | null | undefined} code
 * @param {number} [now]
 * @returns {HoldingValuationData | null}
 */
export function readValuationCache(code, now = Date.now()) {
  const normalizedCode = String(code || '').trim()
  if (!normalizedCode) return null

  const entry = valuationCache.get(normalizedCode)
  if (!entry) return null
  if (entry.expiresAtMs > now) return entry.data

  valuationCache.delete(normalizedCode)
  return null
}

/**
 * @param {string | null | undefined} code
 * @param {HoldingValuationData} payload
 * @param {number} [now]
 * @returns {CacheEntry | null}
 */
export function writeValuationCache(code, payload, now = Date.now()) {
  const normalizedCode = String(code || '').trim()
  if (!normalizedCode) return null

  const entry = {
    data: payload,
    fetchedAtMs: now,
    expiresAtMs: now + VALUATION_CACHE_TTL_MS,
  }
  valuationCache.set(normalizedCode, entry)
  return entry
}

/**
 * Sprint C / B11: shared per-stock valuation fetch. Previously embedded in
 * `HoldingDrillPane`; extracted here so `HoldingDetailPane` (canonical
 * drawer) can also enrich its valuation cells with fresh `/api/valuation`
 * data without recomputing or re-fetching.
 *
 * Per audit Round 2/3 (2026-05-10) and Sprint C decision: keep the canonical
 * drawer shell, route fresh valuation through the same hook the drill pane
 * already proves works on production.
 *
 * @param {string | null | undefined} code
 * @returns {ValuationState}
 */
export function useHoldingValuation(code) {
  const normalizedCode = String(code || '').trim()
  const cached = normalizedCode ? readValuationCache(normalizedCode) : null
  const [resolved, setResolved] = useState(() => ({
    code: cached ? normalizedCode : '',
    data: cached || null,
    error: null,
    pending: false,
  }))

  useEffect(() => {
    if (!normalizedCode) return undefined
    if (cached) return undefined

    const controller = new AbortController()
    let active = true

    fetch(`${API_ENDPOINTS.VALUATION}?code=${encodeURIComponent(normalizedCode)}`, {
      signal: controller.signal,
      cache: 'no-store',
    })
      .then(
        /**
         * @param {Response} response
         * @returns {Promise<ValuationState>}
         */
        async (response) => {
          if (response.status === 304) {
            return { status: 'pending', data: null, error: null }
          }
          if (!response.ok) {
            const error = /** @type {ErrorWithStatus} */ (
              Object.assign(new Error(`valuation fetch failed (${response.status})`), {
                status: response.status,
              })
            )
            throw error
          }

          const payload = await response.json()
          return {
            status: 'ready',
            code: normalizedCode,
            data: payload,
            error: null,
            pending: false,
          }
        }
      )
      .then(
        /**
         * @param {ValuationState} nextValue
         * @returns {void}
         */
        (nextValue) => {
          if (!active) return
          if (nextValue.status === 'pending') {
            setResolved({
              status: 'pending',
              code: normalizedCode,
              data: null,
              error: null,
              pending: true,
            })
            return
          }
          if (nextValue.data) writeValuationCache(normalizedCode, nextValue.data)
          setResolved(/** @type {ValuationState} */ (nextValue))
        }
      )
      .catch(
        /**
         * @param {unknown} error
         * @returns {void}
         */
        (error) => {
          if (!active || (error instanceof DOMException && error.name === 'AbortError')) return
          setResolved({
            code: normalizedCode,
            data: null,
            error: /** @type {Error} */ (error),
            pending: false,
          })
        }
      )

    return () => {
      active = false
      controller.abort()
    }
  }, [cached, normalizedCode])

  if (!normalizedCode) {
    return { status: 'idle', data: null, error: null }
  }
  if (cached) {
    return { status: 'ready', data: cached, error: null }
  }
  if (resolved.code !== normalizedCode) {
    return { status: 'loading', data: null, error: null }
  }
  if (resolved.pending) {
    return { status: 'pending', data: null, error: null }
  }
  if (resolved.error) {
    return { status: 'error', data: null, error: resolved.error }
  }
  if (resolved.data) {
    return { status: 'ready', data: resolved.data, error: null }
  }
  return { status: 'loading', data: null, error: null }
}

/**
 * Test-only escape hatch to reset the module-level cache between tests.
 * Production code must not call this.
 */
export function __resetHoldingValuationCacheForTests() {
  valuationCache.clear()
}
