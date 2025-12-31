import {
  FINMIND_DOSSIER_DATASET_PLAN,
  FINMIND_DATASET_REGISTRY,
  FINMIND_ROUTE_DATASET_KEYS,
  createFinMindMethodRegistry,
} from './finmindDatasetRegistry.js'
import {
  fetchFinMindDataset,
  fetchFinMindDatasetState,
  fetchFinMindRawDataset,
  projectFinMindRangeMetadata,
} from './finmindClient.js'
import {
  attachSourceProvenance,
  createSourceResult,
  createStockDataSource,
  normalizeFallbackReason,
  normalizeSourceProvenance,
} from './sourceAdapter.js'

/**
 * @typedef {(
 *   code: string,
 *   request?: FinMindRequestOptions,
 *   options?: FinMindRequestOptions
 * ) => Promise<FinMindDataRow[]>} FinMindDataMethod
 */

/**
 * @typedef {(
 *   code: string,
 *   request?: FinMindRequestOptions,
 *   options?: FinMindRequestOptions
 * ) => Promise<FinMindDatasetState>} FinMindStateMethod
 */

/**
 * @typedef {{
 *   [key: string]: unknown,
 *   startDate?: string,
 *   endDate?: string,
 *   days?: number,
 *   months?: number,
 *   windowDays?: number,
 *   windowMonths?: number,
 *   cacheOk?: boolean,
 *   forceFresh?: boolean | 'cache-stale-only' | 'unconditional',
 *   signal?: AbortSignal,
 *   timeoutMs?: number,
 * }} FinMindMethodRequest
 */

/**
 * @typedef {Partial<Pick<FinMindMethodRequest, 'startDate' | 'endDate' | 'days' | 'months' | 'windowDays' | 'windowMonths' | 'cacheOk' | 'forceFresh' | 'timeoutMs'>> & Omit<FinMindMethodRequest, 'startDate' | 'endDate' | 'days' | 'months' | 'windowDays' | 'windowMonths' | 'cacheOk' | 'forceFresh' | 'timeoutMs'>} FinMindRequestOptions
 */

/**
 * @typedef {{
 *   reason: string,
 *   message: string | null,
 * }} FinMindStateError
 *
 * @typedef {{
 *   data: unknown[],
 *   isStale: boolean,
 *   error: FinMindStateError | null,
 *   degraded: boolean,
 *   fetchedAt: string | null,
 *   source: string,
 *   provenance?: import('./sourceAdapter.js').SourceProvenance,
 *   fallbackSnapshot: unknown | null,
 * }} FinMindDatasetState
 *
 * @typedef {unknown} FinMindDataRow
 */

/**
 * @typedef {{
 *   institutional: FinMindDataMethod,
 *   margin: FinMindDataMethod,
 *   valuation: FinMindDataMethod,
 *   price: FinMindDataMethod,
 *   adjustedPrice: FinMindDataMethod,
 *   financials: FinMindDataMethod,
 *   balanceSheet: FinMindDataMethod,
 *   cashFlow: FinMindDataMethod,
 *   dividend: FinMindDataMethod,
 *   dividendResult: FinMindDataMethod,
 *   capitalReductionReferencePrice: FinMindDataMethod,
 *   revenue: FinMindDataMethod,
 *   shareholding: FinMindDataMethod,
 *   news: FinMindDataMethod,
 *   risk: FinMindDataMethod,
 * }} FinMindMethodRegistry
 *
 * @typedef {{
 *   institutional: FinMindStateMethod,
 *   margin: FinMindStateMethod,
 *   valuation: FinMindStateMethod,
 *   price: FinMindStateMethod,
 *   adjustedPrice: FinMindStateMethod,
 *   financials: FinMindStateMethod,
 *   balanceSheet: FinMindStateMethod,
 *   cashFlow: FinMindStateMethod,
 *   dividend: FinMindStateMethod,
 *   dividendResult: FinMindStateMethod,
 *   capitalReductionReferencePrice: FinMindStateMethod,
 *   revenue: FinMindStateMethod,
 *   shareholding: FinMindStateMethod,
 *   news: FinMindStateMethod,
 *   risk: FinMindStateMethod,
 * }} FinMindStateMethodRegistry
 */

