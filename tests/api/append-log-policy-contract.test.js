import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const remote = vi.hoisted(() => ({
  blobHead: vi.fn(),
  blobGet: vi.fn(),
  blobPut: vi.fn(),
  blobList: vi.fn(),
  gcsReadWithVersion: vi.fn(),
  gcsWriteIfGeneration: vi.fn(),
  gcsListPrefix: vi.fn(),
  getPrivateBlobToken: vi.fn(() => ''),
}))
vi.mock('../../api/_lib/vercel-blob-store.js', () => remote)
vi.mock('../../api/_lib/gcs-storage.js', async (importOriginal) => ({
  ...(await importOriginal()),
  ...remote,
}))
vi.mock('../../api/_lib/blob-tokens.js', () => remote)
vi.mock('../../api/_lib/storage-divergence-log.js', async (importOriginal) => ({
  ...(await importOriginal()),
  appendStorageDivergenceMetric: vi.fn(),
}))
vi.mock('../../api/_lib/local-env.js', () => ({
  loadLocalEnvIfPresent: vi.fn(() => {
    throw new Error('must not load env files')
  }),
}))

import {
  APPEND_LOG_KEYSPACES,
  createAppendLogStore,
  getAppendLogStorageMode,
  UnsupportedAppendLogPrimaryError,
} from '../../api/_lib/append-log-store.js'
import { appendBlobJsonLine, getDailySnapshotLogKey } from '../../api/_lib/daily-snapshot.js'
import { appendMorningNoteLog } from '../../api/_lib/morning-note.js'
import { executeStep } from '../../scripts/run-monthly-restore-rehearsal.mjs'
import { appendStorageDivergenceMetric } from '../../api/_lib/storage-divergence-log.js'
import { collectStorageDiagnostics } from '../../api/__diag/storage.js'

const now = new Date('2026-10-12T08:00:00.000Z')
const entry = { ts: now.toISOString(), status: 'pass' }
const localError = {
  name: 'UnsupportedAppendLogPrimaryError',
  code: 'APPEND_LOG_UNSUPPORTED_PRIMARY',
  primary: 'local',
}
const backends = ['vercel', 'gcs']
let roots = []

beforeEach(() => {
  vi.clearAllMocks()
  for (const { envPrefix } of Object.values(APPEND_LOG_KEYSPACES)) {
    vi.stubEnv(`STORAGE_PRIMARY_${envPrefix}`, '')
    vi.stubEnv(`STORAGE_SHADOW_READ_${envPrefix}`, '')
    vi.stubEnv(`STORAGE_SHADOW_WRITE_${envPrefix}`, '')
  }
  vi.stubEnv('GCS_BUCKET_PRIVATE', 'fixture-private-bucket')
  remote.blobHead.mockResolvedValue({ etag: 'etag-1' })
  remote.blobGet.mockImplementation(() => ({ stream: new Response('{"previous":true}\n').body }))
  remote.blobPut.mockResolvedValue({ etag: 'etag-2' })
  remote.blobList.mockResolvedValue({ blobs: [], cursor: null })
  remote.gcsReadWithVersion.mockResolvedValue({
    body: Buffer.from('{"previous":true}\n'),
    generation: '11',
  })
  remote.gcsWriteIfGeneration.mockResolvedValue({ generation: '12' })
  remote.gcsListPrefix.mockResolvedValue({ items: [], cursor: null })
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })))
  roots = []
})

function expectNoRemote() {
  for (const fn of Object.values(remote)) expect(fn).not.toHaveBeenCalled()
}

async function rehearseLog() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'append-policy-rehearsal-'))
  roots.push(root)
  const state = { runId: 'fixture-run', steps: {} }
  const context = {
    statePath: path.join(root, 'state.json'),
    localLogPath: path.join(root, 'local.jsonl'),
    remoteLogKey: 'logs/restore-rehearsal-2026-10.jsonl',
  }
  await expect(
    executeStep(state, 'fixture', 'fixture step', async () => ({}), {
      logContext: context,
    })
  ).rejects.toMatchObject(localError)
  expect(state.steps.fixture.status).toBe('fail')
  expect(JSON.parse(await readFile(context.statePath, 'utf8')).steps.fixture.status).toBe('fail')
}

