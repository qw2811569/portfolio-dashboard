// @ts-check
// @vitest-environment node
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { buildCloseEvidence, readCloseEvidence } from '../../api/_lib/close-price-evidence.js'
import { certifyClosePriceCandidate } from '../../api/_lib/close-price-read-guard.js'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ synthetic: null, useSynthetic: false }))
// Sealed close writes need an effective gcs primary (#1119 F1); the QS witness seals into this.
const gcsFake = vi.hoisted(() => ({ current: /** @type {any} */ (null) }))
vi.mock('../../api/_lib/gcs-storage.js', async (importOriginal) => {
  const { switchableGcsStorageModule } = await import('./_lib/helpers/gcs-mock.js')
  return switchableGcsStorageModule(await importOriginal(), gcsFake)
})
const stores = vi.hoisted(() => ({
  brain: vi.fn(),
  object: vi.fn(),
  history: vi.fn(),
  close: vi.fn(),
}))

vi.mock('../../src/lib/closeSnapshotValuation.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    valueHoldingsFromCloseSnapshot: vi.fn((raw, snapshot) =>
      state.useSynthetic ? state.synthetic : actual.valueHoldingsFromCloseSnapshot(raw, snapshot)
    ),
  }
})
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

const { valueHoldingsFromCloseSnapshot: valueSpy } =
  await import('../../src/lib/closeSnapshotValuation.js')
const { LEGACY_HOLDINGS_KEY, LEGACY_EVENTS_KEY } = await import('../../api/_lib/brain-store.js')
const { default: handler } = await import('../../api/report.js')
const { valueHoldingsFromCloseSnapshot: realValue } = await vi.importActual(
  '../../src/lib/closeSnapshotValuation.js'
)

const raw = [
  {
    code: '2330',
    name: '甲',
    type: 'stock',
    qty: 10,
    cost: 100,
    price: 999,
    value: 999999,
    pnl: 9999,
    pct: 999,
  },
  {
    code: '1503',
    name: '乙',
    type: 'stock',
    qty: 10,
    cost: 200,
    price: 999,
    value: 999999,
    pnl: 9999,
    pct: 999,
  },
  {
    code: '2317',
    name: '丙',
    type: 'stock',
    qty: 10,
    cost: 300,
    price: 999,
    value: 999999,
    pnl: 9999,
    pct: 999,
  },
  {
    code: '2603',
    name: '丁',
    type: 'stock',
    qty: 10,
    cost: null,
    price: 999,
    value: 999999,
    pnl: 9999,
    pct: 999,
  },
  {
    code: '2454',
    name: '戊',
    type: 'stock',
    qty: 10,
    cost: 400,
    price: 999,
    value: 999999,
    pnl: 9999,
    pct: 999,
  },
]
const snapshot = {
  date: '2026-06-12',
  asOf: '2026-06-12T13:30:00+08:00',
  basis: 'shioaji-raw',
  prices: Object.fromEntries(
    [
      ['2330', 150],
      ['1503', 180],
      ['2603', 410],
      ['2454', 500],
    ].map(([code, close]) => [code, { close, ts: 't', exchange: 'TSE' }])
  ),
  meta: {
    source: 'shioaji',
    sourceUniverse: 'tracked-stocks',
    collector: 'shioaji_close.py',
    collectedAt: '2026-06-12T14:00:00.000Z',
    universeCount: 4,
    priceCount: 4,
    errorCount: 0,
    readOnly: { SHIOAJI_READONLY: 'true', SHIOAJI_ALLOW_ORDER: 'false' },
  },
}
const meta = {
  source: 'remote',
  degraded: false,
  asOf: '2026-06-12T09:00:00.000Z',
  cacheUpdatedAt: '2026-06-12T09:00:00.000Z',
}

