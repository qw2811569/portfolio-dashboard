// @ts-check
/**
 * FinMind day-cache primitive · Wave 6.1.
 *
 * Single-day file shape for daily-trading datasets, enabling range stitching:
 *   data/finmind-cache/day/{dataset}/{code}/{YYYY-MM-DD}.json
 *
 * Each per-day file stores either a single row (the FinMind row for that
 * stock-date). Writers never turn missing rows into null markers.
 * Legacy null markers do not prove absence. Readers independently resolve
 * closed days from the canonical calendar, without modifying existing files.
 *
 * On read, a request for a date range stitches the per-day files into an
 * assembled array. Coverage metadata reports how many of the expected days
 * we have on disk so callers can decide whether the cached slice is usable
 * or needs an upstream re-fetch.
 *
 * Scope: applies to `requestKind: 'days'` datasets with **one row per date**
 * (price, institutional, margin, valuation, shareholding). News is excluded
 * because TaiwanStockNews returns multiple rows per date — using the day-cache
 * for news would drop all but the last row. Quarterly / monthly / snapshot
 * datasets continue to use the legacy range-cache.
 */
import { mkdir, readFile, readdir, writeFile, stat, rename, rmdir, unlink } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { limitMarginDiagnostics } from '../../src/lib/dataAdapters/twseMarginAdapter.js'
import { isTradingDay } from '../../src/lib/market.js'
import { isMarketHoliday } from '../../src/lib/twse-holidays.js'
import { getFinMindDatasetConfig } from '../../src/lib/dataAdapters/finmindDatasetRegistry.js'

/** @typedef {{ ts: number, dataset: string, code: string, date: string, row: Record<string, unknown> | null, officialDiagnostics?: Array<Record<string, any>>, officialDiagnosticsTruncated?: boolean }} DayCacheEntry */

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const DAY_MS = 24 * 60 * 60 * 1000
const DEFAULT_DAY_TTL_MS = 30 * 24 * 60 * 60 * 1000
const DEFAULT_DAY_CACHE_PRUNE_RETAIN_DAYS = 35

function safe(value, fallback = 'na') {
  const cleaned =
    String(value || '')
      .trim()
      .replace(/[^0-9A-Za-z._-]/g, '_') || fallback
  // Reject pure dot segments ("." / "..") so a malicious or buggy caller
  // cannot navigate out of the cache directory via path.join.
  if (cleaned === '.' || cleaned === '..') return fallback
  return cleaned
}

/**
 * Strictly validate an ISO YYYY-MM-DD calendar date.
 * Rejects regex-matching but impossible dates such as `2026-02-30`.
 * @param {string} value
 * @returns {boolean}
 */
function isValidIsoDate(value) {
  if (!DAY_RE.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  if (Number.isNaN(date.getTime())) return false
  return date.toISOString().slice(0, 10) === value
}

/**
 * @param {string} baseDir
 * @param {string} dataset
 * @param {string} code
 * @returns {string}
 */
export function getDayCacheDir(baseDir, dataset, code) {
  return path.join(baseDir, 'day', safe(dataset), safe(code))
}

/**
 * @param {string} baseDir
 * @param {string} dataset
 * @param {string} code
 * @param {string} date
 * @returns {string}
 */
export function getDayCachePath(baseDir, dataset, code, date) {
  return path.join(getDayCacheDir(baseDir, dataset, code), `${safe(date)}.json`)
}

/**
 * Enumerate ISO-date strings between startDate and endDate inclusive.
 *
 * @param {string} startDate
 * @param {string} endDate
 * @returns {string[]}
 */
export function enumerateDays(startDate, endDate) {
  if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate)) return []
  const start = new Date(`${startDate}T00:00:00Z`)
  const end = new Date(`${endDate}T00:00:00Z`)
  if (start.getTime() > end.getTime()) return []
  const result = []
  const cursor = new Date(start)
  while (cursor.getTime() <= end.getTime()) {
    result.push(cursor.toISOString().slice(0, 10))
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return result
}

