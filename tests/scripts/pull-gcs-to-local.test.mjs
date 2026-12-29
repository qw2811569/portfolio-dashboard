// @vitest-environment node
import { createHash } from 'node:crypto'
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { STORAGE_KEYSPACES } from '../../api/_lib/storage-keyspace-registry.js'
import { readBrain, readBrainObject } from '../../api/_lib/brain-store.js'
import { readTrackedStocks } from '../../api/_lib/tracked-stocks-store.js'
import { readResearchIndex } from '../../api/_lib/research-store.js'
import { readAnalysisHistoryIndex } from '../../api/_lib/analysis-history-store.js'
import { runCli } from '../../scripts/pull-gcs-to-local.mjs'
import * as storage from '../../api/_lib/gcs-storage.js'

const sdkBucket = vi.hoisted(() => vi.fn())
vi.mock('@google-cloud/storage', () => ({
  Storage: class {
    customEndpoint = true
    baseUrl = 'https://storage.invalid'
    bucket = sdkBucket
  },
}))

const OLD = '2025-01-01T00:00:00.000Z'
const NOW = '2025-02-01T00:00:00.000Z'
const NEW = '2025-03-01T00:00:00.000Z'
const fake = 'SYNTHETIC_X'
const sha = (content) => createHash('sha256').update(content).digest('hex')
let home, root, backup, objects, gcs
const apply = () => ['--apply', '--backup-dir', backup]
const restore = () => ['--restore', backup]
const manifest = async () => JSON.parse(await readFile(path.join(backup, 'manifest.json'), 'utf8'))

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'pull-test-'))
  root = path.join(home, 'ssd')
  backup = path.join(home, 'backup')
  await mkdir(root)
  for (const { envPrefix } of STORAGE_KEYSPACES) vi.stubEnv('STORAGE_PRIMARY_' + envPrefix, 'gcs')
  for (const [key, value] of Object.entries({
    HOME: home,
    STORAGE_LOCAL_DATA_DIR: root,
    LOAD_LOCAL_DOTENV: '0',
    PD_STORAGE_LOCAL_ONLY: '0',
    CRON_LOCK_DIR: path.join(home, 'wrong-lock-dir'),
    GCS_BUCKET_PRIVATE: 'fixture-private',
    GCS_BUCKET_PUBLIC: 'fixture-public',
    GCS_BUCKET_ARCHIVE: 'fixture-archive',
  }))
    vi.stubEnv(key, value)
  objects = []
  const lookup = (name, key) => objects.find((o) => o.name === name && o.key === key)
  gcs = {
    async gcsListPrefix(name, prefix, { cursor }) {
      const all = objects.filter((o) => o.name === name && o.key.startsWith(prefix))
      const i = Number(cursor || 0)
      return {
        items: all.slice(i, i + 2).map(({ key, uploadedAt }) => ({ key, uploadedAt })),
        cursor: i + 2 < all.length ? String(i + 2) : null,
      }
    },
    async gcsReadWithVersion(name, key) {
      return { body: lookup(name, key).body, generation: '7' }
    },
    async gcsHead(name, key) {
      const { uploadedAt } = lookup(name, key)
      return { lastModified: uploadedAt === null ? null : new Date(uploadedAt), generation: '7' }
    },
  }
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(home, { recursive: true, force: true })
})

function remote(key, value = { code: fake }, uploadedAt = NOW, bucket = 'private') {
  objects.push({
    key,
    name: 'fixture-' + bucket,
    uploadedAt,
    body: Buffer.from(JSON.stringify(value)),
  })
}
async function local(relative, raw = '{}', time = OLD) {
  const file = path.join(root, relative)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, raw)
  await utimes(file, new Date(time), new Date(time))
  return file
}
async function digest(includeMetadata = false) {
  const hash = createHash('sha256')
  for (const entry of (await readdir(root, { recursive: true })).sort()) {
    const file = path.join(root, entry)
    const stat = await lstat(file)
    if (includeMetadata) hash.update(JSON.stringify([entry, stat.mode, stat.mtimeMs, stat.ctimeMs]))
    if (stat.isFile()) hash.update(entry).update(await readFile(file))
  }
  return hash.digest('hex')
}
async function run(argv = [], deps = {}) {
  const lines = []
  const code = await runCli(argv, { gcs, write: (line) => lines.push(line), ...deps })
  expect(lines).toHaveLength(1)
  const text = lines[0]
  for (const forbidden of [fake, home, 'fixture-', ...objects.map((o) => o.key)])
    expect(text).not.toContain(forbidden)
  return { code, text, result: argv.includes('md') ? null : JSON.parse(text) }
}

