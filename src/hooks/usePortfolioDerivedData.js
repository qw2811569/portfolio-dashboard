import { POST_CLOSE_SYNC_MINUTES } from '../constants.js'
import { completionBook, readCompletionFinancialErrors } from '../lib/holdingCompletion.js'
import { useHoldingCompletion } from './useHoldingCompletion.js'
import { mergeFinmindHistory } from '../lib/finmindHistory.js'
import {
  confirmedMetricField,
  metricHoldingsFromSelection,
  effectiveMetricHoldings,
} from '../lib/dashboardMetricMeaning.js'
import { dedupeTargetObservations, projectTargetConflicts } from '../lib/targetReportMerge.js'
import {
  parseTargetReportDay,
  readTargetEligibility,
  formatTargetReportDay,
  resolveTargetPriceAsOf,
} from '../lib/targetEligibility.js'
import {
  buildPortfolioHeadlineDisplay,
  headlineTargetSession,
} from '../lib/portfolioHeadlineEnvelope.js'
import { projectPortfolioOverviewSnapshot } from './usePortfolioReadingsRuntime.js'
import { useMemo, useEffect, useRef, useState } from 'react'
import { fetchStockDossierDataState } from '../lib/dataAdapters/finmindAdapter.js'
import { fetchCronTargets, isCronTargetUsable } from '../lib/dataAdapters/cronTargetsAdapter.js'
import { normalizeDataError } from '../lib/dataError.js'
import { mapFinMindToFundamentals } from '../lib/dataAdapters/finmindFundamentalsMapper.js'
import { mapFinMindToPerBandTargets } from '../lib/dataAdapters/finmindTargetsMapper.js'
import { computeFreshnessGrade, parseFlexibleDate } from '../lib/dateUtils.js'
import { isSkippedTargetPriceInstrumentType } from '../lib/instrumentTypes.js'
import { classifyStock, mergeClassification } from '../lib/stockClassifier.js'
import { countPendingEventsForToday } from '../lib/eventUtils.js'
import { buildReportRefreshCandidates } from '../lib/reportRefreshRuntime.js'
import {
  buildThesisByCode,
  mergeThesesIntoHoldingDossiers,
  normalizeFundamentalsEntry,
} from '../lib/dossierUtils.js'
import { formatAsOfMonthDay } from '../lib/asOfPresentation.js'
import { isMarketDateForClock, normalizeTradingDayKey } from '../lib/datetime.js'
import { areAllStopLossQuotesStale, isStopLossTriggered } from '../lib/stopLossState.js'
import { isMarketDateFallback, isTradingDay } from '../lib/market.js'
import { publicErrorMessage } from '../lib/safeErrorMessage.js'
import { formatStaleBadgeRelativeLabel } from '../lib/staleBadge.js'
import { resolveViewMode, isViewModeEnabled } from '../lib/viewModeContract.js'
import { normalizeWatchlist, projectWatchlistQuote } from '../lib/watchlistUtils.js'
import { getHoldingDisplayMetric, isInvalidQtyLike } from '../lib/holdingDisplayMetrics.js'
import { calculateHoldingCostBasis, calculateHoldingMarketValue } from '../lib/holdingMath.js'
import { readHoldingRowCode } from '../lib/holdings.js'
import { parseFormattedNumber, toNullableNumber } from '../lib/numericUtils.js'
import {
  hydrateLegacyPriceCache,
  isLiveIntradayForDay,
  isQuoteProvenClose,
  readDayValuation,
  readHoldingPriceDays,
} from '../lib/dayValuation.js'

function compareNullableMetricDesc(left, right, field) {
  const leftMetric = getHoldingDisplayMetric(left)
  const rightMetric = getHoldingDisplayMetric(right)
  const leftValue = leftMetric[field]
  const rightValue = rightMetric[field]
  const leftHasValue = leftValue != null && Number.isFinite(leftValue)
  const rightHasValue = rightValue != null && Number.isFinite(rightValue)
  if (!leftHasValue && !rightHasValue) return 0
  if (!leftHasValue) return 1
  if (!rightHasValue) return -1
  return rightValue - leftValue
}

function readMostRecentParsedTime(values = []) {
  let mostRecent = null
  const source = Array.isArray(values) ? values : [values]
  for (const value of source) {
    const parsed = parseFlexibleDate(value)
    if (!parsed) continue
    const time = parsed.getTime()
    if (!Number.isFinite(time)) continue
    if (mostRecent == null || time > mostRecent) mostRecent = time
  }
  return mostRecent
}

function hasNewerParsedDate(candidateDates = [], currentDates = []) {
  const candidateTime = readMostRecentParsedTime(candidateDates)
  if (candidateTime == null) return false
  const currentTime = readMostRecentParsedTime(currentDates)
  return currentTime == null || candidateTime > currentTime
}

function newestTargetAggregate(...candidates) {
  return candidates.filter(Boolean).reduce((selected, candidate) => {
    const day = parseTargetReportDay(candidate.rateDate)
    const selectedDay = parseTargetReportDay(selected?.rateDate)
    return !selected || (day && (!selectedDay || day > selectedDay)) ? candidate : selected
  }, null)
}

function buildTargetEnrichmentState(
  d,
  {
    cronSnapshot = null,
    fm = null,
    fallbackDossier = null,
    fallbackTargets = [],
    fallbackTargetsEntry = null,
    now = new Date(),
    includePerBand = true,
    includeFallback = true,
  } = {}
) {
  const hasExistingTargets = Array.isArray(d?.targets) && d.targets.length > 0
  let nextTargets = d?.targets
  let nextTargetSource = d?.targetSource || (hasExistingTargets ? 'seed' : null)
  let nextTargetAggregate = newestTargetAggregate(
    d?.targetAggregate,
    fallbackDossier?.targetAggregate
  )

  let usedCronTarget = false
  if (cronSnapshot && isCronTargetUsable(cronSnapshot, { now })) {
    const cronReports = Array.isArray(cronSnapshot?.targets?.reports)
      ? cronSnapshot.targets.reports
      : []
    const cronAggregate =
      cronSnapshot?.targets?.aggregate &&
      typeof cronSnapshot.targets.aggregate === 'object' &&
      !Array.isArray(cronSnapshot.targets.aggregate)
        ? cronSnapshot.targets.aggregate
        : null
    const cronMean = toNullableNumber(cronAggregate?.meanTarget)
    const cronMedian = toNullableNumber(cronAggregate?.medianTarget)
    const hasCronAggregateValue =
      (cronMean != null && cronMean > 0) || (cronMedian != null && cronMedian > 0)
    if (cronReports.length > 0) {
      nextTargets = dedupeTargetObservations(
        [...(Array.isArray(d?.targets) ? d.targets : []), ...cronReports],
        d?.code
      )
      usedCronTarget = true
    }
    if (cronAggregate) {
      nextTargetAggregate = newestTargetAggregate(nextTargetAggregate, cronAggregate)
    }
    if (cronReports.length > 0 || hasCronAggregateValue) {
      usedCronTarget = true
      if (!Array.isArray(nextTargets)) nextTargets = []
      nextTargetSource =
        nextTargetSource || String(cronSnapshot?.targets?.source || '').trim() || 'analyst'
    }
  }

  if (!hasExistingTargets && !usedCronTarget && nextTargets === d?.targets) {
    const perBand = includePerBand && fm ? mapFinMindToPerBandTargets(fm, { code: d?.code }) : null
    if (perBand && perBand.reports.length > 0) {
      nextTargets = perBand.reports
      nextTargetSource = 'per-band'
    } else if (includeFallback && fallbackTargets.length > 0) {
      nextTargets = fallbackTargets
      nextTargetSource =
        fallbackDossier?.targetSource ||
        String(fallbackTargetsEntry?.source || '').trim() ||
        'snapshot'
      nextTargetAggregate = newestTargetAggregate(
        nextTargetAggregate,
        fallbackTargetsEntry?.aggregate
      )
    }
  }

  if (!Array.isArray(nextTargets) && nextTargetAggregate) nextTargets = []

  const eligibility = readTargetEligibility(
    projectTargetConflicts({ ...d, targets: nextTargets, targetAggregate: nextTargetAggregate }),
    { today: now }
  )
  return {
    targetPresence: eligibility.targetPresence,
    targets: nextTargets,
    targetAggregate: nextTargetAggregate,
    targetSource: nextTargetSource,
    targetsFreshness: eligibility.freshness,
  }
}

function appendSnapshotFallbackNote(note = '', snapshotDate = '') {
  const fallbackNote = snapshotDate ? `snapshot fallback=${snapshotDate}` : 'snapshot fallback'
  return [String(note || '').trim(), fallbackNote].filter(Boolean).join(' | ')
}

function resolveFallbackTargetsEntry(fallbackSnapshot = null) {
  if (!fallbackSnapshot || typeof fallbackSnapshot !== 'object') return null
  if (fallbackSnapshot.targetsEntry && typeof fallbackSnapshot.targetsEntry === 'object') {
    return fallbackSnapshot.targetsEntry
  }
  return null
}

function resolveFallbackTargetReports(fallbackSnapshot = null) {
  const dossierTargets = Array.isArray(fallbackSnapshot?.dossier?.targets)
    ? fallbackSnapshot.dossier.targets
    : []
  if (dossierTargets.length > 0) return dossierTargets

  const targetsEntry = resolveFallbackTargetsEntry(fallbackSnapshot)
  return Array.isArray(targetsEntry?.reports) ? targetsEntry.reports : []
}

