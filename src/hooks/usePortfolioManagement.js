import { captureClientDiagnostic } from '../lib/runtimeLogger.js'
import { getPortfolioFallback } from '../lib/portfolioUtils.js'
import { projectPortfolioOverviewSnapshot } from './usePortfolioReadingsRuntime.js'
import { useState, useMemo, useCallback, useEffect, useRef } from 'react'
import {
  OWNER_PORTFOLIO_ID,
  OVERVIEW_VIEW_MODE,
  PORTFOLIOS_KEY,
  ACTIVE_PORTFOLIO_KEY,
  POST_CLOSE_SYNC_MINUTES,
  STATUS_MESSAGE_TIMEOUT_MS,
  VIEW_MODE_KEY,
  PORTFOLIO_STORAGE_FIELDS,
  PORTFOLIO_VIEW_MODE,
} from '../constants.js'
import { getTaipeiClock } from '../lib/datetime.js'
import {
  todayStorageDate,
  pfKey,
  save,
  applyMarketQuotesToHoldings,
  clonePortfolioNotes,
  normalizeNewsEvents,
} from '../utils.js'
import { displayPortfolioName } from '../lib/portfolioDisplay.js'
import { readDayValuation } from '../lib/dayValuation.js'
import { removePersistedTabForPortfolio } from '../lib/tabPersistence.js'
import {
  broadcastActivePortfolioSync,
  parseRealtimeStorageValue,
  subscribePortfolioRealtimeSync,
} from '../lib/portfolioRealtimeSync.js'

/**
 * Remove all data for a portfolio
 */
function removePortfolioData(pid) {
  for (const field of PORTFOLIO_STORAGE_FIELDS) {
    // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
    try {
      localStorage.removeItem(pfKey(pid, field.suffix))
    } catch {
      /* best-effort local cleanup */
    }
  }
}

function createPortfolioEditorState() {
  return {
    isOpen: false,
    mode: 'create',
    name: '',
    targetId: null,
    submitting: false,
  }
}

function createPortfolioDeleteState() {
  return {
    isOpen: false,
    targetId: null,
    submitting: false,
  }
}

/**
 * Portfolio Management Hook
 *
 * Manages portfolio state, switching, creation, renaming, and deletion.
 * Also handles overview mode toggling.
 */
/**
 * @typedef {{
 *   portfolioReadings?: any,
 *   ready?: boolean,
 *   initialPortfolios?: any[],
 *   initialActivePortfolioId?: string,
 *   initialViewMode?: string,
 *   activeHoldings?: any[],
 *   activeNewsEvents?: any[],
 *   activePortfolioNotes?: Record<string, any>,
 *   marketPriceCache?: any,
 *   marketPriceSync?: any,
 *   runtimeTaipeiClock?: { marketDate?: string, minutes?: number } | null,
 *   flushCurrentPortfolio?: (portfolioId?: string) => Promise<any>,
 *   restoreTabForPortfolio?: (portfolioId: string) => void,
 *   resetTransientUiState?: (opts?: { resetTab?: boolean }) => void,
 *   loadPortfolio?: (portfolioId: string, viewMode?: string) => Promise<any>,
 *   setSaved?: (msg: string) => void,
 *   notifySaved?: ((msg: string, timeout?: number) => void) | null,
 * }} UsePortfolioManagementOptions
 *
 * @param {UsePortfolioManagementOptions} [options]
 */
