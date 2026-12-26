import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'

import {
  createHoldingsPriceIndexHandler,
  readAuthoritative,
} from '../../api/holdings-price-index.js'
import {
  HPI_DISCLOSURES,
  computeDrawdown,
  tradingDaysBetween,
} from '../../api/_lib/holdings-price-index-reader.js'
import { tradingDaysBetween as runnerTradingDaysBetween } from '../../api/_lib/hpi-runner/runner.js'
import { mergeBenchmarkSnapshotForWrite } from '../../api/_lib/benchmark-price-return-writer.js'
import {
  buildPriceReturnLaneForTarget,
  normalizeBenchmarkSnapshot,
} from '../../api/_lib/benchmark-snapshots.js'
import {
  buildBenchmarkVerdict,
  classifyStorageDate,
} from '../../api/_lib/benchmark-lane-verifier.js'
import {
  CALC_VERSION,
  POLICY_HASH,
  assertRecordShape,
} from '../../api/_lib/holdings-price-index-record.js'
import { assertHead } from '../../api/_lib/holdings-price-index-store.js'
import { hashRecord } from '../../api/_lib/jcs.js'

const PID = 'me'
const SERIES = 'a1b2c3d4e5f60718'
const PLAN = 'f'.repeat(64)

function addDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

const fmtLevel = (n) => n.toFixed(12)
const fmtPct = (n) => (Object.is(n, -0) ? 0 : n).toFixed(8)

/** A sealed record: recordHash = sha256(JCS({kind, inputHash, payload})) like the runner writes. */
function seal(kind, payload) {
  const inputHash = 'e'.repeat(64)
  return { kind, inputHash, recordHash: hashRecord({ kind, inputHash, payload }), payload }
}

const WARRANT_ROW = { code: '0000A', instrumentType: 'warrant', reason: 'not-eligible' }

const WEIGHT = {
  code: '2330',
  qty: '1000',
  numerator: '1',
  denominator: '1',
  prevClose: '100.0000',
  close: '101.0000',
}

/** A series of `levels` on the real trading calendar, the first a seed; every record passes §3.3. */
function buildSeries(start, levels, { weightCode = WEIGHT.code, excluded = [WARRANT_ROW] } = {}) {
  const days = tradingDaysBetween(start, addDays(start, 120)).slice(0, levels.length)
  return days.map((date, i) =>
    seal('candidate', {
      seriesId: SERIES,
      policyHash: POLICY_HASH,
      calcVersion: CALC_VERSION,
      observationDate: date,
      previousDate: i === 0 ? null : days[i - 1],
      linked: i > 0,
      indexLevel: fmtLevel(levels[i]),
      dailyReturnPct: i === 0 ? null : fmtPct((levels[i] / levels[i - 1] - 1) * 100),
      weights: i === 0 ? [] : [{ ...WEIGHT, code: weightCode }],
      coverage: {
        heldCount: 2 + excluded.length,
        eligibleCount: 2,
        pricedCount: 2,
        excludedCount: excluded.length,
        excluded: excluded.map((row) => ({ ...row })),
      },
    })
  )
}

function headFor(records, extra = {}) {
  const last = records.at(-1)
  return {
    planHash: PLAN,
    latestObservationDate: last.payload.observationDate,
    latestRecordKind: last.kind,
    latestRecordHash: last.recordHash,
    seriesId: SERIES,
    seriesStartDate: records[0].payload.observationDate,
    previousSeriesCount: 0,
    stalePending: false,
    updatedAt: '2026-09-01T00:00:00.000Z',
    ...extra,
  }
}

const IDENTITY = { releaseSha: 'a'.repeat(40), calendarFingerprint: null }

/** A 3f-shaped benchmark key for storage date S carrying the lane (P,T) at raw closes. */
function benchmarkAt(storageDate, { previous, target, prevClose = 100, close = 101 }) {
  const rows = [
    { date: previous, close: prevClose },
    { date: target, close },
  ]
  const { lane } = buildPriceReturnLaneForTarget({ rows, target, previous })
  const incoming = normalizeBenchmarkSnapshot({
    schemaVersion: 1,
    date: storageDate,
    basis: 'total-return',
    inputBasis: 'adjusted',
    close: 101,
    prevClose: 100,
    returnPct: 1,
    fetchedAt: '2026-09-01T00:00:00.000Z',
  })
  const payload = mergeBenchmarkSnapshotForWrite({
    incoming,
    lane,
    observation: { target, previous },
    isCurrentDate: true,
    identity: IDENTITY,
    attemptAt: '2026-09-01T00:00:00.000Z',
  }).payload
  return { read: { payload, versionToken: '500' }, rows }
}

/** A 3g-shaped verdict for that key, checked at `checkedAt`. */
function verdictFor(storageDate, benchmark, rows, checkedAt, calendar) {
  const classified = classifyStorageDate({ storageDate, benchmark, raw: { rows }, calendar })
  return {
    payload: buildBenchmarkVerdict(classified, { runId: 'r', checkedAt }),
    versionToken: '900',
  }
}

/** A verifier calendar that resolves storage date S to exactly (P,T) — as over a long holiday. */
function calendarFor(storageDate, { previous, target }) {
  return {
    resolveLastTradingDay: (k) =>
      k === addDays(storageDate, -1) ? target : k === addDays(target, -1) ? previous : k,
    isTradingDayKey: () => true,
    coveredThrough: '2026-12-31',
  }
}

