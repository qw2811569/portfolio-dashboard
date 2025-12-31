// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Mock postTpexJson before adapter is loaded. vi.mock hoists above
// `import` statements, so the adapter (which imports postTpexJson)
// receives the stub for every call.
vi.mock('../../../src/lib/dataAdapters/twseOfficialUtils.js', async (importOriginal) => {
  const actual = /** @type {any} */ (await importOriginal())
  return {
    ...actual,
    postTpexJson: vi.fn(),
  }
})

import {
  fetchInstitutionalFromOfficial,
  _resetTpexInstiCacheForTest,
  _setTpexInstiClockForTest,
  _TPEX_INSTI_TTL_MS_FOR_TEST,
} from '../../../src/lib/dataAdapters/twseInstitutionalAdapter.js'
import { postTpexJson } from '../../../src/lib/dataAdapters/twseOfficialUtils.js'
import { _resetOfficialDailyLimiterForTest } from '../../../api/_lib/twse-official-daily-limiter.js'

describe('TPEx insti singleflight + short-TTL cache (Wave 2 Codex Round 12 v4)', () => {
  beforeEach(() => {
    _resetTpexInstiCacheForTest()
    _resetOfficialDailyLimiterForTest()
    _setTpexInstiClockForTest(null)
    vi.mocked(postTpexJson).mockReset()
  })

  afterEach(() => {
    _resetTpexInstiCacheForTest()
    _resetOfficialDailyLimiterForTest()
    _setTpexInstiClockForTest(null)
  })

  it('two OTC stocks same date → ONE upstream TPEx call, each filters own rows', async () => {
    const dayPayload = {
      tables: [
        {
          date: '2026-05-20',
          data: [
            // TPEx insti row shape: 24 columns; tests only need code at [0],
            // name at [1], and dummy values at the indices the normalizer
            // reads (4, 7, 8-13, 16, 19, 20-22, 23 → fields 10, 13, 22).
            [
              '6488',
              '環球晶',
              0,
              0,
              100,
              0,
              0,
              50,
              0,
              0,
              150,
              0,
              0,
              30,
              10,
              5,
              0,
              0,
              0,
              5,
              0,
              0,
              10,
              195,
            ],
            [
              '8069',
              '元太',
              0,
              0,
              200,
              0,
              0,
              80,
              0,
              0,
              280,
              0,
              0,
              60,
              20,
              8,
              0,
              0,
              0,
              12,
              0,
              0,
              20,
              360,
            ],
          ],
        },
      ],
    }
    vi.mocked(postTpexJson).mockResolvedValue(dayPayload)

    // Use range mode (startDate < endDate) so the OTC range path fires,
    // which exercises the singleflight via fetchOtcInstitutionalSingleDay.
    // But we want the SAME date for both stocks. Use a 1-day range.
    const sameDay = { startDate: '2026-05-20', endDate: '2026-05-21', market: 'otc' }

    const [r1, r2] = await Promise.all([
      fetchInstitutionalFromOfficial('6488', sameDay),
      fetchInstitutionalFromOfficial('8069', sameDay),
    ])

    // Singleflight dedupe: only ONE TPEx call (both holdings share it).
    // (The 2-day range fans out per day, but each day is deduped across
    // holdings via the same singleflight key.)
    const callsByDate = new Map()
    for (const call of vi.mocked(postTpexJson).mock.calls) {
      const date = String(call?.[1]?.date || '')
      callsByDate.set(date, (callsByDate.get(date) || 0) + 1)
    }
    // Each unique date should have been called once (not twice for both
    // 6488 and 8069).
    for (const [, count] of callsByDate) {
      expect(count).toBe(1)
    }

    // 6488 gets its filtered rows, 8069 gets its own.
    expect(r1.length).toBeGreaterThanOrEqual(1)
    expect(r1.every((row) => row.code === '6488')).toBe(true)
    expect(r2.length).toBeGreaterThanOrEqual(1)
    expect(r2.every((row) => row.code === '8069')).toBe(true)
    // Critical correctness (Codex Round 4 catch): the second stock did
    // NOT receive the first stock's filtered rows.
    expect(r2.every((row) => row.code !== '6488')).toBe(true)
  })

  it('TTL hit within window → no second fetch', async () => {
    let now = 1_000_000
    _setTpexInstiClockForTest(() => now)
    vi.mocked(postTpexJson).mockResolvedValue({
      tables: [{ date: '2026-05-21', data: [] }],
    })

    await fetchInstitutionalFromOfficial('6488', {
      startDate: '2026-05-21',
      endDate: '2026-05-22',
      market: 'otc',
    })
    const callsAfterFirst = vi.mocked(postTpexJson).mock.calls.length
    expect(callsAfterFirst).toBeGreaterThanOrEqual(1)

    now += _TPEX_INSTI_TTL_MS_FOR_TEST - 1000 // still within TTL
    await fetchInstitutionalFromOfficial('6488', {
      startDate: '2026-05-21',
      endDate: '2026-05-22',
      market: 'otc',
    })
    expect(vi.mocked(postTpexJson).mock.calls.length).toBe(callsAfterFirst) // cached
  })

  it('TTL expire → refetch', async () => {
    let now = 1_000_000
    _setTpexInstiClockForTest(() => now)
    vi.mocked(postTpexJson).mockResolvedValue({
      tables: [{ date: '2026-05-22', data: [] }],
    })

    await fetchInstitutionalFromOfficial('6488', {
      startDate: '2026-05-22',
      endDate: '2026-05-23',
      market: 'otc',
    })
    const callsAfterFirst = vi.mocked(postTpexJson).mock.calls.length
    expect(callsAfterFirst).toBeGreaterThanOrEqual(1)

    now += _TPEX_INSTI_TTL_MS_FOR_TEST + 1 // past TTL
    await fetchInstitutionalFromOfficial('6488', {
      startDate: '2026-05-22',
      endDate: '2026-05-23',
      market: 'otc',
    })
    expect(vi.mocked(postTpexJson).mock.calls.length).toBeGreaterThan(callsAfterFirst) // refetched
  })

  it('singleflight reject cleanup: map cleaned, next call refetches', async () => {
    let attempt = 0
    vi.mocked(postTpexJson).mockImplementation(async () => {
      attempt += 1
      if (attempt === 1) throw new Error('TPEx 500')
      return { tables: [{ date: '2026-05-23', data: [] }] }
    })

    // The first call's hard error surfaces as fallback provenance, not a
    // rejected promise (adapter catches per-day errors and produces a
    // fallback array).
    await fetchInstitutionalFromOfficial('6488', {
      startDate: '2026-05-23',
      endDate: '2026-05-24',
      market: 'otc',
    })
    const callsAfterFirst = vi.mocked(postTpexJson).mock.calls.length
    expect(callsAfterFirst).toBeGreaterThanOrEqual(1)

    // Subsequent call: the rejected singleflight entry was cleaned up,
    // so this hits the upstream again (now succeeds) instead of returning
    // the cached rejection.
    await fetchInstitutionalFromOfficial('6488', {
      startDate: '2026-05-23',
      endDate: '2026-05-24',
      market: 'otc',
    })
    expect(vi.mocked(postTpexJson).mock.calls.length).toBeGreaterThan(callsAfterFirst)
  })
})
