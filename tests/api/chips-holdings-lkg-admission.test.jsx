// @vitest-environment jsdom

// #1109 FIX3 (Codex R3 R3-F1) · the browser holdings last-known-good never resurrects a
// withdrawn aggregation. Decision 2026-10-11-chips-core-cache-winner-policy §2.1 第 3 點:
// a stored row is reused only on its OWN current-aggregation domain. Legacy (no domain),
// withdrawn (v1) and unknown (v9) rows may carry the partial sum v2 withdrew, so a degraded
// response whose 2330 is fetch_failed must keep `inst: null`, never the stored 600.
//
// Two layers: the projection itself, and one chain without hand-off files — the real
// chips-overview handler (storage degraded, live upstream down) → its JSON over a mocked
// fetch → the real useChipsOverview reading localStorage → the real ChipsPanel. Every
// expected value is a literal written here. Fixture dates are synthetic
// (2026-06-01(Mon)…2026-06-12(Fri)), not market data.

import { completeFixture } from '../fixtures/chips-complete-day.js'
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

const upstreamDown = async () => {
  throw new Error('fixture: upstream offline')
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
  getTdccHoldingRowsForStock: upstreamDown,
}))
vi.mock('../../src/lib/dataAdapters/twseInstitutionalAdapter.js', () => ({
  fetchInstitutionalFromOfficialSourceResult: upstreamDown,
}))
vi.mock('../../src/lib/dataAdapters/twseMarginAdapter.js', () => ({
  fetchMarginFromOfficialSourceResult: upstreamDown,
}))
const priceSeriesMock = vi.hoisted(() =>
  vi.fn(async () => {
    throw new Error('fixture: price upstream offline')
  })
)
// The live handler also requests price sanity for each code. Fail at that I/O
// boundary, keeping the real builder/handler and the focus schema helpers.
vi.mock('../../api/_lib/chips/focus-series.js', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchChipPriceSeries: priceSeriesMock,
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

const { default: handler } = await import('../../api/chips-overview.js')
const { resetDayBuildAttemptsForTest } = await import('../../api/_lib/chips/holdings-day-reader.js')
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

const SNAP = '2026-06-11' // Thu: the request day
const PRIOR = '2026-06-10' // Wed: the day the browser stored its last-known-good
const LATER = '2026-06-12' // Fri: after the request day
const CODES = ['2330', '2454']
const LKG_KEY = 'pf-chips-overview-lkg-v1'

/** A literal row domain; the version strings are written here, not read from the code. */
function domain(code, overrides = {}) {
  return {
    schemaVersion: 1,
    snapshotDay: PRIOR,
    code,
    requestedStartDate: '2026-06-01',
    requestedEndDate: PRIOR,
    aggregationVersion: 'chips-core-v2',
    includePriceSanity: true,
    priceStartDate: '2026-05-27',
    priceEndDate: PRIOR,
    priceAggregationVersion: 'chips-price-sanity-v1',
    ...overrides,
  }
}

/** A stored usable row; `rowDomain` undefined = legacy (no coreBuild at all). */
function storedRow(code, { inst = 600, rowDomain } = {}) {
  const row = {
    code,
    inst,
    big: 1.1,
    margin: -2.2,
    latestForeignLots: 120,
    priceWindowDeltaPct: 3.5,
    institutional: { foreign: inst, investment: 0, dealer: 0, total: inst },
    verdict: '集中',
    tone: 'cta',
    reason: 'fixture stored row',
    status: 'ok',
    asOf: { inst: PRIOR, margin: PRIOR, big: '2026-06-05' },
    sources: {
      institutional: { status: 'ok', isPartial: false },
      margin: { status: 'ok', isPartial: false },
      tdcc: { status: 'ok', isPartial: false },
    },
    ...(rowDomain === undefined ? {} : { coreBuild: { domain: rowDomain } }),
  }
  if (rowDomain === undefined) return row
  const complete = completeFixture(row, rowDomain.snapshotDay)
  return { ...complete, coreBuild: { ...complete.coreBuild, domain: rowDomain } }
}

const KINDS = {
  legacy: undefined,
  v1: domain('2330', { aggregationVersion: 'chips-core-v1' }),
  v9: domain('2330', { aggregationVersion: 'chips-core-v9' }),
}

function failedRow(code) {
  return { code, status: 'fetch_failed', inst: null, margin: null, big: null }
}

function degradedResponse(rows = CODES.map(failedRow), overrides = {}) {
  return {
    date: SNAP,
    holdings: rows,
    focusSeries: null,
    sectorFlow: null,
    provenance: { status: 'degraded' },
    meta: { snapshotDate: null },
    ...overrides,
  }
}

function lastGood(rows, overrides = {}) {
  return {
    date: PRIOR,
    holdings: rows,
    provenance: { status: 'live', resolvedTradingDay: PRIOR },
    meta: { snapshotDate: PRIOR },
    ...overrides,
  }
}

function project(rows, response = degradedResponse()) {
  return projectLastGood(response, lastGood(rows))
}

function byCode(payload, code) {
  return payload.holdings.find((row) => row.code === code)
}

describe('projection · only a row on its own current domain is reused', () => {
  for (const [kind, rowDomain] of Object.entries(KINDS)) {
    it(`${kind} stored 600 never replaces the failed null`, () => {
      const out = project([storedRow('2330', { rowDomain })])
      expect(byCode(out, '2330').inst).toBeNull()
      expect(byCode(out, '2330').status).toBe('fetch_failed')
      expect(out.meta?.clientLastGood).toBeUndefined()
    })
  }

  it.each([
    ['schemaVersion 2', { schemaVersion: 2 }],
    ['snapshotDay not a date', { snapshotDay: '2026-06-31' }],
    ['requested window reversed', { requestedStartDate: '2026-06-11' }],
    ['aggregationVersion missing', { aggregationVersion: '' }],
    ['price window on a no-price domain', { includePriceSanity: false }],
  ])('invalid domain (%s) is not reused', (_label, overrides) => {
    const out = project([storedRow('2330', { rowDomain: domain('2330', overrides) })])
    expect(byCode(out, '2330').inst).toBeNull()
  })

  it('a domain stamped for another code is not reused', () => {
    const out = project([storedRow('2330', { rowDomain: domain('2454') })])
    expect(byCode(out, '2330').inst).toBeNull()
  })

  it('an owning day after the request day is not reused', () => {
    const rowDomain = domain('2330', {
      snapshotDay: LATER,
      requestedEndDate: LATER,
      priceEndDate: LATER,
    })
    const out = project([storedRow('2330', { rowDomain })])
    expect(byCode(out, '2330').inst).toBeNull()
  })

  it('an unknown price aggregation version is not reused', () => {
    const rowDomain = domain('2330', { priceAggregationVersion: 'chips-price-sanity-v9' })
    const out = project([storedRow('2330', { rowDomain })])
    expect(byCode(out, '2330').inst).toBeNull()
  })

  it('a response without a valid request day reuses nothing (fail closed)', () => {
    const response = degradedResponse(CODES.map(failedRow), { date: undefined })
    const out = project([storedRow('2330', { rowDomain: domain('2330') })], response)
    expect(byCode(out, '2330').inst).toBeNull()
  })

  it('response / payload metadata never certifies a domain-less row', () => {
    // The current response and the stored payload both look current; the row itself does not.
    const response = degradedResponse(CODES.map(failedRow), {
      provenance: { status: 'degraded', version: 'chips-core-v2' },
    })
    const out = projectLastGood(
      response,
      lastGood([storedRow('2330')], {
        provenance: { status: 'live', version: 'chips-core-v2', resolvedTradingDay: PRIOR },
      })
    )
    expect(byCode(out, '2330').inst).toBeNull()
  })

  it('a stored code absent from the response is appended only when admitted', () => {
    const out = project(
      [storedRow('2330'), storedRow('2454', { rowDomain: domain('2454') })],
      degradedResponse([])
    )
    expect(out.holdings.map((row) => [row.code, row.inst])).toEqual([['2454', 600]])
  })

  // Controls: the fix is an admission rule, not a blanket "never reuse".
  it('healthy current-core DC is reused as the whole original row, own dates and sources kept', () => {
    const row = storedRow('2330', { rowDomain: domain('2330') })
    const out = project([row])
    expect(byCode(out, '2330')).toMatchObject({
      code: '2330',
      inst: 600,
      big: 1.1,
      margin: -2.2,
      latestForeignLots: 120,
      priceWindowDeltaPct: 3.5,
      institutional: { foreign: 600, investment: 0, dealer: 0, total: 600 },
      verdict: '集中',
      tone: 'cta',
      reason: 'fixture stored row',
      status: 'ok',
      asOf: { inst: '2026-06-10', margin: '2026-06-10', big: '2026-06-05' },
      sources: {
        institutional: { status: 'ok', isPartial: false },
        margin: { status: 'ok', isPartial: false },
        tdcc: { status: 'ok', isPartial: false },
      },
      coreBuild: {
        domain: {
          schemaVersion: 1,
          snapshotDay: '2026-06-10',
          code: '2330',
          requestedStartDate: '2026-06-01',
          requestedEndDate: '2026-06-10',
          aggregationVersion: 'chips-core-v2',
          includePriceSanity: true,
          priceStartDate: '2026-05-27',
          priceEndDate: '2026-06-10',
          priceAggregationVersion: 'chips-price-sanity-v1',
        },
      },
    })
    expect(out.meta.clientLastGood).toMatchObject({ used: true, sections: ['holdings'] })
    expect(byCode(out, '2330')).toEqual(row)
    expect(out.meta.snapshotDate).toBe('2026-06-10')
  })

  it('healthy current-core DC with a true 0 keeps the 0', () => {
    const out = project([storedRow('2330', { inst: 0, rowDomain: domain('2330') })])
    expect(byCode(out, '2330').inst).toBe(0)
    expect(byCode(out, '2330').isFallback).toBeUndefined()
    expect(out.provenance.status).toBe('degraded')
  })

  it('a same-day DC row (owning day == request day) is reused', () => {
    const rowDomain = domain('2330', {
      snapshotDay: SNAP,
      requestedEndDate: SNAP,
      priceEndDate: SNAP,
    })
    const out = project([storedRow('2330', { rowDomain })])
    expect(byCode(out, '2330').inst).toBe(600)
  })

  it('mixed store: legacy 2330 stays null while healthy current-core DC 2454 is reused', () => {
    const out = project([storedRow('2330'), storedRow('2454', { rowDomain: domain('2454') })])
    expect(out.holdings.map((row) => [row.code, row.inst])).toEqual([
      ['2330', null],
      ['2454', 600],
    ])
    expect(out.meta.clientLastGood.sections).toEqual(['holdings'])
  })
})

describe('real handler → hook → localStorage → ChipsPanel', () => {
  let lkg
  let fetchSpy
  let queryClient

  beforeEach(() => {
    resetDayBuildAttemptsForTest()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-06-11T04:00:00.000Z'))
    store.snapshots.clear()
    priceSeriesMock.mockClear()
    store.meta = defaultReadMeta({ degraded: true, degradedReason: 'remote-unavailable' })
    lkg = new Map()
    window.localStorage.getItem.mockImplementation((key) => lkg.get(key) ?? null)
    window.localStorage.setItem.mockImplementation((key, value) => lkg.set(key, String(value)))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  function identityFor(portfolioId) {
    return buildChipsOverviewQueryKey({
      portfolioId,
      codes: CODES,
      date: SNAP,
      version: CHIPS_OVERVIEW_CONTRACT_VERSION,
    })
      .slice(2)
      .join(':')
  }

  function seedLkg(rows, portfolioId = 'me') {
    const raw = JSON.stringify({
      schemaVersion: 4,
      entries: {
        [identityFor(portfolioId)]: {
          cachedAt: `${PRIOR}T14:00:00.000Z`,
          payload: lastGood(rows),
        },
      },
    })
    lkg.set(LKG_KEY, raw)
    return raw
  }

  function slotPair(code, day) {
    const stored = storedRow(code, {
      rowDomain: domain(code, {
        snapshotDay: day,
        requestedEndDate: day,
        priceEndDate: day,
      }),
    })
    stored.asOf = { ...stored.asOf, inst: day, margin: day }
    const incoming = {
      ...stored,
      inst: 0,
      institutional: { foreign: 0, investment: 0, dealer: 0, total: 0 },
      status: 'partial',
      sources: {
        ...stored.sources,
        institutional: { status: 'partial', isPartial: true },
      },
    }
    return { stored, incoming }
  }

  function seedHealthySlotLkg(rows) {
    const container = JSON.parse(seedLkg(rows))
    container.entries[identityFor('me')].payload.meta = {
      snapshotDate: PRIOR,
      storage: { degraded: false },
      freshness: { status: 'fresh' },
      sections: { holdings: { status: 'ok' } },
    }
    container.entries[identityFor('other')] = {
      cachedAt: `${PRIOR}T14:00:00.000Z`,
      payload: lastGood([storedRow('2330', { rowDomain: domain('2330') })]),
    }
    lkg.set(LKG_KEY, JSON.stringify(container))
    return container.entries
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
    expect(priceSeriesMock.mock.calls).toEqual([
      ['2330', { startDate: '2026-05-28', endDate: '2026-06-11', timeoutMs: 15000 }],
      ['2454', { startDate: '2026-05-28', endDate: '2026-06-11', timeoutMs: 15000 }],
    ])
    return JSON.parse(JSON.stringify(body))
  }

  /** Render, then wait until the API body was consumed before reading anything. */
  async function renderConsumed(apiBody) {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => apiBody,
      text: async () => '',
    })
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <ChipsPanel
          holdings={CODES.map((code) => ({ code, name: `Stock ${code}`, kind: 'stock' }))}
          portfolioId="me"
          resolvedTradingDay={SNAP}
        />
      </QueryClientProvider>
    )
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalled()
      expect(queryClient.isFetching()).toBe(0)
      expect(queryClient.getQueriesData({ queryKey: ['chips', 'overview'] })[0]?.[1]).toBeTruthy()
      expect(screen.queryByTestId('chips-holdings-loading')).not.toBeInTheDocument()
    })
    return queryClient.getQueriesData({ queryKey: ['chips', 'overview'] })[0][1]
  }

  it('the handler itself answers degraded with every code fetch_failed', async () => {
    const body = await serve()
    expect(body.provenance.status).toBe('degraded')
    expect(body.holdings.map((row) => [row.code, row.status, row.inst])).toEqual([
      ['2330', 'fetch_failed', null],
      ['2454', 'fetch_failed', null],
    ])
  })

  for (const [kind, rowDomain] of Object.entries(KINDS)) {
    it(`${kind} 600 in localStorage stays off the screen and the storage is not wiped`, async () => {
      const raw = seedLkg([storedRow('2330', { rowDomain })])
      const consumed = await renderConsumed(await serve())
      expect(byCode(consumed, '2330').inst).toBeNull()
      expect(consumed.meta.clientLastGood).toBeUndefined()
      const row = screen.getByTestId('chip-holding-row-2330')
      expect(row.textContent).not.toContain('600')
      expect(lkg.get(LKG_KEY)).toBe(raw)
    })
  }

  it('N4: slot reuse is bounded by response.date even when the query day admits the row', async () => {
    // Synthetic 2026-06-11(Thu) query, but response.date is 2026-06-10(Wed).
    // Non-DC P rows cannot render; only verified C rows within the response bound may fill.
    // Unlike the F-row future-owning-day case, only 2330 exceeds the response's upper bound.
    const rejected = slotPair('2330', SNAP)
    const allowed = slotPair('2454', PRIOR)
    const before = seedHealthySlotLkg([rejected.stored, allowed.stored])
    const consumed = await renderConsumed(
      degradedResponse([rejected.incoming, allowed.incoming], { date: PRIOR })
    )

    expect(byCode(consumed, '2330'), 'N4_SLOT_RESPONSE_DATE_BOUND').toMatchObject({
      inst: null,
      margin: null,
      big: null,
      status: 'fetch_failed',
    })
    expect(screen.getByTestId('chip-holding-row-2330')).toHaveTextContent('資料未齊')
    expect(consumed.meta.clientLastGood.codes).toEqual({ 2454: 'fill' })
    expect(byCode(consumed, '2454')).toEqual(allowed.stored)
    expect(byCode(consumed, '2454').asOf).toEqual({
      inst: '2026-06-10',
      margin: '2026-06-10',
      big: '2026-06-05',
    })
    expect(byCode(consumed, '2454').isFallback).toBeUndefined()

    // Usable incoming makes persistable true: setItem may legitimately replace this identity.
    // "Not wiped" means the key and own entry survive, and other identities stay unchanged;
    // it does not require the original own entry bytes or global mock call counts to survive.
    expect(lkg.has(LKG_KEY)).toBe(true)
    const after = JSON.parse(lkg.get(LKG_KEY)).entries
    expect(after).toHaveProperty(identityFor('me'))
    // The rejected incoming row is non-DC and cannot be admitted to v4 storage.
    expect(byCode(after[identityFor('me')].payload, '2330')).toBeUndefined()
    expect(after[identityFor('other')]).toEqual(before[identityFor('other')])
  })

  it.each([
    ['same-day', SNAP],
    ['older', PRIOR],
  ])(
    'control: %s slot reuse keeps the original source dates and isFallback',
    async (_label, day) => {
      const { stored, incoming } = slotPair('2330', day)
      seedHealthySlotLkg([stored])
      const consumed = await renderConsumed(degradedResponse([incoming, failedRow('2454')]))
      expect(consumed.meta.clientLastGood.codes).toEqual({ 2330: 'fill' })
      expect(byCode(consumed, '2330')).toEqual(stored)
      expect(byCode(consumed, '2330').asOf).toEqual({ inst: day, margin: day, big: '2026-06-05' })
      expect(byCode(consumed, '2330').isFallback).toBeUndefined()
    }
  )

  it('control: healthy current-core DC 600 is drawn intact with response degradation', async () => {
    seedLkg([storedRow('2330', { rowDomain: domain('2330') })])
    const consumed = await renderConsumed(await serve())
    expect(byCode(consumed, '2330').inst).toBe(600)
    expect(byCode(consumed, '2330').asOf).toEqual({
      inst: '2026-06-10',
      margin: '2026-06-10',
      big: '2026-06-05',
    })
    expect(consumed.meta.clientLastGood.sections).toEqual(['holdings'])
    const row = screen.getByTestId('chip-holding-row-2330')
    expect(row.textContent).toContain('600')
    expect(row.querySelector('[data-testid="chip-holding-fallback-hint"]')).toBeNull()
    expect(consumed.provenance.status).toBe('degraded')
    expect(screen.getByTestId('chips-degraded-badge')).toHaveTextContent(
      '雲端暫時不可用，顯示最近一次成功資料，非即時；截至 6/10（大戶資料截至 6/5）'
    )
    expect(screen.getByTestId('chips-core-as-of')).toHaveTextContent('截至 6/10')
  })

  it('control: healthy current-core DC stored under another portfolio identity is not borrowed', async () => {
    seedLkg([storedRow('2330', { rowDomain: domain('2330') })], 'other')
    const consumed = await renderConsumed(await serve())
    expect(byCode(consumed, '2330').inst).toBeNull()
    expect(screen.getByTestId('chip-holding-row-2330').textContent).not.toContain('600')
  })
})
