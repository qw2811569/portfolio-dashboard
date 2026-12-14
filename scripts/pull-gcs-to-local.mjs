#!/usr/bin/env node
import { createHash, randomUUID } from 'node:crypto'
import {
  chmod,
  chown,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  unlink,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { loadDotEnvLocal } from './vercel-api-server-runtime.mjs'
import { gcsHead, gcsListPrefix, gcsReadWithVersion } from '../api/_lib/gcs-storage.js'
import { STORAGE_KEYSPACES } from '../api/_lib/storage-keyspace-registry.js'
import { withLocalWriteLock } from '../api/_lib/local-write-lock.js'
import {
  createFlatDataPathResolver,
  createNestedDataPathResolver,
  getTombstonePath,
  walkLocalFiles,
} from '../api/_lib/local-json-store.js'

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const invalid = () => {
  throw new Error('invalid input')
}

function options(argv) {
  const { values, tokens } = parseArgs({
    args: argv,
    tokens: true,
    options: {
      'dry-run': { type: 'boolean' },
      apply: { type: 'boolean' },
      restore: { type: 'string' },
      'backup-dir': { type: 'string' },
      format: { type: 'string', default: 'json' },
    },
  })
  const backup = values.restore ?? values['backup-dir']
  if (
    values.restore === '' ||
    tokens.length !== new Set(tokens.map((t) => t.name)).size ||
    [values.apply, values.restore !== undefined, values['dry-run']].filter(Boolean).length > 1 ||
    !!values.apply !== (values['backup-dir'] !== undefined) ||
    (backup !== undefined && !path.isAbsolute(backup)) ||
    !['json', 'md'].includes(values.format)
  )
    invalid()
  return {
    mode: values.apply ? 'apply' : values.restore ? 'restore' : 'dry-run',
    backup,
    format: values.format,
  }
}

function pattern(template) {
  const parts = template.split(/(\*\*|\*)/u).map((part) => {
    if (part === '**') return '.+'
    if (part === '*') return '[^/]+'
    return part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  })
  return new RegExp('^' + parts.join('') + '$', 'u')
}

async function makeRoutes() {
  const brain = await import('../api/_lib/brain-store.js')
  const { createHoldingsPriceIndexStore } =
    await import('../api/_lib/holdings-price-index-store.js')
  const { getLastSuccessScopeDescriptor } = await import('../api/_lib/last-success-store.js')
  const { APPEND_LOG_KEYSPACES } = await import('../api/_lib/append-log-store.js')
  // Resolver constructors tighten directory permissions. Project onto a nonexistent
  // root so even a dry run cannot chmod the real SSD or its subdirectories.
  const virtualRoot = path.join(os.tmpdir(), randomUUID())
  const flat = createFlatDataPathResolver(virtualRoot)
  const nested = createNestedDataPathResolver(virtualRoot)
  const routes = []

  // Templates declare ownership only. Derive both inventory patterns and actual
  // destinations from the same adapter, including special roots and flat keys.
  function hybrid(store, ...templates) {
    function describe(key) {
      const env = process.env
      try {
        // Only use this environment for the synchronous descriptor call.
        process.env = { STORAGE_LOCAL_DATA_DIR: virtualRoot, PD_STORAGE_LOCAL_ONLY: '1' }
        return store.resolveDescriptor(key)
      } finally {
        process.env = env
      }
    }
    for (const template of templates) {
      const d = describe(template)
      const prefix = d.gcsKey.slice(0, d.gcsKey.length - template.length)
      if (prefix + template !== d.gcsKey) invalid()
      routes.push({
        id: d.keyspace,
        bucket: d.bucketClass,
        remote: pattern(d.gcsKey),
        local: pattern(path.relative(virtualRoot, d.localFilePath)),
        resolve: (key) =>
          path.relative(virtualRoot, describe(key.slice(prefix.length)).localFilePath),
      })
    }
  }
  hybrid(
    (await import('../api/_lib/analysis-history-store.js')).analysisHistoryStore,
    'analysis-history-index.json',
    'analysis-history/**.json'
  )
  hybrid(
    (await import('../api/_lib/benchmark-snapshot-store.js')).benchmarkSnapshotStore,
    'snapshot/benchmark/*.json'
  )
  hybrid(
    (await import('../api/_lib/benchmark-verify-store.js')).benchmarkVerifyStore,
    'snapshot/benchmark-verdict/*.json',
    'snapshot/benchmark-verify/**.json'
  )
  hybrid(brain.brainStore, 'strategy-brain.json', 'persistent-state-backup/strategy-brain/**.json')
  hybrid(brain.portfolioEventsStore, 'events.json', 'persistent-state-backup/events/**.json')
  hybrid(
    brain.portfolioHoldingsStore,
    'holdings.json',
    'holdings-backup/**.json',
    'persistent-state-backup/holdings/**.json'
  )
  hybrid((await import('../api/_lib/chips-snapshot-store.js')).chipsSnapshotStore, '*.json')
  hybrid(
    (await import('../api/_lib/close-price-store.js')).closePriceStore,
    'close-price/*.json',
    'close-price/supersessions/*.json'
  )
  hybrid(
    (
      await import('../api/_lib/corporate-action-manifests-store.js')
    ).createCorporateActionManifestsStore(),
    'corporate-action-manifests/**.json',
    'corporate-action-raw/*.json'
  )
  hybrid(
    (
      await import('../api/_lib/corporate-action-preannouncements-store.js')
    ).createCorporateActionPreannouncementsStore(),
    'corporate-action-preannouncements/**.json'
  )
  hybrid(
    (await import('../api/_lib/finmind-health-store.js')).finmindHealthStore,
    'finmind-tier-health.json'
  )
  hybrid(
    (await import('../api/_lib/holdings-evidence-store.js')).createHoldingsEvidenceStore(),
    'holdings-evidence/portfolios/**.json'
  )
  hybrid(createHoldingsPriceIndexStore('canonical'), 'holdings-price-index/**.json')
  hybrid(createHoldingsPriceIndexStore('shadow'), 'holdings-price-index-shadow/**.json')
  hybrid(
    (await import('../api/_lib/portfolio-snapshots-store.js')).portfolioSnapshotsStore,
    'portfolios/*/snapshots/*.json'
  )
  hybrid(
    (await import('../api/_lib/research-store.js')).researchStore,
    'research-index.json',
    'research/**.json',
    'brain-proposals/*.json'
  )
  hybrid((await import('../api/_lib/silentDropLog.js')).silentDropStore, 'silent-drop-log/**.json')
  hybrid(
    (await import('../api/_lib/silent-drop-mute-store.js')).silentDropMuteStore,
    'silent-drop-mutes.json'
  )
  hybrid(
    (await import('../api/_lib/tdcc-cache-store.js')).tdccCacheStore,
    'tdcc-large-holder-snapshot.json'
  )
  hybrid((await import('../api/_lib/telemetry-store.js')).telemetryStore, 'telemetry-events.json')

  function direct(id, template, bucket = 'private', resolver = nested) {
    const resolve = (key) => path.relative(virtualRoot, resolver(key))
    routes.push({
      id,
      bucket,
      resolve,
      remote: pattern(template),
      local: pattern(resolve(template)),
    })
  }
  direct('report.analyst_reports', 'analyst-reports/*.json', 'public')
  direct('event.daily_events', 'daily-events/latest.json', 'public')
  direct('snapshot.morning_note', 'snapshot/morning-note/*.json')
  direct('news.feed', 'news-feed/latest.json', 'public')
  direct('news.feed.coverage', 'news-feed/coverage/latest.json', 'public')
  direct('target_prices.singleton', 'target-prices/*.json')
  direct('valuation.singleton', 'valuation/*.json')
  direct('snapshot.brain', 'snapshot/brain/**.json')
  direct('snapshot.portfolio_state', 'snapshot/portfolio-state/**.json')
  direct('snapshot.research', 'snapshot/research/**.json')
  direct('portfolio.tracked-stocks', 'tracked-stocks/*/latest.json', 'private', flat)
  for (const { id, keyPattern } of Object.values(APPEND_LOG_KEYSPACES)) {
    routes.push({
      id,
      bucket: 'private',
      remote: keyPattern,
      local: keyPattern,
      resolve: (key) => path.relative(virtualRoot, nested(key)),
    })
  }
  for (const bucket of ['public', 'private', 'archive']) {
    const matches = {
      test(key) {
        const json = /^last-success-([^/]+)\.json$/u.exec(key)
        const text = /^last-success\/([^/]+)\/(\d{4}-\d{2}-\d{2})\.txt$/u.exec(key)
        if (!json && !text) return false
        try {
          return getLastSuccessScopeDescriptor((json || text)[1], text?.[2]).bucketClass === bucket
        } catch {
          return false
        }
      },
    }
    routes.push({
      id: bucket === 'public' ? 'ops.last_success_public' : 'ops.last_success_private',
      bucket,
      remote: matches,
      local: matches,
      resolve: (key) => path.relative(virtualRoot, nested(key)),
    })
  }
  const ids = new Set(routes.map((r) => r.id))
  if (
    ids.size !== STORAGE_KEYSPACES.length ||
    STORAGE_KEYSPACES.some((r) => !ids.has(r.keyspaceId))
  )
    invalid()
  return routes
}

async function statOrNull(file) {
  try {
    return await lstat(file)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return null
  }
}

function checkRelative(key) {
  if (
    !key ||
    /[\\\x00-\x1f]/u.test(key) ||
    key.split('/').some((part) => !part || part === '.' || part === '..' || part.trim() !== part)
  )
    invalid()
}

// Never follow a link supplied by the data tree or a backup.
async function inspect(root, relative) {
  checkRelative(relative)
  let file = root
  const target = path.join(root, relative)
  for (const part of relative.split('/')) {
    file = path.join(file, part)
    const stat = await statOrNull(file)
    if (!stat) return null
    if (file === target) {
      if (!stat.isFile()) invalid()
      return stat
    }
    if (!stat.isDirectory()) invalid()
  }
}

async function backupDirectory(root, dir, apply) {
  const data = await realpath(root)
  let parent = dir
  while (!(await statOrNull(parent))) parent = path.dirname(parent)
  const target = path.resolve(await realpath(parent), path.relative(parent, dir))
  const inside = (a, b) => a === b || b.startsWith(a + path.sep)
  if (inside(data, target) || inside(target, data)) invalid()
  if (apply) await ensureDirectory(dir)
  if (!(await lstat(dir)).isDirectory() || (apply && (await readdir(dir)).length)) invalid()
}

async function setPermissions(file, { mode, uid, gid }) {
  try {
    await chown(file, uid, gid)
  } catch (error) {
    // An unprivileged pd-api account may not be able to assign another owner.
    if (!['EACCES', 'EPERM', 'ENOTSUP'].includes(error.code)) throw error
  }
  // Set the exact access bits after chown, independently of the caller's umask.
  await chmod(file, mode)
}

async function inheritedPermissions(dir) {
  let parent = await statOrNull(dir)
  if (!parent) {
    const attrs = await inheritedPermissions(path.dirname(dir))
    try {
      await mkdir(dir, { mode: 0o700 })
      await setPermissions(dir, attrs)
      await syncDirectory(path.dirname(dir))
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
    parent = await lstat(dir)
  }
  if (!parent.isDirectory()) invalid()
  return { mode: parent.mode & 0o777, uid: parent.uid, gid: parent.gid }
}

async function syncDirectory(dir) {
  const handle = await open(dir, 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function ensureDirectory(dir) {
  const first = await mkdir(dir, { recursive: true, mode: 0o700 })
  if (!first) return
  // Persist each newly created directory entry, including nested backup paths.
  for (let current = path.resolve(dir); ; ) {
    const parent = path.dirname(current)
    await syncDirectory(parent)
    if (current === path.resolve(first) || current === parent) break
    current = parent
  }
}

async function writeSynced(file, bytes, { mtime, permissions } = {}) {
  const handle = await open(file, 'wx', 0o600)
  try {
    await handle.writeFile(bytes)
    if (mtime != null) await handle.utimes(mtime / 1000, mtime / 1000)
    if (permissions) await setPermissions(file, permissions)
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function atomic(file, bytes, { mtime, permissions, renameImpl = rename } = {}) {
  const dir = path.dirname(file)
  await ensureDirectory(dir)
  const tmp = path.join(dir, randomUUID() + '.tmp')
  try {
    await writeSynced(tmp, bytes, { mtime, permissions })
    await renameImpl(tmp, file)
    await syncDirectory(dir)
  } finally {
    await unlink(tmp).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
  }
}

// A distinct marker per backup keeps successive applies independently restorable.
// Bind the canonical location without recording a deployment path in the manifest.
function markerPath(root, id) {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.test(id))
    invalid()
  return path.join(root, '.pd38-identity-' + id)
}

async function checkMarker(root, manifest) {
  const marker = markerPath(root, manifest.identity)
  if (
    manifest.rootHash !== sha(await realpath(root)) ||
    !(await lstat(marker)).isFile() ||
    (await readFile(marker, 'utf8')) !== manifest.identity
  )
    invalid()
  return marker
}

function report() {
  return new Map(
    STORAGE_KEYSPACES.map(({ keyspaceId }) => [
      keyspaceId,
      {
        keyspace: keyspaceId,
        gcsCount: 0,
        gcsLatest: null,
        localCount: 0,
        localLatest: null,
        add: 0,
        update: 0,
        conflict: 0,
        'contract-mismatch': 0,
        unchanged: 0,
        skipReason: null,
      },
    ])
  )
}

function iso(value) {
  if (value == null) return null
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

async function inventory(ctx, rows, buckets) {
  const { root, routes, gcs } = ctx
  for (const file of await walkLocalFiles(root)) {
    const relative = path.relative(root, file)
    const route = routes.find((r) => r.local.test(relative))
    if (!route) continue
    const row = rows.get(route.id)
    const date = iso((await lstat(file)).mtime)
    row.localCount++
    if (date > (row.localLatest || '')) row.localLatest = date
  }

  const objects = []
  const destinations = new Set()
  for (const [bucket, name] of Object.entries(buckets)) {
    const candidates = routes.filter((r) => r.bucket === bucket)
    let cursor
    const seen = new Set()
    do {
      if (seen.has(cursor)) invalid()
      seen.add(cursor)
      ctx.stage = 'list'
      ctx.keyspace = undefined
      ctx.failure = 3
      const page = await gcs.gcsListPrefix(name, '', { cursor })
      ctx.failure = 4
      for (const { key, uploadedAt } of page.items) {
        const route = candidates.find((r) => r.remote.test(key))
        if (!route) continue
        ctx.keyspace = route.id
        checkRelative(key)
        const relative = route.resolve(key)
        checkRelative(relative)
        const target = relative.normalize('NFC').toLowerCase()
        if (destinations.has(target)) invalid()
        destinations.add(target)
        const row = rows.get(route.id)
        const date = iso(uploadedAt)
        row.gcsCount++
        if (date > (row.gcsLatest || '')) row.gcsLatest = date
        objects.push({ row, key, name, relative, uploadedAt })
      }
      cursor = page.cursor
    } while (cursor)
  }
  for (const row of rows.values()) if (!row.gcsCount) row.skipReason = 'no-gcs-objects'
  if (!buckets.archive) rows.get('ops.last_success_private').skipReason = 'archive-not-configured'
  ctx.keyspace = undefined
  return objects
}

function validBody(key, body) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body)
    if (key.endsWith('.json')) return JSON.parse(text) !== null
    if (key.endsWith('.jsonl'))
      for (const line of text.split('\n')) if (line.trim()) JSON.parse(line)
    return true
  } catch (error) {
    if (error instanceof SyntaxError || error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA')
      return false
    throw error
  }
}

// Do not round a 64-bit generation string through Number. A numeric SDK result
// can be compared with a string only while it still represents an exact integer.
function generation(value) {
  if (typeof value === 'string' && /^[1-9]\d*$/u.test(value)) return value
  return Number.isSafeInteger(value) && value > 0 ? String(value) : null
}

function matchesMetadata(remote, head, uploadedAt) {
  const version = generation(remote?.generation)
  if (!Buffer.isBuffer(remote?.body) || !version || version !== generation(head?.generation))
    return false
  // Null on both sides is a known missing timestamp, not a transport mismatch.
  if (uploadedAt === null) return head.lastModified === null
  return (
    typeof uploadedAt === 'string' &&
    head.lastModified instanceof Date &&
    iso(head.lastModified) === uploadedAt
  )
}

async function migrate(object, ctx) {
  const { root, backup, gcs, manifest, renameImpl } = ctx
  const { key, relative, row, name, uploadedAt } = object
  const file = path.join(root, relative)
  ctx.keyspace = row.keyspace
  ctx.stage = 'inspect'
  await inspect(root, relative)
  if (await statOrNull(getTombstonePath(file))) {
    row.conflict++
    return
  }
  // Do network I/O before taking the per-file lock. Pair the download with
  // metadata from that generation, never a timestamp from a different body.
  ctx.failure = manifest?.entries.length ? 4 : 3
  ctx.stage = 'read'
  const remote = await gcs.gcsReadWithVersion(name, key)
  const head = await gcs.gcsHead(name, key)
  ctx.failure = 4
  if (!matchesMetadata(remote, head, uploadedAt)) {
    row['contract-mismatch']++
    if (backup) {
      ctx.stage = 'contract-mismatch'
      invalid()
    }
    return
  }
  const updated = head.lastModified?.getTime() ?? null
  if (!validBody(key, remote.body)) {
    row.conflict++
    return
  }
  ctx.stage = 'compare'
  const newSha256 = sha(remote.body)

  async function compareAndWrite() {
    const stat = await inspect(root, relative)
    if (await statOrNull(getTombstonePath(file))) {
      row.conflict++
      return
    }
    const original = stat ? await readFile(file) : null
    const oldSha256 = stat ? sha(original) : null
    if (newSha256 === oldSha256) {
      row.unchanged++
      return
    }
    // An updated timestamp does not prove an append log contains both histories.
    if (stat && (key.endsWith('.jsonl') || updated === null || !(updated > stat.mtimeMs))) {
      row.conflict++
      return
    }
    const action = stat ? 'update' : 'add'
    if (backup) {
      ctx.stage = 'backup'
      const permissions = stat
        ? { mode: stat.mode & 0o777, uid: stat.uid, gid: stat.gid }
        : await inheritedPermissions(path.dirname(file))
      if (!stat) permissions.mode &= 0o666
      if (stat) {
        if (await inspect(backup, relative)) invalid()
        await atomic(path.join(backup, relative), original)
      }
      // Write-ahead entry also covers interruption between rename and checkpoint.
      const entry = {
        action,
        path: relative,
        oldSha256,
        newSha256,
        mtimeMs: stat?.mtimeMs ?? null,
        permissions,
        status: 'pending',
      }
      manifest.entries.push(entry)
      await checkpoint(ctx)
      ctx.stage = 'write'
      await atomic(file, remote.body, {
        mtime: updated,
        permissions,
        renameImpl,
      })
      entry.status = 'done'
      await checkpoint(ctx)
    }
    row[action]++
  }
  if (backup) await withLocalWriteLock(file, compareAndWrite)
  else await compareAndWrite()
}

async function checkpoint(ctx) {
  const { backup, manifest } = ctx
  ctx.stage = 'manifest'
  await atomic(path.join(backup, 'manifest.json'), JSON.stringify(manifest) + '\n')
}

async function restore(ctx) {
  const { root, backup, routes } = ctx
  ctx.stage = 'manifest'
  if (!(await inspect(backup, 'manifest.json'))) invalid()
  const manifest = JSON.parse(await readFile(path.join(backup, 'manifest.json'), 'utf8'))
  if (manifest.version !== 2 || !Array.isArray(manifest.entries)) invalid()
  ctx.stage = 'identity'
  const marker = await checkMarker(root, manifest)
  ctx.stage = 'manifest'
  const seen = new Set()
  const hash = /^[0-9a-f]{64}$/u
  for (const e of manifest.entries) {
    checkRelative(e.path)
    if (
      !routes.some((r) => r.local.test(e.path)) ||
      seen.has(e.path) ||
      !['done', 'pending'].includes(e.status) ||
      !hash.test(e.newSha256) ||
      !Number.isInteger(e.permissions?.mode) ||
      e.permissions.mode < 0 ||
      e.permissions.mode > 0o777 ||
      ![e.permissions.uid, e.permissions.gid].every(
        (n) => Number.isInteger(n) && n >= 0 && n < 0xffffffff
      ) ||
      !(
        (e.action === 'add' && e.oldSha256 === null) ||
        (e.action === 'update' && hash.test(e.oldSha256) && Number.isFinite(e.mtimeMs))
      )
    )
      invalid()
    seen.add(e.path)
  }
  const result = { restored: 0, alreadyRestored: 0, skipped: [] }
  for (const [index, e] of manifest.entries.entries()) {
    ctx.stage = 'restore'
    ctx.keyspace = routes.find((r) => r.local.test(e.path)).id
    const file = path.join(root, e.path)
    await inspect(root, e.path)
    await withLocalWriteLock(file, async () => {
      const current = (await inspect(root, e.path)) ? sha(await readFile(file)) : null
      if (current === e.oldSha256) {
        result.alreadyRestored++
        return
      }
      if (current !== e.newSha256 || (await statOrNull(getTombstonePath(file)))) {
        result.skipped.push(index + 1)
        return
      }
      if (e.action === 'add') {
        await unlink(file)
        await syncDirectory(path.dirname(file))
      } else {
        if (!(await inspect(backup, e.path))) invalid()
        const original = await readFile(path.join(backup, e.path))
        if (sha(original) !== e.oldSha256) invalid()
        await atomic(file, original, { mtime: e.mtimeMs, permissions: e.permissions })
      }
      result.restored++
    })
  }
  if (!result.skipped.length) {
    ctx.stage = 'identity'
    ctx.keyspace = undefined
    await withLocalWriteLock(marker, async () => {
      await checkMarker(root, manifest)
      await unlink(marker)
      await syncDirectory(root)
    })
  }
  return result
}

function output(rows, format) {
  const values = [...rows.values()]
  if (format === 'json') return JSON.stringify(values)
  const line = (cells) => '| ' + cells.join(' | ') + ' |'
  const columns = Object.keys(values[0])
  return [
    line(columns),
    line(columns.map(() => '---')),
    ...values.map((r) => line(Object.values(r))),
  ].join('\n')
}

export async function runCli(argv, { gcs, renameImpl, write = console.log } = {}) {
  const ctx = { failure: 2, renameImpl, stage: 'configuration' }
  const previousMode = process.env.PD_STORAGE_LOCAL_ONLY
  try {
    const { mode, backup, format } = options(argv)
    if (process.env.LOAD_LOCAL_DOTENV === '1') {
      if (!path.isAbsolute(process.env.DEPLOY_ENV_DIR || '')) invalid()
      loadDotEnvLocal({ repoDir: process.env.DEPLOY_ENV_DIR })
    }
    const root = process.env.STORAGE_LOCAL_DATA_DIR
    if (!root || !path.isAbsolute(root) || path.resolve(root) === '/' || root.trim() !== root)
      invalid()
    const stat = await statOrNull(root)
    if (stat && !stat.isDirectory()) invalid()
    process.env.PD_STORAGE_LOCAL_ONLY = '1'
    // Legacy store imports can warn with the values of primary overrides.
    const warn = console.warn
    let routes
    try {
      console.warn = () => {}
      routes = await makeRoutes()
    } finally {
      console.warn = warn
    }
    Object.assign(ctx, { root, backup, routes })
    if (backup) {
      if (mode === 'restore') ctx.failure = 4
      const lockDir = await statOrNull(path.join(root, 'cron-locks'))
      if (!stat || (lockDir && !lockDir.isDirectory())) invalid()
    }
    if (mode === 'restore') {
      await backupDirectory(root, backup, false)
      const result = await restore(ctx)
      write(JSON.stringify(result))
      return result.skipped.length ? 4 : 0
    }
    const buckets = {
      private: process.env.GCS_BUCKET_PRIVATE?.trim(),
      public: process.env.GCS_BUCKET_PUBLIC?.trim(),
    }
    if (process.env.GCS_BUCKET_ARCHIVE?.trim())
      buckets.archive = process.env.GCS_BUCKET_ARCHIVE.trim()
    if (!buckets.private || !buckets.public) invalid()
    if (backup) await backupDirectory(root, backup, true)
    ctx.gcs = gcs ?? { gcsHead, gcsListPrefix, gcsReadWithVersion }
    const rows = report()
    ctx.failure = 4
    ctx.stage = 'inventory'
    const objects = await inventory(ctx, rows, buckets)
    if (backup) {
      ctx.stage = 'manifest'
      const identity = randomUUID()
      ctx.manifest = { version: 2, identity, rootHash: sha(await realpath(root)), entries: [] }
      await writeSynced(path.join(backup, 'manifest.json'), JSON.stringify(ctx.manifest) + '\n')
      await syncDirectory(backup)
      ctx.stage = 'identity'
      const marker = markerPath(root, identity)
      await withLocalWriteLock(marker, async () => {
        if (await statOrNull(marker)) invalid()
        await atomic(marker, identity)
      })
    }
    for (const object of objects) await migrate(object, ctx)
    write(output(rows, format))
    return [...rows.values()].some((row) => row['contract-mismatch'] > 0) ? 3 : 0
  } catch {
    write(
      JSON.stringify({
        error: { 2: 'invalid-configuration', 3: 'gcs-read-failed', 4: 'migration-failed' }[
          ctx.failure
        ],
        ...(ctx.failure === 4 ? { stage: ctx.stage, keyspace: ctx.keyspace } : {}),
      })
    )
    return ctx.failure
  } finally {
    if (previousMode === undefined) delete process.env.PD_STORAGE_LOCAL_ONLY
    else process.env.PD_STORAGE_LOCAL_ONLY = previousMode
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Keep the SDK's transitive punycode deprecation out of the CLI error channel.
  process.noDeprecation = true
  process.exitCode = await runCli(process.argv.slice(2))
}
