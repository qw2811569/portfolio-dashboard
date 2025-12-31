import { afterEach, describe, expect, it, vi } from 'vitest'
import { runInNewContext } from 'node:vm'
import { execFileSync } from 'node:child_process'
import { DataError } from '../../src/lib/errorTypes.js'
import { RemoteCorruptError as OldError } from '../../api/_lib/singleton-store.js'
import { RemoteCorruptError } from '../../api/_lib/store-read-errors.js'
import { readTrackedStocks } from '../../api/_lib/tracked-stocks-store.js'
function encodeClaimCookie(claim) {
  return `pf_auth_claim=${encodeURIComponent(JSON.stringify(claim))}`
}

const io = vi.hoisted(() => ({ read: vi.fn(), head: vi.fn(), put: vi.fn() }))
vi.mock('../../api/_lib/gcs-storage.js', () => ({
  gcsReadWithVersion: io.read,
  gcsHead: vi.fn(),
  gcsWriteIfGeneration: io.put,
  gcsRead: vi.fn(),
  gcsWrite: vi.fn(),
  gcsListPrefix: vi.fn(),
}))
vi.mock('../../api/_lib/vercel-blob-store.js', () => ({
  blobHead: io.head,
  blobPut: io.put,
  blobGet: vi.fn(),
  blobList: vi.fn(),
}))

const key = 'tracked-stocks/me/latest.json'
const payload = { portfolioId: 'me', stocks: [] }
const opts = (primary, rest = {}) => ({
  storagePolicyOverride: { primary, shadowRead: false, shadowWrite: false },
  ...rest,
})
const shape = (backend, causeName = 'SyntaxError') => ({
  code: 'REMOTE_CORRUPT',
  backend,
  key,
  kind: 'data',
  context: { backend, key },
  cause: { name: causeName },
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  io.put.mockReset()
})

