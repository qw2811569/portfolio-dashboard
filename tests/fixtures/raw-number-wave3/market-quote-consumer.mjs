// @ts-check
import { normalizeMarketPriceCache } from '../../../src/lib/market.js'

// One stored quote in, the field a screen reads out. Expected values are handwritten in the cases.
export function observe({ field, value }) {
  const quote = { price: 10, change: 1, changePct: 1, [field]: value }
  const cache = normalizeMarketPriceCache({ marketDate: '2026-12-24', prices: { 9901: quote } })
  return { value: cache?.prices[9901][field] ?? null, operand: value }
}
