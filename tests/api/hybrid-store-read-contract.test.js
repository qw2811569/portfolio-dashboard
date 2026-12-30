// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetGcsBreakerForTest, createHybridStore } from '../../api/_lib/hybrid-store.js'
import { RemoteCorruptError } from '../../api/_lib/store-read-errors.js'

const lanes = [
  ['public', 'read'],
  ['public', 'readWithMeta'],
  ['public', 'readWithVersion'],
  ['private', 'read'],
  ['private', 'readWithMeta'],
  ['private', 'readWithVersion'],
  ['gcs-plain', 'read'],
  ['gcs-version', 'readWithMeta'],
  ['gcs-version', 'readWithVersion'],
]
let root
const originalEnv = { ...process.env }
const backends = new WeakMap()
const logger = () => ({ warn: vi.fn(), error: vi.fn() })
function store(lane, overrides = {}) {
  const target = createHybridStore({
    keyspaceId: 'test.c1',
    loggerPrefix: 'test.c1',
    authoritySource: 'remote',
    resolveStoragePolicy: () => ({
      primary: lane.startsWith('gcs') ? 'gcs' : 'vercel',
      shadowRead: false,
      shadowWrite: false,
    }),
    localPath: (key) => path.join(root, key),
    localRootPath: root,
    vercelKey: (key) => key,
    gcsKey: (key) => key,
    bucketClass: lane === 'public' ? 'public' : 'private',
    getVercelToken: () => 'fixture',
    ...overrides,
  })
  backends.set(target, lane.startsWith('gcs') ? 'gcs' : 'vercel')
  return target
}
function io(raw, extra = {}) {
  const result = raw === undefined ? null : { body: Buffer.from(raw), generation: '9' }
  return {
    logger: logger(),
    listImpl: vi.fn(async () => ({
      blobs: raw === undefined ? [] : [{ pathname: 'row.json', url: 'https://fixture/row.json' }],
    })),
    fetchImpl: vi.fn(async () => new Response(raw)),
    getImpl: vi.fn(async () => (raw === undefined ? null : { stream: new Response(raw).body })),
    gcsReadImpl: vi.fn(async () => result),
    gcsReadWithVersionImpl: vi.fn(async () => result),
    ...extra,
  }
}
function payload(result, method) {
  return method === 'read' || result === null ? result : result?.payload
}
async function assertCorrupt(target, method, options, causeCode, key = 'row.json') {
  if (
    method === 'readWithMeta' &&
    (backends.get(target) === 'gcs' || causeCode === 'STORED_NULL_PAYLOAD')
  ) {
    const result = await target[method](key, options)
    expect(result.meta).toMatchObject({
      degraded: true,
      degradedReason: 'remote-corrupt',
      writable: false,
    })
    if (causeCode === 'STORED_NULL_PAYLOAD') {
      expect(result.payload).toBeNull()
      expect(result.meta.source).toBe('remote-unavailable')
    }
    const packet = options.logger.error.mock.calls[0][1]
    if (backends.get(target) === 'gcs') expect(packet.reason).toBe('remote-corrupt')
    expect(packet.error).toBeInstanceOf(RemoteCorruptError)
    expect(packet.error).toMatchObject({
      code: 'REMOTE_CORRUPT',
      backend: backends.get(target),
      key,
    })
    if (causeCode) expect(packet.error.cause.code).toBe(causeCode)
    else expect(packet.error.cause).toBeInstanceOf(SyntaxError)
    return packet.error
  }
  const error = await target[method](key, options).catch((error) => error)
  expect(error).toBeInstanceOf(RemoteCorruptError)
  expect(error).toMatchObject({
    code: 'REMOTE_CORRUPT',
    backend: backends.get(target),
    key,
  })
  if (causeCode) expect(error.cause.code).toBe(causeCode)
  else expect(error.cause).toBeInstanceOf(SyntaxError)
  return error
}
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'hybrid-c1-'))
  process.env.GCS_BUCKET_PRIVATE = 'fixture-private'
  process.env.GCS_BUCKET_PUBLIC = 'fixture-public'
  process.env.STORAGE_GCS_BREAKER_THRESHOLD = '2'
  __resetGcsBreakerForTest()
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
  for (const key of ['GCS_BUCKET_PRIVATE', 'GCS_BUCKET_PUBLIC', 'STORAGE_GCS_BREAKER_THRESHOLD']) {
    if (originalEnv[key] === undefined) delete process.env[key]
    else process.env[key] = originalEnv[key]
  }
  __resetGcsBreakerForTest()
})

