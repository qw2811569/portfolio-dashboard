// @ts-check
// PR-HPI-3e · the authoritative observation-chain reducer for `heads/current.json` (decision v28 §3.5 / §3.7 A).
// A head is a fold over one generation's records in economic-date order; `extend` edges are proven by folding
// the pre-CAS head with the new record, `switch` edges by folding the desired generation from its first date.

import { RunnerBug } from './state-machine.js'

/**
 * Fold one record into a head (stored or virtual). Series rule (§3.5): a seed candidate (previousDate null)
 * starts a new series and counts the previous one; a linked candidate stays in its series; a rejected record
 * keeps the series fields. `stalePending` and `planHash` are untouched; `updatedAt` is the caller's clock.
 */
export function headAfterRecord(head, record, updatedAt) {
  const date = record.payload.observationDate
  if (head.latestObservationDate !== null && !(head.latestObservationDate < date))
    throw new RunnerBug(`record ${date} does not extend head at ${head.latestObservationDate}`)
  let { seriesId, seriesStartDate, previousSeriesCount } = head
  if (record.kind === 'candidate') {
    if (record.payload.previousDate === null) {
      if (seriesId !== null) previousSeriesCount += 1
      seriesId = record.payload.seriesId
      seriesStartDate = date
    } else if (record.payload.seriesId !== seriesId) {
      throw new RunnerBug(
        `linked record ${date} carries series ${record.payload.seriesId} but the head is in ${seriesId}`
      )
    }
  }
  return {
    planHash: head.planHash,
    latestObservationDate: date,
    latestRecordKind: record.kind,
    latestRecordHash: record.recordHash,
    seriesId,
    seriesStartDate,
    previousSeriesCount,
    stalePending: head.stalePending,
    updatedAt,
  }
}

/** the head a generation's full record chain proves (stalePending false); `plan.supersedes` seeds the series count */
export function reduceGeneration(plan, records, updatedAt) {
  let head = {
    planHash: plan.planHash,
    latestObservationDate: null,
    latestRecordKind: null,
    latestRecordHash: null,
    seriesId: null,
    seriesStartDate: null,
    previousSeriesCount: plan.supersedes?.previousSeriesCount ?? 0,
    stalePending: false,
    updatedAt,
  }
  for (const record of records) head = headAfterRecord(head, record, updatedAt)
  return head
}
