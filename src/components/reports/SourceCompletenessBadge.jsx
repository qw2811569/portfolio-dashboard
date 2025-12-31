// @ts-check
import { C, alpha } from '../../theme.js'
import { DAILY_REPORT_USABLE_TIER } from '../../lib/dailyReportContract.js'

const STATE_LABEL = Object.freeze({
  complete: '✓',
  partial: '部分',
  degraded: '⚠',
  missing: '缺',
})

const DEGRADED_TITLE = 'FinMind 資料量暫滿 · 顯示備用資料'

const TIER_LABEL = Object.freeze({
  [DAILY_REPORT_USABLE_TIER.FULL]: '完整',
  [DAILY_REPORT_USABLE_TIER.SUMMARY]: '快版',
  [DAILY_REPORT_USABLE_TIER.DATA_ONLY]: '資料',
  [DAILY_REPORT_USABLE_TIER.UNUSABLE]: '缺',
})

function colorForState(state) {
  if (state === 'complete') return C.up
  if (state === 'partial' || state === 'degraded') return C.amber
  return C.textMute
}

function sourceState(value) {
  if (value === 'degraded') return 'degraded'
  if (value === true || value === 'complete') return 'complete'
  if (value === 'partial') return 'partial'
  return 'missing'
}

/**
 * @param {{
 *   tier?: string,
 *   fundamentalsAvailable?: boolean | 'complete' | 'partial' | 'degraded',
 *   newsAvailable?: boolean | 'complete' | 'partial' | 'degraded',
 *   finmindAvailable?: boolean | 'complete' | 'partial' | 'degraded',
 *   aiInsightAvailable?: boolean | 'complete' | 'partial' | 'degraded',
 * }} props
 */
export function SourceCompletenessBadge({
  tier = DAILY_REPORT_USABLE_TIER.UNUSABLE,
  fundamentalsAvailable = false,
  newsAvailable = false,
  finmindAvailable = false,
  aiInsightAvailable = false,
}) {
  const tierState =
    tier === DAILY_REPORT_USABLE_TIER.FULL || tier === DAILY_REPORT_USABLE_TIER.SUMMARY
      ? 'complete'
      : tier === DAILY_REPORT_USABLE_TIER.DATA_ONLY
        ? 'partial'
        : 'missing'
  const items = [
    { key: 'tier', label: '層級', value: TIER_LABEL[tier] || '缺', state: tierState },
    { key: 'finmind', label: 'FinMind', state: sourceState(finmindAvailable) },
    { key: 'fundamentals', label: '基本面', state: sourceState(fundamentalsAvailable) },
    { key: 'news', label: '新聞', state: sourceState(newsAvailable) },
    { key: 'ai', label: 'AI 評論', state: sourceState(aiInsightAvailable) },
  ]
  const tooltip = items
    .filter((item) => item.key !== 'tier')
    .map((item) => `${item.label} ${STATE_LABEL[item.state]}`)
    .join(' / ')

  return (
    <div
      data-testid="source-completeness-badge"
      title={tooltip}
      aria-label={tooltip}
      className="source-completeness-badge"
      style={{
        border: `1px solid ${alpha(C.ink, '14')}`,
        background: alpha(C.surface, 'd9'),
        color: C.textSec,
      }}
    >
      {items.map((item) => {
        const color = colorForState(item.state)
        return (
          <span
            key={item.key}
            data-source-key={item.key}
            data-source-state={item.state}
            title={item.state === 'degraded' ? DEGRADED_TITLE : undefined}
            className={`source-completeness-dot is-${item.state}`}
            style={{
              background: alpha(color, item.state === 'missing' ? '12' : '1f'),
              border: `1px solid ${alpha(color, item.state === 'missing' ? '2b' : '52')}`,
              color,
            }}
          >
            {item.key === 'tier' ? item.value : STATE_LABEL[item.state]}
          </span>
        )
      })}
    </div>
  )
}

export default SourceCompletenessBadge
