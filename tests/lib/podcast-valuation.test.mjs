// @ts-check
import { describe, it, expect } from 'vitest'
import {
  classifyValuationMetric,
  computeBand,
  classifyPosition,
  computePsProxy,
  valuateStock,
  percentileRank,
  positionFromPercentile,
  robustLatest,
} from '../../scripts/lib/podcast-valuation.mjs'

describe('robustLatest (抗單日壞點: 用近5筆中位數,不被一筆爛資料帶偏)', () => {
  it('a single garbage last point does NOT move the robust current', () => {
    // 欣興 real case: ...13.5, 13.1, then a bad 0.63 from FinMind
    expect(robustLatest([2, 3, 5, 10, 13.5, 13.1, 13.6, 13.0, 0.63])).toBeCloseTo(13.1, 1)
  })
  it('falls back to the latest finite when history is short (<3)', () => {
    expect(robustLatest([12.7])).toBe(12.7)
    expect(robustLatest([])).toBeNull()
  })
  it('v2 precision: keeps a GENUINE cheap latest (not a glitch) instead of smoothing it', () => {
    // 緯創-like: latest 16.25 vs prior ~18 → within ½..2× → genuine, keep it (→ stays 🟢)
    expect(robustLatest([19.16, 19.46, 17.65, 17.15, 16.25])).toBe(16.25)
  })
  it('v2 precision: rejects a clear glitch (>2× or <½ the prior median)', () => {
    expect(robustLatest([13.66, 14.01, 13.6, 13.07, 0.63])).toBeCloseTo(13.6, 1) // 欣興 PBR glitch
    expect(robustLatest([30.65, 32.47, 29.58, 29.2, 12.7])).toBeCloseTo(29.58, 1) // 英業達 PER glitch
  })
})

describe('valuateStock robustness: one bad latest multiple must NOT invert the call', () => {
  it('欣興-like: glitch last PBR 0.63 in an otherwise-high history → still 🔴 expensive', () => {
    // history mostly low (sleepy 3Y ago) then re-rated high recently, last point is a glitch
    const pbrHistory = [
      ...Array.from({ length: 600 }, () => 2.5), // sleepy era
      ...Array.from({ length: 140 }, () => 13), // re-rated high recently
      13.6, 13.07, 0.63, // last = FinMind glitch
    ]
    const r = valuateStock({
      code: '3037',
      price: 911,
      perCurrent: 79.32,
      perHistory: [],
      pbrCurrent: 0.63, // the glitched value the cron passes
      pbrHistory,
      epsHistory: [1, 1, 1, -5, 1], // 1 neg but short → not PE; revenue absent → PB
    })
    expect(r.metric).toBe('PB')
    expect(r.position).toBe('expensive') // robust current ~13 → near top → 🔴, NOT 🟢
    expect(r.percentile).toBeGreaterThan(75)
  })
})

describe('classifyValuationMetric (股性對位)', () => {
  it('clean earnings + current P/E near median → PE', () => {
    // 緯創-like: current 16.4, median ~19.7, all-positive EPS
    expect(
      classifyValuationMetric({
        perCurrent: 16.4,
        perHistory: [18, 19.7, 21, 19, 20, 22],
        epsHistory: [1.2, 1.5, 2.0, 1.8],
        hasRevenue: true,
      })
    ).toBe('PE')
  })

  it('two or more negative EPS quarters → PS (earnings unreliable)', () => {
    // 景碩/南電-like: cyclical 載板 with loss quarters
    expect(
      classifyValuationMetric({
        perCurrent: 197,
        perHistory: [80, 109, 150, 200],
        epsHistory: [-1.0, 0.5, -0.3, 2.0],
        hasRevenue: true,
      })
    ).toBe('PS')
  })

  it('current P/E grossly above median (>2.5x, earnings depressed) → PS when revenue exists', () => {
    // 營邦-like: current 65.5 vs median 15.5 = 4.2x, no neg quarters but distorted
    expect(
      classifyValuationMetric({
        perCurrent: 65.5,
        perHistory: [12, 15.5, 18, 20],
        epsHistory: [0.31, 2.0, 5.0, 11.7],
        hasRevenue: true,
      })
    ).toBe('PS')
  })

  it('distorted P/E but NO revenue available → PB fallback', () => {
    expect(
      classifyValuationMetric({
        perCurrent: 65.5,
        perHistory: [12, 15.5, 18, 20],
        epsHistory: [0.31, 2.0, 5.0, 11.7],
        hasRevenue: false,
      })
    ).toBe('PB')
  })

  it('one negative EPS quarter is tolerated → still PE if multiple is clean', () => {
    // 宏捷科-like: current 32.4 < median 42, 1 neg quarter in 13
    expect(
      classifyValuationMetric({
        perCurrent: 32.4,
        perHistory: [30, 42, 50, 38, 45],
        epsHistory: [-1.0, 1.0, 1.5, 2.0, 1.8, 1.2, 1.0, 1.5, 2.0, 1.0, 1.5, 1.8, 1.2],
        hasRevenue: true,
      })
    ).toBe("PE")
  })
})