describe('append-log policy at real caller boundaries', () => {
  it.each([
    ['daily_snapshot_log', () => appendBlobJsonLine(getDailySnapshotLogKey(now), entry)],
    ['morning_note_log', () => appendMorningNoteLog(entry)],
    ['restore_rehearsal_log', rehearseLog],
  ])('%s rejects local without looking up a V token or calling any remote', async (id, invoke) => {
    vi.stubEnv(`STORAGE_PRIMARY_${APPEND_LOG_KEYSPACES[id].envPrefix}`, 'local')
    if (id === 'restore_rehearsal_log') await invoke()
    else await expect(invoke()).rejects.toMatchObject(localError)
    expectNoRemote()
  })

  it.each(backends)('daily and morning callers retain %s conditional writes', async (primary) => {
    const options = { storagePolicyOverride: { primary }, token: 'fixture-token' }
    await appendBlobJsonLine(getDailySnapshotLogKey(now), entry, options)
    await appendMorningNoteLog(entry, options)
    if (primary === 'gcs') {
      expect(remote.gcsWriteIfGeneration).toHaveBeenCalledTimes(2)
      expect(remote.gcsWriteIfGeneration).toHaveBeenCalledWith(
        'fixture-private-bucket',
        expect.any(String),
        expect.stringContaining('"previous":true'),
        11,
        expect.any(Object)
      )
      expect(remote.blobPut).not.toHaveBeenCalled()
    } else {
      expect(remote.blobPut).toHaveBeenCalledTimes(2)
      expect(remote.blobPut).toHaveBeenCalledWith(
        expect.any(String),
        expect.stringContaining('"previous":true'),
        expect.objectContaining({ ifMatch: 'etag-1' })
      )
      expect(remote.gcsWriteIfGeneration).not.toHaveBeenCalled()
    }
  })

  it('G callers do not require a V token; V still does', async () => {
    await appendBlobJsonLine(getDailySnapshotLogKey(now), entry, {
      storagePolicyOverride: { primary: 'gcs' },
    })
    await appendMorningNoteLog(entry, { storagePolicyOverride: { primary: 'gcs' } })
    expect(remote.getPrivateBlobToken).not.toHaveBeenCalled()
    await expect(appendMorningNoteLog(entry)).rejects.toThrow('BLOB_READ_WRITE_TOKEN is required')
    expect(remote.blobHead).not.toHaveBeenCalled()
  })
})

