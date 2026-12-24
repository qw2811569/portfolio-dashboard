// @vitest-environment jsdom
import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ManualUpdateForms, ParseResults } from '../../src/components/trade/TradePanel.jsx'
import TradeWizardStep1Upload from '../../src/components/trade/TradeWizardStep1Upload.jsx'

// Each case names one place that used to call Number(): there '1,080' became NaN and a blank
// became 0. Putting Number() back at that place has to turn its own case red.
afterEach(cleanup)

describe('fundamentals form', () => {
  const FIELDS = ['revenueYoY', 'revenueMoM', 'eps', 'grossMargin', 'roe']
  const emptyDraft = () => ({
    code: '9901',
    revenueMonth: '',
    quarter: '',
    source: '',
    updatedAt: '',
    note: '',
    ...Object.fromEntries(FIELDS.map((field) => [field, ''])),
  })

  function save(field, typed) {
    const upsertFundamentalsEntry = vi.fn(() => true)
    render(
      <ManualUpdateForms
        fundamentalDraft={{ ...emptyDraft(), [field]: typed }}
        setFundamentalDraft={() => {}}
        upsertTargetReport={() => {}}
        upsertFundamentalsEntry={upsertFundamentalsEntry}
        createDefaultFundamentalDraft={emptyDraft}
        toSlashDate={() => '2026/12/24'}
      />
    )
    fireEvent.click(screen.getByText('儲存財報 / 營收摘要'))
    const [, entry] = upsertFundamentalsEntry.mock.calls[0]
    cleanup()
    return entry[field]
  }

  it.each(FIELDS)('%s: reads 1,080, keeps 0, and leaves a blank or a word empty', (field) => {
    expect(save(field, '1,080')).toBe(1080)
    expect(save(field, '0')).toBe(0)
    expect(save(field, ' ')).toBeNull()
    expect(save(field, '不知道')).toBeNull()
  })
})

describe('parsed trade list', () => {
  function Rows({ qty }) {
    const [parsed, setParsed] = useState({
      trades: [{ action: '買進', name: '測試甲', code: '9901', qty, price: 10 }],
    })
    return (
      <ParseResults
        parsed={parsed}
        setParsed={setParsed}
        qs={[]}
        memoAns={[]}
        memoIn=""
        setMemoIn={() => {}}
        memoStep={0}
        submitMemo={() => {}}
      />
    )
  }

  it('qty: reads 1,080 shares and never prints a missing count as 0', () => {
    render(<Rows qty="1,080" />)
    expect(screen.getByText('1,080 股')).toBeInTheDocument()
    cleanup()
    render(<Rows qty={null} />)
    expect(screen.getByText('— 股')).toBeInTheDocument()
  })
})

describe('manual trade', () => {
  function submit({ qty, price }) {
    const onManualTrade = vi.fn()
    render(<TradeWizardStep1Upload onManualTrade={onManualTrade} defaultTradeDate="2026/12/24" />)
    fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: '9901' } })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: qty } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: price } })
    fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))
    const sent = onManualTrade.mock.calls[0]?.[0] ?? null
    cleanup()
    return sent
  }

  it.each(['qty', 'price'])('%s: reads 1,080 and never sends a blank as 0', (field) => {
    const filled = { qty: '1', price: '1' }
    expect(submit({ ...filled, [field]: '1,080' })).toMatchObject({ [field]: 1080 })
    expect(submit({ ...filled, [field]: '' })).toBeNull()
    expect(submit({ ...filled, [field]: ' ' })).toBeNull()
  })
})
