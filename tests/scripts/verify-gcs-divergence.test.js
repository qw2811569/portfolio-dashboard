import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  LEGACY_EVENTS_KEY,
  LEGACY_HOLDINGS_KEY,
  STRATEGY_BRAIN_KEY,
  brainStore,
  portfolioEventsStore,
  portfolioHoldingsStore,
} from '../../api/_lib/brain-store.js'
import { chipsSnapshotStore, getChipsSnapshotKey } from '../../api/_lib/chips-snapshot-store.js'
import {
  ANALYSIS_HISTORY_INDEX_KEY,
  analysisHistoryStore,
  getAnalysisHistoryKey,
} from '../../api/_lib/analysis-history-store.js'
import {
  BRAIN_PROPOSAL_PREFIX,
  RESEARCH_INDEX_KEY,
  getBrainProposalKey,
  getResearchArtifactKey,
  researchStore,
} from '../../api/_lib/research-store.js'
import { SILENT_DROP_LOG_PREFIX, silentDropStore } from '../../api/_lib/silentDropLog.js'
import { SILENT_DROP_MUTE_KEY, silentDropMuteStore } from '../../api/_lib/silent-drop-mute-store.js'
import { TDCC_LARGE_HOLDER_CACHE_KEY, tdccCacheStore } from '../../api/_lib/tdcc-cache-store.js'
import { FINMIND_HEALTH_KEY, finmindHealthStore } from '../../api/_lib/finmind-health-store.js'
import { TELEMETRY_KEY, telemetryStore } from '../../api/_lib/telemetry-store.js'
import {
  HYBRID_VERIFY_KEYSPACE_CONFIGS,
  localKeyToGcsKey,
  localKeyToPath,
  main,
  resolveDataDir,
  runVerifyGcsDivergence,
  sanitizeErrorMessage,
} from '../../scripts/verify-gcs-divergence.mjs'

const ORIGINAL_ENV = { ...process.env }
const ORIGINAL_CWD = process.cwd()

function jsonBuffer(payload) {
  return Buffer.from(JSON.stringify(payload))
}

function createConsoleSpy() {
  const messages = []
  return {
    messages,
    log: vi.fn((message) => {
      messages.push(String(message))
    }),
  }
}

function createFsDeps(extra = {}) {
  return {
    readdirImpl: vi.fn(readdir),
    readFileImpl: vi.fn(readFile),
    writeFileImpl: vi.fn(),
    unlinkImpl: vi.fn(),
    rmImpl: vi.fn(),
    ...extra,
  }
}

function createGcsDeps(objects = {}, listKeys = Object.keys(objects)) {
  const gcsReadImpl = vi.fn(async (bucketName, key) => {
    const payload = objects[`${bucketName}/${key}`]
    if (payload == null) return null
    return {
      body: Buffer.isBuffer(payload) ? payload : jsonBuffer(payload),
      contentType: 'application/json',
      generation: '1',
    }
  })
  const gcsListPrefixImpl = vi.fn(async (bucketName, prefix) => ({
    items: listKeys
      .filter((key) => key.startsWith(`${bucketName}/`))
      .map((key) => key.slice(bucketName.length + 1))
      .filter((key) => key.startsWith(prefix))
      .map((key) => ({ key, pathname: key })),
    cursor: null,
  }))
  return { gcsReadImpl, gcsListPrefixImpl }
}

async function writeLocalJson(root, encodedName, payload) {
  const dataDir = path.join(root, 'data')
  await mkdir(dataDir, { recursive: true })
  await writeFile(path.join(dataDir, encodedName), JSON.stringify(payload), 'utf8')
}

function expectScriptMappingMatchesProductionStore({ keyspace, store, keys, listPrefixInputs }) {
  const config =
    HYBRID_VERIFY_KEYSPACE_CONFIGS[keyspace] ||
    Object.values(HYBRID_VERIFY_KEYSPACE_CONFIGS).find((item) => item.keyspace === keyspace)
  expect(config).toBeTruthy()

  const productionGcsPrefixes = listPrefixInputs.map(
    (prefix) => store.resolveListDescriptor(prefix).gcsPrefix
  )
  expect(config.gcsPrefixes).toEqual(productionGcsPrefixes)

  for (const key of keys) {
    const descriptor = store.resolveDescriptor(key)

    expect(localKeyToPath(config, key, { cwd: process.cwd(), env: process.env })).toBe(
      descriptor.localFilePath
    )
    expect(localKeyToGcsKey(config, key)).toBe(descriptor.gcsKey)
    expect(resolveDataDir(config, { cwd: process.cwd(), env: process.env })).toBe(
      path.dirname(descriptor.localFilePath)
    )
  }
}

