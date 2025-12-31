// @ts-check
// PR-3b-1 — Network adapters for the official TWSE corporate-action result tables
// (Method B2). Pure parsing/certificate logic lives in
// `official-corporate-actions.mjs`; this module only does I/O + shape/echo
// validation and hands whole-market `{fields, data}` tables to the normalizer.
//
// Endpoints confirmed by live probe (rule 8, 2026-07-22) — historical result
// tables with DIRECT before→reference columns AND a request-range echo:
//   除權息 TWT49U   echo: strDate / endDate
//   減資   TWTAUU   echo: strDate / endDate
//   面額   TWTB8U   echo: params.startDate / params.endDate
// ETF-unit-split and TPEx history have no clean JSON result endpoint; the caller
// leaves their sourceStatus 'unsupported' so the certificate degrades honestly.

import { fetchJsonWithTimeout, toQueryDate } from '../../src/lib/dataAdapters/twseOfficialUtils.js'
import { hasDuplicateFields, parseRwdDate, deepFreeze } from './official-corporate-actions.mjs'

const TWSE_RWD_BASE = 'https://www.twse.com.tw/rwd/zh'

/**
 * Family → RWD route + expected header signature + how to read the endpoint's own
 * request-range echo. `requiredFields` is the schema fingerprint we assert against
 * `payload.fields`; `readEcho(payload)` returns `{start, end}` compact dates the
 * endpoint claims it served, which we require to equal the requested window (a
 * truncated/ignored-param/wrong-cache response is thereby rejected, not trusted).
 */
// DEEP-frozen (Codex R5): a shallow Object.freeze would leave each entry's `path`
// repointable (SSRF — the URL builder trusts this manifest) and its `requiredFields`
// array emptiable (schema-check bypass). Deep-freeze locks the whole manifest.
export const OFFICIAL_EVENT_ENDPOINTS = /** @type {Record<string, any>} */ (deepFreeze({
  dividendRights: {
    path: `${TWSE_RWD_BASE}/exRight/TWT49U`,
    requiredFields: ['資料日期', '股票代號', '除權息前收盤價', '除權息參考價'],
    readEcho: (/** @type {any} */ p) => ({ start: p?.strDate, end: p?.endDate }),
  },
  capitalReduction: {
    path: `${TWSE_RWD_BASE}/reducation/TWTAUU`, // NOTE: official route spells it "reducation".
    requiredFields: ['恢復買賣日期', '股票代號', '停止買賣前收盤價格', '恢復買賣參考價'],
    readEcho: (/** @type {any} */ p) => ({ start: p?.strDate, end: p?.endDate }),
  },
  parValueChange: {
    path: `${TWSE_RWD_BASE}/change/TWTB8U`,
    requiredFields: ['恢復買賣日期', '股票代號', '停止買賣前收盤價格', '恢復買賣參考價'],
    readEcho: (/** @type {any} */ p) => ({ start: p?.params?.startDate, end: p?.params?.endDate }),
  },
}))

/** Families with a serviceable official endpoint (etfSplit intentionally absent). */
export const SERVICEABLE_OFFICIAL_FAMILIES = Object.freeze(Object.keys(OFFICIAL_EVENT_ENDPOINTS))

/**
 * Build the RWD result URL for a family and window. Throws on an invalid/missing
 * date so an empty query param can never silently widen the request to all
 * history (Codex #4 I/O boundary).
 * @param {string} family
 * @param {{ startDate?: string, endDate?: string }} window
 */
export function buildOfficialEventUrl(family, { startDate, endDate }) {
  // `family` must be a STRING own-property key — a composite `['dividendRights']`
  // would be coerced by JS property lookup (ToPropertyKey) and select a real
  // endpoint (Codex R11-4). Reject non-string / inherited keys.
  if (typeof family !== 'string' || !Object.prototype.hasOwnProperty.call(OFFICIAL_EVENT_ENDPOINTS, family)) {
    throw new Error(`No official endpoint for family: ${String(family)}`)
  }
  const endpoint = OFFICIAL_EVENT_ENDPOINTS[family]
  // Full calendar round-trip validation (Codex R2-5): toQueryDate's underlying
  // normalizeOfficialDate only shape-checks day ≤ 31, so an impossible date like
  // 2024-02-30 would build a live query. parseRwdDate does a real calendar
  // round-trip; reject anything it cannot parse before hitting the endpoint.
  const startIso = parseRwdDate(startDate || '')
  const endIso = parseRwdDate(endDate || '')
  if (!startIso || !endIso) {
    throw new Error(`Invalid official event window for ${family}: ${startDate}..${endDate}`)
  }
  const start = toQueryDate(startIso)
  const end = toQueryDate(endIso)
  if (!/^\d{8}$/.test(start) || !/^\d{8}$/.test(end)) {
    throw new Error(`Invalid official event window for ${family}: ${startDate}..${endDate}`)
  }
  if (start > end) {
    throw new Error(`Inverted official event window for ${family}: ${start} > ${end}`)
  }
  return { url: `${endpoint.path}?startDate=${start}&endDate=${end}&response=json`, start, end }
}

