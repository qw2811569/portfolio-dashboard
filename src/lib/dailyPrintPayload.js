// @ts-check
import { sanitizeTargetFinancialEvidence } from './targetConsensus.js'
import { isUsableDailyReport } from './dailyReportContract.js'
import { FIXED_DAILY_REPORT_FORMAT, isFixedFormatDailyReport } from './fixedClosingReport.js'
import { renderFixedMarketNotePlainText, summarizeFixedMarketNote } from './fixedMarketNote.js'
import {
  computeWeeklyHitRateDetails,
  pickRecentTradingEntries,
  scoreEntry,
} from './dashboardWeeklyHitRate.js'
import {
  aggregateHoldingMetrics,
  isInvalidQtyLike,
  isMissingPriceLike,
} from './holdingDisplayMetrics.js'
import { calculateHoldingMarketValue } from './holdingMath.js'
import { hasDayQuote, summarizeDayValuation } from './dayValuation.js'
import { getHoldingUnrealizedPnl } from './holdings.js'
import { STOCK_META } from '../seedData.js'
import {
  pairDailyChanges,
  parseTodayPnl,
  readReportTodayPnl,
  resolveRowExactTodayPnl,
  sumExactTodayPnl,
  withTodayPnlCoverage,
} from './dailyPnlAggregate.js'
import {
  roundDecimal,
  roundForSignedDisplay,
  parseFormattedNumber,
  toNullableNumber,
} from './numericUtils.js'

/**
 * Daily print payload bridge · v2 handoff §3.7.
 *
 * The daily-report print page (`public/daily-report-print.html`, §3.6.A) is
 * a static asset opened via `window.open(...)`. Per Codex §3.6 R0 consult
 * `.tmp/v2-handoff-3-6/codex-discuss-R0.output.md:31-33`, the React panel
 * must NOT serialize the full report into the URL — that leaks portfolio
 * content into browser history / referrers / screenshots. Instead the
 * caller writes a normalized payload into localStorage under a uuid-keyed
 * entry, opens `/daily-report-print.html?payloadKey=<uuid>`, and the print
 * page reads the entry while leaving it in storage until its 15-minute TTL
 * expires (so refresh and mobile tab restore keep working).
 *
 * Schema is intentionally narrow: enough for §3.6.B (P1/P2/P6/P7 binding)
 * and §3.6.C (P3-P5 deterministic theme curation) without exposing AI
 * trust-boundary fields beyond what the daily report already persists.
 *
 * Per Codex §3.7 R0:
 *   - uuid keys (not timestamp) — prevents same-second collisions across tabs
 *   - TTL stored inside payload (createdAtMs / expiresAtMs · 15 min)
 *   - prune collects keys first, then removes (no mutate-during-iteration)
 *   - corrupt entries dropped during prune
 *   - aiInsight capped at 20 000 chars to bound localStorage usage
 */

export const PRINT_PAYLOAD_KEY_PREFIX = 'pf-daily-print-payload-'
export const PRINT_PAYLOAD_TTL_MS = 15 * 60_000
export const PRINT_PAYLOAD_SCHEMA_VERSION = 1
const AI_INSIGHT_MAX_CHARS = 20_000

/**
 * @typedef {'not-printable' | 'no-storage' | 'quota-exceeded' | 'payload-too-large' | 'write-failed' | 'archive-context-not-synced' | 'popup-blocked'} WritePayloadFailureReason
 * @typedef {{ id: string, reason: null } | { id: null, reason: WritePayloadFailureReason }} WriteDailyPrintPayloadResult
 * @typedef {'ai_semi' | 'semi_downstream' | 'finance' | 'other'} RollCallIndustryGroup
 * @typedef {{
 *   code: string,
 *   name: string,
 *   industry: string,
 *   industryGroup: RollCallIndustryGroup,
 *   changePct: number | null,
 *   todayPnl: number | null,
 *   exactTodayPnl?: number | null,
 *   cumulativePnl: number | null,
 *   daysHeld: number | null,
 *   invalidQty?: boolean,
 * }} RollCallRow
 * @typedef {{
 *   id: RollCallIndustryGroup,
 *   title: string,
 *   holdings: RollCallRow[],
 *   groupContribution: number | null,
 *   missingTodayPnlCount?: number,
 *   missingPriceCount?: number,
 *   missingQtyCount?: number,
 *   groupReturnPct: number | null,
 *   narrative: string | null,
 * }} DailyPrintThemeSection
 */

/**
 * @typedef {Object} DailyPrintPayloadInput
 * @property {Record<string, any>} dailyReport
 * @property {string} [portfolioName]
 * @property {number | null} [totalVal]
 * @property {Array<Record<string, any>>} [holdings]
 * @property {Array<Record<string, any>>} [analysisHistory] — normalized
 *   daily-report history; used to derive the P8 accountability digest
 *   (past-7-day hit-rate + streak) so the print page can render the real
 *   number instead of the placeholder copy.
 * @property {Record<string, any>} [holdingsPriceIndex] — normalized once by the Daily panel
 * @property {string} [portfolioId]
 * @property {string} [returnUrl] — safe relative path back to the daily panel
 * @property {Record<string, any>} [renderContext]
 * @property {boolean} [isPastArchiveExport]
 * @property {string} [viewMode] — when `'insider-compressed'` per-stock
 *   fields collapse to aggregate-only, matching the daily UI's
 *   compliance-compressed mode (Codex §3.7 commit 2 R1 #2).
 * @property {boolean} [isQuickPdf] — legacy compatibility marker for
 *   pre-full-only payloads; renderer still understands it, but new writes
 *   must pass the full/t1 printable gate before normalization.
 */

/**
 * @typedef {Object} DailyPrintPayload
 * @property {number} schemaVersion
 * @property {number} createdAtMs
 * @property {number} expiresAtMs
 * @property {string} sourceReportId
 * @property {string} portfolioName
 * @property {string} viewMode
 * @property {string} reportDate
 * @property {string} reportTime
 * @property {number | null} totalTodayPnl
 * @property {string} [todayPnlCoverageNote]
 * @property {number | null} [todayPnlMissingCount]
 * @property {number | null} totalVal
 * @property {Record<string, number>} [wholeYuan]
 * @property {number} holdingsCount
 * @property {number} [missingPriceCount]
 * @property {number} [missingQtyCount]
 * @property {number | null} portfolioReturnPct  Today P&L as % of total value
 * @property {string} analysisStage
 * @property {string} analysisStageLabel
 * @property {number} analysisVersion
 * @property {boolean} isQuickPdf
 * @property {Record<string, any> | null} finmindConfirmation
 * @property {Array<{ code: string, name: string, price: number | null, changePct: number | null, todayPnl: number | null, type: string, industry: string, value: number | null, weightPct: number | null }>} changes
 * @property {Array<RollCallRow>} rollCallRows
 * @property {Array<DailyPrintThemeSection>} themeSections
 * @property {Array<{ code: string, name: string, todayPnl: number }>} topContributors
 * @property {{ code: string, name: string, value: number, weightPct: number, industry: string } | null} topHolding
 * @property {Array<{ industry: string, value: number | null, weightPct: number | null, count: number, pricedCount: number, todayPnl: number | null, todayPnlCount: number }>} industryAllocation
 * @property {{ positiveCount: number, negativeCount: number, flatCount: number, alertCount: number }} changeSummary
 * @property {Array<Record<string, any>>} anomalies
 * @property {Array<Record<string, any>>} eventCorrelations
 * @property {Array<Record<string, any>>} eventAssessments
 * @property {Array<Record<string, any>>} needsReview
 * @property {Record<string, any> | null} tomorrowActionCard
 * @property {string} aiInsight
 * @property {Array<{ industry: string, codes: string[] }>} groupedHoldings
 * @property {Record<string, any> | null} holdingsPriceIndex
 * @property {string} portfolioId
 * @property {DailyPrintAccountabilityDigest} accountability
 * @property {{ provided: boolean, complied: boolean | null, citedDates: string[], citedTitles: string[] } | null} accuracyDebriefAudit
 *   Sprint 5 Phase 2 C1 R4 — observable compliance audit for the
 *   `<accuracy_debrief>` prompt gate. `null` when the source report
 *   was rehydrated without the field (legacy / pre-feature). When the
 *   payload is generated in `'insider-compressed'` view mode, the
 *   citation arrays are emptied but the boolean tri-state is preserved
 *   so the gate signal still works for aggregate consumers.
 */

/**
 * @typedef {Object} DailyPrintAccountabilityDay
 * @property {string} date
 * @property {number} predicted  Number of scored predictions for the day.
 * @property {number} actual  Number of those predictions that were correct.
 * @property {boolean | null} correct  `true` when the day-level hit rate is >= 50%.
 * @property {number | null} [ratePct]  Per-day rate (0-100) carried through
 *   for legacy `hitRate` fallback rows so consumers can surface the actual
 *   stored rate (e.g. 75%) instead of collapsing to 100%/0% via `correct`.
 *   Null for assessment-tier rows (derive from predicted/actual instead).
 */

/**
 * @typedef {Object} DailyPrintAccountabilityDigest
 * @property {Array<DailyPrintAccountabilityDay>} pastDays
 * @property {number | null} hitRate7d  0-100 when scored history exists; null means not enough data.
 * @property {number | null} hitRate30d  0-100 when scored history exists; null means not enough data.
 * @property {number} streakCorrect
 */

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function safeArray(value) {
  return Array.isArray(value) ? value : []
}

function stagePolicyAllowsReady(stage = '') {
  return stage === 't1-confirmed'
}

/**
 * Normalize 'YYYY-MM-DD' or 'YYYY/MM/DD' to slash form, trimming.
 * @param {unknown} value
 * @returns {string}
 */
function normalizeRenderDateKey(value) {
  if (typeof value !== 'string') return ''
  return value.trim().replace(/-/g, '/').slice(0, 10)
}

/**
 * 2026-06-03 W2 (Codex pre-flight §Step 3): three calling shapes are
 * supported. The original `(report)` form preserves prior callers.
 * The new `(report, renderContext)` and `({ report, context })` forms
 * also block writes when an archive (cross-date) report is paired with
 * a current-only context — see Cluster C Stage 1 in
 * `docs/decisions/2026-06-03-daily-surface-selector.md`.
 *
 * @param {any} reportOrBundle
 * @param {any} [maybeContext]
 * @returns {boolean}
 */
