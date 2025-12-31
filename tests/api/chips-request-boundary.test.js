// @vitest-environment node
// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { boundary, invoke, resetBoundary, snapshot } from '../support/chipsRequestBoundary.js'
import handler, { _resetHeldCatalogCacheForTest } from '../../api/chips-overview.js'

beforeEach(() => {
  resetBoundary()
  _resetHeldCatalogCacheForTest()
  vi.useFakeTimers({ toFake: ['Date'] })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// Literal oracles are independent of both handler and calendar implementation.
const matrix = [
  ['2026-06-13(Sat)', '2026-06-12', false],
  ['2026-06-14(Sun)', '2026-06-12', false],
  ['2026-09-25(Fri)', '2026-09-24', false],
  ['2026-09-28(Mon)', '2026-09-24', false],
  ['2026-02-12(Thu)', '2026-02-11', false],
  ['2026-02-13(Fri)', '2026-02-11', false],
  // Weekday is a writer-reachability control, not completeness proof; #1385 may change it.
  ['2026-06-15(Mon)', '2026-06-15', true],
]
describe('W1 #1374 real handler request boundary / mock I/O', () => {
  for (const [clock, expected, mayWrite] of matrix) {
    for (const mode of ['omitted', 'null']) {
      it(`${clock} ${mode}: bound/core/freshness/write`, async () => {
        vi.setSystemTime(new Date(`${clock.slice(0, 10)}T04:00:00.000Z`))
        const result = await invoke(handler, {
          portfolioId: 'me',
          codes: ['2330'],
          ...(mode === 'null' ? { date: null } : {}),
        })
        expect(result.status).toBe(200)
        expect(result.payload.date).toBe(expected)
        expect(result.payload.provenance.resolvedTradingDay).toBe(expected)
        expect(result.payload.meta.freshness.asOf).toBe(expected)
        expect(boundary.build).toHaveBeenCalledWith(
          '2330',
          expect.objectContaining({ date: expected, endDate: expected })
        )
        expect(boundary.write.mock.calls.map(([day]) => day)).toEqual(mayWrite ? [expected] : [])
      })
    }
  }
  it('2026-06-13(Sat) 01:00 Taipei = 2026-06-12(Fri) 17:00 UTC: Taipei clock bounds and forbids the write', async () => {
    vi.setSystemTime(new Date('2026-06-12T17:00:00.000Z'))
    const result = await invoke(handler, { portfolioId: 'me', codes: ['2330'] })
    expect(result.status).toBe(200)
    expect(result.payload.date).toBe('2026-06-12')
    expect(boundary.write.mock.calls.map(([day]) => day)).toEqual([])
  })
  it('explicit 2026-06-13(Sat) preserves date but never writes even on that Saturday', async () => {
    vi.setSystemTime(new Date('2026-06-13T04:00:00.000Z'))
    const result = await invoke(handler, { portfolioId: 'me', codes: ['2330'], date: '2026-06-13' })
    expect(result.status).toBe(200)
    expect(result.payload.date).toBe('2026-06-13')
    expect(boundary.write).not.toHaveBeenCalled()
  })
  it('explicit 2026-06-11(Thu) preserves historical upper bound and does not write', async () => {
    vi.setSystemTime(new Date('2026-06-15T04:00:00.000Z'))
    const result = await invoke(handler, { portfolioId: 'me', codes: ['2330'], date: '2026-06-11' })
    expect(result.status).toBe(200)
    expect(result.payload.date).toBe('2026-06-11')
    expect(boundary.write).not.toHaveBeenCalled()
  })
  for (const date of [
    '',
    '2026-02-31',
    true,
    false,
    0,
    '2026-06-11T12:00:00Z',
    ['2026-06-11', '2026-06-12'],
  ]) {
    it(`explicit invalid ${JSON.stringify(date)}: 400 before I/O`, async () => {
      const result = await invoke(handler, { portfolioId: 'me', codes: ['2330'], date })
      expect(result.status).toBe(400)
      expect(boundary.readMeta).not.toHaveBeenCalled()
      expect(boundary.build).not.toHaveBeenCalled()
      expect(boundary.write).not.toHaveBeenCalled()
    })
  }
  for (const bound of ['', 'invalid', '2026-06-13']) {
    it(`C4 invalid implicit bound ${JSON.stringify(bound)}: finite 503 and zero I/O`, async () => {
      vi.setSystemTime(new Date('2026-06-13T04:00:00.000Z'))
      boundary.boundOverride = bound
      const result = await invoke(handler, { portfolioId: 'me', codes: ['2330'] })
      expect(result.status).toBe(503)
      expect(result.payload.code).toBe('CHIPS_TRADING_DAY_UNAVAILABLE')
      for (const spy of [
        boundary.read,
        boundary.readMeta,
        boundary.list,
        boundary.readVersion,
        boundary.build,
        boundary.catalog,
        boundary.write,
        fetch,
      ])
        expect(spy).not.toHaveBeenCalled()
    })
  }
  it('request 2026-06-15(Mon), core 2026-06-11(Thu), sector 2026-06-12(Fri) retain three axes', async () => {
    vi.setSystemTime(new Date('2026-06-15T04:00:00.000Z'))
    boundary.snapshots.set('2026-06-11', snapshot('2026-06-11'))
    const sectorOnly = snapshot('2026-06-12')
    sectorOnly.holdings = null
    sectorOnly.focusSeriesByPortfolio = {}
    boundary.snapshots.set('2026-06-12', sectorOnly)
    boundary.build.mockRejectedValue(new Error('no live core'))
    const result = await invoke(handler, { portfolioId: 'me', codes: ['2330'], date: '2026-06-15' })
    expect(result.status).toBe(200)
    expect(result.payload.date).toBe('2026-06-15')
    expect(result.payload.provenance.resolvedTradingDay).toBe('2026-06-11')
    expect(result.payload.sectorFlow.resolvedTradingDay).toBe('2026-06-12')
    expect(boundary.write).not.toHaveBeenCalled()
  })
})
