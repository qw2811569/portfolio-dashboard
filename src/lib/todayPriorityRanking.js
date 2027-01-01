// @ts-check
import { parseTodayPnl } from './dailyPnlAggregate.js'
import {
  calculateChangePctFromPriceAndChange,
  calculateHoldingDayPnl,
  hasDayQuote,
  isCashHolding,
  quoteDayWord,
} from './dayValuation.js'
import { isInvalidQtyLike } from './holdingDisplayMetrics.js'
import { resolveOperationalTarget } from './targetConsensus.js'
import { readTargetEligibility, targetCompositionLabel } from './targetEligibility.js'
/**
 * TodayPriorityList ranking contract (B-014 design PR, full-sweep
 * 2026-05-25). Pure, side-effect-free function that scores holdings
 * against a fixed signal taxonomy and returns the top 3 things the
 * user should look at today. UI wiring lands in the Wave 4c
 * implementation PR — this module is intentionally headless.
 *
 * ## Why a separate ranking contract
 *
 * The Dashboard hero answers "我的組合今天 P&L 多少". B-014 answers a
 * different question — "今天該關注什麼" — which the existing surfaces
 * (recap / news / morning note) only address obliquely. Centralising
 * the ranking in one pure function lets:
 *
 *   - Dashboard first-fold + Daily mobile top-3 accordion share one
 *     ground truth.
 *   - Insider-compressed mode strip per-holding identity without
 *     reimplementing the scoring.
 *   - Fixtures (`?todayPriority=demo|empty|off`) deterministically
 *     reproduce the surface for screenshots / hostile-UX review.
 *   - Unit tests lock the signal taxonomy + tie-break + insider mask
 *     without spinning up the React surface.
 *
 * ## Signal taxonomy
 *
 * 4 kinds, in descending base score. The full score is
 * `base * positionWeightMultiplier` so a small position in violent
 * news cannot outrank a large position with a broken thesis.
 *
 *   - `broken-thesis`  base 100 — `dossier.thesis.pillars[].status` ∈ {broken, invalidated}
 *   - `target-breach`  base  80 — current price crossed the target band's upper or lower bound
 *   - `news-impact`    base  60 — a news event whose canonical priority tier (B-015) is `holding`
 *   - `stale-data`     base  40 — critical freshness (`targets`) is `missing` or `failed`
 *
 * Position weight (0..1) = `(qty * price) / totalVal`. Multiplier =
 * `0.5 + (weight * 2)` capped at 2.0 — i.e. a 0% position only halves
 * the score, a 75%+ position doubles it. This keeps small positions
 * visible when their thesis breaks but prevents them from dominating
 * the top-3 against material holdings.
 *
 * ## Top-3 selection rules
 *
 *   1. Build candidates: for each holding, for each kind, if the
 *      signal fires, emit one candidate `{code, kind, score, ...}`.
 *   2. Sort candidates by `score` desc; tie-break by position weight
 *      desc; final tie-break by `code` asc (stable for screenshot
 *      determinism).
 *   3. Walk sorted candidates, accumulate up to 3 — but allow only
 *      ONE entry per holding code (the first/highest one), so a
 *      single drama-stock can't fill all 3 slots.
 *   4. If fewer than 3 candidates qualify, return what's available.
 *
 * ## Insider-compressed view (`viewMode === 'insider-compressed'` or
 * `viewMode === 'insider'`)
 *
 * Per `memory/feedback_three_way_mutual_qa_required` + B-019 R5 leak
 * audit, insider-compressed mode cannot expose per-holding code /
 * name / signal text. Instead, the function returns:
 *
 *   {
 *     items: [],
 *     insiderCompressed: true,
 *     aggregateCounts: { 'broken-thesis': 1, 'target-breach': 2, ... },
 *   }
 *
 * UI consumer renders an aggregate-only message like
 * "3 檔需要注意 · 進入持倉頁查看細節" without leaking codes.
 *
 * ## Empty state
 *
 * `items: []` (and `insiderCompressed: false`) signals "today nothing
 * is on fire" — UI consumer uses `getSoftStateMessage({surface:'overview',
 * state:'empty'})` from the B-020 split-A copyTokens registry.
 *
 * ## Fixture flag pre-empt
 *
 * `?todayPriority=demo|empty|off` → consumers call
 * `applyTodayPriorityFixtureOverride` BEFORE the real ranking to
 * short-circuit. Keeps fixture logic out of the live ranking path.
 */

