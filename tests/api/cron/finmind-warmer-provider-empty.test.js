// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { classifyFinMindWarmResult } from '../../../api/_lib/finmind-warm-result.js'

const h = vi.hoisted(() => ({
  success: vi.fn(),
  failure: vi.fn(),
  margin: vi.fn(),
  valuation: vi.fn(),
}))
vi.mock('../../../api/_lib/auth-middleware.js', () => ({
  withApiAuth: (handler) => handler,
  buildInternalAuthHeaders: () => ({}),
}))
vi.mock('../../../api/_lib/cron-lock.js', () => ({ withLock: (_key, _opts, fn) => fn() }))
vi.mock('../../../src/lib/cronLastSuccess.js', () => ({
  markCronSuccess: h.success,
  markCronFailure: h.failure,
}))
vi.mock('../../../src/lib/dataAdapters/twseMarginAdapter.js', async (original) => ({
  ...(await original()),
  fetchMarginFromOfficialSourceResult: h.margin,
}))
vi.mock('../../../src/lib/dataAdapters/twseValuationAdapter.js', async (original) => ({
  ...(await original()),
  fetchValuationFromOfficialSourceResult: h.valuation,
}))

const now = new Date('2026-10-08T14:00:00Z')
const request = {
  dataset: 'margin',
  code: '2330',
  startDate: '2026-09-18',
  endDate: '2026-10-08',
  now,
}
const provenance = {
  source: 'finmind',
  freshness: 'live',
  fetchedAt: now.toISOString(),
  preliminary: false,
  fallbackReason: null,
}
const packet = {
  kind: 'provider-reported-empty',
  source: 'finmind',
  httpStatus: 200,
  providerStatus: 200,
  count: 0,
  dataset: request.dataset,
  code: request.code,
  startDate: request.startDate,
  endDate: request.endDate,
  fetchedAt: now.toISOString(),
}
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
const upstream = (payload, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => payload,
  text: async () => JSON.stringify(payload),
})
let cacheDir, oldCache, oldSource
beforeEach(async () => {
  vi.clearAllMocks()
  h.success.mockResolvedValue(undefined)
  h.failure.mockResolvedValue(undefined)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  oldCache = process.env.FINMIND_CACHE_DIR
  oldSource = process.env.VITE_SHAREHOLDING_SOURCE
  cacheDir = await mkdtemp(path.join(os.tmpdir(), 'provider-absence-'))
  process.env.FINMIND_CACHE_DIR = cacheDir
  process.env.VITE_SHAREHOLDING_SOURCE = 'finmind-only'
})
afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  if (oldCache === undefined) delete process.env.FINMIND_CACHE_DIR
  else process.env.FINMIND_CACHE_DIR = oldCache
  if (oldSource === undefined) delete process.env.VITE_SHAREHOLDING_SOURCE
  else process.env.VITE_SHAREHOLDING_SOURCE = oldSource
  await rm(cacheDir, { recursive: true, force: true })
})

async function load() {
  vi.resetModules()
  return {
    governor: await import('../../../api/_lib/finmind-governor.js'),
    api: (await import('../../../api/finmind.js')).default,
    warmer: (await import('../../../api/cron/warm-finmind-dataset.js')).default,
  }
}