/** Key S carrying (P,T) plus the verdict the real 3g classifier writes when its calendar agrees. */
function verifiedAt(storageDate, pair, checkedAt = '2026-12-01T00:00:00.000Z') {
  const { read, rows } = benchmarkAt(storageDate, pair)
  const verdict = verdictFor(storageDate, read, rows, checkedAt, calendarFor(storageDate, pair))
  expect(verdict.payload.verdict).toBe('verified')
  return { read, verdict }
}

function place(world, storageDate, { read, verdict }) {
  world.benchmarks.set(storageDate, read)
  world.verdicts.set(storageDate, verdict)
}

/** Benchmark + verdict maps covering every link of `records` at S = T+1 (the earliest storage date). */
function benchmarkWorld(records, { checkedAt = '2026-12-01T00:00:00.000Z' } = {}) {
  const benchmarks = new Map()
  const verdicts = new Map()
  for (const record of records.slice(1)) {
    const { previousDate: previous, observationDate: target } = record.payload
    const storageDate = addDays(target, 1)
    const { read, rows } = benchmarkAt(storageDate, { previous, target })
    benchmarks.set(storageDate, read)
    verdicts.set(storageDate, verdictFor(storageDate, read, rows, checkedAt))
  }
  return { benchmarks, verdicts }
}

function makeHandler({ records, head, world, clock, overrides = {} }) {
  const byDate = new Map(records.map((r) => [r.payload.observationDate, r]))
  const readHead = vi.fn(async () => ({ payload: head, versionToken: '11' }))
  const readObservation = vi.fn(async (_pid, _plan, date) =>
    byDate.has(date)
      ? { payload: byDate.get(date), versionToken: '12' }
      : { payload: null, versionToken: null }
  )
  return {
    readHead,
    readObservation,
    handler: createHoldingsPriceIndexHandler({
      readHead,
      readObservation,
      readBenchmark: async (s) => world?.benchmarks.get(s) ?? null,
      readVerdict: async (s) => world?.verdicts.get(s) ?? null,
      clock: clock ?? (() => new Date('2026-12-01T12:00:00.000Z')),
      observationCache: new Map(),
      logger: { error() {} },
      ...overrides,
    }),
  }
}

async function call(handler, { portfolioId = PID, method = 'GET' } = {}) {
  const res = { statusCode: 0, body: null }
  res.status = (code) => {
    res.statusCode = code
    return res
  }
  res.json = (body) => {
    res.body = body
    return res
  }
  await handler(
    {
      method,
      query: { portfolioId },
      headers: { host: 'localhost' },
      socket: { remoteAddress: '127.0.0.1' },
    },
    res
  )
  return res
}

const LEVELS_25 = Array.from({ length: 25 }, (_, i) => 1 + 0.01 * Math.sin(i))

describe('fixtures are shapes the runner can write', () => {
  it('every series record passes assertRecordShape and the head passes assertHead', () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    for (const record of records) expect(() => assertRecordShape(record)).not.toThrow()
    expect(() => assertHead(headFor(records))).not.toThrow()
  })
})

describe('calendar walk matches the runner', () => {
  it('tradingDaysBetween is the same list the runner uses', () => {
    for (const [a, b] of [
      ['2026-09-01', '2026-10-15'],
      ['2026-02-01', '2026-03-10'],
      ['2026-09-26', '2026-09-26'],
    ]) {
      expect(tradingDaysBetween(a, b)).toEqual(runnerTradingDaysBetween(a, b))
    }
  })
})

describe('§4 payload exact allowlists (ready)', () => {
  it('every layer has exactly its keys; coverage and disclosures from the latest candidate', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const { handler } = makeHandler({
      records,
      head: headFor(records),
      world: benchmarkWorld(records),
    })
    const { statusCode, body } = await call(handler)
    expect(statusCode).toBe(200)
    expect(Object.keys(body).sort()).toEqual(
      [
        'asOf',
        'basis',
        'coverage',
        'disclosures',
        'drawdown',
        'index',
        'portfolioId',
        'reason',
        'schemaVersion',
        'status',
        'vsBenchmark',
      ].sort()
    )
    expect(Object.keys(body.index).sort()).toEqual(
      [
        'alignedDayCount',
        'dailyReturnPct',
        'level',
        'linkedReturnCount',
        'observationCount',
        'observationDate',
        'previousDate',
        'previousSeriesCount',
        'seriesId',
      ].sort()
    )
    expect(Object.keys(body.drawdown).sort()).toEqual(
      [
        'currentDrawdownPct',
        'drawdownPct',
        'peakDate',
        'peakLevel',
        'reason',
        'status',
        'troughDate',
        'troughLevel',
      ].sort()
    )
    expect(Object.keys(body.vsBenchmark).sort()).toEqual(
      [
        'benchmark',
        'benchmarkReturnPct',
        'diffPct',
        'interpretation',
        'latestDate',
        'portfolioReturnPct',
        'previousDate',
        'reason',
        'sampleSize',
        'status',
        'volatilityPct',
        'zScore',
      ].sort()
    )
    expect(body.vsBenchmark.benchmark).toEqual({
      code: '0050',
      label: '元大台灣50',
      basis: 'price-return',
      source: 'finmind:TaiwanStockPrice',
    })
    expect(Object.keys(body.coverage).sort()).toEqual(
      [
        'eligibleCount',
        'excluded',
        'excludedCount',
        'excludedWarrantCount',
        'heldCount',
        'observationDate',
        'pricedCount',
      ].sort()
    )
    expect(Object.keys(body.coverage.excluded[0]).sort()).toEqual([
      'code',
      'instrumentType',
      'reason',
    ])
    expect(body.disclosures).toEqual([...HPI_DISCLOSURES])
    expect(body).toMatchObject({
      status: 'ready',
      reason: null,
      basis: 'price-return',
      asOf: records.at(-1).payload.observationDate,
    })
    expect(body.index).toMatchObject({
      alignedDayCount: 21,
      observationCount: 25,
      linkedReturnCount: 24,
      previousSeriesCount: 0,
    })
    expect(body.vsBenchmark).toMatchObject({
      status: 'ready',
      sampleSize: 20,
      latestDate: body.index.observationDate,
      previousDate: body.index.previousDate,
    })
  })
})

