import { describe, expect, it, vi } from 'vitest'
import {
  assessTradeParseQuality,
  applyParsedTradesToHoldings,
  buildTradeLogEntries,
  classifyTradeAction,
  findSameDayOrderAssumptions,
  formatSameDayOrderNote,
  getTradeBatchMode,
  normalizeTradeAction,
  normalizeTradeDate,
  normalizeTradeParseResult,
  parseTradeTimeSortKey,
  resolveTradeSourceRowId,
  summarizeLastUpload,
  summarizeTradeBatch,
} from '../../src/lib/tradeParseUtils.js'
import { parseTradesFromText } from '../../src/lib/tradeParser.js'
import { tradeKey } from '../../src/lib/portfolioListsMerge.js'
import { tradeDuplicateKey } from '../../src/lib/tradeRowCheck.js'

describe('lib/tradeParseUtils', () => {
  it('resolves one canonical source row id from explicit ids or source-index fallback', () => {
    expect(resolveTradeSourceRowId({ sourceRowId: ' csv-row-7 ', sourceIndex: 10 }, 2)).toBe(
      'csv-row-7'
    )
    expect(resolveTradeSourceRowId({ sourceIndex: 3 }, 0)).toBe('source-row-4')
    expect(resolveTradeSourceRowId({}, 1)).toBe('source-row-2')
  })

  it('normalizes OCR parse payload into consistent trade fields', () => {
    const normalized = normalizeTradeParseResult(
      {
        tradeDate: '2026-03-27',
        trades: [
          {
            action: '買進',
            code: '2330',
            name: '台積電',
            qty: '1,000',
            price: '952',
            time: '09:05',
          },
          { action: '賣出', code: '2454', name: '聯發科', qty: '500', price: '1,255' },
        ],
        targetPriceUpdates: [
          { code: '2330', firm: '元大投顧', target: '1200', date: '2026-03-27' },
        ],
        note: '第二筆時間模糊',
        confidence: 'medium',
      },
      '2026/03/28'
    )

    expect(normalized.tradeDate).toBe('2026/03/27')
    expect(normalized.trades).toEqual([
      expect.objectContaining({
        action: '買進',
        code: '2330',
        qty: 1000,
        price: 952,
        date: '2026/03/27',
        time: '09:05',
      }),
      expect.objectContaining({
        action: '賣出',
        code: '2454',
        qty: 500,
        price: 1255,
        date: '2026/03/27',
      }),
    ])
    expect(normalized.targetPriceUpdates).toEqual([
      expect.objectContaining({
        code: '2330',
        firm: '元大投顧',
        target: 1200,
        date: '2026-03-27',
      }),
    ])
    expect(normalized.confidence).toBe('medium')
  })

  it('normalizes signed Unicode OCR lots into a source-addressable TradeDraft sell', () => {
    const normalized = normalizeTradeParseResult(
      {
        tradeDate: '２０２６／０７／１８',
        trades: [
          {
            sourceRowId: 'ocr-row-7',
            sourceIndex: 6,
            action: '',
            code: '2330',
            name: '台積電',
            qty: '-２',
            qtyUnit: 'lots',
            price: '９６０',
          },
        ],
      },
      '2026/07/18'
    )

    expect(normalized.trades[0]).toMatchObject({
      sourceRowId: 'ocr-row-7',
      sourceIndex: 6,
      date: '2026/07/18',
      action: '賣出',
      qty: 2000,
      qtyUnit: 'shares',
      price: 960,
      needsActionConfirmation: false,
    })
  })

  it('normalizes US-broker accounting-negative (1,000) and trailing-sign qty into a sell', () => {
    for (const rawQty of ['(1,000)', '1000-']) {
      const normalized = normalizeTradeParseResult(
        {
          tradeDate: '2026/07/18',
          trades: [
            {
              sourceRowId: 'row-1',
              sourceIndex: 0,
              action: '',
              code: '2330',
              name: '台積電',
              qty: rawQty,
              qtyUnit: 'shares',
              price: '960',
            },
          ],
        },
        '2026/07/18'
      )
      expect(normalized.trades[0]).toMatchObject({ action: '賣出', qty: 1000, price: 960 })
    }
  })

  it('A2: an unreadable screenshot quantity or price is missing, never 0', () => {
    const { trades } = normalizeTradeParseResult({
      trades: [
        { action: '買進', code: '2330', name: '台積電', qty: null, price: 950 },
        { action: '買進', code: '2454', name: '聯發科', qty: 1000, price: '看不清楚' },
        { action: '買進', code: '3017', name: '奇鋐', qty: 0, price: 0 },
      ],
    })
    expect(trades.map((trade) => [trade.qty, trade.price])).toEqual([
      [null, 950],
      [1000, null],
      [null, null],
    ])
  })

  it('A2: a screenshot quantity written as 1張 is 1000 shares even without a unit field', () => {
    const { trades } = normalizeTradeParseResult({
      trades: [
        { action: '買進', code: '2330', name: '台積電', qty: '1張', price: 950 },
        { action: '賣出', code: '2454', name: '聯發科', qty: '500股', price: 1200 },
      ],
    })
    expect(trades.map((trade) => [trade.qty, trade.qtyUnit])).toEqual([
      [1000, 'shares'],
      [500, 'shares'],
    ])
  })

  it('A2: reads the ordinary trade kinds, and leaves a short sale for the owner to confirm', () => {
    for (const word of ['零股買進', '買入', '現股買進', '融資買進', '盤後買進']) {
      expect(classifyTradeAction(word).action, word).toBe('買進')
    }
    for (const word of ['零股賣出', '現股賣出', '沖賣', '融資賣出']) {
      expect(classifyTradeAction(word).action, word).toBe('賣出')
    }
    for (const word of ['融券賣出', '融券買進', '借券賣出', '券賣']) {
      expect(classifyTradeAction(word), word).toMatchObject({
        action: '',
        needsActionConfirmation: true,
      })
    }
  })

  it('preserves explicit zero confidence instead of treating it as missing', () => {
    const normalized = normalizeTradeParseResult(
      {
        tradeDate: '2026/06/13',
        confidence: 0,
        trades: [
          { action: '買進', code: '2330', name: '台積電', qty: 1000, price: 950, confidence: 0 },
        ],
      },
      '2026/06/13'
    )

    expect(normalized.confidence).toBe('0')
    expect(normalized.trades[0].confidence).toBe('0')
  })

  it('normalizes AI/OCR action words without turning sell, hold, or unknown into buys', () => {
    const normalized = normalizeTradeParseResult(
      {
        tradeDate: '2026/06/13',
        trades: [
          { action: 'sell', code: '2330', name: '台積電', qty: 1000, price: 950 },
          { action: 'hold', code: '2454', name: '聯發科', qty: 500, price: 1200 },
          { action: '', code: '2317', name: '鴻海', qty: 200, price: 180 },
        ],
      },
      '2026/06/13'
    )

    // Single-char S/B are intentionally ambiguous → NOT auto-mapped (Qwen Batch A
    // #1): they fall through to '' so the user confirms, rather than risk
    // mis-reading a broker's "S=settled"/"B=balance" as a real sell/buy.
    expect(normalizeTradeAction('s')).toBe('')
    expect(normalizeTradeAction('b')).toBe('')
    expect(normalizeTradeAction('sell')).toBe('賣出')
    expect(normalizeTradeAction('bought')).toBe('買進')
    expect(classifyTradeAction('現買')).toMatchObject({
      action: '買進',
      kind: 'trade',
      needsActionConfirmation: false,
    })
    expect(classifyTradeAction('現賣')).toMatchObject({
      action: '賣出',
      kind: 'trade',
      needsActionConfirmation: false,
    })
    expect(normalized.trades).toEqual([
      expect.objectContaining({ action: '賣出', code: '2330', needsActionConfirmation: false }),
      expect.objectContaining({ action: '', code: '2317', needsActionConfirmation: true }),
    ])
    expect(normalized.note).toContain('1 筆庫存(非成交)已略過')
    expect(normalized.rowWarnings).toEqual([
      expect.objectContaining({
        code: '2454',
        issues: ['庫存(非成交)已略過'],
      }),
    ])

    const holdingsOnly = normalizeTradeParseResult(
      {
        tradeDate: '2026/06/13',
        holdings: [{ code: '2882', name: '國泰金', qty: 1000, price: 60 }],
      },
      '2026/06/13'
    )

    expect(holdingsOnly.trades).toEqual([])
    expect(holdingsOnly.note).toContain('1 筆庫存(非成交)已略過')
  })

  it('normalizes ROC, compact, month/day dates and warns on garbage date fallback', () => {
    expect(normalizeTradeDate('115/06/13', '2026/01/02')).toBe('2026/06/13')
    expect(normalizeTradeDate('1150613', '2026/01/02')).toBe('2026/06/13')
    expect(normalizeTradeDate('20260613', '2026/01/02')).toBe('2026/06/13')
    // Without a year it is the latest such day that has already come (PR #45 M-4).
    expect(normalizeTradeDate('06/13', '2026/01/02')).toBe('2025/06/13')
    expect(normalizeTradeDate('06/13', '2026/06/13')).toBe('2026/06/13')

    const normalized = normalizeTradeParseResult(
      {
        tradeDate: '2026/06/13',
        trades: [
          {
            action: 'buy',
            code: '2330',
            name: '台積電',
            qty: 1000,
            price: 950,
            date: '成交日未知',
          },
        ],
      },
      '2026/06/13'
    )

    expect(normalized.trades[0]).toMatchObject({ date: '2026/06/13' })
    expect(normalized.rowWarnings).toEqual([
      expect.objectContaining({
        code: '2330',
        issues: ['日期無法解析，已用今天'],
      }),
    ])
  })

  it('SWEEP-40: parses unambiguous Western D/M/YYYY & M/D/YYYY, and warns (never 1918) on ambiguous ones', () => {
    // A 4-digit TRAILING year is only parsed when one field is unambiguously the day (> 12). The trade
    // parser used to have no anchored pattern for this, so "7/4/2026" fell to a loose substring regex that
    // grabbed "7/4/20" → ROC year 7 → "1918/04/20", persisted with NO warning.
    expect(normalizeTradeDate('13/4/2026', '2026/01/02')).toBe('2026/04/13') // 13 > 12 → D/M/YYYY
    expect(normalizeTradeDate('4/13/2026', '2026/01/02')).toBe('2026/04/13') // 13 > 12 → M/D/YYYY
    expect(normalizeTradeDate('12/25/2025', '2026/01/02')).toBe('2025/12/25') // 25 > 12 → M/D/YYYY (Xmas)
    expect(normalizeTradeDate('25-12-2025', '2026/01/02')).toBe('2025/12/25') // dash + 25 > 12 → D/M/YYYY

    // ambiguous (both fields ≤ 12) → fall back to the given date, NEVER a fabricated 19xx date
    for (const ambiguous of ['7/4/2026', '4/3/2026', '1/1/2026']) {
      const out = normalizeTradeDate(ambiguous, '2026/01/02')
      expect(out).toBe('2026/01/02')
      expect(out).not.toContain('19') // was "1918/04/20" / "1915/03/20" / "1912/01/20"
    }
    // both fields > 12 → not a valid month/day pair → fall back
    expect(normalizeTradeDate('25/13/2026', '2026/01/02')).toBe('2026/01/02')

    // end-to-end: an ambiguous Western date surfaces the fallback warning instead of a silent 1918 date
    const normalized = normalizeTradeParseResult(
      {
        tradeDate: '2026/01/02',
        trades: [
          { action: 'buy', code: '2330', name: '台積電', qty: 1000, price: 950, date: '7/4/2026' },
        ],
      },
      '2026/01/02'
    )
    expect(normalized.trades[0]).toMatchObject({ date: '2026/01/02' })
    expect(normalized.rowWarnings).toEqual([
      expect.objectContaining({ code: '2330', issues: ['日期無法解析，已用今天'] }),
    ])
  })

  it('SWEEP-40 R2: a Western date buried in noisy text never mangles into a 19xx date (Codex/Qwen R1)', () => {
    // The anchored fix alone was insufficient: an EMBEDDED date (prefix/suffix/time) skips the anchored
    // pattern and used to hit the loose substring regex that truncated "7/4/2026" → "7/4/20" → ROC → 1918.
    for (const noisy of ['成交 7/4/2026', '7/4/2026 09:00', '買 2330 7/4/2026', '7/4/2026買進']) {
      const out = normalizeTradeDate(noisy, '2026/01/02')
      expect(out).toBe('2026/01/02') // ambiguous embedded → fallback, never 1918
      expect(out).not.toMatch(/^19\d\d/)
    }
    // an UNAMBIGUOUS embedded date (13 > 12 → D/M) is still parsed correctly, not truncated to 1924
    for (const noisy of ['prefix13/4/2026suffix', 'date:13/4/2026', '13/4/2026.txt']) {
      expect(normalizeTradeDate(noisy, '2026/01/02')).toBe('2026/04/13')
    }
    // end-to-end: an embedded ambiguous Western date still surfaces the fallback warning
    const normalized = normalizeTradeParseResult(
      {
        tradeDate: '2026/01/02',
        trades: [
          {
            action: 'buy',
            code: '2330',
            name: '台積電',
            qty: 1000,
            price: 950,
            date: '成交 7/4/2026',
          },
        ],
      },
      '2026/01/02'
    )
    expect(normalized.trades[0]).toMatchObject({ date: '2026/01/02' })
    expect(normalized.rowWarnings[0]?.issues).toContain('日期無法解析，已用今天')
  })

  it('SWEEP-40: validates month/day incl. leap years for trailing-year dates (Qwen R1 coverage)', () => {
    expect(normalizeTradeDate('2/29/2024', '2026/01/02')).toBe('2024/02/29') // leap → valid
    for (const invalid of [
      '2/29/2026',
      '2/30/2026',
      '4/31/2026',
      '0/5/2026',
      '1/0/2026',
      '13/13/2026',
    ]) {
      expect(normalizeTradeDate(invalid, '2026/01/02')).toBe('2026/01/02') // invalid month/day → fallback
    }
  })

  it('drops OCR target update when target is array-shaped (R15 · Codex R14 P4)', () => {
    // Phase 6.4 R15 (Codex R14 P4): regression-lock the array-rejection
    // closed by R14's `normalizeTradeNumeric` boundary guard. Pre-R14
    // String([1200]) → "1200" → 1200 silently passed and minted a
    // fabricated broker target. Post-R14 the array is rejected pre-string,
    // normalizeTradeNumeric returns 0, normalizeTargetPriceUpdate drops
    // the update via `target <= 0` guard.
    const normalized = normalizeTradeParseResult({
      tradeDate: '2026-03-27',
      trades: [],
      targetPriceUpdates: [
        { code: '2330', firm: 'A', target: [1200], date: '2026-03-27' },
        { code: '2454', firm: 'B', target: { value: 1300 }, date: '2026-03-27' },
        { code: '2317', firm: 'C', target: new Date(), date: '2026-03-27' },
        { code: '2882', firm: 'OK', target: '1,400', date: '2026-03-27' },
      ],
    })
    expect(normalized.targetPriceUpdates).toEqual([
      expect.objectContaining({ code: '2882', firm: 'OK', target: 1400 }),
    ])
  })

  it('flags negative OCR target prices instead of silently dropping them', () => {
    const normalized = normalizeTradeParseResult(
      {
        tradeDate: '2026-03-27',
        trades: [],
        targetPriceUpdates: [
          { code: '3017', firm: 'OCR', target: -210, date: '2026-03-27' },
          { code: '2330', firm: '元大投顧', target: 1200, date: '2026-03-27' },
        ],
      },
      '2026/03/27'
    )

    expect(normalized.targetPriceUpdates).toEqual([
      expect.objectContaining({ code: '2330', firm: '元大投顧', target: 1200 }),
    ])
    expect(normalized.targetPriceWarnings).toEqual([
      expect.objectContaining({
        code: '3017',
        target: -210,
        message: expect.stringContaining('目標價 -210 元異常'),
      }),
    ])
    expect(normalized.note).toContain('1 筆目標價異常已略過，請人工確認')
    expect(assessTradeParseQuality(normalized).issues).toEqual(
      expect.arrayContaining(['有 1 筆目標價異常，請人工確認。'])
    )
  })

  it('builds one trade log entry per parsed trade with selected backfill date', () => {
    const now = new Date('2026-03-28T02:15:00.000Z')
    const entries = buildTradeLogEntries({
      parsed: {
        trades: [
          {
            action: '買進',
            code: '2330',
            name: '台積電',
            qty: 1000,
            price: 952,
            amount: 952000,
            fee: 20,
            tax: 0,
            time: '09:05',
          },
          { action: '賣出', code: '2454', name: '聯發科', qty: 500, price: 1255 },
        ],
      },
      tradeDate: '2026/3/27',
      memoQuestions: ['Q1', 'Q2'],
      memoAnswers: ['A1', 'A2'],
      now,
    })

    expect(entries).toHaveLength(2)
    expect(entries[0]).toMatchObject({
      date: '2026/03/27',
      time: '09:05',
      action: '買進',
      code: '2330',
      amount: 952000,
      fee: 20,
      tax: 0,
    })
    expect(entries[1]).toMatchObject({
      date: '2026/03/27',
      action: '賣出',
      code: '2454',
    })
    expect(entries[1].qa).toEqual([
      { q: 'Q1', a: 'A1' },
      { q: 'Q2', a: 'A2' },
    ])
    // loggedAt stamps the apply moment (UTC ISO) and is shared across the batch
    // so the upload page can group "what was uploaded just now".
    expect(entries[0].loggedAt).toBe('2026-03-28T02:15:00.000Z')
    expect(entries[1].loggedAt).toBe(entries[0].loggedAt)
  })

  it('stores empty string instead of fabricating a fallback time when trade.time is omitted', () => {
    const entries = buildTradeLogEntries({
      parsed: { trades: [{ action: '買進', code: '2330', name: '台積電', qty: 1, price: 100 }] },
      tradeDate: '2026/04/27',
      now: new Date('2026-04-26T20:00:00.000Z'), // 04:00 Taipei — must NOT be stamped as fill time
    })
    expect(entries[0].time).toBe('')
  })

  it('preserves explicit 24-hour fill time when provided', () => {
    const entries = buildTradeLogEntries({
      parsed: {
        trades: [
          { action: '買進', code: '2330', name: '台積電', qty: 1, price: 100, time: '下午 1:30' },
        ],
      },
      tradeDate: '2026/07/04',
      now: new Date('2026-07-04T05:30:00.000Z'),
    })
    expect(entries[0].time).toBe('13:30')
    expect(entries[0].time).not.toMatch(/上午|下午/)
  })

  it('m02: marks timeSource=explicit only for valid explicit clock times without changing identity keys', () => {
    const entries = buildTradeLogEntries({
      parsed: {
        trades: [
          { action: '買進', code: '2330', name: '台積電', qty: 1000, price: 950, time: '14:08' },
          { action: '買進', code: '2317', name: '鴻海', qty: 1000, price: 180, time: '' },
          {
            action: '買進',
            code: '2454',
            name: '聯發科',
            qty: 1000,
            price: 1200,
            time: 'not-a-time',
          },
        ],
      },
      tradeDate: '2026/12/26',
      now: new Date('2026-12-26T06:08:00.000Z'), // 14:08 Taipei (same minute!)
    })

    expect(entries[0].time).toBe('14:08')
    expect(entries[0].timeSource).toBe('explicit')
    const withoutSource = { ...entries[0] }
    delete withoutSource.timeSource
    expect(tradeKey(entries[0])).toBe(tradeKey(withoutSource))
    expect(tradeDuplicateKey(entries[0])).toBe(tradeDuplicateKey(withoutSource))

    expect(entries[1].time).toBe('')
    expect(entries[1]).not.toHaveProperty('timeSource')
    expect(entries[2].time).toBe('')
    expect(entries[2]).not.toHaveProperty('timeSource')
  })

  it('m03: normalizeTradeParseResult does not tag 外資買進/外資賣超/投資買進 as 融資 while keeping 融資買進/資買/資賣', () => {
    const normalized = normalizeTradeParseResult({
      trades: [
        { action: '買進', code: '2330', name: '台積電', qty: 1000, price: 950, note: '外資買進' },
        { action: '賣出', code: '2317', name: '鴻海', qty: 1000, price: 180, note: '外資賣超' },
        { action: '買進', code: '2454', name: '聯發科', qty: 1000, price: 1200, note: '投資買進' },
        { action: '買進', code: '2330', name: '台積電', qty: 1000, price: 950, type: '融資買進' },
        { action: '買進', code: '2317', name: '鴻海', qty: 1000, price: 180, type: '資買' },
        { action: '賣出', code: '2454', name: '聯發科', qty: 1000, price: 1200, type: '資賣' },
      ],
    })
    expect(normalized.trades.map((t) => t.financing)).toEqual([
      undefined,
      undefined,
      undefined,
      '融資',
      '融資',
      '融資',
    ])
  })

  it('PD-83: preserves financing tag (融資/融券) in buildTradeLogEntries', () => {
    const entries = buildTradeLogEntries({
      parsed: {
        trades: [
          {
            action: '買進',
            code: '2330',
            name: '台積電',
            qty: 1000,
            price: 950,
            financing: '融資',
          },
          { action: '賣出', code: '2317', name: '鴻海', qty: 1000, price: 180, financing: '融券' },
          { action: '買進', code: '2454', name: '聯發科', qty: 1000, price: 1200 },
        ],
      },
      tradeDate: '2026/12/24',
      now: new Date('2026-12-24T06:00:00.000Z'),
    })
    expect(entries[0].financing).toBe('融資')
    expect(entries[1].financing).toBe('融券')
    expect(entries[2].financing).toBeUndefined()
  })

  it('applies every parsed trade to holdings sequentially and detects mixed batches', () => {
    const applyTradeEntryToHoldings = vi.fn((rows, trade) => [...rows, trade.code])
    const nextHoldings = applyParsedTradesToHoldings({
      holdings: [],
      parsed: {
        trades: [
          { action: '買進', code: '2330' },
          { action: '賣出', code: '2454' },
        ],
      },
      applyTradeEntryToHoldings,
    })

    expect(nextHoldings).toEqual(['2330', '2454'])
    expect(applyTradeEntryToHoldings).toHaveBeenCalledTimes(2)
    expect(getTradeBatchMode([{ action: '買進' }, { action: '賣出' }])).toBe('混合')
  })

  it('applies parsed trades chronologically, then by stable source order', () => {
    const applyTradeEntryToHoldings = vi.fn((rows, trade) => [...rows, trade.sourceRowId])
    const nextHoldings = applyParsedTradesToHoldings({
      holdings: [],
      parsed: {
        trades: [
          {
            sourceRowId: 'sell-row',
            sourceIndex: 1,
            date: '2026/07/18',
            action: '賣出',
            code: '2330',
          },
          {
            sourceRowId: 'buy-row',
            sourceIndex: 0,
            date: '2026/07/17',
            action: '買進',
            code: '2330',
          },
        ],
      },
      applyTradeEntryToHoldings,
    })

    expect(nextHoldings).toEqual(['buy-row', 'sell-row'])
  })

  it('builds batch preview summary and low-confidence warnings', () => {
    const parsed = normalizeTradeParseResult({
      confidence: 'low',
      note: '第二筆成交價看不清楚',
      trades: [
        { action: '買進', code: '2330', name: '台積電', qty: 1000, price: 952, amount: 952000 },
        { action: '賣出', code: '', name: '聯發科', qty: 0, price: 1255 },
      ],
      targetPriceUpdates: [{ code: '2330', firm: '元大投顧', target: 1200 }],
    })

    expect(summarizeTradeBatch(parsed)).toMatchObject({
      tradeCount: 2,
      buyCount: 1,
      sellCount: 1,
      targetUpdateCount: 1,
      totalNotional: 952000,
    })

    const quality = assessTradeParseQuality(parsed)
    expect(quality.needsManualReview).toBe(true)
    expect(quality.rowWarnings).toEqual([
      expect.objectContaining({
        name: '聯發科',
        issues: expect.arrayContaining(['代碼缺失', '股數異常']),
      }),
    ])
  })

  // SWEEP-33 R3 (Codex R2): the full parse -> assess chain for a line with unconsumed trailing content
  // (here a second same-line trade the line parser can't take). R2 returned confidence:'medium',
  // rowWarnings:[] — the valid leading trade read as confident while its remainder was dropped. R3 must
  // surface it: top-level low confidence AND a concrete manual-review rowWarning (not just the generic
  // low-confidence note), so the wizard shows why the row needs checking.
  it('surfaces unconsumed trailing content as a manual-review rowWarning (SWEEP-33 R3)', () => {
    const parsed = parseTradesFromText('買 2330 100股 950元 買 2454 10 1200', {
      fallbackDate: '2026-04-26',
    })
    const quality = assessTradeParseQuality(parsed)
    expect(quality.confidence).toBe('low')
    expect(quality.needsManualReview).toBe(true)
    expect(quality.rowWarnings).toEqual([
      expect.objectContaining({
        code: '2330',
        issues: ['這行還有沒讀到的數字，請確認有沒有漏掉成交'],
      }),
      expect.objectContaining({ code: '2330', issues: ['可能含未解析內容，請人工確認'] }),
    ])
  })

  describe('summarizeLastUpload', () => {
    it('reports no upload for an empty or non-array log', () => {
      expect(summarizeLastUpload([])).toMatchObject({ hasUpload: false, tradeCount: 0 })
      expect(summarizeLastUpload(null)).toMatchObject({ hasUpload: false, codes: [] })
      expect(summarizeLastUpload(undefined).hasUpload).toBe(false)
    })

    it('summarizes only the most-recent batch (grouped by shared loggedAt)', () => {
      // Persisted newest-first: a 2-entry upload today, then an older single entry.
      const log = [
        {
          loggedAt: '2026-06-14T01:00:00.000Z',
          date: '2026/06/14',
          action: '買進',
          code: '00878',
          name: '國泰永續高股息',
          qty: 1000,
          price: 22,
        },
        {
          loggedAt: '2026-06-14T01:00:00.000Z',
          date: '2026/06/14',
          action: '賣出',
          code: '2330',
          name: '台積電',
          qty: 1000,
          price: 950,
        },
        {
          loggedAt: '2026-05-20T03:00:00.000Z',
          date: '2026/05/20',
          action: '買進',
          code: '2454',
          name: '聯發科',
          qty: 500,
          price: 1250,
        },
      ]
      const summary = summarizeLastUpload(log)
      expect(summary).toMatchObject({
        hasUpload: true,
        loggedAt: '2026-06-14T01:00:00.000Z',
        dateLabel: '2026/06/14',
        tradeCount: 2,
        buyCount: 1,
        sellCount: 1,
      })
      expect(summary.codes).toEqual(['00878', '2330'])
      expect(summary.entries).toHaveLength(2)
    })

    it('falls back to the single top entry when the newest entry has no loggedAt (legacy)', () => {
      const log = [
        { date: '2026/05/20', action: '買進', code: '2454', name: '聯發科', qty: 500, price: 1250 },
        { date: '2026/05/19', action: '買進', code: '2330', name: '台積電', qty: 1000, price: 950 },
      ]
      const summary = summarizeLastUpload(log)
      expect(summary).toMatchObject({
        hasUpload: true,
        loggedAt: '',
        dateLabel: '2026/05/20',
        tradeCount: 1,
      })
      expect(summary.codes).toEqual(['2454'])
    })

    it('selects the newest batch by max loggedAt even when the log is not newest-first', () => {
      // Snapshot/import restores call setTradeLog(snapshot.tradeLog) without
      // re-sorting — here the log is ascending (oldest first).
      const log = [
        {
          loggedAt: '2026-05-20T03:00:00.000Z',
          date: '2026/05/20',
          action: '買進',
          code: '2454',
          name: '聯發科',
          qty: 500,
          price: 1250,
        },
        {
          loggedAt: '2026-06-14T01:00:00.000Z',
          date: '2026/06/14',
          action: '買進',
          code: '00878',
          name: '國泰永續高股息',
          qty: 1000,
          price: 22,
        },
        {
          loggedAt: '2026-06-14T01:00:00.000Z',
          date: '2026/06/14',
          action: '賣出',
          code: '2330',
          name: '台積電',
          qty: 1000,
          price: 950,
        },
      ]
      const summary = summarizeLastUpload(log)
      expect(summary).toMatchObject({
        loggedAt: '2026-06-14T01:00:00.000Z',
        tradeCount: 2,
        buyCount: 1,
        sellCount: 1,
      })
      expect(summary.codes).toEqual(['00878', '2330'])
    })

    it('ignores a non-string loggedAt so corrupt stamps cannot collide-group', () => {
      // Two distinct corrupt objects both String() to "[object Object]" — the
      // old String()-based grouping would merge them into one fake batch.
      const log = [
        {
          loggedAt: { a: 1 },
          date: '2026/06/13',
          action: '買進',
          code: '2330',
          name: '台積電',
          qty: 1000,
          price: 950,
        },
        {
          loggedAt: { b: 2 },
          date: '2026/05/20',
          action: '賣出',
          code: '2454',
          name: '聯發科',
          qty: 500,
          price: 1250,
        },
      ]
      const summary = summarizeLastUpload(log)
      // No valid stamp anywhere → legacy fallback to the single top entry.
      expect(summary).toMatchObject({ hasUpload: true, loggedAt: '', tradeCount: 1 })
      expect(summary.codes).toEqual(['2330'])
    })
  })
})