/**
 * @typedef {'stop-loss' | 'broken-thesis' | 'daily-move' | 'target-breach' | 'news-impact' | 'stale-data'} PrioritySignalKind
 * @typedef {{
 *   code: string,
 *   name: string,
 *   kind: PrioritySignalKind,
 *   signal: string,
 *   evidence: string,
 *   score: number,
 *   weight: number,
 *   sortValue?: number,
 * }} PriorityItem
 * @typedef {{
 *   count: number,
 *   codes?: ReadonlyArray<string>,
 *   names?: ReadonlyArray<string>,
 * }} StaleDataSummary
 * @typedef {{
 *   stopLossCount: number,
 *   dailyMoveCount: number,
 *   totalCount: number,
 * }} OverflowSummary
 * @typedef {{
 *   items: ReadonlyArray<PriorityItem>,
 *   insiderCompressed: boolean,
 *   aggregateCounts?: Readonly<Partial<Record<PrioritySignalKind, number>>>,
 *   staleDataSummary?: StaleDataSummary | null,
 *   overflowSummary?: OverflowSummary | null,
 *   missingDailyMoveCount?: number,
 *   generatedAt: string,
 * }} PrioritySnapshot
 */

// SWEEP-14 (#27): re-derive a news event's priority tier the same way the News surface does, instead
// of reading a phantom `priorityTier` field that is only assigned at render time and never reaches the
// raw newsEvents this ranker sees. `classifyNewsPriority` + `inferImpact` are the canonical classifiers.
import { calendarDaysBetween, formatTaipeiDate, normalizeTradingDayKey } from './datetime.js'
import { getEventStockCodes } from './eventUtils.js'
import { calculateHoldingMarketValue, calculateHoldingUnrealizedPnl } from './holdingMath.js'
import { classifyNewsPriority, inferImpact } from './newsPanelHelpers.js'
import { parseFormattedNumber, roundForSignedDisplay, toNullableNumber } from './numericUtils.js'
import { resolveStopLossState, STOP_LOSS_LEVELS, STOP_LOSS_RULE_LABEL } from './stopLossState.js'

/** Base score per signal kind. */
const BASE_SCORE = Object.freeze({
  'stop-loss': 110,
  'broken-thesis': 100,
  'daily-move': 90,
  'target-breach': 80,
  'news-impact': 60,
  'stale-data': 40,
})

/** Strict kind order (never overridden by position weight). */
const URGENT_KIND_RANK = Object.freeze({
  'stop-loss': 0,
  'broken-thesis': 1,
  'daily-move': 2,
  'target-breach': 3,
  'news-impact': 4,
})

const DAILY_MOVE_THRESHOLD_PCT = 5
const NEWS_RECENCY_MAX_DAYS = 3

/** Broken / invalidated pillar statuses (matches `dashboardHeadline.js`). */
const BROKEN_PILLAR_STATUSES = new Set(['broken', 'invalidated'])

/** Missing-data freshness statuses (matches `dashboardHeadline.js`). */
const MISSING_DATA_STATUSES = new Set(['missing', 'failed'])

function normalizeCode(value) {
  return String(value || '').trim()
}

function positionWeight(holding, totalVal) {
  const qty = parseFormattedNumber(holding?.qty)
  const price = parseFormattedNumber(holding?.price)
  const denom = parseFormattedNumber(totalVal)
  if (qty == null || price == null || denom == null || denom <= 0) return 0
  const raw = calculateHoldingMarketValue(price, qty) / denom
  if (!Number.isFinite(raw) || raw <= 0) return 0
  return Math.min(1, raw)
}

function weightMultiplier(weight) {
  // 0% → 0.5x, 75% → 2.0x, capped.
  const m = 0.5 + weight * 2
  return Math.min(2.0, Math.max(0.5, m))
}

