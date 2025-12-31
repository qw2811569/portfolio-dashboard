import { describe, expect, it } from 'vitest'
import { buildWeeklyPdfData } from '../../src/lib/weeklyPdfBuilder.js'

// check:weekly-export-ranking 直接跑這個檔（掛在 verify:local:static）。
// #1186：原本兩張表從同一串依金額排序各取 5，全虧的組合會把虧損股列進「獲利」表；損益也優先讀列上存好的
// pnl（可能是舊值或反號）。預期值都從 fixture 的 價格−成本 手算，不讀 builder 的輸出。
describe('#1186 排名只排可信、有號的未實現損益', () => {
  const rank = (holdings) => {
    const data = buildWeeklyPdfData({
      portfolioName: '排名',
      holdings,
      newsEvents: [],
      isClosedEvent: () => false,
    })
    return { gains: data.topContributors, losses: data.topDrags }
  }
  const row = (code, price, cost, extra = {}) => ({
    code,
    name: `N${code}`,
    qty: 1,
    cost,
    price,
    ...extra,
  })

  it('全虧：獲利表是空的，虧損表由最虧排起', () => {
    const r = rank([row('A', 90, 100), row('B', 70, 100), row('C', 95, 100)])
    expect(r.gains).toEqual([])
    expect(r.losses).toEqual([
      { code: 'B', name: 'NB', pnl: -30 },
      { code: 'A', name: 'NA', pnl: -10 },
      { code: 'C', name: 'NC', pnl: -5 },
    ])
  })

  it('全賺：虧損表是空的；損益剛好 0 的兩邊都不列', () => {
    const r = rank([row('A', 110, 100), row('Z', 100, 100)])
    expect(r.gains).toEqual([{ code: 'A', name: 'NA', pnl: 10 }])
    expect(r.losses).toEqual([])
  })

  it('各取前 5：6 檔賺、6 檔虧', () => {
    const r = rank(
      [1, 2, 3, 4, 5, 6].flatMap((n) => [row(`G${n}`, 100 + n, 100), row(`L${n}`, 100 - n, 100)])
    )
    expect(r.gains.map((x) => x.pnl)).toEqual([6, 5, 4, 3, 2])
    expect(r.losses.map((x) => x.pnl)).toEqual([-6, -5, -4, -3, -2])
  })

  it('存好的 pnl 是反號舊值或 NaN 時，照價格重算', () => {
    const r = rank([
      row('UP', 120, 100, { pnl: -999 }),
      row('DOWN', 80, 100, { pnl: 999 }),
      row('NAN', 110, 100, { pnl: Number.NaN }),
    ])
    expect(r.gains).toEqual([
      { code: 'UP', name: 'NUP', pnl: 20 },
      { code: 'NAN', name: 'NNAN', pnl: 10 },
    ])
    expect(r.losses).toEqual([{ code: 'DOWN', name: 'NDOWN', pnl: -20 }])
  })

  it('缺價（只剩舊 value）、缺成本、沒有代碼、溢位成 Infinity 的列兩邊都不列', () => {
    const r = rank([
      {
        code: '2330',
        name: '台積電',
        qty: 1,
        cost: 100,
        price: null,
        value: 120,
        pnl: -999,
        integrityIssue: 'missing-price',
      },
      { code: 'NOCOST', name: '缺成本', qty: 1, cost: null, price: 120 },
      { code: '', name: '沒有代碼', qty: 1, cost: 100, price: 150 },
      { code: 'OVER', name: '溢位', qty: 2, cost: 100, price: Number.MAX_VALUE },
      row('OK', 130, 100),
    ])
    expect(r.gains).toEqual([{ code: 'OK', name: 'NOK', pnl: 30 }])
    expect(r.losses).toEqual([])
  })

  it('非有限的列在取前 5 之前就排除，不佔名額', () => {
    const r = rank([
      { code: 'OVER', name: '溢位', qty: 2, cost: 100, price: Number.MAX_VALUE },
      ...[1, 2, 3, 4, 5].map((n) => row(`G${n}`, 100 + n, 100)),
    ])
    expect(r.gains.map((x) => x.code)).toEqual(['G5', 'G4', 'G3', 'G2', 'G1'])
  })

  it('髒資料旁邊有正常持股時，只列正常那檔', () => {
    const r = rank([
      { code: '9999', name: '錯誤資料', pnl: true, price: true, cost: 0, qty: true },
      { code: '2330', name: '台積電', qty: 1, cost: 100, price: 120 },
    ])
    expect(r.gains).toEqual([{ code: '2330', name: '台積電', pnl: 20 }])
    expect(r.losses).toEqual([])
  })
})
