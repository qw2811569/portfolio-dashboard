// @vitest-environment node
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  getTrackedContentFailureReceipt,
  loadTrackedStocksFromBlob,
  loadTrackedStocksWithFallback as load,
  readTrackedStocksSnapshotState,
} from '../../api/_lib/tracked-stocks.js'
import { createRemoteCorruptError } from '../../api/_lib/store-read-errors.js'
import { warmFixture } from '../fixtures/finmind-warm.js'
import warmHandler, { _internal as warm } from '../../api/cron/warm-finmind-dataset.js'
import newsHandler from '../../api/cron/collect-news.js'
import targetsHandler from '../../api/cron/collect-target-prices.js'
import chipsHandler from '../../api/cron/collect-chips.js'

// Replace only IO, locks and marker storage; all loaders, handlers and marker
// serialization run for real. Local corrupt-file witnesses use native fs reads.
const io = vi.hoisted(() => ({
  list: vi.fn(),
  put: vi.fn(),
  read: vi.fn(),
  write: vi.fn(),
  gcsRead: vi.fn(),
  gcsList: vi.fn(),
}))
vi.mock('../../api/_lib/gcs-storage.js', async (original) => ({
  ...(await original()),
  gcsRead: io.gcsRead,
  gcsListPrefix: io.gcsList,
}))
vi.mock('../../api/_lib/vercel-blob-store.js', async (original) => ({
  ...(await original()),
  blobList: io.list,
  blobPut: io.put,
}))
vi.mock('../../api/_lib/last-success-store.js', async (original) => ({
  ...(await original()),
  readLastSuccess: io.read,
  writeLastSuccess: io.write,
}))
vi.mock('../../api/_lib/cron-lock.js', () => ({
  withLock: async (_name, _opts, work) => work(),
  withCronLock: async (_name, _opts, work) => work(),
}))
const key = (pid) => `tracked-stocks/${pid}/latest.json`
const good = JSON.stringify({ stocks: [{ code: '2330', name: 'fixture' }] })
const prior = '2026-10-01T00:00:00.000Z'
const logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() }
let root, bodies, requested, stockCalls
const options = () => ({
  token: 'fixture',
  origin: 'http://localhost:3002',
  logger,
  listImpl: io.list,
  fetchImpl: fetch,
})
const strictOptions = () => ({
  ...options(),
  portfolioIds: ['me'],
  trackedStoreOptions: {
    headImpl: async () => ({ pathname: key('me') }),
    storagePolicyOverride: { primary: 'vercel', shadowRead: false, shadowWrite: false },
  },
})
async function localFile(dir, storageKey, body) {
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, storageKey.replaceAll('/', '__')), body)
}
function responseSink() {
  return {
    statusCode: 200,
    setHeader() {},
    status(value) {
      this.statusCode = value
      return this
    },
    json(value) {
      this.body = value
      return this
    },
    end() {
      return this
    },
  }
}
function request(query = {}) {
  return {
    method: 'GET',
    query,
    headers: { authorization: 'Bearer fixture-cron', host: 'localhost:3002' },
  }
}
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'd2-'))
  bodies = new Map([['portfolios/active.json', JSON.stringify({ portfolioIds: ['me', 'other'] })]])
  requested = []
  stockCalls = 0
  vi.stubEnv('BLOB_SIGNING_SECRET', 'fixture-signing')
  vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'fixture')
  vi.stubEnv('PUB_BLOB_READ_WRITE_TOKEN', 'fixture-public')
  vi.stubEnv('CRON_SECRET', 'fixture-cron')
  vi.stubEnv('STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS', 'vercel')
  vi.stubEnv('STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS', 'local')
  vi.stubEnv('PORTFOLIO_SNAPSHOTS_DATA_DIR', path.join(root, 'snapshots'))
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', path.join(root, 'tracked'))
  vi.stubEnv('FINMIND_CACHE_DIR', path.join(root, 'finmind'))
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-08T08:00:00Z'))
  io.list.mockImplementation(async ({ prefix }) => ({
    blobs: [...bodies.keys()].filter((k) => k.startsWith(prefix)).map((pathname) => ({ pathname })),
  }))
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url) => {
      const parsed = new URL(url)
      if (parsed.pathname === '/api/finmind') {
        stockCalls++
        return Response.json(warmFixture(url))
      }
      const pathname = parsed.searchParams.get('path')
      requested.push(pathname)
      if (!bodies.has(pathname)) throw new Error(`unexpected fixture read: ${pathname}`)
      return new Response(bodies.get(pathname))
    })
  )
  io.read.mockResolvedValue({ lastSuccessAt: prior })
  io.write.mockResolvedValue(undefined)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  await rm(root, { recursive: true, force: true })
})

