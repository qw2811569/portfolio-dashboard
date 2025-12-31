import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchFinMindDatasetState } from '../../../src/lib/dataAdapters/finmindClient.js'
import { _resetMarginCacheForTest } from '../../../api/_lib/twse-market-data.js'
import { marginPayload } from '../../fixtures/twse-margin.js'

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

function createFinMindMarginRows() {
  return Array.from({ length: 14 }, (_, index) => ({
    date: `2026-05-${String(15 - index).padStart(2, '0')}`,
    marginBuy: index + 1,
    marginSell: index,
    marginBalance: 1000 + index,
  }))
}

function twseMarginPayload(date = '20260515') {
  return marginPayload(date, [
    [
      '2330',
      '台積電',
      '10',
      '2',
      '1',
      '900',
      '907',
      '1000',
      '3',
      '4',
      '0',
      '50',
      '51',
      '100',
      '7',
      '',
    ],
  ])
}

function isOfficialUrl(input) {
  const url = String(input)
  return (
    url.includes('openapi.twse.com.tw') ||
    url.includes('www.twse.com.tw') ||
    url.includes('tpex.org.tw')
  )
}

describe('finmindClient official-first range handling', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-17T08:00:00.000Z'))
    installLocalStorage()
    // The official margin path now dedupes through a module-level TTL cache;
    // with frozen fake timers, entries from an earlier test (same date) stay
    // "fresh" and would suppress this test's fetch. Reset between tests.
    _resetMarginCacheForTest()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    global.fetch = originalFetch
    _resetMarginCacheForTest()
  })

  it('multi-day request (days:20) skips official-first and goes to FinMind directly', async () => {
    const officialProbeCalls = []
    const finmindRows = createFinMindMarginRows()
    global.fetch = vi.fn(async (input) => {
      if (isOfficialUrl(input)) {
        officialProbeCalls.push(input)
      }

      return mockJsonResponse({
        data: finmindRows,
        source: 'finmind',
        fetchedAt: '2026-05-17T07:59:00.000Z',
      })
    })

    const result = await fetchFinMindDatasetState('margin', '2330', {
      days: 20,
      startDate: '2026-04-27',
      endDate: '2026-05-15',
      market: 'listed',
    })

    const routeCalls = global.fetch.mock.calls.filter(([input]) =>
      String(input).startsWith('/api/finmind?')
    )
    expect(result.provenance.source).toBe('finmind')
    expect(officialProbeCalls).toHaveLength(0)
    expect(routeCalls).toHaveLength(1)
    expect(result.data).toHaveLength(14)
  })

  it('startDate only skips official-first and goes to FinMind directly', async () => {
    const officialProbeCalls = []
    const finmindRows = createFinMindMarginRows().slice(0, 2)
    global.fetch = vi.fn(async (input) => {
      if (isOfficialUrl(input)) officialProbeCalls.push(input)

      return mockJsonResponse({
        data: finmindRows,
        source: 'finmind',
        fetchedAt: '2026-05-17T07:59:00.000Z',
      })
    })

    const result = await fetchFinMindDatasetState('margin', '2330', {
      startDate: '2026-04-27',
      market: 'listed',
    })

    const routeCalls = global.fetch.mock.calls.filter(([input]) =>
      String(input).startsWith('/api/finmind?')
    )
    expect(result.provenance.source).toBe('finmind')
    expect(officialProbeCalls).toHaveLength(0)
    expect(routeCalls).toHaveLength(1)
    expect(result.data).toHaveLength(2)
  })

  it('startDate === endDate uses official-first', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/exchangeReport/MI_MARGN')) {
        return mockJsonResponse(twseMarginPayload())
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    const result = await fetchFinMindDatasetState('margin', '2330', {
      startDate: '2026-05-15',
      endDate: '2026-05-15',
      market: 'listed',
    })

    expect(result.provenance.source).toBe('twse')
    expect(result.data).toEqual([
      expect.objectContaining({
        date: '2026-05-15',
        marginBuy: 10,
        marginBalance: 907,
      }),
    ])
    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(String(global.fetch.mock.calls[0][0])).toContain('/exchangeReport/MI_MARGN')
  })

  it('days:1 explicit uses official-first for a single startDate', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/exchangeReport/MI_MARGN')) {
        return mockJsonResponse(twseMarginPayload())
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    const result = await fetchFinMindDatasetState('margin', '2330', {
      days: 1,
      startDate: '2026-05-15',
      market: 'listed',
    })

    expect(result.provenance.source).toBe('twse')
    expect(result.data).toEqual([
      expect.objectContaining({
        date: '2026-05-15',
        marginBuy: 10,
        marginBalance: 907,
      }),
    ])
    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(String(global.fetch.mock.calls[0][0])).toContain('/exchangeReport/MI_MARGN')
  })

  it('endDate only skips official-first and goes to FinMind directly', async () => {
    const officialProbeCalls = []
    const finmindRows = createFinMindMarginRows().slice(0, 2)
    global.fetch = vi.fn(async (input) => {
      if (isOfficialUrl(input)) officialProbeCalls.push(input)

      return mockJsonResponse({
        data: finmindRows,
        source: 'finmind',
        fetchedAt: '2026-05-17T07:59:00.000Z',
      })
    })

    const result = await fetchFinMindDatasetState('margin', '2330', {
      endDate: '2026-05-15',
      market: 'listed',
    })

    const routeCalls = global.fetch.mock.calls.filter(([input]) =>
      String(input).startsWith('/api/finmind?')
    )
    expect(result.provenance.source).toBe('finmind')
    expect(officialProbeCalls).toHaveLength(0)
    expect(routeCalls).toHaveLength(1)
    expect(result.data).toHaveLength(2)
  })
})
