import { createElement as h } from 'react'
import { displayPortfolioName } from '../../lib/portfolioDisplay.js'
import { formatPortfolioReturnPct, isUnpricedAggregate } from '../../lib/holdingDisplayMetrics.js'
import { formatLeftOutNote } from '../../lib/dayValuation.js'
import {
  aggregateOverviewTotals,
  formatDifferentQuoteDatesReason,
} from '../../lib/portfolioHeadlineEnvelope.js'
import { normalizeTradingDayKey } from '../../lib/datetime.js'
import {
  parseFormattedNumber,
  roundForSignedDisplay,
  toNullableNumber,
} from '../../lib/numericUtils.js'
import { useIsMobile } from '../../hooks/useIsMobile.js'
import { C, alpha } from '../../theme.js'
import {
  Card,
  Button,
  MetricCard,
  QuoteCoverageLine,
  Skeleton,
  SoftStateMessage,
  StaleBadge,
} from '../common'
import { EmptyState } from '../common/EmptyState.jsx'
import { STOCK_META } from '../../seedData.js'
import { ConcentrationDashboard } from './ConcentrationDashboard.jsx'
import { KpiCards } from './KpiCards.jsx'
import { PrincipleCards } from './PrincipleCards.jsx'
import { AsOfLabel, formatAsOfMonthDay } from '../common/AsOfLabel.jsx'

const lbl = {
  fontSize: 12,
  color: C.textMute,
  letterSpacing: '0.06em',
  fontWeight: 600,
  marginBottom: 4,
}

const ghostBtn = {
  borderRadius: C.radii.lg,
  padding: '4px 8px',
  fontSize: 11,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  transition: 'all 0.18s ease',
}

const pc = (p) => (p == null ? C.textMute : p >= 0 ? C.text : C.down)

function formatSignedWholeNumber(value, locale = undefined) {
  const number = toNullableNumber(value)
  if (number == null) return '-'
  const rounded = roundForSignedDisplay(number, 0) ?? 0
  return `${rounded >= 0 ? '+' : ''}${Math.round(rounded).toLocaleString(locale)}`
}

// 缺價→假損失 (family B): item.totalValue folds a missing-price leg's value in as 0 (producer sums
// `metric.value ?? 0`). An all-missing duplicate group summed to 0 and printed a fabricated
// 「合計市值 0」; a partial group silently understated. Show — when nothing is priced, and disclose
// the excluded count when only some are priced. Explicit finite-guard (no `Number(x) || 0`).
function formatDuplicateGroupValueText(item) {
  const missingPrice = Number.isFinite(item?.missingPriceCount) ? item.missingPriceCount : 0
  const invalidQty = Number.isFinite(item?.invalidQtyCount) ? item.invalidQtyCount : 0
  const value = toNullableNumber(item?.totalValue)
  if (value == null || (missingPrice > 0 && invalidQty === 0 && !(value > 0))) {
    return '合計市值 —'
  }
  const valueText = Math.round(value).toLocaleString()
  const omittedParts = []
  if (missingPrice > 0) omittedParts.push(`${missingPrice} 檔缺價未計入`)
  if (invalidQty > 0) omittedParts.push(`${invalidQty} 檔股數讀不到未計入`)
  return omittedParts.length > 0
    ? `合計已知市值 ${valueText}（${omittedParts.join('、')}）`
    : `合計市值 ${valueText}`
}

function resolvePendingEventsCount(portfolio) {
  const explicitCount = toNullableNumber(portfolio?.pendingEventsCount)
  if (explicitCount != null) return explicitCount

  if (Array.isArray(portfolio?.pendingEvents)) {
    return portfolio.pendingEvents.filter((event) => event?.recordType !== 'news').length
  }

  return toNullableNumber(portfolio?.pendingEvents) ?? 0
}

function flattenPortfolioHoldings(portfolios = []) {
  return (Array.isArray(portfolios) ? portfolios : []).flatMap((portfolio) =>
    Array.isArray(portfolio?.holdings) ? portfolio.holdings : []
  )
}

