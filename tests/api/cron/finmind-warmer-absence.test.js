// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { classifyFinMindWarmResult } from '../../../api/_lib/finmind-warm-result.js'

const { markSuccess, markFailure, official, finmind } = vi.hoisted(() => ({
  markSuccess: vi.fn(),
  markFailure: vi.fn(),
  official: vi.fn(),
  finmind: vi.fn(),
}))
vi.mock('../../../api/_lib/auth-middleware.js', () => ({
  withApiAuth: (handler) => handler,
  buildInternalAuthHeaders: () => ({}),
}))
vi.mock('../../../api/_lib/cron-lock.js', () => ({ withLock: (_key, _opts, fn) => fn() }))
vi.mock('../../../src/lib/cronLastSuccess.js', () => ({
  markCronSuccess: markSuccess,
  markCronFailure: markFailure,
}))
vi.mock('../../../api/_lib/finmind-governor.js', async (original) => ({
  ...(await original()),
  queryFinMindDataset: finmind,
  isFinMindRateLimitError: () => false,
}))
vi.mock('../../../src/lib/dataAdapters/twseMarginAdapter.js', () => ({
  fetchMarginFromOfficialSourceResult: official,
}))
import warmer, {
  runWarmer,
  shouldMarkWarmSuccess,
  _internal,
} from '../../../api/cron/warm-finmind-dataset.js'

const now = new Date('2026-05-18T09:00:00Z')
const provenance = {
  source: 'finmind',
  freshness: 'live',
  fetchedAt: now.toISOString(),
  preliminary: false,
  fallbackReason: null,
}
const closed = { dataset: 'margin', startDate: '2026-05-16', endDate: '2026-05-17', now }
const open = { ...closed, startDate: '2026-05-15' }
const body = (data = [], extra = {}) => ({ success: true, data, provenance, ...extra })
const classify = (payload, request = open) => classifyFinMindWarmResult(payload, request)
const response = () => ({
  statusCode: 0,
  payload: null,
  status(n) {
    this.statusCode = n
    return this
  },
  json(p) {
    this.payload = p
    return p
  },
  setHeader() {},
})
let cacheDir, originalCache

beforeEach(async () => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  vi.clearAllMocks()
  markSuccess.mockResolvedValue(undefined)
  markFailure.mockResolvedValue(undefined)
  originalCache = process.env.FINMIND_CACHE_DIR
  cacheDir = await mkdtemp(path.join(os.tmpdir(), 'warmer-absence-'))
  process.env.FINMIND_CACHE_DIR = cacheDir
})
afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  if (originalCache === undefined) delete process.env.FINMIND_CACHE_DIR
  else process.env.FINMIND_CACHE_DIR = originalCache
  await rm(cacheDir, { recursive: true, force: true })
})