// Entirely independent of realValue: every visible valuation cell is intentionally different.
// Coverage 5/5 deliberately conflicts with excluded: the witness proves report reads both fields.
const S = {
  rows: [
    { ...raw[0], price: 711, value: 7110, pnl: 6110, pct: 611, integrityIssue: null },
    { ...raw[1], price: 0, value: null, pnl: null, pct: null, integrityIssue: 'missing-price' },
    { ...raw[2], price: 933, value: 9330, pnl: 6330, pct: 211, integrityIssue: null },
    { ...raw[3], cost: 500, price: 101, value: 1010, pnl: -3990, pct: -79.8, integrityIssue: null },
    {
      ...raw[4],
      cost: null,
      price: 877,
      value: 8770,
      pnl: null,
      pct: null,
      integrityIssue: 'missing-cost',
    },
  ],
  aggregate: {
    costBasis: 59999,
    pricedValue: 88887,
    knownCostBasis: 60000,
    knownMarketValue: 88888,
    pnl: 12345,
    retPct: 20.58,
    missingPriceCount: 1,
    missingCostCount: 2,
  },
  excluded: [{ code: '1503', name: '乙', reason: 'no-close' }],
  coverage: { eligible: 5, priced: 5 },
}

function response() {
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
async function report() {
  const res = response()
  await handler({ method: 'GET', query: {}, headers: {} }, res)
  return res
}
function view(res) {
  const doc = new JSDOM(res.payload).window.document
  const summary = [...doc.querySelectorAll('h2')].find((h) => h.textContent === '投資組合總覽')
  const detail = [...doc.querySelectorAll('h2')].find((h) => h.textContent === '持倉明細')
  const paragraphs = [...doc.querySelectorAll('p')]
  const summaryText = summary.nextElementSibling.textContent
  const summaryCells = summaryText.match(
    /總成本：([^|]+) \| 總市值：([^|]+) \| 損益：([^（]+)（([^）]+)）(.*)/
  )
  return {
    coverage: doc.querySelector('[data-report-valuation-asof]').textContent,
    summary: summaryText,
    summaryCells: summaryCells?.slice(1),
    count: summary.nextElementSibling.nextElementSibling.textContent,
    noClose: paragraphs.find(
      (p) => p.textContent.startsWith('以下') && p.textContent.includes('無收盤價')
    )?.textContent,
    table: [...detail.nextElementSibling.querySelectorAll('tr')]
      .slice(1)
      .map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent)),
    winners: paragraphs.find((p) => p.textContent.startsWith('獲利排行'))?.textContent,
    losers: paragraphs.find((p) => p.textContent.startsWith('虧損排行'))?.textContent,
    status: res.headers['x-report-data-status'],
  }
}

