import { roundReturnPctForDisplay } from '../lib/holdingMath.js'
import { CompletionAggregates, CompletionDataset } from './holdings/HoldingCompletionDetails.jsx'
import { isViewModeEnabled, resolveViewMode } from '../lib/viewModeContract.js'
import { Fragment, createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { useOverlayIsolation } from '../hooks/useOverlayIsolation.js'
import { useHeaderMoreActions } from '../hooks/useHeaderMoreActions.js'
import { captureOverlayTrigger } from '../lib/overlayIsolation.js'
import { useIsMobile } from '../hooks/useIsMobile.js'
import { readCanonicalCaptureModeFromWindow } from '../hooks/useAppShellUiState.js'
import { displayPortfolioName } from '../lib/portfolioDisplay.js'
import { formatLeftOutNote, formatQuoteCoverage } from '../lib/dayValuation.js'
import { formatDifferentQuoteDatesReason } from '../lib/portfolioHeadlineEnvelope.js'
import { formatPortfolioReturnPct, isUnpricedAggregate } from '../lib/holdingDisplayMetrics.js'
import { formatSignedMoney, formatSignedPct } from '../lib/holdingsGlanceMetrics.js'
import { getSoftStateMessage } from '../lib/copyTokens.js'
import { AsOfLabel } from './common/AsOfLabel.jsx'
import { roundDecimal, roundForSignedDisplay } from '../lib/numericUtils.js'
import { formatTaipeiClockHHMM, normalizeTradingDayKey } from '../lib/datetime.js'
import { CHIPS_NAV_LABEL } from '../lib/navigationTabs.js'
import { C, A, alpha } from '../theme.js'
import { ConfirmDialog, TextFieldDialog } from './common/index.js'
import {
  lockBodyScroll,
  OverlayPortal,
  unlockBodyScroll,
  useOverlay,
  useOverlayBlockingStyle,
} from './common/AppOverlay.jsx'

export const COMPACT_LANDSCAPE_MEDIA_QUERY = '(max-height: 500px) and (orientation: landscape)'

const LIVE_STATUS_STYLE = {
  position: 'absolute',
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: 'hidden',
  clip: 'rect(0, 0, 0, 0)',
  whiteSpace: 'nowrap',
  border: 0,
}

function formatSignedRoundedLocale(value) {
  const rounded = roundForSignedDisplay(value, 0) ?? 0
  return `${rounded >= 0 ? '+' : ''}${Math.round(rounded).toLocaleString()}`
}

export default function Header(props) {
  const {
    cloudSync,
    saved,
    refreshPrices,
    refreshing,
    copyWeeklyReport,
    downloadWeeklyReportMarkdown,
    downloadWeeklyReportPdf,
    exportLocalBackup,
    importLocalBackup,
    onOpenOnboarding,
    priceSyncStatusTone,
    priceSyncStatusLabel,
    priceSyncLoading = false,
    lastUpdate,
    activePortfolioId,
    switchPortfolio,
    ready,
    portfolioSwitching,
    portfolioSummaries,
    createPortfolio,
    viewMode,
    complianceViewMode = '',
    exitOverview,
    openOverview,
    showPortfolioManager,
    setShowPortfolioManager,
    renamePortfolio,
    deletePortfolio,
    OWNER_PORTFOLIO_ID,
    overviewTotalValue,
    portfolioNotes,
    setPortfolioNotes,
    PORTFOLIO_VIEW_MODE,
    OVERVIEW_VIEW_MODE,
    urgentCount,
    todayAlertSummary,
    TABS,
    tab,
    setTab,
    workflowCue: providedWorkflowCue,
    portfolioEditor,
    portfolioDeleteDialog,
  } = props
  const backupInputId = 'header-backup-file-input'
  const tabs = Array.isArray(TABS) ? TABS : []
  const safePortfolioSummaries = Array.isArray(portfolioSummaries) ? portfolioSummaries : []
  const editor = portfolioEditor || null
  const deleteDialog = portfolioDeleteDialog || null
  const [isNoticeOpen, setIsNoticeOpen] = useState(false)
  const [noticeScope, setNoticeScope] = useState(null)
  const detailsScope = props.completionDetails?.completion?.viewScope
  const workflowCue =
    providedWorkflowCue ||
    (isNoticeOpen &&
    (detailsScope === null ||
      noticeScope === (detailsScope || props.completionDetails?.completion?.scope))
      ? props.completionDetails
      : null)
  useEffect(() => {
    setIsNoticeOpen(false)
  }, [activePortfolioId])
  const [isMobileActionsOpen, setIsMobileActionsOpen] = useState(false)
  const [isMobileTabsOpen, setIsMobileTabsOpen] = useState(false)
  const [hoveredTab, setHoveredTab] = useState('')
  const isMobile = useIsMobile()
  const isCompactLandscape = useIsMobile(COMPACT_LANDSCAPE_MEDIA_QUERY)
  const mobileHeaderRef = useRef(null)
  const [mobileHeaderHeight, setMobileHeaderHeight] = useState(68)
  useLayoutEffect(() => {
    if (!isMobile || !mobileHeaderRef.current) return undefined
    const node = mobileHeaderRef.current
    const measure = () => {
      const height = node.getBoundingClientRect().height
      if (height > 0) setMobileHeaderHeight(height)
    }
    measure()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
    observer?.observe(node)
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [isMobile])

  const isCanonicalCaptureMode = readCanonicalCaptureModeFromWindow()
  const { isBlocking: isOverlayBlocking } = useOverlay()
  const overlayBlockingStyle = useOverlayBlockingStyle()
  const ownMobileActionsTriggerRef = useRef(/** @type {HTMLElement | null} */ (null))
  const mobileActionsTriggerRef = props.mobileSearchTriggerRef || ownMobileActionsTriggerRef
  const more = useHeaderMoreActions({
    isMobile,
    mobileActionsTriggerRef,
    setIsMobileActionsOpen,
    setIsMobileTabsOpen,
  })
  const mobileTabsTriggerRef = useRef(/** @type {HTMLElement | null} */ (null))
  const isMobileDrawerOpen =
    isMobile && !isCanonicalCaptureMode && (isMobileActionsOpen || isMobileTabsOpen)
  const mobileBottomNavStripInset = 'calc(70px + env(safe-area-inset-bottom))'

  useEffect(() => {
    if (!isMobileDrawerOpen) return undefined

    lockBodyScroll()
    return () => {
      unlockBodyScroll()
    }
  }, [isMobileDrawerOpen])

  useOverlayIsolation({
    active: isMobileDrawerOpen && isMobileActionsOpen,
    container: () => document.querySelector('[data-testid="header-mobile-actions-drawer"]'),
    trigger: () => mobileActionsTriggerRef.current,
    initialFocus: () => document.querySelector('[data-testid="header-mobile-search"]'),
    restoreFocus: () => mobileActionsTriggerRef.current,
    onEscape: () => setIsMobileActionsOpen(false),
  })
  useOverlayIsolation({
    active: isMobileDrawerOpen && isMobileTabsOpen,
    container: () => document.querySelector('[data-testid="mobile-tabs-drawer"]'),
    trigger: () => mobileTabsTriggerRef.current,
    initialFocus: () =>
      document.querySelector('[data-testid="mobile-tabs-drawer"] [aria-current="page"]') ||
      document.querySelector('[data-testid="mobile-tabs-drawer"] [data-testid^="tab-"]'),
    restoreFocus: () => mobileTabsTriggerRef.current,
    onEscape: () => setIsMobileTabsOpen(false),
  })

  const activePortfolioSummary =
    safePortfolioSummaries.find((portfolio) => portfolio.id === activePortfolioId) || null
  const activePortfolioLabel = displayPortfolioName(
    activePortfolioSummary || { id: activePortfolioId }
  )
  const contextLeftOutNote =
    viewMode === OVERVIEW_VIEW_MODE
      ? formatLeftOutNote(
          safePortfolioSummaries.reduce((sum, item) => sum + (item.missingPriceCount || 0), 0),
          safePortfolioSummaries.reduce((sum, item) => sum + (item.invalidQtyCount || 0), 0)
        )
      : formatLeftOutNote(
          activePortfolioSummary?.missingPriceCount,
          activePortfolioSummary?.invalidQtyCount
        )
  const navigateToTab = (nextTab) => {
    if (!nextTab) return
    if (nextTab === 'overview' && typeof openOverview === 'function') {
      openOverview()
    } else if (typeof setTab === 'function') {
      setTab(nextTab)
    } else {
      return
    }
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
  }
  const handleTabSelect = (nextTab) => {
    navigateToTab(nextTab)
    setIsMobileTabsOpen(false)
  }
  // 2026-06-10: /research replaced by /chips (籌碼) per Claude Design
  // chat5 — research page's "進化提案 + 準確度展示" was net-negative for
  // the user. Chips is the new resource for the money-flow narrative arc.
  //
  // Key stays `'research'` here because `navigationTabs.js` kept the tab
  // key as `research` for backward compat (only the label flipped to
  // the canonical chips navigation label). Using `'chips'` here would silently drop the tab from the
  // mobile nav — caught by user on iPhone after PR #431/#432/#433.
  const mobilePrimaryTabKeys = ['dashboard', 'holdings', 'daily', 'research', 'news']
  // NAV-HEADER LOCK 契約 3: the bottom row is a hardcoded 6-column grid
  // (5 tabs + ⋯), so new tabs go to the overflow drawer, never the primary row.
  //
  // DERIVED, not a third hand-written list. When this was typed out, deleting
  // `events` from it made the tab unreachable on mobile and all 46 tests still
  // passed — the list was a place to forget, and forgetting it was invisible
  // (Codex UI review).
  const mobileOverflowTabKeys = tabs
    .map((item) => item?.k)
    .filter((key) => key && key !== 'overview' && !mobilePrimaryTabKeys.includes(key))
  const normalizeMobileLabel = (tabItem) => {
    const labels = {
      dashboard: '首頁',
      holdings: '持倉',
      watchlist: '觀察',
      events: '事件',
      daily: '收盤',
      chips: CHIPS_NAV_LABEL,
      research: CHIPS_NAV_LABEL, // legacy key, just in case any prop still says research
      trade: '上傳',
      log: '日誌',
    }
    // COMPOSE, never replace. This map exists to shorten「事件追蹤」to「事件」on
    // narrow screens; returning the short string alone also dropped the badge
    // the builder had just computed, so the count never reached the DOM.
    return labels[tabItem?.k] ? `${labels[tabItem.k]}${tabItem?.badge || ''}` : tabItem?.label || ''
  }
  const normalizeDesktopLabel = (tabItem) => {
    const labels = {
      dashboard: '首頁',
      overview: '後台',
      holdings: '持倉',
      watchlist: '觀察',
      events: '事件',
      daily: '收盤',
      chips: CHIPS_NAV_LABEL,
      research: CHIPS_NAV_LABEL,
      trade: '上傳',
      log: '日誌',
    }
    return labels[tabItem?.k] ? `${labels[tabItem.k]}${tabItem?.badge || ''}` : tabItem?.label || ''
  }
  const mobileRouteLabels = {
    dashboard: '持倉看板',
    holdings: '持倉看板',
    watchlist: '觀察股',
    events: '事件追蹤',
    news: '情報',
    daily: '收盤分析',
    research: CHIPS_NAV_LABEL,
    trade: '上傳成交',
    log: '交易日誌',
    overview: '持倉看板',
  }
  const activeRouteLabel =
    viewMode === OVERVIEW_VIEW_MODE
      ? mobileRouteLabels.overview
      : mobileRouteLabels[tab] || tabs.find((tabItem) => tabItem?.k === tab)?.label || ''
  const mobileRouteSubtitle =
    activeRouteLabel && activeRouteLabel !== '持倉看板' ? activeRouteLabel : ''

  const ghostBtn = {
    borderRadius: 8,
    padding: '8px 12px',
    fontSize: 12,
    fontWeight: 500,
    minHeight: 44,
    minWidth: 44,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    boxSizing: 'border-box',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    transition:
      'background-color 0.18s ease, border-color 0.18s ease, color 0.18s ease, transform 0.18s ease, box-shadow 0.18s ease',
  }
  const card = {
    background: alpha(C.raised, 'f8'),
    border: `1px solid ${C.border}`,
    borderRadius: 12,
    padding: '12px 12px',
    boxShadow: `${C.insetLine}, ${C.shadow}`,
  }
  const lbl = {
    fontSize: 12,
    color: C.textMute,
    letterSpacing: '0.18em',
    fontWeight: 500,
    marginBottom: 4,
  }
  const shellSurface = {
    background: alpha(C.raised, 'f4'),
    boxShadow: C.shellShadow,
  }
  const hasHeaderNotice = viewMode !== OVERVIEW_VIEW_MODE && workflowCue?.kind === 'data-refresh'
  const resolvedPortfolioViewMode = resolveViewMode({
    portfolio: activePortfolioSummary || (activePortfolioId ? { id: activePortfolioId } : null),
  })
  const effectiveComplianceViewMode =
    viewMode === 'insider-compressed' ||
    viewMode === 'insider' ||
    resolvedPortfolioViewMode === 'insider-compressed' ||
    workflowCue?.viewMode === 'insider-compressed' ||
    props.completionDetails?.viewMode === 'insider-compressed'
      ? 'insider-compressed'
      : workflowCue?.viewMode || props.completionDetails?.viewMode || resolvedPortfolioViewMode
  const completionShowRows = isViewModeEnabled('showHoldingsRows', effectiveComplianceViewMode)
  const noticeItems = Array.isArray(workflowCue?.items) ? workflowCue.items : []
  const cloudIndicator = h(
    'span',
    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
    { style: { color: C.textSec, fontSize: isCompactLandscape ? 10 : 11 } },
    // Overview is a read-only aggregate view; the overview notice already states it "不會同步雲端"
    // (no user writes sync). The owner's cloud HYDRATION still runs underneath (system-level), which
    // sets cloudSync=true — so a literal '雲端' indicator here contradicts that notice now that a
    // persisted overview survives boot (PR #623). Show '唯讀' in overview to match the notice.
    viewMode === OVERVIEW_VIEW_MODE ? '唯讀' : cloudSync ? '雲端' : '本機'
  )
  const headline = props.portfolioHeadlineEnvelope
  const headlineScopeMatches =
    headline &&
    (viewMode === OVERVIEW_VIEW_MODE
      ? headline.scope === 'overview'
      : headline.scope === 'portfolio' && headline.portfolioId === activePortfolioId)
  const headlineReady =
    headlineScopeMatches &&
    headline.state === 'available' &&
    (headline.priceComplete || headline.quoteCoverage?.quotedCount > 0) &&
    normalizeTradingDayKey(headline.asOf) === headline.asOf &&
    Boolean(headline.asOf)
  const money =
    headlineReady && headline.moneyCoverage?.complete && Number.isFinite(headline.money)
      ? headline.money
      : null
  const percent =
    headlineReady && headline.percentCoverage?.complete && Number.isFinite(headline.percent)
      ? roundReturnPctForDisplay(headline.percent, 2)
      : null
  const leftOutCount = headline?.quoteCoverage
    ? headline.quoteCoverage.quotableCount - headline.quoteCoverage.quotedCount
    : 0
  const headlineStatus =
    !ready || portfolioSwitching || (headlineScopeMatches && headline.state === 'loading')
      ? getSoftStateMessage({ surface: 'overview', state: 'loading' }).label
      : !headlineScopeMatches
        ? '目前無法核對組合損益'
        : headline.state === 'empty'
          ? '目前沒有持倉'
          : headline.state === 'failed'
            ? '無法讀取組合損益'
            : headline.state === 'different-dates' ||
                headline.moneyCoverage?.reason === 'different-dates'
              ? formatDifferentQuoteDatesReason(headline.quoteDates)
              : headline.scope === 'overview' && !headline.priceComplete && !headline.quoteCoverage
                ? '有組合資料不完整，無法合計'
                : headline.state === 'incomplete'
                  ? '持股收盤價尚未完整確認，暫不合計'
                  : headline.moneyCoverage?.reason === 'invalid-quantity'
                    ? headline.invalidQtyCount > 0
                      ? `有 ${headline.invalidQtyCount} 檔股數讀不到，暫不合計`
                      : '有持股股數讀不到，暫不合計'
                    : '目前無法核對組合損益'
  const headlineColor = (value, decimals) =>
    value === null ? C.textSec : roundForSignedDisplay(value, decimals) < 0 ? C.down : C.up
  // D8: both breakpoints consume the same scope-bound, certified close valuation.
  const renderHeadlineMetric = ({ moneyOnly = false } = {}) => {
    const hasNumber =
      ready && !portfolioSwitching && (money !== null || (!moneyOnly && percent !== null))
    return h(
      'div',
      { className: 'header-headline', 'data-testid': 'header-portfolio-pnl' },
      h(
        'span',
        { className: 'header-headline-product', 'data-testid': 'header-product-name' },
        '持倉看板'
      ),
      headlineScopeMatches && headline.scope === 'overview'
        ? h('span', { className: 'header-headline-meta' }, '多組合合計')
        : null,
      hasNumber
        ? h(
            'div',
            { className: 'header-headline-values' },
            h(
              'span',
              {
                className: 'header-headline-meta',
                'data-testid': 'header-portfolio-pnl-label',
              },
              '帳面累積損益'
            ),
            h(
              'span',
              {
                'data-testid': 'header-portfolio-pnl-money',
                className: 'header-headline-number',
                style: { color: headlineColor(money, 2) },
              },
              formatSignedMoney(money)
            ),
            !moneyOnly
              ? h(
                  'span',
                  {
                    'data-testid': 'header-portfolio-pnl-percent',
                    className: 'header-headline-number',
                    style: { color: headlineColor(percent, 2) },
                  },
                  formatSignedPct(percent)
                )
              : null
          )
        : h(
            'span',
            { className: 'header-headline-state', 'data-testid': 'header-portfolio-pnl-state' },
            ready && !portfolioSwitching && moneyOnly && headlineReady && percent !== null
              ? '損益金額無法計算'
              : headlineStatus
          ),
      hasNumber
        ? h(
            'span',
            { className: 'header-headline-meta', 'data-testid': 'header-portfolio-pnl-asof' },
            h(AsOfLabel, {
              resolvedTradingDay: headline.asOf,
              isFallback: headline.fallback === true,
              fallbackLag: headline.fallbackLag,
            }),
            headline.isIntraday ? ' 盤中' : ' 收盤'
          )
        : null,
      hasNumber && leftOutCount > 0
        ? h(
            'span',
            { className: 'header-headline-meta', 'data-testid': 'header-portfolio-pnl-coverage' },
            `${formatQuoteCoverage(
              headline.quoteCoverage.quotedCount,
              headline.quoteCoverage.quotableCount
            )}，${leftOutCount} 檔沒算在裡面`
          )
        : null,
      hasNumber && !moneyOnly && money === null
        ? h('span', { className: 'header-headline-meta' }, '損益金額無法計算')
        : null,
      hasNumber && !moneyOnly && percent === null
        ? h('span', { className: 'header-headline-meta' }, '報酬率無法計算')
        : null,
      hasNumber && !moneyOnly && headline.percentCoverage?.zeroCostCount > 0
        ? h(
            'span',
            { className: 'header-headline-meta' },
            `報酬率不含 ${headline.percentCoverage.zeroCostCount} 檔零成本持股`
          )
        : null,
      hasNumber && !moneyOnly && headline.percentCoverage?.missingCostCount > 0
        ? h(
            'span',
            { className: 'header-headline-meta' },
            `報酬率不含 ${headline.percentCoverage.missingCostCount} 檔成本未確認持股`
          )
        : null,
      hasNumber && headline.updateFailure
        ? h(
            'span',
            { className: 'header-headline-meta' },
            headline.quoteCoverage
              ? '本次價格更新失敗，沿用上次的報價'
              : '本次價格更新未完成，沿用已確認收盤價'
          )
        : null,
      hasNumber && headline.holdingsFailure
        ? h('span', { className: 'header-headline-meta' }, '本次持倉讀取失敗，沿用已確認持倉')
        : null
    )
  }
  const titleText = renderHeadlineMetric()
  const renderBrandSlot = (size = 28) =>
    h(
      'div',
      {
        'aria-label': 'JCV',
        title: 'JCV',
        style: {
          width: size,
          height: size,
          minWidth: size,
          minHeight: size,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: Math.max(6, Math.round(size * 0.25)),
          background: C.ink,
          border: `1px solid ${alpha(C.ink, '24')}`,
          color: C.boneSoft || '#fafafa',
          display: 'grid',
          placeItems: 'center',
          flexShrink: 0,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: Math.max(9, Math.round(size * 0.34)),
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontWeight: 900,
          fontFamily: 'var(--font-headline)',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          letterSpacing: 0,
        },
      },
      'JCV'
    )
  const mobileTitleText = h(
    'div',
    { className: 'header-headline-mobile' },
    mobileRouteSubtitle
      ? h(
          'span',
          { className: 'header-headline-route', 'data-testid': 'header-mobile-route-label' },
          `· ${mobileRouteSubtitle}`
        )
      : null,
    renderHeadlineMetric({ moneyOnly: true })
  )
  // R156 #7 · insider portfolio (例 9990 示範乙) · header 加 persistent
  // 內部視角 badge · 跨 tab contract · 不只 Daily 才看到保守模式 (B-008
  // 全 站 soften: legacy 機關公文式 tokens migrated 2026-05-25).
  const isInsiderView =
    viewMode === 'insider-compressed' || complianceViewMode === 'insider-compressed'
  const insiderBadge =
    isInsiderView &&
    h(
      'span',
      {
        'data-testid': 'header-insider-badge',
        // B-008 (full-sweep 2026-05-25): soften 機關公文式 register to
        // the investor-voice register documented in
        // `memory/project_soft_language_style`. Both the visible
        // badge text and the tooltip migrate; pre-migration tokens
        // are intentionally not echoed in comments so the grep gate
        // can audit UI source cleanly.
        title: '內部視角保守模式 · 不出 AI 買賣建議 · 只列風險 / 狀態',
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 11,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontWeight: 600,
          color: C.text,
          padding: '3px 8px',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: 8,
          background: alpha(C.ink, '10'),
          border: `1px solid ${alpha(C.ink, '24')}`,
          whiteSpace: 'nowrap',
        },
      },
      '👑 內部視角'
    )

  // B-022 (full-sweep 2026-05-25): insider mode has user-visible
  // consequences (Daily 保守 / 詳情 留白 / 新聞 只看公開) that the
  // header should preview as compact chips, so users see the mode's
  // effect before navigating each surface. Gated on `isInsiderView`
  // so it only appears in the insider context.
  const insiderPreviewChips =
    isInsiderView &&
    h(
      'div',
      {
        'data-testid': 'header-insider-preview-chips',
        role: 'list',
        'aria-label': '保守模式對各頁面的影響預覽',
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          flexWrap: 'wrap',
        },
      },
      ['日報會保守', '詳情會留白', '新聞只看公開'].map((label, idx) =>
        h(
          'span',
          {
            key: label,
            role: 'listitem',
            'data-testid': `header-insider-preview-chip-${idx}`,
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 11,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontWeight: 500,
              color: C.textSec,
              padding: '3px 8px',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 8,
              background: alpha(C.ink, '06'),
              border: `1px solid ${alpha(C.ink, '14')}`,
              whiteSpace: 'nowrap',
            },
          },
          label
        )
      )
    )
  const savedLabel =
    saved &&
    h(
      'span',
      {
        'aria-hidden': 'true',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        style: { color: C.textSec, fontSize: 11, fontWeight: 500 },
      },
      saved
    )
  const refreshPricesButton = h(
    'button',
    {
      className: 'ui-btn',
      onClick: refreshPrices,
      disabled: refreshing,
      style: {
        background: refreshing ? C.subtle : alpha(C.ink, '10'),
        color: refreshing ? C.textMute : C.textSec,
        border: `1px solid ${refreshing ? C.border : alpha(C.ink, A.strongLine)}`,
        ...ghostBtn,
        cursor: refreshing ? 'not-allowed' : 'pointer',
      },
    },
    refreshing ? '同步中...' : '同步收盤價'
  )
  const weeklyReportButtonStyle = {
    minWidth: 44,
    minHeight: 44,
    color: C.textSec,
    ...ghostBtn,
  }
  const weeklyReportControls = h(
    'div',
    {
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        flexWrap: 'wrap',
      },
    },
    h(
      'button',
      {
        type: 'button',
        className: 'ui-btn',
        'data-testid': 'weekly-export-copy',
        onClick: copyWeeklyReport,
        style: {
          background: alpha(C.ink, '08'),
          border: `1px solid ${alpha(C.ink, A.strongLine)}`,
          ...weeklyReportButtonStyle,
        },
      },
      '複製'
    ),
    typeof downloadWeeklyReportMarkdown === 'function'
      ? h(
          'button',
          {
            type: 'button',
            className: 'ui-btn',
            'data-testid': 'weekly-export-md',
            onClick: downloadWeeklyReportMarkdown,
            style: {
              background: alpha(C.up, '10'),
              border: `1px solid ${alpha(C.up, A.strongLine)}`,
              ...weeklyReportButtonStyle,
            },
          },
          '下載 Markdown'
        )
      : null,
    typeof downloadWeeklyReportPdf === 'function'
      ? h(
          'button',
          {
            type: 'button',
            className: 'ui-btn',
            'data-testid': 'weekly-export-pdf',
            onClick: downloadWeeklyReportPdf,
            style: {
              background: alpha(C.fillTeal, '10'),
              border: `1px solid ${alpha(C.fillTeal, A.strongLine)}`,
              ...weeklyReportButtonStyle,
            },
          },
          '下載 PDF'
        )
      : null
  )
  const onboardingHelpButton =
    typeof onOpenOnboarding === 'function'
      ? h(
          'button',
          {
            type: 'button',
            className: 'ui-btn',
            'data-testid': 'onboarding-help',
            onClick: (event) => {
              captureOverlayTrigger(event.currentTarget)
              onOpenOnboarding(event)
            },
            style: {
              background: alpha(C.ink, '08'),
              color: C.textSec,
              border: `1px solid ${alpha(C.ink, A.strongLine)}`,
              ...ghostBtn,
            },
            'aria-label': '重看導覽',
          },
          '重看導覽'
        )
      : null
  const exportBackupButton = h(
    'button',
    {
      className: 'ui-btn',
      type: 'button',
      'data-testid': 'backup-export',
      onClick: exportLocalBackup,
      style: {
        background: alpha(C.iron, '12'),
        color: C.textSec,
        border: `1px solid ${alpha(C.iron, A.strongLine)}`,
        ...ghostBtn,
        minWidth: 44,
        minHeight: 44,
      },
    },
    '備份'
  )
  const importBackupLabel = h(
    'button',
    {
      type: 'button',
      'data-testid': 'backup-import',
      'aria-controls': backupInputId,
      onClick: more.openPicker,
      className: 'ui-btn',
      style: {
        background: C.subtle,
        color: C.textSec,
        border: `1px solid ${C.border}`,
        cursor: 'pointer',
        display: 'inline-flex',
        alignItems: 'center',
        ...ghostBtn,
        minWidth: 44,
        minHeight: 44,
      },
    },
    '匯入'
  )
  const backupImportInput = h('input', {
    id: backupInputId,
    ref: more.inputRef,
    type: 'file',
    accept: 'application/json,.json',
    onChange: (event) => more.importFile(event, importLocalBackup),
    style: { display: 'none' },
  })
  const backupControls = h(
    'div',
    { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
    exportBackupButton,
    importBackupLabel
  )
  // B-026 (Wave 5, full-sweep 2026-05-25): bump `priceSyncMeta` to
  // 12px so the live price-sync status (the most actionable signal
  // in the sync block) stands apart from the lower-tier
  // `lastUpdateMeta` line. Pre-fix every meta line was flat 11px;
  // a scanning user couldn't tell which value mattered now.
  //
  // SCOPE (R2 honesty per Codex Wave 5 P2): both meta lines are
  // only mounted INSIDE the mobile-actions drawer (lines 1531-1532
  // below) — the drawer is collapsed by default and the user must
  // tap the overflow toggle to see them. The Header currently has
  // no other date/time displays (grepped `toLocaleDateString` /
  // `toLocaleTimeString` / `更新` exhaustively in 2026-05-26), so
  // the drawer IS the canonical surface for this hierarchy fix.
  // If a future iteration adds a desktop-visible price-sync chip,
  // it should use the same 12px / textSec-tone treatment to keep
  // the hierarchy consistent.
  const priceSyncMeta = h(
    'span',
    {
      'data-testid': 'header-price-sync-meta',
      'aria-hidden': 'true',
      // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=B-026 reason=primary sync signal sits one notch above the meta tier
      style: { fontSize: 12, color: priceSyncStatusTone, fontWeight: 600 },
    },
    priceSyncStatusLabel
  )
  const lastUpdateMeta =
    lastUpdate &&
    !refreshing &&
    h(
      'span',
      {
        'data-testid': 'header-last-update-meta',
        // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=B-026 reason=generic last-update timestamp stays in the meta tier (11px)
        style: { fontSize: 11, color: C.textMute },
      },
      `更新 ${formatTaipeiClockHHMM(lastUpdate)}`
    )
  const priceSyncAnnouncement = priceSyncLoading ? '同步中…' : priceSyncStatusLabel
  const headerStatusChannels = [
    h(
      'span',
      {
        key: 'header-saved-status',
        role: 'status',
        'aria-live': 'polite',
        'aria-atomic': 'true',
        'data-testid': 'header-saved-status',
        style: LIVE_STATUS_STYLE,
      },
      String(saved || '')
    ),
    h(
      'span',
      {
        key: 'header-price-sync-status',
        role: 'status',
        'aria-live': 'polite',
        'aria-atomic': 'true',
        'data-testid': 'header-price-sync-status',
        style: LIVE_STATUS_STYLE,
      },
      priceSyncAnnouncement
    ),
  ]
  const headerNoticeControl =
    hasHeaderNotice &&
    h(
      'div',
      { style: { position: 'relative' } },
      h(
        'button',
        {
          type: 'button',
          className: 'ui-btn',
          'data-testid': 'header-notice-toggle',
          'aria-label': workflowCue.label || '查看資料補齊提醒',
          onClick: () => {
            setNoticeScope(
              workflowCue.completion?.viewScope || workflowCue.completion?.scope || null
            )
            setIsNoticeOpen((open) => !open)
          },
          style: {
            ...ghostBtn,
            padding: '8px 12px',
            border: `1px solid ${alpha(C.amber, '26')}`,
            background: alpha(C.amber, '10'),
            color: C.textSec,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
          },
          title: workflowCue.reason || workflowCue.label || '',
        },
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        h('span', { style: { fontSize: 12, fontWeight: 700 } }, '提醒'),
        h(
          'span',
          {
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 12,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontWeight: 700,
              minWidth: 18,
              textAlign: 'center',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 8,
              padding: '4px 8px',
              background: alpha(C.amber, '18'),
              border: `1px solid ${alpha(C.amber, '24')}`,
              color: C.text,
            },
          },
          `${workflowCue.count || noticeItems.length || 0}`
        )
      ),
      isNoticeOpen &&
        h(
          'div',
          {
            'data-testid': 'header-notice-drawer',
            style: {
              overflowWrap: 'anywhere',
              position: 'absolute',
              top: 'calc(100% + 8px)',
              right: 0,
              width: 'min(340px, calc(100vw - 28px))',
              ...card,
              padding: '12px 12px 8px',
              zIndex: 12,
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                marginBottom: 8,
              },
            },
            h(
              'div',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              { style: { fontSize: 11, fontWeight: 700, color: C.textSec } },
              '資料補齊提醒'
            ),
            h(
              'span',
              {
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 11,
                  color: C.textMute,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  borderRadius: 8,
                  padding: '4px 8px',
                  background: C.subtle,
                  border: `1px solid ${C.border}`,
                },
              },
              workflowCue.label || ''
            )
          ),
          workflowCue.reason &&
            h(
              'div',
              {
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 12,
                  color: C.textSec,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  lineHeight: 1.7,
                  marginBottom: 8,
                },
              },
              workflowCue.reason
            ),
          workflowCue.completion &&
            !completionShowRows &&
            h(CompletionAggregates, { data: workflowCue.completion }),
          completionShowRows &&
            noticeItems.length > 0 &&
            h(
              'div',
              { style: { display: 'grid', gap: 4, marginBottom: 8 } },
              noticeItems.map((item) =>
                h(
                  'div',
                  {
                    key: `${item.code}-${item.name}`,
                    style: {
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      borderRadius: C.radii.md,
                      border: `1px solid ${C.borderSub}`,
                      background: C.subtle,
                      padding: '8px 8px',
                    },
                  },
                  h(
                    'div',
                    {
                      style: {
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        fontSize: 11,
                        color: C.text,
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        fontWeight: 600,
                        marginBottom: 4,
                      },
                    },
                    `${item.name} (${item.code})`
                  ),
                  h(
                    'div',
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    { style: { fontSize: 12, color: C.textSec, lineHeight: 1.6 } },
                    item.target && item.fundamentals
                      ? h(
                          'div',
                          null,
                          h(CompletionDataset, { dataset: 'target', value: item.target }),
                          h(CompletionDataset, {
                            dataset: 'fundamentals',
                            value: item.fundamentals,
                          })
                        )
                      : item.targetLabel || item.classificationNote || '尚未取得目標價'
                  )
                )
              )
            ),
          completionShowRows &&
            workflowCue.count > noticeItems.length &&
            h('p', null, `另有 ${workflowCue.count - noticeItems.length} 檔，查看補齊細節可見全部`),
          h(
            'div',
            {
              style: {
                display: 'flex',
                justifyContent: 'flex-end',
                gap: 8,
                flexWrap: 'wrap',
              },
            },
            typeof workflowCue.onRefresh === 'function' &&
              h(
                'button',
                {
                  type: 'button',
                  className: 'ui-btn',
                  onClick: () => {
                    workflowCue.onRefresh()
                    setIsNoticeOpen(false)
                  },
                  style: {
                    ...ghostBtn,
                    background: C.subtle,
                    color: C.textSec,
                    border: `1px solid ${C.border}`,
                  },
                },
                '重新整理目標價'
              ),
            workflowCue.targetTab &&
              h(
                'button',
                // eslint-disable-next-line react-hooks/refs -- ticket=881 reason=createElement forwards onClick; refs are read only on user activation
                {
                  'data-testid': 'header-completion-details-action',
                  type: 'button',
                  className: 'ui-btn',
                  onClick: () => {
                    flushSync(() => {
                      setIsNoticeOpen(false)
                      setIsMobileActionsOpen(false)
                    })
                    if (isMobile) mobileActionsTriggerRef.current?.focus()
                    if (typeof workflowCue.onOpen === 'function') workflowCue.onOpen()
                    else navigateToTab(workflowCue.targetTab)
                  },
                  style: {
                    ...ghostBtn,
                    background: alpha(C.ink, '10'),
                    color: C.textSec,
                    border: `1px solid ${alpha(C.ink, A.strongLine)}`,
                  },
                },
                workflowCue.actionLabel || '查看詳情'
              )
          )
        )
    )
  const mobileTitleRow = h(
    'div',
    {
      'data-testid': 'header-mobile-title-row',
      style: {
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 10,
        paddingBlock: 8,
        minHeight: isCanonicalCaptureMode ? 48 : isCompactLandscape ? 48 : 55,
      },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          flex: 1,
          minWidth: 0,
          flexWrap: 'nowrap',
        },
      },
      renderBrandSlot(isCanonicalCaptureMode ? 24 : isCompactLandscape ? 26 : 28),
      mobileTitleText,
      isCanonicalCaptureMode ? null : insiderBadge || null,
      !isCanonicalCaptureMode &&
        h(
          'span',
          {
            'data-testid': 'header-mobile-active-portfolio',
            title: activePortfolioLabel,
            style: {
              minWidth: 0,
              maxWidth: '36vw',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 8,
              border: `1px solid ${C.border}`,
              background: C.subtle,
              padding: '5px 8px',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 11,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontWeight: 600,
              color: C.textSec,
            },
          },
          viewMode === OVERVIEW_VIEW_MODE ? '後台總覽' : activePortfolioLabel
        )
    ),
    !isCanonicalCaptureMode &&
      h(
        'button',
        // eslint-disable-next-line react-hooks/refs -- createElement passes the ref object as the `ref` prop; the lint rule only recognizes the JSX ref= attribute, not h(...) prop literals (same as ThesisQuickFormModal / Dialogs)
        {
          type: 'button',
          className: 'ui-btn',
          ref: mobileActionsTriggerRef,
          'data-testid': 'header-mobile-overflow-toggle',
          'aria-label': '開啟更多操作',
          'aria-expanded': isMobileActionsOpen,
          'aria-controls': 'header-mobile-actions-drawer',
          onClick: () => {
            setIsMobileTabsOpen(false)
            setIsMobileActionsOpen((open) => !open)
          },
          style: {
            ...ghostBtn,
            minWidth: 44,
            minHeight: 44,
            padding: '8px 10px',
            background: isMobileActionsOpen ? alpha(C.ink, '10') : C.subtle,
            color: C.textSec,
            border: `1px solid ${isMobileActionsOpen ? alpha(C.ink, A.strongLine) : C.border}`,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 18,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1,
          },
        },
        '⋯'
      )
  )
  // D5: watchlist / events now own tabs, so the nav no longer borrows 情報's
  // highlight for them. Every panel key that reaches here has its own button.
  const navActiveTab = tab
  const renderTabButton = (
    tabItem,
    { compact = false, fill = false, mobileBottom = false } = {}
  ) => {
    const isActiveTab = navActiveTab === tabItem.k
    return h(
      'button',
      {
        className: mobileBottom ? 'ui-btn mtab' : 'v2-tab-button',
        key: tabItem.k,
        'data-testid': `tab-${tabItem.k}`,
        'aria-current': isActiveTab ? 'page' : undefined,
        tabIndex: mobileBottom && isOverlayBlocking ? -1 : undefined,
        onClick: () => handleTabSelect(tabItem.k),
        onMouseEnter: () => setHoveredTab(tabItem.k),
        onMouseLeave: () => setHoveredTab((current) => (current === tabItem.k ? '' : current)),
        onFocus: () => setHoveredTab(tabItem.k),
        onBlur: () => setHoveredTab((current) => (current === tabItem.k ? '' : current)),
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          background: mobileBottom
            ? isMobileTabsOpen && isActiveTab
              ? alpha(C.ink, '10')
              : 'transparent'
            : isActiveTab
              ? C.ink
              : hoveredTab === tabItem.k
                ? alpha(C.ink, '08')
                : 'transparent',
          color: mobileBottom
            ? isActiveTab
              ? C.text
              : C.textSec
            : isActiveTab
              ? C.boneSoft || '#fafafa'
              : C.textSec,
          borderTop: mobileBottom ? 'none' : `1px solid ${isActiveTab ? C.ink : 'transparent'}`,
          borderLeft: mobileBottom ? 'none' : `1px solid ${isActiveTab ? C.ink : 'transparent'}`,
          borderRight: mobileBottom ? 'none' : `1px solid ${isActiveTab ? C.ink : 'transparent'}`,
          borderBottom: mobileBottom
            ? isActiveTab
              ? `2px solid ${C.cta}`
              : '2px solid transparent'
            : `1px solid ${isActiveTab ? C.ink : 'transparent'}`,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: mobileBottom ? 0 : 999,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          boxShadow: 'none',
          minHeight: mobileBottom ? 50 : compact && isCompactLandscape ? 32 : 36,
          minWidth: mobileBottom ? 0 : compact ? (isCompactLandscape ? 38 : 44) : undefined,
          padding: mobileBottom
            ? '6px 4px'
            : compact
              ? isCompactLandscape
                ? '4px 10px'
                : '8px 10px'
              : '8px 14px',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: compact ? 10 : 13,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontWeight: isActiveTab ? 700 : 500,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          lineHeight: compact && isCompactLandscape ? 1 : undefined,
          cursor: 'pointer',
          whiteSpace: 'nowrap',
          flex: fill ? '1 1 auto' : '0 0 auto',
          justifyContent: 'center',
          transition: 'background-color 200ms ease, color 200ms ease, border-color 200ms ease',
        },
      },
      mobileBottom
        ? h(
            'span',
            {
              style: {
                display: 'grid',
                gap: 2,
                justifyItems: 'center',
                alignItems: 'center',
              },
            },
            h('span', {
              'aria-hidden': 'true',
              style: {
                width: 6,
                height: 6,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 999,
                boxSizing: 'border-box',
                background: isActiveTab ? C.cta : 'transparent',
                border: 'none',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                boxShadow: isActiveTab ? `0 0 0 4px ${alpha(C.cta, '12')}` : 'none',
              },
            }),
            h('span', null, normalizeMobileLabel(tabItem))
          )
        : normalizeDesktopLabel(tabItem)
    )
  }
  const visibleMobileTabs = isMobile
    ? mobilePrimaryTabKeys.map((key) => tabs.find((item) => item.k === key)).filter(Boolean)
    : tabs
  const hiddenMobileTabs = isMobile
    ? mobileOverflowTabKeys.map((key) => tabs.find((item) => item.k === key)).filter(Boolean)
    : []
  // The label of the current destination when it lives behind ⋯. Empty when the
  // active tab is one of the five in the bar (then that tab carries `current`
  // itself) or on desktop (where every tab is visible).
  // The BASE label, without the badge. `normalizeMobileLabel` composes the count
  // onto the visible item (「事件 · 3」is right on the tab itself), but the More
  // trigger names a DESTINATION —「更多，目前：事件 · 3」announces a quantity as
  // part of a place name (Codex UI review R4).
  const hiddenActiveTabLabel = isMobile
    ? normalizeMobileLabel({ k: hiddenMobileTabs.find((item) => item?.k === navActiveTab)?.k }) ||
      ''
    : ''
  const portfolioSelectorBlock = h(
    'div',
    {
      style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 },
    },
    h(
      'label',
      {
        htmlFor: 'header-portfolio-select',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        style: { fontSize: 11, color: C.textMute, fontWeight: 600, letterSpacing: '0.05em' },
      },
      '目前組合'
    ),
    h(
      'select',
      {
        id: 'header-portfolio-select',
        'data-testid': 'portfolio-select',
        'aria-label': '切換目前組合',
        value: activePortfolioId,
        onChange: (e) => switchPortfolio(e.target.value),
        disabled: !ready || portfolioSwitching,
        style: {
          minWidth: 190,
          height: 44,
          background: C.subtle,
          color: C.text,
          border: `1px solid ${C.border}`,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: C.radii.md,
          minHeight: 44,
          padding: '8px 12px',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 11,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          lineHeight: '20px',
          boxSizing: 'border-box',
          WebkitAppearance: 'none',
          cursor: portfolioSwitching ? 'progress' : 'pointer',
        },
      },
      safePortfolioSummaries.map((portfolio) => {
        const leftOutNote = formatLeftOutNote(
          portfolio.missingPriceCount,
          portfolio.invalidQtyCount
        )
        return h(
          'option',
          { key: portfolio.id, value: portfolio.id },
          `${displayPortfolioName(portfolio)} · ${portfolio.holdingCount}檔 · ${formatPortfolioReturnPct(portfolio)}${leftOutNote ? `（${leftOutNote}）` : ''}`
        )
      })
    ),
    h(
      'button',
      {
        className: 'ui-btn',
        onClick: (event) => {
          captureOverlayTrigger(event.currentTarget)
          ;(editor?.openCreate || createPortfolio)?.(event)
        },
        disabled: !ready || portfolioSwitching,
        style: {
          background: alpha(C.cta, '12'),
          color: C.textSec,
          border: `1px solid ${alpha(C.cta, A.strongLine)}`,
          ...ghostBtn,
          cursor: !ready || portfolioSwitching ? 'not-allowed' : 'pointer',
        },
      },
      portfolioSwitching ? '切換中...' : '＋ 新組合'
    ),
    h(
      'button',
      {
        className: 'ui-btn',
        onClick: viewMode === OVERVIEW_VIEW_MODE ? exitOverview : openOverview,
        disabled: !ready || portfolioSwitching,
        style: {
          background: viewMode === OVERVIEW_VIEW_MODE ? alpha(C.ink, '10') : alpha(C.ink, '08'),
          color: C.textSec,
          border: `1px solid ${viewMode === OVERVIEW_VIEW_MODE ? alpha(C.ink, A.strongLine) : alpha(C.ink, '20')}`,
          ...ghostBtn,
          cursor: !ready || portfolioSwitching ? 'not-allowed' : 'pointer',
        },
      },
      viewMode === OVERVIEW_VIEW_MODE ? '返回組合' : '後台總覽'
    ),
    h(
      'button',
      {
        className: 'ui-btn',
        onClick: () => setShowPortfolioManager((prev) => !prev),
        style: {
          background: showPortfolioManager ? C.subtleElev : C.subtle,
          color: C.textSec,
          border: `1px solid ${showPortfolioManager ? C.borderStrong : C.border}`,
          ...ghostBtn,
        },
      },
      showPortfolioManager ? '收合管理' : '管理組合'
    ),
    activePortfolioId &&
      h(
        'span',
        {
          'data-testid': 'portfolio-context-label',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          style: { fontSize: 12, color: C.textSec },
        },
        viewMode === OVERVIEW_VIEW_MODE
          ? `後台總覽 · ${safePortfolioSummaries.length} 組合 · 總市值 ${
              overviewTotalValue == null
                ? '—'
                : Math.round(Number(overviewTotalValue)).toLocaleString()
            }`
          : `${activePortfolioLabel} · ${activePortfolioSummary?.holdingCount || 0} 檔 · 損益 ${
              isUnpricedAggregate(activePortfolioSummary) ||
              activePortfolioSummary?.totalPnl == null
                ? '—'
                : formatSignedRoundedLocale(roundDecimal(activePortfolioSummary.totalPnl, 0))
            }`,
        contextLeftOutNote ? `（${contextLeftOutNote}）` : null
      )
  )
  const portfolioManagerBlock =
    showPortfolioManager &&
    h(
      'div',
      {
        style: {
          ...card,
          marginBottom: 8,
          borderLeft: `3px solid ${C.iron}`,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          boxShadow: `${C.insetLine}, ${C.shadow}, 0 0 0 1px ${alpha(C.iron, '10')}`,
        },
      },
      h(
        'div',
        {
          style: {
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            marginBottom: 8,
            flexWrap: 'wrap',
          },
        },
        h(
          'div',
          null,
          h('div', { style: { ...lbl, color: C.textSec, marginBottom: 4 } }, '組合管理'),
          h(
            'div',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            { style: { fontSize: 11, color: C.textSec } },
            '可以改名、刪除組合，並編輯目前組合的偏好備註。'
          )
        ),
        h(
          'span',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          { style: { fontSize: 11, color: C.textMute } },
          '總覽模式唯讀；切回單一組合才會寫入備忘。'
        )
      ),
      h(
        'div',
        { style: { display: 'grid', gap: 8 } },
        safePortfolioSummaries.map((portfolio) =>
          h(
            'div',
            {
              key: portfolio.id,
              style: {
                background: portfolio.id === activePortfolioId ? alpha(C.ink, '08') : C.subtle,
                border: `1px solid ${portfolio.id === activePortfolioId ? C.borderStrong : C.border}`,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 8,
                padding: '8px 12px',
              },
            },
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: 8,
                  flexWrap: 'wrap',
                },
              },
              h(
                'div',
                null,
                h(
                  'div',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  { style: { fontSize: 12, color: C.text, fontWeight: 600 } },
                  displayPortfolioName(portfolio),
                  portfolio.id === OWNER_PORTFOLIO_ID &&
                    h(
                      'span',
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      { style: { fontSize: 11, color: C.textMute, marginLeft: 4 } },
                      '本人'
                    ),
                  portfolio.id === activePortfolioId &&
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    h('span', { style: { fontSize: 11, color: C.textSec, marginLeft: 4 } }, '目前')
                ),
                h(
                  'div',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  { style: { fontSize: 12, color: C.textMute, marginTop: 4 } },
                  `${portfolio.holdingCount} 檔 · 近期事件 ${Array.isArray(portfolio.pendingEvents) ? portfolio.pendingEvents.filter((event) => event?.recordType !== 'news').length : 0} 件 · 報酬 ${formatPortfolioReturnPct(portfolio)}`,
                  formatLeftOutNote(portfolio.missingPriceCount, portfolio.invalidQtyCount)
                    ? `（${formatLeftOutNote(portfolio.missingPriceCount, portfolio.invalidQtyCount)}）`
                    : null
                )
              ),
              h(
                'div',
                { style: { display: 'flex', gap: 4, flexWrap: 'wrap' } },
                (portfolio.id !== activePortfolioId || viewMode === OVERVIEW_VIEW_MODE) &&
                  h(
                    'button',
                    {
                      className: 'ui-btn',
                      onClick: () => switchPortfolio(portfolio.id),
                      style: {
                        background: alpha(C.ink, '10'),
                        color: C.textSec,
                        border: `1px solid ${alpha(C.ink, A.strongLine)}`,
                        ...ghostBtn,
                      },
                    },
                    '打開這組'
                  ),
                h(
                  'button',
                  {
                    className: 'ui-btn',
                    onClick: () =>
                      editor?.openRename
                        ? editor.openRename(portfolio)
                        : renamePortfolio(portfolio.id),
                    style: {
                      background: alpha(C.amber, '10'),
                      color: C.textSec,
                      border: `1px solid ${alpha(C.amber, A.strongLine)}`,
                      ...ghostBtn,
                    },
                  },
                  '改名'
                ),
                portfolio.id !== OWNER_PORTFOLIO_ID &&
                  h(
                    'button',
                    {
                      className: 'ui-btn',
                      onClick: () =>
                        deleteDialog?.open
                          ? deleteDialog.open(portfolio)
                          : deletePortfolio(portfolio.id),
                      style: {
                        background: C.downBg,
                        color: C.down,
                        border: `1px solid ${alpha(C.down, A.strongLine)}`,
                        ...ghostBtn,
                      },
                    },
                    '刪除'
                  )
              )
            )
          )
        )
      ),
      viewMode === PORTFOLIO_VIEW_MODE
        ? h(
            'div',
            { style: { marginTop: 12, paddingTop: 12, borderTop: `1px solid ${C.borderSub}` } },
            h('div', { style: { ...lbl, marginBottom: 8 } }, '目前組合備註'),
            h(
              'div',
              {
                style: {
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: 8,
                  marginBottom: 8,
                },
              },
              h(
                'div',
                null,
                h(
                  'div',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  { style: { fontSize: 11, color: C.textMute, marginBottom: 4 } },
                  '風險屬性'
                ),
                h('input', {
                  'aria-label': '風險屬性',
                  value: portfolioNotes?.riskProfile || '',
                  onChange: (e) =>
                    setPortfolioNotes((prev) => ({ ...prev, riskProfile: e.target.value })),
                  placeholder: '如：保守、波段、可接受回撤',
                  style: {
                    width: '100%',
                    background: C.subtle,
                    border: `1px solid ${C.border}`,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    borderRadius: 7,
                    padding: '8px 8px',
                    color: C.text,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 11,
                    fontFamily: 'inherit',
                  },
                })
              ),
              h(
                'div',
                null,
                h(
                  'div',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  { style: { fontSize: 11, color: C.textMute, marginBottom: 4 } },
                  '操作偏好'
                ),
                h('input', {
                  'aria-label': '操作偏好',
                  value: portfolioNotes?.preferences || '',
                  onChange: (e) =>
                    setPortfolioNotes((prev) => ({ ...prev, preferences: e.target.value })),
                  placeholder: '如：只做財報前布局、避免權證',
                  style: {
                    width: '100%',
                    background: C.subtle,
                    border: `1px solid ${C.border}`,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    borderRadius: 7,
                    padding: '8px 8px',
                    color: C.text,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 11,
                    fontFamily: 'inherit',
                  },
                })
              )
            ),
            h(
              'div',
              null,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              h('div', { style: { fontSize: 11, color: C.textMute, marginBottom: 4 } }, '自訂備註'),
              h('textarea', {
                'aria-label': '自訂備註',
                value: portfolioNotes?.customNotes || '',
                onChange: (e) =>
                  setPortfolioNotes((prev) => ({ ...prev, customNotes: e.target.value })),
                placeholder: '這組合的策略限制、委託人要求、特殊提醒...',
                style: {
                  width: '100%',
                  background: C.subtle,
                  border: `1px solid ${C.border}`,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  borderRadius: 7,
                  padding: 8,
                  color: C.text,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 11,
                  resize: 'vertical',
                  minHeight: 72,
                  fontFamily: 'inherit',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  lineHeight: 1.7,
                },
              })
            )
          )
        : h(
            'div',
            {
              style: {
                marginTop: 12,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 12,
                color: C.textMute,
                background: C.subtle,
                border: `1px solid ${C.border}`,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 8,
                padding: '8px 8px',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                lineHeight: 1.7,
              },
            },
            '目前在後台總覽模式，資料維持唯讀。要編輯備忘，先用上方「打開」切回某個單一組合。'
          )
    )
  const urgentAlertBlock =
    viewMode !== OVERVIEW_VIEW_MODE &&
    urgentCount > 0 &&
    h(
      'div',
      {
        style: {
          background: alpha(C.up, '12'),
          border: `1px solid ${alpha(C.up, A.line)}`,
          borderLeft: `3px solid ${C.up}`,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: 6,
          padding: '4px 8px',
          marginBottom: 8,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 12,
          color: C.textSec,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          lineHeight: 1.6,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontWeight: 500,
        },
      },
      completionShowRows ? todayAlertSummary : `${urgentCount} 項提醒`
    )
  const overviewNoticeBlock =
    viewMode === OVERVIEW_VIEW_MODE &&
    h(
      'div',
      {
        style: {
          background: C.subtle,
          border: `1px solid ${C.border}`,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: C.radii.md,
          padding: '8px 8px',
          marginBottom: 4,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
        },
      },
      h(
        'span',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        { style: { fontSize: 12, color: C.textSec } },
        '後台總覽模式只讀，不會寫本機資料，也不會同步雲端。'
      ),
      h(
        'button',
        {
          className: 'ui-btn',
          onClick: exitOverview,
          style: {
            background: alpha(C.ink, '10'),
            color: C.textSec,
            border: `1px solid ${alpha(C.ink, A.strongLine)}`,
            ...ghostBtn,
          },
        },
        '返回目前組合'
      )
    )
  const tabsBlock =
    viewMode !== OVERVIEW_VIEW_MODE &&
    h(
      'div',
      {
        className: 'seg',
        style: {
          display: 'grid',
          gap: 6,
          padding: isMobile ? (isCompactLandscape ? '0 0 2px' : '0 0 8px') : '4px 0 4px',
          position: 'relative',
        },
      },
      isMobile
        ? h(
            'div',
            {
              style: {
                display: 'flex',
                gap: 6,
                flexWrap: 'wrap',
              },
            },
            visibleMobileTabs.map((tabItem) => renderTabButton(tabItem, { compact: true })),
            hiddenMobileTabs.length > 0 &&
              h(
                'button',
                // eslint-disable-next-line react-hooks/refs -- createElement passes the ref object as the `ref` prop; the lint rule only recognizes the JSX ref= attribute, not h(...) prop literals (same as ThesisQuickFormModal / Dialogs)
                {
                  type: 'button',
                  className: 'ui-btn',
                  ref: mobileTabsTriggerRef,
                  'data-testid': 'mobile-tabs-more-toggle',
                  'aria-expanded': isMobileTabsOpen,
                  'aria-controls': 'mobile-tabs-drawer',
                  onClick: () => {
                    setIsMobileActionsOpen(false)
                    setIsMobileTabsOpen((open) => !open)
                  },
                  style: {
                    ...ghostBtn,
                    minHeight: isCompactLandscape ? 32 : 44,
                    minWidth: isCompactLandscape ? 38 : 44,
                    padding: isCompactLandscape ? '4px 10px' : '8px 10px',
                    background: isMobileTabsOpen ? alpha(C.ink, '10') : C.subtle,
                    color: C.textSec,
                    border: `1px solid ${isMobileTabsOpen ? alpha(C.ink, A.strongLine) : C.border}`,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 10,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    lineHeight: isCompactLandscape ? 1 : undefined,
                  },
                },
                isMobileTabsOpen ? '收合' : `更多 ${hiddenMobileTabs.length}`
              )
          )
        : h(
            'div',
            {
              style: {
                display: 'flex',
                gap: 4,
                overflowX: 'auto',
              },
            },
            tabs.map((tabItem) => renderTabButton(tabItem))
          ),
      isMobile &&
        isMobileTabsOpen &&
        hiddenMobileTabs.length > 0 &&
        h(
          'div',
          {
            id: 'mobile-tabs-drawer',
            'data-testid': 'mobile-tabs-drawer',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': '更多分頁',
            tabIndex: -1,
            style: {
              ...card,
              padding: '10px',
              display: 'grid',
              gap: 6,
            },
          },
          h('div', { style: { ...lbl, marginBottom: 0, color: C.textSec } }, '更多分頁'),
          h(
            'div',
            {
              style: {
                display: 'flex',
                gap: 6,
                flexWrap: 'wrap',
              },
            },
            hiddenMobileTabs.map((tabItem) =>
              renderTabButton(tabItem, { compact: true, fill: true })
            )
          )
        )
    )
  const mobileActionsSheet =
    isMobile &&
    !isCanonicalCaptureMode &&
    isMobileActionsOpen &&
    h(
      OverlayPortal,
      {
        id: 'header-mobile-actions-portal',
        kind: 'nonblocking',
        'data-testid': 'header-mobile-actions-portal',
        onClick: () => setIsMobileActionsOpen(false),
        style: {
          inset: 0,
          zIndex: 1100,
          background: 'transparent',
        },
      },
      h(
        'div',
        {
          id: 'header-mobile-actions-drawer',
          className: 'header-mobile-actions-drawer',
          'data-testid': 'header-mobile-actions-drawer',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': '更多操作',
          tabIndex: -1,
          onClickCapture: (event) =>
            captureOverlayTrigger(event.target.closest('button,select,input,label,a')),
          onClick: (event) => event.stopPropagation(),
          style: {
            position: 'fixed',
            top: mobileHeaderHeight + 4,
            left: 12,
            right: 12,
            zIndex: 30,
            overflowY: 'auto',
            ...card,
            maxHeight: `calc(100dvh - ${mobileHeaderHeight + 88}px)`,
            padding: '12px',
            display: 'grid',
            gap: 12,
          },
        },
        h('div', { style: { ...lbl, marginBottom: 0, color: C.textSec } }, '更多操作'),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h(
            'button',
            {
              type: 'button',
              'data-testid': 'header-mobile-search',
              'aria-label': '開啟全局搜尋',
              'aria-haspopup': 'dialog',
              onClick: () => {
                // No drawer restoration is scheduled during the handoff to CmdK.
                setIsMobileActionsOpen(false)
                window.dispatchEvent(new CustomEvent('cmdk:open'))
              },
              style: { ...ghostBtn, minWidth: 44, minHeight: 44, textAlign: 'left' },
            },
            '搜尋'
          ),
          h(
            'button',
            {
              type: 'button',
              'data-testid': 'header-mobile-actions-close',
              'aria-label': '關閉更多操作',
              onClick: () => setIsMobileActionsOpen(false),
              style: { ...ghostBtn, minWidth: 44, minHeight: 44, marginLeft: 'auto' },
            },
            '關閉'
          )
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              gap: 8,
              flexWrap: 'wrap',
            },
          },
          refreshPricesButton,
          headerNoticeControl,
          weeklyReportControls,
          onboardingHelpButton,
          backupControls
        ),
        portfolioSelectorBlock,
        portfolioManagerBlock,
        urgentAlertBlock,
        overviewNoticeBlock,
        h(
          'div',
          {
            style: {
              display: 'grid',
              gap: 4,
            },
          },
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          h('div', { style: { fontSize: 11, color: C.textSec, fontWeight: 600 } }, '同步狀態'),
          h(
            'div',
            { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
            cloudIndicator,
            savedLabel
          ),
          priceSyncMeta,
          lastUpdateMeta
        )
      )
    )
  const mobileTabsSheet =
    isMobile &&
    !isCanonicalCaptureMode &&
    isMobileTabsOpen &&
    hiddenMobileTabs.length > 0 &&
    h(
      OverlayPortal,
      {
        id: 'header-mobile-tabs-portal',
        kind: 'nonblocking',
        'data-testid': 'header-mobile-tabs-portal',
        onClick: () => setIsMobileTabsOpen(false),
        style: {
          inset: 0,
          zIndex: 1100,
          background: 'transparent',
        },
      },
      h(
        'div',
        {
          id: 'mobile-tabs-drawer',
          'data-testid': 'mobile-tabs-drawer',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': '更多分頁',
          tabIndex: -1,
          onClick: (event) => event.stopPropagation(),
          style: {
            position: 'fixed',
            right: 8,
            bottom: mobileBottomNavStripInset,
            width: 176,
            ...card,
            padding: '8px',
            display: 'grid',
            gap: 6,
          },
        },
        hiddenMobileTabs.map((tabItem) =>
          renderTabButton(tabItem, { compact: true, fill: true, mobileBottom: true })
        ),
        h(
          'button',
          {
            type: 'button',
            'data-testid': 'mobile-tabs-drawer-close',
            'aria-label': '關閉更多分頁',
            onClick: () => setIsMobileTabsOpen(false),
            style: { ...ghostBtn, minWidth: 44, minHeight: 44 },
          },
          '關閉'
        )
      )
    )
  const mobileBottomTabsBlock = viewMode !== OVERVIEW_VIEW_MODE &&
    !isCanonicalCaptureMode && [
      h(
        'style',
        { key: 'mobile-bottom-tab-audit-style', id: 'mobile-bottom-tab-audit-style' },
        'body[data-audit-capture="1"] [data-testid="mobile-bottom-tab-bar"],:root[data-screenshot-parity-capture="1"] [data-testid="mobile-bottom-tab-bar"]{display:none!important}'
      ),
      h(
        'nav',
        {
          key: 'mobile-bottom-tab-bar',
          className: 'mobile-bottomnav',
          'data-testid': 'mobile-bottom-tab-bar',
          'aria-label': '主要分頁',
          'aria-hidden': isOverlayBlocking ? 'true' : undefined,
          style: {
            position: 'fixed',
            left: 0,
            right: 0,
            bottom: 0,
            zIndex: 50,
            background: alpha(C.raised, 'fb'),
            borderTop: `1px solid ${C.borderSoft}`,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            boxShadow: '0 -10px 24px rgba(11,18,14,0.08)',
            padding: '6px 8px calc(6px + env(safe-area-inset-bottom))',
            pointerEvents: 'auto',
            ...overlayBlockingStyle,
          },
        },
        h(
          'div',
          {
            style: {
              display: 'grid',
              gridTemplateColumns: 'repeat(6, minmax(0, 1fr))',
              gap: 2,
              alignItems: 'stretch',
            },
          },
          visibleMobileTabs.map((tabItem) =>
            renderTabButton(tabItem, { compact: true, fill: true, mobileBottom: true })
          ),
          hiddenMobileTabs.length > 0 &&
            h(
              'button',
              // eslint-disable-next-line react-hooks/refs -- createElement passes the ref object as the `ref` prop; the lint rule only recognizes the JSX ref= attribute, not h(...) prop literals (same as ThesisQuickFormModal / Dialogs)
              {
                type: 'button',
                className: 'ui-btn',
                ref: mobileTabsTriggerRef,
                'data-testid': 'mobile-tabs-more-toggle',
                'aria-expanded': isMobileTabsOpen,
                'aria-controls': 'mobile-tabs-drawer',
                // When the active destination lives behind ⋯ and the drawer is
                // shut, NOTHING in the bottom bar was marked current — the bar
                // silently claimed the user was nowhere. The trigger stands in
                // for the hidden item, and says which one.
                'aria-current': hiddenActiveTabLabel && !isMobileTabsOpen ? 'page' : undefined,
                'aria-label': hiddenActiveTabLabel ? `更多，目前：${hiddenActiveTabLabel}` : '更多',
                tabIndex: isOverlayBlocking ? -1 : undefined,
                onClick: () => {
                  setIsMobileActionsOpen(false)
                  setIsMobileTabsOpen((open) => !open)
                },
                style: {
                  ...ghostBtn,
                  minHeight: 50,
                  minWidth: 0,
                  padding: '6px 4px',
                  background: isMobileTabsOpen ? alpha(C.ink, '10') : 'transparent',
                  color: C.textSec,
                  borderTop: 'none',
                  borderLeft: 'none',
                  borderRight: 'none',
                  borderBottom: isMobileTabsOpen ? `2px solid ${C.cta}` : '2px solid transparent',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 10,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  lineHeight: 1.15,
                },
              },
              h(
                'span',
                {
                  style: {
                    display: 'grid',
                    gap: 2,
                    justifyItems: 'center',
                  },
                },
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                h('span', { style: { fontSize: 18, lineHeight: '15px' } }, '⋯'),
                h('span', null, '更多')
              )
            )
        ),
        null
      ),
    ]
  void tabsBlock

  if (!isMobile)
    return h(
      Fragment,
      null,
      backupImportInput,
      h(
        'header',
        {
          className: 'topbar',
          'data-testid': 'header-root',
          onClickCapture: (event) =>
            captureOverlayTrigger(event.target.closest('button,select,input,label,a')),
          'data-canonical-capture': isCanonicalCaptureMode ? 'true' : undefined,
          'aria-label': '持倉工作台頁首',
          style: {
            position: 'sticky',
            top: 0,
            zIndex: 50,
            background: alpha(C.raised, 'dc'),
            backdropFilter: 'blur(12px)',
            borderBottom: `1px solid ${C.borderSoft}`,
          },
        },
        createPortal(
          h('div', { 'data-overlay-live-region': '' }, headerStatusChannels),
          document.body
        ),
        h(
          'div',
          {
            className: 'editorial-shell',
            style: {
              minHeight: 72,
              display: 'flex',
              flexWrap: isCanonicalCaptureMode ? 'nowrap' : 'wrap',
              alignItems: 'center',
              gap: 16,
              boxSizing: 'border-box',
              paddingTop: 10,
              paddingBottom: 10,
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                minWidth: 0,
                flex: '0 1 380px',
                maxWidth: 460,
              },
            },
            renderBrandSlot(28),
            titleText,
            isCanonicalCaptureMode ? null : insiderBadge || null,
            // B-022: desktop header surfaces the preview chip row beside
            // the insider badge so users see what 保守模式 actually
            // affects across surfaces (Daily / Detail / News) before
            // navigating. Mobile (compact) header omits these chips for
            // space; insider badge alone is enough breadcrumb there.
            isCanonicalCaptureMode ? null : insiderPreviewChips || null
          ),
          viewMode !== OVERVIEW_VIEW_MODE
            ? h(
                'nav',
                {
                  'aria-label': '主要分頁',
                  style: {
                    flex: isCanonicalCaptureMode ? '1 1 auto' : '1 1 420px',
                    minWidth: 0,
                    display: 'flex',
                    justifyContent: 'safe center',
                    gap: 4,
                    overflowX: 'auto',
                    overflowY: 'visible',
                    scrollbarWidth: 'none',
                    paddingInline: 2,
                  },
                },
                tabs.map((tabItem) => renderTabButton(tabItem))
              )
            : h('div', null),
          headerNoticeControl,
          isCanonicalCaptureMode
            ? h('div', {
                'aria-hidden': 'true',
                style: { flex: '0 1 238px', maxWidth: 260, minWidth: 0 },
              })
            : h(
                'div',
                {
                  ref: more.scopeRef,
                  style: { position: 'relative', flex: '0 0 auto', marginLeft: 'auto' },
                },
                h(
                  'button',
                  {
                    ref: more.toggleRef,
                    type: 'button',
                    className: 'ui-btn',
                    'data-testid': 'header-desktop-more-toggle',
                    'aria-expanded': more.open,
                    'aria-controls': 'header-desktop-actions-panel',
                    onClick: (event) => {
                      event.currentTarget.focus({ preventScroll: true })
                      more.setOpen(!more.open)
                    },
                    style: { ...ghostBtn, minWidth: 44, minHeight: 44, whiteSpace: 'nowrap' },
                  },
                  '更多操作'
                ),
                more.open &&
                  h(
                    'div',
                    {
                      id: 'header-desktop-actions-panel',
                      'data-testid': 'header-desktop-actions-panel',
                      role: 'region',
                      'aria-label': '更多操作',
                      style: {
                        ...card,
                        position: 'absolute',
                        right: 0,
                        top: '100%',
                        width: 'min(340px, calc(100vw - 24px))',
                        padding: 12,
                        display: 'grid',
                        gap: 8,
                        zIndex: 51,
                      },
                    },
                    h('div', { className: 'type-label' }, '週報'),
                    weeklyReportControls,
                    h('div', { className: 'type-label' }, '備份'),
                    backupControls,
                    savedLabel
                  ),
                !more.open &&
                  saved &&
                  h(
                    'div',
                    {
                      'data-testid': 'header-desktop-action-result',
                      style: {
                        ...card,
                        position: 'absolute',
                        top: '100%',
                        right: 0,
                        padding: 8,
                        width: 'min(260px, calc(100vw - 24px))',
                        overflowWrap: 'anywhere',
                      },
                    },
                    savedLabel
                  )
              )
        ),
        portfolioManagerBlock &&
          h(
            'div',
            { className: 'editorial-shell', style: { paddingBottom: 12 } },
            portfolioManagerBlock
          ),
        urgentAlertBlock &&
          h('div', { className: 'editorial-shell', style: { paddingBottom: 8 } }, urgentAlertBlock),
        viewMode === OVERVIEW_VIEW_MODE &&
          h(
            'div',
            { className: 'editorial-shell', style: { paddingBottom: 8 } },
            overviewNoticeBlock
          ),
        h(TextFieldDialog, {
          open: Boolean(editor?.isOpen),
          title: editor?.mode === 'rename' ? '重新命名組合' : '建立新組合',
          subtitle:
            editor?.mode === 'rename'
              ? `調整「${displayPortfolioName(editor?.targetPortfolio)}」的顯示名稱`
              : '建立新的投資組合與獨立本機資料空間',
          label: '組合名稱',
          value: editor?.name || '',
          onChange: (event) => editor?.setName?.(event.target.value),
          onSubmit: editor?.submit,
          onCancel: editor?.close,
          submitLabel: editor?.mode === 'rename' ? '儲存新名稱' : '建立組合',
          placeholder:
            editor?.mode === 'rename' ? '輸入新的組合名稱' : '例如：成長股策略 / 委託人 A',
          busy: Boolean(editor?.submitting),
          submitDisabled: !String(editor?.name || '').trim(),
        }),
        h(ConfirmDialog, {
          open: Boolean(deleteDialog?.isOpen),
          title: '刪除組合',
          message: `確定要刪除「${displayPortfolioName(deleteDialog?.targetPortfolio)}」嗎？\n這會清掉該組合的本機資料，且無法復原。`,
          confirmLabel: '確認刪除',
          cancelLabel: '取消',
          busy: Boolean(deleteDialog?.submitting),
          tone: 'danger',
          onConfirm: deleteDialog?.submit,
          onCancel: deleteDialog?.close,
        })
      )
    )

  return h(
    Fragment,
    null,
    backupImportInput,
    createPortal(h('div', { 'data-overlay-live-region': '' }, headerStatusChannels), document.body),
    h(
      'header',
      // eslint-disable-next-line react-hooks/refs -- createElement passes ref as a prop
      {
        className: 'app-shell',
        ref: mobileHeaderRef,
        'data-testid': 'header-root',
        onClickCapture: (event) =>
          captureOverlayTrigger(event.target.closest('button,select,input,label,a')),
        'data-canonical-capture': isCanonicalCaptureMode ? 'true' : undefined,
        'aria-label': '持倉工作台頁首',
        style: {
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          zIndex: 10,
        },
      },
      h(
        'div',
        {
          style: {
            ...shellSurface,
            borderBottom: `1px solid ${C.borderSoft}`,
            padding: isCanonicalCaptureMode
              ? '4px 28px'
              : isCompactLandscape
                ? '2px 12px'
                : '4px 12px',
          },
        },
        mobileTitleRow
      )
    ),
    mobileActionsSheet,
    mobileTabsSheet,
    h('div', {
      'data-testid': 'header-scroll-zone',
      style: {
        padding: `${mobileHeaderHeight + 4}px 12px 0`,
      },
    }),
    mobileBottomTabsBlock,
    h(TextFieldDialog, {
      open: Boolean(editor?.isOpen),
      title: editor?.mode === 'rename' ? '重新命名組合' : '建立新組合',
      subtitle:
        editor?.mode === 'rename'
          ? `調整「${displayPortfolioName(editor?.targetPortfolio)}」的顯示名稱`
          : '建立新的投資組合與獨立本機資料空間',
      label: '組合名稱',
      value: editor?.name || '',
      onChange: (event) => editor?.setName?.(event.target.value),
      onSubmit: editor?.submit,
      onCancel: editor?.close,
      submitLabel: editor?.mode === 'rename' ? '儲存新名稱' : '建立組合',
      placeholder: editor?.mode === 'rename' ? '輸入新的組合名稱' : '例如：成長股策略 / 委託人 A',
      busy: Boolean(editor?.submitting),
      submitDisabled: !String(editor?.name || '').trim(),
    }),
    h(ConfirmDialog, {
      open: Boolean(deleteDialog?.isOpen),
      title: '刪除組合',
      message: `確定要刪除「${displayPortfolioName(deleteDialog?.targetPortfolio)}」嗎？\n這會清掉該組合的本機資料，且無法復原。`,
      confirmLabel: '確認刪除',
      cancelLabel: '取消',
      busy: Boolean(deleteDialog?.submitting),
      tone: 'danger',
      onConfirm: deleteDialog?.submit,
      onCancel: deleteDialog?.close,
    })
  )
}
