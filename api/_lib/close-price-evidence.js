// @ts-check
// Row evidence is independent of legacy price usability and portfolio completeness.
// No provider rule is approved in QS. A policy argument is a pure-function test
// seam, never environment configuration; QS-R must approve a real rule separately.
import { hashRecord } from './jcs.js'

const OBSERVATION_KEYS = [
  'code',
  'sessionDate',
  'close',
  'provider',
  'basis',
  'rawTimestampIdentity',
  'timestampPrecision',
  'normalizedTimestamp',
  'requestedFrom',
  'requestedTo',
  'requestStartedAt',
  'requestFinishedAt',
  'rowBindingHash',
]
const ACQUISITION_KEYS = [
  'rawTimestampIdentity',
  'timestampPrecision',
  'normalizedTimestamp',
  'requestedFrom',
  'requestedTo',
  'requestStartedAt',
  'requestFinishedAt',
]
const CERTIFICATION_KEYS = [
  'status',
  'reason',
  'policyVersion',
  'providerRuleId',
  'ruleEvidenceRef',
]
const DISABLED_POLICY = Object.freeze({ enabled: false, version: 1, rules: [] })

function exact(value, keys, label) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(value, key))
  ) {
    throw new Error(`[close-price-evidence] invalid ${label} shape`)
  }
}

export function assertCloseEvidence(evidence) {
  exact(evidence, ['schemaVersion', 'rows'], 'evidence')
  if (
    evidence.schemaVersion !== 1 ||
    !evidence.rows ||
    typeof evidence.rows !== 'object' ||
    Array.isArray(evidence.rows)
  ) {
    throw new Error('[close-price-evidence] unsupported evidence schema')
  }
  for (const proof of Object.values(evidence.rows)) {
    exact(proof, ['schemaVersion', 'observation', 'certification'], 'proof')
    if (proof.schemaVersion !== 1)
      throw new Error('[close-price-evidence] unsupported proof schema')
    exact(proof.observation, OBSERVATION_KEYS, 'observation')
    const obs = proof.observation
    for (const key of OBSERVATION_KEYS.filter(
      (key) => !['close', 'rawTimestampIdentity'].includes(key)
    )) {
      if (typeof obs[key] !== 'string' && obs[key] !== null)
        throw new Error(`[close-price-evidence] invalid ${key}`)
    }
    if (typeof obs.close !== 'number' || !Number.isFinite(obs.close))
      throw new Error('[close-price-evidence] invalid close')
    exact(obs.rawTimestampIdentity, ['kind', 'value'], 'raw timestamp')
    if (
      typeof obs.rawTimestampIdentity.kind !== 'string' ||
      (typeof obs.rawTimestampIdentity.value !== 'string' &&
        obs.rawTimestampIdentity.value !== null)
    ) {
      throw new Error('[close-price-evidence] invalid raw timestamp')
    }
    exact(proof.certification, CERTIFICATION_KEYS, 'certification')
    const cert = proof.certification
    if (
      !['verified', 'unverified'].includes(cert.status) ||
      typeof cert.reason !== 'string' ||
      !Number.isInteger(cert.policyVersion) ||
      cert.policyVersion < 1 ||
      [cert.providerRuleId, cert.ruleEvidenceRef].some(
        (value) => value !== null && typeof value !== 'string'
      )
    ) {
      throw new Error('[close-price-evidence] invalid certification')
    }
  }
}

// Explicit canonical projection excludes the hash and certification themselves.
export function closeRowBindingHash(observation) {
  return hashRecord(
    Object.fromEntries(
      OBSERVATION_KEYS.filter((key) => key !== 'rowBindingHash').map((key) => [
        key,
        observation[key],
      ])
    )
  )
}

function rejection(reason) {
  return { status: 'unverified', reason }
}

function validInstant(value) {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value))
  )
}

function rawMatches(obs) {
  const { kind, value } = obs.rawTimestampIdentity || {}
  // Numeric wall-clock epochs retain their exact representation but are not
  // reinterpreted by JS. A future approved numeric rule needs its own decoder.
  if (!['datetime', 'string'].includes(kind) || typeof value !== 'string') return false
  const raw = value.replace(' ', 'T')
  const qualified = /(?:Z|[+-]\d{2}:\d{2})$/.test(raw) ? raw : `${raw}+08:00`
  return validInstant(qualified) && Date.parse(qualified) === Date.parse(obs.normalizedTimestamp)
}

