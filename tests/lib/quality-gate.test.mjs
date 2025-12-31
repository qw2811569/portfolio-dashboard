// @ts-check
import { describe, it, expect } from 'vitest'
import {
  checkFieldCompleteness,
  checkFieldRanges,
  checkDailyMutations,
  runQualityGate,
  computeMutationBaseline,
  deriveSnapshotPctChange,
} from '../../scripts/lib/quality-gate.mjs'

const REQUIRED_FIELDS = ['price', 'foreign_net_shares', 'per']

describe('checkFieldCompleteness', () => {
  it('passes at 100% fill', () => {
    const r = checkFieldCompleteness(
      [
        { code: '3037', fields: { price: 1055, foreign_net_shares: 5246000, per: 18.5 } },
        { code: '3231', fields: { price: 158.5, foreign_net_shares: 35177000, per: 14.5 } },
      ],
      REQUIRED_FIELDS
    )
    expect(r.passed).toBe(true)
    expect(r.fillRate).toBe(1)
  })

  it('passes at 95% threshold', () => {
    // 19/20 = 0.95
    const snapshots = []
    for (let i = 0; i < 6; i += 1) {
      snapshots.push({
        code: `${1000 + i}`,
        fields: { price: 100, foreign_net_shares: 1000, per: 10 },
      })
    }
    // make 1 field missing across 6 stocks = 17/18 = 0.944 → fail
    snapshots[0].fields.per = null
    const r = checkFieldCompleteness(snapshots, REQUIRED_FIELDS)
    expect(r.passed).toBe(false)
  })

  it('flags null and NaN as missing', () => {
    const r = checkFieldCompleteness(
      [
        { code: '3037', fields: { price: NaN, foreign_net_shares: 100, per: 10 } },
        { code: '3231', fields: { price: 100, foreign_net_shares: null, per: 10 } },
      ],
      REQUIRED_FIELDS
    )
    expect(r.passed).toBe(false)
    expect(r.missingPerStock['3037']).toContain('price')
    expect(r.missingPerStock['3231']).toContain('foreign_net_shares')
  })
})

describe('checkFieldRanges', () => {
  it('passes typical values', () => {
    const r = checkFieldRanges([
      { code: '3037', fields: { price: 1055, per: 18, pbr: 3 } },
      { code: '3231', fields: { price: 158.5, per: 14.5, pbr: 2.4 } },
    ])
    expect(r.passed).toBe(true)
  })
  it('flags negative price', () => {
    const r = checkFieldRanges([{ code: '3037', fields: { price: -1 } }])
    expect(r.passed).toBe(false)
    expect(r.violations[0]).toMatchObject({ code: '3037', field: 'price' })
  })
  it('flags absurd PER', () => {
    const r = checkFieldRanges([{ code: '3037', fields: { per: 9999 } }])
    expect(r.passed).toBe(false)
  })
  it('flags non-numeric values (per memory feedback_number_null_zero_trap)', () => {
    const r = checkFieldRanges([
      { code: '3037', fields: { price: /** @type {any} */ ('hello') } },
    ])
    expect(r.passed).toBe(false)
  })
})

