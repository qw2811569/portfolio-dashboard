import { localOnly } from '../_lib/local-authority.js'
import {
  createRemoteCorruptError,
  createStoredNullPayloadError,
} from '../_lib/store-read-errors.js'
import { buildInternalAuthHeaders } from '../_lib/auth-middleware.js'
import { getPrivateBlobToken } from '../_lib/blob-tokens.js'
import {
  withUpstreamTimeout,
  raceDeadline,
  UPSTREAM_FETCH_TIMEOUT_MS,
  isHealthyInternalJson,
} from '../_lib/upstream-timeout.js'
import { readLastSuccess, writeLastSuccess } from '../_lib/last-success-store.js'
import { recordSilentDrop } from '../_lib/silentDropLog.js'
import { fetchSignedBlobJson, resolveInternalApiOrigin } from '../_lib/signed-url.js'
import { blobList } from '../_lib/vercel-blob-store.js'
import { gcsRead } from '../_lib/gcs-storage.js'
import { resolveStorageLocalDataDir } from '../_lib/local-data-root.js'
import { isProductionRuntimeEnv } from '../_lib/runtime-env.js'
import { createPrimaryStoreNotConfiguredError } from '../_lib/singleton-store.js'
import { bufferToUtf8 } from '../_lib/storage-divergence-log.js'
import {
  createFlatDataPathResolver,
  createLocalCorruptError,
  createNestedDataPathResolver,
  readTextFileWithVersion,
} from '../_lib/local-json-store.js'

import { markCronOutcome } from '../../src/lib/cronLastSuccess.js'
import { withCronLock } from '../_lib/cron-lock.js'
import { readClosePrices } from '../_lib/close-price-store.js'
import {
  assertNeverSnapshotWalkbackStatus,
  readLatestAvailableSnapshot,
} from '../_lib/snapshot-walkback.js'
import { fetchAllStockDailyPrices } from '../_lib/twse-market-data.js'
import { formatSnapshotDate, writePortfolioSnapshot } from '../_lib/portfolio-snapshots.js'
import { dedupeTrackedStocks } from '../_lib/tracked-stocks.js'
import { getPortfolioCost, getPortfolioValue, normalizeHoldings } from '../../src/lib/holdings.js'

const DEFAULT_TIMEZONE = 'Asia/Taipei'
const ACTIVE_PORTFOLIOS_KEY = 'portfolios/active.json'
export const OWNER_PORTFOLIO_ID = 'me'
const PRICE_WALKBACK_MAX_BACK = 16
// F-#133: per-VM cross-process lock. Bounds overlap when the prior snapshot-portfolios
// run is still in-flight at the next systemd firing or a manual ops invocation. TTL is
// generous (30 min) because the per-portfolio walk-back path can legitimately run long
// on a cold cache; individual upstream operations are independently deadline-bounded.
const CRON_LOCK_NAME = 'snapshot-portfolios'
const CRON_LOCK_TTL_MS = 30 * 60 * 1000

function getBlobToken() {
  return getPrivateBlobToken()
}

function getCronSecret() {
  return String(process.env.CRON_SECRET || '').trim()
}

function resolveRequestOrigin(req) {
  return resolveInternalApiOrigin(req)
}

function dedupePortfolioIds(values = []) {
  return Array.from(
    new Set(
      (Array.isArray(values) ? values : [])
        .map((value) => String(value || '').trim())
        .filter(Boolean)
    )
  )
}

const PRIMARY_READ_BACKENDS = new Set(['vercel', 'gcs', 'local'])

export function resolvePortfolioReadBackend({
  storagePrimary = process.env.STORAGE_PRIMARY_PORTFOLIO_HOLDINGS,
  token = '',
  listImpl = blobList,
  gcsReadImpl = null,
  localDataDir = '',
} = {}) {
  if (localOnly()) return 'local'
  const configured = String(storagePrimary || '')
    .trim()
    .toLowerCase()
  if (configured) {
    if (PRIMARY_READ_BACKENDS.has(configured)) return configured
    throw new Error(
      `[snapshot-portfolios] STORAGE_PRIMARY_PORTFOLIO_HOLDINGS must be "vercel", "gcs", or "local"; received "${configured}"`
    )
  }
  if (typeof gcsReadImpl === 'function') return 'gcs'
  if (String(localDataDir || '').trim()) return 'local'
  if (listImpl !== blobList) return 'vercel'
  if (isProductionRuntimeEnv(process.env)) {
    throw createPrimaryStoreNotConfiguredError(
      'STORAGE_PRIMARY_PORTFOLIO_HOLDINGS',
      'snapshot-portfolios'
    )
  }
  if (String(process.env.GCS_BUCKET_PRIVATE || '').trim()) return 'gcs'
  if (String(token || '').trim()) return 'vercel'
  if (String(process.env.STORAGE_LOCAL_DATA_DIR || '').trim()) return 'local'
  return 'vercel'
}