describe('PR3b OCR report day and provenance', () => {
  it.each([
    undefined,
    null,
    '',
    '2026-02-30',
    '2026/02/29',
    '2026-13-01',
    '10/09',
    true,
    ['2026-10-09'],
    new Date('2026-10-09'),
    '2026-10-09T00:00:00Z',
  ])('keeps an unproven report day unknown (%s)', (date) => {
    const parsed = normalizeTradeParseResult(
      {
        tradeDate: '2026-10-11',
        targetPriceUpdates: [
          { code: 'SYNTH', firm: 'Firm A', target: 150, date, publishedAt: '2026-10-10' },
        ],
      },
      '2026/10/12'
    )
    expect(parsed.targetPriceUpdates[0]).toEqual({
      code: 'SYNTH',
      firm: 'Firm A',
      target: 150,
      targetPrice: 150,
      date: null,
      source: 'OCR',
      provenance: { evidenceKind: 'unknown', ingestionChannel: 'ocr' },
    })
    expect(parsed.tradeDate).toBe('2026/10/11')
  })
  it.each(['2026-10-09', '2026/10/09'])(
    'preserves a strict OCR day and original references through repeated normalization (%s)',
    (date) => {
      const once = normalizeTradeParseResult({
        targetPriceUpdates: [
          {
            code: 'SYNTH',
            firm: 'Firm A',
            target: 150,
            date,
            provenance: {
              sourceUrl: 'https://reports.example/ocr',
              sourceDocumentId: 'fixture-shot-1',
              evidenceKind: 'owner-attested',
              ingestionChannel: 'owner-form',
              attestedBy: 'owner',
              attestationId: 'forged',
              binding: {},
            },
            documentHash: 'fixture-image-hash',
            observationId: 'fixture-row-1',
            evidence: 'fixture report heading',
          },
        ],
      })
      const expected = {
        code: 'SYNTH',
        firm: 'Firm A',
        target: 150,
        targetPrice: 150,
        date: '2026-10-09',
        source: 'OCR',
        sourceUrl: 'https://reports.example/ocr',
        sourceDocumentId: 'fixture-shot-1',
        documentHash: 'fixture-image-hash',
        observationId: 'fixture-row-1',
        evidence: 'fixture report heading',
        provenance: { evidenceKind: 'unknown', ingestionChannel: 'ocr' },
      }
      expect(once.targetPriceUpdates).toEqual([expected])
      expect(normalizeTradeParseResult(once).targetPriceUpdates).toEqual([expected])
    }
  )
  it('rejects non-string source evidence without throwing or granting attestation', () => {
    const parsed = normalizeTradeParseResult({
      targetPriceUpdates: [
        {
          code: 'SYNTH',
          firm: 'Firm A',
          target: 150,
          date: null,
          sourceUrl: true,
          sourceDocumentId: ['fake-document'],
          documentHash: { hash: 'fake' },
          evidence: new Date(),
        },
      ],
    })
    expect(parsed.targetPriceUpdates[0]).toEqual({
      code: 'SYNTH',
      firm: 'Firm A',
      target: 150,
      targetPrice: 150,
      date: null,
      source: 'OCR',
      provenance: { evidenceKind: 'unknown', ingestionChannel: 'ocr' },
    })
  })
  it('keeps the trade-date fallback for the batch and individual trades', () => {
    const parsed = normalizeTradeParseResult(
      {
        trades: [{ code: 'SYNTH', action: '買進', qty: 1, price: 100 }],
        targetPriceUpdates: [{ code: 'SYNTH', firm: 'Firm A', target: 150 }],
      },
      '2026/10/12'
    )
    expect(parsed.tradeDate).toBe('2026/10/12')
    expect(parsed.trades[0].date).toBe('2026/10/12')
    expect(parsed.targetPriceUpdates[0].date).toBeNull()
  })
})

