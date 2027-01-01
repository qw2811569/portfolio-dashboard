// @ts-check
import { STOCK_META } from '../seedData.js'
import { readReportTodayPnl } from './dailyPnlAggregate.js'
import { parseNonNegativeCount } from './numericUtils.js'

function normalizeText(value) {
  return String(value || '').trim()
}

function normalizeCode(value) {
  return normalizeText(value).toUpperCase()
}

function escapeRegExp(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const KNOWN_STOCK_ALIASES = [
  { code: '2330', aliases: ['台積電', 'TSMC'], replacement: '上游權值股' },
  { code: '2317', aliases: ['鴻海'], replacement: '非持倉標的' },
  { code: '2454', aliases: ['聯發科'], replacement: '非持倉標的' },
  { code: '2891', aliases: ['中信金'], replacement: '非持倉標的' },
  { code: '2882', aliases: ['國泰金'], replacement: '非持倉標的' },
]

export function buildHoldingVisibilityScope(holdings = []) {
  const allowedCodes = new Set()
  const allowedNames = new Set()

  ;(Array.isArray(holdings) ? holdings : []).forEach((holding) => {
    const code = normalizeCode(holding?.code || holding?.stockCode || holding?.symbol)
    const name = normalizeText(holding?.name || holding?.stockName || holding?.displayName)
    if (code) {
      allowedCodes.add(code)
      const meta = STOCK_META[code] || STOCK_META[String(Number(code))]
      const underlyingCode = normalizeCode(meta?.underlyingCode)
      const underlyingName = normalizeText(meta?.underlying)
      if (underlyingCode) allowedCodes.add(underlyingCode)
      if (underlyingName) allowedNames.add(underlyingName)
    }
    if (name) allowedNames.add(name)
  })

  return { allowedCodes, allowedNames }
}

function isAllowedAlias(entry, scope) {
  if (scope.allowedCodes.has(normalizeCode(entry.code))) return true
  return entry.aliases.some((alias) => scope.allowedNames.has(alias))
}

export function sanitizeTextForHoldingScope(value, holdings = []) {
  const text = String(value || '')
  if (!text) return text
  const scope = buildHoldingVisibilityScope(holdings)

  return KNOWN_STOCK_ALIASES.reduce((next, entry) => {
    if (isAllowedAlias(entry, scope)) return next
    const replacement = entry.replacement || '非持倉標的'
    let sanitized = next.replace(
      new RegExp(`(^|[^0-9A-Za-z])${escapeRegExp(entry.code)}(?=$|[^0-9A-Za-z])`, 'g'),
      `$1${replacement}`
    )
    entry.aliases.forEach((alias) => {
      sanitized = sanitized.replace(new RegExp(escapeRegExp(alias), 'g'), replacement)
    })
    return sanitized
  }, text)
}

function rowCode(row) {
  return normalizeCode(row?.code || row?.stockCode || row?.symbol || row?.ticker)
}

function filterRowsToHoldings(rows, scope, { allowUnknownWhenEmpty = false } = {}) {
  if (!Array.isArray(rows)) return rows
  if (scope.allowedCodes.size === 0) {
    return allowUnknownWhenEmpty ? rows : []
  }
  return rows.filter((row) => {
    const code = rowCode(row)
    return !code || scope.allowedCodes.has(code)
  })
}

function sanitizeObjectTextFields(value, holdings) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const next = { ...value }
  ;[
    'aiInsight',
    'insight',
    'summary',
    'signalSummary',
    'heroCopy',
    'conclusionHeadline',
    'conclusionAccent',
    'conclusionPullquote',
    'pullquote',
    'riskSummary',
    'eventSummary',
    'fundamentalSummary',
  ].forEach((key) => {
    if (typeof next[key] === 'string') {
      next[key] = sanitizeTextForHoldingScope(next[key], holdings)
    }
  })
  return next
}

export function sanitizeDailyReportForHoldings(report, holdings = [], options = {}) {
  const { allowUnknownWhenEmpty = false } = options
  if (!report || typeof report !== 'object' || Array.isArray(report)) return report
  const scope = buildHoldingVisibilityScope(holdings)
  const visibleReport = sanitizeObjectTextFields(report, holdings)
  const hasStoredPriced = parseNonNegativeCount(report.pricedTodayPnlCount) != null
  const hasStoredMissing = parseNonNegativeCount(report.missingTodayPnlCount) != null
  if (
    (!hasStoredPriced || !hasStoredMissing) &&
    Array.isArray(report.changes) &&
    report.changes.length > 0
  ) {
    const preFilterTodayPnl = readReportTodayPnl(report)
    if (
      preFilterTodayPnl.pricedTodayPnlCount != null &&
      preFilterTodayPnl.missingTodayPnlCount != null
    ) {
      visibleReport.pricedTodayPnlCount = preFilterTodayPnl.pricedTodayPnlCount
      visibleReport.missingTodayPnlCount = preFilterTodayPnl.missingTodayPnlCount
    }
  }

  ;[
    'changes',
    'stockBreakdownRows',
    'perfRows',
    'topContributors',
    'anomalies',
    'eventCorrelations',
    'needsReview',
    'eventAssessments',
  ].forEach((key) => {
    if (Array.isArray(visibleReport[key])) {
      visibleReport[key] = filterRowsToHoldings(visibleReport[key], scope, {
        allowUnknownWhenEmpty,
      }).map((row) => sanitizeObjectTextFields(row, holdings))
    }
  })

  if (visibleReport.tomorrowActionCard && typeof visibleReport.tomorrowActionCard === 'object') {
    visibleReport.tomorrowActionCard = {
      ...visibleReport.tomorrowActionCard,
      summary: sanitizeTextForHoldingScope(visibleReport.tomorrowActionCard.summary, holdings),
      immediateActions: Array.isArray(visibleReport.tomorrowActionCard.immediateActions)
        ? visibleReport.tomorrowActionCard.immediateActions.map((item) =>
            sanitizeTextForHoldingScope(item, holdings)
          )
        : visibleReport.tomorrowActionCard.immediateActions,
      watchlist: Array.isArray(visibleReport.tomorrowActionCard.watchlist)
        ? visibleReport.tomorrowActionCard.watchlist.map((item) =>
            sanitizeTextForHoldingScope(item, holdings)
          )
        : visibleReport.tomorrowActionCard.watchlist,
      notes: Array.isArray(visibleReport.tomorrowActionCard.notes)
        ? visibleReport.tomorrowActionCard.notes.map((item) =>
            sanitizeTextForHoldingScope(item, holdings)
          )
        : visibleReport.tomorrowActionCard.notes,
    }
  }

  return visibleReport
}
