// @ts-check
import { resolveOperationalTarget } from '../../lib/targetConsensus.js'
import { hasPersonalTargetOrigin } from '../../lib/targetProvenance.js'
import {
  formatStatisticNumber,
  formatTargetPriceStaleLabel,
  formatTargetReportDay,
  readTargetEligibility,
  targetCompositionLabel,
  targetConsensusLabel,
} from '../../lib/targetEligibility.js'
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { useHolding52wRange } from '../../hooks/useHolding52wRange.js'
import { PricePositionBar } from './PricePositionBar.jsx'
import { C, alpha } from '../../theme.js'
import { Button, Card, StaleBadge } from '../common'
import { renderTextWithNoWrapDates } from '../common/targetDateFormat.jsx'
import { EmptyState } from '../common/EmptyState.jsx'
import { Skeleton } from '../common/Skeleton.jsx'
import { buildPriceDeviationBadgeMeta } from '../../lib/priceDeviation.js'
import { PeerRankingBadge } from './PeerRankingBadge.jsx'
import HoldingSparkline, { normalizeHoldingSparklineHistory } from './HoldingSparkline.jsx'
import { STOCK_META } from '../../seedData.js'
import { API_ENDPOINTS } from '../../lib/apiEndpoints.js'
import {
  formatHoldingDisplayValue,
  getHoldingDisplayMetric,
  isInvalidQtyLike,
  isMissingPriceLike,
} from '../../lib/holdingDisplayMetrics.js'
import { roundReturnPctForDisplay, roundReturnPctForThreshold } from '../../lib/holdingMath.js'
import { hasDayQuote } from '../../lib/dayValuation.js'
import { formatAsOfMonthDay, formatStalePriceSuffix } from '../../lib/asOfPresentation.js'
import { normalizeTradingDayKey } from '../../lib/datetime.js'
import { resolveStopLossState, STOP_LOSS_RULE_LABEL } from '../../lib/stopLossState.js'
import {
  formatSignedPct,
  normalizeHoldingCode,
  resolveHoldingGlanceMetric,
} from '../../lib/holdingsGlanceMetrics.js'
import { isViewModeEnabled } from '../../lib/viewModeContract.js'
import { HoldingsAggregateOnlyPanel } from './HoldingsAggregateOnlyPanel.jsx'
import { useIsMobile } from '../../hooks/useIsMobile.js'
import { readCanonicalCaptureModeFromWindow } from '../../hooks/useAppShellUiState.js'
import { storageDateDaysAgo, todayStorageDate } from '../../lib/datetime.js'
import {
  parseFormattedNumber,
  roundDecimal,
  roundForSignedDisplay,
  toNullableNumber,
} from '../../lib/numericUtils.js'

const lbl = {
  fontSize: 12,
  color: C.textMute,
  letterSpacing: '0.18em',
  fontWeight: 500,
  marginBottom: 4,
}

const PRICE_HISTORY_FETCH_DAYS = 45
const PRICE_HISTORY_FETCH_LIMIT = 20
const HOLDINGS_TABLE_RUNTIME_STYLE = `
  @keyframes holding-price-deviation-pulse {
    0% { box-shadow: 0 0 0 0 ${alpha(C.up, 0.18)}; }
    50% { box-shadow: 0 0 0 5px ${alpha(C.up, 0.06)}; }
    100% { box-shadow: 0 0 0 0 ${alpha(C.up, 0)}; }
  }
  :root[data-screenshot-parity-capture="1"] .holding-row::before {
    width: 0 !important;
  }
`

function formatPlainMoney(value, { digits = 0 } = {}) {
  const number = Number(value)
  if (!Number.isFinite(number)) return '—'
  return `$${number.toLocaleString('zh-TW', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`
}

/**
 * 2026-06-10 sweep finding (user directive 「順帶修復」):
 * The row meta line "X 股 · 成本 Y · 現價 Z" interpolated `holding.cost`
 * and `holding.price` raw, so a stock at 21,400 rendered "21400" — no
 * thousand separator. `qty` already used `.toLocaleString('zh-TW')` so
 * the column drift was visually obvious to the user. Format here.
 * Allow up to 2 decimal digits for fractional prices (1,276.67).
 *
 * @param {unknown} value
 * @returns {string}
 */
function formatMetaMoney(value) {
  const number = parseFormattedNumber(value)
  if (number == null) return '—'
  return number.toLocaleString('zh-TW', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })
}

function formatHoldingQtyText(holding) {
  if (isInvalidQtyLike(holding)) {
    const raw = holding?.qty
    return raw == null || String(raw).trim() === '' ? '股數讀不到' : `股數讀不到（${raw}）`
  }
  const qty = parseFormattedNumber(holding?.qty) ?? 0
  return `${qty.toLocaleString('zh-TW')} 股`
}

function getHoldingKindLabel(holding = {}) {
  const raw = String(holding?.type || holding?.kind || '').trim()
  if (/權證|warrant/i.test(raw)) return '權證'
  if (/ETF/i.test(raw)) return 'ETF'
  return raw || '個股'
}

function getHoldingIndustryLabel(holding = {}, dossier = null) {
  const code = String(holding?.code || '').trim()
  const meta = code ? STOCK_META?.[code] : null
  return (
    holding?.industry ||
    holding?.sector ||
    dossier?.industry ||
    dossier?.sector ||
    dossier?.meta?.industry ||
    meta?.industry ||
    meta?.underlying ||
    '未分類'
  )
}

function maskMissingPriceGlanceMetric(holding = {}, metric = null) {
  if (!isMissingPriceLike(holding)) return metric
  return {
    ...(metric || {}),
    marketValue: null,
    pnl: null,
    pct: null,
    hasPnl: false,
    hasPct: false,
    hasData: false,
    source: 'missing',
  }
}

function resolveSafeHoldingGlanceMetric(
  holding = {},
  dailyReport = null,
  metricMode = 'cumulative'
) {
  return maskMissingPriceGlanceMetric(
    holding,
    resolveHoldingGlanceMetric(holding, dailyReport, metricMode)
  )
}

function getHoldingSignalTag(holding = {}, { allQuotesStale = false } = {}) {
  const explicitTag = String(holding?.tag || holding?.signalTag || '').trim()
  if (explicitTag) return explicitTag

  // C1: a missing-price holding has a fabricated pct=-100 — never derive a 停損/驗證
  // signal from it (the price is unknown, not crashing).
  if (isMissingPriceLike(holding)) return ''

  // G2: negative tags come from the shared stop-loss contract so the card and the glance
  // header never disagree on the SAME holding (dogfood F2). triggered → 停損; near/watch → 驗證.
  const { level, pct } = resolveStopLossState(holding, { allQuotesStale })
  if (level === 'triggered') return '停損'
  if (level === 'near' || level === 'watch') return '驗證'
  if (pct == null || !Number.isFinite(pct)) return ''
  const thresholdPct =
    getHoldingDisplayMetric(holding).thresholdPct ?? roundReturnPctForThreshold(pct)
  if (thresholdPct != null && thresholdPct >= 12) return '順風'
  return ''
}

function isCutSignal(holding = {}, signalTag = '') {
  const rawSignal = String(holding?.signal || holding?.signalType || holding?.tone || '').trim()
  return rawSignal === 'cut' || signalTag === '停損'
}

function isTodayMetric(metric = null) {
  return metric?.mode === 'today'
}

function metricFlagAllowsValue(metric = null, key = 'pnl') {
  const flag = key === 'pct' ? 'hasPct' : key === 'pnl' ? 'hasPnl' : null
  return !flag || metric?.[flag] !== false
}

function getMetricNumber(metric = null, key = 'pnl') {
  if (!metricFlagAllowsValue(metric, key)) return null
  return toNullableNumber(metric?.[key])
}

