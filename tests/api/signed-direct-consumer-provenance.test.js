// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fetchSignedBlobJson, verifySignedBlobReadQuery } from '../../api/_lib/signed-url.js'
import { RemoteCorruptError } from '../../api/_lib/store-read-errors.js'
import { readTrackedStocks } from '../../api/_lib/tracked-stocks-store.js'
import {
  loadActivePortfolioIds as trackedRegistry,
  loadTrackedStocksFromBlob,
} from '../../api/_lib/tracked-stocks.js'
import handler, {
  loadActivePortfolioIds as snapshotRegistry,
  loadPortfolioHoldings,
  snapshotPortfolios,
} from '../../api/cron/snapshot-portfolios.js'

// Only IO/lock/marker sinks are replaced; parser, consumers and markCronOutcome run for real.
const io = vi.hoisted(() => ({ list: vi.fn(), readMarker: vi.fn(), writeMarker: vi.fn() }))
vi.mock('../../api/_lib/vercel-blob-store.js', () => ({
  blobList: io.list,
  blobHead: vi.fn(),
  blobPut: vi.fn(),
}))
vi.mock('../../api/_lib/last-success-store.js', () => ({
  getLastSuccessScopeDescriptor: () => ({ access: 'private' }),
  readLastSuccess: io.readMarker,
  writeLastSuccess: io.writeMarker,
}))
vi.mock('../../api/_lib/cron-lock.js', () => ({
  withCronLock: async (_name, _opts, work) => work(),
}))
const key = 'tracked-stocks/me/latest.json'
const registryKey = 'portfolios/active.json'
const options = { token: 'fixture', origin: 'http://localhost:3002' }
const listImpl = async ({ prefix }) => ({ blobs: [{ pathname: prefix }] })
const bodyError = (error) =>
  new Response(
    new ReadableStream({
      start(controller) {
        controller.error(error)
      },
    })
  )
const storeOptions = (fetchImpl) => ({
  ...options,
  fetchImpl,
  storagePolicyOverride: { primary: 'vercel', shadowRead: false, shadowWrite: false },
  headImpl: async () => ({ pathname: 'physical/alias.json', etag: 'v7' }),
})
const assertCorrupt = (error, errorKey, causeCode) => {
  expect(error).toBeInstanceOf(RemoteCorruptError)
  expect(error).toMatchObject({
    code: 'REMOTE_CORRUPT',
    backend: 'vercel',
    key: errorKey,
    kind: 'data',
    context: { backend: 'vercel', key: errorKey },
  })
  if (causeCode) expect(error.cause).toMatchObject({ code: causeCode })
  else expect(error.cause).toBeInstanceOf(SyntaxError)
  expect(error.cause).not.toBeInstanceOf(RemoteCorruptError)
}
beforeEach(() => {
  vi.stubEnv('BLOB_SIGNING_SECRET', 'fixture-signing-secret')
  vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'fixture')
  vi.stubEnv('CRON_SECRET', 'fixture-cron')
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('unexpected external IO')
    })
  )
  io.readMarker.mockResolvedValue({ lastSuccessAt: '2026-10-01T00:00:00.000Z' })
  io.writeMarker.mockResolvedValue(undefined)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

