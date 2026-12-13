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