/**
 * Fetch ONE family's whole-market result table for a window. Returns the raw
 * `{fields, data}` table plus a status the normalizer trusts:
 *   'ok'             valid JSON, stat OK, array data (possibly empty = a legit
 *                    zero-event window), unique header, required columns present,
 *                    AND range echo equals the request
 *   'failed'         network error / non-JSON (wrong path → HTML) / stat≠OK /
 *                    invalid-or-inverted window
 *   'malformed'      200 JSON but header mismatch / duplicate header / non-array data
 *   'range-mismatch' 200 JSON, valid schema, but the endpoint's range echo does
 *                    NOT match the requested window (truncation / ignored params)
 * None of these are ever treated as "zero events" downstream.
 *
 * @param {string} family
 * @param {{ startDate?: string, endDate?: string, timeoutMs?: number, fetchImpl?: typeof fetch, silentDropRecorder?: Function } | null} [opts]
 * @returns {Promise<{ family: string, status: string, table: {fields?:any[],data?:any[]}|null, url: string, echo?: {start?:string,end?:string} }>}
 */
export async function fetchOfficialEventTable(family, opts) {
  // Top-level null/non-object options fail closed, never throw (Codex R6-4).
  const { startDate, endDate, timeoutMs, fetchImpl, silentDropRecorder } = opts && typeof opts === 'object' ? opts : {}
  // Every direct result is an IMMUTABLE snapshot (Codex R6-1 direct-API edge): the
  // table is already defensive-copied+frozen; deep-freeze the envelope so status/
  // echo cannot be rewritten by a direct caller either.
  const result = (/** @type {any} */ r) => deepFreeze(r)
  // `family` must be a STRING own-property key — a composite `['dividendRights']`
  // coerces via ToPropertyKey and would select a real endpoint (Codex R11-4).
  if (typeof family !== 'string' || !Object.prototype.hasOwnProperty.call(OFFICIAL_EVENT_ENDPOINTS, family)) {
    return result({ family: String(family), status: 'unsupported', table: null, url: '' })
  }
  const endpoint = OFFICIAL_EVENT_ENDPOINTS[family]
  if (!endpoint) return result({ family, status: 'unsupported', table: null, url: '' })
  let built
  try {
    built = buildOfficialEventUrl(family, { startDate, endDate })
  } catch {
    // Invalid/inverted window — never fetch all-history; fail closed.
    return result({ family, status: 'failed', table: null, url: '' })
  }
  const { url, start, end } = built
  try {
    const payload = await fetchJsonWithTimeout(url, {
      label: 'TWSE',
      source: 'twse',
      dataset: `official-event-${family}`,
      timeoutMs,
      fetchImpl,
      silentDropRecorder,
      context: 'podcast-official-events.fetchOfficialEventTable',
    })
    // Wrong route returns HTML → fetchJsonWithTimeout yields null; stat guards the
    // JSON-but-not-ok case. Both are 'failed', not empty.
    // stat must be a scalar string 'OK' — a composite stat (`['OK']`) that String()
    // would flatten is transport drift → failed (Codex R10 class, consistency).
    if (!payload || typeof payload.stat !== 'string' || payload.stat.toUpperCase() !== 'OK') {
      return result({ family, status: 'failed', table: null, url })
    }
    // A non-array `data` (e.g. `{error:'truncated'}`) must NOT coerce to [] and
    // certify zero events (Codex #2).
    if (!Array.isArray(payload.data)) return result({ family, status: 'malformed', table: null, url })
    // Defensive COPY of the accepted evidence + DEEP FREEZE (Codex R6-1): the
    // whole-market table is reused across every code in the podcast list, so the
    // returned table (fields, data, and every row) must be immutable — an in-place
    // `table.data.length = 0` after the fetch would silently turn a later code's
    // real events into a certified "zero-event complete". Copying leaves the
    // caller's/mock's source array untouched.
    // Full DEEP CLONE before freeze (Codex R8-3): a shallow `[...r]` leaves an
    // object-valued row (or object-valued cell) aliased to the caller's payload,
    // and the subsequent deepFreeze would then freeze caller-owned evidence. Clone
    // every row (and nested cells) so the frozen snapshot never shares a reference
    // with — nor mutates the frozen-ness of — the source payload.
    const cloneRow = /** @type {(r: any) => any} */ (
      (r) =>
        Array.isArray(r)
          ? r.map(cloneRow)
          : r && typeof r === 'object'
            ? Object.fromEntries(Object.entries(r).map(([k, v]) => [k, cloneRow(v)]))
            : r
    )
    const freezeTable = (/** @type {any[]} */ fields, /** @type {any[]} */ data) =>
      deepFreeze({ fields: fields.map(cloneRow), data: data.map(cloneRow) })
    // Every header must be a SCALAR string — a composite header (`['股票代號']`)
    // that String() would flatten to a plausible column name is transport drift and
    // must NOT pass the schema fingerprint (Codex R9-1).
    const rawFields = Array.isArray(payload.fields) ? payload.fields : []
    const headersScalar = rawFields.every((/** @type {any} */ f) => typeof f === 'string')
    const fields = headersScalar ? rawFields.map((/** @type {string} */ f) => f.trim()) : []
    const schemaOk =
      headersScalar && endpoint.requiredFields.every((/** @type {string} */ f) => fields.includes(f)) && !hasDuplicateFields(fields)
    if (!schemaOk) return result({ family, status: 'malformed', table: freezeTable(fields, payload.data), url })
    // Range echo: the endpoint must confirm it served the requested window. We
    // validate by CONTENT SHAPE, not declared media type (Codex R2-4 B): a payload
    // that passes stat=OK + array data + required unique headers + an exact
    // per-endpoint echo of the requested compact dates IS valid TWSE data whatever
    // its Content-Type header claims, and a text/html error page cannot satisfy all
    // four. Media-type is therefore not a separate gate — the shape checks subsume
    // it. (fetchJsonWithTimeout does not surface the response Content-Type; adding a
    // media-type gate would require bypassing its retry/timeout/observability.)
    // Echo values must be SCALARS: a composite echo (`['20240701']`) that String()
    // would flatten to a matching window is transport drift → range-mismatch (R10).
    const rawEcho = endpoint.readEcho(payload) || {}
    const echoScalar = (/** @type {any} */ v) => (typeof v === 'string' || typeof v === 'number' ? String(v) : null)
    // Store a SCALAR-SANITIZED echo snapshot in the returned (deep-frozen) result —
    // never the raw caller/payload arrays, so a composite `echo.start` is neither
    // trusted NOR frozen in place (Codex R11-4).
    const echo = { start: echoScalar(rawEcho.start), end: echoScalar(rawEcho.end) }
    if (echo.start !== start || echo.end !== end) {
      return result({ family, status: 'range-mismatch', table: freezeTable(fields, payload.data), url, echo })
    }
    return result({ family, status: 'ok', table: freezeTable(fields, payload.data), url, echo })
  } catch {
    // Network/timeout — observed via silentDropRecorder inside fetchJsonWithTimeout.
    return result({ family, status: 'failed', table: null, url })
  }
}

