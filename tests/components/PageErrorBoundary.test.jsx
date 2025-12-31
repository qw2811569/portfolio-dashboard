// @vitest-environment jsdom

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { createElement as h } from 'react'
import { ErrorBoundary } from '../../src/components/ErrorBoundary.jsx'

vi.mock('../../src/lib/runtimeLogger.js', () => ({
  captureClientDiagnostic: vi.fn(() => ({ id: 'diag_page_test' })),
}))

let originalConsoleError
beforeAll(() => {
  originalConsoleError = console.error
  console.error = () => {}
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function ThrowingPanel() {
  throw new Error('panel-blew-up')
}

describe('per-page ErrorBoundary (Phase D.4)', () => {
  it.each([
    { scope: 'page-dashboard', title: '持倉看板' },
    { scope: 'page-daily', title: '每日盤後' },
    { scope: 'page-events', title: '事件追蹤' },
    { scope: 'page-holdings', title: '個股總覽' },
    { scope: 'page-log', title: '交易日誌' },
    { scope: 'page-news', title: '情報脈絡' },
    { scope: 'page-overview', title: '組合總覽' },
    { scope: 'page-research', title: '深度研究' },
    { scope: 'page-trade', title: '上傳成交' },
    { scope: 'page-watchlist', title: '觀察清單' },
  ])('renders fallback with title="$title" when child throws ($scope)', ({ scope, title }) => {
    render(h(ErrorBoundary, { scope, title }, h(ThrowingPanel)))

    expect(screen.getByText(`${title} 發生錯誤`)).toBeInTheDocument()
    expect(screen.getByText(/診斷編號：diag_page_test/)).toBeInTheDocument()
    expect(screen.getByText('重試區塊')).toBeInTheDocument()
  })
})
