/**
 * Authority:
 * docs/design-handoff/2026-06-09設計交接檔/project/v2/CHIPS-PAGE-DESIGN-LOCK.md
 * 契約 2 規則 6（Window completeness / Calendar certainty gates the day sentence #1338）
 */
// @vitest-environment jsdom
// @ts-check
// #1338 full chain: real producer (api/cron/collect-chips.js + real sector builder)
// → real local CAS store → real api/chips-overview.js handler → JSON bytes →
// real useChipsOverview → ChipsPanel DOM. Upstream market data is fixture input;
// Holdings buildRecord is a synthetic DC fixture; this does not exercise its raw aggregation.
// This proves the chain in jsdom, not production, live FinMind/TWSE or a real 2028 calendar.
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import collectChips from '../../api/cron/collect-chips.js'
import chipsOverview, { _resetHeldCatalogCacheForTest } from '../../api/chips-overview.js'
import { buildSectorFlow } from '../../api/_lib/chips/sector-flow-builder.js'
import { writeChipsSnapshot } from '../../api/_lib/chips-snapshot-store.js'
import {
  buildSectorFlowAttempt,
  sectorFlowAttemptFields,
} from '../../api/_lib/chips/sector-flow-attempt.js'
import { ChipsPanel } from '../../src/components/chips/ChipsPanel.jsx'
import { completeSnapshot as withCurrentDomain } from '../fixtures/chips-complete-day.js'

// Consumer-side held overlay catalog only; the producer receives its own listedCatalog.
const catalog = vi.hoisted(() => ({ fetchListedStocksCatalog: vi.fn() }))
// This suite isolates the existing D/writer contract; PR-1b's real publication
// controller and E path are exercised in chips-overview.publication.test.js.
vi.mock('../../api/_lib/chips/publication-check.js', async (original) => ({
  ...(await original()),
  readPublicationReadiness: async () => ({ listed: true, otc: true }),
}))
vi.mock('../../api/_lib/chips/retarget-day.js', () => ({
  readRetargetDay: async () => null,
  resetRetargetDaysForTest: () => {},
}))
vi.mock('../../api/_lib/twse-market-data.js', async (original) => ({
  ...(await original()),
  fetchListedStocksCatalog: (...args) => catalog.fetchListedStocksCatalog(...args),
}))
vi.mock('../../api/_lib/require-portfolio.js', () => ({
  requirePortfolioOrLocalDev: () => ({ id: 'me', role: 'admin' }),
  PortfolioAccessError: class extends Error {},
}))
// Freshness clock boundary is fixed (same as the sector-contract reader test).
vi.mock('../../src/lib/freshness.js', async (original) => ({
  ...(await original()),
  resolveDegradedFreshness: ({ payload }) =>
    payload
      ? { status: 'fresh', action: 'serve', asOf: payload.date }
      : { status: 'missing', action: 'reject', asOf: null },
}))

// Frozen calendar fixture, independent of runtime calendar and producer code.
// Never derive expected dates from isTradingDay, computeTrailingTradingDates or actual output.
const calendarFixture = JSON.parse(
  readFileSync(path.join(process.cwd(), 'config/market-calendar/2026-compatibility.json'), 'utf8')
)
// 2027-12-31 is transcribed from the official 2027 tables; the frozen 2026 fixture stays untouched.
const nonTradingWeekdays = new Set([...calendarFixture.nonTradingWeekdays, '2027-12-31'])
const SEPT_WINDOW = ['2026-09-21', '2026-09-22', '2026-09-23', '2026-09-24', '2026-09-29']
const NEW_YEAR_WINDOW = ['2027-12-28', '2027-12-29', '2027-12-30', '2028-01-03', '2028-01-04']
const CRON_SECRET = 'coverage-chain-fixture-secret'
const FAILED_COPY = '本次更新失敗，顯示最近一次成功的資料。'
const UNKNOWN_COPY = '本期資料完整度未確認'
const ONE_STOCK = [{ code: '2330', name: 'fixture-2330', industryCode: '24' }]
const TEN_STOCKS = [
  '2330',
  '2303',
  '2454',
  '2317',
  '2382',
  '2308',
  '2412',
  '2881',
  '2882',
  '2891',
].map((code) => ({ code, name: `fixture-${code}`, industryCode: '24' }))

let root
let browser
/** @type {any[]} */
let served
const clients = []

function coreRecord(code, day) {
  // #1109 rejects domain-less holdings. The legacy sector pair in C5 remains
  // unchanged: its coverage is independent of this valid holdings cache row.
  return withCurrentDomain({
    date: day,
    holdings: {
      [code]: {
        code,
        status: 'ok',
        inst: 1200,
        margin: -2,
        big: 1,
        sectorCode: '24',
        asOf: { inst: day, margin: day, big: '2026-09-25' },
        sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
      },
    },
  }).holdings[code]
}

