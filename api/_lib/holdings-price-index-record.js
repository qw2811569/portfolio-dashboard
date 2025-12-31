// @ts-check
/**
 * HPI v1 record builder — the pure function of decision
 * docs/decisions/2026-09-09-holdings-price-index.md §1.2 / §3.2 / §3.3 / §3.4 (PR-HPI-3b).
 *
 * `build(envelope) → { kind: 'candidate' | 'rejected', inputHash, recordHash, payload }`, or it throws
 * `EnvelopeInvalidError` (builder abort, reason `envelope_invalid`, no record). It reads nothing but the
 * envelope: no clock, no store, no ambient portfolio id. Every numeric step is a BigInt rational; the
 * only roundings are the declared output scales (half-even, §3.3), and `indexLevel` rounding to zero
 * is the `index_underflow` rejection, never a zero candidate.
 *
 * The four golden fixtures under tests/fixtures/hpi/ (produced by the non-implementer's oracle, §8)
 * are the byte oracle of this file: seed, link, the 30-day chain and the half-even tie must reproduce
 * `inputHash`, `payload` and `recordHash` exactly.
 */
import { hashRecord, isCalendarDate } from './jcs.js'
import { assertInstrumentIdentity } from './instrument-identity-certificates.js'
import { QUANTITY_ACTION_DOMAIN, assertCorporateActionEvent, assertQuantityActionCertificate, quantityFactorFor } from './quantity-action-certificates.js'

export const HASH_SCHEMA = 'hpi-envelope-v1'
export const CALC_VERSION = 'hpi-v1'
/** §1.3 exact policy — the only policy `hpi-v1` computes */
export const POLICY = Object.freeze({
  rebalanceTiming: 'previous-close',
  instrumentScope: Object.freeze(['equity', 'etf']),
  dividendTreatment: 'raw-price-drop',
  corporateActionTreatment: 'certified-quantity-factor',
  coveragePolicy: 'all-eligible-or-break',
  indexBase: '1',
  drawdownDefinition: 'max-drawdown-whole-series',
})
export const POLICY_HASH = hashRecord(POLICY)
export const ENVELOPE_INVALID = 'envelope_invalid'
/** §3.4 daily rejection reasons in phase order (the primary reason is the first failing phase) */
export const REJECTION_REASONS = Object.freeze(['holdings_missing', 'evidence_superseded', 'price_snapshot_missing', 'price_snapshot_superseded', 'instrument_identity_uncertified', 'no_eligible_holdings', 'price_evidence_incomplete', 'price_period_mismatch', 'corporate_action_uncertified', 'index_underflow'])
export const INDEX_SCALE = 12
export const RETURN_SCALE = 8

export class EnvelopeInvalidError extends Error {
  /** @param {string} detail */
  constructor(detail) {
    super(`[hpi-record] ${ENVELOPE_INVALID}: ${detail}`)
    this.name = 'EnvelopeInvalidError'
    this.code = ENVELOPE_INVALID
    this.detail = detail
  }
}
const invalid = (detail) => new EnvelopeInvalidError(detail)

// ---------- input grammar (§3.2) ----------

const QTY_RE = /^[1-9][0-9]*$/u
const DECIMAL_INPUT_RE = /^([+-]?)(0|[1-9][0-9]*)(?:\.([0-9]+))?$/u
const CANONICAL_CLOSE_RE = /^(0|[1-9][0-9]*)(\.[0-9]{1,4})?$/u
const SHA256_RE = /^[0-9a-f]{64}$/u
/** `Date#toISOString()` bytes (v26 (a)): the one timestamp grammar for sealedAt and every store timestamp */
const ISO_INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u
export function isIsoInstant(value) {
  if (typeof value !== 'string' || !ISO_INSTANT_RE.test(value)) return false
  const ms = Date.parse(value)
  return Number.isFinite(ms) && new Date(ms).toISOString() === value
}

function exactKeys(value, expected, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid(`${label} must be an object`)
  const keys = Object.keys(value).sort()
  const want = [...expected].sort()
  if (keys.length !== want.length || keys.some((key, index) => key !== want[index])) throw invalid(`${label} keys must be exactly [${want.join(', ')}]`)
}

/** no undefined / NaN / Infinity / numbers / booleans anywhere: the envelope is strings, nulls, arrays and objects */
function assertValueDomain(value, label) {
  if (value === null || typeof value === 'string') return
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertValueDomain(item, `${label}[${index}]`))
    return
  }
  if (typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) assertValueDomain(item, `${label}.${key}`)
    return
  }
  throw invalid(`${label} must be a string, null, array or object (got ${typeof value})`)
}

