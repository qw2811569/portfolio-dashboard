// @ts-check
/**
 * quality-gate.mjs
 *
 * Per-run Quality Gate. Called at the artifact-write boundary in
 * scripts/podcast-cron.mjs (Day 4 Codex work) and the result is written
 * into run.log.jsonl `quality_gate` block.
 *
 * Spec refs:
 *   - 2026-05-29-mvp-cron-plan.md v0.2 §7.3 (group-aware mode)
 *   - schemas/run-log.schema.json#/properties/quality_gate
 *
 * Pure: no I/O. Caller provides snapshot data + (optionally) historical
 * baseline for differential checks.
 */

const FIELD_TYPES = {
  price: { min: 0, max: 100000 },
  foreign_net_shares: { min: -1e9, max: 1e9 }, // 張 → ×1000 股
  // R2 fix: relaxed PER ceiling — high-growth / biotech / GaAs stocks (e.g. 景碩, 藥華藥)
  // routinely hit 200-500 during catalyst cycles before normalization.
  per: { min: -200, max: 1000 },
  pbr: { min: 0, max: 100 },
  market_cap_billion: { min: 0, max: 1e7 },
  // Revenue YoY can hit > 1000% for small caps on first-year breakouts (e.g. 興富發 +4078%).
  rev_yoy_pct: { min: -100, max: 10000 },
  eps: { min: -200, max: 200 },
}

/**
 * @typedef {Object} GroupAwarePolicy
 * @property {string[]} groupCodes - 同族 stock codes (e.g. ABF 三雄)
 * @property {number} minSyncedRatio - 0-1, e.g. 0.75 (3/4 同向才算 catalyst)
 * @property {number} catalystSigma - 突變閾值 (e.g. 2σ)
 *
 * @typedef {Object} StockSnapshot
 * @property {string} code
 * @property {Record<string, number | null>} fields
 *
 * @typedef {Object} HistoricalBaseline
 * @property {Record<string, { mean: number, std: number }>} stats  per-field baseline (e.g. trailing 20D mean/std of d/d change)
 *
 * @typedef {Object} GateResult
 * @property {boolean} passed
 * @property {string[]} gatesRun
 * @property {Array<{gate:string,detail:string,isGroupCatalyst?:boolean}>} gatesFailed
 */

/**
 * Required fields completeness check.
 *
 * @param {StockSnapshot[]} snapshots
 * @param {string[]} requiredFields
 * @returns {{ passed: boolean, fillRate: number, missingPerStock: Record<string, string[]> }}
 */
export function checkFieldCompleteness(snapshots, requiredFields) {
  const missingPerStock = /** @type {Record<string, string[]>} */ ({})
  let totalSlots = 0
  let filledSlots = 0
  for (const snap of snapshots) {
    const missing = []
    for (const f of requiredFields) {
      totalSlots += 1
      const v = snap.fields?.[f]
      if (v == null || (typeof v === 'number' && !Number.isFinite(v))) {
        missing.push(f)
      } else {
        filledSlots += 1
      }
    }
    if (missing.length > 0) missingPerStock[snap.code] = missing
  }
  const fillRate = totalSlots > 0 ? filledSlots / totalSlots : 1
  return {
    passed: fillRate >= 0.95,
    fillRate,
    missingPerStock,
  }
}

/**
 * Field type / value-range check.
 *
 * @param {StockSnapshot[]} snapshots
 * @returns {{ passed: boolean, violations: Array<{code:string,field:string,value:any,range:string}> }}
 */
export function checkFieldRanges(snapshots) {
  const violations = []
  for (const snap of snapshots) {
    for (const [field, range] of Object.entries(FIELD_TYPES)) {
      const v = snap.fields?.[field]
      if (v == null) continue
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        violations.push({
          code: snap.code,
          field,
          value: v,
          range: 'non-numeric',
        })
        continue
      }
      if (v < range.min || v > range.max) {
        violations.push({
          code: snap.code,
          field,
          value: v,
          range: `[${range.min}, ${range.max}]`,
        })
      }
    }
  }
  return { passed: violations.length === 0, violations }
}

