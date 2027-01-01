// @vitest-environment jsdom

/**
 * 導覽 / 頁首 視覺契約 lock tests.
 *
 * Authority:
 *   docs/design-handoff/2026-06-09設計交接檔/project/v2/NAV-HEADER-DESIGN-LOCK.md
 *
 * Covers §「契約 1-4」. 契約 5（urgentCount 語意錯置）刻意沒有測試：那是一個
 * 已知的錯，鎖住它等於把錯變成契約。它的入口在 LOCK 的文字裡。
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Header from '../../src/components/Header.jsx'
import { useEffect, useRef } from 'react'
import CmdKPalette from '../../src/components/common/CmdKPalette.jsx'
import { useCmdK } from '../../src/hooks/useCmdK.js'
import { MOBILE_MEDIA_QUERY } from '../../src/hooks/useIsMobile.js'
import { C } from '../../src/theme.js'
import { buildPortfolioTabs } from '../../src/lib/navigationTabs.js'

// The nav is the only surface every panel shares, so its contract lives here
// rather than inside any one page's lock. Props mirror tests/components/Header.test.jsx;
// TABS is the REAL builder output, never a hand-written list — a lock that
// invents its own tab set cannot catch the builder drifting.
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
    TABS: buildPortfolioTabs(),
    tab: 'dashboard',
    setTab: vi.fn(),
    workflowCue: null,
    portfolioEditor: null,
    portfolioDeleteDialog: null,
    ...overrides,
  }
}

const originalMatchMedia = window.matchMedia

function mockMatchMedia(matches) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query) => ({
      matches: Boolean(matches),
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

/** Tab keys in DOM order, deduped across the desktop + mobile renders. */
function renderedTabKeys() {
  const seen = []
  for (const node of document.querySelectorAll('[data-testid^="tab-"]')) {
    const key = String(node.getAttribute('data-testid') || '').replace(/^tab-/, '')
    if (!seen.includes(key)) seen.push(key)
  }
  return seen
}

describe('Nav · 契約 1 · 單一 tab authority', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/')
    Object.defineProperty(window, 'scrollTo', { writable: true, value: vi.fn() })
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
  })
  afterEach(() => cleanup())

  // @fidelity-contract nav-tab-set-is-the-builder
  it('renders exactly the builder tab set, in the builder order', () => {
    mockMatchMedia(false)
    render(<Header {...buildProps()} />)
    expect(renderedTabKeys()).toEqual(buildPortfolioTabs().map((item) => item.k))
  })

  // @fidelity-contract nav-every-panel-owns-a-tab
  it('gives every navigable panel a tab of its own', () => {
    // D5 paid the debt: `watchlist` / `events` used to have panels but no
    // button, so the nav borrowed 情報's highlight and told the user he was
    // somewhere he was not. The list is now empty and must stay empty — adding
    // a panel without a tab re-opens exactly that lie.
    const tabKeys = buildPortfolioTabs().map((item) => item.k)
    const panelsWithoutATab = ['watchlist', 'events'].filter((key) => !tabKeys.includes(key))
    expect(panelsWithoutATab).toEqual([])
  })

  // @fidelity-contract nav-highlights-the-panel-you-are-on
  it.each([['watchlist'], ['events']])('highlights %s itself, not 情報', (openPanel) => {
    mockMatchMedia(false)
    render(<Header {...buildProps({ tab: openPanel })} />)
    expect(screen.getByTestId(`tab-${openPanel}`)).toHaveAttribute('aria-current', 'page')
    expect(screen.getByTestId('tab-news')).not.toHaveAttribute('aria-current')
  })
})

