// @ts-check
// PR-3b-2 — Method B2 total return + A-vs-B2 shadow delta.
//
// Combines the two independent OFFICIAL inputs into a B2 total return:
//   • official corporate-action events (PR-3b-1 `toFactorEvents(normalizeResult)`)
//   • official daily-OHLC boundary rows (PR-3b-2 `fetchOfficialOhlcBoundary`)
// via the shared PR-3a `computeFactorChainReturn`. B2 is a truly independent
// transport/transform from FinMind Method A/B1, so A-vs-B2 is a real cross-source
// check — but PR-3b-2 emits ONLY an info-level `b2-delta-logged` shadow record,
// NEVER a `verified-dual` confidence (that gate is PR-3b-3, after a shadow backtest
// sets the per-action-type threshold). Everything fails CLOSED: any incomplete
// input → `b2_coverage:'incomplete'`, `b2_total_return_pct:null`, no delta.

import {
  FINANCIAL_SERIES_BASES,
  computeFactorChainReturn,
  round2,
} from './total-return-calc.mjs'

/**
 * @typedef {Object} B2Result
 * @property {number|null} b2_total_return_pct  含息總報酬 (%), null when not computable
 * @property {'total-return'} basis
 * @property {'complete'|'incomplete'} b2_coverage
 * @property {number|null} factor_product
 * @property {number} event_count
 * @property {string|null} start_date
 * @property {string|null} effective_date
 * @property {string[]} reason_codes
 */

/**
 * Compute the B2 total return from official events + official OHLC boundary.
 * `eventsCoverage` is the certificate coverage from PR-3b-1 (`toFactorEvents`'s
 * `coverage`); `ohlcComplete` is the boundary completeness from PR-3b-2. B2 is
 * `complete` ONLY when BOTH are — otherwise the number is withheld (null), never
 * guessed.
 *
 * @param {{
 *   joinDate?: string,
 *   asOfDate?: string,
 *   factorEvents?: Array<{date:string, factor:number}>,
 *   eventsCoverage?: 'complete'|'incomplete',
 *   ohlcRows?: ReadonlyArray<{date:string, open:number, close:number}>,
 *   ohlcComplete?: boolean,
 * }} args
 * @returns {B2Result}
 */
export function computeB2TotalReturn({
  joinDate = '',
  asOfDate = '',
  factorEvents = [],
  eventsCoverage = 'incomplete',
  ohlcRows = [],
  ohlcComplete = false,
} = {}) {
  /** @type {string[]} */
  const reasonCodes = []
  if (eventsCoverage !== 'complete') reasonCodes.push('b2:events-incomplete')
  if (ohlcComplete !== true) reasonCodes.push('b2:ohlc-incomplete')
  const inputsOk = eventsCoverage === 'complete' && ohlcComplete === true

  // The factor chain treats coverage='incomplete' as a signal to withhold; pass the
  // combined B2 coverage so a partial input can never surface as a trusted number.
  const chain = computeFactorChainReturn({
    rawRows: Array.isArray(ohlcRows) ? ohlcRows : [],
    joinDate,
    asOfDate,
    events: Array.isArray(factorEvents) ? factorEvents : [],
    coverage: inputsOk ? 'complete' : 'incomplete',
  })

  // Endpoint-window invariant (Codex PR-3b-2 P1-2): a proven B2 number needs a real
  // ordered window. `pickEndpoints` can return start > effective (same-month join/
  // as-of, or a first-post-join row that lands AFTER asOfDate) — that is an invalid
  // window, never a return. `effective_date` is already <= asOfDate by construction,
  // so `start_date <= effective_date` also enforces start <= asOfDate.
  const startEndValid =
    chain.start_date != null && chain.effective_date != null && chain.start_date <= chain.effective_date
  const numberOk = chain.total_return_pct != null && Number.isFinite(chain.total_return_pct)
  // Only add a chain-side reason when the inputs themselves were complete — otherwise
  // the events/ohlc reasons already explain the withholding. Base it on the ACTUAL
  // number/window (not chain.coverage, which merely echoes the input coverage and
  // stays 'complete' even when the endpoints are absent — Codex PR-3b-2 H-f).
  if (inputsOk && !startEndValid) reasonCodes.push('b2:endpoint-window-invalid')
  else if (inputsOk && !numberOk) reasonCodes.push('b2:chain-incomplete')

  const complete = inputsOk && startEndValid && numberOk
  return {
    b2_total_return_pct: complete ? chain.total_return_pct : null,
    basis: FINANCIAL_SERIES_BASES.TOTAL_RETURN,
    b2_coverage: complete ? 'complete' : 'incomplete',
    factor_product: complete ? chain.factor_product : null,
    event_count: chain.event_count ?? 0,
    start_date: chain.start_date ?? null,
    effective_date: chain.effective_date ?? null,
    reason_codes: reasonCodes,
  }
}

