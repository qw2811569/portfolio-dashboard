// @ts-check
import { T86_FIELDS } from '../fixtures/twse-t86.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  fetchInstitutionalInvestorsDeduped,
  _resetT86CacheForTest,
  _setT86ClockForTest,
  _T86_ALL_STOCK_TTL_MS_FOR_TEST,
} from '../../api/_lib/twse-market-data.js'
import { _resetOfficialDailyLimiterForTest } from '../../api/_lib/twse-official-daily-limiter.js'

const originalFetch = global.fetch
const noRetrySpacingOptions = { retryOptions: { minSpacingMs: 0 } }

function mockResp(payload, { ok = true } = {}) {
  return {
    ok,
    status: ok ? 200 : 500,
    json: async () => payload,
  }
}

function defer() {
  let resolve, reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flushMicrotasks(turns = 20) {
  for (let i = 0; i < turns; i += 1) await Promise.resolve()
}

describe('T86 singleflight + short-TTL cache (Wave 2 Codex Round 12 v4)', () => {
  beforeEach(() => {
    _resetT86CacheForTest()
    _resetOfficialDailyLimiterForTest()
    _setT86ClockForTest(null)
  })

  afterEach(() => {
    _resetT86CacheForTest()
    _resetOfficialDailyLimiterForTest()
    _setT86ClockForTest(null)
    global.fetch = originalFetch
    vi.restoreAllMocks()
  })

  it('#1054: a T86 shape mismatch rejects and is NOT cached — the next call refetches instead of replaying a failure or an empty list', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        mockResp({ stat: 'OK', date: '20260520', fields: T86_FIELDS, unexpected: true })
      )
      .mockResolvedValueOnce(
        mockResp({ stat: 'OK', date: '20260520', fields: T86_FIELDS, data: [] })
      )
    const silentDropRecorder = vi.fn().mockResolvedValue(undefined)

    const first = await fetchInstitutionalInvestorsDeduped('2026-05-20', {
      fetchImpl,
      silentDropRecorder,
      ...noRetrySpacingOptions,
    }).then(
      () => null,
      (error) => error
    )
    expect(first).toMatchObject({ name: 'ShapeMismatchError', code: 'shape_mismatch' })

    await expect(
      fetchInstitutionalInvestorsDeduped('2026-05-20', {
        fetchImpl,
        silentDropRecorder,
        ...noRetrySpacingOptions,
      })
    ).resolves.toEqual([])
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('singleflight: two concurrent same-date calls → one underlying fetch', async () => {
    let fetchCount = 0
    const gate = defer()
    const fetchImpl = vi.fn(async () => {
      fetchCount += 1
      await gate.promise
      return mockResp({
        stat: 'OK',
        date: '20260520',
        fields: T86_FIELDS,
        data: [
          [
            '2330',
            '台積電',
            '1000',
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
      })
    })

    const a = fetchInstitutionalInvestorsDeduped('2026-05-20', {
      fetchImpl,
      ...noRetrySpacingOptions,
    })
    const b = fetchInstitutionalInvestorsDeduped('2026-05-20', {
      fetchImpl,
      ...noRetrySpacingOptions,
    })
    // Drain microtasks enough for the IIFE body to reach the fetchImpl
    // call (await acquireOfficialDailySlot → await fetchInstitutionalInvestors
    // → fetchImpl runs synchronously inside it before its own first await).
    await flushMicrotasks()
    expect(fetchCount).toBe(1)
    gate.resolve()
    const [aRows, bRows] = await Promise.all([a, b])
    expect(fetchCount).toBe(1)
    expect(Array.isArray(aRows)).toBe(true)
    expect(Array.isArray(bRows)).toBe(true)
    // Same promise → same array reference
    expect(aRows).toBe(bRows)
  })

  it('singleflight reject: Map cleaned, next call refetches', async () => {
    let fetchCount = 0
    let rejectFirst = true
    const fetchImpl = vi.fn(async () => {
      fetchCount += 1
      if (rejectFirst) {
        rejectFirst = false
        throw new Error('upstream 500')
      }
      return mockResp({ stat: 'OK', date: '20260521', fields: T86_FIELDS, data: [] })
    })

    // First call fails.
    await expect(
      fetchInstitutionalInvestorsDeduped('2026-05-21', {
        fetchImpl,
        ...noRetrySpacingOptions,
      })
    ).rejects.toThrow('upstream 500')
    expect(fetchCount).toBe(1)

    // Second call must retry (not return the cached rejected promise).
    const rows = await fetchInstitutionalInvestorsDeduped('2026-05-21', {
      fetchImpl,
      ...noRetrySpacingOptions,
    })
    expect(fetchCount).toBe(2)
    expect(rows).toEqual([])
  })

  it('short-TTL cache: hit within TTL → no refetch', async () => {
    let now = 1_000_000
    _setT86ClockForTest(() => now)
    let fetchCount = 0
    const fetchImpl = vi.fn(async () => {
      fetchCount += 1
      return mockResp({ stat: 'OK', date: '20260522', fields: T86_FIELDS, data: [] })
    })

    await fetchInstitutionalInvestorsDeduped('2026-05-22', {
      fetchImpl,
      ...noRetrySpacingOptions,
    })
    expect(fetchCount).toBe(1)

    // Advance clock by less than TTL.
    now += _T86_ALL_STOCK_TTL_MS_FOR_TEST - 1000
    await fetchInstitutionalInvestorsDeduped('2026-05-22', {
      fetchImpl,
      ...noRetrySpacingOptions,
    })
    expect(fetchCount).toBe(1) // cached
  })

  it('#1054 R4: the exact T86 closed-day sentinel resolves [] once and is served from the TTL cache without a refetch or a ledger entry', async () => {
    let now = 1_000_000
    _setT86ClockForTest(() => now)
    const silentDropRecorder = vi.fn().mockResolvedValue(undefined)
    const fetchImpl = vi.fn(async () => mockResp({ stat: '很抱歉，沒有符合條件的資料!', total: 0 }))

    const first = await fetchInstitutionalInvestorsDeduped('2026-06-14', {
      fetchImpl,
      silentDropRecorder,
      ...noRetrySpacingOptions,
    })
    expect(first).toEqual([])
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    now += Math.floor(_T86_ALL_STOCK_TTL_MS_FOR_TEST / 2)
    const second = await fetchInstitutionalInvestorsDeduped('2026-06-14', {
      fetchImpl,
      silentDropRecorder,
      ...noRetrySpacingOptions,
    })
    expect(second).toEqual([])
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(silentDropRecorder).not.toHaveBeenCalled()
  })

  it('short-TTL cache: expire → refetch', async () => {
    let now = 1_000_000
    _setT86ClockForTest(() => now)
    let fetchCount = 0
    const fetchImpl = vi.fn(async () => {
      fetchCount += 1
      return mockResp({ stat: 'OK', date: '20260523', fields: T86_FIELDS, data: [] })
    })

    await fetchInstitutionalInvestorsDeduped('2026-05-23', {
      fetchImpl,
      ...noRetrySpacingOptions,
    })
    expect(fetchCount).toBe(1)

    // Advance clock past TTL.
    now += _T86_ALL_STOCK_TTL_MS_FOR_TEST + 1
    await fetchInstitutionalInvestorsDeduped('2026-05-23', {
      fetchImpl,
      ...noRetrySpacingOptions,
    })
    expect(fetchCount).toBe(2) // refetched
  })

  it('different dates do not share singleflight or cache', async () => {
    let fetchCount = 0
    const fetchImpl = vi.fn(async (url) => {
      fetchCount += 1
      const dateMatch = String(url).match(/date=(\d{8})/)
      return mockResp({
        stat: 'OK',
        date: dateMatch?.[1] || '',
        fields: T86_FIELDS,
        data: [],
      })
    })
    await Promise.all([
      fetchInstitutionalInvestorsDeduped('2026-05-24', {
        fetchImpl,
        ...noRetrySpacingOptions,
      }),
      fetchInstitutionalInvestorsDeduped('2026-05-25', {
        fetchImpl,
        ...noRetrySpacingOptions,
      }),
    ])
    expect(fetchCount).toBe(2)
  })

  it('identity guard: stale promise finally does not erase fresh entry', async () => {
    // Codex Wave 2+3 R1 mutation finding: the prior version of this
    // test only proved normal same-promise sharing + TTL hit, not the
    // race the `=== promise` identity guard actually protects.
    //
    // Mutation: remove the identity guard so the `.finally` blindly
    // deletes from `inFlightT86`.
    //
    // Scenario this test creates:
    //   1. p1 launched (will REJECT — so t86Cache never gets
    //      populated and step 5 won't short-circuit via cache hit)
    //   2. Map cleared while p1 is still in-flight (proxy for the
    //      TTL-expire-mid-flight / module-reset interleaving)
    //   3. p2 launched, freshly registered in the now-empty map
    //   4. p1 rejects → its finally tries `delete(key)`
    //      WITH guard: no-op because map[key] is now p2 (not p1)
    //      WITHOUT guard: p2's entry is erased
    //   5. p3 launched with same key: with guard, attaches to p2
    //      (fetchCount stays at 2); without guard, finds no
    //      existing entry, creates a new fetch (fetchCount becomes 3)
    let fetchCount = 0
    const gates = [defer(), defer()]
    const shouldReject = [true, false] // p1 rejects, p2 resolves
    const fetchImpl = vi.fn(async () => {
      const idx = fetchCount
      fetchCount += 1
      await gates[idx].promise
      if (shouldReject[idx]) throw new Error(`p${idx + 1} upstream error`)
      return mockResp({
        stat: 'OK',
        date: '20260526',
        fields: T86_FIELDS,
        data: [['ROW' + idx, '', ...Array(17).fill('0')]],
      })
    })

    // Step 1: launch p1 (will reject).
    const p1 = fetchInstitutionalInvestorsDeduped('2026-05-26', {
      fetchImpl,
      ...noRetrySpacingOptions,
    })
    p1.catch(() => {}) // swallow to avoid unhandled-rejection noise
    await flushMicrotasks()
    expect(fetchCount).toBe(1)

    // Step 2: clear the map while p1 is in-flight.
    _resetT86CacheForTest()

    // Step 3: launch p2.
    const p2 = fetchInstitutionalInvestorsDeduped('2026-05-26', {
      fetchImpl,
      ...noRetrySpacingOptions,
    })
    await flushMicrotasks()
    expect(fetchCount).toBe(2)

    // Step 4: reject p1. Its finally MUST NOT delete p2's entry.
    gates[0].reject(new Error('p1 upstream error'))
    await p1.catch(() => {})
    // Yield enough for p1's finally to run.
    await flushMicrotasks()

    // Step 5: launch p3. With guard, p3 attaches to p2 (count=2).
    // Without guard, p3 sees empty map and creates a new fetch
    // (count=3) — and would also error since gates[2] is undefined.
    const p3 = fetchInstitutionalInvestorsDeduped('2026-05-26', {
      fetchImpl,
      ...noRetrySpacingOptions,
    })
    p3.catch(() => {}) // swallow in case mutation runs
    await flushMicrotasks()
    expect(fetchCount).toBe(2)

    // Drain.
    gates[1].resolve()
    await Promise.all([p2.catch(() => {}), p3.catch(() => {})])
  })
})
