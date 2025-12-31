import { describe, expect, it } from 'vitest'
import {
  isVerifiedSectorFlow,
  readChipsProvenance,
  projectSectorFlowLastGood,
} from '../../src/lib/chipsProvenance.js'

describe('isVerifiedSectorFlow', () => {
  it.each([
    [
      'all-zero amounts',
      [
        { sectorCode: '24', amt: 0 },
        { sectorCode: '17', amt: -0 },
      ],
    ],
    [
      'partially-null sector amounts',
      [
        { sectorCode: '24', amt: 12 },
        { sectorCode: '17', amt: null },
      ],
    ],
  ])('accepts legal %s with a canonical owning day', (_label, rows) => {
    expect(isVerifiedSectorFlow({ rows, resolvedTradingDay: '2026-07-24' })).toBe(true)
  })

  it.each([
    ['rows:null', { rows: null, resolvedTradingDay: '2026-07-24' }],
    ['rows:[]', { rows: [], resolvedTradingDay: '2026-07-24' }],
    ['rows:[null]', { rows: [null], resolvedTradingDay: '2026-07-24' }],
    ['rows:[undefined]', { rows: [undefined], resolvedTradingDay: '2026-07-24' }],
    ['rows:[{}]', { rows: [{}], resolvedTradingDay: '2026-07-24' }],
    ['missing owning day', { rows: [{ sectorCode: '24', amt: 1 }] }],
    [
      'ISO build timestamp instead of owning day',
      {
        rows: [{ sectorCode: '24', amt: 1 }],
        resolvedTradingDay: '2026-07-24T14:03:02.056Z',
      },
    ],
  ])('rejects %s', (_label, candidate) => {
    expect(isVerifiedSectorFlow(candidate)).toBe(false)
  })
})

describe('readChipsProvenance · legacy payload identity', () => {
  it('preserves the exact pre-v2 portfolioId from meta instead of erasing it', () => {
    const provenance = readChipsProvenance({
      date: '2026-07-24',
      holdings: [{ code: '2330', status: 'ok' }],
      meta: {
        portfolioId: 'family-income',
        snapshotDate: '2026-07-24',
        generatedAt: '2026-07-24T10:00:00.000Z',
      },
    })

    expect(provenance).toEqual({
      status: 'live',
      portfolioId: 'family-income',
      resolvedTradingDay: '2026-07-24',
      version: '2026-07-24T10:00:00.000Z',
      coverage: { requested: 1, resolved: 1, unavailable: 0 },
    })
  })
})

// #1357 request-day certification: direct projection cannot bypass hook selection.
describe('request certified sector candidates', () => {
  it.each(['2026-06-11', '2026-02-30', '2026-06-07', null])(
    'projection rejects own day %s',
    (resolvedTradingDay) => {
      expect(
        projectSectorFlowLastGood(
          { rows: [{ sectorCode: '24', amt: 1 }], resolvedTradingDay },
          {},
          '2026-06-10'
        )
      ).toBeNull()
    }
  )
  it.each(['bad', null, '2026-06-13', '2026-06-31'])(
    'projection rejects request day %s',
    (requestDay) => {
      expect(
        projectSectorFlowLastGood(
          { rows: [{ sectorCode: '24', amt: 1 }], resolvedTradingDay: '2026-06-10' },
          {},
          requestDay
        )
      ).toBeNull()
    }
  )
})

// #1385 §4: request bound → expected close → marker degree. Literal calendar oracles.
import { chipsTradingDayLag } from '../../src/lib/chipsProvenance.js'
import { formatFallbackSuffix } from '../../src/lib/asOfPresentation.js'
describe('chips marker uses canonical expected close', () => {
  it.each([
    ['2026-09-18', '2026-09-18', 0],
    ['2026-09-17', '2026-09-18', 1],
    ['2026-09-16', '2026-09-18', 2],
    ['2026-09-18', '2026-09-19', 0], // 2026-09-19(Sat)
    ['2026-09-17', '2026-09-19', 1],
    ['2026-10-08', '2026-10-12', 1], // 2026-10-09(Fri) National Day holiday + weekend
  ])('%s relative to %s is %s trading days', (own, bound, lag) => {
    expect(chipsTradingDayLag(own, bound)).toBe(lag)
  })
  it('degree 1 and >=2 use the exact shared LOCK copy', () => {
    expect(formatFallbackSuffix(chipsTradingDayLag('2026-09-17', '2026-09-19'))).toBe(
      ' · 停在前一交易日'
    )
    expect(formatFallbackSuffix(chipsTradingDayLag('2026-09-16', '2026-09-19'))).toBe(
      ' · 資料停在 2 個交易日前'
    )
  })
})
