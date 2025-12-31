// @ts-check
import { describe, expect, it } from 'vitest'
import { extractEventPrimaryStockCode } from '../../src/lib/eventUtils.js'

describe('lib/eventUtils.extractEventPrimaryStockCode (A7 deep-link)', () => {
  it('returns null for null / undefined / non-object', () => {
    expect(extractEventPrimaryStockCode(null)).toBeNull()
    expect(extractEventPrimaryStockCode(undefined)).toBeNull()
    expect(extractEventPrimaryStockCode('2330')).toBeNull()
    expect(extractEventPrimaryStockCode(2330)).toBeNull()
  })

  it('reads stockCodes string array (normalized timeline events)', () => {
    expect(extractEventPrimaryStockCode({ stockCodes: ['2330', '2317'] })).toBe('2330')
  })

  it('reads stocks string array (event-calendar shape)', () => {
    expect(extractEventPrimaryStockCode({ stocks: ['3017'] })).toBe('3017')
  })

  it('reads stocks object array with code field', () => {
    expect(extractEventPrimaryStockCode({ stocks: [{ code: '0050', name: '元大台灣50' }] })).toBe(
      '0050'
    )
  })

  it('reads relatedStocks object array (RSS news shape from NewsFeedCard)', () => {
    expect(
      extractEventPrimaryStockCode({
        relatedStocks: [
          { code: '2454', name: '聯發科' },
          { code: '2330', name: '台積電' },
        ],
      })
    ).toBe('2454')
  })

  it('falls back to top-level code / ticker / stockCode', () => {
    expect(extractEventPrimaryStockCode({ code: '6505' })).toBe('6505')
    expect(extractEventPrimaryStockCode({ ticker: '2412' })).toBe('2412')
    expect(extractEventPrimaryStockCode({ stockCode: '1101' })).toBe('1101')
  })

  it('uppercases warrant suffix codes (e.g., 702157L)', () => {
    expect(extractEventPrimaryStockCode({ stocks: ['702157l'] })).toBe('702157L')
  })

  it('returns null when no stock code is present anywhere', () => {
    expect(extractEventPrimaryStockCode({ id: 'fomc-2026-06-18' })).toBeNull()
    expect(extractEventPrimaryStockCode({ stocks: [], relatedStocks: [] })).toBeNull()
    expect(extractEventPrimaryStockCode({ stocks: ['not-a-stock'] })).toBeNull()
  })

  it('priority: stockCodes > stocks > relatedStocks > top-level', () => {
    const event = {
      stockCodes: ['1111'],
      stocks: ['2222'],
      relatedStocks: [{ code: '3333' }],
      code: '4444',
    }
    expect(extractEventPrimaryStockCode(event)).toBe('1111')
  })

  it('skips non-matching entries and tries the next candidate', () => {
    expect(
      extractEventPrimaryStockCode({
        stocks: ['not-numeric', { code: 'still-not' }],
        relatedStocks: [{ code: '2330' }],
      })
    ).toBe('2330')
  })
})