describe('H1/H2 head states and fail-closed mapping', () => {
  it('unmapped portfolio → portfolio_not_scoped without touching storage', async () => {
    const { handler, readHead } = makeHandler({ records: [], head: null })
    const { body } = await call(handler, { portfolioId: 'p-unmapped' })
    expect(body).toMatchObject({
      status: 'unavailable',
      reason: 'portfolio_not_scoped',
      index: null,
    })
    expect(readHead).not.toHaveBeenCalled()
  })

  it('no head → head_missing', async () => {
    const { handler } = makeHandler({ records: [], head: null })
    expect((await call(handler)).body).toMatchObject({
      status: 'unavailable',
      reason: 'head_missing',
      asOf: null,
    })
  })

  it('stalePending → stale_pending without reading any record', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const { handler, readObservation } = makeHandler({
      records,
      head: headFor(records, { stalePending: true }),
    })
    const { body } = await call(handler)
    expect(body).toMatchObject({ status: 'unavailable', reason: 'stale_pending', index: null })
    expect(readObservation).not.toHaveBeenCalled()
  })

  it('latest rejected → its daily reason, every layer null, coverage not "zero holdings"', async () => {
    const rejected = seal('rejected', {
      observationDate: '2026-09-01',
      reason: 'price_snapshot_missing',
      codeDetails: [],
      globalDetail: null,
      coverage: {
        heldCount: 0,
        eligibleCount: 0,
        pricedCount: 0,
        excludedCount: 0,
        excluded: [],
      },
    })
    const head = {
      planHash: PLAN,
      latestObservationDate: '2026-09-01',
      latestRecordKind: 'rejected',
      latestRecordHash: rejected.recordHash,
      seriesId: null,
      seriesStartDate: null,
      previousSeriesCount: 1,
      stalePending: false,
      updatedAt: '2026-09-01T20:00:00.000Z',
    }
    expect(() => assertRecordShape(rejected)).not.toThrow()
    expect(() => assertHead(head)).not.toThrow()
    const { handler } = makeHandler({ records: [rejected], head })
    const { body } = await call(handler)
    expect(body).toMatchObject({
      status: 'unavailable',
      reason: 'price_snapshot_missing',
      asOf: '2026-09-01',
      index: null,
    })
    expect(body.coverage).toEqual({
      observationDate: null,
      heldCount: null,
      eligibleCount: null,
      pricedCount: null,
      excludedCount: null,
      excludedWarrantCount: null,
      excluded: [],
    })
    expect(body.drawdown.drawdownPct).toBeNull()
    expect(body.vsBenchmark.zScore).toBeNull()
  })

  it.each([
    ['record hash differs from the head', (h) => ({ ...h, latestRecordHash: '0'.repeat(64) })],
    ['record kind differs from the head', (h) => ({ ...h, latestRecordKind: 'rejected' })],
    ['head series differs from the record', (h) => ({ ...h, seriesId: 'ffffffffffffffff' })],
  ])('%s → storage_unavailable', async (_label, mutate) => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const { handler } = makeHandler({ records, head: mutate(headFor(records)) })
    expect((await call(handler)).body).toMatchObject({
      status: 'unavailable',
      reason: 'storage_unavailable',
    })
  })

  it('a stored payload that fails the schema (hpi_payload_invalid) → storage_unavailable, not 500', async () => {
    const { handler } = makeHandler({
      records: [],
      head: null,
      overrides: {
        readHead: async () => {
          throw Object.assign(new Error('bad'), { code: 'hpi_payload_invalid' })
        },
      },
    })
    const res = await call(handler)
    expect(res.statusCode).toBe(200)
    expect(res.body.reason).toBe('storage_unavailable')
  })

  it('an unexpected bug → 500', async () => {
    const { handler } = makeHandler({
      records: [],
      head: null,
      overrides: {
        readHead: async () => {
          throw new TypeError('boom')
        },
      },
    })
    expect((await call(handler)).statusCode).toBe(500)
  })

  it('a missing middle observation → storage_unavailable (the series is never truncated)', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const holed = records.filter((_, i) => i !== 5)
    const { handler } = makeHandler({ records: holed, head: headFor(records) })
    expect((await call(handler)).body.reason).toBe('storage_unavailable')
  })
})