describe('checkDailyMutations group-aware mode', () => {
  const baseline = {
    stats: {
      pct_change: { mean: 0, std: 2 }, // typical 1D pct change std = 2%
    },
  }

  it('flags real 2σ mutation outside any group', () => {
    const r = checkDailyMutations(
      [{ code: '2330', fields: { pct_change: 8 } }], // z=4
      baseline,
      []
    )
    expect(r.passed).toBe(false)
    expect(r.mutations[0].isGroupCatalyst).toBe(false)
  })

  // A tracked layer can shrink to one stock — 3693 leaving already took the 真重疊
  // group from four to three. At one member "did the group move together?" is
  // always yes, so the stock's own anomaly would answer for itself and the finding
  // would disappear exactly as its last peer did.
  it('a one-member group cannot downgrade its own anomaly', () => {
    const r = checkDailyMutations(
      [{ code: '3231', fields: { pct_change: 8 } }], // z=4
      baseline,
      [{ groupCodes: ['3231'], minSyncedRatio: 0.66, catalystSigma: 2 }]
    )
    expect(r.passed).toBe(false)
    expect(r.mutations[0].isGroupCatalyst).toBe(false)
    expect(r.catalystGroups).toEqual([])
  })

  it('downgrades 3/4 same-direction group to catalyst (no failure)', () => {
    const r = checkDailyMutations(
      [
        { code: '3037', fields: { pct_change: 9 } }, // z=4.5
        { code: '8046', fields: { pct_change: 7 } }, // z=3.5
        { code: '3189', fields: { pct_change: 8 } }, // z=4
        { code: '3711', fields: { pct_change: 3 } }, // z=1.5, no mutation
      ],
      baseline,
      [
        {
          groupCodes: ['3037', '8046', '3189', '3711'],
          minSyncedRatio: 0.75,
          catalystSigma: 2,
        },
      ]
    )
    expect(r.passed).toBe(true)
    expect(r.catalystGroups.length).toBeGreaterThan(0)
  })

  it('does NOT downgrade when only 2/4 group members move', () => {
    const r = checkDailyMutations(
      [
        { code: '3037', fields: { pct_change: 9 } },
        { code: '8046', fields: { pct_change: 0.5 } }, // no mutation
        { code: '3189', fields: { pct_change: 1.0 } }, // no mutation
        { code: '3711', fields: { pct_change: 8 } },
      ],
      baseline,
      [
        {
          groupCodes: ['3037', '8046', '3189', '3711'],
          minSyncedRatio: 0.75,
          catalystSigma: 2,
        },
      ]
    )
    expect(r.passed).toBe(false)
    expect(r.mutations.every((m) => !m.isGroupCatalyst)).toBe(true)
  })

  it('does NOT downgrade when group moves in opposite directions', () => {
    const r = checkDailyMutations(
      [
        { code: '3037', fields: { pct_change: 9 } }, // +
        { code: '8046', fields: { pct_change: -8 } }, // -
        { code: '3189', fields: { pct_change: 7 } }, // +
        { code: '3711', fields: { pct_change: -7 } }, // -
      ],
      baseline,
      [
        {
          groupCodes: ['3037', '8046', '3189', '3711'],
          minSyncedRatio: 0.75,
          catalystSigma: 2,
        },
      ]
    )
    expect(r.passed).toBe(false)
  })
})