/**
 * Canonical weekends and explicitly listed holidays provide positive absence
 * for daily trading datasets. Unlisted weekday holidays remain unknown.
 * Shareholding may be published on settlement-only weekday holidays, so keep
 * those dates unknown until the dataset has explicit absence evidence.
 * @param {string} dataset
 * @param {string} date
 * @param {string} todayTpe
 */
function hasCalendarAbsence(dataset, date, todayTpe) {
  const config = getFinMindDatasetConfig(dataset)
  return Boolean(
    config?.cadence === 'daily-trading' &&
    config?.applicability?.tradingDayOnly === true &&
    isValidIsoDate(date) &&
    date < todayTpe &&
    !isTradingDay(date) &&
    (dataset !== 'shareholding' || !isMarketHoliday(date))
  )
}

/** @param {unknown} row @param {string} [field] */
function getRowDate(row, field = 'date') {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return ''
  const date = /** @type {Record<string, unknown>} */ (row)[field]
  return typeof date === 'string' && isValidIsoDate(date) ? date : ''
}

/**
 * Recheck legacy range/price cache coverage with the same daily absence authority.
 * Duplicate, malformed and out-of-range rows cannot fill a missing date.
 * @param {string} dataset
 * @param {Record<string, unknown>[]} rows
 * @param {{ startDate: string, endDate: string, now?: Date | number }} opts
 */
export function getDayCacheCoverage(dataset, rows, opts) {
  const days = enumerateDays(opts.startDate, opts.endDate)
  const todayTpe = formatTaipeiYmd(toValidDate(opts.now) || new Date())
  const byDate = new Map()
  for (const row of Array.isArray(rows) ? rows : []) {
    const date = getRowDate(row)
    if (date && date >= opts.startDate && date <= opts.endDate) byDate.set(date, row)
  }
  const missingDays = days.filter(
    (date) => !byDate.has(date) && !hasCalendarAbsence(dataset, date, todayTpe)
  )
  return {
    rows: [...byDate.values()],
    coverage: { has: days.length - missingDays.length, total: days.length },
    missingDays,
  }
}

/**
 * Read a single per-day cache entry. Returns null if missing, malformed, or
 * past the TTL.
 *
 * @param {string} baseDir
 * @param {string} dataset
 * @param {string} code
 * @param {string} date
 * @param {{ ttlMs?: number, now?: number | Date }} [opts]
 * @returns {Promise<DayCacheEntry | null>}
 */
export async function readDayCacheEntry(baseDir, dataset, code, date, opts = {}) {
  const ttlMs = Number.isFinite(opts.ttlMs) ? Number(opts.ttlMs) : DEFAULT_DAY_TTL_MS
  // R7 fix: accept Date instance OR number ms. Previously only number passed
  // `Number.isFinite` so passing a Date silently fell back to wall clock and
  // broke deterministic test injection. `toValidDate` coerces both shapes.
  const validNow = toValidDate(opts.now)
  const now = validNow ? validNow.getTime() : Date.now()
  try {
    const raw = await readFile(getDayCachePath(baseDir, dataset, code, date), 'utf8')
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    const ts = Number(parsed.ts)
    if (!Number.isFinite(ts)) return null
    if (now - ts > ttlMs) return null
    if (parsed.dataset !== dataset || parsed.code !== code || parsed.date !== date) return null
    const rowDateField = typeof parsed.rowDateField === 'string' ? parsed.rowDateField : 'date'
    const row = getRowDate(parsed.row, rowDateField) === date ? parsed.row : null
    return {
      ts,
      dataset: String(parsed.dataset || dataset),
      code: String(parsed.code || code),
      date: String(parsed.date || date),
      row,
      ...(dataset === 'margin'
        ? limitMarginDiagnostics(parsed.officialDiagnostics, parsed.officialDiagnosticsTruncated)
        : {}),
    }
  } catch (error) {
    return null
  }
}

