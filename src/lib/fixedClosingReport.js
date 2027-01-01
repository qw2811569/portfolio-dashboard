// @ts-check
/**
 * Fixed-format closing analysis contract stored inside `analysis-history`.
 *
 * Reuses the shared Batch A generator (`src/lib/fixedMarketNote.js`) with
 * `kind: 'closing'` and explicitly omits AI insights, predictions, confidence
 * scores, and hit rates so no consumer ever invents fake numbers.
 */
import { normalizeTradingDayKey } from './datetime.js'
import {
  calculateHoldingDayPnl,
  isCashHolding,
  summarizeDayValuation,
  tagDayQuotes,
} from './dayValuation.js'
import {
  buildFixedMarketNote,
  isChipsEligibleHolding,
  isCloseEligibleHolding,
  isFixedMarketNote,
  isUsableChipEntry,
  renderFixedMarketNotePlainText,
  summarizeFixedMarketNote,
} from './fixedMarketNote.js'
import { parseFormattedNumber, toNullableNumber } from './numericUtils.js'

export const FIXED_DAILY_REPORT_FORMAT = 'fixed'
export const FIXED_NO_PREDICTION_COPY = '這份沒有預測'
export const FIXED_NO_AI_COPY = '固定格式（無 AI，無預測）'

/**
 * Evaluate whether every eligible held position (excluding cash, warrants, index, bonds)
 * has today's close price (ETFs included) AND every non-ETF stock has today's usable chips.
 * Shared between 22:35 generation and 22:55 confirmation so partial or failed data never
 * gets promoted to `t1-confirmed`, and ETFs never block confirmation.
 *
 * @param {{
 *   holdings?: Array<Record<string, any>>,
 *   closePrices?: Record<string, any> | null,
 *   chips?: Record<string, any> | null,
 *   chipsDate?: string | null,
 *   dataDate: string,
 * }} input
 */
export function evaluateFixedClosingCoverage({
  holdings = [],
  closePrices = null,
  chips = null,
  chipsDate = null,
  dataDate = '',
}) {
  const normalizedDataDate = normalizeTradingDayKey(dataDate)
  const normalizedChipsDate = normalizeTradingDayKey(chipsDate)
  const chipsMatchedDataDate = Boolean(
    normalizedDataDate && normalizedChipsDate && normalizedChipsDate === normalizedDataDate
  )
  const closeMap =
    closePrices && typeof closePrices === 'object' && !Array.isArray(closePrices) ? closePrices : {}
  const chipsMap =
    chipsMatchedDataDate && chips && typeof chips === 'object' && !Array.isArray(chips) ? chips : {}

  /** @type {Set<string>} */
  const eligibleCodes = new Set()
  /** @type {Set<string>} */
  const chipsEligibleCodes = new Set()
  for (const row of Array.isArray(holdings) ? holdings : []) {
    if (!isCloseEligibleHolding(row)) continue
    const code = String(row.code || '').trim()
    eligibleCodes.add(code)
    if (isChipsEligibleHolding(row)) {
      chipsEligibleCodes.add(code)
    }
  }

  let closeCoveredCount = 0
  for (const code of eligibleCodes) {
    const closeRow = closeMap[code]
    const closeVal = toNullableNumber(closeRow?.close ?? closeRow?.price)
    const rowAsOf = normalizeTradingDayKey(closeRow?.asOf)
    if (closeVal != null && closeVal > 0 && (!rowAsOf || rowAsOf === normalizedDataDate)) {
      closeCoveredCount += 1
    }
  }

  let chipsCoveredCount = 0
  for (const code of chipsEligibleCodes) {
    if (isUsableChipEntry(chipsMap[code])) {
      chipsCoveredCount += 1
    }
  }

  const eligibleCount = eligibleCodes.size
  const closeExpectedCount = eligibleCount
  const chipsExpectedCount = chipsEligibleCodes.size
  const hasAnyClose = closeExpectedCount === 0 || closeCoveredCount > 0
  const closeComplete = closeExpectedCount === 0 || closeCoveredCount === closeExpectedCount
  const chipsComplete =
    chipsExpectedCount === 0 || (chipsMatchedDataDate && chipsCoveredCount === chipsExpectedCount)

  return {
    eligibleCount,
    closeExpectedCount,
    chipsExpectedCount,
    closeCoveredCount,
    chipsCoveredCount,
    chipsMatchedDataDate,
    hasAnyClose,
    closeComplete,
    chipsComplete,
    isConfirmed: closeComplete && chipsComplete,
  }
}

