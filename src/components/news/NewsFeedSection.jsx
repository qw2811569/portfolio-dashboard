/**
 * @deprecated Sprint D / A8 (2026-05-11): retired surface · canonical news
 * production path is NewsPanel → CanonicalNewsSurface → InformationTimelineSection
 * / CanonicalNewsStream. This file is kept only for legacy tests; new wiring
 * must NOT depend on it. Delete after one more sprint without external refs.
 *
 * Per docs/audits/2026-05-10-news-and-holdings-drawer-audit.md Round 2 A8.
 */
// @ts-check
import { createElement as h, useEffect, useMemo, useState } from 'react'
import { C, TOKENS, alpha } from '../../theme.js'
import { useIsMobile } from '../../hooks/useIsMobile.js'
import { Card, Button, DataError, SoftStateMessage } from '../common'
import { Skeleton } from '../common/Skeleton.jsx'
import { isViewModeEnabled } from '../../lib/viewModeContract.js'
import {
  getItemId,
  normalizeSourceLabel,
  inferImpact,
  normalizeInsiderNewsItem,
  buildHoldingCodesFromKey,
  readNewsFeedRequestCache,
  createNewsFeedRequest,
  buildTrendSummary,
  buildAggregateNewsClusters,
  resolveNewsCoverageBadgeLabel,
} from '../../lib/newsPanelHelpers.js'
import {
  FILTER_DEFAULTS,
  countActiveFilters,
  buildActiveFilterSummary,
} from '../../lib/newsTimelineHelpers.js'
import { renderChip } from './NewsChip.jsx'
import { renderFilterSectionHeading } from './InformationContextBand.jsx'
import { NewsFeedCard } from './NewsFeedCard.jsx'

const lbl = {
  fontSize: 12,
  color: C.textSec,
  letterSpacing: '0.06em',
  fontWeight: 600,
  marginBottom: 4,
}

const IMPACT_COPY = {
  positive: '利多',
  negative: '利空',
  neutral: '中性',
}

/**
 * Section that fetches and displays news feed from /api/news-feed
 */