describe('Nav · 契約 5 · 徽章掛在擁有它的那一頁', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/')
    Object.defineProperty(window, 'scrollTo', { writable: true, value: vi.fn() })
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
  })
  afterEach(() => cleanup())

  // @fidelity-contract nav-badge-rides-its-own-destination
  it.each([
    ['desktop', false],
    ['mobile', true],
  ])('renders each count on the tab that owns it — %s DOM', (_label, mobile) => {
    // Asserted on the RENDERED tab, not on the builder's return value. The first
    // version checked `buildPortfolioTabs()` output and passed while the Header's
    // label shortener overwrote the whole string — the badges existed in the
    // producer and never reached a single pixel (Codex UI review R2).
    mockMatchMedia(mobile)
    render(
      <Header
        {...buildProps({
          TABS: buildPortfolioTabs({ holdingAlertCount: 2, pendingEventsTodayCount: 3 }),
        })}
      />
    )
    expect(screen.getByTestId('tab-holdings').textContent).toContain(' · 2')
    // 情報 carries neither count, because it owns neither.
    expect(screen.getByTestId('tab-news').textContent).not.toContain('·')

    // On mobile 事件追蹤 lives in the overflow drawer, so it is only in the DOM
    // once the drawer is open — the badge has to survive that path too.
    if (mobile) fireEvent.click(screen.getAllByTestId('mobile-tabs-more-toggle')[0])
    expect(screen.getAllByTestId('tab-events')[0].textContent).toContain(' · 3')
  })

  it.each([
    ['no alerts', 0, 3, '持倉', '事件追蹤 · 3'],
    ['no events', 2, 0, '持倉 · 2', '事件追蹤'],
    ['neither', 0, 0, '持倉', '事件追蹤'],
  ])('shows a badge only where there is something — %s', (_l, alerts, events, held, ev) => {
    const byKey = Object.fromEntries(
      buildPortfolioTabs({ holdingAlertCount: alerts, pendingEventsTodayCount: events }).map(
        (item) => [item.k, item.label]
      )
    )
    expect(byKey.holdings).toBe(held)
    expect(byKey.events).toBe(ev)
  })
})

describe('Nav · 契約 8 · 藏在 ⋯ 後面的目的地仍要說得出來', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/')
    Object.defineProperty(window, 'scrollTo', { writable: true, value: vi.fn() })
  })
  afterEach(() => {
    cleanup()
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
  })

  // @fidelity-contract nav-overflow-destination-is-announced
  it.each([
    ['watchlist', '觀察'],
    ['events', '事件'],
  ])(
    'makes ⋯ the one current control and names %s while the drawer is shut',
    (openTab, shortLabel) => {
      mockMatchMedia(true)
      // Badges ON, so the name has something to accidentally swallow.
      render(
        <Header
          {...buildProps({
            tab: openTab,
            TABS: buildPortfolioTabs({ holdingAlertCount: 2, pendingEventsTodayCount: 3 }),
          })}
        />
      )
      const more = screen.getAllByTestId('mobile-tabs-more-toggle')[0]
      // Before this, NOTHING in the bottom bar was marked current when the
      // destination lived behind ⋯ — the bar silently claimed the user was
      // nowhere (Codex UI review R3).
      expect(more).toHaveAttribute('aria-current', 'page')
      expect(more).toHaveAccessibleName(`更多，目前：${shortLabel}`)
      // The name must carry the DESTINATION, not its quantity. With a badge on
      // the hidden tab this announced「更多，目前：事件 · 3」— a count read aloud
      // as part of a place name (Codex UI review R4).
      expect(more.getAttribute('aria-label')).not.toMatch(/[·0-9]/)
      const currents = document.querySelectorAll('.mtab[aria-current="page"]')
      expect(currents.length).toBe(0)
    }
  )

  // @fidelity-contract nav-overflow-current-moves-into-the-drawer
  it('hands current back to the exact item once the drawer is open', () => {
    mockMatchMedia(true)
    render(<Header {...buildProps({ tab: 'events' })} />)
    const more = screen.getAllByTestId('mobile-tabs-more-toggle')[0]
    fireEvent.click(more)
    // Open: the real destination is visible, so it owns `current` and the
    // trigger stops standing in for it. Exactly one, either way.
    expect(more).not.toHaveAttribute('aria-current')
    expect(screen.getAllByTestId('tab-events')[0]).toHaveAttribute('aria-current', 'page')
  })

  // @fidelity-contract nav-overflow-selection-keeps-focus
  it('hands focus back to ⋯ after choosing from the drawer', async () => {
    mockMatchMedia(true)
    const setTab = vi.fn()
    render(<Header {...buildProps({ setTab })} />)
    const more = screen.getAllByTestId('mobile-tabs-more-toggle')[0]
    fireEvent.click(more)
    fireEvent.click(screen.getAllByTestId('tab-events')[0])
    // The clicked button unmounts with the drawer, so focus fell to BODY — the
    // user arrived on a new page with no keyboard position at all.
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
    expect(document.activeElement).toBe(more)
    expect(document.activeElement).not.toBe(document.body)
  })
})

