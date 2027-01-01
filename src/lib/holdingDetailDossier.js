// @ts-check
import { readTargetEligibility, resolveTargetPriceAsOf } from './targetEligibility.js'
import { resolvePersonalTarget } from './targetProvenance.js'
import { roundForSignedDisplay, toNullableNumber } from './numericUtils.js'

import { computeFreshnessGrade, parseFlexibleDate } from './dateUtils.js'
import { formatTaipeiDate, normalizeTradingDayKey } from './datetime.js'
import { getEventStockCodes } from './eventUtils.js'
import { inferEventType } from './eventTypeMeta.js'
import {
  computeHistoricalDividendYieldPercentile,
  computeHistoricalPbrBand,
  computeHistoricalPerBand,
  computeHistoricalPerPercentile,
  computeHistoricalYieldBand,
} from './valuationEngine.js'
import { isUsableDailyReport } from './dailyReportContract.js'
import { withTodayPnlCoverage } from './dailyPnlAggregate.js'
import { computeTargetConsensus } from './targetConsensus.js'
import { computeInstitutionalStreak } from './institutionalStreak.js'
import {
  INSTITUTIONAL_WINDOW_DAYS,
  institutionalRowNetShares,
  resolveInstitutionalTradingWindow,
  sharesToLots,
  sumInstitutionalWindowEntries,
} from './institutionalUnits.js'
import { buildDossierCompleteness } from './dossierCompleteness.js'
import {
  isSourceProvenance,
  normalizeSourceProvenance,
  readSourceProvenance,
} from './dataAdapters/sourceAdapter.js'
import { formatTaipeiToday, normalizeOfficialDate } from './dataAdapters/twseOfficialUtils.js'
import { computeEpsTTM } from './dataAdapters/finmindValuationAdapter.js'
// Phase 6.4 R12 (Codex R11 P1+P2): use the hardened scalar parser
// throughout the dossier builder. The previous file-local numeric coercer
// delegated to `Number()` directly, which minted `true → 1` / `[1200] → 1200` /
// epoch-ms from Date / fabricates from object `valueOf`. Codex empirically
// reproduced these on `targets[].target`, `targetAggregate.avgTarget`,
// `dossier.thesis.targetPrice` — every target-ingestion path was unsafe.
// The hardened import rejects Symbol/Array/Object/Date/boolean at the
// boundary. Same accepted set (number, finite string) for legitimate inputs.
// Phase 6.4 R12: the local coercer was replaced by the hardened import above.
// All ~20 call-sites in this file now use the boundary-safe
// version that rejects Symbol/Array/Object/Date/boolean.

function normalizeCode(value) {
  return String(value || '').trim()
}

function normalizeText(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
}

function compactText(value, limit = 160) {
  const text = normalizeText(value)
  if (!text) return ''
  if (text.length <= limit) return text
  return `${text.slice(0, Math.max(0, limit - 1)).trimEnd()}…`
}

function sortByDateDesc(rows = [], resolver = (row) => row?.date) {
  return [...(Array.isArray(rows) ? rows : [])].sort((left, right) => {
    const leftDate = parseFlexibleDate(resolver(left))
    const rightDate = parseFlexibleDate(resolver(right))
    const dateDiff = (rightDate?.getTime() || 0) - (leftDate?.getTime() || 0)
    if (dateDiff !== 0) return dateDiff
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    return (Number(right?.priority) || 0) - (Number(left?.priority) || 0)
  })
}

export function getHoldingDetailDisplayName({ holding = null, dossier = null, code = '' } = {}) {
  return (
    normalizeText(holding?.name) ||
    normalizeText(dossier?.name) ||
    normalizeText(dossier?.displayName) ||
    code
  )
}

function getHoldingPosition(holding = null, dossier = null, code = '', displayName = '') {
  const fallbackPosition =
    dossier?.position && typeof dossier.position === 'object' ? dossier.position : null
  const priceSource =
    holding?.price != null || holding?.currentPrice != null ? holding : fallbackPosition
  const sameCode = !priceSource?.code || normalizeCode(priceSource.code) === normalizeCode(code)
  return {
    ...(fallbackPosition || {}),
    ...(holding && typeof holding === 'object' ? holding : {}),
    price: sameCode ? (priceSource?.price ?? priceSource?.currentPrice ?? null) : null,
    currentPrice: sameCode ? (priceSource?.price ?? priceSource?.currentPrice ?? null) : null,
    asOf: sameCode ? resolveTargetPriceAsOf(priceSource || {}, dossier || {}) : null,
    priceAsOf: null,
    priceDate: null,
    code: normalizeCode(holding?.code || fallbackPosition?.code || code),
    name: normalizeText(holding?.name || fallbackPosition?.name || displayName),
  }
}

function getThesisText(thesis = null) {
  return normalizeText(
    thesis?.statement ||
      thesis?.reason ||
      thesis?.summary ||
      thesis?.text ||
      thesis?.expectation ||
      ''
  )
}

export function normalizeHoldingDetailPillarStatus(value) {
  const normalized = normalizeText(value).toLowerCase()
  if (['broken', 'invalidated'].includes(normalized)) return 'broken'
  if (['watch', 'behind', 'weakened'].includes(normalized)) return 'wobbly'
  return 'intact'
}

function buildThesisSlice(thesis = null) {
  if (!thesis || typeof thesis !== 'object') return null

  const text = getThesisText(thesis)
  const pillars = (Array.isArray(thesis?.pillars) ? thesis.pillars : [])
    .map((pillar, index) => ({
      id: normalizeText(pillar?.id) || `pillar-${index}`,
      label: normalizeText(pillar?.label || pillar?.name || pillar?.text),
      status: normalizeHoldingDetailPillarStatus(pillar?.status),
      trend: normalizeText(pillar?.trend),
      lastChecked: normalizeText(pillar?.lastChecked) || null,
    }))
    .filter((pillar) => pillar.label)

  if (!text && pillars.length === 0) return null

  const updateCandidates = [
    thesis?.updatedAt,
    thesis?.lastReviewedAt,
    thesis?.createdAt,
    ...(Array.isArray(thesis?.updateLog) ? thesis.updateLog.map((item) => item?.date) : []),
    ...pillars.map((pillar) => pillar.lastChecked),
  ]

  const updatedAt = sortByDateDesc(updateCandidates.filter(Boolean).map((date) => ({ date })))[0]
    ?.date

  const expectation = normalizeText(thesis?.expectation)
  const invalidation = normalizeText(
    thesis?.invalidation ||
      (Array.isArray(thesis?.risks)
        ? thesis.risks.find((risk) => risk?.id === 'r-migrated-0')?.text
        : '')
  )

  return {
    text: text || '',
    expectation,
    invalidation,
    pillars,
    updatedAt: normalizeText(updatedAt) || null,
  }
}

