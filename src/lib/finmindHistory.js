// @ts-check
import { sanitizeFinancialStatementRow } from './finmindPeriodUtils.js'
import { toNullableNumber } from './numericUtils.js'
import { normalizeTradingDayKey } from './datetime.js'
import { FINMIND_DATASET_REGISTRY } from './dataAdapters/finmindDatasetRegistry.js'

// These are the normalized route fields consumed by the dossier mappers.
const VALUE_FIELDS = {
  institutional: ['foreign', 'investment', 'dealer'],
  margin: ['marginBalance', 'shortBalance'],
  valuation: ['per', 'pbr', 'dividendYield'],
  revenue: ['revenue'],
  financials: ['Revenue', 'EPS', 'NetIncome', 'GrossProfit'],
  balanceSheet: ['totalAssets', 'TotalAssets', 'shareholderEquity', 'Equity', 'TotalEquity'],
  cashFlow: [
    'operatingCF',
    'investingCF',
    'financingCF',
    'operatingCashFlow',
    'CashFlowsFromOperatingActivities',
    'OperatingCashFlow',
  ],
  shareholding: ['foreignShares', 'foreignShareRatio', 'sharesIssued'],
  dividend: ['cashDividend', 'stockDividend', 'totalDividend'],
  dividendResult: ['beforePrice', 'afterPrice', 'referencePrice'],
  capitalReductionReferencePrice: ['postReductionReferencePrice', 'openingReferencePrice'],
  price: ['close'],
  adjustedPrice: ['close'],
}

export function finmindFailureReason(state) {
  if (!state || typeof state !== 'object') return ''
  const explicit = state.error?.reason || state.degradedMeta?.reason
  if (explicit)
    return [
      'upstream-schema-error',
      'upstream-payload-malformed',
      'upstream_schema_error',
      'upstream_payload_malformed',
    ].includes(explicit)
      ? 'schema-error'
      : String(explicit)
  if (state.error) return 'analysis-unavailable'
  const source = state.provenance?.source || state.source
  const freshness = state.provenance?.freshness || state.freshness
  const routingFallback =
    source === 'finmind' &&
    ['live', 'cached'].includes(freshness) &&
    /^(twse|tpex)-/.test(state.provenance?.fallbackReason || '')

  if (
    state.degraded ||
    state.freshness === 'fallback' ||
    state.freshness === 'stale-fallback' ||
    state.provenance?.freshness === 'fallback' ||
    state.provenance?.source === 'fallback' ||
    (state.provenance?.fallbackReason && !routingFallback) ||
    state.source === 'fallback' ||
    (typeof state.source === 'string' && state.source.includes('fallback'))
  ) {
    return 'analysis-unavailable'
  }
  return ''
}

export function readFinmindHistory(dataset, rows, code) {
  const fields = Object.hasOwn(VALUE_FIELDS, dataset) ? VALUE_FIELDS[dataset] : null
  if (!fields || !Array.isArray(rows) || rows.length === 0) return null
  const normalizedRows =
    dataset === 'financials'
      ? Array.from(rows, (row) => sanitizeFinancialStatementRow(row))
      : Array.from(rows)
  const legalRows = normalizedRows.filter((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return false
    if (row.complete === false || row.isComplete === false) return false
    if (row.stock_id != null && String(row.stock_id) !== String(code)) return false
    if (row.code != null && String(row.code) !== String(code)) return false
    const values = fields.map((field) => toNullableNumber(row[field]))
    // Institutional nets are only complete with all three participants.
    return dataset === 'institutional'
      ? values.every((v) => v != null)
      : values.some((v) => v != null)
  })
  if (legalRows.length === 0) return null
  const complete = legalRows.length === normalizedRows.length
  const sanitizedChanged =
    dataset === 'financials' && normalizedRows.some((row, index) => row !== rows[index])
  const selectedRows = complete && !sanitizedChanged ? rows : legalRows
  const provenanceDescriptor = Object.getOwnPropertyDescriptor(rows, 'provenance')
  if (selectedRows !== rows && provenanceDescriptor)
    Object.defineProperty(selectedRows, 'provenance', provenanceDescriptor)
  const dates = selectedRows.map((row) => normalizeTradingDayKey(row.date))
  const sourceDate = dates.every(Boolean) ? [...dates].sort().at(-1) : null
  const latest = sourceDate
    ? selectedRows.find((row) => normalizeTradingDayKey(row.date) === sourceDate)
    : selectedRows[0]
  const labels = {
    per: '本益比',
    pbr: '股價淨值比',
    dividendYield: '殖利率',
    foreign: '外資',
    investment: '投信',
    dealer: '自營商',
    marginBalance: '融資餘額',
    shortBalance: '融券餘額',
    revenue: '營收',
    Revenue: '營收',
    EPS: '每股盈餘',
    NetIncome: '淨利',
    GrossProfit: '毛利',
    foreignShares: '外資持股',
    foreignShareRatio: '外資持股比',
    sharesIssued: '發行股數',
    cashDividend: '現金股利',
    stockDividend: '股票股利',
    totalDividend: '股利合計',
    close: '收盤價',
  }
  const values = fields
    .filter((key) => toNullableNumber(latest[key]) != null)
    .map(
      (key) =>
        `${labels[key] || FINMIND_DATASET_REGISTRY[dataset]?.uiLabel?.['zh-TW'] || '已保存值'}: ${latest[key]}`
    )
  return { rows: selectedRows, sourceDate, values, complete }
}

