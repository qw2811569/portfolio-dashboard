// @ts-check
/**
 * Preannouncement archive → exact ratio projection (PR-HPI-2b, decision §6 v19–v20).
 *
 * Reads the archived captures of the current-only tables and answers the quantity
 * certificate's `archiveRatioFor({ code, family, effectiveDate })` contract:
 *
 * - the ratio is the row of the LAST committed capture strictly before `effectiveDate`
 *   (order = index order: `(capturedDate, captureSeq)`; a same-`capturedAt` tie takes the
 *   larger `captureSeq`);
 * - a row that DISAPPEARS in a later capture (still before the effective date) is a
 *   cancellation → no ratio (the event is void unless the result table confirms it, in
 *   which case the certificate is `incomplete`);
 * - a ratio that CHANGES between captures → the last one wins and `revisedFrom` names the last
 *   capture that CHANGED the row's quantity or presence (decision v22; the halt date is
 *   scheduling metadata, never a change): A→A→B is revised from the first A; a row that comes
 *   BACK after a cancellation is revised from the cancelling capture; one that comes CLEAN after
 *   an ambiguous capture is revised from the muddling one.
 *
 * Every table has its own row grammar (below); a capture whose bytes do not parse as its
 * declared table contributes nothing (fail closed, reported by the caller's replay).
 * The quantity tokens are carried as RAW decimal strings: the §1 v20 grammar runs later.
 */
import { extractTwseEtfSplitAssertions, parseRocDate, parseTwseEtfSplitTable } from './adapters/twse-etf-split.js'
import { parseTpexDate } from './adapters/tpex-corporate-actions.js'
import { hasDuplicateFields } from '../../scripts/lib/official-corporate-actions.mjs'
import { PREANNOUNCEMENT_TABLES, listCommittedCaptures } from './corporate-action-preannouncements-store.js'
import { exactQuantityToken, numericQuantityIdentity } from './quantity-token-grammar.js'
import { hashRecord } from './jcs.js'

/**
 * exact required fields per table (live 2026-09-10 / 2026-09-11 captures). TWTC9U is NOT listed:
 * its authority is the ETF adapter's `TWSE_ETF_SPLIT_TABLES.TWTC9U.requiredFields` (one registry, no dead twin).
 */
export const PREANNOUNCEMENT_TABLE_FIELDS = Object.freeze({
  TWTB7U: Object.freeze(['停止買賣日期', '股票代號', '名稱', '恢復買賣日期', '變更股票面額換股率', '變更前面額', '變更後面額']),
  pvChgAnn: Object.freeze(['證券代號', '證券名稱', '停止買賣日期', '變更股票面額換股率', '變更前股票面額', '變更後股票面額', '恢復買賣日期']),
  decap: Object.freeze(['代號', '名稱', '停止買賣日期', '減資換股率', '恢復買賣日期']),
})

/**
 * A QUANTITY cell: the cell VALUE as the source sent it — the §1 grammar decides, nothing is cleaned
 * or coerced first. A JSON number is not a token (its decimal bytes were already lost in JSON.parse;
 * Codex R12 P1-A), so it is null → malformed, never `String(5)`.
 */
function quantityCell(row, fields, name) {
  const index = fields.indexOf(name)
  return index >= 0 && Array.isArray(row) ? exactQuantityToken(row[index]) : null
}

/** a non-quantity cell (codes, names, dates): trimmed for matching */
function cell(row, fields, name) {
  const index = fields.indexOf(name)
  return index >= 0 && Array.isArray(row) ? String(row[index] ?? '').trim() : ''
}

function tpexTable(payload) {
  const table = Array.isArray(payload?.tables) && payload.tables.length === 1 ? payload.tables[0] : null
  if (!table || String(payload?.stat ?? '').toLowerCase() !== 'ok') return null
  const fields = Array.isArray(table.fields) && table.fields.every((field) => typeof field === 'string') ? table.fields.map((field) => field.trim()) : null
  if (!fields || hasDuplicateFields(fields) || !Array.isArray(table.data)) return null
  if (Number.isInteger(table.totalCount) && table.totalCount !== table.data.length) return null
  if (!table.data.every((row) => Array.isArray(row) && row.length === fields.length)) return null
  return { fields, rows: table.data }
}

function twseTable(payload) {
  if (!payload || String(payload.stat ?? '').toUpperCase() !== 'OK') return null
  const fields = Array.isArray(payload.fields) && payload.fields.every((field) => typeof field === 'string') ? payload.fields.map((field) => field.trim()) : null
  if (!fields || hasDuplicateFields(fields) || !Array.isArray(payload.data)) return null
  if (!payload.data.every((row) => Array.isArray(row) && row.length === fields.length)) return null
  return { fields, rows: payload.data }
}

