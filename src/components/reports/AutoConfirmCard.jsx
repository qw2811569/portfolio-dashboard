// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { Card } from '../common'

const lbl = {
  fontSize: 12,
  color: C.textMute,
  letterSpacing: '0.06em',
  fontWeight: 600,
  marginBottom: 4,
}

/**
 * @param {{ status?: string, confirmation?: { pendingCodes?: any[] } } | null} [state]
 */
function buildAutoConfirmUiState(state = null) {
  switch (state?.status) {
    case 'checking':
      return {
        tone: 'iron',
        summary: '正在檢查 FinMind 收盤後資料。',
      }
    case 'waiting':
      return {
        tone: 'amber',
        summary:
          (state?.confirmation?.pendingCodes?.length || 0) > 0
            ? `已檢查，仍有 ${state.confirmation.pendingCodes.length} 檔尚未完成資料確認。`
            : '已檢查，尚未完成資料確認。',
      }
    case 'cooldown':
      return {
        tone: 'default',
        summary: '為了避免重複打 API，這次沒有再檢查。',
      }
    case 'error':
      return {
        tone: 'amber',
        summary: '自動檢查 FinMind 日終資料時發生問題，這次沒有完成檢查。',
      }
    default:
      return null
  }
}

/**
 * @param {{ state?: any }} props
 */
export function AutoConfirmCard({ state = null }) {
  const uiState = buildAutoConfirmUiState(state)
  if (!uiState) return null

  const toneColor =
    uiState.tone === 'iron' ? C.iron : uiState.tone === 'amber' ? C.amber : C.textMute

  return h(
    Card,
    {
      variant: 'secondary',
      style: {
        marginBottom: 8,
        borderLeft: `3px solid ${
          uiState.tone === 'iron'
            ? alpha(C.iron, '40')
            : uiState.tone === 'amber'
              ? alpha(C.amber, '40')
              : alpha(C.textMute, '35')
        }`,
      },
    },
    h('div', { style: { ...lbl, color: toneColor } }, '自動資料確認'),
    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
    h('div', { style: { fontSize: 12, color: C.textSec, lineHeight: 1.7 } }, uiState.summary)
  )
}