describe('positive absence / availability uses canonical daily coverage', () => {
  it('empty HTTP success on an open day is unknown, even with a forged absence label', () => {
    expect(
      classify(
        body([], {
          availability: { status: 'confirmed-empty', complete: true },
          absence: 'provider-no-data',
        })
      )
    ).toMatchObject({ status: 'unknown-empty', complete: false })
  })
  it('all past calendar-closed days are confirmed, not warmed rows', () => {
    expect(classify(body(), closed)).toMatchObject({
      status: 'confirmed-empty',
      complete: true,
      reason: 'calendar-closed',
      coverage: { has: 2, total: 2 },
    })
  })
  it.each([
    undefined,
    {},
    [],
    Object.fromEntries(Object.entries(provenance).filter(([key]) => key !== 'fallbackReason')),
    { ...provenance, source: 'fallback' },
    { ...provenance, freshness: 'fallback' },
    { ...provenance, freshness: 'cached' },
    { ...provenance, freshness: 'stale' },
    { ...provenance, preliminary: true },
    { ...provenance, fetchedAt: 'bad' },
    { ...provenance, fallbackReason: 'twse-failed' },
  ])('empty provenance %j cannot prove absence even on closed days', (p) => {
    expect(classify(body([], { provenance: p }), closed).status).toBe('unknown-empty')
  })
  it.each([
    { success: false },
    { success: 'true' },
    { degraded: 'false' },
    { degraded: true },
    { data: null },
    { data: {} },
    { dataset: 'valuation' },
    { startDate: '2026-05-14' },
  ])('rejects failed/malformed/mismatching bodies %j', (extra) => {
    expect(classify(body([], extra)).status).toBe('failed')
  })
  it.each([null, true, [], 'html', { success: true }])('rejects non-envelopes %j', (p) => {
    expect(classify(p).status).toBe('failed')
  })
  it.each([
    { startDate: '2026-02-30' },
    { startDate: '2026-05-18' },
    { startDate: '', endDate: '' },
    { endDate: '2026-05-19' },
    { startDate: '2026-05-18', endDate: '2026-05-18' },
  ])('invalid/today/future/inverted ranges %j are not confirmed', (range) => {
    expect(classify(body(), { ...closed, ...range }).status).toBe('unknown-empty')
  })
  it('shareholding settlement-only weekday holiday remains unknown', () => {
    const request = { dataset: 'shareholding', startDate: '2026-02-16', endDate: '2026-02-16', now }
    expect(classify(body(), request).status).toBe('unknown-empty')
    expect(classify(body(), { ...request, dataset: 'margin' }).status).toBe('confirmed-empty')
  })
  it('a healthy nonempty replacement with the earlier official reason can be complete', () => {
    expect(
      classify(
        body([{ date: '2026-05-15' }], {
          provenance: { ...provenance, fallbackReason: 'twse-failed' },
        })
      )
    ).toMatchObject({ status: 'available', complete: true })
  })
  it('fresh nonempty can complete a response without claiming historical coverage', () => {
    expect(
      classify(body([{ date: '2026-05-14' }]), { ...open, startDate: '2026-05-14' })
    ).toMatchObject({
      status: 'available',
      complete: true,
      coverageComplete: false,
      missingDays: ['2026-05-15'],
    })
  })
  it.each([
    { errors: [{ date: '2026-05-15', reason: 'shape-mismatch' }] },
    { errors: {} },
    { isPartial: 'false' },
    { rangeCoverage: null },
    { rangeCoverage: [] },
    { rangeCoverage: { stopReason: 'failfast' } },
    { rangeCoverage: { failed: {} } },
    { rangeCoverage: { notAttempted: {} } },
    { rangeCoverage: { errors: [{ reason: 'failed' }] } },
    { isPartial: true },
    { rangeCoverage: { failed: ['2026-05-15'] } },
    { rangeCoverage: { notAttempted: ['2026-05-15'] } },
    { rangeCoverage: { notAttemptedByCap: { count: 1 } } },
  ])('per-day partial evidence %j blocks completeness and confirmed empty', (extra) => {
    expect(classify(body([{ date: '2026-05-15' }], extra)).complete).toBe(false)
    expect(classify(body([], extra), closed).status).toBe('unknown-empty')
  })
  it.each([
    [true],
    [null],
    [{}],
    [{ date: '2026-02-30' }],
    [{ date: '2026-05-15' }, { date: '2026-05-15' }],
  ])('bad/duplicate rows %j cannot fill coverage', (...args) => {
    const rows = args.flat()
    expect(classify(body(rows)).complete).toBe(false)
  })
})