/**
 * §3.2 price / ratio input canonicalization: strip `+`, strip trailing fraction zeros, `-0 → 0`,
 * no exponent; the canonical form must then be `^(0|[1-9][0-9]*)(\.[0-9]{1,4})?$` and > 0.
 * @param {unknown} raw
 * @param {string} label
 * @returns {string} canonical decimal
 */
export function canonicalClose(raw, label) {
  if (typeof raw !== 'string') throw invalid(`${label} must be a decimal string`)
  const match = DECIMAL_INPUT_RE.exec(raw)
  if (!match) throw invalid(`${label} ${JSON.stringify(raw)} is not a plain decimal`)
  const [, sign, whole, fraction = ''] = match
  const trimmed = fraction.replace(/0+$/u, '')
  const isZero = whole === '0' && trimmed === ''
  if (sign === '-' && !isZero) throw invalid(`${label} ${JSON.stringify(raw)} is negative`)
  const canonical = trimmed ? `${whole}.${trimmed}` : whole
  if (!CANONICAL_CLOSE_RE.test(canonical)) throw invalid(`${label} ${JSON.stringify(raw)} has more than 4 decimal places`)
  if (isZero) throw invalid(`${label} ${JSON.stringify(raw)} must be > 0`)
  return canonical
}

function assertQty(raw, label) {
  if (typeof raw !== 'string' || !QTY_RE.test(raw)) throw invalid(`${label} must be a positive decimal integer string`)
}

function assertDate(raw, label) {
  if (!isCalendarDate(raw)) throw invalid(`${label} must be a real calendar date YYYY-MM-DD`)
}

function assertSha(raw, label) {
  if (typeof raw !== 'string' || !SHA256_RE.test(raw)) throw invalid(`${label} must be sha256 hex`)
}

function assertNonEmptyString(raw, label) {
  if (typeof raw !== 'string' || !raw) throw invalid(`${label} must be a non-empty string`)
}

function assertIsoInstant(raw, label) {
  if (!isIsoInstant(raw)) throw invalid(`${label} must be Date#toISOString() bytes (v26)`)
}

function assertSupersession(value, label) {
  if (value === null) return
  exactKeys(value, ['sourceKey', 'sourceRecordHash', 'supersededSha256'], label)
  assertNonEmptyString(value.sourceKey, `${label}.sourceKey`)
  assertSha(value.sourceRecordHash, `${label}.sourceRecordHash`)
  assertSha(value.supersededSha256, `${label}.supersededSha256`)
}

/**
 * Rows sorted strictly by `code` (bytewise). Duplicates compare CANONICAL values (Codex R2 on
 * PR-HPI-3b: `"199.0000"` and `"+199.0000"` are one close): a canonical-equivalent duplicate
 * dedupes, a canonical-different one is invalid. `inputHash` still hashes the raw envelope bytes.
 */
function assertRows(rows, label, keys, canonicalOf) {
  if (!Array.isArray(rows)) throw invalid(`${label} must be an array`)
  const out = []
  let previous = null
  for (const [index, row] of rows.entries()) {
    exactKeys(row, keys, `${label}[${index}]`)
    const canonical = canonicalOf(row, `${label}[${index}]`)
    if (previous) {
      if (row.code < previous.code) throw invalid(`${label} must be sorted by code (bytewise)`)
      if (row.code === previous.code) {
        if (canonical === previous.canonical) continue // canonical-equivalent duplicate: dedupe
        throw invalid(`${label} has two different rows for code ${row.code}`)
      }
    }
    out.push(row)
    previous = { code: row.code, canonical }
  }
  return out
}

function assertHoldingsSnapshot(value, label) {
  if (value === null) return null
  exactKeys(value, ['economicDate', 'sealedAt', 'sourceKey', 'sourceRecordHash', 'supersession', 'rows'], label)
  assertDate(value.economicDate, `${label}.economicDate`)
  assertIsoInstant(value.sealedAt, `${label}.sealedAt`)
  assertNonEmptyString(value.sourceKey, `${label}.sourceKey`)
  assertSha(value.sourceRecordHash, `${label}.sourceRecordHash`)
  assertSupersession(value.supersession, `${label}.supersession`)
  const rows = assertRows(value.rows, `${label}.rows`, ['code', 'qty'], (row, rowLabel) => {
    assertNonEmptyString(row.code, `${rowLabel}.code`)
    assertQty(row.qty, `${rowLabel}.qty`)
    return row.qty // already canonical (positive integer, no leading zeros)
  })
  return { ...value, rows }
}

