import { finmindFailureReason, readFinmindDatasetState } from './finmindHistory.js'
import { getInstrumentTypeKey, getInstrumentTypeLabel } from './instrumentTypes.js'
import { mapFinMindToFundamentals } from './dataAdapters/finmindFundamentalsMapper.js'

export const FINMIND_DAILY_CONFIRMATION_DATASET_KEYS = [
  'institutional',
  'valuation',
  'margin',
  'shareholding',
]

export const FINMIND_REQUIRED_CONFIRMATION_DATASET_KEYS = ['institutional', 'valuation', 'margin']

export const FINMIND_MONTHLY_AVAILABILITY_DATASET_KEYS = [
  'revenue',
  'financials',
  'balanceSheet',
  'cashFlow',
]

export const FINMIND_PROMPT_DATASET_KEYS = [
  'institutional',
  'valuation',
  'margin',
  'revenue',
  'financials',
  'balanceSheet',
  'cashFlow',
  'shareholding',
]

export const PUBLISH_SCHEDULE_TPE = Object.freeze({
  institutional: Object.freeze({ hour: 16, minute: 30 }),
  valuation: Object.freeze({ hour: 18, minute: 0 }),
  shareholding: Object.freeze({ hour: 16, minute: 30 }),
  margin: Object.freeze({ hour: 21, minute: 0 }),
})

// Lists canonical instrument type keys for which a daily confirmation dataset is not applicable.
export const DATASET_APPLICABILITY = Object.freeze({
  institutional: Object.freeze(['warrant']),
  valuation: Object.freeze(['etf', 'warrant', 'index', 'bond']),
  margin: Object.freeze(['etf', 'warrant', 'index', 'bond']),
  shareholding: Object.freeze(['etf', 'warrant', 'index', 'bond']),
})

function normalizeCodeList(codes = []) {
  return Array.from(
    new Set(
      (Array.isArray(codes) ? codes : []).map((code) => String(code || '').trim()).filter(Boolean)
    )
  )
}

function hasCanonicalPromptRevenue(dossier = null) {
  const revenue = dossier?.fundamentals?.revenue
  return Boolean(
    revenue &&
    typeof revenue === 'object' &&
    !Array.isArray(revenue) &&
    (revenue.period || revenue.revenuePeriod || revenue.value != null || revenue.freshness)
  )
}

export function summarizeFinMindPromptDatasets(finmind = null, dossier = null) {
  const datasetCounts = Object.fromEntries(
    FINMIND_PROMPT_DATASET_KEYS.map((key) => [
      key,
      key === 'revenue' && hasCanonicalPromptRevenue(dossier)
        ? 1
        : Array.isArray(finmind?.[key])
          ? finmind[key].length
          : 0,
    ])
  )

  const availableCount = Object.values(datasetCounts).filter((count) => count > 0).length

  return {
    ...datasetCounts,
    availableCount,
    missingCount: FINMIND_PROMPT_DATASET_KEYS.length - availableCount,
  }
}

function toFinMindPromptDatasetKeys(datasetKeys = FINMIND_PROMPT_DATASET_KEYS) {
  const keys = Array.isArray(datasetKeys) ? datasetKeys : FINMIND_PROMPT_DATASET_KEYS
  return Array.from(
    new Set(
      keys
        .map((key) => String(key || '').trim())
        .filter((key) => FINMIND_PROMPT_DATASET_KEYS.includes(key))
    )
  )
}

function isRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
}

