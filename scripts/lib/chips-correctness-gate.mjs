// @ts-check

/**
 * Phase 2 — daily chips correctness gate. Two independent checks over the
 * `collect-chips` daily snapshots:
 *
 *   1. Cross-source reconciliation (TRUSTWORTHY signal): the cron's per-stock
 *      法人/融資 metrics come from TWSE official sources; re-derive the same
 *      metrics from FinMind and flag any stock where the two diverge beyond
 *      tolerance — that means one source (or our aggregation) is wrong. Mirrors
 *      `podcast-return-reconciliation.computeReturnRow`'s official-minus-finmind
 *      delta structure.
 *
 *   2. 2σ mutation gate (OBSERVATION, dryRun first): build a chips-local
 *      baseline over per-field absolute deltas (not pct-change) to flag a stock
 *      whose 法人/融資/大戶 change is a statistical outlier. This avoids pct-change
 *      blow-ups when the previous chip metric is near zero. Group-catalyst
 *      downgrade (族群輪動) is preserved locally.
 *
 * Both run in the cron AFTER the snapshot is written, reading recent snapshots
 * as the baseline. dryRun first (observe + report a week), then promote to a P1
 * alert once thresholds are tuned against real data.
 */

/**
 * Per-field 2σ specs for chips-local absolute deltas.
 *
 * - inst is already in lots, so delta is curr-prev 張.
 * - margin/big are percentages, so delta is curr-prev percentage points.
 * - big is TDCC weekly; evaluate it only when the record's `asOf.big` changes.
 *
 * `absFloor` gates out statistically large but operationally irrelevant moves,
 * `minStd` keeps low-variance baseline windows from over-tight z-scores, and
 * `maxStd` caps the pooled σ so a single block-trade outlier in the window can't
 * inflate the baseline and desensitize detection for every other stock (the same
 * ceiling the shared pct-change gate applied via `stdCapPct`; restored here for
 * absolute-delta units — Qwen 2σ-redesign review 2a). All three are initial,
 * VM-informed values to tune against real dryRun artifacts before promotion.
 */
/**
 * @typedef {{
 *   field: string,
 *   seriesKey: string,
 *   changeMode: string,
 *   absFloor: number,
 *   minStd?: number,
 *   maxStd?: number,
 *   asOfKey?: string,
 *   baselineFieldName?: string,
 * }} ChipsMutationFieldSpec
 *
 * @typedef {{
 *   code: string,
 *   series: Record<string, number[]>,
 *   sourceIndex: Record<string, number[]>,
 *   asOf: Record<string, (string|null)[]>,
 * }} ChipsSeriesSnapshot
 *
 * @typedef {{
 *   mean: number,
 *   std: number,
 *   count: number,
 *   rawStd: number,
 *   minStd: number,
 *   maxStd: number,
 *   absFloor: number,
 *   changeMode: string,
 * }} ChipsBaselineStat
 *
 * @typedef {{
 *   activeCodeCount: number,
 *   inactiveCodesExcluded: number,
 *   endpointPairsHeldOut: number,
 * }} ChipsBaselinePopulation
 *
 * @typedef {'absent_from_newest' | 'stale_latest' | 'cadence_unchanged' | 'invalid_cadence_key' | 'cross_gap_pair' | 'insufficient_history'} ChipsSuppressionReason
 *
 * @typedef {{ code: string, field: string|null, reason: ChipsSuppressionReason }} ChipsSuppression
 */

/**
 * Bumped whenever the mutation half changes what counts as a finding. Observation
 * days are only comparable within one version: a dryRun window collected under an
 * older detector cannot be used to argue the newer one is safe to promote. The
 * artifact carries this so that a future promotion check can count observation days
 * per version — that selector does not exist yet, and building it is a hard
 * precondition of promoting the mutation half out of dryRun.
 *
 * v2 (2026-07-28): baseline scoped to codes still tracked; today's delta must come
 * from today's snapshot; endpoint pair held out of its own baseline; daily pairs
 * must span exactly one day; cadence keys must be real dates that moved forward.
 */
export const MUTATION_SEMANTICS_VERSION = 'chips-mutation/v2'

export const CHIPS_MUTATION_FIELD_SPECS = Object.freeze([
  { field: 'inst', seriesKey: 'inst', changeMode: 'lotsDelta', absFloor: 500, minStd: 100, maxStd: 3000 },
  { field: 'margin', seriesKey: 'margin', changeMode: 'ppDelta', absFloor: 1.0, minStd: 0.5, maxStd: 5.0 },
  { field: 'big', seriesKey: 'big', changeMode: 'ppDelta', absFloor: 1.0, minStd: 0.5, maxStd: 5.0, asOfKey: 'big' },
])

/** Default cross-source tolerances. inst is 張 (relative), margin/big are pct-points (absolute). */
export const DEFAULT_RECONCILE_TOLERANCE = Object.freeze({
  instRelPct: 0.1, // 10% relative on 法人 張
  instAbs: 50, // ...or 50 張, whichever is larger (small-volume stock guard)
  marginAbsPct: 1.0, // 1 percentage-point on 融資 % change
})