function getHoldingRowTone(holding = {}, signalTag = '', metric = null) {
  // C1: a missing-price holding's stored pnl is a fabricated -cost; don't paint the row
  // red/warning off it. Neutral tone matches the — metric the rest of the row shows.
  if (isMissingPriceLike(holding)) return 'flat'
  const metricPnl = getMetricNumber(metric, 'pnl')
  const pnl =
    metricPnl != null ? metricPnl : isTodayMetric(metric) ? 0 : getHoldingDisplayMetric(holding).pnl
  if (pnl == null || !Number.isFinite(pnl)) return 'flat'
  if (pnl > 0) return 'up'
  if (pnl < 0) return isCutSignal(holding, signalTag) ? 'warning' : 'down'
  return 'flat'
}

function getHoldingRowToneColor(tone) {
  switch (tone) {
    case 'up':
      return C.cta
    case 'warning':
      return C.ctaSoft
    case 'down':
      return C.negative || C.down
    default:
      return C.boneDeep || C.paper
  }
}

function getExplicitSparklineHistory(holding = {}) {
  if (Array.isArray(holding.priceHistory)) return holding.priceHistory
  if (Array.isArray(holding.dailyHistory)) return holding.dailyHistory
  return []
}

function hasRenderableSparklineHistory(history = []) {
  return normalizeHoldingSparklineHistory(history).length >= 5
}

function shouldFetchPriceHistory(holding = {}) {
  const code = String(holding?.code || '').trim()
  if (!/^[0-9A-Z]{4,6}$/i.test(code)) return false
  return !hasRenderableSparklineHistory(getExplicitSparklineHistory(holding))
}

function normalizeFetchedPriceHistory(rows = []) {
  return normalizeHoldingSparklineHistory(rows)
    .sort((left, right) => String(left.date || '').localeCompare(String(right.date || '')))
    .slice(-30)
}

function getPriceHistoryStartDate(days = PRICE_HISTORY_FETCH_DAYS) {
  // ROOT-C: Taipei-anchored, so the start_date can't drift a day behind the
  // Taipei-aware end_date (todayStorageDate) in the 00:00-08:00 window.
  return storageDateDaysAgo(Number(days || PRICE_HISTORY_FETCH_DAYS))
}

function getPriceHistoryEndDate() {
  return todayStorageDate()
}

async function fetchCachedPriceHistory(code) {
  const normalizedCode = String(code || '').trim()
  if (!normalizedCode) return []

  const params = new URLSearchParams({
    dataset: 'price',
    code: normalizedCode,
    start_date: getPriceHistoryStartDate(),
    end_date: getPriceHistoryEndDate(),
    cache_ok: '1',
  })
  const response = await fetch(`${API_ENDPOINTS.FINMIND}?${params.toString()}`, {
    signal: AbortSignal.timeout(5000),
  })
  if (!response.ok) return []

  const payload = await response.json().catch(() => ({}))
  return normalizeFetchedPriceHistory(Array.isArray(payload?.data) ? payload.data : [])
}

function getHoldingSparklineHistory(holding = {}, remotePriceHistoryByCode = {}) {
  const explicitHistory = getExplicitSparklineHistory(holding)
  if (hasRenderableSparklineHistory(explicitHistory)) return explicitHistory

  const code = String(holding?.code || '').trim()
  const remoteHistory = remotePriceHistoryByCode[code]
  if (hasRenderableSparklineHistory(remoteHistory)) return remoteHistory

  return explicitHistory
}

function buildEditorialInsight(holding = {}, dossier = null) {
  const thesis =
    dossier?.thesis?.statement ||
    dossier?.thesis?.reason ||
    dossier?.thesis?.summary ||
    holding?.thesis ||
    ''
  if (thesis) return String(thesis).replace(/\s+/g, ' ').trim()

  // Without a thesis, state the plain result. C1: a missing-price holding has no result to state.
  const pct = getHoldingDisplayMetric(holding).pct
  const result = isMissingPriceLike(holding)
    ? '沒有當天報價，損益先不算。'
    : Number.isFinite(pct)
      ? `從買進到現在 ${formatSignedPct(roundReturnPctForDisplay(pct, 2))}。`
      : ''
  return `${holding.name} 還沒寫買進理由。${result}`
}

const badgeToneStyles = {
  muted: {
    color: C.textMute,
    background: alpha(C.textMute, '12'),
    borderColor: alpha(C.textMute, '24'),
  },
  positive: {
    color: C.textSec,
    background: C.upBg,
    borderColor: alpha(C.up, '24'),
  },
  amber: {
    color: C.textSec,
    background: C.amberBg,
    borderColor: alpha(C.amber, '24'),
  },
  'positive-strong': {
    color: C.textSec,
    background: alpha(C.up, '18'),
    borderColor: alpha(C.up, '30'),
  },
  danger: {
    color: C.down,
    background: C.downBg,
    borderColor: alpha(C.down, '28'),
  },
}

function HoldingsFilteredEmptyState({ hasActiveFilters = false, onClearFilters = () => {} }) {
  const showClearAction = hasActiveFilters && typeof onClearFilters === 'function'

  return h(
    Card,
    {
      'data-testid': 'holdings-filtered-empty-state',
      style: {
        marginBottom: 8,
        textAlign: 'center',
        padding: '28px 20px',
        borderStyle: 'solid',
        borderColor: alpha(C.border, 'd8'),
        background: alpha(C.card, 'f6'),
      },
    },
    h(
      'div',
      {
        style: {
          display: 'grid',
          justifyItems: 'center',
          gap: 12,
        },
      },
      h(
        'div',
        {
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 11,
            color: C.textMute,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            letterSpacing: '0.12em',
            textTransform: 'uppercase',
          },
        },
        '篩選結果'
      ),
      h(
        'div',
        {
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 24,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 600,
            color: C.text,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1.15,
            fontFamily: 'var(--font-headline)',
          },
        },
        '目前篩選沒符合'
      ),
      h(
        'div',
        {
          style: {
            maxWidth: 420,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 12,
            color: C.textSec,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1.8,
          },
        },
        showClearAction
          ? '試試清除篩選、換一個 chip，或把搜尋字詞放寬一點。'
          : '目前清單暫時沒有符合的持股，稍後重新整理再看一次。'
      ),
      showClearAction &&
        h(
          Button,
          {
            'data-testid': 'holdings-filtered-empty-clear',
            onClick: onClearFilters,
            style: {
              marginTop: 4,
              background: alpha(C.cta, '12'),
              border: `1px solid ${alpha(C.cta, '28')}`,
              color: C.text,
              padding: '10px 16px',
              textTransform: 'none',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              letterSpacing: '0.02em',
            },
          },
          '清除篩選'
        )
    )
  )
}

/**
 * @param {{
 *   holding: any,
 *   dossier?: any,
 *   portfolioTotalValue?: number,
 *   hasUnquotedHoldings?: boolean,
 *   onOpenDetail?: (holding: any) => void,
 *   onUpdateTarget?: (code: string, target: number | null) => void,
 *   onUpdateAlert?: (code: string, alert: string) => void,
 *   viewMode?: string,
 *   readOnly?: boolean,
 *   rowIndex?: number,
 * }} props
 */
