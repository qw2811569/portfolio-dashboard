// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { isFixedMarketNote, isSafeHttpUrl } from '../../lib/fixedMarketNote.js'

/**
 * Pure presentational renderer for fixed-format market note blocks.
 * Shared by morning notes and closing analysis notes.
 *
 * Uses `createElement as h` per repo conventions and keeps typography in CSS classes.
 *
 * @param {{
 *   note: any,
 *   viewMode?: string,
 *   testId?: string,
 * }} props
 */
export function FixedMarketNoteBlocks({
  note,
  viewMode = 'retail',
  testId = 'fixed-market-note-blocks',
}) {
  if (!isFixedMarketNote(note)) return null
  const isInsider = viewMode === 'insider-compressed' || note.complianceMode === 'insider'

  const renderCellContent = (cell) => {
    if (cell && typeof cell === 'object' && 'emphasis' in cell) {
      return h(
        'span',
        null,
        h('strong', { className: 'fixed-note-emphasis' }, cell.emphasis),
        cell.text ? ` ${cell.text}` : null
      )
    }
    return String(cell ?? '')
  }

  const renderBlock = (block) => {
    if (!block || typeof block !== 'object') return null

    if (block.type === 'summary') {
      return h(
        'p',
        {
          key: block.id,
          'data-testid': `${testId}-${block.id}`,
          className: 'fixed-note-summary',
          style: { color: C.text },
        },
        block.text
      )
    }

    if (block.type === 'stats') {
      const items = Array.isArray(block.items) ? block.items : []
      return h(
        'div',
        {
          key: block.id,
          'data-testid': `${testId}-${block.id}`,
          className: 'fixed-note-stats',
        },
        items.map((item) => {
          const valueColor =
            item.tone === 'positive' ? C.cta : item.tone === 'negative' ? C.down : C.text
          return h(
            'div',
            {
              key: item.key || item.label,
              className: 'fixed-note-stat-card',
              style: {
                borderColor: alpha(C.ink, '14'),
                background: C.boneSoft || 'var(--bone-soft)',
              },
            },
            h(
              'div',
              { className: 'fixed-note-stat-label', style: { color: C.textMute } },
              item.label
            ),
            h(
              'div',
              {
                className: 'num fixed-note-stat-value',
                style: { color: valueColor },
              },
              item.value
            ),
            item.note
              ? h(
                  'div',
                  { className: 'num fixed-note-stat-note', style: { color: C.textSec } },
                  item.note
                )
              : null
          )
        })
      )
    }

    if (block.type === 'callout') {
      const isWarn = block.tone === 'warn'
      return h(
        'div',
        {
          key: block.id,
          'data-testid': `${testId}-${block.id}`,
          role: 'note',
          className: 'fixed-note-callout',
          style: {
            borderLeftColor: isWarn ? C.ctaSoft : alpha(C.ink, '40'),
            background: isWarn ? C.amberBg || alpha(C.ctaSoft, '14') : alpha(C.ink, '06'),
            color: C.text,
          },
        },
        h('div', { className: 'fixed-note-callout-title' }, block.title),
        h('p', { className: 'fixed-note-callout-text', style: { color: C.textSec } }, block.text)
      )
    }

    if (block.type === 'notice') {
      return h(
        'section',
        {
          key: block.id,
          'data-testid': `${testId}-${block.id}`,
          className: 'fixed-note-section',
        },
        h('h3', { className: 'fixed-note-heading', style: { color: C.textSec } }, block.title),
        h('p', { className: 'fixed-note-empty', style: { color: C.textMute } }, block.text)
      )
    }

    if (block.type === 'table') {
      if (isInsider) {
        return h(
          'section',
          {
            key: block.id,
            'data-testid': `${testId}-${block.id}`,
            className: 'fixed-note-section',
          },
          h('h3', { className: 'fixed-note-heading', style: { color: C.textSec } }, block.title),
          h(
            'p',
            { className: 'fixed-note-empty', style: { color: C.textMute } },
            '這個組合只看合計，不列個股明細。'
          )
        )
      }
      const columns = Array.isArray(block.columns) ? block.columns : []
      const rows = Array.isArray(block.rows) ? block.rows : []
      return h(
        'section',
        {
          key: block.id,
          'data-testid': `${testId}-${block.id}`,
          className: 'fixed-note-section',
        },
        h('h3', { className: 'fixed-note-heading', style: { color: C.textSec } }, block.title),
        rows.length === 0
          ? h(
              'p',
              { className: 'fixed-note-empty', style: { color: C.textMute } },
              block.emptyText || '沒有。'
            )
          : h(
              'div',
              { className: 'fixed-note-table-wrap' },
              h(
                'table',
                {
                  className:
                    columns.length > 0
                      ? `fixed-note-table is-cols-${columns.length}`
                      : 'fixed-note-table',
                },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    columns.map((col, idx) => {
                      const label = typeof col === 'string' ? col : col.label
                      const align =
                        typeof col === 'object' && col.align === 'right' ? 'right' : 'left'
                      return h(
                        'th',
                        {
                          key: `${label}-${idx}`,
                          className: align === 'right' ? 'is-right' : undefined,
                          style: { color: C.textMute, borderBottomColor: alpha(C.ink, '18') },
                        },
                        label
                      )
                    })
                  )
                ),
                h(
                  'tbody',
                  null,
                  rows.map((row, rowIdx) =>
                    h(
                      'tr',
                      { key: rowIdx },
                      (Array.isArray(row) ? row : []).map((cell, cellIdx) => {
                        const col = columns[cellIdx]
                        const align =
                          col && typeof col === 'object' && col.align === 'right' ? 'right' : 'left'
                        return h(
                          'td',
                          {
                            key: cellIdx,
                            className: align === 'right' ? 'num is-right' : undefined,
                            style: { color: C.text, borderBottomColor: alpha(C.ink, '10') },
                          },
                          renderCellContent(cell)
                        )
                      })
                    )
                  )
                )
              )
            )
      )
    }

    if (block.type === 'links') {
      if (isInsider) {
        return h(
          'section',
          {
            key: block.id,
            'data-testid': `${testId}-${block.id}`,
            className: 'fixed-note-section',
          },
          h('h3', { className: 'fixed-note-heading', style: { color: C.textSec } }, block.title),
          h(
            'p',
            { className: 'fixed-note-empty', style: { color: C.textMute } },
            '這個組合只看合計，不列個股新聞。'
          )
        )
      }
      const items = Array.isArray(block.items) ? block.items : []
      return h(
        'section',
        {
          key: block.id,
          'data-testid': `${testId}-${block.id}`,
          className: 'fixed-note-section',
        },
        h('h3', { className: 'fixed-note-heading', style: { color: C.textSec } }, block.title),
        items.length === 0
          ? h(
              'p',
              { className: 'fixed-note-empty', style: { color: C.textMute } },
              block.emptyText || '沒有。'
            )
          : h(
              'ul',
              { className: 'fixed-note-list' },
              items.map((item, idx) =>
                h(
                  'li',
                  { key: `${item.code || idx}-${idx}`, style: { color: C.text } },
                  item.stockName ? `${item.stockName}：` : null,
                  isSafeHttpUrl(item.url)
                    ? h(
                        'a',
                        {
                          href: item.url,
                          target: '_blank',
                          rel: 'noopener noreferrer',
                          className: 'fixed-note-link',
                          style: { color: C.text },
                        },
                        item.title
                      )
                    : item.title,
                  item.source
                    ? h('span', { style: { color: C.textMute } }, `（${item.source}）`)
                    : null
                )
              )
            )
      )
    }

    if (block.type === 'list') {
      const items = Array.isArray(block.items) ? block.items : []
      return h(
        'section',
        {
          key: block.id,
          'data-testid': `${testId}-${block.id}`,
          className: 'fixed-note-section',
        },
        h('h3', { className: 'fixed-note-heading', style: { color: C.textSec } }, block.title),
        items.length === 0
          ? h(
              'p',
              { className: 'fixed-note-empty', style: { color: C.textMute } },
              block.emptyText || '沒有。'
            )
          : h(
              'ul',
              { className: 'fixed-note-list' },
              items.map((item, idx) =>
                h('li', { key: idx, style: { color: C.text } }, String(item))
              )
            )
      )
    }

    return null
  }

  return h(
    'div',
    {
      'data-testid': testId,
      'data-note-kind': note.kind || 'morning',
      'data-note-date': note.dataDate || '',
      className: 'fixed-note-blocks',
    },
    note.blocks.map(renderBlock)
  )
}
