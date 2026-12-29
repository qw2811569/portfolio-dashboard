// @ts-check
import { confirmedMetricField } from './dashboardMetricMeaning.js'
import { getInstrumentTypeKey, isSkippedTargetPriceInstrumentType } from './instrumentTypes.js'
import { FundamentalsEntrySchema } from './contracts/index.mjs'
import {
  formatTargetPriceStaleLabel,
  readTargetEligibility,
  formatTargetReportDay,
  qualifyTargetAggregate,
  targetConsensusLabel,
  targetCompositionLabel,
  formatStatisticSourceLabel,
  formatStatisticNumber,
  isFutureTargetReportDay,
} from './targetEligibility.js'
import { hasPersonalTargetOrigin } from './targetProvenance.js'
import { parseFormattedNumber, toNullableNumber } from './numericUtils.js'
import { projectHydratedDossierConflicts, readFieldOutcome } from './portfolioReadings.js'
import { finmindFailureReason, readFinmindHistory, mergeFinmindHistory } from './finmindHistory.js'
import { FINMIND_DATASET_REGISTRY } from './dataAdapters/finmindDatasetRegistry.js'
import { FINMIND_MONTHLY_AVAILABILITY_DATASET_KEYS } from './finmindPromptRuntime.js'

export const COMPLETION_STATES = {
  missing: '缺少可用資料',
  failed: '這次沒抓到',
  unknown: '狀態尚未確認',
  available: '已有可用資料',
  'reference-only': '僅供參考',
  'not-applicable': '不適用',
}
export const completionCode = (value) =>
  String(value ?? '')
    .trim()
    .toUpperCase()
const codeOrder = (a, b) => {
  const left = Array.from(a.code, (c) => c.codePointAt(0))
  const right = Array.from(b.code, (c) => c.codePointAt(0))
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] !== right[i]) return left[i] - right[i]
  }
  return left.length - right.length
}

export function completionBook(readings, portfolioId) {
  const selected = confirmedMetricField(readings, portfolioId, 'holdings')
  return {
    selected,
    // Price/read generations do not change the holding set or its UI focus intent.
    viewScope: selected
      ? JSON.stringify([
          portfolioId,
          [
            ...new Set(
              selected.value
                .filter((h) => parseFormattedNumber(h.qty) !== 0)
                .map((h) => completionCode(h.code))
            ),
          ].sort(),
        ])
      : null,
    scope: JSON.stringify([
      portfolioId,
      selected?.requestId,
      selected?.dataVersion,
      selected?.sourceVersion,
    ]),
  }
}

/** Read real encrypted/plaintext histories without seed or default-value fallbacks.
 * Missing on BOTH transports proves an empty local history; unreadable bytes do not.
 */
export async function readCompletionHistory(portfolioId, storage = undefined) {
  const fields = ['targets', 'fundamentals', 'holdingDossiers']
  const results = await Promise.all(
    fields.map((field) => readFieldOutcome({ portfolioId, field, storage }))
  )
  const history = Object.fromEntries(
    results.map((result, index) => [
      fields[index],
      {
        ...result,
        terminal:
          result.status === 'confirmed' ||
          (result.attempts.length === 2 && result.attempts.every((a) => a.errorCode === 'missing')),
      },
    ])
  )
  if (history.targets.status === 'confirmed')
    history.holdingDossiers.value = projectHydratedDossierConflicts(
      history.holdingDossiers.value,
      history.targets.value
    )
  return history
}

/** Same schema and nullable-number contract as the saved fundamentals producer.
 * Metadata, periods or timestamps alone do not constitute a financial value.
 */
export function legalCompletionFundamentals(value, code) {
  if (!value || Array.isArray(value) || !FundamentalsEntrySchema.safeParse(value).success)
    return null
  if (value.code && completionCode(value.code) !== code) return null
  const fields = ['revenueYoY', 'revenueMoM', 'eps', 'grossMargin', 'roe']
  const hasValue =
    fields.some((key) => toNullableNumber(value[key]) != null) ||
    ['eps', 'roe'].some((key) => toNullableNumber(value.quarterly?.[key]) != null)
  return hasValue ? value : null
}

