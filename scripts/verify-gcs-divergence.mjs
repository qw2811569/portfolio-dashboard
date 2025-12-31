// @ts-check

import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

import { gcsListPrefix, gcsRead } from '../api/_lib/gcs-storage.js'
import { loadLocalEnvIfPresent } from '../api/_lib/local-env.js'
import { redactSensitive } from '../api/_lib/silentDropLog.js'
import { sha256, stableJsonStringify } from '../api/_lib/storage-divergence-log.js'

export const DEFAULT_LIMIT = 500
const SAMPLE_LIMIT = 5

function createKeyspaceConfig({
  keyspace,
  envPrefix,
  matcher,
  gcsPrefixes,
  dataDirEnv = null,
  dataSubdir = '',
  gcsKeyPrefix = '',
}) {
  return Object.freeze({
    keyspace,
    envPrefix,
    bucketClass: 'private',
    matcher,
    gcsPrefixes,
    dataDirEnv,
    dataSubdir,
    gcsKeyPrefix,
  })
}

export const HYBRID_VERIFY_KEYSPACE_CONFIGS = Object.freeze({
  brain: createKeyspaceConfig({
    keyspace: 'brain',
    envPrefix: 'BRAIN',
    matcher: /^strategy-brain\.json$/u,
    gcsPrefixes: ['strategy-brain.json'],
  }),
  portfolio_events: createKeyspaceConfig({
    keyspace: 'portfolio_events',
    envPrefix: 'PORTFOLIO_EVENTS',
    matcher: /^events\.json$/u,
    gcsPrefixes: ['events.json'],
  }),
  portfolio_holdings: createKeyspaceConfig({
    keyspace: 'portfolio_holdings',
    envPrefix: 'PORTFOLIO_HOLDINGS',
    matcher: /^holdings\.json$/u,
    gcsPrefixes: ['holdings.json'],
  }),
  research: createKeyspaceConfig({
    keyspace: 'research',
    envPrefix: 'RESEARCH',
    matcher: /^(research-index\.json|research\/[^/]+\/[^/]+\.json|brain-proposals\/[^/]+\.json)$/u,
    gcsPrefixes: ['research-index.json', 'research/', 'brain-proposals/'],
  }),
  telemetry: createKeyspaceConfig({
    keyspace: 'telemetry',
    envPrefix: 'TELEMETRY',
    matcher: /^telemetry-events\.json$/u,
    gcsPrefixes: ['telemetry-events.json'],
    dataDirEnv: 'TELEMETRY_DATA_DIR',
  }),
  analysis_history: createKeyspaceConfig({
    keyspace: 'analysis_history',
    envPrefix: 'ANALYSIS_HISTORY',
    matcher: /^(analysis-history-index\.json|analysis-history\/.+\.json)$/u,
    gcsPrefixes: ['analysis-history-index.json', 'analysis-history/'],
  }),
  silent_drop_log: createKeyspaceConfig({
    keyspace: 'silent_drop_log',
    envPrefix: 'SILENT_DROP_LOG',
    matcher: /^silent-drop-log\/\d{4}-\d{2}\/\d{4}-\d{2}-\d{2}\.json$/u,
    gcsPrefixes: ['silent-drop-log/'],
  }),
  silent_drop_mute: createKeyspaceConfig({
    keyspace: 'silent_drop_mute',
    envPrefix: 'SILENT_DROP_MUTE',
    matcher: /^silent-drop-mutes\.json$/u,
    gcsPrefixes: ['silent-drop-mutes.json'],
  }),
  finmind_health: createKeyspaceConfig({
    keyspace: 'finmind.health',
    envPrefix: 'FINMIND_HEALTH',
    matcher: /^finmind-tier-health\.json$/u,
    gcsPrefixes: ['health/'],
    dataDirEnv: 'FINMIND_HEALTH_DATA_DIR',
    dataSubdir: 'finmind-health',
    gcsKeyPrefix: 'health/',
  }),
  chips_daily_snapshot: createKeyspaceConfig({
    keyspace: 'chips.daily_snapshot',
    envPrefix: 'CHIPS_SNAPSHOT',
    matcher: /^\d{4}-\d{2}-\d{2}\.json$/u,
    gcsPrefixes: ['chips-snapshot/'],
    dataDirEnv: 'CHIPS_SNAPSHOT_DATA_DIR',
    dataSubdir: 'chips-snapshot',
    gcsKeyPrefix: 'chips-snapshot/',
  }),
  tdcc_large_holder_cache: createKeyspaceConfig({
    keyspace: 'tdcc.large_holder_cache',
    envPrefix: 'TDCC_CACHE',
    matcher: /^tdcc-large-holder-snapshot\.json$/u,
    gcsPrefixes: ['tdcc-large-holder/'],
    dataDirEnv: 'TDCC_CACHE_DATA_DIR',
    dataSubdir: 'tdcc-large-holder',
    gcsKeyPrefix: 'tdcc-large-holder/',
  }),
})

