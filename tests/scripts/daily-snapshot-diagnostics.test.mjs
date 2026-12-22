// @vitest-environment node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runCron } from '../../scripts/cron/run-cron.mjs'
import { privateLogger } from '../../scripts/cron/diagnostics.mjs'
import { resolveWorkspaceRoot } from '../../scripts/lib/workspace-root.mjs'
import { extractPortfolioStateFromBackup } from '../../api/_lib/daily-snapshot.js'
import { snapshotFiles } from '../../scripts/cron/snapshot-files.mjs'

const now = new Date('2026-12-18T22:10:00+08:00')
const secret = 'PRIVATE_FIXTURE'
let root
let stderr

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), secret + '-'))
  vi.stubEnv('HOME', root)
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', root)
  vi.stubEnv('WORKSPACE_ROOT', root)
  vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('offline')
    })
  )
  stderr = ''
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    stderr += chunk
    return true
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  fs.rmSync(root, { recursive: true, force: true })
})

async function failsWith(description, execute, job = 'daily-snapshot') {
  expect(await runCron([job], { now, execute })).toBe(4)
  // Only the scheduler's fixed day may contain digits. Check retries too.
  const output = stderr.replaceAll(job + ' 2026-12-18 ', job + ' ')
  expect(output).not.toMatch(/[/\\]|\d/)
  expect(output).not.toContain(secret)
  expect(output).toContain(job + ' name=Error code=')
  const last = output.trimEnd().split('\n').at(-1)
  expect(last.replace(/ code=[A-Z_]+ /, ' ')).toBe(job + ' name=Error message=' + description)
  expect(fetch).not.toHaveBeenCalled()
}

it.each([
  ['server holdings', []],
  ['research-index', ['holdings']],
  ['strategy-brain', ['holdings', 'research-index']],
  ['analysis-history-index', ['holdings', 'research-index', 'strategy-brain']],
])('reports missing %s through the SSD worker', async (input, files) => {
  for (const file of files) {
    const value = file === 'holdings' ? [{ code: '987654', name: secret }] : {}
    fs.writeFileSync(path.join(root, file + '.json'), JSON.stringify(value))
  }
  await failsWith('missing input: ' + input)
  expect(stderr.match(/daily-snapshot warn /g)).toHaveLength(3)
  expect(stderr.match(new RegExp('message=missing input: ' + input + '\\n', 'g'))).toHaveLength(4)
})

it('identifies a symlink launch without disclosing its entry path', async () => {
  vi.stubEnv('WORKSPACE_ROOT', '')
  const entry = path.join(root, '987654.json')
  fs.symlinkSync(root, entry)
  await failsWith('missing config: WORKSPACE_ROOT', () => {
    // SSD-only mode derives the root from the data directory. Only legacy hosts reach this error.
    vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '')
    return resolveWorkspaceRoot(import.meta.url, 1, entry)
  })
})

it('identifies absent backup storage', async () => {
  await failsWith('missing input: backup storage', () => extractPortfolioStateFromBackup({}))
})

it('identifies the nested SSD resolver input', async () => {
  await failsWith('missing config: local data directory', () => snapshotFiles(''))
})

