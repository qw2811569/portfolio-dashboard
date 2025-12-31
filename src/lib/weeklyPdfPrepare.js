// @ts-check
//
// 週報 PDF：交給 pdfmake 之前的最後一道（#1188）。
//
// PDF 沒有逐字的字型 fallback：pdfmake 把整段字交給一個字型檔，字型裡沒有的字就印成方框或 NUL
// （`−5%` 的 U+2212 在思源黑體裡沒有，原本印成 NUL）。這裡逐字（grapheme）決定：
//   1. 審過的符號換成文字（`⚡` → `〔閃電〕`），keycap 退成底字（`1️⃣` → `1`）
//   2. 換完的每個字，在實際字型的 regular 與 bold 都「能印」→ 原樣
//   3. 字型來自 defaultStyle（節點與祖先都沒寫 font）而缺字、Roboto 兩個字重都有 → 那個字改用 Roboto
//   4. 其他（明寫字型卻缺字、兩個字型都沒有、看不見的字、軟連字號）→ 整份不匯出，丟 `WeeklyPdfPrepareError`
// 結果是產生新的定義，不改原定義；`createPdf` 只會拿到它的複本（見 `weeklyPdfBuilder.js` 的 `downloadWeeklyPdf`）。
//
// 這個模組帶著覆蓋表（約 34 KB），只由 `downloadWeeklyPdf` 在函式裡動態 import；builder／adapter 不在頂層
// import 或 re-export 它，否則表會進初始載入（#1188 R30 #1）。
//
// 說法的範圍（R9 §2、R22、R24）：PDF 只印兩個字型「能印」的字；不保證作者原意或語氣（對照表只保留符號類別）、
// 同 glyph 的 Unicode 身分、筆畫身分、字序與版面。

import { WEEKLY_PDF_GLYPH_COVERAGE } from './weeklyPdfGlyphCoverage.js'

/** family → 它的兩個字重（regular、bold）。名稱要跟 `weeklyPdfBuilder.js` 的 `PDF_CJK_FONT_FAMILY` 與 pdfmake 內建 Roboto 一致 */
export const WEEKLY_PDF_FAMILY_FACES = Object.freeze({
  SourceHanSansTC: Object.freeze(['SourceHanSansTC-Regular', 'SourceHanSansTC-Bold']),
  Roboto: Object.freeze(['Roboto-Regular', 'Roboto-Medium']),
})

/** @type {Map<string, number[]>} face → 攤平的 [起, 迄, 起, 迄, …] */
const rangesByFace = new Map()

/** @param {string} face */
function rangesOf(face) {
  let ranges = rangesByFace.get(face)
  if (!ranges) {
    const spec = /** @type {Record<string, string>} */ (WEEKLY_PDF_GLYPH_COVERAGE)[face]
    if (typeof spec !== 'string') throw new Error(`[weekly-pdf] 沒有 ${face} 的字形覆蓋表`)
    ranges = []
    for (const part of spec.split(',')) {
      const [start, end = start] = part.split('-')
      ranges.push(parseInt(start, 16), parseInt(end, 16))
    }
    rangesByFace.set(face, ranges)
  }
  return ranges
}

/**
 * 這個 face 能不能印這個碼點（查表；表的定義見 `scripts/gen-weekly-pdf-glyph-coverage.mjs`）。
 * @param {string} face
 * @param {number} codePoint
 */
export function weeklyPdfFacePrints(face, codePoint) {
  const ranges = rangesOf(face)
  let low = 0
  let high = ranges.length / 2 - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    if (codePoint < ranges[mid * 2]) high = mid - 1
    else if (codePoint > ranges[mid * 2 + 1]) low = mid + 1
    else return true
  }
  return false
}

/**
 * family 能印這個 grapheme：每個碼點在 regular **與** bold 都能印（R19 §2；一個 grapheme 不拆到兩個字型，R9 §2.5）。
 * @param {string} family
 * @param {string} grapheme
 */
export function weeklyPdfFamilyCovers(family, grapheme) {
  const faces = /** @type {Record<string, readonly string[]>} */ (WEEKLY_PDF_FAMILY_FACES)[family]
  if (!faces) return false
  return faces.every((face) =>
    [...grapheme].every((ch) =>
      weeklyPdfFacePrints(face, /** @type {number} */ (ch.codePointAt(0)))
    )
  )
}

const segmenter = new Intl.Segmenter('und', { granularity: 'grapheme' })
/** @param {string} text */
export const weeklyPdfGraphemes = (text) => [...segmenter.segment(text)].map((part) => part.segment)

