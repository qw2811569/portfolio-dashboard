import { describe, expect, it } from 'vitest'
import {
  buildChipsSeriesSnapshots,
  computeChipsDeltaMutationBaseline,
  runChipsMutationGate as runGateRaw,
  reconcileChipRow,
  reconcileSnapshotCrossSource,
  runChipsCorrectnessGate as runCorrectnessRaw,
  CHIPS_MUTATION_FIELD_SPECS,
  DEFAULT_RECONCILE_TOLERANCE,
} from '../../scripts/lib/chips-correctness-gate.mjs'
import { countTradingDaysBetween, isTradingDay } from '../../src/lib/market.js'

// Helper: a daily snapshot from a {code: {inst,margin,big}} map.
const snap = (date, holdings) => ({ date, holdings })

// The gate takes the calendar as a dependency so it stays pure; tests hand it the
// same one production uses, so "one trading day apart" means the same thing here.
const runChipsMutationGate = (input) =>
  runGateRaw({ tradingDaysBetween: countTradingDaysBetween, ...input })
const runChipsCorrectnessGate = (input) =>
  runCorrectnessRaw({ tradingDaysBetween: countTradingDaysBetween, ...input })

// Consecutive Taiwan trading days. Fixtures date their snapshots on the same
// calendar production uses, because "is this pair one day apart" is now answered by
// that calendar rather than by position in an array — placeholder labels like `d0`
// cannot be placed on it and would make every pair unusable.
const TRADING_DAYS = (() => {
  const out = []
  const cursor = new Date('2026-06-01T00:00:00Z') // Monday
  while (out.length < 40) {
    const key = cursor.toISOString().slice(0, 10)
    if (isTradingDay(key)) out.push(key)
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return out
})()
/** @param {number} i */
const day = (i) => TRADING_DAYS[i]


describe('buildChipsSeriesSnapshots', () => {
  it('builds per-stock ordered series, skipping null/absent values', () => {
    const ordered = [
      snap('2026-06-01', { '2330': { inst: 100, margin: 1, big: 0.5 } }),
      snap('2026-06-02', { '2330': { inst: 200, margin: null, big: 0.6 } }), // margin hole
      snap('2026-06-03', { '2454': { inst: 5 } }), // 2330 absent this day
    ]
    const series = buildChipsSeriesSnapshots(ordered, ['2330'])
    expect(series).toHaveLength(1)
    expect(series[0].code).toBe('2330')
    expect(series[0].series.inst).toEqual([100, 200]) // day3 absent
    expect(series[0].series.margin).toEqual([1]) // day2 null skipped
    expect(series[0].series.big).toEqual([0.5, 0.6])
    expect(series[0].asOf.big).toEqual([null, null])
  })

  it('records which snapshot each collected value came from, per field', () => {
    // Holes differ per field, so the three series drift out of step. A single
    // shared index would line margin's values up against inst's days.
    const ordered = [
      snap(day(0), { '2330': { inst: 100, margin: 1, big: 0.5 } }),
      snap(day(1), { '2330': { inst: 200, margin: null, big: 0.6 } }),
      snap(day(2), { '2454': { inst: 5 } }),
      snap(day(3), { '2330': { inst: 300, margin: 2, big: 0.7 } }),
    ]
    const [s] = buildChipsSeriesSnapshots(ordered, ['2330'])
    expect(s.series.inst).toEqual([100, 200, 300])
    expect(s.sourceIndex.inst).toEqual([0, 1, 3])
    expect(s.series.margin).toEqual([1, 2])
    expect(s.sourceIndex.margin).toEqual([0, 3])
    expect(s.sourceIndex.big).toEqual([0, 1, 3])
  })

  it('defaults codes to the union across all snapshots', () => {
    const series = buildChipsSeriesSnapshots([
      snap(day(1), { A: { inst: 1 } }),
      snap(day(2), { B: { inst: 2 } }),
    ])
    expect(series.map((s) => s.code).sort()).toEqual(['A', 'B'])
  })
})

describe('computeChipsDeltaMutationBaseline scoping', () => {
  // Both scoping rules are what stop a departed stock from setting the bar and a
  // move from being measured against itself. Defaulting them to "off" would let a
  // future caller silently get the old, wrong behaviour back — the same failure
  // this work exists to remove — so the function refuses to run without them.
  it('refuses to build a baseline without an explicit scope', () => {
    const series = buildChipsSeriesSnapshots([
      snap(day(0), { A: { inst: 1000 } }),
      snap(day(1), { A: { inst: 1100 } }),
    ])
    // Match each guard's own wording. Without the guards these calls still throw —
    // a TypeError from dereferencing the missing option — and a pattern that only
    // looks for the identifier would accept that as proof the guard exists.
    expect(() => computeChipsDeltaMutationBaseline(series)).toThrow(/requires opts\.activeCodes/)
    expect(() =>
      computeChipsDeltaMutationBaseline(series, CHIPS_MUTATION_FIELD_SPECS, { activeCodes: new Set(['A']) })
    ).toThrow(/requires opts\.endpointIndex/)
  })
})

describe('runChipsMutationGate calendar dependency', () => {
  // Deciding whether two readings are one trading day apart is the difference
  // between today's move and a multi-day accumulation. Guessing it — or defaulting
  // to a second, private calendar — is how the accumulation got reported as an
  // outlier, so the gate refuses to run without the project's calendar.
  it('refuses to run without a trading-day calendar', () => {
    const ordered = [
      snap(day(0), { A: { inst: 1000 } }),
      snap(day(1), { A: { inst: 1100 } }),
    ]
    // Match the guard's own wording, not just the identifier: without the guard the
    // call still throws — "tradingDaysBetween is not a function" — from deep inside
    // the pairing loop, and a looser pattern would accept that as proof.
    expect(() => runGateRaw({ orderedSnapshots: ordered })).toThrow(
      /requires input\.tradingDaysBetween/
    )
  })
})

describe('runChipsMutationGate', () => {
  it('an empty newest snapshot is named, not reported as a cold start', () => {
    // Today's file exists and carries today's date, but holds nothing. Every stock
    // then looks "absent from newest" and the baseline has nobody left, which
    // otherwise surfaces as cold_start — a different problem with a different fix.
    const ordered = []
    for (let d = 0; d < 12; d += 1) {
      const holdings = {}
      for (let s = 0; s < 10; s += 1) holdings[`S${s}`] = { inst: 1000 + d * 10 }
      ordered.push(snap(day(d), holdings))
    }
    ordered.push(snap(day(12), {}))
    const r = runChipsMutationGate({ orderedSnapshots: ordered, baselineOpts: { minValidPoints: 8 } })
    expect(r.ran).toBe(false)
    expect(r.reason).toBe('empty_newest_snapshot')
    expect(r.population.activeCodeCount).toBe(0)
  })

  it('a newest snapshot full of unusable rows is named too', () => {
    // The stocks are all present — the snapshot is not empty — but not one of them
    // carries a number today. Counting keys says the roster is intact while nothing
    // was actually checked, which is the same silence as an empty file wearing a
    // different shape.
    const ordered = []
    for (let d = 0; d < 12; d += 1) {
      const holdings = {}
      for (let s = 0; s < 10; s += 1) holdings[`S${s}`] = { inst: 1000 + d * 10 }
      ordered.push(snap(day(d), holdings))
    }
    const stubs = {}
    for (let s = 0; s < 10; s += 1) stubs[`S${s}`] = { inst: null, margin: 'bad', big: undefined }
    ordered.push(snap(day(12), stubs))

    const r = runChipsMutationGate({ orderedSnapshots: ordered, baselineOpts: { minValidPoints: 8 } })
    expect(r.ran).toBe(false)
    expect(r.reason).toBe('no_usable_newest_metrics')
    expect(r.population.activeCodeCount).toBe(10)
  })

  it('caller codes that match nothing in the newest snapshot get their own name', () => {
    // Not the same problem as an empty snapshot: the data is there, the caller just
    // asked about stocks that are not in it. Sharing one name would send whoever
    // reads the artifact looking at the collector instead of the request.
    const ordered = []
    for (let d = 0; d < 12; d += 1) {
      const holdings = {}
      for (let s = 0; s < 10; s += 1) holdings[`S${s}`] = { inst: 1000 + d * 10 }
      ordered.push(snap(day(d), holdings))
    }
    const r = runChipsMutationGate({
      orderedSnapshots: ordered,
      codes: ['NOT_HERE'],
      baselineOpts: { minValidPoints: 8 },
    })
    expect(r.ran).toBe(false)
    expect(r.reason).toBe('no_tracked_codes_in_newest')
  })

  it('a day where nothing could be compared is named, not reported clean', () => {
    // Stocks are present and carry numbers, but the trading day right before today
    // has no snapshot, so every pair spans a gap and none of them can be judged.
    // Reporting a clean run here says the chips signal was checked when it was not.
    const ordered = []
    for (let d = 0; d < 12; d += 1) {
      if (d === 10) continue // yesterday's file never landed
      const holdings = {}
      for (let s = 0; s < 10; s += 1) holdings[`S${s}`] = { inst: 1000 + d * 300 }
      ordered.push(snap(day(d), holdings))
    }
    const r = runChipsMutationGate({ orderedSnapshots: ordered, baselineOpts: { minValidPoints: 4 } })
    expect(r.ran).toBe(false)
    expect(r.reason).toBe('no_evaluated_deltas')
    expect(r.suppressions.filter((x) => x.reason === 'cross_gap_pair')).toHaveLength(10)
  })

  it('a stock that only just joined is named, not silently skipped', () => {
    // It appears in the active roster, so an artifact that lists no reason for it
    // reads as "checked, nothing found" when nothing could be checked at all.
    const ordered = []
    for (let d = 0; d < 12; d += 1) {
      const holdings = {}
      for (let s = 0; s < 10; s += 1) holdings[`S${s}`] = { inst: 1000 + d * 10 }
      if (d === 11) holdings.NEW = { inst: 5000 }
      ordered.push(snap(day(d), holdings))
    }
    const r = runChipsMutationGate({ orderedSnapshots: ordered, baselineOpts: { minValidPoints: 8 } })
    expect(r.ran).toBe(true)
    expect(r.population.activeCodeCount).toBe(11)
    expect(r.suppressions).toContainEqual({
      code: 'NEW',
      field: 'inst',
      reason: 'insufficient_history',
    })
    // A field the stock never carries at all is not reported — that is what the gap
    // accounting is for, and repeating it per stock per day would bury the rest.
    expect(r.suppressions.filter((x) => x.code === 'NEW')).toHaveLength(1)
  })

  it('returns ran:false on insufficient history (<2 days)', () => {
    const r = runChipsMutationGate({ orderedSnapshots: [snap(day(1), { A: { inst: 1 } })] })
    expect(r.ran).toBe(false)
    expect(r.reason).toBe('insufficient_history')
    expect(r.passed).toBe(true)
  })

  it('returns ran:false (cold_start) when no field has enough pooled points', () => {
    // 2 days, 1 stock → 1 delta point per field, far below minValidPoints.
    const r = runChipsMutationGate({
      orderedSnapshots: [snap(day(1), { A: { inst: 100 } }), snap(day(2), { A: { inst: 110 } })],
    })
    expect(r.ran).toBe(false)
    expect(r.reason).toBe('cold_start')
  })

  it('flags a clear outlier once a stable baseline exists', () => {
    // Build many stocks with small daily inst-lot deltas → tight baseline,
    // then one stock jumps far beyond the 500-lot floor on the last day.
    const days = 12
    const ordered = []
    for (let d = 0; d < days; d += 1) {
      const holdings = {}
      for (let s = 0; s < 10; s += 1) {
        // +10 lots/day for the baseline cohort.
        holdings[`S${s}`] = { inst: 1000 + d * 10 + (s % 2 === 0 ? 5 : -5), margin: 2, big: 1 }
      }
      // OUTLIER stock: flat ~1000 then an anomalous +900 lots jump.
      holdings.OUT = { inst: d === days - 1 ? 1900 : 1000, margin: 2, big: 1 }
      ordered.push(snap(day(d), holdings))
    }
    const r = runChipsMutationGate({ orderedSnapshots: ordered, baselineOpts: { minValidPoints: 8 } })
    expect(r.ran).toBe(true)
    const outMutation = r.mutations.find((m) => m.code === 'OUT' && m.field === 'delta_inst')
    expect(outMutation).toBeTruthy()
    expect(outMutation.delta).toBe(900)
    expect(Math.abs(outMutation.zscore)).toBeGreaterThan(2)
  })

  it('maxStd cap: a block-trade outlier does not desensitize a real anomaly (Qwen review 2a)', () => {
    // One stock makes a huge one-day jump (block trade) mid-window. Without an upper
    // std cap, that single outlier inflates the pooled inst σ so much that a genuinely
    // anomalous +10,000-lot move by ANOTHER stock on the last day scores |z|<2 and is
    // missed. maxStd caps σ so the real anomaly still flags. fail-on-old: dropping maxStd
    // (Math.max(rawStd,minStd) with no ceiling) inflates σ to ~17k and ANOM's z falls to
    // ~0.5 → not flagged → this assertion fails.
    const days = 12
    const ordered = []
    for (let d = 0; d < days; d += 1) {
      const holdings = {}
      for (let s = 0; s < 10; s += 1) {
        holdings[`S${s}`] = { inst: 1000, margin: 2, big: 1 } // flat cohort → tight true baseline
      }
      // BLOCK: +200,000-lot jump at d6 pollutes the pooled σ (its OWN last-day delta is 0).
      holdings.BLOCK = { inst: d >= 6 ? 201000 : 1000, margin: 2, big: 1 }
      // ANOM: a genuine +10,000-lot anomaly on the LAST day — the move that must survive.
      holdings.ANOM = { inst: d === days - 1 ? 11000 : 1000, margin: 2, big: 1 }
      ordered.push(snap(day(d), holdings))
    }
    const r = runChipsMutationGate({ orderedSnapshots: ordered, baselineOpts: { minValidPoints: 8 } })
    expect(r.ran).toBe(true)
    expect(r.baselineStats.delta_inst.std).toBe(3000) // rawStd (~17k) clamped to maxStd
    // 12 stocks × 11 adjacent pairs = 132, less one endpoint pair per stock.
    expect(r.baselineStats.delta_inst.count).toBe(120)
    // Counted across fields: inst and margin each hold out 12. `big` contributes
    // nothing — this fixture carries no `asOf` at all, so its cadence key is null
    // and the pair is rejected as an invalid key before the holdout is reached.
    expect(r.population.endpointPairsHeldOut).toBe(24)
    const anom = r.mutations.find((m) => m.code === 'ANOM' && m.field === 'delta_inst')
    expect(anom).toBeTruthy()
    expect(anom.delta).toBe(10000)
    expect(Math.abs(anom.zscore)).toBeGreaterThan(2)
  })

  it('group-catalyst downgrade: a synchronized group move is not a real mutation', () => {
    const days = 12
    const groupCodes = ['G0', 'G1', 'G2', 'G3']
    const ordered = []
    for (let d = 0; d < days; d += 1) {
      const holdings = {}
      for (let s = 0; s < 10; s += 1) {
        holdings[`S${s}`] = { inst: 1000 + d * 5, margin: 2, big: 1 }
      }
      // Whole group jumps together (+700 lots, same direction) on the last day → catalyst.
      for (const g of groupCodes) {
        holdings[g] = { inst: d === days - 1 ? 1700 : 1000, margin: 2, big: 1 }
      }
      ordered.push(snap(day(d), holdings))
    }
    const r = runChipsMutationGate({
      orderedSnapshots: ordered,
      groupPolicies: [{ groupCodes, catalystSigma: 2, minSyncedRatio: 0.75 }],
      baselineOpts: { minValidPoints: 8 },
    })
    expect(r.ran).toBe(true)
    // The group's inst mutations are downgraded to catalyst (passed gate).
    expect(r.catalystGroups.length).toBeGreaterThan(0)
    expect(r.passed).toBe(true)
  })

  // --- membership: "today" must come from TODAY's snapshot ---
  //
  // `buildChipsSeriesSnapshots` collects only finite values, so a stock that left
  // the tracked roster keeps a series made of its LAST OBSERVED days. Without a
  // guard, `deriveLatestDelta` pairs those two stale values and the gate reports
  // them as if they happened today — a ghost mutation over a stock nobody tracks
  // any more (3693 營邦 settled out 2026-07-27 but stays inside the 20-calendar-day
  // baseline window).
  //
  // The twin is what stops the guard from being a blanket mute: the SAME move, on
  // a stock that is still in today's snapshot, must still be reported.
  it('a stock absent from the newest snapshot emits no today mutation (twin: an active stock with the same move still does)', () => {
    const days = 12
    const ordered = []
    for (let d = 0; d < days; d += 1) {
      const holdings = {}
      for (let s = 0; s < 10; s += 1) holdings[`S${s}`] = { inst: 1000 + d * 10 }
      // EXITED: jumped +9,000 on d9, then left the roster — d10/d11 carry no record.
      if (d <= 9) holdings.EXITED = { inst: d === 9 ? 10000 : 1000 }
      // ACTIVE_TWIN: identical +9,000 move, but it happens TODAY and the stock is
      // still tracked.
      holdings.ACTIVE_TWIN = { inst: d === days - 1 ? 10000 : 1000 }
      ordered.push(snap(day(d), holdings))
    }
    const r = runChipsMutationGate({ orderedSnapshots: ordered, baselineOpts: { minValidPoints: 8 } })
    expect(r.ran).toBe(true)

    const ghost = r.mutations.find((m) => m.code === 'EXITED')
    expect(ghost).toBeUndefined()

    const twin = r.mutations.find((m) => m.code === 'ACTIVE_TWIN' && m.field === 'delta_inst')
    expect(twin).toBeTruthy()
    expect(twin.delta).toBe(9000)
  })

  // --- membership: a departed stock must not set the bar for the ones still here ---
  //
  // Suppressing the ghost's own delta is not enough. Its history stays in the
  // pooled baseline, and one block trade there moves the MEAN — which `maxStd`
  // does not cap, because maxStd only bounds σ. The whole roster then has to move
  // ~15x further before anything is reported.
  //
  // Magnitudes matter for this test to mean anything: a mild outlier would leave
  // both branches green and prove nothing.
  it('a departed stock\'s block trade does not desensitize the stocks still tracked', () => {
    const days = 14
    const ordered = []
    for (let d = 0; d < days; d += 1) {
      const holdings = {}
      // 8 quiet actives: ±50 lots of ordinary daily noise.
      for (let s = 0; s < 8; s += 1) holdings[`S${s}`] = { inst: 1000 + ((d * 7 + s * 3) % 3 - 1) * 50 }
      // ANOM is still tracked and moves +1,000 lots today — well over absFloor 500,
      // and an obvious outlier against ±50 noise.
      holdings.ANOM = { inst: d === days - 1 ? 2000 : 1000 }
      // EXITED left the roster before today, but its +200,000 block trade is still
      // inside the 20-calendar-day baseline window. It steps up and stays there, so
      // the pooled MEAN moves — a spike that reverted would cancel out and would not
      // reproduce the failure being guarded against.
      if (d <= days - 3) holdings.EXITED = { inst: d >= 5 ? 201000 : 1000 }
      ordered.push(snap(day(d), holdings))
    }
    const r = runChipsMutationGate({ orderedSnapshots: ordered, baselineOpts: { minValidPoints: 8 } })
    expect(r.ran).toBe(true)

    // The baseline is built from stocks that are actually tracked today.
    expect(r.baselineStats.delta_inst.mean).toBeLessThan(100)
    expect(r.baselineStats.delta_inst.std).toBeLessThan(3000)

    const anom = r.mutations.find((m) => m.code === 'ANOM' && m.field === 'delta_inst')
    expect(anom).toBeTruthy()
    expect(anom.delta).toBe(1000)
  })

  // --- today's move must not be part of the yardstick it is measured against ---
  //
  // The baseline pooled every adjacent pair including the newest one, and the
  // newest pair is exactly what gets z-scored. So a day where much of the roster
  // moves together lets those moves widen the very distribution they are judged
  // by, and they score as ordinary. Holding out the endpoint pair keeps the
  // yardstick made of days that have already been judged.
  //
  // Numbers are chosen so the two branches genuinely disagree: 8 stocks each
  // +600 lots on the last day against a ±600 background. Pooling the endpoints
  // gives z=1.66 (silent); holding them out gives z=2.45 (reported).
  it('a last-day move is judged against earlier days, not against itself', () => {
    const days = 8
    const ordered = []
    for (let d = 0; d < days; d += 1) {
      const holdings = { Q0: { inst: 1000 + ((d * 7) % 5 - 2) * 300 } }
      for (let s = 0; s < 8; s += 1) holdings[`A${s}`] = { inst: d === days - 1 ? 1600 : 1000 }
      ordered.push(snap(day(d), holdings))
    }
    const r = runChipsMutationGate({ orderedSnapshots: ordered, baselineOpts: { minValidPoints: 8 } })
    expect(r.ran).toBe(true)

    // 9 stocks × 7 adjacent pairs = 63; one endpoint pair per stock is held out.
    expect(r.baselineStats.delta_inst.count).toBe(54)

    const flagged = r.mutations.find((m) => m.code === 'A0' && m.field === 'delta_inst')
    expect(flagged).toBeTruthy()
    expect(flagged.delta).toBe(600)
  })

  // --- a daily metric's "day-over-day" must actually span one day ---
  //
  // The series closes up holes, so a stock that missed yesterday leaves today's
  // value sitting next to the day before. Subtracting those two gives a two-day
  // accumulation and calls it today's move — which reads as an outlier precisely
  // because it covers twice the ground. The weekly field is exempt: it is supposed
  // to span days, and its pairing is governed by the asOf transition instead.
  it('a daily field does not treat a two-day accumulation as today\'s move', () => {
    const days = 12
    const build = ({ hole }) => {
      const ordered = []
      for (let d = 0; d < days; d += 1) {
        const holdings = {}
        for (let s = 0; s < 10; s += 1) holdings[`S${s}`] = { inst: 1000 + d * 300 }
        holdings.GAPPY = hole && d === days - 2 ? { inst: null } : { inst: 1000 + d * 300 }
        ordered.push(snap(day(d), holdings))
      }
      return ordered
    }

    // Control: nobody is missing, everyone moves +300, nothing stands out.
    const control = runChipsMutationGate({
      orderedSnapshots: build({ hole: false }),
      baselineOpts: { minValidPoints: 8 },
    })
    expect(control.ran).toBe(true)
    expect(control.mutations).toEqual([])

    // Same stock, same real behaviour, one missing day.
    const gapped = runChipsMutationGate({
      orderedSnapshots: build({ hole: true }),
      baselineOpts: { minValidPoints: 8 },
    })
    expect(gapped.ran).toBe(true)
    expect(gapped.mutations.find((m) => m.code === 'GAPPY')).toBeUndefined()
    expect(gapped.suppressions).toContainEqual({
      code: 'GAPPY',
      field: 'inst',
      reason: 'cross_gap_pair',
    })
  })

  // A weekend is not a gap. The calendar decides what "yesterday" means, so
  // Friday→Monday is one trading day apart and must be judged normally, while a
  // Monday whose snapshot never arrived leaves Friday→Tuesday covering two days'
  // worth of movement.
  describe('trading-day continuity across a weekend', () => {
    // TRADING_DAYS runs Mon-Fri, so index 4 is a Friday and index 5 the Monday.
    const buildWeek = ({ dropMonday }) => {
      const ordered = []
      for (let d = 0; d < 12; d += 1) {
        if (dropMonday && d === 5) continue // the snapshot for that day never landed
        const holdings = {}
        for (let s = 0; s < 10; s += 1) holdings[`S${s}`] = { inst: 1000 + d * 300 }
        ordered.push(snap(day(d), holdings))
      }
      return ordered
    }

    it('Friday to Monday is one trading day, so nothing is suppressed', () => {
      const r = runChipsMutationGate({
        orderedSnapshots: buildWeek({ dropMonday: false }),
        baselineOpts: { minValidPoints: 8 },
      })
      expect(r.ran).toBe(true)
      expect(r.suppressions.filter((x) => x.reason === 'cross_gap_pair')).toEqual([])
      expect(r.mutations).toEqual([])
    })

    it('a mid-window missing day drops the pair that spans it from the baseline', () => {
      // Every stock still moves +300/day; the only change is that one day's file is
      // absent, so its neighbours are two trading days apart and their difference is
      // an accumulation. 12 days → 11 pairs per stock, less the endpoint = 10 each.
      const whole = runChipsMutationGate({
        orderedSnapshots: buildWeek({ dropMonday: false }),
        baselineOpts: { minValidPoints: 4 },
      })
      expect(whole.baselineStats.delta_inst.count).toBe(100) // 10 stocks × 10

      const gapped = runChipsMutationGate({
        orderedSnapshots: buildWeek({ dropMonday: true }),
        baselineOpts: { minValidPoints: 4 },
      })
      // One fewer day AND the pair straddling it: 10 pairs → 9, less the endpoint.
      expect(gapped.baselineStats.delta_inst.count).toBe(80) // 10 stocks × 8
      expect(gapped.mutations).toEqual([])
      // The window covers 12 trading days but holds 11 snapshots. Per-stock gap
      // counts cannot see that — their yardstick is the snapshots that were read.
      expect(whole.gaps.missingSnapshotDays).toBe(0)
      expect(gapped.gaps.missingSnapshotDays).toBe(1)
    })

    it('a missing day immediately before today makes today unusable, not an outlier', () => {
      // The absent day is yesterday, so today's own pair spans it — the +600 that
      // results is two days of movement, not today's.
      const ordered = []
      for (let d = 0; d < 12; d += 1) {
        const holdings = {}
        for (let s = 0; s < 10; s += 1) holdings[`S${s}`] = { inst: 1000 + d * 300 }
        // GAPPY has no snapshot row yesterday; everyone else does.
        if (d === 10) delete holdings.S0
        ordered.push(snap(day(d), holdings))
      }
      const r = runChipsMutationGate({ orderedSnapshots: ordered, baselineOpts: { minValidPoints: 4 } })
      expect(r.ran).toBe(true)
      expect(r.mutations.find((m) => m.code === 'S0')).toBeUndefined()
      expect(r.suppressions).toContainEqual({ code: 'S0', field: 'inst', reason: 'cross_gap_pair' })
    })
  })

  // An explicit empty scope means "nothing", not "everything".
  it('an explicit empty codes list scopes the run to nothing', () => {
    const ordered = []
    for (let d = 0; d < 12; d += 1) {
      const holdings = {}
      for (let s = 0; s < 10; s += 1) holdings[`S${s}`] = { inst: 1000 + d * 10 }
      ordered.push(snap(day(d), holdings))
    }
    const scoped = runChipsMutationGate({
      orderedSnapshots: ordered,
      codes: [],
      baselineOpts: { minValidPoints: 8 },
    })
    expect(scoped.ran).toBe(false)
    expect(scoped.reason).toBe('no_tracked_codes_in_newest')
    expect(scoped.population.activeCodeCount).toBe(0)

    // Omitting the option entirely still means "the whole roster".
    const unscoped = runChipsMutationGate({ orderedSnapshots: ordered, baselineOpts: { minValidPoints: 8 } })
    expect(unscoped.ran).toBe(true)
    expect(unscoped.population.activeCodeCount).toBe(10)
  })

  // Every way a weekly cadence key can be unusable, in one place. Each reason lands
  // in a different bucket in the report — `cadence_unchanged` is an ordinary week,
  // everything else is a fault — so a broken feed must not borrow the quiet name.
  describe('cadence key validity', () => {
    const build = (subjectKeys) => {
      const ordered = []
      for (let d = 0; d < 12; d += 1) {
        // The cohort takes one honest weekly step at d6, which is what gives the
        // baseline enough pairs to score against.
        const sharedAsOf = d < 6 ? '2026-07-17' : '2026-07-24'
        const holdings = {}
        for (let s = 0; s < 9; s += 1) {
          holdings[`S${s}`] = { inst: 1000 + d * 10, big: 1, asOf: { big: sharedAsOf } }
        }
        holdings.SUBJECT = {
          inst: 1000 + d * 10,
          big: d === 11 ? 18 : 1,
          asOf: subjectKeys(d, sharedAsOf),
        }
        ordered.push(snap(day(d), holdings))
      }
      return ordered
    }
    const subjectBigSkips = (r) =>
      r.suppressions.filter((x) => x.code === 'SUBJECT' && x.field === 'big')
    const run = (subjectKeys) =>
      runChipsMutationGate({ orderedSnapshots: build(subjectKeys), baselineOpts: { minValidPoints: 8 } })

    it('a missing key is a fault, not an ordinary week', () => {
      const r = run((d, shared) => (d === 11 ? {} : { big: shared }))
      expect(subjectBigSkips(r)).toEqual([
        { code: 'SUBJECT', field: 'big', reason: 'invalid_cadence_key' },
      ])
      // A well-formed, unchanged key on the same day stays in the quiet bucket.
      expect(r.suppressions).toContainEqual({ code: 'S0', field: 'big', reason: 'cadence_unchanged' })
    })

    it('a malformed key is a fault', () => {
      const r = run((d, shared) => ({ big: d === 11 ? 'not-a-date' : shared }))
      expect(subjectBigSkips(r)).toEqual([
        { code: 'SUBJECT', field: 'big', reason: 'invalid_cadence_key' },
      ])
    })

    it('a date-shaped day that no calendar contains is a fault', () => {
      // `Date.UTC(2026, 12, 45)` is a perfectly good timestamp in 2027; only the
      // round-trip back to a string catches that nobody meant this day.
      const r = run((d, shared) => ({ big: d === 11 ? '2026-13-45' : shared }))
      expect(subjectBigSkips(r)).toEqual([
        { code: 'SUBJECT', field: 'big', reason: 'invalid_cadence_key' },
      ])
      expect(r.mutations.find((m) => m.code === 'SUBJECT' && m.field === 'delta_big')).toBeUndefined()
    })

    it('a key that moves backwards is a fault, not a new week', () => {
      const r = run((d, shared) => ({ big: d === 11 ? '2026-07-10' : shared }))
      expect(subjectBigSkips(r)).toEqual([
        { code: 'SUBJECT', field: 'big', reason: 'invalid_cadence_key' },
      ])
      expect(r.mutations.find((m) => m.code === 'SUBJECT' && m.field === 'delta_big')).toBeUndefined()
    })

    it('a genuine step forward is a transition, including across a leap day', () => {
      const r = runChipsMutationGate({
        orderedSnapshots: (() => {
          const ordered = []
          for (let d = 0; d < 12; d += 1) {
            const sharedAsOf = d < 6 ? '2028-02-08' : '2028-02-22'
            const holdings = {}
            for (let s = 0; s < 9; s += 1) {
              holdings[`S${s}`] = { inst: 1000 + d * 10, big: 1, asOf: { big: sharedAsOf } }
            }
            holdings.SUBJECT = {
              inst: 1000 + d * 10,
              big: d === 11 ? 18 : 1,
              asOf: { big: d === 11 ? '2028-02-29' : sharedAsOf },
            }
            ordered.push(snap(day(d), holdings))
          }
          return ordered
        })(),
        baselineOpts: { minValidPoints: 8 },
      })
      expect(subjectBigSkips(r)).toEqual([])
      expect(r.mutations.find((m) => m.code === 'SUBJECT' && m.field === 'delta_big')).toBeTruthy()
    })
  })

  // Two rules keep stale values out of "today": a stock missing from the newest
  // snapshot is dropped whole, and a field whose newest value is older than the
  // newest snapshot is dropped on its own. Each has its own test, but each ALSO
  // covers for the other on the shared case — remove either and the ghost is still
  // caught by its neighbour, so neither test alone notices the loss. Pinning the
  // exact suppression set is what makes either removal visible: the reasons change
  // even when the mutation list does not.
  it('names each skipped stock and field exactly once, with the reason that applies', () => {
    const days = 12
    const ordered = []
    for (let d = 0; d < days; d += 1) {
      const holdings = {}
      for (let s = 0; s < 10; s += 1) holdings[`S${s}`] = { inst: 1000 + d * 10 }
      if (d <= days - 3) holdings.EXITED = { inst: 1000 } // gone before today
      holdings.HOLE = { inst: d === days - 1 ? null : 1000 } // here, but nothing today
      ordered.push(snap(day(d), holdings))
    }
    const r = runChipsMutationGate({ orderedSnapshots: ordered, baselineOpts: { minValidPoints: 8 } })
    expect(r.ran).toBe(true)
    expect(r.suppressions).toEqual([
      { code: 'EXITED', field: null, reason: 'absent_from_newest' },
      { code: 'HOLE', field: 'inst', reason: 'stale_latest' },
    ])
    expect(r.mutations).toEqual([])
  })

  // --- weekly TDCC 大戶 over a full 20-day window ---
  //
  // `big` only pairs across an asOf change, so most days contribute nothing to its
  // baseline. Three things have to hold at once: an ordinary newest day must not
  // lose a week of history to the endpoint holdout; a newest day that IS an update
  // must have that pair held out of the baseline it would be scored against; and a
  // week whose value arrives late must keep its transition rather than vanishing.
  describe('TDCC weekly cadence over 20 days', () => {
    const WEEKS = ['2026-07-03', '2026-07-10', '2026-07-17', '2026-07-24', '2026-07-31']
    const CODES = 9

    /**
     * @param {number[]} transitionDays day indices where the asOf advances
     * @param {(day: number) => boolean} [valueMissingOn]
     */
    const build = (transitionDays, valueMissingOn = () => false) => {
      const ordered = []
      for (let d = 0; d < 20; d += 1) {
        const week = transitionDays.filter((t) => d >= t).length
        const holdings = {}
        for (let s = 0; s < CODES; s += 1) {
          // inst is always present so the day itself stays usable — the cases here
          // are about the weekly field, not about a snapshot with nothing in it.
          holdings[`S${s}`] = valueMissingOn(d)
            ? { inst: 1000 + d * 10, big: null, asOf: { big: WEEKS[week] } }
            : { inst: 1000 + d * 10, big: week + 1, asOf: { big: WEEKS[week] } }
        }
        ordered.push(snap(day(d), holdings))
      }
      return ordered
    }
    const run = (ordered) =>
      runChipsMutationGate({ orderedSnapshots: ordered, baselineOpts: { minValidPoints: 8 } })

    it('an ordinary newest day keeps all three weekly transitions', () => {
      const r = run(build([5, 10, 15]))
      expect(r.ran).toBe(true)
      expect(r.baselineStats.delta_big.count).toBe(27) // 9 codes × 3 transitions
      // Only inst's newest pair is held out; the weekly field has no pair on an
      // ordinary day, so no week of history is lost to the holdout.
      expect(r.population.endpointPairsHeldOut).toBe(9)
    })

    it('a newest day that is itself an update holds that pair out', () => {
      const r = run(build([5, 10, 19]))
      expect(r.ran).toBe(true)
      expect(r.baselineStats.delta_big.count).toBe(18) // 27 pairs, the newest 9 held out
      expect(r.population.endpointPairsHeldOut).toBe(18) // 9 weekly + 9 daily

    })

    it('a week whose value arrives a day late keeps its transition', () => {
      // Nothing on the update day itself; the value lands the next day. The pair
      // spans the hole, which is allowed here — the asOf really did advance.
      const r = run(build([5, 10, 15], (d) => d === 10))
      expect(r.ran).toBe(true)
      expect(r.baselineStats.delta_big.count).toBe(27)
      expect(r.population.endpointPairsHeldOut).toBe(9)
    })

    it('a missing value on the newest day is stale, not an ordinary week', () => {
      const r = run(build([5, 10, 15], (d) => d === 19))
      expect(r.ran).toBe(true)
      const bigSkips = r.suppressions.filter((s) => s.field === 'big')
      expect(bigSkips).toHaveLength(CODES)
      expect(bigSkips.every((s) => s.reason === 'stale_latest')).toBe(true)
    })
  })

  it('a tracked stock whose newest value is missing emits no today mutation either', () => {
    // Code IS in today's holdings, but its inst is null — the last finite pair is
    // two older days. A code-level membership filter alone would let this through,
    // so the guard has to be per FIELD, not per code.
    const days = 12
    const ordered = []
    for (let d = 0; d < days; d += 1) {
      const holdings = {}
      for (let s = 0; s < 10; s += 1) holdings[`S${s}`] = { inst: 1000 + d * 10 }
      holdings.HOLE = { inst: d === days - 1 ? null : d === days - 2 ? 10000 : 1000 }
      ordered.push(snap(day(d), holdings))
    }
    const r = runChipsMutationGate({ orderedSnapshots: ordered, baselineOpts: { minValidPoints: 8 } })
    expect(r.ran).toBe(true)
    expect(r.mutations.find((m) => m.code === 'HOLE')).toBeUndefined()
  })

  // --- the 3-member group at 0.66 must behave like "2 of 3", not "all 3" ---
  //
  // The ratio is what decides whether a 族群輪動 gets downgraded. 0.75 over three
  // members quietly means all three, which is why the settled-out stock mattered.
  // These pin the behaviour, not just the constant.
  describe('3-member group at minSyncedRatio 0.66', () => {
    const policy = [{ groupCodes: ['G0', 'G1', 'G2'], catalystSigma: 2, minSyncedRatio: 0.66 }]
    const build = (movers) => {
      const days = 12
      const ordered = []
      for (let d = 0; d < days; d += 1) {
        const holdings = {}
        for (let s = 0; s < 10; s += 1) holdings[`S${s}`] = { inst: 1000 + d * 5 }
        for (const [g, direction] of Object.entries(movers)) {
          holdings[g] = { inst: d === days - 1 ? 1000 + 700 * direction : 1000 }
        }
        for (const g of ['G0', 'G1', 'G2']) {
          if (!(g in movers)) holdings[g] = { inst: 1000 }
        }
        ordered.push(snap(day(d), holdings))
      }
      return ordered
    }
    const run = (movers) =>
      runChipsMutationGate({
        orderedSnapshots: build(movers),
        groupPolicies: policy,
        baselineOpts: { minValidPoints: 8 },
      })

    it('2 of 3 moving the same way is a group catalyst', () => {
      const r = run({ G0: 1, G1: 1 })
      expect(r.ran).toBe(true)
      expect(r.catalystGroups.length).toBeGreaterThan(0)
      expect(r.mutations.filter((m) => !m.isGroupCatalyst)).toEqual([])
    })

    it('1 of 3 is a real mutation, not a catalyst', () => {
      const r = run({ G0: 1 })
      expect(r.ran).toBe(true)
      expect(r.catalystGroups).toEqual([])
      expect(r.mutations.find((m) => m.code === 'G0' && !m.isGroupCatalyst)).toBeTruthy()
    })

    it('2 of 3 moving in OPPOSITE directions is not a catalyst', () => {
      const r = run({ G0: 1, G1: -1 })
      expect(r.ran).toBe(true)
      expect(r.catalystGroups).toEqual([])
      expect(r.mutations.filter((m) => !m.isGroupCatalyst).length).toBeGreaterThan(0)
    })
  })

  // A layer can shrink to one stock — 3693 leaving already took the 真重疊 group
  // from four to three. At one member the downgrade question ("did the group move
  // together?") is always yes, so the stock's own anomaly would answer for itself
  // and the finding would vanish just as the last peer disappeared.
  it('a one-member group cannot downgrade its own anomaly', () => {
    const days = 12
    const ordered = []
    for (let d = 0; d < days; d += 1) {
      const holdings = {}
      for (let s = 0; s < 10; s += 1) holdings[`S${s}`] = { inst: 1000 + d * 5 }
      holdings.LONE = { inst: d === days - 1 ? 20000 : 1000 }
      ordered.push(snap(day(d), holdings))
    }
    const r = runChipsMutationGate({
      orderedSnapshots: ordered,
      groupPolicies: [{ groupCodes: ['LONE'], catalystSigma: 2, minSyncedRatio: 0.66 }],
      baselineOpts: { minValidPoints: 8 },
    })
    expect(r.ran).toBe(true)
    const lone = r.mutations.find((m) => m.code === 'LONE')
    expect(lone).toBeTruthy()
    expect(lone.isGroupCatalyst).toBe(false)
    expect(r.catalystGroups).toEqual([])
  })

  it('does not flag 6862 margin when pct-change explodes but ppDelta is normal', () => {
    const days = 9
    const ordered = []
    for (let d = 0; d < days; d += 1) {
      const holdings = {}
      for (let s = 0; s < 18; s += 1) {
        const dailyDelta = s % 6 // realistic pooled margin deltas: 0..5pp
        holdings[`M${s}`] = { inst: 1000 + d * 20, margin: 10 + s + d * dailyDelta, big: 1 }
      }
      holdings['6862'] = {
        inst: 1000,
        margin: d === days - 1 ? 3.6939 : 0.1319,
        big: 1,
      }
      ordered.push(snap(day(d), holdings))
    }

    const r = runChipsMutationGate({
      orderedSnapshots: ordered,
      codes: ['6862', ...Array.from({ length: 18 }, (_, i) => `M${i}`)],
      baselineOpts: { minValidPoints: 8 },
    })
    expect(r.ran).toBe(true)
    expect(r.baselineStats.delta_margin.changeMode).toBe('ppDelta')
    const marginMutation = r.mutations.find((m) => m.code === '6862' && m.field === 'delta_margin')
    expect(marginMutation).toBeFalsy()
  })

  it('does not flag 4562 inst when lotsDelta is below the 500-lot floor', () => {
    const days = 9
    const ordered = []
    for (let d = 0; d < days; d += 1) {
      const holdings = {}
      for (let s = 0; s < 12; s += 1) {
        const dailyDelta = 100 + (s % 5) * 120
        holdings[`I${s}`] = { inst: 10000 + s * 100 + d * dailyDelta, margin: 2, big: 1 }
      }
      holdings['4562'] = {
        inst: d === days - 1 ? 33.803 : -2.678,
        margin: 2,
        big: 1,
      }
      ordered.push(snap(day(d), holdings))
    }

    const r = runChipsMutationGate({
      orderedSnapshots: ordered,
      codes: ['4562', ...Array.from({ length: 12 }, (_, i) => `I${i}`)],
      baselineOpts: { minValidPoints: 8 },
    })
    expect(r.ran).toBe(true)
    expect(r.baselineStats.delta_inst.absFloor).toBe(500)
    const instMutation = r.mutations.find((m) => m.code === '4562' && m.field === 'delta_inst')
    expect(instMutation).toBeFalsy()
  })

  it('skips big deltas when TDCC asOf is unchanged, and evaluates them when asOf changes', () => {
    const makeOrdered = (targetLatestAsOf) => {
      const days = 9
      const ordered = []
      for (let d = 0; d < days; d += 1) {
        const dayAsOf = `2026-06-${String(d + 1).padStart(2, '0')}`
        const holdings = {}
        for (let s = 0; s < 10; s += 1) {
          holdings[`B${s}`] = { inst: 1000, margin: 2, big: 10 + d * 0.1, asOf: { big: dayAsOf } }
        }
        holdings.TDCC = {
          inst: 1000,
          margin: 2,
          big: d === days - 1 ? 30 : 10,
          asOf: { big: d === days - 1 ? targetLatestAsOf : '2026-06-08' },
        }
        ordered.push(snap(day(d), holdings))
      }
      return ordered
    }

    const sameAsOf = runChipsMutationGate({
      orderedSnapshots: makeOrdered('2026-06-08'),
      codes: ['TDCC', ...Array.from({ length: 10 }, (_, i) => `B${i}`)],
      baselineOpts: { minValidPoints: 8 },
    })
    expect(sameAsOf.ran).toBe(true)
    expect(sameAsOf.mutations.find((m) => m.code === 'TDCC' && m.field === 'delta_big')).toBeFalsy()

    const changedAsOf = runChipsMutationGate({
      orderedSnapshots: makeOrdered('2026-06-15'),
      codes: ['TDCC', ...Array.from({ length: 10 }, (_, i) => `B${i}`)],
      baselineOpts: { minValidPoints: 8 },
    })
    const bigMutation = changedAsOf.mutations.find((m) => m.code === 'TDCC' && m.field === 'delta_big')
    expect(bigMutation).toBeTruthy()
    expect(bigMutation.delta).toBe(20)
  })
})

describe('reconcileChipRow (cross-source delta)', () => {
  it('no mismatch when cron ≈ FinMind within tolerance', () => {
    const r = reconcileChipRow({ code: '2330', inst: 1000, margin: -2.0 }, { inst: 1005, margin: -1.8 })
    expect(r.mismatch).toBe(false)
    expect(r.checked).toBe(true)
    expect(r.instDelta).toBe(-5)
  })

  it('flags inst mismatch beyond the relative tolerance', () => {
    // 10% relative on FinMind 1000 = 100; delta 400 > 100 → mismatch.
    const r = reconcileChipRow({ code: '2330', inst: 1400, margin: -2.0 }, { inst: 1000, margin: -2.0 })
    expect(r.instMismatch).toBe(true)
    expect(r.mismatch).toBe(true)
  })

  it('small-volume guard: absolute floor prevents false inst mismatch on tiny values', () => {
    // FinMind inst=10 → 10% rel = 1, but instAbs floor = 50; delta 30 < 50 → no mismatch.
    const r = reconcileChipRow({ code: 'X', inst: 40, margin: 0 }, { inst: 10, margin: 0 })
    expect(r.instMismatch).toBe(false)
  })

  it('flags margin mismatch beyond the absolute pct-point tolerance', () => {
    const r = reconcileChipRow({ code: '2330', inst: 1000, margin: 5.0 }, { inst: 1000, margin: 1.0 })
    expect(r.marginMismatch).toBe(true) // |5-1|=4 > 1.0
  })

  it('checked:false when FinMind side is absent (no cross-check, not a mismatch)', () => {
    const r = reconcileChipRow({ code: '2330', inst: 1000, margin: -2 }, null)
    expect(r.checked).toBe(false)
    expect(r.mismatch).toBe(false)
  })
})

describe('reconcileSnapshotCrossSource', () => {
  it('counts checked rows + mismatches across the snapshot', () => {
    const snapshot = snap(day(1), {
      A: { inst: 1000, margin: -2 }, // matches
      B: { inst: 5000, margin: -2 }, // inst mismatch
      C: { inst: 100, margin: -2 }, // no FinMind → not checked
    })
    const finmind = new Map([
      ['A', { inst: 1000, margin: -2 }],
      ['B', { inst: 1000, margin: -2 }],
    ])
    const r = reconcileSnapshotCrossSource(snapshot, finmind)
    expect(r.checkedCount).toBe(2) // A + B
    expect(r.mismatchCount).toBe(1) // B
    expect(r.mismatches[0].code).toBe('B')
  })
})

describe('runChipsCorrectnessGate', () => {
  const orderedWithMismatch = [snap(day(1), { B: { inst: 5000, margin: -2 } })]
  const finmind = { B: { inst: 1000, margin: -2 } }

  it('dryRun (default) NEVER escalates to an alert even with a finding', () => {
    const r = runChipsCorrectnessGate({ orderedSnapshots: orderedWithMismatch, finmindByCode: finmind })
    expect(r.dryRun).toBe(true)
    expect(r.reconcile.mismatchCount).toBe(1)
    expect(r.hasFinding).toBe(true)
    expect(r.reconcileShouldAlert).toBe(false)
    expect(r.mutationShouldAlert).toBe(false)
    expect(r.shouldAlert).toBe(false) // dryRun observes only
  })

  it('splits a P1-eligible cross-source mismatch from mutation alerting', () => {
    const r = runChipsCorrectnessGate({
      orderedSnapshots: orderedWithMismatch,
      finmindByCode: finmind,
      dryRun: false,
    })
    expect(r.reconcileShouldAlert).toBe(true)
    expect(r.mutationShouldAlert).toBe(false)
    expect(r.shouldAlert).toBe(true)
  })

  it('splits a non-catalyst 2σ mutation from reconcile alerting', () => {
    const days = 12
    const ordered = []
    for (let d = 0; d < days; d += 1) {
      const holdings = {}
      for (let s = 0; s < 10; s += 1) {
        holdings[`S${s}`] = { inst: 1000 + d * 10, margin: 2, big: 1 }
      }
      holdings.OUT = { inst: d === days - 1 ? 1900 : 1000, margin: 2, big: 1 }
      ordered.push(snap(day(d), holdings))
    }

    const r = runChipsCorrectnessGate({
      orderedSnapshots: ordered,
      dryRun: false,
      baselineOpts: { minValidPoints: 8 },
    })
    expect(r.reconcile.mismatchCount).toBe(0)
    expect(r.realMutationCount).toBeGreaterThan(0)
    expect(r.reconcileShouldAlert).toBe(false)
    expect(r.mutationShouldAlert).toBe(true)
    expect(r.shouldAlert).toBe(true)
  })

  it('per-half promotion: reconcileDryRun:false alerts cross-source while mutationDryRun:true keeps 2σ observing', () => {
    // Both halves have a finding: OUT is a 2σ mutation AND diverges from FinMind.
    const days = 12
    const ordered = []
    for (let d = 0; d < days; d += 1) {
      const holdings = {}
      for (let s = 0; s < 10; s += 1) {
        holdings[`S${s}`] = { inst: 1000 + d * 10, margin: 2, big: 1 }
      }
      holdings.OUT = { inst: d === days - 1 ? 1900 : 1000, margin: 2, big: 1 }
      ordered.push(snap(day(d), holdings))
    }
    const finmindByCode = { OUT: { inst: 100, margin: 2 } } // cron 1900 vs finmind 100 → mismatch
    const r = runChipsCorrectnessGate({
      orderedSnapshots: ordered,
      finmindByCode,
      reconcileDryRun: false, // cross-source promoted → alerts
      mutationDryRun: true, // 2σ still observing
      baselineOpts: { minValidPoints: 8 },
    })
    expect(r.reconcile.mismatchCount).toBeGreaterThan(0)
    expect(r.realMutationCount).toBeGreaterThan(0)
    expect(r.reconcileDryRun).toBe(false)
    expect(r.mutationDryRun).toBe(true)
    expect(r.reconcileShouldAlert).toBe(true) // live
    expect(r.mutationShouldAlert).toBe(false) // still dryRun despite a real mutation
  })

  it('no finding → no alert even when promoted', () => {
    const r = runChipsCorrectnessGate({
      orderedSnapshots: [snap(day(1), { A: { inst: 1000, margin: -2 } })],
      finmindByCode: { A: { inst: 1000, margin: -2 } },
      dryRun: false,
    })
    expect(r.hasFinding).toBe(false)
    expect(r.reconcileShouldAlert).toBe(false)
    expect(r.mutationShouldAlert).toBe(false)
    expect(r.shouldAlert).toBe(false)
  })

  it('field specs use delta modes and absolute floors for chips', () => {
    const inst = CHIPS_MUTATION_FIELD_SPECS.find((s) => s.field === 'inst')
    const margin = CHIPS_MUTATION_FIELD_SPECS.find((s) => s.field === 'margin')
    const big = CHIPS_MUTATION_FIELD_SPECS.find((s) => s.field === 'big')
    expect(inst.changeMode).toBe('lotsDelta')
    expect(inst.absFloor).toBe(500)
    expect(margin.changeMode).toBe('ppDelta')
    expect(margin.absFloor).toBe(1)
    expect(big.changeMode).toBe('ppDelta')
    expect(big.asOfKey).toBe('big')
    expect(DEFAULT_RECONCILE_TOLERANCE.instRelPct).toBeGreaterThan(0)
  })
})