function assertPriceSnapshot(value, label) {
  if (value === null) return null
  exactKeys(value, ['marketDate', 'sourceKey', 'sourceRecordHash', 'supersession', 'rows'], label)
  assertDate(value.marketDate, `${label}.marketDate`)
  assertNonEmptyString(value.sourceKey, `${label}.sourceKey`)
  assertSha(value.sourceRecordHash, `${label}.sourceRecordHash`)
  assertSupersession(value.supersession, `${label}.supersession`)
  const rows = assertRows(value.rows, `${label}.rows`, ['code', 'close'], (row, rowLabel) => {
    assertNonEmptyString(row.code, `${rowLabel}.code`)
    return canonicalClose(row.close, `${rowLabel}.close`)
  })
  return { ...value, rows }
}

/** a sorted, tuple-unique list validated row by row with a §2.4 exact grammar (v23: grammar failure = envelope_invalid) */
function assertTupleList(list, label, tupleOf, validate) {
  if (!Array.isArray(list)) throw invalid(`${label} must be an array`)
  const out = []
  let previousTuple = null
  let previousRow = null
  for (const [index, row] of list.entries()) {
    try {
      validate(row)
    } catch (error) {
      throw invalid(`${label}[${index}]: ${error instanceof Error ? error.message : String(error)}`)
    }
    const tuple = tupleOf(row).join(' ')
    if (previousTuple !== null) {
      if (tuple < previousTuple) throw invalid(`${label} must be sorted by its id tuple`)
      if (tuple === previousTuple) {
        if (hashRecord(row) === hashRecord(previousRow)) continue
        throw invalid(`${label} has two different rows for the same id tuple ${JSON.stringify(tupleOf(row))}`)
      }
    }
    out.push(row)
    previousTuple = tuple
    previousRow = row
  }
  return out
}

function assertPredecessor(value) {
  if (value === null) return null
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('predecessor must be null or an object')
  if (value.kind === 'candidate') {
    exactKeys(value, ['kind', 'observationDate', 'seriesId', 'recordHash', 'indexLevel', 'policyHash', 'calcVersion'], 'predecessor')
    assertDate(value.observationDate, 'predecessor.observationDate')
    if (typeof value.seriesId !== 'string' || !/^[0-9a-f]{16}$/u.test(value.seriesId)) throw invalid('predecessor.seriesId must be 16 hex chars')
    assertSha(value.recordHash, 'predecessor.recordHash')
    if (typeof value.indexLevel !== 'string' || !/^(0|[1-9][0-9]*)\.[0-9]{12}$/u.test(value.indexLevel) || /^0\.0{12}$/u.test(value.indexLevel)) throw invalid('predecessor.indexLevel must be a 12-decimal string > 0')
    assertSha(value.policyHash, 'predecessor.policyHash')
    assertNonEmptyString(value.calcVersion, 'predecessor.calcVersion')
    return value
  }
  if (value.kind === 'rejected') {
    exactKeys(value, ['kind', 'observationDate', 'recordHash', 'reason'], 'predecessor')
    assertDate(value.observationDate, 'predecessor.observationDate')
    assertSha(value.recordHash, 'predecessor.recordHash')
    if (!REJECTION_REASONS.includes(value.reason)) throw invalid(`predecessor.reason must be one of ${REJECTION_REASONS.join(' | ')}`)
    return value
  }
  throw invalid('predecessor.kind must be candidate | rejected')
}

/**
 * Validate the whole envelope (§3.2, exact and recursive) and return its canonical working view.
 * @param {unknown} envelope
 */