/**
 * Day-over-day mutation check with group-aware mode.
 *
 * For each stock + field, compute z-score of d/d change vs baseline.
 * If |z| > catalystSigma, mark as "突變 candidate".
 *
 * Group-aware: if a group has >= minSyncedRatio members突變 in the SAME
 * direction, mark the whole group as catalyst (downgrade to INFO instead
 * of issue). Per plan §7.3 Codex 降級項 #4.
 *
 * @param {StockSnapshot[]} snapshots
 * @param {HistoricalBaseline} baseline
 * @param {GroupAwarePolicy[]} groupPolicies
 * @returns {{
 *   passed: boolean,
 *   mutations: Array<{code:string,field:string,zscore:number,isGroupCatalyst:boolean}>,
 *   catalystGroups: string[][]
 * }}
 */
export function checkDailyMutations(snapshots, baseline, groupPolicies = []) {
  const mutations = []
  const snapMap = new Map(snapshots.map((s) => [s.code, s]))

  // First pass: collect raw mutations.
  for (const snap of snapshots) {
    for (const [field, value] of Object.entries(snap.fields)) {
      if (value == null || !Number.isFinite(value)) continue
      const stat = baseline.stats?.[field]
      if (stat == null || !Number.isFinite(stat.mean) || !Number.isFinite(stat.std) || stat.std === 0) {
        continue
      }
      const z = (value - stat.mean) / stat.std
      if (Math.abs(z) > 2) {
        mutations.push({ code: snap.code, field, zscore: z, isGroupCatalyst: false })
      }
    }
  }

  // Second pass: apply group-aware mode.
  const catalystGroups = []
  for (const policy of groupPolicies) {
    // A group of one cannot move "in sync": the ratio is always 1, so the stock's
    // own anomaly downgrades itself and the finding vanishes precisely when no
    // peer is left to corroborate it.
    if (!Array.isArray(policy.groupCodes) || policy.groupCodes.length < 2) continue
    const groupMutations = mutations.filter(
      (m) => policy.groupCodes.includes(m.code) && Math.abs(m.zscore) > policy.catalystSigma
    )
    if (groupMutations.length === 0) continue

    // Bucket by field, check directional agreement.
    /** @type {Record<string, {pos:number,neg:number,codes:Set<string>}>} */
    const byField = {}
    for (const m of groupMutations) {
      byField[m.field] = byField[m.field] || { pos: 0, neg: 0, codes: new Set() }
      if (m.zscore > 0) byField[m.field].pos += 1
      else byField[m.field].neg += 1
      byField[m.field].codes.add(m.code)
    }

    for (const [field, bucket] of Object.entries(byField)) {
      const total = bucket.pos + bucket.neg
      const syncRatio = Math.max(bucket.pos, bucket.neg) / policy.groupCodes.length
      const directional = bucket.pos === total || bucket.neg === total
      if (directional && syncRatio >= policy.minSyncedRatio) {
        // Mark these mutations as catalyst.
        for (const m of mutations) {
          if (bucket.codes.has(m.code) && m.field === field) {
            m.isGroupCatalyst = true
          }
        }
        catalystGroups.push([...bucket.codes])
      }
    }
  }

  // Pass if no NON-catalyst mutations remain.
  const realMutations = mutations.filter((m) => !m.isGroupCatalyst)
  return {
    passed: realMutations.length === 0,
    mutations,
    catalystGroups,
  }
}

/**
 * Compute pct-change baseline (Qwen R0/R1 mitigation pass).
 *
 * For each field in `fieldSpecs`, look at every snapshot's series
 * (`spec.seriesKey`, e.g. `priceHistory60d` for `price`), turn the
 * series into day-over-day pct changes, pool the pct changes across
 * all stocks, and return `{mean, std}` per field.
 *
 * Guards baked in from R0 + R1 review:
 *   1. Pooled across stocks (pipeline-error detection, not portfolio-risk
 *      model — pooling catches scale-mismatch errors).
 *   2. `min_valid_points = 15` — fewer pct-change samples → field omitted;
 *      downstream gate skips it. Avoids cold-start false trips.
 *   3. `prev === 0` → skip that pair (foreign_net_shares regularly crosses
 *      zero; `(today - 0) / 0` would explode and pollute the pool).
 *   4. **Per-field std cap** — was a single hard 5% cap, R1 Qwen flagged
 *      that as wrong for `foreign_net_shares` (real day-over-day pct can
 *      legitimately be ±50% on chip-flow). Now driven by
 *      `spec.stdCapPct`; cron passes 5% for price/PER, 50% for
 *      foreign_net_shares.
 *   5. **Sample variance (Bessel-corrected)** — divide by `N-1` not `N`.
 *      R1 Qwen flagged the population estimator systematically
 *      underestimates std for finite samples.
 *   6. Returns `{ stats: { <baselineFieldName>: {mean, std} } }` matching
 *      the `checkDailyMutations` contract. Empty `stats` when nothing
 *      qualifies — the caller MUST check non-empty before pushing the
 *      gate name to `gates_run` (R1 Qwen D1: don't lie about silent skip).
 *
 * @param {Array<{code:string, series?: Record<string, number[]>}>} snapshots
 * @param {Array<{field:string, seriesKey:string, baselineFieldName?:string, stdCapPct?:number}>} fieldSpecs
 *   field      = real fields key like 'price'
 *   seriesKey  = key into snapshot.series like 'priceHistory60d'
 *   baselineFieldName (optional) = key in returned stats; default 'pct_change_<field>'
 *   stdCapPct (optional) = per-field upper cap; default `opts.defaultStdCapPct` (5)
 *   minStdPct (optional) = per-field lower floor; default `opts.defaultMinStdPct` (0.5)
 * @param {{minValidPoints?: number, defaultStdCapPct?: number, defaultMinStdPct?: number}} [opts]
 * @returns {HistoricalBaseline}
 */
