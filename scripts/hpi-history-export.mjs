#!/usr/bin/env node
// @ts-check
// #1118: read-only export of the native HPI history stores into one `hpi-history-archive-v1` file.
// Reads GCS objects directly: the hybrid store read promotes into the local mirror and can answer from
// cache when its breaker is open. No store write, no revision, no dotenv; captures come only from stored bytes.
import { createResearchQuery } from './lib/finmind-research-cli.mjs'
import { existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { gcsHead, gcsListPrefix, gcsReadWithVersion } from '../api/_lib/gcs-storage.js'
import { hashRecord, isCalendarDate } from '../api/_lib/jcs.js'
import {
  createHoldingsEvidenceStore,
  getHoldingsEvidenceKey,
  getHoldingsEvidenceSupersessionKey,
} from '../api/_lib/holdings-evidence-store.js'
import { createHoldingsPriceIndexStore, parseKey } from '../api/_lib/holdings-price-index-store.js'
import {
  closePriceStore,
  getClosePriceKey,
  getClosePriceSupersessionKey,
} from '../api/_lib/close-price-store.js'
import {
  assertHead,
  assertManifest,
  createCorporateActionManifestsStore,
  getManifestHeadKey,
  getManifestVersionKey,
  isRawKey,
  parseManifestVersionKey,
} from '../api/_lib/corporate-action-manifests-store.js'
import {
  buildTwseSummaryUrl,
  datasetKeyFor,
  extractTwseAssertions,
  parseTwseSummary,
} from '../api/_lib/quantity-action-certificates.js'
import { buildTpexBulletinUrl } from '../api/_lib/adapters/tpex-corporate-actions.js'
import {
  buildTwseEtfSplitUrl,
  extractTwseEtfSplitAssertions,
  parseTwseEtfSplitTable,
} from '../api/_lib/adapters/twse-etf-split.js'
import { loadSecurityMaster } from '../api/_lib/adapters/security-master.js'
import { formatTaipeiDate } from '../src/lib/datetime.js'
import { assertArchive } from './hpi-history-audit.mjs'
import { isMainModule } from './lib/is-main-module.mjs'

const TOOL = 'hpi-history-export'
const READ_CONCURRENCY = 8
const fail = (message) => {
  throw new Error(`[${TOOL}] ${message}`)
}
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const own = (map, key) => (Object.hasOwn(map, key) ? map[key] : null)
const sortedObject = (map) =>
  Object.fromEntries([...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
// BOM kept: a stored BOM is not JSON, and the strict decoder never repairs bytes.
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

const tryKey = (build) => {
  try {
    return build()
  } catch {
    return null
  }
}
const MANIFEST_HEAD_RE =
  /^corporate-action-manifests\/(twse|tpex)\/([^/]+)\/(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})\/(official|finmind)\/head\.json$/u

/**
 * Native key grammar per prefix: each candidate must round-trip through the owning store's key builder.
 * @returns {{ date: string | null } | null} null = not a native key of this prefix
 */
function nativeKey(prefix, key) {
  if (prefix === 'holdings-evidence/') {
    const match =
      /^holdings-evidence\/portfolios\/([^/]+)\/(supersessions\/)?(\d{4}-\d{2}-\d{2})\.json$/u.exec(
        key
      )
    if (!match || !isCalendarDate(match[3])) return null
    const build = match[2] ? getHoldingsEvidenceSupersessionKey : getHoldingsEvidenceKey
    return tryKey(() => build(match[1], match[3])) === key ? { date: match[3] } : null
  }
  if (prefix === 'holdings-price-index/' || prefix === 'holdings-price-index-shadow/') {
    const locator = parseKey(key)
    if (!locator || key.split('/')[0] !== prefix.slice(0, -1)) return null
    return {
      date:
        locator.economicDate ??
        locator.rootObservationDate ??
        (locator.kind === 'run' ? String(locator.runId).slice(0, 10) : null),
    }
  }
  if (prefix === 'close-price/') {
    const match = /^close-price\/(supersessions\/)?(\d{4}-\d{2}-\d{2})\.json$/u.exec(key)
    if (!match || !isCalendarDate(match[2])) return null
    const build = match[1] ? getClosePriceSupersessionKey : getClosePriceKey
    return tryKey(() => build(match[2])) === key ? { date: match[2] } : null
  }
  if (prefix === 'corporate-action-raw/') return isRawKey(key) ? { date: null } : null
  if (prefix === 'corporate-action-manifests/') {
    const version = parseManifestVersionKey(key)
    if (version)
      return tryKey(() => getManifestVersionKey(version, version.version)) === key
        ? { date: version.periodEnd }
        : null
    const match = MANIFEST_HEAD_RE.exec(key)
    if (!match) return null
    const [, market, code, periodStart, periodEnd, source] = match
    const locator = { market, code, periodStart, periodEnd, source }
    return tryKey(() => getManifestHeadKey(locator)) === key ? { date: periodEnd } : null
  }
  return null
}

/** Every native area lives in the private bucket; a non-gcs primary is a rollback mode, not an authority. */
function resolveSources() {
  const evidence = createHoldingsEvidenceStore()
  const manifests = createCorporateActionManifestsStore()
  const sources = [
    { prefix: 'holdings-evidence/', store: evidence, required: 'evidence' },
    {
      prefix: 'holdings-price-index/',
      store: createHoldingsPriceIndexStore('canonical'),
      required: 'hpi',
    },
    {
      prefix: 'holdings-price-index-shadow/',
      store: createHoldingsPriceIndexStore('shadow'),
      required: 'hpi',
    },
    { prefix: 'close-price/', store: closePriceStore, required: 'close' },
    { prefix: 'corporate-action-raw/', store: manifests, required: null },
    { prefix: 'corporate-action-manifests/', store: manifests, required: null },
  ]
  const buckets = new Set()
  for (const source of sources) {
    const policy = source.store.resolveStoragePolicy({})
    if (String(policy?.primary || '') !== 'gcs')
      fail(`${source.prefix}: storage primary must be gcs, got '${policy?.primary || 'unknown'}'`)
    const descriptor = source.store.resolveListDescriptor(source.prefix)
    if (descriptor.gcsPrefix !== source.prefix)
      fail(`${source.prefix}: gcs prefix differs from the logical prefix`)
    if (!descriptor.bucketName) fail('GCS_BUCKET_PRIVATE is required')
    buckets.add(descriptor.bucketName)
  }
  if (buckets.size !== 1) fail('native areas resolve to more than one bucket')
  return {
    bucket: [...buckets][0],
    prefixes: sources.map(({ prefix, required }) => ({ prefix, required })),
  }
}

async function listPrefix(listImpl, bucket, prefix) {
  const keys = new Set()
  const cursors = new Set()
  let cursor = null
  do {
    const page = await listImpl(bucket, prefix, { cursor, limit: 1000 })
    if (!object(page) || !Array.isArray(page.items)) fail(`${prefix}: malformed list page`)
    for (const item of page.items) {
      const key = item?.key
      if (typeof key !== 'string' || !key.startsWith(prefix))
        fail(`${prefix}: list item outside the prefix`)
      if (keys.has(key)) fail(`${prefix}: a key is listed twice (${key})`)
      keys.add(key)
    }
    cursor = page.cursor || null
    if (cursor && cursors.has(cursor)) fail(`${prefix}: list cursor repeated`)
    if (cursor) cursors.add(cursor)
  } while (cursor)
  return [...keys].sort()
}

/** Bounded parallelism; the first failure stops the remaining workers from starting new requests. */
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length)
  let next = 0
  let failed = false
  const worker = async () => {
    while (!failed && next < items.length) {
      const index = next++
      try {
        results[index] = await fn(items[index])
      } catch (error) {
        failed = true
        throw error
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

async function readObject(readImpl, bucket, key) {
  const result = await readImpl(bucket, key)
  if (!result) fail(`${key}: listed but the read found nothing`)
  if (result.generation == null || String(result.generation) === '')
    fail(`${key}: read returned no generation`)
  let text = ''
  try {
    text = decoder.decode(result.body)
  } catch {
    fail(`${key}: body is not strict UTF-8`)
  }
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    fail(`${key}: body is not JSON`)
  }
  // The audit reads a stored null as "absent": exporting it would disguise corruption as a missing object.
  if (payload === null) fail(`${key}: stored payload is JSON null`)
  if (!object(payload)) fail(`${key}: stored payload is not a JSON object`)
  return { payload, generation: String(result.generation) }
}

/**
 * Replay captures re-derived from the CURRENT head manifest of every locator (never the highest version):
 * request keys use the builder's own URL functions, bodies the stored coverage / row-bundle bytes.
 * A key reached with two different bodies is withheld and reported, never chosen.
 */
async function deriveCaptures(objects) {
  const http = new Map()
  const finmind = new Map()
  const ratios = new Map()
  const conflicts = new Map()
  const offer = (kind, map, key, value, origin) => {
    const text = JSON.stringify(value)
    const id = `${kind}\u0000${key}`
    const known = map.get(key)
    if (!known) {
      map.set(key, { value, text, origins: new Set([origin]) })
      return
    }
    known.origins.add(origin)
    if (known.text === text) return
    const conflict = conflicts.get(id) ?? {
      kind,
      key,
      variants: new Set([known.text]),
      origins: known.origins,
    }
    conflict.variants.add(text)
    for (const o of known.origins) conflict.origins.add(o)
    conflicts.set(id, conflict)
  }
  const body = (rawKey) => {
    const raw = own(objects, rawKey)
    return object(raw) && typeof raw.body === 'string' ? raw.body : null
  }
  const json = (text) => {
    try {
      return { ok: true, value: JSON.parse(String(text)) }
    } catch {
      return { ok: false, value: null }
    }
  }
  for (const headKey of Object.keys(objects).sort()) {
    if (!MANIFEST_HEAD_RE.test(headKey)) continue
    const head = objects[headKey]
    if (!tryKey(() => assertHead(head))) continue
    const manifest = own(objects, head.manifestKey)
    if (!tryKey(() => assertManifest(manifest))) continue
    if (getManifestHeadKey(manifest) !== headKey || manifest.manifestVersion !== head.version)
      continue
    if (hashRecord(manifest) !== head.manifestHash) continue
    const origin = head.manifestKey
    for (const coverage of manifest.coverages) {
      const filter = json(coverage.filterRule).value
      if (
        !object(filter) ||
        filter.code !== manifest.code ||
        filter.market !== manifest.market ||
        filter.family !== coverage.family ||
        filter.endpointOrDataset !== coverage.endpointOrDataset ||
        filter.source !== manifest.source
      )
        continue
      const coverageBody = body(coverage.coverageObjectKey)
      if (coverageBody === null) continue
      const window = { startDate: coverage.requestRange.start, endDate: coverage.requestRange.end }
      const endpoint = coverage.endpointOrDataset
      const code = manifest.code
      if (manifest.source === 'finmind') {
        const datasetKey = tryKey(() => datasetKeyFor(endpoint))
        const rows = json(coverageBody)
        if (!datasetKey || !rows.ok || !Array.isArray(rows.value)) continue
        // buildQuantityActionCertificate queries the whole-market par-value dataset with code ''.
        const queryCode = endpoint === 'TaiwanStockParValueChange' ? '' : code
        offer(
          'finmind',
          finmind,
          JSON.stringify([datasetKey, queryCode, window.startDate, window.endDate]),
          { data: rows.value },
          origin
        )
        continue
      }
      const payload = json(coverageBody)
      if (manifest.market === 'tpex') {
        const url = tryKey(() => buildTpexBulletinUrl(endpoint, window))
        if (url) offer('http', http, url, { status: 200, body: coverageBody }, origin)
        continue
      }
      if (filter.instrumentType === 'etf') {
        const url = tryKey(() => buildTwseEtfSplitUrl(endpoint, window))
        if (!url) continue
        offer('http', http, url, { status: 200, body: coverageBody }, origin)
        const parsed = tryKey(() => parseTwseEtfSplitTable(endpoint, payload.value, window))
        if (!parsed) continue
        for (const row of extractTwseEtfSplitAssertions(parsed, { code })) {
          if (row.family !== coverage.family) continue
          // The production runner passes no archiveRatioFor: the replayed answer is an explicit null.
          ratios.set(JSON.stringify([code, coverage.family, row.effectiveDate]), null)
        }
        continue
      }
      const summary = tryKey(() => buildTwseSummaryUrl(endpoint, window))
      if (!summary) continue
      offer('http', http, summary.url, { status: 200, body: coverageBody }, origin)
      const parsed = tryKey(() => parseTwseSummary(endpoint, payload.value, window))
      if (!parsed || parsed.status !== 'ok') continue
      const assertions = await extractTwseAssertions(endpoint, parsed, {
        code,
        loadDetail: async () => null,
        archiveRatioFor: async ({ code: rowCode, family, effectiveDate }) => {
          ratios.set(JSON.stringify([rowCode, family, effectiveDate]), null)
          return null
        },
      })
      // Bundles are stored in assertion order; a row mismatch means the pairing is unknown, so no capture.
      if (assertions.length !== coverage.rawObjectKeys.length) continue
      assertions.forEach((assertion, index) => {
        const bundle = json(body(coverage.rawObjectKeys[index]))
        if (
          !assertion.detailUrl ||
          !bundle.ok ||
          !object(bundle.value) ||
          typeof bundle.value.detail !== 'string' ||
          hashRecord(bundle.value.row) !== hashRecord(assertion.row)
        )
          return
        offer('http', http, assertion.detailUrl, { status: 200, body: bundle.value.detail }, origin)
      })
    }
  }
  const withheld = (kind, map) => {
    for (const conflict of conflicts.values()) if (conflict.kind === kind) map.delete(conflict.key)
    return new Map([...map.entries()].map(([key, entry]) => [key, entry.value]))
  }
  return {
    httpResponses: sortedObject(withheld('http', http)),
    finmindResponses: sortedObject(withheld('finmind', finmind)),
    quantityRatios: sortedObject(ratios),
    captureConflicts: [...conflicts.values()]
      .map((conflict) => ({
        kind: conflict.kind,
        key: conflict.key,
        variantCount: conflict.variants.size,
        manifestKeys: [...conflict.origins].sort(),
      }))
      .sort((a, b) => (`${a.kind} ${a.key}` < `${b.kind} ${b.key}` ? -1 : 1)),
  }
}

/**
 * The governor's default recorder appends a failed query to the silent-drop log store (a private GCS CAS
 * write plus a local mirror file); an export writes only its archive, so the failure goes to stderr.
 * @param {{ dataset?: string | null, reason?: string }} entry
 */
async function reportSilentDrop({ dataset, reason }) {
  process.stderr.write(
    `[${TOOL}] FinMind ${dataset} failed (${reason}); not recorded in the silent-drop log\n`
  )
}

export async function realSecurityMasterDeps() {
  const queryFinMindDataset = createResearchQuery(import.meta.url)
  const { fetchListedStocksCatalog } = await import('../api/_lib/twse-market-data.js')
  // Same source wiring as api/_lib/hpi-runner/sources.js certifyIdentities, without a run signal and
  // without the silent-drop log write (the TWSE catalog records nothing unless given a recorder).
  return {
    queryFinMindDatasetImpl: (dataset, options = {}) =>
      queryFinMindDataset(dataset, { ...options, silentDropRecorder: reportSilentDrop }),
    fetchListedStocksCatalogImpl: (options = {}) =>
      fetchListedStocksCatalog({ ...options, fetchImpl: fetch, strictShape: true }),
    fetchImpl: fetch,
  }
}

/**
 * @param {{ securityMaster?: boolean, deps?: {
 *   gcsListPrefixImpl?: Function, gcsReadWithVersionImpl?: Function, gcsHeadImpl?: Function,
 *   securityMasterDeps?: any, now?: () => Date, concurrency?: number } }} [options]
 */
export async function exportHistoryArchive({ securityMaster = true, deps = {} } = {}) {
  const listImpl = deps.gcsListPrefixImpl ?? gcsListPrefix
  const readImpl = deps.gcsReadWithVersionImpl ?? gcsReadWithVersion
  const headImpl = deps.gcsHeadImpl ?? gcsHead
  const now = deps.now ?? (() => new Date())
  const startedAt = now().toISOString()
  const { bucket, prefixes } = resolveSources()

  let identity
  if (securityMaster) {
    const loaded = await loadSecurityMaster(
      deps.securityMasterDeps ?? (await realSecurityMasterDeps())
    )
    if (!loaded.ok) fail(`security master unavailable: ${loaded.why}`)
    identity = { capturedAt: now().toISOString(), ...loaded.sources }
  }

  const listAll = async () => {
    const listed = new Map()
    for (const { prefix } of prefixes)
      listed.set(prefix, await listPrefix(listImpl, bucket, prefix))
    return listed
  }
  const first = await listAll()
  for (const required of ['evidence', 'close', 'hpi'])
    if (
      prefixes
        .filter((source) => source.required === required)
        .every(({ prefix }) => first.get(prefix).length === 0)
    )
      fail(
        `required native area is empty (${prefixes
          .filter((source) => source.required === required)
          .map(({ prefix }) => prefix)
          .join(' | ')}); a missing bucket also lists empty`
      )

  const native = []
  const excludedKeys = []
  const dates = new Map()
  for (const [prefix, keys] of first)
    for (const key of keys) {
      const parsed = nativeKey(prefix, key)
      if (!parsed) excludedKeys.push(key)
      else {
        native.push(key)
        if (parsed.date) dates.set(key, parsed.date)
      }
    }

  const read = await mapLimit(native, deps.concurrency ?? READ_CONCURRENCY, (key) =>
    readObject(readImpl, bucket, key)
  )
  const objects = new Map(native.map((key, index) => [key, read[index].payload]))
  const generations = new Map(native.map((key, index) => [key, read[index].generation]))

  // Consistency: the full key set again, then every exported object's generation against its read.
  const second = await listAll()
  for (const { prefix } of prefixes) {
    const before = first.get(prefix)
    const after = second.get(prefix)
    if (before.length !== after.length || before.some((key, index) => key !== after[index]))
      fail(`${prefix}: inventory changed during export (${before.length} → ${after.length} keys)`)
  }
  await mapLimit(native, deps.concurrency ?? READ_CONCURRENCY, async (key) => {
    const head = await headImpl(bucket, key)
    if (!head) fail(`${key}: disappeared during export`)
    if (head.generation == null || String(head.generation) !== generations.get(key))
      fail(`${key}: generation changed during export`)
  })

  const capturedAt = now().toISOString()
  const asOfDate = formatTaipeiDate(new Date(capturedAt))
  for (const [key, date] of dates) if (date > asOfDate) fail(`${key}: dated beyond ${asOfDate}`)

  const plainObjects = sortedObject(objects)
  const captures = await deriveCaptures(plainObjects)
  const counts = Object.fromEntries(
    prefixes.map(({ prefix }) => [
      prefix,
      first.get(prefix).filter((key) => objects.has(key)).length,
    ])
  )
  const archive = {
    schema: 'hpi-history-archive-v1',
    inventoryComplete: true,
    capturedAt,
    asOfDate,
    objects: plainObjects,
    ...(identity ? { securityMaster: identity } : {}),
    httpResponses: captures.httpResponses,
    finmindResponses: captures.finmindResponses,
    quantityRatios: captures.quantityRatios,
    exporter: {
      tool: TOOL,
      startedAt,
      bucket,
      objectCounts: counts,
      excludedKeys: excludedKeys.sort(),
      captureConflicts: captures.captureConflicts,
      securityMaster: identity ? 'captured' : 'omitted',
      generations: sortedObject(generations),
    },
  }
  assertArchive(archive)
  return archive
}

/** @param {string[]} argv @param {Parameters<typeof exportHistoryArchive>[0]['deps']} [deps] */
export async function run(argv, deps = {}) {
  let output = ''
  let securityMaster = true
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--output-dir') output = argv[++i] ?? ''
    else if (arg === '--no-security-master') securityMaster = false
    else fail(`unknown argument ${arg}`)
  }
  if (!output) fail('--output-dir is required')
  const target = path.resolve(output)
  // A new directory per run: nothing existing is overwritten, and a failed run leaves no file at all.
  if (existsSync(target)) fail('--output-dir must not exist yet')
  if (!statSync(path.dirname(target), { throwIfNoEntry: false })?.isDirectory())
    fail('--output-dir parent must be an existing directory')
  const archive = await exportHistoryArchive({ securityMaster, deps })
  const bytes = `${JSON.stringify(archive)}\n`
  mkdirSync(target, { mode: 0o700 })
  const file = path.join(realpathSync(target), 'archive.json')
  writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 })
  const { exporter } = archive
  // No payload on stdout: objects carry private holdings.
  process.stdout.write(
    `${JSON.stringify({
      status: exporter.excludedKeys.length ? 'exported_with_excluded_keys' : 'exported',
      archive: file,
      archiveSha256: createHash('sha256').update(bytes).digest('hex'),
      capturedAt: archive.capturedAt,
      asOfDate: archive.asOfDate,
      objectCounts: exporter.objectCounts,
      excludedKeyCount: exporter.excludedKeys.length,
      captureConflictCount: exporter.captureConflicts.length,
      httpCaptureCount: Object.keys(archive.httpResponses).length,
      finmindCaptureCount: Object.keys(archive.finmindResponses).length,
      ratioCaptureCount: Object.keys(archive.quantityRatios).length,
      securityMaster: exporter.securityMaster,
      ...(exporter.securityMaster === 'omitted'
        ? {
            note: 'securityMaster omitted: auditing this archive reports identity_capture_missing (incomplete)',
          }
        : {}),
    })}\n`
  )
  return exporter.excludedKeys.length ? 1 : 0
}

if (isMainModule(import.meta.url))
  run(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code
    },
    (error) => {
      process.stderr.write(`${error.message}\n`)
      process.exitCode = 2
    }
  )
