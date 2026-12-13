// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { STORAGE_KEYSPACES } from '../../api/_lib/storage-keyspace-registry.js'
import { createAppendLogStore } from '../../api/_lib/append-log-store.js'
import {
  readBrainObjectWithMeta,
  writePortfolioHoldingsIfVersion,
  LEGACY_HOLDINGS_KEY,
  isHoldingsRemoteAuthorityMisconfigured,
} from '../../api/_lib/brain-store.js'
import { runCli } from '../../scripts/check-storage-env-names.mjs'
import { PROBE_MARKER } from '../../scripts/lib/storage-keyspace-discovery.mjs'

let root
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'pd-storage-'))
  vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', root)
  vi.stubEnv('CRON_LOCK_DIR', '')
  vi.stubEnv('HOLDINGS_EVIDENCE_DATA_DIR', '')
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})
it('resolves every registered store locally even with stale cloud primaries and shadows', () => {
  const env = { NODE_ENV: 'production', PD_STORAGE_LOCAL_ONLY: '1', STORAGE_LOCAL_DATA_DIR: root }
  for (const { envPrefix } of STORAGE_KEYSPACES) {
    env['STORAGE_PRIMARY_' + envPrefix] = 'gcs'
    env['STORAGE_SHADOW_READ_' + envPrefix] = 'true'
    env['STORAGE_SHADOW_WRITE_' + envPrefix] = 'true'
  }
  const stdout = execFileSync(
    process.execPath,
    ['scripts/lib/storage-keyspace-probe.mjs', process.cwd()],
    { env, encoding: 'utf8' }
  )
  const { observations } = JSON.parse(stdout.split(PROBE_MARKER)[1])
  expect(Object.keys(observations)).toHaveLength(36)
  for (const [prefix, states] of Object.entries(observations)) {
    for (const state of Object.values(states))
      expect(state, prefix).toMatchObject({
        primary: 'local',
        shadowRead: false,
        shadowWrite: false,
      })
  }
})
it('accepts a complete local configuration and detects missing formerly optional names', async () => {
  const names = STORAGE_KEYSPACES.map(({ envPrefix }) => 'STORAGE_PRIMARY_' + envPrefix + '=local')
  const check = async (lines) => {
    await writeFile(path.join(root, '.env.local'), ['PD_STORAGE_LOCAL_ONLY=1', ...lines].join('\n'))
    return runCli(['--env-dir', root], { writeStdout: () => {} })
  }
  expect(await check(names)).toBe(0)
  expect(await check(names.filter((line) => !line.includes('BENCHMARK_VERIFY')))).toBe(1)
})
it('returns the same opaque holdings version for load and save and refuses stale writers', async () => {
  expect(isHoldingsRemoteAuthorityMisconfigured()).toBe(false)
  const first = await writePortfolioHoldingsIfVersion([], null)
  const { meta } = await readBrainObjectWithMeta(LEGACY_HOLDINGS_KEY)
  expect(meta.remoteGeneration).toMatch(/^local:/)
  expect(meta.remoteGeneration).toBe(first.versionToken)
  await expect(writePortfolioHoldingsIfVersion([], null)).rejects.toMatchObject({
    code: 'VERSION_CONFLICT',
  })
  await writePortfolioHoldingsIfVersion([], meta.remoteGeneration)
})
it('persists concurrent append lines once each, with scoped list and stale version rejection', async () => {
  const store = createAppendLogStore('daily_snapshot_log')
  const key = 'logs/daily-snapshot-2026-11.jsonl'
  await Promise.all(['one', 'two'].map((value) => store.appendLine(key, value)))
  expect((await store.readWithVersion(key)).body.trim().split('\n').sort()).toEqual(['one', 'two'])
  await expect(store.writeIfVersion(key, 'bad', null)).rejects.toMatchObject({
    code: 'VERSION_CONFLICT',
  })
  expect((await store.list()).map((x) => x.key)).toEqual([key])
})

it('serializes competing guarded singleton writes, rejecting the older observation', async () => {
  const { writeTargetPriceSnapshot, readTargetPriceSnapshot } =
    await import('../../api/_lib/target-prices-store.js')
  const newer = { fetchedAt: '2026-11-27T14:00:00Z' }
  const older = { fetchedAt: '2026-11-26T14:00:00Z' }
  await Promise.all([newer, older].map((payload) => writeTargetPriceSnapshot('synthetic', payload)))
  expect(await readTargetPriceSnapshot('synthetic')).toEqual(newer)
})

