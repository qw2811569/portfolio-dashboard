// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { Card, Badge } from '../common'
import { buildDailyStageMeta } from '../../lib/dailyReportHelpers.js'

const lbl = {
  fontSize: 12,
  color: C.textMute,
  letterSpacing: '0.06em',
  fontWeight: 600,
  marginBottom: 4,
}

/**
 * @param {{ report?: any }} props
 */
export function AnalysisStageCard({ report }) {
  if (!report) return null

  const stageMeta = buildDailyStageMeta(report)
  const confirmation = report.finmindConfirmation
  const pendingCodes = Array.isArray(confirmation?.pendingCodes) ? confirmation.pendingCodes : []
  const shareholdingPendingCodes = Array.isArray(confirmation?.shareholdingPendingCodes)
    ? confirmation.shareholdingPendingCodes
    : []
  // On a t1-confirmed report the only "pending" left is best-effort 大戶 (TDCC weekly), so
  // label those codes as "大戶持股尚未確認" — NOT generic "待確認標的", which would contradict
  // the green confirmed badge and read as if the report is still incomplete.
  const isConfirmed = String(report.analysisStage || '').trim() === 't1-confirmed'
  const pendingLabelCodes = isConfirmed ? shareholdingPendingCodes : pendingCodes
  const pendingLabelPrefix = isConfirmed ? '大戶持股尚未確認' : '待確認標的'

  return h(
    Card,
    {
      variant: 'secondary',
      style: {
        marginBottom: 8,
        borderLeft: `3px solid ${
          stageMeta.badgeColor === 'positive' ? alpha(C.positive, '40') : alpha(C.amber, '40')
        }`,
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
      h('div', { style: { ...lbl, color: C.textSec } }, '資料確認階段'),
      h(Badge, { color: stageMeta.badgeColor }, report.analysisStageLabel || '既有版本')
    ),
    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
    h('div', { style: { fontSize: 12, color: C.textSec, lineHeight: 1.7 } }, stageMeta.summary),
    pendingLabelCodes.length > 0 &&
      h(
        'div',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        { style: { fontSize: 11, color: C.textMute, marginTop: 4, lineHeight: 1.7 } },
        `${pendingLabelPrefix}：${pendingLabelCodes.slice(0, 5).join('、')}${pendingLabelCodes.length > 5 ? '…' : ''}`
      ),
    report.rerunReason === 'finmind-confirmed' &&
      h(
        'div',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        { style: { fontSize: 11, color: C.textSec, marginTop: 4 } },
        '這份分析是由同日快版升級而來，已保留先前版本供追蹤。'
      ),
    report.rerunReason === 'finmind-auto-confirmed' &&
      h(
        'div',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        { style: { fontSize: 11, color: C.textSec, marginTop: 4 } },
        '系統在偵測到 FinMind 日終資料齊全後，已自動補跑並保留同日快版供比對。'
      )
  )
}
