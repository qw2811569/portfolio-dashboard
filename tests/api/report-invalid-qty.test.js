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

const meta = {
  source: 'remote',
  degraded: false,
  asOf: '2026-12-23T09:00:00.000Z',
  cacheUpdatedAt: '2026-12-23T09:00:00.000Z',
}

const rawHoldings = [
  { code: '9901', name: '測試甲', type: 'stock', qty: '—', cost: 90 },
  { code: '9902', name: '測試乙', type: 'stock', qty: '', cost: 50 },
  { code: '9903', name: '測試丙', type: 'stock', qty: null, cost: 20 },
  { code: '9904', name: '測試丁', type: 'stock', qty: 1000, cost: 100 },
]

const snapshot = {
  date: '2026-12-23',
  asOf: '2026-12-23T13:30:00+08:00',
  basis: 'shioaji-raw',
  prices: {
    9901: { close: 100, ts: '2026-12-23T13:30:00+08:00', exchange: 'TSE' },
    9902: { close: 60, ts: '2026-12-23T13:30:00+08:00', exchange: 'TSE' },
    9903: { close: 25, ts: '2026-12-23T13:30:00+08:00', exchange: 'TSE' },
    9904: { close: 120, ts: '2026-12-23T13:30:00+08:00', exchange: 'TSE' },
  },
  meta: {
    source: 'shioaji',
    sourceUniverse: 'tracked-stocks',
    collector: 'shioaji_close.py',
    collectedAt: '2026-12-23T14:00:00.000Z',
    universeCount: 4,
    priceCount: 4,
    errorCount: 0,
    readOnly: { SHIOAJI_READONLY: 'true', SHIOAJI_ALLOW_ORDER: 'false' },
  },
}

function createResponse() {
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

describe('api/report · unreadable qty cells and summary disclosure (C-fix-5 #2)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-23T15:00:00+08:00'))
    stores.brain.mockResolvedValue({ payload: { stats: {} }, meta })
    stores.history.mockResolvedValue({ payload: null, meta })
    stores.object.mockImplementation(async (key) => ({
      payload: key === LEGACY_HOLDINGS_KEY ? rawHoldings : key === LEGACY_EVENTS_KEY ? [] : null,
      meta,
    }))
  })

  afterEach(() => vi.useRealTimers())

  it('renders 股數讀不到 instead of null股/股/—股 and discloses count in valued summary', async () => {
    stores.close.mockImplementation(async (date) =>
      date === '2026-12-23' ? { payload: snapshot, meta } : { payload: null, meta }
    )
    const res = createResponse()
    await handler({ method: 'GET', query: {}, headers: {} }, res)

    expect(res.payload).toContain('3 檔股數讀不到未計入')
    expect(res.payload).toContain('以下 3 檔股數讀不到，未計入：')
    expect(res.payload).not.toContain('null股')
    expect(res.payload).not.toContain('<td>股</td>')
    expect(res.payload).not.toContain('—股')

    const doc = new JSDOM(res.payload).window.document
    const detail = [...doc.querySelectorAll('h2')].find((h) => h.textContent === '持倉明細')
    const rows = [...detail.nextElementSibling.querySelectorAll('tr')]
      .slice(1)
      .map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent))
    const qtyByName = Object.fromEntries(rows.map((cells) => [cells[0], cells[2]]))
    expect(qtyByName['測試甲(9901)']).toBe('股數讀不到')
    expect(qtyByName['測試乙(9902)']).toBe('股數讀不到')
    expect(qtyByName['測試丙(9903)']).toBe('股數讀不到')
    expect(qtyByName['測試丁(9904)']).toBe('1000股')
  })

  it('renders 股數讀不到 in the unvalued fallback table when close date cannot be proven', async () => {
    stores.close.mockResolvedValue({ payload: null, meta })
    const res = createResponse()
    await handler({ method: 'GET', query: {}, headers: {} }, res)

    expect(res.payload).not.toContain('null股')
    expect(res.payload).not.toContain('<td>股</td>')
    expect(res.payload).not.toContain('—股')

    const doc = new JSDOM(res.payload).window.document
    const detail = [...doc.querySelectorAll('h2')].find(
      (h) => h.textContent === '持股清單（未估值）'
    )
    const rows = [...detail.nextElementSibling.querySelectorAll('tr')]
      .slice(1)
      .map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent))
    const qtyByName = Object.fromEntries(rows.map((cells) => [cells[0], cells[2]]))
    expect(qtyByName['測試甲(9901)']).toBe('股數讀不到')
    expect(qtyByName['測試乙(9902)']).toBe('股數讀不到')
    expect(qtyByName['測試丙(9903)']).toBe('股數讀不到')
    expect(qtyByName['測試丁(9904)']).toBe('1000股')
  })
})
