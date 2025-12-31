import { describe, expect, it } from 'vitest'
import {
  getInstrumentMarketKey,
  getInstrumentTypeKey,
  isLikelyWarrantByName,
  isSkippedClosePriceInstrument,
  isSkippedClosePriceInstrumentType,
  isSkippedTargetPriceInstrumentType,
  SKIPPED_CLOSE_PRICE_INSTRUMENT_TYPE_KEYS,
  SKIPPED_TARGET_PRICE_INSTRUMENT_TYPE_KEYS,
} from '../../src/lib/instrumentTypes.js'

describe('getInstrumentTypeKey · canonical instrument-type classification', () => {
  it('normalizes known non-stock labels + aliases to canonical keys', () => {
    expect(getInstrumentTypeKey({ type: '權證' })).toBe('warrant')
    expect(getInstrumentTypeKey({ type: '權証' })).toBe('warrant') // 異體字 variant (証 vs 證)
    expect(getInstrumentTypeKey({ type: 'warrant' })).toBe('warrant')
    expect(getInstrumentTypeKey({ type: 'warrants' })).toBe('warrant')
    expect(getInstrumentTypeKey({ type: 'ETF' })).toBe('etf')
    expect(getInstrumentTypeKey({ type: 'etf' })).toBe('etf')
    expect(getInstrumentTypeKey({ type: 'ETF/指數' })).toBe('etf') // combined bucket
    expect(getInstrumentTypeKey({ type: '指數' })).toBe('index')
    expect(getInstrumentTypeKey({ type: '債券' })).toBe('bond')
    expect(getInstrumentTypeKey({ type: '股票' })).toBe('stock')
  })

  it('leaves market-type labels / unknowns as-is so real stocks are not misclassified', () => {
    // 2330 台積電 is typed 'listed' by live-sync — must NOT resolve to a skipped key.
    expect(getInstrumentTypeKey({ type: 'listed' })).toBe('listed')
    expect(getInstrumentTypeKey({ type: '上市' })).toBe('listed')
    expect(getInstrumentTypeKey({ type: '上櫃' })).toBe('otc')
    expect(isSkippedTargetPriceInstrumentType({ type: 'listed' })).toBe(false)
    expect(isSkippedTargetPriceInstrumentType({ type: '股票' })).toBe(false)
  })

  it('resolves listed / OTC market labels without guessing from stock code', () => {
    expect(getInstrumentMarketKey({ market: 'listed' })).toBe('listed')
    expect(getInstrumentMarketKey({ market: 'twse' })).toBe('listed')
    expect(getInstrumentMarketKey({ type: '上市' })).toBe('listed')
    expect(getInstrumentMarketKey({ market: 'otc' })).toBe('otc')
    expect(getInstrumentMarketKey({ exchange: 'TPEx' })).toBe('otc')
    expect(getInstrumentMarketKey({ instrumentType: '上櫃' })).toBe('otc')
    expect(getInstrumentMarketKey({ type: '股票' })).toBe('auto')
    expect(getInstrumentMarketKey({ code: '5483' })).toBe('auto')
  })

  it('isSkippedTargetPriceInstrumentType skips warrant (incl. 異體字) / ETF / index / bond', () => {
    for (const type of ['權證', '權証', 'warrants', 'ETF', 'etf', 'ETF/指數', '指數', '債券']) {
      expect(isSkippedTargetPriceInstrumentType({ type }), `${type} should be skipped`).toBe(true)
    }
    expect(SKIPPED_TARGET_PRICE_INSTRUMENT_TYPE_KEYS.has('warrant')).toBe(true)
  })

  it('isSkippedClosePriceInstrumentType skips warrant/index/bond but KEEPS ETF + stock', () => {
    // Shioaji has no retail daily kbar for warrants/index/bonds — exclude them
    // from the close-price universe so one warrant cannot degrade the whole cron.
    for (const type of ['權證', '權証', 'warrant', 'warrants', '指數', 'index', '債券', 'bond']) {
      expect(isSkippedClosePriceInstrumentType({ type }), `${type} should be skipped`).toBe(true)
    }
    // ETFs trade like equities and have kbars — 0050 / 00878 報酬 needs their close.
    for (const type of ['ETF', 'etf', '股票', 'stock', 'listed']) {
      expect(isSkippedClosePriceInstrumentType({ type }), `${type} should be kept`).toBe(false)
    }
    expect(SKIPPED_CLOSE_PRICE_INSTRUMENT_TYPE_KEYS.has('warrant')).toBe(true)
    expect(SKIPPED_CLOSE_PRICE_INSTRUMENT_TYPE_KEYS.has('etf')).toBe(false)
  })

  it('isLikelyWarrantByName flags warrant names but not real equity/ETF names', () => {
    // Taiwan warrant names carry 認購/認售/權證 or a 購NN/售NN suffix.
    for (const name of ['加百裕國票58購01', '台積電元大99售03', '某某認購權證', '群創凱基認售88']) {
      expect(isLikelyWarrantByName({ name }), `${name} should look like a warrant`).toBe(true)
    }
    // Real equities / ETFs / funds (incl. index + high-dividend ETFs) must NOT be
    // flagged. Mirrors the live TWSE/TPEx name corpus (0 warrant-regex matches).
    for (const name of [
      '台積電',
      '元大台灣50',
      '富邦台灣加權指數ETF',
      '國泰永續高股息',
      '元大高股息',
      '中信關鍵半導體',
      '群益台灣精選高息',
      '富邦公司治理',
      '士電',
      '創意',
    ]) {
      expect(isLikelyWarrantByName({ name }), `${name} should not look like a warrant`).toBe(false)
    }
    expect(isLikelyWarrantByName('加百裕國票58購01')).toBe(true)
  })

  it('isSkippedClosePriceInstrument catches a warrant mislabeled 股票 via its name', () => {
    // tracked-stocks defaults untyped instruments to 股票 — the name heuristic is
    // the defense-in-depth that still excludes such a warrant from close-price.
    expect(
      isSkippedClosePriceInstrument({ code: '705200', name: '加百裕國票58購01', type: '股票' })
    ).toBe(true)
    expect(
      isSkippedClosePriceInstrument({ code: '705200', name: '加百裕國票58購01', type: '權證' })
    ).toBe(true)
    // Real equity/ETF kept.
    expect(isSkippedClosePriceInstrument({ code: '2330', name: '台積電', type: '股票' })).toBe(
      false
    )
    expect(isSkippedClosePriceInstrument({ code: '0050', name: '元大台灣50', type: 'ETF' })).toBe(
      false
    )
  })
})