function buildCanonicalFundamentalsFromFinMind({ code = '', finmind = {}, existing = null } = {}) {
  const mapped = mapFinMindToFundamentals(finmind, { code })
  if (!mapped) return existing

  const current = isRecord(existing) ? existing : {}
  const entry = mapped.entry
    ? {
        ...mapped.entry,
        note: [mapped.entry.note, `finmind completeness=${mapped.completeness}`]
          .filter(Boolean)
          .join(' | '),
      }
    : null
  const quarterly =
    mapped.latestQuarter || mapped.quarterlyEps != null || mapped.quarterlyRoe != null
      ? {
          ...(isRecord(current.quarterly) ? current.quarterly : {}),
          period: mapped.latestQuarter || null,
          eps: mapped.quarterlyEps,
          roe: mapped.quarterlyRoe,
          source: 'finmind',
          roePolicy: 'quarterly net income / same-quarter equity',
          ...(mapped.provenance?.roe ? { provenance: { roe: mapped.provenance.roe } } : {}),
        }
      : current.quarterly

  return {
    ...current,
    ...(entry || {}),
    ...(quarterly ? { quarterly } : {}),
    ...(mapped.balanceSheet.length > 0 ? { balanceSheet: mapped.balanceSheet } : {}),
    ...(mapped.cashFlow.length > 0 ? { cashFlow: mapped.cashFlow } : {}),
  }
}

function mergeFinMindIntoPromptDossier({
  dossier,
  code = '',
  nextFinMind = {},
  degradedMeta,
  sourceEntry,
}) {
  const dossierFinMind = isRecord(dossier?.finmind) ? dossier.finmind : {}
  const mergedFinMind = {
    ...dossierFinMind,
    ...nextFinMind,
    datasets: {
      ...(dossierFinMind.datasets || {}),
      ...(nextFinMind.datasets || {}),
    },
  }
  return {
    ...dossier,
    finmind: mergedFinMind,
    fundamentals: buildCanonicalFundamentalsFromFinMind({
      code,
      finmind: mergedFinMind,
      existing: dossier?.fundamentals || null,
    }),
    finmindDegraded: degradedMeta || dossier.finmindDegraded || null,
    sources: sourceEntry
      ? {
          ...(isRecord(dossier.sources) ? dossier.sources : {}),
          finmind: sourceEntry,
        }
      : dossier.sources,
  }
}

/**
 * @param {Array<{ code?: string, finmind?: any }> | Map<string, any>} dossiers
 * @param {string[]} codes
 * @returns {Record<string, string[]>}
 */
export function getMissingPromptKeysByCode(dossiers, codes) {
  const normalizedCodes = normalizeCodeList(codes)
  const dossierByCode = dossiers instanceof Map ? dossiers : new Map()
  if (!(dossiers instanceof Map)) {
    for (const dossier of Array.isArray(dossiers) ? dossiers : []) {
      const code = String(dossier?.code || '').trim()
      if (code) dossierByCode.set(code, dossier)
    }
  }

  return Object.fromEntries(
    normalizedCodes
      .map((code) => {
        const dossier = dossierByCode.get(code)
        if (!dossier) return null
        const missing = toFinMindPromptDatasetKeys().filter(
          (key) => !summarizeFinMindPromptDatasets(dossier?.finmind, dossier)[key]
        )
        if (missing.length === 0) return null
        return [code, missing]
      })
      .filter(Boolean)
  )
}

/**
 * @param {Array<{ code?: string, finmind?: any }> | Map<string, any>} dossiers
 * @returns {Record<string, { hit: boolean }>}
 */
export function getFinMindPromptKeyCoverage(dossiers) {
  const targetDossiers = Array.isArray(dossiers)
    ? dossiers
    : dossiers instanceof Map
      ? Array.from(dossiers.values())
      : []
  const summary = Object.fromEntries(
    FINMIND_PROMPT_DATASET_KEYS.map((key) => [key, { hit: false }])
  )

  for (const dossier of targetDossiers) {
    const counts = summarizeFinMindPromptDatasets(dossier?.finmind, dossier)
    for (const key of FINMIND_PROMPT_DATASET_KEYS) {
      if (counts[key] > 0) summary[key].hit = true
    }
  }

  return summary
}

/**
 * Deprecated: retained for compatibility.
 * Prefer getMissingPromptKeysByCode + getFinMindPromptKeyCoverage for per-key coverage decisions.
 */
export function hasFinMindPromptData(finmind = null, dossier = null) {
  return summarizeFinMindPromptDatasets(finmind, dossier).availableCount > 0
}