describe('H4 drawdown (§1.3)', () => {
  const series = (levels) => buildSeries('2026-08-03', levels).map((r) => r.payload)

  it('6 observations → insufficient_history; 7 observations / 6 links → ready', () => {
    expect(computeDrawdown(series([1, 1.1, 1.2, 1.1, 1.0, 1.05]))).toMatchObject({
      status: 'unavailable',
      reason: 'insufficient_history',
      drawdownPct: null,
    })
    expect(computeDrawdown(series([1, 1.1, 1.2, 1.1, 1.0, 1.05, 1.06]))).toMatchObject({
      status: 'ready',
      reason: null,
    })
  })

  it('MDD is the worst peak-to-later-trough; current drawdown is against the running peak', () => {
    const s = series([1, 1.2, 1.1, 0.9, 1.0, 1.3, 1.17])
    const d = computeDrawdown(s)
    expect(d.drawdownPct).toBeCloseTo((0.9 / 1.2 - 1) * 100, 6)
    expect(d.peakDate).toBe(s[1].observationDate)
    expect(d.troughDate).toBe(s[3].observationDate)
    expect(d.currentDrawdownPct).toBeCloseTo((1.17 / 1.3 - 1) * 100, 6)
  })

  it('ties keep the earliest peak and the earliest trough', () => {
    const s = series([1, 1.2, 0.9, 1.2, 0.9, 1.0, 1.0])
    const d = computeDrawdown(s)
    expect(d.peakDate).toBe(s[1].observationDate)
    expect(d.troughDate).toBe(s[2].observationDate)
  })
})

describe('H5 vsBenchmark (v32 selection and reasons)', () => {
  it('fewer than 20 consecutive links → insufficient_history (drawdown unaffected)', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25.slice(0, 20))
    const { handler } = makeHandler({
      records,
      head: headFor(records),
      world: benchmarkWorld(records),
    })
    const { body } = await call(handler)
    expect(body.vsBenchmark).toMatchObject({
      status: 'unavailable',
      reason: 'insufficient_history',
      zScore: null,
    })
    expect(body.drawdown.status).toBe('ready')
  })

  it('one link without a verdict → benchmark_missing; drawdown stays ready', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const world = benchmarkWorld(records)
    world.verdicts.delete(addDays(records.at(-3).payload.observationDate, 1))
    const { handler } = makeHandler({ records, head: headFor(records), world })
    const { body } = await call(handler)
    expect(body.vsBenchmark).toMatchObject({ status: 'unavailable', reason: 'benchmark_missing' })
    expect(body.drawdown.status).toBe('ready')
  })

  it('an earlier same-T other-P lane does not stop the search; the later exact pair is used', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const world = benchmarkWorld(records)
    const link = records.at(-1).payload
    const pair = { previous: link.previousDate, target: link.observationDate }
    // T+1 carries (P', T) — same T, another P — and is itself verified for that pair
    const t1 = addDays(pair.target, 1)
    place(world, t1, verifiedAt(t1, { ...pair, previous: addDays(pair.previous, -1) }))
    // T+2 carries the exact pair with its own verified verdict
    const t2 = addDays(pair.target, 2)
    place(world, t2, verifiedAt(t2, pair))
    const { handler } = makeHandler({ records, head: headFor(records), world })
    expect((await call(handler)).body.vsBenchmark.status).toBe('ready')
  })

  it('an earlier malformed lane is skipped; the later exact pair is used', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const world = benchmarkWorld(records)
    const link = records.at(-1).payload
    const pair = { previous: link.previousDate, target: link.observationDate }
    const t1 = addDays(pair.target, 1)
    const good = world.benchmarks.get(t1)
    world.benchmarks.set(t1, {
      ...good,
      payload: { ...good.payload, priceReturn: { ...good.payload.priceReturn, returnPct: 99 } },
    })
    const t2 = addDays(pair.target, 2)
    place(world, t2, verifiedAt(t2, pair))
    const { handler } = makeHandler({ records, head: headFor(records), world })
    expect((await call(handler)).body.vsBenchmark.status).toBe('ready')
  })

  it('an earlier read error fails the segment; it never skips to the later exact pair', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const world = benchmarkWorld(records)
    const link = records.at(-1).payload
    const pair = { previous: link.previousDate, target: link.observationDate }
    const t1 = addDays(pair.target, 1)
    const t2 = addDays(pair.target, 2)
    place(world, t2, verifiedAt(t2, pair))
    const { handler } = makeHandler({
      records,
      head: headFor(records),
      world,
      overrides: {
        readBenchmark: async (s) => {
          if (s === t1) throw new Error('gcs down')
          return world.benchmarks.get(s) ?? null
        },
      },
    })
    expect((await call(handler)).body.vsBenchmark.reason).toBe('benchmark_missing')
  })

  it('only an admitted other-P lane exists → period_mismatch', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const world = benchmarkWorld(records)
    const link = records.at(-1).payload
    const t1 = addDays(link.observationDate, 1)
    const wrongP = addDays(link.previousDate, -1)
    const odd = benchmarkAt(t1, { previous: wrongP, target: link.observationDate })
    // the verifier's calendar agrees with (P',T) for this storage date
    const calendar = {
      resolveLastTradingDay: (k) => (k === addDays(link.observationDate, -1) ? wrongP : k),
      isTradingDayKey: () => true,
      coveredThrough: '2026-12-31',
    }
    world.benchmarks.set(t1, odd.read)
    world.verdicts.set(t1, verdictFor(t1, odd.read, odd.rows, '2026-12-01T00:00:00.000Z', calendar))
    expect(world.verdicts.get(t1).payload.verdict).toBe('verified')
    const { handler } = makeHandler({ records, head: headFor(records), world })
    expect((await call(handler)).body.vsBenchmark.reason).toBe('period_mismatch')
  })

  it('one missing and one period mismatch → benchmark_missing wins (G5 first)', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const world = benchmarkWorld(records)
    world.verdicts.delete(addDays(records.at(-5).payload.observationDate, 1))
    const link = records.at(-1).payload
    const t1 = addDays(link.observationDate, 1)
    const wrongP = addDays(link.previousDate, -1)
    const odd = benchmarkAt(t1, { previous: wrongP, target: link.observationDate })
    const calendar = {
      resolveLastTradingDay: (k) => (k === addDays(link.observationDate, -1) ? wrongP : k),
      isTradingDayKey: () => true,
      coveredThrough: '2026-12-31',
    }
    world.benchmarks.set(t1, odd.read)
    world.verdicts.set(t1, verdictFor(t1, odd.read, odd.rows, '2026-12-01T00:00:00.000Z', calendar))
    const { handler } = makeHandler({ records, head: headFor(records), world })
    expect((await call(handler)).body.vsBenchmark.reason).toBe('benchmark_missing')
  })

  it('a verdict that crosses 48 h while the request reads → benchmark_missing at the response instant', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const world = benchmarkWorld(records, { checkedAt: '2026-12-01T00:00:00.000Z' })
    const times = [new Date('2026-12-02T23:59:59.000Z')]
    const late = new Date('2026-12-03T00:00:01.000Z')
    let calls = 0
    const clock = () => (++calls <= 20 ? times[0] : late) // 20 segment checks, then the response instant
    const { handler } = makeHandler({ records, head: headFor(records), world, clock })
    const { body } = await call(handler)
    expect(body.status).toBe('ready')
    expect(body.vsBenchmark.reason).toBe('benchmark_missing')
  })

  it('links whose benchmark keys predate the writer epoch (null lanes) → benchmark_missing, drawdown ready', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const world = benchmarkWorld(records)
    const nulled = new Map(
      [...world.benchmarks].map(([s, read]) => [
        s,
        { ...read, payload: { ...read.payload, priceReturn: null } },
      ])
    )
    const { handler } = makeHandler({
      records,
      head: headFor(records),
      world: { benchmarks: nulled, verdicts: world.verdicts },
    })
    const { body } = await call(handler)
    expect(body.vsBenchmark.reason).toBe('benchmark_missing')
    expect(body.drawdown.status).toBe('ready')
  })
})