describe.each(Object.entries(APPEND_LOG_KEYSPACES))('%s effective policy', (id, config) => {
  const key = `${config.prefix}-2026-10.jsonl`
  it.each(['readWithVersion', 'writeIfVersion', 'appendLine', 'list'])(
    '%s rejects local before a backend runs',
    async (method) => {
      const store = createAppendLogStore(id)
      const args = {
        readWithVersion: [key],
        writeIfVersion: [key, 'body', null],
        appendLine: [key, 'line'],
        list: [],
      }[method]
      vi.stubEnv(`STORAGE_PRIMARY_${config.envPrefix}`, 'local')
      // Injected backends bypass credentials: a late guard must still fail the zero-call assertion.
      const backend = {
        readWithVersion: vi.fn().mockResolvedValue(null),
        writeIfVersion: vi.fn().mockResolvedValue({}),
        list: vi.fn().mockResolvedValue([]),
      }
      await expect(
        Promise.resolve().then(() =>
          store[method](...args, {
            gcsBackend: backend,
            vercelBackend: backend,
          })
        )
      ).rejects.toMatchObject(localError)
      for (const fn of Object.values(backend)) expect(fn).not.toHaveBeenCalled()
      expectNoRemote()
    }
  )

  it('checks env on every operation, allows an explicit supported override, and rejects local mode', async () => {
    const store = createAppendLogStore(id)
    vi.stubEnv(`STORAGE_PRIMARY_${config.envPrefix}`, 'local')
    expect(() => getAppendLogStorageMode(id)).toThrow(UnsupportedAppendLogPrimaryError)
    expect(() => getAppendLogStorageMode(id, 'local')).toThrow(UnsupportedAppendLogPrimaryError)
    expect(getAppendLogStorageMode(id, 'gcs').primary).toBe('gcs')
    await expect(
      store.appendLine(key, 'line', { storagePolicyOverride: { primary: 'gcs' } })
    ).resolves.toMatchObject({ versionToken: '12' })
    vi.stubEnv(`STORAGE_PRIMARY_${config.envPrefix}`, 'gcs')
    await expect(store.readWithVersion(key)).resolves.toMatchObject({ versionToken: '11' })
    vi.stubEnv(`STORAGE_PRIMARY_${config.envPrefix}`, 'local')
    expect(() => store.readWithVersion(key)).toThrow(UnsupportedAppendLogPrimaryError)
  })

  it.each(['local', 'unknown'])(
    'typed %s errors identify the env and only suggest supported primaries',
    async (primary) => {
      const envName = `STORAGE_PRIMARY_${config.envPrefix}`
      vi.stubEnv(envName, primary)
      const store = createAppendLogStore(id)
      const calls = [
        () => store.readWithVersion(key),
        () => store.writeIfVersion(key, 'line', null),
        () => store.appendLine(key, 'line'),
        () => store.list(),
        () => getAppendLogStorageMode(id),
      ]
      for (const call of calls) {
        const error = await Promise.resolve()
          .then(call)
          .catch((failure) => failure)
        expect(error).toBeInstanceOf(UnsupportedAppendLogPrimaryError)
        expect(error).toMatchObject({ code: localError.code, primary, envName, source: envName })
        expect(error.message).toContain(envName)
        expect(error.message).toContain(`primary "${primary}"`)
        expect(error.message).toMatch(/expected "gcs" or "vercel"$/)
      }
      expectNoRemote()
    }
  )

  it.each(['local', 'unknown'])(
    'typed %s override errors retain the keyspace and override source',
    async (primary) => {
      const envName = `STORAGE_PRIMARY_${config.envPrefix}`
      const store = createAppendLogStore(id)
      for (const [source, call] of [
        [
          'options.storagePolicyOverride',
          () => store.appendLine(key, 'line', { storagePolicyOverride: { primary } }),
        ],
        ['storageMode override', () => getAppendLogStorageMode(id, primary)],
      ]) {
        const error = await Promise.resolve()
          .then(call)
          .catch((failure) => failure)
        expect(error).toBeInstanceOf(UnsupportedAppendLogPrimaryError)
        expect(error).toMatchObject({ code: localError.code, primary, envName, source })
        expect(error.message).toContain(envName)
        expect(error.message).toContain(source)
        expect(error.message).toMatch(/expected "gcs" or "vercel"$/)
      }
      expectNoRemote()
    }
  )

  it('preserves unknown-env mode precedence and local invalid-toggle errors', async () => {
    const envName = `STORAGE_PRIMARY_${config.envPrefix}`
    vi.stubEnv(envName, 'unknown')
    expect(() => getAppendLogStorageMode(id, 'gcs')).toThrow(UnsupportedAppendLogPrimaryError)
    await expect(
      createAppendLogStore(id).appendLine(key, 'line', {
        storagePolicyOverride: { primary: 'gcs' },
      })
    ).resolves.toMatchObject({ versionToken: '12' })
    vi.clearAllMocks()
    vi.stubEnv(envName, 'local')
    vi.stubEnv(`STORAGE_SHADOW_WRITE_${config.envPrefix}`, 'local')
    expect(() => getAppendLogStorageMode(id)).toThrow(/must be "true" or "false"/)
    expectNoRemote()
  })

  it.each(
    ['', 'gcs', 'vercel', 'local', 'unknown'].flatMap((primary) =>
      ['off', 'gcs', 'vercel', 'local'].flatMap((shadow) =>
        ['read', 'append'].map((operation) => ({ primary, shadow, operation }))
      )
    )
  )(
    'matrix primary=$primary shadow=$shadow op=$operation',
    async ({ primary, shadow, operation }) => {
      const store = createAppendLogStore(id)
      const effective = primary || 'vercel'
      const opposite = effective === 'gcs' ? 'vercel' : 'gcs'
      const toggle = shadow === 'off' ? false : shadow === opposite ? true : shadow
      const scheduled = []
      const options = {
        token: 'fixture-token',
        storagePolicyOverride: { primary, shadowRead: toggle, shadowWrite: toggle },
        scheduleBackgroundTask: (task) => scheduled.push(task),
      }
      const call = () =>
        operation === 'read'
          ? store.readWithVersion(key, options)
          : store.appendLine(key, 'line', options)
      if ((shadow !== 'off' && shadow !== opposite) || !['', 'gcs', 'vercel'].includes(primary)) {
        await expect(Promise.resolve().then(call)).rejects.toThrow()
        expectNoRemote()
      } else {
        await expect(Promise.resolve().then(call)).resolves.toBeTruthy()
        expect(
          primary === 'gcs' ? remote.gcsReadWithVersion : remote.blobHead
        ).toHaveBeenCalledTimes(1)
        for (const task of scheduled) await task()
      }
    }
  )
})

