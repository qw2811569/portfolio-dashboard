// @vitest-environment node
//
// #1188：真 pdfmake 產 PDF、PDF.js 抽字（每個字帶它實際用的 face），驗 prepare 的產物印出來是對的字、對的字型。
// 這支自己註冊四個字型（測試用）；production 的載入與註冊路徑另在 weeklyPdfDownload.test.js 見證。
//
// 範圍（照實寫，R24、R25、R30）：逐 face 的非空白字元計數相符（canonical＋審過的別名表），不驗字序、格位、空白身分、
// 完整 shaping；同 glyph 的別名抽回先用到的那個碼點。

import pdfMakeModule from 'pdfmake/build/pdfmake.js'
import { describe, expect, it } from 'vitest'
import { PDF_CJK_FONT_FILES, PDF_CJK_FONT_REGISTRY } from '../../src/lib/weeklyPdfBuilder.js'
import {
  WeeklyPdfPrepareError,
  prepareWeeklyPdfDefinition,
  weeklyPdfGraphemes,
  weeklyPdfSchemaProblems,
} from '../../src/lib/weeklyPdfPrepare.js'
import { buildWeeklyPdfDataFromViewModel } from '../../src/lib/weeklyExportAdapters.js'
import {
  buildWeeklyExportViewModel,
  certifyClosePriceResponse,
} from '../../src/lib/weeklyExportViewModel.js'
import {
  FACE_BYTES,
  UNPRINTABLE,
  VFS,
  canon,
  checkItems,
  copy,
  faceDiff,
  fontkitCovers,
  fontkitFace,
  literalFaceCounts,
  noSpace,
  pdfBuffer,
  pdfItems,
  pdfLines,
} from './weeklyPdfTestSupport.js'

const pdfMake = pdfMakeModule.default || pdfMakeModule
const fontVfs = {
  ...VFS,
  [PDF_CJK_FONT_FILES.normal]: FACE_BYTES['SourceHanSansTC-Regular']().toString('base64'),
  [PDF_CJK_FONT_FILES.bold]: FACE_BYTES['SourceHanSansTC-Bold']().toString('base64'),
}
if (typeof pdfMake.addVirtualFileSystem === 'function') pdfMake.addVirtualFileSystem(fontVfs)
pdfMake.vfs = fontVfs
const fonts = {
  ...PDF_CJK_FONT_REGISTRY,
  Roboto: {
    normal: 'Roboto-Regular.ttf',
    bold: 'Roboto-Medium.ttf',
    italics: 'Roboto-Italic.ttf',
    bolditalics: 'Roboto-MediumItalic.ttf',
  },
}
if (typeof pdfMake.addFonts === 'function') pdfMake.addFonts(fonts)
pdfMake.fonts = fonts

/** pdfmake 只拿複本：它會在傳進去的定義上加欄位 */
const render = async (definition) => pdfItems(await pdfBuffer(pdfMake.createPdf(copy(definition))))

const SHS = { font: 'SourceHanSansTC', fontSize: 10 }
const STYLES = { on: { bold: true }, off: { bold: false }, colorOnly: { color: '#666666' } }
const R = 'Roboto-Regular'
const RM = 'Roboto-Medium'
const SR = 'SourceHanSansTC-Regular'
const SB = 'SourceHanSansTC-Bold'

