// @ts-check
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useInRouterContext, useSearchParams } from 'react-router-dom'
import {
  applyHoldingsFilterStateToSearchParams,
  buildHoldingsQuickFilterChips,
  buildHoldingsFilterModel,
  buildLegacyHoldingsFilterStateMirror,
  countActiveHoldingsFilters,
  createDefaultHoldingsFilterState,
  filterHoldingsByChipState,
  HOLDINGS_FILTER_STOCK_TYPE_KEYS,
  normalizeHoldingsFilterState,
  readHoldingsFilterStateFromSearch,
} from '../../lib/holdingsFilters.js'
import {
  HOLDINGS_GLANCE_METRIC_MODES,
  HOLDINGS_GLANCE_VIEW_MODES,
  normalizeHoldingCode,
  summarizeHoldingsGlance,
} from '../../lib/holdingsGlanceMetrics.js'
import { isViewModeEnabled } from '../../lib/viewModeContract.js'
import { isSeedFallbackHoldings } from '../../lib/portfolioUtils.js'
import { hasDayQuote } from '../../lib/dayValuation.js'
import { isMissingPriceLike } from '../../lib/holdingDisplayMetrics.js'
import { buildExRightsViewModel } from '../../lib/exRightsNote.js'
import { useIsMobile } from '../../hooks/useIsMobile.js'
import { useHoldingsThesisFormState } from '../../hooks/useHoldingsThesisFormState.js'
import { HoldingsPanel, HoldingsTable } from './index.js'
import { HoldingsGlanceViews } from './HoldingsGlanceViews.jsx'
import HoldingDetailPane from './HoldingDetailPane.jsx'
import { ThesisQuickFormModal } from './ThesisQuickFormModal.jsx'

const EMPTY_LIST = []
const EMPTY_SAVED_FILTERS = []
const SEARCH_DEBOUNCE_MS = 200
const LEGACY_FILTER_PARAM = 'filter'
const GLANCE_VIEW_VALUES = new Set(Object.values(HOLDINGS_GLANCE_VIEW_MODES))
const GLANCE_METRIC_VALUES = new Set(Object.values(HOLDINGS_GLANCE_METRIC_MODES))
const STORED_CHOICE_MIGRATIONS = new Map([
  ['broadsheet', HOLDINGS_GLANCE_VIEW_MODES.AGATE],
  ['daily', HOLDINGS_GLANCE_METRIC_MODES.TODAY],
])
const LEGACY_PNL_FILTERS = Object.freeze({
  winners: 'positive',
  winner: 'positive',
  positive: 'positive',
  losers: 'negative',
  loser: 'negative',
  negative: 'negative',
})

function readStoredChoiceState(storageKey, allowedValues) {
  if (typeof window === 'undefined' || !window.localStorage || !storageKey) {
    return { stored: null, migrated: false }
  }

  // eslint-disable-next-line codebase-rules/no-component-trycatch -- reason: localStorage defensive read; corrupt browser state falls back to default view.
  try {
    const raw = String(window.localStorage.getItem(storageKey) || '').trim()
    if (!raw) return { stored: null, migrated: false }
    if (allowedValues.has(raw)) return { stored: raw, migrated: false }
    const migrated = STORED_CHOICE_MIGRATIONS.get(raw)
    if (migrated && allowedValues.has(migrated)) {
      return { stored: migrated, migrated: true }
    }
    return { stored: null, migrated: false }
  } catch {
    return { stored: null, migrated: false }
  }
}

function readStoredChoice(storageKey, allowedValues, fallback) {
  return readStoredChoiceState(storageKey, allowedValues).stored ?? fallback
}

function writeStoredChoice(storageKey, value, allowedValues) {
  if (typeof window === 'undefined' || !window.localStorage || !storageKey) return
  const migrated = STORED_CHOICE_MIGRATIONS.get(value) || value
  if (!allowedValues.has(migrated)) return

  // eslint-disable-next-line codebase-rules/no-component-trycatch -- reason: localStorage defensive write; failure should not break holdings rendering.
  try {
    window.localStorage.setItem(storageKey, migrated)
  } catch {
    /* preference persistence is best-effort */
  }
}

// 2026-06-01: shared best-effort writer for holdings panel localStorage
// keys. ErrorBoundary diagnostic 1780303334124-a3687a (QuotaExceededError
// at HoldingsPanelChunk-C4xsmWh8.js:11:13658) showed that filter / saved-
// filter setItem effects could throw QuotaExceededError when the browser
// quota fills, taking down the entire holdings panel via ErrorBoundary.
// Filter state persistence is best-effort; quota failure should never
// blank the holdings UI.
function writeStorageBestEffort(storageKey, value) {
  if (typeof window === 'undefined' || !window.localStorage || !storageKey) return
  // eslint-disable-next-line codebase-rules/no-component-trycatch -- reason: localStorage defensive write; quota errors must not crash holdings panel (diag 1780303334124-a3687a).
  try {
    window.localStorage.setItem(storageKey, value)
  } catch {
    /* best-effort: quota / privacy-mode failure tolerated */
  }
}

function resolveFilterSourceHoldings(tableHoldings, panelHoldings) {
  const safeTableHoldings = Array.isArray(tableHoldings) ? tableHoldings : null
  const safePanelHoldings = Array.isArray(panelHoldings) ? panelHoldings : null

  if (safeTableHoldings && (safeTableHoldings.length > 0 || !safePanelHoldings?.length)) {
    return safeTableHoldings
  }

  if (safePanelHoldings) return safePanelHoldings
  if (safeTableHoldings) return safeTableHoldings
  return EMPTY_LIST
}

function findHoldingByCode(holdings, code) {
  const normalizedCode = normalizeHoldingCode(code)
  if (!normalizedCode || !Array.isArray(holdings)) return null
  return holdings.find((holding) => normalizeHoldingCode(holding?.code) === normalizedCode) || null
}

