// @ts-check
/**
 * HPI §2.3 — the nested `priceReturn` lane on benchmark snapshots: exact shape,
 * built from raw FinMind `TaiwanStockPrice` rows, dropped (never partially trusted)
 * when malformed, and read as a series that keeps only the EARLIEST storage snapshot
 * per `(previousDate, date)` observation. The existing adjusted→total-return fields
 * are untouched.
 */
import { describe, expect, it } from 'vitest'
import {
  PRICE_RETURN_LANE_KEYS,
  buildAdjustedBenchmarkSnapshot,
  buildBenchmarkPriceReturnSeries,
  buildBenchmarkReturnSeries,
  buildPriceReturnLane,
  normalizeBenchmarkSnapshot,
  normalizePriceReturnLane,
} from '../../../api/_lib/benchmark-snapshots.js'

const rawRows = [
  { date: '2026-09-05', close: 200 },
  { date: '2026-09-08', close: 202 },
  { date: '2026-09-09', close: 199.98 },
]

describe('buildPriceReturnLane', () => {
  it('takes the last two raw rows on/before the snapshot date and hashes them', () => {
    const lane = buildPriceReturnLane({ rows: rawRows, snapshotDate: '2026-09-09' })
    expect(lane).toEqual({
      source: 'finmind:TaiwanStockPrice',
      inputBasis: 'raw',
      resultBasis: 'price-return',
      previousDate: '2026-09-08',
      date: '2026-09-09',
      prevClose: 202,
      close: 199.98,
      returnPct: -1,
      // frozen: SHA-256(JCS({ source, previous:{date,close}, matched:{date,close} })) computed once
      // and pinned — never re-derived from the module under test (Codex R6 on #1125)
      sourceRecordHash: 'f80634ad7d83fa4d2b5f832b2be79d31819fa5f03d387a3893fd3d7c8d348e0e',
    })
    expect(Object.keys(lane).sort()).toEqual([...PRICE_RETURN_LANE_KEYS].sort())
  })

  it('a weekend snapshot date resolves to the same observation as the Friday', () => {
    const fri = buildPriceReturnLane({ rows: rawRows, snapshotDate: '2026-09-09' })
    const sat = buildPriceReturnLane({ rows: rawRows, snapshotDate: '2026-09-12' })
    expect(sat).toEqual(fri)
  })

  it('returns null without two positive endpoints', () => {
    expect(
      buildPriceReturnLane({ rows: rawRows.slice(0, 1), snapshotDate: '2026-09-09' })
    ).toBeNull()
    expect(
      buildPriceReturnLane({
        rows: [
          { date: '2026-09-08', close: 0 },
          { date: '2026-09-09', close: 5 },
        ],
        snapshotDate: '2026-09-09',
      })
    ).toBeNull()
    expect(buildPriceReturnLane({ rows: [], snapshotDate: '2026-09-09' })).toBeNull()
  })
})

describe('normalizePriceReturnLane · exact shape', () => {
  const lane = buildPriceReturnLane({ rows: rawRows, snapshotDate: '2026-09-09' })
  it.each([
    ['an extra key', { ...lane, extra: 1 }],
    [
      'a missing key',
      (() => {
        const { sourceRecordHash, ...rest } = lane
        void sourceRecordHash
        return rest
      })(),
    ],
    ['the wrong source', { ...lane, source: 'finmind:TaiwanStockPriceAdj' }],
    ['an adjusted input basis', { ...lane, inputBasis: 'adjusted' }],
    ['a total-return result basis', { ...lane, resultBasis: 'total-return' }],
    ['previousDate not before date', { ...lane, previousDate: '2026-09-09' }],
    ['a non-positive close', { ...lane, close: 0 }],
    ['a short hash', { ...lane, sourceRecordHash: 'abc' }],
    ['a string returnPct that is not numeric', { ...lane, returnPct: 'x' }],
    // Codex R8: exact by content, not by key set
    ['a numeric-string prevClose', { ...lane, prevClose: '202' }],
    ['a one-element-array close', { ...lane, close: [199.98] }],
    ['a returnPct that is not the return of its endpoints', { ...lane, returnPct: 999 }],
    [
      'a well-formed hash that is not the hash of its endpoints',
      { ...lane, sourceRecordHash: '0'.repeat(64) },
    ],
    ['a close that changed after hashing', { ...lane, close: 200, returnPct: -0.9901 }],
    // the type check has its own tooth: a hash computed over the STRING '202' binds the
    // wrong-typed value, so only the number rule can drop it (frozen literal)
    [
      'a numeric-string prevClose whose hash was computed over the string',
      {
        ...lane,
        prevClose: '202',
        sourceRecordHash: 'f28cc8a676d5d9bb7021aedaaffec40db9d9494a0eae61468aadb52a692b8960',
      },
    ],
  ])('drops a lane with %s', (_label, bad) => {
    expect(normalizePriceReturnLane(bad)).toBeNull()
  })

  it('a snapshot carries the lane only when it is exact, and the adjusted fields are untouched', () => {
    const base = buildAdjustedBenchmarkSnapshot({
      rows: [
        { date: '2026-09-08', close: 100 },
        { date: '2026-09-09', close: 101 },
      ],
      snapshotDate: '2026-09-09',
      fetchedAt: '2026-09-09T14:00:00.000Z',
    })
    const withLane = normalizeBenchmarkSnapshot({ ...base, priceReturn: lane })
    expect(withLane.priceReturn).toEqual(lane)
    expect(withLane.basis).toBe(base.basis)
    expect(withLane.inputBasis).toBe(base.inputBasis)
    expect(withLane.returnPct).toBe(base.returnPct)
    expect(
      normalizeBenchmarkSnapshot({ ...base, priceReturn: { ...lane, extra: 1 } }).priceReturn
    ).toBeNull()
    expect(normalizeBenchmarkSnapshot(base).priceReturn).toBeNull()
    // the total-return series does not see the lane at all
    expect(buildBenchmarkReturnSeries([withLane])[0]).not.toHaveProperty('priceReturn')
  })
})

describe('buildBenchmarkPriceReturnSeries', () => {
  it('keeps only the earliest storage snapshot per (previousDate, date) observation and sorts by date', () => {
    const fri = buildPriceReturnLane({ rows: rawRows, snapshotDate: '2026-09-09' })
    const mon = buildPriceReturnLane({ rows: rawRows.slice(0, 2), snapshotDate: '2026-09-08' })
    const snapshots = [
      { date: '2026-09-12', priceReturn: fri, close: 1, prevClose: 1 }, // Saturday copy of Friday's observation
      { date: '2026-09-09', priceReturn: fri, close: 1, prevClose: 1 },
      { date: '2026-09-08', priceReturn: mon, close: 1, prevClose: 1 },
      { date: '2026-09-10', priceReturn: { ...fri, extra: 1 }, close: 1, prevClose: 1 }, // malformed → dropped
      { date: '2026-09-11', close: 1, prevClose: 1 }, // no lane
    ]
    const series = buildBenchmarkPriceReturnSeries(snapshots)
    expect(series.map((s) => [s.storageDate, s.previousDate, s.date, s.returnPct])).toEqual([
      ['2026-09-08', '2026-09-05', '2026-09-08', 1],
      ['2026-09-09', '2026-09-08', '2026-09-09', -1],
    ])
    expect(series[1]).toMatchObject({
      basis: 'price-return',
      inputBasis: 'raw',
      sourceRecordHash: fri.sourceRecordHash,
    })
  })
})
