// @ts-check
import { POST_CLOSE_SYNC_MINUTES } from '../constants.js'
import { normalizeTradingDayKey } from './datetime.js'
import { hasDayQuote, isCashHolding } from './dayValuation.js'
import { getHoldingDisplayMetric, isMissingPriceLike } from './holdingDisplayMetrics.js'
import { roundReturnPctForThreshold } from './holdingMath.js'
import { isTradingDay } from './market.js'
import { toNullableNumber } from './numericUtils.js'

/**
 * Stop-loss severity ladder — the single source of truth so the glance header sentence,
 * the holdings card tag, and (future) the action rail / daily composer / near-stop filter
 * never disagree about whether the SAME holding has hit its stop-loss on the SAME page.
 *
 * Dogfood F2 root cause: before G2 the header (`resolveDangerHolding`) fired ONLY on an
 * explicit `signal` of cut/danger and ignored the drawdown %, while the card
 * (`getHoldingSignalTag`) fired ONLY on pct<=-12 and ignored the signal. So a -15% holding
 * with no cut signal showed a 停損 card yet the header said "還沒有觸發停損", and a cut-signalled
 * holding at -5% did the reverse. Routing both consumers through this contract removes the
 * contradiction: `triggered` means signal cut/danger OR pct<=-12, computed from one place.
 *
 * The `near`/`watch` bands give the other three consumers (holdingsActionRail pct<=-10,
 * dailyReportComposer pct<=-8, holdingsFilters near-stop) a documented home to migrate onto
 * in a follow-up PR without re-deriving thresholds. This PR only rewires header + card.
 */
export const STOP_LOSS_LEVELS = Object.freeze({
  none: 'none',
  watch: 'watch',
  near: 'near',
  triggered: 'triggered',
})

const LEVEL_RANK = Object.freeze({ none: 0, watch: 1, near: 2, triggered: 3 })

// Thresholds carry their authority so a future migration can trace where each number came from.
export const STOP_LOSS_DRAWDOWN_THRESHOLD_PCT = 12 // 停損 — authority: HoldingsTable getHoldingSignalTag
export const STOP_LOSS_RULE_LABEL = `從買進跌 ${STOP_LOSS_DRAWDOWN_THRESHOLD_PCT}% 以上`
const TRIGGERED_DRAWDOWN_PCT = -STOP_LOSS_DRAWDOWN_THRESHOLD_PCT // 停損 — authority: HoldingsTable getHoldingSignalTag
const NEAR_DRAWDOWN_PCT = -10 // 接近停損 — authority: holdingsActionRail risk item
const WATCH_DRAWDOWN_PCT = -6 // 驗證 — authority: HoldingsTable getHoldingSignalTag

function normalizeSignal(holding) {
  return String(holding?.signal || holding?.signalType || holding?.tone || '')
    .trim()
    .toLowerCase()
}

/**
 * Return true ONLY when today is a trading day, the Taipei wall clock is at or past
 * `POST_CLOSE_SYNC_MINUTES` (13:35), and zero active non-cash holdings carry a quote from today.
 * Before 13:35, on weekends, and on market holidays stop-loss evaluates against the latest close.
 *
 * @param {{ clock?: { marketDate?: string | null, minutes?: number | null } | null, holdings?: any[], quoteDay?: string | null }} [input]
 * @returns {boolean}
 */
export function areAllStopLossQuotesStale({ clock = null, holdings = [], quoteDay = null } = {}) {
  const clockDay = normalizeTradingDayKey(clock?.marketDate)
  const clockMinutes = toNullableNumber(clock?.minutes)
  if (!clockDay || !isTradingDay(clockDay)) return false
  if (clockMinutes == null || clockMinutes < POST_CLOSE_SYNC_MINUTES) return false

  const activeRows = (Array.isArray(holdings) ? holdings : []).filter((holding) => {
    const qty = toNullableNumber(holding?.qty)
    return (qty == null || qty > 0) && !isCashHolding(holding)
  })
  if (activeRows.length === 0) {
    const resolvedDay = normalizeTradingDayKey(quoteDay)
    return Boolean(resolvedDay && resolvedDay < clockDay)
  }

  const hasAnyTodayQuote = activeRows.some((holding) => {
    if (isMissingPriceLike(holding) || !hasDayQuote(holding)) return false
    const rowDay = normalizeTradingDayKey(holding?.dayQuote?.day || holding?.asOf)
    return rowDay === clockDay
  })
  return !hasAnyTodayQuote
}

