// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { resolveStaleBadgeResourceState } from '../../lib/staleBadge.js'

const BADGE_META = {
  fresh: {
    label: '最新',
    color: C.textSec,
    background: C.upBg,
    border: alpha(C.up, '24'),
    dot: C.up,
    title: '資料狀態良好',
  },
  stale: {
    label: '偏舊',
    color: C.textSec,
    background: alpha(C.amber, '16'),
    border: alpha(C.amber, '28'),
    dot: C.amber,
    title: '資料需要更新',
  },
  missing: {
    label: '待補',
    color: C.textMute,
    background: alpha(C.textMute, '12'),
    border: alpha(C.textMute, '20'),
    title: '資料缺失',
  },
  // Data-source charter PR #4 (2026-05-24): degraded = cron tried recently
  // and got a failure since the last success. Visually distinct from
  // `missing` (which is "no data at all") and from `stale` (which is
  // "data exists but old"). Per Qwen R1 §C.3 Persona 6: text-only
  // differentiation is invisible at scroll speed — needs a color cue.
  // Amber dot reuses the `stale` palette to signal "needs attention" but
  // keeps the laconic 2-char label pattern per Qwen R1 §C.2.
  degraded: {
    label: '卡住',
    color: C.textSec,
    background: alpha(C.amber, '12'),
    border: alpha(C.amber, '24'),
    dot: C.amber,
    title: '資料源暫時卡住',
  },
  failed: {
    label: '失敗',
    color: C.down,
    background: C.downBg,
    border: alpha(C.down, '28'),
    dot: C.down,
    title: '資料同步失敗',
  },
}

/**
 * @param {any} status
 */
export function normalizeStaleBadgeStatus(status) {
  const normalized = String(status || '')
    .trim()
    .toLowerCase()
  if (normalized === 'aging') return 'stale'
  if (normalized === 'fresh') return 'fresh'
  if (normalized === 'stale') return 'stale'
  if (normalized === 'missing') return 'missing'
  if (normalized === 'failed') return 'failed'
  // PR #4: degraded passthrough (caller derives from /api/status-datasets)
  if (normalized === 'degraded') return 'degraded'
  return ''
}

function resolveStatus({ status, dossier, field }) {
  if (status) return normalizeStaleBadgeStatus(status)
  if (!dossier || !field) return ''
  return normalizeStaleBadgeStatus(dossier?.freshness?.[field])
}

function resolveResourceDates({ resource, updatedAt, dossier, field }) {
  if (updatedAt != null) return updatedAt

  const normalizedField = String(field || resource || '')
    .trim()
    .toLowerCase()

  if (!dossier || !normalizedField) return null

  if (normalizedField === 'targets') {
    const reportDates = Array.isArray(dossier?.targets)
      ? dossier.targets.map((report) => report?.date)
      : []
    return [dossier?.targets?.updatedAt, dossier?.targetAggregate?.rateDate, ...reportDates]
  }

  if (normalizedField === 'fundamentals') {
    return [dossier?.fundamentals?.updatedAt]
  }

  if (normalizedField === 'restore') {
    return [dossier?.lastSuccessAt, dossier?.updatedAt]
  }

  return null
}

/**
 * @param {{
 *   status?: any,
 *   dossier?: any,
 *   field?: any,
 *   resource?: any,
 *   updatedAt?: any,
 *   showFresh?: any,
 *   label?: any,
 *   title?: any,
 *   style?: any,
 *   [key: string]: any,
 * }} props
 */
export function StaleBadge({
  status = '',
  dossier = null,
  field = '',
  resource = '',
  updatedAt = null,
  showFresh = false,
  label = '',
  title = '',
  style = {},
  ...restProps
}) {
  let resolvedStatus = ''
  let resolvedText = ''

  if (resource) {
    const resourceState = resolveStaleBadgeResourceState({
      resource,
      updatedAt: resolveResourceDates({ resource, updatedAt, dossier, field }),
      status: normalizeStaleBadgeStatus(status),
    })
    resolvedStatus = normalizeStaleBadgeStatus(resourceState.status)
    resolvedText = resourceState.text
    if (!resolvedStatus) return null
    if (resolvedStatus === 'fresh' && !showFresh) return null
  } else {
    resolvedStatus = resolveStatus({ status, dossier, field })
    if (!resolvedStatus) return null
  }

  const meta = BADGE_META[resolvedStatus] || BADGE_META.missing
  const badgeText =
    label && resolvedText ? `${label} · ${resolvedText}` : label || resolvedText || meta.label

  return h(
    'span',
    {
      title: title || meta.title,
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        padding: '4px 8px',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        borderRadius: 8,
        border: `1px solid ${meta.border}`,
        background: meta.background,
        color: meta.color,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        fontSize: 11,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        fontWeight: 600,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        lineHeight: 1.2,
        textTransform: 'none',
        ...style,
      },
      ...restProps,
    },
    meta.dot &&
      h('span', {
        'aria-hidden': 'true',
        style: {
          width: 8,
          height: 8,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: '50%',
          background: meta.dot,
          flexShrink: 0,
        },
      }),
    badgeText
  )
}