describe('Nav · 契約 3 · 手機底列是 5 + 溢位', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/')
    Object.defineProperty(window, 'scrollTo', { writable: true, value: vi.fn() })
  })
  afterEach(() => {
    cleanup()
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
  })

  // @fidelity-contract nav-mobile-bottom-row-is-five-plus-overflow
  it('keeps the bottom row at five tabs and pushes the rest behind ⋯', () => {
    mockMatchMedia(true)
    render(<Header {...buildProps()} />)
    // The bar is a fixed `repeat(6, …)` grid: 5 tabs + the ⋯ trigger. A sixth
    // primary tab would silently overflow the grid, so the count is the lock.
    const bottomTabs = document.querySelectorAll('.mtab[data-testid^="tab-"]')
    const bottomKeys = [
      ...new Set(
        [...bottomTabs].map((node) =>
          String(node.getAttribute('data-testid') || '').replace(/^tab-/, '')
        )
      ),
    ]
    expect(bottomKeys).toEqual(['dashboard', 'holdings', 'daily', 'research', 'news'])
    expect(screen.getAllByTestId('mobile-tabs-more-toggle').length).toBeGreaterThan(0)

    const overflowOnly = buildPortfolioTabs()
      .map((item) => item.k)
      .filter((key) => !bottomKeys.includes(key))
    expect(overflowOnly).toEqual(['watchlist', 'events', 'trade', 'log'])

    // The drawer is DERIVED from the builder minus the primary five. When the
    // overflow list was hand-written, deleting `events` from it made the tab
    // unreachable on mobile and every test still passed.
    fireEvent.click(screen.getAllByTestId('mobile-tabs-more-toggle')[0])
    const drawerKeys = [
      ...new Set(
        [
          ...document.querySelectorAll('[data-testid="mobile-tabs-drawer"] [data-testid^="tab-"]'),
        ].map((node) => String(node.getAttribute('data-testid') || '').replace(/^tab-/, ''))
      ),
    ]
    expect(drawerKeys).toEqual(overflowOnly)
  })
})