function normalizeMarketDate(value = '') {
  return String(value || '')
    .trim()
    .replace(/\//g, '-')
    .slice(0, 10)
}

function extractLatestDatasetDate(rows = []) {
  return (
    (Array.isArray(rows) ? rows : [])
      .map((row) => normalizeMarketDate(row?.date))
      .filter(Boolean)
      .sort((a, b) => b.localeCompare(a))[0] || null
  )
}

function toDateValue(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : new Date(value)
  if (value == null || value === '') return null

  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function formatTaipeiPublishDateTime(marketDate, schedule) {
  const normalizedMarketDate = normalizeMarketDate(marketDate)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalizedMarketDate)) return ''

  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const hour = String(Number(schedule?.hour || 0)).padStart(2, '0')
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const minute = String(Number(schedule?.minute || 0)).padStart(2, '0')
  return `${normalizedMarketDate}T${hour}:${minute}:00+08:00`
}

function resolveTaipeiPublishCutoff(marketDate, schedule) {
  const publishDateTime = formatTaipeiPublishDateTime(marketDate, schedule)
  return publishDateTime ? toDateValue(publishDateTime) : null
}

export function resolveConfirmationRequirement({ datasetKey, marketDate, now } = {}) {
  const schedule = PUBLISH_SCHEDULE_TPE[String(datasetKey || '').trim()]
  if (!schedule) return 'required'

  const publishCutoff = resolveTaipeiPublishCutoff(marketDate, schedule)
  const nowDate = toDateValue(now) || new Date()
  if (!publishCutoff) return 'required'

  return nowDate < publishCutoff ? 'waiting_for_publish' : 'required'
}

export function isDatasetNotApplicableForDossier(datasetKey, dossier) {
  const instrumentTypeKey = getInstrumentTypeKey(dossier)
  const skippedTypes = DATASET_APPLICABILITY[String(datasetKey || '').trim()] || []
  return Boolean(instrumentTypeKey && skippedTypes.includes(instrumentTypeKey))
}

function resolveFinMindQuotaReason(dossier, datasetKey) {
  const datasetState = dossier?.finmind?.datasets?.[datasetKey]
  const wrapperDatasetState = dossier?.finmind?.__meta?.perDataset?.[datasetKey]
  const candidates = [
    datasetState?.degradedMeta?.reason,
    datasetState?.error?.reason,
    wrapperDatasetState?.degradedMeta?.reason,
    wrapperDatasetState?.error?.reason,
  ]

  return candidates.map((value) => String(value || '').trim()).find(Boolean) || ''
}

function resolveFinMindGlobalQuotaReason(dossier) {
  const candidates = [
    dossier?.sources?.finmind?.degradedMeta?.reason,
    dossier?.finmind?.degradedMeta?.reason,
    dossier?.finmindDegraded?.reason,
    dossier?.finmind?.error?.reason,
  ]

  return candidates.map((value) => String(value || '').trim()).find(Boolean) || ''
}

function firstFinMindDegradedState(datasets = {}) {
  return (
    Object.values(datasets || {}).find((state) => state?.degradedMeta?.reason) ||
    Object.values(datasets || {}).find((state) => state?.error?.reason || state?.degraded) ||
    null
  )
}

export function normalizeFinMindStateResult(result = null) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return { finmind: result || null, degradedMeta: null, sourceEntry: null }
  }

  if (!result.data || !result.datasets) {
    return { finmind: result, degradedMeta: null, sourceEntry: null }
  }

  const datasets = result.datasets && typeof result.datasets === 'object' ? result.datasets : {}
  const degradedState = firstFinMindDegradedState(datasets)
  const degradedMeta =
    degradedState?.degradedMeta && typeof degradedState.degradedMeta === 'object'
      ? degradedState.degradedMeta
      : result.error?.reason
        ? {
            reason: result.error.reason,
            // Degraded-state metadata fed into AI prompt <degraded_meta>
            // block, not user-facing UI. Upstream provider adapters
            // already truncate/normalize before reaching here.
            // safe-error-render: AI-prompt degraded_meta, not user UI
            message: result.error.message || null,
            fallbackAt: result.error.fallbackAt || null,
            snapshotDate: result.error.snapshotDate || null,
          }
        : null
  const provenance = result.provenance || degradedState?.provenance || null
  const finmind = {
    ...(result.data && typeof result.data === 'object' && !Array.isArray(result.data)
      ? result.data
      : {}),
    datasets,
    error: result.error || degradedState?.error || null,
    degraded: Boolean(result.degraded || degradedState?.degraded || degradedMeta),
    degradedMeta,
    fallbackSnapshot: result.fallbackSnapshot || degradedState?.fallbackSnapshot || null,
    provenance,
    source: result.source || provenance?.source || degradedState?.source || 'finmind',
    freshness:
      result.freshness ||
      provenance?.freshness ||
      degradedState?.freshness ||
      (degradedMeta ? 'fallback' : 'live'),
  }

  return {
    finmind,
    degradedMeta,
    sourceEntry: {
      source: finmind.source,
      freshness: finmind.freshness,
      fetchedAt: result.fetchedAt || provenance?.fetchedAt || degradedState?.fetchedAt || null,
      degraded: Boolean(degradedMeta),
      degradedMeta,
    },
  }
}