/**
 * Resolve one holding's stop-loss severity from a single, shared rule set.
 * @param {any} holding
 * @param {{ pct?: number | null, allQuotesStale?: boolean }} [options] optional pre-computed display pct (else derived)
 * @returns {{ level: 'none' | 'watch' | 'near' | 'triggered', pct: number | null, reasons: string[] }}
 */
export function resolveStopLossState(holding = {}, options = {}) {
  // C1: a missing-price holding carries a fabricated pct (-100); its price is unknown, not
  // crashing — never derive a stop-loss from it. See project_c1_missing_price_consumer_honesty.
  if (options?.allQuotesStale || isMissingPriceLike(holding) || !hasDayQuote(holding)) {
    return { level: STOP_LOSS_LEVELS.none, pct: null, reasons: [] }
  }

  const signal = normalizeSignal(holding)
  const displayMetric = options?.pct != null ? null : getHoldingDisplayMetric(holding)
  const rawPct = options?.pct != null ? Number(options.pct) : displayMetric.pct
  const pct = Number.isFinite(rawPct) ? rawPct : null
  const thresholdPct =
    options?.pct != null ? roundReturnPctForThreshold(pct) : displayMetric.thresholdPct
  const reasons = []
  let level = STOP_LOSS_LEVELS.none
  const bump = (next, reason) => {
    reasons.push(reason)
    if (LEVEL_RANK[next] > LEVEL_RANK[level]) level = next
  }

  if (signal === 'cut' || signal === 'danger') bump(STOP_LOSS_LEVELS.triggered, 'signal')
  if (thresholdPct != null) {
    if (thresholdPct <= TRIGGERED_DRAWDOWN_PCT)
      bump(STOP_LOSS_LEVELS.triggered, `drawdown<=${TRIGGERED_DRAWDOWN_PCT}`)
    else if (thresholdPct <= NEAR_DRAWDOWN_PCT)
      bump(STOP_LOSS_LEVELS.near, `drawdown<=${NEAR_DRAWDOWN_PCT}`)
    else if (thresholdPct <= WATCH_DRAWDOWN_PCT)
      bump(STOP_LOSS_LEVELS.watch, `drawdown<=${WATCH_DRAWDOWN_PCT}`)
  }

  return { level, pct, reasons }
}

/**
 * @returns {boolean} true when the holding has crossed its stop-loss (signal cut/danger OR pct<=-12).
 */
export function isStopLossTriggered(holding, options) {
  return resolveStopLossState(holding, options).level === STOP_LOSS_LEVELS.triggered
}

/**
 * @param {any[]} holdings
 * @returns {any[]} the holdings whose stop-loss is triggered, preserving input order.
 */
export function collectStopLossTriggered(holdings = [], { allQuotesStale = false } = {}) {
  if (allQuotesStale) return []
  return (Array.isArray(holdings) ? holdings : []).filter((holding) => isStopLossTriggered(holding))
}

/**
 * Partition held non-cash rows into evaluated (today's quote), stale-price, and missing-price so
 * headers never count stale or unpriced positions as triggered or safe.
 * @param {any[]} [holdings]
 * @param {{ allQuotesStale?: boolean }} [options]
 * @returns {{ triggered: any[], evaluatedCount: number, stalePriceCount: number, missingPriceCount: number }}
 */
export function summarizeStopLossCoverage(holdings = [], { allQuotesStale = false } = {}) {
  const triggered = []
  let evaluatedCount = 0
  let stalePriceCount = 0
  let missingPriceCount = 0

  for (const holding of Array.isArray(holdings) ? holdings : []) {
    const qty = toNullableNumber(holding?.qty)
    if ((qty != null && qty <= 0) || isCashHolding(holding)) continue
    if (isMissingPriceLike(holding)) {
      missingPriceCount += 1
      continue
    }
    if (allQuotesStale || !hasDayQuote(holding)) {
      stalePriceCount += 1
      continue
    }
    evaluatedCount += 1
    if (isStopLossTriggered(holding)) triggered.push(holding)
  }

  return { triggered, evaluatedCount, stalePriceCount, missingPriceCount }
}
