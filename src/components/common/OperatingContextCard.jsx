// @ts-check
import { createElement as h } from 'react'
import { displayPortfolioName } from '../../lib/portfolioDisplay.js'
import { C, alpha } from '../../theme.js'
import { Badge, Card } from './Base.jsx'

const lbl = {
  fontSize: 12,
  color: C.textMute,
  letterSpacing: '0.06em',
  fontWeight: 600,
  marginBottom: 4,
}

function stripMarkdown(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^>\s?/gm, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(\*|_)(.+?)\1/g, '$2')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/^\s*-{3,}\s*$/gm, ' ')
    .replace(/\|/g, ' ')
}

function truncate(text, max = 120) {
  const normalized = stripMarkdown(text).replace(/\s+/g, ' ').trim()
  if (!normalized) return ''
  return normalized.length > max ? `${normalized.slice(0, max - 1)}...` : normalized
}

function formatAttentionBadgeLabel(
  attentionCount = 0,
  attentionSummary = '',
  labelMode = 'default'
) {
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const count = Math.max(0, Number(attentionCount) || 0)
  if (count <= 0) return ''
  const summary = truncate(attentionSummary, 32)
  if (labelMode === 'explicit')
    return summary ? `影響 ${count} 檔 · ${summary}` : `影響 ${count} 檔`
  return summary ? `需注意 ${count} 檔 · ${summary}` : `需注意 ${count} 檔`
}

function ContextChip({ children, active = false }) {
  return h(
    'span',
    {
      'data-testid': active ? 'operating-context-active-chip' : 'operating-context-chip',
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        padding: '4px 8px',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        borderRadius: 8,
        background: alpha(C.charcoal, '08'),
        border: `1px solid ${alpha(C.charcoal, '16')}`,
        color: C.textSec,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        fontSize: 12,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        fontWeight: 500,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        lineHeight: 1.4,
      },
    },
    active &&
      h(
        'span',
        {
          'aria-hidden': 'true',
          style: {
            color: C.cta,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 8,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1,
          },
        },
        '●'
      ),
    children
  )
}

/**
 * @param {{ context?: any, variant?: any, countLabelMode?: any }} props
 */