// ---------- 字面 pin（R27 六組＋R28 十個正證）：expected 寫死，不呼叫 prepare／sourceByFace／覆蓋判斷 ----------
const PINS = [
  ['R27-1', SHS, { text: 'A−' }, { [SR]: { A: 1 }, [R]: { '−': 1 } }],
  ['R27-2', SHS, { text: 'A−', bold: true }, { [SB]: { A: 1 }, [RM]: { '−': 1 } }],
  [
    'R27-3',
    SHS,
    { text: ['甲', { text: 'A−', bold: true }] },
    { [SR]: { 甲: 1 }, [SB]: { A: 1 }, [RM]: { '−': 1 } },
  ],
  [
    'R27-4',
    SHS,
    { text: ['甲', { text: '乙−', bold: false }], style: 'on' },
    { [SB]: { 甲: 1 }, [SR]: { 乙: 1 }, [R]: { '−': 1 } },
  ],
  [
    'R27-5',
    SHS,
    { columns: [{ text: '甲−', bold: false }, { text: '乙' }], bold: true },
    { [SR]: { 甲: 1 }, [R]: { '−': 1 }, [SB]: { 乙: 1 } },
  ],
  ['R27-6', SHS, { text: '甲−', style: ['on', 'off'] }, { [SR]: { 甲: 1 }, [R]: { '−': 1 } }],
  ['R28-1', SHS, { text: 'A', font: 'Roboto' }, { [R]: { A: 1 } }],
  ['R28-2', SHS, { text: 'A', font: 'Roboto', bold: true }, { [RM]: { A: 1 } }],
  [
    'R28-3',
    SHS,
    {
      text: [
        { text: 'A', font: 'Roboto' },
        { text: 'B', font: 'SourceHanSansTC', bold: false },
      ],
      style: 'on',
    },
    { [RM]: { A: 1 }, [SR]: { B: 1 } },
  ],
  [
    'R28-4',
    SHS,
    {
      columns: [{ text: 'A' }, { text: 'B', font: 'SourceHanSansTC', bold: false }],
      font: 'Roboto',
      bold: true,
    },
    { [RM]: { A: 1 }, [SR]: { B: 1 } },
  ],
  ['R28-5', SHS, { text: 'A−', style: ['off', 'on'] }, { [SB]: { A: 1 }, [RM]: { '−': 1 } }],
  [
    'R28-6（後面的 style 沒有 bold，要繼續往前找）',
    SHS,
    { text: 'A−', style: ['on', 'colorOnly'] },
    { [SB]: { A: 1 }, [RM]: { '−': 1 } },
  ],
  [
    'R28-7',
    SHS,
    { columns: [{ text: 'A−', style: 'off' }, { text: 'B' }], style: 'on' },
    { [SR]: { A: 1 }, [R]: { '−': 1 }, [SB]: { B: 1 } },
  ],
  [
    'R28-8',
    SHS,
    {
      table: { widths: ['*', '*'], body: [['A−', { text: 'B', bold: false }]] },
      style: 'on',
      layout: 'lightHorizontalLines',
    },
    { [SB]: { A: 1 }, [RM]: { '−': 1 }, [SR]: { B: 1 } },
  ],
  [
    'R28-9',
    SHS,
    { ul: [{ text: 'A−', bold: false }, 'B'], style: 'on' },
    { [SR]: { A: 1 }, [R]: { '−': 1 }, [SB]: { B: 1 } },
  ],
  ['R28-10', { font: 'Roboto' }, { text: 'A', bold: true }, { [RM]: { A: 1 } }],
]

describe('字面 pin：prepare 的產物印在對的 face（R27、R28）', () => {
  it.each(PINS)(
    '%s',
    async (_label, defaultStyle, node, expected) => {
      const original = { defaultStyle: { ...defaultStyle }, styles: STYLES, content: [node] }
      const before = JSON.stringify(original)
      expect(weeklyPdfSchemaProblems(original)).toEqual([])
      const prepared = prepareWeeklyPdfDefinition(original)
      expect(weeklyPdfSchemaProblems(prepared)).toEqual([])
      const items = await render(prepared)
      expect(literalFaceCounts(items)).toEqual(expected)
      expect(checkItems(original, items)).toEqual({ nul: 0, diff: {} })
      expect(JSON.stringify(original)).toBe(before)
    },
    30000
  )
})

