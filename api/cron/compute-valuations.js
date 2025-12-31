import { getPrivateBlobToken } from '../_lib/blob-tokens.js'
import { readLastSuccess, writeLastSuccess } from '../_lib/last-success-store.js'
import { loadLocalEnvIfPresent } from '../_lib/local-env.js'
import { writeValuationSnapshot } from '../_lib/valuation-store.js'
import { readClosePrices } from '../_lib/close-price-store.js'
import {
  assertNeverSnapshotWalkbackStatus,
  readLatestAvailableSnapshot,
} from '../_lib/snapshot-walkback.js'
import { markCronOutcome } from '../../src/lib/cronLastSuccess.js'
import { formatTaipeiDate } from '../../src/lib/datetime.js'
import { fetchHistoricalPerBandValuation } from '../../src/lib/dataAdapters/finmindValuationAdapter.js'
import {
  FINMIND_MAINTENANCE_REASON,
  isFinMindMaintenanceError,
} from '../_lib/finmind-maintenance.js'
import {
  fetchValuationCustomDataset,
  fetchValuationRegistryDataset,
} from '../_lib/finmind-valuation-upstream.js'
import {
  isAuthorized,
  isSkippedInstrumentType,
  loadTrackedStocks,
  resolveRequestOrigin,
} from './collect-target-prices.js'

const PROCESSING_PAUSE_MS = 150
const PRICE_WALKBACK_MAX_BACK = 16

