import { createElement as h } from 'react'
import { AsOfLabel, Button, Card, StaleBadge } from '../common/index.js'
import { C, alpha } from '../../theme.js'
import { calculateAnnualizedReturnFromHoldings } from '../../lib/portfolioMetrics.js'
import { filterActiveTradeLog } from '../../lib/tradeUndoLogic.js'
import { admitHoldingsPriceIndex } from '../../lib/holdingsPriceIndexAdmission.js'
import {
  isHpiCalendarDate,
  resolveHoldingsPriceIndexDisclosures,
} from '../../lib/holdingsPriceIndexDisclosures.js'
import { roundForSignedDisplay } from '../../lib/numericUtils.js'

function formatPercent(value, { sign = true } = {}) {
  if (typeof value !== 'number' || Number.isNaN(value)) return '—'
  const pct = roundForSignedDisplay(value * 100, 1) ?? 0
  const prefix = sign && pct > 0 ? '+' : ''
  return `${prefix}${pct.toFixed(1)}%`
}

function flattenPortfolioHoldings(portfolios = []) {
  return (Array.isArray(portfolios) ? portfolios : []).flatMap((portfolio) =>
    Array.isArray(portfolio?.holdings) ? portfolio.holdings : []
  )
}

function returnVariant(pct) {
  return pct > 0 ? 'up' : pct < 0 ? 'down' : 'neutral'
}

// XIRR is displayed only when the dated trade ledger can be replayed from zero and
// exactly reconciles to the current quantities. The basis is money-weighted trade
// cash flow + terminal market value; dividends absent from the ledger are not included.
function buildAnnualizedCard(holdings, tradeLog, portfolioCount) {
  if (portfolioCount !== 1) {
    return {
      label: '年化報酬',
      value: 'N/A',
      variant: 'neutral',
      tooltip: '多投資組合模式目前只有作用中組合的交易簿，無法完整重播整本現金流。',
      disabled: true,
    }
  }
  const result = calculateAnnualizedReturnFromHoldings(holdings, {
    tradeLog: filterActiveTradeLog(tradeLog),
  })
  if (result.status !== 'ok' || !Number.isFinite(result.annualizedReturn)) {
    const reason = {
      trade_log_missing: '缺少交易現金流',
      trade_log_invalid: '交易現金流格式不完整',
      trade_log_incomplete: '交易簿無法重播成目前持倉',
      trade_cash_flow_incomplete: '交易手續費或交易稅未完整記錄',
      valuation_incomplete: '目前持倉尚未全部完成定價',
      holding_invalid: '目前持倉資料不完整',
    }[result.reason]
    return {
      label: '年化報酬',
      value: 'N/A',
      variant: 'neutral',
      tooltip: `${reason || '交易現金流不足，無法求得唯一 XIRR'}；不使用 oldest-lot CAGR 代算。`,
      disabled: true,
    }
  }

  return {
    label: '年化報酬',
    value: formatPercent(result.annualizedReturn),
    variant: returnVariant(result.annualizedReturn),
    tooltip: `XIRR（金額加權）· ${result.cashFlowCount} 筆日期現金流 · 買賣（含逐筆明示手續費／稅）與期末市值口徑。未記錄於交易簿的股利／配息不包含在內。`,
    disabled: false,
  }
}

// OVERVIEW 契約 4（HPI decision §1.1／§1.3／§4、v32、v33）: the card reads the shared
// `useHoldingsPriceIndex(activePortfolioId)` state; it never picks its own portfolio or fetches
// /api/portfolio-mdd. vsBenchmark being unavailable does not affect it.
const DRAWDOWN_LABEL = '持股價格回撤'
const READ_FAILED_COPY = '暫時讀不到持股價格指數。'
const UNCONFIRMED_COPY = '目前無法確認這筆持股價格指數，暫停顯示。'
// §3.4 daily rejection reasons (api/_lib/holdings-price-index-record.js REJECTION_REASONS)
export const HPI_DAILY_REJECTION_REASONS = Object.freeze([
  'holdings_missing',
  'evidence_superseded',
  'price_snapshot_missing',
  'price_snapshot_superseded',
  'instrument_identity_uncertified',
  'no_eligible_holdings',
  'price_evidence_incomplete',
  'price_period_mismatch',
  'corporate_action_uncertified',
  'index_underflow',
])

function isCount(value) {
  return Number.isInteger(value) && value >= 0
}

