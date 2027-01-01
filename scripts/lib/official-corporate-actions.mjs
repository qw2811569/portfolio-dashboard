// @ts-check
// PR-3b-1 — Official TWSE/TPEx corporate-action ledger (Method B2 events).
//
// INDEPENDENT of the B1 vendor normalizer (`total-return-calc.mjs`
// `normalizeCorporateActions` / `REQUIRED_EVENT_SOURCES`): B1 reconstructs the
// factor chain from FinMind datasets (same vendor as Method A). B2 rebuilds it
// from the OFFICIAL TWSE/TPEx result tables — a truly independent transport and
// transform. This module is the PURE normalizer + per-code coverage certificate;
// the network adapters live in `podcast-official-events.mjs`.
//
// SCOPE (PR-3b-1): parse official RWD *result* rows → economic events + coverage
// certificate + ROC/Chinese-date parsing + real-endpoint fixture teeth. It does
// NOT touch reconcile and emits NO confidence label — that is PR-3b-2/3.
//
// Trust-boundary posture (Codex-max hostile review, 2026-07-22): every path that
// cannot PROVE an event fails CLOSED (coverage incomplete), never open. Guards:
// strict price grammar (no %/exp/hex/sign/bad-grouping), non-overlapping date
// grammars (reject ROC year 0, no 1911 discontinuity), required both-dates +
// start≤asOf window with inclusive row filtering, code-identity format gate,
// market binding (only TWSE has an adapter — TPEx forced unsupported), per-code
// malformed attribution (target / other-code / unattributable), family-scoped
// economic-identity dedup with same-day conflict detection, and finite `>0`
// factor validation. Real-data reality (live probe): TWSE has clean HISTORICAL
// result tables with DIRECT before→reference columns for 除權息 TWT49U /
// 減資 TWTAUU / 面額 TWTB8U; ETF-unit-split and TPEx history have no clean JSON
// result endpoint and are honest coverage GAPS.

import { round2, isValidCalendarDate } from './total-return-calc.mjs'
import { normalizeStockCode } from '../../src/lib/dataAdapters/twseOfficialUtils.js'
import { rocYmdToIso } from '../../src/lib/rocDate.js'

/**
 * The official action families B2 tries to cover. `etfSplit` is registered but
 * has no serviceable official endpoint — kept so the certificate can report it
 * as an explicit gap rather than silently omitting the axis.
 */
export const OFFICIAL_ACTION_FAMILIES = Object.freeze([
  'dividendRights',
  'capitalReduction',
  'parValueChange',
  // ETF unit split AND reverse-split (併股) are SEPARATE axes per the decision
  // contract. Neither has a clean official JSON endpoint, so both are always
  // 'unsupported' and the certificate reports each gap honestly rather than
  // pretending one umbrella covers both (Codex R6-5).
  'etfSplit',
  'etfReverseSplit',
])

/**
 * Recursively freeze an object graph. `Object.freeze` is SHALLOW, so a manifest
 * like FAMILY_COLUMNS / OFFICIAL_EVENT_ENDPOINTS whose entries and inner arrays are
 * left mutable can have a required-column list emptied (schema-check bypass) or —
 * for the endpoint manifest — its URL repointed (SSRF) at runtime (Codex R5). Deep-
 * freeze the whole graph so the security contract cannot be edited in place.
 * @template T
 * @param {T} obj
 * @returns {T}
 */
export function deepFreeze(obj) {
  if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
    for (const value of Object.values(obj)) deepFreeze(value)
    Object.freeze(obj)
  }
  return obj
}

/**
 * Per-family column contract on the TWSE RWD result tables. `before`/`reference`
 * are field-name lookups (NOT positional indices) so a column reorder degrades
 * the row to malformed instead of silently reading the wrong price. For 除權息 we
 * deliberately read 除權息參考價 (rights/dividend reference price), NOT 開盤競價基準
 * (opening auction base) — the two diverge on 現增 and the auction base drops the
 * subscription-right value.
 */
const FAMILY_COLUMNS = /** @type {Record<string, any>} */ (deepFreeze({
  dividendRights: { date: '資料日期', code: '股票代號', before: '除權息前收盤價', reference: '除權息參考價', kind: 'div', requireCols: [], forbidCols: [] },
  // 減資 and 面額 share the SAME before/reference columns, so a required-column
  // check alone cannot tell them apart — a 減資 table handed under the parValueChange
  // key would parse and mislabel a real reduction (Codex R4-1). Distinguish them by
  // a content discriminator: only 減資 tables carry 減資原因; 面額 tables never do.
  capitalReduction: { date: '恢復買賣日期', code: '股票代號', before: '停止買賣前收盤價格', reference: '恢復買賣參考價', kind: 'capitalReduction', requireCols: ['減資原因'], forbidCols: [] },
  parValueChange: { date: '恢復買賣日期', code: '股票代號', before: '停止買賣前收盤價格', reference: '恢復買賣參考價', kind: 'parValueChange', requireCols: [], forbidCols: ['減資原因'] },
  // etfSplit has no official result table; no column contract.
}))

