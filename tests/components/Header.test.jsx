import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TextFieldDialog } from '../../src/components/common/Dialogs.jsx'
import Header, { COMPACT_LANDSCAPE_MEDIA_QUERY } from '../../src/components/Header.jsx'
import {
  __resetBodyLockForTests,
  OverlayProvider,
} from '../../src/components/common/AppOverlay.jsx'
import { C } from '../../src/theme.js'

// Simulates a blocking dialog (portfolio create/rename/delete — all kind:'blocking')
// opening on top of the drawer: it registers with the overlay context so
// isOverlayBlocking flips true, exactly as Dialogs.jsx does at runtime.
const originalMatchMedia = window.matchMedia

function mockMatchMedia(matches) {
  mockMatchMediaResolver(() => matches)
}

function mockMatchMediaResolver(resolver) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query) => ({
      matches: Boolean(resolver(query)),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}

function buildProps(overrides = {}) {
  return {
    cloudSync: true,
    saved: '',
    refreshPrices: vi.fn(),
    refreshing: false,
    copyWeeklyReport: vi.fn(),
    downloadWeeklyReportMarkdown: vi.fn(),
    downloadWeeklyReportPdf: vi.fn(),
    exportLocalBackup: vi.fn(),
    backupFileInputRef: { current: null },
    importLocalBackup: vi.fn(),
    priceSyncStatusTone: '#7fd4ff',
    priceSyncStatusLabel: '同步完成',
    activePriceSyncAt: null,
    lastUpdate: null,
    pc: (value) => (value >= 0 ? '#0f0' : '#f00'),
    displayedTotalPnl: 12,
    displayedRetPct: 1.5,
    activePortfolioId: 'me',
    switchPortfolio: vi.fn(),
    ready: true,
    portfolioSwitching: false,
    portfolioSummaries: [],
    createPortfolio: vi.fn(),
    viewMode: 'portfolio',
    exitOverview: vi.fn(),
    openOverview: vi.fn(),
    showPortfolioManager: false,
    setShowPortfolioManager: vi.fn(),
    renamePortfolio: vi.fn(),
    deletePortfolio: vi.fn(),
    OWNER_PORTFOLIO_ID: 'me',
    overviewTotalValue: 100,
    portfolioNotes: {},
    setPortfolioNotes: vi.fn(),
    PORTFOLIO_VIEW_MODE: 'portfolio',
    OVERVIEW_VIEW_MODE: 'overview',
    urgentCount: 0,
    todayAlertSummary: '',
    TABS: [
      { k: 'holdings', label: '持倉' },
      { k: 'research', label: '深度研究' },
    ],
    tab: 'holdings',
    setTab: vi.fn(),
    workflowCue: null,
    portfolioEditor: null,
    portfolioDeleteDialog: null,
    ...overrides,
  }
}

describe('components/Header.jsx', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/')
    Object.defineProperty(window, 'scrollTo', {
      writable: true,
      value: vi.fn(),
    })
    if (typeof originalMatchMedia === 'function') {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      })
    }
  })

  afterEach(() => {
    cleanup()
    __resetBodyLockForTests()
  })

  it('shows 唯讀 (not 雲端) in overview mode even when cloud sync is on', () => {
    // PR #623: a persisted overview now survives boot, during which the owner cloud HYDRATION runs
    // and sets cloudSync=true. The overview notice states "不會同步雲端", so a literal '雲端' indicator
    // would contradict it. The indicator (in the mobile actions drawer) must be view-aware: '唯讀'.
    mockMatchMedia(true)
    render(<Header {...buildProps({ viewMode: 'overview', cloudSync: true })} />)
    fireEvent.click(screen.getByTestId('header-mobile-overflow-toggle'))
    expect(screen.getByText('唯讀')).toBeInTheDocument()
    expect(screen.queryByText('雲端')).not.toBeInTheDocument()
  })

  it('shows 雲端 in portfolio mode when cloud sync is on', () => {
    mockMatchMedia(true)
    render(<Header {...buildProps({ viewMode: 'portfolio', cloudSync: true })} />)
    fireEvent.click(screen.getByTestId('header-mobile-overflow-toggle'))
    expect(screen.getByText('雲端')).toBeInTheDocument()
  })

  it('marks only the active primary navigation destination as aria-current=page', () => {
    mockMatchMedia(false)
    const { rerender } = render(<Header {...buildProps({ tab: 'holdings' })} />)

    expect(screen.getByTestId('tab-holdings')).toHaveAttribute('aria-current', 'page')
    expect(screen.getByTestId('tab-research')).not.toHaveAttribute('aria-current')

    rerender(<Header {...buildProps({ tab: 'research' })} />)

    expect(screen.getByTestId('tab-holdings')).not.toHaveAttribute('aria-current')
    expect(screen.getByTestId('tab-research')).toHaveAttribute('aria-current', 'page')
  })

  it('shows the canonical 籌碼 label in the active mobile route subtitle', () => {
    mockMatchMedia(true)
    render(<Header {...buildProps({ tab: 'research' })} />)

    expect(screen.getByTestId('header-mobile-route-label')).toHaveTextContent('· 籌碼')
    expect(screen.getByTestId('header-mobile-route-label')).not.toHaveTextContent('深度研究')
    expect(screen.getByTestId('tab-research')).toHaveTextContent('籌碼')
    expect(screen.getByTestId('tab-research')).toHaveAttribute('aria-current', 'page')
  })

  it('keeps save and price-sync announcements mounted with exact polite status values', async () => {
    mockMatchMedia(false)
    const { rerender } = render(
      <Header
        {...buildProps({
          saved: '',
          refreshing: false,
          priceSyncStatusLabel: '同步完成',
        })}
      />
    )

    const savedStatus = screen.getByTestId('header-saved-status')
    const priceStatus = screen.getByTestId('header-price-sync-status')
    expect(screen.getAllByRole('status')).toHaveLength(2)
    for (const status of [savedStatus, priceStatus]) {
      expect(status).toHaveAttribute('aria-live', 'polite')
      expect(status).toHaveAttribute('aria-atomic', 'true')
    }
    expect(savedStatus).toHaveTextContent('')
    expect(priceStatus).toHaveTextContent('同步完成')

    const savedMutationBatches = []
    const savedObserver = new MutationObserver((records) => savedMutationBatches.push(records))
    savedObserver.observe(savedStatus, { childList: true, characterData: true, subtree: true })

    rerender(
      <Header
        {...buildProps({
          saved: '已儲存',
          refreshing: false,
          priceSyncStatusLabel: '同步完成',
        })}
      />
    )

    await waitFor(() => expect(savedMutationBatches).toHaveLength(1))
    expect(screen.getByTestId('header-saved-status')).toBe(savedStatus)
    expect(savedStatus).toHaveTextContent('已儲存')
    savedObserver.disconnect()

    const priceMutationBatches = []
    const priceObserver = new MutationObserver((records) => priceMutationBatches.push(records))
    priceObserver.observe(priceStatus, { childList: true, characterData: true, subtree: true })

    rerender(
      <Header
        {...buildProps({
          saved: '已儲存',
          refreshing: true,
          priceSyncLoading: true,
          priceSyncStatusLabel: '同步完成',
        })}
      />
    )

    await waitFor(() => expect(priceMutationBatches).toHaveLength(1))
    expect(screen.getByTestId('header-price-sync-status')).toBe(priceStatus)
    expect(priceStatus).toHaveTextContent('同步中…')

    priceMutationBatches.length = 0
    rerender(
      <Header
        {...buildProps({
          saved: '已儲存',
          refreshing: false,
          priceSyncStatusLabel: '部分成功',
        })}
      />
    )

    await waitFor(() => expect(priceMutationBatches).toHaveLength(1))
    expect(priceStatus).toHaveTextContent('部分成功')
    priceObserver.disconnect()
  })

  it('SWEEP-41: an all-unpriced active portfolio shows 損益 — not 損益 +0', () => {
    mockMatchMedia(true)
    render(
      <Header
        {...buildProps({
          viewMode: 'portfolio',
          activePortfolioId: 'me',
          portfolioSummaries: [
            {
              id: 'me',
              name: '缺價組合',
              holdingCount: 2,
              totalPnl: 0,
              totalValue: 0,
              missingPriceCount: 2,
            },
          ],
        })}
      />
    )
    fireEvent.click(screen.getByTestId('header-mobile-overflow-toggle'))
    const label = screen.getByTestId('portfolio-context-label').textContent || ''
    expect(label).toContain('損益 —')
    expect(label).not.toContain('損益 +0')
  })

  it('shows 總市值 — in overview when the aggregate contract is all-unpriced', () => {
    mockMatchMedia(true)
    render(
      <Header
        {...buildProps({
          viewMode: 'overview',
          overviewTotalValue: null,
          portfolioSummaries: [
            {
              id: 'me',
              name: '缺價組合',
              holdingCount: 2,
              totalPnl: null,
              totalValue: null,
              missingPriceCount: 2,
            },
          ],
        })}
      />
    )
    fireEvent.click(screen.getByTestId('header-mobile-overflow-toggle'))
    const label = screen.getByTestId('portfolio-context-label').textContent || ''
    expect(label).toContain('總市值 —')
    expect(label).not.toContain('總市值 0')
  })

  it('renders a data-refresh notice toggle and only navigates through setTab', () => {
    mockMatchMedia(true)
    const setTab = vi.fn()
    const refreshPrices = vi.fn()
    const onRefresh = vi.fn()

    render(
      <Header
        {...buildProps({
          setTab,
          refreshPrices,
          workflowCue: {
            kind: 'data-refresh',
            label: '資料補齊中',
            reason: '公開報告與財報資料仍需刷新。',
            count: 1,
            items: [{ code: '2330', name: '台積電', targetLabel: '最新目標價仍在更新中' }],
            targetTab: 'research',
            actionLabel: '前往補資料',
            onRefresh,
          },
        })}
      />
    )

    expect(screen.queryByTestId('header-notice-drawer')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('header-mobile-overflow-toggle'))
    fireEvent.click(screen.getByTestId('header-notice-toggle'))

    expect(screen.getByTestId('header-notice-drawer')).toBeInTheDocument()
    expect(screen.getByText('資料補齊提醒')).toBeInTheDocument()
    expect(screen.getByText('台積電 (2330)')).toBeInTheDocument()

    fireEvent.click(screen.getByText('前往補資料'))

    expect(setTab).toHaveBeenCalledWith('research')
    expect(window.scrollTo).toHaveBeenCalled()
    expect(refreshPrices).not.toHaveBeenCalled()
    expect(onRefresh).not.toHaveBeenCalled()
  })

  it('omits the workflow cue when none is provided', () => {
    render(<Header {...buildProps()} />)

    expect(screen.queryByTestId('header-notice-toggle')).not.toBeInTheDocument()
  })

  it('renders active navigation as the v3 editorial pill', () => {
    mockMatchMedia(false)
    render(<Header {...buildProps()} />)

    const activeTab = screen.getByTestId('tab-holdings')
    const inactiveTab = screen.getByTestId('tab-research')

    expect(activeTab).toHaveStyle({ background: C.ink })
    expect(activeTab).toHaveStyle({ borderRadius: '999px' })
    expect(activeTab).toHaveStyle({ borderBottom: `1px solid ${C.ink}` })
    expect(inactiveTab.style.background).toBe('transparent')
    expect(inactiveTab.style.borderRadius).toBe('999px')
    expect(inactiveTab.style.fontWeight).toBe('500')
  })

  // Audit Phase 4C F10 R3 — Qwen R2 caught that `normalizeDesktopLabel`/
  // `normalizeMobileLabel` hardcoded `news: '情報'`, overriding the badge
  // label from `buildPortfolioTabs({urgentCount: N})`. R3 removed `news` /
  // `events` from the hardcoded maps so `tabItem.label` reaches the DOM.
  it('renders the urgentCount badge label from buildPortfolioTabs through to the DOM', () => {
    mockMatchMedia(false)
    render(
      <Header
        {...buildProps({
          urgentCount: 5,
          TABS: [
            { k: 'dashboard', label: '看板' },
            { k: 'holdings', label: '持倉' },
            { k: 'daily', label: '收盤分析' },
            { k: 'research', label: '深度研究' },
            { k: 'news', label: '情報 · 5' },
            { k: 'trade', label: '上傳成交' },
            { k: 'log', label: '交易日誌' },
          ],
        })}
      />
    )

    const labels = screen
      .getAllByRole('button')
      .filter((button) => button.dataset.testid?.startsWith('tab-'))
      .map((button) => button.textContent)
    expect(labels).toContain('情報 · 5')
    expect(labels).not.toContain('情報')
  })

  it('renders bare 情報 label when urgentCount is 0 (no badge)', () => {
    mockMatchMedia(false)
    render(
      <Header
        {...buildProps({
          urgentCount: 0,
          TABS: [
            { k: 'dashboard', label: '看板' },
            { k: 'holdings', label: '持倉' },
            { k: 'daily', label: '收盤分析' },
            { k: 'research', label: '深度研究' },
            { k: 'news', label: '情報' },
            { k: 'trade', label: '上傳成交' },
            { k: 'log', label: '交易日誌' },
          ],
        })}
      />
    )

    const labels = screen
      .getAllByRole('button')
      .filter((button) => button.dataset.testid?.startsWith('tab-'))
      .map((button) => button.textContent)
    expect(labels).toContain('情報')
  })

  // Audit Phase 4C F10 R4 (Qwen N2) — mobile bottom-bar uses normalizeMobileLabel
  // which previously also hardcoded 'news: 情報'. Verify the badge reaches the
  // mobile chrome too.
  it('renders the urgentCount badge in the mobile bottom-bar label', () => {
    mockMatchMedia(true)
    render(
      <Header
        {...buildProps({
          urgentCount: 7,
          TABS: [
            { k: 'dashboard', label: '看板' },
            { k: 'holdings', label: '持倉' },
            { k: 'daily', label: '收盤分析' },
            { k: 'research', label: '深度研究' },
            { k: 'news', label: '情報 · 7' },
            { k: 'trade', label: '上傳成交' },
            { k: 'log', label: '交易日誌' },
          ],
        })}
      />
    )

    const labels = screen
      .getAllByRole('button')
      .filter((button) => button.dataset.testid?.startsWith('tab-'))
      .map((button) => button.textContent?.trim())
    expect(labels.some((text) => text?.includes('情報 · 7'))).toBe(true)
  })

  // Audit Phase 4C F10 R4 (Qwen N3) — re-render toggle test: 5 → 0 → 5.
  // Ensures normalize{Desktop,Mobile}Label do not memoize stale label values.
  it('updates the badge on re-render when urgentCount transitions 5 → 0 → 5', () => {
    mockMatchMedia(false)
    const baseTabs = (count) => [
      { k: 'dashboard', label: '看板' },
      { k: 'holdings', label: '持倉' },
      { k: 'daily', label: '收盤分析' },
      { k: 'research', label: '深度研究' },
      { k: 'news', label: count > 0 ? `情報 · ${count}` : '情報' },
      { k: 'trade', label: '上傳成交' },
      { k: 'log', label: '交易日誌' },
    ]
    const { rerender } = render(<Header {...buildProps({ urgentCount: 5, TABS: baseTabs(5) })} />)
    const readNewsLabel = () =>
      screen
        .getAllByRole('button')
        .filter((b) => b.dataset.testid?.startsWith('tab-'))
        .map((b) => b.textContent?.trim())
        .find((text) => text?.startsWith('情報'))
    expect(readNewsLabel()).toBe('情報 · 5')

    rerender(<Header {...buildProps({ urgentCount: 0, TABS: baseTabs(0) })} />)
    expect(readNewsLabel()).toBe('情報')

    rerender(<Header {...buildProps({ urgentCount: 5, TABS: baseTabs(5) })} />)
    expect(readNewsLabel()).toBe('情報 · 5')
  })

  it('renders the canonical desktop brand and nav order for screenshot parity', () => {
    mockMatchMedia(false)
    render(
      <Header
        {...buildProps({
          TABS: [
            { k: 'dashboard', label: '看板' },
            { k: 'holdings', label: '持倉' },
            { k: 'daily', label: '收盤分析' },
            { k: 'research', label: '深度研究' },
            { k: 'news', label: '情報' },
            { k: 'trade', label: '上傳成交' },
            { k: 'log', label: '交易日誌' },
          ],
        })}
      />
    )

    expect(screen.getByText('JCV')).toBeInTheDocument()
    expect(screen.getByText('持倉看板')).toBeInTheDocument()
    expect(screen.queryByText('V2')).not.toBeInTheDocument()
    expect(
      screen
        .getAllByRole('button')
        .filter((button) => button.dataset.testid?.startsWith('tab-'))
        .map((button) => button.textContent)
      // 2026-06-10: /research → /chips (籌碼) — Claude Design chat5 swap.
    ).toEqual(['首頁', '持倉', '收盤', '籌碼', '情報', '上傳', '日誌'])
  })

  it('removes non-screenshot mobile chrome in canonical capture mode only', () => {
    mockMatchMedia(true)
    window.history.replaceState({}, '', '/portfolio/me/holdings?capture=canonical')

    render(
      <Header
        {...buildProps({
          TABS: [
            { k: 'dashboard', label: '看板' },
            { k: 'holdings', label: '持倉' },
            { k: 'daily', label: '收盤分析' },
            { k: 'research', label: '深度研究' },
            { k: 'news', label: '情報' },
            { k: 'trade', label: '上傳成交' },
            { k: 'log', label: '交易日誌' },
          ],
        })}
      />
    )

    expect(screen.queryByTestId('header-mobile-active-portfolio')).not.toBeInTheDocument()
    expect(screen.queryByTestId('mobile-bottom-tab-bar')).not.toBeInTheDocument()
    expect(screen.getByTestId('header-root')).toHaveAttribute('data-canonical-capture', 'true')
  })

  it('exposes weekly PDF export and manual onboarding replay', () => {
    mockMatchMedia(true)
    const downloadWeeklyReportPdf = vi.fn()
    const onOpenOnboarding = vi.fn()

    render(<Header {...buildProps({ downloadWeeklyReportPdf, onOpenOnboarding })} />)

    fireEvent.click(screen.getByTestId('header-mobile-overflow-toggle'))
    fireEvent.click(screen.getByTestId('weekly-export-pdf'))
    fireEvent.click(screen.getByTestId('onboarding-help'))

    expect(downloadWeeklyReportPdf).toHaveBeenCalled()
    expect(onOpenOnboarding).toHaveBeenCalled()
  })

  it('renders weekly export controls and wires each action button', () => {
    mockMatchMedia(true)
    const copyWeeklyReport = vi.fn()
    const downloadWeeklyReportMarkdown = vi.fn()

    render(
      <Header
        {...buildProps({
          copyWeeklyReport,
          downloadWeeklyReportMarkdown,
        })}
      />
    )

    fireEvent.click(screen.getByTestId('header-mobile-overflow-toggle'))
    fireEvent.click(screen.getByTestId('weekly-export-copy'))
    fireEvent.click(screen.getByTestId('weekly-export-md'))

    expect(copyWeeklyReport).toHaveBeenCalledTimes(1)
    expect(downloadWeeklyReportMarkdown).toHaveBeenCalledTimes(1)

    expect(screen.queryByTestId('weekly-export-html')).not.toBeInTheDocument()
  })

  it('uses the canonical close-price sync copy in secondary actions', () => {
    mockMatchMedia(true)
    const refreshPrices = vi.fn()

    render(<Header {...buildProps({ refreshPrices })} />)

    fireEvent.click(screen.getByTestId('header-mobile-overflow-toggle'))
    fireEvent.click(screen.getByRole('button', { name: '同步收盤價' }))

    expect(refreshPrices).toHaveBeenCalledTimes(1)
  })

  it('folds secondary mobile header actions into an overflow drawer', () => {
    mockMatchMedia(true)

    render(<Header {...buildProps()} />)

    expect(screen.queryByTestId('weekly-export-copy')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('header-mobile-overflow-toggle'))

    expect(screen.getByTestId('header-mobile-actions-drawer')).toBeInTheDocument()
    expect(screen.getByTestId('weekly-export-copy')).toBeInTheDocument()
    expect(screen.getByTestId('weekly-export-md')).toBeInTheDocument()
    expect(screen.queryByTestId('weekly-export-html')).not.toBeInTheDocument()
  })

  it('compresses mobile tabs and reveals hidden ones from the more drawer', () => {
    mockMatchMedia(true)
    const setTab = vi.fn()

    const { container } = render(
      <Header
        {...buildProps({
          setTab,
          TABS: [
            { k: 'dashboard', label: '首頁' },
            { k: 'holdings', label: '持倉' },
            { k: 'daily', label: '收盤' },
            { k: 'research', label: '研究' },
            { k: 'news', label: '情報' },
            { k: 'trade', label: '上傳' },
            { k: 'log', label: '日誌' },
          ],
          tab: 'dashboard',
        })}
      />
    )

    expect(screen.getByTestId('mobile-tabs-more-toggle')).toBeInTheDocument()
    expect(screen.queryByTestId('mobile-tabs-drawer')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('mobile-tabs-more-toggle'))
    expect(container.querySelector('[data-testid="mobile-tabs-drawer"]')).toBeNull()
    expect(screen.getByTestId('mobile-tabs-drawer')).toBeInTheDocument()
    expect(screen.getByTestId('header-mobile-tabs-portal').parentElement).toBe(document.body)

    fireEvent.click(screen.getByTestId('tab-log'))

    expect(setTab).toHaveBeenCalledWith('log')
  })

  it('portals the mobile actions drawer out of the root lock and keeps drawer buttons clickable', () => {
    mockMatchMedia(true)
    document.body.style.overflow = 'auto'
    const refreshPrices = vi.fn()

    const { container } = render(
      <Header
        {...buildProps({
          refreshPrices,
          TABS: [
            { k: 'dashboard', label: '首頁' },
            { k: 'holdings', label: '持倉' },
            { k: 'daily', label: '收盤' },
            { k: 'research', label: '研究' },
            { k: 'news', label: '情報' },
            { k: 'trade', label: '上傳' },
            { k: 'log', label: '日誌' },
          ],
          tab: 'dashboard',
        })}
      />
    )

    fireEvent.click(screen.getByTestId('header-mobile-overflow-toggle'))

    expect(document.body).toHaveClass('drawer-open')
    expect(document.body.style.overflow).toBe('hidden')
    expect(container.querySelector('[data-testid="header-mobile-actions-drawer"]')).toBeNull()
    expect(screen.getByTestId('header-mobile-actions-drawer')).toBeInTheDocument()
    expect(screen.getByTestId('header-mobile-actions-portal').parentElement).toBe(document.body)
    expect(screen.getByTestId('header-mobile-actions-portal').style.inset).toBe('0px')
    expect(screen.getByTestId('mobile-bottom-tab-bar')).not.toHaveAttribute('aria-hidden')
    expect(screen.getByTestId('mobile-bottom-tab-bar').style.pointerEvents).toBe('auto')

    fireEvent.click(screen.getByText('同步收盤價'))

    expect(refreshPrices).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId('header-mobile-actions-portal'))

    expect(screen.queryByTestId('header-mobile-actions-drawer')).not.toBeInTheDocument()
    expect(document.body.style.overflow).toBe('auto')
    expect(document.body).not.toHaveClass('drawer-open')
  })

  it('actions backdrop closes its only Header owner and releases scroll lock', () => {
    mockMatchMedia(true)
    document.body.style.overflow = 'auto'
    render(<Header {...buildProps()} />)
    fireEvent.click(screen.getByTestId('header-mobile-overflow-toggle'))
    fireEvent.click(screen.getByTestId('header-mobile-actions-portal'))
    expect(screen.queryByTestId('header-mobile-actions-drawer')).not.toBeInTheDocument()
    expect(document.body.style.overflow).toBe('auto')
    expect(document.body).not.toHaveClass('drawer-open')
  })

  it('keeps body scroll locked until all mobile drawers are closed', () => {
    mockMatchMedia(true)
    document.body.style.overflow = 'auto'
    const setTab = vi.fn()

    render(
      <Header
        {...buildProps({
          setTab,
          TABS: [
            { k: 'dashboard', label: '首頁' },
            { k: 'holdings', label: '持倉' },
            { k: 'daily', label: '收盤' },
            { k: 'research', label: '研究' },
            { k: 'news', label: '情報' },
            { k: 'trade', label: '上傳' },
            { k: 'log', label: '日誌' },
          ],
          tab: 'dashboard',
        })}
      />
    )

    fireEvent.click(screen.getByTestId('header-mobile-overflow-toggle'))

    expect(screen.getByTestId('header-mobile-actions-drawer')).toBeInTheDocument()
    expect(document.body.style.overflow).toBe('hidden')
    expect(document.body).toHaveClass('drawer-open')

    fireEvent.click(screen.getByTestId('mobile-tabs-more-toggle'))

    expect(screen.getByTestId('mobile-tabs-drawer')).toBeInTheDocument()
    expect(document.body.style.overflow).toBe('hidden')

    expect(screen.queryByTestId('header-mobile-actions-drawer')).not.toBeInTheDocument()
    expect(screen.getByTestId('mobile-tabs-drawer')).toBeInTheDocument()
    expect(document.body.style.overflow).toBe('hidden')
    expect(document.body).toHaveClass('drawer-open')

    fireEvent.click(screen.getByTestId('tab-log'))

    expect(setTab).toHaveBeenCalledWith('log')
    expect(screen.queryByTestId('mobile-tabs-drawer')).not.toBeInTheDocument()
    expect(document.body.style.overflow).toBe('auto')
    expect(document.body).not.toHaveClass('drawer-open')
  })

  // 2026-06-10 user-caught regression: mobile primary tab list was
  // referencing key `'chips'` while navigationTabs.js kept the key as
  // `'research'` for backward compat (only the label is '籌碼'). Result:
  // 籌碼 silently vanished from the mobile bottom-bar.
  it('includes the 籌碼 (research-key) tab in the mobile primary nav', () => {
    mockMatchMedia(true)

    render(
      <Header
        {...buildProps({
          TABS: [
            { k: 'dashboard', label: '首頁' },
            { k: 'holdings', label: '持倉' },
            { k: 'daily', label: '收盤' },
            { k: 'research', label: '籌碼' },
            { k: 'news', label: '情報' },
            { k: 'trade', label: '上傳' },
            { k: 'log', label: '日誌' },
          ],
          tab: 'dashboard',
        })}
      />
    )

    expect(screen.getByTestId('tab-research')).toBeInTheDocument()
    expect(screen.getByTestId('tab-research').textContent).toContain('籌碼')
  })

  it('reserves the measured landscape header height above content and bottom tabs', () => {
    const bounds = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ height: 96 })
    mockMatchMediaResolver(
      (query) => query === COMPACT_LANDSCAPE_MEDIA_QUERY || query.includes('max-width: 768px')
    )

    render(<Header {...buildProps()} />)

    expect(screen.getByText('持倉看板')).toBeInTheDocument()
    expect(screen.queryByText('+12')).not.toBeInTheDocument()
    expect(screen.getByTestId('header-mobile-active-portfolio')).toBeInTheDocument()
    expect(screen.getByTestId('mobile-bottom-tab-bar')).toBeInTheDocument()
    expect(screen.getByTestId('tab-holdings')).toHaveStyle({ minHeight: '50px' })
    expect(screen.getByTestId('header-scroll-zone').style.padding).toBe('100px 12px 0px')
    bounds.mockRestore()
  })

  // B-008 (full-sweep 2026-05-25): the insider-mode header badge ships
  // softer brand-voice copy. Pre-B-008 the legacy 機關公文式 register
  // appeared in both visible badge text and tooltip; post-B-008 it
  // ships investor-voice `👑 內部視角` + softened tooltip with no
  // legacy compliance jargon.
  it('B-008: insider header badge ships the softer 內部視角 copy', () => {
    mockMatchMedia(false)
    render(
      <Header
        {...buildProps({
          viewMode: 'insider-compressed',
          TABS: [{ k: 'holdings', label: '持倉' }],
        })}
      />
    )
    const badges = screen.getAllByTestId('header-insider-badge')
    expect(badges.length).toBeGreaterThan(0)
    const visibleBadge = badges.find((b) => b.textContent?.includes('內部視角'))
    expect(visibleBadge).toBeDefined()
    expect(visibleBadge?.getAttribute('title')).toContain('內部視角保守模式')
    expect(visibleBadge?.getAttribute('title')).not.toContain('合規邊界')
    expect(visibleBadge?.getAttribute('title')).not.toContain('公司代表')
    expect(visibleBadge?.textContent).not.toContain('公司代表')
  })

  // B-022 (full-sweep 2026-05-25): desktop insider header surfaces a
  // preview-chip row beside the badge so users see what 保守模式
  // affects across Daily / Detail / News before navigating each one.
  it('B-022: insider mode shows preview chips for Daily / Detail / News effects', () => {
    mockMatchMedia(false)
    render(
      <Header
        {...buildProps({
          viewMode: 'insider-compressed',
          TABS: [{ k: 'holdings', label: '持倉' }],
        })}
      />
    )
    const chipRow = screen.getByTestId('header-insider-preview-chips')
    expect(chipRow).toBeInTheDocument()
    expect(chipRow.textContent).toContain('日報會保守')
    expect(chipRow.textContent).toContain('詳情會留白')
    expect(chipRow.textContent).toContain('新聞只看公開')
    expect(chipRow.getAttribute('role')).toBe('list')
    expect(chipRow.getAttribute('aria-label')).toContain('保守模式')
    // Each chip is a list item for semantic structure.
    expect(screen.getByTestId('header-insider-preview-chip-0').getAttribute('role')).toBe(
      'listitem'
    )
  })

  // B-022 belt-and-braces: preview chips are insider-only — must not
  // render in default `portfolio` or `overview` view modes.
  it('B-022: preview chips do NOT render outside insider-compressed mode', () => {
    mockMatchMedia(false)
    render(<Header {...buildProps({ viewMode: 'portfolio' })} />)
    expect(screen.queryByTestId('header-insider-preview-chips')).toBeNull()
  })

  // B-022 coverage hardening (Codex R1 ask): insider mode on mobile
  // should still show the badge but NOT the preview chips (which
  // would crowd the compact landscape header). Pre-R2 the code was
  // correct but had no explicit regression lock.
  it('B-022: mobile insider header shows badge but hides preview chips', () => {
    mockMatchMedia(true)
    render(
      <Header
        {...buildProps({
          viewMode: 'insider-compressed',
          TABS: [{ k: 'holdings', label: '持倉' }],
        })}
      />
    )
    // Badge presence (any of the rendered instances).
    expect(screen.getAllByTestId('header-insider-badge').length).toBeGreaterThan(0)
    // Chips: mobile must hide them.
    expect(screen.queryByTestId('header-insider-preview-chips')).toBeNull()
  })

  // B-022 coverage hardening (Codex R1 ask): canonical screenshot
  // capture mode must hide BOTH badge and preview chips so brand
  // screenshots stay clean. Pre-R2 the code path was right but had
  // no explicit test.
  it('B-022: canonical capture mode hides badge AND preview chips', () => {
    mockMatchMedia(false)
    window.history.replaceState({}, '', '/?capture=canonical')
    render(
      <Header
        {...buildProps({
          viewMode: 'insider-compressed',
          TABS: [{ k: 'holdings', label: '持倉' }],
        })}
      />
    )
    expect(screen.queryByTestId('header-insider-badge')).toBeNull()
    expect(screen.queryByTestId('header-insider-preview-chips')).toBeNull()
  })

  it('ships an audit-capture rule that hides fixed mobile bottom tabs during full-page screenshots', () => {
    mockMatchMedia(true)

    render(<Header {...buildProps()} />)

    expect(screen.getByTestId('mobile-bottom-tab-bar')).toBeInTheDocument()
    expect(document.getElementById('mobile-bottom-tab-audit-style')?.textContent).toContain(
      'body[data-audit-capture="1"] [data-testid="mobile-bottom-tab-bar"]'
    )
  })

  // B-026 (Wave 5, full-sweep 2026-05-25): the sync-status block
  // lives in the mobile-actions drawer (collapsed by default). Pre-
  // fix every meta line was flat 11px and indistinguishable at a
  // glance once the user opened the drawer; now priceSync stands one
  // tier higher (12px) because it's the most actionable signal,
  // while lastUpdate stays in the generic meta tier (11px).
  it('B-026: priceSyncMeta renders at 12px and lastUpdateMeta at 11px (visual hierarchy)', async () => {
    mockMatchMedia(true)
    const { fireEvent } = await import('@testing-library/react')
    render(
      <Header
        {...buildProps({
          priceSyncStatusLabel: '同步完成',
          lastUpdate: new Date('2026-05-26T01:30:00.000Z'),
          refreshing: false,
        })}
      />
    )
    // The drawer is collapsed by default — open it via the toggle.
    const drawerToggle = document.querySelector('[aria-controls="header-mobile-actions-drawer"]')
    expect(drawerToggle).not.toBeNull()
    fireEvent.click(drawerToggle)
    const priceSync = screen.getByTestId('header-price-sync-meta')
    const lastUpdate = screen.getByTestId('header-last-update-meta')
    expect(priceSync.style.fontSize).toBe('12px')
    expect(lastUpdate.style.fontSize).toBe('11px')
  })

  it('renders price-sync / last-update timestamps in Asia/Taipei time, not browser-local (deep-bug-hunt R6)', () => {
    mockMatchMedia(true)
    // 2026-04-26T06:00:00Z = Asia/Taipei 14:00. Two teeth on this one stamp:
    //  (1) timezone — browser-local under the UTC CI runner would render 06:00, a wrong time for the
    //      Taiwan trading day; timeZone:'Asia/Taipei' pins it → not '06:00'.
    //  (2) 24-hour (SWEEP-42) — without hour12:false, zh-TW renders 14:00 as 12-hour 「下午02:00」,
    //      inconsistent with the app's canonical 24-hour stamps. hour12:false → '14:00', no 上午/下午.
    const instant = new Date('2026-04-26T06:00:00.000Z')
    render(
      <Header
        {...buildProps({
          priceSyncStatusLabel: '已同步 4/26 14:00 · 收盤價截至 4/24',
          activePriceSyncAt: instant,
          lastUpdate: instant,
          refreshing: false,
        })}
      />
    )
    fireEvent.click(document.querySelector('[aria-controls="header-mobile-actions-drawer"]'))
    const priceSyncText = screen.getByTestId('header-price-sync-meta').textContent
    // Price metadata is already formatted by the producer; Header passes it through.
    expect(priceSyncText).toBe('已同步 4/26 14:00 · 收盤價截至 4/24')
    const lastUpdateText = screen.getByTestId('header-last-update-meta').textContent
    expect(lastUpdateText).toContain('14:00')
    expect(lastUpdateText).not.toContain('06:00')
    expect(lastUpdateText).not.toMatch(/上午|下午/)
  })

  it('SWEEP-43 (NEW-F): the 組合備註 note controls have accessible names, not placeholder-only', () => {
    // The portfolio-note editor mounts only when showPortfolioManager is true and viewMode is the
    // portfolio view. Its three controls (風險屬性 / 操作偏好 inputs + 自訂備註 textarea) previously carried
    // only a decorative sibling <div> label + a placeholder, so the accessibility tree exposed them with a
    // placeholder-only name (fails axe-core label / WCAG 3.3.2 & 4.1.2). aria-label now gives each a stable
    // accessible name matching its visible label. getByRole with { name } both proves the name resolves and
    // confirms the three controls are individually distinguishable (a bare getByRole('textbox') would throw
    // on three matches). Pin desktop matchMedia so the note panel renders inline (not inside the collapsed
    // mobile drawer) regardless of the prior test's leaked matchMedia state.
    mockMatchMedia(false)
    render(<Header {...buildProps({ showPortfolioManager: true })} />)
    expect(screen.getByRole('textbox', { name: '風險屬性' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: '操作偏好' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: '自訂備註' })).toBeInTheDocument()
  })

  it('excludes news records from the portfolio manager 近期事件 count', () => {
    mockMatchMedia(false)
    render(
      <Header
        {...buildProps({
          showPortfolioManager: true,
          portfolioSummaries: [
            {
              id: 'me',
              name: '我',
              holdingCount: 2,
              retPct: 1.5,
              pendingEvents: Array.from({ length: 5 }, (_, index) => ({
                id: `news-${index + 1}`,
                recordType: 'news',
                status: 'pending',
              })),
            },
          ],
        })}
      />
    )
    expect(screen.getByText('2 檔 · 近期事件 0 件 · 報酬 +1.5%')).toBeInTheDocument()
  })

  describe('mobile drawer Escape-to-close + focus restore (family H a11y)', () => {
    const sevenTabs = [
      { k: 'dashboard', label: '首頁' },
      { k: 'holdings', label: '持倉' },
      { k: 'daily', label: '收盤' },
      { k: 'research', label: '研究' },
      { k: 'news', label: '情報' },
      { k: 'trade', label: '上傳' },
      { k: 'log', label: '日誌' },
    ]

    it('Escape closes the overflow actions drawer and returns focus to its toggle', async () => {
      mockMatchMedia(true)
      render(<Header {...buildProps()} />)
      const toggle = screen.getByTestId('header-mobile-overflow-toggle')

      fireEvent.click(toggle)
      expect(toggle).toHaveAttribute('aria-expanded', 'true')
      expect(screen.getByTestId('header-mobile-actions-drawer')).toBeInTheDocument()

      // fail-on-old: before the fix there was no keydown listener, so the drawer
      // stayed open and focus was never restored.
      fireEvent.keyDown(document.body, { key: 'Escape' })

      expect(toggle).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByTestId('header-mobile-actions-drawer')).not.toBeInTheDocument()
      await waitFor(() => expect(document.activeElement).toBe(toggle))
    })

    it('Escape closes the mobile tabs drawer and returns focus to its toggle', async () => {
      mockMatchMedia(true)
      render(<Header {...buildProps({ TABS: sevenTabs, tab: 'dashboard' })} />)
      const toggle = screen.getByTestId('mobile-tabs-more-toggle')

      fireEvent.click(toggle)
      expect(toggle).toHaveAttribute('aria-expanded', 'true')
      expect(screen.getByTestId('mobile-tabs-drawer')).toBeInTheDocument()

      fireEvent.keyDown(document.body, { key: 'Escape' })

      expect(toggle).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByTestId('mobile-tabs-drawer')).not.toBeInTheDocument()
      await waitFor(() => expect(document.activeElement).toBe(toggle))
    })

    it('does not intercept Escape when no drawer is open (listener is scoped to open state)', () => {
      mockMatchMedia(true)
      render(<Header {...buildProps({ TABS: sevenTabs, tab: 'dashboard' })} />)
      const actionsToggle = screen.getByTestId('header-mobile-overflow-toggle')

      expect(actionsToggle).toHaveAttribute('aria-expanded', 'false')
      // Escape with nothing open must be a no-op (no throw, drawers stay closed).
      expect(() => fireEvent.keyDown(document.body, { key: 'Escape' })).not.toThrow()
      expect(actionsToggle).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByTestId('header-mobile-actions-drawer')).not.toBeInTheDocument()
    })

    it('switching a Header drawer retires the previous owner; one Escape closes the current drawer', async () => {
      mockMatchMedia(true)
      render(<Header {...buildProps({ TABS: sevenTabs, tab: 'dashboard' })} />)
      const actionsToggle = screen.getByTestId('header-mobile-overflow-toggle')
      const tabsToggle = screen.getByTestId('mobile-tabs-more-toggle')
      fireEvent.click(actionsToggle)
      fireEvent.click(tabsToggle)
      expect(actionsToggle).toHaveAttribute('aria-expanded', 'false')
      expect(tabsToggle).toHaveAttribute('aria-expanded', 'true')
      expect(fireEvent.keyDown(document.body, { key: 'Escape' })).toBe(false)
      expect(screen.queryByTestId('header-mobile-actions-drawer')).not.toBeInTheDocument()
      expect(screen.queryByTestId('mobile-tabs-drawer')).not.toBeInTheDocument()
      await waitFor(() => expect(document.activeElement).toBe(tabsToggle))
    })

    it('leaves Escape to the topmost dialog when a blocking overlay is open over the drawer', () => {
      // Regression (Codex #752 R1): a portfolio dialog opened FROM the actions drawer
      // does not close the drawer, so both this handler and the dialog's live on
      // `document`. Without the isOverlayBlocking guard, one Escape would close the
      // dialog AND the drawer beneath it (breaking topmost-only overlay semantics).
      mockMatchMedia(true)
      const { rerender } = render(
        <OverlayProvider>
          <Header {...buildProps()} />
        </OverlayProvider>
      )
      const toggle = screen.getByTestId('header-mobile-overflow-toggle')
      fireEvent.click(toggle) // drawer open, nothing blocking yet
      expect(toggle).toHaveAttribute('aria-expanded', 'true')

      // A blocking dialog now opens on top of the still-open drawer (isOverlayBlocking → true).
      rerender(
        <OverlayProvider>
          <Header {...buildProps()} />
          <TextFieldDialog
            open
            title="建立組合"
            value="測試"
            onChange={() => {}}
            onCancel={() => {}}
            onConfirm={() => {}}
          />
        </OverlayProvider>
      )
      expect(toggle).toHaveAttribute('aria-expanded', 'true') // drawer state persists

      // Escape must NOT be intercepted by the drawer handler while blocked — it did not
      // preventDefault (returns true), and the drawer stays open so only the topmost
      // dialog closes.
      const notCancelledByDrawer = fireEvent.keyDown(document.body, { key: 'Escape' })
      expect(notCancelledByDrawer).toBe(false)
      expect(toggle).toHaveAttribute('aria-expanded', 'true')
      expect(screen.getByTestId('header-mobile-actions-drawer')).toBeInTheDocument()
    })
  })
})
