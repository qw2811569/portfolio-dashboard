import { describe, expect, it } from 'vitest'
import {
  certifyClosePriceResponse,
  buildWeeklyExportViewModel,
} from '../../src/lib/weeklyExportViewModel.js'
import {
  renderWeeklyReportText,
  buildWeeklyPdfDataFromViewModel,
  replaceWeeklyPdfValuationNodes,
} from '../../src/lib/weeklyExportAdapters.js'
import { normalizeWatchlist, projectWatchlistQuote } from '../../src/lib/watchlistUtils.js'

// All dates here are source fixtures, not queried market observations:
// 2026-09-17(Thu), 2026-09-18(Fri), 2026-09-19(Sat), 2026-09-21(Mon),
// 2026-09-23(Wed), 2026-09-24(Thu), 2026-09-28(Mon holiday).
const instant = Date.parse('2026-09-18T06:00:00Z')
const body = (overrides = {}) => ({
  status: 'resolved',
  asOf: '2026-09-18',
  serverToday: '2026-09-18',
  basis: 'shioaji-raw',
  prices: { 2330: { close: 120 }, 9999: { close: 321 } },
  collectorErrorCount: 0,
  degraded: false,
  ...overrides,
})
const record = (value = body(), fetchedAt = instant) => ({
  kind: 'response',
  httpStatus: 200,
  body: value,
  fetchedAt,
})
const certified = (value = body(), at = instant) =>
  certifyClosePriceResponse({ record: record(value, at), now: at })
const unavailable = { state: 'unavailable', reason: 'none' }
const holding = (code = '2330') => ({
  code,
  name: code === '2330' ? '台積電' : '測試股',
  type: '股票',
  qty: 7,
  cost: 80,
  price: 999,
  value: 6993,
  pnl: 6433,
  pct: 999,
})
const market = { code: '2330', name: '觀察股', priceSource: 'market', currentPrice: 1000 }
const manual = {
  code: '2454',
  name: '手動股',
  priceSource: 'manual',
  currentPrice: 45,
  asOf: '2026-09-17',
}
const context = {
  portfolioName: '測試組合',
  analysisHistory: [
    { date: '2026/09/17', time: '14:00', totalTodayPnl: 75, aiInsight: '歷史分析訊息' },
  ],
  newsEvents: [
    { date: '2026/09/17', title: '法說會', pred: 'up', predReason: '產品', status: 'pending' },
  ],
  isClosedEvent: (event) => event.status === 'closed',
  strategyBrain: { rules: [{ text: '先看風險' }] },
  brainRuleSummary: (rule) => rule.text,
}
const outputs = (holdings, watchlist, closePrice, now = new Date('2026-09-18T06:00:00Z')) => {
  const model = buildWeeklyExportViewModel({
    ...context,
    holdings,
    watchlist,
    closePrice,
    now,
  })
  const text = renderWeeklyReportText(model)
  const pdf = buildWeeklyPdfDataFromViewModel(model)
  return { model, text, pdf, pdfText: JSON.stringify(pdf) }
}

