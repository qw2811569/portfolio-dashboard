// @ts-check
// @vitest-environment node

import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSourceResult } from '../../../../src/lib/dataAdapters/sourceAdapter.js'
import {
  INSTITUTIONAL_WINDOW_DAYS,
  resolveInstitutionalTradingWindow,
} from '../../../../src/lib/institutionalUnits.js'
import { isTradingDay } from '../../../../src/lib/market.js'

const io = vi.hoisted(() => ({
  clock: 'jcv-runtime-utc-v1:11111111-1111-1111-1111-111111111111',
  stamp: '2026-01-01T00:00:00.000Z',
  publicationReadiness: { listed: true, otc: true },
  instAllRows: new Map(),
  marginAllRows: new Map(),
  priceAllRows: new Map(),
  instCalls: [],
  marginCalls: [],
  priceCalls: [],
}))

vi.mock('../../../../src/lib/chipsCoreObservation.js', async (original) => ({
  ...(await original()),
  chipsObservationCompletion: () => ({
    clockAuthority: io.clock,
    builtCompletedAt: io.stamp,
  }),
}))

vi.mock('../../../../api/_lib/require-portfolio.js', () => ({
  requirePortfolioOrLocalDev: () => ({}),
  PortfolioAccessError: class extends Error {},
}))

vi.mock('../../../../api/_lib/twse-market-data.js', () => ({
  fetchListedStocksCatalog: async () => [],
}))

vi.mock('../../../../api/_lib/chips/publication-check.js', async (original) => ({
  ...(await original()),
  readPublicationReadiness: async () => io.publicationReadiness,
}))

vi.mock('../../../../src/lib/dataAdapters/twseInstitutionalAdapter.js', () => ({
  fetchInstitutionalFromOfficialSourceResult: vi.fn(async (code, options = {}) => {
    io.instCalls.push({ code, startDate: options.startDate, endDate: options.endDate })
    const all = io.instAllRows.get(code) || []
    const rows = all.filter(
      (row) =>
        (!options.startDate || row.date >= options.startDate) &&
        (!options.endDate || row.date <= options.endDate)
    )
    const value = createSourceResult(
      rows,
      { source: 'twse', freshness: 'live', fetchedAt: io.stamp },
      { isPartial: false, errors: [] }
    )
    return {
      ...value,
      coreObservations: rows.map((raw) => ({
        schemaVersion: 1,
        provider: 'twse',
        usedDate: raw.date,
        component: 'twse:institutional',
        stockCode: code,
        observedAt: io.stamp,
        clockAuthority: io.clock,
        value: JSON.stringify(raw),
      })),
    }
  }),
}))

vi.mock('../../../../src/lib/dataAdapters/twseMarginAdapter.js', () => ({
  fetchMarginFromOfficialSourceResult: vi.fn(async (code, options = {}) => {
    io.marginCalls.push({ code, startDate: options.startDate, endDate: options.endDate })
    const all = io.marginAllRows.get(code) || []
    const rows = all.filter(
      (row) =>
        (!options.startDate || row.date >= options.startDate) &&
        (!options.endDate || row.date <= options.endDate)
    )
    const value = createSourceResult(
      rows,
      { source: 'twse', freshness: 'live', fetchedAt: io.stamp },
      { isPartial: false, errors: [] }
    )
    return {
      ...value,
      coreObservations: rows.map((raw) => ({
        schemaVersion: 1,
        provider: 'twse',
        usedDate: raw.date,
        component: 'twse:margin',
        stockCode: code,
        observedAt: io.stamp,
        clockAuthority: io.clock,
        value: JSON.stringify(raw),
      })),
    }
  }),
}))

vi.mock('../../../../src/lib/dataAdapters/tdccLargeHolderAdapter.js', () => ({
  getTdccHoldingRowsForStock: vi.fn(async () => []),
}))