export function computeMutationBaseline(snapshots, fieldSpecs, opts = {}) {
  const minValidPoints = opts.minValidPoints ?? 15
  const defaultStdCapPct = opts.defaultStdCapPct ?? 5.0
  // Qwen R2 H2 — minStdPct floor. Near-constant series (e.g. a stock that
  // moved <0.01% every day for 60 days, or a synthetic test fixture) produces
  // a vanishingly small std. Without a floor, any real 1% move scores
  // |z|>>2 and the gate flags it as anomaly even though 1% is well within
  // normal market noise. Floor sets the practical detection sensitivity.
  const defaultMinStdPct = opts.defaultMinStdPct ?? 0.5
  /** @type {Record<string, {mean: number, std: number}>} */
  const stats = {}

  for (const spec of fieldSpecs) {
    const baselineFieldName = spec.baselineFieldName || `pct_change_${spec.field}`
    const stdCapPct = spec.stdCapPct ?? defaultStdCapPct
    const minStdPct = spec.minStdPct ?? defaultMinStdPct
    /** @type {number[]} */
    const pooled = []
    for (const snap of snapshots) {
      const series = snap.series?.[spec.seriesKey]
      if (!Array.isArray(series) || series.length < 2) continue
      for (let i = 1; i < series.length; i += 1) {
        const prev = series[i - 1]
        const curr = series[i]
        if (!Number.isFinite(prev) || !Number.isFinite(curr)) continue
        if (prev === 0) continue
        const pct = ((curr - prev) / Math.abs(prev)) * 100
        if (!Number.isFinite(pct)) continue
        pooled.push(pct)
      }
    }
    if (pooled.length < minValidPoints) continue

    const mean = pooled.reduce((acc, v) => acc + v, 0) / pooled.length
    // Bessel-corrected sample variance: divide by (n-1). Safe because the
    // minValidPoints=15 guard above ensures n>=15, so n-1>=14 (no divide-by-zero).
    const sumSq = pooled.reduce((acc, v) => acc + (v - mean) * (v - mean), 0)
    const variance = sumSq / (pooled.length - 1)
    const rawStd = Math.sqrt(variance)
    // Clamp into [minStdPct, stdCapPct] — floor prevents near-constant series
    // from inflating z-scores; cap prevents one wild stock from desensitizing
    // the global detection.
    const std = Math.min(Math.max(rawStd, minStdPct), stdCapPct)
    if (std === 0) continue
    stats[baselineFieldName] = { mean, std }
  }

  return { stats }
}

/**
 * Compute the today-vs-prev pct change for one snapshot field in place.
 * Returns the derived value (or null when not derivable), letting the cron
 * append it under a `pct_change_<field>` key in snap.fields per Qwen R0
 * mitigation 4 (prefixed namespace to avoid downstream raw-iteration
 * collisions; still under `fields` so the existing checkDailyMutations
 * lookup contract holds).
 *
 * @param {number[] | undefined | null} series
 * @returns {number | null}
 */
export function deriveSnapshotPctChange(series) {
  if (!Array.isArray(series) || series.length < 2) return null
  const curr = series[series.length - 1]
  const prev = series[series.length - 2]
  if (!Number.isFinite(prev) || !Number.isFinite(curr)) return null
  if (prev === 0) return null
  const pct = ((curr - prev) / Math.abs(prev)) * 100
  return Number.isFinite(pct) ? pct : null
}