function HoldingExpandedDetails({
  holding,
  dossier = null,
  portfolioTotalValue = 0,
  hasUnquotedHoldings = false,
  onOpenDetail = () => {},
  onUpdateTarget = () => {},
  onUpdateAlert = () => {},
  viewMode = 'retail',
  readOnly = false,
  rowIndex: _rowIndex = 0,
  detailButtonRef = null,
}) {
  const showPerStockDiff = isViewModeEnabled('showPerStockDiff', viewMode)
  const canEditPerStockFields = showPerStockDiff && !readOnly
  const rawPersonalTarget = toNullableNumber(holding?.targetPrice)
  const needsOriginConfirm =
    rawPersonalTarget != null &&
    rawPersonalTarget > 0 &&
    !hasPersonalTargetOrigin(holding, holding?.code)

  return h(
    'div',
    null,
    h(HoldingEditorialExpandedDetails, {
      holding,
      dossier,
      portfolioTotalValue,
      hasUnquotedHoldings,
      onOpenDetail,
      showPerStockDiff,
      detailButtonRef,
    }),
    canEditPerStockFields &&
      h(
        'div',
        {
          style: {
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 8,
            marginTop: 8,
            paddingTop: 8,
            borderTop: `1px solid ${C.borderSub}`,
          },
        },
        h(
          'div',
          null,
          h('div', { style: { ...lbl, marginBottom: 4 } }, '手動目標價'),
          h('input', {
            type: 'number',
            value: holding.targetPrice || '',
            title: needsOriginConfirm
              ? '來源未確認；按「這是我設的」可直接確認，或直接修改數值。'
              : hasPersonalTargetOrigin(holding, holding.code)
                ? '個人目標'
                : '輸入目標價',
            onChange: (e) =>
              onUpdateTarget(holding.code, e.target.value ? Number(e.target.value) : null),
            placeholder: '輸入目標價',
            style: {
              width: '100%',
              minHeight: 44,
              background: C.subtle,
              border: `1px solid ${C.border}`,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 8,
              padding: '10px 8px',
              color: C.text,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 11,
              fontFamily: 'var(--font-mono)',
              boxSizing: 'border-box',
            },
          }),
          needsOriginConfirm &&
            h(
              'button',
              {
                type: 'button',
                'data-testid': `holding-confirm-personal-target-${holding.code}`,
                onClick: () =>
                  onUpdateTarget(holding.code, rawPersonalTarget, { confirmOrigin: true }),
                style: {
                  marginTop: 6,
                  minHeight: 44,
                  minWidth: 44,
                  padding: '0 12px',
                  border: `1px solid ${C.border}`,
                  background: C.subtle,
                  color: C.text,
                  cursor: 'pointer',
                },
              },
              '這是我設的'
            )
        ),
        h(
          'div',
          null,
          h(
            'div',
            { style: { ...lbl, marginBottom: 4 } },
            '提醒筆記',
            String(holding.alert || '').trim()
              ? (() => {
                  const alertDay = normalizeTradingDayKey(holding.alertUpdatedAt)
                  const monthDay = alertDay ? formatAsOfMonthDay(alertDay) : null
                  return `（${monthDay ? `${monthDay} 寫的` : '之前寫的'}）`
                })()
              : ''
          ),
          h('input', {
            type: 'text',
            value: holding.alert || '',
            onChange: (e) => onUpdateAlert(holding.code, e.target.value),
            placeholder: '如：跌破月線',
            style: {
              width: '100%',
              minHeight: 44,
              background: C.subtle,
              border: `1px solid ${C.border}`,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 8,
              padding: '10px 8px',
              color: C.text,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 11,
              boxSizing: 'border-box',
            },
          })
        )
      ),
    holding.type &&
      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
      h('div', { style: { fontSize: 11, color: C.textMute, marginTop: 8 } }, '類型：', holding.type)
  )
}

