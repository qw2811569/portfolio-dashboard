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
function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function toSafeText(value) {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}

function hasCellText(cell) {
  if (isPlainObject(cell) && 'emphasis' in cell) {
    return Boolean(toSafeText(cell.emphasis).trim() || toSafeText(cell.text).trim())
  }
  return Boolean(toSafeText(cell).trim())
}

function isValidColumn(col) {
  return (
    typeof col === 'string' ||
    (isPlainObject(col) && (typeof col.label === 'string' || typeof col.label === 'number'))
  )
}

export function FixedMarketNoteBlocks({
  note,
  viewMode = 'retail',
  testId = 'fixed-market-note-blocks',
}) {
  if (!isFixedMarketNote(note)) return null
  const isInsider = viewMode === 'insider-compressed' || note.complianceMode === 'insider'

  const renderCellContent = (cell) => {
    if (isPlainObject(cell) && 'emphasis' in cell) {
      const emphasis = toSafeText(cell.emphasis)
      const text = toSafeText(cell.text)
      return h(
        'span',
        null,
        h('strong', { className: 'fixed-note-emphasis' }, emphasis),
        text ? ` ${text}` : null
      )
    }
    return cell == null ? '' : toSafeText(cell)
  }

  const renderBlock = (block) => {
    if (!isPlainObject(block)) return null

    if (block.type === 'summary') {
      const text = toSafeText(block.text)
      if (!text) return null
      return h(
        'p',
        {
          key: block.id,
          'data-testid': `${testId}-${block.id}`,
          className: 'fixed-note-summary',
          style: { color: C.text },
        },
        text
      )
    }

    if (block.type === 'stats') {
      if (!Array.isArray(block.items)) return null
      const items = block.items.filter(isPlainObject)
      if (items.length === 0) return null
      const footnote = toSafeText(block.footnote)
      return h(
        'div',
        {
          key: block.id,
          'data-testid': `${testId}-${block.id}`,
          className: 'fixed-note-stats-wrap',
        },
        h(
          'div',
          { className: 'fixed-note-stats' },
          items.map((item, idx) => {
            const label = toSafeText(item.label)
            const value = toSafeText(item.value)
            const noteText = toSafeText(item.note)
            const valueColor =
              item.tone === 'positive' ? C.cta : item.tone === 'negative' ? C.down : C.text
            return h(
              'div',
              {
                key: toSafeText(item.key) || label || idx,
                className: 'fixed-note-stat-card',
                style: {
                  borderColor: alpha(C.ink, '14'),
                  background: C.boneSoft || 'var(--bone-soft)',
                },
              },
              h('div', { className: 'fixed-note-stat-label', style: { color: C.textMute } }, label),
              h(
                'div',
                {
                  className: 'num fixed-note-stat-value',
                  style: { color: valueColor },
                },
                value
              ),
              noteText
                ? h(
                    'div',
                    { className: 'num fixed-note-stat-note', style: { color: C.textSec } },
                    noteText
                  )
                : null
            )
          })
        ),
        footnote
          ? h(
              'p',
              {
                'data-testid': `${testId}-${block.id}-footnote`,
                className: 'fixed-note-stats-footnote',
                style: { color: C.textMute },
              },
              footnote
            )
          : null
      )
    }

    if (block.type === 'callout') {
      const title = toSafeText(block.title)
      const text = toSafeText(block.text)
      if (!title && !text) return null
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
        h('div', { className: 'fixed-note-callout-title' }, title),
        h('p', { className: 'fixed-note-callout-text', style: { color: C.textSec } }, text)
      )
    }

    if (block.type === 'notice') {
      const title = toSafeText(block.title)
      const text = toSafeText(block.text)
      if (!title && !text) return null
      return h(
        'section',
        {
          key: block.id,
          'data-testid': `${testId}-${block.id}`,
          className: 'fixed-note-section',
        },
        h('h3', { className: 'fixed-note-heading', style: { color: C.textSec } }, title),
        h('p', { className: 'fixed-note-empty', style: { color: C.textMute } }, text)
      )
    }

    if (block.type === 'table') {
      const title = toSafeText(block.title)
      if (isInsider) {
        return h(
          'section',
          {
            key: block.id,
            'data-testid': `${testId}-${block.id}`,
            className: 'fixed-note-section',
          },
          h('h3', { className: 'fixed-note-heading', style: { color: C.textSec } }, title),
          h(
            'p',
            { className: 'fixed-note-empty', style: { color: C.textMute } },
            '這個組合只看合計，不列個股明細。'
          )
        )
      }
      if (!Array.isArray(block.columns) || block.columns.some((col) => !isValidColumn(col))) {
        return null
      }
      const columns = block.columns
      const rows = (Array.isArray(block.rows) ? block.rows : [])
        .filter(Array.isArray)
        .filter((row) => row.length <= 1 || row.slice(1).some(hasCellText))
      return h(
        'section',
        {
          key: block.id,
          'data-testid': `${testId}-${block.id}`,
          className: 'fixed-note-section',
        },
        h('h3', { className: 'fixed-note-heading', style: { color: C.textSec } }, title),
        rows.length === 0
          ? h(
              'p',
              { className: 'fixed-note-empty', style: { color: C.textMute } },
              toSafeText(block.emptyText) || '沒有。'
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
                      const label = typeof col === 'string' ? col : toSafeText(col.label)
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
                      row.map((cell, cellIdx) => {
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
      const title = toSafeText(block.title)
      if (isInsider) {
        return h(
          'section',
          {
            key: block.id,
            'data-testid': `${testId}-${block.id}`,
            className: 'fixed-note-section',
          },
          h('h3', { className: 'fixed-note-heading', style: { color: C.textSec } }, title),
          h(
            'p',
            { className: 'fixed-note-empty', style: { color: C.textMute } },
            '這個組合只看合計，不列個股新聞。'
          )
        )
      }
      if (!Array.isArray(block.items)) return null
      const items = block.items.filter(isPlainObject)
      if (block.items.length > 0 && items.length === 0) return null
      return h(
        'section',
        {
          key: block.id,
          'data-testid': `${testId}-${block.id}`,
          className: 'fixed-note-section',
        },
        h('h3', { className: 'fixed-note-heading', style: { color: C.textSec } }, title),
        items.length === 0
          ? h(
              'p',
              { className: 'fixed-note-empty', style: { color: C.textMute } },
              toSafeText(block.emptyText) || '沒有。'
            )
          : h(
              'ul',
              { className: 'fixed-note-list' },
              items.map((item, idx) => {
                const stockName = toSafeText(item.stockName)
                const itemTitle = toSafeText(item.title)
                const source = toSafeText(item.source)
                const dateMd = toSafeText(item.dateMd)
                return h(
                  'li',
                  { key: `${toSafeText(item.code) || idx}-${idx}`, style: { color: C.text } },
                  stockName ? `${stockName}：` : null,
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
                        itemTitle
                      )
                    : itemTitle,
                  source ? h('span', { style: { color: C.textMute } }, `（${source}）`) : null,
                  dateMd
                    ? h(
                        'span',
                        { className: 'fixed-note-news-date', style: { color: C.textMute } },
                        ` ${dateMd}`
                      )
                    : null
                )
              })
            )
      )
    }

    if (block.type === 'list') {
      const title = toSafeText(block.title)
      if (!Array.isArray(block.items)) return null
      const items = block.items
        .filter((item) => typeof item === 'string' || typeof item === 'number')
        .map((item) => {
          const text = String(item)
          if (isInsider && block.id === 'missing') {
            return text.replace(/(沒算進損益和市值)：[^。]+。$/u, '$1。')
          }
          return text
        })
      if (block.items.length > 0 && items.length === 0) return null
      return h(
        'section',
        {
          key: block.id,
          'data-testid': `${testId}-${block.id}`,
          className: 'fixed-note-section',
        },
        h('h3', { className: 'fixed-note-heading', style: { color: C.textSec } }, title),
        items.length === 0
          ? h(
              'p',
              { className: 'fixed-note-empty', style: { color: C.textMute } },
              toSafeText(block.emptyText) || '沒有。'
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
      'data-note-kind': toSafeText(note.kind) || 'morning',
      'data-note-date': toSafeText(note.dataDate),
      className: 'fixed-note-blocks',
    },
    note.blocks.map(renderBlock)
  )
}
