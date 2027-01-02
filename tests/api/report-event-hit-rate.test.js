// @ts-check
// @vitest-environment node
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const stores = vi.hoisted(() => ({
  brain: vi.fn(),
  object: vi.fn(),
  history: vi.fn(),
  close: vi.fn(),
}))

vi.mock('../../api/_lib/brain-store.js', async (importOriginal) => ({
  ...(await importOriginal()),
  readBrainWithMeta: stores.brain,
  readBrainObjectWithMeta: stores.object,
}))
vi.mock('../../api/_lib/analysis-history-store.js', async (importOriginal) => ({
  ...(await importOriginal()),
  readAnalysisHistoryIndexWithMeta: stores.history,
}))
vi.mock('../../api/_lib/close-price-store.js', async (importOriginal) => ({
  ...(await importOriginal()),
  readClosePricesWithMeta: stores.close,
}))

const { LEGACY_HOLDINGS_KEY, LEGACY_EVENTS_KEY } = await import('../../api/_lib/brain-store.js')
const { default: handler } = await import('../../api/report.js')
const { buildWeeklyReportTemplate } = await import('../../src/lib/promptTemplateCatalog.js')

const meta = {
  source: 'remote',
  degraded: false,
  asOf: '2026-12-23T09:00:00.000Z',
  cacheUpdatedAt: '2026-12-23T09:00:00.000Z',
}

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    payload: '',
    setHeader(k, v) {
      this.headers[k] = v
    },
    status(n) {
      this.statusCode = n
      return this
    },
    send(v) {
      this.payload = v
      return v
    },
  }
}