function toDateMillis(value) {
  const text = String(value || '').trim()
  if (!text) return null
  const parsed = Date.parse(text.replace(/\//g, '-'))
  return Number.isFinite(parsed) ? parsed : null
}

function pickLatestTimestamp(values = []) {
  let latestValue = null
  let latestMs = -Infinity

  for (const value of Array.isArray(values) ? values : []) {
    const normalized = String(value || '').trim()
    if (!normalized) continue
    const ms = toDateMillis(normalized)
    if (ms == null) {
      if (!latestValue) latestValue = normalized
      continue
    }
    if (ms >= latestMs) {
      latestMs = ms
      latestValue = normalized
    }
  }

  return latestValue || null
}

// PR-B (2026-05-26): per-dataset enrichment gate (replaces `!d.finmind`).
// Returns true when the dossier is missing the FinMind object entirely
// OR is missing one of the critical drawer datasets. Rationale + scope
// rules see usage site in the enrichment `useEffect`.
// Exported for direct unit testing of the gate logic.
export const REQUIRED_FINMIND_DATASETS = Object.freeze(['institutional', 'valuation', 'revenue'])

// PR-B R2 (Codex PR-B R1 P1): when a code legitimately has empty
// institutional / valuation / revenue, the gate would re-attempt on
// every mount and burn FinMind quota. Per-code attempt timestamps
// (kept in `enrichmentAttemptRef`) suppress retries within this
// window unless the user explicitly triggers a refresh.
export const ENRICHMENT_RETRY_TTL_MS = 30 * 60 * 1000 // 30 min

// PR-B R6 (Codex R2 P1 #5): transient FinMind failure (timeout,
// quota, auth) should NOT lock the code out for the full 30
// minutes — backend recovery within a few minutes is common.
// When a fetch resolves with a degraded result (err or empty
// arrays for required datasets), use this shorter TTL so the
// retry can fire much sooner. Successful fetches still earn
// the full 30-min lockout (no quota burn on legit empties).
export const ENRICHMENT_FAILURE_RETRY_TTL_MS = 3 * 60 * 1000 // 3 min

// Holdings perf Item 2 (Codex R1 + Qwen R3 reconciled to C · Top-N by
// holding value): the first wave enriches only the active drawer code
// plus the top-N most valuable holdings so dashboard widgets that read
// `dossier.finmind.institutional` (anxiety x3 et al.) populate from the
// highest-weight positions within seconds instead of waiting for the
// full portfolio queue to drain. The deferred wave runs ~5s later so
// first-wave commits get a clean render window before the rest fan out.
export const PRIORITY_BACKGROUND_ENRICHMENT_LIMIT = 3
export const DEFERRED_ENRICHMENT_DELAY_MS = 5000

function getHoldingValueForCode(D, code) {
  const row = Array.isArray(D) ? D.find((d) => d?.code === code) : null
  if (!row) return 0
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const qty = Number(row.qty) || 0
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const price = Number(row.price ?? row.cost) || 0
  return row.price != null
    ? calculateHoldingMarketValue(price, qty)
    : calculateHoldingCostBasis(price, qty)
}

export function sortCodesByHoldingValueDesc(D, codes) {
  if (!Array.isArray(codes) || codes.length === 0) return []
  const valueByCode = new Map()
  for (const code of codes) {
    valueByCode.set(code, getHoldingValueForCode(D, code))
  }
  return [...codes].sort((a, b) => {
    const va = valueByCode.get(a) ?? 0
    const vb = valueByCode.get(b) ?? 0
    if (vb !== va) return vb - va
    return String(a).localeCompare(String(b))
  })
}

function hasUsableDatasetArray(value) {
  return Array.isArray(value) && value.length > 0
}

export function needsFinmindEnrichment(dossier) {
  if (!dossier || typeof dossier !== 'object') return true
  const finmind = dossier.finmind
  if (!finmind || typeof finmind !== 'object') return true
  for (const key of REQUIRED_FINMIND_DATASETS) {
    if (!hasUsableDatasetArray(finmind[key])) return true
  }
  return false
}

/**
 * PR-B R5 (Codex R2 P0): returns the list of REQUIRED dataset keys
 * that are missing/empty in the dossier. Used to scope the
 * `fetchStockDossierDataState` fan-out so a partial-finmind dossier
 * only fetches the actually-missing datasets instead of the full
 * 12-dataset plan. Empty array means "fetch nothing" (dossier is
 * complete); null means "fetch everything" (no finmind at all yet).
 *
 * @param {{ finmind?: any }} dossier
 * @returns {string[] | null}
 */
export function missingRequiredFinmindDatasets(dossier) {
  if (!dossier || typeof dossier !== 'object') return null
  const finmind = dossier.finmind
  if (!finmind || typeof finmind !== 'object') return null
  const missing = []
  for (const key of REQUIRED_FINMIND_DATASETS) {
    if (!hasUsableDatasetArray(finmind[key])) missing.push(key)
  }
  return missing
}

/**
 * Wave 1 (Codex Round 12 LGTM v4 review-loop iteration): three-state
 * `datasetKeys` contract preserved verbatim in the fetchOptions object
 * passed to `fetchStockDossierDataState`. Exported so the contract
 * can be mutation-tested directly without rebuilding the production
 * shape in the test harness.
 *
 *   `null`         → fetchOptions omits `datasetKeys` (caller wants full plan)
 *   `[]`           → fetchOptions includes `datasetKeys: []` (caller wants
 *                    empty plan — `fetchStockDossierDataState` honors this
 *                    as "fetch nothing", per `finmindMethods.js:387-408`)
 *   `[k1, k2, …]`  → fetchOptions includes `datasetKeys: [k1, k2, …]`
 *
 * Pre-v4 the inline snippet `datasetKeys && datasetKeys.length > 0 ?
 * { datasetKeys } : {}` collapsed `[]` to `{}`, which the adapter
 * interprets as "fetch everything", violating the documented "empty
 * array = fetch nothing" contract on `missingRequiredFinmindDatasets`.
 *
 * `cacheOk: true` opts into the existing route day-cache + exact-range
 * server cache (`api/finmind.js:1266-1300`). Day-cache stitches
 * per-day files for institutional / valuation / margin
 * (`api/finmind.js:55-61`) so warm-cache hits skip the slow TWSE
 * per-day fan-out. The route's publish-window guard still bypasses
 * cache for today-inclusive ranges inside the institutional publish
 * uncertainty window (16:30-17:30 TPE), so this flag is safe for
 * cold drawer opens that fall in that window — they fall through to
 * upstream as before.
 *
 * @param {string[] | null} datasetKeys
 * @returns {{ cacheOk: true, datasetKeys?: string[] }}
 */
export function buildDossierFetchOptions(datasetKeys) {
  return {
    cacheOk: true,
    ...(datasetKeys === null ? {} : { datasetKeys }),
  }
}

// PR-B R2 (Codex PR-B R1 P0): active drawer code wins enrichment
// priority. Reads `?stock=` from URL so the drawer the user just
// opened gets its data first, instead of waiting on unrelated
// portfolio codes.
// PR-B R3 (Codex PR-B R2 P1 #4): also recognize `?drawer=` URL alias.
// `src/hooks/useAppShellUiState.js:55-58` treats `drawer` as
// equivalent to `stock` for canonical capture state.
// PR-B R4 (Codex PR-B R3 P2): match canonical UI precedence
// (`drawer || stock`). Pre-R4 this hook preferred `stock` while
// `useAppShellUiState` preferred `drawer` — so `?stock=2330&drawer=2313`
// would open the 2313 drawer (canonical UI) but prioritize 2330's
// enrichment (this hook). One subsystem fetched the wrong code.
function readActiveDrawerStockCode() {
  if (typeof window === 'undefined' || !window.location) return ''
  try {
    const params = new URLSearchParams(window.location.search || '')
    const drawer = String(params.get('drawer') || '').trim()
    if (drawer) return drawer
    return String(params.get('stock') || '').trim()
  } catch {
    return ''
  }
}

function resolveFallbackUpdatedAt(fallbackSnapshot = null) {
  const latestTargetDate = pickLatestTimestamp(
    resolveFallbackTargetReports(fallbackSnapshot).map((report) =>
      String(report?.date || '').trim()
    )
  )

  return pickLatestTimestamp([
    fallbackSnapshot?.updatedAt,
    fallbackSnapshot?.dossier?.fundamentals?.updatedAt,
    fallbackSnapshot?.fundamentals?.updatedAt,
    resolveFallbackTargetsEntry(fallbackSnapshot)?.updatedAt,
    latestTargetDate,
    fallbackSnapshot?.exportedAt,
    fallbackSnapshot?.snapshotDate,
  ])
}

function buildStaleRefreshCopy(updatedAt, { now = new Date() } = {}) {
  const ageLabel = formatStaleBadgeRelativeLabel(updatedAt, { now })
  if (!ageLabel) return ''
  return `這裡的數字是 ${ageLabel} · 現在的盤還沒拉到。`
}

function normalizeRiskSlice(value = null, fallbackSource = null) {
  if (Array.isArray(value)) {
    return {
      active: value,
      source: value.provenance || fallbackSource || null,
    }
  }

  if (!value || typeof value !== 'object') return null

  const active = Array.isArray(value.active)
    ? value.active
    : Array.isArray(value.rows)
      ? value.rows
      : Array.isArray(value.data)
        ? value.data
        : []

  return {
    active,
    source: value.source || value.provenance || active.provenance || fallbackSource || null,
  }
}

function resolveDossierRiskSlice({
  fm = null,
  fmState = null,
  fallbackDossier = null,
  currentRisk = null,
} = {}) {
  return (
    normalizeRiskSlice(fm?.risk, fmState?.datasets?.risk?.provenance) ||
    normalizeRiskSlice(fallbackDossier?.risk) ||
    normalizeRiskSlice(currentRisk) || { active: [], source: null }
  )
}

export function usePortfolioDerivedData({
  portfolioReadings,
  datasetPortfolioId = null,
  holdings,
  watchlist,
  sortBy,
  holdingDossiers,
  targets,
  fundamentals,
  analystReports,
  theses,
  newsEvents,
  researchHistory,
  strategyBrain,
  marketPriceCache,
  marketPriceSync,
  activePortfolioId,
  portfolioSummaries,
  portfolioSwitching = false,
  switchingToPortfolioId = '',
  viewMode: appViewMode,
  currentUser,
  portfolioNotes,
  reportRefreshMeta,
  runtimeTaipeiClock = null,
  helpers,
  constants,
}) {
  const completionScope = completionBook(portfolioReadings, activePortfolioId).scope
  const {
    normalizeHoldingDossiers,
    buildHoldingDossiers,
    getHoldingMarketValue,
    applyMarketQuotesToHoldings,
    clonePortfolioNotes,
    normalizeNewsEvents,
    getEventStockCodes,
    isClosedEvent,
    parseFlexibleDate,
    todayStorageDate,
    formatDateToStorageDate,
    getTaipeiClock,
  } = helpers
  const { OWNER_PORTFOLIO_ID, PORTFOLIO_VIEW_MODE, OVERVIEW_VIEW_MODE, STOCK_META } = constants
  const effectiveCurrentUser = currentUser || OWNER_PORTFOLIO_ID

  const H = useMemo(() => {
    const rows = Array.isArray(holdings) ? holdings : []
    const priceDays = readHoldingPriceDays(rows, marketPriceCache, marketPriceSync)
    return rows.map((holding) => {
      const asOf = priceDays.get(holding.code)
      return asOf ? { ...holding, asOf } : holding
    })
  }, [holdings, marketPriceCache, marketPriceSync])
  const activePortfolio = useMemo(
    () =>
      (Array.isArray(portfolioSummaries) ? portfolioSummaries : []).find(
        (portfolio) => portfolio?.id === activePortfolioId
      ) || { id: activePortfolioId, isOwner: activePortfolioId === OWNER_PORTFOLIO_ID },
    [portfolioSummaries, activePortfolioId, OWNER_PORTFOLIO_ID]
  )
  const viewMode = useMemo(() => {
    const activeMode = resolveViewMode({
      portfolio: activePortfolio,
      currentUser: effectiveCurrentUser,
    })
    if (portfolioSwitching && switchingToPortfolioId) {
      const targetPortfolio = (Array.isArray(portfolioSummaries) ? portfolioSummaries : []).find(
        (portfolio) => portfolio?.id === switchingToPortfolioId
      ) || {
        id: switchingToPortfolioId,
        isOwner: switchingToPortfolioId === OWNER_PORTFOLIO_ID,
      }
      if (
        resolveViewMode({
          portfolio: targetPortfolio,
          currentUser: effectiveCurrentUser,
        }) === 'insider-compressed'
      ) {
        return 'insider-compressed'
      }
    }
    return activeMode
  }, [
    activePortfolio,
    effectiveCurrentUser,
    OWNER_PORTFOLIO_ID,
    portfolioSummaries,
    portfolioSwitching,
    switchingToPortfolioId,
  ])
  const coverageState = viewMode === 'insider-compressed' ? 'aggregate-only' : 'full'
  const thesisByCode = useMemo(() => buildThesisByCode(theses), [theses])
  const currentNewsEvents = useMemo(
    () => (Array.isArray(newsEvents) ? newsEvents : []),
    [newsEvents]
  )

  const todayMarketClock =
    runtimeTaipeiClock && typeof runtimeTaipeiClock === 'object'
      ? runtimeTaipeiClock
      : getTaipeiClock(new Date())
  const valuationClockDay = todayMarketClock.marketDate
  const valuationClockAfterClose = todayMarketClock.minutes >= POST_CLOSE_SYNC_MINUTES
  const valuationClock = useMemo(
    () => ({
      marketDate: valuationClockDay,
      minutes: valuationClockAfterClose ? POST_CLOSE_SYNC_MINUTES : 0,
    }),
    [valuationClockDay, valuationClockAfterClose]
  )

  const W = useMemo(() => {
    const watchlistRows = normalizeWatchlist(watchlist)
    // Hydrate with the same entry point as holdings/dayValuation so unconfirmed
    // or unanswered rows match immediately after sync and after a full reload.
    const hydratedCache = hydrateLegacyPriceCache(marketPriceCache, marketPriceSync)
    // Quote and date must come from the same persisted cache envelope. A price
    // without its own marketDate cannot borrow the sync record's date and pose
    // as a dated close.
    const marketAsOf = normalizeTradingDayKey(hydratedCache?.marketDate)

    return watchlistRows
      .map((item) => {
        const quote = hydratedCache?.prices?.[item.code] || null
        const quoteAsOf =
          normalizeTradingDayKey(quote?.asOf) || (quote?.unconfirmed ? null : marketAsOf)
        const provenClose = Boolean(
          quote &&
          !quote.unconfirmed &&
          quoteAsOf &&
          isQuoteProvenClose(quote, quoteAsOf, hydratedCache)
        )
        const liveIntraday = Boolean(
          quote &&
          !quote.unconfirmed &&
          quoteAsOf &&
          !provenClose &&
          isLiveIntradayForDay(quoteAsOf, valuationClock)
        )
        if (!provenClose && !liveIntraday) {
          return projectWatchlistQuote(item, {
            quote: null,
            asOf: null,
            asOfIsFallback: false,
          })
        }
        return projectWatchlistQuote(item, {
          quote,
          asOf: quoteAsOf,
          isIntraday: liveIntraday,
          asOfIsFallback: isMarketDateFallback(quoteAsOf, marketPriceSync?.serverToday),
        })
      })
      .filter(Boolean)
  }, [watchlist, marketPriceCache, marketPriceSync, valuationClock])

  const D = useMemo(() => {
    const normalized = normalizeHoldingDossiers(holdingDossiers)
    if (normalized.length > 0) {
      return mergeThesesIntoHoldingDossiers(normalized, thesisByCode)
    }
    return buildHoldingDossiers({
      holdings: H,
      watchlist: W,
      targets,
      fundamentals,
      analystReports,
      theses,
      newsEvents: currentNewsEvents,
      researchHistory,
      strategyBrain,
      marketPriceCache,
      marketPriceSync,
      stockMeta: STOCK_META,
    })
  }, [
    holdingDossiers,
    H,
    W,
    targets,
    fundamentals,
    analystReports,
    thesisByCode,
    theses,
    currentNewsEvents,
    researchHistory,
    strategyBrain,
    marketPriceCache,
    marketPriceSync,
    STOCK_META,
    normalizeHoldingDossiers,
    buildHoldingDossiers,
  ])

  // FinMind 數據充實：異步載入籌碼/估值/營收數據（best-effort，失敗不影響主流程）
  const [enrichedDossiers, setEnrichedDossiers] = useState(/** @type {typeof D | null} */ (null))

  // Stable dependency for the enrichment effect. D itself rebuilds every time
  // marketPriceCache ticks (price refresh), which caused the enrichment effect
  // to cancel and restart repeatedly, never completing. Live diagnostic probe
  // observed 7+ effect fires in 50 seconds with 0 resolutions. Keying the
  // effect on the sorted joined code list makes it only re-fire when holdings
  // are added or removed — not every render. Verified via playwright diag
  // that with this dep the effect fires exactly once and resolves cleanly.
  const codesToEnrichKey = useMemo(
    () =>
      D.map((d) => d.code)
        .sort()
        .join(','),
    [D]
  )

  // PR-B R2 (Codex PR-B R1 P1): track per-code attempt times so legit
  // empty datasets don't burn quota on every remount. Cleared when
  // user navigates away (component unmount).
  const enrichmentAttemptRef = useRef(new Map())
  // PR-B R11: stamp TTL only at COMMIT (success or failure), not at
  // fetch LAUNCH. Pre-R11 the optimistic launch stamp survived
  // effect cancellation (URL change → activeStockCode change →
  // effect re-fires before the in-flight fetch settled), so the
  // next effect filtered the cancelled code via TTL and never
  // re-enriched it. The user opened 2313's drawer and the
  // institutional / revenue datasets never reached the dossier
  // because the URL-change cancel landed mid-fetch. Now only
  // committed outcomes earn the retry-suppression lockout;
  // cancelled fetches leave no TTL stamp so the next effect
  // picks them back up. Brief concurrent double-fetches under
  // rapid renders are accepted as the cost of correctness.

  // PR-B R3 (Codex PR-B R2 P1 #3): reset cached enrichment + TTL on
  // portfolio switch. Pre-R3 the overlay preferred cached enrichment
  // over the new portfolio's base dossier, so switching from
  // portfolio-A (had 2330) to portfolio-B (also has 2330) showed
  // portfolio-A's stale targets/freshness for the SAME code. The
  // effect deps were `[codesToEnrichKey, activeStockCode]` and
  // missed `activePortfolioId`.
  useEffect(() => {
    setEnrichedDossiers(null)
    enrichmentAttemptRef.current = new Map()
  }, [activePortfolioId])

  // PR-B R2 (Codex PR-B R1 P0): active-code priority — the drawer the
  // user just opened gets its enrichment first, then other codes fire
  // in parallel. Active code reflects URL `?stock=` so route changes
  // automatically reprioritize.
  const activeStockCode = readActiveDrawerStockCode()

  // PR-B R2 (Codex PR-B R1 P0): builder extracted so per-code commit
  // can call it independently (was inline `D.map(...)` with batch wait).
  // Takes the current dossier `d` + the per-code fetch result envelope
  // + a `now` Date for deterministic freshness grading. Pure function;
  // no React state mutation here — caller commits.
  const buildEnrichedDossierEntry = (
    d,
    { fmState, cronSnapshot, targetFetchError, underlying, now }
  ) => {
    const fallbackSnapshot = fmState?.fallbackSnapshot || null
    const fallbackDossier =
      fallbackSnapshot?.dossier && typeof fallbackSnapshot.dossier === 'object'
        ? fallbackSnapshot.dossier
        : null
    const fallbackFundamentals = normalizeFundamentalsEntry(
      fallbackSnapshot?.fundamentals || fallbackDossier?.fundamentals || null
    )
    const fallbackTargetsEntry = resolveFallbackTargetsEntry(fallbackSnapshot)
    const fallbackTargets = resolveFallbackTargetReports(fallbackSnapshot)
    const fallbackUpdatedAt = resolveFallbackUpdatedAt(fallbackSnapshot)
    const fallbackStaleCopy = buildStaleRefreshCopy(
      fallbackUpdatedAt || fallbackFundamentals?.updatedAt,
      { now }
    )
    const finmindDegraded = fmState?.error?.reason
      ? {
          reason: fmState.error.reason,
          message: publicErrorMessage(fmState.error, 'FinMind 資料暫時無法更新。'),
          fallbackAt: fallbackUpdatedAt || fmState.error.fallbackAt || null,
          snapshotDate: fallbackSnapshot?.snapshotDate || fmState.error.snapshotDate || null,
          fallbackAgeLabel: formatStaleBadgeRelativeLabel(
            fallbackUpdatedAt || fmState.error.fallbackAt,
            { now }
          ),
          staleCopy: fallbackStaleCopy || null,
          hasFallbackSnapshot: Boolean(fallbackSnapshot),
        }
      : null
    // PR-B R7 (Codex R5 P0): MERGE scoped FinMind response into the
    // existing dossier instead of replacing it. Pre-R7 the assignment
    // `fm = fmState?.data` overwrote ALL of `d.finmind` even when the
    // adapter only returned the scoped subset (R5 selective fetch).
    // A dossier starting with `{ valuation }` and fetching only
    // `institutional + revenue` ended up with `{ institutional,
    // revenue }` — valuation DISAPPEARED. R7 spread-merges the
    // existing dossier as the base and overlays the fresh scoped
    // slices on top. Fallback dossier still wins when fmState has
    // no data (preserves the fallback-only path).
    const baseFinmind = d.finmind && typeof d.finmind === 'object' ? d.finmind : null
    const fm = fmState?.data
      ? mergeFinmindHistory(baseFinmind, fmState.data, fmState.datasets, d.code)
      : fallbackDossier?.finmind || baseFinmind || null
    const risk = resolveDossierRiskSlice({
      fm,
      fmState,
      fallbackDossier,
      currentRisk: d.risk,
    })
    // PR-B R8 (Codex R7 P1): track only the actually-fetched
    // dataset keys so the overlay re-merge in `enrichedBase`
    // applies ONLY those slices on top of the current base,
    // never re-introducing stale base keys carried along inside
    // `fm`. Pre-R8 the cached `enriched.finmind` held the merged
    // result (base + scoped), so a later refresh of `d.finmind`
    // with a newer same-key slice (e.g. valuation) was silently
    // overwritten by the stale base copy stored in cache.
    // PR-B R9 (Codex R8 P1): when the adapter fetch failed (rejected
    // or fulfilled with null data), the canonical answer to "which
    // keys did this enrichment commit successfully fetch" is `[]`,
    // not `null`. Pre-R9 `null` triggered the back-compat all-key
    // overlay branch, which spread the cached stale base on top of
    // `d.finmind` again. With `[]` the overlay picks zero keys and
    // the base passes through unchanged.
    const finmindFetchedKeys =
      fmState?.data && typeof fmState.data === 'object' ? Object.keys(fmState.data) : []
    const next = {
      ...d,
      finmind: fm,
      finmindFetchedKeys,
      risk,
      targetFetchError,
      finmindDegraded,
      ...(underlying ? { underlyingCode: underlying.code, underlyingName: underlying.name } : {}),
    }
    return {
      next,
      fm,
      fallbackDossier,
      fallbackTargets,
      fallbackTargetsEntry,
      fallbackFundamentals,
      fallbackUpdatedAt,
      cronSnapshot,
      now,
    }
  }

  useEffect(() => {
    let cancelled = false
    // PR-B (2026-05-26): the previous gate `!d.finmind` was too coarse —
    // if a dossier had ANY truthy `finmind` object (e.g. only valuation
    // from a partial earlier fetch), `institutional` / `revenue` /
    // `shareholding` / `news` were NEVER re-enriched. That's the root
    // cause of BUG-001 (drawer 資料完整度 1/6 even when current P&L
    // works) + BUG-002 (法人動向 5 日柱狀圖 empty).
    //
    // R2 (Codex PR-B R1 P0+P1): three behavioral additions:
    //   1. Active drawer code priority — the open `?stock=` code fires
    //      first so live drawer doesn't wait 60s for portfolio queue.
    //   2. Per-code commit — each fetch resolves and writes its row
    //      independently via `setEnrichedDossiers((prev) => mergeOne)`.
    //      No more all-or-nothing barrier.
    //   3. Per-code TTL via `enrichmentAttemptRef` — legit empty
    //      datasets (small caps) don't burn quota on every remount.
    // Dsnap is the memoized D snapshot from the enclosing useMemo (line ~547).
    // Stable for the lifetime of this effect run; safe to read inside enrichOne
    // closures without re-deriving holding metadata per-code.
    const Dsnap = D
    const allCodesNeedingEnrichment = Dsnap.filter(needsFinmindEnrichment).map((d) => d.code)
    if (allCodesNeedingEnrichment.length === 0) return

    // Apply TTL gate
    // PR-B R6 (Codex R2 P1 #5): the ref stores `{at, ttlMs}` so
    // failures earn the short 3-min TTL while successes keep the
    // long 30-min lockout. Pre-R6 every attempt used the long TTL,
    // so a transient FinMind timeout locked the code for 30 min
    // even when backend recovered in 2 min.
    const nowMs = Date.now()
    const eligibleCodes = allCodesNeedingEnrichment.filter((code) => {
      // PR-B R11: queue eligibility is now TTL-only. Pre-R11 also
      // filtered by in-flight, but the in-flight Set survives
      // across effect cycles (old fetches awaiting Promise.allSettled
      // when the new effect runs cleanup), so the new effect
      // wrongly filtered codes whose old fetch was about to
      // cancel-return-without-commit. enrichOne now self-checks
      // in-flight at launch time so concurrent renders still
      // avoid double-fire.
      const entry = enrichmentAttemptRef.current.get(code)
      if (!entry) return true
      const lastAt = typeof entry === 'number' ? entry : entry.at
      const ttlMs = typeof entry === 'number' ? ENRICHMENT_RETRY_TTL_MS : entry.ttlMs
      return nowMs - lastAt >= ttlMs
    })
    if (eligibleCodes.length === 0) return

    // Holdings perf Item 2 (Codex R1 + Qwen R3 reconciled): split the
    // eligible list into a priority first wave (active drawer code + top
    // PRIORITY_BACKGROUND_ENRICHMENT_LIMIT by holding value) and a
    // deferred second wave that fires DEFERRED_ENRICHMENT_DELAY_MS after
    // the first wave commits. Dashboard widgets reading institutional /
    // valuation / revenue can render from the highest-value holdings
    // within seconds instead of waiting for the full portfolio queue.
    // Active code priority preserved verbatim (PR-B R2 behavior).
    const sortedByValue = sortCodesByHoldingValueDesc(Dsnap, eligibleCodes)
    const priorityPool = sortedByValue.slice(0, PRIORITY_BACKGROUND_ENRICHMENT_LIMIT)
    const queue =
      activeStockCode && eligibleCodes.includes(activeStockCode)
        ? [activeStockCode, ...priorityPool.filter((c) => c !== activeStockCode)]
        : priorityPool
    const deferredCodes = eligibleCodes.filter((c) => !queue.includes(c))

    // PR-B R3 (Codex PR-B R2 P1 #2): mark attempts at the moment a
    // code's fetch ACTUALLY launches, not pre-queue. Pre-R3 we
    // stamped every code in the queue upfront — if the active-code
    // fetch hung or the effect cleaned up (portfolio switch, drawer
    // close) before `startEnrichment` ran the rest, the trailing
    // codes were TTL-locked for 30 minutes without ever having been
    // attempted. The launch path below stamps inside enrichOne()
    // (the actual fetch call site) instead.

    // Build a lookup for warrant → underlying stock so we can fetch data for
    // the underlying when the warrant itself has no FinMind coverage.
    const underlyingByCode = new Map()
    for (const d of Dsnap) {
      const meta = STOCK_META[d.code]
      if (meta?.underlyingCode) {
        underlyingByCode.set(d.code, { code: meta.underlyingCode, name: meta.underlying || '' })
      }
    }

    // Per-code commit — fires, resolves, and writes its row indepen-
    // dently. The active code is awaited synchronously so the drawer
    // sees data before the rest of the portfolio queue completes.
    const enrichOne = async (code) => {
      // PR-B R11: NO in-flight ref. TTL stamping happens at commit
      // (see below) — pre-R11 stamped at launch which created a
      // cancel-race that locked codes out for 30 min without
      // committing. Brief concurrent fetches across rapid
      // re-renders are tolerated; the commit path is idempotent
      // (setEnrichedDossiers' functional updater overlays the
      // latest result) and TTL stamping after commit dedupes
      // future renders.
      const underlying = underlyingByCode.get(code)
      const fetchCode = underlying ? underlying.code : code
      // PR-B R5 (Codex R2 P0): selective dataset fetch. Pre-R5 the
      // adapter ran the full 12-dataset plan even when only 1-3
      // datasets were missing. Now we scope the fan-out to the
      // datasets the dossier actually needs. Underlying fetches
      // (warrant → spot stock) keep the full plan since the
      // underlying may have no prior dossier (`null` means "fetch
      // everything").
      const sourceDossier = Dsnap.find((row) => row.code === code)
      // PR-B R11: ALWAYS scope to REQUIRED_FINMIND_DATASETS (3 keys)
      // on initial fetch. Pre-R11 a dossier with no finmind got the
      // full 12-dataset plan (`fetchOptions = {}`), so 20 holdings
      // × 12 datasets = 240 requests queued on mount. With
      // MAX_CONCURRENT_FINMIND=3, the active drawer code's
      // institutional fetch sat at the back of the queue for
      // minutes — drawer rendered the "法人動向還在補" empty
      // state long after the user opened it. Scoping to 3 keys
      // drops the queue to 60 requests, so the active code's
      // institutional arrives in seconds instead of minutes.
      // `missingRequiredFinmindDatasets` returns null when there's
      // no finmind at all — we override that to the full required
      // set so the scoped fetch still covers the drawer needs.
      const missingKeys = underlying ? null : missingRequiredFinmindDatasets(sourceDossier)
      const datasetKeys = underlying
        ? null
        : missingKeys && missingKeys.length > 0
          ? missingKeys
          : missingKeys === null
            ? [...REQUIRED_FINMIND_DATASETS]
            : []
      // Wave 4 (Codex Round 12 LGTM v4): active-priority hint
      // propagates through `fetchStockDossierDataState` → adapter
      // method registry → `fetchFinMindWithBoundaryState` →
      // `acquireFinMindSlot({ priority })`. Active drawer code's
      // slot waits drain ahead of background batch holdings, so
      // its `institutional/valuation/revenue` triple reaches the
      // upstream within seconds even when the rest-batch has
      // already saturated the 6-slot cap.
      const fetchOptions = {
        ...buildDossierFetchOptions(datasetKeys),
        priority: code === activeStockCode ? 'active' : 'normal',
      }
      const fmSettledPromise = fetchStockDossierDataState(fetchCode, fetchOptions).then(
        (value) => ({ status: 'fulfilled', value }),
        (reason) => ({ status: 'rejected', reason })
      )
      const cronSettledPromise = fetchCronTargets(fetchCode).then(
        (value) => ({ status: 'fulfilled', value }),
        (reason) => ({ status: 'rejected', reason })
      )

      const cronResult = await cronSettledPromise
      if (cancelled) return

      const d = Dsnap.find((row) => row.code === code)
      if (!d) return

      const cronSnapshot = cronResult.status === 'fulfilled' ? cronResult.value : null
      const targetFetchError =
        cronResult.status === 'rejected'
          ? normalizeDataError(cronResult.reason, { resource: 'target-prices' })
          : null

      const now = new Date()
      const targetOnlyState = buildTargetEnrichmentState(d, {
        cronSnapshot,
        now,
        includePerBand: false,
        includeFallback: false,
      })
      const hasTargetOnlyData =
        (Array.isArray(targetOnlyState.targets) && targetOnlyState.targets.length > 0) ||
        (targetOnlyState.targetAggregate &&
          typeof targetOnlyState.targetAggregate === 'object' &&
          !Array.isArray(targetOnlyState.targetAggregate))

      if (hasTargetOnlyData || targetFetchError) {
        setEnrichedDossiers((previous) => {
          const prev = previous?.filter((row) => row.completionPortfolioId === activePortfolioId)
          const rows = Array.isArray(prev) ? [...prev] : []
          const idx = rows.findIndex((row) => row?.code === code)
          const current = idx >= 0 ? rows[idx] : d
          const currentFreshness =
            current?.freshness && typeof current.freshness === 'object' ? current.freshness : {}
          const nextFreshness = targetOnlyState.targetsFreshness
            ? { ...currentFreshness, targets: targetOnlyState.targetsFreshness }
            : currentFreshness
          const patched = {
            ...current,
            completionScope,
            completionPortfolioId: activePortfolioId,
            completionCodesKey: codesToEnrichKey,
            ...(underlying
              ? { underlyingCode: underlying.code, underlyingName: underlying.name }
              : {}),
            targets: targetOnlyState.targets ?? current.targets,
            targetAggregate: targetOnlyState.targetAggregate ?? current.targetAggregate,
            targetSource: targetOnlyState.targetSource ?? current.targetSource,
            targetFetchError: targetFetchError ?? current.targetFetchError ?? null,
            freshness: nextFreshness,
          }
          if (idx >= 0) rows[idx] = patched
          else rows.push(patched)
          return rows
        })
      }

      const fmResult = await fmSettledPromise
      if (cancelled) return
      const fmState = fmResult.status === 'fulfilled' ? fmResult.value : null

      const {
        next,
        fm,
        fallbackDossier,
        fallbackTargets,
        fallbackTargetsEntry,
        fallbackFundamentals,
        fallbackUpdatedAt,
      } = buildEnrichedDossierEntry(d, {
        fmState,
        cronSnapshot,
        targetFetchError,
        underlying: underlying || null,
        now,
      })

      // PR-B R6 (Codex R2 P1 #5): re-stamp the TTL based on outcome.
      // PR-B R8 (Codex R7 P2): classify against the MERGED `fm`
      // (base + scoped overlay), not the raw `fmState.data` scoped
      // slice. Pre-R8 a successful scoped fetch for
      // `institutional + revenue` (where base already had
      // `valuation`) was misclassified as a failure because
      // `fmState.data.valuation` was undefined — even though the
      // post-merge dossier had all 3 datasets. R8 checks `fm`,
      // which is what the dossier actually has after the merge.
      const fmFetchFailed = fmResult.status === 'rejected'
      const fmFetchDegraded = fmState && (fmState.degraded === true || fmState.error?.reason)
      const requiredDataMissing =
        !fm ||
        typeof fm !== 'object' ||
        REQUIRED_FINMIND_DATASETS.some((key) => !Array.isArray(fm?.[key]) || fm[key].length === 0)
      const isFailureOutcome = fmFetchFailed || fmFetchDegraded || requiredDataMissing
      // PR-B R11: stamp TTL on commit (both success and failure
      // outcomes). Pre-R11 only the failure branch stamped here —
      // the success path relied on the now-deleted launch stamp.
      enrichmentAttemptRef.current.set(code, {
        at: Date.now(),
        ttlMs: isFailureOutcome ? ENRICHMENT_FAILURE_RETRY_TTL_MS : ENRICHMENT_RETRY_TTL_MS,
      })
      const fallbackSnapshot = fmState?.fallbackSnapshot || null
      const finmindDegraded = next.finmindDegraded
      const existingFreshness = d.freshness && typeof d.freshness === 'object' ? d.freshness : {}
      // Derive fundamentals + freshness from FinMind when available.
      const mapped = fm ? mapFinMindToFundamentals(fm, { code: d.code }) : null
      let resolvedFundamentals = d.fundamentals || null
      if (mapped) {
        const currentFundamentals =
          resolvedFundamentals &&
          typeof resolvedFundamentals === 'object' &&
          !Array.isArray(resolvedFundamentals)
            ? resolvedFundamentals
            : {}
        const fundamentalsEntry = {
          ...mapped.entry,
          note: [mapped.entry.note, `finmind completeness=${mapped.completeness}`]
            .filter(Boolean)
            .join(' | '),
        }
        const quarterly =
          mapped.latestQuarter || mapped.quarterlyEps != null || mapped.quarterlyRoe != null
            ? {
                ...(currentFundamentals.quarterly &&
                typeof currentFundamentals.quarterly === 'object' &&
                !Array.isArray(currentFundamentals.quarterly)
                  ? currentFundamentals.quarterly
                  : {}),
                period: mapped.latestQuarter || null,
                eps: mapped.quarterlyEps,
                roe: mapped.quarterlyRoe,
                source: 'finmind',
                roePolicy: 'quarterly net income / same-quarter equity',
                ...(mapped.provenance?.roe ? { provenance: { roe: mapped.provenance.roe } } : {}),
              }
            : currentFundamentals.quarterly
        const nextFundamentals = {
          ...currentFundamentals,
          ...fundamentalsEntry,
          ...(quarterly ? { quarterly } : {}),
          ...(mapped.balanceSheet.length > 0 ? { balanceSheet: mapped.balanceSheet } : {}),
          ...(mapped.cashFlow.length > 0 ? { cashFlow: mapped.cashFlow } : {}),
        }
        if (
          !resolvedFundamentals ||
          hasNewerParsedDate([fundamentalsEntry.updatedAt], [resolvedFundamentals?.updatedAt])
        ) {
          resolvedFundamentals = nextFundamentals
        }
      } else if (!resolvedFundamentals && fallbackFundamentals) {
        resolvedFundamentals = {
          ...fallbackFundamentals,
          note: appendSnapshotFallbackNote(
            fallbackFundamentals.note,
            fallbackSnapshot?.snapshotDate
          ),
        }
      }
      const derivedFundamentalFreshness = computeFreshnessGrade(
        [resolvedFundamentals?.updatedAt || fallbackUpdatedAt],
        { now }
      )
      const nextFreshness =
        derivedFundamentalFreshness !== 'missing'
          ? derivedFundamentalFreshness
          : existingFreshness.fundamentals || derivedFundamentalFreshness

      const {
        targets: nextTargets,
        targetAggregate: nextTargetAggregate,
        targetSource: nextTargetSource,
        targetsFreshness: nextTargetsFreshness,
      } = buildTargetEnrichmentState(d, {
        cronSnapshot,
        fm,
        fallbackDossier,
        fallbackTargets,
        fallbackTargetsEntry,
        fallbackUpdatedAt,
        now,
      })

      const finalEntry = {
        completionScope,
        completionPortfolioId: activePortfolioId,
        completionCodesKey: codesToEnrichKey,
        ...next,
        completionFinancialErrors: readCompletionFinancialErrors(
          fmState,
          datasetKeys,
          fmResult.status === 'rejected' ? fmResult.reason : null
        ),
        finmindPortfolioId: activePortfolioId,
        fundamentals: resolvedFundamentals,
        targets: nextTargets,
        targetAggregate: nextTargetAggregate,
        targetSource: nextTargetSource,
        freshness: {
          ...existingFreshness,
          fundamentals: nextFreshness,
          targets: nextTargetsFreshness || existingFreshness.targets,
          fallback:
            finmindDegraded?.hasFallbackSnapshot ||
            fallbackTargets.length > 0 ||
            fallbackFundamentals
              ? 'snapshot'
              : existingFreshness.fallback,
        },
      }

      // PR-B R2 (Codex P0): per-code commit. Write this code's row
      // immediately so the drawer can render without waiting for the
      // whole portfolio batch.
      setEnrichedDossiers((previous) => {
        const prev = previous?.filter((row) => row.completionPortfolioId === activePortfolioId)
        const next = Array.isArray(prev) ? [...prev] : []
        const idx = next.findIndex((row) => row?.code === code)
        if (idx >= 0) next[idx] = finalEntry
        else next.push(finalEntry)
        return next
      })
    }

    let deferredTimeoutHandle = null
    const scheduleDeferredWave = () => {
      if (deferredCodes.length === 0) return
      if (cancelled) return
      // Defer the rest so first-wave commits get a clean render window.
      // setTimeout (not requestIdleCallback) here — first wave already
      // signalled the user has been on the page long enough for data
      // to matter; we do not want the deferred wave to starve on a
      // perpetually busy main thread.
      deferredTimeoutHandle = setTimeout(() => {
        if (cancelled) return
        Promise.allSettled(deferredCodes.map((code) => enrichOne(code)))
      }, DEFERRED_ENRICHMENT_DELAY_MS)
    }

    const startEnrichment = () => {
      // Active code first (synchronous await), then the rest in parallel.
      const [first, ...rest] = queue
      const firstPromise = first ? enrichOne(first) : Promise.resolve()
      firstPromise.then(() => {
        if (cancelled) return
        if (rest.length === 0) {
          scheduleDeferredWave()
          return
        }
        Promise.allSettled(rest.map((code) => enrichOne(code))).then(() => {
          if (!cancelled) scheduleDeferredWave()
        })
      })
    }

    const idleHandle =
      typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function'
        ? window.requestIdleCallback(startEnrichment, { timeout: 2500 })
        : null
    const timeoutHandle = idleHandle == null ? setTimeout(startEnrichment, 1200) : null

    return () => {
      cancelled = true
      if (
        idleHandle != null &&
        typeof window !== 'undefined' &&
        typeof window.cancelIdleCallback === 'function'
      ) {
        window.cancelIdleCallback(idleHandle)
      }
      if (timeoutHandle != null) {
        clearTimeout(timeoutHandle)
      }
      if (deferredTimeoutHandle != null) {
        clearTimeout(deferredTimeoutHandle)
      }
    }
    // PR-B R4 (Codex R3 P1): include `activePortfolioId` so a
    // portfolio switch with the same code set re-triggers
    // enrichment. The reset effect on `activePortfolioId` clears
    // the cache + TTL ref, but pre-R4 this effect's deps were
    // `[codesToEnrichKey, activeStockCode]` only — when those
    // didn't change (same `2313` in both portfolios), the effect
    // didn't re-fire and the dossier stayed unfetched until a
    // later render coincidentally invalidated the key.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: re-fetch only when codes change, active drawer code changes, or active portfolio changes; STOCK_META and fetcher refs are stable per session and re-running on those changes would burn FinMind quota
  }, [codesToEnrichKey, activeStockCode, activePortfolioId])

  // Merge enrichment data onto the always-fresh D. enrichedDossiers captures a
  // snapshot of D at enrichment time, so when D changes (market price tick,
  // fundamentals update, etc.) but codes stay the same, enrichedDossiers holds
  // stale base fields. By re-merging only the finmind-specific overlay fields
  // from the enrichment onto the current D, downstream consumers always see
  // fresh base data + cached enrichment data.
  const enrichedBase = useMemo(() => {
    if (!enrichedDossiers) return D
    const enrichmentByCode = new Map(
      enrichedDossiers
        .filter((d) => d.completionPortfolioId === activePortfolioId)
        .map((d) => [d.code, d])
    )
    return D.map((d) => {
      const enriched = enrichmentByCode.get(d.code)
      if (
        !enriched ||
        (enriched.finmindPortfolioId != null && enriched.finmindPortfolioId !== activePortfolioId)
      )
        return d
      // Overlay only the fields that the enrichment effect adds/modifies.
      // Everything else (position, price, base freshness) comes from D.
      // PR-B R8 (Codex R7 P1): overlay ONLY the keys this enrichment
      // actually fetched. Pre-R8 the merge included ALL keys from
      // `enriched.finmind` (which itself carried stale base copies),
      // so a fresher `d.finmind.valuation` got overwritten by the
      // cached stale valuation. Now we pick only `finmindFetchedKeys`
      // out of `enriched.finmind` and overlay them. Other keys come
      // straight from the (potentially fresher) base `d.finmind`.
      let mergedFinmind = d.finmind
      if (enriched.finmind && typeof enriched.finmind === 'object') {
        if (Array.isArray(enriched.finmindFetchedKeys)) {
          const overlay = {}
          for (const key of enriched.finmindFetchedKeys) {
            if (key in enriched.finmind) overlay[key] = enriched.finmind[key]
          }
          mergedFinmind =
            d.finmind && typeof d.finmind === 'object'
              ? mergeFinmindHistory(d.finmind, overlay, enriched.finmind.datasets, d.code)
              : mergeFinmindHistory(null, overlay, enriched.finmind.datasets, d.code)
        } else {
          // Back-compat: pre-R8 enrichment without finmindFetchedKeys.
          mergedFinmind =
            d.finmind && typeof d.finmind === 'object'
              ? mergeFinmindHistory(d.finmind, enriched.finmind, enriched.finmind.datasets, d.code)
              : enriched.finmind
        }
      }
      return {
        ...d,
        finmind: mergedFinmind,
        risk: enriched.risk ?? d.risk ?? { active: [], source: null },
        finmindDegraded: enriched.finmindDegraded ?? d.finmindDegraded ?? null,
        completionScope: enriched.completionScope,
        completionFinancialErrors: enriched.completionFinancialErrors || null,
        fundamentals: enriched.fundamentals ?? d.fundamentals,
        targets: enriched.targets ?? d.targets,
        targetAggregate: enriched.targetAggregate ?? d.targetAggregate,
        targetSource: enriched.targetSource ?? d.targetSource,
        targetFetchError: enriched.targetFetchError ?? d.targetFetchError ?? null,
        freshness: enriched.freshness
          ? { ...(d.freshness || {}), ...enriched.freshness }
          : d.freshness,
        ...(enriched.underlyingCode
          ? { underlyingCode: enriched.underlyingCode, underlyingName: enriched.underlyingName }
          : {}),
      }
    })
  }, [D, enrichedDossiers, activePortfolioId])

  // Auto-classify stocks separately from FinMind enrichment so that
  // portfolio-relative fields (position rank) update when market prices
  // change — not only when holdings are added/removed. Previously this
  // ran inside the enrichment effect and was keyed on codesToEnrichKey,
  // causing stale position classifications. (P0 fix from R2 consensus)
  const dossiersToUse = useMemo(() => {
    const totalHoldings = enrichedBase.length
    if (totalHoldings === 0) return enrichedBase
    const ranked = [...enrichedBase]
      .map((d) => ({ code: d.code, val: getHoldingDisplayMetric(d.position || {}).value ?? 0 }))
      .sort((a, b) => b.val - a.val)
    const rankMap = new Map(ranked.map((r, i) => [r.code, i + 1]))
    return enrichedBase.map((d) => {
      const classification = classifyStock(d.code, {
        stockMeta: d.stockMeta || STOCK_META[d.code] || null,
        finmind: d.finmind || null,
        holding: d.position || null,
        holdingRank: rankMap.get(d.code) || totalHoldings,
        totalHoldings,
      })
      const enrichedMeta = mergeClassification(
        d.stockMeta || STOCK_META[d.code] || {},
        classification
      )
      const holding = H.find((item) => item.code === d.code)
      const position = holding
        ? {
            ...d.position,
            ...holding,
            asOf: resolveTargetPriceAsOf(holding, d),
            priceAsOf: null,
            priceDate: null,
          }
        : d.position
      const projected = projectTargetConflicts({ ...d, position }, targets?.[d.code])
      const eligibility = readTargetEligibility(projected)
      return {
        ...projected,
        position,
        stockMeta: enrichedMeta,
        classification,
        targetPresence: eligibility.targetPresence,
        freshness: { ...d.freshness, targets: eligibility.freshness },
      }
    })
  }, [enrichedBase, STOCK_META, H, targets])

  const completionData = useHoldingCompletion({
    portfolioId: activePortfolioId,
    readings: portfolioReadings,
    datasetPortfolioId,
    targets,
    fundamentals,
    dossiers: dossiersToUse,
  })

  const dossierByCode = useMemo(
    () => new Map(dossiersToUse.map((item) => [item.code, item])),
    [dossiersToUse]
  )
  // Every total on this page set comes from one valuation (`dayValuation.js`): only holdings with a
  // quote for the package day count, the rest are listed in `unpricedHoldings`.
  const aggregate = useMemo(
    () => readDayValuation(H, marketPriceCache, marketPriceSync, valuationClock),
    [H, marketPriceCache, marketPriceSync, valuationClock]
  )
  const totalVal = aggregate.totalValue
  const totalCost = aggregate.knownCostBasis
  const totalPnl = aggregate.totalPnl
  // Null means unknown (nothing quoted, or no costed basis). A real flat portfolio stays 0.
  const retPct = aggregate.totalRetPct
  const missingPriceCount = aggregate.missingPriceCount
  const unpricedHoldings = aggregate.unpricedHoldings
  const missingCostCount = aggregate.missingCostCount
  const missingCostHoldings = aggregate.missingCostHoldings
  const hasIncompletePnl = aggregate.hasIncompletePnl
  const hasIncompleteMetrics = aggregate.hasIncompleteMetrics
  const todayMetrics = aggregate.today
  const todayTotalPnl = todayMetrics.todayTotalPnl
  const activeMarketDate = marketPriceSync?.marketDate || marketPriceCache?.marketDate || null
  // Legacy date comparison remains for the self-heal decision, never presentation.
  const isActiveMarketDateToday = isMarketDateForClock(activeMarketDate, todayMarketClock)
  const holdingsIntegrityIssues = useMemo(
    () => H.filter((item) => item?.integrityIssue === 'missing-price' || isInvalidQtyLike(item)),
    [H]
  )
  const missingTrackedQuoteCodes = useMemo(
    () => H.map((item) => String(item?.code || '').trim()),
    [H]
  )

  const shouldTriggerPostCloseSelfHeal =
    isTradingDay(todayMarketClock.marketDate) &&
    todayMarketClock.minutes >= POST_CLOSE_SYNC_MINUTES &&
    H.length > 0 &&
    (!(Number(totalVal) > 0) ||
      holdingsIntegrityIssues.length > 0 ||
      !isActiveMarketDateToday ||
      missingTrackedQuoteCodes.length > 0)

  const overviewTargetSession = useMemo(
    () =>
      headlineTargetSession(
        todayMarketClock,
        marketPriceSync?.serverToday,
        POST_CLOSE_SYNC_MINUTES
      ),
    [todayMarketClock, marketPriceSync?.serverToday]
  )

  const overviewPortfolios = useMemo(() => {
    const getPortfolioSnapshot = (portfolioId) => {
      const projection = projectPortfolioOverviewSnapshot(
        portfolioReadings?.byPortfolio,
        portfolioId
      )
      const useLiveState = appViewMode === PORTFOLIO_VIEW_MODE && portfolioId === activePortfolioId
      const holdingsValue = useLiveState ? H : projection.holdings
      const rawHoldingsSource = useLiveState
        ? Array.isArray(holdings)
          ? holdings
          : H
        : Array.isArray(projection.holdings)
          ? projection.holdings
          : []
      // Reuse normalizeHoldingRow's readHoldingRowCode so each normalized row keeps its own raw
      // unreadable-qty status even for numeric/padded codes or same-code rows.
      const validRawHoldings = rawHoldingsSource.filter((item) => readHoldingRowCode(item) !== '')
      const quotedHoldings = applyMarketQuotesToHoldings(
        Array.isArray(holdingsValue) ? holdingsValue : projection.holdings,
        marketPriceCache?.prices
      )
      const rawUnreadableQtyByRowIndex = quotedHoldings.map((item, rowIndex) => {
        const rawRow = validRawHoldings[rowIndex]
        const sameNormalizedCode =
          Boolean(rawRow) && readHoldingRowCode(rawRow) === readHoldingRowCode(item)
        return Boolean(sameNormalizedCode && parseFormattedNumber(rawRow.qty) == null)
      })
      const eventsValue = useLiveState ? currentNewsEvents : projection.newsEvents
      const notesValue = useLiveState ? portfolioNotes : projection.notes

      return {
        holdings: quotedHoldings,
        rawUnreadableQtyByRowIndex,
        newsEvents: normalizeNewsEvents(
          Array.isArray(eventsValue) ? eventsValue : projection.newsEvents
        ),
        notes:
          notesValue && typeof notesValue === 'object'
            ? { ...clonePortfolioNotes(), ...notesValue }
            : clonePortfolioNotes(),
      }
    }

    return (portfolioSummaries || []).map((portfolio) => {
      const snapshot = getPortfolioSnapshot(portfolio.id)
      const pendingEvents = (snapshot.newsEvents || []).filter(
        (event) => event?.recordType !== 'news' && !isClosedEvent(event)
      )
      const valuation = readDayValuation(
        snapshot.holdings,
        marketPriceCache,
        marketPriceSync,
        valuationClock
      )
      const todayMetrics = valuation.today
      return {
        ...portfolio,
        holdings: snapshot.holdings,
        rawUnreadableQtyByRowIndex: snapshot.rawUnreadableQtyByRowIndex,
        newsEvents: snapshot.newsEvents,
        notes: snapshot.notes,
        pendingEvents,
        pendingEventsCount: pendingEvents.length,
        totalValue: valuation.totalValue,
        totalCost: valuation.knownCostBasis,
        totalPnl: valuation.totalPnl,
        isIntraday: Boolean(valuation.isIntraday),
        // SWEEP-44: costed-subset P&L (matches totalCost) so the overview can aggregate return with
        // matched scope instead of re-deriving it from the zero-cost-inflated total pnl.
        costedPnl: valuation.costedPnl,
        // Null means unknown (nothing quoted, or no costed basis), never a fabricated +0%.
        retPct: valuation.totalRetPct,
        quoteDay: valuation.day,
        quotedCount: valuation.quotedCount,
        quotableCount: valuation.quotableCount,
        missingPriceCount: valuation.missingPriceCount,
        unpricedHoldings: valuation.unpricedHoldings,
        zeroCostCount: valuation.zeroCostCount,
        missingCostCount: valuation.missingCostCount,
        missingCostHoldings: valuation.missingCostHoldings,
        invalidQtyCount: valuation.invalidQtyCount,
        invalidQtyHoldings: valuation.invalidQtyHoldings,
        hasIncompletePnl: valuation.hasIncompletePnl,
        hasIncompleteMetrics: valuation.hasIncompleteMetrics,
        hasIncompleteReturnBasis: valuation.hasIncompleteReturnBasis,
        todayTotalPnl: todayMetrics.todayTotalPnl,
        todayRetPct: todayMetrics.todayRetPct,
        todayTopContributor: todayMetrics.todayTopContributor,
        todayTopDrag: todayMetrics.todayTopDrag,
        todayHasPriceData: todayMetrics.hasPriceData,
      }
    })
  }, [
    portfolioSummaries,
    portfolioReadings,
    appViewMode,
    PORTFOLIO_VIEW_MODE,
    activePortfolioId,
    holdings,
    H,
    currentNewsEvents,
    portfolioNotes,
    marketPriceCache,
    marketPriceSync,
    valuationClock,
    applyMarketQuotesToHoldings,
    normalizeNewsEvents,
    clonePortfolioNotes,
    isClosedEvent,
  ])

  const overviewHasPricedValue = useMemo(
    () =>
      overviewPortfolios.some(
        (portfolio) =>
          portfolio.totalValue != null &&
          Number.isFinite(Number(portfolio.totalValue)) &&
          Number(portfolio.totalValue) > 0
      ),
    [overviewPortfolios]
  )
  const overviewHasMissingPrices = useMemo(
    () => overviewPortfolios.some((portfolio) => (portfolio.missingPriceCount || 0) > 0),
    [overviewPortfolios]
  )
  const overviewHasInvalidQty = useMemo(
    () => overviewPortfolios.some((portfolio) => (portfolio.invalidQtyCount || 0) > 0),
    [overviewPortfolios]
  )
  const overviewHasKnownPnl = useMemo(
    () => overviewPortfolios.some((portfolio) => portfolio.totalPnl != null),
    [overviewPortfolios]
  )
  const overviewHasIncompletePnl = useMemo(
    () => overviewPortfolios.some((portfolio) => portfolio.hasIncompletePnl),
    [overviewPortfolios]
  )
  const overviewTotalValue = useMemo(() => {
    if (!overviewHasPricedValue) {
      return overviewHasMissingPrices || overviewHasInvalidQty ? null : 0
    }
    let sum = 0
    for (const portfolio of overviewPortfolios) {
      if (portfolio.totalValue != null) sum += portfolio.totalValue
    }
    return sum
  }, [overviewHasInvalidQty, overviewHasMissingPrices, overviewHasPricedValue, overviewPortfolios])
  const portfolioHeadlineEnvelope = useMemo(
    () =>
      buildPortfolioHeadlineDisplay({
        readings: portfolioReadings,
        activePortfolioId,
        portfolioIds: (portfolioSummaries || []).map((portfolio) => portfolio.id),
        overview: appViewMode === OVERVIEW_VIEW_MODE,
        marketPriceCache,
        marketPriceSync,
        targetSession: overviewTargetSession,
        valuationClock,
      }),
    [
      portfolioReadings,
      activePortfolioId,
      portfolioSummaries,
      appViewMode,
      OVERVIEW_VIEW_MODE,
      overviewTargetSession,
      marketPriceCache,
      marketPriceSync,
      valuationClock,
    ]
  )
  const overviewHeadlineEnvelope = useMemo(
    () =>
      appViewMode === OVERVIEW_VIEW_MODE
        ? portfolioHeadlineEnvelope
        : buildPortfolioHeadlineDisplay({
            readings: portfolioReadings,
            activePortfolioId,
            portfolioIds: (portfolioSummaries || []).map((portfolio) => portfolio.id),
            overview: true,
            marketPriceCache,
            marketPriceSync,
            targetSession: overviewTargetSession,
            valuationClock,
          }),
    [
      appViewMode,
      OVERVIEW_VIEW_MODE,
      portfolioHeadlineEnvelope,
      portfolioReadings,
      activePortfolioId,
      portfolioSummaries,
      marketPriceCache,
      marketPriceSync,
      overviewTargetSession,
      valuationClock,
    ]
  )
  const overviewIsDifferentDates =
    overviewHeadlineEnvelope?.state === 'different-dates' ||
    overviewHeadlineEnvelope?.moneyCoverage?.reason === 'different-dates'
  const overviewPnlReason = overviewIsDifferentDates ? 'different-dates' : null
  const overviewQuoteDates = overviewIsDifferentDates
    ? overviewHeadlineEnvelope.quoteDates || []
    : []
  const overviewTotalPnl = useMemo(
    () =>
      overviewIsDifferentDates
        ? null
        : overviewHasKnownPnl
          ? overviewPortfolios.reduce(
              (sum, portfolio) => sum + (portfolio.totalPnl == null ? 0 : portfolio.totalPnl),
              0
            )
          : overviewHasMissingPrices || overviewHasIncompletePnl
            ? null
            : 0,
    [
      overviewIsDifferentDates,
      overviewHasIncompletePnl,
      overviewHasKnownPnl,
      overviewHasMissingPrices,
      overviewPortfolios,
    ]
  )
  const overviewMissingPriceCount = useMemo(
    () =>
      overviewPortfolios.reduce((sum, portfolio) => sum + (portfolio.missingPriceCount || 0), 0),
    [overviewPortfolios]
  )
  const isAggregateOnlyOverviewPortfolio = (portfolio) =>
    !isViewModeEnabled('showHoldingsRows', resolveViewMode({ portfolio }))
  const overviewUnpricedHoldings = useMemo(
    () =>
      overviewPortfolios.flatMap((portfolio) =>
        isAggregateOnlyOverviewPortfolio(portfolio) ? [] : portfolio.unpricedHoldings || []
      ),
    [overviewPortfolios]
  )
  const overviewHasIncompleteMetrics = overviewMissingPriceCount > 0
  const displayedMissingPriceCount =
    appViewMode === OVERVIEW_VIEW_MODE ? overviewMissingPriceCount : missingPriceCount
  const displayedHasIncompleteMetrics =
    appViewMode === OVERVIEW_VIEW_MODE ? overviewHasIncompleteMetrics : hasIncompleteMetrics

  const overviewDuplicateHoldings = useMemo(() => {
    const byCode = new Map()
    overviewPortfolios.forEach((portfolio) => {
      if (isAggregateOnlyOverviewPortfolio(portfolio)) return
      const leftOut = new Set((portfolio.unpricedHoldings || []).map((item) => item.code))
      const unreadableByRow = Array.isArray(portfolio.rawUnreadableQtyByRowIndex)
        ? portfolio.rawUnreadableQtyByRowIndex
        : []
      ;(portfolio.holdings || []).forEach((item, rowIndex) => {
        const normalizedCode = readHoldingRowCode(item)
        const existing = byCode.get(normalizedCode) || {
          code: normalizedCode,
          name: item.name,
          totalValue: null,
          missingPriceCount: 0,
          invalidQtyCount: 0,
          hasIncompleteMetrics: false,
          portfolios: [],
        }
        const hasUnreadableQty =
          Boolean(unreadableByRow[rowIndex]) || parseFormattedNumber(item.qty) == null
        const metric = getHoldingDisplayMetric(
          leftOut.has(normalizedCode) ? { ...item, integrityIssue: 'missing-price' } : item
        )
        const qtyNum = hasUnreadableQty ? null : parseFormattedNumber(item.qty)
        const holdingValue = hasUnreadableQty ? null : metric.value
        const holdingPnl = hasUnreadableQty ? null : metric.pnl
        if (hasUnreadableQty) {
          existing.invalidQtyCount += 1
          existing.hasIncompleteMetrics = true
        } else if (metric.hasMissingPrice) {
          existing.missingPriceCount += 1
          existing.hasIncompleteMetrics = true
        }
        if (holdingValue != null) {
          existing.totalValue = (existing.totalValue ?? 0) + holdingValue
        }
        existing.portfolios.push({
          id: portfolio.id,
          name: portfolio.name,
          qty: qtyNum,
          value: holdingValue,
          pnl: holdingPnl,
          hasMissingPrice: metric.hasMissingPrice,
          hasInvalidQty: hasUnreadableQty,
        })
        byCode.set(normalizedCode, existing)
      })
    })
    return Array.from(byCode.values())
      .filter((item) => item.portfolios.length > 1)
      .sort((a, b) => {
        const countDiff = b.portfolios.length - a.portfolios.length
        if (countDiff !== 0) return countDiff
        const leftVal = a.totalValue ?? -Infinity
        const rightVal = b.totalValue ?? -Infinity
        return rightVal === leftVal ? 0 : rightVal - leftVal
      })
  }, [overviewPortfolios])

  const overviewPendingItems = useMemo(
    () =>
      overviewPortfolios
        .flatMap((portfolio) => {
          // The overview has no watchlist or trade log of that portfolio to screen names with.
          if (isAggregateOnlyOverviewPortfolio(portfolio)) return []
          return portfolio.pendingEvents.map((event) => ({
            ...event,
            portfolioId: portfolio.id,
            portfolioName: portfolio.name,
          }))
        })
        .sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))),
    [overviewPortfolios]
  )

  const todayAlertItems = useMemo(
    () =>
      H.filter((item) => typeof item.alert === 'string' && item.alert.trim())
        .map((item) => {
          const alertText = item.alert.replace(/^⚡\s*/, '').trim()
          if (!alertText) return null
          const alertDay = normalizeTradingDayKey(item.alertUpdatedAt)
          const monthDay = alertDay ? formatAsOfMonthDay(alertDay) : null
          const prefix = monthDay ? `${monthDay} 寫的：` : '之前寫的：'
          return `${prefix}${item.name} ${alertText}`
        })
        .filter(Boolean),
    [H]
  )

  const pendingEventsTodayCount = useMemo(
    () => countPendingEventsForToday(currentNewsEvents),
    [currentNewsEvents]
  )

  const holdingAlertCount = todayAlertItems.length
  // `urgentCount` is the SUM and it is kept for the surfaces that legitimately
  // want「今天總共有幾件事」. It must not be used as a per-tab badge: the two
  // halves belong to two different destinations, and adding them produces a
  // number that points at neither (Codex UI review).
  const urgentCount = holdingAlertCount + pendingEventsTodayCount
  const showHoldingsRowsInSummary = isViewModeEnabled('showHoldingsRows', viewMode)
  const todayAlertSummary = (() => {
    const parts = []
    if (pendingEventsTodayCount > 0) {
      parts.push(`今日 ${pendingEventsTodayCount} 件事件`)
    }
    if (holdingAlertCount > 0) {
      if (!showHoldingsRowsInSummary) {
        parts.push(`${holdingAlertCount} 項提醒`)
      } else if (holdingAlertCount > 2) {
        parts.push(
          `${todayAlertItems.slice(0, 2).join(' · ')} · 另有 ${holdingAlertCount - 2} 項提醒`
        )
      } else {
        parts.push(todayAlertItems.join(' · '))
      }
    }
    return parts.join(' · ')
  })()

  const watchlistRows = useMemo(() => {
    const holdingCodeSet = new Set(
      H.map((holding) =>
        String(holding?.code || '')
          .trim()
          .toUpperCase()
      ).filter(Boolean)
    )
    return W.map((item, index) => {
      const normalizedCode = String(item.code || '')
        .trim()
        .toUpperCase()
      const eventsChecked = Boolean(normalizedCode && holdingCodeSet.has(normalizedCode))
      const relatedEvents = currentNewsEvents.filter(
        (event) =>
          event.recordType !== 'news' && getEventStockCodes(event).includes(String(item.code))
      )
      const trackingCount = relatedEvents.filter((event) => event.status === 'tracking').length
      const pendingCount = relatedEvents.filter((event) => event.status === 'pending').length
      const hits = relatedEvents.filter((event) => event.correct === true).length
      const misses = relatedEvents.filter((event) => event.correct === false).length
      const isUrgent =
        /⚡/.test(item.status || '') ||
        relatedEvents.some((event) => {
          if (!event) return false
          const eventDate = parseFlexibleDate(
            event.eventDate || event.date || event.trackingStart || event.exitDate
          )
          if (!eventDate) return false
          return formatDateToStorageDate(eventDate) === todayStorageDate()
        })
      const primaryEvent =
        relatedEvents.find((event) => event.status === 'tracking') ||
        relatedEvents.find((event) => event.status === 'pending') ||
        relatedEvents[0] ||
        null
      const upside =
        item.currentPrice > 0 && item.entryPrice > 0
          ? ((item.currentPrice - item.entryPrice) / item.entryPrice) * 100
          : null
      const summary = primaryEvent?.title || item.catalyst || item.note || '持續觀察'
      // Counts and the owner's own note only: no sentence here may tell the owner to trade.
      const action =
        [
          trackingCount > 0 ? `${trackingCount} 件事件追蹤中` : '',
          pendingCount > 0 ? `${pendingCount} 件事件還沒到` : '',
        ]
          .filter(Boolean)
          .join('，') ||
        item.note ||
        '還沒寫觀察重點'
      const priority =
        (isUrgent ? 5 : 0) +
        (trackingCount > 0 ? 3 : 0) +
        (pendingCount > 0 ? 2 : 0) +
        (upside != null && Math.abs(upside) <= 5 ? 1 : 0)
      return {
        item,
        index,
        relatedEvents,
        eventsChecked,
        trackingCount,
        pendingCount,
        hits,
        misses,
        primaryEvent,
        upside,
        summary,
        action,
        priority,
      }
    })
  }, [
    H,
    W,
    currentNewsEvents,
    getEventStockCodes,
    parseFlexibleDate,
    formatDateToStorageDate,
    todayStorageDate,
  ])

  const watchlistFocus = useMemo(
    () =>
      watchlistRows.length > 0
        ? [...watchlistRows].sort(
            (a, b) => b.priority - a.priority || (b.upside ?? -999) - (a.upside ?? -999)
          )[0]
        : null,
    [watchlistRows]
  )

  const sorted = useMemo(
    () =>
      [...H].sort((a, b) => {
        if (sortBy === 'value') return compareNullableMetricDesc(a, b, 'value')
        if (sortBy === 'pnl') return compareNullableMetricDesc(a, b, 'pnl')
        if (sortBy === 'pct') return compareNullableMetricDesc(a, b, 'pct')
        return 0
      }),
    [H, sortBy]
  )

  const stopLossQuotesStale = areAllStopLossQuotesStale({ clock: todayMarketClock, holdings: H })
  const scanRows = useMemo(
    () =>
      sorted.map((item) => {
        const meta = STOCK_META[item.code]
        const targetEntry = targets?.[item.code]
        const relatedEvents = currentNewsEvents.filter(
          (event) =>
            event.recordType !== 'news' && getEventStockCodes(event).includes(String(item.code))
        )
        const hasPending = relatedEvents.some((event) => event.status === 'tracking')
        const hasAlert = Boolean(String(item?.alert || '').trim())
        const isStopLoss = isStopLossTriggered(item, { allQuotesStale: stopLossQuotesStale })
        const displayMetric = getHoldingDisplayMetric(item)
        const priority = hasAlert || isStopLoss ? 'A' : hasPending ? 'B' : 'C'
        const needsAttention = Boolean(isStopLoss || hasAlert || hasPending)
        return {
          h: item,
          meta,
          T: targetEntry,
          relatedEvents,
          displayMetric,
          hasAlert,
          isStopLoss,
          hasPending,
          needsAttention,
          priority,
        }
      }),
    [sorted, targets, currentNewsEvents, getEventStockCodes, STOCK_META, stopLossQuotesStale]
  )

  const top5 = useMemo(
    () => [...H].sort((a, b) => compareNullableMetricDesc(a, b, 'value')).slice(0, 5),
    [H]
  )
  const winners = useMemo(
    () =>
      H.filter((item) => {
        const metric = getHoldingDisplayMetric(item)
        return metric.pnl != null && metric.pnl > 0
      }).sort((a, b) => compareNullableMetricDesc(a, b, 'pct')),
    [H]
  )
  const losers = useMemo(
    () =>
      H.filter((item) => {
        const metric = getHoldingDisplayMetric(item)
        return metric.pnl != null && metric.pnl < 0
      }).sort((a, b) => -compareNullableMetricDesc(a, b, 'pct')),
    [H]
  )
  const attentionSelection = confirmedMetricField(portfolioReadings, activePortfolioId, 'holdings')
  const attentionHoldings = attentionSelection
    ? metricHoldingsFromSelection(attentionSelection, sorted)
    : effectiveMetricHoldings(sorted)
  const attentionCodes = new Set(attentionHoldings.map((row) => row.code))
  const attentionRows = scanRows.filter((item) => attentionCodes.has(item.h.code))
  const stopLossCodes = new Set(
    attentionRows.filter((item) => item.isStopLoss).map((item) => item.h.code)
  )
  const alertCodes = new Set(
    attentionRows.filter((item) => item.hasAlert).map((item) => item.h.code)
  )
  const pendingCount = new Set(
    scanRows.flatMap((item) =>
      item.relatedEvents.filter((event) => event.status === 'tracking').map((event) => event.id)
    )
  ).size
  const overlapCount = [...stopLossCodes].filter((code) => alertCodes.has(code)).length
  const attentionBreakdown = {
    stopLossCount: stopLossCodes.size,
    alertCount: alertCodes.size,
    pendingEventCount: pendingCount,
    overlapCount,
  }
  const attentionCount = new Set([...stopLossCodes, ...alertCodes]).size + pendingCount
  const targetUpdateCount = scanRows.filter(
    (item) =>
      item.T?.isNew &&
      readTargetEligibility(dossierByCode.get(item.h.code) || {}).targetPresence ===
        'eligible-source'
  ).length
  const attentionSummary = useMemo(() => {
    const reasons = []

    if (attentionBreakdown.stopLossCount > 0) {
      reasons.push(`從買進跌 12% 以上 ${attentionBreakdown.stopLossCount} 檔`)
    }
    if (attentionBreakdown.alertCount > 0) {
      reasons.push(`有提醒 ${attentionBreakdown.alertCount} 檔`)
    }
    if (attentionBreakdown.pendingEventCount > 0) {
      reasons.push(`待驗事件 ${attentionBreakdown.pendingEventCount} 件`)
    }

    return reasons.join(' / ')
  }, [
    attentionBreakdown.alertCount,
    attentionBreakdown.pendingEventCount,
    attentionBreakdown.stopLossCount,
  ])

  const dataRefreshRows = useMemo(
    () =>
      dossiersToUse
        .filter((dossier) => !isSkippedTargetPriceInstrumentType(dossier))
        .map((dossier) => {
          const targetRead = readTargetEligibility(dossier || {})
          const targetStatus =
            targetRead.contributions.length === 0 && targetRead.aggregate
              ? 'fresh'
              : targetRead.freshness
          const fundamentalStatus = dossier?.freshness?.fundamentals || 'missing'
          const finmindDegraded =
            dossier?.finmindDegraded && typeof dossier.finmindDegraded === 'object'
              ? dossier.finmindDegraded
              : null
          const weight = (status) => {
            if (status === 'failed') return 3
            if (status === 'missing') return 2
            if (status === 'stale' || status === 'aging') return 1
            return 0
          }
          const baseSeverity = weight(targetStatus) + weight(fundamentalStatus)
          // Target source label for UI distinction (Task 7):
          // 'analyst' = cron-collected broker report, 'per-band' = PER-band estimate,
          // 'seed' = manually seeded, null = no targets yet
          const targetSource = dossier.targetSource || null
          const topTarget = targetRead.rows[0] || null
          const targetLabel = topTarget
            ? `${topTarget.firm || '券商未確認'} 目標參考 ${topTarget.value ?? '—'}（${topTarget.eligible ? `本人登錄 ${formatTargetReportDay(topTarget.date)}` : '報告日期不明，已留作參考'}）`
            : null
          // Classification confidence — surface 待分類/待確認 for stocks
          // outside the knowledge base coverage (P1 from multi-LLM review)
          const cls = dossier.classification || {}
          const lowConfidenceFields = ['industry', 'strategy'].filter(
            (f) => !cls[f]?.value || cls[f]?.value === '待分類'
          )
          const classificationNote =
            lowConfidenceFields.length > 0
              ? `這檔還在補標籤：${lowConfidenceFields.join('、')}`
              : null
          const staleUpdatedAt =
            finmindDegraded?.fallbackAt ||
            dossier?.fundamentals?.updatedAt ||
            (topTarget?.eligible ? topTarget.date : null) ||
            null
          const staleCopy =
            finmindDegraded?.staleCopy ||
            ((targetStatus === 'stale' ||
              targetStatus === 'aging' ||
              fundamentalStatus === 'stale' ||
              fundamentalStatus === 'aging') &&
            staleUpdatedAt
              ? buildStaleRefreshCopy(staleUpdatedAt)
              : '')
          const severity = finmindDegraded?.reason ? Math.max(baseSeverity, 2) : baseSeverity
          return {
            code: dossier.code,
            name: dossier.name,
            targetStatus,
            fundamentalStatus,
            severity,
            targetSource,
            targetLabel,
            classificationNote,
            degradedReason: finmindDegraded?.reason || '',
            degradedMessage: finmindDegraded?.message || '',
            staleCopy,
            fallbackAt: finmindDegraded?.fallbackAt || null,
            fallbackAgeLabel: finmindDegraded?.fallbackAgeLabel || '',
            targetUpdatedAt: topTarget?.eligible ? topTarget.date : null,
            fundamentalsUpdatedAt: dossier.fundamentals?.updatedAt || null,
          }
        })
        .filter((item) => item.severity > 0 || item.classificationNote || item.degradedReason)
        .sort((a, b) => b.severity - a.severity || String(a.code).localeCompare(String(b.code))),
    [dossiersToUse]
  )

  const todayRefreshKey = todayMarketClock.marketDate
  const reportRefreshCandidates = useMemo(
    () =>
      buildReportRefreshCandidates({
        holdings: H,
        dossierByCode,
        reportRefreshMeta,
        newsEvents: currentNewsEvents,
        todayRefreshKey,
        getEventStockCodes,
        isClosedEvent,
        getHoldingMarketValue,
      }),
    [
      H,
      dossierByCode,
      reportRefreshMeta,
      currentNewsEvents,
      todayRefreshKey,
      getEventStockCodes,
      isClosedEvent,
      getHoldingMarketValue,
    ]
  )

  return {
    H,
    W,
    D,
    dossierByCode,
    currentNewsEvents,
    totalVal,
    totalCost,
    totalPnl,
    portfolioMetrics: aggregate,
    missingPriceCount,
    unpricedHoldings,
    missingCostCount,
    missingCostHoldings,
    hasIncompletePnl,
    hasIncompleteMetrics,
    todayTotalPnl,
    // #46: the hero's `較前一交易日收盤` needs the PRIOR-CLOSE denominator, which only this metric has.
    // Exposed at the top level because the hero reads the active portfolio, not the overview rows.
    todayRetPct: todayMetrics.todayRetPct,
    todayPnlHasPriceData: todayMetrics.hasPriceData,
    todayPnlIsStale: todayMetrics.isStale,
    retPct,
    todayMarketClock,
    activeMarketDate,
    marketPriceSync,
    holdingsIntegrityIssues,
    missingTrackedQuoteCodes,
    shouldTriggerPostCloseSelfHeal,
    overviewPortfolios,
    overviewTotalValue,
    overviewTotalPnl,
    overviewPnlReason,
    overviewQuoteDates,
    overviewMissingPriceCount,
    overviewUnpricedHoldings,
    overviewHasIncompleteMetrics,
    portfolioHeadlineEnvelope,
    displayedMissingPriceCount,
    displayedHasIncompleteMetrics,
    overviewDuplicateHoldings,
    overviewPendingItems,
    urgentCount,
    holdingAlertCount,
    pendingEventsTodayCount,
    todayAlertSummary,
    viewMode,
    coverageState,
    watchlistRows,
    watchlistFocus,
    scanRows,
    top5,
    winners,
    losers,
    attentionCount,
    attentionBreakdown,
    attentionSummary,
    pendingCount,
    targetUpdateCount,
    dataRefreshRows,
    completionData,
    todayRefreshKey,
    reportRefreshCandidates,
  }
}