it.each(['{broken', '<html>', '{"a":', ''])('signed-parser-content-provenance %j', async (body) => {
  const error = await fetchSignedBlobJson('/reports/demo.json', {
    ...options,
    fetchImpl: async () => new Response(body),
  }).catch((e) => e)
  assertCorrupt(error, 'reports/demo.json')
})
it.each(['{}', '[]', 'null'])('signed-generic-nullable %s', async (body) => {
  await expect(
    fetchSignedBlobJson(key, { ...options, fetchImpl: async () => new Response(body) })
  ).resolves.toEqual(JSON.parse(body))
})
it.each([
  new SyntaxError('body'),
  new TypeError('body'),
  new DOMException('body', 'AbortError'),
  Object.assign(new SyntaxError('body'), { code: 'ECONNRESET' }),
  Object.assign(new SyntaxError('body'), { code: 23 }),
])('signed-body-io-identity %s', async (error) => {
  await expect(
    fetchSignedBlobJson(key, { ...options, fetchImpl: async () => bodyError(error) })
  ).rejects.toBe(error)
  await expect(
    readTrackedStocks(
      'me',
      storeOptions(async () => bodyError(error))
    )
  ).rejects.toBe(error)
})
it('signed-protocol-controls: fetch/head/non2xx/non-string are not content errors', async () => {
  await expect(
    fetchSignedBlobJson(key, { errorKey: 'https://fixture.invalid/?sig=secret' })
  ).rejects.toThrow('errorKey must be a logical key')
  const error = new SyntaxError('transport')
  await expect(
    fetchSignedBlobJson(key, {
      ...options,
      fetchImpl: async () => {
        throw error
      },
    })
  ).rejects.toBe(error)
  await expect(
    readTrackedStocks('me', {
      ...storeOptions(fetch),
      headImpl: async () => {
        throw error
      },
    })
  ).rejects.toBe(error)
  await expect(
    fetchSignedBlobJson(key, {
      ...options,
      fetchImpl: async () => new Response('unavailable', { status: 503 }),
    })
  ).rejects.toThrow('unavailable')
  const seamError = await fetchSignedBlobJson(key, {
    ...options,
    fetchImpl: async () => ({ ok: true, text: async () => null }),
  }).catch((e) => e)
  expect(seamError).toBeInstanceOf(TypeError)
  expect(seamError.code).toBeUndefined()
})
it('signed-A-logical-key: signature uses physical pathname, error is single logical layer; etag preserved', async () => {
  const fetchImpl = vi.fn(async (input) => {
    const query = Object.fromEntries(new URL(input).searchParams)
    expect(verifySignedBlobReadQuery(query)).toMatchObject({
      ok: true,
      pathname: 'physical/alias.json',
    })
    return new Response('{broken')
  })
  assertCorrupt(await readTrackedStocks('me', storeOptions(fetchImpl)).catch((e) => e), key)
  const result = await readTrackedStocks(
    'me',
    storeOptions(async () => new Response('{"stocks":[]}'))
  )
  expect(result).toEqual({ payload: { stocks: [] }, versionToken: 'v7' })
})
it('signed-A-null-contract and genuine head miss', async () => {
  assertCorrupt(
    await readTrackedStocks(
      'me',
      storeOptions(async () => new Response('null'))
    ).catch((e) => e),
    key,
    'STORED_NULL_PAYLOAD'
  )
  expect(
    await readTrackedStocks('me', {
      ...storeOptions(fetch),
      headImpl: async () => {
        throw Object.assign(new Error('absent'), { name: 'BlobNotFoundError' })
      },
    })
  ).toBeNull()
})
for (const [name, load] of [
  ['tracked', trackedRegistry],
  ['snapshot', snapshotRegistry],
]) {
  it.each(['{broken', 'null'])('registry-' + name + '-provenance %s', async (body) => {
    for (const strict of [false, true]) {
      const error = await load({
        ...options,
        listImpl,
        strict,
        fetchImpl: async () => new Response(body),
      }).catch((e) => e)
      assertCorrupt(error, registryKey, body === 'null' ? 'STORED_NULL_PAYLOAD' : undefined)
    }
  })
  it('registry-' + name + '-body-io-outside-fallback', async () => {
    const error = new SyntaxError('native body IO')
    for (const strict of [false, true])
      await expect(
        load({ ...options, listImpl, strict, fetchImpl: async () => bodyError(error) })
      ).rejects.toBe(error)
  })
  it('registry-' + name + '-controls', async () => {
    expect(await load({ ...options, listImpl: async () => ({ blobs: [] }) })).toEqual(['me'])
    expect(
      await load({
        ...options,
        listImpl: async () => {
          throw new Error('list IO')
        },
      })
    ).toEqual(['me'])
    expect(
      await load({
        ...options,
        listImpl,
        fetchImpl: async () => new Response('{"portfolioIds":[]}'),
      })
    ).toEqual(['me'])
    expect(
      await load({
        ...options,
        listImpl,
        fetchImpl: async () => new Response('{"portfolioIds":["me","other"]}'),
      })
    ).toEqual(['me', 'other'])
    const error = await load({
      ...options,
      listImpl,
      fetchImpl: async () => new Response('[]'),
    }).catch((e) => e)
    expect(error.message).toMatch(/malformed/)
    expect(error.code).toBeUndefined()
  })
}
it('registry-snapshot-strict-and-requested-controls', async () => {
  expect(
    await snapshotRegistry({
      ...options,
      listImpl,
      strict: true,
      fetchImpl: async () => new Response('{"portfolioIds":[]}'),
    })
  ).toEqual([])
  const error = new Error('list IO')
  await expect(
    snapshotRegistry({
      ...options,
      strict: true,
      listImpl: async () => {
        throw error
      },
    })
  ).rejects.toMatchObject({ cause: error })
  const list = vi.fn()
  expect(await snapshotRegistry({ requestedPortfolioIds: ['other'], listImpl: list })).toEqual([
    'other',
  ])
  expect(list).not.toHaveBeenCalled()
})
it.each(['{broken', 'null'])('snapshot-holdings-provenance %s', async (body) => {
  const holdingsKey = 'portfolios/other/holdings/latest.json'
  assertCorrupt(
    await loadPortfolioHoldings('other', {
      ...options,
      listImpl,
      fetchImpl: async () => new Response(body),
    }).catch((e) => e),
    holdingsKey,
    body === 'null' ? 'STORED_NULL_PAYLOAD' : undefined
  )
})
it('snapshot-holdings-io-and-empty-controls', async () => {
  const error = new SyntaxError('native body IO')
  await expect(
    loadPortfolioHoldings('other', {
      ...options,
      listImpl,
      fetchImpl: async () => bodyError(error),
    })
  ).rejects.toBe(error)
  expect(
    await loadPortfolioHoldings('other', { ...options, listImpl: async () => ({ blobs: [] }) })
  ).toEqual([])
  expect(
    await loadPortfolioHoldings('other', {
      ...options,
      listImpl,
      fetchImpl: async () => new Response('{"holdings":[]}'),
    })
  ).toEqual([])
})
it('tracked-readBlobJson-null-contract rejects pid and legacy with original provenance', async () => {
  for (const pathname of [key, 'tracked-stocks/latest.json']) {
    const logger = { warn: vi.fn() }
    const error = await loadTrackedStocksFromBlob({
      ...options,
      logger,
      listImpl: async ({ prefix }) => ({
        blobs: pathname.startsWith(prefix) ? [{ pathname }] : [],
      }),
      fetchImpl: async () => new Response('null'),
    }).catch((error) => error)
    assertCorrupt(error, pathname, 'STORED_NULL_PAYLOAD')
    expect(logger.warn).not.toHaveBeenCalled()
  }
})
it.each(['{broken', 'null'])('snapshot-holdings-terminal mixed failure %s', async (body) => {
  const writes = vi.fn()
  const summary = await snapshotPortfolios({
    ...options,
    listImpl,
    now: new Date('2026-10-08T09:00:00.000Z'),
    fetchImpl: async (input) =>
      new Response(
        new URL(input).pathname === '/api/brain'
          ? JSON.stringify({ holdings: [{ code: '2330', quantity: 1, cost: 100, price: 100 }] })
          : new URL(input).searchParams.get('path') === 'portfolios/active.json'
            ? JSON.stringify({ portfolioIds: ['me', 'other'] })
            : body
      ),
    readLatestAvailableSnapshotImpl: async () => ({
      status: 'resolved',
      snapshot: { prices: [] },
      resolvedDate: '2026-10-08',
    }),
    loadPrices: async () => [],
    writeSnapshot: writes,
  })
  expect(summary).toMatchObject({ processed: 2, failed: 1, skipped: 0, succeeded: 1 })
  expect(writes.mock.calls.map(([pid]) => pid)).toEqual(['me'])
  expect(summary.errors).toEqual([
    {
      portfolioId: 'other',
      stage: 'holdings',
      code: 'REMOTE_CORRUPT',
      ...(body === 'null' ? { causeCode: 'STORED_NULL_PAYLOAD' } : {}),
    },
  ])
  const marker = io.writeMarker.mock.calls.at(-1)[2]
  expect(marker).toMatchObject({
    lastAttemptStatus: 'failed',
    lastSuccessAt: '2026-10-01T00:00:00.000Z',
  })
})
it.each(['{broken', 'null'])('snapshot-registry-HTTP-safe-receipt %s', async (body) => {
  io.list.mockImplementation(listImpl)
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(body))
  )
  const res = {
    statusCode: 0,
    body: null,
    setHeader() {},
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.body = payload
    },
  }
  await handler(
    { method: 'POST', headers: { authorization: 'Bearer fixture-cron' }, body: {}, query: {} },
    res
  )
  expect(res.statusCode).toBe(500)
  expect(res.body).toEqual({
    ok: false,
    outcome: 'failed',
    scope: {
      producer: 'api',
      mode: 'daily',
      requestedPortfolioIds: null,
      requestedDates: expect.any(Array),
    },
    markerStatus: 'written',
    error: 'snapshot portfolios failed',
    code: 'REMOTE_CORRUPT',
    ...(body === 'null' ? { causeCode: 'STORED_NULL_PAYLOAD' } : {}),
  })
  expect(io.writeMarker.mock.calls.at(-1)[2].lastAttemptStatus).toBe('failed')
})