function formatTotalValue(value) {
  const number = toNullableNumber(value)
  return number == null ? '—' : Math.round(number).toLocaleString()
}

/** Coverage behind the cross-portfolio totals; null when a caller does not supply it. */
function sumQuoteCoverage(portfolios) {
  const rows = portfolios.filter((portfolio) => Number.isFinite(portfolio?.quotableCount))
  if (rows.length === 0) return null
  const uniqueDays = [
    ...new Set(
      rows
        .filter((portfolio) => (portfolio.quotedCount || 0) > 0 || portfolio.fallbackQuoteDay)
        .map((portfolio) => normalizeTradingDayKey(portfolio.quoteDay))
        .filter(Boolean)
    ),
  ]
  return {
    coveredCount: rows.reduce((sum, portfolio) => sum + (portfolio.quotedCount || 0), 0),
    expectedCount: rows.reduce((sum, portfolio) => sum + portfolio.quotableCount, 0),
    day:
      uniqueDays.length > 1
        ? null
        : uniqueDays[0] || rows.find((portfolio) => portfolio.quoteDay)?.quoteDay || null,
  }
}

function OverviewPanelSkeleton() {
  // B-020 split A (full-sweep 2026-05-25): loading copy migrated to
  // the shared `SoftStateMessage` primitive backed by `copyTokens`.
  // Pre-fix both labels were inline `'跨組合脈絡整理中'` /
  // `'組合摘要載入中'` literals.
  return h(
    'div',
    { 'data-testid': 'overview-panel-skeleton' },
    h(
      Card,
      { style: { marginBottom: 8, padding: '24px 16px' } },
      h(SoftStateMessage, {
        surface: 'overview',
        state: 'loading',
        testId: 'overview-panel-loading',
      }),
      h('div', { style: { height: 12 } }),
      h(Skeleton, { variant: 'text', count: 2 }),
      h('div', { style: { height: 16 } }),
      h(Skeleton, { variant: 'card', count: 2 })
    ),
    h(
      Card,
      { style: { marginBottom: 8, padding: '20px 16px' } },
      h(SoftStateMessage, {
        surface: 'overview',
        state: 'loading',
        testId: 'overview-panel-summary-loading',
      }),
      h('div', { style: { height: 12 } }),
      h(Skeleton, { variant: 'row', count: 3 })
    )
  )
}

/**
 * Overview Header
 */
