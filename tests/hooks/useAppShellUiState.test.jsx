import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ACTIVE_PORTFOLIO_KEY } from '../../src/constants.js'
import { useAppShellUiState } from '../../src/hooks/useAppShellUiState.js'
import { buildLastActiveTabStorageKey } from '../../src/lib/tabPersistence.js'

function createStorageMock(seed = {}) {
  const store = new Map(Object.entries(seed))

  return {
    getItem: vi.fn((key) => (store.has(key) ? store.get(key) : null)),
    setItem: vi.fn((key, value) => {
      store.set(key, String(value))
    }),
    removeItem: vi.fn((key) => {
      store.delete(key)
    }),
    clear: vi.fn(() => {
      store.clear()
    }),
  }
}

function installStorage(seed = {}) {
  const mock = createStorageMock(seed)
  Object.defineProperty(globalThis, 'localStorage', {
    value: mock,
    configurable: true,
    writable: true,
  })
  return mock
}

describe('hooks/useAppShellUiState.js', () => {
  beforeEach(() => {
    installStorage({
      [ACTIVE_PORTFOLIO_KEY]: JSON.stringify('me'),
    })
    window.history.replaceState({}, '', '/')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('defaults to dashboard, persists explicit tab changes, and skips storage writes on internal resets', () => {
    const resetTradeCapture = vi.fn()
    const resetTradeCaptureRef = { current: resetTradeCapture }
    const { result } = renderHook(() => useAppShellUiState({ resetTradeCaptureRef }))

    expect(result.current.tab).toBe('dashboard')

    act(() => {
      result.current.setTab('research')
      result.current.setScanQuery('2330')
      result.current.setScanFilter('虧損')
      result.current.setFilterType('重大事件')
      result.current.setCatalystFilter('法說會')
      result.current.setSortBy('pnl')
      result.current.setShowReversal(true)
      result.current.setDailyExpanded(true)
      result.current.setExpandedStock('2330')
      result.current.setExpandedNews(new Set(['event-1']))
      result.current.setReviewingEvent({ id: 'event-1' })
      result.current.setReviewForm({ summary: 'draft' })
      result.current.setResearchTarget('2330')
      result.current.setResearchResults({ code: '2330' })
    })

    expect(localStorage.setItem).toHaveBeenCalledWith(
      buildLastActiveTabStorageKey('me'),
      'research'
    )
    localStorage.setItem.mockClear()

    act(() => {
      result.current.resetTransientUiState({ resetTab: true })
    })

    expect(resetTradeCapture).toHaveBeenCalledTimes(1)
    expect(localStorage.setItem).not.toHaveBeenCalled()
    expect(result.current.tab).toBe('dashboard')
    expect(result.current.scanQuery).toBe('')
    expect(result.current.scanFilter).toBe('全部')
    expect(result.current.filterType).toBe('全部')
    expect(result.current.catalystFilter).toBe('全部')
    expect(result.current.sortBy).toBe('pnl')
    expect(result.current.showReversal).toBe(true)
    expect(result.current.dailyExpanded).toBe(false)
    expect(result.current.expandedStock).toBe(null)
    expect(Array.from(result.current.expandedNews)).toEqual([])
    expect(result.current.reviewingEvent).toBe(null)
    expect(result.current.reviewForm).toMatchObject({
      actual: 'up',
      actualNote: '',
      lessons: '',
      exitDate: null,
      priceAtExit: null,
    })
    expect(result.current.researchTarget).toBe(null)
    expect(result.current.researchResults).toBe(null)
  })

  it('hydrates the active portfolio tab from localStorage and restores per-portfolio memory independently', () => {
    installStorage({
      [ACTIVE_PORTFOLIO_KEY]: JSON.stringify('9990'),
      [buildLastActiveTabStorageKey('9990')]: 'holdings',
      [buildLastActiveTabStorageKey('me')]: 'news',
    })

    const { result } = renderHook(() => useAppShellUiState())

    expect(result.current.tab).toBe('holdings')

    act(() => {
      result.current.restoreTabForPortfolio('me')
    })

    expect(result.current.tab).toBe('news')

    act(() => {
      result.current.setTab('daily')
    })

    expect(localStorage.setItem).toHaveBeenLastCalledWith(
      buildLastActiveTabStorageKey('me'),
      'daily'
    )
  })

  it('falls back to dashboard when persisted storage contains an invalid tab key', () => {
    installStorage({
      [ACTIVE_PORTFOLIO_KEY]: JSON.stringify('9990'),
      [buildLastActiveTabStorageKey('9990')]: 'overview',
    })

    const { result } = renderHook(() => useAppShellUiState())

    expect(result.current.tab).toBe('dashboard')
  })

  it('resolves /portfolio/:id/chips as the research tab instead of falling back to dashboard', () => {
    installStorage({
      [ACTIVE_PORTFOLIO_KEY]: JSON.stringify('me'),
      [buildLastActiveTabStorageKey('me')]: 'dashboard',
    })
    window.history.replaceState({}, '', '/portfolio/me/chips')

    const { result } = renderHook(() => useAppShellUiState())

    expect(result.current.tab).toBe('research')
    expect(window.location.pathname).toBe('/portfolio/me/chips')
  })

  it('canonicalizes the chips path alias to /research during portfolio restore', () => {
    installStorage({
      [ACTIVE_PORTFOLIO_KEY]: JSON.stringify('me'),
      [buildLastActiveTabStorageKey('me')]: 'dashboard',
    })
    window.history.replaceState({}, '', '/portfolio/me/chips?capture=canonical#flow')

    const { result } = renderHook(() => useAppShellUiState())

    act(() => {
      result.current.restoreTabForPortfolio('me')
    })

    expect(result.current.tab).toBe('research')
    expect(window.location.pathname).toBe('/portfolio/me/research')
    expect(window.location.search).toBe('?capture=canonical')
    expect(window.location.hash).toBe('#flow')
  })

  it('keeps /portfolio/:id/research as the canonical research tab path', () => {
    installStorage({
      [ACTIVE_PORTFOLIO_KEY]: JSON.stringify('me'),
      [buildLastActiveTabStorageKey('me')]: 'dashboard',
    })
    window.history.replaceState({}, '', '/portfolio/me/research')

    const { result } = renderHook(() => useAppShellUiState())

    act(() => {
      result.current.restoreTabForPortfolio('me')
    })

    expect(result.current.tab).toBe('research')
    expect(window.location.pathname).toBe('/portfolio/me/research')
  })

  it('still falls back unknown portfolio paths to dashboard during restore', () => {
    installStorage({
      [ACTIVE_PORTFOLIO_KEY]: JSON.stringify('me'),
    })
    window.history.replaceState({}, '', '/portfolio/me/not-a-tab')

    const { result } = renderHook(() => useAppShellUiState())

    act(() => {
      result.current.restoreTabForPortfolio('me')
    })

    expect(result.current.tab).toBe('dashboard')
    expect(window.location.pathname).toBe('/portfolio/me/dashboard')
  })

  it('hydrates holdings detail state from pathname and query, then syncs browser history on open / close', () => {
    window.history.replaceState({}, '', '/portfolio/me/holdings?stock=2330')

    const { result } = renderHook(() => useAppShellUiState())

    expect(result.current.tab).toBe('holdings')
    expect(result.current.detailStockCode).toBe('2330')

    act(() => {
      result.current.setDetailStockCode('2454')
    })

    expect(window.location.pathname).toBe('/portfolio/me/holdings')
    // A7 URL contract sync (Codex Round 8): setDetailStockCode also writes
    // ?expandedStock= via setExpandedStock so the focus state lives in the
    // URL too — refresh / share-link / history hydrate stays consistent.
    expect(window.location.search).toContain('stock=2454')
    expect(window.location.search).toContain('expandedStock=2454')
    expect(result.current.detailStockCode).toBe('2454')

    act(() => {
      result.current.setDetailStockCode(null)
    })

    // setDetailStockCode(null) clears ?stock= but doesn't auto-clear focus;
    // separate setExpandedStock(null) is needed to clean ?expandedStock=.
    expect(window.location.search).not.toContain('stock=2454')
    expect(result.current.detailStockCode).toBe(null)

    act(() => {
      window.history.pushState({}, '', '/portfolio/me/holdings?stock=2330')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })

    expect(result.current.tab).toBe('holdings')
    expect(result.current.detailStockCode).toBe('2330')
  })

  it('hydrates canonical capture holdings aliases without relying on sticky tab storage', () => {
    installStorage({
      [ACTIVE_PORTFOLIO_KEY]: JSON.stringify('me'),
      [buildLastActiveTabStorageKey('me')]: 'daily',
    })
    window.history.replaceState(
      {},
      '',
      '/portfolio/me/holdings?capture=canonical&drawer=702157&expandedHoldingCode=702157'
    )

    const { result } = renderHook(() => useAppShellUiState())

    expect(result.current.captureMode).toBe(true)
    expect(result.current.tab).toBe('holdings')
    expect(result.current.detailStockCode).toBe('702157')
    expect(result.current.expandedStock).toBe('702157')
  })

  it('hydrates canonical expanded holding without opening the drawer', () => {
    installStorage({
      [ACTIVE_PORTFOLIO_KEY]: JSON.stringify('me'),
      [buildLastActiveTabStorageKey('me')]: 'daily',
    })
    window.history.replaceState(
      {},
      '',
      '/portfolio/me/holdings?capture=canonical&expandedHoldingCode=702157'
    )

    const { result } = renderHook(() => useAppShellUiState())

    expect(result.current.tab).toBe('holdings')
    expect(result.current.detailStockCode).toBe(null)
    expect(result.current.expandedStock).toBe('702157')
  })

  it('removes both stock and drawer query aliases when closing detail state', () => {
    window.history.replaceState({}, '', '/portfolio/me/holdings?capture=canonical&drawer=702157')

    const { result } = renderHook(() => useAppShellUiState())

    expect(result.current.detailStockCode).toBe('702157')

    act(() => {
      result.current.setDetailStockCode(null)
    })

    expect(window.location.search).toBe('?capture=canonical')
    expect(result.current.detailStockCode).toBe(null)
  })

  it('syncs window pathname when setTab is called from a portfolio path', () => {
    window.history.replaceState({}, '', '/portfolio/me/dashboard')

    const { result } = renderHook(() => useAppShellUiState())

    expect(result.current.tab).toBe('dashboard')

    act(() => {
      result.current.setTab('daily')
    })

    expect(window.location.pathname).toBe('/portfolio/me/daily')
    expect(result.current.tab).toBe('daily')
  })

  it('syncs window pathname when setTab is called from root', () => {
    window.history.replaceState({}, '', '/')

    const { result } = renderHook(() => useAppShellUiState())

    act(() => {
      result.current.setTab('events')
    })

    expect(window.location.pathname).toBe('/portfolio/me/events')
  })

  // Charter P3 batch 2 R3 fix (Codex R2 P1.2): daily-only query params
  // (`date`, `dailyDemoState`) must NOT leak into non-daily panel URLs when
  // the user navigates away. Without this strip, clicking an archive on
  // Daily then switching to Holdings creates `/portfolio/me/holdings?date=...`
  // which is meaningless context for Holdings and would silently reactivate
  // when returning to Daily.
  it('R3: strips daily-only params (date, dailyDemoState) when navigating away from daily', () => {
    window.history.replaceState({}, '', '/portfolio/me/daily?date=2026-05-15&dailyDemoState=ready')

    const { result } = renderHook(() => useAppShellUiState())

    act(() => {
      result.current.setTab('holdings')
    })

    expect(window.location.pathname).toBe('/portfolio/me/holdings')
    expect(window.location.search).not.toContain('date=')
    expect(window.location.search).not.toContain('dailyDemoState')
  })

  it('R3: preserves daily-only params when navigating INTO daily (or staying on daily)', () => {
    window.history.replaceState({}, '', '/portfolio/me/holdings?date=2026-05-15')

    const { result } = renderHook(() => useAppShellUiState())

    act(() => {
      result.current.setTab('daily')
    })

    expect(window.location.pathname).toBe('/portfolio/me/daily')
    expect(window.location.search).toContain('date=2026-05-15')
  })

  // B-031 (full-sweep 2026-05-25) + Wave 4b B-014: fixture-flag query
  // keys (accuracyGate / morningNote / viewMode / todayPriority) are
  // scoped to whichever surface they QA. When the user navigates away
  // from daily they must be stripped alongside the legacy `date` /
  // `dailyDemoState` keys — otherwise a `?accuracyGate=hard` deep-link
  // would leak into news/research and cross-style downstream gates.
  it('B-031: strips fixture-flag params (accuracyGate / morningNote / viewMode / todayPriority) on cross-route nav', () => {
    window.history.replaceState(
      {},
      '',
      '/portfolio/me/daily?accuracyGate=hard&morningNote=demo&viewMode=insider&todayPriority=demo'
    )

    const { result } = renderHook(() => useAppShellUiState())

    act(() => {
      result.current.setTab('holdings')
    })

    expect(window.location.pathname).toBe('/portfolio/me/holdings')
    expect(window.location.search).not.toContain('accuracyGate=')
    expect(window.location.search).not.toContain('morningNote=')
    expect(window.location.search).not.toContain('viewMode=')
    // Wave 4b (B-014 design): `todayPriority` joined FIXTURE_FLAG_KEYS
    // and must be stripped on cross-route nav alongside the other 3.
    expect(window.location.search).not.toContain('todayPriority=')
  })

  // B-031 R2 (Codex R1 P3) + Wave 4b B-014: real parser+strip
  // round-trip — parse fixture flags BEFORE nav, navigate cross-route,
  // then re-parse and confirm all four flags read null while unrelated
  // params survive. This catches the case where the strip-list silently
  // drops a key but the URL serialization happens to look fine.
  it('B-031 R2: parser round-trip — fixture flags parse to null after cross-route nav, unrelated params survive', async () => {
    const { parseFixtureFlags } = await import('../../src/lib/fixtureFlags.js')
    window.history.replaceState(
      {},
      '',
      '/portfolio/me/daily?accuracyGate=hard&morningNote=demo&viewMode=insider&todayPriority=demo&capture=canonical&expandedStock=2454'
    )

    // Before nav: parser sees all four flags.
    expect(parseFixtureFlags(new URLSearchParams(window.location.search))).toEqual({
      accuracyGate: 'hard',
      morningNote: 'demo',
      viewMode: 'insider',
      todayPriority: 'demo',
    })

    const { result } = renderHook(() => useAppShellUiState())
    act(() => {
      result.current.setTab('news')
    })

    // After cross-route nav: parser sees all-null for all four flags
    // (they were stripped — `FIXTURE_FLAG_KEYS` spread now includes
    // `todayPriority` so the strip covers it automatically) AND
    // unrelated query params survive.
    const postNavParams = new URLSearchParams(window.location.search)
    expect(parseFixtureFlags(postNavParams)).toEqual({
      accuracyGate: null,
      morningNote: null,
      viewMode: null,
      todayPriority: null,
    })
    expect(postNavParams.get('capture')).toBe('canonical')
    expect(postNavParams.get('expandedStock')).toBe('2454')
  })

  // Wave 4c R2 (Codex Wave 4c R1 P1): `todayPriority` is scoped to
  // the Dashboard surface. When the canonical `/portfolio/:id` →
  // `/portfolio/:id/dashboard` rewrite fires, stripping it would
  // erase the deep-link the user just opened. Lock that the flag
  // survives the dashboard rewrite, while still being stripped on
  // nav AWAY from dashboard to a non-dashboard tab.
  it('Wave 4c R2: preserves ?todayPriority on canonicalization to dashboard', () => {
    window.history.replaceState({}, '', '/portfolio/me?todayPriority=demo')

    const { result } = renderHook(() => useAppShellUiState())

    act(() => {
      result.current.setTab('dashboard')
    })

    expect(window.location.pathname).toBe('/portfolio/me/dashboard')
    expect(window.location.search).toContain('todayPriority=demo')
  })

  it('Wave 4c R2: strips ?todayPriority when navigating from dashboard to a non-dashboard tab', () => {
    window.history.replaceState({}, '', '/portfolio/me/dashboard?todayPriority=demo')

    const { result } = renderHook(() => useAppShellUiState())

    act(() => {
      result.current.setTab('news')
    })

    expect(window.location.pathname).toBe('/portfolio/me/news')
    expect(window.location.search).not.toContain('todayPriority=')
  })

  it('R3: preserves unrelated params when stripping daily-only ones', () => {
    window.history.replaceState(
      {},
      '',
      '/portfolio/me/daily?date=2026-05-15&capture=canonical&expandedStock=2454'
    )

    const { result } = renderHook(() => useAppShellUiState())

    act(() => {
      result.current.setTab('news')
    })

    expect(window.location.pathname).toBe('/portfolio/me/news')
    expect(window.location.search).not.toContain('date=')
    expect(window.location.search).toContain('capture=canonical')
    expect(window.location.search).toContain('expandedStock=2454')
  })

  it('does not rewrite pathname when current location is outside the active portfolio path', () => {
    window.history.replaceState({}, '', '/overview')

    const { result } = renderHook(() => useAppShellUiState())

    act(() => {
      result.current.setTab('daily')
    })

    expect(window.location.pathname).toBe('/overview')
  })

  it('writes URL when restoreTabForPortfolio falls back from a legacy persisted tab', () => {
    installStorage({
      [ACTIVE_PORTFOLIO_KEY]: JSON.stringify('me'),
      [buildLastActiveTabStorageKey('me')]: 'daily',
      // A key that is not in buildPortfolioTabs() and never was — 'events' used
      // to serve as the legacy example, but D5 made it a real tab, so it now
      // restores instead of falling back.
      [buildLastActiveTabStorageKey('9990')]: 'morning-note',
    })
    // Simulate the portfolio-switch flow where the URL is not yet path-driven (e.g. came from
    // root or overview) — restoreTabForPortfolio should honor the per-portfolio persisted tab
    // AND write that to URL so deep-link/refresh works.
    window.history.replaceState({}, '', '/')

    const { result } = renderHook(() => useAppShellUiState())

    act(() => {
      result.current.restoreTabForPortfolio('9990')
    })

    expect(result.current.tab).toBe('dashboard')
    expect(window.location.pathname).toBe('/portfolio/9990/dashboard')
  })

  it('writes URL when setDetailStockCode forces a tab change to holdings', () => {
    window.history.replaceState({}, '', '/portfolio/me/daily')

    const { result } = renderHook(() => useAppShellUiState())

    act(() => {
      result.current.setDetailStockCode('2330')
    })

    expect(result.current.tab).toBe('holdings')
    expect(window.location.pathname).toBe('/portfolio/me/holdings')
    expect(window.location.search).toContain('stock=2330')
    expect(window.location.search).toContain('expandedStock=2330')
  })

  it('preserves search and hash when syncing pathname', () => {
    window.history.replaceState({}, '', '/portfolio/me/dashboard?source=ad#hero')

    const { result } = renderHook(() => useAppShellUiState())

    act(() => {
      result.current.setTab('news')
    })

    expect(window.location.pathname).toBe('/portfolio/me/news')
    expect(window.location.search).toBe('?source=ad')
    expect(window.location.hash).toBe('#hero')
  })

  it('canonicalizes the chips path alias to /research on popstate', () => {
    window.history.replaceState({}, '', '/portfolio/me/dashboard')

    const { result } = renderHook(() => useAppShellUiState())

    act(() => {
      window.history.pushState({}, '', '/portfolio/me/chips?expandedStock=2330#flow')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })

    expect(result.current.tab).toBe('research')
    expect(result.current.expandedStock).toBe('2330')
    expect(window.location.pathname).toBe('/portfolio/me/research')
    expect(window.location.search).toBe('?expandedStock=2330')
    expect(window.location.hash).toBe('#flow')
  })

  // A7 deep-link parity (Codex Round 7 hardening, 2026-05-10 audit) ─────────
  it('respects /daily pathname over expandedStock query for restoreTabForPortfolio', () => {
    // /portfolio/me/daily?expandedStock=2330 must land on daily with focus,
    // NOT get hijacked into holdings just because expandedStock is in URL.
    window.history.replaceState({}, '', '/portfolio/me/daily?expandedStock=2330')

    const { result } = renderHook(() => useAppShellUiState())

    act(() => {
      result.current.restoreTabForPortfolio('me')
    })

    expect(result.current.tab).toBe('daily')
    expect(result.current.expandedStock).toBe('2330')
  })

  it('still routes to holdings when only expandedStock is present (no daily/news path)', () => {
    window.history.replaceState({}, '', '/portfolio/me?expandedStock=2330')

    const { result } = renderHook(() => useAppShellUiState())

    act(() => {
      result.current.restoreTabForPortfolio('me')
    })

    expect(result.current.tab).toBe('holdings')
    expect(result.current.expandedStock).toBe('2330')
  })

  it('respects /news pathname over expandedStock query', () => {
    window.history.replaceState({}, '', '/portfolio/me/news?expandedStock=2330')

    const { result } = renderHook(() => useAppShellUiState())

    act(() => {
      result.current.restoreTabForPortfolio('me')
    })

    expect(result.current.tab).toBe('news')
    expect(result.current.expandedStock).toBe('2330')
  })

  // A7 URL contract sync (Codex Round 8 hardening, 2026-05-10 audit) ───────
  it('setExpandedStock(null) clears ?expandedStock= URL query', () => {
    window.history.replaceState({}, '', '/portfolio/me/daily?expandedStock=2330')

    const { result } = renderHook(() => useAppShellUiState())

    expect(result.current.expandedStock).toBe('2330')

    act(() => {
      result.current.setExpandedStock(null)
    })

    expect(result.current.expandedStock).toBe(null)
    expect(window.location.search).not.toContain('expandedStock')
  })

  it('setExpandedStock("2330") writes ?expandedStock=2330 URL query', () => {
    window.history.replaceState({}, '', '/portfolio/me/daily')

    const { result } = renderHook(() => useAppShellUiState())

    act(() => {
      result.current.setExpandedStock('2330')
    })

    expect(result.current.expandedStock).toBe('2330')
    expect(window.location.search).toContain('expandedStock=2330')
  })

  // Round 9: canonical alias `?expandedHoldingCode=` must also be cleaned
  // so canonical capture mode doesn't re-hydrate stale focus after clear.
  it('setExpandedStock(null) also removes ?expandedHoldingCode= canonical alias', () => {
    window.history.replaceState(
      {},
      '',
      '/portfolio/me/daily?capture=canonical&expandedHoldingCode=702157'
    )

    const { result } = renderHook(() => useAppShellUiState())

    expect(result.current.expandedStock).toBe('702157')

    act(() => {
      result.current.setExpandedStock(null)
    })

    expect(window.location.search).not.toContain('expandedHoldingCode')
    expect(window.location.search).not.toContain('expandedStock')
    expect(window.location.search).toContain('capture=canonical')
  })

  it('setExpandedStock("2330") drops stale ?expandedHoldingCode= alias so fresh value wins', () => {
    window.history.replaceState({}, '', '/portfolio/me/daily?expandedHoldingCode=702157')

    const { result } = renderHook(() => useAppShellUiState())

    act(() => {
      result.current.setExpandedStock('2330')
    })

    expect(window.location.search).toContain('expandedStock=2330')
    expect(window.location.search).not.toContain('expandedHoldingCode')
  })
})