function assertFormalStoreConfigured(backend, { gcsReadImpl = null, localDataDir = '' } = {}) {
  if (backend === 'gcs') {
    const bucket = String(process.env.GCS_BUCKET_PRIVATE || '').trim()
    if (!bucket && typeof gcsReadImpl !== 'function') {
      throw new Error('GCS_BUCKET_PRIVATE is required for snapshot-portfolios GCS reads')
    }
    return { bucket }
  }
  if (backend === 'local') {
    const dataDir = String(localDataDir || '').trim() || resolveStorageLocalDataDir()
    if (!dataDir) {
      throw new Error('STORAGE_LOCAL_DATA_DIR is required for snapshot-portfolios local reads')
    }
    return { dataDir }
  }
  return {}
}

async function readJsonFromFormalStore(
  key,
  { backend, gcsReadImpl = null, localDataDir = '' } = {}
) {
  if (backend === 'gcs') {
    const { bucket } = assertFormalStoreConfigured('gcs', { gcsReadImpl })
    const raw = await (gcsReadImpl || gcsRead)(bucket, key)
    if (!raw) return { found: false, payload: null }
    const text = bufferToUtf8(raw.body)
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch (parseError) {
      return {
        found: true,
        payload: null,
        readError: createRemoteCorruptError('gcs', key, parseError, 'snapshot-portfolios'),
      }
    }
    if (parsed === null) {
      return {
        found: true,
        payload: null,
        readError: createRemoteCorruptError(
          'gcs',
          key,
          createStoredNullPayloadError(key, 'snapshot-portfolios'),
          'snapshot-portfolios'
        ),
      }
    }
    return { found: true, payload: parsed }
  }

  if (backend === 'local') {
    const { dataDir } = assertFormalStoreConfigured('local', { localDataDir })
    const nestedPath = createNestedDataPathResolver(dataDir)(key)
    let resolvedPath = nestedPath
    let localResult = await readTextFileWithVersion(nestedPath, {
      loggerPrefix: 'snapshot-portfolios',
    })
    if (!localResult) {
      const flatPath = createFlatDataPathResolver(dataDir)(key)
      localResult = await readTextFileWithVersion(flatPath, {
        loggerPrefix: 'snapshot-portfolios',
      })
      resolvedPath = flatPath
    }
    if (!localResult) return { found: false, payload: null }
    let parsed
    try {
      parsed = JSON.parse(localResult.rawBody)
    } catch (parseError) {
      return {
        found: true,
        payload: null,
        readError: createLocalCorruptError(resolvedPath, parseError, 'snapshot-portfolios'),
      }
    }
    if (parsed === null) {
      return {
        found: true,
        payload: null,
        readError: createLocalCorruptError(
          resolvedPath,
          createStoredNullPayloadError(key, 'snapshot-portfolios'),
          'snapshot-portfolios'
        ),
      }
    }
    return { found: true, payload: parsed }
  }

  throw new Error(`[snapshot-portfolios] unsupported formal read backend: ${backend}`)
}

