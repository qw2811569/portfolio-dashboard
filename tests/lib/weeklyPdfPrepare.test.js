// @vitest-environment node
//
// #1188：交給 pdfmake 之前的 schema 與 prepare。這支不產 PDF，只驗「換成什麼、拒絕什麼、錯誤怎麼寫」；
// 每個期望值都寫死，不呼叫 production 函式算 expected（R30 #2）。真 PDF 的見證在
// weeklyPdfRender.test.js 與 weeklyPdfDownload.test.js。

import { describe, expect, it } from 'vitest'
import { PDF_CJK_FONT_FAMILY } from '../../src/lib/weeklyPdfBuilder.js'
import {
  WEEKLY_PDF_FAMILY_FACES,
  WeeklyPdfPrepareError,
  WeeklyPdfSchemaError,
  mapWeeklyPdfSymbols,
  prepareWeeklyPdfDefinition,
  prepareWeeklyPdfForDownload,
  weeklyPdfFamilyCovers,
  weeklyPdfGraphemes,
  weeklyPdfSchemaProblems,
} from '../../src/lib/weeklyPdfPrepare.js'
import { fontkitPrints } from './weeklyPdfTestSupport.js'

const SHS = { font: 'SourceHanSansTC', fontSize: 10 }
const doc = (content, extra = {}) => ({ defaultStyle: { ...SHS }, content, ...extra })
const STYLES = { on: { bold: true }, off: { bold: false }, colorOnly: { color: '#666666' } }

/** prepare 丟出的錯誤（沒丟就讓測試紅） */
function issuesOf(definition) {
  try {
    prepareWeeklyPdfDefinition(definition)
  } catch (error) {
    expect(error).toBeInstanceOf(WeeklyPdfPrepareError)
    return error.issues
  }
  throw new Error('prepare 應該拒絕，卻通過了')
}

const deepFreeze = (value) => {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze)
    Object.freeze(value)
  }
  return value
}

describe('family 名稱與 production 一致', () => {
  it('SHS family 名稱就是 builder 註冊的那個；Roboto 兩字重是 pdfmake 內建的 Regular／Medium', () => {
    expect(Object.keys(WEEKLY_PDF_FAMILY_FACES)).toEqual([PDF_CJK_FONT_FAMILY, 'Roboto'])
    expect(WEEKLY_PDF_FAMILY_FACES.SourceHanSansTC).toEqual([
      'SourceHanSansTC-Regular',
      'SourceHanSansTC-Bold',
    ])
    expect(WEEKLY_PDF_FAMILY_FACES.Roboto).toEqual(['Roboto-Regular', 'Roboto-Medium'])
  })
})

