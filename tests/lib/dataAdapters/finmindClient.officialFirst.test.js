import { T86_FIELDS } from '../../fixtures/twse-t86.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchFinMindDatasetState } from '../../../src/lib/dataAdapters/finmindClient.js'

const REQUEST_RANGE = { startDate: '2026-05-11', endDate: '2026-05-11' }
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

function mockJsonResponse(payload, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => payload,
  }
}

function twseInstitutionalPayload() {
  return {
    stat: 'OK',
    fields: T86_FIELDS,
    date: '20260511',
    data: [
      [
        '2330',
        '台積電',
        '1,000',
        '900',
        '100',
        '40',
        '10',
        '30',
        '50',
        '70',
        '-20',
        '30',
        '20',
        '5',
        '15',
        '25',
        '10',
        '15',
        '110',
      ],
    ],
  }
}

function tpexInstitutionalPayload() {
  return {
    stat: 'ok',
    tables: [
      {
        date: '115/05/11',
        data: [
          [
            '6488',
            '環球晶',
            '100',
            '80',
            '20',
            '40',
            '30',
            '10',
            '140',
            '110',
            '30',
            '70',
            '100',
            '-30',
            '20',
            '5',
            '15',
            '25',
            '10',
            '15',
            '45',
            '15',
            '30',
            '30',
          ],
        ],
      },
    ],
  }
}

describe('finmindClient official-first datasets', () => {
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

  it('institutional listed stock prefers TWSE', async () => {
    global.fetch = vi.fn().mockResolvedValue(mockJsonResponse(twseInstitutionalPayload()))

    const state = await fetchFinMindDatasetState('institutional', '2330', {
      ...REQUEST_RANGE,
      market: 'listed',
    })

    expect(state.provenance.source).toBe('twse')
    expect(state.data[0]).toMatchObject({
      date: '2026-05-11',
      foreign: 130,
      investment: -20,
      dealer: 30,
    })
    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(String(global.fetch.mock.calls[0][0])).toContain('/rwd/zh/fund/T86?')
  })

  it('institutional OTC stock prefers TPEx', async () => {
    global.fetch = vi.fn().mockResolvedValue(mockJsonResponse(tpexInstitutionalPayload()))

    const state = await fetchFinMindDatasetState('institutional', '6488', {
      ...REQUEST_RANGE,
      market: 'otc',
    })

    expect(state.provenance.source).toBe('tpex')
    expect(state.data[0]).toMatchObject({
      date: '2026-05-11',
      foreign: 30,
      investment: -30,
      dealer: 30,
    })
    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(String(global.fetch.mock.calls[0][0])).toContain('/www/zh-tw/insti/dailyTrade')
  })

  it('institutional falls back to FinMind on TWSE 404', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/rwd/zh/fund/T86')) {
        return mockJsonResponse({}, { ok: false, status: 404 })
      }
      if (url.includes('/api/finmind?')) {
        return mockJsonResponse({
          data: [{ date: '2026-05-10', foreign: 11, investment: -3, dealer: 2 }],
          source: 'finmind',
          fetchedAt: '2026-05-17T07:59:00.000Z',
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    const state = await fetchFinMindDatasetState('institutional', '2330', {
      ...REQUEST_RANGE,
      market: 'listed',
    })

    expect(state.provenance).toMatchObject({
      source: 'finmind',
      fallbackReason: 'twse-failed',
    })
    expect(state.data).toEqual([{ date: '2026-05-10', foreign: 11, investment: -3, dealer: 2 }])
    expect(global.fetch).toHaveBeenCalledTimes(2)
  })

  it('auto market fallback provenance defaults fallback source to twse-failed', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/rwd/zh/fund/T86')) {
        return mockJsonResponse({}, { ok: false, status: 404 })
      }
      if (url.includes('/www/zh-tw/insti/dailyTrade')) {
        return mockJsonResponse({}, { ok: false, status: 404 })
      }
      if (url.includes('/api/finmind?')) {
        return mockJsonResponse({
          data: [{ date: '2026-05-10', foreign: 11, investment: -3, dealer: 2 }],
          source: 'finmind',
          fetchedAt: '2026-05-17T07:59:00.000Z',
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    })

    const state = await fetchFinMindDatasetState('institutional', '2330', REQUEST_RANGE)

    expect(state.provenance).toMatchObject({
      source: 'finmind',
      fallbackReason: 'twse-failed',
    })
    expect(global.fetch).toHaveBeenCalledTimes(3)
  })

  it('cache preserves official provenance across hits', async () => {
    global.fetch = vi.fn().mockResolvedValue(mockJsonResponse(twseInstitutionalPayload()))

    const first = await fetchFinMindDatasetState('institutional', '2330', {
      ...REQUEST_RANGE,
      market: 'listed',
    })
    const second = await fetchFinMindDatasetState('institutional', '2330', {
      ...REQUEST_RANGE,
      market: 'listed',
    })

    expect(first.provenance).toMatchObject({ source: 'twse', freshness: 'live' })
    expect(second.provenance).toMatchObject({ source: 'twse', freshness: 'cached' })
    expect(second.data.provenance).toMatchObject({ source: 'twse', freshness: 'cached' })
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })

  it('forwards external abort signal to the route fetch request', async () => {
    vi.useRealTimers()
    const externalController = new AbortController()
    let fetchInit

    global.fetch = vi.fn(async (_input, init = {}) => {
      fetchInit = init
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            {
              date: '2026-05-10',
              foreign: 11,
              investment: -3,
              dealer: 2,
            },
          ],
          source: 'finmind',
          fetchedAt: '2026-05-17T07:59:00.000Z',
        }),
      }
    })

    const fetchPromise = fetchFinMindDatasetState(
      'institutional',
      '2330',
      {
        ...REQUEST_RANGE,
        market: 'listed',
      },
      { officialFirst: false, signal: externalController.signal, forceFresh: 'unconditional' }
    )

    await Promise.resolve()
    externalController.abort(new DOMException('manual abort', 'AbortError'))
    await fetchPromise

    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(fetchInit?.signal).toBeInstanceOf(AbortSignal)
    expect(fetchInit.signal?.aborted).toBe(true)
  })

  it('does not retry when fetch rejects with AbortError', async () => {
    const abortError = new DOMException('FinMind aborted', 'AbortError')
    global.fetch = vi.fn(async () => {
      throw abortError
    })

    await expect(
      fetchFinMindDatasetState(
        'institutional',
        '2330',
        {
          ...REQUEST_RANGE,
          market: 'listed',
        },
        { officialFirst: false }
      )
    ).rejects.toThrow(/FinMind aborted|AbortError/i)

    expect(global.fetch).toHaveBeenCalledTimes(1)
  })
})