// Returns { found, payload }. `found` is true ONLY when a blob actually exists — the caller can then distinguish a
// genuinely ABSENT blob (found:false, a safe no-op) from a PRESENT-but-corrupt one (found:true with a null/malformed
// payload, which must fail rather than silently coerce to empty). Collapsing both to `null` (the old return) let a
// wrong-shape or JSON-literal-null 2xx body masquerade as "no data" and leave a stale-green marker.
async function readJsonFromFirstBlob(
  prefix,
  {
    token,
    listImpl = blobList,
    fetchImpl = fetch,
    origin,
    strict = false,
    label = 'active-portfolios registry',
  } = {}
) {
  // strict (Codex R6 on #1125): "cannot read" is not "absent" — no token, or a list
  // response without a `blobs` array, must not fold into found:false
  if (!token) {
    if (strict) throw new Error(`${label} unreadable: no blob token for ${prefix}`)
    return { found: false, payload: null }
  }

  // raceDeadline (not just an abortSignal): @vercel/blob list retries a TimeoutError ~1000s, so only abandoning
  // the promise bounds a stalled list before it hangs the whole snapshot run past its budget.
  const response = await raceDeadline(
    listImpl({ prefix, token, limit: 1 }),
    UPSTREAM_FETCH_TIMEOUT_MS,
    `active-portfolio list ${prefix}`
  )
  if (strict && !Array.isArray(response?.blobs)) {
    throw new Error(`${label} unreadable: malformed list response for ${prefix}`)
  }
  const blob = Array.isArray(response?.blobs) ? response.blobs[0] : null
  if (!blob?.url && !blob?.pathname) return { found: false, payload: null }

  // Preserve present-body failures separately from list failures. The registry
  // checks readError outside its list-fallback catch, including body IO identity.
  try {
    const pathname = blob?.pathname || blob?.url
    const payload = await fetchSignedBlobJson(pathname, { origin, fetchImpl })
    if (payload === null) {
      const key = prefix
      throw createRemoteCorruptError(
        'vercel',
        key,
        createStoredNullPayloadError(key, 'snapshot-portfolios'),
        'snapshot-portfolios'
      )
    }
    return { found: true, payload }
  } catch (readError) {
    return { found: true, payload: null, readError }
  }
}

export async function loadActivePortfolioIds({
  requestedPortfolioIds = [],
  token = getBlobToken(),
  listImpl = blobList,
  fetchImpl = fetch,
  origin,
  storagePrimary,
  gcsReadImpl = null,
  localDataDir = '',
  // strict (the close collector, HPI §2.2 v12): a registry it cannot READ throws — it
  // is not an empty registry — and an EXISTING registry whose id array is empty is a
  // genuine `[]`. Default (the snapshot job): owner fallback for both. An ABSENT
  // registry is the owner in both modes (a fresh install has just the owner).
  strict = false,
} = {}) {
  const requested = dedupePortfolioIds(requestedPortfolioIds)
  if (requested.length > 0) return requested

  const backend = resolvePortfolioReadBackend({
    storagePrimary,
    token,
    listImpl,
    gcsReadImpl,
    localDataDir,
  })
  assertFormalStoreConfigured(backend, { gcsReadImpl, localDataDir })

  let registry
  try {
    if (backend === 'vercel') {
      registry = await readJsonFromFirstBlob(ACTIVE_PORTFOLIOS_KEY, {
        token,
        listImpl,
        fetchImpl,
        origin,
        strict,
      })
    } else {
      registry = await readJsonFromFormalStore(ACTIVE_PORTFOLIOS_KEY, {
        backend,
        gcsReadImpl,
        localDataDir,
      })
    }
  } catch (error) {
    if (strict) {
      const unreadable = new Error(
        `active-portfolios registry unreadable: ${error?.message || error}`
      )
      unreadable.cause = error
      throw unreadable
    }
    // The registry READ failed (no token / network / stalled list) — fall back to the owner portfolio.
    return [OWNER_PORTFOLIO_ID]
  }

  if (registry.readError) throw registry.readError

  // No registry blob yet → owner-only is the correct default (a fresh install has just the owner).
  if (!registry.found) return [OWNER_PORTFOLIO_ID]

  // The registry blob EXISTS, so it must be well-formed. A present-but-corrupt registry (JSON-literal null, HTML,
  // or an object lacking the id array) must NOT silently degrade to owner-only: that would DROP a configured
  // non-owner portfolio (e.g. demoinsider) while the owner's success still stamps a fresh marker (stale-green
  // coverage). Throw so the run records a failure instead of quietly snapshotting a subset.
  const hasIdArray =
    isHealthyInternalJson(registry.payload, 'portfolioIds') ||
    isHealthyInternalJson(registry.payload, 'activePortfolioIds')
  if (!hasIdArray) {
    throw new Error(
      'active-portfolios registry present but malformed (no portfolioIds/activePortfolioIds array)'
    )
  }

  const blobIds = dedupePortfolioIds(
    registry.payload?.portfolioIds || registry.payload?.activePortfolioIds || []
  )
  if (blobIds.length > 0) return blobIds
  return strict ? [] : [OWNER_PORTFOLIO_ID]
}