/**
 * Turn an ordered list of daily snapshots (oldest→newest) into per-stock chip
 * series. `asOf[seriesKey]` is aligned with `series[seriesKey]` for cadence-
 * sensitive fields such as weekly TDCC `big`.
 * A stock missing from a day, or with a null metric, contributes a gap (the
 * series only collects finite values, so the delta pairing skips holes rather
 * than inventing zeros).
 *
 * `sourceIndex[seriesKey][n]` records WHICH snapshot the n-th collected value came
 * from. Without it a series is just a list of numbers with the holes closed up, so
 * two values that are days apart look adjacent and the newest one looks like today
 * — which is how a stock that left the roster keeps producing "today's" delta.
 * It is per FIELD, not per stock: each field skips its own nulls, so the three
 * series routinely have different lengths (see the margin-hole case below).
 *
 * @param {Array<{ holdings?: Record<string, any> }>} orderedSnapshots oldest→newest
 * @param {string[]} [codes] restrict to these codes (default: union of all)
 * @returns {Array<{ code: string, series: Record<string, number[]>, sourceIndex: Record<string, number[]>, asOf: Record<string, (string|null)[]> }>}
 */
export function buildChipsSeriesSnapshots(orderedSnapshots, codes) {
  const snaps = Array.isArray(orderedSnapshots) ? orderedSnapshots : []
  // An explicit `[]` is a scope of nothing, not "no scope given". Treating a
  // caller's empty list as absent quietly widens the run to the whole roster —
  // the opposite of what was asked for.
  const codeSet = new Set(
    Array.isArray(codes) ? codes : snaps.flatMap((s) => Object.keys(s?.holdings || {}))
  )
  /** @type {Array<{ code: string, series: Record<string, number[]>, sourceIndex: Record<string, number[]>, asOf: Record<string, (string|null)[]> }>} */
  const out = []
  for (const code of codeSet) {
    /** @type {Record<string, number[]>} */
    const series = { inst: [], margin: [], big: [] }
    /** @type {Record<string, number[]>} */
    const sourceIndex = { inst: [], margin: [], big: [] }
    /** @type {Record<string, (string|null)[]>} */
    const asOf = { big: [] }
    for (let snapIndex = 0; snapIndex < snaps.length; snapIndex += 1) {
      const rec = snaps[snapIndex]?.holdings?.[code]
      for (const spec of CHIPS_MUTATION_FIELD_SPECS) {
        const key = spec.seriesKey
        const v = rec?.[key]
        if (!Number.isFinite(v)) continue
        series[key].push(v)
        sourceIndex[key].push(snapIndex)
        if (spec.asOfKey) {
          const rawAsOf = rec?.asOf?.[spec.asOfKey]
          asOf[key] = asOf[key] || []
          asOf[key].push(typeof rawAsOf === 'string' && rawAsOf ? rawAsOf : null)
        }
      }
    }
    out.push({ code, series, sourceIndex, asOf })
  }
  return out
}

