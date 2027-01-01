// @ts-check
/**
 * TPEx official corporate-action bulletins (PR-HPI-2, decision §1 來源 v20 / §6):
 *
 * | family           | bulletin      | date grammar (request)  | quantity field                          |
 * |------------------|---------------|-------------------------|-----------------------------------------|
 * | stockDividend    | `exDailyQ`    | ROC slash `113/12/26`   | `每仟股無償配股` (shares per 1,000 old)   |
 * | capitalReduction | `revivt`      | Gregorian `2024/01/01`  | detail HTML `每壹仟股換發新股票:` (per 1,000)|
 * | parValueChange   | `pvChgRslt`   | Gregorian `2020/01/01`  | detail HTML `變更股票面額換股率:` + old/new par |
 *
 * Every bulletin answers `{ stat: 'ok', date: 'YYYYMMDD~YYYYMMDD', tables: [{ fields, data, … }] }`;
 * the `date` field is the echoed range and MUST equal the requested compact window
 * (a table that ignored the params is `range-mismatch`, never trusted). Detail cells are
 * HTML `<table>` bodies parsed by LABEL (`<th>label:</th><td>value</td>`), never by
 * position.
 *
 * Output = RAW QUANTITY ASSERTIONS as decimal STRINGS (`'28.20593851'`), effective dates
 * as ISO, the row and detail bytes kept for content-addressed storage. No factor is
 * computed here — `quantity-action-certificates.js` owns the grammar → domain → rational
 * pipeline (§1 精度 v20).
 */

import { isoToRocYear, rocYmdToIso } from '../../../src/lib/rocDate.js'

export const TPEX_BULLETIN_BASE = 'https://www.tpex.org.tw/www/zh-tw/bulletin'

export const TPEX_BULLETINS = Object.freeze({
  exDailyQ: Object.freeze({
    family: 'stockDividend',
    dateGrammar: 'roc-slash',
    requiredFields: Object.freeze(['除權息日期', '代號', '名稱', '每仟股無償配股']),
  }),
  revivt: Object.freeze({
    family: 'capitalReduction',
    dateGrammar: 'gregorian-slash',
    requiredFields: Object.freeze(['恢復買賣日期', '股票代號', '名稱', '詳細資料']),
  }),
  pvChgRslt: Object.freeze({
    family: 'parValueChange',
    dateGrammar: 'gregorian-slash',
    requiredFields: Object.freeze(['恢復買賣日期', '證券代號', '證券名稱', '詳細資料']),
  }),
})

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/u

/** `2024-12-26` → `113/12/26` (ROC) or `2024/12/26` (Gregorian slash) */
export function serializeTpexDate(iso, grammar) {
  if (!ISO_RE.test(String(iso))) throw new Error(`[tpex-corporate-actions] not an ISO date: ${JSON.stringify(iso)}`)
  const [y, m, d] = String(iso).split('-')
  if (grammar === 'roc-slash') {
    const rocYear = isoToRocYear(String(iso))
    if (rocYear == null) throw new Error(`[tpex-corporate-actions] not an ISO date: ${JSON.stringify(iso)}`)
    return `${rocYear}/${m}/${d}`
  }
  if (grammar === 'gregorian-slash') return `${y}/${m}/${d}`
  throw new Error(`[tpex-corporate-actions] unknown date grammar ${JSON.stringify(grammar)}`)
}

/** compact `YYYYMMDD` for the echoed `date` comparison */
export function compactDate(iso) {
  if (!ISO_RE.test(String(iso))) throw new Error(`[tpex-corporate-actions] not an ISO date: ${JSON.stringify(iso)}`)
  return String(iso).replace(/-/gu, '')
}

/** `113/12/26` → `2024-12-26`; `1130205` → `2024-02-05`; `115/08/14` → `2026-08-14`; else null */
export function parseTpexDate(value) {
  const text = String(value ?? '').trim()
  let match = /^(\d{2,3})\/(\d{2})\/(\d{2})$/u.exec(text)
  if (match) return rocYmdToIso(Number(match[1]), match[2], match[3])
  match = /^(\d{3})(\d{2})(\d{2})$/u.exec(text)
  if (match) return rocYmdToIso(Number(match[1]), match[2], match[3])
  match = /^(\d{4})\/(\d{2})\/(\d{2})$/u.exec(text)
  if (match) return `${match[1]}-${match[2]}-${match[3]}`
  return null
}

export function buildTpexBulletinUrl(bulletin, { startDate, endDate }) {
  const spec = TPEX_BULLETINS[bulletin]
  if (!spec) throw new Error(`[tpex-corporate-actions] unknown bulletin ${JSON.stringify(bulletin)}`)
  if (!ISO_RE.test(String(startDate)) || !ISO_RE.test(String(endDate)) || startDate > endDate) {
    throw new Error(`[tpex-corporate-actions] invalid window ${JSON.stringify({ startDate, endDate })}`)
  }
  const params = new URLSearchParams({
    startDate: serializeTpexDate(startDate, spec.dateGrammar),
    endDate: serializeTpexDate(endDate, spec.dateGrammar),
  })
  return `${TPEX_BULLETIN_BASE}/${bulletin}?${params.toString()}`
}