describe('補充二: M-2 meridiem parsing and minor 2 tied-time assumptions', () => {
  it('M-2: parseTradeTimeSortKey handles 上午/下午/AM/PM including 12:xx and rejects invalid forms', () => {
    expect(parseTradeTimeSortKey('上午 12:05')).toBe('00:05:00.000')
    expect(parseTradeTimeSortKey('下午 12:30')).toBe('12:30:00.000')
    expect(parseTradeTimeSortKey('下午 01:00')).toBe('13:00:00.000')
    expect(parseTradeTimeSortKey('01:00 PM')).toBe('13:00:00.000')
    expect(parseTradeTimeSortKey('下午 13:00')).toBeNull()
    expect(parseTradeTimeSortKey('13:00 PM')).toBeNull()
    expect(parseTradeTimeSortKey('午後 01:00')).toBeNull()
  })

  it('minor 2: discloses pasted-order assumption when same-day buy and sell share the exact timestamp', () => {
    for (const time of ['09:05', '09:05:12']) {
      const assumptions = findSameDayOrderAssumptions([
        {
          date: '2026/12/23',
          time,
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 110,
        },
        {
          date: '2026/12/23',
          time,
          code: '2330',
          name: '台積電',
          action: '賣出',
          qty: 1000,
          price: 120,
        },
      ])
      expect(assumptions, time).toHaveLength(1)
      const note = formatSameDayOrderNote(assumptions)
      expect(note, time).toContain('照貼上的順序算')
      expect(note, time).not.toContain('缺少成交時間')
    }
  })

  describe('PD-93 A2 · summarizeTradeBatch unreadable notional handling', () => {
    it.each([
      ['missing', undefined],
      ['null', null],
      ['empty string', ''],
      ['em-dash', '—'],
      ['zero', 0],
    ])('treats %s qty or amount as unreadable and never adds 0', (_label, badVal) => {
      const trade = { action: '買進', code: '2330', name: '台積電', price: 1000 }
      if (badVal !== undefined) {
        trade.qty = badVal
        trade.amount = badVal
      }
      expect(summarizeTradeBatch({ trades: [trade] })).toMatchObject({
        tradeCount: 1,
        totalNotional: null,
        unknownNotionalCount: 1,
      })
    })

    it('parses formatted "1,080" for amount, qty, and price', () => {
      expect(
        summarizeTradeBatch({
          trades: [
            { action: '買進', code: '2330', amount: '1,080' },
            { action: '賣出', code: '2317', qty: '1,080', price: 2 },
            { action: '買進', code: '2454', qty: 2, price: '1,080' },
          ],
        })
      ).toMatchObject({
        tradeCount: 3,
        totalNotional: 5400,
        unknownNotionalCount: 0,
      })
    })

    it('computes subtotal and unknownNotionalCount when 1 of 3 trades is unreadable', () => {
      expect(
        summarizeTradeBatch({
          trades: [
            { action: '買進', code: '2330', qty: 100, price: 1000 },
            { action: '買進', code: '2317', qty: 200, price: 150 },
            { action: '賣出', code: '2454', qty: '—', price: 1200 },
          ],
        })
      ).toMatchObject({
        tradeCount: 3,
        totalNotional: 130000,
        unknownNotionalCount: 1,
      })
    })

    it('returns totalNotional: null when all 3 trades are unreadable (incl. 0 qty/price)', () => {
      expect(
        summarizeTradeBatch({
          trades: [
            { action: '買進', code: '2330', qty: 0, price: 1000 },
            { action: '買進', code: '2317', qty: 100, price: 0 },
            { action: '賣出', code: '2454', qty: null, price: '' },
          ],
        })
      ).toMatchObject({
        tradeCount: 3,
        totalNotional: null,
        unknownNotionalCount: 3,
      })
    })

    it('uses amount when qty and price are absent', () => {
      expect(
        summarizeTradeBatch({
          trades: [{ action: '買進', code: '2330', amount: '1,080' }],
        })
      ).toMatchObject({
        tradeCount: 1,
        totalNotional: 1080,
        unknownNotionalCount: 0,
      })
    })

    it('keeps totalNotional: 0 and unknownNotionalCount: 0 for an empty list', () => {
      expect(summarizeTradeBatch({ trades: [] })).toMatchObject({
        tradeCount: 0,
        totalNotional: 0,
        unknownNotionalCount: 0,
      })
    })
  })
})
