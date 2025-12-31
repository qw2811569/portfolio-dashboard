// @vitest-environment node

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { getSidecarPath, writeLocalSidecar } from '../../api/_lib/local-json-store.js'

const gcsMock = vi.hoisted(() => ({
  gcsDeleteMany: vi.fn(),
  gcsListPrefix: vi.fn(),
  gcsRead: vi.fn(),
  gcsReadWithVersion: vi.fn(),
  gcsWrite: vi.fn(),
  gcsWriteIfGeneration: vi.fn(),
}))

const tdccAdapterMock = {
  getTdccHoldingRowsForStock: vi.fn(),
}
const instAdapterMock = {
  fetchInstitutionalFromOfficialSourceResult: vi.fn(),
}
const marginAdapterMock = {
  fetchMarginFromOfficialSourceResult: vi.fn(),
}
const twseMarketDataMock = {
  fetchListedStocksCatalog: vi.fn(async () => []),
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
vi.mock('../../api/_lib/gcs-storage.js', async (importOriginal) => ({
  ...(await importOriginal()),
  ...gcsMock,
}))
vi.mock('../../src/lib/dataAdapters/tdccLargeHolderAdapter.js', () => tdccAdapterMock)
vi.mock('../../src/lib/dataAdapters/twseInstitutionalAdapter.js', () => instAdapterMock)
vi.mock('../../src/lib/dataAdapters/twseMarginAdapter.js', () => marginAdapterMock)
vi.mock('../../api/_lib/twse-market-data.js', () => twseMarketDataMock)
vi.mock('../../api/_lib/chips/focus-series.js', () => ({
  fetchChipPriceSeries: async () => ({ rows: [] }),
}))
vi.mock('../../api/_lib/require-portfolio.js', () => ({
  requirePortfolioOrLocalDev: vi.fn(() => ({ id: 'me', role: 'admin', owner: 'local-dev' })),
  PortfolioAccessError: class extends Error {
    constructor(msg, opts) {
      super(msg)
      this.status = opts?.status ?? 403
      this.code = opts?.code ?? 'forbidden'
    }
  },
}))

const { __resetGcsBreakerForTest } = await import('../../api/_lib/hybrid-store.js')
const { default: handler, _resetHeldCatalogCacheForTest } =
  await import('../../api/chips-overview.js')

const { completeSnapshot: withCurrentDomain } = await import('../fixtures/chips-complete-day.js')

const FIXTURE_NOW = new Date('2026-06-15T08:00:00.000Z')
const originalEnv = { ...process.env }
let tmpDir = ''

function makeRes() {
  const headers = {}
  let statusCode = 200
  let body
  return {
    setHeader(k, v) {
      headers[k] = v
    },
    status(code) {
      statusCode = code
      return this
    },
    json(payload) {
      body = payload
      return payload
    },
    getStatus() {
      return statusCode
    },
    getBody() {
      return body
    },
    getHeader(k) {
      return headers[k]
    },
  }
}

function usableChipRecord(code, overrides = {}) {
  return {
    code,
    inst: 1200,
    big: 1.1,
    margin: -2.2,
    latestForeignLots: 300,
    priceWindowDeltaPct: null,
    institutional: { foreign: 1000, investment: 150, dealer: 50, total: 1200 },
    verdict: '集中',
    tone: 'cta',
    reason: 'test fixture',
    isFallback: false,
    status: 'ok',
    asOf: { inst: '2026-06-15', margin: '2026-06-15', big: '2026-06-08' },
    sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
    ...overrides,
  }
}

function gcsReadResult(payload, generation) {
  return {
    body: Buffer.from(JSON.stringify(withCurrentDomain(payload))),
    generation: String(generation),
  }
}

function transientGcsError() {
  const error = new Error('GCS service unavailable')
  error.code = 503
  return error
}

async function seedLocalSnapshot(date, payload, { generation = '42' } = {}) {
  const localPath = path.join(tmpDir, `${date}.json`)
  await mkdir(path.dirname(localPath), { recursive: true })
  await writeFile(localPath, JSON.stringify(withCurrentDomain(payload), null, 2), 'utf8')
  await writeLocalSidecar(localPath, {
    remoteGeneration: String(generation),
    remoteBackend: 'gcs',
    updatedAt: `${date}T15:00:00.000+08:00`,
    gcsKey: `chips-snapshot/${date}.json`,
    bucketName: 'unit-test-private',
  })
  return localPath
}

const { resetDayBuildAttemptsForTest } = await import('../../api/_lib/chips/holdings-day-reader.js')
beforeEach(async () => {
  resetDayBuildAttemptsForTest()
  vi.useFakeTimers()
  vi.setSystemTime(FIXTURE_NOW)
  vi.clearAllMocks()
  __resetGcsBreakerForTest()
  for (const mock of Object.values(gcsMock)) mock.mockReset()
  gcsMock.gcsReadWithVersion.mockResolvedValue(null)
  gcsMock.gcsRead.mockResolvedValue(null)
  gcsMock.gcsListPrefix.mockResolvedValue([])
  vi.stubGlobal('fetch', () => {
    throw new Error('Unexpected external transport')
  })
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'chips-overview-remote-gcs-'))
  process.env.CHIPS_SNAPSHOT_DATA_DIR = tmpDir
  process.env.STORAGE_PRIMARY_CHIPS_SNAPSHOT = 'gcs'
  process.env.GCS_BUCKET_PRIVATE = 'unit-test-private'
  process.env.BLOB_READ_WRITE_TOKEN = 'fake-token-for-tests'
  _resetHeldCatalogCacheForTest()
})

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  process.env = { ...originalEnv }
  try {
    await rm(tmpDir, { recursive: true, force: true })
  } catch {
    /* best-effort cleanup */
  }
})