/**
 * Instrument types this equity/ETF corporate-action ledger has a model for. A
 * catalog identity MUST attest one of these; warrants, bonds, indices, and unknown
 * instruments (whose expiry/strike/settlement risks this ledger does NOT model)
 * are unsupported so a warrant like `702157` cannot be certified as "an equity with
 * no corporate actions" from three empty tables (Codex R4-2).
 */
export const SUPPORTED_SECURITY_TYPES = Object.freeze(['equity', 'etf'])

/**
 * Historical availability floor per family (podcast windows all post-date these).
 * dividendRights floor is 2003-05-05 — live-confirmed: TWT49U rejects startDate
 * 20030101 ("小於92年5月5日") and only serves from 20030505 (Codex R2/O2).
 */
export const OFFICIAL_AVAILABLE_FROM = /** @type {Record<string, any>} */ (Object.freeze({
  dividendRights: '2003-05-05',
  capitalReduction: '2011-01-01',
  parValueChange: '2019-01-01',
  etfSplit: null,
  etfReverseSplit: null,
}))

/** Only TWSE has a serviceable historical result adapter in PR-3b-1. */
export const SUPPORTED_OFFICIAL_MARKETS = Object.freeze(['twse'])

/**
 * A structurally valid TWSE/TPEx security code used to gate the QUERY target:
 * 4–6 digits with an optional trailing class letter and optional series digit —
 * covers ordinary (`2330`), leveraged/inverse ETFs (`00632R`), and preferred
 * shares (`2887Z1`). Rejects letter-bearing look-alikes with too few leading
 * digits (e.g. `233O` — only 3 digits before the letter O) that would otherwise
 * slip past `normalizeStockCode` and certify a phantom identity. NOTE: this gates
 * the requested code; ROW attribution uses the looser "non-blank ≠ target"
 * rule (below) so TWSE's full code zoo — TDRs, warrants, odd suffixes — is never
 * mistaken for an unattributable row.
 * @param {string} code
 */
export function isValidSecurityCode(code) {
  // A composite (array/object) code that normalizeStockCode → String() would flatten
  // to a valid code (`String(['1101']) === '1101'`) is transport drift — reject any
  // non-scalar input BEFORE coercion (Codex R11-1).
  if (typeof code !== 'string' && typeof code !== 'number') return false
  // A 4–5 digit base MAY carry a bound class-letter (+optional series digit) —
  // preferred shares `2887Z1`, leveraged/inverse ETFs `00632R`; a 6-digit code
  // (TDRs `910708`, newer ETFs `006208`) is plain digits with NO suffix. This
  // rejects the look-alikes `233O` (3 digits), `1234567`/`123456A7` (over-long),
  // and `A2330` while accepting every real TWSE shape (Codex R2-2).
  return /^(\d{4,5}(?:[A-Z]\d?)?|\d{6})$/.test(normalizeStockCode(code))
}

/** The ETF-only unit-change axes (split + reverse-split). */
const ETF_ONLY_FAMILIES = Object.freeze(['etfSplit', 'etfReverseSplit'])

/**
 * ETF / beneficiary-certificate codes (Taiwan ETFs begin with `00`).
 * @param {string} code
 */
export function isEtfCode(code) {
  return /^00/.test(normalizeStockCode(code))
}

/**
 * Which families can materially affect a code, given whether it is (or is attested
 * as) an ETF. The unit-change axes are ETF-only; the other three apply to any
 * listed equity. `treatAsEtf` lets the caller fold in an identity's etf
 * security_type so the applicability axes and the identity type cannot diverge
 * (Codex R6-2) — an etf-typed identity requires the ETF axes even on a non-`00`
 * code (which is itself a divergence the identity gate rejects).
 * @param {string} code
 * @param {boolean} [treatAsEtf]
 * @returns {string[]}
 */
export function applicableFamilies(code, treatAsEtf = false) {
  const etf = isEtfCode(code) || treatAsEtf === true
  return OFFICIAL_ACTION_FAMILIES.filter((f) => (ETF_ONLY_FAMILIES.includes(f) ? etf : true))
}