describe('PR-C close response decision table', () => {
  it.each([
    ['invalid-now before none', null, NaN, 'invalid-now'],
    ['none', null, instant, 'none'],
    [
      'invalid-fetched-at before HTTP',
      { ...record(), fetchedAt: null, httpStatus: 503 },
      instant,
      'invalid-fetched-at',
    ],
    [
      'transport-error',
      { kind: 'transport-error', fetchedAt: instant },
      instant,
      'transport-error',
    ],
    [
      'invalid-fetched-at before transport-error',
      { kind: 'transport-error', fetchedAt: null },
      instant,
      'invalid-fetched-at',
    ],
    ['unknown kind', { kind: 'weird', fetchedAt: instant }, instant, 'invalid-response'],
    [
      'unknown kind with bad time',
      { kind: 'weird', fetchedAt: null },
      instant,
      'invalid-fetched-at',
    ],
    [
      'HTTP before endpoint',
      { ...record(body({ status: 'read-error' })), httpStatus: 503 },
      instant,
      'http-status',
    ],
    [
      'endpoint before expiry',
      record(body({ status: 'window-exhausted' }), instant - 86400000),
      instant,
      'endpoint-status',
    ],
    [
      'invalid body before expiry',
      record(body({ collectorErrorCount: -1 }), instant - 86400000),
      instant,
      'invalid-response',
    ],
    ['clock rewound', record(), instant - 1, 'clock-rewound'],
    ['crossed Taipei day before expiry', record(), instant + 86400000, 'crossed-taipei-day'],
    ['expired', record(), instant + 600001, 'expired'],
  ])('%s', (_label, input, now, reason) => {
    expect(certifyClosePriceResponse({ record: input, now })).toEqual({
      state: 'unavailable',
      reason,
    })
  })

  it('accepts the 10-minute endpoint, then expires one millisecond later', () => {
    expect(certifyClosePriceResponse({ record: record(), now: instant + 600000 }).state).toBe(
      'certified'
    )
    expect(certifyClosePriceResponse({ record: record(), now: instant + 600001 }).reason).toBe(
      'expired'
    )
  })

  it.each([
    ['non-trading asOf', { asOf: '2026-09-19' }],
    ['future trading day', { asOf: '2026-09-21' }],
    ['invalid date', { asOf: '2026-09-31' }],
    ['price array', { prices: [{ close: 1 }] }],
    ['no positive close', { prices: { 2330: { close: 0 } } }],
    ['fractional count', { collectorErrorCount: 0.5 }],
    ['degraded not boolean', { degraded: 'false' }],
  ])('rejects %s', (_label, changes) => {
    expect(certified(body(changes))).toEqual({ state: 'unavailable', reason: 'invalid-response' })
  })
})

