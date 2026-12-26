// @ts-check
/**
 * Read-only data loader for fixed-format market notes (morning & closing).
 *
 * Uses existing stores directly (no HTTP self-calls, no AI calls, no hardcoded
 * second-portfolio identifiers).
 */
import fsPromises from 'node:fs/promises'
import {
  HOLDINGS_BACKUP_PREFIX,
  LEGACY_HOLDINGS_KEY,
  parseHoldingsBackupTime,
  portfolioHoldingsStore,
} from './brain-store.js'
import { readChipsSnapshot } from './chips-snapshot-store.js'
import { readClosePrices } from './close-price-store.js'
import { readDailyEventsSnapshot } from './daily-events-store.js'
import { localOnly } from './local-authority.js'
import { resolveStorageLocalDataDir } from './local-data-root.js'
import {
  createFlatDataPathResolver,
  createNestedDataPathResolver,
  readTextFileWithVersion,
} from './local-json-store.js'
import { MORNING_NOTE_PORTFOLIOS } from './morning-note.js'
import { readNewsFeed } from './news-feed-store.js'
import { readLatestAvailableSnapshot } from './snapshot-walkback.js'
import { createRemoteCorruptError } from './store-read-errors.js'
import { readTrackedStocks } from './tracked-stocks-store.js'
import { readValuationSnapshot } from './valuation-store.js'
import { buildFixedCalendarEvents } from '../../src/lib/calendarFixedEvents.js'
import { formatTaipeiDate, normalizeTradingDayKey } from '../../src/lib/datetime.js'
import { countTradingDaysBetween, resolveLastTradingDayKey } from '../../src/lib/market.js'
import { isInvalidQtyLike } from '../../src/lib/holdingDisplayMetrics.js'
import { ETF_CODE_RE } from '../../src/lib/instrumentTypes.js'
import { parseFormattedNumber, toNullableNumber } from '../../src/lib/numericUtils.js'

/**
 * `compute-valuations` runs daily at 07:15 (`scripts/cron/schedule.mjs`).
 * Measuring lag in TWSE trading days catches a stopped job without false
 * alarms across weekends or long holiday closures (e.g. Lunar New Year).
 */
export const VALUATION_STALE_TRADING_DAYS = 3

const DEFAULT_MAX_BACK = 16
const DEFAULT_EVENT_RANGE_DAYS = 5
const HOLDINGS_BACKUP_SCAN_LIMIT = 200
const WARRANT_TYPE_RE = /權證|warrant/i
const ETF_TYPE_RE = /\betf\b|指數型基金/iu
const FLAT_HOLDINGS_BACKUP_RE =
  /^holdings-backup__(\d{4}-\d{2})__(\d{4}-\d{2}-\d{2}-\d{6}-[^/]+\.json)$/

/**
 * @param {string} dateKey YYYY-MM-DD
 * @param {number} offsetDays
 * @returns {string}
 */
export function shiftCalendarDay(dateKey, offsetDays) {
  const normalized = normalizeTradingDayKey(dateKey)
  if (!normalized) return ''
  const [y, m, d] = normalized.split('-').map(toNullableNumber)
  if (y == null || m == null || d == null) return ''
  const shifted = new Date(Date.UTC(y, m - 1, d + offsetDays))
  return shifted.toISOString().slice(0, 10)
}

/**
 * Convert an ISO timestamp string to an Asia/Taipei YYYY-MM-DD key.
 * Rejects non-strings, unparseable strings, and dates after `maxDate`.
 * @param {unknown} rawTimestamp
 * @param {string} [maxDate='']
 * @returns {string | null}
 */
function toTaipeiDateKey(rawTimestamp, maxDate = '') {
  if (typeof rawTimestamp !== 'string' || !rawTimestamp.trim()) return null
  const ms = Date.parse(rawTimestamp.trim())
  if (!Number.isFinite(ms)) return null
  const dateKey = formatTaipeiDate(new Date(ms))
  if (!dateKey) return null
  if (maxDate && dateKey > maxDate) return null
  return dateKey
}

/**
 * @param {unknown} snapshot
 * @returns {boolean}
 */
function hasUsableClosePrices(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return false
  const prices = /** @type {Record<string, any>} */ (snapshot).prices
  if (!prices || typeof prices !== 'object' || Array.isArray(prices)) return false
  return Object.values(prices).some((row) => {
    const close = toNullableNumber(row?.close)
    return close != null && close > 0
  })
}

