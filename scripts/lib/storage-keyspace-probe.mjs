#!/usr/bin/env node
// #1119 A0 child probe: run by check-storage-keyspace-registry.mjs in a process whose
// env is a fixed whitelist (no STORAGE_* / GCS_* / BLOB_* inherited). It imports the
// real store modules by absolute path and reports what they say their policy is —
// for every registry row and every diag scenario — plus what the real diag prints.
// Singleton / prefix stores do not expose their policy, so they are observed through
// their own injected-backend seam: every backend is a spy, nothing touches IO.
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const repoRoot = path.resolve(process.argv[2] || '')
const importRepo = (file) => import(pathToFileURL(path.join(repoRoot, file)).href)

const quietLogger = { warn() {}, info() {}, error() {}, log() {}, debug() {} }

function normalizePolicy(policy) {
  return {
    primary: policy?.primary ?? null,
    shadowRead: policy?.shadowRead === true,
    shadowWrite: policy?.shadowWrite === true,
  }
}

async function probeInjectedBackend(store, params) {
  const calls = { read: [], write: [], scheduled: 0 }
  const backend = (name) => ({
    async read() {
      calls.read.push(name)
      throw Object.assign(new Error(`probe read ${name}`), { code: `PROBE_READ_${name}` })
    },
    async write() {
      calls.write.push(name)
      return { probe: name }
    },
  })
  const options = {
    gcsBackend: backend('gcs'),
    vercelBackend: backend('vercel'),
    localBackend: backend('local'),
    // Not run (a shadow compare could append a divergence metric to disk); counted so a
    // shadow path that only starts inside a background task cannot hide as "no shadow".
    scheduleBackgroundTask: () => {
      calls.scheduled += 1
    },
    logger: quietLogger,
  }
  // The primary read is awaited, so its tagged rejection names the primary; a shadow
  // read's rejection is caught by the store and only shows up in `calls.read`.
  let primary = null
  try {
    await store.read(params, options)
  } catch (error) {
    primary = /^PROBE_READ_(\w+)$/u.exec(String(error?.code || ''))?.[1] ?? null
    if (!primary) throw error
  }
  if (!primary) throw new Error('read resolved without reaching any probe backend')
  if (calls.scheduled > 0 && !calls.read.some((name) => name !== primary)) {
    throw new Error('read scheduled background work but no shadow read was observed')
  }
  await store.write(params, { probe: true }, options)
  if (calls.write[0] !== primary) {
    throw new Error(`write went to ${calls.write[0]} first but read primary was ${primary}`)
  }
  return {
    primary,
    shadowRead: calls.read.some((name) => name !== primary),
    shadowWrite: calls.write.length > 1,
    calls,
  }
}

async function observe(row) {
  const spec = row.observe
  if (spec.kind === 'unobserved') return { unobserved: spec.reason }
  const mod = await importRepo(spec.module)
  const target = mod[spec.export]
  if (target == null) throw new Error(`${spec.module} has no export ${spec.export}`)
  switch (spec.kind) {
    case 'hybrid-store':
      return normalizePolicy(target.resolveStoragePolicy({}))
    case 'hybrid-factory':
      return normalizePolicy(target(...(spec.args || [])).resolveStoragePolicy({}))
    case 'injected-backend':
      return probeInjectedBackend(target, spec.params)
    case 'mode-fn': {
      const result = target(...(spec.args || []))
      return normalizePolicy(spec.pick ? result?.[spec.pick] : result)
    }
    default:
      throw new Error(`unknown observe kind ${spec.kind}`)
  }
}

const CONSTRUCT_FIELDS = [
  'envPrefix',
  'keyspaceId',
  'authoritySource',
  'promoteOnFallback',
  'storagePolicyFallback',
]

/**
 * Call the declared factory with its own injection seam replaced by a spy and return
 * every argument object it hands to the store factory (absent field → null). The
 * spy returns an empty object: nothing is constructed, no IO.
 */
async function captureConstruction(spec) {
  const target = (await importRepo(spec.module))[spec.export]
  if (typeof target !== 'function') throw new Error(`${spec.module} has no function ${spec.export}`)
  const captured = []
  const spy = (options) => {
    captured.push(
      Object.fromEntries(
        CONSTRUCT_FIELDS.map((field) => [
          field,
          Object.hasOwn(options ?? {}, field) ? options[field] : null,
        ])
      )
    )
    return {}
  }
  target(...(spec.args || []), { [spec.seamOption]: spy })
  return captured
}

async function main() {
  const { STORAGE_KEYSPACES } = await importRepo('api/_lib/storage-keyspace-registry.js')
  const { CONSTRUCT_SCENARIOS, DIAG_SCENARIOS, PROBE_MARKER } = await importRepo(
    'scripts/lib/storage-keyspace-discovery.mjs'
  )
  const { collectStorageDiagnostics } = await importRepo('api/__diag/storage.js')
  const baseEnv = { ...process.env }
  const result = { envKeys: Object.keys(baseEnv).sort(), observations: {}, diag: {}, tables: {} }

  for (const scenario of DIAG_SCENARIOS) {
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, baseEnv, scenario.env)
    for (const row of STORAGE_KEYSPACES) {
      const slot = (result.observations[row.envPrefix] ||= {})
      try {
        slot[scenario.id] = await observe(row)
      } catch (error) {
        slot[scenario.id] = { error: String(error?.message || error) }
      }
    }
    const diag = collectStorageDiagnostics(
      { ...process.env },
      { divergenceLogDir: path.join(repoRoot, '.storage-keyspace-probe-does-not-exist') }
    )
    result.diag[scenario.id] = diag.policies.map((policy) => ({
      prefix: policy.prefix,
      ...normalizePolicy(policy),
    }))
  }

  const resetEnv = (extra = {}) => {
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, baseEnv, extra)
  }
  resetEnv()
  const tables = new Map()
  for (const row of STORAGE_KEYSPACES) {
    for (const site of row.sites) {
      if (site.table) tables.set(`${site.table.module}#${site.table.export}`, site.table)
    }
  }
  // env matrix (FIX2 §2.4): one capture per scenario, env reset before each
  result.constructions = {}
  for (const row of STORAGE_KEYSPACES) {
    for (const [index, site] of row.sites.entries()) {
      if (!site.construct) continue
      const slot = (result.constructions[`${row.envPrefix}#${index}`] = {})
      for (const scenario of CONSTRUCT_SCENARIOS) {
        resetEnv(scenario.env(row))
        try {
          slot[scenario.id] = await captureConstruction(site.construct)
        } catch (error) {
          slot[scenario.id] = { error: String(error?.message || error) }
        }
      }
    }
  }
  resetEnv()
  result.tableFrozen = {}
  for (const [id, table] of tables) {
    try {
      const value = (await importRepo(table.module))[table.export]
      result.tables[id] = Object.values(value || {}).map((entry) => ({
        envPrefix: entry?.envPrefix ?? null,
        keyspaceId: entry?.keyspaceId ?? entry?.id ?? null,
      }))
      result.tableFrozen[id] = {
        table: Object.isFrozen(value),
        entries: Object.values(value || {}).every((entry) => Object.isFrozen(entry)),
      }
    } catch (error) {
      result.tables[id] = { error: String(error?.message || error) }
    }
  }
  process.stdout.write(`\n${PROBE_MARKER}${JSON.stringify(result)}\n`)
}

main().catch((error) => {
  process.stderr.write(`[storage-keyspace-probe] ${error?.stack || error}\n`)
  process.exit(1)
})
