import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchFinMindDatasetState } from '../../../src/lib/dataAdapters/finmindClient.js'

const REQUEST_RANGE = { startDate: '2026-05-01', endDate: '2026-05-17' }
const SHAREHOLDING_CACHE_KEY = 'fm-cache-route-shareholding-2330-2026-05-01-2026-05-17'
const originalFetch = global.fetch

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

describe('finmindClient quota fallback', () => {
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

  it('returns cached data on 402 quota error when cache exists', async () => {
    const rows = [{ row: 1 }]
    storage.set(
      SHAREHOLDING_CACHE_KEY,
      JSON.stringify({
        data: rows,
        ts: Date.now() - 7 * 60 * 60 * 1000,
      })
    )
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    global.fetch = vi.fn(async () => ({
      ok: false,
      status: 402,
      json: async () => ({ error: 'quota upper limit reached' }),
    }))

    const result = await fetchFinMindDatasetState('shareholding', '2330', REQUEST_RANGE, {
      forceFresh: true,
    })

    expect(result.data).toEqual(rows)
    expect(result.source).toBe('cache-quota-fallback')
    expect(result.freshness).toBe('stale-fallback')
    expect(result.error?.reason).toBe('quota-exceeded')
    expect(result.degradedMeta).toMatchObject({
      reason: 'quota-exceeded',
      recoveredFromCache: true,
    })
    expect(result.provenance).toMatchObject({
      freshness: 'fallback',
      fallbackReason: 'quota-exhausted',
    })
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('fallback to cache'),
      expect.objectContaining({
        datasetKey: 'shareholding',
        code: '2330',
      })
    )
  })

  it('throws when no cache exists for a quota error', async () => {
    global.fetch = vi.fn(async () => ({
      ok: false,
      status: 402,
      json: async () => ({ error: 'quota upper limit reached' }),
    }))

    await expect(
      fetchFinMindDatasetState('shareholding', '9999', REQUEST_RANGE, { forceFresh: true })
    ).rejects.toMatchObject({ status: 402 })
  })

  it('cache-stale-only returns fresh cache without hitting upstream', async () => {
    const rows = [{ row: 1 }]
    storage.set(
      SHAREHOLDING_CACHE_KEY,
      JSON.stringify({
        data: rows,
        ts: Date.now() - 2 * 60 * 60 * 1000,
      })
    )
    global.fetch = vi.fn()

    const result = await fetchFinMindDatasetState('shareholding', '2330', REQUEST_RANGE, {
      forceFresh: 'cache-stale-only',
    })

    expect(result.data).toEqual(rows)
    expect(result.provenance.freshness).toBe('cached')
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('forceFresh=true returns fresh cache without hitting upstream', async () => {
    const rows = [{ row: 1 }]
    storage.set(
      SHAREHOLDING_CACHE_KEY,
      JSON.stringify({
        data: rows,
        ts: Date.now() - 2 * 60 * 60 * 1000,
      })
    )
    global.fetch = vi.fn()

    const result = await fetchFinMindDatasetState('shareholding', '2330', REQUEST_RANGE, {
      forceFresh: true,
    })

    expect(result.data).toEqual(rows)
    // Contract: cache hit exposes freshness='cached' as the primary signal.
    // `source` preserves the underlying data provider, not 'cache'.
    expect(result.freshness).toBe('cached')
    expect(result.provenance.freshness).toBe('cached')
    expect(result.degraded).toBe(false)
    expect(result.isStale).toBe(false)
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('forceFresh=unconditional bypasses fresh cache', async () => {
    storage.set(
      SHAREHOLDING_CACHE_KEY,
      JSON.stringify({
        data: [{ row: 'cached' }],
        ts: Date.now() - 2 * 60 * 60 * 1000,
      })
    )
    global.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: [{ row: 'fresh' }],
        source: 'finmind',
        fetchedAt: '2026-05-17T08:00:00.000Z',
      }),
    }))

    const result = await fetchFinMindDatasetState('shareholding', '2330', REQUEST_RANGE, {
      forceFresh: 'unconditional',
    })

    expect(result.data).toEqual([{ row: 'fresh' }])
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })
})

describe('#1478 custom upstream raw dataset boundary', () => {
  beforeEach(() => {
    installLocalStorage()
  })
  afterEach(() => {
    vi.restoreAllMocks()
    global.fetch = originalFetch
    vi.unstubAllGlobals()
  })
  it('valid raw responses succeed, malformed/mismatched responses throw without poisoning cache', async () => {
    const { fetchCustomFinMindRawDataset } =
      await import('../../../src/lib/dataAdapters/finmindClient.js')
    const rows = [{ date: '2026-10-15', stock_id: '2330', PER: 20 }]
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: rows }) })
    const args = [
      'TaiwanStockPER',
      { code: '2330', startDate: '2026-10-01', endDate: '2026-10-15' },
    ]
    expect(await fetchCustomFinMindRawDataset(...args, { forceFresh: 'unconditional' })).toEqual(
      rows
    )
    for (const invalid of [
      { data: {} },
      { data: [{ date: '2026-10-15', stock_id: '2454', PER: 99 }], code: '2454' },
    ]) {
      fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => invalid })
      await expect(
        fetchCustomFinMindRawDataset(...args, { forceFresh: 'unconditional' })
      ).rejects.toMatchObject({
        name: 'FinMindApiError',
        code: 'upstream_schema_error',
        status: null,
      })
      const calls = fetchMock.mock.calls.length
      expect(await fetchCustomFinMindRawDataset(...args)).toEqual(rows)
      expect(fetchMock).toHaveBeenCalledTimes(calls)
    }
  })
})
