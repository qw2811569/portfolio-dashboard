import { mkdir, readFile, writeFile, rename, unlink, rmdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  acquireOfficialDailySlot,
  releaseOfficialDailySlot,
} from './twse-official-daily-limiter.js'
import { DEFAULT_RETRY_PROFILES, retryWithBackoff } from './retry-with-backoff.js'
import {
  B1_ROUTES,
  B1_SCHEMA,
  parseOfficialPayload,
  rawHash,
  requireDate,
} from './valuation-official-b1.js'

const flights = new Map()
// Floor for the per-provider gap between two transport calls (same 'twse'/'tpex'
// spacing keys as the existing official adapters, so they share one queue).
export const OFFICIAL_MIN_SPACING_MS = DEFAULT_RETRY_PROFILES.singleShot.minSpacingMs
async function immutable(path, bytes) {
  try {
    await writeFile(path, bytes, { flag: 'wx' })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    if (!Buffer.from(await readFile(path)).equals(Buffer.from(bytes)))
      throw new Error('immutable-ledger-conflict')
  }
}
export async function sealRawArtifact(root, bytes) {
  await mkdir(join(resolve(root), 'raw'), { recursive: true })
  const hash = rawHash(bytes)
  await immutable(join(resolve(root), 'raw', `${hash}.raw`), bytes)
  return hash
}
export function officialRequest(market, kind, date, schemaVersion = B1_SCHEMA) {
  requireDate(date)
  const route = B1_ROUTES[market]?.[kind]
  if (!route) throw new Error('unsupported-official-route')
  const params =
    kind !== 'history'
      ? {}
      : market === 'TWSE'
        ? { date: date.replaceAll('-', ''), selectType: 'ALL', response: 'json' }
        : { date: date.replaceAll('-', '/'), cate: '', response: 'json' }
  return {
    provider: market === 'TWSE' ? 'twse' : 'tpex',
    market,
    kind,
    route,
    date,
    params,
    schemaVersion,
  }
}

