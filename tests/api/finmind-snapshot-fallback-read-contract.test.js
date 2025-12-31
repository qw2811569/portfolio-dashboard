// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readLatestFinMindSnapshotFallback } from '../../api/_lib/finmind-snapshot-fallback.js'
import { RemoteCorruptError } from '../../api/_lib/store-read-errors.js'
import { _resetRetrySpacingForTest } from '../../api/_lib/retry-with-backoff.js'

const io = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), ledger: vi.fn() }))
vi.mock('../../api/_lib/vercel-blob-store.js', () => ({ blobList: io.list, blobGet: io.get }))
vi.mock('../../api/_lib/silentDropLog.js', () => ({ recordSilentDrop: io.ledger }))

const cacheDir = join(tmpdir(), 'finmind-e-cache')
const key = 'snapshot/localStorage-checkpoint/2026-04-01.json'
const checkpoint = {
  exportedAt: '2026-04-01T22:09:00.000Z',
  storage: {
    'pf-portfolios-v1': [{ id: 'private-owner' }],
    'pf-private-owner-fundamentals-v1': { 2308: { secret: 'PRIVATE_RESEARCH' } },
  },
}
const listResult = { blobs: [{ pathname: key }], cursor: null }
const stream = (text) => new Response(text).body
const read = (getImpl = io.get) =>
  readLatestFinMindSnapshotFallback('2308', { token: 'fixture', listImpl: io.list, getImpl })

beforeEach(() => {
  io.list.mockReset().mockResolvedValue(listResult)
  io.get.mockReset()
  io.ledger.mockReset().mockResolvedValue(undefined)
  vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'fixture')
  vi.stubEnv('FINMIND_CACHE_DIR', cacheDir)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  rmSync(cacheDir, { recursive: true, force: true })
  _resetRetrySpacingForTest()
})

