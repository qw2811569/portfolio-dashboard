// @ts-check
import { describe, expect, it } from 'vitest'
import {
  assertCloseEvidence,
  buildCloseEvidence,
  closeRowBindingHash,
  readCloseEvidence,
} from '../../../api/_lib/close-price-evidence.js'

// An independent fixed oracle for algorithm tests only; no provider approval.
const row = { close: 241.5, ts: '2026-06-18T13:30:00+08:00', exchange: 'TSE' }
const acquisition = {
  rawTimestampIdentity: { kind: 'string', value: '2026-06-18 13:30:00' },
  timestampPrecision: 'second',
  normalizedTimestamp: row.ts,
  requestedFrom: '2026-06-04',
  requestedTo: '2026-06-18',
  requestStartedAt: '2026-06-18T14:00:00+08:00',
  requestFinishedAt: '2026-06-18T14:00:01+08:00',
}
const policy = {
  enabled: true,
  version: 1,
  rules: [
    {
      id: 'fixture-only',
      evidenceRef: 'test:independent-oracle-v1',
      accepts: (obs) =>
        obs.normalizedTimestamp === '2026-06-18T13:30:00+08:00' &&
        Date.parse(obs.requestStartedAt) >= Date.parse('2026-06-18T13:31:00+08:00'),
    },
  ],
}
function proof() {
  return buildCloseEvidence('1503', row, '2026-06-18', acquisition, policy)
}
function read(value, testRow = row, testPolicy = policy) {
  return readCloseEvidence(value, testRow, '1503', '2026-06-18', testPolicy)
}