describe('PD-108 Group B (M4): HTML weekly report event hit rate and sections', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-23T15:00:00+08:00'))
    stores.brain.mockResolvedValue({ payload: { stats: {} }, meta })
    stores.history.mockResolvedValue({ payload: null, meta })
    stores.close.mockResolvedValue({ payload: null, meta })
  })
  afterEach(() => vi.useRealTimers())

  it('M4 exact repro: closed hit event yields 100%（1/1） in both HTML report and weekly export', async () => {
    const events = [
      {
        date: '2026/12/20',
        title: '台積電法說',
        status: 'closed',
        pred: 'up',
        actual: 'up',
        correct: true,
        actualNote: '符合預期',
      },
    ]
    stores.object.mockImplementation(async (key) => ({
      payload: key === LEGACY_HOLDINGS_KEY ? [] : key === LEGACY_EVENTS_KEY ? events : null,
      meta,
    }))

    const res = makeRes()
    await handler({ method: 'GET', query: {}, headers: {} }, res)
    expect(res.statusCode).toBe(200)
    expect(res.payload).toContain('命中率：100%（1/1）')
    expect(res.payload).not.toContain('命中率：尚無')

    const weeklyText = buildWeeklyReportTemplate({
      portfolioName: '主組合',
      today: '2026/12/23',
      newsEvents: events,
    })
    expect(weeklyText).toContain('事件預測命中率：100%（1/1）')
  })

  it('excludes undefined/null correct from denominator, labels unscored as 未判, and keeps tracking events in 待驗證', async () => {
    const events = [
      {
        date: '2026/12/18',
        title: '舊版結案命中',
        status: 'past',
        pred: 'up',
        correct: true,
        actualNote: '上漲',
      },
      {
        date: '2026/12/19',
        title: '新版結案失誤',
        status: 'closed',
        pred: 'down',
        correct: false,
        actualNote: '反漲',
      },
      {
        date: '2026/12/20',
        title: '缺correct欄位',
        status: 'closed',
        pred: 'up',
        actualNote: '待補',
      },
      {
        date: '2026/12/21',
        title: 'correct為null',
        status: 'closed',
        pred: 'down',
        correct: null,
        actualNote: '',
      },
      {
        date: '2026/12/22',
        title: '追蹤中事件',
        status: 'tracking',
        pred: 'up',
        predReason: '看量能',
      },
      {
        date: '2026/12/26',
        title: '待追蹤事件',
        status: 'pending',
        pred: 'down',
        predReason: '看財報',
      },
    ]
    stores.object.mockImplementation(async (key) => ({
      payload: key === LEGACY_HOLDINGS_KEY ? [] : key === LEGACY_EVENTS_KEY ? events : null,
      meta,
    }))

    const res = makeRes()
    await handler({ method: 'GET', query: {}, headers: {} }, res)
    expect(res.statusCode).toBe(200)
    const doc = new JSDOM(res.payload).window.document
    const headings = [...doc.querySelectorAll('h3')]
    const verifiedList = headings.find((h) => h.textContent === '已驗證')?.nextElementSibling
    const pendingList = headings.find((h) => h.textContent === '待驗證')?.nextElementSibling
    const verifiedItems = [...(verifiedList?.querySelectorAll('li') || [])].map(
      (li) => li.textContent
    )
    const pendingItems = [...(pendingList?.querySelectorAll('li') || [])].map(
      (li) => li.textContent
    )

    expect(res.payload).toContain('命中率：50%（1/2）')
    expect(verifiedItems).toHaveLength(4)
    expect(verifiedItems.find((t) => t?.includes('舊版結案命中'))).toMatch(/^\[✓\]/)
    expect(verifiedItems.find((t) => t?.includes('新版結案失誤'))).toMatch(/^\[✗\]/)
    expect(verifiedItems.find((t) => t?.includes('缺correct欄位'))).toMatch(/^\[未判\]/)
    expect(verifiedItems.find((t) => t?.includes('correct為null'))).toMatch(/^\[未判\]/)

    // Neither tracking nor pending can fall through the cracks
    expect(pendingItems).toHaveLength(2)
    expect(pendingItems.some((t) => t?.includes('追蹤中事件'))).toBe(true)
    expect(pendingItems.some((t) => t?.includes('待追蹤事件'))).toBe(true)

    const weeklyText = buildWeeklyReportTemplate({
      portfolioName: '主組合',
      today: '2026/12/23',
      newsEvents: events,
    })
    expect(weeklyText).toContain('事件預測命中率：50%（1/2）')
  })

  async function weeklyReports(qty, cost, close, count = 1) {
    const holdings = ['2330', '2317'].slice(0, count).map((code) => ({
      code,
      name: code,
      type: 'stock',
      qty,
      cost,
    }))
    return weeklyForRows(holdings, Object.fromEntries(holdings.map(({ code }) => [code, close])))
  }

  async function weeklyForRows(holdings, closes) {
    const { valueHoldingsFromCloseSnapshot } =
      await import('../../src/lib/closeSnapshotValuation.js')
    const { buildWeeklyPdfDataFromViewModel, renderWeeklyReportText } =
      await import('../../src/lib/weeklyExportAdapters.js')
    const count = Object.keys(closes).length
    const snapshot = {
      date: '2026-12-23',
      asOf: '2026-12-23T13:30:00+08:00',
      basis: 'shioaji-raw',
      prices: Object.fromEntries(
        Object.entries(closes).map(([code, close]) => [
          code,
          { close, ts: '2026-12-23T13:30:00+08:00', exchange: 'TSE' },
        ])
      ),
      meta: {
        source: 'shioaji',
        sourceUniverse: 'tracked-stocks',
        collector: 'shioaji_close.py',
        collectedAt: '2026-12-23T14:00:00.000Z',
        universeCount: count,
        priceCount: count,
        errorCount: 0,
        readOnly: { SHIOAJI_READONLY: 'true', SHIOAJI_ALLOW_ORDER: 'false' },
      },
    }
    stores.object.mockImplementation(async (key) => ({
      payload: key === LEGACY_HOLDINGS_KEY ? holdings : [],
      meta,
    }))
    stores.close.mockImplementation(async (date) => ({
      payload: date === snapshot.date ? snapshot : null,
      meta,
    }))
    const res = makeRes()
    await handler({ method: 'GET', query: {}, headers: {} }, res)
    expect(res.statusCode).toBe(200)
    expect(res.payload).not.toContain('Infinity')
    const model = {
      today: '2026/12/23',
      closePrice: { state: 'certified', snapshot },
      holdingValuationNeed: holdings.length ? 'needed' : 'none',
      valuation: valueHoldingsFromCloseSnapshot(holdings, snapshot),
      watchlistRows: [],
      newsEvents: [],
    }
    const text = JSON.stringify(buildWeeklyPdfDataFromViewModel(model).content)
    expect(text).not.toContain('Infinity')
    return {
      html: res.payload,
      doc: new JSDOM(res.payload).window.document,
      text,
      exported: renderWeeklyReportText(model),
    }
  }

  it.each([
    // qty, cost, close, rows, total cost, total value, total P&L, row value
    [3, 11, 10.5, 1, 33, 32, -1, 32],
    [90, 10, 10.45, 1, 900, 941, 41, 941],
    [11, 10, 10.4, 2, 220, 229, 9, 114],
    [1, 10, 10.4, 1, 10, 10, 0, 10],
    [1, 10.4, 10.4, 1, 10, 10, 0, 10],
    [90, 10.45, 10.45, 1, 941, 941, 0, 941],
  ])(
    'prints whole yuan for %i shares at cost %s and close %s',
    async (qty, cost, price, count, basis, value, pnl, rowValue) => {
      const { html, doc, text, exported } = await weeklyReports(qty, cost, price, count)
      const signed = pnl >= 0 ? '+' + pnl : String(pnl)
      expect(html).toContain('總成本：' + basis + ' | 總市值：' + value + ' | 損益：' + signed + '（')
      expect(doc.querySelector('table td:nth-child(6)')?.textContent).toBe(String(rowValue))
      for (const output of [text, exported]) {
        expect(output).toContain('持股市值：' + value + '｜未實現損益：' + pnl + '｜')
        expect(output).toContain('市值' + rowValue + ' | 未實現損益')
      }
      expect(text).toContain('"持股市值 ' + value + '"')
      expect(text).toContain('"未實現損益 ' + pnl + '"')
    }
  )

  const held = { code: '2330', name: '2330', type: 'stock', qty: 90, cost: 10 }
  const unknown = { ...held, cost: null }
  const other = { ...held, code: '2317', name: '2317', qty: 3, cost: 11 }
  const closes = { 2330: 10.45, 2317: 12 }
  it.each([
    ['missing cost', [unknown], closes, '—', '941'],
    ['partial cost', [unknown, other], closes, '33（不含 1 檔缺成本）', '977'],
    ['zero cost', [{ ...held, cost: 0 }], closes, '0', '941'],
    ['missing price', [held], { 2317: 12 }, '—', '—'],
    ['partial price', [held, other], { 2330: 10.45 }, '900', '941'],
    ['empty', [], closes, null, null],
    ['zero shares', [{ ...held, qty: 0 }], closes, '0', '0'],
  ])('distinguishes weekly totals for %s', async (_, holdings, prices, basis, market) => {
    const { html, text, exported } = await weeklyForRows(holdings, prices)
    if (!holdings.length) {
      expect(html).not.toContain('總成本：')
    } else {
      expect(html).toContain('總成本：' + basis + ' | 總市值：' + market + ' |')
    }
    for (const output of [text, exported]) {
      if (!holdings.length) expect(output).toContain('本次無需持股收盤估值。')
      else if (market === '—') expect(output).toContain('0/1 檔有收盤價，未計持股市值。')
      else expect(output).toContain('持股市值：' + market)
      if (basis === '—' && market !== '—') {
        expect(output).toContain('未實現損益／報酬率無法計算（1 檔缺成本）')
      }
    }
  })

  const sold = { ...held, qty: 0 }
  it.each([
    ['unknown cost', [sold, { ...other, cost: null }], '—', '36', '—'],
    ['zero shares only', [sold], '0', '0', '+0'],
    ['known cost', [sold, other], '33', '36', '+3'],
  ])('ignores a sold position in weekly totals with %s', async (_, rows, cost, value, pnl) => {
    const { html, text, exported } = await weeklyForRows(rows, { 2330: 10, 2317: 12 })
    expect(html).toContain('總成本：' + cost + ' | 總市值：' + value + ' | 損益：' + pnl + '（')
    const expected =
      pnl === '—' ? '未實現損益／報酬率無法計算（1 檔缺成本）' : '未實現損益：' + pnl.slice(1) + '｜'
    for (const output of [text, exported]) {
      expect(output).toContain('持股市值：' + value + '｜' + expected)
    }
    expect(text).toContain('"未實現損益 ' + (pnl === '—' ? '無法計算' : pnl.slice(1)) + '"')
  })

  it('does not let a quoted sold position stand in for an unpriced holding', async () => {
    const { html, text, exported } = await weeklyForRows([sold, other], { 2330: 10 })
    expect(html).toContain('總成本：— | 總市值：— | 損益：—')
    expect(text).toContain('"未實現損益 無法計算"')
    for (const output of [text, exported]) {
      expect(output).not.toContain('未實現損益：0')
      expect(output).toContain('未計持股市值')
    }
  })

  it.each([
    [100, 1e307, '—', '—'],
    [11.5, 10, '-13.04%', '-13.04%'],
    [20, 20.15, '+0.75%', '0.75%'],
    [10.368, 16.2, '+56.25%', '56.25%'],
    [12.8, 10, '-21.87%', '-21.87%'],
  ])(
    'uses consistent returns in HTML and PDF for cost %s',
    async (cost, close, htmlPct, pdfPct) => {
      const { html, doc, text } = await weeklyReports(1, cost, close)
      expect(html).toContain('（' + htmlPct + '）')
      expect(doc.querySelector('table td:last-child')?.textContent).toBe(htmlPct)
      expect(text).toContain('未實現報酬率 ' + pdfPct)
      expect(text).toContain('未實現報酬率' + pdfPct)
      if (cost === 11.5) {
        expect(doc.querySelector('table td:nth-child(7)')?.textContent).toBe('-1')
        expect(text).toContain('未實現損益-1 |')
        expect(text).toContain('未實現損益：-1｜')
        expect(text).toContain('"未實現損益 -1"')
      }
    }
  )

  it('A2: rounds negative half-yuan (-1.5) to -1 via roundDecimal in HTML report overview and rows', async () => {
    const closeSnap = {
      date: '2026-12-23',
      asOf: '2026-12-23T13:30:00+08:00',
      basis: 'shioaji-raw',
      prices: {
        2330: { close: 10, ts: '2026-12-23T13:30:00+08:00', exchange: 'TSE' },
      },
      meta: {
        source: 'shioaji',
        sourceUniverse: 'tracked-stocks',
        collector: 'shioaji_close.py',
        collectedAt: '2026-12-23T14:00:00.000Z',
        universeCount: 1,
        priceCount: 1,
        errorCount: 0,
        readOnly: { SHIOAJI_READONLY: 'true', SHIOAJI_ALLOW_ORDER: 'false' },
      },
    }
    stores.object.mockImplementation(async (key) => ({
      payload:
        key === LEGACY_HOLDINGS_KEY
          ? [{ code: '2330', name: '台積電', type: 'stock', qty: 1, cost: 11.5 }]
          : [],
      meta,
    }))
    stores.close.mockImplementation(async (date) =>
      date === '2026-12-23' ? { payload: closeSnap, meta } : { payload: null, meta }
    )

    const res = makeRes()
    await handler({ method: 'GET', query: {}, headers: {} }, res)
    expect(res.statusCode).toBe(200)
    expect(res.payload).toContain('損益：-1（')
    expect(res.payload).not.toContain('損益：-2（')
  })

  it('A8: prints dashes for cost/value/pnl/return when all holdings have unreadable qty', async () => {
    const closeSnap = {
      date: '2026-12-23',
      asOf: '2026-12-23T13:30:00+08:00',
      basis: 'shioaji-raw',
      prices: {
        2330: { close: 10.4, ts: '2026-12-23T13:30:00+08:00', exchange: 'TSE' },
      },
      meta: {
        source: 'shioaji',
        sourceUniverse: 'tracked-stocks',
        collector: 'shioaji_close.py',
        collectedAt: '2026-12-23T14:00:00.000Z',
        universeCount: 1,
        priceCount: 1,
        errorCount: 0,
        readOnly: { SHIOAJI_READONLY: 'true', SHIOAJI_ALLOW_ORDER: 'false' },
      },
    }
    stores.object.mockImplementation(async (key) => ({
      payload:
        key === LEGACY_HOLDINGS_KEY
          ? [{ code: '2330', name: '台積電', type: 'stock', qty: 'N/A', cost: 10 }]
          : [],
      meta,
    }))
    stores.close.mockImplementation(async (date) =>
      date === '2026-12-23' ? { payload: closeSnap, meta } : { payload: null, meta }
    )

    const res = makeRes()
    await handler({ method: 'GET', query: {}, headers: {} }, res)
    expect(res.statusCode).toBe(200)
    expect(res.payload).toContain('總成本：— | 總市值：— | 損益：—（—）')
    expect(res.payload).not.toContain('總市值：0')
  })
})