function HoldingEditorialExpandedDetails({
  holding,
  dossier = null,
  portfolioTotalValue = 0,
  hasUnquotedHoldings = false,
  onOpenDetail = () => {},
  showPerStockDiff = true,
  detailButtonRef = null,
}) {
  const isCompact = useIsMobile('(max-width: 640px)')
  const isCanonicalCaptureMode = readCanonicalCaptureModeFromWindow()
  const isMobileCanonicalCapture = isCompact && isCanonicalCaptureMode
  const price = toNullableNumber(holding?.price)
  const cost = toNullableNumber(holding?.cost)
  // C1: a missing-price holding has no knowable market value (price=0) — surface — for
  // value/weight rather than $0 / 0.0%.
  const priceMissing = isMissingPriceLike(holding)
  const dayQuoteMissing = !hasDayQuote(holding)
  const staleSuffix = dayQuoteMissing && !priceMissing ? formatStalePriceSuffix(holding?.asOf) : ''
  const displayMetric =
    holding?.dayQuote?.current && holding.dayQuote.price != null
      ? getHoldingDisplayMetric(holding, { overridePrice: holding.dayQuote.price })
      : getHoldingDisplayMetric(holding)
  const value = priceMissing ? null : displayMetric.value
  const totalValue = Number(portfolioTotalValue)
  const weight =
    priceMissing || dayQuoteMissing || !(totalValue > 0) || value == null
      ? null
      : (value / totalValue) * 100
  // Phase 6.4 R6 / R8 (Codex R7 F4 wording fix): target priority — user
  // manual target FIRST (`holding.targetPrice`), then dossier broker target,
  // then consensus. R5 incorrectly put consensus ahead of holding manual,
  // silently hiding user-typed values from the "手動目標價" input at
  // line 604; R6 restored manual-first.
  //
  // The TOP priority (manual) matches `holdingsActionRail.js:22-36` and the
  // drawer's `resolveDrawerTargetPriceWithSource`. The MIDDLE priorities
  // diverge across the three surfaces and that divergence is structural,
  // not a bug:
  //   - row (here):     [manual → dossier.valuation.targetPrice → consensus]
  //   - drawer:         [manual → fresh.targetPrice → dossier → consensus]
  //   - action-rail:    [manual → dossier.thesis → dossier.targetAggregate → dossier.targets[]]
  // Each surface uses the data it has access to. Both row and drawer share
  // `firstPositiveNumber` zero-sentinel-skip semantics.
  const selectedTarget = resolveOperationalTarget(holding, dossier || {})
  const targetPrice = selectedTarget?.value ?? null
  const isStatisticTarget = selectedTarget?.consensus?.source === 'aggregate'
  const targetEligibility = readTargetEligibility(dossier || {})
  const qualifiedStatistic = targetEligibility.aggregate
  const targetComposition = targetCompositionLabel(selectedTarget?.consensus)
  const statToDisplay = isStatisticTarget
    ? selectedTarget.consensus
    : !selectedTarget && qualifiedStatistic
      ? qualifiedStatistic
      : null
  const statLabel = statToDisplay ? targetConsensusLabel(statToDisplay) : ''
  const statValue = isStatisticTarget ? targetPrice : (statToDisplay?.value ?? null)
  const statComposition = statToDisplay ? targetCompositionLabel(statToDisplay) : ''
  const statStaleLabel = !isStatisticTarget
    ? formatTargetPriceStaleLabel(statToDisplay?.ageDays)
    : ''
  const latestExpiredContribution =
    !selectedTarget && !statToDisplay && targetEligibility.contributions.length > 0
      ? [...targetEligibility.contributions].sort((a, b) => a.date.localeCompare(b.date)).at(-1)
      : null
  const expiredReportStaleLabel = latestExpiredContribution
    ? formatTargetPriceStaleLabel(latestExpiredContribution.ageDays)
    : ''
  const expiredReportSummary =
    latestExpiredContribution && expiredReportStaleLabel
      ? `含本人登錄 ${targetEligibility.contributions.length} 家 · 報告日 ${formatTargetReportDay(latestExpiredContribution.date)} · ${expiredReportStaleLabel}`
      : ''
  const targetSummaryLine =
    statLabel && statValue != null
      ? [`${statLabel} ${formatStatisticNumber(statValue)} 元`, statComposition, statStaleLabel]
          .filter(Boolean)
          .join(' · ')
      : targetComposition || expiredReportSummary
  const fiftyTwoWeek = useHolding52wRange(holding?.code)

  return h(
    'div',
    {
      'data-testid': `holding-editorial-expanded-${holding?.code || 'unknown'}`,
      className: 'holdings-canonical-expanded',
      style: {
        // v2 HOLDINGS-PAGE-SPEC §5.1: single auto-fit grid with minmax(260px, 1fr),
        // gap 32. On viewports < ~552px the grid collapses to single column
        // naturally (260*2 + 32 = 552). AI 觀察 child uses gridColumn '1 / -1'
        // to span all available columns per §5.4.
        display: 'grid',
        gridTemplateColumns: isCompact ? 'minmax(0, 1fr)' : 'repeat(auto-fit, minmax(260px, 1fr))',
        // v2 HOLDINGS-PAGE-SPEC §7.4 mobile: gap 32 → 24. Applies to all real
        // mobile viewports (isCompact), not only canonical-capture screenshots.
        gap: isCompact ? 24 : 32,
        // v2 holdings.jsx:875 — small outer top padding so the auto-fit grid
        // does not collide with the upper row separator.
        paddingTop: 6,
        alignItems: 'start',
      },
    },
    // PricePositionBar already renders its own "價格位置" caption; the outer
    // wrapper here is layout-only + carries the testid for E2E targeting.
    h(
      'div',
      {
        className: 'holdings-canonical-cost-price-panel',
        'data-testid': `holding-price-position-${holding?.code || 'unknown'}`,
        // HOLDINGS-PAGE-DESIGN-LOCK §「契約 4」 3-slot identification
        // (Qwen R2 gap). Slot 1 of 3 — 成本 vs 現價.
        'data-expanded-slot': 'price-position',
        'aria-label': targetSummaryLine || '持倉價格位置',
      },
      targetSummaryLine ? h('div', null, renderTextWithNoWrapDates(targetSummaryLine)) : null,
      h(PricePositionBar, {
        cost,
        currentPrice: price,
        // Phase 6.4 R7 (Codex R6 F1 fix): apply the same target sanitizer
        // the drawer uses. Sub-1 manual targets (e.g. user typing `0.4`
        // into the 手動目標價 input at line 604) would otherwise render
        // as `$0` via PricePositionBar's Math.round label formatter.
        targetPrice: isStatisticTarget
          ? null
          : targetPrice != null && targetPrice > 0
            ? targetPrice
            : null,
        low52w: fiftyTwoWeek.range?.low ?? null,
        high52w: fiftyTwoWeek.range?.high ?? null,
        rangeLabel: fiftyTwoWeek.range?.label ?? null,
        rangeSampleCount: fiftyTwoWeek.range?.sampleCount ?? null,
      })
    ),
    h(
      'div',
      {
        className: 'holdings-canonical-market-panel',
        // HOLDINGS-PAGE-DESIGN-LOCK §「契約 4」 slot 2 of 3 — 市值佔比.
        'data-expanded-slot': 'value-share',
      },
      h(
        'div',
        { className: 'caps holdings-canonical-market-kicker', style: { marginBottom: 16 } },
        '市值佔比'
      ),
      h(
        'div',
        {
          className: 'num display-md holdings-canonical-market-weight',
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=R32 reason=v2 HOLDINGS-PAGE-SPEC §5.3 keeps the .display-md token but holds the row-detail proportions at 40/38
            fontSize: isMobileCanonicalCapture ? 38 : 40,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1,
            color: C.text,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            letterSpacing: '-0.02em',
          },
        },
        formatHoldingDisplayValue(weight, (pct) => pct.toFixed(1)),
        weight == null
          ? null
          : // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            h('span', { style: { fontSize: 18, color: C.textMute, marginLeft: 4 } }, '%')
      ),
      h(
        'div',
        {
          className: 'num holdings-canonical-market-value',
          style: {
            marginTop: 12,
            color: 'var(--iron, #6b7672)',
            // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=R32 reason=v2 HOLDINGS-PAGE-SPEC §5.3 12px iron sub-line
            fontSize: 12,
          },
        },
        `市值 ${formatHoldingDisplayValue(roundDecimal(value, 0), formatPlainMoney)}${staleSuffix}`
      ),
      weight != null && hasUnquotedHoldings
        ? h(
            'div',
            {
              className: 'text-xs holdings-canonical-market-weight-note',
              'data-testid': 'holding-weight-quoted-only-note',
              style: {
                marginTop: 4,
                color: 'var(--iron, #6b7672)',
              },
            },
            '只算有報價的'
          )
        : null
    ),
    h(
      'div',
      {
        className: 'holdings-canonical-insight',
        // HOLDINGS-PAGE-DESIGN-LOCK §「契約 4」 slot 3 of 3 — 買進理由 (spans
        // full width of the auto-fit grid per §5.4).
        'data-expanded-slot': 'ai-observation',
        style: {
          // v2 HOLDINGS-PAGE-SPEC §5.4: AI 觀察 spans the entire auto-fit grid
          // via `gridColumn: '1 / -1'`, separated from the two upper panels by
          // a borderTop and paddingTop 18.
          gridColumn: '1 / -1',
          paddingTop: isMobileCanonicalCapture ? 16 : 18,
          borderTop: `1px solid ${alpha(C.ink, '10')}`,
        },
      },
      h(
        'div',
        {
          className: 'caps holdings-canonical-insight-kicker',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          style: { marginBottom: 16, letterSpacing: '0.16em' },
        },
        showPerStockDiff ? '買進理由' : '組合層級觀察'
      ),
      h(
        'p',
        {
          className: 'holdings-canonical-insight-quote',
          style: {
            margin: 0,

            maxWidth: 680,
            color: 'var(--ink-soft, #2a312e)',
            // eslint-disable-next-line codebase-rules/no-style-typography -- canonical mobile screenshot capture
            fontSize: isMobileCanonicalCapture ? 16 : undefined,
            // eslint-disable-next-line codebase-rules/no-style-typography -- canonical mobile screenshot capture
            lineHeight: isMobileCanonicalCapture ? 1.62 : undefined,
          },
        },
        showPerStockDiff
          ? buildEditorialInsight(holding, dossier)
          : '合規壓縮模式下，這裡只保留組合層級脈絡，不顯示單一個股行動建議。'
      ),
      h(
        'div',
        { style: { marginTop: 18, display: 'flex', gap: 10, flexWrap: 'wrap' } },
        h(
          'button',
          {
            ref: detailButtonRef,
            type: 'button',
            className: 'ui-btn holdings-canonical-detail-button',
            'data-testid': `holding-expanded-detail-${holding?.code || 'unknown'}`,
            onClick: (event) => {
              event.stopPropagation()
              onOpenDetail()
            },
            style: {
              minHeight: 44,
              width: isCompact ? '100%' : undefined,
              padding: isCompact ? '14px 20px' : '10px 16px',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 999,
              border: `1px solid ${C.ink}`,
              background: C.ink,
              color: 'var(--bone-soft, #fafafa)',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 13,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontWeight: 700,
              cursor: 'pointer',
              // Phase 8b (Codex+Qwen R1-R3 findings): when `scrollIntoView`
              // places this CTA flush at viewport top/bottom, fixed chrome
              // can intercept its pointer events. Two interceptors observed
              // (cited by data-testid so refs survive Header.jsx refactors):
              //   1. Top: [data-testid="header-root"] (position:fixed,
              //      zIndex:10). Measured fixed-header box ≈ 64px in default
              //      portrait. A separate flow spacer below it
              //      ([data-testid="header-scroll-zone"]) reserves 68px —
              //      that is not part of the fixed header. `scrollMarginTop`
              //      offsets the scroll target so the CTA lands BELOW the
              //      fixed-header box with ~32px breathing room.
              //   2. Bottom: [data-testid="mobile-bottom-tab-bar"]
              //      (position:fixed, zIndex:50). 88px content box with
              //      safe-area inset applied as nav-internal padding.
              //      `scrollMarginBottom` offsets the scroll target so the
              //      CTA lands ABOVE the bottom nav including safe-area.
              // Tokens via CSS vars (--cta-scroll-safe-* in index.css) so
              // breakpoint/safe-area adjustment lives in stylesheets, not JS.
              scrollMarginTop: 'var(--cta-scroll-safe-margin-top, 96px)',
              scrollMarginBottom: 'var(--cta-scroll-safe-margin-bottom, 88px)',
            },
          },
          '展開完整詳情 →'
        )
      )
    )
  )
}

/**
 * Single Holding Row
 */
