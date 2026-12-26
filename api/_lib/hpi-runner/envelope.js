// @ts-check
// PR-HPI-3e · envelope composition (decision v28 §3.7; §3.2 exact 11 keys). This module READS the sources
// through injected deps (every read carries the caller's deadline signal) and shapes the §3.2 envelope; it
// never seals a record — `build()` in holdings-price-index-record.js owns the calculation and the rejection
// reasons. A missing snapshot is handed over as `null` (the builder rejects it by phase); an unavailable
// identity source is a transient of the run (class 2), not an envelope.

import { hashRecord } from '../jcs.js'
import { CALC_VERSION, HASH_SCHEMA, POLICY } from '../holdings-price-index-record.js'

export class EnvelopeSourceUnavailable extends Error {
  constructor(message, cause) {
    super(`[hpi-runner] envelope source unavailable: ${message}`)
    this.name = 'EnvelopeSourceUnavailable'
    this.code = 'ENVELOPE_SOURCE_UNAVAILABLE'
    this.cause = cause
  }
}

const byCode = (a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)
const tupleSort = (rows, tupleOf) =>
  [...rows].sort((a, b) => {
    const x = tupleOf(a).join(' ')
    const y = tupleOf(b).join(' ')
    return x < y ? -1 : x > y ? 1 : 0
  })

/** a stored supersession record → the envelope's `{ sourceKey, sourceRecordHash, supersededSha256 }` (hash = of the record itself) */
export function supersessionView(stored) {
  if (!stored) return null
  return {
    sourceKey: stored.sourceKey,
    sourceRecordHash: hashRecord(stored.record),
    supersededSha256: stored.record.supersededSha256,
  }
}

/** holdings evidence read → §3.2 holdings snapshot (null when absent) */
export function holdingsSnapshotView(evidence, supersession) {
  if (!evidence) return null
  return {
    economicDate: evidence.payload.economicDate,
    sealedAt: evidence.payload.sealedAt,
    sourceKey: evidence.sourceKey,
    sourceRecordHash: evidence.sourceRecordHash,
    supersession: supersessionView(supersession),
    rows: [...evidence.payload.rows].map((row) => ({ code: row.code, qty: row.qty })).sort(byCode),
  }
}

/** a stored close number → the §3.2 decimal string with 4 places (the golden vectors carry "199.0000") */
export function closeText(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
    throw new TypeError(`close ${String(value)} is not a positive number`)
  return value.toFixed(4)
}
/** close snapshot read → §3.2 price snapshot (null when absent) */
export function priceSnapshotView(date, close, supersession) {
  if (!close) return null
  const rows = Object.entries(close.payload.prices ?? {})
    .map(([code, row]) => ({ code, close: closeText(row.close) }))
    .sort(byCode)
  return {
    marketDate: date,
    sourceKey: close.sourceKey,
    sourceRecordHash: close.sourceRecordHash,
    supersession: supersessionView(supersession),
    rows,
  }
}

/** the previous record (this generation's observation of the previous date) → §3.2 predecessor */
export function predecessorFromRecord(record) {
  if (!record) return null
  if (record.kind === 'candidate')
    return {
      kind: 'candidate',
      observationDate: record.payload.observationDate,
      seriesId: record.payload.seriesId,
      recordHash: record.recordHash,
      indexLevel: record.payload.indexLevel,
      policyHash: record.payload.policyHash,
      calcVersion: record.payload.calcVersion,
    }
  return {
    kind: 'rejected',
    observationDate: record.payload.observationDate,
    recordHash: record.recordHash,
    reason: record.payload.reason,
  }
}

/**
 * Compose the §3.2 envelope for `observationDate`. `predecessorRecord` is this generation's record for the
 * previous economic date (null on the generation's first date); link mode (candidate predecessor) reads the
 * previous snapshots at `predecessorRecord.payload.observationDate` (builder §3.2: the three dates must agree).
 * @param {{ pid: string, observationDate: string, predecessorRecord: any, deps: {
 *   readEvidence: (pid: string, date: string, options: { signal: AbortSignal }) => Promise<any>,
 *   readEvidenceSupersession: (pid: string, date: string, options: { signal: AbortSignal }) => Promise<any>,
 *   readClose: (date: string, options: { signal: AbortSignal }) => Promise<any>,
 *   readCloseSupersession: (date: string, options: { signal: AbortSignal }) => Promise<any>,
 *   certifyIdentities: (input: { previousRows: any[] | null, currentRows: any[] | null }, options: { signal: AbortSignal }) => Promise<{ status: string, instrumentIdentities?: any[], reason?: string, details?: any }>,
 *   certificateFor: (input: { code: string, market: string, instrumentType: string, periodStart: string, periodEnd: string }, options: { signal: AbortSignal }) => Promise<{ certificate: any, corporateActions: any[] } | null>,
 * }, signal: AbortSignal }} input
 */