// ---------- 真 adapter 的定義（fixture 照 tests/lib/weeklyExportViewModel.test.js） ----------
const instant = Date.parse('2026-09-18T06:00:00Z')
const realDefinition = (eventTitle) =>
  buildWeeklyPdfDataFromViewModel(
    buildWeeklyExportViewModel({
      portfolioName: '測試組合',
      analysisHistory: [
        { date: '2026/09/17', time: '14:00', totalTodayPnl: 75, aiInsight: '歷史分析訊息' },
      ],
      newsEvents: [
        {
          date: '2026/09/17',
          title: eventTitle,
          pred: 'up',
          predReason: '產品',
          status: 'pending',
        },
      ],
      isClosedEvent: (event) => event.status === 'closed',
      strategyBrain: { rules: [{ text: '先看風險' }] },
      brainRuleSummary: (rule) => rule.text,
      holdings: [
        {
          code: '2330',
          name: '台積電',
          type: '股票',
          qty: 7,
          cost: 80,
          price: 999,
          value: 6993,
          pnl: 6433,
          pct: 999,
        },
      ],
      watchlist: [],
      closePrice: certifyClosePriceResponse({
        record: {
          kind: 'response',
          httpStatus: 200,
          body: {
            status: 'resolved',
            asOf: '2026-09-18',
            serverToday: '2026-09-18',
            basis: 'shioaji-raw',
            prices: { 2330: { close: 120 }, 9999: { close: 321 } },
            collectorErrorCount: 0,
            degraded: false,
          },
          fetchedAt: instant,
        },
        now: instant,
      }),
      now: new Date('2026-09-18T06:00:00Z'),
    })
  )

describe('prepare／bypass 成對：同一份真 adapter 定義、同一個檢查（R10、R11、R24、R25）', () => {
  it('事件標題 `跌幅 −5%`：prepare 路印對；直接交給 pdfmake 的 bypass 路印出 NUL', async () => {
    const original = realDefinition('跌幅 −5%')
    expect(weeklyPdfSchemaProblems(original)).toEqual([])
    const prepared = await render(prepareWeeklyPdfDefinition(original))
    expect(checkItems(original, prepared)).toEqual({ nul: 0, diff: {} })
    // bypass 必須真的產出 PDF，紅的原因是斷言，不是產 PDF 失敗
    const bypass = await render(original)
    expect(bypass.length).toBeGreaterThan(0)
    expect(checkItems(original, bypass)).toEqual({
      nul: 2,
      diff: { [SR]: ['"\\u0000"+2'], [R]: ['"−"-2'] },
    })
  }, 30000)
})

/**
 * 「看不見的字」用執行環境的 Unicode 屬性表判斷，所以跟 Node／瀏覽器的 Unicode 版本有關。U+20C1（沙烏地里亞爾符號）
 * 在 Unicode 17 才指派：Node 20（CI，Unicode 16）的 `\p{Cn}` 說它未指派 → prepare 拒絕；Node 24（Unicode 17）
 * 說已指派 → 走 Roboto（#1188 R33 F1）。矩陣只放所有支援版本都一致的點，這一個另外斷言「跟執行環境一致」。
 */
const RUNTIME_UNICODE_DEPENDENT = [0x20c1]

