// @ts-check
/**
 * The tracked-stocks payload GRAMMAR — one rule for what the strict reader accepts and
 * what any writer may persist (Codex R18 on #1125: the generic writer and the production
 * sync CLI could store a blank-name row that the very next strict read refused as
 * `malformed`; reader and writers must share the rule, so it lives here, imported by
 * both `tracked-stocks.js` and `tracked-stocks-store.js`).
 */

export function normalizeTrackedStock(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null

  const code = String(value.code || '').trim()
  const name = String(value.name || '').trim()
  const type = String(value.type || '股票').trim() || '股票'

  if (!code || !name) return null

  return { code, name, type }
}

export function dedupeTrackedStocks(values = []) {
  const deduped = []
  const seen = new Set()

  for (const value of Array.isArray(values) ? values : []) {
    const normalized = normalizeTrackedStock(value)
    if (!normalized || seen.has(normalized.code)) continue
    seen.add(normalized.code)
    deduped.push(normalized)
  }

  return deduped
}

/**
 * A tracked-stocks payload is either a LIST (possibly empty — a sync that found no
 * stocks) or MALFORMED: no list-shaped field at all, OR a list with a row the
 * normaliser would drop. The old extractor folded both into "no usable list" and
 * dropped the portfolio (Codex R14 on #1125: an active portfolio's malformed blob
 * vanished behind a retired portfolio's valid one), and silently thinning a list
 * (`[{ code: '1101' }]` → `[]`) let source corruption read as `confirmed-empty` — a
 * universe with a code quietly removed, priced with `status: 'ok'` (Codex R16).
 * @returns {{ kind: 'list', stocks: any[] } | { kind: 'malformed', detail: string }}
 */
export function readTrackedStocksListShape(payload) {
  if (Array.isArray(payload)) return listShape(payload)
  if (!payload || typeof payload !== 'object') return { kind: 'malformed', detail: 'no list-shaped field' }
  // exactly ONE list-shaped alias: two of them is an ambiguity, and fail-closed cannot
  // resolve an ambiguity into an empty (or a chosen) universe (Codex R20 on #1125:
  // `{ stocks: [], items: [2330] }` read as confirmed-empty, `{ stocks: [2330], items: [null] }` as live)
  const present = ['stocks', 'items', 'holdings', 'watchlist', 'trackedStocks'].filter((key) =>
    Array.isArray(payload[key])
  )
  if (present.length === 0) return { kind: 'malformed', detail: 'no list-shaped field' }
  if (present.length > 1) {
    return { kind: 'malformed', detail: `multiple list-shaped fields: ${present.join(', ')}` }
  }
  return listShape(payload[present[0]])
}

function listShape(list) {
  const unusable = list.filter((row) => !normalizeTrackedStock(row)).length
  if (unusable > 0) {
    return { kind: 'malformed', detail: `${unusable} of ${list.length} row(s) unusable` }
  }
  return { kind: 'list', stocks: dedupeTrackedStocks(list) }
}

export const TRACKED_STOCKS_PAYLOAD_MALFORMED = 'TRACKED_STOCKS_PAYLOAD_MALFORMED'

/**
 * Refuse to persist a payload the strict reader would refuse to read: no list-shaped
 * field, or a list with a row `normalizeTrackedStock` drops (blank code / blank name).
 * An EMPTY list is writable (a sync that found nothing is a fact, `confirmed-empty`).
 * @returns {{ kind: 'list', stocks: any[] }}
 */
export function assertWritableTrackedStocksPayload(payload, { key = '' } = {}) {
  const shape = readTrackedStocksListShape(payload)
  if (shape.kind === 'malformed') {
    const error = new Error(
      `[tracked-stocks] refusing to write ${key || 'tracked-stocks payload'}: ${shape.detail} — the strict reader would refuse it on the next read`
    )
    // @ts-ignore
    error.code = TRACKED_STOCKS_PAYLOAD_MALFORMED
    // @ts-ignore
    error.detail = shape.detail
    throw error
  }
  return shape
}