describe('符號對照表（R7、R9、R11；每條確切字串）', () => {
  // 期望值逐條寫死：看到什麼、少了什麼見 weeklyPdfPrepare.js 的 SYMBOL_TEXT 註解
  const TABLE = [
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
  ]

  it.each(TABLE)('%s → %s（本字、加 U+FE0F、加 U+FE0E 三種寫法都一樣）', (symbol, text) => {
    for (const selector of ['', '️', '︎']) {
      const grapheme = `${symbol}${selector}`
      expect(weeklyPdfGraphemes(grapheme)).toHaveLength(1)
      expect(mapWeeklyPdfSymbols(`前${grapheme}後`)).toBe(`前${text}後`)
    }
  })

  it('表剛好 21 個原字 × 3 種寫法 = 63 條（R30 #4）', () => {
    expect(TABLE).toHaveLength(21)
    const mapped = TABLE.flatMap(([symbol]) =>
      ['', '️', '︎'].map((selector) => mapWeeklyPdfSymbols(`${symbol}${selector}`))
    )
    expect(mapped.filter((text, index) => text !== TABLE[Math.floor(index / 3)][0])).toHaveLength(
      63
    )
  })

  it.each([
    ['勾／叉', '✅', '❌'],
    ['上升／下降', '📈', '📉'],
    ['紅／綠', '🔴', '🟢'],
    ['上三角／下三角', '🔺', '🔻'],
  ])('相反的配對換出來的字不同：%s', (_label, a, b) => {
    expect(mapWeeklyPdfSymbols(a)).not.toBe(mapWeeklyPdfSymbols(b))
  })

  it('seed 的 `⚡法說追蹤` → `〔閃電〕法說追蹤`', () => {
    expect(mapWeeklyPdfSymbols('⚡法說追蹤')).toBe('〔閃電〕法說追蹤')
  })

  it('`💲100`／`₿` → `$100`／`BTC`', () => {
    expect(mapWeeklyPdfSymbols('💲100 ₿')).toBe('$100 BTC')
  })

  it('每個替代文字的每個碼點，SHS Regular 與 Bold 都印得出來（fontkit 直接讀字型；R9 §3）', () => {
    const replacements = [...new Set(TABLE.map(([, text]) => text))].join('')
    const missing = [...replacements].filter(
      (ch) =>
        !fontkitPrints('SourceHanSansTC-Regular', ch.codePointAt(0)) ||
        !fontkitPrints('SourceHanSansTC-Bold', ch.codePointAt(0))
    )
    expect(missing).toEqual([])
  })

  it('keycap：12 個底字 × 有無 U+FE0F 退成底字（24 型）；不加 FE0E 寫法', () => {
    for (const base of '0123456789#*') {
      expect(mapWeeklyPdfSymbols(`${base}⃣`)).toBe(base)
      expect(mapWeeklyPdfSymbols(`${base}️⃣`)).toBe(base)
      expect(mapWeeklyPdfSymbols(`${base}︎⃣`)).toBe(`${base}︎⃣`)
    }
  })

  it.each([
    ['©️（有字形的底字＋FE0F，不在表）', '©️'],
    ['−️', '−️'],
    ['A️', 'A️'],
    ['⚡️️（兩個 selector）', '⚡️️'],
    ['⚡⃠', '⚡⃠'],
    ['⚡‍💻', '⚡‍\u{1F4BB}'],
    ['1︎⃣（FE0E keycap）', '1︎⃣'],
  ])('表外寫法不切掉一部分再查（%s）→ 原樣留給覆蓋 gate，被拒絕', (_label, text) => {
    expect(mapWeeklyPdfSymbols(text)).toBe(text)
    expect(issuesOf(doc([text])).length).toBeGreaterThan(0)
  })
})