/** @param {ChipsMutationFieldSpec} spec */
function mutationFieldName(spec) {
  return spec.baselineFieldName || `delta_${spec.field}`
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * A cadence key is only usable when it is a date that actually exists. `2026-13-45`
 * has the right shape and would otherwise pass as a fresh weekly update, inventing
 * a 大戶 move out of two unrelated readings. Round-tripping through UTC rejects
 * overflowed months and days while still accepting real leap days.
 *
 * @param {unknown} value
 * @returns {number | null} epoch ms, or null when the string is not a real date
 */
function calendarDayMs(value) {
  if (typeof value !== 'string') return null
  const m = ISO_DATE.exec(value)
  if (!m) return null
  const [, year, month, day] = m
  const ms = Date.UTC(Number(year), Number(month) - 1, Number(day))
  if (!Number.isFinite(ms)) return null
  const roundTrip = new Date(ms).toISOString().slice(0, 10)
  return roundTrip === value ? ms : null
}

/**
 * Whether a cadence-gated field (TDCC `big`) may pair at `index`, and if not, why.
 *
 * "The asOf did not change" and "the asOf is missing or unreadable" look identical
 * from the outside — both just fail to produce a delta — but one is a weekly metric
 * on an ordinary day and the other is a data fault. Collapsing them lets a broken
 * feed be reported as normal cadence.
 *
 * @param {ChipsMutationFieldSpec} spec
 * @param {ChipsSeriesSnapshot} snap
 * @param {number} index
 * @returns {'evaluate' | 'not_cadence_gated' | 'cadence_unchanged' | 'invalid_cadence_key'}
 */
function cadencePairStatus(spec, snap, index) {
  if (!spec.asOfKey) return 'not_cadence_gated'
  const dates = snap.asOf?.[spec.seriesKey]
  const prevAsOf = Array.isArray(dates) ? dates[index - 1] : null
  const currAsOf = Array.isArray(dates) ? dates[index] : null
  const prevMs = calendarDayMs(prevAsOf)
  const currMs = calendarDayMs(currAsOf)
  if (prevMs == null || currMs == null) return 'invalid_cadence_key'
  if (currMs === prevMs) return 'cadence_unchanged'
  // A key that goes backwards is a broken feed, not a new week. Only a forward
  // step is a real cadence update.
  return currMs > prevMs ? 'evaluate' : 'invalid_cadence_key'
}

/**
 * @param {ChipsMutationFieldSpec} spec
 * @param {ChipsSeriesSnapshot} snap
 * @param {number} index
 */
function shouldEvaluatePair(spec, snap, index) {
  const status = cadencePairStatus(spec, snap, index)
  return status === 'evaluate' || status === 'not_cadence_gated'
}

/**
 * Whether a DAILY field's pair really spans one trading day.
 *
 * Two things close up holes here. The series drops null metrics, so a stock that
 * missed a reading leaves values that are days apart sitting next to each other;
 * and the snapshot reader skips days it has no file for, so even neighbouring
 * array entries can be a trading day apart. Either way, subtracting the pair gives
 * an accumulation and labels it day-over-day — which reads as an outlier precisely
 * because it covers more ground than one day should.
 *
 * Continuity is therefore decided on the snapshot DATES, through the project's
 * trading-day calendar, not on positions in a compacted array. Dates that cannot be
 * placed on that calendar make the pair unusable rather than assumed-good: not
 * being able to tell is a different answer from having checked.
 *
 * Cadence-gated fields (weekly TDCC `big`) are exempt — spanning days is their
 * normal behaviour, and their pairing is governed by the asOf transition. Requiring
 * adjacency there would drop the recovery pair after a missed update day.
 *
 * @param {ChipsMutationFieldSpec} spec
 * @param {ChipsSeriesSnapshot} snap
 * @param {number} index
 * @param {(string|null)[]} snapshotDates date of each snapshot, by index
 * @param {(a: string|null, b: string|null) => number|null} tradingDaysBetween
 */
function isAdjacentPair(spec, snap, index, snapshotDates, tradingDaysBetween) {
  if (spec.asOfKey) return true
  const sourceIndex = snap.sourceIndex?.[spec.seriesKey]
  if (!Array.isArray(sourceIndex)) return false
  const prevDate = snapshotDates?.[sourceIndex[index - 1]]
  const currDate = snapshotDates?.[sourceIndex[index]]
  return tradingDaysBetween(prevDate, currDate) === 1
}

/**
 * @param {ChipsMutationFieldSpec} spec
 * @param {ChipsSeriesSnapshot} snap
 * @param {number} index
 * @param {(string|null)[]} snapshotDates
 * @param {(a: string|null, b: string|null) => number|null} tradingDaysBetween
 * @returns {number | null}
 */
function deriveDeltaAt(spec, snap, index, snapshotDates, tradingDaysBetween) {
  const series = snap.series?.[spec.seriesKey]
  if (!Array.isArray(series) || index <= 0 || index >= series.length) return null
  if (!shouldEvaluatePair(spec, snap, index)) return null
  if (!isAdjacentPair(spec, snap, index, snapshotDates, tradingDaysBetween)) return null
  const prev = series[index - 1]
  const curr = series[index]
  if (!Number.isFinite(prev) || !Number.isFinite(curr)) return null
  const delta = curr - prev
  return Number.isFinite(delta) ? delta : null
}

/**
 * Today's delta for one field — and ONLY today's.
 *
 * The last collected value must come from the newest snapshot. A stock that left
 * the roster, or one whose today value is null, still has a series whose tail is
 * two older days; pairing those and calling the result "today" is the ghost
 * mutation this guard exists to stop. `endpointIndex` is the newest snapshot's
 * index, so the check is a fact about provenance, not about how long the series is.
 *
 * @param {ChipsMutationFieldSpec} spec
 * @param {ChipsSeriesSnapshot} snap
 * @param {number} endpointIndex
 * @param {(string|null)[]} snapshotDates
 * @param {(a: string|null, b: string|null) => number|null} tradingDaysBetween
 * @returns {{ delta: number } | { suppressed: 'stale_latest' | 'cadence_unchanged' | 'invalid_cadence_key' | 'cross_gap_pair' | 'insufficient_history' | 'no_data' }}
 */
function deriveLatestDelta(spec, snap, endpointIndex, snapshotDates, tradingDaysBetween) {
  const series = snap.series?.[spec.seriesKey]
  // One observation means the stock joined mid-window and has nothing to compare
  // against yet — worth naming. No observations at all means this field simply is
  // not carried for this stock, which the gap accounting already covers; saying it
  // once per stock per day would bury the reasons that do need attention.
  if (!Array.isArray(series) || series.length === 0) return { suppressed: 'no_data' }
  if (series.length < 2) return { suppressed: 'insufficient_history' }
  const lastIndex = series.length - 1
  const sourceIndex = snap.sourceIndex?.[spec.seriesKey]
  const latestFrom = Array.isArray(sourceIndex) ? sourceIndex[lastIndex] : undefined
  if (latestFrom !== endpointIndex) return { suppressed: 'stale_latest' }
  // `big` only pairs across an asOf transition. A non-update day is an honest skip;
  // a missing or unreadable asOf is a fault, and the two must not share a name.
  const cadence = cadencePairStatus(spec, snap, lastIndex)
  if (cadence === 'cadence_unchanged' || cadence === 'invalid_cadence_key') {
    return { suppressed: cadence }
  }
  // A daily field's pair must span exactly one day; otherwise the difference is an
  // accumulation over the gap, not today's move.
  if (!isAdjacentPair(spec, snap, lastIndex, snapshotDates, tradingDaysBetween)) return { suppressed: 'cross_gap_pair' }
  const delta = deriveDeltaAt(spec, snap, lastIndex, snapshotDates, tradingDaysBetween)
  if (delta == null) return { suppressed: 'insufficient_history' }
  return { delta }
}

/**
 * Compute chips-local absolute-delta baseline.
 *
 * `activeCodes` scopes the pool to the stocks that are still tracked. A stock that
 * left the roster keeps its history here otherwise, and one block trade in that
 * history moves the pooled MEAN — which `maxStd` cannot undo, since it only bounds
 * σ. The stocks still being watched then need a far larger move before anything is
 * reported, for a window measured in weeks after the departure.
 *
 * `activeCodes` and `endpointIndex` are REQUIRED — the function throws without
 * them. They are not optional with a fallback because their absence is exactly
 * what produced the wrong output this scoping was added to remove, and a default
 * would let that behaviour return silently on the next call site.
 *
 * @param {ChipsSeriesSnapshot[]} snapshots
 * @param {ReadonlyArray<ChipsMutationFieldSpec>} fieldSpecs
 * @param {{ minValidPoints?: number, defaultMinStd?: number, activeCodes: Set<string>, endpointIndex: number, snapshotDates: (string|null)[], tradingDaysBetween: (a: string|null, b: string|null) => number|null }} opts
 * @returns {{ stats: Record<string, ChipsBaselineStat>, population: ChipsBaselinePopulation }}
 */
export function computeChipsDeltaMutationBaseline(snapshots, fieldSpecs = CHIPS_MUTATION_FIELD_SPECS, opts) {
  // Required, not defaulted, and checked before anything else is read — the guard
  // has to be what a caller hits, not a TypeError from the first property access.
  // Both rules exist because their absence produced real wrong output: a departed
  // stock setting the bar for everyone else, and a move scored against a
  // distribution it had just widened. A default would let that return silently.
  if (!opts || !(opts.activeCodes instanceof Set)) {
    throw new Error('[chips-correctness-gate] computeChipsDeltaMutationBaseline requires opts.activeCodes (Set of codes present in the newest snapshot)')
  }
  if (!Number.isInteger(opts.endpointIndex)) {
    throw new Error('[chips-correctness-gate] computeChipsDeltaMutationBaseline requires opts.endpointIndex (index of the newest snapshot)')
  }
  const minValidPoints = opts.minValidPoints ?? 8
  const defaultMinStd = opts.defaultMinStd ?? 0
  const activeCodes = opts.activeCodes
  const scoped = (snapshots || []).filter((snap) => activeCodes.has(snap.code))
  // The endpoint pair is the one that gets z-scored as "today". Leaving it in the
  // pool lets a move widen the distribution it is then judged against, so a day
  // where much of the roster moves together reads as ordinary. A pair counts as
  // the endpoint when its current value came from the newest snapshot.
  const endpointIndex = opts.endpointIndex
  let endpointPairsHeldOut = 0
  /** @type {Record<string, ChipsBaselineStat>} */
  const stats = {}

  for (const spec of fieldSpecs) {
    /** @type {number[]} */
    const pooled = []
    for (const snap of scoped) {
      const series = snap.series?.[spec.seriesKey]
      if (!Array.isArray(series) || series.length < 2) continue
      const sourceIndex = snap.sourceIndex?.[spec.seriesKey]
      for (let i = 1; i < series.length; i += 1) {
        const delta = deriveDeltaAt(spec, snap, i, opts.snapshotDates, opts.tradingDaysBetween)
        if (delta == null) continue
        if (Array.isArray(sourceIndex) && sourceIndex[i] === endpointIndex) {
          endpointPairsHeldOut += 1
          continue
        }
        pooled.push(delta)
      }
    }
    if (pooled.length < minValidPoints) continue

    const mean = pooled.reduce((acc, v) => acc + v, 0) / pooled.length
    const sumSq = pooled.reduce((acc, v) => acc + (v - mean) * (v - mean), 0)
    const rawStd = pooled.length > 1 ? Math.sqrt(sumSq / (pooled.length - 1)) : 0
    const minStd = spec.minStd ?? defaultMinStd
    const maxStd = spec.maxStd ?? Infinity
    // Clamp into [minStd, maxStd]: floor stops a near-constant window from
    // over-tight z-scores; ceiling stops one block-trade outlier from inflating
    // σ and desensitizing every other stock (Qwen review 2a — restores the
    // shared gate's stdCapPct behavior for absolute-delta units).
    const std = Math.min(Math.max(rawStd, minStd), maxStd)
    if (!Number.isFinite(std) || std === 0) continue
    stats[mutationFieldName(spec)] = {
      mean,
      std,
      count: pooled.length,
      rawStd,
      minStd,
      maxStd,
      absFloor: spec.absFloor ?? 0,
      changeMode: spec.changeMode,
    }
  }

  return {
    stats,
    population: {
      activeCodeCount: scoped.length,
      inactiveCodesExcluded: (snapshots || []).length - scoped.length,
      endpointPairsHeldOut,
    },
  }
}

/**
 * @param {ChipsSeriesSnapshot[]} seriesSnapshots
 * @param {number} endpointIndex index of the newest snapshot
 * @param {Set<string>} activeCodes codes present in the newest snapshot
 * @param {(string|null)[]} snapshotDates date of each snapshot, by index
 * @param {(a: string|null, b: string|null) => number|null} tradingDaysBetween
 * @param {ReadonlyArray<ChipsMutationFieldSpec>} [fieldSpecs]
 * @returns {{ todaySnapshots: Array<{ code: string, fields: Record<string, number> }>, suppressions: ChipsSuppression[], evaluatedFieldCount: number }}
 */
function buildTodayDeltaSnapshots(
  seriesSnapshots,
  endpointIndex,
  activeCodes,
  snapshotDates,
  tradingDaysBetween,
  fieldSpecs = CHIPS_MUTATION_FIELD_SPECS
) {
  /** @type {ChipsSuppression[]} */
  const suppressions = []
  let evaluatedFieldCount = 0
  /** @type {Array<{ code: string, fields: Record<string, number> }>} */
  const out = []
  for (const s of seriesSnapshots) {
    // A code the newest snapshot does not carry at all is reported once, rather
    // than once per field, so the artifact reads as "this stock is gone" instead
    // of three separate field problems.
    if (!activeCodes.has(s.code)) {
      suppressions.push({ code: s.code, field: null, reason: 'absent_from_newest' })
      continue
    }
    /** @type {Record<string, number>} */
    const fields = {}
    for (const spec of fieldSpecs) {
      const result = deriveLatestDelta(spec, s, endpointIndex, snapshotDates, tradingDaysBetween)
      if ('delta' in result) {
        fields[mutationFieldName(spec)] = result.delta
        evaluatedFieldCount += 1
      } else if (result.suppressed !== 'no_data') {
        // `insufficient_history` is kept: a stock that only joined the roster has
        // nothing to compare against yet, and saying so is the difference between
        // "we looked and it was fine" and "we never looked".
        suppressions.push({ code: s.code, field: spec.field, reason: result.suppressed })
      }
    }
    out.push({ code: s.code, fields })
  }
  return { todaySnapshots: out, suppressions, evaluatedFieldCount }
}

/**
 * Day-over-day absolute-delta mutation check with group-catalyst downgrade.
 *
 * @param {Array<{code:string, fields: Record<string, number>}>} snapshots
 * @param {{ stats?: Record<string, { mean:number, std:number }> }} baseline
 * @param {ReadonlyArray<ChipsMutationFieldSpec>} fieldSpecs
 * @param {ReadonlyArray<{ groupCodes: ReadonlyArray<string>, catalystSigma: number, minSyncedRatio: number }>} groupPolicies
 * @returns {{
 *   passed: boolean,
 *   mutations: Array<{code:string,field:string,sourceField:string,changeMode:string,delta:number,absFloor:number,zscore:number,isGroupCatalyst:boolean}>,
 *   catalystGroups: string[][]
 * }}
 */
export function checkChipsDeltaMutations(snapshots, baseline, fieldSpecs = CHIPS_MUTATION_FIELD_SPECS, groupPolicies = []) {
  const mutations = []
  const specByField = new Map(fieldSpecs.map((spec) => [mutationFieldName(spec), spec]))

  for (const snap of snapshots || []) {
    for (const [field, delta] of Object.entries(snap.fields || {})) {
      if (!Number.isFinite(delta)) continue
      const spec = specByField.get(field)
      const stat = baseline.stats?.[field]
      if (!spec || !stat || !Number.isFinite(stat.mean) || !Number.isFinite(stat.std) || stat.std === 0) {
        continue
      }
      const absFloor = spec.absFloor ?? 0
      if (Math.abs(delta) < absFloor) continue
      const z = (delta - stat.mean) / stat.std
      if (Math.abs(z) > 2) {
        mutations.push({
          code: snap.code,
          field,
          sourceField: spec.field,
          changeMode: spec.changeMode,
          delta,
          absFloor,
          zscore: z,
          isGroupCatalyst: false,
        })
      }
    }
  }

  const catalystGroups = []
  for (const policy of groupPolicies || []) {
    // A group needs at least two members before "they moved together" means
    // anything. With one member the ratio is always 1, so the stock's own anomaly
    // downgrades itself — the finding disappears exactly when there is nobody left
    // to corroborate it.
    if (!Array.isArray(policy.groupCodes) || policy.groupCodes.length < 2) continue
    const groupMutations = mutations.filter(
      (m) => policy.groupCodes.includes(m.code) && Math.abs(m.zscore) > policy.catalystSigma
    )
    if (groupMutations.length === 0) continue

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
        for (const m of mutations) {
          if (bucket.codes.has(m.code) && m.field === field) m.isGroupCatalyst = true
        }
        catalystGroups.push([...bucket.codes])
      }
    }
  }

  const realMutations = mutations.filter((m) => !m.isGroupCatalyst)
  return {
    passed: realMutations.length === 0,
    mutations,
    catalystGroups,
  }
}