describe('fallback 矩陣：Roboto 兩字重都能印、SHS 不是兩字重都能印的碼點（R21、R30 #6、R33 F1）', () => {
  // 集合用 fontkit 直接讀字型檔算，不用 production 的覆蓋表
  const cps = [...new Set(fontkitFace(R).characterSet)]
    .filter((cp) => {
      const ch = String.fromCodePoint(cp)
      return (
        fontkitCovers('Roboto', ch) &&
        !fontkitCovers('SourceHanSansTC', ch) &&
        !UNPRINTABLE.test(ch) &&
        !RUNTIME_UNICODE_DEPENDENT.includes(cp)
      )
    })
    .sort((a, b) => a - b)

  it('集合大小是 583（Node 20／Unicode 16 與 Node 24／Unicode 17 都一樣）', () => {
    expect(cps).toHaveLength(583)
  })

  it('U+20C1：Roboto 兩字重有字形、SHS 沒有；prepare 跟執行環境的 Unicode 版本一致（16 拒絕、17 起走 Roboto）', async () => {
    const ch = '\u20C1'
    expect(fontkitCovers('Roboto', ch)).toBe(true)
    expect(fontkitCovers('SourceHanSansTC', ch)).toBe(false)
    const unicode = Number.parseFloat(process.versions.unicode)
    // 可反證：分類必須跟這個 Node 自報的 Unicode 版本對得上，不是「哪邊都算對」
    expect(/\p{Cn}/u.test(ch)).toBe(unicode < 17)
    const original = { defaultStyle: { ...SHS }, content: [`a${ch}`] }
    if (unicode < 17) {
      expect(() => prepareWeeklyPdfDefinition(original)).toThrow(WeeklyPdfPrepareError)
      try {
        prepareWeeklyPdfDefinition(original)
      } catch (error) {
        expect(error.issues).toEqual([
          {
            code: 'UNPRINTABLE',
            at: 'content[0]',
            char: ch,
            codePoints: 'U+20C1',
            context: `a${ch}`,
          },
        ])
      }
    } else {
      const prepared = prepareWeeklyPdfDefinition(original)
      expect(prepared.content).toEqual([{ text: ['a', { text: ch, font: 'Roboto' }] }])
      const items = await render(prepared)
      expect(literalFaceCounts(items)).toEqual({ [SR]: { a: 1 }, [R]: { [ch]: 1 } })
    }
  }, 30000)

  it.each([
    ['regular', false],
    ['bold', true],
  ])(
    '%s：預設 SHS 的一列一個碼點，prepare 每列都切出 Roboto run，PDF 逐列抽回同一個字、印在 Roboto',
    async (_label, bold) => {
      const original = {
        defaultStyle: { ...SHS },
        content: cps.map((cp, index) => ({ text: `${index}:${String.fromCodePoint(cp)}`, bold })),
      }
      const prepared = prepareWeeklyPdfDefinition(original)
      expect(JSON.stringify(prepared).split('"font":"Roboto"').length - 1).toBe(583)
      const items = await render(prepared)
      const got = new Map(
        pdfLines(items).map((line) => {
          const match = /^(\d+):(.*)$/su.exec(line)
          return match ? [Number(match[1]), match[2]] : [-1, line]
        })
      )
      expect(got.size).toBe(583)
      // 空白類（9 個）被 noSpace 洗掉，這裡相等不證明它們的身分；它們的證據只有 advanceWidth > 0（產生器）
      const mismatched = cps.filter(
        (cp, index) =>
          noSpace(canon(String.fromCodePoint(cp))) !== noSpace(canon(got.get(index) ?? 'MISSING'))
      )
      expect(mismatched).toEqual([])
      expect(checkItems(original, items)).toEqual({ nul: 0, diff: {} })
    },
    60000
  )
})

describe('同 glyph 別名：抽字回傳先用到的那個碼點（R22–R25）', () => {
  // SHS 可印的六組（`-／‑` 由真 adapter 見證；兩組空白不當抽字身分證據；U+00AD 在 prepare 就拒絕）
  const SHS_GROUPS = [
    ['·', '•', '‧'],
    ['‒', '–'],
    ['‵', '｀'],
    ['〜', '～'],
    ['\u5140', '\uFA0C'],
    ['\u55C0', '\uFA0D'],
  ]
  const ROBOTO_GROUPS = [
    ['Δ', '∆'],
    ['\u03A9', '\u2126'],
  ]
  const cases = [
    ...SHS_GROUPS.map((group) => ['SourceHanSansTC', group]),
    ...ROBOTO_GROUPS.map((group) => ['Roboto', group]),
  ]

  it.each(cases)(
    '%s %j：正序、反序各一份，兩個字重；抽回的字都是第一個用到的，別名表算過後計數相符',
    async (family, group) => {
      // 防空轉：組內每個字是不同的碼點（相容字被編輯器正規化成本字，這格就什麼都沒驗）
      expect(new Set(group.map((ch) => ch.codePointAt(0))).size).toBe(group.length)
      for (const bold of [false, true]) {
        for (const order of [group, [...group].reverse()]) {
          const original = {
            defaultStyle: { font: family, fontSize: 10 },
            content: [{ text: order.join(''), bold }],
          }
          const buffer = await pdfBuffer(
            pdfMake.createPdf(copy(prepareWeeklyPdfDefinition(original)))
          )
          // 原字抽取（PDF.js 不正規化）才看得到 ToUnicode 記的是哪個碼點：預設抽取會把 U+2126 正規化成 U+03A9
          const raw = await pdfItems(buffer, { disableNormalization: true })
          expect(noSpace(raw.map((item) => item.str).join(''))).toBe(order[0].repeat(order.length))
          expect(checkItems(original, await pdfItems(buffer))).toEqual({ nul: 0, diff: {} })
        }
      }
    },
    30000
  )
})

