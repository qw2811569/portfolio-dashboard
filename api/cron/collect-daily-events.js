import { dedupeCalendarEvents } from '../event-calendar.js'
import { queryFinMindDataset } from '../_lib/finmind-governor.js'
import { writeDailyEventsSnapshot } from '../_lib/daily-events-store.js'
import { readLastSuccess, writeLastSuccess } from '../_lib/last-success-store.js'
import { dedupeTrackedStocks, loadTrackedStocksWithFallback } from '../_lib/tracked-stocks.js'
import { shouldFetchNewsForInstrument } from './collect-news.js'
import { buildFixedCalendarEvents } from '../../src/lib/calendarFixedEvents.js'
import { markCronOutcome } from '../../src/lib/cronLastSuccess.js'
import { withCronLock } from '../_lib/cron-lock.js'
import {
  classifyNewsSource,
  readNewsSourceQualityMode,
  shouldEnforceNewsSourceQuality,
} from '../../src/lib/newsSourceQuality.js'
import {
  FINMIND_MAINTENANCE_LABEL,
  FINMIND_MAINTENANCE_REASON,
  isFinMindMaintenanceError,
} from '../_lib/finmind-maintenance.js'

const LOOKAHEAD_DAYS = 30
// F-#133: per-VM cross-process lock for the daily-events collection.
const CRON_LOCK_NAME = 'collect-daily-events'
const CRON_LOCK_TTL_MS = 10 * 60 * 1000
const NO_TRACKED_STOCKS_REASON = 'no_tracked_stocks'

function getCronSecret() {
  return String(process.env.CRON_SECRET || '').trim()
}

function getPublicBlobToken() {
  return String(process.env.PUB_BLOB_READ_WRITE_TOKEN || '').trim()
}

function parseStockCodes() {
  return String(process.env.EVENT_COLLECTION_CODES || '')
    .split(',')
    .map((code) => code.trim())
    .filter(Boolean)
}

/**
 * Same roster as collect-news and the other daily jobs: holdings plus tracked stocks of the active
 * portfolios. EVENT_COLLECTION_CODES stays as an explicit override. The seed fallback is off: a
 * missing roster must fail the run, not collect events for demo stocks.
 */
async function loadEventStockCodes() {
  const configured = parseStockCodes()
  if (configured.length > 0) return configured
  const { trackedStocks } = await loadTrackedStocksWithFallback({ allowSeedDataFallback: false })
  return dedupeTrackedStocks(trackedStocks)
    .filter(shouldFetchNewsForInstrument)
    .map((stock) => stock.code)
}

function generateFixedEvents(today, rangeDays) {
  return buildFixedCalendarEvents(today, rangeDays)
}

function formatDateForFinMind(d) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export async function fetchFinMindNewsEvents(
  stockCodes = [],
  { qualityMode = readNewsSourceQualityMode(process.env), stats = null } = {}
) {
  // stats (optional out-param): lets the caller distinguish a healthy-empty run (FinMind fetched fine, just
  // no news) from a total outage (every code's fetch threw) without changing the array return shape.
  if (stats) {
    stats.attempted = stockCodes.length
    stats.failed = 0
    stats.maintenance = 0
    stats.resumeAt = null
  }
  if (stockCodes.length === 0) return []

  const today = new Date()
  const startDate = new Date(today)
  startDate.setDate(startDate.getDate() - 3)
  const startStr = formatDateForFinMind(startDate)
  const events = []
  const shouldEnforce = shouldEnforceNewsSourceQuality(qualityMode)

  for (const code of stockCodes) {
    try {
      const rawRows = await queryFinMindDataset('news', {
        code,
        startDate: startStr,
        timeoutMs: 5000,
      })
      const rows = shouldEnforce
        ? rawRows.filter(
            (item) =>
              classifyNewsSource({
                url: item?.link,
                publisherUrl: item?.publisherUrl,
                source: item?.source || 'finmind-news',
                title: item?.title,
              }).tier !== 'hard'
          )
        : rawRows
      for (const item of rows.slice(0, 5)) {
        const title = String(item.title || '').trim()
        if (!title) continue
        events.push({
          id: `finmind-news-${code}-${item.date?.slice(0, 10) || 'unknown'}-${events.length}`,
          date: item.date?.slice(0, 10) || formatDateForFinMind(today),
          type: 'news',
          source: 'finmind-news',
          title,
          detail: item.summary || item.link || title,
          stocks: [code],
          status: 'pending',
          impact: 'medium',
          link: item.link || '',
        })
      }
    } catch (error) {
      // PD-8: FinMind's Sunday 00:00–07:00 (Asia/Taipei) refusal is not a failure of this run
      if (isFinMindMaintenanceError(error)) {
        if (stats) {
          stats.maintenance += 1
          stats.resumeAt = stats.resumeAt || error.resumeAt || null
        }
        continue
      }
      // best effort — but record the failure so the caller can detect a total FinMind outage.
      if (stats) stats.failed += 1
    }
  }

  return events
}

