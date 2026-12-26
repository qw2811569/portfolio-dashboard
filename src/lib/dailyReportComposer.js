// @ts-check
import { normalizeStockSignalLabel } from './stockSignalContract.js'
import { resolveStoredDailyCopy } from './dailyStoredCopy.js'
import { resolveAccountabilityHit } from './accountabilityRow.js'
import { parseHitRate } from './dashboardWeeklyHitRate.js'
import { FIXED_NO_AI_COPY, isFixedFormatDailyReport } from './fixedClosingReport.js'
import { renderFixedMarketNotePlainText, summarizeFixedMarketNote } from './fixedMarketNote.js'
import { toNullableNumber } from './numericUtils.js'
import {
  DAILY_REPORT_USABLE_TIER,
  compareDailyReportsByCanonicalPriority,
  getReportUsableTier,
  isFullUsableDailyReport,
  isDiagnosticDailyReport,
  isFinmindConfirmedDataComplete,
} from './dailyReportContract.js'
import { sanitizeDailyReportForHoldings } from './dailyReportVisibility.js'
import { normalizeReportDateKey } from './reportUtils.js'
import {
  normalizeTradingDayKey,
  isTradingDay,
  resolveLastTradingDayKey,
  isMarketDateFallback,
  computeTradingDayLag,
} from './market.js'
import { calendarDaysBetween } from './datetime.js'
import { readLatestAvailableSnapshot } from '../../api/_lib/snapshot-walkback.js'

function normalizeText(value) {
  return String(value || '').trim()
}

