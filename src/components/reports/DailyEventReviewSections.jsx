// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { Card, Button } from '../common'
import { describeRuleFreshness } from '../../lib/dailyReportHelpers.js'
import { resolveStoredDailyCopy } from '../../lib/dailyStoredCopy.js'
import { parseFormattedNumber } from '../../lib/numericUtils.js'

/**
 * Parse confidence into an integer 0..100 percentage, or null if unreadable.
 * Supports 0-1 ratios (0.72 -> 72), 0-100 numbers (80 -> 80), percent strings ('80%' -> 80, '1%' -> 1),
 * and fractions ('8/10' -> 80). Preserves genuine 0 -> 0. Rejects null/empty/dash/garbage/out-of-range.
 * @param {unknown} value
 * @param {{ unitOneIsFull?: boolean }} [options]
 * @returns {number | null}
 */
function parseConfidencePercent(value, { unitOneIsFull = true } = {}) {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return null
    if (trimmed.endsWith('%')) {
      const stripped = trimmed.slice(0, -1).trim()
      if (!stripped || stripped.endsWith('%')) return null
      const pct = parseFormattedNumber(stripped)
      if (pct == null || pct < 0 || pct > 100) return null
      return Math.round(pct)
    }
    const fraction = trimmed.match(/^([^/]+)\/([^/]+)$/)
    if (fraction) {
      const num = parseFormattedNumber(fraction[1])
      const den = parseFormattedNumber(fraction[2])
      if (num == null || den == null || den <= 0 || num < 0 || num > den) return null
      return Math.round((num / den) * 100)
    }
  }
  const num = parseFormattedNumber(value)
  if (num == null || num < 0 || num > 100) return null
  if (num > 0 && (unitOneIsFull ? num <= 1 : num < 1)) {
    return Math.round(num * 100)
  }
  return Math.round(num)
}

/** @param {number | null} confidencePct */
function renderConfidenceSpan(confidencePct) {
  if (confidencePct == null) return null
  return h(
    'span',
    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
    { style: { fontSize: 11, color: C.textMute } },
    `信心度 ${confidencePct}%`
  )
}

const lbl = {
  fontSize: 12,
  color: C.textMute,
  letterSpacing: '0.06em',
  fontWeight: 600,
  marginBottom: 4,
}

/**
 * AI Event Assessments Section
 * @param {{ assessments?: any[], newsEvents?: any[], onNavigate: (route: string) => void, onNavigateExpand?: (id: any) => void }} props
 */
export function EventAssessments({
  assessments,
  newsEvents,
  onNavigate,
  onNavigateExpand = () => {},
}) {
  if (!assessments || assessments.length === 0) return null

  return h(
    Card,
    {
      style: { marginBottom: 8, borderLeft: `3px solid ${alpha(C.ink, '40')}` },
    },
    h('div', { style: { ...lbl, color: C.textSec } }, `AI 事件評估 · ${assessments.length}件`),
    assessments.map((ea, i) => {
      const impactColor =
        ea.todayImpact === 'positive' ? C.up : ea.todayImpact === 'negative' ? C.down : C.textMute
      const impactLabel =
        ea.todayImpact === 'positive'
          ? '正面'
          : ea.todayImpact === 'negative'
            ? '負面'
            : ea.todayImpact === 'neutral'
              ? '中性'
              : '無關'

      return h(
        'div',
        {
          key: ea.eventId || i,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          style: { marginBottom: 8, background: C.surface, borderRadius: 7, padding: '8px 8px' },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: 4,
            },
          },
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          h('span', { style: { fontSize: 11, fontWeight: 500, color: C.text } }, ea.title),
          h(
            'div',
            { style: { display: 'flex', gap: 4, alignItems: 'center' } },
            h(
              'span',
              {
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 11,
                  padding: '4px 8px',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  borderRadius: 3,
                  background: impactColor + '22',
                  color: impactColor,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontWeight: 600,
                },
              },
              impactLabel
            ),
            ea.suggestClose &&
              h(
                'span',
                {
                  style: {
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 11,
                    padding: '4px 8px',
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    borderRadius: 3,
                    background: C.amberBg,
                    color: C.textSec,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontWeight: 600,
                  },
                },
                '建議結案'
              )
          )
        ),
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        h('div', { style: { fontSize: 12, color: C.textSec, marginBottom: 4 } }, ea.note),
        h(
          'div',
          { style: { display: 'flex', gap: 8, alignItems: 'center' } },
          renderConfidenceSpan(parseConfidencePercent(ea.confidence)),
          ea.suggestClose &&
            ea.suggestCloseReason &&
            h(
              'span',
              {
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                style: { fontSize: 11, color: C.textSec },
              },
              ea.suggestCloseReason
            )
        ),
        ea.suggestClose &&
          h(
            Button,
            {
              onClick: (ev) => {
                ev.stopPropagation()
                const NE_ = newsEvents || []
                const matched =
                  NE_.find((e2) => String(e2.id) === String(ea.eventId)) ||
                  NE_.find((e2) => e2.title === ea.title)
                onNavigate('news')
                if (matched) onNavigateExpand(matched.id)
              },
              style: {
                marginTop: 4,
                padding: '4px 8px',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 5,
                border: `1px solid ${alpha(C.iron, '2a')}`,
                background: 'transparent',
                color: C.textSec,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 12,
                cursor: 'pointer',
              },
            },
            '前往結案'
          )
      )
    })
  )
}

