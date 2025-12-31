// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { SoftStateMessage } from '../../src/components/common/SoftStateMessage.jsx'

/**
 * B-020 split A (full-sweep 2026-05-25): thin renderer on top of
 * SoftMessage that pulls copy + tone from the copyTokens registry.
 * Tests lock the data-attribute contract (surface + state) and
 * the override / fallback paths.
 */
describe('components/SoftStateMessage · B-020 split A', () => {
  afterEach(() => cleanup())

  it('renders the canonical news loading message with data-soft-* attributes', () => {
    render(<SoftStateMessage surface="news" state="loading" testId="news-loading" />)
    const node = screen.getByTestId('news-loading')
    expect(node.getAttribute('data-soft-state')).toBe('loading')
    expect(node.getAttribute('data-soft-surface')).toBe('news')
    expect(node.textContent || '').toContain('新聞脈絡整理中')
  })

  it('renders the default loading copy when no surface is supplied', () => {
    render(<SoftStateMessage state="loading" testId="default-loading" />)
    const node = screen.getByTestId('default-loading')
    expect(node.getAttribute('data-soft-surface')).toBe('default')
    expect(node.textContent || '').toContain('正在讀取資料')
  })

  it('renders the overview loading override', () => {
    render(<SoftStateMessage surface="overview" state="loading" testId="overview-loading" />)
    expect(screen.getByTestId('overview-loading').textContent || '').toContain('正在讀取組合資料')
  })

  it('respects children override (caller-supplied copy)', () => {
    render(
      <SoftStateMessage surface="news" state="loading" testId="override-loading">
        自訂訊息
      </SoftStateMessage>
    )
    const node = screen.getByTestId('override-loading')
    expect(node.textContent || '').toContain('自訂訊息')
    // The override replaces the registry's `label · body` composition,
    // but the data-attributes still carry the soft-state context.
    expect(node.getAttribute('data-soft-state')).toBe('loading')
  })

  it('news error state ships warning tone via SoftMessage', () => {
    // The data-soft-state should reflect the requested state.
    render(<SoftStateMessage surface="news" state="error" testId="news-error" />)
    const node = screen.getByTestId('news-error')
    expect(node.getAttribute('data-soft-state')).toBe('error')
    expect(node.textContent || '').toContain('新聞卡住了')
  })

  // R2 (Codex R1 P2 coverage ask): explicit null children must NOT
  // crash and must fall back to the registry-composed `label · body`.
  // The runtime guard is `children != null`, so `null` and `undefined`
  // both walk the same fall-through path.
  it('R2: explicit children={null} falls back to registry copy (no crash)', () => {
    render(
      <SoftStateMessage surface="news" state="loading" testId="null-children">
        {null}
      </SoftStateMessage>
    )
    const node = screen.getByTestId('null-children')
    expect(node.getAttribute('data-soft-state')).toBe('loading')
    expect(node.getAttribute('data-soft-surface')).toBe('news')
    expect(node.textContent || '').toContain('新聞脈絡整理中')
    expect(node.textContent || '').toContain('外資 / 公開資訊')
  })
})
