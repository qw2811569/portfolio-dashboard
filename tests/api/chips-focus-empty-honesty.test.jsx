// @vitest-environment jsdom

// #1109 FIX2 (Codex R2 R2-F1-EMPTY) · 無法判讀不得宣告無背離。
// CHIPS LOCK 契約 8 第 1 點：`cards:[]`「本期持倉中沒有價與籌碼明顯背離的標的」只有掃描
// universe 完整覆蓋 request 時才可顯示（stale/缺漏掃描不准謊稱無背離）。
//
// One chain, no hand-off files: the real producer (computeFocusSeriesByPortfolio, only its
// price / institutional transports injected) → its JSON persisted in a mocked snapshot store →
// the real chips-overview handler → the handler's JSON over a mocked fetch → the real
// useChipsOverview + ChipsPanel. Every expected value is a literal written here, never read
// back from the code under test. Fixture dates are synthetic (2026-06-01(Mon)…2026-06-11(Thu)),
// not market data.

import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

function defaultReadMeta(overrides = {}) {
  return {
    source: 'local',
    degraded: false,
    degradedReason: null,
    asOf: null,
    cacheUpdatedAt: null,
    remoteGeneration: null,
    writable: true,
    ...overrides,
  }
}

const unexpectedLiveFetch = async () => {
  throw new Error('fixture: the cached core rows must cover every requested code')
}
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
vi.mock('../../src/lib/dataAdapters/tdccLargeHolderAdapter.js', () => ({
  getTdccHoldingRowsForStock: unexpectedLiveFetch,
}))
vi.mock('../../src/lib/dataAdapters/twseInstitutionalAdapter.js', () => ({
  fetchInstitutionalFromOfficialSourceResult: unexpectedLiveFetch,
}))
vi.mock('../../src/lib/dataAdapters/twseMarginAdapter.js', () => ({
  fetchMarginFromOfficialSourceResult: unexpectedLiveFetch,
}))
vi.mock('../../api/_lib/chips/focus-series.js', async (original) => ({
  ...(await original()),
  fetchChipPriceSeries: async () => ({ rows: [], error: null }),
}))
vi.mock('../../api/_lib/twse-market-data.js', () => ({
  fetchListedStocksCatalog: vi.fn(async () => []),
}))
const store = {
  CHIPS_BASELINE_CALENDAR_DAYS: 20,
  snapshots: new Map(),
  meta: defaultReadMeta(),
  readChipsSnapshot: vi.fn(async (date) => store.snapshots.get(date) ?? null),
  readChipsSnapshotWithMeta: vi.fn(async (date) => ({
    payload: store.snapshots.get(date) ?? null,
    meta: store.meta,
  })),
  listChipsSnapshotStoreDates: vi.fn(async () => [...store.snapshots.keys()]),
  hasAnyLocalChipsSnapshot: vi.fn(async () => store.snapshots.size > 0),
  writeChipsSnapshot: vi.fn(async () => {}),
  readChipsSnapshotWithVersion: vi.fn(async () => null),
  writeChipsSnapshotIfVersion: vi.fn(async () => ({ versionToken: 'v1' })),
  isVersionConflictError: (e) => e?.name === 'VersionConflictError',
  getChipsSnapshotKey: (d) => `${String(d).slice(0, 10)}.json`,
  chipsSnapshotStore: {},
}
vi.mock('../../api/_lib/chips-snapshot-store.js', () => store)
vi.mock('../../api/_lib/require-portfolio.js', () => ({
  requirePortfolioOrLocalDev: vi.fn(() => ({ id: 'me', role: 'admin', owner: 'local-dev' })),
  PortfolioAccessError: class extends Error {},
}))