/** @type {NonNullable<FinMindMethodRegistry>} */
export const finmindMethodRegistry = /** @type {FinMindMethodRegistry} */ (
  createFinMindMethodRegistry(fetchFinMindDataset)
)
/** @type {NonNullable<FinMindStateMethodRegistry>} */
export const finmindStateMethodRegistry = /** @type {FinMindStateMethodRegistry} */ (
  createFinMindMethodRegistry(fetchFinMindDatasetState)
)
/** @type {FinMindMethodRegistry} */
export const finmindRawMethodRegistry = /** @type {FinMindMethodRegistry} */ (
  createFinMindMethodRegistry(fetchFinMindRawDataset)
)

/**
 * @typedef {'institutional'|'margin'|'valuation'|'price'|'adjustedPrice'|'financials'|'balanceSheet'|'cashFlow'|'dividend'|'dividendResult'|'capitalReductionReferencePrice'|'revenue'|'shareholding'|'news'|'risk'} FinMindDatasetKey
 * @param {FinMindDatasetKey} datasetKey
 * @param {keyof FinMindMethodRequest} field
 * @param {number} fallback
 * @returns {number}
 */
function getDefaultRequestValue(datasetKey, field, fallback = 0) {
  const value = Number(FINMIND_DATASET_REGISTRY?.[datasetKey]?.defaultRequest?.[field])
  return Number.isFinite(value) && value > 0 ? value : fallback
}

/**
 * @param {string} code
 * @param {number} [days=30]
 * @param {FinMindRequestOptions} [options]
 * @returns {Promise<FinMindDataRow[]>}
 */
export async function fetchInstitutionalChip(
  code,
  days = getDefaultRequestValue('institutional', 'days', 30),
  options = {}
) {
  return finmindMethodRegistry.institutional(code, { days }, options)
}

/**
 * @param {string} code
 * @param {number} [days=30]
 * @param {FinMindRequestOptions} [options]
 * @returns {Promise<FinMindDataRow[]>}
 */
export async function fetchMarginTrading(
  code,
  days = getDefaultRequestValue('margin', 'days', 30),
  options = {}
) {
  return finmindMethodRegistry.margin(code, { days }, options)
}

/**
 * @param {string} code
 * @param {number} [days=365]
 * @param {FinMindRequestOptions} [options]
 * @returns {Promise<FinMindDataRow[]>}
 */
export async function fetchValuationHistory(
  code,
  days = getDefaultRequestValue('valuation', 'days', 365),
  options = {}
) {
  return finmindMethodRegistry.valuation(code, { days }, options)
}

/**
 * @param {string} code
 * @param {number} [days=30]
 * @param {FinMindRequestOptions} [options]
 * @returns {Promise<FinMindDataRow[]>}
 */
export async function fetchPriceHistory(
  code,
  days = getDefaultRequestValue('price', 'days', 30),
  options = {}
) {
  return finmindMethodRegistry.price(code, { days, cacheOk: true }, options)
}

/**
 * @param {string} code
 * @param {number} [days=30]
 * @param {FinMindRequestOptions} [options]
 * @returns {Promise<FinMindDataRow[]>}
 */
export async function fetchAdjustedPriceHistory(
  code,
  days = getDefaultRequestValue('adjustedPrice', 'days', 30),
  options = {}
) {
  return finmindMethodRegistry.adjustedPrice(code, { days, cacheOk: true }, options)
}

/**
 * @param {string} code
 * @param {string | null | undefined} [startDate]
 * @param {FinMindRequestOptions} [options]
 * @returns {Promise<FinMindDataRow[]>}
 */
export async function fetchFinancialStatements(code, startDate, options = {}) {
  return finmindMethodRegistry.financials(code, { startDate }, options)
}

/**
 * @param {string} code
 * @param {string | null | undefined} [startDate]
 * @param {FinMindRequestOptions} [options]
 * @returns {Promise<FinMindDataRow[]>}
 */
export async function fetchBalanceSheet(code, startDate, options = {}) {
  return finmindMethodRegistry.balanceSheet(code, { startDate }, options)
}