describe('Nav · 契約 4 · 品牌列印同源收盤損益', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/')
    Object.defineProperty(window, 'scrollTo', { writable: true, value: vi.fn() })
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
  })
  afterEach(() => cleanup())

  // @fidelity-contract nav-brand-row-carries-live-numbers
  it('renders certified scope numbers, independent colors and source date in the title slot', () => {
    mockMatchMedia(false)
    const envelope = {
      scope: 'portfolio',
      portfolioId: 'me',
      state: 'available',
      priceComplete: true,
      money: 10,
      percent: -10,
      asOf: '2026-10-07',
      fallback: false,
      moneyCoverage: { complete: true },
      percentCoverage: { complete: true, zeroCostCount: 1 },
    }
    const { rerender } = render(<Header {...buildProps({ portfolioHeadlineEnvelope: envelope })} />)
    expect(screen.getByTestId('header-portfolio-pnl-money')).toHaveTextContent('+$10')
    expect(screen.getByTestId('header-portfolio-pnl-percent')).toHaveTextContent('-10.00%')
    expect(screen.getByTestId('header-portfolio-pnl-money')).toHaveStyle({ color: C.up })
    expect(screen.getByTestId('header-portfolio-pnl-percent')).toHaveStyle({ color: C.down })
    expect(screen.getByTestId('header-portfolio-pnl-asof')).toHaveTextContent('截至 10/7 收盤')
    expect(screen.getByTestId('header-portfolio-pnl')).toHaveTextContent(
      '報酬率不含 1 檔零成本持股'
    )
    rerender(
      <Header
        {...buildProps({ portfolioHeadlineEnvelope: { ...envelope, money: -9999, percent: null } })}
      />
    )
    expect(screen.getByTestId('header-portfolio-pnl-money')).toHaveTextContent('-$9,999')
    expect(screen.getByTestId('header-portfolio-pnl-money')).toHaveStyle({ color: C.down })
    expect(screen.getByTestId('header-portfolio-pnl-percent')).toHaveTextContent('—')
    expect(screen.getByTestId('header-portfolio-pnl')).toHaveTextContent('報酬率無法計算')
    expect(screen.getByTestId('header-product-name')).toHaveTextContent('持倉看板')
  })

  const certified = (overrides = {}) => ({
    scope: 'portfolio',
    portfolioId: 'me',
    state: 'available',
    priceComplete: true,
    money: 0,
    percent: 0,
    asOf: '2026-10-07',
    fallback: false,
    moneyCoverage: { complete: true },
    percentCoverage: { complete: true },
    ...overrides,
  })
  it.each([false, true])(
    'prints the quoted part with its coverage, and nothing extra when all are quoted (mobile=%s)',
    (mobile) => {
      mockMatchMedia(mobile)
      const show = (quoteCoverage) => (
        <Header
          {...buildProps({
            portfolioHeadlineEnvelope: certified({
              money: 3400,
              percent: 20,
              priceComplete: quoteCoverage.quotedCount === quoteCoverage.quotableCount,
              quoteCoverage,
            }),
          })}
        />
      )
      const { rerender } = render(show({ quotedCount: 17, quotableCount: 20 }))
      expect(screen.getByTestId('header-portfolio-pnl-money')).toHaveTextContent('+$3,400')
      expect(screen.getByTestId('header-portfolio-pnl-asof')).toHaveTextContent('截至 10/7 收盤')
      expect(screen.getByTestId('header-portfolio-pnl-coverage')).toHaveTextContent(
        /^17\/20 檔有報價，3 檔沒算在裡面$/
      )
      rerender(show({ quotedCount: 20, quotableCount: 20 }))
      expect(screen.getByTestId('header-portfolio-pnl-money')).toHaveTextContent('+$3,400')
      expect(screen.queryByTestId('header-portfolio-pnl-coverage')).toBeNull()
      rerender(show({ quotedCount: 0, quotableCount: 20 }))
      expect(screen.queryByTestId('header-portfolio-pnl-money')).toBeNull()
    }
  )
  it.each([false, true])(
    'keeps rounding, coverage, failure and fallback honest (mobile=%s)',
    (mobile) => {
      mockMatchMedia(mobile)
      const show = (envelope, props = {}) => (
        <Header {...buildProps({ portfolioHeadlineEnvelope: envelope, ...props })} />
      )
      const { rerender } = render(show(certified({ money: -0.004, percent: -0.004 })))
      expect(screen.getByTestId('header-portfolio-pnl-money')).toHaveTextContent('+$0.00')
      expect(screen.getByTestId('header-portfolio-pnl-money')).toHaveStyle({ color: C.up })
      if (!mobile) {
        expect(screen.getByTestId('header-portfolio-pnl-percent')).toHaveTextContent('+0.00%')
        expect(screen.getByTestId('header-portfolio-pnl-percent')).toHaveStyle({ color: C.up })
      }
      rerender(show(certified({ updateFailure: true, fallback: true, fallbackLag: 3 })))
      expect(screen.getByTestId('header-portfolio-pnl-asof')).toHaveTextContent(
        '截至 10/7 · 資料停在 3 個交易日前 收盤'
      )
      expect(screen.getByTestId('header-portfolio-pnl')).toHaveTextContent('本次價格更新未完成')
      rerender(show(certified({ updateFailure: true })))
      expect(screen.getByTestId('header-portfolio-pnl-asof')).not.toHaveTextContent('交易日前')
      for (const money of [null, undefined, NaN, Infinity]) {
        rerender(show(certified({ money, percent: 5 })))
        if (mobile) {
          expect(screen.getByTestId('header-portfolio-pnl-state')).toHaveTextContent(
            '損益金額無法計算'
          )
          expect(screen.queryByTestId('header-portfolio-pnl-asof')).toBeNull()
        } else {
          expect(screen.getByTestId('header-portfolio-pnl-money')).toHaveTextContent('—')
          expect(screen.getByTestId('header-portfolio-pnl-percent')).toHaveTextContent('+5.00%')
        }
      }
      rerender(show(certified({ money: 10, moneyCoverage: { complete: false }, percent: null })))
      expect(screen.queryByTestId('header-portfolio-pnl-money')).toBeNull()
      for (const [state, text] of [
        ['empty', '目前沒有持倉'],
        ['loading', '正在讀取組合資料'],
        ['failed', '無法讀取組合損益'],
        ['incomplete', '持股收盤價尚未完整確認，暫不合計'],
        ['unavailable', '目前無法核對組合損益'],
      ]) {
        rerender(show(certified({ state, priceComplete: false, money: null, percent: null })))
        expect(screen.getByTestId('header-portfolio-pnl-state')).toHaveTextContent(text)
        expect(screen.queryByTestId('header-portfolio-pnl-asof')).toBeNull()
      }
      for (const asOf of [null, undefined, 'not-a-date', '2026-02-30']) {
        rerender(show(certified({ asOf })))
        expect(screen.queryByTestId('header-portfolio-pnl-money')).toBeNull()
        expect(screen.queryByTestId('header-portfolio-pnl-asof')).toBeNull()
      }
      rerender(show(certified(), { activePortfolioId: 'other' }))
      expect(screen.queryByTestId('header-portfolio-pnl-money')).toBeNull()
      rerender(show(certified(), { portfolioSwitching: true }))
      expect(screen.getByTestId('header-portfolio-pnl-state')).toHaveTextContent('正在讀取組合資料')
      for (const [state, text, extra] of [
        ['different-dates', '各組合的報價不是同一天，先不合計', {}],
        [
          'different-dates',
          '各組合的報價不是同一天（1/4、1/5），先不合計',
          {
            quoteDates: ['2026-01-05', '2026-01-04'],
            moneyCoverage: { complete: false, reason: 'different-dates' },
          },
        ],
        ['incomplete', '有組合資料不完整，無法合計', {}],
      ]) {
        rerender(
          show(
            certified({
              scope: 'overview',
              state,
              priceComplete: false,
              money: null,
              percent: null,
              ...extra,
            }),
            { viewMode: 'overview' }
          )
        )
        expect(screen.getByTestId('header-portfolio-pnl-state')).toHaveTextContent(text)
        expect(screen.getByTestId('header-portfolio-pnl')).toHaveTextContent('多組合合計')
      }
      // Fake clock on 2026-01-09: real data dates (1/4, 1/5) must be shown, never today (1/9),
      // and aggregate-only compliance mode must never leak codes or share counts.
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-01-09T15:00:00+08:00'))
      try {
        rerender(
          show(
            certified({
              scope: 'overview',
              state: 'different-dates',
              priceComplete: false,
              money: null,
              percent: null,
              quoteDates: ['2026-01-04', '2026-01-05'],
              moneyCoverage: { complete: false, reason: 'different-dates' },
            }),
            { viewMode: 'overview', complianceViewMode: 'insider-compressed' }
          )
        )
        const stateText = screen.getByTestId('header-portfolio-pnl-state').textContent || ''
        expect(stateText).toBe('各組合的報價不是同一天（1/4、1/5），先不合計')
        expect(stateText).not.toContain('1/9')
        expect(stateText).not.toMatch(/\b\d{4}\b/)
        expect(stateText).not.toContain('股')
      } finally {
        vi.useRealTimers()
      }
    }
  )
})

