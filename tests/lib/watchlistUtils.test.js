import { describe, expect, it } from 'vitest'
import { buildWeeklyReportTemplate } from '../../src/lib/promptTemplateCatalog.js'
import {
  formatWatchlistReferenceSegment,
  getWatchlistPriceSourceLabel,
  resolveWatchlistPriceSource,
} from '../../src/lib/watchlistReference.js'
import { normalizeWatchlistItem } from '../../src/lib/watchlistUtils.js'

describe('watchlist price-source authority', () => {
  it.each([
    ['market', { currentPrice: 102, priceSource: 'market' }, 'market', '收盤價'],
    ['intraday', { currentPrice: 102, priceSource: 'intraday' }, 'intraday', '盤中價'],
    [
      'intraday flag on market row',
      { currentPrice: 102, priceSource: 'market', isIntraday: true },
      'intraday',
      '盤中價',
    ],
    ['manual', { currentPrice: 102, priceSource: 'manual' }, 'manual', '手動參考價'],
    ['legacy manual', { currentPrice: ' 102 ' }, 'manual', '手動參考價'],
    [
      'missing despite a market flag',
      { currentPrice: 0, priceSource: 'market' },
      'missing',
      '報價未取得',
    ],
    ['malformed missing', { currentPrice: '1e3', priceSource: 'market' }, 'missing', '報價未取得'],
  ])('resolves and labels a %s row byte-for-byte', (_case, row, source, label) => {
    const resolved = resolveWatchlistPriceSource(row)
    expect(resolved).toBe(source)
    expect(getWatchlistPriceSourceLabel(resolved)).toBe(label)
  })

  it('fails an unknown source closed to the missing label', () => {
    expect(getWatchlistPriceSourceLabel('realtime')).toBe('報價未取得')
  })
})

describe('formatWatchlistReferenceSegment', () => {
  it.each([
    [
      'dated market quote',
      { currentPrice: 102, asOf: '2026-07-18', priceSource: 'market' },
      '收盤價102（截至 2026-07-18）',
    ],
    [
      'dated intraday quote',
      { currentPrice: 113.4, asOf: '2026-12-29', priceSource: 'intraday' },
      '盤中價113.4（截至 2026-12-29）',
    ],
    [
      'undated market quote',
      { currentPrice: 102, priceSource: 'market' },
      '收盤價102（截至 日期未記錄）',
    ],
    [
      'dated manual reference',
      { currentPrice: 102, asOf: '2026-07-18' },
      '手動參考價102（截至 2026-07-18，偏舊）',
    ],
    ['undated manual reference', { currentPrice: 102 }, '手動參考價102（截至 日期未記錄，偏舊）'],
    ['missing quote', { currentPrice: 0 }, '報價未取得'],
    // A source flag alone must never assert a price we do not have.
    [
      'market row whose quote is zero',
      { currentPrice: 0, asOf: '2026-07-18', priceSource: 'market' },
      '報價未取得',
    ],
    [
      'market row whose quote is negative',
      { currentPrice: -5, asOf: '2026-07-18', priceSource: 'market' },
      '報價未取得',
    ],
    ['market row with no quote field', { asOf: '2026-07-18', priceSource: 'market' }, '報價未取得'],
  ])('formats a %s byte-for-byte', (_case, row, expected) => {
    expect(formatWatchlistReferenceSegment(row)).toBe(expected)
  })

  it.each([
    ['boolean true', true],
    ['boolean false', false],
    ['single-element array', [1500]],
    ['empty array', []],
    ['coercible object', { valueOf: () => 1500 }],
    ['Date object', new Date('2026-07-18T00:00:00+08:00')],
    ['whitespace-only string', '  '],
    ['non-numeric string', 'abc'],
    ['scientific-notation string', '1e3'],
    ['hexadecimal string', '0x10'],
    ['positive infinity', Infinity],
    ['negative infinity', -Infinity],
    ['NaN', NaN],
    ['null', null],
    ['undefined', undefined],
  ])('rejects a %s price byte-for-byte', (_case, currentPrice) => {
    expect(formatWatchlistReferenceSegment({ currentPrice, asOf: '2026-07-18' })).toBe('報價未取得')
  })

  it('rejects Symbol prices without throwing or fabricating a quote', () => {
    const formatSymbolPrice = () =>
      formatWatchlistReferenceSegment({
        currentPrice: Symbol('1500'),
        asOf: '2026-07-18',
      })

    expect(formatSymbolPrice).not.toThrow()
    expect(formatSymbolPrice()).toBe('報價未取得')
  })

  it.each([
    ['plain decimal string', '1500', '手動參考價1500（截至 2026-07-18，偏舊）'],
    ['trimmed decimal string', ' 12 ', '手動參考價12（截至 2026-07-18，偏舊）'],
  ])('accepts a %s byte-for-byte', (_case, currentPrice, expected) => {
    expect(formatWatchlistReferenceSegment({ currentPrice, asOf: '2026-07-18' })).toBe(expected)
  })

  it.each([
    ['array', []],
    ['string', 'not-a-row'],
    ['null', null],
  ])('rejects a %s canonicalRow byte-for-byte', (_case, canonicalRow) => {
    expect(formatWatchlistReferenceSegment(canonicalRow)).toBe('報價未取得')
  })
})

