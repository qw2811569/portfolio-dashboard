// @ts-check

import { afterEach, describe, expect, it, vi } from 'vitest'
import { PERSONAS, scoreByPersona, scoreSwing, scoreTrend } from '../../src/lib/personaEngine.js'
import {
  PERSONA_MA_LOOKBACK_DAYS,
  buildAdjustedCloseMASignals,
  buildPersonaMarketSignals,
  normalizeCloseRow,
  prefetchPersonaMAPriceHistory,
  resolveDaysToTrackedEvent,
  selectHighTierPersonaMAPrefetchCodes,
} from '../../src/lib/personaSignalWiring.js'

afterEach(() => {
  vi.useRealTimers()
})

function setNeutralScoringMonth() {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-06-21T04:00:00.000Z'))
}

/**
 * @param {number[]} closes
 * @param {string} [startDate]
 * @returns {Array<{ date: string, close: number }>}
 */
function makePriceRows(closes, startDate = '2026-01-01') {
  const [year, month, day] = startDate.split('-').map((part) => Number(part))
  const start = new Date(Date.UTC(year, month - 1, day))

  return closes.map((close, index) => {
    const date = new Date(start.getTime())
    date.setUTCDate(start.getUTCDate() + index)
    return {
      date: date.toISOString().slice(0, 10),
      close,
    }
  })
}