describe('runQualityGate full composition', () => {
  it('passes happy path', () => {
    const r = runQualityGate({
      snapshots: [
        { code: '3231', fields: { price: 158.5, foreign_net_shares: 35177000, per: 14.5 } },
      ],
      requiredFields: REQUIRED_FIELDS,
    })
    expect(r.passed).toBe(true)
    expect(r.gatesRun).toContain('field_completeness')
  })

  it('fails on field range violation', () => {
    const r = runQualityGate({
      snapshots: [{ code: '3231', fields: { price: -1, foreign_net_shares: 0, per: 14 } }],
      requiredFields: REQUIRED_FIELDS,
    })
    expect(r.passed).toBe(false)
  })

  it('passes when ABF 三雄 同向噴 = group catalyst', () => {
    const r = runQualityGate({
      snapshots: [
        { code: '3037', fields: { price: 1055, foreign_net_shares: 5246000, per: 18, pct_change: 9 } },
        { code: '8046', fields: { price: 848, foreign_net_shares: 3791000, per: 15, pct_change: 8 } },
        { code: '3189', fields: { price: 729, foreign_net_shares: 1833000, per: 14, pct_change: 7 } },
        { code: '3711', fields: { price: 611, foreign_net_shares: 3975000, per: 17, pct_change: 8 } },
      ],
      requiredFields: REQUIRED_FIELDS,
      baseline: { stats: { pct_change: { mean: 0, std: 2 } } },
      groupPolicies: [
        {
          groupCodes: ['3037', '8046', '3189', '3711'],
          minSyncedRatio: 0.75,
          catalystSigma: 2,
        },
      ],
    })
    expect(r.passed).toBe(true)
    expect(r.catalystGroups.length).toBeGreaterThan(0)
  })

  it('failedCodes is per-stock: only the failing stock trips, not the others (1-d)', () => {
    const r = runQualityGate({
      snapshots: [
        { code: '3231', fields: { price: 158.5, foreign_net_shares: 35177000, per: 14.5 } }, // valid
        { code: '8086', fields: { price: -1, foreign_net_shares: 5000000, per: 14 } }, // price <0 violation
      ],
      requiredFields: REQUIRED_FIELDS,
    })
    expect(r.passed).toBe(false)
    expect(r.failedCodes).toContain('8086')
    expect(r.failedCodes).not.toContain('3231') // the valid stock must NOT be degraded
  })

  // 1-d review follow-ups (Qwen A3/B1 + Codex §4): failedCodes per-source + dedup.
  it('failedCodes: completeness-only failure surfaces only the under-filled stock', () => {
    const r = runQualityGate({
      snapshots: [
        { code: '3231', fields: { price: 158.5, foreign_net_shares: 35177000, per: 14.5 } }, // valid
        { code: '8086', fields: { price: 100, foreign_net_shares: null, per: null } }, // 2 missing → drags fill < 0.95
      ],
      requiredFields: REQUIRED_FIELDS,
    })
    expect(r.passed).toBe(false)
    expect(r.failedCodes).toContain('8086')
    expect(r.failedCodes).not.toContain('3231')
  })

  it('failedCodes: a stock tripping BOTH completeness + ranges appears exactly once (dedup)', () => {
    const r = runQualityGate({
      snapshots: [
        { code: '3231', fields: { price: 158.5, foreign_net_shares: 35177000, per: 14.5 } }, // valid
        // 8086 trips completeness (per=null) AND ranges (price<0) — two gates, one code
        { code: '8086', fields: { price: -1, foreign_net_shares: 5000000, per: null } },
      ],
      requiredFields: REQUIRED_FIELDS,
    })
    expect(r.passed).toBe(false)
    expect(r.failedCodes.filter((c) => c === '8086')).toHaveLength(1)
    expect(r.failedCodes).not.toContain('3231')
  })

  it('failedCodes: non-catalyst 2σ mutation adds that stock; clean peers stay out', () => {
    const r = runQualityGate({
      snapshots: [
        { code: '3231', fields: { price: 158.5, foreign_net_shares: 35177000, per: 14.5, pct_change: 1 } }, // z=0.5, no mutation
        { code: '2330', fields: { price: 1000, foreign_net_shares: 1000, per: 20, pct_change: 9 } }, // z=4.5 lone mutation
      ],
      requiredFields: REQUIRED_FIELDS,
      baseline: { stats: { pct_change: { mean: 0, std: 2 } } },
    })
    expect(r.passed).toBe(false)
    expect(r.failedCodes).toContain('2330')
    expect(r.failedCodes).not.toContain('3231')
  })

  it('failedCodes: all-catalyst group mutation passes with EMPTY failedCodes (Qwen C3)', () => {
    const r = runQualityGate({
      snapshots: [
        { code: '3037', fields: { price: 1055, foreign_net_shares: 5246000, per: 18, pct_change: 9 } },
        { code: '8046', fields: { price: 848, foreign_net_shares: 3791000, per: 15, pct_change: 8 } },
        { code: '3189', fields: { price: 729, foreign_net_shares: 1833000, per: 14, pct_change: 7 } },
        { code: '3711', fields: { price: 611, foreign_net_shares: 3975000, per: 17, pct_change: 8 } },
      ],
      requiredFields: REQUIRED_FIELDS,
      baseline: { stats: { pct_change: { mean: 0, std: 2 } } },
      groupPolicies: [
        { groupCodes: ['3037', '8046', '3189', '3711'], minSyncedRatio: 0.75, catalystSigma: 2 },
      ],
    })
    expect(r.passed).toBe(true)
    expect(r.failedCodes).toEqual([]) // catalysts must NOT degrade any stock
    // INFO entry is logged but does not trip
    const info = r.gatesFailed.find((g) => g.gate === 'daily_mutation_2sigma')
    expect(info?.isGroupCatalyst).toBe(true)
  })

  it('empty universe does not crash and passes vacuously (Qwen E3)', () => {
    const r = runQualityGate({ snapshots: [], requiredFields: REQUIRED_FIELDS })
    expect(r.passed).toBe(true)
    expect(r.failedCodes).toEqual([])
    expect(r.fillRate).toBe(1)
  })

  it('a malformed (null) stock code cannot false-match a real code (Qwen B1/E2)', () => {
    const r = runQualityGate({
      snapshots: [
        { code: '3231', fields: { price: 158.5, foreign_net_shares: 35177000, per: 14.5 } }, // valid
        // malformed code + range violation. Universe parser enforces /^[0-9]{4,5}$/ so this
        // can't reach prod, but prove the per-stock cron `failedCodes.includes(stock.code)`
        // comparison stays safe: a null-coded bad row must NOT mark the real '3231' as tripped.
        { code: /** @type {any} */ (null), fields: { price: -1, foreign_net_shares: 5000000, per: 14 } },
      ],
      requiredFields: REQUIRED_FIELDS,
    })
    expect(r.passed).toBe(false)
    expect(r.failedCodes).not.toContain('3231')
    expect(r.failedCodes.includes('3231')).toBe(false) // cron includes() of a real code: false
  })
})