it.each(backends)('retains %s primary then the opposite shadow CAS', async (primary) => {
  const scheduled = []
  const shadow = primary === 'gcs' ? 'vercel' : 'gcs'
  await createAppendLogStore('daily_snapshot_log').appendLine(getDailySnapshotLogKey(now), 'line', {
    token: 'fixture-token',
    storagePolicyOverride: { primary, shadowWrite: true },
    scheduleBackgroundTask: (task) => scheduled.push(task),
  })
  const primaryWrite = primary === 'gcs' ? remote.gcsWriteIfGeneration : remote.blobPut
  const shadowWrite = shadow === 'gcs' ? remote.gcsWriteIfGeneration : remote.blobPut
  expect(primaryWrite).toHaveBeenCalledTimes(1)
  expect(shadowWrite).not.toHaveBeenCalled()
  expect(scheduled).toHaveLength(1)
  await scheduled[0]()
  expect(shadowWrite).toHaveBeenCalledTimes(1)
})

it('diag marks all three local log policies invalid and does not count an effective local backend', () => {
  const env = Object.fromEntries(
    Object.values(APPEND_LOG_KEYSPACES).map(({ envPrefix }) => [
      `STORAGE_PRIMARY_${envPrefix}`,
      'local',
    ])
  )
  const diagnostics = collectStorageDiagnostics(env, {
    divergenceLogDir: '/nonexistent-append-policy-fixture',
  })
  for (const { envPrefix } of Object.values(APPEND_LOG_KEYSPACES)) {
    expect(diagnostics.policies.find(({ prefix }) => prefix === envPrefix)).toMatchObject({
      primary: null,
      configuredPrimary: 'local',
      valid: false,
      error: { code: localError.code },
    })
  }
  expect(diagnostics.primarySummary.invalid).toBe(3)
  expect(diagnostics.primarySummary.local).toBeUndefined()
})

it.each(
  Object.values(APPEND_LOG_KEYSPACES).flatMap(({ envPrefix }) =>
    [false, true].map((shadowRead) => ({ envPrefix, shadowRead, shadowWrite: !shadowRead }))
  )
)(
  'diag preserves shadow directions for $envPrefix read=$shadowRead write=$shadowWrite',
  ({ envPrefix, shadowRead, shadowWrite }) => {
    const diagnostics = collectStorageDiagnostics(
      {
        [`STORAGE_PRIMARY_${envPrefix}`]: 'gcs',
        [`STORAGE_SHADOW_READ_${envPrefix}`]: shadowRead ? 'TRUE' : 'false',
        [`STORAGE_SHADOW_WRITE_${envPrefix}`]: shadowWrite ? 'TRUE' : 'false',
      },
      { divergenceLogDir: '/nonexistent-append-policy-fixture' }
    )
    expect(diagnostics.policies.find(({ prefix }) => prefix === envPrefix)).toMatchObject({
      primary: 'gcs',
      valid: true,
      shadowRead,
      shadowWrite,
      shadowReadConfigured: true,
      shadowWriteConfigured: true,
    })
  }
)

it.each(Object.values(APPEND_LOG_KEYSPACES))(
  'diag unknown primary identifies $envPrefix without recommending local',
  ({ envPrefix }) => {
    const envName = `STORAGE_PRIMARY_${envPrefix}`
    const diagnostics = collectStorageDiagnostics(
      { [envName]: 'unknown' },
      {
        divergenceLogDir: '/nonexistent-append-policy-fixture',
      }
    )
    const policy = diagnostics.policies.find(({ prefix }) => prefix === envPrefix)
    expect(policy).toMatchObject({
      primary: null,
      configuredPrimary: 'unknown',
      valid: false,
      error: { code: localError.code },
    })
    expect(policy.error.message).toContain(envName)
    expect(policy.error.message).toMatch(/expected "gcs" or "vercel"$/)
    expect(policy.error.message).not.toContain('local')
  }
)

it('README scopes local append-log primaries to SSD mode and agrees with the runtime policy', async () => {
  const readme = await readFile(path.resolve('README.md'), 'utf8')
  const setup = readme.split('\n').find((line) => line.startsWith('2. 複製'))
  expect(setup).toContain('支援 local 的')
  for (const { envPrefix } of Object.values(APPEND_LOG_KEYSPACES)) {
    expect(setup).toContain(`STORAGE_PRIMARY_${envPrefix}`)
  }
  expect(setup).toContain('只在 SSD 模式支援 local')
  expect(setup).toContain('PD_STORAGE_LOCAL_ONLY=1')
  expect(setup).toContain('保留 `vercel` 或設成 `gcs`')
  expect(() => getAppendLogStorageMode('daily_snapshot_log', 'local')).toThrow(
    UnsupportedAppendLogPrimaryError
  )
  for (const primary of backends)
    expect(getAppendLogStorageMode('daily_snapshot_log', primary).primary).toBe(primary)
})

