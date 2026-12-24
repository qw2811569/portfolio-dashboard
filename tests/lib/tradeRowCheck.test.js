import { describe, expect, it } from 'vitest'
import { buildManualTrade } from '../../src/lib/tradeParser.js'
import { normalizeTradeParseResult } from '../../src/lib/tradeParseUtils.js'
import {
  buildTradeKnowledge,
  checkAssumedDate,
  checkTradeRow,
  checkTradeRows,
  describeTradeRow,
  isKnownTradeCode,
  isTradeRowSettled,
  needsTick,
  resolveKnownTradeName,
  withSavedTradeNames,
} from '../../src/lib/tradeRowCheck.js'

const TODAY = '2026/12/23'
const known = buildTradeKnowledge({
  today: TODAY,
  holdings: [
    { code: '2330', name: '台積電', qty: 1000, price: 900 },
    { code: '9999', name: '9999', qty: 10, price: 50 },
  ],
  watchlist: [{ code: '0050', name: '元大台灣50', price: 195 }],
  marketQuotes: { 2330: { price: 950, name: '台積電' }, 2317: { price: 230, name: '鴻海' } },
  officialNames: new Map([
    ['1216', '統一'],
    ['4958', '臻鼎-KY'],
  ]),
})
const GOOD = {
  action: '買進',
  code: '2330',
  name: '台積電',
  qty: 1000,
  price: 950,
  date: '2026/12/22',
}
const check = (patch, context) => checkTradeRow({ ...GOOD, ...patch }, known, context)

describe('checkTradeRow', () => {
  it('has nothing to say about a row that agrees with what the app knows', () => {
    expect(check({})).toEqual([])
    expect(check({ date: '2026-12-22' })).toEqual([])
    expect(check({ code: '0050', name: '0050', price: 200 })).toEqual([])
  })

  describe('code', () => {
    it('knows holdings, the watchlist, stored quotes and the official list', () => {
      expect(['2330', '0050', '2317', '1216'].map((code) => isKnownTradeCode(code, known))).toEqual(
        [true, true, true, true]
      )
      expect(isKnownTradeCode('1250', known)).toBe(false)
    })

    it('asks for a look at a code it has never seen, without calling it wrong', () => {
      expect(check({ code: '006208', name: '富邦台50', price: 120 })).toEqual([
        '查不到代號 006208，請核對。第一次買的 ETF 或權證也會這樣，核對過就可以',
        '沒有這檔的價格可以比，請核對每股 120 元',
      ])
    })

    it('says whose name it is when the name belongs to another code', () => {
      expect(check({ name: '鴻海' })).toEqual(['鴻海 的代號是 2317，這筆寫的是 2330'])
    })

    it('says so when a known code carries a name that is not its own', () => {
      expect(check({ name: '回補' })).toEqual(['2330 是 台積電，這筆寫的是「回補」'])
    })

    it.each([
      [{ name: '台積電*' }],
      [{ name: '台積' }],
      [{ name: '' }],
      [{ code: '4958', name: '臻鼎', price: 100 }],
      [{ code: '9999', name: '某公司', price: 50 }],
    ])('takes %j for the same stock', (patch) => {
      expect(check(patch).filter((problem) => /代號|寫的是/.test(problem))).toEqual([])
    })

    it('names the other number on the line that is a known code', () => {
      expect(check({ otherCodes: ['2317', '1250', '2330'] })).toEqual([
        '這行還有 2317 鴻海，請核對哪一個才是代號',
      ])
    })
  })

  describe('price', () => {
    it('compares with the newest quote, not with the price saved on the holding', () => {
      expect(check({ price: 1187 })).toEqual([])
      expect(check({ price: 713 })).toEqual([])
      expect(check({ price: 1188 })).toEqual(['每股 1,188 元，和最近的價格 950 元差超過 25%'])
      expect(check({ price: 712 })).toEqual(['每股 712 元，和最近的價格 950 元差超過 25%'])
    })

    it('says that an old trade or a stock without a price cannot be checked', () => {
      expect(check({ date: '2026/11/23', price: 5 })).toEqual([
        '每股 5 元，和最近的價格 950 元差超過 25%',
      ])
      expect(check({ date: '2026/11/20', price: 5 })).toEqual([
        '成交日超過 30 天，沒辦法核對每股 5 元（最近的價格是 950 元）',
      ])
      expect(check({ code: '1216', name: '統一', price: 75 })).toEqual([
        '沒有這檔的價格可以比，請核對每股 75 元',
      ])
    })
  })

  describe('quantity', () => {
    it('asks when no unit was written', () => {
      expect(check({ qty: 2, qtyUnitAssumed: true })).toEqual([
        '數量沒寫張或股，先當成 2 股（1 張是 1,000 股）',
      ])
    })

    it('refuses to take a fraction of a share for granted', () => {
      expect(check({ qty: 10.5 })).toEqual(['股數 10.5 不是整數'])
    })

    it('compares a sale with the shares held', () => {
      expect(check({ action: '賣出', qty: 1000 })).toEqual([])
      expect(check({ action: '賣出', qty: 1001 })).toEqual([
        '賣出 1,001 股，比持有的 1,000 股多，套用時會被擋下',
      ])
    })
  })

  describe('date', () => {
    it.each([
      [{ date: '2026/12/24' }, '成交日 2026/12/24 還沒到'],
      [{ date: '2026/12/19' }, '2026/12/19 是星期六，股市沒開'],
      [{ date: '2026/12/20' }, '2026/12/20 是星期日，股市沒開'],
      [{ date: '' }, '沒有成交日，會當成今天 2026/12/23'],
    ])('asks about %j', (patch, problem) => {
      expect(check(patch)).toEqual([problem])
    })

    it('asks once about all rows without a date, and names a day that cannot be right', () => {
      const undated = (date) => ({ ...GOOD, date, dateAssumed: true })
      expect(check(undated('2026/12/19'))).toEqual([])
      const ask = (...rows) => checkAssumedDate(rows, known)?.problems
      expect(ask(GOOD, undated(TODAY), undated(TODAY))).toEqual([
        '有 2 筆沒寫成交日，先當成今天 2026/12/23',
      ])
      expect(ask(undated('2026/12/19'))).toEqual([
        '有 1 筆沒寫成交日，先當成 2026/12/19',
        '2026/12/19 是星期六，股市沒開',
      ])
      expect(ask(GOOD, { ...undated(TODAY), price: null })).toBeUndefined()
    })

    it('asks about a year before 2000', () => {
      expect(check({ date: '1937/12/22' })).toContain('成交日 1937/12/22 太早，請核對年份')
    })
  })

  it('compares a stated total with quantity times price, fees allowed', () => {
    expect(check({ statedAmount: 951354 })).toEqual([])
    expect(check({ amount: 945796 })).toEqual([])
    expect(check({ qty: 1, statedAmount: 970 })).toEqual([])
    expect(check({ statedAmount: 95000 })).toEqual([
      '寫的金額是 95,000 元，但股數乘價格是 950,000 元',
    ])
  })

  it('passes on what the reader could not read, but not what it works out itself', () => {
    const readerIssues = ['這行有沒讀懂的字，請核對股數和價格', '讀不出成交價，請補上']
    expect(check({}, { readerIssues })).toEqual(['這行有沒讀懂的字，請核對股數和價格'])
  })
})