/** 排版控制字：TAB、LF、CR（renderer 有見證），不查字形（R20、R21） */
const isLayoutControl = (/** @type {string} */ grapheme) => /^[\t\n\r]+$/u.test(grapheme)
/** 不准進 PDF：控制字、格式字（含 U+200B、U+00AD）、私用、未指派、代理、default-ignorable（含 U+FFA0）（R21） */
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Default_Ignorable_Code_Point}]/u
const SOFT_HYPHEN = '­'

/**
 * 審過的符號 → 文字（R7；`💲` 依 R9 改成 `$`）。每一條「看到什麼、少了什麼」：
 *   - 只保留可辨識的符號類別，不保留作者原意或語氣（R10 §1、R11 §1）
 *   - `⚡ → 〔閃電〕` 只說原本是閃電圖案，不宣稱緊急（R9 §1）
 *   - `💲 → $`：跟原本就是 `$` 的字在 PDF 上分不出來（R11 §1）；`₿ → BTC` 同理
 *   - 相反的配對（勾／叉、上升／下降、紅／綠、上三角／下三角）換出來的字一定不同（R7）
 */
const SYMBOL_TEXT = Object.freeze([
  ['✓', '〔勾〕'],
  ['✔', '〔勾〕'],
  ['☑', '〔勾〕'],
  ['✅', '〔勾〕'],
  ['✗', '〔叉〕'],
  ['✘', '〔叉〕'],
  ['☒', '〔叉〕'],
  ['❌', '〔叉〕'],
  ['⚠', '〔警告〕'],
  ['⚡', '〔閃電〕'],
  ['📈', '〔上升圖表〕'],
  ['📉', '〔下降圖表〕'],
  ['🔴', '〔紅圓〕'],
  ['🟢', '〔綠圓〕'],
  ['🟡', '〔黃圓〕'],
  ['🔺', '〔紅色上三角〕'],
  ['🔻', '〔紅色下三角〕'],
  ['🚨', '〔警示燈〕'],
  ['🛑', '〔停止標誌〕'],
  ['₿', 'BTC'],
  ['💲', '$'],
])
/**
 * 整個 grapheme 跟表內寫法完全相同才換（R9、R11 §2）。每個原字三種寫法：本字、加 U+FE0F、加 U+FE0E——
 * 共 21 × 3 = 63 條（R30 #4）。表外的寫法（`©️`、`⚡️️`、`⚡‍💻`……）不會因為前綴命中就被切開，照拒絕規則走。
 */
