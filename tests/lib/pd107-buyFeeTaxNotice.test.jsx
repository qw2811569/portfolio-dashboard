// @ts-check
// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import TradeWizardStep3Preview from '../../src/components/trade/TradeWizardStep3Preview.jsx'
import { applyTradeEntryToHoldings } from '../../src/lib/holdings.js'
import { previewTradeApply } from '../../src/lib/tradeApply.js'

const MISSING_FIELD_CASES = [
  { label: 'blank string', value: '' },
  { label: 'em-dash', value: '—' },
  { label: 'boolean true', value: true },
  { label: 'missing key', omit: true },
]

afterEach(() => {
  cleanup()
})

describe('PD-107 Group D · buy fee & tax omission notice on TradeWizardStep3Preview', () => {
  it.each(MISSING_FIELD_CASES)(
    'prints 手續費、交易稅沒填，均價沒算進去 when both buy fee and tax are $label',
    ({ value, omit }) => {
      const trade = {
        code: '2330',
        name: '台積電',
        action: '買進',
        qty: 100,
        price: 950,
        ...(omit ? {} : { fee: value, tax: value }),
      }
      const preview = previewTradeApply({ holdings: [], trades: [trade] })
      // Algorithm unchanged: avg cost equals 950
      const afterHoldings = applyTradeEntryToHoldings([], trade)
      expect(afterHoldings[0]?.cost).toBe(950)

      render(<TradeWizardStep3Preview preview={preview} />)
      const note = screen.getByTestId('trade-preview-buy-fee-tax-note')
      expect(note.textContent).toBe('手續費、交易稅沒填，均價沒算進去')
    }
  )

  it.each(MISSING_FIELD_CASES)(
    'prints 交易稅沒填，均價沒算進去 when buy fee is 0 and tax is $label',
    ({ value, omit }) => {
      const trade = {
        code: '2330',
        name: '台積電',
        action: '買進',
        qty: 100,
        price: 950,
        fee: 0,
        ...(omit ? {} : { tax: value }),
      }
      const preview = previewTradeApply({ holdings: [], trades: [trade] })
      render(<TradeWizardStep3Preview preview={preview} />)
      const note = screen.getByTestId('trade-preview-buy-fee-tax-note')
      expect(note.textContent).toBe('交易稅沒填，均價沒算進去')
    }
  )

  it.each(MISSING_FIELD_CASES)(
    'prints 手續費沒填，均價沒算進去 when buy tax is 0 and fee is $label',
    ({ value, omit }) => {
      const trade = {
        code: '2330',
        name: '台積電',
        action: '買進',
        qty: 100,
        price: 950,
        tax: 0,
        ...(omit ? {} : { fee: value }),
      }
      const preview = previewTradeApply({ holdings: [], trades: [trade] })
      render(<TradeWizardStep3Preview preview={preview} />)
      const note = screen.getByTestId('trade-preview-buy-fee-tax-note')
      expect(note.textContent).toBe('手續費沒填，均價沒算進去')
    }
  )

  it('control group: omits notice when both fee and tax are filled (including explicit 0 and formatted numbers)', () => {
    for (const [fee, tax] of [
      [0, 0],
      ['0', '0'],
      ['1,353', 0],
      [142, 10],
    ]) {
      const preview = previewTradeApply({
        holdings: [],
        trades: [{ code: '2330', name: '台積電', action: '買進', qty: 100, price: 950, fee, tax }],
      })
      const { unmount } = render(<TradeWizardStep3Preview preview={preview} />)
      expect(screen.queryByTestId('trade-preview-buy-fee-tax-note')).toBeNull()
      unmount()
    }
  })

  it('control group: omits buy fee/tax notice for sell-only trades', () => {
    const preview = previewTradeApply({
      holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 900, price: 950 }],
      trades: [{ code: '2330', name: '台積電', action: '賣出', qty: 50, price: 960 }],
    })
    render(<TradeWizardStep3Preview preview={preview} />)
    expect(screen.queryByTestId('trade-preview-buy-fee-tax-note')).toBeNull()
  })

  it('known list retains zero 會印錯 occurrences anywhere in reason text', () => {
    const raw = readFileSync(resolve(process.cwd(), 'config/missing-as-zero-known.json'), 'utf8')
    expect(raw).not.toContain('會印錯')
  })
})