function derivePillarStatus(thesis = null) {
  const pillars = Array.isArray(thesis?.pillars) ? thesis.pillars : []
  if (pillars.some((pillar) => normalizeHoldingDetailPillarStatus(pillar?.status) === 'broken')) {
    return 'broken'
  }
  if (pillars.some((pillar) => normalizeHoldingDetailPillarStatus(pillar?.status) === 'wobbly')) {
    return 'wobbly'
  }
  return 'intact'
}

function resolveCurrentPrice(position = {}, dossier = null) {
  const ownPrice = toNullableNumber(position?.price) ?? toNullableNumber(position?.currentPrice)
  if (ownPrice != null) return ownPrice
  const expectedCode = position?.code || dossier?.code
  const referenceCode = dossier?.position?.code || dossier?.code
  if (expectedCode && referenceCode && expectedCode !== referenceCode) return null
  return (
    toNullableNumber(dossier?.position?.price) ?? toNullableNumber(dossier?.currentPrice) ?? null
  )
}

function buildTargetSnapshot(dossier = null) {
  const eligibility = readTargetEligibility(dossier || {})
  const latest = [...eligibility.contributions].sort((a, b) => b.date.localeCompare(a.date))[0]
  return {
    targetPrice: latest?.value ?? eligibility.aggregate?.value ?? null,
    targetDate: latest?.date ?? eligibility.aggregate?.date ?? null,
    targetSource: latest?.firm ?? eligibility.aggregate?.source ?? null,
  }
}

export function buildAnchoredValuationBands({
  code = '',
  valuationHistory = [],
  anchorClosePrice = null,
} = {}) {
  const history = Array.isArray(valuationHistory) ? valuationHistory : []
  const valuation = history[0] || null
  const validAnchor = toNullableNumber(anchorClosePrice)
  const usableAnchor = validAnchor != null && validAnchor > 0 ? validAnchor : null
  const currentPbrValue = toNullableNumber(valuation?.pbr)
  const derivedBookValuePerShare =
    usableAnchor != null && currentPbrValue != null && currentPbrValue > 0
      ? usableAnchor / currentPbrValue
      : null
  const pbrBand = computeHistoricalPbrBand(code, {
    pbrHistory: history,
    currentPbr: currentPbrValue,
    bookValuePerShare: derivedBookValuePerShare,
  })
  const yieldBand = computeHistoricalYieldBand(code, {
    yieldHistory: history,
    currentYield: toNullableNumber(valuation?.dividendYield),
    currentPrice: usableAnchor,
  })
  return {
    pbrBand: pbrBand.method === 'historical-percentile' ? pbrBand : null,
    yieldBand: yieldBand.method === 'historical-percentile' ? yieldBand : null,
  }
}

function resolveValuationDateClosePrice(valuation, dossier, position) {
  const valuationDate = normalizeTradingDayKey(valuation?.date)
  if (!valuationDate) return null

  const embeddedClose = toNullableNumber(valuation?.close ?? valuation?.closePrice)
  if (embeddedClose != null && embeddedClose > 0) return embeddedClose

  const priceRows = Array.isArray(dossier?.finmind?.price) ? dossier.finmind.price : []
  const matchingPriceRow = priceRows.find(
    (row) => normalizeTradingDayKey(row?.date) === valuationDate
  )
  const rowClose = toNullableNumber(matchingPriceRow?.close ?? matchingPriceRow?.price)
  if (rowClose != null && rowClose > 0) return rowClose

  const dayQuote =
    position?.dayQuote && typeof position.dayQuote === 'object' ? position.dayQuote : null
  if (dayQuote) {
    if (dayQuote.current === true && normalizeTradingDayKey(dayQuote.day) === valuationDate) {
      const quotePrice = toNullableNumber(dayQuote.price)
      if (quotePrice != null && quotePrice > 0) return quotePrice
    }
    return null
  }

  const positionDate = normalizeTradingDayKey(
    position?.asOf ?? position?.priceAsOf ?? position?.priceDate
  )
  if (positionDate === valuationDate) {
    const posPrice = toNullableNumber(position?.price ?? position?.currentPrice)
    if (posPrice != null && posPrice > 0) return posPrice
  }
  return null
}

/**
 * @param {any} [position]
 * @param {any} [dossier]
 * @param {string} [code]
 * @param {{ now?: Date|null }} [options] `now` is threaded from buildHoldingDetailDossier so the TTM
 *   recency bound (finding #146) is deterministic here too. Omitting it keeps the pre-#146 behaviour
 *   for callers that have no clock to hand.
 */