describe('close evidence policy algorithm (synthetic approval only)', () => {
  it('approves the fixed positive oracle only with an injected rule; production disabled', () => {
    expect(proof().certification).toEqual({
      status: 'verified',
      reason: 'APPROVED_RULE',
      policyVersion: 1,
      providerRuleId: 'fixture-only',
      ruleEvidenceRef: 'test:independent-oracle-v1',
    })
    expect(read(proof())).toEqual({ status: 'verified', reason: 'APPROVED_RULE' })
    expect(readCloseEvidence(proof(), row, '1503', '2026-06-18')).toEqual({
      status: 'unverified',
      reason: 'RULE_DISABLED',
    })
    expect(buildCloseEvidence('1503', row, '2026-06-18', acquisition).certification.status).toBe(
      'unverified'
    )
  })
  it('post-close acquisition cannot certify a 10:00 bar', () => {
    const morning = { ...row, ts: '2026-06-18T10:00:00+08:00' }
    const value = buildCloseEvidence(
      '1503',
      morning,
      '2026-06-18',
      {
        ...acquisition,
        normalizedTimestamp: morning.ts,
        rawTimestampIdentity: { kind: 'string', value: '2026-06-18 10:00:00' },
      },
      policy
    )
    expect(value.certification).toMatchObject({ status: 'unverified', reason: 'NOT_FINAL_SESSION' })
  })
  it.each(['date', 'string'])('rejects date-only %s despite normalized 13:30', (kind) => {
    const value = buildCloseEvidence(
      '1503',
      row,
      '2026-06-18',
      {
        ...acquisition,
        timestampPrecision: 'date',
        rawTimestampIdentity: { kind, value: '2026-06-18' },
      },
      policy
    )
    expect(value.certification).toMatchObject({ status: 'unverified', reason: 'DATE_ONLY' })
  })
  it.each([null, NaN, Infinity, -Infinity, 0, -1, true, '241.5'])(
    'rejects illegal price %s',
    (close) => {
      expect(read(proof(), { ...row, close }).status).toBe('unverified')
    }
  )
  it('rejects swapped codes/prices/proofs and tampered raw or request metadata', () => {
    expect(read(proof(), { ...row, close: 242 }).reason).toBe('ROW_MISMATCH')
    const swapped = proof()
    swapped.observation.code = '2330'
    expect(read(swapped).reason).toBe('ROW_MISMATCH')
    for (const [key, value] of [
      ['timestampPrecision', 'date'],
      ['requestStartedAt', '2026-06-18T10:00:00+08:00'],
    ]) {
      const changed = proof()
      changed.observation[key] = value
      expect(read(changed).reason).toBe('ROW_BINDING_MISMATCH')
    }
    const raw = proof()
    raw.observation.rawTimestampIdentity.value = '2026-06-18 10:00:00'
    raw.observation.rowBindingHash = closeRowBindingHash(raw.observation)
    expect(read(raw).reason).toBe('RAW_TIMESTAMP_MISMATCH')
  })
  it('refuses missing, unknown, disabled, unreferenced policies and old unverified certification', () => {
    expect(read(null).reason).toBe('EVIDENCE_MISSING')
    const unknown = proof()
    unknown.schemaVersion = 999
    expect(read(unknown).reason).toBe('UNKNOWN_SCHEMA')
    const wrong = proof()
    wrong.certification.policyVersion = 999
    expect(read(wrong).reason).toBe('UNKNOWN_POLICY')
    const noRef = proof()
    noRef.certification.ruleEvidenceRef = null
    expect(read(noRef).reason).toBe('UNKNOWN_RULE')
    expect(read(proof(), row, { ...policy, enabled: false }).reason).toBe('RULE_DISABLED')
    const old = proof()
    old.certification.status = 'unverified'
    expect(read(old).reason).toBe('STORED_UNVERIFIED')
  })
  it('session authority is checked even when raw/normalized/row agree and the rule accepts all', () => {
    const acceptAll = { ...policy, rules: [{ ...policy.rules[0], accepts: () => true }] }
    const value = proof()
    value.observation.normalizedTimestamp = '2026-06-17T13:30:00+08:00'
    value.observation.rawTimestampIdentity.value = '2026-06-17 13:30:00'
    value.observation.rowBindingHash = closeRowBindingHash(value.observation)
    expect(
      readCloseEvidence(
        value,
        { ...row, ts: '2026-06-17T13:30:00+08:00' },
        '1503',
        '2026-06-18',
        acceptAll
      )
    ).toEqual({ status: 'unverified', reason: 'SESSION_MISMATCH' })
  })
  it('binds the observation timestamp to the emitted legacy row timestamp', () => {
    const acceptAll = { ...policy, rules: [{ ...policy.rules[0], accepts: () => true }] }
    expect(
      readCloseEvidence(
        proof(),
        { ...row, ts: '2026-06-18T10:00:00+08:00' },
        '1503',
        '2026-06-18',
        acceptAll
      )
    ).toEqual({ status: 'unverified', reason: 'ROW_MISMATCH' })
  })
  it.each([
    ['provider', 'other-provider'],
    ['basis', 'other-basis'],
  ])('refuses a different %s despite a valid recomputed row hash', (key, value) => {
    const changed = proof()
    changed.observation[key] = value
    changed.observation.rowBindingHash = closeRowBindingHash(changed.observation)
    const acceptAll = { ...policy, rules: [{ ...policy.rules[0], accepts: () => true }] }
    expect(readCloseEvidence(changed, row, '1503', '2026-06-18', acceptAll)).toEqual({
      status: 'unverified',
      reason: 'ROW_MISMATCH',
    })
  })
  it('rejects unsupported time, foreign session and invalid acquisition (including midnight range)', () => {
    for (const patch of [
      { timestampPrecision: 'unknown' },
      { sessionDate: '2026-06-17' },
      { requestFinishedAt: '2026-06-18T13:59:59+08:00' },
      { requestedTo: '2026-06-17' },
      { requestStartedAt: 'bad-time' },
    ]) {
      const value = proof()
      Object.assign(value.observation, patch)
      value.observation.rowBindingHash = closeRowBindingHash(value.observation)
      expect(read(value).status).toBe('unverified')
    }
    const overnight = proof()
    overnight.observation.requestFinishedAt = '2026-06-19T00:00:01+08:00'
    overnight.observation.rowBindingHash = closeRowBindingHash(overnight.observation)
    expect(read(overnight).status).toBe('verified') // same session, later real finish
  })
  it('exact structural schema rejects unknown keys and versions', () => {
    expect(() => assertCloseEvidence({ schemaVersion: 1, rows: { 1503: proof() } })).not.toThrow()
    const extra = proof()
    extra.observation.extra = true
    expect(() => assertCloseEvidence({ schemaVersion: 1, rows: { 1503: extra } })).toThrow(/shape/)
    expect(() => assertCloseEvidence({ schemaVersion: 999, rows: {} })).toThrow(/schema/)
  })
})
