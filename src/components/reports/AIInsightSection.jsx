// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { AccuracyGateBlock, Card, Button, MarkdownText } from '../common'
import StreamingText from '../common/StreamingText.jsx'

const lbl = {
  fontSize: 12,
  color: C.textMute,
  letterSpacing: '0.06em',
  fontWeight: 600,
  marginBottom: 4,
}

/**
 * AI Insight Section (with feedback buttons)
 * @param {{
 *   insight?: string,
 *   date?: string,
 *   time?: string,
 *   onFeedback?: (signal: string) => void,
 *   accuracyGate?: any,
 *   onRetry?: any,
 *   onDismiss?: any,
 *   variant?: 'compact' | 'report',
 *   streaming?: boolean,
 * }} props
 */
export function AIInsightSection({
  insight,
  date,
  time,
  onFeedback,
  accuracyGate = null,
  onRetry = null,
  onDismiss = null,
  variant = 'compact',
  streaming = false,
}) {
  if (accuracyGate) {
    return h(AccuracyGateBlock, {
      reason: accuracyGate.reason,
      resource: accuracyGate.resource,
      context: {
        ...accuracyGate.context,
        loginAvailable: false,
      },
      onRetry,
      onDismiss,
    })
  }

  if (!insight) return null
  const isReport = variant === 'report'

  return h(
    Card,
    {
      'data-testid': isReport ? 'daily-ai-report-card' : undefined,
      style: isReport
        ? {
            marginBottom: 24,
            padding: 'clamp(22px, 3vw, 34px)',
            borderRadius: 18,
            border: `1px solid ${alpha(C.ink, '16')}`,
            borderTop: `4px solid ${C.cta}`,
            background: `linear-gradient(180deg, ${alpha(C.raised, 'fc')} 0%, ${alpha(C.surface, 'f4')} 100%)`,
            boxShadow: `inset 0 1px 0 ${alpha(C.boneSoft, 'd8')}, 0 18px 42px ${alpha(C.ink, '10')}`,
          }
        : { marginBottom: 8, borderLeft: `3px solid ${alpha(C.neutralIron, '40')}` },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: isReport ? 'flex-start' : 'center',
          gap: 12,
          marginBottom: isReport ? 18 : 4,
          flexWrap: 'wrap',
        },
      },
      h(
        'div',
        null,
        h(
          'div',
          {
            className: 'caps',
            style: {
              ...lbl,
              color: isReport ? C.cta : C.neutralIron,
              marginBottom: isReport ? 8 : 0,
            },
          },
          isReport ? 'AI CLOSE REPORT' : 'AI 策略分析'
        ),
        isReport &&
          h(
            'div',
            {
              className: 'serif',
              style: {
                color: C.text,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 'clamp(28px, 3vw, 42px)',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                lineHeight: 1.08,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                letterSpacing: 0,
              },
            },
            '收盤分析報告'
          )
      ),
      h(
        'span',
        {
          className: 'num',
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: isReport ? 12 : 12,
            color: C.textMute,
            background: isReport ? alpha(C.ink, '08') : C.subtle,
            border: isReport ? `1px solid ${alpha(C.ink, '10')}` : 'none',
            padding: isReport ? '8px 12px' : '4px 8px',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: isReport ? 999 : 4,
          },
        },
        `${date} ${time}`
      )
    ),
    isReport && streaming
      ? h(StreamingText, {
          text: insight,
          streaming: true,
          as: 'div',
          'data-testid': 'daily-ai-report-stream',
          style: {
            maxWidth: '100%',
            overflowWrap: 'anywhere',
            wordBreak: 'break-word',
            whiteSpace: 'pre-wrap',
            color: C.text,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 16,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1.86,
            fontFamily: 'var(--font-body)',
          },
        })
      : h(MarkdownText, {
          text: insight,
          color: isReport ? undefined : C.textSec,
          variant: isReport ? 'report' : 'compact',
          'data-testid': isReport ? 'daily-ai-report-markdown' : undefined,
          style: isReport
            ? {
                display: 'block',
                maxHeight: 'none',
                overflow: 'visible',
              }
            : null,
        }),
    h(
      'div',
      {
        style: {
          display: 'flex',
          gap: 8,
          marginTop: isReport ? 18 : 8,
          paddingTop: isReport ? 14 : 8,
          borderTop: `1px solid ${isReport ? C.border : C.borderSub}`,
          flexWrap: 'wrap',
        },
      },
      h(
        'span',
        {
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: isReport ? 13 : 12,
            color: C.textMute,
            alignSelf: 'center',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1.5,
          },
        },
        '這次分析有幫助嗎？'
      ),
      h(
        Button,
        {
          onClick: () => onFeedback && onFeedback('helpful'),
          style: {
            padding: '4px 8px',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 5,
            border: `1px solid ${alpha(C.up, '30')}`,
            background: alpha(C.up, '10'),
            color: C.textSec,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 14,
            cursor: 'pointer',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1,
          },
        },
        '👍'
      ),
      h(
        Button,
        {
          onClick: () => onFeedback && onFeedback('misleading'),
          style: {
            padding: '4px 8px',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 5,
            border: `1px solid ${alpha(C.down, '30')}`,
            background: alpha(C.down, '10'),
            color: C.down,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 14,
            cursor: 'pointer',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1,
          },
        },
        '👎'
      )
    )
  )
}