/**
 * @param {string} code
 * @param {string | null | undefined} [startDate]
 * @param {FinMindRequestOptions} [options]
 * @returns {Promise<FinMindDataRow[]>}
 */
export async function fetchCashFlowStatements(code, startDate, options = {}) {
  return finmindMethodRegistry.cashFlow(code, { startDate }, options)
}

/**
 * @param {string} code
 * @param {FinMindRequestOptions} [options]
 * @returns {Promise<FinMindDataRow[]>}
 */
export async function fetchDividendHistory(code, options = {}) {
  return finmindMethodRegistry.dividend(code, {}, options)
}

/**
 * @param {string} code
 * @param {number} [days=1825]
 * @param {FinMindRequestOptions} [options]
 * @returns {Promise<FinMindDataRow[]>}
 */
export async function fetchDividendResults(
  code,
  days = getDefaultRequestValue('dividendResult', 'days', 1825),
  options = {}
) {
  return finmindMethodRegistry.dividendResult(code, { days }, options)
}

/**
 * @param {string} code
 * @param {number} [days=1825]
 * @param {FinMindRequestOptions} [options]
 * @returns {Promise<FinMindDataRow[]>}
 */
export async function fetchCapitalReductionReferencePrices(
  code,
  days = getDefaultRequestValue('capitalReductionReferencePrice', 'days', 1825),
  options = {}
) {
  return finmindMethodRegistry.capitalReductionReferencePrice(code, { days }, options)
}

/**
 * @param {string} code
 * @param {number} [months=24]
 * @param {FinMindRequestOptions} [options]
 * @returns {Promise<FinMindDataRow[]>}
 */
export async function fetchRevenueHistory(
  code,
  months = getDefaultRequestValue('revenue', 'months', 24),
  options = {}
) {
  return finmindMethodRegistry.revenue(code, { months }, options)
}

/**
 * @param {string} code
 * @param {number} [days=120]
 * @param {FinMindRequestOptions} [options]
 * @returns {Promise<FinMindDataRow[]>}
 */
export async function fetchShareholdingHistory(
  code,
  days = getDefaultRequestValue('shareholding', 'days', 120),
  options = {}
) {
  return finmindMethodRegistry.shareholding(code, { days }, options)
}

/**
 * @param {string} code
 * @param {number} [days=21]
 * @param {FinMindRequestOptions} [options]
 * @returns {Promise<FinMindDataRow[]>}
 */
export async function fetchStockNews(
  code,
  days = getDefaultRequestValue('news', 'days', 21),
  options = {}
) {
  return finmindMethodRegistry.news(code, { days }, options)
}

function createFinMindErrorProvenance(error = null) {
  return normalizeSourceProvenance({
    source: 'finmind',
    fetchedAt: new Date().toISOString(),
    freshness: 'fallback',
    preliminary: false,
    fallbackReason: normalizeFallbackReason(error) || 'http-5xx',
  })
}

function createFinMindAggregateProvenance(datasets = {}) {
  const states = Object.values(datasets)
  const fallbackState = states.find((state) => state?.error?.reason || state?.degraded)
  const firstProvenance = states.find((state) => state?.provenance)?.provenance || null

  return normalizeSourceProvenance({
    source: 'finmind',
    fetchedAt: firstProvenance?.fetchedAt || new Date().toISOString(),
    freshness: fallbackState ? 'fallback' : firstProvenance?.freshness || 'live',
    preliminary: false,
    fallbackReason: fallbackState
      ? normalizeFallbackReason(fallbackState?.error?.reason || fallbackState?.provenance)
      : null,
  })
}

function buildRiskDossierDataSlice(state = null) {
  const active = Array.isArray(state?.data) ? state.data : []
  const provenance = state?.provenance || active?.provenance || null
  const slice = {
    active,
    source: provenance,
  }
  return provenance ? attachSourceProvenance(slice, provenance) : slice
}

/**
 * @typedef {NonNullable<Pick<FinMindDatasetState, 'error' | 'fallbackSnapshot'>>} FinMindDossierMeta
 * @typedef {{
 *   active: unknown[],
 *   source: import('./sourceAdapter.js').SourceProvenance | null,
 * }} FinMindRiskDossierData
 */