export function OverviewHeader({
  portfolioCount,
  totalValue,
  totalPnl,
  pnlReason = null,
  quoteDates = [],
  // SWEEP-41: true when no portfolio has any priced value — overview total P&L is unknown, not 0.
  allUnpriced = false,
  missingCostCount = 0,
  invalidQtyCount = 0,
  quoteCoverage = null,
  watchlistCount = 0,
  missingTargetCount = 0,
  staleStatus = 'fresh',
  dashboardHeadline = null,
  resolvedTradingDay = null,
  asOfIsFallback = false,
  isIntraday = false,
  asOfUpdateAvailability = 'available',
  onExit,
}) {
  const isMobile = useIsMobile()
  const hasResolvedTradingDay = formatAsOfMonthDay(resolvedTradingDay) != null
  const showAsOfLabel =
    hasResolvedTradingDay || asOfUpdateAvailability === 'temporarily-unavailable'
  const headlineText = String(dashboardHeadline?.headline || '').trim()
  const headlineTone = String(dashboardHeadline?.tone || 'calm')
    .trim()
    .toLowerCase()
  const headlineColor =
    headlineTone === 'alert' ? C.text : headlineTone === 'watch' ? C.textSec : C.text
  // Week and month P&L need a daily series per portfolio (value, day P&L, cash flow). The client
  // has none, so there are no cells for them.
  const heroMetrics = [
    { label: '追蹤中', value: `${watchlistCount}` },
    { label: '需要補充', value: `${missingTargetCount}`, testId: 'overview-target-backlog-count' },
  ]

  return h(
    'div',
    null,
    h(
      Card,
      {
        style: {
          marginBottom: 8,
          padding: '24px 24px',
          background: alpha(C.card, 'f6'),
        },
      },
      h(
        'div',
        {
          style: {
            display: 'grid',
            gap: 16,
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              flexWrap: 'wrap',
            },
          },
          h(
            'div',
            null,
            h(
              'div',
              {
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 14,
                  color: C.textSec,
                  fontFamily: 'var(--font-headline)',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  letterSpacing: '0.18em',
                  marginBottom: 8,
                },
              },
              '投資組合'
            ),
            h(
              'div',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              { style: { fontSize: 12, color: C.textSec, lineHeight: 1.7 } },
              '跨組合檢視目前持倉、重複部位與待處理事件'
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
            showAsOfLabel
              ? h(
                  'span',
                  {
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    style: { fontSize: 11, color: C.textMute },
                  },
                  h(AsOfLabel, {
                    resolvedTradingDay,
                    isFallback: asOfIsFallback,
                    updateAvailability: asOfUpdateAvailability,
                  }),
                  isIntraday ? ' 盤中' : null
                )
              : null,
            h(StaleBadge, { status: staleStatus, title: 'overview panel freshness' }),
            h(
              'span',
              {
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 11,
                  color: C.textSec,
                  padding: '4px 8px',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  borderRadius: 8,
                  background: alpha(C.ink, '10'),
                  border: `1px solid ${C.borderStrong}`,
                },
              },
              '全部總覽'
            ),
            h(
              Button,
              {
                onClick: onExit,
                style: {
                  background: C.cardBlue,
                  color: C.textSec,
                  border: `1px solid ${alpha(C.ink, '2a')}`,
                  ...ghostBtn,
                },
              },
              '返回目前組合'
            )
          )
        ),
        headlineText &&
          h(
            'div',
            {
              'data-testid': 'overview-dashboard-headline',
              style: {
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 'clamp(28px, 4.4vw, 38px)',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontWeight: 700,
                color: headlineColor,
                fontFamily: 'var(--font-headline)',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                lineHeight: 1.14,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                letterSpacing: '-0.02em',
                maxWidth: '18ch',
              },
            },
            headlineText
          ),
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        h('div', { style: { ...lbl, fontSize: 14, marginBottom: 0 } }, '總資產'),
        h(
          'div',
          {
            className: 'tn',
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 'clamp(40px, 6vw, 56px)',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontWeight: 600,
              color: C.text,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              letterSpacing: '-0.02em',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              lineHeight: 1.02,
            },
          },
          formatTotalValue(totalValue)
        ),
        h(QuoteCoverageLine, {
          testId: 'overview-quote-coverage',
          coveredCount: quoteCoverage?.coveredCount,
          expectedCount: quoteCoverage?.expectedCount,
          resolvedTradingDay: quoteCoverage?.day,
          isFallback: asOfIsFallback,
          isIntraday,
        }),
        h(
          'div',
          {
            style: {
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
              gap: 8,
            },
          },
          heroMetrics.map((metric) =>
            h(MetricCard, {
              key: metric.label,
              label: metric.label,
              value: metric.value,
              tone: 'muted',
            })
          )
        )
      ),
      h(
        Card,
        { style: { marginBottom: 8, borderLeft: `3px solid ${alpha(C.ink, '40')}` } },
        h('div', { style: { ...lbl, color: C.textSec, marginBottom: 4 } }, '全部總覽'),
        h(
          'div',
          {
            'data-testid': 'overview-summary-metrics-grid',
            style: {
              display: 'grid',
              gridTemplateColumns: isMobile ? 'minmax(0, 1fr)' : '1fr 1fr 1fr',
              gap: 4,
            },
          },
          h(MetricCard, {
            label: '組合數',
            value: portfolioCount,
            tone: 'muted',
          }),
          h(MetricCard, {
            label: '總市值',
            value: formatTotalValue(totalValue),
            tone: 'info',
          }),
          h(MetricCard, {
            label: '總損益',
            value:
              allUnpriced || totalPnl == null || pnlReason === 'different-dates'
                ? '—'
                : formatSignedWholeNumber(totalPnl),
            tone:
              allUnpriced || totalPnl == null || pnlReason === 'different-dates'
                ? 'muted'
                : totalPnl >= 0
                  ? 'up'
                  : 'down',
          })
        ),
        pnlReason === 'different-dates'
          ? h(
              'div',
              {
                'data-testid': 'overview-different-dates-note',
                className: 'text-xs',
                style: { color: C.textMute, marginTop: 4 },
              },
              formatDifferentQuoteDatesReason(quoteDates)
            )
          : null,
        missingCostCount > 0
          ? h(
              'div',
              {
                'data-testid': 'overview-missing-cost-note',
                className: 'text-xs',
                style: { color: C.textMute, marginTop: 4 },
              },
              `總損益不含 ${missingCostCount} 檔缺成本`
            )
          : null,
        invalidQtyCount > 0
          ? h(
              'div',
              {
                'data-testid': 'overview-invalid-qty-note',
                className: 'text-xs',
                style: { color: C.textMute, marginTop: 4 },
              },
              `總損益不含 ${invalidQtyCount} 檔股數讀不到`
            )
          : null,
        h(
          'div',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          { style: { fontSize: 12, color: C.textMute, marginTop: 8, lineHeight: 1.7 } },
          '這裡只做彙總，不會修改任何組合資料。'
        )
      )
    )
  )
}

