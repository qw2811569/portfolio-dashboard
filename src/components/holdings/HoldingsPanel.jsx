// @ts-check
import HoldingCompletionDetails from './HoldingCompletionDetails.jsx'
import { FinmindFailureRows, FinmindMaintenanceRows } from '../common/FinmindFailureRows.jsx'
import { buildFinmindFailureRows, buildFinmindMaintenanceRows } from '../../lib/finmindHistory.js'
import {
  confirmedMetricField,
  holdingTypeBreakdown,
  metricBookMatches,
} from '../../lib/dashboardMetricMeaning.js'
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { readCanonicalCaptureModeFromWindow } from '../../hooks/useAppShellUiState.js'
import { useIsMobile } from '../../hooks/useIsMobile.js'
import { useUpstreamHealth } from '../../hooks/useUpstreamHealth.js'
import { AccuracyGateBlock, DataError, QuoteCoverageLine, UpstreamHealthBanner } from '../common'
import { AsOfLabel, formatAsOfMonthDay } from '../common/AsOfLabel.jsx'
import { formatTaipeiMonthDayClock } from '../../lib/datetime.js'
import { HoldingsIntegrityWarning } from './HoldingsIntegrityWarning.jsx'
import { hasDayQuote, quoteDayWord, summarizeDayValuation } from '../../lib/dayValuation.js'
import { toNullableNumber } from '../../lib/numericUtils.js'
import { getDailyReportEmptyReasonCopy } from '../../lib/dailyReportEmptyReasonCopy.js'
import { isViewModeEnabled } from '../../lib/viewModeContract.js'
import { isSeedFallbackHoldings } from '../../lib/portfolioUtils.js'
import { HoldingsSummary } from './HoldingsSummary.jsx'
import { Top5Holdings, WinLossSummary } from './HoldingsTopWinLoss.jsx'
import { HoldingsFilterChipBar } from './HoldingsFilterChipBar.jsx'
import { PortfolioHealthCheck } from './PortfolioHealthCheck.jsx'
import { countWinsLosses, formatSignedMoney } from '../../lib/holdingsGlanceMetrics.js'
import { STOP_LOSS_RULE_LABEL, summarizeStopLossCoverage } from '../../lib/stopLossState.js'

const trackedSyncTone = {
  fresh: {
    color: C.textSec,
    border: alpha(C.positive, '30'),
    background: alpha(C.positive, '10'),
  },
  stale: {
    color: C.textSec,
    border: alpha(C.amber, '30'),
    background: alpha(C.amber, '12'),
  },
  missing: {
    color: C.textMute,
    border: alpha(C.textMute, '24'),
    background: alpha(C.textMute, '10'),
  },
  failed: {
    color: C.down,
    border: alpha(C.down, '30'),
    background: alpha(C.down, '10'),
  },
}

// HoldingsIntegrityWarning moved to ./HoldingsIntegrityWarning.jsx (Phase 0.4 R1)
// HoldingsSummary moved to ./HoldingsSummary.jsx (Phase 0.4 R2)
// Top5Holdings + WinLossSummary moved to ./HoldingsTopWinLoss.jsx (Phase 0.4 R3)
// HoldingsFilterChipBar moved to ./HoldingsFilterChipBar.jsx (Phase 0.4 R4)
// PortfolioHealthCheck moved to ./PortfolioHealthCheck.jsx (Phase 0.4 R5)
export {
  HoldingsIntegrityWarning,
  HoldingsSummary,
  Top5Holdings,
  WinLossSummary,
  PortfolioHealthCheck,
}

function buildPriceSyncFailureNotice(marketPriceSync = null, fallbackDate = null) {
  if (marketPriceSync?.status !== 'failed') return null
  const attemptedStamp = formatTaipeiMonthDayClock(marketPriceSync?.syncedAt)
  const fallbackDay = formatAsOfMonthDay(marketPriceSync?.marketDate || fallbackDate)
  const head = attemptedStamp ? `${attemptedStamp} 收盤價同步失敗` : '收盤價同步失敗'
  const label = fallbackDay ? `${head}，現在是 ${fallbackDay} 的價` : head
  return { label, title: label }
}

