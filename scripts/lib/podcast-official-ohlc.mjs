// @ts-check
// PR-3b-2 — Official TWSE daily OHLC boundary for Method B2 (raw endpoints).
//
// The B2 factor chain (PR-3a `computeFactorChainReturn`) needs raw start_open and
// effective_close from the OFFICIAL exchange series — independent of the FinMind
// series A/B1 use. TWSE `STOCK_DAY` returns one month of per-stock daily OHLC with
// REAL 開盤價/收盤價 columns. To PROVE the two endpoints (first trading row strictly
// after joinDate, last trading row on/before asOfDate) we fetch a GAPLESS run of
// consecutive months from the join month through the as-of month — a sampled
// {join, join+1, asof} set cannot prove the real first-post-join row when a
// multi-month suspension falls between the samples (Codex PR-3b-2 P1-2). With every
// month present, `pickEndpoints` sees every trading day, so the chosen endpoints ARE
// the real ones. The window is capped (MAX_BOUNDARY_MONTHS): a wider span returns no
// months so the caller withholds B2 (honest incomplete) rather than fetch unbounded.
//
// Hardening is baked in from the start (PR-3b-1 review classes + PR-3b-2 Codex P1s,
// proactively applied — NOT waiting for a reviewer to enumerate each site):
//   • scalar-guarded String() boundaries (composite JSON cell/header rejected)
//   • stat / array-shape validation
//   • RESPONSE IDENTITY binding: the STOCK_DAY payload's `title`/`date` echo must
//     name the requested {stockNo, month}; STOCK_DAY rows carry no code column, so
//     without this a wrong-stock or empty-but-valid response would certify coverage
//     for the wrong series (Codex PR-3b-2 P1-3).
//   • duplicate-header rejection + conflicting duplicate-date rejection (Codex P1-4)
//   • only an EXACT blank/sentinel tuple is a holiday placeholder; any other
//     triple-unparseable row is schema drift → malformed (Codex P1-5)
//   • month-echo row integrity + defensive deep-clone + deep-freeze of the snapshot.

import { fetchJsonWithTimeout } from '../../src/lib/dataAdapters/twseOfficialUtils.js'
import { rocYmdToIso } from '../../src/lib/rocDate.js'
import { parseRwdDate, parseOfficialPrice, deepFreeze } from './official-corporate-actions.mjs'

const STOCK_DAY_URL = 'https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY'

// A [joinDate, asOfDate] window wider than this many months withholds B2 rather than
// issue an unbounded fetch. B2 is an additive shadow (PR-3b-2/3), so an honest
// `incomplete` for a very long holding is correct; the A/B1 headline is unaffected.
export const MAX_BOUNDARY_MONTHS = 24

// STOCK_DAY column contract (field-name lookup, not positional, so a reorder
// degrades to malformed instead of reading the wrong price).
const COL = Object.freeze({ date: '日期', open: '開盤價', close: '收盤價' })

// The only raw cell tuples that count as a legitimate blank/holiday placeholder. Any
// OTHER row whose three required cells all fail to parse is schema drift, not "no
// trading day" — it must fail closed to malformed (Codex PR-3b-2 P1-5).
const BLANK_CELLS = new Set(['', '--', '---', 'N/A'])

/** A legitimate STOCK_DAY scalar cell: string/number/boolean (never array/object). */
function isScalarCell(/** @type {any} */ v) {
  const t = typeof v
  return t === 'string' || t === 'number' || t === 'boolean'
}

/** Trim CJK + ASCII edge whitespace off a scalar cell; '' for non-scalar/null. */
function cellText(/** @type {any} */ v) {
  if (!isScalarCell(v)) return ''
  return String(v).replace(/^[\s　]+|[\s　]+$/g, '')
}

/**
 * True only when every required cell is a SCALAR STRING in the exact blank/sentinel
 * allowlist. A `null` (or any non-scalar) cell is NOT a blank placeholder — coercing
 * it to '' would alias `[null,null,null]` to an allowed blank and silently drop a
 * schema-drift row (Codex PR-3b-2 re-round P1-5). Non-blank required cells fall
 * through to parsing, where a null/unparseable value fails closed to malformed.
 */
function isBlankRow(/** @type {any} */ dateCell, /** @type {any} */ openCell, /** @type {any} */ closeCell) {
  const blank = (/** @type {any} */ c) => isScalarCell(c) && BLANK_CELLS.has(cellText(c))
  return blank(dateCell) && blank(openCell) && blank(closeCell)
}

/**
 * A canonical non-negative integer from a scalar `total`, or null. Rejects the coercion
 * traps: '' / whitespace / '3.0' / '0x1' / booleans / non-scalars all → null (never a
 * silent 0). `Number('')===0` must not certify an empty truncated month.
 */
