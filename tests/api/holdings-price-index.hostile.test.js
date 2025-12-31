import { describe, expect, it, vi } from 'vitest'

import { createHoldingsPriceIndexHandler } from '../../api/holdings-price-index.js'
import {
  computeDrawdown,
  computeVsBenchmark,
  discoverBenchmarkKey,
  tradingDaysBetween,
} from '../../api/_lib/holdings-price-index-reader.js'
import { buildPriceReturnLaneForTarget } from '../../api/_lib/benchmark-snapshots.js'
import {
  CALC_VERSION,
  POLICY_HASH,
  assertRecordShape,
} from '../../api/_lib/holdings-price-index-record.js'
import { assertHead } from '../../api/_lib/holdings-price-index-store.js'
import { hashRecord } from '../../api/_lib/jcs.js'

const T = '2026-09-28'
const P = '2026-09-25'
const SEED_DATE = '2026-08-03'

function lane(previousDate, date = T) {
  return buildPriceReturnLaneForTarget({
    rows: [
      { date: previousDate, close: 100 },
      { date, close: 101 },
    ],
    previous: previousDate,
    target: date,
  }).lane
}

function seed(planHash, seriesId) {
  const recordWithoutHash = {
    kind: 'candidate',
    inputHash: 'a'.repeat(64),
    payload: {
      seriesId,
      policyHash: POLICY_HASH,
      calcVersion: CALC_VERSION,
      observationDate: SEED_DATE,
      previousDate: null,
      linked: false,
      indexLevel: '1.000000000000',
      dailyReturnPct: null,
      weights: [],
      coverage: {
        heldCount: 1,
        eligibleCount: 1,
        pricedCount: 1,
        excludedCount: 0,
        excluded: [],
      },
    },
  }
  const record = {
    ...recordWithoutHash,
    recordHash: hashRecord(recordWithoutHash),
  }
  const head = {
    planHash,
    latestObservationDate: SEED_DATE,
    latestRecordKind: 'candidate',
    latestRecordHash: record.recordHash,
    seriesId,
    seriesStartDate: SEED_DATE,
    previousSeriesCount: 0,
    stalePending: false,
    updatedAt: '2026-08-03T20:00:00.000Z',
  }
  assertRecordShape(record)
  assertHead(head)
  return { head, record }
}

async function call(handler) {
  const res = {
    statusCode: 0,
    status(code) {
      this.statusCode = code
      return this
    },
    json(body) {
      this.body = body
      return this
    },
  }
  await handler(
    {
      method: 'GET',
      query: { portfolioId: 'me' },
      headers: { host: 'localhost' },
      socket: { remoteAddress: '127.0.0.1' },
    },
    res
  )
  return res
}