function cell(row, fields, name) {
  const index = fields.indexOf(name)
  return index >= 0 && Array.isArray(row) ? String(row[index] ?? '').trim() : ''
}

/**
 * Parse ONE bulletin response against the requested window (pure).
 * @returns {{ status: 'ok', bulletin: string, family: string, echo: { start: string, end: string }, fields: string[], rows: any[] } | { status: 'failed' | 'malformed' | 'range-mismatch', bulletin: string, family: string, why: string, echo?: { start: string, end: string } | null }}
 */
export function parseTpexBulletin(bulletin, payload, { startDate, endDate }) {
  const spec = TPEX_BULLETINS[bulletin]
  if (!spec) throw new Error(`[tpex-corporate-actions] unknown bulletin ${JSON.stringify(bulletin)}`)
  const base = { bulletin, family: spec.family }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { ...base, status: 'failed', why: 'response is not an object' }
  if (typeof payload.stat !== 'string' || payload.stat.toLowerCase() !== 'ok') return { ...base, status: 'failed', why: `stat ${JSON.stringify(payload.stat)}` }
  const echoText = typeof payload.date === 'string' ? payload.date : ''
  const echoMatch = /^(\d{8})~(\d{8})$/u.exec(echoText)
  const echo = echoMatch ? { start: echoMatch[1], end: echoMatch[2] } : null
  if (!echo) return { ...base, status: 'malformed', why: `date echo ${JSON.stringify(payload.date)} is not YYYYMMDD~YYYYMMDD`, echo: null }
  if (echo.start !== compactDate(startDate) || echo.end !== compactDate(endDate)) {
    return { ...base, status: 'range-mismatch', why: `echo ${echo.start}~${echo.end} ≠ requested ${compactDate(startDate)}~${compactDate(endDate)}`, echo }
  }
  const tables = Array.isArray(payload.tables) ? payload.tables : null
  if (!tables || tables.length !== 1) return { ...base, status: 'malformed', why: `tables must be exactly one, got ${tables ? tables.length : 'none'}`, echo }
  const table = tables[0]
  const fields = Array.isArray(table?.fields) && table.fields.every((field) => typeof field === 'string') ? table.fields.map((field) => field.trim()) : null
  if (!fields) return { ...base, status: 'malformed', why: 'fields are not scalar strings', echo }
  if (new Set(fields).size !== fields.length) return { ...base, status: 'malformed', why: 'duplicate fields', echo }
  const missing = spec.requiredFields.filter((field) => !fields.includes(field))
  if (missing.length) return { ...base, status: 'malformed', why: `missing fields ${missing.join(', ')}`, echo }
  if (!Array.isArray(table.data)) return { ...base, status: 'malformed', why: 'data is not an array', echo }
  if (Number.isInteger(table.totalCount) && table.totalCount !== table.data.length) {
    return { ...base, status: 'malformed', why: `totalCount ${table.totalCount} ≠ data length ${table.data.length}`, echo }
  }
  return { ...base, status: 'ok', echo, fields, rows: table.data }
}

/**
 * Label-strict parse of a TPEx detail `<table>` (`<th>label:</th><td>value</td>` pairs).
 * Values are returned as trimmed text with `&nbsp;`/`&nbsp` decoded; nothing positional.
 * @returns {Map<string, string>}
 */
export function parseTpexDetailTable(html) {
  const map = new Map()
  const text = String(html ?? '')
  const re = /<th>\s*([^<]*?)\s*<\/th>\s*<td>([\s\S]*?)<\/td>/gu
  let match
  while ((match = re.exec(text)) !== null) {
    const label = match[1].replace(/[:：]\s*$/u, '').trim()
    const value = match[2].replace(/&nbsp;?/gu, ' ').replace(/<[^>]+>/gu, '').replace(/\s+/gu, ' ').trim()
    if (map.has(label)) throw new Error(`[tpex-corporate-actions] detail label ${JSON.stringify(label)} appears twice`)
    map.set(label, value)
  }
  return map
}

/**
 * `'300.00000000 股'` → `'300.00000000'`; `'NA'` / `''` → null; anything else non-numeric → null.
 * Only a KNOWN trailing unit is peeled and only the ends are trimmed: whitespace INSIDE the
 * token (`'1 000'`) is not part of the §1 v20 raw grammar and stays there, so the token is null.
 */
function decimalText(value) {
  const text = String(value ?? '').replace(/^\s+|\s+$/gu, '').replace(/\s*(?:股|元\/股|元／股)$/u, '')
  return /^\+?[0-9][0-9,]*(\.[0-9]+)?$/u.test(text) ? text : null
}