function computeStopLossAmount(holding) {
  const qty = parseFormattedNumber(holding?.qty)
  const price = parseFormattedNumber(holding?.dayQuote?.price ?? holding?.price)
  const cost = parseFormattedNumber(holding?.cost)
  if (qty != null && qty > 0 && price != null && cost != null) {
    const pnl = calculateHoldingUnrealizedPnl(price, qty, cost)
    return pnl != null ? Math.max(0, -pnl) : 0
  }
  const pnl = toNullableNumber(holding?.pnl)
  return pnl != null ? Math.max(0, -pnl) : 0
}

function computeDailyImpactAmount(holding, dailyPct) {
  const qty = parseFormattedNumber(holding?.qty)
  const change = parseFormattedNumber(holding?.dayQuote?.change ?? holding?.change)
  if (qty != null && qty > 0 && change != null) {
    const dayPnl = calculateHoldingDayPnl(change, qty)
    if (dayPnl != null) return Math.abs(dayPnl)
  }
  const todayPnl = parseTodayPnl(holding?.todayPnl)
  if (todayPnl != null) {
    return Math.abs(todayPnl)
  }
  const price = parseFormattedNumber(holding?.dayQuote?.price ?? holding?.price)
  if (qty != null && qty > 0 && price != null && dailyPct != null && 100 + dailyPct !== 0) {
    return Math.abs(calculateHoldingMarketValue(price, qty) * (dailyPct / (100 + dailyPct)))
  }
  return Math.abs(dailyPct ?? 0)
}

function isInsiderCompressed(viewMode) {
  const value = String(viewMode || '')
    .trim()
    .toLowerCase()
  return value === 'insider-compressed' || value === 'insider'
}

function resolveDailyMovePct(holding) {
  const direct = parseFormattedNumber(
    holding?.dayQuote?.changePct ?? holding?.changePct ?? holding?.todayPct
  )
  if (direct != null) return direct
  return calculateChangePctFromPriceAndChange(holding?.dayQuote?.price, holding?.dayQuote?.change)
}

function hasMissingDailyMoveData(holding, { allQuotesStale = false } = {}) {
  if (allQuotesStale || !holding || typeof holding !== 'object') return false
  if (isCashHolding(holding) || isInvalidQtyLike(holding)) return false
  const qty = parseFormattedNumber(holding.qty)
  if (!(qty != null && qty > 0)) return false
  if (holding.dayQuote) {
    if (!hasDayQuote(holding)) return true
    if (!normalizeTradingDayKey(holding.dayQuote.day)) return false
    return resolveDailyMovePct(holding) == null
  }
  const hasExplicitChangeField =
    Object.prototype.hasOwnProperty.call(holding, 'changePct') ||
    Object.prototype.hasOwnProperty.call(holding, 'todayPct') ||
    Object.prototype.hasOwnProperty.call(holding, 'change')
  if (!hasExplicitChangeField) return false
  return resolveDailyMovePct(holding) == null
}

/**
 * Resolve date-qualified daily move info when a holding has a current, dated quote exceeding ±5%.
 * @param {*} holding
 * @param {{ allQuotesStale?: boolean, todayDay?: string | null }} [options]
 * @returns {{ quoteDay: string, dayWord: string, dailyPct: number } | null}
 */
function resolveDailyMoveInfo(holding, { allQuotesStale = false, todayDay = null } = {}) {
  if (allQuotesStale || !hasDayQuote(holding)) return null
  const quoteDay = normalizeTradingDayKey(holding?.dayQuote?.day)
  if (!quoteDay) return null
  const dailyPct = resolveDailyMovePct(holding)
  if (dailyPct == null || Math.abs(dailyPct) < DAILY_MOVE_THRESHOLD_PCT) return null
  const resolvedToday = todayDay || formatTaipeiDate(new Date())
  const dayWord = quoteDayWord(quoteDay, '今天', resolvedToday)
  return { quoteDay, dayWord, dailyPct }
}

/**
 * Detect a stop-loss signal using the shared stop-loss contract (`-12%` from cost or cut/danger).
 * @param {*} holding
 * @param {*} dossier
 * @param {number} weight
 * @param {{ allQuotesStale?: boolean, todayDay?: string | null }} [options]
 */
