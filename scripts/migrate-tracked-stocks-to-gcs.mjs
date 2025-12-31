import process from 'node:process'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { getPrivateBlobToken } from '../api/_lib/blob-tokens.js'
import { gcsReadWithVersion, gcsWriteIfGeneration } from '../api/_lib/gcs-storage.js'
import { loadLocalEnvIfPresent } from '../api/_lib/local-env.js'
import { extractBlobPathname } from '../api/_lib/signed-url.js'
import { blobGet as get, blobList as list } from '../api/_lib/vercel-blob-store.js'
import {
  acquireMigrationLock,
  assertSafeBuckets,
  parseArgs,
} from './migrate-last-success-to-gcs.mjs'

export const DEFAULT_STATE_PATH = path.resolve('.tmp/migration-state/tracked-stocks.json')
export const DEFAULT_LOCK_PATH = path.resolve('.tmp/migration-state/tracked-stocks.lock')
const TRACKED_STOCKS_PREFIX = 'tracked-stocks/'
const TRACKED_STOCKS_KEY_PATTERN = /^tracked-stocks\/([^/]+)\/latest\.json$/

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function parseGeneration(value) {
  const normalized = String(value || '').trim()
  if (!normalized) return null

  const generation = Number(normalized)
  if (!Number.isFinite(generation) || generation < 0) return null
  return generation
}

function getBucketName() {
  return String(process.env.GCS_BUCKET_PRIVATE || '').trim()
}

function resolvePaths(options = {}) {
  return {
    statePath: options.statePath || DEFAULT_STATE_PATH,
    lockPath: options.lockPath || DEFAULT_LOCK_PATH,
  }
}

export function buildInitialState(items, options) {
  return {
    version: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    mode: options.dryRun ? 'dry-run' : 'live',
    items: items.map((item) => ({
      ...item,
      status: 'pending',
      attempts: 0,
      sourceHash: null,
      destinationHash: null,
      bytes: null,
      generation: null,
      lastError: null,
      updatedAt: null,
    })),
  }
}

