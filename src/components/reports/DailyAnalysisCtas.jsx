// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { AccuracyGateBlock, Card, Button } from '../common'
import {
  resolveDailyAnalysisErrorGate,
  getDailyAnalysisErrorCopy,
} from '../../lib/dailyReportHelpers.js'

/**
 * Private to this file · only DailyAnalysisErrorSurface composes it.
 * @param {{ error?: any, onRetry?: () => void, analyzing?: boolean, canRunAnalysis?: boolean }} props
 */
function DailyAnalysisErrorCard({ error, onRetry, analyzing, canRunAnalysis = true }) {
  if (!error) return null

  return h(
    Card,
    {
      'data-testid': 'daily-analysis-error',
      role: 'alert',
      style: {
        marginBottom: 8,
        padding: '12px 12px',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        borderRadius: 8,
        border: `1px solid ${alpha(C.down, '34')}`,
        background: alpha(C.down, '08'),
      },
    },
    h(
      'div',
      {
        style: {
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 12,
          color: C.down,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontWeight: 800,
          marginBottom: 6,
        },
      },
      '有一次 AI 分析沒有完成'
    ),
    h(
      'div',
      {
        style: {
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 12,
          color: C.textSec,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          lineHeight: 1.7,
          marginBottom: 10,
        },
      },
      getDailyAnalysisErrorCopy(error)
    ),
    canRunAnalysis !== false && typeof onRetry === 'function'
      ? h(
          Button,
          {
            onClick: onRetry,
            disabled: analyzing,
            style: {
              width: '100%',
              minHeight: 44,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 8,
              border: 'none',
              background: analyzing ? C.subtle : C.cta,
              color: analyzing ? C.textMute : C.onFill,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 13,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontWeight: 800,
              cursor: analyzing ? 'not-allowed' : 'pointer',
            },
          },
          analyzing ? '分析中...' : '重新開始 AI 分析'
        )
      : null
  )
}

/**
 * @param {{ error?: any, onRetry?: () => void, analyzing?: boolean, canRunAnalysis?: boolean, context?: Record<string, unknown> }} props
 */
export function DailyAnalysisErrorSurface({
  error,
  onRetry,
  analyzing,
  canRunAnalysis = true,
  context = {},
}) {
  if (!error) return null
  const gate = resolveDailyAnalysisErrorGate(error, context)
  if (gate) {
    return h(AccuracyGateBlock, {
      reason: gate.reason,
      resource: gate.resource,
      context: {
        ...gate.context,
        loginAvailable: false,
      },
      onRetry: canRunAnalysis !== false ? onRetry : undefined,
    })
  }
  return h(DailyAnalysisErrorCard, { error, onRetry, analyzing, canRunAnalysis })
}
