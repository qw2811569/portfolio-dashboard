// @ts-check
import { isDeepStrictEqual } from 'node:util'
import { queryFinMindDataset } from './finmind-governor.js'
import { isCalendarDate } from './jcs.js'
import { getFinMindDatasetConfig } from '../../src/lib/dataAdapters/finmindDatasetRegistry.js'

// FinMind Technical: stock_id is reused. date is the listing date, end_date
// the last trading day (not fulfillment_end_date). Require an issue covering
// the actual price and reject any later issue already listed on the query day.
function warrantEnd(rows, lastPriceDay, day) {
  let end = null
  for (const { date, end_date: last } of rows) {
    if (!isCalendarDate(date) || !isCalendarDate(last) || date > last) return null
    if (date > day) continue
    if (last >= day || date > lastPriceDay) return null
    if (last >= lastPriceDay) {
      if (end && last !== end) return null
      end = last
    }
  }
  return end && { lastTradingDay: end }
}

// The price window has no trade at all. That is expected only if every issue of
// this code had already ended before the window opened.
function endedBefore(rows, day, windowStart) {
  if (!isCalendarDate(windowStart)) return null
  const past = rows.filter(({ date }) => date <= day).map(({ end_date: last }) => last)
  if (!past.length || past.some((last) => last >= windowStart)) return null
  return past.sort().at(-1)
}

/** One lazy, bounded snapshot per source per run. No cross-day negative cache.
 * @param {string[]} codes
 * @param {string} day
 */
export function createInstrumentEvidenceLookup(codes, day) {
  const wanted = new Set(codes)
  const snapshots = new Map()
  async function matching(key, code) {
    if (!snapshots.has(key)) {
      // The unfiltered warrant table can take about a minute (FinMind docs).
      const rows = await queryFinMindDataset(key, {
        requireComplete: true,
        timeoutMs: key === 'warrantSummary' ? 90000 : 8000,
      }).catch(() => [])
      snapshots.set(
        key,
        rows.filter((row) => wanted.has(row?.stock_id))
      )
    }
    return snapshots.get(key).filter((row) => row.stock_id === code)
  }

  // The summary is warrant-only. Match the issue itself (not its underlying),
  // and only on its trading interval: an old or future use of the same id
  // says nothing about the instrument trading on the requested day.
  // getPrices returns the last traded day in the price window, or the start of
  // a window that the provider confirmed to be empty.
  async function lookupWarrant(dataset, code, getPrices) {
    const rows = await matching('warrantSummary', code)
    let issue
    let expired = false
    for (const row of rows) {
      const { date, end_date: last } = row
      if (!isCalendarDate(date) || !isCalendarDate(last) || date > last) return null
      if (date > day) continue
      if (last < day) {
        expired = true
        continue
      }
      if (issue && !isDeepStrictEqual(issue, row)) return null
      issue = row
    }
    // The official adapter also falls back for expired warrants. An old
    // issue alone cannot prove expiry: apply the same price test as PD-43.
    if (!issue) {
      if (!expired) return null
      const { lastPriceDay, emptySince } = await getPrices(code)
      if (lastPriceDay) return lookupEnd(code, lastPriceDay, rows)
      const lastTradingDay = endedBefore(rows, day, emptySince)
      return (
        lastTradingDay && {
          code,
          reason: 'instrument-ended',
          source: getFinMindDatasetConfig('warrantSummary').finmindDataset,
          lastTradingDay,
        }
      )
    }
    // A live warrant without institutional trades in the whole range is a real
    // empty answer from the provider, not a data type that does not apply.
    if (dataset === 'institutional') return { code, reason: 'provider-reported-empty' }
    return {
      code,
      reason: 'not-applicable',
      source: getFinMindDatasetConfig('warrantSummary').finmindDataset,
      instrumentType: 'warrant',
      listingDate: issue.date,
      lastTradingDay: issue.end_date,
    }
  }

  async function lookupEnd(code, lastPriceDay, warrantRows = null) {
    if (!isCalendarDate(lastPriceDay) || lastPriceDay >= day) return null
    let key
    let evidence
    if (warrantRows || (/^\d{5}[0-9A-Z]$/.test(code) && !/^00/.test(code))) {
      key = 'warrantSummary'
      evidence = warrantEnd(warrantRows ?? (await matching(key, code)), lastPriceDay, day)
    } else if (/^\d{4}$/.test(code)) {
      key = 'stockDelisting'
      const rows = await matching(key, code)
      // A delisting date bounds trading from above. It is not a trade date.
      if (rows.length !== 1 || !isCalendarDate(rows[0].date)) return null
      const delistingDate = rows[0].date
      if (delistingDate <= lastPriceDay || delistingDate >= day) return null
      // A transfer or relisting can keep the same code on another market.
      const listings = await matching('stockInfo', code)
      if (listings.some((row) => !isCalendarDate(row.date) || row.date >= delistingDate))
        return null
      if (!listings.some((row) => row.date >= lastPriceDay)) return null
      evidence = { delistingDate }
    }
    if (!evidence) return null
    return {
      code,
      reason: 'instrument-ended',
      source: getFinMindDatasetConfig(key).finmindDataset,
      ...evidence,
    }
  }
  return { lookupEnd, lookupWarrant }
}
