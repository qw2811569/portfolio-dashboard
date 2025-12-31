// @ts-check
import { describe, expect, it } from 'vitest'
import { datasetKeyFor } from '../../../api/_lib/quantity-action-certificates.js'
import { getFinMindDatasetConfig } from '../../../src/lib/dataAdapters/finmindDatasetRegistry.js'

describe('datasetKeyFor · FinMind name → governor registry key, fail closed', () => {
  it.each([
    'TaiwanStockDividend',
    'TaiwanStockCapitalReductionReferencePrice',
    'TaiwanStockSplitPrice',
    'TaiwanStockParValueChange',
  ])('%s maps to a registry key whose finmindDataset is the same name', (name) => {
    const key = datasetKeyFor(name)
    expect(key).not.toBe(name)
    expect(getFinMindDatasetConfig(key)?.finmindDataset).toBe(name)
  })

  // the raw-name pass-through is the class that broke the security master in production
  it.each([
    'TaiwanStockInfo',
    'dividend',
    '',
    '__proto__',
    'toString',
    'hasOwnProperty',
    undefined,
  ])('an unmapped name (%s) throws instead of reaching the governor', (name) => {
    expect(() => datasetKeyFor(/** @type {any} */ (name))).toThrow(/no FinMind registry key/u)
  })
})