function getBlobToken() {
  return getPrivateBlobToken()
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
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

function buildCurrentPriceQuoteMap(snapshot, { asOf } = {}) {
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

export async function resolveValuationCurrentPriceSnapshot({
  seedDate,
  loadClosePrices = (date, options) => readClosePrices(date, options),
  readLatestAvailableSnapshotImpl = readLatestAvailableSnapshot,
  maxBack = PRICE_WALKBACK_MAX_BACK,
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
        throw new Error('[compute-valuations] resolved walkback result violated its invariant')
      }
      break
    case 'window-exhausted': {
      const error = new Error('[compute-valuations] no close-price snapshot available')
      error.code = 'NO_CLOSE_PRICE_SNAPSHOT'
      error.scannedDates = walk.scannedDates
      throw error
    }
    case 'read-error':
    case 'invalid-snapshot':
      console.error('[compute-valuations] close-price walkback failed:', {
        status: walk.status,
        failedDate: walk.failedDate,
        scannedDates: walk.scannedDates,
        errorCode: walk.errorCode,
        cause: walk.cause,
      })
      if (walk.cause instanceof Error) throw walk.cause
      throw new Error(String(walk.cause || 'close-price snapshot read failed'))
    case 'invalid-request':
      console.error('[compute-valuations] invalid close-price walkback request:', {
        requestedDate: walk.requestedDate,
      })
      throw new Error('[compute-valuations] invalid close-price walkback request')
    default:
      console.error('[compute-valuations] unexpected snapshot walkback status:', walk.status)
      assertNeverSnapshotWalkbackStatus(walk.status, 'compute-valuations')
  }

  return {
    quoteByCode: buildCurrentPriceQuoteMap(walk.snapshot, { asOf: walk.resolvedDate }),
    requestedDate: seedDate,
    resolvedDate: walk.resolvedDate,
    isFallback: Boolean(walk.isFallback),
    scannedDates: walk.scannedDates || [],
    basis: walk.snapshot?.basis || 'shioaji-raw',
  }
}

export async function putValuationSnapshot(
  code,
  snapshot,
  { token = getBlobToken(), putImpl } = {}
) {
  const storeOptions = { token }
  if (putImpl) storeOptions.putImpl = putImpl
  return writeValuationSnapshot(code, snapshot, {
    ...storeOptions,
  })
}

export async function collectValuationSnapshots({
  trackedStocks = [],
  now = new Date(),
  pauseMs = PROCESSING_PAUSE_MS,
  sleepFn = sleep,
  computeSnapshot = (code, options) =>
    // PD-8 R3: the pre-PD-8 request semantics (retry, concurrency, response / stock checks, no governor
    // cooldown) with every dispatch through the single FinMind transport — see finmind-valuation-upstream.js
    fetchHistoricalPerBandValuation(code, {
      ...options,
      perFetcher: fetchValuationCustomDataset,
      rawDatasetFetcher: fetchValuationRegistryDataset,
    }),
  writeSnapshot = (code, snapshot) => putValuationSnapshot(code, snapshot),
  loadClosePrices = (date, options) => readClosePrices(date, options),
  readLatestAvailableSnapshotImpl = readLatestAvailableSnapshot,
  maxBack = PRICE_WALKBACK_MAX_BACK,
  logger = console,
} = {}) {
  const eligibleStocks = (Array.isArray(trackedStocks) ? trackedStocks : []).filter(
    (stock) => !isSkippedInstrumentType(stock.type)
  )
  const summary = {
    processed: 0,
    succeeded: 0,
    failed: 0,
    skipped: (Array.isArray(trackedStocks) ? trackedStocks : []).length - eligibleStocks.length,
  }

  if (eligibleStocks.length === 0) return summary

  // PD-8: the first FinMind refusal (Sunday 00:00–07:00 Asia/Taipei, raised by the transport) stops the run.
  // The remaining stocks are DEFERRED (not failed); the next run after 07:00 recomputes the full set.
  const deferRemaining = (fromIndex, resumeAt) => {
    summary.deferred = eligibleStocks.length - fromIndex
    summary.deferredReason = FINMIND_MAINTENANCE_REASON
    summary.resumeAt = resumeAt || null
    logger.warn(
      `[compute-valuations] FinMind maintenance window — deferred ${summary.deferred} stock(s) until ${summary.resumeAt}`
    )
    return summary
  }

  const seedDate = formatTaipeiDate(now)
  const currentPriceSnapshot = await resolveValuationCurrentPriceSnapshot({
    seedDate,
    loadClosePrices,
    readLatestAvailableSnapshotImpl,
    maxBack,
  })

  for (const [index, stock] of eligibleStocks.entries()) {
    summary.processed += 1
    logger.info(
      `[compute-valuations] ${summary.processed}/${eligibleStocks.length} start ${stock.code} ${stock.name}`
    )

    try {
      const code = String(stock.code || '').trim()
      const snapshot = await computeSnapshot(code, {
        now,
        forceFresh: 'unconditional',
        currentPriceQuote: currentPriceSnapshot.quoteByCode[code] || null,
        currentPriceResolvedDate: currentPriceSnapshot.resolvedDate,
        currentPriceRequestedDate: currentPriceSnapshot.requestedDate,
      })
      await writeSnapshot(code, snapshot)
      summary.succeeded += 1
      logger.info(
        `[compute-valuations] ${stock.code} saved method=${snapshot.method} samples=${snapshot.sampleSize} confidence=${snapshot.confidence}`
      )
    } catch (error) {
      if (isFinMindMaintenanceError(error)) {
        // crossed into the window mid-stock: this stock and the rest are deferred, not failed
        summary.processed -= 1
        return deferRemaining(index, error.resumeAt || null)
      }
      summary.failed += 1
      logger.error(`[compute-valuations] ${stock.code} failed:`, error)
    }

    if (summary.processed < eligibleStocks.length && pauseMs > 0) {
      await sleepFn(pauseMs)
    }
  }

  return summary
}

export default async function handler(req, res) {
  loadLocalEnvIfPresent()

  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')

  if (req.method === 'OPTIONS') return res.status(200).end()
  if (!['GET', 'POST'].includes(req.method)) {
    return res.status(405).json({ error: 'Method not allowed' })
  }
  if (!isAuthorized(req)) return res.status(401).json({ error: 'Unauthorized' })

  try {
    const origin = resolveRequestOrigin(req)
    const { trackedStocks } = await loadTrackedStocks({ logger: console, origin })
    const summary = await collectValuationSnapshots({
      trackedStocks,
      logger: console,
    })

    // Freshness contract (3-state): only advance lastSuccessAt when a valuation was actually written;
    // mark FAILURE when stocks were processed but ALL failed (upstream 429/timeout across the board) so
    // server-health surfaces the outage instead of a stale green marker; leave the marker untouched when
    // there was nothing to do (no tracked stocks) — a no-op is neither fresh output nor a failure.
    // PD-8: a run that deferred stocks to the post-window rerun is not complete — it neither advances
    // lastSuccessAt nor records a failure (maintenance is not an outage); the rerun owns the marker.
    const deferred = summary.deferred > 0
    const totalFailure = !deferred && summary.succeeded === 0 && summary.failed > 0
    const cronOpts = {
      token: getBlobToken(),
      access: 'private',
      readLastSuccessImpl: readLastSuccess,
      writeLastSuccessImpl: writeLastSuccess,
      logger: console,
    }
    if (deferred) {
      console.warn(
        `[compute-valuations] ${summary.deferred} stock(s) deferred (${summary.deferredReason}); marker left for the post-window run`
      )
    } else if (summary.succeeded > 0) {
      await markCronOutcome('compute-valuations', { produced: true, ...cronOpts })
    } else if (totalFailure) {
      await markCronOutcome('compute-valuations', {
        produced: false,
        error: new Error(
          `no valuation snapshot written (processed ${summary.processed}, all failed)`
        ),
        ...cronOpts,
      })
    }

    // HTTP status is intentionally unchanged (200 on a completed run); the freshness marker above is the
    // canonical health surface (server-health.evaluateCronMarker), per the post-close freshness contract.
    return res.status(200).json(summary)
  } catch (error) {
    console.error('[compute-valuations] handler failed:', error)
    await markCronOutcome('compute-valuations', {
      produced: false,
      error,
      token: getBlobToken(),
      access: 'private',
      readLastSuccessImpl: readLastSuccess,
      writeLastSuccessImpl: writeLastSuccess,
      logger: console,
    }).catch((markError) =>
      console.error('[compute-valuations] markCronFailure failed:', markError)
    )
    return res.status(500).json({ error: error?.message || 'compute valuations failed' })
  }
}
