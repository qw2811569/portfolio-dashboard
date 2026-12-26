// @ts-check
// Phase 6.4 R12 (Codex R11 P2): use the canonical hardened scalar parser.
// Pre-R12 the local helper delegated to `Number()`
// which minted `true → 1`, `[1200] → 1200`, etc. on broker target ingestion
// paths. Codex empirical probes showed `targets[{target: true}] → consensus
// avgTarget = 1`. The hardened import rejects Symbol/Array/Object/Date/boolean.
import { toNullableNumber } from './numericUtils.js'
import { calendarDaysBetween } from './datetime.js'
import {
  TARGET_PRICE_STALE_DAYS,
  readTargetEligibility,
  resolveTargetPriceAsOf,
  summarizeTargetReadForPrompt as summarizeReferences,
} from './targetEligibility.js'

export { TARGET_PRICE_STALE_DAYS }
import { resolvePersonalTarget } from './targetProvenance.js'

/** @param {unknown} value */
function toPositiveNumber(value) {
  const number = toNullableNumber(value)
  return number != null && number > 0 ? number : null
}

/** @param {number[]} values */
function average(values) {
  const rows = values.filter((value) => Number.isFinite(value))
  if (rows.length === 0) return null
  return rows.reduce((sum, value) => sum + value, 0) / rows.length
}