function hasFields(fields, table) {
  return PREANNOUNCEMENT_TABLE_FIELDS[table].every((name) => fields.includes(name))
}

/**
 * Parse ONE capture's bytes into preannouncement rows `{ code, family, effectiveDate, …raw
 * quantity tokens, row }`; `null` when the bytes are not that table (schema / stat / shape).
 * @param {'TWTC9U' | 'TWTB7U' | 'pvChgAnn' | 'decap'} table
 * @param {string} body
 * @returns {Array<any> | null}
 */
export function parsePreannouncementCapture(table, body) {
  let payload
  try {
    payload = JSON.parse(String(body ?? ''))
  } catch {
    return null
  }
  if (table === 'TWTC9U') {
    const parsed = parseTwseEtfSplitTable('TWTC9U', payload, {})
    if (parsed.status !== 'ok') return null
    return extractTwseEtfSplitAssertions(parsed, {}).map((assertion) => ({
      code: assertion.code,
      family: assertion.family,
      effectiveDate: assertion.effectiveDate,
      haltDate: assertion.haltDate,
      ratio: assertion.ratio,
      row: assertion.row,
    }))
  }
  if (table === 'TWTB7U') {
    const parsed = twseTable(payload)
    if (!parsed || !hasFields(parsed.fields, table)) return null
    return parsed.rows.map((row) => ({
      code: cell(row, parsed.fields, '股票代號'),
      family: 'parValueChange',
      effectiveDate: parseRocDate(cell(row, parsed.fields, '恢復買賣日期')),
      haltDate: parseRocDate(cell(row, parsed.fields, '停止買賣日期')),
      exchangeRatio: quantityCell(row, parsed.fields, '變更股票面額換股率'),
      oldPar: quantityCell(row, parsed.fields, '變更前面額'),
      newPar: quantityCell(row, parsed.fields, '變更後面額'),
      row: Object.freeze([...row]),
    }))
  }
  const parsed = tpexTable(payload)
  if (!parsed || !hasFields(parsed.fields, table)) return null
  if (table === 'pvChgAnn') {
    return parsed.rows.map((row) => ({
      code: cell(row, parsed.fields, '證券代號'),
      family: 'parValueChange',
      effectiveDate: parseTpexDate(cell(row, parsed.fields, '恢復買賣日期')),
      haltDate: parseTpexDate(cell(row, parsed.fields, '停止買賣日期')),
      exchangeRatio: quantityCell(row, parsed.fields, '變更股票面額換股率'),
      oldPar: quantityCell(row, parsed.fields, '變更前股票面額'),
      newPar: quantityCell(row, parsed.fields, '變更後股票面額'),
      row: Object.freeze([...row]),
    }))
  }
  if (table === 'decap') {
    return parsed.rows.map((row) => ({
      code: cell(row, parsed.fields, '代號'),
      family: 'capitalReduction',
      effectiveDate: parseTpexDate(cell(row, parsed.fields, '恢復買賣日期')),
      haltDate: parseTpexDate(cell(row, parsed.fields, '停止買賣日期')),
      // 減資換股率 = new shares per old share; the §1 factor grammar wants 每壹仟股換發新股票 = ratio × 1000,
      // carried here as the RAW ratio token — the caller shifts the decimal point exactly, never floats
      capitalReductionRatio: quantityCell(row, parsed.fields, '減資換股率'),
      row: Object.freeze([...row]),
    }))
  }
  return null
}

/** exact decimal shift ×1000 on a raw §1 token (`'0.61648854'` → `'616.48854'`, `'1'` → `'1000'`, `'+1,000.5'` → `'1000500'`); null when not a token */
export function timesThousand(token) {
  const text = exactQuantityToken(token)
  if (!text) return null
  const [whole, fraction = ''] = text.replace(/^\+/u, '').replace(/,/gu, '').split('.')
  const digits = `${whole}${fraction.padEnd(3, '0')}`
  const shifted = digits.slice(0, whole.length + 3)
  const rest = fraction.length > 3 ? fraction.slice(3) : ''
  const integer = shifted.replace(/^0+(?=\d)/u, '')
  return rest ? `${integer}.${rest}` : integer
}

