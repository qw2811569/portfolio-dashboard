// @ts-check
/**
 * PR-HPI-2 (decision §1 來源 / §2.4 v20): the FinMind datasets the quantity-action
 * certificates and the security master consume are server-acquirable through the
 * governor, and their request shape is pinned (whole-market vs per-code).
 */
import { describe, expect, it } from 'vitest'
import {
  FINMIND_DATASET_REGISTRY,
  FINMIND_ROUTE_DATASET_KEYS,
  getFinMindDatasetConfig,
} from '../../../src/lib/dataAdapters/finmindDatasetRegistry.js'

const QUANTITY_ACTION_DATASETS = Object.freeze({
  dividend: { finmindDataset: 'TaiwanStockDividend', wholeMarket: false },
  capitalReductionReferencePrice: { finmindDataset: 'TaiwanStockCapitalReductionReferencePrice', wholeMarket: false },
  split: { finmindDataset: 'TaiwanStockSplitPrice', wholeMarket: false },
  parValueChange: { finmindDataset: 'TaiwanStockParValueChange', wholeMarket: true },
  stockInfo: { finmindDataset: 'TaiwanStockInfo', wholeMarket: false },
  stockInfoWithWarrant: { finmindDataset: 'TaiwanStockInfoWithWarrant', wholeMarket: false },
})

describe('finmind registry · quantity-action and identity datasets (PR-HPI-2)', () => {
  it.each(Object.entries(QUANTITY_ACTION_DATASETS))('%s resolves to its FinMind dataset with the pinned request shape', (key, expected) => {
    const config = getFinMindDatasetConfig(key)
    expect(config?.finmindDataset).toBe(expected.finmindDataset)
    expect(Boolean(config?.wholeMarket)).toBe(expected.wholeMarket)
  })

  it('split / parValueChange and both security-master snapshots are acquisition-only (governor), never route-served; capitalReductionReferencePrice stays route-served AND governor-fetchable', () => {
    expect(FINMIND_DATASET_REGISTRY.capitalReductionReferencePrice.acquisitionOnly).toBeUndefined()
    for (const key of ['split', 'parValueChange', 'stockInfo', 'stockInfoWithWarrant']) {
      expect(FINMIND_DATASET_REGISTRY[key].acquisitionOnly, key).toBe(true)
      expect(FINMIND_ROUTE_DATASET_KEYS, key).not.toContain(key)
    }
  })

  it('TaiwanStockParValueChange is the ONLY whole-market dataset here (the API rejects data_id): callers filter by stock_id', () => {
    const wholeMarket = Object.keys(QUANTITY_ACTION_DATASETS).filter((key) => FINMIND_DATASET_REGISTRY[key].wholeMarket)
    expect(wholeMarket).toEqual(['parValueChange'])
  })
})