/**
 * Portfolio Summary List
 */
export function PortfolioSummaryList({ portfolios, activePortfolioId, onSwitch }) {
  return h(
    Card,
    { style: { marginBottom: 8 } },
    h('div', { style: lbl }, '組合摘要'),
    h(
      'div',
      { style: { display: 'grid', gap: 8 } },
      portfolios.map((portfolio) => {
        const noteSummary = [
          portfolio.notes?.riskProfile,
          portfolio.notes?.preferences,
          portfolio.notes?.customNotes,
        ]
          .filter(Boolean)
          .join(' · ')
        // SWEEP-41: all-unpriced portfolio P&L is unknown — render — and muted, not a fake +0.
        const rowUnpriced = isUnpricedAggregate(portfolio)
        const rowPnlUnknown = rowUnpriced || portfolio.totalPnl == null
        const leftOutNote = formatLeftOutNote(portfolio.missingPriceCount)
        const rowPnlColor = rowPnlUnknown ? C.textMute : pc(portfolio.totalPnl)

        return h(
          'div',
          {
            key: portfolio.id,
            style: {
              background: portfolio.id === activePortfolioId ? C.subtleElev : C.subtle,
              border: `1px solid ${portfolio.id === activePortfolioId ? C.borderStrong : C.border}`,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 8,
              padding: '8px 12px',
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                gap: 8,
                flexWrap: 'wrap',
              },
            },
            h(
              'div',
              null,
              h(
                'div',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                { style: { fontSize: 12, fontWeight: 600, color: C.text } },
                displayPortfolioName(portfolio),
                portfolio.id === 'me' &&
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  h('span', { style: { fontSize: 11, color: C.textMute, marginLeft: 4 } }, '本人')
              ),
              h(
                'div',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                { style: { fontSize: 12, color: C.textMute, marginTop: 4 } },
                `${portfolio.holdingCount} 檔 · 待處理事件 ${resolvePendingEventsCount(portfolio)} 件 · 報酬 ${formatPortfolioReturnPct(portfolio)}`
              ),
              leftOutNote &&
                h(
                  'div',
                  {
                    'data-testid': `overview-left-out-${portfolio.id}`,
                    className: 'text-xs',
                    style: { color: C.textMute, marginTop: 4 },
                  },
                  leftOutNote
                ),
              (portfolio.missingCostCount || 0) > 0 &&
                h(
                  'div',
                  {
                    'data-testid': `overview-missing-cost-${portfolio.id}`,
                    className: 'text-xs',
                    style: { color: C.textMute, marginTop: 4 },
                  },
                  `損益不含 ${portfolio.missingCostCount} 檔缺成本`
                ),
              (portfolio.invalidQtyCount || 0) > 0 &&
                h(
                  'div',
                  {
                    'data-testid': `overview-invalid-qty-${portfolio.id}`,
                    className: 'text-xs',
                    style: { color: C.textMute, marginTop: 4 },
                  },
                  `損益不含 ${portfolio.invalidQtyCount} 檔股數讀不到`
                ),
              noteSummary &&
                h(
                  'div',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  { style: { fontSize: 12, color: C.textSec, marginTop: 4, lineHeight: 1.7 } },
                  noteSummary
                )
            ),
            h(
              'div',
              { style: { textAlign: 'right' } },
              h(
                'div',
                {
                  className: 'tn',
                  // SWEEP-41: all-unpriced portfolio P&L is unknown, not 0 — show — (and don't
                  // contradict the 報酬 — already rendered on the same row).
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  style: { fontSize: 16, fontWeight: 700, color: rowPnlColor },
                },
                rowPnlUnknown ? '—' : formatSignedWholeNumber(portfolio.totalPnl)
              ),
              h(
                Button,
                {
                  onClick: () => onSwitch(portfolio.id),
                  style: {
                    marginTop: 4,
                    background: C.cardBlue,
                    color: C.textSec,
                    border: `1px solid ${alpha(C.ink, '2a')}`,
                    ...ghostBtn,
                  },
                },
                '打開這組'
              )
            )
          )
        )
      })
    )
  )
}