// Legacy backends cannot pass the SSD gate. Replay their errors at runCron's
// execute boundary, without enabling cloud access or changing exit semantics.
it.each([
  ['missing required artifact: /private/987654.json', 'missing input: snapshot artifact'],
  [
    'PUB_BLOB_READ_WRITE_TOKEN is required for public store reads',
    'missing config: PUB_BLOB_READ_WRITE_TOKEN',
  ],
  [
    'BLOB_READ_WRITE_TOKEN is required for daily snapshot worker',
    'missing config: BLOB_READ_WRITE_TOKEN',
  ],
  [
    'BLOB_READ_WRITE_TOKEN is required for daily snapshot retention',
    'missing config: BLOB_READ_WRITE_TOKEN',
  ],
  [
    'GCS_BUCKET_PRIVATE is required for snapshot-portfolios GCS reads',
    'missing config: GCS_BUCKET_PRIVATE',
  ],
  [
    'STORAGE_LOCAL_DATA_DIR is required for snapshot-portfolios local reads',
    'missing config: STORAGE_LOCAL_DATA_DIR',
  ],
  ['checkpoint payload missing storage key or wrong type', 'missing input: checkpoint storage'],
  [
    '[hybrid-store] dataDir is required for createFlatDataPathResolver',
    'missing config: local data directory',
  ],
  ['[local-json-store] local key is required', 'missing input: local storage key'],
  ['cron-lock: name required', 'missing input: lock name'],
  ['[snapshot-brain-store] relativePath is required', 'missing input: brain object path'],
  [
    '[snapshot-portfolio-state-store] relativePath is required',
    'missing input: portfolio state path',
  ],
  ['[snapshot-portfolio-state-store] portfolioId is required', 'missing input: portfolio ID'],
  ['[snapshot-research-store] portfolioId is required', 'missing input: portfolio ID'],
  ['portfolioId is required', 'missing input: portfolio ID'],
  ['[last-success-store] scope is required', 'missing input: last success scope'],
  ['[append-log-store] key is required', 'missing input: log key'],
  ['[append-log-store] append line is required', 'missing input: log line'],
  ['[append-log-store] Unsupported keyspace "<missing>"', 'missing input: log keyspace'],
  ['[gcs-storage] bucket name is required', 'missing config: GCS bucket'],
  ['GCS bucket is required for snapshot.brain writes', 'missing config: GCS bucket'],
  [
    '[close-price-store] GCS bucket is required for close_price.daily',
    'missing config: GCS bucket',
  ],
  ['blob pathname is required for signing', 'missing input: blob pathname'],
  ['blob expiresAt is required for signing', 'missing input: blob expiration'],
  ['[prefix-store] vercelPrefix is required', 'missing config: Vercel prefix'],
  ['[prefix-store] gcsPrefix is required', 'missing config: GCS prefix'],
  ['[prefix-store] key is required', 'missing input: storage key'],
  ['[singleton-store] descriptor key is required', 'missing input: storage descriptor key'],
  ['[snapshot-brain-store] resolveStoragePolicy is required', 'missing config: storage policy'],
  [
    '[benchmark-snapshot-store] envPrefix is required',
    'missing config: storage environment prefix',
  ],
  ['[close-price-store] localPath is required', 'missing config: local storage path'],
  ['[close-price-store] vercelKey is required', 'missing config: Vercel key'],
  ['[close-price-store] gcsKey is required', 'missing config: GCS key'],
  ['[close-price-store] prices.987654.ts is required', 'missing input: close price timestamp'],
  ['[close-price-store] prices.987654.exchange is required', 'missing input: close price exchange'],
  ['[close-price-store] payload.asOf is required', 'missing input: close price asOf'],
  ["[close-price-store] prices.987654 is missing 'close'", 'missing input: close price field'],
  [
    "[close-price-store] meta.universeCoverage 'partial' needs at least one missing portfolio",
    'invalid input: close price coverage',
  ],
  [
    "[close-price-store] meta.universeCoverage 'complete' cannot list missing portfolios",
    'invalid input: close price coverage',
  ],
  ['unrecognized required dependency', 'required input missing'],
])('redacts %s', async (message, description) => {
  await failsWith(description, () => {
    throw new Error(message + ' ' + root + '/987654 ' + secret)
  })
})

it('keeps checkpoint fallback warnings separate from the final failure', async () => {
  await failsWith('required input missing', () => {
    const logger = privateLogger('daily-snapshot')
    logger.warn(
      `[snapshot-worker] local checkpoint at ${root}/latest.json is unreadable (checkpoint payload missing storage key or wrong type); falling back to server synthesis`
    )
    logger.warn(
      `[snapshot-worker] local checkpoint at ${root}/latest.json is missing holdings keys (987654); falling back to server synthesis`
    )
    throw new Error('another required dependency')
  })
  expect(stderr).toContain('message=missing input: checkpoint storage\n')
  expect(stderr).toContain('message=missing input: checkpoint holdings\n')
})

it('leaves other jobs alone', async () => {
  await failsWith(
    'required input missing',
    () => {
      throw new Error('WORKSPACE_ROOT is required when launching through a symlinked path')
    },
    'compute-valuations'
  )
})