export function buildValuationSlice(position = {}, dossier = null, code = '', { now = null } = {}) {
  const valuationHistory = Array.isArray(dossier?.finmind?.valuation)
    ? dossier.finmind.valuation
    : []
  const valuation = valuationHistory[0] || null
  const target = buildTargetSnapshot(dossier)
  const currentPrice = resolveCurrentPrice(position, dossier)
  const targetConsensus = computeTargetConsensus({
    targets: dossier?.targets,
    targetAggregate: dossier?.targetAggregate,
    currentPrice,
    code,
    today: now,
    currentPriceAsOf: resolveTargetPriceAsOf(position, dossier, now),
    targetConflicts: dossier?.targetConflicts,
  })
  const financialsHistory = Array.isArray(dossier?.finmind?.financials)
    ? dossier.finmind.financials
    : []
  // Same recency bound as the targets mapper — a PER band drawn from another business cycle is
  // exactly as misleading in the drawer as it is on a target-price card.
  const epsTtm = computeEpsTTM(financialsHistory, { now })

  const peBandHistorical = computeHistoricalPerBand(code, {
    perHistory: valuationHistory,
    epsTTM: epsTtm,
  })
  const perPercentile = computeHistoricalPerPercentile(code, {
    perHistory: valuationHistory,
    currentPer: toNullableNumber(valuation?.per),
  })
  const yieldPercentile = computeHistoricalDividendYieldPercentile(code, {
    yieldHistory: valuationHistory,
    currentYield: toNullableNumber(valuation?.dividendYield),
  })
  const valuationDate = normalizeTradingDayKey(valuation?.date)
  const valuationAnchorClosePrice = resolveValuationDateClosePrice(valuation, dossier, position)
  const { pbrBand, yieldBand } = buildAnchoredValuationBands({
    code,
    valuationHistory,
    anchorClosePrice: valuationAnchorClosePrice,
  })

  // Broker statistics never masquerade as a historical PER price band.
  const fallbackLower = toNullableNumber(valuation?.lowerBound)
  const fallbackUpper = toNullableNumber(valuation?.upperBound)
  const peBandLower = fallbackLower ?? peBandHistorical.lowerBound
  const peBandUpper = fallbackUpper ?? peBandHistorical.upperBound

  return {
    currentPrice,
    valuationDate,
    valuationAnchorClosePrice,
    valuationHistory,
    pe: toNullableNumber(valuation?.per),
    pbr: toNullableNumber(valuation?.pbr),
    dividendYield: toNullableNumber(valuation?.dividendYield),
    peBand:
      peBandLower != null || peBandUpper != null
        ? {
            lower: peBandLower,
            upper: peBandUpper,
            mid: peBandHistorical.midPoint,
          }
        : null,
    epsTtm,
    historicalPerBand: peBandHistorical.method === 'historical-per-band' ? peBandHistorical : null,
    perPercentile,
    dividendYieldPercentile:
      yieldPercentile.method === 'historical-percentile' ? yieldPercentile : null,
    pbrBand,
    // Phase 6.7 R3 batch 2 commit 1: yield band is the 3rd method for the
    // drawer valuation number-line. Same null-when-insufficient convention
    // as pbrBand.
    yieldBand,
    targetConsensus,
    targetPrice: targetConsensus?.avgTarget ?? null,
    targetPresence: readTargetEligibility(dossier || {}, { today: now }).targetPresence,
    targetReferences: readTargetEligibility(dossier || {}, { today: now }).rows,
    // Phase 6.4 R14 (Codex R13 P1 fix): when `targetConsensus.avgTarget`
    // wins over the latest-row `target.targetPrice`, the value is an
    // AVERAGE across multiple brokers — not the latest firm's specific
    // target. Pre-R14 the headline `targetDate`/`targetSource` still
    // came from `target.targetDate`/`target.targetSource` (the latest
    // valid row), so the UI attributed the averaged value to a specific
    // firm/date that didn't produce it. Codex repro: 3 valid rows →
    // targetPrice=1166.67 (consensus avg), targetSource='latest' →
    // value misattributed.
    // R14: when consensus has multi-broker coverage (coverageCount > 1),
    // mark the headline source/date as consensus-class so the metadata
    // matches the averaged value. Single-broker consensus (coverage=1)
    // means avgTarget === the single firm's target, so firm-level
    // metadata is still accurate and preserved.
    targetDate:
      targetConsensus?.avgTarget != null && (targetConsensus?.coverageCount ?? 0) > 1
        ? targetConsensus.latestTargetDate
        : (targetConsensus?.latestTargetDate ?? null),
    targetSource:
      targetConsensus?.avgTarget != null && (targetConsensus?.coverageCount ?? 0) > 1
        ? 'consensus'
        : (targetConsensus?.contributions?.[0]?.firm ?? targetConsensus?.statistic?.source ?? null),
    targetCoverageCount: targetConsensus?.coverageCount ?? null,
    targetUpside: targetConsensus?.upside ?? null,
    targetConsensusSource: targetConsensus?.source ?? null,
    // Phase 6.4 R10-R12 (Codex R9 P1 + R10 F1 + R11 P1/P2): preserve
    // `dossier.thesis.targetPrice` as a separate scalar regardless of which
    // source `buildTargetSnapshot` selected for the headline. R12 swapped
    // the entire file to the hardened canonical parser, so the call here is now safe by
    // default (rejects Symbol/Array/Object/Date/boolean at the boundary).
    thesisTargetPrice: resolvePersonalTarget({}, dossier || {})?.value ?? null,
  }
}

function entryMentionsStock(entry = null, code = '', displayName = '') {
  const haystack = normalizeText(
    [
      entry?.code,
      entry?.stockId,
      entry?.name,
      entry?.title,
      entry?.headline,
      entry?.summary,
      entry?.note,
      entry?.label,
      entry?.text,
    ]
      .filter(Boolean)
      .join(' ')
  )
  if (!haystack) return false
  return haystack.includes(code) || (displayName ? haystack.includes(displayName) : false)
}

function buildChangeMention(change = null) {
  if (!change || typeof change !== 'object') return ''
  const changePct = toNullableNumber(change?.changePct)
  const price = toNullableNumber(change?.price)
  const todayPnl = toNullableNumber(change?.todayPnl)
  const parts = []
  if (price != null) parts.push(`收盤 ${price}`)
  if (changePct != null) {
    const roundedChangePct = roundForSignedDisplay(changePct, 1) ?? 0
    parts.push(`日變動 ${roundedChangePct >= 0 ? '+' : ''}${roundedChangePct.toFixed(1)}%`)
  }
  if (todayPnl != null) {
    const roundedTodayPnl = roundForSignedDisplay(todayPnl, 0) ?? 0
    parts.push(`日損益 ${roundedTodayPnl >= 0 ? '+' : ''}${Math.round(roundedTodayPnl)}`)
  }
  return parts.join(' · ')
}

function buildDailyMentionFromReport(report = null, code = '', displayName = '') {
  if (!report || typeof report !== 'object') return null

  const normalizedReport = withTodayPnlCoverage(report)
  const parts = []
  const changeMatch = (
    Array.isArray(normalizedReport?.changes) ? normalizedReport.changes : []
  ).find((change) => normalizeCode(change?.code) === code)
  if (changeMatch) {
    parts.push(buildChangeMention(changeMatch))
  }

  ;['eventAssessments', 'needsReview', 'anomalies'].forEach((key) => {
    ;(Array.isArray(report?.[key]) ? report[key] : [])
      .filter((entry) => entryMentionsStock(entry, code, displayName))
      .slice(0, 2)
      .forEach((entry) => {
        const text = compactText(entry?.summary || entry?.title || entry?.note, 120)
        if (text) parts.push(text)
      })
  })

  const insight = normalizeText(report?.aiInsight || report?.insight)
  if (insight && (insight.includes(code) || (displayName && insight.includes(displayName)))) {
    parts.push(compactText(insight, 140))
  }

  const mention = parts.filter(Boolean).join(' / ')
  if (!mention) return null

  return {
    date: normalizeText(report?.date || report?.createdAt || report?.updatedAt) || null,
    reportStage:
      normalizeText(report?.analysisStageLabel || report?.analysisStage || report?.title) ||
      '收盤摘要',
    mention,
  }
}

function collectRecentDailyMentions({
  code = '',
  displayName = '',
  dailyReport = null,
  analysisHistory = [],
}) {
  const seenKeys = new Set()
  const reports = sortByDateDesc(
    [dailyReport, ...(Array.isArray(analysisHistory) ? analysisHistory : [])].filter(Boolean),
    (report) => report?.date || report?.createdAt || report?.updatedAt || report?.id
  ).filter((report) => isUsableDailyReport(report, 'summary'))

  return reports
    .map((report) => {
      const key = `${normalizeText(report?.id) || ''}:${normalizeText(report?.date) || ''}:${normalizeText(report?.analysisStage) || ''}`
      if (seenKeys.has(key)) return null
      seenKeys.add(key)
      return buildDailyMentionFromReport(report, code, displayName)
    })
    .filter(Boolean)
    .slice(0, 3)
}

function normalizeBoundaryCode(value) {
  const code = normalizeText(value)
  if (!code) return ''
  return code
    .toUpperCase()
    .replace(/\s+(TW|TWO|TPE)$/i, '.$1')
    .replace(/\s+/g, '')
    .replace(/[-.](TW|TWO|TPE)$/i, '')
    .replace(/^TPE[-.]/i, '')
    .trim()
}

function resolveBoundaryReportKey(report = null) {
  return [
    normalizeText(report?.id),
    normalizeText(report?.date),
    normalizeText(report?.createdAt),
    normalizeText(report?.updatedAt),
    normalizeText(report?.analysisStage),
  ]
    .filter(Boolean)
    .join(':')
}

