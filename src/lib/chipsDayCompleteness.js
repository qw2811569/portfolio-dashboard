// @ts-check

import { isTradingDay } from './market.js'
import {
  chipsCoreDomainState,
  chipsCoreWindowConsistent,
  classifyChipsCore,
  isChipsCoreDate,
} from './chipsCoreDomain.js'
import { validateChipsObservations } from './chipsCoreObservation.js'

export const CHIPS_DAY_COMPLETE_POLICY_VERSION = 1

/**
 * DC v1, decision 2026-10-15 §1. No clock, key-presence or publication-marker proof.
 * Calendar coverage, interior omissions and payload truncation are not certified.
 * Reader request-domain applicability is an additional, separate check.
 */
export function chipsRowDayCompleteness(row, owningDay) {
  const result = (state, reason = state) => ({
    policyVersion: CHIPS_DAY_COMPLETE_POLICY_VERSION,
    state,
    reason,
  })
  if (!isChipsCoreDate(owningDay) || !isTradingDay(owningDay))
    return result('invalid', 'owning-day-invalid')
  const domainState = chipsCoreDomainState(row, { date: owningDay, code: row?.code })
  if (domainState !== 'valid') return result(domainState, 'domain-' + domainState)
  const rowClass = classifyChipsCore(row)
  if (rowClass === 'F') return result('unusable')
  if (!isChipsCoreDate(row.asOf?.inst) || !isChipsCoreDate(row.asOf?.margin))
    return result('unknown', 'metric-date-unknown')
  if (
    !chipsCoreWindowConsistent(row) ||
    [...row.asOfWindow.inst, ...row.asOfWindow.margin].some(
      (date) => date < row.coreBuild.domain.requestedStartDate || date > owningDay
    )
  )
    return result('invalid', 'window-inconsistent')
  if (row.asOf.inst < owningDay || row.asOf.margin < owningDay) return result('metric-behind')
  const expectedSource =
    row.coreBuild.market === 'listed' ? 'twse' : row.coreBuild.market === 'otc' ? 'tpex' : null
  if (!expectedSource) return result('unknown', 'market-unknown')
  for (const metric of ['institutional', 'margin']) {
    const source = row.sources?.[metric]
    if (!source?.source) return result('unknown', 'source-unknown')
    const coverage = source.rangeCoverage
    if (
      source.status !== 'ok' ||
      source.isPartial !== false ||
      !Array.isArray(source.errors) ||
      source.errors.length !== 0 ||
      source.freshness !== 'live' ||
      source.source !== expectedSource ||
      (coverage != null &&
        (!Array.isArray(coverage.failed) ||
          coverage.failed.length !== 0 ||
          !Array.isArray(coverage.notAttempted) ||
          coverage.notAttempted.length !== 0 ||
          coverage.notAttemptedByCap)) ||
      rowClass !== 'C'
    )
      return result('source-incomplete')
  }
  if (
    !validateChipsObservations(row, 'institutional', row.asOfWindow.inst) ||
    !validateChipsObservations(row, 'margin', row.asOfWindow.margin)
  )
    return result('unknown', 'lineage-unverified')
  return result('complete', 'day-complete')
}