describe('A tracked-stocks read contract', () => {
  it('shared-error-identity: old and shared entry expose the same DataError constructor', () => {
    expect(OldError).toBe(RemoteCorruptError)
    const cause = new SyntaxError('fixture')
    const error = new OldError('gcs', key, cause)
    expect(error).toBeInstanceOf(RemoteCorruptError)
    expect(error).toBeInstanceOf(DataError)
    expect(error.cause).toBe(cause)
    expect(error.message).toContain('[singleton-store]')
  })

  it('tracked-corrupt-gcs-consumer: native child serializes real parser provenance', () => {
    const out = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import {readTrackedStocks} from './api/_lib/tracked-stocks-store.js';
      process.env.GCS_BUCKET_PRIVATE='fixture';
      try { await readTrackedStocks('me', {storagePolicyOverride:{primary:'gcs',shadowRead:false,shadowWrite:false},
        gcsReadWithVersionImpl:async()=>({body:Buffer.from('{broken'),generation:'7'})});
        console.log(JSON.stringify({success:true}));
      } catch(e) { console.log(JSON.stringify({code:e.code,backend:e.backend,key:e.key,cause:e.cause?.name})); }
    `,
      ],
      { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, PODCAST_SKIP_DOTENV: '1' } }
    )
    expect(JSON.parse(out)).toEqual({
      code: 'REMOTE_CORRUPT',
      backend: 'gcs',
      key,
      cause: 'SyntaxError',
    })
  })

  it.each([
    ['gcs', '{broken'],
    ['vercel', '{broken'],
    ['gcs', 'null'],
    ['vercel', 'null'],
  ])(
    'tracked-corrupt-%s-consumer: real POST %s remains 500, typed logger, zero put',
    async (backend, body) => {
      vi.stubEnv('STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS', backend)
      vi.stubEnv('STORAGE_SHADOW_READ_PORTFOLIO_TRACKED_STOCKS', 'false')
      vi.stubEnv('GCS_BUCKET_PRIVATE', 'fixture')
      vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'fixture')
      io.read.mockResolvedValue({ body: Buffer.from(body), generation: '7' })
      io.head.mockResolvedValue({ pathname: key, etag: 'v7' })
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(body))
      )
      const logger = vi.spyOn(console, 'error').mockImplementation(() => {})
      const { default: handler } = await import('../../api/tracked-stocks.js')
      const res = {
        statusCode: 200,
        body: null,
        setHeader() {},
        status(n) {
          this.statusCode = n
          return this
        },
        json(body) {
          this.body = body
          return this
        },
      }
      await handler(
        {
          method: 'POST',
          headers: {
            cookie: encodeClaimCookie({ userId: 'xiaokui', role: 'user' }),
            host: 'localhost:3002',
          },
          body: { portfolioId: 'me', stocks: [{ code: '2330', name: '台積電', type: '股票' }] },
        },
        res
      )
      expect(res.statusCode).toBe(500)
      expect(logger.mock.calls.at(-1)[1]).toMatchObject(
        shape(backend, body === 'null' ? 'StoredNullPayloadError' : 'SyntaxError')
      )
      expect(io.put).not.toHaveBeenCalled()
    }
  )

  it('tracked-corrupt-vercel-consumer: 2xx native bad JSON typed; head/fetch/body transport identity', async () => {
    const headImpl = async () => ({ pathname: key, etag: 'v7' })
    const options = opts('vercel', {
      token: 'fixture',
      headImpl,
      origin: 'http://localhost:3002',
      fetchImpl: async () => new Response('<html>'),
    })
    await expect(readTrackedStocks('me', options)).rejects.toMatchObject(shape('vercel'))
    for (const code of ['ECONNRESET', 0, -1, 0.5, 23]) {
      const error = Object.assign(new SyntaxError('socket'), { code })
      for (const override of [
        {
          headImpl: async () => {
            throw error
          },
        },
        {
          fetchImpl: async () => {
            throw error
          },
        },
        {
          fetchImpl: async () =>
            new Response(
              new ReadableStream({
                start(controller) {
                  controller.error(error)
                },
              })
            ),
        },
      ])
        await expect(readTrackedStocks('me', { ...options, ...override })).rejects.toBe(error)
    }
    // Protocol failures before stored bytes reach the parser remain untouched.
    const protocol = new SyntaxError('GCS metadata')
    vi.stubEnv('GCS_BUCKET_PRIVATE', 'fixture')
    await expect(
      readTrackedStocks(
        'me',
        opts('gcs', {
          gcsReadWithVersionImpl: async () => {
            throw protocol
          },
        })
      )
    ).rejects.toBe(protocol)
  })

  it.each(['gcs', 'vercel'])(
    'tracked-null-and-miss: %s present null rejects, clean miss/empty stay distinct',
    async (backend) => {
      vi.stubEnv('GCS_BUCKET_PRIVATE', 'fixture')
      const make = (body) =>
        opts(backend, {
          token: 'fixture',
          origin: 'http://localhost:3002',
          gcsReadWithVersionImpl: async () =>
            body === undefined ? null : { body: Buffer.from(body), generation: '7' },
          headImpl: async () => {
            if (body === undefined)
              throw Object.assign(new Error('missing'), { name: 'BlobNotFoundError' })
            return { pathname: key, etag: 'v7' }
          },
          fetchImpl: async () => new Response(body),
        })
      await expect(readTrackedStocks('me', make('null'))).rejects.toMatchObject({
        ...shape(backend, 'StoredNullPayloadError'),
        cause: { code: 'STORED_NULL_PAYLOAD' },
      })
      expect(await readTrackedStocks('me', make(undefined))).toBeNull()
      expect((await readTrackedStocks('me', make(JSON.stringify(payload)))).payload).toEqual(
        payload
      )
    }
  )

  it.each(['gcs', 'vercel'])(
    'tracked-injected-and-shadow: %s injected parse/null and transport matrix',
    async (backend) => {
      const make = (read) => opts(backend, { [`${backend}Backend`]: { read } })
      for (const error of [
        new SyntaxError('fixture'),
        runInNewContext("new SyntaxError('fixture')"),
        Object.assign(new SyntaxError('fixture'), { code: {} }),
        Object.assign(new SyntaxError('fixture'), { code: NaN }),
      ]) {
        await expect(
          readTrackedStocks(
            'me',
            make(async () => {
              throw error
            })
          )
        ).rejects.toMatchObject(shape(backend))
      }
      for (const code of ['ECONNRESET', 0, -1, 0.5, 23]) {
        const error = Object.assign(new SyntaxError('socket'), { code })
        await expect(
          readTrackedStocks(
            'me',
            make(async () => {
              throw error
            })
          )
        ).rejects.toBe(error)
      }
      const typed = new RemoteCorruptError(backend, key, new SyntaxError('fixture'))
      await expect(
        readTrackedStocks(
          'me',
          make(async () => {
            throw typed
          })
        )
      ).rejects.toBe(typed)
      await expect(
        readTrackedStocks(
          'me',
          make(async () => ({ payload: null, versionToken: '7' }))
        )
      ).rejects.toMatchObject({ code: 'REMOTE_CORRUPT', cause: { code: 'STORED_NULL_PAYLOAD' } })
      expect(
        await readTrackedStocks(
          'me',
          make(async () => null)
        )
      ).toBeNull()
    }
  )

  it('tracked-injected-and-shadow: local parse preserves LOCAL_CORRUPT path', async () => {
    const error = new SyntaxError('fixture')
    await expect(
      readTrackedStocks(
        'me',
        opts('local', {
          localDataDir: '/tmp/isolated-tracked',
          localBackend: {
            read: async () => {
              throw error
            },
          },
        })
      )
    ).rejects.toMatchObject({
      code: 'LOCAL_CORRUPT',
      cause: error,
      message: expect.stringContaining('/tmp/isolated-tracked/tracked-stocks__me__latest.json'),
    })
  })

  it('shadow-logger-type: bad shadow keeps primary payload, no write, typed logger', async () => {
    const primary = { payload, versionToken: '7' }
    const tasks = []
    const logger = { warn: vi.fn() }
    const write = vi.fn()
    const result = await readTrackedStocks('me', {
      storagePolicyOverride: { primary: 'gcs', shadowRead: true },
      gcsBackend: { read: async () => primary, write },
      vercelBackend: { read: async () => JSON.parse('Not Found'), write },
      logger,
      scheduleBackgroundTask: (task) => tasks.push(task),
    })
    expect(result).toBe(primary)
    await tasks[0]()
    expect(result.payload).toEqual(payload)
    expect(write).not.toHaveBeenCalled()
    expect(logger.warn.mock.calls[0][1]).toMatchObject(shape('vercel'))
  })
})