function TrackedStocksSyncBadge({ badge = null }) {
  if (!badge) return null

  const tone = trackedSyncTone[badge?.status] || trackedSyncTone.missing

  return h(
    'div',
    {
      style: {
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        flexWrap: 'wrap',
      },
    },
    badge &&
      h(
        'span',
        {
          'data-testid': 'tracked-stocks-sync-badge',
          title: badge.title,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 999,
            padding: '5px 10px',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 12,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1.2,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 800,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            letterSpacing: '0.18em',
            border: `1px solid ${tone.border}`,
            background: tone.background,
            color: tone.color,
          },
        },
        badge.label
      )
  )
}

function getHoldingTargetError(holdingDossiers = []) {
  return (Array.isArray(holdingDossiers) ? holdingDossiers : []).find(
    (dossier) => dossier?.targetFetchError?.status
  )?.targetFetchError
}

const glanceViewOptions = [
  { value: 'spectrum', label: '光譜' },
  { value: 'agate', label: '報紙' },
  { value: 'list', label: '清單' },
]

const metricModeOptions = [
  { value: 'today', label: '本日' },
  { value: 'cumulative', label: '累積' },
]

function isTodayMode(metricMode) {
  return metricMode === 'today' || metricMode === 'daily'
}

function normalizeGlanceViewMode(viewMode) {
  return viewMode === 'broadsheet' ? 'agate' : viewMode
}

function hasHoldingCostBasis(holdings = []) {
  return (Array.isArray(holdings) ? holdings : []).some((holding) => {
    const cost = Number(holding?.cost)
    const qty = Number(holding?.qty)
    return Number.isFinite(cost) && cost > 0 && Number.isFinite(qty) && qty > 0
  })
}

function SegmentedControl({
  label = '',
  testId = '',
  options = [],
  value = '',
  onChange = () => {},
}) {
  return h(
    'div',
    {
      className: 'holdings-glance-segment',
      role: 'tablist',
      'aria-label': label,
      'data-testid': testId,
    },
    options.map((option) => {
      const active = value === option.value
      return h(
        'button',
        {
          key: option.value,
          type: 'button',
          role: 'tab',
          'aria-selected': active ? 'true' : 'false',
          'aria-pressed': active ? 'true' : 'false',
          className: active
            ? 'holdings-glance-segment-button is-active'
            : 'holdings-glance-segment-button',
          'data-testid': `${testId}-${option.value}`,
          onClick: () => onChange(option.value),
        },
        option.label
      )
    })
  )
}

/**
 * Main Holdings Panel Component
 */
