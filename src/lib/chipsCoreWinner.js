// @ts-check

import { validateChipsObservations } from './chipsCoreObservation.js'
import { chipsRowDayCompleteness } from './chipsDayCompleteness.js'
import {
  CHIPS_CORE_AGGREGATION_VERSION,
  chipsCoreDomainState,
  chipsCoreAggregationStale,
  sameChipsCoreDomain,
  classifyChipsCore,
  chipsCoreFiniteQuality,
  chipsCoreWindowConsistent,
  isChipsCoreDate,
} from './chipsCoreDomain.js'

// Preserve the existing public API for both writers and browser consumers.
export * from './chipsCoreDomain.js'

function windowMatches(a, b) {
  if (!chipsCoreWindowConsistent(a) || !chipsCoreWindowConsistent(b)) return false
  return (
    JSON.stringify([...a.asOfWindow.inst].sort()) ===
      JSON.stringify([...b.asOfWindow.inst].sort()) &&
    JSON.stringify(a.asOfWindow.margin) === JSON.stringify(b.asOfWindow.margin) &&
    a.asOf.inst === b.asOf.inst &&
    a.asOf.margin === b.asOf.margin
  )
}

/** Validate K alone; DC repair deliberately ignores non-owning-day evidence. */
function owningDayObservation(row, metric, date) {
  const entries = row.coreBuild?.observations?.[metric]
  if (!Array.isArray(entries)) return null
  const projected = {
    ...row,
    coreBuild: {
      ...row.coreBuild,
      observations: {
        [metric]: entries.filter((entry) => entry?.usedDate === date),
      },
    },
  }
  return validateChipsObservations(projected, metric, [date])?.get(date)?.values().next().value
}

/** Guard only values the existing row actually has on its owning day. */
function dayCompleteRepairBlock(existing, incoming, date) {
  for (const [metric, window] of [
    ['institutional', 'inst'],
    ['margin', 'margin'],
  ]) {
    if (existing.asOf?.[window] !== date) continue
    const oldStamp = owningDayObservation(existing, metric, date)
    const newStamp = owningDayObservation(incoming, metric, date)
    if (!oldStamp || !newStamp) return `${window}-owning-day-unknown`
    if (
      oldStamp.provider !== newStamp.provider ||
      oldStamp.clockAuthority !== newStamp.clockAuthority
    )
      return `${window}-owning-day-incomparable`
    if (newStamp.observedAt < oldStamp.observedAt) return `${window}-owning-day-older`
    if (newStamp.observedAt === oldStamp.observedAt && newStamp.value !== oldStamp.value)
      return `${window}-owning-day-equal-conflict`
  }
  if (Number.isFinite(existing.big)) {
    if (!Number.isFinite(incoming.big)) return 'big-lost'
    if (!isChipsCoreDate(existing.asOf?.big) || !isChipsCoreDate(incoming.asOf?.big))
      return 'big-date-unknown'
    if (incoming.asOf.big < existing.asOf.big) return 'big-date-regression'
  }
  return null
}