describe('ligature（R19）', () => {
  it.each(['ﬁ', 'ﬂ', 'ﬃ', 'ﬄ'])(
    '%s：SHS 缺、Roboto 兩字重有 → Roboto run，兩個字重都抽回分解形',
    async (ligature) => {
      for (const bold of [false, true]) {
        const original = { defaultStyle: { ...SHS }, content: [{ text: `${ligature}ow`, bold }] }
        const items = await render(prepareWeeklyPdfDefinition(original))
        expect(noSpace(items.map((item) => item.str).join(''))).toBe(
          `${ligature.normalize('NFKD')}ow`
        )
        expect(checkItems(original, items)).toEqual({ nul: 0, diff: {} })
      }
    },
    30000
  )

  it.each(['ﬀ', 'ﬅ', 'ﬆ'])('%s：兩個字型都印不出 → prepare 拒絕', (ligature) => {
    expect(() =>
      prepareWeeklyPdfDefinition({ defaultStyle: { ...SHS }, content: [ligature] })
    ).toThrow(WeeklyPdfPrepareError)
  })
})

// 對照表的期望值寫死在這裡，不呼叫 production 的對照、prepare 或覆蓋判斷算 expected（R30 #2、R33 F2）
const SYMBOL_PINS = [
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
].flatMap(([symbol, want]) =>
  ['', '\uFE0F', '\uFE0E'].map((selector) => [`${symbol}${selector}`, want])
)
const KEYCAP_PINS = [...'0123456789#*'].flatMap((base) =>
  ['', '\uFE0F'].map((selector) => [`${base}${selector}\u20E3`, base])
)
const charCounts = (text) => {
  const out = {}
  for (const ch of noSpace(text)) out[ch] = (out[ch] ?? 0) + 1
  return out
}

describe('對照表：prepare 與真 PDF 的確切字串（63＋24 種，R30 #2、R33 F2）', () => {
  const cases = [...SYMBOL_PINS, ...KEYCAP_PINS]

  it('共 87 種：prepare 的產物逐列等於寫死的替代文字', () => {
    expect(cases).toHaveLength(87)
    const prepared = prepareWeeklyPdfDefinition({
      defaultStyle: { ...SHS },
      content: cases.map(([source]) => source),
    })
    expect(prepared.content).toEqual(cases.map(([, want]) => want))
  })

  it.each([
    ['regular', false],
    ['bold', true],
  ])(
    '%s：真 PDF 逐列抽回寫死的替代文字，全在 SHS 那個字重',
    async (_label, bold) => {
      const original = {
        defaultStyle: { ...SHS },
        content: cases.map(([source], index) => ({ text: `${index}:${source}`, bold })),
      }
      const items = await render(prepareWeeklyPdfDefinition(original))
      const expected = cases.map(([, want], index) => `${index}:${want}`)
      expect(pdfLines(items).map(noSpace)).toEqual(expected.map(noSpace))
      expect(literalFaceCounts(items)).toEqual({ [bold ? SB : SR]: charCounts(expected.join('')) })
      expect(checkItems(original, items)).toEqual({ nul: 0, diff: {} })
    },
    30000
  )

  it('明寫 Roboto：`💲100 ₿` 兩個字重都印成 `$100 BTC`，在 Roboto；`⚡` 印不出 → 拒絕（R30 #3）', async () => {
    const original = {
      defaultStyle: { ...SHS },
      content: [
        { text: '💲100 ₿', font: 'Roboto' },
        { text: '💲100 ₿', font: 'Roboto', bold: true },
      ],
    }
    const items = await render(prepareWeeklyPdfDefinition(original))
    const counts = { $: 1, 1: 1, 0: 2, B: 1, T: 1, C: 1 }
    expect(literalFaceCounts(items)).toEqual({ [R]: counts, [RM]: counts })
    expect(() =>
      prepareWeeklyPdfDefinition({
        defaultStyle: { ...SHS },
        content: [{ text: '⚡', font: 'Roboto' }],
      })
    ).toThrow(WeeklyPdfPrepareError)
  }, 30000)
})