describe('scripts/verify-gcs-divergence.mjs', () => {
  const tempRoots = []

  afterEach(async () => {
    process.chdir(ORIGINAL_CWD)
    process.env = { ...ORIGINAL_ENV }
    await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })))
    tempRoots.length = 0
    vi.restoreAllMocks()
  })

  async function createTempRoot() {
    const root = await mkdtemp(path.join(os.tmpdir(), 'verify-gcs-divergence-'))
    tempRoots.push(root)
    return root
  }

  it('keeps script keyspace mapping in parity with production store descriptors', async () => {
    const root = await createTempRoot()
    process.chdir(root)
    process.env = {
      ...ORIGINAL_ENV,
      STORAGE_LOCAL_DATA_DIR: '',
      CHIPS_SNAPSHOT_DATA_DIR: path.join(root, 'chips-data'),
      TDCC_CACHE_DATA_DIR: path.join(root, 'tdcc-data'),
      TELEMETRY_DATA_DIR: path.join(root, 'telemetry-data'),
      FINMIND_HEALTH_DATA_DIR: path.join(root, 'health-data'),
    }

    const cases = [
      {
        keyspace: 'brain',
        store: brainStore,
        keys: [STRATEGY_BRAIN_KEY],
        listPrefixInputs: [STRATEGY_BRAIN_KEY],
      },
      {
        keyspace: 'portfolio_events',
        store: portfolioEventsStore,
        keys: [LEGACY_EVENTS_KEY],
        listPrefixInputs: [LEGACY_EVENTS_KEY],
      },
      {
        keyspace: 'portfolio_holdings',
        store: portfolioHoldingsStore,
        keys: [LEGACY_HOLDINGS_KEY],
        listPrefixInputs: [LEGACY_HOLDINGS_KEY],
      },
      {
        keyspace: 'research',
        store: researchStore,
        keys: [
          RESEARCH_INDEX_KEY,
          getResearchArtifactKey('2330', 'baseline'),
          getBrainProposalKey('proposal-a'),
        ],
        listPrefixInputs: [RESEARCH_INDEX_KEY, 'research/', BRAIN_PROPOSAL_PREFIX],
      },
      {
        keyspace: 'telemetry',
        store: telemetryStore,
        keys: [TELEMETRY_KEY],
        listPrefixInputs: [TELEMETRY_KEY],
      },
      {
        keyspace: 'analysis_history',
        store: analysisHistoryStore,
        keys: [ANALYSIS_HISTORY_INDEX_KEY, getAnalysisHistoryKey('2026-06-17', 'close')],
        listPrefixInputs: [ANALYSIS_HISTORY_INDEX_KEY, 'analysis-history/'],
      },
      {
        keyspace: 'silent_drop_log',
        store: silentDropStore,
        keys: [`${SILENT_DROP_LOG_PREFIX}/2026-06/2026-06-17.json`],
        listPrefixInputs: [`${SILENT_DROP_LOG_PREFIX}/`],
      },
      {
        keyspace: 'silent_drop_mute',
        store: silentDropMuteStore,
        keys: [SILENT_DROP_MUTE_KEY],
        listPrefixInputs: [SILENT_DROP_MUTE_KEY],
      },
      {
        keyspace: 'finmind.health',
        store: finmindHealthStore,
        keys: [FINMIND_HEALTH_KEY],
        listPrefixInputs: [''],
      },
      {
        keyspace: 'chips.daily_snapshot',
        store: chipsSnapshotStore,
        keys: [getChipsSnapshotKey('2026-06-17')],
        listPrefixInputs: [''],
      },
      {
        keyspace: 'tdcc.large_holder_cache',
        store: tdccCacheStore,
        keys: [TDCC_LARGE_HOLDER_CACHE_KEY],
        listPrefixInputs: [''],
      },
    ]

    for (const mappingCase of cases) {
      expectScriptMappingMatchesProductionStore(mappingCase)
    }
  })

  it('counts in-sync keys when local and GCS stable hashes match', async () => {
    const root = await createTempRoot()
    const env = { GCS_BUCKET_PRIVATE: 'unit-test-private' }
    await writeLocalJson(root, 'strategy-brain.json', { b: 2, a: 1 })
    const gcs = createGcsDeps({
      'unit-test-private/strategy-brain.json': { a: 1, b: 2 },
    })

    const report = await runVerifyGcsDivergence(
      { cwd: root, env, keyspace: 'brain', limit: 10 },
      { ...createFsDeps(), ...gcs }
    )

    expect(report.keyspaces[0].counts).toMatchObject({
      inSync: 1,
      bodyMismatch: 0,
      localOnly: 0,
      gcsOnly: 0,
      corrupt: 0,
    })
    expect(report.keyspaces[0].samples.bodyMismatch).toEqual([])
  })

  it('classifies same-key body mismatches and samples the key with hashes', async () => {
    const root = await createTempRoot()
    const env = { GCS_BUCKET_PRIVATE: 'unit-test-private' }
    await writeLocalJson(root, 'strategy-brain.json', { version: 1 })
    const gcs = createGcsDeps({
      'unit-test-private/strategy-brain.json': { version: 2 },
    })

    const report = await runVerifyGcsDivergence(
      { cwd: root, env, keyspace: 'brain', limit: 10 },
      { ...createFsDeps(), ...gcs }
    )
    const summary = report.keyspaces[0]

    expect(summary.counts.bodyMismatch).toBe(1)
    expect(summary.samples.bodyMismatch).toEqual([
      expect.objectContaining({
        key: 'strategy-brain.json',
        gcsKey: 'strategy-brain.json',
        localHash: expect.any(String),
        gcsHash: expect.any(String),
      }),
    ])
    expect(summary.samples.bodyMismatch[0].localHash).not.toBe(
      summary.samples.bodyMismatch[0].gcsHash
    )
  })

  it('classifies corrupt local JSON separately from body mismatches', async () => {
    const root = await createTempRoot()
    const env = { GCS_BUCKET_PRIVATE: 'unit-test-private' }
    const dataDir = path.join(root, 'data')
    await mkdir(dataDir, { recursive: true })
    await writeFile(path.join(dataDir, 'strategy-brain.json'), '{ broken', 'utf8')
    const gcs = createGcsDeps({
      'unit-test-private/strategy-brain.json': { valid: true },
    })

    const report = await runVerifyGcsDivergence(
      { cwd: root, env, keyspace: 'brain', limit: 10 },
      { ...createFsDeps(), ...gcs }
    )
    const summary = report.keyspaces[0]

    expect(summary.counts.corrupt).toBe(1)
    expect(summary.counts.bodyMismatch).toBe(0)
    expect(summary.errors).toEqual([])
    expect(summary.samples.corrupt).toEqual([
      expect.objectContaining({
        key: 'strategy-brain.json',
        gcsKey: 'strategy-brain.json',
        sources: 'local',
        localReason: 'corrupt-json',
      }),
    ])
    expect(report.divergent).toBe(true)
  })

  it('classifies local-only keys without crashing on a missing GCS object', async () => {
    const root = await createTempRoot()
    const env = { GCS_BUCKET_PRIVATE: 'unit-test-private' }
    await writeLocalJson(root, 'strategy-brain.json', { local: true })
    const gcs = createGcsDeps({})

    const report = await runVerifyGcsDivergence(
      { cwd: root, env, keyspace: 'brain', limit: 10 },
      { ...createFsDeps(), ...gcs }
    )

    expect(report.keyspaces[0].counts.localOnly).toBe(1)
    expect(report.keyspaces[0].samples.localOnly).toEqual([
      expect.objectContaining({ key: 'strategy-brain.json' }),
    ])
  })

  it('classifies GCS-only keys', async () => {
    const root = await createTempRoot()
    const env = { GCS_BUCKET_PRIVATE: 'unit-test-private' }
    const gcs = createGcsDeps({
      'unit-test-private/strategy-brain.json': { remote: true },
    })

    const report = await runVerifyGcsDivergence(
      { cwd: root, env, keyspace: 'brain', limit: 10 },
      { ...createFsDeps(), ...gcs }
    )

    expect(report.keyspaces[0].counts.gcsOnly).toBe(1)
    expect(report.keyspaces[0].samples.gcsOnly).toEqual([
      expect.objectContaining({ key: 'strategy-brain.json' }),
    ])
  })

  it('bounds compared keys with --limit', async () => {
    const root = await createTempRoot()
    const env = { GCS_BUCKET_PRIVATE: 'unit-test-private' }
    await writeLocalJson(root, 'brain-proposals__p1.json', { id: 'p1' })
    await writeLocalJson(root, 'research-index.json', { reports: [] })
    await writeLocalJson(root, 'research__2330__a.json', { code: '2330' })
    const gcs = createGcsDeps({
      'unit-test-private/brain-proposals/p1.json': { id: 'p1' },
      'unit-test-private/research-index.json': { reports: [] },
      'unit-test-private/research/2330/a.json': { code: '2330' },
    })

    const report = await runVerifyGcsDivergence(
      { cwd: root, env, keyspace: 'research', limit: 2 },
      { ...createFsDeps(), ...gcs }
    )

    expect(report.keyspaces[0].compared).toBeLessThanOrEqual(2)
    expect(report.keyspaces[0].limited).toBe(true)
    expect(gcs.gcsReadImpl).toHaveBeenCalledTimes(2)
  })

  it('handles missing local files and missing bucket env as an empty graceful summary', async () => {
    const root = await createTempRoot()
    const fsDeps = createFsDeps()
    const gcs = createGcsDeps({})

    const report = await runVerifyGcsDivergence(
      { cwd: root, env: {}, keyspace: 'brain', limit: 10 },
      { ...fsDeps, ...gcs }
    )
    const summary = report.keyspaces[0]

    expect(summary.compared).toBe(0)
    expect(summary.counts).toEqual({
      inSync: 0,
      bodyMismatch: 0,
      localOnly: 0,
      gcsOnly: 0,
      corrupt: 0,
    })
    expect(summary.bucketConfigured).toBe(false)
    expect(summary.errors).toEqual([])
    expect(gcs.gcsListPrefixImpl).not.toHaveBeenCalled()
  })

  it('prints --json output with a machine-readable shape', async () => {
    const root = await createTempRoot()
    const env = { GCS_BUCKET_PRIVATE: 'unit-test-private' }
    await writeLocalJson(root, 'strategy-brain.json', { ok: true })
    const gcs = createGcsDeps({
      'unit-test-private/strategy-brain.json': { ok: true },
    })
    const consoleImpl = createConsoleSpy()

    const result = await main(['--keyspace', 'brain', '--json', '--limit', '10'], {
      cwd: root,
      env,
      loadEnv: false,
      consoleImpl,
      ...createFsDeps(),
      ...gcs,
    })
    const output = JSON.parse(consoleImpl.messages.join('\n'))

    expect(result.exitCode).toBe(0)
    expect(output).toMatchObject({
      readOnly: true,
      limit: 10,
      keyspaceFilter: 'brain',
      totals: {
        compared: 1,
        inSync: 1,
        corrupt: 0,
      },
      keyspaces: [
        {
          keyspace: 'brain',
          localRoot: 'data',
          counts: {
            inSync: 1,
            corrupt: 0,
          },
        },
      ],
    })
    expect(path.isAbsolute(output.keyspaces[0].localRoot)).toBe(false)
  })

  it('redacts buckets, tokens, user paths, bearer secrets, emails, and project ids in errors', () => {
    const output = sanitizeErrorMessage(
      new Error(
        'failed gs://secret-bucket/path AUTH_TOKEN=super-secret Bearer bearer-secret user@example.com /Users/foo/private project=prod-secret-123 /projects/prod-secret-123'
      )
    )

    expect(output).toContain('gs://[bucket]/path')
    expect(output).toContain('AUTH_TOKEN=[redacted]')
    expect(output).toContain('Bearer [redacted]')
    expect(output).toContain('[redacted-email]')
    expect(output).toContain('/Users/[redacted]/...')
    expect(output).toContain('project=[redacted-project]')
    expect(output).toContain('/projects/[redacted-project]')
    expect(output).not.toContain('secret-bucket')
    expect(output).not.toContain('super-secret')
    expect(output).not.toContain('bearer-secret')
    expect(output).not.toContain('user@example.com')
    expect(output).not.toContain('/Users/foo')
    expect(output).not.toContain('prod-secret-123')
  })

  it('continues comparing other keys when one per-key GCS read throws', async () => {
    const root = await createTempRoot()
    const env = { GCS_BUCKET_PRIVATE: 'unit-test-private' }
    await writeLocalJson(root, 'research-index.json', { reports: [] })
    await writeLocalJson(root, 'research__2330__a.json', { code: '2330' })
    const gcs = createGcsDeps({
      'unit-test-private/research-index.json': { reports: [] },
      'unit-test-private/research/2330/a.json': { code: '2330' },
    })
    gcs.gcsReadImpl.mockImplementation(async (bucketName, key) => {
      if (key === 'research-index.json') {
        throw new Error('read failed gs://secret-bucket/research-index.json AUTH_TOKEN=secret')
      }
      return {
        body: jsonBuffer({ code: '2330' }),
        contentType: 'application/json',
        generation: '1',
      }
    })

    const report = await runVerifyGcsDivergence(
      { cwd: root, env, keyspace: 'research', limit: 10 },
      { ...createFsDeps(), ...gcs }
    )
    const summary = report.keyspaces[0]

    expect(summary.compared).toBe(2)
    expect(summary.counts.inSync).toBe(1)
    expect(summary.errors).toEqual([
      expect.objectContaining({
        stage: 'remote-read',
        key: 'research-index.json',
        message: expect.stringContaining('gs://[bucket]/research-index.json'),
      }),
    ])
    expect(summary.errors[0].message).not.toContain('secret-bucket')
    expect(summary.errors[0].message).not.toContain('AUTH_TOKEN=secret')
  })

  it('returns exit 1 with --fail-on-divergence when a divergent key is found', async () => {
    const root = await createTempRoot()
    const env = { GCS_BUCKET_PRIVATE: 'unit-test-private' }
    await writeLocalJson(root, 'strategy-brain.json', { version: 1 })
    const gcs = createGcsDeps({
      'unit-test-private/strategy-brain.json': { version: 2 },
    })
    const consoleImpl = createConsoleSpy()

    const result = await main(
      ['--keyspace', 'brain', '--json', '--limit', '10', '--fail-on-divergence'],
      {
        cwd: root,
        env,
        loadEnv: false,
        consoleImpl,
        ...createFsDeps(),
        ...gcs,
      }
    )

    expect(result.exitCode).toBe(1)
  })

  it('returns exit 0 with --fail-on-divergence when no divergent key is found', async () => {
    const root = await createTempRoot()
    const env = { GCS_BUCKET_PRIVATE: 'unit-test-private' }
    await writeLocalJson(root, 'strategy-brain.json', { version: 1 })
    const gcs = createGcsDeps({
      'unit-test-private/strategy-brain.json': { version: 1 },
    })
    const consoleImpl = createConsoleSpy()

    const result = await main(
      ['--keyspace', 'brain', '--json', '--limit', '10', '--fail-on-divergence'],
      {
        cwd: root,
        env,
        loadEnv: false,
        consoleImpl,
        ...createFsDeps(),
        ...gcs,
      }
    )

    expect(result.exitCode).toBe(0)
  })

  it('does not call any write or delete mock while reconciling', async () => {
    const root = await createTempRoot()
    const env = { GCS_BUCKET_PRIVATE: 'unit-test-private' }
    await writeLocalJson(root, 'strategy-brain.json', { version: 1 })
    const fsDeps = createFsDeps()
    const gcs = createGcsDeps({
      'unit-test-private/strategy-brain.json': { version: 1 },
    })
    const gcsWriteImpl = vi.fn()
    const gcsDeleteManyImpl = vi.fn()

    await runVerifyGcsDivergence(
      { cwd: root, env, keyspace: 'brain', limit: 10 },
      {
        ...fsDeps,
        ...gcs,
        gcsWriteImpl,
        gcsDeleteManyImpl,
      }
    )

    expect(fsDeps.writeFileImpl).not.toHaveBeenCalled()
    expect(fsDeps.unlinkImpl).not.toHaveBeenCalled()
    expect(fsDeps.rmImpl).not.toHaveBeenCalled()
    expect(gcsWriteImpl).not.toHaveBeenCalled()
    expect(gcsDeleteManyImpl).not.toHaveBeenCalled()
  })
})
