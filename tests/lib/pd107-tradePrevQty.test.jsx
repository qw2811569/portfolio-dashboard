// @ts-check
// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import TradeWizardStep3Preview from '../../src/components/trade/TradeWizardStep3Preview.jsx'
import { previewTradeApply } from '../../src/lib/tradeApply.js'

afterEach(() => {
  cleanup()
})

describe('PD-107 Group E · trade preview reads comma-formatted prev.qty without printing 前：0 股 / 新標的', () => {
  it('shows 前：1,080 股 and omits 新標的 when buying more of a comma-formatted existing holding', () => {
    const preview = previewTradeApply({
      holdings: [
        {
          code: '2330',
          name: '台積電',
          qty: '1,080',
          cost: '900',
          price: '950',
          value: '1,026,000',
        },
      ],
      trades: [
        { code: '2330', name: '台積電', action: '買進', qty: 100, price: 960, fee: 140, tax: 0 },
      ],
    })
    expect(preview.changes[0]).toMatchObject({
      code: '2330',
      beforeQty: 1080,
      afterQty: 1180,
      beforeValue: 1026000,
    })

    render(<TradeWizardStep3Preview preview={preview} />)
    const row = screen.getByTestId('trade-wizard-diff-row')
    expect(row.textContent).toContain('前：1,080 股')
    expect(row.textContent).toContain('後：1,180 股')
    expect(row.textContent).toContain('+100 股')
    expect(row.textContent).not.toContain('前：0 股')
    expect(screen.queryByTestId('trade-diff-new')).toBeNull()
  })

  it.each([
    { label: 'blank string', qty: '' },
    { label: 'em-dash', qty: '—' },
    { label: 'boolean true', qty: true },
    { label: 'missing-price without qty key', omitWithMissingPrice: true },
  ])(
    'blocks unreadable prev.qty ($label) instead of fabricating 前：0 股 / 新標的',
    ({ qty, omitWithMissingPrice }) => {
      const holding = omitWithMissingPrice
        ? { code: '2330', name: '台積電', cost: 900, price: 0, integrityIssue: 'missing-price' }
        : { code: '2330', name: '台積電', qty, cost: 900, price: 950 }
      const preview = previewTradeApply({
        holdings: [holding],
        trades: [
          { code: '2330', name: '台積電', action: '買進', qty: 100, price: 960, fee: 0, tax: 0 },
        ],
      })
      expect(preview.blockReasons.some((reason) => reason.includes('股數讀不到'))).toBe(true)
      expect(preview.changes).toEqual([])
    }
  )

  it('control group: brand-new buy still prints 前：0 股 and 新標的', () => {
    const preview = previewTradeApply({
      holdings: [],
      trades: [
        { code: '2330', name: '台積電', action: '買進', qty: 100, price: 960, fee: 0, tax: 0 },
      ],
    })
    render(<TradeWizardStep3Preview preview={preview} />)
    const row = screen.getByTestId('trade-wizard-diff-row')
    expect(row.textContent).toContain('前：0 股')
    expect(screen.getByTestId('trade-diff-new').textContent).toBe('新標的')
  })

  it('aggregateOnly preview lists only traded codes and never leaks untraded holdings repriced by marketQuotes', () => {
    const input = {
      holdings: [{ code: '2330', name: '台積電', qty: 100, price: 10, value: 1000 }],
      marketQuotes: { 2330: { price: 11 } },
      trades: [{ code: '2317', action: '買進', qty: 100, price: 100, fee: 0, tax: 0 }],
    }
    const aggregatePreview = previewTradeApply({ ...input, aggregateOnly: true })
    expect(aggregatePreview.changes.map((c) => c.code)).toEqual(['2317'])

    const normalPreview = previewTradeApply({ ...input, aggregateOnly: false })
    expect(normalPreview.changes.map((c) => c.code)).toEqual(['2317', '2330'])
  })

  it('merges additional buys of an existing holding into one row even with whitespace or case differences', () => {
    const preview = previewTradeApply({
      holdings: [{ code: '0050L', name: '正二測試', qty: 100, cost: 50, price: 55 }],
      trades: [
        { code: ' 0050l ', name: '正二測試', action: '買進', qty: 50, price: 60, fee: 0, tax: 0 },
      ],
    })
    expect(preview.after).toHaveLength(1)
    expect(preview.after[0]).toMatchObject({ code: '0050L', qty: 150 })
  })
})