describe('真 PDF 的誤換負證：印出來的字被換掉，同一個檢查要紅（R26、R28、R33 F4）', () => {
  // 真的產出一份「印成別的字」的 PDF，拿原始定義當 expected 比；不是餵假的抽字結果
  it.each([
    ['Roboto `·` 印成 `•`', { font: 'Roboto', fontSize: 10 }, '·', '•'],
    ['Roboto `−` 印成 `-`', { font: 'Roboto', fontSize: 10 }, '−', '-'],
    ['SHS `①` 印成 `1`', SHS, '①', '1'],
    ['SHS `㊣` 印成 `正`', SHS, '㊣', '正'],
    ['SHS `㎏` 印成 `kg`', SHS, '㎏', 'kg'],
    ['SHS `Ａ` 印成 `A`', SHS, 'Ａ', 'A'],
  ])(
    '%s',
    async (_label, defaultStyle, source, printed) => {
      const original = { defaultStyle: { ...defaultStyle }, content: [source] }
      const items = await render(prepareWeeklyPdfDefinition({ ...original, content: [printed] }))
      expect(noSpace(items.map((item) => item.str).join(''))).toBe(printed)
      expect(checkItems(original, items).diff).not.toEqual({})
    },
    30000
  )

  it.each([
    ["['on','off'] 卻印成粗體", ['on', 'off'], ['off', 'on']],
    ["['off','on'] 卻印成細體", ['off', 'on'], ['on', 'off']],
  ])(
    '字重反印：%s',
    async (_label, style, printedStyle) => {
      const node = (s) => ({ text: '甲−', style: s })
      const original = { defaultStyle: { ...SHS }, styles: STYLES, content: [node(style)] }
      const printed = { ...original, content: [node(printedStyle)] }
      const items = await render(prepareWeeklyPdfDefinition(printed))
      expect(checkItems(original, items).diff).not.toEqual({})
      // 對照：照原本的 style 印就相符（不是檢查器永遠紅）
      expect(checkItems(original, await render(prepareWeeklyPdfDefinition(original)))).toEqual({
        nul: 0,
        diff: {},
      })
    },
    30000
  )
})

