// @vitest-environment node
//
// #1188：checked-in 的字形覆蓋表（src/lib/weeklyPdfGlyphCoverage.js）要跟四個字型檔一致。
// 「換字型、改壞產生器重產、手改產出物」三種情況都要紅（R11 §3），所以 expected 是這裡獨立寫死的常數，
// 不從產生器或產出物取（R30 #1）。

import { describe, expect, it } from 'vitest'
import { PDF_CJK_FONT_FILES } from '../../src/lib/weeklyPdfBuilder.js'
import { WEEKLY_PDF_GLYPH_COVERAGE } from '../../src/lib/weeklyPdfGlyphCoverage.js'
import { weeklyPdfFacePrints } from '../../src/lib/weeklyPdfPrepare.js'
import {
  ALIAS_TABLE,
  FACE_BYTES,
  FONT_SHA256,
  aliasGroupsFromFont,
  fontkitFace,
  fontkitPrints,
  sha256,
} from './weeklyPdfTestSupport.js'
import { createHash } from 'node:crypto'

const FACES = ['SourceHanSansTC-Regular', 'SourceHanSansTC-Bold', 'Roboto-Regular', 'Roboto-Medium']

/**
 * 「能印」碼點集合的 digest（R30 #1 定的序列：遞增碼點，每點一行 `U+` 大寫 hex、至少四位、最後也有 LF）。
 * 值是 Codex R30 用 fontkit 獨立量的（`/tmp/i1188-r30/coverage-report.json`），本機重算相同。
 */
const COVERAGE_DIGEST = Object.freeze({
  'SourceHanSansTC-Regular': '6fa33ea7018ee899e79d900c46f352c2ddb418df3539e7bf43895da8b0ea3689',
  'SourceHanSansTC-Bold': '6fa33ea7018ee899e79d900c46f352c2ddb418df3539e7bf43895da8b0ea3689',
  'Roboto-Regular': 'da4e8786a85494c22113792d658f2375aa18d91a9f80606838b8387a5c75de01',
  'Roboto-Medium': 'da4e8786a85494c22113792d658f2375aa18d91a9f80606838b8387a5c75de01',
})
const PRINTABLE_COUNT = Object.freeze({
  'SourceHanSansTC-Regular': 14274,
  'SourceHanSansTC-Bold': 14274,
  'Roboto-Regular': 922,
  'Roboto-Medium': 922,
})

const digestOf = (cps) =>
  createHash('sha256')
    .update(cps.map((cp) => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}\n`).join(''))
    .digest('hex')

/** 把產出物的範圍字串攤開成碼點（這裡自己解析，不用 production 的查表函式） */
const tableCodePoints = (face) =>
  WEEKLY_PDF_GLYPH_COVERAGE[face].split(',').flatMap((part) => {
    const [start, end = start] = part.split('-').map((hex) => parseInt(hex, 16))
    return Array.from({ length: end - start + 1 }, (_, i) => start + i)
  })

/** fontkit 直接讀字型檔算出的「能印」集合 */
const fontkitCodePoints = (face) =>
  [...new Set(fontkitFace(face).characterSet)]
    .filter((cp) => fontkitPrints(face, cp))
    .sort((a, b) => a - b)

describe('四個字型檔（換字型就紅）', () => {
  it.each(FACES)('%s 的 sha256 是審過的那一份', (face) => {
    expect(sha256(FACE_BYTES[face]())).toBe(FONT_SHA256[face])
  })

  it('SHS 兩個檔就是 production 載入的那兩個', () => {
    expect(PDF_CJK_FONT_FILES).toEqual({
      normal: 'SourceHanSansTC-Full-Regular.woff2',
      bold: 'SourceHanSansTC-Full-Bold.woff2',
    })
  })
})

describe('checked-in 覆蓋表（手改產出物、改壞產生器重產就紅）', () => {
  it.each(FACES)('%s：表的碼點數與 digest 是寫死的值', (face) => {
    const cps = tableCodePoints(face)
    expect(cps).toHaveLength(PRINTABLE_COUNT[face])
    expect(digestOf(cps)).toBe(COVERAGE_DIGEST[face])
  })

  it.each(FACES)('%s：fontkit 從字型檔重算的集合，digest 也是寫死的值', (face) => {
    expect(digestOf(fontkitCodePoints(face))).toBe(COVERAGE_DIGEST[face])
  })

  it.each(FACES)(
    '%s：production 查表與 fontkit 對每個碼點的答案相同（含表外的對照碼點）',
    (face) => {
      const font = fontkitFace(face)
      const probe = [
        ...new Set([...font.characterSet, 0x2212, 0x26a1, 0x1f4b2, 0x200b, 0x202f, 0xfffd]),
      ]
      const disagree = probe.filter(
        (cp) => weeklyPdfFacePrints(face, cp) !== fontkitPrints(face, cp)
      )
      expect(disagree).toEqual([])
    }
  )
})

describe('代表點（R11 §3：fontkit 直接讀字型檔）', () => {
  const both = (family, ch) =>
    (family === 'SHS'
      ? ['SourceHanSansTC-Regular', 'SourceHanSansTC-Bold']
      : ['Roboto-Regular', 'Roboto-Medium']
    ).map((face) => fontkitPrints(face, ch.codePointAt(0)))

  it.each(['台', '$', '〔', '〕'])('SHS 兩字重都有 %s', (ch) => {
    expect(both('SHS', ch)).toEqual([true, true])
  })
  it.each(['−', '₹', '✓', '⚡', '💲'])('SHS 兩字重都沒有 %s', (ch) => {
    expect(both('SHS', ch)).toEqual([false, false])
  })
  it.each(['−', '₹', '₽', '™', '́'])('Roboto 兩字重都有 %s', (ch) => {
    expect(both('Roboto', ch)).toEqual([true, true])
  })
  it.each(['✓', '✗', '⚠', '⚡', '₿'])('Roboto 兩字重都沒有 %s', (ch) => {
    expect(both('Roboto', ch)).toEqual([false, false])
  })
})

describe('同 glyph 別名表（R23–R25）：從字型重算只拿來比對，不覆寫', () => {
  it.each(FACES)('%s 重算的別名組＝審過的表', (face) => {
    expect(aliasGroupsFromFont(face)).toEqual([...ALIAS_TABLE[face]].sort())
  })
})
