// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { roundForSignedDisplay } from '../../lib/numericUtils.js'
import { useIsMobile } from '../../hooks/useIsMobile.js'
import { AsOfLabel } from '../common'
import { formatLeftOutNote, quoteDayWord } from '../../lib/dayValuation.js'
import { holdingValueMeaning, recentHitMeaning } from '../../lib/dashboardMetricMeaning.js'

/** Contract 6: render a value and its limitation from one resolved state, without transitional zeroes. */
export function DashboardHeroMetrics({
  holdings,
  holdingsReadConfirmed,
  todayPnlReadConfirmed = holdingsReadConfirmed,
  tradeLog,
  weeklyHitRateDetails,
  attentionCount,
  todayTotalPnl,
  todayPnlHasUsableNumber,
  todayPnlDay = null,
  todayPnlLeftOutCount = 0,
}) {
  const isMobileFold = useIsMobile('(max-width: 600px)')
  const total = holdingValueMeaning(holdings, holdingsReadConfirmed, tradeLog)
  const recent = recentHitMeaning(weeklyHitRateDetails)
  const attention =
    holdingsReadConfirmed && Number.isFinite(attentionCount) && attentionCount >= 0
      ? Math.round(attentionCount)
      : null
  const pnl = todayPnlHasUsableNumber ? roundForSignedDisplay(todayTotalPnl, 0) : null
  const metric = (label, value, helper, testId, color = C.text, details = null) => ({
    label,
    value,
    helper,
    testId,
    color,
    details,
  })
  const recentDetails =
    weeklyHitRateDetails?.selectedRecordDays?.length > 0
      ? h(
          'div',
          {
            'data-testid': 'dashboard-recent-hit-period',
            className: 'text-xs',
            style: { marginTop: 8 },
          },
          `最近 ${weeklyHitRateDetails.consideredEntries} 個紀錄日`,
          h(AsOfLabel, { resolvedTradingDay: weeklyHitRateDetails.resolvedTradingDay }),
          h(
            'details',
            null,
            h(
              'summary',
              {
                'data-testid': 'dashboard-recent-hit-details-toggle',
                style: { minHeight: 44, display: 'flex', alignItems: 'center', cursor: 'pointer' },
              },
              '命中率詳情'
            ),
            `${weeklyHitRateDetails.periodStart} ～ ${weeklyHitRateDetails.periodEnd}；可評分 ${weeklyHitRateDetails.scoredEntries} 日。逐日命中率等權平均；摘要日缺逐項核對。`,
            h(
              'ol',
              null,
              weeklyHitRateDetails.selectedRecordDays.map((day) => h('li', { key: day }, day))
            )
          )
        )
      : null
  const heroMetrics = [
    metric(
      pnl == null ? '今日損益' : `${quoteDayWord(todayPnlDay, '今日')}損益`,
      pnl == null
        ? '—'
        : `${pnl > 0 ? '+' : pnl < 0 ? '−' : ''}$${Math.abs(Math.round(pnl)).toLocaleString()}`,
      pnl == null
        ? todayPnlReadConfirmed
          ? '沒有數字，不代表沒有變動'
          : '目前無法確認這格的數字，先別據此判斷。'
        : formatLeftOutNote(todayPnlLeftOutCount) || '沒賣掉的也算，數字是估的',
      'dashboard-today-pnl-metric',
      pnl == null ? C.textMute : pnl > 0 ? C.cta : pnl < 0 ? C.down : C.text
    ),
    metric(
      '持倉總值',
      total.value == null ? '—' : Math.round(total.value).toLocaleString(),
      total.helper,
      'dashboard-total-assets-value',
      total.value == null ? C.textMute : C.text
    ),
    metric(
      '近期命中',
      recent.value == null ? '—' : `${Math.round(recent.value)}%`,
      recent.helper,
      'dashboard-weekly-hit-rate-value',
      recent.value == null ? C.textMute : C.text,
      recentDetails
    ),
    metric(
      '待處理',
      attention == null ? '—' : String(attention),
      attention == null
        ? '目前無法確認待處理的數量。'
        : attention > 0
          ? '今天先看這裡。'
          : '零不代表沒有風險；價格或成本不全時，也判不了虧損。',
      'dashboard-attention-count-value',
      attention == null ? C.textMute : attention > 0 ? C.cta : C.text
    ),
  ]
  return h(
    'div',
    {
      className: 'fade-up delay-4',
      style: {
        display: 'grid',
        // v3 UI-UX-SPEC §3.1 4-DCell grid (今日損益 / 持倉總值 /
        // 本週命中 / 待處理). Codex PR-E R1 #1 flagged that a hard
        // `repeat(4, ...)` crushed the clamp(34-48px) numbers under
        // `nowrap` at narrow desktop. R2 swaps in `auto-fit +
        // minmax(200px, 1fr)`. Codex R2 verified the actual breakpoint
        // distribution under shell padding `clamp(28-64px)` + gap
        // `clamp(28-64px)`:
        //   • 601-713px: 2 cols
        //   • 714-985px: 3 cols (ragged 4th row, but no crush)
        //   • ≥986px:    4 cols
        // The 3-col middle band is intentional — the spec's "4 大
        // 儀表" presents as 4 wide-screen, gracefully degrading on
        // narrow desktops. A hard 2/4 toggle would require explicit
        // media queries + tighter gap budget; deferred.
        gridTemplateColumns: isMobileFold ? '1fr' : 'repeat(auto-fit, minmax(200px, 1fr))',
        gap: isMobileFold ? 20 : 'clamp(28px, 4vw, 64px)',
        borderTop: `1px solid ${alpha(C.ink, '14')}`,
        paddingTop: isMobileFold ? 24 : 36,
      },
    },
    heroMetrics.map((metric) =>
      h(
        'div',
        {
          key: metric.label,
          className: 'editorial-kpi-inline',
          style: {
            display: 'grid',
            alignContent: 'start',
            minHeight: isMobileFold ? 86 : 112,
          },
        },
        h('div', { className: 'caps' }, metric.label),
        h(
          'div',
          {
            'data-testid': metric.testId,
            className: 'num display-lg',
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: isMobileFold ? 28 : 'clamp(34px, 3.8vw, 48px)',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontWeight: 600,
              color: metric.color,
              marginTop: isMobileFold ? 12 : 18,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              lineHeight: 0.98,
              whiteSpace: 'nowrap',
            },
          },
          metric.value
        ),
        h(
          'div',
          {
            'data-testid': `${metric.testId}-helper`,
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 12,
              color: C.textSec,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              lineHeight: 1.65,
              marginTop: 14,
            },
          },
          metric.helper
        ),
        metric.details
      )
    )
  )
}