function formatDrawdownPct(value) {
  const rounded = roundForSignedDisplay(value, 1)
  if (rounded == null) return null
  return `${rounded.toFixed(1)}%`
}

function drawdownStatusCard(value, line, extra = {}) {
  return {
    label: DRAWDOWN_LABEL,
    value,
    variant: 'neutral',
    tooltipLines: line ? [line] : [],
    disabled: true,
    ...extra,
  }
}

// link: the step used the previous economic date's holdings (§1.2 H_{t−1}); seed (previousDate
// strictly null): no step yet. A missing (undefined) field or an invalid date prints nothing.
function coverageLine(data) {
  const coverage = data?.coverage
  if (!isCount(coverage?.eligibleCount) || !isCount(coverage?.heldCount)) return null
  const index = data?.index
  if (!index) return null
  const counts = `${coverage.eligibleCount}／${coverage.heldCount}`
  if (index.previousDate === null) return `指數起點納入 ${counts} 檔證券；尚無本段價格變動。`
  if (!isHpiCalendarDate(index.previousDate)) return null
  return `本段價格變動以前一交易日（${index.previousDate}）持有的 ${counts} 檔證券計算。`
}

function buildReadyDrawdownCard(data, disclosures) {
  const drawdown = data.drawdown
  const value = formatDrawdownPct(drawdown?.drawdownPct)
  const current = formatDrawdownPct(drawdown?.currentDrawdownPct)
  // a ready card must carry its own as-of caption and real peak／trough dates, or it is not shown
  if (
    value == null ||
    current == null ||
    !isHpiCalendarDate(data.asOf) ||
    !isHpiCalendarDate(drawdown?.peakDate) ||
    !isHpiCalendarDate(drawdown?.troughDate)
  ) {
    return drawdownStatusCard('暫不可用', UNCONFIRMED_COPY)
  }
  const coverage = coverageLine(data)
  return {
    label: DRAWDOWN_LABEL,
    value,
    variant: 'neutral',
    caption: h(AsOfLabel, { resolvedTradingDay: data.asOf }),
    tooltipLines: [
      `高點 ${drawdown.peakDate} → 低點 ${drawdown.troughDate}`,
      `目前距高點 ${current}`,
      ...disclosures.map((line) => line.text),
      ...(coverage ? [coverage] : []),
    ],
    disabled: false,
  }
}

function buildHoldingsPriceDrawdownCard(state) {
  const status = state?.status
  if (status === 'idle' || status === 'loading') {
    return drawdownStatusCard('—', null, { busy: true, disabled: false })
  }
  if (status === 'error') {
    return drawdownStatusCard('暫不可用', READ_FAILED_COPY, {
      disabled: false,
      actionLabel: '再試一次',
      onAction: state.retry,
    })
  }
  const data = state?.data
  if (status === 'unavailable') {
    const reason = data?.reason
    if (reason === 'head_missing')
      return drawdownStatusCard('暫不可用', '目前沒有可顯示的持股價格指數。')
    if (reason === 'stale_pending') {
      return drawdownStatusCard('暫停顯示', '持股價格指數正在重新核對，完成前暫停顯示。')
    }
    if (reason === 'storage_unavailable') return drawdownStatusCard('暫不可用', READ_FAILED_COPY)
    if (reason === 'portfolio_not_scoped') {
      return drawdownStatusCard('不適用', '這個組合未納入持股價格指數。')
    }
    if (HPI_DAILY_REJECTION_REASONS.includes(reason)) {
      return drawdownStatusCard('暫停顯示', '最新一筆持股價格記錄未通過核對，暫停顯示。')
    }
    return drawdownStatusCard('暫不可用', UNCONFIRMED_COPY)
  }
  if (status !== 'ready') return drawdownStatusCard('暫不可用', UNCONFIRMED_COPY)

  const admission = admitHoldingsPriceIndex(state).drawdown
  if (!admission.admitted) {
    if (
      admission.reason === 'layer_unavailable' &&
      data?.drawdown?.reason === 'insufficient_history'
    ) {
      return drawdownStatusCard('累積中', '這段持股價格記錄尚不足 7 筆、6 段連續變動，暫不計算。')
    }
    return drawdownStatusCard('暫不可用', UNCONFIRMED_COPY)
  }
  const disclosures = resolveHoldingsPriceIndexDisclosures(data)
  if (!disclosures) return drawdownStatusCard('暫不可用', UNCONFIRMED_COPY)
  return buildReadyDrawdownCard(data, disclosures)
}

