// @ts-check
import { sanitizeTargetFinancialEvidence } from '../../lib/targetConsensus.js'
import { resolveStoredDailyCopy } from '../../lib/dailyStoredCopy.js'
import {
  formatStatisticNumber,
  formatTargetPriceStaleLabel,
  formatTargetReportDay,
  isTargetPriceStale,
  readTargetEligibility,
  targetCompositionLabel,
  targetConsensusLabel,
} from '../../lib/targetEligibility.js'
// @arch-page: docs/architecture/pages.md#1-dailypage--daily
// @arch-decisions: 2026-05-29-row-kind-required · 2026-05-20-conviction-tier-three-state-contract
// HIGH-RISK SURFACE: acceptedRowKinds gate decides what user sees as "AI 結論" — wrong filter = user 誤把 fallback 當 AI judgment. Tri-state conviction (Absent ≠ measured-ok).
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  STOCK_SIGNAL_BATCH_FAILED_LABEL,
  STOCK_SIGNAL_BATCH_FAILED_VERDICT,
  STOCK_SIGNAL_PENDING_LABEL,
  STOCK_SIGNAL_PENDING_LINE,
  STOCK_SIGNAL_PENDING_VERDICT,
  normalizeStockSignalLabel,
} from '../../lib/stockSignalContract.js'
import {
  DAILY_REPORT_USABLE_TIER,
  countAcceptedStockSignalRows,
  inferRowKind,
  getReportUsableTier,
  isUsableDailyReport,
} from '../../lib/dailyReportContract.js'
import { formatSignedPct } from '../../lib/dailyReportHelpers.js'
import { getInstrumentTypeKey } from '../../lib/instrumentTypes.js'
import { isViewModeEnabled } from '../../lib/viewModeContract.js'
import {
  parseFormattedNumber,
  parseNullablePercent,
  roundForSignedDisplay,
  toNullableNumber,
} from '../../lib/numericUtils.js'
import { parseTodayPnl } from '../../lib/dailyPnlAggregate.js'
import { useIsMobile } from '../../hooks/useIsMobile.js'

// B-NEW-004 (Wave 4c-2, full-sweep 2026-05-25): on mobile, default
// the filtered list to the top-N rows so the Daily first-fold isn't
// a wall of stock cards. The remaining cards reveal on demand via a
// `看其他 N 檔` button. The mobile slice is priority-ordered below
// so explicit anomalies, focused deep links, and danger signals cannot
// be buried behind the reveal button by upstream row order.
const MOBILE_DEFAULT_VISIBLE_COUNT = 3

const FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'anomaly', label: '今日異常' },
  { key: 'tailwind', label: '順風' },
  { key: 'headwind', label: '逆風' },
]

const ANOMALY_MARKERS = [
  'anomaly',
  'abnormal',
  '異常',
  '偏離',
  '急漲',
  '急跌',
  '突破',
  '跌破',
  '放量',
]

const FALLBACK_ROW_KINDS = new Set(['fallback', 'error'])
const DEFAULT_ACCEPTED_ROW_KINDS = Object.freeze(['ai'])
const PER_NOT_APPLICABLE_TYPE_KEYS = new Set(['etf', 'warrant', 'index', 'bond'])

/**
 * @param {unknown} value
 * @returns {Record<string, any>}
 */