export function isPrintableDailyReport(reportOrBundle, maybeContext) {
  let report = reportOrBundle
  let context = maybeContext
  if (
    reportOrBundle &&
    typeof reportOrBundle === 'object' &&
    !Array.isArray(reportOrBundle) &&
    'report' in reportOrBundle &&
    maybeContext === undefined
  ) {
    report = reportOrBundle.report
    context = reportOrBundle.context
  }
  // 2026-06-09 PR #414 — when the surface is exporting a past archive,
  // accept SUMMARY tier and skip the t1-confirmed stage check. The
  // analysisStage of a historical archive is frozen at whatever tier the
  // late-night run reached (often t0-preliminary for archives where the AI
  // step never finalized). Today's export still requires FULL + t1 so a
  // live in-progress report never produces a half-finished PDF.
  const isPastArchiveExport =
    context != null && typeof context === 'object' && Boolean(context.isPastArchiveExport)
  if (isFixedFormatDailyReport(report)) {
    if (!isUsableDailyReport(report, 'summary')) return false
    if (!isPastArchiveExport && !stagePolicyAllowsReady(report?.analysisStage)) return false
  } else if (isPastArchiveExport) {
    if (!isUsableDailyReport(report, 'summary')) return false
  } else if (
    !isUsableDailyReport(report, 'full') ||
    !stagePolicyAllowsReady(report?.analysisStage)
  ) {
    return false
  }
  // Old (1-arg) shape behaves exactly as before.
  if (context == null) return true
  // Cross-date archive PDF block: when reportDateKey !== todayDateKey
  // AND at least one of holdings/morning note tier is 'current', refuse
  // the print payload write. Same-day t1 archive (reportDateKey ===
  // todayDateKey) stays allowed. Historical snapshot tier on both sides
  // unlocks W3+ cross-date export.
  const reportDateKey =
    normalizeRenderDateKey(context.reportDateKey) ||
    normalizeRenderDateKey(report?.marketDate || report?.displayDate || report?.date)
  const todayDateKey = normalizeRenderDateKey(context.todayDateKey)
  if (!reportDateKey || !todayDateKey || reportDateKey === todayDateKey) return true
  const holdingsTier =
    typeof context.holdingsSnapshotTier === 'string' ? context.holdingsSnapshotTier : 'none'
  const morningTier =
    typeof context.morningNoteSnapshotTier === 'string' ? context.morningNoteSnapshotTier : 'none'
  const eitherIsCurrent = holdingsTier === 'current' || morningTier === 'current'
  return !eitherIsCurrent
}

/**
 * Compute a holdings-derived total market value when the upstream
 * canonical panel context did not provide one, so the print payload
 * never reports `0`.
 *
 * Priority per holding: explicit `value` > `price * qty` > 0.
 *
 * @param {Array<Record<string, any>> | null | undefined} holdings
 * @returns {number}
 */
export function sumHoldingsMarketValue(holdings) {
  return safeArray(holdings).reduce((sum, holding) => {
    const explicit = parseFormattedNumber(holding?.value)
    if (explicit != null && explicit > 0) return sum + explicit
    const price = parseFormattedNumber(holding?.price)
    const qty = parseFormattedNumber(holding?.qty)
    if (price != null && qty != null && price > 0 && qty > 0) {
      return sum + calculateHoldingMarketValue(price, qty)
    }
    return sum
  }, 0)
}

function pickTopContributors(changes, count = 3) {
  return safeArray(changes)
    .map((c) => ({ row: c, todayPnl: parseTodayPnl(c?.todayPnl) }))
    .filter((entry) => entry.todayPnl != null)
    .sort((a, b) => Math.abs(b.todayPnl) - Math.abs(a.todayPnl))
    .slice(0, count)
    .map(({ row: c, todayPnl }) => ({
      code: String(c.code || ''),
      name: String(c.name || ''),
      todayPnl,
    }))
}

function resolveConfirmedHoldingQty(holding) {
  if (isInvalidQtyLike(holding)) return null
  const parsedQty = parseFormattedNumber(holding?.qty)
  if (parsedQty != null) return parsedQty
  if (
    holding != null &&
    typeof holding === 'object' &&
    !Object.prototype.hasOwnProperty.call(holding, 'qty')
  ) {
    return 0
  }
  return null
}

function holdingMarketValue(holding) {
  if (isInvalidQtyLike(holding) || isMissingPriceLike(holding)) return null
  const hasExplicitValue =
    holding != null &&
    typeof holding === 'object' &&
    Object.prototype.hasOwnProperty.call(holding, 'value') &&
    holding.value !== undefined &&
    holding.value !== null
  const explicit = parseFormattedNumber(holding?.value)
  if (explicit != null && explicit > 0) return explicit
  const confirmedQty = resolveConfirmedHoldingQty(holding)
  if (confirmedQty == null) return null
  const price = parseFormattedNumber(holding?.price)
  if (price != null && price > 0) {
    if (confirmedQty <= 0) return 0
    return calculateHoldingMarketValue(price, confirmedQty)
  }
  if (hasExplicitValue && explicit == null) return null
  if (confirmedQty <= 0) return 0
  return null
}

function holdingIndustry(holding) {
  return String(holding?.industry || holding?.sector || '其他').trim() || '其他'
}

function firstNonEmptyString(values) {
  for (const value of values) {
    if (typeof value !== 'string' && typeof value !== 'number') continue
    const text = String(value).trim()
    if (text) return text
  }
  return ''
}

function stockMetaIndustry(code) {
  const normalizedCode = String(code || '').trim()
  if (!normalizedCode) return ''
  const meta = STOCK_META?.[normalizedCode]
  return firstNonEmptyString([meta?.industry, meta?.sector])
}

function rollCallIndustry(holding, change) {
  return (
    stockMetaIndustry(holding?.code) ||
    firstNonEmptyString([
      holding?.industry,
      holding?.sector,
      holding?.industryName,
      holding?.category,
      holding?.dossier?.industry,
      holding?.dossier?.sector,
      change?.industry,
      change?.industryName,
      change?.sector,
    ]) ||
    '其他'
  )
}

/**
 * @param {string} industry
 * @returns {RollCallIndustryGroup}
 */
function rollCallIndustryGroup(industry) {
  const text = String(industry || '').trim()
  if (!text) return 'other'
  if (/金融|銀行|金控|證券|保險|投信/.test(text)) return 'finance'
  if (/半導體|IC|晶圓|記憶體|矽|封測|CoWoS|IP|ASIC|晶片/.test(text)) return 'ai_semi'
  if (/散熱|代工|PCB|材料|載板|ABF|伺服器|伺服|ODM|EMS|光通訊|電感|被動元件/.test(text)) {
    return 'semi_downstream'
  }
  return 'other'
}

function canDeriveHoldingPnl(holding) {
  if (!holding || typeof holding !== 'object') return false
  const qty = toNullableNumber(holding.qty)
  const cost = toNullableNumber(holding.cost)
  const price = toNullableNumber(holding.price)
  const value = toNullableNumber(holding.value)
  return qty != null && qty > 0 && cost != null && (price != null || (value != null && value > 0))
}

function holdingCumulativePnl(holding) {
  const stored = toNullableNumber(holding?.pnl)
  if (stored != null) return stored
  if (!canDeriveHoldingPnl(holding)) return null
  const derived = getHoldingUnrealizedPnl(holding)
  return Number.isFinite(derived) ? Number(derived) : null
}

/**
 * Read the unrounded exact today P&L carried on a roll-call row (falling back to `todayPnl` only
 * when a caller constructed a minimal row without `exactTodayPnl`).
 *
 * @param {Record<string, any> | null | undefined} row
 * @returns {number | null}
 */
function rowExactTodayPnl(row) {
  if (!row || typeof row !== 'object') return null
  if ('exactTodayPnl' in row) return parseTodayPnl(row.exactTodayPnl)
  return parseTodayPnl(row.todayPnl)
}

/**
 * Format omitted-row reasons for daily print summaries and group headers.
 *
 * @param {{ missingPriceCount?: number, missingQtyCount?: number, missingPrevCloseCount?: number, missingOtherCount?: number } | null | undefined} counts
 * @param {string} [prefix='少算 ']
 * @returns {string}
 */
export function formatPrintOmissionSuffix(counts, prefix = '少算 ') {
  const missingPriceCount =
    typeof counts?.missingPriceCount === 'number' && counts.missingPriceCount > 0
      ? counts.missingPriceCount
      : 0
  const missingQtyCount =
    typeof counts?.missingQtyCount === 'number' && counts.missingQtyCount > 0
      ? counts.missingQtyCount
      : 0
  const missingPrevCloseCount =
    typeof counts?.missingPrevCloseCount === 'number' && counts.missingPrevCloseCount > 0
      ? counts.missingPrevCloseCount
      : 0
  const missingOtherCount =
    typeof counts?.missingOtherCount === 'number' && counts.missingOtherCount > 0
      ? counts.missingOtherCount
      : 0
  const parts = []
  if (missingPriceCount > 0) parts.push(`${prefix}${missingPriceCount} 檔無報價`)
  if (missingQtyCount > 0) parts.push(`${prefix}${missingQtyCount} 檔股數讀不到`)
  if (missingPrevCloseCount > 0) parts.push(`${missingPrevCloseCount} 檔缺前一天收盤，不算漲跌`)
  if (missingOtherCount > 0) parts.push(`${prefix}${missingOtherCount} 檔缺今日損益`)
  return parts.length > 0 ? `（${parts.join('、')}）` : ''
}

/**
 * Single canonical missing-data classification for a roll-call row.
 * Returns null when today's move is present.
 *
 * @param {Record<string, any>} holding
 * @param {Record<string, any> | null} change
 * @param {boolean} invalidQty
 * @param {number | null} changePct
 * @param {number | null} todayPnl
 * @returns {'missing-qty' | 'missing-price' | 'missing-prev-close' | 'other' | null}
 */