/**
 * @param {{
 *   holding: any,
 *   dossier?: any,
 *   expanded?: boolean,
 *   rowTone?: string,
 *   onToggle?: () => void,
 *   onOpenDetail?: (holding: any) => void,
 *   onUpdateTarget?: (code: string, target: number | null) => void,
 *   onUpdateAlert?: (code: string, alert: string) => void,
 *   portfolioTotalValue?: number,
 *   hasUnquotedHoldings?: boolean,
 *   allQuotesStale?: boolean,
 *   viewMode?: string,
 *   readOnly?: boolean,
 *   detailButtonRef?: any,
 *   rowIndex?: number,
 *   priceHistory?: any[],
 *   metric?: any,
 *   exRightsBadge?: string,
 * }} props
 */
export function HoldingRow({
  holding,
  dossier = null,
  expanded = false,
  rowTone: _rowTone = 'paper',
  onToggle = () => {},
  onOpenDetail = () => {},
  onUpdateTarget = () => {},
  onUpdateAlert = () => {},
  portfolioTotalValue = 0,
  hasUnquotedHoldings = false,
  allQuotesStale = false,
  viewMode = 'retail',
  readOnly = false,
  detailButtonRef = null,
  rowIndex = 0,
  priceHistory = [],
  metric = null,
  exRightsBadge = '',
}) {
  const isCompact = useIsMobile('(max-width: 640px)')
  const isCanonicalCaptureMode = readCanonicalCaptureModeFromWindow()
  const isMobileCanonicalCapture = isCompact && isCanonicalCaptureMode
  // First-expand mount: render the heavy expanded subtree only after the
  // user opens this row at least once, then keep it mounted so subsequent
  // toggles only animate grid-template-rows. Avoids paying the DOM cost on
  // every collapsed row at list-mount time (Codex Round 1 #3 perf concern).
  // Effect-based prop sync (Codex Round 2 #2: render-side setState carries
  // strict-mode double-invoke risk). Initial state hydrates from the first
  // `expanded` prop so SSR/initial paint already shows content if the row
  // mounts open. The transition false→true on later clicks pays a 1-frame
  // lag (~16ms) before content appears — acceptable inside the 320ms
  // accordion animation, no visible flash.
  const [hasExpandedOnce, setHasExpandedOnce] = useState(expanded)
  useEffect(() => {
    if (expanded && !hasExpandedOnce) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reason: prop-sync first-expand latch; guarded so re-renders are bounded to 1 transition (false→true → setState fires once → guard prevents future fires). Codex Round 2 #2 explicitly asked for effect-based, not render-side, despite the rule warning.
      setHasExpandedOnce(true)
    }
  }, [expanded, hasExpandedOnce])
  const shouldRenderExpanded = expanded || hasExpandedOnce
  const resolvedMetric = metric || resolveSafeHoldingGlanceMetric(holding, null, 'cumulative')
  const today = isTodayMetric(resolvedMetric)
  const rawPnl = getMetricNumber(resolvedMetric, 'pnl')
  const rawPct = getMetricNumber(resolvedMetric, 'pct')
  const pnl = roundDecimal(rawPnl, 0)
  const pct = today ? rawPct : roundReturnPctForDisplay(rawPct, 2)
  const hasPnl = metricFlagAllowsValue(resolvedMetric, 'pnl') && pnl != null
  const hasPct = metricFlagAllowsValue(resolvedMetric, 'pct') && pct != null
  const roundedPnl = roundForSignedDisplay(pnl, 0) ?? 0
  const deviationBadge = buildPriceDeviationBadgeMeta(holding)
  const badgeTone = badgeToneStyles[deviationBadge?.tone || 'muted']
  const kindBadge = getHoldingKindLabel(holding)
  const industryLabel = getHoldingIndustryLabel(holding, dossier)
  const signalTag = getHoldingSignalTag(holding, { allQuotesStale })
  const sparklineHistory = Array.isArray(priceHistory) ? priceHistory : []
  const rowTone = getHoldingRowTone(holding, signalTag, resolvedMetric)
  const signalTone = isCutSignal(holding, signalTag) ? 'cut' : 'default'
  const barColor = getHoldingRowToneColor(rowTone)
  const handleRowKeyDown = (keyboardEvent) => {
    if (keyboardEvent.target !== keyboardEvent.currentTarget) return
    if (keyboardEvent.key !== 'Enter' && keyboardEvent.key !== ' ') return
    keyboardEvent.preventDefault()
    onToggle()
  }

  return h(
    'div',
    null,
    // Main row
    h(
      'div',
      {
        className: expanded
          ? 'holdings-canonical-card holding-row holding-row-expanded fade-up'
          : 'holdings-canonical-card holding-row fade-up',
        'data-testid': `holding-row-${holding.code}`,
        'data-holding-code': holding.code,
        'data-row-tone': rowTone,
        role: 'button',
        tabIndex: 0,
        'aria-expanded': expanded,
        onClick: onToggle,
        onKeyDown: handleRowKeyDown,
        style: {
          display: 'grid',
          gridTemplateColumns: isCompact
            ? '8px minmax(0, 1fr) auto 24px'
            : isCanonicalCaptureMode
              ? '8px 64px minmax(0, 1fr) 112px 128px 40px'
              : '8px 64px minmax(0, 1fr) 120px 124px 40px',
          gap: isMobileCanonicalCapture ? 7 : isCompact ? 8 : isCanonicalCaptureMode ? 14 : 16,
          alignItems: 'center',
          padding: isMobileCanonicalCapture
            ? '12px 0'
            : isCompact
              ? '14px 4px'
              : isCanonicalCaptureMode
                ? '14px 8px'
                : '18px 8px',
          background: expanded ? alpha(C.surface, 'a6') : 'transparent',
          border: 'none',
          borderBottom: `1px solid ${alpha(C.ink, '10')}`,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: 0,
          marginBottom: 0,
          minHeight: isCompact ? 56 : undefined,
          transition: 'background var(--dur-base, 200ms) var(--ease-out, ease-out)',
          animationDelay: `${Math.min(rowIndex, 8) * 60}ms`,
          cursor: 'pointer',
        },
      },
      h('div', {
        'aria-hidden': 'true',
        'data-row-tone-bar': rowTone,
        style: {
          width: 8,
          height: isCompact ? 46 : '100%',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: 999,
          background: barColor,
        },
      }),
      // Code
      h(
        'div',
        {
          className: 'num tn holdings-canonical-code',
          style: {
            display: isCompact ? 'none' : undefined,
            color: C.iron,
            // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=R32 reason=v2 HOLDINGS-PAGE-SPEC §4.1.2 code = .num 13px iron
            fontSize: isCompact ? 11 : 13,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 600,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            letterSpacing: 0,
            writingMode: 'horizontal-tb',
            transform: 'none',
          },
        },
        holding.code
      ),

      // Name + row metadata
      h(
        'div',
        {
          className: 'holdings-canonical-meta',
          style: {
            minWidth: 0,
          },
        },
        h(
          'div',
          { style: { minWidth: 0, flex: '1 1 auto' } },
          h(
            'div',
            {
              className: 'holdings-canonical-title-row',
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
                minWidth: 0,
              },
            },
            h(
              'span',
              {
                className: 'serif holdings-canonical-stock-name',
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: isCanonicalCaptureMode ? 20 : 18,
                  ...(isCompact ? { fontSize: isMobileCanonicalCapture ? 18 : 16 } : null),
                  color: C.text,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  letterSpacing: '-0.005em',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  maxWidth: '100%',
                },
              },
              holding.name
            ),
            !isCompact &&
              h(
                'span',
                {
                  className: 'caps industry',
                  style: {
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 10,
                    color: C.textMute,
                    whiteSpace: 'nowrap',
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    letterSpacing: '0.12em',
                  },
                },
                `${kindBadge} · ${industryLabel}`
              ),
            signalTag &&
              h(
                'span',
                {
                  className: 'holdings-canonical-signal-chip',
                  'data-testid': 'holdings-signal-pill',
                  'data-signal-tone': signalTone,
                  title: signalTag === '停損' ? STOP_LOSS_RULE_LABEL : undefined,
                  style: {
                    // Per HOLDINGS-PAGE-DESIGN-LOCK §「契約 1」 the pill is
                    // a SOLID editorial stamp — solid tone bg + bone-soft
                    // text, NO border, padding 2px 8px. Canonical:
                    // holdings.jsx:565-578. Prior faded-wash treatment
                    // (PR? legacy) made the pill blend into the row and
                    // lose its callout role — BG audit wf_9535e63d HIGH.
                    //
                    // Qwen R1 finding: spec lists ONLY {fontSize, padding,
                    // borderRadius, background, color, letterSpacing}. We
                    // previously carried fontWeight 700 + lineHeight 1.2
                    // from the alpha-wash legacy — those are unauthorized
                    // additions. Removed.
                    // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=holdings-signal-pill-lock reason=DESIGN-LOCK §1 fixed sizes per spec
                    fontSize: 10,
                    padding: '2px 8px',
                    // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=holdings-signal-pill-lock reason=DESIGN-LOCK §1
                    borderRadius: 999,
                    background: signalTone === 'cut' ? C.negative : C.cta,
                    color: C.boneSoft,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=holdings-signal-pill-lock reason=DESIGN-LOCK §1
                    letterSpacing: '0.05em',
                    whiteSpace: 'nowrap',
                  },
                },
                signalTag
              ),
            exRightsBadge &&
              h(
                'span',
                {
                  className: 'text-xs',
                  'data-testid': `holding-ex-rights-badge-${holding.code}`,
                  style: { color: C.textMute, whiteSpace: 'nowrap', flexShrink: 0 },
                },
                exRightsBadge
              )
          ),
          h(
            'div',
            {
              className: 'num tn holdings-canonical-position-meta',
              style: {
                marginTop: 4,
                // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=R32 reason=v2 HOLDINGS-PAGE-SPEC §4.1.3 row 2 = num 12px iron
                fontSize: isMobileCanonicalCapture ? 12 : isCompact ? 11 : 12,
                color: C.iron,
                // SWEEP-43 (NEW-G): compact mode prepends the (otherwise-hidden) code column and packs
                // code · qty · 成本 · 現價 into the narrow minmax(0,1fr) col-2, so at 375px `nowrap` +
                // ellipsis clipped the LAST token — the 現價 value — off-screen. Per HOLDINGS-PAGE-SPEC
                // §4.1.3 the meta row is 「排版：flex-row + flex-wrap（手機 2 行排）」, so compact should
                // wrap to a 2nd line, not clip. Let compact wrap and show every value; desktop keeps the
                // single-line nowrap+ellipsis (its dedicated wider column has room and no code prefix).
                whiteSpace: isCompact ? 'normal' : 'nowrap',
                overflow: isCompact ? 'visible' : 'hidden',
                textOverflow: isCompact ? 'clip' : 'ellipsis',
              },
            },
            (() => {
              const missingPrice = isMissingPriceLike(holding)
              const staleSuffix =
                !missingPrice && !hasDayQuote(holding) ? formatStalePriceSuffix(holding?.asOf) : ''
              const priceText = missingPrice
                ? '—'
                : `${formatMetaMoney(holding.price)}${staleSuffix}`
              const qtyText = formatHoldingQtyText(holding)
              return isCompact
                ? `${holding.code} · ${qtyText} · 成本 ${formatMetaMoney(holding.cost)} · 現價 ${priceText}`
                : `${qtyText} · 成本 ${formatMetaMoney(holding.cost)} · 現價 ${priceText}`
            })()
          ),
          deviationBadge &&
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  flexWrap: 'wrap',
                  marginTop: 6,
                },
              },
              h(
                'span',
                {
                  title: deviationBadge.tooltip,
                  style: {
                    display: 'inline-flex',
                    alignItems: 'center',
                    maxWidth: '100%',
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 10,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    lineHeight: 1.2,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontWeight: 700,
                    padding: '3px 8px',
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    borderRadius: 999,
                    border: `1px solid ${badgeTone.borderColor}`,
                    background: badgeTone.background,
                    color: badgeTone.color,
                    whiteSpace: 'nowrap',
                    animation: deviationBadge.pulse
                      ? 'holding-price-deviation-pulse 1.8s ease-in-out infinite'
                      : 'none',
                  },
                },
                deviationBadge.text
              )
            ),
          !isCompact && h(PeerRankingBadge, { holding })
        )
      ),

      // Desktop sparkline
      !isCompact &&
        h(
          'div',
          {
            className: 'row-spark holdings-canonical-row-spark',
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            },
          },
          h(HoldingSparkline, {
            history: sparklineHistory,
            color: barColor,
            width: 120,
            height: 24,
          })
        ),

      // P&L
      h(
        'div',
        {
          className: 'holdings-canonical-pnl-panel',
          'data-testid': `holding-pnl-hero-${holding.code}`,
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: isMobileCanonicalCapture ? 17 : isCompact ? 17 : 18,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 700,
            color: !hasPnl ? C.textMute : pnl >= 0 ? C.cta : C.negative,
            fontFamily: 'var(--font-num)',
            background: 'transparent',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 0,
            padding: 0,
            textAlign: 'right',
            border: 'none',
          },
        },
        h(
          'div',
          {
            className: 'holdings-canonical-pnl-hero',
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: 0,
            },
          },
          hasPnl
            ? [
                h('span', { key: 'sign' }, roundedPnl >= 0 ? '+' : '−'),
                h(
                  'span',
                  {
                    key: 'currency',
                    className: 'sym',
                    style: {
                      // eslint-disable-next-line codebase-rules/no-style-typography -- 05-05 holdings spec
                      fontSize: '0.7em',
                      verticalAlign: '0.1em',
                      opacity: 0.55,
                      marginRight: '0.05em',
                    },
                  },
                  '$'
                ),
                h('span', { key: 'amount' }, Math.abs(roundedPnl).toLocaleString()),
              ]
            : h('span', null, '—')
        ),
        h(
          'div',
          isCompact
            ? {
                className: 'holdings-canonical-pnl-percent',
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: isMobileCanonicalCapture ? 10 : 11,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontWeight: 500,
                  fontFamily: 'var(--font-num)',
                  marginTop: 2,
                },
              }
            : {
                className: 'holdings-canonical-pnl-percent',
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 12,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontWeight: 500,
                  fontFamily: 'var(--font-num)',
                  marginTop: 6,
                },
              },
          hasPct
            ? formatHoldingDisplayValue(pct, (value) => {
                const roundedPct = roundForSignedDisplay(value, 2) ?? 0
                return `${roundedPct >= 0 ? '+' : ''}${roundedPct.toFixed(2)}%`
              })
            : '—'
        ),
        isCompact &&
          h(
            'div',
            {
              className: 'row-spark-mobile',
              style: {
                display: 'flex',
                justifyContent: 'flex-end',
                marginTop: 6,
              },
            },
            h(HoldingSparkline, {
              history: sparklineHistory,
              color: barColor,
              width: 64,
              height: 16,
            })
          ),
        null
      ),

      h(
        'div',
        {
          className: 'holdings-canonical-row-actions',
          style: {
            display: 'flex',
            alignItems: 'center',
            justifySelf: 'end',
            gap: 6,
          },
        },
        h(
          'span',
          {
            className: 'holdings-canonical-row-chevron',
            'aria-hidden': 'true',
            style: {
              width: isCompact ? 24 : 40,
              minWidth: isCompact ? 24 : 40,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
            },
          },
          '›'
        )
      )
    ),

    // Expanded details — grid-template-rows 0fr→1fr smooth open/close.
    // Heavy subtree mounts on first expand and stays mounted; subsequent
    // toggles only animate the wrapper height. `inert` on collapsed state
    // removes the still-rendered tree from focus / SR / pointer (Codex
    // Round 1 #3+#4 a11y + perf).
    h(
      'div',
      {
        className: 'holding-acc',
        'data-expanded': expanded ? 'true' : 'false',
        'aria-hidden': expanded ? 'false' : 'true',
        inert: expanded ? undefined : '',
      },
      // 2026-06-10 user dogfood bug ("打開又收起來後都會有跑版"): when
      // collapsed, the `.holding-acc-inner` container's own vertical
      // padding (8px top + 18-28px bottom) was leaking through into the
      // visible gap between rows. CSS `overflow: hidden` only clips
      // CHILD content; the element's own padding-box is rendered, so even
      // with grid-template-rows 0fr the padding kept ~36px of empty space
      // (plus a glimpse of the unmounted detail's labels during the
      // transition).
      //
      // Per Qwen R0 consensus, wrap the padded subtree in an inner
      // wrapper. The outer `.holding-acc-inner` keeps `overflow: hidden`
      // + `min-height: 0` so the grid track can fully collapse to zero,
      // while the inner `.holding-acc-padding` carries the actual padding
      // and is clipped to nothing along with its contents when collapsed.
      h(
        'div',
        {
          className: 'holding-acc-inner',
        },
        h(
          'div',
          {
            className: 'holding-acc-padding',
            style: {
              background: alpha(C.surface, 'a0'),
              border: 'none',
              borderTop: 'none',
              borderBottom: expanded ? `1px solid ${alpha(C.ink, '10')}` : 'none',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 0,
              padding: isMobileCanonicalCapture
                ? '8px 0 18px 22px'
                : isCompact
                  ? '8px 4px 20px 56px'
                  : '8px 12px 28px 128px',
              marginBottom: 0,
            },
          },
          shouldRenderExpanded
            ? h(HoldingExpandedDetails, {
                holding,
                dossier,
                portfolioTotalValue,
                hasUnquotedHoldings,
                onOpenDetail,
                detailButtonRef,
                onUpdateTarget,
                onUpdateAlert,
                viewMode,
                readOnly,
              })
            : null
        )
      )
    )
  )
}

