import {
  PORTFOLIO_SNAPSHOTS_AUTHORITY_SOURCE,
  getPortfolioSnapshotKey,
  portfolioSnapshotsStore,
  readPortfolioSnapshotByKeyWithMeta,
  writePortfolioSnapshotStore,
} from './portfolio-snapshots-store.js'
import { isFullyPricedSnapshot } from './snapshotPricingQuality.js'

export { getPortfolioSnapshotKey } from './portfolio-snapshots-store.js'

const DEFAULT_TIMEZONE = 'Asia/Taipei'
const DEFAULT_HISTORY_DAYS = 365
const MIN_MDD_HISTORY_DAYS = 7
const SNAPSHOT_SCHEMA_VERSION = 1

function formatDateParts(value, timeZone = DEFAULT_TIMEZONE) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value)

  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return {
    year: byType.year,
    month: byType.month,
    day: byType.day,
  }
}

export function formatSnapshotDate(value = new Date(), timeZone = DEFAULT_TIMEZONE) {
  const { year, month, day } = formatDateParts(value, timeZone)
  return `${year}-${month}-${day}`
}

export function isIsoDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || '').trim())
}

function assertPortfolioId(portfolioId) {
  const normalized = String(portfolioId || '').trim()
  if (!normalized) throw new Error('portfolioId is required')
  return normalized
}

function assertSnapshotDate(date) {
  const normalized = String(date || '').trim()
  if (!isIsoDate(normalized)) throw new Error('snapshot.date must be YYYY-MM-DD')
  return normalized
}

function toNumberOrZero(value) {
  const numeric = Number(value)
  return Number.isFinite(numeric) ? numeric : 0
}

function toFiniteNumberOrNull(value) {
  if (value == null) return null
  if (typeof value !== 'number' && typeof value !== 'string') return null
  if (typeof value === 'string' && value.trim() === '') return null
  const numeric = Number(value)
  return Number.isFinite(numeric) ? numeric : null
}

function normalizeSnapshotSchemaVersion(value) {
  const numeric = Math.trunc(Number(value))
  return numeric >= 1 ? numeric : SNAPSHOT_SCHEMA_VERSION
}

export function normalizePortfolioSnapshot(snapshot = {}) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null

  const date = assertSnapshotDate(snapshot.date)
  const numericTotalValue = toFiniteNumberOrNull(snapshot.totalValue)
  // Admission is count-independent: every retained value-series observation must
  // carry a real, non-negative total. This keeps a genuine empty `{ holdingsCount: 0,
  // totalValue: 0 }` while rejecting ambiguous missing-count snapshots instead of
  // guessing that they are empty and fabricating a zero.
  //
  // A held book that is HONESTLY worth 0 (holdingsCount>0, missingPriceCount:0) is admitted on
  // purpose — that is a real observation, not a missing-price collapse, and MDD treats it as a
  // legitimate zero_peak. Only structurally broken totals (null/NaN/±Infinity/non-numeric/negative)
  // are rejected here; a missing-price collapse is filtered downstream by isFullyPricedSnapshot.
  if (numericTotalValue == null || numericTotalValue < 0) return null

  const totalValue = numericTotalValue
  // B7-e: a missing totalCost preserves null (honest "unknown"), not a fabricated 0. Unlike
  // totalValue it does NOT reject the snapshot; cash-flow-sensitive metrics must fail closed
  // when this aggregate cost basis is unavailable.
  const totalCost = toFiniteNumberOrNull(snapshot.totalCost)
  const holdingsCount = Math.max(0, Math.trunc(toNumberOrZero(snapshot.holdingsCount)))
  const schemaVersion = normalizeSnapshotSchemaVersion(snapshot.schemaVersion)

  return {
    ...snapshot,
    schemaVersion,
    date,
    totalValue,
    totalCost,
    holdingsCount,
  }
}