vi.mock('../../../../api/_lib/chips/focus-series.js', async (original) => {
  const actual = await original()
  return {
    ...actual,
    fetchChipPriceSeries: vi.fn(async (code, options = {}) => {
      io.priceCalls.push({ code, startDate: options.startDate, endDate: options.endDate })
      const all = io.priceAllRows.get(code) || []
      const rows = all.filter(
        (row) =>
          (!options.startDate || row.date >= options.startDate) &&
          (!options.endDate || row.date <= options.endDate)
      )
      return { rows, error: null }
    }),
  }
})

import {
  buildHoldingChipDomain,
  buildHoldingChipRecord,
  computeChipsPriceWindowStartDate,
  computeChipsWindowStartDate,
  computeStartDateForTrailingTradingWindow,
  computeStartDateForTrailingWindow,
  PRICE_SANITY_CALENDAR_DAYS_BACK,
  recordHasUsableCoreSignals,
} from '../../../../api/_lib/chips/build-record.js'
import { computeFocusSeriesByPortfolio } from '../../../../api/_lib/chips/focus-cron.js'
import {
  isDayCompleteForRequest,
  resetDayBuildAttemptsForTest,
} from '../../../../api/_lib/chips/holdings-day-reader.js'
import chipsOverviewHandler, {
  __internal as chipsOverviewInternal,
} from '../../../../api/chips-overview.js'
import {
  collectChipsSnapshots,
  computeTrailingTradingDates,
  runCollectChipsJob,
} from '../../../../api/cron/collect-chips.js'
import { buildFinmindReconcileInput } from '../../../../scripts/chips-correctness-cron.mjs'

function enumerateTradingDays(fromIso, toIso) {
  const out = []
  const cursor = new Date(`${fromIso}T00:00:00Z`)
  const end = new Date(`${toIso}T00:00:00Z`)
  while (cursor <= end) {
    const iso = cursor.toISOString().slice(0, 10)
    if (isTradingDay(iso)) out.push(iso)
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return out
}

function countTradingDaysInclusive(startIso, endIso) {
  return enumerateTradingDays(startIso, endIso).length
}

function seedSeries(code, fromIso, toIso, { omitInstDates = [] } = {}) {
  const omitted = new Set(omitInstDates)
  const tradingDays = enumerateTradingDays(fromIso, toIso)
  io.instAllRows.set(
    code,
    tradingDays
      .filter((date) => !omitted.has(date))
      .map((date) => ({
        date,
        foreign: 200_000,
        investment: 100_000,
        dealer: 0,
      }))
  )
  io.marginAllRows.set(
    code,
    tradingDays.map((date, idx) => ({
      date,
      marginBalance: 10_000 + idx * 50,
    }))
  )
  io.priceAllRows.set(
    code,
    tradingDays.map((date, idx) => ({
      date,
      close: 100 + idx * 0.5,
    }))
  )
}

async function callOverview(body) {
  const response = {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(key, value) {
      this.headers[key] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.body = payload
      return this
    },
    end() {
      return this
    },
  }
  await chipsOverviewHandler({ method: 'POST', body, headers: {} }, response)
  await chipsOverviewInternal.waitForBackgroundMerges()
  return response
}

const POST_HOLIDAY_2027_DATES = [
  '2027-02-11',
  '2027-02-12',
  '2027-02-15',
  '2027-02-16',
  '2027-04-12',
]

let tmpDir

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  resetDayBuildAttemptsForTest()
  io.publicationReadiness = { listed: true, otc: true }
  io.instAllRows.clear()
  io.marginAllRows.clear()
  io.priceAllRows.clear()
  io.instCalls.length = 0
  io.marginCalls.length = 0
  io.priceCalls.length = 0
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'pd-lunar-window-'))
  vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', tmpDir)
  vi.stubEnv('CHIPS_SNAPSHOT_DATA_DIR', '')
})

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rm(tmpDir, { recursive: true, force: true })
})

