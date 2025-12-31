import { useCallback, useEffect, useRef, useState } from 'react'
import { DEFAULT_CANONICAL_PORTFOLIO_TAB } from '../constants.js'
import { APP_LABELS } from '../lib/appMessages.js'
import { createDefaultReviewForm } from '../lib/eventUtils.js'
import { FIXTURE_FLAG_KEYS } from '../lib/fixtureFlags.js'
import { buildPortfolioTabs } from '../lib/navigationTabs.js'
import {
  readActivePortfolioIdForTabPersistence,
  readPersistedTabForPortfolio,
  writePersistedTabForPortfolio,
} from '../lib/tabPersistence.js'

// D5 undid the v2 IA merge: watchlist/events are first-class tabs again, so the
// builder already yields them and the back-compat append that used to sit here
// would now be a duplicate — a second place to forget when a tab is added.
const PATH_DRIVEN_TAB_KEYS = new Set(
  buildPortfolioTabs()
    .map((tab) => tab?.k)
    .filter((key) => key && key !== 'overview')
)

const PATH_DRIVEN_TAB_KEY_ALIASES = Object.freeze({
  chips: 'research',
})

// Slide direction follows the NAV order, so moving right in the tab bar always
// animates right. Derived, not re-typed: the hand-written copy had watchlist and
// events pinned at the end, which is where they landed when they had no tab —
// keeping that after D5 would animate 情報 → 觀察股 backwards.
const TAB_DIRECTION_ORDER = buildPortfolioTabs()
  .map((tab) => tab?.k)
  .filter(Boolean)

function resolveTabDirection(currentTab, nextTab) {
  const currentIndex = TAB_DIRECTION_ORDER.indexOf(currentTab)
  const nextIndex = TAB_DIRECTION_ORDER.indexOf(nextTab)
  if (currentIndex === -1 || nextIndex === -1) return 'l'
  return nextIndex < currentIndex ? 'r' : 'l'
}

export function readCanonicalCaptureStateFromWindow() {
  if (typeof window === 'undefined') return null
  const params = new URLSearchParams(window.location.search)
  const screenshotState =
    window.__screenshotParityState && typeof window.__screenshotParityState === 'object'
      ? window.__screenshotParityState.captureState
      : null
  const designState =
    window.__designState && typeof window.__designState === 'object' ? window.__designState : null
  const injectedState =
    screenshotState && typeof screenshotState === 'object' ? screenshotState : designState || {}

  const captureMode =
    params.get('capture') === 'canonical' || Boolean(window.__screenshotParityState)
  const drawerCode = String(params.get('drawer') || params.get('stock') || '').trim()
  const expandedHoldingCode = String(params.get('expandedHoldingCode') || drawerCode || '').trim()

  return {
    captureMode,
    drawerCode: drawerCode || null,
    expandedHoldingCode: expandedHoldingCode || null,
    newsView: String(params.get('newsView') || injectedState.newsView || '').trim() || null,
    tradeStep: String(params.get('tradeStep') || injectedState.tradeStep || '').trim() || null,
    selectedLogId:
      String(params.get('selectedLogId') || injectedState.selectedLogId || '').trim() || null,
  }
}

export function readCanonicalCaptureModeFromWindow() {
  return Boolean(readCanonicalCaptureStateFromWindow()?.captureMode)
}

function readDetailStockCodeFromWindow(captureState = readCanonicalCaptureStateFromWindow()) {
  if (typeof window === 'undefined') return null
  const params = new URLSearchParams(window.location.search)
  const code = String(captureState?.drawerCode || params.get('stock') || '').trim()
  return code || null
}

function readExpandedStockFromWindow(captureState = readCanonicalCaptureStateFromWindow()) {
  if (typeof window === 'undefined') return null
  const params = new URLSearchParams(window.location.search)
  const code = String(captureState?.expandedHoldingCode || params.get('expandedStock') || '').trim()
  return code || null
}