/** Return one original whole row, never a field splice or rewritten lineage. */
export function selectChipsCoreWinner(existing, incoming, { date, code, retainFailure = false }) {
  const result = (row, reason) => ({ row, reason })
  if (!incoming) return result(existing, 'no-candidate')
  const incomingDomain = chipsCoreDomainState(incoming, { date, code })
  if (incomingDomain === 'invalid') return result(existing, 'domain-incomparable')
  // #1109 FIX1: a current-aggregation build supersedes a stale-aggregation row before
  // any quality ranking — including when the corrected result is null (F), because
  // the stale finite value is exactly the partial sum the correction withdrew.
  if (
    existing &&
    incomingDomain === 'valid' &&
    incoming.coreBuild.domain.aggregationVersion === CHIPS_CORE_AGGREGATION_VERSION &&
    chipsCoreAggregationStale(existing, { date, code })
  )
    return result(incoming, 'aggregation-supersede')
  const aClass = classifyChipsCore(existing)
  const bClass = classifyChipsCore(incoming)
  if (bClass === 'F')
    return aClass !== 'F'
      ? result(existing, 'quality-keep')
      : result(retainFailure ? incoming : existing, 'failure-evidence')
  if (!existing || aClass === 'F')
    return result(incoming, incomingDomain === 'unknown' ? 'legacy-insert' : 'usable-insert')
  if (
    chipsCoreDomainState(existing, { date, code }) !== 'valid' ||
    incomingDomain !== 'valid' ||
    !sameChipsCoreDomain(existing.coreBuild.domain, incoming.coreBuild.domain)
  )
    return result(existing, 'domain-incomparable')
  const aComplete = aClass === 'C'
  const bComplete = bClass === 'C'
  if (aComplete !== bComplete)
    return bComplete ? result(incoming, 'quality-improvement') : result(existing, 'quality-keep')
  if (aComplete && bComplete) {
    const aDc = chipsRowDayCompleteness(existing, date).state === 'complete'
    const bDc = chipsRowDayCompleteness(incoming, date).state === 'complete'
    if (aDc && !bDc) return result(existing, 'day-complete-keep')
    if (!aDc && bDc) {
      const blocked = dayCompleteRepairBlock(existing, incoming, date)
      return blocked
        ? result(existing, `day-complete-repair-blocked:${blocked}`)
        : result(incoming, 'day-complete-repair')
    }
  }
  const difference = chipsCoreFiniteQuality(incoming) - chipsCoreFiniteQuality(existing)
  if (difference !== 0)
    return difference > 0
      ? result(incoming, 'quality-improvement')
      : result(existing, 'quality-keep')
  if (!aComplete) return result(existing, 'quality-tie-keep')
  if (!windowMatches(existing, incoming)) return result(existing, 'observation-window-mismatch')
  if (Number.isFinite(existing.big) || Number.isFinite(incoming.big)) {
    if (!isChipsCoreDate(existing.asOf?.big) || !isChipsCoreDate(incoming.asOf?.big))
      return result(existing, 'observation-unknown')
    if (incoming.asOf.big < existing.asOf.big)
      return result(existing, 'observation-big-date-regression')
  }
  let better = false
  let worse = false
  for (const [metric, window] of [
    ['institutional', 'inst'],
    ['margin', 'margin'],
  ]) {
    const dates = existing.asOfWindow[window]
    const a = validateChipsObservations(existing, metric, dates)
    const b = validateChipsObservations(incoming, metric, dates)
    if (!a || !b) return result(existing, 'observation-unknown')
    for (const usedDate of dates) {
      const oldChildren = a.get(usedDate)
      const newChildren = b.get(usedDate)
      // Valid envelopes currently certify one raw component per metric/date.
      const oldStamp = [...oldChildren.values()][0]
      const newStamp = [...newChildren.values()][0]
      if (oldStamp.provider === newStamp.provider) {
        if (oldStamp.clockAuthority !== newStamp.clockAuthority)
          return result(existing, 'observation-unknown')
        if (newStamp.observedAt === oldStamp.observedAt && newStamp.value !== oldStamp.value)
          return result(existing, 'observation-equal-conflict')
        better ||= newStamp.observedAt > oldStamp.observedAt
        worse ||= newStamp.observedAt < oldStamp.observedAt
      } else if (oldStamp.provider === 'finmind') better = true
      else if (newStamp.provider === 'finmind') worse = true
      else return result(existing, 'observation-unknown')
    }
  }
  if (worse) return result(existing, better ? 'observation-tradeoff' : 'observation-regression')
  if (better) return result(incoming, 'observation-improvement')
  // Equal evidence cannot certify changed content, including non-core tails.
  const content = (row) => {
    return JSON.stringify(
      Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'coreBuild'))
    )
  }
  return result(
    existing,
    content(existing) === content(incoming) ? 'observation-equal' : 'observation-equal-conflict'
  )
}

/** Both writers record attempt diagnostics separately from selected row evidence. */
export function countChipsCoreSelection(counts, reason) {
  counts[reason] = (counts[reason] ?? 0) + 1
}
