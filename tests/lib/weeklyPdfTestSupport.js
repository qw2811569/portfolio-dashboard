// 週報 PDF 字形測試的共用工具（#1188）：真 pdfmake 產 PDF、PDF.js 抽字、逐 face 計數比對。
//
// 這裡的「應該印成什麼」一律從**原始定義**算，而且字形覆蓋用 fontkit 直接讀字型檔判斷，不用 production 的
// 覆蓋表——兩條路各自算，表錯了才會紅（R24 §1、R30 #2）。對照表（`⚡ → 〔閃電〕`）跟 production 共用
// `mapWeeklyPdfSymbols`；每一條另有寫死的確切字串測試，不靠它算 expected。

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { create as fontkitCreate } from 'fontkit'
import vfsModule from 'pdfmake/build/vfs_fonts.js'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { mapWeeklyPdfSymbols, weeklyPdfGraphemes } from '../../src/lib/weeklyPdfPrepare.js'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const VFS = vfsModule.vfs ?? vfsModule.pdfMake?.vfs ?? vfsModule.default?.vfs ?? vfsModule

/** production 嵌進 PDF 的四個字型檔 */
export const FACE_BYTES = {
  'SourceHanSansTC-Regular': () =>
    readFileSync(path.join(ROOT, 'public/fonts/SourceHanSansTC-Full-Regular.woff2')),
  'SourceHanSansTC-Bold': () =>
    readFileSync(path.join(ROOT, 'public/fonts/SourceHanSansTC-Full-Bold.woff2')),
  'Roboto-Regular': () => Buffer.from(VFS['Roboto-Regular.ttf'], 'base64'),
  'Roboto-Medium': () => Buffer.from(VFS['Roboto-Medium.ttf'], 'base64'),
}

/**
 * 四個字型檔的 sha256（R12 Codex 獨立重算，R28／R30 沿用）。字型一換，這裡先紅；
 * 別名表、digest、代表點都綁在這四個檔上。不從產生器的輸出取。
 */
export const FONT_SHA256 = Object.freeze({
  'SourceHanSansTC-Regular': '06728804511b04bc62834f6470377c7e6a9582be98734368f757a45656a38e23',
  'SourceHanSansTC-Bold': 'b7cfb68deab45379d26f69e30d6df5dba468212bc693f577ef4abaf87be1dc20',
  'Roboto-Regular': 'ab9c18a75da1636435afd2398ffce325496644a8f258f918c92c4baf34a68625',
  'Roboto-Medium': '4cb9d8a346d7d9190ef145daad9a85d58e2592043b199cdb8ed52ff535c64047',
})

export const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex')

const fontCache = new Map()
export const fontkitFace = (face) => {
  if (!fontCache.has(face)) fontCache.set(face, fontkitCreate(FACE_BYTES[face]()))
  return fontCache.get(face)
}

/** fontkit 直接判斷「能印」（R21）：cmap 有、glyph 不是 0、Zs 有寬度、其他字有筆畫 */
export function fontkitPrints(face, codePoint) {
  const font = fontkitFace(face)
  if (!font.hasGlyphForCodePoint(codePoint)) return false
  const glyph = font.glyphForCodePoint(codePoint)
  if (!glyph || glyph.id === 0) return false
  return /\p{Zs}/u.test(String.fromCodePoint(codePoint))
    ? glyph.advanceWidth > 0
    : glyph.path.commands.length > 0
}

const FAMILY_FACES = {
  SourceHanSansTC: ['SourceHanSansTC-Regular', 'SourceHanSansTC-Bold'],
  Roboto: ['Roboto-Regular', 'Roboto-Medium'],
}
export const fontkitCovers = (family, grapheme) =>
  FAMILY_FACES[family].every((face) =>
    [...grapheme].every((ch) => fontkitPrints(face, ch.codePointAt(0)))
  )

export const isLayoutControl = (grapheme) => /^[\t\n\r]+$/u.test(grapheme)
export const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Default_Ignorable_Code_Point}]/u

// ---------- PDF ----------
export const copy = (value) =>
  Array.isArray(value)
    ? value.map(copy)
    : value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)]))
      : value

export function pdfBuffer(doc) {
  return new Promise((resolve, reject) => {
    try {
      const maybe = doc.getBuffer((bytes) => resolve(Buffer.from(bytes)))
      if (maybe?.then) maybe.then((bytes) => resolve(Buffer.from(bytes)), reject)
    } catch (error) {
      reject(error)
    }
  })
}

/**
 * PDF.js 抽字：每個 text item 帶它的 face（PDF 裡的 PostScript 名稱，去掉 6 字母 subset 前綴）。
 * face 用 `page.commonObjs` 取，所以要先 `getOperatorList()`（R23）。
 * `disableNormalization`：PDF.js 預設會正規化抽出來的字（例如 U+2126 → U+03A9）；要看 pdfmake 的 ToUnicode
 * 實際記了哪個碼點（同 glyph 別名的先用見證）時打開（R33）。
 */