/**
 * Fetch ALL serviceable official families for a window ONCE (whole-market), for
 * reuse across every code in the podcast list. Returns ONE bound `sources` record
 * per family — `{ table, status, endpoint, served }` — so a table and the range it
 * was served for travel TOGETHER and can never be cross-mixed with another
 * window's attestation (Codex R3-1). `served` is set to the family's own
 * echo-verified compact window ONLY when status is 'ok'; otherwise null, and the
 * normalizer withholds `complete` for that family. etfSplit is 'unsupported'.
 *
 * Pass the returned `sources` straight to `normalizeOfficialCorporateActions`
 * alongside the SAME window it was fetched for.
 *
 * @param {{ startDate?: string, endDate?: string, timeoutMs?: number, fetchImpl?: typeof fetch, silentDropRecorder?: Function } | null} [opts]
 * @returns {Promise<{ sources: Record<string, { family: string, table: any, status: string, endpoint: string|null, served: { start: string, end: string }|null }> }>}
 */
export async function fetchOfficialCorporateActionTables(opts) {
  // Top-level null/non-object options fail closed, never throw (Codex R6-4).
  const { startDate, endDate, timeoutMs, fetchImpl, silentDropRecorder } = opts && typeof opts === 'object' ? opts : {}
  const results = await Promise.all(
    SERVICEABLE_OFFICIAL_FAMILIES.map((family) =>
      fetchOfficialEventTable(family, { startDate, endDate, timeoutMs, fetchImpl, silentDropRecorder })
    )
  )
  /** @type {Record<string, any>} */
  const sources = {
    // Both ETF unit-change axes have no serviceable endpoint → unsupported (R6-5).
    etfSplit: { family: 'etfSplit', table: null, status: 'unsupported', endpoint: null, served: null },
    etfReverseSplit: { family: 'etfReverseSplit', table: null, status: 'unsupported', endpoint: null, served: null },
  }
  for (const r of results) {
    // Each record is STAMPED with its family (Codex R4-1) so it cannot be dropped
    // into another family's slot: the normalizer verifies `record.family === key`.
    sources[r.family] = {
      family: r.family,
      table: r.table, // already a defensive-copied, deep-frozen envelope (R6-1)
      status: r.status,
      endpoint: r.url || OFFICIAL_EVENT_ENDPOINTS[r.family]?.path || null,
      // Served range is bound to THIS family's table and set only when its own echo
      // verified the exact window (status 'ok'). Canonicalize to strings (Codex R3-3).
      served: r.status === 'ok' && r.echo ? { start: String(r.echo.start), end: String(r.echo.end) } : null,
    }
  }
  // Deep-freeze the WHOLE evidence graph AND the outer bundle wrapper (Codex R6-1 +
  // R8-1) — root, wrapper, every record, served, and the already-frozen tables — so
  // neither a post-fetch in-place mutation (clearing a table's rows across the
  // reused whole-market bundle) NOR a wholesale `bundle.sources = forged` rebind can
  // alter a later code's certified result.
  return deepFreeze({ sources })
}