it.each(['', 'gcs', 'vercel', 'unknown'])(
  'diag uses append-log policy normalization for primary=%s',
  (primary) => {
    const result = collectStorageDiagnostics(
      { STORAGE_PRIMARY_DAILY_SNAPSHOT_LOG: primary },
      { divergenceLogDir: '/nonexistent-append-policy-fixture' }
    )
    expect(result.policies.find(({ prefix }) => prefix === 'DAILY_SNAPSHOT_LOG')).toMatchObject(
      primary === 'unknown'
        ? { primary: null, valid: false }
        : { primary: primary || 'vercel', valid: true }
    )
  }
)

it('G primary succeeds when a V shadow has no credential', async () => {
  const scheduled = []
  const logger = { warn: vi.fn() }
  await expect(
    appendBlobJsonLine(getDailySnapshotLogKey(now), entry, {
      storagePolicyOverride: { primary: 'gcs', shadowWrite: true },
      scheduleBackgroundTask: (task) => scheduled.push(task),
      logger,
    })
  ).resolves.toMatchObject({ key: getDailySnapshotLogKey(now) })
  await scheduled[0]()
  expect(remote.gcsWriteIfGeneration).toHaveBeenCalledTimes(1)
  expect(remote.blobHead).not.toHaveBeenCalled()
  expect(logger.warn).toHaveBeenCalledTimes(1)
  expect(appendStorageDivergenceMetric).toHaveBeenCalledWith(
    expect.objectContaining({ primary: 'gcs', shadow: 'vercel', result: 'shadow-write-failed' }),
    expect.any(Object)
  )
})

it('shadowRead=true retains primary-only reads (no new shadow read feature)', async () => {
  await expect(
    createAppendLogStore('daily_snapshot_log').readWithVersion(getDailySnapshotLogKey(now), {
      storagePolicyOverride: { primary: 'gcs', shadowRead: true },
    })
  ).resolves.toMatchObject({ versionToken: '11' })
  expect(remote.blobHead).not.toHaveBeenCalled()
})

it.each(['read', 'append'])(
  'env local shadow toggle rejects before remote for %s',
  async (operation) => {
    vi.stubEnv('STORAGE_SHADOW_READ_DAILY_SNAPSHOT_LOG', 'local')
    vi.stubEnv('STORAGE_SHADOW_WRITE_DAILY_SNAPSHOT_LOG', 'local')
    const store = createAppendLogStore('daily_snapshot_log')
    await expect(
      Promise.resolve().then(() =>
        operation === 'read'
          ? store.readWithVersion(getDailySnapshotLogKey(now))
          : store.appendLine(getDailySnapshotLogKey(now), 'line')
      )
    ).rejects.toThrow(/must be "true" or "false"/)
    expectNoRemote()
    const diag = collectStorageDiagnostics(
      { STORAGE_SHADOW_WRITE_DAILY_SNAPSHOT_LOG: 'local' },
      {
        divergenceLogDir: '/nonexistent-append-policy-fixture',
      }
    )
    expect(diag.policies.find(({ prefix }) => prefix === 'DAILY_SNAPSHOT_LOG')).toMatchObject({
      primary: null,
      valid: false,
    })
  }
)

it.each(backends)('restore executeStep retains %s append CAS', async (primary) => {
  vi.stubEnv('STORAGE_PRIMARY_RESTORE_REHEARSAL_LOG', primary)
  const root = await mkdtemp(path.join(os.tmpdir(), 'append-policy-restore-positive-'))
  roots.push(root)
  const state = { runId: 'fixture-run', steps: {} }
  await expect(
    executeStep(state, 'fixture', 'fixture step', async () => ({ complete: true }), {
      logContext: {
        statePath: path.join(root, 'state.json'),
        localLogPath: path.join(root, 'local.jsonl'),
        remoteLogKey: 'logs/restore-rehearsal-2026-10.jsonl',
        token: 'fixture-token',
      },
    })
  ).resolves.toEqual({ complete: true })
  expect(primary === 'gcs' ? remote.gcsWriteIfGeneration : remote.blobPut).toHaveBeenCalledTimes(1)
  expect(state.steps.fixture.status).toBe('pass')
})
