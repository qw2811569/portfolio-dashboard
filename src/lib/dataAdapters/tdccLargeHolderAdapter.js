// @ts-check

import {
  readTdccLargeHolderCache,
  readTdccLargeHolderCacheWithMeta,
  writeTdccLargeHolderCache,
} from '../../../api/_lib/tdcc-cache-store.js'
import { resolveDegradedFreshness } from '../freshness.js'
import { toNullableNumber } from '../numericUtils.js'

export const TDCC_URL = 'https://opendata.tdcc.com.tw/getOD.ashx?id=1-5'
export const TDCC_FINMIND_TOLERANCE_PCT = 2

const BOM = '\ufeff'
const CACHE_SCHEMA_VERSION = 1
const DEFAULT_RETAIN_SNAPSHOTS = 8
const TDCC_CACHE_TTL_MS = 24 * 60 * 60 * 1000
export const TDCC_LIVE_FETCH_RATE_LIMIT_MS = 10 * 60 * 1000
export const TDCC_DEFAULT_LIVE_FETCH_BUDGET_CAP = 50
export const TDCC_CACHE_META_PROP = '__tdccCacheMeta'

// KNOWN LIMITATION (Phase 2c · cross-process fan-out): the live-fetch rate-limit
// (`lastLiveFetchStartedAtMs`) and request budget (`processLiveFetchBudget`) are
// per-process module state. Under N serverless/PM2 worker processes each holds its
// own counters, so the worst-case live-TDCC-scrape rate is N × (1 / 10min) and the
// worst-case budget is N × cap. This bounds blast radius per process (no unbounded
// retry storm inside any one worker) but does NOT enforce a global cap. Operators on
// fan-out fleets should lower `TDCC_LIVE_FETCH_BUDGET_CAP`. A shared-store / global
// rate-limit is deferred to Phase 3 (circuit-breaker). Tested boundary: a fresh
// process (resetTdccLiveFetchGuardsForTest) starts with a fresh allowance.
/** @type {Promise<any[] | null> | null} */
let snapshotInFlight = null
/** @type {number | null} */
let lastLiveFetchStartedAtMs = null
const processLiveFetchBudget = { used: 0 }

function stripBom(value) {
  const text = String(value || '')
  return text.startsWith(BOM) ? text.slice(1) : text
}

function parseCsvLine(line) {
  const cells = []
  let cell = ''
  let inQuotes = false

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cell += '"'
        i += 1
      } else {
        inQuotes = !inQuotes
      }
      continue
    }
    if (ch === ',' && !inQuotes) {
      cells.push(cell)
      cell = ''
      continue
    }
    cell += ch
  }
  cells.push(cell)
  return cells
}

function normalizeHeader(value) {
  return stripBom(value).normalize('NFKC').trim().replace(/\s+/g, '').replace(/%$/u, '')
}

function resolveHeaderIndex(headers, aliases, label) {
  const normalizedAliases = aliases.map(normalizeHeader)
  const index = headers.findIndex((header) => normalizedAliases.includes(header))
  if (index === -1) {
    throw new Error(`[tdcc-large-holder] missing CSV header: ${label}`)
  }
  return index
}

function numberOrNull(value) {
  const text = String(value ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/,/g, '')
    .replace(/%$/u, '')
  if (!text) return null
  return toNullableNumber(text)
}

