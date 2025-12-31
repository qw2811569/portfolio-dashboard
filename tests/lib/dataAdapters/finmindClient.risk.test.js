import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  fetchFinMindDatasetState,
  fetchStockDossierData,
} from '../../../src/lib/dataAdapters/finmindAdapter.js'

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
}

function mockJsonResponse(payload, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => payload,
  }
}

// B-032 (full-sweep 2026-05-25): the risk adapter routes through
// `/api/twse-announcement?source=...&type=...` in the browser and
// hits `openapi.twse.com.tw/v1/announcement/...` directly server-side.
// Mock matchers below recognise BOTH transports so the tests stay
// transport-agnostic — what matters is which risk type is asked.
function classifyRiskRequest(url) {
  if (url.includes('/announcement/notice') || url.includes('type=warning')) return 'warning'
  if (url.includes('/announcement/punish') || url.includes('type=disposition')) return 'disposition'
  if (url.includes('/announcement/measures') || url.includes('type=measures')) return 'measures'
  return null
}

function mockRiskDispositionFetch() {
  global.fetch = vi.fn(async (input) => {
    const url = String(input)
    const kind = classifyRiskRequest(url)
    if (kind === 'warning' || kind === 'measures') {
      return mockJsonResponse([])
    }
    if (kind === 'disposition') {
      return mockJsonResponse([
        {
          Date: '1150516',
          Code: '2330',
          Name: '台積電',
          DispositionPeriod: '115/05/16~115/05/17',
          ReasonsOfDisposition: '處置條件',
        },
      ])
    }
    throw new Error(`unexpected fetch ${url}`)
  })
}

function mockTwseRiskEmpty() {
  global.fetch = vi.fn(async (input) => {
    const url = String(input)
    if (classifyRiskRequest(url) != null) {
      return mockJsonResponse([])
    }
    throw new Error(`unexpected fetch ${url}`)
  })
}

function mockTwseRiskFailure() {
  global.fetch = vi.fn(async (input) => {
    const url = String(input)
    if (classifyRiskRequest(url) != null) {
      return mockJsonResponse({}, { ok: false, status: 500 })
    }
    throw new Error(`unexpected fetch ${url}`)
  })
}

async function settleWithFakeRetryTimers(promise) {
  await vi.runAllTimersAsync()
  return promise
}

