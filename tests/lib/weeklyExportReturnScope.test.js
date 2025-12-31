import { describe, expect, it } from 'vitest'
import {
  buildWeeklyExportViewModel,
  certifyClosePriceResponse,
} from '../../src/lib/weeklyExportViewModel.js'
import {
  buildWeeklyPdfDataFromViewModel,
  renderWeeklyReportText,
} from '../../src/lib/weeklyExportAdapters.js'
import { buildWeeklyPdfData } from '../../src/lib/weeklyPdfBuilder.js'
import { buildWeeklyReportTemplate } from '../../src/lib/promptTemplateCatalog.js'

// check:weekly-export-return-scope 直接跑這個檔（掛在 verify:local:static）。
// 週報 W1-4：持股市值、未實現損益、未實現報酬率涵蓋的持股不一樣——市值含缺成本的持股、損益不含；報酬率的分母
// 只有成本 > 0 的持股。live 的三個數字與計數來自同一個 aggregate，所以由 adapter 講出差別與「無法計算」的原因；
// direct builder／template 的數字是 caller 自己傳的，不講原因。預期值都從下面的價格與成本手算。

const instant = Date.parse('2026-09-18T06:00:00Z')
const prices = { 1101: 120, 1102: 50, 1103: 30, 1104: 70 }
const closePrice = certifyClosePriceResponse({
  record: {
    kind: 'response',
    httpStatus: 200,
    fetchedAt: instant,
    body: {
      status: 'resolved',
      asOf: '2026-09-18',
      serverToday: '2026-09-18',
      basis: 'shioaji-raw',
      prices: Object.fromEntries(Object.entries(prices).map(([code, close]) => [code, { close }])),
      collectorErrorCount: 0,
      degraded: false,
    },
  },
  now: instant,
})
// 1101 成本 100（損益 +20）；1102 成本 0（損益 +50）；1103 成本 −10（損益 +40）；1104 缺成本（市值 70）
const H = {
  positive: { code: '1101', name: '正成本', type: '股票', qty: 1, cost: 100 },
  zero: { code: '1102', name: '零成本', type: '股票', qty: 1, cost: 0 },
  negative: { code: '1103', name: '負成本', type: '股票', qty: 1, cost: -10 },
  missing: { code: '1104', name: '缺成本', type: '股票', qty: 1, cost: null },
}

function live(holdings) {
  const model = buildWeeklyExportViewModel({
    portfolioName: '範圍',
    holdings,
    watchlist: [],
    newsEvents: [],
    isClosedEvent: () => false,
    closePrice,
    now: new Date(instant),
  })
  const text = renderWeeklyReportText(model)
  const pdf = buildWeeklyPdfDataFromViewModel(model)
  const provenance = pdf.content.find(
    (node) => typeof node?.weeklyValuationProvenance === 'boolean'
  )
  return { text, provenance: provenance?.text ?? '' }
}

describe('live：未實現損益與報酬率各自涵蓋哪些持股', () => {
  it.each([
    ['只有正成本', [H.positive], '持股市值：120｜未實現損益：20｜未實現報酬率：20.00%'],
    [
      '正成本＋零成本',
      [H.positive, H.zero],
      '持股市值：170｜未實現損益：70｜未實現報酬率：20.00%（不含 1 檔成本為零或負的持股）',
    ],
    [
      '負成本也算進「成本為零或負」',
      [H.positive, H.negative],
      '持股市值：150｜未實現損益：60｜未實現報酬率：20.00%（不含 1 檔成本為零或負的持股）',
    ],
    [
      '全是零成本',
      [H.zero],
      '持股市值：50｜未實現損益：50｜未實現報酬率：無法計算（1 檔成本為零或負）',
    ],
    [
      '零成本＋缺成本',
      [H.zero, H.missing],
      '持股市值：120｜未實現損益：50（不含 1 檔缺成本）｜未實現報酬率：無法計算（1 檔缺成本、1 檔成本為零或負）',
    ],
    [
      '正成本＋缺成本',
      [H.positive, H.missing],
      '持股市值：190｜未實現損益：20（不含 1 檔缺成本）｜未實現報酬率：20.00%',
    ],
  ])('%s', (_, holdings, summary) => {
    const { text, provenance } = live(holdings)
    // 剪貼簿／md 的估值段與 narrative 第 1 句各一次；PDF 的來源段緊接在 KPI 上面
    expect(text.split(summary).length - 1).toBe(2)
    expect(provenance).toContain(summary)
  })

  it('只有缺成本：live 的無法計算原因也要給出可核對的檔數', () => {
    const summary = '持股市值：70｜未實現損益／報酬率無法計算（1 檔缺成本）'
    const { text, provenance } = live([H.missing])
    expect(text.split(summary).length - 1).toBe(2)
    expect(provenance).toContain(summary)
  })
})

describe('direct：caller 自己傳的 retPct 是 null 時不講原因', () => {
  it('builder 的 narrative 只寫無法計算', () => {
    const data = buildWeeklyPdfData({
      portfolioName: '範圍',
      holdings: [{ ...H.zero, price: 50 }],
      totalVal: 50,
      totalPnl: 50,
      retPct: null,
      newsEvents: [],
      isClosedEvent: () => false,
    })
    expect(data.narrative).toContain('未實現報酬率無法計算。')
    expect(data.narrative).not.toContain('含零成本持股')
  })

  it('template 的總額列只寫報酬率無法計算', () => {
    const md = buildWeeklyReportTemplate({
      portfolioName: '範圍',
      today: '2026/09/18',
      holdings: [{ ...H.positive, price: 120 }],
      totalCost: 100,
      totalVal: 120,
      totalPnl: 20,
      retPct: null,
      resolveHoldingPrice: (row) => row.price,
      getHoldingUnrealizedPnl: () => 20,
      getHoldingReturnPct: () => 20,
    })
    const totals = md.split('\n').find((line) => line.startsWith('總成本：')) ?? ''
    expect(totals).toContain('（報酬率無法計算）')
    expect(totals).not.toMatch(/含零成本|缺少成本資料|成本為零或負/)
  })

  it('template 有缺成本列時，也不把 caller 的 null 報酬率歸因於那列', () => {
    const md = buildWeeklyReportTemplate({
      portfolioName: '範圍',
      today: '2026/09/18',
      holdings: [{ ...H.missing, price: 70 }],
      totalCost: 100,
      totalVal: 70,
      totalPnl: -30,
      retPct: null,
      resolveHoldingPrice: (row) => row.price,
      getHoldingUnrealizedPnl: () => null,
      getHoldingReturnPct: () => null,
    })
    const totals = md.split('\n').find((line) => line.startsWith('總成本：')) ?? ''
    expect(totals).toContain('（報酬率無法計算）')
    expect(totals).not.toContain('缺少成本資料')
  })
})
