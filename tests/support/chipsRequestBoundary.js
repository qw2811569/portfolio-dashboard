// @ts-check
// Real handler/calendar/resolver; all storage/provider boundaries are in-memory.
import { vi } from 'vitest'
import { resetDayBuildAttemptsForTest } from '../../api/_lib/chips/holdings-day-reader.js'
import {
  completeFixture,
  completeSnapshot as withCurrentDomain,
} from '../fixtures/chips-complete-day.js'

const boundary = vi.hoisted(() => ({
  snapshots: new Map(),
  boundOverride: undefined,
  read: vi.fn(),
  readMeta: vi.fn(),
  readVersion: vi.fn(),
  list: vi.fn(),
  write: vi.fn(),
  build: vi.fn(),
  catalog: vi.fn(),
}))
export { boundary }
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
vi.mock('../../api/_lib/require-portfolio.js', () => ({
  requirePortfolioOrLocalDev: () => ({ id: 'me', role: 'admin' }),
  PortfolioAccessError: class extends Error {},
}))
vi.mock('../../src/lib/market.js', async (original) => {
  const actual = await original()
  return {
    ...actual,
    resolveLastTradingDayKey: (...args) =>
      boundary.boundOverride === undefined
        ? actual.resolveLastTradingDayKey(...args)
        : boundary.boundOverride,
  }
})
vi.mock('../../api/_lib/chips-snapshot-store.js', () => ({
  CHIPS_BASELINE_CALENDAR_DAYS: 20,
  readChipsSnapshot: (...args) => boundary.read(...args),
  readChipsSnapshotWithMeta: (...args) => boundary.readMeta(...args),
  readChipsSnapshotWithVersion: (...args) => boundary.readVersion(...args),
  listChipsSnapshotStoreDates: (...args) => boundary.list(...args),
  writeChipsSnapshotIfVersion: (...args) => boundary.write(...args),
  isVersionConflictError: () => false,
}))
vi.mock('../../src/lib/freshness.js', async (original) => ({
  ...(await original()),
  resolveDegradedFreshness: ({ payload }) =>
    payload
      ? { status: 'fresh', action: 'serve', asOf: payload.date }
      : { status: 'missing', action: 'reject', asOf: null },
}))
vi.mock('../../api/_lib/chips/build-record.js', async (original) => ({
  ...(await original()),
  buildHoldingChipRecord: (...args) => boundary.build(...args),
}))
vi.mock('../../api/_lib/twse-market-data.js', () => ({
  fetchListedStocksCatalog: (...args) => boundary.catalog(...args),
}))

export function holding(day) {
  const result = {
    code: '2330',
    status: 'ok',
    inst: 1200,
    margin: -2,
    big: 1,
    sectorCode: '24',
    verdict: '集中',
    tone: 'cta',
    asOf: { inst: day, margin: day, big: '2026-06-05' },
    sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
  }
  return completeFixture(result, day)
}
export function snapshot(day, sectorDay = day) {
  const attempt = {
    schemaVersion: 1,
    attemptId: `fixture-${sectorDay}`,
    requestedTradingDay: sectorDay,
    attemptedAt: `${sectorDay}T08:00:00.000Z`,
    completedAt: `${sectorDay}T08:01:00.000Z`,
    status: 'ok',
    isPartial: false,
    failedStage: null,
    errors: [],
    sources: {
      catalog: 'twse:t187ap03_L',
      close: 'finmind:TaiwanStockPrice',
      institutional: 'twse:T86',
    },
  }
  // #1109: cache-hit cores must carry the current domain or the reader refuses to certify them.
  return withCurrentDomain({
    date: day,
    generatedAt: `${day}T09:00:00.000Z`,
    holdings: { 2330: holding(day) },
    focusSeriesByPortfolio: { me: { asOf: day, cards: [] } },
    sectorFlowSource: attempt,
    sectorFlow: {
      asOf: `${sectorDay}T08:00:00.000Z`,
      generatedAt: `${sectorDay}T08:00:00.000Z`,
      rows: [{ sectorCode: '24', sector: '半導體', amt: 12 }],
      provenance: { buildResult: attempt, coverage: { mode: 'full' } },
    },
  })
}
export function resetBoundary() {
  resetDayBuildAttemptsForTest()
  vi.clearAllMocks()
  boundary.snapshots.clear()
  boundary.boundOverride = undefined
  boundary.read.mockImplementation(async (day) => boundary.snapshots.get(day) ?? null)
  boundary.readMeta.mockImplementation(async (day) => ({
    payload: boundary.snapshots.get(day) ?? null,
    meta: { source: 'local', writable: true, degraded: false },
  }))
  boundary.list.mockImplementation(async () => [...boundary.snapshots.keys()].sort().reverse())
  boundary.readVersion.mockResolvedValue(null)
  boundary.write.mockResolvedValue({ versionToken: 'fixture' })
  boundary.build.mockImplementation(async (_code, { date }) => holding(date))
  boundary.catalog.mockResolvedValue([{ code: '2330', industryCode: '24' }])
  // Any accidentally unmocked provider must fail here rather than use the network.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('unexpected external I/O')
    })
  )
}
export async function invoke(handler, body) {
  let status = 0
  let payload
  await handler(
    { method: 'POST', body },
    {
      setHeader() {},
      status(value) {
        status = value
        return this
      },
      json(value) {
        payload = JSON.parse(JSON.stringify(value))
      },
    }
  )
  // Drain the fire-and-forget CAS microtasks before observing writes.
  for (let i = 0; i < 12; i += 1) await Promise.resolve()
  return { status, payload }
}
