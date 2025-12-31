import { describe, expect, it } from 'vitest'
import {
  FINMIND_DOSSIER_DATASET_PLAN,
  FINMIND_DATASET_KEYS,
  FINMIND_ROUTE_DATASET_KEYS,
} from '../../../src/lib/dataAdapters/finmindDatasetRegistry.js'
import {
  finmindSourceAdapterRegistry,
  createFinMindSourceAdapter,
} from '../../../src/lib/dataAdapters/finmindMethods.js'

describe('acquisition-only datasets stay out of route-backed generic consumers (Codex N5)', () => {
  it('FINMIND_ROUTE_DATASET_KEYS excludes cron-only split / parValueChange', () => {
    expect(FINMIND_DATASET_KEYS).toContain('split')
    expect(FINMIND_DATASET_KEYS).toContain('parValueChange')
    expect(FINMIND_ROUTE_DATASET_KEYS).not.toContain('split')
    expect(FINMIND_ROUTE_DATASET_KEYS).not.toContain('parValueChange')
  })
  it('finmindSourceAdapterRegistry does not expose a source it cannot serve', () => {
    // A generic source-selection consumer must never pick split/parValueChange and
    // then 400 on fetch (no route transform / whole-market-only).
    expect(finmindSourceAdapterRegistry.split).toBeUndefined()
    expect(finmindSourceAdapterRegistry.parValueChange).toBeUndefined()
    expect(finmindSourceAdapterRegistry.price).toBeDefined() // route-capable still present
    expect(finmindSourceAdapterRegistry.adjustedPrice).toBeDefined()
  })

  it('the exported createFinMindSourceAdapter factory also refuses acquisition-only datasets (no HTTP)', async () => {
    // Even called directly (bypassing the pre-built registry) the factory must report
    // canSatisfy=false; the createStockDataSource wrapper then short-circuits to a
    // fallback result BEFORE the inner fetch, so no route request is ever emitted
    // (Codex N5 exported-factory leak).
    for (const key of ['split', 'parValueChange']) {
      const adapter = createFinMindSourceAdapter(key)
      expect(adapter.canSatisfy({ code: '0050' })).toBe(false)
      const result = await adapter.fetch({
        code: '0050',
        request: { startDate: '2025-01-01', endDate: '2025-07-22' },
      })
      expect(result.data).toBeNull() // failed closed — no 400-producing route call
      expect(result.provenance.freshness).toBe('fallback')
    }
    // A route-capable dataset still satisfies through the factory.
    expect(createFinMindSourceAdapter('price').canSatisfy({ code: '2330' })).toBe(true)
    expect(createFinMindSourceAdapter('adjustedPrice').canSatisfy({ code: '2330' })).toBe(true)
  })
})

describe('lib/dataAdapters/finmindDatasetRegistry', () => {
  it('uses a 5y valuation window for dossier fetches', () => {
    const plan = FINMIND_DOSSIER_DATASET_PLAN.find((item) => item.datasetKey === 'valuation')

    expect(plan?.request?.days).toBeGreaterThanOrEqual(1825)
  })
})
