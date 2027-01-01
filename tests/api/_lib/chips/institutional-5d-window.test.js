// @ts-check
// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSourceResult } from '../../../../src/lib/dataAdapters/sourceAdapter.js'
import { chipsRowDayCompleteness } from '../../../../src/lib/chipsDayCompleteness.js'

const io = vi.hoisted(() => ({
  instByCode: new Map(),
  marginByCode: new Map(),
  clock: 'jcv-runtime-utc-v1:11111111-1111-1111-1111-111111111111',
  stamp: '2026-01-01T00:00:00.000Z',
}))

vi.mock('../../../../src/lib/chipsCoreObservation.js', async (original) => ({
  ...(await original()),
  chipsObservationCompletion: () => ({
    clockAuthority: io.clock,
    builtCompletedAt: io.stamp,
  }),
}))

vi.mock('../../../../src/lib/dataAdapters/twseInstitutionalAdapter.js', () => ({
  fetchInstitutionalFromOfficialSourceResult: vi.fn(async (code) => {
    const rows = io.instByCode.get(code) || []
    const value = createSourceResult(
      rows,
      { source: 'tpex', freshness: 'live', fetchedAt: '2026-11-12T10:00:00.000Z' },
      { isPartial: false, errors: [] }
    )
    return {
      ...value,
      coreObservations: rows.map((raw) => ({
        schemaVersion: 1,
        provider: 'tpex',
        usedDate: raw.date,
        component: 'tpex:institutional',
        stockCode: code,
        observedAt: io.stamp,
        clockAuthority: io.clock,
        value: JSON.stringify(raw),
      })),
    }
  }),
}))

vi.mock('../../../../src/lib/dataAdapters/twseMarginAdapter.js', () => ({
  fetchMarginFromOfficialSourceResult: vi.fn(async (code) => {
    const rows = io.marginByCode.get(code) || []
    const value = createSourceResult(
      rows,
      { source: 'tpex', freshness: 'live', fetchedAt: '2026-11-12T10:00:00.000Z' },
      { isPartial: false, errors: [] }
    )
    return {
      ...value,
      coreObservations: rows.map((raw) => ({
        schemaVersion: 1,
        provider: 'tpex',
        usedDate: raw.date,
        component: 'tpex:margin',
        stockCode: code,
        observedAt: io.stamp,
        clockAuthority: io.clock,
        value: JSON.stringify(raw),
      })),
    }
  }),
}))

vi.mock('../../../../src/lib/dataAdapters/tdccLargeHolderAdapter.js', () => ({
  getTdccHoldingRowsForStock: vi.fn(async () => [
    { date: '2026-11-06', HoldingSharesLevel: 15, percent: 51 },
    { date: '2026-10-30', HoldingSharesLevel: 15, percent: 50 },
    { date: '2026-10-23', HoldingSharesLevel: 15, percent: 49 },
  ]),
}))

vi.mock('../../../../api/_lib/chips/focus-series.js', () => ({
  fetchChipPriceSeries: async () => ({ rows: [] }),
}))

vi.mock('../../../../api/_lib/chips/publication-check.js', async (original) => ({
  ...(await original()),
  readPublicationReadiness: async () => ({ listed: true, otc: true }),
}))

vi.mock('../../../../api/_lib/chips/retarget-day.js', () => ({
  readRetargetDay: async () => null,
  resetRetargetDaysForTest: () => {},
}))

import {
  buildHoldingChipRecord,
  computeStartDateForTrailingWindow,
} from '../../../../api/_lib/chips/build-record.js'
import { collectChipsSnapshots } from '../../../../api/cron/collect-chips.js'
import {
  createCoreBudget,
  readHoldingsDays,
  resetDayBuildAttemptsForTest,
} from '../../../../api/_lib/chips/holdings-day-reader.js'

const DAY = '2026-11-12'
const COMPLETE_DATES = ['2026-11-12', '2026-11-11', '2026-11-10', '2026-11-09', '2026-11-06']
const GAPPED_DATES = ['2026-11-12', '2026-11-11', '2026-11-10', '2026-11-09', '2026-11-05']
const START = computeStartDateForTrailingWindow(DAY, 9)

function makeInstRows(dates, foreignShares) {
  return dates.map((date) => ({
    date,
    foreign: foreignShares,
    investment: 100_000,
    dealer: 0,
  }))
}

function makeMarginRows(dates) {
  return dates.map((date, idx) => ({
    date,
    marginBalance: 10_000 + (dates.length - 1 - idx) * 100,
  }))
}

