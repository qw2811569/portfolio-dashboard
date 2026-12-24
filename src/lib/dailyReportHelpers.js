// @ts-check
/**
 * Helpers extracted from src/components/reports/DailyReportPanel.jsx
 * Phase 0.2 R4 + R5 · god-file decomposition
 *
 * Most exports are pure helpers (no React · no JSX · no side effects).
 * Exception: `appendKnowledgeFeedback` performs localStorage IO and is
 * clearly named with the `append*` prefix to surface that side effect.
 */

import { C } from '../theme.js'
import { classifyAccuracyGateReasonFromError } from './accuracyGateUi.js'
import { normalizeAnalyzeError } from './analyzeRequest.js'
import { summarizeTodayPnlCoverage } from './dailyPnlAggregate.js'
import { isFixedFormatDailyReport } from './fixedClosingReport.js'
import { toNullableNumber, roundForSignedDisplay } from './numericUtils.js'

const DAILY_ERROR_GATE_REASONS = new Set([
  'auth-required',
  'quota-exceeded',
  'api-timeout',
  'prompt-injection-detected',
])

/**
 * @param {unknown} value
 * @param {number} [digits]
 * @param {string} [fallback]
 */
export function formatSignedPct(value, digits = 2, fallback = '—') {
  // 2026-06-02 W1-D-sign R2 · per Codex hostile review (codex-review-pr326-pr327-report.md §327 A1):
  // Hardened against ALL coercion traps. Only accept finite numbers or
  // numeric-looking strings. Rejects null/undefined/boolean/arrays/
  // objects/Date/Symbol/throwing-valueOf — anything else Number() would
  // either succeed silently with garbage (`Number(null)===0`,
  // `Number([85])===85`, `Number(new Date())===<timestamp>`,
  // `Number({valueOf: () => 5})===5`) or throw (`Number(Symbol())`).
  if (typeof value !== 'number' && typeof value !== 'string') return fallback
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed === '') return fallback
    const number = Number(trimmed)
    if (!Number.isFinite(number)) return fallback
    // Round before choosing the sign so a fractionally-negative value that rounds to 0 renders "+0.00%",
    // not the misleading "-0.00%" toFixed alone would produce (SCAN-R4). This is the CANONICAL signed-pct
    // formatter the holdings-glance copy mirrors, so it must not diverge on signed zero.
    const rounded = roundForSignedDisplay(number, digits) ?? 0
    return `${rounded >= 0 ? '+' : ''}${rounded.toFixed(digits)}%`
  }
  // typeof value === 'number'
  if (!Number.isFinite(value)) return fallback
  const rounded = roundForSignedDisplay(value, digits) ?? 0
  return `${rounded >= 0 ? '+' : ''}${rounded.toFixed(digits)}%`
}

/**
 * @param {string | undefined} status
 */
export function describeRuleFreshness(status) {
  if (status === 'fresh') return '資料還算新'
  if (status === 'aging') return '資料有點舊'
  if (status === 'stale') return '資料太久沒更新'
  if (status === 'missing') return '資料還不夠'
  return status || ''
}

/**
 * @param {string | undefined} status
 */
export function resolveDailyPanelFreshnessLabel(status) {
  if (status === 'fresh') return '資料正常'
  if (status === 'aging') return '資料有點舊'
  if (status === 'stale') return '資料需更新'
  if (status === 'missing') return '資料缺失'
  if (status === 'failed') return '同步失敗'
  return ''
}

/**
 * Returns a theme color for a percentage change (positive=up, negative=down, NaN=mute).
 * @param {unknown} p
 */
export function pc(p) {
  const number = Number(p)
  if (!Number.isFinite(number)) return C.textMute
  return number >= 0 ? C.up : C.down
}

/**
 * @param {unknown} error
 * @param {Record<string, unknown>} [context]
 */
export function resolveDailyAnalysisErrorGate(error, context = {}) {
  if (!error) return null
  const reason = classifyAccuracyGateReasonFromError(error)
  if (!DAILY_ERROR_GATE_REASONS.has(reason)) return null
  return {
    reason,
    resource: 'daily',
    context,
  }
}

/**
 * @param {unknown} error
 */
export function getDailyAnalysisErrorCopy(error) {
  const normalized = normalizeAnalyzeError(error)
  return normalized.message || '資料已保留，可以重新開始分析。'
}

/**
 * @param {{ pillarSummary?: string } | null} [item]
 */
export function classifyHoldingHealth(item = null) {
  const summary = String(item?.pillarSummary || '')
    .trim()
    .toLowerCase()

  if (/broken|invalidated/.test(summary)) return 'broken'
  if (/watch|behind|weakened/.test(summary)) return 'weakened'
  return 'intact'
}

/**
 * @param {Array<any>} [items]
 */
export function summarizeHoldingStatus(items = []) {
  return (Array.isArray(items) ? items : []).reduce(
    (summary, item) => {
      summary.totalStocks += 1
      const tone = classifyHoldingHealth(item)
      if (tone === 'broken') summary.brokenCount += 1
      else if (tone === 'weakened') summary.weakenedCount += 1
      else summary.intactCount += 1
      return summary
    },
    {
      totalStocks: 0,
      intactCount: 0,
      weakenedCount: 0,
      brokenCount: 0,
    }
  )
}