export function NewsFeedSection({
  holdingCodes = [],
  onNavigateDaily = () => {},
  viewMode = 'retail',
}) {
  const isMobile = useIsMobile()
  // B-015 R2 (Codex R1 P3 hardening): a `null` / non-array
  // `holdingCodes` would crash the legacy `[...holdingCodes].sort()`
  // before any downstream component could defend. Normalize once
  // here and use the safe value for all derived reads.
  // Wrapped in useMemo so the conditional doesn't churn downstream
  // useMemo deps on every render.
  const safeHoldingCodes = useMemo(
    () => (Array.isArray(holdingCodes) ? holdingCodes : []),
    [holdingCodes]
  )
  const codesKey = useMemo(() => [...safeHoldingCodes].sort().join(','), [safeHoldingCodes])
  const requestHoldingCodes = useMemo(() => buildHoldingCodesFromKey(codesKey), [codesKey])
  const insiderCodes = useMemo(
    () => (viewMode === 'insider-compressed' ? requestHoldingCodes : []),
    [requestHoldingCodes, viewMode]
  )

  const [items, setItems] = useState([])
  const [error, setError] = useState(null)
  const [metadata, setMetadata] = useState(null)
  const [requestNonce, setRequestNonce] = useState(0)
  const [settledRequestKey, setSettledRequestKey] = useState('')
  const requestKey = `${codesKey}:${requestNonce}`
  const [sourceFilter, setSourceFilter] = useState('全部來源')
  const [impactFilter, setImpactFilter] = useState('全部影響')
  const [tickerFilter, setTickerFilter] = useState('全部持股')
  const [isMobileFilterCollapsed, setIsMobileFilterCollapsed] = useState(true)
  const [expandedMobileNewsKey, setExpandedMobileNewsKey] = useState('')
  const [readIds, setReadIds] = useState(() => new Set())

  useEffect(() => {
    if (!codesKey) return undefined

    let active = true
    const cachedEntry = readNewsFeedRequestCache(requestKey)
    const requestEntry =
      cachedEntry && cachedEntry.status === 'pending'
        ? cachedEntry
        : cachedEntry || createNewsFeedRequest(requestKey, codesKey, requestHoldingCodes)

    const applyPayload = (payload) => {
      if (!active || !payload) return
      setError(payload.error || null)
      setMetadata(payload.metadata || null)
      const nextItems =
        viewMode === 'insider-compressed'
          ? (payload.items || []).map((item) => normalizeInsiderNewsItem(item, insiderCodes))
          : payload.items || []
      setItems(nextItems)
      setSettledRequestKey(requestKey)
    }

    if (requestEntry.status === 'resolved') {
      applyPayload(requestEntry.payload)
      return () => {
        active = false
      }
    }

    requestEntry.promise.then((payload) => {
      applyPayload(payload)
    })

    return () => {
      active = false
    }
  }, [codesKey, insiderCodes, requestHoldingCodes, requestKey, viewMode])

  const sources = useMemo(
    () => ['全部來源', ...new Set(items.map((item) => normalizeSourceLabel(item.source)))],
    [items]
  )
  const impacts = ['全部影響', '利多', '利空', '中性']
  const tickers = useMemo(
    () => [
      '全部持股',
      ...new Set(
        items.flatMap((item) =>
          (item.relatedStocks || []).map((stock) => `${stock.code} ${stock.name}`)
        )
      ),
    ],
    [items]
  )

  const filteredItems = useMemo(
    () =>
      items.filter((item) => {
        const sourceLabel = normalizeSourceLabel(item.source)
        const impactLabel = IMPACT_COPY[inferImpact(item)]
        const itemTickers = (item.relatedStocks || []).map((stock) => `${stock.code} ${stock.name}`)
        const sourceOk = sourceFilter === '全部來源' || sourceFilter === sourceLabel
        const impactOk = impactFilter === '全部影響' || impactFilter === impactLabel
        const tickerOk = tickerFilter === '全部持股' || itemTickers.includes(tickerFilter)
        return sourceOk && impactOk && tickerOk
      }),
    [impactFilter, items, sourceFilter, tickerFilter]
  )

  const mobileNewsPageKey = `${sourceFilter}:${impactFilter}:${tickerFilter}`
  const showAllMobileNews = expandedMobileNewsKey === mobileNewsPageKey
  const hiddenMobileItemCount =
    isMobile && !showAllMobileNews ? Math.max(0, filteredItems.length - 10) : 0
  const visibleItems = useMemo(
    () =>
      isMobile && !showAllMobileNews && filteredItems.length > 10
        ? filteredItems.slice(0, 10)
        : filteredItems,
    [filteredItems, isMobile, showAllMobileNews]
  )
  const visibleItemCount = visibleItems.length
  const unreadCount = visibleItems.filter(
    (item, index) => !readIds.has(getItemId(item, index))
  ).length
  const showTickerSideNotes = isViewModeEnabled('showTickerSideNotes', viewMode)
  const aggregateClusters = useMemo(() => buildAggregateNewsClusters(visibleItems), [visibleItems])
  const showFilterBody = !isMobile || !isMobileFilterCollapsed
  const activeFilterCount = countActiveFilters({ sourceFilter, impactFilter, tickerFilter })
  const hasActiveFilters = activeFilterCount > 0
  const activeFilterSummary = buildActiveFilterSummary({ sourceFilter, impactFilter, tickerFilter })
  const loading = Boolean(codesKey) && settledRequestKey !== requestKey
  const coverageBadgeLabel = resolveNewsCoverageBadgeLabel(metadata || {})

  if (loading) {
    // B-020 split A (full-sweep 2026-05-25): the loading copy lives
    // in the canonical `copyTokens` registry now. Pre-fix it was
    // an inline `'新聞脈絡整理中'` literal — one of the surfaces
    // the new SoftStateMessage primitive replaces.
    return h(
      Card,
      { style: { padding: '24px 16px' } },
      h(SoftStateMessage, { surface: 'news', state: 'loading', testId: 'news-feed-loading' }),
      h('div', { style: { marginTop: 12 } }, h(Skeleton, { variant: 'card', count: 2 }))
    )
  }

  if (items.length === 0) return null

  const handleToggleRead = (item, index) => {
    const itemId = getItemId(item, index)
    setReadIds((current) => {
      const next = new Set(current)
      if (next.has(itemId)) next.delete(itemId)
      else next.add(itemId)
      return next
    })
  }

  const handleResetFilters = () => {
    setSourceFilter(FILTER_DEFAULTS.source)
    setImpactFilter(FILTER_DEFAULTS.impact)
    setTickerFilter(FILTER_DEFAULTS.ticker)
  }

  const handleRetryNewsFeed = () => {
    setError(null)
    setRequestNonce((current) => current + 1)
  }

  const handleSourceFilterChange = (nextValue) => {
    setSourceFilter(nextValue)
  }

  const handleImpactFilterChange = (nextValue) => {
    setImpactFilter(nextValue)
  }

  const handleTickerFilterChange = (nextValue) => {
    setTickerFilter(nextValue)
  }

  const heroTitle = safeHoldingCodes.length > 0 ? '這些新聞跟你組合有關' : '今天市場在說什麼'
  const mobileResultChipStyle = {
    background: hasActiveFilters ? alpha(TOKENS.warning, '26') : alpha(TOKENS.warning, '18'),
    border: `1px solid ${hasActiveFilters ? alpha(TOKENS.warning, '36') : alpha(TOKENS.warning, '24')}`,
    color: TOKENS.ink,
  }
  const baseFilterButtonStyle = (isSelected, tone) => ({
    minWidth: 44,
    minHeight: 44,
    borderRadius: 8,
    border: `1px solid ${isSelected ? alpha(tone, '2c') : TOKENS.boneDeep}`,
    background: isSelected ? alpha(tone, '12') : alpha(TOKENS.bone, 'ed'),
    color: TOKENS.ink,
    padding: '8px 12px',
    fontSize: 11,
    fontFamily: TOKENS.fontBody,
    fontVariantNumeric: 'tabular-nums',
    cursor: 'pointer',
    transition: 'background 0.18s ease, border-color 0.18s ease, box-shadow 0.18s ease',
    boxShadow: isSelected && isMobile ? `0 0 0 1px ${alpha(tone, '14')}` : 'none',
  })
  const sideNotesBody = h(
    'div',
    {
      id: 'news-side-notes-body',
      'data-testid': 'news-side-notes-body',
      style: {
        display: 'flex',
        flexDirection: 'column',
        gap: isMobile ? 18 : 16,
      },
    },
    h(
      'div',
      { 'data-testid': 'news-filter-group-ticker' },
      renderFilterSectionHeading({
        title: showTickerSideNotes
          ? isMobile
            ? '持股篩選'
            : '依持股'
          : isMobile
            ? '組合摘要'
            : '組合摘要',
        activeValue: showTickerSideNotes ? tickerFilter : `${aggregateClusters.length} 個群組`,
        isMobile,
      }),
      showTickerSideNotes
        ? isMobile
          ? h(
              'div',
              {
                style: {
                  position: 'relative',
                },
              },
              h(
                'select',
                {
                  'data-testid': 'news-filter-ticker-select',
                  'aria-label': '依持股篩選新聞',
                  value: tickerFilter,
                  onChange: (event) => handleTickerFilterChange(event.target.value),
                  style: {
                    appearance: 'none',
                    width: '100%',
                    minHeight: 44,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    borderRadius: 12,
                    border: `1px solid ${tickerFilter !== FILTER_DEFAULTS.ticker ? alpha(TOKENS.positive, '2c') : TOKENS.boneDeep}`,
                    background: alpha(TOKENS.bone, 'f7'),
                    color: TOKENS.ink,
                    padding: '10px 40px 10px 12px',
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 12,
                    fontFamily: TOKENS.fontBody,
                    fontVariantNumeric: 'tabular-nums',
                    outline: 'none',
                  },
                },
                ...tickers.map((option) => h('option', { key: option, value: option }, option))
              ),
              h(
                'span',
                {
                  'aria-hidden': 'true',
                  style: {
                    position: 'absolute',
                    top: '50%',
                    right: 14,
                    transform: 'translateY(-50%)',
                    color: C.textSec,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 11,
                    pointerEvents: 'none',
                  },
                },
                'v'
              )
            )
          : h(
              'div',
              { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
              ...tickers.map((option) =>
                h(
                  'button',
                  {
                    key: option,
                    type: 'button',
                    className: 'ui-btn',
                    onClick: () => handleTickerFilterChange(option),
                    style: baseFilterButtonStyle(option === tickerFilter, TOKENS.positive),
                  },
                  option
                )
              )
            )
        : h(
            'div',
            {
              'data-testid': 'news-aggregate-clusters',
              style: { display: 'grid', gap: 8 },
            },
            ...aggregateClusters.map((cluster) =>
              h(
                'div',
                {
                  key: cluster,
                  style: {
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    borderRadius: 12,
                    border: `1px solid ${TOKENS.boneDeep}`,
                    borderLeft: `2px solid ${alpha(TOKENS.warning, '32')}`,
                    background: alpha(TOKENS.bone, 'ef'),
                    padding: '8px 12px',
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 11,
                    color: TOKENS.ink,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    lineHeight: 1.6,
                    fontFamily: TOKENS.fontBody,
                  },
                },
                cluster
              )
            )
          )
    ),
    h(
      'div',
      { 'data-testid': 'news-filter-group-source' },
      renderFilterSectionHeading({
        title: isMobile ? '來源篩選' : '依來源',
        activeValue: sourceFilter,
        isMobile,
      }),
      h(
        'div',
        { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
        ...sources.map((option) =>
          h(
            'button',
            {
              key: option,
              type: 'button',
              className: 'ui-btn',
              onClick: () => handleSourceFilterChange(option),
              style: baseFilterButtonStyle(option === sourceFilter, TOKENS.warning),
            },
            option
          )
        )
      )
    ),
    h(
      'div',
      { 'data-testid': 'news-filter-group-impact' },
      renderFilterSectionHeading({
        title: isMobile ? '影響篩選' : '依影響',
        activeValue: impactFilter,
        isMobile,
      }),
      h(
        'div',
        { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
        ...impacts.map((option) =>
          (() => {
            const tone =
              option === '利多'
                ? TOKENS.positive
                : option === '利空'
                  ? TOKENS.negative
                  : option === '中性'
                    ? TOKENS.charcoal
                    : TOKENS.warning

            return h(
              'button',
              {
                key: option,
                type: 'button',
                className: 'ui-btn',
                onClick: () => handleImpactFilterChange(option),
                style: baseFilterButtonStyle(option === impactFilter, tone),
              },
              option
            )
          })()
        )
      )
    ),
    h(
      'div',
      {
        style: {
          padding: isMobile ? '10px 12px' : '12px 12px',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: isMobile ? 18 : TOKENS.radii.lg,
          background: alpha(TOKENS.warning, '12'),
          border: `1px solid ${alpha(TOKENS.warning, '20')}`,
          color: TOKENS.ink,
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
            flexWrap: 'wrap',
          },
        },
        h(
          'div',
          null,
          h(
            'div',
            {
              style: {
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: isMobile ? 10 : 11,
                color: C.textSec,
                marginBottom: isMobile ? 2 : 4,
              },
            },
            '閱讀狀態'
          ),
          isMobile &&
            h(
              'div',
              {
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 11,
                  color: TOKENS.charcoal,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  lineHeight: 1.6,
                },
              },
              unreadCount > 0 ? '先標已看，再交給收盤分析。' : '這輪都已經標記已看。'
            )
        ),
        renderChip(`未讀 ${unreadCount} 則`, {
          background: alpha(TOKENS.warning, '18'),
          color: TOKENS.ink,
          border: `1px solid ${alpha(TOKENS.warning, '28')}`,
        })
      )
    ),
    h(
      'div',
      {
        style: {
          padding: isMobile ? '10px 12px' : '12px',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: isMobile ? 18 : TOKENS.radii.lg,
          background: alpha(TOKENS.positive, '10'),
          border: `1px solid ${alpha(TOKENS.positive, '22')}`,
        },
      },
      h(
        'div',
        {
          style: {
            marginBottom: 8,
          },
        },
        renderChip(isMobile ? '今日摘要' : '今日趨勢摘要', {
          background: alpha(TOKENS.positive, '18'),
          border: `1px solid ${alpha(TOKENS.positive, '24')}`,
          color: TOKENS.ink,
        })
      ),
      h(
        'div',
        {
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: isMobile ? 12 : 14,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1.7,
            color: TOKENS.ink,
            fontFamily: TOKENS.fontBody,
          },
        },
        buildTrendSummary(visibleItems)
      )
    )
  )

  const sideNotesCard = h(
    'div',
    null,
    h(
      Card,
      {
        'data-testid': 'news-side-notes',
        style: {
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: 12,
          padding: '16px 16px 16px',
          border: `1px solid ${TOKENS.boneDeep}`,
          background: alpha(TOKENS.bone, 'f5'),
          position: isMobile ? 'static' : 'sticky',
          top: isMobile ? 'auto' : 16,
        },
      },
      isMobile
        ? h(
            'div',
            {
              style: {
                display: 'grid',
                gap: 10,
                marginBottom: showFilterBody ? 12 : 0,
              },
            },
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: 12,
                  flexWrap: 'wrap',
                },
              },
              h(
                'div',
                {
                  style: {
                    display: 'grid',
                    gap: 6,
                    flex: 1,
                    minWidth: 0,
                  },
                },
                h('div', { style: { ...lbl, color: C.textSec, marginBottom: 0 } }, '篩選與側欄'),
                h(
                  'div',
                  {
                    style: {
                      display: 'flex',
                      gap: 8,
                      flexWrap: 'wrap',
                      alignItems: 'center',
                    },
                  },
                  renderChip(`${visibleItemCount} 則`, mobileResultChipStyle),
                  renderChip(hasActiveFilters ? `${activeFilterCount} 個篩選中` : '預設狀態', {
                    background: hasActiveFilters
                      ? alpha(TOKENS.positive, '12')
                      : alpha(TOKENS.bone, 'f0'),
                    border: `1px solid ${hasActiveFilters ? alpha(TOKENS.positive, '24') : TOKENS.boneDeep}`,
                    color: hasActiveFilters ? TOKENS.ink : TOKENS.charcoal,
                  })
                ),
                h(
                  'div',
                  {
                    'data-testid': 'news-filter-summary',
                    style: {
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      fontSize: 11,
                      color: TOKENS.charcoal,
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      lineHeight: 1.6,
                      fontFamily: TOKENS.fontBody,
                    },
                  },
                  activeFilterSummary
                )
              ),
              h(
                'div',
                {
                  style: {
                    display: 'flex',
                    gap: 8,
                    flexWrap: 'wrap',
                    justifyContent: 'flex-end',
                  },
                },
                showFilterBody &&
                  h(
                    Button,
                    {
                      type: 'button',
                      size: 'xs',
                      disabled: !hasActiveFilters,
                      onClick: handleResetFilters,
                      style: {
                        textTransform: 'none',
                      },
                    },
                    '全部清除'
                  ),
                h(
                  Button,
                  {
                    'data-testid': 'news-filter-toggle',
                    type: 'button',
                    size: 'xs',
                    'aria-expanded': showFilterBody,
                    'aria-controls': 'news-side-notes-body',
                    onClick: () => setIsMobileFilterCollapsed((collapsed) => !collapsed),
                    style: {
                      textTransform: 'none',
                      background: hasActiveFilters
                        ? alpha(TOKENS.warning, '18')
                        : alpha(TOKENS.bone, 'ef'),
                      border: `1px solid ${hasActiveFilters ? alpha(TOKENS.warning, '32') : TOKENS.boneDeep}`,
                      color: TOKENS.ink,
                    },
                  },
                  h(
                    'span',
                    {
                      style: {
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                      },
                    },
                    h('span', null, showFilterBody ? '收起篩選' : '看篩選'),
                    h(
                      'span',
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      { 'aria-hidden': 'true', style: { fontSize: 11, color: C.textSec } },
                      showFilterBody ? '^' : 'v'
                    )
                  )
                )
              )
            )
          )
        : h('div', { style: { ...lbl, color: C.textSec, marginBottom: 8 } }, '篩選與側欄'),
      showFilterBody ? sideNotesBody : null
    )
  )

  return h(
    'div',
    {
      'data-testid': 'news-layout',
      style: {
        display: 'grid',
        gridTemplateColumns: isMobile ? 'minmax(0, 1fr)' : 'minmax(0, 1.9fr) minmax(280px, 0.9fr)',
        gap: 16,
        alignItems: 'start',
      },
    },
    h(
      'div',
      null,
      error &&
        h(DataError, {
          status: error.status,
          resource: 'news',
          onRetry: handleRetryNewsFeed,
          style: { marginBottom: 12 },
        }),
      h(
        Card,
        {
          style: {
            marginBottom: 16,
            padding: isMobile ? '20px 18px' : '24px 24px',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 12,
            border: `1px solid ${C.border}`,
            background: alpha(C.raised, 'fa'),
            position: 'relative',
            overflow: 'hidden',
          },
        },
        h('div', {
          style: {
            position: 'absolute',
            inset: 0,
            background: alpha(TOKENS.charcoal, '04'),
            opacity: 0.38,
            pointerEvents: 'none',
          },
        }),
        h(
          'div',
          {
            'data-testid': 'news-hero-grid',
            style: {
              position: 'relative',
              display: 'grid',
              gridTemplateColumns: isMobile ? 'minmax(0, 1fr)' : 'minmax(0, 1fr) auto',
              gap: isMobile ? 12 : 16,
              alignItems: isMobile ? 'start' : 'end',
            },
          },
          h(
            'div',
            null,
            h('div', { style: { ...lbl, color: C.textSec, marginBottom: 8 } }, '新聞脈絡'),
            h(
              'div',
              {
                'data-testid': 'news-hero-title',
                style: {
                  fontFamily: TOKENS.fontSection,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: isMobile ? 'clamp(20px, 5vw, 28px)' : 52,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  lineHeight: 1.04,
                  color: TOKENS.ink,
                  maxWidth: isMobile ? '100%' : 520,
                },
              },
              heroTitle
            ),
            h(
              'div',
              {
                style: {
                  marginTop: 12,
                  maxWidth: 520,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 14,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  lineHeight: 1.7,
                  color: TOKENS.charcoal,
                  fontFamily: TOKENS.fontBody,
                },
              },
              'Google 新聞與 FinMind 新聞會先進來，先標已看、先整理重點，再交給收盤分析，不在這頁直接升格成事件。'
            ),
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  gap: 8,
                  flexWrap: 'wrap',
                  marginTop: 16,
                },
              },
              renderChip(`${visibleItemCount} 則相關新聞`, {
                ...(isMobile
                  ? mobileResultChipStyle
                  : {
                      background: alpha(TOKENS.warning, '18'),
                      border: `1px solid ${alpha(TOKENS.warning, '24')}`,
                      color: TOKENS.ink,
                    }),
              }),
              renderChip(`持股範圍：${safeHoldingCodes.length || '自動'} 檔`, {
                background: alpha(C.surface, 'f0'),
                border: `1px solid ${C.border}`,
                color: C.textSec,
              }),
              coverageBadgeLabel &&
                renderChip(coverageBadgeLabel, {
                  background: alpha(TOKENS.warning, '12'),
                  border: `1px solid ${alpha(TOKENS.warning, '24')}`,
                  color: TOKENS.charcoal,
                }),
              isMobile &&
                renderChip(`今日 ${visibleItemCount} 則`, {
                  background: alpha(TOKENS.charcoal, '06'),
                  border: `1px solid ${TOKENS.boneDeep}`,
                  color: C.textSec,
                }),
              isMobile &&
                renderChip(`未讀 ${unreadCount} 則`, {
                  background: alpha(TOKENS.warning, '12'),
                  border: `1px solid ${alpha(TOKENS.warning, '20')}`,
                  color: TOKENS.ink,
                })
            )
          ),
          !isMobile &&
            h(
              'div',
              {
                style: {
                  textAlign: 'right',
                  minWidth: 120,
                },
              },
              h(
                'div',
                {
                  style: {
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 14,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    letterSpacing: '0.12em',
                    textTransform: 'uppercase',
                    color: C.textSec,
                    fontFamily: TOKENS.fontCaption,
                    fontVariantNumeric: 'tabular-nums',
                    marginBottom: 4,
                  },
                },
                '今日'
              ),
              h(
                'div',
                {
                  style: {
                    fontFamily: TOKENS.fontSection,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 56,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    lineHeight: 1,
                    color: TOKENS.ink,
                    fontVariantNumeric: 'tabular-nums',
                  },
                },
                visibleItemCount
              ),
              h(
                'div',
                {
                  style: {
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 12,
                    color: TOKENS.charcoal,
                    fontFamily: TOKENS.fontBody,
                  },
                },
                '目前相關新聞'
              )
            )
        )
      ),
      isMobile && sideNotesCard,
      h(
        Card,
        {
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 12,
            padding: '0 24px',
            border: `1px solid ${TOKENS.boneDeep}`,
            background: alpha(TOKENS.bone, 'f7'),
            overflow: 'hidden',
          },
        },
        visibleItems.map((item, i) =>
          h(NewsFeedCard, {
            key: getItemId(item, i),
            item,
            isRead: readIds.has(getItemId(item, i)),
            isLast: i === visibleItems.length - 1,
            isMobile,
            onToggleRead: () => handleToggleRead(item, i),
            onNavigateDaily,
            // B-015 (full-sweep 2026-05-25): thread holdingCodes
            // into the card so its priority-tier classifier can
            // mark holding-relevant items with strong visual
            // weight + dim noise items. R2: use the normalized
            // `safeHoldingCodes` so non-array callers cannot leak.
            holdingCodes: safeHoldingCodes,
          })
        )
      ),
      isMobile &&
        hiddenMobileItemCount > 0 &&
        h(
          'div',
          {
            style: {
              display: 'flex',
              justifyContent: 'center',
              marginTop: 12,
            },
          },
          h(
            Button,
            {
              type: 'button',
              onClick: () => setExpandedMobileNewsKey(mobileNewsPageKey),
              style: {
                minHeight: 44,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 8,
                border: `1px solid ${TOKENS.boneDeep}`,
                background: alpha(TOKENS.bone, 'ef'),
                color: TOKENS.ink,
                textTransform: 'none',
              },
            },
            `展開更多 ${hiddenMobileItemCount} 則`
          )
        )
    ),
    !isMobile &&
      h(
        'div',
        null,
        h(
          Card,
          {
            'data-testid': 'news-side-notes',
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 12,
              padding: '16px 16px 16px',
              border: `1px solid ${TOKENS.boneDeep}`,
              background: alpha(TOKENS.bone, 'f5'),
              position: isMobile ? 'static' : 'sticky',
              top: isMobile ? 'auto' : 16,
            },
          },
          isMobile
            ? h(
                'div',
                {
                  style: {
                    display: 'grid',
                    gap: 10,
                    marginBottom: showFilterBody ? 12 : 0,
                  },
                },
                h(
                  'div',
                  {
                    style: {
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'flex-start',
                      gap: 12,
                      flexWrap: 'wrap',
                    },
                  },
                  h(
                    'div',
                    {
                      style: {
                        display: 'grid',
                        gap: 6,
                        flex: 1,
                        minWidth: 0,
                      },
                    },
                    h(
                      'div',
                      { style: { ...lbl, color: C.textSec, marginBottom: 0 } },
                      '篩選與側欄'
                    ),
                    h(
                      'div',
                      {
                        style: {
                          display: 'flex',
                          gap: 8,
                          flexWrap: 'wrap',
                          alignItems: 'center',
                        },
                      },
                      renderChip(`${visibleItemCount} 則`, mobileResultChipStyle),
                      renderChip(hasActiveFilters ? `${activeFilterCount} 個篩選中` : '預設狀態', {
                        background: hasActiveFilters
                          ? alpha(TOKENS.positive, '12')
                          : alpha(TOKENS.bone, 'f0'),
                        border: `1px solid ${hasActiveFilters ? alpha(TOKENS.positive, '24') : TOKENS.boneDeep}`,
                        color: hasActiveFilters ? TOKENS.ink : TOKENS.charcoal,
                      })
                    ),
                    h(
                      'div',
                      {
                        'data-testid': 'news-filter-summary',
                        style: {
                          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                          fontSize: 11,
                          color: TOKENS.charcoal,
                          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                          lineHeight: 1.6,
                          fontFamily: TOKENS.fontBody,
                        },
                      },
                      activeFilterSummary
                    )
                  ),
                  h(
                    'div',
                    {
                      style: {
                        display: 'flex',
                        gap: 8,
                        flexWrap: 'wrap',
                        justifyContent: 'flex-end',
                      },
                    },
                    showFilterBody &&
                      h(
                        Button,
                        {
                          type: 'button',
                          size: 'xs',
                          disabled: !hasActiveFilters,
                          onClick: handleResetFilters,
                          style: {
                            textTransform: 'none',
                          },
                        },
                        '全部清除'
                      ),
                    h(
                      Button,
                      {
                        'data-testid': 'news-filter-toggle',
                        type: 'button',
                        size: 'xs',
                        'aria-expanded': showFilterBody,
                        'aria-controls': 'news-side-notes-body',
                        onClick: () => setIsMobileFilterCollapsed((collapsed) => !collapsed),
                        style: {
                          textTransform: 'none',
                          background: hasActiveFilters
                            ? alpha(TOKENS.warning, '18')
                            : alpha(TOKENS.bone, 'ef'),
                          border: `1px solid ${hasActiveFilters ? alpha(TOKENS.warning, '32') : TOKENS.boneDeep}`,
                          color: TOKENS.ink,
                        },
                      },
                      h(
                        'span',
                        {
                          style: {
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                          },
                        },
                        h('span', null, showFilterBody ? '收起篩選' : '看篩選'),
                        h(
                          'span',
                          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                          { 'aria-hidden': 'true', style: { fontSize: 11, color: C.textSec } },
                          showFilterBody ? '^' : 'v'
                        )
                      )
                    )
                  )
                )
              )
            : h('div', { style: { ...lbl, color: C.textSec, marginBottom: 8 } }, '篩選與側欄'),
          showFilterBody ? sideNotesBody : null
        )
      )
  )
}