describe('checkTradeRows', () => {
  it('counts the shares of the earlier trades in the batch, by date and not by position', () => {
    const rows = [
      { ...GOOD, action: '賣出', qty: 2500, date: '2026/12/22' },
      { ...GOOD, qty: 2000, date: '2026/12/21' },
      { ...GOOD, action: '賣出', qty: 600, date: '2026/12/23' },
    ]
    expect(checkTradeRows(rows, known)).toEqual([
      [],
      [],
      ['賣出 600 股，比持有的 500 股多，套用時會被擋下'],
    ])
  })

  it('checks a row of any origin: the manual form and a screenshot', () => {
    const manual = buildManualTrade({
      code: '2330',
      name: '台積電',
      action: '買進',
      qty: '1000',
      price: '95',
      tradeDate: '2026/12/22',
    })
    expect(checkTradeRows(manual.trades, known, manual.rowWarnings)).toEqual([
      ['每股 95 元，和最近的價格 950 元差超過 25%'],
    ])
    const screenshot = normalizeTradeParseResult(
      {
        tradeDate: '2026/12/22',
        trades: [{ action: '買進', code: '2330', name: '台積電', qty: 2, price: 950 }],
      },
      TODAY
    )
    expect(checkTradeRows(screenshot.trades, known, screenshot.rowWarnings)[0]).toContain(
      '數量沒寫張或股，先當成 2 股（1 張是 1,000 股）'
    )
  })
})

