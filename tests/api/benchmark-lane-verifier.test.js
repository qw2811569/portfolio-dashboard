import { describe, expect, it } from 'vitest'

import {
  BENCHMARK_VERDICT_MAX_AGE_MS,
  buildBenchmarkVerdict,
  classifyStorageDate,
  evaluateBenchmarkAdmission,
  normalizeBenchmarkVerdict,
  observationForStorageDate,
} from '../../api/_lib/benchmark-lane-verifier.js'
import { mergeBenchmarkSnapshotForWrite } from '../../api/_lib/benchmark-price-return-writer.js'
import {
  buildPriceReturnLaneForTarget,
  normalizeBenchmarkSnapshot,
} from '../../api/_lib/benchmark-snapshots.js'

// 2026-09-24 (Thu): T = 09-23, P = 09-22.
const S = '2026-09-24'
const P = '2026-09-22'
const T = '2026-09-23'
const RAW = [
  { date: P, close: 100 },
  { date: T, close: 102 },
]
const IDENTITY = {
  releaseSha: 'a'.repeat(40),
  calendarFingerprint: null, // A1: null fingerprint is audit-only, never an identity failure
}

function adjusted(date = S) {
  return normalizeBenchmarkSnapshot({
    schemaVersion: 1,
    date,
    basis: 'total-return',
    inputBasis: 'adjusted',
    close: 101,
    prevClose: 100,
    returnPct: 1,
    fetchedAt: '2026-09-23T19:00:00.000Z',
  })
}

function storedWithLane({ rows = RAW, identity = IDENTITY } = {}) {
  const { lane } = buildPriceReturnLaneForTarget({ rows, target: T, previous: P })
  return mergeBenchmarkSnapshotForWrite({
    incoming: adjusted(),
    lane,
    observation: { target: T, previous: P },
    isCurrentDate: true,
    identity,
    attemptAt: '2026-09-23T19:00:00.000Z',
  }).payload
}

const read = (payload, versionToken = '12') => ({ payload, versionToken })

describe('observationForStorageDate · frozen v1 with the current calendar', () => {
  it('ordinary weekday and a holiday cluster', () => {
    expect(observationForStorageDate(S)).toEqual({ previousDate: P, date: T })
    expect(observationForStorageDate('2026-09-30')).toEqual({
      previousDate: '2026-09-24',
      date: '2026-09-29',
    })
  })
  it('past coveredThrough → null', () => {
    expect(observationForStorageDate('2028-01-02')).toBeNull()
  })
})

