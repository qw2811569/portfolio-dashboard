// @ts-check
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/holdingDetailDossier.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    buildValuationSlice: vi.fn((...args) => actual.buildValuationSlice(...args)),
  }
})

import { buildValuationSlice } from '../../src/lib/holdingDetailDossier.js'
import {
  buildColdStartDossierSummary,
  buildDailyHoldingDossierContext,
  buildFinMindChipContext,
} from '../../src/lib/dossierUtils.js'
import {
  buildTaiwanMarketSignals,
  formatTaiwanMarketSignals,
} from '../../src/lib/dailyAnalysisRuntime.js'
import { buildBudgetedHoldingSummary } from '../../src/lib/promptBudget.js'
import { buildBatchTargetContextLines } from '../../src/lib/stockSignalsBatch.js'
import { isTradingDay } from '../../src/lib/market.js'

function collectPrevTradingDates(latestDate, count) {
  if (typeof latestDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(latestDate)) return []
  const cursor = new Date(`${latestDate}T00:00:00Z`)
  if (Number.isNaN(cursor.getTime()) || cursor.toISOString().slice(0, 10) !== latestDate) return []
  const dates = []
  for (let i = 0; i < 30 && dates.length < count; i += 1) {
    const iso = cursor.toISOString().slice(0, 10)
    if (isTradingDay(iso)) dates.push(iso)
    cursor.setUTCDate(cursor.getUTCDate() - 1)
  }
  return dates
}

const TEST_CODE = '9001'
const TEST_NAME = '測試甲'

function makeDailyFinMind(latestDate, prevDate) {
  const windowDates = collectPrevTradingDates(latestDate, 5)
  const institutional =
    windowDates.length === 5
      ? [
          { date: windowDates[0], foreign: 80_000, investment: 20_000, dealer: -5_000 },
          { date: windowDates[1], foreign: 40_000, investment: 10_000, dealer: -5_000 },
          ...windowDates.slice(2).map((date) => ({ date, foreign: 0, investment: 0, dealer: 0 })),
        ]
      : [
          { date: latestDate, foreign: 80_000, investment: 20_000, dealer: -5_000 },
          { date: prevDate, foreign: 40_000, investment: 10_000, dealer: -5_000 },
        ]
  return {
    institutional,
    valuation: [{ date: latestDate, per: 15.0, pbr: 2.1, dividendYield: 3.25 }],
    margin: [
      { date: latestDate, marginBalance: 1050 },
      { date: prevDate, marginBalance: 1000 },
    ],
    shareholding: [
      { date: latestDate, foreignShareRatio: 12.34 },
      { date: prevDate, foreignShareRatio: 12.29 },
    ],
  }
}

function makeDossier(finmind) {
  return {
    code: TEST_CODE,
    name: TEST_NAME,
    position: { qty: 1, cost: 100, price: 110, value: 110, pnl: 10, pct: 10 },
    targets: [],
    fundamentals: {},
    events: [],
    stockMeta: { strategy: '成長股' },
    finmind,
  }
}

