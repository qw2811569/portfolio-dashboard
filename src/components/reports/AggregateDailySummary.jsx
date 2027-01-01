// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { Card } from '../common'
import { pc } from '../../lib/dailyReportHelpers.js'
import { roundDecimal, roundForSignedDisplay } from '../../lib/numericUtils.js'

const lbl = {
  fontSize: 12,
  color: C.textMute,
  letterSpacing: '0.06em',
  fontWeight: 600,
  marginBottom: 4,
}

function formatSignedRoundedLocale(value) {
  const rounded = roundForSignedDisplay(value, 0) ?? 0
  return `${rounded >= 0 ? '+' : ''}${rounded.toLocaleString()}`
}

/**
 * @param {{
 *   title?: string,
 *   subtitle?: string,
 *   totalStocks?: number,
 *   intactCount?: number,
 *   weakenedCount?: number,
 *   brokenCount?: number,
 *   positiveCount?: number,
 *   negativeCount?: number,
 *   flatCount?: number,
 *   missingChangeCount?: number,
 *   totalTodayPnl?: number | null,
 *   pricedTodayPnlCount?: number,
 *   missingTodayPnlCount?: number,
 *   todayPnlCoverageNote?: string,
 *   compact?: boolean,
 *   testId?: string,
 * }} props
 */
export function AggregateDailySummary({
  title = '組合摘要',
  subtitle = '',
  totalStocks = 0,
  intactCount = 0,
  weakenedCount = 0,
  brokenCount = 0,
  positiveCount = 0,
  negativeCount = 0,
  flatCount = 0,
  missingChangeCount = 0,
  totalTodayPnl = null,
  pricedTodayPnlCount = 0,
  missingTodayPnlCount = 0,
  todayPnlCoverageNote = '',
  compact = false,
  testId = 'aggregate-daily-summary',
}) {
  const resolvedCoverageNote =
    String(todayPnlCoverageNote || '').trim() ||
    (missingTodayPnlCount > 0 ? `${missingTodayPnlCount} 檔今日無報價，未計入` : '')
  const hasTodayPnlSummary =
    totalTodayPnl != null ||
    pricedTodayPnlCount > 0 ||
    missingTodayPnlCount > 0 ||
    Boolean(resolvedCoverageNote)
  const Container = compact ? 'div' : Card
  const containerStyle = compact
    ? {
        padding: '8px 8px',
        borderRadius: 8,
        background: C.surface,
        border: `1px solid ${C.borderSub}`,
      }
    : {
        marginBottom: 8,
        borderLeft: `3px solid ${alpha(C.amber, '40')}`,
      }
  const statItems = [
    totalStocks > 0 ? `追蹤 ${totalStocks} 檔` : null,
    intactCount > 0 ? `維持 ${intactCount}` : null,
    weakenedCount > 0 ? `轉弱 ${weakenedCount}` : null,
    brokenCount > 0 ? `失真 ${brokenCount}` : null,
    positiveCount > 0 ? `上漲 ${positiveCount}` : null,
    negativeCount > 0 ? `下跌 ${negativeCount}` : null,
    flatCount > 0 ? `持平 ${flatCount}` : null,
    missingChangeCount > 0 ? `另有 ${missingChangeCount} 檔沒有漲跌資料` : null,
  ].filter(Boolean)

  return h(
    Container,
    {
      'data-testid': testId,
      style: containerStyle,
    },
    h('div', { style: { ...lbl, color: C.textSec, marginBottom: 4 } }, title),
    subtitle &&
      h(
        'div',
        {
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 12,
            color: C.textSec,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1.7,
            marginBottom: statItems.length > 0 || hasTodayPnlSummary ? 8 : 0,
          },
        },
        subtitle
      ),
    statItems.length > 0 &&
      h(
        'div',
        {
          style: {
            display: 'flex',
            gap: 4,
            flexWrap: 'wrap',
            marginBottom: hasTodayPnlSummary ? 8 : 0,
          },
        },
        ...statItems.map((item) =>
          h(
            'span',
            {
              key: item,
              style: {
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 11,
                padding: '4px 8px',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 8,
                background: alpha(C.amber, '12'),
                border: `1px solid ${alpha(C.amber, '20')}`,
                color: C.textSec,
              },
            },
            item
          )
        )
      ),
    hasTodayPnlSummary &&
      h(
        'div',
        {
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 12,
            color: totalTodayPnl == null ? C.textMute : pc(totalTodayPnl),
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 600,
            fontFamily: 'var(--font-num)',
          },
        },
        `組合今日損益 ${totalTodayPnl == null ? '—' : formatSignedRoundedLocale(roundDecimal(totalTodayPnl, 0))}${
          resolvedCoverageNote ? `（${resolvedCoverageNote}）` : ''
        }`
      )
  )
}