describe('classifyStorageDate · the v31 G4 order', () => {
  it('verified: exact lane, valid origin, same (P,T), raw re-derives the same hash', () => {
    const r = classifyStorageDate({
      storageDate: S,
      benchmark: read(storedWithLane()),
      raw: { rows: RAW },
    })
    expect(r).toMatchObject({
      verdict: 'verified',
      reason: null,
      observation: { previousDate: P, date: T },
      benchmarkGeneration: '12',
    })
    expect(r.laneHash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('no key → missing_key', () => {
    expect(
      classifyStorageDate({ storageDate: S, benchmark: null, raw: { rows: RAW } })
    ).toMatchObject({
      verdict: 'missing_key',
      benchmarkGeneration: null,
    })
  })

  it('null lane → missing_lane, carrying the writer lastAttempt reason', () => {
    const payload = mergeBenchmarkSnapshotForWrite({
      incoming: adjusted(),
      lane: null,
      laneReason: 'raw_gap',
      observation: { target: T, previous: P },
      isCurrentDate: true,
      identity: IDENTITY,
      attemptAt: '2026-09-23T19:00:00.000Z',
    }).payload
    expect(
      classifyStorageDate({ storageDate: S, benchmark: read(payload), raw: { rows: RAW } })
    ).toMatchObject({
      verdict: 'missing_lane',
      reason: 'raw_gap',
    })
  })

  it('a broken non-null lane is identity_unknown/invalid_lane — never washed to missing_lane', () => {
    const payload = storedWithLane()
    payload.priceReturn = { ...payload.priceReturn, returnPct: 99 }
    expect(
      classifyStorageDate({ storageDate: S, benchmark: read(payload), raw: { rows: RAW } })
    ).toMatchObject({
      verdict: 'identity_unknown',
      reason: 'invalid_lane',
    })
  })

  it('no priceReturnWrite (legacy) → identity_unknown/unsupported_version', () => {
    const { priceReturnWrite: _drop, ...legacy } = storedWithLane()
    expect(
      classifyStorageDate({ storageDate: S, benchmark: read(legacy), raw: { rows: RAW } }).reason
    ).toBe('unsupported_version')
  })

  it('priceReturnWrite with an unknown schemaVersion → unsupported_version', () => {
    const payload = storedWithLane()
    payload.priceReturnWrite = { ...payload.priceReturnWrite, schemaVersion: 2 }
    expect(
      classifyStorageDate({ storageDate: S, benchmark: read(payload), raw: { rows: RAW } }).reason
    ).toBe('unsupported_version')
  })

  it('malformed provenance → identity_unknown/provenance_invalid', () => {
    const payload = storedWithLane()
    payload.priceReturnWrite = { ...payload.priceReturnWrite, extra: true }
    expect(
      classifyStorageDate({ storageDate: S, benchmark: read(payload), raw: { rows: RAW } })
    ).toMatchObject({
      verdict: 'identity_unknown',
      reason: 'provenance_invalid',
    })
  })

  it('laneOrigin null next to an exact lane → identity_unknown/origin_unknown', () => {
    const payload = storedWithLane()
    payload.priceReturnWrite = { ...payload.priceReturnWrite, laneOrigin: null }
    expect(
      classifyStorageDate({ storageDate: S, benchmark: read(payload), raw: { rows: RAW } })
    ).toMatchObject({
      verdict: 'identity_unknown',
      reason: 'origin_unknown',
    })
  })

  it('calendar cannot resolve today (A1) → identity_unknown/calendar_unresolved', () => {
    const calendar = {
      resolveLastTradingDay: (k) => k,
      isTradingDayKey: () => true,
      coveredThrough: '2026-09-01',
    }
    expect(
      classifyStorageDate({
        storageDate: S,
        benchmark: read(storedWithLane()),
        raw: { rows: RAW },
        calendar,
      })
    ).toMatchObject({ verdict: 'identity_unknown', reason: 'calendar_unresolved' })
  })

  it('the current calendar now picks another (P,T) for S (A1) → identity_unknown/observation_changed', () => {
    // a calendar where 09-22 became a holiday: P(09-23) walks back to 09-21
    const calendar = {
      resolveLastTradingDay: (k) => (k === '2026-09-22' ? '2026-09-21' : k),
      isTradingDayKey: () => true,
      coveredThrough: '2026-12-31',
    }
    expect(
      classifyStorageDate({
        storageDate: S,
        benchmark: read(storedWithLane()),
        raw: { rows: RAW },
        calendar,
      })
    ).toMatchObject({ verdict: 'identity_unknown', reason: 'observation_changed' })
  })

  it('raw fetch failed → source_unverifiable/fetch_failed (not verified, not mismatch)', () => {
    expect(
      classifyStorageDate({
        storageDate: S,
        benchmark: read(storedWithLane()),
        raw: { error: new Error('x') },
      })
    ).toMatchObject({ verdict: 'source_unverifiable', reason: 'fetch_failed' })
  })

  it('raw missing an endpoint → source_unverifiable/raw_endpoint_missing', () => {
    expect(
      classifyStorageDate({
        storageDate: S,
        benchmark: read(storedWithLane()),
        raw: { rows: [RAW[1]] },
      })
    ).toMatchObject({ verdict: 'source_unverifiable', reason: 'raw_endpoint_missing' })
  })

  it('duplicate endpoint rows → source_unverifiable/raw_duplicate', () => {
    expect(
      classifyStorageDate({
        storageDate: S,
        benchmark: read(storedWithLane()),
        raw: { rows: [...RAW, { date: T, close: 102 }] },
      })
    ).toMatchObject({ verdict: 'source_unverifiable', reason: 'raw_duplicate' })
  })

  it('a complete fetch with a row between P and T → mismatch/calendar_conflict (endpoint closes unchanged)', () => {
    // 09-30 → (P,T) = (09-24, 09-29): 09-25 and 09-28 are holidays, 09-26/27 a weekend
    const S2 = '2026-09-30'
    const P2 = '2026-09-24'
    const T2 = '2026-09-29'
    const raw2 = [
      { date: P2, close: 100 },
      { date: T2, close: 101 },
    ]
    const { lane } = buildPriceReturnLaneForTarget({ rows: raw2, target: T2, previous: P2 })
    const payload = mergeBenchmarkSnapshotForWrite({
      incoming: adjusted(S2),
      lane,
      observation: { target: T2, previous: P2 },
      isCurrentDate: true,
      identity: IDENTITY,
      attemptAt: '2026-09-29T19:00:00.000Z',
    }).payload
    const benchmark = read(payload)
    expect(classifyStorageDate({ storageDate: S2, benchmark, raw: { rows: raw2 } }).verdict).toBe(
      'verified'
    )
    // upstream now also has a row on 09-25; both endpoint closes are unchanged
    expect(
      classifyStorageDate({
        storageDate: S2,
        benchmark,
        raw: { rows: [...raw2, { date: '2026-09-25', close: 100.5 }] },
      })
    ).toMatchObject({ verdict: 'mismatch', reason: 'calendar_conflict' })
  })

  it('invalid close in a complete fetch → mismatch/raw_invalid_close', () => {
    expect(
      classifyStorageDate({
        storageDate: S,
        benchmark: read(storedWithLane()),
        raw: { rows: [{ date: P, close: 0 }, RAW[1]] },
      })
    ).toMatchObject({ verdict: 'mismatch', reason: 'raw_invalid_close' })
  })

  it('source revised the close → mismatch/hash_mismatch', () => {
    expect(
      classifyStorageDate({
        storageDate: S,
        benchmark: read(storedWithLane()),
        raw: { rows: [RAW[0], { date: T, close: 103 }] },
      })
    ).toMatchObject({ verdict: 'mismatch', reason: 'hash_mismatch' })
  })
})

describe('normalizeBenchmarkVerdict · exact or null', () => {
  const classified = classifyStorageDate({
    storageDate: S,
    benchmark: read(storedWithLane()),
    raw: { rows: RAW },
  })
  const verdict = buildBenchmarkVerdict(classified, {
    runId: 'run-1',
    checkedAt: '2026-09-24T20:30:00.000Z',
  })

  it('accepts a built verdict', () => {
    expect(normalizeBenchmarkVerdict(verdict)).toEqual(verdict)
  })

  it.each([
    ['extra key', { ...verdict, extra: 1 }],
    ['unknown verdict', { ...verdict, verdict: 'ok' }],
    ['unsupported ruleVersion', { ...verdict, ruleVersion: 2 }],
    ['non-generation token', { ...verdict, benchmarkGeneration: 'local:abc' }],
    ['bad observation', { ...verdict, observation: { date: T } }],
    ['empty runId', { ...verdict, runId: '' }],
  ])('%s → null', (_label, value) => {
    expect(normalizeBenchmarkVerdict(value)).toBeNull()
  })
})

describe('evaluateBenchmarkAdmission · HPI-4 reader contract (v31 G5)', () => {
  const benchmarkPayload = storedWithLane()
  const benchmark = read(benchmarkPayload, '12')
  const classified = classifyStorageDate({ storageDate: S, benchmark, raw: { rows: RAW } })
  const checkedAt = '2026-09-24T20:30:00.000Z'
  const verdictPayload = buildBenchmarkVerdict(classified, { runId: 'run-1', checkedAt })
  const verdict = read(verdictPayload, '40')
  const now = new Date('2026-09-25T08:00:00.000Z')

  it('admits a fresh verified verdict bound to this generation, lane and endpoints', () => {
    expect(evaluateBenchmarkAdmission({ storageDate: S, benchmark, verdict, now })).toEqual({
      admitted: true,
      reason: null,
    })
  })

  it.each([
    ['no benchmark', { benchmark: null }, 'benchmark_missing'],
    [
      'benchmark read from a degraded local copy',
      { benchmark: read(benchmarkPayload, 'local:x') },
      'benchmark_not_authoritative',
    ],
    ['no verdict', { verdict: null }, 'verdict_missing'],
    [
      'verdict read from a local copy',
      { verdict: read(verdictPayload, 'local:y') },
      'verdict_not_authoritative',
    ],
    [
      'verdict not exact',
      { verdict: read({ ...verdictPayload, extra: 1 }, '40') },
      'verdict_invalid',
    ],
    [
      'verdict says mismatch',
      { verdict: read({ ...verdictPayload, verdict: 'mismatch' }, '40') },
      'verdict_mismatch',
    ],
    [
      'verdict for another date',
      { verdict: read({ ...verdictPayload, storageDate: '2026-09-23' }, '40') },
      'verdict_other_date',
    ],
    [
      'the key was rewritten since verification (same hash, new generation)',
      { benchmark: read(benchmarkPayload, '13') },
      'verdict_other_generation',
    ],
    [
      'verdict for another lane hash',
      { verdict: read({ ...verdictPayload, laneHash: 'f'.repeat(64) }, '40') },
      'verdict_other_lane',
    ],
    [
      'verdict for other endpoints',
      {
        verdict: read(
          { ...verdictPayload, observation: { previousDate: '2026-09-21', date: T } },
          '40'
        ),
      },
      'verdict_other_observation',
    ],
    [
      'verdict from the future',
      { now: new Date('2026-09-24T20:00:00.000Z') },
      'verdict_from_future',
    ],
    [
      'verdict older than 48 h',
      { now: new Date(Date.parse(checkedAt) + BENCHMARK_VERDICT_MAX_AGE_MS + 1) },
      'verdict_stale',
    ],
  ])('%s → not admitted (%s)', (_label, override, reason) => {
    expect(
      evaluateBenchmarkAdmission({ storageDate: S, benchmark, verdict, now, ...override })
    ).toEqual({ admitted: false, reason })
  })

  it('exactly 48 h old is still admitted; the boundary is inclusive', () => {
    expect(
      evaluateBenchmarkAdmission({
        storageDate: S,
        benchmark,
        verdict,
        now: new Date(Date.parse(checkedAt) + BENCHMARK_VERDICT_MAX_AGE_MS),
      }).admitted
    ).toBe(true)
  })
})
