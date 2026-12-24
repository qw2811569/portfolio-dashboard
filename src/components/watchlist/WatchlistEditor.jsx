// @ts-check
import { useOverlayIsolation } from '../../hooks/useOverlayIsolation.js'
import { createElement as h } from 'react'
import { C } from '../../theme.js'
import { Card, Button, OverlayPortal } from '../common'
import { WATCHLIST_TONE_OPTIONS } from '../../lib/watchlistPanelHelpers.js'
import { WATCHLIST_INSTRUMENT_TYPES } from '../../lib/watchlistUtils.js'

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

export function WatchlistEditor({
  open,
  editingItem,
  form,
  setForm,
  error = '',
  onClose,
  onSubmit,
  onDelete,
}) {
  useOverlayIsolation({
    active: open,
    container: () => document.querySelector('[data-testid="watchlist-editor-card"]'),
    onEscape: onClose,
  })

  if (!open) return null

  const updateField = (key) => (event) => {
    const value = event?.target?.value ?? ''
    setForm((current) => ({ ...current, [key]: value }))
  }

  return h(
    OverlayPortal,
    {
      id: 'watchlist-editor',
      kind: 'blocking',
      'data-testid': 'watchlist-editor-overlay',
      style: {
        background: 'rgba(0, 0, 0, 0.3)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        zIndex: 1200,
      },
      onClick: (event) => {
        if (event.target === event.currentTarget) onClose()
      },
    },
    h(
      Card,
      {
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': editingItem ? '編輯觀察股' : '新增觀察股',
        className: 'watchlist-editor-card',
        'data-testid': 'watchlist-editor-card',
      },
      h(
        'div',
        {
          style: {
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: 8,
            marginBottom: 12,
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
                fontSize: 12,
                color: C.textSec,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontWeight: 700,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                letterSpacing: '0.18em',
              },
            },
            editingItem ? '編輯觀察股' : '新增觀察股'
          ),
          h(
            'div',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            { style: { fontSize: 13, color: C.text, fontWeight: 600, marginTop: 4 } },
            editingItem ? `${editingItem.name} ${editingItem.code}` : '補上待追蹤標的與觸發條件'
          )
        ),
        h(
          Button,
          {
            onClick: onClose,
            style: { padding: '4px 8px' },
          },
          '關閉'
        )
      ),
      h(
        'div',
        {
          style: {
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: 8,
          },
        },
        h(
          'label',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          { style: { display: 'grid', gap: 4, fontSize: 12, color: C.textMute } },
          '代碼',
          h('input', {
            value: form.code,
            onChange: updateField('code'),
            placeholder: '2330',
            style: inputStyle,
          })
        ),
        h(
          'label',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          { style: { display: 'grid', gap: 4, fontSize: 12, color: C.textMute } },
          '名稱',
          h('input', {
            value: form.name,
            onChange: updateField('name'),
            placeholder: '台積電',
            style: inputStyle,
          })
        ),
        h(
          'label',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          { style: { display: 'grid', gap: 4, fontSize: 12, color: C.textMute } },
          '商品類型',
          h(
            'select',
            {
              value: form.type || '',
              onChange: updateField('type'),
              'data-testid': 'watchlist-type-select',
              style: inputStyle,
            },
            h('option', { value: '' }, '未指定'),
            WATCHLIST_INSTRUMENT_TYPES.map((type) => h('option', { key: type, value: type }, type))
          )
        ),
        h(
          'label',
          // eslint-disable-next-line codebase-rules/no-style-typography -- same editor field layout
          { style: { display: 'grid', gap: 4, fontSize: 12, color: C.textMute } },
          '手動參考價',
          h('input', {
            value: form.currentPrice,
            onChange: updateField('currentPrice'),
            placeholder: '0',
            inputMode: 'decimal',
            style: inputStyle,
          })
        ),
        h(
          'label',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          { style: { display: 'grid', gap: 4, fontSize: 12, color: C.textMute } },
          '進場價',
          h('input', {
            value: form.entryPrice,
            onChange: updateField('entryPrice'),
            placeholder: '0',
            inputMode: 'decimal',
            style: inputStyle,
          })
        ),
        h(
          'label',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          { style: { display: 'grid', gap: 4, fontSize: 12, color: C.textMute } },
          '狀態',
          h('input', {
            value: form.status,
            onChange: updateField('status'),
            placeholder: '觀察中 / 追蹤中',
            style: inputStyle,
          })
        ),
        h(
          'label',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          { style: { display: 'grid', gap: 4, fontSize: 12, color: C.textMute } },
          '色彩說明',
          h(
            'select',
            {
              value: form.scKey,
              onChange: updateField('scKey'),
              'data-testid': 'watchlist-tone-select',
              style: inputStyle,
            },
            WATCHLIST_TONE_OPTIONS.map((tone) => h('option', { key: tone, value: tone }, tone))
          )
        )
      ),
      h(
        'label',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        { style: { display: 'grid', gap: 4, fontSize: 12, color: C.textMute, marginTop: 8 } },
        '催化劑',
        h('textarea', {
          value: form.catalyst,
          onChange: updateField('catalyst'),
          rows: 3,
          placeholder: '例：法說、營收回升、新產品量產',
          style: { ...inputStyle, resize: 'vertical' },
        })
      ),
      h(
        'label',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        { style: { display: 'grid', gap: 4, fontSize: 12, color: C.textMute, marginTop: 8 } },
        '補充備註',
        h('textarea', {
          value: form.note,
          onChange: updateField('note'),
          rows: 4,
          placeholder: '把進場條件、風險、驗證點記在這裡',
          style: { ...inputStyle, resize: 'vertical' },
        })
      ),
      error &&
        h(
          'div',
          {
            role: 'alert',
            'data-testid': 'watchlist-editor-error',
            className: 'text-xs',
            style: { color: C.down, marginTop: 8 },
          },
          error
        ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            justifyContent: 'flex-end',
            gap: 8,
            marginTop: 12,
            flexWrap: 'wrap',
          },
        },
        h(
          Button,
          {
            onClick: onClose,
            style: { padding: '4px 12px' },
          },
          '取消'
        ),
        editingItem &&
          h(
            Button,
            {
              onClick: onDelete,
              style: {
                padding: '4px 12px',
                borderColor: C.up,
                color: C.textSec,
                background: 'transparent',
              },
            },
            '刪除'
          ),
        h(
          Button,
          {
            variant: 'filled',
            color: 'blue',
            onClick: onSubmit,
            style: { padding: '4px 12px' },
          },
          editingItem ? '儲存變更' : '加入觀察'
        )
      )
    )
  )
}