function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, any>} */ (value)
    : {}
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizeText(value) {
  return String(value || '').trim()
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatPct(value) {
  return formatSignedPct(value)
}

/**
 * Render AI verdict text with Markdown-style **bold** spans converted to
 * `<em class="lead-em">` nodes (per DAILY-PAGE-DESIGN-LOCK §「契約 4」 +
 * canonical panes.jsx:842/856/870 emphasis on numbers / action keywords).
 *
 * XSS-safe — operates on the string lexically and emits React nodes
 * (`<em>{slice}</em>`), NEVER HTML. AI-generated strings cannot inject
 * tags or scripts.
 *
 * Empty / undefined / no-emphasis text passes through unchanged.
 *
 * @param {unknown} value
 * @returns {React.ReactNode}
 */
function renderLeadWithEmphasis(value) {
  if (value == null) return ''
  const text = String(value)
  if (!text) return ''
  if (!text.includes('**')) return text
  const parts = text.split(/(\*\*[^*]+\*\*)/g).filter((seg) => seg !== '')
  return parts.map((segment, idx) => {
    const m = segment.match(/^\*\*([^*]+)\*\*$/)
    if (!m) {
      // Qwen R1 STRICT Finding 5: an unclosed `**bold` or stray `**`
      // would render the literal markers in production, violating LOCK
      // §「契約 4」 紅線「`**` markers must NOT appear in rendered text」.
      // Strip lone `**` defensively so malformed AI markdown degrades
      // cleanly to plain text.
      return segment.replace(/\*\*+/g, '')
    }

    return (
      <em className="lead-em" key={`em-${idx}`} data-testid="stock-breakdown-lead-em">
        {m[1]}
      </em>
    )
  })
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatWeight(value) {
  const number = parseNullablePercent(value)
  if (number == null) return '—'
  const normalized = Math.abs(number) <= 1 ? number * 100 : number
  const rounded = Math.round(normalized * 10) / 10
  const hasDecimal = Math.abs(rounded - Math.round(rounded)) > Number.EPSILON
  return `${rounded.toFixed(hasDecimal ? 1 : 0)}%`
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatSignedMoney(value) {
  const number = parseNullablePercent(value)
  if (number == null) return '—'
  const rounded = Math.round(number)
  // 2026-06-02 W1-D-sign: 0 should display as `+$0` for consistency
  // with formatSignedPct / canonical sign semantic.
  const sign = rounded >= 0 ? '+' : '-'
  return `${sign}$${Math.abs(rounded).toLocaleString('zh-TW')}`
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatDateLabel(value) {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    const year = value.getFullYear()
    const month = String(value.getMonth() + 1).padStart(2, '0')
    const day = String(value.getDate()).padStart(2, '0')
    return `${year}/${month}/${day}`
  }

  const text = normalizeText(value)
  if (!text) return '—'
  const isoMatch = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/)
  if (!isoMatch) return text
  return `${isoMatch[1]}/${String(Number(isoMatch[2])).padStart(2, '0')}/${String(
    Number(isoMatch[3])
  ).padStart(2, '0')}`
}

/**
 * @param {unknown} value
 * @param {number} [digits]
 * @returns {string}
 */
function formatEvidenceNumber(value, digits = 0) {
  const number = parseNullablePercent(value)
  if (number == null) return ''
  return number.toLocaleString('zh-TW', {
    maximumFractionDigits: digits,
    minimumFractionDigits: digits,
  })
}

/**
 * @param {unknown} value
 * @param {number} [digits]
 * @returns {string}
 */
function formatSignedEvidencePct(value, digits = 1) {
  const number = parseNullablePercent(value)
  if (number == null) return ''
  const rounded = roundForSignedDisplay(number, digits) ?? 0
  return `${rounded >= 0 ? '+' : ''}${rounded.toFixed(digits)}%`
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatEvidencePercentile(value) {
  const record = asRecord(value)
  const number = parseNullablePercent(record.percentile ?? value)
  return number == null ? '' : `5y ${Math.round(number)} 分位`
}

/**
 * @param {Record<string, any>} evidence
 * @returns {boolean}
 */
function isPerApplicableSecurity(evidence) {
  const metadata = asRecord(evidence.metadata)
  const typeKey = getInstrumentTypeKey({
    type:
      metadata.type ||
      metadata.instrumentType ||
      metadata.securityType ||
      evidence.type ||
      evidence.instrumentType,
  })
  if (PER_NOT_APPLICABLE_TYPE_KEYS.has(typeKey)) return false

  const strategy = normalizeText(metadata.strategy || evidence.strategy).toLowerCase()
  return !(
    strategy.includes('權證') ||
    strategy.includes('warrant') ||
    strategy.includes('etf') ||
    strategy.includes('指數')
  )
}

const SOURCE_AVAILABILITY_UNCOVERED = new Set([
  'uncovered',
  'zero-coverage',
  'zero_coverage',
  'not-collected',
  'not_collected',
  'none',
])

/**
 * @param {unknown} candidate
 * @returns {string}
 */
function normalizeSourceAvailability(candidate) {
  if (typeof candidate === 'string') return normalizeText(candidate).toLowerCase()
  const record = asRecord(candidate)
  return normalizeText(record.status || record.state || record.coverageStatus).toLowerCase()
}

/**
 * @param {Record<string, any>} evidence
 * @param {string} key
 * @returns {boolean}
 */
function isSourceExplicitlyUncovered(evidence, key) {
  const metadata = asRecord(evidence.metadata)
  const containers = [
    asRecord(metadata.sourceAvailability),
    asRecord(metadata.sourceCoverage),
    asRecord(metadata.coverage),
  ]
  for (const container of containers) {
    const status = normalizeSourceAvailability(container[key])
    if (SOURCE_AVAILABILITY_UNCOVERED.has(status)) return true
  }
  return false
}

/**
 * @param {Record<string, any>} evidence
 * @param {string} key
 * @returns {string}
 */
function missingKpiSub(evidence, key) {
  // Freshness contract R4: this card only renders for a resolved, populated daily
  // report (walk-back already happened), so a missing per-field value must show an
  // honest neutral label — never a "being-backfilled" promise on a resolved card.
  return isSourceExplicitlyUncovered(evidence, key) ? '此股未蒐集' : '本期未涵蓋'
}

/**
 * @param {Record<string, any>} evidence
 * @returns {Record<string, any> | null}
 */
function resolveExpiredReportStatistic(evidence) {
  if (
    evidence?.targetPresence !== 'eligible-source' ||
    evidence?.targetReadState?.freshness !== 'stale'
  ) {
    return null
  }
  const read = readTargetEligibility(evidence?.targetReadEvidence || {})
  return read.contributions.length === 0 &&
    read.aggregate &&
    isTargetPriceStale(read.aggregate.ageDays)
    ? read.aggregate
    : null
}

/**
 * @param {Record<string, any>} evidence
 * @returns {string}
 */
function formatTargetConsensusStrip(evidence) {
  evidence = sanitizeTargetFinancialEvidence(evidence)
  const consensus = asRecord(evidence.targetConsensus)
  const avgTarget = parseNullablePercent(consensus.avgTarget)
  if (avgTarget == null) {
    const expiredStat = resolveExpiredReportStatistic(evidence)
    if (expiredStat) {
      return [
        `目標價：${targetConsensusLabel(expiredStat)} ${formatStatisticNumber(expiredStat.value)} 元`,
        targetCompositionLabel(expiredStat),
        formatTargetPriceStaleLabel(expiredStat.ageDays),
      ]
        .filter(Boolean)
        .join(' · ')
    }
    if (
      evidence.targetPresence === 'eligible-source' &&
      evidence.targetReadState?.freshness === 'stale'
    ) {
      const days = parseNullablePercent(
        evidence.targetReadState.brokerFreshnessDays ?? evidence.targetReadState.freshnessDays
      )
      const reportDay = formatTargetReportDay(
        evidence.targetReadState.latestBrokerReportDate ?? evidence.targetReadState.latestReportDate
      )
      const staleLabel = formatTargetPriceStaleLabel(days) || '僅參考'
      const body = [
        reportDay ? `報告日 ${reportDay}` : '',
        days != null ? `距今 ${Math.max(0, Math.round(days))} 天` : '',
        staleLabel,
      ]
        .filter(Boolean)
        .join(' · ')
      return `目標價：${body}`
    }
    if (evidence.targetPresence === 'reference-only') return '目標價：報告日期不明，已留作參考'
    return isSourceExplicitlyUncovered(evidence, 'target')
      ? '目標價：此股未蒐集'
      : '目標價：本期未涵蓋'
  }

  // Label by consensus quality (G5): 單一來源 / 低覆蓋均值 / 均目標 — the strip never sells one wild
  // target or a low-coverage split mean as「均目標」, even on the stale path (B3).
  const isStatistic = consensus.source === 'aggregate'
  const label =
    targetConsensusLabel(consensus) ||
    (consensus.isSingleSource
      ? '單一來源'
      : consensus.consensusQuality === 'sparse'
        ? '低覆蓋均值'
        : '均目標')
  const composition = targetCompositionLabel(consensus)

  const formattedAvgTarget = isStatistic
    ? formatStatisticNumber(avgTarget)
    : formatEvidenceNumber(avgTarget)

  if (consensus.isStale) {
    const freshnessDays = parseNullablePercent(consensus.freshnessDays)
    const staleText =
      freshnessDays == null
        ? '過時 · 僅參考'
        : `過時 ${Math.max(0, Math.round(freshnessDays))} 天 · 僅參考`
    return isStatistic && composition
      ? `目標價：${label} ${formattedAvgTarget} · ${composition}（${staleText}）`
      : `目標價：${label} ${formattedAvgTarget}（${staleText}）`
  }

  const parts = (
    isStatistic
      ? [`${label} ${formattedAvgTarget}`, composition]
      : [composition, `${label} ${formattedAvgTarget}`]
  ).filter(Boolean)
  const currentPrice = parseNullablePercent(consensus.currentPrice)
  if (currentPrice != null) parts.push(`現價 ${formatEvidenceNumber(currentPrice)}`)
  const upside = formatSignedEvidencePct(consensus.upside)
  if (upside) parts.push(upside)
  const coverageCount = parseNullablePercent(consensus.coverageCount)
  if (!isStatistic && coverageCount != null && coverageCount > 0)
    parts.push(`${Math.round(coverageCount)} 家`)
  const excludedOutliers = parseNullablePercent(consensus.excludedOutliers)
  if (consensus.outlierRemoved && excludedOutliers != null && excludedOutliers > 0) {
    parts.push(`已剔除 ${Math.round(excludedOutliers)} 筆離群`)
  }
  if (consensus.highDispersion) parts.push('目標分歧大')
  return parts.join(' · ')
}

/**
 * @param {Record<string, any>} evidence
 * @returns {string}
 */
function formatValuationStrip(evidence) {
  const valuation = asRecord(evidence.valuation)
  const parts = []
  const per = parseNullablePercent(valuation.per)
  const perPercentile = formatEvidencePercentile(valuation.perPercentile)
  if (isPerApplicableSecurity(evidence)) {
    if (per != null && per > 0 && perPercentile) {
      parts.push(`PER ${per.toFixed(1)}（${perPercentile}）`)
    } else if (per != null && per > 0) {
      parts.push(`PER ${per.toFixed(1)}（歷史樣本不足）`)
    } else if (per != null) {
      // FinMind emits PER=0 (or negative) for loss-making / zero-EPS stocks — not a real 0.0x
      // valuation. Say 不適用 rather than fabricate 「PER 0.0」 (parity with HoldingDrillPane 本益比不適用).
      parts.push('PER 不適用')
    } else {
      parts.push('PER 缺 5y 資料')
    }
  }

  const dividendYield = parseNullablePercent(valuation.dividendYield)
  if (dividendYield != null) {
    const yieldPercentile = formatEvidencePercentile(valuation.dividendYieldPercentile)
    parts.push(
      yieldPercentile
        ? `殖利率 ${dividendYield.toFixed(1)}%（${yieldPercentile}）`
        : `殖利率 ${dividendYield.toFixed(1)}%`
    )
  }

  const pbr = parseNullablePercent(valuation.pbr)
  const pbrPercentile = formatEvidencePercentile(valuation.pbrPercentile)
  if (pbr != null && pbrPercentile) {
    parts.push(`PBR ${pbr.toFixed(2)}（${pbrPercentile}）`)
  }

  return parts.join(' · ')
}

/**
 * @param {Record<string, any>} evidence
 * @returns {string}
 */
function formatInstitutionalStreakStrip(evidence) {
  const streak = asRecord(evidence.institutionalStreak)
  const hasInstitutionalRows =
    (parseNullablePercent(streak.rowCount) != null && parseNullablePercent(streak.rowCount) > 0) ||
    Boolean(normalizeText(streak.latestDate))
  /** @type {Array<[string, number | null]>} */
  const entries = [
    ['外資', parseFormattedNumber(streak.foreignStreakDays)],
    ['投信', parseFormattedNumber(streak.trustStreakDays)],
    ['自營', parseFormattedNumber(streak.dealerStreakDays)],
  ]
  const rows = entries
    .filter(([, days]) => days != null && days !== 0)
    .map(
      ([label, days]) =>
        `${label}連 ${Math.abs(/** @type {number} */ (days))} ${/** @type {number} */ (days) > 0 ? '買' : '賣'}`
    )
  if (rows.length > 0) return rows.join(' / ')
  if (!hasInstitutionalRows) return ''
  const hasMissingActor = entries.some(([, days]) => days == null)
  return hasMissingActor ? '法人買賣超：資料不足' : '法人買賣超：無連續買賣'
}

/**
 * @param {Record<string, any> | null} evidence
 * @returns {Array<{ key: string, text: string }>}
 */
function buildFinancialEvidenceStripItems(evidence) {
  if (!evidence || typeof evidence !== 'object') return []
  return [
    { key: 'target', text: formatTargetConsensusStrip(evidence) },
    { key: 'valuation', text: formatValuationStrip(evidence) },
    { key: 'institutional', text: formatInstitutionalStreakStrip(evidence) },
  ].filter((item) => item.text)
}

/**
 * @param {unknown} value
 * @returns {Array<string>}
 */
function normalizeStringList(value) {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => {
      if (typeof item === 'string') return item.trim()
      const record = asRecord(item)
      return normalizeText(
        record.body ||
          record.summary ||
          record.reason ||
          record.title ||
          record.label ||
          record.text
      )
    })
    .filter(Boolean)
}

/**
 * @param {Array<string>} items
 * @returns {Array<string>}
 */
function uniqueStringList(items) {
  const seen = new Set()
  return items.filter((item) => {
    const key = normalizeText(item)
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * @param {Record<string, any>} dailyReport
 * @returns {Map<string, Record<string, any>>}
 */
function buildChangeMap(dailyReport) {
  const map = new Map()
  const changes = Array.isArray(dailyReport.changes) ? dailyReport.changes : []
  changes.forEach((item) => {
    const change = asRecord(item)
    const code = normalizeText(change.code || change.stockCode || change.symbol || change.ticker)
    if (code) map.set(code, change)
  })
  return map
}

/**
 * @param {Record<string, any>} record
 * @param {Record<string, any>} change
 * @returns {string}
 */
function resolveCode(record, change) {
  return normalizeText(
    record.code ||
      record.stockCode ||
      record.symbol ||
      record.ticker ||
      change.code ||
      change.stockCode
  )
}

/**
 * @param {Record<string, any>} record
 * @param {Record<string, any>} change
 * @returns {string}
 */
function resolveName(record, change) {
  return normalizeText(
    record.name ||
      record.stockName ||
      record.title ||
      change.name ||
      change.stockName ||
      change.title
  )
}

/**
 * @param {Record<string, any>} record
 * @param {Record<string, any>} change
 * @returns {number | null}
 */
function resolveChangePct(record, change) {
  return parseNullablePercent(
    record.todayPct ??
      record.today_pct ??
      record.changePct ??
      record.change_pct ??
      record.dailyChangePct ??
      record.dayChangePct ??
      change.todayPct ??
      change.today_pct ??
      change.changePct ??
      change.change_pct
  )
}

/**
 * @param {Record<string, any>} record
 * @param {Record<string, any>} change
 * @returns {number | null}
 */
function resolveTodayPct(record, change) {
  return resolveChangePct(record, change)
}

/**
 * @param {Record<string, any>} record
 * @param {Record<string, any>} change
 * @returns {number | null}
 */
function resolveTodayPnl(record, change) {
  return parseTodayPnl(
    record.todayPnl ??
      record.today_pnl ??
      record.dayPnl ??
      record.dailyPnl ??
      record.pnlToday ??
      record.dailyProfitLoss ??
      change.todayPnl ??
      change.today_pnl ??
      change.dayPnl ??
      change.dailyPnl ??
      change.pnlToday ??
      change.dailyProfitLoss
  )
}

/**
 * @param {Record<string, any>} record
 * @param {Record<string, any>} change
 * @returns {number | null}
 */
function resolveWeight(record, change) {
  return parseNullablePercent(
    record.weightPct ??
      record.weight_pct ??
      record.portfolioWeight ??
      record.weight ??
      record.allocationPct ??
      record.allocation ??
      change.weightPct ??
      change.portfolioWeight ??
      change.weight
  )
}

/**
 * @param {Record<string, any>} record
 * @param {Record<string, any>} change
 * @returns {string}
 */
function resolveIndustry(record, change) {
  return (
    normalizeText(
      record.industry ||
        record.industryName ||
        record.sector ||
        record.theme ||
        change.industry ||
        change.industryName ||
        change.sector ||
        change.theme
    ) || '未分類'
  )
}

/**
 * @param {Record<string, any>} record
 * @param {Record<string, any>} change
 * @param {Record<string, any>} dailyReport
 * @returns {string}
 */
function resolveDateLabel(record, change, dailyReport) {
  return formatDateLabel(
    record.dateLabel ??
      record.tradeDate ??
      record.tradingDate ??
      record.dataDate ??
      record.asOfDate ??
      record.date ??
      change.dateLabel ??
      change.tradeDate ??
      change.tradingDate ??
      change.dataDate ??
      change.asOfDate ??
      change.date ??
      dailyReport.date
  )
}

/**
 * @param {{
 *   todayPnl: number | null,
 *   changePct: number | null,
 *   weight: number | null,
 *   dateLabel: string,
 *   financialEvidence: Record<string, any> | null,
 * }} metrics
 * @returns {Array<{ key: string, label: string, value: string, sub: string, tone: 'pos' | 'neutral' | 'neg' }>}
 *
 * 2026-06-11: per DAILY-PAGE-DESIGN-LOCK.md §「契約 1」KPI strip 必須是
 * 「市場數據 / AI 推理證據」(外資買超 / 法人目標 / 殖利率…)，**不是**
 * 用戶帳戶指標 (今日P&L / ChgPct / 部位 / 日期)。後者是 dashboard 的事。
 *
 * 取值順序：先 financialEvidence (evidenceStrip) 拉外資 / 目標價 / 估值；
 * 證據缺漏時 cell 顯示中性的「本期未涵蓋」而不是替換成 P&L —— 寧可承認
 * 資料缺也不撒謊（freshness 契約：已 resolved 的卡片不可謊報 backfill 進行中）。
 */
function buildKpiCells({ todayPnl, changePct, weight, dateLabel, financialEvidence }) {
  let evidence = asRecord(financialEvidence)
  const cells = []

  // KPI 1 · 外資買賣超 (streak)
  const streak = asRecord(evidence.institutionalStreak)
  const foreignDays = parseFormattedNumber(streak.foreignStreakDays)
  const hasInstitutionalRows =
    (parseNullablePercent(streak.rowCount) != null && parseNullablePercent(streak.rowCount) > 0) ||
    Boolean(normalizeText(streak.latestDate))
  if (foreignDays != null && foreignDays !== 0) {
    cells.push({
      key: 'foreignStreak',
      label: foreignDays > 0 ? '外資買超' : '外資賣超',
      value: `連 ${Math.abs(Math.round(foreignDays))} ${foreignDays > 0 ? '買' : '賣'}`,
      sub: '三大法人',
      tone: foreignDays > 0 ? 'pos' : 'neg',
    })
  } else if (hasInstitutionalRows && foreignDays === 0) {
    cells.push({
      key: 'foreignStreak',
      label: '外資買賣超',
      value: '無連續',
      sub: '三大法人',
      tone: 'neutral',
    })
  } else if (hasInstitutionalRows) {
    cells.push({
      key: 'foreignStreak',
      label: '外資買賣超',
      value: '資料不足',
      sub: '三大法人',
      tone: 'neutral',
    })
  } else {
    cells.push({
      key: 'foreignStreak',
      label: '外資買賣超',
      value: '—',
      sub: missingKpiSub(evidence, 'institutional'),
      tone: 'neutral',
    })
  }

  // KPI 2 · 法人目標價 (targetConsensus)
  evidence = sanitizeTargetFinancialEvidence(evidence)
  const consensus = asRecord(evidence.targetConsensus)
  const avgTarget = parseNullablePercent(consensus.avgTarget)
  if (avgTarget != null) {
    const isStatistic = consensus.source === 'aggregate'
    const coverage = parseNullablePercent(consensus.coverageCount)
    const subParts = (
      isStatistic
        ? [targetConsensusLabel(consensus), targetCompositionLabel(consensus)]
        : [targetCompositionLabel(consensus)]
    ).filter(Boolean)
    if (!isStatistic && coverage != null && coverage > 0)
      subParts.push(`${Math.round(coverage)} 家`)
    const upside = formatSignedEvidencePct(consensus.upside)
    if (upside) subParts.push(upside)
    if (consensus.isStale) subParts.push('過時 · 僅參考')
    cells.push({
      key: 'analystTarget',
      label: '法人目標',
      value: `$${isStatistic ? formatStatisticNumber(avgTarget) : formatEvidenceNumber(avgTarget)}`,
      sub: subParts.join(' · ') || '券商共識',
      tone: 'neutral',
    })
  } else {
    const expiredStat = resolveExpiredReportStatistic(evidence)
    if (expiredStat) {
      cells.push({
        key: 'analystTarget',
        label: '法人目標',
        value: `$${formatStatisticNumber(expiredStat.value)}`,
        sub: [
          targetConsensusLabel(expiredStat),
          targetCompositionLabel(expiredStat),
          formatTargetPriceStaleLabel(expiredStat.ageDays),
        ]
          .filter(Boolean)
          .join(' · '),
        tone: 'neutral',
      })
    } else {
      const reportDay = formatTargetReportDay(
        evidence.targetReadState?.latestBrokerReportDate ??
          evidence.targetReadState?.latestReportDate
      )
      const staleLabel = formatTargetPriceStaleLabel(
        evidence.targetReadState?.brokerFreshnessDays ?? evidence.targetReadState?.freshnessDays
      )
      cells.push({
        key: 'analystTarget',
        label: '法人目標',
        value: '—',
        sub:
          evidence.targetPresence === 'eligible-source' &&
          evidence.targetReadState?.freshness === 'stale'
            ? [reportDay ? `報告日 ${reportDay}` : '', staleLabel || '過時 · 僅參考']
                .filter(Boolean)
                .join(' · ')
            : evidence.targetPresence === 'reference-only'
              ? '目前無可核對的券商共識'
              : missingKpiSub(evidence, 'target'),
        tone: 'neutral',
      })
    }
  }

  // KPI 3 · 估值 (殖利率優先 → PER fallback)
  const valuation = asRecord(evidence.valuation)
  const dividendYield = parseNullablePercent(valuation.dividendYield)
  const per = parseNullablePercent(valuation.per)
  if (dividendYield != null) {
    const yieldPercentile = formatEvidencePercentile(valuation.dividendYieldPercentile)
    cells.push({
      key: 'valuation',
      label: '殖利率',
      value: `${dividendYield.toFixed(1)}%`,
      sub: yieldPercentile || '估值依據',
      tone: 'neutral',
    })
  } else if (per != null && per > 0 && isPerApplicableSecurity(evidence)) {
    // per > 0: a loss-making stock's FinMind PER=0 falls through to the 估值 — cell below rather
    // than rendering a fabricated 「0.0」 KPI (same class as the strip fix above).
    const perPercentile = formatEvidencePercentile(valuation.perPercentile)
    cells.push({
      key: 'valuation',
      label: 'PER',
      value: per.toFixed(1),
      sub: perPercentile || '5y 樣本',
      tone: 'neutral',
    })
  } else {
    cells.push({
      key: 'valuation',
      label: '估值',
      value: '—',
      sub: missingKpiSub(evidence, 'valuation'),
      tone: 'neutral',
    })
  }

  // 故意保留 todayPnl/changePct/weight/dateLabel 參數簽名給 caller —
  // 這些值仍由 left-column 顯示（panes.jsx:1389-1412），只是不再進
  // KPI strip。
  void todayPnl
  void changePct
  void weight
  void dateLabel

  return cells
}

/**
 * @param {Record<string, any>} record
 * @param {Record<string, any>} change
 * @returns {Array<string>}
 */
function resolveTags(record, change) {
  return uniqueStringList([
    ...normalizeStringList(record.signalTags || record.tags || record.anomalyTags),
    ...normalizeStringList(change.signalTags || change.tags || change.anomalyTags),
  ])
}

/**
 * @param {Record<string, any>} record
 * @param {Record<string, any>} change
 * @returns {Record<string, any> | null}
 */
function resolveFinancialEvidence(record, change) {
  const evidence = sanitizeTargetFinancialEvidence(
    record.financialEvidence || record.evidenceStrip || change.financialEvidence,
    { code: record.code || change.code || '' }
  )
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return null

  const metadata = asRecord(evidence.metadata)
  const recordMetadata = asRecord(record.metadata)
  const changeMetadata = asRecord(change.metadata)
  const type =
    metadata.type ||
    recordMetadata.type ||
    changeMetadata.type ||
    record.type ||
    change.type ||
    record.instrumentType ||
    change.instrumentType
  const strategy =
    metadata.strategy ||
    recordMetadata.strategy ||
    changeMetadata.strategy ||
    record.strategy ||
    change.strategy
  if (!type && !strategy) return evidence

  return {
    ...evidence,
    metadata: {
      ...metadata,
      ...(type ? { type } : {}),
      ...(strategy ? { strategy } : {}),
    },
  }
}

/**
 * @param {Record<string, any>} record
 * @param {Record<string, any>} change
 * @returns {string}
 */
function resolveSignalCandidate(record, change) {
  const candidates = [
    record.signal,
    record.aiSignal,
    record.toneSignal,
    record.signalLabel,
    change.signal,
    change.aiSignal,
    change.toneSignal,
    change.signalLabel,
    change.action,
  ]
  for (const candidate of candidates) {
    const signal = normalizeStockSignalLabel(candidate)
    if (signal) return signal
  }
  return ''
}

/**
 * @param {Record<string, any>} record
 * @returns {string}
 */
function resolveRowKind(record) {
  const explicitRowKind = normalizeText(record.rowKind).toLowerCase()
  if (explicitRowKind === 'data-evidence') return explicitRowKind
  return inferRowKind(record)
}

/**
 * @param {unknown} row
 * @returns {string}
 */
function resolveAcceptedRowKind(row) {
  const record = asRecord(row)
  if (Object.keys(record).length === 0) return ''
  return resolveRowKind(record)
}

/**
 * @param {unknown} acceptedRowKinds
 * @returns {Set<string>}
 */
function buildAcceptedRowKindSet(acceptedRowKinds) {
  return new Set(
    (Array.isArray(acceptedRowKinds) ? acceptedRowKinds : DEFAULT_ACCEPTED_ROW_KINDS)
      .map((kind) => normalizeText(kind).toLowerCase())
      .filter(Boolean)
  )
}

/**
 * @param {string} rowKind
 * @returns {boolean}
 */
function isFallbackRowKind(rowKind) {
  return FALLBACK_ROW_KINDS.has(normalizeText(rowKind).toLowerCase())
}

/**
 * @param {Record<string, any>} record
 * @param {Record<string, any>} change
 * @returns {string}
 */
function resolveFallbackReason(record, change) {
  return (
    normalizeText(
      record.fallbackReason ||
        record.degradedReason ||
        record.reasonCode ||
        record.coverageStatus ||
        record.signalStatus ||
        change.fallbackReason
    ) || 'pending'
  )
}

/**
 * @param {Record<string, any>} record
 * @param {Record<string, any>} change
 * @returns {string}
 */
function resolveFallbackThesis(record, change) {
  return normalizeText(
    record.originalThesis ||
      record.thesis ||
      record.thesisStatement ||
      record.investmentThesis ||
      change.originalThesis ||
      change.thesis ||
      change.thesisStatement ||
      change.investmentThesis
  )
}

/**
 * @param {string} signal
 * @returns {'pos' | 'hot' | 'neutral' | 'warn' | 'neg'}
 */
export function resolveSignalTone(signal) {
  const text = normalizeText(signal)
  if (text.startsWith('順風')) return 'pos'
  if (text.startsWith('穩')) return 'neutral'
  // Per DAILY-PAGE-DESIGN-LOCK 契約 3 each state gets its OWN colour — they must
  // NOT collapse to one (禁用: 全黑). 熱 (overheated · 追價 caution) → cta-soft 金,
  // 逆風 (headwind) → ink 黑, 危險 (broke stop) → negative 深灰. Previously 熱 and
  // 逆風 were both lumped into 'warn' → both rendered black, so a down day where
  // every stock is 熱/逆風 went fully monochrome (the live bug the user hit).
  if (text.startsWith('熱')) return 'hot'
  if (text.startsWith('逆風')) return 'warn'
  if (text.startsWith('危險')) return 'neg'
  if (text.startsWith('AI 分析失敗')) return 'warn'
  return 'neutral'
}

/**
 * @param {number} todayPct
 * @returns {string}
 */
export function resolveLegacyMissingAiSignal(todayPct) {
  // Classify the tone AND render the magnitude from the SAME rounded value. Deriving the ±1% band from
  // the raw todayPct while rounding the shown magnitude independently made the boundary self-contradict:
  // raw 0.996 fell in the 平盤 branch yet toFixed(2) shows "1.00" → "平盤 1.00%", while a +1.004 sibling
  // shows the identical "1.00%" as "順風 +1.00%". Rounding first makes 0.996 read "順風 +1.00%" too, and a
  // value that rounds to zero renders "0.00%" not a misleading signed "-0.00%" (JS `(-0).toFixed(2)` is
  // "0.00").
  const shown = Number(todayPct.toFixed(2))
  if (shown >= 1) return `順風 +${shown.toFixed(2)}% · 沒有個股 AI 判定`
  if (shown <= -1) return `逆風 ${shown.toFixed(2)}% · 沒有個股 AI 判定`
  return `平盤 ${shown.toFixed(2)}% · 沒有個股 AI 判定`
}

/**
 * Signed today-% text for the breakdown card's KPI meta stat. Rounds to the displayed precision FIRST so a
 * value that rounds to zero never renders a misleading signed "-0.00%" (a red loss on an effectively-flat
 * mover). Per the file's W1-D-sign convention a zero magnitude is non-negative → "+0.00%"; genuine
 * magnitudes keep their real sign. (The mobile small-row and evidence prose route through the shared
 * dailyReportHelpers.formatSignedPct — that helper + its other consumers are the SWEEP-38 canonical fix.)
 * @param {unknown} value
 * @returns {string}
 */
export function formatBreakdownTodayPct(value) {
  const number = parseNullablePercent(value)
  if (number == null) return '—'
  const rounded = Number(number.toFixed(2))
  return `${rounded < 0 ? '-' : '+'}${Math.abs(rounded).toFixed(2)}%`
}

/**
 * pos/neg tone class (space-prefixed, for direct className concat) for the breakdown today-% KPI, derived
 * from the ROUNDED value so a value that rounds to zero reads non-negative (pos), never a red "-0.00%".
 * @param {unknown} value
 * @returns {string}
 */
export function resolveBreakdownTodayPctToneClass(value) {
  const number = parseNullablePercent(value)
  if (number == null) return ''
  return Number(number.toFixed(2)) < 0 ? ' neg' : ' pos'
}

/**
 * @param {string} signal
 * @returns {boolean}
 */
function isTailwindSignal(signal) {
  return normalizeText(signal).startsWith('順風')
}

/**
 * @param {string} signal
 * @returns {boolean}
 */
function isHeadwindSignal(signal) {
  const text = normalizeText(signal)
  return text.startsWith('逆風') || text.startsWith('危險')
}

/**
 * @param {Array<string>} tags
 * @returns {boolean}
 */
function tagsContainAnomaly(tags) {
  return tags.some((tag) => {
    const normalized = tag.toLowerCase()
    return ANOMALY_MARKERS.some((marker) => normalized.includes(marker.toLowerCase()))
  })
}

/**
 * @param {Record<string, any>} record
 * @param {Record<string, any>} change
 * @param {Array<string>} keys
 * @returns {boolean | null}
 */
function resolveBooleanFlag(record, change, keys) {
  for (const source of [record, change]) {
    for (const key of keys) {
      const value = source[key]
      if (typeof value === 'boolean') return value
      if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase()
        if (['true', '1', 'yes', 'y'].includes(normalized)) return true
        if (['false', '0', 'no', 'n'].includes(normalized)) return false
      }
    }
  }
  return null
}

/**
 * @param {Record<string, any>} event
 * @param {string} code
 * @param {string} name
 * @returns {boolean}
 */
function eventMatchesStock(event, code, name) {
  const candidates = [
    event.code,
    event.stockCode,
    event.symbol,
    event.ticker,
    event.name,
    event.stockName,
    event.title,
  ]

  if (Array.isArray(event.stocks)) {
    event.stocks.forEach((stock) => {
      if (typeof stock === 'string') {
        candidates.push(stock)
        return
      }
      const record = asRecord(stock)
      candidates.push(record.code, record.stockCode, record.name, record.stockName, record.label)
    })
  }

  return candidates
    .map(normalizeText)
    .filter(Boolean)
    .some(
      (candidate) =>
        candidate === code || candidate.includes(code) || (name && candidate.includes(name))
    )
}

/**
 * @param {Record<string, any>} dailyReport
 * @param {string} code
 * @param {string} name
 * @returns {Array<string>}
 */
function resolveEventEvidence(dailyReport, code, name) {
  const correlations = Array.isArray(dailyReport.eventCorrelations)
    ? dailyReport.eventCorrelations
    : []
  return correlations
    .map(asRecord)
    .filter((event) => eventMatchesStock(event, code, name))
    .map((event) =>
      normalizeText(
        event.evidence ||
          event.summary ||
          event.reason ||
          event.impact ||
          event.title ||
          event.description
      )
    )
    .filter(Boolean)
}

/**
 * @param {Record<string, any>} record
 * @param {Record<string, any>} change
 * @param {Record<string, any>} dailyReport
 * @param {string} code
 * @param {string} name
 * @param {number | null} todayPct
 * @param {number | null} weight
 * @returns {Array<string>}
 */
function resolveEvidenceBullets(record, change, dailyReport, code, name, todayPct, weight) {
  const explicit = [
    ...normalizeStringList(record.evidenceBullets || record.evidence || record.reasons),
    ...normalizeStringList(change.evidenceBullets || change.evidence || change.reasons),
    ...resolveEventEvidence(dailyReport, code, name),
  ]

  const fallback = [
    todayPct == null ? '' : `今日走勢 ${formatPct(todayPct)}`,
    weight == null ? '' : `組合權重 ${formatWeight(weight)}`,
    normalizeText(record.thesis || change.thesis || record.industry || change.industry) ||
      '本期沒有 AI 拆解',
  ].filter(Boolean)

  return uniqueStringList([...explicit, ...fallback].filter(Boolean)).slice(0, 3)
}

/**
 * @param {Record<string, any>} record
 * @param {Record<string, any>} change
 * @param {string} signal
 * @param {string} name
 * @returns {string}
 */
function resolveVerdict(record, change, signal, name) {
  if (isFallbackRowKind(resolveRowKind(record))) {
    const thesis = resolveFallbackThesis(record, change)
    if (thesis) return thesis
  }
  const explicit = normalizeText(
    record.lead ||
      record.leadText ||
      record.analysisLead ||
      change.lead ||
      change.leadText ||
      change.analysisLead ||
      record.aiJudgment ||
      record.verdict ||
      record.judgment ||
      record.summary ||
      record.reason ||
      change.aiJudgment ||
      change.verdict ||
      change.judgment ||
      change.summary ||
      change.reason ||
      change.note
  )
  if (explicit) return resolveStoredDailyCopy(explicit)
  if (signal === STOCK_SIGNAL_BATCH_FAILED_LABEL) return STOCK_SIGNAL_BATCH_FAILED_VERDICT
  if (signal === STOCK_SIGNAL_PENDING_LABEL) return STOCK_SIGNAL_PENDING_VERDICT
  return `${name || '這檔'} 今天先照原 thesis 檢查。`
}

/**
 * @param {Record<string, any>} record
 * @param {Record<string, any>} change
 * @param {string} signal
 * @param {string} name
 * @returns {string}
 */
function resolveVerdictLine(record, change, signal, name) {
  if (isFallbackRowKind(resolveRowKind(record))) {
    return (
      resolveStoredDailyCopy(
        normalizeText(record.verdictLine || record.tail || record.conclusionLine)
      ) || '本期沒有 AI 判定。'
    )
  }
  if (signal === STOCK_SIGNAL_PENDING_LABEL) {
    return (
      resolveStoredDailyCopy(
        normalizeText(
          record.verdictLine ||
            record.tail ||
            record.tailLine ||
            record.conclusionLine ||
            change.verdictLine ||
            change.tail ||
            change.tailLine ||
            change.conclusionLine
        )
      ) || STOCK_SIGNAL_PENDING_LINE
    )
  }
  // 2026-06-09 dogfood fix · user-reported v2 spec mismatch:
  // The old fallback echoed `${signal}` and `${name}` into the verdict
  // tail ("結論：[signal]，[name] 明天先看原 thesis 是否延續。"). The
  // heading then read "AI 判定為 [word]，結論：[signal]，[name] 明天先看
  // 原 thesis 是否延續。" — the verdict word, the full signal, and the
  // stock name all appeared twice (once in the meta column, again echoed
  // in the heading). v2 ref impl (docs/design-handoff/.../v2/panes.jsx:855)
  // expects `tail` to be a specific editorial narrative (e.g.
  // "，散熱題材一日噴 5%，留意尾盤鎖定。"). When the AI did not produce
  // one, return empty so the heading renders cleanly as "AI 判定為 [word]。"
  // without the redundant echo.
  return resolveStoredDailyCopy(
    normalizeText(
      record.verdictLine ||
        record.tail ||
        record.tailLine ||
        record.conclusionLine ||
        change.verdictLine ||
        change.tail ||
        change.tailLine ||
        change.conclusionLine
    )
  )
}

/**
 * @param {Record<string, any>} record
 * @param {Record<string, any>} change
 * @returns {string}
 */
function resolvePullquote(record, change) {
  return normalizeText(
    record.pullquote ||
      record.pullQuote ||
      record.quote ||
      record.aiQuote ||
      change.pullquote ||
      change.pullQuote ||
      change.quote ||
      change.aiQuote
  )
}

/**
 * @param {Array<unknown>} holdings
 * @param {unknown} dailyReport
 * @returns {Array<{
 *   id: string,
 *   code: string,
 *   name: string,
 *   industry: string,
 *   signal: string,
 *   tone: 'pos' | 'neutral' | 'warn' | 'neg',
 *   todayPct: number | null,
 *   changePct: number | null,
 *   todayPnl: number | null,
 *   weight: number | null,
 *   dateLabel: string,
 *   kpiCells: Array<{ key: string, label: string, value: string, tone: 'pos' | 'neutral' | 'neg' }>,
 *   tags: Array<string>,
 *   verdict: string,
 *   verdictLine: string,
 *   pullquote: string,
 *   evidenceBullets: Array<string>,
 *   financialEvidence: Record<string, any> | null,
 *   anomaly: boolean,
 *   tailwind: boolean,
 *   headwind: boolean,
 *   rowKind: string,
 *   hasFallback: boolean,
 *   fallbackReason: string,
 *   tier: string,
 *   hasDataOnlyMarker: boolean,
 * }>}
 */
export function normalizeStockBreakdownRows(holdings, dailyReport) {
  const report = asRecord(dailyReport)
  const reportTier = getReportUsableTier(report)
  const changeMap = buildChangeMap(report)
  const explicitRows = Array.isArray(report.stockBreakdownRows) ? report.stockBreakdownRows : null
  const safeHoldings = explicitRows || (Array.isArray(holdings) ? holdings : [])

  return safeHoldings.map((holding, index) => {
    const record = asRecord(holding)
    const provisionalCode = normalizeText(
      record.code || record.stockCode || record.symbol || record.ticker
    )
    const change = provisionalCode ? asRecord(changeMap.get(provisionalCode)) : {}
    const code = resolveCode(record, change) || `stock-${index + 1}`
    const name = resolveName(record, change) || code
    const industry = resolveIndustry(record, change)
    const rowKind = resolveRowKind(record)
    const hasFallback = isFallbackRowKind(rowKind)
    const signalStatus = normalizeText(record.signalStatus || change.signalStatus)
    const aiStatus = normalizeText(record.aiStatus || change.aiStatus || signalStatus)
    const isLegacyMissingAi = signalStatus === 'legacy-missing-ai'
    const isNoSignalForThisStock = aiStatus === 'no-signal-for-this-stock'
    const isAiBatchFailed = aiStatus === 'ai-batch-failed' || signalStatus === 'ai-batch-failed'
    const resolvedSignal = hasFallback ? '' : resolveSignalCandidate(record, change)
    const todayPct = resolveTodayPct(record, change)
    const changePct = resolveChangePct(record, change)
    const todayPnl = resolveTodayPnl(record, change)
    const weight = resolveWeight(record, change)
    const dateLabel = resolveDateLabel(record, change, report)
    let signal
    if (resolvedSignal) {
      signal = resolvedSignal
    } else if (isAiBatchFailed) {
      // AI 分析失敗 stays all-warn (intentional) — a hard error, not "pending".
      signal = STOCK_SIGNAL_BATCH_FAILED_LABEL
    } else if ((isLegacyMissingAi || isNoSignalForThisStock || hasFallback) && todayPct != null) {
      // No genuine AI signal yet (legacy-missing / no-signal / fallback / error
      // row) but we DO know today's move. Colour the row by that move instead of
      // flattening every stock to neutral grey — otherwise 個股拆解 renders
      // monochrome and DAILY-PAGE-DESIGN-LOCK 契約 2's per-state 4px left-border
      // bar carries no signal. up(≥+1%)→順風(pos/橘) · down(≤-1%)→逆風(warn/黑) ·
      // flat(±1%)→平盤(neutral/灰). The `· 沒有個股 AI 判定` suffix keeps it honest that
      // the row has no AI verdict (per accuracyGate). Previously the
      // `!hasFallback` guard excluded fallback/error rows here, dumping every one
      // to the pending label below → all neutral → all grey (the live bug).
      signal = resolveLegacyMissingAiSignal(todayPct)
    } else {
      // Genuinely no basis to colour (no AI signal AND no today-pct).
      signal = STOCK_SIGNAL_PENDING_LABEL
    }
    const tone = resolveSignalTone(signal)
    const tags = resolveTags(record, change)
    const financialEvidence = resolveFinancialEvidence(record, change)
    const explicitAnomaly = resolveBooleanFlag(record, change, [
      'isAnomaly',
      'anomaly',
      'todayAnomaly',
    ])
    const explicitTailwind = resolveBooleanFlag(record, change, ['isTailwind', 'tailwind'])
    const explicitHeadwind = resolveBooleanFlag(record, change, ['isHeadwind', 'headwind'])
    const anomaly =
      explicitAnomaly ??
      (hasFallback || (todayPct != null && Math.abs(todayPct) >= 3) || tagsContainAnomaly(tags))
    const hasDataOnlyMarker =
      reportTier === DAILY_REPORT_USABLE_TIER.DATA_ONLY ||
      (!resolvedSignal && rowKind === 'data-evidence')

    return {
      id: normalizeText(record.id || change.id) || `${code}-${index}`,
      code,
      name,
      industry,
      signal,
      tone,
      todayPct,
      changePct,
      todayPnl,
      weight,
      dateLabel,
      kpiCells: buildKpiCells({ todayPnl, changePct, weight, dateLabel, financialEvidence }),
      tags,
      verdict: resolveVerdict(record, change, signal, name),
      verdictLine: resolveVerdictLine(record, change, signal, name),
      pullquote: resolvePullquote(record, change),
      evidenceBullets: resolveEvidenceBullets(record, change, report, code, name, todayPct, weight),
      financialEvidence,
      anomaly,
      tailwind: explicitTailwind ?? isTailwindSignal(signal),
      headwind: explicitHeadwind ?? isHeadwindSignal(signal),
      rowKind,
      hasFallback,
      fallbackReason: hasFallback ? resolveFallbackReason(record, change) : '',
      tier: hasDataOnlyMarker ? DAILY_REPORT_USABLE_TIER.DATA_ONLY : reportTier,
      hasDataOnlyMarker,
    }
  })
}

/**
 * Describe collapsed rows using actual anomaly/move/missing counts instead of
 * claiming every hidden row matched expectations with no movement.
 *
 * @param {Array<{ anomaly?: boolean, todayPct?: number | null }>} collapsedRows
 * @param {'all' | 'anomaly' | 'tailwind' | 'headwind'} filterKey
 * @returns {string}
 */
export function describeCollapsedRows(collapsedRows, filterKey) {
  const rows = Array.isArray(collapsedRows) ? collapsedRows : []
  let anomalyCount = 0
  let upCount = 0
  let downCount = 0
  let flatCount = 0
  let missingPctCount = 0

  for (const row of rows) {
    if (row?.anomaly === true) anomalyCount += 1
    const pct = toNullableNumber(row?.todayPct)
    if (pct == null) missingPctCount += 1
    else if (pct > 0) upCount += 1
    else if (pct < 0) downCount += 1
    else flatCount += 1
  }

  const prefix =
    filterKey === 'tailwind'
      ? '不在「順風」分類'
      : filterKey === 'headwind'
        ? '不在「逆風」分類'
        : '未列入「今日異常」'
  const anomalyPart =
    filterKey !== 'anomaly' && anomalyCount > 0 ? `含 ${anomalyCount} 檔今日異常` : ''
  const movementPart = [
    upCount > 0 ? `${upCount} 檔上漲` : '',
    downCount > 0 ? `${downCount} 檔下跌` : '',
    flatCount > 0 ? `${flatCount} 檔平盤` : '',
  ]
    .filter(Boolean)
    .join('、')
  const missingPart = missingPctCount > 0 ? `${missingPctCount} 檔缺少漲跌資料` : ''
  const parts = [anomalyPart, movementPart, missingPart].filter(Boolean)

  return parts.length > 0 ? `${prefix}：${parts.join('，')}。` : `${prefix}。`
}

/**
 * @param {Array<ReturnType<typeof normalizeStockBreakdownRows>[number]>} rows
 * @param {'all' | 'anomaly' | 'tailwind' | 'headwind'} filterKey
 * @returns {Array<ReturnType<typeof normalizeStockBreakdownRows>[number]>}
 */
function filterRows(rows, filterKey) {
  if (filterKey === 'all') return rows
  if (filterKey === 'tailwind') return rows.filter((row) => row.tailwind)
  if (filterKey === 'headwind') return rows.filter((row) => row.headwind)
  return rows.filter((row) => row.anomaly)
}

/**
 * @param {ReturnType<typeof normalizeStockBreakdownRows>[number]} row
 * @returns {number}
 */
function getMobilePriorityScore(row) {
  let score = 0
  if (normalizeText(row.signal).startsWith('危險') || row.tone === 'neg') score += 500
  if (row.anomaly) score += 300
  if (row.headwind || row.tone === 'warn' || row.tone === 'hot') score += 120
  if (row.tailwind) score += 60

  const absChange = Math.abs(parseNullablePercent(row.changePct ?? row.todayPct) ?? 0)
  return score + Math.min(absChange, 20)
}

/**
 * @param {Array<ReturnType<typeof normalizeStockBreakdownRows>[number]>} rows
 * @returns {Array<ReturnType<typeof normalizeStockBreakdownRows>[number]>}
 */
function orderRowsForMobilePriority(rows) {
  return rows
    .map((row, index) => ({
      row,
      index,
      score: getMobilePriorityScore(row),
    }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((item) => item.row)
}

/**
 * @param {{
 *   holdings?: Array<unknown>,
 *   dailyReport?: Record<string, any> | null,
 *   reportDay?: string | null,
 *   viewMode?: string,
 *   acceptedRowKinds?: Array<string>,
 * }} props
 */
export function StockBreakdownSection({
  holdings = [],
  dailyReport = null,
  // M/D of a report older than the last trading day; null for the current one.
  reportDay = null,
  viewMode = 'retail',
  focusedStockCode = null,
  acceptedRowKinds = DEFAULT_ACCEPTED_ROW_KINDS,
}) {
  const [filterKey, setFilterKey] = useState('anomaly')
  const [expanded, setExpanded] = useState(false)
  // B-NEW-004 (Wave 4c-2): mobile-only "show top 3 first" state.
  // Desktop callers never see the toggle because `isMobile` is false,
  // so the entire list renders just like before. On mobile, the
  // toggle defaults to closed (show 3) — flipping it reveals every
  // row in the current filter. The state stores the filter key the
  // user expanded under (or `null` for collapsed), so switching the
  // chip filter automatically re-collapses without a setState-in-
  // effect cascade (banned per `eslint-plugin-codebase-rules
  // no-setstate-in-render`).
  const [mobileShowAllFor, setMobileShowAllFor] = useState(/** @type {string | null} */ (null))
  const mobileShowAll = mobileShowAllFor === filterKey
  const isMobile = useIsMobile()
  const report = asRecord(dailyReport)
  const acceptedExplicitRows = useMemo(() => {
    const explicitRows = Array.isArray(report.stockBreakdownRows) ? report.stockBreakdownRows : []
    const acceptedRowKindSet = buildAcceptedRowKindSet(acceptedRowKinds)
    return explicitRows.filter((row) => acceptedRowKindSet.has(resolveAcceptedRowKind(row)))
  }, [acceptedRowKinds, report])
  const acceptedDailyReport = useMemo(
    () => ({
      ...report,
      stockBreakdownRows: acceptedExplicitRows,
    }),
    [acceptedExplicitRows, report]
  )
  const canRenderStockBreakdown =
    acceptedExplicitRows.length > 0 && isUsableDailyReport(report, 'data-only')
  const validCount = countAcceptedStockSignalRows(report, acceptedRowKinds)
  const rows = useMemo(
    () =>
      canRenderStockBreakdown ? normalizeStockBreakdownRows(holdings, acceptedDailyReport) : [],
    [acceptedDailyReport, canRenderStockBreakdown, holdings]
  )
  const counts = useMemo(
    () => ({
      all: rows.length,
      anomaly: rows.filter((row) => row.anomaly).length,
      tailwind: rows.filter((row) => row.tailwind).length,
      headwind: rows.filter((row) => row.headwind).length,
    }),
    [rows]
  )
  const normalizedFocusCode = String(focusedStockCode || '')
    .trim()
    .toUpperCase()
  const focusedRow = useMemo(() => {
    if (!normalizedFocusCode) return null
    return (
      rows.find(
        (row) =>
          String(row?.code || '')
            .trim()
            .toUpperCase() === normalizedFocusCode
      ) || null
    )
  }, [normalizedFocusCode, rows])
  // A7 deep-link consumer: if the focused stock is filtered out by the
  // current chip, derive '全部' as effective filter so the row is guaranteed
  // visible — without calling setState in an effect (per react-hooks rule).
  // Per Codex Round 5 hardening in 2026-05-10 audit.
  const focusOverridesFilter = useMemo(() => {
    if (!focusedRow) return false
    return filterRows([focusedRow], filterKey).length === 0
  }, [filterKey, focusedRow])
  const effectiveFilterKey = focusOverridesFilter ? 'all' : filterKey
  const filteredRows = useMemo(
    () => filterRows(rows, effectiveFilterKey),
    [effectiveFilterKey, rows]
  )
  const mobileOrderedRows = useMemo(
    () => (isMobile ? orderRowsForMobilePriority(filteredRows) : filteredRows),
    [filteredRows, isMobile]
  )
  const filteredIds = useMemo(() => new Set(filteredRows.map((row) => row.id)), [filteredRows])
  const collapsedRows = rows.filter((row) => !filteredIds.has(row.id))
  // B-NEW-004 R2 (Codex Wave 4c-2 R1 P2): single source of truth for
  // which rows actually render on mobile. The toggle button below
  // derives its visibility + count from this so a focused-row
  // deep-link that pulls a row above the slice into view doesn't
  // leave the toggle reading "看其他 4 檔" while only 3 are hidden,
  // nor a no-op "show all" button when all rows are already visible.
  const mobileVisibleRows = useMemo(() => {
    if (!isMobile) return filteredRows
    if (mobileShowAll) return mobileOrderedRows
    return mobileOrderedRows.filter(
      (row, idx) =>
        idx < MOBILE_DEFAULT_VISIBLE_COUNT || (focusedRow != null && row.id === focusedRow.id)
    )
  }, [filteredRows, focusedRow, isMobile, mobileOrderedRows, mobileShowAll])
  const mobileHiddenCount = filteredRows.length - mobileVisibleRows.length
  const focusedCardRef = useRef(/** @type {HTMLElement | null} */ (null))
  // 2026-06-10 user-reported scroll lock at expandedStock=3017: the previous
  // dependency `[focusedRow]` re-fires every render because `focusedRow` is a
  // fresh object reference from useMemo when `rows` rebuilds; each re-fire
  // calls `scrollIntoView({behavior:'smooth'})` and the browser cancels the
  // user's in-flight wheel events to restart the smooth scroll, producing the
  // "mouse can't scroll" feeling. Two fixes per Qwen R0 consensus:
  //   1. Depend on `normalizedFocusCode` (stable string) so the effect only
  //      runs when the URL-driven focus actually changes, not on every render.
  //   2. Skip the scroll when the card is already on screen — avoids layout
  //      thrashing on the same focus and gives the user back full wheel
  //      control immediately after the initial scroll lands.
  useEffect(() => {
    if (!normalizedFocusCode || !focusedCardRef.current) return
    if (typeof focusedCardRef.current.scrollIntoView !== 'function') return
    const rect = focusedCardRef.current.getBoundingClientRect()
    const inView = rect.top >= 0 && rect.bottom <= window.innerHeight
    if (inView) return
    focusedCardRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [normalizedFocusCode])

  if (!isViewModeEnabled('showHoldingsRows', viewMode)) return null
  if (!canRenderStockBreakdown) return null

  return (
    <section
      className="stock-breakdown-section"
      data-testid="stock-breakdown-section"
      data-view-mode={viewMode}
      aria-labelledby="stock-breakdown-title"
    >
      <div className="stock-breakdown-head">
        <div>
          <div className="caps stock-breakdown-kicker">個股拆解</div>
          <h3 id="stock-breakdown-title" className="serif stock-breakdown-title">
            {reportDay ? `${reportDay} 真正需要看的股票` : '今天真正需要看的股票'}
          </h3>
          {validCount === 0 ? (
            // Data for the resolved trading day is present; only the AI scoring is
            // pending. Label that honestly — the resolved-day data is present.
            <div className="stock-breakdown-kicker">沒有個股 AI 判定</div>
          ) : null}
        </div>
        <div className="stock-breakdown-filter-row" role="tablist" aria-label="個股拆解篩選">
          {FILTERS.map((filter) => {
            const selected = filter.key === filterKey
            return (
              <button
                key={filter.key}
                type="button"
                role="tab"
                aria-selected={selected ? 'true' : 'false'}
                className={`stock-breakdown-filter-chip${selected ? ' is-selected' : ''}`}
                data-testid={`stock-breakdown-filter-chip-${filter.key}`}
                onClick={() => setFilterKey(/** @type {typeof filterKey} */ (filter.key))}
              >
                <span>{filter.label}</span>
                <span className="num stock-breakdown-filter-count">{counts[filter.key]}</span>
              </button>
            )
          })}
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="stock-breakdown-empty" data-testid="stock-breakdown-empty">
          這份報告沒有可拆解的個股
        </div>
      ) : (
        <>
          {filteredRows.length === 0 ? (
            // Per panes.jsx canonical empty-state copy + BG audit
            // wf_9535e63d HIGH-visibility typo finding (`本筆刻` → `本時刻`,
            // but actually canonical is the editorial line below).
            <div className="stock-breakdown-empty" data-testid="stock-breakdown-filter-empty">
              這個分類今天沒有異動 — 切換上方標籤看其他。
            </div>
          ) : (
            <div className="stock-breakdown-card-list">
              {mobileVisibleRows.map((row) => {
                const displayRows = isMobile ? mobileOrderedRows : filteredRows
                const index = displayRows.indexOf(row)
                const isFocused = focusedRow?.id === row.id
                const financialEvidenceItems = buildFinancialEvidenceStripItems(
                  row.financialEvidence
                )
                const aiHeadingLabel =
                  row.hasFallback || row.hasDataOnlyMarker ? '資料狀態' : 'AI 判斷'
                return (
                  <article
                    key={row.id}
                    ref={isFocused ? focusedCardRef : undefined}
                    className={`stock-breakdown-card${isFocused ? ' is-focused' : ''}`}
                    data-testid="stock-breakdown-card"
                    data-tone={row.tone}
                    data-anomaly={row.anomaly ? 'true' : 'false'}
                    data-focused={isFocused ? 'true' : undefined}
                  >
                    {/*
                      v2 spec layout (docs/design-handoff/2026-06-09設計交接檔/
                      project/v2/panes.jsx:660-730):
                        LEFT meta column (210px)   |  RIGHT body column (1fr)
                        ----------------------------+--------------------------
                        0X · {code}                |  AI 判定為 {word}{tail}
                        {name · big serif}         |  {lead paragraph · serif}
                        {signal · Caps · tone}     |  evidence strip (optional)
                        ─────────────────          |  tags row (optional)
                        今日 {todayPct}%           |  3-col KPIS strip
                          /權重 {weight}%          |
                        (fallback / data-only chip
                         go below in the meta
                         column so the source-state
                         hint reads as a status
                         badge instead of polluting
                         the body flow — Qwen R3 #5)
                    */}
                    <div className="stock-breakdown-card-meta">
                      <div className="stock-breakdown-ord-row">
                        <span className="num">{String(index + 1).padStart(2, '0')}</span>
                        <span className="num stock-breakdown-code">{row.code}</span>
                      </div>
                      <div
                        className="serif stock-breakdown-name"
                        data-testid="stock-breakdown-name"
                      >
                        {row.name}
                      </div>
                      <div
                        className="caps stock-breakdown-signal"
                        data-testid="stock-breakdown-signal"
                      >
                        <span className="stock-breakdown-anomaly-dot" aria-hidden="true" />
                        {row.signal}
                      </div>
                      <div
                        className="stock-breakdown-meta-stats"
                        data-testid="stock-breakdown-meta-stats"
                      >
                        <div className="stock-breakdown-meta-stat">
                          <div className="caps">今日</div>
                          <div
                            className={`num stock-breakdown-meta-stat-value${resolveBreakdownTodayPctToneClass(
                              row.todayPct
                            )}`}
                          >
                            {formatBreakdownTodayPct(row.todayPct)}
                          </div>
                        </div>
                        <div className="stock-breakdown-meta-stat">
                          <div className="caps">權重</div>
                          <div className="num stock-breakdown-meta-stat-value">
                            {/* 2026-06-11: left-meta weight now uses
                                formatWeight so 0.28 → "28%" matches
                                panes.jsx:1410 ({stock.weight}%). Prior
                                code rendered "0.3%" for the same input,
                                another DESIGN-LOCK §「契約 2」-adjacent
                                drift exposed by removing the now-correct
                                KPI cell formatter. */}
                            {formatWeight(row.weight)}
                          </div>
                        </div>
                      </div>
                      {row.industry ? (
                        <div
                          className="caps stock-breakdown-industry"
                          data-testid="stock-breakdown-industry"
                        >
                          {row.industry}
                        </div>
                      ) : null}
                      {row.hasFallback ? (
                        <div
                          className="stock-breakdown-source-chip"
                          data-testid="stock-breakdown-fallback-chip"
                        >
                          {`FinMind 本期未涵蓋（reason: ${row.fallbackReason}）`}
                        </div>
                      ) : null}
                      {row.hasDataOnlyMarker ? (
                        <div
                          className="stock-breakdown-source-chip stock-breakdown-data-only-chip"
                          data-testid="stock-breakdown-data-only-chip"
                        >
                          資料證據
                        </div>
                      ) : null}
                    </div>
                    <div className="stock-breakdown-card-body">
                      <h4
                        className="serif stock-breakdown-ai-heading"
                        data-testid="stock-breakdown-verdict-heading"
                      >
                        {aiHeadingLabel === 'AI 判斷' &&
                        row.signal !== STOCK_SIGNAL_PENDING_LABEL ? (
                          <>
                            {/* "AI 判定為" lead-in removed 2026-06-11 (user: 冗詞 —
                                every card repeated it). Heading now opens directly
                                with the colour-coded verdict word + tail. */}
                            <span
                              className="stock-breakdown-verdict-word"
                              data-testid="stock-breakdown-verdict-word"
                            >
                              {/* First token of signal ("穩 · 順風" → "穩"); the
                                  full signal still shows once in the meta Caps
                                  below, so this slot reads as the v2-spec
                                  「AI 判定為[word]」 lead-in (panes.jsx:707-709).
                                  Promoting verdict word to a dedicated schema
                                  column is a backend follow-up. */}
                              {String(row.signal || '')
                                .split(/[ ·]+/)
                                .filter(Boolean)[0] || row.signal}
                            </span>
                            {/* PR #420 + Qwen R0 mitigation: when the AI did
                                not emit a structured tail, omit punctuation
                                entirely (match v2 ref impl
                                docs/design-handoff/.../v2/panes.jsx:1418-1430
                                — no implicit period). Rendering "[word]。" is
                                less honest than "[word]" because it implies
                                a complete sentence. */}
                            {row.verdictLine ? (
                              <span className="stock-breakdown-verdict-tail">
                                ，{row.verdictLine}
                              </span>
                            ) : null}
                          </>
                        ) : (
                          /* Fallback / data-only / pending rows render the
                             plain heading label without echoing the signal
                             — the signal already appears once in the meta
                             Caps below, and echoing a placeholder verdict reads
                             as nonsense (the AI hasn't decided). */
                          aiHeadingLabel
                        )}
                      </h4>
                      <p
                        className="serif stock-breakdown-ai-body"
                        data-testid="stock-breakdown-lead"
                      >
                        {/* Per DAILY-PAGE-DESIGN-LOCK §「契約 4」 + canonical
                            panes.jsx:842/856/870 the lead wraps numbers /
                            action keywords in <em> highlights ("強調字重 +
                            顏色"). We render Markdown-style **bold** as
                            <em class="lead-em"> via a lexical safe parser
                            — NEVER dangerouslySetInnerHTML so AI-generated
                            strings cannot inject HTML / scripts. Plain
                            strings without `**` render verbatim (backward
                            compat). */}
                        {renderLeadWithEmphasis(row.verdict)}
                      </p>
                      {financialEvidenceItems.length > 0 ? (
                        <div
                          className="stock-breakdown-evidence-strip"
                          data-testid="stock-breakdown-evidence-strip"
                          aria-label="金融證據"
                        >
                          {financialEvidenceItems.map((item) => (
                            <span
                              key={`${row.id}-${item.key}`}
                              className="stock-breakdown-evidence-chip"
                            >
                              {item.text}
                            </span>
                          ))}
                        </div>
                      ) : null}
                      {row.tags.length > 0 ? (
                        <div className="stock-breakdown-tag-row" aria-label="個股標籤">
                          {row.tags.map((tag) => (
                            <span key={`${row.id}-tag-${tag}`} className="stock-breakdown-tag">
                              {tag}
                            </span>
                          ))}
                        </div>
                      ) : null}
                      <div
                        className="stock-breakdown-kpi-grid"
                        data-testid="stock-breakdown-kpi-grid"
                      >
                        {/* 2026-06-11 per DAILY-PAGE-DESIGN-LOCK §「契約 1」:
                            KPI strip = 3 cells of {lbl, val, sub} 市場數據類
                            (外資買賣超 / 法人目標 / 估值). The previous code
                            here whitelisted {todayPnl, changePct, weight},
                            which is wrong category per panes.jsx:843-846 —
                            those are user-account metrics that belong in the
                            card's LEFT column, not in the AI evidence strip.
                            Locked by tests/design-fidelity/daily.test.jsx. */}
                        {row.kpiCells.slice(0, 3).map((cell) => (
                          <div
                            key={`${row.id}-kpi-${cell.key}`}
                            className="stock-breakdown-kpi-cell"
                            data-testid="stock-breakdown-kpi-cell"
                            data-kpi-key={cell.key}
                            data-tone={cell.tone}
                          >
                            <div
                              className="caps stock-breakdown-kpi-label"
                              data-kpi-label={cell.label}
                            >
                              {cell.label}
                            </div>
                            <div className="num stock-breakdown-kpi-value">{cell.value}</div>
                            {cell.sub ? (
                              <div className="stock-breakdown-kpi-sub" data-kpi-sub={cell.sub}>
                                {cell.sub}
                              </div>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    </div>
                  </article>
                )
              })}
              {isMobile && !mobileShowAll && mobileHiddenCount > 0 ? (
                <button
                  type="button"
                  className="stock-breakdown-toggle"
                  data-testid="stock-breakdown-mobile-show-all"
                  onClick={() => setMobileShowAllFor(filterKey)}
                >
                  看其他 {mobileHiddenCount} 檔 ↓
                </button>
              ) : null}
              {isMobile && mobileShowAll && filteredRows.length > MOBILE_DEFAULT_VISIBLE_COUNT ? (
                <button
                  type="button"
                  className="stock-breakdown-toggle"
                  data-testid="stock-breakdown-mobile-show-fewer"
                  onClick={() => setMobileShowAllFor(null)}
                >
                  只看前 {MOBILE_DEFAULT_VISIBLE_COUNT} 檔 ↑
                </button>
              ) : null}
            </div>
          )}

          {collapsedRows.length > 0 ? (
            <div className="stock-breakdown-collapsed" data-testid="stock-breakdown-collapsed">
              {expanded ? (
                <>
                  <button
                    type="button"
                    className="stock-breakdown-toggle"
                    data-testid="stock-breakdown-collapse-button"
                    onClick={() => setExpanded(false)}
                  >
                    收起 ↑
                  </button>
                  <div
                    className="stock-breakdown-small-list"
                    data-testid="stock-breakdown-collapsed-list"
                    role="list"
                  >
                    {collapsedRows.map((row) => (
                      <div
                        key={`small-${row.id}`}
                        className="stock-breakdown-small-row"
                        role="listitem"
                      >
                        <span className="num">{row.code}</span>
                        <span>{row.name}</span>
                        <span className="num">{formatPct(row.todayPct)}</span>
                        <span>{row.signal}</span>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <>
                  <div className="caps stock-breakdown-collapsed-kicker">
                    另外 {collapsedRows.length} 檔
                  </div>
                  <div className="serif stock-breakdown-collapsed-copy">
                    {describeCollapsedRows(collapsedRows, effectiveFilterKey)}
                  </div>
                  <div className="stock-breakdown-collapsed-foot">
                    <div className="stock-breakdown-inline-chips">
                      {collapsedRows.slice(0, 3).map((row) => (
                        <span key={`chip-${row.id}`} className="stock-breakdown-inline-chip">
                          <span className="num">{row.code}</span> {row.name}
                        </span>
                      ))}
                    </div>
                    <button
                      type="button"
                      className="stock-breakdown-toggle"
                      data-testid="stock-breakdown-expand-button"
                      onClick={() => setExpanded(true)}
                    >
                      展開全部 →
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : null}
        </>
      )}
    </section>
  )
}

export default StockBreakdownSection