/**
 * @param {Array<any>} [changes]
 */
export function summarizeDailyChanges(changes = []) {
  const safeChanges = Array.isArray(changes) ? changes : []
  const directionSummary = safeChanges.reduce(
    (summary, change) => {
      summary.totalStocks += 1
      const changePct = toNullableNumber(change?.changePct)
      if (changePct == null) return summary
      if (changePct < 0) summary.negativeCount += 1
      else if (changePct > 0) summary.positiveCount += 1
      else summary.flatCount += 1
      return summary
    },
    {
      totalStocks: 0,
      positiveCount: 0,
      negativeCount: 0,
      flatCount: 0,
    }
  )
  return {
    ...directionSummary,
    // Shared with the nightly producer: genuine flat 0 remains numeric, partial coverage is a
    // priced-subset subtotal, and all-missing is null rather than a complete-looking +0.
    ...summarizeTodayPnlCoverage(safeChanges),
  }
}

/**
 * Build display metadata (badge color + summary text) for a daily report's analysis stage.
 * @param {{ analysisStage?: string, finmindConfirmation?: { pendingCodes?: string[], shareholdingPendingCodes?: string[], expectedMarketDate?: string } } | null} [report]
 */
export function buildDailyStageMeta(report = null) {
  if (isFixedFormatDailyReport(report)) {
    const fixedStage = String(report?.analysisStage || '').trim()
    const confirmation = report?.finmindConfirmation
    const expected = confirmation?.expectedMarketDate
      ? String(confirmation.expectedMarketDate).replace(/-/g, '/')
      : ''
    const chipsCovered = toNullableNumber(
      report?.dataCoverage?.chipsCoveredCount ?? confirmation?.chipsCoveredCount
    )
    const chipsExpected = toNullableNumber(
      report?.dataCoverage?.chipsExpectedCount ?? confirmation?.chipsExpectedCount
    )
    if (fixedStage === 't1-confirmed') {
      return {
        badgeColor: 'positive',
        summary: expected ? `已含 ${expected} 盤後籌碼` : '已含當晚盤後籌碼',
      }
    }
    if (
      chipsCovered != null &&
      chipsExpected != null &&
      chipsExpected > 0 &&
      chipsCovered > 0 &&
      chipsCovered < chipsExpected
    ) {
      return {
        badgeColor: 'amber',
        summary: expected
          ? `已含 ${expected} 盤後籌碼（${chipsCovered}/${chipsExpected} 檔）`
          : `已含盤後籌碼（${chipsCovered}/${chipsExpected} 檔）`,
      }
    }
    return {
      badgeColor: 'amber',
      summary: expected ? `${expected} 收盤版` : '收盤版',
    }
  }
  const stage = String(report?.analysisStage || '').trim()
  const confirmation = report?.finmindConfirmation
  const pendingCount = Array.isArray(confirmation?.pendingCodes)
    ? confirmation.pendingCodes.length
    : 0
  const shareholdingPendingCount = Array.isArray(confirmation?.shareholdingPendingCodes)
    ? confirmation.shareholdingPendingCodes.length
    : 0
  const expectedLabel = confirmation?.expectedMarketDate
    ? String(confirmation.expectedMarketDate).replace(/-/g, '/')
    : ''

  if (stage === 't1-confirmed') {
    const base = expectedLabel
      ? `已用 FinMind ${expectedLabel} 的收盤後資料確認`
      : '已用 FinMind 的收盤後資料確認'
    // Core confirmation does not require the daily foreign shareholding dataset.
    return {
      badgeColor: 'positive',
      summary: shareholdingPendingCount > 0 ? `${base}（外資持股尚未確認）` : base,
    }
  }

  if (stage === 't0-preliminary') {
    return {
      badgeColor: 'amber',
      summary: pendingCount > 0 ? `仍有 ${pendingCount} 檔尚未完成資料確認` : '尚未完成資料確認',
    }
  }

  return {
    badgeColor: 'default',
    summary: '這份分析沒有確認階段紀錄',
  }
}

/**
 * Append a knowledge-base feedback entry to localStorage. Caps log at 200 entries.
 * SSR / non-browser-safe: silently no-ops if localStorage unavailable.
 * @param {{ analysisId: string, signal: string, date: string, injectedKnowledgeIds?: string[] }} payload
 */
export function appendKnowledgeFeedback({ analysisId, signal, date, injectedKnowledgeIds = [] }) {
  if (typeof localStorage === 'undefined') return
  let parsedLog
  try {
    parsedLog = JSON.parse(localStorage.getItem('kb-feedback-log') || '[]')
  } catch {
    parsedLog = []
  }
  const log = Array.isArray(parsedLog) ? parsedLog : []
  log.push({
    analysisId,
    signal,
    timestamp: Date.now(),
    date,
    injectedKnowledgeIds: Array.isArray(injectedKnowledgeIds) ? injectedKnowledgeIds : [],
  })
  if (log.length > 200) log.splice(0, log.length - 200)
  localStorage.setItem('kb-feedback-log', JSON.stringify(log))
}