function findDossierByCode({ tableProps, panelHoldingDossiers, code }) {
  const normalizedCode = normalizeHoldingCode(code)
  if (!normalizedCode) return null

  const dossierByCode = tableProps?.dossierByCode
  if (dossierByCode && typeof dossierByCode.get === 'function') {
    const mapped = dossierByCode.get(normalizedCode)
    if (mapped) return mapped
  }

  if (Array.isArray(panelHoldingDossiers)) {
    const matched =
      panelHoldingDossiers.find(
        (dossier) => normalizeHoldingCode(dossier?.code) === normalizedCode
      ) || null
    if (matched) return matched
  }

  const detailDossier = tableProps?.detailDossier || null
  if (normalizeHoldingCode(detailDossier?.code) === normalizedCode) return detailDossier

  return null
}

function resolveThesisModalStockName({ holding, dossier, code }) {
  return String(
    holding?.displayName ||
      holding?.name ||
      dossier?.displayName ||
      dossier?.name ||
      dossier?.stockName ||
      code ||
      ''
  ).trim()
}

function getActiveFocusableElement() {
  if (typeof document === 'undefined') return null
  const activeElement = document.activeElement
  if (!activeElement || typeof activeElement.focus !== 'function') return null
  return /** @type {HTMLElement} */ (activeElement)
}

function serializeFilterState(state) {
  const safeState = normalizeHoldingsFilterState(state)
  return {
    version: 2,
    intentKey: safeState.intentKey,
    filterGroups: {
      sector: safeState.filterGroups.sector,
      type: safeState.filterGroups.type,
      eventWindow: safeState.filterGroups.eventWindow,
      pnl: safeState.filterGroups.pnl,
      risk: safeState.filterGroups.risk,
      aiSignal: safeState.filterGroups.aiSignal,
      conviction: safeState.filterGroups.conviction,
      dataStatus: safeState.filterGroups.dataStatus,
      review: safeState.filterGroups.review,
    },
    ...buildLegacyHoldingsFilterStateMirror(safeState),
  }
}

function stripFilterState(state) {
  const serialized = serializeFilterState(state)
  return {
    version: serialized.version,
    intentKey: serialized.intentKey,
    filterGroups: serialized.filterGroups,
  }
}

function areFilterStatesEqual(left, right) {
  return JSON.stringify(stripFilterState(left)) === JSON.stringify(stripFilterState(right))
}

function toggleUniqueValues(currentValues = [], valuesToToggle = []) {
  const currentSet = new Set(currentValues)
  const nextValues = [...new Set(valuesToToggle)].filter(Boolean)
  const shouldRemove = nextValues.every((value) => currentSet.has(value))

  if (shouldRemove) {
    return currentValues.filter((value) => !nextValues.includes(value))
  }

  return [...new Set([...currentValues, ...nextValues])]
}

function normalizeSavedFilterEntry(raw, index) {
  const name = String(raw?.name || '').trim()
  if (!name) return null

  return {
    id: String(raw?.id || `saved-filter-${index}`),
    name,
    filterState: normalizeHoldingsFilterState(raw?.filterState || raw?.state || raw),
  }
}

function readSavedFilters(storageKey) {
  if (typeof window === 'undefined' || !window.localStorage || !storageKey)
    return EMPTY_SAVED_FILTERS

  // eslint-disable-next-line codebase-rules/no-component-trycatch -- reason: localStorage + JSON.parse defensive (corrupt-data fallback to empty filters)
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) return EMPTY_SAVED_FILTERS

    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return EMPTY_SAVED_FILTERS
    return parsed.map(normalizeSavedFilterEntry).filter(Boolean)
  } catch {
    return EMPTY_SAVED_FILTERS
  }
}

function readLegacyFilterStateFromSearch(search = '') {
  const params = new URLSearchParams(String(search || ''))
  const legacyFilter = String(params.get(LEGACY_FILTER_PARAM) || '')
    .trim()
    .toLowerCase()
  const pnlKey = LEGACY_PNL_FILTERS[legacyFilter]
  if (!pnlKey) return null

  const defaultState = createDefaultHoldingsFilterState()
  return normalizeHoldingsFilterState({
    ...defaultState,
    filterGroups: {
      ...defaultState.filterGroups,
      pnl: [pnlKey],
    },
  })
}

function readFilterViewState({ activePortfolioId, storageKeyV2, legacyStorageKey, search = '' }) {
  const defaultFilterState = createDefaultHoldingsFilterState()
  const sourceSearch =
    String(search || '').trim() ||
    (typeof window === 'undefined' ? '' : window.location.search || '')
  if (typeof window === 'undefined' || !window.localStorage) {
    return {
      filterState: readLegacyFilterStateFromSearch(sourceSearch) || defaultFilterState,
      searchQuery: '',
    }
  }

  const urlState = readHoldingsFilterStateFromSearch(sourceSearch, {
    activePortfolioId,
  })
  const legacyFilterState = readLegacyFilterStateFromSearch(sourceSearch)
  if (urlState.hasFilterParams) {
    return {
      filterState: legacyFilterState || normalizeHoldingsFilterState(urlState.filterState),
      searchQuery: urlState.searchQuery,
    }
  }
  if (legacyFilterState) return { filterState: legacyFilterState, searchQuery: '' }

  // eslint-disable-next-line codebase-rules/no-component-trycatch -- reason: localStorage + JSON.parse defensive (v2/legacy filter view restore · corrupt-data fallback)
  try {
    const rawV2 = storageKeyV2 ? window.localStorage.getItem(storageKeyV2) : ''
    if (rawV2) {
      return {
        filterState: normalizeHoldingsFilterState(JSON.parse(rawV2)),
        searchQuery: '',
      }
    }

    const rawLegacy = legacyStorageKey ? window.localStorage.getItem(legacyStorageKey) : ''
    if (rawLegacy) {
      return {
        filterState: normalizeHoldingsFilterState(JSON.parse(rawLegacy)),
        searchQuery: '',
      }
    }
  } catch {
    return { filterState: defaultFilterState, searchQuery: '' }
  }

  return { filterState: defaultFilterState, searchQuery: '' }
}

