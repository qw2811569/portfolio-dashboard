// @vitest-environment node

import { describe, expect, it } from 'vitest'
import {
  resolveIndustryExclusion,
  resolveSectorName,
  TWSE_INDUSTRY_NAMES,
} from '../../../../api/_lib/chips/twse-industry-map.js'

describe('TWSE industry map', () => {
  it('resolves official TWSE industry code names', () => {
    expect(TWSE_INDUSTRY_NAMES['24']).toBe('半導體業')
    expect(resolveSectorName('24')).toBe('半導體業')
    expect(resolveSectorName('1')).toBe('水泥工業')
    expect(resolveSectorName('38')).toBe('居家生活')
  })

  it('falls back for unknown future codes without crashing', () => {
    expect(resolveSectorName('99')).toEqual({
      sectorCode: '99',
      sector: '未分類產業(99)',
      unknownCode: true,
    })
  })

  it('treats 91 as TDR/DR exclusion, not a sector', () => {
    expect(resolveIndustryExclusion('91')).toBe('tdr_91')
    expect(resolveSectorName('91')).toEqual({
      sectorCode: '91',
      sector: '未分類產業(91)',
      unknownCode: true,
    })
  })
})