describe('H3 linearisation', () => {
  it('the head moves once while reading → redo; stable second pass is served', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const head = headFor(records)
    let n = 0
    const readHead = vi.fn(async () => ({ payload: head, versionToken: String(++n <= 1 ? 1 : 2) }))
    const { handler } = makeHandler({
      records,
      head,
      world: benchmarkWorld(records),
      overrides: { readHead },
    })
    const { body } = await call(handler)
    expect(body.status).toBe('ready')
    expect(readHead).toHaveBeenCalledTimes(4)
  })

  it('the head turns stale mid-scan → stale_pending, not the old ready numbers', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const head = headFor(records)
    let n = 0
    // the token keeps moving, so only the stale check on the second read can answer stale_pending
    const readHead = vi.fn(async () => {
      n += 1
      return { payload: n === 1 ? head : { ...head, stalePending: true }, versionToken: String(n) }
    })
    const { handler } = makeHandler({
      records,
      head,
      world: benchmarkWorld(records),
      overrides: { readHead },
    })
    expect((await call(handler)).body).toMatchObject({
      status: 'unavailable',
      reason: 'stale_pending',
    })
    expect(readHead).toHaveBeenCalledTimes(2)
  })

  it('the head keeps moving across both attempts → storage_unavailable', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const head = headFor(records)
    let n = 0
    const readHead = vi.fn(async () => ({ payload: head, versionToken: String(++n) }))
    const { handler } = makeHandler({
      records,
      head,
      world: benchmarkWorld(records),
      overrides: { readHead },
    })
    expect((await call(handler)).body.reason).toBe('storage_unavailable')
  })
})

describe('v32 discovery edges', () => {
  it('pre-epoch mixed 20 links: the first 12 keys carry null lanes, the last 8 are exact → benchmark_missing', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const world = benchmarkWorld(records)
    const linkKeys = records.slice(-20).map((r) => addDays(r.payload.observationDate, 1))
    for (const s of linkKeys.slice(0, 12)) {
      const read = world.benchmarks.get(s)
      world.benchmarks.set(s, { ...read, payload: { ...read.payload, priceReturn: null } })
    }
    const { handler } = makeHandler({ records, head: headFor(records), world })
    const { body } = await call(handler)
    expect(body.vsBenchmark).toMatchObject({
      status: 'unavailable',
      reason: 'benchmark_missing',
      zScore: null,
    })
    expect(body.drawdown.status).toBe('ready')
  })

  it('a same-T other-P key that is NOT admitted → benchmark_missing, never period_mismatch', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const world = benchmarkWorld(records)
    const link = records.at(-1).payload
    const t1 = addDays(link.observationDate, 1)
    const odd = benchmarkAt(t1, {
      previous: addDays(link.previousDate, -1),
      target: link.observationDate,
    })
    world.benchmarks.set(t1, odd.read)
    world.verdicts.delete(t1)
    const { handler } = makeHandler({ records, head: headFor(records), world })
    expect((await call(handler)).body.vsBenchmark.reason).toBe('benchmark_missing')
  })

  it.each([
    [16, 'ready'],
    [17, 'unavailable'],
  ])('the exact pair only at T+%i → vsBenchmark %s', async (offset, status) => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const world = benchmarkWorld(records)
    const link = records.at(-1).payload
    const pair = { previous: link.previousDate, target: link.observationDate }
    const t1 = addDays(pair.target, 1)
    world.benchmarks.delete(t1)
    world.verdicts.delete(t1)
    const moved = addDays(pair.target, offset)
    place(world, moved, verifiedAt(moved, pair))
    const { handler } = makeHandler({ records, head: headFor(records), world })
    const { body } = await call(handler)
    expect(body.vsBenchmark.status).toBe(status)
    if (status === 'unavailable') expect(body.vsBenchmark.reason).toBe('benchmark_missing')
  })
})