describe('personaSignalWiring', () => {
  it('wires adjusted-close MA signals into trend scoring so strong downtrends are no longer invisible', () => {
    setNeutralScoringMonth()
    const priceHistory = makePriceRows([...Array(40).fill(110), ...Array(20).fill(80)])

    const signals = buildPersonaMarketSignals({
      code: '3013',
      price: 75,
      priceHistory,
      pendingEvents: [],
      today: '2026/06/21',
    })

    expect(signals).toMatchObject({
      ma20: 80,
      ma60: 100,
      priceVsMA20: -5,
    })
    expect(signals).not.toHaveProperty('price')

    const result = scoreByPersona(PERSONAS.trend, { price: 75, ...signals })
    expect(result.score).toBe(-2)
    expect(result.reasons).toContain('強空頭趨勢')
  })

  it('keeps MA fields absent when fewer than 60 valid closes are available', () => {
    setNeutralScoringMonth()
    const signals = buildPersonaMarketSignals({
      code: '3013',
      price: 75,
      priceHistory: makePriceRows(Array(59).fill(80)),
      pendingEvents: [],
      today: '2026/06/21',
    })

    expect(signals).not.toHaveProperty('ma20')
    expect(signals).not.toHaveProperty('ma60')
    expect(signals).not.toHaveProperty('priceVsMA20')

    const result = scoreTrend(signals)
    expect(result.score).toBe(0)
    expect(result.reasons).not.toContain('強空頭趨勢')
    expect(result.reasons).not.toContain('空頭')
  })

  it('threads today into asOfDate for deterministic trend seasonality scoring', () => {
    const signals = buildPersonaMarketSignals({
      code: '3013',
      price: 75,
      priceHistory: [],
      pendingEvents: [],
      today: '2026/01/15',
    })

    expect(signals.asOfDate).toBe('2026-01-15')
    expect(scoreTrend(signals).score).toBe(-1)
  })

  it('wires priceVsMA20 into swing scoring for the below-month-line branch', () => {
    const signals = buildPersonaMarketSignals({
      code: '1799',
      price: 75,
      priceHistory: makePriceRows([...Array(40).fill(110), ...Array(20).fill(80)]),
      pendingEvents: [],
      today: '2026/06/21',
    })

    const result = scoreByPersona(PERSONAS.swing, signals)
    expect(result.score).toBe(-1)
    expect(result.reasons).toContain('跌破月線')
  })

  it('wires 0-7 day tracked events into swing event-window scoring', () => {
    const signals = buildPersonaMarketSignals({
      code: '4562',
      price: 120,
      priceHistory: [],
      pendingEvents: [
        { status: 'tracking', eventDate: '2026-06-25', stocks: ['穎漢 4562'] },
        { status: 'tracking', eventDate: '2026-06-30', stocks: ['穎漢 4562'] },
        { status: 'tracking', eventDate: '2026-06-22', stocks: ['其他 2330'] },
      ],
      today: '2026/06/21',
    })

    expect(signals.daysToEvent).toBe(4)
    const result = scoreSwing(signals)
    expect(result.score).toBe(1)
    expect(result.reasons).toContain('事件窗口內')
  })

  it('resolves tracked-event days only for matching non-past parseable events', () => {
    expect(
      resolveDaysToTrackedEvent({
        code: '3013',
        pendingEvents: [{ eventDate: '2026-06-25', stocks: ['其他 2330'] }],
        today: '2026/06/21',
      })
    ).toBeUndefined()

    expect(
      resolveDaysToTrackedEvent({
        code: '3013',
        pendingEvents: [{ eventDate: '2026-06-20', stocks: ['欣興 3013'] }],
        today: '2026/06/21',
      })
    ).toBeUndefined()

    expect(
      resolveDaysToTrackedEvent({
        code: '3013',
        pendingEvents: [{ eventDate: '06/25/2026', stocks: ['欣興 3013'] }],
        today: '2026/06/21',
      })
    ).toBeUndefined()

    expect(
      resolveDaysToTrackedEvent({
        code: '3013',
        pendingEvents: [
          { eventDate: '2026-06-30', stocks: ['欣興 3013'] },
          { eventDate: '2026-06-23', stocks: ['欣興 3013'] },
          { eventDate: '2026-06-25', stocks: ['欣興 3013'] },
        ],
        today: '2026/06/21',
      })
    ).toBe(2)

    expect(
      resolveDaysToTrackedEvent({
        code: '3013',
        pendingEvents: [{ eventDate: '2026/06/21', stocks: ['欣興 3013'] }],
        today: '2026/06/21',
      })
    ).toBe(0)
  })

  it('normalizes valid close aliases and drops unusable close rows', () => {
    expect(normalizeCloseRow({ date: '2026-06-21', close: null }, 0)).toBeNull()
    expect(normalizeCloseRow({ date: '2026-06-21', close: 0 }, 1)).toBeNull()
    expect(normalizeCloseRow({ date: '2026-06-21', close: -1 }, 2)).toBeNull()

    expect(normalizeCloseRow({ date: '2026-06-21', closingPrice: 101 }, 3)?.close).toBe(101)
    expect(normalizeCloseRow({ date: '2026-06-21', Closing_Price: 102 }, 4)?.close).toBe(102)
    expect(normalizeCloseRow({ date: '2026-06-21', Close: 103 }, 5)?.close).toBe(103)
  })

  it('sorts unparseable close dates to the end before computing latest MA windows', () => {
    const signals = buildAdjustedCloseMASignals(
      [{ date: '06/01/2026', close: 200 }, ...makePriceRows(Array(60).fill(100))],
      120
    )

    expect(normalizeCloseRow({ date: '06/01/2026', close: 200 }, 0)?.time).toBeNull()
    expect(signals.ma20).toBe(105)
    expect(signals.ma60).toBeCloseTo(101.6666666667)
    expect(signals.priceVsMA20).toBe(15)
    expect(signals).not.toHaveProperty('price')
  })

  it('uses Promise.allSettled prefetch semantics: one adjusted fetch failure does not block other MA signals', async () => {
    const workingRows = makePriceRows([...Array(40).fill(110), ...Array(20).fill(80)])
    const fetchAdjustedPriceHistory = vi.fn(async (code) => {
      if (code === '4562') throw new Error('FinMind quota burst')
      return workingRows
    })

    const priceHistoryByCode = await prefetchPersonaMAPriceHistory(['3013', '4562'], {
      fetchAdjustedPriceHistory,
    })

    expect(fetchAdjustedPriceHistory).toHaveBeenNthCalledWith(1, '3013', PERSONA_MA_LOOKBACK_DAYS)
    expect(fetchAdjustedPriceHistory).toHaveBeenNthCalledWith(2, '4562', PERSONA_MA_LOOKBACK_DAYS)
    expect(priceHistoryByCode.has('3013')).toBe(true)
    expect(priceHistoryByCode.has('4562')).toBe(false)

    const successfulSignals = buildPersonaMarketSignals({
      code: '3013',
      price: 75,
      priceHistory: priceHistoryByCode.get('3013'),
      pendingEvents: [],
      today: '2026/06/21',
    })
    const failedSignals = buildPersonaMarketSignals({
      code: '4562',
      price: 75,
      priceHistory: priceHistoryByCode.get('4562'),
      pendingEvents: [],
      today: '2026/06/21',
    })

    expect(successfulSignals.ma60).toBeCloseTo(100)
    expect(failedSignals).not.toHaveProperty('ma20')
  })

  it('uses adjusted close rows for MA20/MA60 while keeping the current quote raw', async () => {
    const adjustedRows = makePriceRows([...Array(40).fill(90), ...Array(20).fill(100)])
    const fetchAdjustedPriceHistory = vi.fn(async () => adjustedRows)

    const priceHistoryByCode = await prefetchPersonaMAPriceHistory(['2330'], {
      fetchAdjustedPriceHistory,
    })

    const signals = buildPersonaMarketSignals({
      code: '2330',
      price: 105,
      priceHistory: priceHistoryByCode.get('2330'),
      pendingEvents: [],
      today: '2026/06/21',
    })

    expect(fetchAdjustedPriceHistory).toHaveBeenCalledWith('2330', PERSONA_MA_LOOKBACK_DAYS)
    expect(signals.ma20).toBe(100)
    expect(signals.ma60).toBeCloseTo(93.3333333333)
    expect(signals.priceVsMA20).toBe(5)
    expect(signals).not.toHaveProperty('price')
  })

  it('avoids a false ex-dividend MA break when adjusted history removes the raw gap', () => {
    const rawExDividendRows = makePriceRows([...Array(59).fill(100), 90])
    const adjustedExDividendRows = makePriceRows(Array(60).fill(90))

    const rawSignals = buildAdjustedCloseMASignals(rawExDividendRows, 90)
    const adjustedSignals = buildAdjustedCloseMASignals(adjustedExDividendRows, 90)

    expect(rawSignals.priceVsMA20).toBeCloseTo(-9.5)
    expect(adjustedSignals.ma20).toBe(90)
    expect(adjustedSignals.ma60).toBe(90)
    expect(adjustedSignals.priceVsMA20).toBe(0)
  })

  it('keeps MA fields absent when adjustedPrice is sponsor-gated', async () => {
    const error = Object.assign(new Error('Your level is free'), { status: 400 })
    const fetchAdjustedPriceHistory = vi.fn(async () => {
      throw error
    })

    const priceHistoryByCode = await prefetchPersonaMAPriceHistory(['2330'], {
      fetchAdjustedPriceHistory,
    })
    const signals = buildPersonaMarketSignals({
      code: '2330',
      price: 90,
      priceHistory: priceHistoryByCode.get('2330'),
      pendingEvents: [],
      today: '2026/06/21',
    })

    expect(priceHistoryByCode.has('2330')).toBe(false)
    expect(signals).not.toHaveProperty('ma20')
    expect(signals).not.toHaveProperty('ma60')
    expect(signals).not.toHaveProperty('priceVsMA20')
  })

  it('prefetches only high-tier quick-scan candidates and caps the MA quota at four codes', async () => {
    const highTierCodes = new Set(['3013', '4562', '1799', '3017', '9999'])
    const dossiers = [
      { code: '3013' },
      { code: '2330' },
      { code: '4562' },
      { code: '1799' },
      { code: '3017' },
      { code: '9999' },
    ]
    const selected = selectHighTierPersonaMAPrefetchCodes(dossiers, (code) =>
      highTierCodes.has(code) ? { tier: 'high' } : { tier: 'medium' }
    )

    expect(selected).toEqual(['3013', '4562', '1799', '3017'])
    expect(selected).not.toContain('2330')

    const fetchAdjustedPriceHistory = vi.fn(async () => makePriceRows(Array(60).fill(100)))
    await prefetchPersonaMAPriceHistory(selected, { fetchAdjustedPriceHistory })

    expect(fetchAdjustedPriceHistory).toHaveBeenCalledTimes(4)
    expect(fetchAdjustedPriceHistory.mock.calls.map(([code]) => code)).toEqual([
      '3013',
      '4562',
      '1799',
      '3017',
    ])
  })
})