describe('PD-58 daily FinMind prompt as-of dates and staleness', () => {
  describe('fresh daily data carries 截至 M/D without 非最新', () => {
    it.each([
      ['trading day Friday 2026-12-18', { referenceDate: '2026-12-18' }],
      ['weekend Sunday 2026-12-20 resolves to 2026-12-18', { referenceDate: '2026-12-20' }],
      [
        'pre-close Monday 2026-12-21 04:39 TPE resolves to 2026-12-18',
        { now: new Date('2026-12-21T04:39:00+08:00') },
      ],
    ])('stamps all daily sections on %s', (_label, clockOpts) => {
      const finmind = makeDailyFinMind('2026-12-18', '2026-12-17')
      const dossier = makeDossier(finmind)
      const change = { code: TEST_CODE, price: 110, changePct: 1.5, totalPct: 10 }

      const compact = buildDailyHoldingDossierContext(dossier, change, {
        compact: true,
        ...clockOpts,
      })
      expect(compact).toContain('法人5日 外資+120 投信+30(截至 12/18)')
      expect(compact).toMatch(/PER 15\.0\(缺5y\) PBR 2\.10 殖利率 3\.25% \(截至 12\/18\)/)
      expect(compact).toContain('融資+50張(截至 12/18)')
      expect(compact).toContain('外資持股 12.34%(+0.05pp，截至 12/18)')
      expect(compact).not.toContain('非最新')

      const verbose = buildDailyHoldingDossierContext(dossier, change, {
        compact: false,
        ...clockOpts,
      })
      const chipText = buildFinMindChipContext(finmind, clockOpts)
      for (const text of [verbose, chipText]) {
        expect(text).toContain('三大法人近 5 日：外資+120張、投信+30張、自營商-10張（截至 12/18）')
        expect(text).toMatch(/估值：.*（截至 12\/18）/)
        expect(text).toContain('融資變化：+50張（截至 12/18）')
        expect(text).toContain('外資持股比：12.34%（+0.05pp，截至 12/18）')
        expect(text).not.toContain('非最新')
      }

      const coldStart = buildColdStartDossierSummary(TEST_CODE, finmind, [], [], clockOpts)
      expect(coldStart).toContain('截至 12/18')
      expect(coldStart).not.toContain('非最新')
      expect(coldStart.length).toBeLessThanOrEqual(2000)

      const batchText = buildBatchTargetContextLines({ dossier, change, ...clockOpts })
      const instLine = batchText.split('\n').find((line) => line.startsWith('法人5日 '))
      const valLine = batchText.split('\n').find((line) => line.startsWith('PER '))
      expect(instLine).toContain('(截至 12/18)')
      expect(valLine).toContain('(截至 12/18)')
      expect(batchText).not.toContain('非最新')

      const marketToday = clockOpts.referenceDate || clockOpts.now
      const signals = buildTaiwanMarketSignals({
        holdings: [{ code: TEST_CODE, name: TEST_NAME, price: 110 }],
        dossiers: [dossier],
        newsEvents: [],
        today: marketToday,
      })
      const formattedSignals = formatTaiwanMarketSignals(signals, { now: marketToday })
      const valSegment = formattedSignals.split('｜').find((seg) => seg.startsWith('估值:'))
      const flowSegment = formattedSignals
        .split('｜')
        .find((seg) => seg.startsWith('三大法人5日(張):'))
      expect(valSegment).toContain('（截至 12/18）')
      expect(flowSegment).toContain('（截至 12/18）')
      expect(formattedSignals).not.toContain('非最新')
    })
  })

  describe('stale daily data flags 截至 M/D，非最新', () => {
    it.each([
      [
        'referenceDate 2026-12-18 with 11/26 rows',
        '2026-11-26',
        '2026-11-25',
        { referenceDate: '2026-12-18' },
        '11/26',
      ],
      [
        'pre-close Monday 2026-12-21 04:39 TPE with 11/26 rows',
        '2026-11-26',
        '2026-11-25',
        { now: new Date('2026-12-21T04:39:00+08:00') },
        '11/26',
      ],
      [
        'post-close Monday 2026-12-21 21:30 TPE with 12/18 rows',
        '2026-12-18',
        '2026-12-17',
        { now: new Date('2026-12-21T21:30:00+08:00') },
        '12/18',
      ],
    ])('marks stale sections on %s', (_label, latestDate, prevDate, clockOpts, expectedMD) => {
      const finmind = makeDailyFinMind(latestDate, prevDate)
      const dossier = makeDossier(finmind)
      const change = { code: TEST_CODE, price: 110, changePct: 1.5, totalPct: 10 }
      const staleTag = `截至 ${expectedMD}，非最新`

      const compact = buildDailyHoldingDossierContext(dossier, change, {
        compact: true,
        ...clockOpts,
      })
      expect(compact).toContain(`法人5日 外資+120 投信+30(${staleTag})`)
      expect(compact).toContain(`(${staleTag})`)
      expect(compact).toContain(`融資+50張(${staleTag})`)
      expect(compact).toContain(`外資持股 12.34%(+0.05pp，${staleTag})`)

      const verbose = buildDailyHoldingDossierContext(dossier, change, {
        compact: false,
        ...clockOpts,
      })
      const chipText = buildFinMindChipContext(finmind, clockOpts)
      for (const text of [verbose, chipText]) {
        expect(text).toContain(`三大法人近 5 日：外資+120張、投信+30張、自營商-10張（${staleTag}）`)
        expect(text).toContain(`融資變化：+50張（${staleTag}）`)
        expect(text).toContain(`外資持股比：12.34%（+0.05pp，${staleTag}）`)
      }

      const coldStart = buildColdStartDossierSummary(TEST_CODE, finmind, [], [], clockOpts)
      expect(coldStart).toContain(staleTag)

      const batchText = buildBatchTargetContextLines({ dossier, change, ...clockOpts })
      const instLine = batchText.split('\n').find((line) => line.startsWith('法人5日 '))
      const valLine = batchText.split('\n').find((line) => line.startsWith('PER '))
      expect(instLine).toContain(`(${staleTag})`)
      expect(valLine).toContain(`(${staleTag})`)

      const marketToday = clockOpts.referenceDate || clockOpts.now
      const signals = buildTaiwanMarketSignals({
        holdings: [{ code: TEST_CODE, name: TEST_NAME, price: 110 }],
        dossiers: [dossier],
        newsEvents: [],
        today: marketToday,
      })
      const formattedSignals = formatTaiwanMarketSignals(signals, { now: marketToday })
      expect(formattedSignals).toContain(`（${staleTag}）`)
    })

    it('includes the year for cross-year stale dates', () => {
      const finmind = makeDailyFinMind('2025-12-18', '2025-12-17')
      const dossier = makeDossier(finmind)
      const opts = { referenceDate: '2026-12-18' }

      const compact = buildDailyHoldingDossierContext(dossier, {}, { compact: true, ...opts })
      const verbose = buildFinMindChipContext(finmind, opts)
      expect(compact).toContain('外資持股 12.34%(+0.05pp，截至 2025/12/18，非最新)')
      expect(verbose).toContain('外資持股比：12.34%（+0.05pp，截至 2025/12/18，非最新）')
    })
  })

  describe('undated, invalid, and malicious date inputs omit numbers', () => {
    it.each([
      ['undefined', undefined],
      ['null', null],
      ['empty string', ''],
      ['boolean true', true],
      ['boolean false', false],
      ['numeric compact date', 20261218],
      ['array date', ['2026-12-18']],
      ['Date object', new Date('2026-12-18')],
      ['invalid calendar date', '2026-02-31'],
      ['month-only string', '2026-12'],
    ])('omits daily numbers across all surfaces when date is %s', (_label, badDate) => {
      const finmind = makeDailyFinMind(/** @type {any} */ (badDate), /** @type {any} */ (badDate))
      const dossier = makeDossier(finmind)

      const compact = buildDailyHoldingDossierContext(
        dossier,
        {},
        {
          compact: true,
          referenceDate: '2026-12-18',
        }
      )
      expect(compact).toContain('finmind=無')
      expect(compact).not.toContain('外資持股')
      expect(compact).not.toContain('法人5日')
      expect(compact).not.toContain('PER')
      expect(compact).not.toContain('融資')

      const chipText = buildFinMindChipContext(finmind, { referenceDate: '2026-12-18' })
      expect(chipText).toBe('')
      expect(chipText).not.toContain('籌碼數據 (FinMind):')

      const batchText = buildBatchTargetContextLines({
        dossier,
        change: {},
        referenceDate: '2026-12-18',
      })
      expect(batchText).not.toContain('法人5日')
      expect(batchText).not.toContain('PER')
      expect(batchText).not.toContain('PBR')
      expect(batchText).not.toContain('殖利率')

      const signals = buildTaiwanMarketSignals({
        holdings: [{ code: TEST_CODE, name: TEST_NAME, price: 110 }],
        dossiers: [dossier],
        newsEvents: [],
        today: '2026-12-18',
      })
      const formattedSignals = formatTaiwanMarketSignals(signals, { now: '2026-12-18' })
      expect(formattedSignals).not.toContain('估值:')
      expect(formattedSignals).toContain('三大法人5日(張): 外資 NA / 投信 NA / 自營商 NA')
    })
  })

  describe('boundary values and prompt budget', () => {
    it('preserves real zero values when a valid date is present', () => {
      const finmind = {
        institutional: [
          { date: '2026-12-18', foreign: 0, investment: 0, dealer: 0 },
          { date: '2026-12-17', foreign: 0, investment: 0, dealer: 0 },
          { date: '2026-12-16', foreign: 0, investment: 0, dealer: 0 },
          { date: '2026-12-15', foreign: 0, investment: 0, dealer: 0 },
          { date: '2026-12-14', foreign: 0, investment: 0, dealer: 0 },
        ],
        margin: [
          { date: '2026-12-18', marginBalance: 1000 },
          { date: '2026-12-17', marginBalance: 1000 },
        ],
        shareholding: [{ date: '2026-12-18', foreignShareRatio: 0 }],
      }
      const dossier = makeDossier(finmind)
      const opts = { referenceDate: '2026-12-18' }

      const compact = buildDailyHoldingDossierContext(dossier, {}, { compact: true, ...opts })
      expect(compact).toContain('法人5日 外資+0 投信+0(截至 12/18)')
      expect(compact).toContain('融資+0張(截至 12/18)')
      expect(compact).toContain('外資持股 0.00%(截至 12/18)')

      const verbose = buildFinMindChipContext(finmind, opts)
      expect(verbose).toContain('外資持股比：0.00%（截至 12/18）')
    })

    it('renders a single dated shareholding row without delta', () => {
      const finmind = {
        shareholding: [{ date: '2026-12-18', foreignShareRatio: 12.34 }],
      }
      const dossier = makeDossier(finmind)
      const opts = { referenceDate: '2026-12-18' }

      const compact = buildDailyHoldingDossierContext(dossier, {}, { compact: true, ...opts })
      const verbose = buildFinMindChipContext(finmind, opts)
      expect(compact).toContain('外資持股 12.34%(截至 12/18)')
      expect(verbose).toContain('外資持股比：12.34%（截至 12/18）')
    })

    it('ignores undated rows mixed with dated rows', () => {
      const finmind = {
        institutional: [
          { foreign: 999_000, investment: 999_000, dealer: 999_000 },
          { date: '2026-12-18', foreign: 10_000, investment: 5_000, dealer: 0 },
          { date: '2026-12-17', foreign: 0, investment: 0, dealer: 0 },
          { date: '2026-12-16', foreign: 0, investment: 0, dealer: 0 },
          { date: '2026-12-15', foreign: 0, investment: 0, dealer: 0 },
          { date: '2026-12-14', foreign: 0, investment: 0, dealer: 0 },
        ],
        margin: [
          { marginBalance: 9999 },
          { date: '2026-12-18', marginBalance: 1050 },
          { date: '2026-12-17', marginBalance: 1000 },
        ],
        shareholding: [
          { foreignShareRatio: 99.99 },
          { date: '2026-12-18', foreignShareRatio: 12.34 },
          { date: '2026-12-17', foreignShareRatio: 12.29 },
        ],
      }
      const dossier = makeDossier(finmind)
      const opts = { referenceDate: '2026-12-18' }

      const compact = buildDailyHoldingDossierContext(dossier, {}, { compact: true, ...opts })
      expect(compact).toContain('法人5日 外資+10 投信+5(截至 12/18)')
      expect(compact).toContain('融資+50張(截至 12/18)')
      expect(compact).toContain('外資持股 12.34%(+0.05pp，截至 12/18)')
      expect(compact).not.toContain('999')
      expect(compact).not.toContain('99.99')
    })

    it('keeps 6 dated holdings within the 2200-char prompt budget', () => {
      const makeEntries = (latestDate, prevDate) => {
        const finmind = makeDailyFinMind(latestDate, prevDate)
        return Array.from({ length: 6 }, (_, index) => {
          const code = String(9001 + index)
          const name = `測試${index + 1}`
          const dossier = {
            ...makeDossier(finmind),
            code,
            name,
            position: {
              qty: 10,
              cost: 100,
              price: 110,
              value: 1100 - index * 50,
              pnl: 100,
              pct: 10,
            },
          }
          return {
            key: code,
            code,
            name,
            weight: dossier.position.value,
            text: buildDailyHoldingDossierContext(
              dossier,
              { code, price: 110, changePct: 1.2 },
              { compact: true, referenceDate: '2026-12-18' }
            ),
          }
        })
      }

      const staleEntries = makeEntries('2026-11-26', '2026-11-25')
      const freshEntries = makeEntries('2026-12-18', '2026-12-17')
      const strippedEntries = staleEntries.map((entry) => ({
        ...entry,
        text: entry.text
          .replace(/，截至 \d{1,2}\/\d{1,2}，非最新/g, '')
          .replace(/ \(截至 \d{1,2}\/\d{1,2}，非最新\)/g, '')
          .replace(/\(截至 \d{1,2}\/\d{1,2}，非最新\)/g, ''),
      }))

      const strippedBudgeted = buildBudgetedHoldingSummary(strippedEntries, {
        maxChars: 2200,
        maxEntries: 5,
      })
      const freshBudgeted = buildBudgetedHoldingSummary(freshEntries, {
        maxChars: 2200,
        maxEntries: 5,
      })
      const staleBudgeted = buildBudgetedHoldingSummary(staleEntries, {
        maxChars: 2200,
        maxEntries: 5,
      })

      expect(freshBudgeted.text.length).toBeLessThanOrEqual(2200)
      expect(freshBudgeted.retainedKeys.length).toBe(strippedBudgeted.retainedKeys.length)
      expect(staleBudgeted.text.length).toBeLessThanOrEqual(2200)
      expect(staleBudgeted.retainedKeys.length).toBeGreaterThanOrEqual(3)

      for (let i = 0; i < freshEntries.length; i += 1) {
        expect(freshEntries[i].text.length - strippedEntries[i].text.length).toBeLessThanOrEqual(40)
        expect(staleEntries[i].text.length - strippedEntries[i].text.length).toBeLessThanOrEqual(60)
      }
    })

    it('uses a Date clock in pre-close browser runs so prior trading day data stays fresh', () => {
      vi.useFakeTimers()
      try {
        vi.setSystemTime(new Date('2026-12-23T10:00:00+08:00'))
        const analysisNow = new Date()
        const finmind = makeDailyFinMind('2026-12-22', '2026-12-21')
        const dossier = makeDossier(finmind)
        const change = { code: TEST_CODE, price: 110, changePct: 1.5, totalPct: 10 }

        const compactFresh = buildDailyHoldingDossierContext(dossier, change, {
          compact: true,
          now: analysisNow,
        })
        const verboseFresh = buildDailyHoldingDossierContext(dossier, change, {
          compact: false,
          now: analysisNow,
        })
        const batchFresh = buildBatchTargetContextLines({ dossier, change, now: analysisNow })
        const signals = buildTaiwanMarketSignals({
          holdings: [{ code: TEST_CODE, name: TEST_NAME, price: 110 }],
          dossiers: [dossier],
          newsEvents: [],
          today: '2026-12-23',
        })
        const formattedFresh = formatTaiwanMarketSignals(signals, { now: analysisNow })

        for (const output of [compactFresh, verboseFresh, batchFresh, formattedFresh]) {
          expect(output).toContain('截至 12/22')
          expect(output).not.toContain('非最新')
        }

        const dateOnlyStale = buildDailyHoldingDossierContext(dossier, change, {
          compact: true,
          referenceDate: '2026/12/23',
        })
        expect(dateOnlyStale).toContain('截至 12/22，非最新')
      } finally {
        vi.useRealTimers()
      }
    })

    it('does not borrow FinMind streak date for legacy TWSE institutionalFlow5d', () => {
      const dossier = {
        ...makeDossier({
          institutional: [
            { date: '2026-11-26', foreign: 50_000, investment: 10_000, dealer: 0 },
            { date: '2026-11-25', foreign: 40_000, investment: 10_000, dealer: 0 },
          ],
        }),
        fundamentals: {
          institutionalInvestors: {
            last5Days: { foreign: 5_000, investmentTrust: 1_000, dealer: 0 },
          },
        },
      }
      const signals = buildTaiwanMarketSignals({
        holdings: [{ code: TEST_CODE, name: TEST_NAME, price: 110 }],
        dossiers: [dossier],
        newsEvents: [],
        today: '2026-12-18',
      })
      expect(signals[0].institutionalFlow5dAsOf).toBeNull()

      const formatted = formatTaiwanMarketSignals(signals, { now: '2026-12-18' })
      const segments = formatted.split('｜')
      const flowSegment = segments.find((seg) => seg.startsWith('三大法人5日(張):'))
      const streakSegment = segments.find((seg) => seg.startsWith('法人連續:'))

      expect(flowSegment).toBeDefined()
      expect(flowSegment).not.toContain('截至 11/26')
      expect(streakSegment).toContain('截至 11/26，非最新')
    })

    it('forwards caller clock (now) in compact prompt so #146 TTM recency bound withholds stale financials', () => {
      vi.mocked(buildValuationSlice).mockClear()
      const clockNow = new Date('2026-12-18T16:00:00+08:00')
      const dossier = {
        ...makeDossier({
          valuation: [{ date: '2026-12-18', per: 15, pbr: 2, dividendYield: 3 }],
          financials: [
            { date: '2019-12-31', quarter: '2019Q4', EPS: 2.5 },
            { date: '2019-09-30', quarter: '2019Q3', EPS: 2.4 },
            { date: '2019-06-30', quarter: '2019Q2', EPS: 2.3 },
            { date: '2019-03-31', quarter: '2019Q1', EPS: 2.2 },
          ],
        }),
        position: { qty: 1, cost: 100, price: 120, value: 120, pnl: 20, pct: 20 },
      }

      buildDailyHoldingDossierContext(dossier, {}, { compact: true, now: clockNow })

      expect(buildValuationSlice).toHaveBeenCalled()
      const lastCall = vi.mocked(buildValuationSlice).mock.calls.at(-1)
      expect(lastCall?.[3]).toEqual({ now: clockNow })

      const lastResult = vi.mocked(buildValuationSlice).mock.results.at(-1)?.value
      expect(lastResult?.epsTtm).toBeNull()
      expect(lastResult?.historicalPerBand).toBeNull()
    })
  })
})

