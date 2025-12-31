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

  // SWEEP-33 (#56): a decimal in the share-count position must be captured WHOLE as qty, keeping the
  // real price — the old regex split "1500.25" into qty=1500 + price=0.25 and dropped the real 605
  // (an apply-eligible ~1000x money error).
  it('keeps the real price when the share count is a decimal (no 1000x mis-split)', () => {
    const parsed = parseTradesFromText('買 2330 1500.25 605', { fallbackDate: '2026-04-26' })
    expect(parsed.trades[0]).toMatchObject({ code: '2330', qty: 1500.25, price: 605 })
    expect(parsed.trades[0].price).not.toBe(0.25)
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
      expect(trade.price).toBe(0) // no fabricated price; 0 is flagged 成交價異常 downstream + not applied
      expect(trade.price).not.toBeNull() // sentinel is numeric 0 (downstream gates <= 0), never null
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
  // parse low-confidence, including the decimal-qty case — a priceless line must never read as medium.
  it.each([
    ['買 2330 100.5', 100.5], // decimal qty, no price
    ['買 2330 100 0', 100], // explicit zero price
    ['買 2330 600', 600], // integer qty, no price
  ])('flags a missing/zero price as low confidence at row and parse level (%s)', (line, qty) => {
    const parsed = parseTradesFromText(line, { fallbackDate: '2026-04-26' })
    expect(parsed.trades[0]).toMatchObject({ qty, price: 0, confidence: 'low' })
    expect(parsed.confidence).toBe('low') // top-level, not just the row
  })

  // SWEEP-33 R2 (Qwen F5): comma-thousands + decimal qty, and both sides decimal, keep the real price.
  it.each([
    ['買 2330 1,500.25 605', 1500.25, 605],
    ['買 2454 200.5 1250.5', 200.5, 1250.5],
    ['買 2330 12,345.67 600', 12345.67, 600],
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
  it.each(['買 2330 100 950 foo', '買 2330 100 950 2454 10 1200'])(
    'flags a line with unconsumed trailing content as low confidence at row AND parse level (%s)',
    (line) => {
      const parsed = parseTradesFromText(line, { fallbackDate: '2026-04-26' })
      // the valid leading trade is kept (not silently dropped), just flagged for review...
      expect(parsed.trades[0]).toMatchObject({ qty: 100, price: 950, confidence: 'low' })
      // ...and the top-level confidence mirrors it — R2 wrongly read 'medium' here (price/action fine)
      expect(parsed.confidence).toBe('low')
    }
  )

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
      parseTradesFromText('13/4/2026 買 2330 100 950', { fallbackDate: '2026/01/02' }).trades[0]
        ?.date
    ).toBe('2026/04/13')
    expect(
      parseTradesFromText('買 2330 100 950 13/4/2026', { fallbackDate: '2026/01/02' }).trades[0]
        ?.date
    ).toBe('2026/04/13')
    expect(
      parseTradesFromText('買 2330 100 950 12/25/2025', { fallbackDate: '2026/01/02' }).trades[0]
        ?.date
    ).toBe('2025/12/25')
    // ambiguous (both fields ≤ 12) → fall back to the given date, NEVER a 19xx mangle
    for (const line of ['買 2330 100 950 7/4/2026', '7/4/2026 買 2330 100 950']) {
      const date = parseTradesFromText(line, { fallbackDate: '2026/01/02' }).trades[0]?.date
      expect(date).not.toMatch(/^19\d\d/)
      expect(date).toBe('2026/01/02')
    }
    // existing ROC / YYYY-leading pasted dates are unchanged
    expect(
      parseTradesFromText('買 2330 100 950 115/06/13', { fallbackDate: '2026/01/02' }).trades[0]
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
    expect(fromHeader.rowWarnings[0]?.issues).toContain(
      '股數欄位疑似以張為單位，已乘以 1000，請確認'
    )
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
    const parsed = parseTradesFromText('買 2330 1,000,000 950\n賣 2330 500,000 960', {
      fallbackDate: '2026/07/18',
    })

    expect(parsed.trades).toEqual([
      expect.objectContaining({ action: '買進', code: '2330', qty: 1000000, price: 950 }),
      expect.objectContaining({ action: '賣出', code: '2330', qty: 500000, price: 960 }),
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
})