function detectStopLoss(
  holding,
  dossier,
  weight,
  { allQuotesStale = false, todayDay = null } = {}
) {
  const state = resolveStopLossState(holding, { allQuotesStale })
  if (state.level !== STOP_LOSS_LEVELS.triggered) return null
  const baseEvidence = state.pct != null ? `從買進累積 ${state.pct.toFixed(2)}%` : '已標記停損條件'
  const move = resolveDailyMoveInfo(holding, { allQuotesStale, todayDay })
  const moveNote = move
    ? ` · ${move.dayWord}${move.dailyPct > 0 ? '漲' : '跌'} ${Math.abs(
        roundForSignedDisplay(move.dailyPct, 1) ?? 0
      ).toFixed(1)}%`
    : ''
  return {
    code: normalizeCode(holding?.code || dossier?.code),
    name: String(holding?.name || dossier?.name || holding?.code || ''),
    kind: /** @type {PrioritySignalKind} */ ('stop-loss'),
    signal: STOP_LOSS_RULE_LABEL,
    evidence: `${baseEvidence}${moveNote}`,
    score: BASE_SCORE['stop-loss'],
    weight,
    sortValue: computeStopLossAmount(holding),
  }
}

/**
 * Detect a sharp daily move (>= ±5%) on holdings with a current, dated day quote.
 * @param {*} holding
 * @param {*} dossier
 * @param {number} weight
 * @param {{ allQuotesStale?: boolean, todayDay?: string | null }} [options]
 */
function detectDailyMove(
  holding,
  dossier,
  weight,
  { allQuotesStale = false, todayDay = null } = {}
) {
  const move = resolveDailyMoveInfo(holding, { allQuotesStale, todayDay })
  if (!move) return null
  const roundedPct = roundForSignedDisplay(move.dailyPct, 2) ?? 0
  return {
    code: normalizeCode(holding?.code || dossier?.code),
    name: String(holding?.name || dossier?.name || holding?.code || ''),
    kind: /** @type {PrioritySignalKind} */ ('daily-move'),
    signal: `${move.dayWord}${move.dailyPct > 0 ? '大漲' : '大跌'}`,
    evidence: `漲跌幅 ${roundedPct >= 0 ? '+' : '-'}${Math.abs(roundedPct).toFixed(2)}%`,
    score: BASE_SCORE['daily-move'],
    weight,
    sortValue: computeDailyImpactAmount(holding, move.dailyPct),
  }
}

/**
 * Detect a broken-thesis signal. Returns the candidate item or null.
 * @param {*} holding
 * @param {*} dossier
 * @param {number} weight
 */
function detectBrokenThesis(holding, dossier, weight) {
  const pillars = Array.isArray(dossier?.thesis?.pillars) ? dossier.thesis.pillars : []
  const broken = pillars.find((p) =>
    BROKEN_PILLAR_STATUSES.has(
      String(p?.status || '')
        .trim()
        .toLowerCase()
    )
  )
  if (!broken) return null
  return {
    code: normalizeCode(holding?.code || dossier?.code),
    name: String(holding?.name || dossier?.name || holding?.code || ''),
    kind: /** @type {PrioritySignalKind} */ ('broken-thesis'),
    // Wave 4c R2 (hostile-UX C1): softer investor-influencer voice
    // per `memory/project_soft_language_style` — "論述支柱破口" was
    // research-ops register, not retail-investor register.
    signal: '投資理由亮紅燈',
    evidence: String(broken?.label || broken?.title || '').slice(0, 60) || '主要支柱已標記為破口',
    score: BASE_SCORE['broken-thesis'],
    weight,
    sortValue: weight,
  }
}

/**
 * Detect a target-breach signal — current price crossed the band's
 * upper or lower bound. Returns the candidate or null.
 * @param {*} holding
 * @param {*} dossier
 * @param {number} weight
 */
