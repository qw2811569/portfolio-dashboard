// Audit Phase 1 R2 (Qwen R1 nit) — local `toNullableNumber` removed in
// favor of the shared definition at `src/lib/numericUtils.js`. The
// migration to nullable also made the old `toNumber` helper dead code,
// removed in the same round (Codex R1 P3).
import {
  hasMismatchedStatementRevenuePeriod,
  sanitizeFinancialStatementRow,
} from '../finmindPeriodUtils.js'
import { toNullableNumber } from '../numericUtils.js'

function formatRevenueMonth(row) {
  if (!row) return ''
  const year = toNullableNumber(row.revenueYear)
  const month = toNullableNumber(row.revenueMonth)
  if (year == null || month == null || month < 1 || month > 12) return ''
  return `${year}-${String(month).padStart(2, '0')}`
}

function parseRevenuePeriod(row) {
  const monthLabel = formatRevenueMonth(row)
  if (monthLabel) return monthLabel

  const match = String(row?.revenuePeriod || row?.date || '')
    .trim()
    .match(/^(\d{4})[-/](\d{2})/)
  if (!match) return ''
  return `${match[1]}-${match[2]}`
}

function compareRevenuePeriodsDesc(left, right) {
  return String(right || '').localeCompare(String(left || ''))
}

function findLatestRevenueRow(rows = []) {
  const normalizedRows = Array.isArray(rows) ? rows.filter(Boolean) : []
  if (normalizedRows.length === 0) return null

  return [...normalizedRows].sort((left, right) => {
    const periodDiff = compareRevenuePeriodsDesc(
      parseRevenuePeriod(left),
      parseRevenuePeriod(right)
    )
    if (periodDiff !== 0) return periodDiff
    return String(right?.announcedAt || right?.date || '').localeCompare(
      String(left?.announcedAt || left?.date || '')
    )
  })[0]
}

function dateStringToQuarter(dateStr) {
  const match = String(dateStr || '').match(/^(\d{4})-(\d{2})/)
  if (!match) return ''
  const year = Number(match[1])
  const month = Number(match[2])
  if (!Number.isFinite(year) || !Number.isFinite(month)) return ''
  const quarter = Math.ceil(month / 3)
  if (quarter < 1 || quarter > 4) return ''
  return `${year}Q${quarter}`
}

function yearQuarterToLabel(row = {}) {
  const year = toNullableNumber(row?.year)
  const quarter = toNullableNumber(row?.quarterNumber ?? row?.season ?? row?.month)
  if (year == null || quarter == null || quarter < 1 || quarter > 4) {
    return ''
  }
  return `${year}Q${quarter}`
}

function normalizeQuarter(row = {}) {
  const explicit = String(row?.quarter || '').trim()
  const explicitMatch = explicit.match(/^(\d{4})-?Q([1-4])$/i)
  if (explicitMatch) return `${explicitMatch[1]}Q${explicitMatch[2]}`
  return dateStringToQuarter(row?.date) || yearQuarterToLabel(row) || explicit
}

function roundOneDecimal(value) {
  return Math.round(value * 10) / 10
}

function computeGrossMargin(financialRow) {
  if (!financialRow) return null
  if (hasMismatchedStatementRevenuePeriod(financialRow)) return null
  const revenue = toNullableNumber(financialRow.Revenue)
  const grossProfit = toNullableNumber(financialRow.GrossProfit)
  if (revenue == null || grossProfit == null || revenue <= 0) return null
  return roundOneDecimal((grossProfit / revenue) * 100)
}

function readRoeNetIncome(financialRow) {
  if (!financialRow) return null
  return toNullableNumber(
    financialRow.NetIncome ??
      financialRow.IncomeAfterTaxes ??
      financialRow.EquityAttributableToOwnersOfParent
  )
}

function readRoeEquity(balanceRow) {
  if (!balanceRow) return null
  // Round 3 PR beta policy: ROE = quarterly net income / latest quarter equity.
  return toNullableNumber(
    balanceRow.shareholderEquity ??
      balanceRow.Equity ??
      balanceRow.EquityAttributableToOwnersOfParent ??
      balanceRow.TotalEquity ??
      balanceRow.totalEquity
  )
}