export async function composeEnvelope({ pid, observationDate, predecessorRecord, deps, signal }) {
  const link = predecessorRecord?.kind === 'candidate'
  const previousDate = link ? predecessorRecord.payload.observationDate : null
  if (link && !(previousDate < observationDate))
    throw new RangeError(
      `[hpi-runner] predecessor ${previousDate} is not before ${observationDate}`
    )
  const [currentEvidence, currentEvidenceSup, currentClose, currentCloseSup] = await Promise.all([
    deps.readEvidence(pid, observationDate, { signal }),
    deps.readEvidenceSupersession(pid, observationDate, { signal }),
    deps.readClose(observationDate, { signal }),
    deps.readCloseSupersession(observationDate, { signal }),
  ])
  let previousHoldings = null
  let previousPrices = null
  if (link) {
    const [previousEvidence, previousEvidenceSup, previousClose, previousCloseSup] =
      await Promise.all([
        deps.readEvidence(pid, previousDate, { signal }),
        deps.readEvidenceSupersession(pid, previousDate, { signal }),
        deps.readClose(previousDate, { signal }),
        deps.readCloseSupersession(previousDate, { signal }),
      ])
    previousHoldings = holdingsSnapshotView(previousEvidence, previousEvidenceSup)
    previousPrices = priceSnapshotView(previousDate, previousClose, previousCloseSup)
  }
  const holdings = {
    previous: previousHoldings,
    current: holdingsSnapshotView(currentEvidence, currentEvidenceSup),
  }
  const prices = {
    previous: previousPrices,
    current: priceSnapshotView(observationDate, currentClose, currentCloseSup),
  }
  // identity gate over H_{t-1} ∪ H_t (§2.4): an unavailable source is the run's transient, not an envelope
  const identity = await deps.certifyIdentities(
    { previousRows: holdings.previous?.rows ?? null, currentRows: holdings.current?.rows ?? null },
    { signal }
  )
  if (identity.status === 'unavailable')
    throw new EnvelopeSourceUnavailable(
      `identity source: ${identity.details?.why ?? identity.reason ?? 'unavailable'}`
    )
  const instrumentIdentities = tupleSort(identity.instrumentIdentities ?? [], (row) => [
    row.code,
    row.market,
  ])
  // quantity-action certificates for the economic window [prevDate, observationDate] of every certified instrument the
  // matrix covers (equity / etf); a builder failure is an `incomplete` certificate, which the record builder rejects
  const periodStart = link ? previousDate : observationDate
  const certificates = []
  const actions = []
  for (const identityRow of instrumentIdentities) {
    if (!['equity', 'etf'].includes(identityRow.instrumentType)) continue
    const result = await deps.certificateFor(
      {
        code: identityRow.code,
        market: identityRow.market,
        instrumentType: identityRow.instrumentType,
        periodStart,
        periodEnd: observationDate,
      },
      { signal }
    )
    if (!result) continue
    if (
      result.status === 'unavailable' ||
      (Array.isArray(result.unavailableSources) && result.unavailableSources.length > 0)
    ) {
      const first = result.unavailableSources?.[0]
      throw new EnvelopeSourceUnavailable(
        first
          ? `quantity-action source (${first.source}/${first.endpointOrDataset}): ${first.kind}`
          : 'quantity-action source unavailable'
      )
    }
    certificates.push(result.certificate)
    // economic window (§2.4 v17): only events with prevDate < effectiveDate ≤ observationDate enter the envelope
    if (link)
      actions.push(
        ...(result.corporateActions ?? []).filter(
          (event) => event.effectiveDate > periodStart && event.effectiveDate <= observationDate
        )
      )
  }
  return {
    hashSchema: HASH_SCHEMA,
    calcVersion: CALC_VERSION,
    portfolioId: pid,
    observationDate,
    policy: POLICY,
    predecessor: predecessorFromRecord(predecessorRecord),
    holdings,
    prices,
    instrumentIdentities,
    corporateActions: tupleSort(actions, (row) => [
      row.effectiveDate,
      row.code,
      row.family,
      row.eventId,
    ]),
    coverageCertificates: tupleSort(certificates, (row) => [
      row.domain,
      row.code,
      row.market,
      row.periodStart,
      row.periodEnd,
    ]),
  }
}