// ---------- (a) 固定 fixture 輔助 oracle（R15、R17、R19；R20 接受為窄的字形 oracle）----------
// 前提：單欄 `['*']`、10pt、預設 padding、格子只准 text／font；Roboto run 只准給 SHS 缺字、Roboto 有字的字。
// 前提不成立時不比對，回報是哪個前提壞了——這些是 oracle 的前提，不是 production 拒絕這些版面（R33 F4）。
const FIXTURE_STYLE = { font: 'SourceHanSansTC', fontSize: 10 }
const fixture = (cells) => ({
  defaultStyle: { ...FIXTURE_STYLE },
  content: [{ table: { widths: ['*'], body: cells.map((cell) => [cell]) } }],
})
const RUN = (text) => ({ text, font: 'Roboto' })
function fixtureProblems(definition) {
  const problems = []
  const keys = (object) =>
    Object.keys(object ?? {})
      .sort()
      .join(',')
  if (keys(definition) !== 'content,defaultStyle') problems.push(`top:${keys(definition)}`)
  const style = definition.defaultStyle
  if (
    keys(style) !== 'font,fontSize' ||
    style.font !== FIXTURE_STYLE.font ||
    style.fontSize !== FIXTURE_STYLE.fontSize
  )
    problems.push(`defaultStyle:${JSON.stringify(style)}`)
  if (!Array.isArray(definition.content) || definition.content.length !== 1)
    return [...problems, 'content:不是單一節點']
  const node = definition.content[0]
  if (keys(node) !== 'table') problems.push(`content[0]:${keys(node)}`)
  const table = node.table ?? {}
  if (keys(table) !== 'body,widths') problems.push(`table:${keys(table)}`)
  if (JSON.stringify(table.widths) !== '["*"]')
    problems.push(`widths:${JSON.stringify(table.widths)}`)
  const cell = (value, at, family) => {
    if (typeof value === 'string') {
      for (const grapheme of weeklyPdfGraphemes(value)) {
        if (/^[\t\n\r]+$/u.test(grapheme)) continue
        if (UNPRINTABLE.test(grapheme)) {
          problems.push(`${at}:看不見的字 ${JSON.stringify(grapheme)}`)
          continue
        }
        if (family === 'SourceHanSansTC' && !fontkitCovers('SourceHanSansTC', grapheme))
          problems.push(`${at}:SourceHanSansTC 缺 ${JSON.stringify(grapheme)}，要用 Roboto`)
        if (
          family === 'Roboto' &&
          (fontkitCovers('SourceHanSansTC', grapheme) || !fontkitCovers('Roboto', grapheme))
        )
          problems.push(
            `${at}:Roboto 只准給 SourceHanSansTC 缺字、Roboto 有字的字（${JSON.stringify(grapheme)}）`
          )
      }
      return
    }
    if (Array.isArray(value)) {
      value.forEach((item, index) => cell(item, `${at}[${index}]`, family))
      return
    }
    if (!value || typeof value !== 'object') {
      problems.push(`${at}:${typeof value}`)
      return
    }
    for (const key of Object.keys(value))
      if (key !== 'text' && key !== 'font') problems.push(`${at}.${key}`)
    if ('font' in value && value.font !== 'Roboto') problems.push(`${at}.font:${value.font}`)
    cell(value.text, `${at}.text`, value.font ?? family)
  }
  ;(Array.isArray(table.body) ? table.body : []).forEach((row, index) => {
    if (!Array.isArray(row) || row.length !== 1) problems.push(`body[${index}]:不是單欄`)
    else cell(row[0], `body[${index}][0]`, 'SourceHanSansTC')
  })
  return problems
}
/** 前提成立才比：依行序排出的陣列（去空白）必須完全相等；不相等回 actual／want */
async function oracleA(definition, expected) {
  const problems = fixtureProblems(definition)
  if (problems.length) return { fixture: problems }
  const actual = pdfLines(await render(definition)).map(noSpace)
  const want = expected.map(noSpace)
  return actual.length === want.length && actual.every((line, index) => line === want[index])
    ? null
    : { actual, want }
}