/**
 * Raw quantity assertions from an `ok` parse. One assertion per row for the CODE asked
 * (or every row when `code` is omitted). Values are decimal strings straight from the
 * source; `effectiveDate` is the ex/resume date in ISO.
 * @param {ReturnType<typeof parseTpexBulletin>} parsed
 * @param {{ code?: string }} [filter]
 */
export function extractTpexQuantityAssertions(parsed, { code } = {}) {
  if (parsed.status !== 'ok') return []
  const { bulletin, fields, rows } = parsed
  const out = []
  for (const row of rows) {
    if (bulletin === 'exDailyQ') {
      const rowCode = cell(row, fields, '代號')
      if (code && rowCode !== code) continue
      const effectiveDate = parseTpexDate(cell(row, fields, '除權息日期'))
      const kind = cell(row, fields, '權/息')
      const perThousand = decimalText(cell(row, fields, '每仟股無償配股'))
      out.push({
        family: 'stockDividend',
        market: 'tpex',
        code: rowCode,
        effectiveDate,
        // 除權息 with no stock dividend is a cash-only row: the quantity assertion is 0
        stockDividendPerThousand: perThousand,
        kind,
        row: Object.freeze([...row]),
        detailHtml: null,
        detail: null,
      })
      continue
    }
    const codeField = bulletin === 'revivt' ? '股票代號' : '證券代號'
    const rowCode = cell(row, fields, codeField)
    if (code && rowCode !== code) continue
    const effectiveDate = parseTpexDate(cell(row, fields, '恢復買賣日期'))
    const detailHtml = cell(row, fields, '詳細資料')
    let detail
    try {
      detail = parseTpexDetailTable(detailHtml)
    } catch (error) {
      out.push({ family: TPEX_BULLETINS[bulletin].family, market: 'tpex', code: rowCode, effectiveDate, malformed: String(error?.message || error), row: Object.freeze([...row]), detailHtml, detail: null })
      continue
    }
    if (bulletin === 'revivt') {
      out.push({
        family: 'capitalReduction',
        market: 'tpex',
        code: rowCode,
        effectiveDate,
        newSharesPerThousand: decimalText(detail.get('每壹仟股換發新股票')),
        row: Object.freeze([...row]),
        detailHtml,
        detail: Object.freeze(Object.fromEntries(detail)),
      })
    } else {
      out.push({
        family: 'parValueChange',
        market: 'tpex',
        code: rowCode,
        effectiveDate,
        exchangeRatio: decimalText(detail.get('變更股票面額換股率')),
        oldPar: decimalText(detail.get('變更前股票面額')),
        newPar: decimalText(detail.get('變更後股票面額')),
        row: Object.freeze([...row]),
        detailHtml,
        detail: Object.freeze(Object.fromEntries(detail)),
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
 * The only I/O. Returns the parse result plus the raw response TEXT (for content-addressed
 * storage) — the text is what was hashed, the parse is derived from it.
 * @param {string} bulletin
 * @param {{ startDate: string, endDate: string, fetchImpl?: typeof fetch, timeoutMs?: number }} options
 */
export async function fetchTpexBulletin(bulletin, { startDate, endDate, fetchImpl = fetch, timeoutMs = 15000 }) {
  const spec = TPEX_BULLETINS[bulletin]
  if (!spec) throw new Error(`[tpex-corporate-actions] unknown bulletin ${JSON.stringify(bulletin)}`)
  let url
  try {
    url = buildTpexBulletinUrl(bulletin, { startDate, endDate })
  } catch (error) {
    return { status: 'failed', bulletin, family: spec.family, url: '', rawText: null, why: String(error?.message || error) }
  }
  try {
    const response = await fetchImpl(url, { headers: { Accept: 'application/json', 'User-Agent': 'portfolio-dashboard/1.0' }, signal: AbortSignal.timeout(timeoutMs) })
    const rawText = await response.text()
    if (!response.ok) return { status: 'failed', sourceUnavailable: true, failureKind: 'http', statusCode: response.status, bulletin, family: spec.family, url, rawText, why: `HTTP ${response.status}` }
    let payload
    try {
      payload = JSON.parse(rawText)
    } catch {
      return { status: 'failed', sourceUnavailable: true, failureKind: 'non_json', statusCode: response.status, bulletin, family: spec.family, url, rawText, why: 'response is not JSON' }
    }
    return { ...parseTpexBulletin(bulletin, payload, { startDate, endDate }), url, rawText }
  } catch (error) {
    return { status: 'failed', sourceUnavailable: true, failureKind: isTimeoutError(error) ? 'timeout' : 'network', statusCode: null, bulletin, family: spec.family, url, rawText: null, why: String(error?.message || error) }
  }
}
