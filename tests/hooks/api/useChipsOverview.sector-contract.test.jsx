// @vitest-environment jsdom
// @ts-check
import { createElement } from 'react'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import { JSDOM } from 'jsdom'
import path from 'node:path'
import { useChipsOverview } from '../../../src/hooks/api/useChipsOverview.js'
// #1385 PR-1a: sector-only witnesses use independently specified DC core rows.
import { completeSnapshot as withCurrentDomain } from '../../fixtures/chips-complete-day.js'
import handler, { _resetHeldCatalogCacheForTest } from '../../../api/chips-overview.js'
import {
  chipsSnapshotStore,
  writeChipsSnapshot,
  patchChipsSnapshot,
} from '../../../api/_lib/chips-snapshot-store.js'
import {
  buildSectorFlowAttempt,
  sectorFlowAttemptFields,
} from '../../../api/_lib/chips/sector-flow-attempt.js'

const catalog = vi.hoisted(() => ({ fetchListedStocksCatalog: vi.fn() }))
vi.mock('../../../api/_lib/twse-market-data.js', () => catalog)
vi.mock('../../../api/_lib/require-portfolio.js', () => ({
  requirePortfolioOrLocalDev: () => ({ id: 'fixture', role: 'admin' }),
  PortfolioAccessError: class extends Error {},
}))
// Freshness clock boundary is fixed; real snapshot store, resolver, JSON and
// React Query/localStorage lifecycle run below. No external providers are used.
vi.mock('../../../src/lib/freshness.js', async (original) => ({
  ...(await original()),
  resolveDegradedFreshness: ({ payload }) =>
    payload
      ? { status: 'fresh', action: 'serve', asOf: payload.date }
      : { status: 'missing', action: 'reject', asOf: null },
}))
const DAY = '2026-10-08'
const PRIOR = '2026-10-07'
const BUILD_TIME = '2026-10-07T08:00:00.000Z'
const CACHE_KEY = 'pf-chips-overview-lkg-v1'
const sources = {
  catalog: 'twse:t187ap03_L',
  close: 'finmind:TaiwanStockPrice',
  institutional: 'twse:T86',
}
let root
let browser
const clients = []
function flow(_day = PRIOR) {
  return {
    asOf: BUILD_TIME,
    generatedAt: BUILD_TIME,
    rows: [
      { sectorCode: '24', sector: 'semiconductor', amt: 12, held: true },
      { sectorCode: '17', sector: 'finance', amt: -3, held: true },
    ],
    heldHero: { inflow: 9, total: 9 },
    sectorIndex: { 24: 12, 17: -3 },
    provenance: { sources, coverage: { mode: 'full' } },
  }
}
function attempt(day, status = 'ok', id = 'A', overrides = {}) {
  return {
    schemaVersion: 1,
    attemptId: id,
    requestedTradingDay: day,
    attemptedAt: `${day}T08:00:00.000Z`,
    completedAt: `${day}T08:01:00.000Z`,
    status,
    isPartial: status === 'ok' ? false : null,
    failedStage: status === 'failed' ? 'catalog' : null,
    errors: [],
    sources,
    ...overrides,
  }
}
function core(day) {
  return withCurrentDomain({
    date: day,
    generatedAt: `${day}T09:00:00.000Z`,
    holdings: {
      2330: {
        code: '2330',
        status: 'ok',
        inst: 1200,
        margin: -2,
        big: 1,
        sectorCode: '24',
        asOf: { inst: day, margin: day, big: '2026-10-02' },
        sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
      },
      2881: {
        code: '2881',
        status: 'ok',
        inst: 150,
        margin: 1,
        big: 2,
        sectorCode: '17',
        asOf: { inst: day, margin: day, big: '2026-10-02' },
        sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
      },
    },
    focusSeriesByPortfolio: { A: { asOf: day, rows: [] }, B: { asOf: day, rows: [] } },
  })
}
async function writePair(day, outcome = attempt(day)) {
  await writeChipsSnapshot(day, { ...core(day), ...sectorFlowAttemptFields(flow(day), outcome) })
}
async function jsonRequest(body) {
  let bytes
  let status = 200
  await handler(
    { method: 'POST', body },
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
  if (payload.sectorFlow) {
    // The two public aliases must agree after real serialization.
    expect(payload.meta.sections.sectorFlow).toEqual(payload.sectorFlow.provenance)
  }
  return payload
}
function mount(portfolioId = 'A', codes = ['2330']) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  clients.push(client)
  const wrapper = ({ children }) => createElement(QueryClientProvider, { client }, children)
  return renderHook(() => useChipsOverview({ portfolioId, codes, date: DAY }), { wrapper })
}
function connect() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url, options) => ({
      ok: true,
      json: async () => jsonRequest(JSON.parse(options.body)),
      text: async () => '',
    }))
  )
}
function seedCache(payload) {
  localStorage.setItem(
    CACHE_KEY,
    JSON.stringify({
      schemaVersion: 4,
      entries: { 'A:2026-10-08:chips-overview-v2:2330': { cachedAt: BUILD_TIME, payload } },
    })
  )
}
const { resetDayBuildAttemptsForTest } =
  await import('../../../api/_lib/chips/holdings-day-reader.js')
