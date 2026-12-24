// @ts-check
import { captureOverlayTrigger } from '../../lib/overlayIsolation.js'
import { createElement as h, useMemo, useState } from 'react'
import { C } from '../../theme.js'
import {
  Card,
  Button,
  ConfirmDialog,
  ListsSyncNotice,
  OperatingContextCard,
  useListsEmptySyncOverride,
} from '../common'
import {
  WATCHLIST_SORT_OPTIONS,
  createWatchlistForm,
  filterWatchlistRows,
  sortWatchlistRows,
} from '../../lib/watchlistPanelHelpers.js'
import { LOCAL_STORAGE_FULL_MESSAGE } from '../../lib/portfolioListsLocal.js'
import {
  lookupKnownWatchlistName,
  normalizeWatchlistCode,
  validateWatchlistDraft,
} from '../../lib/watchlistUtils.js'
import { WatchlistFocus } from './WatchlistFocus.jsx'
import { WatchlistRow } from './WatchlistRow.jsx'
import { WatchlistEditor } from './WatchlistEditor.jsx'
import { isViewModeEnabled } from '../../lib/viewModeContract.js'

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
  portfolioId = '',
  watchlistFocus,
  watchlistRows = [],
  holdings = [],
  marketQuotes = null,
  stockMeta = null,
  verifyWatchlistCode = null,
  expandedStock,
  setExpandedStock,
  onUpsertItem,
  handleWatchlistDelete,
  operatingContext = null,
  asOfUpdateAvailability = 'available',
  viewMode = 'retail',
}) {
  const showHoldingsRows = isViewModeEnabled('showHoldingsRows', viewMode)
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingItem, setEditingItem] = useState(null)
  const [pendingDeleteItem, setPendingDeleteItem] = useState(null)
  const [form, setForm] = useState(() => createWatchlistForm())
  const [editorError, setEditorError] = useState('')
  const [panelError, setPanelError] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [sortBy, setSortBy] = useState('entry-distance')
  const visibleRows = useMemo(
    () => sortWatchlistRows(filterWatchlistRows(watchlistRows, searchQuery), sortBy),
    [searchQuery, sortBy, watchlistRows]
  )
  const compactActions = visibleRows.length > 12
  const suppressEmptyLabel = useListsEmptySyncOverride(portfolioId, watchlistRows.length === 0)

  const updateEditorForm = (updater) => {
    setEditorError('')
    setForm((current) => {
      const next = typeof updater === 'function' ? updater(current) : updater
      // W3: when entering a code and name is still empty, auto-fill from known names.
      if (
        next &&
        next.code !== current?.code &&
        !String(next.name || '').trim() &&
        String(next.code || '').trim()
      ) {
        const autoName = lookupKnownWatchlistName(next.code, {
          holdings,
          marketQuotes,
          stockMeta,
        })
        if (autoName) return { ...next, name: autoName }
      }
      return next
    })
  }

  const openAddModal = (event) => {
    captureOverlayTrigger(event?.currentTarget)
    setEditingItem(null)
    setForm(createWatchlistForm())
    setEditorError('')
    setPanelError('')
    setEditorOpen(true)
  }

  const openEditModal = (item) => {
    setEditingItem(item)
    setForm(createWatchlistForm(item))
    setEditorError('')
    setPanelError('')
    setEditorOpen(true)
  }

  const closeEditor = () => {
    setEditorOpen(false)
    setEditingItem(null)
    setForm(createWatchlistForm())
    setEditorError('')
  }

  const applyUpsert = (draft) => {
    const saved = onUpsertItem?.(draft, editingItem?.code || null)
    if (saved && typeof saved === 'object' && saved.ok === false) {
      if (saved.duplicate && !editingItem && saved.existingItem) {
        setEditingItem(saved.existingItem)
        setForm(createWatchlistForm(saved.existingItem))
      }
      setEditorError(saved.error || '清單裡已經有這一檔')
      return
    }
    if (saved === false) {
      setEditorError('儲存失敗，請確認代碼、名稱與價格格式是否正確')
      return
    }
    setPanelError('')
    closeEditor()
  }

  const submitEditor = () => {
    const normalizedCode = normalizeWatchlistCode(form?.code)
    // W9: reject letter-O numeric typos (e.g. `233O`, `O050`) immediately.
    const isLetterOTypo = /^(?:[0-9]+O[0-9A-Z]*|O[0-9]+)$/.test(normalizedCode)
    if (normalizedCode && isLetterOTypo) {
      setEditorError('查無此代號')
      return
    }

    const knownName = normalizedCode
      ? lookupKnownWatchlistName(normalizedCode, { holdings, marketQuotes, stockMeta })
      : ''
    const preparedForm = {
      ...form,
      code: normalizedCode,
      name: String(form?.name || '').trim() || knownName,
    }
    const validated = validateWatchlistDraft(preparedForm)
    if (!validated.ok) {
      // W9: if code is non-empty and not in local maps, ask verifier before showing missing name.
      if (
        normalizedCode &&
        !knownName &&
        !String(form?.name || '').trim() &&
        typeof verifyWatchlistCode === 'function'
      ) {
        void Promise.resolve(verifyWatchlistCode(normalizedCode))
          .then((result) => {
            if (result?.found === false) {
              setEditorError('查無此代號')
              return
            }
            if (result?.found && result?.name) {
              const resolvedDraft = { ...preparedForm, name: String(result.name).trim() }
              setForm(resolvedDraft)
              applyUpsert(resolvedDraft)
              return
            }
            setEditorError(validated.error)
          })
          .catch(() => setEditorError(validated.error))
        return
      }
      setEditorError(validated.error)
      return
    }

    // W9: when adding/renaming a code not present locally and a verifier is wired,
    // verify it exists so bogus codes don't sit permanently as「報價未取得」.
    const isNewOrRenamed = !editingItem || editingItem.code !== normalizedCode
    if (isNewOrRenamed && !knownName && typeof verifyWatchlistCode === 'function') {
      void Promise.resolve(verifyWatchlistCode(normalizedCode))
        .then((result) => {
          if (result?.found === false) {
            setEditorError('查無此代號')
            return
          }
          applyUpsert(preparedForm)
        })
        .catch(() => applyUpsert(preparedForm))
      return
    }

    applyUpsert(preparedForm)
  }

  const confirmDelete = () => {
    if (!pendingDeleteItem?.code) return
    const deletedCode = pendingDeleteItem.code
    const result = handleWatchlistDelete?.(deletedCode)
    setPendingDeleteItem(null)
    if (result && typeof result === 'object' && result.ok === false) {
      const msg = result.error || LOCAL_STORAGE_FULL_MESSAGE
      if (editorOpen) setEditorError(msg)
      else setPanelError(msg)
      return
    }
    setPanelError('')
    // W5: close the edit modal immediately if the item being edited was just deleted,
    // so a subsequent「儲存變更」click cannot re-add it.
    if (editingItem?.code === deletedCode) {
      closeEditor()
    }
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
        '還沒買、先看著的股票放這裡，記下進場價和理由。'
      ),
      h(ListsSyncNotice, {
        portfolioId,
        isListEmpty: watchlistRows.length === 0,
      }),
      panelError &&
        h(
          'div',
          {
            role: 'alert',
            'data-testid': 'watchlist-storage-error',
            className: 'text-xs',
            style: { color: C.down, marginTop: 8 },
          },
          panelError
        )
    ),
    h(OperatingContextCard, { context: operatingContext }),
    !showHoldingsRows
      ? h(
          Card,
          {
            'data-testid': 'watchlist-aggregate-only-notice',
            role: 'status',
            style: { textAlign: 'center', padding: '24px 12px', color: C.textMute },
          },
          '這個組合只看合計，不列個股觀察名單。'
        )
      : h(
          'div',
          null,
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
            setForm: updateEditorForm,
            error: editorError,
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
                !suppressEmptyLabel &&
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  h('div', { style: { fontSize: 20, marginBottom: 4, opacity: 0.3 } }, '◌'),
                !suppressEmptyLabel &&
                  h(
                    'div',
                    {
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      style: { fontSize: 12, color: C.textMute, fontWeight: 400 },
                    },
                    '還沒有觀察股'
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
              eventsChecked = false,
              hits: wHits,
              misses: wMisses,
              pendingCount,
              trackingCount,
            } = row
            return h(WatchlistRow, {
              key: w?.code || `watchlist-${rowIndex}`,
              item: w,
              index: rowIndex,
              relatedEvents: wEvents,
              eventsChecked,
              hits: wHits,
              misses: wMisses,
              pendingCount,
              trackingCount,
              expanded: expandedStock === `w-${w?.code}`,
              onToggle: () =>
                setExpandedStock(expandedStock === `w-${w?.code}` ? null : `w-${w?.code}`),
              onEdit: () => openEditModal(w),
              onDelete: () => setPendingDeleteItem(w),
              compactActions,
              asOfUpdateAvailability,
            })
          })
        )
  )
}