describe.each(lanes)('hybrid-native/%s/%s', (lane, method) => {
  it.each(['{', 'null'])('typed content %s never promotes local or sidecar', async (raw) => {
    const target = store(lane)
    const file = path.join(root, 'row.json')
    const sidecar = `${file}.gcsmeta`
    await writeFile(file, '{"stale":true}')
    await writeFile(sidecar, '{"updatedAt":"2026-10-01T00:00:00Z","remoteGeneration":"3"}')
    const before = await Promise.all([readFile(file), readFile(sidecar)])
    await assertCorrupt(target, method, io(raw), raw === 'null' ? 'STORED_NULL_PAYLOAD' : null)
    expect(await Promise.all([readFile(file), readFile(sidecar)])).toEqual(before)
  })
  it('clean miss and valid generation retain existing behavior', async () => {
    const target = store(lane)
    expect(payload(await target[method]('row.json', io(undefined)), method)).toBeNull()
    const result = await target[method]('row.json', io('{"ok":true}'))
    expect(payload(result, method)).toEqual({ ok: true })
    if (lane === 'gcs-version' && method === 'readWithVersion')
      expect(result.versionToken).toBe('9')
  })
  it('hybrid-null/custom-reject-typeerror uses this instance write grammar', async () => {
    const target = store(lane, {
      assertPayload: () => {
        throw new TypeError('explicit reject')
      },
    })
    await assertCorrupt(target, method, io('null'), 'STORED_NULL_PAYLOAD')
  })
  it('hybrid-null rejects stored null even when custom validator accepts it', async () => {
    const validate = vi.fn()
    const target = store(lane, { assertPayload: validate })
    await assertCorrupt(target, method, io('null'), 'STORED_NULL_PAYLOAD')
    expect(validate).not.toHaveBeenCalled()
  })
})

describe.each(lanes.filter(([lane]) => lane.startsWith('gcs')))(
  'hybrid-key/%s/%s',
  (lane, method) => {
    it.each(['{', 'null'])('reports logical key for content %s', async (raw) => {
      const logicalKey = 'row.json'
      const gcsKey = `chips-snapshot/${logicalKey}`
      const target = store(lane, { gcsKey: (key) => `chips-snapshot/${key}` })
      const options = io(raw)
      const error = await assertCorrupt(
        target,
        method,
        options,
        raw === 'null' ? 'STORED_NULL_PAYLOAD' : null
      )
      expect(error.key).toBe(logicalKey)
      expect(error.key).not.toBe(gcsKey)
      const read = lane === 'gcs-plain' ? options.gcsReadImpl : options.gcsReadWithVersionImpl
      expect(read).toHaveBeenCalledExactlyOnceWith('fixture-private', gcsKey)
    })
  }
)

describe.each(lanes)('hybrid-null/accept.json/%s/%s', (lane, method) => {
  it('descriptor-aware validator cannot resurrect stale local data', async () => {
    const validate = vi.fn((value, descriptor) => {
      if (value === null && descriptor.key !== 'accept.json') throw new TypeError('reject null')
    })
    const target = store(lane, { assertPayload: validate })
    // Reuse R1's counterexample: the real descriptor explicitly accepts null.
    validate(null, target.resolveDescriptor('accept.json'))
    validate.mockClear()
    const file = path.join(root, 'accept.json')
    await writeFile(file, '{"stale":true}')
    await writeFile(`${file}.gcsmeta`, '{"remoteGeneration":"3"}')
    const before = await Promise.all([readFile(file), readFile(`${file}.gcsmeta`)])
    const options = io('null', {
      listImpl: vi.fn(async () => ({
        blobs: [{ pathname: 'accept.json', url: 'https://fixture/accept.json' }],
      })),
    })
    await assertCorrupt(target, method, options, 'STORED_NULL_PAYLOAD', 'accept.json')
    expect(validate).not.toHaveBeenCalled()
    expect(await Promise.all([readFile(file), readFile(`${file}.gcsmeta`)])).toEqual(before)
  })
})
it('hybrid-null/non-null-read-no-new-schema', async () => {
  const validate = vi.fn(() => {
    throw new Error('write-only schema')
  })
  await expect(
    store('gcs-plain', { assertPayload: validate }).read('row.json', io('42'))
  ).resolves.toBe(42)
  expect(validate).not.toHaveBeenCalled()
})
describe.each(['local', 'vercel', 'gcs'])('hybrid-null/write/%s', (primary) => {
  it.each(['write', 'writeIfVersion'])(
    '%s rejects null before local, remote or CAS IO',
    async (method) => {
      const validate = vi.fn((value, descriptor) => {
        if (value === null && descriptor.key !== 'accept.json') throw new TypeError('reject null')
      })
      const policy = vi.fn(() => ({ primary, shadowRead: true, shadowWrite: true }))
      const target = store('private', { assertPayload: validate, resolveStoragePolicy: policy })
      const file = path.join(root, 'accept.json')
      const files = [file, `${file}.gcsmeta`, `${file}.tombstone`]
      await Promise.all(files.map((name) => writeFile(name, '{"stale":true}')))
      const before = await Promise.all(files.map((name) => readFile(name)))
      const options = io('{}', {
        putImpl: vi.fn(),
        gcsWriteImpl: vi.fn(),
        gcsWriteIfGenerationImpl: vi.fn(),
      })
      const operation =
        method === 'write'
          ? target.write('accept.json', null, options)
          : target.writeIfVersion('accept.json', null, 'local:fixture', options)
      await expect(operation).rejects.toMatchObject({
        name: 'InvalidPayload',
        code: 'INVALID_PAYLOAD',
      })
      expect(validate).not.toHaveBeenCalled()
      expect(policy).not.toHaveBeenCalled()
      for (const callback of Object.values(options).filter((value) => typeof value === 'function'))
        expect(callback).not.toHaveBeenCalled()
      expect(await Promise.all(files.map((name) => readFile(name)))).toEqual(before)
    }
  )
})