describe('PD-95 L1 · 2026–2027 exhaustive trading-day window parity', () => {
  it('differs from 9 calendar days ONLY on the 9 trading days that cannot fit 5 trading days', () => {
    const tradingDays = enumerateTradingDays('2026-01-01', '2027-12-31')
    expect(tradingDays.length).toBeGreaterThan(450)

    const changed = []
    for (const day of tradingDays) {
      const legacyStart = computeStartDateForTrailingWindow(day, 9)
      const nextStart = computeChipsWindowStartDate(day)
      const legacyCount = countTradingDaysInclusive(legacyStart, day)
      const nextCount = countTradingDaysInclusive(nextStart, day)

      expect(nextCount).toBeGreaterThanOrEqual(5)
      if (nextStart !== legacyStart) {
        expect(legacyCount).toBeLessThan(5)
        expect(nextCount).toBe(5)
        changed.push(day)
      } else {
        expect(legacyCount).toBeGreaterThanOrEqual(5)
      }
    }

    expect(changed).toEqual([
      '2026-02-23',
      '2026-02-24',
      '2026-02-25',
      '2026-02-26',
      '2027-02-11',
      '2027-02-12',
      '2027-02-15',
      '2027-02-16',
      '2027-04-12',
    ])
  })

  it('extends the 14-day price/focus window ONLY on the 10 post-LNY days short of 6 trading days', () => {
    const tradingDays = enumerateTradingDays('2026-01-01', '2027-12-31')
    const changed = []
    for (const day of tradingDays) {
      const legacyStart = computeStartDateForTrailingWindow(day, PRICE_SANITY_CALENDAR_DAYS_BACK)
      const nextStart = computeChipsPriceWindowStartDate(day)
      const legacyCount = countTradingDaysInclusive(legacyStart, day)
      const nextCount = countTradingDaysInclusive(nextStart, day)

      expect(nextCount).toBeGreaterThanOrEqual(6)
      if (nextStart !== legacyStart) {
        expect(legacyCount).toBeLessThan(6)
        expect(nextCount).toBe(6)
        changed.push(day)
      } else {
        expect(legacyCount).toBeGreaterThanOrEqual(6)
      }
    }

    expect(changed).toEqual([
      '2026-02-23',
      '2026-02-24',
      '2026-02-25',
      '2026-02-26',
      '2026-03-02',
      '2027-02-11',
      '2027-02-12',
      '2027-02-15',
      '2027-02-16',
      '2027-02-17',
    ])
  })

  it('matches computeTrailingTradingDates and resolveInstitutionalTradingWindow on every 2026–2027 trading day', () => {
    const tradingDays = enumerateTradingDays('2026-01-01', '2027-12-31')
    const diffs = []
    for (const day of tradingDays) {
      const twseFive = computeTrailingTradingDates(day, INSTITUTIONAL_WINDOW_DAYS)
      const sharedFive = resolveInstitutionalTradingWindow(
        [{ date: day }],
        INSTITUTIONAL_WINDOW_DAYS
      )
        .expectedDates.slice()
        .reverse()
      if (JSON.stringify(twseFive) !== JSON.stringify(sharedFive)) {
        diffs.push({ day, twseFive, sharedFive })
      }
    }
    expect(diffs).toEqual([])
  })

  it('matches legacy 9-day and 14-day formulas identically on every trading day from 2026-11-09 through 2027-02-10', () => {
    const existingSnapshotRange = enumerateTradingDays('2026-11-09', '2027-02-10')
    expect(existingSnapshotRange.length).toBeGreaterThan(50)
    for (const day of existingSnapshotRange) {
      expect(computeChipsWindowStartDate(day)).toBe(computeStartDateForTrailingWindow(day, 9))
      expect(computeChipsPriceWindowStartDate(day)).toBe(
        computeStartDateForTrailingWindow(day, PRICE_SANITY_CALENDAR_DAYS_BACK)
      )
    }
  })

  it('guards uncovered calendar years so missing holiday tables keep the pure calendar window', async () => {
    // Removing hasCalendarCoverage(endIso) alone lets 2028-01-03 walk back into covered 2027 → 2027-12-27.
    expect(computeStartDateForTrailingTradingWindow('2028-01-03', 3, 5)).toBe('2027-12-31')
    // Removing hasCalendarCoverage(tradingStart) alone lets 2021-01-04 walk into uncovered 2020 → 2020-12-28.
    expect(computeStartDateForTrailingTradingWindow('2021-01-04', 5, 5)).toBe('2020-12-30')
    // Both end and 5th weekday sit in uncovered 2028 (caught by the tradingStart guard even if endIso guard is removed; removing both → 2028-02-04).
    expect(computeStartDateForTrailingTradingWindow('2028-02-10', 3, 5)).toBe('2028-02-07')

    const day = '2028-02-10'
    expect(computeChipsWindowStartDate(day)).toBe('2028-02-01')
    expect(computeChipsPriceWindowStartDate(day)).toBe('2028-01-27')

    io.instAllRows.set('2330', [
      { date: '2028-02-09', foreign: 200_000, investment: 100_000, dealer: 0 },
      { date: '2028-02-10', foreign: 200_000, investment: 100_000, dealer: 0 },
    ])
    io.marginAllRows.set('2330', [
      { date: '2028-02-09', marginBalance: 10_000 },
      { date: '2028-02-10', marginBalance: 10_050 },
    ])

    const record = await buildHoldingChipRecord('2330', {
      date: day,
      startDate: computeChipsWindowStartDate(day),
      endDate: day,
      includePriceSanity: true,
    })

    expect(record.inst).toBeNull()
    expect(record.margin).toBeNull()
    expect(record.verdict).toBe('觀察')
    expect(record.reason).toBe('資料未齊 / 無明確訊號')
    expect(recordHasUsableCoreSignals(record)).toBe(false)
  })
})