function readPathDrivenTabStateFromWindow() {
  if (typeof window === 'undefined') return null
  const pathSegments = window.location.pathname.split('/').filter(Boolean)
  const lastSegment = String(pathSegments[pathSegments.length - 1] || '').trim()
  const aliasTab = PATH_DRIVEN_TAB_KEY_ALIASES[lastSegment]
  if (aliasTab && PATH_DRIVEN_TAB_KEYS.has(aliasTab)) {
    return { tabKey: aliasTab, shouldCanonicalize: aliasTab !== lastSegment }
  }
  if (PATH_DRIVEN_TAB_KEYS.has(lastSegment)) {
    return { tabKey: lastSegment, shouldCanonicalize: false }
  }
  return null
}

function readPathDrivenTabFromWindow() {
  return readPathDrivenTabStateFromWindow()?.tabKey || null
}

function writeDetailStockCodeToWindow(nextCode, { replace = false } = {}) {
  if (typeof window === 'undefined') return

  const normalizedCode = String(nextCode || '').trim()
  const params = new URLSearchParams(window.location.search)
  if (normalizedCode) params.set('stock', normalizedCode)
  else {
    params.delete('stock')
    params.delete('drawer')
  }

  const search = params.toString()
  const nextUrl = `${window.location.pathname}${search ? `?${search}` : ''}${window.location.hash || ''}`
  const historyMethod = replace ? 'replaceState' : 'pushState'
  window.history[historyMethod](window.history.state, '', nextUrl)
}

/**
 * A7 deep-link URL contract (Codex Round 8/9 hardening, 2026-05-10 audit):
 * keeps the `?expandedStock=` query AND the canonical `?expandedHoldingCode=`
 * alias in sync with the brain store. Clearing focus removes both so
 * canonical capture mode (`?capture=canonical&expandedHoldingCode=702157`)
 * doesn't re-hydrate stale focus after setExpandedStock(null).
 *
 * The reader (readExpandedStockFromWindow) prefers expandedHoldingCode over
 * expandedStock, so on set we also drop expandedHoldingCode to ensure the
 * fresh value wins.
 * @param {unknown} nextCode
 * @param {{ replace?: boolean }} [options]
 */
function writeExpandedStockToWindow(nextCode, { replace = true } = {}) {
  if (typeof window === 'undefined') return

  const normalizedCode = String(nextCode || '').trim()
  const params = new URLSearchParams(window.location.search)
  const currentExpandedStock = params.get('expandedStock') || ''
  const currentAlias = params.get('expandedHoldingCode') || ''
  const targetValue = normalizedCode

  // Compare both params so a stale `?expandedHoldingCode=` is also rewritten,
  // not just a matching `?expandedStock=`.
  if (currentExpandedStock === targetValue && currentAlias === '') return

  if (targetValue) {
    params.set('expandedStock', targetValue)
    // Drop the canonical alias so the fresh value wins on next read.
    params.delete('expandedHoldingCode')
  } else {
    params.delete('expandedStock')
    params.delete('expandedHoldingCode')
  }

  const search = params.toString()
  const nextUrl = `${window.location.pathname}${search ? `?${search}` : ''}${window.location.hash || ''}`
  const historyMethod = replace ? 'replaceState' : 'pushState'
  window.history[historyMethod](window.history.state, '', nextUrl)
}

// Charter P3 batch 2 R3 fix (Codex R2 P1.2): query params that are semantically
// scoped to a specific tab. When the user navigates AWAY from that tab, these
// params must be stripped so they don't leak into unrelated panel URLs (where
// they'd be either ignored or — worse — silently reactivated when returning).
// B-031 (full-sweep 2026-05-25): fixture flags (accuracyGate /
// morningNote / viewMode) are scoped to the surface they QA, so
// they must also be stripped on cross-route nav — otherwise a
// `?accuracyGate=hard` deep-link would leak from the daily route
// into news/research and possibly mis-style downstream gates.
// R2 fix (Codex R1 P3): spread `FIXTURE_FLAG_KEYS` instead of
// hand-duplicating, so future additions to the canonical fixture
// key list can't drift out of sync with this strip list.
const DAILY_ONLY_QUERY_PARAMS = ['date', 'dailyDemoState', ...FIXTURE_FLAG_KEYS]