describe('PD-92 · 5 trading-day completeness across AI prompt surfaces', () => {
  const ROWS_5 = [
    { date: '2026-11-12', foreign: 1_000_000, investment: 200_000, dealer: -50_000 },
    { date: '2026-11-11', foreign: -300_000, investment: 100_000, dealer: 20_000 },
    { date: '2026-11-10', foreign: 500_000, investment: 0, dealer: 0 },
    { date: '2026-11-09', foreign: 200_000, investment: 50_000, dealer: 10_000 },
    { date: '2026-11-06', foreign: -100_000, investment: 150_000, dealer: -30_000 },
  ]
  const CLOCK = { referenceDate: '2026-11-12' }

  function renderAll(institutional, clockOpts = CLOCK) {
    const finmind = { institutional }
    const dossier = makeDossier(finmind)
    const change = { code: TEST_CODE, price: 110, changePct: 1.5, totalPct: 10 }
    const compact = buildDailyHoldingDossierContext(dossier, change, {
      compact: true,
      ...clockOpts,
    })
    const chipContext = buildFinMindChipContext(finmind, clockOpts)
    const batch = buildBatchTargetContextLines({ dossier, change, ...clockOpts })
    const signals = buildTaiwanMarketSignals({
      holdings: [{ code: TEST_CODE, name: TEST_NAME, price: 110 }],
      dossiers: [dossier],
      newsEvents: [],
      today: clockOpts.referenceDate,
    })
    const formattedSignals = formatTaiwanMarketSignals(signals, { now: clockOpts.referenceDate })
    return { compact, chipContext, batch, signals: signals[0], formattedSignals }
  }

  it('matches pre-fix 5-day baseline exactly when all 5 trading days exist (test 1)', () => {
    const out = renderAll(ROWS_5)
    expect(out.compact).toContain('finmind=法人5日 外資+1300 投信+500(截至 11/12)')
    expect(out.chipContext).toContain(
      '  三大法人近 5 日：外資+1300張、投信+500張、自營商-50張（截至 11/12）'
    )
    expect(out.batch).toContain('法人5日 外資+1,300 投信+500 自營-50(截至 11/12)')
    expect(out.signals.institutionalFlow5d).toEqual({
      foreign: 1300,
      investmentTrust: 500,
      dealer: -50,
    })
    expect(out.formattedSignals).toContain(
      '三大法人5日(張): 外資 1300 / 投信 500 / 自營商 -50（截至 11/12）'
    )
  })

  it('missing interior trading day with day 6 present withholds 5d sums everywhere (test 2)', () => {
    const missing1106 = [
      ...ROWS_5.slice(0, 4),
      { date: '2026-11-05', foreign: 900_000, investment: 100_000, dealer: 50_000 },
    ]
    const out = renderAll(missing1106)
    expect(out.compact).not.toContain('法人5日')
    expect(out.chipContext).not.toContain('三大法人近 5 日')
    expect(out.batch).not.toContain('法人5日')
    expect(out.signals.institutionalFlow5d).toEqual({
      foreign: null,
      investmentTrust: null,
      dealer: null,
    })
    expect(out.formattedSignals).toContain('三大法人5日(張): 外資 NA / 投信 NA / 自營商 NA')
  })

  it('blank foreign on one day nulls foreign only while investment and dealer stay finite (test 3)', () => {
    const rows = ROWS_5.map((row, idx) => (idx === 2 ? { ...row, foreign: null } : row))
    const out = renderAll(rows)
    expect(out.compact).toContain('法人5日 外資NA 投信+500(截至 11/12)')
    expect(out.chipContext).toContain(
      '三大法人近 5 日：外資NA、投信+500張、自營商-50張（截至 11/12）'
    )
    expect(out.batch).toContain('法人5日 外資NA 投信+500 自營-50(截至 11/12)')
    expect(out.signals.institutionalFlow5d).toEqual({
      foreign: null,
      investmentTrust: 500,
      dealer: -50,
    })
    expect(out.formattedSignals).toContain('三大法人5日(張): 外資 NA / 投信 500 / 自營商 -50')
  })

  it('cross-holiday and cross-year window excludes 2027-01-01 market closure (test 5)', () => {
    const rows = [
      { date: '2027-01-04', foreign: 100_000, investment: 10_000, dealer: 0 },
      { date: '2026-12-31', foreign: 200_000, investment: 20_000, dealer: 0 },
      { date: '2026-12-30', foreign: 300_000, investment: 30_000, dealer: 0 },
      { date: '2026-12-29', foreign: 400_000, investment: 40_000, dealer: 0 },
      { date: '2026-12-28', foreign: 500_000, investment: 50_000, dealer: 0 },
    ]
    const out = renderAll(rows, { referenceDate: '2027-01-04' })
    expect(out.compact).toContain('法人5日 外資+1500 投信+150(截至 1/4)')
    expect(out.chipContext).toContain(
      '三大法人近 5 日：外資+1500張、投信+150張、自營商+0張（截至 1/4）'
    )
    expect(out.batch).toContain('法人5日 外資+1,500 投信+150 自營+0(截至 1/4)')
    expect(out.signals.institutionalFlow5d).toEqual({
      foreign: 1500,
      investmentTrust: 150,
      dealer: 0,
    })
  })

  it('shuffled input order yields identical outputs across all prompt surfaces (test 7)', () => {
    const ordered = renderAll(ROWS_5)
    const shuffled = renderAll([ROWS_5[2], ROWS_5[4], ROWS_5[0], ROWS_5[3], ROWS_5[1]])
    expect(shuffled.compact).toBe(ordered.compact)
    expect(shuffled.chipContext).toBe(ordered.chipContext)
    expect(shuffled.batch).toBe(ordered.batch)
    expect(shuffled.signals.institutionalFlow5d).toEqual(ordered.signals.institutionalFlow5d)
    expect(shuffled.formattedSignals).toBe(ordered.formattedSignals)
  })

  it('rounds sub-lot 5-day sums at print time across all prompt surfaces without decimals or -0', () => {
    const subLotRows = [
      { date: '2026-11-12', foreign: 1_234_600, investment: -200, dealer: 600 },
      { date: '2026-11-11', foreign: 0, investment: 0, dealer: 0 },
      { date: '2026-11-10', foreign: 0, investment: 0, dealer: 0 },
      { date: '2026-11-09', foreign: 0, investment: 0, dealer: 0 },
      { date: '2026-11-06', foreign: 0, investment: 0, dealer: 0 },
    ]
    const out = renderAll(subLotRows)
    expect(out.compact).toContain('finmind=法人5日 外資+1235 投信+0(截至 11/12)')
    expect(out.chipContext).toContain(
      '  三大法人近 5 日：外資+1235張、投信+0張、自營商+1張（截至 11/12）'
    )
    expect(out.batch).toContain('法人5日 外資+1,235 投信+0 自營+1(截至 11/12)')
    expect(out.signals.institutionalFlow5d).toEqual({
      foreign: 1234.6,
      investmentTrust: -0.2,
      dealer: 0.6,
    })
    expect(out.formattedSignals).toContain(
      '三大法人5日(張): 外資 1235 / 投信 0 / 自營商 1（截至 11/12）'
    )
  })
})
