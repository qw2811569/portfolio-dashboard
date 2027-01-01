// @ts-check
import { createElement as h } from 'react'
import {
  ACCOUNTABILITY_FALLBACKS,
  RITUAL_BRAND_PULLQUOTE,
  RITUAL_KICKER,
  TEASER_PREVIEW_LABEL,
} from '../../lib/dailyRitualCopy.js'
import {
  buildRitualStatusStamp,
  normalizeRitualText,
  toNullableNumber,
} from '../../lib/dailyRitualHelpers.js'
import {
  normalizeWaitingAccountabilityRow,
  resolveAccountabilityHit,
  summarizeAccountability,
} from '../../lib/accountabilityRow.js'
import DailyRitualSectionTitle from './DailyRitualSectionTitle.jsx'
import DailyRitualStep from './DailyRitualStep.jsx'
import { formatSignedPct } from '../../lib/dailyReportHelpers.js'
import { readReportTodayPnl } from '../../lib/dailyPnlAggregate.js'
import { parseFlexibleDate } from '../../lib/datetime.js'
import { MorningNoteSection } from './MorningNoteSection.jsx'
import { summarizeDayValuation } from '../../lib/dayValuation.js'
import { isTradingDay } from '../../lib/market.js'
import { roundForSignedDisplay } from '../../lib/numericUtils.js'

const WEEKDAY_LABELS = ['日', '一', '二', '三', '四', '五', '六']
const CLOSING_ANALYSIS_UTC_HOUR = 14
const CLOSING_ANALYSIS_MINUTE = 35
const MAX_NEXT_TRADING_DAY_LOOKAHEAD = 20
const DEFAULT_TEASERS = []
// Phase 4A · pull copy / helpers from shared module so 3 state files
// can't drift again.
const WAITING_KICKER = RITUAL_KICKER
// Phase 4A R3 (Codex R2 P3) — completed kicker-flip cleanup. WAITING
// countdown card still rendered `下次 ritual · 倒數` on the same
// screen as the all-zh `每日儀式` kicker. Now uniformly zh-TW.
const NEXT_RITUAL_LABEL = '距離下列時間 · 倒數'
const PULLQUOTE_TEXT = RITUAL_BRAND_PULLQUOTE

/**
 * @param {number} value
 * @returns {string}
 */
function pad2(value) {
  return String(value).padStart(2, '0')
}

/**
 * @param {Date} date
 * @returns {{ year: number, month: number, day: number, hour: number, minute: number }}
 */
function getTaipeiParts(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const lookup = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return {
    year: Number(lookup.year),
    month: Number(lookup.month),
    day: Number(lookup.day),
    hour: Number(lookup.hour),
    minute: Number(lookup.minute),
  }
}

/**
 * Format a UTC Date's calendar day as `YYYY-MM-DD`.
 * @param {Date} date
 * @returns {string}
 */