function targetState(dossier, referenceOnly = false) {
  if (
    dossier.position?.code &&
    completionCode(dossier.position.code) !== completionCode(dossier.code)
  )
    return null
  // A retained observation is never promoted by the clock. Strip qualification only
  // from this read copy; the original stored evidence remains intact.
  const unverifiedAggregate = (aggregate) => aggregate && { ...aggregate, provenance: null }
  const unverifiedReports = (rows) =>
    Array.isArray(rows) ? rows.map((row) => ({ ...row, provenance: null })) : []
  const input = referenceOnly
    ? {
        ...dossier,
        targetAggregate: unverifiedAggregate(dossier.targetAggregate),
        targets: Array.isArray(dossier.targets)
          ? unverifiedReports(dossier.targets)
          : {
              ...dossier.targets,
              aggregate: unverifiedAggregate(dossier.targets?.aggregate),
              reports: unverifiedReports(dossier.targets?.reports),
            },
      }
    : dossier
  const eligibility = readTargetEligibility(input)
  if (eligibility.targetPresence === 'none') return null
  const state =
    referenceOnly || eligibility.targetPresence === 'reference-only'
      ? 'reference-only'
      : 'available'
  const observations = eligibility.rows.filter((r) => r.value != null)
  const values = observations.map((r) =>
    [
      r.firm || '券商未確認',
      r.value,
      r.eligible
        ? `本人登錄 · ${formatTargetReportDay(r.date)}`
        : r.dateStatus === 'conflict'
          ? '同日報告數值衝突，待釐清'
          : '報告日期不明，已留作參考',
      r.eligible ? formatTargetPriceStaleLabel(r.ageDays) : '',
      !r.eligible && r.row?.date
        ? `原登錄日期（未核對）${formatTargetReportDay(r.row.date) || '日期無效'}`
        : '',
      r.source || '來源未提供',
    ]
      .filter(Boolean)
      .join(' · ')
  )
  for (const aggregate of [
    dossier.targetAggregate,
    dossier.targets?.aggregate,
    !Array.isArray(dossier.targets) ? dossier.targets : null,
  ]) {
    if (!aggregate) continue
    const qualified = referenceOnly
      ? null
      : qualifyTargetAggregate(aggregate, { code: dossier.code })
    if (qualified) {
      const label = targetConsensusLabel(qualified)
      const composition = targetCompositionLabel(qualified)
      const sourceLabel = formatStatisticSourceLabel(qualified, dossier.targetSource)
      const formattedValue = `${formatStatisticNumber(qualified.value)} 元`
      values.push(
        [
          `${label} ${formattedValue}`,
          composition,
          formatTargetPriceStaleLabel(qualified.ageDays),
          sourceLabel,
        ]
          .filter(Boolean)
          .join(' · ')
      )
      continue
    }
    const isFuture = isFutureTargetReportDay(aggregate.rateDate)
    const rawCount = toNullableNumber(
      aggregate.firmsCount ?? aggregate.numEst ?? aggregate.coverageCount
    )
    const isZeroFirms = rawCount != null && rawCount <= 0
    const reasonText = isFuture
      ? '統計日期在今天之後，先不用'
      : isZeroFirms
        ? '統計家數為 0，先不用'
        : '統計來源／截至日未確認'
    const sourceLabel = formatStatisticSourceLabel(aggregate, dossier.targetSource)
    for (const key of ['avgTarget', 'meanTarget', 'medianTarget', 'highTarget', 'max']) {
      const value = toNullableNumber(aggregate[key])
      if (value == null || value <= 0) continue
      values.push(
        [`統計參考 · ${key} ${formatStatisticNumber(value)}`, reasonText, sourceLabel].join(' · ')
      )
    }
  }
  let unknownScalar = false
  for (const record of [
    dossier,
    dossier.position,
    !Array.isArray(dossier.targets) ? dossier.targets : null,
  ]) {
    for (const key of ['targetPrice', 'targetMeanPrice']) {
      const value = toNullableNumber(record?.[key])
      if (value == null || value <= 0) continue
      const personal = key === 'targetPrice' && hasPersonalTargetOrigin(record, dossier.code)
      values.push(`${personal ? '個人目標' : '登錄目標（來源未確認）'} ${value}`)
      if (!personal) unknownScalar = true
    }
  }
  if (unknownScalar)
    values.push('在手動目標價欄修改數值即設為個人目標；要保留原數字，可先調整再改回。')
  if (state === 'reference-only') values.push('來源未確認，僅供參考，不可計算距離')
  return { state, values: [...new Set(values)] }
}

const FINANCIAL_METRIC_META = {
  revenueYoY: { label: '營收年增率', unit: '%', periodField: 'revenueMonth' },
  revenueMoM: { label: '營收月增率', unit: '%', periodField: 'revenueMonth' },
  eps: { label: 'EPS', unit: '', periodField: 'quarter' },
  grossMargin: { label: '毛利率', unit: '%', periodField: 'quarter' },
  roe: { label: 'ROE', unit: '%', periodField: 'quarter' },
}
const QUARTERLY_METRIC_META = {
  eps: { label: 'EPS', unit: '' },
  roe: { label: 'ROE', unit: '%' },
}