function parseNonNegInt(/** @type {any} */ v) {
  // isSafeInteger (not isInteger): reject huge/overflowing counts too. NOTE: a raw JSON
  // token like `1e-324` is IEEE-754-rounded to the number 0 by JSON.parse BEFORE this
  // sees it — that subnormal-forgery of `total` (a dishonest endpoint) is unclosable
  // post-parse and is deferred to PR-3b-3 raw-envelope validation (forge class). Honest
  // truncation (total ≠ row count) IS closed here.
  if (typeof v === 'number') return Number.isSafeInteger(v) && v >= 0 ? v : null
  // Strict, no trimming: the count signal must be EXACT digits. '' / ' 3 ' / '3.0' /
  // '0x1' / '1e0' all → null so no coercion can fabricate a matching count.
  if (typeof v === 'string') return /^\d+$/.test(v) ? Number(v) : null
  return null
}

/** `20240701` etc. — a valid YYYYMM01 query stamp for a real, in-range month. */
export function isValidYyyyMm01(/** @type {any} */ yyyymm01) {
  if (typeof yyyymm01 !== 'string' || !/^\d{6}01$/.test(yyyymm01)) return false
  const iso = `${yyyymm01.slice(0, 4)}-${yyyymm01.slice(4, 6)}-01`
  return parseRwdDate(iso) === iso
}

/**
 * The STOCK_DAY response must PROVE it is the requested {stockNo, month}. Rows carry
 * no code column, so an empty-but-valid or wrong-stock payload would otherwise
 * certify coverage for the wrong series (Codex PR-3b-2 P1-3). We bind on the scalar
 * `title` (`NNN年MM月 <code> …`) and, when present, the scalar `date` echo.
 *
 * The stock code is matched at its POSITION — the first token AFTER the ROC month
 * stamp — NOT anywhere in the title. A title like `113年07月 1101 假公司 2330 …` (real
 * stock 1101, a decoy 2330 elsewhere) must NOT certify a request for 2330 (Codex
 * PR-3b-2 re-round P1-3). No trustworthy echo → not proven (caller fails closed).
 * @param {any} payload
 * @param {string} stockNo
 * @param {string} yyyymm  Gregorian YYYYMM
 * @returns {boolean}
 */
function responseIdentityProven(payload, stockNo, yyyymm) {
  const yyyymm01 = `${yyyymm}01`
  // A scalar `date` echo, when present, MUST equal the requested month stamp; a
  // mismatch is a wrong-month response (never trust it).
  if (isScalarCell(payload?.date)) {
    if (cellText(payload.date) !== yyyymm01) return false
  }
  const title = isScalarCell(payload?.title) ? cellText(payload.title) : ''
  if (!title) return false
  // MONTH: a canonical STOCK_DAY title carries EXACTLY ONE ROC month stamp, matching the
  // requested month. Two stamps = an ambiguous/composed title → reject (fail closed).
  const stamps = title.match(/\d{2,3}年\s*\d{1,2}月/g) || []
  if (stamps.length !== 1) return false
  const ms = /** @type {RegExpMatchArray} */ (stamps[0].match(/(\d{2,3})年\s*(\d{1,2})月/))
  const mo = Number(ms[2])
  const iso = rocYmdToIso(Number(ms[1]), mo, 1)
  if (!(mo >= 1 && mo <= 12) || `${iso.slice(0, 4)}${iso.slice(5, 7)}` !== yyyymm) return false
  // STOCK: EVERY bare 4–6-digit code token in the title must be the requested stock.
  // Binding to a single position is not enough — a title can echo the QUERY code as a
  // heading while the FORMAL title (and the misrouted data) names a DIFFERENT stock,
  // e.g. `113年07月 2330 查詢條件；正式標題 1101 各日成交資訊` (Codex PR-3b-2 re-round-4 P1,
  // an honest backend-misroute, not forgery). Any contradictory code → reject.
  // Use the SAME code grammar as the request validator (`\d{4,6}[A-Z]?\d?`) — a real
  // TWSE special-share code like `2887Z1` has a trailing digit, and a narrower
  // `[A-Z]?`-only pattern would extract nothing and FALSE-REJECT a legitimate title
  // (Codex PR-3b-2 re-round-5 F1, an honest endpoint).
  const codes = new Set(title.match(/(?<![0-9A-Za-z])\d{4,6}[A-Z]?\d?(?![0-9A-Za-z])/g) || [])
  return codes.size === 1 && codes.has(stockNo)
}

/**
 * The GAPLESS list of YYYYMM01 month stamps to fetch to bound a [joinDate, asOfDate]
 * window: every consecutive month from the join month through the as-of month,
 * inclusive. Deduped by construction, ordered. Returns [] on an invalid/inverted
 * window OR when the span exceeds MAX_BOUNDARY_MONTHS (the caller then withholds B2).
 * @param {string} joinDate YYYY-MM-DD
 * @param {string} asOfDate YYYY-MM-DD
 * @returns {string[]}
 */
