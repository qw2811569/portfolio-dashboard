import { describe, expect, it } from 'vitest'
import {
  INSTITUTIONAL_WINDOW_DAYS,
  institutionalComponentShares,
  institutionalRowNetShares,
  resolveInstitutionalTradingWindow,
  sharesToLots,
  sumInstitutionalLots,
  sumInstitutionalNetShares,
} from '../../src/lib/institutionalUnits.js'
import { computeInstitutionalStreak } from '../../src/lib/institutionalStreak.js'
import { buildHoldingDetailDossier } from '../../src/lib/holdingDetailDossier.js'
import {
  buildTaiwanMarketSignals,
  formatTaiwanMarketSignals,
} from '../../src/lib/dailyAnalysisRuntime.js'

const COMPLETE_5D_ROWS = [
  { date: '2026-11-12', foreign: 1_000_000, investment: 200_000, dealer: -50_000 },
  { date: '2026-11-11', foreign: -300_000, investment: 100_000, dealer: 20_000 },
  { date: '2026-11-10', foreign: 500_000, investment: 0, dealer: 0 },
  { date: '2026-11-09', foreign: 200_000, investment: 50_000, dealer: 10_000 },
  { date: '2026-11-06', foreign: -100_000, investment: 150_000, dealer: -30_000 },
]

describe('institutionalUnits', () => {
  it('converts raw institutional shares to unrounded lots', () => {
    expect(sharesToLots(6_824_000)).toBe(6824)
    expect(sharesToLots(600)).toBe(0.6)
    expect(sharesToLots(-1_234_500)).toBe(-1234.5)
    expect(Object.is(sharesToLots(-0), 0)).toBe(true)
    expect(sharesToLots(null)).toBeNull()
    expect(sharesToLots(undefined)).toBeNull()
    expect(sharesToLots(Number.NaN)).toBeNull()
  })

  it('keeps sub-lot totals unrounded so 5x600 shares sums to 3 lots instead of 5', () => {
    const subLotRows = [
      { date: '2026-11-12', foreign: 600, investment: 0, dealer: 0 },
      { date: '2026-11-11', foreign: 600, investment: 0, dealer: 0 },
      { date: '2026-11-10', foreign: 600, investment: 0, dealer: 0 },
      { date: '2026-11-09', foreign: 600, investment: 0, dealer: 0 },
      { date: '2026-11-06', foreign: 600, investment: 0, dealer: 0 },
    ]
    expect(sumInstitutionalLots(subLotRows, 'foreign', 5)).toBe(3)
    expect(sumInstitutionalLots(subLotRows, 'total', 5)).toBe(3)
    expect(
      sumInstitutionalLots(
        [
          { date: '2026-11-12', foreign: 600, investment: 0, dealer: 0 },
          { date: '2026-11-11', foreign: 0, investment: 0, dealer: 0 },
          { date: '2026-11-10', foreign: 0, investment: 0, dealer: 0 },
          { date: '2026-11-09', foreign: 0, investment: 0, dealer: 0 },
          { date: '2026-11-06', foreign: 0, investment: 0, dealer: 0 },
        ],
        'foreign',
        5
      )
    ).toBe(0.6)
  })

  it('sums FinMind/T86 actor rows in shares before converting to lots', () => {
    const rows = [
      { foreign: 6_824_000, investmentTrust: 120_000, dealer: -44_000 },
      { foreign: -300_000, trust: 80_000, dealer: 20_000 },
    ]

    expect(institutionalRowNetShares(rows[0])).toBe(6_900_000)
    expect(sumInstitutionalLots(rows, 'foreign')).toBe(6524)
    expect(sumInstitutionalLots(rows, 'investment')).toBe(200)
    expect(sumInstitutionalLots(rows, 'dealer')).toBe(-24)
    expect(sumInstitutionalLots(rows, 'total')).toBe(6700)
  })

  it('rejects booleans/nulls without fabricating +1 or +0 shares', () => {
    const rows = [
      { foreign: true, investment: null, dealer: undefined },
      { foreign: false, investment: true, dealer: null },
    ]

    expect(institutionalRowNetShares(rows[0])).toBeNull()
    expect(sumInstitutionalLots(rows, 'foreign')).toBeNull()
  })

  it('contract: helper expects WIDE rows; a long-format {name,buy,sell} row returns null (→ honest NA downstream, never a crash)', () => {
    // Codex 股張 adversarial R1 #1: the live institutional rows are wide (pivoted from
    // /api/finmind, read as row.foreign / row.investment). Raw long-format rows
    // ({name:'Foreign_Dealer_Self', buy, sell}) are NOT this helper's contract — they
    // resolve to null, and the callers (fixed in #2) render that as NA, not a fake number.
    const longRows = [
      { date: '2026-06-18', name: 'Foreign_Dealer_Self', buy: 3200, sell: 1200 },
      { date: '2026-06-18', name: '外資自營商', buy: 5000, sell: 1000 },
    ]
    expect(institutionalRowNetShares(longRows[0])).toBeNull()
    expect(sumInstitutionalLots(longRows, 'foreign')).toBeNull()
    expect(sumInstitutionalLots(longRows, 'total')).toBeNull()
  })
})