const { computeFocusSeriesByPortfolio } = await import('../../api/_lib/chips/focus-cron.js')
const { default: handler } = await import('../../api/chips-overview.js')
const { completeSnapshot: withCurrentDomain } = await import('../fixtures/chips-complete-day.js')
const { ChipsPanel } = await import('../../src/components/chips/ChipsPanel.jsx')
const {
  parseChipsLkgContainer,
  resolveChipsLkgEntry,
  projectChipsOverview,
  finalizeChipsProjection,
} = await import('../../src/lib/chipsClientLkg.js')
// Exercise the same storage codec and projection the hook consumes, not its retired export.
function projectLastGood(response, stored) {
  const { entry } = resolveChipsLkgEntry(
    parseChipsLkgContainer({
      raw: JSON.stringify({ schemaVersion: 4, entries: { test: { payload: stored } } }),
    }),
    { cacheIdentity: 'test', explicitDay: SNAP, incomingDate: response.date }
  )
  return finalizeChipsProjection(
    projectChipsOverview(response, entry, { requestedCodes: ['2330', '2454'], explicitDay: SNAP }),
    { read: 'ok', persisted: 'skipped-empty' }
  )
}
const { buildChipsOverviewQueryKey, CHIPS_OVERVIEW_CONTRACT_VERSION } =
  await import('../../src/lib/chipsProvenance.js')
const { isCertifiedFocusEmptyScan, isServableFocusSeries } =
  await import('../../src/lib/chipsFocusCoverage.js')

const SNAP = '2026-06-11' // Thu
const PRIOR = '2026-06-10' // Wed, inside the 16-day walkback window
const OLD = '2026-05-08' // Fri, beyond the walkback window → inventory fallback only
const DATES = [
  '2026-06-01',
  '2026-06-02',
  '2026-06-03',
  '2026-06-04',
  '2026-06-05',
  '2026-06-08',
  '2026-06-09',
  '2026-06-10',
  '2026-06-11',
]
const CODES = ['2330', '2454']
const NO_DIVERGENCE = '本期持倉中沒有價與籌碼明顯背離的標的'
const NOT_PRODUCED = '本期焦點分析尚未產出（盤後更新）'

// Price +10/day; institutional +800 張/day (co-moving → measured score below the floor, a
// judged「no divergence」) or −800 張/day (price up, chips down → a real 出貨嫌疑 card).
const priceUp = { rows: DATES.map((date, i) => ({ date, close: 100 + i * 10 })), error: null }
const instUp = { data: DATES.map((date) => ({ date, foreign: 800_000, investment: 0, dealer: 0 })) }
const instDown = {
  data: DATES.map((date) => ({ date, foreign: -800_000, investment: 0, dealer: 0 })),
}

/** price / inst transports per code; a function value is called (may throw). */
async function produce({ price = {}, inst = {}, deps = {} } = {}) {
  const pick = async (table, fallback, code) => {
    const value = code in table ? table[code] : fallback
    return typeof value === 'function' ? value() : value
  }
  return computeFocusSeriesByPortfolio({
    portfolios: [{ portfolioId: 'me', stocks: CODES.map((code) => ({ code })) }],
    snapshotDate: SNAP,
    startDate: DATES[0],
    generatedAt: `${SNAP}T10:00:00.000Z`,
    deps: {
      fetchPriceSeries: (code) => pick(price, priceUp, code),
      fetchInstRows: (code) => pick(inst, instUp, code),
      logger: { info: () => {}, warn: () => {} },
      ...deps,
    },
  })
}

function coreRow(code, date) {
  return {
    code,
    inst: 1200,
    big: 1.1,
    margin: -2.2,
    verdict: '集中',
    tone: 'cta',
    reason: 'fixture',
    status: 'ok',
    asOf: { inst: date, margin: date, big: '2026-06-05' },
    sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
  }
}

/** Persist one focus payload (or null) the way the cron's field patch does. */
function persist(date, focus) {
  store.snapshots.set(
    date,
    withCurrentDomain({
      date,
      generatedAt: `${date}T10:00:00.000Z`,
      holdings: Object.fromEntries(CODES.map((code) => [code, coreRow(code, date)])),
      focusSeriesByPortfolio: { me: focus },
    })
  )
}

