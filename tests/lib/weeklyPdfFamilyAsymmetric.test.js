// @vitest-environment node
//
// #1188 R33 F3：family「能印」＝兩個字重都能印（R19 §2、R30 §2-2）。現行四個字型的 regular／bold 集合剛好相同，
// 用實體字型分不出「兩字重都要有」與「任一字重有」，所以這裡換成合成的覆蓋表測查表分支——不宣稱實體字型有這個差異，
// 也不碰字型 hash 與產出物。合成表：SHS Regular 只有 A、Bold 只有 B；Roboto 兩字重都有 A、B。

import { describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/weeklyPdfGlyphCoverage.js', () => ({
  WEEKLY_PDF_GLYPH_COVERAGE: {
    'SourceHanSansTC-Regular': '41',
    'SourceHanSansTC-Bold': '42',
    'Roboto-Regular': '41-42',
    'Roboto-Medium': '41-42',
  },
}))

const { WeeklyPdfPrepareError, prepareWeeklyPdfDefinition, weeklyPdfFamilyCovers } =
  await import('../../src/lib/weeklyPdfPrepare.js')

describe('family 的兩字重合取（合成覆蓋表）', () => {
  it('SHS 只有一個字重有字：family 不算 covers；Roboto 兩字重都有才算', () => {
    expect(weeklyPdfFamilyCovers('SourceHanSansTC', 'A')).toBe(false)
    expect(weeklyPdfFamilyCovers('SourceHanSansTC', 'B')).toBe(false)
    expect(weeklyPdfFamilyCovers('Roboto', 'AB')).toBe(true)
  })

  it('只缺 Bold 或只缺 Regular：預設 SHS 整段改走 Roboto；明寫 SHS 拒絕', () => {
    expect(
      prepareWeeklyPdfDefinition({ defaultStyle: { font: 'SourceHanSansTC' }, content: ['AB'] })
        .content
    ).toEqual([{ text: [{ text: 'AB', font: 'Roboto' }] }])
    expect(() =>
      prepareWeeklyPdfDefinition({
        defaultStyle: { font: 'SourceHanSansTC' },
        content: [{ text: 'A', font: 'SourceHanSansTC' }],
      })
    ).toThrow(WeeklyPdfPrepareError)
  })
})
