import { parseTargetReportDay } from './targetEligibility.js'
import { readTargetEligibility } from './targetEligibility.js'
import { APP_LABELS, APP_STATUS_MESSAGES } from './appMessages.js'
import {
  mergeAnalystReportItems,
  normalizeAnalystReportItem,
  normalizeAnalystReportsStore,
  normalizeReportRefreshMeta,
} from './reportUtils.js'

export function extractStructuredResearchRefreshPlan(payload) {
  if (!payload || typeof payload !== 'object') {
    return { code: '', fundamentals: null, reports: [] }
  }

  return {
    code: String(payload.code || '').trim(),
    fundamentals:
      payload.fundamentals && typeof payload.fundamentals === 'object'
        ? payload.fundamentals
        : null,
    reports: Array.isArray(payload.targets?.reports) ? payload.targets.reports : [],
  }
}

export function getResearchReportText(report) {
  return (Array.isArray(report?.rounds) ? report.rounds : [])
    .map((round, index) => `## Round ${index + 1} ${round?.title || ''}\n${round?.content || ''}`)
    .join('\n\n')
}

export function buildResearchExtractRequest({ report, targetStock, dossier, todayLabel }) {
  return {
    report: {
      code: targetStock.code,
      name: report?.name || targetStock.name,
      date: report?.date || todayLabel,
      text: getResearchReportText(report),
    },
    stock: {
      code: targetStock.code,
      name: targetStock.name,
      price: targetStock.price,
      cost: targetStock.cost,
      qty: targetStock.qty,
    },
    dossier,
  }
}

/**
 * @param {Record<string, any>} [options]
 */
export function buildReportRefreshCandidates({
  holdings = [],
  dossierByCode = new Map(),
  reportRefreshMeta = {},
  newsEvents = [],
  todayRefreshKey = '',
  getEventStockCodes = () => [],
  isClosedEvent = () => false,
  getHoldingMarketValue = () => 0,
} = {}) {
  return (Array.isArray(holdings) ? holdings : [])
    .map((holding) => {
      const dossier = dossierByCode.get(holding.code) || null
      const refreshEntry = reportRefreshMeta?.[holding.code] || {}
      const relatedEvents = (Array.isArray(newsEvents) ? newsEvents : []).filter(
        (event) => getEventStockCodes(event).includes(holding.code) && !isClosedEvent(event)
      )
      const targetRead = readTargetEligibility(dossier || { code: holding.code, position: holding })
      const targetStatus =
        targetRead.contributions.length === 0 &&
        targetRead.aggregate &&
        targetRead.freshness === 'stale'
          ? 'fresh'
          : targetRead.freshness
      const analystStatus = dossier?.freshness?.analyst || 'missing'
      const score =
        (targetStatus === 'missing' ? 5 : targetStatus === 'stale' ? 3 : 0) +
        (analystStatus === 'missing' ? 4 : analystStatus === 'stale' ? 2 : 0) +
        (relatedEvents.length > 0 ? 2 : 0)

      return {
        holding,
        score,
        targetStatus,
        analystStatus,
        relatedEvents,
        checkedToday: refreshEntry.checkedDate === todayRefreshKey,
      }
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      // ROOT (missing-price boundary · X4 P2): getHoldingMarketValue now returns null for an
      // unpriced holding; `null - n` would coerce it to marketValue 0 and mis-order the queue.
      // Sort unknown market value last instead.
      const av = getHoldingMarketValue(a.holding)
      const bv = getHoldingMarketValue(b.holding)
      if (av == null && bv == null) return 0
      if (av == null) return 1
      if (bv == null) return -1
      return bv - av
    })
}

/**
 * Select the report-refresh targets to actually run, applying the daily de-dup gate.
 *
 * SWEEP-16 R2 (#24): this runs at the START of a refresh, BEFORE mergeReportRefreshMetaStore's
 * rollover reset can clean the store. So it must date-scope `__daily.processedCodes` itself — a stored
 * accumulator from a PRIOR day (`dailyMeta.date !== todayRefreshKey`) must NOT suppress today's first
 * refresh of yesterday's codes. When no day key is known (todayRefreshKey falsy), fall back to the raw
 * accumulator (processedCodes is then the only same-run de-dup, matching legacy behaviour).
 *
 * @param {{
 *   candidates?: Array<{ holding?: { code?: string }, checkedToday?: boolean }>,
 *   dailyMeta?: { date?: string | null, processedCodes?: string[] } | null,
 *   todayRefreshKey?: string,
 *   force?: boolean,
 *   limit?: number,
 * }} [options]
 */
export function selectReportRefreshTargets({
  candidates,
  dailyMeta,
  todayRefreshKey = '',
  force = false,
  limit,
} = {}) {
  const list = Array.isArray(candidates) ? candidates : []
  const dailyAccumulatorIsCurrent = !todayRefreshKey || dailyMeta?.date === todayRefreshKey
  const processedCodes = new Set(
    dailyAccumulatorIsCurrent && Array.isArray(dailyMeta?.processedCodes)
      ? dailyMeta.processedCodes
      : []
  )
  const filtered = list.filter(
    (item) => force || (!item?.checkedToday && !processedCodes.has(item?.holding?.code))
  )
  return Number.isFinite(limit) ? filtered.slice(0, limit) : filtered
}