// Preserve the selected array (including its provenance) and current attempt
// metadata separately. A cache write clock never ranks historical data.
export function mergeFinmindHistory(base, incoming, datasets = {}, code) {
  const next = { ...(base || {}) }
  for (const [key, value] of Object.entries(incoming || {})) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    if (!Object.hasOwn(VALUE_FIELDS, key)) {
      // news/risk keep their existing adapter contracts. Without a numeric
      // history definition, do not discard their payload or claim zero history.
      next[key] = finmindFailureReason(datasets[key]) && base?.[key] != null ? base[key] : value
      continue
    }
    if (!Array.isArray(value)) {
      next[key] = value
      continue
    }
    const state = datasets[key] || {}
    const old = readFinmindHistory(key, base?.[key], code)
    const coverage = state.rangeCoverage
    const incomplete =
      state.complete === false ||
      state.isComplete === false ||
      coverage?.failed?.length > 0 ||
      coverage?.notAttempted?.length > 0 ||
      coverage?.notAttemptedByCap?.count > 0
    const proposed = incomplete ? null : readFinmindHistory(key, value, code)
    const candidate = proposed?.complete ? proposed : null
    const failed = Boolean(finmindFailureReason(state))
    const cached =
      state.freshness === 'cached' ||
      state.provenance?.freshness === 'cached' ||
      state.source === 'cache' ||
      state.source === 'finmind-cache'
    if (failed || (cached && value.length > 0)) {
      next[key] =
        old &&
        (!candidate ||
          !old.sourceDate ||
          !candidate.sourceDate ||
          candidate.sourceDate <= old.sourceDate)
          ? old.rows
          : candidate
            ? value
            : base?.[key] || []
    } else {
      next[key] = value
    }
  }
  next.datasets = { ...(base?.datasets || {}), ...datasets }
  return next
}

export function readFinmindDatasetState(finmind, dataset) {
  return finmind?.datasets?.[dataset] || finmind?.__meta?.perDataset?.[dataset] || null
}

/**
 * PD-8: FinMind's scheduled Sunday 00:00–07:00 (Asia/Taipei) maintenance, as typed by the API
 * (`degradedMeta.reason` → the client state's `error.reason`). It is not a failure: it never enters
 * `buildFinmindFailureRows` / the accuracy gates and is rendered by its own neutral rows.
 */
export const FINMIND_MAINTENANCE_REASON = 'finmind-maintenance'

/** @param {any} state */
export function isFinmindMaintenanceState(state) {
  return Boolean(
    state &&
    typeof state === 'object' &&
    (state.error?.reason === FINMIND_MAINTENANCE_REASON ||
      state.degradedMeta?.reason === FINMIND_MAINTENANCE_REASON)
  )
}

/** The same per code × dataset projection as the failure rows, for maintenance states only. */
export function buildFinmindMaintenanceRows(dossiers = []) {
  return dossiers.flatMap((dossier) => {
    const fm = dossier?.finmind || {}
    const keys = [
      ...new Set([...Object.keys(fm.datasets || {}), ...Object.keys(fm.__meta?.perDataset || {})]),
    ]
    return keys.flatMap((dataset) => {
      if (
        !Object.hasOwn(FINMIND_DATASET_REGISTRY, dataset) ||
        !Object.hasOwn(VALUE_FIELDS, dataset) ||
        !isFinmindMaintenanceState(readFinmindDatasetState(fm, dataset))
      )
        return []
      return [
        {
          code: dossier.code,
          dataset,
          reason: FINMIND_MAINTENANCE_REASON,
          label: FINMIND_DATASET_REGISTRY[dataset]?.uiLabel?.['zh-TW'] || dataset,
          history: readFinmindHistory(dataset, fm[dataset], dossier.code),
        },
      ]
    })
  })
}

export function buildFinmindFailureRows(dossiers = []) {
  return dossiers.flatMap((dossier) => {
    const fm = dossier?.finmind || {}
    const keys = [
      ...new Set([...Object.keys(fm.datasets || {}), ...Object.keys(fm.__meta?.perDataset || {})]),
    ]
    const states = Object.fromEntries(keys.map((key) => [key, readFinmindDatasetState(fm, key)]))
    return Object.entries(states).flatMap(([dataset, state]) => {
      if (
        !Object.hasOwn(FINMIND_DATASET_REGISTRY, dataset) ||
        !Object.hasOwn(VALUE_FIELDS, dataset)
      )
        return []
      const reason = finmindFailureReason(state)
      if (!reason || !['quota-exceeded', 'api-timeout', 'schema-error'].includes(reason)) return []
      const history = readFinmindHistory(dataset, fm[dataset], dossier.code)
      return [
        {
          code: dossier.code,
          dataset,
          reason,
          label: FINMIND_DATASET_REGISTRY[dataset]?.uiLabel?.['zh-TW'] || dataset,
          history,
        },
      ]
    })
  })
}