function detectTargetBreach(holding, dossier, weight) {
  if (!hasDayQuote(holding)) return null
  const price = toNullableNumber(holding?.price ?? dossier?.price)
  if (price == null) return null
  const selected = resolveOperationalTarget(holding, dossier || {})
  const upper = selected?.upperBound ?? null
  const lower = selected?.lowerBound ?? null
  let direction = null
  let bound = null
  if (upper != null && price > upper) {
    direction = 'above'
    bound = upper
  } else if (lower != null && price < lower) {
    direction = 'below'
    bound = lower
  }
  if (!direction) return null
  return {
    code: normalizeCode(holding?.code || dossier?.code),
    name: String(holding?.name || dossier?.name || holding?.code || ''),
    kind: /** @type {PrioritySignalKind} */ ('target-breach'),
    // Wave 4c R2 (hostile-UX C1): unify the breach signal into a
    // single retail-friendly phrase; direction is in the evidence.
    signal: selected?.source === 'broker' ? '價格跑出目標區' : '價格超過個人目標',
    evidence:
      direction === 'above'
        ? `現價 ${price} 已超過${selected?.source === 'broker' ? '券商目標' : '個人目標'} ${bound} ${targetCompositionLabel(selected?.consensus)}`
        : `現價 ${price} 已跌破下緣 ${bound}`,
    score: BASE_SCORE['target-breach'],
    weight,
    sortValue: weight,
  }
}

/**
 * Detect a news-impact signal — a news event in `newsEventsByCode`
 * with priority tier `'holding'` (from B-015 classifier).
 * @param {*} holding
 * @param {*} dossier
 * @param {Map<string, Array<*>>} newsEventsByCode
 * @param {number} weight
 */
function detectNewsImpact(holding, dossier, newsEventsByCode, weight, holdingCodes) {
  const code = normalizeCode(holding?.code || dossier?.code)
  if (!code) return null
  const events = newsEventsByCode.get(code) || []
  // SWEEP-14 (#27): raw newsEvents never carry `priorityTier` — that field is assigned only at render
  // time in the News surface (NewsFeedCard / CanonicalNewsSurface), so the old
  // `event.priorityTier==='holding'` filter matched nothing and the entire news-impact signal was
  // silently dead for every real user. Re-derive the tier the canonical way the News surface does,
  // threading the portfolio's holding codes so a same-code article classifies as 'holding'.
  const holdingEvent = events.find(
    (event) => classifyNewsPriority(event, inferImpact(event), holdingCodes) === 'holding'
  )
  if (!holdingEvent) return null
  return {
    code,
    name: String(holding?.name || dossier?.name || code),
    kind: /** @type {PrioritySignalKind} */ ('news-impact'),
    // Wave 4c R2 (hostile-UX C1): retail-investor voice.
    signal: '持股有新消息',
    evidence:
      String(holdingEvent?.title || holdingEvent?.headline || '').slice(0, 80) ||
      '今日有跟持股相關的新消息',
    score: BASE_SCORE['news-impact'],
    weight,
    sortValue: weight,
  }
}

/**
 * Detect a stale-data signal — `dossier.freshness.targets` is
 * `'missing'` / `'failed'`. Only fires for held positions
 * (`qty > 0`); zero-quantity watchlist rows are not material enough.
 * @param {*} holding
 * @param {*} dossier
 * @param {number} weight
 */
function detectStaleData(holding, dossier, weight) {
  // SWEEP-14 (#53): gate on QUANTITY, not weight. A held position whose price is unresolvable has its
  // positionWeight forced to 0 (missing price → (qty*price)/totalVal = 0), so the old `weight<=0` guard
  // suppressed the stale-data signal for exactly the held-but-unpriced holdings it most needs to flag.
  // weightMultiplier(0)=0.5 keeps a nonzero score; a true zero-quantity WATCHLIST row is still excluded.
  const qty = toNullableNumber(holding?.qty)
  if (!(qty > 0)) return null
  if (readTargetEligibility(dossier || {}).targetPresence !== 'none') return null
  const status = String(dossier?.freshness?.targets || '')
    .trim()
    .toLowerCase()
  if (!MISSING_DATA_STATUSES.has(status)) return null
  return {
    code: normalizeCode(holding?.code || dossier?.code),
    name: String(holding?.name || dossier?.name || holding?.code || ''),
    kind: /** @type {PrioritySignalKind} */ ('stale-data'),
    // Wave 4c R2 (hostile-UX C2): drop machine vocabulary ("抓取失敗"
    // / "下一輪") in favour of soft investor-influencer voice.
    signal: '目標價還沒補齊',
    evidence:
      status === 'failed'
        ? '券商目標價還沒拿到 · 先別用目標價下判斷'
        : '券商目標價還在補 · 等補齊再對照',
    score: BASE_SCORE['stale-data'] * weightMultiplier(weight),
    weight,
  }
}