function normalizeAsOf(value) {
  const text = String(value || '').trim()
  const iso = /^\d{8}$/.test(text)
    ? `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`
    : text
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null
  const parsed = new Date(`${iso}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return null
  return parsed.toISOString().slice(0, 10) === iso ? iso : null
}

function normalizeStockId(value) {
  return String(value || '')
    .normalize('NFKC')
    .trim()
}

function roundPct(value) {
  return Number(Number(value).toFixed(4))
}

function latestSnapshotFromCache(cache) {
  const snapshots = Array.isArray(cache?.snapshots) ? cache.snapshots : []
  const sorted = snapshots
    .filter((snapshot) => Array.isArray(snapshot?.rows) && snapshot.rows.length > 0)
    .sort((left, right) => String(left.asOf || '').localeCompare(String(right.asOf || '')))
  return sorted[sorted.length - 1] || null
}

function normalizeCachePayload(cache) {
  if (!cache || typeof cache !== 'object' || Array.isArray(cache)) {
    return {
      schemaVersion: CACHE_SCHEMA_VERSION,
      updatedAt: null,
      fetchedAt: null,
      lastFetchWeekIso: null,
      snapshots: [],
    }
  }

  return {
    schemaVersion: CACHE_SCHEMA_VERSION,
    updatedAt: cache.updatedAt || null,
    fetchedAt: cache.fetchedAt || cache.updatedAt || null,
    lastFetchWeekIso: cache.lastFetchWeekIso || cache.weekIso || null,
    snapshots: Array.isArray(cache.snapshots) ? cache.snapshots : [],
  }
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object || {}, key)
}

function isReadWithMetaResult(result) {
  return (
    result &&
    typeof result === 'object' &&
    !Array.isArray(result) &&
    hasOwn(result, 'payload') &&
    hasOwn(result, 'meta')
  )
}

function normalizeReadMeta(meta, payload) {
  const source =
    typeof meta?.source === 'string' && meta.source
      ? meta.source
      : payload == null
        ? 'miss'
        : 'local'
  return {
    source,
    degraded: Boolean(meta?.degraded),
    degradedReason: meta?.degradedReason ?? null,
    asOf: meta?.asOf ?? null,
    cacheUpdatedAt: meta?.cacheUpdatedAt ?? null,
    remoteGeneration: meta?.remoteGeneration ?? null,
    writable: meta?.writable !== false,
  }
}

function createReadState(payload, meta) {
  const normalizedMeta = normalizeReadMeta(meta, payload)
  return {
    payload,
    cache: normalizeCachePayload(payload),
    meta: normalizedMeta,
    status: normalizedMeta.degraded ? 'degraded' : payload == null ? 'clean-miss' : 'hit',
    readError: null,
  }
}

async function safeReadCache({ readCache, readCacheWithMeta, readOptions }, logger) {
  try {
    if (readCacheWithMeta) {
      const result = await readCacheWithMeta(readOptions)
      if (isReadWithMetaResult(result)) return createReadState(result.payload, result.meta)
      return createReadState(result, { source: result == null ? 'miss' : 'local' })
    }

    const payload = await readCache(readOptions)
    return createReadState(payload, { source: payload == null ? 'miss' : 'local' })
  } catch (error) {
    logger?.warn?.('[tdcc-large-holder] cache read failed', error?.message || error)
    return {
      payload: null,
      cache: normalizeCachePayload(null),
      meta: {
        source: 'read-error',
        degraded: true,
        degradedReason: error?.code || error?.name || 'read-error',
        asOf: null,
        cacheUpdatedAt: null,
        remoteGeneration: null,
        writable: false,
      },
      status: 'read-error',
      readError: error,
    }
  }
}

function countUniqueSecurities(rows) {
  const securities = new Set(
    (Array.isArray(rows) ? rows : []).map((row) => row.stockId).filter(Boolean)
  )
  return securities.size
}

function maxAsOf(rows) {
  const dates = (Array.isArray(rows) ? rows : [])
    .map((row) => row?.asOf)
    .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')))
    .sort()
  return dates[dates.length - 1] || null
}

function timestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const parsed = Date.parse(String(value || ''))
  return Number.isFinite(parsed) ? parsed : null
}

function resolveSnapshotFreshness(readState, latest, now) {
  const payload = latest?.asOf
    ? {
        asOf: latest.asOf,
        generatedAt: latest.fetchedAt || latest.asOf,
      }
    : null
  const sidecarUpdatedAt =
    readState?.meta?.cacheUpdatedAt ||
    latest?.fetchedAt ||
    readState?.cache?.fetchedAt ||
    readState?.cache?.updatedAt ||
    null

  return resolveDegradedFreshness({
    payload,
    sidecar: sidecarUpdatedAt ? { updatedAt: sidecarUpdatedAt } : null,
    storeType: 'weekly',
    now,
  })
}

function buildRowsMeta(readState, freshness, overrides = {}) {
  return {
    source: readState?.meta?.source || null,
    degraded: Boolean(readState?.meta?.degraded || overrides.degraded),
    degradedReason: overrides.degradedReason ?? readState?.meta?.degradedReason ?? null,
    cacheUpdatedAt: readState?.meta?.cacheUpdatedAt ?? null,
    remoteGeneration: readState?.meta?.remoteGeneration ?? null,
    freshness: freshness || null,
  }
}

function attachRowsMeta(rows, meta) {
  if (!Array.isArray(rows) || !meta) return rows
  try {
    Object.defineProperty(rows, TDCC_CACHE_META_PROP, {
      value: meta,
      enumerable: false,
      configurable: true,
      writable: true,
    })
  } catch {
    /* best-effort metadata annotation */
  }
  return rows
}

export function getTdccRowsCacheMeta(rows) {
  return Array.isArray(rows) ? rows[TDCC_CACHE_META_PROP] || null : null
}

function resolveLastGoodRows(readState, latest, now, { degradedReason = null } = {}) {
  if (!Array.isArray(latest?.rows) || latest.rows.length === 0) return null
  const freshness = resolveSnapshotFreshness(readState, latest, now)
  if (freshness.action !== 'serve') return null
  return attachRowsMeta(
    latest.rows,
    buildRowsMeta(readState, freshness, {
      degraded: Boolean(degradedReason) || Boolean(readState?.meta?.degraded),
      degradedReason,
    })
  )
}

function resolveDefaultLiveFetchBudgetLimit() {
  const fromEnv = Number(process.env.TDCC_LIVE_FETCH_BUDGET_CAP)
  if (Number.isFinite(fromEnv) && fromEnv >= 0) return Math.floor(fromEnv)
  return TDCC_DEFAULT_LIVE_FETCH_BUDGET_CAP
}

export function createTdccLiveFetchBudget(limit = TDCC_DEFAULT_LIVE_FETCH_BUDGET_CAP) {
  return {
    limit,
    used: 0,
  }
}

function normalizeLiveFetchBudget(liveFetchBudget) {
  return liveFetchBudget && typeof liveFetchBudget === 'object'
    ? liveFetchBudget
    : processLiveFetchBudget
}

function resolveBudgetLimit(budget) {
  const raw = Number(budget?.limit ?? budget?.cap ?? resolveDefaultLiveFetchBudgetLimit())
  if (!Number.isFinite(raw) || raw < 0) return TDCC_DEFAULT_LIVE_FETCH_BUDGET_CAP
  return Math.floor(raw)
}

function resolveBudgetUsed(budget) {
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const raw = Number(budget?.used ?? budget?.count ?? 0)
  return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 0
}

function setBudgetUsed(budget, used) {
  budget.used = used
  if (hasOwn(budget, 'count')) budget.count = used
}

function emitCounter(logger, name, fields = {}) {
  if (typeof logger?.metric === 'function') {
    logger.metric(name, 1, fields)
    return
  }
  logger?.info?.(`[tdcc-large-holder] ${name}`, {
    counter: name,
    value: 1,
    ...fields,
  })
}

function reserveLiveFetch({ now, liveFetchBudget, logger, readState }) {
  const nowMs = timestampMs(now) ?? Date.now()
  if (
    lastLiveFetchStartedAtMs != null &&
    nowMs >= lastLiveFetchStartedAtMs &&
    nowMs - lastLiveFetchStartedAtMs < TDCC_LIVE_FETCH_RATE_LIMIT_MS
  ) {
    const retryAfterMs = TDCC_LIVE_FETCH_RATE_LIMIT_MS - (nowMs - lastLiveFetchStartedAtMs)
    logger?.warn?.('[tdcc-large-holder] live fetch rate-limited', {
      retryAfterMs,
      readStatus: readState?.status || null,
    })
    return { ok: false, reason: 'rate-limited' }
  }

  const budget = normalizeLiveFetchBudget(liveFetchBudget)
  const limit = resolveBudgetLimit(budget)
  const used = resolveBudgetUsed(budget)
  if (used >= limit) {
    logger?.warn?.('[tdcc-large-holder] live fetch budget exhausted', {
      limit,
      used,
      readStatus: readState?.status || null,
    })
    return { ok: false, reason: 'budget-exhausted' }
  }

  setBudgetUsed(budget, used + 1)
  lastLiveFetchStartedAtMs = nowMs
  return { ok: true, reason: null }
}

export function resetTdccLiveFetchGuardsForTest() {
  snapshotInFlight = null
  lastLiveFetchStartedAtMs = null
  processLiveFetchBudget.used = 0
  if (hasOwn(processLiveFetchBudget, 'count')) processLiveFetchBudget.count = 0
}

function freshCacheRows(cached, latest, now) {
  if (!latest?.rows) return null
  const fetchedAtMs = timestampMs(latest.fetchedAt || cached.fetchedAt || cached.updatedAt)
  if (fetchedAtMs == null) return null
  const nowMs = new Date(now).getTime()
  if (!Number.isFinite(nowMs)) return null
  const ageMs = Math.max(0, nowMs - fetchedAtMs)
  return ageMs < TDCC_CACHE_TTL_MS ? latest.rows : null
}

function upsertSnapshot(cache, rows, { fetchWeekIso, fetchedAt, retainSnapshots }) {
  const normalized = normalizeCachePayload(cache)
  const asOf = maxAsOf(rows)
  const snapshotWeekIso = asOf ? currentWeekIso(new Date(`${asOf}T00:00:00Z`)) : fetchWeekIso
  const nextSnapshot = {
    weekIso: snapshotWeekIso,
    asOf,
    fetchedAt,
    rowCount: rows.length,
    securityCount: countUniqueSecurities(rows),
    rows,
  }
  const snapshotsByAsOf = new Map()
  for (const snapshot of normalized.snapshots) {
    if (!snapshot?.asOf) continue
    snapshotsByAsOf.set(String(snapshot.asOf), snapshot)
  }
  snapshotsByAsOf.set(String(asOf || fetchWeekIso), nextSnapshot)
  const snapshots = [...snapshotsByAsOf.values()]
    .sort((left, right) => String(left.asOf || '').localeCompare(String(right.asOf || '')))
    .slice(-retainSnapshots)

  return {
    schemaVersion: CACHE_SCHEMA_VERSION,
    updatedAt: fetchedAt,
    fetchedAt,
    lastFetchWeekIso: fetchWeekIso,
    snapshots,
  }
}

/**
 * Parse TDCC OpenData 1-5 CSV rows.
 *
 * @param {string} csv
 * @returns {Array<{ asOf:string, stockId:string, level:number, people:number, shares:number, pctOfDeposit:number }>}
 */
export function parseTdccCsv(csv) {
  const text = stripBom(csv).replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const lines = text.split('\n').filter((line) => line.trim())
  if (lines.length === 0) return []

  const headers = parseCsvLine(lines[0]).map(normalizeHeader)
  const index = {
    asOf: resolveHeaderIndex(headers, ['資料日期'], '資料日期'),
    stockId: resolveHeaderIndex(headers, ['證券代號'], '證券代號'),
    level: resolveHeaderIndex(headers, ['持股分級'], '持股分級'),
    people: resolveHeaderIndex(headers, ['人數'], '人數'),
    shares: resolveHeaderIndex(headers, ['股數'], '股數'),
    pct: resolveHeaderIndex(
      headers,
      ['占集保庫存數比例', '佔集保庫存數比例', '占集保庫存數比例%', '佔集保庫存數比例%'],
      '占集保庫存數比例%'
    ),
  }

  const rows = []
  for (let i = 1; i < lines.length; i += 1) {
    const cols = parseCsvLine(lines[i])
    const asOf = normalizeAsOf(cols[index.asOf])
    const stockId = normalizeStockId(cols[index.stockId])
    const level = numberOrNull(cols[index.level])
    const people = numberOrNull(cols[index.people])
    const shares = numberOrNull(cols[index.shares])
    const pctOfDeposit = numberOrNull(cols[index.pct])
    if (
      !asOf ||
      !stockId ||
      !Number.isInteger(level) ||
      people == null ||
      shares == null ||
      pctOfDeposit == null
    ) {
      continue
    }
    rows.push({
      asOf,
      stockId,
      level,
      people,
      shares,
      pctOfDeposit,
    })
  }
  return rows
}

export async function fetchTdccSnapshot({ fetchImpl = fetch } = {}) {
  const res = await fetchImpl(TDCC_URL)
  if (!res?.ok) throw new Error(`TDCC fetch failed: ${res?.status || 'unknown'}`)
  return parseTdccCsv(await res.text())
}

export function aggregateByStock(rows) {
  const byStock = new Map()
  for (const row of Array.isArray(rows) ? rows : []) {
    if (Number.isInteger(row.level) && (row.level < 1 || row.level > 17)) {
      console.warn(
        `[tdcc-large-holder] unknown TDCC level ${row.level} for ${row.stockId}/${row.asOf}`
      )
    }
    if (row.level === 16 || row.level === 17) continue
    const key = `${row.stockId}-${row.asOf}`
    const acc = byStock.get(key) || {
      asOf: row.asOf,
      stockId: row.stockId,
      largeHolderPct: 0,
      levelBreakdown: [],
    }
    acc.levelBreakdown.push({
      level: row.level,
      people: row.people,
      shares: row.shares,
      pct: row.pctOfDeposit,
    })
    if (row.level === 15) acc.largeHolderPct += row.pctOfDeposit
    byStock.set(key, acc)
  }

  return [...byStock.values()].map((item) => ({
    ...item,
    largeHolderPct: roundPct(item.largeHolderPct),
    levelBreakdown: item.levelBreakdown.sort((left, right) => left.level - right.level),
  }))
}

export function toFinMindHoldingRows(stocks) {
  return (Array.isArray(stocks) ? stocks : [])
    .flatMap((stock) =>
      (Array.isArray(stock?.levelBreakdown) ? stock.levelBreakdown : []).map((level) => ({
        date: stock.asOf,
        stock_id: stock.stockId,
        HoldingSharesLevel: level.level,
        people: level.people,
        percent: level.pct,
        largeHolderPct: stock.largeHolderPct,
        unit: level.shares,
        source: 'tdcc',
      }))
    )
    .sort((left, right) => {
      const dateOrder = String(left.date || '').localeCompare(String(right.date || ''))
      return dateOrder || Number(left.HoldingSharesLevel) - Number(right.HoldingSharesLevel)
    })
}

export function currentWeekIso(now = new Date()) {
  const taipeiDate = new Date(new Date(now).getTime() + 8 * 60 * 60 * 1000)
  const target = new Date(
    Date.UTC(taipeiDate.getUTCFullYear(), taipeiDate.getUTCMonth(), taipeiDate.getUTCDate())
  )
  const day = target.getUTCDay() || 7
  target.setUTCDate(target.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1))
  const week = Math.ceil(((target.getTime() - yearStart.getTime()) / 86400000 + 1) / 7)
  return `${target.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

export async function getTdccSnapshotCached(options = {}) {
  const hasCustomReadCache = hasOwn(options, 'readCache')
  const {
    now = new Date(),
    readCache = readTdccLargeHolderCache,
    readCacheWithMeta = hasCustomReadCache ? null : readTdccLargeHolderCacheWithMeta,
    writeCache = writeTdccLargeHolderCache,
    fetchSnapshot = fetchTdccSnapshot,
    retainSnapshots = DEFAULT_RETAIN_SNAPSHOTS,
    logger = console,
    liveFetchBudget = null,
  } = options
  const fetchWeekIso = currentWeekIso(now)
  const cacheOptions = { ...options, logger }
  const readState = await safeReadCache(
    { readCache, readCacheWithMeta, readOptions: cacheOptions },
    logger
  )
  const cached = readState.cache
  const latest = latestSnapshotFromCache(cached)

  if (readState.status === 'degraded') {
    const degradedRows = resolveLastGoodRows(readState, latest, now)
    if (degradedRows) {
      logger?.warn?.('[tdcc-large-holder] serving degraded cache', {
        reason: readState.meta.degradedReason,
        freshness: getTdccRowsCacheMeta(degradedRows)?.freshness || null,
      })
      return degradedRows
    }
    if (!latest) return null
  }

  if (readState.status === 'read-error') return null

  const cachedRows = freshCacheRows(cached, latest, now)
  if (cachedRows) return attachRowsMeta(cachedRows, buildRowsMeta(readState, null))

  if (snapshotInFlight) return snapshotInFlight

  const guard = reserveLiveFetch({ now, liveFetchBudget, logger, readState })
  if (!guard.ok) {
    if (guard.reason === 'rate-limited') {
      return resolveLastGoodRows(readState, latest, now, { degradedReason: 'rate-limited' })
    }
    return null
  }

  snapshotInFlight = Promise.resolve()
    .then(async () => {
      try {
        emitCounter(logger, 'tdcc_live_fetch_count', {
          readStatus: readState.status,
          degraded: readState.meta.degraded,
          degradedReason: readState.meta.degradedReason,
        })
        const rows = await fetchSnapshot()
        const fetchedAt = new Date(now).toISOString()
        const nextCache = upsertSnapshot(cached, rows, {
          fetchWeekIso,
          fetchedAt,
          retainSnapshots,
        })
        await writeCache(nextCache, cacheOptions).catch((error) => {
          logger?.warn?.('[tdcc-large-holder] cache write failed', error?.message || error)
        })
        return attachRowsMeta(rows, buildRowsMeta(readState, null))
      } catch (error) {
        logger?.warn?.('[tdcc-large-holder] fetch failed', error?.message || error)
        emitCounter(logger, 'tdcc_live_fetch_error_count', {
          readStatus: readState.status,
          degraded: readState.meta.degraded,
          degradedReason: readState.meta.degradedReason,
        })
        return resolveLastGoodRows(readState, latest, now, { degradedReason: 'live-fetch-failed' })
      }
    })
    .finally(() => {
      snapshotInFlight = null
    })

  return snapshotInFlight
}

export async function getTdccHoldingRowsForStock(stockId, options = {}) {
  const code = normalizeStockId(stockId)
  if (!code) return null

  const hasCustomReadCache = hasOwn(options, 'readCache')
  const readCache = options.readCache || readTdccLargeHolderCache
  const readCacheWithMeta =
    options.readCacheWithMeta || (hasCustomReadCache ? null : readTdccLargeHolderCacheWithMeta)
  const latestRows = await getTdccSnapshotCached({ ...options, readCache, readCacheWithMeta })
  if (!latestRows) return null

  const logger = options.logger || console
  const cacheOptions = { ...options, logger }
  const readState = await safeReadCache(
    { readCache, readCacheWithMeta, readOptions: cacheOptions },
    logger
  )
  const cache = readState.cache
  const snapshots = cache.snapshots.length
    ? cache.snapshots
    : [
        {
          asOf: maxAsOf(latestRows),
          rows: latestRows,
        },
      ]

  const stockAggregates = []
  for (const snapshot of snapshots) {
    const stockRows = (Array.isArray(snapshot?.rows) ? snapshot.rows : []).filter(
      (row) => normalizeStockId(row?.stockId) === code
    )
    stockAggregates.push(...aggregateByStock(stockRows))
  }
  return toFinMindHoldingRows(stockAggregates)
}

function finitePercent(value) {
  return toNullableNumber(value)
}

function sameIsoWeek(leftDate, rightDate) {
  return (
    currentWeekIso(new Date(`${leftDate}T00:00:00+08:00`)) ===
    currentWeekIso(new Date(`${rightDate}T00:00:00+08:00`))
  )
}

export function compareLargeHolderMetas(
  finmindMeta,
  tdccMeta,
  { tolerancePct = TDCC_FINMIND_TOLERANCE_PCT } = {}
) {
  const finmindDate = normalizeAsOf(finmindMeta?.latest_as_of)
  const tdccDate = normalizeAsOf(tdccMeta?.latest_as_of)
  if (!finmindDate || !tdccDate || !sameIsoWeek(finmindDate, tdccDate)) {
    return {
      comparable: false,
      sourceConflict: false,
      diffPct: null,
      reason: 'date_mismatch',
      finmindDate,
      tdccDate,
    }
  }

  const finmind = finitePercent(finmindMeta?.latest_pct)
  const tdcc = finitePercent(tdccMeta?.latest_pct)
  if (finmind == null || tdcc == null) {
    return {
      comparable: false,
      sourceConflict: false,
      diffPct: null,
      reason: 'latest_pct unavailable',
    }
  }

  const diffPct = roundPct(Math.abs(finmind - tdcc))
  return {
    comparable: true,
    sourceConflict: diffPct > tolerancePct,
    diffPct,
    reason: `finmind=${finmind} tdcc=${tdcc} diff=${diffPct}`,
  }
}