describe('(a) 固定 fixture 輔助 oracle（R33 F4 升格）', () => {
  it('前提成立、逐行相等：−5%、₹100、$100、〔閃電〕法說追蹤', async () => {
    expect(
      await oracleA(
        fixture([
          { text: [RUN('−'), '5%'] },
          { text: [RUN('₹'), '100'] },
          '$100',
          '〔閃電〕法說追蹤',
        ]),
        ['−5%', '₹100', '$100', '〔閃電〕法說追蹤']
      )
    ).toBeNull()
  }, 30000)

  it('前提成立、但期望倒序 → 不相等（oracle 會比順序）', async () => {
    expect(await oracleA(fixture(['甲', '乙']), ['乙', '甲'])).toMatchObject({
      actual: ['甲', '乙'],
    })
  }, 30000)

  it('前提成立、但一格折成兩行 → 行數不符', async () => {
    const long = '台積電'.repeat(80)
    const result = await oracleA(fixture([long]), [long])
    expect(result?.actual.length).toBeGreaterThan(1)
  }, 30000)

  it.each([
    [
      '11pt',
      { ...fixture(['甲']), defaultStyle: { ...FIXTURE_STYLE, fontSize: 11 } },
      'defaultStyle:',
    ],
    [
      '固定寬 [100]',
      { ...fixture(['甲']), content: [{ table: { widths: [100], body: [['甲']] } }] },
      'widths:[100]',
    ],
    ['上標（sup）', fixture([{ text: '甲', sup: true }]), 'body[0][0].sup'],
    [
      'margin（會讓字重疊）',
      fixture([{ text: '甲', margin: [0, -10, 0, 0] }]),
      'body[0][0].margin',
    ],
    [
      '雙欄',
      { ...fixture([]), content: [{ table: { widths: ['*'], body: [['甲', '乙']] } }] },
      'body[0]:不是單欄',
    ],
    ['已覆蓋的 ABCD 偷用 Roboto', fixture([{ text: ['甲', RUN('ABCD'), '乙'] }]), 'Roboto 只准給'],
    ['預設 SHS 直接寫 `−`', fixture(['−5%']), 'SourceHanSansTC 缺 "−"'],
  ])('前提不成立：%s → 不比對，回報前提', async (_label, definition, problem) => {
    const result = await oracleA(definition, ['甲'])
    expect(result?.fixture?.join('\n')).toContain(problem)
  })
})

describe('檢查器本身要分得出錯（不產 PDF，餵假的抽字結果）', () => {
  const item = (face, str) => ({ face, str, page: 1, x: 0, y: 0 })

  it.each([
    ['Roboto `·` 抽成 `•`', { font: 'Roboto' }, '·', R, '•'],
    ['Roboto `−` 抽成 `-`', { font: 'Roboto' }, '−', R, '-'],
    ['SHS `①` 抽成 `1`', SHS, '①', SR, '1'],
    ['SHS `㊣` 抽成 `正`', SHS, '㊣', SR, '正'],
    ['SHS `㎏` 抽成 `kg`', SHS, '㎏', SR, 'kg'],
    ['SHS `Ａ` 抽成 `A`', SHS, 'Ａ', SR, 'A'],
  ])('誤換要紅：%s', (_label, defaultStyle, source, face, extracted) => {
    const diff = faceDiff({ defaultStyle, content: [source] }, [item(face, extracted)])
    expect(diff).not.toEqual({})
  })

  it.each([
    ['SHS `·` 抽成 `•`（同一個 glyph）', '·', '•'],
    ['SHS `-` 抽成 `‑`（同一個 glyph）', '-', '‑'],
  ])('刻意判等價：%s', (_label, source, extracted) => {
    expect(faceDiff({ defaultStyle: SHS, content: [source] }, [item(SR, extracted)])).toEqual({})
  })

  it.each([
    ["['on','off'] 印成粗體", ['on', 'off'], [item(SB, '甲'), item(RM, '−')]],
    ["['off','on'] 印成細體", ['off', 'on'], [item(SR, '甲'), item(R, '−')]],
  ])('字重反印要紅：%s', (_label, style, items) => {
    const definition = { defaultStyle: SHS, styles: STYLES, content: [{ text: '甲−', style }] }
    expect(faceDiff(definition, items)).not.toEqual({})
  })

  it('不認得的 face → 不認得的字型', () => {
    expect(faceDiff({ defaultStyle: SHS, content: ['A'] }, [item('Helvetica', 'A')])).toEqual({
      Helvetica: ['不認得的字型'],
      [SR]: ['"A"-1'],
    })
  })

  it('已知盲點（照實寫，不算通過）：字序對調看不出來', () => {
    expect(
      faceDiff({ defaultStyle: SHS, content: ['台積電漲5跌9'] }, [item(SR, '台積電漲9跌5')])
    ).toEqual({})
  })
})
