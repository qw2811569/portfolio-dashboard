// @ts-check

import { withApiAuth } from './_lib/auth-middleware.js'
import { certifyClosePriceCandidate } from './_lib/close-price-read-guard.js'
import { readClosePricesWithMeta } from './_lib/close-price-store.js'
import {
  assertNeverSnapshotWalkbackStatus,
  readLatestAvailableSnapshot,
} from './_lib/snapshot-walkback.js'

const WALKBACK_MAX_BACK = 16
const SUCCESS_CACHE_SECONDS = 60
const SAFE_TEMPORARY_MESSAGE = 'Close price data is temporarily unavailable.'
const SAFE_INVALID_MESSAGE = 'Close price data is unavailable.'

// Local Taipei-date helper — cannot import src/lib/datetime.js from api/ across the
// client/server bundling boundary (mirrors api/knowledge.js / api/_lib/finmind-day-cache.js).
// This is the walk-back SEED (an upper bound), not a display date: the actual as-of
// is the walk-back resolvedDate, so seeding with today's Taipei calendar date is
// freshness-contract compliant (we never print new Date() as the as-of).
function todayTaipeiYmd(when = new Date()) {
  const target = when instanceof Date && Number.isFinite(when.getTime()) ? when : new Date()
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(target)
  const pick = (type) => parts.find((part) => part.type === type)?.value || ''
  return `${pick('year')}-${pick('month')}-${pick('day')}`
}

/**
 * GET /api/close-price — serves the latest available 永豐 (Shioaji) official
 * daily close snapshot, walking back from today to the last complete trading day
 * when today's snapshot is missing (weekend/holiday/pre-cron). Returns a minimal
 * {code:{close}} map plus the resolved as-of date so the holdings 報酬 path can
 * use the authoritative post-close price. Equities/ETFs only — warrants/index/
 * bonds are not collected (they keep their FinMind valuation).
 */