describe('finmindClient risk dossier wiring', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-17T08:00:00.000Z'))
    installLocalStorage()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    global.fetch = originalFetch
  })

  it('production fetchStockDossierData includes risk for listed stock', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      const kind = classifyRiskRequest(url)
      if (kind === 'warning') {
        return mockJsonResponse([
          {
            Date: '1150517',
            Code: '2330',
            Name: '台積電',
            NumberOfAnnouncement: '1',
            TradingInfoForAttention: '股價異常波動',
          },
        ])
      }
      if (kind === 'disposition' || kind === 'measures') {
        return mockJsonResponse([])
      }
      if (url.includes('/api/finmind?')) {
        return mockJsonResponse({
          data: [],
          source: 'finmind',
          fetchedAt: '2026-05-17T08:00:00.000Z',
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    const result = await fetchStockDossierData('2330', {
      forceFresh: true,
      market: 'listed',
    })

    expect(result.risk.active.length).toBeGreaterThan(0)
    expect(result.risk.active[0]).toMatchObject({
      code: '2330',
      name: '台積電',
      type: 'warning',
      startDate: '2026-05-17',
      endDate: '2026-05-17',
      daysRemaining: 0,
    })
    expect(result.risk.source.source).toBe('twse')
    expect(result.risk.source.freshness).toBe('live')
    expect(global.fetch.mock.calls.some((call) => String(call[0]).includes('dataset=risk'))).toBe(
      false
    )
  })

  it('risk cache key includes Taipei today (regenerates after midnight)', async () => {
    mockRiskDispositionFetch()

    vi.setSystemTime(new Date('2026-05-16T15:50:00.000Z')) // 2026-05-16 23:50 Taipei
    const first = await fetchFinMindDatasetState('risk', '2330', { market: 'listed' })

    vi.setSystemTime(new Date('2026-05-16T16:10:00.000Z')) // 2026-05-17 00:10 Taipei
    const second = await fetchFinMindDatasetState('risk', '2330', { market: 'listed' })

    expect(first.data[0]).toMatchObject({
      type: 'disposition',
      startDate: '2026-05-16',
      endDate: '2026-05-17',
      daysRemaining: 1,
    })
    expect(second.data[0]).toMatchObject({
      type: 'disposition',
      startDate: '2026-05-16',
      endDate: '2026-05-17',
      daysRemaining: 0,
    })
    expect(global.fetch).toHaveBeenCalledTimes(6)
    expect(new Set(localStorage.setItem.mock.calls.map(([key]) => key))).toEqual(
      new Set(['fm-cache-route-risk-2330-2026-05-16', 'fm-cache-route-risk-2330-2026-05-17'])
    )
  })

  it('risk cache key stays same within same Taipei day', async () => {
    mockRiskDispositionFetch()

    vi.setSystemTime(new Date('2026-05-15T16:10:00.000Z')) // 2026-05-16 00:10 Taipei
    const first = await fetchFinMindDatasetState('risk', '2330', { market: 'listed' })

    vi.setSystemTime(new Date('2026-05-15T16:20:00.000Z')) // 2026-05-16 00:20 Taipei
    const second = await fetchFinMindDatasetState('risk', '2330', { market: 'listed' })

    expect(first.data[0].daysRemaining).toBe(1)
    expect(second.data[0].daysRemaining).toBe(1)
    expect(global.fetch).toHaveBeenCalledTimes(3)
    expect(localStorage.setItem).toHaveBeenCalledTimes(1)
    expect(localStorage.setItem.mock.calls[0][0]).toBe('fm-cache-route-risk-2330-2026-05-16')
  })

  it('caches empty risk result · second same-day call hits cache', async () => {
    mockTwseRiskEmpty()

    const first = await fetchFinMindDatasetState('risk', '2330', { market: 'listed' })
    const firstFetchCount = global.fetch.mock.calls.length
    const [cacheKey, rawCachePayload] = localStorage.setItem.mock.calls[0]
    const cachePayload = JSON.parse(rawCachePayload)

    const second = await fetchFinMindDatasetState('risk', '2330', { market: 'listed' })

    expect(first.data).toEqual([])
    expect(first.provenance).toMatchObject({ source: 'twse', freshness: 'live' })
    expect(firstFetchCount).toBe(3)
    expect(global.fetch.mock.calls.length).toBe(firstFetchCount)
    expect(second.data).toEqual([])
    expect(second.provenance).toMatchObject({ source: 'twse', freshness: 'cached' })
    expect(cacheKey).toBe('fm-cache-route-risk-2330-2026-05-17')
    expect(cachePayload).toEqual({
      data: [],
      ts: expect.any(Number),
      provenance: expect.objectContaining({
        source: 'twse',
        freshness: 'live',
        fallbackReason: null,
      }),
    })
  })

  it('does not cache failed empty risk result', async () => {
    mockTwseRiskFailure()

    const first = await settleWithFakeRetryTimers(
      fetchFinMindDatasetState('risk', '2330', { market: 'listed' })
    )
    const firstFetchCount = global.fetch.mock.calls.length
    const second = await settleWithFakeRetryTimers(
      fetchFinMindDatasetState('risk', '2330', { market: 'listed' })
    )

    expect(first.data).toEqual([])
    expect(first.provenance).toMatchObject({
      source: 'twse',
      freshness: 'fallback',
      fallbackReason: 'http-5xx',
    })
    expect(second.data).toEqual([])
    expect(firstFetchCount).toBe(9)
    expect(global.fetch.mock.calls.length).toBe(18)
    expect(localStorage.setItem).not.toHaveBeenCalled()
  })
})