/**
 * @param {string} code
 * @param {FinMindRequestOptions} [options]
 * @returns {Promise<Record<string, unknown[] | FinMindRiskDossierData>>}
 */
export async function fetchStockDossierData(code, options = {}) {
  const state = await fetchStockDossierDataState(code, options)
  attachSourceProvenance(state.data, state.provenance || { source: 'finmind' })
  return state.data
}

/**
 * @typedef {Record<string, FinMindDatasetState>} FinMindDossierDatasetMap
 */

function resolveFinMindPerDatasetForceFresh(forceFresh, datasetKey) {
  if (!forceFresh || typeof forceFresh !== 'object' || Array.isArray(forceFresh)) {
    return forceFresh
  }
  if (!(datasetKey in forceFresh)) {
    return forceFresh
  }
  return forceFresh[datasetKey]
}

/**
 * @typedef {{
 *   data: Record<string, unknown[] | FinMindRiskDossierData>,
 *   datasets: FinMindDossierDatasetMap,
 *   isStale: boolean,
 *   error: FinMindStateError | null,
 *   degraded: boolean,
 *   provenance?: import('./sourceAdapter.js').SourceProvenance,
 *   fallbackSnapshot: unknown | null,
 * }} FinMindDossierState
 */

/**
 * PR-B R5 (Codex R2 P0): selective dataset fetch. Pre-R5 every
 * dossier enrichment burned the full 12-dataset plan even when only
 * 1-3 datasets were actually missing — Codex measured 105+ FinMind
 * requests on a single drawer open for 2313, and the chip stayed
 * at "研究資料 3/6" after 15s because quota+latency burned waiting
 * on the irrelevant datasets. With `options.datasetKeys: string[]`,
 * the caller can scope the fan-out to only the missing keys; absent
 * keys keep the existing full-plan behavior so unaware callers
 * still work.
 *
 * @param {string} code
 * @param {FinMindRequestOptions & { datasetKeys?: readonly string[] }} [options]
 * @returns {Promise<FinMindDossierState>}
 */
export async function fetchStockDossierDataState(code, options = {}) {
  // PR-B R7 (Codex R5 P2): explicit `datasetKeys` semantics —
  //   - undefined / not an array: full plan (existing behavior).
  //   - non-empty array: scope to those keys (post-R5 selective fetch).
  //   - empty array: scope to nothing (returns empty dossier state).
  // Pre-R7 an empty array silently fell back to the full plan, which
  // was a footgun for callers that meant "fetch nothing because the
  // dossier is already complete".
  const requestedKeys = Array.isArray(options.datasetKeys) ? options.datasetKeys : null
  const scopedPlan =
    requestedKeys === null
      ? FINMIND_DOSSIER_DATASET_PLAN
      : FINMIND_DOSSIER_DATASET_PLAN.filter((entry) => requestedKeys.includes(entry.datasetKey))
  // R7: when caller passed datasetKeys but none matched the plan
  // (e.g. typo or all-empty), respect the caller's intent — return
  // an empty result instead of silently re-running the full plan.
  // The hook layer filters before calling, so this branch should
  // be rare in practice.
  const effectivePlan = scopedPlan
  const settled = await Promise.allSettled(
    effectivePlan.map(({ datasetKey, request }) =>
      finmindStateMethodRegistry[datasetKey](code, request, {
        ...options,
        forceFresh: resolveFinMindPerDatasetForceFresh(options?.forceFresh, datasetKey),
      })
    )
  )

  /** @type {FinMindDossierDatasetMap} */
  const datasets = Object.fromEntries(
    effectivePlan.map(({ datasetKey }, index) => {
      const result = settled[index]
      if (result?.status === 'fulfilled') {
        return [datasetKey, result.value]
      }

      const message = String(result?.reason?.message || '').trim()
      const provenance = createFinMindErrorProvenance(message || result?.reason)
      const data = attachSourceProvenance([], provenance)
      return [
        datasetKey,
        {
          data,
          // The route error still owns this attempt's official diagnostics.
          ...projectFinMindRangeMetadata(result?.reason?.payload),
          isStale: false,
          error: {
            reason: /upstream.schema.error|upstream.payload.malformed/i.test(message)
              ? 'upstream-schema-error'
              : /unauthorized|forbidden|401|auth/i.test(message)
                ? 'auth-required'
                : /quota|upper limit|rate limit|429|402/i.test(message)
                  ? 'quota-exceeded'
                  : /timeout|timed out|503|504|502/i.test(message)
                    ? 'api-timeout'
                    : 'analysis-unavailable',
            message: message || null,
          },
          degraded: false,
          fetchedAt: null,
          source: 'finmind',
          provenance,
          fallbackSnapshot: null,
        },
      ]
    })
  )

  const degradedStates = Object.values(datasets).filter((state) => state?.error?.reason)
  const fallbackSnapshot =
    degradedStates.find((state) => state?.fallbackSnapshot)?.fallbackSnapshot || null
  const provenance = createFinMindAggregateProvenance(datasets)
  // PR-B R5: only emit data slices for the datasets we actually
  // fetched. Pre-R5 the loop iterated the full plan and produced
  // empty arrays for unfetched keys, which downstream consumers
  // (like `mapFinMindToFundamentals`) would treat as "fetched and
  // empty" — masking missing data.
  const data = Object.fromEntries(
    effectivePlan.map(({ datasetKey }) => [
      datasetKey,
      datasetKey === 'risk'
        ? buildRiskDossierDataSlice(datasets[datasetKey])
        : Array.isArray(datasets[datasetKey]?.data)
          ? datasets[datasetKey].data
          : [],
    ])
  )
  attachSourceProvenance(data, provenance)

  return {
    data,
    datasets,
    isStale: degradedStates.some((state) => state?.isStale),
    error: degradedStates[0]?.error || null,
    degraded: degradedStates.some((state) => state?.degraded),
    provenance,
    fallbackSnapshot,
  }
}