/**
 * Compose the full Quality Gate result for run.log.
 *
 * @param {{
 *   snapshots: StockSnapshot[],
 *   requiredFields: string[],
 *   baseline?: HistoricalBaseline,
 *   groupPolicies?: GroupAwarePolicy[],
 *   mutationDryRun?: boolean,
 * }} input
 * @returns {GateResult & { fillRate: number, mutations: any[], catalystGroups: any[] }}
 */
export function runQualityGate(input) {
  const gatesRun = ['field_completeness', 'field_ranges']
  const gatesFailed = []
  // Per-stock trip set: only the stocks that actually failed a (non-group-catalyst) gate,
  // so one bad stock no longer degrades all 10 (run-level → per-stock decision gate, 1-d).
  const failedCodes = new Set()

  const completeness = checkFieldCompleteness(input.snapshots, input.requiredFields)
  if (!completeness.passed) {
    gatesFailed.push({
      gate: 'field_completeness',
      detail: `fill_rate=${completeness.fillRate.toFixed(3)} < 0.95; missing=${JSON.stringify(
        completeness.missingPerStock
      )}`,
    })
    for (const code of Object.keys(completeness.missingPerStock || {})) failedCodes.add(code)
  }

  const ranges = checkFieldRanges(input.snapshots)
  if (!ranges.passed) {
    gatesFailed.push({
      gate: 'field_ranges',
      detail: `${ranges.violations.length} violation(s): ${JSON.stringify(ranges.violations.slice(0, 5))}`,
    })
    for (const v of ranges.violations) failedCodes.add(v.code)
  }

  let mutations = []
  let catalystGroups = []
  // Qwen R1 D1 — do NOT push gates_run if baseline.stats is empty.
  // Empty stats means cold-start / insufficient series → checkDailyMutations
  // would no-op on every field. Pushing 'daily_mutation_2sigma' to gates_run
  // in that case lies to monitoring ("gate ran" when it actually did nothing).
  const baselineUsable =
    input.baseline &&
    input.baseline.stats &&
    Object.keys(input.baseline.stats).length > 0

  if (baselineUsable) {
    gatesRun.push('daily_mutation_2sigma')
    const mut = checkDailyMutations(
      input.snapshots,
      input.baseline,
      input.groupPolicies || []
    )
    mutations = mut.mutations
    catalystGroups = mut.catalystGroups

    // Qwen R0 mitigation 5 (staged rollout) + R1 C1 (split semantics).
    // dryRun and group-catalyst are SEPARATE concepts:
    //   - group-catalyst = a known group-wide event, downgrade to INFO
    //   - dryRun         = observation mode, no degrade during rollout
    // Both keep `passed=true`, but the flags stay distinct so dashboard /
    // notify can route dryRun rows differently (e.g. "observing" badge
    // vs "catalyst" badge).
    const dryRun = input.mutationDryRun === true
    if (!mut.passed) {
      const real = mut.mutations.filter((m) => !m.isGroupCatalyst)
      gatesFailed.push({
        gate: 'daily_mutation_2sigma',
        detail: `${real.length} non-catalyst mutation(s) > 2σ${dryRun ? ' [DRY-RUN, no degrade]' : ''}: ${JSON.stringify(real.slice(0, 5))}`,
        isGroupCatalyst: false,
        isDryRun: dryRun,
      })
      if (!dryRun) {
        for (const m of real) failedCodes.add(m.code)
      }
    } else if (mut.mutations.length > 0) {
      // All mutations were catalysts — log INFO but pass.
      gatesFailed.push({
        gate: 'daily_mutation_2sigma',
        detail: `${mut.mutations.length} mutation(s) downgraded to INFO (group catalyst): ${JSON.stringify(catalystGroups)}`,
        isGroupCatalyst: true,
        isDryRun: false,
      })
    }
  }

  return {
    // `passed` excludes both group-catalyst INFO rows AND dryRun observations
    // — neither should degrade the run.
    passed:
      gatesFailed.filter((g) => !g.isGroupCatalyst && !g.isDryRun).length === 0,
    gatesRun,
    gatesFailed,
    // Codes that tripped a non-group-catalyst gate (for per-stock decision gating).
    failedCodes: [...failedCodes],
    fillRate: completeness.fillRate,
    mutations,
    catalystGroups,
  }
}
