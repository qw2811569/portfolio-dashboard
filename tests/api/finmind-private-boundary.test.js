// @vitest-environment node
// #900 PR-1: real authenticated handler, market inputs fixed, private inputs irrelevant.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { FinMindApiError } from '../../api/_lib/finmind-errors.js'
import { signAuthClaim } from '../../api/_lib/portfolio-policy.js'

vi.mock('../../api/_lib/finmind-errors.js', async (original) => await original())

const probe = vi.hoisted(() => ({
  query: vi.fn(),
  privateFixture: null,
  reader: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
}))
vi.mock('../../api/_lib/finmind-governor.js', async (original) => {
  const actual = await original()
  probe.actualQuery = actual.queryFinMindDataset
  return { ...actual, queryFinMindDataset: probe.query }
})
vi.mock('../../api/_lib/finmind-snapshot-fallback.js', () => ({
  readLatestFinMindSnapshotFallback: probe.reader,
}))
vi.mock('../../api/_lib/vercel-blob-store.js', () => ({ blobList: probe.list, blobGet: probe.get }))
vi.mock('../../api/_lib/local-env.js', () => ({ loadLocalEnvIfPresent() {} }))

const NOW = '2026-10-17T04:00:00.000Z'
const FETCHED = '2026-10-17T02:00:00.000Z'
const query = { dataset: 'revenue', code: '2308', start_date: '2026-01-01', end_date: '2026-09-30' }
const marketRows = [
  { date: '2026-08-01', stock_id: '2308', revenue: 0, revenue_month: 8, revenue_year: 2026 },
]
const provenance = () => ({
  source: 'finmind',
  fetchedAt: FETCHED,
  freshness: 'live',
  preliminary: false,
  fallbackReason: null,
})
const envelope = () => ({
  ts: Date.now(),
  payload: {
    success: true,
    dataset: 'revenue',
    code: '2308',
    startDate: '2026-01-01',
    endDate: '2026-09-30',
    count: 1,
    data: [{ date: '2026-08-01', revenue: 0, revenueYoY: null }],
    source: 'finmind',
    fetchedAt: FETCHED,
    provenance: provenance(),
  },
})
let cacheDir, cacheFile, handler, cookie
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(NOW))
  cacheDir = await mkdtemp(path.join(tmpdir(), 'finmind-private-'))
  cacheFile = path.join(cacheDir, 'api-revenue-2308-2026-01-01-2026-09-30.json')
  vi.stubEnv('FINMIND_CACHE_DIR', cacheDir)
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('APP_ENV', 'production')
  vi.stubEnv('PORTFOLIO_AUTH_SECRET', 'synthetic-900-signing-secret')
  cookie = `pf_auth_claim=${encodeURIComponent(signAuthClaim({ userId: 'retail-900', role: 'user' }))}`
  for (const fn of [probe.reader, probe.list, probe.get])
    fn.mockReset().mockImplementation(() => {
      throw new Error(`private throw trap: ${JSON.stringify(probe.privateFixture)}`)
    })
  probe.query.mockReset().mockResolvedValue(marketRows)
  vi.resetModules()
  handler = (await import('../../api/finmind.js')).default
})
afterEach(async () => {
  try {
    for (const fn of [probe.reader, probe.list, probe.get]) expect(fn).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await rm(cacheDir, { recursive: true, force: true })
  }
})
async function request(extra = {}, authenticated = true, method = 'GET') {
  const res = {
    statusCode: 200,
    payload: null,
    setHeader() {},
    status(code) {
      this.statusCode = code
      return this
    },
    json(body) {
      this.payload = body
      return this
    },
  }
  await handler(
    {
      method,
      headers: { host: 'dashboard.example.test', ...(authenticated ? { cookie } : {}) },
      query: { ...query, ...extra },
    },
    res
  )
  return JSON.parse(JSON.stringify({ status: res.statusCode, body: res.payload }))
}
function upstreamFailure(kind) {
  probe.query.mockImplementation(async () => {
    if (kind === 'success') return marketRows
    throw kind === 'quota'
      ? new FinMindApiError('secret Authorization token /private/owner', {
          status: 402,
          code: 'rate_limited',
        })
      : kind === 'schema'
        ? new FinMindApiError('secret /private/owner', {
            status: null,
            code: 'upstream_schema_error',
          })
        : Object.assign(new Error('timeout secret token /private/owner'), { name: 'TimeoutError' })
  })
}
const privateFixtures = [
  null,
  {
    storage: {
      'pf-portfolios-v1': [{ id: 'other-pid' }],
      'pf-other-pid-dossier-v1': { 9999: { secret: 'other-code' } },
    },
  },
  {
    storage: {
      'pf-portfolios-v1': [{ id: 'other-owner' }],
      'pf-other-owner-fundamentals-v1': { 2308: { secret: 'same-code' } },
    },
  },
  '{corrupt private bytes',
]
describe('§8-1 private independence', () => {
  it.each(['success', 'quota', 'timeout', 'schema'])(
    '%s × missing / other pid / same code / corrupt has identical wire and zero private calls',
    async (kind) => {
      const wires = []
      for (const fixture of privateFixtures) {
        probe.privateFixture = fixture
        upstreamFailure(kind)
        const callsBefore = probe.query.mock.calls.length
        wires.push(await request())
        expect(probe.query.mock.calls.length - callsBefore).toBe(kind === 'timeout' ? 3 : 1)
      }
      expect(wires).toEqual(wires.map(() => wires[0]))
      const { status, body } = wires[0]
      expect(status).toBe(kind === 'schema' ? 500 : 200)
      if (kind === 'quota' || kind === 'timeout') {
        expect(body).toEqual({
          success: true,
          degraded: true,
          dataset: 'revenue',
          code: '2308',
          startDate: '2026-01-01',
          endDate: '2026-09-30',
          count: 0,
          data: [],
          source: 'finmind-degraded',
          fetchedAt: NOW,
          provenance: {
            source: 'finmind',
            fetchedAt: NOW,
            freshness: 'fallback',
            preliminary: false,
            fallbackReason: kind === 'quota' ? 'quota-exhausted' : 'http-5xx',
          },
          degradedMeta: {
            reason: kind === 'quota' ? 'quota-exceeded' : 'api-timeout',
            liveError: kind === 'quota' ? 'FinMind quota exceeded' : 'FinMind upstream unavailable',
            attempts: kind === 'quota' ? 1 : 3,
            fallbackAt: null,
            snapshotDate: null,
            snapshotPath: null,
            hasFallbackSnapshot: false,
          },
          fallbackSnapshot: null,
        })
      } else if (kind === 'schema')
        expect(body).toEqual({ error: 'FinMind upstream schema error', source: 'finmind' })
      else expect(body).toMatchObject({ success: true, source: 'finmind', count: 1 })
      expect(JSON.stringify(body)).not.toMatch(/secret|token|\/private\/|owner/)
    }
  )
  it('anonymous, wrong method and invalid query cannot bypass auth through a warm cache', async () => {
    await writeFile(cacheFile, JSON.stringify(envelope()))
    expect((await request({ cache_ok: '1' }, false)).status).toBe(401)
    expect((await request({}, true, 'POST')).status).toBe(405)
    expect((await request({ dataset: 'invalid', cache_ok: '1' })).status).toBe(400)
    expect(probe.query).not.toHaveBeenCalled()
  })
})

