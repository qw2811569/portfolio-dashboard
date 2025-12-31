// @ts-check
import {
  chipsCoreApplicable,
  chipsCoreFiniteQuality,
  countChipsCoreSelection,
  selectChipsCoreWinner,
} from '../src/lib/chipsCoreWinner.js'
import { failedChipSource } from '../src/lib/chipsSourceResult.js'
import { resolveChipsFiniteBigAsOf as resolveBigAsOf } from '../src/lib/chipsBigAsOf.js'
/**
 * /api/chips-overview · server-side aggregation for the chips (籌碼) page.
 *
 * Spec: docs/design-handoff/2026-06-09設計交接檔/project/v2/CHIPS-PAGE-SPEC.md
 *
 * Per-stock chip records come from the shared builder (`api/_lib/chips/
 * build-record.js`) so this endpoint and the daily `collect-chips` cron produce
 * identical records. Reads are CACHE-FIRST: the cron writes a daily snapshot
 * (one blob per trading date) via `chips-snapshot-store`; this endpoint serves
 * it when present and only live-fetches the codes the snapshot is missing.
 *
 * Request:
 *   POST /api/chips-overview
 *   { portfolioId: 'me', codes: ['2330', '2454', ...], date?: 'YYYY-MM-DD' }
 *
 * Response:
 *   {
 *     date,
 *     holdings: [{ code, inst, big, margin, latestForeignLots, priceWindowDeltaPct,
 *                  // latestForeignLots null = unavailable on latest institutional date, not 0
 *                  // priceWindowDeltaPct null = cron price sanity unavailable / on-demand path
 *                  institutional: { foreign, investment, dealer, total },
 *                  verdict, tone, reason, isFallback,
 *                  status: 'ok'|'partial'|'fetch_failed' }, ...],
 *     sectorFlow: { rows, heldHero, scope, provenance } | null,
 *     provenance: {
 *       status: 'live'|'fallback'|'degraded'|'unavailable'|'demo',
 *       portfolioId, resolvedTradingDay, version, coverage
 *     },
 *     meta: { cacheHit, snapshotDate, cachedAt, generatedAt, sections, storage }
 *   }
 */

import { requirePortfolioOrLocalDev, PortfolioAccessError } from './_lib/require-portfolio.js'
import {
  buildHoldingChipRecord,
  buildHoldingChipDomain,
  fetchChipDataForCode,
  computeStartDateForTrailingWindow,
  todayTaipeiIso,
  recordHasUsableCoreSignals,
  FETCH_TIMEOUT_MS,
} from './_lib/chips/build-record.js'
import {
  readChipsSnapshotWithMeta,
  readChipsSnapshotWithVersion,
  writeChipsSnapshotIfVersion,
  isVersionConflictError,
  listChipsSnapshotStoreDates,
} from './_lib/chips-snapshot-store.js'
import {
  assertNeverSnapshotWalkbackStatus,
  readLatestAvailableSnapshot,
} from './_lib/snapshot-walkback.js'
import {
  resolveVerifiedSectorFlow,
  SECTOR_FLOW_TIER_LKG,
} from './_lib/chips/sector-flow-resolver.js'
import { normalizeIndustryCode } from './_lib/chips/twse-industry-map.js'
import { fetchListedStocksCatalog } from './_lib/twse-market-data.js'
import * as FreshnessModule from '../src/lib/freshness.js'
import { isTradingDay, resolveLastTradingDayKey } from '../src/lib/market.js'
import { createChipsProvenance } from '../src/lib/chipsProvenance.js'
import {
  createCoreBudget,
  isDayCompleteForRequest,
  readHoldingsDays,
} from './_lib/chips/holdings-day-reader.js'
import {
  hasServableFocus,
  isFocusOwningDay,
  selectFocusForOwningDay,
} from './_lib/chips/focus-owning-day.js'

const MAX_CODES_PER_REQUEST = 32
const HOLDINGS_WALKBACK_MAX_BACK = 16
const INVENTORY_LKG_READ_LIMIT = 60

// The sectorFlow `held` derivation maps request codes → industry via the listed
// catalog when the holdings lack an industry field (chip records do). That would
// otherwise fetch the full TWSE catalog on EVERY chips-overview request once §1
// is live. Memoize it: listed companies change rarely (new listings ~weekly), so
// a 1h TTL is safe; singleflight collapses concurrent misses; failures are never
// cached (Qwen W2-B review #5).
const HELD_CATALOG_TTL_MS = 60 * 60 * 1000
/** @type {{ rows: any[], expiresAt: number } | null} */
let heldCatalogCache = null
/** @type {Promise<any[]> | null} */
let heldCatalogInFlight = null
const backgroundMerges = new Set()

/** @param {typeof fetchListedStocksCatalog} [fetchCatalog] */
async function loadHeldCatalog(fetchCatalog) {
  const fetcher = fetchCatalog || fetchListedStocksCatalog
  const now = Date.now()
  if (heldCatalogCache && heldCatalogCache.expiresAt > now) return heldCatalogCache.rows
  if (heldCatalogInFlight) return heldCatalogInFlight
  const promise = (async () => {
    const rows = await fetcher()
    // A legal empty producer result is unavailable for held-sector derivation.
    // Reject before memoizing so the next request can retry the catalog.
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new Error('Held-sector catalog is unavailable or empty')
    }
    heldCatalogCache = { rows, expiresAt: Date.now() + HELD_CATALOG_TTL_MS }
    return rows
  })()
  heldCatalogInFlight = promise
  try {
    return await promise
  } finally {
    if (heldCatalogInFlight === promise) heldCatalogInFlight = null
  }
}