describe('computeBand (低標=回中位, 高標=回 p75)', () => {
  it('緯創: price 163.5, P/E cur 16.4 / med 19.7 / p75 22.6 → low 196, high 225', () => {
    const r = computeBand({ price: 163.5, currentMultiple: 16.4, lowMultiple: 19.7, highMultiple: 22.6 })
    expect(Math.round(r.low)).toBe(196)
    expect(Math.round(r.high)).toBe(225)
  })

  it('景碩 P/S: price 698, cur proxy 4.52x median → low/high below current (expensive)', () => {
    // proxy ratio form: current is 4.52x the median proxy; p75 ~ a bit above median
    const r = computeBand({ price: 698, currentMultiple: 4.52, lowMultiple: 1.0, highMultiple: 1.06 })
    expect(Math.round(r.low)).toBe(154)
    expect(Math.round(r.high)).toBe(164)
  })

  it('returns null band on non-positive / non-finite current multiple', () => {
    expect(computeBand({ price: 100, currentMultiple: 0, lowMultiple: 10, highMultiple: 12 }).low).toBeNull()
    expect(computeBand({ price: 100, currentMultiple: NaN, lowMultiple: 10, highMultiple: 12 }).high).toBeNull()
  })
})

describe('classifyPosition (紅綠燈)', () => {
  it('price below low → cheap (🟢)', () => {
    expect(classifyPosition({ price: 345, low: 461, high: 749 })).toBe('cheap')
  })
  it('price above high → expensive (🔴)', () => {
    expect(classifyPosition({ price: 698, low: 154, high: 164 })).toBe('expensive')
  })
  it('price within band → fair (🟡)', () => {
    expect(classifyPosition({ price: 564, low: 521, high: 670 })).toBe('fair')
  })
  it('null band → unknown', () => {
    expect(classifyPosition({ price: 100, low: null, high: null })).toBe('unknown')
  })
})

describe('computePsProxy (自推 P/S 河流圖: price ÷ 滾動 TTM 營收)', () => {
  it('builds rolling-12m TTM proxy and returns current/median/p75 (shares cancel in ratio)', () => {
    // 24 months of flat revenue=100, price ramps 10→20 over the window.
    const months = Array.from({ length: 24 }, (_, i) => `2024-${String((i % 12) + 1).padStart(2, '0')}`)
    // build distinct month keys across 2 years
    const keys = []
    for (let y = 2024; y <= 2025; y++) for (let m = 1; m <= 12; m++) keys.push(`${y}-${String(m).padStart(2, '0')}`)
    const revenueByMonth = {}
    const priceByMonth = {}
    keys.forEach((k, i) => {
      revenueByMonth[k] = 100 // flat → TTM = 1200 from month 12 onward
      priceByMonth[k] = 10 + i // ramps
    })
    const r = computePsProxy({ months: keys, revenueByMonth, priceByMonth, currentPrice: 33 })
    // proxies exist only where 12m TTM available (from the 12th month on)
    expect(r.current).toBeGreaterThan(0)
    expect(r.median).toBeGreaterThan(0)
    expect(r.p75).toBeGreaterThanOrEqual(r.median)
  })

  it('returns nulls when insufficient revenue history (<12 months)', () => {
    const r = computePsProxy({ months: ['2025-01', '2025-02'], revenueByMonth: { '2025-01': 100, '2025-02': 100 }, priceByMonth: { '2025-01': 10, '2025-02': 11 }, currentPrice: 11 })
    expect(r.median).toBeNull()
  })
})

describe('percentileRank (現值在自身歷史第幾百分位)', () => {
  const h = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]
  it('mid value → ~50th percentile', () => {
    expect(percentileRank(50, h)).toBe(50)
  })
  it('above all → 100th', () => {
    expect(percentileRank(105, h)).toBe(100)
  })
  it('below all → 0th', () => {
    expect(percentileRank(5, h)).toBe(0)
  })
  it('NaN value or empty history → null', () => {
    expect(percentileRank(NaN, h)).toBeNull()
    expect(percentileRank(50, [])).toBeNull()
  })
})