describe('PR-C actual text and PDF definition matrix', () => {
  it.each([
    ['none/none certified', [], [manual], certified()],
    ['none/none unavailable', [], [manual], unavailable],
    ['none/needed certified', [], [market], certified()],
    ['none/needed unavailable', [], [market], unavailable],
    ['needed/none certified', [holding()], [manual], certified()],
    ['needed/none unavailable', [holding()], [manual], unavailable],
    ['needed/needed certified', [holding()], [market], certified()],
    ['needed/needed unavailable', [holding()], [market], unavailable],
  ])('%s', (_name, holdings, watchlist, closePrice) => {
    const { model, text, pdf, pdfText } = outputs(holdings, watchlist, closePrice)
    for (const rendered of [text, pdfText]) {
      expect(rendered).toContain('持股清單資料日未知')
      if (holdings.length && closePrice.state !== 'certified') {
        expect(rendered).toContain('估值快照尚未就緒')
        expect(rendered).toContain('台積電(2330) | 股數7 | 成本80 | 當期估值未取得')
        expect(rendered).toContain('成本80')
        expect(rendered).not.toContain('持股市值：0')
        expect(rendered).not.toContain('現價999')
        expect(rendered).not.toContain('持平')
        expect(rendered).not.toContain('6,993')
        expect(rendered).not.toContain('6,433')
      }
      if (holdings.length && closePrice.state === 'certified') {
        expect(rendered).toContain('截至 9/18')
        expect(rendered).toContain('shioaji-raw')
        expect(rendered).toContain('1/1 檔有收盤價')
        expect(rendered).toContain('現價120')
        expect(rendered).toContain('持股市值：840')
      }
      if (!holdings.length) {
        expect(rendered).not.toContain('0/0 檔有收盤價')
        expect(rendered).not.toContain('估值快照尚未就緒')
      }
      if (watchlist[0]?.priceSource === 'market') {
        expect(rendered).not.toContain('收盤價1000')
        expect(rendered).toContain(
          closePrice.state === 'certified'
            ? '收盤價120（截至 2026-09-18）'
            : '報價未取得（收盤快照未就緒）'
        )
      } else {
        expect(rendered).toContain('手動參考價45（截至 2026-09-17，偏舊）')
      }
    }
    if (holdings.length && closePrice.state !== 'certified') {
      expect(pdf.content.find((node) => node?.weeklyValuationProvenance)).toBeUndefined()
      expect(pdf.content.find((node) => node?.weeklyValuationKpi).columns[0].text).toBe(
        '持股市值 無法計算'
      )
      const ranking = pdf.content.filter(
        (node) => node?.text === '未實現獲利前 5' || node?.text === '未實現虧損前 5'
      )
      expect(ranking).toHaveLength(2)
      expect(pdf.content.slice(2, 9).some((node) => JSON.stringify(node).includes('6,433'))).toBe(
        false
      )
    }
    if (holdings.length && closePrice.state === 'certified') {
      expect(pdf.content.filter((node) => node?.weeklyValuationProvenance)).toHaveLength(1)
      expect(pdf.content.find((node) => node?.weeklyValuationKpi).columns[0].text).toBe(
        '持股市值 840'
      )
    }
    if (!holdings.length) {
      expect(pdf.content.find((node) => node?.weeklyValuationKpi).columns[0].text).toBe(
        '持股市值 不適用'
      )
    }
    expect(model.holdingValuationNeed).toBe(holdings.length ? 'needed' : 'none')
  })

  it('C5: valid degraded snapshot has another stock close but no holding close', () => {
    const closePrice = certified(body({ prices: { 9999: { close: 321 } }, degraded: true }))
    const { text, pdfText } = outputs([holding()], [manual], closePrice)
    for (const rendered of [text, pdfText]) {
      expect(rendered).toContain('0/1 檔有收盤價，未計持股市值')
      expect(rendered).toContain('沿用最近可用的本機快照')
      expect(rendered).toContain('無收盤價')
      expect(rendered).not.toContain('持股市值：0')
      expect(rendered).not.toContain('現價999')
    }
  })

  it.each([
    [
      'C6 partial and degraded',
      {
        prices: { 2330: { close: 120 }, 9999: { close: 321 } },
        degraded: true,
        collectorErrorCount: 2,
      },
      true,
      true,
    ],
    ['non-degraded N<M', { prices: { 2330: { close: 120 }, 9999: { close: 321 } } }, true, false],
    ['N=M but collector errors', { collectorErrorCount: 1 }, true, false],
  ])('%s', (_name, changes, partial, degraded) => {
    const holdings =
      _name === 'N=M but collector errors' ? [holding()] : [holding(), holding('2317')]
    const { model, text, pdfText } = outputs(holdings, [], certified(body(changes)))
    expect(model.partial).toBe(partial)
    expect(model.degraded).toBe(degraded)
    for (const rendered of [text, pdfText]) {
      expect(rendered).toContain(
        _name === 'N=M but collector errors' ? '1/1 檔有收盤價' : '1/2 檔有收盤價'
      )
      expect(rendered).toContain('快照部分資料未完成')
      if (degraded) expect(rendered).toContain('沿用最近可用的本機快照')
      else expect(rendered).not.toContain('沿用最近可用的本機快照')
    }
  })

  it('market watchlist missing in certified snapshot never reads its baked currentPrice', () => {
    const { model, text, pdfText } = outputs([], [{ ...market, code: '2317' }], certified())
    expect(model.watchlistRows[0].currentPrice).toBeNull()
    for (const rendered of [text, pdfText]) {
      expect(rendered).toContain('報價未取得（快照無此代碼收盤價）')
      expect(rendered).not.toContain('收盤價1000')
    }
  })

  // The watchlist is not classified by name (no reliable type, #1189): a row with a close shows it
  // whatever its name says, a row without one says so in words true of any instrument.
  it.each([
    ['certified', 'text'],
    ['certified', 'pdfText'],
    ['unavailable', 'text'],
    ['unavailable', 'pdfText'],
  ])('watchlist rows are not classified by name (%s, %s)', (state, surface) => {
    const rows = [
      { ...market, code: '2330', name: '台積電權證觀察' },
      { ...market, code: '053848', name: '亞翔凱基5B購' },
      { ...market, code: '705200', name: '加百裕國票58購01' },
      { ...market, code: '2317', name: '缺價觀察' },
    ]
    const closePrice = state === 'certified' ? certified() : unavailable
    const rendered = outputs([holding()], rows, closePrice)[surface]
    const missing = state === 'certified' ? '快照無此代碼收盤價' : '收盤快照未就緒'
    expect(rendered).toContain(
      state === 'certified'
        ? '台積電權證觀察(2330) | 收盤價120（截至 2026-09-18）'
        : `台積電權證觀察(2330) | 報價未取得（${missing}）`
    )
    for (const row of ['亞翔凱基5B購(053848)', '加百裕國票58購01(705200)', '缺價觀察(2317)'])
      expect(rendered).toContain(`${row} | 報價未取得（${missing}）`)
    expect(rendered).not.toContain('不適用收盤價（')
  })

  // A certified snapshot may carry a close as a numeric string: the holding and the watchlist row
  // for the same code read it the same way.
  it.each(['text', 'pdfText'])(
    'a numeric-string close prices the holding and the watchlist row alike (%s)',
    (surface) => {
      const snapshot = certified(body({ prices: { 2330: { close: '120' }, 9999: { close: 321 } } }))
      expect(snapshot.state).toBe('certified')
      const rendered = outputs([holding()], [{ ...market, code: '2330' }], snapshot)[surface]
      expect(rendered).toContain('台積電(2330) | 股數7 | 成本80 | 現價120')
      expect(rendered).toContain('觀察股(2330) | 收盤價120（截至 2026-09-18）')
      expect(rendered).not.toContain('觀察股(2330) | 報價未取得')
    }
  )

  // #1189: the actual app normalization/projection path preserves explicit declarations.
  it.each([
    ['certified', 'text'],
    ['certified', 'pdfText'],
    ['unavailable', 'text'],
    ['unavailable', 'pdfText'],
  ])(
    'an explicitly declared index survives the app path and is not missing a close (%s, %s)',
    (state, surface) => {
      const rows = normalizeWatchlist([
        { code: 'TWI', name: '台灣加權指數', type: '指數' },
        { code: '053848', name: '權證觀察' },
        { code: '2317', name: '缺價觀察' },
      ]).map((item) => projectWatchlistQuote(item, { quote: { price: 500 }, asOf: '2026-09-18' }))
      expect(rows.map((row) => [row.priceSource, row.type])).toEqual([
        ['market', '指數'],
        ['market', undefined],
        ['market', undefined],
      ])
      const closePrice = state === 'certified' ? certified() : unavailable
      const rendered = outputs([holding()], rows, closePrice)[surface]
      const missing = state === 'certified' ? '快照無此代碼收盤價' : '收盤快照未就緒'
      expect(rendered).toContain(`台灣加權指數(TWI) | 不適用收盤價（指數）`)
      expect(rendered).toContain(`權證觀察(053848) | 報價未取得（${missing}）`)
      expect(rendered).toContain(`缺價觀察(2317) | 報價未取得（${missing}）`)
      expect(rendered).not.toContain('股票收盤價')
    }
  )

  it('a warrant beside equities is labelled as outside close coverage, not as a missing close', () => {
    const rows = [
      holding(),
      { ...holding('2317'), name: '缺價股' },
      { ...holding('053848'), name: '權證甲', type: '權證' },
    ]
    for (const [label, closePrice] of [
      ['certified', certified()],
      ['unavailable', unavailable],
    ]) {
      const { text, pdfText } = outputs(rows, [], closePrice)
      for (const rendered of [text, pdfText]) {
        expect(rendered, label).toContain('權證甲(053848) | 股數7 | 成本80 | 不適用收盤價 | 權證')
        expect(rendered, label).not.toContain('權證甲(053848) | 股數7 | 成本80 | 無收盤價')
        expect(rendered, label).not.toContain('權證甲(053848) | 股數7 | 成本80 | 當期估值未取得')
      }
      if (label === 'certified') {
        expect(text).toContain('缺價股(2317) | 股數7 | 成本80 | 無收盤價 | 股票')
        expect(text).toContain('台積電(2330) | 股數7 | 成本80 | 現價120')
      } else {
        expect(text).toContain('缺價股(2317) | 股數7 | 成本80 | 當期估值未取得 | 股票')
      }
    }
  })

  // Two rows can share a code (a stock and a mislabelled warrant row): each row keeps its own label.
  it.each([
    ['certified', 'text', '股票列(2330) | 股數7 | 成本80 | 現價120'],
    ['certified', 'pdfText', '股票列(2330) | 股數7 | 成本80 | 現價120'],
    ['unavailable', 'text', '股票列(2330) | 股數7 | 成本80 | 當期估值未取得 | 股票'],
    ['unavailable', 'pdfText', '股票列(2330) | 股數7 | 成本80 | 當期估值未取得 | 股票'],
  ])(
    'a stock and a warrant sharing a code keep their own labels (%s, %s)',
    (state, surface, stock) => {
      const rows = [
        { ...holding(), name: '股票列' },
        { ...holding(), name: '權證列', type: '權證' },
      ]
      const rendered = outputs(rows, [], state === 'certified' ? certified() : unavailable)[surface]
      expect(rendered).toContain(stock)
      expect(rendered).not.toContain('股票列(2330) | 股數7 | 成本80 | 不適用收盤價')
      expect(rendered).toContain('權證列(2330) | 股數7 | 成本80 | 不適用收盤價 | 權證')
    }
  )

  it('C7 non-covered warrants never trigger a valuation warning', () => {
    const { text, pdfText } = outputs([{ ...holding(), type: '權證' }], [], unavailable)
    for (const rendered of [text, pdfText]) {
      expect(rendered).toContain('成本80')
      expect(rendered).not.toContain('估值快照尚未就緒')
    }
  })

  it.each([
    ['C8 Monday before close', '2026-09-21', '2026-09-18', true, '截至 9/18'],
    ['C9 normal Saturday', '2026-09-19', '2026-09-18', false, '截至 9/18'],
    ['C10 Saturday missing Friday', '2026-09-19', '2026-09-17', true, '截至 9/17'],
    ['C11 holiday missing last day', '2026-09-28', '2026-09-23', true, '截至 9/23'],
  ])('%s', (_name, serverToday, asOf, fallback, expectedDate) => {
    const at = Date.parse(`${serverToday}T06:00:00Z`)
    const closePrice = certified(body({ serverToday, asOf }), at)
    expect(closePrice.state).toBe('certified')
    expect(closePrice.snapshot.fallback).toBe(fallback)
    const { text, pdfText } = outputs([holding()], [], closePrice, new Date(at))
    for (const rendered of [text, pdfText]) {
      expect(rendered).toContain(expectedDate)
      if (fallback) expect(rendered).toContain('停在前一交易日')
      else expect(rendered).not.toContain('停在前一交易日')
    }
  })

  it('retains event, historical analysis, brain, and PDF insider content', () => {
    const { text, pdfText } = outputs([holding()], [], certified())
    expect(text).toContain('法說會')
    expect(text).toContain('歷史分析訊息')
    expect(text).toContain('先看風險')
    expect(pdfText).toContain('法說會')
  })

  it('rejects a shifted PDF valuation seam before replacing any node', () => {
    const pdf = buildWeeklyPdfDataFromViewModel(
      buildWeeklyExportViewModel({ ...context, holdings: [holding()], closePrice: certified() })
    )
    const shifted = structuredClone(pdf)
    const generated = shifted.content.findIndex((node) => node?.text?.startsWith?.('產生時間：'))
    shifted.content.splice(generated + 1, 0, { text: '（附註）', style: 'muted' })
    const before = structuredClone(shifted)
    expect(() => replaceWeeklyPdfValuationNodes(shifted, [])).toThrow(
      'Weekly PDF valuation seam changed'
    )
    expect(shifted).toEqual(before)
  })
})