describe('handler I/O guards', () => {
  it('benchmark / verdict reads accept only a GCS generation; a cache view throws, a miss is null', async () => {
    const store = (read) => ({ readWithVersion: async () => read })
    await expect(
      readAuthoritative(store({ payload: { a: 1 }, versionToken: '123' }), 'k')
    ).resolves.toEqual({
      payload: { a: 1 },
      versionToken: '123',
    })
    for (const token of ['0', 'blob:etag', '', null, '12a']) {
      await expect(
        readAuthoritative(store({ payload: { a: 1 }, versionToken: token }), 'k')
      ).rejects.toMatchObject({
        code: 'NON_GCS_TOKEN',
      })
    }
    await expect(
      readAuthoritative(store({ payload: null, versionToken: null }), 'k')
    ).resolves.toBeNull()
  })

  it('observations are cached across requests only when authoritative', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const byDate = new Map(records.map((r) => [r.payload.observationDate, r]))
    const tokenFor = (date) => (date === records[3].payload.observationDate ? 'blob:etag' : '12')
    const readObservation = vi.fn(async (_pid, _plan, date) => ({
      payload: byDate.get(date),
      versionToken: tokenFor(date),
    }))
    const { handler } = makeHandler({
      records,
      head: headFor(records),
      world: benchmarkWorld(records),
      overrides: { readObservation },
    })
    await call(handler)
    expect(readObservation).toHaveBeenCalledTimes(25)
    readObservation.mockClear()
    const again = await call(handler)
    expect(again.body.status).toBe('ready')
    expect(readObservation.mock.calls.map((c) => c[2])).toEqual([
      records[3].payload.observationDate,
    ])
  })

  it('local-only mode accepts local:<64hex> tokens and rejects numeric/blob/malformed tokens', async () => {
    vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', os.tmpdir())
    try {
      const store = (read) => ({ readWithVersion: async () => read })
      const validLocal = `local:${'a'.repeat(64)}`
      await expect(
        readAuthoritative(store({ payload: { a: 1 }, versionToken: validLocal }), 'k')
      ).resolves.toEqual({
        payload: { a: 1 },
        versionToken: validLocal,
      })
      for (const token of ['123', '0', 'blob:etag', '', null, 'local:short']) {
        await expect(
          readAuthoritative(store({ payload: { a: 1 }, versionToken: token }), 'k')
        ).rejects.toMatchObject({
          code: 'NON_GCS_TOKEN',
        })
      }
      await expect(
        readAuthoritative(store({ payload: null, versionToken: null }), 'k')
      ).resolves.toBeNull()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('local-only mode caches observations only when versionToken is local:<64hex>', async () => {
    vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', os.tmpdir())
    try {
      const validLocal = `local:${'b'.repeat(64)}`
      const records = buildSeries('2026-08-03', LEVELS_25)
      const byDate = new Map(records.map((r) => [r.payload.observationDate, r]))
      const tokenFor = (date) => {
        if (date === records[3].payload.observationDate) return '123'
        if (date === records[4].payload.observationDate) return 'blob:etag'
        return validLocal
      }
      const readObservation = vi.fn(async (_pid, _plan, date) => ({
        payload: byDate.get(date),
        versionToken: tokenFor(date),
      }))
      const { handler } = makeHandler({
        records,
        head: headFor(records),
        world: benchmarkWorld(records),
        overrides: { readObservation },
      })
      await call(handler)
      expect(readObservation).toHaveBeenCalledTimes(25)
      readObservation.mockClear()
      const again = await call(handler)
      expect(again.body.status).toBe('ready')
      expect(readObservation.mock.calls.map((c) => c[2]).sort()).toEqual([
        records[3].payload.observationDate,
        records[4].payload.observationDate,
      ])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('a read that never returns → storage_unavailable at the deadline', async () => {
    const { handler } = makeHandler({
      records: [],
      head: null,
      overrides: { readHead: () => new Promise(() => {}), deadlineMs: 20 },
    })
    const res = await call(handler)
    expect(res.statusCode).toBe(200)
    expect(res.body.reason).toBe('storage_unavailable')
  })
})

describe('H2 series shape', () => {
  it.each([
    [
      'a second seed inside the series',
      (p) => ({ ...p, linked: false, previousDate: null, dailyReturnPct: null }),
    ],
    ['a link that skips a day', (p, days) => ({ ...p, previousDate: days[1] })],
  ])('%s → storage_unavailable', async (_label, mutate) => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const days = records.map((r) => r.payload.observationDate)
    records[10] = { ...records[10], payload: mutate(records[10].payload, days) }
    const { handler } = makeHandler({
      records,
      head: headFor(records),
      world: benchmarkWorld(records),
    })
    expect((await call(handler)).body).toMatchObject({
      status: 'unavailable',
      reason: 'storage_unavailable',
    })
  })
})

describe('R9-1 capacity: missing benchmarks never cost the whole payload', () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

  it('20 links with no benchmark key at all: one segment scan, top level and drawdown stay ready', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const readBenchmark = vi.fn(async () => {
      await sleep(10)
      return null
    })
    // 16 reads ≈ 160 ms fit the deadline; the old 20 × 16 = 320 reads ≈ 3.2 s would not
    const { handler } = makeHandler({
      records,
      head: headFor(records),
      overrides: { readBenchmark, readVerdict: async () => null, deadlineMs: 1500 },
    })
    const { body } = await call(handler)
    expect(body.status).toBe('ready')
    expect(body.drawdown.status).toBe('ready')
    expect(body.vsBenchmark).toMatchObject({ status: 'unavailable', reason: 'benchmark_missing' })
    expect(readBenchmark).toHaveBeenCalledTimes(16)
  })

  it('after the deadline no new storage read starts', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const byDate = new Map(records.map((r) => [r.payload.observationDate, r]))
    const readObservation = vi.fn(async (_pid, _plan, date) => {
      await sleep(50)
      return { payload: byDate.get(date), versionToken: '12' }
    })
    const { handler } = makeHandler({
      records,
      head: headFor(records),
      world: benchmarkWorld(records),
      overrides: { readObservation, deadlineMs: 20 },
    })
    expect((await call(handler)).body.reason).toBe('storage_unavailable')
    await sleep(150)
    // only the latest-record read was in flight when the deadline hit
    expect(readObservation).toHaveBeenCalledTimes(1)
  })
})

describe('v32 reason order does not depend on scan order', () => {
  it('an older period mismatch and a newer missing link → benchmark_missing', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const world = benchmarkWorld(records)
    world.verdicts.delete(addDays(records.at(-2).payload.observationDate, 1))
    const link = records.at(-10).payload
    const pair = { previous: addDays(link.previousDate, -1), target: link.observationDate }
    const s = addDays(link.observationDate, 1)
    place(world, s, verifiedAt(s, pair))
    const { handler } = makeHandler({ records, head: headFor(records), world })
    expect((await call(handler)).body.vsBenchmark.reason).toBe('benchmark_missing')
  })
})