function formatUtcDateKey(date) {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`
}

/**
 * Returns milliseconds until the next scheduled closing analysis (22:35 Asia/Taipei
 * on the next trading day per `isTradingDay`).
 * @param {number} nowMs
 * @returns {number}
 */
export function getMsUntilNextDailyRitual(nowMs = Date.now()) {
  const parts = getTaipeiParts(new Date(nowMs))
  for (let offset = 0; offset <= MAX_NEXT_TRADING_DAY_LOOKAHEAD; offset += 1) {
    const candidate = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + offset))
    if (!isTradingDay(formatUtcDateKey(candidate))) continue
    const targetUtcMs = Date.UTC(
      candidate.getUTCFullYear(),
      candidate.getUTCMonth(),
      candidate.getUTCDate(),
      CLOSING_ANALYSIS_UTC_HOUR,
      CLOSING_ANALYSIS_MINUTE,
      0,
      0
    )
    if (targetUtcMs > nowMs) return targetUtcMs - nowMs
  }
  return 0
}

/**
 * @param {number | null | undefined} countdownToOpenMs
 * @returns {string}
 */
export function formatCountdownToOpen(countdownToOpenMs) {
  const normalizedMs = Math.max(0, Math.floor(toNullableNumber(countdownToOpenMs) ?? 0))
  const totalSeconds = Math.floor(normalizedMs / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60

  if (hours > 0) return `${hours}:${pad2(minutes)}:${pad2(seconds)}`
  return `${pad2(minutes)}:${pad2(seconds)}`
}

/**
 * @param {number | null | undefined} countdownToOpenMs
 * @param {number} nowMs
 * @returns {Date}
 */
export function resolveNextRitualAt(countdownToOpenMs, nowMs = Date.now()) {
  const fallbackMs = getMsUntilNextDailyRitual(nowMs)
  return new Date(nowMs + (toNullableNumber(countdownToOpenMs) ?? fallbackMs))
}

/**
 * @param {Date} date
 * @returns {string}
 */
export function formatDailyRitualDateLabel(date) {
  const parts = getTaipeiParts(date)
  const utcForTaipeiDate = new Date(Date.UTC(parts.year, parts.month - 1, parts.day))
  const weekday = WEEKDAY_LABELS[utcForTaipeiDate.getUTCDay()] || ''
  return `${parts.month}/${parts.day}（${weekday}）${pad2(parts.hour)}:${pad2(parts.minute)}`
}

// Local `normalizeText` removed — use shared `normalizeRitualText`.
const normalizeText = normalizeRitualText

/**
 * @param {string} value
 * @returns {string}
 */
function formatWaitingStatus(value) {
  return buildRitualStatusStamp('waiting', value)
}

/**
 * @param {unknown} dateValue
 * @param {unknown} timeValue
 * @param {number} nowMs
 * @returns {string}
 */
function formatStatusStamp(dateValue, timeValue, nowMs) {
  const explicitDate = normalizeText(dateValue)
  const explicitTime = normalizeText(timeValue)
  if (explicitDate || explicitTime) {
    const compactDate = explicitDate
      .replace(/^(\d{4})[/-]/, '')
      .replace(/-/g, '/')
      .replace(/^0/, '')
      .replace(/\/0/g, '/')
    // parseFlexibleDate builds via local-component `new Date(y, m-1, d)`, so the weekday is correct
    // in any zone. Raw `new Date('2026-04-27')` is UTC midnight → wrong weekday west of UTC.
    const parsedDate = parseFlexibleDate(explicitDate)
    const weekday = !parsedDate ? '' : WEEKDAY_LABELS[parsedDate.getDay()] || ''
    const dateLabel = weekday ? `${compactDate}（${weekday}）` : compactDate
    if (dateLabel && explicitTime) return `${dateLabel}${explicitTime}`
    return dateLabel || explicitTime
  }

  return formatDailyRitualDateLabel(new Date(nowMs))
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatPercent(value) {
  const number = toNullableNumber(value && typeof value === 'object' ? value.hitRate : value)
  if (number == null) return '—'
  return `${Math.round(number)}%`
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatSignedNumber(value) {
  const number = toNullableNumber(value && typeof value === 'object' ? value.value : value)
  if (number == null) return '—'
  const rounded = roundForSignedDisplay(number, 0) ?? 0
  return `${rounded > 0 ? '+' : ''}${rounded.toLocaleString('zh-TW')}`
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatPct(value) {
  if (typeof value === 'string' && value.trim()) return value.trim()
  return formatSignedPct(value)
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatHitRateBreakdown(value) {
  if (!value || typeof value !== 'object') return '—'
  const record = /** @type {Record<string, any>} */ (value)
  const hits = toNullableNumber(record.hits ?? record.hitDays ?? record.assessmentHits)
  const total = toNullableNumber(record.total ?? record.totalDays ?? record.assessmentTotal)
  if (hits == null || total == null || total <= 0) return '—'
  return `${Math.round(hits)}/${Math.round(total)} 天`
}

// Phase 4A · use shared `resolveAccountabilityHit` / normalizer.
// The shared resolver also checks `mark: '✓'` (Qwen finding S2 fix).
const resolveAssessmentHit = resolveAccountabilityHit

// WAITING-specific row — Phase 4A R2 (Codex R1 P1) — delegate to the
// state-specific normalizer in `accountabilityRow.js`. Mental model:
// 「昨日對今日的判斷在今日收盤後驗證」— `today_outcome` outranks
// `result`, includes `pct` + `code` + `name`.
const normalizeAssessmentRow = normalizeWaitingAccountabilityRow

/**
 * @param {Array<unknown>} rows
 * @returns {{ hits: number, total: number, label: string }}
 */
function summarizeAssessments(rows) {
  const summary = summarizeAccountability(rows)
  return {
    hits: summary.hits,
    total: summary.total,
    label: summary.total
      ? `${summary.hits} / ${summary.total} 中`
      : ACCOUNTABILITY_FALLBACKS.emptyWaiting,
  }
}

/**
 * @param {unknown} dailyReport
 * @returns {Array<{ tag: string, body: string, weight: string }>}
 */
function resolveTeasers(dailyReport) {
  const report = dailyReport && typeof dailyReport === 'object' ? dailyReport : {}
  const record = /** @type {Record<string, any>} */ (report)
  const candidates =
    record.waitingTeasers ||
    record.intradayTeasers ||
    record.teasers ||
    record.previewEvents ||
    record.needsReview ||
    record.eventCorrelations ||
    record.anomalies ||
    DEFAULT_TEASERS

  if (!Array.isArray(candidates)) return DEFAULT_TEASERS

  return candidates
    .map((item) => {
      const teaser =
        item && typeof item === 'object' ? /** @type {Record<string, any>} */ (item) : {}
      const rawWeight = normalizeText(teaser.weight || teaser.priority || teaser.severity)
      const weight = ['高', '中', '低'].includes(rawWeight) ? rawWeight : rawWeight ? '中' : '低'
      const body = normalizeText(teaser.body || teaser.summary || teaser.reason || teaser.title)
      if (!body) return null

      return {
        tag: normalizeText(teaser.tag || teaser.category || teaser.type || teaser.title) || '事件',
        body,
        weight,
      }
    })
    .filter(Boolean)
    .slice(0, 3)
}

/**
 * @param {{
 *   dailyReport?: Record<string, any> | null,
 *   yesterdayReport?: Record<string, any> | null,
 *   morningNote?: any, // MorningNoteSection returns null when this is null.
 *   viewMode?: string,
 *   holdings?: Array<unknown>,
 *   watchlist?: Array<unknown>,
 *   tradeLog?: Array<unknown>,
 *   weeklyHitRate?: number | string | { hitRate?: number | string | null } | null,
 *   weeklyHitRateBreakdown?: { hits?: number | null, total?: number | null, hitDays?: number | null, totalDays?: number | null } | null,
 *   portfolioFloat?: number | { value?: number | null } | null,
 *   portfolioFloatPct?: number | null,
 *   portfolioFloatCoverageNote?: string,
 *   portfolioFloatIsIntraday?: boolean | null,
 *   countdownToOpenMs?: number | null,
 *   onAddTradeClick?: () => void,
 *   onViewYesterday?: () => void,
 *   onViewHistory?: () => void,
 *   onViewWatchlistFocus?: () => void,
 *   onViewYesterdayRecap?: () => void,
 *   onViewUnresolvedMentions?: () => void,
 *   stateToggle?: import('react').ReactNode,
 *   archive?: Array<{ id?: string | number, date?: string, marketDate?: string, displayDate?: string, report?: Record<string, any> | null }>,
 *   onSelectArchiveDate?: (date: string) => void,
 * }} props
 */
export function DailyWaitingState({
  dailyReport = null,
  yesterdayReport = null,
  morningNote = null,
  viewMode = 'retail',
  holdings = [],
  watchlist = [],
  tradeLog = [],
  weeklyHitRate = null,
  weeklyHitRateBreakdown = null,
  portfolioFloat = null,
  portfolioFloatPct = null,
  portfolioFloatCoverageNote = '',
  portfolioFloatIsIntraday = null,
  countdownToOpenMs = null,
  onAddTradeClick,
  onViewYesterday,
  onViewHistory,
  historyButtonProps = {},
  // B-025 (full-sweep 2026-05-25): named quick-link handlers. All
  // optional — only rendered if a handler is provided. Lets WAITING
  // route users to alternative surfaces (watchlist / yesterday recap
  // / unresolved AI mentions) without removing the existing teaser
  // cards or archive recovery affordances.
  onViewWatchlistFocus,
  onViewYesterdayRecap,
  onViewUnresolvedMentions,
  stateToggle = null,
  archive = [],
  historyLoadFailed = false,
  onSelectArchiveDate,
}) {
  const nowMs = Date.now()
  const report =
    dailyReport && typeof dailyReport === 'object'
      ? /** @type {Record<string, any>} */ (dailyReport)
      : {}
  const effectiveCountdownMs =
    toNullableNumber(countdownToOpenMs ?? report.countdownToOpenMs) ??
    getMsUntilNextDailyRitual(nowMs)
  const nextRitualAt = resolveNextRitualAt(effectiveCountdownMs, nowMs)
  const assessments = (
    Array.isArray(yesterdayReport?.eventAssessments)
      ? yesterdayReport.eventAssessments
      : Array.isArray(report.waitingAssessments)
        ? report.waitingAssessments
        : Array.isArray(report.eventAssessments)
          ? report.eventAssessments
          : []
  ).slice(0, 5)
  const assessmentSummary = summarizeAssessments(assessments)
  const hasAssessmentEvidence = Boolean(yesterdayReport) || assessments.length > 0
  // Charter P3 batch 2 fix #2 (2026-05-24 · Codex R1 B.4 + Qwen R1 §C.5):
  // surface archive recovery directly in WAITING. Filter to dates != today's
  // waiting report so the user isn't offered "look at the report you're
  // already looking at." Slim 7-day quick-pick — no date input here, that
  // affordance stays in PARTIAL/READY where the full timeline lives.
  const currentWaitingDate = String(report?.date || report?.marketDate || '')
    .trim()
    .replace(/-/g, '/')
  const recoveryArchive = (Array.isArray(archive) ? archive : [])
    .filter((item) => {
      if (!item || !item.report) return false
      const itemDate = String(item.marketDate || item.displayDate || item.date || '')
        .trim()
        .replace(/-/g, '/')
      return Boolean(itemDate) && itemDate !== currentWaitingDate
    })
    .slice(0, 7)
  const hasRecoveryArchive = recoveryArchive.length > 0
  const isWaitingReport =
    normalizeText(report.analysisStage) === 'waiting' || assessments.length > 0
  const hasHoldings = Array.isArray(holdings) && holdings.length > 0
  const teaserCards = resolveTeasers(dailyReport)
  const statusStamp = formatStatusStamp(dailyReport?.date, dailyReport?.time, nowMs)
  const reportTodayPnl = readReportTodayPnl(report)
  const hasExplicitReportFloat = report.portfolioFloat != null
  const reportPortfolioFloat = hasExplicitReportFloat
    ? report.portfolioFloat
    : reportTodayPnl.totalTodayPnl
  const hasUsableReportFloat = reportPortfolioFloat != null
  const usesReportPortfolioFloat = isWaitingReport && hasUsableReportFloat
  const resolvedPortfolioFloat = isWaitingReport
    ? (reportPortfolioFloat ?? portfolioFloat ?? null)
    : (portfolioFloat ?? reportPortfolioFloat ?? null)
  const reportFloatPct =
    report.portfolioFloatPct ??
    (!hasExplicitReportFloat && reportTodayPnl.isUnavailable
      ? null
      : (report.totalTodayPnlPct ?? null))
  const resolvedPortfolioFloatPct = isWaitingReport
    ? usesReportPortfolioFloat
      ? reportFloatPct
      : portfolioFloat != null
        ? (portfolioFloatPct ?? null)
        : (reportFloatPct ?? portfolioFloatPct ?? null)
    : (portfolioFloatPct ?? reportFloatPct ?? null)
  const usesReportMissingFallback =
    !hasExplicitReportFloat &&
    portfolioFloat == null &&
    (hasUsableReportFloat || reportTodayPnl.isUnavailable)
  const usesReportCoverageNote =
    !hasExplicitReportFloat && (usesReportPortfolioFloat || usesReportMissingFallback)
  const resolvedFloatCoverageNote = usesReportCoverageNote
    ? reportTodayPnl.coverageNote || String(portfolioFloatCoverageNote || '').trim()
    : usesReportPortfolioFloat || portfolioFloat != null
      ? ''
      : String(portfolioFloatCoverageNote || '').trim()
  const usesReportWeeklyHitRate =
    isWaitingReport && (report.weeklyHitRate != null || report.weeklyHitRateBreakdown != null)
  const resolvedWeeklyHitRate = isWaitingReport
    ? usesReportWeeklyHitRate
      ? (report.weeklyHitRate ?? null)
      : (weeklyHitRate ?? null)
    : (weeklyHitRate ?? report.weeklyHitRate ?? null)
  const resolvedWeeklyHitRateBreakdown =
    (isWaitingReport
      ? usesReportWeeklyHitRate
        ? (report.weeklyHitRateBreakdown ?? null)
        : (weeklyHitRateBreakdown ?? null)
      : (weeklyHitRateBreakdown ?? report.weeklyHitRateBreakdown)) ?? null
  const portfolioFloatLabel = hasHoldings ? formatSignedNumber(resolvedPortfolioFloat) : '—'
  const portfolioFloatTone = toNullableNumber(
    resolvedPortfolioFloat && typeof resolvedPortfolioFloat === 'object'
      ? resolvedPortfolioFloat.value
      : resolvedPortfolioFloat
  )
  const hasPositiveFloat = portfolioFloatTone != null && portfolioFloatTone >= 0
  const isPortfolioFloatIntraday = Boolean(
    hasHoldings &&
    resolvedPortfolioFloat != null &&
    !usesReportPortfolioFloat &&
    (portfolioFloatIsIntraday ?? summarizeDayValuation(holdings).isIntraday)
  )
  const portfolioFloatPctLabel = formatPct(resolvedPortfolioFloatPct)
  const portfolioFloatSubLabel =
    hasHoldings && resolvedFloatCoverageNote
      ? `${portfolioFloatPctLabel} · ${resolvedFloatCoverageNote}`
      : portfolioFloatPctLabel
  const weeklyHitRateBreakdownLabel = formatHitRateBreakdown(resolvedWeeklyHitRateBreakdown)

  return h(
    'section',
    {
      'data-testid': 'daily-waiting-state',
      className: 'daily-waiting-state',
      'aria-labelledby': 'daily-waiting-title',
    },
    h(DailyRitualSectionTitle, {
      id: 'daily-waiting-title',
      kicker: WAITING_KICKER,
      title: historyLoadFailed
        ? '收盤分析讀取失敗，請稍後再試。'
        : '目前沒有可顯示的最新收盤分析。',
      lead: historyLoadFailed ? '這次沒有讀到伺服器上的報告。' : '現有資料不足以顯示判斷。',
    }),
    stateToggle,
    h(
      'div',
      {
        className: 'daily-ritual-step-grid daily-waiting-step-grid',
        'data-testid': 'daily-waiting-step-grid',
      },
      [
        ['1', '收盤資料', '尚未收到可用資料'],
        ['2', 'AI 拆解', '尚未收到可用結果'],
      ].map(([n, title, sub]) => h(DailyRitualStep, { key: n, n, state: 'todo', title, sub }))
    ),
    h(
      'div',
      {
        className: 'daily-waiting-hero-grid',
        'data-testid': 'daily-waiting-hero-grid',
        style: {
          '--daily-waiting-hero-columns': 'minmax(0, 1.15fr) minmax(0, 1fr)',
        },
      },
      h(
        'div',
        {
          className: 'daily-waiting-hero',
          'data-testid': 'daily-ritual-hero',
          style: { background: 'var(--ink)', color: 'var(--bone-soft)' },
        },
        h(
          'div',
          { className: 'daily-waiting-status-row' },
          h('span', { className: 'daily-waiting-status-dot', 'aria-hidden': true }),
          h('div', { className: 'caps daily-waiting-status' }, formatWaitingStatus(statusStamp))
        ),
        h(
          'h3',
          { className: 'serif daily-waiting-hero-title' },
          hasAssessmentEvidence
            ? [
                '判斷對照：',
                h(
                  'span',
                  { key: 'hit', className: 'daily-waiting-hero-accent' },
                  assessmentSummary.label
                ),
                '。',
              ]
            : '沒有可顯示的判斷對照。'
        ),
        h(
          'p',
          { className: 'daily-waiting-hero-copy' },
          hasAssessmentEvidence ? '可以先看下方列出的內容。' : '沒有可顯示的課責紀錄。'
        )
      ),
      h(
        'aside',
        {
          className: 'daily-waiting-countdown',
          'data-testid': 'daily-waiting-countdown-card',
        },
        h('div', { className: 'caps' }, NEXT_RITUAL_LABEL),
        h(
          'div',
          { className: 'num daily-waiting-countdown-value' },
          formatCountdownToOpen(effectiveCountdownMs)
        ),
        h(
          'div',
          { className: 'daily-waiting-next-label' },
          normalizeText(report.nextRitualLabel) || formatDailyRitualDateLabel(nextRitualAt)
        ),
        h('div', { className: 'daily-waiting-divider', 'aria-hidden': true }),
        h(
          'div',
          { className: 'daily-waiting-metric-grid' },
          h(
            'div',
            null,
            h('div', { className: 'caps' }, '持倉浮動', isPortfolioFloatIntraday ? ' 盤中' : null),
            h(
              'div',
              {
                className: [
                  'num',
                  'daily-waiting-metric-value',
                  hasPositiveFloat ? 'pos' : 'neg',
                ].join(' '),
              },
              portfolioFloatLabel
            ),
            h(
              'div',
              {
                className: 'num daily-waiting-metric-sub',
                'data-testid': 'daily-waiting-portfolio-float-pct',
              },
              portfolioFloatSubLabel
            )
          ),
          h(
            'div',
            null,
            h('div', { className: 'caps' }, '5 日命中率'),
            h(
              'div',
              {
                className: 'num daily-waiting-metric-value',
                'data-testid': 'daily-waiting-weekly-hit-rate',
              },
              formatPercent(resolvedWeeklyHitRate)
            ),
            h(
              'div',
              {
                className: 'num daily-waiting-metric-sub',
                'data-testid': 'daily-waiting-weekly-hit-rate-breakdown',
              },
              weeklyHitRateBreakdownLabel
            )
          )
        )
      )
    ),
    // P0-delta: MorningNoteSection returns null for missing/empty notes.
    // WAITING intentionally passes only display inputs so no Daily CTA
    // can imply today's closing report is ready.
    h(MorningNoteSection, { morningNote, viewMode, holdings, watchlist, tradeLog }),
    h(
      'section',
      { className: 'daily-waiting-accountability' },
      h(
        'div',
        { className: 'daily-waiting-section-head' },
        h('div', { className: 'caps' }, `判斷對照 · ${assessmentSummary.label}`),
        h('div', { className: 'caps daily-waiting-muted' }, '對照用，不是最終課責')
      ),
      assessments.length
        ? h(
            'div',
            {
              className: 'daily-waiting-table',
              role: 'table',
              'aria-label': '判斷對照',
              'data-testid': 'daily-waiting-accountability-table',
            },
            assessments.map((item) => {
              const row = normalizeAssessmentRow(item)
              return h(
                'div',
                {
                  key: `${row.code}-${row.name}-${row.judgment}`,
                  className: 'daily-waiting-table-row',
                  role: 'row',
                },
                h(
                  'div',
                  { role: 'cell', className: 'daily-waiting-stock-cell' },
                  h('span', { className: 'num daily-waiting-stock-code' }, row.code),
                  h('span', null, row.name)
                ),
                h('div', { role: 'cell', className: 'serif daily-waiting-judgment' }, row.judgment),
                h('div', { role: 'cell', className: 'daily-waiting-outcome' }, row.outcome),
                h('div', { role: 'cell', className: 'num daily-waiting-pct' }, row.pct),
                h(
                  'div',
                  {
                    role: 'cell',
                    className: [
                      'daily-waiting-check',
                      row.hit === true ? 'is-hit' : row.hit === false ? 'is-miss' : '',
                    ].join(' '),
                  },
                  row.hit === true ? '✓' : row.hit === false ? '✗' : '—'
                )
              )
            })
          )
        : h(
            'div',
            { className: 'daily-waiting-empty', 'data-testid': 'daily-waiting-empty-history' },
            '沒有可顯示的判斷對照'
          )
    ),
    teaserCards.length
      ? h(
          'section',
          { className: 'daily-waiting-teasers' },
          h('div', { className: 'caps' }, '值得留意的事'),
          h(
            'div',
            { className: 'daily-waiting-teaser-grid' },
            teaserCards.map((teaser) =>
              h(
                'div',
                { key: `${teaser.tag}-${teaser.body}`, className: 'daily-waiting-teaser-card' },
                h(
                  'div',
                  { className: 'daily-waiting-teaser-head' },
                  h('div', { className: 'caps' }, teaser.tag),
                  h(
                    'span',
                    { className: `num daily-waiting-weight weight-${teaser.weight}` },
                    teaser.weight
                  )
                ),
                h('div', { className: 'serif daily-waiting-teaser-body' }, teaser.body),
                h('div', { className: 'num daily-waiting-teaser-foot' }, TEASER_PREVIEW_LABEL)
              )
            )
          )
        )
      : null,
    // B-025 (full-sweep 2026-05-25): named quick-link row. Renders
    // only when at least one handler is supplied; each link is an
    // <a>-style button so screen readers announce them as navigation
    // affordances. Existing teasers above + archive recovery below
    // remain unchanged — these are NEW alternative entry points, not
    // replacements.
    (onViewWatchlistFocus || onViewYesterdayRecap || onViewUnresolvedMentions) &&
      h(
        'nav',
        {
          className: 'daily-waiting-quicklinks',
          'data-testid': 'daily-waiting-quicklinks',
          'aria-label': '盤中可看的其他角度',
        },
        h('div', { className: 'caps daily-waiting-quicklinks-caps' }, '另外可看'),
        h(
          'div',
          { className: 'daily-waiting-quicklinks-row' },
          onViewWatchlistFocus &&
            h(
              'button',
              {
                type: 'button',
                className: 'btn ghost daily-waiting-quicklink',
                'data-testid': 'daily-waiting-quicklink-watchlist',
                onClick: onViewWatchlistFocus,
              },
              '今日觀察清單焦點 →'
            ),
          onViewYesterdayRecap &&
            h(
              'button',
              {
                type: 'button',
                className: 'btn ghost daily-waiting-quicklink',
                'data-testid': 'daily-waiting-quicklink-yesterday-recap',
                onClick: onViewYesterdayRecap,
              },
              '昨日回顧重看 →'
            ),
          onViewUnresolvedMentions &&
            h(
              'button',
              {
                type: 'button',
                className: 'btn ghost daily-waiting-quicklink',
                'data-testid': 'daily-waiting-quicklink-unresolved',
                onClick: onViewUnresolvedMentions,
              },
              '未驗證的 AI 提及 →'
            )
        )
      ),
    h('p', { className: 'editorial-pullquote daily-waiting-pullquote' }, PULLQUOTE_TEXT),
    // Charter P3 batch 2 fix #2 (2026-05-24): archive recovery block in WAITING.
    // Renders ONLY when archive has dates other than today. Soft-language header
    // per Qwen R1 §C.5; slim 7-day quick-pick (no date input — that's a
    // READY/PARTIAL affordance). Clicking a date routes through the natural
    // composer state — NOT forced READY (per Codex R1 §B.4 SUMMARY-tier fix).
    hasRecoveryArchive
      ? h(
          'div',
          {
            className: 'daily-waiting-archive-recovery',
            'data-testid': 'daily-waiting-archive-recovery',
            role: 'region',
            'aria-label': '之前的報告',
          },
          h('div', { className: 'caps daily-waiting-archive-recovery-caps' }, '之前的報告'),
          h(
            'p',
            { className: 'serif daily-waiting-archive-recovery-copy' },
            '可以先看之前的報告。'
          ),
          h(
            'div',
            { className: 'daily-waiting-archive-recovery-buttons' },
            recoveryArchive.map((item) => {
              const itemDate = String(item.marketDate || item.displayDate || item.date || '')
                .trim()
                .replace(/-/g, '/')
              return h(
                'button',
                {
                  key: item.id || itemDate,
                  type: 'button',
                  className: 'btn ghost daily-waiting-archive-recovery-day',
                  'data-testid': `daily-waiting-archive-day-${itemDate}`,
                  onClick: () => {
                    if (typeof onSelectArchiveDate === 'function') {
                      onSelectArchiveDate(itemDate)
                    }
                  },
                },
                itemDate.slice(5) || itemDate
              )
            })
          )
        )
      : null,
    h(
      'div',
      { className: 'daily-waiting-action-row' },
      h(
        'div',
        null,
        h('div', { className: 'caps' }, '同時可做'),
        h('div', { className: 'serif daily-waiting-action-copy' }, '可以先把今天的成交補登好')
      ),
      h(
        'div',
        { className: 'daily-waiting-action-buttons' },
        // Charter P3 batch 2 fix #2/#3 (2026-05-24): when archive has items the
        // recovery block above is the canonical "see yesterday" path; this
        // button becomes redundant. When archive is empty, show friendly empty
        // copy instead of a disabled button (per Qwen R1 §C.2 — disabled buttons
        // with no explanation feel like dead UI).
        hasRecoveryArchive
          ? null
          : yesterdayReport
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'btn ghost daily-waiting-yesterday',
                  'data-testid': 'daily-waiting-view-yesterday',
                  onClick: onViewYesterday,
                },
                '看之前的分析'
              )
            : historyLoadFailed
              ? null
              : h(
                  'p',
                  {
                    className: 'daily-waiting-archive-empty',
                    'data-testid': 'daily-waiting-archive-empty',
                    role: 'status',
                    'aria-live': 'polite',
                  },
                  '沒有可顯示的之前報告。'
                ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn ghost daily-waiting-history',
            'data-testid': 'daily-hit-history-toggle',
            ...historyButtonProps,
            onClick: onViewHistory,
          },
          '歷史命中率'
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn primary daily-waiting-add-trade',
            onClick: onAddTradeClick,
          },
          '補登今日成交 →'
        )
      )
    )
  )
}

export default DailyWaitingState
