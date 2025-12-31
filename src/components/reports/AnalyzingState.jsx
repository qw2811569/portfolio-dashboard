// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { Card } from '../common'

/**
 * Analyzing state — with spinner and step progress
 * @param {{ step?: string, progress?: { currentStep?: number, totalSteps?: number, label?: string, percentEstimate?: number } | null }} props
 */
export function AnalyzingState({ step, progress = null }) {
  const rawPercent = Number(progress?.percentEstimate)
  const hasProgress = Number.isFinite(rawPercent)
  const percent = hasProgress ? Math.max(0, Math.min(100, Math.round(rawPercent))) : 60
  const label = progress?.label || step || '準備中...'
  const stepCount =
    Number.isFinite(Number(progress?.currentStep)) && Number.isFinite(Number(progress?.totalSteps))
      ? `步驟 ${Number(progress.currentStep)} / ${Number(progress.totalSteps)}`
      : ''

  return h(
    Card,
    {
      style: {
        textAlign: 'center',
        padding: '48px 16px',
        background: alpha(C.ink, '08'),
      },
    },
    // Spinning loader
    h('div', {
      style: {
        width: 36,
        height: 36,
        margin: '0 auto 16px',
        border: `3px solid ${alpha(C.ink, '20')}`,
        borderTop: `3px solid ${C.ink}`,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        borderRadius: '50%',
        animation: 'spin 1s linear infinite',
      },
    }),
    h(
      'div',
      {
        style: {
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 13,
          color: C.text,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontWeight: 600,
          marginBottom: 8,
        },
      },
      '正在進行收盤分析'
    ),
    // Step indicator
    h(
      'div',
      {
        style: {
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 11,
          color: C.textSec,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontWeight: 500,
          marginBottom: 12,
          minHeight: 16,
        },
      },
      label
    ),
    stepCount
      ? h(
          'div',
          {
            className: 'num',
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 10,
              color: C.textMute,
              marginBottom: 8,
            },
          },
          stepCount
        )
      : null,
    // Progress bar
    h(
      'div',
      {
        style: {
          maxWidth: 240,
          margin: '0 auto',
          height: 4,
          background: C.subtle,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: 2,
          overflow: 'hidden',
        },
      },
      h('div', {
        'data-testid': 'daily-analysis-progress-bar',
        role: 'progressbar',
        'aria-valuemin': 0,
        'aria-valuemax': 100,
        'aria-valuenow': percent,
        style: {
          height: '100%',
          width: `${percent}%`,
          background: C.ink,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: 2,
          animation: hasProgress ? 'none' : 'indeterminate 1.8s ease-in-out infinite',
        },
      })
    ),
    h(
      'div',
      {
        style: {
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 12,
          color: C.textMute,
          marginTop: 8,
        },
      },
      'AI 正在分析持股、事件與市場變化'
    )
  )
}