/**
 * Parse a price string off an official RWD table with a PRICE-SPECIFIC grammar.
 * Official tables render prices ≥ 1000 with thousands separators (`"1,045.00"`,
 * 台積電). A comma-blind or Number()-blind parser would (a) reject every
 * high-priced stock as malformed, or (b) accept non-price grammars — `"1,2,3"`,
 * `"100%"`, `"0x10"`, `"1e3"`, `"5e-324"` (→ Infinity factor) — and emit a wrong
 * event. Accept ONLY: a finite number, or a decimal string with either no
 * separators or valid three-digit comma groups; reject signs, parentheses,
 * percent, exponent, hex, and malformed grouping. Returns null for
 * blank/`--`/`-`/`N/A`. Callers still gate `> 0`.
 * @param {unknown} value
 * @returns {number|null}
 */
export function parseOfficialPrice(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  // Trim ONLY leading/trailing whitespace (ASCII + full-width). INTERNAL whitespace
  // must survive so the grammar rejects it — stripping all whitespace would coerce
  // `'1 0'` / `'1\t0'` into `10` (Codex R2-6).
  const t = value.replace(/^[\s　]+|[\s　]+$/g, '')
  if (!t || t === '--' || t === '-' || /^N\/?A$/i.test(t)) return null
  // Either proper comma grouping (1–3 lead digits then groups of exactly 3) OR
  // plain digits; optional single decimal fraction. Nothing else (no internal
  // whitespace, sign, %, exponent, hex, or malformed grouping).
  if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/.test(t)) return null
  const n = Number(t.replace(/,/g, ''))
  return Number.isFinite(n) ? n : null
}

/** @param {string} yy @param {string} mm @param {string} dd */
function rocToIso(yy, mm, dd) {
  const y = Number(yy)
  if (!Number.isFinite(y) || y < 1) return null // ROC year 0 does not exist
  const iso = rocYmdToIso(y, Number(mm), Number(dd))
  return isValidCalendarDate(iso) ? iso : null
}

/** @param {string} yy @param {string} mm @param {string} dd */
function gregToIso(yy, mm, dd) {
  const iso = `${yy}-${String(Number(mm)).padStart(2, '0')}-${String(Number(dd)).padStart(2, '0')}`
  return isValidCalendarDate(iso) ? iso : null
}

/**
 * Parse a TWSE/TPEx RWD result date with EXPLICIT, NON-OVERLAPPING grammars so no
 * shape is silently reinterpreted as the wrong year:
 *   ISO           `2024-07-01`
 *   ROC Chinese   `113年07月01日`      (1–3 digit ROC year, reject 0)
 *   slash         `113/07/29` = ROC ; `2024/07/01` = Gregorian (exactly 4 digits)
 *   compact       `1130729` = ROC(7) ; `20240701` = Gregorian(8)
 * A Western Chinese year (`2024年…`) is intentionally rejected — the source
 * contract specifies ROC Chinese years, so a 4-digit-year Chinese string is drift
 * and fails closed. Returns YYYY-MM-DD or null.
 * @param {string} raw
 * @returns {string|null}
 */
export function parseRwdDate(raw) {
  // A composite (array/object) value that String() would flatten to a plausible
  // date (`String(['2024-06-30']) === '2024-06-30'`) is transport drift — reject
  // any non-scalar input rather than parse the flattened value (Codex R10).
  if (raw != null && typeof raw !== 'string' && typeof raw !== 'number') return null
  // Trim edges only; an internal space (e.g. `'113 07 01'`) is drift → no grammar
  // match → null (fail closed), never silently repaired.
  const text = String(raw ?? '').replace(/^[\s　]+|[\s　]+$/g, '')
  if (!text) return null
  let m = text.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (m) return gregToIso(m[1], m[2], m[3])
  m = text.match(/^(\d{1,3})年(\d{1,2})月(\d{1,2})日?$/)
  if (m) return rocToIso(m[1], m[2], m[3])
  m = text.match(/^(\d{1,4})\/(\d{1,2})\/(\d{1,2})$/)
  if (m) return m[1].length === 4 ? gregToIso(m[1], m[2], m[3]) : rocToIso(m[1], m[2], m[3])
  m = text.match(/^(\d{3})(\d{2})(\d{2})$/) // 7-digit compact ROC
  if (m) return rocToIso(m[1], m[2], m[3])
  m = text.match(/^(\d{4})(\d{2})(\d{2})$/) // 8-digit compact Gregorian
  if (m) return gregToIso(m[1], m[2], m[3])
  return null
}

/** True if the field header carries a duplicate column name (ambiguous mapping). */
export function hasDuplicateFields(/** @type {any[]} */ fields = []) {
  const norm = fields.map((f) => String(f ?? '').trim())
  return new Set(norm).size !== norm.length
}