/**
 * Run the 2σ mutation gate over trailing snapshots. The newest snapshot's
 * day-over-day change is z-scored against the pooled baseline. Returns the
 * chips-local mutation list + pass flag; the caller decides dryRun vs alert.
 *
 * @param {{
 *   orderedSnapshots: Array<{ date?: string, holdings?: Record<string, any> }>,
 *   codes?: string[],
 *   groupPolicies?: ReadonlyArray<{ groupCodes: ReadonlyArray<string>, catalystSigma: number, minSyncedRatio: number }>,
 *   baselineOpts?: { minValidPoints?: number },
 *   tradingDaysBetween: (a: string|null, b: string|null) => number|null,
 * }} input
 */
export function runChipsMutationGate(input) {
  const ordered = Array.isArray(input.orderedSnapshots) ? input.orderedSnapshots : []
  // Need at least 2 days to have any day-over-day change.
  if (ordered.length < 2) {
    return { ran: false, reason: 'insufficient_history', passed: true, mutations: [], catalystGroups: [] }
  }
  const seriesSnapshots = buildChipsSeriesSnapshots(ordered, input.codes)
  // Continuity is judged on dates, so the calendar the rest of the project uses is
  // the one that decides what "yesterday" means here too.
  const snapshotDates = ordered.map((s) => (typeof s?.date === 'string' ? s.date : null))
  // Injected rather than imported: this module stays pure (and unit-testable
  // without the app's date graph), while the calendar itself stays the single one
  // the rest of the project uses. Required, because guessing what "yesterday" means
  // is how a two-day accumulation got reported as today's move.
  const tradingDaysBetween = input.tradingDaysBetween
  if (typeof tradingDaysBetween !== 'function') {
    throw new Error('[chips-correctness-gate] runChipsMutationGate requires input.tradingDaysBetween (the project trading-day calendar)')
  }
  // The roster as of TODAY. Historical series stay in `seriesSnapshots` for the
  // baseline and for diagnostics, but only these codes can produce a today delta.
  const newestHoldings = Object.keys(ordered[ordered.length - 1]?.holdings || {})
  const callerCodes = input.codes
  const activeCodes = new Set(
    Array.isArray(callerCodes)
      ? newestHoldings.filter((c) => callerCodes.includes(c))
      : newestHoldings
  )
  // Three ways for today's snapshot to leave nothing to judge. They share a shape —
  // no findings, no baseline — but they point at different places, so they carry
  // different names rather than all surfacing as cold_start (which would point at a
  // short history instead).
  const newestRecords = ordered[ordered.length - 1]?.holdings || {}
  const usableCodes = Object.keys(newestRecords).filter((code) =>
    CHIPS_MUTATION_FIELD_SPECS.some((spec) => Number.isFinite(newestRecords[code]?.[spec.seriesKey]))
  )
  /** @type {'empty_newest_snapshot' | 'no_tracked_codes_in_newest' | 'no_usable_newest_metrics' | null} */
  let emptyReason = null
  if (newestHoldings.length === 0) emptyReason = 'empty_newest_snapshot'
  else if (activeCodes.size === 0) emptyReason = 'no_tracked_codes_in_newest'
  else if (usableCodes.filter((code) => activeCodes.has(code)).length === 0) {
    emptyReason = 'no_usable_newest_metrics'
  }
  if (emptyReason) {
    return {
      ran: false,
      reason: emptyReason,
      passed: true,
      mutations: [],
      catalystGroups: [],
      gaps: { byField: { inst: 0, margin: 0, big: 0 }, total: 0 },
      baselineStats: {},
      semanticsVersion: MUTATION_SEMANTICS_VERSION,
      population: {
        activeCodeCount: activeCodes.size,
        inactiveCodesExcluded: seriesSnapshots.length - activeCodes.size,
        endpointPairsHeldOut: 0,
      },
      suppressions: [],
    }
  }
  // Gap accounting: a series shorter than the snapshot-day count had ≥1 missing
  // day, so its consecutive values may span a multi-day gap (the baseline delta
  // then mixes >1 trading day). The report surfaces this so a reviewer
  // can discount a noisy week-1 baseline rather than trust it blindly.
  /** @type {{ byField: Record<string, number>, total: number, missingSnapshotDays: number|null }} */
  const gaps = { byField: { inst: 0, margin: 0, big: 0 }, total: 0, missingSnapshotDays: null }
  // `byField` counts stocks whose series is shorter than the snapshots we READ. A
  // trading day with no snapshot at all never enters that count — the window itself
  // is shorter — so the report would show no gaps while a whole day is missing.
  // Correctness is already handled by the adjacency rule; this is so the artifact
  // says out loud that the window has a hole in it.
  const firstDate = snapshotDates[0]
  const lastDate = snapshotDates[snapshotDates.length - 1]
  const span = tradingDaysBetween(firstDate, lastDate)
  gaps.missingSnapshotDays = span == null ? null : Math.max(0, span + 1 - ordered.length)
  for (const s of seriesSnapshots) {
    for (const field of ['inst', 'margin', 'big']) {
      if ((s.series[field]?.length ?? 0) < ordered.length) {
        gaps.byField[field] += 1
        gaps.total += 1
      }
    }
  }
  const baseline = computeChipsDeltaMutationBaseline(seriesSnapshots, CHIPS_MUTATION_FIELD_SPECS, {
    // Chip series are short (≤ retainDays), so don't demand 15 pooled points —
    // pooling is across all stocks so even ~10 trading days × N stocks is plenty,
    // but allow a lower floor so the gate can start observing within the week.
    minValidPoints: input.baselineOpts?.minValidPoints ?? 8,
    activeCodes,
    endpointIndex: ordered.length - 1,
    snapshotDates,
    tradingDaysBetween,
  })
  if (!baseline.stats || Object.keys(baseline.stats).length === 0) {
    return {
      ran: false,
      reason: 'cold_start',
      passed: true,
      mutations: [],
      catalystGroups: [],
      gaps,
      baselineStats: {},
      semanticsVersion: MUTATION_SEMANTICS_VERSION,
      population: baseline.population,
      suppressions: [],
    }
  }

  // Today's mutation snapshot: absolute delta of the newest finite value vs the
  // previous finite value — and only when that newest value really came from
  // today's snapshot. TDCC `big` additionally requires an `asOf.big` transition.
  const { todaySnapshots, suppressions, evaluatedFieldCount } = buildTodayDeltaSnapshots(
    seriesSnapshots,
    ordered.length - 1,
    activeCodes,
    snapshotDates,
    tradingDaysBetween,
    CHIPS_MUTATION_FIELD_SPECS
  )
  // Nothing was actually compared today. The snapshot exists and carries stocks and
  // numbers, but every pair was refused — a missing trading day right before today
  // does this to the whole roster at once. Reporting a clean run here says the chips
  // signal was checked when it was not.
  if (evaluatedFieldCount === 0) {
    return {
      ran: false,
      reason: 'no_evaluated_deltas',
      passed: true,
      mutations: [],
      catalystGroups: [],
      gaps,
      baselineStats: baseline.stats,
      semanticsVersion: MUTATION_SEMANTICS_VERSION,
      population: baseline.population,
      suppressions,
    }
  }

  const result = checkChipsDeltaMutations(todaySnapshots, baseline, CHIPS_MUTATION_FIELD_SPECS, input.groupPolicies || [])
  return {
    ran: true,
    passed: result.passed,
    mutations: result.mutations,
    catalystGroups: result.catalystGroups,
    gaps,
    suppressions,
    semanticsVersion: MUTATION_SEMANTICS_VERSION,
    // Who the baseline was built from, and what today's pass declined to judge.
    // Without these the two membership rules above are a black box: an artifact
    // showing zero findings reads the same whether nothing moved or everything
    // was quietly skipped.
    population: baseline.population,
    // Surface the pooled baseline (mean/std per field) so the dryRun report can
    // show whether std is suspiciously low (a week-1 over-tight baseline → false
    // positives) before promoting out of dryRun.
    baselineStats: baseline.stats,
  }
}