// 2026-06-15(Mon) and, for "yesterday", the trading day before it: 2026-06-12(Fri). These
// cases used 2026-06-14(Sun) only because it was the previous calendar day, which locked in
// a closed day as a focus as-of, the opposite of freshness contract R1 (#1386).
describe('POST /api/chips-overview · chips snapshot remote GCS-first smoke', () => {
  it('degrades transient GCS 500 to local last-good and still returns 200', async () => {
    const date = '2026-06-15'
    const payload = {
      date,
      generatedAt: `${date}T14:00:00.000Z`,
      holdings: {
        2330: usableChipRecord('2330'),
      },
    }
    const localPath = await seedLocalSnapshot(date, payload, { generation: '42' })
    gcsMock.gcsReadWithVersion.mockRejectedValue(transientGcsError())

    const res = makeRes()
    await handler({ method: 'POST', body: { portfolioId: 'me', codes: ['2330'], date } }, res)

    expect(res.getStatus()).toBe(200)
    expect(res.getHeader('X-Chips-Source')).toBe('vm-snapshot')
    expect(res.getBody()).toMatchObject({
      meta: {
        cacheHit: true,
        snapshotDate: date,
        storage: {
          source: 'local-cache',
          degraded: true,
          degradedReason: 'transient',
          cacheUpdatedAt: `${date}T15:00:00.000+08:00`,
          remoteGeneration: '42',
        },
      },
      holdings: [expect.objectContaining({ code: '2330', status: 'ok' })],
    })
    expect(instAdapterMock.fetchInstitutionalFromOfficialSourceResult).not.toHaveBeenCalled()
    expect(gcsMock.gcsReadWithVersion).toHaveBeenCalledWith(
      'unit-test-private',
      'chips-snapshot/2026-06-15.json'
    )
    await expect(readFile(localPath, 'utf8')).resolves.toContain('"2330"')
  })

  it('keeps today focus from degraded local-cache instead of walking back to yesterday', async () => {
    const date = '2026-06-15'
    const remoteNoFocus = {
      date,
      generatedAt: `${date}T14:00:00.000Z`,
      holdings: {
        2330: usableChipRecord('2330'),
      },
    }
    const localTodayWithFocus = {
      ...remoteNoFocus,
      focusSeriesByPortfolio: {
        me: {
          version: 1,
          cards: [{ code: '2330', name: '台積電', headline: 'today', body: 'today body' }],
          scope: { type: 'portfolio', portfolioId: 'me', universeCodes: ['2330'] },
          provenance: { source: 'local-cache' },
        },
      },
    }
    await seedLocalSnapshot(date, localTodayWithFocus, { generation: '51' })
    const localPath = path.join(tmpDir, `${date}.json`)
    await seedLocalSnapshot(
      '2026-06-12',
      {
        date: '2026-06-12',
        generatedAt: '2026-06-12T14:00:00.000Z',
        holdings: {},
        focusSeriesByPortfolio: {
          me: {
            version: 1,
            cards: [{ code: '2330', name: '台積電', headline: 'yesterday', body: 'old body' }],
            scope: { type: 'portfolio', portfolioId: 'me', universeCodes: ['2330'] },
            provenance: { source: 'prior-day' },
          },
        },
      },
      { generation: '40' }
    )
    gcsMock.gcsReadWithVersion.mockRejectedValue(transientGcsError())

    const res = makeRes()
    await handler({ method: 'POST', body: { portfolioId: 'me', codes: ['2330'], date } }, res)

    expect(res.getStatus()).toBe(200)
    expect(res.getBody().focusSeries).toMatchObject({
      asOf: date,
      isFallback: false,
      cards: [expect.objectContaining({ headline: 'today' })],
    })
    expect(gcsMock.gcsRead).not.toHaveBeenCalled()
    expect(
      JSON.parse(await readFile(localPath, 'utf8')).focusSeriesByPortfolio.me.cards[0]
    ).toEqual(expect.objectContaining({ headline: 'today' }))
    await expect(readFile(getSidecarPath(localPath), 'utf8')).resolves.toContain('"51"')
  })

  it('walks past a clean-miss today focus candidate and falls back to yesterday focus', async () => {
    gcsMock.gcsRead.mockReset()
    gcsMock.gcsReadWithVersion.mockReset()

    const date = '2026-06-15'
    const remoteNoFocus = {
      date,
      generatedAt: `${date}T14:00:00.000Z`,
      holdings: {
        2330: usableChipRecord('2330'),
      },
    }
    const yesterdayWithFocus = {
      date: '2026-06-12',
      generatedAt: '2026-06-12T14:00:00.000Z',
      holdings: {},
      focusSeriesByPortfolio: {
        me: {
          version: 1,
          cards: [{ code: '2330', name: '台積電', headline: 'yesterday', body: 'yesterday body' }],
          scope: { type: 'portfolio', portfolioId: 'me', universeCodes: ['2330'] },
          provenance: { source: 'prior-day' },
        },
      },
    }
    await seedLocalSnapshot('2026-06-12', yesterdayWithFocus, { generation: '40' })
    gcsMock.gcsReadWithVersion.mockImplementation(async (_bucket, key) =>
      key.endsWith('2026-06-15.json')
        ? gcsReadResult(remoteNoFocus, '60')
        : key.endsWith('2026-06-12.json')
          ? gcsReadResult(yesterdayWithFocus, '40')
          : null
    )

    const res = makeRes()
    await handler({ method: 'POST', body: { portfolioId: 'me', codes: ['2330'], date } }, res)

    expect(res.getStatus()).toBe(200)
    expect(res.getBody().focusSeries).toMatchObject({
      asOf: '2026-06-12',
      isFallback: true,
      cards: [expect.objectContaining({ headline: 'yesterday', body: 'yesterday body' })],
    })
    expect(gcsMock.gcsReadWithVersion).toHaveBeenNthCalledWith(
      1,
      'unit-test-private',
      'chips-snapshot/2026-06-15.json'
    )
    expect(gcsMock.gcsReadWithVersion).toHaveBeenNthCalledWith(
      2,
      'unit-test-private',
      'chips-snapshot/2026-06-12.json'
    )
    expect(gcsMock.gcsRead).not.toHaveBeenCalled()
  })

  it('classifies a transient back-date focus read as read-error and stops before older data', async () => {
    gcsMock.gcsRead.mockReset()
    gcsMock.gcsReadWithVersion.mockReset()

    const date = '2026-06-15'
    const remoteNoFocus = {
      date,
      generatedAt: `${date}T14:00:00.000Z`,
      holdings: {
        2330: usableChipRecord('2330'),
      },
    }
    const dayBeforeWithFocus = {
      date: '2026-06-11',
      generatedAt: '2026-06-11T14:00:00.000Z',
      holdings: {},
      focusSeriesByPortfolio: {
        me: {
          version: 1,
          cards: [{ code: '2330', name: '台積電', headline: 'older', body: 'older body' }],
          scope: { type: 'portfolio', portfolioId: 'me', universeCodes: ['2330'] },
          provenance: { source: 'older-day' },
        },
      },
    }
    await seedLocalSnapshot('2026-06-11', dayBeforeWithFocus, { generation: '39' })
    gcsMock.gcsReadWithVersion.mockImplementation(async (_bucket, key) => {
      if (key.endsWith('2026-06-15.json')) return gcsReadResult(remoteNoFocus, '60')
      if (key.endsWith('2026-06-12.json')) throw transientGcsError()
      return null
    })

    const res = makeRes()
    await handler({ method: 'POST', body: { portfolioId: 'me', codes: ['2330'], date } }, res)

    expect(res.getStatus()).toBe(200)
    expect(res.getBody()).toMatchObject({
      focusSeries: null,
      provenance: {
        status: 'degraded',
        portfolioId: 'me',
        resolvedTradingDay: date,
        coverage: { requested: 1, resolved: 1, unavailable: 0 },
      },
      meta: {
        sections: {
          focus: {
            status: 'read-error',
            historyStatus: 'unknown',
            failedDate: '2026-06-12',
            errorCode: 'SNAPSHOT_READ_ERROR',
          },
        },
      },
    })
    expect(res.getBody().meta.sections.focus).not.toHaveProperty('cause')
    expect(res.getBody().meta.sections.focus.scannedDates).toEqual([
      '2026-06-15',
      '2026-06-14',
      '2026-06-13',
      '2026-06-12',
    ])
    // The closed days between are stepped over without being read (#1386).
    expect(
      gcsMock.gcsReadWithVersion.mock.calls.filter(([, key]) => /2026-06-1[34]\.json$/.test(key))
    ).toEqual([])
    expect(gcsMock.gcsRead).not.toHaveBeenCalled()
  })

  it('shares the first exact read with focus; a second exact transient cannot select another payload', async () => {
    gcsMock.gcsRead.mockReset()
    gcsMock.gcsReadWithVersion.mockReset()

    const date = '2026-06-15'
    const remoteNoFocus = {
      date,
      generatedAt: `${date}T14:00:00.000Z`,
      holdings: {
        2330: usableChipRecord('2330'),
      },
    }
    const localTodayWithFocus = {
      ...remoteNoFocus,
      focusSeriesByPortfolio: {
        me: {
          version: 1,
          cards: [{ code: '2330', name: '台積電', headline: 'local today', body: 'local body' }],
          scope: { type: 'portfolio', portfolioId: 'me', universeCodes: ['2330'] },
          provenance: { source: 'local-cache' },
        },
      },
    }
    await seedLocalSnapshot(date, localTodayWithFocus, { generation: '51' })
    gcsMock.gcsReadWithVersion
      .mockResolvedValueOnce(gcsReadResult(remoteNoFocus, '50'))
      .mockRejectedValueOnce(transientGcsError())

    const res = makeRes()
    await handler({ method: 'POST', body: { portfolioId: 'me', codes: ['2330'], date } }, res)

    expect(res.getStatus()).toBe(200)
    expect(res.getBody()).toMatchObject({
      meta: {
        storage: {
          source: 'remote',
          degraded: false,
          degradedReason: null,
          remoteGeneration: '50',
        },
      },
      focusSeries: null,
    })
    expect(
      gcsMock.gcsReadWithVersion.mock.calls.filter(
        ([, key]) => key === 'chips-snapshot/2026-06-15.json'
      )
    ).toHaveLength(1)
    expect(gcsMock.gcsRead).not.toHaveBeenCalled()
  })
})