/**
 * Freshness-marker decision (pure, testable). The "fixed events are always produced" premise is FALSE —
 * generateFixedEvents can be empty on a quiet 30-day window and FinMind swallows its own errors to [].
 * So an all-empty snapshot is only healthy if the sources actually FETCHED; a total FinMind outage (every
 * attempted code threw) that also produced zero events is an outage the marker must show, not stale-green.
 * (Static docs/gemini-research/ reads are retired; geminiCount remains 0 for payload compatibility.)
 *
 * @param {{ eventCount?: number, finmindAttempted?: number, finmindFailed?: number }} input
 * @returns {{ produced: boolean, error: Error | null }}
 */
export function resolveDailyEventsCronOutcome({
  eventCount = 0,
  finmindAttempted = 0,
  finmindFailed = 0,
} = {}) {
  const finmindTotalOutage = finmindAttempted > 0 && finmindFailed >= finmindAttempted
  const produced = eventCount > 0 || !finmindTotalOutage
  return {
    produced,
    error: produced
      ? null
      : new Error('daily-events total outage: zero events and every FinMind fetch failed'),
  }
}

function isAuthorized(req) {
  const cronToken = getCronSecret()
  if (!cronToken) return false
  return req.headers.authorization === `Bearer ${cronToken}`
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
  if (req.method === 'OPTIONS') return res.status(200).end()
  if (!['GET', 'POST'].includes(req.method))
    return res.status(405).json({ error: 'Method not allowed' })
  if (!isAuthorized(req)) return res.status(401).json({ error: 'Unauthorized' })

  const blobToken = getPublicBlobToken()

  try {
    const result = await runDailyEventsJob({ blobToken })
    return res.status(result.status).json(result.body)
  } catch (lockError) {
    if (lockError?.code === 'ELOCKED') {
      return res.status(409).json({
        ok: false,
        status: 'locked',
        error: 'ELOCKED',
        message: 'collect-daily-events already running',
        holder: lockError.holder || null,
      })
    }
    console.error('[collect-daily-events] cron lock failed:', lockError)
    return res.status(500).json({
      ok: false,
      status: 'failed',
      error: 'cron_lock_failed',
    })
  }
}