// Wave 4c R2 (Codex Wave 4c R1 P1): some fixture flags are scoped
// to a specific destination tab — stripping them on the canonical
// `/portfolio/:id` → `/portfolio/:id/dashboard` rewrite would erase
// the very deep-link the user just opened. Each entry lists the
// keys that MUST survive when navigating TO that tab. Keys not
// listed here for a given tab fall through to the existing strip.
const TAB_PARAM_KEEP_LIST = Object.freeze({
  dashboard: new Set(['todayPriority']),
})

function writeTabPathToWindow(nextTab, activePortfolioId, { replace = false } = {}) {
  if (typeof window === 'undefined') return
  const normalizedTab = String(nextTab || '').trim()
  if (!normalizedTab || !PATH_DRIVEN_TAB_KEYS.has(normalizedTab)) return

  const portfolioId = String(activePortfolioId || '').trim()
  if (!portfolioId) return

  const segments = window.location.pathname.split('/').filter(Boolean)
  const isPortfolioPath = segments[0] === 'portfolio' && segments[1] === portfolioId
  const isRootOrEmpty = segments.length === 0
  if (!isPortfolioPath && !isRootOrEmpty) return

  const nextPath = `/portfolio/${portfolioId}/${normalizedTab}`
  const currentPath = window.location.pathname
  if (currentPath === nextPath) return

  // R3: strip daily-only params when navigating away from daily.
  // Wave 4c R2: preserve destination-scoped keys (e.g. `todayPriority`
  // when target is `dashboard`) so canonicalization-style rewrites
  // don't drop fixture deep-links.
  let search = window.location.search || ''
  if (normalizedTab !== 'daily' && search) {
    try {
      const params = new URLSearchParams(search)
      const keepForTab = TAB_PARAM_KEEP_LIST[normalizedTab] || new Set()
      let dirty = false
      for (const key of DAILY_ONLY_QUERY_PARAMS) {
        if (keepForTab.has(key)) continue
        if (params.has(key)) {
          params.delete(key)
          dirty = true
        }
      }
      if (dirty) {
        const next = params.toString()
        search = next ? `?${next}` : ''
      }
    } catch {
      // URLSearchParams failure is non-fatal — preserve original behavior.
    }
  }
  const hash = window.location.hash || ''
  const nextUrl = `${nextPath}${search}${hash}`
  const historyMethod = replace ? 'replaceState' : 'pushState'
  window.history[historyMethod](window.history.state, '', nextUrl)
}