/**
 * @param {unknown} snapshot
 * @returns {boolean}
 */
function hasUsableChipsSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return false
  const holdings = /** @type {Record<string, any>} */ (snapshot).holdings
  if (!holdings || typeof holdings !== 'object' || Array.isArray(holdings)) return false
  return Object.keys(holdings).length > 0
}

/**
 * @param {unknown} row
 * @returns {boolean}
 */
function isUnreadableHoldingQty(row) {
  return (
    isInvalidQtyLike(row) ||
    typeof (/** @type {Record<string, any> | null} */ (row)?.qty) === 'boolean'
  )
}

/**
 * @param {Array<Record<string, any>>} rows
 * @returns {boolean}
 */
function hasReadableHoldings(rows) {
  return rows.some((row) => !isUnreadableHoldingQty(row))
}

/**
 * @param {unknown} rows
 * @returns {Array<Record<string, any>>}
 */
function normalizeHoldingsList(rows) {
  if (!Array.isArray(rows)) return []
  return rows
    .filter((row) => row && typeof row === 'object')
    .map((row) => {
      const code = String(row.code || '').trim()
      if (!code) return null
      const name = String(row.name || code).trim()
      const cost = parseFormattedNumber(row.cost)
      const price = parseFormattedNumber(row.price)
      const type = String(row.type || '').trim() || '股票'
      if (isUnreadableHoldingQty(row)) {
        return {
          ...row,
          code,
          name,
          qty: row.qty,
          integrityIssue: 'invalid-qty',
          cost,
          price,
          type,
        }
      }
      const qty = parseFormattedNumber(row.qty)
      if (qty == null) return null
      return {
        ...row,
        code,
        name,
        qty,
        cost,
        price,
        type,
      }
    })
    .filter((row) => row !== null)
}

/**
 * @param {Array<Record<string, any>>} rows
 * @returns {string}
 */
