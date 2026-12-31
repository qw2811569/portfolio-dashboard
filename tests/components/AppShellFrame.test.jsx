import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/components/AppPanels.jsx', () => ({
  default: ({ tab }) => <div>panel:{tab}</div>,
}))

vi.mock('../../src/components/Header.jsx', () => ({
  default: ({ onOpenOnboarding, tab }) => (
    <div>
      header:{tab}
      <button type="button" data-testid="onboarding-help" onClick={onOpenOnboarding}>
        help
      </button>
    </div>
  ),
}))

vi.mock('../../src/components/ErrorBoundary.jsx', () => ({
  ErrorBoundary: ({ children }) => <>{children}</>,
}))

vi.mock('../../src/components/common/index.js', () => ({
  ConfirmDialog: ({ open, title }) => (open ? <div>confirm:{title}</div> : null),
}))

vi.mock('../../src/components/common/CmdKPalette.jsx', () => ({
  default: () => <div data-testid="cmd-k-palette">cmd-k</div>,
}))

vi.mock('../../src/components/onboarding/OnboardingTour.jsx', () => ({
  default: () => <div data-testid="onboarding-tour">onboarding</div>,
}))

vi.mock('../../src/contexts/PortfolioPanelsContext.jsx', () => ({
  PortfolioPanelsProvider: ({ children }) => <>{children}</>,
}))

import AppShellFrame from '../../src/components/AppShellFrame.jsx'

function renderReadyAppShellFrame({ headerProps = {}, panelsProps = {}, ...props } = {}) {
  return render(
    <AppShellFrame
      ready
      loadingMessage="載入中..."
      loadingState={null}
      headerBoundaryCopy={{ title: 'header', description: 'desc' }}
      headerProps={{ tab: 'holdings', ...headerProps }}
      panelsData={{}}
      panelsActions={{}}
      panelsProps={{
        viewMode: 'portfolio',
        overviewViewMode: 'overview',
        tab: 'holdings',
        errorBoundaryCopy: {},
        ...panelsProps,
      }}
      confirmDialogProps={{ open: false }}
      {...props}
    />
  )
}