async function serve() {
  let statusCode = 200
  let body
  const res = {
    setHeader() {},
    status(code) {
      statusCode = code
      return this
    },
    json(payload) {
      body = payload
      return payload
    },
  }
  await handler({ method: 'POST', body: { portfolioId: 'me', codes: CODES, date: SNAP } }, res)
  expect(statusCode).toBe(200)
  // The UI receives the bytes, not the handler's object graph.
  return JSON.parse(JSON.stringify(body))
}

let fetchSpy
let queryClient
function renderPanel(apiBody) {
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => apiBody,
    text: async () => '',
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient = client
  return render(
    <QueryClientProvider client={client}>
      <ChipsPanel
        holdings={CODES.map((code) => ({ code, name: `Stock ${code}`, kind: 'stock' }))}
        portfolioId="me"
        resolvedTradingDay={SNAP}
      />
    </QueryClientProvider>
  )
}

// The loading state renders the same unavailable block (「…尚未產出（盤後更新），資料更新中。」), so a
// negative assertion must first prove the API body was consumed: fetch called, query settled,
// loading marker gone. Only then is the absence of「沒有背離」evidence.
async function expectUnavailableNotEmpty(historyUnknown = false) {
  await waitFor(() => {
    expect(fetchSpy).toHaveBeenCalled()
    expect(queryClient.isFetching()).toBe(0)
    expect(screen.queryByTestId('chips-holdings-loading')).not.toBeInTheDocument()
  })
  expect(document.body.textContent).not.toContain(NO_DIVERGENCE)
  expect(screen.queryByTestId('chips-focus-empty')).not.toBeInTheDocument()
  expect(screen.queryByTestId('chips-holdings-error')).not.toBeInTheDocument()
  if (historyUnknown) {
    expect(screen.getByTestId('chips-focus-degraded')).toHaveTextContent(
      '焦點資料暫時無法更新；上次成功內容可用時會自動顯示。'
    )
    expect(screen.queryByTestId('chips-focus-unavailable')).not.toBeInTheDocument()
  } else {
    expect(screen.getByTestId('chips-focus-unavailable-kicker').textContent).toBe('盤後更新')
    expect(screen.getByTestId('chips-focus-unavailable').querySelector('p').textContent).toBe(
      `${NOT_PRODUCED}。`
    )
  }
}

