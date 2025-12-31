// @ts-check
import { fetchListedChipsPublication } from '../twse-market-data.js'
import { fetchOtcChipsPublication } from './publication-upstream.js'
import { formatTaipeiDate } from '../../../src/lib/dataAdapters/twseOfficialUtils.js'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const UNKNOWN_DELAYS_MS = [2, 4, 8, 10].map((n) => n * MINUTE_MS)

export function beforePublicationHour(date, now = Date.now()) {
  return formatTaipeiDate(new Date(now)) === date && now < Date.parse(`${date}T14:00:00+08:00`)
}

// Separate rolling admission guard: TTL/backoff normally impose tighter bounds.
// Classify at completion, but retain dispatch time to count real upstream probes.
export function publicationHourlyAllowance(receipts, now) {
  const recent = receipts.filter((entry) => entry.at > now - HOUR_MS)
  return (
    recent.length < 12 &&
    recent.filter((entry) => entry.state === 'unknown').length < 10 &&
    recent.filter((entry) => entry.state === 'published').length < 1
  )
}

async function officialPublication(market, dataset, date) {
  if (market === 'listed') return fetchListedChipsPublication(dataset, date)
  return fetchOtcChipsPublication(dataset, date)
}

export function createPublicationChecker(fetchPublication = officialPublication) {
  const memory = new Map()
  return {
    reset() {
      memory.clear()
    },
    sizeForTest() {
      return memory.size
    },
    check(market, dataset, date) {
      const now = Date.now()
      for (const [key, entry] of memory) {
        if (entry.pending) continue
        entry.receipts = entry.receipts.filter((receipt) => receipt.at > now - HOUR_MS)
        // Unknown streaks still affect future backoff even after an idle hour.
        // A TTL alone cannot discard either that streak or rolling receipts.
        if (entry.unknowns === 0 && now >= entry.until && entry.receipts.length === 0)
          memory.delete(key)
      }
      if (beforePublicationHour(date, now)) return Promise.resolve('unpublished')
      const today = formatTaipeiDate(new Date(now))
      const key = JSON.stringify([market, dataset, date])
      let entry = memory.get(key)
      if (entry?.pending) return entry.pending
      if (!entry) {
        entry = { today, pending: null, state: 'unknown', until: 0, unknowns: 0, receipts: [] }
        memory.set(key, entry)
      }
      if (entry.today !== today && entry.state === 'published') {
        entry.state = 'unknown'
        entry.until = 0
      }
      entry.today = today
      if (now < entry.until || !publicationHourlyAllowance(entry.receipts, now)) {
        return Promise.resolve(entry.state)
      }
      const current = entry
      current.receipts = current.receipts.filter((receipt) => receipt.at > now - HOUR_MS)
      // Register before executing the fetcher, including synchronous failures.
      current.pending = Promise.resolve()
        .then(() => fetchPublication(market, dataset, date))
        .catch(() => 'unknown')
        .then((result) => {
          const state = ['published', 'unpublished'].includes(result) ? result : 'unknown'
          if (memory.get(key) === current) {
            current.receipts.push({ at: now, state })
            current.state = state
            current.unknowns =
              state === 'unknown' ? Math.min(current.unknowns + 1, UNKNOWN_DELAYS_MS.length) : 0
            current.until =
              state === 'published'
                ? Date.parse(`${today}T00:00:00+08:00`) + 24 * HOUR_MS
                : Date.now() +
                  (state === 'unpublished'
                    ? 5 * MINUTE_MS
                    : UNKNOWN_DELAYS_MS[Math.min(current.unknowns - 1, 3)])
            current.pending = null
          }
          return state
        })
      return current.pending
    },
  }
}

const checker = createPublicationChecker()
export const resetPublicationChecksForTest = () => checker.reset()
export async function readPublicationReadiness(date) {
  const states = await Promise.all(
    ['listed', 'otc'].map(async (market) => {
      const results = await Promise.all(
        ['institutional', 'margin'].map((dataset) => checker.check(market, dataset, date))
      )
      return [market, results.every((state) => state === 'published')]
    })
  )
  return Object.fromEntries(states)
}