describe('PD-92 institutional 5 trading-day window contract', () => {
  it('test 1: complete 5 trading days match exact pre-fix baseline outputs', () => {
    expect(INSTITUTIONAL_WINDOW_DAYS).toBe(5)
    expect(sumInstitutionalNetShares(COMPLETE_5D_ROWS, 'foreign', 5)).toBe(1_300_000)
    expect(sumInstitutionalNetShares(COMPLETE_5D_ROWS, 'investment', 5)).toBe(500_000)
    expect(sumInstitutionalNetShares(COMPLETE_5D_ROWS, 'dealer', 5)).toBe(-50_000)
    expect(sumInstitutionalNetShares(COMPLETE_5D_ROWS, 'total', 5)).toBe(1_750_000)
    expect(sumInstitutionalLots(COMPLETE_5D_ROWS, 'foreign', 5)).toBe(1300)
    expect(sumInstitutionalLots(COMPLETE_5D_ROWS, 'investment', 5)).toBe(500)
    expect(sumInstitutionalLots(COMPLETE_5D_ROWS, 'dealer', 5)).toBe(-50)
    expect(sumInstitutionalLots(COMPLETE_5D_ROWS, 'total', 5)).toBe(1750)
  })

  it('test 2: missing interior day (11/12 missing 11/06, 11/05 present) returns null and never extends to 6th day', () => {
    const rows = [
      ...COMPLETE_5D_ROWS.slice(0, 4),
      { date: '2026-11-05', foreign: 9_000_000, investment: 9_000_000, dealer: 9_000_000 },
    ]
    const win = resolveInstitutionalTradingWindow(rows, 5)
    expect(win.expectedDates).toEqual([
      '2026-11-12',
      '2026-11-11',
      '2026-11-10',
      '2026-11-09',
      '2026-11-06',
    ])
    expect(win.missingDates).toEqual(['2026-11-06'])
    expect(win.entries.map((e) => [e.date, e.row != null])).toEqual([
      ['2026-11-12', true],
      ['2026-11-11', true],
      ['2026-11-10', true],
      ['2026-11-09', true],
      ['2026-11-06', false],
    ])
    expect(sumInstitutionalNetShares(rows, 'foreign', 5)).toBeNull()
    expect(sumInstitutionalNetShares(rows, 'investment', 5)).toBeNull()
    expect(sumInstitutionalNetShares(rows, 'dealer', 5)).toBeNull()
    expect(sumInstitutionalNetShares(rows, 'total', 5)).toBeNull()
    expect(sumInstitutionalLots(rows, 'total', 5)).toBeNull()
  })

  it('test 3: missing single component on one day nulls that component and total, keeps others', () => {
    const rows = COMPLETE_5D_ROWS.map((row) =>
      row.date === '2026-11-06' ? { ...row, foreign: '' } : row
    )
    expect(institutionalRowNetShares(rows[4])).toBeNull()
    expect(sumInstitutionalNetShares(rows, 'foreign', 5)).toBeNull()
    expect(sumInstitutionalNetShares(rows, 'investment', 5)).toBe(500_000)
    expect(sumInstitutionalNetShares(rows, 'dealer', 5)).toBe(-50_000)
    expect(sumInstitutionalNetShares(rows, 'total', 5)).toBeNull()
  })

  it('test 3b: omitted days requires every passed row to have a value', () => {
    const rows = [
      { foreign: 100_000, investment: 50_000, dealer: 0 },
      { foreign: null, investment: 50_000, dealer: 0 },
    ]
    expect(sumInstitutionalNetShares(rows, 'foreign')).toBeNull()
    expect(sumInstitutionalNetShares(rows, 'investment')).toBe(100_000)
    expect(sumInstitutionalNetShares(rows, 'dealer')).toBe(0)
    expect(sumInstitutionalNetShares(rows, 'total')).toBeNull()
  })

  it('test 3c: duplicate date inside window marks that day unknown; outside window does not poison', () => {
    const dupInside = [
      ...COMPLETE_5D_ROWS,
      { date: '2026-11-10', foreign: 1, investment: 2, dealer: 3 },
    ]
    const dupWin = resolveInstitutionalTradingWindow(dupInside, 5)
    expect(dupWin.missingDates).toEqual(['2026-11-10'])
    expect(dupWin.duplicateDates).toEqual(['2026-11-10'])
    expect(sumInstitutionalNetShares(dupInside, 'foreign', 5)).toBeNull()
    expect(sumInstitutionalNetShares(dupInside, 'total', 5)).toBeNull()

    const dupOutside = [
      ...COMPLETE_5D_ROWS,
      { date: '2026-11-05', foreign: 10, investment: 20, dealer: 30 },
      { date: '2026-11-05', foreign: 40, investment: 50, dealer: 60 },
    ]
    const outsideWin = resolveInstitutionalTradingWindow(dupOutside, 5)
    expect(outsideWin.missingDates).toEqual([])
    expect(sumInstitutionalNetShares(dupOutside, 'total', 5)).toBe(1_750_000)
  })

  it('test 4: official total is honored even when one component is blank (including total = 0)', () => {
    const rows = COMPLETE_5D_ROWS.map((row) => {
      if (row.date === '2026-11-06')
        return {
          date: '2026-11-06',
          foreign: null,
          investment: 150_000,
          dealer: -30_000,
          total: 20_000,
        }
      if (row.date === '2026-11-10')
        return { date: '2026-11-10', foreign: 0, investment: null, dealer: 0, total: 0 }
      return row
    })
    expect(institutionalRowNetShares(rows[4])).toBe(20_000)
    expect(institutionalRowNetShares(rows[2])).toBe(0)
    expect(sumInstitutionalNetShares(rows, 'foreign', 5)).toBeNull()
    expect(sumInstitutionalNetShares(rows, 'investment', 5)).toBeNull()
    expect(sumInstitutionalNetShares(rows, 'dealer', 5)).toBe(-50_000)
    // 1_150_000 + (-180_000) + 0 + 260_000 + 20_000 = 1_250_000
    expect(sumInstitutionalNetShares(rows, 'total', 5)).toBe(1_250_000)
  })

  it('test 5: cross-holiday and cross-year window skips 2027-01-01 closure', () => {
    const rows = [
      { date: '2027-01-04', foreign: 100_000, investment: 0, dealer: 0 },
      { date: '2026-12-31', foreign: 200_000, investment: 0, dealer: 0 },
      { date: '2026-12-30', foreign: 300_000, investment: 0, dealer: 0 },
      { date: '2026-12-29', foreign: 400_000, investment: 0, dealer: 0 },
      { date: '2026-12-28', foreign: 500_000, investment: 0, dealer: 0 },
    ]
    const win = resolveInstitutionalTradingWindow(rows, 5)
    expect(win.expectedDates).toEqual([
      '2027-01-04',
      '2026-12-31',
      '2026-12-30',
      '2026-12-29',
      '2026-12-28',
    ])
    expect(win.missingDates).toEqual([])
    expect(sumInstitutionalNetShares(rows, 'total', 5)).toBe(1_500_000)
  })

  it('test 6: new listing with only 3 trading days has 2 missing dates and null 5d sum', () => {
    const rows = COMPLETE_5D_ROWS.slice(0, 3)
    const win = resolveInstitutionalTradingWindow(rows, 5)
    expect(win.missingDates).toEqual(['2026-11-09', '2026-11-06'])
    expect(sumInstitutionalNetShares(rows, 'total', 5)).toBeNull()
  })

  it('test 7: shuffled input order produces identical window and sums', () => {
    const shuffled = [
      COMPLETE_5D_ROWS[3],
      COMPLETE_5D_ROWS[0],
      COMPLETE_5D_ROWS[4],
      COMPLETE_5D_ROWS[2],
      COMPLETE_5D_ROWS[1],
    ]
    expect(resolveInstitutionalTradingWindow(shuffled, 5).expectedDates).toEqual(
      resolveInstitutionalTradingWindow(COMPLETE_5D_ROWS, 5).expectedDates
    )
    expect(sumInstitutionalNetShares(shuffled, 'foreign', 5)).toBe(1_300_000)
    expect(sumInstitutionalNetShares(shuffled, 'investment', 5)).toBe(500_000)
    expect(sumInstitutionalNetShares(shuffled, 'dealer', 5)).toBe(-50_000)
    expect(sumInstitutionalNetShares(shuffled, 'total', 5)).toBe(1_750_000)
  })

  it('fix-1: jumps across 2027 Lunar New Year break (02-02 to 02-10) via resolveLastTradingDayKey', () => {
    const lnyRows = [
      { date: '2027-02-11', foreign: 100_000, investment: 0, dealer: 0 },
      { date: '2027-02-01', foreign: 200_000, investment: 0, dealer: 0 },
      { date: '2027-01-29', foreign: 300_000, investment: 0, dealer: 0 },
      { date: '2027-01-28', foreign: 400_000, investment: 0, dealer: 0 },
      { date: '2027-01-27', foreign: 500_000, investment: 0, dealer: 0 },
    ]
    const win0211 = resolveInstitutionalTradingWindow(lnyRows, 5)
    expect(win0211.expectedDates).toEqual([
      '2027-02-11',
      '2027-02-01',
      '2027-01-29',
      '2027-01-28',
      '2027-01-27',
    ])
    expect(win0211.missingDates).toEqual([])
    expect(sumInstitutionalNetShares(lnyRows, 'total', 5)).toBe(1_500_000)

    const missingPreBreak = [
      lnyRows[0],
      lnyRows[2],
      lnyRows[3],
      lnyRows[4],
      { date: '2027-01-26', foreign: 900_000, investment: 0, dealer: 0 },
    ]
    expect(resolveInstitutionalTradingWindow(missingPreBreak, 5).missingDates).toEqual([
      '2027-02-01',
    ])
    expect(sumInstitutionalNetShares(missingPreBreak, 'total', 5)).toBeNull()

    const win0212 = resolveInstitutionalTradingWindow(
      [{ date: '2027-02-12', foreign: 50_000, investment: 0, dealer: 0 }, ...lnyRows],
      5
    )
    expect(win0212.expectedDates).toEqual([
      '2027-02-12',
      '2027-02-11',
      '2027-02-01',
      '2027-01-29',
      '2027-01-28',
    ])

    const nonTradingLatest = resolveInstitutionalTradingWindow(
      [{ date: '2027-02-10', foreign: 10_000, investment: 0, dealer: 0 }],
      5
    )
    expect(nonTradingLatest.expectedDates).toEqual([
      '2027-02-01',
      '2027-01-29',
      '2027-01-28',
      '2027-01-27',
      '2027-01-26',
    ])
  })

  it('fix-2 m1: returns empty window and null sum when fewer than N trading days exist', () => {
    const boundaryRows = [
      { date: '1900-01-03', foreign: 100_000, investment: 0, dealer: 0 },
      { date: '1900-01-02', foreign: 100_000, investment: 0, dealer: 0 },
      { date: '1900-01-01', foreign: 100_000, investment: 0, dealer: 0 },
    ]
    expect(resolveInstitutionalTradingWindow(boundaryRows, 5)).toEqual({
      expectedDates: [],
      entries: [],
      missingDates: [],
      duplicateDates: [],
    })
    expect(sumInstitutionalNetShares(boundaryRows, 'total', 5)).toBeNull()
  })
})