function SearchNavHarness() {
  const mobileRef = useRef(null)
  const cmdK = useCmdK({ headerProps: buildProps() })
  useEffect(() => {
    window.addEventListener('keydown', cmdK.handleGlobalKeyDown)
    return () => window.removeEventListener('keydown', cmdK.handleGlobalKeyDown)
  }, [cmdK.handleGlobalKeyDown])
  return (
    <>
      <output data-testid="search-mode">{cmdK.isMobile ? 'mobile' : 'desktop'}</output>
      <Header {...buildProps()} mobileSearchTriggerRef={mobileRef} />
      <CmdKPalette
        mobileRestoreFocusRef={mobileRef}
        open={cmdK.open}
        query={cmdK.query}
        results={cmdK.results}
        onQueryChange={cmdK.setQuery}
        onClose={cmdK.closePalette}
        onKeyDown={cmdK.onInputKeyDown}
      />
    </>
  )
}

describe('Nav · 契約 9 · 手機搜尋與還焦', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/')
    Object.defineProperty(window, 'scrollTo', { writable: true, value: vi.fn() })
    // Coarse 844×390: width-only matches false, canonical matches true.
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((query) => ({
        matches: query === MOBILE_MEDIA_QUERY,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    })
  })
  afterEach(() => {
    cleanup()
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
  })

  // @fidelity-contract nav-mobile-search-handoff-and-close
  it('puts search first and hands focus to a real closeable canonical-mobile palette', async () => {
    render(<SearchNavHarness />)
    expect(screen.getByTestId('search-mode')).toHaveTextContent('mobile')
    const toggle = screen.getByTestId('header-mobile-overflow-toggle')
    expect(toggle).toHaveAccessibleName('開啟更多操作')
    expect(toggle).toHaveAttribute('aria-controls', 'header-mobile-actions-drawer')
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const drawer = screen.getByTestId('header-mobile-actions-drawer')
    const search = screen.getByTestId('header-mobile-search')
    expect(drawer.querySelector('button, input, select, a[href]')).toBe(search)
    expect(search).toHaveTextContent('搜尋')
    expect(search).toHaveAttribute('type', 'button')
    expect(search).toHaveAttribute('aria-haspopup', 'dialog')
    fireEvent.click(search)
    expect(screen.queryByTestId('header-mobile-actions-drawer')).not.toBeInTheDocument()
    const dialog = screen.getByRole('dialog', { name: '全局搜尋' })
    const input = within(dialog).getByRole('combobox', { name: '搜尋內容' })
    expect(input).toHaveFocus()
    fireEvent.change(input, { target: { value: '事件' } })
    await new Promise((resolve) => requestAnimationFrame(resolve))
    expect(input).toHaveFocus()
    expect(input).toHaveValue('事件')
    expect(dialog).toHaveTextContent('點一下結果即可跳轉')
    expect(dialog).not.toHaveTextContent(/Esc/)
    expect(document.querySelector('.cmd-k-fab')).toBeNull()
    const close = screen.getByTestId('cmd-k-close')
    expect(close.tagName).toBe('BUTTON')
    expect(close).toHaveAttribute('type', 'button')
    expect(close).toHaveAccessibleName('關閉全局搜尋')
    fireEvent.click(close)
    await waitFor(() => expect(toggle).toHaveFocus())
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(window.matchMedia).toHaveBeenCalledWith(MOBILE_MEDIA_QUERY)
  })

  it.each(['Escape', 'backdrop'])('restores the current header toggle after %s', async (path) => {
    render(<SearchNavHarness />)
    const toggle = screen.getByTestId('header-mobile-overflow-toggle')
    fireEvent.click(toggle)
    fireEvent.click(screen.getByTestId('header-mobile-search'))
    const dialog = screen.getByRole('dialog')
    fireEvent.click(dialog)
    expect(dialog).toBeInTheDocument()
    if (path === 'Escape') fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' })
    else fireEvent.click(dialog.parentElement)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await waitFor(() => expect(toggle).toHaveFocus())
    expect(screen.queryByTestId('header-mobile-actions-drawer')).not.toBeInTheDocument()
  })
})