/** Test-only reset of the held-catalog memo. */
export function _resetHeldCatalogCacheForTest() {
  heldCatalogCache = null
  heldCatalogInFlight = null
}

/**
 * True only for a real YYYY-MM-DD calendar date. The round-trip catches values
 * that pass the shape regex but don't exist (e.g. `2026-02-31` would normalize
 * to March), preventing junk cache keys the prune can't clean.
 * @param {string} s
 */
function isRealCalendarDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const t = Date.parse(`${s}T00:00:00Z`)
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s
}

/** Catastrophic-failure placeholder (the whole-record fetch threw). */
function fetchFailedRecord(code) {
  return {
    code,
    inst: null,
    big: null,
    margin: null,
    latestForeignLots: null,
    priceWindowDeltaPct: null,
    institutional: { foreign: null, investment: null, dealer: null, total: null },
    verdict: '觀察',
    tone: 'iron',
    reason: '資料來源連線失敗，請稍後重試',
    isFallback: true,
    status: /** @type {'fetch_failed'} */ ('fetch_failed'),
    asOf: { inst: null, margin: null, big: null },
    sources: {
      institutional: failedChipSource(),
      margin: failedChipSource(),
      tdcc: failedChipSource(),
    },
  }
}

// Usability is retained only for unverified-history classification and the
// compatibility merge test surface. Reader/writer admission uses DC below.
const isCacheUsableRecord = recordHasUsableCoreSignals

function normalizeReadMeta(meta) {
  const value = meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {}
  return {
    source: value.source ?? null,
    degraded: value.degraded === true,
    degradedReason: value.degradedReason ?? null,
    asOf: value.asOf ?? null,
    cacheUpdatedAt: value.cacheUpdatedAt ?? null,
    remoteGeneration: value.remoteGeneration ?? null,
    writable: value.writable !== false,
  }
}

function storageMetaFromReadMeta(meta) {
  const readMeta = normalizeReadMeta(meta)
  return {
    source: readMeta.source,
    degraded: readMeta.degraded,
    degradedReason: readMeta.degradedReason,
    cacheUpdatedAt: readMeta.cacheUpdatedAt,
    remoteGeneration: readMeta.remoteGeneration,
  }
}

function liveStorageMeta() {
  return {
    source: 'live',
    degraded: false,
    degradedReason: null,
    cacheUpdatedAt: null,
    remoteGeneration: null,
  }
}

function liveFreshness(servedDate) {
  return {
    status: 'fresh',
    action: 'serve',
    asOf: servedDate,
    reason: 'live-fresh',
  }
}

function safeWalkbackProvenance(result, { historyStatus = 'unknown', storage = null } = {}) {
  const value = result && typeof result === 'object' ? result : {}
  return {
    status: String(value.status || 'window-exhausted'),
    historyStatus,
    resolvedDate: typeof value.resolvedDate === 'string' ? value.resolvedDate : null,
    isFallback: value.isFallback === true,
    scannedDates: Array.isArray(value.scannedDates) ? value.scannedDates : [],
    failedDate: typeof value.failedDate === 'string' ? value.failedDate : null,
    errorCode: typeof value.errorCode === 'string' ? value.errorCode : null,
    storage,
  }
}

function sectionNeedsDegradedDisplay(section) {
  const status = String(section?.status || '')
  if (status === 'degraded') return true
  if (status === 'unavailable' && section?.reason === 'history-read-error') return true
  if (status === 'read-error' || status === 'invalid-snapshot') return true
  if (status === 'window-exhausted' && section?.historyStatus !== 'zero-history') return true
  return section?.storage?.degraded === true
}

function resolveSnapshotFreshness(snapshot, readMeta) {
  const normalizedMeta = normalizeReadMeta(readMeta)
  const sidecar = {
    updatedAt: normalizedMeta.cacheUpdatedAt,
    remoteGeneration: normalizedMeta.remoteGeneration,
  }
  return FreshnessModule.resolveDegradedFreshness({
    payload: snapshot,
    sidecar,
    storeType: 'daily',
  })
}

async function readChipsSnapshotCandidateWithFreshness(candidateDate) {
  let payload = null
  let readMeta = normalizeReadMeta(null)
  let readError = null
  try {
    const result = await readChipsSnapshotWithMeta(candidateDate)
    payload = result?.payload ?? null
    readMeta = normalizeReadMeta(result?.meta)
    // A degraded null is a failed authority read, not a certified clean miss.
    // readWithMeta can return this instead of throwing (remote fallback path).
    if (!payload && readMeta.degraded) {
      readError = Object.assign(new Error('chips snapshot authority unavailable'), {
        code: 'SNAPSHOT_READ_ERROR',
      })
    }
  } catch (error) {
    payload = null
    readMeta = normalizeReadMeta(null)
    readError = error || new Error('chips snapshot read failed')
  }
  const freshness = resolveSnapshotFreshness(payload, readMeta)
  const usable =
    payload &&
    payload.date === candidateDate &&
    payload.holdings &&
    typeof payload.holdings === 'object' &&
    freshness.action === 'serve'
      ? payload
      : null
  return {
    payload,
    readMeta,
    freshness,
    storage: storageMetaFromReadMeta(readMeta),
    usable,
    readError,
  }
}