/**
 * Shadow-log the A-vs-B2 delta. Emits an INFO label `b2-delta-logged` (never
 * verified-dual): the delta in percentage points is recorded for the PR-3b-3
 * backtest, and the confidence is NOT upgraded here.
 *
 * WINDOW BINDING (Codex PR-3b-2 P1-1): |A − B2| is only a real source-divergence
 * signal when A and B2 measured the SAME window. If A ran 06-26→07-05 and B2 ran
 * 06-27→07-04, the delta is endpoint drift, NOT a return disagreement — logging it
 * as `b2-delta-logged` would poison the PR-3b-3 backtest (decision doc:28,33). So the
 * label + delta are withheld unless A and B2 share EXACTLY the same start/effective
 * dates. Also requires BOTH A and B2 to have produced a finite total return.
 *
 * @param {{
 *   total_return_pct?: number|null,
 *   basis?: string|null,
 *   start_date?: string|null,
 *   effective_date?: string|null,
 * }|null|undefined} a Method A headline + provenance
 * @param {B2Result} b2
 * @returns {{
 *   status: 'ok'|'incomparable',
 *   warning: string|null,
 *   label: string|null,
 *   a_b2_delta_pp: number|null,
 *   b2_total_return_pct: number|null,
 *   b2_coverage: string,
 *   reason_codes: string[],
 * }}
 */
export function computeAB2ShadowDelta(a, b2) {
  const basisAligned =
    a?.basis === FINANCIAL_SERIES_BASES.TOTAL_RETURN &&
    b2?.basis === FINANCIAL_SERIES_BASES.TOTAL_RETURN &&
    a.basis === b2.basis
  if (!basisAligned) {
    return {
      status: 'incomparable',
      warning: 'crosscheck-basis-mismatch',
      label: null,
      a_b2_delta_pp: null,
      b2_total_return_pct: b2?.b2_total_return_pct ?? null,
      b2_coverage: b2?.b2_coverage ?? 'incomplete',
      reason_codes: ['b2:basis-mismatch'],
    }
  }

  const aTotalReturnPct = a?.total_return_pct
  const aOk = typeof aTotalReturnPct === 'number' && Number.isFinite(aTotalReturnPct)
  const b2Ok = b2 && b2.b2_coverage === 'complete' && typeof b2.b2_total_return_pct === 'number' && Number.isFinite(b2.b2_total_return_pct)
  const aStart = a?.start_date ?? null
  const aEff = a?.effective_date ?? null
  const windowAligned =
    aStart != null && aEff != null && b2?.start_date != null && b2?.effective_date != null &&
    aStart === b2.start_date && aEff === b2.effective_date
  if (!aOk || !b2Ok || !windowAligned) {
    // Prefer the most specific reason: a withheld B2 carries its own codes; an
    // aligned-but-mismatched window is the endpoint-drift guard; else A is missing.
    const reasonCodes = !b2Ok
      ? (b2?.reason_codes ?? ['b2:not-computed'])
      : !windowAligned
        ? ['b2:endpoint-misaligned']
        : ['b2:a-missing']
    return {
      status: 'incomparable',
      warning: !windowAligned && b2Ok ? 'crosscheck-endpoint-misalignment' : 'crosscheck-unavailable',
      label: null,
      a_b2_delta_pp: null,
      b2_total_return_pct: b2?.b2_total_return_pct ?? null,
      b2_coverage: b2?.b2_coverage ?? 'incomplete',
      reason_codes: reasonCodes,
    }
  }
  const delta = round2(Math.abs(/** @type {number} */ (aTotalReturnPct) - /** @type {number} */ (b2.b2_total_return_pct)))
  // INFO ONLY — PR-3b-2 records the delta; PR-3b-3 decides verified-dual from a
  // shadow backtest. Never emit verified-dual here.
  return {
    status: 'ok',
    warning: null,
    label: 'b2-delta-logged',
    a_b2_delta_pp: delta,
    b2_total_return_pct: b2.b2_total_return_pct,
    b2_coverage: 'complete',
    reason_codes: [],
  }
}