const SYMBOL_MAP = new Map(
  SYMBOL_TEXT.flatMap(([symbol, text]) =>
    ['', '️', '︎'].map((selector) => [`${symbol}${selector}`, text])
  )
)
/** keycap 只有這一種寫法退成底字：`[0-9#*]`，可有 U+FE0F，再接 U+20E3（12 × 2 = 24 型；不外推，R11、R30 #4） */
const KEYCAP = /^([0-9#*])️?⃣$/u

/**
 * 一個 grapheme 的對照結果：審過的符號換成文字、keycap 退成底字；不在表內回 null。
 * @param {string} grapheme
 * @returns {string | null}
 */
export function mapWeeklyPdfGrapheme(grapheme) {
  return SYMBOL_MAP.get(grapheme) ?? KEYCAP.exec(grapheme)?.[1] ?? null
}

/**
 * 整段文字逐 grapheme 套對照（不查字形）。給測試算「原始定義應該印出什麼」用，跟 prepare 共用同一張表（R30 #2）。
 * @param {string} text
 */
export function mapWeeklyPdfSymbols(text) {
  return weeklyPdfGraphemes(text)
    .map((grapheme) => mapWeeklyPdfGrapheme(grapheme) ?? grapheme)
    .join('')
}

/** @param {string} text */
const codePointsOf = (text) =>
  [...text]
    .map(
      (ch) =>
        `U+${/** @type {number} */ (ch.codePointAt(0)).toString(16).toUpperCase().padStart(4, '0')}`
    )
    .join(' ')

/**
 * @typedef {{
 *   code: 'SOFT_HYPHEN' | 'UNPRINTABLE' | 'MISSING_GLYPH',
 *   at: string,
 *   char: string,
 *   codePoints: string,
 *   from?: string,
 *   context: string,
 * }} WeeklyPdfPrepareIssue
 *   at：定義裡的路徑（如 `content[15].table.body[0][1]`）；char：印不出的那個字（對照過的話是換出來的字，
 *   原字在 from）；codePoints：每個碼點的 `U+` 碼（孤立代理也照實印，不變成 U+FFFD）；context：所在字串的前 40 字
 */

/** prepare 拒絕：整份不匯出。`createPdf` 這時還沒被呼叫 */
export class WeeklyPdfPrepareError extends Error {
  /** @param {WeeklyPdfPrepareIssue[]} issues */
  constructor(issues) {
    super(
      `[weekly-pdf] 有 ${issues.length} 處印不出：` +
        issues.map((issue) => `${issue.code} ${issue.at} ${issue.codePoints}`).join('；')
    )
    this.name = 'WeeklyPdfPrepareError'
    this.issues = issues
  }
}

/** 定義的形狀不在審過的範圍：程式錯誤，不是使用者能修的字 */
export class WeeklyPdfSchemaError extends Error {
  /** @param {string[]} problems */
  constructor(problems) {
    super(`[weekly-pdf] 定義的形狀不在審過的範圍：${problems.join('；')}`)
    this.name = 'WeeklyPdfSchemaError'
    this.problems = problems
  }
}

// ---------- schema（R14–R28）：只放行 prepare 與覆蓋 gate 模擬得了的 pdfmake 功能 ----------
const TOP_KEYS = new Set(['content', 'defaultStyle', 'styles'])
const CONTENT_KEYS = /** @type {const} */ (['text', 'columns', 'ul', 'table'])
/** metadata：不是內容，收集器不看；只准在指定的節點、值必須是布林（R18 §3、R19） */
const METADATA = Object.freeze({ weeklyValuationProvenance: 'text', weeklyValuationKpi: 'columns' })
const NODE_KEYS = new Set([
  ...CONTENT_KEYS,
  ...Object.keys(METADATA),
  'style',
  'margin',
  'bold',
  'font',
  'fontSize',
  'color',
  'sup',
  'sub',
  'layout',
])
const DEFAULT_STYLE_KEYS = new Set(['font', 'fontSize'])
/** named style 不准改字型（`font`、`extends`、`italics`）：prepare 只看節點與祖先的 font（R21、R28） */
const STYLE_KEYS = new Set(['fontSize', 'bold', 'margin', 'color'])

/** @param {unknown} value */
const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/**
 * 定義的形狀問題；空陣列＝通過。prepare 的產物也要再過一次，必須是空的（R24、R25）。
 * @param {any} definition
 * @returns {string[]}
 */
export function weeklyPdfSchemaProblems(definition) {
  /** @type {string[]} */
  const problems = []
  if (!isRecord(definition)) return ['top:不是物件']
  for (const key of Object.keys(definition)) if (!TOP_KEYS.has(key)) problems.push(`top:${key}`)
  const defaultStyle = definition.defaultStyle ?? {}
  if (!isRecord(defaultStyle)) problems.push('defaultStyle:不是物件')
  else {
    for (const key of Object.keys(defaultStyle))
      if (!DEFAULT_STYLE_KEYS.has(key)) problems.push(`defaultStyle.${key}`)
    if ('font' in defaultStyle && !Object.hasOwn(WEEKLY_PDF_FAMILY_FACES, defaultStyle.font))
      problems.push('defaultStyle.font:不認得')
  }
  const styles = definition.styles ?? {}
  if (!isRecord(styles)) problems.push('styles:不是物件')
  else {
    for (const [name, style] of Object.entries(styles)) {
      if (!isRecord(style)) {
        problems.push(`styles.${name}:不是物件`)
        continue
      }
      for (const key of Object.keys(style))
        if (!STYLE_KEYS.has(key)) problems.push(`styles.${name}.${key}`)
      // pdfmake 找 style 屬性時跳過 null／undefined 往前找；這裡不模擬，只要出現就必須是布林（R25）
      if ('bold' in style && typeof style.bold !== 'boolean')
        problems.push(`styles.${name}.bold:不是布林`)
    }
  }
  /** @param {any} node @param {string} at */
  const walk = (node, at) => {
    if (typeof node === 'string') return
    if (Array.isArray(node)) {
      node.forEach((child, index) => walk(child, `${at}[${index}]`))
      return
    }
    if (!isRecord(node)) {
      problems.push(`${at}:${node === null ? 'null' : typeof node}`)
      return
    }
    for (const key of Object.keys(node)) if (!NODE_KEYS.has(key)) problems.push(`${at}.${key}`)
    // style 只准 named style 名稱：物件會被 pdfmake 當成直接覆寫，這裡不模擬（R26、R27）
    if ('style' in node) {
      const style = node.style
      const names =
        typeof style === 'string' ||
        (Array.isArray(style) && style.every((x) => typeof x === 'string'))
      if (!names) problems.push(`${at}.style:只准名稱`)
    }
    if ('bold' in node && typeof node.bold !== 'boolean') problems.push(`${at}.bold:不是布林`)
    if ('font' in node && !Object.hasOwn(WEEKLY_PDF_FAMILY_FACES, node.font))
      problems.push(`${at}.font:不認得`)
    // pdfmake 攤平行內陣列時丟掉中間那層的 bold／font／style，所以行內只准一層（R24 A、R25）
    if (Array.isArray(node.text)) {
      node.text.forEach((/** @type {any} */ item, /** @type {number} */ index) => {
        if (typeof item === 'string') return
        if (!isRecord(item) || typeof item.text !== 'string')
          problems.push(`${at}.text[${index}]:巢狀行內`)
        else walk(item, `${at}.text[${index}]`)
      })
    } else if ('text' in node && typeof node.text !== 'string')
      problems.push(`${at}.text:不是字串或陣列`)
    const present = CONTENT_KEYS.filter((key) => key in node)
    if (present.length !== 1) {
      problems.push(`${at}:內容主鍵 ${present.join('+') || '（沒有）'}`)
      return
    }
    const [key] = present
    for (const [meta, kind] of Object.entries(METADATA)) {
      if (!(meta in node)) continue
      if (typeof node[meta] !== 'boolean') problems.push(`${at}.${meta}:不是布林`)
      if (key !== kind) problems.push(`${at}.${meta}:只准在 ${kind} 節點`)
    }
    if (key === 'table') {
      if (!isRecord(node.table)) {
        problems.push(`${at}.table:不是物件`)
        return
      }
      for (const tableKey of Object.keys(node.table))
        if (tableKey !== 'widths' && tableKey !== 'body') problems.push(`${at}.table.${tableKey}`)
      walk(node.table.body, `${at}.table.body`)
    } else if (key !== 'text') walk(node[key], `${at}.${key}`)
  }
  if (!('content' in definition)) problems.push('content:（沒有）')
  else walk(definition.content, 'content')
  return problems
}

/**
 * 依字形覆蓋產生要交給 pdfmake 的定義（不改原定義）。有任何字印不出就丟 `WeeklyPdfPrepareError`，一份都不給。
 * 呼叫前定義要先過 `weeklyPdfSchemaProblems`。
 * @param {any} definition
 * @returns {any}
 */
export function prepareWeeklyPdfDefinition(definition) {
  /** @type {WeeklyPdfPrepareIssue[]} */
  const issues = []
  const defaultFamily = definition.defaultStyle?.font ?? 'Roboto'
  /**
   * 一段字串 → run（相鄰同字型合併）。family：這段實際用的字型；explicit：節點或祖先寫了 font——
   * 明寫的字型缺字就拒絕，不偷換（R20、R21）。對照過的字一樣要查覆蓋（R30 #3：明寫 Roboto 的 `⚡` 換成
   * `〔閃電〕` 之後，Roboto 印不出括號與漢字，照樣拒絕）。
   * @param {string} text @param {string} at @param {string} family @param {boolean} explicit
   * @returns {(string | {text: string, font: string})[]}
   */
  const runs = (text, at, family, explicit) => {
    const context = text.slice(0, 40)
    if (text.includes(SOFT_HYPHEN)) {
      // 軟連字號：pdfmake 換行時才決定要不要印，印出來的字形在思源黑體跟 `-` 是同一個；整段拒絕（R16、R17）
      issues.push({ code: 'SOFT_HYPHEN', at, char: SOFT_HYPHEN, codePoints: 'U+00AD', context })
      return [text]
    }
    /** @type {{text: string, font: string | null}[]} */
    const out = []
    for (const original of weeklyPdfGraphemes(text)) {
      const mapped = mapWeeklyPdfGrapheme(original)
      for (const grapheme of mapped === null ? [original] : weeklyPdfGraphemes(mapped)) {
        /** @type {string | null} */
        let font = null
        const issue = (/** @type {'UNPRINTABLE' | 'MISSING_GLYPH'} */ code) =>
          issues.push({
            code,
            at,
            char: grapheme,
            codePoints: codePointsOf(grapheme),
            ...(mapped === null ? {} : { from: original }),
            context,
          })
        if (isLayoutControl(grapheme)) {
          // 排版控制字不查字形
        } else if (UNPRINTABLE.test(grapheme)) {
          issue('UNPRINTABLE')
        } else if (!weeklyPdfFamilyCovers(family, grapheme)) {
          // fallback 只給「字型來自 defaultStyle、SHS family 不 covers（至少一個字重印不出）、Roboto 兩字重都印得出」的字
          // （R19 §2、R30 §2-2：family 的「能印」是兩字重都能印；不是「SHS 兩字重都缺」才換）
          if (!explicit && family !== 'Roboto' && weeklyPdfFamilyCovers('Roboto', grapheme))
            font = 'Roboto'
          else issue('MISSING_GLYPH')
        }
        const last = out[out.length - 1]
        if (last && last.font === font) last.text += grapheme
        else out.push({ text: grapheme, font })
      }
    }
    return out.map((run) => (run.font ? { text: run.text, font: run.font } : run.text))
  }
  /** @param {(string | {text: string, font: string})[]} list */
  const split = (list) => list.length > 1 || list.some((run) => typeof run !== 'string')
  /**
   * 不用切 run 時的字串：對照過的字（`⚡` → `〔閃電〕`）也在這裡，所以回傳 run 的內容，不是原字串。
   * @param {(string | {text: string, font: string})[]} list
   */
  const whole = (list) => /** @type {string} */ (list[0] ?? '')
  /**
   * 行內（text 的值）攤成一層：行內物件 `{text:'A−', bold:true}` 切 run 時，每段都帶著原物件的樣式，
   * 攤進外層陣列，不產生巢狀（R24 A：pdfmake 攤平巢狀時把 bold 丟掉）。
   * @param {any} value @param {string} at @param {string} family @param {boolean} explicit
   */
  const inline = (value, at, family, explicit) => {
    if (typeof value === 'string') {
      const list = runs(value, at, family, explicit)
      return split(list) ? list : whole(list)
    }
    return value.flatMap((/** @type {any} */ item, /** @type {number} */ index) => {
      if (typeof item === 'string') {
        const list = runs(item, `${at}[${index}]`, family, explicit)
        return split(list) ? list : [whole(list)]
      }
      const list = runs(
        item.text,
        `${at}[${index}].text`,
        item.font ?? family,
        explicit || 'font' in item
      )
      if (!split(list)) return [{ ...item, text: whole(list) }]
      return list.map((run) =>
        typeof run === 'string'
          ? { ...item, text: run }
          : { ...item, text: run.text, font: run.font }
      )
    })
  }
  /**
   * 區塊（content、ul、columns、表格格子）：字串要切 run 時包成 `{text: runs}`。
   * @param {any} value @param {string} at @param {string} family @param {boolean} explicit
   * @returns {any}
   */
  const block = (value, at, family, explicit) => {
    if (typeof value === 'string') {
      const list = runs(value, at, family, explicit)
      return split(list) ? { text: list } : whole(list)
    }
    if (Array.isArray(value))
      return value.map((item, index) => block(item, `${at}[${index}]`, family, explicit))
    if (!isRecord(value)) return value
    const out = { ...value }
    const nodeFamily = value.font ?? family
    const nodeExplicit = explicit || 'font' in value
    const key = CONTENT_KEYS.find((contentKey) => contentKey in value)
    if (key === 'text') out.text = inline(value.text, `${at}.text`, nodeFamily, nodeExplicit)
    else if (key === 'table')
      out.table = {
        ...value.table,
        body: block(value.table.body, `${at}.table.body`, nodeFamily, nodeExplicit),
      }
    else if (key) out[key] = block(value[key], `${at}.${key}`, nodeFamily, nodeExplicit)
    return out
  }
  const prepared = {
    ...definition,
    content: block(definition.content, 'content', defaultFamily, false),
  }
  if (issues.length > 0) throw new WeeklyPdfPrepareError(issues)
  return prepared
}

/**
 * 下載入口用：schema → prepare → 再驗一次產物的 schema。回傳要交給 pdfmake 的定義（呼叫端只給 pdfmake 它的複本）。
 * @param {any} definition
 */
export function prepareWeeklyPdfForDownload(definition) {
  const problems = weeklyPdfSchemaProblems(definition)
  if (problems.length > 0) throw new WeeklyPdfSchemaError(problems)
  const prepared = prepareWeeklyPdfDefinition(definition)
  const preparedProblems = weeklyPdfSchemaProblems(prepared)
  if (preparedProblems.length > 0)
    throw new WeeklyPdfSchemaError(preparedProblems.map((p) => `prepared ${p}`))
  return prepared
}
