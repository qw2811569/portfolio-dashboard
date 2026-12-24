// @vitest-environment jsdom
import { createElement as h } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import TradeWizard from '../../src/components/trade/TradeWizard.jsx'
import { collectAllExposedSurfaceStrings } from '../lib/aggregateOnlySweepFixture.js'

function installRealStorage() {
  const map = new Map()
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(String(k), String(v)),
    removeItem: (k) => map.delete(String(k)),
    key: (i) => Array.from(map.keys())[i] ?? null,
    get length() {
      return map.size
    },
    clear: () => map.clear(),
  }
  vi.stubGlobal('localStorage', storage)
  Object.defineProperty(window, 'localStorage', { configurable: true, value: storage })
  return map
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('aggregate-only TradeWizard 4-step name isolation and persistence backfill', () => {
  it('hides holding-derived stock names across all 4 steps while saving them to holdings and tradeLog', async () => {
    const store = installRealStorage()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }))
    )

    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()
    const holdings = [
      { code: '9902', name: '丁戊二號', qty: 1000, cost: 40, price: 50, value: 50000 },
    ]

    render(
      h(TradeWizard, {
        portfolioId: 'demoinsider',
        holdings,
        tradeLog: [],
        marketQuotes: { 9902: { code: '9902', name: '丁戊二號', price: 50, close: 50 } },
        setHoldings,
        setTradeLog,
        toSlashDate: () => '2026/12/24',
        disclaimerAckedAt: new Date().toISOString(),
        viewMode: 'insider-compressed',
      })
    )

    // Step 1: enter code only (no name typed)
    expect(collectAllExposedSurfaceStrings(document.body)).not.toContain('丁戊二號')
    fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: '9902' } })
    fireEvent.change(screen.getByTestId('manual-trade-name-input'), { target: { value: '' } })
    fireEvent.change(screen.getByTestId('manual-trade-date-input'), {
      target: { value: '2026-12-23' },
    })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '100' } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '50' } })
    fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))

    // Step 2: must not leak holding-derived name
    expect(screen.getByTestId('trade-parse-results')).toBeTruthy()
    expect(collectAllExposedSurfaceStrings(document.body)).not.toContain('丁戊二號')
    for (const testId of ['trade-batch-date-check', 'trade-row-check']) {
      for (const box of screen.queryAllByTestId(testId)) {
        if (!box.checked) fireEvent.click(box)
      }
    }
    fireEvent.click(screen.getByTestId('trade-wizard-to-preview'))

    // Step 3: must not leak holding-derived name
    expect(screen.getByTestId('trade-preview-panel')).toBeTruthy()
    expect(collectAllExposedSurfaceStrings(document.body)).not.toContain('丁戊二號')
    fireEvent.click(screen.getByTestId('trade-confirm-btn'))

    // Step 4: applied screen stays leak-free, persisted holdings & tradeLog carry backfilled name
    await waitFor(() => {
      expect(screen.getByTestId('trade-wizard-applied')).toBeTruthy()
    })
    expect(collectAllExposedSurfaceStrings(document.body)).not.toContain('丁戊二號')

    expect(setHoldings).toHaveBeenCalled()
    expect(setTradeLog).toHaveBeenCalled()
    expect(setHoldings.mock.calls[0][0]).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: '9902', name: '丁戊二號' })])
    )
    expect(setTradeLog.mock.calls[0][0]).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: '9902', name: '丁戊二號' })])
    )

    const savedHoldings = JSON.parse(store.get('pf-demoinsider-holdings-v2') || '[]')
    const savedLog = JSON.parse(store.get('pf-demoinsider-log-v2') || '[]')
    expect(savedHoldings).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: '9902', name: '丁戊二號' })])
    )
    expect(savedLog).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: '9902', name: '丁戊二號' })])
    )
  })
})