function formatFinancialMetricValue(label, rawValue, unit, period) {
  const formatted = `${label} ${rawValue}${unit}`
  return period ? `${formatted}（${period}）` : formatted
}

function financialState(entry, code) {
  const value = legalCompletionFundamentals(entry, code)
  if (!value) return null
  const usedPeriodFields = new Set()
  const metricValues = Object.entries(FINANCIAL_METRIC_META)
    .filter(([key]) => toNullableNumber(value[key]) != null)
    .map(([key, meta]) => {
      const period = value[meta.periodField] ? String(value[meta.periodField]).trim() : ''
      if (period) usedPeriodFields.add(meta.periodField)
      return formatFinancialMetricValue(meta.label, value[key], meta.unit, period)
    })
  const quarterlyPeriod = value.quarterly?.period ? String(value.quarterly.period).trim() : ''
  const quarterlyMetricValues = Object.entries(QUARTERLY_METRIC_META)
    .filter(([key]) => toNullableNumber(value.quarterly?.[key]) != null)
    .map(([key, meta]) => {
      if (quarterlyPeriod) usedPeriodFields.add('quarterly.period')
      return formatFinancialMetricValue(
        meta.label,
        value.quarterly[key],
        meta.unit,
        quarterlyPeriod
      )
    })
  const hasKnownPeriod = Boolean(value.revenueMonth || value.quarter || quarterlyPeriod)
  const unattachedPeriods = [
    !usedPeriodFields.has('revenueMonth') && value.revenueMonth,
    !usedPeriodFields.has('quarter') && value.quarter,
    !usedPeriodFields.has('quarterly.period') && quarterlyPeriod,
  ].filter(Boolean)
  const values = [
    ...unattachedPeriods,
    ...(value.source ? [value.source] : []),
    ...metricValues,
    ...(value.quarterly?.source ? [value.quarterly.source] : []),
    ...quarterlyMetricValues,
    ...(hasKnownPeriod ? [] : ['來源日期未知']),
  ]
  return {
    state: 'available',
    // updatedAt is a fetch/write clock in both current producers, not a source day.
    sourceDay: null,
    values,
  }
}