const STAGE_RANK = Object.freeze({
  't1-confirmed': 3,
  't0-preliminary': 2,
  legacy: 1,
})

const STATUS_RANK = Object.freeze({
  succeeded: 3,
  partial: 2,
  pending: 1,
  running: 1,
  failed: 0,
})

/**
 * @param {unknown} report
 * @returns {boolean}
 */
export function isFixedFormatDailyReport(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) return false
  const rec = /** @type {Record<string, unknown>} */ (report)
  return rec.reportFormat === FIXED_DAILY_REPORT_FORMAT
}

/**
 * @param {unknown} report
 * @returns {string}
 */
export function getFixedDailyReportDataDate(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) return ''
  const rec = /** @type {Record<string, any>} */ (report)
  return (
    normalizeTradingDayKey(rec.fixedMarketNote?.dataDate) ||
    normalizeTradingDayKey(rec.finmindConfirmation?.expectedMarketDate) ||
    normalizeTradingDayKey(rec.marketDate) ||
    normalizeTradingDayKey(rec.displayDate) ||
    normalizeTradingDayKey(rec.date) ||
    ''
  )
}

/**
 * @param {string} isoDate
 * @returns {string}
 */
function toSlashDate(isoDate) {
  const key = normalizeTradingDayKey(isoDate)
  return key ? key.replace(/-/g, '/') : ''
}

/**
 * @param {Record<string, any> | null | undefined} closePrices
 * @param {string} effectiveCloseDate
 * @returns {{ marketDate: string, prices: Record<string, any> }}
 */
function buildClosingPriceCache(closePrices, effectiveCloseDate) {
  /** @type {Record<string, any>} */
  const prices = {}
  if (!closePrices || typeof closePrices !== 'object' || Array.isArray(closePrices)) {
    return { marketDate: effectiveCloseDate, prices }
  }
  for (const [rawCode, rawRow] of Object.entries(closePrices)) {
    const code = String(rawCode || '').trim()
    if (!code || !rawRow || typeof rawRow !== 'object') continue
    const row = /** @type {Record<string, unknown>} */ (rawRow)
    const close = toNullableNumber(row.close ?? row.price)
    if (close == null || close <= 0) continue
    const rawPrev = toNullableNumber(row.previousClose ?? row.yesterday)
    const previousClose = rawPrev != null && rawPrev > 0 ? rawPrev : null
    const rawChange = previousClose != null ? close - previousClose : toNullableNumber(row.change)
    const changePct =
      previousClose != null && previousClose > 0 && rawChange != null
        ? (rawChange / previousClose) * 100
        : toNullableNumber(row.changePct)
    const asOf = normalizeTradingDayKey(row.asOf) || effectiveCloseDate
    prices[code] = {
      price: close,
      yesterday: previousClose,
      change: rawChange,
      changePct,
      asOf,
    }
  }
  return { marketDate: effectiveCloseDate, prices }
}

/**
 * Build honest `changes` rows matching `dayValuation.js` with zero AI verdicts or action labels.
 * @param {Array<Record<string, any>>} holdings
 * @param {Record<string, any> | null | undefined} closePrices
 * @param {string} closeDate
 */
