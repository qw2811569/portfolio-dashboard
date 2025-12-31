import { createElement as h } from 'react'
import { C } from '../theme.js'

// ── 輕量 Markdown → React 渲染器 ────────────────────────────────
export default function Md({
  text,
  color,
  children = null,
  variant = 'compact',
  style = null,
  ...rest
}) {
  const source = typeof text === 'string' ? text : typeof children === 'string' ? children : ''
  if (!source) return null
  const isReport = variant === 'report'
  const lines = source.split('\n')
  const els = []
  let listItems = []
  const textColor = color || (isReport ? C.text : C.textSec)
  const bodyFontSize = isReport ? '16px' : 12
  const listFontSize = isReport ? '15px' : 12
  const tableFontSize = isReport ? '14px' : 12
  const bodyLineHeight = isReport ? 1.86 : 1.8
  const blockSpacing = isReport ? 12 : 4
  const rootStyle = {
    maxWidth: '100%',
    overflowWrap: 'anywhere',
    wordBreak: 'break-word',
  }
  const paragraphStyle = {
    fontSize: bodyFontSize,
    color: textColor,
    lineHeight: bodyLineHeight,
    marginBottom: isReport ? 10 : 4,
    fontFamily: isReport ? 'var(--font-body)' : undefined,
  }

  const renderInline = (s) => {
    const parts = []
    const rest = String(s || '')
    let k = 0
    // The link URL is an absolute http(s):// URL or a root-relative /path. The
    // root-relative branch requires a single leading slash NOT followed by another
    // slash or a backslash: WHATWG URL resolves `//host`, `/\host` and `/\\host`
    // as protocol-relative (off-origin), so untrusted AI/LLM markdown could smuggle
    // an open-redirect via `[label](//evil.com)`. `javascript:`/`data:` are already
    // excluded because the URL must start with `https?://` or `/` (SWEEP-57).
    const rx =
      /\[([^\]]+)\]\((https?:\/\/[^)\s]+|\/(?![\\/])[^)\s]+)\)|(\*\*|__)(.+?)\3|\*(?!\s)([^*]+?)(?<!\s)\*/g
    let m,
      last = 0
    while ((m = rx.exec(rest)) !== null) {
      if (m.index > last) parts.push(h('span', { key: k++ }, rest.slice(last, m.index)))
      if (m[1] && m[2]) {
        parts.push(
          h(
            'a',
            {
              key: k++,
              href: m[2],
              target: m[2].startsWith('http') ? '_blank' : undefined,
              rel: m[2].startsWith('http') ? 'noreferrer' : undefined,
              style: {
                color: C.cta,
                textDecoration: 'underline',
                textUnderlineOffset: 3,
              },
            },
            m[1]
          )
        )
      } else if (m[4]) {
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        parts.push(h('strong', { key: k++, style: { color: C.text, fontWeight: 700 } }, m[4]))
      } else if (m[5]) {
        parts.push(h('em', { key: k++, style: { fontStyle: 'italic' } }, m[5]))
      }
      last = m.index + m[0].length
    }
    if (last < rest.length) parts.push(h('span', { key: k++ }, rest.slice(last)))
    return parts.length > 0 ? parts : rest
  }

  const flushList = () => {
    if (listItems.length > 0) {
      els.push(
        h(
          'ul',
          {
            key: `ul-${els.length}`,
            style: {
              margin: isReport ? '8px 0 16px 2px' : '4px 0 8px 4px',
              padding: 0,
              listStyle: 'none',
            },
          },
          listItems.map((li, j) =>
            h(
              'li',
              {
                key: j,
                style: {
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: listFontSize,
                  color: textColor,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  lineHeight: bodyLineHeight,
                  paddingLeft: isReport ? 18 : 12,
                  position: 'relative',
                  marginBottom: isReport ? 6 : 0,
                  fontFamily: isReport ? 'var(--font-body)' : undefined,
                },
              },
              h(
                'span',
                {
                  style: {
                    position: 'absolute',
                    left: 0,
                    color: isReport ? C.cta : C.textMute,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontWeight: 800,
                  },
                },
                '·'
              ),
              renderInline(li)
            )
          )
        )
      )
      listItems = []
    }
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^```/.test(line.trim())) {
      flushList()
      const codeLines = []
      let ci = i + 1
      while (ci < lines.length && !/^```/.test(lines[ci].trim())) {
        codeLines.push(lines[ci])
        ci++
      }
      i = ci < lines.length ? ci : lines.length - 1
      els.push(
        h(
          'pre',
          {
            key: `code-${i}`,
            style: {
              margin: isReport ? '14px 0' : '8px 0',
              padding: isReport ? '14px 16px' : '10px 12px',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: isReport ? 12 : 8,
              background: isReport ? C.surface : C.subtle,
              border: `1px solid ${C.borderSub}`,
              color: C.textSec,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: isReport ? 13 : 12,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              lineHeight: 1.7,
              whiteSpace: 'pre-wrap',
              overflowX: 'auto',
              fontFamily: 'var(--font-mono)',
            },
          },
          codeLines.join('\n')
        )
      )
    } else if (/^#{1,3}\s/.test(line)) {
      flushList()
      const lvlMatch = line.match(/^(#+)/)
      const lvl = lvlMatch ? lvlMatch[1].length : 1
      const txt = line.replace(/^#+\s*/, '')
      const sz = isReport
        ? lvl === 1
          ? 'clamp(25px, 2.4vw, 34px)'
          : lvl === 2
            ? 'clamp(20px, 2vw, 26px)'
            : '17px'
        : lvl === 1
          ? 18
          : lvl === 2
            ? 14
            : 12
      const headingMarginTop = isReport ? (lvl === 1 ? 18 : 16) : lvl === 1 ? 12 : 8
      const headingTag = `h${Math.min(Math.max(lvl, 1), 3)}`
      els.push(
        h(
          headingTag,
          {
            key: `h-${i}`,
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: sz,
              fontFamily: isReport ? 'var(--font-headline)' : undefined,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontWeight: isReport ? 650 : 600,
              color: C.text,
              marginTop: headingMarginTop,
              marginBottom: isReport ? 10 : 4,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              lineHeight: isReport ? 1.18 : undefined,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              letterSpacing: isReport ? 0 : undefined,
            },
          },
          renderInline(txt)
        )
      )
    } else if (/^---+$/.test(line.trim())) {
      flushList()
      els.push(
        h('hr', {
          key: `hr-${i}`,
          style: {
            border: 0,
            borderTop: `1px solid ${isReport ? C.border : C.borderSub}`,
            margin: isReport ? '18px 0' : '8px 0',
          },
        })
      )
    } else if (/^>\s?/.test(line.trim())) {
      flushList()
      const quoteLines = []
      let qi = i
      while (qi < lines.length && /^>\s?/.test(lines[qi].trim())) {
        quoteLines.push(lines[qi].trim().replace(/^>\s?/, ''))
        qi++
      }
      i = qi - 1
      els.push(
        h(
          'blockquote',
          {
            key: `quote-${i}`,
            style: {
              margin: isReport ? '14px 0' : '8px 0',
              padding: isReport ? '12px 16px' : '8px 12px',
              borderLeft: `3px solid ${C.cta}`,
              background: isReport ? C.surface : C.subtle,
              color: C.textSec,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: bodyFontSize,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              lineHeight: bodyLineHeight,
              fontFamily: isReport ? 'var(--font-serif)' : undefined,
            },
          },
          quoteLines.map((quote, index) =>
            h(
              'div',
              { key: index, style: { marginBottom: index === quoteLines.length - 1 ? 0 : 4 } },
              renderInline(quote)
            )
          )
        )
      )
    } else if (/^[-*]\s/.test(line.trim())) {
      listItems.push(line.trim().replace(/^[-*]\s*/, ''))
    } else if (/^\d+\.\s/.test(line.trim())) {
      flushList()
      const txt = line.trim().replace(/^\d+\.\s*/, '')
      const numMatch = line.trim().match(/^(\d+)\./)
      const num = numMatch ? numMatch[1] : '1'
      els.push(
        h(
          'div',
          {
            key: `ol-${i}`,
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: listFontSize,
              color: textColor,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              lineHeight: bodyLineHeight,
              paddingLeft: isReport ? 24 : 12,
              position: 'relative',
              marginBottom: isReport ? 8 : 4,
              fontFamily: isReport ? 'var(--font-body)' : undefined,
            },
          },
          h(
            'span',
            {
              style: {
                position: 'absolute',
                left: 0,
                color: isReport ? C.cta : C.textMute,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: tableFontSize,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontWeight: isReport ? 700 : undefined,
              },
            },
            `${num}.`
          ),
          renderInline(txt)
        )
      )
    } else if (line.trim().startsWith('|') && line.trim().endsWith('|')) {
      flushList()
      // Markdown table: collect consecutive | rows
      const tableRows = []
      let ti = i
      while (
        ti < lines.length &&
        lines[ti].trim().startsWith('|') &&
        lines[ti].trim().endsWith('|')
      ) {
        tableRows.push(lines[ti].trim())
        ti++
      }
      i = ti - 1 // advance outer loop

      // Parse: skip separator rows (|---|---|)
      const dataRows = tableRows.filter((r) => !/^\|[\s\-:|]+\|$/.test(r))
      if (dataRows.length > 0) {
        const parseRow = (row) =>
          row
            .slice(1, -1)
            .split('|')
            .map((c) => c.trim())
        const headerCells = parseRow(dataRows[0])
        const bodyRows = dataRows.slice(1).map(parseRow)
        const cellStyle = {
          fontSize: tableFontSize,
          color: textColor,
          padding: isReport ? '10px 12px' : '4px 8px',
          borderBottom: `1px solid ${C.border}`,
          whiteSpace: isReport ? 'normal' : 'nowrap',
          minWidth: isReport ? 120 : 96,
          lineHeight: isReport ? 1.6 : 1.5,
          verticalAlign: 'top',
          overflowWrap: isReport ? 'anywhere' : undefined,
          fontFamily: isReport ? 'var(--font-body)' : undefined,
        }
        const tableNode = h(
          'table',
          {
            key: `tbl-${i}`,
            style: {
              width: '100%',
              minWidth: isReport ? 560 : 0,
              borderCollapse: 'collapse',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: tableFontSize,
            },
          },
          h(
            'thead',
            null,
            h(
              'tr',
              null,
              headerCells.map((c, ci) =>
                h(
                  'th',
                  {
                    key: ci,
                    style: {
                      ...cellStyle,
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      fontWeight: 700,
                      color: C.text,
                      textAlign: 'left',
                      background: isReport ? C.surface : undefined,
                    },
                  },
                  renderInline(c)
                )
              )
            )
          ),
          h(
            'tbody',
            null,
            bodyRows.map((row, ri) =>
              h(
                'tr',
                { key: ri },
                row.map((c, ci) => h('td', { key: ci, style: cellStyle }, renderInline(c)))
              )
            )
          )
        )
        els.push(
          h(
            'div',
            {
              key: `tbl-wrap-${i}`,
              'data-testid': 'markdown-table-scroll',
              'aria-label': headerCells.filter(Boolean).join('、') || 'Markdown table',
              style: {
                width: '100%',
                maxWidth: '100%',
                overflowX: 'auto',
                WebkitOverflowScrolling: 'touch',
                margin: isReport ? '14px 0' : '4px 0 8px',
                border: isReport ? `1px solid ${C.borderSub}` : undefined,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: isReport ? 12 : undefined,
              },
            },
            tableNode
          )
        )
      }
    } else if (line.trim() === '') {
      flushList()
      els.push(h('div', { key: `br-${i}`, style: { height: blockSpacing } }))
    } else {
      flushList()
      els.push(
        h(
          'div',
          {
            key: `p-${i}`,
            style: paragraphStyle,
          },
          renderInline(line)
        )
      )
    }
  }
  flushList()
  return h('div', { ...rest, style: { ...rootStyle, ...(style || {}) } }, els)
}
