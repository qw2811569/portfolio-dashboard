import { describe, it, expect, vi, afterEach } from 'vitest'

import {
  runWarmer,
  shouldMarkWarmSuccess,
  weekdaysSinceEpoch,
} from '../../../api/cron/warm-finmind-dataset.js'
import { warmFixture } from '../../fixtures/finmind-warm.js'
import { loadPortfolioHoldings } from '../../../api/cron/snapshot-portfolios.js'

afterEach(() => {
  vi.useRealTimers()
})

function mondayAfternoon() {
  vi.setSystemTime(new Date('2026-05-18T09:00:00.000Z')) // Mon 17:00 Taipei
}
function okWarmResponse(url) {
  return { ok: true, json: async () => warmFixture(url) }
}

describe('warm-finmind whole-run deadline (Codex #3)', () => {
  it('defers the remaining codes once the run budget is spent (returns to write its marker)', async () => {
    mondayAfternoon()
    let clock = 0
    const fetchImpl = vi.fn(async (url) => {
      clock += 40
      return okWarmResponse(url)
    })
    const result = await runWarmer({
      dataset: 'institutional',
      codes: ['1', '2', '3', '4', '5'],
      origin: 'http://localhost',
      perStockPauseMs: 0,
      isTradingDay: true,
      fetchImpl,
      nowMsFn: () => clock,
      runBudgetMs: 100,
      runReserveMs: 30, // threshold = 70ms elapsed
    })
    expect(result.warmed).toBe(2)
    expect(result.deferred).toBe(3)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('does NOT defer when the budget comfortably covers every code', async () => {
    mondayAfternoon()
    const fetchImpl = vi.fn(async (url) => okWarmResponse(url))
    const result = await runWarmer({
      dataset: 'institutional',
      codes: ['1', '2', '3'],
      origin: 'http://localhost',
      perStockPauseMs: 0,
      isTradingDay: true,
      fetchImpl,
      nowMsFn: () => 0,
      runBudgetMs: 100,
      runReserveMs: 30,
    })
    expect(result.warmed).toBe(3)
    expect(result.deferred).toBe(0)
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it('rotates the processed window by the run day so an overloaded run never starves the SAME tail', async () => {
    const codeOf = (url) => new URL(url).searchParams.get('code')
    const runOn = async (isoDay) => {
      const seen = []
      const fetchImpl = vi.fn(async (url) => {
        seen.push(codeOf(url))
        return okWarmResponse(url)
      })
      await runWarmer({
        dataset: 'institutional',
        codes: ['A', 'B', 'C', 'D', 'E'],
        origin: 'http://localhost',
        perStockPauseMs: 0,
        isTradingDay: true,
        fetchImpl,
        now: new Date(isoDay),
      })
      return seen
    }
    const day1 = await runOn('2026-05-18T09:00:00.000Z')
    const day2 = await runOn('2026-05-19T09:00:00.000Z')
    expect(day1.length).toBe(5)
    expect(day2.length).toBe(5)
    // Consecutive days start the warmed window at a different code (rotation), so no fixed tail is skipped.
    expect(day2[0]).not.toBe(day1[0])
    // Still covers every code each run (rotation is a reorder, not a drop).
    expect(new Set(day1)).toEqual(new Set(['A', 'B', 'C', 'D', 'E']))
  })

  it('under SUSTAINED Mon–Fri overload (1-code prefix, 7 codes) every code is eventually the warmed prefix (Codex P1a-tail)', async () => {
    // The timer fires only on weekdays, so a calendar-day rotation would permanently skip the 2 weekend residues
    // and starve codes when len is divisible by the weekly skip. The weekday-run rotation must select all 7.
    const codes = ['A', 'B', 'C', 'D', 'E', 'F', 'G']
    // 14 consecutive weekdays (skipping the two weekends between them).
    const weekdays = [
      '2026-05-18',
      '2026-05-19',
      '2026-05-20',
      '2026-05-21',
      '2026-05-22',
      '2026-05-25',
      '2026-05-26',
      '2026-05-27',
      '2026-05-28',
      '2026-05-29',
      '2026-06-01',
      '2026-06-02',
      '2026-06-03',
      '2026-06-04',
    ]
    const firstEach = []
    for (const day of weekdays) {
      const seen = []
      let clock = 0
      const fetchImpl = vi.fn(async (url) => {
        seen.push(new URL(url).searchParams.get('code'))
        clock += 100 // one warmStock exhausts the tight budget → warm exactly the rotated prefix, defer the rest
        return okWarmResponse(url)
      })
      await runWarmer({
        dataset: 'institutional',
        codes: [...codes],
        origin: 'http://localhost',
        perStockPauseMs: 0,
        isTradingDay: true,
        fetchImpl,
        now: new Date(`${day}T09:00:00.000Z`),
        nowMsFn: () => clock,
        runBudgetMs: 150,
        runReserveMs: 60, // threshold = 90ms → 1 warmStock (100ms) then defer
      })
      firstEach.push(seen[0])
    }
    expect(new Set(firstEach)).toEqual(new Set(codes)) // no code permanently starved
  })
})

describe('weekdaysSinceEpoch (rotation advances per eligible weekday run, not per calendar day)', () => {
  it('advances by exactly 1 between consecutive weekday runs, INCLUDING across a weekend (no residue skipped)', () => {
    const at = (iso) => weekdaysSinceEpoch(new Date(`${iso}T12:00:00.000Z`).getTime())
    const thu = at('2026-05-21')
    const fri = at('2026-05-22')
    const mon = at('2026-05-25') // next run after Fri (Sat/Sun have no run)
    const tue = at('2026-05-26')
    expect(fri - thu).toBe(1) // consecutive weekday runs advance by 1
    expect(mon - fri).toBe(1) // across the weekend it is +1, NOT +3 — so the rotation offset never skips a residue
    expect(tue - mon).toBe(1)
  })
})

describe('shouldMarkWarmSuccess (honest marker — no stale-green on deferral, Codex P1)', () => {
  it('is FALSE when the run deferred codes — an incomplete warm must not advance lastSuccessAt', () => {
    expect(shouldMarkWarmSuccess({ applicable: true, failures: [], deferred: 5, warmed: 2 })).toBe(
      false
    )
  })
  it('is TRUE only for a complete warm (zero deferred, zero failures, some warmed)', () => {
    expect(shouldMarkWarmSuccess({ applicable: true, failures: [], deferred: 0, warmed: 3 })).toBe(
      true
    )
  })
  it('is FALSE with failures or nothing warmed', () => {
    expect(
      shouldMarkWarmSuccess({ applicable: true, failures: [{}], deferred: 0, warmed: 3 })
    ).toBe(false)
    expect(shouldMarkWarmSuccess({ applicable: true, failures: [], deferred: 0, warmed: 0 })).toBe(
      false
    )
  })
})

describe('snapshot-portfolios list bounded end-to-end (Codex #2 — raceDeadline, not just abortSignal)', () => {
  it('abandons a stalled active-portfolio list instead of hanging the run (SDK retry cannot outlast it)', async () => {
    vi.useFakeTimers()
    try {
      const listImpl = vi.fn(() => new Promise(() => {})) // never settles (models the @vercel/blob retry hang)
      const settled = loadPortfolioHoldings('demoinsider', {
        token: 'tok',
        origin: 'http://localhost',
        listImpl,
      }).then(
        () => ({ ok: true }),
        (err) => ({ err })
      )
      await vi.advanceTimersByTimeAsync(31_000) // past UPSTREAM_FETCH_TIMEOUT_MS (30s)
      const outcome = await settled
      expect(outcome.err).toBeInstanceOf(Error)
      expect(String(outcome.err.message)).toMatch(/deadline/)
    } finally {
      vi.useRealTimers()
    }
  })
})