/**
 * @param {string} date
 * @param {{ listedCatalog?: any[], missingClose?: string[], missingCloseByCode?: Record<string, string[]>, missingT86?: Record<string, string[]>, failure?: boolean }} [options]
 */
async function produce(date, options = {}) {
  const {
    listedCatalog = ONE_STOCK,
    missingClose = [],
    missingCloseByCode = {},
    missingT86 = {},
    failure = false,
  } = options
  let status
  let body
  // Closed scheduled days return no close, like the producer trading-window witness.
  const fetchCloses = vi.fn(async (key) =>
    missingClose.includes(key) || nonTradingWeekdays.has(key)
      ? new Map()
      : new Map(
          listedCatalog
            .filter((row) => !(missingCloseByCode[key] || []).includes(row.code))
            .map((row) => [row.code, 100])
        )
  )
  const fetchT86 = vi.fn(async (key) =>
    listedCatalog
      .filter((row) => !(missingT86[key] || []).includes(row.code))
      .map((row) => ({ code: row.code, totalNet: 1_000_000 }))
  )
  await collectChips(
    { method: 'POST', headers: { authorization: `Bearer ${CRON_SECRET}` } },
    {
      setHeader() {},
      status(code) {
        status = code
        return this
      },
      json(value) {
        body = JSON.parse(JSON.stringify(value))
      },
      end() {},
    },
    {
      date,
      now: `${date}T08:00:00Z`,
      pauseMs: 0,
      sectorOuterBudgetMs: 300_000,
      withCronLock: async (_name, _options, fn) => fn(),
      logger: { info() {}, warn() {}, error() {} },
      loadTrackedStocks: async () => ({
        trackedStocks: [{ code: '2330', name: '台積電', type: '股票' }],
        records: [],
      }),
      buildRecord: async (code, { date: day }) => coreRecord(code, day),
      pruneSnapshots: async () => ({ deleted: [] }),
      markCronSuccessImpl: async () => {},
      markCronFailureImpl: async () => {},
      buildSectorFlow: async (input) => {
        if (failure) throw new Error('fixture build failure')
        return buildSectorFlow({ ...input, listedCatalog, fetchCloses, fetchT86 })
      },
    }
  )
  expect(status).toBe(200)
  return body
}

/** Real API handler; the hook only ever sees the serialized bytes. */
async function serveOverview(requestBody) {
  let bytes
  let status = 200
  await chipsOverview(
    { method: 'POST', body: requestBody },
    {
      setHeader() {},
      status(value) {
        status = value
        return this
      },
      json(value) {
        bytes = JSON.stringify(value)
      },
    }
  )
  expect(status).toBe(200)
  const payload = JSON.parse(bytes)
  served.push(payload)
  return payload
}

/** @param {string} day */
async function mountPanel(day) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  clients.push(client)
  render(
    <QueryClientProvider client={client}>
      <ChipsPanel
        holdings={[{ code: '2330', name: '台積電', kind: 'stock' }]}
        portfolioId="me"
        resolvedTradingDay={day}
      />
    </QueryClientProvider>
  )
  // Negative assertions hold during loading; wait for the served response and settled query.
  await waitFor(() => expect(served).toHaveLength(1))
  await waitFor(() => expect(client.isFetching()).toBe(0))
  await waitFor(() => expect(screen.getByTestId('chips-flow-spine')).toBeInTheDocument())
  return served[0]
}

