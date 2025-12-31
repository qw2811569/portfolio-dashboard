// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setTimeout as delay } from 'node:timers/promises'

let readOfficial
beforeEach(async () => {
  vi.resetModules()
  readOfficial = (await import('../../../src/lib/dataAdapters/twseShareholdingAdapter.js'))
    .fetchShareholdingFromOfficial
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
const range = { startDate: '2026-01-05', endDate: '2026-01-06', market: 'listed' }
function payload(url, extra = {}) {
  const parsed = new URL(url)
  const date = parsed.searchParams.get('date')
  return {
    ok: true,
    status: 200,
    json: async () => ({
      stat: 'OK',
      date,
      data: [
        ['2330', 'fixture', '', '100', '20', '80', '20', '80', '100'],
        ['2331', 'fixture2', '', '100', '20', '80', '20', '80', '100'],
      ],
      ...extra,
    }),
  }
}

describe('#1327 shareholding transport boundary', () => {
  it('dedupes ALL-stock report by market/date across codes before global slot', async () => {
    const fetchImpl = vi.fn(async (url) => {
      await delay(5)
      return payload(url)
    })
    const results = await Promise.all([
      readOfficial('2330', { ...range, fetchImpl }),
      readOfficial('2331', { ...range, fetchImpl }),
    ])
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(results.map((rows) => rows.length)).toEqual([2, 2])
    expect(results[0][0].stockName).toBe('fixture')
    expect(results[1][0].stockName).toBe('fixture2')
  })
  it('different requests share process cap5, including custom policies', async () => {
    let active = 0
    let peak = 0
    const fetchImpl = vi.fn(async (url) => {
      peak = Math.max(peak, ++active)
      await delay(5)
      active -= 1
      return payload(url)
    })
    await Promise.all(
      Array.from({ length: 4 }, () =>
        readOfficial('2330', {
          ...range,
          endDate: '2026-01-09',
          fetchImpl,
          retryOptions: { maxAttempts: 1, minSpacingMs: 0 },
        })
      )
    )
    expect(fetchImpl).toHaveBeenCalledTimes(20)
    expect(peak).toBe(5)
  })
  it('failure entries and slots are released so subsequent requests can recover', async () => {
    let failed = true
    const fetchImpl = vi.fn(async (url) => {
      await delay(3)
      if (failed) throw new Error('fixture transport failure')
      return payload(url)
    })
    const initial = await Promise.all([
      readOfficial('2330', { ...range, fetchImpl }),
      readOfficial('2330', { ...range, fetchImpl }),
    ])
    expect(initial.every((rows) => rows.length === 0 && rows.isPartial)).toBe(true)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    failed = false
    expect(await readOfficial('2330', { ...range, fetchImpl })).toHaveLength(2)
    expect(fetchImpl).toHaveBeenCalledTimes(4)
  })
  it('fulfilled empty replies are evicted; later publication is visible', async () => {
    let empty = true
    const fetchImpl = vi.fn(async (url) => payload(url, empty ? { data: [] } : {}))
    expect(await readOfficial('2330', { ...range, fetchImpl })).toHaveLength(0)
    empty = false
    expect(await readOfficial('2330', { ...range, fetchImpl })).toHaveLength(2)
    expect(fetchImpl).toHaveBeenCalledTimes(4)
  })
  it('fetch implementations, timeout policies and recorder identities are isolated', async () => {
    const a = vi.fn(async (url) => {
      await delay(5)
      return payload(url)
    })
    const b = vi.fn(async (url) => {
      await delay(5)
      return payload(url)
    })
    await Promise.all([
      readOfficial('2330', { ...range, fetchImpl: a }),
      readOfficial('2330', { ...range, fetchImpl: b }),
      readOfficial('2330', { ...range, fetchImpl: a, timeoutMs: 2000 }),
      readOfficial('2330', { ...range, fetchImpl: a, silentDropRecorder: () => {} }),
    ])
    expect(a).toHaveBeenCalledTimes(6)
    expect(b).toHaveBeenCalledTimes(2)
  })
  it('queued abort never starts HTTP and cannot cancel another caller', async () => {
    let release
    const gate = new Promise((resolve) => {
      release = resolve
    })
    let entered = 0
    let reachedCap
    const cap = new Promise((resolve) => {
      reachedCap = resolve
    })
    const fetchImpl = vi.fn(async (url) => {
      if (++entered === 5) reachedCap()
      await gate
      return payload(url)
    })
    const blockers = readOfficial('2330', { ...range, endDate: '2026-01-09', fetchImpl })
    await cap
    const controller = new AbortController()
    const cancelled = readOfficial('2330', { ...range, signal: controller.signal, fetchImpl })
    const follower = readOfficial('2330', { ...range, fetchImpl })
    controller.abort()
    release()
    const [cancelledRows, followerRows] = await Promise.all([cancelled, follower, blockers])
    expect(cancelledRows).toHaveLength(0)
    expect(cancelledRows.isPartial).toBe(true)
    expect(followerRows).toHaveLength(2)
    expect(fetchImpl).toHaveBeenCalledTimes(5)
  })
  it.each(['listed', 'otc'])(
    'range rejects missing and mismatched payload date for %s',
    async (market) => {
      for (const date of [undefined, '20260106']) {
        const fetchImpl = vi.fn(async (url) =>
          market === 'listed'
            ? payload(url, {
                date,
                data:
                  new URL(url).searchParams.get('date') === '20260105'
                    ? [['2330', 'fixture', '', '100', '20', '80', '20', '80', '100']]
                    : [],
              })
            : {
                ok: true,
                status: 200,
                json: async () => ({
                  tables: [
                    {
                      date,
                      data:
                        new URL(url).searchParams.get('d') === '115/01/05'
                          ? [['1', '2330', 'fixture', '100', '20', '80', '20', '80', '100']]
                          : [],
                    },
                  ],
                }),
              }
        )
        const rows = await readOfficial('2330', {
          ...range,
          market,
          endDate: '2026-01-07',
          fetchImpl,
        })
        // The only non-empty reply belongs to January 5 but echoes January 6.
        expect(rows).toHaveLength(0)
      }
    }
  )

  it('per-range worker cap admits a single-day read before later range waves', async () => {
    const order = []
    let reachedCap
    const cap = new Promise((resolve) => {
      reachedCap = resolve
    })
    const fetchImpl = vi.fn(async (url) => {
      const date = new URL(url).searchParams.get('date')
      order.push(date)
      if (order.length === 5) reachedCap()
      await delay(4)
      return payload(url)
    })
    const slowRange = readOfficial('2330', {
      ...range,
      endDate: '2026-04-05',
      fetchImpl,
      retryOptions: { maxAttempts: 1, minSpacingMs: 0 },
    })
    await cap
    const single = readOfficial('2330', {
      ...range,
      startDate: '2026-04-10',
      endDate: '2026-04-10',
      fetchImpl,
      retryOptions: { maxAttempts: 1, minSpacingMs: 0 },
    })
    await Promise.all([slowRange, single])
    expect(order.indexOf('20260410')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('20260410')).toBeLessThanOrEqual(10)
  })
})