/** Projection only: never mutates freshness, legacy target queues or confirmation state. */
export function buildHoldingCompletion({ portfolioId, readings, history = null, live = null }) {
  const { selected, scope, viewScope } = completionBook(readings, portfolioId)
  const summary = {
    scope,
    viewScope,
    portfolioId,
    rows: [],
    unknownRows: [],
    count: 0,
    targetCount: 0,
    financialCount: 0,
    financialFailedCount: 0,
    unknownCount: 0,
    status: '補齊狀態尚未確認。',
  }
  if (!selected) return summary
  const invalidIdentity = selected.value.some((h) => !completionCode(h.code))
  const groups = new Map()
  for (const holding of selected.value) {
    const code = completionCode(holding.code)
    if (!code || parseFormattedNumber(holding.qty) === 0) continue
    const group = groups.get(code) || []
    group.push(holding)
    groups.set(code, group)
  }
  if (
    history &&
    Object.values(history).some((field) => field?.portfolioId && field.portfolioId !== portfolioId)
  )
    history = null
  const localDossiers =
    history?.holdingDossiers?.status === 'confirmed' &&
    Array.isArray(history?.holdingDossiers?.value)
      ? history.holdingDossiers.value
      : []
  const liveCurrent = live?.scope === scope && live?.portfolioId === portfolioId
  // The list envelope must be current. A settled per-code dataset remains legal history
  // across holding revisions; its original request scope is provenance, not presence.
  const liveDossiers = liveCurrent
    ? (live.dossiers || []).filter(
        (d) => !d.completionPortfolioId || d.completionPortfolioId === portfolioId
      )
    : []
  const records = []
  for (const [code, holdings] of groups) {
    const holding = holdings[0]
    const invalidQty = holdings.some((h) => {
      const qty = parseFormattedNumber(h.qty)
      return qty == null || qty < 0
    })
    const candidates = [...localDossiers, ...liveDossiers].filter(
      (d) =>
        completionCode(d.code) === code &&
        (!d.completionPortfolioId || d.completionPortfolioId === portfolioId)
    )
    const instrument = getInstrumentTypeKey(holding)
      ? holding
      : candidates.find((d) => getInstrumentTypeKey(d)) || holding
    const type = getInstrumentTypeKey(instrument)
    const applicable = type && ['stock', 'listed', 'otc'].includes(type)
    const notApplicable = isSkippedTargetPriceInstrumentType(instrument)
    const localTarget =
      history?.targets?.status === 'confirmed' ? history.targets.value?.[code] : null
    const liveTarget = liveCurrent ? live.targets?.[code] : null
    const referenceTargets = candidates
      .map((d) => d.completionLegacyTarget)
      .filter((reference) => reference && completionCode(reference.code) === code)
    const targetCandidates = [
      ...candidates,
      ...referenceTargets,
      ...holdings
        .filter((position) => {
          const qty = parseFormattedNumber(position.qty)
          return (
            qty != null &&
            qty > 0 &&
            ['stock', 'listed', 'otc'].includes(getInstrumentTypeKey(position) || type)
          )
        })
        .map((position) => ({ code, position })),
      { code, targets: localTarget?.reports, targetAggregate: localTarget?.aggregate },
      { code, targets: liveTarget?.reports, targetAggregate: liveTarget?.aggregate },
    ]
    const targets = targetCandidates
      .map((candidate) => targetState(candidate, referenceTargets.includes(candidate)))
      .filter(Boolean)
    const bestTarget = targets.find((s) => s.state === 'available') || targets[0]
    const availableTarget = bestTarget && {
      ...bestTarget,
      values: [...new Set(targets.flatMap((s) => s.values))],
    }
    const financials = [
      history?.fundamentals?.status === 'confirmed' ? history.fundamentals.value?.[code] : null,
      ...candidates.map((d) => d.fundamentals),
      ...(liveCurrent ? [live.fundamentals?.[code]] : []),
    ]
    const rawFinancials = candidates.reduce((base, dossier) => {
      const fm =
        dossier.finmind && typeof dossier.finmind === 'object' && !Array.isArray(dossier.finmind)
          ? dossier.finmind
          : null
      const datasets =
        fm?.datasets && typeof fm.datasets === 'object' && !Array.isArray(fm.datasets)
          ? fm.datasets
          : {}
      return mergeFinmindHistory(base, fm, datasets, code)
    }, null)
    const datasetHistory = (dataset) => {
      // A mapped entry proves only its own fields, never another dataset's history.
      const fields =
        dataset === 'revenue'
          ? ['revenueYoY', 'revenueMoM']
          : dataset === 'financials'
            ? ['eps', 'grossMargin']
            : []
      const mapped = financials
        .map((entry) => {
          if (!legalCompletionFundamentals(entry, code)) return null
          const projected = Object.fromEntries(
            [
              'code',
              'source',
              ...(dataset === 'revenue'
                ? ['revenueMonth']
                : dataset === 'financials'
                  ? ['quarter']
                  : []),
              ...fields,
            ].map((key) => [key, entry[key]])
          )
          if (dataset === 'financials' && entry.quarterly)
            projected.quarterly = {
              eps: entry.quarterly.eps,
              period: entry.quarterly.period,
              source: entry.quarterly.source,
            }
          return financialState(projected, code)
        })
        .find(Boolean)
      if (mapped) return { sourceDate: mapped.sourceDay, values: mapped.values }
      return readFinmindHistory(dataset, rawFinancials?.[dataset], code)
    }
    const availableFinancial =
      financials.map((entry) => financialState(entry, code)).find(Boolean) ||
      FINMIND_MONTHLY_AVAILABILITY_DATASET_KEYS.map(datasetHistory)
        .filter(Boolean)
        .map((entry) => ({
          state: 'available',
          sourceDay: entry.sourceDate,
          values: entry.values,
        }))[0]
    const resolve = (available, field) =>
      invalidQty
        ? { state: 'unknown', values: [] }
        : notApplicable
          ? { state: 'not-applicable', values: [] }
          : !applicable
            ? { state: 'unknown', values: [] }
            : available || {
                state:
                  history?.[field]?.terminal && history?.holdingDossiers?.terminal
                    ? 'missing'
                    : 'unknown',
                values: [],
              }
    const target = resolve(availableTarget, 'targets')
    const fundamentals = resolve(availableFinancial, 'fundamentals')
    const currentDossier = liveDossiers.find((d) => completionCode(d.code) === code)
    fundamentals.failures = Object.entries(currentDossier?.completionFinancialErrors || {}).map(
      ([dataset, error]) => ({
        code,
        dataset,
        reason: error.reason,
        label: FINMIND_DATASET_REGISTRY[dataset]?.uiLabel?.['zh-TW'] || dataset,
        history: datasetHistory(dataset),
      })
    )
    const typedFinancialReasons = ['quota-exceeded', 'api-timeout', 'schema-error']
    const hasGenericFailure = fundamentals.failures.some(
      (failure) => failure.reason && !typedFinancialReasons.includes(failure.reason)
    )
    const hasTypedFailure = fundamentals.failures.some((failure) =>
      typedFinancialReasons.includes(failure.reason)
    )
    if (fundamentals.state === 'missing' && hasGenericFailure && !hasTypedFailure) {
      fundamentals.state = 'failed'
    }
    if (currentDossier?.targetFetchError)
      target.sourceError = currentDossier.targetFetchError.status || 'unknown'
    const missing =
      target.state === 'missing' ||
      fundamentals.state === 'missing' ||
      fundamentals.state === 'failed'
    const unknown = target.state === 'unknown' || fundamentals.state === 'unknown'
    if (target.state === 'missing') summary.targetCount++
    if (fundamentals.state === 'missing') summary.financialCount++
    if (fundamentals.state === 'failed') summary.financialFailedCount++
    if (unknown) summary.unknownCount++
    if (missing || unknown)
      records.push({ code, name: holding.name || code, target, fundamentals, missing })
  }
  records.sort(codeOrder)
  summary.rows = records.filter((row) => row.missing)
  summary.unknownRows = records.filter((row) => !row.missing)
  summary.count = summary.rows.length
  summary.status =
    summary.unknownCount || invalidIdentity
      ? '補齊狀態尚未確認。'
      : !groups.size
        ? '目前沒有持股，沒有待補齊項目。'
        : summary.count
          ? ''
          : '目前持倉沒有待補齊資料。'
  return summary
}