/** @param {any} proof @param {any} row @param {string} code @param {string} sessionDate @param {any} policy */
function evaluate(proof, row, code, sessionDate, policy) {
  if (!proof) return rejection('EVIDENCE_MISSING')
  if (proof.schemaVersion !== 1) return rejection('UNKNOWN_SCHEMA')
  const obs = proof.observation
  if (
    !obs ||
    typeof row?.close !== 'number' ||
    !Number.isFinite(row.close) ||
    row.close <= 0 ||
    typeof obs.close !== 'number' ||
    !Number.isFinite(obs.close) ||
    obs.close <= 0
  )
    return rejection('INVALID_PRICE')
  if (
    obs.code !== code ||
    obs.close !== row.close ||
    obs.sessionDate !== sessionDate ||
    obs.normalizedTimestamp !== row.ts ||
    obs.provider !== 'shioaji' ||
    obs.basis !== 'shioaji-raw'
  )
    return rejection('ROW_MISMATCH')
  try {
    if (closeRowBindingHash(obs) !== obs.rowBindingHash) return rejection('ROW_BINDING_MISMATCH')
  } catch {
    return rejection('ROW_BINDING_MISMATCH')
  }
  if (obs.timestampPrecision === 'date') return rejection('DATE_ONLY')
  if (obs.timestampPrecision !== 'second' && obs.timestampPrecision !== 'subsecond')
    return rejection('UNSUPPORTED_TIMESTAMP')
  if (!validInstant(obs.normalizedTimestamp) || !rawMatches(obs))
    return rejection('RAW_TIMESTAMP_MISMATCH')
  const marketDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(obs.normalizedTimestamp))
  if (marketDate !== sessionDate) return rejection('SESSION_MISMATCH')
  if (
    !validInstant(obs.requestStartedAt) ||
    !validInstant(obs.requestFinishedAt) ||
    Date.parse(obs.requestFinishedAt) < Date.parse(obs.requestStartedAt) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(obs.requestedFrom || '') ||
    !/^\d{4}-\d{2}-\d{2}$/.test(obs.requestedTo || '') ||
    obs.requestedFrom > sessionDate ||
    obs.requestedTo < sessionDate
  )
    return rejection('INVALID_ACQUISITION')
  if (!policy.enabled) return rejection('RULE_DISABLED')
  const cert = proof.certification
  if (cert?.policyVersion !== policy.version) return rejection('UNKNOWN_POLICY')
  const rule = policy.rules.find(
    (candidate) =>
      candidate.id === cert.providerRuleId &&
      candidate.evidenceRef === cert.ruleEvidenceRef &&
      Boolean(candidate.evidenceRef)
  )
  if (!rule) return rejection('UNKNOWN_RULE')
  if (!rule.accepts(obs)) return rejection('NOT_FINAL_SESSION')
  return { status: 'verified', reason: 'APPROVED_RULE' }
}

// Reading may revoke eligibility, but cannot mint a new certification from an
// old unverified observation (even after a future policy upgrade).
export function readCloseEvidence(proof, row, code, sessionDate, policy = DISABLED_POLICY) {
  const outcome = evaluate(proof, row, code, sessionDate, policy)
  if (outcome.status !== 'verified') return outcome
  if (proof.certification?.status !== 'verified') return rejection('STORED_UNVERIFIED')
  return outcome
}

export function buildCloseEvidence(
  code,
  row,
  sessionDate,
  acquisition = null,
  policy = DISABLED_POLICY
) {
  const observation = {
    code,
    sessionDate,
    close: row.close,
    provider: 'shioaji',
    basis: 'shioaji-raw',
    ...Object.fromEntries(ACQUISITION_KEYS.map((key) => [key, acquisition?.[key] ?? null])),
    rawTimestampIdentity: {
      ...(acquisition?.rawTimestampIdentity ?? { kind: 'missing', value: null }),
    },
    rowBindingHash: null,
  }
  observation.rowBindingHash = closeRowBindingHash(observation)
  const rule = policy.enabled ? policy.rules[0] : null
  const proof = {
    schemaVersion: 1,
    observation,
    certification: {
      status: 'unverified',
      reason: 'RULE_DISABLED',
      policyVersion: policy.version,
      providerRuleId: rule?.id ?? null,
      ruleEvidenceRef: rule?.evidenceRef ?? null,
    },
  }
  proof.certification = {
    ...proof.certification,
    ...evaluate(proof, row, code, sessionDate, policy),
  }
  return proof
}

export function snapshotCloseEvidence(snapshot) {
  return {
    schemaVersion: 1,
    rows: Object.fromEntries(
      Object.entries(snapshot.prices).map(([code, row]) => {
        const proof = snapshot.meta.closeEvidence?.rows?.[code] ?? null
        return [code, { proof, eligibility: readCloseEvidence(proof, row, code, snapshot.date) }]
      })
    ),
  }
}