function KpiCard({
  label,
  value,
  variant = 'neutral',
  tooltip = '',
  tooltipLines = null,
  caption = null,
  disabled = false,
  busy = false,
  loading = false,
  actionLabel = '',
  onAction = null,
  badges = [],
}) {
  const valueColor = {
    up: C.text,
    down: 'var(--down)',
    warning: C.textSec,
    neutral: C.textSec,
  }[variant]

  return h(
    Card,
    {
      title: tooltipLines ? tooltipLines.join('\n') : tooltip,
      'aria-disabled': disabled,
      'aria-busy': busy || undefined,
      'data-kpi-label': label,
      style: {
        background: alpha(C.raised, 'f8'),
        border: `1px solid ${alpha(C.ink, disabled ? '24' : '40')}`,
        padding: '16px 16px',
        minHeight: 126,
        opacity: disabled ? 0.82 : 1,
      },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          gap: 16,
          height: '100%',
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
              fontSize: 12,
              color: C.textMute,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              letterSpacing: '0.12em',
              textTransform: 'uppercase',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontWeight: 600,
              marginBottom: 8,
            },
          },
          label
        ),
        loading
          ? h(
              'div',
              {
                'aria-label': `${label}-loading`,
                style: {
                  display: 'grid',
                  gap: 8,
                },
              },
              h('div', {
                style: {
                  width: '72%',
                  height: 18,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  borderRadius: 8,
                  background: alpha(C.ink, '18'),
                  backgroundSize: '200% 100%',
                  animation: 'overview-kpi-skeleton 1.4s ease-in-out infinite',
                },
              }),
              h('div', {
                style: {
                  width: '44%',
                  height: 12,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  borderRadius: 8,
                  background: alpha(C.ink, '12'),
                  backgroundSize: '200% 100%',
                  animation: 'overview-kpi-skeleton 1.4s ease-in-out infinite',
                },
              })
            )
          : h(
              'div',
              {
                className: 'tn',
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 'clamp(28px, 4vw, 36px)',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  lineHeight: 1,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontWeight: 600,
                  color: valueColor,
                  fontFamily: 'var(--font-num)',
                },
              },
              value
            ),
        caption
          ? h(
              'div',
              {
                className: 'kpi-card__caption',
                style: {
                  marginTop: 8,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=hpi-6a reason=kpi-caption-matches-label
                  fontSize: 12,
                  color: C.textMute,
                },
              },
              caption
            )
          : null
      ),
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
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 11,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              lineHeight: 1.6,
              color: disabled ? C.textMute : C.textSec,
            },
          },
          // one readable text node per line (HPI disclosures must stay separate, OVERVIEW 契約 4)
          tooltipLines
            ? tooltipLines.map((line, index) =>
                h('div', { key: index, 'data-kpi-line': index }, line)
              )
            : tooltip
        ),
        ...badges.map((badge) =>
          h(StaleBadge, {
            key: badge.label,
            status: 'degraded',
            label: badge.label,
            title: badge.title,
            style: { justifySelf: 'start' },
          })
        ),
        actionLabel && typeof onAction === 'function'
          ? h(
              Button,
              {
                onClick: onAction,
                size: 'xs',
                color: 'blue',
                variant: 'ghost',
                style: { justifySelf: 'start' },
              },
              actionLabel
            )
          : null
      )
    )
  )
}

export function KpiCards({
  portfolios = [],
  tradeLog = [],
  historicalSeries = null,
  holdingsPriceIndexState = null,
}) {
  void historicalSeries

  const holdings = flattenPortfolioHoldings(portfolios)
  const cards = [
    buildAnnualizedCard(holdings, tradeLog, portfolios.length),
    buildHoldingsPriceDrawdownCard(holdingsPriceIndexState),
  ]

  return h(
    'div',
    {
      className: 'kpi-cards',
      'data-testid': 'overview-kpi-cards',
      style: {
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
        gap: 8,
        marginBottom: 8,
      },
    },
    h(
      'style',
      null,
      '@keyframes overview-kpi-skeleton { 0% { background-position: 100% 50%; } 100% { background-position: 0 50%; } }'
    ),
    cards.map((card) => h(KpiCard, { key: card.label, ...card }))
  )
}