describe('normalizeWatchlistItem', () => {
  it('F2: falls back to positive legacy prices when canonical hybrid fields are zero', () => {
    const result = normalizeWatchlistItem({
      code: '2454',
      name: '聯發科',
      currentPrice: 0,
      price: 95,
      entryPrice: 0,
      target: 100,
    })

    expect(result.currentPrice).toBe(95)
    expect(result.entryPrice).toBe(100)
  })

  it('rejects coercible non-scalars in canonical and legacy price fields', () => {
    const result = normalizeWatchlistItem({
      code: '2330',
      name: '台積電',
      currentPrice: true,
      price: [1500],
      entryPrice: new Date('2026-07-18T00:00:00+08:00'),
      target: { valueOf: () => 1450 },
      asOf: '2026-07-18',
    })

    expect(result).toMatchObject({
      currentPrice: 0,
      entryPrice: 0,
      asOf: null,
    })
  })

  it('accepts trimmed decimal strings but rejects exponent and hexadecimal price syntax', () => {
    const accepted = normalizeWatchlistItem({
      code: '2330',
      name: '台積電',
      currentPrice: ' 1500 ',
      entryPrice: ' 1450 ',
      asOf: '2026-07-18',
    })
    const rejected = normalizeWatchlistItem({
      code: '2454',
      name: '聯發科',
      currentPrice: '1e3',
      price: '0x10',
      entryPrice: '1e3',
      target: '0x10',
      asOf: '2026-07-18',
    })

    expect(accepted).toMatchObject({
      currentPrice: 1500,
      entryPrice: 1450,
      asOf: '2026-07-18',
    })
    expect(rejected).toMatchObject({
      currentPrice: 0,
      entryPrice: 0,
      asOf: null,
    })
  })

  it('renders a normalized legacy market row as manual when transient priceSource is absent', () => {
    const normalized = normalizeWatchlistItem({
      code: '2330',
      name: '台積電',
      price: '1500',
      entryPrice: 1450,
      asOf: '2026-07-18',
      priceSource: 'market',
    })

    expect(normalized).toMatchObject({
      currentPrice: 1500,
      entryPrice: 1450,
      asOf: '2026-07-18',
    })
    expect(normalized).not.toHaveProperty('priceSource')
    expect(formatWatchlistReferenceSegment(normalized)).toBe(
      '手動參考價1500（截至 2026-07-18，偏舊）'
    )
  })

  it('lets the weekly surface reattach a raw legacy market source after normalization', () => {
    const report = buildWeeklyReportTemplate({
      watchlist: [
        {
          code: '2330',
          name: '台積電',
          price: '1500',
          entryPrice: 1450,
          asOf: '2026-07-18',
          priceSource: 'market',
        },
      ],
    })

    expect(report).toContain(
      '台積電(2330) | 收盤價1500（截至 2026-07-18） | 進場1450 | 狀態：觀察中'
    )
  })
})

// #1189: user declaration survives every normalizer, without name/code inference.
describe('watchlist declared instrument type', () => {
  it.each(['股票', 'ETF', '權證', '指數', '債券', ' 權証 '])('preserves %j canonically', (type) => {
    const row = normalizeWatchlistItem({ code: 'TWI', name: '任意名稱', type })
    expect(row.type).toBe(type === ' 權証 ' ? '權證' : type)
  })
  it.each([undefined, null, '', 'index', 'etf', 'ETF/指數', '上市', '上櫃', true, ['指數'], {}])(
    'omits invalid declaration %j without coercion',
    (type) => {
      expect(
        normalizeWatchlistItem({ code: 'TWI', name: '權證指數債券', type })
      ).not.toHaveProperty('type')
    }
  )
})