export const SUPPORTED_HYBRID_VERIFY_KEYSPACES = Object.freeze(
  Object.keys(HYBRID_VERIFY_KEYSPACE_CONFIGS)
)

function normalizePositiveInteger(value, fallback) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  return Math.max(1, Math.trunc(parsed))
}

export function parseArgs(argv = []) {
  const options = {
    keyspace: '',
    json: false,
    limit: DEFAULT_LIMIT,
    failOnDivergence: false,
    help: false,
  }

  for (let index = 0; index < argv.length; index += 1) {
    const rawArg = String(argv[index] || '').trim()
    if (!rawArg) continue

    if (rawArg === '--json') {
      options.json = true
      continue
    }
    if (rawArg === '--fail-on-divergence') {
      options.failOnDivergence = true
      continue
    }
    if (rawArg === '--help' || rawArg === '-h') {
      options.help = true
      continue
    }
    if (rawArg === '--keyspace') {
      index += 1
      options.keyspace = String(argv[index] || '').trim()
      continue
    }
    if (rawArg.startsWith('--keyspace=')) {
      options.keyspace = rawArg.slice('--keyspace='.length).trim()
      continue
    }
    if (rawArg === '--limit') {
      index += 1
      options.limit = normalizePositiveInteger(argv[index], DEFAULT_LIMIT)
      continue
    }
    if (rawArg.startsWith('--limit=')) {
      options.limit = normalizePositiveInteger(rawArg.slice('--limit='.length), DEFAULT_LIMIT)
      continue
    }

    throw new Error(`Unsupported argument: ${rawArg}`)
  }

  return options
}

export function resolveKeyspaceConfigs(keyspace = '') {
  const requested = String(keyspace || '').trim()
  if (!requested || requested === 'all') return Object.values(HYBRID_VERIFY_KEYSPACE_CONFIGS)

  return requested.split(',').map((entry) => {
    const normalized = entry.trim()
    const config = HYBRID_VERIFY_KEYSPACE_CONFIGS[normalized]
    if (!config) {
      throw new Error(
        `Unsupported --keyspace=${normalized || '<missing>'}; expected one of: ${SUPPORTED_HYBRID_VERIFY_KEYSPACES.join(', ')}`
      )
    }
    return config
  })
}

export function resolveDataDir(config, { cwd = process.cwd(), env = process.env } = {}) {
  const configured =
    config.dataDirEnv == null ? '' : String(env[config.dataDirEnv] || '').trim()
  if (configured) return path.resolve(cwd, configured)
  return path.resolve(cwd, 'data', config.dataSubdir || '')
}