export function resolveDefaultExpandedCode(sortedHoldings = []) {
  return sortedHoldings[0]?.code || ''
}

/**
 * Holdings Table
 *
 * @param {{
 *   holdings?: any[],
 *   loading?: boolean,
 *   totalHoldingsCount?: number,
 *   hasActiveFilters?: boolean,
 *   onClearFilters?: () => void,
 *   dossierByCode?: Map<string, any>,
 *   expandedStock?: string | null,
 *   setExpandedStock?: (code: string | null) => void,
 *   onOpenDetail?: (code: string) => void,
 *   onUpdateTarget?: (code: string, target: number | null) => void,
 *   onUpdateAlert?: (code: string, alert: string) => void,
 *   staleStatus?: string,
 *   sortBy?: string,
 *   sortDir?: string,
 *   dailyReport?: Record<string, any> | null,
 *   metricMode?: string,
 *   portfolioId?: string,
 *   portfolioTotalValue?: number,
 *   hasUnquotedHoldings?: boolean,
 *   allQuotesStale?: boolean,
 *   viewMode?: string,
 *   readOnly?: boolean,
 *   onAddHoldings?: ((holdings: any[]) => void) | null,
 *   registerDetailTriggerRef?: (code: string) => (node: any) => void,
 *   exRightsView?: any,
 * }} props
 */
