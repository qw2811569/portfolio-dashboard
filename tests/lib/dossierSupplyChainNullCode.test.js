import { describe, expect, it } from 'vitest'
import { getSupplyChain } from '../../src/lib/dataAdapters/coverageAdapter.js'
import { buildHoldingCoverageContext, buildSupplyChainContext } from '../../src/lib/dossierUtils.js'

// buildSupplyChainContext joins sections with \n; buildHoldingCoverageContext re-joins with ' | '.
const lineOf = (text, prefix) => text.split(/\n| \| /).find((line) => line.startsWith(prefix)) || ''

describe('null-code supply chain entries reach the prompt builders (#1408)', () => {
  it('keeps the 台塑集團 group (code null) on the 上游 line', () => {
    expect(getSupplyChain('1717').upstream[0].code).toBeNull()
    expect(lineOf(buildSupplyChainContext('1717'), '上游:')).toContain('台塑集團(')
    expect(lineOf(buildHoldingCoverageContext({ code: '1717', name: '長興' }), '上游:')).toContain(
      '台塑集團('
    )
  })

  it('keeps 奇景光電 (code null) on the 下游 line, not only in 主要客戶', () => {
    expect(getSupplyChain('6770').downstream[1].code).toBeNull()
    expect(lineOf(buildSupplyChainContext('6770'), '下游:')).toMatch(/奇景光電\(/)
    expect(lineOf(buildHoldingCoverageContext({ code: '6770', name: '力積電' }), '下游:')).toMatch(
      /奇景光電\(/
    )
  })
})
