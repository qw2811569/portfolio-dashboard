import { describe, expect, it } from 'vitest'
import profiles from '../../src/data/companyProfiles.json'
import classification from '../../src/data/themeClassification.json'
import themes from '../../src/data/themes.json'
import supplyChain from '../../src/data/supplyChain.json'
import { STOCK_META } from '../../src/seedData.js'
import { classifyStock } from '../../src/lib/stockClassifier.js'

describe('8227 identity source consistency', () => {
  it('classifies ASIC services through both default metadata and profile fallback', () => {
    expect(STOCK_META['8227'].industry).toBe('ASIC設計服務')
    expect(profiles['8227'].industry).toBe('ASIC設計服務')
    expect(profiles['8227'].sources).toContain('https://www.pgc.com.tw/about/')
    for (const options of [{}, { stockMeta: STOCK_META['8227'] }]) {
      expect(classifyStock('8227', options).industry.value).toBe('ASIC設計服務')
    }
    expect(profiles['8227'].description).not.toMatch(/連接器|線束/)
  })
  it('does not infer CoWoS exposure or customer direction from partnerships', () => {
    expect(STOCK_META['8227'].themes).not.toContain('CoWoS')
    expect(classification['8227'].themes.map(item => item.theme)).not.toContain('CoWoS')
    expect(Object.values(themes.CoWoS.stocks).flat()).not.toContain('8227')
    expect(supplyChain['8227'].customers).not.toContain('台積電')
    expect(supplyChain['8227'].customers).not.toContain('日月光投控')
    expect(supplyChain['8227'].downstream).toEqual([])
  })
})