function computeRoe(netIncome, equity) {
  return roundOneDecimal((netIncome / equity) * 100)
}

function formatRoeSuppressedNote(roeProvenance = null) {
  const reason = String(roeProvenance?.suppressedReason || '').trim()
  if (!reason) return ''
  const fields = []
  if (roeProvenance.finQuarter) fields.push(`finQuarter=${roeProvenance.finQuarter}`)
  if (roeProvenance.bsQuarter) fields.push(`bsQuarter=${roeProvenance.bsQuarter}`)
  if (roeProvenance.equity != null) fields.push(`equity=${roeProvenance.equity}`)
  return fields.length > 0
    ? `roeSuppressed=${reason}(${fields.join(',')})`
    : `roeSuppressed=${reason}`
}

function describeStatementPeriod(financialRow) {
  if (!financialRow) return ''
  const quarter =
    String(financialRow?.quarter || '').trim() || dateStringToQuarter(financialRow?.date)
  const mode = String(financialRow?.statementPeriodMode || '').trim()
  if (!quarter || !mode) return mode

  if (mode === 'standalone-monthly-verified') {
    return `${quarter} standalone verified from monthly revenue`
  }
  if (mode === 'ytd-cumulative-derived') {
    return `${quarter} standalone derived from cumulative YTD/H1 statement`
  }
  if (mode === 'h2-cumulative-derived') {
    return `${quarter} standalone derived from H2 cumulative statement`
  }
  return mode
}

const BALANCE_SHEET_REQUIRED_FIELDS = [
  'totalAssets',
  'totalLiabilities',
  'shareholderEquity',
  'debtRatio',
  'equityRatio',
]
const CASH_FLOW_REQUIRED_FIELDS = ['operatingCF', 'investingCF', 'financingCF', 'cashEndOfPeriod']

function addCompletenessMetadata(row, requiredFields = []) {
  const missingFields = requiredFields.filter((field) => row[field] == null)
  return {
    ...row,
    partial: missingFields.length > 0,
    missingFields,
  }
}

export function normalizeBalanceSheetRow(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const row = {
    ...raw,
    date: raw.date,
    quarter: normalizeQuarter(raw),
    totalAssets: toNullableNumber(raw.totalAssets ?? raw.TotalAssets),
    totalLiabilities: toNullableNumber(raw.totalLiabilities ?? raw.Liabilities),
    shareholderEquity: toNullableNumber(
      raw.shareholderEquity ??
        raw.Equity ??
        raw.EquityAttributableToOwnersOfParent ??
        raw.TotalEquity ??
        raw.totalEquity
    ),
    debtRatio: toNullableNumber(raw.debtRatio ?? raw.Liabilities_per),
    equityRatio: toNullableNumber(raw.equityRatio ?? raw.Equity_per),
  }
  return addCompletenessMetadata(row, BALANCE_SHEET_REQUIRED_FIELDS)
}

export function normalizeCashFlowRow(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const row = {
    ...raw,
    date: raw.date,
    quarter: normalizeQuarter(raw),
    operatingCF: toNullableNumber(raw.operatingCF ?? raw.NetCashInflowFromOperatingActivities),
    investingCF: toNullableNumber(raw.investingCF ?? raw.CashProvidedByInvestingActivities),
    financingCF: toNullableNumber(raw.financingCF ?? raw.CashFlowsProvidedFromFinancingActivities),
    cashEndOfPeriod: toNullableNumber(raw.cashEndOfPeriod ?? raw.CashBalancesEndOfPeriod),
  }
  return addCompletenessMetadata(row, CASH_FLOW_REQUIRED_FIELDS)
}

/**
 * @param {any} raw
 * @param {{ code?: string, now?: Date }} [options]
 */