describe('PD-95 L1 · end-to-end collect-chips + chips-overview + reconcile on 2027 long holidays', () => {
  it.each(POST_HOLIDAY_2027_DATES)(
    'produces valid 5-day chips, serves exact day on chips-overview, and reconciles cleanly on %s',
    async (day) => {
      const now = new Date(`${day}T22:00:00+08:00`)
      vi.setSystemTime(now)
      seedSeries('2330', '2027-01-15', '2027-04-20')

      const summary = await collectChipsSnapshots({
        trackedStocks: [{ code: '2330', name: '台積電', type: '股票' }],
        now,
        pauseMs: 0,
        pruneSnapshots: async () => ({ deleted: [] }),
        logger: { info() {}, warn() {}, error() {} },
      })

      expect(summary.date).toBe(day)
      expect(summary.succeeded).toBe(1)
      expect(summary.failed).toBe(0)
      expect(io.priceCalls.at(-1)?.startDate).toBe(computeChipsPriceWindowStartDate(day))

      const res = await callOverview({ portfolioId: 'me', codes: ['2330'], date: day })
      expect(res.statusCode).toBe(200)
      expect(res.body.date).toBe(day)
      expect(res.body.meta.cacheHit).toBe(true)
      expect(res.body.meta.snapshotDate).toBe(day)
      expect(res.body.provenance.resolvedTradingDay).toBe(day)
      expect(res.body.holdings).toHaveLength(1)
      expect(res.body.holdings[0].inst).toBe(1500)
      expect(Number.isFinite(res.body.holdings[0].margin)).toBe(true)
      expect(res.body.holdings[0].asOf.inst).toBe(day)
      expect(res.body.holdings[0].asOfWindow.inst).toHaveLength(5)

      const snapshotForReconcile = {
        date: day,
        holdings: { 2330: res.body.holdings[0] },
      }
      const finmindInst = io.instAllRows.get('2330')
      const finmindMargin = io.marginAllRows.get('2330')
      const reconciled = await buildFinmindReconcileInput(snapshotForReconcile, {
        targetDate: day,
        pauseMs: 0,
        fetchInstitutional: async (code, startDate, endDate) =>
          finmindInst
            .filter((r) => r.date >= startDate && r.date <= endDate)
            .flatMap((r) => [
              { date: r.date, stock_id: code, name: 'Foreign_Investor', buy: r.foreign, sell: 0 },
              {
                date: r.date,
                stock_id: code,
                name: 'Investment_Trust',
                buy: r.investment,
                sell: 0,
              },
              { date: r.date, stock_id: code, name: 'Dealer_self', buy: r.dealer, sell: 0 },
            ]),
        fetchMargin: async (_code, startDate, endDate) =>
          finmindMargin
            .filter((r) => r.date >= startDate && r.date <= endDate)
            .map((r) => ({ date: r.date, MarginPurchaseTodayBalance: r.marginBalance })),
      })

      expect(reconciled.stats.windowStart).toBe(computeChipsWindowStartDate(day))
      expect(reconciled.stats.instChecked).toBe(1)
      expect(reconciled.stats.marginChecked).toBe(1)
      expect(reconciled.stats.windowGap).toBe(0)
      expect(reconciled.finmindByCode['2330'].inst).toBe(1500)
    }
  )

  it.each(POST_HOLIDAY_2027_DATES)(
    'keeps 5-day institutional sum null when the source genuinely misses one trading day on %s',
    async (day) => {
      const now = new Date(`${day}T22:00:00+08:00`)
      vi.setSystemTime(now)
      const windowStart = computeChipsWindowStartDate(day)
      const windowDays = enumerateTradingDays(windowStart, day)
      const interiorMissing = windowDays[windowDays.length - 3]
      seedSeries('2330', '2027-01-15', '2027-04-20', { omitInstDates: [interiorMissing] })

      const record = await buildHoldingChipRecord('2330', {
        date: day,
        startDate: windowStart,
        endDate: day,
        includePriceSanity: true,
      })

      expect(record.inst).toBeNull()
      expect(record.institutional.total).toBeNull()
      expect(record.asOfWindow.inst).toHaveLength(4)
      expect(record.asOfWindow.inst).not.toContain(interiorMissing)
    }
  )

  it('wires runCollectChipsJob focus phase to the 6-trading-day price window on 2027-02-11 without precomputed priceStartDate', async () => {
    const day = '2027-02-11'
    const now = new Date(`${day}T22:00:00+08:00`)
    vi.setSystemTime(now)
    seedSeries('2330', '2027-01-15', '2027-02-11')

    let capturedFocusStart = null
    let patchedFocus = null
    const jobResult = await runCollectChipsJob({
      now,
      date: day,
      pauseMs: 0,
      withCronLock: (_name, _opts, work) => work(),
      markCronSuccessImpl: async () => {},
      markCronFailureImpl: async () => {},
      pruneSnapshots: async () => ({ deleted: [] }),
      buildSectorFlow: async () => ({ rows: [] }),
      logger: { info() {}, warn() {}, error() {} },
      loadTrackedStocks: async () => ({
        trackedStocks: [{ code: '2330', name: '台積電', type: '股票' }],
        records: [
          {
            portfolioId: 'me',
            trackedStocks: [{ code: '2330', name: '台積電', type: '股票' }],
          },
        ],
        activePortfolioIds: ['me'],
      }),
      computeFocus: async (input) => {
        capturedFocusStart = input.startDate
        return computeFocusSeriesByPortfolio(input)
      },
      patchSnapshot: async (_date, fields) => {
        if (fields.focusSeriesByPortfolio) patchedFocus = fields.focusSeriesByPortfolio
      },
    })

    expect(jobResult.status).toBe(200)
    expect(capturedFocusStart).toBe('2027-01-26')
    expect(patchedFocus?.me).not.toBeNull()
    expect(patchedFocus?.me.provenance.coverage.judged).toBe(1)
  })

  it('wires both buildHoldingChipDomain and buildHoldingChipRecord default priceStartDate on 2027-02-11', async () => {
    const day = '2027-02-11'
    vi.setSystemTime(new Date(`${day}T22:00:00+08:00`))
    seedSeries('2330', '2027-01-15', '2027-02-11')

    const domain = buildHoldingChipDomain('2330', {
      date: day,
      startDate: '2027-01-27',
      endDate: day,
      includePriceSanity: true,
    })
    expect(domain.priceStartDate).toBe('2027-01-26')

    io.priceCalls.length = 0
    const record = await buildHoldingChipRecord('2330', {
      date: day,
      startDate: '2027-01-27',
      endDate: day,
      includePriceSanity: true,
    })
    expect(io.priceCalls.at(-1)).toEqual({
      code: '2330',
      startDate: '2027-01-26',
      endDate: day,
    })
    expect(record.coreBuild.domain.priceStartDate).toBe('2027-01-26')
    expect(Number.isFinite(record.priceWindowDeltaPct)).toBe(true)
  })
})