describe('report consumes the shared close valuation result', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-12T15:00:00+08:00'))
    state.useSynthetic = false
    state.synthetic = S
    stores.brain.mockResolvedValue({ payload: { stats: {} }, meta })
    stores.history.mockResolvedValue({ payload: null, meta })
    stores.object.mockImplementation(async (key) => ({
      payload: key === LEGACY_HOLDINGS_KEY ? raw : key === LEGACY_EVENTS_KEY ? [] : null,
      meta,
    }))
    stores.close.mockImplementation(async (date) =>
      date === '2026-06-12' ? { payload: snapshot, meta } : { payload: null, meta }
    )
  })
  afterEach(() => vi.useRealTimers())

  // Wired into existing check:report-valuation-asof-contract in verify:local:static.
  it('QS-only real store (in-memory GCS) feeds API and report without changing legacy projection', async () => {
    const store = await vi.importActual('../../api/_lib/close-price-store.js')
    const root = await mkdtemp(path.join(os.tmpdir(), 'qs-report-store-'))
    const saved = { ...process.env }
    try {
      process.env.CLOSE_PRICE_DATA_DIR = root
      process.env.STORAGE_PRIMARY_CLOSE_PRICE = 'gcs'
      process.env.GCS_BUCKET_PRIVATE = 'unit-test-private'
      const { createGcsMock } = await import('./_lib/helpers/gcs-mock.js')
      gcsFake.current = createGcsMock()
      const legacy = structuredClone(snapshot)
      legacy.errors = []
      Object.assign(legacy.meta, {
        trackedTotal: 4,
        skippedNonEquity: 0,
        noDataSkips: 0,
        noDataSkipCodes: [],
        diagnostics: 0,
        universeCoverage: {
          status: 'complete',
          missingHoldingsPortfolios: [],
          conflictingHoldingsPortfolios: [],
          unresolvedIdentityCodes: [],
        },
      })
      for (const row of Object.values(legacy.prices)) row.ts = '2026-06-12T10:00:00+08:00'
      stores.close.mockResolvedValue({ payload: legacy, meta })
      const baselineResponse = await report()
      expect(baselineResponse.statusCode).toBe(200)
      expect(baselineResponse.headers['x-report-data-status']).toBe('partial')
      const baseline = view(baselineResponse)
      expect(baseline.coverage).toContain('覆蓋 4/5 檔')
      expect(baseline.table[0].slice(0, 5)).toEqual(['甲(2330)', 'stock', '10股', '100', '150'])
      const s4 = structuredClone(legacy)
      s4.meta.closeEvidence = {
        schemaVersion: 1,
        rows: Object.fromEntries(
          Object.entries(s4.prices).map(([code, row]) => [
            code,
            buildCloseEvidence(code, row, s4.date),
          ])
        ),
      }
      expect((await store.writeClosePricesCreateOnly(s4.date, s4)).outcome).toBe('sealed')
      const readback = await store.readClosePricesWithMeta(s4.date)
      // Consumers read the store on every call; dropping the local copy means only the
      // remote bucket can serve them.
      await rm(root, { recursive: true, force: true })
      stores.close.mockImplementation((date, options) =>
        store.readClosePricesWithMeta(date, options)
      )
      const s4Response = await report()
      expect(s4Response.statusCode).toBe(200)
      expect(s4Response.headers['x-report-data-status']).toBe('partial')
      expect(view(s4Response)).toEqual(baseline)
      const guard = certifyClosePriceCandidate(readback, s4.date, 'qs-witness')
      expect(guard.evidence.rows['2330'].eligibility.status).toBe('unverified')
      const api = (await import('../../api/close-price.js')).default
      const res = {
        statusCode: 200,
        payload: null,
        headers: {},
        setHeader(k, v) {
          this.headers[k] = v
        },
        status(n) {
          this.statusCode = n
          return this
        },
        json(v) {
          this.payload = v
          return v
        },
      }
      await api({ method: 'GET', query: {}, headers: {} }, res)
      expect(res.statusCode).toBe(200)
      expect(res.payload.prices['2330']).toEqual({ close: 150 })
      expect(res.payload.evidence.rows['2330'].proof).toEqual(s4.meta.closeEvidence.rows['2330'])
      expect(res.payload.asOf).toBe('2026-06-12')
      expect(res.payload.storage).toMatchObject({ source: 'remote', degraded: false })
      const bad = structuredClone(s4)
      bad.meta.closeEvidence.extra = true
      expect(() => certifyClosePriceCandidate({ payload: bad }, s4.date, 'qs-witness')).toThrow(
        /schema/
      )
      // Fixture approval is deliberately local to this assertion, never runtime.
      const approval = {
        enabled: true,
        version: 1,
        rules: [{ id: 'fixture', evidenceRef: 'test:fixed', accepts: () => true }],
      }
      expect(readCloseEvidence(null, s4.prices['2330'], '2330', s4.date, approval).status).toBe(
        'unverified'
      )
    } finally {
      process.env = saved
      gcsFake.current = null
      await rm(root, { recursive: true, force: true })
    }
  })

  it('B-1/B-2/B-3/B-6: every formatted valuation cell follows S, control sees distinct R, exactly one call per request', async () => {
    const R = realValue(raw, snapshot)
    expect(R.coverage).toEqual({ eligible: 5, priced: 4 })
    const control = view(await report())
    expect(valueSpy).toHaveBeenCalledTimes(1)
    state.useSynthetic = true
    const synthetic = view(await report())
    expect(valueSpy).toHaveBeenCalledTimes(2)
    expect(synthetic.coverage).toContain('覆蓋 5/5 檔')
    expect(synthetic.summary).toBe(
      '總成本：60,000（不含 2 檔缺成本） | 總市值：88,888 | 損益：+12345（+20.58%）（另有 1 檔在截至日無收盤價未計入；2 檔缺成本未計入損益／報酬）'
    )
    expect(synthetic.summaryCells).toEqual([
      '60,000（不含 2 檔缺成本）',
      '88,888',
      '+12345',
      '+20.58%',
      '（另有 1 檔在截至日無收盤價未計入；2 檔缺成本未計入損益／報酬）',
    ])
    expect(synthetic.count).toBe('持股數：5 檔')
    expect(synthetic.noClose).toBe('以下 1 檔在截至日無收盤價，未計入：乙(1503)')
    expect(synthetic.table).toEqual([
      ['甲(2330)', 'stock', '10股', '100', '711', '7,110', '+6110', '+611%'],
      ['乙(1503)', 'stock', '10股', '200', '無收盤價', '—', '—', '—'],
      ['丙(2317)', 'stock', '10股', '300', '933', '9,330', '+6330', '+211%'],
      ['丁(2603)', 'stock', '10股', '500', '101', '1,010', '-3990', '-79.8%'],
      ['戊(2454)', 'stock', '10股', '資料缺失', '877', '8,770', '—', '—'],
    ])
    expect(synthetic.winners).toBe('獲利排行：甲(+611%)、丙(+211%)')
    expect(synthetic.losers).toBe('虧損排行：丁(-79.8%)')
    expect(synthetic.status).toBe('ok')
    for (const key of ['coverage', 'summary', 'noClose', 'winners', 'losers', 'status']) {
      expect(control[key], `${key}: control must expose R`).toBeTruthy()
      expect(control[key], `${key}: formatted S and R must differ`).not.toBe(synthetic[key])
    }
    for (let i = 0; i < synthetic.summaryCells.length; i++) {
      expect(control.summaryCells[i], `R overview cell ${i}`).toBeTruthy()
      expect(control.summaryCells[i], `S/R distinct overview cell ${i}`).not.toBe(
        synthetic.summaryCells[i]
      )
    }
    for (let i = 0; i < synthetic.table.length; i++) {
      for (let j = 4; j < 8; j++) {
        expect(control.table[i][j], `R row ${i} cell ${j}`).toBeDefined()
        expect(control.table[i][j], `S/R distinct row ${i} cell ${j}`).not.toBe(
          synthetic.table[i][j]
        )
      }
    }
  })

  it('a stock and a warrant sharing a code keep their own price cells', async () => {
    stores.object.mockImplementation(async (key) => ({
      payload:
        key === LEGACY_HOLDINGS_KEY
          ? [
              { code: '2330', name: '股票列', type: 'stock', qty: 10, cost: 100 },
              { code: '2330', name: '權證列', type: '權證', qty: 10, cost: 100 },
            ]
          : [],
      meta,
    }))
    const { table } = view(await report())
    expect(table.map((row) => row.slice(0, 5))).toEqual([
      ['股票列(2330)', 'stock', '10股', '100', '150'],
      ['權證列(2330)', '權證', '10股', '100', '此來源不涵蓋；市場日期未知'],
    ])
  })

  it('B-3: no eligible rows still call once with null and no price read', async () => {
    stores.object.mockImplementation(async (key) => ({
      payload:
        key === LEGACY_HOLDINGS_KEY
          ? [{ code: '053848', name: '權證', type: '權證', qty: 1, cost: 2 }]
          : [],
      meta,
    }))
    const res = await report()
    expect(res.headers['x-report-data-status']).toBe('not-needed')
    expect(valueSpy).toHaveBeenCalledTimes(1)
    expect(valueSpy.mock.calls[0][1]).toBeNull()
    expect(stores.close).not.toHaveBeenCalled()
  })

  it('B-5: gate includes this witness and preserves the existing three files', () => {
    const script = JSON.parse(readFileSync('package.json', 'utf8')).scripts[
      'check:report-valuation-asof-contract'
    ]
    for (const file of [
      'report-close-snapshot-valuation.test.js',
      'report-data-asof.test.js',
      'report.remote-gcs.test.js',
      'report-primary-account-auth.test.js',
    ])
      expect(script).toContain(file)
  })
})