function normalizeDailyConfirmationOptions(options = {}) {
  if (options instanceof Date || typeof options === 'string' || typeof options === 'number') {
    return { now: options }
  }

  return options && typeof options === 'object' ? options : {}
}

export function resolveFinMindDailyConfirmationMarketDate(
  dossiers = [],
  preferredMarketDate = '',
  _fallbackMarketDate = ''
) {
  const preferred = normalizeMarketDate(preferredMarketDate)
  if (/^\d{4}-\d{2}-\d{2}$/.test(preferred)) return preferred

  // NOTE (BLOCKER-2, deferred to a dedicated PR): when no preferred date is supplied we
  // derive the confirmation date from the latest dataset row. On a non-trading day this is
  // correct (the data IS the last trading day), but on a trading day with late data it can
  // confirm today's report against yesterday's rows (stale-as-fresh). Distinguishing the two
  // needs a real last-trading-day resolver (none exists yet — only readLatestAvailableSnapshot
  // / snapshot-walkback). Fixing it here by forcing the caller's calendar `todayMarketDate`
  // breaks legitimate weekend/holiday confirmation (verified via the non-trading-day test), so
  // it is tracked separately rather than half-fixed in this gate PR.
  const latestDatasetDate =
    (Array.isArray(dossiers) ? dossiers : [])
      .flatMap((dossier) =>
        FINMIND_DAILY_CONFIRMATION_DATASET_KEYS.map((key) =>
          extractLatestDatasetDate(dossier?.finmind?.[key])
        )
      )
      .filter(Boolean)
      .sort((a, b) => b.localeCompare(a))[0] || ''

  return latestDatasetDate
}