function expectNoteBeforeSpine(testId) {
  const note = screen.getByTestId(testId)
  expect(note).toHaveAttribute('role', 'status')
  expect(note).toHaveClass('chips-flow-disclosure-note')
  expect(
    note.compareDocumentPosition(screen.getByTestId('chips-flow-spine')) &
      Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy()
  return note
}

function expectTier1(payload) {
  // Prove the unrelated holdings fixture was served from the stored snapshot,
  // rather than letting a rejected row trigger live fetching and degrade the flow.
  expect(payload.meta.cacheHit).toBe(true)
  expect(payload.holdings).toMatchObject([
    { code: '2330', status: 'ok', inst: 1200, margin: -2, big: 1 },
  ])
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(screen.queryByTestId('chips-flow-source-lkg')).toBeNull()
  expect(screen.queryByTestId('chips-flow-attempt-note')).toBeNull()
  expect(screen.getByTestId('chips-ink-hero-stat')).toHaveTextContent('1/1')
}

const { resetDayBuildAttemptsForTest } = await import('../../api/_lib/chips/holdings-day-reader.js')
beforeEach(async () => {
  resetDayBuildAttemptsForTest()
  root = await mkdtemp(path.join(os.tmpdir(), 'chips-coverage-chain-'))
  for (const [key, value] of Object.entries({
    CHIPS_SNAPSHOT_DATA_DIR: root,
    STORAGE_PRIMARY_CHIPS_SNAPSHOT: 'local',
    STORAGE_SHADOW_READ_CHIPS_SNAPSHOT: 'false',
    STORAGE_SHADOW_WRITE_CHIPS_SNAPSHOT: 'false',
    BLOB_READ_WRITE_TOKEN: '',
    GCS_BUCKET_PRIVATE: '',
    CRON_SECRET,
  }))
    vi.stubEnv(key, value)
  browser = new JSDOM('', { url: 'https://fixture.local/' })
  vi.stubGlobal('localStorage', browser.window.localStorage)
  served = []
  catalog.fetchListedStocksCatalog.mockReset()
  catalog.fetchListedStocksCatalog.mockResolvedValue([{ code: '2330', industryCode: '24' }])
  _resetHeldCatalogCacheForTest()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, init) => {
      if (String(url) !== '/api/chips-overview') throw new Error('Unexpected external I/O')
      const payload = await serveOverview(JSON.parse(init.body))
      return { ok: true, json: async () => payload, text: async () => '' }
    })
  )
})