/**
 * Read every day in [startDate, endDate], assembling rows into an array.
 * Returns null when zero days are on disk; the legacy range-cache should
 * be tried in that case. Otherwise returns a partial assembly with coverage
 * metadata so the caller can decide whether to use it or refresh upstream.
 *
 * @param {string} baseDir
 * @param {string} dataset
 * @param {string} code
 * @param {{ startDate: string, endDate: string, ttlMs?: number, now?: number | Date }} opts
 * @returns {Promise<{ rows: Record<string, unknown>[], coverage: { has: number, total: number }, missingDays: string[], oldestTs: number, newestTs: number, officialDiagnostics?: Array<Record<string, any>>, officialDiagnosticsTruncated?: boolean } | null>}
 */
export async function readDayCacheRange(baseDir, dataset, code, opts) {
  const days = enumerateDays(opts.startDate, opts.endDate)
  if (days.length === 0) return null
  // Legacy nulls never prove absence. Recheck closed days locally rather than
  // spending provider quota on each missing holiday file or old holiday marker.
  const nowDate = toValidDate(opts.now) || new Date()
  const todayTpe = formatTaipeiYmd(nowDate)
  const rows = []
  const diagnostics = new Map()
  let diagnosticsTruncated = false
  const missingDays = []
  let has = 0
  let oldestTs = Number.POSITIVE_INFINITY
  let newestTs = 0
  for (const day of days) {
    const entry = await readDayCacheEntry(baseDir, dataset, code, day, opts)
    if (!entry?.row) {
      if (hasCalendarAbsence(dataset, day, todayTpe)) {
        has += 1
      } else {
        missingDays.push(day)
      }
      continue
    }
    has += 1
    if (entry.ts < oldestTs) oldestTs = entry.ts
    if (entry.ts > newestTs) newestTs = entry.ts
    if (entry.row) rows.push(entry.row)
    diagnosticsTruncated ||= entry.officialDiagnosticsTruncated === true
    for (const diagnostic of entry.officialDiagnostics || []) {
      // Each record retains its original requestedDays and timestamp. A stitched
      // range must not relabel a historical probe as a new official attempt.
      diagnostics.set(JSON.stringify(diagnostic), diagnostic)
    }
  }
  if (has === 0 || rows.length === 0) return null
  return {
    rows,
    coverage: { has, total: days.length },
    missingDays,
    oldestTs: Number.isFinite(oldestTs) ? oldestTs : 0,
    newestTs,
    ...limitMarginDiagnostics([...diagnostics.values()], diagnosticsTruncated),
  }
}

/**
 * Split `rows` by their date field and write one per-day file per expected
 * day in [startDate, endDate]. Missing rows are never written as null, even
 * on closed days: readers resolve calendar absence locally. This also keeps
 * an older real row intact when a later range response omits that date.
 *
 * Today and future absence remains unknown too. `skippedFutureMarkers` is
 * retained for callers that use the original writer result shape.
 *
 * Wave 6.4a R8 (Codex 2026-05-18): when `opts.skipTodayRowWrite` is true
 * (caller signals we're inside the dataset's publish-uncertainty window),
 * even non-null rows for today are skipped. Prevents preliminary upstream
 * rows fetched mid-publish-window from later being trusted as "confirmed"
 * once we cross publishWindowTPE + grace.
 *
 * Per-file write or rename failures are collected in `failures[]` rather
 * than thrown — best-effort cache semantics — but surfaced to the caller
 * so persistent disk problems can be logged at the routing layer rather
 * than disappearing into the primitive.
 *
 * @param {string} baseDir
 * @param {string} dataset
 * @param {string} code
 * @param {{ startDate: string, endDate: string, rows: Record<string, unknown>[], rowDateField?: string, now?: Date, skipTodayRowWrite?: boolean, officialDiagnostics?: Array<Record<string, any>>, officialDiagnosticsTruncated?: boolean }} opts
 * @returns {Promise<{ written: number, emptyMarked: number, skippedFutureMarkers: number, skippedTodayRows: number, failures: Array<{ date: string, error: string }> }>}
 */