it('reports lock overrides without values and recognises annotated SSD switches', async () => {
  const names = STORAGE_KEYSPACES.map(({ envPrefix }) => 'STORAGE_PRIMARY_' + envPrefix + '=local')
  const check = async (settings) => {
    await writeFile(path.join(root, '.env.local'), settings.join('\n'))
    let output = ''
    const status = runCli(['--env-dir', root], {
      writeStdout: (s) => {
        output += s
      },
    })
    return { status, output }
  }
  for (const flag of ['PD_STORAGE_LOCAL_ONLY=1', 'export PD_STORAGE_LOCAL_ONLY="1" # SSD']) {
    const result = await check([flag, ...names, 'CRON_LOCK_DIR=do-not-print'])
    expect(result.status).toBe(1)
    expect(result.output).toContain('CRON_LOCK_DIR')
    expect(result.output).not.toContain('do-not-print')
    expect(
      (await check([flag, ...names.filter((n) => !n.includes('BENCHMARK_VERIFY'))])).status
    ).toBe(1)
  }
  expect((await check([...names, 'CRON_LOCK_DIR=legacy'])).status).toBe(0)
})

it('rejects divergent data roots instead of reporting an empty SSD', async () => {
  const { resolveStorageDataDir } = await import('../../api/_lib/local-data-root.js')
  const resolve = () => resolveStorageDataDir('CHIPS_SNAPSHOT_DATA_DIR', 'chips-snapshot')
  vi.stubEnv('CHIPS_SNAPSHOT_DATA_DIR', path.join(root, 'chips-snapshot', '/'))
  expect(resolve()).toBe(path.join(root, 'chips-snapshot'))
  vi.stubEnv('CHIPS_SNAPSHOT_DATA_DIR', path.join(root, 'legacy'))
  expect(resolve).toThrow('CHIPS_SNAPSHOT_DATA_DIR')
  vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '')
  expect(resolve()).toBe(path.join(root, 'legacy'))
})

const date = '2026-09-24'
const at = '2026-09-23T19:00:00.000Z'
const localToken = /^local:[a-f0-9]{64}$/
const stale = 'local:' + '0'.repeat(64)

// Sealed and content-addressed objects cannot be updated. Exercise their real
// create/read paths first, then try a mismatched version on the very same key.
async function assertSealed(store, key, payload) {
  const read = await store.readWithVersion(key)
  expect(read.versionToken).toMatch(localToken)
  expect(read.payload).toEqual(payload)
  await expect(store.writeIfVersion(key, payload, stale)).rejects.toMatchObject({
    code: 'VERSION_CONFLICT',
  })
  expect((await store.readWithVersion(key)).versionToken).toBe(read.versionToken)
}

it('seals local corporate action raw objects and captures with checked versions', async () => {
  const manifests = await import('../../api/_lib/corporate-action-manifests-store.js')
  const notices = await import('../../api/_lib/corporate-action-preannouncements-store.js')
  const raw = manifests.buildRawObject('{}', { contentType: 'json' })
  const rawStore = manifests.createCorporateActionManifestsStore()
  const { key } = await manifests.putRawObject(raw, { store: rawStore })
  await assertSealed(rawStore, key, raw)
  const capture = notices.buildCapture('[]')
  const store = notices.createCorporateActionPreannouncementsStore()
  const { objectKey } = await notices.putCapture(
    { market: 'twse', table: 'TWTC9U', capturedDate: date },
    capture,
    { store }
  )
  await assertSealed(store, objectKey, capture)
})

it('seals holdings evidence and close prices once on the SSD', async () => {
  const evidence = await import('../../api/_lib/holdings-evidence-store.js')
  const prices = await import('../../api/_lib/close-price-store.js')
  const store = evidence.createHoldingsEvidenceStore()
  const payload = evidence.buildHoldingsEvidencePayload({
    portfolioId: 'test',
    economicDate: date,
    sealedAt: at,
    runId: 'test',
    sourceKind: 'brain',
    sourceSha256: 'a'.repeat(64),
    rows: [],
  })
  const sealed = await evidence.sealHoldingsEvidence(payload, { store })
  expect(sealed.outcome).toBe('sealed')
  await assertSealed(store, sealed.sourceKey, payload)
  const close = {
    date,
    asOf: at,
    basis: 'shioaji-raw',
    prices: {},
    errors: [],
    meta: {
      source: 'test',
      sourceUniverse: 'test',
      collector: 'test',
      collectedAt: at,
      universeCount: 0,
      priceCount: 0,
      errorCount: 0,
      readOnly: { SHIOAJI_READONLY: 'true', SHIOAJI_ALLOW_ORDER: 'false' },
    },
  }
  const result = await prices.writeClosePricesCreateOnly(date, close)
  expect(result.outcome).toBe('sealed')
  await assertSealed(prices.closePriceStore, result.sourceKey, close)
})