function getReportDate(report = null) {
  return (
    normalizeText(report?.date) ||
    normalizeText(report?.marketDate) ||
    normalizeText(report?.createdAt) ||
    normalizeText(report?.updatedAt) ||
    null
  )
}

function findBoundaryStockBreakdownRow(report = null, normalizedCode = '') {
  if (!normalizedCode || !report || typeof report !== 'object') return null
  const rows = Array.isArray(report?.stockBreakdownRows) ? report.stockBreakdownRows : []
  for (const item of rows) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const rowCode = normalizeBoundaryCode(item.code || item.stockCode || item.symbol || item.ticker)
    if (rowCode === normalizedCode) return item
  }
  return null
}

function resolveBoundaryByMetric(report = null, normalizedCode = '') {
  if (!normalizedCode || !report || typeof report !== 'object') return null
  const steps =
    report.analysisTrace?.steps && typeof report.analysisTrace.steps === 'object'
      ? report.analysisTrace.steps
      : {}
  const hydration =
    steps.fundamentalHydration && typeof steps.fundamentalHydration === 'object'
      ? steps.fundamentalHydration
      : {}
  const byCode = hydration.byCode && typeof hydration.byCode === 'object' ? hydration.byCode : {}
  const exact = byCode[normalizedCode]
  if (exact?.byMetric && typeof exact.byMetric === 'object') return exact.byMetric

  for (const [code, entry] of Object.entries(byCode)) {
    if (normalizeBoundaryCode(code) !== normalizedCode) continue
    if (entry?.byMetric && typeof entry.byMetric === 'object') return entry.byMetric
  }
  return null
}

function collectBoundaryReports(dailyReport = null, analysisHistory = []) {
  const seenKeys = new Set()
  const reports = sortByDateDesc(
    [dailyReport, ...(Array.isArray(analysisHistory) ? analysisHistory : [])].filter(Boolean),
    (report) => report?.date || report?.createdAt || report?.updatedAt || report?.id
  )

  return reports.filter((report, index) => {
    const key = resolveBoundaryReportKey(report) || `report-${index}`
    if (seenKeys.has(key)) return false
    seenKeys.add(key)
    return true
  })
}

function buildCloseBoundarySlice({ code = '', dailyReport = null, analysisHistory = [] } = {}) {
  const normalizedCode = normalizeBoundaryCode(code)
  if (!normalizedCode) return null

  const baseReportKey = resolveBoundaryReportKey(dailyReport)
  const reports = collectBoundaryReports(dailyReport, analysisHistory)
  for (const report of reports) {
    const row = findBoundaryStockBreakdownRow(report, normalizedCode)
    if (!row) continue
    const reportKey = resolveBoundaryReportKey(report)
    return {
      row,
      date: getReportDate(report),
      byMetric: resolveBoundaryByMetric(report, normalizedCode),
      reportId: normalizeText(report?.id) || null,
      isFallback: Boolean(baseReportKey && reportKey && reportKey !== baseReportKey),
    }
  }
  return null
}

// Research reports written by /api/research before #1105 took `date` from the server's own
// calendar, which on the VM (TZ unset, so UTC) is a day early for a report built between Taipei
// 00:00 and 08:00. Only that exact shape is corrected, from the report's own timestamp: a mode
// and roundMode that API writes, an integer millisecond timestamp in range (a Unix-seconds value
// is three orders of magnitude below the floor), a Taipei day that differs from the timestamp's
// UTC day, and a stored date equal to that UTC day. Everything else keeps its stored date. This
// recognises the bug by shape, not by provenance: data edited to match the shape is corrected too.
const RESEARCH_API_MODES = new Set(['single', 'portfolio', 'evolve'])
const RESEARCH_API_ROUND_MODES = new Set(['local-fast', 'full'])
const MIN_RESEARCH_TIMESTAMP_MS = 1_600_000_000_000
const ONE_DAY_MS = 86_400_000

