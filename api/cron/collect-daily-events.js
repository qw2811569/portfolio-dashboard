import {
  collectFullCalendarEvents,
  dedupeCalendarEvents,
  extractMeetingMentionsFromNewsRows,
  isEtfCode,
  isWarrantCode,
} from '../event-calendar.js'
import {
  MEETING_BACKFILL_DAYS,
  MEETING_LOOKAHEAD_DAYS,
  MEETING_PARSER_VERSION,
  MEETING_RETENTION_PAST_DAYS,
  buildDatesToQueryForCode,
  evaluateMeetingMentions,
  filterOutReplacedMeetingMentions,
  getMeetingKind,
  getMeetingStockCode,
  hasCurrentMeetingParserVersion,
  hasPersistedMeetingMentions,
  mergeMeetingMentions,
  normalizeMeetingDateKey,
  projectMeetingsFromMentions,
  prunePendingBackfillDates,
  readMeetingBackfillPendingDatesByCode,
  readMeetingMentions,
  readMeetingNewsCursorByCode,
} from '../_lib/daily-event-meetings.js'
import { queryFinMindDataset } from '../_lib/finmind-governor.js'
import { readDailyEventsSnapshot, writeDailyEventsSnapshot } from '../_lib/daily-events-store.js'
import { collectExRights } from '../_lib/ex-rights-collector.js'
import { shiftCalendarDay } from '../_lib/fixed-market-note-data.js'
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
  isFinMindMaintenanceWindow,
} from '../_lib/finmind-maintenance.js'

const LOOKAHEAD_DAYS = 30
const MEETING_FETCH_CONCURRENCY = 4
// F-#133: per-VM cross-process lock for the daily-events collection.
// Matches scripts/cron/schedule.mjs limitMinutes: 15.
const CRON_LOCK_NAME = 'collect-daily-events'
const CRON_LOCK_TTL_MS = 15 * 60 * 1000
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

export { isEtfCode }

/**
 * @param {string | { code?: string, type?: string }} [instrument]
 * @returns {boolean}
 */
export function isWarrantInstrument(instrument = {}) {
  if (typeof instrument === 'string') {
    return isWarrantCode(instrument)
  }
  const type = String(instrument?.type || '').trim()
  if (type === '權證' || type === '權証') return true
  return isWarrantCode(instrument?.code)
}

/**
 * Dividend / corporate-action roster: stocks and ETFs (excludes warrants only).
 * @param {string | { code?: string, type?: string }} [instrument]
 * @returns {boolean}
 */
export function shouldCollectDividendForInstrument(instrument = {}) {
  return !isWarrantInstrument(instrument)
}

/**
 * Meeting-news roster: stocks only (excludes warrants and ETFs, matching collect-news).
 * @param {string | { code?: string, type?: string }} [instrument]
 * @returns {boolean}
 */
export function shouldCollectMeetingNewsForInstrument(instrument = {}) {
  const code = typeof instrument === 'string' ? instrument : instrument?.code
  if (isWarrantInstrument(instrument)) return false
  if (isEtfCode(code)) return false
  return shouldFetchNewsForInstrument(
    typeof instrument === 'string' ? { type: '股票' } : instrument
  )
}

/**
 * Build dividend (stocks + ETFs, no warrants) and meeting-news (stocks only) rosters.
 * EVENT_COLLECTION_CODES stays as an explicit override. The seed fallback is off: a
 * missing roster must fail the run, not collect events for demo stocks.
 */
