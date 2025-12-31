import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchFinMindDatasetState } from '../../../src/lib/dataAdapters/finmindClient.js'

const REQUEST_RANGE = { startDate: '2026-01-01', endDate: '2026-05-17' }
const SHAREHOLDING_CACHE_KEY = 'fm-cache-route-shareholding-2330-2026-01-01-2026-05-17'

function installLocalStorage() {
  const storage = new Map()
  vi.stubGlobal('localStorage', {
    getItem: vi.fn((key) => (storage.has(key) ? storage.get(key) : null)),
    setItem: vi.fn((key, value) => storage.set(key, value)),
    removeItem: vi.fn((key) => storage.delete(key)),
    key: vi.fn((index) => Array.from(storage.keys())[index] || null),
    get length() {
      return storage.size
    },
  })
  return storage
}

function officialProvenance(source) {
  return {
    source,
    fetchedAt: '2026-05-17T07:59:00.000Z',
    freshness: 'live',
    preliminary: false,
    fallbackReason: null,
  }
}

function mockFinMindResponse(source, data) {
  return {
    ok: true,
    json: async () => ({
      data,
      source: 'official-shareholding',
      fetchedAt: '2026-05-17T07:59:00.000Z',
      provenance: officialProvenance(source),
    }),
  }
}

describe('finmindClient cache provenance', () => {
  const originalFetch = global.fetch
  let storage

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-17T08:00:00.000Z'))
    storage = installLocalStorage()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    global.fetch = originalFetch
  })

  it('preserves TWSE provenance across cache hit (no forceFresh)', async () => {
    const rows = [{ date: '2026-05-16', stock_id: '2330', foreignShareRatio: 72.4 }]
    global.fetch = vi.fn(async () => mockFinMindResponse('twse', rows))

    const first = await fetchFinMindDatasetState('shareholding', '2330', REQUEST_RANGE)

    expect(first.provenance.source).toBe('twse')
    expect(first.provenance.freshness).toBe('live')
    expect(global.fetch).toHaveBeenCalledTimes(1)

    const second = await fetchFinMindDatasetState('shareholding', '2330', REQUEST_RANGE)

    expect(second.provenance.source).toBe('twse')
    expect(second.provenance.freshness).toBe('cached')
    expect(second.data.provenance.source).toBe('twse')
    expect(second.data.provenance.freshness).toBe('cached')
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })

  it('preserves TPEx provenance across cache hit', async () => {
    const rows = [{ date: '2026-05-16', stock_id: '8069', foreignShareRatio: 18.9 }]
    global.fetch = vi.fn(async () => mockFinMindResponse('tpex', rows))

    const first = await fetchFinMindDatasetState('shareholding', '8069', REQUEST_RANGE)

    expect(first.provenance.source).toBe('tpex')
    expect(first.provenance.freshness).toBe('live')
    expect(global.fetch).toHaveBeenCalledTimes(1)

    const second = await fetchFinMindDatasetState('shareholding', '8069', REQUEST_RANGE)

    expect(second.provenance.source).toBe('tpex')
    expect(second.provenance.freshness).toBe('cached')
    expect(second.data.provenance.source).toBe('tpex')
    expect(second.data.provenance.freshness).toBe('cached')
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })

  it('keeps backward compatibility with old cache entries without provenance', async () => {
    const rows = [{ date: '2026-05-16', stock_id: '2330', foreignShareRatio: 70.1 }]
    storage.set(SHAREHOLDING_CACHE_KEY, JSON.stringify({ data: rows, ts: Date.now() }))
    global.fetch = vi.fn()

    const result = await fetchFinMindDatasetState('shareholding', '2330', REQUEST_RANGE)

    expect(result.data).toEqual(rows)
    expect(result.provenance.source).toBe('finmind')
    expect(result.provenance.freshness).toBe('cached')
    expect(result.data.provenance.source).toBe('finmind')
    expect(result.data.provenance.freshness).toBe('cached')
    expect(global.fetch).not.toHaveBeenCalled()
  })
})
