// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { Button, Card } from '../common'

const DIAGNOSTIC_TOGGLE_LABEL = '顯示 failed 紀錄'
const DIAGNOSTIC_COUNT_PREFIX = 'failed'

function toDateInputValue(value = '') {
  const normalized = String(value || '').replace(/\//g, '-')
  return /^\d{4}-\d{2}-\d{2}$/u.test(normalized) ? normalized : ''
}

function fromDateInputValue(value = '') {
  return String(value || '').replace(/-/g, '/')
}

function getArchiveItemDate(item = {}) {
  return String(item?.marketDate || item?.displayDate || item?.date || '').trim()
}

export default function DailyArchiveTimeline({
  items = [],
  selectedDate = '',
  onSelect,
  showDiagnosticEntries = false,
  onShowDiagnosticEntriesChange,
  diagnosticCount = 0,
}) {
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const failedCount = Math.max(0, Math.trunc(Number(diagnosticCount) || 0))
  const failedCountLabel = failedCount > 0 ? `${DIAGNOSTIC_COUNT_PREFIX} ${failedCount}` : ''
  const canToggleDiagnostic = typeof onShowDiagnosticEntriesChange === 'function'
  if (!items.length && (!canToggleDiagnostic || failedCount === 0)) return null
  const quickItems = items.slice(0, 7)
  const selectedInputDate = toDateInputValue(selectedDate)
  const dates = items.map(getArchiveItemDate).map(toDateInputValue).filter(Boolean)
  const minDate = dates.reduce((a, b) => (a < b ? a : b), dates[0] || '')
  const maxDate = dates.reduce((a, b) => (a > b ? a : b), dates[0] || '')

  return h(
    Card,
    {
      'data-testid': 'daily-archive-timeline',
      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
      style: { borderRadius: 8 },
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
          marginBottom: 8,
        },
      },
      h(
        'div',
        {
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          style: { color: C.text, fontSize: 13, fontWeight: 800 },
        },
        '7 天歷史'
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
          },
        },
        canToggleDiagnostic
          ? h(
              'button',
              {
                type: 'button',
                className: `daily-ritual-state-pill${showDiagnosticEntries ? ' is-selected' : ''}`,
                'data-testid': 'daily-archive-diagnostic-toggle',
                'aria-pressed': showDiagnosticEntries ? 'true' : 'false',
                onClick: () => onShowDiagnosticEntriesChange(!showDiagnosticEntries),
                style: {
                  minWidth: 0,
                  padding: '7px 10px',
                },
              },
              h('span', { className: 'daily-ritual-state-pill-label' }, DIAGNOSTIC_TOGGLE_LABEL),
              failedCount > 0
                ? h('span', { className: 'daily-ritual-state-pill-subtitle' }, failedCountLabel)
                : null
            )
          : null,
        items.length > 0
          ? h(
              'label',
              {
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  color: C.textMute,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 12,
                },
              },
              '搜尋特定日',
              h('input', {
                'data-testid': 'daily-archive-date-input',
                type: 'date',
                value: selectedInputDate,
                min: minDate,
                max: maxDate,
                onChange: (event) => {
                  const nextDate = fromDateInputValue(event.target.value)
                  if (
                    items.some((item) => getArchiveItemDate(item).replace(/-/g, '/') === nextDate)
                  ) {
                    onSelect?.(nextDate)
                  }
                },
                style: {
                  minHeight: 32,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  borderRadius: 8,
                  border: `1px solid ${C.border}`,
                  background: C.bg,
                  color: C.text,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 12,
                  padding: '4px 8px',
                },
              })
            )
          : null
      )
    ),
    items.length > 0
      ? h(
          'div',
          { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
          quickItems.map((item) => {
            const itemDate = getArchiveItemDate(item)
            const active = itemDate.replace(/-/g, '/') === selectedDate
            return h(
              Button,
              {
                key: item.id,
                onClick: () => onSelect?.(itemDate.replace(/-/g, '/')),
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  borderRadius: 8,
                  background: active ? alpha(C.fillTeal, '24') : C.subtle,
                  border: `1px solid ${active ? alpha(C.fillTeal, '45') : C.border}`,
                  color: active ? C.text : C.textSec,
                },
              },
              itemDate.slice(5) || itemDate
            )
          })
        )
      : null,
    items.length > quickItems.length
      ? h(
          'div',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          { style: { marginTop: 8, fontSize: 11, color: C.textMute, lineHeight: 1.6 } },
          `已建立 ${items.length} 天索引，較早日期可用日曆切換。`
        )
      : null
  )
}