/**
 * Turn an RWD `{fields, data}` table (positional rows keyed by a header array)
 * into field-name→value objects. A row whose length does not match the header is
 * schema drift and is flagged with a `__malformed` sentinel that also carries the
 * best-effort raw code candidate so the normalizer can attribute it. Duplicate
 * header names make positional mapping ambiguous and yield no usable rows (the
 * caller rejects the table upstream via `hasDuplicateFields`).
 * @param {{fields?: any[], data?: any[]}} table
 * @returns {Array<Record<string, any>>}
 */
export function indexRwdTable(table) {
  // A header cell must be a SCALAR string — a composite header (array/object) that
  // `String(...)` would silently flatten (`String(['股票代號']) === '股票代號'`) is
  // transport drift, not a real column; reject the whole table (Codex R9-1).
  const rawFields = Array.isArray(table?.fields) ? table.fields : []
  if (!rawFields.every((f) => f == null || isScalarCell(f))) return []
  const fields = rawFields.map((f) => String(f ?? '').trim())
  const data = Array.isArray(table?.data) ? table.data : []
  if (!fields.length) return []
  const codeIdx = fields.indexOf('股票代號')
  /** @type {Array<Record<string, any>>} */
  const out = []
  for (const row of data) {
    // A composite CELL (array/object) that String() would flatten to a plausible
    // scalar (`String(['34.20']) === '34.20'`) is schema drift on a real cell —
    // treat the row as malformed rather than parse the flattened value (Codex R9-1).
    if (!Array.isArray(row) || row.length !== fields.length || !row.every((c) => c == null || isScalarCell(c))) {
      // Length/shape mismatch → cannot trust positional mapping. Best-effort code
      // candidate: read the conventional code index IF the row is long enough and
      // that cell is scalar, else null (unattributable).
      const codeCandidate =
        Array.isArray(row) && codeIdx >= 0 && codeIdx < row.length && isScalarCell(row[codeIdx])
          ? String(row[codeIdx] ?? '')
          : null
      out.push({ __malformed: true, __codeCandidate: codeCandidate })
      continue
    }
    /** @type {Record<string, any>} */
    const obj = {}
    for (let i = 0; i < fields.length; i += 1) obj[fields[i]] = String(row[i] ?? '')
    out.push(obj)
  }
  return out
}

/** A legitimate RWD scalar cell: string / number / boolean (never an array/object). */
function isScalarCell(/** @type {any} */ value) {
  const t = typeof value
  return t === 'string' || t === 'number' || t === 'boolean'
}

/**
 * @typedef {Object} OfficialEvent
 * @property {string} code
 * @property {string} date        effective (ex / resumption) date, YYYY-MM-DD
 * @property {string} kind        div | capitalReduction | parValueChange
 * @property {string} family      dividendRights | capitalReduction | parValueChange
 * @property {number} before      pre-event reference close (>0)
 * @property {number} reference   post-event reference price (>0)
 * @property {number} factor      reference / before (finite, >0)
 * @property {string} market      provenance market (e.g. 'twse')
 */

/**
 * Normalize official RWD result rows for ONE code into economic events plus a
 * per-code coverage certificate. PURE — the caller injects already-fetched,
 * already-range-verified tables and each family's fetch `status`. Emits NO
 * confidence label.
 *
 * `complete` requires a valid code identity + supported market + valid window AND
 * every applicable family 'ok' with its OWN attested served range exactly matching
 * this window (range binding is PER-FAMILY and bound to that family's table, so a
 * table fetched for one window can never be paired with another window's
 * attestation) AND free of malformed rows AND no same-day conflicts AND a bound
 * identity attestation. Events do NOT self-prove identity (one row proves that day
 * existed, not that the code was listed — un-transferred/un-renamed — across the
 * whole window); certification requires an external catalog attestation bound to
 * the normalized code + market + full window (Codex R3-2). Anything unproven →
 * incomplete (fail closed). No catalog wired here → PR-3b-2 supplies it; until
 * then results stay incomplete.
 *
 * @param {{
 *   code?: string,
 *   market?: string,
 *   window?: { startDate?: string, asOfDate?: string },
 *   sources?: Record<string, { family?: string, table?: {fields?:any[],data?:any[]}|null, status?: string, endpoint?: string|null, served?: { start?: string, end?: string } }>,
 *   identity?: { status?: string, code?: string|null, market?: string|null, security_type?: string|null, valid_from?: string|null, valid_through?: string|null, no_transition?: boolean } | null,
 * } | null} [args]
 * @returns {{ events: OfficialEvent[], certificate: any, coverage: 'complete'|'incomplete' }}
 */
