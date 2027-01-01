import {
  normalizeAnalysisHistoryEntries,
  normalizeDailyReportEntry,
  normalizeReportDateKey,
} from './reportUtils.js'
import { readReportTodayPnl } from './dailyPnlAggregate.js'
import { roundDecimal, parseNonNegativeCount, roundForSignedDisplay } from './numericUtils.js'

/**
 * @typedef {{
 *   id?: number | string | null,
 *   date?: string,
 *   analysisVersion?: number | string,
 *   analysisStage?: string,
 *   analysisStageLabel?: string,
 *   rerunReason?: string | null,
 *   totalTodayPnl?: number | string,
 *   finmindDataCount?: number | string,
 *   finmindConfirmation?: {
 *     pendingCodes?: Array<string | number | null>
 *   } | null,
 *   aiInsight?: string | null,
 *   needsReview?: Array<unknown>,
 *   anomalies?: Array<unknown>,
 *   eventAssessments?: Array<unknown>,
 * }} DailyReportEntry
 *
 * @typedef {{
 *   previousReport: DailyReportEntry | null,
 *   currentReport: DailyReportEntry | null,
 *   previousStageLabel: string,
 *   currentStageLabel: string,
 *   changes: Array<{
 *     key: string,
 *     label: string,
 *     field: string,
 *     previous: string,
 *     current: string,
 *     t0Value: unknown,
 *     t1Value: unknown,
 *     format: string,
 *     rerunReason: string
 *   }>,
 *   changeCount: number,
 *   summary: string,
 *   rerunReason: string | null,
 *   rerunReasonLabel: string,
 *   stageChanged: boolean,
 * }} DailyReportDiff
 */

