// @ts-check
import { createElement as h } from 'react'
import { AsOfLabel } from '../common/AsOfLabel.jsx'
import DailyHitRateChart from './DailyHitRateChart.jsx'

export function DailyHitRateHistorySection({ id, expanded, headingRef, history }) {
  const projection = history?.projection
  const rows = projection?.rows || []
  const hasRows = rows.length > 0
  const status = history?.status || 'loading'
  const isEmpty = status === 'confirmed' && history.rawCount === 0
  const message =
    status === 'loading'
      ? '歷史命中率讀取中'
      : status === 'failed'
        ? hasRows
          ? '歷史命中率讀取失敗，顯示已確認的歷史紀錄'
          : '歷史命中率讀取失敗，無可確認的歷史紀錄'
        : isEmpty
          ? '此組合尚無歷史命中率紀錄'
          : !hasRows
            ? '歷史紀錄存在，但無可確認的完整盤後紀錄'
            : null
  return h(
    'section',
    { id, hidden: !expanded, 'data-testid': 'daily-hit-history-section' },
    h('h2', { ref: headingRef, tabIndex: -1 }, '歷史命中率（最多 30 筆）'),
    message &&
      h(
        'p',
        { role: 'status', ...(isEmpty ? { 'data-testid': 'daily-hit-history-empty' } : {}) },
        message
      ),
    h(AsOfLabel, {
      resolvedTradingDay: hasRows ? projection.resolvedTradingDay : null,
      isFallback: projection?.isFallback,
      fallbackLag: projection?.fallbackLag,
      updateAvailability: status === 'failed' ? 'temporarily-unavailable' : 'available',
    }),
    ...(projection?.limitations || []).map((text) => h('p', { key: text }, text)),
    hasRows &&
      h(
        'div',
        null,
        h('p', null, `共 ${rows.length} 筆，可評分 ${projection.scoredCount} 筆`),
        h('p', null, `平均 ${projection.mean === null ? '—' : `${projection.mean}%`}`),
        h(DailyHitRateChart, { rows, showSummary: false }),
        h(
          'ol',
          { style: { paddingInlineStart: 24 } },
          ...rows.map((row) =>
            h(
              'li',
              {
                key: row.date,
                'data-testid': 'daily-hit-history-row',
                style: { overflowWrap: 'anywhere' },
              },
              h('p', null, row.label, ' · ', row.status),
              h(
                'p',
                null,
                row.source === 'fixed-no-prediction'
                  ? '這份沒有預測'
                  : row.rate === null
                    ? '無法評分'
                    : `${Math.round(row.rate)}%`
              ),
              h(
                'p',
                null,
                row.source === 'fixed-no-prediction'
                  ? '固定格式（無 AI），不列入命中率平均'
                  : row.source === 'assessments'
                    ? `命中數 ${row.hitCount} ÷ 可評分項數 ${row.scoredCount}`
                    : '摘要紀錄，無逐項核對'
              )
            )
          )
        ),
        h(
          'p',
          null,
          '逐項核對優先；無可判定項時沿用摘要紀錄。平均為可評分紀錄原始百分比的等權平均；無法評分不補 0、不納平均。'
        )
      )
  )
}
