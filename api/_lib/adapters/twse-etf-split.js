// @ts-check
/**
 * TWSE ETF split / reverse-split (PR-HPI-2, decision §1 來源 v20):
 *
 * - `/rwd/zh/split/TWTC9U` — the PRE-ANNOUNCEMENT table: carries the exact
 *   `分割(反分割)比率` (= afterUnits / beforeUnits) but is CURRENT-ONLY — it ignores any
 *   `startDate`/`endDate` and echoes no range, so it can never prove historical coverage;
 *   it is only useful for the PR-HPI-2b snapshot archive (exact ratio) and as a current
 *   preview.
 * - `/rwd/zh/split/TWTCAU` — the RESULT table (恢復買賣參考價): accepts a historical range
 *   and echoes `startDate`/`endDate`; carries the event (code, resume date, split vs
 *   reverse) and prices but NO ratio. It is the coverage / no-event proof for the `split`
 *   and `reverseSplit` families.
 *
 * Output = raw assertions as decimal STRINGS; the price columns are never turned into a
 * quantity factor (§1: "`reference/before` 價格 factor 不得改 qty").
 */
import { hasDuplicateFields } from '../../../scripts/lib/official-corporate-actions.mjs'
import { rocYmdToIso } from '../../../src/lib/rocDate.js'
import { exactQuantityToken } from '../quantity-token-grammar.js'

export const TWSE_RWD_BASE = 'https://www.twse.com.tw/rwd/zh'
export const TWSE_ETF_SPLIT_TABLES = Object.freeze({
  TWTC9U: Object.freeze({
    kind: 'preannouncement',
    currentOnly: true,
    path: `${TWSE_RWD_BASE}/split/TWTC9U`,
    requiredFields: Object.freeze(['停止買賣日期', 'ETF代號', '名稱', '分割(反分割)', '恢復買賣日期', '分割(反分割)比率']),
  }),
  TWTCAU: Object.freeze({
    kind: 'result',
    currentOnly: false,
    path: `${TWSE_RWD_BASE}/split/TWTCAU`,
    requiredFields: Object.freeze(['恢復買賣日期', 'ETF代號', '名稱', '分割(反分割)', '停止買賣前收盤價格', '恢復買賣參考價']),
    readEcho: (payload) => ({ start: payload?.startDate, end: payload?.endDate }),
  }),
})

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/u

export function compactDate(iso) {
  if (!ISO_RE.test(String(iso))) throw new Error(`[twse-etf-split] not an ISO date: ${JSON.stringify(iso)}`)
  return String(iso).replace(/-/gu, '')
}

/** `114/06/18` → `2025-06-18`; else null */
export function parseRocDate(value) {
  const match = /^(\d{2,3})\/(\d{2})\/(\d{2})$/u.exec(String(value ?? '').trim())
  return match ? rocYmdToIso(Number(match[1]), match[2], match[3]) : null
}

export function buildTwseEtfSplitUrl(table, { startDate, endDate } = {}) {
  const spec = TWSE_ETF_SPLIT_TABLES[table]
  if (!spec) throw new Error(`[twse-etf-split] unknown table ${JSON.stringify(table)}`)
  const params = new URLSearchParams({ response: 'json' })
  if (!spec.currentOnly) {
    if (!ISO_RE.test(String(startDate)) || !ISO_RE.test(String(endDate)) || startDate > endDate) {
      throw new Error(`[twse-etf-split] invalid window ${JSON.stringify({ startDate, endDate })}`)
    }
    params.set('startDate', compactDate(startDate))
    params.set('endDate', compactDate(endDate))
  }
  return `${spec.path}?${params.toString()}`
}

function cell(row, fields, name) {
  const index = fields.indexOf(name)
  return index >= 0 && Array.isArray(row) ? String(row[index] ?? '').trim() : ''
}

/** the cell VALUE as sent, untrimmed and uncoerced (quantity cells: the §1 grammar must see it as-is) */
function rawCell(row, fields, name) {
  const index = fields.indexOf(name)
  return index >= 0 && Array.isArray(row) ? row[index] : undefined
}

/** the §1 v20 grammar verbatim on the value as sent: whitespace, loose comma, leading zero, or a JSON number → null (Codex R4 / R12) */
function decimalText(value) {
  return exactQuantityToken(value)
}

/** `分割` → split, `反分割` → reverseSplit, else null */
export function familyOf(kindText) {
  const text = String(kindText ?? '').trim()
  if (text === '分割') return 'split'
  if (text === '反分割') return 'reverseSplit'
  return null
}

/**
 * Parse ONE table response (pure). `TWTCAU` needs the requested window and must echo it;
 * `TWTC9U` is current-only: `echo` is `null` and the result is tagged `currentOnly` so a
 * caller can never mistake it for coverage of a requested window.
 * @returns {{ status: 'ok', table: string, kind: string, currentOnly: boolean, echo: { start: string, end: string } | null, fields: string[], rows: any[] } | { status: 'failed' | 'malformed' | 'range-mismatch', table: string, kind: string, currentOnly: boolean, why: string, echo?: { start: string | null, end: string | null } | null }}
 */