// Compatibility test surface; both writers use selectChipsCoreWinner.
const recordQuality = chipsCoreFiniteQuality

/**
 * @param {any} rec
 * @returns {any}
 */
function normalizeResponseRecord(rec) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return rec
  // Preserve an EXPLICIT null (price-window sanity unavailable) — `Number(null)===0` would ship a fabricated
  // "0% flat window" in the API response that a client can't tell apart from a real flat day. (fake-0 #10)
  const rawDelta = rec.priceWindowDeltaPct
  const priceWindowDeltaPct =
    typeof rawDelta === 'number' && Number.isFinite(rawDelta) ? rawDelta : null
  return {
    ...rec,
    priceWindowDeltaPct,
  }
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function cleanText(value) {
  return String(value ?? '').trim()
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizeStockCode(value) {
  return cleanText(value).toUpperCase()
}

/**
 * @param {unknown[]} values
 * @returns {string}
 */
function firstText(values) {
  for (const value of values) {
    const text = cleanText(value)
    if (text) return text
  }
  return ''
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function finiteNumber(value) {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/**
 * @param {any} sectorFlow
 * @returns {Map<string, string>}
 */
function buildSectorNameToCode(sectorFlow) {
  const map = new Map()
  for (const row of Array.isArray(sectorFlow?.rows) ? sectorFlow.rows : []) {
    const sector = cleanText(row?.sector)
    const sectorCode = cleanText(row?.sectorCode)
    if (sector && sectorCode) map.set(sector, sectorCode)
  }
  return map
}

/**
 * @param {any} sectorFlow
 * @returns {Map<string, number>}
 */
function buildSectorIndex(sectorFlow) {
  const map = new Map()
  if (sectorFlow?.sectorIndex && typeof sectorFlow.sectorIndex === 'object') {
    for (const [rawSectorCode, rawAmt] of Object.entries(sectorFlow.sectorIndex)) {
      const sectorCode = cleanText(rawSectorCode)
      const amt = finiteNumber(rawAmt)
      if (sectorCode && amt != null) map.set(sectorCode, amt)
    }
  }
  // Backward compatibility for older snapshots written before W2-C. New snapshots
  // carry every sector in sectorIndex; rows are only top-N and are used here only
  // when no full index exists.
  if (map.size === 0) {
    for (const row of Array.isArray(sectorFlow?.rows) ? sectorFlow.rows : []) {
      const sectorCode = cleanText(row?.sectorCode)
      const amt = finiteNumber(row?.amt)
      if (sectorCode && amt != null) map.set(sectorCode, amt)
    }
  }
  return map
}

/**
 * @param {Set<string>} heldSectors
 * @param {Map<string, number>} sectorIndex
 */
function deriveHeldHero(heldSectors, sectorIndex) {
  let inflow = 0
  let total = 0
  for (const sectorCode of heldSectors) {
    if (!sectorIndex.has(sectorCode)) continue
    total += 1
    if ((sectorIndex.get(sectorCode) || 0) > 0) inflow += 1
  }
  return { inflow, total }
}

/**
 * @param {any} holding
 * @param {Map<string, string>} sectorNameToCode
 * @returns {string}
 */
function resolveHoldingSectorCode(holding, sectorNameToCode) {
  const direct = firstText([
    holding?.industryCode,
    holding?.sectorCode,
    holding?.industry_code,
    holding?.sector_code,
  ])
  if (direct) return normalizeIndustryCode(direct)

  const label = firstText([
    holding?.industry,
    holding?.sector,
    holding?.industryName,
    holding?.sectorName,
  ])
  return sectorNameToCode.get(label) || ''
}

/**
 * @param {any} sectorFlow
 * @param {{
 *   codes?: string[],
 *   holdings?: any[],
 *   fetchCatalog?: typeof fetchListedStocksCatalog,
 * }} options
 * @returns {Promise<any>}
 */
export async function deriveSectorFlowForRequest(sectorFlow, options = {}) {
  if (!sectorFlow) return null
  const rows = (Array.isArray(sectorFlow.rows) ? sectorFlow.rows : []).map((row) => {
    const marketRow = { ...row }
    delete marketRow.held
    return marketRow
  })
  const marketSectorFlow = { ...sectorFlow }
  delete marketSectorFlow.heldHero
  const sectorNameToCode = buildSectorNameToCode(sectorFlow)
  const sectorIndex = buildSectorIndex(sectorFlow)
  const requestedCodes = new Set((options.codes || []).map(normalizeStockCode).filter(Boolean))
  const holdingByCode = new Map()
  for (const holding of options.holdings || []) {
    const code = normalizeStockCode(holding?.code)
    if (code) holdingByCode.set(code, holding)
  }

  const heldSectors = new Set()
  const unresolvedCodes = new Set()
  for (const code of requestedCodes) {
    const sectorCode = resolveHoldingSectorCode(holdingByCode.get(code), sectorNameToCode)
    if (sectorCode) heldSectors.add(sectorCode)
    else unresolvedCodes.add(code)
  }

  let mappingSource = unresolvedCodes.size ? 'holdings+catalog' : 'holdings'
  const overlayErrors = []
  if (unresolvedCodes.size > 0) {
    try {
      const wanted = new Set(unresolvedCodes)
      const catalog = await loadHeldCatalog(options.fetchCatalog)
      for (const row of Array.isArray(catalog) ? catalog : []) {
        const code = normalizeStockCode(row?.code)
        if (!wanted.has(code)) continue
        const rawSectorCode = cleanText(row?.industryCode)
        if (rawSectorCode) {
          heldSectors.add(normalizeIndustryCode(rawSectorCode))
          unresolvedCodes.delete(code)
        }
      }
    } catch (error) {
      mappingSource = null
      overlayErrors.push({ reason: 'held-catalog-unavailable' })
      console.warn(
        '[chips-overview] sectorFlow held catalog lookup failed:',
        error?.message || error
      )
    }
  }

  const portfolioOverlay = {
    status: unresolvedCodes.size ? 'unavailable' : 'ok',
    unresolvedCodes: [...unresolvedCodes].sort(),
    mappingSource,
    errors: overlayErrors,
  }
  const requestProvenance = { ...marketSectorFlow.provenance, portfolioOverlay }
  // Market rows can be reused across portfolios, but a persisted portfolio
  // overlay cannot. If every requested code cannot be mapped, omit held
  // dots/hero rather than publishing the previous portfolio's overlay or a
  // fabricated 0/0 recomputation.
  if (unresolvedCodes.size > 0) {
    return {
      ...marketSectorFlow,
      provenance: requestProvenance,
      rows,
    }
  }

  return {
    ...marketSectorFlow,
    provenance: requestProvenance,
    heldHero: deriveHeldHero(heldSectors, sectorIndex),
    rows: rows.map((row) => ({
      ...row,
      held: heldSectors.has(cleanText(row?.sectorCode)),
    })),
  }
}

/**
 * Opportunistic, fire-and-forget MERGE of freshly live-fetched records into
 * today's snapshot so subsequent requests hit cache. Uses compare-and-swap
 * (readWithVersion → writeIfVersion) with retry so a concurrent writer — most
 * importantly the cron's full 22-stock write — is NEVER lost: on a version
 * conflict we re-read the latest snapshot (which now includes the cron's full
 * set) and re-merge our subset on top. Best-effort: if it still can't land
 * after a few attempts we give up silently (a future cache miss just re-fetches).
 *
 * @param {string} date
 * @param {string} generatedAt
 * @param {any[]} freshRecords
 */
async function mergeFreshIntoSnapshot(date, generatedAt, freshRecords) {
  const maxAttempts = 4
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    let current
    try {
      current = await readChipsSnapshotWithVersion(date)
    } catch (error) {
      if (attempt < maxAttempts - 1) continue
      throw error
    }
    const base =
      current?.payload?.date === date ? current.payload : { date, generatedAt, holdings: {} }
    const holdings = { ...(base.holdings || {}) }
    const counts = {}
    for (const rec of freshRecords) {
      if (!rec || !rec.code || !isCacheUsableRecord(rec)) continue
      const selected = selectChipsCoreWinner(holdings[rec.code], rec, { date, code: rec.code })
      countChipsCoreSelection(counts, selected.reason)
      if (selected.row) holdings[rec.code] = selected.row
    }
    const payload = {
      // Spread base FIRST so top-level section fields the cron writes —
      // focusSeriesByPortfolio (W1), and any future section — survive an
      // opportunistic merge. Without this, the first endpoint cache-miss after
      // a cron run silently DELETES focusSeries (Codex R26 B2). The explicit
      // keys below then override exactly what this merge owns.
      ...base,
      date,
      generatedAt: base.generatedAt || generatedAt,
      holdings,
      sectorFlow: base.sectorFlow ?? null,
      meta: {
        ...(base.meta || {}),
        lastEndpointMergeAt: generatedAt,
        lastEndpointWinnerCounts: counts,
      },
    }
    try {
      await writeChipsSnapshotIfVersion(date, payload, current?.versionToken ?? null)
      return
    } catch (error) {
      if (isVersionConflictError(error) && attempt < maxAttempts - 1) continue
      throw error
    }
  }
}

async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'POST only' })
    return
  }

  const body = req.body || {}
  const codes = Array.isArray(body.codes)
    ? body.codes.map((c) => String(c || '').trim()).filter(Boolean)
    : []
  if (codes.length === 0) {
    res.status(400).json({ error: 'codes[] required (non-empty)' })
    return
  }
  if (codes.length > MAX_CODES_PER_REQUEST) {
    res.status(413).json({ error: `too many codes (max ${MAX_CODES_PER_REQUEST})` })
    return
  }
  // Reject a malformed or impossible date up front: an opportunistic write
  // keyed on a junk date (e.g. `not-a-date.json` or `2026-02-31.json`) would
  // never match the prune regex and would accumulate forever on disk.
  if (body.date != null && !isRealCalendarDate(String(body.date))) {
    res.status(400).json({ error: 'date must be a real YYYY-MM-DD' })
    return
  }

  try {
    requirePortfolioOrLocalDev(req, body.portfolioId, { allowMissing: false })
  } catch (err) {
    if (err instanceof PortfolioAccessError) {
      res.status(err.status).json({ error: err.message, code: err.code })
      return
    }
    throw err
  }

  const budget = createCoreBudget(Date.now())
  const serverToday = todayTaipeiIso()
  const date = body.date == null ? resolveLastTradingDayKey(serverToday) : String(body.date)
  // An implicit bound must be canonical before any storage/provider I/O.
  // This calendar bound does not attest snapshot completeness (#1385).
  if (body.date == null && (!isRealCalendarDate(date) || !isTradingDay(date))) {
    res
      .status(503)
      .json({ error: 'trading day unavailable', code: 'CHIPS_TRADING_DAY_UNAVAILABLE' })
    return
  }
  const requestedToday = date === serverToday && isTradingDay(date)
  const generatedAt = new Date().toISOString()
  // 5 trading days fit in ~9 calendar days (one long weekend). TWSE/TPEX range
  // mode needs BOTH startDate + endDate per
  // feedback_day_cache_gate_requires_start_end_dates.
  const startDate = computeStartDateForTrailingWindow(date, 9)

  try {
    // --- cache-first. Only a snapshot whose own `date` equals the requested
    // date is usable (guards a mislabeled blob). A today-request with no
    // today-snapshot yet (cron not run) is a MISS → live-fetch, so the kicker
    // never claims stale data is fresh.
    const candidates = new Map()
    const readCandidate = (key) => {
      if (!candidates.has(key)) {
        candidates.set(
          key,
          budget
            .wait(() => readChipsSnapshotCandidateWithFreshness(key))
            .catch((readError) => ({
              payload: null,
              usable: null,
              readError,
              freshness: resolveSnapshotFreshness(null, null),
              storage: storageMetaFromReadMeta(null),
            }))
        )
      }
      return candidates.get(key)
    }
    const exactSnapshot = await readCandidate(date)
    const usableSnapshot = exactSnapshot.usable
    let selectedFreshness = exactSnapshot.freshness
    let selectedStorage = exactSnapshot.storage
    let snapshotHistoryStatus = exactSnapshot.payload ? 'has-history' : 'unknown'
    let snapshotHistoryDates = null
    let snapshotHistoryProbeFailed = false

    const ensureSnapshotHistoryInventory = async () => {
      if (snapshotHistoryDates) {
        return {
          dates: snapshotHistoryDates,
          status: snapshotHistoryStatus,
          probeFailed: snapshotHistoryProbeFailed,
        }
      }
      try {
        snapshotHistoryDates = await budget.wait(() => listChipsSnapshotStoreDates())
        snapshotHistoryStatus =
          exactSnapshot.payload || snapshotHistoryDates.length > 0 ? 'has-history' : 'zero-history'
      } catch (cause) {
        snapshotHistoryDates = []
        snapshotHistoryProbeFailed = true
        if (!exactSnapshot.payload) snapshotHistoryStatus = 'unknown'
        console.error('[chips-overview] full history probe failed:', { cause })
      }
      return {
        dates: snapshotHistoryDates,
        status: snapshotHistoryStatus,
        probeFailed: snapshotHistoryProbeFailed,
      }
    }

    if (exactSnapshot.readError) {
      console.warn('[chips-overview] exact snapshot read failed:', {
        failedDate: date,
        errorCode: 'SNAPSHOT_READ_ERROR',
        cause: exactSnapshot.readError,
      })
    }

    const readOlderInventoryCandidate = async (scannedDates, isOwningDay, selectCandidate) => {
      const inventory = await ensureSnapshotHistoryInventory()
      if (inventory.probeFailed) {
        return { status: 'unknown', complete: false, value: null, result: null }
      }
      const alreadyScanned = new Set(Array.isArray(scannedDates) ? scannedDates : [])
      const candidates = [...new Set(inventory.dates)]
        .filter((candidateDate) => candidateDate <= date && !alreadyScanned.has(candidateDate))
        .sort((left, right) => right.localeCompare(left))
      const limited = candidates.slice(0, INVENTORY_LKG_READ_LIMIT)
      for (const candidateDate of limited) {
        if (!isOwningDay(candidateDate)) continue
        const candidate = await readCandidate(candidateDate)
        if (candidate.readError) {
          return {
            status: 'read-error',
            complete: false,
            value: null,
            result: {
              status: 'read-error',
              snapshot: null,
              resolvedDate: null,
              isFallback: false,
              scannedDates: [...alreadyScanned, candidateDate],
              failedDate: candidateDate,
              errorCode: 'SNAPSHOT_READ_ERROR',
              cause: candidate.readError,
            },
          }
        }
        const value = selectCandidate(candidate, candidateDate)
        if (value != null) {
          return {
            status: 'resolved',
            complete: limited.length === candidates.length,
            value,
            result: {
              status: 'walkback-resolved',
              snapshot: value,
              resolvedDate: candidateDate,
              isFallback: true,
              scannedDates: [...alreadyScanned, candidateDate],
            },
          }
        }
      }
      return {
        status: 'missing',
        complete: limited.length === candidates.length,
        value: null,
        result: null,
      }
    }

    const persist = (rows) => {
      if (!requestedToday || exactSnapshot.readError || exactSnapshot.readMeta?.writable === false)
        return
      // DC(D) alone can enter D. CAS still re-reads under its own transaction;
      // request memoization must never freeze the writer's conflict-retry base.
      const persistable = rows.filter((row) => isDayCompleteForRequest(row, row.code, date))
      if (persistable.length) {
        const pending = mergeFreshIntoSnapshot(date, generatedAt, persistable).catch((e) =>
          console.warn('[chips-overview] opportunistic snapshot write failed:', e?.message || e)
        )
        backgroundMerges.add(pending)
        void pending.finally(() => backgroundMerges.delete(pending))
      }
    }
    const core = await readHoldingsDays({
      codes,
      date,
      readCandidate,
      inventory: ensureSnapshotHistoryInventory,
      budget,
      persist,
      maxBack: HOLDINGS_WALKBACK_MAX_BACK,
      inventoryLimit: INVENTORY_LKG_READ_LIMIT,
      isUsable: isCacheUsableRecord,
      build: (code, targetDate) =>
        buildHoldingChipRecord(code, {
          date: targetDate,
          startDate: computeStartDateForTrailingWindow(targetDate, 9),
          endDate: targetDate,
          includePriceSanity: true,
        }).catch(() => fetchFailedRecord(code)),
    })
    const holdings = codes.map((code) => {
      const selected = core.selected.get(code)
      if (selected) return normalizeResponseRecord(selected.row)
      const history = core.dayCompleteness.codes[code].history
      return {
        ...fetchFailedRecord(code),
        reason: history === 'zero-history' ? '尚無歷史資料' : '資料未齊',
      }
    })
    const selectedValues = [...core.selected.values()]
    const liveHasUsableCore = selectedValues.some((v) => v.terminal === 'live-D')
    const missingCodes = codes.filter(
      (code) => core.dayCompleteness.codes[code].terminal !== 'exact'
    )
    const walkbackSnapshot = selectedValues.find((v) => v.day < date)?.candidate?.payload ?? null
    const sectionCandidate = selectedValues.find((v) => v.day === core.sectionDay)?.candidate
    selectedStorage =
      sectionCandidate?.storage ?? (core.selected.size ? liveStorageMeta() : exactSnapshot.storage)
    selectedFreshness = core.sectionDay
      ? core.sectionDay === date
        ? liveFreshness(core.sectionDay)
        : {
            status: 'stale',
            action: 'serve',
            asOf: core.sectionDay,
            reason: 'last-known-good',
          }
      : { status: 'unavailable', action: 'hide', asOf: null, reason: 'no-day-complete-row' }
    const cacheHit = codes.every((code) => core.dayCompleteness.codes[code].terminal === 'exact')

    // §3 大戶 kicker freshness (TDCC weekly date, distinct from the daily date).
    const bigFreshness = resolveBigAsOf(holdings)
    // Mixed 大戶 weeks are a data-freshness anomaly worth surfacing (TDCC
    // publishes one weekly batch, so dated holdings should normally agree). Log
    // it so ops/server-health can spot a systemic staleness issue.
    if (bigFreshness.coverage.weeks.length > 1) {
      console.warn('[chips-overview] mixed TDCC 大戶 weeks across holdings:', {
        weeks: bigFreshness.coverage.weeks,
        dated: bigFreshness.coverage.dated,
        undated: bigFreshness.coverage.undated,
      })
    }

    // Honest provenance for diagnostics: full snapshot hit vs a snapshot that
    // still needed some live rows (mixed) vs no snapshot at all.
    let chipsSource = 'vm-aggregate'
    if (walkbackSnapshot) chipsSource = 'vm-walkback'
    else if (cacheHit || usableSnapshot)
      chipsSource = missingCodes.length === 0 ? 'vm-snapshot' : 'vm-mixed'

    // §3 focus cards (W1): serve the cron-computed per-portfolio focus ONLY when
    // it matches this request's portfolio AND every card's stock is among the
    // requested codes (R31 D1 — a global/mismatched focus set must never leak a
    // "your stocks" card for a stock this portfolio doesn't hold). Otherwise
    // null → the UI shows the labeled fallback, never a wrong card.
    //
    // Codex R44 B2: `cards:[]` passes the subset rule TRIVIALLY, so a stale
    // empty scan over a different universe would be served as the (false)
    // truth「沒有背離標的」. Empty cards are a REAL answer only when the scan's
    // universe covers every requested code — else null → labeled fallback.
    let focusSeries = null
    const requestPortfolioId = String(body.portfolioId || '').trim()
    let focusWalkback = null
    // Happy path: today's already-loaded usableSnapshot carries this portfolio's focus →
    // use it directly, no walk-back. This avoids (a) re-reading today's snapshot a second
    // time (audit PR #485 nit F3) and (b) a transient re-read error on today demoting fresh
    // focus to a「停在前一交易日」fallback (audit PR #485 P2 F1) — usableSnapshot was already
    // read successfully on the holdings path, so we trust it here.
    const todayFocus = selectFocusForOwningDay(usableSnapshot, date, requestPortfolioId)
    if (todayFocus) {
      focusWalkback = {
        status: 'resolved',
        snapshot: { series: todayFocus, storage: selectedStorage },
        resolvedDate: date,
        isFallback: false,
        scannedDates: [date],
      }
    } else {
      focusWalkback = await readLatestAvailableSnapshot(
        async (candidateDate) => {
          // A closed day owns no focus (#1386), so neither its content nor its read
          // failure may decide the answer; a trading day's read failure still stops.
          if (!isFocusOwningDay(candidateDate)) return null
          const result = await readCandidate(candidateDate)
          if (result.readError) throw result.readError
          const series = selectFocusForOwningDay(result.payload, candidateDate, requestPortfolioId)
          return series ? { series, storage: result.storage } : null
        },
        date,
        { maxBack: HOLDINGS_WALKBACK_MAX_BACK }
      )
    }
    const closedDaysMayHoldFocus = async () => {
      const closedDates = (await ensureSnapshotHistoryInventory()).dates.filter(
        (storedDate) => storedDate <= date && !isFocusOwningDay(storedDate)
      )
      for (const closedDate of closedDates) {
        const candidate = await readCandidate(closedDate)
        if (candidate.readError || hasServableFocus(candidate.payload, requestPortfolioId))
          return true
      }
      return false
    }
    let focusHistoryStatus = 'unknown'
    if (focusWalkback.status === 'window-exhausted') {
      const inventoryFallback = await readOlderInventoryCandidate(
        focusWalkback.scannedDates,
        isFocusOwningDay,
        (candidate, candidateDate) => {
          const series = selectFocusForOwningDay(
            candidate.payload,
            candidateDate,
            requestPortfolioId
          )
          return series ? { series, storage: candidate.storage } : null
        }
      )
      if (inventoryFallback.result) {
        focusWalkback = inventoryFallback.result
      } else if (inventoryFallback.complete && inventoryFallback.status === 'missing') {
        // Focus rejected only for its closed day is still history; an unread closed day
        // proves nothing either way.
        if (!(await closedDaysMayHoldFocus())) focusHistoryStatus = 'zero-history'
      }
    }
    let storedFocus = null
    let isFocusFallback = false
    let focusAsOf = null
    let focusStorage = null
    switch (focusWalkback.status) {
      case 'resolved':
      case 'walkback-resolved':
        storedFocus = focusWalkback.snapshot?.series
        focusStorage = focusWalkback.snapshot?.storage ?? null
        focusAsOf = focusWalkback.resolvedDate
        isFocusFallback = focusWalkback.status === 'walkback-resolved'
        focusHistoryStatus = 'has-history'
        if (!storedFocus || !focusAsOf) {
          throw new Error('[chips-overview] resolved focus walkback violated its invariant')
        }
        break
      case 'window-exhausted':
        break
      case 'read-error':
      case 'invalid-snapshot':
        focusHistoryStatus = 'unknown'
        console.warn('[chips-overview] focus walkback failed:', {
          status: focusWalkback.status,
          failedDate: focusWalkback.failedDate,
          scannedDates: focusWalkback.scannedDates,
          errorCode: focusWalkback.errorCode,
          cause: focusWalkback.cause,
        })
        break
      case 'invalid-request':
        // PR-1 observable parity: origin logged and continued (endpoint pre-validates body.date to
        // 400, so this caller-bug path is unreachable in production). Keep warn-and-continue; a
        // hard-fail decision belongs to the PR-4 chips vertical slice.
        console.error('[chips-overview] invalid focus walkback request:', {
          requestedDate: focusWalkback.requestedDate,
        })
        break
      default:
        console.error('[chips-overview] unexpected focus walkback status:', focusWalkback.status)
        assertNeverSnapshotWalkbackStatus(focusWalkback.status, 'chips-overview focus')
    }
    if (storedFocus && requestPortfolioId) {
      const requested = new Set(codes)
      const scopeOk =
        storedFocus.scope?.type === 'portfolio' &&
        storedFocus.scope?.portfolioId === requestPortfolioId &&
        storedFocus.cards.every((card) => requested.has(card?.code))
      const emptyCardsScopeOk =
        storedFocus.cards.length > 0 ||
        (Array.isArray(storedFocus.scope?.universeCodes) &&
          codes.every((c) => storedFocus.scope.universeCodes.includes(c)))
      if (scopeOk && emptyCardsScopeOk) {
        focusSeries = {
          ...storedFocus,
          provenance: {
            ...(storedFocus.provenance || {}),
            ...(focusStorage ? { storage: focusStorage } : {}),
          },
          asOf: focusAsOf,
          isFallback: isFocusFallback,
        }
      }
    }

    const holdingsSection = {
      status: core.degraded
        ? 'degraded'
        : core.sectionDay === date
          ? cacheHit
            ? 'resolved'
            : 'live-resolved'
          : 'walkback-resolved',
      historyStatus: selectedValues.length
        ? 'has-history'
        : codes.every((code) => core.dayCompleteness.codes[code].history === 'zero-history')
          ? 'zero-history'
          : 'unknown',
      resolvedDate: core.sectionDay,
      isFallback: selectedValues.some((v) => v.day < date),
      scannedDates: core.scannedDates,
      storage: selectedStorage,
      dayCompleteness: core.dayCompleteness,
    }
    const focusSection = safeWalkbackProvenance(focusWalkback, {
      historyStatus: focusHistoryStatus,
      storage: focusStorage,
    })
    const baseResponseDegraded =
      selectedStorage.degraded === true ||
      sectionNeedsDegradedDisplay(holdingsSection) ||
      sectionNeedsDegradedDisplay(focusSection)
    const resolvedHoldingCount = core.selected.size
    const servedSnapshot = sectionCandidate?.payload ?? null
    const responseResolvedTradingDay = core.sectionDay
    const baseResponseStatus = baseResponseDegraded
      ? 'degraded'
      : resolvedHoldingCount === 0
        ? 'unavailable'
        : Boolean(
              walkbackSnapshot ||
              focusSeries?.isFallback === true ||
              selectedFreshness?.status === 'stale'
            )
          ? 'fallback'
          : 'live'

    // sectorFlow owns an independent authority walk-back. In particular, a
    // perfectly usable holdings snapshot with sectorFlow:null must not stop the
    // scan. The adapter assigns resolvedTradingDay only from key===snapshot.date;
    // sectorFlow.asOf is a build timestamp and never authenticates a candidate.
    const sectorResolution = await resolveVerifiedSectorFlow({
      requestedTradingDay: date,
      responseResolvedTradingDay,
      responseStatus: baseResponseStatus,
      seedSnapshot: {
        keyDate: date,
        payload: exactSnapshot.payload,
        storage: exactSnapshot.storage,
        readError: exactSnapshot.readError,
      },
      listSnapshotDates: async () => {
        const inventory = await ensureSnapshotHistoryInventory()
        if (!inventory.probeFailed) return inventory.dates
        const error = /** @type {Error & { code: string }} */ (
          new Error('[chips-overview] sectorFlow inventory read failed')
        )
        error.code = 'SECTOR_FLOW_INVENTORY_READ_ERROR'
        throw error
      },
      readSnapshot: async (candidateDate) => {
        const result = await readCandidate(candidateDate)
        if (result.readError) throw result.readError
        return {
          payload: result?.payload ?? null,
          storage: result.storage,
        }
      },
    })
    const sectorFlow = await deriveSectorFlowForRequest(sectorResolution.sectorFlow, {
      codes,
      holdings,
      fetchCatalog: () => budget.wait(() => fetchListedStocksCatalog()),
    })
    const sectorSection = sectorFlow?.provenance ?? sectorResolution.provenance
    const responseDegraded = baseResponseDegraded || sectionNeedsDegradedDisplay(sectorSection)
    const responseStatus = responseDegraded
      ? 'degraded'
      : resolvedHoldingCount === 0
        ? 'unavailable'
        : Boolean(
              walkbackSnapshot ||
              focusSeries?.isFallback === true ||
              selectedFreshness?.status === 'stale' ||
              sectorResolution.tier === SECTOR_FLOW_TIER_LKG
            )
          ? 'fallback'
          : 'live'
    const responseVersionParts = [
      servedSnapshot?.generatedAt,
      focusSeries?.generatedAt,
      sectorFlow?.generatedAt,
      sectorFlow?.provenance?.generatedAt,
      liveHasUsableCore ? generatedAt : null,
    ]
      .map((value) => String(value || '').trim())
      .filter(Boolean)
    const provenance = createChipsProvenance({
      status: responseStatus,
      portfolioId: requestPortfolioId,
      resolvedTradingDay: responseResolvedTradingDay,
      version: [...new Set(responseVersionParts)].join('|') || generatedAt,
      coverage: {
        requested: codes.length,
        resolved: resolvedHoldingCount,
      },
    })

    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store, max-age=0')
    res.setHeader('X-Chips-Source', chipsSource)
    res.status(200).json({
      date,
      holdings,
      focusSeries,
      sectorFlow,
      provenance,
      meta: {
        historyStatus: snapshotHistoryStatus,
        sections: {
          holdings: holdingsSection,
          focus: focusSection,
          sectorFlow: sectorSection,
        },
        freshness: selectedFreshness,
        storage: selectedStorage,
        cacheHit,
        // When any row was served from a walk-back snapshot, the page's asOf must
        // reflect that back-date, not today — so <AsOfLabel> reads「截至 <back-date>」
        // instead of dishonestly claiming today over walked-back data.
        snapshotDate: servedSnapshot?.date ?? null,
        cachedAt: servedSnapshot?.generatedAt ?? null,
        generatedAt,
        // §3 大戶 kicker freshness — TDCC weekly date, distinct from the daily
        // snapshot date. A single 本期 only when all dated holdings agree on one
        // week; mixed/absent → null (UI drops the parenthetical, never today).
        bigAsOf: bigFreshness.date,
        bigAsOfCoverage: bigFreshness.coverage,
      },
    })
  } catch (err) {
    console.error('[chips-overview] aggregate failed:', err)
    res.status(500).json({
      error: 'aggregate failed',
      detail: String(err?.message || err).slice(0, 200),
    })
  }
}

export default handler
export const __internal = {
  MAX_CODES_PER_REQUEST,
  HOLDINGS_WALKBACK_MAX_BACK,
  FETCH_TIMEOUT_MS,
  todayTaipeiIso,
  fetchChipDataForCode,
  buildHoldingChipRecord,
  computeStartDateForTrailingWindow,
  recordQuality,
  mergeFreshIntoSnapshot,
  waitForBackgroundMerges: () => Promise.all([...backgroundMerges]),
  normalizeResponseRecord,
  isRealCalendarDate,
  deriveSectorFlowForRequest,
  fetchFailedRecord,
  storageMetaFromReadMeta,
}
