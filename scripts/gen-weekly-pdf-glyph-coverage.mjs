#!/usr/bin/env node
// @ts-check
//
// 週報 PDF 字形覆蓋表產生器（#1188：R9 §3、R11 §3、R21、R30）。
//
// PDF 沒有逐字的字型 fallback：pdfmake 把字交給指定的字型檔，那個字型沒有字形，就印出方框或 NUL。
// 所以 `src/lib/weeklyPdfPrepare.js` 要在呼叫 createPdf 之前，逐字問「這個字型印得出來嗎」。瀏覽器裡
// 不載 fontkit，只查這支預先算好的表：`src/lib/weeklyPdfGlyphCoverage.js`。
//
// 「能印」（R21；R20 的反例是 U+200B：Roboto 的 cmap 有它，對到的 glyph 卻沒有筆畫）：
//   - cmap 有映射，對到的 glyph id 不是 0（.notdef）
//   - 空白類（\p{Zs}）要有寬度，其他字要有筆畫
// 不混入 prepare 另外執行的 Unicode 拒絕政策（控制字、格式字等）——那是 prepare 的事，不是字型的事（R30 #1）。
//
// 用法：
//   node scripts/gen-weekly-pdf-glyph-coverage.mjs           # 重算並寫出
//   node scripts/gen-weekly-pdf-glyph-coverage.mjs --check   # 重算、跟 checked-in 的 bytes 比；不同就 exit 1，不覆寫
//
// 這支印出的 sha256／digest 只是產生當下的紀錄。「換字型、改壞產生器、手改產出物都要紅」的 expected 是
// `tests/lib/weeklyPdfGlyphCoverage.test.js` 裡獨立寫死的字面常數，不從這裡取（R30 #1）。

import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { create as fontkitCreate } from 'fontkit'
import vfsModule from 'pdfmake/build/vfs_fonts.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUTPUT = path.join(ROOT, 'src', 'lib', 'weeklyPdfGlyphCoverage.js')

/** @type {Record<string, string>} */
const VFS =
  /** @type {any} */ (vfsModule).vfs ?? /** @type {any} */ (vfsModule).default?.vfs ?? vfsModule

/**
 * 四個 face：production 實際嵌進 PDF 的字型檔。SHS 由 `weeklyPdfBuilder.js` 的 `PDF_CJK_FONT_FILES` 載入；
 * Roboto 是 pdfmake 內建 vfs 的 normal／bold（Medium）。
 * @type {{face: string, source: string, bytes: () => Buffer}[]}
 */
const FACES = [
  {
    face: 'SourceHanSansTC-Regular',
    source: 'public/fonts/SourceHanSansTC-Full-Regular.woff2',
    bytes: () => readFileSync(path.join(ROOT, 'public/fonts/SourceHanSansTC-Full-Regular.woff2')),
  },
  {
    face: 'SourceHanSansTC-Bold',
    source: 'public/fonts/SourceHanSansTC-Full-Bold.woff2',
    bytes: () => readFileSync(path.join(ROOT, 'public/fonts/SourceHanSansTC-Full-Bold.woff2')),
  },
  {
    face: 'Roboto-Regular',
    source: 'pdfmake/build/vfs_fonts.js#Roboto-Regular.ttf',
    bytes: () => Buffer.from(VFS['Roboto-Regular.ttf'], 'base64'),
  },
  {
    face: 'Roboto-Medium',
    source: 'pdfmake/build/vfs_fonts.js#Roboto-Medium.ttf',
    bytes: () => Buffer.from(VFS['Roboto-Medium.ttf'], 'base64'),
  },
]

/**
 * @param {any} font fontkit 字型
 * @returns {number[]} 能印的碼點，遞增
 */
function printableCodePoints(font) {
  /** @type {number[]} */
  const out = []
  for (const cp of font.characterSet) {
    const glyph = font.glyphForCodePoint(cp)
    if (!glyph || glyph.id === 0) continue
    const visible = /\p{Zs}/u.test(String.fromCodePoint(cp))
      ? glyph.advanceWidth > 0
      : glyph.path.commands.length > 0
    if (visible) out.push(cp)
  }
  return [...new Set(out)].sort((a, b) => a - b)
}