export function OperatingContextCard({ context, variant = 'default', countLabelMode = 'default' }) {
  if (!context) return null

  const {
    portfolio,
    portfolioLabel,
    holdingsCount = 0,
    pendingCount = 0,
    attentionCount = 0,
    attentionSummary = '',
    activeEventCount = 0,
    autoReviewedCount = 0,
    autoReviewedCorrect = 0,
    autoReviewedWrong = 0,
    refreshBacklogCount = 0,
    refreshBacklogItems = [],
    headline = '',
    headlineTone = 'calm',
    targetComposition = '',
    lastAnalysisLabel = '',
    latestInsightSummary = '',
    nextActionLabel = '',
    nextActionReason = '',
    focus,
  } = context
  const resolvedPortfolioLabel = displayPortfolioName(portfolio || { displayName: portfolioLabel })
  const explicitCountLabels = countLabelMode === 'explicit'

  const hasSummary =
    nextActionLabel ||
    nextActionReason ||
    latestInsightSummary ||
    focus ||
    holdingsCount > 0 ||
    pendingCount > 0 ||
    activeEventCount > 0 ||
    refreshBacklogCount > 0

  if (!hasSummary) return null

  if (variant === 'home') {
    const headlineText = String(headline || nextActionLabel || '').trim() || '今日持倉 overview'
    const supportingText = String(
      latestInsightSummary || nextActionReason || focus?.summary || ''
    ).trim()
    const headlineColor =
      headlineTone === 'alert' ? C.text : headlineTone === 'watch' ? C.textSec : C.text

    return h(
      Card,
      {
        style: {
          marginBottom: 8,
          background: alpha(C.card, 'f4'),
          border: `1px solid ${C.border}`,
        },
      },
      h(
        'div',
        {
          style: {
            display: 'grid',
            gap: 8,
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'flex-start',
              gap: 8,
              flexWrap: 'wrap',
            },
          },
          h(
            'div',
            { style: { flex: 1, minWidth: 220 } },
            h('div', { style: { ...lbl, color: C.textSec, marginBottom: 4 } }, '今日狀態'),
            h(
              'div',
              {
                'data-testid': 'holdings-home-headline',
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 24,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontWeight: 700,
                  color: headlineColor,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  lineHeight: 1.3,
                  fontFamily: 'var(--font-headline)',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  letterSpacing: '-0.01em',
                },
              },
              headlineText
            ),
            targetComposition ? h('div', null, targetComposition) : null,
            supportingText &&
              h(
                'div',
                {
                  style: {
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 11,
                    color: C.textSec,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    lineHeight: 1.7,
                    marginTop: 4,
                  },
                },
                truncate(supportingText, 140)
              )
          ),
          h(
            'div',
            {
              style: {
                display: 'flex',
                gap: 4,
                flexWrap: 'wrap',
                justifyContent: 'flex-end',
              },
            },
            resolvedPortfolioLabel && h(ContextChip, { active: true }, resolvedPortfolioLabel),
            holdingsCount > 0 && h(ContextChip, null, `持股 ${holdingsCount} 檔`),
            activeEventCount > 0 &&
              h(
                Badge,
                { color: 'amber' },
                explicitCountLabels
                  ? `總事件 ${activeEventCount} 件`
                  : `事件 ${activeEventCount} 件`
              ),
            pendingCount > 0 &&
              h(
                Badge,
                { color: 'amber' },
                `待驗證 ${pendingCount}${explicitCountLabels ? ' 件' : ''}`
              ),
            attentionCount > 0 &&
              h(
                Badge,
                { color: 'iron' },
                formatAttentionBadgeLabel(attentionCount, attentionSummary, countLabelMode)
              ),
            autoReviewedCount > 0 &&
              h(
                Badge,
                { color: 'positive' },
                `自動驗證 ${autoReviewedCorrect}✓ ${autoReviewedWrong}✗`
              )
          )
        ),
        focus &&
          h(
            'div',
            {
              style: {
                padding: '8px 12px',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: C.radii.md,
                background: C.subtle,
                border: `1px solid ${C.borderSub}`,
              },
            },
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                  alignItems: 'center',
                },
              },
              h(
                'div',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                { style: { fontSize: 11, color: C.text, fontWeight: 600 } },
                `${focus.name} (${focus.code})`
              ),
              focus.upsideLabel &&
                h(
                  'span',
                  {
                    style: {
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      fontSize: 12,
                      color: C.textSec,
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      fontWeight: 600,
                    },
                  },
                  focus.upsideLabel
                )
            ),
            focus.summary &&
              h(
                'div',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                { style: { fontSize: 12, color: C.textSec, marginTop: 4, lineHeight: 1.7 } },
                truncate(focus.summary, 96)
              )
          ),
        refreshBacklogCount > 0 &&
          Array.isArray(refreshBacklogItems) &&
          refreshBacklogItems.length > 0 &&
          h(
            'div',
            {
              style: {
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 12,
                color: C.textMute,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                lineHeight: 1.7,
              },
            },
            `目前還有 ${refreshBacklogCount} 檔尚未取得目標價，右上角鈴鐺可以查看明細。`
          )
      )
    )
  }

  return h(
    Card,
    {
      style: {
        marginBottom: 8,
        borderLeft: `3px solid ${alpha(C.positive, '40')}`,
        background: alpha(C.positive, '08'),
      },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: 8,
          flexWrap: 'wrap',
          marginBottom: 8,
        },
      },
      h(
        'div',
        { style: { flex: 1, minWidth: 220 } },
        h('div', { style: { ...lbl, color: C.textSec, marginBottom: 4 } }, '現在先看這裡'),
        nextActionLabel &&
          h(
            'div',
            {
              style: {
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 14,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontWeight: 600,
                color: C.text,
                marginBottom: 4,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                lineHeight: 1.5,
              },
            },
            nextActionLabel
          ),
        nextActionReason &&
          h(
            'div',
            {
              style: {
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 11,
                color: C.textSec,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                lineHeight: 1.7,
              },
            },
            truncate(nextActionReason, 120)
          )
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            gap: 4,
            flexWrap: 'wrap',
            justifyContent: 'flex-end',
          },
        },
        resolvedPortfolioLabel && h(ContextChip, { active: true }, resolvedPortfolioLabel),
        holdingsCount > 0 && h(ContextChip, null, `持股 ${holdingsCount} 檔`),
        activeEventCount > 0 &&
          h(
            Badge,
            { color: 'amber' },
            explicitCountLabels ? `總事件 ${activeEventCount} 件` : `事件 ${activeEventCount} 件`
          ),
        pendingCount > 0 &&
          h(
            Badge,
            { color: 'amber' },
            explicitCountLabels ? `待驗證 ${pendingCount} 件` : `先看 ${pendingCount}`
          ),
        attentionCount > 0 &&
          h(
            Badge,
            { color: 'iron' },
            formatAttentionBadgeLabel(attentionCount, attentionSummary, countLabelMode)
          ),
        refreshBacklogCount > 0 &&
          h(Badge, { color: 'iron' }, `還有 ${refreshBacklogCount} 檔尚未取得目標價`),
        autoReviewedCount > 0 &&
          h(Badge, { color: 'positive' }, `自動驗證 ${autoReviewedCorrect}✓ ${autoReviewedWrong}✗`)
      )
    ),
    focus &&
      h(
        'div',
        {
          style: {
            marginBottom: latestInsightSummary ? 8 : 0,
            padding: '8px 12px',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 8,
            background: C.card,
            border: `1px solid ${C.borderSub}`,
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap',
              alignItems: 'center',
            },
          },
          h(
            'div',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            { style: { fontSize: 11, color: C.text, fontWeight: 600 } },
            `先盯這檔：${focus.name} (${focus.code})`
          ),
          focus.upsideLabel &&
            h(
              'span',
              {
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 12,
                  color: C.textSec,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontWeight: 600,
                },
              },
              focus.upsideLabel
            )
        ),
        focus.summary &&
          h(
            'div',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            { style: { fontSize: 12, color: C.textSec, marginTop: 4, lineHeight: 1.7 } },
            truncate(focus.summary, 90)
          )
      ),
    latestInsightSummary &&
      h(
        'div',
        {
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 12,
            color: C.textSec,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1.7,
          },
        },
        h('span', { style: { color: C.textMute } }, '上次收盤怎麼看'),
        ' · ',
        truncate(latestInsightSummary, 140),
        lastAnalysisLabel ? ` (${lastAnalysisLabel})` : ''
      )
  )
}