describe('real warmer handler / marker writer boundary', () => {
  it('unknown-only and mixed runs finish degraded without advancing the writer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const code = new URL(String(url)).searchParams.get('code')
        return {
          ok: true,
          json: async () =>
            code === '2330' ? body() : body([], { success: false, error: 'failed code' }),
        }
      })
    )
    const res = response()
    await warmer({ method: 'GET', query: { dataset: 'margin', codes: '2330' } }, res)
    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      success: true,
      warmed: 0,
      unknownEmpty: 1,
      confirmedEmpty: 0,
      degraded: true,
    })
    const mixed = await runWarmer({
      dataset: 'margin',
      codes: ['2330', '2317'],
      origin: 'http://localhost',
      perStockPauseMs: 0,
    })
    expect(mixed.failures).toHaveLength(1)
    expect(mixed.unknownEmpty).toBe(1)
    expect(shouldMarkWarmSuccess(mixed)).toBe(false)
    expect(markSuccess).not.toHaveBeenCalled()
  })
  it('history gaps are diagnostic and do not veto a fresh nonempty refresh', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => body([{ date: '2026-05-18' }]) }))
    )
    const res = response()
    await warmer({ method: 'GET', query: { dataset: 'margin', codes: '2330' } }, res)
    expect(res.payload).toMatchObject({ warmed: 1, available: 1, degraded: false })
    expect(res.payload.incomplete).toHaveLength(0)
    expect(res.payload.coverageGaps).toHaveLength(1)
    expect(markSuccess).toHaveBeenCalledOnce()
  })
  it('healthy full coverage reaches the real marker call exactly once', async () => {
    const { warmFixture } = await import('../../fixtures/finmind-warm.js')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => ({
        ok: true,
        json: async () => warmFixture(url, { weekdaysOnly: true }),
      }))
    )
    const res = response()
    await warmer({ method: 'GET', query: { dataset: 'margin', codes: '2330' } }, res)
    expect(res.payload).toMatchObject({ warmed: 1, available: 1, unknownEmpty: 0, degraded: false })
    expect(markSuccess).toHaveBeenCalledExactlyOnceWith('warm-finmind-margin', {})
  })
  it('warmStock accepts a calendar-confirmed empty range; all-confirmed summary permits success', async () => {
    const out = await _internal.warmStock('margin', '2330', {
      ...closed,
      origin: 'http://localhost',
      fetchImpl: async () => ({ ok: true, json: async () => body() }),
    })
    expect(out).toMatchObject({ ok: true, status: 'confirmed-empty' })
    expect(
      shouldMarkWarmSuccess({
        applicable: true,
        warmed: 0,
        confirmedEmpty: 2,
        unknownEmpty: 0,
        failures: [],
        incomplete: [],
        deferred: 0,
      })
    ).toBe(true)
    expect(shouldMarkWarmSuccess({ warmed: 1, unknownEmpty: 1 })).toBe(false)
    expect(shouldMarkWarmSuccess({ warmed: 1, incomplete: [{}] })).toBe(false)
    expect(shouldMarkWarmSuccess({ warmed: 1, degraded: true })).toBe(false)
  })
  it('response code mismatch cannot count a different stock as warmed', async () => {
    const out = await _internal.warmStock('margin', '2330', {
      ...open,
      origin: 'http://localhost',
      fetchImpl: async () => ({
        ok: true,
        json: async () => body([{ date: '2026-05-15' }], { code: '2317' }),
      }),
    })
    expect(out).toMatchObject({ ok: false, status: 'failed' })
  })
  it('API official failure → FinMind empty → real warmer → no success writer', async () => {
    official.mockResolvedValue({
      data: [],
      provenance: {
        ...provenance,
        source: 'fallback',
        freshness: 'fallback',
        fallbackReason: 'shape-mismatch',
      },
    })
    finmind.mockResolvedValue([])
    vi.resetModules()
    const { default: api } = await import('../../../api/finmind.js')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = new URL(String(input))
        const res = response()
        await api({ method: 'GET', query: Object.fromEntries(url.searchParams) }, res)
        expect(res.payload.provenance.fallbackReason).toBe('twse-failed')
        expect(res.payload.availability).toBeUndefined()
        return { ok: res.statusCode === 200, json: async () => res.payload }
      })
    )
    const res = response()
    await warmer({ method: 'GET', query: { dataset: 'margin', codes: '2330' } }, res)
    expect(official).toHaveBeenCalled()
    expect(finmind).toHaveBeenCalled()
    expect(res.payload).toMatchObject({ warmed: 0, unknownEmpty: 1, degraded: true })
    expect(markSuccess).not.toHaveBeenCalled()
  })
})

// Actual registry windows cross the limited calendar authority. Sparse real
// rows remain available; unknown history is not manufactured absence.
describe('long history / settlement windows', () => {
  it.each(['valuation', 'shareholding'])(
    '%s refresh survives historical calendar gaps',
    async (dataset) => {
      const runNow = new Date('2026-10-08T14:00:00Z')
      vi.setSystemTime(runNow)
      const result = await runWarmer({
        dataset,
        codes: ['2330'],
        origin: 'http://localhost',
        now: runNow,
        perStockPauseMs: 0,
        fetchImpl: async () => ({
          ok: true,
          json: async () =>
            body([{ date: '2026-10-08' }], {
              provenance: { ...provenance, fetchedAt: runNow.toISOString() },
            }),
        }),
      })
      expect(result.range.daysBack).toBe(dataset === 'valuation' ? 1825 : 90)
      expect(result.warmed).toBe(1)
      // valuation: #1327 confirmed 2025-10-10 as a holiday, so the gap witness needs a
      // calendar-proven trading weekday. shareholding keeps its weekday holiday (2026-09-25),
      // which must stay unknown because settlement-only days can still publish.
      const { isTradingDay } = await import('../../../src/lib/market.js')
      const gapDay = dataset === 'valuation' ? '2025-10-08' : '2026-09-25'
      expect(isTradingDay(gapDay)).toBe(dataset === 'valuation')
      expect(result.coverageGaps[0].missingDays).toContain(gapDay)
      expect(shouldMarkWarmSuccess(result)).toBe(true)
    }
  )
  it.each(['twse', 'tpex', 'finmind'])(
    '%s partial rows remain available but incomplete',
    (source) => {
      expect(
        classify(
          body([{ date: '2026-05-15' }], {
            provenance: {
              ...provenance,
              source,
              freshness: 'fallback',
              fallbackReason: 'twse-failed',
            },
          })
        )
      ).toMatchObject({ status: 'available', complete: false, reason: 'partial upstream' })
    }
  )
  it.each([true, null, {}, { date: '2026-02-30' }, { date: '2025-01-01' }])(
    'invalid/out-of-range row %j is not available',
    (row) => {
      expect(classify(body([row]))).toMatchObject({ status: 'failed', complete: false })
    }
  )
})