export function summarizeFinMindDailyConfirmation(dossiers = [], marketDate = '', options = {}) {
  const expectedMarketDate = normalizeMarketDate(marketDate)
  const { now = new Date() } = normalizeDailyConfirmationOptions(options)
  const nowDate = toDateValue(now) || new Date()
  const requiredConfirmationKeys = new Set(FINMIND_REQUIRED_CONFIRMATION_DATASET_KEYS)
  const coverage = (Array.isArray(dossiers) ? dossiers : []).map((dossier) => {
    const instrumentType = getInstrumentTypeLabel(dossier)
    const instrumentTypeKey = getInstrumentTypeKey(dossier)
    const globalQuotaReason = resolveFinMindGlobalQuotaReason(dossier)
    const datasetStates = Object.fromEntries(
      FINMIND_DAILY_CONFIRMATION_DATASET_KEYS.map((key) => {
        const latestDate = extractLatestDatasetDate(dossier?.finmind?.[key])
        const schedule = PUBLISH_SCHEDULE_TPE[key]
        const publishCutoffTpe = schedule
          ? formatTaipeiPublishDateTime(expectedMarketDate, schedule)
          : ''

        if (isDatasetNotApplicableForDossier(key, dossier)) {
          return [
            key,
            {
              latestDate,
              status: 'not_applicable',
              reason: 'instrument_type_not_applicable',
              instrumentType,
              instrumentTypeKey,
            },
          ]
        }

        const hasExpectedDate = Boolean(expectedMarketDate)
        const datasetQuotaReason = resolveFinMindQuotaReason(dossier, key)
        if (datasetQuotaReason === 'quota-exceeded') {
          return [
            key,
            {
              latestDate,
              status: 'quota_degraded',
              reason: datasetQuotaReason,
            },
          ]
        }

        const datasetState = readFinmindDatasetState(dossier?.finmind, key)
        const failure =
          finmindFailureReason(datasetState) ||
          (Object.keys({
            ...(dossier?.finmind?.__meta?.perDataset || {}),
            ...(dossier?.finmind?.datasets || {}),
          }).length === 0 && globalQuotaReason !== 'quota-exceeded'
            ? finmindFailureReason(dossier?.finmind) || globalQuotaReason
            : '')
        if (failure) return [key, { latestDate, status: 'pending', reason: failure }]

        const confirmed = latestDate && (!hasExpectedDate || latestDate === expectedMarketDate)
        if (confirmed) return [key, { latestDate, status: 'confirmed' }]

        const requirement = resolveConfirmationRequirement({
          datasetKey: key,
          marketDate: expectedMarketDate,
          now: nowDate,
        })
        if (requirement === 'waiting_for_publish') {
          return [
            key,
            {
              latestDate,
              status: 'waiting_for_publish',
              reason: 'official_publish_pending',
              publishCutoffTpe,
            },
          ]
        }

        if (globalQuotaReason === 'quota-exceeded') {
          return [
            key,
            {
              latestDate,
              status: 'quota_degraded',
              reason: globalQuotaReason,
            },
          ]
        }

        return [
          key,
          latestDate
            ? {
                latestDate,
                status: 'stale',
                reason: 'latest_date_before_expected_market_date',
              }
            : {
                latestDate,
                status: 'missing',
                reason: 'no_dataset_rows',
              },
        ]
      })
    )

    const confirmedCount = Object.values(datasetStates).filter(
      (entry) => entry.status === 'confirmed'
    ).length
    const applicableCount = Object.values(datasetStates).filter(
      (entry) => entry.status !== 'not_applicable'
    ).length
    const requiredStates = Object.entries(datasetStates).filter(([key]) =>
      requiredConfirmationKeys.has(key)
    )
    const requiredConfirmedCount = requiredStates.filter(
      ([, entry]) => entry.status === 'confirmed'
    ).length
    const requiredApplicableCount = requiredStates.filter(
      ([, entry]) => entry.status !== 'not_applicable'
    ).length
    const waitingCount = Object.values(datasetStates).filter(
      (entry) => entry.status === 'waiting_for_publish'
    ).length
    const notApplicableCount = Object.values(datasetStates).filter(
      (entry) => entry.status === 'not_applicable'
    ).length
    const totalDatasets = Object.values(datasetStates).filter(
      (entry) => entry.status !== 'not_applicable' && entry.status !== 'waiting_for_publish'
    ).length
    const quotaDegraded = Object.values(datasetStates).some(
      (entry) => entry.status === 'quota_degraded'
    )
    const fullyConfirmed = applicableCount > 0 && confirmedCount === applicableCount
    const requiredFullyConfirmed =
      requiredApplicableCount > 0 && requiredConfirmedCount === requiredApplicableCount

    return {
      code: String(dossier?.code || '').trim(),
      confirmedCount,
      totalDatasets,
      applicableDatasets: applicableCount,
      requiredConfirmedCount,
      requiredApplicableCount,
      waitingDatasets: waitingCount,
      notApplicableDatasets: notApplicableCount,
      fullyConfirmed,
      fullConfirmed: fullyConfirmed,
      requiredFullyConfirmed,
      quotaDegraded: quotaDegraded || globalQuotaReason === 'quota-exceeded',
      datasets: datasetStates,
    }
  })

  const confirmedDatasets = coverage.reduce((sum, item) => sum + item.confirmedCount, 0)
  const totalDatasets = coverage.reduce((sum, item) => sum + item.totalDatasets, 0)
  const applicableDatasets = coverage.reduce((sum, item) => sum + item.applicableDatasets, 0)
  const requiredConfirmedDatasets = coverage.reduce(
    (sum, item) => sum + item.requiredConfirmedCount,
    0
  )
  const requiredApplicableDatasets = coverage.reduce(
    (sum, item) => sum + item.requiredApplicableCount,
    0
  )
  const waitingDatasets = coverage.reduce((sum, item) => sum + item.waitingDatasets, 0)
  const notApplicableDatasets = coverage.reduce((sum, item) => sum + item.notApplicableDatasets, 0)
  const pendingCodes = coverage
    .filter((item) => !item.fullyConfirmed || item.quotaDegraded)
    .map((item) => item.code)
  const shareholdingPendingCodes = coverage
    .filter((item) => {
      const status = item.datasets?.shareholding?.status
      return status && status !== 'confirmed' && status !== 'not_applicable'
    })
    .map((item) => item.code)
  const quotaDegraded =
    coverage.some((item) => item.quotaDegraded) ||
    (Array.isArray(dossiers) ? dossiers : []).some(
      (dossier) => resolveFinMindGlobalQuotaReason(dossier) === 'quota-exceeded'
    )
  // Best-effort (shareholding) quota degradation must NOT block core confirmation —
  // otherwise the structural hole reopens via the quota path. We deliberately do NOT
  // consult the GLOBAL quota flag here: the hydration layer promotes the first degraded
  // dataset's reason into top-level finmind.degradedMeta, so a 大戶-only quota would leak
  // back in as "global" and re-block core (Codex adversarial R1 BLOCKER-1). A genuine
  // global quota that starves a REQUIRED dataset already surfaces as that dataset's own
  // 'quota_degraded' status (summarize line ~465), so the per-required check below catches
  // it without the false-positive promotion path.
  const requiredQuotaDegraded = coverage.some((item) =>
    FINMIND_REQUIRED_CONFIRMATION_DATASET_KEYS.some(
      (key) => item.datasets?.[key]?.status === 'quota_degraded'
    )
  )
  const fullConfirmed =
    applicableDatasets > 0 && confirmedDatasets === applicableDatasets && !quotaDegraded
  const coreConfirmed =
    requiredApplicableDatasets > 0 &&
    requiredConfirmedDatasets === requiredApplicableDatasets &&
    !requiredQuotaDegraded

  return {
    expectedMarketDate,
    datasetKeys: [...FINMIND_DAILY_CONFIRMATION_DATASET_KEYS],
    requiredDatasetKeys: [...FINMIND_REQUIRED_CONFIRMATION_DATASET_KEYS],
    totalHoldings: coverage.length,
    fullyConfirmedCount: coverage.filter((item) => item.fullyConfirmed && !item.quotaDegraded)
      .length,
    confirmedDatasets,
    totalDatasets,
    applicableDatasets,
    requiredConfirmedDatasets,
    requiredApplicableDatasets,
    waitingDatasets,
    notApplicableDatasets,
    coreConfirmed,
    fullConfirmed,
    status: requiredQuotaDegraded ? 'quota_degraded' : coreConfirmed ? 'confirmed' : 'preliminary',
    degradedReason: quotaDegraded ? 'quota-exceeded' : null,
    pendingCodes,
    shareholdingPendingCodes,
    coverage,
  }
}

