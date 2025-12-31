import { describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { usePortfolioPersistence } from '../../src/hooks/usePortfolioPersistence.js'
import { buildHoldingDossiers, normalizeHoldingDossiers } from '../../src/lib/dossierUtils.js'
import { applyMarketQuotesToHoldings } from '../../src/lib/holdings.js'
import { holding } from '../fixtures/holding-completion.js'

describe('#1635 R1 F6 real persistence effect retains completion references', () => {
  it.each(['me', '9990'])('calls the retention producer for the active portfolio (%s)', (pid) => {
    const setHoldingDossiers = vi.fn()
    const props = {
      activePortfolioId: pid,
      canPersistPortfolioData: true,
      canUseCloud: false,
      holdings: [holding('2330', { cost: 100, price: 100 })],
      targets: {},
      fundamentals: {},
      holdingDossiers: [{ code: '2330', name: '合成測試股', targetMeanPrice: 150 }],
      setHoldingDossiers,
      buildHoldingDossiers,
      normalizeHoldingDossiers,
      applyMarketQuotesToHoldings,
      readSyncAt: () => 0,
      writeSyncAt: () => {},
      savePortfolioData: vi.fn(),
      cloudSyncStateRef: { current: {} },
      cloudSaveTimersRef: { current: {} },
    }
    const { unmount } = renderHook(() => usePortfolioPersistence(props))
    expect(setHoldingDossiers).toHaveBeenCalled()
    const rebuilt = setHoldingDossiers.mock.calls.at(-1)[0]
    expect(rebuilt).toHaveLength(1)
    expect(rebuilt[0].completionLegacyTarget).toMatchObject({ code: '2330', targetMeanPrice: 150 })
    expect(rebuilt[0].targets).toEqual([])
    expect(rebuilt[0].targetAggregate).toBeNull()
    expect(props.holdingDossiers[0]).not.toHaveProperty('completionLegacyTarget')
    unmount()
  })
})
