// @vitest-environment node
//
// #1188：production 的下載入口 `downloadWeeklyPdf`。這支**不在測試端註冊任何字型**：
// SHS 兩個檔走 production 的 fetch → `registerPdfMakeCjkFonts`，Roboto 走 pdfmake 內建的 vfs 與 registry（R30 #8）。
// 只把瀏覽器的 `download()` 換成接住 PDF bytes；`createPdf` 是真的。
//
// 合約（R18 §5、R19 §4）：先 schema、再 prepare，`createPdf` 只拿 prepare 產物的複本；拒絕時 `createPdf` 0 次；
// 呼叫端傳進來的定義不被改寫（hook 會把它原樣回傳）。

import { readFileSync } from 'node:fs'
import path from 'node:path'
import pdfMakeModule from 'pdfmake/build/pdfmake.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PDF_CJK_FONT_FILES,
  PDF_CJK_FONT_REGISTRY,
  downloadWeeklyPdf,
} from '../../src/lib/weeklyPdfBuilder.js'
import { WeeklyPdfPrepareError, WeeklyPdfSchemaError } from '../../src/lib/weeklyPdfPrepare.js'
import { buildWeeklyPdfDataFromViewModel } from '../../src/lib/weeklyExportAdapters.js'
import {
  buildWeeklyExportViewModel,
  certifyClosePriceResponse,
} from '../../src/lib/weeklyExportViewModel.js'
import { ROOT, checkItems, literalFaceCounts, pdfBuffer, pdfItems } from './weeklyPdfTestSupport.js'

const pdfMake = pdfMakeModule.default || pdfMakeModule
const realCreatePdf = pdfMake.createPdf.bind(pdfMake)
const SHS = { font: 'SourceHanSansTC', fontSize: 10 }

let fetchCalls
let downloads
let createPdfArgs