export async function writeDayCacheRange(baseDir, dataset, code, opts) {
  const { startDate, endDate, rows } = opts
  const rowDateField = opts.rowDateField || 'date'
  const days = enumerateDays(startDate, endDate)
  if (days.length === 0) {
    return {
      written: 0,
      emptyMarked: 0,
      skippedFutureMarkers: 0,
      skippedTodayRows: 0,
      failures: [],
    }
  }

  const byDate = new Map()
  for (const row of Array.isArray(rows) ? rows : []) {
    const dateRaw = getRowDate(row, rowDateField)
    if (!dateRaw) continue
    byDate.set(dateRaw, row)
  }

  // R4 edge audit: guard against `opts.now = new Date('bad')` (RangeError in
  // Intl.DateTimeFormat) or `opts.now = NaN` / string. Falls back to Date.now.
  const todayTaipei = formatTaipeiYmd(toValidDate(opts.now) || new Date())

  const dir = getDayCacheDir(baseDir, dataset, code)
  await mkdir(dir, { recursive: true })

  const diagnosticMetadata =
    dataset === 'margin'
      ? limitMarginDiagnostics(opts.officialDiagnostics, opts.officialDiagnosticsTruncated)
      : {}
  const skipTodayRowWrite = Boolean(opts.skipTodayRowWrite)
  const now = Date.now()
  let written = 0
  const emptyMarked = 0
  let skippedFutureMarkers = 0
  let skippedTodayRows = 0
  const failures = []
  for (const day of days) {
    const row = byDate.get(day) || null
    if (row === null) {
      if (day >= todayTaipei) skippedFutureMarkers += 1
      continue
    }
    // R8 P1 fix: when caller signals publish-uncertainty for today, skip
    // writing real rows for today too. Preliminary upstream rows fetched
    // during publish-uncertainty would otherwise be cached, then trusted
    // as "confirmed" once we cross publishWindowTPE + grace.
    if (row !== null && day === todayTaipei && skipTodayRowWrite) {
      skippedTodayRows += 1
      continue
    }
    const payload = JSON.stringify({
      ts: now,
      dataset,
      code,
      date: day,
      row,
      ...diagnosticMetadata,
      ...(rowDateField !== 'date' ? { rowDateField } : {}),
    })
    const finalPath = path.join(dir, `${safe(day)}.json`)
    // Overlapping ranges in one process can share the same millisecond.
    const tempPath = `${finalPath}.${process.pid}.${now}.${randomUUID()}.tmp`
    try {
      // Atomic write via temp + rename: a concurrent reader never sees a
      // partially-written JSON file. POSIX rename is atomic at the VFS
      // layer; readers either see the previous content or the new content.
      await writeFile(tempPath, payload, 'utf8')
      await rename(tempPath, finalPath)
      written += 1
    } catch (err) {
      failures.push({ date: day, error: String(err?.message || err || '') })
      // Best-effort cleanup of the leftover temp file.
      try {
        const { unlink } = await import('node:fs/promises')
        await unlink(tempPath).catch(() => {})
      } catch {
        /* ignore */
      }
    }
  }
  return { written, emptyMarked, skippedFutureMarkers, skippedTodayRows, failures }
}

/**
 * Coerce an opt-supplied `now` (Date | number ms | undefined | invalid) to a
 * valid Date. Returns null when nothing valid is given so the caller can
 * fall back to `new Date()`. Used by both reader and writer empty-marker
 * guards to keep "today" deterministic during tests.
 *
 * @param {unknown} value
 * @returns {Date | null}
 */
function toValidDate(value) {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value : null
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value)
  }
  return null
}