/**
 * Reconcile one stock's cron (TWSE) metrics against the FinMind-derived ones.
 * Mirrors `computeReturnRow`: report the signed delta + a mismatch flag when it
 * exceeds tolerance. Only compares when BOTH sides have a finite value (a
 * missing FinMind value is "no cross-check available", not a mismatch).
 *
 * @param {{ code: string, inst?: number|null, margin?: number|null }} record cron/TWSE
 * @param {{ inst?: number|null, margin?: number|null } | null} finmind FinMind-derived
 * @param {{ instRelPct?: number, instAbs?: number, marginAbsPct?: number }} [tolerance]
 */
export function reconcileChipRow(record, finmind, tolerance = DEFAULT_RECONCILE_TOLERANCE) {
  const tol = { ...DEFAULT_RECONCILE_TOLERANCE, ...tolerance }
  /** @param {unknown} a @param {unknown} b @returns {number|null} */
  const pair = (a, b) => (typeof a === 'number' && typeof b === 'number' && Number.isFinite(a) && Number.isFinite(b) ? a - b : null)
  const instDelta = pair(record?.inst, finmind?.inst)
  const marginDelta = pair(record?.margin, finmind?.margin)
  const instMismatch =
    instDelta != null &&
    Math.abs(instDelta) > Math.max(tol.instAbs, Math.abs(finmind?.inst ?? 0) * tol.instRelPct)
  const marginMismatch = marginDelta != null && Math.abs(marginDelta) > tol.marginAbsPct
  return {
    code: record?.code,
    instCron: record?.inst ?? null,
    instFinmind: finmind?.inst ?? null,
    instDelta,
    instMismatch,
    marginCron: record?.margin ?? null,
    marginFinmind: finmind?.margin ?? null,
    marginDelta,
    marginMismatch,
    mismatch: Boolean(instMismatch || marginMismatch),
    // No cross-check possible (FinMind absent / both null) — not a mismatch.
    checked: instDelta != null || marginDelta != null,
  }
}