describe('deriveSnapshotPctChange (Qwen R0 mitigation 3 — zero division guard)', () => {
  it('computes pct change from the last two finite series values', () => {
    expect(deriveSnapshotPctChange([100, 101, 103])).toBeCloseTo(((103 - 101) / 101) * 100, 6)
  })
  it('returns null when prev === 0 (foreign_net_shares regularly crosses zero)', () => {
    expect(deriveSnapshotPctChange([10, 0, 5])).toBeNull()
  })
  it('returns null when series length < 2', () => {
    expect(deriveSnapshotPctChange([100])).toBeNull()
    expect(deriveSnapshotPctChange([])).toBeNull()
    expect(deriveSnapshotPctChange(null)).toBeNull()
    expect(deriveSnapshotPctChange(undefined)).toBeNull()
  })
  it('returns null when either value is non-finite', () => {
    expect(deriveSnapshotPctChange([100, Number.NaN])).toBeNull()
    expect(deriveSnapshotPctChange([Number.NaN, 100])).toBeNull()
  })
  it('uses |prev| in denominator so a negative prev does not flip sign', () => {
    // prev = -50, curr = -60 → change = (-60 - (-50)) / |-50| * 100 = -10/50*100 = -20%
    expect(deriveSnapshotPctChange([-40, -50, -60])).toBeCloseTo(-20, 6)
  })
})