describe('raw provider empty evidence is separate from legacy array coercion', () => {
  it('binds evidence to the actual sent query and carries only branded empty arrays', async () => {
    const { governor } = await load()
    const fetchImpl = vi.fn(async (input) => {
      const query = new URL(String(input)).searchParams
      expect(Object.fromEntries(query)).toEqual({
        dataset: 'TaiwanStockMarginPurchaseShortSale',
        data_id: request.code,
        start_date: request.startDate,
        end_date: request.endDate,
      })
      return upstream({ status: 200, msg: 'success', data: [] })
    })
    const rows = await governor.queryFinMindDataset(request.dataset, { ...request, fetchImpl })
    expect(rows).toEqual([])
    expect(governor.readFinMindEmptyEvidence(rows)).toEqual(packet)
    const transformed = governor.carryFinMindEmptyEvidence(rows, [])
    expect(governor.readFinMindEmptyEvidence(transformed)).toEqual(packet)
    expect(Object.isFrozen(governor.readFinMindEmptyEvidence(rows))).toBe(true)
    expect(
      governor.readFinMindEmptyEvidence(governor.carryFinMindEmptyEvidence([], []))
    ).toBeUndefined()
    expect(
      governor.readFinMindEmptyEvidence(governor.carryFinMindEmptyEvidence(rows, [{}]))
    ).toBeUndefined()
    rows.push({ date: request.endDate })
    expect(governor.readFinMindEmptyEvidence(rows)).toBeUndefined()
    expect(
      governor.readFinMindEmptyEvidence(governor.carryFinMindEmptyEvidence(rows, []))
    ).toBeUndefined()
  })
  it.each([
    { status: 200, msg: 'success', data: null },
    { status: 200, msg: 'success' },
    { status: '200', msg: 'success', data: [] },
    { status: 200, msg: 'failure', data: [] },
    { status: 503, msg: 'success', data: [] },
    { status: 200, msg: ' success ', data: [] },
    { status: 200, msg: 'success', data: [], success: false },
    { status: 200, msg: 'success', data: [], degraded: true },
    { status: 200, msg: 'success', data: [], degraded: 'false' },
    { status: 200, msg: 'success', data: [], isPartial: true },
    { status: 200, msg: 'success', data: [], isPartial: 'false' },
    { status: 200, msg: 'success', data: [], errors: [{ reason: 'failed' }] },
    { status: 200, msg: 'success', data: [], errors: {} },
    { status: 200, msg: 'success', data: [], rangeCoverage: { failed: [] } },
  ])('legacy accepted %j never certifies empty', async (payload) => {
    const { governor } = await load()
    const rows = await governor.queryFinMindDataset('margin', {
      ...request,
      fetchImpl: async () => upstream(payload),
    })
    expect(rows).toEqual([])
    expect(governor.readFinMindEmptyEvidence(rows)).toBeUndefined()
  })
  it('HTTP201 and nonempty raw transformed to empty never certify absence', async () => {
    const { governor } = await load()
    const rows = await governor.queryFinMindDataset('margin', {
      ...request,
      fetchImpl: async () => upstream({ status: 200, msg: 'success', data: [] }, 201),
    })
    expect(governor.readFinMindEmptyEvidence(rows)).toBeUndefined()
    const nonempty = await governor.queryFinMindDataset('margin', {
      ...request,
      fetchImpl: async () =>
        upstream({ status: 200, msg: 'success', data: [{ date: request.endDate }] }),
    })
    expect(
      governor.readFinMindEmptyEvidence(governor.carryFinMindEmptyEvidence(nonempty, []))
    ).toBeUndefined()
  })
})

describe('serialized provider evidence needs a clean fresh exact request', () => {
  const classify = (absence = packet, extra = {}) =>
    classifyFinMindWarmResult({ success: true, data: [], provenance, absence, ...extra }, request)
  it('positive empty is complete response absence without asserting day-cache coverage', () => {
    expect(classify()).toMatchObject({
      status: 'confirmed-empty',
      complete: true,
      reason: 'provider-reported-empty',
    })
    expect(classify().missingDays.length).toBeGreaterThan(0)
  })
  it.each([undefined, '', 42])(
    'a packet cannot confirm a missing/invalid request code %j',
    (code) => {
      expect(
        classifyFinMindWarmResult(
          { success: true, data: [], provenance, absence: { ...packet, code } },
          { ...request, code }
        ).status
      ).toBe('unknown-empty')
    }
  )
  it.each([
    undefined,
    {},
    [],
    'provider-no-data',
    { ...packet, kind: 'confirmed-empty' },
    { ...packet, source: 'twse' },
    { ...packet, httpStatus: '200' },
    { ...packet, providerStatus: 503 },
    { ...packet, count: 1 },
    { ...packet, dataset: 'valuation' },
    { ...packet, code: '2317' },
    { ...packet, startDate: '2026-09-19' },
    { ...packet, endDate: '2026-10-07' },
    { ...packet, fetchedAt: 'bad' },
  ])('bad evidence %j remains unknown', (absence) => {
    expect(
      classifyFinMindWarmResult({ success: true, data: [], provenance, absence }, request).status
    ).toBe('unknown-empty')
  })
  it.each([
    { provenance: { ...provenance, fallbackReason: 'twse-failed' } },
    { provenance: { ...provenance, freshness: 'cached' } },
    { provenance: { ...provenance, freshness: 'stale' } },
    { provenance: { ...provenance, source: 'twse' } },
    { errors: [{ reason: 'failed' }] },
    { rangeCoverage: { stopReason: 'failfast' } },
    { isPartial: true },
  ])('positive packet cannot override %j', (extra) => {
    expect(classify(packet, extra).status).toBe('unknown-empty')
  })
})

