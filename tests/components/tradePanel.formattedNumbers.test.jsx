// @vitest-environment jsdom

import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ManualTradeEntry, ParseResults } from '../../src/components/trade/TradePanel.jsx'
import TradeWizard from '../../src/components/trade/TradeWizard.jsx'
import { buildTradeLogEntries } from '../../src/lib/tradeParseUtils.js'

const ACKED_AT = new Date().toISOString()

function createMemoryStorage() {
  const store = new Map()
  return {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key) {
      return store.has(String(key)) ? store.get(String(key)) : null
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null
    },
    removeItem(key) {
      store.delete(String(key))
    },
    setItem(key, value) {
      store.set(String(key), String(value))
    },
  }
}

function ParseResultsProbe({ initialPrice = 950, initialQty = 1000 }) {
  const [parsed, setParsed] = useState({
    trades: [
      { action: '買進', name: '測試甲', code: '9901', qty: initialQty, price: initialPrice },
    ],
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

function checkRowsAndPreview() {
  for (const testId of ['trade-batch-date-check', 'trade-row-check']) {
    for (const box of screen.queryAllByTestId(testId)) {
      if (!box.checked) fireEvent.click(box)
    }
  }
  fireEvent.click(screen.getByTestId('trade-wizard-to-preview'))
}

describe('Trade formatted number parsing and invalid input blocking', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage())
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }))
    )
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('ManualTradeEntry parses comma-formatted and fullwidth qty/price without truncating to 1', () => {
    const setParsed = vi.fn()
    render(<ManualTradeEntry setParsed={setParsed} toSlashDate={() => '2026/12/24'} />)

    fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: '9901' } })
    fireEvent.change(screen.getByTestId('manual-trade-name-input'), { target: { value: '測試甲' } })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '1,000' } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '1,080' } })
    expect(screen.queryByTestId('manual-trade-numeric-error')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))

    expect(setParsed).toHaveBeenCalledTimes(1)
    expect(setParsed.mock.calls[0][0].trades[0]).toMatchObject({
      code: '9901',
      name: '測試甲',
      qty: 1000,
      price: 1080,
    })

    fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: '9901' } })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), {
      target: { value: '１０００' },
    })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), {
      target: { value: '１０８０.５' },
    })
    fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))

    expect(setParsed).toHaveBeenCalledTimes(2)
    expect(setParsed.mock.calls[1][0].trades[0]).toMatchObject({
      qty: 1000,
      price: 1080.5,
    })
  })

  it.each([
    ['—', '100'],
    ['1000', '12%'],
    ['0', '100'],
    ['1000', '0'],
  ])('ManualTradeEntry blocks unreadable or non-positive input (%s, %s)', (qty, price) => {
    const setParsed = vi.fn()
    render(<ManualTradeEntry setParsed={setParsed} toSlashDate={() => '2026/12/24'} />)

    fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: '9901' } })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: qty } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: price } })

    expect(screen.getByTestId('manual-trade-numeric-error')).toBeInTheDocument()
    expect(screen.getByTestId('manual-trade-submit-btn')).toBeDisabled()
    fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))
    expect(setParsed).not.toHaveBeenCalled()
  })

  it('ParseResults modal editor accepts formatted price and rejects unreadable strings', () => {
    render(<ParseResultsProbe />)

    fireEvent.click(screen.getByText('950元'))
    const input = screen.getByLabelText('新的成交價')

    for (const invalid of ['', '—', '12%']) {
      fireEvent.change(input, { target: { value: invalid } })
      fireEvent.click(screen.getByRole('button', { name: '套用修正' }))
      expect(screen.getByRole('dialog', { name: '修正成交價' })).toBeInTheDocument()
      expect(screen.getByText('請輸入大於 0 的有效成交價')).toBeInTheDocument()
    }

    fireEvent.change(input, { target: { value: '1,080' } })
    fireEvent.click(screen.getByRole('button', { name: '套用修正' }))
    expect(screen.queryByRole('dialog', { name: '修正成交價' })).not.toBeInTheDocument()
    expect(screen.getByText('1,080元')).toBeInTheDocument()
  })

  it('TradeWizard manual entry persists formatted qty/price to real storage and blocks invalid input', async () => {
    window.localStorage.setItem('pf-me-holdings-v2', JSON.stringify([]))
    window.localStorage.setItem('pf-me-log-v2', JSON.stringify([]))

    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()

    render(
      <TradeWizard
        portfolioId="me"
        holdings={[]}
        tradeLog={[]}
        setHoldings={setHoldings}
        setTradeLog={setTradeLog}
        toSlashDate={() => '2026/12/24'}
        disclaimerAckedAt={ACKED_AT}
      />
    )

    fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: '9901' } })
    fireEvent.change(screen.getByTestId('manual-trade-name-input'), { target: { value: '測試甲' } })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '—' } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '12%' } })
    expect(screen.getByTestId('manual-trade-numeric-error')).toBeInTheDocument()
    expect(screen.getByTestId('manual-trade-submit-btn')).toBeDisabled()
    expect(JSON.parse(window.localStorage.getItem('pf-me-log-v2') || '[]')).toEqual([])
    expect(JSON.parse(window.localStorage.getItem('pf-me-holdings-v2') || '[]')).toEqual([])

    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '1,000' } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '1,080' } })
    expect(screen.queryByTestId('manual-trade-numeric-error')).not.toBeInTheDocument()
    expect(screen.getByTestId('manual-trade-submit-btn')).toBeEnabled()
    fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))

    checkRowsAndPreview()
    fireEvent.click(screen.getByTestId('trade-confirm-btn'))

    await waitFor(() => {
      expect(screen.getByTestId('trade-wizard-applied')).toBeInTheDocument()
    })

    const savedLog = JSON.parse(window.localStorage.getItem('pf-me-log-v2') || '[]')
    const savedHoldings = JSON.parse(window.localStorage.getItem('pf-me-holdings-v2') || '[]')
    expect(savedLog).toHaveLength(1)
    expect(savedLog[0]).toMatchObject({ code: '9901', name: '測試甲', qty: 1000, price: 1080 })
    expect(savedHoldings).toHaveLength(1)
    expect(savedHoldings[0]).toMatchObject({ code: '9901', qty: 1000, cost: 1080 })
  })

  it('buildTradeLogEntries omits unreadable fee and tax instead of writing 0', () => {
    const entries = buildTradeLogEntries({
      parsed: {
        trades: [
          {
            code: '9901',
            name: '測試甲',
            action: '買進',
            qty: '1,000',
            price: '1,080',
            fee: '—',
            tax: '12%',
          },
          {
            code: '9902',
            name: '測試乙',
            action: '賣出',
            qty: 1000,
            price: 50,
            fee: '1,425',
            tax: '0',
          },
        ],
      },
      tradeDate: '2026/12/24',
    })

    expect(entries[0]).not.toHaveProperty('fee')
    expect(entries[0]).not.toHaveProperty('tax')
    expect(entries[1].fee).toBe(1425)
    expect(entries[1].tax).toBe(0)
  })

  it('TradeWizard Step 2 aligns qty and price inputs with Step 1 rules (C-fix-5 #6)', async () => {
    render(
      <TradeWizard
        portfolioId="me"
        holdings={[]}
        tradeLog={[]}
        setHoldings={() => {}}
        setTradeLog={() => {}}
        toSlashDate={() => '2026/12/24'}
        disclaimerAckedAt={ACKED_AT}
      />
    )

    fireEvent.change(screen.getByTestId('trade-wizard-text-input'), {
      target: { value: '2026/12/24 買進 9901 測試甲 100股 100元' },
    })
    fireEvent.click(screen.getByTestId('trade-wizard-parse-text-btn'))

    const qtyInput = screen.getByTestId('trade-row-qty-input')
    const priceInput = screen.getByTestId('trade-row-price-input')
    expect(qtyInput).toHaveAttribute('type', 'text')
    expect(qtyInput).toHaveAttribute('inputmode', 'numeric')
    expect(priceInput).toHaveAttribute('type', 'text')
    expect(priceInput).toHaveAttribute('inputmode', 'decimal')

    for (const badQty of ['1.08', '12%', '-5', '1,08', '1e3']) {
      fireEvent.change(qtyInput, { target: { value: badQty } })
      expect(screen.getByTestId('trade-row-warning')).toHaveTextContent(
        '股數格式不正確，請輸入正整數（可含千分位逗號）'
      )
      expect(screen.queryByTestId('trade-row-check')).not.toBeInTheDocument()
      expect(screen.getByTestId('trade-wizard-to-preview')).toBeDisabled()
    }

    fireEvent.change(qtyInput, { target: { value: '1,080' } })
    expect(screen.queryByTestId('trade-row-warning')).not.toBeInTheDocument()

    for (const badPrice of ['12%', '-5', '0', '1,08']) {
      fireEvent.change(priceInput, { target: { value: badPrice } })
      expect(screen.getByTestId('trade-row-warning')).toHaveTextContent(
        '成交價格式不正確，請輸入大於 0 的數字（可含千分位逗號）'
      )
      expect(screen.getByTestId('trade-wizard-to-preview')).toBeDisabled()
    }

    fireEvent.change(qtyInput, { target: { value: '１０８０' } })
    fireEvent.change(priceInput, { target: { value: '1.08' } })
    expect(screen.queryByTestId('trade-row-warning')).not.toBeInTheDocument()

    checkRowsAndPreview()
    fireEvent.click(screen.getByTestId('trade-confirm-btn'))
    await waitFor(() => {
      expect(screen.getByTestId('trade-wizard-applied')).toBeInTheDocument()
    })

    const savedHoldings = JSON.parse(window.localStorage.getItem('pf-me-holdings-v2') || '[]')
    expect(savedHoldings[0]).toMatchObject({ code: '9901', qty: 1080, cost: 1.08 })
  })

  describe('PD-93 A2 · batch estimated notional in ParseResults', () => {
    function renderParseSummary(trades) {
      return render(
        <ParseResults
          parsed={{ trades }}
          setParsed={() => {}}
          qs={[]}
          memoAns={[]}
          memoIn=""
          setMemoIn={() => {}}
          memoStep={0}
          submitMemo={() => {}}
        />
      )
    }

    it('renders exact total with no note when all rows are readable (incl. "1,080")', () => {
      renderParseSummary([
        { action: '買進', code: '2330', name: '台積電', qty: 100, price: '1,080' },
        { action: '賣出', code: '2317', name: '鴻海', amount: '1,080' },
      ])
      expect(screen.getByText('109,080 元')).toBeInTheDocument()
      expect(screen.queryByTestId('trade-batch-notional-note')).not.toBeInTheDocument()
    })

    it('renders partial subtotal and unknown count when 1 of 3 trades is unreadable', () => {
      renderParseSummary([
        { action: '買進', code: '2330', name: '台積電', qty: 100, price: 1000 },
        { action: '買進', code: '2317', name: '鴻海', qty: 200, price: 150 },
        { action: '賣出', code: '2454', name: '聯發科', qty: '—', price: 1200 },
      ])
      expect(screen.getByText('130,000 元')).toBeInTheDocument()
      expect(screen.getByTestId('trade-batch-notional-note')).toHaveTextContent(
        '另有 1 筆讀不到股數或價格，沒算進去'
      )
    })

    it('renders — and note when all 3 trades are unreadable', () => {
      renderParseSummary([
        { action: '買進', code: '2330', name: '台積電', qty: null, price: 1000 },
        { action: '買進', code: '2317', name: '鴻海', qty: '', price: 150 },
        { action: '賣出', code: '2454', name: '聯發科', qty: 0, price: 1200 },
      ])
      expect(screen.getByText('—')).toBeInTheDocument()
      expect(screen.getByTestId('trade-batch-notional-note')).toHaveTextContent('讀不到股數或價格')
      expect(screen.queryByText('0 元')).not.toBeInTheDocument()
    })

    it('renders nothing for an empty trade list (existing ParseResults behavior)', () => {
      const { container } = renderParseSummary([])
      expect(container.firstChild).toBeNull()
    })
  })
})