// #1189 output contract across clipboard/Markdown text and PDF data adapters.
describe('#1189 weekly watchlist declared types', () => {
  it.each(['權證', ' 權証 ', '指數', '債券'])(
    'classifies %j before snapshot prices but preserves valid manual references',
    (type) => {
      const normalized = type.trim() === '權証' ? '權證' : type
      for (const closePrice of [certified(), unavailable]) {
        for (const priceSource of ['market', 'manual', undefined]) {
          for (const currentPrice of [0, 45]) {
            const source = {
              ...manual,
              code: '2330',
              name: '任意名稱',
              type,
              priceSource,
              currentPrice,
            }
            const expected =
              priceSource !== 'market' && currentPrice > 0
                ? '手動參考價45（截至 2026-09-17，偏舊）'
                : `不適用收盤價（${normalized}）`
            const result = outputs([], [source], closePrice)
            for (const surface of ['text', 'pdfText']) {
              expect(result[surface]).toContain(`任意名稱(2330) | ${expected}`)
            }
            expect(result.model.watchlistRows[0].segment).toBe(expected)
          }
        }
      }
    }
  )
  it.each(['股票', 'ETF', undefined, 'index', '上市', ['指數'], true])(
    'keeps the previous output byte-for-byte for %j, without classifying by name',
    (type) => {
      for (const closePrice of [certified(), unavailable]) {
        for (const priceSource of ['market', 'manual']) {
          for (const code of ['2330', 'MISSING']) {
            const source = { ...manual, code, name: '權證指數債券', priceSource }
            const plain = outputs([], [source], closePrice)
            const typed = outputs([], [{ ...source, type }], closePrice)
            expect(typed.text).toBe(plain.text)
            expect(typed.pdfText).toBe(plain.pdfText)
          }
        }
      }
    }
  )
})