/**
 * Duplicate Holdings Display
 */
export function DuplicateHoldings({ holdings }) {
  if (!holdings || holdings.length === 0) {
    return h(
      Card,
      { style: { marginBottom: 8 } },
      h('div', { style: lbl }, '重複持股'),
      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
      h('div', { style: { fontSize: 11, color: C.textMute } }, '目前沒有跨組合重複持有同一檔股票。')
    )
  }

  return h(
    Card,
    { style: { marginBottom: 8 } },
    h('div', { style: lbl }, '重複持股'),
    h(
      'div',
      { style: { display: 'grid', gap: 8 } },
      holdings.map((item) =>
        h(
          'div',
          {
            key: item.code,
            style: { paddingBottom: 8, borderBottom: `1px solid ${C.borderSub}` },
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
              null,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              h('span', { style: { fontSize: 12, color: C.text, fontWeight: 600 } }, item.name),
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              h('span', { style: { fontSize: 12, color: C.textMute, marginLeft: 4 } }, item.code)
            ),
            h(
              'span',
              {
                className: 'tn',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                style: { fontSize: 12, color: C.textSec },
              },
              formatDuplicateGroupValueText(item)
            )
          ),
          h(
            'div',
            { style: { display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 } },
            item.portfolios.map((portfolio, legIndex) =>
              h(
                'span',
                {
                  key: `${item.code}-${portfolio.id}-${legIndex}`,
                  style: {
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 11,
                    padding: '4px 8px',
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    borderRadius: 8,
                    background: C.subtle,
                    border: `1px solid ${C.border}`,
                    color: C.textSec,
                  },
                },
                // 2026-06-10 thousand-separator sweep (順帶修復): qty was raw
                // ("1000股" instead of "1,000 股") and pnl was rounded but
                // unseparated ("+10000" instead of "+10,000"). Both zh-TW.
                // 缺價→假損失 (family B): a holding missing-price IN THIS portfolio has pnl=null;
                // formatSignedWholeNumber(null) → Number(null)===0 is finite, so the formatter's
                // own guard misses it and renders '+0' — a fabricated flat P&L. Guard on the
                // entry's hasMissingPrice flag (parity with the :323/:422 sibling badges), so an
                // unpriced leg shows '—' not '+0'.
                `${displayPortfolioName(portfolio)} · ${(() => {
                  const qtyNum = parseFormattedNumber(portfolio.qty)
                  return qtyNum == null ? '股數讀不到' : `${qtyNum.toLocaleString('zh-TW')} 股`
                })()} · ${portfolio.hasMissingPrice || portfolio.hasInvalidQty ? '—' : formatSignedWholeNumber(portfolio.pnl, 'zh-TW')}`
              )
            )
          )
        )
      )
    )
  )
}