export async function loadPortfolioHoldings(
  portfolioId,
  {
    origin = 'http://127.0.0.1:3002',
    token = getBlobToken(),
    listImpl = blobList,
    fetchImpl = fetch,
    storagePrimary,
    gcsReadImpl = null,
    localDataDir = '',
  } = {}
) {
  if (portfolioId === OWNER_PORTFOLIO_ID) {
    const response = await fetchImpl(
      new URL('/api/brain', origin),
      withUpstreamTimeout({
        method: 'POST',
        headers: buildInternalAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ action: 'load-holdings' }),
      })
    )

    const payload = await response.json().catch(() => null)
    if (!response.ok) {
      throw new Error(payload?.error || `owner holdings load failed (${response.status})`)
    }
    // A 2xx whose body did not parse or lacks the `holdings` array is a BROKEN response (proxy HTML / captcha /
    // truncation), not an empty portfolio. Returning `[]` here would make the owner portfolio look "skipped"
    // (empty holdings), leaving the snapshot marker stale-green over a real /api/brain outage. Throw so the run
    // records a failure instead.
    if (!isHealthyInternalJson(payload, 'holdings')) {
      throw new Error(`owner holdings load returned a malformed 2xx body (no holdings array)`)
    }
    // /api/brain answers with `degraded:true, storage.lastKnown:true` (HTTP 200) when its PRIMARY holdings store
    // is unavailable and it is serving a last-known cache (api/brain.js mapMetaReadResult). We CANNOT confirm
    // those holdings reflect a trade the user may have made during the outage — tradeApply keeps local state on a
    // failed cloud write — so snapshotting fresh prices against possibly-stale quantities would persist a WRONG
    // daily portfolio value AND advance a fresh marker (durable historical distortion — Codex PR-B P2). Fail
    // closed: throw so this run records a failure and the display walks back to the last good snapshot, rather
    // than fabricating a fully-fresh snapshot from unverifiable holdings.
    if (payload.degraded === true) {
      throw new Error('owner holdings degraded (last-known; primary storage unavailable)')
    }

    return payload.holdings
  }

  const holdingsKey = `portfolios/${portfolioId}/holdings/latest.json`
  const backend = resolvePortfolioReadBackend({
    storagePrimary,
    token,
    listImpl,
    gcsReadImpl,
    localDataDir,
  })
  const { found, payload, readError } =
    backend === 'vercel'
      ? await readJsonFromFirstBlob(holdingsKey, {
          token,
          listImpl,
          fetchImpl,
          origin,
          strict: true,
          label: `portfolio ${portfolioId} holdings`,
        })
      : await readJsonFromFormalStore(holdingsKey, { backend, gcsReadImpl, localDataDir })

  // A genuinely ABSENT holdings blob (found:false) is a legitimate no-op → []. But a blob that EXISTS with a wrong
  // shape (no holdings array — including a JSON-literal null body, which fetchSignedBlobJson returns verbatim) is
  // broken: throw so the run records a failure for this active portfolio rather than silently skipping it as
  // "empty" (stale-green). Same wrong-shape-to-empty hole the owner path closes above.
  if (readError) throw readError
  if (!found) return []
  if (!isHealthyInternalJson(payload, 'holdings')) {
    throw new Error(
      `portfolio ${portfolioId} holdings load returned a malformed body (no holdings array)`
    )
  }
  // Mirror the owner path: a holdings payload flagged degraded/last-known cannot be confirmed current, so
  // snapshotting it against fresh prices would persist a possibly-wrong daily value + advance a fresh marker.
  // Fail closed (Codex PR-B R7 — non-owner/owner degraded equivalence).
  if (payload.degraded === true) {
    throw new Error(
      `portfolio ${portfolioId} holdings degraded (last-known; primary storage unavailable)`
    )
  }

  return payload.holdings
}

export function buildQuotesMap(dailyPrices = []) {
  return Object.fromEntries(
    (Array.isArray(dailyPrices) ? dailyPrices : [])
      .map((row) => {
        const code = String(row?.code || '').trim()
        const price = Number(row?.closingPrice)
        if (!code || !Number.isFinite(price) || price <= 0) return null
        return [code, { price }]
      })
      .filter(Boolean)
  )
}

function hasUsableClosePrices(snapshot) {
  return Boolean(
    snapshot &&
    snapshot.prices &&
    typeof snapshot.prices === 'object' &&
    Object.values(snapshot.prices).some((row) => {
      const close = Number(row?.close)
      return Number.isFinite(close) && close > 0
    })
  )
}

function buildClosePriceQuotesMap(snapshot, { asOf } = {}) {
  return Object.fromEntries(
    Object.entries(snapshot?.prices || {})
      .map(([rawCode, row]) => {
        const code = String(rawCode || '').trim()
        const price = Number(row?.close)
        if (!code || !Number.isFinite(price) || price <= 0) return null
        return [
          code,
          {
            price,
            source: 'shioaji',
            basis: snapshot?.basis || 'shioaji-raw',
            asOf: asOf || snapshot?.date || null,
            exchange: String(row?.exchange || '').trim() || null,
          },
        ]
      })
      .filter(Boolean)
  )
}