describe.each(['read', 'readWithMeta', 'readWithVersion'])('hybrid-null/local/%s', (method) => {
  it.each(['local-authority', 'remote-miss', 'local-primary'])(
    '%s treats present null as unavailable',
    async (mode) => {
      const target = store('private', {
        authoritySource: mode === 'local-authority' ? 'local' : 'remote',
        ...(mode === 'local-primary' ? { resolveStoragePolicy: () => ({ primary: 'local' }) } : {}),
        assertPayload: () => {},
      })
      const file = path.join(root, 'row.json')
      await writeFile(file, 'null')
      const options = io(mode === 'remote-miss' ? undefined : '{"stale":true}')
      if (method === 'readWithMeta') {
        expect(await target[method]('row.json', options)).toMatchObject({
          payload: null,
          meta: {
            source: 'local-unavailable',
            degraded: true,
            degradedReason: 'local-corrupt',
            writable: false,
          },
        })
      } else {
        await expect(target[method]('row.json', options)).rejects.toMatchObject({
          code: 'LOCAL_CORRUPT',
          cause: { code: 'STORED_NULL_PAYLOAD' },
        })
      }
      if (mode !== 'remote-miss') {
        expect(options.getImpl).not.toHaveBeenCalled()
        expect(options.gcsReadImpl).not.toHaveBeenCalled()
      }
      expect(await readFile(file, 'utf8')).toBe('null')
    }
  )
})

it('hybrid-null/non-null writes retain descriptor-aware validation', async () => {
  const validate = vi.fn()
  const target = store('private', {
    assertPayload: validate,
    resolveStoragePolicy: () => ({ primary: 'local', shadowWrite: false }),
  })
  await target.write('accept.json', { ok: true })
  expect(validate).toHaveBeenCalledExactlyOnceWith(
    { ok: true },
    expect.objectContaining({ key: 'accept.json' })
  )
})

it.each(['0', 'false', '42', '"value"'])(
  'hybrid-null/non-null scalar %s retains read grammar',
  async (raw) => {
    expect(await store('gcs-plain').read('row.json', io(raw))).toEqual(JSON.parse(raw))
  }
)

it('hybrid-null/local null in GCS transport fallback reports compound corruption', async () => {
  await writeFile(path.join(root, 'row.json'), 'null')
  const options = io('{}', {
    gcsReadWithVersionImpl: async () => {
      throw Object.assign(new Error('down'), { code: 503 })
    },
  })
  expect(await store('gcs-version').readWithMeta('row.json', options)).toMatchObject({
    payload: null,
    meta: { degraded: true, degradedReason: 'transient+local-corrupt', writable: false },
  })
})

const failedStream = (error) =>
  new ReadableStream({
    start(controller) {
      controller.error(error)
    },
  })
