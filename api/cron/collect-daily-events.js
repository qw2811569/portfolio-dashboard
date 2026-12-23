import { collectFullCalendarEvents, dedupeCalendarEvents } from '../event-calendar.js'
import { queryFinMindDataset } from '../_lib/finmind-governor.js'
import { writeDailyEventsSnapshot } from '../_lib/daily-events-store.js'
import { readLastSuccess, writeLastSuccess } from '../_lib/last-success-store.js'
import { dedupeTrackedStocks, loadTrackedStocksWithFallback } from '../_lib/tracked-stocks.js'
import { shouldFetchNewsForInstrument } from './collect-news.js'
import {
  buildFixedCalendarEvents,
  findUncoveredHolidayYears,
} from '../../src/lib/calendarFixedEvents.js'
import { markCronOutcome } from '../../src/lib/cronLastSuccess.js'
import { EVENT_SOURCE_LABELS } from '../../src/lib/eventCalendarSourceStatus.js'
import { formatTaipeiDate } from '../../src/lib/datetime.js'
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

const MOPS_CONFERENCE_PAGE_URL = 'https://mops.twse.com.tw/mops/#/web/t100sb02_1'

const LOCAL_CALENDAR_SOURCE_KEYS = new Set([
  'revenue-calendar',
  'fixed-calendar',
  'market-holidays',
  'dividend-season',
  'preannouncements',
])

function sanitizeHttpLink(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? raw : ''
  } catch {
    return ''
  }
}

function formatDateForFinMind(d) {
  return formatTaipeiDate(d instanceof Date ? d : new Date(d))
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
          link: sanitizeHttpLink(item.link),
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
 * @param {{ eventCount?: number, finmindAttempted?: number, finmindFailed?: number, sourceStatus?: Record<string, { status?: string }> | null }} input
 * @returns {{ produced: boolean, error: Error | null }}
 */
export function resolveDailyEventsCronOutcome({
  eventCount = 0,
  finmindAttempted = 0,
  finmindFailed = 0,
  sourceStatus = null,
} = {}) {
  if (sourceStatus && typeof sourceStatus === 'object' && !Array.isArray(sourceStatus)) {
    const externalEntries = Object.entries(sourceStatus).filter(
      ([key, entry]) =>
        !LOCAL_CALENDAR_SOURCE_KEYS.has(key) &&
        entry &&
        typeof entry === 'object' &&
        entry.status !== 'not_checked'
    )
    const isCompleteFailure = (entry) =>
      entry.status === 'failed' &&
      !(entry.count > 0 && entry.failedCount > 0 && entry.totalCount > entry.failedCount)
    // FinMind answering with zero rows must not hide that every official source is down.
    const officialEntries = externalEntries.filter(([key]) => !key.startsWith('finmind-'))
    if (
      (externalEntries.length > 0 &&
        externalEntries.every(([, entry]) => isCompleteFailure(entry))) ||
      (officialEntries.length > 0 &&
        officialEntries.every(([, entry]) => isCompleteFailure(entry)))
    ) {
      return {
        produced: false,
        error: new Error('daily-events total outage: every external event source failed'),
      }
    }
  }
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

      // PD-8: when FinMind was refused by the maintenance window this run is incomplete, not failed: keep the
      // last-good artifact and the freshness marker untouched, and return the fixed-calendar results.
      if (finmindStats.maintenance > 0) {
        return {
          status: 200,
          body: {
            ok: true,
            deferred: true,
            stockCount: stockCodes.length,
            finmindAttempted: finmindStats.attempted,
            finmindFailed: finmindStats.failed,
            fixedCount: fixedEvents.length,
            finmindCount: finmindEvents.length,
            geminiCount: geminiEvents.length,
            total: dedupeCalendarEvents([...fixedEvents, ...finmindEvents]).length,
            generatedAt: new Date().toISOString(),
            finmindMaintenance: {
              reason: FINMIND_MAINTENANCE_REASON,
              label: FINMIND_MAINTENANCE_LABEL,
              resumeAt: finmindStats.resumeAt,
            },
          },
        }
      }

      const calendarBundle =
        typeof collectFullCalendarEvents === 'function'
          ? await collectFullCalendarEvents({
              today,
              rangeDays: LOOKAHEAD_DAYS,
              stockCodes,
              req: options.req || null,
              dataDir: options.dataDir || '',
              skipFixed: true,
              skipFinMindNews: true,
            })
          : { events: [], sourceStatus: {}, sources: [] }

      const events = dedupeCalendarEvents([
        ...fixedEvents,
        ...(calendarBundle.events || []),
        ...finmindEvents,
        ...geminiEvents,
      ]).sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))

      const holidayCount = fixedEvents.filter((event) => event?.source === 'market-holidays').length
      const otherFixedCount = fixedEvents.length - holidayCount
      const uncoveredHolidayYears = findUncoveredHolidayYears(today, LOOKAHEAD_DAYS)
      const finmindNewsStatus = {
        status: finmindStats.failed > 0 ? 'failed' : finmindEvents.length > 0 ? 'ok' : 'empty',
        count: finmindEvents.length,
        label: EVENT_SOURCE_LABELS['finmind-news'] || 'FinMind 新聞',
        ...(finmindStats.failed > 0
          ? {
              reason: `failed:${finmindStats.failed}/${finmindStats.attempted}`,
              failedCount: finmindStats.failed,
              totalCount: finmindStats.attempted,
            }
          : {}),
      }
      const sourceStatus = {
        ...(calendarBundle.sourceStatus || {}),
        'fixed-calendar': {
          status: otherFixedCount > 0 ? 'ok' : 'empty',
          count: otherFixedCount,
          label: EVENT_SOURCE_LABELS['fixed-calendar'] || '固定行事曆',
        },
        'market-holidays': {
          status: holidayCount > 0 ? 'ok' : 'empty',
          count: holidayCount,
          label: EVENT_SOURCE_LABELS['market-holidays'] || '開休市日曆',
          ...(uncoveredHolidayYears.length > 0 ? { uncoveredYears: uncoveredHolidayYears } : {}),
        },
        'finmind-news': finmindNewsStatus,
        mops: {
          status: 'not_checked',
          count: 0,
          label: EVENT_SOURCE_LABELS.mops || 'MOPS 公告',
          link: MOPS_CONFERENCE_PAGE_URL,
        },
      }
      const sources = []
      for (const [key, entry] of Object.entries(sourceStatus)) {
        if (LOCAL_CALENDAR_SOURCE_KEYS.has(key)) {
          if (key !== 'market-holidays' || (entry?.count || 0) > 0) sources.push(key)
          continue
        }
        if ((entry?.count || 0) > 0) {
          sources.push(key)
          if ((key === 'cbc-board' || key === 'cbc-fx') && !sources.includes('cbc-calendar')) {
            sources.push('cbc-calendar')
          }
        }
      }

      const snapshot = {
        generatedAt: new Date().toISOString(),
        lookaheadDays: LOOKAHEAD_DAYS,
        stockCodes,
        sources,
        sourceStatus,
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

      const outcome = resolveDailyEventsCronOutcome({
        eventCount: events.length,
        finmindAttempted: finmindStats.attempted,
        finmindFailed: finmindStats.failed,
        sourceStatus,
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
        body: {
          ok: outcome.produced,
          ...snapshot.stats,
          sources,
          sourceStatus,
          generatedAt: snapshot.generatedAt,
        },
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