export function assertEnvelope(envelope) {
  assertValueDomain(envelope, 'envelope')
  exactKeys(envelope, ['hashSchema', 'calcVersion', 'portfolioId', 'observationDate', 'policy', 'predecessor', 'holdings', 'prices', 'instrumentIdentities', 'corporateActions', 'coverageCertificates'], 'envelope')
  const e = /** @type {any} */ (envelope)
  if (e.hashSchema !== HASH_SCHEMA) throw invalid(`hashSchema must be ${HASH_SCHEMA}`)
  if (e.calcVersion !== CALC_VERSION) throw invalid(`calcVersion must be ${CALC_VERSION}`)
  assertNonEmptyString(e.portfolioId, 'portfolioId')
  if (e.portfolioId.includes('/') || e.portfolioId.includes('..')) throw invalid('portfolioId must not contain / or ..')
  assertDate(e.observationDate, 'observationDate')
  if (hashRecord(e.policy) !== POLICY_HASH) throw invalid('policy must be the §1.3 exact policy of hpi-v1')
  const predecessor = assertPredecessor(e.predecessor)
  exactKeys(e.holdings, ['previous', 'current'], 'holdings')
  exactKeys(e.prices, ['previous', 'current'], 'prices')
  const holdings = { previous: assertHoldingsSnapshot(e.holdings.previous, 'holdings.previous'), current: assertHoldingsSnapshot(e.holdings.current, 'holdings.current') }
  const prices = { previous: assertPriceSnapshot(e.prices.previous, 'prices.previous'), current: assertPriceSnapshot(e.prices.current, 'prices.current') }
  // §2.1 / §2.2 supersession hash binding is a whole-envelope gate (Codex R4 on PR-HPI-3b): a
  // supersession that does not name the snapshot it supersedes is a malformed envelope whatever phase
  // 0 would otherwise report first
  for (const [label, snapshot] of [['holdings.previous', holdings.previous], ['holdings.current', holdings.current], ['prices.previous', prices.previous], ['prices.current', prices.current]]) {
    if (snapshot?.supersession && snapshot.supersession.supersededSha256 !== snapshot.sourceRecordHash) throw invalid(`${label}.supersession.supersededSha256 must equal ${label}.sourceRecordHash`)
  }
  const identities = assertTupleList(e.instrumentIdentities, 'instrumentIdentities', (row) => [row.code, row.market], assertInstrumentIdentity)
  const actions = assertTupleList(e.corporateActions, 'corporateActions', (row) => [row.effectiveDate, row.code, row.family, row.eventId], assertCorporateActionEvent)
  const certificates = assertTupleList(e.coverageCertificates, 'coverageCertificates', (row) => [row.domain, row.code, row.market, row.periodStart, row.periodEnd], assertQuantityActionCertificate)
  // §3.2 v24 referential invariant: every action / certificate row names a certified (code, market)
  const identityTuples = new Set(identities.map((row) => `${row.code} ${row.market}`))
  for (const [index, row] of actions.entries()) if (!identityTuples.has(`${row.code} ${row.market}`)) throw invalid(`corporateActions[${index}] names (${row.code}, ${row.market}) which has no instrumentIdentities row`)
  for (const [index, row] of certificates.entries()) if (!identityTuples.has(`${row.code} ${row.market}`)) throw invalid(`coverageCertificates[${index}] names (${row.code}, ${row.market}) which has no instrumentIdentities row`)
  // §3.2 v25 provenance uniqueness: one raw source row backs at most one event — a replayed event with a
  // fresh discriminator would multiply the factor (Codex R4 on PR-HPI-3b)
  const sourceOwner = new Map()
  for (const [index, row] of actions.entries()) {
    for (const source of row.sources) {
      const owner = sourceOwner.get(source.sourceRecordHash)
      if (owner !== undefined && owner !== row.eventId) throw invalid(`corporateActions[${index}] (${row.eventId}) reuses raw source ${source.sourceRecordHash} already backing ${owner}`)
      sourceOwner.set(source.sourceRecordHash, row.eventId)
    }
  }
  // mode invariants (§1.2)
  const link = predecessor !== null && predecessor.kind === 'candidate'
  if (link) {
    if (predecessor.policyHash !== POLICY_HASH || predecessor.calcVersion !== CALC_VERSION) throw invalid('a candidate predecessor must carry this policyHash and calcVersion')
    if (holdings.previous === null || prices.previous === null) throw invalid('link mode requires holdings.previous and prices.previous')
    if (predecessor.observationDate !== prices.previous.marketDate || predecessor.observationDate !== holdings.previous.economicDate) throw invalid('link mode requires predecessor.observationDate === prices.previous.marketDate === holdings.previous.economicDate')
  } else {
    if (holdings.previous !== null || prices.previous !== null) throw invalid('seed mode requires holdings.previous and prices.previous to be null')
    if (actions.length !== 0) throw invalid('seed mode requires corporateActions to be empty')
  }
  return { mode: link ? 'link' : 'seed', predecessor, holdings, prices, identities, actions, certificates, observationDate: e.observationDate, portfolioId: e.portfolioId }
}

// ---------- record shape (§3.3 output grammar; shared with the store, PR-HPI-3c) ----------

const INDEX_LEVEL_RE = /^(0|[1-9][0-9]*)\.[0-9]{12}$/u
const RETURN_PCT_RE = /^-?(0|[1-9][0-9]*)\.[0-9]{8}$/u
const INTEGER_RE = /^[1-9][0-9]*$/u
const FIXED4_RE = /^(0|[1-9][0-9]*)\.[0-9]{4}$/u
const SERIES_ID_RE = /^[0-9a-f]{16}$/u
export const EXCLUDED_REASONS = Object.freeze(['not-eligible', 'identity-uncertified', 'price-missing', 'action-uncertified'])
export const RECORD_KINDS = Object.freeze(['candidate', 'rejected'])