/**
 * Asia/Taipei weekday check (Mon-Fri). No holiday calendar — holidays are
 * treated as weekdays here; that's intentionally conservative because the
 * cost is one extra upstream fetch (correct safety, slight quota hit).
 *
 * @param {Date} when
 * @returns {boolean}
 */
function isTpeWeekday(when) {
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Taipei',
    weekday: 'short',
  }).format(when)
  return !['Sat', 'Sun'].includes(weekday)
}

/**
 * Asia/Taipei YYYY-MM-DD for a given Date. Used by writeDayCacheRange's
 * R3 empty-marker guard to compute "today in TPE" deterministically.
 *
 * @param {Date} when
 * @returns {string} YYYY-MM-DD in Asia/Taipei
 */
function formatTaipeiYmd(when) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  const parts = fmt.formatToParts(when)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

/**
 * List the dates a (dataset, code) pair has on disk. Used by ops tooling
 * and the warmer to compute "what's the next day to fetch".
 *
 * @param {string} baseDir
 * @param {string} dataset
 * @param {string} code
 * @returns {Promise<string[]>}
 */
export async function listCachedDays(baseDir, dataset, code) {
  try {
    const entries = await readdir(getDayCacheDir(baseDir, dataset, code))
    return entries
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.replace(/\.json$/, ''))
      .filter((day) => DAY_RE.test(day))
      .sort()
  } catch {
    return []
  }
}

/**
 * @param {string} baseDir
 * @param {string} dataset
 * @param {string} code
 * @returns {Promise<{ exists: boolean, fileCount: number, totalBytes: number } | null>}
 */
export async function getDayCacheStats(baseDir, dataset, code) {
  try {
    const dir = getDayCacheDir(baseDir, dataset, code)
    const entries = await readdir(dir)
    let totalBytes = 0
    let fileCount = 0
    for (const entry of entries) {
      if (!entry.endsWith('.json')) continue
      try {
        const meta = await stat(path.join(dir, entry))
        if (meta.isFile()) {
          fileCount += 1
          totalBytes += meta.size
        }
      } catch {
        /* skip */
      }
    }
    return { exists: true, fileCount, totalBytes }
  } catch {
    return null
  }
}

function toUtcDateKey(value) {
  return value.toISOString().slice(0, 10)
}

function normalizeRetainDays(value) {
  return Number.isFinite(Number(value)) && Number(value) >= 0
    ? Number(value)
    : DEFAULT_DAY_CACHE_PRUNE_RETAIN_DAYS
}