/**
 * Reconcile a whole snapshot against FinMind. `finmindByCode` is a map the cron
 * pre-fetches (FinMind day-cache + quota governor live in the cron, NOT here —
 * this module is pure so it stays unit-testable).
 *
 * @param {{ holdings?: Record<string, any> }} snapshot
 * @param {Map<string, { inst?: number|null, margin?: number|null }> | Record<string, any>} finmindByCode
 * @param {{ instRelPct?: number, instAbs?: number, marginAbsPct?: number }} [tolerance]
 */
export function reconcileSnapshotCrossSource(snapshot, finmindByCode, tolerance) {
  /** @param {string} code */
  const get = (code) =>
    finmindByCode instanceof Map ? finmindByCode.get(code) : finmindByCode?.[code]
  const rows = []
  for (const [code, rec] of Object.entries(snapshot?.holdings || {})) {
    rows.push(reconcileChipRow({ code, ...rec }, get(code) || null, tolerance))
  }
  const checked = rows.filter((r) => r.checked)
  const mismatches = checked.filter((r) => r.mismatch)
  return { rows, checkedCount: checked.length, mismatchCount: mismatches.length, mismatches }
}

/**
 * Compose the full correctness gate. dryRun => never returns alert booleans;
 * it only reports. Split alert decisions so cross-source reconciliation and 2σ
 * mutations can be promoted independently later. `shouldAlert` remains the
 * backwards-compatible OR of the two explicit booleans.
 *
 * @param {{
 *   orderedSnapshots: Array<{ date?: string, holdings?: Record<string, any> }>,
 *   finmindByCode?: Map<string, any> | Record<string, any>,
 *   codes?: string[],
 *   groupPolicies?: any[],
 *   tolerance?: any,
 *   baselineOpts?: { minValidPoints?: number },
 *   dryRun?: boolean,
 *   reconcileDryRun?: boolean,
 *   mutationDryRun?: boolean,
 *   tradingDaysBetween: (a: string|null, b: string|null) => number|null,
 * }} input
 */