describe('PD-95 L1 · four paths + reconcile agree on startDate', () => {
  it.each([
    { day: '2026-06-15', nextDay: '2026-06-16' },
    { day: '2027-02-11', nextDay: '2027-02-12' },
    { day: '2027-04-12', nextDay: '2027-04-13' },
  ])(
    'collect-chips, chips-overview, holdings-day-reader, retarget-day and reconcile agree on $day',
    async ({ day, nextDay }) => {
      const expected = computeChipsWindowStartDate(day)
      const now = new Date(`${day}T22:00:00+08:00`)
      vi.setSystemTime(now)
      seedSeries('2330', '2026-05-01', '2027-04-20')

      // 1) collect-chips
      let cronRow = null
      await collectChipsSnapshots({
        trackedStocks: [{ code: '2330', name: '台積電', type: '股票' }],
        now,
        pauseMs: 0,
        writeSnapshot: async (_d, payload) => {
          cronRow = payload.holdings['2330']
        },
        pruneSnapshots: async () => ({ deleted: [] }),
        logger: { info() {}, warn() {}, error() {} },
      })
      const collectStart = io.instCalls.at(-1)?.startDate

      // 2) chips-overview live path (empty snapshot dir)
      io.instCalls.length = 0
      const liveRes = await callOverview({ portfolioId: 'me', codes: ['2330'], date: day })
      expect(liveRes.statusCode).toBe(200)
      const overviewStart = io.instCalls.find((c) => c.endDate === day)?.startDate

      // 3) holdings-day-reader domain check
      expect(isDayCompleteForRequest(cronRow, '2330', day)).toBe(true)
      const wrongStartRow = {
        ...cronRow,
        coreBuild: {
          ...cronRow.coreBuild,
          domain: { ...cronRow.coreBuild.domain, requestedStartDate: '2025-01-01' },
        },
      }
      expect(isDayCompleteForRequest(wrongStartRow, '2330', day)).toBe(false)

      // 4) Phase E retarget path exercised through the real chips-overview handler
      //    when nextDay is unpublished and retargets back to `day`. Verifies the
      //    actual fetch window and retarget-live → retarget-memo flow; note that
      //    retarget-day.js's internal memo key is a cache identifier only and does
      //    not affect the returned row (reverting retarget-day.js alone keeps this green).
      resetDayBuildAttemptsForTest()
      const retargetDir = await mkdtemp(path.join(os.tmpdir(), 'pd-lunar-retarget-'))
      vi.stubEnv('STORAGE_LOCAL_DATA_DIR', retargetDir)
      vi.setSystemTime(new Date(`${nextDay}T10:00:00+08:00`))
      io.publicationReadiness = { listed: false, otc: false }
      io.instCalls.length = 0
      try {
        const retarget1 = await callOverview({ portfolioId: 'me', codes: ['2330'], date: nextDay })
        expect(retarget1.statusCode).toBe(200)
        expect(retarget1.body.meta.sections.holdings.dayCompleteness.codes['2330'].terminal).toBe(
          'retarget-live'
        )
        expect(retarget1.body.meta.sections.holdings.dayCompleteness.rowDays['2330']).toBe(day)
        expect(retarget1.body.holdings[0].inst).toBe(1500)
        const retargetStart = io.instCalls.find((c) => c.endDate === day)?.startDate

        const retarget2 = await callOverview({ portfolioId: 'me', codes: ['2330'], date: nextDay })
        expect(retarget2.statusCode).toBe(200)
        expect(retarget2.body.meta.sections.holdings.dayCompleteness.codes['2330'].terminal).toBe(
          'retarget-memo'
        )
        expect(retargetStart).toBe(expected)
      } finally {
        vi.stubEnv('STORAGE_LOCAL_DATA_DIR', tmpDir)
        await rm(retargetDir, { recursive: true, force: true })
      }

      // 5) chips-correctness-cron reconcile path
      const reconciled = await buildFinmindReconcileInput(
        { date: day, holdings: { 2330: cronRow } },
        {
          targetDate: day,
          pauseMs: 0,
          fetchInstitutional: async () => [],
          fetchMargin: async () => [],
        }
      )

      expect(collectStart).toBe(expected)
      expect(overviewStart).toBe(expected)
      expect(cronRow.coreBuild.domain.requestedStartDate).toBe(expected)
      expect(reconciled.stats.windowStart).toBe(expected)
    }
  )
})