/**
 * Parse a news event's calendar day (Asia/Taipei) into `YYYY-MM-DD`, or null if undated/invalid.
 * @param {*} event
 * @returns {string | null}
 */
function resolveNewsEventDay(event) {
  const candidates = [event?.pubDate, event?.publishedAt, event?.date, event?.eventDate]
  for (const raw of candidates) {
    if (raw == null || raw === '') continue
    const dayKey = normalizeTradingDayKey(raw)
    if (dayKey) return dayKey
    const parsed = new Date(raw)
    if (!Number.isNaN(parsed.getTime())) return formatTaipeiDate(parsed)
  }
  return null
}

/**
 * True only when the event carries a valid day within `[today - 3d, today]` (no future, no stale).
 * @param {*} event
 * @param {string} todayDay
 * @returns {boolean}
 */
function isRecentNewsEvent(event, todayDay) {
  const eventDay = resolveNewsEventDay(event)
  if (!eventDay || !todayDay) return false
  const ageDays = calendarDaysBetween(eventDay, todayDay)
  return ageDays != null && ageDays >= 0 && ageDays <= NEWS_RECENCY_MAX_DAYS
}

/**
 * Extract a stock code from a candidate value that may be a string (including `'甲股 1101'`),
 * a number, or an object (canonical news rows nest codes inside `{ code | stockCode | ticker | id }`).
 *
 * @param {*} value
 * @returns {string}
 */
function extractCode(value) {
  if (value == null) return ''
  if (typeof value === 'string' || typeof value === 'number') {
    const raw = String(value).trim()
    if (!raw) return ''
    const codeMatch = raw.match(/(?<![A-Za-z0-9])(\d{4,6}[A-Z]?L?)(?![A-Za-z0-9])/i)
    return codeMatch ? codeMatch[1] : raw
  }
  if (typeof value === 'object') {
    const raw = String(value.code || value.stockCode || value.ticker || value.id || '').trim()
    if (!raw) return ''
    const codeMatch = raw.match(/(?<![A-Za-z0-9])(\d{4,6}[A-Z]?L?)(?![A-Za-z0-9])/i)
    return codeMatch ? codeMatch[1] : raw
  }
  return ''
}

/**
 * @param {Array<*>} newsEvents
 * @param {string} todayDay
 */
function indexNewsByCode(newsEvents, todayDay) {
  /** @type {Map<string, Array<*>>} */
  const map = new Map()
  for (const event of Array.isArray(newsEvents) ? newsEvents : []) {
    if (!isRecentNewsEvent(event, todayDay)) continue
    const candidates = new Set([
      ...getEventStockCodes(event),
      extractCode(event?.code),
      extractCode(event?.ticker),
      extractCode(event?.stockCode),
      ...(Array.isArray(event?.stockCodes) ? event.stockCodes.map(extractCode) : []),
      ...(Array.isArray(event?.stocks) ? event.stocks.map(extractCode) : []),
      ...(Array.isArray(event?.relatedStocks) ? event.relatedStocks.map(extractCode) : []),
    ])
    for (const code of candidates) {
      if (!code) continue
      if (!map.has(code)) map.set(code, [])
      map.get(code).push(event)
    }
  }
  for (const events of map.values()) {
    events.sort((a, b) => {
      const dayA = resolveNewsEventDay(a) || ''
      const dayB = resolveNewsEventDay(b) || ''
      return dayB.localeCompare(dayA)
    })
  }
  return map
}

/**
 * Pure ranking function. Walk each holding, fire every applicable
 * urgent signal (`stop-loss`, `broken-thesis`, `daily-move`, `target-breach`, `news-impact`)
 * into the top 3 (one per code). `stale-data` (missing targets) is collected separately into
 * `staleDataSummary` so it collapses into a single line instead of crowding out real alerts.
 *
 * @param {{
 *   holdings?: ReadonlyArray<*>,
 *   holdingDossiers?: ReadonlyArray<*>,
 *   newsEvents?: ReadonlyArray<*>,
 *   totalVal?: number | null,
 *   viewMode?: string | null,
 *   now?: Date | string | null,
 *   allQuotesStale?: boolean,
 * }} input
 * @returns {PrioritySnapshot}
 */