beforeEach(async () => {
  resetDayBuildAttemptsForTest()
  root = await mkdtemp(path.join(os.tmpdir(), 'chips-reader-hook-'))
  for (const [key, value] of Object.entries({
    CHIPS_SNAPSHOT_DATA_DIR: root,
    STORAGE_PRIMARY_CHIPS_SNAPSHOT: 'local',
    STORAGE_SHADOW_READ_CHIPS_SNAPSHOT: 'false',
    STORAGE_SHADOW_WRITE_CHIPS_SNAPSHOT: 'false',
    BLOB_READ_WRITE_TOKEN: '',
    GCS_BUCKET_PRIVATE: '',
  }))
    vi.stubEnv(key, value)
  browser = new JSDOM('', { url: 'https://fixture.local/' })
  vi.stubGlobal('localStorage', browser.window.localStorage)
  localStorage.clear()
  catalog.fetchListedStocksCatalog.mockReset()
  _resetHeldCatalogCacheForTest()
  connect()
})
afterEach(async () => {
  cleanup()
  browser.window.close()
  for (const client of clients.splice(0)) client.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

describe('#1296 handler JSON → real hook reload', () => {
  it('D0 core and D−1 sector keep independent owner dates, latest B and original build time across reload', async () => {
    await writeChipsSnapshot(DAY, { ...core(DAY), sectorFlowSource: attempt(DAY, 'failed', 'B') })
    await writePair(PRIOR)
    const first = mount()
    await waitFor(() => expect(first.result.current.isSuccess).toBe(true))
    const payload = first.result.current.data
    expect(payload.provenance.resolvedTradingDay).toBe(DAY)
    expect(payload.meta.snapshotDate).toBe(DAY)
    expect(payload.meta.sections.holdings.resolvedDate).toBe(DAY)
    expect(payload.sectorFlow.resolvedTradingDay).toBe(PRIOR)
    expect(payload.sectorFlow.provenance).toMatchObject({
      tier: 'tier2',
      status: 'degraded',
      candidateSource: { attemptId: 'A', requestedTradingDay: PRIOR },
      latestAttempt: { attemptId: 'B' },
      latestAttemptStatus: 'failed',
    })
    expect(payload.sectorFlow.asOf).toBe(BUILD_TIME)
    first.unmount()
    const reload = mount()
    await waitFor(() => expect(reload.result.current.isSuccess).toBe(true))
    expect(reload.result.current.data.sectorFlow).toEqual(payload.sectorFlow)
  })

  it('successful A → failed B → reload retains same-day tier2 pair and does not rewrite A build time', async () => {
    const built = flow(DAY)
    const a = buildSectorFlowAttempt({
      attemptId: 'A',
      requestedTradingDay: DAY,
      attemptedAt: `${DAY}T08:00:00.000Z`,
      completedAt: `${DAY}T08:01:00.000Z`,
      sectorFlow: built,
    })
    await writeChipsSnapshot(DAY, { ...core(DAY), ...sectorFlowAttemptFields(built, a) })
    const first = mount()
    await waitFor(() =>
      expect(first.result.current.data?.sectorFlow?.provenance.tier).toBe('tier1')
    )
    expect(JSON.parse(localStorage.getItem(CACHE_KEY)).entries).toBeTruthy()
    first.unmount()
    const b = buildSectorFlowAttempt({
      attemptId: 'B',
      requestedTradingDay: DAY,
      attemptedAt: `${DAY}T09:00:00.000Z`,
      completedAt: `${DAY}T09:01:00.000Z`,
      failedStage: 'catalog',
      error: { reason: 'shape-mismatch' },
    })
    await patchChipsSnapshot(DAY, sectorFlowAttemptFields(null, b))
    const reload = mount()
    await waitFor(() => expect(reload.result.current.isSuccess).toBe(true))
    const result = reload.result.current.data
    expect(result.provenance.status).toBe('degraded')
    expect(result.sectorFlow.provenance).toMatchObject({
      tier: 'tier2',
      latestAttemptStatus: 'failed',
      latestAttempt: { attemptId: 'B' },
      buildResult: { attemptId: 'A', completedAt: a.completedAt },
    })
    expect(result.sectorFlow.asOf).toBe(BUILD_TIME)
    expect(result.sectorFlow.provenance.clientLastGood).toBeUndefined()
  })

  it('server verified sector wins over an older cache even when the core response is degraded', async () => {
    await writeChipsSnapshot(DAY, { ...core(DAY), sectorFlowSource: attempt(DAY, 'failed', 'B') })
    await writePair(PRIOR)
    const older = await jsonRequest({ portfolioId: 'A', codes: ['2330'], date: DAY })
    older.sectorFlow = {
      ...older.sectorFlow,
      resolvedTradingDay: '2026-10-01',
      rows: [{ sectorCode: '24', amt: 99 }],
    }
    seedCache(older)
    const hook = mount()
    await waitFor(() => expect(hook.result.current.isSuccess).toBe(true))
    expect(hook.result.current.data.sectorFlow.resolvedTradingDay).toBe(PRIOR)
    expect(hook.result.current.data.sectorFlow.rows[0].amt).toBe(12)
  })

  it('rejects nonverified cached rows, then borrows a verified cache degraded without changing core day or carrying held', async () => {
    await writeChipsSnapshot(DAY, core(DAY))
    const base = await jsonRequest({ portfolioId: 'A', codes: ['2330'], date: DAY })
    seedCache({ ...base, sectorFlow: { rows: [{ sectorCode: '24', amt: 99 }] } })
    // Trigger degraded through request-day read error at the storage boundary.
    const response = { ...base, provenance: { ...base.provenance, status: 'degraded' } }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => JSON.parse(JSON.stringify(response)) }))
    )
    const invalid = mount()
    await waitFor(() => expect(invalid.result.current.isSuccess).toBe(true))
    expect(invalid.result.current.data.sectorFlow).toBeNull()
    invalid.unmount()
    seedCache({
      ...base,
      provenance: { ...base.provenance, resolvedTradingDay: PRIOR },
      meta: { ...base.meta, snapshotDate: PRIOR, cachedAt: BUILD_TIME },
      sectorFlow: {
        ...flow(),
        resolvedTradingDay: PRIOR,
        provenance: { buildResult: attempt(PRIOR), latestAttempt: attempt(PRIOR) },
      },
    })
    const borrowed = mount()
    await waitFor(() => expect(borrowed.result.current.isSuccess).toBe(true))
    const payload = borrowed.result.current.data
    expect(payload.provenance.resolvedTradingDay).toBe(DAY)
    expect(payload.meta.snapshotDate).toBe(DAY)
    expect(payload.sectorFlow.provenance).toMatchObject({
      tier: 'tier2',
      status: 'degraded',
      latestAttempt: null,
      latestAttemptStatus: 'unknown',
    })
    expect(payload.meta.sections.sectorFlow).toEqual(payload.sectorFlow.provenance)
    expect(payload.sectorFlow.asOf).toBe(BUILD_TIME)
    expect(payload.sectorFlow.heldHero).toBeUndefined()
    expect(payload.sectorFlow.rows.every((row) => !('held' in row))).toBe(true)
  })

  it('portfolio A/B each recompute held; catalog failure is overlay-only and does not poison market', async () => {
    // Legacy snapshots may still carry an earlier portfolio's overlay.
    const persisted = flow(DAY)
    await writeChipsSnapshot(DAY, {
      ...core(DAY),
      sectorFlowSource: attempt(DAY),
      sectorFlow: {
        ...persisted,
        provenance: { ...persisted.provenance, buildResult: attempt(DAY) },
      },
    })
    const a = mount('A', ['2330'])
    await waitFor(() => expect(a.result.current.isSuccess).toBe(true))
    const b = mount('B', ['2881'])
    await waitFor(() => expect(b.result.current.isSuccess).toBe(true))
    expect(a.result.current.data.sectorFlow.rows.map((row) => row.held)).toEqual([true, false])
    expect(b.result.current.data.sectorFlow.rows.map((row) => row.held)).toEqual([false, true])
    expect(b.result.current.data.sectorFlow.heldHero).toEqual({ inflow: 0, total: 1 })
    catalog.fetchListedStocksCatalog.mockRejectedValue(new Error('secret url must not escape'))
    const c = await jsonRequest({ portfolioId: 'C', codes: ['9999'], date: DAY })
    expect(c.sectorFlow.provenance.latestAttemptStatus).toBe('ok')
    expect(c.sectorFlow.provenance.candidateSource.status).toBe('ok')
    expect(c.sectorFlow.provenance.portfolioOverlay).toEqual({
      status: 'unavailable',
      unresolvedCodes: ['9999'],
      mappingSource: null,
      errors: [{ reason: 'held-catalog-unavailable' }],
    })
    expect(c.sectorFlow.rows.every((row) => !('held' in row))).toBe(true)
    expect(c.sectorFlow.heldHero).toBeUndefined()
    expect(JSON.stringify(c.sectorFlow.provenance)).not.toContain('secret url')
  })
})