export async function handler(req, res) {
  // Default fail-closed: only a fully resolved success below is CDN-cacheable.
  res.setHeader('Cache-Control', 'no-store, max-age=0')
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' })

  try {
    const today = todayTaipeiYmd()
    let resolvedStorageMeta = null
    let resolvedEvidence = null
    const walk = await readLatestAvailableSnapshot(
      async (candidateDate) => {
        // Certified exactly as /api/report certifies it (#1103 PR-A): the READ schema, the
        // object's own date equal to its key (else invalid-snapshot), an empty prices map is a
        // miss, a degraded authority with nothing usable locally is a read error.
        const { snapshot, storageMeta, evidence } = certifyClosePriceCandidate(
          await readClosePricesWithMeta(candidateDate),
          candidateDate,
          'close-price'
        )
        if (!snapshot) return null
        resolvedStorageMeta = storageMeta
        resolvedEvidence = evidence
        return snapshot
      },
      today,
      { maxBack: WALKBACK_MAX_BACK }
    )

    let snapshot = null
    switch (walk.status) {
      case 'resolved':
      case 'walkback-resolved':
        snapshot = walk.snapshot
        if (!snapshot || !walk.resolvedDate) {
          throw new Error('[close-price] resolved walkback result violated its invariant')
        }
        break
      case 'window-exhausted':
        return res.status(200).json({
          status: 'window-exhausted',
          prices: {},
          asOf: null,
          isFallback: false,
          basis: 'shioaji-raw',
          errorCode: 'CLOSE_PRICE_WINDOW_EXHAUSTED',
          retryable: true,
          message: SAFE_TEMPORARY_MESSAGE,
        })
      case 'read-error':
        console.error('[close-price] snapshot walkback read failed:', {
          failedDate: walk.failedDate,
          scannedDates: walk.scannedDates,
          errorCode: walk.errorCode,
          cause: walk.cause,
        })
        return res.status(503).json({
          status: 'read-error',
          errorCode: 'SNAPSHOT_READ_ERROR',
          retryable: true,
          message: SAFE_TEMPORARY_MESSAGE,
        })
      case 'invalid-request':
        console.error('[close-price] invalid snapshot walkback result:', {
          status: walk.status,
          requestedDate: walk.requestedDate,
          failedDate: walk.failedDate,
          scannedDates: walk.scannedDates,
          errorCode: walk.errorCode,
          cause: walk.cause,
        })
        return res.status(500).json({
          status: 'invalid-request',
          errorCode: 'INVALID_CLOSE_PRICE_REQUEST',
          retryable: false,
          message: SAFE_INVALID_MESSAGE,
        })
      case 'invalid-snapshot':
        console.error('[close-price] invalid snapshot walkback result:', {
          status: walk.status,
          failedDate: walk.failedDate,
          scannedDates: walk.scannedDates,
          errorCode: walk.errorCode,
          cause: walk.cause,
        })
        return res.status(500).json({
          status: 'invalid-snapshot',
          errorCode: 'INVALID_CLOSE_PRICE_SNAPSHOT',
          retryable: false,
          message: SAFE_INVALID_MESSAGE,
        })
      default:
        console.error('[close-price] unexpected snapshot walkback status:', walk.status)
        assertNeverSnapshotWalkbackStatus(walk.status, 'close-price')
    }

    const prices = {}
    for (const [code, row] of Object.entries(snapshot.prices || {})) {
      const close = Number(row?.close)
      if (Number.isFinite(close) && close > 0) {
        const entry = { close }
        // previousClose is the GENUINE prior trading SESSION close, derived at
        // collection time from the kbar sequence (collect_close.py) — not a
        // walk-back through daily snapshots (which can skip a missing snapshot and
        // mislabel a multi-session move as today's daily delta, hostile-QA R1
        // blocker). Absent on pre-kbar-previousClose snapshots → rescue self-skips.
        const prevClose = Number(row?.previousClose)
        if (Number.isFinite(prevClose) && prevClose > 0) entry.previousClose = prevClose
        prices[String(code)] = entry
      }
    }

    res.setHeader('x-close-price-as-of', String(walk.resolvedDate || ''))
    res.setHeader('x-close-price-fallback', walk.isFallback ? '1' : '0')
    const storage = {
      source: String(resolvedStorageMeta?.source || 'unknown'),
      degraded: resolvedStorageMeta?.degraded === true,
      degradedReason: resolvedStorageMeta?.degradedReason || null,
      writable: resolvedStorageMeta?.writable !== false,
      lastKnown: resolvedStorageMeta?.degraded === true,
      cacheUpdatedAt: resolvedStorageMeta?.cacheUpdatedAt || null,
    }
    res.setHeader('x-close-price-degraded', storage.degraded ? '1' : '0')
    if (!storage.degraded) {
      res.setHeader(
        'Cache-Control',
        `public, max-age=${SUCCESS_CACHE_SECONDS}, s-maxage=${SUCCESS_CACHE_SECONDS}`
      )
    }
    return res.status(200).json({
      status: walk.status,
      prices,
      asOf: walk.resolvedDate,
      // Date-mismatch fallback: resolvedDate !== requested today. NOTE this is NOT
      // trading-day-aware (it is true on a normal weekend Sat→Fri). Clients that render
      // the 停在前一交易日 marker must combine asOf with serverToday via isMarketDateFallback,
      // so a normal weekend is not flagged as stale (deep-scan R4 / freshness contract).
      isFallback: Boolean(walk.isFallback),
      serverToday: today,
      basis: snapshot.basis || 'shioaji-raw',
      // How many codes the collector failed on for this snapshot (READ schema guarantees a
      // non-negative integer). Lets a client call a full-coverage valuation partial the way
      // /api/report does (errorCount > 0 → partial), instead of only counting priced rows.
      collectorErrorCount: snapshot.meta.errorCount,
      evidence: resolvedEvidence,
      degraded: storage.degraded,
      degradedReason: storage.degradedReason,
      storage,
    })
  } catch (error) {
    console.error('[close-price] failed:', error)
    return res.status(500).json({
      status: 'internal-error',
      errorCode: 'CLOSE_PRICE_INTERNAL_ERROR',
      retryable: true,
      message: SAFE_TEMPORARY_MESSAGE,
    })
  }
}

export default withApiAuth(handler)
