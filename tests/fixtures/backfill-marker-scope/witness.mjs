import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect } from 'vitest'
const PREVIOUS = '2026-10-09T01:00:00.000Z'
const good = { holdings: [{ code: '2330', qty: 1, cost: 100, price: 100 }] }
export function witness(config = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'snapshot-http-outcome-'))
  const initialMarker = JSON.stringify(
    config.initialMarker || {
      job: 'snapshot-portfolios',
      lastSuccessAt: PREVIOUS,
      lastAttemptAt: PREVIOUS,
      lastAttemptStatus: config.previousStatus || 'success',
    }
  )
  try {
    writeFileSync(
      path.join(root, 'config.json'),
      JSON.stringify({
        ids: ['me', 'other'],
        holdings: { me: good, other: good },
        ...config,
      })
    )
    writeFileSync(path.join(root, 'marker.json'), initialMarker)
    const child = spawnSync(
      process.execPath,
      [
        config.backfill
          ? 'tests/fixtures/backfill-marker-scope/child.mjs'
          : 'tests/fixtures/snapshot-http-outcome/child.mjs',
      ],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        timeout: 20000,
        env: {
          // Do not inherit real storage/auth/proxy credentials into the isolated child.
          PATH: process.env.PATH,
          HOME: root,
          TZ: 'UTC',
          SNAPSHOT_HTTP_WITNESS_ROOT: root,
          CRON_LOCK_DIR: path.join(root, 'locks'),
          BLOB_READ_WRITE_TOKEN: 'fixture',
          BLOB_SIGNING_SECRET: 'fixture-signing',
          CRON_SECRET: config.noSecret ? '' : 'fixture-cron',
          PODCAST_SKIP_DOTENV: '1',
          STORAGE_PRIMARY_SNAPSHOT_PORTFOLIO_STATE: 'vercel',
          STORAGE_SHADOW_READ_SNAPSHOT_PORTFOLIO_STATE: 'false',
          STORAGE_LOCAL_DATA_DIR: path.join(root, 'data'),
        },
      }
    )
    expect(child.error, child.stderr).toBeUndefined()
    expect(child.status, child.stderr).toBe(config.backfill && config.expectFailure ? 1 : 0)
    const read = (file) => JSON.parse(readFileSync(path.join(root, file), 'utf8'))
    const markerBytes = readFileSync(path.join(root, 'marker.json'), 'utf8')
    const snapshots = readdirSync(root)
      .filter((name) => name.startsWith('snapshot-'))
      .map(read)
    const result = {
      ...read('response.json'),
      marker: JSON.parse(markerBytes),
      markerUnchanged: markerBytes === initialMarker,
      snapshots,
      deepScan: read('deep-scan.json'),
      health: read('health.json').checks.find(
        (check) => check.id === 'cron-marker-snapshot-portfolios'
      ),
      events: readFileSync(path.join(root, 'io.jsonl'), 'utf8').trim().split('\n').map(JSON.parse),
    }
    expect(JSON.stringify(result.body)).not.toContain('DO_NOT_SERIALIZE')
    expect(JSON.stringify(result.body)).not.toContain('fixture.invalid')
    return result
  } finally {
    // Parent cleanup also runs when child fails/times out, independent of child teardown.
    rmSync(root, { recursive: true, force: true })
  }
}
