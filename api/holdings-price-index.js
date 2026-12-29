// @ts-check

// GET /api/holdings-price-index?portfolioId= (PR-HPI-4; decision §4 v4, §2.3 v31 G5, v32).
// Reads only the canonical keyspace; until a promote run writes it, every portfolio is `head_missing`.

import { withApiAuth } from './_lib/auth-middleware.js'
import {
  benchmarkSnapshotStore,
  getBenchmarkSnapshotStoreKey,
} from './_lib/benchmark-snapshot-store.js'
import { benchmarkVerifyStore, getBenchmarkVerdictKey } from './_lib/benchmark-verify-store.js'
import {
  classifyStorageError,
  readHead as storeReadHead,
  readObservation as storeReadObservation,
} from './_lib/holdings-price-index-store.js'
import {
  ReaderDataError,
  buildPayloadFromHead,
  buildUnavailablePayload,
} from './_lib/holdings-price-index-reader.js'
import { isLocalVersion, localOnly } from './_lib/local-authority.js'
import { resolveMetricStoragePolicyId } from './_lib/portfolio-policy.js'
import { PortfolioAccessError, requirePortfolioOrLocalDev } from './_lib/require-portfolio.js'

const GCS_GENERATION = /^[1-9][0-9]*$/u
export const LINEARISE_ATTEMPTS = 2
export const READ_DEADLINE_MS = 20_000
const OBSERVATION_CACHE_LIMIT = 4000
// JSON bytes, not entries: a record grows with its weights (~4.5 KB at 30 holdings) and sits in the
// heap at ~1.7× its JSON size, so 8 MiB keeps the cache near 14 MiB whatever the portfolios hold
export const OBSERVATION_CACHE_BYTES = 8 * 1024 * 1024

function isAuthoritativeToken(token) {
  return localOnly() ? isLocalVersion(token) : GCS_GENERATION.test(String(token ?? ''))
}

/** Benchmark / verdict authoritative read: a GCS generation (or local version in local-only mode) or a miss; a cache view throws. */
export async function readAuthoritative(store, key) {
  const read = await store.readWithVersion(key)
  if (!read?.payload) return null
  if (!isAuthoritativeToken(read.versionToken)) {
    throw Object.assign(new Error(`non-authoritative read of ${key}`), { code: 'NON_GCS_TOKEN' })
  }
  return { payload: read.payload, versionToken: String(read.versionToken) }
}

function isStorageFailure(error) {
  return (
    classifyStorageError(error) === 'storage_unavailable' ||
    error?.code === 'hpi_payload_invalid' ||
    error instanceof ReaderDataError ||
    error?.code === 'hpi_reader_inconsistent' ||
    error?.name === 'AbortError'
  )
}

function abortError(message) {
  return Object.assign(new Error(message), { name: 'AbortError' })
}

/** Race `run(signal)` against the deadline; on expiry abort, so no further storage read starts. */
function withDeadline(run, ms) {
  const controller = new AbortController()
  let timer
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(abortError(`read deadline ${ms} ms exceeded`))
    }, ms)
  })
  return Promise.race([run(controller.signal), deadline]).finally(() => clearTimeout(timer))
}

/**
 * @param {object} [deps]
 * @param {(storageKey: string) => Promise<{payload:any, versionToken:any}>} [deps.readHead]
 * @param {(storageKey: string, planHash: string, date: string) => Promise<{payload:any, versionToken:any}>} [deps.readObservation]
 * @param {(storageDate: string) => Promise<{payload:any, versionToken:string}|null>} [deps.readBenchmark]
 * @param {(storageDate: string) => Promise<{payload:any, versionToken:string}|null>} [deps.readVerdict]
 * @param {() => Date} [deps.clock]
 * @param {Map<string, any>} [deps.observationCache]
 * @param {number} [deps.observationCacheBytes]
 * @param {number} [deps.deadlineMs]
 */