function assertSortedByCode(rows, label) {
  for (let index = 1; index < rows.length; index += 1) if (!(rows[index - 1].code < rows[index].code)) throw invalid(`${label} must be sorted by code and unique`)
}

function assertCoverageShape(value, label) {
  exactKeys(value, ['heldCount', 'eligibleCount', 'pricedCount', 'excludedCount', 'excluded'], label)
  for (const key of ['heldCount', 'eligibleCount', 'pricedCount', 'excludedCount']) if (!Number.isInteger(value[key]) || value[key] < 0) throw invalid(`${label}.${key} must be a non-negative integer`)
  if (!Array.isArray(value.excluded)) throw invalid(`${label}.excluded must be an array`)
  if (value.excluded.length !== value.excludedCount) throw invalid(`${label}.excludedCount must equal excluded.length`)
  if (value.eligibleCount > value.heldCount || value.pricedCount > value.eligibleCount) throw invalid(`${label} counts must satisfy priced ≤ eligible ≤ held`)
  value.excluded.forEach((row, index) => {
    exactKeys(row, ['code', 'instrumentType', 'reason'], `${label}.excluded[${index}]`)
    assertNonEmptyString(row.code, `${label}.excluded[${index}].code`)
    if (row.instrumentType !== null && typeof row.instrumentType !== 'string') throw invalid(`${label}.excluded[${index}].instrumentType must be null or a string`)
    if (!EXCLUDED_REASONS.includes(row.reason)) throw invalid(`${label}.excluded[${index}].reason must be one of ${EXCLUDED_REASONS.join(' | ')}`)
  })
  assertSortedByCode(value.excluded, `${label}.excluded`)
}

/**
 * The exact outer + inner shape of a sealed record (§3.3): what `build` emits and what the store
 * accepts on write and on read. `recordHash` is recomputed; a candidate / rejected payload must have
 * exactly its keys and byte grammars. Throws EnvelopeInvalidError-shaped errors (code `envelope_invalid`).
 * @param {unknown} record
 */
export function assertRecordShape(record) {
  exactKeys(record, ['kind', 'inputHash', 'recordHash', 'payload'], 'record')
  const r = /** @type {any} */ (record)
  if (!RECORD_KINDS.includes(r.kind)) throw invalid('record.kind must be candidate | rejected')
  assertSha(r.inputHash, 'record.inputHash')
  const expected = hashRecord({ kind: r.kind, inputHash: r.inputHash, payload: r.payload })
  if (r.recordHash !== expected) throw invalid(`record.recordHash ${r.recordHash} is not sha256(JCS({kind, inputHash, payload})) ${expected}`)
  const p = r.payload
  if (r.kind === 'rejected') {
    exactKeys(p, ['observationDate', 'reason', 'codeDetails', 'globalDetail', 'coverage'], 'record.payload')
    assertDate(p.observationDate, 'record.payload.observationDate')
    if (!REJECTION_REASONS.includes(p.reason)) throw invalid(`record.payload.reason must be one of ${REJECTION_REASONS.join(' | ')}`)
    if (!Array.isArray(p.codeDetails)) throw invalid('record.payload.codeDetails must be an array')
    p.codeDetails.forEach((row, index) => {
      exactKeys(row, ['code', 'reason'], `record.payload.codeDetails[${index}]`)
      assertNonEmptyString(row.code, `record.payload.codeDetails[${index}].code`)
      if (row.reason !== p.reason) throw invalid(`record.payload.codeDetails[${index}].reason must be the primary reason`)
    })
    assertSortedByCode(p.codeDetails, 'record.payload.codeDetails')
    if (p.globalDetail !== null && (typeof p.globalDetail !== 'string' || !p.globalDetail)) throw invalid('record.payload.globalDetail must be null or a non-empty string')
    assertCoverageShape(p.coverage, 'record.payload.coverage')
    return record
  }
  exactKeys(p, ['seriesId', 'policyHash', 'calcVersion', 'observationDate', 'previousDate', 'linked', 'indexLevel', 'dailyReturnPct', 'weights', 'coverage'], 'record.payload')
  if (typeof p.seriesId !== 'string' || !SERIES_ID_RE.test(p.seriesId)) throw invalid('record.payload.seriesId must be 16 hex chars')
  if (p.policyHash !== POLICY_HASH) throw invalid('record.payload.policyHash must be the hpi-v1 policy hash')
  if (p.calcVersion !== CALC_VERSION) throw invalid(`record.payload.calcVersion must be ${CALC_VERSION}`)
  assertDate(p.observationDate, 'record.payload.observationDate')
  if (typeof p.linked !== 'boolean') throw invalid('record.payload.linked must be a boolean')
  if (typeof p.indexLevel !== 'string' || !INDEX_LEVEL_RE.test(p.indexLevel) || /^0\.0{12}$/u.test(p.indexLevel)) throw invalid('record.payload.indexLevel must be a 12-decimal string > 0')
  if (!Array.isArray(p.weights)) throw invalid('record.payload.weights must be an array')
  if (p.linked) {
    assertDate(p.previousDate, 'record.payload.previousDate')
    if (!(p.previousDate < p.observationDate)) throw invalid('record.payload.previousDate must precede observationDate')
    if (typeof p.dailyReturnPct !== 'string' || !RETURN_PCT_RE.test(p.dailyReturnPct) || /^-0\.0{8}$/u.test(p.dailyReturnPct)) throw invalid('record.payload.dailyReturnPct must be an 8-decimal string (negative zero normalized)')
    if (p.weights.length === 0) throw invalid('a linked record has at least one weight')
    p.weights.forEach((row, index) => {
      const label = `record.payload.weights[${index}]`
      exactKeys(row, ['code', 'qty', 'numerator', 'denominator', 'prevClose', 'close'], label)
      assertNonEmptyString(row.code, `${label}.code`)
      for (const key of ['qty', 'numerator', 'denominator']) if (typeof row[key] !== 'string' || !INTEGER_RE.test(row[key])) throw invalid(`${label}.${key} must be a positive integer string`)
      if (gcd(BigInt(row.numerator), BigInt(row.denominator)) !== 1n) throw invalid(`${label} factor must be gcd-reduced`)
      for (const key of ['prevClose', 'close']) if (typeof row[key] !== 'string' || !FIXED4_RE.test(row[key]) || /^0\.0{4}$/u.test(row[key])) throw invalid(`${label}.${key} must be a 4-decimal string > 0`)
    })
    assertSortedByCode(p.weights, 'record.payload.weights')
  } else {
    if (p.previousDate !== null || p.dailyReturnPct !== null || p.weights.length !== 0 || p.indexLevel !== `1.${'0'.repeat(INDEX_SCALE)}`) throw invalid('a seed record has previousDate null, dailyReturnPct null, no weights and indexLevel 1.000000000000')
  }
  assertCoverageShape(p.coverage, 'record.payload.coverage')
  return record
}