const stages = [
  'public-list',
  'public-fetch',
  'public-stream',
  'public-http',
  'private-get',
  'private-stream',
  'gcs-plain-adapter',
  'gcs-version-adapter',
  'gcs-plain-decode',
  'gcs-version-decode',
]
it.each(stages)('hybrid-io/%s identity outside parser', async (stage) => {
  const error = stage.includes('decode')
    ? new TypeError('decode fixture')
    : new SyntaxError('protocol fixture')
  const fail = vi.fn(async () => {
    throw error
  })
  const lane = stage.startsWith('public')
    ? 'public'
    : stage.startsWith('private')
      ? 'private'
      : stage.startsWith('gcs-plain')
        ? 'gcs-plain'
        : 'gcs-version'
  const options = io('{}')
  if (stage === 'public-list') options.listImpl = fail
  if (stage === 'public-fetch') options.fetchImpl = fail
  if (stage === 'public-stream')
    options.fetchImpl = vi.fn(async () => new Response(failedStream(error)))
  if (stage === 'public-http')
    options.fetchImpl = vi.fn(async () => new Response('{}', { status: 503 }))
  if (stage === 'private-get') options.getImpl = fail
  if (stage === 'private-stream')
    options.getImpl = vi.fn(async () => ({ stream: failedStream(error) }))
  if (stage === 'gcs-plain-adapter') options.gcsReadImpl = fail
  if (stage === 'gcs-version-adapter') options.gcsReadWithVersionImpl = fail
  if (stage.includes('decode')) {
    const read = vi.fn(async () => ({
      body: {
        toString() {
          throw error
        },
      },
      generation: '9',
    }))
    if (lane === 'gcs-plain') options.gcsReadImpl = read
    else options.gcsReadWithVersionImpl = read
  }
  const result = store(lane)[lane === 'gcs-version' ? 'readWithVersion' : 'read'](
    'row.json',
    options
  )
  if (stage === 'public-http')
    await expect(result).rejects.toThrow('public Vercel read failed (503)')
  else await expect(result).rejects.toBe(error)
})
it('hybrid-io/private clean BlobNotFound stays miss', async () => {
  await expect(
    store('private').read(
      'row.json',
      io('{}', {
        getImpl: async () => {
          throw Object.assign(new Error('missing'), { name: 'BlobNotFoundError' })
        },
      })
    )
  ).resolves.toBeNull()
})

it.each([
  [new SyntaxError('protocol fixture'), 'remote-error'],
  [Object.assign(new SyntaxError('protocol fixture'), { code: 403 }), 'permission'],
  [Object.assign(new SyntaxError('protocol fixture'), { code: 'ECONNRESET' }), 'transient'],
])('hybrid-meta/protocol-syntax and transport controls %s', async (error, reason) => {
  const options = io('{}', {
    gcsReadWithVersionImpl: async () => {
      throw error
    },
  })
  const result = await store('gcs-version').readWithMeta('row.json', options)
  expect(result.meta.degradedReason).toBe(reason)
  expect(options.logger.error).not.toHaveBeenCalled()
})
it('hybrid-meta/corrupt-message-network-not-transient and outer-typed-corruption-log', async () => {
  const options = io('network timeout broken json')
  await assertCorrupt(store('gcs-version'), 'readWithMeta', options)
})
it.each([undefined, 'null', '{'])(
  'hybrid-meta/no-usable-local %s preserves degraded compound reason',
  async (local) => {
    if (local !== undefined) await writeFile(path.join(root, 'row.json'), local)
    const result = await store('gcs-version').readWithMeta('row.json', io('null'))
    expect(result.payload).toBeNull()
    expect(result.meta).toMatchObject({
      degraded: true,
      writable: false,
      source: 'remote-unavailable',
      degradedReason: 'remote-corrupt',
    })
  }
)
it('hybrid-meta/clean404 does not resurrect cached payload', async () => {
  await writeFile(path.join(root, 'row.json'), '{"cached":true}')
  expect(await store('gcs-version').readWithMeta('row.json', io(undefined))).toMatchObject({
    payload: null,
    meta: { source: 'remote-miss', degraded: false },
  })
})
it('hybrid-breaker/corrupt-bytes-and-null-count0 across keys and instances', async () => {
  const options = io('{')
  for (let i = 0; i < 6; i++) {
    const target = store('gcs-version', { keyspaceId: i % 2 ? 'test.c1-other' : 'test.c1' })
    const result = await target.readWithMeta(`row-${i}.json`, options)
    expect(result.meta.degradedReason).toBe('remote-corrupt')
  }
  expect(options.gcsReadWithVersionImpl).toHaveBeenCalledTimes(6)
  const nullOptions = io('null')
  const target = store('gcs-version')
  for (let i = 0; i < 3; i++)
    await assertCorrupt(target, 'readWithVersion', nullOptions, 'STORED_NULL_PAYLOAD')
  expect(nullOptions.gcsReadWithVersionImpl).toHaveBeenCalledTimes(3)
})
it('hybrid-breaker/open-version-local-null rejects without another remote call', async () => {
  const target = store('gcs-version')
  const error = Object.assign(new Error('GCS unavailable'), { code: 503 })
  const options = io('{}', {
    gcsReadWithVersionImpl: vi.fn(async () => {
      throw error
    }),
  })
  for (let i = 0; i < 2; i++) {
    await expect(target.readWithVersion('row.json', options)).rejects.toBe(error)
  }
  expect(options.gcsReadWithVersionImpl).toHaveBeenCalledTimes(2)

  const file = path.join(root, 'row.json')
  await writeFile(file, 'null')
  await expect(target.readWithVersion('row.json', options)).rejects.toMatchObject({
    code: 'LOCAL_CORRUPT',
    cause: { code: 'STORED_NULL_PAYLOAD' },
  })
  expect(options.gcsReadWithVersionImpl).toHaveBeenCalledTimes(2)
  expect(await readFile(file, 'utf8')).toBe('null')
})
it('hybrid-native/local authority hit never calls remote; shadow content still throws', async () => {
  await writeFile(path.join(root, 'row.json'), '{"local":true}')
  const options = io('{')
  expect(await store('gcs-plain', { authoritySource: 'local' }).read('row.json', options)).toEqual({
    local: true,
  })
  expect(options.gcsReadImpl).not.toHaveBeenCalled()
  await rm(path.join(root, 'row.json'))
  const target = store('gcs-plain', {
    resolveStoragePolicy: () => ({ primary: 'local', shadowRead: 'gcs', shadowWrite: false }),
  })
  await expect(target.read('row.json', options)).rejects.toMatchObject({
    code: 'REMOTE_CORRUPT',
    backend: 'gcs',
  })
})

