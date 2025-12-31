// @ts-check
/**
 * podcast-return-reconciliation.mjs
 *
 * Computes the "十檔報酬對帳表" (return since join date) that the podcast needs
 * every episode. Per 2026-06-05 user dogfood: the cron emitted only signal-score
 * snapshots, so the host hand-fetched TWSE/TPEx/FinMind prices and computed
 * returns by hand each week. This module produces that table from the price
 * series the cron already fetches (FinMind `price` dataset), with an optional
 * official (TWSE/TPEx) close cross-check.
 *
 * Pure compute + injectable fetchers → directly unit-testable against the host's
 * hand-made CSV as the oracle.
 *
 * Per memory feedback_codex_forgets_tscheck_directive: @ts-check at top.
 * Per memory feedback_number_null_zero_trap: explicit null guards before Number().
 *
 * 2026-07-22 (PR-3a · decision doc 2026-07-22-podcast-total-return-basis): the
 * HEADLINE return is now 含息總報酬 from the adjusted series (method A), cross-
 * checked by an independent factor-chain reconstruction (method B1). The legacy
 * raw fields (return_pct / latest_close_official / official_minus_finmind) are
 * PRESERVED unchanged for CSV backward-compat and exposed as the raw price return;
 * they are NEVER the headline total return. Raw is never shown as total return.
 */
import {
  computeAdjustedSeriesReturn,
  computeFactorChainReturn,
  normalizeCorporateActions,
  reconcileTotalReturns,
  round2,
  CROSSCHECK_WARN_PP,
} from './total-return-calc.mjs'
import { officialCloseFailureReason } from './podcast-official-close.mjs'
import { computeB2TotalReturn, computeAB2ShadowDelta } from './podcast-b2-return.mjs'

/** @param {unknown} v */
function num(v) {
  if (v == null) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}
/** @param {number} n */

/**
 * From a stock's daily price rows, pick the start (open on the first trading day
 * strictly after join_date) and the latest (close on the last trading day <=
 * podcastDate). FinMind returns trading days only, so this needs no holiday
 * calendar — the first row after the join date IS the next trading day.
 *
 * @param {Array<{date?: string, open?: any, close?: any}>} rows
 * @param {string} joinDate  YYYY-MM-DD
 * @param {string} podcastDate  YYYY-MM-DD
 */
