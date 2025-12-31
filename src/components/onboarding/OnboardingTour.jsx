import { useOverlayIsolation } from '../../hooks/useOverlayIsolation.js'
import { useRef, useState } from 'react'
import { OverlayPortal } from '../common/AppOverlay.jsx'
import { C, alpha } from '../../theme.js'

export const ONBOARDING_STORAGE_KEY = 'pf-onboarding-completed-v1'

const steps = [
  {
    title: '歡迎 · 持倉看板是什麼',
    body: '這裡把持倉、事件、研究與每日分析收斂成同一個投資工作台。',
  },
  {
    title: '先建組合',
    body: '先確認目前組合，之後所有 holdings、事件與報告都會跟著組合保存。',
  },
  {
    title: '加持倉',
    body: '從 Trade 上傳成交、貼文字，或用手動填單新增持倉。',
  },
  {
    title: '看每日分析',
    body: 'Daily 會整理收盤摘要、三個支柱、每檔今日動作與歷史命中率。',
  },
]

/**
 * @param {{ replayToken?: number, onNavigate?: (...args: any[]) => any, key?: string | number }} props
 */
export default function OnboardingTour({ replayToken = 0, onNavigate }) {
  const dialogRef = useRef(null)
  const [open, setOpen] = useState(() => {
    if (replayToken) return true
    // eslint-disable-next-line codebase-rules/no-component-trycatch -- reason: localStorage SSR-safe + user-disabled-storage fallback (Safari private mode throws)
    try {
      return !window.localStorage?.getItem(ONBOARDING_STORAGE_KEY)
    } catch {
      return false
    }
  })
  const [index, setIndex] = useState(0)

  useOverlayIsolation({
    active: open,
    container: () => dialogRef.current,
    initialFocus: () => dialogRef.current,
    onEscape: () => setOpen(false),
  })

  if (!open) return null

  const step = steps[index]
  const isLast = index === steps.length - 1
  const complete = () => {
    window.localStorage?.setItem(ONBOARDING_STORAGE_KEY, new Date().toISOString())
    setOpen(false)
  }
  const next = () => {
    if (index === 1) onNavigate?.('holdings')
    if (index === 2) onNavigate?.('trade')
    if (index === 3) onNavigate?.('daily')
    if (isLast) complete()
    else setIndex((current) => current + 1)
  }

  return (
    <OverlayPortal
      id="onboarding-tour"
      kind="blocking"
      data-testid="onboarding-tour"
      style={{
        display: 'grid',
        placeItems: 'center',
        background: alpha(C.ink, '45'),
        padding: 16,
        overscrollBehavior: 'contain',
        touchAction: 'none',
      }}
      onWheel={(event) => event.preventDefault()}
      onTouchMove={(event) => event.preventDefault()}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        tabIndex={-1}
        style={{
          width: 'min(440px, 100%)',
          // The overlay suppresses page scroll (touchAction:none + preventDefault in
          // onWheel/onTouchMove), so on a short viewport (landscape phone, iOS Safari with
          // the URL bar/keyboard shrinking height) the centered dialog must scroll INTERNALLY
          // or its title clips above the top unrecoverably. Match the sibling modals (Dialogs /
          // trade-disclaimer / thesis-quick-form) which pair centering with max-height +
          // overflow:auto (deep-scan R5).
          maxHeight: 'calc(100dvh - 32px)',
          overflowY: 'auto',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: 8,
          background: C.card,
          border: `1px solid ${C.border}`,
          padding: 16,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          boxShadow: C.shadow,
        }}
      >
        {/* eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03 */}
        <div id="onboarding-title" style={{ color: C.text, fontSize: 18, fontWeight: 800 }}>
          {step.title}
        </div>
        {/* eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03 */}
        <div style={{ color: C.textSec, fontSize: 13, lineHeight: 1.7, marginTop: 10 }}>
          {step.body}
        </div>
        {/* eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03 */}
        <div style={{ color: C.textMute, fontSize: 12, marginTop: 12 }}>
          {index + 1} / {steps.length}
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
          <button type="button" className="ui-btn" onClick={complete}>
            跳過
          </button>
          <button
            type="button"
            className="ui-btn"
            data-testid="onboarding-next"
            onClick={next}
            style={{ flex: 1 }}
          >
            {isLast ? '完成' : '下一步'}
          </button>
        </div>
      </div>
    </OverlayPortal>
  )
}