beforeEach(() => {
  resetDayBuildAttemptsForTest()
  io.instByCode.clear()
  io.marginByCode.clear()
  io.instByCode.set('2330', makeInstRows(COMPLETE_DATES, 200_000))
  io.instByCode.set('2317', makeInstRows(GAPPED_DATES, 200_000))
  io.marginByCode.set('2330', makeMarginRows(COMPLETE_DATES))
  io.marginByCode.set('2317', makeMarginRows(COMPLETE_DATES))
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('PD-92 chips single-stock missing day isolation', () => {
  it('one stock missing 11/06 (with ok upstream status) only nulls that stock and leaves the day & other stocks complete', async () => {
    const opts = {
      date: DAY,
      startDate: START,
      endDate: DAY,
      includePriceSanity: true,
      market: 'otc',
    }
    const row2330 = await buildHoldingChipRecord('2330', opts)
    const row2317 = await buildHoldingChipRecord('2317', opts)

    // 2330: complete 5 trading days → 5 * (200 + 100) = 1500 張
    expect(row2330.inst).toBe(1500)
    expect(row2330.asOfWindow.inst).toEqual(COMPLETE_DATES)
    expect(row2330.status).toBe('ok')

    // 2317: missing interior 11/06 (source still reports ok / errors: []) → null, 4-day window
    expect(row2317.sources.institutional.status).toBe('ok')
    expect(row2317.sources.institutional.errors).toEqual([])
    expect(row2317.inst).toBeNull()
    expect(row2317.institutional).toEqual({
      foreign: null,
      investment: null,
      dealer: null,
      total: null,
    })
    expect(row2317.asOfWindow.inst).toEqual(COMPLETE_DATES.slice(0, 4))
    expect(row2317.verdict).toBe('觀察')
    expect(row2317.reason).toBe('資料未齊 / 無明確訊號')
    expect(row2317.status).toBe('partial')

    // collectChipsSnapshots still succeeds and writes both records
    let stored = null
    const summary = await collectChipsSnapshots({
      trackedStocks: [
        { code: '2330', name: '台積電' },
        { code: '2317', name: '鴻海' },
      ],
      date: DAY,
      startDate: START,
      endDate: DAY,
      includePriceSanity: true,
      pauseMs: 0,
      buildRecord: (code, buildOpts) =>
        buildHoldingChipRecord(code, { ...buildOpts, market: 'otc' }),
      writeSnapshot: async (_date, payload) => {
        stored = payload
      },
      pruneSnapshots: async () => ({ deleted: [] }),
      logger: { info() {}, warn() {}, error() {} },
    })

    expect(summary.succeeded).toBe(1)
    expect(summary.coreDegraded).toBe(1)
    expect(summary.failed).toBe(1)
    expect(stored.holdings['2330'].inst).toBe(1500)
    expect(stored.holdings['2317'].inst).toBeNull()

    // readHoldingsDays: 2330 stays complete on DAY; only 2317 is unresolved.
    expect(chipsRowDayCompleteness(row2330, DAY).state).toBe('complete')
    expect(chipsRowDayCompleteness(row2317, DAY).state).toBe('unusable')
    const readerResult = await readHoldingsDays({
      codes: ['2330', '2317'],
      date: DAY,
      readCandidate: async (candidateDate) => ({
        payload: candidateDate === DAY ? stored : null,
        readError: null,
        storage: { degraded: false },
      }),
      inventory: async () => ({ dates: [DAY], probeFailed: false }),
      build: async (code, targetDate) =>
        buildHoldingChipRecord(code, {
          date: targetDate,
          startDate: START,
          endDate: targetDate,
          includePriceSanity: true,
          market: 'otc',
        }),
      persist: () => {},
      budget: createCoreBudget(Date.now()),
      isUsable: (row) => Boolean(row && Number.isFinite(row.inst) && Number.isFinite(row.margin)),
      maxBack: 2,
      inventoryLimit: 10,
    })

    expect(readerResult.sectionDay).toBe(DAY)
    expect(readerResult.dayCompleteness.rowDays['2330']).toBe(DAY)
    expect(readerResult.selected.get('2330')?.row.inst).toBe(1500)
    expect(readerResult.dayCompleteness.rowDays['2317']).toBeUndefined()
    expect(readerResult.dayCompleteness.codes['2317'].terminal).toBe('unresolved')
    expect(stored.holdings['2330'].status).toBe('ok')
  })
})