describe('watchlist close price priority (not-applicable -> certified close -> manual -> missing)', () => {
  const closePrice = certified(body({ prices: { 9901: { close: 91 }, '053848': { close: 5.5 } } }))

  it('ignores certified close for not-applicable instrument without manual price', () => {
    const { model, text } = outputs(
      [],
      [{ code: '053848', name: '權證甲', type: '權證', priceSource: 'manual', currentPrice: 0 }],
      closePrice
    )
    expect(model.watchlistRows[0]).toMatchObject({
      priceSource: 'not-applicable',
      currentPrice: null,
      segment: '不適用收盤價（權證）',
    })
    expect(text).toContain('權證甲(053848) | 不適用收盤價（權證）')
  })

  it('uses certified close 91 even when browser quote fell back to manual 70', () => {
    const { model, text } = outputs(
      [],
      [
        {
          code: '9901',
          name: '測試股',
          priceSource: 'manual',
          currentPrice: 70,
          asOf: '2026-09-17',
        },
      ],
      closePrice
    )
    expect(model.watchlistRows[0]).toMatchObject({
      priceSource: 'market',
      currentPrice: 91,
      asOf: '2026-09-18',
      segment: '收盤價91（截至 2026-09-18）',
    })
    expect(text).toContain('測試股(9901) | 收盤價91（截至 2026-09-18）')
    expect(text).not.toContain('手動參考價70')
  })

  it('uses certified close 91 when watchlist row had no manual price', () => {
    const { model, text } = outputs(
      [],
      [{ code: '9901', name: '測試股', priceSource: 'missing', currentPrice: 0 }],
      closePrice
    )
    expect(model.watchlistRows[0]).toMatchObject({
      priceSource: 'market',
      currentPrice: 91,
      asOf: '2026-09-18',
      segment: '收盤價91（截至 2026-09-18）',
    })
    expect(text).toContain('測試股(9901) | 收盤價91（截至 2026-09-18）')
  })

  it('falls back to manual 70 when certified close snapshot lacks the code', () => {
    const { model, text } = outputs(
      [],
      [
        {
          code: '9902',
          name: '無快照股',
          priceSource: 'manual',
          currentPrice: 70,
          asOf: '2026-09-17',
        },
      ],
      closePrice
    )
    expect(model.watchlistRows[0]).toMatchObject({
      priceSource: 'manual',
      currentPrice: 70,
      segment: '手動參考價70（截至 2026-09-17，偏舊）',
    })
    expect(text).toContain('無快照股(9902) | 手動參考價70（截至 2026-09-17，偏舊）')
  })

  it('returns missing when neither certified close nor manual price exists', () => {
    const { model, text } = outputs(
      [],
      [{ code: '9902', name: '無快照股', priceSource: 'missing', currentPrice: 0 }],
      closePrice
    )
    expect(model.watchlistRows[0]).toMatchObject({
      priceSource: 'missing',
      currentPrice: null,
      segment: '報價未取得',
    })
    expect(text).toContain('無快照股(9902) | 報價未取得')
  })

  it('uses saved manualCurrentPrice for a market row missing in snapshot without treating live price as manual', () => {
    const withManual = outputs(
      [],
      [
        {
          code: '9902',
          name: '市場缺快照股',
          priceSource: 'market',
          currentPrice: 1000,
          manualCurrentPrice: 70,
          manualAsOf: '2026-09-17',
        },
      ],
      closePrice
    )
    expect(withManual.model.watchlistRows[0]).toMatchObject({
      priceSource: 'manual',
      currentPrice: 70,
      segment: '手動參考價70（截至 2026-09-17，偏舊）',
    })

    const withoutManual = outputs(
      [],
      [{ code: '9902', name: '市場缺快照無手動', priceSource: 'market', currentPrice: 1000 }],
      closePrice
    )
    expect(withoutManual.model.watchlistRows[0]).toMatchObject({
      priceSource: 'market',
      currentPrice: null,
      segment: '報價未取得（快照無此代碼收盤價）',
    })
  })
})