describe('Header · completion details contract 11', () => {
  beforeEach(() => {
    mockMatchMedia(false)
  })
  afterEach(cleanup)
  it('renders shared financial-only states, remaining preview count and no target refresh', async () => {
    const { buildHoldingCompletion, buildCompletionWorkflowCue } =
      await import('../../src/lib/holdingCompletion.js')
    const { completionReadings, holding, history } =
      await import('../fixtures/holding-completion.js')
    const rows = Array.from({ length: 8 }, (_, i) => holding(String(i + 1)))
    const hst = history({
      targets: {
        terminal: true,
        value: Object.fromEntries(
          rows.map((row) => [row.code, { reports: [{ targetPrice: 120 }] }])
        ),
      },
    })
    const data = buildHoldingCompletion({
      portfolioId: 'me',
      readings: completionReadings(rows),
      history: hst,
    })
    render(
      <Header
        {...buildProps({
          workflowCue: { ...buildCompletionWorkflowCue(data), viewMode: 'retail' },
        })}
      />
    )
    fireEvent.click(screen.getByTestId('header-notice-toggle'))
    const notice = screen.getByTestId('header-notice-drawer')
    expect(notice).toHaveTextContent('8 檔資料待補齊')
    expect(notice).toHaveTextContent('目前持倉有目標價或財報資料缺件，請至持倉頁查看。')
    expect(notice).toHaveTextContent('另有 2 檔，查看補齊細節可見全部')
    expect(within(notice).getAllByTestId('holding-completion-dataset')).toHaveLength(12)
    expect(notice).toHaveTextContent('財報：缺少可用資料')
    expect(notice).toHaveTextContent('目標價：僅供參考')
    expect(within(notice).queryByText('重新整理目標價')).toBeNull()
    expect(within(notice).getByTestId('header-completion-details-action')).toHaveTextContent(
      '查看補齊細節'
    )
  })
  it('masked notice contains aggregates only, without identities in any DOM attribute', async () => {
    const { buildHoldingCompletion, buildCompletionWorkflowCue } =
      await import('../../src/lib/holdingCompletion.js')
    const { completionReadings, holding, history } =
      await import('../fixtures/holding-completion.js')
    const data = buildHoldingCompletion({
      portfolioId: 'me',
      readings: completionReadings([holding()]),
      history: history(),
    })
    render(
      <Header
        {...buildProps({
          workflowCue: { ...buildCompletionWorkflowCue(data), viewMode: 'insider-compressed' },
        })}
      />
    )
    fireEvent.click(screen.getByTestId('header-notice-toggle'))
    const notice = screen.getByTestId('header-notice-drawer')
    expect(notice.outerHTML).not.toContain('2330')
    expect(notice.outerHTML).not.toContain('名稱')
    expect(notice).toHaveTextContent('目標價缺 1 檔')
    expect(notice).toHaveTextContent('財報缺 1 檔')
    expect(notice).toHaveTextContent('狀態待確認 0 檔')
  })
})