describe('observation cache is bounded in bytes', () => {
  it('evicts oldest entries once the JSON byte budget is spent', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const utf8 = (value) => new TextEncoder().encode(JSON.stringify(value)).length
    const one = utf8(records[5])
    const cache = new Map()
    const { handler } = makeHandler({
      records,
      head: headFor(records),
      world: benchmarkWorld(records),
      overrides: { observationCache: cache, observationCacheBytes: one * 3 + 10 },
    })
    expect((await call(handler)).body.status).toBe('ready')
    const held = [...cache.values()].reduce((sum, entry) => sum + utf8(entry.read.payload), 0)
    expect(cache.size).toBeGreaterThan(0)
    expect(cache.size).toBeLessThanOrEqual(3)
    expect(held).toBeLessThanOrEqual(one * 3 + 10)
    // the survivors are the most recently read, not the first ones
    expect([...cache.keys()].some((k) => k.endsWith(records[0].payload.observationDate))).toBe(
      false
    )
  })
})

describe('R11-1 the byte budget counts UTF-8 bytes, not string length', () => {
  it('a non-ASCII record never lets the cache hold more UTF-8 bytes than the budget', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25, { weightCode: '台'.repeat(100) })
    for (const record of records) expect(() => assertRecordShape(record)).not.toThrow()
    // independent oracle: TextEncoder, never the handler's own measure
    const utf8 = (value) => new TextEncoder().encode(JSON.stringify(value)).length
    const linked = utf8(records[5])
    expect(linked).toBeGreaterThan(JSON.stringify(records[5]).length)
    const budget = 2 * linked - 1
    const cache = new Map()
    const { handler } = makeHandler({
      records,
      head: headFor(records),
      world: benchmarkWorld(records),
      overrides: { observationCache: cache, observationCacheBytes: budget },
    })
    expect((await call(handler)).body.status).toBe('ready')
    const held = [...cache.values()].reduce((sum, entry) => sum + utf8(entry.read.payload), 0)
    expect(cache.size).toBeGreaterThan(0)
    expect(held).toBeLessThanOrEqual(budget)
  })
})