export function boundaryMonths(joinDate, asOfDate) {
  const j = parseRwdDate(joinDate)
  const a = parseRwdDate(asOfDate)
  if (!j || !a || j > a) return []
  let y = Number(j.slice(0, 4))
  let m = Number(j.slice(5, 7))
  const endY = Number(a.slice(0, 4))
  const endM = Number(a.slice(5, 7))
  /** @type {string[]} */
  const out = []
  while (y < endY || (y === endY && m <= endM)) {
    out.push(`${y}${String(m).padStart(2, '0')}01`)
    if (out.length > MAX_BOUNDARY_MONTHS) return [] // span too wide → withhold, don't fetch unbounded
    m += 1
    if (m > 12) { m = 1; y += 1 }
  }
  return out.filter(isValidYyyyMm01)
}

/**
 * Fetch ONE stock's daily OHLC for ONE month. Returns `{ status, rows }` where rows
 * is `[{date:'YYYY-MM-DD', open:number, close:number}]` (deep-frozen). status:
 *   'ok'         valid JSON, stat OK, response identity proven ({stockNo, month}
 *                echo), scalar headers with each required column EXACTLY once, scalar
 *                cells, every parsed row's date lands in the requested month, no
 *                conflicting duplicate dates
 *   'failed'     network / non-JSON / stat≠OK / invalid stock or month arg
 *   'malformed'  200 JSON but identity unproven / non-array data / non-scalar or
 *                duplicate header / non-scalar cell / bad schema / a row dated OUTSIDE
 *                the requested month / a non-blank triple-unparseable row / a
 *                conflicting duplicate date
 * A failed/malformed month is never treated as "no trading days".
 *
 * @param {string} stockNo
 * @param {string} yyyymm01
 * @param {{ timeoutMs?: number, fetchImpl?: typeof fetch, silentDropRecorder?: Function } | null} [opts]
 * @returns {Promise<{ status: string, rows: ReadonlyArray<{date:string, open:number, close:number}> }>}
 */
