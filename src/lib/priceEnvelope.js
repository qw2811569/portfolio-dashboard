// @ts-check
import { normalizeTradingDayKey } from './datetime.js'

export const PRICE_ENVELOPE_VERSION = 2
let requestSequence = 0

export function createPriceRequestIdentity() {
  const next = () =>
    globalThis.crypto?.randomUUID?.() ||
    `qp:${new Date().toISOString()}:${++requestSequence}:${Math.random().toString(36).slice(2)}`
  // Correlation identity only, never authentication. randomUUID is unavailable
  // on the existing HTTP host; lack of Web Crypto must not break legacy fetch.
  return { requestId: next(), generation: next() }
}

export function priceCodes(codes = []) {
  return [
    ...new Set(
      (Array.isArray(codes) ? codes : []).map((code) => String(code || '').trim()).filter(Boolean)
    ),
  ].sort()
}

// QS's authenticated read boundary owns certification. A client may reject that
// decision, never upgrade an observation or infer finality from a timestamp.
export function verifiedOfficialRow(code, price, asOf, evidence) {
  const proof = evidence?.proof
  const obs = proof?.observation
  const cert = proof?.certification
  return Boolean(
    evidence?.eligibility?.status === 'verified' &&
    proof?.schemaVersion === 1 &&
    cert?.status === 'verified' &&
    Number.isInteger(cert.policyVersion) &&
    cert.policyVersion > 0 &&
    cert.providerRuleId &&
    cert.ruleEvidenceRef &&
    obs?.code === code &&
    obs.close === price &&
    obs.sessionDate === asOf &&
    obs.provider === 'shioaji' &&
    obs.basis === 'shioaji-raw' &&
    typeof obs.rowBindingHash === 'string' &&
    /^[a-f0-9]{64}$/.test(obs.rowBindingHash)
  )
}

export function normalizePriceRow(row, code = row?.code) {
  if (!row || row.code !== code || typeof row.price !== 'number') return null
  if (!Number.isFinite(row.price) || row.price <= 0) return null
  const asOf = normalizeTradingDayKey(row.asOf)
  const source = typeof row.source === 'string' ? row.source : 'unknown'
  const evidenceVersion = typeof row.evidenceVersion === 'string' ? row.evidenceVersion : null
  let priceKind = ['intraday', 'reference', 'unverified'].includes(row.priceKind)
    ? row.priceKind
    : 'unverified'
  if (
    row.priceKind === 'close' &&
    source === 'shioaji-raw' &&
    asOf &&
    evidenceVersion &&
    verifiedOfficialRow(code, row.price, asOf, row.evidence)
  )
    priceKind = 'close'
  return {
    code,
    price: row.price,
    asOf,
    source,
    priceKind,
    evidenceVersion,
    ...(row.evidence ? { evidence: structuredClone(row.evidence) } : {}),
  }
}

export function priceCoverage(rows, codes) {
  const requestedCodes = priceCodes(codes)
  const missingCodes = requestedCodes.filter((code) => !normalizePriceRow(rows?.[code], code))
  const unverifiedCodes = requestedCodes.filter(
    (code) => normalizePriceRow(rows?.[code], code)?.priceKind !== 'close'
  )
  const dates = new Set(requestedCodes.map((code) => rows?.[code]?.asOf).filter(Boolean))
  const requestComplete = requestedCodes.length > 0 && missingCodes.length === 0
  const valuationComplete = requestComplete && unverifiedCodes.length === 0 && dates.size === 1
  return {
    requestedCodes,
    missingCodes,
    unverifiedCodes,
    requestComplete,
    valuationComplete,
    asOf: valuationComplete ? [...dates][0] : null,
  }
}

export function createPriceAttempt({
  requestId,
  generation,
  requestedCodes,
  rows = {},
  settledAt,
  errorCode = null,
}) {
  const normalizedRows = Object.fromEntries(
    priceCodes(requestedCodes).flatMap((code) => {
      const row = normalizePriceRow(rows[code], code)
      return row ? [[code, row]] : []
    })
  )
  const coverage = priceCoverage(normalizedRows, requestedCodes)
  return {
    requestId,
    generation,
    settledAt,
    rows: normalizedRows,
    ...coverage,
    errorCode,
    status:
      errorCode || Object.keys(normalizedRows).length === 0
        ? 'failed'
        : coverage.requestComplete
          ? 'success'
          : 'partial',
  }
}

function verifiedCandidate(attempt) {
  if (attempt.status === 'failed') return null
  const rows = Object.values(attempt.rows).filter((row) => row.priceKind === 'close')
  const asOf = rows
    .map((row) => row.asOf)
    .sort()
    .at(-1)
  if (!asOf) return null
  const sameDayRows = Object.fromEntries(
    rows.filter((row) => row.asOf === asOf).map((row) => [row.code, row])
  )
  // A self-contained source candidate, never a confirmed portfolio scope. Keep
  // one generation/day; CURRENT confirmed codes must be checked by the reader.
  return createPriceAttempt({
    ...attempt,
    requestedCodes: Object.keys(sameDayRows),
    rows: sameDayRows,
    errorCode: null,
  })
}

export function reconcilePriceEnvelope(previous, attempt, identity) {
  if (attempt.requestId !== identity.requestId || attempt.generation !== identity.generation) {
    return previous
  }
  const prior = previous?.lastComplete
  const priorStillCovers =
    prior && priceCoverage(prior.rows, attempt.requestedCodes).valuationComplete
  const complete =
    attempt.status === 'success' &&
    attempt.valuationComplete &&
    (!priorStillCovers || attempt.asOf > prior.asOf)
  const candidate = verifiedCandidate(attempt)
  const previousCandidate = previous?.lastVerifiedCandidate
  const retainCandidate =
    previousCandidate &&
    (!candidate ||
      (previousCandidate.asOf >= candidate.asOf &&
        priceCoverage(previousCandidate.rows, candidate.requestedCodes).valuationComplete))
  return {
    schemaVersion: PRICE_ENVELOPE_VERSION,
    generation: attempt.generation,
    latestAttempt: attempt,
    lastComplete: complete ? attempt : previous?.lastComplete || null,
    lastVerifiedCandidate: retainCandidate ? previousCandidate : candidate,
  }
}

// Recompute coverage for the CURRENT consumer scope; request coverage includes
// watchlists/events and cannot serve as a portfolio valuation flag.
export function selectCompletePrices(record, codes, { maxAsOf = null } = {}) {
  // A request may include missing watchlist/event codes while every CURRENT
  // confirmed holding is covered by this one attempt. Select that complete
  // scope without promoting the partial request or merging generations.
  const candidates = [
    record?.latestAttempt?.status !== 'failed' ? record?.latestAttempt : null,
    record?.lastComplete,
    record?.lastVerifiedCandidate,
  ]
  let result = null
  for (const selected of candidates) {
    if (!selected) continue
    const coverage = priceCoverage(selected.rows, codes)
    if (
      coverage.valuationComplete &&
      (!maxAsOf || coverage.asOf <= maxAsOf) &&
      (!result || coverage.asOf > result.asOf)
    )
      result = { ...selected, ...coverage }
  }
  return result
}