afterEach(async () => {
  cleanup()
  for (const client of clients.splice(0)) client.clear()
  browser.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

describe('#1338 coverage note: producer → serialized API → real hook → UI', () => {
  it('C1 scheduled closures stay out of the window; a missing open day is a 交易日 (tier1)', async () => {
    const produced = await produce('2026-09-29', { missingClose: ['2026-09-24'] })
    expect(produced.calendarUnknownDates).toEqual([])
    const payload = await mountPanel('2026-09-29')
    expect(payload.sectorFlow.provenance.calendarUnknownDates).toEqual([])
    expect(payload.sectorFlow.provenance.contributingDates.expected).toEqual(SEPT_WINDOW)
    expect(payload.sectorFlow.provenance.coverage.mode).toBe('partial')
    expect(payload.sectorFlow.provenance.tier).toBe('tier1')
    expect(expectNoteBeforeSpine('chips-flow-coverage-note').textContent).toBe(
      '近 5 個交易日只有 4 天有資料（9/24 沒有可用資料）'
    )
    expectTier1(payload)
  })

  it('C2 day and stock shortfalls are both disclosed under partial_missing_stocks (tier1)', async () => {
    await produce('2026-09-29', {
      listedCatalog: TEN_STOCKS,
      missingClose: ['2026-09-24'],
      missingCloseByCode: { '2026-09-23': ['2303'] },
    })
    const payload = await mountPanel('2026-09-29')
    expect(payload.sectorFlow.provenance.coverage).toMatchObject({
      mode: 'partial_missing_stocks',
      droppedCodeCount: 1,
    })
    expect(payload.sectorFlow.provenance.calendarUnknownDates).toEqual([])
    const note = expectNoteBeforeSpine('chips-flow-coverage-note')
    expect(note.textContent).toBe(
      '近 5 個交易日只有 4 天有資料（9/24 沒有可用資料）；本期有 1 檔股票至少一天資料不齊'
    )
    expect(note.textContent).not.toContain('當日')
    expectTier1(payload)
  })

  it('C3 failed newer update keeps older pair as tier2 with attempt and coverage notes coexisting', async () => {
    await produce('2026-09-29', {
      listedCatalog: TEN_STOCKS,
      missingClose: ['2026-09-24'],
      missingCloseByCode: { '2026-09-23': ['2303'] },
    })
    await produce('2026-09-30', { failure: true })
    const payload = await mountPanel('2026-09-30')
    expect(payload.sectorFlow.resolvedTradingDay).toBe('2026-09-29')
    expect(payload.sectorFlow.provenance).toMatchObject({
      tier: 'tier2',
      latestAttemptStatus: 'failed',
      calendarUnknownDates: [],
      coverage: { mode: 'partial_missing_stocks', droppedCodeCount: 1 },
    })
    expect(expectNoteBeforeSpine('chips-flow-attempt-note').textContent).toBe(FAILED_COPY)
    expect(expectNoteBeforeSpine('chips-flow-coverage-note').textContent).toBe(
      '近 5 個交易日只有 4 天有資料（9/24 沒有可用資料）；本期有 1 檔股票至少一天資料不齊'
    )
    expect(screen.getByTestId('chips-flow-source-lkg').textContent).toBe(
      '可驗證歷史資料 · 降級來源'
    )
    expect(screen.getByTestId('chips-flow-as-of')).toHaveTextContent('截至 9/29')
    expect(screen.queryByTestId('chips-ink-hero-stat')).toBeNull()
  })

  it('C4 same-day failed retry keeps same-day tier2 without previous-period wording', async () => {
    await produce('2026-09-29', { missingClose: ['2026-09-24'] })
    await produce('2026-09-29', { failure: true })
    const payload = await mountPanel('2026-09-29')
    expect(payload.sectorFlow.resolvedTradingDay).toBe('2026-09-29')
    expect(payload.sectorFlow.provenance).toMatchObject({
      tier: 'tier2',
      latestAttemptStatus: 'failed',
    })
    expect(expectNoteBeforeSpine('chips-flow-attempt-note').textContent).toBe(FAILED_COPY)
    expect(expectNoteBeforeSpine('chips-flow-coverage-note').textContent).toBe(
      '近 5 個交易日只有 4 天有資料（9/24 沒有可用資料）'
    )
    expect(screen.getByTestId('chips-flow-source-lkg').textContent).not.toMatch(/前期|歷史/)
  })

  it('C5 legacy pair without coverage.mode reads unknown, never full (defensive; producer cannot emit it)', async () => {
    const day = '2026-10-08'
    const flow = {
      asOf: `${day}T08:00:00.000Z`,
      generatedAt: `${day}T08:00:00.000Z`,
      rows: [{ sectorCode: '24', sector: 'semiconductor', amt: 12 }],
      provenance: {
        sources: {
          catalog: 'twse:t187ap03_L',
          close: 'finmind:TaiwanStockPrice',
          institutional: 'twse:T86',
        },
      },
    }
    const attempt = buildSectorFlowAttempt({
      attemptId: 'legacy',
      requestedTradingDay: day,
      attemptedAt: `${day}T08:00:00.000Z`,
      completedAt: `${day}T08:01:00.000Z`,
      sectorFlow: flow,
    })
    expect(attempt.status).toBe('unknown')
    await writeChipsSnapshot(day, {
      date: day,
      generatedAt: `${day}T09:00:00.000Z`,
      holdings: { 2330: coreRecord('2330', day) },
      ...sectorFlowAttemptFields(flow, attempt),
    })
    const payload = await mountPanel(day)
    expect(payload.sectorFlow.provenance.coverage).toBeUndefined()
    expect(payload.sectorFlow.provenance.tier).toBe('tier1')
    expect(expectNoteBeforeSpine('chips-flow-coverage-note').textContent).toBe(UNKNOWN_COPY)
    expectTier1(payload)
  })

  it('C7 a missing calendar-unknown weekday is not called a 交易日 (tier1)', async () => {
    const produced = await produce('2028-01-04', { missingClose: ['2028-01-03'] })
    expect(produced.calendarUnknownDates).toEqual(['2028-01-03', '2028-01-04'])
    const payload = await mountPanel('2028-01-04')
    expect(payload.sectorFlow.provenance.calendarUnknownDates).toEqual(['2028-01-03', '2028-01-04'])
    expect(payload.sectorFlow.provenance.contributingDates).toMatchObject({
      expected: NEW_YEAR_WINDOW,
      dropped: [{ date: '2028-01-03', reason: 'missing_close' }],
    })
    expect(payload.sectorFlow.provenance.tier).toBe('tier1')
    const note = expectNoteBeforeSpine('chips-flow-coverage-note')
    expect(note.textContent).toBe(UNKNOWN_COPY)
    expect(note.textContent).not.toContain('交易日')
    expectTier1(payload)
  })

  it('C9 tier2 older pair with a missing calendar-unknown day keeps the attempt note and says unknown', async () => {
    await produce('2028-01-04', { missingClose: ['2028-01-03'] })
    await produce('2028-01-05', { failure: true })
    const payload = await mountPanel('2028-01-05')
    expect(payload.sectorFlow.resolvedTradingDay).toBe('2028-01-04')
    expect(payload.sectorFlow.provenance).toMatchObject({
      tier: 'tier2',
      latestAttemptStatus: 'failed',
      calendarUnknownDates: ['2028-01-03', '2028-01-04'],
    })
    expect(expectNoteBeforeSpine('chips-flow-attempt-note').textContent).toBe(FAILED_COPY)
    expect(expectNoteBeforeSpine('chips-flow-coverage-note').textContent).toBe(UNKNOWN_COPY)
    expect(screen.getByTestId('chips-flow-as-of')).toHaveTextContent('截至 1/4')
  })
})
