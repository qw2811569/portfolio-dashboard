// @ts-check
import { createElement as h, useEffect, useMemo, useState } from 'react'
import { newsEmptyCopyByCodeFromCoverage } from '../../lib/newsEmptyReasonCopy.js'
import { getViewModeComplianceMessage, isViewModeEnabled } from '../../lib/viewModeContract.js'
import {
  __resetNewsFeedRequestCacheForTests as __resetNewsFeedRequestCacheForTestsInner,
  buildHoldingCodesFromKey,
  createNewsFeedRequest,
  readNewsFeedRequestCache,
} from '../../lib/newsPanelHelpers.js'
import { DEFAULT_TIMELINE_WINDOW, normalizeTimelineWindow } from '../../lib/newsTimelineHelpers.js'
import { CanonicalNewsSurface } from './CanonicalNewsSurface.jsx'
import { InformationEventDrawer } from './InformationEventDrawer.jsx'
import { ViewModeNotice } from './ViewModeNotice.jsx'
import { useFinMindMaintenanceNotice } from '../../hooks/useFinMindMaintenanceNotice.js'
import { FINMIND_MAINTENANCE_NEWS_NOTICE } from '../../lib/finmindMaintenanceNotice.js'
import { collectPortfolioStockIdentities } from '../../lib/aggregateOnlyView.js'
import { filterAggregateOnlyEvents } from '../../lib/eventUtils.js'
import { getRelatedStockCode } from '../../lib/newsItemContract.js'

export const __resetNewsFeedRequestCacheForTests = __resetNewsFeedRequestCacheForTestsInner

const TIMELINE_WINDOW_STORAGE_KEY = 'information-timeline-window'

function readInitialInformationView() {
  if (typeof window === 'undefined') return 'stream'
  const params = new URLSearchParams(window.location.search)
  const queryView = params.get('newsView')
  if (queryView === 'timeline') return 'timeline'
  if (queryView === 'stream') return 'stream'
  return window.location.hash === '#timeline' ? 'timeline' : 'stream'
}

function readInitialInformationScope() {
  if (typeof window === 'undefined') return { activeHoldingCode: '', activeIndustry: '' }
  const params = new URLSearchParams(window.location.search)
  return {
    activeHoldingCode: params.get('holding') || params.get('stock') || '',
    activeIndustry: params.get('industry') || '',
  }
}

function readInitialTimelineWindow() {
  if (typeof window === 'undefined') return DEFAULT_TIMELINE_WINDOW
  const params = new URLSearchParams(window.location.search)
  const queryWindow = params.get('window')
  if (queryWindow) return normalizeTimelineWindow(queryWindow)
  try {
    return normalizeTimelineWindow(window.sessionStorage?.getItem(TIMELINE_WINDOW_STORAGE_KEY))
  } catch {
    return DEFAULT_TIMELINE_WINDOW
  }
}

function syncTimelineWindowToUrl(timelineWindow) {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage?.setItem(TIMELINE_WINDOW_STORAGE_KEY, timelineWindow)
  } catch {
    // Session storage can be unavailable in private contexts.
  }

  const params = new URLSearchParams(window.location.search)
  if (params.get('window') === timelineWindow) return
  params.set('window', timelineWindow)
  const nextSearch = params.toString()
  window.history.replaceState(
    window.history.state,
    '',
    `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash || ''}`
  )
}

// Coverage identity on the consumer side is the contract's canonical code
// (trimmed, upper-cased) — the same domain the API and the producer use, and the
// one `CanonicalNewsSurface` looks `emptyReasonByCode` up in (Codex R10 on
// #1111: a lowercase holding `testa` used to produce a lowercase map key that
// the uppercase lookup never found, so the reason silently became the generic
// empty state).
function normalizeCoverageHoldingCodes(holdingCodes) {
  return Array.from(
    new Set(
      (Array.isArray(holdingCodes) ? holdingCodes : [])
        .map((item) => getRelatedStockCode(item))
        .filter(Boolean)
    )
  ).sort()
}

/**
 * News Analysis Panel
 */