export function HoldingsTable({
  holdings = [],
  loading = false,
  totalHoldingsCount = 0,
  hasActiveFilters = false,
  onClearFilters = () => {},
  dossierByCode = new Map(),
  expandedStock = null,
  setExpandedStock = () => {},
  onOpenDetail = () => {},
  onUpdateTarget = () => {},
  onUpdateAlert = () => {},
  staleStatus = 'fresh',
  sortBy = 'code',
  sortDir = 'asc',
  dailyReport = null,
  metricMode = 'cumulative',
  portfolioId: _portfolioId = 'me',
  portfolioTotalValue = 0,
  hasUnquotedHoldings = undefined,
  exRightsView = null,
  allQuotesStale = false,
  viewMode = 'retail',
  readOnly = false,
  onAddHoldings = null,
  registerDetailTriggerRef = () => () => {},
}) {
  const isMobile = useIsMobile()
  const resolvedHasUnquotedHoldings =
    hasUnquotedHoldings ??
    (Array.isArray(holdings) &&
      holdings.some((item) => isMissingPriceLike(item) || !hasDayQuote(item)))
  const [expansionTouched, setExpansionTouched] = useState(false)
  const priceHistoryRequestRef = useRef(new Set())
  const mountedRef = useRef(true)
  const effectiveExpandedCodeRef = useRef('')
  const [remotePriceHistoryByCode, setRemotePriceHistoryByCode] = useState({})
  const metricByCode = useMemo(() => {
    const next = new Map()
    for (const holding of Array.isArray(holdings) ? holdings : []) {
      const metric = resolveSafeHoldingGlanceMetric(holding, dailyReport, metricMode)
      const code = metric?.code || normalizeHoldingCode(holding?.code)
      if (code) next.set(code, metric)
    }
    return next
  }, [dailyReport, holdings, metricMode])

  const getRowMetric = (holding) =>
    metricByCode.get(normalizeHoldingCode(holding?.code)) ||
    resolveSafeHoldingGlanceMetric(holding, dailyReport, metricMode)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (import.meta.env?.MODE === 'test') return undefined
    if (!Array.isArray(holdings) || holdings.length === 0) return undefined

    const candidates = holdings
      .filter((holding) => shouldFetchPriceHistory(holding))
      .filter((holding) => {
        const code = String(holding?.code || '').trim()
        return code && !remotePriceHistoryByCode[code] && !priceHistoryRequestRef.current.has(code)
      })
      .slice(0, PRICE_HISTORY_FETCH_LIMIT)

    if (candidates.length === 0) return undefined

    for (const holding of candidates) {
      priceHistoryRequestRef.current.add(String(holding.code || '').trim())
    }

    async function loadPriceHistories() {
      const settled = await Promise.allSettled(
        candidates.map(async (holding) => {
          const code = String(holding.code || '').trim()
          const rows = await fetchCachedPriceHistory(code)
          return [code, normalizeFetchedPriceHistory(rows)]
        })
      )

      if (!mountedRef.current) return

      const nextEntries = /** @type {Array<[string, any[]]>} */ (
        settled
          .filter((result) => result.status === 'fulfilled')
          .map((result) => /** @type {PromiseFulfilledResult<[string, any[]]>} */ (result).value)
          .filter(([, rows]) => hasRenderableSparklineHistory(rows))
      )

      if (nextEntries.length === 0) return

      setRemotePriceHistoryByCode((current) => ({
        ...current,
        ...Object.fromEntries(nextEntries),
      }))
    }

    loadPriceHistories().catch(() => {
      /* price history is visual enrichment; row fallback remains available */
    })

    return undefined
  }, [holdings, remotePriceHistoryByCode])

  const toggleExpandedStock = (code) => {
    const nextCode = effectiveExpandedCodeRef.current === code ? null : code
    setExpansionTouched(true)
    setExpandedStock(nextCode)
  }

  const collapseAllRows = () => {
    setExpansionTouched(true)
    setExpandedStock(null)
  }

  const handleOpenDetail = (code) => {
    const normalizedCode = String(code || '').trim()
    if (!normalizedCode) return
    onOpenDetail(normalizedCode)
  }

  if (loading) {
    return h(
      Card,
      null,
      h(
        'div',
        {
          style: {
            ...lbl,
            marginBottom: 8,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
          },
        },
        '持股明細 · 載入中',
        h(StaleBadge, { status: staleStatus, title: 'holdings panel freshness' })
      ),
      h(Skeleton, { variant: 'row', count: 5 })
    )
  }

  if (!holdings || holdings.length === 0) {
    if (Number(totalHoldingsCount) > 0 || hasActiveFilters) {
      return h(HoldingsFilteredEmptyState, { hasActiveFilters, onClearFilters })
    }
    return h(EmptyState, { resource: 'holdings', onAction: onAddHoldings })
  }

  // Sort holdings
  const sorted = [...holdings].sort((a, b) => {
    let aVal, bVal
    const aMetric = getRowMetric(a)
    const bMetric = getRowMetric(b)
    switch (sortBy) {
      case 'code':
        aVal = a.code
        bVal = b.code
        break
      case 'value':
        aVal = getHoldingDisplayMetric(a).value
        bVal = getHoldingDisplayMetric(b).value
        break
      case 'pnl':
        aVal = getMetricNumber(aMetric, 'pnl')
        bVal = getMetricNumber(bMetric, 'pnl')
        break
      case 'pnlAbs':
        aVal = getMetricNumber(aMetric, 'pnl')
        bVal = getMetricNumber(bMetric, 'pnl')
        aVal = aVal == null ? null : Math.abs(aVal)
        bVal = bVal == null ? null : Math.abs(bVal)
        break
      case 'pct':
        aVal = getMetricNumber(aMetric, 'pct')
        bVal = getMetricNumber(bMetric, 'pct')
        break
      default:
        aVal = a.code
        bVal = b.code
    }
    const shouldCompareAsNumber = sortBy !== 'code'
    const aNum = toNullableNumber(aVal)
    const bNum = toNullableNumber(bVal)
    const aHasNum = shouldCompareAsNumber && aNum != null
    const bHasNum = shouldCompareAsNumber && bNum != null
    if (shouldCompareAsNumber && (aHasNum || bHasNum)) {
      if (aHasNum !== bHasNum) return aHasNum ? -1 : 1
      if (aNum === bNum) {
        return String(a.code || '').localeCompare(String(b.code || ''), 'zh-Hant')
      }
      return sortDir === 'asc' ? aNum - bNum : bNum - aNum
    }
    if (shouldCompareAsNumber) {
      return String(a.code || '').localeCompare(String(b.code || ''), 'zh-Hant')
    }
    if (sortDir === 'asc') {
      return aVal < bVal ? -1 : aVal > bVal ? 1 : 0
    }
    return aVal > bVal ? -1 : aVal < bVal ? 1 : 0
  })
  const canonicalDefaultExpandedCode = resolveDefaultExpandedCode(sorted)
  const effectiveExpandedCode = expansionTouched
    ? expandedStock || ''
    : expandedStock || canonicalDefaultExpandedCode
  effectiveExpandedCodeRef.current = effectiveExpandedCode
  const totalCount = Number(totalHoldingsCount) > 0 ? Number(totalHoldingsCount) : holdings.length
  const renderCanonicalFooter = () =>
    h(
      'div',
      {
        'data-testid': 'holdings-canonical-footer',
        className: 'holdings-canonical-footer',
        style: {
          marginTop: 32,
          display: 'flex',
          flexDirection: isMobile ? 'column' : 'row',
          justifyContent: 'space-between',
          alignItems: isMobile ? 'stretch' : 'center',
          flexWrap: 'wrap',
          gap: 16,
        },
      },
      h('div', { className: 'caps' }, `顯示 ${sorted.length} / ${totalCount} 檔`),
      h(
        'button',
        {
          type: 'button',
          className: 'btn ghost',
          onClick: collapseAllRows,
          style: {
            width: isMobile ? '100%' : undefined,
          },
        },
        '全部摺疊'
      )
    )

  // B-019 R2 (Codex R1 P1 #1): a single `showHoldingsRows` derive
  // shared by row rendering AND `HoldingDetailPane.open`, so a URL
  // deep-link `?stock=2330` cannot bypass the row removal by
  // opening the drawer behind the aggregate panel.
  const showHoldingsRows = isViewModeEnabled('showHoldingsRows', viewMode)

  if (isMobile) {
    const renderMobileHoldingRow = (holding, index) =>
      h(HoldingRow, {
        key: holding.code,
        holding,
        rowTone: index % 2 === 0 ? 'paper' : 'alt',
        dossier: dossierByCode.get(holding.code) || null,
        expanded: effectiveExpandedCode === holding.code,
        onToggle: () => toggleExpandedStock(holding.code),
        onOpenDetail: () => handleOpenDetail(holding.code),
        onUpdateTarget,
        onUpdateAlert,
        portfolioTotalValue,
        hasUnquotedHoldings: resolvedHasUnquotedHoldings,
        allQuotesStale,
        viewMode,
        readOnly,
        detailButtonRef: registerDetailTriggerRef(holding.code),
        rowIndex: index,
        priceHistory: getHoldingSparklineHistory(holding, remotePriceHistoryByCode),
        metric: getRowMetric(holding),
        exRightsBadge: exRightsView?.rowBadgeByCode?.get(String(holding.code || '').trim()) || '',
      })

    return h(
      Card,
      {
        className: 'editorial-holdings-table-card',
        style: {
          background: 'transparent',
          border: 'none',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: 0,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          boxShadow: 'none',
          padding: 0,
        },
      },
      h('style', null, HOLDINGS_TABLE_RUNTIME_STYLE),
      staleStatus !== 'fresh' &&
        h(
          'div',
          {
            style: {
              ...lbl,
              marginBottom: 8,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
            },
          },
          h(StaleBadge, { status: staleStatus, title: 'holdings panel freshness' })
        ),
      h(
        'div',
        {
          'data-testid': 'holdings-mobile-row-list',
          style: {
            display: 'grid',
            gap: 0,
            borderTop: `1px solid ${alpha(C.ink, '10')}`,
          },
        },
        // B-019 (full-sweep 2026-05-25): insider-compressed mode
        // replaces per-stock rows with the aggregate-only panel.
        // Pre-B-019 the mobile insider view still rendered every
        // row, leaking individual position visibility on a
        // compliance-sensitive surface.
        showHoldingsRows
          ? sorted.map(renderMobileHoldingRow)
          : h(HoldingsAggregateOnlyPanel, { holdings: sorted, dailyReport, metricMode })
      ),
      renderCanonicalFooter()
    )
  }

  return h(
    Card,
    {
      className: 'editorial-holdings-table-card',
      style: {
        background: 'transparent',
        border: 'none',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        borderRadius: 0,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        boxShadow: 'none',
        padding: 0,
      },
    },
    h('style', null, HOLDINGS_TABLE_RUNTIME_STYLE),
    // Rows
    h(
      'div',
      {
        style: {
          borderTop: `1px solid ${alpha(C.ink, '12')}`,
        },
      },
      // B-019 (full-sweep 2026-05-25): desktop insider-compressed
      // mode also replaces per-stock rows with the aggregate-only
      // panel. Mirror of the mobile branch above.
      showHoldingsRows
        ? sorted.map((holding, index) =>
            h(HoldingRow, {
              key: holding.code,
              holding,
              rowTone: index % 2 === 0 ? 'paper' : 'alt',
              dossier: dossierByCode.get(holding.code) || null,
              expanded: effectiveExpandedCode === holding.code,
              onToggle: () => toggleExpandedStock(holding.code),
              onOpenDetail: () => handleOpenDetail(holding.code),
              onUpdateTarget,
              onUpdateAlert,
              portfolioTotalValue,
              hasUnquotedHoldings: resolvedHasUnquotedHoldings,
              allQuotesStale,
              viewMode,
              readOnly,
              detailButtonRef: registerDetailTriggerRef(holding.code),
              rowIndex: index,
              priceHistory: getHoldingSparklineHistory(holding, remotePriceHistoryByCode),
              metric: getRowMetric(holding),
              exRightsBadge:
                exRightsView?.rowBadgeByCode?.get(String(holding.code || '').trim()) || '',
            })
          )
        : h(HoldingsAggregateOnlyPanel, { holdings: sorted, dailyReport, metricMode })
    ),
    renderCanonicalFooter()
  )
}