it('#881 already-open CTA remains actionable when completion finishes before the click', async () => {
  mockMatchMedia(false)
  const { buildCompletionWorkflowCue } = await import('../../src/lib/holdingCompletion.js')
  const open = vi.fn()
  const missing = {
    scope: 'me:book1',
    count: 1,
    targetCount: 1,
    financialCount: 0,
    unknownCount: 0,
    rows: [
      {
        code: '2330',
        name: '名稱',
        target: { state: 'missing', values: [] },
        fundamentals: { state: 'available', values: [] },
      },
    ],
    status: '',
  }
  const done = {
    ...missing,
    count: 0,
    targetCount: 0,
    rows: [],
    status: '目前持倉沒有待補齊資料。',
  }
  const { rerender } = render(
    <Header
      {...buildProps({ workflowCue: { ...buildCompletionWorkflowCue(missing), onOpen: open } })}
    />
  )
  fireEvent.click(screen.getByTestId('header-notice-toggle'))
  rerender(
    <Header
      {...buildProps({
        workflowCue: null,
        completionDetails: {
          ...buildCompletionWorkflowCue(
            { ...done, scope: 'pending', viewScope: null, status: '補齊狀態尚未確認。' },
            true
          ),
          onOpen: open,
        },
      })}
    />
  )
  expect(screen.getByTestId('header-notice-drawer')).toHaveTextContent('補齊狀態尚未確認。')
  expect(screen.getByTestId('header-notice-drawer').outerHTML).not.toContain('2330')
  rerender(
    <Header
      {...buildProps({
        workflowCue: null,
        completionDetails: { ...buildCompletionWorkflowCue(done, true), onOpen: open },
      })}
    />
  )
  expect(screen.getByTestId('header-notice-drawer')).toHaveTextContent('目前持倉沒有待補齊資料。')
  expect(
    within(screen.getByTestId('header-notice-drawer')).getAllByText('目前持倉沒有待補齊資料。')
  ).toHaveLength(1)
  fireEvent.click(screen.getByTestId('header-completion-details-action'))
  expect(open).toHaveBeenCalledOnce()
  expect(screen.queryByTestId('header-notice-toggle')).toBeNull()
  cleanup()
})