describe('PD-95 L1 · calendar scenarios (ordinary, post-holiday, cross-year, typhoon)', () => {
  it.each([
    {
      label: 'ordinary week',
      day: '2026-06-10',
      expectedStart: '2026-06-01',
      expectedWindow: ['2026-06-10', '2026-06-09', '2026-06-08', '2026-06-05', '2026-06-04'],
    },
    {
      label: 'post-Lunar-New-Year',
      day: '2027-02-11',
      expectedStart: '2027-01-27',
      expectedWindow: ['2027-02-11', '2027-02-01', '2027-01-29', '2027-01-28', '2027-01-27'],
    },
    {
      label: 'cross-year Dec 31',
      day: '2026-12-31',
      expectedStart: '2026-12-22',
      expectedWindow: ['2026-12-31', '2026-12-30', '2026-12-29', '2026-12-28', '2026-12-24'],
    },
    {
      label: 'cross-year Jan 4',
      day: '2027-01-04',
      expectedStart: '2026-12-26',
      expectedWindow: ['2027-01-04', '2026-12-31', '2026-12-30', '2026-12-29', '2026-12-28'],
    },
    {
      label: 'typhoon emergency closure (2026-10-23) + holiday (2026-10-26)',
      day: '2026-10-27',
      expectedStart: '2026-10-18',
      expectedWindow: ['2026-10-27', '2026-10-22', '2026-10-21', '2026-10-20', '2026-10-19'],
    },
  ])('$label ($day)', async ({ day, expectedStart, expectedWindow }) => {
    const now = new Date(`${day}T22:00:00+08:00`)
    vi.setSystemTime(now)
    seedSeries('2330', '2026-05-15', '2027-03-01')

    expect(computeChipsWindowStartDate(day)).toBe(expectedStart)

    const summary = await collectChipsSnapshots({
      trackedStocks: [{ code: '2330', name: '台積電', type: '股票' }],
      now,
      pauseMs: 0,
      pruneSnapshots: async () => ({ deleted: [] }),
      logger: { info() {}, warn() {}, error() {} },
    })
    expect(summary.succeeded).toBe(1)

    const res = await callOverview({ portfolioId: 'me', codes: ['2330'], date: day })
    expect(res.statusCode).toBe(200)
    expect(res.body.meta.cacheHit).toBe(true)
    expect(res.body.holdings[0].inst).toBe(1500)
    expect(res.body.holdings[0].asOfWindow.inst).toEqual(expectedWindow)
  })
})
