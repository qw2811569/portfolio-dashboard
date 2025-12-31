// @ts-check
import {
  readTargetEligibility,
  qualifyTargetAggregate,
  qualifyTargetReport,
} from './targetEligibility.js'

/** The dossier is rebuilt on hydration. Keep unclassified observations as reference evidence,
 * separately from canonical reports, so rebuilding cannot silently erase the original numbers.
 * This carries no confirmation, distance, freshness or refresh-queue authority.
 */
export function carryCompletionLegacyTargets(next, previous) {
  if (!previous || previous.code !== next.code) return next
  if (previous.completionLegacyTarget)
    return { ...next, completionLegacyTarget: previous.completionLegacyTarget }
  const reference = { code: previous.code }
  for (const key of ['targetPrice', 'targetMeanPrice', 'targetOrigin'])
    if (Object.hasOwn(previous, key)) reference[key] = previous[key]
  if (
    previous.targetAggregate &&
    !qualifyTargetAggregate(previous.targetAggregate, { code: previous.code })
  )
    reference.targetAggregate = previous.targetAggregate
  if (previous.targets && !Array.isArray(previous.targets)) {
    reference.targets = Object.fromEntries(
      [
        'avgTarget',
        'meanTarget',
        'medianTarget',
        'highTarget',
        'max',
        'targetPrice',
        'aggregate',
        'source',
        'sourceUrl',
        'reports',
      ]
        .filter((key) => Object.hasOwn(previous.targets, key))
        .map((key) => [key, previous.targets[key]])
    )
    if (Array.isArray(reference.targets.reports))
      reference.targets.reports = reference.targets.reports.filter(
        (row) => !qualifyTargetReport(row, { code: previous.code }).eligible
      )
    if (qualifyTargetAggregate(reference.targets.aggregate, { code: previous.code }))
      delete reference.targets.aggregate
  }
  return readTargetEligibility(reference).targetPresence === 'reference-only'
    ? { ...next, completionLegacyTarget: reference }
    : next
}