it('uses the registered store defaults and honors legacy and split last-success policies', async () => {
  for (const { envPrefix } of STORAGE_KEYSPACES)
    vi.stubEnv('STORAGE_PRIMARY_' + envPrefix, undefined)
  const defaults = await run()
  expect(defaults.code).toBe(0)
  expect(defaults.result.map((r) => r.primary)).toEqual(
    STORAGE_KEYSPACES.map((r) => r.effectivePrimaryDefault)
  )
  vi.stubEnv('STORAGE_PRIMARY_OPS_LAST_SUCCESS', 'gcs-only')
  const markers = async () =>
    (await run()).result
      .filter((r) => r.keyspace.startsWith('ops.last_success'))
      .map((r) => r.primary)
  expect(await markers()).toEqual(['gcs', 'gcs'])
  vi.stubEnv('STORAGE_PRIMARY_OPS_LAST_SUCCESS_PRIVATE', 'gcs')
  expect(await markers()).toEqual(['vercel', 'gcs'])
  vi.stubEnv('NODE_ENV', 'production')
  expect(await markers()).toEqual(['unconfigured', 'gcs'])
})

it('counts skipped sources without downloading shadows or changing their files', async () => {
  vi.stubEnv('STORAGE_PRIMARY_RESEARCH', 'local')
  vi.stubEnv('STORAGE_PRIMARY_NEWS_FEED', 'vercel')
  vi.stubEnv('STORAGE_SHADOW_READ_NEWS_FEED', 'true')
  const file = await local('research-index.json')
  remote('research-index.json')
  remote('news-feed/latest.json', [fake], NOW, 'public')
  remote('events.json')
  const read = vi.spyOn(gcs, 'gcsReadWithVersion')
  const head = vi.spyOn(gcs, 'gcsHead')
  for (const args of [[], apply()]) {
    const { code, result } = await run(args)
    expect(code).toBe(0)
    const row = (id) => result.find((r) => r.keyspace === id)
    expect(row('portfolio_events')).toMatchObject({ primary: 'gcs', add: 1, skipReason: null })
    for (const [id, primary, localCount] of [
      ['research', 'local', 1],
      ['news.feed', 'vercel', 0],
    ]) {
      expect(row(id)).toMatchObject({
        primary,
        localCount,
        localOnly: 0,
        gcsCount: 1,
        gcsLatest: NOW,
        add: 0,
        update: 0,
        skipReason: 'primary-not-gcs',
      })
    }
  }
  for (const spy of [read, head])
    expect(spy.mock.calls.map((call) => call[1])).toEqual(['events.json', 'events.json'])
  expect(await readFile(file, 'utf8')).toBe('{}')
  await expect(lstat(path.join(root, 'news-feed'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await manifest()).entries.map((e) => e.path)).toEqual(['events.json'])
})

it('honors local-only before planning and requires exact explicit exceptions', async () => {
  vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
  remote('research-index.json')
  remote('news-feed/latest.json', [fake], NOW, 'public')
  remote('holdings.json')
  const before = await digest(true)
  const skipped = await run(apply())
  expect(skipped.code).toBe(0)
  expect(skipped.result.reduce((n, row) => n + row.add, 0)).toBe(0)
  for (const row of skipped.result)
    expect(row).toMatchObject({ primary: 'local', skipReason: 'primary-not-gcs' })
  expect(await digest(true)).toBe(before)
  const include = ['--include-non-gcs', 'research,news.feed']
  for (const args of [include, [...apply(), ...include]]) {
    const { code, result } = await run(args)
    expect(code).toBe(0)
    expect(result.filter((r) => r.add).map((r) => r.keyspace)).toEqual(['research', 'news.feed'])
    expect(result.find((r) => r.keyspace === 'research')).toMatchObject({
      primary: 'local',
      skipReason: null,
    })
  }
  expect((await manifest()).entries).toHaveLength(2)
  await expect(lstat(path.join(root, 'holdings.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await run(restore())).code).toBe(0)
})

it('rejects unrecognized or ambiguous exceptions before listing', async () => {
  const list = vi.spyOn(gcs, 'gcsListPrefix')
  for (const ids of ['', '*', 'research,', 'research,research', 'RESEARCH', 'research,news.*'])
    expect((await run(['--include-non-gcs', ids])).code).toBe(2)
  expect((await run([...restore(), '--include-non-gcs', 'research'])).code).toBe(2)
  expect(list).not.toHaveBeenCalled()
})

it('covers every registered keyspace with a routed object and a local file', async () => {
  const keys = [
    'analysis-history-index.json',
    'snapshot/benchmark/2025-01-01.json',
    'snapshot/benchmark-verdict/2025-01-01.json',
    'strategy-brain.json',
    'chips-snapshot/2025-01-01.json',
    'close-price/supersessions/2025-01-01.json',
    'corporate-action-raw/fixture.json',
    'corporate-action-preannouncements/sample/index.json',
    'health/finmind-tier-health.json',
    'holdings-evidence/portfolios/sample/2025-01-01.json',
    'holdings-price-index/portfolios/sample/head.json',
    'holdings-price-index-shadow/portfolios/sample/head.json',
    'events.json',
    'holdings.json',
    'portfolio-lists/me.json',
    'portfolios/sample/snapshots/2025-01-01.json',
    'research-index.json',
    'silent-drop-log/2025-01/2025-01-01.json',
    'silent-drop-mutes.json',
    'tdcc-large-holder/tdcc-large-holder-snapshot.json',
    'telemetry-events.json',
    'snapshot/morning-note/2025-01-01.json',
    'last-success-collect-close.json',
    'target-prices/' + fake + '.json',
    'valuation/' + fake + '.json',
    'snapshot/brain/2025-01-01/item.json',
    'snapshot/portfolio-state/2025-01-01/sample/holdings.json',
    'snapshot/research/2025-01-01/research-index.json',
    'logs/daily-snapshot-2025-01.jsonl',
    'logs/morning-note-2025-01.jsonl',
    'logs/restore-rehearsal-2025-01.jsonl',
    'tracked-stocks/sample/latest.json',
    'ex-rights/latest.json',
  ]
  for (const key of keys) remote(key)
  for (const key of [
    'analyst-reports/' + fake + '.json',
    'daily-events/latest.json',
    'news-feed/latest.json',
    'news-feed/coverage/latest.json',
    'last-success-collect-news.json',
  ])
    remote(key, {}, NOW, 'public')
  remote('unregistered/' + fake + '.json')
  remote('holdings.json', {}, NOW, 'public')
  const { code, result } = await run()
  expect(code).toBe(0)
  expect(result.map((r) => r.keyspace)).toEqual(STORAGE_KEYSPACES.map((r) => r.keyspaceId))
  for (const row of result)
    expect(row, row.keyspace).toMatchObject({ primary: 'gcs', gcsCount: 1, add: 1, localCount: 0 })
  expect((await run(apply())).code).toBe(0)
  for (const row of (await run()).result)
    expect(row, row.keyspace).toMatchObject({ localCount: 1, unchanged: 1, add: 0 })
  expect(
    await readFile(path.join(root, 'close-price/supersessions/2025-01-01.json'), 'utf8')
  ).toContain(fake)
  expect(
    await readFile(path.join(root, 'corporate-actions/corporate-action-raw/fixture.json'), 'utf8')
  ).toContain(fake)
})

it('default and Markdown dry runs leave dates, permissions and bytes alone', async () => {
  await chmod(root, 0o755)
  await chmod(await local('research-index.json'), 0o644)
  await local('research__local-only.json', '{}', NEW)
  await local('research__same.json', '{}', NOW)
  await local('research__unknown.json')
  await local('research__newer.json', '{}', NEW)
  await local('research-index.json.gcsmeta')
  remote('research-index.json')
  remote('research/' + fake + '.json')
  remote('research/same.json')
  remote('research/newer.json')
  remote('research/unknown.json', { code: fake }, null)
  const before = await digest(true)
  const { code, result } = await run()
  expect(code).toBe(0)
  expect(result.find((r) => r.keyspace === 'research')).toMatchObject({
    gcsCount: 5,
    gcsLatest: NOW,
    localCount: 5,
    localOnly: 1,
    localLatest: NEW,
    add: 1,
    update: 1,
    conflict: 3,
  })
  expect(result.find((r) => r.keyspace === 'brain').skipReason).toBe('no-gcs-objects')
  expect((await run(['--dry-run', '--format', 'md'])).text).toContain('| research | gcs | 5 |')
  expect(await digest(true)).toBe(before)
  expect(await readdir(home)).toEqual(['ssd'])
})

it('uses PD-35 locks, backups, and six ordinary local-only readers, then restores the tree', async () => {
  const tracked = [{ code: fake, name: 'Synthetic' }]
  const original = '[ ]\n'
  await local('holdings.json', original)
  await local('holdings.json.gcsmeta', '{}')
  await local('news-feed/latest.json')
  await local('events.json.tombstone')
  remote('holdings.json', tracked)
  remote('events.json', [fake])
  remote('strategy-brain.json', { value: fake })
  remote('tracked-stocks/sample/latest.json', tracked)
  remote('research-index.json', [fake])
  remote('analysis-history-index.json', { reports: [fake] })
  remote('news-feed/latest.json', [fake], NOW, 'public')
  const before = await digest()
  const renameImpl = vi.fn(async (tmp, file) => {
    expect(path.dirname(tmp)).toBe(path.dirname(file))
    expect(await readdir(path.join(root, 'cron-locks'))).toContain('storage-' + sha(file) + '.lock')
    await rename(tmp, file)
  })
  const { code, result } = await run(apply(), { renameImpl })
  expect(code).toBe(0)
  expect(renameImpl).toHaveBeenCalledTimes(6)
  expect(result.find((r) => r.keyspace === 'portfolio_events').conflict).toBe(1)
  expect(await readFile(path.join(backup, 'holdings.json'), 'utf8')).toBe(original)
  expect(await readFile(path.join(backup, 'news-feed/latest.json'), 'utf8')).toBe('{}')
  const { entries } = await manifest()
  expect(entries[0]).toMatchObject({
    path: 'holdings.json',
    action: 'update',
    oldSha256: sha(original),
    newSha256: sha(JSON.stringify(tracked)),
    status: 'done',
  })
  expect(entries[1]).toMatchObject({ action: 'add', oldSha256: null })
  expect((await run(restore())).code).toBe(0)
  expect(await digest()).toBe(before)
  await rm(path.join(root, 'events.json.tombstone'))
  backup = path.join(home, 'second')
  expect((await run(apply())).code).toBe(0)
  vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
  expect(await readBrainObject('holdings.json')).toEqual(tracked)
  expect(await readBrainObject('events.json')).toEqual([fake])
  expect(await readBrain()).toEqual({ value: fake })
  expect((await readTrackedStocks('sample')).payload).toEqual(tracked)
  expect(await readResearchIndex()).toEqual([fake])
  expect(await readAnalysisHistoryIndex()).toEqual([fake])
})

it('preserves newer, tied, undated, identical and concurrently edited files', async () => {
  for (const [key, time, date] of [
    ['events.json', NEW, NOW],
    ['holdings.json', NOW, NOW],
    ['strategy-brain.json', OLD, null],
  ]) {
    await local(key, '{}', time)
    remote(key, { code: fake }, date)
  }
  await local('telemetry-events.json')
  remote('telemetry-events.json', {})
  remote('research-index.json')
  const read = gcs.gcsReadWithVersion
  gcs.gcsReadWithVersion = async (name, key) => {
    if (key === 'research-index.json') await local(key, '{}', NEW)
    return read(name, key)
  }
  const { code, result } = await run(apply())
  expect(code).toBe(0)
  expect(result.reduce((n, r) => n + r.conflict, 0)).toBe(4)
  const conflicts = path.join(backup, 'conflicts.json')
  expect((await lstat(conflicts)).mode & 0o777).toBe(0o600)
  expect(JSON.parse(await readFile(conflicts, 'utf8'))).toEqual([
    { keyspace: 'portfolio_events', path: 'events.json', reason: 'local-newer' },
    { keyspace: 'portfolio_holdings', path: 'holdings.json', reason: 'same-time' },
    { keyspace: 'brain', path: 'strategy-brain.json', reason: 'unknown-time' },
    { keyspace: 'research', path: 'research-index.json', reason: 'local-newer' },
  ])
  expect((await manifest()).entries).toEqual([])
})

it('stops at a failed rename without partial data and can restore the committed prefix', async () => {
  const old = await local('events.json')
  const before = await digest()
  for (const key of ['holdings.json', 'events.json', 'strategy-brain.json']) remote(key)
  const { code } = await run(apply(), {
    renameImpl: async (tmp, file) => {
      if (file === old) throw Error(fake)
      await rename(tmp, file)
    },
  })
  expect(code).toBe(4)
  expect((await manifest()).entries.map((e) => e.status)).toEqual(['done', 'pending'])
  expect(await readdir(root)).toEqual(expect.arrayContaining(['events.json', 'holdings.json']))
  expect(await readFile(old, 'utf8')).toBe('{}')
  expect((await readdir(root)).some((f) => f.endsWith('.tmp') || f === 'strategy-brain.json')).toBe(
    false
  )
  expect((await run(restore())).code).toBe(0)
  expect(await digest()).toBe(before)
})

it('skips changed additions and overwrites on restore and refuses corrupt backups', async () => {
  await local('events.json')
  remote('holdings.json')
  remote('events.json')
  expect((await run(apply())).code).toBe(0)
  for (const key of ['holdings.json', 'events.json']) await local(key, '[]')
  const before = await digest()
  expect(await run(restore())).toMatchObject({ code: 4, result: { skipped: [1, 2] } })
  expect(await digest()).toBe(before)
  await local('events.json', JSON.stringify({ code: fake }))
  await writeFile(path.join(backup, 'events.json'), 'bad')
  expect((await run(restore())).code).toBe(4)
  expect(await readFile(path.join(root, 'events.json'), 'utf8')).toContain(fake)
})
it('rejects missing, relative, nested and nonempty backup directories before accessing GCS', async () => {
  await mkdir(backup)
  await writeFile(path.join(backup, 'keep'), 'keep')
  gcs.gcsListPrefix = vi.fn()
  for (const argv of [
    ['--apply'],
    ['--apply', '--backup-dir', 'relative'],
    ['--restore', 'relative'],
    ['--apply', '--backup-dir', path.join(root, 'child')],
    apply(),
    ['--dry-run', ...apply()],
  ]) {
    expect((await run(argv)).code).toBe(2)
  }
  expect(gcs.gcsListPrefix).not.toHaveBeenCalled()
})
it('stops an initialized apply on the first mismatched generation and leaves it restorable', async () => {
  remote('events.json')
  const before = await digest()
  gcs.gcsHead = async () => ({ generation: '8', lastModified: new Date(NOW) })
  expect(await run(apply())).toMatchObject({
    code: 4,
    result: { error: 'migration-failed', stage: 'contract-mismatch', keyspace: 'portfolio_events' },
  })
  expect((await manifest()).entries).toEqual([])
  expect((await run(restore())).code).toBe(0)
  expect(await digest()).toBe(before)
})

it('reports first download failure after initialization as a restorable apply failure', async () => {
  remote('events.json')
  const before = await digest()
  gcs.gcsReadWithVersion = async () => {
    throw Error(fake)
  }
  expect((await run()).code).toBe(3)
  expect(await run(apply())).toMatchObject({
    code: 4,
    result: { error: 'migration-failed', stage: 'read', keyspace: 'portfolio_events' },
  })
  expect((await manifest()).entries).toEqual([])
  expect((await run(restore())).code).toBe(0)
  expect(await digest()).toBe(before)
})

it('restores from the append-only journal if interrupted before the final manifest', async () => {
  await local('events.json')
  const before = await digest()
  remote('events.json')
  remote('holdings.json')
  const headers = []
  const journal = path.join(backup, 'intents.jsonl')
  const result = await run(apply(), {
    renameImpl: async (tmp, file) => {
      headers.push(await manifest())
      const lines = (await readFile(journal, 'utf8')).trim().split('\n')
      expect(lines).toHaveLength(headers.length + 1)
      expect(JSON.parse(lines.at(-1))).toMatchObject({
        path: path.basename(file),
        status: 'pending',
      })
      await rename(tmp, file)
    },
  })
  expect(result.code).toBe(0)
  expect(headers[0]).toEqual(headers[1])
  expect(headers[0].journal).toBe('intents.jsonl')
  expect((await lstat(journal)).mode & 0o777).toBe(0o600)
  await writeFile(path.join(backup, 'manifest.json'), JSON.stringify(headers[0]))
  await writeFile(journal, '{"path":', { flag: 'a' })
  expect((await run(restore())).code).toBe(0)
  expect(await digest()).toBe(before)
})

it('sanitizes cloud errors before migration starts', async () => {
  gcs.gcsListPrefix = async () => {
    throw Error(home + '/fixture-private/' + fake)
  }
  expect(await run()).toMatchObject({ code: 3, text: '{"error":"gcs-read-failed"}' })
})

it('does not write through symlinks or restore paths outside the data tree', async () => {
  await symlink(home, path.join(root, 'news-feed'))
  remote('news-feed/latest.json', {}, NOW, 'public')
  expect((await run(apply())).code).toBe(4)
  const data = await manifest()
  data.entries.push({
    action: 'add',
    oldSha256: null,
    newSha256: sha('x'),
    path: '../keep',
    status: 'done',
  })
  await writeFile(path.join(home, 'keep'), 'x')
  await writeFile(path.join(backup, 'manifest.json'), JSON.stringify(data))
  expect((await run(restore())).code).toBe(4)
  expect(await readFile(path.join(home, 'keep'), 'utf8')).toBe('x')
})

it('loads only the deployment fixture and never creates a missing SSD during dry-run', async () => {
  const empty = path.join(home, 'absent')
  vi.stubEnv('DEPLOY_ENV_DIR', home)
  vi.stubEnv('LOAD_LOCAL_DOTENV', '1')
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', '')
  vi.stubEnv('STORAGE_PRIMARY_PORTFOLIO_HOLDINGS', '')
  vi.stubEnv('GCS_BUCKET_PRIVATE', '')
  await writeFile(
    path.join(home, '.env.local'),
    [
      'STORAGE_LOCAL_DATA_DIR="' + empty + '"',
      'GCS_BUCKET_PRIVATE=fixture-private',
      'STORAGE_PRIMARY_PORTFOLIO_HOLDINGS=vercel',
    ].join('\n')
  )
  remote('holdings.json')
  const { code, result } = await run()
  expect(code).toBe(0)
  expect(result.find((r) => r.keyspace === 'portfolio_holdings')).toMatchObject({
    primary: 'vercel',
    skipReason: 'primary-not-gcs',
    gcsCount: 1,
    add: 0,
    localCount: 0,
  })
  await expect(lstat(empty)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('keeps a restorable manifest on a mid-run cloud failure and restores without GCS', async () => {
  remote('holdings.json')
  remote('events.json')
  const read = gcs.gcsReadWithVersion
  gcs.gcsReadWithVersion = async (name, key) => {
    if (key === 'events.json') throw Error(fake)
    return read(name, key)
  }
  const before = await digest()
  expect((await run(apply())).code).toBe(4)
  expect((await manifest()).entries).toHaveLength(1)
  vi.stubEnv('GCS_BUCKET_PUBLIC', '')
  vi.stubEnv('GCS_BUCKET_PRIVATE', '')
  expect((await run(restore(), { gcs: {} })).code).toBe(0)
  expect(await digest()).toBe(before)
})

it('refuses aliased flat targets, traversal, and a redirected restore lock directory', async () => {
  remote('research/team/sub/item.json')
  remote('research/team__sub/item.json')
  expect((await run()).code).toBe(4)
  objects = []
  remote('snapshot/research/../unexpected.json')
  expect((await run()).code).toBe(4)
  objects = []
  remote('events.json')
  expect((await run(apply())).code).toBe(0)
  await rename(path.join(root, 'cron-locks'), path.join(root, 'former'))
  await symlink(home, path.join(root, 'cron-locks'))
  expect((await run(restore())).code).toBe(4)
  expect(await readFile(path.join(root, 'events.json'), 'utf8')).toContain(fake)
})

it('keeps last-success text markers and append logs byte-for-byte', async () => {
  for (const [key, bucket, text] of [
    ['last-success/daily-snapshot/2025-01-01.txt', 'archive', 'ok\n'],
    ['last-success/collect-close/2025-01-01.txt', 'private', 'ready\n'],
    ['logs/morning-note-2025-01.jsonl', 'private', '{"n":1}\n{"n":2}\n'],
  ]) {
    remote(key, null, NOW, bucket)
    objects.at(-1).body = Buffer.from(text)
  }
  const { code, result } = await run(apply())
  expect(code).toBe(0)
  expect(result.find((r) => r.keyspace === 'ops.last_success_private').add).toBe(2)
  for (const { key, body } of objects) expect(await readFile(path.join(root, key))).toEqual(body)
})

it('keeps permissions on update and restore and inherits parent permissions on add', async () => {
  const file = await local('events.json')
  await chmod(file, 0o640)
  await chmod(root, 0o750)
  const { uid, gid } = await lstat(file)
  remote('events.json')
  remote('holdings.json')
  remote('news-feed/latest.json', {}, NOW, 'public')
  expect((await run(apply())).code).toBe(0)
  const mode = async (file) => (await lstat(file)).mode & 0o777
  expect(await mode(file)).toBe(0o640)
  expect(await lstat(file)).toMatchObject({ uid, gid })
  expect(await mode(path.join(root, 'holdings.json'))).toBe(0o640)
  expect(await mode(path.join(root, 'news-feed/latest.json'))).toBe(0o640)
  expect(await mode(path.join(backup, 'events.json'))).toBe(0o600)
  expect(await mode(path.join(backup, 'manifest.json'))).toBe(0o600)
  await chmod(file, 0o600)
  expect((await run(restore())).code).toBe(0)
  expect(await mode(file)).toBe(0o640)
  expect(await lstat(file)).toMatchObject({ uid, gid })
})

it('accepts a replacement SSD directory at the same realpath only with its apply marker', async () => {
  await local('holdings.json')
  remote('holdings.json')
  const before = await digest()
  expect((await run()).code).toBe(0)
  expect(await readdir(root)).toEqual(['holdings.json'])
  expect((await run(apply())).code).toBe(0)
  const original = path.join(home, 'former')
  await rename(root, original)
  await cp(original, root, { recursive: true })
  expect((await lstat(root)).ino).not.toBe((await lstat(original)).ino)
  expect((await run(restore())).code).toBe(0)
  expect(await digest()).toBe(before)
})

it('refuses a copied marker at another realpath and a missing or mismatched marker before restore', async () => {
  remote('events.json')
  expect((await run(apply())).code).toBe(0)
  const other = path.join(home, 'copy')
  await cp(root, other, { recursive: true })
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', other)
  expect((await run(restore())).code).toBe(4)
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', root)
  const marker = (await readdir(root)).find((name) => name.startsWith('.pd38-identity'))
  expect(marker).toBeTruthy()
  const file = path.join(root, marker)
  const id = (await readFile(file, 'utf8')).trim()
  expect(id).toMatch(/^[0-9a-f-]{36}$/u)
  expect(JSON.stringify(await manifest())).toContain(id)
  expect(JSON.stringify(await manifest())).not.toContain(root)
  await writeFile(file, 'mismatch')
  expect((await run(restore())).code).toBe(4)
  await rm(file)
  expect((await run(restore())).code).toBe(4)
  expect(await readFile(path.join(root, 'events.json'), 'utf8')).toContain(fake)
})

it('reports differing append logs and invalid JSON as conflicts, then continues', async () => {
  const log = 'logs/daily-snapshot-2025-01.jsonl'
  const file = await local(log, '{"local":true}\n')
  remote(log, { remote: true })
  remote('holdings.json', null)
  remote('events.json')
  objects.at(-1).body = Buffer.from('{')
  remote('strategy-brain.json')
  for (const args of [[], apply()]) {
    const { code, result } = await run(args)
    expect(code).toBe(0)
    for (const id of ['daily_snapshot_log', 'portfolio_holdings', 'portfolio_events']) {
      expect(result.find((r) => r.keyspace === id)).toMatchObject({
        conflict: 1,
        update: 0,
        add: 0,
      })
    }
    expect(result.find((r) => r.keyspace === 'brain').add).toBe(1)
  }
  expect(await readFile(file, 'utf8')).toBe('{"local":true}\n')
  expect((await manifest()).entries.map((e) => e.path)).toEqual(['strategy-brain.json'])
})

it('marks an unconfigured archive even when private markers exist', async () => {
  vi.stubEnv('GCS_BUCKET_ARCHIVE', '')
  remote('last-success-collect-close.json')
  const { result } = await run()
  expect(result.find((r) => r.keyspace === 'ops.last_success_private')).toMatchObject({
    gcsCount: 1,
    skipReason: 'archive-not-configured',
  })
})
it('reports only trusted phase and keyspace on a write failure', async () => {
  remote('events.json')
  const { code, result } = await run(apply(), {
    renameImpl: async () => {
      throw Error(home + fake)
    },
  })
  expect(code).toBe(4)
  expect(result).toEqual({
    error: 'migration-failed',
    stage: 'write',
    keyspace: 'portfolio_events',
  })
})

it('keeps independent backup markers across a partial restore and retry', async () => {
  const before = await digest()
  remote('events.json')
  const firstBackup = backup
  expect((await run(apply())).code).toBe(0)
  backup = path.join(home, 'second')
  remote('holdings.json')
  expect((await run(apply())).code).toBe(0)
  const markers = async () =>
    (await readdir(root)).filter((name) => name.startsWith('.pd38-identity-'))
  expect(await markers()).toHaveLength(2)
  await local('holdings.json', '[]')
  expect(await run(restore())).toMatchObject({ code: 4, result: { skipped: [1] } })
  expect(await markers()).toHaveLength(2)
  await local('holdings.json', JSON.stringify({ code: fake }))
  expect((await run(restore())).code).toBe(0)
  expect(await markers()).toHaveLength(1)
  backup = firstBackup
  expect((await run(restore())).code).toBe(0)
  expect(await digest()).toBe(before)
})

it('counts all dry-run contract mismatches by keyspace without writing anything', async () => {
  await local('research-index.json')
  remote('research-index.json')
  remote('research/' + fake + '.json')
  remote('holdings.json')
  remote('events.json')
  remote('strategy-brain.json')
  gcs.gcsHead = vi.fn(async (_name, key) => {
    if (key === 'holdings.json') return null
    if (key === 'events.json') return { generation: '7', lastModified: new Date(NEW) }
    return { generation: key === 'strategy-brain.json' ? 7 : '8', lastModified: new Date(NOW) }
  })
  const before = await digest(true)
  const { code, result } = await run()
  expect(code).toBe(3)
  expect(gcs.gcsHead).toHaveBeenCalledTimes(5)
  const row = (id) => result.find((r) => r.keyspace === id)
  expect(row('research')).toMatchObject({ 'contract-mismatch': 2, add: 0, update: 0 })
  expect(row('portfolio_holdings')['contract-mismatch']).toBe(1)
  expect(row('portfolio_events')['contract-mismatch']).toBe(1)
  expect(row('brain')).toMatchObject({ 'contract-mismatch': 0, add: 1 })
  const md = await run(['--dry-run', '--format', 'md'])
  expect(md.code).toBe(3)
  expect(md.text).toContain('contract-mismatch')
  expect(await digest(true)).toBe(before)
  expect(await readdir(home)).toEqual(['ssd'])
})

it('uses the real gcs-storage list, versioned read and head contract with only the SDK mocked', async () => {
  await local('holdings.json')
  const fixture = [
    { name: 'holdings.json', metadata: { updated: NOW, generation: '9007199254740993' } },
    { name: 'events.json', metadata: { updated: NEW, generation: 42 } },
  ]
  const getFiles = vi.fn(async ({ pageToken }) =>
    pageToken === 'next'
      ? [[fixture[1]], null, {}]
      : [[fixture[0]], { pageToken: 'next' }, { nextPageToken: 'next' }]
  )
  const getMetadata = vi.fn(async (key) => [fixture.find((f) => f.name === key).metadata])
  const download = vi.fn(async (key, opts) => {
    expect(opts).toEqual({ generation: fixture.find((f) => f.name === key).metadata.generation })
    return [Buffer.from('[]')]
  })
  const file = vi.fn((key, opts) => ({
    getMetadata: () => getMetadata(key),
    download: () => download(key, opts),
  }))
  const name = 'fixture-private'
  sdkBucket.mockImplementation((bucket) =>
    bucket === name ? { getFiles, file } : { getFiles: async () => [[], null, {}] }
  )
  const first = await storage.gcsListPrefix(name, '', { limit: 1 })
  expect(first).toMatchObject({
    items: [{ key: 'holdings.json', uploadedAt: NOW }],
    cursor: 'next',
  })
  expect(getFiles).toHaveBeenCalledWith({
    prefix: '',
    pageToken: undefined,
    maxResults: 1,
    autoPaginate: false,
  })
  const last = await storage.gcsListPrefix(name, '', { cursor: first.cursor })
  expect(last).toMatchObject({ items: [{ key: 'events.json', uploadedAt: NEW }], cursor: null })
  expect(getFiles).toHaveBeenLastCalledWith({
    prefix: '',
    pageToken: 'next',
    maxResults: 1000,
    autoPaginate: false,
  })
  for (const { name: key, metadata } of fixture) {
    const read = await storage.gcsReadWithVersion(name, key)
    expect(Buffer.isBuffer(read.body)).toBe(true)
    expect(read.generation).toBe(metadata.generation)
    const head = await storage.gcsHead(name, key)
    expect(head.generation).toBe(metadata.generation)
    expect(head.lastModified).toBeInstanceOf(Date)
    expect(head.lastModified.toISOString()).toBe(metadata.updated)
  }
  const before = await digest(true)
  for (const args of [[], apply()]) {
    getFiles.mockClear()
    getMetadata.mockClear()
    download.mockClear()
    const { code, result } = await run(args, { gcs: undefined })
    expect(code).toBe(0)
    expect(getFiles).toHaveBeenCalledTimes(2)
    expect(getMetadata.mock.calls.flat()).toEqual([
      'holdings.json',
      'holdings.json',
      'events.json',
      'events.json',
    ])
    expect(download).toHaveBeenCalledTimes(2)
    expect(result.find((r) => r.keyspace === 'portfolio_holdings')).toMatchObject({
      gcsLatest: NOW,
      update: 1,
    })
    expect(result.find((r) => r.keyspace === 'portfolio_events')).toMatchObject({
      gcsLatest: NEW,
      add: 1,
    })
    if (!args.length) expect(await digest(true)).toBe(before)
  }
  expect(await readFile(path.join(root, 'holdings.json'), 'utf8')).toBe('[]')
  expect(await readFile(path.join(root, 'events.json'), 'utf8')).toBe('[]')
})

it('syncs the temporary data before rename and the parent immediately after, failing closed on sync error', async () => {
  const file = await local('holdings.json')
  remote('holdings.json')
  const dirHandle = await open(root, 'r')
  const proto = Object.getPrototypeOf(dirHandle)
  const directory = await dirHandle.stat()
  await dirHandle.close()
  const sync = proto.sync
  const trace = []
  let fail = true
  const spy = vi.spyOn(proto, 'sync').mockImplementation(async function () {
    const stat = await this.stat()
    if (stat.isFile() && stat.size === objects[0].body.length) {
      if (fail) throw Error(fake)
      trace.push('data')
    } else if (stat.isDirectory() && stat.ino === directory.ino) trace.push('root')
    else trace.push('other')
    await sync.call(this)
  })
  try {
    const renameImpl = vi.fn(async (tmp, dest) => {
      trace.push('rename')
      await rename(tmp, dest)
    })
    expect(await run(apply(), { renameImpl })).toMatchObject({
      code: 4,
      result: { stage: 'write' },
    })
    expect(renameImpl).not.toHaveBeenCalled()
    expect(await readFile(file, 'utf8')).toBe('{}')
    expect((await manifest()).entries[0].status).toBe('pending')
    expect((await run(restore())).code).toBe(0)
    fail = false
    backup = path.join(home, 'retry')
    expect((await run(apply(), { renameImpl })).code).toBe(0)
    const index = trace.indexOf('rename')
    expect(trace.slice(index - 1, index + 2)).toEqual(['data', 'rename', 'root'])
  } finally {
    spy.mockRestore()
  }
})