export async function readStateIfPresent({
  statePath = DEFAULT_STATE_PATH,
  readFileImpl = readFile,
} = {}) {
  try {
    return JSON.parse(await readFileImpl(statePath, 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

export async function writeState(
  state,
  {
    statePath = DEFAULT_STATE_PATH,
    mkdirImpl = mkdir,
    writeFileImpl = writeFile,
    now = new Date(),
  } = {}
) {
  await mkdirImpl(path.dirname(statePath), { recursive: true })
  state.updatedAt = new Date(now).toISOString()
  await writeFileImpl(statePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
}

function createItemFromKey(key, bucketName) {
  const match = TRACKED_STOCKS_KEY_PATTERN.exec(String(key || '').trim())
  if (!match) return null

  return {
    key: match[0],
    portfolioId: match[1],
    bucketName,
  }
}

export async function loadKeyInventory({
  listImpl = list,
  getPrivateBlobTokenImpl = getPrivateBlobToken,
} = {}) {
  const token = String(getPrivateBlobTokenImpl() || '').trim()
  if (!token) {
    throw new Error('BLOB_READ_WRITE_TOKEN is required for tracked-stocks migration reads')
  }

  const bucketName = getBucketName()
  const items = new Map()
  let cursor = null

  do {
    const page = await listImpl({
      token,
      prefix: TRACKED_STOCKS_PREFIX,
      cursor: cursor || undefined,
      limit: 1000,
    })

    for (const blob of Array.isArray(page?.blobs) ? page.blobs : []) {
      const pathname = extractBlobPathname(blob?.pathname || blob?.url)
      const item = createItemFromKey(pathname, bucketName)
      if (item) items.set(item.key, item)
    }

    cursor = page?.cursor || null
  } while (cursor)

  return Array.from(items.values()).sort((left, right) => left.key.localeCompare(right.key))
}

function mergeInventory(existingItems = [], inventory = []) {
  const merged = new Map((Array.isArray(existingItems) ? existingItems : []).map((item) => [item.key, item]))

  for (const item of inventory) {
    if (merged.has(item.key)) continue
    merged.set(item.key, {
      ...item,
      status: 'pending',
      attempts: 0,
      sourceHash: null,
      destinationHash: null,
      bytes: null,
      generation: null,
      lastError: null,
      updatedAt: null,
    })
  }

  return Array.from(merged.values()).sort((left, right) => left.key.localeCompare(right.key))
}

export async function readSource(
  item,
  { getImpl = get, getPrivateBlobTokenImpl = getPrivateBlobToken } = {}
) {
  const token = String(getPrivateBlobTokenImpl() || '').trim()
  if (!token) {
    throw new Error('BLOB_READ_WRITE_TOKEN is required for tracked-stocks migration reads')
  }

  try {
    const blob = await getImpl(item.key, {
      access: 'private',
      token,
      useCache: false,
    })
    if (!blob) return null

    const buffer = Buffer.from(await new Response(blob.stream).arrayBuffer())
    return {
      key: item.key,
      buffer,
      bytes: buffer.length,
      contentType: blob.contentType || 'application/json',
    }
  } catch (error) {
    if (error?.name === 'BlobNotFoundError') return null
    throw error
  }
}

export async function readDestination(
  item,
  { gcsReadWithVersionImpl = gcsReadWithVersion } = {}
) {
  return gcsReadWithVersionImpl(item.bucketName, item.key)
}

export async function migrateItem(item, options, deps = {}) {
  const readSourceImpl = deps.readSourceImpl || ((entry) => readSource(entry, deps))
  const readDestinationImpl = deps.readDestinationImpl || ((entry) => readDestination(entry, deps))
  const gcsWriteIfGenerationImpl = deps.gcsWriteIfGenerationImpl || gcsWriteIfGeneration

  const source = await readSourceImpl(item)
  if (!source) {
    return {
      status: 'source-missing',
      bytes: 0,
      sourceHash: null,
      destinationHash: null,
      generation: null,
      contentType: null,
    }
  }

  const sourceHash = sha256(source.buffer)
  const existingDestination = await readDestinationImpl(item)
  const existingDestinationHash = existingDestination ? sha256(existingDestination.body) : null

  if (options.dryRun) {
    return {
      status:
        existingDestinationHash == null
          ? 'dry-run-copy'
          : existingDestinationHash === sourceHash
            ? 'dry-run-skip'
            : 'dry-run-skip-existing',
      bytes: source.bytes,
      sourceHash,
      destinationHash: existingDestinationHash,
      generation: existingDestination?.generation || null,
      contentType: source.contentType,
    }
  }

  if (existingDestinationHash === sourceHash) {
    return {
      status: 'skipped-existing-match',
      bytes: source.bytes,
      sourceHash,
      destinationHash: existingDestinationHash,
      generation: existingDestination?.generation || null,
      contentType: source.contentType,
    }
  }

  if (existingDestinationHash != null) {
    return {
      status: 'skipped-existing-present',
      bytes: source.bytes,
      sourceHash,
      destinationHash: existingDestinationHash,
      generation: existingDestination?.generation || null,
      contentType: source.contentType,
    }
  }

  let writtenGeneration = null

  try {
    const writeResult = await gcsWriteIfGenerationImpl(item.bucketName, item.key, source.buffer, 0, {
      contentType: source.contentType,
      cacheControl: 'no-store',
      public: false,
    })
    writtenGeneration = parseGeneration(writeResult?.generation)
  } catch (error) {
    if (error?.code !== 'PRECONDITION_FAILED') throw error

    const racedDestination = await readDestinationImpl(item)
    const racedDestinationHash = racedDestination ? sha256(racedDestination.body) : null

    return {
      status:
        racedDestinationHash === sourceHash ? 'skipped-existing-match' : 'skipped-existing-present',
      bytes: source.bytes,
      sourceHash,
      destinationHash: racedDestinationHash,
      generation: racedDestination?.generation || null,
      contentType: source.contentType,
    }
  }

  const verifiedDestination = await readDestinationImpl(item)
  const verifiedDestinationHash = verifiedDestination ? sha256(verifiedDestination.body) : null
  const verifiedGeneration = parseGeneration(verifiedDestination?.generation)

  if (!verifiedDestination) {
    throw new Error(`verify failed for gs://${item.bucketName}/${item.key}: not found`)
  }

  if (!verifiedGeneration) {
    throw new Error(`verify failed for gs://${item.bucketName}/${item.key}: missing generation`)
  }

  if (writtenGeneration != null && verifiedGeneration > writtenGeneration) {
    return {
      status: 'skipped-raced-newer',
      bytes: source.bytes,
      sourceHash,
      destinationHash: verifiedDestinationHash,
      generation: verifiedDestination.generation || null,
      contentType: source.contentType,
    }
  }

  if (writtenGeneration != null && verifiedGeneration < writtenGeneration) {
    throw new Error(
      `verify failed for gs://${item.bucketName}/${item.key}: generation regressed from ${writtenGeneration} to ${verifiedGeneration}`
    )
  }

  if (verifiedDestinationHash !== sourceHash) {
    throw new Error(`verify failed for gs://${item.bucketName}/${item.key}: payload mismatch`)
  }

  return {
    status: 'done',
    bytes: source.bytes,
    sourceHash,
    destinationHash: verifiedDestinationHash,
    generation: verifiedDestination.generation || null,
    contentType: source.contentType,
  }
}

export function printItemSummary(item, outcome, options, { consoleImpl = console } = {}) {
  const label = options.dryRun ? 'dry-run' : outcome.status
  consoleImpl.log(
    `[${label}] ${item.key} -> gs://${item.bucketName}/${item.key} (${outcome.bytes || 0} bytes${outcome.contentType ? `, ${outcome.contentType}` : ''})`
  )
}

export async function runMigration(rawOptions = {}, deps = {}) {
  const options = {
    dryRun: Boolean(rawOptions.dryRun),
    resume: Boolean(rawOptions.resume),
  }
  const paths = resolvePaths(rawOptions)
  const consoleImpl = deps.consoleImpl || console
  const lock = deps.acquireMigrationLockImpl || acquireMigrationLock
  const loadKeyInventoryImpl = deps.loadKeyInventoryImpl || loadKeyInventory
  const readStateIfPresentImpl = deps.readStateIfPresentImpl || readStateIfPresent
  const writeStateImpl = deps.writeStateImpl || writeState
  const migrateItemImpl = deps.migrateItemImpl || migrateItem
  const bucketName = getBucketName()

  assertSafeBuckets([{ bucketName }])

  const releaseLock = await lock({
    lockPath: paths.lockPath,
    mkdirImpl: deps.mkdirImpl,
    readFileImpl: deps.readFileImpl,
    unlinkImpl: deps.unlinkImpl || unlink,
    writeFileImpl: deps.writeFileImpl,
    consoleImpl,
    killImpl: deps.killImpl,
    now: deps.now,
  })

  try {
    const inventory = await loadKeyInventoryImpl({
      listImpl: deps.listImpl,
      getPrivateBlobTokenImpl: deps.getPrivateBlobTokenImpl,
    })

    if (inventory.length === 0) {
      throw new Error('No tracked-stocks keys were found in the Blob prefix')
    }

    const existingState = options.resume
      ? await readStateIfPresentImpl({
          statePath: paths.statePath,
          readFileImpl: deps.readFileImpl,
        })
      : null
    const state = existingState || buildInitialState(inventory, options)
    if (existingState) {
      state.items = mergeInventory(state.items, inventory)
    }

    await writeStateImpl(state, {
      statePath: paths.statePath,
      mkdirImpl: deps.mkdirImpl,
      writeFileImpl: deps.writeFileImpl,
      now: deps.now,
    })

    for (const item of state.items) {
      if (
        options.resume &&
        [
          'done',
          'skipped-raced-newer',
          'skipped-existing-match',
          'skipped-existing-present',
          'source-missing',
        ].includes(String(item.status || ''))
      ) {
        consoleImpl.log(`[resume-skip] ${item.key} (${item.status})`)
        continue
      }

      item.attempts = Number(item.attempts || 0) + 1
      item.lastError = null

      try {
        const outcome = await migrateItemImpl(item, options, deps)
        Object.assign(item, outcome, {
          updatedAt: new Date(deps.now || new Date()).toISOString(),
        })
        printItemSummary(item, outcome, options, { consoleImpl })
      } catch (error) {
        item.status = 'error'
        item.lastError = error?.message || String(error)
        item.updatedAt = new Date(deps.now || new Date()).toISOString()
        await writeStateImpl(state, {
          statePath: paths.statePath,
          mkdirImpl: deps.mkdirImpl,
          writeFileImpl: deps.writeFileImpl,
          now: deps.now,
        })
        throw error
      }

      await writeStateImpl(state, {
        statePath: paths.statePath,
        mkdirImpl: deps.mkdirImpl,
        writeFileImpl: deps.writeFileImpl,
        now: deps.now,
      })
    }

    const summary = {
      dryRun: options.dryRun,
      resume: options.resume,
      totalItems: state.items.length,
      done: state.items.filter((item) => item.status === 'done').length,
      skippedRacedNewer: state.items.filter((item) => item.status === 'skipped-raced-newer').length,
      skippedExistingMatch: state.items.filter((item) => item.status === 'skipped-existing-match')
        .length,
      skippedExistingPresent: state.items.filter((item) => item.status === 'skipped-existing-present')
        .length,
      missing: state.items.filter((item) => item.status === 'source-missing').length,
      dryRunCopy: state.items.filter((item) => item.status === 'dry-run-copy').length,
      dryRunSkip: state.items.filter((item) => item.status === 'dry-run-skip').length,
      dryRunSkipExisting: state.items.filter((item) => item.status === 'dry-run-skip-existing')
        .length,
      statePath: paths.statePath,
      lockPath: paths.lockPath,
    }

    consoleImpl.log(JSON.stringify(summary, null, 2))
    return { state, summary }
  } finally {
    await releaseLock()
  }
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  ;(deps.loadLocalEnvIfPresentImpl || loadLocalEnvIfPresent)()
  const options = parseArgs(argv)
  return runMigration(options, deps)
}

const isDirectRun =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href

if (isDirectRun) {
  main().catch((error) => {
    console.error('[migrate-tracked-stocks-to-gcs] failed:', error?.message || error)
    process.exitCode = 1
  })
}
