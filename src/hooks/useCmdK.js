import { useEffect, useMemo, useState } from 'react'
import { buildPortfolioTabs, CHIPS_NAV_LABEL } from '../lib/navigationTabs.js'
import { collectPortfolioStockIdentities } from '../lib/aggregateOnlyView.js'
import { filterAggregateOnlyEvents } from '../lib/eventUtils.js'
import { setPendingCmdkEventFocus } from '../lib/eventsPanelHelpers.js'
import { isSeedFallbackHoldings } from '../lib/portfolioUtils.js'
import { isViewModeEnabled } from '../lib/viewModeContract.js'
import { useIsMobile } from './useIsMobile.js'
import { getOverlayDialogs } from '../lib/overlayIsolation.js'

function isCmdKShortcut(event) {
  return (event.metaKey || event.ctrlKey) && String(event.key || '').toLowerCase() === 'k'
}

/**
 * 每個目的地的搜尋關鍵字。key 對得上 `buildPortfolioTabs()` 的 `k`，
 * label 不寫在這裡——label 由 builder 給。
 */
const PANEL_KEYWORDS = {
  dashboard: 'dashboard 看板 hero summary 首頁 holdings today pnl',
  holdings: 'holdings 持股 持倉 部位 股票',
  daily: 'daily 收盤 分析 kpi 日報',
  research: 'research 研究 報告 dossier 籌碼 money flow',
  news: 'news 新聞 情報 聚合 headline feed',
  watchlist: 'watchlist 觀察 觀察股 追蹤清單 盯',
  events: 'events 事件 追蹤 行事曆 法說 除息 財報',
  trade: 'trade 成交 上傳 匯入 交易',
  log: 'log journal diary 交易 日誌 記錄',
}

/** 不是導覽分頁、但搜尋要到得了的目的地。 */
const EXTRA_DESTINATIONS = [
  {
    key: 'overview',
    label: '後台總覽',
    keywords: 'overview all portfolios 後台 全組合 總覽 總表 指標 集中度',
    after: 'dashboard',
  },
]

/**
 * 目的地清單**從 `buildPortfolioTabs()` 導出**，不再自己抄一份。
 *
 * 抄一份的失效模式是靜默的：導覽新增一個分頁，搜尋面板到不了它，而兩邊各自
 * 看起來都正常——owner D5 把觀察股與事件追蹤還成獨立分頁之後，這份手抄清單
 * 就是第二個「忘記的地方」，而忘記它不會有任何東西變紅（Codex UI review R5）。
 *
 * label 一律取 builder 的，所以改名只要改一處。badge 不帶進來：搜尋結果不該
 * 印「持倉 · 3」，那個數字屬於導覽。
 */
const PANEL_ITEMS = (() => {
  const items = []
  for (const tab of buildPortfolioTabs()) {
    items.push({ key: tab.k, label: tab.label, keywords: PANEL_KEYWORDS[tab.k] || '' })
    for (const extra of EXTRA_DESTINATIONS) {
      if (extra.after === tab.k) {
        items.push({ key: extra.key, label: extra.label, keywords: extra.keywords })
      }
    }
  }
  return items
})()

const SOURCE_LABELS = {
  holding: '持股',
  tab: '頁面',
  event: '事件',
  command: '指令',
}

function normalize(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\s+/g, '')
}

function scoreMatch(query, haystack) {
  if (!query) return 1

  const normalizedQuery = normalize(query)
  const normalizedHaystack = normalize(haystack)
  if (!normalizedQuery || !normalizedHaystack) return 0

  if (normalizedHaystack === normalizedQuery) return 120
  if (normalizedHaystack.startsWith(normalizedQuery)) return 90
  if (normalizedHaystack.includes(normalizedQuery)) return 70

  let position = 0
  let matched = 0
  for (const char of normalizedQuery) {
    const nextIndex = normalizedHaystack.indexOf(char, position)
    if (nextIndex === -1) return 0
    matched += 1
    position = nextIndex + 1
  }

  return matched === normalizedQuery.length ? 40 - Math.min(position, 20) : 0
}

