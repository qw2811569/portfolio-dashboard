// @ts-check

import { useEffect, useState } from 'react'
import { AUTH_SESSION_BLOCKED_EVENT } from '../../lib/authFetchBoundary.js'

const backdropStyle = {
  position: 'fixed',
  inset: 0,
  zIndex: 10000,
  display: 'grid',
  placeItems: 'center',
  padding: 24,
  background: 'rgba(17, 14, 12, 0.72)',
  backdropFilter: 'blur(6px)',
}

const dialogStyle = {
  width: 'min(420px, 100%)',
  padding: 28,
  border: '1px solid rgba(89, 70, 57, 0.22)',
  borderRadius: 18,
  background: '#fffaf4',
  color: '#2f251f',
  boxShadow: '0 24px 80px rgba(17, 14, 12, 0.3)',
  textAlign: 'center',
}

const buttonStyle = {
  width: '100%',
  marginTop: 18,
  padding: '12px 18px',
  border: 0,
  borderRadius: 10,
  background: '#6f3f2d',
  color: '#fff',
  font: 'inherit',
  fontWeight: 700,
  cursor: 'pointer',
}

/**
 * @param {{status?: string, reason?: string, reloadPage?: () => void}} props
 */
export function AuthExpiredOverlay({
  status = 'auth-required',
  reason = '',
  reloadPage = () => window.location.reload(),
}) {
  const retryable = status === 'retryable-error'
  const title = retryable ? '登入驗證暫時失敗' : '登入已失效，請重新登入'
  const description = retryable
    ? '目前無法確認登入狀態。重試成功前，不會載入舊資料。'
    : '請重新驗證帳號，登入完成後才會載入最新資料。'

  return (
    <div style={backdropStyle}>
      <section
        aria-describedby="pf-auth-session-description"
        aria-labelledby="pf-auth-session-title"
        aria-modal="true"
        data-auth-reason={reason}
        role="alertdialog"
        style={dialogStyle}
      >
        {/* eslint-disable-next-line codebase-rules/no-style-typography -- auth gate renders before app CSS composition */}
        <h1 id="pf-auth-session-title" style={{ margin: 0, fontSize: 24 }}>
          {title}
        </h1>
        {/* eslint-disable-next-line codebase-rules/no-style-typography -- auth gate renders before app CSS composition */}
        <p id="pf-auth-session-description" style={{ margin: '12px 0 0', lineHeight: 1.65 }}>
          {description}
        </p>
        <button type="button" style={buttonStyle} onClick={reloadPage}>
          {retryable ? '重試' : '重新登入'}
        </button>
      </section>
    </div>
  )
}

/** @param {{children: import('react').ReactNode, reloadPage?: () => void}} props */
export function AuthSessionBoundary({ children, reloadPage }) {
  const [blockedState, setBlockedState] = useState(null)

  useEffect(() => {
    /** @param {Event} event */
    const handleBlocked = (event) => {
      const detail = event instanceof CustomEvent ? event.detail : null
      setBlockedState({
        status: detail?.status || 'auth-required',
        reason: detail?.reason || 'session_unauthorized',
      })
    }
    window.addEventListener(AUTH_SESSION_BLOCKED_EVENT, handleBlocked)
    return () => window.removeEventListener(AUTH_SESSION_BLOCKED_EVENT, handleBlocked)
  }, [])

  if (blockedState) {
    return <AuthExpiredOverlay {...blockedState} reloadPage={reloadPage} />
  }
  return children
}
