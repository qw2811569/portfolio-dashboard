// @ts-check
/**
 * HPI v1 record builder (PR-HPI-3b): the four golden fixtures are the byte oracle (34 records, every
 * inputHash / payload / recordHash exact); then every §3.4 rejection reason in phase order, the §3.2
 * input grammar with positives and negatives, the mode invariants, half-even ties of both parities,
 * `-0` normalization and `index_underflow`.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { hashRecord } from '../../../api/_lib/jcs.js'
import { CALC_VERSION, EnvelopeInvalidError, HASH_SCHEMA, POLICY, POLICY_HASH, REJECTION_REASONS, build, canonicalClose, decimalRational, roundHalfEven } from '../../../api/_lib/holdings-price-index-record.js'

const fixture = (name) => JSON.parse(readFileSync(path.join(process.cwd(), 'tests/fixtures/hpi', `${name}.json`), 'utf8'))
const clone = (value) => JSON.parse(JSON.stringify(value))
const seedFixture = fixture('golden-seed-v1')
const linkFixture = fixture('golden-link-v1')
const chain = fixture('golden-chain-30d-v1')

/** a mutated copy of the golden link envelope (t=1): `edit(envelope)` mutates in place */
const linkEnvelope = (edit = () => {}) => {
  const envelope = clone(linkFixture.envelope)
  edit(envelope)
  return envelope
}
const seedEnvelope = (edit = () => {}) => {
  const envelope = clone(seedFixture.envelope)
  edit(envelope)
  return envelope
}
const expectInvalid = (envelope, detail) => {
  let caught = null
  try {
    build(envelope)
  } catch (error) {
    caught = error
  }
  expect(caught, 'expected envelope_invalid').toBeInstanceOf(EnvelopeInvalidError)
  expect(caught.code).toBe('envelope_invalid')
  expect(caught.detail).toMatch(detail)
}
const SHA = 'ab'.repeat(32)

describe('holdings-price-index-record · golden fixtures are the byte oracle', () => {
  it('seed, link and tie: inputHash, payload and recordHash exact', () => {
    for (const f of [seedFixture, linkFixture, fixture('golden-tie-v1')]) {
      const record = build(f.envelope)
      expect(record.inputHash).toBe(f.inputHashJcsSha256)
      expect(record.payload).toEqual(f.expectedRecord.payload)
      expect(record).toEqual(f.expectedRecord)
      expect(record.recordHash).toBe(f.expectedRecordHash)
    }
  })

  it('the 30-day chain: every observation exact, day by day, including the split at t=10 and the price drop at t=20', () => {
    expect(chain.observations).toHaveLength(30)
    for (const observation of chain.observations) {
      const record = build(observation.envelope)
      expect(record.inputHash, `t=${observation.t}`).toBe(observation.inputHashJcsSha256)
      expect(record.payload.indexLevel, `t=${observation.t}`).toBe(observation.expectedIndexLevel)
      expect(record.payload.dailyReturnPct, `t=${observation.t}`).toBe(observation.expectedDailyReturnPct)
      expect(record, `t=${observation.t}`).toEqual(observation.expectedRecord)
    }
    const split = build(chain.observations[10].envelope)
    expect(split.payload.weights.find((w) => w.code === '0050')).toMatchObject({ numerator: '2', denominator: '1', qty: '2000' })
    expect(build(chain.observations[20].envelope).payload.dailyReturnPct.startsWith('-')).toBe(true)
  })

  it('the tie fixture rounds half-even to 0.00000000 (not up) and its index to 1.000000000050', () => {
    const tie = fixture('golden-tie-v1')
    const record = build(tie.envelope)
    expect(record.payload.dailyReturnPct).toBe('0.00000000')
    expect(record.payload.indexLevel).toBe('1.000000000050')
    expect(tie.rationalProof.numerator).toBe('1')
    expect(tie.rationalProof.denominator).toBe('200000000')
  })

  it('policy is the §1.3 exact policy and its hash is what every golden record carries', () => {
    expect(POLICY_HASH).toBe(hashRecord(POLICY))
    expect(linkFixture.expectedRecord.payload.policyHash).toBe(POLICY_HASH)
    expect(linkFixture.envelope.hashSchema).toBe(HASH_SCHEMA)
    expect(linkFixture.envelope.calcVersion).toBe(CALC_VERSION)
  })
})