// ---------- rational arithmetic and half-even rounding (§3.3) ----------

/** @typedef {{ numerator: bigint, denominator: bigint }} Rational */

function gcd(a, b) {
  let x = a < 0n ? -a : a
  let y = b < 0n ? -b : b
  while (y !== 0n) [x, y] = [y, x % y]
  return x
}
/** @returns {Rational} */
function rational(numerator, denominator = 1n) {
  if (denominator === 0n) throw new Error('[hpi-record] zero denominator')
  const sign = denominator < 0n ? -1n : 1n
  const g = gcd(numerator, denominator) || 1n
  return { numerator: (numerator / g) * sign, denominator: (denominator < 0n ? -denominator : denominator) / g }
}
const add = (a, b) => rational(a.numerator * b.denominator + b.numerator * a.denominator, a.denominator * b.denominator)
const multiply = (a, b) => rational(a.numerator * b.numerator, a.denominator * b.denominator)
const divide = (a, b) => rational(a.numerator * b.denominator, a.denominator * b.numerator)
const ONE = rational(1n)

/** a canonical decimal string → exact rational */
export function decimalRational(text) {
  const [whole, fraction = ''] = text.split('.')
  const scale = 10n ** BigInt(fraction.length)
  return rational(BigInt(whole) * scale + BigInt(fraction || '0'), scale)
}

/**
 * Half-even rounding of a rational to `scale` decimals as a string; a rounded negative zero
 * normalizes to the positive zero bytes.
 * @param {Rational} value
 * @param {number} scale
 */
export function roundHalfEven(value, scale) {
  const negative = value.numerator < 0n
  const scaled = (negative ? -value.numerator : value.numerator) * 10n ** BigInt(scale)
  let quotient = scaled / value.denominator
  const remainder = scaled % value.denominator
  const twice = remainder * 2n
  if (twice > value.denominator || (twice === value.denominator && quotient % 2n === 1n)) quotient += 1n
  const digits = quotient.toString().padStart(scale + 1, '0')
  const integer = digits.slice(0, digits.length - scale)
  const fraction = scale === 0 ? '' : `.${digits.slice(digits.length - scale)}`
  return `${negative && quotient !== 0n ? '-' : ''}${integer}${fraction}`
}

