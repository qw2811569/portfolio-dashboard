// @ts-check
import {
  normalizeOfficialDate,
  postTpexJson,
} from '../../../src/lib/dataAdapters/twseOfficialUtils.js'
import {
  acquireOfficialDailySlot,
  releaseOfficialDailySlot,
} from '../twse-official-daily-limiter.js'

/**
 * Same official fetch module, parameters and raw table contract as the existing
 * TPEx adapters. Publication only: do not use their query-date fallback or turn
 * an unverified empty response into absence. No per-stock normalization or DC
 * judgment belongs here. The adapters and their browser source manifest stay intact.
 */
export async function fetchOtcChipsPublication(dataset, date) {
  await acquireOfficialDailySlot({})
  try {
    const institutional = dataset === 'institutional'
    const payload = await postTpexJson(
      institutional ? 'insti/dailyTrade' : 'margin/balance',
      {
        date: date.replace(/-/g, ''),
        ...(institutional ? { type: 'Daily', sect: 'AL' } : {}),
      },
      { retryOptions: { maxAttempts: 1 } }
    )
    const table = Array.isArray(payload?.tables) ? payload.tables[0] : null
    const rawDate = normalizeOfficialDate(table?.date || payload?.date)
    const rows = table?.data
    const valid =
      rawDate === date &&
      Array.isArray(rows) &&
      rows.length > 0 &&
      (!table?.date ||
        !payload?.date ||
        normalizeOfficialDate(table.date) === normalizeOfficialDate(payload.date)) &&
      rows.every(
        (row) =>
          Array.isArray(row) &&
          row.length === (institutional ? 24 : 20) &&
          row.every((cell) => typeof cell === 'string' || Number.isFinite(cell))
      )
    return valid ? 'published' : 'unknown'
  } finally {
    releaseOfficialDailySlot()
  }
}