function shiftDate(date, days) {
  const value = new Date(`${date}T00:00:00Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

function getDefaultDateRange(now = new Date(), timeZone = DEFAULT_TIMEZONE) {
  const toDate = formatSnapshotDate(now, timeZone)
  const fromDate = shiftDate(toDate, -(DEFAULT_HISTORY_DAYS - 1))
  return { fromDate, toDate }
}

function buildDateSeries(fromDate, toDate) {
  const dates = []
  for (let cursor = fromDate; cursor <= toDate; cursor = shiftDate(cursor, 1)) {
    dates.push(cursor)
  }
  return dates
}

function createStorageMeta(overrides = {}) {
  return {
    degraded: false,
    degradedReason: null,
    source: null,
    cacheUpdatedAt: null,
    remoteGeneration: null,
    ...overrides,
  }
}

function mergeStorageMeta(base = createStorageMeta(), meta = {}) {
  const next = { ...base }
  if (meta.degraded) {
    next.degraded = true
    next.degradedReason = next.degradedReason || meta.degradedReason || 'storage_degraded'
  }
  next.source ||= meta.source || null
  next.cacheUpdatedAt ||= meta.cacheUpdatedAt || null
  next.remoteGeneration ||= meta.remoteGeneration || null
  return next
}

function getLocalStoragePolicyOverride() {
  return {
    primary: 'local',
    shadowRead: false,
    shadowWrite: false,
  }
}

function shouldFallbackToLocalList(options = {}) {
  const policy = portfolioSnapshotsStore.resolveStoragePolicy(options)
  return PORTFOLIO_SNAPSHOTS_AUTHORITY_SOURCE === 'remote' && policy.primary === 'gcs'
}

async function listSnapshotItems(prefix, options = {}) {
  try {
    return {
      items: await portfolioSnapshotsStore.list(prefix, options),
      meta: createStorageMeta({
        source:
          portfolioSnapshotsStore.resolveStoragePolicy(options).primary === 'local'
            ? 'local'
            : 'remote',
      }),
      degradedList: false,
    }
  } catch (error) {
    if (!shouldFallbackToLocalList(options)) throw error

    const logger = options.logger || console
    logger.warn?.('[portfolio-snapshots] GCS list failed, serving local snapshot cache:', error)
    const fallbackOptions = {
      ...options,
      storagePolicyOverride: getLocalStoragePolicyOverride(),
    }
    return {
      items: await portfolioSnapshotsStore.list(prefix, fallbackOptions),
      meta: createStorageMeta({
        degraded: true,
        degradedReason: 'list-failed',
        source: 'local-cache',
      }),
      degradedList: true,
    }
  }
}

async function loadRawSnapshotsWithMeta(portfolioId, options = {}) {
  const prefix = `portfolios/${assertPortfolioId(portfolioId)}/snapshots/`
  const { items, meta: listMeta, degradedList } = await listSnapshotItems(prefix, options)
  const snapshots = []
  let storageMeta = listMeta

  for (const item of items) {
    const readOptions = degradedList
      ? {
          ...options,
          storagePolicyOverride: getLocalStoragePolicyOverride(),
        }
      : options
    const { payload: rawPayload, meta } = await readPortfolioSnapshotByKeyWithMeta(
      item.key,
      readOptions
    )
    storageMeta = mergeStorageMeta(storageMeta, degradedList ? createStorageMeta() : meta)
    const payload = normalizePortfolioSnapshot(rawPayload)
    if (!payload) continue
    snapshots.push(payload)
  }

  return {
    snapshots: snapshots.sort((a, b) => a.date.localeCompare(b.date)),
    storageMeta,
  }
}

export async function readRawPortfolioSnapshots(
  portfolioId,
  { fromDate, toDate } = {},
  {
    now = new Date(),
    timeZone = DEFAULT_TIMEZONE,
    includeStorageMeta = false,
    ...storeOptions
  } = {}
) {
  const range =
    isIsoDate(fromDate) && isIsoDate(toDate)
      ? { fromDate, toDate }
      : getDefaultDateRange(now, timeZone)

  const { snapshots: rawSnapshots, storageMeta } = await loadRawSnapshotsWithMeta(
    portfolioId,
    storeOptions
  )

  const snapshots = rawSnapshots.filter(
    (snapshot) => snapshot.date >= range.fromDate && snapshot.date <= range.toDate
  )
  return includeStorageMeta ? { snapshots, storageMeta } : snapshots
}

export function forwardFillSnapshots(snapshots = [], { fromDate, toDate } = {}) {
  if (!isIsoDate(fromDate) || !isIsoDate(toDate)) return []

  const sorted = [...(Array.isArray(snapshots) ? snapshots : [])]
    .map((snapshot) => normalizePortfolioSnapshot(snapshot))
    .filter(Boolean)
    .sort((a, b) => a.date.localeCompare(b.date))

  const byDate = new Map(sorted.map((snapshot) => [snapshot.date, snapshot]))
  let lastKnown = null
  let firstFuture = null

  for (const snapshot of sorted) {
    if (snapshot.date <= fromDate) lastKnown = snapshot
    if (snapshot.date > fromDate) {
      firstFuture = snapshot
      break
    }
  }

  return buildDateSeries(fromDate, toDate)
    .map((date) => {
      const exact = byDate.get(date)
      if (exact) {
        lastKnown = exact
        return exact
      }
      if (!lastKnown) {
        if (firstFuture && date >= firstFuture.date) {
          lastKnown = firstFuture
          firstFuture = null
        } else {
          return null
        }
      }
      return {
        ...lastKnown,
        date,
        filledFromDate: lastKnown.date,
      }
    })
    .filter(Boolean)
}

function getFatalPortfolioSnapshotRemoteErrors(result, primary, confirmedPrimaryWrite) {
  const remoteErrors = Array.isArray(result?.remoteErrors) ? result.remoteErrors : []
  if (!confirmedPrimaryWrite) return remoteErrors

  const shadowBackend = primary === 'gcs' ? 'vercel' : 'gcs'
  return remoteErrors.filter((item) => item?.backend !== shadowBackend)
}

function assertPortfolioSnapshotRemoteWriteSucceeded(result, options = {}) {
  const policy = portfolioSnapshotsStore.resolveStoragePolicy(options)
  const primary = policy.primary
  if (!(PORTFOLIO_SNAPSHOTS_AUTHORITY_SOURCE === 'remote' && primary === 'gcs')) return

  const remoteResults = Array.isArray(result?.remoteResults) ? result.remoteResults : []
  const confirmedPrimaryWrite = remoteResults.some(
    (item) => item?.backend === primary && item?.status === 'written'
  )
  const remoteErrors = getFatalPortfolioSnapshotRemoteErrors(result, primary, confirmedPrimaryWrite)
  if (remoteErrors.length === 0 && confirmedPrimaryWrite) return

  const error = new Error('[portfolio-snapshots] primary portfolio snapshot write failed')
  error.code = 'REMOTE_WRITE_FAILED'
  error.remoteErrors = remoteErrors
  error.cause =
    remoteErrors[0]?.error ||
    new Error(`[portfolio-snapshots] primary ${primary} write was not confirmed`)
  throw error
}

export async function writePortfolioSnapshot(portfolioId, snapshot, options = {}) {
  const normalized = normalizePortfolioSnapshot(snapshot)
  if (!normalized) {
    const error = new Error('[portfolio-snapshots] snapshot failed admission contract')
    error.code = 'INVALID_PORTFOLIO_SNAPSHOT'
    throw error
  }
  const writeResult = await writePortfolioSnapshotStore(
    portfolioId,
    normalized.date,
    normalized,
    options
  )
  assertPortfolioSnapshotRemoteWriteSucceeded(writeResult, options)

  return normalized
}

export async function readPortfolioSnapshots(
  portfolioId,
  { fromDate, toDate } = {},
  {
    now = new Date(),
    timeZone = DEFAULT_TIMEZONE,
    includeStorageMeta = false,
    ...storeOptions
  } = {}
) {
  const range =
    isIsoDate(fromDate) && isIsoDate(toDate)
      ? { fromDate, toDate }
      : getDefaultDateRange(now, timeZone)

  const { snapshots: rawSnapshots, storageMeta } = await loadRawSnapshotsWithMeta(
    portfolioId,
    storeOptions
  )

  const bounded = rawSnapshots.filter((snapshot) => snapshot.date <= range.toDate)
  const snapshots = forwardFillSnapshots(bounded, range)
  return includeStorageMeta ? { snapshots, storageMeta } : snapshots
}

function withStorageMeta(result, storageMeta) {
  if (!storageMeta?.degraded) return result
  return {
    ...result,
    degraded: true,
    degradedReason: storageMeta.degradedReason || 'storage_degraded',
    storage: storageMeta,
  }
}

function normalizePricingString(value) {
  return String(value || '').trim()
}

function addCountedSource(sourceCounts, source, sources) {
  const normalized = normalizePricingString(source)
  if (!normalized) return
  const count = Number(sourceCounts?.[normalized])
  if (Number.isFinite(count) && count > 0) sources.add(normalized)
}

export function collectPricingBasis(snapshots = []) {
  const sources = new Set()
  const bases = new Set()
  const missingCodes = new Set()
  let missingMetaCount = 0
  let degradedSnapshotCount = 0

  for (const snapshot of Array.isArray(snapshots) ? snapshots : []) {
    const pricing = snapshot?.pricing
    if (!pricing || typeof pricing !== 'object' || Array.isArray(pricing)) {
      missingMetaCount += 1
      continue
    }

    const sourceCounts = pricing.sourceCounts || {}
    addCountedSource(sourceCounts, pricing.primarySource, sources)
    addCountedSource(sourceCounts, pricing.fallbackSource, sources)
    for (const [source, count] of Object.entries(sourceCounts)) {
      if (source === 'missing') continue
      if (Number(count) > 0) sources.add(source)
    }

    const primaryBasis = normalizePricingString(pricing.primaryBasis)
    if (primaryBasis) bases.add(primaryBasis)
    const fallbackBasis = normalizePricingString(pricing.fallbackBasis)
    const fallbackSource = normalizePricingString(pricing.fallbackSource)
    if (fallbackBasis && fallbackSource && Number(sourceCounts?.[fallbackSource]) > 0) {
      bases.add(fallbackBasis)
    }

    if (pricing.degraded) degradedSnapshotCount += 1
    for (const code of Array.isArray(pricing.missingCodes) ? pricing.missingCodes : []) {
      const normalizedCode = normalizePricingString(code)
      if (normalizedCode) missingCodes.add(normalizedCode)
    }
  }

  const hasKnownBasis = bases.size > 0
  return {
    unadjustedRaw: Array.from(bases).some((basis) => basis.endsWith('-raw')),
    mixedBasis: sources.size > 1 || bases.size > 1 || (hasKnownBasis && missingMetaCount > 0),
    sources: Array.from(sources).sort(),
    bases: Array.from(bases).sort(),
    missingMetaCount,
    missingCodes: Array.from(missingCodes).sort(),
    degraded: degradedSnapshotCount > 0,
    degradedSnapshotCount,
  }
}

export async function calculateMDD(portfolioId, options = {}, deps = {}) {
  const readResult = await readPortfolioSnapshots(portfolioId, options, {
    ...deps,
    includeStorageMeta: true,
  })
  const allSnapshots = readResult.snapshots
  const storageMeta = readResult.storageMeta
  // basis is collected over ALL snapshots so the response still surfaces the
  // degraded/missing provenance for UI transparency.
  const basis = collectPricingBasis(allSnapshots)
  // Preserve pricing coverage for the unavailable response and the non-positive
  // guards below. Positive history exits as cash_flow_unadjusted before history/
  // pricing reason selection because neither complete nor incomplete prices can
  // supply the missing performance basis.
  const pricedSnapshots = allSnapshots.filter(isFullyPricedSnapshot)
  const hasPositiveValue = allSnapshots.some(
    (snapshot) => Number.isFinite(snapshot?.totalValue) && snapshot.totalValue > 0
  )

  // Generic in-window MDD requires a producer-owned, cash-flow-adjusted wealth
  // index. Current snapshots do not have one: totalCost is only the surviving
  // positions' aggregate book cost, not a flow ledger. A field that merely calls
  // itself unit NAV is not sufficient provenance, so this containment release
  // intentionally has no positive-value numeric admission path. A future TWR
  // producer needs its own exact schema, continuity, coverage, and reconciliation
  // contract before calculator support is reopened.
  if (hasPositiveValue) {
    return withStorageMeta(
      {
        mdd: null,
        reason: 'cash_flow_unadjusted',
        snapshots: allSnapshots.length,
        pricedSnapshots: pricedSnapshots.length,
        basis,
      },
      storageMeta
    )
  }

  if (pricedSnapshots.length < MIN_MDD_HISTORY_DAYS) {
    // Distinguish "just started, will accrue by waiting" from "structurally
    // can't be priced". When enough raw history exists but too few days are
    // fully priced, the gap is a pricing-coverage problem (e.g. a warrant-heavy
    // book the close pipeline does not price) that will NOT heal by waiting — so
    // the UI must not show the "N/7 天" accrual narrative.
    const reason =
      allSnapshots.length >= MIN_MDD_HISTORY_DAYS ? 'pricing_incomplete' : 'insufficient_history'
    return withStorageMeta(
      {
        mdd: null,
        reason,
        // `snapshots` stays the raw history count (drives the "N/7 天" accrual
        // copy for the insufficient_history case); `pricedSnapshots` exposes how
        // many were usable so pricing_incomplete can be surfaced honestly.
        snapshots: allSnapshots.length,
        pricedSnapshots: pricedSnapshots.length,
        basis,
      },
      storageMeta
    )
  }

  const zeroPeakSnapshot = pricedSnapshots[0] || null
  return withStorageMeta(
    {
      mdd: null,
      reason: 'zero_peak',
      snapshots: allSnapshots.length,
      pricedSnapshots: pricedSnapshots.length,
      peak: zeroPeakSnapshot?.totalValue ?? 0,
      trough: zeroPeakSnapshot?.totalValue ?? 0,
      peakDate: zeroPeakSnapshot?.date ?? null,
      troughDate: zeroPeakSnapshot?.date ?? null,
      basis,
    },
    storageMeta
  )
}
