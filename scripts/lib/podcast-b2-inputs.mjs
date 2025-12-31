// @ts-check
// PR-3b-3 — B2 official-shadow INPUT orchestrator. Turns the per-stock reconciliation
// hook `fetchB2Inputs(stock, ctx)` into the three things `computeReturnRow` needs to
// compute the B2 shadow: certified `officialFactorEvents`, `b2OhlcRows`, and
// `b2OhlcComplete`. PURE composition over INJECTED leaf fetchers (so tests drive it
// with fixtures, no network); the cron supplies the real FinMind/official fetchers.
//
// Windowing (PR-3b-3 trio-frozen): identity + corporate-action normalization share
// the RUN window `{startDate: universeMin, asOfDate: podcastDate}` — the merged
// `normalizeOfficialCorporateActions` couples the served-range binding AND the
// identity `valid_from` gate to ONE window, so a single official-tables fetch per run
// certifies every stock (factor events over [universeMin..podcast] are a superset of
// each stock's [join..podcast], which `computeB2TotalReturn` clamps to join). The raw
// OHLC boundary is PER-STOCK `{joinDate, asOfDate}` — those are the real B2 return
// endpoints.
//
// Everything fails CLOSED and GRANULARLY: a corporate-action/table/identity failure
// yields an `incomplete` factor bundle (never a fabricated `complete`); an OHLC
// failure yields `b2OhlcRows:null`; neither nukes the other. reconciliation already
// treats a thrown/absent result as "no shadow", never a forged number.

import { buildB2Identity } from './podcast-b2-identity.mjs'
import { normalizeOfficialCorporateActions, toFactorEvents } from './official-corporate-actions.mjs'

/**
 * The incomplete factor bundle — shape-compatible with `toFactorEvents` output so a
 * fail-closed default and a certified result share one type.
 * @type {{ events: ReadonlyArray<object>, coverage: 'complete'|'incomplete', best_effort: Array<object> }}
 */
const INCOMPLETE_FACTORS = Object.freeze({
  events: /** @type {ReadonlyArray<object>} */ ([]),
  coverage: 'incomplete',
  best_effort: /** @type {Array<object>} */ ([]),
})

/** Run a fetch that may throw/return junk; never let it reject the batch. */
function safe(/** @type {() => any} */ thunk, /** @type {(v:any)=>any} */ coerce, /** @type {any} */ fallback) {
  return Promise.resolve()
    .then(thunk)
    .then((v) => coerce(v), () => fallback)
}

/**
 * @param {{
 *   fetchOfficialTables: (opts: { startDate: string, endDate: string }) => Promise<{ sources?: any } | null>,
 *   fetchStockInfo: (code: string) => Promise<Array<any>>,
 *   fetchFirstTradingDate: (code: string) => Promise<string | null>,
 *   fetchOhlcBoundary: (code: string, w: { joinDate: string, asOfDate: string }) => Promise<{ complete?: boolean, rows?: any[] } | null>,
 * }} deps
 * @returns {(stock: { code?: string }, ctx: { startDate?: string, podcastDate?: string, joinDate?: string, asOfDate?: string }) => Promise<{ officialFactorEvents: { events: ReadonlyArray<object>, coverage: 'complete'|'incomplete', best_effort: Array<object> }, b2OhlcRows: Array<{date:string,open:number,close:number}> | null, b2OhlcComplete: boolean }>}
 */
export function createB2InputsFetcher({ fetchOfficialTables, fetchStockInfo, fetchFirstTradingDate, fetchOhlcBoundary }) {
  // ONE official-tables fetch per run window (keyed by the window it was served for,
  // so a mid-run window change can never reuse a mismatched served range). A throw
  // collapses to empty sources → normalize stays incomplete (honest), never rejects.
  /** @type {Map<string, Promise<Record<string, any>>>} */
  const tableCache = new Map()
  /** @param {string} startDate @param {string} podcastDate */
  function getSources(startDate, podcastDate) {
    const key = `${startDate}|${podcastDate}`
    let p = tableCache.get(key)
    if (!p) {
      p = safe(
        () => fetchOfficialTables({ startDate, endDate: podcastDate }),
        (r) => (r && typeof r === 'object' && r.sources && typeof r.sources === 'object' ? r.sources : {}),
        {}
      )
      tableCache.set(key, p)
    }
    return p
  }

  return async function fetchB2Inputs(stock, ctx) {
    const code = String(stock?.code ?? '')
    const startDate = ctx?.startDate || ''
    const asOfDate = ctx?.asOfDate || ''
    const joinDate = ctx?.joinDate || ''
    const podcastDate = ctx?.podcastDate || ''
    // Identity + corporate-action normalization share the RUN window.
    const window = { startDate, asOfDate }

    // ── Certified official factor events (fail-closed to incomplete) ──
    let officialFactorEvents = INCOMPLETE_FACTORS
    try {
      const [sources, stockInfoRows, firstTradingDate] = await Promise.all([
        getSources(startDate, podcastDate),
        safe(() => fetchStockInfo(code), (r) => (Array.isArray(r) ? r : []), []),
        safe(() => fetchFirstTradingDate(code), (d) => (typeof d === 'string' ? d : null), null),
      ])
      const identity = buildB2Identity({ code, stockInfoRows, firstTradingDate, window })
      const normalized = normalizeOfficialCorporateActions({ code, market: 'twse', window, sources, identity })
      officialFactorEvents = toFactorEvents(normalized)
    } catch {
      officialFactorEvents = INCOMPLETE_FACTORS
    }

    // ── Raw OHLC boundary (per-stock; independent fail-closed) ──
    let b2OhlcRows = null
    let b2OhlcComplete = false
    try {
      const ohlc = await fetchOhlcBoundary(code, { joinDate, asOfDate })
      if (ohlc && typeof ohlc === 'object') {
        b2OhlcRows = Array.isArray(ohlc.rows) ? ohlc.rows : null
        b2OhlcComplete = ohlc.complete === true
      }
    } catch {
      b2OhlcRows = null
      b2OhlcComplete = false
    }

    return { officialFactorEvents, b2OhlcRows, b2OhlcComplete }
  }
}
