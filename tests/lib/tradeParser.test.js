import { describe, expect, it } from 'vitest'
import {
  buildManualTrade,
  decodeTradeTextBuffer,
  parseTradeCsv,
  parseTradesFromText,
} from '../../src/lib/tradeParser.js'

const BIG5_BROKER_CSV_BYTES = Uint8Array.from([
  166, 168, 165, 230, 164, 233, 180, 193, 44, 182, 82, 189, 230, 167, 79, 44, 170, 209, 178, 188,
  165, 78, 184, 185, 44, 170, 209, 178, 188, 166, 87, 186, 217, 44, 166, 168, 165, 230, 170, 209,
  188, 198, 44, 166, 168, 165, 230, 187, 249, 13, 10, 49, 49, 53, 47, 48, 54, 47, 49, 51, 44, 178,
  123, 182, 82, 44, 50, 51, 51, 48, 44, 165, 120, 191, 110, 185, 113, 44, 49, 48, 48, 48, 44, 57,
  53, 48, 13, 10,
])

describe('lib/tradeParser', () => {
  it('parses pasted trade text into normalized trades', () => {
    const parsed = parseTradesFromText('買進 2330 台積電 100 股 @ 950', {
      fallbackDate: '2026-04-26',
    })

    expect(parsed.trades).toEqual([
      expect.objectContaining({
        action: '買進',
        code: '2330',
        name: '台積電',
        qty: 100,
        price: 950,
      }),
    ])
  })

  it('normalizes Unicode digits and full-width thousands separators into TradeDraft numbers', () => {
    const manual = buildManualTrade({
      code: '2330',
      name: '台積電',
      action: '買進',
      qty: '１，２３４',
      price: '９５０．５',
      tradeDate: '2026/07/17',
    })
    const text = parseTradesFromText('買 2330 １，２３４ ９５０．５', {
      fallbackDate: '2026/07/17',
    })
    const csv = parseTradeCsv(
      '成交日期,買賣別,股票代號,成交股數,成交價\n2026/07/17,買進,2330,1，２３４,９５０．５',
      { fallbackDate: '2026/07/17' }
    )

    for (const [parsed, sourceRowId] of [
      [manual, 'manual-row-1'],
      [text, 'text-row-1'],
      [csv, 'csv-row-2'],
    ]) {
      expect(parsed.trades[0]).toMatchObject({
        sourceRowId,
        sourceIndex: 0,
        qty: 1234,
        qtyUnit: 'shares',
        price: 950.5,
      })
    }
  })

  // SWEEP-33 (#56): a decimal must be captured WHOLE: the old regex split "1500.25" into qty=1500 +
  // price=0.25 and dropped the 605 (an apply-eligible ~1000x money error). PR #45 M1: shares come
  // whole, so of the two figures the one with decimals is the price.
  it('keeps a decimal whole and reads it as the price (no 1000x mis-split)', () => {
    const parsed = parseTradesFromText('買 2330 1500.25 605', { fallbackDate: '2026-04-26' })
    expect(parsed.trades[0]).toMatchObject({ code: '2330', qty: 605, price: 1500.25 })
  })

  it('still parses a genuine decimal price', () => {
    expect(
      parseTradesFromText('買 2454 200 1250.5', { fallbackDate: '2026-04-26' }).trades[0]
    ).toMatchObject({
      code: '2454',
      qty: 200,
      price: 1250.5,
    })
    expect(
      parseTradesFromText('買 2330 1000股 @ 605.5', { fallbackDate: '2026-04-26' }).trades[0]
    ).toMatchObject({
      qty: 1000,
      price: 605.5,
    })
  })

  // SWEEP-33 (#57): a single number after the code maps ENTIRELY to qty (price absent → flagged), not
  // greedily split into a fabricated qty with a dropped digit ("600"→60/0, "12345"→1234/5).
  it.each([
    ['買 2330 600', 600],
    ['買 2330 12345', 12345],
  ])(
    'maps a single trailing number to the full qty, not a digit-split (%s)',
    (line, expectedQty) => {
      const trade = parseTradesFromText(line, { fallbackDate: '2026-04-26' }).trades[0]
      expect(trade.qty).toBe(expectedQty) // full number, not 60 / 1234
      expect(trade.price).toBeNull() // no fabricated price: a missing one is missing, never 0
      expect(trade.confidence).toBe('low')
    }
  )

  // SWEEP-33 R2 (Codex R1): an overlong numeric token must NOT be split into a fabricated 6-digit code
  // + qty/price — that produced an apply-eligible trade with a wrong code ("2330123 100" → code 233012).
  it.each(['買 2330123 100', '買 23301234 100'])(
    'does not fabricate a code/qty split from an overlong numeric token (%s)',
    (line) => {
      const parsed = parseTradesFromText(line, { fallbackDate: '2026-04-26' })
      expect(parsed.trades).toEqual([]) // unparseable → surfaced, not a mis-split
    }
  )

  // SWEEP-33 R2 (Qwen F1/F3/F2): a missing OR explicit-zero price makes the ROW and the TOP-LEVEL
  // parse low-confidence: a priceless line must never read as medium.
  it.each([
    ['買 2330 100股 0', 100], // explicit zero price
    ['買 2330 600', 600], // integer qty, no price
  ])('flags a missing/zero price as low confidence at row and parse level (%s)', (line, qty) => {
    const parsed = parseTradesFromText(line, { fallbackDate: '2026-04-26' })
    expect(parsed.trades[0]).toMatchObject({ qty, price: null, confidence: 'low' })
    expect(parsed.confidence).toBe('low') // top-level, not just the row
  })

  // SWEEP-33 R2 (Qwen F5): a figure with both thousands commas and decimals stays in one piece.
  it.each([
    ['買 2330 1,500.25 605', 605, 1500.25],
    ['買 2330 12,345.67 600', 600, 12345.67],
  ])('parses comma/decimal qty and price without mis-splitting (%s)', (line, qty, price) => {
    expect(parseTradesFromText(line, { fallbackDate: '2026-04-26' }).trades[0]).toMatchObject({
      qty,
      price,
    })
  })

  // SWEEP-33 R2/R3 (Codex + Qwen R2): unhandled trailing content (a note, garbage, or a same-line
  // second trade the line parser can't take) surfaces as low confidence — at the ROW *and* the
  // top-level parse (R3 invariant: top-level confidence never exceeds the weakest row) — rather than
  // being silently dropped or read as a confident medium parse.
  it.each(['買 2330 100股 950 foo', '買 2330 100股 950元 2454 10 1200'])(
    'flags a line with unconsumed trailing content as low confidence at row AND parse level (%s)',
    (line) => {
      const parsed = parseTradesFromText(line, { fallbackDate: '2026-04-26' })
      // the valid leading trade is kept (not silently dropped), just flagged for review...
      expect(parsed.trades[0]).toMatchObject({ qty: 100, price: 950, confidence: 'low' })
      // ...and the top-level confidence mirrors it — R2 wrongly read 'medium' here (price/action fine)
      expect(parsed.confidence).toBe('low')
    }
  )

  // PD wave 1 A2: "1張" used to become 1 share at price 0, and any line that did not start with the
  // direction or a code was dropped without a word.
  describe('broker wordings (A2)', () => {
    const FALLBACK = { fallbackDate: '2026/12/19' }

    it.each([
      ['買進 2330 台積電 1張 @ 950', '買進', '2330', '台積電', 1000, 950],
      ['買進 2330 1張 950', '買進', '2330', '2330', 1000, 950],
      ['買 2330 台積電 2張 950元', '買進', '2330', '台積電', 2000, 950],
      ['2330 台積電 買進 1張 950', '買進', '2330', '台積電', 1000, 950],
      ['台積電(2330) 買進 1張 950元', '買進', '2330', '台積電', 1000, 950],
      ['台積電（2330）現股買進 １，０００股 成交價 950', '買進', '2330', '台積電', 1000, 950],
      ['現股買進 台積電 2330 1,000股 成交均價 950.5 元', '買進', '2330', '台積電', 1000, 950.5],
      ['現買 2330 台積電 3張 @949', '買進', '2330', '台積電', 3000, 949],
      ['零股買進 2330 台積電 37股 949.5', '買進', '2330', '台積電', 37, 949.5],
      ['2330 台積電 零股 賣出 37 股 949.5', '賣出', '2330', '台積電', 37, 949.5],
      ['現股賣出 奇鋐 3017 2 張 1,905 元', '賣出', '3017', '奇鋐', 2000, 1905],
      ['賣出 國泰永續高股息00878 10張 23.15', '賣出', '00878', '國泰永續高股息', 10000, 23.15],
      ['買進 0050 元大台灣50 1張 180', '買進', '0050', '元大台灣50', 1000, 180],
      ['買 00637L 元大滬深300正2 2張 18.99', '買進', '00637L', '元大滬深300正2', 2000, 18.99],
      ['買進2330台積電1張950元', '買進', '2330', '台積電', 1000, 950],
      ['買進 2330 台積電 1張(1,000股) 950', '買進', '2330', '台積電', 1000, 950],
      ['買進 2330 台積電 1仟股 950', '買進', '2330', '台積電', 1000, 950],
      ['買進,2330,台積電,1000,950.5', '買進', '2330', '台積電', 1000, 950.5],
      ['買進 100 股 台積電 2330 @ 950', '買進', '2330', '台積電', 100, 950],
      ['買進 2330 台積電 950元 1張 共 950,000元', '買進', '2330', '台積電', 1000, 950],
      [
        '買賣別:買進 股票代號:2330 股票名稱:台積電 成交股數:1,000 成交價格:950',
        '買進',
        '2330',
        '台積電',
        1000,
        950,
      ],
      [
        '【成交回報】買進 台積電(2330) 1張 成交價 950 委託書號 A1234',
        '買進',
        '2330',
        '台積電',
        1000,
        950,
      ],
      [
        '台積電(2330) 現股買進 委託 2張 成交 1張 成交價 950元 未成交 1張',
        '買進',
        '2330',
        '台積電',
        1000,
        950,
      ],
    ])('reads %s', (line, action, code, name, qty, price) => {
      const parsed = parseTradesFromText(line, FALLBACK)
      expect(parsed.rowWarnings).toEqual([])
      expect(parsed.trades).toEqual([
        expect.objectContaining({
          action,
          code,
          name,
          qty,
          qtyUnit: 'shares',
          price,
          needsActionConfirmation: false,
          confidence: 'medium',
        }),
      ])
    })

    it('reads date, time, fee and tax without mistaking them for the quantity or the price', () => {
      expect(
        parseTradesFromText(
          '2026/12/18 09:05:12 賣出 2330 台積電 1張 @950 手續費 1,353元 交易稅 2,850元 成交金額 950,000元',
          FALLBACK
        ).trades[0]
      ).toMatchObject({
        date: '2026/12/18',
        time: '09:05:12',
        action: '賣出',
        qty: 1000,
        price: 950,
        fee: 1353,
        tax: 2850,
      })
      expect(
        parseTradesFromText('115年12月18日 買進 2330 台積電 1張 950', FALLBACK).trades[0]
      ).toMatchObject({ date: '2026/12/18', qty: 1000, price: 950 })
    })

    it.each([
      ['買進 2330 台積電 1張', { qty: 1000, price: null }, '讀不出成交價'],
      ['買進 2330 台積電 @950', { qty: null, price: 950 }, '讀不出股數'],
      ['買進 2330 0股 950', { qty: null, price: 950 }, '讀不出股數'],
      ['買進 2330 100,950', { qty: 100950, price: null }, '讀不出成交價'],
    ])('keeps %s for completion and names what is missing', (line, fields, issue) => {
      const parsed = parseTradesFromText(line, FALLBACK)
      expect(parsed.trades[0]).toMatchObject({ code: '2330', ...fields, confidence: 'low' })
      expect(parsed.rowWarnings[0].issues.join()).toContain(issue)
      expect(parsed.confidence).toBe('low')
    })

    it.each([
      ['買進 台積電 1張 950', '沒有股票代號'],
      ['買進 台積電 1000 950', '沒有股票代號'],
      ['買進 台積電 1250 1張', '看不出哪個數字是股票代號'],
      ['買進 2330 台積電', '讀不出股數和成交價'],
      ['買進,2330,台積電,1,000,950', '逗號'],
      ['買 2330 1張 950 賣 2454 1張 1200', '請分成兩行'],
      ['買 2330 1張 950 2454 2張 1200', '兩個不同的股數'],
      ['委託買進 2330 台積電 1張 950', '不是成交'],
      ['買進 2330 台積電 1張 950 未成交', '不是成交'],
      ['庫存 2330 台積電 3張 均價 900', '不是成交'],
    ])('reports %s as unreadable instead of guessing', (line, reason) => {
      const parsed = parseTradesFromText(`您好\n${line}`, FALLBACK)
      expect(parsed.trades).toEqual([])
      expect(parsed.rowWarnings).toHaveLength(1)
      const [issue] = parsed.rowWarnings[0].issues
      expect(issue).toContain('第 2 行讀不出來，沒有列入')
      expect(issue).toContain(line)
      expect(issue).toContain(reason)
    })

    it('never returns 0 for a quantity or a price, whatever the line', () => {
      const lines = ['買 2330 100 0', '買 2330 0 950', '買進 2330 0張 0元', '買 2330 600']
      for (const line of lines) {
        for (const trade of parseTradesFromText(line, FALLBACK).trades) {
          expect(trade.qty, line).not.toBe(0)
          expect(trade.price, line).not.toBe(0)
        }
      }
    })

    it('keeps the readable rows and lists the unreadable one', () => {
      const parsed = parseTradesFromText(
        '買進 2330 台積電 1張 950\n買進 聯發科 1張 1200\n賣出 3017 奇鋐 500股 1905',
        FALLBACK
      )
      expect(parsed.trades.map((trade) => [trade.code, trade.qty, trade.price])).toEqual([
        ['2330', 1000, 950],
        ['3017', 500, 1905],
      ])
      expect(parsed.rowWarnings.map((warning) => warning.issues[0])).toEqual([
        expect.stringContaining('第 2 行讀不出來'),
      ])
      expect(parsed.confidence).toBe('low')
    })

    it('uses the lot unit from a pasted table header, and says so', () => {
      const parsed = parseTradesFromText(
        '代號 名稱 買賣 張數 價格\n2330 台積電 買進 1 950\n2454 聯發科 賣出 2 1,250',
        FALLBACK
      )
      expect(parsed.trades.map((trade) => [trade.code, trade.qty, trade.price])).toEqual([
        ['2330', 1000, 950],
        ['2454', 2000, 1250],
      ])
      expect(parsed.rowWarnings[0].issues).toContain('表頭寫的是張，已換算成股')
    })

    it('asks for the direction on a short sale instead of recording an ordinary sale', () => {
      expect(parseTradesFromText('融券賣出 2330 台積電 1張 950', FALLBACK).trades[0]).toMatchObject(
        { action: '', needsActionConfirmation: true, qty: 1000, price: 950 }
      )
    })

    it('warns when a date cannot be read instead of silently using today', () => {
      const parsed = parseTradesFromText('7/4/2026 買 2330 台積電 1張 950', FALLBACK)
      expect(parsed.trades[0].date).toBe('2026/12/19')
      expect(parsed.rowWarnings.flatMap((warning) => warning.issues)).toContain(
        '日期無法解析，已用今天'
      )
    })
  })

  // PR #45 review: a pasted line must never give a swapped or wrong quantity or price without a word.
  describe('quantity and price that could be swapped (M1)', () => {
    const FALLBACK = { fallbackDate: '2026/12/24' }
    const HOW_TO_WRITE = '分不出哪個是股數、哪個是價格，請寫成 1000股 950元'
    const read = (text) => parseTradesFromText(text, FALLBACK)
    const figures = (parsed) =>
      parsed.trades.map((trade) => [trade.action, trade.code, trade.qty, trade.price])
    const issues = (parsed) => parsed.rowWarnings.flatMap((warning) => warning.issues).join('\n')

    it.each([
      '買進 2330 1000 x 950',
      '買進 2330 1000x950',
      '買進 2330 1000 X 950',
      '買進 2330 1000×950',
      '買進 2330 1000 * 950',
      '買進 2330 1000*950',
      '買進 2330 950 x 1000',
      '買進 2330 x1000 950',
      '買 2330 100 950',
      '買進,2330,台積電,1000,950',
      '2330 台積電 買進 950 1,000',
      '買 2330 1000 950 共 950,000元',
      '買 2330 1000 950 950000',
      '買 2454 200.5 1250.5',
      '買 2330 1000 最低 950.5',
      '買 2330 1000 950.5 1354',
      '買 2330 1張 x 2 @950',
    ])('refuses %s and says how to write it', (line) => {
      const parsed = read(line)
      expect(parsed.trades).toEqual([])
      expect(issues(parsed)).toContain(HOW_TO_WRITE)
    })

    it('reads the way of writing that the refusal suggests', () => {
      const parsed = read('買進 2330 1000股 950元')
      expect(figures(parsed)).toEqual([['買進', '2330', 1000, 950]])
      expect(parsed.rowWarnings).toEqual([])
    })

    it.each([
      ['賣 00919 23.50 10,000', ['賣出', '00919', 10000, 23.5]],
      ['2330 台積電 買進 950.00 1,000', ['買進', '2330', 1000, 950]],
      ['2330 台積電 950.5 買進 1000', ['買進', '2330', 1000, 950.5]],
      ['買 2330 1000 950.5', ['買進', '2330', 1000, 950.5]],
      ['買 2330 1000 x 950.5', ['買進', '2330', 1000, 950.5]],
      ['買 2330 950.5*1000', ['買進', '2330', 1000, 950.5]],
      ['買 2330 950.50 1,000 950,500', ['買進', '2330', 1000, 950.5]],
    ])('takes the figure with decimals as the price in %s', (line, expected) => {
      const parsed = read(line)
      expect(figures(parsed)).toEqual([expected])
      expect(parsed.rowWarnings).toEqual([])
    })

    it.each([
      ['買進 2330 1張 x 950', 1000],
      ['買進 2330 1張x950', 1000],
      ['買進 2330 950 * 1張', 1000],
      ['買進 2330 950元 x 1000', 1000],
      ['買進 2330 1000 X @950', 1000],
      ['買進 2330 1000股×950', 1000],
    ])('uses the unit or the label on one side of the sign in %s', (line, qty) => {
      const parsed = read(line)
      expect(figures(parsed)).toEqual([['買進', '2330', qty, 950]])
      expect(parsed.rowWarnings).toEqual([])
    })

    it.each([
      '買進 2330 台積電 數量：1 (張) 成交價：950',
      '買進 2330 台積電 數量(張)：1 成交價：950',
      '買進 2330 台積電 數量 (張)：1 成交價(元)：950',
      '買進 2330 台積電 數量：1 單位：張 成交價：950 (元)',
      '買進 2330 台積電 1 (張) @ 950',
      '買進 2330 台積電 股數：1,000 (股) 成交價：950',
    ])('recognises the unit next to the label in %s', (line) => {
      const parsed = read(line)
      expect(figures(parsed)).toEqual([['買進', '2330', 1000, 950]])
      expect(parsed.rowWarnings).toEqual([])
      expect(parsed.confidence).toBe('medium')
    })

    it('takes the column order from the header above the lines, and only from there', () => {
      expect(
        figures(read('代號 名稱 買賣 價格 股數\n2330 台積電 買 950 2000\n2454 聯發科 賣 1,250 500'))
      ).toEqual([
        ['買進', '2330', 2000, 950],
        ['賣出', '2454', 500, 1250],
      ])
      expect(
        figures(read('代號 名稱 買賣 成交股數 成交價 金額\n2330 台積電 買 2000 950 1,900,000'))
      ).toEqual([['買進', '2330', 2000, 950]])
      expect(figures(read('代號 名稱 買賣 股數(張) 價格\n2330 台積電 買 2 950'))).toEqual([
        ['買進', '2330', 2000, 950],
      ])
      expect(figures(read('單位：千股\n代號 名稱 買賣 數量 價格\n2330 台積電 買 2 950'))).toEqual([
        ['買進', '2330', 2000, 950],
      ])
      // No header yet, a header that is prose, and a row with a column too many.
      for (const text of [
        '2330 台積電 買 950 2000\n代號 名稱 買賣 價格 股數',
        '以下是買賣的股數和價格\n2330 台積電 買 950 2000',
        '代號 名稱 買賣 價格 股數\n2330 台積電 買 950 2000 1354',
      ]) {
        const parsed = read(text)
        expect(parsed.trades, text).toEqual([])
        expect(issues(parsed), text).toContain(HOW_TO_WRITE)
      }
    })

    it('refuses a fraction of a share under a header', () => {
      const parsed = read('代號 名稱 買賣 股數 價格\n2330 台積電 買 23.5 10,000')
      expect(parsed.trades).toEqual([])
      expect(issues(parsed)).toContain('股數不是整數')
    })

    it('refuses a fraction as the quantity when only the price is labelled', () => {
      const parsed = read('買進 2330 23.5 @ 950')
      expect(parsed.trades).toEqual([])
      expect(issues(parsed)).toContain('股數不是整數')
    })

    it.each([
      ['2330 買 兩張 950', 2000],
      ['買進 2330 台積電 一張 950', 1000],
      ['買進十張 2330 台積電 950元', 10000],
      ['買 2330 五股 @950', 5],
    ])('reads the Chinese numeral in %s', (line, qty) => {
      const parsed = read(line)
      expect(figures(parsed)).toEqual([['買進', '2330', qty, 950]])
      expect(parsed.rowWarnings).toEqual([])
    })

    it.each([
      '2330 買 半張 950',
      '2330 買 十二張 950',
      '2330 買 兩張半 950',
      '2330 買 1張半 950',
      '2330 買 五百股 950',
      '2330 買 一○○股 950',
      '2330 台積電兩張 買 950',
      '2330 買 3萬股 950',
      '2330 買 1千張 950',
    ])('refuses %s instead of reading 950 as shares', (line) => {
      const parsed = read(line)
      expect(parsed.trades).toEqual([])
      expect(issues(parsed)).toContain('數量請用阿拉伯數字寫，例如 2張 或 500股')
    })

    it('does not mistake a stock name that ends in a numeral for a quantity', () => {
      expect(figures(read('買進 1216 統一 1張 70\n買進 1216 統一 張數 1 價格 70'))).toEqual([
        ['買進', '1216', 1000, 70],
        ['買進', '1216', 1000, 70],
      ])
      // 零股 is a kind of trade, and 張 in brackets with more behind it is a person.
      expect(figures(read('買進 2330 台積電 零股 37股 949.5'))).toEqual([
        ['買進', '2330', 37, 949.5],
      ])
      expect(figures(read('買進 2330 台積電 1000 @950 (張先生)'))).toEqual([
        ['買進', '2330', 1000, 950],
      ])
      expect(figures(read('買進 00981A 主動統一台股增長 1000 @ 20'))).toEqual([
        ['買進', '00981A', 1000, 20],
      ])
    })

    it('says so when the only number was taken as shares', () => {
      expect(issues(read('買 2330 950'))).toContain('只有一個數字，先當成股數')
      // A figure with decimals can only be the price.
      const parsed = read('買 2330 950.5')
      expect(parsed.trades[0]).toMatchObject({ qty: null, price: 950.5, confidence: 'low' })
      expect(issues(parsed)).toContain('讀不出股數')
    })

    it('warns about words it could not read when nothing else is wrong with the line', () => {
      const parsed = read('買進 2330 台積電 1張 950 老王推薦')
      expect(figures(parsed)).toEqual([['買進', '2330', 1000, 950]])
      expect(parsed.rowWarnings).toEqual([
        expect.objectContaining({
          code: '2330',
          issues: ['這行有沒讀懂的字，請核對股數和價格'],
        }),
      ])
      expect(issues(read('買進 2330 台積電 1張 老王推薦'))).not.toContain('沒讀懂的字')
    })
  })

  describe('a total that looks like a stock code (m6)', () => {
    const read = (text) => parseTradesFromText(text, { fallbackDate: '2026/12/24' })

    it.each([
      '115/12/23 台積電 現股買進 950.00 1,000 950,000 1,354',
      '115/12/23 台積電 現股買進 950.00 1000 950000 1354',
      '台積電 買進 1000股 950元 950000',
      '台積電 買進 1張 @950 (950,000)',
      '950000 台積電 買進 1000股 950元',
      '台積電 買進 95.00 500 47,500',
      '台積電 買進 95.00 37 3515',
    ])('does not take the total for a code in %s', (line) => {
      const parsed = read(line)
      expect(parsed.trades).toEqual([])
      expect(parsed.rowWarnings[0].issues[0]).toContain('沒有股票代號')
    })

    it('does not take a fee for a code when the line names a stock without one', () => {
      const parsed = read('115/12/23 台積電 現股買進 950.00 1,000 1354')
      expect(parsed.trades).toEqual([])
      expect(parsed.rowWarnings[0].issues[0]).toContain('看不出哪個數字是股票代號')
    })

    it('still reads the same statement line once the code is there', () => {
      const parsed = read('115/12/23 2330 台積電 現股買進 950.00 1,000 950,000 1,354')
      expect(parsed.trades[0]).toMatchObject({
        code: '2330',
        name: '台積電',
        qty: 1000,
        price: 950,
      })
      expect(parsed.rowWarnings[0].issues.join()).toContain('還有沒讀到的數字')
    })

    it.each([
      ['買進 2330 2,330 950.5', '2330', 2330, 950.5],
      ['買進 006208 100股 62.08', '006208', 100, 62.08],
      ['買進 台積電 2330 100股 23.3', '2330', 100, 23.3],
      ['1. 09:05 買進 2330 100股 23.3', '2330', 100, 23.3],
    ])('keeps a real code that happens to match a figure in %s', (line, code, qty, price) => {
      expect(read(line).trades).toEqual([expect.objectContaining({ code, qty, price })])
    })
  })

  it('does not treat stock symbols containing s as sell orders', () => {
    const parsed = parseTradesFromText('TSMC 100 @ 950', {
      fallbackDate: '2026-04-26',
    })

    expect(parsed.confidence).toBe('low')
    expect(parsed.trades[0]).toMatchObject({
      action: '',
      code: 'TSMC',
      qty: 100,
      price: 950,
      needsActionConfirmation: true,
    })
  })

  it('extracts leading and trailing trade dates from pasted text', () => {
    const leading = parseTradesFromText('115/06/13 賣 2330 台積電 100 股 @ 950', {
      fallbackDate: '2026-04-26',
    })
    const trailing = parseTradesFromText('買 2454 聯發科 200 股 @ 1250 20260614', {
      fallbackDate: '2026-04-26',
    })

    expect(leading.trades[0]).toMatchObject({
      action: '賣出',
      code: '2330',
      date: '2026/06/13',
    })
    expect(trailing.trades[0]).toMatchObject({
      action: '買進',
      code: '2454',
      date: '2026/06/14',
    })
  })

  it('SWEEP-40 R3: handles Western trailing-year dates in a pasted line (leading & trailing), never 19xx', () => {
    // LINE_DATE_PATTERN mirrors the tradeParseUtils fix: a 4-digit trailing year is grabbed WHOLE (not
    // truncated), so an unambiguous date parses and an ambiguous one falls back — never a silent 19xx date.
    // unambiguous (13 > 12 → D/M/YYYY), both leading and trailing in the line
    expect(
      parseTradesFromText('13/4/2026 買 2330 100股 950', { fallbackDate: '2026/01/02' }).trades[0]
        ?.date
    ).toBe('2026/04/13')
    expect(
      parseTradesFromText('買 2330 100股 950 13/4/2026', { fallbackDate: '2026/01/02' }).trades[0]
        ?.date
    ).toBe('2026/04/13')
    expect(
      parseTradesFromText('買 2330 100股 950 12/25/2025', { fallbackDate: '2026/01/02' }).trades[0]
        ?.date
    ).toBe('2025/12/25')
    // ambiguous (both fields ≤ 12) → fall back to the given date, NEVER a 19xx mangle
    for (const line of ['買 2330 100股 950 7/4/2026', '7/4/2026 買 2330 100股 950']) {
      const date = parseTradesFromText(line, { fallbackDate: '2026/01/02' }).trades[0]?.date
      expect(date).not.toMatch(/^19\d\d/)
      expect(date).toBe('2026/01/02')
    }
    // existing ROC / YYYY-leading pasted dates are unchanged
    expect(
      parseTradesFromText('買 2330 100股 950 115/06/13', { fallbackDate: '2026/01/02' }).trades[0]
        ?.date
    ).toBe('2026/06/13')
  })

  it('parses UTF-8 broker CSV with BOM, quoted commas, optional costs, and skipped holds', () => {
    const parsed = parseTradeCsv(
      [
        '\uFEFF成交日期,買賣別,股票代號,股票名稱,成交股數,成交價,手續費,交易稅,成交金額',
        '115/06/13,買進,2330,"台積電,普通股","1,000",950,20,0,"950,000"',
        '2026/06/14,sell,2454,聯發科,500,"1,250",15,75,"625,000"',
        '2026/06/14,hold,2317,鴻海,1000,180,0,0,180000',
      ].join('\r\n'),
      { fallbackDate: '2026-04-26' }
    )

    expect(parsed.note).toContain('1 筆庫存(非成交)已略過')
    expect(parsed.trades).toEqual([
      expect.objectContaining({
        action: '買進',
        code: '2330',
        name: '台積電,普通股',
        qty: 1000,
        price: 950,
        date: '2026/06/13',
        fee: 20,
        tax: 0,
        amount: 950000,
      }),
      expect.objectContaining({
        action: '賣出',
        code: '2454',
        name: '聯發科',
        qty: 500,
        price: 1250,
        date: '2026/06/14',
        fee: 15,
        tax: 75,
        amount: 625000,
      }),
    ])
  })

  it('detects and parses Big5 broker CSV bytes', () => {
    const decoded = decodeTradeTextBuffer(BIG5_BROKER_CSV_BYTES)
    const parsed = parseTradeCsv(decoded.text, { fallbackDate: '2026-04-26' })

    expect(decoded.encoding).toBe('big5')
    expect(decoded.text).toContain('成交日期')
    expect(parsed.trades[0]).toMatchObject({
      action: '買進',
      code: '2330',
      name: '台積電',
      qty: 1000,
      price: 950,
      date: '2026/06/13',
    })
  })

  it('converts explicit lot quantities to shares with row warnings', () => {
    const fromHeader = parseTradeCsv(
      '交易日期,side,代號,名稱,成交張數,單價\n115/06/14,buy,00637l,滬深300正2,2,18.99',
      { fallbackDate: '2026-04-26' }
    )
    const fromValue = parseTradeCsv(
      '交易日期,side,代號,名稱,數量,單價\n115/06/14,現賣,2454,聯發科,1張,1250',
      { fallbackDate: '2026-04-26' }
    )

    expect(fromHeader.trades[0]).toMatchObject({ code: '00637L', qty: 2000 })
    expect(fromHeader.rowWarnings[0]?.issues).toContain('表頭寫的是張，已換算成股')
    expect(fromValue.trades[0]).toMatchObject({ action: '賣出', code: '2454', qty: 1000 })
    expect(fromValue.rowWarnings[0]?.issues).toContain(
      '股數欄位疑似以張為單位，已乘以 1000，請確認'
    )
  })

  it('does not multiply a shares column merely because its label mentions whole lots', () => {
    const parsed = parseTradeCsv(
      '成交日期,買賣別,股票代號,成交股數(零股/整張),成交價\n2026/07/17,買進,2330,100,950',
      { fallbackDate: '2026/07/17' }
    )

    expect(parsed.trades[0]).toMatchObject({ code: '2330', qty: 100, qtyUnit: 'shares' })
    expect(parsed.rowWarnings).toEqual([])
  })

  it('prefers the exact fill quantity header over an earlier remaining-balance header', () => {
    const parsed = parseTradeCsv(
      '成交日期,買賣別,股票代號,剩餘股數,成交股數,成交價\n2026/07/17,買進,2330,9999,100,950',
      { fallbackDate: '2026/07/17' }
    )

    expect(parsed.trades[0]).toMatchObject({ code: '2330', qty: 100 })
  })

  it('uses a negative signed quantity as sell direction and keeps its absolute shares', () => {
    const parsed = parseTradeCsv('成交日期,股票代號,成交股數,成交價\n2026/07/18,2330,-100,960', {
      fallbackDate: '2026/07/18',
    })

    expect(parsed.trades[0]).toMatchObject({
      action: '賣出',
      code: '2330',
      qty: 100,
      qtyUnit: 'shares',
      needsActionConfirmation: false,
    })
    expect(parsed.rowWarnings).toEqual([])
  })

  it('keeps a quoted field with an embedded newline as one row (Qwen Batch B #3)', () => {
    // A broker CSV whose 名稱 cell is quoted and spans two lines must NOT split
    // into two rows. Locks the quoted-newline path the parser already handles.
    const parsed = parseTradeCsv(
      '交易日期,side,代號,名稱,成交股數,單價\n115/06/13,buy,2330,"台積電\n普通股",1000,950',
      { fallbackDate: '2026-04-26' }
    )
    expect(parsed.trades).toHaveLength(1)
    expect(parsed.trades[0]).toMatchObject({ code: '2330', qty: 1000, price: 950 })
    expect(parsed.trades[0].name).toContain('台積電')
  })

  it('isolates a lone quote to one structured row error without swallowing the next row', () => {
    const parsed = parseTradeCsv(
      [
        '成交日期,買賣別,股票代號,股票名稱,成交股數,成交價,備註',
        '2026/07/17,買進,2330,台積電,100,950,備註"錯字,後欄',
        '2026/07/18,買進,2454,聯發科,200,1200,正常',
      ].join('\n'),
      { fallbackDate: '2026/07/18' }
    )

    expect(parsed.trades).toEqual([
      expect.objectContaining({
        sourceRowId: 'csv-row-3',
        sourceIndex: 1,
        code: '2454',
        qty: 200,
        price: 1200,
      }),
    ])
    expect(parsed.rowWarnings).toEqual([
      expect.objectContaining({
        errorCode: 'trade_csv_malformed_quote',
        sourceRowId: 'csv-row-2',
        sourceIndex: 0,
        issues: ['CSV 引號格式錯誤，該列已略過'],
      }),
    ])
  })

  it('throws a trusted error when CSV headers miss required fields', () => {
    expect(() =>
      parseTradeCsv('交易日期,買賣別,股票名稱,成交股數\n115/06/13,買進,台積電,1000', {
        fallbackDate: '2026-04-26',
      })
    ).toThrow('無法辨識 CSV 欄位（需含 代號/股數/價格）')

    try {
      parseTradeCsv('交易日期,買賣別,股票名稱,成交股數\n115/06/13,買進,台積電,1000', {
        fallbackDate: '2026-04-26',
      })
    } catch (error) {
      expect(error).toMatchObject({
        publicMessage: expect.stringContaining(
          '偵測到的 header：交易日期、買賣別、股票名稱、成交股數'
        ),
      })
    }
  })

  it('routes table-like pasted text through CSV parsing', () => {
    const parsed = parseTradesFromText(
      '成交日期\t買賣別\t股票代號\t股票名稱\t成交股數\t成交價\n115/06/13\t買進\t2330\t台積電\t1000\t950',
      { fallbackDate: '2026-04-26' }
    )

    expect(parsed.trades[0]).toMatchObject({
      action: '買進',
      code: '2330',
      name: '台積電',
      qty: 1000,
      price: 950,
      date: '2026/06/13',
    })
  })

  it('keeps multi-row free text with thousands commas on the line-parser route', () => {
    const parsed = parseTradesFromText('買 2330 1,000,000 950.5\n賣 2330 500,000 960.5', {
      fallbackDate: '2026/07/18',
    })

    expect(parsed.trades).toEqual([
      expect.objectContaining({ action: '買進', code: '2330', qty: 1000000, price: 950.5 }),
      expect.objectContaining({ action: '賣出', code: '2330', qty: 500000, price: 960.5 }),
    ])
    expect(parsed.note).toBe('文字解析')
  })

  it('builds a manual trade parse result', () => {
    const parsed = buildManualTrade({
      code: '2454',
      name: '聯發科',
      action: '賣出',
      qty: '2',
      price: '1250',
      tradeDate: '115/06/13',
    })

    expect(parsed.trades[0]).toMatchObject({
      action: '賣出',
      code: '2454',
      name: '聯發科',
      qty: 2,
      price: 1250,
      date: '2026/06/13',
    })
  })

  it('A-2: retains full HH:MM:SS timestamps from pasted text, CSV, and Tab tables', () => {
    const textParsed = parseTradesFromText(
      [
        '2026/12/23 13:00:05 買進 2330 台積電 1000股 110元',
        '2026/12/23 09:05:01 賣出 2330 台積電 1000股 120元',
      ].join('\n'),
      { fallbackDate: '2026/12/23' }
    )
    expect(textParsed.trades.map((t) => t.time)).toEqual(['13:00:05', '09:05:01'])

    const csvParsed = parseTradeCsv(
      [
        '成交日期,成交時間,代號,名稱,買賣,股數,成交價',
        '2026/12/23,13:00:05,2330,台積電,買進,1000,110',
        '2026/12/23,09:05:01,2330,台積電,賣出,1000,120',
      ].join('\n'),
      { fallbackDate: '2026/12/23' }
    )
    expect(csvParsed.trades.map((t) => ({ date: t.date, time: t.time }))).toEqual([
      { date: '2026/12/23', time: '13:00:05' },
      { date: '2026/12/23', time: '09:05:01' },
    ])

    const tabParsed = parseTradesFromText(
      [
        '成交日期\t時間\t代號\t名稱\t買賣\t股數\t成交價',
        '2026/12/23\t13:00:05\t2330\t台積電\t買進\t1000\t110',
        '2026/12/23\t09:05:01\t2330\t台積電\t賣出\t1000\t120',
      ].join('\n'),
      { fallbackDate: '2026/12/23' }
    )
    expect(tabParsed.trades.map((t) => ({ date: t.date, time: t.time }))).toEqual([
      { date: '2026/12/23', time: '13:00:05' },
      { date: '2026/12/23', time: '09:05:01' },
    ])
  })

  it('Minor 6: keeps placeholder dashes in CSV amount/fee/tax columns as null, not 0', () => {
    const parsed = parseTradeCsv(
      [
        '成交日期,代號,名稱,買賣,股數,成交價,手續費,交易稅,成交金額',
        '2026/12/23,2330,台積電,買進,1000,110,--,-,--',
      ].join('\n'),
      { fallbackDate: '2026/12/23' }
    )
    expect(parsed.trades[0]).toMatchObject({
      code: '2330',
      amount: null,
      fee: null,
      tax: null,
    })
  })

  it('minor 4 (補充二): explains 融券 when pasted text is a short sale', () => {
    const parsed = parseTradesFromText('融券賣出 2330 台積電 1張 950', {
      fallbackDate: '2026/12/23',
    })
    expect(parsed.trades[0]).toMatchObject({
      action: '',
      needsActionConfirmation: true,
      financing: '融券',
    })
    expect(parsed.rowWarnings[0]?.issues?.join(' ')).toContain('融券')
    expect(parsed.rowWarnings[0]?.issues?.join(' ')).toContain('選賣出會從現股扣')
  })

  it('PD-83: preserves 融資 and 融券 across text and CSV parsers and warns about deducting spot shares', () => {
    const textMargin = parseTradesFromText('融資買進 2330 台積電 1張 950', {
      fallbackDate: '2026/12/23',
    })
    expect(textMargin.trades[0]).toMatchObject({
      action: '買進',
      financing: '融資',
      needsActionConfirmation: false,
    })

    const csvParsed = parseTradeCsv(
      [
        '成交日期,種類,代號,名稱,買賣,股數,成交價',
        '2026/12/23,融資,2330,台積電,買進,1000,950',
        '2026/12/23,融券,2317,鴻海,賣出,1000,180',
      ].join('\n'),
      { fallbackDate: '2026/12/23' }
    )
    expect(csvParsed.trades[0]).toMatchObject({
      action: '買進',
      code: '2330',
      financing: '融資',
    })
    expect(csvParsed.trades[1]).toMatchObject({
      action: '',
      code: '2317',
      financing: '融券',
      needsActionConfirmation: true,
    })
    expect(csvParsed.rowWarnings.map((w) => w.issues.join(' ')).join(' ')).toContain(
      '選賣出會從現股扣'
    )
  })

  it('m03: does not tag 外資買進, 外資賣超, or 投資買進 as 融資 while still tagging 融資買進, 資買, 資賣', () => {
    for (const [line, expectedAction, expectedFinancing] of [
      ['2330 台積電 外資買進 1張 950', '買進', undefined],
      ['2454 聯發科 投資買進 1張 1200', '買進', undefined],
      ['融資買進 2330 台積電 1張 950', '買進', '融資'],
      ['資買 2317 鴻海 1張 180', '買進', '融資'],
      ['資賣 2454 聯發科 1張 1200', '賣出', '融資'],
    ]) {
      const parsed = parseTradesFromText(line, { fallbackDate: '2026/12/26' })
      expect(parsed.trades[0]?.action, line).toBe(expectedAction)
      expect(parsed.trades[0]?.financing, line).toBe(expectedFinancing)
    }

    // `外資賣超` in free text is rejected as non-trade (not mis-tagged as 融資).
    const foreignSellText = parseTradesFromText('2317 鴻海 外資賣超 1張 180', {
      fallbackDate: '2026/12/26',
    })
    expect(foreignSellText.trades[0]?.financing).toBeUndefined()

    const csvParsed = parseTradeCsv(
      [
        '成交日期,種類,代號,名稱,買賣,股數,成交價,備註',
        '2026/12/26,,2330,台積電,買進,1000,950,外資買進',
        '2026/12/26,,2317,鴻海,賣出,1000,180,外資賣超',
        '2026/12/26,,2454,聯發科,買進,1000,1200,投資買進',
        '2026/12/26,融資買進,2330,台積電,買進,1000,950,',
        '2026/12/26,資買,2317,鴻海,買進,1000,180,',
        '2026/12/26,資賣,2454,聯發科,賣出,1000,1200,',
      ].join('\n'),
      { fallbackDate: '2026/12/26' }
    )
    expect(csvParsed.trades.map((t) => t.financing)).toEqual([
      undefined,
      undefined,
      undefined,
      '融資',
      '融資',
      '融資',
    ])
  })

  it('M-2 (補充二): CSV parses 上午/下午/AM/PM timestamps and keeps trade date', () => {
    const parsed = parseTradeCsv(
      [
        '成交日期,成交時間,代號,名稱,買賣,股數,成交價',
        '2026/12/23,上午 12:05,2330,台積電,買進,1000,110',
        '2026/12/23,下午 12:30,2330,台積電,買進,1000,110',
        '2026/12/23,下午 01:00,2330,台積電,賣出,1000,120',
        '2026/12/23,01:00 PM,2330,台積電,賣出,1000,120',
        '2026/12/23,午後 01:00,2330,台積電,賣出,1000,120',
      ].join('\n'),
      { fallbackDate: '2026/12/24' }
    )
    expect(parsed.trades.map((t) => ({ date: t.date, time: t.time }))).toEqual([
      { date: '2026/12/23', time: '00:05' },
      { date: '2026/12/23', time: '12:30' },
      { date: '2026/12/23', time: '13:00' },
      { date: '2026/12/23', time: '13:00' },
      { date: '2026/12/23', time: '' },
    ])
  })

  it('G5: does not guess a price from two money figures when share quantity is missing, blank, dash, or zero', () => {
    const FALLBACK = { fallbackDate: '2026/12/24' }
    for (const line of [
      '2330 買進 0.5元 100元',
      '2330 買進 股數:null 0.5元 100元',
      '2330 買進 股數:— 0.5元 100元',
      '2330 買進 — 0.5元 100元',
      '2330 買進 0股 0.5元 100元',
    ]) {
      const parsed = parseTradesFromText(line, FALLBACK)
      expect(parsed.trades, line).toEqual([])
      expect(parsed.rowWarnings.flatMap((w) => w.issues).join('\n'), line).toContain(
        '讀不出股數和成交價'
      )
    }

    // Decimal share count after explicit "股數:" hits the non-integer share guard rather than L785.
    const decimalQty = parseTradesFromText('2330 買進 股數: 0.5元 100元', FALLBACK)
    expect(decimalQty.trades).toEqual([])
    expect(decimalQty.rowWarnings.flatMap((w) => w.issues).join('\n')).toContain(
      '股數不是整數，請寫成 1000股 950元'
    )

    // With a valid comma-formatted share count ("1,080"), matching price × shares = total still works.
    expect(
      parseTradesFromText('2330 買進 1,080股 100元 108,000元', FALLBACK).trades[0]
    ).toMatchObject({
      code: '2330',
      action: '買進',
      qty: 1080,
      price: 100,
    })
    expect(parseTradesFromText('2330 買進 1,080股 0.5元 540元', FALLBACK).trades[0]).toMatchObject({
      code: '2330',
      action: '買進',
      qty: 1080,
      price: 0.5,
    })
  })
})