describe('v36 alignedDayCount (PD-79, Q-T6)', () => {
  it('Q-T6: 22-day series with newest 19 links aligned and 20th link missing → alignedDayCount 20, benchmark_missing', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25.slice(0, 22))
    const world = benchmarkWorld(records)
    const missingLink = records.at(-20).payload
    world.benchmarks.delete(addDays(missingLink.observationDate, 1))
    world.verdicts.delete(addDays(missingLink.observationDate, 1))
    const { handler } = makeHandler({ records, head: headFor(records), world })
    const { body } = await call(handler)
    expect(body.index.alignedDayCount).toBe(20)
    expect(body.vsBenchmark).toMatchObject({ status: 'unavailable', reason: 'benchmark_missing' })
  })

  it('6-day series (5 links all aligned) → alignedDayCount 6, insufficient_history', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25.slice(0, 6))
    const { handler } = makeHandler({
      records,
      head: headFor(records),
      world: benchmarkWorld(records),
    })
    const { body } = await call(handler)
    expect(body.index.alignedDayCount).toBe(6)
    expect(body.vsBenchmark).toMatchObject({
      status: 'unavailable',
      reason: 'insufficient_history',
    })
  })

  it('1-day seed series (0 links) → alignedDayCount 0, insufficient_history', async () => {
    const records = buildSeries('2026-08-03', [1])
    const { handler } = makeHandler({
      records,
      head: headFor(records),
      world: benchmarkWorld(records),
    })
    const { body } = await call(handler)
    expect(body.index.alignedDayCount).toBe(0)
    expect(body.vsBenchmark).toMatchObject({
      status: 'unavailable',
      reason: 'insufficient_history',
    })
  })

  it('25-day series with 0 benchmarks → alignedDayCount 0, benchmark_missing, 16 benchmark reads', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const readBenchmark = vi.fn(async () => null)
    const { handler } = makeHandler({
      records,
      head: headFor(records),
      overrides: { readBenchmark, readVerdict: async () => null },
    })
    const { body } = await call(handler)
    expect(body.index.alignedDayCount).toBe(0)
    expect(body.vsBenchmark).toMatchObject({ status: 'unavailable', reason: 'benchmark_missing' })
    expect(readBenchmark).toHaveBeenCalledTimes(16)
  })

  it('newest 5 links aligned and 6th-from-newest period_mismatch (older links ok) → alignedDayCount 6, period_mismatch', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const world = benchmarkWorld(records)
    const link = records.at(-6).payload
    const t1 = addDays(link.observationDate, 1)
    const wrongP = addDays(link.previousDate, -1)
    const odd = benchmarkAt(t1, { previous: wrongP, target: link.observationDate })
    const calendar = {
      resolveLastTradingDay: (k) => (k === addDays(link.observationDate, -1) ? wrongP : k),
      isTradingDayKey: () => true,
      coveredThrough: '2026-12-31',
    }
    world.benchmarks.set(t1, odd.read)
    world.verdicts.set(t1, verdictFor(t1, odd.read, odd.rows, '2026-12-01T00:00:00.000Z', calendar))
    const { handler } = makeHandler({ records, head: headFor(records), world })
    const { body } = await call(handler)
    expect(body.index.alignedDayCount).toBe(6)
    expect(body.vsBenchmark).toMatchObject({ status: 'unavailable', reason: 'period_mismatch' })
  })

  it('verdict expiry at responseNow resets alignedDayCount to 0 and returns benchmark_missing', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const world = benchmarkWorld(records, { checkedAt: '2026-12-01T00:00:00.000Z' })
    const before = new Date('2026-12-02T23:59:59.000Z')
    const after = new Date('2026-12-03T00:00:01.000Z')
    let calls = 0
    const clock = () => (++calls <= 20 ? before : after)
    const { handler } = makeHandler({ records, head: headFor(records), world, clock })
    const { body } = await call(handler)
    expect(body.index.alignedDayCount).toBe(0)
    expect(body.vsBenchmark).toMatchObject({ status: 'unavailable', reason: 'benchmark_missing' })
  })

  it('head_missing and stale_pending keep index null', async () => {
    const none = makeHandler({ records: [], head: null })
    expect((await call(none.handler)).body.index).toBeNull()
    const records = buildSeries('2026-08-03', LEVELS_25)
    const stale = makeHandler({ records, head: headFor(records, { stalePending: true }) })
    expect((await call(stale.handler)).body.index).toBeNull()
  })
})

describe('R14-1 coverage.excludedWarrantCount comes from the record, not the consumer', () => {
  const INDEX_ROW = { code: 'IX0001', instrumentType: 'index', reason: 'not-eligible' }
  it.each([
    ['no excluded rows', [], 0],
    ['one warrant', [WARRANT_ROW], 1],
    ['an index only (excluded, not a warrant)', [INDEX_ROW], 0],
    ['two warrants and an index', [WARRANT_ROW, { ...WARRANT_ROW, code: '0000B' }, INDEX_ROW], 2],
  ])('%s → %i', async (_label, excluded, expected) => {
    const sorted = [...excluded].sort((a, b) => (a.code < b.code ? -1 : 1))
    const records = buildSeries('2026-08-03', LEVELS_25, { excluded: sorted })
    for (const record of records) expect(() => assertRecordShape(record)).not.toThrow()
    const { handler } = makeHandler({
      records,
      head: headFor(records),
      world: benchmarkWorld(records),
    })
    const { body } = await call(handler)
    expect(body.status).toBe('ready')
    expect(body.coverage.excludedWarrantCount).toBe(expected)
    expect(body.coverage.excluded).toEqual(sorted)
  })

  it('stale_pending and head_missing carry null, not 0', async () => {
    const records = buildSeries('2026-08-03', LEVELS_25)
    const stale = makeHandler({ records, head: headFor(records, { stalePending: true }) })
    expect((await call(stale.handler)).body.coverage.excludedWarrantCount).toBeNull()
    const none = makeHandler({ records: [], head: null })
    expect((await call(none.handler)).body.coverage.excludedWarrantCount).toBeNull()
  })
})