async function listDayCacheEntries(baseDir, { dataset } = {}) {
  const dayRoot = path.join(baseDir, 'day')
  const datasetFilter = String(dataset || '').trim() ? safe(dataset) : ''
  let datasets = []
  if (datasetFilter) {
    datasets = [{ name: datasetFilter, path: path.join(dayRoot, datasetFilter) }]
  } else {
    try {
      datasets = (await readdir(dayRoot, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => ({
          name: entry.name,
          path: path.join(dayRoot, entry.name),
        }))
    } catch (error) {
      if (error?.code === 'ENOENT') return []
      throw error
    }
  }
  const result = []
  for (const datasetEntry of datasets) {
    let codes = []
    try {
      codes = await readdir(datasetEntry.path, { withFileTypes: true })
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      continue
    }
    for (const codeEntry of codes) {
      if (!codeEntry.isDirectory()) continue
      const codeDir = path.join(datasetEntry.path, codeEntry.name)
      let files = []
      try {
        files = await readdir(codeDir, { withFileTypes: true })
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
        continue
      }
      for (const fileEntry of files) {
        if (!fileEntry.isFile()) continue
        const match = fileEntry.name.match(/^(.+)\.json$/u)
        if (!match) continue
        const filePath = path.join(codeDir, fileEntry.name)
        let size = 0
        try {
          const meta = await stat(filePath)
          size = meta.isFile() ? meta.size : 0
        } catch {
          size = 0
        }
        result.push({
          dataset: datasetEntry.name,
          code: codeEntry.name,
          date: match[1],
          file: fileEntry.name,
          filePath,
          key: `day/${datasetEntry.name}/${codeEntry.name}/${fileEntry.name}`,
          codeDir,
          size,
        })
      }
    }
  }
  return result
}

function normalizeDayCachePruneItem(item) {
  const filePath = String(item?.filePath || item?.path || '')
  const key = String(item?.key || filePath || '')
  const basename = String(item?.file || (filePath ? path.basename(filePath) : path.basename(key)))
  const date = String(item?.date || basename.replace(/\.json$/u, ''))
  const codeDir = String(item?.codeDir || (filePath ? path.dirname(filePath) : ''))
  return {
    filePath,
    key,
    basename,
    date,
    codeDir,
    size: Number.isFinite(item?.size) ? Number(item.size) : 0,
  }
}

/**
 * Prune per-day FinMind cache files older than the retain window.
 *
 * Uses the filename date, not mtime or payload ts, so behavior is deterministic
 * and aligned with the day-cache range reader. Best-effort: failed unlinks are
 * collected and returned, never thrown into the caller.
 *
 * @param {string} baseDir
 * @param {{
 *   retainDays?: number,
 *   now?: Date,
 *   dataset?: string,
 *   list?: () => Promise<Array<Record<string, any>>>,
 *   remove?: (item: Record<string, any>) => Promise<unknown>,
 * }} [options]
 * @returns {Promise<{ deleted: string[], bytesFreed: number, failures: Array<{ file: string, error: string }>, dirsRemoved: number }>}
 */
export async function pruneOldDayCache(baseDir, options = {}) {
  const now = toValidDate(options.now) || new Date()
  const retainDays = normalizeRetainDays(options.retainDays)
  const cutoffDate = toUtcDateKey(new Date(now.getTime() - retainDays * DAY_MS))
  const list = options.list || (() => listDayCacheEntries(baseDir, { dataset: options.dataset }))
  const remove = options.remove || ((item) => unlink(String(item?.filePath || '')))
  const usingDefaultRemove = !options.remove
  /** @type {string[]} */
  const deleted = []
  /** @type {Array<{ file: string, error: string }>} */
  const failures = []
  const codeDirs = new Set()
  let bytesFreed = 0
  let dirsRemoved = 0
  let entries = []

  try {
    entries = await list()
  } catch (error) {
    failures.push({ file: path.join(baseDir, 'day'), error: String(error?.message || error || '') })
    return { deleted, bytesFreed, failures, dirsRemoved }
  }

  for (const rawItem of Array.isArray(entries) ? entries : []) {
    const item = normalizeDayCachePruneItem(rawItem)
    if (!item.basename.endsWith('.json')) continue
    if (!DAY_RE.test(item.date) || !isValidIsoDate(item.date)) continue
    if (item.date >= cutoffDate) continue
    try {
      await remove(rawItem)
      deleted.push(item.key || item.filePath)
      bytesFreed += item.size
      if (usingDefaultRemove && item.codeDir) codeDirs.add(item.codeDir)
    } catch (error) {
      failures.push({
        file: item.key || item.filePath || item.basename,
        error: String(error?.message || error || ''),
      })
    }
  }

  if (usingDefaultRemove) {
    for (const dir of codeDirs) {
      try {
        await rmdir(dir)
        dirsRemoved += 1
      } catch (error) {
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST', 'EBUSY'].includes(String(error?.code || ''))) {
          failures.push({ file: dir, error: String(error?.message || error || '') })
        }
      }
    }
  }

  return { deleted, bytesFreed, failures, dirsRemoved }
}

export const FINMIND_DAY_CACHE_INTERNAL = Object.freeze({
  DEFAULT_DAY_TTL_MS,
  DEFAULT_DAY_CACHE_PRUNE_RETAIN_DAYS,
  DAY_RE,
  safe,
  isValidIsoDate,
})
