import { dedupeTargetObservations } from './targetReportMerge.js'
import { summarizeQualifiedTargetsForPrompt } from './targetConsensus.js'
import { computeTargetConsensus } from './targetConsensus.js'
import { HISTORY_ENTRY_LIMIT } from '../constants.js'
import { MAX_AUTO_RETRY_COUNT, clampRetryCount } from './analysisRetry.js'
import { inferAnalysisStatus, normalizeAnalysisStatus } from './analysisStatus.js'
import { normalizeBrainAuditBuckets } from './brainRuntime.js'
import {
  compareSameDayReportRecency,
  inferRowKind,
  isNewerVersionOfSameReport,
  normalizeReportIdKey,
  parseAnalysisVersion,
  parseReportSavedTimeMs,
} from './dailyReportContract.js'
import { FIXED_DAILY_REPORT_FORMAT, isFixedFormatDailyReport } from './fixedClosingReport.js'
import { parseFlexibleDate } from './datetime.js'
import { parseNonNegativeCount, toNullableNumber } from './numericUtils.js'
import {
  STOCK_SIGNAL_CONVICTION_GATE_STATUS,
  STOCK_SIGNAL_PARSER_VERSION,
  STOCK_SIGNAL_SCHEMA_VERSION,
  buildLegacyStockSignalRow,
  normalizeStockSignalRow,
  resolveStockSignalFallbackCopy,
} from './stockSignalContract.js'