function holdingsSignature(rows) {
  const normalized = rows
    .filter((row) => {
      if (!row || typeof row !== 'object' || isUnreadableHoldingQty(row)) return false
      const qty = parseFormattedNumber(row?.qty)
      return qty != null && qty > 0
    })
    .map((row) => ({
      code: String(row.code || '').trim(),
      qty: parseFormattedNumber(row.qty),
      cost: parseFormattedNumber(row.cost),
    }))
    .sort((a, b) => a.code.localeCompare(b.code))
  return JSON.stringify(normalized)
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isWarrantRow(value) {
  if (!value || typeof value !== 'object') return false
  const row = /** @type {Record<string, any>} */ (value)
  const typeText = [row.type, row.kind, row.assetType, row.instrumentType, row.category]
    .map((v) => String(v || '').trim())
    .filter(Boolean)
    .join(' ')
  return WARRANT_TYPE_RE.test(typeText)
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isEtfRow(value) {
  if (!value || typeof value !== 'object') return false
  const row = /** @type {Record<string, any>} */ (value)
  const typeText = [row.type, row.kind, row.assetType, row.instrumentType, row.category]
    .map((v) => String(v || '').trim())
    .filter(Boolean)
    .join(' ')
  if (ETF_TYPE_RE.test(typeText)) return true
  const code = String(row.code || '').trim()
  return ETF_CODE_RE.test(code)
}

/**
 * Strictly resolve a portfolio key without falling back to the owner portfolio.
 *
 * @param {unknown} portfolioKey
 * @returns {typeof MORNING_NOTE_PORTFOLIOS[keyof typeof MORNING_NOTE_PORTFOLIOS] | null}
 */
function resolveStrictPortfolioMeta(portfolioKey) {
  const normalized = String(portfolioKey || '')
    .trim()
    .toLowerCase()
  if (!normalized) return null
  return (
    Object.values(MORNING_NOTE_PORTFOLIOS).find((meta) => {
      const candidates = [meta.snapshotKey, meta.policyId, ...(meta.aliases || [])]
      return candidates.some(
        (alias) =>
          String(alias || '')
            .trim()
            .toLowerCase() === normalized
      )
    }) || null
  )
}

/**
 * List holdings backup logical keys for `portfolioKey` without recursively
 * traversing unrelated large directories like `finmind-cache/` in SSD mode.
 *
 * @param {string} portfolioKey
 * @returns {Promise<string[]>}
 */
async function listHoldingsBackupKeysForPortfolio(portfolioKey) {
  const suffix = `-${portfolioKey}.json`
  if (localOnly()) {
    const dir = resolveStorageLocalDataDir()
    const entries = await fsPromises.readdir(dir).catch((error) => {
      if (error?.code === 'ENOENT') return []
      throw error
    })
    return entries
      .map((name) => {
        const match = String(name).match(FLAT_HOLDINGS_BACKUP_RE)
        if (!match) return ''
        return `${HOLDINGS_BACKUP_PREFIX}${match[1]}/${match[2]}`
      })
      .filter((key) => key && key.endsWith(suffix))
      .sort()
      .reverse()
  }
  const listed = await portfolioHoldingsStore.list(HOLDINGS_BACKUP_PREFIX)
  return (Array.isArray(listed) ? listed : [])
    .map((item) => String(item?.key || item?.pathname || '').trim())
    .filter((key) => key && key.endsWith(suffix))
    .sort()
    .reverse()
}

/**
 * Determine when the current holdings composition last changed.
 * Scans backup keys newest -> oldest; the first backup whose `previousHoldings`
 * differs from current holdings marks the exact save date that produced the
 * current book.
 *
 * @param {string} portfolioKey
 * @param {Array<Record<string, any>>} currentHoldings
 * @returns {Promise<{ date: string | null, exact: boolean }>}
 */
export async function resolveHoldingsLastChangedDate(portfolioKey, currentHoldings) {
  const currentSig = holdingsSignature(currentHoldings)
  try {
    const keys = (await listHoldingsBackupKeysForPortfolio(portfolioKey)).slice(
      0,
      HOLDINGS_BACKUP_SCAN_LIMIT
    )
    let earliestDate = null
    for (const key of keys) {
      const backup = await portfolioHoldingsStore.read(key).catch(() => null)
      if (!backup || typeof backup !== 'object') continue
      const tsMs = backup.createdAt
        ? Date.parse(String(backup.createdAt))
        : parseHoldingsBackupTime(key)
      const dateStr =
        tsMs != null && Number.isFinite(tsMs) ? formatTaipeiDate(new Date(tsMs)) : null
      if (dateStr && (!earliestDate || dateStr < earliestDate)) {
        earliestDate = dateStr
      }
      const prevRows = Array.isArray(backup.previousHoldings) ? backup.previousHoldings : null
      if (prevRows && holdingsSignature(prevRows) !== currentSig) {
        return { date: dateStr, exact: Boolean(dateStr) }
      }
    }
    if (earliestDate) {
      return { date: earliestDate, exact: false }
    }
  } catch {
    // Fall through to tracked-stocks metadata if backup listing fails.
  }

  try {
    const tracked = await readTrackedStocks(portfolioKey)
    const rawTs = tracked?.payload?.updatedAt || tracked?.payload?.lastSyncedAt || ''
    const ms = rawTs ? Date.parse(String(rawTs)) : Number.NaN
    if (Number.isFinite(ms)) {
      return { date: formatTaipeiDate(new Date(ms)), exact: false }
    }
  } catch {
    // Non-fatal: stale callout is simply omitted when change date is unknown.
  }
  return { date: null, exact: false }
}

/**
 * Read a non-owner portfolio's holdings JSON from the local SSD store without
 * importing `api/cron/snapshot-portfolios.js` (keeping its HTTP-outcome audit
 * inventory clean).
 *
 * Checks `meta.policyId` first (matching `DEPLOY.md` and `snapshot-portfolios.js`),
 * then falls back to `meta.snapshotKey`. A present file that fails to parse,
 * fails to read, or carries `degraded: true` returns `status: 'unreadable'`
 * instead of masquerading as missing.
 *
 * @param {typeof MORNING_NOTE_PORTFOLIOS[keyof typeof MORNING_NOTE_PORTFOLIOS]} meta
 * @returns {Promise<{ status: 'ok' | 'missing' | 'unreadable', holdings: Array<Record<string, any>>, readError?: Error | null }>}
 */
async function readScopedNonOwnerHoldings(meta) {
  if (!localOnly()) return { status: 'missing', holdings: [] }
  const dataDir = resolveStorageLocalDataDir()
  const nestedResolver = createNestedDataPathResolver(dataDir)
  const flatResolver = createFlatDataPathResolver(dataDir)
  const candidateKeys = Array.from(new Set([meta.policyId, meta.snapshotKey].filter(Boolean)))

  for (const candidateKey of candidateKeys) {
    const key = `portfolios/${candidateKey}/holdings/latest.json`
    let result = null
    try {
      result = await readTextFileWithVersion(nestedResolver(key), {
        loggerPrefix: 'fixed-market-note-data',
      })
      if (!result) {
        result = await readTextFileWithVersion(flatResolver(key), {
          loggerPrefix: 'fixed-market-note-data',
        })
      }
    } catch (error) {
      return {
        status: 'unreadable',
        holdings: [],
        readError:
          error instanceof Error
            ? error
            : createRemoteCorruptError('local', key, error, 'fixed-market-note-data'),
      }
    }
    if (!result) continue
    try {
      const parsed = JSON.parse(result.rawBody)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {
          status: 'unreadable',
          holdings: [],
          readError: createRemoteCorruptError(
            'local',
            key,
            new Error('invalid non-owner holdings payload'),
            'fixed-market-note-data'
          ),
        }
      }
      if (parsed.degraded === true || !Array.isArray(parsed.holdings)) {
        return {
          status: 'unreadable',
          holdings: [],
          readError: createRemoteCorruptError(
            'local',
            key,
            new Error('invalid non-owner holdings payload'),
            'fixed-market-note-data'
          ),
        }
      }
      return { status: 'ok', holdings: parsed.holdings }
    } catch (error) {
      return {
        status: 'unreadable',
        holdings: [],
        readError: createRemoteCorruptError('local', key, error, 'fixed-market-note-data'),
      }
    }
  }
  return { status: 'missing', holdings: [] }
}

/**
 * Load holdings for a portfolio without HTTP self-calls.
 * Never mixes the owner portfolio's holdings with another portfolio.
 *
 * @param {typeof MORNING_NOTE_PORTFOLIOS[keyof typeof MORNING_NOTE_PORTFOLIOS]} meta
 * @returns {Promise<{ status: 'ok' | 'missing' | 'unreadable', holdings: Array<Record<string, any>>, source: string, lastChangedDate: string | null, lastChangedExact: boolean, readError?: Error | null }>}
 */
export async function loadHoldingsForPortfolio(meta) {
  if (meta.policyId === MORNING_NOTE_PORTFOLIOS.me.policyId) {
    let raw = null
    try {
      raw = await portfolioHoldingsStore.read(LEGACY_HOLDINGS_KEY)
    } catch (error) {
      return {
        status: 'unreadable',
        holdings: [],
        source: 'local-holdings',
        lastChangedDate: null,
        lastChangedExact: false,
        readError:
          error instanceof Error
            ? error
            : createRemoteCorruptError(
                'local',
                LEGACY_HOLDINGS_KEY,
                error,
                'fixed-market-note-data'
              ),
      }
    }
    if (raw != null && !Array.isArray(raw)) {
      return {
        status: 'unreadable',
        holdings: [],
        source: 'local-holdings',
        lastChangedDate: null,
        lastChangedExact: false,
        readError: createRemoteCorruptError(
          'local',
          LEGACY_HOLDINGS_KEY,
          new Error('invalid owner holdings payload'),
          'fixed-market-note-data'
        ),
      }
    }
    const holdings = normalizeHoldingsList(raw)
    if (raw != null && raw.length > 0 && !hasReadableHoldings(holdings)) {
      return {
        status: 'unreadable',
        holdings: [],
        source: 'local-holdings',
        lastChangedDate: null,
        lastChangedExact: false,
        readError: createRemoteCorruptError(
          'local',
          LEGACY_HOLDINGS_KEY,
          new Error('invalid owner holdings payload'),
          'fixed-market-note-data'
        ),
      }
    }
    if (holdings.length === 0) {
      return {
        status: 'missing',
        holdings: [],
        source: 'local-holdings',
        lastChangedDate: null,
        lastChangedExact: false,
      }
    }
    const lastChanged = await resolveHoldingsLastChangedDate(meta.snapshotKey, holdings)
    return {
      status: 'ok',
      holdings,
      source: 'local-holdings',
      lastChangedDate: lastChanged.date,
      lastChangedExact: lastChanged.exact,
    }
  }

  // Non-owner portfolios read only their own scoped holdings key (no HTTP fetch,
  // no sample fallback — absence returns missing; corrupt/degraded returns unreadable).
  const scoped = await readScopedNonOwnerHoldings(meta)
  if (scoped.status === 'unreadable') {
    return {
      status: 'unreadable',
      holdings: [],
      source: 'portfolio-holdings',
      lastChangedDate: null,
      lastChangedExact: false,
      readError: scoped.readError || null,
    }
  }
  const normalized = normalizeHoldingsList(scoped.holdings)
  if (scoped.status === 'ok' && scoped.holdings.length > 0 && !hasReadableHoldings(normalized)) {
    return {
      status: 'unreadable',
      holdings: [],
      source: 'portfolio-holdings',
      lastChangedDate: null,
      lastChangedExact: false,
      readError: createRemoteCorruptError(
        'local',
        meta.snapshotKey,
        new Error('invalid non-owner holdings rows'),
        'fixed-market-note-data'
      ),
    }
  }
  return {
    status: hasReadableHoldings(normalized) ? 'ok' : 'missing',
    holdings: normalized,
    source: 'portfolio-holdings',
    lastChangedDate: null,
    lastChangedExact: false,
  }
}

/**
 * Filter daily events to upcoming window, excluding news rows.
 * Morning includes `targetDate` (pre-open); closing excludes `targetDate`.
 *
 * @param {unknown} rawEvents
 * @param {string} targetDate
 * @param {number} rangeDays
 * @param {{ excludeTargetDate?: boolean }} [options]
 * @returns {Array<Record<string, any>>}
 */
function filterUpcomingEvents(
  rawEvents,
  targetDate,
  rangeDays = DEFAULT_EVENT_RANGE_DAYS,
  { excludeTargetDate = false } = {}
) {
  if (!Array.isArray(rawEvents)) return []
  const endDate = shiftCalendarDay(targetDate, rangeDays)
  return rawEvents.filter((event) => {
    if (!event || typeof event !== 'object') return false
    const eventType = String(event.type || '')
      .trim()
      .toLowerCase()
    const recordType = String(event.recordType || '')
      .trim()
      .toLowerCase()
    if (eventType === 'news' || recordType === 'news') return false
    const eventDate = normalizeTradingDayKey(event.date || event.eventDate || event.trackingStart)
    if (!eventDate) return false
    const afterStart = excludeTargetDate ? eventDate > targetDate : eventDate >= targetDate
    return afterStart && (!endDate || eventDate <= endDate)
  })
}

const IGNORED_EVENT_FAILURE_KEYS = new Set(['finmind-news', 'cbc-news', 'fsc-rss', 'mops'])
const CORPORATE_ACTION_TYPES = new Set([
  'ex-dividend',
  'ex_dividend',
  'dividend',
  'capital-reduction',
  'capital_reduction',
  'split',
  'reverse-split',
  'par-value-change',
])
const CORPORATE_ACTION_TITLE_RE = /(除權息|除息|除權|減資|反分割|分割|變更面額)/u

/**
 * Extract same-day corporate action events (ex-dividend / ex-right / capital reduction / split)
 * for `dataDate` without altering `filterUpcomingEvents`'s closing exclusion.
 *
 * @param {unknown} rawEvents
 * @param {string} dataDate
 * @returns {Array<Record<string, any>>}
 */
export function extractSameDayCorporateActions(rawEvents, dataDate) {
  const normalizedDataDate = normalizeTradingDayKey(dataDate)
  if (!Array.isArray(rawEvents) || !normalizedDataDate) return []
  return rawEvents.filter((event) => {
    if (!event || typeof event !== 'object') return false
    const eventType = String(event.type || event.eventType || '')
      .trim()
      .toLowerCase()
    const recordType = String(event.recordType || '')
      .trim()
      .toLowerCase()
    if (eventType === 'news' || recordType === 'news') return false
    const title = String(event.title || '').trim()
    if (title.includes('旺季')) return false
    const eventDate = normalizeTradingDayKey(event.date || event.eventDate || event.trackingStart)
    if (eventDate !== normalizedDataDate) return false
    const catalystType = String(event.catalystType || '')
      .trim()
      .toLowerCase()
    return (
      CORPORATE_ACTION_TYPES.has(eventType) ||
      CORPORATE_ACTION_TYPES.has(catalystType) ||
      CORPORATE_ACTION_TITLE_RE.test(title)
    )
  })
}

/**
 * Merge built-in fixed calendar events into `events` when official events are missing.
 * @param {Array<Record<string, any>>} events
 * @param {string} targetDate
 * @param {number} rangeDays
 * @param {{ excludeTargetDate?: boolean }} [options]
 * @returns {Array<Record<string, any>>}
 */
function mergeBuiltInCalendarEvents(
  events,
  targetDate,
  rangeDays = DEFAULT_EVENT_RANGE_DAYS,
  { excludeTargetDate = false } = {}
) {
  const builtIn = filterUpcomingEvents(
    buildFixedCalendarEvents(targetDate, rangeDays),
    targetDate,
    rangeDays,
    { excludeTargetDate }
  )
  const seen = new Set()
  const merged = []
  for (const event of [...(Array.isArray(events) ? events : []), ...builtIn]) {
    if (!event || typeof event !== 'object') continue
    const key = `${normalizeTradingDayKey(event.date || event.eventDate || event.trackingStart)}|${String(event.title || '').trim()}`
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(event)
  }
  return merged.sort((a, b) =>
    String(normalizeTradingDayKey(a.date || a.eventDate || a.trackingStart)).localeCompare(
      String(normalizeTradingDayKey(b.date || b.eventDate || b.trackingStart))
    )
  )
}

/**
 * Extract honest event-source coverage from `daily-events/latest.json`'s `sourceStatus`.
 *
 * @param {unknown} sourceStatus
 * @param {Record<string, any> | null} [snapshot]
 * @returns {{
 *   failedSources: string[],
 *   officialMissing: boolean,
 *   conferencesChecked: boolean,
 *   meetingsFromNews?: boolean,
 *   meetingNewsFailedCount?: number,
 * }}
 */
function extractEventsCoverage(sourceStatus, snapshot = null) {
  const meetingsFromNews = Array.isArray(snapshot?.meetingMentions)
  if (
    !sourceStatus ||
    typeof sourceStatus !== 'object' ||
    Array.isArray(sourceStatus) ||
    Object.keys(sourceStatus).length === 0
  ) {
    return {
      failedSources: [],
      officialMissing: true,
      conferencesChecked: false,
      ...(meetingsFromNews ? { meetingsFromNews: true } : {}),
    }
  }
  /** @type {string[]} */
  const failedSources = []
  /** @type {Set<string>} */
  const seenLabels = new Set()
  for (const [key, entry] of Object.entries(sourceStatus)) {
    if (IGNORED_EVENT_FAILURE_KEYS.has(key)) continue
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const status = String(entry.status || '')
      .trim()
      .toLowerCase()
    const reason = String(entry.reason || '')
      .trim()
      .toLowerCase()
    if (status !== 'failed' && !reason.startsWith('partial_failed')) {
      continue
    }
    const label = String(entry.label || '').trim() || '其他來源'
    if (!seenLabels.has(label)) {
      seenLabels.add(label)
      failedSources.push(label)
    }
  }
  const mopsEntry = /** @type {Record<string, any> | undefined} */ (
    /** @type {Record<string, any>} */ (sourceStatus).mops
  )
  const mopsStatus = String(mopsEntry?.status || '')
    .trim()
    .toLowerCase()
  const finmindNewsEntry = /** @type {Record<string, any> | undefined} */ (
    /** @type {Record<string, any>} */ (sourceStatus)['finmind-news']
  )
  const meetingNewsFailedCount = meetingsFromNews
    ? Math.max(
        0,
        Math.trunc(
          toNullableNumber(finmindNewsEntry?.failedCount) ??
            toNullableNumber(snapshot?.stats?.finmindFailed) ??
            0
        )
      )
    : 0
  return {
    failedSources,
    officialMissing: false,
    conferencesChecked: mopsStatus === 'ok' || mopsStatus === 'empty',
    ...(meetingsFromNews ? { meetingsFromNews: true } : {}),
    ...(meetingNewsFailedCount > 0 ? { meetingNewsFailedCount } : {}),
  }
}

/**
 * Load all inputs needed by `buildFixedMarketNote` for a single portfolio.
 *
 * Returns `{ ok: false, failureCode }` ONLY when holdings or close prices are
 * completely unavailable. Missing chips, valuations, news, or events degrade
 * gracefully and are disclosed in the note's "這份缺什麼" block.
 *
 * @param {{
 *   portfolioKey: string,
 *   targetDate: string,
 *   kind?: 'morning' | 'closing',
 *   events?: Array<Record<string, any>> | null,
 *   eventRangeDays?: number,
 *   maxBack?: number,
 *   logger?: { warn?: (...args: any[]) => void, info?: (...args: any[]) => void },
 * }} params
 */
export async function loadFixedMarketNoteData({
  portfolioKey,
  targetDate,
  kind = 'morning',
  events = null,
  eventRangeDays = DEFAULT_EVENT_RANGE_DAYS,
  maxBack = DEFAULT_MAX_BACK,
  logger = console,
}) {
  const normalizedTargetDate = normalizeTradingDayKey(targetDate)
  if (!normalizedTargetDate) {
    return {
      ok: false,
      failureCode: 'invalid_target_date',
      targetDate: String(targetDate || ''),
    }
  }

  const meta = resolveStrictPortfolioMeta(portfolioKey)
  if (!meta) {
    return {
      ok: false,
      failureCode: 'unknown_portfolio',
      targetDate: normalizedTargetDate,
      portfolioKey: String(portfolioKey || '').trim(),
    }
  }
  const holdingState = await loadHoldingsForPortfolio(meta)
  if (holdingState.status === 'unreadable') {
    return {
      ok: false,
      failureCode: 'holdings_unreadable',
      readError: holdingState.readError || null,
      targetDate: normalizedTargetDate,
      portfolioKey: meta.snapshotKey,
      complianceMode: meta.complianceMode,
    }
  }
  if (holdingState.holdings.length === 0) {
    return {
      ok: false,
      failureCode: 'holdings_missing',
      targetDate: normalizedTargetDate,
      portfolioKey: meta.snapshotKey,
      complianceMode: meta.complianceMode,
    }
  }

  const closeSeedDate =
    kind === 'morning'
      ? resolveLastTradingDayKey(shiftCalendarDay(normalizedTargetDate, -1))
      : resolveLastTradingDayKey(normalizedTargetDate)

  const closeWalk = await readLatestAvailableSnapshot(
    async (date) => {
      const snap = await readClosePrices(date)
      return hasUsableClosePrices(snap) ? snap : null
    },
    closeSeedDate || normalizedTargetDate,
    { maxBack }
  )

  if (
    (closeWalk.status !== 'resolved' && closeWalk.status !== 'walkback-resolved') ||
    !closeWalk.snapshot ||
    !closeWalk.resolvedDate
  ) {
    logger.warn?.(
      `[fixed-market-note-data] close_prices_missing portfolio=${meta.snapshotKey} seed=${closeSeedDate} status=${closeWalk.status}`
    )
    return {
      ok: false,
      failureCode: 'close_prices_missing',
      targetDate: normalizedTargetDate,
      expectedDataDate: closeSeedDate || normalizedTargetDate,
      portfolioKey: meta.snapshotKey,
      complianceMode: meta.complianceMode,
    }
  }

  const dataDate = closeWalk.resolvedDate
  const closePrices = closeWalk.snapshot.prices || {}
  const closeIsStale = Boolean(closeSeedDate && dataDate < closeSeedDate)

  // Chips snapshot: walk back from dataDate, then previous trading day before chipsDate.
  let chips = null
  let chipsDate = null
  let previousChips = null
  let previousChipsDate = null
  try {
    const chipsWalk = await readLatestAvailableSnapshot(
      async (date) => {
        const snap = await readChipsSnapshot(date)
        return hasUsableChipsSnapshot(snap) ? snap : null
      },
      closeSeedDate || dataDate,
      { maxBack }
    )
    if (
      (chipsWalk.status === 'resolved' || chipsWalk.status === 'walkback-resolved') &&
      chipsWalk.snapshot
    ) {
      chips = chipsWalk.snapshot.holdings || null
      chipsDate = chipsWalk.resolvedDate
      const prevSeed = shiftCalendarDay(chipsDate, -1)
      if (prevSeed) {
        const prevWalk = await readLatestAvailableSnapshot(
          async (date) => {
            const snap = await readChipsSnapshot(date)
            return hasUsableChipsSnapshot(snap) ? snap : null
          },
          prevSeed,
          { maxBack }
        )
        if (
          (prevWalk.status === 'resolved' || prevWalk.status === 'walkback-resolved') &&
          prevWalk.snapshot
        ) {
          previousChips = prevWalk.snapshot.holdings || null
          previousChipsDate = prevWalk.resolvedDate
        }
      }
    }
  } catch {
    logger.warn?.(`[fixed-market-note-data] chips read unavailable for ${dataDate}`)
  }

  // Valuations: read only for non-warrant held codes (computed daily at 07:15).
  // Filter out valuations whose computedAt is missing or stale so stopped jobs
  // are disclosed as missing usable valuations instead of stale PER bands.
  const equityCodes = Array.from(
    new Set(
      holdingState.holdings
        .filter(
          (row) =>
            !isWarrantRow(row) &&
            !isEtfRow(row) &&
            !isUnreadableHoldingQty(row) &&
            (parseFormattedNumber(row.qty) ?? 0) > 0
        )
        .map((row) => String(row.code || '').trim())
        .filter(Boolean)
    )
  )
  /** @type {Record<string, any> | null} */
  let valuations = null
  if (equityCodes.length > 0) {
    /** @type {Record<string, any>} */
    const collected = {}
    await Promise.all(
      equityCodes.map(async (code) => {
        try {
          const snap = await readValuationSnapshot(code)
          if (!snap || typeof snap !== 'object') return
          const computedDate = toTaipeiDateKey(snap.computedAt, normalizedTargetDate)
          if (!computedDate) return
          const lagDays = countTradingDaysBetween(computedDate, dataDate) ?? 0
          if (lagDays >= VALUATION_STALE_TRADING_DAYS) return
          collected[code] = snap
        } catch {
          // Single-stock valuation absence is disclosed in Block 9.
        }
      })
    )
    if (Object.keys(collected).length > 0) valuations = collected
  }

  // News feed
  let newsItems = null
  /** @type {string | null} */
  let newsCollectedDate = null
  /** @type {string | null} */
  let newsCollectedAt = null
  try {
    const feed = await readNewsFeed()
    if (feed && Array.isArray(feed.items)) {
      newsItems = feed.items
      newsCollectedDate = toTaipeiDateKey(feed.collectedAt)
      if (
        typeof feed.collectedAt === 'string' &&
        Number.isFinite(Date.parse(feed.collectedAt.trim()))
      ) {
        newsCollectedAt = feed.collectedAt.trim()
      }
    }
  } catch {
    logger.warn?.('[fixed-market-note-data] news feed read unavailable')
  }

  // Events (caller-supplied or daily-events snapshot)
  let resolvedEvents = []
  /** @type {Array<Record<string, any>>} */
  let sameDayCorporateActions = []
  /** @type {string | null | undefined} */
  let eventsGeneratedDate = null
  /** @type {'ok' | 'empty' | 'unavailable'} */
  let eventsStatus = 'empty'
  /** @type {{ failedSources: string[], officialMissing: boolean, conferencesChecked: boolean } | undefined} */
  let eventsCoverage = undefined
  const excludeTargetDate = kind === 'closing'
  if (Array.isArray(events)) {
    eventsGeneratedDate = undefined
    sameDayCorporateActions = extractSameDayCorporateActions(events, dataDate)
    resolvedEvents = filterUpcomingEvents(events, normalizedTargetDate, eventRangeDays, {
      excludeTargetDate,
    })
    eventsStatus = resolvedEvents.length > 0 ? 'ok' : 'empty'
  } else {
    try {
      const eventSnap = await readDailyEventsSnapshot()
      if (!eventSnap || !Array.isArray(eventSnap.events)) {
        eventsStatus = 'unavailable'
      } else {
        eventsGeneratedDate = toTaipeiDateKey(eventSnap.generatedAt)
        eventsCoverage = extractEventsCoverage(eventSnap.sourceStatus, eventSnap)
        sameDayCorporateActions = extractSameDayCorporateActions(eventSnap.events, dataDate)
        resolvedEvents = filterUpcomingEvents(
          eventSnap.events,
          normalizedTargetDate,
          eventRangeDays,
          { excludeTargetDate }
        )
        if (eventsCoverage.officialMissing) {
          resolvedEvents = mergeBuiltInCalendarEvents(
            resolvedEvents,
            normalizedTargetDate,
            eventRangeDays,
            { excludeTargetDate }
          )
        }
        eventsStatus = resolvedEvents.length > 0 ? 'ok' : 'empty'
      }
    } catch {
      eventsStatus = 'unavailable'
    }
  }

  return {
    ok: true,
    portfolioKey: meta.snapshotKey,
    complianceMode: meta.complianceMode,
    targetDate: normalizedTargetDate,
    expectedDataDate: closeSeedDate || normalizedTargetDate,
    dataDate,
    closeDate: dataDate,
    closeIsStale,
    holdings: holdingState.holdings,
    holdingsSource: holdingState.source,
    holdingsLastChangedDate: holdingState.lastChangedDate,
    holdingsLastChangedExact: holdingState.lastChangedExact,
    closePrices,
    chips,
    chipsDate,
    previousChips,
    previousChipsDate,
    valuations,
    newsItems,
    newsCollectedDate,
    newsCollectedAt,
    events: resolvedEvents,
    sameDayCorporateActions,
    eventsGeneratedDate,
    eventsStatus,
    eventsCoverage,
  }
}
