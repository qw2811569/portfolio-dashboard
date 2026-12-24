// @ts-check
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import TradeWizard from '../../src/components/trade/TradeWizard.jsx'
import { applyTradeEntryToHoldings } from '../../src/lib/holdings.js'
import { previewTradeApply } from '../../src/lib/tradeApply.js'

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

function checkRowsAndPreview() {
  for (const testId of ['trade-batch-date-check', 'trade-row-check']) {
    for (const box of screen.queryAllByTestId(testId)) {
      if (!box.checked) fireEvent.click(box)
    }
  }
  fireEvent.click(screen.getByTestId('trade-wizard-to-preview'))
}

describe('TradeWizard · unreadable holding qty blocks buy and sell (C-fix-5 #1)', () => {
  /** @type {ReturnType<typeof createMemoryStorage>} */
  let memoryStorage

  beforeEach(() => {
    memoryStorage = createMemoryStorage()
    vi.stubGlobal('localStorage', memoryStorage)
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }))
    )
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('blocks a mixed batch (one valid, one unreadable qty) from Step 1 through Step 3 without writing', () => {
    const holdings = [
      { code: '9901', name: '測試甲', qty: '—', cost: 90, price: 100 },
      { code: '9902', name: '測試乙', qty: 1000, cost: 50, price: 55 },
    ]
    const initialHoldingsJson = JSON.stringify(holdings)
    memoryStorage.setItem('pf-me-holdings-v2', initialHoldingsJson)
    memoryStorage.setItem('pf-me-trade-log-v1', '[]')
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()

    render(
      <TradeWizard
        portfolioId="me"
        holdings={holdings}
        tradeLog={[]}
        setHoldings={setHoldings}
        setTradeLog={setTradeLog}
        toSlashDate={() => '2026/12/23'}
        disclaimerAckedAt={ACKED_AT}
      />
    )

    fireEvent.change(screen.getByTestId('trade-wizard-text-input'), {
      target: {
        value: '2026/12/23 買進 9902 測試乙 100股 55元\n2026/12/23 買進 9901 測試甲 100股 120元',
      },
    })
    fireEvent.click(screen.getByTestId('trade-wizard-parse-text-btn'))

    checkRowsAndPreview()

    const blockReason = screen.getByTestId('trade-preview-block-reason')
    expect(blockReason.textContent).toContain(
      '9901 測試甲 存的股數讀不到，這筆先記不了。把這筆勾掉，其他筆可以照記。'
    )
    expect(blockReason.textContent).not.toContain('目前持有 0 股')

    const confirmBtn = screen.getByTestId('trade-confirm-btn')
    expect(confirmBtn).toBeDisabled()
    fireEvent.click(confirmBtn)

    expect(screen.queryByTestId('trade-wizard-applied')).toBeNull()
    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()
    expect(memoryStorage.getItem('pf-me-holdings-v2')).toBe(initialHoldingsJson)
    expect(memoryStorage.getItem('pf-me-trade-log-v1')).toBe('[]')
  })

  it('blocks selling an unreadable-qty holding without claiming 0 shares held, and deduplicates buy+sell', () => {
    const holdings = [{ code: '9901', name: '測試甲', qty: '—', cost: 90, price: 100 }]
    const sellPreview = previewTradeApply({
      holdings,
      trades: [
        { code: '9901', name: '測試甲', action: '賣出', qty: 100, price: 120, date: '2026/12/23' },
      ],
    })
    expect(sellPreview.blockReasons).toEqual([
      '9901 測試甲 存的股數讀不到，這筆先記不了。把這筆勾掉，其他筆可以照記。',
    ])
    expect(sellPreview.blockReasons.join('')).not.toContain('目前持有 0 股')

    const batchPreview = previewTradeApply({
      holdings,
      trades: [
        { code: '9901', name: '測試甲', action: '買進', qty: 100, price: 120, date: '2026/12/23' },
        { code: '9901', name: '測試甲', action: '賣出', qty: 50, price: 130, date: '2026/12/23' },
      ],
    })
    expect(batchPreview.blockReasons).toEqual([
      '9901 測試甲 存的股數讀不到，這筆先記不了。把這筆勾掉，其他筆可以照記。',
    ])
    expect(batchPreview.realizedPnl).toBeNull()
  })

  it('allows buying a new stock or a legitimate 0-share holding', () => {
    const holdings = [
      { code: '9901', name: '測試甲', qty: '—', cost: 90, price: 100 },
      { code: '9908', name: '測試辛', qty: 0, cost: 50, price: 55 },
    ]
    const newBuy = previewTradeApply({
      holdings,
      trades: [
        { code: '9909', name: '測試壬', action: '買進', qty: 100, price: 50, date: '2026/12/23' },
      ],
    })
    expect(newBuy.blockReasons).toEqual([])

    const zeroBuy = previewTradeApply({
      holdings,
      trades: [
        { code: '9908', name: '測試辛', action: '買進', qty: 100, price: 55, date: '2026/12/23' },
      ],
    })
    expect(zeroBuy.blockReasons).toEqual([])
  })

  it('guards applyTradeEntryToHoldings against rewriting unreadable qty on buy or sell', () => {
    const holdings = [{ code: '9901', name: '測試甲', qty: '—', cost: 90, price: 100 }]
    const afterBuy = applyTradeEntryToHoldings(holdings, {
      code: '9901',
      name: '測試甲',
      action: '買進',
      qty: 100,
      price: 120,
    })
    expect(afterBuy[0]).toMatchObject({
      code: '9901',
      qty: '—',
      cost: 90,
      integrityIssue: 'invalid-qty',
    })

    const afterSell = applyTradeEntryToHoldings(holdings, {
      code: '9901',
      name: '測試甲',
      action: '賣出',
      qty: 50,
      price: 120,
    })
    expect(afterSell[0]).toMatchObject({
      code: '9901',
      qty: '—',
      cost: 90,
      integrityIssue: 'invalid-qty',
    })
  })
})