describe('schema：只放行 prepare 模擬得了的形狀', () => {
  it('真週報用到的形狀通過', () => {
    expect(
      weeklyPdfSchemaProblems(
        doc(
          [
            { text: '標題', style: 'title' },
            { text: ['甲', { text: '乙', bold: true }], style: ['muted'] },
            { text: '來源', weeklyValuationProvenance: true },
            { columns: [{ text: 'A' }, 'B'], weeklyValuationKpi: true },
            { ul: ['一', { text: '二', margin: [0, 1, 0, 0] }] },
            {
              table: { widths: ['*', 60], body: [['A', { text: 'B', color: '#666666' }]] },
              layout: 'lightHorizontalLines',
            },
          ],
          {
            styles: {
              title: { fontSize: 18, bold: true },
              muted: { color: '#666666', fontSize: 9 },
            },
          }
        )
      )
    ).toEqual([])
  })

  // R28 §4 的十個早拒：style 不准是物件、named style 不准改字型或斜體
  it.each([
    ['style 物件改 bold', doc([{ text: 'A', style: { bold: true } }]), 'content[0].style:只准名稱'],
    [
      'style 陣列含物件',
      doc([{ text: 'A', style: ['on', { bold: true }] }], { styles: STYLES }),
      'content[0].style:只准名稱',
    ],
    [
      'style 物件改 font（Roboto）',
      doc([{ text: 'A', style: { font: 'Roboto' } }]),
      'content[0].style:只准名稱',
    ],
    [
      'style 物件明寫 font（SHS）',
      doc([{ text: '−', style: { font: 'SourceHanSansTC' } }]),
      'content[0].style:只准名稱',
    ],
    [
      'inline 的 style 物件',
      doc([{ text: ['A', { text: 'B', style: { bold: true } }] }]),
      'content[0].text[1].style:只准名稱',
    ],
    [
      '祖先的 style 物件',
      doc([{ columns: [{ text: 'A' }], style: { bold: true } }]),
      'content[0].style:只准名稱',
    ],
    ['named style 改 font', doc(['A'], { styles: { f: { font: 'Roboto' } } }), 'styles.f.font'],
    [
      'named style 的 extends',
      doc(['A'], { styles: { e: { extends: 'on' } } }),
      'styles.e.extends',
    ],
    ['節點 italics', doc([{ text: 'A', italics: true }]), 'content[0].italics'],
    [
      'named style 的 italics',
      doc(['A'], { styles: { i: { italics: true } } }),
      'styles.i.italics',
    ],
  ])('%s → 拒絕', (_label, definition, problem) => {
    expect(weeklyPdfSchemaProblems(definition)).toContain(problem)
  })

  it.each([
    ['頂層 background', { ...doc(['A']), background: 'x' }, 'top:background'],
    ['頂層 header', { ...doc(['A']), header: 'x' }, 'top:header'],
    ['pageMargins', { ...doc(['A']), pageMargins: [10, 10] }, 'top:pageMargins'],
    [
      'defaultStyle.lineHeight',
      { defaultStyle: { ...SHS, lineHeight: 2 }, content: ['A'] },
      'defaultStyle.lineHeight',
    ],
    [
      'defaultStyle 不認得的字型',
      { defaultStyle: { font: 'Helvetica' }, content: ['A'] },
      'defaultStyle.font:不認得',
    ],
    ['節點不認得的字型', doc([{ text: 'A', font: 'Helvetica' }]), 'content[0].font:不認得'],
    ['ol', doc([{ ol: ['A'] }]), 'content[0].ol'],
    ['image', doc([{ image: 'x' }]), 'content[0].image'],
    ['兩個內容主鍵', doc([{ text: 'A', columns: ['B'] }]), 'content[0]:內容主鍵 text+columns'],
    ['沒有內容主鍵', doc([{ margin: [0, 0, 0, 0] }]), 'content[0]:內容主鍵 （沒有）'],
    ['bold 不是布林（null）', doc([{ text: 'A', bold: null }]), 'content[0].bold:不是布林'],
    [
      'named style 的 bold 不是布林',
      doc(['A'], { styles: { b: { bold: 'yes' } } }),
      'styles.b.bold:不是布林',
    ],
    ['巢狀行內', doc([{ text: ['A', { text: ['B'] }] }]), 'content[0].text[1]:巢狀行內'],
    ['text 不是字串或陣列', doc([{ text: 3 }]), 'content[0].text:不是字串或陣列'],
    [
      'metadata 不是布林',
      doc([{ text: 'A', weeklyValuationProvenance: 'yes' }]),
      'content[0].weeklyValuationProvenance:不是布林',
    ],
    [
      'metadata 放錯節點',
      doc([{ columns: ['A'], weeklyValuationProvenance: true }]),
      'content[0].weeklyValuationProvenance:只准在 text 節點',
    ],
    [
      'table 多出 headerRows',
      doc([{ table: { widths: ['*'], body: [['A']], headerRows: 1 } }]),
      'content[0].table.headerRows',
    ],
    ['節點是數字', doc([3]), 'content[0]:number'],
  ])('%s → 拒絕', (_label, definition, problem) => {
    expect(weeklyPdfSchemaProblems(definition)).toContain(problem)
  })

  it('下載入口：schema 有問題就丟 WeeklyPdfSchemaError，不進 prepare', () => {
    expect(() => prepareWeeklyPdfForDownload(doc([{ text: 'A', italics: true }]))).toThrow(
      WeeklyPdfSchemaError
    )
  })
})

