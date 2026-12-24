// @ts-check
import { createElement as h } from 'react'
import { C } from '../../theme.js'
import { inferEventType } from '../../lib/eventTypeMeta.js'
import { isExtraordinaryShareholderText } from '../../lib/eventSemanticKey.js'
import {
  extractPrimaryCode,
  formatEventShortDate,
  formatDividendSummary,
} from '../../lib/eventsPanelHelpers.js'

/**
 * Renders the contextual prose block for an event (earnings / ex-dividend /
 * shareholder meeting / strategic / informational). Returns null for event
 * types that have no contextual narrative.
 *
 * Extracted in Phase 0.6 iter2 fix (Codex R2-R5 review · low-priority split).
 */
export function EventContextBlock({ event }) {
  const eventType = inferEventType(event)
  const code = extractPrimaryCode(event)
  const dateLabel = formatEventShortDate(event)
  const blockStyle = {
    marginTop: 8,
    padding: '8px 8px',
    borderRadius: 8,
    border: `1px solid ${C.borderSub}`,
    background: C.surface,
    fontSize: 12,
    color: C.textSec,
    lineHeight: 1.65,
  }

  if (eventType === 'earnings') {
    const isMonthlyRevenue =
      event?.type === 'revenue' ||
      String(event?.id || '').startsWith('rev-') ||
      /月營收/.test(String(event?.title || event?.label || ''))
    return h(
      'div',
      { style: blockStyle },
      `${code || '全市場'} · ${dateLabel} ${isMonthlyRevenue ? '月營收公布截止' : '財報 / 法說窗口'}`,
      h('br'),
      '這類事件通常直接牽動投資論述，結果出來後應該回頭重看。'
    )
  }

  if (eventType === 'ex-dividend') {
    const scheduleLabel =
      event?.eventSubType === 'ex-rights'
        ? '除權'
        : event?.eventSubType === 'capital-reduction'
          ? '減資恢復買賣'
          : '除息'
    return h(
      'div',
      { style: blockStyle },
      `${code || '持股'} · ${dateLabel} ${scheduleLabel} · ${formatDividendSummary(event)}`,
      h('br'),
      '持股當日價格會按參考價調整；若投資論述依賴殖利率或填息敘事，這天值得重看。'
    )
  }

  if (eventType === 'shareholding-meeting') {
    const souvenir = String(event?.souvenir || event?.gift || '').trim()
    const isExtraordinary =
      event?.eventSubType === 'extraordinary' ||
      isExtraordinaryShareholderText(event?.title || event?.label)
    const meetingLabel = isExtraordinary ? '股東臨時會' : '股東常會'
    return h(
      'div',
      { style: blockStyle },
      `${code || '公司'} · ${dateLabel} ${meetingLabel}`,
      souvenir ? ` · 紀念品 ${souvenir}` : '',
      h('br'),
      `${meetingLabel}屬時間點事件；若只是紀念品資訊，不直接等於論述改變。`
    )
  }

  if (eventType === 'strategic') {
    return h(
      'div',
      { style: blockStyle },
      '新聞驅動的策略節點。',
      h('br'),
      '只有真的牽動管理層、資本配置、產品方向或政策框架時，才應升級成論述重檢事件。'
    )
  }

  if (eventType === 'informational') {
    return h(
      'div',
      { style: blockStyle },
      '資訊型提醒，預設摺疊。',
      h('br'),
      '保留時間點與備查資訊，但不主張重看論述，也不輸出買賣語氣。'
    )
  }

  return null
}
