// @ts-check
import { describe, expect, it } from 'vitest'
import { buildWeeklyExportViewModel } from '../../src/lib/weeklyExportViewModel.js'
import {
  buildWeeklyPdfDataFromViewModel,
  renderWeeklyReportText,
} from '../../src/lib/weeklyExportAdapters.js'

const SNAPSHOT = {
  asOf: '2026-12-23',
  serverToday: '2026-12-24',
  basis: 'twse-official',
  collectorErrorCount: 0,
  degraded: false,
  fallback: false,
  prices: {
    9901: { close: 1100 },
    9902: { close: 520 },
    9903: { close: 410 },
    9904: { close: 120 },
  },
}

describe('PD-70 item #7 · weekly export formatted & unreadable qty', () => {
  it('calculates full totals and 4/4 coverage when qty uses thousand separators or fullwidth digits', () => {
    const holdings = [
      { code: '9901', name: '測試甲', qty: '1,000', cost: 1000, type: '股票' },
      { code: '9902', name: '測試乙', qty: 1000, cost: 500, type: '股票' },
      { code: '9903', name: '測試丙', qty: '１０００', cost: 400, type: '股票' },
      { code: '9904', name: '測試丁', qty: 1000, cost: 100, type: '股票' },
    ]
    const model = buildWeeklyExportViewModel({
      holdings,
      closePrice: { state: 'certified', snapshot: SNAPSHOT },
      now: new Date('2026-12-24T04:00:00.000Z'),
    })
    const text = renderWeeklyReportText(model)

    expect(model.valuation.coverage).toEqual({ eligible: 4, priced: 4 })
    expect(model.valuation.aggregate.pricedValue).toBe(2150000)
    expect(model.valuation.aggregate.pnl).toBe(150000)
    expect(text).toContain('4/4 檔有收盤價')
  })

  it.each(['—', '', null])(
    'excludes unreadable qty=%j from totals, reports 3/4 coverage, and names the stock in text and PDF',
    (badQty) => {
      const holdings = [
        { code: '9901', name: '測試甲', qty: '1,000', cost: 1000, type: '股票' },
        { code: '9902', name: '測試乙', qty: 1000, cost: 500, type: '股票' },
        { code: '9903', name: '測試丙', qty: '１０００', cost: 400, type: '股票' },
        { code: '9904', name: '測試丁', qty: badQty, cost: 100, type: '股票' },
      ]
      const model = buildWeeklyExportViewModel({
        holdings,
        closePrice: { state: 'certified', snapshot: SNAPSHOT },
        now: new Date('2026-12-24T04:00:00.000Z'),
      })
      const text = renderWeeklyReportText(model)
      const pdf = buildWeeklyPdfDataFromViewModel(model)
      const pdfText = JSON.stringify(pdf)

      expect(model.valuation.coverage).toEqual({ eligible: 4, priced: 3 })
      expect(model.valuation.excluded).toContainEqual({
        code: '9904',
        name: '測試丁',
        reason: 'invalid-qty',
      })
      expect(model.valuation.aggregate.pricedValue).toBe(2030000)
      expect(model.valuation.aggregate.pnl).toBe(130000)
      expect(text).toContain('3/4 檔有收盤價')
      expect(text).toContain('不含 1 檔股數讀不到：測試丁(9904)')
      expect(text).toContain('股數讀不到（原值：')
      expect(pdfText).toContain('不含 1 檔股數讀不到：測試丁(9904)')
    }
  )
})