/**
 * Pending Items Display
 */
export function PendingItems({ items, onSwitch }) {
  if (!items || items.length === 0) {
    return h(
      Card,
      { style: { marginBottom: 8 } },
      h('div', { style: lbl }, '待處理事項'),
      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
      h('div', { style: { fontSize: 11, color: C.textMute } }, '目前所有組合都沒有待處理事件。')
    )
  }

  return h(
    Card,
    { style: { marginBottom: 8 } },
    h('div', { style: lbl }, '待處理事項'),
    h(
      'div',
      { style: { display: 'grid', gap: 8 } },
      items.slice(0, 16).map((item) =>
        h(
          'div',
          {
            key: `${item.portfolioId}-${item.id}`,
            style: {
              background: C.subtle,
              border: `1px solid ${C.border}`,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 8,
              padding: '8px 12px',
              minWidth: 0,
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                gap: 8,
                flexWrap: 'wrap',
                minWidth: 0,
              },
            },
            h(
              'div',
              { style: { flex: '1 1 220px', minWidth: 0, maxWidth: '100%' } },
              h(
                'div',
                {
                  style: {
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 11,
                    color: C.text,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontWeight: 600,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  },
                },
                item.title
              ),
              h(
                'div',
                {
                  style: {
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 12,
                    color: C.textMute,
                    marginTop: 4,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  },
                },
                `${displayPortfolioName({ displayName: item.portfolioName, id: item.portfolioId })} · ${item.date || '未排日期'} · 預測${item.pred === 'up' ? '看漲' : item.pred === 'down' ? '看跌' : '中性'}`
              ),
              item.predReason &&
                h(
                  'div',
                  {
                    style: {
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      fontSize: 12,
                      color: C.textSec,
                      marginTop: 4,
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      lineHeight: 1.7,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    },
                  },
                  item.predReason
                )
            ),
            h(
              Button,
              {
                onClick: () => onSwitch(item.portfolioId),
                style: {
                  background: C.cardBlue,
                  color: C.textSec,
                  border: `1px solid ${alpha(C.ink, '2a')}`,
                  ...ghostBtn,
                },
              },
              '去處理'
            )
          )
        )
      )
    )
  )
}

/**
 * Main Overview Panel
 */