function stripMarkdownForSummary(value) {
  return normalizeText(value)
    .split('\n')
    .map((line) => {
      const trimmed = line.trim()
      if (!trimmed) return ''
      if (/^```/.test(trimmed)) return ''
      if (/^#{1,6}\s+/.test(trimmed)) return ''
      if (/^\|[\s\-:|]+\|$/.test(trimmed)) return ''
      if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
        return trimmed
          .slice(1, -1)
          .split('|')
          .map((cell) => cell.trim())
          .filter(Boolean)
          .join(' ')
      }
      return trimmed
        .replace(/^>\s?/, '')
        .replace(/^[-*]\s+/, '')
        .replace(/^\d+\.\s+/, '')
    })
    .filter(Boolean)
    .join(' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/\*(?!\s)([^*]+?)(?<!\s)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

function summarizeSentence(sentence, fallback = '目前沒有可用摘要，先維持既有計畫。') {
  const text = normalizeText(sentence)
  if (!text) return fallback
  return text.length > 90 ? `${text.slice(0, 87)}…` : text
}

function markdownSentences(value) {
  const text = stripMarkdownForSummary(value)
  if (!text) return []
  // SWEEP-11 (#5): CJK enders 。！？ and newlines are unambiguous sentence boundaries, but an ASCII
  // '.'/'?'/'!' is only a boundary when followed by whitespace/end — otherwise it is the decimal point
  // inside a number (3.5%, CPI 3.2%) and splitting there truncated the figure in hero/pillars/clipboard.
  return text
    .split(/[。！？\n]+|[.?!](?=\s|$)/)
    .map((part) => part.trim())
    .filter(Boolean)
}

function firstSentence(value, fallback = '目前沒有可用摘要，先維持既有計畫。') {
  return summarizeSentence(markdownSentences(value)[0], fallback)
}

function sentenceAt(value, index = 0, fallback = '') {
  return summarizeSentence(markdownSentences(value)[index], fallback)
}

function normalizeReportDate(report) {
  return normalizeReportDateKey(report?.date || report?.marketDate || report?.createdAt)
}

function normalizeDateKey(value) {
  return normalizeReportDateKey(value)
}

function deriveHoldingAction(change = {}) {
  const pct = toNullableNumber(change?.changePct)
  if (pct != null && pct >= 8) return '減碼分批'
  if (pct != null && pct <= -8) return '減碼或停損'
  return '續抱'
}

function sanitizeReportForRitual(report, holdings) {
  if (!Array.isArray(holdings)) return report
  return sanitizeDailyReportForHoldings(report, holdings, {
    allowUnknownWhenEmpty: true,
  })
}

function dedupeHistoryReportsByDate(history) {
  const datedReports = new Map()
  const undatedReports = []

  history.forEach((report, index) => {
    const date = normalizeReportDate(report)
    if (!date) {
      undatedReports.push({ report, index })
      return
    }

    const existing = datedReports.get(date)
    if (!existing) {
      datedReports.set(date, { report, index })
      return
    }

    if (compareDailyReportsByCanonicalPriority(existing.report, report) > 0) {
      datedReports.set(date, { report, index: existing.index })
    }
  })

  return [...datedReports.values(), ...undatedReports]
    .sort((left, right) => left.index - right.index)
    .map(({ report }) => report)
}

export function composeDailyReportRitual(
  {
    dailyReport = null,
    analysisHistory = [],
    holdings = null,
    selectedDate = '',
    isStreaming = false,
    hitHistoryProjection = null,
  } = {},
  { excludeDiagnostic = true } = {}
) {
  const history = Array.isArray(analysisHistory) ? analysisHistory : []
  // Phase 6.6 R3 fix #2 (Charter P3 triangulated P0 · user-flagged
  // "前一天看不到" continuation): pre-R3 the archive filter required
  // `hasGenuineAiStockSignals` — TRUE only when both `stockSignalMeta`
  // and `stockBreakdownRows` carry real AI stock signals. SUMMARY/
  // DATA_ONLY/quota-degraded reports (those with aiInsight but no
  // signals, or just FinMind dataset deltas) were silently filtered
  // out. The user couldn't open them via the archive timeline OR via
  // `?date=` deep-link.
  //
  // Codex R2 NEW-4 + Qwen R2 CV-3 both verified that widening to
  // `getReportUsableTier !== UNUSABLE` is safe: downstream READY
  // rendering still gates on `isFullUsableDailyReport`, so a SUMMARY
  // archive entry will route through PARTIAL not READY. Only UNUSABLE
  // reports (no aiInsight, no signals, no datasets) stay excluded.
  // 2026-06-02 W1-B-P0 fix · per cross-LLM deep scan (Claude workflow R28 + Codex pushback C4 + B1):
  // Pre-fix used `.findIndex(... === index)` to dedup same-date entries.
  // `[dailyReport, ...history]` puts today's in-flight t0-preliminary first;
  // when t1-confirmed later landed in `history`, `findIndex` kept the t0
  // and SILENTLY DROPPED the t1 (DAILY_REPORT_USABLE_TIER + ANALYSIS_STAGE_RANK
  // contract was bypassed). Users refreshed and saw "partial" instead of
  // "ready". Fix: group by date, pick best per group via canonical
  // comparator (date desc → tier desc → stage desc → sortValue desc),
  // then sort by comparator so today still leads.
  //
  // R2 (Codex hostile review): document tie-break semantics that the
  // comparator inherits from dailyReportContract.js:344-355:
  //   1. Tier-rank precedes stage-rank — a same-date FULL t0-preliminary
  //      DOES beat a SUMMARY t1-confirmed. This is the canonical contract
  //      (richer signals > confirmation stage). Locked by test
  //      "honors tier-before-stage" in dailyReportComposer.test.js.
  //   2. Stage rank reads only `analysisStage` (not `analysisStageLabel`).
  //      Legacy rows missing `analysisStage` tie at stage 0 and fall
  //      through to `reportSortValue` (numeric id → generatedAt →
  //      marketDate → date). For legacy rows without those fields, the
  //      comparator returns 0 and `bestByDate.set` preserves the first
  //      insertion — which, because the candidate list is
  //      `[dailyReport, ...history]`, means today wins ties.
  //   3. The cap of 90 is applied AFTER the canonical sort, so callers
  //      that deep-link to a >90-day-old date will fall back to
  //      `archive[0]` (newest). This pre-existed; the test "drops oldest
  //      entries when total exceeds the canonical 90-cap" locks the
  //      behavior so future callers are not surprised.
  const candidateItems = [dailyReport, ...history]
    .filter(Boolean)
    .filter((report) => {
      if (isDiagnosticDailyReport(report)) return !excludeDiagnostic
      return getReportUsableTier(report) !== DAILY_REPORT_USABLE_TIER.UNUSABLE
    })
    .map((sourceReport) => {
      const report = sanitizeReportForRitual(sourceReport, holdings)
      return {
        id: report.id || `${normalizeReportDate(report)}-${report.time || ''}`,
        date: normalizeReportDate(report),
        time: normalizeText(report.time),
        stage: normalizeText(report.analysisStageLabel || report.analysisStage),
        report,
        sourceReport,
      }
    })
    .filter((item) => item.date)

  const bestByDate = new Map()
  for (const item of candidateItems) {
    const existing = bestByDate.get(item.date)
    if (!existing) {
      bestByDate.set(item.date, item)
      continue
    }
    // comparator: <=0 means `existing` already wins; >0 means `item` is better
    if (compareDailyReportsByCanonicalPriority(existing.report, item.report) > 0) {
      bestByDate.set(item.date, item)
    }
  }

  const archive = [...bestByDate.values()]
    .sort((a, b) => compareDailyReportsByCanonicalPriority(a.report, b.report))
    .slice(0, 90)

  const selectedDateKey = normalizeDateKey(selectedDate)
  const selectedArchiveItem = archive.find((item) => item.date === selectedDateKey) || null
  const selectedReport = selectedArchiveItem?.report || dailyReport || archive[0]?.report || null
  const selectedSourceReport =
    selectedArchiveItem?.sourceReport || dailyReport || archive[0]?.sourceReport || null
  const isFixedReport = isFixedFormatDailyReport(selectedReport)
  const fixedSummary = isFixedReport
    ? normalizeText(selectedReport?.summary) ||
      summarizeFixedMarketNote(selectedReport?.fixedMarketNote).summary
    : ''
  const fixedPlainText = isFixedReport
    ? normalizeText(selectedReport?.plainText) ||
      renderFixedMarketNotePlainText(selectedReport?.fixedMarketNote)
    : ''
  const insight = normalizeText(selectedReport?.aiInsight || selectedReport?.insight)
  const hasInsight = Boolean(insight)
  const hasFullUsableReport = isFullUsableDailyReport(selectedReport)
  const usableTier = getReportUsableTier(selectedReport)
  const hasReportEvidence = usableTier !== DAILY_REPORT_USABLE_TIER.UNUSABLE
  const insightSummary = firstSentence(
    selectedReport?.summary || selectedReport?.headline || insight,
    '今日收盤摘要已完成，先按既有計畫檢查。'
  )
  const waitingForFreshData = Boolean(
    !selectedReport || selectedReport?.waiting === true || selectedReport?.hero?.waiting === true
  )
  const changes = Array.isArray(selectedReport?.changes) ? selectedReport.changes : []
  const hasChanges = changes.length > 0
  const state =
    waitingForFreshData || (!hasInsight && !hasChanges && !hasReportEvidence)
      ? 'waiting'
      : hasFullUsableReport
        ? 'ready'
        : 'partial'
  const analysisStage = normalizeText(selectedReport?.analysisStage)
  const stageKind = analysisStage.startsWith('t0')
    ? 'preliminary'
    : analysisStage.startsWith('t1')
      ? 'confirmed'
      : ''
  const canShowAIActions = state === 'ready' && !isFixedReport
  const canShowActions = canShowAIActions
  const canShowDataSections = state !== 'waiting'
  const canShowHitRate = state === 'ready' && !isFixedReport
  const canShowArchive = state !== 'waiting'
  const isPartialPendingAnalysis = state === 'partial'
  const isPreliminaryReport = stageKind === 'preliminary'
  const isConfirmedReport = stageKind === 'confirmed'
  const eventText = isFixedReport
    ? FIXED_NO_AI_COPY
    : firstSentence(
        selectedReport?.eventSummary ||
          selectedReport?.eventInsight ||
          selectedReport?.eventCorrelations?.[0]?.summary ||
          selectedReport?.eventAssessments?.[0]?.summary ||
          selectedReport?.eventAssessments?.[0]?.assessment,
        '今天事件面先看已驗證催化是否延續。'
      )
  const riskText = isFixedReport
    ? FIXED_NO_AI_COPY
    : firstSentence(
        selectedReport?.riskSummary ||
          selectedReport?.riskInsight ||
          selectedReport?.anomalies?.[0]?.reason ||
          selectedReport?.needsReview?.[0]?.reason,
        '風險面先看集中度、回撤與未確認事件。'
      )
  const fundamentalSource =
    selectedReport?.fundamentalSummary ||
    selectedReport?.fundamentalInsight ||
    sentenceAt(insight, 1, '')
  const fundamentalText = isFixedReport
    ? fixedSummary || FIXED_NO_AI_COPY
    : firstSentence(fundamentalSource, '目前沒有基本面摘要。')

  const hitRows =
    hitHistoryProjection?.rows ??
    dedupeHistoryReportsByDate(history)
      .slice(0, 30)
      .map((report, index) => {
        if (isFixedFormatDailyReport(report)) {
          return {
            label: normalizeReportDate(report).slice(5) || `${index + 1}`,
            rate: null,
          }
        }
        // Phase 4D (Codex Phase 4A R3 P4 follow-up) — pre-R4 this used
        // `item.correct === true/false` directly, ignoring `hit/isHit/mark/
        // check/check_or_x` aliases. `dashboardWeeklyHitRate.scoreEntry`
        // was migrated to `resolveAccountabilityHit` in Phase 4A R2 but
        // this composer path kept the narrow filter — same data could
        // show different hit rates on different UI surfaces. R4 aligns
        // composer with the canonical hit resolver.
        const assessments = Array.isArray(report?.eventAssessments) ? report.eventAssessments : []
        const hits = assessments
          .map((item) => resolveAccountabilityHit(item))
          .filter((hit) => hit === true || hit === false)
        const scoredCount = hits.length
        const trueCount = hits.filter((hit) => hit === true).length
        const rate = scoredCount
          ? Math.round((trueCount / scoredCount) * 100)
          : // ROOT-A: a day with no scorable assessments keeps its stored hitRate via the canonical parser
            // (handles '3/4' / '60%' / numeric), or null for "no data" — never a fabricated 0% that would
            // drag the DailyHitRateChart average down and lie in the clipboard 命中率 line.
            parseHitRate(report?.hitRate)
        return {
          label: normalizeReportDate(report).slice(5) || `${index + 1}`,
          rate,
        }
      })

  const holdingActions = isFixedReport
    ? []
    : changes.map((change) => {
        const changePct = toNullableNumber(change?.changePct)
        return {
          code: normalizeText(change.code),
          name: normalizeText(change.name || change.code),
          action:
            normalizeStockSignalLabel(change.signal) ||
            normalizeText(change.action) ||
            deriveHoldingAction(change),
          reason: firstSentence(
            resolveStoredDailyCopy(
              change.verdict || change.reason || change.summary || change.note
            ),
            changePct != null
              ? `今日漲跌 ${changePct.toFixed(1)}%，先照原計畫檢查。`
              : '今日漲跌 NA，先照原計畫檢查。'
          ),
        }
      })
  const holdingActionLines = holdingActions
    .slice(0, 5)
    .map((item) =>
      [`${item.name} ${item.code}`.trim(), item.action, item.reason].filter(Boolean).join('：')
    )
  const hitRowsLine = hitRows.length
    ? `命中率：${hitRows
        .slice(0, 5)
        .map((row) => `${row.label} ${row.rate == null ? '無資料' : `${row.rate}%`}`)
        .join(' / ')}`
    : ''

  return {
    report: selectedReport,
    sourceReport: selectedSourceReport,
    state,
    isStreaming: Boolean(isStreaming || selectedReport?.isStreaming || selectedReport?.streaming),
    analysisStage,
    stageKind,
    usableTier,
    canShowAIActions,
    canShowActions,
    canShowDataSections,
    canShowHitRate,
    canShowArchive,
    isPartialPendingAnalysis,
    isPreliminaryReport,
    isConfirmedReport,
    hero: {
      date: normalizeReportDate(selectedReport),
      time: normalizeText(selectedReport?.time),
      text: isFixedReport
        ? fixedSummary || FIXED_NO_AI_COPY
        : state === 'ready'
          ? insightSummary
          : state === 'partial'
            ? '這份不是完整的資料確認版'
            : '目前沒有可顯示的最新收盤分析',
      waiting: state === 'waiting',
      partialPendingAnalysis: isPartialPendingAnalysis,
    },
    pillars: [
      { key: 'fundamental', title: '基本面', body: fundamentalText },
      { key: 'event', title: '事件', body: eventText },
      { key: 'risk', title: '風險', body: riskText },
    ],
    holdingActions,
    archive,
    hitRows,
    copyText: isFixedReport
      ? fixedPlainText
      : [
          `收盤摘要 ${normalizeReportDate(selectedReport)}`,
          hasInsight ? insight : '收盤分析目前沒有 AI 結論。',
          `基本面：${fundamentalText}`,
          `事件：${eventText}`,
          `風險：${riskText}`,
          holdingActionLines.length ? `每檔今日該做：\n${holdingActionLines.join('\n')}` : '',
          hitRowsLine,
        ]
          .filter(Boolean)
          .join('\n'),
  }
}

export async function composeDailyHitRateHistory({ history = [], serverToday = null } = {}) {
  const today = normalizeTradingDayKey(serverToday)
  const admitted = []
  const rejected = []
  const reasons = [
    '部分紀錄未完成或屬診斷資料，未列入命中率',
    '部分紀錄來源日無法確認，未列入命中率',
    '部分紀錄盤後資格無法確認，未列入命中率',
  ]
  for (const report of history) {
    const dedupeDate = normalizeReportDate(report)
    const sourceDate = normalizeTradingDayKey(
      String(report?.marketDate || report?.displayDate || report?.date || '')
        .replace(/-/g, '/')
        .slice(0, 10)
    )
    let reason = null
    if (
      isDiagnosticDailyReport(report) ||
      getReportUsableTier(report) === DAILY_REPORT_USABLE_TIER.UNUSABLE
    ) {
      reason = 0
    } else if (
      !today ||
      !sourceDate ||
      sourceDate > today ||
      !isTradingDay(sourceDate) ||
      normalizeTradingDayKey(dedupeDate) !== sourceDate
    ) {
      reason = 1
    } else if (!isFixedFormatDailyReport(report) && !isFinmindConfirmedDataComplete(report)) {
      reason = 2
    }
    if (reason === null) admitted.push(report)
    else rejected.push({ dedupeDate, reason })
  }
  const admittedDates = new Set(admitted.map(normalizeReportDate))
  const blockedReasons = new Set(
    rejected
      .filter(({ dedupeDate }) => !dedupeDate || !admittedDates.has(dedupeDate))
      .map(({ reason }) => reason)
  )
  const rows = dedupeHistoryReportsByDate(admitted)
    .slice(0, 30)
    .map((report) => {
      const date = normalizeTradingDayKey(normalizeReportDate(report))
      const stage =
        report.analysisStage === 't0-preliminary'
          ? '初步'
          : report.analysisStage === 't1-confirmed'
            ? '已確認'
            : '歷史紀錄'
      const weekday = new Intl.DateTimeFormat('en-US', {
        weekday: 'short',
        timeZone: 'UTC',
      }).format(new Date(`${date}T00:00:00Z`))
      if (isFixedFormatDailyReport(report)) {
        return {
          date,
          label: `${date}(${weekday})`,
          status: `${stage} · 固定格式（無預測）`,
          rate: null,
          source: 'fixed-no-prediction',
          hitCount: null,
          scoredCount: null,
        }
      }
      const hits = (Array.isArray(report?.eventAssessments) ? report.eventAssessments : [])
        .map(resolveAccountabilityHit)
        .filter((hit) => hit === true || hit === false)
      const hitCount = hits.filter((hit) => hit === true).length
      const rate = hits.length
        ? Math.round((hitCount / hits.length) * 100)
        : parseHitRate(report?.hitRate)
      const status =
        getReportUsableTier(report) === DAILY_REPORT_USABLE_TIER.DATA_ONLY
          ? `${stage} · 盤後數值完整，AI 分析失敗`
          : stage
      return {
        date,
        label: `${date}(${weekday})`,
        status,
        rate,
        source: hits.length ? 'assessments' : 'summary',
        hitCount: hits.length ? hitCount : null,
        scoredCount: hits.length || null,
      }
    })
  const known = rows.filter((row) => row.rate !== null)
  const mean = known.length
    ? Math.round(known.reduce((sum, row) => sum + row.rate, 0) / known.length)
    : null
  // Pick the latest admitted complete source date regardless of whether that entry is scorable.
  const predictionRows = rows.filter((row) => row.source !== 'fixed-no-prediction')
  const byDate = new Map(predictionRows.map((row) => [row.date, row]))
  const earliest = [...byDate.keys()].sort()[0]
  const endDate = today ? resolveLastTradingDayKey(today) : ''
  const maxBack = earliest && endDate ? calendarDaysBetween(earliest, endDate) : 0
  const walked = await readLatestAvailableSnapshot(
    async (date) => byDate.get(date) || null,
    endDate,
    { maxBack: Math.max(0, maxBack ?? 0) }
  )
  const resolvedTradingDay = ['resolved', 'walkback-resolved'].includes(walked.status)
    ? walked.resolvedDate
    : null
  return {
    rows,
    mean,
    scoredCount: known.length,
    limitations: reasons.filter((_, i) => blockedReasons.has(i)),
    rawCount: history.length,
    resolvedTradingDay,
    serverToday: today,
    isFallback: isMarketDateFallback(resolvedTradingDay, today),
    fallbackLag: computeTradingDayLag(resolvedTradingDay, today),
    walkbackStatus: walked.status,
  }
}
