// @ts-check
/**
 * total-return-calc.mjs — pure total-return calculator (NO network).
 *
 * Canonical 含息總報酬 (dividend-reinvested total return) for TW stocks/ETFs,
 * per docs/decisions/2026-07-22-podcast-total-return-basis.md (三方 sign-off).
 *
 * Two methods over the SAME objective function (reinvested total return):
 *   A · computeAdjustedSeriesReturn — FinMind TaiwanStockPriceAdj two-endpoint
 *       ratio. Corporate-action-complete (除息/除權/拆分/減資 all folded by the
 *       vendor). PRIMARY.
 *   B1 · computeFactorChainReturn — raw price × Π(before/after reference factor)
 *       reconstructed from FinMind corporate-action events. Independent ALGORITHM
 *       (抓 factor 寫反 / 同日 double-count / start 邊界 / vintage scale-mix), but
 *       SAME VENDOR (FinMind can miss an event → A and B1 both wrong). Labeled
 *       crosscheck_independence='same-vendor'. The truly independent official
 *       ledger (B2) is PR-3b.
 *
 * reconcileTotalReturns folds A + B1 into a typed provenance row with SEPARATE
 * confidence (single-source-adjusted | algo-crosschecked) and freshness
 * (current | stale | pending) axes. NEVER emits 'verified-dual' (reserved PR-3b)
 * or the mixed 'stale-verified'.
 *
 * Real-data anchors (Claude+Codex live FinMind, 2024-07-01→2025-07-20; see
 * decision doc): A vs B1 reproduce to 0.00pp (0050 拆分), 0.43pp (6161 減資),
 * 0.00pp (0056 除息); 2884 玉山金 diverges 7.74pp (FinMind adj missed the 07-25
 * 除權 as a series step) → the cross-check is SUPPOSED to flag it.
 *
 * Per memory feedback_codex_forgets_tscheck_directive: @ts-check.
 * Per memory feedback_number_null_zero_trap: explicit null guards before Number().
 */

/**
 * WARN threshold for |A - B1| in percentage points. PLACEHOLDER — Codex sign-off
 * requires calibrating via a full ex-dividend-season shadow-run (PR-3b) by action
 * type; do NOT treat as production-final. Chosen loose enough to pass the observed
 * legitimate max (6161 減資 0.43pp) yet flag the real 2884 divergence (7.74pp).
 * @type {number}
 */
export const CROSSCHECK_WARN_PP = 1.0

/**
 * The corporate-action sources the B1 factor chain depends on. coverage is
 * 'complete' only when EVERY one is present and 'ok' in sourceStatus — a missing key
 * counts as not-ok so a partial event bundle can never certify a split/reduction/
 * par-value outage as "zero events" (Codex N1).
 * @type {readonly string[]}
 */
export const REQUIRED_EVENT_SOURCES = Object.freeze([
  'dividendResult',
  'split',
  'capitalReduction',
  'parValueChange',
])

/**
 * Parse a price/quantity. ONLY a real number or a numeric string is valid — reject
 * boolean, array and object, because `Number(true)===1` and `Number([1000])===1000`
 * would otherwise coerce a schema-drift field into a "valid" price and let a malformed
 * corporate-action row look complete (Codex U1 typed-row coercion).
 * @param {unknown} v @returns {number|null}
 */
