// @vitest-environment jsdom

import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { MarkdownText } from '../../src/components/common/MarkdownText.jsx'

describe('components/MarkdownText', () => {
  it('renders report markdown with editorial hierarchy and wrapping safeguards', () => {
    const { container } = render(
      <MarkdownText
        variant="report"
        text={[
          '# 今日收盤報告',
          '',
          '這是 **完整報告**，不是摘要。',
          '',
          '> 引用內容',
          '',
          '```',
          'const state = "ready"',
          '```',
          '',
          '[查看來源](/portfolio/me/daily)',
          '',
          '| 股票 | 觀察 | 下一步 |',
          '| --- | --- | --- |',
          '| 2330 | 先進製程長句長句長句長句長句長句 | 等待法說確認 |',
        ].join('\n')}
      />
    )

    const heading = screen.getByRole('heading', { name: '今日收盤報告' })
    expect(heading).toHaveStyle({ fontFamily: 'var(--font-headline)' })
    expect(heading).toHaveStyle({ fontWeight: '650' })
    expect(screen.getByText('完整報告')).toHaveStyle({ fontWeight: '700' })
    expect(screen.getByText('引用內容').closest('blockquote')).toBeInTheDocument()
    expect(screen.getByText('const state = "ready"').closest('pre')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '查看來源' })).toHaveAttribute(
      'href',
      '/portfolio/me/daily'
    )

    const tableWrap = screen.getByTestId('markdown-table-scroll')
    expect(tableWrap).toHaveStyle({ overflowX: 'auto' })
    expect(
      within(tableWrap).getByText('先進製程長句長句長句長句長句長句').closest('td')
    ).toHaveStyle({
      whiteSpace: 'normal',
    })
    expect(container.textContent).not.toContain('```')
    expect(container.textContent).not.toContain('| --- |')
  })

  it('keeps compact tables inside their own horizontal scroller', () => {
    render(
      <MarkdownText
        text={[
          '# 精簡摘要',
          '',
          '| 項目 | 狀態 | 價格 | 備註 |',
          '| --- | --- | --- | --- |',
          '| 收盤 | 已完成 | 123.45 | mobile-nowrap-cell |',
        ].join('\n')}
      />
    )

    const heading = screen.getByRole('heading', { name: '精簡摘要' })
    expect(heading).toHaveStyle({ fontSize: '18px' })
    expect(heading.getAttribute('style') || '').not.toContain('--font-headline')
    const tableWrap = screen.getByTestId('markdown-table-scroll')
    expect(tableWrap).toHaveStyle({ overflowX: 'auto' })
    expect(tableWrap.style.border).toBe('')
    expect(tableWrap.style.borderRadius).toBe('')
    expect(within(tableWrap).getByRole('table')).toBeInTheDocument()
    expect(within(tableWrap).getByText('mobile-nowrap-cell').closest('td')).toHaveStyle({
      minWidth: '96px',
      whiteSpace: 'nowrap',
    })
  })

  // SWEEP-57 — markdown link URLs come from untrusted AI/LLM report content. The
  // renderInline regex must reject protocol-relative //host and /\host (which
  // WHATWG URL resolves off-origin) while keeping http(s) and root-relative /path.
  describe('SWEEP-57 markdown link scheme hardening', () => {
    it('does not linkify protocol-relative //host or /\\host (open-redirect)', () => {
      const { container } = render(
        <MarkdownText
          variant="report"
          text={[
            '[協定相對](//evil.example.com/phish)',
            '[反斜線](/\\evil.example.com/phish)',
            '[雙反斜線](/\\\\evil.com)',
          ].join('\n\n')}
        />
      )
      // None of the off-origin variants becomes a live anchor.
      expect(container.querySelector('a')).toBeNull()
      // The label text still renders (as literal markdown text), and no href leaks.
      expect(container.textContent).toContain('協定相對')
      expect(container.querySelector('a[href^="//"]')).toBeNull()
    })

    it('keeps http(s) and root-relative /path links live', () => {
      render(
        <MarkdownText
          variant="report"
          text={'[外部來源](https://mops.twse.com.tw/x) 與 [站內](/portfolio/me/daily)'}
        />
      )
      const external = screen.getByRole('link', { name: '外部來源' })
      expect(external).toHaveAttribute('href', 'https://mops.twse.com.tw/x')
      expect(external).toHaveAttribute('target', '_blank')
      const internal = screen.getByRole('link', { name: '站內' })
      expect(internal).toHaveAttribute('href', '/portfolio/me/daily')
      // root-relative link is same-tab (no target).
      expect(internal.getAttribute('target')).toBeNull()
    })

    // Locks the exact WHATWG variant matrix both reviewers verified via Node
    // probes, so future edits to the URL regex can't silently reopen the hole.
    it('drops every off-origin variant but keeps every legit path (variant matrix)', () => {
      // A leading TAB between the slashes ("/\t/host") is the one that would
      // reconstruct //host in the browser; it must be excluded by the `\s` in
      // [^)\s]. Triple-slash is just //-with-extra. All render as inert text.
      const drops = ['//h.com/p', '/\\h.com/p', '/\\\\h.com', '///h.com', '/\t/h.com/p']
      for (const url of drops) {
        const { container, unmount } = render(
          <MarkdownText variant="report" text={`[惡](${url})`} />
        )
        expect(container.querySelector('a')).toBeNull()
        unmount()
      }
      // Query / fragment / deep paths stay live same-origin links.
      const keeps = ['/p?x=1', '/p#a', '/a/b/c']
      for (const url of keeps) {
        const { container, unmount } = render(
          <MarkdownText variant="report" text={`[ok](${url})`} />
        )
        const link = container.querySelector('a')
        expect(link).not.toBeNull()
        expect(link.getAttribute('href')).toBe(url)
        expect(link.getAttribute('target')).toBeNull() // root-relative → same tab
        unmount()
      }
    })
  })
})