describe('prepare：逐字依字形覆蓋切 run', () => {
  it('`−` 走 Roboto run、其餘照原字型；行內樣式攤平帶過去，不產生巢狀（R24 A）', () => {
    const prepared = prepareWeeklyPdfDefinition(
      doc([{ text: '跌幅 −5%' }, { text: ['甲', { text: 'A−', bold: true }] }, '乙−丙'])
    )
    expect(prepared.content).toEqual([
      { text: ['跌幅 ', { text: '−', font: 'Roboto' }, '5%'] },
      { text: ['甲', { text: 'A', bold: true }, { text: '−', bold: true, font: 'Roboto' }] },
      { text: ['乙', { text: '−', font: 'Roboto' }, '丙'] },
    ])
    expect(weeklyPdfSchemaProblems(prepared)).toEqual([])
  })

  it('對照表先換、再查覆蓋：`⚡法說 1️⃣` → `〔閃電〕法說 1`', () => {
    expect(prepareWeeklyPdfDefinition(doc(['⚡法說 1️⃣'])).content).toEqual(['〔閃電〕法說 1'])
  })

  it('表格、ul、columns 的格子都處理', () => {
    const prepared = prepareWeeklyPdfDefinition(
      doc([
        { table: { widths: ['*'], body: [['−1']] } },
        { ul: ['A−'] },
        { columns: [{ text: '−' }] },
      ])
    )
    expect(prepared.content).toEqual([
      { table: { widths: ['*'], body: [[{ text: [{ text: '−', font: 'Roboto' }, '1'] }]] } },
      { ul: [{ text: ['A', { text: '−', font: 'Roboto' }] }] },
      { columns: [{ text: [{ text: '−', font: 'Roboto' }] }] },
    ])
  })

  it.each([
    ['ﬁ', 'Roboto'],
    ['ﬂ', 'Roboto'],
    ['ﬃ', 'Roboto'],
    ['ﬄ', 'Roboto'],
    [' （thin space）', 'Roboto'],
    ['₹', 'Roboto'],
    ['™', 'Roboto'],
  ])('預設 SHS 缺、Roboto 有：%s → Roboto run', (label) => {
    const ch = [...label][0]
    expect(prepareWeeklyPdfDefinition(doc([`a${ch}b`])).content).toEqual([
      { text: ['a', { text: ch, font: 'Roboto' }, 'b'] },
    ])
  })

  it('U+202F（narrow no-break space）兩個字型都沒有 → MISSING_GLYPH（R20、R21）', () => {
    expect(issuesOf(doc(['a\u202Fb']))).toMatchObject([
      { code: 'MISSING_GLYPH', codePoints: 'U+202F' },
    ])
  })

  it('U+3000、U+0020 SHS 有，原樣；TAB／LF／CR 不查字形', () => {
    const text = 'a　b c\td\ne\r\nf'
    expect(prepareWeeklyPdfDefinition(doc([text])).content).toEqual([text])
  })

  it('一個 grapheme 不拆到兩個字型：`−́`（U+2212＋U+0301）整個用 Roboto（R9 §2.5）', () => {
    expect(prepareWeeklyPdfDefinition(doc(['a−́'])).content).toEqual([
      { text: ['a', { text: '−́', font: 'Roboto' }] },
    ])
  })

  it('明寫 Roboto 的對照結果：`💲100`、`₿` 印得出來；`⚡` 換成 `〔閃電〕` 後 Roboto 印不出（R30 #3）', () => {
    const ok = prepareWeeklyPdfDefinition(
      doc([
        { text: '💲100 ₿', font: 'Roboto' },
        { text: '💲100 ₿', font: 'Roboto', bold: true },
      ])
    )
    expect(ok.content).toEqual([
      { text: '$100 BTC', font: 'Roboto' },
      { text: '$100 BTC', font: 'Roboto', bold: true },
    ])
    const issues = issuesOf(doc([{ text: '⚡', font: 'Roboto' }]))
    expect(issues.map((issue) => [issue.code, issue.char, issue.from, issue.codePoints])).toEqual([
      ['MISSING_GLYPH', '〔', '⚡', 'U+3014'],
      ['MISSING_GLYPH', '閃', '⚡', 'U+9583'],
      ['MISSING_GLYPH', '電', '⚡', 'U+96FB'],
      ['MISSING_GLYPH', '〕', '⚡', 'U+3015'],
    ])
  })

  it.each([
    ['節點明寫 SHS', doc([{ text: '−', font: 'SourceHanSansTC' }]), 'content[0].text'],
    [
      '祖先明寫 SHS',
      doc([{ columns: [{ text: '−' }], font: 'SourceHanSansTC' }]),
      'content[0].columns[0].text',
    ],
    [
      '行內明寫 SHS',
      doc([{ text: [{ text: '−', font: 'SourceHanSansTC' }] }]),
      'content[0].text[0].text',
    ],
  ])('明寫字型缺字不偷換：%s 的 `−` → MISSING_GLYPH', (_label, definition, at) => {
    expect(issuesOf(definition)).toEqual([
      { code: 'MISSING_GLYPH', at, char: '−', codePoints: 'U+2212', context: '−' },
    ])
  })

  it('明寫 Roboto 的 `−` 原樣', () => {
    expect(prepareWeeklyPdfDefinition(doc([{ text: '−', font: 'Roboto' }])).content).toEqual([
      { text: '−', font: 'Roboto' },
    ])
  })

  it.each([
    ['ﬀ', 'U+FB00'],
    ['ﬅ', 'U+FB05'],
    ['ﬆ', 'U+FB06'],
    ['👩（兩個字型都沒有的 emoji）', 'U+1F469'],
  ])('兩個字型都印不出：%s → MISSING_GLYPH', (label, codePoints) => {
    const ch = [...label][0]
    const [issue] = issuesOf(doc([`x${ch}`]))
    expect(issue).toMatchObject({ code: 'MISSING_GLYPH', char: ch, codePoints })
  })

  it.each([
    ['U+200B', '​'],
    ['U+0000', '\u0000'],
    ['U+0002', '\u0002'],
    ['U+FFA0', 'ﾠ'],
    ['U+200E', '‎'],
    ['U+034F', '͏'],
    ['U+FE00', '︀'],
    ['U+E0100', '\u{E0100}'],
    ['U+E000', ''],
    ['U+D800', '\uD800'],
  ])('看不見的字 %s → UNPRINTABLE，錯誤印出它的碼點（孤立代理不變成 U+FFFD）', (codePoints, ch) => {
    const [issue] = issuesOf(doc([`a${ch}`]))
    expect(issue.code).toBe('UNPRINTABLE')
    expect(issue.codePoints).toContain(codePoints)
    expect(issue.codePoints).not.toContain('U+FFFD')
  })

  it('👩‍💻、🇹🇼、A⃠ 這類表外組合 → 拒絕', () => {
    for (const text of ['\u{1F469}‍\u{1F4BB}', '\u{1F1F9}\u{1F1FC}', 'A⃠']) {
      expect(issuesOf(doc([text])).length).toBeGreaterThan(0)
    }
  })

  it('U+00AD 軟連字號 → SOFT_HYPHEN，錯誤帶原字與碼點', () => {
    expect(issuesOf(doc(['co­op']))).toEqual([
      { code: 'SOFT_HYPHEN', at: 'content[0]', char: '­', codePoints: 'U+00AD', context: 'co­op' },
    ])
  })

  it('錯誤一次收齊、帶路徑與前 40 字；訊息裡有每一筆的 code、路徑、U+ 碼', () => {
    const long = `${'長'.repeat(45)}−`
    let error
    try {
      prepareWeeklyPdfDefinition(
        doc([
          { table: { widths: ['*'], body: [['ok', { text: '​', font: 'SourceHanSansTC' }]] } },
          { text: long, font: 'SourceHanSansTC' },
        ])
      )
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(WeeklyPdfPrepareError)
    expect(error.name).toBe('WeeklyPdfPrepareError')
    expect(error.issues).toEqual([
      {
        code: 'UNPRINTABLE',
        at: 'content[0].table.body[0][1].text',
        char: '​',
        codePoints: 'U+200B',
        context: '​',
      },
      {
        code: 'MISSING_GLYPH',
        at: 'content[1].text',
        char: '−',
        codePoints: 'U+2212',
        context: '長'.repeat(40),
      },
    ])
    expect(error.message).toContain('UNPRINTABLE content[0].table.body[0][1].text U+200B')
    expect(error.message).toContain('MISSING_GLYPH content[1].text U+2212')
  })

  it('不改原定義（凍結過的定義照樣能 prepare），而且回傳新物件', () => {
    const original = deepFreeze(doc([{ text: ['甲', { text: 'A−', bold: true }] }, '−']))
    const before = JSON.stringify(original)
    const prepared = prepareWeeklyPdfDefinition(original)
    expect(JSON.stringify(original)).toBe(before)
    expect(prepared).not.toBe(original)
    expect(prepared.content).not.toBe(original.content)
  })

  it('defaultStyle 沒寫 font 時 family 是 Roboto（pdfmake 預設），缺字不換', () => {
    expect(issuesOf({ content: ['台'] })).toMatchObject([{ code: 'MISSING_GLYPH', char: '台' }])
  })

  it('查表的覆蓋判斷：family 要兩個字重都能印', () => {
    expect(weeklyPdfFamilyCovers('SourceHanSansTC', '台')).toBe(true)
    expect(weeklyPdfFamilyCovers('SourceHanSansTC', '−')).toBe(false)
    expect(weeklyPdfFamilyCovers('Roboto', '−')).toBe(true)
    expect(weeklyPdfFamilyCovers('Roboto', '台')).toBe(false)
    expect(weeklyPdfFamilyCovers('Helvetica', 'A')).toBe(false)
  })
})