export function normalizeOfficialCorporateActions(args = {}) {
  // Ingress hardening (Codex R4-5 + R6-4): a null/non-object top-level arg — or a
  // null/non-object window/sources within it — must fail CLOSED (incomplete), never
  // throw. A future JSON/cache consumer parsing the whole request to null cannot be
  // allowed to break the batch at parameter destructuring.
  const a = args && typeof args === 'object' ? args : {}
  const { code, market = 'twse', identity = null } = a
  const window = a.window
  const sources = a.sources
  const wantCode = normalizeStockCode(code)
  const win = window && typeof window === 'object' ? window : {}
  const src = sources && typeof sources === 'object' ? sources : {}
  const id = identity && typeof identity === 'object' ? identity : null
  // ── Identity + market + window gates (fail closed before any parsing) ──
  // Gate the ORIGINAL request code on scalar-ness too: `wantCode` is already the
  // String()-flattened form, so a composite `code:['1101']` would pass a check on
  // `wantCode` alone. isValidSecurityCode also rejects non-scalar now (Codex R11-1).
  const codeScalar = typeof code === 'string' || typeof code === 'number'
  const identityOk = codeScalar && isValidSecurityCode(wantCode)
  const marketOk = SUPPORTED_OFFICIAL_MARKETS.includes(market)
  // A scalar-sanitized market for the frozen events/certificate — never store (and
  // then freeze) a composite caller `market: ['twse']` (Codex R11-4 class). A
  // composite market is already incomplete via `marketOk` (includes uses ===).
  const marketSafe = typeof market === 'string' ? market : null
  const startDate = parseRwdDate(win.startDate || '')
  const asOfDate = parseRwdDate(win.asOfDate || '')
  const windowOk = Boolean(startDate && asOfDate && startDate <= asOfDate)
  // Fold an etf-typed identity into applicability so the coverage axes and the
  // identity type can't diverge silently (Codex R6-2). A real divergence
  // (code-is-ETF ≠ type-is-ETF) is rejected at the identity gate below.
  const treatAsEtf = id?.security_type === 'etf'
  const applies = new Set(applicableFamilies(wantCode, treatAsEtf))
  const compactStart = windowOk && startDate ? startDate.replace(/-/g, '') : null
  const compactEnd = windowOk && asOfDate ? asOfDate.replace(/-/g, '') : null

  /** @type {string[]} */
  const gateReasons = []
  if (!identityOk) gateReasons.push('identity:invalid-code')
  if (!marketOk) gateReasons.push(`market:unsupported:${market}`)
  if (!windowOk) gateReasons.push('window:invalid')

  /** @type {OfficialEvent[]} */
  const events = []
  /** @type {Record<string, any>} */
  const familyCerts = {}

  for (const family of OFFICIAL_ACTION_FAMILIES) {
    const applicable = applies.has(family)
    const cols = FAMILY_COLUMNS[family]
    // ONE bound source record per family: {table, status, endpoint, served}. The
    // table and its served range travel together, so a stale table can never be
    // paired with a fresh attestation (Codex R3-1).
    const record = src[family] && typeof src[family] === 'object' ? src[family] : {}
    // Family provenance binding (Codex R4-1): the adapter stamps each record with
    // the family it was fetched for. A record whose stamp ≠ its slot key was
    // swapped (e.g. a 減資 record dropped into the parValueChange slot) and must not
    // be trusted even though 減資/面額 share columns. A missing stamp is only allowed
    // for the caller-injected test/PR-3b-2 path; a MISMATCHED stamp always fails.
    const familyStampMismatch = record.family != null && record.family !== family
    // Market binding: on an unsupported market, no TWSE table can be trusted for
    // any family, regardless of a record-supplied status. Force unsupported.
    const status = marketOk && !familyStampMismatch ? record.status : familyStampMismatch ? 'family-mismatch' : 'unsupported'
    // Canonicalize served to strings at the boundary so a numeric echo compares
    // consistently with the compact string window (Codex R3-3). A composite served
    // value (`['20240630']`) that String() would flatten to a matching window is
    // transport drift → treat as absent so range binding fails (Codex R10).
    const scalarStr = (/** @type {any} */ v) => (typeof v === 'string' || typeof v === 'number' ? String(v) : null)
    const servedStart = scalarStr(record.served?.start)
    const servedEnd = scalarStr(record.served?.end)
    /** @type {any} */
    const cert = {
      // Sanitize endpoint to a string|null (Codex R11-4): a composite endpoint
      // object must not be stored — and then frozen — in the certificate, which
      // would freeze the caller's own object. Provenance only, never trusted.
      endpoint: typeof record.endpoint === 'string' ? record.endpoint : null,
      available_from: OFFICIAL_AVAILABLE_FROM[family] ?? null,
      applicable,
      status: 'unsupported',
      rows: 0,
      schema_ok: false,
      floor_ok: false,
      range_echo_ok: false,
      served_range: { start: servedStart, end: servedEnd },
      malformed_any: false,
    }

    // etfSplit (no column contract) is a structural gap: ALWAYS unsupported.
    if (!cols) {
      cert.status = 'unsupported'
      familyCerts[family] = cert
      continue
    }

    // Preserve the adapter's non-ok status verbatim (Codex #10): 'malformed'
    // (schema drift), 'range-mismatch' (echo mismatch), 'unsupported', else
    // 'failed'. Absent status is 'failed' (never optimistic). A failed fetch is
    // NOT "zero events".
    if (status !== 'ok') {
      cert.status =
        status === 'malformed' || status === 'range-mismatch' || status === 'unsupported' || status === 'family-mismatch'
          ? status
          : 'failed'
      familyCerts[family] = cert
      continue
    }

    // Per-family range binding (Codex R3-1/R3-3): THIS family's served range must
    // exactly equal the window being certified. A table fetched for another window
    // (even with a matching aggregate attestation) fails here.
    cert.range_echo_ok = Boolean(windowOk && servedStart === compactStart && servedEnd === compactEnd)
    if (!cert.range_echo_ok) {
      cert.status = 'range-mismatch'
      familyCerts[family] = cert
      continue
    }

    const table = record.table
    // Envelope invariant at the PURE boundary (Codex R2-4): a caller may hand a
    // status:'ok' with a table whose `data`/`fields` is not an array (e.g. a
    // `{error:'truncated'}` payload). The adapter guards this, but the normalizer
    // must NOT trust the two independent params to agree — a non-array envelope is
    // malformed here too, never coerced to "zero events".
    if (!table || !Array.isArray(table.fields) || !Array.isArray(table.data)) {
      cert.status = 'malformed'
      familyCerts[family] = cert
      continue
    }
    // Every header must be a SCALAR string at the PURE boundary too (Codex R9-1):
    // a composite header (`['資料日期']`) that String() would silently flatten to a
    // valid column name is transport drift — reject rather than schema-match on the
    // flattened value.
    if (!table.fields.every((f) => f == null || isScalarCell(f))) {
      cert.status = 'malformed'
      familyCerts[family] = cert
      continue
    }
    const headerFields = table.fields.map((f) => String(f ?? '').trim())
    const requiredPresent = [cols.date, cols.code, cols.before, cols.reference].every((f) =>
      headerFields.includes(f)
    )
    // Content discriminator (Codex R4-1): 減資/面額 share required columns, so a
    // wrong-family table is caught by requiring family-unique columns present and
    // forbidding the other family's signature column (減資原因).
    const discriminatorOk =
      (cols.requireCols || []).every((/** @type {string} */ f) => headerFields.includes(f)) &&
      (cols.forbidCols || []).every((/** @type {string} */ f) => !headerFields.includes(f))
    // Duplicate headers make positional mapping ambiguous (a required column could
    // resolve to the wrong cell) — reject as malformed (Codex #3).
    cert.schema_ok = requiredPresent && discriminatorOk && !hasDuplicateFields(headerFields)
    cert.floor_ok = !startDate || !cert.available_from || startDate >= cert.available_from

    if (!cert.schema_ok) {
      cert.status = 'malformed'
      familyCerts[family] = cert
      continue
    }

    const indexed = indexRwdTable(table)
    let malformedForCode = false
    let malformedAny = false
    for (const raw of indexed) {
      if (raw.__malformed) {
        // Length mismatch → positional mapping is UNTRUSTWORTHY, so the code
        // candidate read at a fixed index is itself unreliable (a shifted row can
        // move the target code out of the code column). Treat EVERY length-mismatch
        // row as unattributable and degrade — never skip a row we cannot map on the
        // strength of a possibly-misaligned cell (Codex R2-3 B). Rare in practice
        // (live: 0 such rows), so this costs nothing while staying fail-closed.
        malformedAny = true
        malformedForCode = true
        continue
      }
      const rowCode = normalizeStockCode(raw[cols.code])
      // Attribution (Codex R2-3): a full-length row with a VALID code ≠ target is
      // definitely another security (incl. real suffix codes like `2887Z1`) → skip,
      // no degrade, WITHOUT reading its date/price.
      if (rowCode !== '' && isValidSecurityCode(rowCode) && rowCode !== wantCode) continue
      // Otherwise this row is either the target OR unattributable (blank/invalid
      // code). Gate on the DATE FIRST (Codex R4-4) so an out-of-window row — target
      // or unattributable — never poisons coverage on the strength of its code or
      // price content. Invalid date → degrade (window membership unknowable).
      const date = parseRwdDate(raw[cols.date])
      if (!date) {
        malformedForCode = true
        malformedAny = true
        continue
      }
      if (date < /** @type {string} */ (startDate) || date > /** @type {string} */ (asOfDate)) continue
      // In-window and NOT a valid target code → unattributable (could be the target
      // event with a broken identity cell) → degrade rather than fail open (R2-3).
      if (rowCode !== wantCode) {
        malformedForCode = true
        malformedAny = true
        continue
      }
      // In-window target row: count it and parse prices.
      cert.rows += 1
      const before = parseOfficialPrice(raw[cols.before])
      const reference = parseOfficialPrice(raw[cols.reference])
      const factor = before != null && before > 0 && reference != null && reference > 0 ? reference / before : null
      // A code-matched, in-window row that fails to parse (bad/non-positive price,
      // non-finite factor) is schema drift on a REAL event — degrade, never drop
      // silently, and record it in malformed_any (Codex R3-5).
      if (factor == null || !Number.isFinite(factor) || factor <= 0) {
        malformedForCode = true
        malformedAny = true
        continue
      }
      events.push({ code: wantCode, date, kind: cols.kind, family, before: /** @type {number} */ (before), reference: /** @type {number} */ (reference), factor, market })
    }
    cert.malformed_any = malformedAny

    if (malformedForCode) cert.status = 'malformed'
    else if (!cert.floor_ok) cert.status = 'window-uncovered'
    else cert.status = 'ok'
    familyCerts[family] = cert
  }

  // Economic-identity dedup keyed by FAMILY too (Codex #8): collapse ONLY EXACT
  // repeats of the SAME family/date/price. The key uses the EXACT before/reference
  // (no rounding) so two near-equal same-day revisions (`34.20000001` vs
  // `34.20000002`) are NOT silently merged before the collision detector runs —
  // rounding here let a real revision vanish into a single "complete" event
  // (Codex R11-2). before/reference are already validated finite (factor computed).
  const seen = new Set()
  /** @type {OfficialEvent[]} */
  const deduped = []
  for (const e of events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
    const k = `${e.code}|${e.date}|${e.family}|${e.before}|${e.reference}`
    if (seen.has(k)) continue
    seen.add(k)
    deduped.push(e)
  }

  // Same-day collision detection (Codex #8): more than one distinct event for the
  // same code+date — whether a cross-family pair or a same-family price revision —
  // cannot be safely sequenced or aliased here. Flag as a conflict and fail closed
  // rather than silently collapse (under-count) or multiply (over-count).
  /** @type {any[]} */
  const conflicts = []
  const byDay = new Map()
  for (const e of deduped) {
    const key = `${e.code}|${e.date}`
    if (!byDay.has(key)) byDay.set(key, [])
    byDay.get(key).push(e)
  }
  for (const [key, group] of byDay) {
    if (group.length > 1) {
      conflicts.push({
        code_date: key,
        events: group.map((/** @type {any} */ e) => ({ family: e.family, before: e.before, reference: e.reference })),
      })
    }
  }

  // Identity PROOF (Codex R3-2 + R4-2): events do NOT self-prove identity — one row
  // proves that day existed, not that the code was continuously listed
  // (un-transferred, un-renamed, un-merged) on `market` across the WHOLE window.
  // Certification requires a catalog attestation BOUND to the normalized code +
  // market + a SUPPORTED instrument type, whose validity dates are REAL Gregorian
  // dates (not merely sortable strings) that cover the requested window and assert
  // no transition. Absent that (no catalog wired in PR-3b-1) → incomplete; PR-3b-2
  // supplies the catalog. Rejects: missing identity, `{listed:true}` without code/
  // market (Qwen F1), another code's identity reused, wrong market, unsupported
  // instrument type (warrant/bond/index — Codex R4-2 B), non-calendar or
  // lexically-plausible-but-invalid dates like `9999-99-99` (R4-2 A), a validity
  // window that does not cover the request, or a transition within the window.
  // Type/code divergence (Codex R6-2): a supported-type identity whose etf-ness
  // disagrees with the code heuristic (etf type on a non-`00` code, or equity type
  // on a `00` code) is self-contradictory and rejected with its own reason.
  const typeCodeDivergence = Boolean(
    id && id.security_type != null && SUPPORTED_SECURITY_TYPES.includes(id.security_type) && isEtfCode(wantCode) !== (id.security_type === 'etf')
  )
  const identityProven = Boolean(
    windowOk &&
      id &&
      id.status === 'ok' &&
      // identity.code must be a SCALAR — a composite `['1101']` that
      // normalizeStockCode → String() would flatten to match wantCode is drift
      // (Codex R11-1).
      (typeof id.code === 'string' || typeof id.code === 'number') &&
      normalizeStockCode(id.code) === wantCode &&
      id.market === market &&
      // Exact string membership — NO String() coercion, so a composite
      // `security_type: ['etf']` cannot flatten past the type gate (Codex R10 class).
      id.security_type != null &&
      SUPPORTED_SECURITY_TYPES.includes(id.security_type) &&
      !typeCodeDivergence &&
      typeof id.valid_from === 'string' &&
      isValidCalendarDate(id.valid_from) &&
      id.valid_from <= /** @type {string} */ (startDate) &&
      typeof id.valid_through === 'string' &&
      isValidCalendarDate(id.valid_through) &&
      id.valid_through >= /** @type {string} */ (asOfDate) &&
      id.no_transition === true
  )

  // complete ⇔ all gates clear AND every applicable family 'ok' AND no same-day
  // conflicts AND a bound identity attestation.
  const unsupportedActions = OFFICIAL_ACTION_FAMILIES.filter(
    (f) => applies.has(f) && familyCerts[f].status !== 'ok'
  )
  const complete =
    gateReasons.length === 0 &&
    unsupportedActions.length === 0 &&
    conflicts.length === 0 &&
    identityProven

  const reasonCodes = [
    ...gateReasons,
    ...unsupportedActions.map((f) => `${f}:${familyCerts[f].status}`),
    ...(conflicts.length ? ['events:same-day-conflict'] : []),
    // Emit identity:unverified WHENEVER identity is unproven, even alongside other
    // gate reasons, so a TPEx+bad-identity case reports both failures (Qwen Q-R4-1).
    ...(!identityProven ? ['identity:unverified'] : []),
    ...(typeCodeDivergence ? ['identity:type-code-divergence'] : []),
  ]

  const certificate = {
    market: marketSafe,
    code: wantCode,
    identity_ok: identityOk,
    identity_proven: identityProven,
    market_ok: marketOk,
    window_ok: windowOk,
    requested_window: { start_date: startDate, as_of_date: asOfDate },
    action_sources: familyCerts,
    unsupported_actions: unsupportedActions,
    conflicts,
    event_count: deduped.length,
    complete,
    reason_codes: reasonCodes,
  }

  // Events are B2's best-effort economic actions (emitted even when coverage is
  // incomplete, for shadow telemetry); `coverage` gates whether reconcile may
  // trust them for verified-dual. An invalid window yields no trustworthy events.
  // DEEP-FREEZE the whole return graph (events, event objects, certificate,
  // action_sources, conflicts) so nothing downstream can, e.g., double an event's
  // reference or clear the events array before projection and still read
  // coverage='complete' — the same accidental-tamper threat model as R6-1/R6-3
  // (Codex R7-1). It does not defend against a deliberate clone+forge.
  return deepFreeze({
    events: windowOk ? deduped : [],
    certificate,
    coverage: complete ? 'complete' : 'incomplete',
  })
}

