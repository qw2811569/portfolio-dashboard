import { describe, expect, it } from 'vitest'
import { buildWeeklyPdfData, buildWeeklyPdfDefinition } from '../../src/lib/weeklyPdfBuilder.js'
import { buildWeeklyExportViewModel } from '../../src/lib/weeklyExportViewModel.js'
import { buildWeeklyPdfDataFromViewModel } from '../../src/lib/weeklyExportAdapters.js'

// check:weekly-export-event-table 直接跑這個檔（掛在 verify:local:static）。
// 2026-10-01（週報 W1-3）：事件列只有 date／title／status，PDF 的事件表卻共用排名表「第三欄＝金額」的
// 定義，money(undefined) 變成 0——live PDF 的「已結束事件／待處理事件」每一列第三欄都印「0」。

const events = [
  { date: '2026/09/15', title: '法說會', status: 'closed', correct: true },
  { date: '2026/09/16', title: '月營收', status: 'closed', correct: false },
  { date: '2026/09/17', title: '股東會', status: 'closed', correct: null },
  { date: '2026/09/18', title: '除息', status: 'pending' },
]
const isClosedEvent = (event) => event.status === 'closed'

/** the rows of the table right after a section heading */
function tableRows(definition, heading) {
  const index = definition.content.findIndex(
    (node) => node?.text === heading && node?.style === 'section'
  )
  expect(index, heading).toBeGreaterThanOrEqual(0)
  return definition.content[index + 1]?.table?.body ?? []
}

describe('週報事件表第三欄是事件狀態，不是金額', () => {
  it('direct：已結束事件印驗證結果，待處理事件印待處理', () => {
    const definition = buildWeeklyPdfDefinition(
      buildWeeklyPdfData({ portfolioName: '事件', holdings: [], newsEvents: events, isClosedEvent })
    )
    expect(tableRows(definition, '已結束事件')).toEqual([
      ['2026/09/15', '法說會', '驗證命中'],
      ['2026/09/16', '月營收', '驗證失準'],
      ['2026/09/17', '股東會', '未驗證'],
    ])
    expect(tableRows(definition, '待處理事件')).toEqual([['2026/09/18', '除息', '待處理']])
  })

  it('live：adapter 產出的最終 PDF 也一樣（事件表不在 adapter 替換的範圍內）', () => {
    const model = buildWeeklyExportViewModel({
      portfolioName: '測試組合',
      holdings: [],
      watchlist: [],
      newsEvents: events,
      isClosedEvent,
      closePrice: { state: 'unavailable', reason: 'none' },
      now: new Date('2026-09-18T06:00:00Z'),
    })
    const definition = buildWeeklyPdfDataFromViewModel(model)
    expect(tableRows(definition, '已結束事件').map((row) => row[2])).toEqual([
      '驗證命中',
      '驗證失準',
      '未驗證',
    ])
    expect(tableRows(definition, '待處理事件').map((row) => row[2])).toEqual(['待處理'])
  })

  it('直接傳進 definition 的事件列沒有 status：寫「狀態未知」，不印 0、也不推測', () => {
    const data = buildWeeklyPdfData({
      portfolioName: '事件',
      holdings: [],
      newsEvents: [],
      isClosedEvent,
    })
    const definition = buildWeeklyPdfDefinition({
      ...data,
      verifiedEvents: [{ date: '2026/09/15', title: '法說會' }],
    })
    expect(tableRows(definition, '已結束事件')).toEqual([['2026/09/15', '法說會', '狀態未知']])
  })

  it('排名表第三欄仍是金額', () => {
    const data = buildWeeklyPdfData({
      portfolioName: '事件',
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 100, price: 120 }],
      newsEvents: [],
      isClosedEvent,
    })
    expect(tableRows(buildWeeklyPdfDefinition(data), '未實現獲利前 5')).toEqual([
      ['2330', '台積電', '20'],
    ])
  })
})
