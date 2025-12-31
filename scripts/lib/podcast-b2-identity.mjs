// @ts-check
// PR-3b-3 — build the catalog IDENTITY attestation that lets
// `normalizeOfficialCorporateActions` certify a code's official events `complete`.
//
// PR-3b-1 deliberately certifies NOTHING without an external catalog attestation
// bound to code + market + a SUPPORTED instrument type whose validity dates cover the
// whole window and assert no transition (events do NOT self-prove identity). This
// module builds that attestation from the AUTHORITATIVE TW registry the cron already
// has — FinMind `TaiwanStockInfo` (`{industry_category, stock_id, stock_name, type,
// date}`) — plus a first-trading-date lower bound from price history:
//   • security_type ← `industry_category === 'ETF' ? 'etf' : 'equity'`
//   • market        ← `type` (only 'twse' is supported by the official ledger)
//   • valid_from    ← the earliest real trading date (listing lower bound); must be
//                     on/before the window start (an in-window IPO cannot certify)
//   • valid_through ← the registry snapshot date (proof the code is still listed);
//                     must be on/after the window end
//   • no_transition ← true only for a SINGLE stable current row listed before the
//                     window (a conservative shadow assertion — the A-vs-B2 delta is
//                     itself the cross-check that would surface a mislabelled series)
//
// Everything fails CLOSED: any missing/ambiguous row, unsupported market, type/code
// divergence, in-window IPO, or a snapshot that predates the window → an `unverified`
// identity, so the normalizer stays `incomplete` and B2 withholds its number.

import { isValidSecurityCode, isEtfCode, parseRwdDate, deepFreeze } from './official-corporate-actions.mjs'
import { normalizeStockCode } from '../../src/lib/dataAdapters/twseOfficialUtils.js'

/** A scalar cell (string/number) → trimmed string, else null (never String()-flatten). */
function scalarText(/** @type {any} */ v) {
  if (typeof v !== 'string' && typeof v !== 'number') return null
  return String(v).replace(/^[\s　]+|[\s　]+$/g, '')
}

/** A real ISO calendar date `YYYY-MM-DD` (parseRwdDate round-trips it), else null. */
function isoDate(/** @type {any} */ v) {
  const t = scalarText(v)
  if (t == null || !/^\d{4}-\d{2}-\d{2}$/.test(t)) return null
  return parseRwdDate(t) === t ? t : null
}

/**
 * @typedef {{ status: string, code: string|null, market: string|null, security_type: string|null, valid_from: string|null, valid_through: string|null, no_transition: boolean, reason: string|null }} B2Identity
 */

/**
 * Build the identity attestation for ONE code over ONE window. PURE — the caller
 * injects the already-fetched `TaiwanStockInfo` rows and the first-trading-date lower
 * bound. Returns a deep-frozen identity; `status:'ok'` ONLY when every gate is proven,
 * else `status:'unverified'` with a `reason` (the normalizer treats any non-'ok'
 * status as unproven → incomplete).
 *
 * @param {{
 *   code?: string,
 *   stockInfoRows?: Array<{ stock_id?: any, industry_category?: any, type?: any, date?: any, stock_name?: any }>,
 *   firstTradingDate?: string|null,
 *   window?: { startDate?: string, asOfDate?: string },
 * }} [args]
 * @returns {B2Identity}
 */
export function buildB2Identity({ code, stockInfoRows = [], firstTradingDate = null, window = {} } = {}) {
  const wantCode = normalizeStockCode(code)
  const startDate = isoDate(window?.startDate)
  const asOfDate = isoDate(window?.asOfDate)
  const fail = (/** @type {string} */ reason) =>
    deepFreeze({ status: 'unverified', code: wantCode || null, market: null, security_type: null, valid_from: null, valid_through: null, no_transition: false, reason })

  // Code + window must be valid before trusting the registry.
  const codeScalar = typeof code === 'string' || typeof code === 'number'
  if (!codeScalar || !isValidSecurityCode(wantCode)) return fail('identity:invalid-code')
  if (!startDate || !asOfDate || startDate > asOfDate) return fail('identity:invalid-window')

  // FinMind `TaiwanStockInfo` lists a code under BOTH its umbrella sector AND a
  // sub-sector, so a single `data_id` returns MULTIPLE rows (live 2026-07-23:
  // 9/12 twse tracked codes = 2 rows, e.g. 3037 = 電子工業|電子零組件業). Thus
  // `industry_category` is set-valued METADATA, not identity. Collapse the rows:
  // the identity fields the normalizer consumes — market(`type`), ETF-ness,
  // snapshot `date`, `stock_name` — must be UNIFORM across every matched row; a
  // divergence on any of them is a real ambiguity/rename/transition → fail closed
  // (PR-3b-3 trio: Codex collapse + Qwen name/ETF-agreement/single-snapshot gates).
  const rows = Array.isArray(stockInfoRows) ? stockInfoRows : []
  const matched = rows.filter((r) => r && normalizeStockCode(r.stock_id) === wantCode)
  if (matched.length === 0) return fail('identity:not-in-registry')

  // Market (`type`) must be a single supported value across all rows.
  const typeArr = [...new Set(matched.map((r) => scalarText(r.type)))]
  if (typeArr.length !== 1) return fail('identity:ambiguous-market')
  const market = /** @type {string|null} */ (typeArr[0])
  if (market !== 'twse') return fail(`identity:unsupported-market:${market ?? 'none'}`)

  // Name must be uniform — two names for one code is a rename observed INSIDE the
  // snapshot set, which contradicts `no_transition` (Qwen guardrail).
  const names = new Set(matched.map((r) => scalarText(r.stock_name)))
  // A single name that is null/undefined OR the EMPTY STRING fails: the attestation
  // claims a stable NAMED listing, so a nameless catalog row cannot certify (Qwen F1).
  if (names.size !== 1 || ![...names][0]) return fail('identity:name-divergence')

  // ETF-ness must AGREE across all rows (agreement, not mere presence): one row
  // saying 'ETF' and another an equity sector for the same code would silently
  // type-flip on whichever row survived a naive pick (Qwen guardrail).
  const etfFlags = new Set(matched.map((r) => scalarText(r.industry_category) === 'ETF'))
  if (etfFlags.size !== 1) return fail('identity:type-divergence')
  const securityType = [...etfFlags][0] ? 'etf' : 'equity'
  if (isEtfCode(wantCode) !== (securityType === 'etf')) return fail('identity:type-code-divergence')

  // valid_from ← first real trading date; must exist and be on/before the window
  // start (a stock that first traded inside the window was not listed all window).
  const listedFrom = isoDate(firstTradingDate)
  if (!listedFrom) return fail('identity:no-listing-lower-bound')
  if (listedFrom > startDate) return fail('identity:listed-after-window-start')

  // valid_through ← the registry snapshot date. It must be a SINGLE date across the
  // group (a registry in motion between rows would overstate the attestation) and
  // on/after the window end to attest listing through asOfDate.
  const snapDates = new Set(matched.map((r) => isoDate(r.date)))
  if (snapDates.size !== 1 || [...snapDates][0] == null) return fail('identity:multi-snapshot')
  const snapshot = /** @type {string} */ ([...snapDates][0])
  if (snapshot < asOfDate) return fail('identity:snapshot-before-window-end')

  return deepFreeze({
    status: 'ok',
    code: wantCode,
    market,
    security_type: securityType,
    valid_from: listedFrom,
    valid_through: snapshot,
    no_transition: true,
    reason: null,
  })
}
