import { describe, expect, it, vi } from 'vitest'

import { tryMultiSource } from '../../../src/lib/dataAdapters/multiSourceFallback.js'

const FETCHED_AT = '2026-06-07T02:30:00.000Z'

describe('dataAdapters/multiSourceFallback', () => {
  it('returns primary success without running shadow sources by default', async () => {
    const primary = vi.fn(async () => ({
      value: { revenue: 272_523_000 },
      fetchedAt: FETCHED_AT,
      freshness: 'fresh',
    }))
    const shadow = vi.fn(async () => ({
      value: { revenue: 271_000_000 },
      fetchedAt: FETCHED_AT,
      freshness: 'fresh',
    }))

    const result = await tryMultiSource([
      { name: 'mops', fetch: primary },
      { name: 'finmind', fetch: shadow },
    ])

    expect(primary).toHaveBeenCalledTimes(1)
    expect(shadow).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      value: { revenue: 272_523_000 },
      source: 'mops',
      fetchedAt: FETCHED_AT,
      freshness: 'fresh',
      error: null,
      reason: null,
      fallbackRank: 0,
      shadowSources: [],
    })
  })

  it('falls back when primary is unpublished', async () => {
    const result = await tryMultiSource([
      {
        name: 'mops',
        fetch: async () => ({
          value: null,
          fetchedAt: FETCHED_AT,
          freshness: 'unpublished',
          reason: 'before-publish-window',
        }),
      },
      {
        name: 'finmind',
        fetch: async () => ({
          value: { revenue: 272_523_000 },
          fetchedAt: '2026-06-07T02:31:00.000Z',
          freshness: 'fresh',
        }),
      },
    ])

    expect(result).toMatchObject({
      value: { revenue: 272_523_000 },
      source: 'finmind',
      fetchedAt: '2026-06-07T02:31:00.000Z',
      freshness: 'fresh',
      fallbackRank: 1,
      shadowSources: [
        {
          source: 'mops',
          value: null,
          fetchedAt: FETCHED_AT,
          freshness: 'unpublished',
          error: null,
          reason: 'before-publish-window',
        },
      ],
    })
  })

  it('returns null with complete shadowSources when all sources are unpublished', async () => {
    const result = await tryMultiSource([
      {
        name: 'mops',
        fetch: async () => ({
          value: null,
          fetchedAt: FETCHED_AT,
          freshness: 'unpublished',
          reason: 'before-publish-window',
        }),
      },
      {
        name: 'finmind',
        fetch: async () => ({
          value: null,
          fetchedAt: '2026-06-07T02:31:00.000Z',
          freshness: 'unpublished',
          reason: 'lagging-primary',
        }),
      },
    ])

    expect(result).toMatchObject({
      value: null,
      source: 'mops',
      fetchedAt: FETCHED_AT,
      freshness: 'unpublished',
      error: null,
      reason: 'before-publish-window',
      fallbackRank: -1,
    })
    expect(result.shadowSources).toHaveLength(2)
    expect(result.shadowSources.map((entry) => entry.source)).toEqual(['mops', 'finmind'])
    expect(result.shadowSources.every((entry) => entry.fetchedAt)).toBe(true)
  })

  it('logs primary errors and falls back to the next source', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const result = await tryMultiSource([
      {
        name: 'mops',
        fetch: async () => {
          throw new Error('MOPS parse failed')
        },
      },
      {
        name: 'finmind',
        fetch: async () => ({
          value: { revenue: 272_523_000 },
          fetchedAt: FETCHED_AT,
          freshness: 'fresh',
        }),
      },
    ])

    expect(result).toMatchObject({
      value: { revenue: 272_523_000 },
      source: 'finmind',
      fetchedAt: FETCHED_AT,
      freshness: 'fresh',
      fallbackRank: 1,
      shadowSources: [
        {
          source: 'mops',
          value: null,
          freshness: 'stale',
          error: 'MOPS parse failed',
          reason: 'parse-error',
        },
      ],
    })
    expect(result.shadowSources[0].fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('[multiSourceFallback] mops failed'),
      expect.objectContaining({ reason: 'parse-error' })
    )
    warn.mockRestore()
  })

  it('SWEEP-40: preserves a degraded "fallback" freshness instead of folding it to "fresh"', async () => {
    const primary = vi.fn(async () => ({
      value: { revenue: 180_817_000 },
      fetchedAt: FETCHED_AT,
      freshness: 'fallback',
    }))
    const shadow = vi.fn(async () => ({
      value: { revenue: 1 },
      fetchedAt: FETCHED_AT,
      freshness: 'fresh',
    }))

    const result = await tryMultiSource([
      { name: 'mops', fetch: primary },
      { name: 'finmind', fetch: shadow },
    ])

    // A fallback with a value is still a success (only 'unpublished' falls through)…
    expect(shadow).not.toHaveBeenCalled()
    // …but its degraded freshness must survive, not be re-hidden as 'fresh'.
    expect(result).toMatchObject({ source: 'mops', freshness: 'fallback', fallbackRank: 0 })
    expect(result?.freshness).not.toBe('fresh')
  })
})