describe('holdings-price-index-record · §3.4 rejection reasons in phase order', () => {
  it('holdings_missing → evidence_superseded → price_snapshot_missing → price_snapshot_superseded (phase 0, coverage all zero)', () => {
    const missing = build(linkEnvelope((e) => { e.holdings.current = null }))
    expect(missing).toMatchObject({ kind: 'rejected', payload: { reason: 'holdings_missing', codeDetails: [], globalDetail: null, coverage: { heldCount: 0, eligibleCount: 0, pricedCount: 0, excludedCount: 0, excluded: [] } } })
    expect(Object.keys(missing.payload).sort()).toEqual(['codeDetails', 'coverage', 'globalDetail', 'observationDate', 'reason'])
    const superseded = build(linkEnvelope((e) => { e.holdings.current.supersession = { sourceKey: 'holdings-evidence/supersessions/x.json', sourceRecordHash: SHA, supersededSha256: e.holdings.current.sourceRecordHash } }))
    expect(superseded.payload).toMatchObject({ reason: 'evidence_superseded', globalDetail: 'superseded by holdings-evidence/supersessions/x.json' })
    expect(build(linkEnvelope((e) => { e.prices.current = null })).payload.reason).toBe('price_snapshot_missing')
    const priceSuperseded = build(linkEnvelope((e) => { e.prices.current.supersession = { sourceKey: 'close-price/supersessions/y.json', sourceRecordHash: SHA, supersededSha256: e.prices.current.sourceRecordHash } }))
    expect(priceSuperseded.payload).toEqual({ observationDate: '2026-06-02', reason: 'price_snapshot_superseded', codeDetails: [], globalDetail: 'superseded by close-price/supersessions/y.json', coverage: { heldCount: 0, eligibleCount: 0, pricedCount: 0, excludedCount: 0, excluded: [] } })
    expect(priceSuperseded.recordHash).toBe(hashRecord({ kind: 'rejected', inputHash: priceSuperseded.inputHash, payload: priceSuperseded.payload }))
    // phase 0 precedence: a missing price snapshot behind a missing holdings snapshot is still holdings_missing
    expect(build(linkEnvelope((e) => { e.holdings.current = null; e.prices.current = null })).payload.reason).toBe('holdings_missing')
  })

  it('a supersession whose supersededSha256 is not the snapshot hash is envelope_invalid — a whole-envelope gate no earlier daily reason can shadow (v25)', () => {
    expectInvalid(linkEnvelope((e) => { e.holdings.current.supersession = { sourceKey: 'k', sourceRecordHash: SHA, supersededSha256: SHA } }), /holdings\.current\.supersession\.supersededSha256 must equal holdings\.current\.sourceRecordHash/u)
    expectInvalid(linkEnvelope((e) => { e.prices.current.supersession = { sourceKey: 'k', sourceRecordHash: SHA, supersededSha256: SHA } }), /prices\.current\.supersession\.supersededSha256 must equal prices\.current\.sourceRecordHash/u)
    // Codex R4: a bad price supersession behind a missing / superseded holdings snapshot is still invalid, not holdings_missing / evidence_superseded
    expectInvalid(linkEnvelope((e) => { e.prices.current.supersession = { sourceKey: 'k', sourceRecordHash: SHA, supersededSha256: SHA }; e.holdings.current = null }), /prices\.current\.supersession\.supersededSha256/u)
    expectInvalid(linkEnvelope((e) => { e.prices.current.supersession = { sourceKey: 'k', sourceRecordHash: SHA, supersededSha256: SHA }; e.holdings.current.supersession = { sourceKey: 'h', sourceRecordHash: SHA, supersededSha256: e.holdings.current.sourceRecordHash } }), /prices\.current\.supersession\.supersededSha256/u)
    // the previous snapshots are bound too
    expectInvalid(linkEnvelope((e) => { e.prices.previous.supersession = { sourceKey: 'k', sourceRecordHash: SHA, supersededSha256: SHA } }), /prices\.previous\.supersession\.supersededSha256/u)
  })

  it('Codex R4 / v25: the same raw source row cannot back two events — a replayed event with a fresh discriminator is envelope_invalid, never a doubled factor', () => {
    const replay = clone(chain.observations[10].envelope)
    const twin = clone(replay.corporateActions[0])
    twin.eventId = twin.eventId.replace(/[0-9a-f]{12}$/u, 'ffffffffffff')
    replay.corporateActions.push(twin)
    replay.corporateActions.sort((a, b) => (a.eventId < b.eventId ? -1 : 1))
    expectInvalid(replay, /corporateActions\[\d\] \(twse:0050:split:2026-06-15:[0-9a-f]{12}\) reuses raw source [0-9a-f]{64} already backing twse:0050:split:2026-06-15:[0-9a-f]{12}/u)
    // two genuinely different events (different raw rows) on the same day still multiply
    const second = clone(chain.observations[10].envelope)
    const other = clone(second.corporateActions[0])
    other.eventId = other.eventId.replace(/[0-9a-f]{12}$/u, 'ffffffffffff')
    other.family = 'stockDividend'
    other.eventId = other.eventId.replace(':split:', ':stockDividend:')
    other.numerator = '11'
    other.denominator = '10'
    other.sources = other.sources.map((source, index) => { const hash = `${index}${'e'.repeat(63)}`; return { sourceKey: `corporate-action-raw/${hash}.json`, sourceRecordHash: hash } })
    second.corporateActions.push(other)
    second.corporateActions.sort((a, b) => (a.effectiveDate !== b.effectiveDate ? (a.effectiveDate < b.effectiveDate ? -1 : 1) : a.code !== b.code ? (a.code < b.code ? -1 : 1) : a.family !== b.family ? (a.family < b.family ? -1 : 1) : a.eventId < b.eventId ? -1 : 1))
    const record = build(second)
    expect(record.kind).toBe('candidate')
    expect(record.payload.weights.find((w) => w.code === '0050')).toMatchObject({ numerator: '11', denominator: '5' }) // 2/1 · 11/10, gcd-reduced
  })

  it('instrument_identity_uncertified: a held code without a certified identity (in H_{t-1} ∪ H_t) lists the code; an ambiguous code (two markets) too', () => {
    const missing = build(linkEnvelope((e) => { e.instrumentIdentities = e.instrumentIdentities.filter((row) => row.code !== '2330'); e.coverageCertificates = e.coverageCertificates.filter((row) => row.code !== '2330') })) // v24: a certificate needs its identity row too
    expect(missing.payload).toMatchObject({ reason: 'instrument_identity_uncertified', codeDetails: [{ code: '2330', reason: 'instrument_identity_uncertified' }] })
    expect(missing.payload.coverage).toMatchObject({ heldCount: 2, eligibleCount: 0, pricedCount: 0, excludedCount: 1, excluded: [{ code: '2330', instrumentType: null, reason: 'identity-uncertified' }] })
    // a code only in H_t (bought today) still needs an identity, and the identity-phase coverage is over the UNION (v24)
    const boughtToday = build(linkEnvelope((e) => { e.holdings.current.rows.push({ code: '2454', qty: '10' }) }))
    expect(boughtToday.payload).toMatchObject({ reason: 'instrument_identity_uncertified', codeDetails: [{ code: '2454', reason: 'instrument_identity_uncertified' }] })
    expect(boughtToday.payload.coverage).toEqual({ heldCount: 3, eligibleCount: 0, pricedCount: 0, excludedCount: 1, excluded: [{ code: '2454', instrumentType: null, reason: 'identity-uncertified' }] })
    // a composite identity (same code, two markets) is not certified and reports NO type (v24)
    const ambiguous = build(linkEnvelope((e) => { e.instrumentIdentities.push({ ...e.instrumentIdentities[1], market: 'tpex' }); e.instrumentIdentities.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : a.market < b.market ? -1 : 1)) }))
    expect(ambiguous.payload).toMatchObject({ reason: 'instrument_identity_uncertified', codeDetails: [{ code: '2330', reason: 'instrument_identity_uncertified' }] })
    expect(ambiguous.payload.coverage).toEqual({ heldCount: 2, eligibleCount: 0, pricedCount: 0, excludedCount: 1, excluded: [{ code: '2330', instrumentType: null, reason: 'identity-uncertified' }] })
  })

  it('no_eligible_holdings: only non-scope instruments held; a warrant next to eligible holdings is excluded as not-eligible and never priced', () => {
    const onlyWarrant = build(linkEnvelope((e) => {
      e.holdings.previous.rows = [{ code: '054530', qty: '5' }]
      e.holdings.current.rows = [{ code: '054530', qty: '5' }]
      e.instrumentIdentities = [{ code: '054530', market: 'twse', instrumentType: 'warrant', sourceKey: 'security-master/identities/054530.json', sourceRecordHash: SHA }]
      e.coverageCertificates = []
    }))
    expect(onlyWarrant.payload).toMatchObject({ reason: 'no_eligible_holdings', coverage: { heldCount: 1, eligibleCount: 0, pricedCount: 0, excludedCount: 1, excluded: [{ code: '054530', instrumentType: 'warrant', reason: 'not-eligible' }] } })
    const withWarrant = build(linkEnvelope((e) => {
      const byCode = (a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0) // bytewise: '0050' < '054530' < '2330'
      e.holdings.previous.rows.push({ code: '054530', qty: '5' })
      e.holdings.previous.rows.sort(byCode)
      e.holdings.current.rows.push({ code: '054530', qty: '5' })
      e.holdings.current.rows.sort(byCode)
      e.instrumentIdentities.push({ code: '054530', market: 'twse', instrumentType: 'warrant', sourceKey: 'security-master/identities/054530.json', sourceRecordHash: SHA })
      e.instrumentIdentities.sort(byCode)
    }))
    expect(withWarrant.kind).toBe('candidate')
    expect(withWarrant.payload.weights.map((w) => w.code)).toEqual(['0050', '2330'])
    expect(withWarrant.payload.coverage).toMatchObject({ heldCount: 3, eligibleCount: 2, pricedCount: 2, excludedCount: 1, excluded: [{ code: '054530', instrumentType: 'warrant', reason: 'not-eligible' }] })
    expect(withWarrant.payload.indexLevel).toBe(linkFixture.expectedRecord.payload.indexLevel) // the warrant does not touch the index
  })

  it('price_evidence_incomplete: an eligible code missing either close (link) or the current close (seed); sold-today still needs p_t', () => {
    const noPrev = build(linkEnvelope((e) => { e.prices.previous.rows = e.prices.previous.rows.filter((row) => row.code !== '2330') }))
    expect(noPrev.payload).toMatchObject({ reason: 'price_evidence_incomplete', codeDetails: [{ code: '2330', reason: 'price_evidence_incomplete' }], coverage: { eligibleCount: 2, pricedCount: 1, excluded: [{ code: '2330', instrumentType: 'equity', reason: 'price-missing' }] } })
    const soldToday = build(linkEnvelope((e) => {
      e.holdings.current.rows = e.holdings.current.rows.filter((row) => row.code !== '2330')
      e.prices.current.rows = e.prices.current.rows.filter((row) => row.code !== '2330')
    }))
    expect(soldToday.payload.reason).toBe('price_evidence_incomplete')
    const soldTodayPriced = build(linkEnvelope((e) => { e.holdings.current.rows = e.holdings.current.rows.filter((row) => row.code !== '2330') }))
    expect(soldTodayPriced.kind).toBe('candidate') // q_{t-1} still weighs, p_t still present
    expect(build(seedEnvelope((e) => { e.prices.current.rows = e.prices.current.rows.filter((row) => row.code !== '0050') })).payload.reason).toBe('price_evidence_incomplete')
  })

  it('price_period_mismatch: prices.current.marketDate is not the observationDate', () => {
    const record = build(linkEnvelope((e) => { e.prices.current.marketDate = '2026-06-03' }))
    expect(record.payload).toMatchObject({ reason: 'price_period_mismatch', codeDetails: [], globalDetail: 'prices.current.marketDate 2026-06-03 is not observationDate 2026-06-02' })
    expect(record.payload.coverage.pricedCount).toBe(2) // what could be counted was counted
  })

  it('corporate_action_uncertified: no complete certificate covering [prevDate, observationDate] for an eligible code', () => {
    const incomplete = build(linkEnvelope((e) => { e.coverageCertificates[1].status = 'incomplete' }))
    expect(incomplete.payload).toMatchObject({ reason: 'corporate_action_uncertified', codeDetails: [{ code: '2330', reason: 'corporate_action_uncertified' }], coverage: { excluded: [{ code: '2330', instrumentType: 'equity', reason: 'action-uncertified' }] } })
    const short = build(linkEnvelope((e) => {
      e.coverageCertificates[0].periodEnd = '2026-06-01' // ends before observationDate 06-02
      for (const source of e.coverageCertificates[0].sources) source.sourceKey = source.sourceKey.replace('2026-06-01_2026-07-31', '2026-06-01_2026-06-01')
    }))
    expect(short.payload).toMatchObject({ reason: 'corporate_action_uncertified', codeDetails: [{ code: '0050', reason: 'corporate_action_uncertified' }] })
    expect(build(linkEnvelope((e) => { e.coverageCertificates = [] })).payload.codeDetails.map((d) => d.code)).toEqual(['0050', '2330'])
    // window boundaries are inclusive on both ends: [prevDate, observationDate] exactly is enough, one day short on either end is not
    const retarget = (certificate, periodStart, periodEnd) => {
      for (const source of certificate.sources) source.sourceKey = source.sourceKey.replace(`${certificate.periodStart}_${certificate.periodEnd}`, `${periodStart}_${periodEnd}`)
      certificate.periodStart = periodStart
      certificate.periodEnd = periodEnd
    }
    expect(build(linkEnvelope((e) => { retarget(e.coverageCertificates[0], '2026-06-01', '2026-06-02'); retarget(e.coverageCertificates[1], '2026-06-01', '2026-06-02') })).kind).toBe('candidate')
    expect(build(linkEnvelope((e) => { retarget(e.coverageCertificates[0], '2026-06-02', '2026-07-31') })).payload).toMatchObject({ reason: 'corporate_action_uncertified', codeDetails: [{ code: '0050', reason: 'corporate_action_uncertified' }] })
  })

  it('index_underflow: a predecessor at 0.000000000001 falling 60% rounds to zero and is rejected, never a zero candidate', () => {
    const record = build(linkEnvelope((e) => {
      e.predecessor.indexLevel = '0.000000000001'
      e.prices.previous.rows = [{ code: '0050', close: '1.0000' }, { code: '2330', close: '1.0000' }]
      e.prices.current.rows = [{ code: '0050', close: '0.4000' }, { code: '2330', close: '0.4000' }]
    }))
    expect(record.payload).toMatchObject({ reason: 'index_underflow', codeDetails: [], globalDetail: null })
    expect(record.payload.coverage).toMatchObject({ heldCount: 2, eligibleCount: 2, pricedCount: 2, excludedCount: 0 })
    expect(REJECTION_REASONS[REJECTION_REASONS.length - 1]).toBe('index_underflow')
  })

  it('a flat day and a tiny negative day both print the positive zero bytes (-0.00000000 normalized)', () => {
    const flat = build(linkEnvelope((e) => { e.prices.current.rows = clone(e.prices.previous.rows) }))
    expect(flat.payload.dailyReturnPct).toBe('0.00000000')
    expect(flat.payload.indexLevel).toBe(linkFixture.envelope.predecessor.indexLevel)
    const tiny = build(linkEnvelope((e) => {
      e.holdings.previous.rows = [{ code: '0050', qty: '1' }, { code: '2330', qty: '1' }]
      e.prices.previous.rows = [{ code: '0050', close: '1.0000' }, { code: '2330', close: '1999999.0001' }]
      e.prices.current.rows = [{ code: '0050', close: '1.0000' }, { code: '2330', close: '1999999.0000' }]
    }))
    expect(tiny.payload.dailyReturnPct).toBe('0.00000000') // -0.000000005 → half-even → -0 → normalized
    expect(tiny.payload.dailyReturnPct.startsWith('-')).toBe(false)
  })
})