/** which archived tables can carry a `(market, family)` */
export function tablesFor(market, family) {
  const tables = PREANNOUNCEMENT_TABLES[market] ?? []
  const byFamily = {
    twse: { split: ['TWTC9U'], reverseSplit: ['TWTC9U'], parValueChange: ['TWTB7U'] },
    tpex: { parValueChange: ['pvChgAnn'], capitalReduction: ['decap'] },
  }
  return (byFamily[market]?.[family] ?? []).filter((table) => tables.includes(table))
}

/**
 * Project the archive onto one `(code, family, effectiveDate)`: walk the committed captures
 * of every relevant table, in `(capturedDate, captureSeq)` order, over the days
 * `[haltLookbackStart, effectiveDate)`, and keep the row's state after the LAST capture
 * before the effective date.
 * @param {{ market: 'twse' | 'tpex', code: string, family: string, effectiveDate: string, capturedDates: string[] }} query
 *   `capturedDates` = the archive days to consult (the caller owns the calendar; typically every day from the halt date to the day before the effective date)
 * @param {{ listCommittedCapturesImpl?: typeof listCommittedCaptures, storeOptions?: any }} [deps]
 * @returns {Promise<{ status: 'found', archived: any } | { status: 'cancelled', lastSeen: any, cancelledBy: string } | { status: 'ambiguous', ambiguousIn: string, candidates: any[], lastSeen: any } | { status: 'absent' }>}
 */
export async function projectPreannouncement(query, deps = {}) {
  const { market, code, family, effectiveDate, capturedDates } = query
  const listImpl = deps.listCommittedCapturesImpl ?? listCommittedCaptures
  const tables = tablesFor(market, family)
  if (tables.length === 0) return { status: 'absent' }
  const days = [...new Set((Array.isArray(capturedDates) ? capturedDates : []).filter((day) => day < effectiveDate))].sort()
  // The row's state machine (Codex R8 ruling, decision v22): presence ∈ {absent, present, ambiguous,
  // cancelled}; `lastChangeKey` is the objectKey of the LAST capture that changed the row's quantity
  // or presence — that is what `revisedFrom` points at (never merely the latest snapshot).
  /** @type {{ presence: 'absent' | 'present' | 'ambiguous' | 'cancelled', archived: any, lastSeen: any, lastChangeKey: string | null, ambiguousIn: string | null, candidates: any[] | null, cancelledBy: string | null }} */
  let state = { presence: 'absent', archived: null, lastSeen: null, lastChangeKey: null, ambiguousIn: null, candidates: null, cancelledBy: null }
  for (const capturedDate of days) {
    for (const table of tables) {
      const captures = await listImpl({ market, table, capturedDate }, deps.storeOptions ?? {})
      // index order IS the order (the CAS commit order); `capturedAt` is metadata and never re-sorts it
      const ordered = [...captures].sort((a, b) => (a.entry.captureSeq < b.entry.captureSeq ? -1 : 1))
      for (const { entry, body } of ordered) {
        const rows = parsePreannouncementCapture(table, body)
        if (!rows) continue // not that table: contributes nothing
        const matches = rows.filter((candidate) => candidate.code === code && candidate.family === family && candidate.effectiveDate === effectiveDate)
        if (matches.length === 0) {
          // a valid capture with no row: the row is GONE — a presence change from present or ambiguous
          // (a duplicate still proves presence); already absent / cancelled: no change
          if (state.presence === 'present' || state.presence === 'ambiguous') {
            state = { presence: 'cancelled', archived: null, lastSeen: state.presence === 'present' ? state.archived : state.lastSeen, lastChangeKey: entry.objectKey, ambiguousIn: null, candidates: null, cancelledBy: entry.objectKey }
          }
          continue
        }
        if (matches.length > 1) {
          // decision §2.4: several rows for one (code, family, effectiveDate) without a stable discriminator is
          // AMBIGUOUS — never "the first row" (response order is not an economic fact; Codex R6). Candidates
          // are listed in a canonical order (by their JCS hash), and the same candidate set again is not a
          // new state change (Codex R8).
          const candidates = canonicalCandidates(matches)
          if (state.presence === 'ambiguous' && sameCandidates(state.candidates, candidates)) continue
          state = { presence: 'ambiguous', archived: null, lastSeen: state.presence === 'present' ? state.archived : state.lastSeen, lastChangeKey: entry.objectKey, ambiguousIn: entry.objectKey, candidates, cancelledBy: null }
          continue
        }
        const { row: raw, ...quantity } = matches[0]
        const unchanged = state.presence === 'present' && !quantityChanged(state.archived, quantity)
        const archived = {
          ...quantity,
          market,
          table,
          objectKey: entry.objectKey,
          capturedAt: entry.capturedAt,
          captureSeq: entry.captureSeq,
          capturedDate,
          // revised from the last capture that CHANGED quantity or presence: the previous change (A→A→B points
          // at the first A), the cancelling capture (came back), the muddling capture (came clean)
          revisedFrom: unchanged ? state.archived.revisedFrom : state.lastChangeKey,
        }
        state = { presence: 'present', archived, lastSeen: null, lastChangeKey: unchanged ? state.lastChangeKey : entry.objectKey, ambiguousIn: null, candidates: null, cancelledBy: null }
      }
    }
  }
  if (state.presence === 'present') return { status: 'found', archived: state.archived }
  if (state.presence === 'ambiguous') return { status: 'ambiguous', ambiguousIn: state.ambiguousIn, candidates: state.candidates, lastSeen: state.lastSeen }
  if (state.presence === 'cancelled') return { status: 'cancelled', lastSeen: state.lastSeen, cancelledBy: state.cancelledBy }
  return { status: 'absent' }
}