function buildTwseFallbackQuotesMap(dailyPrices = [], { asOf } = {}) {
  return Object.fromEntries(
    (Array.isArray(dailyPrices) ? dailyPrices : [])
      .map((row) => {
        const code = String(row?.code || '').trim()
        const price = Number(row?.closingPrice)
        const rowDate = String(row?.date || asOf || '').trim()
        if (!code || !Number.isFinite(price) || price <= 0) return null
        if (asOf && rowDate && rowDate !== asOf) return null
        return [
          code,
          {
            price,
            source: 'twse-stock-day-all',
            basis: 'twse-raw',
            asOf: rowDate || asOf || null,
            exchange: 'TSE',
          },
        ]
      })
      .filter(Boolean)
  )
}

function mergeFallbackQuotes(primaryQuotes = {}, fallbackQuotes = {}) {
  const merged = { ...primaryQuotes }
  for (const [code, quote] of Object.entries(fallbackQuotes || {})) {
    if (merged[code]) continue
    merged[code] = quote
  }
  return merged
}

function getHoldingCodes(holdings = []) {
  return Array.from(
    new Set(
      (Array.isArray(holdings) ? holdings : [])
        .map((item) => String(item?.code || '').trim())
        .filter(Boolean)
    )
  )
}

function hasPositiveQuote(quotes = {}, code) {
  const price = Number(quotes?.[code]?.price)
  return Number.isFinite(price) && price > 0
}

function zeroStoredPricesForMissingQuotes(holdings = [], missingCodes = []) {
  const missing = new Set(missingCodes)
  if (missing.size === 0) return holdings
  return (Array.isArray(holdings) ? holdings : []).map((item) => {
    const code = String(item?.code || '').trim()
    if (!missing.has(code)) return item
    return {
      ...item,
      price: 0,
      value: 0,
      marketValue: 0,
    }
  })
}

function buildPricingMetaForHoldings(basePricing, holdings = [], quotes = {}) {
  if (!basePricing) return null
  const holdingCodes = getHoldingCodes(holdings)
  const missingCodes = holdingCodes.filter((code) => !hasPositiveQuote(quotes, code))
  const sourceCounts = {}
  for (const code of holdingCodes) {
    const quote = quotes?.[code]
    const source = hasPositiveQuote(quotes, code)
      ? String(quote?.source || basePricing.primarySource || 'unknown')
      : 'missing'
    sourceCounts[source] = (sourceCounts[source] || 0) + 1
  }

  return {
    ...basePricing,
    missingCodes,
    degraded: Boolean(basePricing.degraded || missingCodes.length > 0),
    degradedReason:
      basePricing.degradedReason || (missingCodes.length > 0 ? 'missing-close-prices' : null),
    sourceCounts,
  }
}