export function createHoldingsPriceIndexHandler(deps = {}) {
  const readHead = deps.readHead ?? ((storageKey) => storeReadHead('canonical', storageKey))
  const readObservationRaw =
    deps.readObservation ??
    ((storageKey, planHash, date) => storeReadObservation('canonical', storageKey, planHash, date))
  const readBenchmark =
    deps.readBenchmark ??
    ((storageDate) =>
      readAuthoritative(benchmarkSnapshotStore, getBenchmarkSnapshotStoreKey(storageDate)))
  const readVerdict =
    deps.readVerdict ??
    ((storageDate) => readAuthoritative(benchmarkVerifyStore, getBenchmarkVerdictKey(storageDate)))
  const clock = deps.clock ?? (() => new Date())
  const cache = deps.observationCache ?? new Map()
  const cacheBytesLimit = deps.observationCacheBytes ?? OBSERVATION_CACHE_BYTES
  let cacheBytes = 0
  const deadlineMs = deps.deadlineMs ?? READ_DEADLINE_MS
  const logger = deps.logger ?? console

  // observations are create-only inside a generation: cache only authoritative reads, keyed by
  // (storageKey, planHash, date); a generation switch changes planHash and so the key
  async function readObservationCached(storageKey, planHash, date) {
    const key = `${storageKey}|${planHash}|${date}`
    if (cache.has(key)) {
      const hit = cache.get(key)
      cache.delete(key)
      cache.set(key, hit)
      return hit.read
    }
    const read = await readObservationRaw(storageKey, planHash, date)
    if (read?.payload && isAuthoritativeToken(read.versionToken)) {
      const bytes = Buffer.byteLength(JSON.stringify(read.payload), 'utf8')
      if (bytes <= cacheBytesLimit && !cache.has(key)) {
        cache.set(key, { read, bytes })
        cacheBytes += bytes
        while (cache.size > OBSERVATION_CACHE_LIMIT || cacheBytes > cacheBytesLimit) {
          const oldest = cache.keys().next().value
          cacheBytes -= cache.get(oldest).bytes
          cache.delete(oldest)
        }
      }
    }
    return read
  }

  async function buildLinearised(portfolioId, signal) {
    // reads already in flight finish on their own; nothing new starts after the deadline
    const gate =
      (read) =>
      async (...args) => {
        if (signal.aborted) throw abortError('request deadline passed')
        return read(...args)
      }
    const headOf = gate(readHead)
    for (let attempt = 1; attempt <= LINEARISE_ATTEMPTS; attempt += 1) {
      const first = await headOf(portfolioId)
      const payload = await buildPayloadFromHead({
        portfolioId,
        head: first?.payload ?? null,
        readObservation: gate((planHash, date) =>
          readObservationCached(portfolioId, planHash, date)
        ),
        readBenchmark: gate(readBenchmark),
        readVerdict: gate(readVerdict),
        now: clock,
        responseNow: clock,
        logger,
      })
      // linearisation (H3): the head must not have moved while we read the series
      const second = await headOf(portfolioId)
      if ((second?.versionToken ?? null) === (first?.versionToken ?? null)) return payload
      if (second?.payload?.stalePending) {
        return buildUnavailablePayload({
          portfolioId,
          reason: 'stale_pending',
          asOf: second.payload.latestObservationDate,
        })
      }
    }
    throw new ReaderDataError(`head kept moving across ${LINEARISE_ATTEMPTS} attempts`)
  }

  return async function handler(req, res) {
    if (req.method !== 'GET') {
      return res.status(405).json({ error: 'Method not allowed' })
    }
    const portfolioId = String(req.query?.portfolioId || '').trim()
    if (!portfolioId) {
      return res.status(400).json({ error: 'portfolioId is required' })
    }

    // authorise on the policy id, read with the storage key; an unmapped id never touches storage
    const policyId = resolveMetricStoragePolicyId(portfolioId)
    if (!policyId) {
      return res
        .status(200)
        .json(buildUnavailablePayload({ portfolioId, reason: 'portfolio_not_scoped' }))
    }
    try {
      requirePortfolioOrLocalDev(req, policyId, { allowMissing: false })
    } catch (error) {
      if (error instanceof PortfolioAccessError) {
        return res.status(error.status).json({ error: error.message, code: error.code })
      }
      throw error
    }

    try {
      const payload = await withDeadline(
        (signal) => buildLinearised(portfolioId, signal),
        deadlineMs
      )
      return res.status(200).json(payload)
    } catch (error) {
      if (isStorageFailure(error)) {
        logger.error?.(
          '[holdings-price-index] storage_unavailable:',
          error?.code || error?.name,
          error?.message
        )
        return res
          .status(200)
          .json(buildUnavailablePayload({ portfolioId, reason: 'storage_unavailable' }))
      }
      logger.error?.('[holdings-price-index] unexpected:', error)
      return res.status(500).json({ error: 'Internal error' })
    }
  }
}

export default withApiAuth(createHoldingsPriceIndexHandler())