export function mergeAnalystReportBatchStore(
  store,
  code,
  payload,
  { nowIso = new Date().toISOString() } = {}
) {
  const normalizedCode = String(code || '').trim()
  if (!normalizedCode || !payload || typeof payload !== 'object') {
    return { nextStore: normalizeAnalystReportsStore(store), incomingItems: [] }
  }

  const current = normalizeAnalystReportsStore(store)
  const existing = current[normalizedCode] || {
    items: [],
    latestPublishedAt: null,
    latestTargetAt: null,
    lastCheckedAt: null,
  }
  const incomingItems = Array.isArray(payload.items)
    ? payload.items.map(normalizeAnalystReportItem).filter(Boolean)
    : []
  const mergedItems = mergeAnalystReportItems(existing.items, incomingItems)
  const latestPublishedAt = mergedItems[0]?.publishedAt || existing.latestPublishedAt || null
  const latestTargetItem = mergedItems.find((item) => Number.isFinite(item?.target))
  const fetchedAt = payload.fetchedAt || nowIso

  return {
    incomingItems,
    fetchedAt,
    nextStore: {
      ...current,
      [normalizedCode]: {
        items: mergedItems,
        latestPublishedAt,
        latestTargetAt: latestTargetItem?.publishedAt || existing.latestTargetAt || null,
        lastCheckedAt: fetchedAt,
      },
    },
  }
}

/**
 * @param {any} store
 * @param {{
 *   code?: string,
 *   todayRefreshKey?: string,
 *   fetchedAt?: string,
 *   changed?: boolean,
 *   errorMessage?: string,
 *   errorStatus?: any,
 *   items?: any[],
 *   newCount?: number,
 *   targetResult?: any,
 * }} [options]
 */
export function mergeReportRefreshMetaStore(
  store,
  {
    code,
    todayRefreshKey,
    fetchedAt = new Date().toISOString(),
    changed = false,
    errorMessage = '',
    errorStatus = null,
    items = [],
    newCount = 0,
    targetResult = null,
  } = {}
) {
  const normalizedCode = String(code || '').trim()
  const current = normalizeReportRefreshMeta(store)
  if (!normalizedCode) return current

  // SWEEP-16 (#24): reset the daily accumulator on day rollover. When todayRefreshKey advances to a new
  // day, the prior day's processedCodes must NOT carry over — otherwise yesterday's codes are treated as
  // "already processed today" and suppress today's auto-refresh. Same-day per-code dedup is handled
  // separately by the date-scoped checkedDate/checkedToday fields, so dropping cross-day carry is safe.
  const isNewDay = Boolean(todayRefreshKey) && todayRefreshKey !== current.__daily?.date
  const priorProcessed = isNewDay ? [] : current.__daily?.processedCodes || []
  // SWEEP-24 (#58): a FAILED refresh (errorMessage set — e.g. a corrupt/truncated 2xx body that
  // fetchJsonWithTimeout now re-throws instead of swallowing to {}) must NOT be marked "processed/checked
  // today". Otherwise the day-dedup (processedCodes + checkedDate → selectReportRefreshTargets) suppresses
  // the code from the day's remaining auto-refreshes — the exact retry-poisoning the #58 fix set out to
  // avoid. Keep the failure metadata (lastStatus:'failed', errorMessage) for display, but leave the code
  // eligible for retry: don't add it to processedCodes and don't stamp checkedDate=today.
  const isFailure = Boolean(errorMessage)
  const nextProcessed = isFailure
    ? priorProcessed.slice(-20)
    : Array.from(new Set([...priorProcessed, normalizedCode])).slice(-20)

  return {
    ...current,
    __daily: {
      date: todayRefreshKey || current.__daily?.date || null,
      processedCodes: nextProcessed,
      runCount: isNewDay ? 1 : (current.__daily?.runCount || 0) + 1,
      lastRunAt: fetchedAt,
    },
    [normalizedCode]: {
      lastCheckedAt: fetchedAt,
      lastChangedAt: changed ? fetchedAt : current[normalizedCode]?.lastChangedAt || null,
      lastStatus: errorMessage ? 'failed' : changed ? 'updated' : 'unchanged',
      lastMessage:
        errorMessage ||
        (changed
          ? APP_STATUS_MESSAGES.reportRefreshUpdated(newCount)
          : APP_STATUS_MESSAGES.reportRefreshNoChanges),
      errorStatus,
      ...(targetResult ? { targetResult } : {}),
      lastHashes: Array.isArray(items)
        ? items.map((item) => item.id || item.hash).filter(Boolean)
        : current[normalizedCode]?.lastHashes || [],
      // Failure: preserve the prior checkedDate (do NOT stamp today) so checkedToday stays false → retryable.
      checkedDate: isFailure
        ? current[normalizedCode]?.checkedDate || null
        : todayRefreshKey || null,
    },
  }
}

export function buildAnalystTargetUpserts(code, items, _options = {}) {
  const normalizedCode = String(code || '').trim()
  if (!normalizedCode) return []
  return (Array.isArray(items) ? items : [])
    .filter((item) => Number.isFinite(item?.target) && item.target > 0)
    .map((item) => ({
      ...item,
      code: normalizedCode,
      firm: item.firm || item.source || APP_LABELS.publicReportSource,
      target: item.target,
      // publishedAt is a news day, not report-date evidence.
      date: parseTargetReportDay(item.date),
      sourceUrl: item.sourceUrl || item.source_url || item.url || null,
    }))
}
