// @vitest-environment node
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Only backend IO is replaced. No parser, domain, guard, walkback or auth mocks.
const backend = vi.hoisted(() => ({
  objects: new Map(),
  failures: new Map(),
  items: [],
  reads: [],
  writes: [],
  lists: [],
}))
vi.mock('../../api/_lib/gcs-storage.js', async (importActual) => {
  const actual = await importActual()
  const read = async (bucket, key, ...options) => {
    backend.reads.push({ bucket, key, options })
    if (backend.failures.has(key)) throw backend.failures.get(key)
    const object = backend.objects.get(key)
    return object ? { body: Buffer.from(object.raw), generation: object.generation } : null
  }
  return {
    ...actual,
    gcsRead: read,
    gcsReadWithVersion: read,
    gcsListPrefix: async (bucket, prefix) => {
      backend.lists.push({ bucket, prefix })
      return { items: backend.items, cursor: null }
    },
    gcsWrite: async (...args) => {
      backend.writes.push({ kind: 'plain', args })
    },
    gcsWriteIfGeneration: async (bucket, key, body, generation) => {
      backend.writes.push({ kind: 'cas', bucket, key, generation })
      const current = backend.objects.get(key)
      if (Number(current?.generation || 0) !== Number(generation)) {
        throw Object.assign(new Error('fixture precondition failed'), {
          code: 'PRECONDITION_FAILED',
        })
      }
      const next = String(Number(current?.generation || 0) + 1)
      backend.objects.set(key, { raw: String(body), generation: next })
      return { generation: next }
    },
    gcsDeleteMany: async () => {
      throw new Error('unexpected delete')
    },
  }
})
vi.mock('../../api/_lib/vercel-blob-store.js', async (importActual) => ({
  ...(await importActual()),
  blobGet: async (key) => {
    backend.reads.push({ bucket: 'vercel', key })
    const object = backend.objects.get(key)
    return object ? { stream: new Response(object.raw).body } : null
  },
  blobPut: async (...args) => {
    backend.writes.push({ kind: 'vercel', args })
  },
  blobList: async () => {
    throw new Error('unexpected Vercel list')
  },
  blobDel: async () => {
    throw new Error('unexpected Vercel delete')
  },
}))

// Fixed synthetic fixture dates: 2026-10-09(Fri) → 2026-10-08(Thu).
const TODAY = '2026-10-09'
const DAY = '2026-10-08'
const EARLIER = '2026-10-07'
const NOW = '2026-10-09T04:00:00.000Z'
const INDEX = 'analysis-history-index.json'
const REPORT = { id: 1, date: '2026/10/08', time: '14:30', aiInsight: 'fixture history' }
const HISTORY = [REPORT]
const CACHED_INDEX = { reports: HISTORY, syncedAt: '2026-10-01T00:00:00.000Z' }
const INCOMING = {
  schemaVersion: 1,
  date: TODAY,
  basis: 'total-return',
  inputBasis: 'adjusted',
  close: 101,
  prevClose: 100,
  returnPct: 1,
  fetchedAt: NOW,
}
const IDENTITY = {
  releaseSha: 'a'.repeat(40),
  calendarFingerprint: {
    schemaVersion: 1,
    algorithm: 'sha256-path-prefixed',
    files: ['src/lib/datetime.js', 'src/lib/market.js', 'src/lib/twse-holidays.js'],
    digest: 'b'.repeat(64),
    coveredThrough: '2026-12-31',
  },
}
let root,
  brain,
  close,
  historyHelper,
  historyStore,
  closeStore,
  benchmarkStore,
  writer,
  errors,
  logs
