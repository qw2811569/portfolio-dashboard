import { loadGeminiCalendarEvents, dedupeCalendarEvents } from '../event-calendar.js'
import { queryFinMindDataset } from '../_lib/finmind-governor.js'
import { writeDailyEventsSnapshot } from '../_lib/daily-events-store.js'
import { readLastSuccess, writeLastSuccess } from '../_lib/last-success-store.js'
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

const CRON_TOKEN = process.env.CRON_SECRET
const BLOB_TOKEN = process.env.PUB_BLOB_READ_WRITE_TOKEN
const LOOKAHEAD_DAYS = 30
// F-#133: per-VM cross-process lock for the daily-events collection.
const CRON_LOCK_NAME = 'collect-daily-events'
const CRON_LOCK_TTL_MS = 10 * 60 * 1000

function parseStockCodes() {
  return String(process.env.EVENT_COLLECTION_CODES || '')
    .split(',')
    .map((code) => code.trim())
    .filter(Boolean)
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
 * generateFixedEvents can be empty on a quiet 30-day window and FinMind/Gemini swallow their own errors to [].
 * So an all-empty snapshot is only healthy if the sources actually FETCHED; a total FinMind outage (every
 * attempted code threw) that also produced zero events is an outage the marker must show, not stale-green.
 * (A hard Gemini throw already reaches the handler's outer catch → failure marker; a swallowed Gemini error
 * is indistinguishable from healthy-empty and reads as healthy-empty.)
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
  if (!CRON_TOKEN) return false
  return req.headers.authorization === `Bearer ${CRON_TOKEN}`
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
  if (req.method === 'OPTIONS') return res.status(200).end()
  if (!['GET', 'POST'].includes(req.method))
    return res.status(405).json({ error: 'Method not allowed' })
  if (!isAuthorized(req)) return res.status(401).json({ error: 'Unauthorized' })

  if (!BLOB_TOKEN) return res.status(500).json({ error: 'blob token not configured' })

  // F-#133: wrap work + marker writes inside withCronLock. Marker writes stay inside the
  // lock so they serialize with the data they describe.
  try {
    const result = await withCronLock(CRON_LOCK_NAME, { ttlMs: CRON_LOCK_TTL_MS }, async () => {
      try {
        const today = new Date()
        const stockCodes = parseStockCodes()
        const fixedEvents = generateFixedEvents(today, LOOKAHEAD_DAYS)
        const finmindStats = { attempted: 0, failed: 0 }
        const finmindEvents = await fetchFinMindNewsEvents(stockCodes, { stats: finmindStats })
        const geminiEvents = await loadGeminiCalendarEvents(today, LOOKAHEAD_DAYS, stockCodes)

        const events = dedupeCalendarEvents([
          ...fixedEvents,
          ...finmindEvents,
          ...geminiEvents,
        ]).sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))

        const snapshot = {
          generatedAt: new Date().toISOString(),
          lookaheadDays: LOOKAHEAD_DAYS,
          stockCodes,
          stats: {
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
        // last-good artifact and the freshness marker untouched, and return the fixed / Gemini results.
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
          await writeDailyEventsSnapshot(snapshot, { token: BLOB_TOKEN })
        }
        await markCronOutcome('collect-daily-events', {
          produced: outcome.produced,
          error: outcome.error,
          token: BLOB_TOKEN,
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
          token: BLOB_TOKEN,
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