describe('E finmind-fallback-corrupt-vs-miss', () => {
  it.each(['native', 'sync-fake'])(
    '%s: child observes real export, typed failure and exactly one ledger',
    (mode) => {
      const out = execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
      import {register} from 'node:module';
      globalThis.entries=[];
      const ledgerUrl='data:text/javascript,'+encodeURIComponent('export async function recordSilentDrop(e){globalThis.entries.push(e)}; export function buildSilentDropFailure(e){return {ok:false}}');
      const loader='export async function resolve(specifier,context,next) { if(specifier.endsWith("/silentDropLog.js")) return {shortCircuit:true,url:'+JSON.stringify(ledgerUrl)+'}; return next(specifier,context); }';
      register('data:text/javascript,'+encodeURIComponent(loader),import.meta.url);
      const {readLatestFinMindSnapshotFallback}=await import('./api/_lib/finmind-snapshot-fallback.js');
      const {RemoteCorruptError}=await import('./api/_lib/store-read-errors.js');
      const NativeResponse=globalThis.Response;
      if(${JSON.stringify(mode)}==='sync-fake') globalThis.Response=class {
        text(){return Promise.resolve('{broken')}
        json(){throw new SyntaxError('sync fake json failure')}
      };
      try {
        const result=await readLatestFinMindSnapshotFallback('2308',{token:'fixture',
          listImpl:async()=>({blobs:[{pathname:'snapshot/localStorage-checkpoint/2026-04-01.json'}]}),
          getImpl:async()=>({stream:new NativeResponse('{broken').body})});
        console.log(JSON.stringify({result,entries:globalThis.entries.length}));
      } catch(e) {
        console.log(JSON.stringify({code:e.code,backend:e.backend,key:e.key,cause:e.cause?.name,
          shared:e instanceof RemoteCorruptError,entries:globalThis.entries.map(x=>({reason:x.reason,code:x.code,same:x.error===e}))}));
      }
    `,
        ],
        { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, PODCAST_SKIP_DOTENV: '1' } }
      )
      expect(JSON.parse(out)).toEqual({
        code: 'REMOTE_CORRUPT',
        backend: 'vercel',
        key,
        cause: 'SyntaxError',
        shared: true,
        entries: [{ reason: 'remote-corrupt', code: key, same: true }],
      })
    }
  )

  it.each(['{broken', '<html>404</html>', '{"storage":', 'null'])(
    'present %s is corruption, not miss',
    async (body) => {
      io.get.mockResolvedValue({ stream: stream(body) })
      const error = await read().catch((e) => e)
      expect(error).toBeInstanceOf(RemoteCorruptError)
      expect(error).toMatchObject({
        code: 'REMOTE_CORRUPT',
        backend: 'vercel',
        key,
        cause: body === 'null' ? { code: 'STORED_NULL_PAYLOAD' } : { name: 'SyntaxError' },
      })
      expect(io.ledger).toHaveBeenCalledTimes(1)
      expect(io.ledger).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'remote-corrupt', error })
      )
    }
  )

  it('narrow parse catch preserves the exact synchronous cause', async () => {
    io.get.mockResolvedValue({ stream: stream('{broken') })
    const cause = new SyntaxError('synchronous parse fixture')
    const parse = vi.spyOn(JSON, 'parse').mockImplementation(() => {
      throw cause
    })
    const error = await read().catch((e) => e)
    parse.mockRestore()
    expect(error).toBeInstanceOf(RemoteCorruptError)
    expect(error.cause).toBe(cause)
  })

  it.each([
    'get-sync',
    'get-async',
    'text-sync',
    'text-async',
    'native-body',
    'get-uncoded',
    'text-uncoded',
  ])('%s preserves transport identity even for SyntaxError', async (mode) => {
    const error = new SyntaxError('transport fixture')
    if (!mode.endsWith('uncoded')) error.code = 'ECONNRESET'
    if (mode === 'get-sync' || mode === 'get-uncoded')
      io.get.mockImplementation(() => {
        throw error
      })
    else if (mode === 'get-async') io.get.mockRejectedValue(error)
    else if (mode === 'native-body')
      io.get.mockResolvedValue({
        stream: new ReadableStream({
          start(c) {
            c.error(error)
          },
        }),
      })
    else {
      io.get.mockResolvedValue({ stream: stream('valid') })
      vi.stubGlobal(
        'Response',
        class {
          text() {
            if (mode === 'text-sync' || mode === 'text-uncoded') throw error
            return Promise.reject(error)
          }
        }
      )
    }
    await expect(read()).rejects.toBe(error)
    expect(io.ledger).toHaveBeenCalledTimes(1)
    expect(io.ledger).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'fetch-failed', error })
    )
  })

  it.each([null, {}, { stream: null }])(
    'missing stream %s stays null without corrupt ledger',
    async (result) => {
      io.get.mockResolvedValue(result)
      expect(await read()).toBeNull()
      expect(io.ledger).not.toHaveBeenCalled()
    }
  )
  it('BlobNotFound stays miss with blob-not-found ledger', async () => {
    const error = Object.assign(new Error('fixture'), { name: 'BlobNotFoundError' })
    io.get.mockRejectedValue(error)
    expect(await read()).toBeNull()
    expect(io.ledger).toHaveBeenCalledTimes(1)
    expect(io.ledger).toHaveBeenCalledWith(expect.objectContaining({ reason: 'blob-not-found' }))
  })
  it('empty list and valid checkpoint with no matching stock stay miss', async () => {
    io.list.mockResolvedValueOnce({ blobs: [] })
    expect(await read()).toBeNull()
    expect(io.get).not.toHaveBeenCalled()
    io.get.mockResolvedValue({ stream: stream('{"storage":{}}') })
    expect(await read()).toBeNull()
    expect(io.ledger).not.toHaveBeenCalled()
  })
  it('valid checkpoint keeps its source date and record', async () => {
    io.get.mockResolvedValue({ stream: stream(JSON.stringify(checkpoint)) })
    expect(await read()).toMatchObject({
      code: '2308',
      snapshotDate: '2026-04-01',
      snapshotPath: key,
      exportedAt: checkpoint.exportedAt,
      updatedAt: checkpoint.exportedAt,
      fundamentals: { secret: 'PRIVATE_RESEARCH' },
    })
    expect(io.ledger).not.toHaveBeenCalled()
  })
})

function upstream(payload) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => payload,
      text: async () => JSON.stringify(payload),
    }))
  )
}
async function request() {
  vi.resetModules()
  const { default: handler } = await import('../../api/finmind.js')
  const res = {
    statusCode: 200,
    payload: null,
    setHeader() {},
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.payload = payload
      return this
    },
  }
  await handler(
    { method: 'GET', query: { dataset: 'revenue', code: '2308', start_date: '2026-01-01' } },
    res
  )
  return res
}
const primaryCases = [
  ['contract', { status: 200, msg: 'success', data: {} }, 500, 'upstream-schema-error'],
  ['quota', { status: 402, msg: 'Requests reach the upper limit.' }, 200, 'quota-exceeded'],
  ['transient', { status: 503, msg: 'unavailable' }, 200, 'api-timeout'],
]
describe('E real finmind handler ignores private fallback state', () => {
  it.each(primaryCases)(
    '%s keeps bad bytes/null, miss and IO private, with no private read',
    async (_label, payload, status, reason) => {
      for (const kind of ['bad', 'null', 'miss', 'io']) {
        upstream(payload)
        io.get.mockReset()
        io.ledger.mockClear()
        if (kind === 'miss') io.get.mockResolvedValue(null)
        else if (kind === 'io')
          io.get.mockRejectedValue(
            Object.assign(new Error('SECRET transport'), { code: 'ECONNRESET' })
          )
        else io.get.mockResolvedValue({ stream: stream(kind === 'bad' ? '{"SECRET":' : 'null') })
        const res = await request()
        expect(res.statusCode).toBe(status)
        const meta = status === 500 ? res.payload : res.payload.degradedMeta
        expect(meta).not.toHaveProperty('fallbackFailure')
        expect(io.list).not.toHaveBeenCalled()
        expect(io.get).not.toHaveBeenCalled()
        if (status === 200) {
          expect(res.payload).toMatchObject({
            degraded: true,
            source: 'finmind-degraded',
            data: [],
            degradedMeta: { reason, hasFallbackSnapshot: false },
          })
        }
        expect(JSON.stringify(res.payload)).not.toContain('SECRET')
        const ledger = io.ledger.mock.calls.filter(
          ([e]) => e.context === 'finmind-snapshot-fallback.readBlobJson'
        )
        expect(ledger).toHaveLength(0)
      }
    },
    30000
  )

  it.each(primaryCases)(
    '%s with valid checkpoint is independent of private data',
    async (_label, payload, status) => {
      upstream(payload)
      io.get.mockResolvedValue({ stream: stream(JSON.stringify(checkpoint)) })
      const res = await request()
      expect(res.statusCode).toBe(status)
      expect(io.list).not.toHaveBeenCalled()
      expect(io.get).not.toHaveBeenCalled()
      if (status === 200) expect(res.payload.fallbackSnapshot).toBeNull()
      else expect(res.payload).toEqual({ source: 'finmind', error: expect.any(String) })
      expect(JSON.stringify(res.payload)).not.toContain('PRIVATE_RESEARCH')
    },
    30000
  )

  it('successful primary never reads a corrupt snapshot', async () => {
    upstream({ status: 200, msg: 'success', data: [] })
    io.get.mockRejectedValue(new Error('must never be read'))
    const res = await request()
    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({ success: true, source: 'finmind' })
    expect(res.payload).not.toHaveProperty('degraded')
    expect(io.list).not.toHaveBeenCalled()
    expect(io.get).not.toHaveBeenCalled()
  })
})
