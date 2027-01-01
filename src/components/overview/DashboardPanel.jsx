import { roundReturnPctForDisplay } from '../../lib/holdingMath.js'
import { buildFinmindFailureRows, buildFinmindMaintenanceRows } from '../../lib/finmindHistory.js'
import { FinmindFailureRows, FinmindMaintenanceRows } from '../common/FinmindFailureRows.jsx'
import { createElement as h, useMemo, useState } from 'react'
import { C, alpha } from '../../theme.js'
import { buildDashboardHeadline } from '../../lib/dashboardHeadline.js'
import { buildDashboardHeroHeadline } from '../../lib/dashboardHeadlineEngine.js'
import { buildExRightsViewModel } from '../../lib/exRightsNote.js'
import {
  calendarDaysBetween,
  formatTaipeiMonthDayClock,
  todayStorageDate,
} from '../../lib/datetime.js'
import { normalizeEventType } from '../../lib/eventTypeMeta.js'
import { formatMeetingChangeNoticeParts } from '../../lib/meetingChangeNotice.js'
import { displayPortfolioName } from '../../lib/portfolioDisplay.js'
import { isViewModeEnabled } from '../../lib/viewModeContract.js'
import {
  getHoldingDisplayMetric,
  isInvalidQtyLike,
  isMissingPriceLike,
} from '../../lib/holdingDisplayMetrics.js'
import {
  buildQuoteDayReport,
  hasDayQuote,
  quoteDayWord,
  quotesAnswerToday,
  summarizeDayValuation,
} from '../../lib/dayValuation.js'
import { summarizeHoldingsGlance } from '../../lib/holdingsGlanceMetrics.js'
import { normalizeHoldings } from '../../lib/holdings.js'
import {
  confirmedMetricField,
  effectiveMetricHoldings,
  metricHoldingsFromSelection,
} from '../../lib/dashboardMetricMeaning.js'
import { DashboardHeroMetrics } from './DashboardHeroMetrics.jsx'
import { roundDecimal, roundForSignedDisplay, toNullableNumber } from '../../lib/numericUtils.js'
import { useIsMobile } from '../../hooks/useIsMobile.js'
import { useUpstreamHealth } from '../../hooks/useUpstreamHealth.js'
import { useCountUp } from '../../hooks/useCountUp.js'
import { PORTFOLIO_CLOUD_FAILURE_REASONS } from '../../hooks/usePortfolioReadingsRuntime.js'
import { resolveRuntimeDailyReport } from '../../lib/dailyReportRuntimeSelection.js'
import { sanitizeDailyReportForHoldings } from '../../lib/dailyReportVisibility.js'
import {
  AccuracyGateBlock,
  AsOfLabel,
  Card,
  formatAsOfMonthDay,
  MarkdownText,
  QuoteCoverageLine,
  StaleBadge,
  UpstreamHealthBanner,
} from '../common'
import { isFixedMarketNote } from '../../lib/fixedMarketNote.js'
import { MorningNoteSection } from '../reports/MorningNoteSection.jsx'
import { EmptyState } from '../common/EmptyState.jsx'
import { TodayPriorityList } from './TodayPriorityList.jsx'
import { PrincipleCards } from './PrincipleCards.jsx'

/**
 * Signed percent for the dashboard hero return + recap KPI. Rounds to the displayed precision FIRST so a
 * value that rounds to zero never renders a misleading signed "-0.00%" on an effectively-flat book. Keeps
 * this surface's existing unsigned-zero convention (the old `> 0 ? '+' : ''` already showed exact 0 as
 * "0.00%", never "+0.00%"): a value that rounds to zero reads "0.00%", positives get "+", negatives keep
 * their real "-". Non-finite → '' (the caller decides the placeholder).
 * @param {unknown} value
 * @returns {string}
 */