export function localKeyToPath(config, localKey, options = {}) {
  return path.join(resolveDataDir(config, options), String(localKey || '').replace(/\//g, '__'))
}

export function localKeyToGcsKey(config, localKey) {
  return `${config.gcsKeyPrefix || ''}${String(localKey || '').trim()}`
}

function gcsKeyToLocalKey(config, gcsKey) {
  const normalized = String(gcsKey || '').trim()
  if (config.gcsKeyPrefix) {
    if (!normalized.startsWith(config.gcsKeyPrefix)) return ''
    return normalized.slice(config.gcsKeyPrefix.length)
  }
  return normalized
}

function localKeyFromFilePath(filePath, rootPath) {
  return path.relative(rootPath, filePath).replace(/\\/g, '/').replace(/__/g, '/')
}

function shouldIgnoreLocalRelativePath(relativePath) {
  return relativePath.endsWith('.gcsmeta') || relativePath.endsWith('.tombstone')
}

async function* walkLocalFilePaths(rootPath, { readdirImpl = readdir } = {}) {
  let entries = []
  try {
    entries = await readdirImpl(rootPath, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return
    throw error
  }

  entries.sort((left, right) => left.name.localeCompare(right.name))

  for (const entry of entries) {
    const targetPath = path.join(rootPath, entry.name)
    if (entry.isDirectory()) {
      yield* walkLocalFilePaths(targetPath, { readdirImpl })
      continue
    }
    if (entry.isFile()) yield targetPath
  }
}

function createInventoryItem(config, localKey, options = {}) {
  return {
    key: localKey,
    localFilePath: localKeyToPath(config, localKey, options),
    gcsKey: localKeyToGcsKey(config, localKey),
  }
}

async function listLocalInventory(config, options = {}, deps = {}) {
  const limit = normalizePositiveInteger(options.limit, DEFAULT_LIMIT)
  const rootPath = resolveDataDir(config, options)
  const items = new Map()
  let limited = false

  for await (const filePath of walkLocalFilePaths(rootPath, deps)) {
    const relativePath = path.relative(rootPath, filePath).replace(/\\/g, '/')
    if (shouldIgnoreLocalRelativePath(relativePath)) continue

    const localKey = localKeyFromFilePath(filePath, rootPath)
    if (!config.matcher.test(localKey)) continue

    if (items.size >= limit) {
      limited = true
      break
    }
    items.set(localKey, createInventoryItem(config, localKey, options))
  }

  return {
    rootPath,
    items,
    limited,
  }
}

function getBucketName(config, env = process.env) {
  if (config.bucketClass === 'public') return String(env.GCS_BUCKET_PUBLIC || '').trim()
  if (config.bucketClass === 'archive') return String(env.GCS_BUCKET_ARCHIVE || '').trim()
  return String(env.GCS_BUCKET_PRIVATE || '').trim()
}

function extractGcsKey(item) {
  return String(item?.key || item?.pathname || '').trim()
}

async function listRemoteInventory(config, options = {}, deps = {}) {
  const limit = normalizePositiveInteger(options.limit, DEFAULT_LIMIT)
  const env = options.env || process.env
  const bucketName = getBucketName(config, env)
  const items = new Map()
  const errors = []
  let limited = false

  if (!bucketName) {
    return {
      bucketConfigured: false,
      items,
      limited: false,
      errors: [],
    }
  }

  const gcsListPrefixImpl = deps.gcsListPrefixImpl || gcsListPrefix

  for (const prefix of config.gcsPrefixes) {
    let cursor = null
    do {
      let page
      try {
        page = await gcsListPrefixImpl(bucketName, prefix, {
          cursor,
          limit: Math.min(1000, limit),
        })
      } catch (error) {
        errors.push({
          stage: 'remote-list',
          prefix,
          message: sanitizeErrorMessage(error),
        })
        break
      }

      for (const rawItem of Array.isArray(page?.items) ? page.items : []) {
        const gcsKey = extractGcsKey(rawItem)
        const localKey = gcsKeyToLocalKey(config, gcsKey)
        if (!localKey || !config.matcher.test(localKey)) continue

        if (items.size >= limit) {
          limited = true
          break
        }
        items.set(localKey, createInventoryItem(config, localKey, options))
      }

      if (items.size >= limit) break
      cursor = page?.cursor || null
    } while (cursor)

    if (items.size >= limit) break
  }

  return {
    bucketConfigured: true,
    items,
    limited,
    errors,
  }
}

function parseJsonBody(body) {
  const text = Buffer.isBuffer(body)
    ? body.toString('utf8')
    : body instanceof Uint8Array
      ? Buffer.from(body).toString('utf8')
      : String(body || '')
  return JSON.parse(text)
}

function hashPayload(payload) {
  return sha256(stableJsonStringify(payload))
}

function isJsonParseError(error) {
  if (error instanceof SyntaxError) return true
  let cursor = error?.cause
  while (cursor) {
    if (cursor instanceof SyntaxError) return true
    cursor = cursor?.cause
  }
  return false
}

function createCorruptReadResult(source, error) {
  return {
    exists: true,
    hash: null,
    corrupt: true,
    source,
    reason: 'corrupt-json',
    message: sanitizeErrorMessage(error),
  }
}

async function readLocalHash(item, { readFileImpl = readFile } = {}) {
  try {
    const raw = await readFileImpl(item.localFilePath, 'utf8')
    return {
      exists: true,
      hash: hashPayload(JSON.parse(raw)),
      corrupt: false,
    }
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return {
        exists: false,
        hash: null,
        corrupt: false,
      }
    }
    if (isJsonParseError(error)) return createCorruptReadResult('local', error)
    throw error
  }
}

async function readRemoteHash(item, config, options = {}, deps = {}) {
  const bucketName = getBucketName(config, options.env || process.env)
  if (!bucketName) {
    return {
      exists: false,
      hash: null,
      corrupt: false,
    }
  }

  const gcsReadImpl = deps.gcsReadImpl || gcsRead
  const result = await gcsReadImpl(bucketName, item.gcsKey)
  if (!result) {
    return {
      exists: false,
      hash: null,
      corrupt: false,
    }
  }

  try {
    return {
      exists: true,
      hash: hashPayload(parseJsonBody(result.body)),
      corrupt: false,
    }
  } catch (error) {
    if (isJsonParseError(error)) return createCorruptReadResult('gcs', error)
    throw error
  }
}

function createEmptyCounts() {
  return {
    inSync: 0,
    bodyMismatch: 0,
    localOnly: 0,
    gcsOnly: 0,
    corrupt: 0,
  }
}

function createEmptySamples() {
  return {
    bodyMismatch: [],
    localOnly: [],
    gcsOnly: [],
    corrupt: [],
  }
}

function addSample(samples, type, sample) {
  if (!Array.isArray(samples[type]) || samples[type].length >= SAMPLE_LIMIT) return
  samples[type].push(sample)
}

export function sanitizeErrorMessage(error) {
  return redactSensitive(String(error?.message || error || ''))
    .replace(/gs:\/\/[^/\s]+\/?/gu, 'gs://[bucket]/')
    .replace(/\b([A-Z][A-Z0-9_]*(?:TOKEN|SECRET|KEY))=([^\s,'"]+)/gu, '$1=[redacted]')
}

function hasDivergence(summary) {
  return (
    summary.counts.bodyMismatch > 0 ||
    summary.counts.localOnly > 0 ||
    summary.counts.gcsOnly > 0 ||
    summary.counts.corrupt > 0
  )
}

function toRelativeReportPath(targetPath, { cwd = process.cwd() } = {}) {
  const relative = path.relative(path.resolve(cwd), path.resolve(targetPath)).replace(/\\/g, '/')
  return relative || '.'
}

export async function verifyKeyspace(config, rawOptions = {}, deps = {}) {
  const options = {
    cwd: process.cwd(),
    env: process.env,
    limit: DEFAULT_LIMIT,
    ...rawOptions,
  }
  const limit = normalizePositiveInteger(options.limit, DEFAULT_LIMIT)
  const errors = []
  const localInventory = await listLocalInventory(config, { ...options, limit }, deps).catch(
    (error) => {
      errors.push({
        stage: 'local-list',
        message: sanitizeErrorMessage(error),
      })
      return {
        rootPath: resolveDataDir(config, options),
        items: new Map(),
        limited: false,
      }
    }
  )
  const remoteInventory = await listRemoteInventory(config, { ...options, limit }, deps)
  errors.push(...remoteInventory.errors)

  const unionKeys = remoteInventory.bucketConfigured
    ? Array.from(new Set([...localInventory.items.keys(), ...remoteInventory.items.keys()])).sort(
        (left, right) => left.localeCompare(right)
      )
    : []
  const candidateKeys = unionKeys.slice(0, limit)
  const counts = createEmptyCounts()
  const samples = createEmptySamples()

  for (const key of candidateKeys) {
    const item =
      localInventory.items.get(key) || remoteInventory.items.get(key) || createInventoryItem(config, key, options)
    let local
    let remote

    try {
      local = await readLocalHash(item, deps)
    } catch (error) {
      errors.push({
        stage: 'local-read',
        key,
        message: sanitizeErrorMessage(error),
      })
      continue
    }

    try {
      remote = await readRemoteHash(item, config, options, deps)
    } catch (error) {
      errors.push({
        stage: 'remote-read',
        key,
        message: sanitizeErrorMessage(error),
      })
      continue
    }

    if (local.corrupt || remote.corrupt) {
      counts.corrupt += 1
      addSample(samples, 'corrupt', {
        key,
        gcsKey: item.gcsKey,
        sources: [local.corrupt ? local.source || 'local' : '', remote.corrupt ? remote.source || 'gcs' : '']
          .filter(Boolean)
          .join(','),
        localReason: local.corrupt ? local.reason || 'unreadable' : null,
        gcsReason: remote.corrupt ? remote.reason || 'unreadable' : null,
        message: [local.corrupt ? local.message : '', remote.corrupt ? remote.message : '']
          .filter(Boolean)
          .join('; '),
      })
      continue
    }

    if (local.exists && remote.exists) {
      if (local.hash === remote.hash) {
        counts.inSync += 1
      } else {
        counts.bodyMismatch += 1
        addSample(samples, 'bodyMismatch', {
          key,
          gcsKey: item.gcsKey,
          localHash: local.hash,
          gcsHash: remote.hash,
        })
      }
      continue
    }

    if (local.exists) {
      counts.localOnly += 1
      addSample(samples, 'localOnly', {
        key,
        gcsKey: item.gcsKey,
        localHash: local.hash,
      })
      continue
    }

    if (remote.exists) {
      counts.gcsOnly += 1
      addSample(samples, 'gcsOnly', {
        key,
        gcsKey: item.gcsKey,
        gcsHash: remote.hash,
      })
    }
  }

  const limited =
    localInventory.limited || remoteInventory.limited || unionKeys.length > candidateKeys.length

  return {
    keyspace: config.keyspace,
    envPrefix: config.envPrefix,
    bucketConfigured: remoteInventory.bucketConfigured,
    localRoot: toRelativeReportPath(localInventory.rootPath, options),
    limit,
    compared: candidateKeys.length,
    localListed: localInventory.items.size,
    gcsListed: remoteInventory.items.size,
    limited,
    counts,
    samples,
    errors,
    divergent: hasDivergence({ counts }),
  }
}

export async function runVerifyGcsDivergence(rawOptions = {}, deps = {}) {
  const options = {
    cwd: process.cwd(),
    env: process.env,
    limit: DEFAULT_LIMIT,
    keyspace: '',
    now: new Date(),
    ...rawOptions,
  }
  const configs = resolveKeyspaceConfigs(options.keyspace)
  const keyspaces = []

  for (const config of configs) {
    keyspaces.push(await verifyKeyspace(config, options, deps))
  }

  const totals = keyspaces.reduce(
    (accumulator, summary) => {
      accumulator.compared += summary.compared
      accumulator.inSync += summary.counts.inSync
      accumulator.bodyMismatch += summary.counts.bodyMismatch
      accumulator.localOnly += summary.counts.localOnly
      accumulator.gcsOnly += summary.counts.gcsOnly
      accumulator.corrupt += summary.counts.corrupt
      accumulator.errors += summary.errors.length
      if (summary.limited) accumulator.limitedKeyspaces += 1
      return accumulator
    },
    {
      compared: 0,
      inSync: 0,
      bodyMismatch: 0,
      localOnly: 0,
      gcsOnly: 0,
      corrupt: 0,
      errors: 0,
      limitedKeyspaces: 0,
    }
  )

  const divergent = keyspaces.some((summary) => summary.divergent)
  return {
    ok: !divergent && totals.errors === 0,
    generatedAt: new Date(options.now).toISOString(),
    readOnly: true,
    limit: normalizePositiveInteger(options.limit, DEFAULT_LIMIT),
    keyspaceFilter: String(options.keyspace || '').trim() || 'all',
    divergent,
    totals,
    keyspaces,
  }
}

function renderSampleLine(sample) {
  const hashText =
    sample.localHash && sample.gcsHash
      ? ` local=${sample.localHash} gcs=${sample.gcsHash}`
      : sample.localHash
        ? ` local=${sample.localHash}`
        : sample.gcsHash
          ? ` gcs=${sample.gcsHash}`
          : ''
  const corruptText = sample.sources ? ` sources=${sample.sources}` : ''
  return `    - ${sample.key}${sample.gcsKey !== sample.key ? ` (gcs: ${sample.gcsKey})` : ''}${hashText}${corruptText}`
}

export function renderHumanReport(report) {
  const lines = [
    'GCS divergence verify (read-only)',
    `generatedAt: ${report.generatedAt}`,
    `limit: ${report.limit} key(s) per keyspace`,
    `totals: compared=${report.totals.compared} inSync=${report.totals.inSync} bodyMismatch=${report.totals.bodyMismatch} localOnly=${report.totals.localOnly} gcsOnly=${report.totals.gcsOnly} corrupt=${report.totals.corrupt} errors=${report.totals.errors}`,
  ]

  for (const summary of report.keyspaces) {
    lines.push('')
    lines.push(
      `[${summary.keyspace}] compared=${summary.compared} localListed=${summary.localListed} gcsListed=${summary.gcsListed} localRoot=${summary.localRoot} limited=${summary.limited ? 'yes' : 'no'} bucketConfigured=${summary.bucketConfigured ? 'yes' : 'no'}`
    )
    lines.push(
      `  counts: inSync=${summary.counts.inSync} bodyMismatch=${summary.counts.bodyMismatch} localOnly=${summary.counts.localOnly} gcsOnly=${summary.counts.gcsOnly} corrupt=${summary.counts.corrupt}`
    )

    for (const type of ['bodyMismatch', 'localOnly', 'gcsOnly', 'corrupt']) {
      const samples = summary.samples[type]
      if (!samples.length) continue
      lines.push(`  ${type}:`)
      lines.push(...samples.map(renderSampleLine))
    }

    if (summary.errors.length) {
      lines.push('  errors:')
      for (const error of summary.errors.slice(0, SAMPLE_LIMIT)) {
        lines.push(`    - ${error.stage}${error.key ? ` ${error.key}` : ''}: ${error.message}`)
      }
    }
  }

  return `${lines.join('\n')}\n`
}

export function renderJsonReport(report) {
  return `${JSON.stringify(report, null, 2)}\n`
}

export function renderHelp() {
  return [
    'Usage: node scripts/verify-gcs-divergence.mjs [--keyspace brain] [--json] [--limit N] [--fail-on-divergence]',
    '',
    `Supported keyspaces: ${SUPPORTED_HYBRID_VERIFY_KEYSPACES.join(', ')}`,
    '',
  ].join('\n')
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const options = parseArgs(argv)
  const consoleImpl = deps.consoleImpl || console

  if (options.help) {
    consoleImpl.log(renderHelp().trimEnd())
    return {
      report: null,
      exitCode: 0,
    }
  }

  if (deps.loadEnv !== false) loadLocalEnvIfPresent()

  const report = await runVerifyGcsDivergence(
    {
      ...options,
      ...(deps.cwd ? { cwd: deps.cwd } : {}),
      ...(deps.env ? { env: deps.env } : {}),
      ...(deps.now ? { now: deps.now } : {}),
    },
    deps
  )
  consoleImpl.log(options.json ? renderJsonReport(report).trimEnd() : renderHumanReport(report).trimEnd())

  return {
    report,
    exitCode: options.failOnDivergence && report.divergent ? 1 : 0,
  }
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isDirectRun) {
  main().then(
    ({ exitCode }) => {
      process.exitCode = exitCode
    },
    (error) => {
      console.error('[verify-gcs-divergence] failed:', sanitizeErrorMessage(error))
      process.exitCode = 1
    }
  )
}