/** pad a canonical close (at most 4 decimals) to the 4-decimal output byte grammar */
function fixed4(canonical) {
  const [whole, fraction = ''] = canonical.split('.')
  return `${whole}.${fraction.padEnd(4, '0')}`
}

// ---------- phases (§1.2) ----------

function seal(inputHash, kind, payload) {
  return { kind, inputHash, recordHash: hashRecord({ kind, inputHash, payload }), payload }
}

const byCode = (a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)

function coverageOf({ held, identityOf, eligibleCodes, pricedCodes, excludedReasons }) {
  const excluded = []
  for (const row of held) {
    const reason = excludedReasons.get(row.code)
    if (!reason) continue
    excluded.push({ code: row.code, instrumentType: identityOf.get(row.code)?.instrumentType ?? null, reason })
  }
  excluded.sort(byCode)
  return { heldCount: held.length, eligibleCount: eligibleCodes.length, pricedCount: pricedCodes.length, excludedCount: excluded.length, excluded }
}

/** a FRESH empty coverage per rejection: `build` must never hand two callers the same nested array (Codex R2) */
const emptyCoverage = () => ({ heldCount: 0, eligibleCount: 0, pricedCount: 0, excludedCount: 0, excluded: [] })

/**
 * Build the record of one observation.
 * @param {unknown} envelope
 * @returns {{ kind: 'candidate' | 'rejected', inputHash: string, recordHash: string, payload: any }}
 */
