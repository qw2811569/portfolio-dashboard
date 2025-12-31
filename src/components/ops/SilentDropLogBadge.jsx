// @ts-check
import { createElement as h, useMemo, useState } from 'react'
import { C, alpha } from '../../theme.js'
import { Chip } from '../common/Chip.jsx'
import { formatTaipeiMonthDayClock } from '../../lib/datetime.js'
import { toNullableNumber } from '../../lib/numericUtils.js'

const DEFAULT_MAX_SOURCES = 3

function normalizeCount(value) {
  return Math.max(0, Math.round(toNullableNumber(value) ?? 0))
}

function cleanText(value, fallback = '') {
  const text = String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
  return text || fallback
}

function summarizeSources(summary, maxSources) {
  const rows = Array.isArray(summary?.sources) ? summary.sources : []
  return rows.slice(0, Math.max(1, maxSources)).map((row) => {
    const topReason = Array.isArray(row?.topReasons) ? row.topReasons[0] : null
    const topStatus = Array.isArray(row?.statuses) ? row.statuses[0] : null
    const topDataset = Array.isArray(row?.datasets) ? row.datasets[0] : null
    return {
      source: cleanText(row?.source, 'unknown'),
      label: cleanText(row?.label, cleanText(row?.source, 'Unknown')),
      count: normalizeCount(row?.count),
      latestAt: cleanText(row?.latestAt),
      reasonLabel: cleanText(topReason?.label || topReason?.reason, 'Unknown'),
      reasonCount: normalizeCount(topReason?.count),
      status: topStatus?.status == null ? null : normalizeCount(topStatus.status),
      statusCount: normalizeCount(topStatus?.count),
      dataset: cleanText(topDataset?.dataset),
      datasetCount: normalizeCount(topDataset?.count),
      attemptsMax: row?.attemptsMax == null ? null : normalizeCount(row.attemptsMax),
      durationMsP95: row?.durationMsP95 == null ? null : normalizeCount(row.durationMsP95),
    }
  })
}

function formatLatest(value) {
  // SWEEP-45: canonical Taipei stamp — a midnight source row rendered "06/15 24:07" on the h24 VM.
  return formatTaipeiMonthDayClock(value, { padDate: true })
}

function buildMeta(row) {
  const parts = []
  if (row.reasonLabel)
    parts.push(`${row.reasonLabel}${row.reasonCount ? ` x${row.reasonCount}` : ''}`)
  if (row.status != null)
    parts.push(`HTTP ${row.status}${row.statusCount ? ` x${row.statusCount}` : ''}`)
  if (row.dataset) parts.push(`${row.dataset}${row.datasetCount ? ` x${row.datasetCount}` : ''}`)
  if (row.attemptsMax != null) parts.push(`attempts ${row.attemptsMax}`)
  if (row.durationMsP95 != null) parts.push(`p95 ${row.durationMsP95}ms`)
  const latest = formatLatest(row.latestAt)
  if (latest) parts.push(latest)
  return parts.join(' · ')
}

/**
 * @param {{
 *   summary?: any,
 *   variant?: 'inline' | 'hero',
 *   compact?: boolean,
 *   maxSources?: number,
 *   showZero?: boolean,
 * }} props
 */
export function SilentDropLogBadge({
  summary = null,
  variant = 'inline',
  compact = false,
  maxSources = DEFAULT_MAX_SOURCES,
  showZero = false,
}) {
  const [expanded, setExpanded] = useState(false)
  const total = normalizeCount(summary?.totalEntries)
  const rows = useMemo(() => summarizeSources(summary, maxSources), [summary, maxSources])

  if (!summary?.ok) return null
  if (total === 0 && !showZero) return null

  if (total === 0) {
    return h(
      'span',
      { 'data-testid': 'silent-drop-log-badge-zero', role: 'status', style: { color: C.textMute } },
      '來源正常'
    )
  }

  const width = compact ? '100%' : 'auto'

  return h(
    'div',
    {
      'data-testid': 'silent-drop-log-badge',
      'data-variant': variant,
      'data-compact': compact ? 'true' : 'false',
      style: {
        display: 'inline-flex',
        flexDirection: 'column',
        alignItems: compact ? 'stretch' : 'flex-start',
        gap: 8,
        maxWidth: compact ? '100%' : variant === 'hero' ? 420 : 360,
        width,
      },
    },
    h(
      Chip,
      {
        tone: 'warning',
        selected: expanded,
        onClick: () => setExpanded((value) => !value),
        'aria-expanded': expanded,
        'aria-controls': 'silent-drop-log-badge-details',
        'aria-label': `來源異常 ${total} 失敗觀測，不代表新鮮度`,
        title: '失敗觀測，不代表新鮮度',
        testId: 'silent-drop-log-badge-toggle',
        style: {
          width,
          justifyContent: compact ? 'space-between' : 'center',
          borderColor: alpha(C.amber, '40'),
          background: alpha(C.amber, expanded ? '22' : '16'),
        },
      },
      h('span', { 'aria-hidden': 'true' }, '!'),
      h('span', null, `來源異常 ${total}`),
      !compact ? h('span', { style: { color: C.textMute } }, '失敗觀測') : null
    ),
    expanded
      ? h(
          'div',
          {
            id: 'silent-drop-log-badge-details',
            'data-testid': 'silent-drop-log-badge-details',
            role: 'region',
            'aria-label': '來源失敗觀測',
            style: {
              display: 'grid',
              gap: 8,
              width: '100%',
              boxSizing: 'border-box',
              padding: '10px 12px',
              border: `1px solid ${alpha(C.amber, '30')}`,
              background: alpha(C.raised, 'f7'),
              color: C.textSec,
            },
          },
          h('div', { style: { color: C.textMute } }, '失敗觀測 · 非新鮮度'),
          rows.map((row) =>
            h(
              'div',
              {
                key: `${row.source}-${row.label}`,
                'data-testid': 'silent-drop-log-badge-source-row',
                style: {
                  display: 'grid',
                  gridTemplateColumns: compact ? '1fr' : 'minmax(84px, auto) 1fr',
                  gap: compact ? 4 : 10,
                  alignItems: 'baseline',
                },
              },
              h('strong', { style: { color: C.text } }, `${row.label} ${row.count}`),
              h('span', null, buildMeta(row))
            )
          )
        )
      : null
  )
}

export default SilentDropLogBadge
