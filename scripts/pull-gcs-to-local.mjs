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
import { parseArgs } from 'node:util'
import { isMainModule } from './lib/is-main-module.mjs'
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
      'include-non-gcs': { type: 'string' },
      format: { type: 'string', default: 'json' },
    },
  })
  const backup = values.restore ?? values['backup-dir']
  const ids = values['include-non-gcs']?.split(',') ?? []
  const include = new Set(ids)
  if (
    (values.restore && ids.length) ||
    include.size !== ids.length ||
    ids.some((id) => !STORAGE_KEYSPACES.some((row) => row.keyspaceId === id)) ||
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
    include,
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

// Literal imports keep store dependencies visible to the registry guard.
async function loadStores() {
  const modules = {
    'api/_lib/analysis-history-store.js': await import('../api/_lib/analysis-history-store.js'),
    'api/_lib/benchmark-snapshot-store.js': await import('../api/_lib/benchmark-snapshot-store.js'),
    'api/_lib/benchmark-verify-store.js': await import('../api/_lib/benchmark-verify-store.js'),
    'api/_lib/brain-store.js': await import('../api/_lib/brain-store.js'),
    'api/_lib/chips-snapshot-store.js': await import('../api/_lib/chips-snapshot-store.js'),
    'api/_lib/close-price-store.js': await import('../api/_lib/close-price-store.js'),
    'api/_lib/corporate-action-manifests-store.js':
      await import('../api/_lib/corporate-action-manifests-store.js'),
    'api/_lib/corporate-action-preannouncements-store.js':
      await import('../api/_lib/corporate-action-preannouncements-store.js'),
    'api/_lib/finmind-health-store.js': await import('../api/_lib/finmind-health-store.js'),
    'api/_lib/holdings-evidence-store.js': await import('../api/_lib/holdings-evidence-store.js'),
    'api/_lib/holdings-price-index-store.js':
      await import('../api/_lib/holdings-price-index-store.js'),
    'api/_lib/portfolio-lists-store.js': await import('../api/_lib/portfolio-lists-store.js'),
    'api/_lib/portfolio-snapshots-store.js':
      await import('../api/_lib/portfolio-snapshots-store.js'),
    'api/_lib/research-store.js': await import('../api/_lib/research-store.js'),
    'api/_lib/silentDropLog.js': await import('../api/_lib/silentDropLog.js'),
    'api/_lib/silent-drop-mute-store.js': await import('../api/_lib/silent-drop-mute-store.js'),
    'api/_lib/tdcc-cache-store.js': await import('../api/_lib/tdcc-cache-store.js'),
    'api/_lib/telemetry-store.js': await import('../api/_lib/telemetry-store.js'),
    'api/_lib/analyst-reports-store.js': await import('../api/_lib/analyst-reports-store.js'),
    'api/_lib/daily-events-store.js': await import('../api/_lib/daily-events-store.js'),
    'api/_lib/ex-rights-store.js': await import('../api/_lib/ex-rights-store.js'),
    'api/_lib/morning-note-snapshot-store.js':
      await import('../api/_lib/morning-note-snapshot-store.js'),
    'api/_lib/news-feed-store.js': await import('../api/_lib/news-feed-store.js'),
    'api/_lib/last-success-store.js': await import('../api/_lib/last-success-store.js'),
    'api/_lib/target-prices-store.js': await import('../api/_lib/target-prices-store.js'),
    'api/_lib/valuation-store.js': await import('../api/_lib/valuation-store.js'),
    'api/_lib/snapshot-brain-store.js': await import('../api/_lib/snapshot-brain-store.js'),
    'api/_lib/snapshot-portfolio-state-store.js':
      await import('../api/_lib/snapshot-portfolio-state-store.js'),
    'api/_lib/snapshot-research-store.js': await import('../api/_lib/snapshot-research-store.js'),
    'api/_lib/append-log-store.js': await import('../api/_lib/append-log-store.js'),
    'api/_lib/tracked-stocks-store.js': await import('../api/_lib/tracked-stocks-store.js'),
  }
  const stores = new Map()
  for (const { keyspaceId, observe } of STORAGE_KEYSPACES) {
    const target = modules[observe.module][observe.export]
    // Factory env only guards remote writes at construction. Descriptors are
    // read-only here and resolveStoragePolicy reads the live deployment env.
    stores.set(
      keyspaceId,
      observe.kind === 'hybrid-factory' ? target(...observe.args, { env: {} }) : target
    )
  }
  return stores
}

// Same read-only observation seam as storage-keyspace-probe. The store
// awaits its primary and catches shadow errors. No backend or task runs.
async function injectedPrimary(read) {
  const tag = Symbol()
  const backend = (primary) => ({
    async read() {
      throw Object.assign(new Error('probe'), { [tag]: primary })
    },
  })
  try {
    await read({
      gcsBackend: backend('gcs'),
      localBackend: backend('local'),
      vercelBackend: backend('vercel'),
      scheduleBackgroundTask() {},
      logger: { warn() {} },
    })
  } catch (error) {
    if (error?.[tag]) return error[tag]
    throw error
  }
  invalid()
}

async function primaryOf(store, spec) {
  try {
    switch (spec.kind) {
      case 'hybrid-store':
      case 'hybrid-factory':
        return store.resolveStoragePolicy({}).primary
      case 'injected-backend':
        return await injectedPrimary((options) => store.read(spec.params, options))
      case 'mode-fn': {
        const mode = store(...spec.args)
        return (spec.pick ? mode[spec.pick] : mode).primary
      }
      default:
        invalid()
    }
  } catch (error) {
    if (error.code === 'APPEND_LOG_UNSUPPORTED_PRIMARY' && error.primary === 'local') return 'local'
    if (error.name !== 'PrimaryStoreNotConfiguredError') throw error
    // The paired last-success mode can fail solely because the other side
    // is unset in production. Observe this side independently in that case.
    if (spec.pick) {
      const { readLastSuccess } = await import('../api/_lib/last-success-store.js')
      try {
        return await injectedPrimary((options) =>
          readLastSuccess('collect-news', null, { ...options, accessOverride: spec.pick })
        )
      } catch (e) {
        if (e.name !== 'PrimaryStoreNotConfiguredError') throw e
      }
    }
    return 'unconfigured'
  }
}

async function makeRoutes(stores) {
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
  function hybrid(id, ...templates) {
    const store = stores.get(id)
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
      if (d.keyspace !== id || prefix + template !== d.gcsKey) invalid()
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
  hybrid('analysis_history', 'analysis-history-index.json', 'analysis-history/**.json')
  hybrid('snapshot.benchmark', 'snapshot/benchmark/*.json')
  hybrid(
    'snapshot.benchmark-verify',
    'snapshot/benchmark-verdict/*.json',
    'snapshot/benchmark-verify/**.json'
  )
  hybrid('brain', 'strategy-brain.json', 'persistent-state-backup/strategy-brain/**.json')
  hybrid('portfolio_events', 'events.json', 'persistent-state-backup/events/**.json')
  hybrid(
    'portfolio_holdings',
    'holdings.json',
    'holdings-trade-receipts.json',
    'holdings-backup/**.json',
    'persistent-state-backup/holdings/**.json'
  )
  hybrid('chips.daily_snapshot', '*.json')
  hybrid('close_price.daily', 'close-price/*.json', 'close-price/supersessions/*.json')
  hybrid(
    'corporate_action_manifests',
    'corporate-action-manifests/**.json',
    'corporate-action-raw/*.json'
  )
  hybrid('corporate_action_preannouncements', 'corporate-action-preannouncements/**.json')
  hybrid('finmind.health', 'finmind-tier-health.json')
  hybrid('holdings_evidence', 'holdings-evidence/portfolios/**.json')
  hybrid('holdings_price_index', 'holdings-price-index/**.json')
  hybrid('holdings_price_index_shadow', 'holdings-price-index-shadow/**.json')
  hybrid('portfolio_lists', '*.json')
  hybrid('portfolio.snapshots', 'portfolios/*/snapshots/*.json')
  hybrid('research', 'research-index.json', 'research/**.json', 'brain-proposals/*.json')
  hybrid('silent_drop_log', 'silent-drop-log/**.json')
  hybrid('silent_drop_mute', 'silent-drop-mutes.json')
  hybrid('tdcc.large_holder_cache', 'tdcc-large-holder-snapshot.json')
  hybrid('telemetry', 'telemetry-events.json')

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
  direct('event.ex_rights', 'ex-rights/latest.json', 'private')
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

async function report(stores, include) {
  const rows = new Map()
  for (const { keyspaceId, observe } of STORAGE_KEYSPACES) {
    const primary = await primaryOf(stores.get(keyspaceId), observe)
    if (!['gcs', 'local', 'vercel', 'unconfigured'].includes(primary)) invalid()
    rows.set(keyspaceId, {
      keyspace: keyspaceId,
      primary,
      gcsCount: 0,
      gcsLatest: null,
      localCount: 0,
      localOnly: 0,
      localLatest: null,
      add: 0,
      update: 0,
      conflict: 0,
      'contract-mismatch': 0,
      unchanged: 0,
      skipReason: primary === 'gcs' || include.has(keyspaceId) ? null : 'primary-not-gcs',
    })
  }
  return rows
}

function iso(value) {
  if (value == null) return null
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

async function inventory(ctx, rows, buckets) {
  const { root, routes, gcs } = ctx
  const local = new Map()
  for (const file of await walkLocalFiles(root)) {
    const relative = path.relative(root, file)
    const route = routes.find((r) => r.local.test(relative))
    if (!route) continue
    const row = rows.get(route.id)
    const date = iso((await lstat(file)).mtime)
    row.localCount++
    row.localOnly++
    local.set(relative.normalize('NFC'), row)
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
        if (local.get(relative.normalize('NFC')) === row) row.localOnly--
        if (!row.skipReason) objects.push({ row, key, name, relative, uploadedAt })
      }
      cursor = page.cursor
    } while (cursor)
  }
  if (!buckets.archive) rows.get('ops.last_success_private').skipReason ??= 'archive-not-configured'
  for (const row of rows.values()) if (!row.gcsCount) row.skipReason ??= 'no-gcs-objects'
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
  function conflict(reason) {
    row.conflict++
    ctx.conflicts?.push({ keyspace: row.keyspace, path: relative, reason })
  }
  ctx.keyspace = row.keyspace
  ctx.stage = 'inspect'
  await inspect(root, relative)
  if (await statOrNull(getTombstonePath(file))) return conflict('tombstone')
  // Do network I/O before taking the per-file lock. Pair the download with
  // metadata from that generation, never a timestamp from a different body.
  ctx.failure = manifest ? 4 : 3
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
  if (!validBody(key, remote.body)) return conflict('invalid-body')
  ctx.stage = 'compare'
  const newSha256 = sha(remote.body)

  async function compareAndWrite() {
    const stat = await inspect(root, relative)
    if (await statOrNull(getTombstonePath(file))) return conflict('tombstone')
    const original = stat ? await readFile(file) : null
    const oldSha256 = stat ? sha(original) : null
    if (newSha256 === oldSha256) {
      row.unchanged++
      return
    }
    // An updated timestamp does not prove an append log contains both histories.
    if (stat) {
      if (key.endsWith('.jsonl')) return conflict('append-log-diverged')
      if (updated === null || !Number.isFinite(stat.mtimeMs)) return conflict('unknown-time')
      if (updated <= stat.mtimeMs)
        return conflict(updated === stat.mtimeMs ? 'same-time' : 'local-newer')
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
      // Persist the intent before rename. Restore checks both hashes, so a
      // pending entry is safe on either side of an interrupted rename.
      const entry = {
        action,
        path: relative,
        oldSha256,
        newSha256,
        mtimeMs: stat?.mtimeMs ?? null,
        permissions,
        status: 'pending',
      }
      ctx.stage = 'manifest'
      await ctx.journal.writeFile(JSON.stringify(entry) + '\n')
      await ctx.journal.sync()
      manifest.entries.push(entry)
      ctx.stage = 'write'
      await atomic(file, remote.body, {
        mtime: updated,
        permissions,
        renameImpl,
      })
      entry.status = 'done'
    }
    row[action]++
  }
  if (backup) await withLocalWriteLock(file, compareAndWrite)
  else await compareAndWrite()
}

const JOURNAL = 'intents.jsonl'

async function applyObjects(ctx, objects) {
  const { root, backup } = ctx
  ctx.stage = 'manifest'
  const identity = randomUUID()
  const rootHash = sha(await realpath(root))
  const header = { version: 3, identity, rootHash, journal: JOURNAL }
  const file = path.join(backup, 'manifest.json')
  ctx.manifest = { version: 2, identity, rootHash, entries: [] }
  ctx.conflicts = []
  ctx.journal = await open(path.join(backup, JOURNAL), 'ax', 0o600)
  try {
    await ctx.journal.writeFile(JSON.stringify({ identity }) + '\n')
    await ctx.journal.sync()
    await writeSynced(file, JSON.stringify(header) + '\n')
    await syncDirectory(backup)
    ctx.stage = 'identity'
    const marker = markerPath(root, identity)
    await withLocalWriteLock(marker, async () => {
      if (await statOrNull(marker)) invalid()
      await atomic(marker, identity)
    })
    try {
      for (const object of objects) await migrate(object, ctx)
    } finally {
      // Compact once on success or a handled failure. An interrupted process
      // leaves the durable header + journal instead of a partial summary.
      const stage = ctx.stage
      ctx.stage = 'manifest'
      await atomic(file, JSON.stringify(ctx.manifest) + '\n')
      await atomic(path.join(backup, 'conflicts.json'), JSON.stringify(ctx.conflicts) + '\n')
      ctx.stage = stage
    }
  } finally {
    await ctx.journal.close()
  }
}

async function readEntries(backup, manifest) {
  if (manifest.version === 2 && Array.isArray(manifest.entries)) return manifest.entries
  if (manifest.version !== 3 || manifest.journal !== JOURNAL || !(await inspect(backup, JOURNAL)))
    invalid()
  const lines = (await readFile(path.join(backup, JOURNAL), 'utf8')).split('\n')
  // An incomplete final intent cannot have reached rename.
  lines.pop()
  if (JSON.parse(lines.shift()).identity !== manifest.identity) invalid()
  return lines.map((line) => JSON.parse(line))
}

async function restore(ctx) {
  const { root, backup, routes } = ctx
  ctx.stage = 'manifest'
  if (!(await inspect(backup, 'manifest.json'))) invalid()
  const manifest = JSON.parse(await readFile(path.join(backup, 'manifest.json'), 'utf8'))
  ctx.stage = 'identity'
  const marker = await checkMarker(root, manifest)
  ctx.stage = 'manifest'
  const entries = await readEntries(backup, manifest)
  const seen = new Set()
  const hash = /^[0-9a-f]{64}$/u
  for (const e of entries) {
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
  for (const [index, e] of entries.entries()) {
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
    const { mode, backup, format, include } = options(argv)
    if (process.env.LOAD_LOCAL_DOTENV === '1') {
      if (!path.isAbsolute(process.env.DEPLOY_ENV_DIR || '')) invalid()
      loadDotEnvLocal({ repoDir: process.env.DEPLOY_ENV_DIR })
    }
    const root = process.env.STORAGE_LOCAL_DATA_DIR
    if (!root || !path.isAbsolute(root) || path.resolve(root) === '/' || root.trim() !== root)
      invalid()
    const stat = await statOrNull(root)
    if (stat && !stat.isDirectory()) invalid()
    // Legacy store imports can warn with the values of primary overrides.
    const warn = console.warn
    let routes, rows
    try {
      console.warn = () => {}
      const stores = await loadStores()
      if (mode !== 'restore') rows = await report(stores, include)
      process.env.PD_STORAGE_LOCAL_ONLY = '1'
      routes = await makeRoutes(stores)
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
    ctx.failure = 4
    ctx.stage = 'inventory'
    const objects = await inventory(ctx, rows, buckets)
    if (backup && objects.length) await applyObjects(ctx, objects)
    else for (const object of objects) await migrate(object, ctx)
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

if (isMainModule(import.meta.url)) {
  // Keep the SDK's transitive punycode deprecation out of the CLI error channel.
  process.noDeprecation = true
  process.exitCode = await runCli(process.argv.slice(2))
}