function parseEventDate(rawValue) {
  const raw = String(rawValue || '').trim()
  const matched = raw.match(/(\d{4})[/-](\d{1,2})[/-](\d{1,2})/)
  if (!matched) return null
  const value = `${matched[1]}-${matched[2].padStart(2, '0')}-${matched[3].padStart(2, '0')}T00:00:00`
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function isWithinThirtyDayWindow(date) {
  if (!(date instanceof Date)) return false
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const start = new Date(today)
  start.setDate(today.getDate() - 30)
  const end = new Date(today)
  end.setDate(today.getDate() + 30)
  return date >= start && date <= end
}

function findElementByText(root, patterns) {
  if (!root || !Array.isArray(patterns) || patterns.length === 0) return null

  const normalizedPatterns = patterns.map(normalize).filter(Boolean)
  if (normalizedPatterns.length === 0) return null

  const allElements = Array.from(root.querySelectorAll('*'))
  let bestMatch = null

  for (const element of allElements) {
    const text = normalize(element.textContent)
    if (!text) continue
    const matches = normalizedPatterns.every((pattern) => text.includes(pattern))
    if (!matches) continue

    if (!bestMatch || text.length < bestMatch.text.length) {
      bestMatch = { element, text }
    }
  }

  return bestMatch?.element || null
}

function scrollTargetIntoView(target) {
  if (!target || typeof target.scrollIntoView !== 'function') return false
  let parent = target.closest?.('details')
  while (parent) {
    parent.open = true
    parent = parent.parentElement?.closest?.('details')
  }
  target.scrollIntoView({ block: 'center', behavior: 'smooth' })
  if (typeof target.focus === 'function') {
    // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
    try {
      target.focus({ preventScroll: true })
    } catch {
      target.focus()
    }
  }
  return true
}

/**
 * @param {{
 *   headerProps?: { setTab?: (...args: any[]) => any, openOverview?: (...args: any[]) => any, [key: string]: any },
 *   panelsData?: Record<string, any> | null,
 *   panelsActions?: { holdingsTable?: { setExpandedStock?: (...args: any[]) => any, onOpenDetail?: (...args: any[]) => any, [key: string]: any }, [key: string]: any },
 *   panelRootRef?: { current: any } | null,
 * }} options
 */
export function useCmdK({
  headerProps = {},
  panelsData = null,
  panelsActions = {},
  panelRootRef = null,
}) {
  const complianceViewMode =
    panelsData?.holdingsTable?.viewMode ?? panelsData?.dashboard?.viewMode ?? 'retail'
  const showHoldingsRows = isViewModeEnabled('showHoldingsRows', complianceViewMode)
  const rawHoldings = useMemo(
    () =>
      panelsData?.holdings?.holdings ??
      panelsData?.holdingsTable?.holdings ??
      panelsData?.dashboard?.holdings ??
      [],
    [panelsData]
  )
  const holdings = useMemo(() => {
    if (!showHoldingsRows || !Array.isArray(rawHoldings) || isSeedFallbackHoldings(rawHoldings)) {
      return []
    }
    return rawHoldings
  }, [rawHoldings, showHoldingsRows])
  const rawEvents = useMemo(
    () =>
      panelsData?.events?.eventSourceEvents ??
      panelsData?.news?.newsEvents ??
      panelsData?.dashboard?.newsEvents ??
      [],
    [panelsData]
  )
  const newsEvents = useMemo(() => {
    const events = Array.isArray(rawEvents) ? rawEvents : []
    if (showHoldingsRows) return events
    return filterAggregateOnlyEvents(
      events,
      collectPortfolioStockIdentities({
        holdings: rawHoldings,
        watchlist: panelsData?.trade?.watchlist,
        tradeLog: panelsData?.log?.tradeLog,
      })
    )
  }, [panelsData, rawEvents, rawHoldings, showHoldingsRows])
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const isMobile = useIsMobile()

  const setTab = headerProps.setTab
  const openOverview = headerProps.openOverview
  const setExpandedStock = panelsActions?.holdingsTable?.setExpandedStock
  const onOpenDetail = panelsActions?.holdingsTable?.onOpenDetail

  const scheduleScroll = (resolver, attempts = 8) => {
    let remaining = attempts

    const tick = () => {
      const root = panelRootRef?.current || document.body
      const target = resolver(root)
      if (scrollTargetIntoView(target) || remaining <= 0) return
      remaining -= 1
      window.setTimeout(() => window.requestAnimationFrame(tick), 60)
    }

    window.requestAnimationFrame(tick)
  }

  const scrollToSelector = (selector) => {
    scheduleScroll((root) => root?.querySelector?.(selector) || null)
  }

  const dispatchCommand = (id, label) => {
    window.dispatchEvent(new CustomEvent('cmdk:command', { detail: { id, label } }))
  }

  const commandItems = useMemo(
    () =>
      [
        {
          key: 'recompute-kpi',
          label: '重新計算 KPI',
          subtitle: '先切到後台總覽，後續 action 先用 stub event',
          keywords: '重新計算 kpi recompute refresh metrics 後台 總覽',
        },
        {
          key: 'show-concentration',
          label: '顯示集中度',
          subtitle: '切到後台總覽並捲到集中度區塊',
          keywords: 'concentration hhi 集中度 風險 後台 總覽',
        },
        {
          key: 'open-research',
          label: `打開${CHIPS_NAV_LABEL}頁`,
          subtitle: `切到${CHIPS_NAV_LABEL}`,
          keywords: 'research 研究 報告 籌碼 money flow',
        },
        {
          key: 'open-daily',
          label: '打開收盤分析',
          subtitle: '切到收盤分析',
          keywords: 'daily 收盤 分析',
        },
        {
          key: 'open-news',
          label: '打開情報頁',
          subtitle: '切到情報',
          keywords: 'news 情報 新聞',
        },
        {
          key: 'open-events',
          label: '打開事件追蹤',
          subtitle: '切到事件追蹤',
          keywords: 'events 事件 追蹤 行事曆',
        },
        {
          key: 'open-watchlist',
          label: '打開觀察股',
          subtitle: '切到觀察股',
          keywords: 'watchlist 觀察 觀察股 追蹤清單',
        },
        {
          key: 'open-holdings',
          label: '打開持倉頁',
          subtitle: '切到持股清單',
          keywords: 'holdings 持股 持倉',
        },
      ].map((item) => ({
        id: `command:${item.key}`,
        type: 'command',
        source: SOURCE_LABELS.command,
        title: item.label,
        subtitle: item.subtitle,
        keywords: item.keywords,
        payload: { key: item.key },
      })),
    []
  )

  const allItems = useMemo(() => {
    const holdingItems = (Array.isArray(holdings) ? holdings : []).map((holding) => ({
      id: `holding:${holding.code}`,
      type: 'holding',
      source: SOURCE_LABELS.holding,
      title: `${holding.code} ${holding.name || ''}`.trim(),
      subtitle: holding.name || '未命名持股',
      keywords: `${holding.code} ${holding.name || ''} holding stock`,
      payload: {
        code: String(holding.code || '').trim(),
        name: String(holding.name || '').trim(),
      },
    }))

    const tabItems = PANEL_ITEMS.map((tab) => ({
      id: `tab:${tab.key}`,
      type: 'tab',
      source: SOURCE_LABELS.tab,
      title: tab.label,
      subtitle: `切換到${tab.label}`,
      keywords: `${tab.keywords} ${tab.label}`,
      payload: tab,
    }))

    const eventItems = (Array.isArray(newsEvents) ? newsEvents : [])
      .filter((event) => {
        if (!event || event?.recordType === 'news') return false
        if (!isWithinThirtyDayWindow(parseEventDate(event?.eventDate || event?.date))) return false
        return true
      })
      .map((event, index) => ({
        id: `event:${event.id ?? index}`,
        type: 'event',
        source: SOURCE_LABELS.event,
        title: event.label || event.title || '未命名事件',
        subtitle: [
          event.eventDate || event.date,
          showHoldingsRows && Array.isArray(event.stocks)
            ? event.stocks
                .map((stock) =>
                  stock && typeof stock === 'object'
                    ? `${stock.name || ''} ${stock.code || ''}`.trim()
                    : String(stock || '').trim()
                )
                .filter(Boolean)
                .join('、')
            : '',
        ]
          .filter(Boolean)
          .join(' · '),
        keywords: `${event.label || ''} ${event.title || ''} ${event.detail || ''} ${
          showHoldingsRows && Array.isArray(event.stocks)
            ? event.stocks
                .map((stock) =>
                  stock && typeof stock === 'object'
                    ? `${stock.name || ''} ${stock.code || ''}`.trim()
                    : String(stock || '').trim()
                )
                .join(' ')
            : ''
        }`,
        payload: {
          id: event.id ?? null,
          title: event.label || event.title || '未命名事件',
        },
      }))

    return [...holdingItems, ...tabItems, ...eventItems, ...commandItems]
  }, [commandItems, holdings, newsEvents, showHoldingsRows])

  const results = useMemo(() => {
    const trimmedQuery = query.trim()

    if (!trimmedQuery) {
      return allItems
    }

    return allItems
      .map((item) => ({
        ...item,
        matchScore: Math.max(
          scoreMatch(trimmedQuery, item.title),
          scoreMatch(trimmedQuery, item.keywords)
        ),
      }))
      .filter((item) => item.matchScore > 0)
      .sort((a, b) => b.matchScore - a.matchScore || a.title.localeCompare(b.title, 'zh-Hant'))
  }, [allItems, query])

  const resolvedActiveIndex = results.length ? Math.min(activeIndex, results.length - 1) : 0

  const closePalette = () => {
    setOpen(false)
    setQuery('')
    setActiveIndex(0)
  }

  const openPalette = () => {
    setOpen(true)
    setQuery('')
    setActiveIndex(0)
  }

  useEffect(() => {
    if (typeof window === 'undefined') return undefined

    const handleOpenRequest = () => {
      setOpen(true)
      setQuery('')
      setActiveIndex(0)
    }

    window.addEventListener('cmdk:open', handleOpenRequest)
    return () => window.removeEventListener('cmdk:open', handleOpenRequest)
  }, [])

  const togglePalette = () => {
    if (open) {
      closePalette()
      return
    }
    openPalette()
  }

  const moveSelection = (delta) => {
    if (!results.length) return
    setActiveIndex((current) => {
      const next = current + delta
      if (next < 0) return results.length - 1
      if (next >= results.length) return 0
      return next
    })
  }

  const handleQueryChange = (value) => {
    setQuery(value)
    setActiveIndex(0)
  }

  const executeItem = (item) => {
    if (!item) return

    if (item.type === 'tab') {
      closePalette()
      setPendingCmdkEventFocus(null)
      if (item.payload?.key === 'overview') {
        openOverview?.()
      } else {
        setTab?.(item.payload?.key)
      }
      return
    }

    if (item.type === 'holding') {
      closePalette()
      const code = String(item.payload?.code || '').trim()
      if (code && typeof onOpenDetail === 'function') {
        onOpenDetail(code)
      } else {
        setTab?.('holdings')
        if (code) setExpandedStock?.(code)
      }
      scheduleScroll(
        (root) =>
          findElementByText(root, [item.payload?.code, item.payload?.name].filter(Boolean)) ||
          findElementByText(root, [item.payload?.code].filter(Boolean))
      )
      return
    }

    if (item.type === 'event') {
      closePalette()
      const focusDetail = {
        id: item.payload?.id ?? null,
        title: item.payload?.title || '',
      }
      // Persist focus intent before switching tabs so EventsPanel receives it on mount
      // even when it was not mounted yet when CmdK dispatched the event.
      setPendingCmdkEventFocus(focusDetail)
      // 事件追蹤 owns its own tab since D5. Sending an event result to 情報 would
      // rebuild the very「導覽亮錯頁」the tab split removed, just from a second
      // entry point (Codex UI review).
      setTab?.('events')
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('cmdk:focus-event', { detail: focusDetail }))
      }
      scheduleScroll((root) => findElementByText(root, [item.payload?.title].filter(Boolean)))
      return
    }

    if (item.type === 'command') {
      closePalette()

      switch (item.payload?.key) {
        case 'recompute-kpi':
          openOverview?.()
          dispatchCommand('recompute-kpi', '重新計算 KPI')
          return
        case 'show-concentration':
          openOverview?.()
          dispatchCommand('show-concentration', '顯示集中度')
          scrollToSelector('[data-testid="concentration-dashboard"]')
          return
        case 'open-research':
          setTab?.('research')
          return
        case 'open-daily':
          setTab?.('daily')
          return
        case 'open-news':
          setTab?.('news')
          return
        case 'open-events':
          setTab?.('events')
          return
        case 'open-watchlist':
          setTab?.('watchlist')
          return
        case 'open-holdings':
          setTab?.('holdings')
          return
        default:
          return
      }
    }

    closePalette()
  }

  const handleGlobalKeyDown = (event) => {
    if (isCmdKShortcut(event)) {
      if (isMobile) {
        const dialogs = getOverlayDialogs()
        const top = dialogs.at(-1)
        const parent = top?.matches('.cmd-k-modal[role="dialog"][aria-label="全局搜尋"]')
          ? dialogs.at(-2)
          : top
        if (
          !parent?.matches(
            '[data-testid="holding-detail-pane-mobile"], [data-testid="holding-detail-pane-desktop"], [data-testid="information-event-drawer"]'
          )
        )
          return
      }
      event.preventDefault()
      togglePalette()
      return
    }

    if (!open) return

    if (event.key === 'Escape') {
      event.preventDefault()
      closePalette()
    }
  }

  const handleInputKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      event.preventDefault()
      closePalette()
      return
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault()
      moveSelection(1)
      return
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault()
      moveSelection(-1)
      return
    }

    if (event.key === 'Enter') {
      event.preventDefault()
      executeItem(results[resolvedActiveIndex])
    }
  }

  return {
    isMobile,
    showHoldingsRows,
    open,
    query,
    results,
    activeIndex: resolvedActiveIndex,
    setQuery: handleQueryChange,
    setActiveIndex,
    openPalette,
    closePalette,
    togglePalette,
    handleGlobalKeyDown,
    onInputKeyDown: handleInputKeyDown,
    onSelectItem: executeItem,
  }
}