export function formatDashboardSignedPct(value) {
  // Guard null/undefined BEFORE Number() — Number(null) === 0 would fabricate a "0.00%" for missing data.
  if (value == null) return ''
  const number = Number(value)
  if (!Number.isFinite(number)) return ''
  const rounded = Number(number.toFixed(2))
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(2)}%`
}

const lbl = {
  fontSize: 12,
  color: C.textMute,
  letterSpacing: '0.18em',
  fontWeight: 500,
  marginBottom: 4,
}

const TODAY_IN_MARKETS_MAX_ITEMS = 6
const TODAY_IN_MARKETS_STALE_MS = 4 * 60 * 60 * 1000
const TODAY_IN_MARKETS_CATEGORY_META = {
  'central-bank': {
    label: '央行',
    order: 0,
    color: C.text,
    border: alpha(C.fillTeal, '32'),
    background: alpha(C.fillTeal, '10'),
  },
  macro: {
    label: '總經',
    order: 1,
    color: C.text,
    border: alpha(C.amber, '32'),
    background: alpha(C.amber, '10'),
  },
  calendar: {
    label: '行事曆',
    order: 2,
    color: C.text,
    border: alpha(C.up, '28'),
    background: alpha(C.up, '10'),
  },
  regulator: {
    label: '金管會',
    order: 3,
    color: C.text,
    border: alpha(C.orange, '28'),
    background: alpha(C.orange, '10'),
  },
  market: {
    label: '大盤',
    order: 4,
    color: C.text,
    border: alpha(C.ink, '22'),
    background: alpha(C.ink, '08'),
  },
}
const TODAY_IN_MARKETS_CATEGORY_PRIORITY = Object.keys(TODAY_IN_MARKETS_CATEGORY_META)
const TODAY_IN_MARKETS_SOURCE_LABELS = {
  'cbc-calendar': '央行排程',
  'cbc-news': '央行公告',
  'dgbas-calendar': '主計總處',
  'mof-calendar': '財政部',
  'fsc-rss': '金管會',
  'twse-ex-rights': 'TWSE',
  'auto-calendar': '市場行事曆',
  'market-cache': '盤面整理',
}

function isSafeExternalUrl(value) {
  if (!value) return false
  // eslint-disable-next-line codebase-rules/no-component-trycatch -- reason: URL constructor throws on malformed input; pure validator returning bool
  try {
    const parsed = new URL(String(value))
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

function toMarketDateString(value) {
  const raw = String(value || '')
    .trim()
    .replace(/\//g, '-')
    .slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : ''
}

function formatMarketItemDate(value) {
  const normalized = toMarketDateString(value)
  if (!normalized) return ''
  const parsed = new Date(`${normalized}T00:00:00`)
  if (Number.isNaN(parsed.getTime())) return normalized
  return new Intl.DateTimeFormat('zh-TW', {
    month: 'numeric',
    day: 'numeric',
  }).format(parsed)
}

function formatMarketItemDateTime(value, time = '') {
  const dateLabel = formatMarketItemDate(value)
  const timeLabel = String(time || '').trim()
  return [dateLabel, timeLabel].filter(Boolean).join(' ')
}

function formatTodayInMarketsRelativeLabel(value) {
  const parsed = parseEventTimestamp(value)
  if (!parsed) return ''

  const diffMs = Math.max(0, Date.now() - parsed.getTime())
  const hourMs = 60 * 60 * 1000
  const dayMs = 24 * hourMs
  if (diffMs < hourMs) return '剛剛'
  if (diffMs < dayMs) return `${Math.max(1, Math.floor(diffMs / hourMs))} 小時前`
  return `${Math.max(1, Math.floor(diffMs / dayMs))} 天前`
}

function parseEventTimestamp(value) {
  const raw = String(value || '').trim()
  if (!raw) return null
  const parsed = new Date(raw)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

function resolveTodayInMarketsCategory(event = {}) {
  const eventType = normalizeEventType(event?.eventType || event?.type)
  const type = String(event?.type || '')
    .trim()
    .toLowerCase()
  const catalystType = String(event?.catalystType || '')
    .trim()
    .toLowerCase()
  const source = String(event?.source || '')
    .trim()
    .toLowerCase()
  const segment = String(event?.marketSegment || '')
    .trim()
    .toLowerCase()
  const combinedText = `${event?.title || ''} ${event?.detail || ''}`.toLowerCase()

  if (
    segment === 'central-bank' ||
    source === 'cbc-news' ||
    source === 'cbc-calendar' ||
    /央行|外匯存底|匯率/.test(combinedText)
  ) {
    return { key: 'central-bank', ...TODAY_IN_MARKETS_CATEGORY_META['central-bank'] }
  }

  if (
    segment === 'macro' ||
    source === 'dgbas-calendar' ||
    source === 'mof-calendar' ||
    type === 'macro' ||
    catalystType === 'macro'
  ) {
    return { key: 'macro', ...TODAY_IN_MARKETS_CATEGORY_META.macro }
  }

  if (segment === 'regulator' || source === 'fsc-rss') {
    return { key: 'regulator', ...TODAY_IN_MARKETS_CATEGORY_META.regulator }
  }

  if (
    segment === 'calendar' ||
    source === 'auto-calendar' ||
    [
      'twse-ex-rights',
      'finmind-dividend',
      'finmind-capital-reduction',
      'mops-shareholder',
    ].includes(source) ||
    ['revenue', 'conference', 'earnings', 'dividend', 'shareholder'].includes(type) ||
    ['earnings', 'ex-dividend', 'shareholding-meeting', 'strategic'].includes(
      String(eventType || '')
    ) ||
    ['earnings', 'dividend', 'conference'].includes(catalystType)
  ) {
    return { key: 'calendar', ...TODAY_IN_MARKETS_CATEGORY_META.calendar }
  }

  if (
    ['market', 'market-summary', 'index', 'indices'].includes(type) ||
    source === 'market-cache'
  ) {
    return { key: 'market', ...TODAY_IN_MARKETS_CATEGORY_META.market }
  }

  return null
}

function resolveTodayInMarketsSourceLabel(source = '') {
  return (
    TODAY_IN_MARKETS_SOURCE_LABELS[
      String(source || '')
        .trim()
        .toLowerCase()
    ] || '官方來源'
  )
}

/**
 * 今天/本週/近一週 window label for a 今日市場 event date. The event date strings are Asia/Taipei calendar
 * days, so the distance from "today" must be measured in Taipei calendar days too — the old code anchored
 * "today" to the DEVICE-local day (`new Date(); setHours(0,0,0,0)`), which mislabels 今天 vs 本週 and
 * mis-sorts for any viewer whose device zone differs from Taipei. `calendarDaysBetween` (src/lib/datetime.js)
 * resolves BOTH sides to their Taipei calendar day (a Date via getTaipeiClock, a YMD string read directly),
 * so the diff is DST-immune and independent of the runner/device zone. Same class as the merged #54 tz fix.
 * `todayRef` is threaded from the caller so a single "now" labels + sorts a whole build deterministically.
 * @param {string} [dateValue]
 * @param {Date} [todayRef]
 * @returns {string}
 */
export function resolveTodayInMarketsWindowLabel(dateValue = '', todayRef = new Date()) {
  const normalized = toMarketDateString(dateValue)
  if (!normalized) return ''

  const diffDays = calendarDaysBetween(todayRef, normalized)
  if (diffDays == null) return ''
  if (diffDays === 0) return '今天'
  if (diffDays > 0 && diffDays <= 6) return '本週'
  if (diffDays < 0 && diffDays >= -6) return '近一週'
  return ''
}

function selectTodayInMarketsItems(items = [], limit = TODAY_IN_MARKETS_MAX_ITEMS) {
  const grouped = new Map()
  for (const key of TODAY_IN_MARKETS_CATEGORY_PRIORITY) grouped.set(key, [])
  for (const item of items) {
    if (!grouped.has(item.categoryKey)) grouped.set(item.categoryKey, [])
    grouped.get(item.categoryKey).push(item)
  }

  const selected = []
  const selectedIds = new Set()

  for (const key of TODAY_IN_MARKETS_CATEGORY_PRIORITY) {
    const firstItem = grouped.get(key)?.[0]
    if (!firstItem) continue
    selected.push(firstItem)
    selectedIds.add(firstItem.id)
    if (selected.length >= limit) return selected
  }

  for (const key of TODAY_IN_MARKETS_CATEGORY_PRIORITY) {
    for (const item of grouped.get(key) || []) {
      if (selectedIds.has(item.id)) continue
      selected.push(item)
      selectedIds.add(item.id)
      if (selected.length >= limit) return selected
    }
  }

  return selected
}

function resolveTodayInMarketsFreshness(items = []) {
  const timestamps = items
    .map((item) => parseEventTimestamp(item.updatedAt))
    .filter(Boolean)
    .sort((left, right) => right.getTime() - left.getTime())

  if (timestamps.length === 0) return { staleStatus: '', updatedAt: '', label: '' }

  const latest = timestamps[0]
  return {
    staleStatus: Date.now() - latest.getTime() > TODAY_IN_MARKETS_STALE_MS ? 'stale' : '',
    updatedAt: latest.toISOString(),
    label: formatTodayInMarketsRelativeLabel(latest),
  }
}

/**
 * Hero summary — total assets with supporting context
 */
function buildDashboardRiskLine(allHoldings = [], holdingDossiers = []) {
  const holdings = allHoldings.filter(hasDayQuote)
  const dossierByCode = new Map(
    (Array.isArray(holdingDossiers) ? holdingDossiers : [])
      .filter((dossier) => dossier && dossier.code != null)
      .map((dossier) => [String(dossier.code).trim().toUpperCase(), dossier])
  )
  const riskHolding = holdings
    .map((holding) => {
      const metric = getHoldingDisplayMetric(holding)
      return {
        code: String(holding.code || holding.stockCode || '').trim(),
        name: holding.name || holding.displayName || holding.code || '這檔',
        pct: metric.pct,
        thresholdPct: metric.thresholdPct,
      }
    })
    .filter((item) => Number.isFinite(item.thresholdPct))
    .sort((a, b) => a.pct - b.pct)[0]

  if (riskHolding && riskHolding.thresholdPct < 0) {
    const dossier = dossierByCode.get(riskHolding.code.toUpperCase())
    const invalidation = String(
      dossier?.thesis?.invalidation || dossier?.thesis?.invalidationCondition || ''
    ).trim()
    const pctText = `${riskHolding.thresholdPct.toFixed(2)}%`
    return invalidation
      ? `${riskHolding.name}從買進到現在 ${pctText} · 破壞條件：${invalidation}`
      : `${riskHolding.name}從買進到現在 ${pctText} · 還沒寫破壞條件，先確認買進理由。`
  }

  const largestHolding = holdings
    .map((holding) => {
      const metric =
        holding?.dayQuote?.current && holding.dayQuote.price != null
          ? getHoldingDisplayMetric(holding, { overridePrice: holding.dayQuote.price })
          : getHoldingDisplayMetric(holding)
      return {
        name: holding.name || holding.displayName || holding.code || '最大部位',
        value: Number.isFinite(metric.value) ? Math.max(0, metric.value) : null,
      }
    })
    .filter((item) => item.value > 0)
    .sort((a, b) => b.value - a.value)[0]

  if (largestHolding) {
    const hasUnquoted = holdings.length < allHoldings.length || allHoldings.some(isMissingPriceLike)
    return hasUnquoted
      ? `有報價的持股裡，${largestHolding.name} 部位最大；先確認論述與資料是否完整。`
      : `${largestHolding.name} 是目前最大部位；先確認論述與資料是否完整。`
  }

  return allHoldings.length
    ? '目前沒有可比較的有效持倉市值，不能據此判定沒有虧損。'
    : '目前沒有持倉部位可供查看。'
}

function isOlderThanTradingDay(day, tradingDay) {
  const own = toMarketDateString(day)
  const last = toMarketDateString(tradingDay)
  return Boolean(own && last && own < last)
}

function firstFiniteDashboardNumber(values = []) {
  for (const value of values) {
    const number = toNullableNumber(value)
    if (number != null) return number
  }
  return null
}

/**
 * Names the holdings behind the day's number, from the same daily changes that produced it:
 * the largest gains on a day in profit, the largest losses on a losing day.
 * Empty when no holding moved in that direction: the hero then shows no sentence at all.
 * The old name stays because config/raw-number-c-census.json tracks the Number() below by it.
 */
function buildPositivePnlPullquote(dayReport, dayTotalPnl, pnlDay) {
  if (!dayTotalPnl) return ''
  const direction = Math.sign(dayTotalPnl)
  const names = (Array.isArray(dayReport?.changes) ? dayReport.changes : [])
    .map((change) => {
      const pnl = Number(change?.todayPnl)
      return { name: String(change?.name || change?.code || '').trim(), pnl }
    })
    .filter((item) => item.name && Math.sign(item.pnl) === direction)
    .sort((a, b) => Math.abs(b.pnl) - Math.abs(a.pnl))
    .slice(0, 3)
    .map((item) => item.name)
  if (names.length === 0) return ''
  return `${quoteDayWord(pnlDay)}${direction > 0 ? '賺' : '賠'}最多的是 ${names.join('、')}。`
}

function TodayPnlHero({
  holdingsReadConfirmed = false,
  holdingsHaveConfirmedValues = false,
  todayPnlReadConfirmed = holdingsReadConfirmed,
  weeklyHitRateDetails = null,
  tradeLog = null,
  attentionCount = 0,
  attentionBreakdown = null,
  todayTotalPnl = 0,
  todayPnlHasPriceData = true,
  // #46: the canonical day-over-day pct, computed upstream against the PRIOR-CLOSE book
  // (usePortfolioDerivedData → todayRetPct). null when today has no usable price data.
  todayRetPct = null,
  todayPnlCoverage = null,
  todayPnlIsStale = false,
  valuation = null,
  holdings = [],
  holdingDossiers = [],
  portfolioName = '',
  headline = '',
  headlineGate = null,
  collapseUpstreamBanners = false,
  finmindFailureRows = [],
  finmindMaintenanceRows = [],
  dataRefreshRows = [],
  onRefreshReminder = null,
  dailyReport = null,
  holdingsDailyReport = null,
  analysisHistory = [],
  newsEvents = [],
  holdingsPriceIndexState = null,
  exRightsState = null,
  resolvedTradingDay = null,
  lastTradingDay = null,
  asOfIsFallback = false,
  asOfUpdateAvailability = 'available',
  stopLossQuotesStale = false,
  // Phase 6.5 R3 #6 (Charter P2 F-5, Claude R2 CC-2 upgrade P2 → P1):
  // canvas `project/v2/hero.jsx:153-156` ships TWO action buttons after
  // the NextLine grid ("現在開始復盤 →" primary + "先看 [risk-code] 細節"
  // ghost). Pre-F5 the live hero rendered NextLine rows as inert text
  // divs only, losing the canvas's primary call-to-action. Threading
  // `onNavigate` from DashboardPanel into the hero so the buttons can
  // route to /daily and /holdings respectively. Falls through to text-
  // only when `onNavigate` is unavailable (no regression).
  onNavigate = null,
  // B-019 R3 (Codex R2 P1 follow-up): TodayPnlHero must know the
  // viewMode so it can suppress per-stock content (pullquote with
  // holding names / risk line built from holdings) in insider-
  // compressed mode. Defaults to retail for legacy callers.
  viewMode = 'retail',
}) {
  const isMobileFold = useIsMobile('(max-width: 600px)')
  const [dismissedGateKey, setDismissedGateKey] = useState('')
  // B-019 R3: shared derive used by the pullquote + risk-line
  // branches below. When false (insider-compressed), generic
  // insider-safe copy replaces builders that read holding names.
  const showHoldingsRowsInHero = isViewModeEnabled('showHoldingsRows', viewMode)
  const holdingsFactsReportCandidate = holdingsDailyReport || dailyReport
  const holdingsFactsReportTradingDay = toMarketDateString(
    holdingsFactsReportCandidate?.marketDate ||
      holdingsFactsReportCandidate?.displayDate ||
      holdingsFactsReportCandidate?.date
  )
  const heroResolvedTradingDay = toMarketDateString(resolvedTradingDay)
  const holdingsFactsReport = heroResolvedTradingDay
    ? holdingsFactsReportTradingDay === heroResolvedTradingDay
      ? holdingsFactsReportCandidate
      : null
    : holdingsFactsReportCandidate
  const todayPnlNumber = toNullableNumber(todayTotalPnl)
  const todayPnlHasUsableNumber =
    holdingsHaveConfirmedValues &&
    todayPnlNumber != null &&
    todayPnlHasPriceData &&
    !todayPnlIsStale
  // 缺價→假損失 (family B): derive the cumulative-P&L $ fallback from the SAME integrity-aware
  // aggregate the return % uses (below), so (1) a missing-price leg can never fabricate a loss equal
  // to its full cost — its value AND cost are both excluded — and (2) it stays exact for
  // negative-cost / zero-cost corruption rows, where the raw `totalVal - totalCost` (pricedValue -
  // costBasis) diverges from the honest aggregate.pnl. `holdings` is the hero's authoritative
  // source; it already drives the cumulative return % on the line below.
  // The panel passes the shared day valuation, so this number, the header and the other pages agree.
  const cumulativeAggregate = useMemo(
    () => valuation || summarizeDayValuation(holdings),
    [valuation, holdings]
  )
  const fallbackTotalPnl = cumulativeAggregate.totalPnl
  // 缺價→假損失 (family B): when there is NO live today-P&L and EVERY holding is unpriced, the
  // cumulative P&L is genuinely UNKNOWN — aggregate.pnl is 0, but rendering「累積 P&L $0」is a
  // confident lie (reads as breakeven). Render — instead (muted, per DASHBOARD-LOCK 契約 2 palette).
  // A partial-missing book still has a real priced-subset P&L, so this only fires when nothing priced.
  const cumulativePnlUnknown =
    !holdingsHaveConfirmedValues ||
    (!holdingsReadConfirmed && holdings.length === 0) ||
    (!todayPnlHasUsableNumber && fallbackTotalPnl == null)
  // 持倉總值 (market value) is UNKNOWN whenever every holding is unpriced — independent of whether a
  // walk-back today-P&L happens to exist — so it guards on isUnpricedAggregate alone. Without this the
  // 4-DCell prints「持倉總值 0」for a total-outage book (a fabricated zero, same family as the P&L lie).
  const primaryPnlValue = todayPnlHasUsableNumber
    ? todayPnlNumber
    : roundDecimal(fallbackTotalPnl, 0)
  // The session behind the day's number. On a closed market it is not today.
  const todayPnlDay =
    heroResolvedTradingDay ||
    holdingsFactsReportTradingDay ||
    toMarketDateString(cumulativeAggregate.day)
  const primaryPnlLabel = todayPnlHasUsableNumber
    ? `${quoteDayWord(todayPnlDay, '今日').trim()} P&L`
    : '累積 P&L'
  // SWEEP-44: the cumulative-fallback % must be the honest costed return (excludes zero-cost). The
  // old `fallbackTotalPnl / totalCost` put a gifted holding's full value in the numerator over a
  // costed denominator → the same inflation the aggregate fix removed. Reuse the canonical
  // aggregate's retPct (null when no costed basis → hero shows no %, matching '—').
  const cumulativeReturnPct = cumulativeAggregate.totalRetPct
  // #46: `較前一交易日收盤` must divide by yesterday's closing VALUE, not by cost. Dividing today's move
  // by the cost basis answers "how much of my cost did today move", which on a book carrying any
  // unrealized gain reads far larger than the day actually was — and the caption claimed otherwise.
  // The correct series already exists upstream (`todayRetPct`), and it also gates its denominator to
  // holdings that have a usable today delta, so an unpriced holding cannot dilute it toward 0.
  // Without that value the hero shows no % rather than reconstructing a wrong one from cost.
  const todayRetPctNumber = toNullableNumber(todayRetPct)
  const primaryPnlPct = cumulativePnlUnknown
    ? null
    : todayPnlHasUsableNumber
      ? todayRetPctNumber
      : roundReturnPctForDisplay(cumulativeReturnPct, 2)
  const color = cumulativePnlUnknown
    ? C.textMute
    : primaryPnlValue > 0
      ? C.cta
      : primaryPnlValue < 0
        ? C.down
        : C.textSec
  // First-mount count-up roll for hero P&L (per v2 zero-click awareness mission).
  // Subsequent prop changes snap. Count-up values render directly instead of
  // through AnimatedNumber to avoid settle-per-frame jank during RAF updates.
  const animatedPnl = useCountUp(primaryPnlValue, 1100)
  const animatedSign = animatedPnl > 0.5 ? '+' : animatedPnl < -0.5 ? '-' : ''
  const pnlMagnitude = Math.abs(Math.round(animatedPnl)).toLocaleString()
  // SWEEP-41: a large / cumulative-fallback P&L (7+ digits, e.g. a 董座-scale portfolio's 累積 P&L on a
  // weekend) renders wider than a 375px viewport at the mobile hero scale; with `whiteSpace:nowrap` + body
  // `overflow-x:hidden` the trailing digits are silently CLIPPED off-screen (a 7-digit number already clips
  // at 375px per browser measurement). A denser CSS scale (class, not inline font — avoids
  // no-style-typography) keeps the WHOLE number readable. Keyed off the FINAL primaryPnlValue, not the
  // count-up animatedPnl, so the scale is stable from first paint (no mid-animation font jump/clip as the
  // roll crosses a digit boundary).
  const heroPnlIsDense =
    !cumulativePnlUnknown && Math.abs(Math.round(primaryPnlValue)).toString().length >= 7
  // v2 handoff §3.1 — wrap `+`/`-` and `$` in `.sign` / `.sym` spans so
  // the symbols shrink to 0.42em and baseline-align (mockup atoms.jsx
  // fmtMoneyTSX). The full visual subtree is `aria-hidden` and the parent
  // div carries the plain `aria-label`, so AT consistently announces
  // "正/負 美元 數字" without partially exposing magnitude as an
  // unwrapped text node (Codex Retro R1 #3 a11y).
  // all-unpriced cumulative P&L is UNKNOWN → visual '—', accessible name '無法計算' (never a fake $0).
  // NB: not a "being-updated" placeholder (those are banned by check-freshness-banned-copy / R4) —
  // this is a genuine no-priced-data unknown, phrased like the codebase's 報酬率無法計算.
  const pnlText = cumulativePnlUnknown ? '無法計算' : `${animatedSign}$${pnlMagnitude}`
  const pnlVisualNodes = cumulativePnlUnknown
    ? ['—']
    : [
        animatedSign && h('span', { key: 'sign', className: 'sign' }, animatedSign),
        h('span', { key: 'sym', className: 'sym' }, '$'),
        pnlMagnitude,
      ].filter(Boolean)
  const pnlPctText = primaryPnlPct == null ? '' : formatDashboardSignedPct(primaryPnlPct)
  const pnlPctBasisLabel = !todayPnlHasUsableNumber
    ? '累積報酬'
    : // Not 昨日: on a Monday or after a holiday the previous close is days old.
      '較前一交易日收盤'
  const portfolioLabel = displayPortfolioName({ displayName: portfolioName }) || '目前組合'
  const safeRefreshRows = Array.isArray(dataRefreshRows) ? dataRefreshRows : []
  const pendingRefreshRows = safeRefreshRows.filter((row) => {
    const status = String(row?.targetStatus || '')
      .trim()
      .toLowerCase()
    return status === 'missing' || status === 'failed'
  })
  const todayPnlCoverageExpectedValue = toNullableNumber(todayPnlCoverage?.expectedCount)
  const todayPnlCoverageExpectedCount =
    todayPnlCoverageExpectedValue == null ? 0 : Math.max(0, todayPnlCoverageExpectedValue)
  const todayPnlCoverageCoveredValue = toNullableNumber(todayPnlCoverage?.coveredCount)
  const todayPnlCoverageCoveredCount = Math.min(
    todayPnlCoverageExpectedCount,
    todayPnlCoverageCoveredValue == null ? 0 : Math.max(0, todayPnlCoverageCoveredValue)
  )
  const todayPnlCoverageMissingCount = Math.max(
    0,
    todayPnlCoverageExpectedCount - todayPnlCoverageCoveredCount
  )
  const todayPnlCoverageIncomplete = Boolean(
    todayPnlCoverageExpectedCount > 0 &&
    todayPnlCoverage?.isFullyCovered === false &&
    todayPnlCoverageMissingCount > 0
  )
  const pendingDataCount = Math.max(pendingRefreshRows.length, todayPnlCoverageMissingCount)
  const hasResolvedTradingDay = formatAsOfMonthDay(resolvedTradingDay) != null
  const showAsOfLabel =
    hasResolvedTradingDay || asOfUpdateAvailability === 'temporarily-unavailable'
  const headlineText = String(headline || '').trim() || '今日持倉重點'
  // 2026-05-18 audit: prefer buildDashboardHeroHeadline over the hard-coded
  // v3HeadlinePositive/Negative copy when the engine has enough market/report
  // signal; keep the legacy v3 copy as the conservative fallback. Engine
  // returns { headline, highlight }; we split headline around the highlight
  // substring to produce the 3-part [prefix, highlight, suffix] shape the
  // existing renderer (lines below) consumes.
  // Audit 2026-05-18 (user re-frame): pre-market-close the user wants to see
  // yesterday's data, NOT wait for today's close. The engine is happy with
  // "the most recent completed trading day's delta". For market = 0050 last
  // 2 trading closes (works pre-/post-close automatically). For portfolio =
  // weighted close-to-close delta across all holdings using FinMind history
  // (independent of today's intraday price feed status).
  // DASHBOARD 契約 5: the relative verdict reads only the admitted HPI pair, so the old
  // portfolioLatest／taiexProxy deltas (and the notes that explained why they were withheld) are gone.
  // The coverage note below is about the hero's own today-P&L number, not the comparison.
  // With a partial number on screen, the coverage line beside it says what is missing.
  const portfolioIncompleteNote =
    todayPnlCoverageIncomplete && !todayPnlHasUsableNumber
      ? `${quoteDayWord(todayPnlDay, '今日')}報酬資料不全（${todayPnlCoverageCoveredCount}/${todayPnlCoverageExpectedCount} 檔取得${cumulativeAggregate.isIntraday ? '盤中報價' : '收盤價'}，${todayPnlCoverageMissingCount} 檔未取得），暫不計算整組${quoteDayWord(todayPnlDay, '今日')}報酬。`
      : ''
  const engineHeadline = useMemo(
    () =>
      buildDashboardHeroHeadline({
        holdings: holdingsReadConfirmed ? holdings : [],
        dailyReport: holdingsReadConfirmed ? dailyReport : null,
        analysisHistory: holdingsReadConfirmed ? analysisHistory : [],
        holdingsPriceIndex: holdingsReadConfirmed ? holdingsPriceIndexState : null,
        today: todayStorageDate(),
        aggregateOnly: !showHoldingsRowsInHero,
      }),
    [
      holdingsReadConfirmed,
      holdings,
      dailyReport,
      analysisHistory,
      holdingsPriceIndexState,
      showHoldingsRowsInHero,
    ]
  )
  // Audit Phase 3A (Codex Phase 3 finding 2) — pre-fix the conservative
  // path (no daily report, no market snapshot) rendered hardcoded
  // action headlines asserting `該收手` / `該處理` even with no
  // evidence of any specific stock-level action. Now we drop the
  // legacy action copy and show a neutral data-pending headline; the
  // engine's `headline` is preferred when it has signal.
  //
  // engine returns `state` = 'insufficient-data' on the conservative path
  // (no daily report, no market snapshot). In that case we render the
  // neutral data-pending headline — the engine drives once it has signal.
  //
  const engineIsConservative =
    !holdingsReadConfirmed ||
    String(engineHeadline?.state || '') === 'insufficient-data' ||
    String(engineHeadline?.marketRegime || '') === 'pending'
  const engineParts = useMemo(() => {
    const full = String(engineHeadline?.headline || '').trim()
    const hl = String(engineHeadline?.highlight || '').trim()
    if (!full) return null
    if (!hl) return [full, '', '']
    const idx = full.indexOf(hl)
    if (idx < 0) return [full, '', '']
    return [full.slice(0, idx), hl, full.slice(idx + hl.length)]
  }, [engineHeadline])
  // Neutral fallback for the conservative state — no fabricated
  // stock-level action language. Highlight conveys "data settling"
  // without claiming a specific position needs attention.
  // 2026-06-09 dogfood follow-up to PR #408 (keyframe opacity removal):
  // The dashboard hero used to render this fallback during the brief window
  // before `useTaiexProxyTodayPct` and `usePortfolioLatestDailyPct` (both
  // removed in PR-HPI-6, #1209; the hero now reads the HPI hook) finished
  // their async fetch. Pre-PR #408 the `.fade-up` keyframe started at
  // `opacity: 0` so the fallback render was invisible until the engine
  // resolved — only the resolved headline was ever seen. PR #408 dropped
  // opacity from the entry keyframe (per v2 §7.99 "只動 transform"), so the
  // fallback became visible and flashed against the engine's "no claim"
  // headline ("今日先看資料完整度") on the second render.
  //
  // Fix: align the fallback to the engine's state-agnostic editorial
  // reminder. That copy is honest in all states (loading / no-claim /
  // has-claim is a separate branch) and avoids the state-bound promise
  // of "等資料補齊" which would be a lie in the no-claim resolved state.
  // The "稍候再看" highlight token shifts to "不把未完成分析當結論".
  const conservativeFallbackParts = ['今日先看資料完整度。\n', '不把未完成分析當結論', '。']
  const v3HeadlineParts = engineParts || conservativeFallbackParts
  const v3HeadlineText = v3HeadlineParts.join('')
  const headlineGateKey = headlineGate
    ? [headlineGate.resource, headlineGate.reason, portfolioLabel].filter(Boolean).join(':')
    : ''
  const showHeadlineGate = Boolean(
    headlineGate && !collapseUpstreamBanners && dismissedGateKey !== headlineGateKey
  )
  const hpiComparison = engineIsConservative ? null : engineHeadline?.hpiComparison || null
  const candidateHeadlineVisible = !engineIsConservative && Boolean(hpiComparison)
  // An older report (or no dated legacy claim) may not speak here. Its text is folded, with its date, at the end of the page.
  const claimIsOld =
    !engineHeadline?.claimDay || isOlderThanTradingDay(engineHeadline?.claimDay, lastTradingDay)
  const claimSubcopyMounted =
    !engineIsConservative &&
    showHoldingsRowsInHero &&
    !claimIsOld &&
    Boolean(engineHeadline?.subcopy) &&
    Boolean(hpiComparison)
  // DASHBOARD 契約 5: basis line + four §1.1 disclosures only while an HPI comparison is on screen.
  // D-13: price-vs-0050 comparison does not depend on FinMind fundamentals gates.
  const showComparisonBasis = candidateHeadlineVisible || claimSubcopyMounted
  const safeHeadlineText = v3HeadlineText || headlineText
  const headlineColor = C.text
  // `holdingsDailyReport` is set only when the report, not the quotes, produced the day's number.
  const dayReport = holdingsDailyReport
    ? holdingsFactsReport
    : buildQuoteDayReport(holdings) || holdingsFactsReport
  const pullquoteText = !todayPnlHasUsableNumber
    ? cumulativePnlUnknown
      ? '目前沒有可核對的完整單日損益，先別據此判斷單日變動。'
      : '上方是累積損益，不能當成單日變動。'
    : !holdingsReadConfirmed
      ? ''
      : showHoldingsRowsInHero
        ? buildPositivePnlPullquote(dayReport, todayPnlNumber, todayPnlDay)
        : '這個組合只看合計，不列個股。'
  const riskLineBody = !holdingsReadConfirmed
    ? '目前無法確認持倉，先別據此判斷風險。'
    : stopLossQuotesStale
      ? '今天收盤價尚未取得，暫不判斷停損與虧損風險。'
      : buildDashboardRiskLine(effectiveMetricHoldings(holdings), holdingDossiers)

  const handleSpotlightMove = (event) => {
    const host = event.currentTarget
    const rect = host.getBoundingClientRect()
    host.style.setProperty('--spotlight-x', `${event.clientX - rect.left}px`)
    host.style.setProperty('--spotlight-y', `${event.clientY - rect.top}px`)
    host.style.setProperty('--spotlight-opacity', '1')
  }
  const handleSpotlightLeave = (event) => {
    event.currentTarget.style.setProperty('--spotlight-opacity', '0')
  }
  const hasDailyReport = Boolean(
    dailyReport || (Array.isArray(analysisHistory) && analysisHistory.length > 0)
  )
  const hasEventVerification =
    Array.isArray(newsEvents) &&
    newsEvents.some(
      (event) =>
        event &&
        event.recordType !== 'news' &&
        (event.status === 'tracking' || typeof event.correct === 'boolean')
    )

  return h(
    'section',
    {
      'data-testid': 'dashboard-poster-hero',
      className: 'editorial-stage spotlight-host editorial-dashboard-hero',
      onMouseMove: handleSpotlightMove,
      onMouseLeave: handleSpotlightLeave,
      style: {
        position: 'relative',
        overflow: 'hidden',
        marginBottom: 0,
        paddingTop: isMobileFold ? 58 : 64,
        paddingBottom: isMobileFold ? 64 : 88,
        background: 'transparent',
        border: 'none',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        boxShadow: 'none',
      },
    },
    h('div', { className: 'editorial-sunburst' }),
    // Editorial watermark wordmark · final decision 2026-05-07 (user pick A):
    // use the localised product name "持倉看板" rather than the v2 mockup's
    // Latin "PORTFOLIO". Rationale: docs/specs/2026-05-07-v2-claude-design-handoff.md
    // §1 names the product in Chinese; the locale lint (check-user-facing-locale.mjs)
    // expects Chinese literals in user-facing components; bleed-off-screen
    // editorial silhouette still works at clamp(120-320px). If a future round
    // wants to override to "PORTFOLIO" for visual contrast, add an entry to
    // .locale-known-fails.json with reason linking back to that decision doc.
    h(
      'div',
      {
        className: 'editorial-watermark bottom-right',
        'aria-hidden': 'true',
      },
      '持倉看板'
    ),
    h(
      'div',
      {
        className: 'editorial-shell',
        style: {
          position: 'relative',
          zIndex: 2,
          display: 'grid',
          gap: isMobileFold ? 32 : 50,
        },
      },
      h(
        'div',
        {
          className: 'fade-up',
          style: {
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'baseline',
            flexWrap: 'wrap',
            gap: 16,
          },
        },
        h(
          'div',
          { className: 'caps' },
          showAsOfLabel
            ? [
                h(AsOfLabel, {
                  key: 'as-of-top',
                  resolvedTradingDay,
                  isFallback: asOfIsFallback,
                  label: '持倉看板 ·',
                }),
                cumulativeAggregate.isIntraday ? ' 盤中' : null,
              ]
            : '持倉看板'
        ),
        h(
          'div',
          {
            // DASHBOARD-PAGE-DESIGN-LOCK §「契約 3」: hero status caption
            // testid + the caption color stays var(--cta) (NO red — §契約 2).
            'data-testid': 'dashboard-hero-status',
            className: 'caps',
            style: {
              color: C.cta,
              display: 'inline-flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '4px 8px',
            },
          },
          '● ',
          pendingDataCount > 0
            ? `資料待補 ${pendingDataCount} 檔`
            : asOfUpdateAvailability === 'temporarily-unavailable'
              ? '暫時無法更新'
              : '資料已更新',
          showAsOfLabel
            ? [
                ' · ',
                h(
                  'span',
                  { key: 'as-of-wrap', style: { whiteSpace: 'nowrap' } },
                  h(AsOfLabel, {
                    key: 'as-of',
                    resolvedTradingDay,
                    isFallback: asOfIsFallback,
                  }),
                  cumulativeAggregate.isIntraday ? ' 盤中' : ' 收盤'
                ),
              ]
            : null
        )
      ),
      holdingsReadConfirmed &&
        h(FinmindFailureRows, { rows: finmindFailureRows, aggregateOnly: !showHoldingsRowsInHero }),
      holdingsReadConfirmed &&
        h(FinmindMaintenanceRows, {
          rows: finmindMaintenanceRows,
          aggregateOnly: !showHoldingsRowsInHero,
        }),
      holdingsReadConfirmed &&
        showHeadlineGate &&
        h(AccuracyGateBlock, {
          reason: headlineGate.reason,
          resource: headlineGate.resource,
          context: headlineGate.context,
          onRetry: typeof onRefreshReminder === 'function' ? onRefreshReminder : null,
          onDismiss: () => setDismissedGateKey(headlineGateKey),
        }),
      holdingsReadConfirmed &&
        h(
          'div',
          { className: 'fade-up delay-1', style: { display: 'grid', gap: 12 } },
          h(
            'h2',
            {
              'data-testid': 'dashboard-headline',
              className: 'serif display-headline',
              style: {
                margin: 0,
                ...(isMobileFold ? { fontSize: 42 } : {}),
                color: headlineColor,
                maxWidth: isMobileFold ? 342 : 1080,
                whiteSpace: 'pre-line',
              },
              'aria-label': safeHeadlineText,
            },
            // PR #416: wrap the dynamic headline body in a `key`-changed
            // span so React unmounts the previous version and remounts
            // the new one.
            h(
              'span',
              {
                key: v3HeadlineText,
                className: 'dashboard-headline-body',
                style: { display: 'inline' },
              },
              v3HeadlineParts[0],
              h(
                'span',
                {
                  key: 'kw',
                  'data-testid': 'dashboard-headline-highlight',
                  style: { color: C.cta },
                },
                v3HeadlineParts[1]
              ),
              v3HeadlineParts[2]
            )
          ),
          engineIsConservative &&
            engineHeadline?.subheadline &&
            h(
              'p',
              {
                'data-testid': 'dashboard-hero-comparison-note',
                className: 'serif',
                style: {
                  margin: 0,
                  maxWidth: isMobileFold ? 342 : 760,
                  color: C.textSec,
                },
              },
              engineHeadline.subheadline
            ),
          // Charter P5 fix (Codex R1 §B.5 item #2 · 2026-05-24): spec
          // `docs/specs/2026-05-12-dashboard-headline-engine.md` §8 step 2
          // requires DashboardPanel to render `headline`, `highlight`, AND
          // `subcopy`. Pre-fix only headline+highlight were rendered; the
          // engine-computed `subcopy` (sourceDate + claim + contributors)
          // was dropped on the floor. Renders below the highlight in a
          // smaller editorial register, distinct from the PnL pullquote
          // below (which serves an emotional-anchor role, different
          // purpose).
          // B-019 R5 (Codex R4 P1 #1): `engineHeadline.subcopy` is
          // built from `report.aiInsight` + `summarizeHoldingsPair`
          // — it interpolates raw in-portfolio names/codes that
          // `sanitizeDailyReportForHoldings` intentionally
          // preserves. Suppress the subcopy mount in insider mode.
          claimSubcopyMounted &&
            h(
              'p',
              {
                'data-testid': 'dashboard-headline-subcopy',
                className: 'serif',
                style: {
                  margin: 0,
                  marginTop: isMobileFold ? 8 : 10,
                  maxWidth: isMobileFold ? 342 : 760,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=charter-p5 reason=dashboard-subcopy/2026-05-24
                  fontSize: isMobileFold ? 15 : 17,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=charter-p5 reason=dashboard-subcopy/2026-05-24
                  lineHeight: 1.55,
                  color: C.textSec,
                },
              },
              engineHeadline.subcopy
            ),
          showComparisonBasis &&
            h(
              'p',
              {
                'data-testid': 'dashboard-hero-comparison-basis',
                className: 'serif',
                style: {
                  margin: 0,
                  maxWidth: isMobileFold ? 342 : 760,
                  color: C.textMute,
                },
              },
              showHoldingsRowsInHero
                ? '持股 vs 大盤（價格）｜大盤＝0050 價格報酬 '
                : '持股 vs 大盤（價格） ',
              h(AsOfLabel, { resolvedTradingDay: hpiComparison.latestDate })
            ),
          showComparisonBasis &&
            hpiComparison.disclosures.map((line) =>
              h(
                'p',
                {
                  key: line.token,
                  'data-testid': 'dashboard-hero-disclosure',
                  'data-token': line.token,
                  className: 'serif',
                  style: {
                    margin: 0,
                    maxWidth: isMobileFold ? 342 : 760,
                    color: C.textMute,
                  },
                },
                line.text
              )
            ),
          portfolioIncompleteNote &&
            h(
              'p',
              {
                'data-testid': 'dashboard-portfolio-incomplete-note',
                className: 'serif',
                style: {
                  margin: 0,
                  marginTop: isMobileFold ? 8 : 10,
                  maxWidth: isMobileFold ? 342 : 760,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=sweep-42 reason=portfolio-return-incomplete-note
                  fontSize: isMobileFold ? 15 : 17,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=sweep-42 reason=portfolio-return-incomplete-note
                  lineHeight: 1.55,
                  color: C.textSec,
                },
              },
              portfolioIncompleteNote
            )
        ),
      h(
        'div',
        {
          className: 'fade-up delay-2',
          style: {
            display: 'grid',
            gap: isMobileFold ? 8 : 10,
            alignItems: 'end',
          },
        },
        h('div', { className: 'caps', style: { color: C.textMute } }, primaryPnlLabel),
        h(
          'div',
          {
            'data-testid': 'dashboard-today-pnl-value',
            className: `num hero-num${heroPnlIsDense ? ' hero-num--dense' : ''}`,
            style: { color, whiteSpace: 'nowrap' },
            // v2 handoff §3.1 a11y — parent's `aria-label` is the accessible
            // name; the entire visual subtree is `aria-hidden` so AT does
            // not recurse into the decomposed `+` / `$` / magnitude. No
            // non-standard `role="text"` (Codex Retro R2 #1) and no DOM
            // text duplication via sr-only sibling.
            'aria-label': pnlText,
          },
          h('span', { 'aria-hidden': 'true' }, ...pnlVisualNodes)
        ),
        pnlPctText &&
          h(
            'div',
            {
              className: 'num display-md',
              style: {
                color,
                opacity: 0.86,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontWeight: 600,
              },
            },
            `${pnlPctText} · ${pnlPctBasisLabel}`
          ),
        !cumulativePnlUnknown &&
          h(QuoteCoverageLine, {
            testId: 'dashboard-pnl-coverage',
            coveredCount: todayPnlHasUsableNumber
              ? todayPnlCoverageCoveredCount
              : cumulativeAggregate.quotedCount,
            expectedCount: todayPnlHasUsableNumber
              ? todayPnlCoverageExpectedCount
              : cumulativeAggregate.quotableCount,
            resolvedTradingDay,
            isFallback: asOfIsFallback,
            isIntraday: cumulativeAggregate.isIntraday,
          }),
        ...(() => {
          const exView = buildExRightsViewModel({
            holdings,
            tradeLog,
            exRightsState,
            displayDate: todayPnlDay || resolvedTradingDay,
            isAggregateOnly: !showHoldingsRowsInHero,
          })
          const lines = todayPnlHasUsableNumber ? exView.todayLines : exView.cumulativeLines
          return lines.map((line, idx) =>
            h(
              'div',
              {
                key: `ex-rights-${idx}`,
                'data-testid': 'dashboard-ex-rights-note',
                className: 'text-xs',
                style: { color: C.textMute },
              },
              line
            )
          )
        })(),
        cumulativeAggregate.invalidQtyCount > 0 &&
          h(
            'div',
            {
              'data-testid': 'dashboard-invalid-qty-note',
              className: 'text-xs',
              style: { color: C.textMute },
            },
            showHoldingsRowsInHero
              ? `不含 ${cumulativeAggregate.invalidQtyCount} 檔股數讀不到：${(
                  cumulativeAggregate.invalidQtyHoldings || []
                )
                  .map((row) => String(row?.name || row?.code || '').trim())
                  .filter(Boolean)
                  .slice(0, 5)
                  .join('、')}`
              : `不含 ${cumulativeAggregate.invalidQtyCount} 檔股數讀不到`
          )
      ),
      pullquoteText &&
        h(
          'p',
          {
            className: 'editorial-pullquote fade-up delay-3',
            ...(todayPnlHasUsableNumber && showHoldingsRowsInHero
              ? { 'data-testid': 'dashboard-day-contributors' }
              : {}),
            style: {
              margin: 0,
              maxWidth: 900,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: isMobileFold ? 18 : 'clamp(28px, 2.6vw, 38px)',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              lineHeight: 1.42,
              color: C.text,
            },
          },
          pullquoteText
        ),
      h(DashboardHeroMetrics, {
        holdings,
        holdingsReadConfirmed,
        tradeLog,
        weeklyHitRateDetails,
        attentionCount,
        attentionBreakdown,
        todayTotalPnl: todayPnlNumber,
        todayPnlHasUsableNumber,
        todayPnlDay,
        todayPnlLeftOutCount: todayPnlCoverageMissingCount,
        invalidQtyCount: cumulativeAggregate.invalidQtyCount || 0,
        todayPnlReadConfirmed,
        onNavigate,
      }),
      h(
        'div',
        {
          className: 'fade-up delay-5',
          style: {
            display: 'grid',
            gap: isMobileFold ? 14 : 18,
            maxWidth: 760,
            borderTop: `1px solid ${alpha(C.ink, '10')}`,
            paddingTop: isMobileFold ? 18 : 24,
          },
        },
        hasDailyReport
          ? h(DashboardNextLine, {
              kind: 'action',
              label: '下一步',
              body: '查看既有盤後分析與事件驗證',
              onClick: typeof onNavigate === 'function' ? () => onNavigate('daily') : null,
              testId: 'dashboard-next-action-link',
            })
          : hasEventVerification
            ? h(DashboardNextLine, {
                kind: 'action',
                label: '下一步',
                body: '查看既有事件驗證結果',
                onClick: typeof onNavigate === 'function' ? () => onNavigate('events') : null,
                testId: 'dashboard-next-action-link',
              })
            : null,
        holdingsReadConfirmed &&
          holdings.length > 0 &&
          (!todayPnlHasUsableNumber || todayPnlCoverageIncomplete) &&
          h(DashboardNextLine, {
            kind: 'warn',
            label: '提醒',
            body:
              todayPnlCoverageCoveredCount > 0 && todayPnlCoverageMissingCount > 0
                ? '有部位未計入這個損益讀數，先別把它當成整個組合的變動。'
                : '先別把不完整的損益讀數當成整個組合的變動。',
          }),
        holdingsReadConfirmed && holdings.length > 0 && !todayPnlHasUsableNumber
          ? null
          : h(DashboardNextLine, {
              kind: 'warn',
              label: '提醒',
              // B-019 R3 (Codex R2 P1 follow-up): `riskLineBody` is
              // `buildDashboardRiskLine(holdings)` which can spell
              // out a per-stock code/name in insider mode. Swap to
              // an aggregate-safe sentence.
              body: showHoldingsRowsInHero
                ? riskLineBody
                : '組合層級先觀察。個股風險敘事這輪不展開，等收盤分析再說。',
            }),
        // Phase 6.5 R3 #6 (Charter P2 F-5): canvas hero.jsx:153-156
        // anchors the hero CTA row with TWO interactive buttons after
        // the NextLine prose. Primary routes to the closing-analysis
        // ritual; ghost routes to the holdings table where the user
        // can drill into a flagged risk. Only rendered when navigation
        // is available (no regression for embed/preview contexts).
        // R3 #6.1 (Qwen R4 F1 + F2): pre-fix used non-existent CSS classes
        // `delay-6` (only `.delay-1` to `.delay-5` defined in index.css) and
        // `btn.lg` (no `.lg` size modifier on `.btn`). Fixed: use `delay-5`
        // (last cascade tier, ~400ms) so the CTA row still staggers in after
        // the NextLine rows, and drop `.lg` since the button base padding is
        // appropriate for the hero (canvas spec uses larger but `.lg` was
        // never wired). Visual polish can revisit when a dedicated hero-cta
        // size class is added.
        typeof onNavigate === 'function' &&
          h(
            'div',
            {
              className: 'fade-up delay-5',
              style: {
                marginTop: isMobileFold ? 18 : 24,
                display: 'flex',
                gap: 12,
                flexWrap: 'wrap',
              },
            },
            h(
              'button',
              {
                type: 'button',
                className: 'btn primary',
                'data-testid': 'dashboard-hero-cta-start-ritual',
                onClick: () => onNavigate('daily'),
                'aria-label': '前往今日收盤分析儀式',
              },
              '現在開始復盤 →'
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'btn ghost',
                'data-testid': 'dashboard-hero-cta-review-holdings',
                onClick: () => onNavigate('holdings'),
                'aria-label': '前往持倉看細節',
              },
              '看持倉細節'
            )
          )
      )
    )
  )
}

function DashboardNextLine({ kind = 'action', label, body, onClick = null, testId = undefined }) {
  const color = kind === 'warn' ? C.ctaSoft || C.amber : C.cta
  const symbol = kind === 'warn' ? '!' : '›'
  return h(
    'div',
    {
      style: {
        display: 'flex',
        alignItems: 'flex-start',
        gap: 14,
      },
    },
    h(
      'span',
      {
        'aria-hidden': 'true',
        className: 'num',
        style: {
          color,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 18,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontWeight: 700,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          lineHeight: 1.3,
          flexShrink: 0,
        },
      },
      symbol
    ),
    h(
      'div',
      { style: { minWidth: 0 } },
      h('div', { className: 'caps', style: { color } }, label),
      typeof onClick === 'function'
        ? h(
            'button',
            {
              type: 'button',
              className: 'btn ghost',
              'data-testid': testId,
              onClick,
              style: {
                marginTop: 6,
                minHeight: 44,
                padding: '6px 12px',
                cursor: 'pointer',
                // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=PD-76 reason=clickable next-step link matches hero next-line text scale
                fontSize: 16,
                // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=PD-76 reason=clickable next-step link matches hero next-line text scale
                lineHeight: 1.5,
                color: C.text,
              },
            },
            `${body} →`
          )
        : h(
            'div',
            {
              'data-testid': testId,
              style: {
                marginTop: 6,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 16,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                lineHeight: 1.5,
                color: C.text,
              },
            },
            body
          )
    )
  )
}

/**
 * The three holdings with the largest cumulative result, gains first. The client has no complete
 * per-holding weekly result (daily reports exist only for days the owner ran one), so this does not
 * claim to be about the week.
 */
function DashboardRecapSection({
  holdings = [],
  winners = [],
  losers = [],
  resolvedTradingDay = null,
  onNavigate = null,
}) {
  const leftOutCodes = new Set(
    holdings.filter((holding) => !hasDayQuote(holding)).map((holding) => holding.code)
  )
  const quotedOnly = (rows) => rows.filter((row) => row && !leftOutCodes.has(row.code))
  const rows = quotedOnly([...(winners || []), ...(losers || [])])
  const fallbackRows = quotedOnly(holdings)
  const useRawRows = rows.length > 0
  const candidates = (useRawRows ? rows : fallbackRows)
    .map((item) => {
      if (isMissingPriceLike(item)) return null
      const metric = useRawRows ? null : getHoldingDisplayMetric(item)
      const pnl = useRawRows
        ? firstFiniteDashboardNumber([item.pnl, item.unrealizedPnl, item.totalPnl])
        : metric.pnl
      const pct = useRawRows
        ? firstFiniteDashboardNumber([item.pct, item.pnlPct, item.returnPct])
        : metric.pct
      if (!Number.isFinite(pnl)) return null
      return {
        code: item.code || item.stockCode || '',
        name: item.name || item.displayName || item.code || '未命名',
        pnl,
        pct,
        reason: item.reason || item.thesis || '',
      }
    })
    .filter(Boolean)
    .sort((a, b) => Math.abs(b.pnl) - Math.abs(a.pnl))
    .slice(0, 3)
  const gains = candidates.filter((item) => item.pnl > 0)
  const flats = candidates.filter((item) => item.pnl === 0)
  const losses = candidates.filter((item) => item.pnl < 0)

  if (candidates.length === 0) return null

  const countLabel = [
    gains.length > 0 ? `${gains.length} 檔賺` : '',
    losses.length > 0 ? `${losses.length} 檔賠` : '',
    flats.length > 0 ? `${flats.length} 檔打平` : '',
  ]
    .filter(Boolean)
    .join('、')

  return h(
    'section',
    {
      className: 'dashboard-recap-section pane-fade editorial-shell',
      style: {
        margin: 'clamp(56px, 7vw, 88px) 0',
        paddingTop: 36,
        borderTop: `1px solid ${alpha(C.ink, '10')}`,
      },
    },
    h(
      'div',
      { style: { display: 'grid', gap: 18, marginBottom: 40 } },
      h(
        'div',
        { className: 'caps' },
        '未實現損益，從買進算到現在',
        formatAsOfMonthDay(resolvedTradingDay) != null && [
          ' · ',
          h(AsOfLabel, { key: 'as-of', resolvedTradingDay }),
        ]
      ),
      h(
        'h2',
        {
          className: 'serif display-xl',
          style: {
            margin: 0,
            color: C.text,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1.05,
          },
        },
        `帳上賺賠最大的 ${candidates.length} 檔：${countLabel}。`
      )
    ),
    h(
      'div',
      {
        style: {
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
          gap: 'clamp(24px, 3vw, 40px)',
        },
      },
      [...gains, ...flats, ...losses].map((item) =>
        h(DashboardRecapItem, {
          key: item.code || item.name,
          item: { ...item, pnl: roundDecimal(item.pnl, 0) },
        })
      )
    ),
    typeof onNavigate === 'function' &&
      h(
        'button',
        {
          type: 'button',
          className: 'btn ghost',
          onClick: () => onNavigate('holdings'),
          style: { marginTop: 32 },
        },
        '看完整持倉'
      )
  )
}

function DashboardRecapItem({ item }) {
  const positive = item.pnl >= 0
  // Per DASHBOARD-PAGE-DESIGN-LOCK §「契約 1」 + UI-UX-SPEC.md:187 +
  // panes.jsx:46-49 canonical: warn-tone is `cta-soft` (灰橘 within the
  // brand-orange family), NOT generic `negative` (deep gray). The recap
  // accents must stay tonally adjacent to CTA so the editorial rhythm
  // reads as "順風 / 緩順風" instead of "好 / 中性".
  // BG audit wf_9535e63d MED finding.
  const color = positive ? C.cta : C.ctaSoft || C.cta
  // Guard on the ROUNDED value so an effectively-flat mover (e.g. -0.004 → "-0.00%") is hidden like an
  // exact zero, instead of rendering a misleading signed zero.
  const roundedRecapPct = Number.isFinite(item.pct) ? roundReturnPctForDisplay(item.pct, 2) : null
  const pctLabel =
    roundedRecapPct != null && roundedRecapPct !== 0
      ? formatDashboardSignedPct(roundedRecapPct)
      : ''
  const roundedPnl = roundForSignedDisplay(item.pnl, 0) ?? 0
  const pnlLabel = `${roundedPnl >= 0 ? '+' : '-'}${Math.abs(roundedPnl).toLocaleString()}`
  const resultLabel =
    roundedPnl === 0
      ? '帳上打平'
      : `帳上${roundedPnl > 0 ? '賺' : '賠'} ${Math.abs(roundedPnl).toLocaleString()} 元`
  return h(
    'article',
    {
      'data-testid': 'dashboard-recap-item',
      'data-tone': positive ? 'positive' : 'warn',
      style: {
        paddingTop: 24,
        borderTop: `2px solid ${color}`,
      },
    },
    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
    h('div', { className: 'num', style: { fontSize: 12, color: C.textMute } }, item.code || '—'),
    h(
      'div',
      {
        className: 'serif',
        style: {
          marginTop: 4,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 22,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          letterSpacing: '-0.01em',
          color: C.text,
        },
      },
      item.name
    ),
    h(
      'div',
      {
        className: 'num',
        style: {
          marginTop: 8,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 28,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontWeight: 600,
          color,
        },
      },
      pctLabel || pnlLabel
    ),
    h('div', { className: 'text-xs', style: { marginTop: 8, color: C.textSec } }, resultLabel),
    item.reason &&
      h(
        'p',
        {
          style: {
            marginTop: 14,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 14,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1.65,
            color: C.textSec,
          },
        },
        item.reason
      )
  )
}

/** Older generated text: one small closed line that names its date. The text itself stays inside. */
function OldGeneratedText({ testId, label, day, children }) {
  return h(
    'details',
    { 'data-testid': testId, 'data-old': 'true', className: 'text-xs' },
    h(
      'summary',
      {
        'data-testid': 'dashboard-old-text-toggle',
        style: {
          minHeight: 44,
          padding: '13px 0',
          color: C.textMute,
          cursor: 'pointer',
        },
      },
      `舊的${label} · `,
      formatAsOfMonthDay(day) != null ? h(AsOfLabel, { resolvedTradingDay: day }) : '日期不明'
    ),
    h('div', { style: { marginTop: 8 } }, children)
  )
}

/**
 * AI Quick Summary — latest closing analysis excerpt, with the day it was written for
 */
function AiQuickSummary({ latestInsight, insightDay = '', isOld = false }) {
  if (!latestInsight) return null
  const full = String(latestInsight || '')
  const firstBreak = full.search(/\n#{1,3}\s|\n---/)
  const summary = firstBreak > 0 ? full.slice(0, firstBreak).trim() : full.slice(0, 200).trim()
  if (!summary) return null
  const text = h(MarkdownText, { text: summary, color: C.textSec })
  if (isOld) {
    return h(
      OldGeneratedText,
      { testId: 'dashboard-ai-summary', label: ' AI 快評', day: insightDay },
      text
    )
  }

  return h(
    Card,
    {
      'data-testid': 'dashboard-ai-summary',
      'data-old': 'false',
      style: { marginBottom: 8, borderLeft: `3px solid ${C.neutralIron}` },
    },
    h(
      'div',
      {
        style: {
          ...lbl,
          color: C.neutralIron,
          marginBottom: 4,
        },
      },
      'AI 快評',
      formatAsOfMonthDay(insightDay) != null && [
        ' · ',
        h(AsOfLabel, { key: 'as-of', resolvedTradingDay: insightDay }),
      ]
    ),
    text
  )
}

function hasMorningNoteText(note) {
  if ([note?.headline, note?.summary, note?.lead].some((text) => String(text || '').trim())) {
    return true
  }
  if (
    Array.isArray(note?.focusPoints) &&
    note.focusPoints.some((point) =>
      String(typeof point === 'string' ? point : point?.text || point?.title || '').trim()
    )
  ) {
    return true
  }
  if (Array.isArray(note?.blocks) && note.blocks.length > 0) return true
  return Object.values(note?.sections || {}).some((rows) => Array.isArray(rows) && rows.length > 0)
}

export function buildTodayInMarketsItems(newsEvents = []) {
  const safeEvents = Array.isArray(newsEvents) ? newsEvents : []
  // Single "now" for the whole build so every window label + distance is measured against the same
  // Asia/Taipei calendar day (deterministic even if a render straddles Taipei midnight).
  const today = new Date()

  const items = safeEvents
    .map((event, index) => {
      const category = resolveTodayInMarketsCategory(event)
      if (!category) return null

      const source = String(event?.source || '')
        .trim()
        .toLowerCase()
      const date = toMarketDateString(event?.eventDate || event?.date)
      const time = String(event?.time || '').trim()
      const link = [event?.link, event?.url, event?.sourceUrl, event?.source_url]
        .map((value) => String(value || '').trim())
        .find((value) => isSafeExternalUrl(value))
      // Distance in Taipei calendar days (DST-immune, device-zone-independent) — the mis-sort in NEW-C
      // came from anchoring this to the device-local day.
      const diffDays = date ? calendarDaysBetween(today, date) : null
      const dateDistance = diffDays == null ? Number.POSITIVE_INFINITY : Math.abs(diffDays)
      const title = String(event?.title || '').trim() || '未命名市場事件'
      const detail = String(event?.detail || event?.summary || '').trim()

      return {
        id: event?.id || `market-${index}`,
        title,
        detail,
        copy: detail,
        date,
        time,
        dateLabel: formatMarketItemDateTime(date, time),
        link,
        sourceLabel: resolveTodayInMarketsSourceLabel(source),
        windowLabel: resolveTodayInMarketsWindowLabel(date, today),
        updatedAt: String(event?.sourceUpdatedAt || event?.updatedAt || '').trim(),
        categoryKey: category.key,
        categoryLabel: category.label,
        categoryMeta: category,
        categoryOrder: category.order,
        dateDistance,
        changeNotice: formatMeetingChangeNoticeParts(event?.meetingChangeNotice),
      }
    })
    .filter(Boolean)

  items.sort((left, right) => {
    if (left.categoryOrder !== right.categoryOrder) {
      return left.categoryOrder - right.categoryOrder
    }
    if (left.dateDistance !== right.dateDistance) {
      return left.dateDistance - right.dateDistance
    }
    return String(left.date || '9999-99-99').localeCompare(String(right.date || '9999-99-99'))
  })

  return selectTodayInMarketsItems(items, TODAY_IN_MARKETS_MAX_ITEMS)
}

function formatSnapshotTimestamp(value) {
  // SWEEP-45: route through the canonical Taipei formatter so a midnight snapshot renders "00:07",
  // not the CI/VM h24 "24:07". The raw Intl call here rendered "24:07" on the VM.
  return formatTaipeiMonthDayClock(value, { padDate: false })
}

function TodayInMarketsCard({ newsEvents = [] }) {
  const isMobile = useIsMobile()
  const items = buildTodayInMarketsItems(newsEvents)
  const freshness = resolveTodayInMarketsFreshness(items)
  const updatedAtLabel = formatSnapshotTimestamp(freshness.updatedAt)

  return h(
    Card,
    {
      'data-testid': 'today-in-markets-card',
      style: {
        marginBottom: 8,
        borderLeft: `3px solid ${alpha(C.fillTeal, '42')}`,
        background: alpha(C.surface, 'f6'),
      },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
        },
      },
      h(
        'div',
        {
          style: {
            display: 'grid',
            gap: 4,
          },
        },
        h('div', { style: { ...lbl, marginBottom: 0, color: C.textSec } }, '今日市場'),
        h(
          'div',
          {
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 12,
              color: C.textSec,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              lineHeight: 1.7,
            },
          },
          '今天先看總經、央行與行事曆節點，挑最接近台股節奏的幾條整理給你。'
        )
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            justifyContent: 'flex-end',
          },
        },
        freshness.staleStatus &&
          h(StaleBadge, {
            status: freshness.staleStatus,
            label: freshness.label,
            title: 'today in markets freshness',
            'data-testid': 'today-in-markets-stale-badge',
          }),
        updatedAtLabel &&
          h(
            'span',
            {
              'data-testid': 'today-in-markets-updated-at',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              style: { fontSize: 11, color: C.textMute },
            },
            `更新 ${updatedAtLabel}`
          ),
        h(
          'span',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          { style: { fontSize: 11, color: C.textMute } },
          items.length > 0 ? `${items.length} 則` : 'v1'
        )
      )
    ),
    items.length === 0
      ? h(
          'div',
          {
            'data-testid': 'today-in-markets-empty',
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 11,
              color: C.textMute,
              marginTop: 8,
            },
          },
          '市場資訊暫無更新'
        )
      : h(
          'div',
          {
            'data-testid': 'today-in-markets-list',
            'data-layout': isMobile ? 'mobile-single-column' : 'desktop-stack',
            style: {
              display: 'grid',
              gap: 10,
              marginTop: 12,
            },
          },
          items.map((item) =>
            h(
              'div',
              {
                key: item.id,
                'data-testid': 'today-in-markets-item',
                style: {
                  display: 'grid',
                  gap: 10,
                  padding: '12px 14px',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  borderRadius: C.radii.md,
                  border: `1px solid ${item.categoryMeta.border}`,
                  background: item.categoryMeta.background,
                },
              },
              h(
                'div',
                {
                  style: {
                    display: 'grid',
                    gridTemplateColumns: isMobile ? '1fr' : 'minmax(0, 1fr) auto',
                    gap: 10,
                    alignItems: 'start',
                  },
                },
                h(
                  'div',
                  {
                    style: {
                      display: 'grid',
                      gap: 8,
                    },
                  },
                  h(
                    'div',
                    {
                      style: {
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        flexWrap: 'wrap',
                      },
                    },
                    h(
                      'span',
                      {
                        style: {
                          display: 'inline-flex',
                          alignItems: 'center',
                          padding: '4px 8px',
                          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                          borderRadius: 8,
                          border: `1px solid ${item.categoryMeta.border}`,
                          background: item.categoryMeta.background,
                          color: item.categoryMeta.color,
                          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                          fontSize: 11,
                          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                          fontWeight: 700,
                          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                          lineHeight: 1.2,
                          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                          letterSpacing: '0.04em',
                        },
                      },
                      item.categoryLabel
                    ),
                    item.windowLabel
                      ? h(
                          'span',
                          {
                            style: {
                              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                              fontSize: 11,
                              color: C.textMute,
                            },
                          },
                          item.windowLabel
                        )
                      : null,
                    h(
                      'span',
                      {
                        style: {
                          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                          fontSize: 11,
                          color: C.textMute,
                        },
                      },
                      item.sourceLabel
                    )
                  ),
                  h(
                    item.link ? 'a' : 'div',
                    {
                      ...(item.link
                        ? {
                            href: item.link,
                            target: '_blank',
                            rel: 'noreferrer',
                          }
                        : {}),
                      style: {
                        color: C.text,
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        fontSize: 14,
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        fontWeight: 700,
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        lineHeight: 1.6,
                        textDecoration: 'none',
                      },
                    },
                    item.title
                  ),
                  item.copy &&
                    h(
                      'div',
                      {
                        style: {
                          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                          fontSize: 12,
                          color: C.textSec,
                          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                          lineHeight: 1.8,
                        },
                      },
                      item.copy
                    ),
                  item.changeNotice &&
                    h(
                      'div',
                      {
                        className: 'event-card-change-notice',
                        'data-testid': 'today-in-markets-change-notice',
                        role: 'note',
                      },
                      item.changeNotice.prefix,
                      item.changeNotice.href
                        ? h(
                            'a',
                            {
                              href: item.changeNotice.href,
                              target: '_blank',
                              rel: 'noopener noreferrer',
                              className: 'event-card-change-notice-link',
                              onClick: (ev) => ev.stopPropagation(),
                            },
                            item.changeNotice.titleText
                          )
                        : item.changeNotice.titleText,
                      item.changeNotice.suffix
                    )
                ),
                item.dateLabel || item.windowLabel
                  ? h(
                      'span',
                      {
                        style: {
                          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                          fontSize: 11,
                          color: C.textMute,
                          flexShrink: 0,
                          justifySelf: isMobile ? 'start' : 'end',
                          whiteSpace: 'nowrap',
                        },
                      },
                      item.dateLabel || item.windowLabel
                    )
                  : null
              )
            )
          )
        )
  )
}

/**
 * Main Dashboard Panel — first-glance overview for retail investors
 */
export function DashboardPanel({
  portfolioReadings = null,
  dashboardMetricRead = null,
  holdings = [],
  watchlist = [],
  tradeLog = [],
  holdingDossiers = [],
  dataRefreshRows = [],
  morningNote = null,
  dailySnapshotStatus: _dailySnapshotStatus = null,
  dailyReport = null,
  holdingsDailyReport = null,
  holdingsDailyReportFreshness = null,
  analysisHistory = [],
  holdingsPriceIndexState = null,
  exRightsState = null,
  resolvedTradingDay = null,
  asOfIsFallback = false,
  asOfUpdateAvailability = 'available',
  stopLossQuotesStale = false,
  holdingsResolvedTradingDay = null,
  holdingsDailyReportIsFallback = false,
  todayTotalPnl = 0,
  todayPnlHasPriceData = true,
  // #46: canonical day-over-day pct from usePortfolioDerivedData (prior-close denominator).
  todayRetPct = null,
  todayPnlIsStale = false,
  totalVal = 0,
  totalCost = 0,
  weeklyHitRateDetails = null,
  attentionCount = 0,
  attentionBreakdown = null,
  winners = [],
  losers = [],
  latestInsight = null,
  newsEvents = [],
  portfolioName = '',
  portfolioId = '',
  viewMode = 'retail',
  stockMeta: _stockMeta = null,
  reportRefreshMeta = {},
  marketPriceSync = null,
  onRefreshReminder = null,
  onNavigate = null,
  onMorningNoteHandoff = null,
}) {
  const dashboardHeadline = useMemo(
    () => buildDashboardHeadline(holdingDossiers, { viewMode }),
    [holdingDossiers, viewMode]
  )
  const upstreamHealth = useUpstreamHealth({
    panel: 'dashboard',
    activePortfolioId: portfolioId,
    holdingDossiers,
    dataRefreshRows,
    marketPriceSync,
    reportRefreshMeta,
  })
  const dashboardHeadlineGate = upstreamHealth.accuracyGate
  const holdingsReading = portfolioReadings?.fields?.holdings
  const holdingsSelection = holdingsReading?.selected
  const metricHoldings = useMemo(
    () => metricHoldingsFromSelection(holdingsSelection, holdings),
    [holdingsSelection, holdings]
  )
  const selectionInvalidQtyRows = useMemo(() => {
    const source = Array.isArray(holdingsSelection?.value)
      ? holdingsSelection.value
      : Array.isArray(holdings)
        ? holdings
        : []
    return source.filter(isInvalidQtyLike)
  }, [holdingsSelection, holdings])
  const visibleDailyReport = useMemo(() => {
    const selectedReport = resolveRuntimeDailyReport({
      dailyReport,
      history: Array.isArray(analysisHistory) ? analysisHistory.slice(0, 30) : [],
    })
    return selectedReport
      ? sanitizeDailyReportForHoldings(selectedReport, holdings, { allowUnknownWhenEmpty: true })
      : null
  }, [analysisHistory, dailyReport, holdings])
  const marketResolvedTradingDay = toMarketDateString(resolvedTradingDay)
  const normalizedHoldingsResolvedTradingDay = toMarketDateString(holdingsResolvedTradingDay)
  const holdingsReportMatchesMarketDay = Boolean(
    marketResolvedTradingDay &&
    normalizedHoldingsResolvedTradingDay &&
    (normalizedHoldingsResolvedTradingDay === marketResolvedTradingDay ||
      (normalizedHoldingsResolvedTradingDay < marketResolvedTradingDay &&
        holdingsDailyReportFreshness?.data === holdingsDailyReport &&
        holdingsDailyReportFreshness?.isFallback === true))
  )
  const holdingsTodaySummary = useMemo(
    () =>
      holdingsReportMatchesMarketDay
        ? summarizeHoldingsGlance(metricHoldings, holdingsDailyReport, 'today')
        : null,
    [metricHoldings, holdingsDailyReport, holdingsReportMatchesMarketDay]
  )
  const metricSelection = confirmedMetricField(portfolioReadings, portfolioId, 'holdings')
  const metricReadMatches =
    dashboardMetricRead?.portfolioId === portfolioId &&
    dashboardMetricRead?.requestId === metricSelection?.requestId &&
    dashboardMetricRead?.dataVersion === metricSelection?.dataVersion &&
    dashboardMetricRead?.status === 'confirmed'
  const quoteMetricDay = toMarketDateString(dashboardMetricRead?.resolvedTradingDay)
  const quoteMetricUsable = Boolean(
    metricReadMatches &&
    quoteMetricDay &&
    toNullableNumber(dashboardMetricRead?.daily?.todayTotalPnl) != null
  )
  // Partial coverage is shown with its count. It is never a reason to blank the number.
  const useHoldingsTodaySummary = Boolean(
    holdingsTodaySummary?.hasAnyPnl &&
    !(quoteMetricUsable && quotesAnswerToday(quoteMetricDay, normalizedHoldingsResolvedTradingDay))
  )
  const heroTodayTotalPnl = useHoldingsTodaySummary
    ? holdingsTodaySummary.netPnl
    : dashboardMetricRead
      ? quoteMetricUsable
        ? dashboardMetricRead.daily.todayTotalPnl
        : null
      : todayTotalPnl
  // The return needs the prior-close value of the same holdings, which only the quotes carry.
  const heroTodayRetPct = useHoldingsTodaySummary
    ? null
    : quoteMetricUsable
      ? dashboardMetricRead.daily.todayRetPct
      : todayRetPct
  const heroTodayPnlHasPriceData =
    useHoldingsTodaySummary || (dashboardMetricRead ? quoteMetricUsable : todayPnlHasPriceData)
  const heroTodayPnlIsStale = useHoldingsTodaySummary
    ? false
    : dashboardMetricRead
      ? !quoteMetricUsable
      : todayPnlIsStale
  const bookValuation = useMemo(
    () =>
      (metricReadMatches && dashboardMetricRead?.valuation) ||
      summarizeDayValuation([...metricHoldings, ...selectionInvalidQtyRows]),
    [metricReadMatches, dashboardMetricRead, metricHoldings, selectionInvalidQtyRows]
  )
  const heroHoldingsDailyReport = useHoldingsTodaySummary ? holdingsDailyReport : null
  const heroResolvedTradingDay = useHoldingsTodaySummary
    ? holdingsResolvedTradingDay
    : quoteMetricDay || resolvedTradingDay
  const heroAsOfIsFallback = useHoldingsTodaySummary
    ? Boolean(holdingsDailyReportIsFallback || asOfIsFallback)
    : Boolean(asOfIsFallback)
  const heroDailyCoverage = useHoldingsTodaySummary
    ? holdingsTodaySummary
    : metricReadMatches
      ? dashboardMetricRead.daily
      : holdingsTodaySummary
  const resolvedLatestInsight =
    visibleDailyReport?.aiInsight || visibleDailyReport?.insight || latestInsight
  // The day a report or note is about decides whether it may lead. Text without a day counts as old.
  // Take the latest day any source knows: a report must not be called current because the
  // market index failed to load and the report itself is the only date left.
  const lastTradingDay =
    [
      marketResolvedTradingDay,
      normalizedHoldingsResolvedTradingDay,
      quoteMetricDay,
      toMarketDateString(bookValuation.day),
    ]
      .filter(Boolean)
      .sort()
      .at(-1) || null
  const insightDay = toMarketDateString(
    visibleDailyReport?.marketDate || visibleDailyReport?.displayDate || visibleDailyReport?.date
  )
  const insightIsOld = !insightDay || isOlderThanTradingDay(insightDay, lastTradingDay)
  const morningNoteDay = toMarketDateString(
    morningNote?.resolvedTradingDay || morningNote?.marketDate || morningNote?.date
  )
  const morningNoteDisplayDay =
    (isFixedMarketNote(morningNote) && toMarketDateString(morningNote?.dataDate)) || morningNoteDay
  const morningNoteIsOld = morningNoteDay
    ? isOlderThanTradingDay(morningNoteDay, lastTradingDay)
    : hasMorningNoteText(morningNote)
  // The subscribed reading can settle before the legacy snapshot is applied.
  // Match the book (quotes may refresh independently) before using its status.
  const holdingsMatchSelection = useMemo(() => {
    const selectedRows = normalizeHoldings(holdingsSelection?.value)
    const displayedRows = normalizeHoldings(holdings)
    return (
      selectedRows.length === displayedRows.length &&
      selectedRows.every(
        (row, index) =>
          row.code === displayedRows[index].code &&
          row.qty === displayedRows[index].qty &&
          row.cost === displayedRows[index].cost
      )
    )
  }, [holdings, holdingsSelection?.value])
  const holdingsHaveConfirmedValues = Boolean(
    holdingsMatchSelection &&
    portfolioId &&
    portfolioReadings?.activePortfolioId === portfolioId &&
    holdingsReading?.portfolioId === portfolioId &&
    holdingsSelection?.portfolioId === portfolioId &&
    holdingsSelection?.status === 'confirmed' &&
    Array.isArray(holdingsSelection.value) &&
    !holdings.some((holding) => holding?.__seedFallback === true)
  )
  const holdingsReadConfirmed = Boolean(
    holdingsHaveConfirmedValues &&
    Number.isInteger(holdingsSelection.requestId) &&
    Number.isInteger(holdingsSelection.dataVersion) &&
    (holdingsReading?.latestAttempt?.status === 'confirmed' ||
      (holdingsReading?.latestAttempt?.status === 'failed' &&
        PORTFOLIO_CLOUD_FAILURE_REASONS.includes(holdingsReading.latestAttempt.reason))) &&
    holdingsReading.latestAttempt.selectedRequestId === holdingsSelection.requestId &&
    holdingsReading.latestAttempt.selectedDataVersion === holdingsSelection.dataVersion
  )
  const dailyReadConfirmed =
    holdingsReadConfirmed &&
    (useHoldingsTodaySummary ||
      quoteMetricUsable ||
      (!dashboardMetricRead ? true : holdingsDailyReportFreshness?.status === 'confirmed'))
  // [] and zero aggregates also occur after failed reads. Only the active,
  // completed holdings selection certifies empty; daily PnL stays null.
  const showHoldingsEmptyState =
    holdingsReadConfirmed && holdingsSelection.value.length === 0 && holdings.length === 0
  const handleRetryAll = () => {
    if (typeof window !== 'undefined') {
      window.location.reload()
      return
    }
    onRefreshReminder?.()
  }

  if (showHoldingsEmptyState) {
    return h(
      'div',
      null,
      h(EmptyState, {
        resource: 'holdings',
        onAction:
          typeof onNavigate === 'function'
            ? () => {
                onNavigate('trade')
              }
            : null,
      }),
      h(DashboardHeroMetrics, {
        holdings,
        holdingsReadConfirmed,
        tradeLog: confirmedMetricField(portfolioReadings, portfolioId, 'tradeLog')?.value ?? null,
        weeklyHitRateDetails,
        attentionCount,
        attentionBreakdown,
        todayTotalPnl: null,
        todayPnlHasUsableNumber: false,
        todayPnlReadConfirmed: dailyReadConfirmed,
        onNavigate,
      }),
      h(PrincipleCards),
      h(TodayInMarketsCard, { newsEvents })
    )
  }

  return h(
    'div',
    { className: 'editorial-dashboard-page' },
    // B-014 (Wave 4c R2 hostile-UX E1 fix · full-sweep 2026-05-25):
    // TodayPriorityList answers "今天該關注什麼" and lives ABOVE
    // the hero so it is actually visible in the first viewport.
    // Wave 4c R1 mounted it AFTER the hero, but live measurement
    // showed the hero is ~1338px tall on 1280x800 — the priority
    // surface started at y=1411, below the fold. PUNCH-LIST line 67
    // had originally specified "3-item ranked card above hero";
    // the Wave 4b spec mis-stated the position as "between hero and
    // morning note." The spec doc was updated alongside this move.
    // Ranking lives in src/lib/todayPriorityRanking.js (Wave 4b
    // design); this mount is the consumer. Insider-compressed
    // branch is handled inside the component (returns aggregate
    // counts only, no per-code leak).
    holdingsReadConfirmed &&
      h(TodayPriorityList, {
        holdings,
        holdingDossiers,
        newsEvents,
        totalVal,
        viewMode,
        allQuotesStale: stopLossQuotesStale,
        onNavigate,
      }),
    h(TodayPnlHero, {
      holdingsReadConfirmed,
      holdingsHaveConfirmedValues,
      todayPnlReadConfirmed: dailyReadConfirmed,
      holdings: metricHoldings,
      holdingDossiers,
      headline: [dashboardHeadline.headline, dashboardHeadline.targetComposition]
        .filter(Boolean)
        .join(' · '),
      headlineGate: dashboardHeadlineGate,
      collapseUpstreamBanners: upstreamHealth.shouldCollapseBanners,
      finmindFailureRows: buildFinmindFailureRows(holdingDossiers),
      finmindMaintenanceRows: buildFinmindMaintenanceRows(holdingDossiers),
      dataRefreshRows,
      onRefreshReminder,
      totalVal,
      totalCost,
      tradeLog: confirmedMetricField(portfolioReadings, portfolioId, 'tradeLog')?.value ?? null,
      weeklyHitRateDetails,
      attentionCount,
      attentionBreakdown,
      todayTotalPnl: heroTodayTotalPnl,
      todayPnlHasPriceData: heroTodayPnlHasPriceData,
      todayRetPct: heroTodayRetPct,
      todayPnlCoverage: heroDailyCoverage,
      valuation: bookValuation,
      todayPnlIsStale: heroTodayPnlIsStale,
      marketPriceSync,
      portfolioName: displayPortfolioName({ displayName: portfolioName, id: portfolioId }),
      dailyReport,
      holdingsDailyReport: heroHoldingsDailyReport,
      analysisHistory,
      newsEvents,
      holdingsPriceIndexState,
      exRightsState,
      resolvedTradingDay: heroResolvedTradingDay,
      lastTradingDay,
      asOfIsFallback: heroAsOfIsFallback,
      asOfUpdateAvailability,
      stopLossQuotesStale,
      onNavigate,
      // B-019 R3 (Codex R2 P1 follow-up): plumb viewMode so the
      // hero can suppress per-stock pullquote + risk line in
      // insider-compressed mode.
      viewMode,
    }),
    // Charter P5 #1 (SA §5 + §6.2 · 2026-05-25): Morning Note is the
    // Dashboard upstream entry point. Mounted after TodayPnlHero (v3
    // hero-first contract preserved) and before DashboardRecapSection.
    // onHandoff routes to events/holdings/daily via composer.
    // R2-R3 (Codex eng #1 + hostile-UX #1 + UX #1 carry-over):
    // `.editorial-shell` defines `width:100%; padding-inline:32px` with
    // default `box-sizing: content-box`, so width 100% + padding pushes
    // the wrapper past the viewport on mobile (probe 390px → shell width
    // 438px, card overflows to right=414). Force `border-box` + cap at
    // 100% so padding stays inside the viewport.
    // B-019 R5 (Codex R4 P1 #2): MorningNoteSection renders
    // `todayEvents.title` (e.g. `台積電法說`), `watchlistAlerts`
    // as `${name}(${code})`, and `announcements` as `${code} ${name}`.
    // Internal `showPerStockDiff` only sanitizes the holdingStatus
    // section; the other 3 sections still leak. Suppress the entire
    // mount on the dashboard in insider mode (parity with the recap
    // + AI quick summary suppressions).
    holdingsReadConfirmed &&
      isViewModeEnabled('showHoldingsRows', viewMode) &&
      !morningNoteIsOld &&
      h(
        'div',
        {
          className: 'editorial-shell',
          'data-testid': 'dashboard-morning-note-shell',
          style: { boxSizing: 'border-box', maxWidth: '100%' },
        },
        h(MorningNoteSection, {
          morningNote,
          viewMode,
          dailyReport,
          holdings,
          watchlist,
          tradeLog,
          onHandoff: onMorningNoteHandoff,
        })
      ),
    // B-019 R3 (Codex R2 P1 follow-up): DashboardRecapSection lists
    // per-stock rows (`item.code` + `item.name`) directly from
    // winners/losers/holdings. In insider-compressed mode the
    // entire section is suppressed — its content cannot be made
    // aggregate-only without rewriting the entire recap data model.
    holdingsReadConfirmed && isViewModeEnabled('showHoldingsRows', viewMode)
      ? h(DashboardRecapSection, {
          holdings,
          winners,
          losers,
          resolvedTradingDay: bookValuation.day || resolvedTradingDay,
          onNavigate,
        })
      : null,
    h(
      'section',
      {
        className: 'editorial-shell',
        style: {
          display: 'grid',
          gap: 16,
          paddingBottom: 88,
        },
      },
      h(UpstreamHealthBanner, {
        banner: upstreamHealth.banner,
        onRetryAll: handleRetryAll,
      }),
      // B-019 R4 (Codex R3 finding): `AiQuickSummary` renders free-
      // form `aiInsight` / `latestInsight` text that the existing
      // sanitizer intentionally preserves when names/codes are
      // in-portfolio. In insider mode that channel still leaks the
      // very identities we hide on the row + drawer surfaces.
      // Suppress the AI quick-summary mount entirely; insider users
      // still see the AccuracyGate state and the aggregate hero —
      // the per-stock commentary is the leak vector.
      holdingsReadConfirmed && isViewModeEnabled('showHoldingsRows', viewMode)
        ? h(AiQuickSummary, {
            latestInsight: resolvedLatestInsight,
            insightDay,
            isOld: insightIsOld,
          })
        : null,
      holdingsReadConfirmed &&
        isViewModeEnabled('showHoldingsRows', viewMode) &&
        morningNoteIsOld &&
        hasMorningNoteText(morningNote) &&
        h(
          OldGeneratedText,
          { testId: 'dashboard-morning-note-old', label: '晨報', day: morningNoteDisplayDay },
          h(MorningNoteSection, { morningNote, viewMode, holdings, watchlist, tradeLog })
        )
    )
  )
}