it('persists the HPI head token in receipts and rejects an outdated writer', async () => {
  const { writeHead, readHead } = await import('../../api/_lib/holdings-price-index-store.js')
  const { headCell } = await import('../../api/_lib/hpi-runner/receipt.js')
  const opts = { resolvePolicyIdImpl: () => 'policy-test' }
  const head = {
    planHash: 'a'.repeat(64),
    latestObservationDate: '2026-09-22',
    latestRecordKind: 'candidate',
    latestRecordHash: 'b'.repeat(64),
    seriesId: 'c'.repeat(16),
    seriesStartDate: '2026-09-21',
    previousSeriesCount: 0,
    stalePending: false,
    updatedAt: at,
  }
  const first = await writeHead('canonical', 'test', head, null, opts)
  const read = await readHead('canonical', 'test', opts)
  expect(first.versionToken).toMatch(localToken)
  expect(headCell(read.payload, read.versionToken).versionToken).toBe(first.versionToken)
  const next = { ...head, latestObservationDate: '2026-09-23', latestRecordHash: 'd'.repeat(64) }
  const result = await writeHead('canonical', 'test', next, read.versionToken, opts)
  expect(result.versionToken).not.toBe(first.versionToken)
  await expect(
    writeHead('canonical', 'test', head, first.versionToken, opts)
  ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
})

it('binds the verified benchmark verdict to the actual local snapshot generation', async () => {
  const { writeBenchmarkSnapshotCas } =
    await import('../../api/_lib/benchmark-price-return-writer.js')
  const { normalizeBenchmarkSnapshot, buildPriceReturnLaneForTarget } =
    await import('../../api/_lib/benchmark-snapshots.js')
  const { benchmarkSnapshotStore: store, getBenchmarkSnapshotStoreKey } =
    await import('../../api/_lib/benchmark-snapshot-store.js')
  const { benchmarkVerifyStore: verifier, getBenchmarkVerdictKey } =
    await import('../../api/_lib/benchmark-verify-store.js')
  const { classifyStorageDate, buildBenchmarkVerdict, evaluateBenchmarkAdmission } =
    await import('../../api/_lib/benchmark-lane-verifier.js')
  const observation = { previous: '2026-09-22', target: '2026-09-23' }
  const rows = [
    { date: observation.previous, close: 100 },
    { date: observation.target, close: 102 },
  ]
  const { lane } = buildPriceReturnLaneForTarget({ rows, ...observation })
  const incoming = normalizeBenchmarkSnapshot({
    schemaVersion: 1,
    date,
    basis: 'total-return',
    inputBasis: 'adjusted',
    close: 101,
    prevClose: 100,
    returnPct: 1,
    fetchedAt: at,
  })
  const args = {
    incoming,
    lane,
    observation,
    identity: { releaseSha: 'a'.repeat(40), calendarFingerprint: null },
    wallClock: () => new Date(at),
  }
  expect((await writeBenchmarkSnapshotCas(args)).keyWritten).toBe(true)
  const key = getBenchmarkSnapshotStoreKey(date)
  const benchmark = await store.readWithVersion(key)
  await assertSealed(store, key, benchmark.payload)
  const classified = classifyStorageDate({ storageDate: date, benchmark, raw: { rows } })
  expect(classified.verdict).toBe('verified')
  const payload = buildBenchmarkVerdict(classified, { runId: 'test', checkedAt: at })
  const verdictKey = getBenchmarkVerdictKey(date)
  await verifier.writeIfVersion(verdictKey, payload, null)
  await assertSealed(verifier, verdictKey, payload)
  const verdict = await verifier.readWithVersion(verdictKey)
  expect(
    evaluateBenchmarkAdmission({ storageDate: date, benchmark, verdict, now: at }).admitted
  ).toBe(true)
  expect(await writeBenchmarkSnapshotCas(args)).toMatchObject({ keyWritten: true, preserved: true })
})