/**
 * Brain Audit Section
 * @param {{ brainAudit?: any }} props
 */
export function BrainAuditSection({ brainAudit }) {
  const sections = [
    { key: 'validatedRules', label: '今天仍成立', color: C.textSec },
    { key: 'staleRules', label: '需要重看 / 證據還不夠', color: C.textSec },
    { key: 'invalidatedRules', label: '今天被證偽', color: C.down },
  ]

  const hasContent = sections.some((s) => (brainAudit?.[s.key] || []).length > 0)
  if (!hasContent) return null

  return h(
    Card,
    {
      style: { marginBottom: 8, borderLeft: `3px solid ${alpha(C.neutralIron, '40')}` },
    },
    h('div', { style: lbl }, 'AI 幫你回頭檢查'),
    sections.map((section) => {
      const rows = brainAudit?.[section.key] || []
      if (rows.length === 0) return null

      return h(
        'div',
        { key: section.key, style: { marginBottom: 8 } },
        h(
          'div',
          {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            style: { fontSize: 12, color: section.color, fontWeight: 600, marginBottom: 4 },
          },
          `${section.label} · ${rows.length} 條`
        ),
        rows.map((item, idx) =>
          h(
            'div',
            {
              key: `${section.key}-${idx}`,
              style: {
                marginBottom: 4,
                background: C.subtle,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 7,
                padding: '8px 8px',
              },
            },
            h(
              'div',
              {
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                style: { fontSize: 12, fontWeight: 600, color: C.textSec, marginBottom: 4 },
              },
              item.text || item.id || '未命名規則'
            ),
            item.reason &&
              h(
                'div',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                { style: { fontSize: 12, color: C.textSec, marginBottom: 4 } },
                resolveStoredDailyCopy(item.reason)
              ),
            h(
              'div',
              { style: { display: 'flex', flexWrap: 'wrap', gap: 8 } },
              renderConfidenceSpan(
                parseConfidencePercent(item.confidence, { unitOneIsFull: false })
              ),
              item.lastValidatedAt &&
                h(
                  'span',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  { style: { fontSize: 11, color: C.textMute } },
                  `上次確認 ${item.lastValidatedAt}`
                ),
              item.staleness &&
                h(
                  'span',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  { style: { fontSize: 11, color: C.textMute } },
                  `目前情況 ${describeRuleFreshness(item.staleness)}`
                ),
              item.nextStatus &&
                h(
                  'span',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  { style: { fontSize: 11, color: C.textMute } },
                  `建議轉為 ${item.nextStatus}`
                )
            ),
            (item.evidenceRefs || []).length > 0 &&
              h(
                'div',
                {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  style: { fontSize: 11, color: C.textSec, marginTop: 4 },
                },
                `證據來源：${item.evidenceRefs
                  .slice(0, 3)
                  .map((ref) => ref.label)
                  .join('、')}${item.evidenceRefs.length > 3 ? '…' : ''}`
              )
          )
        )
      )
    })
  )
}

/**
 * Needs Review Section
 * @param {{ needsReview?: any[], onNavigate: (route: string) => void, onExpand: (id: any) => void }} props
 */
export function NeedsReviewSection({ needsReview, onNavigate, onExpand }) {
  if (!needsReview || needsReview.length === 0) return null

  return h(
    Card,
    {
      style: { marginBottom: 8, borderLeft: `3px solid ${alpha(C.up, '40')}` },
    },
    h('div', { style: { ...lbl, color: C.textSec } }, `需要事件驗證 · ${needsReview.length}件`),
    needsReview.map((e) =>
      h(
        'div',
        { key: e.id, style: { marginBottom: 8 } },
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        h('div', { style: { fontSize: 11, fontWeight: 500, color: C.text } }, e.title),
        h(
          'div',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          { style: { fontSize: 12, color: C.textMute } },
          `${e.date} — 預測${e.pred === 'up' ? '看漲' : '看跌'}`
        ),
        h(
          Button,
          {
            onClick: (ev) => {
              ev.stopPropagation()
              onNavigate('news')
              onExpand(e.id)
            },
            style: {
              marginTop: 4,
              padding: '4px 8px',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 5,
              border: `1px solid ${alpha(C.iron, '2a')}`,
              background: 'transparent',
              color: C.textSec,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 12,
              cursor: 'pointer',
            },
          },
          '查看情報脈絡'
        )
      )
    )
  )
}