export function useAppShellUiState({ resetTradeCaptureRef = null } = {}) {
  const initialPortfolioId = readActivePortfolioIdForTabPersistence()
  const initialCaptureState = readCanonicalCaptureStateFromWindow()
  const initialDetailStockCode = readDetailStockCodeFromWindow(initialCaptureState)
  const initialExpandedStock = readExpandedStockFromWindow(initialCaptureState)
  const initialPathDrivenTab = readPathDrivenTabFromWindow()
  const activePortfolioIdRef = useRef(initialPortfolioId)
  const detailStockCodeRef = useRef(initialDetailStockCode)
  const [tab, setRawTab] = useState(() => {
    if (initialDetailStockCode) return 'holdings'
    if (initialPathDrivenTab) return initialPathDrivenTab
    return readPersistedTabForPortfolio(initialPortfolioId)
  })
  const [tabDirection, setTabDirection] = useState('l')
  const [sortBy, setSortBy] = useState('value')
  const [scanQuery, setScanQuery] = useState('')
  const [scanFilter, setScanFilter] = useState(APP_LABELS.allFilter)
  const [filterType, setFilterType] = useState(APP_LABELS.allFilter)
  const [catalystFilter, setCatalystFilter] = useState('全部')
  const [showReversal, setShowReversal] = useState(false)
  const [dailyExpanded, setDailyExpanded] = useState(false)
  const [expandedStock, setRawExpandedStock] = useState(initialExpandedStock)
  const setExpandedStock = useCallback((nextCode) => {
    const normalized = String(nextCode || '').trim() || null
    setRawExpandedStock(normalized)
    // A7 deep-link URL contract sync (Codex Round 8): keeps URL ?expandedStock=
    // in lockstep with the store so cleared focus removes the query (no stale
    // re-hydrate on refresh) and explicit focus updates the URL for share /
    // history.
    writeExpandedStockToWindow(normalized)
  }, [])
  const [detailStockCode, setRawDetailStockCode] = useState(initialDetailStockCode)
  const [expandedNews, setExpandedNews] = useState(new Set())
  const [reviewingEvent, setReviewingEvent] = useState(null)
  const [reviewForm, setReviewForm] = useState(() => createDefaultReviewForm())
  const [researchTarget, setResearchTarget] = useState(null)
  const [researchResults, setResearchResults] = useState(null)

  const setTab = useCallback(
    (nextTab) => {
      if (!nextTab) return
      setTabDirection(resolveTabDirection(tab, nextTab))
      setRawTab(nextTab)
      writePersistedTabForPortfolio(activePortfolioIdRef.current, nextTab)
      writeTabPathToWindow(nextTab, activePortfolioIdRef.current)
    },
    [tab]
  )

  const restoreTabForPortfolio = useCallback(
    (portfolioId) => {
      activePortfolioIdRef.current = portfolioId || readActivePortfolioIdForTabPersistence()
      const nextCaptureState = readCanonicalCaptureStateFromWindow()
      const nextDetailStockCode = readDetailStockCodeFromWindow(nextCaptureState)
      const nextExpandedStock = readExpandedStockFromWindow(nextCaptureState)
      const nextPathDrivenTabState = readPathDrivenTabStateFromWindow()
      const nextPathDrivenTab = nextPathDrivenTabState?.tabKey || null
      // A7 deep-link (Codex Round 7 hardening, 2026-05-10 audit):
      // /portfolio/:id/daily?expandedStock=2330 must land on the daily tab
      // with focus, NOT get hijacked into holdings just because the URL has
      // an expandedStock query. Path-driven tab (other than holdings) wins
      // when present; expandedStock query is treated as focus hint only.
      if (nextPathDrivenTab && nextPathDrivenTab !== 'holdings') {
        setRawTab(nextPathDrivenTab)
        if (nextExpandedStock) setExpandedStock(nextExpandedStock)
        writeTabPathToWindow(nextPathDrivenTab, activePortfolioIdRef.current, { replace: true })
        return
      }
      if (nextDetailStockCode) {
        setRawTab('holdings')
        setExpandedStock(nextExpandedStock || nextDetailStockCode)
        writeTabPathToWindow('holdings', activePortfolioIdRef.current, { replace: true })
        return
      }
      if (nextExpandedStock) {
        setRawTab('holdings')
        setExpandedStock(nextExpandedStock)
        writeTabPathToWindow('holdings', activePortfolioIdRef.current, { replace: true })
        return
      }
      if (nextPathDrivenTab) {
        setRawTab(nextPathDrivenTab)
        writeTabPathToWindow(nextPathDrivenTab, activePortfolioIdRef.current, { replace: true })
        return
      }
      const persistedTab = readPersistedTabForPortfolio(activePortfolioIdRef.current)
      setRawTab(persistedTab)
      writeTabPathToWindow(persistedTab, activePortfolioIdRef.current, { replace: true })
    },
    [setExpandedStock]
  )

  const setDetailStockCode = useCallback(
    (nextCode, { replace = false } = {}) => {
      const normalizedCode = String(nextCode || '').trim() || null
      if (detailStockCodeRef.current === normalizedCode) return
      detailStockCodeRef.current = normalizedCode
      setRawDetailStockCode(normalizedCode)
      if (normalizedCode) {
        setTabDirection(resolveTabDirection(tab, 'holdings'))
        setRawTab('holdings')
        setExpandedStock(normalizedCode)
        writeTabPathToWindow('holdings', activePortfolioIdRef.current, { replace })
      }
      writeDetailStockCodeToWindow(normalizedCode, { replace })
    },
    [setExpandedStock, tab]
  )

  useEffect(() => {
    if (typeof window === 'undefined') return undefined

    const handlePopState = () => {
      const nextCaptureState = readCanonicalCaptureStateFromWindow()
      const nextDetailStockCode = readDetailStockCodeFromWindow(nextCaptureState)
      const nextExpandedStock = readExpandedStockFromWindow(nextCaptureState)
      const nextPathDrivenTabState = readPathDrivenTabStateFromWindow()
      const nextPathDrivenTab = nextPathDrivenTabState?.tabKey || null

      detailStockCodeRef.current = nextDetailStockCode
      setRawDetailStockCode(nextDetailStockCode)
      setExpandedStock(nextExpandedStock)

      // A7 deep-link parity (Codex Round 7 hardening): popstate must respect
      // the daily/news/etc. path even when expandedStock is in the query —
      // mirror the precedence used in restoreTabForPortfolio above.
      if (nextPathDrivenTab && nextPathDrivenTab !== 'holdings') {
        setRawTab(nextPathDrivenTab)
        if (nextPathDrivenTabState?.shouldCanonicalize) {
          writeTabPathToWindow(nextPathDrivenTab, activePortfolioIdRef.current, { replace: true })
        }
        return
      }

      if (nextDetailStockCode) {
        setRawTab('holdings')
        return
      }

      if (nextPathDrivenTab) {
        setRawTab(nextPathDrivenTab)
      }
    }

    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [setExpandedStock])

  const resetTransientUiState = useCallback(
    ({ resetTab = false } = {}) => {
      resetTradeCaptureRef?.current?.()
      setDailyExpanded(false)
      setExpandedStock(null)
      detailStockCodeRef.current = null
      setRawDetailStockCode(null)
      setExpandedNews(new Set())
      setReviewingEvent(null)
      setReviewForm(createDefaultReviewForm())
      setResearchTarget(null)
      setResearchResults(null)
      setScanQuery('')
      setScanFilter(APP_LABELS.allFilter)
      setFilterType(APP_LABELS.allFilter)
      setCatalystFilter('全部')
      writeDetailStockCodeToWindow(null, { replace: true })
      if (resetTab) setRawTab(DEFAULT_CANONICAL_PORTFOLIO_TAB)
    },
    [resetTradeCaptureRef, setExpandedStock]
  )

  return {
    tab,
    tabDirection,
    setTab,
    restoreTabForPortfolio,
    sortBy,
    setSortBy,
    scanQuery,
    setScanQuery,
    scanFilter,
    setScanFilter,
    filterType,
    setFilterType,
    catalystFilter,
    setCatalystFilter,
    showReversal,
    setShowReversal,
    dailyExpanded,
    setDailyExpanded,
    expandedStock,
    setExpandedStock,
    detailStockCode,
    setDetailStockCode,
    expandedNews,
    setExpandedNews,
    reviewingEvent,
    setReviewingEvent,
    reviewForm,
    setReviewForm,
    researchTarget,
    setResearchTarget,
    researchResults,
    setResearchResults,
    captureMode: Boolean(initialCaptureState?.captureMode),
    captureState: initialCaptureState,
    resetTransientUiState,
  }
}