export function NewsAnalysisPanel({
  operatingContext = null,
  onNavigateDaily = () => {},
  filteredEvents = [],
  newsEvents = [],
  emptyCopyByCode = {},
  onLoadCoverage = null,
  holdingCodes = [],
  holdings = [],
  watchlist = [],
  watchlistRows = [],
  tradeLog = [],
  priceChangePctByCode = {},
  reportedNewsKeys = undefined,
  resolvedTradingDay = null,
  asOfIsFallback = false,
  asOfUpdateAvailability = 'available',
  viewMode = 'retail',
}) {
  const complianceNote = getViewModeComplianceMessage(viewMode, operatingContext?.portfolioLabel)
  const showHoldingsRows = isViewModeEnabled('showHoldingsRows', viewMode)
  const [informationView, setInformationView] = useState(readInitialInformationView)
  const [informationScope, setInformationScope] = useState(readInitialInformationScope)
  const [timelineLane, setTimelineLane] = useState('all')
  const [timelineWindow, setTimelineWindow] = useState(readInitialTimelineWindow)
  const [selectedTimelineEvent, setSelectedTimelineEvent] = useState(null)
  const [coverageEmptyCopyByCode, setCoverageEmptyCopyByCode] = useState({})
  const coverageHoldingCodes = useMemo(
    () => normalizeCoverageHoldingCodes(holdingCodes),
    [holdingCodes]
  )
  const coverageCodesKey = coverageHoldingCodes.join(',')
  const requestHoldingCodes = useMemo(
    () => buildHoldingCodesFromKey(coverageCodesKey),
    [coverageCodesKey]
  )
  const hasProvidedEmptyReasons =
    emptyCopyByCode &&
    typeof emptyCopyByCode === 'object' &&
    Object.keys(emptyCopyByCode).length > 0
  const shouldLoadCoverage =
    showHoldingsRows &&
    Boolean(coverageCodesKey) &&
    !hasProvidedEmptyReasons &&
    (filteredEvents.length === 0 || informationScope.activeHoldingCode) &&
    newsEvents.length === 0
  const resolvedEmptyCopyByCode = useMemo(
    () => ({
      ...coverageEmptyCopyByCode,
      ...(emptyCopyByCode && typeof emptyCopyByCode === 'object' ? emptyCopyByCode : {}),
    }),
    [coverageEmptyCopyByCode, emptyCopyByCode]
  )

  useEffect(() => {
    if (!shouldLoadCoverage) return undefined

    let active = true
    if (onLoadCoverage) {
      void onLoadCoverage()
      return undefined
    }
    const requestKey = `canonical-coverage:${coverageCodesKey}`
    const cachedEntry = readNewsFeedRequestCache(requestKey)
    const requestEntry =
      cachedEntry && cachedEntry.status === 'pending'
        ? cachedEntry
        : cachedEntry || createNewsFeedRequest(requestKey, coverageCodesKey, requestHoldingCodes)
    const applyPayload = (payload) => {
      if (!active || !payload) return
      // this component HOLDS the raw-bearing coverage payload (the request cache hands it
      // over) and passes it straight to the boundary adapter, which returns sentences;
      // what this file never does is NAME a reason (Codex R16 / R20 on #1112)
      setCoverageEmptyCopyByCode(newsEmptyCopyByCodeFromCoverage(payload, requestHoldingCodes))
    }

    if (requestEntry.status === 'resolved') {
      applyPayload(requestEntry.payload)
      return () => {
        active = false
      }
    }

    requestEntry.promise.then(applyPayload)
    return () => {
      active = false
    }
  }, [coverageCodesKey, requestHoldingCodes, shouldLoadCoverage, onLoadCoverage])

  useEffect(() => {
    syncTimelineWindowToUrl(timelineWindow)
  }, [timelineWindow])
  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const handlePopState = () => {
      const params = new URLSearchParams(window.location.search)
      const next = normalizeTimelineWindow(params.get('window'))
      setTimelineWindow((current) => (current === next ? current : next))
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [])

  const clearIndustryScope = () => {
    setInformationScope((current) => ({
      ...current,
      activeIndustry: '',
    }))
    if (typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    params.delete('industry')
    const nextSearch = params.toString()
    window.history.replaceState(
      window.history.state,
      '',
      `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash || ''}`
    )
  }

  const [eventTrigger, setEventTrigger] = useState(null)
  const finmindMaintenance = useFinMindMaintenanceNotice()
  const portfolioStockIdentities = useMemo(
    () =>
      collectPortfolioStockIdentities({
        holdings,
        holdingCodes,
        watchlist: Array.isArray(watchlist) && watchlist.length > 0 ? watchlist : watchlistRows,
        tradeLog,
      }),
    [holdingCodes, holdings, tradeLog, watchlist, watchlistRows]
  )
  const visibleFilteredEvents = useMemo(
    () =>
      showHoldingsRows
        ? filteredEvents
        : filterAggregateOnlyEvents(filteredEvents, portfolioStockIdentities),
    [filteredEvents, portfolioStockIdentities, showHoldingsRows]
  )
  const visibleNewsEvents = useMemo(
    () =>
      showHoldingsRows
        ? newsEvents
        : filterAggregateOnlyEvents(newsEvents, portfolioStockIdentities),
    [newsEvents, portfolioStockIdentities, showHoldingsRows]
  )

  return h(
    'div',
    { tabIndex: -1, 'data-testid': 'news-panel', className: 'editorial-news-page' },
    isViewModeEnabled('showComplianceNote', viewMode) &&
      h(ViewModeNotice, { note: complianceNote }),
    // PD-8: neutral notice (same card as the compliance note, no error tone)
    finmindMaintenance &&
      h(
        'div',
        { 'data-testid': 'finmind-maintenance-notice', role: 'status' },
        h(ViewModeNotice, { note: FINMIND_MAINTENANCE_NEWS_NOTICE, label: '資料來源狀態' })
      ),
    h(CanonicalNewsSurface, {
      informationView,
      onInformationViewChange: setInformationView,
      timelineLane,
      setTimelineLane,
      timelineWindow,
      setTimelineWindow,
      filteredEvents: visibleFilteredEvents,
      newsEvents: visibleNewsEvents,
      emptyCopyByCode: resolvedEmptyCopyByCode,
      holdingCodes,
      priceChangePctByCode,
      reportedNewsKeys,
      resolvedTradingDay,
      asOfIsFallback,
      asOfUpdateAvailability,
      activeHoldingCode: informationScope.activeHoldingCode,
      activeIndustry: informationScope.activeIndustry,
      onClearIndustryScope: clearIndustryScope,
      onOpenEvent: showHoldingsRows
        ? (event, trigger) => {
            setEventTrigger(trigger || document.activeElement)
            setSelectedTimelineEvent(event)
          }
        : () => {},
      onNavigateDaily,
      viewMode,
    }),
    h(InformationEventDrawer, {
      event: showHoldingsRows ? selectedTimelineEvent : null,
      returnFocus: eventTrigger,
      onClose: () => setSelectedTimelineEvent(null),
      onNavigateDaily,
      reportedNewsKeys,
      viewMode,
    })
  )
}
