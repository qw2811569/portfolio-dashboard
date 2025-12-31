import { describe, expect, it } from 'vitest'
import { getSupplyChain } from '../../../src/lib/dataAdapters/coverageAdapter.js'

const pick = (rows, name) => rows.find((row) => row.name === name)

describe('getSupplyChain identity (#1408)', () => {
  it('3017 points 高力/健策 at their own codes and 廣達 at 2382', () => {
    const chain = getSupplyChain('3017')
    expect(pick(chain.upstream, '高力').code).toBe('8996')
    expect(pick(chain.upstream, '健策').code).toBe('3653')
    expect(pick(chain.downstream, '廣達').code).toBe('2382')
  })

  it('6274 keeps 廣達(2382) and 緯創(3231) distinct and 南亞 on 1303', () => {
    const chain = getSupplyChain('6274')
    expect(pick(chain.downstream, '廣達').code).toBe('2382')
    expect(pick(chain.downstream, '緯創').code).toBe('3231')
    expect(pick(chain.upstream, '南亞').code).toBe('1303')
  })

  it('2313 upstream 南亞 is 1303', () => {
    expect(pick(getSupplyChain('2313').upstream, '南亞').code).toBe('1303')
  })

  it('6770 uses official short names and keeps 奇景光電 as an unverified null code', () => {
    const chain = getSupplyChain('6770')
    expect(pick(chain.upstream, '合晶').code).toBe('6182')
    const himax = chain.downstream.find((row) => row.name.startsWith('奇景光電'))
    expect(himax.code).toBeNull()
    expect(himax.name).toBe('奇景光電')
  })

  it('1717 treats 台塑集團 as a group, not company 1301', () => {
    const group = pick(getSupplyChain('1717').upstream, '台塑集團')
    expect(group.code).toBeNull()
  })
})