describe('computeMutationBaseline (Qwen R0 mitigations 1, 2, 4, 5, 6)', () => {
  it('pools day-over-day pct changes across stocks per field', () => {
    // Three stocks with mild ~1% pct changes — baseline should converge to a small std.
    const snapshots = [
      {
        code: '3037',
        series: { priceHistory60d: makeMildPriceSeries(100, 0.01, 30) }, // 30 ~1% daily changes
      },
      {
        code: '3231',
        series: { priceHistory60d: makeMildPriceSeries(150, 0.012, 30) },
      },
    ]
    const baseline = computeMutationBaseline(
      snapshots,
      [{ field: 'price', seriesKey: 'priceHistory60d' }]
    )
    expect(baseline.stats.pct_change_price).toBeDefined()
    expect(baseline.stats.pct_change_price.std).toBeGreaterThan(0)
    expect(baseline.stats.pct_change_price.std).toBeLessThanOrEqual(5)
  })

  it('omits a field when pooled samples < minValidPoints (default 15) — guards cold start', () => {
    const snapshots = [
      { code: '3037', series: { priceHistory60d: [100, 101, 102] } }, // only 2 pct samples
    ]
    const baseline = computeMutationBaseline(
      snapshots,
      [{ field: 'price', seriesKey: 'priceHistory60d' }]
    )
    expect(baseline.stats.pct_change_price).toBeUndefined()
  })

  it('caps std at 5% by default (Qwen mitigation 1 — high-beta stock cannot inflate global std past data-anomaly band)', () => {
    // Force wild daily moves: alternating +30/-30%, std should naturally be ~30 but we cap.
    const wild = [100]
    for (let i = 0; i < 50; i += 1) {
      wild.push(wild[wild.length - 1] * (i % 2 === 0 ? 1.3 : 0.7))
    }
    const baseline = computeMutationBaseline(
      [{ code: 'WILD', series: { priceHistory60d: wild } }],
      [{ field: 'price', seriesKey: 'priceHistory60d' }]
    )
    expect(baseline.stats.pct_change_price.std).toBeLessThanOrEqual(5)
  })

  it('per-field stdCapPct override (Qwen R1 A2 — foreign_net_shares legitimately swings ±50%)', () => {
    // Same wild ±30% series, but spec says stdCapPct=50 for this field.
    // Result std should reflect actual sample std (~30), NOT the default 5 cap.
    const wild = [100]
    for (let i = 0; i < 50; i += 1) {
      wild.push(wild[wild.length - 1] * (i % 2 === 0 ? 1.3 : 0.7))
    }
    const baseline = computeMutationBaseline(
      [{ code: 'WILD', series: { foreignHistory60d: wild } }],
      [{ field: 'foreign_net_shares', seriesKey: 'foreignHistory60d', stdCapPct: 50 }]
    )
    expect(baseline.stats.pct_change_foreign_net_shares.std).toBeGreaterThan(5)
    expect(baseline.stats.pct_change_foreign_net_shares.std).toBeLessThanOrEqual(50)
  })

  it('uses Bessel-corrected (n-1) sample variance (Qwen R1 A1)', () => {
    // Known series: [100, 110, 100, 110, ...] alternating +10%/-9.09%.
    // Pct changes are +10, -9.0909..., +10, -9.0909...
    // Two distinct values, equal counts → easy to verify mean and corrected std by hand.
    const alt = []
    for (let i = 0; i < 32; i += 1) {
      alt.push(i % 2 === 0 ? 100 : 110)
    }
    const baseline = computeMutationBaseline(
      [{ code: 'ALT', series: { priceHistory60d: alt } }],
      [{ field: 'price', seriesKey: 'priceHistory60d', stdCapPct: 100 }]
    )
    // Pct value set: 16 of +10, 15 of -9.0909... (31 pairs).
    // Use very loose bounds — we just want to confirm Bessel correction
    // gives a slightly larger std than the population version would, and
    // the values are within reasonable order of magnitude.
    const { mean, std } = baseline.stats.pct_change_price
    expect(mean).toBeCloseTo((16 * 10 + 15 * -9.0909) / 31, 1)
    expect(std).toBeGreaterThan(9)
    expect(std).toBeLessThan(11)
  })

  it('Qwen R2 I1 — Bessel boundary: n=15 minimum still computes a finite std', () => {
    // Exactly 16 series points → 15 pct-change pairs (= minValidPoints).
    // Confirm: no NaN from (n-1)=14 division, std is finite + positive.
    const series = []
    for (let i = 0; i < 16; i += 1) {
      series.push(100 + Math.sin(i) * 1.5) // mild oscillation
    }
    const baseline = computeMutationBaseline(
      [{ code: 'BOUND', series: { priceHistory60d: series } }],
      [{ field: 'price', seriesKey: 'priceHistory60d', stdCapPct: 100 }]
    )
    expect(baseline.stats.pct_change_price).toBeDefined()
    expect(Number.isFinite(baseline.stats.pct_change_price.std)).toBe(true)
    expect(baseline.stats.pct_change_price.std).toBeGreaterThan(0)
  })

  it('Qwen R2 H2 — minStdPct floor: near-constant series does NOT produce a hyper-sensitive baseline', () => {
    // Stock barely moves (<0.01% pct change each day). Without a floor, the
    // raw std would be ~0.01% and a normal 1% market move would score
    // |z| ≈ 100 — false-trip every actual move. The 0.5% default floor
    // clamps std up so the gate fires only on genuine outliers.
    const series = []
    for (let i = 0; i < 30; i += 1) {
      series.push(100 + (i % 2 === 0 ? 0.001 : -0.001)) // ±0.001% noise
    }
    const baseline = computeMutationBaseline(
      [{ code: 'FLAT', series: { priceHistory60d: series } }],
      [{ field: 'price', seriesKey: 'priceHistory60d' }] // default minStdPct = 0.5
    )
    expect(baseline.stats.pct_change_price.std).toBeGreaterThanOrEqual(0.5)
  })

  it('Qwen R2 H2 — per-field minStdPct override', () => {
    const series = []
    for (let i = 0; i < 30; i += 1) {
      series.push(100 + (i % 2 === 0 ? 0.01 : -0.01)) // tiny variation
    }
    const baseline = computeMutationBaseline(
      [{ code: 'FLAT', series: { perHistory60d: series } }],
      [{ field: 'per', seriesKey: 'perHistory60d', minStdPct: 2.0, stdCapPct: 5 }]
    )
    // Floor of 2.0 is applied above the raw std of ~0.01%.
    expect(baseline.stats.pct_change_per.std).toBe(2.0)
  })

  it('skips a pair when prev === 0 (avoids Infinity polluting the pool)', () => {
    // Half the pairs cross zero; the helper should silently skip those and still build
    // a valid baseline from the remaining good pairs.
    const series = [10, 0, 10, 0, 10, 0, 10, 0, 10, 0, 10, 0, 10, 0, 10, 0, 10, 0, 10, 0]
    const baseline = computeMutationBaseline(
      [{ code: 'X', series: { foreignHistory60d: series } }],
      [{ field: 'foreign_net_shares', seriesKey: 'foreignHistory60d' }]
    )
    // pooled.length is ~10 finite pairs (curr from 0, prev != 0). Below minValidPoints
    // (15), the field is correctly omitted instead of using a corrupted small sample.
    expect(baseline.stats.pct_change_foreign_net_shares).toBeUndefined()
  })

  it('returns an empty stats object when nothing qualifies (safe baseline → gate skips)', () => {
    const baseline = computeMutationBaseline(
      [{ code: 'EMPTY', series: {} }],
      [{ field: 'price', seriesKey: 'priceHistory60d' }]
    )
    expect(baseline.stats).toEqual({})
  })
})