it.each(['{broken', 'null'])(
  'pid-owner-partial %s: stop before snapshot/legacy/seed',
  async (body) => {
    bodies.set(key('other'), good)
    bodies.set(key('me'), body)
    bodies.set('tracked-stocks/latest.json', good)
    const error = await load(options()).catch((e) => e)
    expect(getTrackedContentFailureReceipt(error)).toMatchObject({
      code: 'REMOTE_CORRUPT',
      portfolioId: 'me',
    })
    expect(error.cause).toBeInstanceOf(Error)
    expect(requested).toEqual(['portfolios/active.json', key('other'), key('me')])
    expect(logger.warn).not.toHaveBeenCalled()
  }
)
it.each([
  ['fallback', load],
  ['blob', loadTrackedStocksFromBlob],
])('legacy-corrupt-not-absence default %s', async (_name, loader) => {
  bodies.set('tracked-stocks/latest.json', '{broken')
  bodies.set('tracked-stocks.json', good)
  await expect(loader(options())).rejects.toMatchObject({ code: 'REMOTE_CORRUPT' })
  expect(requested).not.toContain('tracked-stocks.json')
})
it('legacy-corrupt-not-absence strict all-absent: no seed or second legacy', async () => {
  bodies.set('tracked-stocks/latest.json', 'null')
  bodies.set('tracked-stocks.json', good)
  await expect(
    load({
      ...strictOptions(),
      trackedStoreOptions: {
        ...strictOptions().trackedStoreOptions,
        headImpl: async () => {
          throw Object.assign(new Error('absent'), { name: 'BlobNotFoundError' })
        },
      },
    })
  ).rejects.toMatchObject({ code: 'REMOTE_CORRUPT', cause: { code: 'STORED_NULL_PAYLOAD' } })
  expect(requested).toEqual(['tracked-stocks/latest.json'])
})
it.each(['{broken', 'null'])(
  'tracked-corrupt-indirect-fallback snapshotState/local primary %s',
  async (body) => {
    vi.stubEnv('STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS', 'local')
    await localFile(path.join(root, 'tracked'), key('me'), body)
    expect(
      getTrackedContentFailureReceipt(
        await readTrackedStocksSnapshotState('me', { logger }).catch((e) => e)
      )
    ).toMatchObject({
      code: 'LOCAL_CORRUPT',
      portfolioId: 'me',
    })
    expect(getTrackedContentFailureReceipt(await load(options()).catch((e) => e))).toMatchObject({
      code: 'LOCAL_CORRUPT',
      portfolioId: 'me',
    })
    expect(requested).toEqual([])
  }
)
it.each([false, true])(
  'tracked-corrupt-indirect-fallback snapshot補讀 partial=%s',
  async (partial) => {
    if (partial) bodies.set(key('other'), good)
    await localFile(
      path.join(root, 'snapshots'),
      'portfolios/me/snapshots/2026-10-08.json',
      '{broken'
    )
    expect(getTrackedContentFailureReceipt(await load(options()).catch((e) => e))).toMatchObject({
      code: 'LOCAL_CORRUPT',
      portfolioId: 'me',
    })
    expect(logger.warn).not.toHaveBeenCalled()
  }
)
it('tracked-corrupt-indirect-fallback snapshot typed remote error keeps identity', async () => {
  // D1a base predates the separate hybrid parser fix. Inject the typed error at
  // the remote transport seam; do not claim this proves hybrid RC production.
  vi.stubEnv('STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS', 'gcs')
  vi.stubEnv('GCS_BUCKET_PRIVATE', 'fixture-bucket')
  io.gcsList.mockResolvedValue({ items: [{ key: 'portfolios/me/snapshots/2026-10-08.json' }] })
  const error = createRemoteCorruptError('gcs', 'fixture-key', new SyntaxError('fixture'))
  io.gcsRead.mockRejectedValue(error)
  await expect(load(options())).rejects.toBe(error)
})
it('strict-content-receipt live read: code/causeCode/pid survive wrapper', async () => {
  bodies.set(key('me'), 'null')
  const error = await load(strictOptions()).catch((e) => e)
  expect(error).toMatchObject({
    code: 'TRACKED_SOURCE_UNAVAILABLE',
    acquisition: {
      me: {
        state: 'read-error',
        code: 'REMOTE_CORRUPT',
        causeCode: 'STORED_NULL_PAYLOAD',
        portfolioId: 'me',
      },
    },
  })
})
it('strict-content-receipt local null: LC and stored-null reason survive wrapper', async () => {
  await localFile(path.join(root, 'tracked'), key('me'), 'null')
  const opts = strictOptions()
  opts.trackedStoreOptions.storagePolicyOverride.primary = 'local'
  const error = await load(opts).catch((e) => e)
  expect(error.acquisition.me).toMatchObject({
    state: 'read-error',
    code: 'LOCAL_CORRUPT',
    causeCode: 'STORED_NULL_PAYLOAD',
    portfolioId: 'me',
  })
  expect(JSON.stringify(error.acquisition)).not.toContain(root)
})
it('strict-content-receipt snapshot read: LC retained without raw message', async () => {
  await localFile(
    path.join(root, 'snapshots'),
    'portfolios/me/snapshots/2026-10-08.json',
    '{broken'
  )
  const opts = strictOptions()
  opts.trackedStoreOptions.headImpl = async () => {
    throw Object.assign(new Error('absent'), { name: 'BlobNotFoundError' })
  }
  const error = await load(opts).catch((e) => e)
  expect(error.acquisition.me).toMatchObject({
    state: 'read-error',
    code: 'LOCAL_CORRUPT',
    portfolioId: 'me',
  })
  expect(JSON.stringify(error.acquisition)).not.toContain(root)
})
it.each(['me', 'inactive-test'])(
  'signed-warm-corrupt-no-success pid=%s: real handler failure receipt',
  async (pid) => {
    bodies.set(key('other'), good)
    bodies.set(key(pid), 'null')
    const res = responseSink()
    await warmHandler(request({ dataset: 'price' }), res)
    expect(res.statusCode).toBe(500)
    expect(res.body).toEqual({
      success: false,
      error: 'tracked-stocks stored content is corrupt',
      code: 'REMOTE_CORRUPT',
      causeCode: 'STORED_NULL_PAYLOAD',
      portfolioId: pid,
    })
    expect(stockCalls).toBe(0)
    expect(io.write).toHaveBeenCalledTimes(1)
    const marker = io.write.mock.calls[0][2]
    expect(marker).toMatchObject({ lastAttemptStatus: 'failed', lastSuccessAt: prior })
    expect(marker.error).toContain(`"portfolioId":"${pid}"`)
    expect(marker.error).toContain('"code":"REMOTE_CORRUPT"')
    expect(marker.error).toContain('"causeCode":"STORED_NULL_PAYLOAD"')
  }
)
it('signed-warm-corrupt-no-success LOCAL_CORRUPT reaches true handler', async () => {
  vi.stubEnv('STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS', 'local')
  await localFile(path.join(root, 'tracked'), key('me'), '{broken')
  const res = responseSink()
  await warmHandler(request({ dataset: 'price' }), res)
  expect(res.statusCode).toBe(500)
  expect(res.body).toMatchObject({ code: 'LOCAL_CORRUPT', portfolioId: 'me' })
  expect(io.write.mock.calls[0][2]).toMatchObject({
    lastAttemptStatus: 'failed',
    lastSuccessAt: prior,
  })
  expect(stockCalls).toBe(0)
})
it('safe-content-receipt rejects URL/token-like pid and arbitrary cause code', async () => {
  const error = createRemoteCorruptError(
    'vercel',
    'secret-key',
    Object.assign(new SyntaxError('secret-body'), { code: 'https://secret' })
  )
  error.portfolioId = 'https://secret/?token=secret'
  expect(getTrackedContentFailureReceipt(error)).toEqual({ code: 'REMOTE_CORRUPT' })
  expect(getTrackedContentFailureReceipt({ code: 'ECONNRESET' })).toBeNull()
  fetch.mockRejectedValue(error)
  const res = responseSink()
  await warmHandler(request({ dataset: 'price' }), res)
  expect(res.body).toEqual({
    success: false,
    error: 'tracked-stocks stored content is corrupt',
    code: 'REMOTE_CORRUPT',
  })
  expect(JSON.stringify(io.write.mock.calls)).not.toContain('secret')
})
it('pid-frozen-error: preserves identity and safe pid for non-extensible errors', async () => {
  bodies.set(key('me'), good)
  const error = Object.freeze(
    createRemoteCorruptError('vercel', 'fixture', new SyntaxError('fixture'))
  )
  const normal = fetch
  await expect(
    load({
      ...options(),
      fetchImpl: async (url) => {
        if (new URL(url).searchParams.get('path') === key('me')) throw error
        return normal(url)
      },
    })
  ).rejects.toBe(error)
  expect(getTrackedContentFailureReceipt(error)).toEqual({
    code: 'REMOTE_CORRUPT',
    portfolioId: 'me',
  })
})
it('regression-controls healthy real warm handler advances success', async () => {
  bodies.set(key('me'), good)
  const res = responseSink()
  await warmHandler(request({ dataset: 'price' }), res)
  expect(res.statusCode).toBe(200)
  expect(res.body.warmed).toBe(1)
  expect(stockCalls).toBe(1)
  expect(io.write).toHaveBeenCalledTimes(1)
  expect(io.write.mock.calls[0][2]).toMatchObject({ lastAttemptStatus: 'success' })
  expect(io.write.mock.calls[0][2].lastSuccessAt).not.toBe(prior)
})
it.each([
  ['news', newsHandler],
  ['target-prices', targetsHandler],
  ['chips', chipsHandler],
])(
  'downstream-handler %s: real loader throw → 500/failure, prior output preserved',
  async (name, handler) => {
    bodies.set(key('other'), good)
    bodies.set(key('me'), '{broken')
    const res = responseSink()
    await handler(request(), res)
    expect(res.statusCode).toBe(500)
    expect(io.put).not.toHaveBeenCalled()
    expect(stockCalls).toBe(0)
    expect(requested).toEqual(['portfolios/active.json', key('other'), key('me')])
    expect(io.write).toHaveBeenCalledTimes(1)
    expect(io.write.mock.calls[0][0]).toBe(`collect-${name}`)
    expect(io.write.mock.calls[0][2]).toMatchObject({
      lastAttemptStatus: 'failed',
      lastSuccessAt: prior,
    })
  }
)
it('regression-controls transport still drops/falls back; legacy absence and seed allowed', async () => {
  bodies.set(key('other'), good)
  bodies.set(key('me'), 'fixture')
  const normal = fetch
  const transport = Object.assign(new Error('fixture IO'), { code: 'ECONNRESET' })
  const result = await load({
    ...options(),
    fetchImpl: async (url) => {
      if (new URL(url).searchParams.get('path') === key('me')) throw transport
      return normal(url)
    },
  })
  expect(result.portfolioIds).toEqual(['other'])
  expect(logger.warn).toHaveBeenCalled()
  bodies.delete(key('other'))
  bodies.delete(key('me'))
  bodies.set('tracked-stocks.json', good)
  expect((await load(options())).source).toBe('legacy-global-blob')
  bodies.delete('tracked-stocks.json')
  expect((await load(options())).source).toBe('seedData-fallback')
  await expect(load({ ...options(), allowSeedDataFallback: false })).rejects.toMatchObject({
    code: 'TRACKED_SOURCE_UNAVAILABLE',
  })
})
it('regression-controls warm transport still returns no codes; valid non-null empty pid is not corrupt', async () => {
  bodies.set(key('me'), '{}')
  bodies.set(key('other'), good)
  expect((await load(options())).portfolioIds).toEqual(['other'])
  io.list.mockRejectedValue(Object.assign(new Error('transport'), { code: 'ECONNRESET' }))
  await expect(warm.loadCodesFromTrackedStocks(options())).resolves.toEqual([])
})
it('regression-controls strict confirmed-empty does not fall back to seed', async () => {
  bodies.set(key('me'), JSON.stringify({ stocks: [] }))
  const result = await load(strictOptions())
  expect(result.acquisition.me.state).toBe('confirmed-empty')
  expect(result.trackedStocks).toEqual([])
  expect(requested).toEqual([key('me')])
})

it('warmer unknown empty preserves the real stored success marker', async () => {
  bodies.set(key('me'), good)
  const normalFetch = fetch
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url) => {
      if (new URL(url).pathname === '/api/finmind') {
        return Response.json({ ...warmFixture(url), data: [] })
      }
      return normalFetch(url)
    })
  )
  const res = responseSink()
  await warmHandler(request({ dataset: 'price' }), res)
  expect(res.statusCode).toBe(200)
  expect(res.body).toMatchObject({ warmed: 0, unknownEmpty: 1, degraded: true })
  expect(io.write).not.toHaveBeenCalled()
})