export function pickStartAndLatest(rows, joinDate, podcastDate) {
  const sorted = [...(Array.isArray(rows) ? rows : [])]
    .filter((r) => r && typeof r.date === 'string')
    .map((r) => ({ ...r, date: /** @type {string} */ (r.date) }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  const startRow = joinDate ? sorted.find((r) => r.date > joinDate) : sorted[0]
  const upto = sorted.filter((r) => r.date <= podcastDate)
  const latestRow = upto.length ? upto[upto.length - 1] : null
  return {
    start_date: startRow?.date ?? null,
    start_open: num(startRow?.open),
    latest_date: latestRow?.date ?? null,
    latest_close: num(latestRow?.close),
  }
}

/**
 * Build one reconciliation row for a stock. Pure.
 *
 * The legacy raw block (return_pct etc.) is computed from `priceRows` exactly as
 * before (raw price return, official-preferred close) for CSV backward-compat. The
 * total-return block (total_return_pct + provenance) is computed from the adjusted
 * series (`opts.adjRows`) + corporate-action events (`opts.eventsBundle`) via
 * total-return-calc; when those are absent the headline is withheld (`pending`) and
 * only the raw price return is shown — never raw as a total return.
 *
 * @param {{ code: string, name: string, primary_label?: string, source?: string, joined_date?: string }} stock
 * @param {Array<{date?: string, open?: any, close?: any}>} priceRows raw FinMind price series
 * @param {{
 *   podcastDate: string,
 *   officialClose?: number|null,
 *   officialSource?: string|null,
 *   officialStatus?: string,
 *   officialReason?: string|null,
 *   adjRows?: Array<{date?: string, open?: any, close?: any}>,
 *   eventsBundle?: {
 *     dividendResultRows?: any[], splitRows?: any[], capitalReductionRows?: any[],
 *     parValueChangeRows?: any[], sourceStatus?: Record<string, string>,
 *   } | null,
 *   officialFactorEvents?: { events?: Array<{date:string, factor:number}>, coverage?: 'complete'|'incomplete' } | null,
 *   b2OhlcRows?: Array<{date:string, open:number, close:number}> | null,
 *   b2OhlcComplete?: boolean,
 * }} opts
 */
export function computeReturnRow(stock, priceRows, opts) {
  const {
    podcastDate,
    officialClose = null,
    officialSource = null,
    officialStatus = officialClose != null ? 'available' : 'not-requested',
    officialReason = null,
    adjRows = [],
    eventsBundle = null,
    // --- Method B2 (official OHLC + official corporate-action ledger, PR-3b-2) ---
    // Injected, both OPTIONAL: `officialFactorEvents` = PR-3b-1 toFactorEvents output
    // (events + coverage); `b2OhlcRows`/`b2OhlcComplete` = PR-3b-2 OHLC boundary.
    // When absent, the B2 shadow block is simply not computed — additive, never
    // affects the A/B1 headline or confidence.
    officialFactorEvents = null,
    b2OhlcRows = null,
    b2OhlcComplete = false,
  } = opts
  const joinDate = stock.joined_date || ''
  const { start_date, start_open, latest_date, latest_close } = pickStartAndLatest(
    priceRows,
    joinDate,
    podcastDate
  )
  const finmindClose = latest_close
  // Headline close prefers the official (TWSE/TPEx) value when present — this is
  // what the host's hand-made table reports — else FinMind.
  const headlineClose = officialClose != null ? officialClose : finmindClose
  // Legacy raw return must be finite-or-null: a subnormal (but non-zero) start_open
  // overflows the division to Infinity, and the CSV writer stringifies whatever it gets
  // — a literal "Infinity" must never land in a production CSV (Codex N7 output chain).
  const rawReturn =
    start_open != null && start_open !== 0 && headlineClose != null
      ? round2(((headlineClose - start_open) / start_open) * 100)
      : null
  const return_pct = rawReturn != null && Number.isFinite(rawReturn) ? rawReturn : null
  const rawDelta = officialClose != null && finmindClose != null ? round2(officialClose - finmindClose) : null
  const official_minus_finmind = rawDelta != null && Number.isFinite(rawDelta) ? rawDelta : null

  // --- Total-return block (含息): method A (adjusted) + B1 (factor-chain oracle) ---
  const adjusted = computeAdjustedSeriesReturn({
    adjRows: Array.isArray(adjRows) ? adjRows : [],
    joinDate,
    asOfDate: podcastDate,
  })
  // eventsBundle null (fetch threw, or the events dep was not wired) → we did NOT
  // verify corporate-action coverage; treat as INCOMPLETE rather than let an empty
  // sourceStatus read as "complete, zero events" (Codex B3 / decision doc 強制接縫①).
  const normalized = eventsBundle
    ? normalizeCorporateActions({
        dividendResultRows: eventsBundle.dividendResultRows || [],
        splitRows: eventsBundle.splitRows || [],
        capitalReductionRows: eventsBundle.capitalReductionRows || [],
        parValueChangeRows: eventsBundle.parValueChangeRows || [],
        sourceStatus: eventsBundle.sourceStatus || {},
      })
    : { events: [], coverage: 'incomplete', failed_sources: ['events-not-fetched'] }
  // Clamp B1 to A's effective endpoint so the cross-check never compares a T0 raw
  // close against a T-1 adjusted close at the 16:00 cron (Codex B2). When A is absent
  // B1 falls back to podcastDate (the row is pending regardless).
  const b1AsOf = adjusted.effective_date || podcastDate
  const factorChain = computeFactorChainReturn({
    rawRows: Array.isArray(priceRows) ? priceRows : [],
    joinDate,
    asOfDate: b1AsOf,
    events: normalized.events,
    coverage: normalized.coverage === 'complete' ? 'complete' : 'incomplete',
  })
  const tr = reconcileTotalReturns({ adjusted, factorChain, requestedAsOf: podcastDate })

  // --- Method B2 shadow (PR-3b-2): official OHLC + official ledger, independent of
  // FinMind. Computed ONLY when both official inputs were injected; emits an
  // info-level `b2-delta-logged` recording |A − B2| in pp. NEVER upgrades confidence
  // to verified-dual (that gate is PR-3b-3) and NEVER changes the A/B1 headline. ---
  const b2 = computeB2TotalReturn({
    joinDate,
    asOfDate: adjusted.effective_date || podcastDate,
    factorEvents: officialFactorEvents?.events || [],
    eventsCoverage: officialFactorEvents?.coverage || 'incomplete',
    ohlcRows: Array.isArray(b2OhlcRows) ? b2OhlcRows : [],
    ohlcComplete: b2OhlcComplete === true,
  })
  // Bind the shadow to A's endpoint window: |A − B2| is a source-divergence signal
  // ONLY when both measured the same [start, effective] (else it's endpoint drift and
  // must NOT be logged as b2-delta-logged — Codex PR-3b-2 P1-1).
  const b2Shadow =
    officialFactorEvents == null && b2OhlcRows == null
      ? { status: 'incomparable', warning: 'crosscheck-unavailable', label: null, a_b2_delta_pp: null, b2_total_return_pct: null, b2_coverage: 'not-computed', reason_codes: ['b2:not-wired'] }
      : computeAB2ShadowDelta({
          total_return_pct: tr.total_return_pct,
          basis: tr.basis,
          start_date: adjusted.start_date,
          effective_date: adjusted.effective_date,
        }, b2)

  return {
    code: stock.code,
    name: stock.name,
    source_label: stock.primary_label || stock.source || '',
    join_date: stock.joined_date || null,
    start_date_next_trading: start_date,
    start_open,
    latest_date: latest_date ? latest_date.replace(/-/g, '') : null, // CSV uses 20260605
    latest_close_official: headlineClose,
    latest_source: officialClose != null ? officialSource || 'official' : 'FinMind',
    official_close_status: officialStatus,
    official_close_reason: officialReason,
    finmind_close_check: finmindClose,
    official_minus_finmind,
    return_pct, // LEGACY raw price return (kept for CSV backward-compat)
    // True when we couldn't compute a return — surfaced so the table never shows
    // a silent blank that looks like a real 0%.
    incomplete: start_open == null || headlineClose == null,

    // --- Total-return provenance (PR-3a) ---
    total_return_pct: tr.total_return_pct, // headline 含息總報酬 (null when pending)
    price_return_pct: tr.price_return_pct, // raw price-only return, labeled as such
    basis: tr.basis, // canonical 'total-return' semantic basis (additive to legacy return_basis)
    price_basis: tr.price_basis, // canonical 'raw' basis for price_return_pct
    return_basis: tr.return_basis, // 'adjusted-total' | 'pending'
    return_method: tr.return_method, // 'adjusted-series' | null
    confidence: tr.confidence, // 'algo-crosschecked' | 'single-source-adjusted' | null
    freshness: tr.freshness, // 'current' | 'stale' | 'pending'
    effective_as_of: tr.effective_as_of, // ISO date of the adjusted endpoint actually used
    effective_as_of_label: tr.effective_as_of_label, // render-visible 'YYYY-MM-DD(週X)'
    requested_as_of: tr.requested_as_of,
    source_vintage: tr.source_vintage, // adjusted-response anchor date (re-anchor audit)
    adjusted_start_date: tr.adjusted_start_date, // A's adjusted start date (pairs with adjusted_start_open)
    adjusted_start_open: tr.adjusted_start_open, // A's adjusted start — for adjusted→adjusted display
    adjusted_effective_close: tr.adjusted_effective_close, // A's adjusted end
    start_price_point: tr.start_price_point, // {date,value,basis:'adjusted',field:'open'}
    effective_price_point: tr.effective_price_point, // {date,value,basis:'adjusted',field:'close'}
    event_count: tr.event_count,
    crosscheck_delta_pp: tr.crosscheck_delta_pp,
    crosscheck_independence: tr.crosscheck_independence, // 'same-vendor' | null
    return_warning: tr.warning, // divergence | unavailable | endpoint/basis mismatch | null

    // --- Method B2 shadow (PR-3b-2) — INFO only, additive, never the headline ---
    b2_total_return_pct: b2.b2_total_return_pct, // official含息 total return (null when incomplete)
    b2_coverage: b2Shadow.b2_coverage, // 'complete' | 'incomplete' | 'not-computed'
    b2_event_count: b2.event_count,
    b2_basis: b2.basis,
    b2_shadow_status: b2Shadow.status,
    b2_shadow_warning: b2Shadow.warning,
    b2_shadow_label: b2Shadow.label, // 'b2-delta-logged' | null — NEVER 'verified-dual'
    a_b2_delta_pp: b2Shadow.a_b2_delta_pp, // |A − B2| in pp, for the PR-3b-3 backtest
    b2_reason_codes: b2Shadow.reason_codes,
  }
}

/**
 * Build the full reconciliation table for the universe. Async; fetchers injected
 * for testability + governed FinMind access.
 *
 * `fetchAdjustedPriceRows` + `fetchCorporateActionEvents` + `fetchParValueTable`
 * are OPTIONAL: when absent the table degrades to raw price return only (headline
 * `pending`), never fabricating a total return. The par-value table is fetched ONCE
 * per run (whole-market dataset rejects data_id) and threaded into each stock's
 * event bundle.
 *
 * @param {Array<{code:string,name:string,primary_label?:string,source?:string,joined_date?:string}>} stocks
 * @param {string} podcastDate YYYY-MM-DD
 * @param {{
 *   fetchPriceRows: (code: string, startDate: string, endDate: string) => Promise<Array<{date?:string,open?:any,close?:any}>>,
 *   fetchOfficialClose?: (code: string, podcastDate: string) => Promise<{ close: number, source: string } | null>,
 *   fetchAdjustedPriceRows?: (code: string, startDate: string, endDate: string) => Promise<Array<{date?:string,open?:any,close?:any}>>,
 *   fetchCorporateActionEvents?: (code: string, startDate: string, endDate: string, opts: { parValueTable: any }) => Promise<any>,
 *   fetchParValueTable?: (startDate: string, endDate: string) => Promise<{ rows: any[], status: string }>,
 *   fetchB2Inputs?: (stock: any, ctx: { startDate: string, podcastDate: string, joinDate: string, asOfDate: string }) => Promise<{ officialFactorEvents?: any, b2OhlcRows?: any[], b2OhlcComplete?: boolean } | null>,
 * }} deps
 */
export async function buildReturnReconciliation(stocks, podcastDate, deps) {
  const {
    fetchPriceRows,
    fetchOfficialClose,
    fetchAdjustedPriceRows,
    fetchCorporateActionEvents,
    fetchParValueTable,
    // Method B2 (PR-3b-2) — OPTIONAL: the consumer (cron) supplies the official
    // OHLC boundary + official ledger events (normalized with a CATALOG identity it
    // owns, per R12 handoff). Absent → no B2 shadow; a throw → no B2 shadow. Purely
    // additive: never affects the A/B1 headline.
    fetchB2Inputs,
  } = deps
  const joins = stocks
    .map((s) => s.joined_date)
    .filter((d) => typeof d === 'string' && d)
    .sort()
  const startDate = joins[0] || podcastDate

  // Whole-market par-value table: one fetch per run, threaded to every stock. A
  // failure yields status:'failed' so per-stock coverage becomes incomplete rather
  // than silently assuming "no par-value event".
  let parValueTable = null
  if (fetchParValueTable) {
    try {
      parValueTable = await fetchParValueTable(startDate, podcastDate)
    } catch {
      parValueTable = { rows: [], status: 'failed' }
    }
  }

  const rows = []
  for (const stock of stocks) {
    let priceRows = /** @type {Array<{date?:string,open?:any,close?:any}>} */ ([])
    try {
      priceRows = await fetchPriceRows(stock.code, startDate, podcastDate)
    } catch {
      priceRows = []
    }
    let adjRows = /** @type {Array<{date?:string,open?:any,close?:any}>} */ ([])
    if (fetchAdjustedPriceRows) {
      try {
        adjRows = await fetchAdjustedPriceRows(stock.code, startDate, podcastDate)
      } catch {
        adjRows = []
      }
    }
    let eventsBundle = null
    if (fetchCorporateActionEvents) {
      try {
        eventsBundle = await fetchCorporateActionEvents(stock.code, startDate, podcastDate, {
          parValueTable,
        })
      } catch {
        // A thrown event fetch must NOT fail open to "zero events". Synthesize an
        // explicit all-failed sourceStatus so coverage is incomplete and the row can
        // never be certified algo-crosschecked (Codex B3 / decision doc 強制接縫①).
        eventsBundle = {
          dividendResultRows: [],
          splitRows: [],
          capitalReductionRows: [],
          parValueChangeRows: [],
          sourceStatus: {
            dividendResult: 'failed',
            split: 'failed',
            capitalReduction: 'failed',
            parValueChange: 'failed',
          },
        }
      }
    }
    let officialClose = null
    let officialSource = null
    let officialStatus = 'not-requested'
    let officialReason = null
    if (fetchOfficialClose) {
      try {
        const o = await fetchOfficialClose(stock.code, podcastDate)
        officialStatus = 'absent'
        if (o && o.close != null && ['string', 'number'].includes(typeof o.close) && Number.isFinite(Number(o.close)) && Number(o.close) >= 0 && String(o.close).trim() !== '') {
          officialClose = Number(o.close)
          officialSource = o.source
          officialStatus = 'available'
        } else if (o != null) {
          officialStatus = 'unknown'
          officialReason = 'invalid-official-close'
        }
      } catch (error) {
        officialStatus = 'unknown'
        officialReason = officialCloseFailureReason(error)
      }
    }
    // Method B2 shadow inputs (PR-3b-2) — best-effort; a throw/absence yields no
    // shadow, never a fabricated B2 number.
    let b2Inputs = null
    if (fetchB2Inputs) {
      try {
        // Give the consumer the PER-STOCK window (join + as-of ceiling), not only the
        // universe-min startDate, so it can fetch the exact boundary months B2 needs
        // (Codex PR-3b-2 P1-1 fetch-contract note). asOfDate is podcastDate (the B2
        // compute later clamps to A's effective_date, which is <= podcastDate).
        b2Inputs = await fetchB2Inputs(stock, {
          startDate,
          podcastDate,
          joinDate: stock.joined_date || '',
          asOfDate: podcastDate,
        })
      } catch {
        b2Inputs = null
      }
    }
    rows.push(
      computeReturnRow(stock, priceRows, {
        podcastDate,
        officialClose,
        officialSource,
        officialStatus,
        officialReason,
        adjRows,
        eventsBundle,
        officialFactorEvents: b2Inputs?.officialFactorEvents ?? null,
        b2OhlcRows: b2Inputs?.b2OhlcRows ?? null,
        b2OhlcComplete: b2Inputs?.b2OhlcComplete === true,
      })
    )
  }
  return rows
}

/** @param {number|null} v */
function fmtPct(v) {
  return v == null ? 'n/a' : `${v > 0 ? '+' : ''}${v.toFixed(2)}%`
}

/**
 * Build the per-row 註記 (notes) cell: makes the total-return basis, staleness,
 * cross-check divergence and any pending/raw fallback render-visible — never hidden
 * only in provenance. Per decision doc: as-of must be visible next to the number.
 * @param {ReturnType<typeof computeReturnRow>} r
 */
function returnNote(r) {
  const parts = []
  if (r.return_basis === 'pending') {
    // Headline withheld: show the raw price return explicitly labeled — never as
    // if it were the total return. When even the raw window is unavailable, say so
    // rather than print an empty 價差.
    parts.push(
      r.price_return_pct != null ? `含息待補(價差 ${fmtPct(r.price_return_pct)})` : '含息待補(資料不全)'
    )
  } else {
    if (r.freshness === 'stale') parts.push('截至前一交易日')
    // Render EVERY warning enum member — a produced-but-unrendered warning leaves a
    // single-source number looking cross-checked (Codex N3).
    if (r.return_warning === 'adj-vs-reconstruct-divergence' && r.crosscheck_delta_pp != null) {
      parts.push(`⚠交叉驗算背離 Δ${r.crosscheck_delta_pp}pp`)
    } else if (r.return_warning === 'algorithm_check_unavailable') {
      parts.push('⚠交叉驗算未涵蓋')
    } else if (r.return_warning === 'crosscheck-endpoint-misalignment') {
      parts.push('⚠交叉驗算端點未對齊(僅還原單源)')
    } else if (r.return_warning === 'crosscheck-basis-mismatch') {
      parts.push('⚠交叉驗算口徑不一致(僅還原單源)')
    }
  }
  if (r.official_minus_finmind != null && r.official_minus_finmind !== 0) {
    parts.push(`官方⇄FinMind Δ${r.official_minus_finmind}`)
  }
  if (r.official_close_status === 'unknown') {
    const reason = String(r.official_close_reason || 'unknown').replace(/[\r\n]+/g, ' ').replace(/\|/g, '\\|')
    parts.push(`官方收盤來源失敗／未知（${reason}）；原始收盤來源 ${r.latest_source}`)
  } else if (r.official_close_status === 'absent') {
    parts.push(`官方表無此檔可用收盤價；原始收盤來源 ${r.latest_source}`)
  }
  return parts.join(' · ')
}

/**
 * Markdown 報酬對帳表 for research-notes.md. HEADLINE = 含息總報酬 (adjusted, method
 * A); the raw price return is shown separately and never as the headline.
 * @param {ReturnType<typeof computeReturnRow>[]} rows
 * @param {string} podcastDate
 */
export function renderReturnTableMarkdown(rows, podcastDate) {
  const body = rows
    .map((r) => {
      const asOf = r.effective_as_of_label || (r.effective_as_of ?? '—')
      const headline = r.total_return_pct != null ? fmtPct(r.total_return_pct) : '—'
      // Show the ADJUSTED start that A actually used, never the raw start_open — a
      // raw 186.55 beside an adjusted +12.42% is arithmetically impossible to a reader
      // (Codex B4). Pending rows have no adjusted endpoint → '—' (raw path lives in the
      // note, explicitly labeled 價差).
      const adjStart = r.adjusted_start_open != null ? r.adjusted_start_open : '—'
      // Pair the adjusted start VALUE with the adjusted start DATE, never the raw
      // start date (which can differ when the two series have different holes · N4).
      const startDate = r.adjusted_start_date || r.start_date_next_trading || '?'
      const note = returnNote(r)
      return `| ${r.code} | ${r.name} | ${r.join_date || '?'} | ${startDate} | ${adjStart} | ${headline} | ${asOf} | ${note || '—'} |`
    })
    .join('\n')
  return (
    `## 十檔報酬對帳(auto · as of ${podcastDate})\n\n` +
    `> 報酬 = 含息總報酬(除權息還原序列,方法 A),獨立因子鏈重建(方法 B1,同 vendor · 端點對齊才交叉驗算)驗算;還原起算/報酬同一還原尺度,不混原始價;「截至」= 實際採用的還原收盤日(當日還原價 17:30 才發,盤後 cron 用最後已發布交易日);背離 >${CROSSCHECK_WARN_PP}pp 門檻或含息待補會標註,原始價差報酬列於註記。\n\n` +
    `| 代碼 | 名稱 | 加入日 | 起算日 | 還原起算 | 含息總報酬 | 截至 | 註記 |\n` +
    `| --- | --- | --- | --- | ---: | ---: | --- | --- |\n` +
    `${body}\n`
  )
}

/**
 * CSV (same columns as the host's hand-made tracking-performance CSV).
 * @param {ReturnType<typeof computeReturnRow>[]} rows
 */
export function renderReturnTableCsv(rows) {
  // ADDITIVE schema (PR-3a): the original 12 columns are kept byte-for-byte first
  // so header-driven consumers (parseTrackingPerformanceCsv + historical CSVs) read
  // unchanged; the total-return provenance columns are appended after them.
  const legacyCols = [
    'code',
    'name',
    'source_label',
    'join_date',
    'start_date_next_trading',
    'start_open',
    'latest_date',
    'latest_close_official',
    'latest_source',
    'finmind_close_check',
    'official_minus_finmind',
    'return_pct',
  ]
  const totalReturnCols = [
    'total_return_pct',
    'price_return_pct',
    'basis',
    'price_basis',
    'return_basis',
    'return_method',
    'confidence',
    'freshness',
    'effective_as_of',
    'effective_as_of_label',
    'requested_as_of',
    'source_vintage',
    'adjusted_start_date',
    'adjusted_start_open',
    'adjusted_effective_close',
    'event_count',
    'crosscheck_delta_pp',
    'crosscheck_independence',
    'return_warning',
  ]
  const officialCols = ['official_close_status', 'official_close_reason']
  const header = [...legacyCols, ...totalReturnCols, ...officialCols].join(',')
  const csvCell = (/** @type {any} */ v) => {
    if (v == null) return ''
    // Defensive finite guard: a non-finite number (Infinity/NaN) must never be
    // serialized into a production CSV — write empty instead (Codex N7 output chain).
    if (typeof v === 'number' && !Number.isFinite(v)) return ''
    // Enforce the single-line contract the dashboard's line-based parser relies
    // on: collapse any CR/LF in a cell to a space so a quoted multi-line cell can
    // never corrupt row boundaries downstream (per 2026-06-05 views-wiring QA).
    const s = String(v).replace(/\r?\n/g, ' ')
    return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const lines = rows.map((r) =>
    [...legacyCols, ...totalReturnCols, ...officialCols].map((col) => csvCell(/** @type {any} */ (r)[col])).join(',')
  )
  return [header, ...lines].join('\n') + '\n'
}