export function buildFixedClosingChanges(holdings, closePrices, closeDate) {
  const heldRows = (Array.isArray(holdings) ? holdings : []).filter((row) => {
    if (!row || typeof row !== 'object') return false
    const qty = parseFormattedNumber(row.qty)
    return qty != null && qty > 0 && !isCashHolding(row)
  })
  const priceCache = buildClosingPriceCache(closePrices, closeDate)
  const taggedRows = tagDayQuotes(heldRows, priceCache)
  const valuation = summarizeDayValuation(taggedRows)

  const changes = taggedRows.map((row) => {
    const code = String(row.code || '').trim()
    const name = String(row.name || code).trim()
    const qty = parseFormattedNumber(row.qty) ?? 0
    const quote = row.dayQuote
    const current = quote?.current === true
    const close = current ? toNullableNumber(quote.price) : null
    const change = current ? toNullableNumber(quote.change) : null
    const previousClose = close != null && change != null ? close - change : null
    const changePct =
      previousClose != null && previousClose > 0 && change != null
        ? (change / previousClose) * 100
        : null
    const rawTodayPnl = change != null ? calculateHoldingDayPnl(change, qty) : null
    const roundedTodayPnl = rawTodayPnl == null ? null : Math.round(rawTodayPnl)
    const todayPnl = roundedTodayPnl === 0 ? 0 : roundedTodayPnl
    return {
      code,
      name,
      qty,
      price: close,
      close,
      yesterday: previousClose,
      previousClose,
      change,
      changePct,
      pnl: todayPnl,
      todayPnl,
      asOf: current ? normalizeTradingDayKey(quote.day) || closeDate : null,
    }
  })

  const pricedTodayPnlCount = changes.filter((item) => item.todayPnl != null).length
  const missingTodayPnlCount = changes.length - pricedTodayPnlCount

  return {
    changes,
    valuation,
    totalTodayPnl: valuation.today.todayTotalPnl,
    pricedTodayPnlCount,
    missingTodayPnlCount,
  }
}

/**
 * Compute a deterministic fingerprint of the report content (excluding run clock fields).
 * @param {Record<string, any> | null | undefined} report
 * @returns {string}
 */