function resolveRollCallMissingReason(holding, change, invalidQty, changePct, todayPnl) {
  if (invalidQty) return 'missing-qty'
  const priceVal = toNullableNumber(holding?.price ?? holding?.dayQuote?.price)
  const hasClose =
    !isMissingPriceLike(holding) && hasDayQuote(holding) && priceVal != null && priceVal > 0
  if (!hasClose) return 'missing-price'
  if (todayPnl != null) return null
  if (change && changePct == null) return 'missing-prev-close'
  return 'other'
}

/**
 * Count missing reasons strictly from each row's `missingReason` field.
 *
 * @param {Array<Record<string, any>> | null | undefined} rows
 * @returns {{ missingPriceCount: number, missingQtyCount: number, missingPrevCloseCount: number, missingOtherCount: number }}
 */
function countRollCallMissingReasons(rows) {
  let missingPriceCount = 0
  let missingQtyCount = 0
  let missingPrevCloseCount = 0
  let missingOtherCount = 0
  for (const row of safeArray(rows)) {
    const reason =
      row?.missingReason !== undefined
        ? row.missingReason
        : row?.invalidQty
          ? 'missing-qty'
          : parseTodayPnl(row?.todayPnl) == null
            ? 'missing-price'
            : null
    if (reason === 'missing-qty') missingQtyCount += 1
    else if (reason === 'missing-price') missingPriceCount += 1
    else if (reason === 'missing-prev-close') missingPrevCloseCount += 1
    else if (reason === 'other') missingOtherCount += 1
  }
  return { missingPriceCount, missingQtyCount, missingPrevCloseCount, missingOtherCount }
}

/**
 * Pair holdings with changes once and build P7 roll-call rows alongside unmatched change rows.
 *
 * @param {Array<Record<string, any>> | null | undefined} holdings
 * @param {Array<Record<string, any>> | null | undefined} changes
 * @returns {{ rows: Array<RollCallRow>, unmatchedChanges: Array<Record<string, any>> }}
 */
function buildRollCallRowsWithUnmatched(holdings, changes) {
  const { paired, unmatchedChanges } = pairDailyChanges(holdings, changes)
  const rows = paired
    .map(({ holding, change }) => {
      const code = String(holding?.code || '').trim()
      if (!code) return null
      const industry = rollCallIndustry(holding, change)
      const invalidQty = isInvalidQtyLike(holding) || change?.integrityIssue === 'invalid-qty'
      const changePct = toNullableNumber(change?.changePct)
      const todayPnl = parseTodayPnl(change?.todayPnl)
      const exactTodayPnl = change
        ? resolveRowExactTodayPnl(change, { storedTodayPnl: todayPnl })
        : null
      const missingReason = resolveRollCallMissingReason(
        holding,
        change,
        invalidQty,
        changePct,
        todayPnl
      )
      return {
        code,
        name: firstNonEmptyString([holding?.name, change?.name, code]),
        industry,
        industryGroup: rollCallIndustryGroup(industry),
        changePct,
        todayPnl,
        exactTodayPnl,
        cumulativePnl: holdingCumulativePnl(holding),
        daysHeld: null,
        missingReason,
        ...(invalidQty ? { invalidQty: true } : {}),
      }
    })
    .filter((row) => row !== null)
  return { rows, unmatchedChanges }
}

/**
 * Build the P7 roll-call roster from holdings, not changes, so a holding
 * without a today-change row still prints with placeholders.
 *
 * @param {Array<Record<string, any>> | null | undefined} holdings
 * @param {Array<Record<string, any>> | null | undefined} changes
 * @returns {Array<RollCallRow>}
 */
export function buildRollCallRows(holdings, changes) {
  return buildRollCallRowsWithUnmatched(holdings, changes).rows
}

const THEME_SECTION_GROUPS = /** @type {const} */ ([
  { id: 'ai_semi', title: 'AI · 半導體' },
  { id: 'semi_downstream', title: '半導體下游' },
  { id: 'finance', title: '金融' },
  { id: 'other', title: '其他' },
])

/**
 * @param {unknown} id
 * @returns {id is RollCallIndustryGroup}
 */
function isRollCallIndustryGroup(id) {
  return id === 'ai_semi' || id === 'semi_downstream' || id === 'finance' || id === 'other'
}

/**
 * @param {Record<string, any>} row
 * @returns {RollCallIndustryGroup}
 */