export function rankTodayPriority({
  holdings = [],
  holdingDossiers = [],
  newsEvents = [],
  totalVal = null,
  viewMode = null,
  now = null,
  allQuotesStale = false,
} = {}) {
  const nowDate = (() => {
    if (now instanceof Date && !Number.isNaN(now.getTime())) return now
    if (typeof now === 'string' && now) {
      const parsed = new Date(now)
      if (!Number.isNaN(parsed.getTime())) return parsed
    }
    return new Date()
  })()
  const generatedAt = typeof now === 'string' && now ? now : nowDate.toISOString()
  const todayDay = formatTaipeiDate(nowDate)

  /** @type {Map<string, *>} */
  const dossierByCode = new Map()
  for (const dossier of Array.isArray(holdingDossiers) ? holdingDossiers : []) {
    const code = normalizeCode(dossier?.code)
    if (code) dossierByCode.set(code, dossier)
  }

  const newsByCode = indexNewsByCode(newsEvents || [], todayDay)
  // SWEEP-14 (#27): the full set of held codes, so detectNewsImpact can classify a news event as
  // 'holding' tier the same way the News surface does (classifyNewsPriority checks code overlap).
  const holdingCodes = (Array.isArray(holdings) ? holdings : [])
    .map((holding) => normalizeCode(holding?.code))
    .filter(Boolean)

  /** @type {Array<PriorityItem>} */
  const urgentCandidates = []
  /** @type {Array<PriorityItem>} */
  const staleCandidates = []
  let missingDailyMoveCount = 0
  for (const holding of Array.isArray(holdings) ? holdings : []) {
    const code = normalizeCode(holding?.code)
    if (!code) continue
    if (hasMissingDailyMoveData(holding, { allQuotesStale })) {
      missingDailyMoveCount += 1
    }
    const dossier = dossierByCode.get(code) || {}
    const weight = positionWeight(holding, totalVal)
    const urgent = [
      detectStopLoss(holding, dossier, weight, { allQuotesStale, todayDay }),
      detectBrokenThesis(holding, dossier, weight),
      detectDailyMove(holding, dossier, weight, { allQuotesStale, todayDay }),
      detectTargetBreach(holding, dossier, weight),
      detectNewsImpact(holding, dossier, newsByCode, weight, holdingCodes),
    ].filter(Boolean)
    urgentCandidates.push(...urgent)
    const stale = detectStaleData(holding, dossier, weight)
    if (stale) staleCandidates.push(stale)
  }

  urgentCandidates.sort((a, b) => {
    const rankDiff = (URGENT_KIND_RANK[a.kind] ?? 99) - (URGENT_KIND_RANK[b.kind] ?? 99)
    if (rankDiff !== 0) return rankDiff
    const aSort = a.sortValue ?? a.weight
    const bSort = b.sortValue ?? b.weight
    if (bSort !== aSort) return bSort - aSort
    if (b.weight !== a.weight) return b.weight - a.weight
    return a.code.localeCompare(b.code)
  })
  staleCandidates.sort((a, b) => {
    if (b.weight !== a.weight) return b.weight - a.weight
    return a.code.localeCompare(b.code)
  })

  /** @type {Array<PriorityItem>} */
  const deduped = []
  const seenCodes = new Set()
  for (const candidate of urgentCandidates) {
    if (seenCodes.has(candidate.code)) continue
    seenCodes.add(candidate.code)
    deduped.push(candidate)
  }

  /** @type {Array<PriorityItem>} */
  let top = deduped.slice(0, 3)
  if (deduped.length >= 3 && deduped.slice(0, 3).every((item) => item.kind === 'stop-loss')) {
    const bestDailyMove = deduped.find((candidate) => candidate.kind === 'daily-move')
    if (bestDailyMove) {
      top = [deduped[0], deduped[1], bestDailyMove]
    }
  }

  if (isInsiderCompressed(viewMode)) {
    /** @type {Partial<Record<PrioritySignalKind, number>>} */
    const aggregateCounts = {}
    for (const item of deduped) {
      aggregateCounts[item.kind] = (aggregateCounts[item.kind] || 0) + 1
    }
    if (staleCandidates.length > 0) {
      aggregateCounts['stale-data'] = staleCandidates.length
    }
    return {
      items: [],
      insiderCompressed: true,
      aggregateCounts,
      staleDataSummary: staleCandidates.length > 0 ? { count: staleCandidates.length } : null,
      overflowSummary: null,
      missingDailyMoveCount,
      generatedAt,
    }
  }

  const shownCodes = new Set(top.map((item) => item.code))
  const remaining = deduped.filter((item) => !shownCodes.has(item.code))
  const overflowStopLossCount = remaining.filter((item) => item.kind === 'stop-loss').length
  const overflowDailyMoveCount = remaining.filter((item) => item.kind === 'daily-move').length
  const overflowTotalCount = overflowStopLossCount + overflowDailyMoveCount

  return {
    items: top,
    insiderCompressed: false,
    staleDataSummary:
      staleCandidates.length > 0
        ? {
            count: staleCandidates.length,
            codes: staleCandidates.map((item) => item.code),
            names: staleCandidates.map((item) => item.name),
          }
        : null,
    overflowSummary:
      overflowTotalCount > 0
        ? {
            stopLossCount: overflowStopLossCount,
            dailyMoveCount: overflowDailyMoveCount,
            totalCount: overflowTotalCount,
          }
        : null,
    missingDailyMoveCount,
    generatedAt,
  }
}

