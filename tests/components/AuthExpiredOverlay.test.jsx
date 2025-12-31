import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  AuthExpiredOverlay,
  AuthSessionBoundary,
} from '../../src/components/common/AuthExpiredOverlay.jsx'
import { AUTH_SESSION_BLOCKED_EVENT } from '../../src/lib/authFetchBoundary.js'

describe('AuthExpiredOverlay', () => {
  it('is blocking, has no dismiss action, and reloads from the primary action', () => {
    const reloadPage = vi.fn()
    render(<AuthExpiredOverlay status="auth-required" reloadPage={reloadPage} />)

    expect(screen.getByRole('alertdialog')).toHaveTextContent('登入已失效，請重新登入')
    expect(screen.queryByRole('button', { name: '稍後' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重新登入' }))
    expect(reloadPage).toHaveBeenCalledTimes(1)
  })

  it('replaces cached app content after a blocking auth event', () => {
    render(
      <AuthSessionBoundary reloadPage={() => {}}>
        <div>舊快取內容</div>
      </AuthSessionBoundary>
    )
    expect(screen.getByText('舊快取內容')).toBeInTheDocument()

    act(() => {
      window.dispatchEvent(
        new CustomEvent(AUTH_SESSION_BLOCKED_EVENT, {
          detail: { status: 'auth-required', reason: 'basic_auth_required' },
        })
      )
    })

    expect(screen.queryByText('舊快取內容')).not.toBeInTheDocument()
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
  })
})