/** @param {unknown} value */
function strictCalendarDay(value) {
  const match = String(value ?? '')
    .trim()
    .match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/)
  if (!match) return null
  const [year, month, day] = match.slice(1, 4).map((part) => Number.parseInt(part, 10))
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  )
    return null
  return `${match[1]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/**
 * @param {any} entry
 * @param {Date} now
 */
function correctedResearchApiDate(entry, now) {
  if (!RESEARCH_API_MODES.has(entry?.mode) || !RESEARCH_API_ROUND_MODES.has(entry?.roundMode))
    return null
  const timestamp = entry?.timestamp
  if (
    !Number.isInteger(timestamp) ||
    timestamp < MIN_RESEARCH_TIMESTAMP_MS ||
    timestamp > now.getTime() + ONE_DAY_MS
  )
    return null
  const utcDay = new Date(timestamp).toISOString().slice(0, 10)
  const taipeiDay = formatTaipeiDate(new Date(timestamp))
  if (utcDay === taipeiDay) return null
  return strictCalendarDay(entry.date) === utcDay ? taipeiDay : null
}

function getResearchDate(entry = null, now = new Date()) {
  if (!entry || typeof entry !== 'object') return null
  if (entry?.date) return correctedResearchApiDate(entry, now) || entry.date
  if (entry?.updatedAt) return entry.updatedAt
  if (entry?.createdAt) return entry.createdAt
  if (toNullableNumber(entry?.timestamp) != null)
    return new Date(Number(entry.timestamp)).toISOString()
  return null
}

function getResearchSourceReportId(entry = null) {
  if (!entry || typeof entry !== 'object') return null
  return (
    normalizeText(entry?.sourceReportId) ||
    normalizeText(entry?.id) ||
    normalizeText(entry?.timestamp) ||
    null
  )
}

function buildResearchCandidates(history = [], code = '', displayName = '', now = new Date()) {
  const rows = Array.isArray(history) ? history : []
  const candidates = []

  rows.forEach((entry) => {
    const date = getResearchDate(entry, now)
    const sourceReportId = getResearchSourceReportId(entry)
    const directMatch =
      normalizeCode(entry?.code) === code ||
      normalizeCode(entry?.stockId) === code ||
      entryMentionsStock(entry, code, displayName)

    if (directMatch) {
      const summary = compactText(entry?.summary || entry?.content || entry?.body, 180)
      if (summary) {
        candidates.push({
          date,
          headline:
            normalizeText(entry?.title || entry?.headline || entry?.name) || `${displayName} 研究`,
          summary,
          sourceReportId,
          priority: 1,
        })
      }
    }

    ;(Array.isArray(entry?.stockSummaries) ? entry.stockSummaries : [])
      .filter(
        (item) => normalizeCode(item?.code) === code || entryMentionsStock(item, code, displayName)
      )
      .forEach((item) => {
        const summary = compactText(item?.summary || entry?.summary, 180)
        if (!summary) return
        candidates.push({
          date,
          headline:
            normalizeText(item?.headline || item?.title || entry?.title || entry?.headline) ||
            `${displayName} 研究切片`,
          summary,
          sourceReportId,
          priority: 2,
        })
      })
  })

  return candidates
}

function getRuleLatestDate(rule = null) {
  const candidates = [
    rule?.lastValidatedAt,
    ...(Array.isArray(rule?.evidenceRefs) ? rule.evidenceRefs.map((ref) => ref?.date) : []),
  ]
  return sortByDateDesc(candidates.filter(Boolean).map((date) => ({ date })))[0]?.date || null
}

function buildStrategyBrainCandidate(strategyBrain = null, code = '', displayName = '') {
  if (!strategyBrain || typeof strategyBrain !== 'object') return null

  const rules = [
    ...(Array.isArray(strategyBrain?.rules) ? strategyBrain.rules : []),
    ...(Array.isArray(strategyBrain?.candidateRules) ? strategyBrain.candidateRules : []),
  ]

  const matchedRules = rules
    .filter((rule) => {
      const codes = Array.isArray(rule?.evidenceRefs)
        ? rule.evidenceRefs.map((ref) => normalizeCode(ref?.code)).filter(Boolean)
        : []
      if (codes.includes(code)) return true
      const text = normalizeText([rule?.text, rule?.scope, rule?.note].filter(Boolean).join(' '))
      return text.includes(code) || (displayName ? text.includes(displayName) : false)
    })
    .map((rule) => ({
      date: getRuleLatestDate(rule) || strategyBrain?.lastUpdate || null,
      headline: '策略腦最近脈絡',
      summary: compactText(rule?.text || rule?.note || strategyBrain?.evolution, 180),
      sourceReportId: normalizeText(rule?.id) || 'strategy-brain',
      priority: 1,
    }))
    .filter((item) => item.summary)

  if (matchedRules.length > 0) {
    return sortByDateDesc(matchedRules)[0]
  }

  const evolution = normalizeText(strategyBrain?.evolution)
  if (evolution && (evolution.includes(code) || (displayName && evolution.includes(displayName)))) {
    return {
      date: normalizeText(strategyBrain?.lastUpdate) || null,
      headline: '策略腦最近脈絡',
      summary: compactText(evolution, 180),
      sourceReportId: 'strategy-brain',
      priority: 1,
    }
  }

  return null
}

function buildLatestResearchSlice({
  code = '',
  displayName = '',
  researchHistory = [],
  strategyBrain = null,
  now = new Date(),
}) {
  const candidates = buildResearchCandidates(researchHistory, code, displayName, now)
  if (candidates.length > 0) {
    return sortByDateDesc(candidates)[0]
  }
  return buildStrategyBrainCandidate(strategyBrain, code, displayName)
}

function compareRelatedEvents(left, right, today) {
  const leftDate = parseFlexibleDate(left?.date)
  const rightDate = parseFlexibleDate(right?.date)
  const leftFuture = leftDate ? leftDate.getTime() >= today.getTime() : false
  const rightFuture = rightDate ? rightDate.getTime() >= today.getTime() : false

  if (leftFuture !== rightFuture) return leftFuture ? -1 : 1
  if (leftFuture && rightFuture) return (leftDate?.getTime() || 0) - (rightDate?.getTime() || 0)
  return (rightDate?.getTime() || 0) - (leftDate?.getTime() || 0)
}

function buildRelatedEvents(code = '', newsEvents = []) {
  const today = new Date()
  today.setHours(0, 0, 0, 0)

  return [...(Array.isArray(newsEvents) ? newsEvents : [])]
    .filter((event) => getEventStockCodes(event).includes(code))
    .map((event) => ({
      type: inferEventType(event),
      date:
        normalizeText(
          event?.eventDate || event?.date || event?.trackingStart || event?.createdAt
        ) || null,
      label: normalizeText(event?.title || event?.detail || event?.description) || '事件更新',
      status: normalizeText(event?.status) || null,
      source: normalizeText(event?.source || event?.provider) || null,
      recordType: normalizeText(event?.recordType) || null,
      link: normalizeText(event?.link || event?.url) || null,
    }))
    .sort((left, right) => compareRelatedEvents(left, right, today))
    .slice(0, 5)
}

function buildInstitutionalFlow(dossier = null) {
  const rows = Array.isArray(dossier?.finmind?.institutional) ? dossier.finmind.institutional : []
  if (rows.length === 0) return null

  const window = resolveInstitutionalTradingWindow(rows, INSTITUTIONAL_WINDOW_DAYS)
  if (window.expectedDates.length === 0) return null

  const missingDates = []
  const series = []
  for (let i = window.entries.length - 1; i >= 0; i -= 1) {
    const entry = window.entries[i]
    if (!entry.row) {
      missingDates.unshift(entry.date)
      continue
    }
    const value = sharesToLots(institutionalRowNetShares(entry.row))
    if (value == null) {
      missingDates.unshift(entry.date)
      continue
    }
    series.push({
      date: entry.date,
      value,
    })
  }

  if (series.length === 0) return null
  const windowDays = window.expectedDates.length
  // total5d MUST equal the sum of the displayed series bars, not a separate
  // sum-then-round of the raw shares — otherwise per-day rounding makes the
  // headline (e.g. +3 張) disagree with the bars the user can add up (+5 張)
  // on the same 5-day window (Codex 股張 adversarial R1 #3). Same rows, one number.
  // Delegate completeness checking and summing to the canonical helper.
  const total5d = sumInstitutionalWindowEntries(window, (row) =>
    sharesToLots(institutionalRowNetShares(row))
  )

  return {
    lastUpdated: series[series.length - 1]?.date || null,
    total5d,
    series,
    windowDays,
    presentDays: series.length,
    missingDates,
    ...computeInstitutionalStreak(rows),
  }
}

function toShareholdingRatioNumber(value) {
  if (typeof value === 'string') {
    return toNullableNumber(value.replace(/[%％,]/g, '').trim())
  }
  return toNullableNumber(value)
}

function resolveShareholdingRows(dossier = null) {
  const rootRows = Array.isArray(dossier?.shareholding) ? dossier.shareholding : []
  if (rootRows.length > 0) return rootRows
  return Array.isArray(dossier?.finmind?.shareholding) ? dossier.finmind.shareholding : []
}

function normalizeShareholdingFlowRow(row = null) {
  if (!isObjectRecord(row)) return null
  const date = normalizeText(row.date || row.tradeDate || row.Date)
  const foreignShareRatio = toShareholdingRatioNumber(row.foreignShareRatio)
  if (!date || foreignShareRatio == null) return null
  return {
    date,
    foreignShareRatio,
    foreignUpperLimitRatio: toShareholdingRatioNumber(row.foreignUpperLimitRatio),
  }
}

export function buildShareholdingFlow(dossier = null) {
  const rows = resolveShareholdingRows(dossier)
  if (rows.length === 0) return null

  const recentRows = sortByDateDesc(rows)
    .map((row) => normalizeShareholdingFlowRow(row))
    .filter(Boolean)
    .slice(0, 5)
  const series = recentRows.reverse()
  if (series.length === 0) return null

  const latest = series[series.length - 1]
  const first = series[0]
  const upperLimitRatio = latest?.foreignUpperLimitRatio ?? null
  const currentForeignRatio = latest?.foreignShareRatio ?? null
  const proximity =
    currentForeignRatio != null && upperLimitRatio != null && upperLimitRatio > 0
      ? (currentForeignRatio / upperLimitRatio) * 100
      : null

  return {
    lastUpdated: latest?.date || null,
    currentForeignRatio,
    deltaForeignRatio5d:
      series.length > 1 && currentForeignRatio != null && first?.foreignShareRatio != null
        ? currentForeignRatio - first.foreignShareRatio
        : null,
    upperLimitRatio,
    proximity,
    series: series.map((row) => ({
      date: row.date,
      foreignShareRatio: row.foreignShareRatio,
    })),
  }
}

function buildFreshness({
  dossier = null,
  recentDailyMentions = [],
  latestResearchSlice = null,
  relatedEvents = [],
  // `now` is threaded from buildHoldingDetailDossier so freshness grading is deterministic and
  // testable. Without it every computeFreshnessGrade fell back to a live `new Date()`, so a fixture
  // dated exactly on the aging/stale boundary (e.g. 90 days) flipped grade the moment the real
  // calendar advanced a day — a time-bomb flake that could block CI on any unrelated PR.
  now = new Date(),
}) {
  const targetReadState = readTargetEligibility(dossier || {}, { today: now })
  const targetsDate =
    targetReadState.contributions
      .map((row) => row.date)
      .sort()
      .slice(-1)[0] ||
    targetReadState.aggregate?.date ||
    null
  const fundamentalsDate = normalizeText(dossier?.fundamentals?.updatedAt) || null
  const researchDate = normalizeText(latestResearchSlice?.date) || null
  const dailyDate = normalizeText(recentDailyMentions?.[0]?.date) || null
  const eventsDate = normalizeText(relatedEvents?.[0]?.date) || null
  const targetsStatus = targetReadState.freshness
  const fundamentalsStatus = computeFreshnessGrade(fundamentalsDate ? [fundamentalsDate] : [], {
    now,
  })

  return {
    targets: targetsDate,
    fundamentals: fundamentalsDate,
    research: researchDate,
    daily: dailyDate,
    events: eventsDate,
    statuses: {
      targets: targetsStatus,
      fundamentals:
        fundamentalsStatus !== 'missing'
          ? fundamentalsStatus
          : normalizeText(dossier?.freshness?.fundamentals) || fundamentalsStatus,
      research: computeFreshnessGrade(researchDate ? [researchDate] : [], {
        now,
        thresholds: { fresh: 14, aging: 45 },
      }),
      daily: computeFreshnessGrade(dailyDate ? [dailyDate] : [], {
        now,
        thresholds: { fresh: 3, aging: 7 },
      }),
      events: computeFreshnessGrade(eventsDate ? [eventsDate] : [], {
        now,
        thresholds: { fresh: 7, aging: 30 },
      }),
    },
  }
}

const DOSSIER_SOURCE_FIELDS = Object.freeze([
  'price',
  'institutional',
  'shareholding',
  'valuation',
  'margin',
  'revenue',
  'news',
  'target',
])

const DOSSIER_SOURCE_PRIORITY = Object.freeze({
  revenue: Object.freeze(['mops', 'finmind', 'fallback']),
  news: Object.freeze(['mops', 'rss', 'finmind', 'fallback']),
})

const RISK_TYPE_ORDER = Object.freeze({
  disposition: 0,
  warning: 1,
  measures: 2,
})

export const REVENUE_SOURCE_FRESHNESS_THRESHOLDS = Object.freeze({
  staleAfterDays: 30,
  significantFreshnessDays: 7,
})

const SOURCE_DATA_METADATA_KEYS = new Set([
  'source',
  'fetchedAt',
  'freshness',
  'provenance',
  'preliminary',
  'fallbackReason',
  'degraded',
  'reason',
])

const NEWS_MOPS_SOURCES = new Set(['mops', 'mops-announcement'])
const NEWS_FINMIND_SOURCES = new Set(['finmind-news', 'taiwanstocknews'])
const NEWS_PUBLISHER_SOURCES = new Set([
  '經濟日報',
  '工商時報',
  '中央社',
  '自由財經',
  'yahoo股市',
  '鉅亨網',
  'moneydj',
  '聯合新聞網',
  '財訊',
  '今周刊',
])

function isObjectRecord(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function normalizeSourceKey(value = '') {
  return normalizeText(value).toLowerCase()
}

function isMopsNewsSource(source = '') {
  return NEWS_MOPS_SOURCES.has(normalizeSourceKey(source))
}

function isRssNewsSource(source = '') {
  const normalized = normalizeSourceKey(source)
  return (
    normalized === 'rss' ||
    normalized.startsWith('rss-') ||
    normalized === 'google news' ||
    NEWS_PUBLISHER_SOURCES.has(normalized)
  )
}

function isFinMindNewsSource(source = '') {
  return NEWS_FINMIND_SOURCES.has(normalizeSourceKey(source))
}

function isNewsProvenanceSource(source = '') {
  return ['mops', 'rss', 'finmind'].includes(normalizeSourceKey(source))
}

export function isNewsEvent(event) {
  const recordType = normalizeSourceKey(event?.recordType)
  const source = normalizeSourceKey(event?.source || event?.provider)
  return (
    recordType === 'news' ||
    isMopsNewsSource(source) ||
    isRssNewsSource(source) ||
    isFinMindNewsSource(source)
  )
}

export function pickNewsSource(events = []) {
  const newsEvents = (Array.isArray(events) ? events : [events]).filter(isNewsEvent)
  if (newsEvents.length === 0) return null
  if (newsEvents.some((event) => isMopsNewsSource(event?.source || event?.provider))) return 'mops'
  if (newsEvents.some((event) => isRssNewsSource(event?.source || event?.provider))) return 'rss'
  if (newsEvents.some((event) => isFinMindNewsSource(event?.source || event?.provider))) {
    return 'finmind'
  }
  return 'rss'
}

function hasMeaningfulSourceValue(value) {
  if (value == null) return false
  if (Array.isArray(value)) return value.length > 0
  if (isObjectRecord(value)) {
    return Object.entries(value).some(
      ([key, child]) => !SOURCE_DATA_METADATA_KEYS.has(key) && hasMeaningfulSourceValue(child)
    )
  }
  if (typeof value === 'string') return value.trim() !== ''
  return true
}

function hasNewsSourceData(value) {
  const provenance = readCandidateProvenance(value)
  if (provenance && isNewsProvenanceSource(provenance.source)) {
    return hasMeaningfulSourceValue(value)
  }
  if (Array.isArray(value)) return value.some(isNewsEvent)
  return isNewsEvent(value)
}

function hasDossierSourceData(field, { position = {}, dossier = null, relatedEvents = [] } = {}) {
  const finmind = isObjectRecord(dossier?.finmind) ? dossier.finmind : {}
  switch (field) {
    case 'price':
      return resolveCurrentPrice(position, dossier) != null
    case 'institutional':
      return hasMeaningfulSourceValue(finmind.institutional)
    case 'shareholding':
      return hasMeaningfulSourceValue(finmind.shareholding || dossier?.shareholding)
    case 'valuation':
      return hasMeaningfulSourceValue(finmind.valuation)
    case 'margin':
      return hasMeaningfulSourceValue(finmind.margin)
    case 'revenue':
      return hasMeaningfulSourceValue(finmind.revenue || dossier?.fundamentals)
    case 'news':
      return hasNewsSourceData(finmind.news) || hasNewsSourceData(relatedEvents)
    case 'target':
      return (
        hasMeaningfulSourceValue(dossier?.targets) ||
        hasMeaningfulSourceValue(dossier?.targetAggregate)
      )
    default:
      return false
  }
}

function readCandidateProvenance(candidate = null) {
  if (!candidate) return null
  if (isSourceProvenance(candidate)) return candidate

  const attached = readSourceProvenance(candidate)
  if (attached) return attached

  if (isObjectRecord(candidate)) {
    if (isSourceProvenance(candidate.provenance)) return candidate.provenance
    if (
      candidate.source &&
      (candidate.fetchedAt || candidate.freshness || candidate.fallbackReason)
    ) {
      return normalizeSourceProvenance(candidate)
    }
  }

  return null
}

function firstArrayItem(value) {
  return Array.isArray(value) && value.length > 0 ? value[0] : null
}

function inferNewsSourceName(candidate = null) {
  if (!isObjectRecord(candidate) || !isNewsEvent(candidate)) return null
  const source = normalizeText(
    candidate.source || candidate.provider || candidate.sourceProvider || candidate.channel
  )
  if (isMopsNewsSource(source)) return 'mops'
  if (isRssNewsSource(source)) return 'rss'
  if (isFinMindNewsSource(source)) return 'finmind'
  return pickNewsSource([candidate])
}

function readNewsCandidateProvenance(candidate = null) {
  const provenance = readCandidateProvenance(candidate)
  if (provenance && isNewsProvenanceSource(provenance.source)) return provenance
  const source = inferNewsSourceName(candidate)
  if (!source) return null
  return normalizeSourceProvenance({
    source,
    fetchedAt:
      normalizeText(
        candidate?.fetchedAt ||
          candidate?.collectedAt ||
          candidate?.publishedAt ||
          candidate?.pubDate ||
          candidate?.date
      ) || new Date().toISOString(),
    freshness: 'live',
    preliminary: false,
    fallbackReason: null,
  })
}

function collectCandidateProvenances(candidate = null, field = '') {
  const provenances = []

  if (field === 'news') {
    const candidateProvenance = readNewsCandidateProvenance(candidate)
    if (candidateProvenance) provenances.push(candidateProvenance)
    if (Array.isArray(candidate)) {
      candidate.forEach((item) => {
        const itemProvenance = readNewsCandidateProvenance(item)
        if (itemProvenance) provenances.push(itemProvenance)
      })
    }
    return provenances
  }

  const provenance = readCandidateProvenance(candidate)
  if (provenance) provenances.push(provenance)
  return provenances
}

function sourceFetchedAtTime(source = null) {
  const time = new Date(source?.fetchedAt || 0).getTime()
  return Number.isFinite(time) ? time : 0
}

export function pickSourceByPriorityAndFreshness(sources = [], priorityOrder = []) {
  for (const preferred of priorityOrder) {
    const matches = sources.filter((source) => source?.source === preferred)
    if (matches.length === 0) continue
    return [...matches].sort(
      (left, right) => sourceFetchedAtTime(right) - sourceFetchedAtTime(left)
    )[0]
  }
  return null
}

function ageInDays(fetchedAt, now = Date.now()) {
  const fetchedAtTime = new Date(fetchedAt || 0).getTime()
  if (!Number.isFinite(fetchedAtTime)) return Number.POSITIVE_INFINITY
  return Math.max(0, (now - fetchedAtTime) / (24 * 60 * 60 * 1000))
}

export function pickRevenueSourceWithFreshness(sources = [], options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now()
  const staleAfterDays = Number.isFinite(options.staleAfterDays)
    ? options.staleAfterDays
    : REVENUE_SOURCE_FRESHNESS_THRESHOLDS.staleAfterDays
  const significantFreshnessDays = Number.isFinite(options.significantFreshnessDays)
    ? options.significantFreshnessDays
    : REVENUE_SOURCE_FRESHNESS_THRESHOLDS.significantFreshnessDays
  const mops = pickSourceByPriorityAndFreshness(sources, ['mops'])
  const finmind = pickSourceByPriorityAndFreshness(sources, ['finmind'])

  if (!mops)
    return finmind || pickSourceByPriorityAndFreshness(sources, ['fallback']) || sources[0] || null
  if (!finmind) return mops

  const mopsAge = ageInDays(mops.fetchedAt, now)
  const finmindAge = ageInDays(finmind.fetchedAt, now)
  if (mopsAge > staleAfterDays && finmindAge < mopsAge - significantFreshnessDays) {
    return finmind
  }
  return mops
}

function pickSourceProvenance(candidates = [], field = '') {
  const provenances = candidates.flatMap((candidate) =>
    collectCandidateProvenances(candidate, field)
  )
  const priority = DOSSIER_SOURCE_PRIORITY[field]
  if (field === 'revenue') return pickRevenueSourceWithFreshness(provenances)
  if (priority) {
    const prioritized = pickSourceByPriorityAndFreshness(provenances, priority)
    if (prioritized) return prioritized
  }

  return provenances[0] || null
}

function getDateMs(value = '') {
  const date = normalizeOfficialDate(value)
  if (!date) return null
  const [year, month, day] = date.split('-').map((part) => Number(part))
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null
  return Date.UTC(year, month - 1, day)
}

function computeRiskDaysRemaining(endDate = '', today = formatTaipeiToday()) {
  const endMs = getDateMs(endDate)
  const todayMs = getDateMs(today)
  if (endMs == null || todayMs == null) return null
  return Math.max(0, Math.floor((endMs - todayMs) / 86400000))
}

function normalizeRiskType(value = '') {
  const normalized = normalizeText(value).toLowerCase()
  if (normalized === 'warning' || normalized.includes('注意') || normalized.includes('警示')) {
    return 'warning'
  }
  if (
    normalized === 'disposition' ||
    normalized.includes('處置') ||
    normalized.includes('dispose')
  ) {
    return 'disposition'
  }
  if (
    normalized === 'measures' ||
    normalized.includes('變更') ||
    normalized.includes('分盤') ||
    normalized.includes('管理')
  ) {
    return 'measures'
  }
  return ''
}

function isActiveRiskRow(row = {}, today = formatTaipeiToday()) {
  const startDate = normalizeOfficialDate(row.startDate)
  const endDate = normalizeOfficialDate(row.endDate)
  if (startDate && startDate > today) return false
  if (endDate && endDate < today) return false
  return Boolean(row.type && (startDate || endDate || row.reason))
}

function normalizeDossierRiskRow(row = {}, today = formatTaipeiToday()) {
  if (!row || typeof row !== 'object') return null
  const type = normalizeRiskType(row.type || row.riskType || row.category)
  if (!type) return null

  const startDate =
    normalizeOfficialDate(row.startDate || row.date || row.Date || row.announcedAt) || ''
  const endDate = normalizeOfficialDate(row.endDate || row.end || row.untilDate)
  const reason =
    normalizeText(row.reason || row.detail || row.Detail || row.summary || row.title) ||
    (type === 'warning'
      ? '公布注意交易資訊'
      : type === 'disposition'
        ? '處置有價證券'
        : '變更交易方法')
  const normalized = {
    type,
    startDate,
    endDate,
    reason,
    daysRemaining: computeRiskDaysRemaining(endDate, today),
  }

  return isActiveRiskRow(normalized, today) ? normalized : null
}

function resolveRiskRows(dossier = null) {
  const riskInput = dossier?.risk
  const finmindRisk = dossier?.finmind?.risk

  if (Array.isArray(riskInput)) return riskInput
  if (Array.isArray(riskInput?.active)) return riskInput.active
  if (Array.isArray(riskInput?.rows)) return riskInput.rows
  if (Array.isArray(riskInput?.data)) return riskInput.data
  if (Array.isArray(finmindRisk)) return finmindRisk
  if (Array.isArray(finmindRisk?.active)) return finmindRisk.active
  if (Array.isArray(finmindRisk?.rows)) return finmindRisk.rows
  return []
}

function buildRiskSlice(dossier = null) {
  const today = formatTaipeiToday()
  const rows = resolveRiskRows(dossier)
  const active = rows
    .map((row) => normalizeDossierRiskRow(row, today))
    .filter(Boolean)
    .sort((left, right) => {
      const typeDiff = (RISK_TYPE_ORDER[left.type] ?? 9) - (RISK_TYPE_ORDER[right.type] ?? 9)
      if (typeDiff !== 0) return typeDiff
      return String(right.startDate || '').localeCompare(String(left.startDate || ''))
    })
  const riskInput = dossier?.risk
  const finmindRisk = dossier?.finmind?.risk
  const source =
    active.length > 0
      ? pickSourceProvenance([
          isObjectRecord(riskInput) ? riskInput.source : null,
          isObjectRecord(finmindRisk) ? finmindRisk.source : null,
          riskInput,
          finmindRisk,
          rows,
          firstArrayItem(rows),
        ])
      : null

  return {
    active,
    source,
  }
}

function buildDossierSources({ position = {}, dossier = null, relatedEvents = [] } = {}) {
  const inputSources = isObjectRecord(dossier?.sources) ? dossier.sources : {}
  const finmind = isObjectRecord(dossier?.finmind) ? dossier.finmind : {}
  const sourceCandidates = {
    price: [inputSources.price, position, dossier?.position, dossier?.price],
    institutional: [
      inputSources.institutional,
      finmind.institutional,
      firstArrayItem(finmind.institutional),
      finmind,
    ],
    shareholding: [
      inputSources.shareholding,
      finmind.shareholding,
      dossier?.shareholding,
      firstArrayItem(finmind.shareholding),
      firstArrayItem(dossier?.shareholding),
      finmind,
    ],
    valuation: [
      inputSources.valuation,
      finmind.valuation,
      firstArrayItem(finmind.valuation),
      finmind,
    ],
    margin: [inputSources.margin, finmind.margin, firstArrayItem(finmind.margin), finmind],
    revenue: [
      inputSources.revenue,
      finmind.revenue,
      dossier?.fundamentals,
      firstArrayItem(finmind.revenue),
      finmind,
    ],
    news: [
      inputSources.news,
      finmind.news,
      relatedEvents,
      firstArrayItem(finmind.news),
      firstArrayItem(relatedEvents),
      finmind,
    ],
    target: [
      inputSources.target,
      dossier?.targets,
      firstArrayItem(dossier?.targets),
      dossier?.targetAggregate,
    ],
  }

  return Object.fromEntries(
    DOSSIER_SOURCE_FIELDS.map((field) => [
      field,
      hasDossierSourceData(field, { position, dossier, relatedEvents })
        ? pickSourceProvenance(sourceCandidates[field], field)
        : null,
    ])
  )
}

export function buildHoldingDetailDossier({
  code = '',
  holdings = [],
  holdingDossiers = [],
  dailyReport = null,
  analysisHistory = [],
  researchHistory = [],
  newsEvents = [],
  strategyBrain = null,
  // Reference clock for freshness grading; defaults to live time but is injectable so tests grade
  // fixtures deterministically instead of drifting with the real calendar.
  now = new Date(),
} = {}) {
  const normalizedCode = normalizeCode(code)
  if (!normalizedCode) return null

  const holding =
    (Array.isArray(holdings) ? holdings : []).find(
      (item) => normalizeCode(item?.code) === normalizedCode
    ) || null
  const dossier =
    (Array.isArray(holdingDossiers) ? holdingDossiers : []).find(
      (item) => normalizeCode(item?.code) === normalizedCode
    ) || null

  if (!holding && !dossier) return null

  const displayName = getHoldingDetailDisplayName({ holding, dossier, code: normalizedCode })
  const position = getHoldingPosition(holding, dossier, normalizedCode, displayName)
  const thesis = buildThesisSlice(dossier?.thesis)
  const recentDailyMentions = collectRecentDailyMentions({
    code: normalizedCode,
    displayName,
    dailyReport,
    analysisHistory,
  })
  const closeBoundarySlice = buildCloseBoundarySlice({
    code: normalizedCode,
    dailyReport,
    analysisHistory,
  })
  const latestResearchSlice = buildLatestResearchSlice({
    code: normalizedCode,
    displayName,
    researchHistory,
    strategyBrain,
    now,
  })
  const relatedEvents = buildRelatedEvents(normalizedCode, newsEvents)
  const completeness = buildDossierCompleteness({
    ...(dossier || {}),
    events: relatedEvents,
  })

  return {
    code: normalizedCode,
    displayName,
    position,
    targetDossier: { ...(dossier || {}), code: normalizedCode, position },
    thesis,
    pillarStatus: derivePillarStatus(dossier?.thesis),
    valuation: buildValuationSlice(position, dossier, code, { now }),
    freshness: buildFreshness({
      dossier,
      recentDailyMentions,
      latestResearchSlice,
      relatedEvents,
      now,
    }),
    completeness,
    risk: buildRiskSlice(dossier),
    sources: buildDossierSources({
      position,
      dossier,
      relatedEvents,
    }),
    recentDailyMentions,
    closeBoundarySlice,
    latestResearchSlice,
    relatedEvents,
    institutionalFlow: buildInstitutionalFlow(dossier),
    shareholdingFlow: buildShareholdingFlow(dossier),
  }
}

export default buildHoldingDetailDossier
