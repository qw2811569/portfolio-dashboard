// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { Card, Badge, AccuracyGateBlock } from '../common'
import { resolveTomorrowActionsAccuracyGate } from '../../lib/accuracyGateUi.js'

const lbl = {
  fontSize: 12,
  color: C.textMute,
  letterSpacing: '0.06em',
  fontWeight: 600,
  marginBottom: 4,
}

/**
 * @param {{ report?: any, viewMode?: string }} props
 */
export function RitualModeCard({ report, viewMode = 'retail' }) {
  const ritualMode = report?.ritualMode
  const card = report?.tomorrowActionCard
  if (!ritualMode && !card) return null

  // P5 #3 (SA §10.3 entry point · Codex R0 design): AccuracyGate
  // gate-and-hide on tomorrow actions. When the resolver returns a
  // non-null verdict (insider-compressed view, AI error, missing
  // canonical evidence, etc.), replace the action list with the gate
  // block so users do not see action advice that fails the rubric.
  const gate = resolveTomorrowActionsAccuracyGate({
    actions: card || [],
    error: report?.aiError || '',
    viewMode,
    context: {
      reportId: report?.id || null,
      reportDate: report?.date || null,
    },
  })
  if (gate) {
    return h(AccuracyGateBlock, {
      reason: gate.reason,
      resource: gate.resource,
      context: gate.context,
      // P5 #3 R2 (Codex hostile-UX P1): compliance gates are mandatory;
      // a "晚一點再看" dismiss with no handler is a fake escape hatch.
      enableDismiss: false,
    })
  }

  const immediateActions = Array.isArray(card?.immediateActions) ? card.immediateActions : []
  const watchlist = Array.isArray(card?.watchlist) ? card.watchlist : []
  const notes = Array.isArray(card?.notes) ? card.notes : []

  return h(
    Card,
    {
      variant: 'secondary',
      style: {
        marginBottom: 8,
        borderLeft: `3px solid ${alpha(C.iron, '40')}`,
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
          marginBottom: 4,
        },
      },
      h('div', { style: { ...lbl, color: C.textSec } }, ritualMode?.label || '收盤後儀式模式'),
      h(Badge, { color: 'iron' }, card?.title || '明日動作卡')
    ),
    h(
      'div',
      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
      { style: { fontSize: 12, color: C.textSec, lineHeight: 1.7, marginBottom: 8 } },
      '流程固定為：同步收盤價 -> 回看今日偏差 -> 排定明日動作，避免隔天開盤前又重新猜一次。'
    ),
    immediateActions.length > 0 &&
      h(
        'div',
        { style: { marginBottom: watchlist.length > 0 || notes.length > 0 ? 8 : 0 } },
        h(
          'div',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          { style: { fontSize: 12, color: C.textSec, fontWeight: 600, marginBottom: 4 } },
          '明日立即執行'
        ),
        immediateActions.map((item, index) =>
          h(
            'div',
            {
              key: `ritual-immediate-${index}`,
              style: {
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 12,
                color: C.text,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                lineHeight: 1.7,
                padding: '4px 0',
              },
            },
            `${index + 1}. ${item}`
          )
        )
      ),
    watchlist.length > 0 &&
      h(
        'div',
        { style: { marginBottom: notes.length > 0 ? 8 : 0 } },
        h(
          'div',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          { style: { fontSize: 12, color: C.textSec, fontWeight: 600, marginBottom: 4 } },
          '觀察清單'
        ),
        watchlist.map((item, index) =>
          h(
            'div',
            {
              key: `ritual-watch-${index}`,
              style: {
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 12,
                color: C.text,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                lineHeight: 1.7,
                padding: '4px 0',
              },
            },
            `- ${item}`
          )
        )
      ),
    (card?.summary || notes.length > 0) &&
      h(
        'div',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        { style: { fontSize: 11, color: C.textMute, lineHeight: 1.7 } },
        card?.summary || notes.join(' / ')
      )
  )
}