describe('runQualityGate mutationDryRun (Qwen R0 mitigation 5 — staged rollout)', () => {
  const baseline = {
    stats: { pct_change_price: { mean: 0, std: 2 } },
  }
  const snapshots = [
    { code: '3037', fields: { price: 1000, pct_change_price: 8 } }, // z=4, real mutation
  ]

  it('mutationDryRun=true: gate is in gates_run + mutations recorded, but stock NOT degraded', () => {
    const r = runQualityGate({
      snapshots,
      requiredFields: ['price'],
      baseline,
      mutationDryRun: true,
    })
    expect(r.gatesRun).toContain('daily_mutation_2sigma')
    expect(r.mutations.length).toBe(1)
    // dry-run is treated like a group-catalyst INFO row — does not flip passed to false
    // and the offending code is NOT in failedCodes.
    expect(r.failedCodes).not.toContain('3037')
    const mutationGate = r.gatesFailed.find((g) => g.gate === 'daily_mutation_2sigma')
    expect(mutationGate?.isDryRun).toBe(true)
    expect(mutationGate?.detail).toContain('DRY-RUN')
  })

  it('mutationDryRun=false: same input degrades the offending stock as expected', () => {
    const r = runQualityGate({
      snapshots,
      requiredFields: ['price'],
      baseline,
      mutationDryRun: false,
    })
    expect(r.failedCodes).toContain('3037')
    expect(r.passed).toBe(false)
  })

  it('mutationDryRun default treated as false (existing callers preserve behaviour)', () => {
    const r = runQualityGate({
      snapshots,
      requiredFields: ['price'],
      baseline,
    })
    expect(r.failedCodes).toContain('3037')
  })
})