export function completionAggregates(data) {
  const parts = [
    `待補齊 ${data.count} 檔`,
    `目標價缺 ${data.targetCount} 檔`,
    `財報缺 ${data.financialCount} 檔`,
    `狀態待確認 ${data.unknownCount} 檔`,
  ]
  if (data.financialFailedCount > 0) parts.push(`財報這次沒抓到 ${data.financialFailedCount} 檔`)
  return parts
}

export function buildCompletionWorkflowCue(data, allowEmpty = false) {
  if (!data || (!allowEmpty && !data.count)) return null
  return {
    kind: 'data-refresh',
    label: data.count ? `${data.count} 檔資料待補齊` : data.status,
    reason: data.count ? '目前持倉有目標價或財報資料缺件，請至持倉頁查看。' : '',
    count: data.count,
    items: data.rows.slice(0, 6),
    completion: data,
    targetTab: 'holdings',
    actionLabel: '查看補齊細節',
  }
}

/** Preserve requested financial dataset identity; a healthy returned sibling cannot lend its error. */
export function readCompletionFinancialErrors(state, requestedDatasets, rejectedError = null) {
  const requested = Array.isArray(requestedDatasets)
    ? requestedDatasets
    : FINMIND_MONTHLY_AVAILABILITY_DATASET_KEYS
  const noReturnedFrame = !state?.data || Object.keys(state.data).length === 0
  const financialOnly = requested.every((key) =>
    FINMIND_MONTHLY_AVAILABILITY_DATASET_KEYS.includes(key)
  )
  return Object.fromEntries(
    requested.flatMap((key) => {
      if (!FINMIND_MONTHLY_AVAILABILITY_DATASET_KEYS.includes(key)) return []
      const dataset = state?.datasets?.[key]
      const reason =
        finmindFailureReason(dataset) ||
        (!dataset &&
          (rejectedError?.reason ||
            ((noReturnedFrame || financialOnly) && finmindFailureReason(state))))
      const classified = reason === 'schema-invalid' ? 'schema-error' : reason
      if (!classified || classified === 'finmind-maintenance') return []
      if (['quota-exceeded', 'api-timeout', 'schema-error'].includes(classified)) {
        return [[key, { reason: classified }]]
      }
      const returnedRows = state?.data?.[key]
      const hasReturnedDataset = Array.isArray(returnedRows)
        ? returnedRows.length > 0
        : Boolean(
            returnedRows && typeof returnedRows === 'object' && Object.keys(returnedRows).length > 0
          )
      return hasReturnedDataset ? [] : [[key, { reason: 'fetch-failed' }]]
    })
  )
}