/** 遞增碼點 → `起-迄` 以逗號串起來（hex 小寫；單點只寫一個數） @param {number[]} cps */
function toRangeSpec(cps) {
  /** @type {string[]} */
  const parts = []
  for (let i = 0; i < cps.length; ) {
    let j = i
    while (j + 1 < cps.length && cps[j + 1] === cps[j] + 1) j += 1
    parts.push(i === j ? cps[i].toString(16) : `${cps[i].toString(16)}-${cps[j].toString(16)}`)
    i = j + 1
  }
  return parts.join(',')
}

/** R30 #1 的 digest 序列：遞增碼點，每點一行 `U+` 大寫 hex（至少四位），最後也有 LF @param {number[]} cps */
export function coverageDigest(cps) {
  const text = cps.map((cp) => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}\n`).join('')
  return createHash('sha256').update(text).digest('hex')
}

function render() {
  /** @type {Map<string, string>} 範圍字串 → 常數名稱（相同的範圍只寫一次） */
  const specs = new Map()
  /** @type {string[]} */
  const entries = []
  /** @type {string[]} */
  const sources = []
  for (const { face, source, bytes } of FACES) {
    const buffer = bytes()
    const cps = printableCodePoints(fontkitCreate(buffer))
    const spec = toRangeSpec(cps)
    if (!specs.has(spec)) specs.set(spec, `RANGES_${specs.size}`)
    entries.push(`  '${face}': ${specs.get(spec)},`)
    sources.push(
      `  '${face}': {\n` +
        `    source: '${source}',\n` +
        `    sha256: '${createHash('sha256').update(buffer).digest('hex')}',\n` +
        `    printable: ${cps.length},\n` +
        `    digest: '${coverageDigest(cps)}',\n` +
        '  },'
    )
  }
  const constants = [...specs].map(([spec, name]) => `const ${name} =\n  '${spec}'`).join('\n')
  return `// @ts-check
// 由 scripts/gen-weekly-pdf-glyph-coverage.mjs 產生，不要手改；\`npm run check:weekly-pdf-glyph-coverage\` 會從字型重算比對。
// 每個 face「能印」的碼點（cmap 有、glyph 不是 0、看得到：Zs 有寬度、其他字有筆畫），寫成 \`起-迄\` 的 hex 範圍、逗號分隔。
// 兩個 face 的範圍相同時共用同一個常數；驗證仍逐 face 做（#1188 R30 #1）。

${constants}

export const WEEKLY_PDF_GLYPH_COVERAGE = Object.freeze({
${entries.join('\n')}
})

// 產生當下的紀錄（metadata）。測試裡的字型 hash／digest 是另外寫死的值，不拿這裡當 expected。
export const WEEKLY_PDF_GLYPH_COVERAGE_SOURCES = Object.freeze({
${sources.join('\n')}
})
`
}

const check = process.argv.includes('--check')
const unknown = process.argv.slice(2).filter((arg) => arg !== '--check')
if (unknown.length > 0) {
  console.error(`[gen-weekly-pdf-glyph-coverage] 認不得的參數：${unknown.join(' ')}`)
  process.exit(2)
}
const text = render()
if (check) {
  let current = ''
  try {
    current = readFileSync(OUTPUT, 'utf8')
  } catch (error) {
    console.error(`[gen-weekly-pdf-glyph-coverage] 讀不到 ${path.relative(ROOT, OUTPUT)}：${error}`)
    process.exit(1)
  }
  if (current !== text) {
    console.error(
      `[gen-weekly-pdf-glyph-coverage] ${path.relative(ROOT, OUTPUT)} 跟字型重算的結果不同。` +
        '字型換了、產生器改了、或有人手改了產出物——先查是哪一個，再決定要不要重產（重產後測試裡寫死的 hash／digest 也要另外審過才改）。'
    )
    process.exit(1)
  }
  console.log(
    `[gen-weekly-pdf-glyph-coverage] OK：${path.relative(ROOT, OUTPUT)} 與四個字型重算一致`
  )
} else {
  writeFileSync(OUTPUT, text)
  console.log(
    `[gen-weekly-pdf-glyph-coverage] 已寫出 ${path.relative(ROOT, OUTPUT)}（${Buffer.byteLength(text)} bytes）`
  )
}