beforeEach(() => {
  fetchCalls = []
  downloads = []
  createPdfArgs = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url) => {
      fetchCalls.push(String(url))
      const bytes = readFileSync(path.join(ROOT, 'public', String(url)))
      return {
        ok: true,
        arrayBuffer: async () =>
          bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      }
    })
  )
  vi.spyOn(pdfMake, 'createPdf').mockImplementation((definition) => {
    createPdfArgs.push(definition)
    const doc = realCreatePdf(definition)
    return { download: (filename) => downloads.push({ filename, buffer: pdfBuffer(doc) }) }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const captured = async (index = 0) => pdfItems(await downloads[index].buffer)

describe('production 載入與註冊（R30 #8：測試端不 addFonts）', () => {
  it('fetch 恰好兩個 SHS 檔；registry 有 SHS 與 pdfmake 內建 Roboto（Regular／Medium）；真 PDF 的字印在四個 face', async () => {
    const definition = {
      defaultStyle: { ...SHS },
      content: [{ text: 'A−' }, { text: 'B−', bold: true }],
    }
    await downloadWeeklyPdf('weekly.pdf', definition)
    expect(fetchCalls.sort()).toEqual(
      [`/fonts/${PDF_CJK_FONT_FILES.bold}`, `/fonts/${PDF_CJK_FONT_FILES.normal}`].sort()
    )
    expect(pdfMake.fonts.SourceHanSansTC).toEqual(PDF_CJK_FONT_REGISTRY.SourceHanSansTC)
    expect(pdfMake.fonts.Roboto).toMatchObject({
      normal: 'Roboto-Regular.ttf',
      bold: 'Roboto-Medium.ttf',
    })
    expect(downloads.map((download) => download.filename)).toEqual(['weekly.pdf'])
    expect(literalFaceCounts(await captured())).toEqual({
      'SourceHanSansTC-Regular': { A: 1 },
      'Roboto-Regular': { '−': 1 },
      'SourceHanSansTC-Bold': { B: 1 },
      'Roboto-Medium': { '−': 1 },
    })
  }, 30000)
})

describe('複本合約與重試（R18 §5、R19 §4）', () => {
  it('createPdf 會改寫它拿到的定義；呼叫端的定義不變，而且 createPdf 拿到的不是同一個物件', async () => {
    // 會改寫參數的 createPdf（pdfmake 真的會加 _inlines、positions 等欄位，R17）
    pdfMake.createPdf.mockImplementation((definition) => {
      createPdfArgs.push(definition)
      definition.content.push({ text: '被改了' })
      definition._inlines = true
      // prepare 產物的 content 是新陣列，但 defaultStyle／styles 跟原定義共用——只改 content 量不到「沒給複本」
      definition.defaultStyle.fontSize = 99
      definition.styles.on.bold = false
      return { download: () => {} }
    })
    const definition = {
      defaultStyle: { ...SHS },
      styles: { on: { bold: true } },
      content: [{ text: '甲−', style: 'on' }],
    }
    const snapshot = structuredClone(definition)
    await downloadWeeklyPdf('weekly.pdf', definition)
    expect(definition).toEqual(snapshot)
    expect(createPdfArgs).toHaveLength(1)
    expect(createPdfArgs[0]).not.toBe(definition)
    expect(createPdfArgs[0].content).toHaveLength(2) // 改寫真的發生了，只是發生在複本上
    // 對照：同一個改寫直接作用在原物件上就會被改（這不是空轉）
    const control = structuredClone(snapshot)
    pdfMake.createPdf(control)
    expect(control).not.toEqual(snapshot)
  }, 30000)

  it('同一份定義下載兩次，第二次照樣過 prepare、印出一樣的字', async () => {
    const definition = { defaultStyle: { ...SHS }, content: ['跌幅 −5% ⚡'] }
    await downloadWeeklyPdf('first.pdf', definition)
    await downloadWeeklyPdf('second.pdf', definition)
    expect(createPdfArgs).toHaveLength(2)
    const [first, second] = [await captured(0), await captured(1)]
    expect(literalFaceCounts(second)).toEqual(literalFaceCounts(first))
    expect(checkItems(definition, second)).toEqual({ nul: 0, diff: {} })
  }, 30000)
})

describe('拒絕：createPdf 一次都不呼叫', () => {
  const doc = (content, extra = {}) => ({ defaultStyle: { ...SHS }, content, ...extra })

  it.each([
    ['style 物件', doc([{ text: 'A', style: { bold: true } }])],
    [
      'style 陣列含物件',
      doc([{ text: 'A', style: ['on', { bold: true }] }], { styles: { on: { bold: true } } }),
    ],
    ['style 物件明寫 font', doc([{ text: '−', style: { font: 'SourceHanSansTC' } }])],
    ['inline 的 style 物件', doc([{ text: ['A', { text: 'B', style: { bold: true } }] }])],
    ['祖先的 style 物件', doc([{ columns: [{ text: 'A' }], style: { bold: true } }])],
    ['named style 改 font', doc(['A'], { styles: { f: { font: 'Roboto' } } })],
    ['named style 的 extends', doc(['A'], { styles: { e: { extends: 'on' } } })],
    ['節點 italics', doc([{ text: 'A', italics: true }])],
    ['named style 的 italics', doc(['A'], { styles: { i: { italics: true } } })],
    ['頂層 watermark', { ...doc(['A']), watermark: 'x' }],
    // 以下兩例 prepare 自己處理不了（直接丟 TypeError、或誤報成缺字），只有 prepare 之前那道 schema 擋得住；
    // 上面各例都原樣穿過 prepare，被「再驗產物」那道擋下，拿掉前一道也照綠
    ['text 不是字串或陣列', doc([{ text: 3 }])],
    ['不認得的字型', doc([{ text: 'A', font: 'Helvetica' }])],
  ])('schema 早拒：%s', async (_label, definition) => {
    await expect(downloadWeeklyPdf('weekly.pdf', definition)).rejects.toBeInstanceOf(
      WeeklyPdfSchemaError
    )
    expect(pdfMake.createPdf).not.toHaveBeenCalled()
  })

  it.each([
    ['節點明寫 SHS 的 `−`', doc([{ text: '−', font: 'SourceHanSansTC' }])],
    ['祖先明寫 SHS 的 `−`', doc([{ columns: [{ text: '−' }], font: 'SourceHanSansTC' }])],
    ['行內明寫 SHS 的 `−`', doc([{ text: [{ text: '−', font: 'SourceHanSansTC' }] }])],
    ['明寫 Roboto 的 `⚡`', doc([{ text: '⚡', font: 'Roboto' }])],
    ['看不見的字 U+200B', doc(['a​b'])],
    ['軟連字號 U+00AD', doc(['co­op'])],
  ])('prepare 早拒：%s', async (_label, definition) => {
    await expect(downloadWeeklyPdf('weekly.pdf', definition)).rejects.toBeInstanceOf(
      WeeklyPdfPrepareError
    )
    expect(pdfMake.createPdf).not.toHaveBeenCalled()
  })
})

describe('真 adapter → production 下載 → PDF（R18 §3、R20：不用手寫週報代替）', () => {
  const instant = Date.parse('2026-09-18T06:00:00Z')
  const realDefinition = () =>
    buildWeeklyPdfDataFromViewModel(
      buildWeeklyExportViewModel({
        portfolioName: '測試組合',
        analysisHistory: [
          { date: '2026/09/17', time: '14:00', totalTodayPnl: 75, aiInsight: '歷史分析訊息' },
        ],
        newsEvents: [
          {
            date: '2026/09/17',
            title: '跌幅 −5% ✅',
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
        // 虛構的觀察股：`⚡法說追蹤` 從 watchlistLine 進 PDF（R0、R6）
        watchlist: [
          {
            code: '2454',
            name: '聯發科',
            currentPrice: 1000,
            entryPrice: 900,
            asOf: null,
            status: '⚡法說追蹤',
            catalyst: '法說會',
            scKey: 'positive',
            note: '虛構的觀察重點',
          },
        ],
        closePrice: certifyClosePriceResponse({
          record: {
            kind: 'response',
            httpStatus: 200,
            body: {
              status: 'resolved',
              asOf: '2026-09-18',
              serverToday: '2026-09-18',
              basis: 'shioaji-raw',
              prices: { 2330: { close: 120 } },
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

  it('事件標題 `跌幅 −5% ✅`、觀察股 `⚡法說追蹤`：印出 〔勾〕、〔閃電〕，`−` 在 Roboto，沒有 NUL', async () => {
    const definition = realDefinition()
    expect(JSON.stringify(definition)).toContain('⚡法說追蹤')
    const snapshot = structuredClone(definition)
    await downloadWeeklyPdf('weekly.pdf', definition)
    expect(definition).toEqual(snapshot)
    const items = await captured()
    const text = items.map((item) => item.str).join('')
    expect(text).toContain('〔閃電〕法說追蹤')
    expect(text).toContain('〔勾〕')
    expect(text).not.toContain('⚡')
    expect(items.filter((item) => item.str.includes('−')).map((item) => item.face)).toEqual(
      expect.arrayContaining(['Roboto-Regular'])
    )
    expect(checkItems(definition, items)).toEqual({ nul: 0, diff: {} })
  }, 30000)
})