it('#1296 serialized retained range includes Sep19 and excludes Sep18/future; core selection remains independent', async () => {
  await writeChipsSnapshot(DAY, core(DAY))
  await writePair('2026-09-19')
  await writePair('2026-09-18')
  await writePair('2026-10-09')
  const hook = mount()
  await waitFor(() => expect(hook.result.current.isSuccess).toBe(true))
  const payload = hook.result.current.data
  expect(payload.meta.snapshotDate).toBe(DAY)
  // Sep19 is Saturday: retained inventory is inspected but cannot certify rows.
  expect(payload.sectorFlow).toBeNull()
  expect(payload.meta.sections.sectorFlow.historyStatus).toBe('unknown')
  expect(payload.meta.sections.sectorFlow.scannedDates).toEqual([DAY, '2026-09-19'])
})

it('#1296 JSON/hook inventory failure keeps seed verified pair degraded and inventory unknown', async () => {
  await writePair(DAY)
  vi.spyOn(chipsSnapshotStore, 'list').mockRejectedValue(new Error('inventory unavailable'))
  const hook = mount()
  await waitFor(() => expect(hook.result.current.isSuccess).toBe(true))
  expect(hook.result.current.data.sectorFlow.provenance).toMatchObject({
    tier: 'tier2',
    status: 'degraded',
    historyStatus: 'unknown',
    latestAttemptStatus: 'ok',
  })
})

it('#1296 JSON/hook continues sector read failure to another pair without claiming zero history', async () => {
  await writeChipsSnapshot(DAY, core(DAY))
  await writePair(PRIOR)
  await writePair('2026-10-06')
  const read = chipsSnapshotStore.readWithMeta.bind(chipsSnapshotStore)
  vi.spyOn(chipsSnapshotStore, 'readWithMeta').mockImplementation(async (key, options) => {
    if (key === `${PRIOR}.json`) throw new Error('read unavailable')
    return read(key, options)
  })
  const hook = mount()
  await waitFor(() => expect(hook.result.current.isSuccess).toBe(true))
  const payload = hook.result.current.data
  expect(payload.meta.snapshotDate).toBe(DAY)
  expect(payload.sectorFlow.resolvedTradingDay).toBe('2026-10-06')
  expect(payload.sectorFlow.provenance).toMatchObject({ tier: 'tier2', historyStatus: 'unknown' })
})