function resolveNextSearchParams(currentParams, nextInit) {
  if (typeof nextInit === 'function') {
    return new URLSearchParams(nextInit(new URLSearchParams(currentParams)))
  }
  if (nextInit == null) return new URLSearchParams()
  return new URLSearchParams(nextInit)
}

function HoldingsPanelChunkWithRouter(props) {
  const [searchParams, setSearchParams] = useSearchParams()
  return (
    <HoldingsPanelChunkContent
      {...props}
      searchParams={searchParams}
      setSearchParams={setSearchParams}
    />
  )
}

function HoldingsPanelChunkStandalone(props) {
  const [searchParams, setSearchParamsState] = useState(
    () => new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search || '')
  )
  const setSearchParams = useCallback((nextInit) => {
    setSearchParamsState((currentParams) => resolveNextSearchParams(currentParams, nextInit))
  }, [])

  return (
    <HoldingsPanelChunkContent
      {...props}
      searchParams={searchParams}
      setSearchParams={setSearchParams}
    />
  )
}

export default function HoldingsPanelChunk(props) {
  const inRouter = useInRouterContext()
  return inRouter ? (
    <HoldingsPanelChunkWithRouter {...props} />
  ) : (
    <HoldingsPanelChunkStandalone {...props} />
  )
}

function HoldingsPanelChunkContent({ panelProps, tableProps, searchParams, setSearchParams }) {
  const isMobile = useIsMobile()
  const activePortfolioId = String(panelProps?.activePortfolioId || '').trim()
  const tableHoldings = tableProps?.holdings
  const panelHoldings = panelProps?.holdings
  const panelHoldingDossiers = panelProps?.holdingDossiers
  const panelNewsEvents = panelProps?.newsEvents
  const panelDailyReport = panelProps?.dailyReport
  // 「本日」 numbers come from the day's quotes when they are as new as the daily report. The report
  // itself still feeds the filters.
  const quoteDay = panelProps?.quoteDay || null
  const glanceReport = quoteDay?.report || panelDailyReport
  const panelDailyReportFreshness = quoteDay ? null : panelProps?.dailyReportFreshness || null
  const panelResolvedTradingDay =
    String(
      quoteDay?.resolvedTradingDay ||
        panelProps?.resolvedTradingDay ||
        panelDailyReportFreshness?.resolvedTradingDay ||
        panelDailyReport?.date ||
        panelDailyReport?.marketDate ||
        panelDailyReport?.displayDate ||
        ''
    ).trim() || null
  const panelDailyReportIsFallback = quoteDay
    ? quoteDay.isFallback
    : Boolean(panelProps?.dailyReportIsFallback || panelDailyReportFreshness?.isFallback)
  // G3 (F3/F8): honest staleness degree for the glance as-of; null when only the legacy boolean
  // is available → the AsOfLabel keeps the canonical 前一交易日 suffix.
  const panelDailyReportTradingDayLag = panelDailyReportFreshness?.tradingDayLag ?? null
  const panelReversalConditions = panelProps?.reversalConditions
  const storageKeyV2 = activePortfolioId ? `pf-${activePortfolioId}-holdings-filters-v2` : ''
  const legacyStorageKey = activePortfolioId ? `pf-${activePortfolioId}-holdings-filters-v1` : ''
  const savedFiltersKey = activePortfolioId ? `pf-${activePortfolioId}-saved-filters-v1` : ''
  const glanceViewStorageKey = activePortfolioId
    ? isMobile
      ? `pf-${activePortfolioId}-holdings-view-mobile-v2`
      : `pf-${activePortfolioId}-holdings-view-v1`
    : ''
  const metricModeStorageKey = activePortfolioId ? `pf-${activePortfolioId}-holdings-metric-v1` : ''
  const routeSearch = searchParams.toString()
  const routeSearchWithPrefix = routeSearch ? `?${routeSearch}` : ''

  const initialViewState = useMemo(
    () =>
      readFilterViewState({
        activePortfolioId,
        storageKeyV2,
        legacyStorageKey,
        search: routeSearchWithPrefix,
      }),
    [activePortfolioId, legacyStorageKey, routeSearchWithPrefix, storageKeyV2]
  )

  const [filterState, setFilterState] = useState(() => initialViewState.filterState)
  const [searchInput, setSearchInput] = useState(() => initialViewState.searchQuery)
  const [savedFilters, setSavedFilters] = useState(() => readSavedFilters(savedFiltersKey))
  const [sortState, setSortState] = useState({
    sortBy: tableProps?.sortBy || 'pnlAbs',
    sortDir: tableProps?.sortDir || 'desc',
  })
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState(
    () => initialViewState.searchQuery
  )
  const [hydratedFilterStorageKey, setHydratedFilterStorageKey] = useState(storageKeyV2)
  const [hydratedSavedFiltersKey, setHydratedSavedFiltersKey] = useState(savedFiltersKey)
  const [glanceViewChoice, setGlanceViewChoice] = useState(
    () => readStoredChoiceState(glanceViewStorageKey, GLANCE_VIEW_VALUES).stored
  )
  const defaultGlanceViewMode = isMobile
    ? HOLDINGS_GLANCE_VIEW_MODES.LIST
    : HOLDINGS_GLANCE_VIEW_MODES.SPECTRUM
  const glanceViewMode = glanceViewChoice ?? defaultGlanceViewMode
  const [metricMode, setMetricMode] = useState(() =>
    readStoredChoice(
      metricModeStorageKey,
      GLANCE_METRIC_VALUES,
      HOLDINGS_GLANCE_METRIC_MODES.CUMULATIVE
    )
  )
  const [hydratedMetricModeStorageKey, setHydratedMetricModeStorageKey] =
    useState(metricModeStorageKey)
  const detailTriggerRefs = useRef(new Map())
  const detailFocusFallbackRef = useRef(null)
  const completionDetailTrigger = useRef(null)
  const [detailTriggerCode, setDetailTriggerCode] = useState('')
  const thesisModalReturnFocusRef = useRef(null)
  const thesisFormState = useHoldingsThesisFormState()

  useEffect(() => {
    const nextViewState = readFilterViewState({
      activePortfolioId,
      storageKeyV2,
      legacyStorageKey,
      search: routeSearchWithPrefix,
    })
    setFilterState(nextViewState.filterState)
    setSearchInput(nextViewState.searchQuery)
    setDebouncedSearchQuery(nextViewState.searchQuery)
    setHydratedFilterStorageKey(storageKeyV2)
  }, [activePortfolioId, legacyStorageKey, routeSearchWithPrefix, storageKeyV2])

  useEffect(() => {
    setSavedFilters(readSavedFilters(savedFiltersKey))
    setHydratedSavedFiltersKey(savedFiltersKey)
  }, [savedFiltersKey])

  useEffect(() => {
    const state = readStoredChoiceState(glanceViewStorageKey, GLANCE_VIEW_VALUES)
    setGlanceViewChoice(state.stored)
    if (state.migrated && state.stored) {
      writeStoredChoice(glanceViewStorageKey, state.stored, GLANCE_VIEW_VALUES)
    }
  }, [glanceViewStorageKey])

  useEffect(() => {
    setMetricMode(
      readStoredChoice(
        metricModeStorageKey,
        GLANCE_METRIC_VALUES,
        HOLDINGS_GLANCE_METRIC_MODES.CUMULATIVE
      )
    )
    setHydratedMetricModeStorageKey(metricModeStorageKey)
  }, [metricModeStorageKey])

  useEffect(() => {
    const timeoutId = window.setTimeout(
      () => setDebouncedSearchQuery(String(searchInput || '').trim()),
      SEARCH_DEBOUNCE_MS
    )
    return () => window.clearTimeout(timeoutId)
  }, [searchInput])

  const safeFilterState = useMemo(() => normalizeHoldingsFilterState(filterState), [filterState])
  const sourceHoldings = useMemo(
    () => resolveFilterSourceHoldings(tableHoldings, panelHoldings),
    [panelHoldings, tableHoldings]
  )

  const filterModel = useMemo(() => {
    const safeHoldingDossiers = Array.isArray(panelHoldingDossiers)
      ? panelHoldingDossiers
      : EMPTY_LIST
    const safeNewsEvents = Array.isArray(panelNewsEvents) ? panelNewsEvents : EMPTY_LIST

    return buildHoldingsFilterModel({
      holdings: sourceHoldings,
      holdingDossiers: safeHoldingDossiers,
      newsEvents: safeNewsEvents,
      dailyReport: glanceReport,
      reversalConditions: panelReversalConditions,
      state: safeFilterState,
      searchQuery: debouncedSearchQuery,
      metricMode,
    })
  }, [
    debouncedSearchQuery,
    glanceReport,
    metricMode,
    panelHoldingDossiers,
    panelNewsEvents,
    panelReversalConditions,
    safeFilterState,
    sourceHoldings,
  ])

  const visibleHoldings = useMemo(
    () => filterHoldingsByChipState(filterModel.rows, safeFilterState, debouncedSearchQuery),
    [debouncedSearchQuery, filterModel.rows, safeFilterState]
  )

  const activeFilterCount = useMemo(
    () => countActiveHoldingsFilters(safeFilterState) + (debouncedSearchQuery ? 1 : 0),
    [debouncedSearchQuery, safeFilterState]
  )
  const hasActiveFilters = activeFilterCount > 0

  useEffect(() => {
    if (typeof window === 'undefined' || !window.localStorage || !storageKeyV2) return
    if (hydratedFilterStorageKey !== storageKeyV2) return

    writeStorageBestEffort(storageKeyV2, JSON.stringify(serializeFilterState(safeFilterState)))
    if (legacyStorageKey) {
      writeStorageBestEffort(
        legacyStorageKey,
        JSON.stringify(buildLegacyHoldingsFilterStateMirror(safeFilterState))
      )
    }
  }, [hydratedFilterStorageKey, legacyStorageKey, safeFilterState, storageKeyV2])

  useEffect(() => {
    if (typeof window === 'undefined' || !window.localStorage || !savedFiltersKey) return
    if (hydratedSavedFiltersKey !== savedFiltersKey) return

    writeStorageBestEffort(
      savedFiltersKey,
      JSON.stringify(
        savedFilters.map((item) => ({
          id: item.id,
          name: item.name,
          filterState: stripFilterState(item.filterState),
        }))
      )
    )
  }, [hydratedSavedFiltersKey, savedFilters, savedFiltersKey])

  const handleGlanceViewModeChange = (nextMode) => {
    const normalized = STORED_CHOICE_MIGRATIONS.get(nextMode) || nextMode
    if (!GLANCE_VIEW_VALUES.has(normalized)) return
    setGlanceViewChoice(normalized)
    writeStoredChoice(glanceViewStorageKey, normalized, GLANCE_VIEW_VALUES)
  }

  useEffect(() => {
    if (hydratedMetricModeStorageKey !== metricModeStorageKey) return
    writeStoredChoice(metricModeStorageKey, metricMode, GLANCE_METRIC_VALUES)
  }, [hydratedMetricModeStorageKey, metricMode, metricModeStorageKey])

  useEffect(() => {
    const nextParams = applyHoldingsFilterStateToSearchParams(
      new URLSearchParams(searchParams),
      safeFilterState,
      debouncedSearchQuery,
      { activePortfolioId }
    )
    nextParams.delete(LEGACY_FILTER_PARAM)
    const nextSearch = nextParams.toString()
    const currentSearch = searchParams.toString()
    if (nextSearch === currentSearch) return
    setSearchParams(nextParams, { replace: true })
  }, [activePortfolioId, debouncedSearchQuery, safeFilterState, searchParams, setSearchParams])

  const updateFilterState = (updater) => {
    setFilterState((current) =>
      normalizeHoldingsFilterState(updater(normalizeHoldingsFilterState(current)))
    )
  }

  const handleIntentChange = (intentKey) => {
    updateFilterState((current) => ({
      ...current,
      intentKey,
    }))
  }

  const handleGroupToggle = (groupKey, optionKey) => {
    updateFilterState((current) => {
      const currentValues = current.filterGroups?.[groupKey] || []
      const nextValues = currentValues.includes(optionKey)
        ? currentValues.filter((value) => value !== optionKey)
        : [...currentValues, optionKey]

      return {
        ...current,
        filterGroups: {
          ...current.filterGroups,
          [groupKey]: nextValues,
        },
      }
    })
  }

  const handleIndustryToggle = (industryKey) => {
    updateFilterState((current) => {
      const currentIndustry = current.filterGroups?.sector || []
      const nextIndustry = currentIndustry.includes(industryKey) ? [] : [industryKey]

      return {
        ...current,
        intentKey: 'all',
        filterGroups: {
          ...current.filterGroups,
          sector: nextIndustry,
        },
      }
    })
  }

  const handleQuickFilterToggle = (quickKey) => {
    updateFilterState((current) => {
      const typeValues = current.filterGroups?.type || []
      const pnlValues = current.filterGroups?.pnl || []
      const aiSignalValues = current.filterGroups?.aiSignal || []
      const convictionValues = current.filterGroups?.conviction || []
      const dataStatusValues = current.filterGroups?.dataStatus || []
      const reviewValues = current.filterGroups?.review || []
      const nextFilterGroups = {
        ...current.filterGroups,
      }

      if (quickKey === 'all') {
        nextFilterGroups.type = []
        nextFilterGroups.pnl = []
        nextFilterGroups.aiSignal = []
        nextFilterGroups.conviction = []
        nextFilterGroups.dataStatus = []
        nextFilterGroups.review = []
      } else if (quickKey === 'stock') {
        nextFilterGroups.type = toggleUniqueValues(typeValues, HOLDINGS_FILTER_STOCK_TYPE_KEYS)
      } else if (quickKey === 'warrant' || quickKey === 'etf') {
        nextFilterGroups.type = toggleUniqueValues(typeValues, [quickKey])
      } else if (quickKey === 'positive' || quickKey === 'negative') {
        nextFilterGroups.pnl = toggleUniqueValues(pnlValues, [quickKey])
      } else if (quickKey === 'aiBullish' || quickKey === 'aiBearish') {
        const optionKey = quickKey === 'aiBullish' ? 'bullish' : 'bearish'
        nextFilterGroups.aiSignal = aiSignalValues.includes(optionKey) ? [] : [optionKey]
      } else if (quickKey === 'highConviction') {
        nextFilterGroups.conviction = toggleUniqueValues(convictionValues, ['high'])
      } else if (quickKey === 'dataPending') {
        nextFilterGroups.dataStatus = toggleUniqueValues(dataStatusValues, ['fallback'])
      } else if (quickKey === 'needsReview') {
        nextFilterGroups.review = toggleUniqueValues(reviewValues, ['needsReview'])
      }

      return {
        ...current,
        intentKey: 'all',
        filterGroups: nextFilterGroups,
      }
    })
  }

  const handleClearAll = () => {
    setFilterState(createDefaultHoldingsFilterState())
    setSearchInput('')
    setDebouncedSearchQuery('')
  }

  const handleApplySavedFilter = (savedFilterId) => {
    const matched = savedFilters.find((item) => item.id === savedFilterId)
    if (!matched) return
    setFilterState(normalizeHoldingsFilterState(matched.filterState))
    setSearchInput('')
    setDebouncedSearchQuery('')
  }

  const handleSaveCurrentFilter = (name) => {
    const normalizedName = String(name || '').trim()
    if (!normalizedName) return { ok: false, error: '請先命名這組篩選。' }
    if (countActiveHoldingsFilters(safeFilterState) === 0) {
      return { ok: false, error: '至少先選一個 intent 或副 chip。' }
    }

    const nextFilterState = stripFilterState(safeFilterState)
    setSavedFilters((current) => {
      const existing = current.find((item) => item.name === normalizedName)
      const nextEntry = {
        id: existing?.id || `saved-filter-${Date.now()}`,
        name: normalizedName,
        filterState: nextFilterState,
      }
      const withoutExisting = current.filter((item) => item.id !== existing?.id)
      return [nextEntry, ...withoutExisting]
    })

    return { ok: true }
  }

  const activeSavedFilterId = useMemo(
    () =>
      savedFilters.find((item) => areFilterStatesEqual(item.filterState, safeFilterState))?.id ||
      '',
    [safeFilterState, savedFilters]
  )
  const industryFilterGroup = filterModel.filterGroups.find((group) => group.key === 'sector')
  const quickFilterChips = useMemo(
    () => buildHoldingsQuickFilterChips(filterModel.rows, safeFilterState, debouncedSearchQuery),
    [debouncedSearchQuery, filterModel.rows, safeFilterState]
  )

  // 2026-06-09 v2 HOLDINGS-PAGE-SPEC §3.1 alignment: the design canvas
  // shows ONE chip rail (the six canonical quick-filter tabs) plus the
  // sort dropdown on the right — no industry pills, no primary intent
  // chips, no nine-group expansion. Production had stacked all of those
  // simultaneously, which the user explicitly flagged on the post-#403
  // re-snap ("rail 還是滿"). The dimensions behind those obsolete chip
  // surfaces remain selectable via URL params and `filterModel.rows`
  // selectors — only the chip-rail render is silenced here.
  const holdingsFilterBar = {
    activeFilterCount,
    filteredCount: visibleHoldings.length,
    totalCount: filterModel.rows.length,
    footerHandledByTable: true,
    industryChips: [],
    v3QuickChips: quickFilterChips.map((chip) => ({
      ...chip,
      onClick: () => handleQuickFilterToggle(chip.key),
    })),
    searchQuery: searchInput,
    debouncedSearchQuery,
    primaryChips: [],
    filterGroups: [],
    savedFilters,
    activeSavedFilterId,
    canSaveCurrentFilter: countActiveHoldingsFilters(safeFilterState) > 0,
    sortBy: sortState.sortBy,
    sortDir: sortState.sortDir,
    onSearchChange: setSearchInput,
    onSaveCurrentFilter: handleSaveCurrentFilter,
    onApplySavedFilter: handleApplySavedFilter,
    onClearAll: handleClearAll,
    onSortChange: (nextSortBy, nextSortDir = 'desc') =>
      setSortState({
        sortBy: nextSortBy,
        sortDir: nextSortDir,
      }),
    onSortByPnl: (direction) =>
      setSortState({
        sortBy: 'pct',
        sortDir: direction === 'asc' ? 'asc' : 'desc',
      }),
  }

  const complianceViewMode = tableProps?.viewMode || 'retail'
  const showHoldingsRows = isViewModeEnabled('showHoldingsRows', complianceViewMode)
  const isListView = glanceViewMode === HOLDINGS_GLANCE_VIEW_MODES.LIST

  // 2026-06-03 W1-A R2 (Codex hostile review §C1/C3): close any open
  // thesis modal when the panel's capability or scope flips out from
  // under it. Without this guard:
  //   - active portfolio switch saves the editor's current draft against
  //     the previous portfolio's `onUpsertThesis` (wrong storage key)
  //   - `thesisWriteEnabled` flipping to false (route-shell read-only
  //     transition) leaves a savable editor on screen for a stock the
  //     user can no longer write to
  //   - insider-compressed `complianceViewMode` change should hide every
  //     per-stock surface (drawer/list/modal) atomically
  // Skip the dirty confirmation prompt for these involuntary closes —
  // the user did not choose to dismiss the editor, the context flipped
  // out from under them, so we should not surface a confirm() dialog.
  const closeThesisFormFn = thesisFormState.close
  const thesisQuickFormCodeForGuard = thesisFormState.thesisQuickFormCode
  useEffect(() => {
    if (!thesisQuickFormCodeForGuard) return
    closeThesisFormFn({ confirmDirtyIfNeeded: false })
    // 2026-06-03 W1-A R4: react ONLY to the invalidation inputs. `thesisQuickFormCodeForGuard`
    // and `closeThesisFormFn` are read synchronously and intentionally excluded — including
    // them would make a fresh modal open retrigger the close. Keeping the disable directly
    // above the deps line (not the function body) so the lint rule attaches correctly.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ticket=W1-A reason=intentional narrow invalidation set
  }, [activePortfolioId, tableProps?.thesisWriteEnabled, complianceViewMode])
  const contentHoldings = useMemo(
    () =>
      complianceViewMode === 'insider-compressed'
        ? tableHoldings || EMPTY_LIST
        : isListView
          ? visibleHoldings
          : sourceHoldings,
    [complianceViewMode, isListView, sourceHoldings, tableHoldings, visibleHoldings]
  )
  const headerHoldings = useMemo(
    () =>
      complianceViewMode === 'insider-compressed' ? tableHoldings || EMPTY_LIST : sourceHoldings,
    [complianceViewMode, sourceHoldings, tableHoldings]
  )
  const hasUnquotedHoldings = useMemo(
    () => sourceHoldings.some((item) => isMissingPriceLike(item) || !hasDayQuote(item)),
    [sourceHoldings]
  )
  const shouldRenderGlanceView = showHoldingsRows && contentHoldings.length > 0 && !isListView
  const glanceSummary = useMemo(
    () => summarizeHoldingsGlance(headerHoldings, glanceReport, metricMode),
    [headerHoldings, metricMode, glanceReport]
  )
  const exRightsView = useMemo(
    () =>
      buildExRightsViewModel({
        holdings: headerHoldings,
        tradeLog: panelProps?.tradeLog ?? tableProps?.tradeLog ?? null,
        exRightsState: panelProps?.exRightsState ?? tableProps?.exRightsState ?? null,
        displayDate:
          panelResolvedTradingDay ||
          quoteDay?.resolvedTradingDay ||
          headerHoldings.find((row) => row?.dayQuote?.day)?.dayQuote?.day ||
          null,
        isAggregateOnly: !showHoldingsRows,
      }),
    [
      headerHoldings,
      panelProps?.tradeLog,
      panelProps?.exRightsState,
      tableProps?.tradeLog,
      tableProps?.exRightsState,
      panelResolvedTradingDay,
      quoteDay?.resolvedTradingDay,
      showHoldingsRows,
    ]
  )
  const normalizedDetailStockCode = normalizeHoldingCode(tableProps?.detailStockCode)
  useEffect(() => {
    // A later history/deeplink opening has no explicit row activation.
    if (!normalizedDetailStockCode) setDetailTriggerCode('')
  }, [normalizedDetailStockCode])
  const detailDossier = tableProps?.detailDossier || null
  const detailHiddenByFilters = Boolean(
    hasActiveFilters &&
    normalizedDetailStockCode &&
    detailDossier &&
    !visibleHoldings.some(
      (holding) => normalizeHoldingCode(holding?.code) === normalizedDetailStockCode
    )
  )
  const rawOnOpenDetail = tableProps?.onOpenDetail
  const rawOnCloseDetail = tableProps?.onCloseDetail

  const registerDetailTriggerRef = useCallback(
    (code) => (node) => {
      const normalizedCode = normalizeHoldingCode(code)
      if (!normalizedCode) return
      if (!node) {
        detailTriggerRefs.current.delete(normalizedCode)
        return
      }
      detailTriggerRefs.current.set(normalizedCode, node)
    },
    []
  )

  const handleOpenDetail = useCallback(
    (code) => {
      const normalizedCode = normalizeHoldingCode(code)
      if (!normalizedCode) return
      completionDetailTrigger.current = null
      setDetailTriggerCode(normalizedCode)
      if (typeof rawOnOpenDetail === 'function') rawOnOpenDetail(normalizedCode)
    },
    [rawOnOpenDetail]
  )

  const handleCloseDetail = useCallback(() => {
    if (typeof rawOnCloseDetail === 'function') rawOnCloseDetail()
  }, [rawOnCloseDetail])

  const openThesisFormFn = thesisFormState.open
  const openThesisModalForCode = useCallback(
    ({ code = '', holdingMaybe = null, dossierMaybe = null, sourceElement = null } = {}) => {
      const normalizedCode = normalizeHoldingCode(code || holdingMaybe?.code || dossierMaybe?.code)
      if (!normalizedCode || tableProps?.thesisWriteEnabled !== true) return false

      const resolvedHolding =
        holdingMaybe ||
        findHoldingByCode(contentHoldings, normalizedCode) ||
        findHoldingByCode(sourceHoldings, normalizedCode) ||
        findHoldingByCode(tableHoldings, normalizedCode)
      const resolvedDossier =
        dossierMaybe ||
        findDossierByCode({
          tableProps,
          panelHoldingDossiers,
          code: normalizedCode,
        })
      thesisModalReturnFocusRef.current =
        sourceElement && typeof sourceElement.focus === 'function' ? sourceElement : null

      return openThesisFormFn({
        code: normalizedCode,
        holdingMaybe: resolvedHolding,
        dossierMaybe: resolvedDossier,
      })
    },
    [
      contentHoldings,
      openThesisFormFn,
      panelHoldingDossiers,
      sourceHoldings,
      tableHoldings,
      tableProps,
    ]
  )

  const handleOpenDirectThesisEditor = useCallback(
    (payload) => {
      openThesisModalForCode(payload)
    },
    [openThesisModalForCode]
  )

  const handleOpenDetailThesisEditor = useCallback(
    (code) => {
      const normalizedCode = normalizeHoldingCode(code)
      if (!normalizedCode || tableProps?.thesisWriteEnabled !== true) return

      // 2026-06-03 W1-A R2 (Codex hostile review §C2): use the original
      // SPECTRUM/AGATE/LIST row trigger as the modal focus-return target,
      // NOT the drawer edit button. The drawer is about to be unmounted
      // by `handleCloseDetail()` below, so its focusable nodes are gone
      // by the time the modal closes. The trigger registry already
      // tracks the row that opened the drawer, so we can recover focus
      // there. `getActiveFocusableElement()` (the drawer button) is
      // kept as the last-resort fallback when no row trigger is registered.
      const drawerTrigger = detailTriggerRefs.current.get(normalizedCode) || null
      const didOpen = openThesisModalForCode({
        code: normalizedCode,
        sourceElement: drawerTrigger || getActiveFocusableElement(),
      })
      if (!didOpen) return
      handleCloseDetail()
    },
    [handleCloseDetail, openThesisModalForCode, tableProps?.thesisWriteEnabled]
  )

  const thesisQuickFormCode = thesisFormState.thesisQuickFormCode
  const thesisModalHolding = useMemo(
    () =>
      findHoldingByCode(contentHoldings, thesisQuickFormCode) ||
      findHoldingByCode(sourceHoldings, thesisQuickFormCode) ||
      findHoldingByCode(tableHoldings, thesisQuickFormCode),
    [contentHoldings, sourceHoldings, tableHoldings, thesisQuickFormCode]
  )
  const thesisModalDossier = useMemo(
    () =>
      findDossierByCode({
        tableProps,
        panelHoldingDossiers,
        code: thesisQuickFormCode,
      }),
    [panelHoldingDossiers, tableProps, thesisQuickFormCode]
  )
  const thesisModalStockName = useMemo(
    () =>
      resolveThesisModalStockName({
        holding: thesisModalHolding,
        dossier: thesisModalDossier,
        code: thesisQuickFormCode,
      }),
    [thesisModalDossier, thesisModalHolding, thesisQuickFormCode]
  )
  const saveThesisFormFn = thesisFormState.save
  const handleSaveThesisQuickForm = useCallback(() => {
    saveThesisFormFn({ onUpsertThesis: tableProps?.onUpsertThesis })
  }, [saveThesisFormFn, tableProps?.onUpsertThesis])
  const handleCloseThesisQuickForm = useCallback(() => {
    closeThesisFormFn()
  }, [closeThesisFormFn])

  const isSeedFallback = isSeedFallbackHoldings(sourceHoldings)

  return (
    <div
      data-testid="holdings-panel-with-rail"
      ref={detailFocusFallbackRef}
      tabIndex={-1}
      style={{
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr)',
        gap: isMobile ? 12 : 16,
        alignItems: 'start',
      }}
    >
      <div style={{ minWidth: 0 }}>
        <HoldingsPanel
          {...panelProps}
          dailyReport={glanceReport}
          dailyReportFreshness={panelDailyReportFreshness}
          onOpenCompletionDetail={(code, trigger) => {
            completionDetailTrigger.current = { code, trigger }
            setDetailTriggerCode(code)
            if (typeof rawOnOpenDetail === 'function') rawOnOpenDetail(code)
          }}
          viewMode={complianceViewMode}
          glanceViewMode={glanceViewMode}
          onGlanceViewModeChange={handleGlanceViewModeChange}
          metricMode={metricMode}
          onMetricModeChange={setMetricMode}
          resolvedTradingDay={panelResolvedTradingDay}
          dailyReportIsFallback={panelDailyReportIsFallback}
          exRightsView={exRightsView}
          glanceSummary={
            showHoldingsRows
              ? glanceSummary
              : {
                  headline: '組合摘要已壓縮',
                  netPnl: null,
                  totalCount: contentHoldings.length,
                }
          }
          // B-019 R2 (Codex R1 P1 #2): insider mode hides the filter
          // chip bar so a search/filter side-channel cannot infer
          // membership via aggregate count/value changes. Default
          // (non-insider) mode keeps the filter bar visible.
          holdingsFilterBar={
            complianceViewMode === 'insider-compressed' || !isListView ? null : holdingsFilterBar
          }
        >
          {shouldRenderGlanceView ? (
            <HoldingsGlanceViews
              viewMode={glanceViewMode}
              holdings={contentHoldings}
              dailyReport={glanceReport}
              metricMode={metricMode}
              resolvedTradingDay={panelResolvedTradingDay}
              isFallback={panelDailyReportIsFallback}
              fallbackLag={panelDailyReportTradingDayLag}
              allQuotesStale={Boolean(panelProps?.stopLossQuotesStale)}
              portfolioTotalValue={panelProps?.totalVal || 0}
              dossierByCode={tableProps?.dossierByCode || new Map()}
              onOpenDetail={handleOpenDetail}
              registerDetailTriggerRef={registerDetailTriggerRef}
            />
          ) : (
            <HoldingsTable
              {...tableProps}
              // B-019 R2: insider-compressed mode ALWAYS receives the
              // unfiltered set, so the aggregate panel cannot leak
              // membership/value via search/filter side-channel.
              holdings={contentHoldings}
              sortBy={sortState.sortBy}
              sortDir={sortState.sortDir}
              dailyReport={glanceReport}
              metricMode={metricMode}
              portfolioTotalValue={panelProps?.totalVal || 0}
              hasUnquotedHoldings={hasUnquotedHoldings}
              allQuotesStale={Boolean(panelProps?.stopLossQuotesStale)}
              totalHoldingsCount={filterModel.rows.length}
              hasActiveFilters={hasActiveFilters}
              onClearFilters={handleClearAll}
              onOpenDetail={handleOpenDetail}
              registerDetailTriggerRef={registerDetailTriggerRef}
              onOpenDirectThesisEditor={handleOpenDirectThesisEditor}
              exRightsView={exRightsView}
            />
          )}
        </HoldingsPanel>
        <HoldingDetailPane
          open={
            !isSeedFallback &&
            showHoldingsRows &&
            Boolean(normalizedDetailStockCode && detailDossier)
          }
          detail={detailDossier}
          portfolioTotalValue={panelProps?.totalVal || 0}
          hasUnquotedHoldings={hasUnquotedHoldings}
          onClose={handleCloseDetail}
          returnFocus={() =>
            completionDetailTrigger.current?.code === normalizedDetailStockCode
              ? completionDetailTrigger.current.trigger?.isConnected
                ? completionDetailTrigger.current.trigger
                : detailFocusFallbackRef.current
              : (detailTriggerCode && detailTriggerCode === normalizedDetailStockCode
                  ? detailTriggerRefs.current.get(detailTriggerCode)
                  : null) || detailFocusFallbackRef.current
          }
          thesisWriteEnabled={tableProps?.thesisWriteEnabled === true}
          // 2026-06-03 W1-A follow-up · pre-fix only opened the thesis
          // quick form when glanceViewMode === LIST. The default V2
          // views (SPECTRUM / AGATE) opened the drawer but the
          // editor stayed disabled because `onOpenThesisEditor === null`
          // → `canEditThesis === false` in HoldingDetailPane:1312-1314.
          // Per memory `project_route_shell_mutation_policy` (2026-06-02)
          // the thesis editor must be reachable from every glance view,
          // not just the legacy list.
          onOpenThesisEditor={handleOpenDetailThesisEditor}
          onUpdateTarget={tableProps?.onUpdateTarget}
          readOnly={Boolean(tableProps?.readOnly)}
          hiddenByFilters={detailHiddenByFilters}
          onClearFilters={handleClearAll}
          newsEvents={tableProps?.newsEvents || null}
          emptyCopy={tableProps?.emptyCopy || null}
          dailyReport={panelDailyReport}
          viewMode={complianceViewMode}
          exRightsLines={
            normalizedDetailStockCode
              ? exRightsView.detailLinesByCode.get(normalizedDetailStockCode) || null
              : null
          }
        />
        <ThesisQuickFormModal
          open={Boolean(thesisQuickFormCode)}
          code={thesisQuickFormCode}
          stockName={thesisModalStockName}
          values={thesisFormState.thesisQuickForm || {}}
          errors={thesisFormState.thesisQuickFormErrors}
          saving={thesisFormState.thesisSaving}
          hasExistingThesis={Boolean(
            thesisModalDossier?.thesis?.reason ||
            thesisModalDossier?.thesis?.statement ||
            thesisModalDossier?.thesis?.expectation ||
            thesisModalDossier?.thesis?.invalidation
          )}
          returnFocusRef={thesisModalReturnFocusRef}
          onChange={thesisFormState.change}
          onSave={handleSaveThesisQuickForm}
          onRequestClose={handleCloseThesisQuickForm}
        />
      </div>
    </div>
  )
}