describe('isTradeRowSettled', () => {
  const problem = '每股 1,300 元，和最近的價格 950 元差超過 25%'

  it('needs a tick for every problem it was shown', () => {
    expect(isTradeRowSettled(GOOD, [])).toBe(true)
    expect(isTradeRowSettled(GOOD, [problem])).toBe(false)
    expect(isTradeRowSettled({ ...GOOD, checkedProblems: [problem] }, [problem])).toBe(true)
    expect(
      isTradeRowSettled({ ...GOOD, checkedProblems: [problem] }, [problem, '股數 1.5 不是整數'])
    ).toBe(false)
  })

  it('keeps the tick when only the latest price in the words moved', () => {
    const later = '每股 1,300 元，和最近的價格 951.5 元差超過 25%'
    expect(isTradeRowSettled({ ...GOOD, checkedProblems: [problem] }, [later])).toBe(true)
  })

  it('asks nothing about a row that is not applied', () => {
    expect(isTradeRowSettled({ ...GOOD, price: null }, [problem])).toBe(true)
    expect(isTradeRowSettled({ ...GOOD, code: '' }, [problem])).toBe(true)
  })

  it('needs no tick for a sale that is refused at the next step anyway', () => {
    const [oversold] = check({ action: '賣出', qty: 1001 })
    expect(isTradeRowSettled(GOOD, [oversold])).toBe(true)
    expect(isTradeRowSettled(GOOD, [oversold, problem])).toBe(false)
  })
})

describe('describeTradeRow', () => {
  it.each([
    [{ date: '2026/12/23' }, '12/23 買進 台積電 2330，1,000 股，每股 950 元，共 950,000 元'],
    [
      { date: '2025/12/22', action: '賣出', qty: 37, price: 949.5 },
      '2025/12/22 賣出 台積電 2330，37 股，每股 949.5 元，共 35,131.5 元',
    ],
    [{ code: '2317', name: '2317' }, '12/22 買進 鴻海 2317，1,000 股，每股 950 元，共 950,000 元'],
    [
      { action: '', qty: null, price: '' },
      '12/22 （還沒選買賣） 台積電 2330，（還沒有股數），（還沒有價格）',
    ],
  ])('reads %j back', (patch, sentence) => {
    expect(describeTradeRow({ ...GOOD, ...patch }, known)).toBe(sentence)
  })
})

describe('PD-63: A-2 order suspicion, Minor 3 partial date, Minor 4 ROC year 0115', () => {
  it('A-2: flags ordering suspicion when same-day sell precedes buy with 0 held and no time', () => {
    const emptyKnown = buildTradeKnowledge({
      today: TODAY,
      holdings: [],
      marketQuotes: { 2330: { price: 115, name: '台積電' } },
    })
    const rows = [
      { ...GOOD, action: '賣出', qty: 1000, price: 120, date: '2026/12/23' },
      { ...GOOD, action: '買進', qty: 1000, price: 110, date: '2026/12/23' },
    ]
    const problems = checkTradeRows(rows, emptyKnown)
    expect(problems[0][0]).toContain('賣出 1,000 股，比持有的 0 股多')
    expect(problems[0][0]).toContain('順序')
    expect(problems[0][0]).toMatch(/套用時會被擋下$/)
  })

  it('Minor 3: keeps partial or empty assumed batch date instead of jumping back to today', () => {
    const partial = checkAssumedDate([{ ...GOOD, date: '0002/12/23', dateAssumed: true }], known)
    expect(partial?.date).toBe('0002-12-23')

    const empty = checkAssumedDate([{ ...GOOD, date: '', dateAssumed: true }], known)
    expect(empty?.date).toBe('')
  })

  it('Minor 4: warns that 0115-12-23 is not a Western year and hints 2026', () => {
    const problems = checkTradeRow({ ...GOOD, date: '0115-12-23' }, known)
    expect(problems.join(' ')).not.toContain('沒有成交日，會當成今天')
    expect(problems.join(' ')).toContain('0115/12/23')
    expect(problems.join(' ')).toContain('2026')
    expect(problems.join(' ')).toContain('套用時會被擋下')
  })
})