// Explicit injected transport: this module has no default network path.
// `clock` ({ now, sleep }) exists for fake-clock tests; the spacing itself cannot be turned off.
export function createOfficialCollector({
  root,
  transport,
  schemaVersion = B1_SCHEMA,
  minSpacingMs = OFFICIAL_MIN_SPACING_MS,
  clock,
}) {
  if (!Number.isFinite(minSpacingMs) || minSpacingMs < OFFICIAL_MIN_SPACING_MS)
    throw new Error('invalid-provider-spacing')
  root = resolve(root)
  const keyFor = (request) => rawHash(JSON.stringify(request))
  async function initialize() {
    for (const name of ['raw', 'receipts', 'cache', 'locks'])
      await mkdir(join(root, name), { recursive: true })
  }
  async function readCached(request) {
    const path = join(root, 'cache', `${keyFor(request)}.json`)
    let pointer
    try {
      pointer = JSON.parse(await readFile(path, 'utf8'))
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw new Error('cache-corrupt')
    }
    const receiptBytes = await readFile(join(root, 'receipts', `${pointer.receiptId}.json`))
    if (rawHash(receiptBytes) !== pointer.receiptId) throw new Error('receipt-hash-mismatch')
    const receipt = JSON.parse(receiptBytes)
    if (
      receipt.status !== 'complete' ||
      JSON.stringify(receipt.request) !== JSON.stringify(request)
    )
      throw new Error('cache-scope-mismatch')
    const bytes = await readFile(join(root, 'raw', `${receipt.rawHash}.raw`))
    if (rawHash(bytes) !== receipt.rawHash) throw new Error('raw-hash-mismatch')
    const parsed = parseOfficialPayload(JSON.parse(bytes.toString('utf8')), request)
    return { receipt: { ...receipt, receiptId: pointer.receiptId }, parsed, cacheHit: true }
  }
  async function attempt(request) {
    await initialize()
    const cached = await readCached(request)
    if (cached) return cached
    const lock = join(root, 'locks', keyFor(request))
    try {
      await mkdir(lock)
    } catch (error) {
      if (error.code === 'EEXIST') throw new Error('batch-owner-locked')
      throw error
    }
    let bytes = null
    let receipt = {
      schemaVersion,
      request,
      requestedRange: { start: request.date, end: request.date },
      adapterVersion: B1_SCHEMA,
      parserVersion: B1_SCHEMA,
      fetchedAt: new Date().toISOString(),
      announcedAt: null,
      rawHash: null,
      payloadDates: [],
      rowCount: null,
      rawTotal: null,
      completenessSource: null,
      fields: null,
      evidence: null,
      status: 'failed',
      failure: null,
    }
    try {
      const afterLock = await readCached(request)
      if (afterLock) return afterLock
      if (typeof transport !== 'function') throw new Error('transport-not-authorized')
      await acquireOfficialDailySlot()
      let response
      try {
        // The one must-pass point before any provider call: wait for this provider's turn.
        response = await retryWithBackoff(() => transport(request), {
          maxAttempts: 1,
          spacingKey: request.provider,
          minSpacingMs,
          now: clock?.now,
          sleep: clock?.sleep,
        })
      } finally {
        releaseOfficialDailySlot()
      }
      if (!Buffer.isBuffer(response?.bytes) && typeof response?.bytes !== 'string')
        throw new Error('raw-bytes-required')
      bytes = Buffer.from(response.bytes)
      receipt.rawHash = rawHash(bytes)
      await immutable(join(root, 'raw', `${receipt.rawHash}.raw`), bytes)
      receipt.httpStatus = response.httpStatus
      const payload = JSON.parse(bytes.toString('utf8'))
      receipt.payloadDates =
        request.kind === 'history'
          ? [payload.date ?? null]
          : [
              ...new Set(
                Array.isArray(payload)
                  ? payload.map((row) => row.Date ?? row['出表日期'] ?? null)
                  : []
              ),
            ]
      receipt.payloadDateTokens =
        request.kind === 'history'
          ? [
              payload.date ?? null,
              ...(payload.tables?.[0]?.date != null ? [payload.tables[0].date] : []),
            ]
          : receipt.payloadDates
      const rawRows =
        request.kind === 'history' ? (payload.data ?? payload.tables?.[0]?.data) : payload
      receipt.rowCount = Array.isArray(rawRows) ? rawRows.length : null
      receipt.rawTotal = request.kind === 'history' ? (payload.total ?? null) : null
      receipt.fields = payload.fields ?? payload.tables?.[0]?.fields ?? null
      receipt.evidence = response.evidence ?? null
      if (response.httpStatus !== 200) throw new Error('http-failed')
      const parsed = parseOfficialPayload(payload, request)
      receipt.payloadDates = parsed.payloadDates
      receipt.rowCount = rawRows.length
      receipt.completenessSource = parsed.completenessSource
      const evidence = response.evidence
      if (
        !evidence ||
        evidence.complete !== true ||
        evidence.pageCount !== 1 ||
        evidence.expectedPageCount !== 1 ||
        evidence.totalRows !== rawRows.length ||
        evidence.truncated !== false
      )
        throw new Error('acquisition-incomplete')
      receipt.duplicates = parsed.duplicates
      receipt.invalidTokens = parsed.rows.flatMap((row) =>
        ['PE', 'PB']
          .filter((field) => row[field] && row[field].validity !== 'valid')
          .map((field) => ({ code: row.code, field, ...row[field] }))
      )
      receipt.status = 'complete'
      const receiptBytes = JSON.stringify(receipt)
      const receiptId = rawHash(receiptBytes)
      await immutable(join(root, 'receipts', `${receiptId}.json`), receiptBytes)
      const temporary = join(root, 'cache', `${keyFor(request)}.${randomUUID()}.tmp`)
      try {
        await writeFile(temporary, JSON.stringify({ receiptId }), { flag: 'wx' })
        await rename(temporary, join(root, 'cache', `${keyFor(request)}.json`))
      } finally {
        await unlink(temporary).catch((error) => {
          if (error.code !== 'ENOENT') throw error
        })
      }
      return { receipt: { ...receipt, receiptId }, parsed, cacheHit: false }
    } catch (error) {
      receipt.status = 'failed'
      receipt.failure = error.message
      const failureBytes = JSON.stringify(receipt)
      await immutable(join(root, 'receipts', `${rawHash(failureBytes)}.json`), failureBytes)
      throw error
    } finally {
      await rmdir(lock)
    }
  }
  return {
    root,
    request: (market, kind, date) => officialRequest(market, kind, date, schemaVersion),
    read: (market, kind, date) => readCached(officialRequest(market, kind, date, schemaVersion)),
    fetch(market, kind, date) {
      const request = officialRequest(market, kind, date, schemaVersion)
      const key = `${root}:${keyFor(request)}`
      if (flights.has(key)) return flights.get(key)
      const promise = attempt(request).finally(() => flights.delete(key))
      flights.set(key, promise)
      return promise
    },
  }
}