it('signed-native-child: serialized shared constructor and three consumer paths', () => {
  const out = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import {fetchSignedBlobJson} from './api/_lib/signed-url.js';
    import {RemoteCorruptError} from './api/_lib/store-read-errors.js';
    import {loadActivePortfolioIds as tracked} from './api/_lib/tracked-stocks.js';
    import {loadActivePortfolioIds as snapshot, loadPortfolioHoldings} from './api/cron/snapshot-portfolios.js';
    const opts={token:'fixture',fetchImpl:async()=>new Response('{broken'),listImpl:async({prefix})=>({blobs:[{pathname:prefix}]})};
    const results=[];
    for(const read of [()=>fetchSignedBlobJson('demo.json',opts),()=>tracked(opts),()=>snapshot(opts),()=>loadPortfolioHoldings('other',opts)]) {
      try {await read();results.push({success:true});} catch(e) {results.push({shared:e instanceof RemoteCorruptError,code:e.code,cause:e.cause?.name});}
    }
    console.log(JSON.stringify(results));
  `,
    ],
    { encoding: 'utf8', env: { ...process.env, PODCAST_SKIP_DOTENV: '1' } }
  )
  expect(JSON.parse(out)).toEqual(
    Array.from({ length: 4 }, () => ({
      shared: true,
      code: 'REMOTE_CORRUPT',
      cause: 'SyntaxError',
    }))
  )
})
