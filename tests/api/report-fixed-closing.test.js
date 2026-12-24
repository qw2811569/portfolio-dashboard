// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildFixedClosingReport } from '../../src/lib/fixedClosingReport.js'

const stores = vi.hoisted(() => ({
  readBrainWithMeta: vi.fn(),
  readBrainObjectWithMeta: vi.fn(),
  readAnalysisHistoryIndexWithMeta: vi.fn(),
  readAnalysisHistoryRecordWithMeta: vi.fn(),
  readClosePricesWithMeta: vi.fn(),
}))

vi.mock('../../api/_lib/brain-store.js', async (importOriginal) => ({
  ...(await importOriginal()),
  readBrainWithMeta: stores.readBrainWithMeta,
  readBrainObjectWithMeta: stores.readBrainObjectWithMeta,
}))
vi.mock('../../api/_lib/analysis-history-store.js', async (importOriginal) => ({
  ...(await importOriginal()),
  readAnalysisHistoryIndexWithMeta: stores.readAnalysisHistoryIndexWithMeta,
  readAnalysisHistoryRecordWithMeta: stores.readAnalysisHistoryRecordWithMeta,
}))
vi.mock('../../api/_lib/close-price-store.js', async (importOriginal) => ({
  ...(await importOriginal()),
  readClosePricesWithMeta: stores.readClosePricesWithMeta,
}))
vi.mock('../../api/_lib/primary-account-auth.js', () => ({
  withPrimaryAccountOwnerAuth: (fn) => fn,
}))

const { default: handler } = await import('../../api/report.js')

function okMeta() {
  return {
    source: 'local',
    degraded: false,
    degradedReason: null,
    asOf: '2026-12-23T14:35:00.000Z',
    cacheUpdatedAt: '2026-12-23T14:35:00.000Z',
    remoteGeneration: null,
    writable: true,
  }
}

function createRes() {
  const headers = {}
  return {
    headers,
    statusCode: 200,
    body: '',
    setHeader(key, value) {
      headers[key] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    send(body) {
      this.body = String(body)
      return this
    },
  }
}

describe('api/report fixed-format closing analysis rendering', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    stores.readBrainWithMeta.mockResolvedValue({ payload: null, meta: okMeta() })
    stores.readBrainObjectWithMeta.mockResolvedValue({ payload: null, meta: okMeta() })
    stores.readClosePricesWithMeta.mockResolvedValue({ payload: null, meta: okMeta() })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('renders both fixed-format and legacy AI reports with proper HTML escaping and no undefined/null text', async () => {
    const fixedReport = buildFixedClosingReport({
      dataDate: '2026-12-23',
      holdings: [{ code: '2330', name: '台積電<script>&', qty: 1000, cost: 900, type: '股票' }],
      holdingsSource: 'local-holdings',
      closePrices: {
        2330: { close: 1020, previousClose: 1000, change: 20, asOf: '2026-12-23' },
      },
      chips: { 2330: { verdict: '外資買超', reason: '連 3 買' } },
      chipsDate: '2026-12-23',
      previousChips: { 2330: { verdict: '中性', reason: '觀望' } },
      previousChipsDate: '2026-12-22',
      valuations: {},
      newsItems: [],
      events: [],
      eventsStatus: 'empty',
      id: 200,
      time: '22:35',
      generatedAt: '2026-12-23T22:35:00+08:00',
    })
    const legacyAiReport = {
      id: 100,
      date: '2026/12/22',
      time: '22:35',
      totalTodayPnl: null,
      aiInsight: '舊版 AI 結論 <img src=x onerror=alert(1)> & "ok"',
      analysisStatus: 'succeeded',
      analysisStage: 't1-confirmed',
    }

    stores.readAnalysisHistoryIndexWithMeta.mockResolvedValue({
      payload: [
        { id: 200, date: '2026/12/23', time: '22:35' },
        { id: 100, date: '2026/12/22', time: '22:35' },
      ],
      rawPayload: null,
      meta: okMeta(),
    })
    stores.readAnalysisHistoryRecordWithMeta.mockImplementation(async (ref) => ({
      payload: ref.id === 200 ? fixedReport : legacyAiReport,
      meta: okMeta(),
    }))

    const res = createRes()
    await handler({ method: 'GET', query: {} }, res)

    expect(res.statusCode).toBe(200)
    expect(res.body).toContain('<h2>近 7 日分析</h2>')
    expect(res.body).toContain('固定格式（無 AI，無預測）')
    expect(res.body).toContain('台積電&lt;script&gt;&amp;')
    expect(res.body).toContain('&lt;img src=x onerror=alert(1)&gt; &amp; "ok"')
    expect(res.body).not.toContain('<script>')
    expect(res.body).not.toContain('<img src=x')
    expect(res.body).not.toContain('undefined')
    expect(res.body).not.toContain('null')
  })
})