export function shouldDebugFinMindPromptCoverage() {
  if (typeof globalThis !== 'undefined' && globalThis.__DEBUG_FINMIND_PROMPT__ != null) {
    return Boolean(globalThis.__DEBUG_FINMIND_PROMPT__)
  }

  return false
}

/**
 * @param {{
 *   codes?: string[],
 *   dossierByCode?: Map<string, any>,
 *   fetchStockDossierData?: (...args: any[]) => any,
 *   fetchOptions?: Record<string, any>,
 *   contextLabel?: string,
 *   logger?: (...args: any[]) => any,
 * }} [options]
 */
export async function hydrateDossiersWithFinMind({
  codes = [],
  dossierByCode = new Map(),
  fetchStockDossierData = async () => null,
  fetchOptions = {},
  contextLabel = 'prompt',
  logger = console.warn,
} = {}) {
  const requestedCodes = normalizeCodeList(codes)
  const nextDossierByCode = new Map(dossierByCode)
  const usePromptDatasetScope = Array.isArray(fetchOptions?.datasetKeys)
  const missingCodeCount = FINMIND_PROMPT_DATASET_KEYS.length
  let missingCodes = []

  if (usePromptDatasetScope) {
    const missingPromptKeysByCode = getMissingPromptKeysByCode(nextDossierByCode, requestedCodes)
    if (Object.keys(missingPromptKeysByCode).length > 0) {
      const results = await Promise.allSettled(
        Object.entries(missingPromptKeysByCode).map(async ([code, datasetKeys]) => {
          const datasetKeysRequested = toFinMindPromptDatasetKeys(datasetKeys)
          const shouldFetchFullPrompt = datasetKeysRequested.length >= missingCodeCount
          return {
            code,
            result: await fetchStockDossierData(code, {
              ...fetchOptions,
              datasetKeys: shouldFetchFullPrompt
                ? toFinMindPromptDatasetKeys([
                    ...datasetKeysRequested,
                    ...FINMIND_DAILY_CONFIRMATION_DATASET_KEYS,
                  ])
                : datasetKeysRequested,
            }),
          }
        })
      )

      results.forEach((result) => {
        if (result.status !== 'fulfilled') return
        const { code } = result.value
        const { finmind, degradedMeta, sourceEntry } = normalizeFinMindStateResult(
          result.value.result
        )
        const nextFinMind = finmind || {}
        const dossier = nextDossierByCode.get(code)
        if (!dossier) return
        nextDossierByCode.set(
          code,
          mergeFinMindIntoPromptDossier({ dossier, code, nextFinMind, degradedMeta, sourceEntry })
        )
      })
    }
  } else {
    missingCodes = requestedCodes.filter((code) => {
      const dossier = nextDossierByCode.get(code) || {}
      return !hasFinMindPromptData(dossier?.finmind, dossier)
    })

    if (missingCodes.length > 0) {
      const results = await Promise.allSettled(
        missingCodes.map(async (code) => ({
          code,
          result: await fetchStockDossierData(code, { ...fetchOptions }),
        }))
      )

      results.forEach((result) => {
        if (result.status !== 'fulfilled') return
        const { code } = result.value
        const { finmind, degradedMeta, sourceEntry } = normalizeFinMindStateResult(
          result.value.result
        )
        const nextFinMind = finmind || {}
        const dossier = nextDossierByCode.get(code)
        if (!dossier) return
        nextDossierByCode.set(
          code,
          mergeFinMindIntoPromptDossier({ dossier, code, nextFinMind, degradedMeta, sourceEntry })
        )
      })
    }
  }

  for (const code of requestedCodes) {
    const dossier = nextDossierByCode.get(code)
    if (!dossier || !isRecord(dossier.finmind)) continue
    nextDossierByCode.set(code, mergeFinMindIntoPromptDossier({ dossier, code }))
  }

  const finalCoverage = getMissingPromptKeysByCode(nextDossierByCode, requestedCodes)
  missingCodes = missingCodes.length > 0 ? missingCodes : Object.keys(finalCoverage)

  const coverage = requestedCodes.map((code) => ({
    code,
    datasets: summarizeFinMindPromptDatasets(
      nextDossierByCode.get(code)?.finmind,
      nextDossierByCode.get(code)
    ),
  }))
  const coverageByKey = getFinMindPromptKeyCoverage(
    requestedCodes
      .map((code) => nextDossierByCode.get(code))
      .filter((dossier) => dossier && typeof dossier === 'object' && !Array.isArray(dossier))
  )

  if (shouldDebugFinMindPromptCoverage()) {
    logger('[finmind-prompt]', {
      context: contextLabel,
      requestedCodes,
      missingCodes,
      coverage,
      coverageByKey,
    })
  }

  return {
    dossierByCode: nextDossierByCode,
    requestedCodes,
    missingCodes: Object.keys(finalCoverage),
    coverage,
    coverageByKey,
  }
}