describe('PD-63: P-3 duplicate log detection & P-4 small sell unit check', () => {
  it('P-3: warns when date, code, action, qty, and price match an existing tradeLog entry', () => {
    const withLog = buildTradeKnowledge({
      today: TODAY,
      holdings: [{ code: '2330', name: '台積電', qty: 1000, price: 950 }],
      marketQuotes: { 2330: { price: 950, name: '台積電' } },
      tradeLog: [{ date: '2026/12/22', code: '2330', action: '買進', qty: 1000, price: 950 }],
    })
    const dup = checkTradeRow(GOOD, withLog)
    expect(dup).toContain('日誌已經有一筆一樣的，請確認不是重複上傳')
    expect(isTradeRowSettled(GOOD, dup)).toBe(false)
    expect(isTradeRowSettled({ ...GOOD, checkedProblems: dup }, dup)).toBe(true)

    expect(checkTradeRow({ ...GOOD, price: 951 }, withLog)).toEqual([])
    expect(checkTradeRow({ ...GOOD, qty: 2000 }, withLog)).toEqual([])
    expect(checkTradeRow({ ...GOOD, date: '2026/12/23' }, withLog)).toEqual([])
    expect(checkTradeRow({ ...GOOD, action: '賣出' }, withLog)).toEqual([])
  })

  it('F3 #5: flags duplicates from host/audit trade entries and within the same batch', () => {
    const withAudit = buildTradeKnowledge({
      today: TODAY,
      holdings: [{ code: '2330', name: '台積電', qty: 1000, price: 950 }],
      marketQuotes: { 2330: { price: 950, name: '台積電' } },
      tradeLog: [],
      auditTrades: [{ date: '2026/12/22', code: '2330', action: '買進', qty: 1000, price: 950 }],
    })
    const fromAudit = checkTradeRow(GOOD, withAudit)
    expect(fromAudit).toContain('日誌已經有一筆一樣的，請確認不是重複上傳')
    expect(isTradeRowSettled(GOOD, fromAudit)).toBe(false)
    expect(isTradeRowSettled({ ...GOOD, checkedProblems: fromAudit }, fromAudit)).toBe(true)

    const batch = checkTradeRows(
      [
        { ...GOOD, sourceRowId: 'row-1' },
        { ...GOOD, sourceRowId: 'row-2' },
        { ...GOOD, sourceRowId: 'row-3', price: 955 },
      ],
      known
    )
    expect(batch[0]).toContain('這一批裡已經有一筆一樣的，可能重複，請確認不是重複貼上')
    expect(batch[1]).toContain('這一批裡已經有一筆一樣的，可能重複，請確認不是重複貼上')
    expect(batch[2]).toEqual([])
    expect(isTradeRowSettled({ ...GOOD, sourceRowId: 'row-1' }, batch[0])).toBe(false)
    expect(
      isTradeRowSettled({ ...GOOD, sourceRowId: 'row-1', checkedProblems: batch[0] }, batch[0])
    ).toBe(true)

    const afterDelete = checkTradeRows([{ ...GOOD, sourceRowId: 'row-1' }], known)
    expect(afterDelete[0]).toEqual([])
  })

  it('F3 fix 1 #4: allows identical trades split from the same pasted line (M-4) and flags distinct sourceIndex lines', () => {
    const sameLine = checkTradeRows(
      [
        { ...GOOD, sourceIndex: 0, sourceRowId: 'text-row-1' },
        { ...GOOD, sourceIndex: 0, sourceRowId: 'text-row-1-2' },
      ],
      known
    )
    expect(sameLine).toEqual([[], []])

    const distinctLines = checkTradeRows(
      [
        { ...GOOD, sourceIndex: 0, sourceRowId: 'text-row-1' },
        { ...GOOD, sourceIndex: 1, sourceRowId: 'text-row-2' },
      ],
      known
    )
    expect(distinctLines[0]).toContain('這一批裡已經有一筆一樣的，可能重複，請確認不是重複貼上')
    expect(distinctLines[1]).toContain('這一批裡已經有一筆一樣的，可能重複，請確認不是重複貼上')
  })

  it('F3: matches heldQty and invalidQtyCodes case-insensitively with trim', () => {
    const knowledge = buildTradeKnowledge({
      today: TODAY,
      holdings: [
        { code: ' 00637l ', name: '元大滬深300正2', qty: 1000, price: 20 },
        { code: '00631l', name: '元大台灣50正2', qty: 'N/A', price: 200 },
      ],
      marketQuotes: { '00637L': { price: 20, name: '元大滬深300正2' } },
    })
    expect(
      checkTradeRow(
        {
          date: '2026/12/22',
          code: '00637L',
          name: '元大滬深300正2',
          action: '賣出',
          qty: 500,
          price: 20,
        },
        knowledge
      )
    ).toEqual([])
    const invalidRowProblems = checkTradeRow(
      {
        date: '2026/12/22',
        code: '00631L',
        name: '元大台灣50正2',
        action: '賣出',
        qty: 100,
        price: 200,
      },
      knowledge
    )
    expect(invalidRowProblems.join(' ')).toContain('存的股數讀不到')
  })

  it('P-4: requires 10x headroom above held + same-batch buys before skipping sell unit question', () => {
    // Held 1000, sell 2 without unit: 2 * 1000 = 2000 <= 10 * 1000 -> must still ask.
    const smallSell = checkTradeRow(
      { ...GOOD, action: '賣出', qty: 2, price: 955.5, qtyUnitAssumed: true },
      known
    )
    expect(smallSell).toContain('數量沒寫張或股，先當成 2 股（1 張是 1,000 股）')

    // Held 1000 + buy 2 (unit assumed -> 2000 headroom), sell 20 (unit assumed): 20000 <= 10 * 3000 -> must ask.
    const batch = checkTradeRows(
      [
        { ...GOOD, action: '買進', qty: 2, price: 950, qtyUnitAssumed: true },
        { ...GOOD, action: '賣出', qty: 20, price: 955.5, qtyUnitAssumed: true },
      ],
      known
    )
    expect(batch[1]).toContain('數量沒寫張或股，先當成 20 股（1 張是 1,000 股）')

    // Held 1000, sell 500 without unit: 500 * 1000 = 500000 > 10 * 1000 -> clearly shares, no question.
    const clearShares = checkTradeRow(
      { ...GOOD, action: '賣出', qty: 500, price: 955.5, qtyUnitAssumed: true },
      known
    )
    expect(clearShares).toEqual([])
  })

  it('minor 5 (補充二): timed day-trade sell-before-buy does not tell user to reorder paste or add time', () => {
    const emptyKnown = buildTradeKnowledge({
      today: TODAY,
      holdings: [],
      marketQuotes: { 2330: { price: 115, name: '台積電' } },
    })
    const problems = checkTradeRows(
      [
        { ...GOOD, action: '賣出', qty: 1000, price: 120, date: '2026/12/23', time: '09:05' },
        { ...GOOD, action: '買進', qty: 1000, price: 110, date: '2026/12/23', time: '13:00' },
      ],
      emptyKnown
    )
    expect(problems[0][0]).toContain('先套用買進再補記賣出')
    expect(problems[0][0]).not.toContain('把買進排在前面')
    expect(problems[0][0]).not.toContain('補上成交時間')
  })

  it('C-fix-7 #4a: Step 2 warns on buy and sell for unreadable held qty without requiring a tick', () => {
    const badKnown = buildTradeKnowledge({
      today: TODAY,
      holdings: [{ code: '9901', name: '測試甲', qty: '—', cost: 90, price: 100 }],
      marketQuotes: { 9901: { price: 100, name: '測試甲' } },
    })
    const expected = '9901 測試甲 存的股數讀不到，這筆先記不了。把這筆勾掉，其他筆可以照記。'
    for (const action of ['買進', '賣出']) {
      const row = {
        code: '9901',
        name: '測試甲',
        action,
        qty: 100,
        price: 100,
        date: TODAY,
      }
      const [problems] = checkTradeRows([row], badKnown)
      expect(problems).toContain(expected)
      expect(problems.join('')).not.toContain('比持有的 0 股多')
      expect(needsTick(expected)).toBe(false)
      expect(isTradeRowSettled(row, problems)).toBe(true)
    }
  })
})

describe('aggregate-only trade name resolution and save backfill', () => {
  it('uses officialNames for display and backfills saved trade names from holdings without leaking to the screen', () => {
    const holdings = [{ code: '9902', name: '丁戊二號', qty: 10 }]
    const officialNames = new Map([['2330', '台積電']])
    const agg = buildTradeKnowledge({
      today: '2026-12-24',
      holdings,
      officialNames,
      aggregateOnly: true,
    })
    const normal = buildTradeKnowledge({
      today: '2026-12-24',
      holdings,
      officialNames,
    })
    expect(resolveKnownTradeName('2330', agg)).toBe('台積電')
    expect(resolveKnownTradeName('9902', agg)).toBe('')
    const rows = [
      { code: '9902', name: '9902' },
      { code: '2330', name: '2330' },
      { code: '9902', name: '本人打的' },
      { code: '7777', name: '7777' },
    ]
    expect(withSavedTradeNames(rows, agg).map((r) => r.name)).toEqual([
      '丁戊二號',
      '台積電',
      '本人打的',
      '7777',
    ])
    expect(withSavedTradeNames(rows, normal)).toBe(rows)
  })
})
