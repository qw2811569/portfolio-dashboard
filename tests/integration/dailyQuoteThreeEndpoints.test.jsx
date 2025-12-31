// @vitest-environment jsdom
// @ts-check

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { HoldingRow } from '../../src/components/holdings/HoldingsTable.jsx'
import { mergeDailyQuoteIntoHolding } from '../../src/hooks/useDailyAnalysisWorkflow.js'
import { buildRollCallRows } from '../../src/lib/dailyPrintPayload.js'
import { buildDailyHoldingDossierContext } from '../../src/lib/dossierUtils.js'
import { normalizeHoldings } from '../../src/lib/holdings.js'

function mergeAndNormalizeHolding(cost) {
  const merged = mergeDailyQuoteIntoHolding(
    {
      code: '2330',
      name: '台積電',
      industry: '半導體',
      type: '股票',
      qty: 2,
      cost,
      price: 90,
      value: 180,
      pnl: null,
      pct: null,
    },
    { price: 100 },
    () => 90
  )
  return normalizeHoldings([merged], { 2330: { price: 100 } })[0]
}

describe('daily quote merge → normalize → consumer endpoints', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((query) => ({
        matches: true,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('missing cost renders pnl / return as —', () => {
    const holding = mergeAndNormalizeHolding(null)

    render(<HoldingRow holding={holding} />)

    expect(screen.getByTestId('holding-pnl-hero-2330')).toHaveTextContent('—')
    expect(
      screen.getByTestId('holding-row-2330').querySelector('.holdings-canonical-pnl-percent')
        ?.textContent
    ).toBe('—')
  })

  it('missing cost writes the distinct missing-cost explanation into the daily prompt', () => {
    const holding = mergeAndNormalizeHolding(null)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const prompt = buildDailyHoldingDossierContext(
      {
        code: holding.code,
        name: holding.name,
        position: holding,
      },
      null
    )

    expect(prompt).toContain('未實現損益: 資料缺失 (缺少成本資料·損益與報酬率無法計算)')
    expect(prompt).not.toContain('成本基準為零')
  })

  it('missing cost exports cumulativePnl=null in the daily roll-call payload', () => {
    const holding = mergeAndNormalizeHolding(null)
    const [row] = buildRollCallRows([holding], [])

    expect(row).toMatchObject({ code: '2330', cumulativePnl: null })
  })

  it('explicit zero cost still exports known pnl=200 with zero-cost copy', () => {
    const holding = mergeAndNormalizeHolding(0)
    const [row] = buildRollCallRows([holding], [])
    const prompt = buildDailyHoldingDossierContext(
      { code: holding.code, name: holding.name, position: holding },
      null
    )

    expect(holding).toMatchObject({ cost: 0, value: 200, pnl: 200, pct: null })
    expect(row).toMatchObject({ code: '2330', cumulativePnl: 200 })
    expect(prompt).toContain('未實現損益: 200 (成本基準為零·報酬率無法計算)')
  })
})
