import { describe, expect, it } from 'vitest'
import {
  HPI_DISCLOSURE_ORDER,
  isHpiCalendarDate,
  resolveHoldingsPriceIndexDisclosures,
} from '../../src/lib/holdingsPriceIndexDisclosures.js'
import { HPI_DISCLOSURES } from '../../api/_lib/holdings-price-index-reader.js'

const ok = (overrides = {}) => ({
  disclosures: [...HPI_DISCLOSURE_ORDER],
  coverage: { excludedWarrantCount: 2 },
  ...overrides,
})

describe('resolveHoldingsPriceIndexDisclosures（§1.1 token → fixed copy）', () => {
  it('the consumer order is the reader order', () => {
    expect([...HPI_DISCLOSURE_ORDER]).toEqual([...HPI_DISCLOSURES])
  })

  it('maps the four tokens to the §1.1 copy, warrant count from coverage.excludedWarrantCount', () => {
    expect(resolveHoldingsPriceIndexDisclosures(ok())).toEqual([
      { token: 'price_return_only', text: '只看持股價格' },
      { token: 'excludes_dividends_cash_and_flows', text: '不含股息、現金與入出金' },
      { token: 'excludes_warrants', text: '權證 2 檔不計入' },
      {
        token: 'previous_close_rebalance',
        text: '假設每日收盤後依當時持股換倉，不反映日內成交時點與成交價',
      },
    ])
  })

  it.each([
    ['missing', { disclosures: HPI_DISCLOSURE_ORDER.slice(0, 3) }],
    ['repeated', { disclosures: [...HPI_DISCLOSURE_ORDER.slice(0, 3), 'excludes_warrants'] }],
    ['unknown', { disclosures: [...HPI_DISCLOSURE_ORDER.slice(0, 3), 'x'] }],
    ['reordered', { disclosures: [...HPI_DISCLOSURE_ORDER].reverse() }],
    ['extra', { disclosures: [...HPI_DISCLOSURE_ORDER, 'price_return_only'] }],
    ['not an array', { disclosures: 'price_return_only' }],
    ['warrant count null', { coverage: { excludedWarrantCount: null } }],
    ['warrant count negative', { coverage: { excludedWarrantCount: -1 } }],
    ['warrant count fractional', { coverage: { excludedWarrantCount: 0.5 } }],
    ['warrant count string', { coverage: { excludedWarrantCount: '1' } }],
    ['coverage missing', { coverage: undefined }],
  ])('%s → null', (_label, overrides) => {
    expect(resolveHoldingsPriceIndexDisclosures(ok(overrides))).toBeNull()
  })

  it('zero warrants is a valid count', () => {
    expect(
      resolveHoldingsPriceIndexDisclosures(ok({ coverage: { excludedWarrantCount: 0 } }))[2].text
    ).toBe('權證 0 檔不計入')
  })
})

describe('isHpiCalendarDate', () => {
  it.each(['2026-02-28', '2024-02-29', '2026-12-31'])('%s is a real date', (value) => {
    expect(isHpiCalendarDate(value)).toBe(true)
  })
  it.each([
    '2026-02-30',
    '2025-02-29',
    '2026-13-01',
    '2026-00-10',
    '2026/10/01',
    '2026-1-01',
    '',
    null,
    20261001,
  ])('%s is not', (value) => {
    expect(isHpiCalendarDate(value)).toBe(false)
  })
})