export function parseTwseEtfSplitTable(table, payload, { startDate, endDate } = {}) {
  const spec = TWSE_ETF_SPLIT_TABLES[table]
  if (!spec) throw new Error(`[twse-etf-split] unknown table ${JSON.stringify(table)}`)
  const base = { table, kind: spec.kind, currentOnly: spec.currentOnly }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { ...base, status: 'failed', why: 'response is not an object' }
  if (typeof payload.stat !== 'string' || payload.stat.toUpperCase() !== 'OK') return { ...base, status: 'failed', why: `stat ${JSON.stringify(payload.stat)}` }
  const rawFields = Array.isArray(payload.fields) && payload.fields.every((field) => typeof field === 'string') ? payload.fields.map((field) => field.trim()) : null
  if (!rawFields) return { ...base, status: 'malformed', why: 'fields are not scalar strings' }
  if (hasDuplicateFields(rawFields)) return { ...base, status: 'malformed', why: 'duplicate fields' }
  const missing = spec.requiredFields.filter((field) => !rawFields.includes(field))
  if (missing.length) return { ...base, status: 'malformed', why: `missing fields ${missing.join(', ')}` }
  if (!Array.isArray(payload.data)) return { ...base, status: 'malformed', why: 'data is not an array' }
  // every row must be exactly as wide as the fields, or a cell would be read under another field's name
  if (!payload.data.every((row) => Array.isArray(row) && row.length === rawFields.length)) return { ...base, status: 'malformed', why: 'a row is not as wide as fields' }
  if (spec.currentOnly) return { ...base, status: 'ok', echo: null, fields: rawFields, rows: payload.data }
  const rawEcho = spec.readEcho(payload) || {}
  const scalar = (value) => (typeof value === 'string' || typeof value === 'number' ? String(value) : null)
  const echo = { start: scalar(rawEcho.start), end: scalar(rawEcho.end) }
  if (!ISO_RE.test(String(startDate)) || !ISO_RE.test(String(endDate))) return { ...base, status: 'failed', why: 'a result table needs the requested window', echo }
  if (echo.start !== compactDate(startDate) || echo.end !== compactDate(endDate)) {
    return { ...base, status: 'range-mismatch', why: `echo ${echo.start}~${echo.end} ≠ requested ${compactDate(startDate)}~${compactDate(endDate)}`, echo }
  }
  return { ...base, status: 'ok', echo: { start: echo.start, end: echo.end }, fields: rawFields, rows: payload.data }
}

/**
 * Raw assertions. TWTCAU rows are EVENTS (no ratio); TWTC9U rows are PREANNOUNCEMENTS
 * with the exact ratio. Prices are carried as strings for cross-checks only.
 * @param {ReturnType<typeof parseTwseEtfSplitTable>} parsed
 * @param {{ code?: string }} [filter]
 */
export function extractTwseEtfSplitAssertions(parsed, { code } = {}) {
  if (parsed.status !== 'ok') return []
  const { table, fields, rows } = parsed
  const out = []
  for (const row of rows) {
    const rowCode = cell(row, fields, 'ETF代號')
    if (code && rowCode !== code) continue
    const family = familyOf(cell(row, fields, '分割(反分割)'))
    if (table === 'TWTCAU') {
      out.push({
        source: 'TWTCAU',
        market: 'twse',
        code: rowCode,
        family,
        effectiveDate: parseRocDate(cell(row, fields, '恢復買賣日期')),
        beforeClose: decimalText(cell(row, fields, '停止買賣前收盤價格')),
        referencePrice: decimalText(cell(row, fields, '恢復買賣參考價')),
        ratio: null, // the result table carries NO ratio — never derived from the prices
        row: Object.freeze([...row]),
      })
    } else {
      out.push({
        source: 'TWTC9U',
        market: 'twse',
        code: rowCode,
        family,
        effectiveDate: parseRocDate(cell(row, fields, '恢復買賣日期')),
        haltDate: parseRocDate(cell(row, fields, '停止買賣日期')),
        ratio: decimalText(rawCell(row, fields, '分割(反分割)比率')), // afterUnits / beforeUnits — untrimmed: the grammar decides
        row: Object.freeze([...row]),
      })
    }
  }
  return out
}

function isTimeoutError(error) {
  return (
    error?.name === 'TimeoutError' ||
    error?.name === 'AbortError' ||
    error?.code === 'ETIMEDOUT' ||
    error?.code === 'ABORT_ERR'
  )
}

/**
 * The only I/O; keeps the raw response text for content-addressed storage.
 * @param {string} table
 * @param {{ startDate?: string, endDate?: string, fetchImpl?: typeof fetch, timeoutMs?: number }} options
 */
export async function fetchTwseEtfSplitTable(table, { startDate, endDate, fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  const spec = TWSE_ETF_SPLIT_TABLES[table]
  if (!spec) throw new Error(`[twse-etf-split] unknown table ${JSON.stringify(table)}`)
  let url
  try {
    url = buildTwseEtfSplitUrl(table, { startDate, endDate })
  } catch (error) {
    return { status: 'failed', table, kind: spec.kind, currentOnly: spec.currentOnly, url: '', rawText: null, why: String(error?.message || error) }
  }
  try {
    const response = await fetchImpl(url, { headers: { Accept: 'application/json', 'User-Agent': 'portfolio-dashboard/1.0' }, signal: AbortSignal.timeout(timeoutMs) })
    const rawText = await response.text()
    if (!response.ok) return { status: 'failed', sourceUnavailable: true, failureKind: 'http', statusCode: response.status, table, kind: spec.kind, currentOnly: spec.currentOnly, url, rawText, why: `HTTP ${response.status}` }
    let payload
    try {
      payload = JSON.parse(rawText)
    } catch {
      return { status: 'failed', sourceUnavailable: true, failureKind: 'non_json', statusCode: response.status, table, kind: spec.kind, currentOnly: spec.currentOnly, url, rawText, why: 'response is not JSON' }
    }
    return { ...parseTwseEtfSplitTable(table, payload, { startDate, endDate }), url, rawText }
  } catch (error) {
    return { status: 'failed', sourceUnavailable: true, failureKind: isTimeoutError(error) ? 'timeout' : 'network', statusCode: null, table, kind: spec.kind, currentOnly: spec.currentOnly, url, rawText: null, why: String(error?.message || error) }
  }
}
