// @ts-check
import { normalizeTradingDayKey } from './datetime.js'

// Dated event observations are not QS valuation certificates. Preserve their
// kind/source; a client must never turn an observation into certified close.
export function normalizeEventQuoteHistory(value) {
  const result = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result
  for (const [code, entries] of Object.entries(value)) {
    const dates = new Set()
    const rows = (Array.isArray(entries) ? entries : [])
      .flatMap((row) => {
        const asOf = normalizeTradingDayKey(row?.asOf)
        if (
          !asOf ||
          typeof row?.price !== 'number' ||
          !Number.isFinite(row.price) ||
          row.price <= 0 ||
          !['twse-mis', 'finmind-daily', 'shioaji-raw'].includes(row.source) ||
          !['intraday', 'unverified', 'close'].includes(row.priceKind) ||
          dates.has(asOf)
        )
          return []
        dates.add(asOf)
        return [{ code, price: row.price, asOf, source: row.source, priceKind: row.priceKind }]
      })
      .sort((a, b) => b.asOf.localeCompare(a.asOf))
      .slice(0, 2)
    if (rows.length) result[code] = rows
  }
  return result
}

export function mergeEventQuoteHistory(previous, rows) {
  const merged = normalizeEventQuoteHistory(previous)
  for (const [code, row] of Object.entries(rows || {}))
    merged[code] = [row, ...(merged[code] || [])]
  return normalizeEventQuoteHistory(merged)
}

export function selectEventQuotePacket(history, codes, horizon, isTradingDay) {
  const normalized = normalizeEventQuoteHistory(history)
  const requested = [...new Set(codes)]
  if (!requested.length) return null
  const dates = (normalized[requested[0]] || [])
    .map((row) => row.asOf)
    .filter(
      (date) =>
        date <= horizon &&
        isTradingDay(date) &&
        requested.every((code) => normalized[code]?.some((row) => row.asOf === date))
    )
  if (!dates.length) return null
  const asOf = dates.sort().at(-1)
  return {
    asOf,
    rows: Object.fromEntries(
      requested.map((code) => [code, normalized[code].find((row) => row.asOf === asOf)])
    ),
  }
}