export async function resolveSnapshotQuotes({
  seedDate,
  loadPrices = (date, options) =>
    fetchAllStockDailyPrices(date, {
      ...options,
      silentDropRecorder: recordSilentDrop,
    }),
  loadClosePrices = (date, options) => readClosePrices(date, options),
  readLatestAvailableSnapshotImpl = readLatestAvailableSnapshot,
  fetchImpl = fetch,
  maxBack = PRICE_WALKBACK_MAX_BACK,
  silentDropRecorder = recordSilentDrop,
} = {}) {
  const walk = await readLatestAvailableSnapshotImpl(
    async (candidateDate) => {
      const snapshot = await loadClosePrices(candidateDate)
      return hasUsableClosePrices(snapshot) ? snapshot : null
    },
    seedDate,
    { maxBack }
  )

  switch (walk.status) {
    case 'resolved':
    case 'walkback-resolved':
      if (!walk.snapshot || !walk.resolvedDate) {
        throw new Error('[snapshot-portfolios] resolved walkback result violated its invariant')
      }
      break
    case 'window-exhausted': {
      /*
       * D2 intentional hard-fail: close-price snapshot existence is the authority.
       * Do not add a graceful TWSE-only rescue here. Writing fresh-looking
       * portfolio snapshots without an authoritative Shioaji close snapshot would
       * violate the D2/R1 freshness contract.
       */
      const error = new Error('[snapshot-portfolios] no close-price snapshot available')
      error.code = 'NO_CLOSE_PRICE_SNAPSHOT'
      error.scannedDates = walk.scannedDates
      throw error
    }
    case 'read-error':
    case 'invalid-snapshot':
      console.error('[snapshot-portfolios] close-price walkback failed:', {
        status: walk.status,
        failedDate: walk.failedDate,
        scannedDates: walk.scannedDates,
        errorCode: walk.errorCode,
        cause: walk.cause,
      })
      if (walk.cause instanceof Error) throw walk.cause
      throw new Error(String(walk.cause || 'close-price snapshot read failed'))
    case 'invalid-request':
      console.error('[snapshot-portfolios] invalid close-price walkback request:', {
        requestedDate: walk.requestedDate,
      })
      throw new Error('[snapshot-portfolios] invalid close-price walkback request')
    default:
      console.error('[snapshot-portfolios] unexpected snapshot walkback status:', walk.status)
      assertNeverSnapshotWalkbackStatus(walk.status, 'snapshot-portfolios')
  }

  const primaryQuotes = buildClosePriceQuotesMap(walk.snapshot, {
    asOf: walk.resolvedDate,
  })

  let fallbackPrices = []
  let fallbackError = null
  try {
    fallbackPrices = await loadPrices(walk.resolvedDate, { fetchImpl })
  } catch (error) {
    fallbackError = error
    if (error?.silentDropLogged !== true) {
      await silentDropRecorder({
        context: 'snapshot-portfolios.fetchAllStockDailyPrices',
        reason: 'fetch-failed',
        code: null,
        dataset: 'twse-stock-day-all',
        error,
      })
    }
  }

  const fallbackQuotes = buildTwseFallbackQuotesMap(fallbackPrices, {
    asOf: walk.resolvedDate,
  })
  const quotes = mergeFallbackQuotes(primaryQuotes, fallbackQuotes)

  return {
    quotes,
    pricing: {
      primarySource: 'shioaji',
      primaryBasis: walk.snapshot?.basis || 'shioaji-raw',
      asOf: walk.resolvedDate,
      requestedDate: seedDate,
      isFallback: Boolean(walk.isFallback),
      fallbackSource: 'twse-stock-day-all',
      fallbackBasis: 'twse-raw',
      fallbackAsOf: walk.resolvedDate,
      fallbackSameDateOnly: true,
      fallbackAttempted: true,
      fallbackError: fallbackError?.message || null,
      scannedDates: walk.scannedDates || [],
    },
  }
}

export function buildPortfolioSnapshot(portfolioId, holdings, quotes, date, options = {}) {
  const pricing = buildPricingMetaForHoldings(options.pricing, holdings, quotes)
  const effectiveHoldings = pricing
    ? zeroStoredPricesForMissingQuotes(holdings, pricing.missingCodes)
    : holdings
  const normalizedHoldings = normalizeHoldings(effectiveHoldings, quotes)
  const trackedStocks = dedupeTrackedStocks(normalizedHoldings)

  const rawTotalCost = getPortfolioCost(normalizedHoldings)

  return {
    portfolioId,
    date,
    totalValue: Math.round(getPortfolioValue(normalizedHoldings)),
    totalCost: rawTotalCost == null ? null : Math.round(rawTotalCost),
    holdingsCount: normalizedHoldings.length,
    pricedCount: normalizedHoldings.filter((item) => Number(item?.price) > 0).length,
    missingPriceCount: normalizedHoldings.filter((item) => Number(item?.price) <= 0).length,
    trackedStocks,
    ...(pricing ? { pricing } : {}),
  }
}

// Public receipts deliberately omit message, stack, key and transport details.
function contentFailureReceipt(error) {
  if (!['REMOTE_CORRUPT', 'LOCAL_CORRUPT'].includes(error?.code)) return {}
  return {
    code: error.code,
    ...(error.cause?.code === 'STORED_NULL_PAYLOAD' ? { causeCode: 'STORED_NULL_PAYLOAD' } : {}),
  }
}