/** Linear-interpolated quantile of an ascending-sorted numeric array. */
/** @param {number[]} sortedAsc @param {number} q */
function quantile(sortedAsc, q) {
  const n = sortedAsc.length
  if (n === 0) return null
  if (n === 1) return sortedAsc[0]
  const pos = (n - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  if (lo === hi) return sortedAsc[lo]
  return sortedAsc[lo] * (hi - pos) + sortedAsc[hi] * (pos - lo)
}

/**
 * Tukey IQR outlier trim over target ROWS (each `{ value, date, ... }`). Returns the rows whose
 * value is inside [Q1 − 1.5·IQR, Q3 + 1.5·IQR]. Trimming ROWS (not bare values) keeps the surviving
 * rows' dates, so freshness is computed from a KEPT target, never the excluded outlier's date (B2).
 * Caller gates on sample size — with < 4 points IQR degenerates (Q1≈Q3, IQR≈0) and would flag every
 * non-modal value as an outlier, so a lone analyst target could get dropped. The `kept.length ? …`
 * guard only covers the degenerate all-outside case (unreachable for N≥4 since Q1/Q3 lie within
 * the data, kept as a cheap never-null-the-consensus safety).
 */
/** @param {any[]} rows */
function trimOutlierRows(rows) {
  const sorted = rows.map((row) => row.value).sort((left, right) => left - right)
  const q1 = quantile(sorted, 0.25)
  const q3 = quantile(sorted, 0.75)
  if (q1 == null || q3 == null) return rows
  const iqr = q3 - q1
  const lo = q1 - 1.5 * iqr
  const hi = q3 + 1.5 * iqr
  const kept = rows.filter((row) => row.value >= lo && row.value <= hi)
  return kept.length ? kept : rows
}

/** @param {string | Date | null} today @param {string | null} latestTargetDate */
function computeFreshnessDays(today, latestTargetDate) {
  // calendarDaysBetween(target, today) = today − target in Taipei calendar days, DST-immune and
  // viewer-independent — keeps THIS freshness in lock-step with dailyAnalysisRuntime's
  // signal.targetFreshnessDays (both go through the same canonical helper). The prior raw-ms
  // Date.parse floor drifted a day vs that value east of Taipei (Asia/Tokyo: 90 vs 91 — Codex R2).
  return calendarDaysBetween(latestTargetDate, today ?? new Date())
}

/** @param {{targets?: any[], targetAggregate?: any, currentPrice?: any, today?: string | Date | null, freshnessDaysThreshold?: number, code?: string, currentPriceAsOf?: string | null, targetConflicts?: any[]}} [options] */
export function computeTargetConsensus({
  targets = [],
  targetAggregate = null,
  currentPrice = null,
  today = null,
  freshnessDaysThreshold = TARGET_PRICE_STALE_DAYS,
  code = '',
  currentPriceAsOf = null,
  targetConflicts = [],
} = {}) {
  const eligibility = readTargetEligibility(
    { code, targets, targetAggregate, targetConflicts },
    { today }
  )
  const reportRows = eligibility.contributions.filter(
    (row) => row.ageDays != null && row.ageDays <= freshnessDaysThreshold
  )
  const aggregate =
    eligibility.aggregate && eligibility.aggregate.ageDays <= freshnessDaysThreshold
      ? eligibility.aggregate
      : null
  const aggregateTarget = aggregate?.value ?? null
  const aggregateCoverage = aggregate?.count ?? 0
  const aggregateDate = aggregate?.date ?? null
  let contributedRows = []
  let avgTarget = null
  let coverageCount = 0
  let source = ''
  let latestTargetDate = null
  let rawCount = 0
  let keptCount = 0
  let excludedOutliers = 0
  let keptValues = []

  if (reportRows.length > 0) {
    rawCount = reportRows.length
    // IQR trim ONLY with a big-enough sample (N ≥ 4). A single wild analyst target (e.g. the live
    // 力積電 1150 vs consensus 86) then no longer inflates 均目標/upside; small samples pass through
    // untrimmed by design (G5). Trim on ROWS so freshness reads a kept target's date, not the
    // excluded outlier's (B2).
    const keptRows = rawCount >= 4 ? trimOutlierRows(reportRows) : reportRows
    contributedRows = keptRows
    keptValues = keptRows.map((row) => row.value)
    keptCount = keptRows.length
    excludedOutliers = rawCount - keptCount
    avgTarget = average(keptValues)
    coverageCount = keptRows.length
    source = 'reports'
    latestTargetDate =
      keptRows
        .map((row) => row.date)
        .sort()
        .slice(-1)[0] || null
  } else if (aggregateTarget != null) {
    avgTarget = aggregateTarget
    coverageCount = aggregateCoverage
    rawCount = aggregateCoverage || 1
    keptCount = rawCount
    keptValues = [aggregateTarget]
    source = 'aggregate'
    latestTargetDate = aggregateDate
  }

  if (avgTarget == null) return null

  // How much "均目標" can be trusted as a real consensus. A single source or a bare aggregate
  // high-target must NOT be presented as a broker consensus (G5).
  let consensusQuality
  if (source === 'aggregate') {
    consensusQuality = coverageCount >= 4 ? 'aggregate' : 'aggregate-thin'
  } else if (keptCount <= 1) {
    consensusQuality = 'single'
  } else if (keptCount < 4) {
    consensusQuality = 'sparse'
  } else {
    consensusQuality = excludedOutliers > 0 ? 'trimmed' : 'full'
  }

  // Dispersion of the surviving targets. A sparse sample (N<4) can't be IQR-trimmed, so a wildly
  // split pair like 86 & 1150 still produces a meaningless mean (618). We must NOT feed that mean's
  // +618% "upside" into the AI prompt (Codex G5 blocker). Flag it and suppress the upside.
  const keptMin = keptValues.length ? Math.min(...keptValues) : null
  const keptMax = keptValues.length ? Math.max(...keptValues) : null
  const dispersionRatio =
    keptMin != null && keptMin > 0 && keptMax != null ? keptMax / keptMin : null
  const highDispersion =
    consensusQuality === 'sparse' && dispersionRatio != null && dispersionRatio >= 3

  const freshnessDays = computeFreshnessDays(today, latestTargetDate)
  const isStale =
    freshnessDays != null &&
    toNullableNumber(freshnessDaysThreshold) != null &&
    freshnessDays > Number(freshnessDaysThreshold)
  const price = toPositiveNumber(currentPrice)
  const rawUpside = price != null ? ((avgTarget - price) / price) * 100 : null
  // Suppress upside for stale data OR a high-dispersion sparse average (the mean is not meaningful).
  const upside =
    isStale || highDispersion || !resolveTargetPriceAsOf({ asOf: currentPriceAsOf }, {}, today)
      ? null
      : rawUpside

  return {
    avgTarget,
    upside,
    code,
    currentPriceAsOf,
    currentPrice: price,
    contributions: contributedRows.map((row) => ({ ...row.row, evidenceKind: row.evidenceKind })),
    statistic: aggregate,
    evidenceKind: source === 'aggregate' ? 'verified-statistic' : 'owner-attested',
    ownerAttestedFirmCount: contributedRows.filter((row) => row.evidenceKind === 'owner-attested')
      .length,
    coverageCount,
    source,
    latestTargetDate,
    freshnessDays,
    isStale,
    rawCount,
    keptCount,
    excludedOutliers,
    outlierRemoved: excludedOutliers > 0,
    consensusQuality,
    // A single source / thin aggregate is not a real "共識" — consumers should say 單一來源, not 均目標.
    isSingleSource: consensusQuality === 'single' || consensusQuality === 'aggregate-thin',
    highDispersion,
    dispersionRatio,
  }
}

export const buildTargetConsensus = computeTargetConsensus

export default computeTargetConsensus

/** Recompute from bound source rows at every operational consumer, never trust cached scalar flags. */
/** @param {any} [holding] @param {any} [dossier] @param {{today?: string | Date | null, freshnessDaysThreshold?: number}} [options] */
export function resolveOperationalTarget(
  holding = {},
  dossier = {},
  { today = null, freshnessDaysThreshold = TARGET_PRICE_STALE_DAYS } = {}
) {
  const code = holding?.code || dossier?.code || dossier?.position?.code || ''
  const holdingPrice = toPositiveNumber(holding?.price ?? holding?.currentPrice)
  const priceSource = holdingPrice != null ? holding : dossier?.position || dossier
  const currentPrice =
    holdingPrice ?? toPositiveNumber(priceSource?.price ?? priceSource?.currentPrice)
  const position = { ...(dossier?.position || {}), ...holding, price: currentPrice }
  const asOf = resolveTargetPriceAsOf(priceSource, dossier, today)
  if (!asOf || toPositiveNumber(position.price ?? dossier?.price ?? dossier?.currentPrice) == null)
    return null
  const personal = resolvePersonalTarget(holding, dossier)
  if (personal)
    return {
      ...personal,
      asOf,
      currentPrice: toPositiveNumber(position.price ?? dossier?.price ?? dossier?.currentPrice),
      upperBound: personal.value,
      lowerBound: null,
      consensus: null,
    }
  const consensus = computeTargetConsensus({
    code,
    targets: dossier?.targets,
    targetAggregate: dossier?.targetAggregate || dossier?.targets?.aggregate,
    targetConflicts: dossier?.targetConflicts,
    currentPrice: position.price ?? dossier?.price ?? dossier?.currentPrice,
    currentPriceAsOf: asOf,
    today,
    freshnessDaysThreshold,
  })
  if (!consensus || consensus.highDispersion) return null
  const statistic = consensus.statistic
  // Statistic range endpoints must be bound independently from the average.
  /** @param {string} key */
  const bound = (key) =>
    statistic?.provenance?.binding?.bounds?.[key] === statistic?.[key]
      ? toPositiveNumber(statistic?.[key])
      : null
  return {
    value: consensus.avgTarget,
    source: 'broker',
    asOf,
    currentPrice: consensus.currentPrice,
    upperBound:
      consensus.source === 'aggregate'
        ? null
        : (bound('upperBound') ?? bound('highTarget') ?? consensus.avgTarget),
    lowerBound: bound('lowerBound'),
    consensus,
  }
}

/**
 * Select which target source to display independently of quote-date distance eligibility.
 * Priority matches holdings & drill views: personal -> active report -> active statistic ->
 * expired report -> expired statistic -> none.
 * @param {any} [holding]
 * @param {any} [dossier]
 * @param {{today?: string | Date | null, freshnessDaysThreshold?: number}} [options]
 */
export function resolveDisplayTarget(
  holding = {},
  dossier = {},
  { today = null, freshnessDaysThreshold = TARGET_PRICE_STALE_DAYS } = {}
) {
  const code = holding?.code || dossier?.code || dossier?.position?.code || ''
  const targetAggregate = dossier?.targetAggregate || dossier?.targets?.aggregate
  const holdingPrice = toPositiveNumber(holding?.price ?? holding?.currentPrice)
  const priceSource = holdingPrice != null ? holding : dossier?.position || dossier
  const currentPrice =
    holdingPrice ?? toPositiveNumber(priceSource?.price ?? priceSource?.currentPrice)
  const operational = resolveOperationalTarget(holding, dossier, { today, freshnessDaysThreshold })
  const personal = resolvePersonalTarget(holding, dossier)
  if (personal) {
    return {
      kind: 'personal',
      value: personal.value,
      source: 'personal',
      personal,
      consensus: null,
      report: null,
      reportCount: 0,
      statistic: null,
      operational,
      canComputeDistance: operational != null,
    }
  }
  const eligibility = readTargetEligibility(
    {
      code,
      position: holding,
      targets: dossier?.targets,
      targetAggregate,
      targetConflicts: dossier?.targetConflicts,
    },
    { today }
  )
  const consensus = computeTargetConsensus({
    code,
    targets: dossier?.targets,
    targetAggregate,
    targetConflicts: dossier?.targetConflicts,
    currentPrice,
    currentPriceAsOf: operational?.asOf ?? null,
    today,
    freshnessDaysThreshold,
  })
  if (consensus?.source === 'reports') {
    return {
      kind: consensus.highDispersion ? 'high-dispersion-reports' : 'active-report',
      value: consensus.highDispersion ? null : consensus.avgTarget,
      source: 'broker',
      personal: null,
      consensus,
      report: null,
      reportCount: consensus.ownerAttestedFirmCount || consensus.coverageCount || 0,
      statistic: null,
      operational,
      canComputeDistance: operational != null && !consensus.highDispersion,
    }
  }
  if (consensus?.source === 'aggregate') {
    return {
      kind: 'active-statistic',
      value: consensus.avgTarget,
      source: 'aggregate',
      personal: null,
      consensus,
      report: null,
      reportCount: consensus.coverageCount || 0,
      statistic: consensus.statistic,
      operational,
      canComputeDistance: operational != null,
    }
  }
  if (eligibility.contributions.length > 0) {
    const latestReport = [...eligibility.contributions]
      .sort((a, b) => a.date.localeCompare(b.date))
      .at(-1)
    return {
      kind: 'expired-report',
      value: null,
      source: 'broker',
      personal: null,
      consensus: null,
      report: latestReport || null,
      reportCount: eligibility.contributions.length,
      statistic: null,
      operational: null,
      canComputeDistance: false,
    }
  }
  if (eligibility.aggregate) {
    return {
      kind: 'expired-statistic',
      value: eligibility.aggregate.value ?? null,
      source: 'aggregate',
      personal: null,
      consensus: null,
      report: null,
      reportCount: eligibility.aggregate.count || 0,
      statistic: eligibility.aggregate,
      operational: null,
      canComputeDistance: false,
    }
  }
  return {
    kind: 'none',
    value: null,
    source: 'none',
    personal: null,
    consensus: null,
    report: null,
    reportCount: 0,
    statistic: null,
    operational: null,
    canComputeDistance: false,
  }
}

/** Stored evidence is a read input, never an authority merely because it has an average. */
/** @param {any} consensus @param {{today?: string | Date | null, code?: string}} [options] */
export function revalidateTargetConsensus(consensus, { today = null, code = '' } = {}) {
  if (!consensus || typeof consensus !== 'object') return null
  const expectedCode = code || consensus.code || ''
  if (code && consensus.code !== code) return null
  return computeTargetConsensus({
    code: expectedCode,
    targets: consensus.contributions,
    targetAggregate: consensus.statistic,
    currentPrice: consensus.currentPrice,
    currentPriceAsOf: consensus.currentPriceAsOf,
    today,
  })
}

/** @param {any} evidence @param {{today?: string | Date | null, code?: string}} [options] */
export function sanitizeTargetFinancialEvidence(evidence, { today = null, code = '' } = {}) {
  if (!evidence || typeof evidence !== 'object') return evidence
  const cached = evidence.targetConsensus
  const stored = evidence.targetReadEvidence
  const sourceCode = stored?.code || cached?.code || ''
  const expectedCode = code || sourceCode
  const source = {
    code: expectedCode,
    targets: stored?.targets || cached?.contributions || [],
    targetAggregate:
      stored?.targetAggregate ||
      cached?.statistic ||
      (cached ? { avgTarget: cached.avgTarget } : null),
    targetConflicts: stored?.targetConflicts || [],
    currentPrice: stored?.currentPrice ?? cached?.currentPrice,
    currentPriceAsOf: stored?.currentPriceAsOf ?? cached?.currentPriceAsOf,
    position: stored?.position || {},
    type: stored?.type || stored?.instrumentType || cached?.type || '',
    instrumentType: stored?.instrumentType || '',
  }
  const matchingSource = !code || !sourceCode || code === sourceCode
  const read = readTargetEligibility(matchingSource ? source : {}, { today })
  const targetConsensus = matchingSource ? computeTargetConsensus({ ...source, today }) : null
  const latestBrokerReportDate =
    read.contributions
      .map((row) => row.date)
      .filter(Boolean)
      .sort()
      .at(-1) || null
  const statisticAsOf = read.aggregate?.date || null
  const displayDate = latestBrokerReportDate || statisticAsOf || null
  const clock = today || new Date()
  const brokerFreshnessDays = latestBrokerReportDate
    ? calendarDaysBetween(latestBrokerReportDate, clock)
    : null
  const statisticFreshnessDays = statisticAsOf ? calendarDaysBetween(statisticAsOf, clock) : null
  const targetReadState = {
    targetPresence: read.targetPresence,
    freshness: read.freshness,
    latestBrokerReportDate,
    statisticAsOf,
    latestReportDate: displayDate,
    freshnessDays: displayDate ? calendarDaysBetween(displayDate, clock) : null,
    brokerFreshnessDays,
    statisticFreshnessDays,
  }
  return {
    ...evidence,
    targetConsensus,
    targetPresence: read.targetPresence,
    targetReadState,
    targetReadEvidence: matchingSource ? source : { code: expectedCode, targets: [] },
  }
}

/** Prompt composition is counted from the same kept contributions as the operational mean. */
/** @param {any} [dossier] @param {{today?: string | Date | null}} [options] */
export function summarizeQualifiedTargetsForPrompt(dossier = {}, { today = null } = {}) {
  const consensus = computeTargetConsensus({
    code: dossier?.code || dossier?.position?.code || '',
    targets: dossier?.targets,
    targetAggregate: dossier?.targetAggregate || dossier?.targets?.aggregate,
    targetConflicts: dossier?.targetConflicts,
    today,
  })
  return summarizeReferences(dossier, { today, consensus })
}