function toSlashDate(date = new Date()) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}/${month}/${day}`
}

function isValidReportCalendarDate(year, month, day) {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < 1 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return false
  }

  const probe = new Date(Date.UTC(year, month - 1, day))
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  )
}

export function normalizeReportDateKey(value = '') {
  const normalized = String(value || '')
    .trim()
    .replace(/-/g, '/')
  const match = normalized.match(/^(\d{3,4})\/(\d{1,2})\/(\d{1,2})(?=$|[T\s])/)
  if (!match) return ''

  const inputYear = Number(match[1])
  const year =
    match[1].length === 3 && inputYear >= 1 && inputYear <= 300 ? inputYear + 1911 : inputYear
  const month = Number(match[2])
  const day = Number(match[3])
  if (
    (match[1].length === 3 && (inputYear < 1 || inputYear > 300)) ||
    !isValidReportCalendarDate(year, month, day)
  ) {
    return ''
  }
  return `${String(year).padStart(4, '0')}/${String(month).padStart(2, '0')}/${String(day).padStart(2, '0')}`
}

function normalizeRitualMode(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return {
    ...value,
    mode: String(value.mode || '').trim() || 'post-close',
    label: String(value.label || '').trim() || '收盤後儀式模式',
    triggerSource: String(value.triggerSource || '').trim() || 'manual',
  }
}

function withStockSignalRowKind(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return row
  const explicitRowKind = typeof row.rowKind === 'string' ? row.rowKind.trim() : ''
  return {
    ...row,
    rowKind: explicitRowKind || inferRowKind(row),
  }
}

function normalizeTomorrowActionCard(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return {
    ...value,
    title: String(value.title || '').trim() || '明日動作卡',
    summary: String(value.summary || '').trim(),
    immediateActions: Array.isArray(value.immediateActions)
      ? value.immediateActions
          .map((item) => String(item || '').trim())
          .filter(Boolean)
          .slice(0, 3)
      : [],
    watchlist: Array.isArray(value.watchlist)
      ? value.watchlist
          .map((item) => String(item || '').trim())
          .filter(Boolean)
          .slice(0, 3)
      : [],
    notes: Array.isArray(value.notes)
      ? value.notes
          .map((item) => String(item || '').trim())
          .filter(Boolean)
          .slice(0, 2)
      : [],
    sourceSection: String(value.sourceSection || '').trim(),
  }
}

function trimReportText(value = '', limit = Infinity) {
  const text = String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return ''
  if (!Number.isFinite(limit) || limit <= 0 || text.length <= limit) return text
  return `${text.slice(0, Math.max(0, limit - 1)).trimEnd()}…`
}

function normalizeInjectedKnowledgeItems(value) {
  const seen = new Set()
  return (Array.isArray(value) ? value : [])
    .map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null
      const id = trimReportText(item.id)
      const title = trimReportText(item.title)
      if (!id || !title || seen.has(id)) return null
      seen.add(id)
      return {
        id,
        title,
        body: trimReportText(item.body, 700),
        sourceTag: trimReportText(item.sourceTag || item.source || '知識庫', 40) || '知識庫',
      }
    })
    .filter(Boolean)
}

function normalizeCrossPortfolioEvents(value) {
  return (Array.isArray(value) ? value : [])
    .map((event) => {
      if (!event || typeof event !== 'object' || Array.isArray(event)) return null
      const eventId = trimReportText(event.eventId || event.id || event.dedupKey)
      const eventLabel = trimReportText(event.eventLabel || event.label || event.title, 120)
      const dedupKey = trimReportText(event.dedupKey || eventId)
      const portfolios = (Array.isArray(event.portfolios) ? event.portfolios : [])
        .map((portfolio) => {
          const id = trimReportText(portfolio?.id || portfolio?.key || portfolio?.portfolioId)
          const name = trimReportText(portfolio?.name || portfolio?.label || id, 40)
          if (!id) return null
          return {
            id,
            name: name || id,
            sharedStockCodes: Array.from(
              new Set(
                (Array.isArray(portfolio?.sharedStockCodes) ? portfolio.sharedStockCodes : [])
                  .map((code) => trimReportText(code, 12).toUpperCase())
                  .filter(Boolean)
              )
            ),
          }
        })
        .filter(Boolean)
      if (!eventId || !eventLabel || portfolios.length === 0) return null
      return {
        eventId,
        eventLabel,
        portfolios,
        dedupKey: dedupKey || eventId,
      }
    })
    .filter(Boolean)
}

/**
 * Sprint 5 Phase 2 C1 R2 (Codex review P3 #5) — schema-lock the
 * `accuracyDebriefAudit` field on report rehydration so a future consumer
 * (UI / print / audit pipeline) gets a predictable shape:
 *   { provided: boolean, complied: boolean | null, citedDates: string[], citedTitles: string[] }
 *
 * Returns `null` when input is null/undefined/not-an-object — preserves
 * the "absent" state for legacy reports that pre-date this field.
 *
 * Sprint 5 Phase 2 C1 R4 (Codex + Qwen P2) — enforce tri-state invariant:
 *  - `provided === false` → `complied: null`, citation arrays empty
 *    (impossible to have evidence of citation if debrief wasn't provided)
 *  - cited array entries must be primitive strings/numbers; objects get
 *    dropped rather than coerced to "[object Object]"
 *  - `citedDates` entries must match `YYYY-MM-DD` after canonicalization;
 *    others get dropped (only the runtime audit produces this shape, so
 *    a malformed persisted record is treated as corrupt rather than
 *    rendered as a phony citation)
 *
 * @param {unknown} value
 * @returns {{ provided: boolean, complied: boolean | null, citedDates: string[], citedTitles: string[] } | null}
 */
function normalizeAccuracyDebriefAudit(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const rec = /** @type {Record<string, unknown>} */ (value)
  const provided = rec.provided === true
  if (!provided) {
    return { provided: false, complied: null, citedDates: [], citedTitles: [] }
  }
  const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
  const citedDates = Array.isArray(rec.citedDates)
    ? rec.citedDates
        .filter((d) => typeof d === 'string' || typeof d === 'number')
        .map((d) => String(d).trim())
        .filter((d) => ISO_DATE.test(d))
    : []
  const citedTitles = Array.isArray(rec.citedTitles)
    ? rec.citedTitles
        .filter((t) => typeof t === 'string' || typeof t === 'number')
        .map((t) => String(t).trim())
        .filter(Boolean)
    : []
  const complied = rec.complied === true ? true : rec.complied === false ? false : null
  return { provided: true, complied, citedDates, citedTitles }
}

function normalizeStockSignalMeta(value, fallback = {}) {
  const record = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const has = (key) => Object.prototype.hasOwnProperty.call(record, key)
  const nullableCount = (key) => parseNonNegativeCount(has(key) ? record[key] : fallback[key])
  const optionalCount = (key) => parseNonNegativeCount(has(key) ? record[key] : fallback[key])
  const meta = {
    schemaVersion: Number(record.schemaVersion) || STOCK_SIGNAL_SCHEMA_VERSION,
    parserVersion: Number(record.parserVersion) || STOCK_SIGNAL_PARSER_VERSION,
    contractEnabled: Boolean(record.contractEnabled ?? fallback.contractEnabled),
    targetCount: nullableCount('targetCount'),
    parsedCount: nullableCount('parsedCount'),
    validCount: nullableCount('validCount'),
    missingCount: nullableCount('missingCount'),
    invalidCount: nullableCount('invalidCount'),
    extraCount: nullableCount('extraCount'),
    source: String(record.source || fallback.source || '').trim() || 'unknown',
    status: String(record.status || fallback.status || '').trim(),
    parseError: record.parseError ? String(record.parseError).slice(0, 160) : null,
    parseRepairApplied: Boolean(record.parseRepairApplied ?? fallback.parseRepairApplied),
  }
  const failedCodes = Array.isArray(record.failedCodes)
    ? record.failedCodes.map((code) => String(code || '').trim()).filter(Boolean)
    : Array.isArray(fallback.failedCodes)
      ? fallback.failedCodes.map((code) => String(code || '').trim()).filter(Boolean)
      : []
  if (failedCodes.length > 0) meta.failedCodes = failedCodes
  const rejectedCount = optionalCount('rejectedCount')
  if (rejectedCount != null) meta.rejectedCount = rejectedCount
  const failureReason = String(record.failureReason || fallback.failureReason || '')
    .trim()
    .slice(0, 120)
  if (failureReason) meta.failureReason = failureReason
  // Sprint 4 §1 R2 (Codex review) — preserve conviction-tier gate
  // surfaces through report rehydration so the「🔴 最多 N 條」 status
  // survives history reload + cross-tab transfer.
  // Sprint 5 Phase 0 R1 (Qwen Phase 0 review fix 2) — emit conviction
  // ATOMICALLY: count + limit + status either all three present and
  // valid, or none. Status-only or count-only meta lets a downstream UI
  // render measured-ok when the gate never actually ran (violates A3).
  // Use hasOwnProperty so explicit `null` in record cannot be silently
  // overridden by a non-null fallback (would resurrect stale measured
  // values for an explicitly-cleared report).
  const rawHigh = has('convictionHighCount')
    ? record.convictionHighCount
    : fallback.convictionHighCount
  const rawLimit = has('convictionGateLimit')
    ? record.convictionGateLimit
    : fallback.convictionGateLimit
  const rawStatus = has('convictionGateStatus')
    ? record.convictionGateStatus
    : fallback.convictionGateStatus
  const high = toNullableNumber(rawHigh)
  const limit = toNullableNumber(rawLimit)
  const status = typeof rawStatus === 'string' ? rawStatus.trim() : ''
  if (
    high != null &&
    Number.isFinite(high) &&
    limit != null &&
    Number.isFinite(limit) &&
    (status === STOCK_SIGNAL_CONVICTION_GATE_STATUS.OK ||
      status === STOCK_SIGNAL_CONVICTION_GATE_STATUS.TOO_MANY_HIGH)
  ) {
    meta.convictionHighCount = high
    meta.convictionGateLimit = limit
    meta.convictionGateStatus = status
  }
  return meta
}

export function upgradeDailyReportStockSignals(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) return report
  if (isFixedFormatDailyReport(report)) return report

  const changes = Array.isArray(report.changes) ? report.changes : []
  const existingRows = Array.isArray(report.stockBreakdownRows) ? report.stockBreakdownRows : null
  const schemaVersion = Number(report.stockSignalMeta?.schemaVersion) || STOCK_SIGNAL_SCHEMA_VERSION

  if (existingRows) {
    const rows =
      schemaVersion > STOCK_SIGNAL_SCHEMA_VERSION
        ? existingRows.map((row) => withStockSignalRowKind(row))
        : existingRows.map((row) => withStockSignalRowKind(normalizeStockSignalRow(row) || row))
    return {
      ...report,
      stockBreakdownRows: rows,
      stockSignalMeta: normalizeStockSignalMeta(report.stockSignalMeta, {
        contractEnabled: Boolean(report.stockSignalMeta?.contractEnabled),
        targetCount: rows.length,
        source: report.stockSignalMeta?.source || 'explicit-rows',
      }),
    }
  }

  if (changes.length > 0) {
    const fallback = resolveStockSignalFallbackCopy({
      analysisStatus: report.analysisStatus ?? null,
      aiError: report.aiError ?? null,
      stockSignalMeta: report.stockSignalMeta ?? null,
      hasInsight: typeof report.aiInsight === 'string' ? report.aiInsight.trim().length > 0 : false,
    })
    const rows = changes.map((change) => {
      const row = buildLegacyStockSignalRow(change, fallback.verdict)
      return {
        ...(row.signal ? row : { ...row, fallbackReason: fallback.reason }),
        rowKind: 'legacy',
      }
    })
    return {
      ...report,
      stockBreakdownRows: rows,
      stockSignalMeta: normalizeStockSignalMeta(report.stockSignalMeta, {
        contractEnabled: false,
        targetCount: rows.length,
        missingCount: rows.length,
        source: 'legacy-upgrade',
      }),
    }
  }

  return {
    ...report,
    stockBreakdownRows: [],
    stockSignalMeta: normalizeStockSignalMeta(report.stockSignalMeta, {
      contractEnabled: false,
      targetCount: 0,
      source: report.stockSignalMeta?.source || 'legacy-upgrade',
    }),
  }
}

export function normalizeDailyReportEntry(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const analysisStage = ['t0-preliminary', 't1-confirmed', 'legacy'].includes(value.analysisStage)
    ? value.analysisStage
    : 'legacy'
  if (isFixedFormatDailyReport(value)) {
    const resolvedAnalysisStatus = normalizeAnalysisStatus(value.analysisStatus, 'succeeded')
    return {
      ...value,
      reportFormat: FIXED_DAILY_REPORT_FORMAT,
      aiInsight: typeof value.aiInsight === 'string' ? value.aiInsight : '',
      aiError: value.aiError ?? null,
      eventAssessments: Array.isArray(value.eventAssessments) ? value.eventAssessments : [],
      blindPredictions: Array.isArray(value.blindPredictions) ? value.blindPredictions : [],
      predictionScores: null,
      hitRate: null,
      confidence: null,
      brainAudit: value.brainAudit ?? null,
      injectedKnowledgeIds: Array.isArray(value.injectedKnowledgeIds)
        ? Array.from(new Set(value.injectedKnowledgeIds.filter(Boolean)))
        : [],
      injectedKnowledgeItems: normalizeInjectedKnowledgeItems(value.injectedKnowledgeItems),
      crossPortfolioEvents: normalizeCrossPortfolioEvents(value.crossPortfolioEvents),
      finmindDataCount: parseNonNegativeCount(value.finmindDataCount),
      analysisStage,
      analysisStageLabel:
        String(value.analysisStageLabel || '').trim() ||
        (analysisStage === 't1-confirmed' ? '固定格式確認版' : '固定格式收盤版'),
      analysisStatus: resolvedAnalysisStatus,
      dataStage: ['t0-preliminary', 't1-confirmed'].includes(value.dataStage)
        ? value.dataStage
        : analysisStage,
      retryCount: clampRetryCount(value.retryCount),
      lastRetryAt: toNullableNumber(value.lastRetryAt),
      retryable: false,
      analysisVersion: parseAnalysisVersion(value.analysisVersion),
      rerunReason: String(value.rerunReason || '').trim() || null,
      finmindConfirmation:
        value.finmindConfirmation && typeof value.finmindConfirmation === 'object'
          ? value.finmindConfirmation
          : null,
      ritualMode: normalizeRitualMode(value.ritualMode),
      tomorrowActionCard: null,
      stockBreakdownRows: Array.isArray(value.stockBreakdownRows) ? value.stockBreakdownRows : [],
      stockSignalMeta: value.stockSignalMeta ?? null,
      accuracyDebriefAudit: null,
    }
  }
  const resolvedAnalysisStatus = normalizeAnalysisStatus(
    value.analysisStatus,
    inferAnalysisStatus({
      aiInsight: value.aiInsight,
      aiError: value.aiError,
      stockSignalMeta: value.stockSignalMeta,
    })
  )
  return upgradeDailyReportStockSignals({
    ...value,
    eventAssessments: Array.isArray(value.eventAssessments) ? value.eventAssessments : [],
    brainAudit: normalizeBrainAuditBuckets(value.brainAudit),
    injectedKnowledgeIds: Array.isArray(value.injectedKnowledgeIds)
      ? Array.from(new Set(value.injectedKnowledgeIds.filter(Boolean)))
      : [],
    injectedKnowledgeItems: normalizeInjectedKnowledgeItems(value.injectedKnowledgeItems),
    crossPortfolioEvents: normalizeCrossPortfolioEvents(value.crossPortfolioEvents),
    finmindDataCount: parseNonNegativeCount(value.finmindDataCount),
    analysisStage,
    analysisStageLabel:
      String(value.analysisStageLabel || '').trim() ||
      (analysisStage === 't1-confirmed'
        ? '資料確認版'
        : analysisStage === 't0-preliminary'
          ? '收盤快版'
          : '既有版本'),
    analysisStatus: resolvedAnalysisStatus,
    dataStage: ['t0-preliminary', 't1-confirmed'].includes(value.dataStage)
      ? value.dataStage
      : analysisStage,
    retryCount: clampRetryCount(value.retryCount),
    lastRetryAt: toNullableNumber(value.lastRetryAt),
    retryable:
      typeof value.retryable === 'boolean'
        ? value.retryable
        : resolvedAnalysisStatus === 'failed' &&
          clampRetryCount(value.retryCount) < MAX_AUTO_RETRY_COUNT,
    analysisVersion: parseAnalysisVersion(value.analysisVersion),
    rerunReason: String(value.rerunReason || '').trim() || null,
    finmindConfirmation:
      value.finmindConfirmation && typeof value.finmindConfirmation === 'object'
        ? value.finmindConfirmation
        : null,
    ritualMode: normalizeRitualMode(value.ritualMode),
    tomorrowActionCard: normalizeTomorrowActionCard(value.tomorrowActionCard),
    // Sprint 5 Phase 2 C1 R2 (Codex review P3 #5) — schema-lock the
    // accuracyDebriefAudit field so future UI / print consumers can
    // trust the shape. Returns null for legacy reports pre-dating the
    // field — preserves the "absent" state (per the same tri-state
    // contract pattern from Phase 0 A3).
    accuracyDebriefAudit: normalizeAccuracyDebriefAudit(value.accuracyDebriefAudit),
  })
}

function compareHistoryEntries(left, right) {
  const leftDate = normalizeReportDateKey(left?.date || left?.marketDate || left?.displayDate || '')
  const rightDate = normalizeReportDateKey(
    right?.date || right?.marketDate || right?.displayDate || ''
  )
  if (leftDate && rightDate && leftDate !== rightDate) {
    return rightDate.localeCompare(leftDate)
  }
  return compareSameDayReportRecency(left, right)
}

export function normalizeAnalysisHistoryEntries(entries) {
  if (!Array.isArray(entries)) return []
  const byKey = new Map()
  const newestById = new Map()
  const normalizedEntries = entries
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => normalizeDailyReportEntry(entry))
  normalizedEntries.forEach((entry) => {
    const id = normalizeReportIdKey(entry?.id)
    if (!id) return
    const kept = newestById.get(id)
    if (!kept || isNewerVersionOfSameReport(entry, kept)) newestById.set(id, entry)
  })
  normalizedEntries.forEach((normalizedEntry) => {
    const entryKey = normalizeReportIdKey(normalizedEntry?.id)
    if (entryKey && newestById.get(entryKey) !== normalizedEntry) return
    const date = String(
      normalizedEntry?.date || normalizedEntry?.marketDate || normalizedEntry?.displayDate || ''
    ).trim()
    const dateKey = normalizeReportDateKey(date) || date
    const stage = String(normalizedEntry?.analysisStage || 'legacy').trim() || 'legacy'
    const version = parseAnalysisVersion(normalizedEntry?.analysisVersion)
    const id = normalizeReportIdKey(normalizedEntry?.id)
    const savedTimeMs = parseReportSavedTimeMs(normalizedEntry)
    let key
    if (dateKey && version != null) {
      key = `date:${dateKey}:stage:${stage}:v${version}`
    } else if (dateKey) {
      const noVerSuffix = id
        ? `id:${id}`
        : savedTimeMs != null
          ? `ts:${savedTimeMs}`
          : [
              'sig',
              String(normalizedEntry?.time || '').trim(),
              String(normalizedEntry?.aiInsight || '').trim(),
              normalizedEntry?.finmindDataCount ?? 'null',
              normalizedEntry?.totalTodayPnl ?? 'null',
            ].join('|')
      key = `date:${dateKey}:stage:${stage}:no-ver:${noVerSuffix}`
    } else if (id) {
      key = `id:${id}`
    } else {
      key = [
        'fp',
        stage,
        version ?? 'no-ver',
        String(normalizedEntry?.generatedAt || normalizedEntry?.time || '').trim(),
      ].join('|')
    }
    const prev = byKey.get(key)
    if (!prev || compareSameDayReportRecency(normalizedEntry, prev) < 0) {
      byKey.set(key, normalizedEntry)
    }
  })
  return Array.from(byKey.values()).sort(compareHistoryEntries).slice(0, HISTORY_ENTRY_LIMIT)
}

export function findConfirmedSameDayReportForPreliminary(currentReport, analysisHistory = []) {
  const normalizedCurrent = normalizeDailyReportEntry(currentReport)
  if (!normalizedCurrent || normalizedCurrent.analysisStage !== 't0-preliminary') return null

  const currentDate = normalizeReportDateKey(
    normalizedCurrent.date || normalizedCurrent.marketDate || ''
  )
  if (!currentDate) return null

  return (
    (Array.isArray(analysisHistory) ? analysisHistory : [])
      .map((entry) => normalizeDailyReportEntry(entry))
      .filter((entry) => {
        if (!entry || entry.analysisStage !== 't1-confirmed') return false
        return normalizeReportDateKey(entry.date || entry.marketDate || '') === currentDate
      })
      .sort(compareSameDayReportRecency)[0] || null
  )
}

export function normalizeAnalystReportItem(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const id = String(value.id || '').trim()
  const title = String(value.title || '').trim()
  const url = String(value.url || '').trim()
  if (!id || !title) return null

  const target = toNullableNumber(value.target)
  const confidence = toNullableNumber(value.confidence)
  const aggregate =
    value.aggregate && typeof value.aggregate === 'object' && !Array.isArray(value.aggregate)
      ? {
          medianTarget: toNullableNumber(value.aggregate.medianTarget),
          meanTarget: toNullableNumber(value.aggregate.meanTarget),
          min: toNullableNumber(value.aggregate.min),
          max: toNullableNumber(value.aggregate.max),
          firmsCount: toNullableNumber(value.aggregate.firmsCount),
          numEst: toNullableNumber(value.aggregate.numEst),
          rateDate: String(value.aggregate.rateDate || '').trim() || null,
        }
      : null

  return {
    ...value,
    id,
    title,
    url,
    source: String(value.source || '').trim(),
    publishedAt: String(value.publishedAt || '').trim() || null,
    snippet: String(value.snippet || '').trim(),
    summary: String(value.summary || '').trim(),
    firm: String(value.firm || '').trim(),
    target: target != null && target > 0 ? target : null,
    stance: ['bullish', 'neutral', 'bearish', 'unknown'].includes(value.stance)
      ? value.stance
      : 'unknown',
    targetType: String(value.targetType || '').trim() || null,
    tags: Array.isArray(value.tags) ? value.tags.filter(Boolean).slice(0, 5) : [],
    confidence,
    extractedAt: String(value.extractedAt || '').trim() || null,
    hash: String(value.hash || id).trim(),
    aggregate,
  }
}

export function normalizeAnalystReportsStore(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value)
      .map(([code, entry]) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
        const items = Array.isArray(entry.items)
          ? entry.items.map(normalizeAnalystReportItem).filter(Boolean)
          : []
        const latestPublishedAt = String(entry.latestPublishedAt || '').trim() || null
        const latestTargetAt = String(entry.latestTargetAt || '').trim() || null
        return [
          code,
          {
            items,
            latestPublishedAt,
            latestTargetAt,
            lastCheckedAt: String(entry.lastCheckedAt || '').trim() || null,
          },
        ]
      })
      .filter(Boolean)
  )
}

export function normalizeReportRefreshMeta(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const normalized = {}
  for (const [code, entry] of Object.entries(value)) {
    if (code === '__daily') {
      normalized.__daily = {
        date: String(entry?.date || '').trim() || null,
        processedCodes: Array.isArray(entry?.processedCodes)
          ? entry.processedCodes.filter(Boolean)
          : [],
        // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
        runCount: Number(entry?.runCount) || 0,
        lastRunAt: String(entry?.lastRunAt || '').trim() || null,
      }
      continue
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    normalized[code] = {
      lastCheckedAt: String(entry.lastCheckedAt || '').trim() || null,
      lastChangedAt: String(entry.lastChangedAt || '').trim() || null,
      lastStatus: String(entry.lastStatus || '').trim() || 'idle',
      ...(entry.targetResult &&
      typeof entry.targetResult === 'object' &&
      !Array.isArray(entry.targetResult)
        ? { targetResult: { ...entry.targetResult } }
        : {}),
      lastMessage: String(entry.lastMessage || '').trim() || '',
      errorStatus:
        entry?.errorStatus === 'offline' || entry?.errorStatus === '5xx'
          ? entry.errorStatus
          : Number(entry?.errorStatus) || null,
      lastHashes: Array.isArray(entry.lastHashes)
        ? entry.lastHashes.filter(Boolean).slice(0, 20)
        : [],
      checkedDate: String(entry.checkedDate || '').trim() || null,
    }
  }
  return normalized
}

export function mergeAnalystReportItems(existingItems, nextItems) {
  const merged = [...(Array.isArray(existingItems) ? existingItems : [])]
  ;(Array.isArray(nextItems) ? nextItems : []).forEach((item) => {
    const normalized = normalizeAnalystReportItem(item)
    if (!normalized) return
    const idx = merged.findIndex(
      (existing) => existing.id === normalized.id || existing.hash === normalized.hash
    )
    if (idx >= 0) merged[idx] = { ...merged[idx], ...normalized }
    else merged.push(normalized)
  })
  return merged
    .sort((a, b) => {
      const aTime = parseFlexibleDate(a.publishedAt || a.extractedAt || 0)?.getTime() || 0
      const bTime = parseFlexibleDate(b.publishedAt || b.extractedAt || 0)?.getTime() || 0
      return bTime - aTime
    })
    .slice(0, 12)
}

export function formatAnalystReportSummary(items, limit = 2) {
  const rows = (Array.isArray(items) ? items : [])
    .map((item) => {
      const summary = item.summary || item.title
      const source = item.firm || item.source || '公開來源'
      const target = item.target
        ? ` 目標價參考（${summarizeQualifiedTargetsForPrompt({ code: item.code || item.provenance?.binding?.code || '', targets: [item] })}）`
        : ''
      return `${source}${target}：${summary}`
    })
    .filter(Boolean)
  return rows.length > 0 ? rows.slice(0, limit).join('；') : '無'
}

export function mergeTargetReports(existingReports, incomingReports) {
  return dedupeTargetObservations([
    ...(Array.isArray(existingReports) ? existingReports : []),
    ...(Array.isArray(incomingReports) ? incomingReports : []),
  ])
}

export function averageTargetFromEntry(entry) {
  const code =
    entry?.code || entry?.reports?.[0]?.code || entry?.reports?.[0]?.provenance?.binding?.code || ''
  return (
    computeTargetConsensus({
      code,
      targets: entry?.reports,
      targetAggregate: entry?.aggregate,
      targetConflicts: entry?.targetConflicts,
    })?.avgTarget ?? null
  )
}

export function extractResearchConclusion(report) {
  const lastRound =
    Array.isArray(report?.rounds) && report.rounds.length > 0
      ? report.rounds[report.rounds.length - 1]
      : null
  const content = typeof lastRound?.content === 'string' ? lastRound.content : ''
  const match = content.match(/(?:結論|建議|策略)[：:]\s*(.{0,300})/)
  return (match?.[1] || content.slice(0, 300) || '').trim()
}

export function summarizeTargetReportsForPrompt(reports, limit = 4) {
  const rows = (Array.isArray(reports) ? reports : []).slice(0, limit)
  const code = rows[0]?.code || rows[0]?.provenance?.binding?.code || ''
  return summarizeQualifiedTargetsForPrompt({ code, targets: rows })
}