export async function runDailyEventsJob(options = {}) {
  const { blobToken = getPublicBlobToken(), today = new Date() } = options
  // F-#133: wrap work + marker writes inside withCronLock. Marker writes stay inside the
  // lock so they serialize with the data they describe.
  return await withCronLock(CRON_LOCK_NAME, { ttlMs: CRON_LOCK_TTL_MS }, async () => {
    try {
      const stockCodes = options.stockCodes ?? (await loadEventStockCodes())
      if (stockCodes.length === 0) {
        // An empty roster is a broken input, not a quiet day. Fail before any write, so the last good
        // snapshot survives and the marker shows the failure.
        const error = Object.assign(new Error('missing tracked stocks'), {
          reason: NO_TRACKED_STOCKS_REASON,
        })
        console.error('[collect-daily-events] failed:', error)
        await markCronOutcome('collect-daily-events', {
          produced: false,
          error,
          ...(blobToken ? { token: blobToken } : {}),
          readLastSuccessImpl: readLastSuccess,
          writeLastSuccessImpl: writeLastSuccess,
          logger: console,
        })
        return {
          status: 500,
          body: {
            ok: false,
            reason: NO_TRACKED_STOCKS_REASON,
            error: error.message,
            stockCount: 0,
          },
        }
      }
      const fixedEvents = generateFixedEvents(today, LOOKAHEAD_DAYS)
      const finmindStats = { attempted: 0, failed: 0 }
      const finmindEvents = await fetchFinMindNewsEvents(stockCodes, { stats: finmindStats })
      const geminiEvents = []

      const events = dedupeCalendarEvents([...fixedEvents, ...finmindEvents, ...geminiEvents]).sort(
        (a, b) => String(a.date || '').localeCompare(String(b.date || ''))
      )

      const snapshot = {
        generatedAt: new Date().toISOString(),
        lookaheadDays: LOOKAHEAD_DAYS,
        stockCodes,
        stats: {
          stockCount: stockCodes.length,
          finmindAttempted: finmindStats.attempted,
          finmindFailed: finmindStats.failed,
          fixedCount: fixedEvents.length,
          finmindCount: finmindEvents.length,
          geminiCount: geminiEvents.length,
          total: events.length,
        },
        events,
      }

      // Decide the outcome BEFORE persisting. On a total outage (zero events AND every FinMind fetch failed) the
      // snapshot is an empty calendar; the old code wrote it UNCONDITIONALLY (before computing the verdict), so an
      // outage overwrote the last-good `daily-events/latest.json` artifact with an empty one. Only persist when the
      // run produced usable data; otherwise leave the prior artifact intact.
      // Scope note: the freshness MARKER was already honest on an outage (markCronOutcome was called with the same
      // produced:false below), and `daily-events/latest.json` currently has NO runtime reader — the calendar UI
      // generates live via /api/event-calendar. So this is storage-honesty hygiene (don't clobber a last-good
      // artifact on an outage) that also protects any future reader/walk-back; it is not (today) a live UI fix. (N-1)
      // PD-8: when FinMind was refused by the maintenance window this run is incomplete, not failed: keep the
      // last-good artifact and the freshness marker untouched, and return the fixed-calendar results.
      if (finmindStats.maintenance > 0) {
        return {
          status: 200,
          body: {
            ok: true,
            deferred: true,
            ...snapshot.stats,
            generatedAt: snapshot.generatedAt,
            finmindMaintenance: {
              reason: FINMIND_MAINTENANCE_REASON,
              label: FINMIND_MAINTENANCE_LABEL,
              resumeAt: finmindStats.resumeAt,
            },
          },
        }
      }
      const outcome = resolveDailyEventsCronOutcome({
        eventCount: events.length,
        finmindAttempted: finmindStats.attempted,
        finmindFailed: finmindStats.failed,
      })
      if (outcome.produced) {
        await writeDailyEventsSnapshot(snapshot, blobToken ? { token: blobToken } : {})
      }
      await markCronOutcome('collect-daily-events', {
        produced: outcome.produced,
        error: outcome.error,
        ...(blobToken ? { token: blobToken } : {}),
        readLastSuccessImpl: readLastSuccess,
        writeLastSuccessImpl: writeLastSuccess,
        logger: console,
      })

      return {
        status: outcome.produced ? 200 : 500,
        body: { ok: outcome.produced, ...snapshot.stats, generatedAt: snapshot.generatedAt },
      }
    } catch (error) {
      // Log the RAW error to the server log FIRST — the public failure marker redacts its message/reason, so
      // this is the only place the root cause (bucket/endpoint/stack) survives for debugging.
      console.error('[collect-daily-events] handler failed:', error)
      // Exception path (e.g. snapshot write failed) must mark FAILURE so a thrown run does not leave the
      // prior stale-green marker while server-health reports the calendar cron healthy.
      await markCronOutcome('collect-daily-events', {
        produced: false,
        error,
        ...(blobToken ? { token: blobToken } : {}),
        readLastSuccessImpl: readLastSuccess,
        writeLastSuccessImpl: writeLastSuccess,
        logger: console,
      }).catch((markError) =>
        console.error('[collect-daily-events] markCronFailure failed:', markError)
      )
      return {
        status: 500,
        body: { error: error?.message || 'collect daily events failed' },
      }
    }
  })
}