export async function pdfItems(buffer, { disableNormalization = false } = {}) {
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buffer),
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  }).promise
  const out = []
  try {
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      const page = await doc.getPage(pageNumber)
      const content = await page.getTextContent({ disableNormalization })
      await page.getOperatorList()
      const faceOf = new Map()
      for (const item of content.items) {
        if (!('str' in item)) continue
        if (!faceOf.has(item.fontName)) {
          const name = String(page.commonObjs.get(item.fontName)?.name ?? '')
          faceOf.set(item.fontName, name.replace(/^[A-Z]{6}\+/u, ''))
        }
        out.push({
          page: pageNumber,
          str: item.str,
          x: item.transform[4],
          y: item.transform[5],
          face: faceOf.get(item.fontName),
        })
      }
    }
  } finally {
    await doc.destroy()
  }
  return out
}

/** 一頁一頁、由上而下，同一行（y 差 < 1）的 item 依 x 接起來 */
export function pdfLines(items) {
  const groups = []
  for (const item of [...items].sort((a, b) => a.page - b.page || b.y - a.y || a.x - b.x)) {
    const group = groups.find((line) => line.page === item.page && Math.abs(line.y - item.y) < 1)
    if (group) group.items.push(item)
    else groups.push({ page: item.page, y: item.y, items: [item] })
  }
  return groups.map((line) =>
    line.items
      .sort((a, b) => a.x - b.x)
      .map((item) => item.str)
      .join('')
  )
}

// ---------- 比對：canonical（NFD）＋實測過的 ligature；逐 face 的非空白字元計數 ----------
export const noSpace = (text) => text.replace(/\s+/gu, '')
/** PDF.js 把這四個 ligature 抽回分解形（R19 實抽）；不開放全域 NFKD（R16） */
export const EXPLICIT = new Map(
  [0xfb01, 0xfb02, 0xfb03, 0xfb04].map((cp) => [
    String.fromCodePoint(cp),
    String.fromCodePoint(cp).normalize('NFKD'),
  ])
)
export const canon = (text) =>
  [...text.normalize('NFD')].map((ch) => EXPLICIT.get(ch) ?? ch).join('')

/** pdfmake 的 family＋字重 → PDF 裡的 face 名稱 */
export const FACE_OF = {
  'SourceHanSansTC:normal': 'SourceHanSansTC-Regular',
  'SourceHanSansTC:bold': 'SourceHanSansTC-Bold',
  'Roboto:normal': 'Roboto-Regular',
  'Roboto:bold': 'Roboto-Medium',
}

/**
 * 同一個字型檔裡共用同一個 glyph 的碼點（R22–R25）：pdfmake 的 ToUnicode 以 glyph 為 key、只記第一次用到的碼點，
 * 所以抽字只能證明「同一組裡的某一個」。審過的表寫死在這裡；字型重算的結果只拿來比對，不自動覆寫。
 */
export const SHS_ALIASES = Object.freeze([
  'U+0020=U+00A0',
  'U+002D=U+00AD=U+2011',
  'U+00B7=U+2022=U+2027',
  'U+2003=U+3000',
  'U+2012=U+2013',
  'U+2035=U+FF40',
  'U+301C=U+FF5E',
  'U+5140=U+FA0C',
  'U+55C0=U+FA0D',
])
export const ROBOTO_ALIASES = Object.freeze(['U+0394=U+2206', 'U+03A9=U+2126'])
export const ALIAS_TABLE = Object.freeze({
  'SourceHanSansTC-Regular': SHS_ALIASES,
  'SourceHanSansTC-Bold': SHS_ALIASES,
  'Roboto-Regular': ROBOTO_ALIASES,
  'Roboto-Medium': ROBOTO_ALIASES,
})

const aliasCache = new Map()
function aliasMap(face) {
  if (!aliasCache.has(face)) {
    const map = new Map()
    for (const group of ALIAS_TABLE[face]) {
      const cps = group.split('=').map((hex) => parseInt(hex.slice(2), 16))
      const min = Math.min(...cps)
      for (const cp of cps) if (cp !== min) map.set(cp, min)
    }
    aliasCache.set(face, map)
  }
  return aliasCache.get(face)
}