export function buildFixedClosingContentFingerprint(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) return ''
  const canonical = JSON.stringify({
    reportFormat: FIXED_DAILY_REPORT_FORMAT,
    dataDate: getFixedDailyReportDataDate(report),
    analysisStage: String(report.analysisStage || ''),
    analysisStatus: String(report.analysisStatus || ''),
    totalTodayPnl: toNullableNumber(report.totalTodayPnl),
    pricedTodayPnlCount: toNullableNumber(report.pricedTodayPnlCount),
    missingTodayPnlCount: toNullableNumber(report.missingTodayPnlCount),
    holdingsSource: String(report.holdingsSource || ''),
    chipsDate: normalizeTradingDayKey(report.dataCoverage?.chipsDate) || null,
    closeCoveredCount: toNullableNumber(report.dataCoverage?.closeCoveredCount),
    closeExpectedCount: toNullableNumber(report.dataCoverage?.closeExpectedCount),
    chipsCoveredCount: toNullableNumber(report.dataCoverage?.chipsCoveredCount),
    chipsExpectedCount: toNullableNumber(report.dataCoverage?.chipsExpectedCount),
    hasPreviousChips: report.dataCoverage?.hasPreviousChips === true,
    hasValuations: report.dataCoverage?.hasValuations === true,
    hasNews: report.dataCoverage?.hasNews === true,
    eventsStatus: String(report.dataCoverage?.eventsStatus || ''),
    blocks: Array.isArray(report.fixedMarketNote?.blocks) ? report.fixedMarketNote.blocks : [],
  })
  // FNV-1a 32-bit hash — pure JS, no node:crypto import so browser + server share it.
  let hash = 0x811c9dc5
  for (let i = 0; i < canonical.length; i += 1) {
    hash ^= canonical.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, '0')}`
}

/**
 * Build a numeric completeness score for comparing two fixed closing reports of the same day.
 * @param {Record<string, any> | null | undefined} report
 * @returns {number}
 */
export function scoreFixedClosingCompleteness(report) {
  if (!isFixedFormatDailyReport(report)) return -1
  const rec = /** @type {Record<string, any>} */ (report)
  const cov = rec.dataCoverage && typeof rec.dataCoverage === 'object' ? rec.dataCoverage : {}
  const dataDate = getFixedDailyReportDataDate(rec)
  const chipsDate = normalizeTradingDayKey(cov.chipsDate)
  let score = 0
  if (isFixedMarketNote(rec.fixedMarketNote)) score += 100
  const quoted = toNullableNumber(cov.quotedCount ?? rec.pricedTodayPnlCount) ?? 0
  if (quoted > 0) score += 20
  const closeCovered = toNullableNumber(cov.closeCoveredCount ?? quoted) ?? 0
  const chipsCovered = toNullableNumber(cov.chipsCoveredCount) ?? 0
  score += Math.min(20, Math.max(0, closeCovered))
  score += Math.min(20, Math.max(0, chipsCovered))
  if (cov.hasChips === true) score += 8
  if (chipsDate && dataDate && chipsDate === dataDate) score += 8
  if (cov.hasPreviousChips === true) score += 4
  if (cov.hasValuations === true) score += 4
  if (cov.hasNews === true) score += 2
  if (cov.eventsStatus === 'ok') score += 2
  return score
}

/**
 * Compare a candidate fixed closing report against an existing same-day report.
 * Returns:
 * - `'upgraded'`: candidate is strictly better (or no existing report)
 * - `'same'`: identical deterministic content fingerprint
 * - `'regressed'`: existing report is better; caller must keep existing
 * - `'tie'`: different content with equal rank and completeness score
 *
 * @param {Record<string, any> | null | undefined} existing
 * @param {Record<string, any> | null | undefined} candidate
 * @returns {'upgraded' | 'same' | 'regressed' | 'tie'}
 */
export function compareFixedClosingReports(existing, candidate) {
  if (!existing || typeof existing !== 'object') return 'upgraded'
  if (!isFixedFormatDailyReport(existing)) {
    // Do not downgrade an existing non-fixed (AI) report that has usable content.
    const hasAiInsight =
      typeof existing.aiInsight === 'string' && existing.aiInsight.trim().length > 0
    if (hasAiInsight && existing.analysisStatus !== 'failed' && !existing.aiError) {
      return 'regressed'
    }
    return 'upgraded'
  }
  if (!isFixedFormatDailyReport(candidate)) return 'regressed'

  const existingFp =
    String(existing.fixedContentFingerprint || '').trim() ||
    buildFixedClosingContentFingerprint(existing)
  const candidateFp =
    String(candidate.fixedContentFingerprint || '').trim() ||
    buildFixedClosingContentFingerprint(candidate)
  if (existingFp && candidateFp && existingFp === candidateFp) return 'same'

  const existingStage = STAGE_RANK[String(existing.analysisStage || '')] ?? 0
  const candidateStage = STAGE_RANK[String(candidate.analysisStage || '')] ?? 0
  if (candidateStage !== existingStage) {
    return candidateStage > existingStage ? 'upgraded' : 'regressed'
  }

  const existingStatus = STATUS_RANK[String(existing.analysisStatus || '')] ?? 0
  const candidateStatus = STATUS_RANK[String(candidate.analysisStatus || '')] ?? 0
  if (candidateStatus !== existingStatus) {
    return candidateStatus > existingStatus ? 'upgraded' : 'regressed'
  }

  const existingScore = scoreFixedClosingCompleteness(existing)
  const candidateScore = scoreFixedClosingCompleteness(candidate)
  if (candidateScore !== existingScore) {
    return candidateScore > existingScore ? 'upgraded' : 'regressed'
  }

  const existingQuoted =
    toNullableNumber(existing.dataCoverage?.quotedCount ?? existing.pricedTodayPnlCount) ?? 0
  const candidateQuoted =
    toNullableNumber(candidate.dataCoverage?.quotedCount ?? candidate.pricedTodayPnlCount) ?? 0
  if (candidateQuoted !== existingQuoted) {
    return candidateQuoted > existingQuoted ? 'upgraded' : 'regressed'
  }

  return 'tie'
}

/**
 * Build a complete fixed-format closing analysis record ready for `analysis-history`.
 *
 * @param {{
 *   dataDate: string,
 *   targetDate?: string | null,
 *   expectedDataDate?: string | null,
 *   closeDate?: string | null,
 *   complianceMode?: 'retail' | 'insider',
 *   holdings?: Array<Record<string, any>>,
 *   holdingsSource?: string,
 *   holdingsLastChangedDate?: string | null,
 *   holdingsLastChangedExact?: boolean,
 *   closePrices?: Record<string, any> | null,
 *   chips?: Record<string, any> | null,
 *   chipsDate?: string | null,
 *   previousChips?: Record<string, any> | null,
 *   previousChipsDate?: string | null,
 *   valuations?: Record<string, any> | null,
 *   newsItems?: Array<Record<string, any>> | null,
 *   newsCollectedDate?: string | null,
 *   newsCollectedAt?: string | null,
 *   events?: Array<Record<string, any>> | null,
 *   sameDayCorporateActions?: Array<Record<string, any>> | null,
 *   eventsGeneratedDate?: string | null,
 *   eventsStatus?: 'ok' | 'empty' | 'unavailable',
 *   eventsCoverage?: { failedSources?: string[], officialMissing?: boolean, conferencesChecked?: boolean } | null,
 *   extraMissingNotes?: string[],
 *   analysisStage?: 't0-preliminary' | 't1-confirmed',
 *   analysisStatus?: 'succeeded' | 'partial',
 *   id?: number,
 *   time?: string,
 *   generatedAt?: string,
 *   triggerSource?: string,
 *   rerunReason?: string | null,
 *   analysisVersion?: number,
 * }} input
 */
export function buildFixedClosingReport(input) {
  const dataDate = normalizeTradingDayKey(input?.dataDate) || ''
  const targetDate = normalizeTradingDayKey(input?.targetDate) || dataDate
  const expectedDataDate = normalizeTradingDayKey(input?.expectedDataDate) || dataDate
  const closeDate = normalizeTradingDayKey(input?.closeDate) || dataDate
  const complianceMode = input?.complianceMode === 'insider' ? 'insider' : 'retail'
  const holdings = Array.isArray(input?.holdings) ? input.holdings : []
  const closePrices = input?.closePrices || null
  const chipsDate = normalizeTradingDayKey(input?.chipsDate) || null
  const previousChipsDate = normalizeTradingDayKey(input?.previousChipsDate) || null
  const hasChips = Boolean(
    input?.chips &&
    typeof input.chips === 'object' &&
    !Array.isArray(input.chips) &&
    Object.keys(input.chips).length > 0
  )
  const coverage = evaluateFixedClosingCoverage({
    holdings,
    closePrices,
    chips: input?.chips ?? null,
    chipsDate,
    dataDate,
  })
  const hasPreviousChips = Boolean(
    input?.previousChips &&
    typeof input.previousChips === 'object' &&
    !Array.isArray(input.previousChips) &&
    Object.keys(input.previousChips).length > 0
  )
  const hasValuations = Boolean(
    input?.valuations &&
    typeof input.valuations === 'object' &&
    !Array.isArray(input.valuations) &&
    Object.keys(input.valuations).length > 0
  )
  const hasNews = Array.isArray(input?.newsItems) && input.newsItems.length > 0
  const eventsStatus =
    input?.eventsStatus ||
    (Array.isArray(input?.events) && input.events.length > 0 ? 'ok' : 'empty')
  const holdingsSource = String(input?.holdingsSource || '').trim() || 'unknown'

  const newsCollectedDate = normalizeTradingDayKey(input?.newsCollectedDate) || null
  const eventsGeneratedDate = normalizeTradingDayKey(input?.eventsGeneratedDate) || null
  const extraMissingNotes = [
    ...(Array.isArray(input?.extraMissingNotes) ? input.extraMissingNotes : []),
  ]
  /** @type {any} */
  const noteInput = {
    kind: 'closing',
    dataDate,
    targetDate,
    expectedDataDate,
    closeDate,
    complianceMode,
    holdings,
    holdingsLastChangedDate: input?.holdingsLastChangedDate ?? null,
    holdingsLastChangedExact: input?.holdingsLastChangedExact,
    closePrices,
    chips: input?.chips ?? null,
    chipsDate,
    previousChips: input?.previousChips ?? null,
    previousChipsDate,
    valuations: input?.valuations ?? null,
    newsItems: input?.newsItems ?? null,
    events: input?.events ?? null,
    sameDayCorporateActions: Array.isArray(input?.sameDayCorporateActions)
      ? input.sameDayCorporateActions
      : [],
    eventsStatus,
    extraMissingNotes,
  }
  if (input && 'newsCollectedDate' in input && input.newsCollectedDate !== undefined) {
    noteInput.newsCollectedDate = newsCollectedDate
  }
  if (input && 'newsCollectedAt' in input && input.newsCollectedAt !== undefined) {
    noteInput.newsCollectedAt = input.newsCollectedAt
  }
  if (input && 'eventsGeneratedDate' in input && input.eventsGeneratedDate !== undefined) {
    noteInput.eventsGeneratedDate = eventsGeneratedDate
  }
  const eventsCoverage =
    input?.eventsCoverage &&
    typeof input.eventsCoverage === 'object' &&
    !Array.isArray(input.eventsCoverage)
      ? input.eventsCoverage
      : null
  if (eventsCoverage) {
    noteInput.eventsCoverage = eventsCoverage
  }
  const fixedMarketNote = buildFixedMarketNote(noteInput)
  const { headline, summary } = summarizeFixedMarketNote(fixedMarketNote)
  const plainText = renderFixedMarketNotePlainText(fixedMarketNote)
  const { changes, valuation, totalTodayPnl, pricedTodayPnlCount, missingTodayPnlCount } =
    buildFixedClosingChanges(holdings, closePrices, closeDate)

  const analysisStage =
    input?.analysisStage === 't1-confirmed' || (!input?.analysisStage && coverage.isConfirmed)
      ? 't1-confirmed'
      : 't0-preliminary'
  const isConfirmed = analysisStage === 't1-confirmed'
  const analysisStatus =
    input?.analysisStatus === 'partial' || input?.analysisStatus === 'succeeded'
      ? input.analysisStatus
      : isConfirmed
        ? 'succeeded'
        : 'partial'
  const slashDate = toSlashDate(dataDate)
  const generatedAt = String(input?.generatedAt || '').trim() || `${dataDate}T22:35:00+08:00`
  const time = String(input?.time || '').trim() || '22:35'
  const id = toNullableNumber(input?.id) ?? (Date.parse(generatedAt) || 0)

  const reportBase = {
    id,
    date: slashDate,
    marketDate: dataDate,
    displayDate: slashDate,
    time,
    generatedAt,
    reportFormat: FIXED_DAILY_REPORT_FORMAT,
    fixedMarketNote,
    headline,
    summary,
    plainText,
    totalTodayPnl,
    pricedTodayPnlCount,
    missingTodayPnlCount,
    changes,
    anomalies: [],
    eventCorrelations: [],
    needsReview: [],
    aiInsight: '',
    aiError: null,
    eventAssessments: [],
    blindPredictions: [],
    predictionScores: null,
    hitRate: null,
    confidence: null,
    brainAudit: null,
    injectedKnowledgeIds: [],
    injectedKnowledgeItems: [],
    crossPortfolioEvents: [],
    finmindDataCount: 0,
    analysisStage,
    analysisStageLabel: isConfirmed ? '固定格式確認版' : '固定格式收盤版',
    analysisStatus,
    dataStage: analysisStage,
    retryCount: 0,
    lastRetryAt: null,
    retryable: false,
    analysisVersion: Math.max(1, toNullableNumber(input?.analysisVersion) ?? 1),
    rerunReason: input?.rerunReason ? String(input.rerunReason).trim() : null,
    finmindConfirmation: {
      expectedMarketDate: dataDate,
      status: isConfirmed ? 'confirmed' : 'preliminary',
      coreConfirmed: isConfirmed,
      fullConfirmed: isConfirmed,
      pendingCodes: [],
      shareholdingPendingCodes: [],
      source: 'fixed-format',
      chipsDate,
      chipsMatchedDataDate: coverage.chipsMatchedDataDate,
      closeCoveredCount: coverage.closeCoveredCount,
      closeExpectedCount: coverage.closeExpectedCount,
      chipsCoveredCount: coverage.chipsCoveredCount,
      chipsExpectedCount: coverage.chipsExpectedCount,
    },
    ritualMode: {
      mode: 'post-close',
      label: '固定格式收盤分析',
      triggerSource: String(input?.triggerSource || '').trim() || 'cron',
    },
    tomorrowActionCard: null,
    stockBreakdownRows: [],
    stockSignalMeta: null,
    accuracyDebriefAudit: null,
    holdingsSource,
    dataCoverage: {
      quotedCount: valuation.quotedCount,
      quotableCount: valuation.quotableCount,
      closeCoveredCount: coverage.closeCoveredCount,
      closeExpectedCount: coverage.closeExpectedCount,
      hasChips,
      chipsDate,
      chipsCoveredCount: coverage.chipsCoveredCount,
      chipsExpectedCount: coverage.chipsExpectedCount,
      hasPreviousChips,
      previousChipsDate,
      hasValuations,
      hasNews,
      newsCollectedDate,
      eventsStatus,
      eventsGeneratedDate,
      eventsCoverage,
    },
  }

  return {
    ...reportBase,
    fixedContentFingerprint: buildFixedClosingContentFingerprint(reportBase),
  }
}