export function HoldingsPanel({
  activePortfolioId = '',
  portfolioReadings = null,
  portfolioName = '',
  holdings = [],
  holdingDossiers = [],
  dailyReport = null,
  totalVal: _totalVal = 0,
  totalCost: _totalCost = 0,
  todayTotalPnl: _todayTotalPnl = 0,
  todayPnlHasPriceData: _todayPnlHasPriceData = true,
  todayPnlIsStale: _todayPnlIsStale = false,
  winners: _winners = [],
  losers: _losers = [],
  top5: _top5 = [],
  holdingsIntegrityIssues = [],
  showReversal: _showReversal = false,
  setShowReversal: _setShowReversal = () => {},
  reversalConditions: _reversalConditions = {},
  latestInsight: _latestInsight = null,
  operatingContext: _operatingContext = null,
  reportRefreshMeta = {},
  marketPriceSync = null,
  refreshing = false,
  refreshPrices = null,
  holdingsFilterBar = null,
  glanceViewMode = 'spectrum',
  onGlanceViewModeChange = () => {},
  metricMode = 'cumulative',
  onMetricModeChange = () => {},
  glanceSummary = null,
  resolvedTradingDay = null,
  dailyReportIsFallback = false,
  quoteDayIsFallback = false,
  stopLossQuotesStale = false,
  dailyReportEmptyReason = null,
  dailyReportFreshness = null,
  // B-019 R2 (Codex R1 P1 #3): viewMode propagates into the panel so
  // the integrity warning can suppress per-stock code/name leakage
  // when insider-compressed mode is active.
  viewMode = 'retail',
  completionData = null,
  completionFocusIntent = null,
  onOpenCompletionDetail = null,
  exRightsView = null,
  children,
}) {
  const selected = confirmedMetricField(portfolioReadings, activePortfolioId, 'holdings')
  const typeBreakdown =
    selected && metricBookMatches(selected, holdings) ? holdingTypeBreakdown(selected.value) : ''
  const targetFetchError = getHoldingTargetError(holdingDossiers)
  const isCanonicalCaptureMode = readCanonicalCaptureModeFromWindow()
  const isMobile = useIsMobile()
  const isMobileCanonicalCapture = isMobile && isCanonicalCaptureMode
  const upstreamHealth = useUpstreamHealth({
    panel: 'holdings',
    activePortfolioId,
    holdingDossiers,
    marketPriceSync,
    reportRefreshMeta,
  })
  const holdingsAccuracyGate = upstreamHealth.accuracyGate
  const trackedSyncBadge = upstreamHealth.badge
  const canRefreshPrices = typeof refreshPrices === 'function'
  const normalizedGlanceViewMode = normalizeGlanceViewMode(glanceViewMode)
  const summary = glanceSummary || {
    headline: `0 順風 · 0 逆風 · 0 當沖`,
    netPnl: null,
    totalCount: holdings.length,
  }
  const rawNetPnl = toNullableNumber(summary.netPnl)
  const hasNetPnl = rawNetPnl != null
  const netPnl = hasNetPnl ? rawNetPnl : 0
  const reportResolvedTradingDay =
    String(
      resolvedTradingDay ||
        dailyReportFreshness?.resolvedTradingDay ||
        dailyReport?.date ||
        dailyReport?.marketDate ||
        dailyReport?.displayDate ||
        ''
    ).trim() || null
  const reportIsFallback = Boolean(dailyReportIsFallback || dailyReportFreshness?.isFallback)
  // G3 (F3/F8): honest staleness degree — only present when the freshness object carries it;
  // the legacy dailyReportIsFallback boolean has no lag → null → the canonical 前一交易日 suffix.
  const reportTradingDayLag = dailyReportFreshness?.tradingDayLag ?? null
  const reportPresentation = getDailyReportEmptyReasonCopy({
    dailyReportEmptyReason,
    dailyReportFreshness,
    staleReportMonthDay: formatAsOfMonthDay(dailyReportFreshness?.staleReportTradingDay),
    isToday: isTodayMode(metricMode),
    hasReport: Boolean(dailyReport),
    hasCostBasis: hasHoldingCostBasis(holdings),
  })
  const headerResolvedTradingDay = reportPresentation?.asOf
    ? reportPresentation.asOf.resolvedTradingDay
    : reportResolvedTradingDay
  // A number from an earlier session is named by its date. Without a number 本日 is only the mode.
  const metricLabel = !isTodayMode(metricMode)
    ? '累積'
    : hasNetPnl && !reportPresentation
      ? quoteDayWord(headerResolvedTradingDay, '本日')
      : '本日'
  const rightMetricLabel = isTodayMode(metricMode) ? `${metricLabel}損益` : '未實現累積'
  const headerIsFallback = reportPresentation?.asOf?.isFallback ?? reportIsFallback
  const headerTradingDayLag = reportPresentation?.asOf
    ? reportPresentation.asOf.tradingDayLag
    : reportTradingDayLag
  const winsLosses =
    Number.isFinite(summary.wins) && Number.isFinite(summary.losses)
      ? { wins: summary.wins, losses: summary.losses }
      : countWinsLosses(holdings, metricMode, dailyReport)
  // G2: base the header sentence on the SAME stop-loss contract the cards use, and count
  // only holdings with today's quote while naming stale/missing-price rows explicitly.
  const stopLossSummary = summarizeStopLossCoverage(holdings, {
    allQuotesStale: Boolean(stopLossQuotesStale),
  })
  const dangerHoldings = stopLossSummary.triggered
  const showHoldingNames = isViewModeEnabled('showHoldingsRows', viewMode)
  const dangerNames = showHoldingNames
    ? dangerHoldings.map((h) => String(h?.name || '').trim()).filter(Boolean)
    : []
  const dangerCount = dangerHoldings.length
  const unjudgedParts = [
    stopLossSummary.stalePriceCount > 0
      ? stopLossSummary.evaluatedCount > 0
        ? `另有 ${stopLossSummary.stalePriceCount} 檔用舊價，沒判`
        : `${stopLossSummary.stalePriceCount} 檔用舊價，沒判`
      : '',
    stopLossSummary.missingPriceCount > 0
      ? `${stopLossSummary.missingPriceCount} 檔沒有價格，沒判`
      : '',
  ].filter(Boolean)
  const stopLossPhrase =
    stopLossSummary.evaluatedCount === 0
      ? unjudgedParts.length > 0
        ? unjudgedParts.join('，')
        : `還沒有${STOP_LOSS_RULE_LABEL}`
      : dangerCount === 0
        ? unjudgedParts.length > 0
          ? `有報價的 ${stopLossSummary.evaluatedCount} 檔沒有${STOP_LOSS_RULE_LABEL}，${unjudgedParts.join('，')}`
          : `還沒有${STOP_LOSS_RULE_LABEL}`
        : dangerCount === 1
          ? [
              showHoldingNames
                ? `只有 ${dangerNames[0] || '1 檔'} ${STOP_LOSS_RULE_LABEL}`
                : `1 檔${STOP_LOSS_RULE_LABEL}`,
              ...unjudgedParts,
            ].join('，')
          : [
              showHoldingNames
                ? `${dangerCount} 檔${STOP_LOSS_RULE_LABEL}（${dangerNames.slice(0, 2).join('、')}${dangerCount > 2 ? ' 等' : ''}）`
                : `${dangerCount} 檔${STOP_LOSS_RULE_LABEL}`,
              ...unjudgedParts,
            ].join('，')
  const kickerTail = String(
    portfolioName || reportRefreshMeta?.date || activePortfolioId || ''
  ).trim()
  const netPnlTone =
    Boolean(reportPresentation) || !hasNetPnl
      ? 'flat-c'
      : netPnl > 0
        ? 'pos'
        : netPnl < 0
          ? 'neg'
          : 'flat-c'
  const quoteCoverage = summary.quoteCoverage || null
  const priceSyncFailureNotice = buildPriceSyncFailureNotice(
    marketPriceSync,
    quoteCoverage?.day || headerResolvedTradingDay
  )
  const isIntradayHoldings = summarizeDayValuation(holdings).isIntraday
  const leftOutNames = isViewModeEnabled('showHoldingsRows', viewMode)
    ? holdings
        .filter((row) => !hasDayQuote(row))
        .map((row) => String(row?.name || row?.code || '').trim())
        .filter(Boolean)
    : []
  const missingCostCount = toNullableNumber(summary.missingCostCount) ?? 0
  const missingCostNames =
    showHoldingNames && Array.isArray(summary.missingCostHoldings)
      ? summary.missingCostHoldings
          .map((row) => String(row?.name || row?.code || '').trim())
          .filter(Boolean)
      : []
  const invalidQtyCount = toNullableNumber(summary.invalidQtyCount) ?? 0
  const invalidQtyNames =
    showHoldingNames && Array.isArray(summary.invalidQtyHoldings)
      ? summary.invalidQtyHoldings
          .map((row) => String(row?.name || row?.code || '').trim())
          .filter(Boolean)
      : []
  const subline =
    reportPresentation?.subline ??
    `${winsLosses.wins} 賺 ${winsLosses.losses} 賠 · ${stopLossPhrase}`
  const handleRetryAll = () => {
    if (typeof window !== 'undefined') {
      window.location.reload()
    }
  }

  if (isSeedFallbackHoldings(holdings)) {
    return h(
      'section',
      {
        'data-testid': 'holdings-panel',
        className: 'editorial-holdings-page editorial-shell',
        style: {
          paddingTop: isMobileCanonicalCapture ? 34 : 'clamp(54px, 6vw, 82px)',
          paddingBottom: isMobileCanonicalCapture ? 48 : 88,
        },
      },
      h(
        'div',
        {
          'data-testid': 'holdings-seed-fallback-guard',
          className: 'card',
          style: {
            display: 'grid',
            gap: 12,
            justifyItems: 'start',
            padding: 20,
          },
        },
        h('div', { className: 'serif' }, '讀不到持倉，按重試'),
        h(
          'button',
          {
            type: 'button',
            className: 'btn ghost',
            'data-testid': 'holdings-seed-fallback-retry',
            onClick: handleRetryAll,
          },
          '重試'
        )
      )
    )
  }

  return h(
    'section',
    {
      'data-testid': 'holdings-panel',
      className: 'editorial-holdings-page editorial-shell',
      style: {
        paddingTop: isMobileCanonicalCapture ? 34 : 'clamp(54px, 6vw, 82px)',
        paddingBottom: isMobileCanonicalCapture ? 48 : 88,
      },
    },
    h(FinmindFailureRows, {
      rows: buildFinmindFailureRows(holdingDossiers),
      aggregateOnly: !isViewModeEnabled('showHoldingsRows', viewMode),
    }),
    h(FinmindMaintenanceRows, {
      rows: buildFinmindMaintenanceRows(holdingDossiers),
      aggregateOnly: !isViewModeEnabled('showHoldingsRows', viewMode),
    }),
    !upstreamHealth.shouldCollapseBanners &&
      holdingsAccuracyGate &&
      h(AccuracyGateBlock, {
        reason: holdingsAccuracyGate.reason,
        resource: holdingsAccuracyGate.resource,
        context: holdingsAccuracyGate.context,
        onRetry: () => {
          if (typeof window !== 'undefined') window.location.reload()
        },
      }),
    !upstreamHealth.shouldCollapseBanners &&
      targetFetchError &&
      h(DataError, {
        status: targetFetchError.status,
        resource: 'target-prices',
        retryBehavior: 'manual',
        onRetry: () => {
          if (typeof window !== 'undefined') window.location.reload()
        },
        style: { marginBottom: 8 },
      }),
    h(
      'div',
      {
        className: 'fade-up',
        style: {
          margin: 0,
          display: 'grid',
          gap: 18,
        },
      },
      h(
        'div',
        {
          className: 'holdings-glance-header',
        },
        h(
          'div',
          {
            className: 'holdings-glance-header-copy',
          },
          h(
            'div',
            { className: 'caps' },
            '持倉看板',
            isTodayMode(metricMode) && headerResolvedTradingDay
              ? [
                  ' · ',
                  h(AsOfLabel, {
                    key: 'as-of',
                    resolvedTradingDay: headerResolvedTradingDay,
                    isFallback: headerIsFallback,
                    fallbackLag: headerTradingDayLag,
                  }),
                  isIntradayHoldings ? ' 盤中' : null,
                ]
              : kickerTail
                ? ` · ${kickerTail}`
                : ''
          ),
          h(
            'h2',
            {
              className: 'serif holdings-glance-headline',
              'data-testid': 'holdings-glance-headline',
              style: {
                margin: 0,
                // eslint-disable-next-line codebase-rules/no-style-typography -- canonical mobile screenshot capture
                fontSize: isMobileCanonicalCapture ? 34 : isMobile ? 32 : undefined,
                // eslint-disable-next-line codebase-rules/no-style-typography -- canonical mobile screenshot capture
                lineHeight: isMobileCanonicalCapture ? 1.06 : isMobile ? 1.08 : undefined,
              },
            },
            reportPresentation?.prefix ??
              (!hasNetPnl
                ? `${metricLabel}損益，`
                : `${metricLabel}${netPnl > 0 ? '順風' : netPnl < 0 ? '逆風' : '持平'}，`),
            h(
              'span',
              { className: 'holdings-glance-headline-accent' },
              reportPresentation?.prefix != null
                ? reportPresentation.accent
                : !hasNetPnl
                  ? '待估'
                  : dangerCount > 0
                    ? `${dangerCount} 檔`
                    : stopLossSummary.evaluatedCount === 0 && unjudgedParts.length > 0
                      ? '暫不判斷'
                      : unjudgedParts.length > 0
                        ? `有報價的 ${stopLossSummary.evaluatedCount} 檔`
                        : '沒有一檔'
            ),
            reportPresentation?.suffix ??
              (!hasNetPnl
                ? '暫不判斷。'
                : dangerCount === 0 &&
                    stopLossSummary.evaluatedCount === 0 &&
                    unjudgedParts.length > 0
                  ? `停損（${unjudgedParts.join('，')}）。`
                  : dangerCount === 0 && unjudgedParts.length > 0
                    ? `沒有${STOP_LOSS_RULE_LABEL}（${unjudgedParts.join('，')}）。`
                    : `${STOP_LOSS_RULE_LABEL}。`)
          ),
          h(
            'div',
            {
              className: 'holdings-glance-subline',
              'data-testid': 'holdings-glance-header-summary',
            },
            subline
          ),
          typeBreakdown
            ? h(
                'div',
                {
                  'data-testid': 'holdings-glance-type-breakdown',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=D3 reason=contract8 category breakdown is muted 11px
                  style: { fontSize: 11, color: C.textMute },
                },
                typeBreakdown
              )
            : null
        ),
        h(
          'div',
          {
            className: 'holdings-glance-total',
          },
          h('div', { className: 'caps' }, rightMetricLabel),
          h(
            'div',
            {
              className: `num holdings-glance-net ${netPnlTone}`,
              'data-testid': 'holdings-glance-net-value',
              style: {
                // eslint-disable-next-line codebase-rules/no-style-typography -- canonical mobile screenshot capture
                fontSize: isMobileCanonicalCapture ? 44 : undefined,
              },
            },
            reportPresentation?.value ?? formatSignedMoney(summary.netPnl)
          ),
          !reportPresentation &&
            h(QuoteCoverageLine, {
              testId: 'holdings-glance-coverage',
              coveredCount: quoteCoverage?.coveredCount,
              expectedCount: quoteCoverage?.expectedCount,
              resolvedTradingDay: isTodayMode(metricMode)
                ? headerResolvedTradingDay
                : quoteCoverage?.day,
              isFallback: isTodayMode(metricMode) ? headerIsFallback : quoteDayIsFallback,
              isIntraday: isIntradayHoldings,
            }),
          !reportPresentation && leftOutNames.length > 0
            ? h(
                'div',
                {
                  'data-testid': 'holdings-glance-left-out',
                  className: 'text-xs',
                  style: { color: C.textMute },
                },
                `沒有當天報價：${leftOutNames.slice(0, 5).join('、')}${
                  leftOutNames.length > 5 ? ` 等 ${leftOutNames.length} 檔` : ''
                }`
              )
            : null,
          !reportPresentation && !isTodayMode(metricMode) && missingCostCount > 0
            ? h(
                'div',
                {
                  'data-testid': 'holdings-glance-missing-cost',
                  className: 'text-xs',
                  style: { color: C.textMute },
                },
                missingCostNames.length > 0
                  ? `不含 ${missingCostCount} 檔缺成本：${missingCostNames.slice(0, 5).join('、')}${
                      missingCostNames.length > 5 ? ` 等 ${missingCostNames.length} 檔` : ''
                    }`
                  : `不含 ${missingCostCount} 檔缺成本`
              )
            : null,
          !reportPresentation && invalidQtyCount > 0
            ? h(
                'div',
                {
                  'data-testid': 'holdings-glance-invalid-qty',
                  className: 'text-xs',
                  style: { color: C.textMute },
                },
                invalidQtyNames.length > 0
                  ? `不含 ${invalidQtyCount} 檔股數讀不到：${invalidQtyNames.slice(0, 5).join('、')}${
                      invalidQtyNames.length > 5 ? ` 等 ${invalidQtyNames.length} 檔` : ''
                    }`
                  : `不含 ${invalidQtyCount} 檔股數讀不到`
              )
            : null,
          ...(exRightsView
            ? (isTodayMode(metricMode)
                ? exRightsView.todayLines
                : exRightsView.cumulativeLines
              ).map((line, idx) =>
                h(
                  'div',
                  {
                    key: `ex-rights-${idx}`,
                    'data-testid': 'holdings-ex-rights-note',
                    className: 'text-xs',
                    style: { color: C.textMute },
                  },
                  line
                )
              )
            : []),
          !isCanonicalCaptureMode &&
            (priceSyncFailureNotice || trackedSyncBadge || canRefreshPrices) &&
            h(
              'div',
              { className: 'holdings-glance-actions' },
              priceSyncFailureNotice
                ? h(
                    'span',
                    {
                      'data-testid': 'holdings-price-sync-failed',
                      role: 'status',
                      title: priceSyncFailureNotice.title,
                      style: {
                        display: 'inline-flex',
                        alignItems: 'center',
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        borderRadius: 999,
                        padding: '5px 10px',
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        fontSize: 12,
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        lineHeight: 1.2,
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        fontWeight: 700,
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        letterSpacing: '0.02em',
                        border: `1px solid ${trackedSyncTone.failed.border}`,
                        background: trackedSyncTone.failed.background,
                        color: trackedSyncTone.failed.color,
                      },
                    },
                    priceSyncFailureNotice.label
                  )
                : h(TrackedStocksSyncBadge, {
                    badge: trackedSyncBadge,
                  }),
              canRefreshPrices &&
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'btn ghost',
                    'data-testid': 'holdings-refresh-prices',
                    onClick: refreshPrices,
                    disabled: refreshing,
                    style: {
                      minHeight: 36,
                      padding: '9px 14px',
                      borderColor: alpha(C.ink, '16'),
                      background: refreshing ? alpha(C.ink, '08') : 'transparent',
                      color: refreshing ? C.textMute : C.textSec,
                      cursor: refreshing ? 'not-allowed' : 'pointer',
                    },
                  },
                  refreshing ? '同步中...' : '同步收盤價'
                )
            )
        )
      ),
      h(
        'div',
        {
          className: 'holdings-glance-toolbar',
        },
        h(SegmentedControl, {
          label: '持倉檢視',
          testId: 'holdings-glance-view-switcher',
          options: glanceViewOptions,
          value: normalizedGlanceViewMode,
          onChange: onGlanceViewModeChange,
        }),
        h(SegmentedControl, {
          label: '持倉指標',
          testId: 'holdings-glance-metric-toggle',
          options: metricModeOptions,
          value: isTodayMode(metricMode) ? 'today' : metricMode,
          onChange: onMetricModeChange,
        })
      )
    ),
    h(HoldingCompletionDetails, {
      key: activePortfolioId,
      data: completionData,
      focusIntent: completionFocusIntent,
      viewMode,
      onOpenDetail: onOpenCompletionDetail,
      onRetry: handleRetryAll,
    }),
    h(HoldingsFilterChipBar, { filterBar: holdingsFilterBar }),
    h(HoldingsIntegrityWarning, {
      issues: holdingsIntegrityIssues,
      // B-019 R2: aggregate-only when insider mode hides per-stock
      // rows; otherwise show the per-stock code/name listing.
      aggregateOnly: !isViewModeEnabled('showHoldingsRows', viewMode),
    }),
    children,
    !holdingsFilterBar?.footerHandledByTable &&
      typeof holdingsFilterBar?.onCollapseAll === 'function' &&
      h(
        'div',
        {
          style: {
            marginTop: 32,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 16,
          },
        },
        h(
          'div',
          { className: 'caps' },
          `顯示 ${holdingsFilterBar?.filteredCount ?? holdings.length} / ${
            holdingsFilterBar?.totalCount ?? holdings.length
          } 檔`
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn ghost',
            onClick: holdingsFilterBar.onCollapseAll,
          },
          '全部摺疊'
        )
      ),
    h(UpstreamHealthBanner, {
      banner: upstreamHealth.banner,
      onRetryAll: handleRetryAll,
    })
  )
}