export function runChipsCorrectnessGate(input) {
  const ordered = Array.isArray(input.orderedSnapshots) ? input.orderedSnapshots : []
  const today = ordered[ordered.length - 1] || { holdings: {} }
  const dryRun = input.dryRun !== false // overall default dryRun:true (Phase 2 observe mode)
  // Per-half promotion: the cross-source reconcile half was VM-verified clean (0 mismatch
  // over 404 checks) and can go live independently, while the 2σ mutation half keeps
  // observing after its delta-metric redesign. Each falls back to the overall dryRun.
  const reconcileDryRun = input.reconcileDryRun ?? dryRun
  const mutationDryRun = input.mutationDryRun ?? dryRun

  const reconcile = input.finmindByCode
    ? reconcileSnapshotCrossSource(today, input.finmindByCode, input.tolerance)
    : { rows: [], checkedCount: 0, mismatchCount: 0, mismatches: [] }

  const mutation = runChipsMutationGate({
    orderedSnapshots: ordered,
    codes: input.codes,
    groupPolicies: input.groupPolicies,
    baselineOpts: input.baselineOpts,
    tradingDaysBetween: input.tradingDaysBetween,
  })
  const realMutations = mutation.mutations.filter((m) => !m.isGroupCatalyst)

  const realMutationCount = realMutations.length
  const reconcileShouldAlert = reconcile.mismatchCount > 0 && !reconcileDryRun
  const mutationShouldAlert = realMutationCount > 0 && !mutationDryRun
  const hasFinding = reconcile.mismatchCount > 0 || realMutationCount > 0
  return {
    date: today.date ?? null,
    dryRun,
    reconcileDryRun,
    mutationDryRun,
    reconcile,
    mutation,
    realMutationCount,
    hasFinding,
    // A half alerts only once its own dryRun is turned off.
    reconcileShouldAlert,
    mutationShouldAlert,
    shouldAlert: reconcileShouldAlert || mutationShouldAlert,
  }
}