describe('Nav · 契約 12 · desktop shared actions', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/')
    mockMatchMedia(false)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })
  const actionIds = [
    'weekly-export-copy',
    'weekly-export-md',
    'weekly-export-pdf',
    'backup-export',
    'backup-import',
  ]
  const callbackKeys = [
    'copyWeeklyReport',
    'downloadWeeklyReportMarkdown',
    'downloadWeeklyReportPdf',
    'exportLocalBackup',
    'importLocalBackup',
  ]

  // @fidelity-contract nav-desktop-more-actions-reachable
  it('exposes grouped shared actions through the desktop disclosure in portfolio and overview', () => {
    for (const viewMode of ['portfolio', 'overview']) {
      const view = render(<Header {...buildProps({ viewMode })} />)
      const toggle = screen.getByTestId('header-desktop-more-toggle')
      expect(toggle).toHaveAccessibleName('更多操作')
      expect(toggle).toHaveAttribute('type', 'button')
      expect(toggle).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByTestId('weekly-export-copy')).toBeNull()
      fireEvent.click(toggle)
      const panel = screen.getByRole('region', { name: '更多操作' })
      expect(toggle).toHaveAttribute('aria-controls', panel.id)
      expect(within(panel).getByText('週報')).toBeVisible()
      expect(within(panel).getByText('備份', { selector: 'div.type-label' })).toBeVisible()
      expect(
        within(panel)
          .getAllByRole('button')
          .map((node) => node.dataset.testid)
      ).toEqual(actionIds)
      expect(panel).not.toHaveAttribute('aria-modal')
      for (const button of within(panel).getAllByRole('button')) {
        expect(button.style.minHeight).toBe('44px')
        expect(button.style.minWidth).toBe('44px')
      }
      expect(document.querySelectorAll('input[type="file"]')).toHaveLength(1)
      view.unmount()
    }
  })

  // @fidelity-contract nav-more-actions-share-handlers
  it('uses only the latest portfolio callbacks for all five actions in both modes', () => {
    for (const mobile of [false, true]) {
      mockMatchMedia(mobile)
      const a = buildProps()
      const b = buildProps({ activePortfolioId: 'jlc' })
      const view = render(<Header {...a} />)
      view.rerender(<Header {...b} />)
      fireEvent.click(
        screen.getByTestId(mobile ? 'header-mobile-overflow-toggle' : 'header-desktop-more-toggle')
      )
      const input = document.getElementById('header-backup-file-input')
      const pick = vi.spyOn(input, 'click').mockImplementation(() => {})
      actionIds.forEach((id) => fireEvent.click(screen.getByTestId(id)))
      expect(pick).toHaveBeenCalledTimes(1)
      fireEvent.change(input, {
        target: { files: [new File(['{}'], 'fixture.json', { type: 'application/json' })] },
      })
      callbackKeys.forEach((key) => {
        expect(b[key]).toHaveBeenCalledTimes(1)
        expect(a[key]).not.toHaveBeenCalled()
      })
      expect(document.querySelectorAll('#header-backup-file-input')).toHaveLength(1)
      pick.mockRestore()
      view.unmount()
    }
  })

  // @fidelity-contract nav-desktop-more-actions-keyboard
  it('supports native keyboard order and scoped dismissal without trapping or stealing focus', async () => {
    const user = (await import('@testing-library/user-event')).default.setup()
    render(
      <>
        <Header {...buildProps()} />
        <button data-testid="outside">outside</button>
      </>
    )
    const toggle = screen.getByTestId('header-desktop-more-toggle')
    toggle.focus()
    await user.keyboard('{Enter}')
    expect(toggle).toHaveFocus()
    for (const id of actionIds) {
      await user.tab()
      expect(screen.getByTestId(id)).toHaveFocus()
    }
    await user.tab({ shift: true })
    expect(screen.getByTestId('backup-export')).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(toggle).toHaveFocus()
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await user.keyboard(' ')
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await user.click(screen.getByTestId('outside'))
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByTestId('outside')).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.getByTestId('outside')).toHaveFocus()
    await user.click(toggle)
    for (let i = 0; i < 6; i += 1) await user.tab()
    await waitFor(() => expect(toggle).toHaveAttribute('aria-expanded', 'false'))
    expect(screen.getByTestId('outside')).toHaveFocus()
  })

  it('preserves the input across canonical mode changes and cancelled picking', async () => {
    const media = []
    let mobile = false
    window.matchMedia = vi.fn((query) => {
      const state = {
        media: query,
        matches: mobile,
        addEventListener: (_, cb) => {
          state.cb = cb
        },
        removeEventListener: vi.fn(),
      }
      media.push(state)
      return state
    })
    const props = buildProps()
    render(<Header {...props} />)
    fireEvent.click(screen.getByTestId('header-desktop-more-toggle'))
    const input = document.getElementById('header-backup-file-input')
    vi.spyOn(input, 'click').mockImplementation(() => {})
    screen.getByTestId('backup-import').focus()
    fireEvent.click(screen.getByTestId('backup-import'))
    const { act } = await import('@testing-library/react')
    await act(async () => {
      mobile = true
      media.forEach((m) => {
        m.matches = true
        m.cb?.()
      })
    })
    expect(document.getElementById('header-backup-file-input')).toBe(input)
    expect(screen.queryByTestId('header-mobile-actions-drawer')).toBeNull()
    fireEvent(input, new Event('cancel'))
    expect(props.importLocalBackup).not.toHaveBeenCalled()
    expect(screen.getByTestId('header-mobile-overflow-toggle')).toHaveFocus()
    await act(async () => {
      mobile = false
      media.forEach((m) => {
        m.matches = false
        m.cb?.()
      })
    })
    expect(document.getElementById('header-backup-file-input')).toBe(input)
    expect(screen.getByTestId('header-desktop-more-toggle')).toHaveAttribute(
      'aria-expanded',
      'false'
    )
  })

  it('keeps saved results visible after closing and when they arrive after closing', () => {
    const props = buildProps()
    const view = render(<Header {...props} />)
    fireEvent.click(screen.getByTestId('header-desktop-more-toggle'))
    view.rerender(<Header {...props} saved="匯入失敗" />)
    expect(
      within(screen.getByRole('region', { name: '更多操作' })).getByText('匯入失敗')
    ).toBeVisible()
    fireEvent.click(screen.getByTestId('header-desktop-more-toggle'))
    expect(
      within(screen.getByTestId('header-desktop-action-result')).getByText('匯入失敗')
    ).toBeVisible()
    view.rerender(<Header {...props} saved="已下載" />)
    expect(
      within(screen.getByTestId('header-desktop-action-result')).getByText('已下載')
    ).toBeVisible()
    expect(
      screen.getAllByRole('status').filter((node) => node.textContent === '已下載')
    ).toHaveLength(1)
  })
})