describe('positionFromPercentile (紅綠燈門檻 ≤25 / 25-75 / ≥75)', () => {
  it('≤25 → cheap', () => expect(positionFromPercentile(15)).toBe('cheap'))
  it('25-75 → fair', () => expect(positionFromPercentile(50)).toBe('fair'))
  it('≥75 → expensive', () => expect(positionFromPercentile(85)).toBe('expensive'))
  it('null → unknown', () => expect(positionFromPercentile(null)).toBe('unknown'))
})

describe('valuateStock (orchestrator: 自動選尺 → band → 紅綠燈)', () => {
  it('緯創-like clean-earnings stock currently cheap on own history → PE 尺, 位置 cheap', () => {
    // Realistic: perHistory is date-ordered and ENDS with the recent (cheap) values, the way
    // the fetcher supplies it (perCurrent == last of perHistory). Mostly-high 3Y, recent low.
    const perHistory = [20, 22, 24, 26, 28, 25, 23, 21, 24, 26, 16, 16, 16]
    const r = valuateStock({
      code: '3231',
      price: 163.5,
      perCurrent: 16,
      perHistory,
      pbrCurrent: 2.7,
      pbrHistory: [2, 2.5, 3, 3.5, 2.8, 2.7, 2.7],
      epsHistory: [1.2, 1.5, 2.0, 1.8],
    })
    expect(r.metric).toBe('PE')
    expect(r.position).toBe('cheap') // recent ~16 sits at the bottom of its own 3Y range
    expect(r.percentile).toBeLessThanOrEqual(25)
    expect(r.low).toBeLessThan(r.high)
    expect(Number.isFinite(r.low)).toBe(true)
    // 第二參考: other metrics' percentiles for cross-check (P/B here)
    expect(Array.isArray(r.references)).toBe(true)
    const pbRef = r.references.find((x) => x.metric === 'PB')
    expect(pbRef).toBeTruthy()
    expect(typeof pbRef.percentile).toBe('number')
    expect(['cheap', 'fair', 'expensive', 'unknown']).toContain(pbRef.position)
  })

  it('negEPS scaling: 1 loss quarter is tolerated only with enough history (≥8 quarters)', () => {
    // 1 neg in 4 quarters (25%) → too noisy → NOT PE
    expect(
      classifyValuationMetric({ perCurrent: 20, perHistory: [18, 20, 22], epsHistory: [-1, 1, 2, 1.5], hasRevenue: true })
    ).toBe('PS')
    // 1 neg in 12 quarters → tolerated → PE
    expect(
      classifyValuationMetric({
        perCurrent: 20,
        perHistory: [18, 20, 22],
        epsHistory: [-1, 1, 2, 1.5, 1, 2, 1.5, 1, 2, 1.5, 1, 2],
        hasRevenue: true,
      })
    ).toBe('PE')
  })

  it('載板 stock with loss quarters → PS 尺 from self-derived revenue proxy, 位置 expensive', () => {
    // current proxy way above its own history → expensive
    const keys = []
    for (let y = 2024; y <= 2025; y++) for (let m = 1; m <= 12; m++) keys.push(`${y}-${String(m).padStart(2, '0')}`)
    const revenueByMonth = {}
    const priceByMonth = {}
    keys.forEach((k) => {
      revenueByMonth[k] = 1000 // flat → TTM 12000
      priceByMonth[k] = 100 // historical price flat → proxy flat
    })
    const r = valuateStock({
      code: '3189',
      price: 400, // current price 4x historical → current proxy 4x median → expensive
      perCurrent: 197,
      perHistory: [80, 109, 150, 200],
      epsHistory: [-1.0, 0.5, -0.3, 2.0], // 2 neg → not PE
      months: keys,
      revenueByMonth,
      priceByMonth,
    })
    expect(r.metric).toBe('PS')
    expect(r.position).toBe('expensive')
    expect(r.low).toBeLessThan(400)
  })

  it('returns metric + null band gracefully when data missing', () => {
    const r = valuateStock({ code: '9999', price: 100, perCurrent: NaN, perHistory: [], epsHistory: [], pbrCurrent: NaN, pbrHistory: [] })
    expect(['PE', 'PS', 'PB']).toContain(r.metric)
    expect(r.position).toBe('unknown')
  })
})