describe('holdings-price-index-record · §3.2 input grammar and mode invariants', () => {
  it('canonicalClose: strips +, trailing zeros and -0; refuses exponent, > 4 decimals, zero, negatives, non-strings', () => {
    expect(canonicalClose('+100.5000', 'x')).toBe('100.5')
    expect(canonicalClose('0.0001', 'x')).toBe('0.0001')
    expect(canonicalClose('12', 'x')).toBe('12')
    expect(canonicalClose('12.000', 'x')).toBe('12')
    for (const [raw, why] of [['1e3', /not a plain decimal/u], ['1.00001', /more than 4 decimal places/u], ['0', /must be > 0/u], ['-0', /must be > 0/u], ['0.0000', /must be > 0/u], ['-1', /is negative/u], ['01', /not a plain decimal/u], ['1.', /not a plain decimal/u], ['.5', /not a plain decimal/u], [' 1', /not a plain decimal/u], [1, /must be a decimal string/u]]) {
      expect(() => canonicalClose(raw, 'x'), String(raw)).toThrow(why)
    }
  })

  it('a close with 5 decimals or an exponent, or a qty that is not a positive integer string, is envelope_invalid', () => {
    expectInvalid(linkEnvelope((e) => { e.prices.current.rows[0].close = '199.00001' }), /more than 4 decimal places/u)
    expectInvalid(linkEnvelope((e) => { e.prices.current.rows[0].close = '1.99e2' }), /not a plain decimal/u)
    for (const qty of ['0', '01', '1.5', '-3', '1e3', '', 'abc']) expectInvalid(linkEnvelope((e) => { e.holdings.previous.rows[0].qty = qty }), /qty must be a positive decimal integer string/u)
  })

  it('numbers, booleans, undefined anywhere; extra or missing keys at any level; non-calendar dates', () => {
    expectInvalid(linkEnvelope((e) => { e.holdings.current.rows[0].qty = 2000 }), /must be a string, null, array or object \(got number\)/u)
    expectInvalid(linkEnvelope((e) => { e.extra = 'x' }), /envelope keys must be exactly/u)
    expectInvalid(linkEnvelope((e) => { delete e.coverageCertificates }), /envelope keys must be exactly/u)
    expectInvalid(linkEnvelope((e) => { e.holdings.current.note = 'x' }), /holdings\.current keys must be exactly/u)
    expectInvalid(linkEnvelope((e) => { e.holdings.current.rows[0].extra = 'x' }), /holdings\.current\.rows\[0\] keys must be exactly/u)
    expectInvalid(linkEnvelope((e) => { e.observationDate = '2026-02-30' }), /observationDate must be a real calendar date/u)
    expectInvalid(linkEnvelope((e) => { e.prices.current.marketDate = '20260602' }), /marketDate must be a real calendar date/u)
    expectInvalid(linkEnvelope((e) => { e.hashSchema = 'hpi-envelope-v2' }), /hashSchema must be hpi-envelope-v1/u)
    expectInvalid(linkEnvelope((e) => { e.policy = { ...e.policy, indexBase: '100' } }), /policy must be the §1\.3 exact policy/u)
    expectInvalid(linkEnvelope((e) => { e.portfolioId = 'a/b' }), /portfolioId must not contain/u)
  })

  it('v26 (a): sealedAt is Date#toISOString() bytes — not any non-empty string (Codex R4)', () => {
    for (const sealedAt of ['not-an-instant', '2026-09-11T08:00:00.000+08:00', '2026-02-30T00:00:00.000Z', '2026-09-11T00:00:00Z', '2026-09-11T00:00:00.000000Z', '+010000-01-01T00:00:00.000Z', '']) { // the expanded-year form round-trips but is not the 4-digit-year grammar
      expectInvalid(linkEnvelope((e) => { e.holdings.current.sealedAt = sealedAt }), /holdings\.current\.sealedAt must be Date#toISOString\(\) bytes/u)
      expectInvalid(linkEnvelope((e) => { e.holdings.previous.sealedAt = sealedAt }), /holdings\.previous\.sealedAt must be Date#toISOString\(\) bytes/u)
    }
    expect(build(linkEnvelope((e) => { e.holdings.current.sealedAt = '2026-06-02T09:30:00.000Z' })).kind).toBe('candidate')
  })

  it('Codex R2: duplicates compare CANONICAL values — `199.0000` next to `+199.0000` is one close (payload identical, inputHash over the raw bytes); `199` next to `198` aborts', () => {
    const plus = build(linkEnvelope((e) => { e.prices.current.rows.splice(1, 0, { code: '0050', close: '+199.0000' }) }))
    expect(plus.kind).toBe('candidate')
    expect(plus.payload).toEqual(linkFixture.expectedRecord.payload)
    expect(plus.inputHash).not.toBe(linkFixture.inputHashJcsSha256) // the raw bytes differ, the hash says so
    expectInvalid(linkEnvelope((e) => { e.prices.current.rows.splice(1, 0, { code: '0050', close: '198' }) }), /prices\.current\.rows has two different rows for code 0050/u)
    const qtyDup = build(linkEnvelope((e) => { e.holdings.current.rows.splice(1, 0, { code: '0050', qty: '2000' }) }))
    expect(qtyDup.kind).toBe('candidate') // holdings.current qty is identical → dedupe
    expectInvalid(linkEnvelope((e) => { e.holdings.current.rows.splice(1, 0, { code: '0050', qty: '4001' }) }), /holdings\.current\.rows has two different rows for code 0050/u)
  })

  it('Codex R2: build is pure across calls — mutating a returned rejection\'s nested coverage array does not leak into the next build of the same envelope', () => {
    const envelope = linkEnvelope((e) => { e.holdings.current = null })
    const first = build(envelope)
    first.payload.coverage.excluded.push({ code: 'poison', instrumentType: null, reason: 'not-eligible' })
    const second = build(envelope)
    expect(second.payload.coverage).toEqual({ heldCount: 0, eligibleCount: 0, pricedCount: 0, excludedCount: 0, excluded: [] })
    expect(second.recordHash).toBe(hashRecord({ kind: 'rejected', inputHash: second.inputHash, payload: second.payload }))
    expect(second.inputHash).toBe(first.inputHash)
    expect(second.recordHash).not.toBe(hashRecord({ kind: 'rejected', inputHash: first.inputHash, payload: first.payload })) // the poisoned first is not what the builder emits
  })

  it('Codex R2 / v24: an action or certificate naming a (code, market) with no identity row is envelope_invalid — a twse certificate cannot vouch for a tpex action', () => {
    const cross = clone(chain.observations[10].envelope)
    cross.corporateActions[0].market = 'tpex'
    cross.corporateActions[0].eventId = cross.corporateActions[0].eventId.replace('twse:', 'tpex:')
    expectInvalid(cross, /corporateActions\[0\] names \(0050, tpex\) which has no instrumentIdentities row/u)
    const foreignCertificate = linkEnvelope((e) => {
      e.coverageCertificates[0].market = 'tpex'
      for (const source of e.coverageCertificates[0].sources) source.sourceKey = source.sourceKey.replace('/twse/', '/tpex/')
      e.coverageCertificates.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : a.market < b.market ? -1 : 1))
    })
    expectInvalid(foreignCertificate, /coverageCertificates\[\d\] names \(0050, tpex\) which has no instrumentIdentities row/u)
    // the factor is bound to the certified market even when both identities exist: a tpex identity + tpex action for 0050 leaves the twse holding's factor at 1/1
    const bothMarkets = clone(chain.observations[10].envelope)
    bothMarkets.instrumentIdentities.push({ ...bothMarkets.instrumentIdentities[0], market: 'tpex' })
    bothMarkets.instrumentIdentities.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : a.market < b.market ? -1 : 1))
    bothMarkets.corporateActions[0].market = 'tpex'
    bothMarkets.corporateActions[0].eventId = bothMarkets.corporateActions[0].eventId.replace('twse:', 'tpex:')
    expect(build(bothMarkets).payload).toMatchObject({ reason: 'instrument_identity_uncertified', codeDetails: [{ code: '0050', reason: 'instrument_identity_uncertified' }] }) // composite identity: fail closed before any factor
  })

  it('rows must be sorted by code; identical duplicate rows dedupe, differing duplicates are invalid', () => {
    expectInvalid(linkEnvelope((e) => { e.holdings.current.rows.reverse() }), /holdings\.current\.rows must be sorted by code/u)
    const deduped = build(linkEnvelope((e) => { e.holdings.previous.rows.splice(1, 0, clone(e.holdings.previous.rows[0])) }))
    expect(deduped.kind).toBe('candidate')
    expect(deduped.payload.coverage.heldCount).toBe(2)
    expect(deduped.inputHash).not.toBe(linkFixture.inputHashJcsSha256) // the bytes given are the bytes hashed
    expectInvalid(linkEnvelope((e) => { e.holdings.previous.rows.splice(1, 0, { code: '0050', qty: '1' }) }), /has two different rows for code 0050/u)
    expectInvalid(linkEnvelope((e) => { e.instrumentIdentities.reverse() }), /instrumentIdentities must be sorted by its id tuple/u)
    expectInvalid(linkEnvelope((e) => { e.coverageCertificates.push({ ...clone(e.coverageCertificates[1]), status: 'incomplete' }) }), /coverageCertificates has two different rows for the same id tuple/u)
  })

  it('§2.4 exact grammar failures on identity / event / certificate rows are envelope_invalid (v23)', () => {
    expectInvalid(linkEnvelope((e) => { e.instrumentIdentities[0].instrumentType = 'fund' }), /instrumentIdentities\[0\]: .*instrumentType must be one of/u)
    expectInvalid(linkEnvelope((e) => { e.coverageCertificates[0].sources.pop() }), /coverageCertificates\[0\]: .*complete certificate pins exactly the official and the finmind manifest/u)
    const split = clone(chain.observations[10].envelope)
    split.corporateActions[0].eventId = 'golden-0050-split'
    expectInvalid(split, /corporateActions\[0\]: .*eventId .* does not spell the row's market:code:family:effectiveDate/u)
    const unit = clone(chain.observations[10].envelope)
    unit.corporateActions[0].numerator = '1'
    expectInvalid(unit, /corporateActions\[0\]: .*an event factor of 1\/1 is not an event/u)
  })

  it('mode invariants: seed needs null previous and no actions; link needs previous snapshots whose dates equal the predecessor date and a predecessor with this policy / version', () => {
    expectInvalid(seedEnvelope((e) => { e.holdings.previous = clone(linkFixture.envelope.holdings.previous); e.prices.previous = clone(linkFixture.envelope.prices.previous) }), /seed mode requires holdings\.previous and prices\.previous to be null/u)
    expectInvalid(seedEnvelope((e) => { e.corporateActions = clone(chain.observations[10].envelope.corporateActions) }), /seed mode requires corporateActions to be empty/u)
    expectInvalid(linkEnvelope((e) => { e.holdings.previous = null }), /link mode requires holdings\.previous and prices\.previous/u)
    expectInvalid(linkEnvelope((e) => { e.holdings.previous.economicDate = '2026-05-29' }), /link mode requires predecessor\.observationDate === prices\.previous\.marketDate === holdings\.previous\.economicDate/u)
    expectInvalid(linkEnvelope((e) => { e.predecessor.calcVersion = 'hpi-v2' }), /a candidate predecessor must carry this policyHash and calcVersion/u)
    expectInvalid(linkEnvelope((e) => { e.predecessor.indexLevel = '0.000000000000' }), /predecessor\.indexLevel must be a 12-decimal string > 0/u)
    expectInvalid(linkEnvelope((e) => { e.predecessor.kind = 'tombstone' }), /predecessor\.kind must be candidate \| rejected/u)
  })

  it('a rejected predecessor seeds a new series (seed rules, no edge), and the seriesId is the §1.2 formula', () => {
    const afterRejected = build(seedEnvelope((e) => { e.predecessor = { kind: 'rejected', observationDate: '2026-05-29', recordHash: SHA, reason: 'price_snapshot_missing' } }))
    expect(afterRejected).toMatchObject({ kind: 'candidate', payload: { linked: false, previousDate: null, indexLevel: '1.000000000000', dailyReturnPct: null, weights: [] } })
    expect(afterRejected.payload.seriesId).toBe(hashRecord({ portfolioId: 'golden', policyHash: POLICY_HASH, calcVersion: CALC_VERSION, firstObservationDate: '2026-06-01' }).slice(0, 16))
    expect(afterRejected.payload.seriesId).toBe(seedFixture.expectedRecord.payload.seriesId)
  })

  it('roundHalfEven: exact ties round to the even neighbour on both parities; other values round nearest; scale padding', () => {
    expect(roundHalfEven(decimalRational('0.125'), 2)).toBe('0.12')
    expect(roundHalfEven(decimalRational('0.135'), 2)).toBe('0.14')
    expect(roundHalfEven(decimalRational('2.5'), 0)).toBe('2')
    expect(roundHalfEven(decimalRational('3.5'), 0)).toBe('4')
    expect(roundHalfEven(decimalRational('0.1251'), 2)).toBe('0.13')
    expect(roundHalfEven({ numerator: -1n, denominator: 3n }, 4)).toBe('-0.3333')
    expect(roundHalfEven({ numerator: -1n, denominator: 100000n }, 4)).toBe('0.0000')
    expect(roundHalfEven({ numerator: 5n, denominator: 1n }, 12)).toBe('5.000000000000')
  })

  it('build never mutates its input and the record outer shape is exactly { kind, inputHash, recordHash, payload }', () => {
    const envelope = clone(linkFixture.envelope)
    const frozenBytes = JSON.stringify(envelope)
    const record = build(envelope)
    expect(JSON.stringify(envelope)).toBe(frozenBytes)
    expect(Object.keys(record).sort()).toEqual(['inputHash', 'kind', 'payload', 'recordHash'])
    expect(Object.keys(record.payload).sort()).toEqual(['calcVersion', 'coverage', 'dailyReturnPct', 'indexLevel', 'linked', 'observationDate', 'policyHash', 'previousDate', 'seriesId', 'weights'])
  })
})
