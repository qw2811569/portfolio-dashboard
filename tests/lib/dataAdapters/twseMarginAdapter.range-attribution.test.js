// @ts-check
// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createSourceResult } from '../../../src/lib/dataAdapters/sourceAdapter.js'
import { classifyChipSourceResult } from '../../../src/lib/chipsSourceResult.js'
const io = vi.hoisted(() => ({ daily: vi.fn() }))
vi.mock('../../../api/_lib/twse-market-data.js', async (original) => ({
  ...(await original()),
  fetchMarginTradingBalancesDeduped: io.daily,
}))
import {
  fetchMarginFromOfficial,
  fetchMarginFromOfficialSourceResult,
  fetchMarginWithFallback,
  twseMarginSourceAdapter,
} from '../../../src/lib/dataAdapters/twseMarginAdapter.js'
const days = [
  '2026-06-01',
  '2026-06-02',
  '2026-06-03',
  '2026-06-04',
  '2026-06-05',
  '2026-06-06',
  '2026-06-07',
]
const options = { startDate: days[0], endDate: days[6], market: 'listed' }
const row = (date) => ({ date, code: '2330', marginBalance: 100, shortBalance: 1 })
const shape = () => Object.assign(new Error('TWSE schema mismatch'), { reason: 'shape-mismatch' })
function partition(coverage) {
  expect(coverage).toBeDefined()
  expect(coverage.source).toBe('twse')
  expect(coverage.requestedDays).toEqual(days)
  expect([...coverage.succeeded, ...coverage.failed].sort()).toEqual(coverage.attempted)
  expect([...coverage.attempted, ...coverage.notAttempted].sort()).toEqual(days)
}
beforeEach(() => {
  io.daily.mockReset().mockImplementation(async (date) => [row(date)])
})
describe('TWSE margin range attribution through real wrappers', () => {
  it.each([0, 3, 6])(
    'shape-mismatch on requested index %i keeps economic date, discards official rows',
    async (index) => {
      io.daily.mockImplementation(async (date) => {
        if (date === days[index]) throw shape()
        return [row(date)]
      })
      const result = await fetchMarginFromOfficialSourceResult('2330', options)
      expect(result.data).toBeNull()
      expect(result.rows).toEqual([])
      expect(result.provenance).toMatchObject({
        source: 'fallback',
        freshness: 'fallback',
        fallbackReason: 'twse-failed',
      })
      expect(result.errors).toEqual([{ date: days[index], reason: 'shape-mismatch' }])
      partition(result.rangeCoverage)
      expect(result.rangeCoverage.failed).toEqual([days[index]])
      expect(result.rangeCoverage.stopReason).toBe('failfast')
      for (const date of result.rangeCoverage.notAttempted) {
        expect(io.daily.mock.calls.some(([day]) => date === day)).toBe(false)
      }
      expect(classifyChipSourceResult(result).source).toMatchObject({
        status: 'failed',
        errors: result.errors,
        rangeCoverage: result.rangeCoverage,
      })
    }
  )
  it.each([
    [Object.assign(new Error('upstream'), { status: 503 }), 'http-5xx'],
    [Object.assign(new Error('deadline'), { reason: 'timeout', name: 'TimeoutError' }), 'timeout'],
    [Object.assign(new Error('cancelled'), { name: 'AbortError' }), 'timeout'],
  ])('keeps structured transport reason %s', async (error, reason) => {
    io.daily.mockRejectedValue(error)
    const result = await fetchMarginFromOfficialSourceResult('2330', options)
    expect(result.errors).toEqual(days.slice(0, 4).map((date) => ({ date, reason })))
    partition(result.rangeCoverage)
    expect(result.rangeCoverage.notAttempted).toEqual(days.slice(4))
  })
  it('waits for in-flight success and late rejection; no new dates after hard failure', async () => {
    const releases = new Map()
    io.daily.mockImplementation(
      (date) => new Promise((resolve, reject) => releases.set(date, { resolve, reject }))
    )
    const pending = fetchMarginFromOfficialSourceResult('2330', options)
    expect([...releases.keys()]).toEqual(days.slice(0, 4))
    releases.get(days[0]).reject(shape())
    await Promise.resolve()
    releases.get(days[1]).resolve([row(days[1])])
    releases.get(days[2]).reject(Object.assign(new Error('503'), { status: 503 }))
    releases.get(days[3]).resolve([])
    const result = await pending
    expect(result.errors).toEqual([
      { date: days[0], reason: 'shape-mismatch' },
      { date: days[2], reason: 'http-5xx' },
    ])
    expect(result.rangeCoverage).toEqual({
      source: 'twse',
      requestedDays: days,
      attempted: days.slice(0, 4),
      succeeded: [days[1], days[3]],
      absence: [days[3]],
      failed: [days[0], days[2]],
      notAttempted: days.slice(4),
      stopReason: 'failfast',
    })
    expect(io.daily).toHaveBeenCalledTimes(4)
    expect(result.data).toBeNull()
  })
  it('successful range includes legal weekend empty in succeeded without manufacturing rows', async () => {
    io.daily.mockImplementation(async (date) => (days.slice(5).includes(date) ? [] : [row(date)]))
    const result = await fetchMarginFromOfficialSourceResult('2330', options)
    expect(result.data).toHaveLength(5)
    expect(result.errors).toEqual([])
    expect(result.isPartial).toBe(false)
    expect(result.rangeCoverage).toEqual({
      source: 'twse',
      requestedDays: days,
      attempted: days,
      succeeded: days,
      absence: days.slice(5),
      failed: [],
      notAttempted: [],
      stopReason: null,
    })
    expect(classifyChipSourceResult(result).source.status).toBe('ok')
  })
  it('all legal empty range is empty, not failed', async () => {
    io.daily.mockResolvedValue([])
    const result = await fetchMarginFromOfficialSourceResult('2330', options)
    expect(result.errors).toEqual([])
    expect(result.rangeCoverage.succeeded).toEqual(days)
    expect(classifyChipSourceResult(result).source.status).toBe('empty')
  })
  it('single day success/typed rejection retain legacy contract without range metadata', async () => {
    const single = { ...options, startDate: days[6] }
    const success = await fetchMarginFromOfficialSourceResult('2330', single)
    expect(success.data).toHaveLength(1)
    expect(success.rangeCoverage).toBeUndefined()
    io.daily.mockRejectedValue(shape())
    const failed = await fetchMarginFromOfficialSourceResult('2330', single)
    expect(failed.errors).toEqual([{ date: null, reason: 'shape-mismatch' }])
    expect(failed.rangeCoverage).toBeUndefined()
  })
  it.each([true, false])(
    'FinMind fallback filled=%s retains errors/coverage through JSON SourceResult',
    async (filled) => {
      io.daily.mockRejectedValue(shape())
      const fallbackFetcher = vi.fn(async () => (filled ? [row(days[6])] : []))
      const rows = await fetchMarginWithFallback('2330', { ...options, fallbackFetcher })
      const result = createSourceResult(rows, rows.provenance)
      const serialized = JSON.parse(JSON.stringify(result))
      expect(fallbackFetcher).toHaveBeenCalledTimes(1)
      expect(serialized.provenance).toMatchObject({ source: 'finmind', freshness: 'fallback' })
      expect(serialized.errors).toEqual(
        days.slice(0, 4).map((date) => ({ date, reason: 'shape-mismatch' }))
      )
      partition(serialized.rangeCoverage)
      expect(classifyChipSourceResult(serialized).source.status).toBe(filled ? 'partial' : 'failed')
    }
  )
  it('without fallbackFetcher legacy empty still keeps range evidence', async () => {
    io.daily.mockRejectedValue(shape())
    const rows = await fetchMarginWithFallback('2330', options)
    expect(rows).toEqual([])
    expect(rows.provenance).toMatchObject({
      source: 'finmind',
      freshness: 'fallback',
      fallbackReason: 'twse-failed',
    })
    expect(rows.errors).toHaveLength(4)
    partition(rows.rangeCoverage)
  })
  it('stock source adapter retains inherited metadata on empty array', async () => {
    io.daily.mockRejectedValue(shape())
    const result = await twseMarginSourceAdapter.fetch({ stockCode: '2330', ...options })
    expect(result.errors).toHaveLength(4)
    partition(result.rangeCoverage)
  })
  it('unknown transport rejection is bounded to failure vocabulary', async () => {
    io.daily.mockRejectedValue(new Error('ECONNRESET secret-url'))
    const result = await fetchMarginFromOfficialSourceResult('2330', options)
    expect(result.errors.every(({ reason }) => reason === 'twse-failed')).toBe(true)
  })
  it('FinMind fallbackFetcher rejection still rejects instead of returning official partial rows', async () => {
    io.daily.mockRejectedValue(shape())
    await expect(
      fetchMarginWithFallback('2330', {
        ...options,
        fallbackFetcher: async () => {
          throw new Error('FinMind down')
        },
      })
    ).rejects.toThrow('FinMind down')
  })
  it.each(['empty', 'degraded', 'success'])(
    'auto OTC %s retains TWSE attempt attribution without changing row selection',
    async (mode) => {
      io.daily.mockRejectedValue(shape())
      const fetchImpl = vi.fn(async (input) => {
        if (mode === 'degraded') throw new Error('OTC daily failed')
        const payloadDate = new URL(String(input)).searchParams.get('date').replaceAll('/', '')
        return {
          ok: true,
          status: 200,
          json: async () => ({
            tables: [
              {
                date: payloadDate,
                data: mode === 'success' ? [['2330', '台積電', '100', '10', '5', '0', '105']] : [],
              },
            ],
          }),
        }
      })
      const result = await fetchMarginFromOfficialSourceResult('2330', {
        ...options,
        market: 'auto',
        fetchImpl,
        retryProfile: 'range',
      })
      const officialErrors = days.slice(0, 4).map((date) => ({ date, reason: 'shape-mismatch' }))
      expect(result.errors).toEqual(mode === 'success' ? [] : officialErrors)
      partition(result.rangeCoverage)
      expect(result.data?.length || 0).toBe(mode === 'success' ? 7 : 0)
      if (mode === 'success') {
        expect(result.provenance.source).toBe('tpex')
        expect(result.data.map((row) => row.date)).toEqual([...days].reverse())
        expect(result.rangeCoverage.errors).toEqual(officialErrors)
        expect(result.isPartial).toBe(false)
        expect(classifyChipSourceResult(result).source.status).toBe('ok')
      }
    }
  )
  it('direct over-cap range exposes original request and skipped span without extra requests', async () => {
    const result = await fetchMarginFromOfficialSourceResult('2330', {
      market: 'listed',
      startDate: '2026-01-01',
      endDate: '2026-04-10',
    })
    expect(io.daily).toHaveBeenCalledTimes(92)
    expect(result.data).toHaveLength(92)
    expect(result.rangeCoverage.requestedDays).toHaveLength(92)
    expect(result.rangeCoverage.requestedRange).toEqual({
      startDate: '2026-01-01',
      endDate: '2026-04-10',
    })
    expect(result.rangeCoverage.requestedDayCount).toBe(100)
    expect(result.rangeCoverage.notAttemptedByCap).toEqual({
      startDate: '2026-01-01',
      endDate: '2026-01-08',
      count: 8,
      reason: 'fanout-cap',
    })
    expect(result.rangeCoverage.notAttempted).toEqual([])
    expect(result.errors).toEqual([])
  })
  it('Claude M1: non-hard falsy rejection records errors without changing the legacy failfast predicate', async () => {
    io.daily.mockImplementation(async (date) => {
      if (date === days[3]) return Promise.reject(undefined)
      return [row(date)]
    })
    const result = await fetchMarginFromOfficialSourceResult('2330', options)
    expect(result.errors).toEqual([{ date: days[3], reason: 'twse-failed' }])
    expect(result.data).toHaveLength(6)
    expect(result.isPartial).toBe(true)
    expect(result.rangeCoverage).toMatchObject({
      failed: [days[3]],
      notAttempted: [],
      stopReason: null,
    })
  })
  it('Claude M2: reverse rejection completion order still attributes economic dates in order', async () => {
    const releases = new Map()
    io.daily.mockImplementation(
      (date) => new Promise((resolve, reject) => releases.set(date, { resolve, reject }))
    )
    const pending = fetchMarginFromOfficialSourceResult('2330', options)
    releases.get(days[3]).reject(Object.assign(new Error('503'), { status: 503 }))
    await Promise.resolve()
    releases.get(days[1]).resolve([row(days[1])])
    releases.get(days[2]).resolve([])
    releases.get(days[0]).reject(shape())
    const result = await pending
    expect(result.errors).toEqual([
      { date: days[0], reason: 'shape-mismatch' },
      { date: days[3], reason: 'http-5xx' },
    ])
    expect(result.rangeCoverage.succeeded).toEqual([days[1], days[2]])
    expect(result.rangeCoverage.notAttempted).toEqual(days.slice(4))
    expect(io.daily).toHaveBeenCalledTimes(4)
  })
  it.each([false, true])(
    'legal empty weekend stays empty after fallback supplied=%s, not a synthetic TWSE failure',
    async (supplied) => {
      io.daily.mockResolvedValue([])
      const rows = await fetchMarginWithFallback('2330', {
        ...options,
        startDate: days[5],
        ...(supplied ? { fallbackFetcher: async () => [] } : {}),
      })
      const result = createSourceResult(rows, rows.provenance)
      expect(result.errors).toEqual([])
      expect(result.provenance).toMatchObject({ fallbackReason: null, freshness: 'live' })
      expect(result.rangeCoverage.failed).toEqual([])
      expect(result.rangeCoverage.succeeded).toEqual(days.slice(5))
      expect(classifyChipSourceResult(result).source.status).toBe('empty')
    }
  )
})
