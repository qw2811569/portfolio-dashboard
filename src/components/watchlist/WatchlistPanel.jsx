// @ts-check
import { captureOverlayTrigger } from '../../lib/overlayIsolation.js'
import { createElement as h, useMemo, useState } from 'react'
import { C } from '../../theme.js'
import { Card, Button, ConfirmDialog, OperatingContextCard } from '../common'
import {
  WATCHLIST_SORT_OPTIONS,
  createWatchlistForm,
  filterWatchlistRows,
  sortWatchlistRows,
} from '../../lib/watchlistPanelHelpers.js'
import { WatchlistFocus } from './WatchlistFocus.jsx'
import { WatchlistRow } from './WatchlistRow.jsx'
import { WatchlistEditor } from './WatchlistEditor.jsx'

export { WatchlistFocus, WatchlistRow }

const inputStyle = {
  width: '100%',
  padding: '8px 8px',
  borderRadius: 8,
  border: `1px solid ${C.border}`,
  background: C.raised,
  color: C.text,
  fontSize: 12,
  boxSizing: 'border-box',
}

/**
 * Main Watchlist Panel
 */
export function WatchlistPanel({
  watchlistFocus,
  watchlistRows = [],
  expandedStock,
  setExpandedStock,
  onUpsertItem,
  handleWatchlistDelete,
  operatingContext = null,
  asOfUpdateAvailability = 'available',
}) {
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingItem, setEditingItem] = useState(null)
  const [pendingDeleteItem, setPendingDeleteItem] = useState(null)
  const [form, setForm] = useState(() => createWatchlistForm())
  const [searchQuery, setSearchQuery] = useState('')
  const [sortBy, setSortBy] = useState('entry-distance')
  const visibleRows = useMemo(
    () => sortWatchlistRows(filterWatchlistRows(watchlistRows, searchQuery), sortBy),
    [searchQuery, sortBy, watchlistRows]
  )
  const compactActions = visibleRows.length > 12

  const openAddModal = (event) => {
    captureOverlayTrigger(event?.currentTarget)
    setEditingItem(null)
    setForm(createWatchlistForm())
    setEditorOpen(true)
  }

  const openEditModal = (item) => {
    setEditingItem(item)
    setForm(createWatchlistForm(item))
    setEditorOpen(true)
  }

  const closeEditor = () => {
    setEditorOpen(false)
    setEditingItem(null)
    setForm(createWatchlistForm())
  }

  const submitEditor = () => {
    const saved = onUpsertItem?.(form, editingItem?.code || null)
    if (saved !== false) closeEditor()
  }

  const confirmDelete = () => {
    if (!pendingDeleteItem?.code) return
    handleWatchlistDelete?.(pendingDeleteItem.code)
    setPendingDeleteItem(null)
  }

  return h(
    'div',
    {
      'data-testid': 'watchlist-panel',
      onClickCapture: (event) => captureOverlayTrigger(event.target.closest('button,a,input')),
    },
    h(
      'section',
      { 'data-testid': 'watchlist-hero', style: { marginBottom: 16 } },
      h('div', { className: 'caps', style: { color: C.textMute, marginBottom: 6 } }, '觀察股'),
      h(
        'h2',
        { className: 'serif display-soft', style: { margin: 0, color: C.text } },
        '先觀察，再進場。'
      ),
      h(
        'p',
        {
          style: {
            margin: '8px 0 0',
            color: C.textSec,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 14,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1.6,
            maxWidth: 640,
          },
        },
        '看好的還沒出手，先盯住價位、觸發條件與催化劑。'
      )
    ),
    h(OperatingContextCard, { context: operatingContext }),
    h(ConfirmDialog, {
      open: Boolean(pendingDeleteItem),
      title: '刪除觀察股',
      message: pendingDeleteItem
        ? `確定要刪除「${pendingDeleteItem.name} (${pendingDeleteItem.code})」嗎？`
        : '',
      confirmLabel: '確認刪除',
      onConfirm: confirmDelete,
      onCancel: () => setPendingDeleteItem(null),
    }),
    h(WatchlistEditor, {
      open: editorOpen,
      editingItem,
      form,
      setForm,
      onClose: closeEditor,
      onSubmit: submitEditor,
      onDelete: () => setPendingDeleteItem(editingItem),
    }),

    // Focus card
    watchlistFocus &&
      h(WatchlistFocus, {
        focus: watchlistFocus,
        asOfUpdateAvailability,
      }),

    // Add button
    watchlistRows.length === 0
      ? h(
          Card,
          {
            style: { textAlign: 'center', padding: '24px 12px' },
          },
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          h('div', { style: { fontSize: 20, marginBottom: 4, opacity: 0.3 } }, '◌'),
          h(
            'div',
            {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              style: { fontSize: 12, color: C.textMute, fontWeight: 400 },
            },
            '這個組合目前沒有觀察股'
          ),
          h(
            Button,
            {
              onClick: openAddModal,
              style: {
                marginTop: 12,
                padding: '8px 16px',
                background: C.cta,
                color: C.onFill,
                border: 'none',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: C.radii.lg,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 11,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontWeight: 600,
                cursor: 'pointer',
              },
            },
            '＋ 新增觀察股'
          )
        )
      : h(
          'div',
          {
            style: {
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
              gap: 8,
              alignItems: 'end',
              marginBottom: 8,
            },
          },
          h(
            'label',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            { style: { display: 'grid', gap: 4, fontSize: 12, color: C.textMute } },
            '搜尋',
            h('input', {
              'data-testid': 'watchlist-search',
              value: searchQuery,
              onChange: (event) => setSearchQuery(event.target.value),
              placeholder: '代碼、名稱或催化劑',
              style: inputStyle,
            })
          ),
          h(
            'label',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            { style: { display: 'grid', gap: 4, fontSize: 12, color: C.textMute } },
            '排序',
            h(
              'select',
              {
                'data-testid': 'watchlist-sort',
                value: sortBy,
                onChange: (event) => setSortBy(event.target.value),
                style: inputStyle,
              },
              WATCHLIST_SORT_OPTIONS.map((option) =>
                h('option', { key: option.value, value: option.value }, option.label)
              )
            )
          ),
          h(
            Button,
            {
              onClick: openAddModal,
              style: {
                padding: '4px 12px',
                background: C.cta,
                color: C.onFill,
                border: 'none',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: C.radii.lg,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 12,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontWeight: 600,
                cursor: 'pointer',
              },
            },
            '＋ 新增觀察股'
          )
        ),

    // Watchlist rows
    watchlistRows.length > 0 &&
      visibleRows.length === 0 &&
      h(
        Card,
        {
          'data-testid': 'watchlist-filter-empty',
          style: { textAlign: 'center', padding: '18px 12px', marginBottom: 8 },
        },
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        h('div', { style: { fontSize: 12, color: C.textMute } }, '沒有符合條件的觀察股')
      ),
    visibleRows.map((row, rowIndex) => {
      const {
        item: w,
        relatedEvents: wEvents,
        hits: wHits,
        misses: wMisses,
        pendingCount,
        trackingCount,
        upside,
      } = row
      return h(WatchlistRow, {
        key: w?.code || `watchlist-${rowIndex}`,
        item: w,
        index: rowIndex,
        relatedEvents: wEvents,
        hits: wHits,
        misses: wMisses,
        pendingCount,
        trackingCount,
        upside,
        expanded: expandedStock === `w-${w?.code}`,
        onToggle: () => setExpandedStock(expandedStock === `w-${w?.code}` ? null : `w-${w?.code}`),
        onEdit: () => openEditModal(w),
        onDelete: () => setPendingDeleteItem(w),
        compactActions,
        asOfUpdateAvailability,
      })
    })
  )
}