export function mapFinMindToFundamentals(raw, { code, now = new Date() } = {}) {
  if (!raw || typeof raw !== 'object') return null

  const revenueRows = Array.isArray(raw.revenue) ? raw.revenue : []
  const financialRows = Array.isArray(raw.financials) ? raw.financials : []
  const balanceRows = Array.isArray(raw.balanceSheet)
    ? raw.balanceSheet.map(normalizeBalanceSheetRow).filter(Boolean)
    : []
  const cashFlowRows = Array.isArray(raw.cashFlow)
    ? raw.cashFlow.map(normalizeCashFlowRow).filter(Boolean)
    : []

  const latestRevenue = findLatestRevenueRow(revenueRows)
  const latestFinancials = financialRows[0] ? sanitizeFinancialStatementRow(financialRows[0]) : null
  const latestBalance = balanceRows[0] || null

  const revenueMonth = latestRevenue ? parseRevenuePeriod(latestRevenue) : ''
  const revenueYoY = latestRevenue ? toNullableNumber(latestRevenue.revenueYoY) : null
  const revenueMoM = latestRevenue ? toNullableNumber(latestRevenue.revenueMoM) : null
  const revenueAnnouncedAt = String(latestRevenue?.announcedAt || '').trim()

  const quarter = latestFinancials ? normalizeQuarter(latestFinancials) : ''
  const balanceQuarter = latestBalance ? normalizeQuarter(latestBalance) : ''
  const eps = latestFinancials ? toNullableNumber(latestFinancials.EPS) : null
  const grossMargin = computeGrossMargin(latestFinancials)
  let roe = null
  let roeProvenance = null
  if (latestFinancials && !latestBalance) {
    roeProvenance = {
      suppressedReason: 'missing_balance_sheet',
      finQuarter: quarter,
    }
  } else if (latestFinancials && latestBalance && quarter && balanceQuarter) {
    if (quarter === balanceQuarter) {
      const netIncome = readRoeNetIncome(latestFinancials)
      const equity = readRoeEquity(latestBalance)
      if (netIncome == null) {
        roeProvenance = {
          suppressedReason: 'missing_net_income',
          finQuarter: quarter,
        }
      } else if (equity == null) {
        roeProvenance = {
          suppressedReason: 'missing_equity',
          finQuarter: quarter,
        }
      } else if (equity <= 0) {
        roeProvenance = {
          suppressedReason: 'nonpositive_equity',
          finQuarter: quarter,
          equity,
        }
      } else {
        roe = computeRoe(netIncome, equity)
      }
    } else {
      roeProvenance = {
        suppressedReason: 'period_mismatch',
        finQuarter: quarter,
        bsQuarter: balanceQuarter,
      }
    }
  }
  const statementPeriodMode = String(latestFinancials?.statementPeriodMode || '').trim()
  const statementPeriodSummary = describeStatementPeriod(latestFinancials)
  const statementWarnings = Array.isArray(latestFinancials?.statementWarnings)
    ? latestFinancials.statementWarnings
    : []

  const hasRevenue = Boolean(revenueMonth)
  // Audit Phase 1 R1 — `hasFinancials` now requires any of the three
  // metrics to be a real non-null number. A row of all-null metrics
  // (pre-publication / suspended) must NOT be classified as having
  // financials just because `0 !== 0` was previously vacuously true.
  const hasFinancials =
    eps != null ||
    grossMargin != null ||
    roe != null ||
    balanceRows.length > 0 ||
    cashFlowRows.length > 0
  if (!hasRevenue && !hasFinancials) return null

  const completeness = hasRevenue && hasFinancials ? 'fresh' : 'partial'
  const roeSuppressedNote = formatRoeSuppressedNote(roeProvenance)

  const entry = {
    code: String(code || '').trim(),
    revenueMonth,
    revenueYoY,
    revenueMoM,
    quarter,
    eps,
    grossMargin,
    roe,
    source: 'finmind',
    updatedAt: now.toISOString(),
    note: [
      statementPeriodMode ? `statementPeriodMode=${statementPeriodMode}` : '',
      statementPeriodSummary ? `statementPeriod=${statementPeriodSummary}` : '',
      revenueAnnouncedAt ? `revenueAnnouncedAt=${revenueAnnouncedAt}` : '',
      roeSuppressedNote,
      statementWarnings.length > 0 ? `warnings=${statementWarnings.join(',')}` : '',
    ]
      .filter(Boolean)
      .join(' | '),
  }

  return {
    completeness,
    entry,
    latestQuarter: quarter,
    quarterlyEps: eps,
    quarterlyRoe: roe,
    balanceSheet: balanceRows,
    cashFlow: cashFlowRows,
    provenance: {
      ...(roeProvenance ? { roe: roeProvenance } : {}),
    },
  }
}