async function loadEventStockRoster() {
  const configured = parseStockCodes()
  if (configured.length > 0) {
    return {
      dividendStockCodes: configured.filter(shouldCollectDividendForInstrument),
      newsStockCodes: configured.filter(shouldCollectMeetingNewsForInstrument),
    }
  }
  const { trackedStocks } = await loadTrackedStocksWithFallback({ allowSeedDataFallback: false })
  const deduped = dedupeTrackedStocks(trackedStocks)
  return {
    dividendStockCodes: deduped
      .filter(shouldCollectDividendForInstrument)
      .map((stock) => stock.code),
    newsStockCodes: deduped
      .filter(shouldCollectMeetingNewsForInstrument)
      .map((stock) => stock.code),
  }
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

export async function collectDailyMeetingEvents(
  stockCodes = [],
  {
    today = new Date(),
    previousSnapshot = null,
    qualityMode = readNewsSourceQualityMode(process.env),
    stats = null,
    concurrency = MEETING_FETCH_CONCURRENCY,
  } = {}
) {
  const todayKey = formatDateForFinMind(today)
  const hasMentions = hasPersistedMeetingMentions(previousSnapshot)
  const hasCurrentVersion = hasCurrentMeetingParserVersion(previousSnapshot)
  const nextCursorByCode = hasCurrentVersion ? readMeetingNewsCursorByCode(previousSnapshot) : {}
  const nextPendingDatesByCode = hasCurrentVersion
    ? readMeetingBackfillPendingDatesByCode(previousSnapshot)
    : {}
  const previousMentions = hasMentions ? readMeetingMentions(previousSnapshot) : []

  if (stats) {
    stats.attempted = stockCodes.length
    stats.failed = 0
    stats.maintenance = 0
    stats.resumeAt = null
    stats.requests = 0
  }

  if (stockCodes.length === 0) {
    const { events: carried, retainedMentions } = evaluateMeetingMentions(previousMentions, {
      todayKey,
      retainPastDays: MEETING_RETENTION_PAST_DAYS,
      lookaheadDays: MEETING_LOOKAHEAD_DAYS,
    })
    return {
      events: carried,
      mentions: retainedMentions,
      freshCount: 0,
      carriedForwardCount: carried.length,
      cursorByCode: nextCursorByCode,
      pendingBackfillDatesByCode: nextPendingDatesByCode,
    }
  }

  const jobs = stockCodes.map((code) => {
    const normalizedCode = String(code || '')
      .trim()
      .toUpperCase()
    const incrementalDates = buildDatesToQueryForCode(
      nextCursorByCode[code],
      todayKey,
      MEETING_BACKFILL_DAYS
    )
    const priorPendingDates = hasCurrentVersion
      ? nextPendingDatesByCode[normalizedCode] || nextPendingDatesByCode[code] || []
      : []
    const replaceDateSet = new Set(hasCurrentVersion ? priorPendingDates : incrementalDates)
    const dates = [...new Set([...priorPendingDates, ...incrementalDates])].sort()
    return {
      code,
      normalizedCode,
      incrementalDates,
      replaceDateSet,
      dates,
    }
  })
  const failedCodes = new Set()
  const maintenanceCodes = new Set()
  const replacedDatesByCode = new Map()
  const freshMentions = []
  let cursor = 0

  const worker = async () => {
    while (cursor < jobs.length) {
      const job = jobs[cursor]
      cursor += 1
      const succeededDates = new Set()
      const failedDates = new Set()
      let stockMaintenance = false
      for (const dateKey of job.dates) {
        if (stats) stats.requests += 1
        try {
          const rawRows = await queryFinMindDataset('news', {
            code: job.code,
            startDate: dateKey,
            endDate: dateKey,
            timeoutMs: 5000,
          })
          const mentions = extractMeetingMentionsFromNewsRows(rawRows, job.code, {
            today,
            qualityMode,
          })
          freshMentions.push(...mentions)
          succeededDates.add(dateKey)
        } catch (error) {
          if (isFinMindMaintenanceError(error)) {
            stockMaintenance = true
            if (stats) {
              stats.resumeAt = stats.resumeAt || error.resumeAt || null
            }
            break
          }
          failedDates.add(dateKey)
        }
      }
      if (stockMaintenance) {
        maintenanceCodes.add(job.code)
      } else {
        const replacedDates = new Set()
        for (const dateKey of succeededDates) {
          if (job.replaceDateSet.has(dateKey)) {
            replacedDates.add(dateKey)
          }
        }
        if (replacedDates.size > 0) {
          replacedDatesByCode.set(job.normalizedCode, replacedDates)
        }
        const remainingPending = prunePendingBackfillDates(
          [...job.replaceDateSet].filter((dateKey) => !succeededDates.has(dateKey)),
          todayKey
        )
        delete nextPendingDatesByCode[job.code]
        delete nextPendingDatesByCode[job.normalizedCode]
        if (remainingPending.length > 0) {
          nextPendingDatesByCode[job.normalizedCode] = remainingPending
        }

        const incrementalFailed = job.incrementalDates.some((dateKey) => failedDates.has(dateKey))
        if (failedDates.size === 0) {
          nextCursorByCode[job.code] = todayKey
        } else {
          failedCodes.add(job.code)
          if (!hasCurrentVersion) {
            if (succeededDates.size > 0) {
              nextCursorByCode[job.code] = [...succeededDates].sort().at(-1)
            } else {
              delete nextCursorByCode[job.code]
            }
          } else if (!incrementalFailed) {
            nextCursorByCode[job.code] = todayKey
          }
        }
      }
    }
  }

  const workerCount = Math.min(Math.max(1, Math.trunc(concurrency)), jobs.length)
  await Promise.all(Array.from({ length: workerCount }, () => worker()))

  if (stats) {
    stats.failed = failedCodes.size
    stats.maintenance = maintenanceCodes.size
  }

  const freshEvents = projectMeetingsFromMentions(freshMentions, {
    todayKey,
    retainPastDays: MEETING_RETENTION_PAST_DAYS,
    lookaheadDays: MEETING_LOOKAHEAD_DAYS,
  })
  const preservedPreviousMentions = filterOutReplacedMeetingMentions(
    previousMentions,
    replacedDatesByCode
  )
  const combinedMentions = mergeMeetingMentions(preservedPreviousMentions, freshMentions)
  const { events: merged, retainedMentions } = evaluateMeetingMentions(combinedMentions, {
    todayKey,
    retainPastDays: MEETING_RETENTION_PAST_DAYS,
    lookaheadDays: MEETING_LOOKAHEAD_DAYS,
  })
  const meetingKey = (event) =>
    `${getMeetingStockCode(event)}:${getMeetingKind(event)}:${normalizeMeetingDateKey(event?.eventDate || event?.date)}`
  const freshKeys = new Set(freshEvents.map(meetingKey))
  const carriedForwardCount = merged.filter((event) => !freshKeys.has(meetingKey(event))).length

  return {
    events: merged,
    mentions: retainedMentions,
    freshCount: freshEvents.length,
    carriedForwardCount,
    cursorByCode: nextCursorByCode,
    pendingBackfillDatesByCode: nextPendingDatesByCode,
  }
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
      (officialEntries.length > 0 && officialEntries.every(([, entry]) => isCompleteFailure(entry)))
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
      const roster =
        options.stockCodes !== undefined
          ? {
              dividendStockCodes: options.stockCodes.filter(shouldCollectDividendForInstrument),
              newsStockCodes:
                options.newsStockCodes ??
                options.stockCodes.filter(shouldCollectMeetingNewsForInstrument),
            }
          : await loadEventStockRoster()
      const stockCodes = roster.dividendStockCodes
      const newsStockCodes = roster.newsStockCodes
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
      const todayKey = formatDateForFinMind(today)
      // Only a genuinely absent snapshot (null) means first run; read errors and malformed files
      // must fail the job before any write — EXCEPT during FinMind's scheduled maintenance window,
      // where nothing is written anyway and the job returns 200 deferred: true.
      let previousSnapshot = null
      let previousSnapshotError = null
      try {
        previousSnapshot =
          options.previousSnapshot !== undefined
            ? options.previousSnapshot
            : await readDailyEventsSnapshot(blobToken ? { token: blobToken } : {})
        if (
          previousSnapshot !== null &&
          (typeof previousSnapshot !== 'object' || Array.isArray(previousSnapshot))
        ) {
          previousSnapshotError = new Error('previous daily-events snapshot is malformed')
          previousSnapshot = null
        }
      } catch (readError) {
        previousSnapshotError = readError
        previousSnapshot = null
      }
      const inMaintenanceWindow =
        options.today !== undefined
          ? isFinMindMaintenanceWindow(today)
          : isFinMindMaintenanceWindow()
      if (previousSnapshotError && !inMaintenanceWindow) {
        throw previousSnapshotError
      }
      const fixedEvents = generateFixedEvents(today, LOOKAHEAD_DAYS)
      const finmindStats = { attempted: 0, failed: 0, maintenance: 0, resumeAt: null, requests: 0 }
      const meetingResult = await collectDailyMeetingEvents(newsStockCodes, {
        today,
        previousSnapshot,
        stats: finmindStats,
      })
      const finmindEvents = meetingResult.events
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
            finmindCount: meetingResult.freshCount,
            finmindCarriedCount: previousSnapshotError ? null : meetingResult.carriedForwardCount,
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

      if (previousSnapshotError) {
        throw previousSnapshotError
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
        status: finmindStats.failed > 0 ? 'failed' : meetingResult.freshCount > 0 ? 'ok' : 'empty',
        count: meetingResult.freshCount,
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

      const pendingBackfillDatesByCode = meetingResult.pendingBackfillDatesByCode || {}
      const snapshot = {
        generatedAt: new Date().toISOString(),
        lookaheadDays: LOOKAHEAD_DAYS,
        stockCodes,
        meetingParserVersion: MEETING_PARSER_VERSION,
        meetingNewsCursorByCode: meetingResult.cursorByCode,
        ...(Object.keys(pendingBackfillDatesByCode).length > 0
          ? { meetingBackfillPendingDatesByCode: pendingBackfillDatesByCode }
          : {}),
        meetingMentions: meetingResult.mentions,
        sources,
        sourceStatus,
        stats: {
          stockCount: stockCodes.length,
          newsStockCount: newsStockCodes.length,
          finmindAttempted: finmindStats.attempted,
          finmindFailed: finmindStats.failed,
          fixedCount: fixedEvents.length,
          finmindCount: meetingResult.freshCount,
          finmindCarriedCount: meetingResult.carriedForwardCount,
          geminiCount: geminiEvents.length,
          total: events.length,
        },
        events,
      }

      // Carried-forward meetings are retained in the snapshot, but must not make
      // a total fresh-fetch outage look like a productive run.
      const freshEventCount =
        dedupeCalendarEvents([...fixedEvents, ...(calendarBundle.events || []), ...geminiEvents])
          .length + meetingResult.freshCount
      const outcome = resolveDailyEventsCronOutcome({
        eventCount: freshEventCount,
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

      const exRightsRunner = options.collectExRightsImpl ?? collectExRights
      let exRightsSources = {
        twse: {
          from: null,
          through: null,
          fetchedAt: new Date().toISOString(),
          ok: false,
          why: 'not_run',
        },
        tpex: {
          from: null,
          through: null,
          fetchedAt: new Date().toISOString(),
          ok: false,
          why: 'not_run',
        },
      }
      try {
        const exStartDate = shiftCalendarDay(todayKey, -10)
        const exOutcome = await exRightsRunner({
          startDate: exStartDate,
          endDate: todayKey,
          now: today,
        })
        if (exOutcome?.sources?.twse && exOutcome?.sources?.tpex) {
          exRightsSources = { twse: exOutcome.sources.twse, tpex: exOutcome.sources.tpex }
        }
      } catch (exRightsError) {
        const why = String(exRightsError?.message || exRightsError || 'ex_rights_failed')
        console.error('[collect-daily-events] ex-rights collection failed:', why)
        const fetchedAt = new Date().toISOString()
        exRightsSources = {
          twse: { from: null, through: null, fetchedAt, ok: false, why },
          tpex: { from: null, through: null, fetchedAt, ok: false, why },
        }
      }

      return {
        status: outcome.produced ? 200 : 500,
        body: {
          ok: outcome.produced,
          ...snapshot.stats,
          sources,
          sourceStatus,
          exRights: exRightsSources,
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