function normalizeThemeIndustryGroup(row) {
  const explicit = String(row?.industryGroup || '').trim()
  if (isRollCallIndustryGroup(explicit)) return explicit
  return rollCallIndustryGroup(row?.industry)
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function normalizeThemeNarrative(value) {
  if (typeof value === 'string') {
    const text = value.trim()
    return text || null
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const rec = /** @type {Record<string, unknown>} */ (value)
    if (typeof rec.narrative === 'string') {
      const text = rec.narrative.trim()
      return text || null
    }
  }
  return null
}

function formatSignedMoneyForNarrative(value) {
  const rounded = roundForSignedDisplay(roundDecimal(value, 0), 0)
  if (rounded == null) return '—'
  return `${rounded >= 0 ? '+' : ''}${rounded.toLocaleString('en-US')}`
}

export function formatSignedPctForNarrative(value) {
  // SWEEP-20 (#34): guard null/blank BEFORE Number() — Number(null)===0 / Number('')===0 would render a
  // FABRICATED "0.00%" for a missing changePct instead of the "--" placeholder (the missing-as-zero trap).
  if (value == null || (typeof value === 'string' && value.trim() === '')) return '--'
  const number = Number(value)
  if (!Number.isFinite(number)) return '--'
  // SWEEP-20 (#34): derive the sign from the ROUNDED value, not the raw one. Basing it on the raw value
  // made a tiny magnitude that rounds to 0.00% render a misleading "-0.00%" (e.g. -0.001 → "-0.00%").
  // A value that rounds to zero has no meaningful sign — emit "0.00%" (covers both -0 and +0).
  const rounded = Number(number.toFixed(2))
  if (rounded === 0) return '0.00%'
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(2)}%`
}

/**
 * @param {RollCallRow} row
 * @returns {number}
 */
function themeRowTodayPnl(row) {
  const pnl = parseTodayPnl(row?.todayPnl)
  return pnl == null ? 0 : pnl
}

/**
 * @param {RollCallRow} row
 * @returns {number}
 */
function themeRowChangePct(row) {
  const pct = toNullableNumber(row?.changePct)
  return pct == null ? 0 : pct
}

/**
 * @param {RollCallRow[]} rows
 * @param {'champion' | 'laggard'} mode
 * @returns {RollCallRow | null}
 */
function pickThemeEdgeRow(rows, mode) {
  const withTodayPnl = rows.filter((row) => parseTodayPnl(row?.todayPnl) != null)
  if (withTodayPnl.length === 0) return null
  const sorted = withTodayPnl.slice().sort((a, b) => {
    const pnlDiff = themeRowTodayPnl(a) - themeRowTodayPnl(b)
    if (pnlDiff !== 0) return mode === 'champion' ? -pnlDiff : pnlDiff
    const pctDiff = themeRowChangePct(a) - themeRowChangePct(b)
    if (pctDiff !== 0) return mode === 'champion' ? -pctDiff : pctDiff
    return String(a.code).localeCompare(String(b.code), 'zh-Hant')
  })
  return sorted[0] || null
}

/**
 * Deterministic, fact-only fallback for P3-P5 theme chapters.
 *
 * @param {string} groupTitle
 * @param {RollCallRow[]} holdings
 * @param {number | null} groupContribution
 * @param {number | null} groupReturnPct
 * @param {{ missingPriceCount?: number, missingQtyCount?: number }} [omissions]
 * @returns {string}
 */
function composeThemeNarrative(
  groupTitle,
  holdings,
  groupContribution,
  groupReturnPct,
  omissions = {}
) {
  const rows = safeArray(holdings)
  if (rows.length === 0) {
    return `今天 ${groupTitle} 群 0 檔 · 群淨貢獻 ${formatSignedMoneyForNarrative(null)}。`
  }
  const champion = pickThemeEdgeRow(rows, 'champion')
  const laggard = pickThemeEdgeRow(rows, 'laggard')
  const laggardTodayPnl = parseTodayPnl(laggard?.todayPnl)
  const showLaggard = Boolean(
    laggard &&
    champion &&
    laggard.code !== champion.code &&
    laggardTodayPnl != null &&
    laggardTodayPnl < 0
  )
  const omissionNote =
    groupContribution != null ? formatPrintOmissionSuffix(omissions, '少算 ') : ''
  const lines = [
    `今天 ${groupTitle} 群 ${rows.length} 檔 · 群淨貢獻 ${formatSignedMoneyForNarrative(
      groupContribution
    )}${omissionNote}。`,
  ]
  if (rows.length === 1) {
    const onlyRow = rows[0]
    lines.push(
      `單一持股: ${onlyRow.name || onlyRow.code} ${formatSignedPctForNarrative(
        onlyRow.changePct
      )}。`
    )
  } else if (champion && showLaggard && laggard) {
    lines.push(
      `領頭: ${champion.name || champion.code} ${formatSignedPctForNarrative(
        champion.changePct
      )}; 拖累: ${laggard.name || laggard.code} ${formatSignedPctForNarrative(laggard.changePct)}。`
    )
  } else if (champion) {
    lines.push(
      `領頭: ${champion.name || champion.code} ${formatSignedPctForNarrative(champion.changePct)}。`
    )
  }
  lines.push(`群平均報酬 ${formatSignedPctForNarrative(groupReturnPct)}。`)
  return lines.join('\n')
}

/**
 * @param {RollCallRow[]} rows
 * @returns {number | null} weighted/equal-weight average changePct, or null when NO row has a
 *   resolvable changePct (an all-missing group's average is unknown, not 0).
 */
export function computeThemeReturnPct(rows) {
  let weightedSum = 0
  let totalWeight = 0
  let equalSum = 0
  let equalCount = 0
  for (const row of rows) {
    const pct = toNullableNumber(row?.changePct)
    if (pct == null) continue
    equalSum += pct
    equalCount += 1
    const todayWeight = Math.abs(themeRowTodayPnl(row))
    if (todayWeight > 0) {
      weightedSum += pct * todayWeight
      totalWeight += todayWeight
    }
  }
  if (totalWeight > 0) return weightedSum / totalWeight
  // SWEEP-20 (#34, R2): when NO row has a resolvable changePct (equalCount === 0), the group's average
  // return is UNKNOWN, not 0 — returning 0 fabricated "群平均報酬 0.00%" for an all-missing theme.
  // Return null so it renders "--" via formatSignedPctForNarrative (only stored + displayed, no math).
  return equalCount > 0 ? equalSum / equalCount : null
}

/**
 * Single shared group-contribution summation for both P3-P5 theme sections and P7 roll-call group
 * headers. Reads only the `exactTodayPnl` carried on each roll-call row and delegates to
 * `sumExactTodayPnl`.
 *
 * @param {Array<Record<string, any>> | null | undefined} rollCallRows
 * @returns {Record<RollCallIndustryGroup, number | null>}
 */
export function buildRollCallGroupTotals(rollCallRows) {
  /** @type {Map<RollCallIndustryGroup, Array<number | null>>} */
  const exactByGroup = new Map(THEME_SECTION_GROUPS.map((group) => [group.id, []]))
  for (const rawRow of safeArray(rollCallRows)) {
    if (!rawRow || typeof rawRow !== 'object') continue
    const code = String(rawRow.code || '').trim()
    if (!code) continue
    const groupId = normalizeThemeIndustryGroup(rawRow)
    exactByGroup.get(groupId)?.push(rowExactTodayPnl(rawRow))
  }
  return /** @type {Record<RollCallIndustryGroup, number | null>} */ (
    Object.fromEntries(
      THEME_SECTION_GROUPS.map((group) => [
        group.id,
        sumExactTodayPnl(exactByGroup.get(group.id) || []).total,
      ])
    )
  )
}

/**
 * Fixed reports prefer exact amounts when rounding errors cancel across industries.
 * Re-export legacy reports with their original row-rounded subtotals whenever those
 * rows reconcile with the cover, even if the exact sum also matches.
 * @template {{ todayPnl: number | null, exactTodayPnl?: number | null }} T
 * @param {T[]} rows
 * @param {number | null} totalTodayPnl
 * @param {boolean} isFixedReport
 */
function reconcileRowsWithCover(rows, totalTodayPnl, isFixedReport) {
  if (totalTodayPnl == null) return rows
  if (isFixedReport && sumExactTodayPnl(rows.map(rowExactTodayPnl)).total === totalTodayPnl) {
    return rows
  }
  const storedTotal = sumExactTodayPnl(rows.map((row) => row.todayPnl)).total
  return storedTotal === totalTodayPnl
    ? rows.map((row) => ({ ...row, exactTodayPnl: row.todayPnl }))
    : rows
}

/**
 * Mirror the renderer's `payload.changes` fallback when `rollCallRows` is empty so
 * `rollCallGroupTotals` always sums the exact same row source the P7 detail table renders.
 *
 * @param {Array<Record<string, any>>} safeChanges
 * @param {Array<Record<string, any>>} enrichedChanges
 * @param {number | null} totalTodayPnl
 * @param {boolean} isFixedReport
 * @returns {Array<Record<string, any>>}
 */
function buildChangeRollCallRowsForTotals(
  safeChanges,
  enrichedChanges,
  totalTodayPnl,
  isFixedReport
) {
  const baseRows = safeChanges
    .map((change, idx) => {
      const code = String(change?.code || '').trim()
      if (!code) return null
      const industry = firstNonEmptyString([enrichedChanges[idx]?.industry, '其他']) || '其他'
      const todayPnl = parseTodayPnl(change?.todayPnl)
      const exactTodayPnl = resolveRowExactTodayPnl(change, { storedTodayPnl: todayPnl })
      return {
        code,
        industry,
        industryGroup: rollCallIndustryGroup(industry),
        todayPnl,
        exactTodayPnl,
      }
    })
    .filter((row) => row !== null)
  return reconcileRowsWithCover(baseRows, totalTodayPnl, isFixedReport)
}

/**
 * @param {Array<Record<string, any>> | null | undefined} rollCallRows
 * @param {Record<string, any> | null | undefined} dailyReport
 * @returns {Array<DailyPrintThemeSection>}
 */
export function buildThemeSections(rollCallRows, dailyReport) {
  const groupTotals = buildRollCallGroupTotals(rollCallRows)
  /** @type {Map<RollCallIndustryGroup, RollCallRow[]>} */
  const byGroup = new Map(THEME_SECTION_GROUPS.map((group) => [group.id, []]))
  for (const rawRow of safeArray(rollCallRows)) {
    if (!rawRow || typeof rawRow !== 'object') continue
    const code = String(rawRow.code || '').trim()
    if (!code) continue
    const industryGroup = normalizeThemeIndustryGroup(rawRow)
    const invalidQty =
      Boolean(rawRow.invalidQty) ||
      rawRow.integrityIssue === 'invalid-qty' ||
      isInvalidQtyLike(rawRow)
    const row = /** @type {RollCallRow} */ ({
      code,
      name: firstNonEmptyString([rawRow.name, code]),
      industry: firstNonEmptyString([rawRow.industry, '其他']),
      industryGroup,
      changePct: toNullableNumber(rawRow.changePct),
      todayPnl: parseTodayPnl(rawRow.todayPnl),
      ...('exactTodayPnl' in rawRow ? { exactTodayPnl: parseTodayPnl(rawRow.exactTodayPnl) } : {}),
      cumulativePnl: toNullableNumber(rawRow.cumulativePnl),
      daysHeld: toNullableNumber(rawRow.daysHeld),
      ...(rawRow.missingReason !== undefined ? { missingReason: rawRow.missingReason } : {}),
      ...(invalidQty ? { invalidQty: true } : {}),
    })
    byGroup.get(industryGroup)?.push(row)
  }

  const themeNarratives =
    dailyReport?.themeNarratives && typeof dailyReport.themeNarratives === 'object'
      ? dailyReport.themeNarratives
      : {}

  const sections = THEME_SECTION_GROUPS.map((group) => {
    const holdings = byGroup.get(group.id) || []
    if (holdings.length === 0) return null
    const { missingPriceCount, missingQtyCount, missingPrevCloseCount, missingOtherCount } =
      countRollCallMissingReasons(holdings)
    const groupContribution = groupTotals[group.id] ?? null
    const missingTodayPnlCount =
      missingPriceCount + missingQtyCount + missingPrevCloseCount + missingOtherCount
    const groupReturnPct = computeThemeReturnPct(holdings)
    const llmNarrative = normalizeThemeNarrative(themeNarratives?.[group.id])
    return {
      id: group.id,
      title: group.title,
      holdings,
      groupContribution,
      missingTodayPnlCount,
      ...(missingPriceCount > 0 ? { missingPriceCount } : {}),
      ...(missingQtyCount > 0 ? { missingQtyCount } : {}),
      ...(missingPrevCloseCount > 0 ? { missingPrevCloseCount } : {}),
      ...(missingOtherCount > 0 ? { missingOtherCount } : {}),
      groupReturnPct,
      narrative:
        llmNarrative ||
        composeThemeNarrative(group.title, holdings, groupContribution, groupReturnPct, {
          missingPriceCount,
          missingQtyCount,
          missingPrevCloseCount,
          missingOtherCount,
        }),
    }
  }).filter((section) => section !== null)

  if (sections.length <= 3) return sections

  const skipId =
    sections.length === THEME_SECTION_GROUPS.length &&
    sections.some((section) => section.id === 'other')
      ? 'other'
      : sections
          .slice()
          .sort(
            (a, b) =>
              (a.groupContribution == null ? -1 : Math.abs(a.groupContribution)) -
                (b.groupContribution == null ? -1 : Math.abs(b.groupContribution)) ||
              THEME_SECTION_GROUPS.findIndex((group) => group.id === a.id) -
                THEME_SECTION_GROUPS.findIndex((group) => group.id === b.id)
          )[0]?.id
  return sections.filter((section) => section.id !== skipId).slice(0, 3)
}

function groupByIndustry(holdings) {
  /** @type {Map<string, string[]>} */
  const map = new Map()
  for (const h of safeArray(holdings)) {
    const industry = holdingIndustry(h)
    const code = String(h?.code || '').trim()
    if (!code) continue
    const bucket = map.get(industry) || []
    bucket.push(code)
    map.set(industry, bucket)
  }
  return Array.from(map.entries()).map(([industry, codes]) => ({ industry, codes }))
}

function quotedHoldingMarketValue(holding) {
  if (isInvalidQtyLike(holding) || isMissingPriceLike(holding) || !hasDayQuote(holding)) {
    return null
  }
  if (holding?.dayQuote?.current && holding.dayQuote.price != null) {
    const dayPrice = parseFormattedNumber(holding.dayQuote.price)
    if (dayPrice == null || !(dayPrice > 0)) return null
    const confirmedQty = resolveConfirmedHoldingQty(holding)
    if (confirmedQty == null) return null
    if (confirmedQty <= 0) return 0
    return calculateHoldingMarketValue(dayPrice, confirmedQty)
  }
  return holdingMarketValue(holding)
}

/**
 * Top single-holding by market value. Returns `null` if no holding has
 * a usable market value, so the print page can render `--`.
 *
 * @param {Array<Record<string, any>> | null | undefined} holdings
 * @param {number} portfolioTotal
 * @returns {{ code: string, name: string, value: number, weightPct: number, industry: string } | null}
 */
export function pickTopHolding(holdings, portfolioTotal) {
  if (!Number.isFinite(portfolioTotal) || portfolioTotal <= 0) return null
  const safeTotal = portfolioTotal
  let best = null
  let bestValue = 0
  for (const h of safeArray(holdings)) {
    if (isInvalidQtyLike(h) || !hasDayQuote(h)) continue
    const value = quotedHoldingMarketValue(h)
    if (value != null && value > bestValue) {
      best = h
      bestValue = value
    }
  }
  if (!best || bestValue <= 0) return null
  return {
    code: String(best?.code || ''),
    name: String(best?.name || ''),
    value: bestValue,
    weightPct: (bestValue / safeTotal) * 100,
    industry: holdingIndustry(best),
  }
}

/**
 * Industry-level allocation breakdown. Each row carries weight %,
 * holding count, and the aggregated today P&L for that industry. Used
 * by P6 donut + legend and P7 group headers.
 *
 * Accepts either pre-paired `{ rollCallRows, unmatchedChanges }` (from `normalizeDailyPrintPayload`,
 * avoiding any second pairing) or a raw `changes` array (which delegates once to
 * `buildRollCallRowsWithUnmatched`). Reads every holding's today P&L strictly from `rollCallRows`.
 *
 * @param {Array<Record<string, any>> | null | undefined} holdings
 * @param {Array<Record<string, any>> | { rollCallRows: Array<Record<string, any>>, unmatchedChanges?: Array<Record<string, any>> } | null | undefined} changesOrPaired
 * @param {number} portfolioTotal
 * @returns {Array<{ industry: string, value: number | null, weightPct: number | null, count: number, pricedCount: number, todayPnl: number | null, todayPnlCount: number }>}
 */
export function buildIndustryAllocation(holdings, changesOrPaired, portfolioTotal) {
  const safeTotal = Number.isFinite(portfolioTotal) && portfolioTotal > 0 ? portfolioTotal : 0
  const { rows: rollCallRows, unmatchedChanges } =
    changesOrPaired &&
    !Array.isArray(changesOrPaired) &&
    typeof changesOrPaired === 'object' &&
    Array.isArray(changesOrPaired.rollCallRows)
      ? {
          rows: changesOrPaired.rollCallRows,
          unmatchedChanges: safeArray(changesOrPaired.unmatchedChanges),
        }
      : buildRollCallRowsWithUnmatched(holdings, changesOrPaired)
  /** @type {Map<string, { industry: string, value: number, count: number, pricedCount: number, exactPnls: number[] }>} */
  const buckets = new Map()
  const missingPriceCodes = new Set()
  let rollCallIndex = 0
  for (const h of safeArray(holdings)) {
    const industry = holdingIndustry(h)
    const invalidQty = isInvalidQtyLike(h)
    const missingPrice = isMissingPriceLike(h) || !hasDayQuote(h)
    const uncomputable = invalidQty || missingPrice
    const code = String(h?.code || '').trim()
    if (uncomputable && code) missingPriceCodes.add(code)
    const bucket = buckets.get(industry) || {
      industry,
      value: 0,
      count: 0,
      pricedCount: 0,
      exactPnls: [],
    }
    bucket.count += 1
    if (!uncomputable) {
      const val = quotedHoldingMarketValue(h)
      if (val != null) {
        bucket.value += val
        bucket.pricedCount += 1
      }
    }
    if (code) {
      const row = rollCallRows[rollCallIndex]
      rollCallIndex += 1
      if (!uncomputable && row) {
        const exactPnl = rowExactTodayPnl(row)
        if (exactPnl != null) bucket.exactPnls.push(exactPnl)
      }
    }
    buckets.set(industry, bucket)
  }
  for (const c of unmatchedChanges) {
    const code = String(c?.code || '').trim()
    if (code && missingPriceCodes.has(code)) continue
    const exactPnl = resolveRowExactTodayPnl(c)
    if (exactPnl == null) continue
    const bucket = buckets.get('其他') || {
      industry: '其他',
      value: 0,
      count: 0,
      pricedCount: 0,
      exactPnls: [],
    }
    bucket.exactPnls.push(exactPnl)
    buckets.set('其他', bucket)
  }
  return Array.from(buckets.values())
    .map((row) => {
      const value = row.pricedCount > 0 || row.count === 0 ? row.value : null
      const { total: todayPnl, count: todayPnlCount } = sumExactTodayPnl(row.exactPnls)
      return {
        industry: row.industry,
        value,
        count: row.count,
        pricedCount: row.pricedCount,
        todayPnl,
        todayPnlCount,
        weightPct: safeTotal > 0 && value != null ? (value / safeTotal) * 100 : null,
      }
    })
    .sort((a, b) => (b.value ?? 0) - (a.value ?? 0))
}

/**
 * Bucket counts of `changes[]` by tone direction, mirroring the four
 * filter chips on the daily UI. Used by P6 stat blocks.
 *
 * @param {Array<Record<string, any>> | null | undefined} changes
 * @returns {{ positiveCount: number, negativeCount: number, flatCount: number, alertCount: number }}
 */
export function summarizeChangeCounts(changes) {
  let positiveCount = 0
  let negativeCount = 0
  let flatCount = 0
  let alertCount = 0
  for (const c of safeArray(changes)) {
    // SWEEP-45: an UNKNOWN daily delta (null/undefined/non-finite — e.g. a no-昨收-baseline quote whose
    // change is null) is NOT 持平. `Number(null)` is a finite 0 that the old code counted as flat,
    // inflating the print KPI's "N 持平" with missing-data holdings. Skip unknowns; only a real finite
    // 0 is flat.
    const pct = toNullableNumber(c?.changePct)
    if (pct == null) continue
    if (pct > 3 || pct < -3) alertCount += 1
    if (pct > 0) positiveCount += 1
    else if (pct < 0) negativeCount += 1
    else flatCount += 1
  }
  return { positiveCount, negativeCount, flatCount, alertCount }
}

function enrichChangeRows(changes, holdings, portfolioTotal, hideWeights = false) {
  const safeTotal =
    !hideWeights && Number.isFinite(portfolioTotal) && portfolioTotal > 0 ? portfolioTotal : 0
  /** @type {Map<string, { value: number | null, industry: string, hasQuote: boolean }>} */
  const byCode = new Map()
  for (const h of safeArray(holdings)) {
    const code = String(h?.code || '').trim()
    if (!code) continue
    const hasQuote = !isInvalidQtyLike(h) && !isMissingPriceLike(h) && hasDayQuote(h)
    const value = hasQuote ? quotedHoldingMarketValue(h) : holdingMarketValue(h)
    byCode.set(code, {
      value,
      industry: holdingIndustry(h),
      hasQuote: hasQuote && value != null,
    })
  }
  return safeArray(changes).map((c) => {
    const code = String(c?.code || '')
    const meta = byCode.get(code) || { value: 0, industry: '其他', hasQuote: true }
    return {
      code,
      name: String(c?.name || ''),
      price: isFiniteNumber(c?.price) ? Number(c.price) : null,
      changePct: isFiniteNumber(c?.changePct) ? Number(c.changePct) : null,
      // SWEEP-45: a missing today P&L is UNKNOWN (null), not 0. The old `: 0` let a no-baseline row
      // enter the PDF P8 biggest-movers ranking where pickP8Tag classifies `>= 0` as 貢獻最大/今日順風 —
      // presenting a holding with no today move as a positive contributor. Preserve null; the P8
      // renderer filters null out.
      todayPnl: parseTodayPnl(c?.todayPnl),
      type: c?.type ? String(c.type) : '股票',
      industry: meta.industry,
      value: meta.value,
      weightPct:
        hideWeights || !meta.hasQuote || safeTotal <= 0
          ? null
          : meta.value != null && meta.value > 0
            ? (meta.value / safeTotal) * 100
            : 0,
    }
  })
}

function generatePayloadId() {
  // Codex §3.7 R0 #2 — prefer crypto.randomUUID; fall back to a sufficient
  // entropy concat so two tabs writing in the same millisecond never
  // collide on the storage key.
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  const rand = Math.floor(Math.random() * 1e9).toString(36)
  return `${Date.now().toString(36)}-${rand}`
}

/**
 * Sprint 3 commit 6 — derive P8 accountability from analysisHistory
 * so the print P8 surface stops claiming a placeholder hit-rate. Shape per
 * the commit brief:
 *
 *   { pastDays: [{ date, predicted, actual, correct }], hitRate7d, hitRate30d,
 *     streakCorrect }
 *
 *   - `predicted` is the total scored assessments (assessment-tier hits +
 *     misses); `actual` is the hit count.
 *   - `correct` is `true` when day rate ≥ 0.5, `false` when < 0.5, `null`
 *     when the day has no scored assessments and no fallback hitRate.
 *   - `pastDays` carries the latest 30 trading-day entries so P8 has
 *     enough data for both 7d and 30d surfaces.
 *   - `streakCorrect` counts consecutive `correct === true` days from
 *     the most recent entry backward.
 *
 * Returns an all-zero/empty digest when `analysisHistory` is empty or
 * missing so the renderer can render「資料累積中」 honestly instead of
 * fabricating a number.
 */
export function normalizeCutoffDateKey(value) {
  if (value == null) return ''
  const raw = String(value).trim()
  if (!raw) return ''
  const match = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/)
  if (match) {
    const year = match[1]
    const month = match[2].padStart(2, '0')
    const day = match[3].padStart(2, '0')
    if (month >= '01' && month <= '12' && day >= '01' && day <= '31') {
      return `${year}-${month}-${day}`
    }
    return ''
  }
  const parsed = Date.parse(raw)
  if (!Number.isFinite(parsed)) return ''
  return new Date(parsed).toISOString().slice(0, 10)
}

function resolveSafePrintReturnUrl(value, portfolioId, reportDate = '') {
  const candidate = typeof value === 'string' ? value.trim() : ''
  let safePid = String(portfolioId || '').trim()
  let parsedDate = ''
  if (candidate.startsWith('/') && !candidate.startsWith('//')) {
    const qIdx = candidate.indexOf('?')
    const pathname = qIdx >= 0 ? candidate.slice(0, qIdx) : candidate
    const query = qIdx >= 0 ? candidate.slice(qIdx + 1) : ''
    const pidMatch = pathname.match(/^\/portfolio\/([a-zA-Z0-9_-]{1,64})\/daily\/?$/)
    if (pidMatch && !safePid) {
      safePid = pidMatch[1]
    }
    if (query) {
      try {
        const params = new URLSearchParams(query)
        parsedDate = normalizeCutoffDateKey(params.get('date'))
      } catch {
        parsedDate = ''
      }
    }
  }
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(safePid)) {
    safePid = 'me'
  }
  const validDate = parsedDate || normalizeCutoffDateKey(reportDate)
  const basePath = `/portfolio/${encodeURIComponent(safePid)}/daily`
  return validDate ? `${basePath}?date=${validDate}` : basePath
}

const FIXED_BODY_BLOCK_IDS = new Set([
  'holdings-stale',
  'top-movers',
  'chips-flips',
  'valuation-outliers',
  'news',
  'events',
])

export function buildAccountabilityDigest(analysisHistory, maxReportDate) {
  const empty = { pastDays: [], hitRate7d: null, hitRate30d: null, streakCorrect: 0 }
  if (!Array.isArray(analysisHistory) || analysisHistory.length === 0) return empty
  const hasCutoffArg = arguments.length >= 2 && maxReportDate !== undefined
  const cutoffKey = hasCutoffArg ? normalizeCutoffDateKey(maxReportDate) : ''
  if (hasCutoffArg && !cutoffKey) {
    return { ...empty, insufficientData: true }
  }
  const scopedHistory = cutoffKey
    ? analysisHistory.filter((entry) => {
        const entryKey = normalizeCutoffDateKey(
          entry?.date || entry?.marketDate || entry?.createdAt || entry?.timestamp
        )
        return Boolean(entryKey && entryKey <= cutoffKey)
      })
    : analysisHistory
  if (scopedHistory.length === 0) return empty
  const recent30 = pickRecentTradingEntries(scopedHistory, 30)
  const pastDays = recent30.map((entry) => {
    const score = scoreEntry(entry)
    const date = String(
      entry?.date || entry?.marketDate || entry?.createdAt || entry?.timestamp || ''
    )
    if (!score) {
      return { date, predicted: 0, actual: 0, correct: null, ratePct: null }
    }
    const hasFallback = score.fallbackRate != null
    const predicted =
      Number.isFinite(score.assessmentTotal) && score.assessmentTotal > 0
        ? score.assessmentTotal
        : hasFallback
          ? 1
          : 0
    const dayRate =
      Number.isFinite(score.assessmentTotal) && score.assessmentTotal > 0
        ? // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
          Number(score.assessmentHits || 0) / score.assessmentTotal
        : score.fallbackRate != null
          ? score.fallbackRate / 100
          : null
    const correct = dayRate == null ? null : dayRate >= 0.5
    const actual = hasFallback
      ? correct === true
        ? 1
        : 0
      : Number.isFinite(score.assessmentHits)
        ? score.assessmentHits
        : 0
    // Sprint 5 Phase 1 D1 R1 (Codex review P2 legacy %) — surface the
    // per-day rate as a percent (0-100) when the entry came from a
    // legacy `hitRate` fallback. Without this the chart row could only
    // express the day as `100%` / `0%` from the binary `correct` flag,
    // losing the actual 75% / 60% / etc nuance stored in the entry.
    // Null for assessment-tier rows (callers should derive from
    // predicted/actual in that case).
    const ratePct = hasFallback ? score.fallbackRate : null
    return { date, predicted, actual, correct, ratePct }
  })
  const details7 = computeWeeklyHitRateDetails(scopedHistory, { recentTradingDays: 7 })
  const details30 = computeWeeklyHitRateDetails(scopedHistory, { recentTradingDays: 30 })
  let streakCorrect = 0
  for (const day of pastDays) {
    if (day.correct === true) streakCorrect += 1
    else break
  }
  return {
    pastDays,
    hitRate7d: details7.hitRate,
    hitRate30d: details30.hitRate,
    streakCorrect,
  }
}

/**
 * Normalize a runtime daily-report context into the print bridge schema.
 * Pure / serializable; never throws.
 *
 * @param {DailyPrintPayloadInput} ctx
 * @returns {DailyPrintPayload}
 */
export function normalizeDailyPrintPayload(ctx) {
  const safeCtx = ctx || /** @type {DailyPrintPayloadInput} */ ({ dailyReport: {} })
  const r = withTodayPnlCoverage(safeCtx.dailyReport || {})
  const now = Date.now()
  const aiInsightRaw = typeof r.aiInsight === 'string' ? r.aiInsight : ''
  const viewMode = String(safeCtx.viewMode || 'retail')
  // Codex §3.7 commit 2 R1 #2 + R2 #4 — `viewMode === 'insider-compressed'`
  // is the daily UI's compliance-compressed mode. The print payload
  // mirrors that policy strictly: every per-stock structured field
  // (changes / rollCallRows / topContributors / anomalies / eventCorrelations /
  // eventAssessments / needsReview / groupedHoldings) collapses to
  // `[]`, and every AI-authored free-form field (`aiInsight`,
  // `tomorrowActionCard`) collapses to empty / null because production
  // narratives routinely name individual codes ("警示集中在 2330 +
  // 2454"). Only the aggregate numeric / meta fields survive
  // (totalVal / totalTodayPnl / holdingsCount / analysisStage /
  // finmindConfirmation), enough for the print page to render the P1
  // cover + P2 aggregate today-in-brief.
  const isCompressed = viewMode === 'insider-compressed'
  const isFixedReport = isFixedFormatDailyReport(r)
  const isPastLegacyArchive = !isFixedReport && Boolean(safeCtx.isPastArchiveExport)
  const fixedStatsBlock =
    isFixedReport && Array.isArray(r.fixedMarketNote?.blocks)
      ? r.fixedMarketNote.blocks.find((block) => block?.id === 'stats')
      : null
  const fixedStatItems = Array.isArray(fixedStatsBlock?.items) ? fixedStatsBlock.items : []
  const fixedMarketValueItem = fixedStatItems.find((item) => item?.key === 'marketValue') || null
  const fixedDayPnlItem = fixedStatItems.find((item) => item?.key === 'dayPnl') || null
  const fixedMarketValueNote = isFixedReport
    ? String(fixedMarketValueItem?.note || fixedStatsBlock?.coverage || '').trim()
    : ''
  const fixedStatsFootnote = isFixedReport ? String(fixedStatsBlock?.footnote || '').trim() : ''
  const safeChanges = safeArray(r.changes).map((change) => ({
    ...change,
    financialEvidence: sanitizeTargetFinancialEvidence(change.financialEvidence, {
      code: change.code,
    }),
  }))
  // Fixed-format closing reports (and past legacy AI archives) must print only numbers stored in
  // the report itself, never live holdings. Industry comes strictly from STOCK_META (fallback 其他).
  const reportOnlyHoldings =
    isFixedReport || isPastLegacyArchive
      ? safeChanges
          .filter((change) => String(change?.code || '').trim())
          .map((change) => {
            const qty = parseFormattedNumber(change?.qty)
            const price = parseFormattedNumber(change?.price)
            return {
              code: change.code,
              name: change.name,
              type: change.type,
              industry: stockMetaIndustry(change.code) || '其他',
              sector: '',
              qty,
              price,
              value:
                qty != null && price != null && qty > 0 && price > 0
                  ? calculateHoldingMarketValue(price, qty)
                  : null,
              pnl: null,
            }
          })
      : null
  const effectiveHoldings =
    isFixedReport || isPastLegacyArchive ? reportOnlyHoldings : safeCtx.holdings
  const hasDayQuoteTags = safeArray(effectiveHoldings).some((h) => Boolean(h?.dayQuote))
  const holdingAggregate = hasDayQuoteTags
    ? summarizeDayValuation(effectiveHoldings)
    : aggregateHoldingMetrics(effectiveHoldings)
  const providedTotalVal = isFiniteNumber(safeCtx.totalVal) ? Number(safeCtx.totalVal) : null
  const totalVal = isFixedReport
    ? toNullableNumber(fixedMarketValueItem?.rawValue)
    : isPastLegacyArchive
      ? isFiniteNumber(r.totalVal)
        ? r.totalVal
        : null
      : holdingAggregate.knownMarketValue == null
        ? null
        : (providedTotalVal ?? holdingAggregate.knownMarketValue)
  const { rows: rawRollCallRows, unmatchedChanges } = buildRollCallRowsWithUnmatched(
    effectiveHoldings,
    r.changes
  )
  const baseRollCallRows = isFixedReport
    ? rawRollCallRows.map((row) => ({ ...row, cumulativePnl: null }))
    : rawRollCallRows
  const rollCallCounts = countRollCallMissingReasons(baseRollCallRows)
  const missingPriceCount = rollCallCounts.missingPriceCount
  const missingQtyCount = rollCallCounts.missingQtyCount
  const missingPrevCloseCount = rollCallCounts.missingPrevCloseCount
  const missingOtherCount = rollCallCounts.missingOtherCount
  const fixedHasPartialQuotes =
    isFixedReport &&
    (missingPriceCount > 0 ||
      (isFiniteNumber(r.dataCoverage?.quotedCount) &&
        isFiniteNumber(r.dataCoverage?.quotableCount) &&
        r.dataCoverage.quotedCount < r.dataCoverage.quotableCount))
  const todayPnlRead = readReportTodayPnl(r)
  const allTodayPnlMissing = todayPnlRead.isUnavailable
  // Keep `Number(r.totalTodayPnl)` verbatim until raw-number-ratchet disposition is signed off.
  const reportTodayPnl = allTodayPnlMissing
    ? null
    : (todayPnlRead.totalTodayPnl ??
      (isFiniteNumber(r.totalTodayPnl) ? Number(r.totalTodayPnl) : null))
  const totalTodayPnl = allTodayPnlMissing
    ? null
    : isFixedReport
      ? (parseTodayPnl(fixedDayPnlItem?.rawValue) ?? reportTodayPnl)
      : reportTodayPnl
  const rollCallRows = reconcileRowsWithCover(baseRollCallRows, totalTodayPnl, isFixedReport)
  // Fixed reports copy the report's own saved return % directly without touching live holdings.
  // Legacy AI reports call the same `summarizeDayValuation` entry that daily page and home use:
  // - live dayQuote-tagged holdings (`!safeCtx.isPastArchiveExport && hasDayQuoteTags`) read
  //   `holdingAggregate.today.todayRetPct` directly (matches daily page even under partial quote coverage);
  // - untagged / past-archive legacy callers feed `(totalVal, totalTodayPnl)` into `summarizeDayValuation`
  //   so there is no hand-copied denominator formula.
  const explicitReportReturnPct = toNullableNumber(r.totalTodayPnlPct ?? r.todayTotalPnlPct)
  const useLiveTaggedValuation = !safeCtx.isPastArchiveExport && hasDayQuoteTags
  const legacyReturnValuation =
    !isFixedReport &&
    !allTodayPnlMissing &&
    explicitReportReturnPct == null &&
    !useLiveTaggedValuation &&
    totalVal != null &&
    totalVal > 0 &&
    totalTodayPnl != null
      ? summarizeDayValuation([
          {
            qty: 1,
            dayQuote: { current: true, price: totalVal, change: totalTodayPnl },
          },
        ])
      : null
  const portfolioReturnPct = allTodayPnlMissing
    ? null
    : isFixedReport
      ? toNullableNumber(fixedDayPnlItem?.rawPct)
      : (explicitReportReturnPct ??
        (useLiveTaggedValuation
          ? toNullableNumber(holdingAggregate.today?.todayRetPct)
          : toNullableNumber(legacyReturnValuation?.today?.todayRetPct)))
  const hasPartialQuotes =
    fixedHasPartialQuotes || (isPastLegacyArchive && (missingPriceCount > 0 || missingQtyCount > 0))
  const hasValidMarketValue = totalVal != null && Number.isFinite(totalVal) && totalVal > 0
  const hideWeights = !hasValidMarketValue || hasPartialQuotes
  const enrichedChanges = enrichChangeRows(safeChanges, effectiveHoldings, totalVal, hideWeights)
  const fixedSummary =
    isFixedReport && !isCompressed
      ? String(r.summary || '').trim() || summarizeFixedMarketNote(r.fixedMarketNote).summary
      : ''
  const fixedPlainText =
    isFixedReport && !isCompressed
      ? String(r.plainText || '').trim() || renderFixedMarketNotePlainText(r.fixedMarketNote)
      : ''
  const fixedBodyBlocks =
    isFixedReport && !isCompressed && Array.isArray(r.fixedMarketNote?.blocks)
      ? r.fixedMarketNote.blocks.filter((block) => block && FIXED_BODY_BLOCK_IDS.has(block.id))
      : []
  const fixedMissingBlock =
    isFixedReport && !isCompressed && Array.isArray(r.fixedMarketNote?.blocks)
      ? r.fixedMarketNote.blocks.find((block) => block?.id === 'missing')
      : null
  const fixedMissingItems =
    !isCompressed && fixedMissingBlock && Array.isArray(fixedMissingBlock.items)
      ? fixedMissingBlock.items.map((item) => String(item || '').trim()).filter(Boolean)
      : []
  const resolvedPortfolioId = String(
    safeCtx.renderContext?.portfolioId || safeCtx.portfolioId || ''
  )
  const resolvedReturnUrl = resolveSafePrintReturnUrl(
    safeCtx.returnUrl,
    resolvedPortfolioId,
    r.marketDate || r.displayDate || r.date || ''
  )
  const safeMarketValueNote = isCompressed ? '' : fixedMarketValueNote
  const safeStatsFootnote = isCompressed ? '' : fixedStatsFootnote
  const rawIndustryAllocation = isCompressed
    ? []
    : buildIndustryAllocation(effectiveHoldings, { rollCallRows, unmatchedChanges }, totalVal)
  const industryAllocation = hideWeights
    ? rawIndustryAllocation.map((row) => ({ ...row, weightPct: null }))
    : rawIndustryAllocation
  const rollCallTotalsSource =
    rollCallRows.length > 0
      ? rollCallRows
      : buildChangeRollCallRowsForTotals(safeChanges, enrichedChanges, totalTodayPnl, isFixedReport)
  const rollCallGroupTotals = isCompressed ? {} : buildRollCallGroupTotals(rollCallTotalsSource)
  const themeSections = isCompressed ? [] : buildThemeSections(rollCallRows, r)
  const topContributors = isCompressed ? [] : pickTopContributors(r.changes)
  // The static print script cannot import numericUtils. Keep raw amounts for ranking,
  // weights and coverage, and send only the fractional amounts visible in this view.
  const amounts = [totalVal, totalTodayPnl]
  if (!isCompressed) {
    for (const row of rollCallRows) amounts.push(row.todayPnl, row.cumulativePnl)
    for (const row of enrichedChanges) amounts.push(row.todayPnl)
    for (const row of topContributors) amounts.push(row.todayPnl)
    for (const section of themeSections) amounts.push(section.groupContribution)
    amounts.push(...Object.values(rollCallGroupTotals))
  }
  /** @type {Record<string, number>} */
  const wholeYuan = {}
  for (const amount of amounts) {
    if (amount == null || Number.isInteger(amount)) continue
    const rounded = roundDecimal(amount, 0)
    if (rounded != null) wholeYuan[String(amount)] = rounded
  }
  return {
    ...(Object.keys(wholeYuan).length ? { wholeYuan } : {}),
    schemaVersion: PRINT_PAYLOAD_SCHEMA_VERSION,
    createdAtMs: now,
    expiresAtMs: now + PRINT_PAYLOAD_TTL_MS,
    sourceReportId: String(r.id || ''),
    portfolioName: String(safeCtx.portfolioName || '') || '我的組合',
    returnUrl: resolvedReturnUrl,
    viewMode,
    partialQuotes: hasPartialQuotes,
    ...(isFixedReport
      ? {
          reportFormat: FIXED_DAILY_REPORT_FORMAT,
          fixedSummary,
          fixedMissingItems,
          fixedMarketValueNote: safeMarketValueNote,
          fixedStatsFootnote: safeStatsFootnote,
          fixedBodyBlocks,
          plainText: fixedPlainText,
        }
      : {}),
    reportDate: String(r.date || ''),
    reportTime: String(r.time || ''),
    totalTodayPnl,
    todayPnlCoverageNote: todayPnlRead.coverageNote,
    todayPnlMissingCount: todayPnlRead.missingTodayPnlCount,
    totalVal,
    holdingsCount: safeArray(effectiveHoldings).length,
    missingPriceCount,
    missingQtyCount,
    missingPrevCloseCount,
    missingOtherCount,
    portfolioReturnPct,
    analysisStage: String(r.analysisStage || ''),
    analysisStageLabel: isCompressed ? '' : String(r.analysisStageLabel || ''),
    analysisVersion: isFiniteNumber(r.analysisVersion) ? Number(r.analysisVersion) : 0,
    isQuickPdf: Boolean(safeCtx.isQuickPdf),
    finmindConfirmation:
      !isCompressed && r.finmindConfirmation && typeof r.finmindConfirmation === 'object'
        ? r.finmindConfirmation
        : null,
    changes: isCompressed ? [] : enrichedChanges,
    rollCallRows: isCompressed ? [] : rollCallRows,
    rollCallGroupTotals,
    themeSections,
    topContributors,
    topHolding: isCompressed || hideWeights ? null : pickTopHolding(effectiveHoldings, totalVal),
    industryAllocation,
    changeSummary: isCompressed
      ? { positiveCount: 0, negativeCount: 0, flatCount: 0, alertCount: 0 }
      : summarizeChangeCounts(r.changes),
    anomalies: isCompressed ? [] : safeArray(r.anomalies),
    eventCorrelations: isCompressed ? [] : safeArray(r.eventCorrelations),
    eventAssessments: isCompressed ? [] : safeArray(r.eventAssessments),
    needsReview: isCompressed ? [] : safeArray(r.needsReview),
    tomorrowActionCard: isCompressed
      ? null
      : r.tomorrowActionCard && typeof r.tomorrowActionCard === 'object'
        ? r.tomorrowActionCard
        : null,
    // Codex §3.7 commit 2 R2 #4 — `aiInsight` is AI-authored free-form
    // text; in production reports it routinely names individual codes
    // and stock names ("2330 法說延續主線"). Compressed-mode users
    // promised aggregate-only must NOT receive this narrative, so the
    // payload strips it entirely. Length cap stays for retail/owner.
    aiInsight: isCompressed
      ? ''
      : aiInsightRaw.length > AI_INSIGHT_MAX_CHARS
        ? aiInsightRaw.slice(0, AI_INSIGHT_MAX_CHARS)
        : aiInsightRaw,
    groupedHoldings: isCompressed ? [] : groupByIndustry(effectiveHoldings),
    portfolioId: resolvedPortfolioId,
    holdingsPriceIndex:
      safeCtx.holdingsPriceIndex || safeCtx.renderContext?.holdingsPriceIndex || null,
    accountability: isCompressed
      ? { pastDays: [], hitRate7d: null, hitRate30d: null, streakCorrect: 0 }
      : buildAccountabilityDigest(
          safeCtx.analysisHistory,
          r.marketDate || r.displayDate || r.date || ''
        ),
    // Sprint 5 Phase 2 C1 R4 (Codex + Qwen P3) — include the accuracy
    // debrief audit so print / PDF consumers can render "AI cited X of Y
    // past mistakes" the same way the UI does. Compressed mode (the
    // aggregate-only sharing path) strips citation arrays since titles
    // can name individual codes; keeps the boolean tri-state so the
    // gate signal still works.
    accuracyDebriefAudit: normalizeAccuracyDebriefAuditForPrint(
      r.accuracyDebriefAudit,
      isCompressed
    ),
  }
}

/**
 * Sprint 5 Phase 2 C1 R4 — print-payload-local normalizer. Mirrors the
 * `normalizeAccuracyDebriefAudit` invariant in `reportUtils.js` so the
 * print payload schema does not depend on rehydration order, but adds
 * compressed-mode stripping of citation arrays.
 *
 * @param {unknown} value
 * @param {boolean} isCompressed
 * @returns {{ provided: boolean, complied: boolean | null, citedDates: string[], citedTitles: string[] } | null}
 */
function normalizeAccuracyDebriefAuditForPrint(value, isCompressed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const rec = /** @type {Record<string, unknown>} */ (value)
  const provided = rec.provided === true
  if (!provided) {
    return { provided: false, complied: null, citedDates: [], citedTitles: [] }
  }
  const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
  const citedDates = isCompressed
    ? []
    : Array.isArray(rec.citedDates)
      ? rec.citedDates
          .filter((d) => typeof d === 'string' || typeof d === 'number')
          .map((d) => String(d).trim())
          .filter((d) => ISO_DATE.test(d))
      : []
  const citedTitles = isCompressed
    ? []
    : Array.isArray(rec.citedTitles)
      ? rec.citedTitles
          .filter((t) => typeof t === 'string' || typeof t === 'number')
          .map((t) => String(t).trim())
          .filter(Boolean)
      : []
  const complied = rec.complied === true ? true : rec.complied === false ? false : null
  return { provided: true, complied, citedDates, citedTitles }
}

/**
 * Collect every print-payload key in the storage and drop the entries
 * whose `expiresAtMs` is in the past or whose body fails to parse.
 *
 * @param {Storage} storage
 */
export function pruneExpiredPrintPayloads(storage) {
  if (!storage) return
  const cutoff = Date.now()
  /** @type {string[]} */
  const candidateKeys = []
  for (let i = 0; i < storage.length; i += 1) {
    const k = storage.key(i)
    if (k && k.startsWith(PRINT_PAYLOAD_KEY_PREFIX)) candidateKeys.push(k)
  }
  for (const k of candidateKeys) {
    let raw = ''
    try {
      raw = storage.getItem(k) || ''
    } catch {
      // storage access blew up · skip (next prune retries)
      continue
    }
    if (!raw) {
      try {
        storage.removeItem(k)
      } catch {
        /* ignore · best-effort prune */
      }
      continue
    }
    let parsed = null
    try {
      parsed = JSON.parse(raw)
    } catch {
      // corrupt entry · best-effort drop
    }
    const expiresAt = isFiniteNumber(parsed?.expiresAtMs) ? Number(parsed.expiresAtMs) : 0
    if (!parsed || expiresAt <= cutoff) {
      try {
        storage.removeItem(k)
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * Remove the oldest N print-payload entries (by expiresAtMs ascending,
 * then by key) to make room when setItem hits QuotaExceededError.
 * Returns the number of entries actually removed.
 *
 * @param {Storage} storage
 * @param {number} [maxToRemove=5]
 * @returns {number}
 */
export function pruneOldestPrintPayloads(storage, maxToRemove = 5) {
  if (!storage) return 0
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const limit = Math.max(0, Math.floor(Number(maxToRemove) || 0))
  if (limit <= 0) return 0
  /** @type {Array<{ key: string, expiresAtMs: number }>} */
  const candidates = []
  for (let i = 0; i < storage.length; i += 1) {
    const k = storage.key(i)
    if (!k || !k.startsWith(PRINT_PAYLOAD_KEY_PREFIX)) continue
    let raw = ''
    try {
      raw = storage.getItem(k) || ''
    } catch {
      continue
    }
    let parsed = null
    if (raw) {
      try {
        parsed = JSON.parse(raw)
      } catch {
        // corrupt entries are safest to treat as oldest removable payloads
      }
    }
    const expiresAtMs = isFiniteNumber(parsed?.expiresAtMs) ? Number(parsed.expiresAtMs) : 0
    candidates.push({ key: k, expiresAtMs })
  }
  candidates.sort((a, b) => a.expiresAtMs - b.expiresAtMs || a.key.localeCompare(b.key))
  let removed = 0
  for (const candidate of candidates.slice(0, limit)) {
    try {
      storage.removeItem(candidate.key)
      removed += 1
    } catch {
      /* ignore · best-effort prune */
    }
  }
  return removed
}

/**
 * 2026-06-10 user-reported dogfood bug: PDF export surfaced
 * `quota-exceeded` message ("瀏覽器儲存空間已滿") even after the existing
 * pruneOldestPrintPayloads(target, 5) recovery path. Two root causes per
 * Qwen R0 consensus:
 *   - Five payloads was a thin cap; one heavy report can be 800KB-1.2MB,
 *     so 4 stale payloads only reclaim ~3-5MB and a single full storage
 *     can still reject the write.
 *   - Nothing was bounding the size BEFORE the write — an oversized
 *     payload would loop into quota recovery forever.
 *
 * The new `prunePrintPayloadsExceptCurrent` drops EVERY existing
 * print-payload entry in our own namespace (leaving the new payload
 * itself out of consideration since the key isn't written yet). It does
 * NOT touch any non-`pf-daily-print-payload-` key so other namespaces
 * (holdings filter cache, user prefs, etc.) are safe.
 *
 * The 2.5 MB pre-write threshold rejects pathological payloads with a
 * distinct `payload-too-large` reason so the UI can route the user to a
 * shorter export instead of looping the quota recovery.
 *
 * @param {Storage} storage
 * @returns {number} count of entries dropped
 */
export function prunePrintPayloadsExceptCurrent(storage) {
  if (!storage) return 0
  /** @type {string[]} */
  const keys = []
  for (let i = 0; i < storage.length; i += 1) {
    const k = storage.key(i)
    if (k && k.startsWith(PRINT_PAYLOAD_KEY_PREFIX)) keys.push(k)
  }
  let removed = 0
  for (const k of keys) {
    try {
      storage.removeItem(k)
      removed += 1
    } catch {
      /* ignore · best-effort */
    }
  }
  return removed
}

// Qwen R1 A4 — localStorage stores strings as UTF-16 internally in every
// production browser (Chrome / Firefox / Safari): one JS character ≈ 2
// stored bytes. The previous threshold `serialized.length > 2.5 MB` only
// blocked payloads above ~5 MB of actual storage, already past Chrome's
// typical 5 MB origin-wide quota. Halve to 1.25 MB characters so the
// guard rejects at ~2.5 MB of real storage — well below quota and leaves
// room for other namespaces.
const PAYLOAD_MAX_CHARS = 1.25 * 1024 * 1024

/**
 * @param {unknown} err
 * @returns {boolean}
 */
function isQuotaExceededError(err) {
  return (
    err?.name === 'QuotaExceededError' ||
    err?.code === 22 ||
    err?.code === 1014 ||
    err?.name === 'NS_ERROR_DOM_QUOTA_REACHED'
  )
}

/**
 * @param {WritePayloadFailureReason | null | undefined | string} reason
 * @returns {string}
 */
export function resolvePdfExportErrorMessage(reason) {
  if (reason === 'not-printable') {
    return '今日報告未滿足列印條件（缺 AI 分析或資料未確認），無法輸出 PDF。'
  }
  if (reason === 'no-storage') {
    return '瀏覽器禁用本機儲存（無痕模式或設定）。請改用一般視窗後再試。'
  }
  if (reason === 'quota-exceeded') {
    return '這台的儲存空間已滿，今天印不出來。先按「備份」存一份。不要清除這個網站的資料，別的投組只存在這裡。'
  }
  if (reason === 'payload-too-large') {
    return '這份報告太長，沒辦法用列印頁輸出。'
  }
  if (reason === 'popup-blocked') {
    return '瀏覽器擋住了新分頁。'
  }
  if (reason === 'write-failed') {
    return '瀏覽器儲存寫入失敗（可能權限被擋）。請重新整理或改用一般視窗後重試。'
  }
  if (reason === 'source-report-not-found') {
    return '找不到這一天的原始報告，沒辦法輸出'
  }
  if (reason === 'archive-context-not-synced') {
    return '歷史持倉快照尚未同步，暫不輸出 PDF。請切回今日報告再試。'
  }
  return '瀏覽器儲存空間暫時不可用，無法傳今日資料給列印頁。請按一次後重試。'
}

/**
 * Write a normalized print payload into localStorage. Returns the
 * payload id (not the full storage key) so callers append it as the
 * `payloadKey` query string param. Returns a failure reason when the
 * report is not printable, storage is unavailable, or write fails —
 * callers MUST surface a retryable status, never silently fall back to
 * URL-less open (Codex §3.7 R0).
 *
 * @param {DailyPrintPayloadInput} ctx
 * @param {Storage} [storage]
 * @param {DailyPrintPayload} [normalizedPayload] — optional pre-normalized object
 * @returns {WriteDailyPrintPayloadResult}
 */
export function writeDailyPrintPayload(ctx, storage, normalizedPayload) {
  // PD-80 P1: DailyReportPanel resolves the unsanitized report from
  // `resolvedAnalysisHistory` / `dailyReport` before calling here so
  // historical exports keep sold holdings instead of reflecting live holdings.
  // The `isPrintableDailyReport` substance gate still rejects unfit reports.
  if (
    !isPrintableDailyReport(ctx?.dailyReport, {
      isPastArchiveExport: Boolean(ctx?.isPastArchiveExport),
    })
  ) {
    return { id: null, reason: 'not-printable' }
  }

  // Resolve storage: omitted storage falls through to the ambient
  // `globalThis.localStorage`, but explicit null declares "no storage available".
  // Tests rely on this distinction to exercise the no-storage branch.
  const target =
    storage === undefined
      ? typeof globalThis.localStorage !== 'undefined'
        ? globalThis.localStorage
        : null
      : storage
  if (!target) return { id: null, reason: 'no-storage' }
  const payload = normalizedPayload || normalizeDailyPrintPayload(ctx)
  const id = generatePayloadId()
  const key = `${PRINT_PAYLOAD_KEY_PREFIX}${id}`
  const serialized = JSON.stringify(payload)
  // Qwen R0 size guard — reject pathological payloads up front with a
  // distinct reason so the UI can route to a shorter export instead of
  // looping the quota recovery path.
  if (serialized.length > PAYLOAD_MAX_CHARS) {
    return { id: null, reason: 'payload-too-large' }
  }
  try {
    pruneExpiredPrintPayloads(target)
  } catch {
    /* prune failure must not block primary write */
  }
  try {
    target.setItem(key, serialized)
    return { id, reason: null }
  } catch (err) {
    // Non-quota write error (e.g. SecurityError on locked-down storage) —
    // do NOT claim we tried to clean up: that message is reserved for
    // genuine QuotaExceededError. Reason 'write-failed' surfaces a neutral
    // retry/refresh hint instead.
    if (!isQuotaExceededError(err)) return { id: null, reason: 'write-failed' }
    // Quota recovery (Qwen R0 — escalated from "5 oldest" to "drop every
    // stale print-payload"): one heavy daily report can be 800KB-1.2MB,
    // and 4 stale payloads reclaiming ~3-5MB is not enough headroom when
    // localStorage has filled with other features' data. Sweeping our own
    // namespace empty is safe because each payload is keyed to one PDF
    // export attempt and the user is about to overwrite with a fresh one.
    try {
      prunePrintPayloadsExceptCurrent(target)
    } catch {
      /* best-effort quota recovery */
    }
    try {
      target.setItem(key, serialized)
      return { id, reason: null }
    } catch {
      return { id: null, reason: 'quota-exceeded' }
    }
  }
}