export async function fetchFinMindDatasetSourceResult(
  datasetKey,
  code,
  request = {},
  options = {}
) {
  const state = await fetchFinMindDatasetState(datasetKey, code, request, options)
  return createSourceResult(state.data, state.provenance || { source: 'finmind' })
}

export function createFinMindSourceAdapter(datasetKey, request = {}) {
  // An acquisition-only dataset (cron total-return oracle input: split / parValueChange)
  // has no public route transform — the generic source adapter must never claim to
  // serve it and must never emit an HTTP request for it, even when the exported factory
  // is called directly (Codex N5 exported-factory leak). canSatisfy short-circuits and
  // fetch fails closed before any route call.
  const routeServiceable = !FINMIND_DATASET_REGISTRY?.[datasetKey]?.acquisitionOnly
  return createStockDataSource({
    name: `finmind:${datasetKey}`,
    source: 'finmind',
    canSatisfy(query) {
      const code = typeof query === 'string' ? query : query?.code
      return Boolean(
        FINMIND_DATASET_REGISTRY?.[datasetKey] && routeServiceable && String(code || '').trim()
      )
    },
    async fetch(query) {
      if (!routeServiceable) {
        throw new Error(
          `FinMind dataset "${datasetKey}" is acquisition-only (no public route); fetch via queryFinMindDataset(), not the generic source adapter.`
        )
      }
      const code = typeof query === 'string' ? query : query?.code
      const queryRequest =
        query && typeof query === 'object' && query.request && typeof query.request === 'object'
          ? query.request
          : {}
      const queryOptions =
        query && typeof query === 'object' && query.options && typeof query.options === 'object'
          ? query.options
          : {}
      const state = await fetchFinMindDatasetState(
        datasetKey,
        code,
        { ...request, ...queryRequest },
        queryOptions
      )
      return attachSourceProvenance(state.data, state.provenance || { source: 'finmind' })
    },
  })
}

export const finmindSourceAdapterRegistry = Object.freeze(
  Object.fromEntries(
    // Route-capable keys only: an acquisition-only dataset (cron total-return oracle
    // input) has no route transform, so a generic source adapter would report
    // canSatisfy=true then 400 on fetch (Codex N5).
    FINMIND_ROUTE_DATASET_KEYS.map((datasetKey) => [
      datasetKey,
      createFinMindSourceAdapter(datasetKey),
    ])
  )
)
