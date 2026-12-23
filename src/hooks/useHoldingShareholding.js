// @ts-check
import { useEffect, useState } from 'react'
import { API_ENDPOINTS } from '../lib/apiEndpoints.js'

/**
 * @typedef {{ status: 'idle' | 'loading' | 'ready' | 'empty' | 'error', code: string, rows: any[] }} ShareholdingEntry
 */

/** @type {{ cacheKey: string, entry: ShareholdingEntry }} */
const IDLE_RESOLVED = {
  cacheKey: '',
  entry: { status: 'idle', code: '', rows: [] },
}

/** @type {Map<string, ShareholdingEntry>} */
const shareholdingCache = new Map()
/** @type {Map<string, Promise<ShareholdingEntry>>} */
const inflightByKey = new Map()
const REQUEST_CALENDAR_DAYS = 30
const REQUEST_TIMEOUT_MS = 15_000

function todayIsoTPE() {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  return formatter.format(new Date())
}

function shiftIsoBackByDays(yyyymmdd, days) {
  const date = new Date(`${yyyymmdd}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() - days)
  return date.toISOString().slice(0, 10)
}

export function __resetHoldingShareholdingCacheForTests() {
  shareholdingCache.clear()
  inflightByKey.clear()
}

/**
 * Lazy-load foreign shareholding rows for one stock code when its drawer opens.
 * Empty and 304 responses (e.g. warrants/ETFs) are cached per code per Taipei day so
 * reopening the drawer or switching tabs does not re-fetch them repeatedly.
 *
 * @param {string | null | undefined} code
 * @returns {ShareholdingEntry}
 */
export function useHoldingShareholding(code) {
  const normalizedCode = String(code || '').trim()
  const day = todayIsoTPE()
  const cacheKey = normalizedCode ? `${normalizedCode}:${day}` : ''
  const cached = cacheKey ? shareholdingCache.get(cacheKey) || null : null
  const [resolved, setResolved] = useState(IDLE_RESOLVED)

  useEffect(() => {
    if (!normalizedCode || !cacheKey || cached) return undefined

    let active = true
    let inflight = inflightByKey.get(cacheKey)
    if (!inflight) {
      const startDate = shiftIsoBackByDays(day, REQUEST_CALENDAR_DAYS)
      const params = new URLSearchParams({
        dataset: 'shareholding',
        code: normalizedCode,
        start_date: startDate,
        end_date: day,
        cache_ok: '1',
      })
      const url = `${API_ENDPOINTS.FINMIND}?${params.toString()}`
      const controller = new AbortController()
      const timeoutId = setTimeout(() => {
        controller.abort()
      }, REQUEST_TIMEOUT_MS)
      inflight = fetch(url, { cache: 'no-store', signal: controller.signal })
        .then(async (response) => {
          if (response.status === 304) {
            /** @type {ShareholdingEntry} */
            const emptyEntry = { status: 'empty', code: normalizedCode, rows: [] }
            shareholdingCache.set(cacheKey, emptyEntry)
            return emptyEntry
          }
          if (!response.ok) {
            return /** @type {ShareholdingEntry} */ ({
              status: 'error',
              code: normalizedCode,
              rows: [],
            })
          }
          const payload = await response.json()
          const rows = Array.isArray(payload?.data) ? payload.data : []
          /** @type {ShareholdingEntry} */
          const entry = {
            status: rows.length > 0 ? 'ready' : 'empty',
            code: normalizedCode,
            rows,
          }
          shareholdingCache.set(cacheKey, entry)
          return entry
        })
        .catch(
          () =>
            /** @type {ShareholdingEntry} */ ({
              status: 'error',
              code: normalizedCode,
              rows: [],
            })
        )
        .finally(() => {
          clearTimeout(timeoutId)
          inflightByKey.delete(cacheKey)
        })
      inflightByKey.set(cacheKey, inflight)
    }

    inflight.then((entry) => {
      if (!active) return
      setResolved({ cacheKey, entry })
    })

    return () => {
      active = false
      setResolved((prev) => (prev.entry.status === 'error' ? IDLE_RESOLVED : prev))
    }
  }, [cacheKey, cached, day, normalizedCode])

  if (!normalizedCode) return { status: 'idle', code: '', rows: [] }
  if (cached) return cached
  if (resolved.cacheKey === cacheKey) return resolved.entry
  return { status: 'loading', code: normalizedCode, rows: [] }
}