/**
 * Fixed default timestamp for fixture snapshots so `?todayPriority=demo`
 * / `?todayPriority=empty` produce identical output across calls
 * without an explicit `options.now`. Critical for screenshot tooling
 * and any snapshot test that serializes the full fixture output.
 * Callers can still override via `options.now`.
 */
const FIXTURE_DEFAULT_GENERATED_AT = '2026-05-25T08:00:00.000Z'

/**
 * Fixture-flag pre-empt. Consumers call this BEFORE `rankTodayPriority`
 * to short-circuit when `?todayPriority=...` is set. Keeps the live
 * ranking path free of fixture-aware branching.
 *
 * @param {'demo' | 'empty' | 'off' | null | undefined} flag
 * @param {{ now?: Date | string | null }} [options]
 * @returns {PrioritySnapshot | null}
 */
export function applyTodayPriorityFixtureOverride(flag, options = {}) {
  if (flag == null) return null
  const generatedAt = (() => {
    if (options.now instanceof Date) return options.now.toISOString()
    if (typeof options.now === 'string' && options.now) return options.now
    return FIXTURE_DEFAULT_GENERATED_AT
  })()
  if (flag === 'off') return null
  if (flag === 'empty') {
    return { items: [], insiderCompressed: false, generatedAt }
  }
  if (flag === 'demo') {
    // Wave 4c R2 (hostile-UX E2): anonymized demo names + DEMO_
    // prefix on codes so screenshots can't be mistaken for a real
    // user portfolio. The shape + score order remain stable for
    // screenshot determinism (locked by R2 fixture-snapshot test).
    return {
      items: [
        {
          code: 'DEMO_A',
          name: '範例 A · 半導體',
          kind: 'broken-thesis',
          signal: '投資理由亮紅燈',
          evidence: '先進製程毛利率支柱已標記為破口',
          score: 100,
          weight: 0.4,
        },
        {
          code: 'DEMO_B',
          name: '範例 B · IC 設計',
          kind: 'target-breach',
          signal: '價格跑出目標區',
          evidence: '現價 1320 已超過上緣 1280',
          score: 96,
          weight: 0.3,
        },
        {
          code: 'DEMO_C',
          name: '範例 C · 光學',
          kind: 'news-impact',
          signal: '持股有新消息',
          evidence: '外資調升光學模組評等',
          score: 84,
          weight: 0.2,
        },
      ],
      insiderCompressed: false,
      generatedAt,
    }
  }
  return null
}

export const TODAY_PRIORITY_SIGNAL_KINDS = Object.freeze(
  /** @type {ReadonlyArray<PrioritySignalKind>} */ ([
    'stop-loss',
    'broken-thesis',
    'daily-move',
    'target-breach',
    'news-impact',
    'stale-data',
  ])
)
