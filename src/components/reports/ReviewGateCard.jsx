// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { Card, Button } from '../common'
import { isViewModeEnabled } from '../../lib/viewModeContract.js'

const lbl = {
  fontSize: 12,
  color: C.textMute,
  letterSpacing: '0.06em',
  fontWeight: 600,
  marginBottom: 4,
}

/**
 * Informational card · must never disable or replace the Daily analysis CTA.
 * @param {{
 *   pendingReviewItems?: any[],
 *   onNavigateReview?: () => void,
 *   actionLabel?: string,
 *   viewMode?: string,
 *   aggregateOnly?: boolean,
 * }} props
 */
export function ReviewGateCard({
  pendingReviewItems = [],
  onNavigateReview = () => {},
  actionLabel = '收盤分析',
  viewMode = 'retail',
  aggregateOnly = false,
}) {
  if (!Array.isArray(pendingReviewItems) || pendingReviewItems.length === 0) return null

  const hideTitles = Boolean(aggregateOnly) || !isViewModeEnabled('showHoldingsRows', viewMode)
  const preview = hideTitles
    ? ''
    : pendingReviewItems
        .slice(0, 2)
        .map((item) => item?.title)
        .filter(Boolean)
        .join('、')

  return h(
    Card,
    {
      style: {
        marginBottom: 8,
        borderLeft: `3px solid ${alpha(C.amber, '40')}`,
      },
    },
    h(
      'div',
      { style: { ...lbl, color: C.textSec } },
      hideTitles
        ? `還有 ${pendingReviewItems.length} 件待復盤`
        : `尚未驗證的事件 · ${pendingReviewItems.length}件`
    ),
    h(
      'div',
      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
      { style: { fontSize: 12, color: C.textSec, lineHeight: 1.7, marginBottom: 8 } },
      hideTitles
        ? '這個組合只看合計，不列待復盤事件標題。'
        : '這些事件目前沒有驗證結果；驗證方式是比對收盤價與原本預測。',
      preview ? ` 例如：${preview}` : ''
    ),
    h(
      'div',
      { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
      h(
        Button,
        {
          onClick: onNavigateReview,
          style: {
            padding: '8px 12px',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 8,
            border: `1px solid ${alpha(C.iron, '2a')}`,
            background: alpha(C.iron, '12'),
            color: C.textSec,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 11,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 600,
            cursor: 'pointer',
          },
        },
        '查看情報脈絡'
      ),
      h(
        'span',
        {
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 12,
            color: C.textMute,
            alignSelf: 'center',
          },
        },
        `這張卡只提供脈絡，不是${actionLabel}的前置步驟。`
      )
    )
  )
}