describe('components/AppShellFrame.jsx', () => {
  afterEach(() => {
    window.history.replaceState({}, '', '/')
    delete document.documentElement.dataset.screenshotParityCapture
  })

  it('renders loading state after the splash-hold window when runtime is still not ready', async () => {
    // PR #417: splash render is debounced 500 ms to avoid a visible
    // "splash → real app" swap on fast cold boots. The splash content
    // appears only after the hold window expires.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      render(
        <AppShellFrame
          ready={false}
          loadingMessage="載入中..."
          loadingState={{
            phase: 'load-snapshot',
            title: '正在載入本機投組',
            detail: '讀取持倉、事件與分析快照',
            elapsedMs: 2200,
          }}
          headerBoundaryCopy={{ title: 'header', description: 'desc' }}
          headerProps={{}}
          panelsData={{}}
          panelsActions={{}}
          panelsProps={{ viewMode: 'portfolio', overviewViewMode: 'overview', tab: 'holdings' }}
          confirmDialogProps={{ open: false }}
        />
      )

      // Inside the 500 ms hold window the splash content stays hidden;
      // an invisible placeholder shell holds the background.
      expect(screen.queryByText('正在載入本機投組')).toBeNull()
      expect(screen.getByTestId('app-shell-splash-hold')).toBeInTheDocument()

      // Advance past the hold window.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500)
      })

      expect(screen.getByText('正在載入本機投組')).toBeInTheDocument()
      expect(screen.getByText('讀取持倉、事件與分析快照')).toBeInTheDocument()
      expect(screen.getByText('持倉看板')).toBeInTheDocument()
      expect(screen.queryByTestId('app-shell-splash-hold')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('PR #417: splash never appears if ready flips within the debounce window', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const { rerender } = render(
        <AppShellFrame
          ready={false}
          loadingMessage="載入中..."
          loadingState={{ title: '正在載入本機投組', detail: '讀取...', elapsedMs: 0 }}
          headerBoundaryCopy={{ title: 'header', description: 'desc' }}
          headerProps={{}}
          panelsData={{}}
          panelsActions={{}}
          panelsProps={{ viewMode: 'portfolio', overviewViewMode: 'overview', tab: 'holdings' }}
          confirmDialogProps={{ open: false }}
        />
      )

      // Still in the hold window — invisible placeholder, no splash text.
      expect(screen.queryByText('正在載入本機投組')).toBeNull()
      expect(screen.getByTestId('app-shell-splash-hold')).toBeInTheDocument()

      // Advance 200 ms (still inside the 500 ms window).
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200)
      })

      // Bootstrap finishes before the hold window expires — splash never
      // mounts and the user transitions straight to the real app.
      rerender(
        <AppShellFrame
          ready
          loadingMessage="載入中..."
          loadingState={null}
          headerBoundaryCopy={{ title: 'header', description: 'desc' }}
          headerProps={{ tab: 'holdings' }}
          panelsData={{}}
          panelsActions={{}}
          panelsProps={{
            viewMode: 'portfolio',
            overviewViewMode: 'overview',
            tab: 'research',
            errorBoundaryCopy: {},
          }}
          confirmDialogProps={{ open: false }}
        />
      )

      expect(screen.queryByText('正在載入本機投組')).toBeNull()
      expect(screen.queryByTestId('app-shell-splash-hold')).toBeNull()
      expect(screen.getByText('header:holdings')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('renders header, panels and confirm dialog when ready', () => {
    render(
      <AppShellFrame
        ready
        loadingMessage="載入中..."
        loadingState={null}
        headerBoundaryCopy={{ title: 'header', description: 'desc' }}
        headerProps={{ tab: 'holdings' }}
        panelsData={{}}
        panelsActions={{}}
        panelsProps={{
          viewMode: 'portfolio',
          overviewViewMode: 'overview',
          tab: 'research',
          errorBoundaryCopy: {},
        }}
        confirmDialogProps={{ open: true, title: '確認' }}
      />
    )

    expect(screen.getByText('header:holdings')).toBeInTheDocument()
    expect(screen.getByText('panel:research')).toBeInTheDocument()
    expect(screen.getByText('confirm:確認')).toBeInTheDocument()
  })

  it('keeps holdings conflict actions persistently available until an action resolves it', async () => {
    const adoptCloudHoldings = vi.fn().mockResolvedValue({ status: 'adopted' })
    const overwriteCloudWithLocal = vi.fn().mockResolvedValue({ status: 'saved' })

    renderReadyAppShellFrame({
      holdingsSync: {
        conflict: { kind: 'concurrent', cloudVersion: 'cloud-v2' },
        adoptCloudHoldings,
        overwriteCloudWithLocal,
      },
    })

    expect(screen.getByTestId('holdings-sync-conflict')).toBeInTheDocument()
    expect(screen.getByText('本機與雲端持倉同時有變更')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '採用雲端' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '以本機覆寫' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '手動合併後儲存' })).toBeNull()
    expect(screen.queryByText(/先在持倉頁整理好內容/)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '採用雲端' }))
    await waitFor(() => expect(adoptCloudHoldings).toHaveBeenCalledTimes(1))
    expect(screen.getByTestId('holdings-sync-conflict')).toBeInTheDocument()
  })

  it('lists concrete conflict diffs capped at 5 per side and tolerates legacy conflicts without diff', () => {
    const adoptCloudHoldings = vi.fn()
    const overwriteCloudWithLocal = vi.fn()
    renderReadyAppShellFrame({
      holdingsSync: {
        conflict: {
          kind: 'concurrent',
          cloudVersion: 'v2',
          diff: {
            localOnly: [
              { code: '9901', name: '測試甲', qty: 1000 },
              { code: '9902', name: '測試乙', qty: 2000 },
              { code: '9903', name: '測試丙', qty: 3000 },
              { code: '9904', name: '測試丁', qty: 4000 },
              { code: '9905', name: '測試戊', qty: 5000 },
            ],
            localOnlyMore: 2,
            cloudOnly: [{ code: '9908', name: '雲端甲', qty: 1500 }],
            cloudOnlyMore: 0,
            qtyChanged: [{ code: '2330', name: '台積電', localQty: 2000, cloudQty: 1000 }],
            qtyChangedMore: 0,
          },
        },
        adoptCloudHoldings,
        overwriteCloudWithLocal,
      },
    })

    const diffList = screen.getByTestId('holdings-sync-conflict-diff')
    expect(diffList).toHaveTextContent('按「採用雲端」，這台的')
    expect(diffList).toHaveTextContent('測試甲 1,000 股')
    expect(diffList).toHaveTextContent('還有 2 檔')
    expect(diffList).toHaveTextContent('按「以本機覆寫」，主機的 雲端甲 1,500 股 會不見。')
    expect(diffList).toHaveTextContent('兩邊股數不同：台積電（這台 2,000 股／主機 1,000 股）。')
  })

  it('shows 清單可能不完整 and hides stale diff list when diffIncomplete is true', () => {
    renderReadyAppShellFrame({
      holdingsSync: {
        conflict: {
          kind: 'concurrent',
          cloudVersion: 'v2',
          diffIncomplete: true,
          diff: {
            localOnly: [{ code: '9901', name: '測試甲', qty: 1000 }],
          },
        },
        adoptCloudHoldings: vi.fn().mockResolvedValue({ status: 'adopted' }),
        overwriteCloudWithLocal: vi.fn().mockResolvedValue({ status: 'saved' }),
      },
    })

    expect(screen.getByTestId('holdings-sync-conflict-incomplete')).toHaveTextContent(
      '清單可能不完整'
    )
    expect(screen.queryByTestId('holdings-sync-conflict-diff')).toBeNull()
  })

  it('renders shrink confirmation copy and two buttons for 5->2 and 2->0 guards', () => {
    const adoptCloudHoldings = vi.fn().mockResolvedValue({ status: 'adopted' })
    const overwriteCloudWithLocal = vi.fn().mockResolvedValue({ status: 'saved' })

    const view = renderReadyAppShellFrame({
      holdingsSync: {
        conflict: { kind: 'shrink', cloudVersion: 'v5', cloudCount: 5, localCount: 2 },
        adoptCloudHoldings,
        overwriteCloudWithLocal,
      },
    })

    expect(
      screen.getByText('這次會把主機的持股從 5 檔改成 2 檔，先擋下來等你確認')
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '確定存到主機' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '改回主機的' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '手動合併後儲存' })).toBeNull()

    view.unmount()
    renderReadyAppShellFrame({
      holdingsSync: {
        conflict: { kind: 'shrink', cloudVersion: 'v5', cloudCount: 2, localCount: 0 },
        adoptCloudHoldings,
        overwriteCloudWithLocal,
      },
    })
    expect(screen.getByText('這次會把持股清空，先擋下來等你確認')).toBeInTheDocument()
  })

  it('renders same-holdings-trades banner with both devices trades and only one acknowledge button', async () => {
    const adoptCloudHoldings = vi.fn()
    const overwriteCloudWithLocal = vi.fn()
    const acknowledgeHoldingsConflict = vi.fn().mockResolvedValue({ status: 'acknowledged' })

    renderReadyAppShellFrame({
      holdingsSync: {
        conflict: {
          kind: 'same-holdings-trades',
          cloudVersion: 'v2',
          localTrades: [
            { date: '2026/12/30', code: '2330', name: '台積電', action: '賣出', qty: 1500 },
          ],
          remoteTrades: [
            { date: '2026/12/30', code: '2317', name: '鴻海', action: '買進', qty: null },
          ],
        },
        adoptCloudHoldings,
        overwriteCloudWithLocal,
        acknowledgeHoldingsConflict,
      },
    })

    const banner = screen.getByTestId('holdings-sync-conflict')
    expect(banner).toHaveTextContent('兩邊持股剛好一樣，但只算了一次')
    expect(banner).toHaveTextContent('請對一下持股再改，系統沒有自動改股數。')
    expect(banner.textContent).not.toContain('只扣了一次')
    const tradeList = screen.getByTestId('holdings-sync-conflict-trades')
    expect(tradeList).toHaveTextContent('這台記的：2026/12/30 台積電 賣出 1,500 股')
    expect(tradeList).toHaveTextContent('另一台記的：2026/12/30 鴻海 買進 股數不明')
    expect(screen.queryByTestId('holdings-sync-conflict-diff')).toBeNull()
    expect(screen.queryByTestId('holdings-sync-conflict-incomplete')).toBeNull()

    const ackButton = screen.getByTestId('holdings-sync-ack')
    expect(ackButton).toHaveTextContent('我對過了')
    expect(screen.queryByRole('button', { name: '採用雲端' })).toBeNull()
    expect(screen.queryByRole('button', { name: '以本機覆寫' })).toBeNull()
    expect(screen.queryByRole('button', { name: '確定存到主機' })).toBeNull()
    expect(screen.queryByRole('button', { name: '改回主機的' })).toBeNull()

    fireEvent.click(ackButton)
    await waitFor(() => expect(acknowledgeHoldingsConflict).toHaveBeenCalledTimes(1))
    expect(adoptCloudHoldings).not.toHaveBeenCalled()
    expect(overwriteCloudWithLocal).not.toHaveBeenCalled()
  })

  it('shows pending-details copy when remoteTradeBatches are known but tradeLog has not arrived', () => {
    renderReadyAppShellFrame({
      holdingsSync: {
        conflict: {
          kind: 'same-holdings-trades',
          cloudVersion: 'v2',
          localTrades: [
            { date: '2026/12/30', code: '2330', name: '台積電', action: '賣出', qty: 500 },
          ],
          remoteTrades: [],
          remoteTradeBatches: ['2026-12-30T02:05:00.000Z'],
        },
        adoptCloudHoldings: vi.fn(),
        overwriteCloudWithLocal: vi.fn(),
        acknowledgeHoldingsConflict: vi.fn().mockResolvedValue({ status: 'acknowledged' }),
      },
    })

    const tradeList = screen.getByTestId('holdings-sync-conflict-trades')
    expect(tradeList).toHaveTextContent('這台記的：2026/12/30 台積電 賣出 500 股')
    expect(tradeList).toHaveTextContent('另一台記的：明細還沒傳到這台')
  })

  it('shows unknown-batches copy when remoteTradeBatches cannot be determined', () => {
    renderReadyAppShellFrame({
      holdingsSync: {
        conflict: {
          kind: 'same-holdings-trades',
          cloudVersion: 'v2',
          localTrades: [
            { date: '2026/12/30', code: '2330', name: '台積電', action: '賣出', qty: 500 },
          ],
          remoteTrades: [],
        },
        adoptCloudHoldings: vi.fn(),
        overwriteCloudWithLocal: vi.fn(),
        acknowledgeHoldingsConflict: vi.fn().mockResolvedValue({ status: 'acknowledged' }),
      },
    })

    const tradeList = screen.getByTestId('holdings-sync-conflict-trades')
    expect(tradeList).toHaveTextContent('這台記的：2026/12/30 台積電 賣出 500 股')
    expect(tradeList).toHaveTextContent('另一台也記了成交，請看交易日誌')
  })

  it('does not show network error copy when overwrite transitions into same-holdings-trades', async () => {
    const overwriteSame = vi.fn().mockResolvedValue({
      status: 'conflict',
      meta: { conflict: { kind: 'same-holdings-trades', cloudVersion: 'v2' } },
    })
    const view = renderReadyAppShellFrame({
      holdingsSync: {
        conflict: { kind: 'concurrent', cloudVersion: 'v2' },
        adoptCloudHoldings: vi.fn(),
        overwriteCloudWithLocal: overwriteSame,
      },
    })
    fireEvent.click(screen.getByTestId('holdings-sync-local'))
    await waitFor(() => expect(overwriteSame).toHaveBeenCalledTimes(1))
    expect(screen.queryByTestId('holdings-sync-conflict-error')).toBeNull()

    view.unmount()
    const overwriteConcurrent = vi.fn().mockResolvedValue({
      status: 'conflict',
      meta: { conflict: { kind: 'concurrent', cloudVersion: 'v3' } },
    })
    renderReadyAppShellFrame({
      holdingsSync: {
        conflict: { kind: 'concurrent', cloudVersion: 'v2' },
        adoptCloudHoldings: vi.fn(),
        overwriteCloudWithLocal: overwriteConcurrent,
      },
    })
    fireEvent.click(screen.getByTestId('holdings-sync-local'))
    await waitFor(() =>
      expect(screen.getByTestId('holdings-sync-conflict-error')).toHaveTextContent(
        '請確認網路後再選一次'
      )
    )
  })

  it('suppresses global overlays in canonical capture mode', () => {
    window.history.replaceState({}, '', '/portfolio/me/holdings?capture=canonical')

    render(
      <AppShellFrame
        ready
        loadingMessage="載入中..."
        loadingState={null}
        headerBoundaryCopy={{ title: 'header', description: 'desc' }}
        headerProps={{ tab: 'holdings' }}
        panelsData={{}}
        panelsActions={{}}
        panelsProps={{
          viewMode: 'portfolio',
          overviewViewMode: 'overview',
          tab: 'holdings',
          errorBoundaryCopy: {},
        }}
        confirmDialogProps={{ open: false }}
      />
    )

    expect(screen.queryByTestId('cmd-k-palette')).not.toBeInTheDocument()
    expect(screen.queryByTestId('onboarding-tour')).not.toBeInTheDocument()
    expect(document.documentElement.dataset.screenshotParityCapture).toBe('1')
  })

  it('mounts onboarding automatically on root portfolio routes without query strings', () => {
    window.history.replaceState({}, '', '/portfolio/me')

    renderReadyAppShellFrame()

    expect(screen.getByTestId('onboarding-tour')).toBeInTheDocument()
  })

  it('does not mount onboarding automatically on concrete portfolio subpages', () => {
    window.history.replaceState({}, '', '/portfolio/me/daily')

    renderReadyAppShellFrame()

    expect(screen.queryByTestId('onboarding-tour')).not.toBeInTheDocument()
  })

  it('does not mount onboarding automatically when root portfolio routes include query strings', () => {
    window.history.replaceState({}, '', '/portfolio/me?expandedStock=6274')

    renderReadyAppShellFrame()

    expect(screen.queryByTestId('onboarding-tour')).not.toBeInTheDocument()
  })

  it('still mounts onboarding from the manual help trigger on deep links', () => {
    window.history.replaceState({}, '', '/portfolio/me/daily?expandedStock=6274')

    renderReadyAppShellFrame()
    expect(screen.queryByTestId('onboarding-tour')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('onboarding-help'))

    expect(screen.getByTestId('onboarding-tour')).toBeInTheDocument()
  })
})