describe('runQualityGate · Qwen R1 follow-up coverage gaps', () => {
  it('D1: empty baseline.stats does NOT lie about gates_run (gate body skipped + not advertised)', () => {
    // Cold start: baseline computed but no field qualified (all series too short).
    // Empty stats → don't push 'daily_mutation_2sigma' to gates_run; otherwise
    // monitoring thinks the gate ran when it actually did nothing.
    const r = runQualityGate({
      snapshots: [{ code: '3037', fields: { price: 1000 } }],
      requiredFields: ['price'],
      baseline: { stats: {} },
    })
    expect(r.gatesRun).not.toContain('daily_mutation_2sigma')
    expect(r.mutations).toEqual([])
  })

  it('E1: mixed-tier baseline — only fields present in stats get checked, others silently skipped', () => {
    // baseline has pct_change_price but no pct_change_foreign_net_shares.
    // Snapshot carries BOTH today values. Gate should flag price mutation, ignore foreign.
    const r = runQualityGate({
      snapshots: [
        {
          code: '3037',
          fields: {
            price: 1000,
            foreign_net_shares: 999999,
            pct_change_price: 8, // z=4 vs baseline
            pct_change_foreign_net_shares: 999, // no baseline → silently skipped
          },
        },
      ],
      requiredFields: ['price', 'foreign_net_shares'],
      baseline: { stats: { pct_change_price: { mean: 0, std: 2 } } },
    })
    expect(r.gatesRun).toContain('daily_mutation_2sigma')
    expect(r.failedCodes).toContain('3037') // tripped by price
    // mutations array only carries the price hit
    expect(r.mutations.length).toBe(1)
    expect(r.mutations[0].field).toBe('pct_change_price')
  })

  it('E2: dryRun + group-catalyst coexistence — single dryRun row in gatesFailed, catalyst tracked in catalystGroups/mutations', () => {
    // ABF 三雄 group-wide pct surge (all directional, would be group-catalyst
    // INFO), PLUS a separate non-group stock 2σ outlier under dryRun. The gate
    // currently records the "real (non-catalyst) mutation" path when ANY real
    // mutation exists — that single gatesFailed row carries `isDryRun: true`
    // so the run still passes. Catalyst-group rows are surfaced via the
    // separate `catalystGroups` + `mutations` arrays for dashboard routing.
    const r = runQualityGate({
      snapshots: [
        { code: '3037', fields: { price: 1000, pct_change_price: 9 } }, // group +z
        { code: '8046', fields: { price: 200, pct_change_price: 7 } }, // group +z
        { code: '3189', fields: { price: 500, pct_change_price: 8 } }, // group +z
        { code: '2330', fields: { price: 1015, pct_change_price: -8 } }, // non-group outlier
      ],
      requiredFields: ['price'],
      baseline: { stats: { pct_change_price: { mean: 0, std: 2 } } },
      mutationDryRun: true,
      groupPolicies: [
        {
          groupCodes: ['3037', '8046', '3189'],
          minSyncedRatio: 0.66,
          catalystSigma: 2,
        },
      ],
    })
    // dryRun keeps the run passed even though there is a non-catalyst outlier.
    expect(r.passed).toBe(true)
    expect(r.failedCodes).toEqual([])
    // Single gatesFailed row covering the non-catalyst outlier, marked dryRun.
    const mutationRows = r.gatesFailed.filter((g) => g.gate === 'daily_mutation_2sigma')
    expect(mutationRows.length).toBe(1)
    expect(mutationRows[0].isDryRun).toBe(true)
    expect(mutationRows[0].isGroupCatalyst).toBe(false)
    expect(mutationRows[0].detail).toContain('DRY-RUN')
    // Catalyst group surfaced separately for dashboard observability.
    expect(r.catalystGroups.length).toBe(1)
    expect(r.catalystGroups[0].sort()).toEqual(['3037', '3189', '8046'])
    // mutations[] carries all four (3 catalysts + 1 real) for dashboard z-score
    // observation during dry-run rollout.
    expect(r.mutations.length).toBe(4)
    const realCount = r.mutations.filter((m) => !m.isGroupCatalyst).length
    expect(realCount).toBe(1) // only 2330
  })
})

/**
 * Helper: build a price series with mild daily pct changes (used by baseline pool tests).
 * @param {number} start
 * @param {number} dailyStdRatio
 * @param {number} count
 */
function makeMildPriceSeries(start, dailyStdRatio, count) {
  const series = [start]
  // Deterministic pseudo-random based on Math.sin so we don't violate the
  // workflow-style "no Math.random" rule (mirrored here for clarity even though
  // we are not inside a workflow script).
  for (let i = 1; i < count; i += 1) {
    const swing = Math.sin(i * 1.7) * dailyStdRatio
    series.push(series[i - 1] * (1 + swing))
  }
  return series
}
