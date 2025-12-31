// @ts-check
import { describe, expect, it } from 'vitest'
import {
  SOFT_STATE_LIST,
  SOFT_STATE_TONES,
  getSoftStateMessage,
  getSoftStateTone,
} from '../../src/lib/copyTokens.js'

/**
 * B-020 split A (full-sweep 2026-05-25): the soft-state copy
 * registry centralizes loading / empty / error / degraded copy so
 * surfaces share one source of truth. Tests lock the per-state
 * defaults + per-surface overrides + tone mapping.
 */
describe('lib/copyTokens · soft-state registry (B-020 split A)', () => {
  it('exposes the canonical 4-state list (loading / empty / error / degraded)', () => {
    expect([...SOFT_STATE_LIST]).toEqual(['loading', 'empty', 'error', 'degraded'])
  })

  it('exposes the canonical state→tone mapping', () => {
    expect(SOFT_STATE_TONES.loading).toBe('muted')
    expect(SOFT_STATE_TONES.empty).toBe('muted')
    expect(SOFT_STATE_TONES.error).toBe('warning')
    expect(SOFT_STATE_TONES.degraded).toBe('warning')
  })

  it('returns the default loading message with no surface override', () => {
    const msg = getSoftStateMessage({ state: 'loading' })
    expect(msg.tone).toBe('muted')
    expect(msg.label).toBe('正在讀取資料')
    expect(msg.body).toContain('目前正在讀取')
  })

  it('returns the news surface override for loading state', () => {
    const msg = getSoftStateMessage({ surface: 'news', state: 'loading' })
    expect(msg.tone).toBe('muted')
    expect(msg.label).toBe('新聞脈絡整理中')
    expect(msg.body).toContain('外資 / 公開資訊')
  })

  it('returns the overview surface override for loading state', () => {
    const msg = getSoftStateMessage({ surface: 'overview', state: 'loading' })
    expect(msg.label).toBe('正在讀取組合資料')
    expect(msg.body).toContain('組合層級的數字')
  })

  it('falls back to default body when only label is overridden', () => {
    // empty has no `overview` override → default copy.
    const msg = getSoftStateMessage({ surface: 'holdings', state: 'empty' })
    expect(msg.label).toBe('這輪沒料')
    expect(msg.body).toContain('其他角度')
  })

  it('returns muted tone for empty state, warning tone for error state', () => {
    expect(getSoftStateMessage({ state: 'empty' }).tone).toBe('muted')
    expect(getSoftStateMessage({ state: 'error' }).tone).toBe('warning')
    expect(getSoftStateMessage({ state: 'degraded' }).tone).toBe('warning')
  })

  it('news surface error gets surface-specific copy + warning tone', () => {
    const msg = getSoftStateMessage({ surface: 'news', state: 'error' })
    expect(msg.tone).toBe('warning')
    expect(msg.label).toBe('新聞卡住了')
    expect(msg.body).toContain('上游資料源')
  })

  it('falls back to empty defaults for unknown state (no throw)', () => {
    // Passing an unknown state should not throw — return the empty defaults.
    // (TypeScript catches this at compile time; the runtime guard
    // is defensive belt-and-braces.)
    const msg = getSoftStateMessage(/** @type {any} */ ({ state: 'foo' }))
    expect(msg.label).toBe('這輪沒料')
  })

  it('getSoftStateTone returns the same tone as getSoftStateMessage', () => {
    expect(getSoftStateTone('loading')).toBe('muted')
    expect(getSoftStateTone('error')).toBe('warning')
    expect(getSoftStateTone('degraded')).toBe('warning')
  })

  // R2 (Codex R1 P2 coverage asks): lock 4 fallback paths + reason no-op.
  it('R2: news/empty surface returns 今天沒新動靜 override', () => {
    expect(getSoftStateMessage({ surface: 'news', state: 'empty' })).toMatchObject({
      label: '今天沒新動靜',
    })
  })

  it('R2: overview/error has no surface override → returns default warning copy 卡住了', () => {
    const msg = getSoftStateMessage({ surface: 'overview', state: 'error' })
    expect(msg.tone).toBe('warning')
    expect(msg.label).toBe('卡住了')
  })

  it('R2: unknown surface falls back to default tier copy (no crash)', () => {
    const msg = getSoftStateMessage({
      surface: /** @type {any} */ ('foo-surface'),
      state: 'loading',
    })
    expect(msg.label).toBe('正在讀取資料')
    expect(msg.tone).toBe('muted')
  })

  it('R2: reason argument is reserved for future narrowing — currently no-op (split A)', () => {
    const without = getSoftStateMessage({ surface: 'news', state: 'error' })
    const withReason = getSoftStateMessage({
      surface: 'news',
      state: 'error',
      reason: 'quota-exceeded',
    })
    // Split A: reason accepted but ignored — output identical.
    expect(withReason).toEqual(without)
  })
})
