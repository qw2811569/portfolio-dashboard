// @ts-check
// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ErrorBoundary } from '../../src/components/ErrorBoundary.jsx'
import {
  captureClientDiagnostic,
  uploadCachedClientDiagnostics,
} from '../../src/lib/runtimeLogger.js'

vi.mock('../../src/lib/runtimeLogger.js', () => ({
  captureClientDiagnostic: vi.fn(() => ({
    id: 'diag_test_123',
    delivery: Promise.resolve('sent'),
  })),
  uploadCachedClientDiagnostics: vi.fn(() => Promise.resolve({ ok: true, accepted: 2, stored: 2 })),
}))

describe('components/ErrorBoundary', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('shows a safe diagnostic id instead of raw exception text', () => {
    let boundary = null
    const hiddenError = new Error('HiddenDiagnosticToken42')

    render(
      <ErrorBoundary
        ref={(node) => {
          boundary = node
        }}
        title="測試區塊"
      >
        <div>正常內容</div>
      </ErrorBoundary>
    )

    act(() => {
      boundary.setState(ErrorBoundary.getDerivedStateFromError(hiddenError))
      boundary.componentDidCatch(hiddenError, { componentStack: 'HiddenStackFrame' })
    })

    expect(screen.getByText('測試區塊 發生錯誤')).toBeInTheDocument()
    expect(screen.getByText(/診斷編號：diag_test_123/)).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(
      /HiddenDiagnosticToken42|HiddenStackFrame|Error:/i
    )
    expect(captureClientDiagnostic).toHaveBeenCalledWith(
      'error-boundary',
      expect.any(Error),
      expect.objectContaining({ title: '測試區塊' })
    )
  })

  it('uploads locally cached diagnostics from the footer action', async () => {
    let boundary = null
    const hiddenError = new Error('HiddenDiagnosticToken99')

    render(
      <ErrorBoundary
        ref={(node) => {
          boundary = node
        }}
        title="測試區塊"
      >
        <div>正常內容</div>
      </ErrorBoundary>
    )

    await act(async () => {
      boundary.setState(ErrorBoundary.getDerivedStateFromError(hiddenError))
      boundary.componentDidCatch(hiddenError, { componentStack: 'HiddenStackFrame' })
    })

    await act(async () => {
      screen.getByText('上傳本機歷史紀錄').click()
    })

    expect(uploadCachedClientDiagnostics).toHaveBeenCalled()
    expect(screen.getByText('已上傳 2 筆')).toBeInTheDocument()
  })
})