function snapshot(date = DAY) {
  return {
    date,
    asOf: `${date}T06:00:00.000Z`,
    basis: 'shioaji-raw',
    prices: { 2330: { close: 100, previousClose: 99, ts: `${date}T05:30:00Z`, exchange: 'TSE' } },
    meta: {
      source: 'fixture',
      sourceUniverse: 'fixture',
      collector: 'fixture',
      collectedAt: `${date}T06:00:00Z`,
      universeCount: 1,
      priceCount: 1,
      errorCount: 0,
      readOnly: { SHIOAJI_READONLY: '1', SHIOAJI_ALLOW_ORDER: '0' },
    },
  }
}
function remote(key, raw, generation = '9') {
  backend.objects.set(key, { raw, generation })
}
async function local(store, key, raw, updatedAt = '2026-10-02T00:00:00.000Z') {
  const file = store.resolveDescriptor(key).localFilePath
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, raw)
  await writeFile(`${file}.gcsmeta`, JSON.stringify({ updatedAt, remoteGeneration: '3' }))
  return file
}
async function invoke(handler, query = {}) {
  const res = {
    code: null,
    body: null,
    headers: {},
    setHeader(name, value) {
      this.headers[name] = value
    },
    status(code) {
      this.code = code
      return this
    },
    json(body) {
      this.body = body
      return this
    },
  }
  await handler({ method: 'GET', query, headers: { host: 'localhost' } }, res)
  return res
}
function typed(error, key, raw) {
  expect(error).toBeInstanceOf(errors.RemoteCorruptError)
  expect(error).toMatchObject({ code: 'REMOTE_CORRUPT', backend: 'gcs', key })
  if (raw === 'null') expect(error.cause.code).toBe('STORED_NULL_PAYLOAD')
  else expect(error.cause).toBeInstanceOf(SyntaxError)
}
function noWrite(receipt, reason) {
  expect(receipt).toMatchObject({
    status: 'degraded',
    reason,
    wrote: false,
    keyWritten: false,
    preserved: false,
  })
  expect(backend.writes).toEqual([])
}
beforeEach(async () => {
  vi.resetModules()
  root = await mkdtemp(path.join(os.tmpdir(), 'hybrid-consumers-'))
  for (const [key, value] of Object.entries({
    NODE_ENV: 'test',
    APP_ENV: 'development',
    VERCEL_ENV: 'development',
    VERCEL: '',
    BRIDGE_INTERNAL_TOKEN: '',
    BRIDGE_AUTH_TOKEN: '',
    CRON_SECRET: '',
    BLOB_READ_WRITE_TOKEN: 'fixture',
    PRIVATE_BLOB_READ_WRITE_TOKEN: 'fixture',
    GCS_BUCKET_PRIVATE: 'fixture-private',
    STORAGE_LOCAL_DATA_DIR: root,
    CLOSE_PRICE_DATA_DIR: path.join(root, 'close'),
    BENCHMARK_SNAPSHOTS_DATA_DIR: path.join(root, 'benchmark'),
    STORAGE_GCS_BREAKER_THRESHOLD: '2',
    STORAGE_GCS_BREAKER_COOLDOWN_MS: '30000',
  }))
    vi.stubEnv(key, value)
  for (const prefix of ['ANALYSIS_HISTORY', 'CLOSE_PRICE', 'BENCHMARK_SNAPSHOTS']) {
    vi.stubEnv(`STORAGE_PRIMARY_${prefix}`, 'gcs')
    vi.stubEnv(`STORAGE_SHADOW_READ_${prefix}`, 'false')
    vi.stubEnv(`STORAGE_SHADOW_WRITE_${prefix}`, 'false')
  }
  backend.objects.clear()
  backend.failures.clear()
  backend.items = []
  backend.reads = []
  backend.writes = []
  backend.lists = []
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(NOW))
  logs = {
    error: vi.spyOn(console, 'error').mockImplementation(() => {}),
    warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
  }
  ;({ default: brain } = await import('../../api/brain.js'))
  ;({ default: close } = await import('../../api/close-price.js'))
  historyHelper = await import('../../api/_lib/analysis-history.js')
  ;({ analysisHistoryStore: historyStore } =
    await import('../../api/_lib/analysis-history-store.js'))
  ;({ closePriceStore: closeStore } = await import('../../api/_lib/close-price-store.js'))
  ;({ benchmarkSnapshotStore: benchmarkStore } =
    await import('../../api/_lib/benchmark-snapshot-store.js'))
  ;({ writeBenchmarkSnapshotCas: writer } =
    await import('../../api/_lib/benchmark-price-return-writer.js'))
  errors = await import('../../api/_lib/store-read-errors.js')
  ;(await import('../../api/_lib/hybrid-store.js')).__resetGcsBreakerForTest()
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

describe('hybrid-corrupt-route-matrix', () => {
  it.each(['{', 'null'])(
    'GCS index %s distinguishes malformed lastKnown from unavailable null',
    async (raw) => {
      const file = await local(historyStore, INDEX, JSON.stringify(CACHED_INDEX))
      const before = await Promise.all([readFile(file), readFile(`${file}.gcsmeta`)])
      remote(INDEX, raw)
      const res = await invoke(brain, { action: 'history' })
      if (raw === 'null') {
        expect(res.code).toBe(503)
        expect(res.body).toMatchObject({
          error: 'storage-unavailable',
          storage: { degradedReason: 'remote-corrupt', writable: false, lastKnown: false },
        })
        expect(res.body).not.toHaveProperty('history')
      } else {
        expect(res.code).toBe(200)
        expect(res.body.history).toEqual(HISTORY)
        expect(res.body.storage).toMatchObject({
          degraded: true,
          degradedReason: 'remote-corrupt',
          writable: false,
          lastKnown: true,
        })
      }
      expect(backend.reads.map((row) => row.key)).toEqual([INDEX])
      typed(logs.error.mock.calls[0][1].error, INDEX, raw)
      expect(await Promise.all([readFile(file), readFile(`${file}.gcsmeta`)])).toEqual(before)
      expect(backend.writes).toEqual([])
    }
  )
  it.each(['{', 'null'])('stale GCS index plus record %s preserves index history', async (raw) => {
    remote(INDEX, JSON.stringify(CACHED_INDEX))
    const recordKey = historyHelper.getAnalysisHistoryKey(REPORT)
    remote(recordKey, raw)
    backend.items = [{ key: recordKey, uploadedAt: NOW }]
    const res = await invoke(brain, { action: 'history' })
    expect(res.code).toBe(200)
    expect(res.body.history).toEqual(HISTORY)
    expect(res.body.storage).toMatchObject({
      source: 'analysis-history-record',
      degradedReason: 'remote-corrupt',
      writable: false,
      lastKnown: true,
    })
    expect(backend.reads.map((row) => row.key)).toEqual([INDEX, recordKey])
    expect(backend.lists).toEqual([{ bucket: 'fixture-private', prefix: 'analysis-history/' }])
    expect(backend.writes).toEqual([])
  })
  it.each(['{', 'null'])(
    'Vercel index %s stays unavailable despite usable local history',
    async (raw) => {
      vi.stubEnv('STORAGE_PRIMARY_ANALYSIS_HISTORY', 'vercel')
      await local(historyStore, INDEX, JSON.stringify(CACHED_INDEX))
      remote(INDEX, raw)
      expect(await historyHelper.readRecentAnalysisHistoryWithMeta()).toMatchObject({
        history: null,
        storage: { degradedReason: 'remote-corrupt', lastKnown: false },
      })
      backend.reads = []
      const res = await invoke(brain, { action: 'history' })
      expect(res.code).toBe(503)
      expect(res.body).toMatchObject({
        error: 'storage-unavailable',
        storage: { degradedReason: 'remote-corrupt', writable: false, lastKnown: false },
      })
      expect(res.body).not.toHaveProperty('history')
      expect(backend.reads).toEqual([{ bucket: 'vercel', key: INDEX }])
      expect(backend.writes).toEqual([])
    }
  )
  it('GCS corrupt index with no usable index is 503, never a successful empty history', async () => {
    remote(INDEX, '{')
    expect(await historyHelper.readRecentAnalysisHistoryWithMeta()).toMatchObject({ history: null })
    const res = await invoke(brain, { action: 'history' })
    expect(res.code).toBe(503)
    expect(res.body).toMatchObject({ error: 'storage-unavailable', storage: { lastKnown: false } })
    expect(res.body).not.toHaveProperty('history')
    expect(backend.lists).toEqual([])
  })
})

describe('hybrid-last-known-date', () => {
  it.each(['{', 'null'])(
    'remote %s preserves sidecar bytes and distinguishes lastKnown from unavailable',
    async (raw) => {
      const key = `close-price/${DAY}.json`
      remote(key, raw)
      const file = await local(closeStore, key, JSON.stringify(snapshot()))
      const before = await readFile(file)
      for (const updatedAt of ['2026-10-02T00:00:00.000Z', '2026-10-03T00:00:00.000Z']) {
        await writeFile(`${file}.gcsmeta`, JSON.stringify({ updatedAt, remoteGeneration: '3' }))
        backend.reads = []
        const res = await invoke(close)
        if (raw === 'null') {
          expect(res.code).toBe(503)
          expect(res.body).toMatchObject({ status: 'read-error', errorCode: 'SNAPSHOT_READ_ERROR' })
          expect(res.body).not.toHaveProperty('prices')
          expect(res.headers['Cache-Control']).toBe('no-store, max-age=0')
        } else {
          expect(res.code).toBe(200)
          expect(res.body).toMatchObject({
            asOf: DAY,
            serverToday: TODAY,
            isFallback: true,
            prices: { 2330: { close: 100, previousClose: 99 } },
            storage: {
              degraded: true,
              degradedReason: 'remote-corrupt',
              writable: false,
              lastKnown: true,
              cacheUpdatedAt: updatedAt,
            },
          })
          expect(res.headers).toMatchObject({
            'x-close-price-as-of': DAY,
            'x-close-price-fallback': '1',
            'x-close-price-degraded': '1',
            'Cache-Control': 'no-store, max-age=0',
          })
        }
        expect(backend.reads.map((row) => row.key)).toEqual([`close-price/${TODAY}.json`, key])
        expect(await readFile(file)).toEqual(before)
        expect(JSON.parse(await readFile(`${file}.gcsmeta`, 'utf8')).updatedAt).toBe(updatedAt)
      }
      expect(backend.writes).toEqual([])
    }
  )
  // Existing READ schema / key-date policy protection; not a new parser fix tooth.
  it.each(['date', 'asOf', 'wrong-key'])(
    'invalid local %s stops at 500, never skips to older success',
    async (invalid) => {
      const payload = snapshot()
      if (invalid === 'wrong-key') payload.date = EARLIER
      else delete payload[invalid]
      remote(`close-price/${DAY}.json`, '{')
      remote(`close-price/${EARLIER}.json`, JSON.stringify(snapshot(EARLIER)))
      await local(closeStore, `close-price/${DAY}.json`, JSON.stringify(payload))
      const res = await invoke(close)
      expect(res.code).toBe(500)
      expect(res.body).toMatchObject({
        status: 'invalid-snapshot',
        errorCode: 'INVALID_CLOSE_PRICE_SNAPSHOT',
        retryable: false,
      })
      expect(res.body).not.toHaveProperty('prices')
      expect(backend.reads.map((row) => row.key)).toEqual([
        `close-price/${TODAY}.json`,
        `close-price/${DAY}.json`,
      ])
    }
  )
})

describe('hybrid-no-usable-local', () => {
  it.each(
    ['{', 'null'].flatMap((raw) =>
      ['absent', 'null', 'bad-json'].map((localKind) => [raw, localKind])
    )
  )(
    'remote %s plus local %s stops at 503 with actual guard/log evidence',
    async (raw, localKind) => {
      const key = `close-price/${DAY}.json`
      remote(key, raw)
      remote(`close-price/${EARLIER}.json`, JSON.stringify(snapshot(EARLIER)))
      if (localKind !== 'absent') await local(closeStore, key, localKind === 'null' ? 'null' : '{')
      const res = await invoke(close)
      expect(res.code).toBe(503)
      expect(res.body).toEqual({
        status: 'read-error',
        errorCode: 'SNAPSHOT_READ_ERROR',
        retryable: true,
        message: 'Close price data is temporarily unavailable.',
      })
      expect(res.body).not.toHaveProperty('prices')
      expect(res.body).not.toHaveProperty('storage')
      expect(backend.reads.map((row) => row.key)).toEqual([`close-price/${TODAY}.json`, key])
      const corruption = logs.error.mock.calls.find(([message]) =>
        message.startsWith('[hybrid-store]')
      )[1]
      typed(corruption.error, key, raw)
      const packet = logs.error.mock.calls.find(([message]) =>
        message.startsWith('[close-price] snapshot')
      )[1]
      expect(packet).toMatchObject({
        failedDate: DAY,
        scannedDates: [TODAY, DAY],
        errorCode: 'SNAPSHOT_READ_ERROR',
        cause: {
          code: 'CLOSE_PRICE_DEGRADED_WITHOUT_LOCAL',
          storageMeta: {
            degraded: true,
            writable: false,
            degradedReason:
              raw !== 'null' && localKind !== 'absent'
                ? 'remote-corrupt+local-corrupt'
                : 'remote-corrupt',
          },
        },
      })
      if (raw !== 'null' && localKind !== 'absent')
        expect(
          logs.warn.mock.calls.some(
            ([message, error]) =>
              message.includes('local degraded fallback failed') &&
              error.code === 'LOCAL_CORRUPT' &&
              (localKind === 'bad-json'
                ? error.cause instanceof SyntaxError
                : error.cause.code === 'STORED_NULL_PAYLOAD')
          )
        ).toBe(true)
      if (raw === 'null')
        expect(
          logs.warn.mock.calls.some(([message]) =>
            message.includes('local degraded fallback failed')
          )
        ).toBe(false)
      expect(backend.writes).toEqual([])
    }
  )
  it('clean GCS 404 never resurrects same-key local; different earlier key resolves', async () => {
    await local(closeStore, `close-price/${DAY}.json`, JSON.stringify(snapshot()))
    remote(`close-price/${EARLIER}.json`, JSON.stringify(snapshot(EARLIER)))
    const res = await invoke(close)
    expect(res.code).toBe(200)
    expect(res.body).toMatchObject({
      asOf: EARLIER,
      isFallback: true,
      storage: { degraded: false, lastKnown: false, source: 'remote', writable: true },
    })
    expect(res.headers).toMatchObject({
      'x-close-price-as-of': EARLIER,
      'Cache-Control': 'public, max-age=60, s-maxage=60',
    })
    expect(backend.reads.map((row) => row.key)).toEqual([
      `close-price/${TODAY}.json`,
      `close-price/${DAY}.json`,
      `close-price/${EARLIER}.json`,
    ])
    expect(backend.writes).toEqual([])
  })
})

describe('hybrid-cas-authority', () => {
  it.each(['{', 'null'])(
    'typed remote %s ends writer read_failed without any write',
    async (raw) => {
      const key = `snapshot/benchmark/${TODAY}.json`
      const file = await local(benchmarkStore, key, JSON.stringify(INCOMING))
      remote(key, raw)
      typed(await benchmarkStore.readWithVersion(key).catch((error) => error), key, raw)
      const write = vi.spyOn(benchmarkStore, 'writeIfVersion') // call-through observation only
      const res = await writer({ incoming: INCOMING, identity: IDENTITY })
      noWrite(res, 'read_failed')
      expect(write).not.toHaveBeenCalled()
      expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(INCOMING)
    }
  )
  // Existing writer/token authority policy protection; token comes from the real breaker.
  it('real breaker local token stops writer and is rejected by store GCS CAS', async () => {
    const key = `snapshot/benchmark/${TODAY}.json`
    const file = await local(benchmarkStore, key, JSON.stringify(INCOMING))
    const before = await readFile(file)
    const failure = Object.assign(new Error('fixture transient'), { code: 503 })
    backend.failures.set(key, failure)
    for (let i = 0; i < 2; i++)
      await benchmarkStore.readWithVersion(key).catch((error) => expect(error).toBe(failure))
    const read = await benchmarkStore.readWithVersion(key)
    expect(read.payload).toEqual(INCOMING)
    expect(read.versionToken).toMatch(/^local:/)
    expect(backend.reads).toHaveLength(2)
    const write = vi.spyOn(benchmarkStore, 'writeIfVersion')
    noWrite(await writer({ incoming: INCOMING, identity: IDENTITY }), 'non_gcs_token')
    expect(write).not.toHaveBeenCalled()
    await expect(
      benchmarkStore.writeIfVersion(key, INCOMING, read.versionToken)
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
    expect(backend.writes).toEqual([])
    expect(await readFile(file)).toEqual(before)
  })
  it.each(['existing', 'miss'])(
    'valid %s uses generation CAS and persists merged bytes/version',
    async (kind) => {
      const key = `snapshot/benchmark/${TODAY}.json`
      if (kind === 'existing') remote(key, JSON.stringify(INCOMING))
      const read = await benchmarkStore.readWithVersion(key)
      expect(read?.versionToken ?? null).toBe(kind === 'existing' ? '9' : null)
      const receipt = await writer({
        incoming: INCOMING,
        identity: IDENTITY,
        laneReason: 'raw_not_ready',
      })
      expect(receipt.keyWritten).toBe(true)
      expect(backend.writes).toEqual([
        { kind: 'cas', bucket: 'fixture-private', key, generation: kind === 'existing' ? 9 : 0 },
      ])
      expect(JSON.parse(backend.objects.get(key).raw)).toEqual(receipt.payload)
      expect(backend.objects.get(key).generation).toBe(kind === 'existing' ? '10' : '1')
      expect(
        JSON.parse(await readFile(benchmarkStore.resolveDescriptor(key).localFilePath, 'utf8'))
      ).toEqual(receipt.payload)
      const before = { ...backend.objects.get(key) }
      await expect(benchmarkStore.writeIfVersion(key, INCOMING, '999')).rejects.toMatchObject({
        code: 'VERSION_CONFLICT',
      })
      expect(backend.objects.get(key)).toEqual(before)
    }
  )
})
