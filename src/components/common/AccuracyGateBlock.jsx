// @ts-check
import { createElement as h, useMemo } from 'react'
import { C, alpha } from '../../theme.js'
import { buildAccuracyGateBlockModel } from '../../lib/accuracyGateUi.js'
import { Button, Card } from './Base.jsx'

const lbl = {
  fontSize: 11,
  color: C.textMute,
  letterSpacing: '0.18em',
  fontWeight: 600,
  marginBottom: 4,
}

/**
 * @param {{
 *   reason?: any,
 *   resource?: any,
 *   onRetry?: any,
 *   onLogin?: any,
 *   onDismiss?: any,
 *   context?: any,
 *   retryDisabled?: any,
 *   loginHref?: any,
 *   enableLogin?: any,
 * }} props
 */
export function AccuracyGateBlock({
  reason,
  resource,
  onRetry,
  onLogin,
  onDismiss,
  context = {},
  retryDisabled = false,
  loginHref = '',
  enableLogin = false,
  // P5 #3 R2 (Codex hostile-UX P1): mandatory compliance gates pass
  // `enableDismiss={false}` so the user does not see a `晚一點再看`
  // button that secretly does nothing. Default true for back-compat
  // with retry-style gates that DO need a dismiss escape hatch.
  enableDismiss = true,
}) {
  const hasLoginAction = Boolean(enableLogin && (loginHref || typeof onLogin === 'function'))
  const copy = buildAccuracyGateBlockModel({
    reason,
    resource,
    context: {
      ...context,
      loginAvailable: context.loginAvailable ?? hasLoginAction,
      retryDisabled: retryDisabled || context.retryDisabled,
    },
  })
  const resolvedLoginHref = useMemo(() => {
    if (loginHref) return loginHref
    return ''
  }, [loginHref])

  return h(
    Card,
    {
      'data-testid': 'accuracy-gate-block',
      'data-reason': copy.reason,
      'data-resource': copy.resource,
      style: {
        marginBottom: 8,
        borderLeft: `3px solid ${alpha(C.amber, '60')}`,
        background: alpha(C.card, 'f6'),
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
        null,
        h(
          'div',
          { style: { ...lbl, color: C.textSec } },
          `${copy.resourceLabel} · ${copy.reasonLabel}`
        ),
        h(
          'div',
          {
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 14,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontWeight: 700,
              color: C.text,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              lineHeight: 1.5,
            },
          },
          copy.headline
        )
      )
    ),
    h(
      'div',
      {
        style: {
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 12,
          color: C.textSec,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          lineHeight: 1.8,
          marginBottom: 12,
        },
      },
      copy.body
    ),
    h(
      'div',
      {
        style: {
          display: 'flex',
          gap: 8,
          flexWrap: 'wrap',
        },
      },
      enableDismiss &&
        h(
          Button,
          {
            'data-testid': 'accuracy-gate-dismiss',
            onClick: () => onDismiss?.(),
            variant: 'ghost',
            color: 'default',
            size: 'sm',
            style: {
              minHeight: 44,
              padding: '10px 14px',
            },
          },
          '晚一點再看'
        ),
      copy.requiresLogin && hasLoginAction
        ? resolvedLoginHref
          ? h(
              'a',
              {
                'data-testid': 'accuracy-gate-login',
                href: resolvedLoginHref,
                style: {
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  minWidth: 44,
                  minHeight: 44,
                  padding: '10px 14px',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  borderRadius: 8,
                  border: `1px solid ${alpha(C.amber, '2a')}`,
                  background: alpha(C.amber, '12'),
                  color: C.textSec,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 12,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontWeight: 600,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  letterSpacing: '0.18em',
                  textDecoration: 'none',
                },
              },
              '前往登入'
            )
          : h(
              Button,
              {
                'data-testid': 'accuracy-gate-login',
                onClick: () => onLogin?.(),
                variant: 'ghost',
                color: 'amber',
                size: 'sm',
                style: {
                  minHeight: 44,
                  padding: '10px 14px',
                },
              },
              '前往登入'
            )
        : typeof onRetry === 'function'
          ? h(
              Button,
              {
                'data-testid': 'accuracy-gate-retry',
                onClick: () => onRetry(),
                disabled: copy.retryDisabled,
                variant: 'ghost',
                color: 'amber',
                size: 'sm',
                style: {
                  minHeight: 44,
                  padding: '10px 14px',
                },
              },
              copy.retryDisabled ? '稍後再試' : '重試'
            )
          : null /* Phase 7 R2 (Codex P2): omit retry when no handler — was rendering as disabled button in readOnly route-shell */
    )
  )
}