export function num(v) {
  if (typeof v !== 'number' && typeof v !== 'string') return null
  if (typeof v === 'string' && v.trim() === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/**
 * Round to 2 decimals WITHOUT fabricating Infinity: `Math.round(n*100)` overflows to
 * Infinity for a finite `n` beyond ~1e306, which would wrongly null out a huge-but-
 * finite domain value. Beyond that magnitude 2-decimal rounding is meaningless, so
 * keep the original finite value; non-finite input passes through untouched (Codex N7).
 * @param {number} n @returns {number}
 */
export function round2(n) {
  if (!Number.isFinite(n)) return n
  const r = Math.round(n * 100) / 100
  return Number.isFinite(r) ? r : n
}

/**
 * Canonical financial-series basis vocabulary. Vendor/source names belong in
 * provenance, never in this semantic axis.
 */
export const FINANCIAL_SERIES_BASES = Object.freeze({
  RAW: 'raw',
  ADJUSTED: 'adjusted',
  TOTAL_RETURN: 'total-return',
})

const VALID_FINANCIAL_SERIES_BASES = new Set(Object.values(FINANCIAL_SERIES_BASES))

/**
 * @typedef {'raw'|'adjusted'|'total-return'} FinancialSeriesBasis
 * @typedef {{
 *   date: string|null,
 *   value: number|null,
 *   basis: FinancialSeriesBasis,
 *   field: 'open'|'close'|'value',
 * }} FinancialPricePoint
 */

/**
 * @param {unknown} value
 * @returns {value is FinancialSeriesBasis}
 */
function isFinancialSeriesBasis(value) {
  return (
    typeof value === 'string' &&
    VALID_FINANCIAL_SERIES_BASES.has(/** @type {FinancialSeriesBasis} */ (value))
  )
}

/**
 * Build a price point whose semantic basis cannot be omitted.
 *
 * @param {{
 *   date?: string|null,
 *   value?: unknown,
 *   basis: FinancialSeriesBasis,
 *   field?: 'open'|'close'|'value',
 * }} args
 * @returns {FinancialPricePoint}
 */
export function createFinancialPricePoint({ date = null, value = null, basis, field = 'value' }) {
  if (!VALID_FINANCIAL_SERIES_BASES.has(basis)) {
    throw new TypeError(`Unsupported financial-series basis: ${String(basis)}`)
  }
  return {
    date: typeof date === 'string' ? date : null,
    value: num(value),
    basis,
    field,
  }
}

/**
 * Compute a return only when both endpoints declare the same semantic basis.
 * A mismatch is incomparable, not a numeric return and never an implicit
 * conversion.
 *
 * @param {{
 *   startPoint?: FinancialPricePoint|null,
 *   endPoint?: FinancialPricePoint|null,
 *   resultBasis?: FinancialSeriesBasis,
 * }} args
 */
export function computeBasisMatchedReturn({
  startPoint,
  endPoint,
  resultBasis = startPoint?.basis,
}) {
  const startBasis = startPoint?.basis
  const endBasis = endPoint?.basis
  if (
    !isFinancialSeriesBasis(startBasis) ||
    !isFinancialSeriesBasis(endBasis) ||
    !isFinancialSeriesBasis(resultBasis)
  ) {
    return {
      status: 'incomparable',
      basis: null,
      input_basis: null,
      return_pct: null,
      reason: 'invalid-basis',
    }
  }
  if (startBasis !== endBasis) {
    return {
      status: 'incomparable',
      basis: null,
      input_basis: null,
      return_pct: null,
      reason: 'basis-mismatch',
    }
  }

  const startValue = num(startPoint?.value)
  const endValue = num(endPoint?.value)
  if (startValue == null || startValue <= 0 || endValue == null || endValue <= 0) {
    return {
      status: 'incomplete',
      basis: resultBasis,
      input_basis: startBasis,
      return_pct: null,
      reason: 'invalid-endpoint',
    }
  }

  const rawReturn = round2(((endValue - startValue) / startValue) * 100)
  if (!Number.isFinite(rawReturn)) {
    return {
      status: 'incomplete',
      basis: resultBasis,
      input_basis: startBasis,
      return_pct: null,
      reason: 'non-finite-return',
    }
  }

  return {
    status: 'ok',
    basis: resultBasis,
    input_basis: startBasis,
    return_pct: rawReturn,
    reason: null,
  }
}

/**
 * True only for a real Gregorian YYYY-MM-DD (calendar round-trip), so a shape-valid but
 * non-existent date like 2025-02-31 is rejected rather than treated as a real event
 * date (Codex U1).
 * @param {unknown} iso @returns {boolean}
 */
export function isValidCalendarDate(iso) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false
  const [y, m, d] = iso.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

const WEEKDAY_ZH = ['日', '一', '二', '三', '四', '五', '六']

/**
 * Format an ISO date as `YYYY-MM-DD(週X)` for render-visible as-of labels
 * (Codex acceptance criterion — full Western year + weekday, never hidden only in
 * JSON provenance). Returns null for a malformed date rather than a bad label.
 * @param {string|null|undefined} iso
 * @returns {string|null}
 */
export function formatAsOfLabel(iso) {
  if (!isValidCalendarDate(iso)) return null
  // Parse as UTC noon to avoid any TZ date-shift; weekday is date-only.
  const ms = Date.parse(`${iso}T12:00:00Z`)
  if (!Number.isFinite(ms)) return null
  const d = new Date(ms)
  return `${iso}(週${WEEKDAY_ZH[d.getUTCDay()]})`
}

/**
 * Sort rows ascending by ISO date string, keeping only rows with a string date.
 * @template {{date?: string}} T
 * @param {T[]} rows
 * @returns {T[]}
 */
function sortedByDate(rows) {
  return [...(Array.isArray(rows) ? rows : [])]
    .filter((r) => r && typeof r.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date))
    .sort((a, b) => ((a.date ?? '') < (b.date ?? '') ? -1 : (a.date ?? '') > (b.date ?? '') ? 1 : 0))
}

/**
 * Pick the start endpoint (open on the first trading row strictly after joinDate;
 * or the first row when no joinDate) and the effective endpoint (last row on/before
 * asOfDate). FinMind returns trading-day rows only, so no holiday calendar needed.
 *
 * IMPORTANT (same-vintage invariant): pass rows from a SINGLE API response so
 * start and effective share one adjustment vintage. Splicing a cached start with a
 * freshly-anchored end produces a scale-mixed false return.
 *
 * @param {Array<{date?: string, open?: any, close?: any}>} rows
 * @param {string} joinDate YYYY-MM-DD ('' → use first row)
 * @param {string} asOfDate YYYY-MM-DD
 */
export function pickEndpoints(rows, joinDate, asOfDate) {
  const sorted = sortedByDate(rows)
  const startRow = joinDate ? sorted.find((r) => /** @type {string} */ (r.date) > joinDate) : sorted[0]
  const upto = sorted.filter((r) => /** @type {string} */ (r.date) <= asOfDate)
  const effRow = upto.length ? upto[upto.length - 1] : null
  return {
    start_date: startRow?.date ?? null,
    start_open: num(startRow?.open),
    effective_date: effRow?.date ?? null,
    effective_close: num(effRow?.close),
  }
}

/**
 * Method A — adjusted-series two-endpoint total return. PRIMARY.
 *
 * @param {{ adjRows: Array<{date?:string,open?:any,close?:any}>, joinDate: string, asOfDate: string }} args
 */
export function computeAdjustedSeriesReturn({ adjRows, joinDate, asOfDate }) {
  const rows = sortedByDate(Array.isArray(adjRows) ? adjRows : [])
  const { start_date, start_open, effective_date, effective_close } = pickEndpoints(
    rows,
    joinDate || '',
    asOfDate
  )
  const start_point = createFinancialPricePoint({
    date: start_date,
    value: start_open,
    basis: FINANCIAL_SERIES_BASES.ADJUSTED,
    field: 'open',
  })
  const effective_point = createFinancialPricePoint({
    date: effective_date,
    value: effective_close,
    basis: FINANCIAL_SERIES_BASES.ADJUSTED,
    field: 'close',
  })
  const computed = computeBasisMatchedReturn({
    startPoint: start_point,
    endPoint: effective_point,
    resultBasis: FINANCIAL_SERIES_BASES.TOTAL_RETURN,
  })
  // source_vintage = the newest date in this adjusted response = the back-adjust
  // ANCHOR. It changes whenever FinMind re-anchors (a new corporate action), so a
  // downstream revision audit can tell "same window, different vintage" from a real
  // number change. Per decision doc provenance requirement.
  const source_vintage = rows.length ? /** @type {string} */ (rows[rows.length - 1].date) : null
  return {
    method: 'adjusted-series',
    basis: FINANCIAL_SERIES_BASES.TOTAL_RETURN,
    input_basis: FINANCIAL_SERIES_BASES.ADJUSTED,
    start_date,
    start_open,
    effective_date,
    effective_close,
    start_point,
    effective_point,
    source_vintage,
    total_return_pct: computed.return_pct,
    incomplete: computed.status !== 'ok',
  }
}

/**
 * Normalize FinMind corporate-action rows into a single typed event stream with a
 * multiplicative price factor per ex-date. Factor = post-event reference price /
 * pre-event price; it folds BOTH cash and stock components (reference price already
 * nets them). Dedup key = `${date}|${kind}` (same-day compound events across
 * datasets are kept distinct by kind; a duplicate date+kind is collapsed to one).
 *
 * A `coverage` flag reports whether any event SOURCE failed to fetch: a genuine
 * empty result (source ok, 0 rows) is `complete` (no events); a failed fetch is
 * `incomplete` → downstream must emit algorithm_check_unavailable, NOT assume 0
 * events (Codex 強制接縫①).
 *
 * @param {{
 *   dividendResultRows?: any[],
 *   splitRows?: any[],
 *   capitalReductionRows?: any[],
 *   parValueChangeRows?: any[],
 *   sourceStatus?: { dividendResult?: string, split?: string, capitalReduction?: string, parValueChange?: string },
 * }} args
 */
export function normalizeCorporateActions({
  dividendResultRows = [],
  splitRows = [],
  capitalReductionRows = [],
  parValueChangeRows = [],
  sourceStatus = {},
} = {}) {
  /** @type {Array<{date:string, kind:string, factor:number, before:number, reference:number, source:string}>} */
  const events = []
  /** @param {any} date @param {string} kind @param {any} before @param {any} reference @param {string} source */
  const push = (date, kind, before, reference, source) => {
    const b = num(before)
    const r = num(reference)
    if (!isValidCalendarDate(date)) return false
    // Both pre- and post-event reference prices must be strictly positive (Codex N7);
    // a non-positive factor endpoint is schema drift, not a valid corporate action.
    if (b == null || b <= 0 || r == null || r <= 0) return false
    events.push({ date, kind, factor: r / b, before: b, reference: r, source })
    return true
  }

  // A row that carries a date but fails to normalize is schema drift on a REAL event
  // (e.g. before_price='schema-drift'), not a benign empty result — degrade that
  // source's coverage so a malformed-but-present event is never silently dropped and
  // certified as "zero events, fully covered" (Codex U1). A row with no date at all is
  // treated as a non-event and skipped without degrading coverage.
  const malformedSources = new Set()
  /**
   * @param {any[]} rows
   * @param {string} source
   * @param {(row:any)=>[any,string,any,any]} pick  // [date, kind, before, reference]
   */
  const consume = (rows, source, pick) => {
    // A legitimate "no events" result is an EMPTY array. Any element that is present
    // but cannot be normalized (missing/bad date, null/`{}` shape, non-positive or
    // unparseable prices) is schema drift on a real corporate-action row and degrades
    // this source's coverage — never silently dropped (Codex U1). Do NOT gate on
    // row.date, or a date-less malformed row leaks through as "zero events".
    if (!Array.isArray(rows)) return
    for (const row of rows) {
      const [date, kind, before, reference] = pick(row)
      const ok = push(date, kind, before, reference, source)
      if (!ok) malformedSources.add(source)
    }
  }
  // TaiwanStockDividendResult: before_price → after_price(=reference) folds cash +
  // stock dividend. `stock_or_cache_dividend` is '息'/'權'/'權息'.
  consume(dividendResultRows, 'dividendResult', (row) => [
    row?.date,
    `div:${row?.stock_or_cache_dividend || '息'}`,
    row?.before_price,
    row?.after_price,
  ])
  // TaiwanStockSplitPrice: before_price → after_price (分割/併股).
  consume(splitRows, 'split', (row) => [row?.date, 'split', row?.before_price, row?.after_price])
  // TaiwanStockCapitalReductionReferencePrice: last close → post-reduction ref.
  consume(capitalReductionRows, 'capitalReduction', (row) => [
    row?.date,
    'capitalReduction',
    row?.ClosingPriceonTheLastTradingDay,
    row?.PostReductionReferencePrice,
  ])
  // TaiwanStockParValueChange: before_price → after_price when present.
  consume(parValueChangeRows, 'parValueChange', (row) => [
    row?.date,
    'parValueChange',
    row?.before_price,
    row?.after_price,
  ])

  // Dedup by ECONOMIC IDENTITY (date + before + after), NOT date+kind. FinMind's
  // TaiwanStockSplitPrice re-reports 面額變更 (par-value) events that also appear in
  // TaiwanStockParValueChange; with a date+kind key those two rows survive as
  // separate 'split' and 'parValueChange' events and the SAME price factor is
  // multiplied twice (e.g. 6763 2024-09-09 491→49.1 → 0.1×0.1). Collapsing on the
  // (date, before, after) signature counts each real action exactly once regardless
  // of how many datasets report it. (Genuinely distinct same-day events — e.g. a
  // dividend vs a split — have different before/after and are kept.)
  // Overflow-safe signature: Math.round(n*1e6) overflows to Infinity for a huge finite
  // n, which would collapse two DISTINCT huge events into one. Keep the finite value.
  const sig = (/** @type {number} */ n) => {
    const r = Math.round(n * 1e6) / 1e6
    return Number.isFinite(r) ? r : n
  }
  const seen = new Set()
  const deduped = []
  for (const e of events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
    const k = `${e.date}|${sig(e.before)}|${sig(e.reference)}`
    if (seen.has(k)) continue
    seen.add(k)
    deduped.push(e)
  }

  // coverage: EVERY corporate-action source the factor chain depends on must be
  // present AND 'ok'. A MISSING key is NOT "ok" — a partial bundle (e.g. only
  // { dividendResult: 'ok' }) must not certify a split/reduction/par-value outage as
  // "zero events" and let reconcile issue algo-crosschecked (Codex N1, a deeper case
  // of B3). Any absent or non-ok required source degrades coverage to incomplete.
  // A source is degraded if its HTTP status is not 'ok' OR it returned a malformed
  // (schema-drift) row (Codex U1).
  const missingOrFailed = REQUIRED_EVENT_SOURCES.filter(
    (key) => sourceStatus[/** @type {keyof typeof sourceStatus} */ (key)] !== 'ok' || malformedSources.has(key)
  )
  return {
    events: deduped,
    coverage: missingOrFailed.length === 0 ? 'complete' : 'incomplete',
    failed_sources: missingOrFailed,
  }
}

/**
 * Method B1 — factor-chain reconstruction total return (independent ALGORITHM,
 * same VENDOR). adjStartEquiv = raw_start_open × Π factor(events strictly after
 * start_date and on/before effective_date); return = raw_effective_close /
 * adjStartEquiv - 1.
 *
 * Events on start_date itself are EXCLUDED: the start-day open already reflects
 * that day's ex-adjustment, so re-applying its factor would double-count (Codex).
 *
 * @param {{
 *   rawRows: Array<{date?:string,open?:any,close?:any}>,
 *   joinDate: string,
 *   asOfDate: string,
 *   events: Array<{date:string, factor:number}>,
 *   coverage?: 'complete'|'incomplete',
 * }} args
 */
export function computeFactorChainReturn({ rawRows, joinDate, asOfDate, events = [], coverage = 'complete' }) {
  const { start_date, start_open, effective_date, effective_close } = pickEndpoints(
    rawRows,
    joinDate || '',
    asOfDate
  )
  const rawStartPoint = createFinancialPricePoint({
    date: start_date,
    value: start_open,
    basis: FINANCIAL_SERIES_BASES.RAW,
    field: 'open',
  })
  const rawEffectivePoint = createFinancialPricePoint({
    date: effective_date,
    value: effective_close,
    basis: FINANCIAL_SERIES_BASES.RAW,
    field: 'close',
  })
  const rawPriceReturn = computeBasisMatchedReturn({
    startPoint: rawStartPoint,
    endPoint: rawEffectivePoint,
    resultBasis: FINANCIAL_SERIES_BASES.RAW,
  })
  const priceOk = rawPriceReturn.status === 'ok'
  const price_return_pct = rawPriceReturn.return_pct

  if (!priceOk || start_date == null || effective_date == null) {
    return {
      method: 'factor-chain',
      basis: FINANCIAL_SERIES_BASES.TOTAL_RETURN,
      price_basis: FINANCIAL_SERIES_BASES.RAW,
      total_return_pct: null,
      price_return_pct,
      factor_product: null,
      event_count: 0,
      start_date,
      effective_date,
      coverage,
      incomplete: true,
    }
  }

  const windowEvents = (Array.isArray(events) ? events : []).filter(
    (e) => e && typeof e.date === 'string' && e.date > start_date && e.date <= effective_date
  )
  let factorProduct = 1
  for (const e of windowEvents) {
    const f = num(e.factor)
    // Each factor must be finite + positive, and the running product must stay finite
    // + positive — a chain of huge factors can overflow to Infinity (Codex N7).
    if (f == null || f <= 0 || !Number.isFinite(f)) {
      // An unusable factor makes the reconstruction unreliable for this window.
      return {
        method: 'factor-chain',
        basis: FINANCIAL_SERIES_BASES.TOTAL_RETURN,
        price_basis: FINANCIAL_SERIES_BASES.RAW,
        total_return_pct: null,
        price_return_pct,
        factor_product: null,
        event_count: windowEvents.length,
        start_date,
        effective_date,
        coverage: 'incomplete',
        incomplete: true,
      }
    }
    factorProduct *= f
  }
  const adjStartEquiv = /** @type {number} */ (start_open) * factorProduct
  const totalReturn = computeBasisMatchedReturn({
    startPoint: createFinancialPricePoint({
      date: start_date,
      value:
        Number.isFinite(factorProduct) && factorProduct > 0 && Number.isFinite(adjStartEquiv)
          ? adjStartEquiv
          : null,
      basis: FINANCIAL_SERIES_BASES.TOTAL_RETURN,
      field: 'open',
    }),
    endPoint: createFinancialPricePoint({
      date: effective_date,
      value: effective_close,
      basis: FINANCIAL_SERIES_BASES.TOTAL_RETURN,
      field: 'close',
    }),
    resultBasis: FINANCIAL_SERIES_BASES.TOTAL_RETURN,
  })
  const total = totalReturn.return_pct
  return {
    method: 'factor-chain',
    basis: FINANCIAL_SERIES_BASES.TOTAL_RETURN,
    price_basis: FINANCIAL_SERIES_BASES.RAW,
    total_return_pct: total,
    price_return_pct,
    // Invariant: a usable factor product is finite AND > 0. An underflow to 0 is not a
    // valid provenance value (Codex N7).
    factor_product: Number.isFinite(factorProduct) && factorProduct > 0 ? factorProduct : null,
    event_count: windowEvents.length,
    start_date,
    effective_date,
    coverage,
    incomplete: total == null,
  }
}

/**
 * Reconcile A (primary) + B1 (algorithm oracle) into typed provenance with
 * SEPARATE confidence and freshness axes.
 *
 *  confidence: 'algo-crosschecked'      A + B1 both present, coverage complete
 *              'single-source-adjusted'  A present, B1 absent/coverage incomplete
 *              null                      A absent (no headline total return)
 *  freshness:  'current'  effective_date === requestedAsOf
 *              'stale'    effective_date < requestedAsOf (T-prev adjusted)
 *              'pending'  A absent (headline withheld; price_return shown separately)
 *
 * NEVER 'verified-dual' (reserved PR-3b B2) or 'stale-verified' (mixed axes).
 *
 * @param {{
 *   adjusted: ReturnType<typeof computeAdjustedSeriesReturn>,
 *   factorChain: ReturnType<typeof computeFactorChainReturn>,
 *   requestedAsOf: string,
 *   warnPp?: number,
 * }} args
 */
export function reconcileTotalReturns({ adjusted, factorChain, requestedAsOf, warnPp = CROSSCHECK_WARN_PP }) {
  // Defense-in-depth finite guard (Codex N7): even though A/B1 already null out a
  // non-finite result, never treat an Infinity/NaN total as a usable headline or
  // cross-check input here.
  const aOk =
    adjusted &&
    adjusted.basis === FINANCIAL_SERIES_BASES.TOTAL_RETURN &&
    !adjusted.incomplete &&
    adjusted.total_return_pct != null &&
    Number.isFinite(adjusted.total_return_pct)
  const bValueComputed =
    factorChain &&
    !factorChain.incomplete &&
    factorChain.total_return_pct != null &&
    Number.isFinite(factorChain.total_return_pct) &&
    factorChain.coverage === 'complete'
  const bComputed =
    bValueComputed &&
    factorChain.basis === FINANCIAL_SERIES_BASES.TOTAL_RETURN &&
    factorChain.basis === adjusted?.basis
  const crosscheckBasisMismatch = aOk && bValueComputed && factorChain.basis !== adjusted.basis

  // ENDPOINT ALIGNMENT (Codex blocker B2): A and B1 must cover the EXACT same window
  // before a cross-check means anything. At the 16:00 cron raw (B1) publishes 15:30
  // but adjusted (A) not until 17:30, so B1's own last row can be T0 while A ends
  // T-1 — comparing them yields a fabricated divergence, and a T0 action could enter
  // B1 but not A. Only accept the cross-check when both endpoints match exactly.
  const endpointsMatch =
    aOk &&
    bComputed &&
    adjusted.start_date != null &&
    adjusted.start_date === factorChain.start_date &&
    adjusted.effective_date != null &&
    adjusted.effective_date === factorChain.effective_date
  const bOk = bComputed && endpointsMatch

  const effective = aOk ? adjusted.effective_date : null
  let freshness
  if (!aOk) freshness = 'pending'
  else if (effective === requestedAsOf) freshness = 'current'
  else freshness = 'stale'

  let confidence = null
  let crosscheck_delta_pp = null
  let crosscheck_independence = null
  let warning = null

  // Compute the cross-check delta BEFORE granting any confidence: a huge (but finite)
  // A−B1 can still overflow the subtraction/round to non-finite, and a cross-check that
  // cannot be completed must NOT be reported as algo-crosschecked (Codex N7 ordering).
  let delta = null
  if (aOk && bOk) {
    const d = round2(
      Math.abs(/** @type {number} */ (adjusted.total_return_pct) - /** @type {number} */ (factorChain.total_return_pct))
    )
    delta = Number.isFinite(d) ? d : null
  }

  if (aOk && bOk && delta != null) {
    confidence = 'algo-crosschecked'
    crosscheck_independence = 'same-vendor'
    crosscheck_delta_pp = delta
    if (delta > warnPp) warning = 'adj-vs-reconstruct-divergence'
  } else if (aOk) {
    confidence = 'single-source-adjusted'
    // A non-finite delta means the cross-check could not complete → treat like an
    // unavailable algorithm check rather than a silent clean number.
    if (bOk && delta == null) {
      warning = 'algorithm_check_unavailable'
    }
    // B1 unavailable for the cross-check. ALWAYS surface a reason (Codex N2: an
    // incomplete raw/B1 window with complete event coverage must still warn):
    if (factorChain && factorChain.coverage === 'incomplete') {
      warning = 'algorithm_check_unavailable' // an event source failed/missing
    } else if (!bComputed) {
      warning = crosscheckBasisMismatch
        ? 'crosscheck-basis-mismatch'
        : 'algorithm_check_unavailable' // B1 could not compute (raw window hole)
    } else if (!endpointsMatch) {
      warning = 'crosscheck-endpoint-misalignment' // A/B1 endpoints differ
    }
  }

  return {
    // Headline total return: only when A is present. Never fall back to raw here —
    // raw price return is exposed as a SEPARATE labeled column, never as total return.
    total_return_pct: aOk ? adjusted.total_return_pct : null,
    price_return_pct: factorChain ? factorChain.price_return_pct : null,
    basis: FINANCIAL_SERIES_BASES.TOTAL_RETURN,
    price_basis: FINANCIAL_SERIES_BASES.RAW,
    return_basis: aOk ? 'adjusted-total' : 'pending',
    return_method: aOk ? 'adjusted-series' : null,
    confidence,
    freshness,
    effective_as_of: effective,
    requested_as_of: requestedAsOf,
    effective_as_of_label: formatAsOfLabel(effective),
    source_vintage: aOk ? adjusted.source_vintage ?? null : null,
    // Adjusted endpoints — so presentation shows an adjusted→adjusted path and never
    // mixes a raw start_open with an adjusted return (Codex B4), nor an adjusted start
    // VALUE beside a raw start DATE when the two series have different holes (Codex N4).
    adjusted_start_date: aOk ? adjusted.start_date : null,
    adjusted_start_open: aOk ? adjusted.start_open : null,
    adjusted_effective_close: aOk ? adjusted.effective_close : null,
    start_price_point: adjusted?.start_point ?? null,
    effective_price_point: adjusted?.effective_point ?? null,
    event_count: factorChain ? factorChain.event_count : 0,
    crosscheck_delta_pp,
    crosscheck_independence,
    warning,
  }
}
