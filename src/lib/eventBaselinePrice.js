// @ts-check
import { API_ENDPOINTS } from './apiEndpoints.js'
import { normalizeTradingDayKey } from './datetime.js'
import { isTradingDay } from './market.js'
import { toNullableNumber } from './numericUtils.js'

// The longest closure (Lunar New Year) stays well inside two weeks.
const MAX_CLOSED_DAYS = 14
const REQUEST_TIMEOUT_MS = 15_000
const RETRY_AFTER_MS = 10 * 60 * 1000

/**
 * The day whose close is an event's starting price: the event date itself, or the next trading day
 * when the market is closed on that date.
 *
 * @param {unknown} eventDate
 * @returns {string | null} YYYY-MM-DD
 */
export function resolveEventBaselineDate(eventDate) {
  const start = normalizeTradingDayKey(eventDate)
  if (!start) return null
  const cursor = new Date(`${start}T00:00:00Z`)
  for (let offset = 0; offset <= MAX_CLOSED_DAYS; offset += 1) {
    const key = cursor.toISOString().slice(0, 10)
    if (isTradingDay(key)) return key
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return null
}

/**
 * Close of one stock on exactly one trading day. A missing row is null, never a neighbouring day.
 *
 * @param {string} code
 * @param {string} dateKey
 * @param {(url: string, init?: RequestInit) => Promise<{ ok: boolean, json: () => Promise<any> }>} fetchImpl
 * @returns {Promise<number | null>}
 */
async function requestClose(code, dateKey, fetchImpl) {
  const params = new URLSearchParams({
    dataset: 'price',
    code,
    start_date: dateKey,
    end_date: dateKey,
    cache_ok: '1',
  })
  const response = await fetchImpl(`${API_ENDPOINTS.FINMIND}?${params}`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!response.ok) return null
  const payload = await response.json()
  const row = (Array.isArray(payload?.data) ? payload.data : []).find(
    (/** @type {{ date?: unknown }} */ item) => normalizeTradingDayKey(item?.date) === dateKey
  )
  const close = toNullableNumber(row?.close)
  return close != null && close > 0 ? close : null
}

/**
 * One request per code and day. An unanswered pair is asked again after a pause, so a source outage
 * does not turn every lifecycle pass into another request.
 *
 * @param {{ fetchImpl?: Parameters<typeof requestClose>[2], now?: () => number }} [options]
 * @returns {(code: string, dateKey: string) => Promise<number | null>}
 */
export function createEventCloseReader({
  fetchImpl = (url, init) => fetch(url, init),
  now = () => Date.now(),
} = {}) {
  /** @type {Map<string, Promise<number | null>>} */
  const requests = new Map()
  /** @type {Map<string, number>} */
  const retryAt = new Map()

  return (code, dateKey) => {
    const key = `${code}|${dateKey}`
    if (now() >= (retryAt.get(key) ?? Infinity)) {
      requests.delete(key)
      retryAt.delete(key)
    }
    const pending = requests.get(key)
    if (pending) return pending
    const request = requestClose(code, dateKey, fetchImpl)
      .catch(() => null)
      .then((close) => {
        if (close == null) retryAt.set(key, now() + RETRY_AFTER_MS)
        return close
      })
    requests.set(key, request)
    return request
  }
}

export const readEventClose = createEventCloseReader()