export function OverviewPanel({
  portfolioCount,
  totalValue,
  totalPnl,
  pnlReason = null,
  quoteDates = [],
  portfolios,
  tradeLog = [],
  activePortfolioId,
  holdingsPriceIndexState = null,
  duplicateHoldings,
  pendingItems,
  watchlistCount,
  missingTargetCount,
  staleStatus = 'fresh',
  dashboardHeadline = null,
  resolvedTradingDay = null,
  asOfIsFallback = false,
  asOfUpdateAvailability = 'available',
  loading = false,
  onExit,
  onSwitch,
}) {
  if (loading) return h(OverviewPanelSkeleton)

  const portfolioList = Array.isArray(portfolios) ? portfolios : []
  // SWEEP-41: overview total P&L is unknown (not 0) when no portfolio has any priced value
  // but some hold unpriced positions.
  const overviewAllUnpriced =
    portfolioList.some((portfolio) => (portfolio?.missingPriceCount || 0) > 0) &&
    !(Number(totalValue) > 0)
  const overviewHoldings = flattenPortfolioHoldings(portfolioList)
  const aggregatedTotalValue = toNullableNumber(totalValue) ?? 0
  const isTrueEmptyOverview =
    portfolioList.length === 0 || (overviewHoldings.length === 0 && aggregatedTotalValue === 0)

  if (isTrueEmptyOverview) {
    return h(
      'div',
      { 'data-testid': 'overview-empty-state' },
      h(OverviewHeader, {
        portfolioCount: portfolioList.length,
        totalValue: aggregatedTotalValue,
        totalPnl: 0,
        watchlistCount,
        staleStatus,
        missingTargetCount,
        dashboardHeadline: null,
        resolvedTradingDay,
        asOfIsFallback,
        asOfUpdateAvailability,
        onExit,
      }),
      h(EmptyState, { resource: 'overview' }),
      // Keep audit surface even when empty — pendingItems / duplicateHoldings can still come
      // from cross-portfolio context (e.g. watchlist, broker imports). Hiding them entirely on
      // empty would lose information per Codex R31-R4 critique.
      Array.isArray(duplicateHoldings) && duplicateHoldings.length > 0
        ? h(DuplicateHoldings, { holdings: duplicateHoldings })
        : null,
      Array.isArray(pendingItems) && pendingItems.length > 0
        ? h(PendingItems, { items: pendingItems, onSwitch })
        : null
    )
  }
  const totalMissingCostCount = portfolioList.reduce(
    (sum, portfolio) => sum + (portfolio?.missingCostCount || 0),
    0
  )
  const totalInvalidQtyCount = portfolioList.reduce(
    (sum, portfolio) => sum + (portfolio?.invalidQtyCount || 0),
    0
  )
  const derivedTotals = aggregateOverviewTotals(
    portfolioList.map((portfolio) => {
      const isEmpty = Array.isArray(portfolio?.holdings)
        ? portfolio.holdings.length === 0
        : (portfolio?.holdingCount ?? 0) === 0
      const hasFallbackDay = Boolean(portfolio?.fallbackQuoteDay)
      const isUnquoted = !isEmpty && portfolio?.totalPnl == null && !hasFallbackDay
      return {
        quoteDay: portfolio?.quoteDay ?? null,
        money: portfolio?.totalPnl ?? null,
        isEmpty,
        isUnquoted,
        moneyComplete: portfolio?.totalPnl != null,
      }
    })
  )
  const effectivePnlReason = pnlReason ?? (derivedTotals.differentDates ? 'different-dates' : null)
  const effectiveQuoteDates =
    Array.isArray(quoteDates) && quoteDates.length > 0 ? quoteDates : derivedTotals.quoteDates
  const effectiveTotalPnl = effectivePnlReason === 'different-dates' ? null : totalPnl
  return h(
    'div',
    null,
    h(OverviewHeader, {
      portfolioCount,
      totalValue,
      totalPnl: effectiveTotalPnl,
      pnlReason: effectivePnlReason,
      quoteDates: effectiveQuoteDates,
      allUnpriced: overviewAllUnpriced,
      missingCostCount: totalMissingCostCount,
      invalidQtyCount: totalInvalidQtyCount,
      quoteCoverage: sumQuoteCoverage(portfolioList),
      watchlistCount,
      staleStatus,
      missingTargetCount,
      // only pending events or duplicate holdings (OVERVIEW LOCK contract 5); there is no fallback to the
      // retired compare strip, so a stale strip prop from any caller never reaches the DOM
      dashboardHeadline,
      resolvedTradingDay,
      asOfIsFallback,
      isIntraday: portfolioList.some((p) => p?.isIntraday),
      asOfUpdateAvailability,
      onExit,
    }),
    h(KpiCards, { portfolios: portfolioList, tradeLog, holdingsPriceIndexState }),
    h(ConcentrationDashboard, { holdings: overviewHoldings, stockMeta: STOCK_META }),
    h(PrincipleCards),
    h(PortfolioSummaryList, {
      portfolios: portfolioList,
      activePortfolioId,
      onSwitch,
    }),
    h(DuplicateHoldings, { holdings: duplicateHoldings }),
    h(PendingItems, { items: pendingItems, onSwitch })
  )
}
