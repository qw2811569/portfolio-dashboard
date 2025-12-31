// @ts-check
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openSync as openFont } from 'fontkit'
import { describe, expect, it } from 'vitest'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = join(__dirname, '..', '..')
const printHtml = readFileSync(join(root, 'public', 'daily-report-print.html'), 'utf8')

describe('PDF CJK 900 font face', () => {
  it('declares self-hosted SourceHanSansTC Heavy as Noto Sans TC weight 900', () => {
    const fontFaceBlocks = printHtml.match(/@font-face\s*\{[\s\S]*?\}/g) || []
    const heavyBlock =
      fontFaceBlocks.find(
        (block) =>
          block.includes("font-family: 'Noto Sans TC'") &&
          block.includes('SourceHanSansTC-Heavy.woff2')
      ) || ''

    expect(heavyBlock).toContain("url('/fonts/SourceHanSansTC-Heavy.woff2') format('woff2')")
    expect(heavyBlock).toContain("url('/fonts/SourceHanSansTC-Heavy.woff') format('woff')")
    expect(heavyBlock).toMatch(/font-weight:\s*900;/)
    expect(heavyBlock).toMatch(/font-display:\s*block;/)
  })

  it('vendors readable Heavy assets for the PDF headline glyph path', () => {
    const fontPaths = [
      join(root, 'public', 'fonts', 'SourceHanSansTC-Heavy.woff2'),
      join(root, 'public', 'fonts', 'SourceHanSansTC-Heavy.woff'),
    ]

    for (const fontPath of fontPaths) {
      expect(existsSync(fontPath), `${fontPath} should exist`).toBe(true)
      const font = openFont(fontPath)
      expect(font.fullName).toMatch(/Source Han Sans TC Heavy|思源黑體 Heavy/)
      for (const char of '收盤分析持倉看板') {
        expect(font.hasGlyphForCodePoint(char.codePointAt(0))).toBe(true)
      }
    }
  })
})