function normalizeText(value = '') {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizeCodeList(value) {
  return Array.from(
    new Set(
      (Array.isArray(value) ? value : []).map((item) => String(item || '').trim()).filter(Boolean)
    )
  ).sort()
}

function sameList(a = [], b = []) {
  if (a.length !== b.length) return false
  return a.every((item, index) => item === b[index])
}

function formatStageLabel(report) {
  if (!report) return '未知版本'
  const stageLabel = String(report.analysisStageLabel || '').trim() || '既有版本'
  const version = Math.max(1, Number(report.analysisVersion) || 1)
  const time = String(report.time || '').trim()
  return [stageLabel, `v${version}`, time].filter(Boolean).join(' · ')
}

function sortCandidates(a, b) {
  const versionDiff = (Number(b?.analysisVersion) || 1) - (Number(a?.analysisVersion) || 1)
  if (versionDiff !== 0) return versionDiff
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  return (Number(b?.id) || 0) - (Number(a?.id) || 0)
}

function buildRerunReasonLabel(report = null) {
  const rerunReason = String(report?.rerunReason || '').trim()

  if (rerunReason === 'finmind-confirmed') return '因收盤後資料確認而補跑'
  if (rerunReason === 'finmind-auto-confirmed') return '因 FinMind 日終資料齊全而自動補跑'
  if (rerunReason === 'manual-rerun') return '因同日手動重新分析而更新'
  return '因同日版本升級而重新比對'
}

function reportDateKey(report) {
  return normalizeReportDateKey(report?.date || report?.marketDate || report?.displayDate || '')
}

/**
 * @param {{ currentReport?: DailyReportEntry | null, analysisHistory?: Array<DailyReportEntry> }} params
 * @returns {Array<DailyReportEntry>}
 */
function collectSameDayReports({ currentReport, analysisHistory = [] } = {}) {
  const normalizedCurrent = normalizeDailyReportEntry(currentReport)
  const currentDate = reportDateKey(normalizedCurrent)
  if (!currentDate) return []

  return normalizeAnalysisHistoryEntries([
    normalizedCurrent,
    ...(Array.isArray(analysisHistory) ? analysisHistory : []),
  ]).filter((entry) => reportDateKey(entry) === currentDate)
}

/**
 * @param {{ currentReport?: DailyReportEntry | null, analysisHistory?: Array<DailyReportEntry> }} params
 * @returns {{ previousReport: DailyReportEntry | null, currentReport: DailyReportEntry | null }}
 */
function resolveSameDayDiffPair({ currentReport, analysisHistory = [] } = {}) {
  const candidates = collectSameDayReports({ currentReport, analysisHistory }).sort(sortCandidates)
  const latestReport = candidates[0] || null
  if (!latestReport) return { currentReport: null, previousReport: null }

  const previousReport =
    findPreviousSameDayReport({
      currentReport: latestReport,
      analysisHistory: candidates,
    }) ||
    candidates.find((entry) => entry !== latestReport) ||
    null

  if (!previousReport) return { currentReport: null, previousReport: null }

  return {
    currentReport: latestReport,
    previousReport,
  }
}

/**
 * @param {{ currentReport?: DailyReportEntry | null, analysisHistory?: Array<DailyReportEntry> }} params
 * @returns {DailyReportEntry | null}
 */
export function findPreviousSameDayReport({ currentReport, analysisHistory = [] } = {}) {
  const normalizedCurrent = normalizeDailyReportEntry(currentReport)
  const currentDate = reportDateKey(normalizedCurrent)
  if (!currentDate) return null

  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const currentId = Number(normalizedCurrent?.id) || 0
  const currentVersion = Math.max(1, Number(normalizedCurrent?.analysisVersion) || 1)

  const candidates = collectSameDayReports({
    currentReport: normalizedCurrent,
    analysisHistory,
  })
    .filter((entry) => {
      if (!entry) return false
      // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
      const entryId = Number(entry?.id) || 0
      const entryVersion = Math.max(1, Number(entry?.analysisVersion) || 1)
      return entryId !== currentId || entryVersion !== currentVersion
    })
    .sort(sortCandidates)

  const previousVersion = candidates.find(
    (entry) => Math.max(1, Number(entry?.analysisVersion) || 1) < currentVersion
  )

  return previousVersion || candidates[0] || null
}

/**
 * @param {{ currentReport?: DailyReportEntry | null, analysisHistory?: Array<DailyReportEntry> }} params
 * @returns {DailyReportDiff | null}
 */
export function buildSameDayDailyReportDiff({ currentReport, analysisHistory = [] } = {}) {
  const { currentReport: resolvedCurrentReport, previousReport } = resolveSameDayDiffPair({
    currentReport,
    analysisHistory,
  })

  if (!resolvedCurrentReport || !previousReport) return null

  const currentStageLabel = formatStageLabel(resolvedCurrentReport)
  const previousStageLabel = formatStageLabel(previousReport)
  const currentPendingCodes = normalizeCodeList(
    resolvedCurrentReport?.finmindConfirmation?.pendingCodes
  )
  const previousPendingCodes = normalizeCodeList(previousReport?.finmindConfirmation?.pendingCodes)
  const currentInsight = normalizeText(resolvedCurrentReport?.aiInsight)
  const previousInsight = normalizeText(previousReport?.aiInsight)
  const rerunReasonLabel = buildRerunReasonLabel(resolvedCurrentReport)

  const changes = []
  const pushChange = ({ key, label, previous, current, format = 'text' }) => {
    changes.push({
      key,
      label,
      field: label,
      previous,
      current,
      t0Value: previous,
      t1Value: current,
      format,
      rerunReason: rerunReasonLabel,
    })
  }

  if (currentInsight !== previousInsight) {
    pushChange({
      key: 'insight',
      label: 'AI 總結',
      previous: String(previousReport?.aiInsight || '').trim() || '無',
      current: String(resolvedCurrentReport?.aiInsight || '').trim() || '無',
      format: 'markdown',
    })
  }

  const currentFinmindCount = parseNonNegativeCount(resolvedCurrentReport?.finmindDataCount)
  const previousFinmindCount = parseNonNegativeCount(previousReport?.finmindDataCount)
  if (currentFinmindCount !== previousFinmindCount) {
    pushChange({
      key: 'finmindDataCount',
      label: 'FinMind 數據筆數',
      previous: previousFinmindCount == null ? '筆數不明' : previousFinmindCount.toLocaleString(),
      current: currentFinmindCount == null ? '筆數不明' : currentFinmindCount.toLocaleString(),
      format: 'text',
    })
  }

  if (!sameList(currentPendingCodes, previousPendingCodes)) {
    pushChange({
      key: 'pendingCodes',
      label: '待確認標的',
      previous: previousPendingCodes.length > 0 ? previousPendingCodes.join('、') : '無',
      current: currentPendingCodes.length > 0 ? currentPendingCodes.join('、') : '無',
      format: 'text',
    })
  }

  const countComparisons = [
    ['needsReview', '待驗證事件'],
    ['anomalies', '異常提醒'],
    ['eventAssessments', '事件判讀'],
  ]

  countComparisons.forEach(([field, label]) => {
    const previousCount = Array.isArray(previousReport?.[field]) ? previousReport[field].length : 0
    const currentCount = Array.isArray(resolvedCurrentReport?.[field])
      ? resolvedCurrentReport[field].length
      : 0
    if (previousCount !== currentCount) {
      pushChange({
        key: `${field}Count`,
        label,
        previous: String(previousCount),
        current: String(currentCount),
        format: 'text',
      })
    }
  })

  // Audit Phase 1 R1 (Codex A9 / Qwen A3) — `Number(null) === 0` is
  // finite, so a previous-and-current pair where BOTH totalTodayPnl are
  // null would silently treat the diff as "0 vs 0 = no change" and
  // suppress the missing-data signal. Use explicit null guard so a
  // missing PnL on either side becomes "no comparable data" rather than
  // a false "no change".
  const previousTodayPnl = readReportTodayPnl(previousReport)
  const currentTodayPnl = readReportTodayPnl(resolvedCurrentReport)
  const previousPnl = roundDecimal(previousTodayPnl.totalTodayPnl, 0)
  const currentPnl = roundDecimal(currentTodayPnl.totalTodayPnl, 0)
  if (
    previousPnl != null &&
    currentPnl != null &&
    (previousTodayPnl.totalTodayPnl !== currentTodayPnl.totalTodayPnl ||
      previousTodayPnl.coverageSuffix !== currentTodayPnl.coverageSuffix)
  ) {
    const previousPnlRounded = roundForSignedDisplay(previousPnl, 0) ?? 0
    const currentPnlRounded = roundForSignedDisplay(currentPnl, 0) ?? 0
    pushChange({
      key: 'totalTodayPnl',
      label: '今日損益',
      previous: `${previousPnlRounded >= 0 ? '+' : ''}${previousPnlRounded.toLocaleString()}${previousTodayPnl.coverageSuffix}`,
      current: `${currentPnlRounded >= 0 ? '+' : ''}${currentPnlRounded.toLocaleString()}${currentTodayPnl.coverageSuffix}`,
      format: 'text',
    })
  }

  const bothMissingTodayPnl = previousPnl == null && currentPnl == null
  const oneSidedMissingTodayPnl = (previousPnl == null) !== (currentPnl == null)
  const uncomparableItems = bothMissingTodayPnl
    ? [
        {
          key: 'totalTodayPnl',
          label: '今日損益',
          message: '今日損益：兩版都沒有資料，沒辦法比',
        },
      ]
    : oneSidedMissingTodayPnl
      ? [
          {
            key: 'totalTodayPnl',
            label: '今日損益',
            message: '今日損益：有一版沒有資料，沒辦法比',
          },
        ]
      : []
  const uncomparableSuffix =
    uncomparableItems.length > 0
      ? ` ${uncomparableItems.map((item) => item.message).join('；')}。`
      : ''

  const summary =
    changes.length > 0
      ? `同日已從 ${previousStageLabel} 升級到 ${currentStageLabel}，共有 ${changes.length} 項可感知更新。${uncomparableSuffix}`
      : uncomparableItems.length > 0
        ? `同日已從 ${previousStageLabel} 升級到 ${currentStageLabel}。${uncomparableItems.map((item) => item.message).join('；')}。`
        : `同日已從 ${previousStageLabel} 升級到 ${currentStageLabel}，但目前沒有偵測到實質差異。`

  return {
    currentReport: resolvedCurrentReport,
    previousReport,
    currentStageLabel,
    previousStageLabel,
    changes,
    uncomparableItems,
    changeCount: changes.length,
    summary,
    rerunReason: resolvedCurrentReport?.rerunReason || null,
    rerunReasonLabel,
    stageChanged: currentStageLabel !== previousStageLabel,
  }
}