export async function fetchOfficialDailyOHLC(stockNo, yyyymm01, opts) {
  const { timeoutMs, fetchImpl, silentDropRecorder } = opts && typeof opts === 'object' ? opts : {}
  const done = (/** @type {any} */ r) => deepFreeze(r)
  // A composite/invalid stock or month must never build an all-history or wrong query.
  if (typeof stockNo !== 'string' || !/^\d{4,6}[A-Z]?\d?$/.test(stockNo) || !isValidYyyyMm01(yyyymm01)) {
    return done({ status: 'failed', rows: [] })
  }
  const url = `${STOCK_DAY_URL}?date=${yyyymm01}&stockNo=${stockNo}&response=json`
  try {
    const payload = await fetchJsonWithTimeout(url, {
      label: 'TWSE',
      source: 'twse',
      dataset: 'official-stock-day',
      timeoutMs,
      fetchImpl,
      silentDropRecorder,
      context: 'podcast-official-ohlc.fetchOfficialDailyOHLC',
    })
    if (!payload || typeof payload.stat !== 'string' || payload.stat.toUpperCase() !== 'OK') {
      return done({ status: 'failed', rows: [] })
    }
    if (!Array.isArray(payload.data)) return done({ status: 'malformed', rows: [] })
    const yyyymm = yyyymm01.slice(0, 6)
    // Identity binding BEFORE trusting any rows — applies to an EMPTY month too, so an
    // empty-but-valid wrong-stock/wrong-month response cannot certify coverage.
    if (!responseIdentityProven(payload, stockNo, yyyymm)) return done({ status: 'malformed', rows: [] })

    // Row-count binding: the response's own `total` MUST equal the number of data rows
    // it actually returned. A truncated month (e.g. total:3 but only 2 rows) otherwise
    // passes every per-row check yet silently drops the real boundary row, letting a
    // wrong start/effective certify complete (Codex PR-3b-2 re-round P1-2). Parse `total`
    // STRICTLY (a canonical non-negative integer only) — `Number('')===0` /
    // `Number(' 3 ')` / `Number('3.0')` must NOT coerce a non-count into a count (memory
    // number_null_zero_trap). No usable `total` → completeness unprovable → malformed.
    const declaredTotal = parseNonNegInt(payload.total)
    if (declaredTotal == null || declaredTotal !== payload.data.length) {
      return done({ status: 'malformed', rows: [] })
    }

    const rawFields = Array.isArray(payload.fields) ? payload.fields : []
    if (!rawFields.every((/** @type {any} */ f) => typeof f === 'string')) return done({ status: 'malformed', rows: [] })
    const fields = rawFields.map((/** @type {string} */ f) => f.trim())
    // Each required column must appear EXACTLY once — a duplicate `開盤價` header makes
    // the positional mapping ambiguous and `indexOf` would silently take the first
    // (Codex PR-3b-2 P1-4).
    for (const col of [COL.date, COL.open, COL.close]) {
      if (fields.filter((/** @type {string} */ f) => f === col).length !== 1) return done({ status: 'malformed', rows: [] })
    }
    const idx = { date: fields.indexOf(COL.date), open: fields.indexOf(COL.open), close: fields.indexOf(COL.close) }

    /** @type {Map<string,{date:string, open:number, close:number}>} */
    const byDate = new Map()
    for (const row of payload.data) {
      // Composite cell / wrong-length row → malformed (String() would flatten
      // `['968.00']` to '968.00' and mis-price it).
      if (!Array.isArray(row) || row.length !== fields.length || !row.every((c) => c == null || isScalarCell(c))) {
        return done({ status: 'malformed', rows: [] })
      }
      // A row is a legit holiday placeholder ONLY if all three required cells are an
      // exact blank/sentinel tuple; any OTHER triple-unparseable row is schema drift
      // masquerading as "no trading day" and must fail closed (Codex PR-3b-2 P1-5).
      if (isBlankRow(row[idx.date], row[idx.open], row[idx.close])) continue
      const date = parseRwdDate(String(row[idx.date] ?? ''))
      const open = parseOfficialPrice(String(row[idx.open] ?? ''))
      const close = parseOfficialPrice(String(row[idx.close] ?? ''))
      if (date == null || open == null || open <= 0 || close == null || close <= 0) {
        return done({ status: 'malformed', rows: [] })
      }
      // Boundary integrity: a row dated outside the requested month means the endpoint
      // ignored the date param (or returned the wrong month) → do not trust it.
      if (date.slice(0, 4) + date.slice(5, 7) !== yyyymm) return done({ status: 'malformed', rows: [] })
      // Conflicting duplicate date → malformed; an exactly-identical duplicate is
      // collapsed (Codex PR-3b-2 P1-4: never silently first-win two different prices).
      const prev = byDate.get(date)
      if (prev) {
        if (prev.open !== open || prev.close !== close) return done({ status: 'malformed', rows: [] })
        continue
      }
      byDate.set(date, { date, open, close })
    }
    const rows = [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    return done({ status: 'ok', rows })
  } catch {
    return done({ status: 'failed', rows: [] })
  }
}

/**
 * Fetch + merge the GAPLESS boundary months for a code, giving the `[{date,open,
 * close}]` rows `pickEndpoints` needs. `complete` is true only when EVERY needed
 * month returned 'ok' — a single failed/malformed boundary month leaves the raw
 * boundary unproven (the caller must then withhold a B2 number, never guess). A very
 * wide window (no boundary months) is also incomplete.
 *
 * @param {string} stockNo
 * @param {{ joinDate?: string, asOfDate?: string, timeoutMs?: number, fetchImpl?: typeof fetch, silentDropRecorder?: Function }} [opts]
 * @returns {Promise<{ complete: boolean, rows: ReadonlyArray<{date:string, open:number, close:number}>, months: Record<string,string> }>}
 */
export async function fetchOfficialOhlcBoundary(stockNo, { joinDate = '', asOfDate = '', timeoutMs, fetchImpl, silentDropRecorder } = {}) {
  const months = boundaryMonths(joinDate, asOfDate)
  if (!months.length) return deepFreeze({ complete: false, rows: [], months: {} })
  const results = await Promise.all(
    months.map((m) => fetchOfficialDailyOHLC(stockNo, m, { timeoutMs, fetchImpl, silentDropRecorder }).then((r) => ({ m, r })))
  )
  /** @type {Record<string,string>} */
  const monthStatus = {}
  /** @type {Map<string,{date:string, open:number, close:number}>} */
  const byDate = new Map()
  for (const { m, r } of results) {
    monthStatus[m] = r.status
    for (const row of r.rows) {
      const prev = byDate.get(row.date)
      if (prev) {
        // Same date, different values across two months → untrustworthy overlap; a
        // proven number cannot be built on it. (Month-binding makes this rare, but a
        // silent first-win would hide a real inconsistency.)
        if (prev.open !== row.open || prev.close !== row.close) {
          return deepFreeze({ complete: false, rows: [], months: monthStatus })
        }
        continue
      }
      byDate.set(row.date, { date: row.date, open: row.open, close: row.close })
    }
  }
  const merged = [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  const complete = months.every((m) => monthStatus[m] === 'ok')
  return deepFreeze({ complete, rows: merged, months: monthStatus })
}