describe('reader / handler hostile edges', () => {
  it('v32(2): a wrong-basis early key is skipped; the later exact pair wins', async () => {
    const wrongBasis = { ...lane(P), inputBasis: 'adjusted' }
    const exact = lane(P)
    const readBenchmark = vi.fn(async (date) => {
      if (date === '2026-09-29')
        return { payload: { priceReturn: wrongBasis }, versionToken: '101' }
      if (date === '2026-09-30') return { payload: { priceReturn: exact }, versionToken: '102' }
      return null
    })
    const found = await discoverBenchmarkKey({ link: { previousDate: P, date: T }, readBenchmark })
    expect(found).toMatchObject({ kind: 'exact', storageDate: '2026-09-30', lane: exact })
    expect(readBenchmark).toHaveBeenCalledTimes(2)
  })

  it('v32(2): first exact pair wins, even if a later exact key would be newer', async () => {
    const exact = lane(P)
    const readBenchmark = vi.fn(async (date) => {
      if (date === '2026-09-29') return { payload: { priceReturn: exact }, versionToken: '101' }
      if (date === '2026-09-30') return { payload: { priceReturn: exact }, versionToken: '102' }
      return null
    })
    const found = await discoverBenchmarkKey({ link: { previousDate: P, date: T }, readBenchmark })
    expect(found.storageDate).toBe('2026-09-29')
    expect(readBenchmark).toHaveBeenCalledTimes(1)
  })

  it('v32(2): a read error after a diagnostic lane blocks selection of any later exact pair', async () => {
    const otherPeriod = lane('2026-09-24')
    const exact = lane(P)
    const readBenchmark = vi.fn(async (date) => {
      if (date === '2026-09-29')
        return { payload: { priceReturn: otherPeriod }, versionToken: '101' }
      if (date === '2026-09-30') throw new Error('read failed')
      if (date === '2026-10-01') return { payload: { priceReturn: exact }, versionToken: '103' }
      return null
    })
    const found = await discoverBenchmarkKey({ link: { previousDate: P, date: T }, readBenchmark })
    expect(found).toEqual({ kind: 'missing' })
    expect(readBenchmark).toHaveBeenCalledTimes(2)
  })

  it('v32(2) / H3: a dominant missing first link stops the remaining 19 benchmark scans', async () => {
    const dates = tradingDaysBetween('2026-08-03', '2026-09-04').slice(0, 21)
    expect(dates).toHaveLength(21)
    const records = dates.map((observationDate, i) => ({
      observationDate,
      previousDate: i === 0 ? null : dates[i - 1],
      linked: i > 0,
      dailyReturnPct: i === 0 ? null : '0.00000000',
    }))
    const readBenchmark = vi.fn(async () => null)
    const result = await computeVsBenchmark({
      records,
      readBenchmark,
      readVerdict: async () => null,
      now: () => new Date('2026-12-01T00:00:00.000Z'),
      responseNow: () => new Date('2026-12-01T00:00:00.000Z'),
    })
    expect(result.reason).toBe('benchmark_missing')
    // One missing segment needs 16 confirmed misses; later segments cannot change the reason.
    expect(readBenchmark).toHaveBeenCalledTimes(16)
  })

  it('§1.3 / H4: near-equal maximum drawdowns use exact 12-decimal ratios for the tie', () => {
    const levels = [
      '1.000000000000',
      '2.000000000000',
      '1.000000000002',
      '2.000000000000',
      '1.000000000001',
      '1.500000000000',
      '1.600000000000',
    ]
    const records = levels.map((indexLevel, i) => ({
      indexLevel,
      observationDate: `2026-09-${String(21 + i).padStart(2, '0')}`,
    }))
    const result = computeDrawdown(records)
    expect(result.status).toBe('ready')
    expect(result.peakDate).toBe('2026-09-22')
    expect(result.troughDate).toBe('2026-09-25')
  })

  it('H3: a changed planHash on a later request cannot reuse the old series observation cache', async () => {
    const first = seed('a'.repeat(64), '1111111111111111')
    const second = seed('b'.repeat(64), '2222222222222222')
    let headReads = 0
    const readHead = vi.fn(async () => {
      headReads += 1
      return {
        payload: headReads <= 2 ? first.head : second.head,
        versionToken: headReads <= 2 ? '11' : '12',
      }
    })
    const readObservation = vi.fn(async (_pid, planHash) => ({
      payload: planHash === first.head.planHash ? first.record : second.record,
      versionToken: '22',
    }))
    const handler = createHoldingsPriceIndexHandler({
      readHead,
      readObservation,
      readBenchmark: async () => null,
      readVerdict: async () => null,
      observationCache: new Map(),
      logger: { error() {} },
    })
    expect((await call(handler)).body.index.seriesId).toBe(first.head.seriesId)
    expect((await call(handler)).body.index.seriesId).toBe(second.head.seriesId)
    expect(readObservation).toHaveBeenCalledTimes(2)
  })

  it('H3: a generation switch during one request never returns the old ready series', async () => {
    const first = seed('d'.repeat(64), '4444444444444444')
    const second = seed('e'.repeat(64), '5555555555555555')
    let headReads = 0
    const readHead = vi.fn(async () => {
      headReads += 1
      return {
        payload: headReads === 1 ? first.head : second.head,
        versionToken: headReads === 1 ? '14' : '15',
      }
    })
    const readObservation = vi.fn(async (_pid, planHash) => ({
      payload: planHash === first.head.planHash ? first.record : second.record,
      versionToken: '24',
    }))
    const handler = createHoldingsPriceIndexHandler({
      readHead,
      readObservation,
      readBenchmark: async () => null,
      readVerdict: async () => null,
      observationCache: new Map(),
      logger: { error() {} },
    })
    const response = await call(handler)
    expect(response.statusCode).toBe(200)
    expect(response.body.index.seriesId).toBe(second.head.seriesId)
    expect(readObservation).toHaveBeenCalledTimes(2)
    expect(readHead).toHaveBeenCalledTimes(4)
  })

  it('H3: a head that appears between the two reads cannot return the old head_missing result', async () => {
    const current = seed('c'.repeat(64), '3333333333333333')
    let reads = 0
    const readHead = vi.fn(async () => {
      reads += 1
      return reads === 1
        ? { payload: null, versionToken: null }
        : { payload: current.head, versionToken: '13' }
    })
    const handler = createHoldingsPriceIndexHandler({
      readHead,
      readObservation: async () => ({ payload: current.record, versionToken: '23' }),
      readBenchmark: async () => null,
      readVerdict: async () => null,
      observationCache: new Map(),
      logger: { error() {} },
    })
    const response = await call(handler)
    expect(response.statusCode).toBe(200)
    expect(response.body.status).toBe('ready')
    expect(response.body.index.seriesId).toBe(current.head.seriesId)
    expect(readHead).toHaveBeenCalledTimes(4)
  })
})