export async function snapshotPortfolios({
  portfolioIds = null,
  origin = 'http://127.0.0.1:3002',
  token = getBlobToken(),
  listImpl = blobList,
  fetchImpl = fetch,
  storagePrimary,
  gcsReadImpl = null,
  localDataDir = '',
  now = new Date(),
  timeZone = DEFAULT_TIMEZONE,
  loadPrices = (date, options) =>
    fetchAllStockDailyPrices(date, {
      ...options,
      silentDropRecorder: recordSilentDrop,
    }),
  loadClosePrices = (date, options) => readClosePrices(date, options),
  readLatestAvailableSnapshotImpl = readLatestAvailableSnapshot,
  writeSnapshot = (portfolioId, snapshot, options) =>
    writePortfolioSnapshot(portfolioId, snapshot, options),
} = {}) {
  // null means the daily registry lane; even an explicit empty list is a repair.
  const requestedIds = portfolioIds === null ? null : dedupePortfolioIds(portfolioIds)
  const resolvedPortfolioIds =
    requestedIds === null
      ? await loadActivePortfolioIds({
          token,
          listImpl,
          fetchImpl,
          origin,
          storagePrimary,
          gcsReadImpl,
          localDataDir,
        })
      : requestedIds
  const date = formatSnapshotDate(now, timeZone)
  const summary = {
    scope: {
      producer: 'api',
      mode: requestedIds === null ? 'daily' : 'repair',
      requestedPortfolioIds: requestedIds,
      requestedDates: [date],
    },
    processed: 0,
    succeeded: 0,
    failed: 0,
    skipped: 0,
    portfolioIds: [],
    errors: [],
  }
  const pendingSnapshots = []

  for (const portfolioId of resolvedPortfolioIds) {
    summary.processed += 1

    try {
      const holdings = await loadPortfolioHoldings(portfolioId, {
        origin,
        token,
        listImpl,
        fetchImpl,
        storagePrimary,
        gcsReadImpl,
        localDataDir,
      })

      if (!Array.isArray(holdings) || holdings.length === 0) {
        summary.skipped += 1
        continue
      }

      pendingSnapshots.push({ portfolioId, holdings })
    } catch (error) {
      summary.failed += 1
      summary.errors.push({ portfolioId, stage: 'holdings', ...contentFailureReceipt(error) })
    }
  }

  let priceResolution = null
  if (pendingSnapshots.length > 0) {
    priceResolution = await resolveSnapshotQuotes({
      seedDate: date,
      loadPrices,
      loadClosePrices,
      readLatestAvailableSnapshotImpl,
      fetchImpl,
      silentDropRecorder: recordSilentDrop,
    })
  }

  for (const item of pendingSnapshots) {
    try {
      const snapshot = buildPortfolioSnapshot(
        item.portfolioId,
        item.holdings,
        priceResolution.quotes,
        date,
        { pricing: priceResolution.pricing }
      )
      await writeSnapshot(item.portfolioId, snapshot, { token })
      summary.succeeded += 1
      summary.portfolioIds.push(item.portfolioId)
    } catch (error) {
      summary.failed += 1
      summary.errors.push({
        portfolioId: item.portfolioId,
        stage: 'snapshot',
        ...contentFailureReceipt(error),
      })
    }
  }

  // Data outcome describes acknowledged snapshot writes, independently of marker IO.
  summary.outcome =
    summary.failed > 0
      ? summary.succeeded > 0
        ? 'partial'
        : 'failed'
      : summary.succeeded > 0
        ? 'success'
        : 'noop'
  summary.markerStatus = requestedIds === null ? 'noop' : 'suppressed_scope'
  if (requestedIds !== null) return summary

  // Freshness contract (3-state) for the snapshot cron:
  //   • produced:false — ANY configured portfolio HARD-FAILED (holdings read errored / corrupt / degraded body,
  //     or the snapshot write threw). Marking success off the owner alone would mask a persistently-failing
  //     non-owner portfolio (it would never surface in server-health), so a partial failure is a FAILURE for the
  //     run even though the succeeded portfolios' snapshots are still written (Codex PR-B R7). This is NOT a
  //     freshness claim about full quote coverage — consumers inspect each snapshot's `pricing` metadata for that.
  //   • produced:true — at least one snapshot written AND zero failures (a clean run over the active set).
  //   • leave marker — every portfolio was merely SKIPPED (empty holdings / absent blob — a no-op, not a failure).
  const cronOpts = {
    token,
    access: 'private',
    readLastSuccessImpl: readLastSuccess,
    writeLastSuccessImpl: writeLastSuccess,
    logger: console,
  }
  try {
    if (summary.failed > 0) {
      await markCronOutcome('snapshot-portfolios', {
        produced: false,
        error: new Error(
          `${summary.failed} of ${summary.processed} portfolio(s) failed to snapshot (succeeded ${summary.succeeded})`
        ),
        ...cronOpts,
      })
      summary.markerStatus = 'written'
    } else if (summary.succeeded > 0) {
      await markCronOutcome('snapshot-portfolios', { produced: true, ...cronOpts })
      summary.markerStatus = 'written'
    }
    // else: all skipped (empty holdings) → leave the marker (do not lie about freshness, do not alarm).
  } catch (markError) {
    // Preserve the committed data ledger; HTTP separately reports this request failure.
    summary.markerStatus = 'failed'
    summary.markerErrorCode = 'CRON_MARKER_WRITE_FAILED'
    console.warn('[snapshot-portfolios] failed to mark cron outcome:', markError)
  }

  return summary
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')

  if (req.method === 'OPTIONS') return res.status(200).end()
  if (!['GET', 'POST'].includes(req.method)) {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  // B3: fail closed — an unset/empty CRON_SECRET must reject, not skip the check (was fail-open).
  const cronSecret = getCronSecret()
  if (!cronSecret || req.headers.authorization !== `Bearer ${cronSecret}`) {
    return res.status(401).json({ error: 'Unauthorized' })
  }

  const token = getBlobToken()

  // F-#133: wrap work + marker writes inside withCronLock so a stale in-flight run and a
  // fresh systemd firing cannot race on the same blob keys. The success/failure markers
  // stay inside the lock so their write is serialized with the data they describe.
  try {
    const result = await withCronLock(CRON_LOCK_NAME, { ttlMs: CRON_LOCK_TTL_MS }, async () => {
      // Decide scope before data IO. Presence, not list length, distinguishes repair.
      const hasBodyIds = Object.hasOwn(req.body || {}, 'portfolioIds')
      const hasQueryIds = Object.hasOwn(req.query || {}, 'portfolioIds')
      const rawIds = hasBodyIds ? req.body.portfolioIds : req.query?.portfolioIds
      if (
        (hasBodyIds && (!Array.isArray(rawIds) || rawIds.some((id) => typeof id !== 'string'))) ||
        (!hasBodyIds && hasQueryIds && typeof rawIds !== 'string')
      ) {
        return {
          status: 400,
          body: { ok: false, error: 'Invalid portfolioIds', code: 'INVALID_PORTFOLIO_IDS' },
        }
      }
      const requestedIds = hasBodyIds
        ? dedupePortfolioIds(rawIds)
        : hasQueryIds
          ? dedupePortfolioIds(rawIds.split(','))
          : null
      const requestNow = new Date()
      const scope = {
        producer: 'api',
        mode: requestedIds === null ? 'daily' : 'repair',
        requestedPortfolioIds: requestedIds,
        requestedDates: [formatSnapshotDate(requestNow, DEFAULT_TIMEZONE)],
      }

      try {
        const summary = await snapshotPortfolios({
          portfolioIds: requestedIds,
          now: requestNow,
          origin: resolveRequestOrigin(req),
          token,
        })
        const ok =
          ['success', 'noop'].includes(summary.outcome) && summary.markerStatus !== 'failed'
        return { status: ok ? 200 : 500, body: { ok, ...summary } }
      } catch (error) {
        let markerStatus = requestedIds === null ? 'written' : 'suppressed_scope'
        if (requestedIds === null)
          await markCronOutcome('snapshot-portfolios', {
            produced: false,
            error,
            token,
            access: 'private',
            readLastSuccessImpl: readLastSuccess,
            writeLastSuccessImpl: writeLastSuccess,
            logger: console,
          }).catch((markError) => {
            markerStatus = 'failed'
            console.warn('[snapshot-portfolios] failed to mark cron failure:', markError)
          })
        return {
          status: 500,
          // A global exception has no completed batch ledger; do not invent zero counts.
          body: {
            ok: false,
            outcome: 'failed',
            scope,
            error: 'snapshot portfolios failed',
            code: 'SNAPSHOT_FAILED',
            ...contentFailureReceipt(error),
            markerStatus,
            ...(markerStatus === 'failed' ? { markerErrorCode: 'CRON_MARKER_WRITE_FAILED' } : {}),
          },
        }
      }
    })
    return res.status(result.status).json(result.body)
  } catch (lockError) {
    if (lockError?.code === 'ELOCKED') {
      return res.status(409).json({
        ok: false,
        status: 'locked',
        error: 'ELOCKED',
        message: 'snapshot-portfolios already running',
        holder: lockError.holder || null,
      })
    }
    console.error('[snapshot-portfolios] cron lock failed:', lockError)
    return res.status(500).json({
      ok: false,
      status: 'failed',
      error: 'cron_lock_failed',
    })
  }
}