let lkg
const { resetDayBuildAttemptsForTest } = await import('../../api/_lib/chips/holdings-day-reader.js')
beforeEach(() => {
  resetDayBuildAttemptsForTest()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-06-11T04:00:00.000Z'))
  store.snapshots.clear()
  store.meta = defaultReadMeta()
  lkg = new Map()
  window.localStorage.getItem.mockImplementation((key) => lkg.get(key) ?? null)
  window.localStorage.setItem.mockImplementation((key, value) => lkg.set(key, String(value)))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('producer · an empty answer is published only when every holding was judged', () => {
  it('complete co-moving scan → certified empty, every count literal', async () => {
    const out = await produce()
    expect(out.me.cards).toEqual([])
    expect(out.me.scope.codeCount).toBe(2)
    expect(out.me.provenance.coverage).toEqual({
      mode: 'full',
      scanned: 2,
      usable: 2,
      judged: 2,
      of: 2,
      seriesErrors: 0,
      reason: 'no_qualified_candidates',
    })
  })

  // Codex R2 R2-F1-EMPTY: no seriesError on either silent case.
  it('silent empty price (2454 {rows:[], error:null}) → null', async () => {
    const out = await produce({ price: { 2454: { rows: [], error: null } } })
    expect(out.me).toBeNull()
  })

  it('silent empty institutional (2454 {data:[]}) → null', async () => {
    const out = await produce({ inst: { 2454: { data: [] } } })
    expect(out.me).toBeNull()
  })

  it('explicit institutional error (2454 throws) → null', async () => {
    const out = await produce({
      inst: {
        2454: () => {
          throw new Error('fixture outage')
        },
      },
    })
    expect(out.me).toBeNull()
  })

  it('deadline cuts the scan after 2330 → null', async () => {
    let clock = 0
    const out = await computeFocusSeriesByPortfolio({
      portfolios: [{ portfolioId: 'me', stocks: CODES.map((code) => ({ code })) }],
      snapshotDate: SNAP,
      startDate: DATES[0],
      generatedAt: `${SNAP}T10:00:00.000Z`,
      deadlineMs: 50,
      deps: {
        now: () => clock,
        fetchPriceSeries: async () => {
          clock = 100 // the next holding's budget check sees the deadline passed
          return priceUp
        },
        fetchInstRows: async () => instUp,
        logger: { info: () => {}, warn: () => {} },
      },
    })
    expect(out.me).toBeNull()
  })

  // usable (data arrived, no error) is not judged: the model could not score these windows.
  it('sparse price (2454 one close, no error) → null', async () => {
    const out = await produce({
      price: { 2454: { rows: [{ date: SNAP, close: 100 }], error: null } },
    })
    expect(out.me).toBeNull()
  })

  it('sparse institutional (2454 three days, no error) → null', async () => {
    const out = await produce({ inst: { 2454: { data: instUp.data.slice(-3) } } })
    expect(out.me).toBeNull()
  })

  it('flat institutional series (2454 net 0 every day) cannot be scored → null', async () => {
    const out = await produce({
      inst: {
        2454: { data: DATES.map((date) => ({ date, foreign: 0, investment: 0, dealer: 0 })) },
      },
    })
    expect(out.me).toBeNull()
  })

  it('a real card is still published next to an unjudged holding', async () => {
    const out = await produce({
      inst: { 2330: instDown },
      price: { 2454: { rows: [], error: null } },
    })
    expect(out.me.cards.map((card) => card.code)).toEqual(['2330'])
    expect(out.me.cards[0].tag).toBe('出貨嫌疑')
    expect(out.me.provenance.coverage).toEqual({
      mode: 'full',
      scanned: 2,
      usable: 1,
      judged: 1,
      of: 2,
      seriesErrors: 0,
      reason: null,
    })
  })
})

describe('producer JSON → real handler → real ChipsPanel', () => {
  it('complete success empty → API serves cards:[] and the UI shows the empty state', async () => {
    persist(SNAP, (await produce()).me)
    const body = await serve()
    expect(body.focusSeries.cards).toEqual([])
    expect(body.focusSeries.asOf).toBe(SNAP)
    expect(body.focusSeries.isFallback).toBe(false)
    renderPanel(body)
    await waitFor(() => expect(screen.getByTestId('chips-focus-empty')).toBeInTheDocument())
    expect(screen.getByTestId('chips-focus-empty').textContent).toContain(NO_DIVERGENCE)
  })

  for (const [name, input] of [
    ['silent empty price', { price: { 2454: { rows: [], error: null } } }],
    ['silent empty institutional', { inst: { 2454: { data: [] } } }],
    ['sparse price', { price: { 2454: { rows: [{ date: SNAP, close: 100 }], error: null } } }],
  ]) {
    it(`${name} → producer null → API focusSeries null → UI unavailable, never「沒有背離」`, async () => {
      const out = await produce(input)
      expect(out.me).toBeNull()
      persist(SNAP, out.me)
      const body = await serve()
      expect(body.focusSeries).toBeNull()
      expect(body.meta.sections.focus.historyStatus).toBe('zero-history')
      renderPanel(body)
      await expectUnavailableNotEmpty()
    })
  }

  it('real card next to a silent holding → API serves the card, UI renders it', async () => {
    persist(
      SNAP,
      (await produce({ inst: { 2330: instDown }, price: { 2454: { rows: [], error: null } } })).me
    )
    const body = await serve()
    expect(body.focusSeries.cards.map((card) => card.code)).toEqual(['2330'])
    renderPanel(body)
    await waitFor(() => expect(screen.getByTestId('chip-focus-2330')).toBeInTheDocument())
    expect(document.body.textContent).not.toContain(NO_DIVERGENCE)
  })
})

// Copies persisted before FIX2 never carry `judged`; the Codex R2 copy is the exact shape the
// pre-fix producer wrote for the silent-empty price case (usable 1/2, seriesErrors 0).
const CODEX_R2_SILENT = {
  version: 1,
  generatedAt: `${SNAP}T14:00:00.000Z`,
  scope: {
    type: 'portfolio',
    portfolioId: 'me',
    codesHash: '2330|2454',
    codeCount: 2,
    universeCodes: ['2330', '2454'],
  },
  cards: [],
  provenance: {
    source: 'live',
    asOf: SNAP,
    coverage: {
      mode: 'full',
      scanned: 2,
      usable: 1,
      of: 2,
      seriesErrors: 0,
      reason: 'no_qualified_candidates',
    },
  },
}
function emptyScan(date, coverage, scope = {}) {
  return {
    ...CODEX_R2_SILENT,
    generatedAt: `${date}T14:00:00.000Z`,
    scope: { ...CODEX_R2_SILENT.scope, ...scope },
    provenance: { source: 'live', asOf: date, coverage },
  }
}
const CERTIFIED = {
  mode: 'full',
  scanned: 2,
  usable: 2,
  judged: 2,
  of: 2,
  seriesErrors: 0,
  reason: 'no_qualified_candidates',
}

describe('reader admission · persisted payloads (server today / walkback / inventory)', () => {
  it('Codex R2 silent copy (usable 1/2, no seriesError) → API null → UI unavailable', async () => {
    persist(SNAP, CODEX_R2_SILENT)
    const body = await serve()
    expect(body.focusSeries).toBeNull()
    renderPanel(body)
    await expectUnavailableNotEmpty()
  })

  it('pre-FIX2 copy with full counts but no judged count → API null', async () => {
    const { judged: _judged, ...withoutJudged } = CERTIFIED
    persist(SNAP, emptyScan(SNAP, withoutJudged))
    expect((await serve()).focusSeries).toBeNull()
  })

  it('judged 2/2 but usable 1 (fields disagree) → API null', async () => {
    persist(SNAP, emptyScan(SNAP, { ...CERTIFIED, usable: 1 }))
    expect((await serve()).focusSeries).toBeNull()
  })

  it('today silent → walkback serves the certified prior day, dated and marked fallback', async () => {
    persist(SNAP, CODEX_R2_SILENT)
    persist(PRIOR, emptyScan(PRIOR, CERTIFIED))
    const body = await serve()
    expect(body.focusSeries.cards).toEqual([])
    expect(body.focusSeries.asOf).toBe(PRIOR)
    expect(body.focusSeries.isFallback).toBe(true)
  })

  it('today silent, prior day silent too → walkback skips both → null', async () => {
    persist(SNAP, CODEX_R2_SILENT)
    persist(PRIOR, emptyScan(PRIOR, CODEX_R2_SILENT.provenance.coverage))
    expect((await serve()).focusSeries).toBeNull()
  })

  it('inventory fallback: an uncertified old empty scan is never served', async () => {
    persist(SNAP, CODEX_R2_SILENT)
    persist(OLD, emptyScan(OLD, CODEX_R2_SILENT.provenance.coverage))
    const body = await serve()
    expect(body.focusSeries).toBeNull()
  })

  it('inventory fallback: a certified old empty scan is served with its own date', async () => {
    persist(SNAP, CODEX_R2_SILENT)
    persist(OLD, emptyScan(OLD, CERTIFIED))
    const body = await serve()
    expect(body.focusSeries.cards).toEqual([])
    expect(body.focusSeries.asOf).toBe(OLD)
    expect(body.focusSeries.isFallback).toBe(true)
  })
})

describe('admission rule · every field must agree', () => {
  const scan = (coverage, scope = {}) => emptyScan(SNAP, coverage, scope)
  it.each([
    ['certified', scan(CERTIFIED), true],
    ['usable 1 of 2', scan({ ...CERTIFIED, usable: 1 }), false],
    ['judged 1 of 2', scan({ ...CERTIFIED, judged: 1 }), false],
    ['scanned 1 of 2', scan({ ...CERTIFIED, scanned: 1 }), false],
    ['seriesErrors 1', scan({ ...CERTIFIED, seriesErrors: 1 }), false],
    ['mode sampled', scan({ ...CERTIFIED, mode: 'sampled' }), false],
    ['FIX1 reason', scan({ ...CERTIFIED, reason: 'partial_series_unavailable' }), false],
    [
      'of 0',
      scan({ ...CERTIFIED, scanned: 0, usable: 0, judged: 0, of: 0 }, { codeCount: 0 }),
      false,
    ],
    ['judged as string', scan({ ...CERTIFIED, judged: '2' }), false],
    ['codeCount disagrees', scan(CERTIFIED, { codeCount: 1 }), false],
    ['no coverage', { ...CODEX_R2_SILENT, provenance: { source: 'live' } }, false],
  ])('%s → certified %s', (_name, series, expected) => {
    expect(isCertifiedFocusEmptyScan(series)).toBe(expected)
    expect(isServableFocusSeries(series)).toBe(expected)
  })

  it('a real card list is servable regardless of coverage', () => {
    expect(isServableFocusSeries({ ...CODEX_R2_SILENT, cards: [{ code: '2330' }] })).toBe(true)
  })
})

describe('client LKG · a pre-fix empty scan in localStorage never resurrects「沒有背離」', () => {
  function seedLkg(focusSeries) {
    const identity = buildChipsOverviewQueryKey({
      portfolioId: 'me',
      codes: CODES,
      date: SNAP,
      version: CHIPS_OVERVIEW_CONTRACT_VERSION,
    })
      .slice(2)
      .join(':')
    lkg.set(
      'pf-chips-overview-lkg-v1',
      JSON.stringify({
        schemaVersion: 4,
        entries: {
          [identity]: {
            cachedAt: `${PRIOR}T14:00:00.000Z`,
            payload: { date: PRIOR, holdings: [], focusSeries, meta: { snapshotDate: PRIOR } },
          },
        },
      })
    )
  }

  it('degraded API (focus null, unknown history) + uncertified LKG empty scan → UI unavailable', async () => {
    store.meta = defaultReadMeta({ degraded: true, degradedReason: 'remote-unavailable' })
    persist(SNAP, CODEX_R2_SILENT)
    const body = await serve()
    expect(body.focusSeries).toBeNull()
    expect(body.provenance.status).toBe('degraded')
    expect(body.meta.sections.focus.historyStatus).toBe('unknown')
    seedLkg(emptyScan(PRIOR, CODEX_R2_SILENT.provenance.coverage))
    renderPanel(body)
    await expectUnavailableNotEmpty(true)
  })

  it('projection: uncertified LKG focus is dropped, certified LKG focus is reused', () => {
    const degraded = { date: SNAP, focusSeries: null, provenance: { status: 'degraded' } }
    const dropped = projectLastGood(degraded, {
      focusSeries: emptyScan(PRIOR, CODEX_R2_SILENT.provenance.coverage),
    })
    expect(dropped.focusSeries).toBeNull()
    const reused = projectLastGood(degraded, {
      focusSeries: emptyScan(PRIOR, CERTIFIED),
    })
    expect(reused.focusSeries.cards).toEqual([])
    expect(reused.focusSeries.isFallback).toBe(true)
  })
})