async function runThroughApi(dataset, payload, { officialFailure = false, partial = false } = {}) {
  const { api, warmer } = await load()
  const cleanUnsupported = {
    data: [],
    provenance: {
      source: 'twse',
      freshness: 'live',
      fetchedAt: now.toISOString(),
      preliminary: false,
      fallbackReason: null,
    },
  }
  const officialResult = officialFailure
    ? {
        ...cleanUnsupported,
        provenance: { ...cleanUnsupported.provenance, fallbackReason: 'shape-mismatch' },
      }
    : cleanUnsupported
  if (partial) {
    const { withOfficialProvenance } =
      await import('../../../src/lib/dataAdapters/twseOfficialUtils.js')
    const { createSourceResult } = await import('../../../src/lib/dataAdapters/sourceAdapter.js')
    const rows = withOfficialProvenance([{ date: request.endDate, code: request.code }], 'twse', {
      errors: [{ date: '2026-10-07', reason: 'http-5xx' }],
      rangeCoverage: { source: 'twse', failed: ['2026-10-07'], notAttempted: [], stopReason: null },
    })
    h.margin.mockResolvedValue(
      createSourceResult(rows, rows.provenance, {
        errors: rows.errors,
        rangeCoverage: rows.rangeCoverage,
      })
    )
  } else h.margin.mockResolvedValue(officialResult)
  h.valuation.mockResolvedValue(officialResult)
  const apiPayloads = []
  let providerCalls = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input) => {
      const url = new URL(String(input))
      if (url.hostname === 'api.finmindtrade.com') {
        providerCalls++
        return upstream(payload)
      }
      expect(url.pathname).toBe('/api/finmind')
      const res = response()
      await api({ method: 'GET', query: Object.fromEntries(url.searchParams) }, res)
      apiPayloads.push(res.payload)
      return { ok: res.statusCode === 200, status: res.statusCode, json: async () => res.payload }
    })
  )
  const res = response()
  await warmer({ method: 'GET', query: { dataset, codes: request.code } }, res)
  return { summary: res.payload, apiPayload: apiPayloads[0], providerCalls }
}

describe('real governor → API transform → natural warmer range → marker', () => {
  it.each(['price', 'margin', 'valuation', 'shareholding'])(
    '%s exact provider-empty succeeds without warmed rows or persisting absence',
    async (dataset) => {
      const result = await runThroughApi(dataset, { status: 200, msg: 'success', data: [] })
      expect(result.providerCalls).toBe(1)
      expect(result.apiPayload.absence).toMatchObject({
        kind: 'provider-reported-empty',
        dataset,
        code: request.code,
      })
      expect(result.summary).toMatchObject({
        warmed: 0,
        available: 0,
        confirmedEmpty: 1,
        unknownEmpty: 0,
        degraded: false,
      })
      expect(result.summary.confirmedEmptyEvidence).toEqual([
        { code: request.code, reason: 'provider-reported-empty' },
      ])
      expect(h.success).toHaveBeenCalledExactlyOnceWith(`warm-finmind-${dataset}`, {})
      expect(await readdir(cacheDir)).toEqual([])
    }
  )
  it.each([null, undefined])(
    'coerced %j stays unknown through the actual producer/consumer path',
    async (data) => {
      const result = await runThroughApi('margin', { status: 200, msg: 'success', data })
      expect(result.apiPayload.data).toEqual([])
      expect(result.apiPayload.absence).toBeUndefined()
      expect(result.summary).toMatchObject({ warmed: 0, unknownEmpty: 1, degraded: true })
      expect(h.success).not.toHaveBeenCalled()
    }
  )
  it('official failure still blocks a strict positive provider empty packet', async () => {
    const result = await runThroughApi(
      'margin',
      { status: 200, msg: 'success', data: [] },
      { officialFailure: true }
    )
    expect(result.apiPayload.absence).toMatchObject({ kind: 'provider-reported-empty' })
    expect(result.apiPayload.provenance.fallbackReason).toBe('twse-failed')
    expect(result.summary).toMatchObject({
      warmed: 0,
      confirmedEmpty: 0,
      unknownEmpty: 1,
      degraded: true,
    })
    expect(h.success).not.toHaveBeenCalled()
  })
  it('real official partial with rows reaches incomplete and never calls the success writer', async () => {
    const result = await runThroughApi(
      'margin',
      { status: 200, msg: 'success', data: [] },
      { partial: true }
    )
    expect(result.providerCalls).toBe(0)
    expect(result.apiPayload.errors).toHaveLength(1)
    expect(result.summary).toMatchObject({ warmed: 0, available: 1, degraded: true, failures: [] })
    expect(result.summary.incomplete).toHaveLength(1)
    expect(h.success).not.toHaveBeenCalled()
  })
})