describe('§8-2 range-cache envelope and safe wire', () => {
  it.each(['legacy', 'versioned'])(
    '%s warm hit rejects wire poison and preserves source dates, nullable/zero and bytes with upstream zero',
    async (version) => {
      const cached = envelope()
      if (version === 'versioned') cached.marketSchemaVersion = 1
      cached.payload.publicExtension = { unsafe: 'DO_NOT_SPREAD' }
      cached.payload.provenance.publicExtension = 'DO_NOT_SPREAD'
      const bytes = JSON.stringify(cached)
      await writeFile(cacheFile, bytes)
      const { status, body } = await request({ cache_ok: '1' })
      expect(status).toBe(200)
      expect(body).toEqual({
        success: true,
        dataset: 'revenue',
        code: '2308',
        startDate: '2026-01-01',
        endDate: '2026-09-30',
        count: 1,
        data: cached.payload.data,
        source: 'finmind',
        fetchedAt: FETCHED,
        provenance: { ...provenance(), freshness: 'cached' },
        cacheHit: true,
        cacheCachedAt: NOW,
      })
      expect(probe.query).not.toHaveBeenCalled()
      expect(await readFile(cacheFile, 'utf8')).toBe(bytes)
    }
  )
  const invalid = [
    ['array envelope', () => []],
    ['null envelope', () => null],
    [
      'string ts',
      (e) => {
        e.ts = String(e.ts)
      },
    ],
    [
      'missing ts',
      (e) => {
        delete e.ts
      },
    ],
    [
      'nonfinite ts',
      (e) => {
        e.ts = Infinity
      },
    ],
    [
      'future ts',
      (e) => {
        e.ts += 1
      },
    ],
    [
      'expired',
      (e) => {
        e.ts -= 6 * 60 * 60 * 1000 + 1
      },
    ],
    [
      'future schema',
      (e) => {
        e.marketSchemaVersion = 99
      },
    ],
    [
      'array payload',
      (e) => {
        e.payload = []
      },
    ],
    [
      'unsuccessful',
      (e) => {
        e.payload.success = false
      },
    ],
    [
      'degraded',
      (e) => {
        e.payload.degraded = true
      },
    ],
    [
      'empty',
      (e) => {
        e.payload.data = []
        e.payload.count = 0
      },
    ],
    [
      'wrong count',
      (e) => {
        e.payload.count = 2
      },
    ],
    [
      'wrong dataset',
      (e) => {
        e.payload.dataset = 'financials'
      },
    ],
    [
      'wrong code',
      (e) => {
        e.payload.code = '9999'
      },
    ],
    [
      'wrong start',
      (e) => {
        e.payload.startDate = '2026-02-01'
      },
    ],
    [
      'wrong end',
      (e) => {
        e.payload.endDate = null
      },
    ],
    [
      'missing provenance',
      (e) => {
        delete e.payload.provenance
      },
    ],
    [
      'bad fetchedAt',
      (e) => {
        e.payload.fetchedAt = 'invalid'
      },
    ],
    [
      'bad provenance date',
      (e) => {
        e.payload.provenance.fetchedAt = ''
      },
    ],
    [
      'unknown source',
      (e) => {
        e.payload.source = 'snapshot-fallback'
      },
    ],
    [
      'wrong pair',
      (e) => {
        e.payload.provenance.source = 'twse'
      },
    ],
    [
      'wrong official dataset',
      (e) => {
        e.payload.source = 'official-revenue'
        e.payload.provenance.source = 'twse'
      },
    ],
    [
      'missing reason',
      (e) => {
        delete e.payload.provenance.fallbackReason
      },
    ],
    [
      'unknown reason',
      (e) => {
        e.payload.provenance.fallbackReason = 'PRIVATE'
      },
    ],
    [
      'fallback freshness',
      (e) => {
        e.payload.provenance.freshness = 'fallback'
      },
    ],
    [
      'preliminary',
      (e) => {
        e.payload.provenance.preliminary = true
      },
    ],
    [
      'partial errors',
      (e) => {
        e.payload.errors = [{ date: '2026-09-01' }]
      },
    ],
    [
      'partial coverage',
      (e) => {
        e.payload.rangeCoverage = {}
      },
    ],
    [
      'one invalid row',
      (e) => {
        e.payload.data.push(null)
        e.payload.count++
      },
    ],
  ]
  invalid.push(
    [
      'partial flag',
      (e) => {
        e.payload.isPartial = true
      },
    ],
    [
      'impossible reason',
      (e) => {
        e.payload.provenance.fallbackReason = 'twse-failed'
      },
    ],
    [
      'missing preliminary',
      (e) => {
        delete e.payload.provenance.preliminary
      },
    ]
  )
  for (const key of ['dossier', 'fallbackSnapshot', 'portfolioId', 'targetsEntry']) {
    for (const level of ['envelope', 'payload', 'row'])
      invalid.push([
        `${level} ${key} poison`,
        (e) => {
          const obj = level === 'envelope' ? e : level === 'payload' ? e.payload : e.payload.data[0]
          obj[key] = key === 'dossier' ? { secret: 'PRIVATE' } : null
        },
      ])
  }
  it.each(invalid)(
    '%s: whole miss, no timestamp refresh/delete on upstream failure',
    async (_name, mutate) => {
      const original = envelope()
      const changed = mutate(original)
      const bytes = JSON.stringify(changed === undefined ? original : changed)
      await writeFile(cacheFile, bytes)
      upstreamFailure('quota')
      const res = await request({ cache_ok: '1' })
      expect(res.body).toMatchObject({ degraded: true, count: 0, data: [], fallbackSnapshot: null })
      expect(probe.query).toHaveBeenCalledTimes(1)
      expect(await readFile(cacheFile, 'utf8')).toBe(bytes)
    }
  )
  it.each(['{bad-json', '{"ts":1e999,"payload":{}}'])(
    'malformed/nonfinite raw bytes remain untouched: %s',
    async (bytes) => {
      await writeFile(cacheFile, bytes)
      upstreamFailure('quota')
      expect((await request({ cache_ok: '1' })).body.degraded).toBe(true)
      expect(await readFile(cacheFile, 'utf8')).toBe(bytes)
    }
  )
  it('cold successful empty evidence does not replace an invalid existing cache', async () => {
    const bytes = '{private corrupt cache'
    await writeFile(cacheFile, bytes)
    probe.query.mockResolvedValue([])
    expect((await request({ cache_ok: '1' })).body).toMatchObject({ success: true, count: 0 })
    expect(await readFile(cacheFile, 'utf8')).toBe(bytes)
  })
  it.each(['institutional', 'margin', 'valuation', 'shareholding', 'risk'])(
    '%s official legacy cache preserves public provider identity',
    async (dataset) => {
      const cached = envelope()
      cached.payload.dataset = dataset
      cached.payload.source = `official-${dataset}`
      cached.payload.provenance.source = 'twse'
      const filename = path.join(cacheDir, `api-${dataset}-2308-2026-01-01-2026-09-30.json`)
      await writeFile(filename, JSON.stringify(cached))
      const { body } = await request({ dataset, cache_ok: '1' })
      expect(body).toMatchObject({
        source: `official-${dataset}`,
        fetchedAt: FETCHED,
        cacheHit: true,
        provenance: { source: 'twse', fetchedAt: FETCHED, freshness: 'cached' },
      })
      expect(probe.query).not.toHaveBeenCalled()
    }
  )
  it('six hours exactly remains eligible (existing > TTL boundary)', async () => {
    const cached = envelope()
    cached.ts -= 6 * 60 * 60 * 1000
    await writeFile(cacheFile, JSON.stringify(cached))
    expect((await request({ cache_ok: '1' })).body.cacheHit).toBe(true)
    expect(probe.query).not.toHaveBeenCalled()
  })
  it('cold then warm writes versioned public cache; invalid old cache can be replaced by healthy producer', async () => {
    const poisoned = envelope()
    poisoned.payload.portfolioId = 'PRIVATE'
    await writeFile(cacheFile, JSON.stringify(poisoned))
    const cold = await request({ cache_ok: '1' })
    expect(cold.body).toMatchObject({ success: true, source: 'finmind', count: 1 })
    const bytes = await readFile(cacheFile, 'utf8')
    expect(JSON.parse(bytes)).toMatchObject({ marketSchemaVersion: 1, ts: Date.now() })
    expect(bytes).not.toContain('PRIVATE')
    expect((await request({ cache_ok: '1' })).body.cacheHit).toBe(true)
    expect(probe.query).toHaveBeenCalledTimes(1)
  })
  it('legitimate empty provider evidence stays success/absence and is never range-cached', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ status: 200, msg: 'success', data: [] }),
      })
    )
    const rows = await probe.actualQuery('revenue', {
      code: '2308',
      startDate: query.start_date,
      endDate: query.end_date,
    })
    probe.query.mockResolvedValue(rows)
    const res = await request({ cache_ok: '1' })
    expect(res.body).toMatchObject({ success: true, count: 0, data: [], source: 'finmind' })
    expect(res.body).not.toHaveProperty('degraded')
    expect(res.body.absence).toMatchObject({
      kind: 'provider-reported-empty',
      source: 'finmind',
      dataset: 'revenue',
      code: '2308',
      fetchedAt: NOW,
    })
    await expect(readFile(cacheFile)).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it('financials cold costs financials + revenue once per key; no prewarm', async () => {
    probe.query.mockResolvedValue([])
    await request({ dataset: 'financials', cache_ok: '1' })
    expect(probe.query.mock.calls.map(([dataset]) => dataset)).toEqual(['financials', 'revenue'])
  })
})