export const usePortfolioManagement = ({
  portfolioReadings = null,
  ready: _ready = false,
  initialPortfolios = [],
  initialActivePortfolioId = OWNER_PORTFOLIO_ID,
  initialViewMode = PORTFOLIO_VIEW_MODE,
  activeHoldings = [],
  activeNewsEvents = [],
  activePortfolioNotes = {},
  marketPriceCache = null,
  marketPriceSync = null,
  runtimeTaipeiClock = null,
  flushCurrentPortfolio = async () => {},
  restoreTabForPortfolio = () => {},
  resetTransientUiState = () => {},
  loadPortfolio = async () => {},
  setSaved = () => {},
  notifySaved = null,
} = {}) => {
  const [portfolios, setPortfolios] = useState(initialPortfolios)
  const [activePortfolioId, setActivePortfolioId] = useState(initialActivePortfolioId)
  const [viewMode, setViewMode] = useState(initialViewMode)
  const [portfolioSwitching, setPortfolioSwitching] = useState(false)
  const [switchingToPortfolioId, setSwitchingToPortfolioId] = useState('')
  const [showPortfolioManager, setShowPortfolioManager] = useState(false)
  const [portfolioEditorState, setPortfolioEditorState] = useState(() =>
    createPortfolioEditorState()
  )
  const [portfolioDeleteState, setPortfolioDeleteState] = useState(() =>
    createPortfolioDeleteState()
  )

  const portfolioTransitionRef = useRef({
    isHydrating: false,
    fromPid: initialActivePortfolioId,
    toPid: initialActivePortfolioId,
  })
  const pendingPortfolioIdRef = useRef('')

  const emitSaved = useCallback(
    (message, timeout = STATUS_MESSAGE_TIMEOUT_MS.DEFAULT) => {
      if (typeof notifySaved === 'function') {
        notifySaved(message, timeout)
        return
      }
      setSaved(message)
      if (timeout != null) {
        setTimeout(() => setSaved(''), timeout)
      }
    },
    [notifySaved, setSaved]
  )

  /**
   * Get snapshot of a portfolio's data
   */
  const getPortfolioSnapshot = useCallback(
    (portfolioId) => {
      const projection = projectPortfolioOverviewSnapshot(
        portfolioReadings?.byPortfolio,
        portfolioId
      )
      const useLiveState = viewMode === PORTFOLIO_VIEW_MODE && portfolioId === activePortfolioId
      const holdingsValue = useLiveState ? activeHoldings : projection.holdings
      const eventsValue = useLiveState ? activeNewsEvents : projection.newsEvents
      const notesValue = useLiveState ? activePortfolioNotes : projection.notes

      return {
        holdings: applyMarketQuotesToHoldings(
          Array.isArray(holdingsValue) ? holdingsValue : projection.holdings,
          marketPriceCache?.prices
        ),
        newsEvents: normalizeNewsEvents(
          Array.isArray(eventsValue) ? eventsValue : projection.newsEvents
        ),
        notes:
          notesValue && typeof notesValue === 'object'
            ? { ...clonePortfolioNotes(), ...notesValue }
            : clonePortfolioNotes(),
      }
    },
    [
      portfolioReadings,
      viewMode,
      activePortfolioId,
      activeHoldings,
      activeNewsEvents,
      activePortfolioNotes,
      marketPriceCache,
    ]
  )

  /**
   * Calculate portfolio summaries with metrics
   */
  const activeTaipeiClock =
    runtimeTaipeiClock && typeof runtimeTaipeiClock === 'object'
      ? runtimeTaipeiClock
      : getTaipeiClock(new Date())
  const valuationClockDay = activeTaipeiClock?.marketDate || null
  const valuationClockAfterClose =
    typeof activeTaipeiClock?.minutes === 'number'
      ? activeTaipeiClock.minutes >= POST_CLOSE_SYNC_MINUTES
      : null
  const valuationClock = useMemo(
    () =>
      valuationClockDay && valuationClockAfterClose != null
        ? {
            marketDate: valuationClockDay,
            minutes: valuationClockAfterClose ? POST_CLOSE_SYNC_MINUTES : 0,
          }
        : null,
    [valuationClockDay, valuationClockAfterClose]
  )

  const portfolioSummaries = useMemo(() => {
    if (!portfolios) return []
    return portfolios.map((portfolio) => {
      const snapshot = getPortfolioSnapshot(portfolio.id)
      const rows = snapshot.holdings
      const holdingCount = Array.isArray(rows) ? rows.length : 0
      const aggregate = readDayValuation(rows, marketPriceCache, marketPriceSync, valuationClock)
      return {
        ...portfolio,
        holdingCount,
        totalValue: aggregate.totalValue,
        totalPnl: aggregate.totalPnl,
        retPct: aggregate.totalRetPct,
        missingPriceCount: aggregate.missingPriceCount,
        unpricedHoldings: aggregate.unpricedHoldings,
        missingCostCount: aggregate.missingCostCount,
        missingCostHoldings: aggregate.missingCostHoldings,
        invalidQtyCount: aggregate.invalidQtyCount,
        invalidQtyHoldings: aggregate.invalidQtyHoldings,
        hasIncompletePnl: aggregate.hasIncompletePnl,
        hasIncompleteMetrics: aggregate.hasIncompleteMetrics,
      }
    })
  }, [portfolios, getPortfolioSnapshot, marketPriceCache, marketPriceSync, valuationClock])

  /**
   * Switch to a different portfolio
   */
  const switchPortfolio = useCallback(
    async (pid) => {
      if (!pid) return
      if (portfolioSwitching) {
        pendingPortfolioIdRef.current = pid
        return
      }

      const resolvedPortfolioId =
        String(portfolioTransitionRef.current?.toPid || '').trim() || activePortfolioId
      if (pid === resolvedPortfolioId && viewMode === PORTFOLIO_VIEW_MODE) return

      pendingPortfolioIdRef.current = ''
      setSwitchingToPortfolioId(pid)
      setPortfolioSwitching(true)
      portfolioTransitionRef.current = { isHydrating: true, fromPid: activePortfolioId, toPid: pid }

      // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
      try {
        await flushCurrentPortfolio()
        resetTransientUiState({ resetTab: pid !== activePortfolioId })
        await save(VIEW_MODE_KEY, PORTFOLIO_VIEW_MODE)
        await save(ACTIVE_PORTFOLIO_KEY, pid)
        broadcastActivePortfolioSync({ activePortfolioId: pid, viewMode: PORTFOLIO_VIEW_MODE })
        await loadPortfolio(pid, PORTFOLIO_VIEW_MODE)
        restoreTabForPortfolio(pid)
      } catch (error) {
        captureClientDiagnostic('portfolio-switch-failed', new Error('portfolio-switch-failed'), {
          errorName: error?.name ?? 'unknown',
        })
        emitSaved('❌ 組合切換失敗')
      } finally {
        portfolioTransitionRef.current = { isHydrating: false, fromPid: pid, toPid: pid }
        setSwitchingToPortfolioId('')
        setPortfolioSwitching(false)
      }
    },
    [
      activePortfolioId,
      viewMode,
      portfolioSwitching,
      flushCurrentPortfolio,
      restoreTabForPortfolio,
      resetTransientUiState,
      loadPortfolio,
      emitSaved,
    ]
  )

  useEffect(() => {
    if (portfolioSwitching) return

    const queuedPid = String(pendingPortfolioIdRef.current || '').trim()
    if (!queuedPid) return

    const resolvedPortfolioId =
      String(portfolioTransitionRef.current?.toPid || '').trim() || activePortfolioId
    if (queuedPid === resolvedPortfolioId && viewMode === PORTFOLIO_VIEW_MODE) {
      pendingPortfolioIdRef.current = ''
      return
    }

    pendingPortfolioIdRef.current = ''
    void switchPortfolio(queuedPid)
  }, [activePortfolioId, portfolioSwitching, switchPortfolio, viewMode])

  useEffect(() => {
    if (typeof window === 'undefined') return undefined

    const applyActivePortfolio = (nextPortfolioId, nextViewMode = PORTFOLIO_VIEW_MODE) => {
      const normalizedPortfolioId = String(nextPortfolioId || '').trim()
      if (!normalizedPortfolioId) return

      if (nextViewMode === OVERVIEW_VIEW_MODE) {
        setViewMode(OVERVIEW_VIEW_MODE)
        return
      }

      if (normalizedPortfolioId === activePortfolioId && viewMode === PORTFOLIO_VIEW_MODE) return
      void switchPortfolio(normalizedPortfolioId)
    }

    const unsubscribeBroadcast = subscribePortfolioRealtimeSync((payload) => {
      if (payload?.type !== 'active-portfolio') return
      applyActivePortfolio(payload.activePortfolioId, payload.viewMode)
    })

    const handleStorageEvent = (event) => {
      if (event?.key !== ACTIVE_PORTFOLIO_KEY) return
      applyActivePortfolio(parseRealtimeStorageValue(event.newValue), PORTFOLIO_VIEW_MODE)
    }

    window.addEventListener('storage', handleStorageEvent)
    return () => {
      unsubscribeBroadcast()
      window.removeEventListener('storage', handleStorageEvent)
    }
  }, [activePortfolioId, switchPortfolio, viewMode])

  /**
   * Create a new portfolio
   */
  const createPortfolio = useCallback(
    async (rawName) => {
      const name = String(rawName || '').trim()
      if (!name) return false

      const newPf = {
        id: `p-${Date.now().toString(36)}`,
        name,
        trackedStocksLocalOnly: true,
        isOwner: false,
        createdAt: todayStorageDate(),
      }
      const nextPortfolios = [...portfolios, newPf]

      setPortfolios(nextPortfolios)
      await save(PORTFOLIOS_KEY, nextPortfolios)
      await Promise.all(
        PORTFOLIO_STORAGE_FIELDS.map((field) =>
          save(pfKey(newPf.id, field.suffix), getPortfolioFallback(newPf.id, field.suffix))
        )
      )
      await switchPortfolio(newPf.id)
      emitSaved(`✅ 已新增組合「${name}」`)
      return true
    },
    [emitSaved, portfolios, switchPortfolio]
  )

  /**
   * Rename a portfolio
   */
  const renamePortfolio = useCallback(
    async (pid, rawName) => {
      const current = portfolios.find((item) => item.id === pid)
      if (!current) return false
      const name = String(rawName || '').trim()
      if (!name || name === current.name) return false

      const nextPortfolios = portfolios.map((item) => (item.id === pid ? { ...item, name } : item))
      setPortfolios(nextPortfolios)
      await save(PORTFOLIOS_KEY, nextPortfolios)
      emitSaved(`✅ 已更新組合名稱為「${name}」`)
      return true
    },
    [emitSaved, portfolios]
  )

  /**
   * Delete a portfolio
   */
  const deletePortfolio = useCallback(
    async (pid) => {
      const current = portfolios.find((item) => item.id === pid)
      if (!current || pid === OWNER_PORTFOLIO_ID) return false

      let nextPid = activePortfolioId
      setPortfolioSwitching(true)
      portfolioTransitionRef.current = {
        isHydrating: true,
        fromPid: activePortfolioId,
        toPid: activePortfolioId,
      }

      // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
      try {
        if (viewMode === PORTFOLIO_VIEW_MODE && pid === activePortfolioId) {
          await flushCurrentPortfolio(pid)
        }

        removePortfolioData(pid)
        removePersistedTabForPortfolio(pid)
        const nextPortfolios = portfolios.filter((item) => item.id !== pid)
        nextPid = nextPortfolios.some((item) => item.id === OWNER_PORTFOLIO_ID)
          ? OWNER_PORTFOLIO_ID
          : nextPortfolios[0]?.id || OWNER_PORTFOLIO_ID

        setPortfolios(nextPortfolios)
        await save(PORTFOLIOS_KEY, nextPortfolios)

        if (pid === activePortfolioId) {
          await switchPortfolio(nextPid)
        }

        emitSaved(`✅ 已刪除組合「${displayPortfolioName(current)}」`)
        return true
      } catch (error) {
        captureClientDiagnostic('portfolio-delete-failed', new Error('portfolio-delete-failed'), {
          errorName: error?.name ?? 'unknown',
        })
        emitSaved('❌ 刪除組合失敗')
        return false
      } finally {
        portfolioTransitionRef.current = { isHydrating: false, fromPid: nextPid, toPid: nextPid }
        setPortfolioSwitching(false)
      }
    },
    [portfolios, activePortfolioId, viewMode, flushCurrentPortfolio, switchPortfolio, emitSaved]
  )

  const closePortfolioEditor = useCallback(() => {
    setPortfolioEditorState(createPortfolioEditorState())
  }, [])

  const openCreatePortfolio = useCallback(() => {
    setPortfolioEditorState({
      isOpen: true,
      mode: 'create',
      name: '',
      targetId: null,
      submitting: false,
    })
  }, [])

  const openRenamePortfolio = useCallback((portfolio) => {
    if (!portfolio?.id) return
    setPortfolioEditorState({
      isOpen: true,
      mode: 'rename',
      name: displayPortfolioName(portfolio),
      targetId: portfolio.id,
      submitting: false,
    })
  }, [])

  const submitPortfolioEditor = useCallback(async () => {
    const name = String(portfolioEditorState.name || '').trim()
    if (!name || portfolioEditorState.submitting) return false

    setPortfolioEditorState((prev) => ({ ...prev, submitting: true }))
    // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
    try {
      const success =
        portfolioEditorState.mode === 'rename'
          ? await renamePortfolio(portfolioEditorState.targetId, name)
          : await createPortfolio(name)
      if (success) {
        closePortfolioEditor()
      } else {
        setPortfolioEditorState((prev) => ({ ...prev, submitting: false }))
      }
      return success
    } catch (error) {
      captureClientDiagnostic(
        'portfolio-editor-submit-failed',
        new Error('portfolio-editor-submit-failed'),
        { errorName: error?.name ?? 'unknown' }
      )
      setPortfolioEditorState((prev) => ({ ...prev, submitting: false }))
      return false
    }
  }, [
    closePortfolioEditor,
    createPortfolio,
    portfolioEditorState.mode,
    portfolioEditorState.name,
    portfolioEditorState.submitting,
    portfolioEditorState.targetId,
    renamePortfolio,
  ])

  const closePortfolioDeleteDialog = useCallback(() => {
    setPortfolioDeleteState(createPortfolioDeleteState())
  }, [])

  const openDeletePortfolio = useCallback((portfolio) => {
    if (!portfolio?.id || portfolio.id === OWNER_PORTFOLIO_ID) return
    setPortfolioDeleteState({
      isOpen: true,
      targetId: portfolio.id,
      submitting: false,
    })
  }, [])

  const submitPortfolioDelete = useCallback(async () => {
    if (!portfolioDeleteState.targetId || portfolioDeleteState.submitting) return false

    setPortfolioDeleteState((prev) => ({ ...prev, submitting: true }))
    // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
    try {
      const success = await deletePortfolio(portfolioDeleteState.targetId)
      if (success) {
        closePortfolioDeleteDialog()
      } else {
        setPortfolioDeleteState((prev) => ({ ...prev, submitting: false }))
      }
      return success
    } catch (error) {
      captureClientDiagnostic(
        'portfolio-delete-submit-failed',
        new Error('portfolio-delete-submit-failed'),
        { errorName: error?.name ?? 'unknown' }
      )
      setPortfolioDeleteState((prev) => ({ ...prev, submitting: false }))
      return false
    }
  }, [
    closePortfolioDeleteDialog,
    deletePortfolio,
    portfolioDeleteState.submitting,
    portfolioDeleteState.targetId,
  ])

  /**
   * Enter overview mode (read-only view of all portfolios)
   */
  const openOverview = useCallback(async () => {
    if (portfolioSwitching || viewMode === OVERVIEW_VIEW_MODE) return
    setPortfolioSwitching(true)
    portfolioTransitionRef.current = {
      isHydrating: true,
      fromPid: activePortfolioId,
      toPid: activePortfolioId,
    }

    try {
      await flushCurrentPortfolio()
      resetTransientUiState()
      setViewMode(OVERVIEW_VIEW_MODE)
      await save(VIEW_MODE_KEY, OVERVIEW_VIEW_MODE)
      broadcastActivePortfolioSync({
        activePortfolioId,
        viewMode: OVERVIEW_VIEW_MODE,
      })
    } finally {
      portfolioTransitionRef.current = {
        isHydrating: false,
        fromPid: activePortfolioId,
        toPid: activePortfolioId,
      }
      setPortfolioSwitching(false)
    }
  }, [
    activePortfolioId,
    flushCurrentPortfolio,
    portfolioSwitching,
    resetTransientUiState,
    viewMode,
  ])

  /**
   * Exit overview mode and return to portfolio view
   */
  const exitOverview = useCallback(async () => {
    if (portfolioSwitching || viewMode !== OVERVIEW_VIEW_MODE) return
    await switchPortfolio(activePortfolioId)
  }, [activePortfolioId, portfolioSwitching, switchPortfolio, viewMode])

  return {
    portfolios,
    setPortfolios,
    activePortfolioId,
    setActivePortfolioId,
    viewMode,
    setViewMode,
    portfolioSwitching,
    switchingToPortfolioId,
    showPortfolioManager,
    setShowPortfolioManager,
    portfolioTransitionRef,
    portfolioSummaries,
    createPortfolio,
    renamePortfolio,
    deletePortfolio,
    portfolioEditor: {
      ...portfolioEditorState,
      setName: (name) => setPortfolioEditorState((prev) => ({ ...prev, name })),
      close: closePortfolioEditor,
      submit: submitPortfolioEditor,
      openCreate: openCreatePortfolio,
      openRename: openRenamePortfolio,
      targetPortfolio:
        portfolios.find((portfolio) => portfolio.id === portfolioEditorState.targetId) || null,
    },
    portfolioDeleteDialog: {
      ...portfolioDeleteState,
      close: closePortfolioDeleteDialog,
      submit: submitPortfolioDelete,
      open: openDeletePortfolio,
      targetPortfolio:
        portfolios.find((portfolio) => portfolio.id === portfolioDeleteState.targetId) || null,
    },
    switchPortfolio,
    openOverview,
    exitOverview,
  }
}