describe('Fix-10 Major 3 · formatted institutional flow consistency across every surface', () => {
  const buildRows = (latestForeign) => [
    { date: '2026-05-04', foreign: 100, investment: 0, dealer: 0 },
    { date: '2026-05-05', foreign: 100, investment: 0, dealer: 0 },
    { date: '2026-05-06', foreign: 100, investment: 0, dealer: 0 },
    { date: '2026-05-07', foreign: 100, investment: 0, dealer: 0 },
    { date: '2026-05-08', foreign: latestForeign, investment: 0, dealer: 0 },
  ]

  const evaluateAllSurfaces = (rows) => {
    const streak = computeInstitutionalStreak(rows)
    const foreign5dLots = sumInstitutionalLots(rows, 'foreign', 5)
    const total5dLots = sumInstitutionalLots(rows, 'total', 5)
    const holdings = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950, type: '股票' },
    ]
    const rawDossier = {
      code: '2330',
      name: '台積電',
      position: { price: 950 },
      finmind: { institutional: rows },
    }
    const detail = buildHoldingDetailDossier({
      now: new Date('2026-05-08T12:00:00Z'),
      code: '2330',
      holdings,
      holdingDossiers: [rawDossier],
      dailyReport: null,
      researchHistory: [],
    })
    const signals = buildTaiwanMarketSignals({
      holdings,
      dossiers: [rawDossier],
      newsEvents: [],
      today: '2026-05-08',
    })
    const promptText = formatTaiwanMarketSignals(signals, {
      now: new Date('2026-05-08T12:00:00Z'),
    })
    return {
      foreignStreakDays: streak.foreignStreakDays,
      foreign5dLots,
      total5dLots,
      dossierFlowCount: detail.institutionalFlow?.series?.length ?? 0,
      dossierPresentDays: detail.institutionalFlow?.presentDays ?? 0,
      dossierTotal5d: detail.institutionalFlow?.total5d ?? null,
      signalForeign5d: signals[0]?.institutionalFlow5d?.foreign ?? null,
      promptText,
    }
  }

  it('reads comma-formatted foreign "1,080" identically to 1080 across streak, 5d lots, dossier, and AI prompt', () => {
    const formattedOut = evaluateAllSurfaces(buildRows('1,080'))
    const numericOut = evaluateAllSurfaces(buildRows(1080))

    expect(formattedOut).toEqual(numericOut)
    expect(formattedOut.foreignStreakDays).toBe(5)
    expect(formattedOut.foreign5dLots).toBe(1.48)
    expect(formattedOut.total5dLots).toBe(1.48)
    expect(formattedOut.dossierFlowCount).toBe(5)
    expect(formattedOut.dossierTotal5d).toBe(1.48)
    expect(formattedOut.signalForeign5d).toBe(1.48)
    expect(formattedOut.promptText).toContain('外資 1')
    expect(formattedOut.promptText).toContain('外資連 5 買')
    expect(formattedOut.promptText).not.toContain('外資 NA')
  })

  it('reads formatted trust, dealer, and explicit total while keeping boolean/—/"" as null', () => {
    expect(
      institutionalComponentShares({ investment: '1,080', dealer: '-2,040' }, 'investment')
    ).toBe(1080)
    expect(institutionalComponentShares({ investment: '1,080', dealer: '-2,040' }, 'dealer')).toBe(
      -2040
    )
    expect(institutionalRowNetShares({ total: '1,480' })).toBe(1480)

    for (const bad of [true, false, '—', '']) {
      expect(institutionalComponentShares({ foreign: bad }, 'foreign')).toBeNull()
      expect(institutionalRowNetShares({ total: bad })).toBeNull()
      expect(sumInstitutionalLots(buildRows(bad), 'foreign', 5)).toBeNull()
    }
  })
})