/**
 * The identity of a candidate for state purposes: its QUANTITY fields only (decision v22 — the
 * halt date is metadata, so a duplicate set that only moved its halt date is the SAME ambiguous
 * state; Codex R10 P1-A). The returned candidates carry the full quantity payload; only ordering
 * and comparison use the projection.
 */
function candidateIdentity(candidate) {
  return hashRecord(Object.fromEntries(QUANTITY_FIELDS.map((field) => [field, quantityIdentityOf(candidate?.[field])])))
}
/** the numeric identity of a quantity field (`5` ≡ `5.0`); a non-token (null / malformed) stays null */
function quantityIdentityOf(value) {
  return value == null ? null : numericQuantityIdentity(value)
}
/**
 * The quantity part of duplicate rows in a canonical order, independent of response order: by
 * numeric identity first, then — for two presentations of the SAME quantity (`5`, `5.0`) — by the
 * JCS hash of the full raw payload (Codex R14 P2-A: a stable sort would otherwise keep response order).
 */
function canonicalCandidates(matches) {
  return matches
    .map(({ row: raw, ...quantity }) => ({ quantity, key: `${candidateIdentity(quantity)}:${hashRecord(quantity)}` }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((entry) => entry.quantity)
}
function sameCandidates(previous, next) {
  if (!Array.isArray(previous) || previous.length !== next.length) return false
  return previous.every((candidate, index) => candidateIdentity(candidate) === candidateIdentity(next[index]))
}

// decision v22: a revision is a change of the row's QUANTITY (or presence); the halt date is
// scheduling metadata, not a quantity (Codex R6 P2)
const QUANTITY_FIELDS = ['ratio', 'exchangeRatio', 'oldPar', 'newPar', 'capitalReductionRatio']
// a change of the NUMERIC quantity (`5` → `5.0` is a formatting change, not a revision — Codex R12 P2-A)
function quantityChanged(previous, next) {
  return QUANTITY_FIELDS.some((field) => quantityIdentityOf(previous?.[field]) !== quantityIdentityOf(next?.[field]))
}

/**
 * The `archiveRatioFor` the quantity certificate takes: `null` when the archive has nothing
 * (absent / cancelled), else the tuple the certificate validates (`code`, `family`,
 * `effectiveDate`, content-addressed `objectKey`) plus the family's raw quantity tokens.
 * @param {{ market: 'twse' | 'tpex', capturedDatesFor: (query: { code: string, family: string, effectiveDate: string }) => string[] }} config
 * @param {{ listCommittedCapturesImpl?: typeof listCommittedCaptures, storeOptions?: any }} [deps]
 */
export function createArchiveRatioResolver(config, deps = {}) {
  return async ({ code, family, effectiveDate }) => {
    const projected = await projectPreannouncement({ market: config.market, code, family, effectiveDate, capturedDates: config.capturedDatesFor({ code, family, effectiveDate }) }, deps)
    if (projected.status !== 'found') return null
    const { archived } = projected
    const base = { code, family, effectiveDate, objectKey: archived.objectKey, revisedFrom: archived.revisedFrom ?? null }
    if (family === 'split' || family === 'reverseSplit') return { ...base, ratio: archived.ratio }
    if (family === 'parValueChange') return { ...base, oldPar: archived.oldPar, newPar: archived.newPar, exchangeRatio: archived.exchangeRatio }
    if (family === 'capitalReduction') return { ...base, newSharesPerThousand: timesThousand(archived.capitalReductionRatio) }
    return null
  }
}