export function build(envelope) {
  const view = assertEnvelope(envelope)
  const inputHash = hashRecord(envelope)
  const { observationDate, predecessor, holdings, prices, mode } = view
  const rejected = (reason, coverage, codeDetails = [], globalDetail = null) =>
    seal(inputHash, 'rejected', { observationDate, reason, codeDetails: [...codeDetails].sort(byCode), globalDetail, coverage })

  // phase 0
  if (holdings.current === null) return rejected('holdings_missing', emptyCoverage())
  if (holdings.current.supersession !== null) return rejected('evidence_superseded', emptyCoverage(), [], `superseded by ${holdings.current.supersession.sourceKey}`)
  if (prices.current === null) return rejected('price_snapshot_missing', emptyCoverage())
  if (prices.current.supersession !== null) return rejected('price_snapshot_superseded', emptyCoverage(), [], `superseded by ${prices.current.supersession.sourceKey}`)

  // identities: exactly one certified identity per held code (the union of both holdings in link mode)
  const identityOf = new Map()
  const ambiguous = new Set()
  for (const identity of view.identities) {
    if (identityOf.has(identity.code)) ambiguous.add(identity.code)
    identityOf.set(identity.code, identity)
  }
  for (const code of ambiguous) identityOf.delete(code) // a composite identity is not certified: no type is reported for it
  const previousRows = mode === 'link' ? /** @type {any} */ (holdings.previous).rows : null
  const held = mode === 'link' ? previousRows : holdings.current.rows
  // the identity gate's subject is H_{t−1} ∪ H_t (link) / H_t (seed); its coverage is reported over that same set (§3.3 v24)
  const unionRows = new Map()
  for (const rows of mode === 'link' ? [previousRows, holdings.current.rows] : [holdings.current.rows]) for (const row of rows) if (!unionRows.has(row.code)) unionRows.set(row.code, row)
  const excludedReasons = new Map()
  const uncertified = []
  for (const code of [...unionRows.keys()].sort()) {
    if (!identityOf.has(code)) uncertified.push({ code, reason: 'instrument_identity_uncertified' })
  }
  if (uncertified.length > 0) {
    for (const { code } of uncertified) excludedReasons.set(code, 'identity-uncertified')
    const heldUnion = [...unionRows.keys()].sort().map((code) => unionRows.get(code))
    return rejected('instrument_identity_uncertified', coverageOf({ held: heldUnion, identityOf, eligibleCodes: [], pricedCodes: [], excludedReasons }), uncertified)
  }
  const eligibleCodes = []
  for (const row of held) {
    if (POLICY.instrumentScope.includes(identityOf.get(row.code).instrumentType)) eligibleCodes.push(row.code)
    else excludedReasons.set(row.code, 'not-eligible')
  }
  if (eligibleCodes.length === 0) return rejected('no_eligible_holdings', coverageOf({ held, identityOf, eligibleCodes, pricedCodes: [], excludedReasons }))

  // prices
  const currentClose = new Map(prices.current.rows.map((row) => [row.code, canonicalClose(row.close, 'close')]))
  const previousClose = mode === 'link' ? new Map(/** @type {any} */ (prices.previous).rows.map((row) => [row.code, canonicalClose(row.close, 'close')])) : new Map()
  const missing = []
  const pricedCodes = []
  for (const code of eligibleCodes) {
    const ok = currentClose.has(code) && (mode === 'seed' || previousClose.has(code))
    if (ok) pricedCodes.push(code)
    else missing.push({ code, reason: 'price_evidence_incomplete' })
  }
  if (missing.length > 0) {
    for (const { code } of missing) excludedReasons.set(code, 'price-missing')
    return rejected('price_evidence_incomplete', coverageOf({ held, identityOf, eligibleCodes, pricedCodes, excludedReasons }), missing)
  }
  if (prices.current.marketDate !== observationDate) {
    return rejected('price_period_mismatch', coverageOf({ held, identityOf, eligibleCodes, pricedCodes, excludedReasons }), [], `prices.current.marketDate ${prices.current.marketDate} is not observationDate ${observationDate}`)
  }

  if (mode === 'seed') {
    const payload = {
      seriesId: hashRecord({ portfolioId: view.portfolioId, policyHash: POLICY_HASH, calcVersion: CALC_VERSION, firstObservationDate: observationDate }).slice(0, 16),
      policyHash: POLICY_HASH,
      calcVersion: CALC_VERSION,
      observationDate,
      previousDate: null,
      linked: false,
      indexLevel: `1.${'0'.repeat(INDEX_SCALE)}`,
      dailyReturnPct: null,
      weights: [],
      coverage: coverageOf({ held, identityOf, eligibleCodes, pricedCodes, excludedReasons }),
    }
    return seal(inputHash, 'candidate', payload)
  }

  // corporate actions: a complete certificate covering [prevDate, observationDate] per eligible code
  const prevDate = /** @type {any} */ (predecessor).observationDate
  const uncovered = []
  for (const code of eligibleCodes) {
    const market = identityOf.get(code).market
    const covered = view.certificates.some((row) => row.domain === QUANTITY_ACTION_DOMAIN && row.code === code && row.market === market && row.periodStart <= prevDate && row.periodEnd >= observationDate && row.status === 'complete')
    if (!covered) uncovered.push({ code, reason: 'corporate_action_uncertified' })
  }
  if (uncovered.length > 0) {
    for (const { code } of uncovered) excludedReasons.set(code, 'action-uncertified')
    return rejected('corporate_action_uncertified', coverageOf({ held, identityOf, eligibleCodes, pricedCodes, excludedReasons }), uncovered)
  }

  // compute (§1.2 link step 6)
  let previousValue = rational(0n)
  let currentValue = rational(0n)
  const weights = []
  for (const row of held) {
    if (!eligibleCodes.includes(row.code)) continue
    // the v24 referential invariant plus the composite-identity rule already bind every action to the one
    // certified (code, market): a second market for this code makes the identity uncertified before any factor
    const factorText = quantityFactorFor(view.actions, { code: row.code, prevDate, observationDate })
    const factor = rational(BigInt(factorText.numerator), BigInt(factorText.denominator))
    const qty = rational(BigInt(row.qty))
    const prevCanonical = /** @type {string} */ (previousClose.get(row.code))
    const closeCanonical = /** @type {string} */ (currentClose.get(row.code))
    previousValue = add(previousValue, multiply(qty, decimalRational(prevCanonical)))
    currentValue = add(currentValue, multiply(multiply(qty, factor), decimalRational(closeCanonical)))
    weights.push({ code: row.code, qty: row.qty, numerator: factor.numerator.toString(10), denominator: factor.denominator.toString(10), prevClose: fixed4(prevCanonical), close: fixed4(closeCanonical) })
  }
  const dailyReturn = add(divide(currentValue, previousValue), rational(-1n))
  const exactIndex = multiply(decimalRational(/** @type {any} */ (predecessor).indexLevel), add(ONE, dailyReturn))
  const indexLevel = roundHalfEven(exactIndex, INDEX_SCALE)
  const coverage = coverageOf({ held, identityOf, eligibleCodes, pricedCodes, excludedReasons })
  if (/^0\.0+$/u.test(indexLevel)) return rejected('index_underflow', coverage)
  const payload = {
    seriesId: /** @type {any} */ (predecessor).seriesId,
    policyHash: POLICY_HASH,
    calcVersion: CALC_VERSION,
    observationDate,
    previousDate: prevDate,
    linked: true,
    indexLevel,
    dailyReturnPct: roundHalfEven(multiply(dailyReturn, rational(100n)), RETURN_SCALE),
    weights,
    coverage,
  }
  return seal(inputHash, 'candidate', payload)
}