it('hybrid-native/storeCAS-local-token VERSION_CONFLICT before backend write', async () => {
  const options = io('{}', { gcsWriteIfGenerationImpl: vi.fn(), gcsWriteImpl: vi.fn() })
  await expect(
    store('gcs-version').writeIfVersion('row.json', { ok: true }, 'local:fixture', options)
  ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
  expect(options.gcsWriteIfGenerationImpl).not.toHaveBeenCalled()
  expect(options.gcsWriteImpl).not.toHaveBeenCalled()
})

it('hybrid-factory-inventory: tracked AST sites and actual instance null grammar', () => {
  const child = spawnSync(
    process.execPath,
    ['--experimental-vm-modules', 'tests/api/fixtures/hybrid-store-null-inventory.mjs'],
    { encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test' } }
  )
  expect(child.status, child.stderr).toBe(0)
  const result = JSON.parse(child.stdout)
  expect(result.inventory.map(({ file, sites }) => [file, sites.length]).sort()).toEqual(
    [
      ['api/_lib/analysis-history-store.js', 1],
      ['api/_lib/benchmark-snapshot-store.js', 1],
      ['api/_lib/benchmark-verify-store.js', 1],
      ['api/_lib/brain-store.js', 3],
      ['api/_lib/chips-snapshot-store.js', 1],
      ['api/_lib/close-price-store.js', 1],
      ['api/_lib/corporate-action-manifests-store.js', 1],
      ['api/_lib/corporate-action-preannouncements-store.js', 1],
      ['api/_lib/finmind-health-store.js', 1],
      ['api/_lib/holdings-evidence-store.js', 1],
      ['api/_lib/holdings-price-index-store.js', 1],
      ['api/_lib/portfolio-lists-store.js', 1],
      ['api/_lib/portfolio-snapshots-store.js', 1],
      ['api/_lib/research-store.js', 1],
      ['api/_lib/silent-drop-mute-store.js', 1],
      ['api/_lib/silentDropLog.js', 1],
      ['api/_lib/tdcc-cache-store.js', 1],
      ['api/_lib/telemetry-store.js', 1],
      ['api/_lib/trade-undo-ops-store.js', 1],
    ].sort()
  )
  expect(result).toMatchObject({
    domainModules: 19,
    callSites: 21,
    runtimeInstances: 22,
    descriptorCases: 39,
    customInstances: 14,
    accepted: [],
    ioCalls: 0,
  })
  expect(result.rows.every((row) => row.outcome === 'throw' && row.publicWrite === 'throw')).toBe(
    true
  )
})