/** Map a single event to the shape the shared factor chain consumes. @param {any} e */
function toFactorEvent(e) {
  return {
    date: e.date,
    factor: e.reference / e.before,
    before: e.before,
    reference: e.reference,
    kind: e.kind,
    source: `official:${e.market}:${e.family}`,
    before_display: round2(e.before),
    reference_display: round2(e.reference),
  }
}

/**
 * Convert a normalization RESULT to B2 factor-chain input WITH its coverage bound
 * inseparably (Codex R4-3). The old bare `toFactorEvents(events)` let a caller feed
 * an INCOMPLETE result's best-effort events into `computeFactorChainReturn` while
 * its `coverage` defaulted to 'complete', silently bypassing every identity/range/
 * source/conflict gate. This takes the WHOLE `{events, coverage}` result and returns
 * `{ events, coverage }` so the caller cannot drop coverage; pass BOTH straight into
 * the factor chain. `best_effort` exposes the same events unlabelled for shadow
 * telemetry, but they carry no coverage and must not be treated as certified input.
 * @param {{ events?: OfficialEvent[], coverage?: 'complete'|'incomplete' }} result
 * @returns {{ events: ReadonlyArray<object>, coverage: 'complete'|'incomplete', best_effort: Array<object> }}
 */
export function toFactorEvents(result = {}) {
  const events = Array.isArray(result?.events) ? result.events : []
  const coverage = result?.coverage === 'complete' ? 'complete' : 'incomplete'
  // The certified `events` are DEEP-FROZEN so nothing downstream can mutate the
  // factor input; `best_effort` is a SEPARATE, independently-mapped array (NOT the
  // same reference) that shadow telemetry may sort/annotate without touching the
  // certified channel (Codex R6-3).
  const certified = Object.freeze(events.map((e) => Object.freeze(toFactorEvent(e))))
  // Freeze the wrapper too (Codex R7-1) so `events`/`coverage` cannot be rebound;
  // `best_effort` stays a shallow-mutable array (shadow telemetry may annotate it).
  return Object.freeze({ events: certified, coverage, best_effort: events.map(toFactorEvent) })
}
