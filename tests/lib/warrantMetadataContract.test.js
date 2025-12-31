// @ts-check
import { describe, expect, it } from 'vitest'
import { STOCK_META } from '../../src/seedData.js'

const PLACEHOLDER_INDUSTRIES = new Set(['未分類', 'unknown', 'n/a', 'na', '待分類', '其他', '-'])

function hasStockMetaEntry(code) {
  return Object.prototype.hasOwnProperty.call(STOCK_META, code)
}

function isPlaceholderIndustry(industry) {
  const normalized = String(industry || '').trim()
  return normalized.length === 0 || PLACEHOLDER_INDUSTRIES.has(normalized.toLowerCase())
}

describe('STOCK_META warrant metadata contract', () => {
  it('keeps warrant underlyingCode and industry aligned with underlying metadata', () => {
    const warrantEntries = Object.entries(STOCK_META).filter(([, meta]) => {
      return meta?.strategy === '權證' || meta?.type === '權證'
    })

    expect(warrantEntries.length).toBeGreaterThan(0)

    for (const [warrantCode, warrantMeta] of warrantEntries) {
      const underlyingCode = String(warrantMeta?.underlyingCode || '').trim()
      expect(underlyingCode, `${warrantCode} must define underlyingCode`).not.toBe('')

      if (hasStockMetaEntry(underlyingCode)) {
        const underlyingMeta = STOCK_META[underlyingCode]
        expect(warrantMeta.industry, `${warrantCode} industry must match ${underlyingCode}`).toBe(
          underlyingMeta.industry
        )
      } else {
        expect(
          isPlaceholderIndustry(warrantMeta.industry),
          `${warrantCode} must define a non-placeholder industry when ${underlyingCode} is absent from STOCK_META`
        ).toBe(false)
      }
    }
  })
})