/** 從字型檔重算同 glyph 的碼點組（只拿來跟寫死的表比，不當 expected） */
export function aliasGroupsFromFont(face) {
  const font = fontkitFace(face)
  const byGlyph = new Map()
  for (const cp of font.characterSet) {
    const id = font.glyphForCodePoint(cp).id
    if (id !== 0) byGlyph.set(id, [...(byGlyph.get(id) ?? []), cp])
  }
  return [...byGlyph.values()]
    .filter((cps) => cps.length > 1)
    .map((cps) =>
      cps
        .sort((a, b) => a - b)
        .map((cp) => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`)
        .join('=')
    )
    .sort()
}

/** 某個 face 的字元計數（canonical、去空白、套該 face 的別名表） */
export function faceCounts(text, face) {
  const alias = aliasMap(face)
  const counts = new Map()
  for (const ch of noSpace(canon(text))) {
    const key = String.fromCodePoint(alias.get(ch.codePointAt(0)) ?? ch.codePointAt(0))
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

export function countsDiff(want, got) {
  const out = []
  for (const key of new Set([...want.keys(), ...got.keys()])) {
    const delta = (got.get(key) ?? 0) - (want.get(key) ?? 0)
    if (delta) out.push(`${JSON.stringify(key)}${delta > 0 ? '+' : ''}${delta}`)
  }
  return out
}

/**
 * 原始定義「應該」由哪個 face 印哪些字：先套對照表，再照規格分字型——字型有字就用它；字型來自 defaultStyle
 * （節點與祖先都沒寫 font）而缺字、Roboto 有字，就該由 Roboto 印（R19 §2、R24 §1）。
 * font／bold 照 pdfmake：節點自己的值 > style 陣列由後往前（跳過 null／undefined、保留 false）> 繼承（R24 B）。
 */
export function sourceByFace(definition) {
  const styles = definition.styles ?? {}
  const out = new Map()
  const add = (face, text) => out.set(face, (out.get(face) ?? '') + text)
  const walk = (node, family, bold, explicit) => {
    if (typeof node === 'string') {
      const weight = bold ? 'bold' : 'normal'
      for (const grapheme of weeklyPdfGraphemes(mapWeeklyPdfSymbols(node))) {
        const useRoboto =
          !explicit &&
          family !== 'Roboto' &&
          !isLayoutControl(grapheme) &&
          !fontkitCovers(family, grapheme) &&
          fontkitCovers('Roboto', grapheme)
        const resolved = useRoboto ? 'Roboto' : family
        add(FACE_OF[`${resolved}:${weight}`] ?? `unknown:${resolved}:${weight}`, grapheme)
      }
      return
    }
    if (Array.isArray(node)) {
      node.forEach((child) => walk(child, family, bold, explicit))
      return
    }
    if (!node || typeof node !== 'object') return
    const names = Array.isArray(node.style) ? node.style : node.style ? [node.style] : []
    const resolve = (prop, inherited) => {
      if (node[prop] !== undefined && node[prop] !== null) return node[prop]
      for (let i = names.length - 1; i >= 0; i -= 1) {
        const value = styles[names[i]]?.[prop]
        if (value !== undefined && value !== null) return value
      }
      return inherited
    }
    const nodeFamily = resolve('font', family)
    const nodeBold = resolve('bold', bold)
    const nodeExplicit = explicit || (node.font !== undefined && node.font !== null)
    const key = ['text', 'columns', 'ul', 'table'].find((name) => name in node)
    if (key === 'table') walk(node.table.body, nodeFamily, nodeBold, nodeExplicit)
    else if (key) walk(node[key], nodeFamily, nodeBold, nodeExplicit)
  }
  walk(definition.content, definition.defaultStyle?.font ?? 'Roboto', false, false)
  return out
}

/** 逐 face 比：原始定義的 expected 對 PDF 抽出來的字（依 PDF 裡的 face 名稱分組） */
export function faceDiff(sourceDefinition, items) {
  const want = sourceByFace(sourceDefinition)
  const got = new Map()
  for (const item of items) got.set(item.face, (got.get(item.face) ?? '') + item.str)
  const out = {}
  for (const face of new Set([...want.keys(), ...got.keys()])) {
    if (!ALIAS_TABLE[face]) {
      if (noSpace(want.get(face) ?? '') || noSpace(got.get(face) ?? ''))
        out[face] = ['不認得的字型']
      continue
    }
    const delta = countsDiff(
      faceCounts(want.get(face) ?? '', face),
      faceCounts(got.get(face) ?? '', face)
    )
    if (delta.length) out[face] = delta
  }
  return out
}

/** generic 檢查：expected 從原始定義算；prepare 路與 bypass 路用同一個函式（R24 §1、R25） */
export function checkItems(sourceDefinition, items) {
  const text = items.map((item) => item.str).join('')
  return {
    nul: [...text].filter((ch) => ch.charCodeAt(0) === 0).length,
    diff: faceDiff(sourceDefinition, items),
  }
}

/** 逐 face 的字面計數（不經別名、不經 canonical；字面 pin 用） */
export function literalFaceCounts(items) {
  const out = {}
  for (const item of items) {
    for (const ch of noSpace(item.str)) {
      out[item.face] ??= {}
      out[item.face][ch] = (out[item.face][ch] ?? 0) + 1
    }
  }
  return out
}
