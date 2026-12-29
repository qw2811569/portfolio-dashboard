// @ts-check
// TODO(W5): migrate to `selectDailyReportForSurface('dashboard-headline', ctx)`
// from `./dailyReportSurfaceSelection.js`. The intent is defined and ready;
// only the engine wiring is deferred until headline-specific schema settles.
// See docs/decisions/2026-06-03-daily-surface-selector.md §7 + Section 1.
import { quoteDayWord } from './dayValuation.js'
import { selectLatestDailyReport } from './dailyReportContract.js'
import { isFixedFormatDailyReport } from './fixedClosingReport.js'
import { parseNullablePercent, roundForSignedDisplay } from './numericUtils.js'
import { admitHoldingsPriceIndex } from './holdingsPriceIndexAdmission.js'
import {
  isHpiCalendarDate,
  resolveHoldingsPriceIndexDisclosures,
} from './holdingsPriceIndexDisclosures.js'

const DASH = '—'

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function parseHeadlineNumber(value) {
  if (value == null || value === DASH) return null
  if (typeof value === 'string') {
    const normalized = value.replace(/[+,]/g, '').trim()
    return parseNullablePercent(normalized)
  }
  return parseNullablePercent(value)
}

function safeReturnPct(value) {
  return parseNullablePercent(value)
}

function firstFiniteNumber(...values) {
  for (const value of values) {
    const number = parseHeadlineNumber(value)
    if (number != null) return number
  }
  return null
}

function normalizeText(value) {
  return String(value || '')
    .replace(/[#*_`>|[\]()]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function firstSentence(value, fallback = '') {
  const text = normalizeText(value)
  if (!text) return fallback
  const match = text.match(/^(.{1,42}?[。！？.!?])/)
  const sentence = match?.[1] || text.slice(0, 42)
  return sentence.replace(/[。！？.!?]+$/, '').trim() || fallback
}

function formatShortDate(value) {
  const raw = String(value || '').trim()
  const match = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/)
  if (match) return `${Number(match[2])}/${Number(match[3])}`
  const shortMatch = raw.match(/^(\d{1,2})[-/](\d{1,2})/)
  if (shortMatch) return `${Number(shortMatch[1])}/${Number(shortMatch[2])}`
  return raw.slice(0, 8) || ''
}

function classifyMarketRegime(value) {
  const pct = parseHeadlineNumber(value)
  if (pct == null) return 'flat'
  if (pct >= 1) return 'strong-up'
  if (pct >= 0.2) return 'small-up'
  if (pct <= -1) return 'strong-down'
  if (pct <= -0.2) return 'small-down'
  return 'flat'
}

function classifyPortfolioRegime(value) {
  const pct = parseHeadlineNumber(value)
  if (pct == null) return 'flat'
  if (pct >= 1.5) return 'strong-up'
  if (pct >= 0.3) return 'up'
  if (pct <= -1) return 'strong-down'
  if (pct <= -0.3) return 'soft-down'
  return 'flat'
}

function resolveRelativeRegime({ marketRegime, portfolioRegime, relativeReturnPct }) {
  const relative = parseHeadlineNumber(relativeReturnPct)
  if (marketRegime === 'strong-down' || marketRegime === 'small-down') {
    if (portfolioRegime === 'strong-up' || portfolioRegime === 'up') return 'outperform'
    if (portfolioRegime === 'flat' || portfolioRegime === 'soft-down') return 'defensive'
    return relative != null && relative < -0.8 ? 'breakdown' : 'with-market'
  }

  if (marketRegime === 'strong-up' || marketRegime === 'small-up') {
    if (portfolioRegime === 'strong-up') return 'outperform'
    if (portfolioRegime === 'up') return 'with-market'
    if (portfolioRegime === 'flat') return 'underperform'
    return 'breakdown'
  }

  if (portfolioRegime === 'strong-up' || portfolioRegime === 'up') return 'outperform'
  if (portfolioRegime === 'strong-down' || portfolioRegime === 'soft-down') return 'breakdown'
  return 'with-market'
}

function stableHash(value) {
  const text = String(value || '')
  let hash = 0
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) >>> 0
  }
  return hash
}

function pickStable(candidates, seed) {
  const safeCandidates = Array.isArray(candidates) && candidates.length > 0 ? candidates : []
  if (safeCandidates.length === 0) {
    return { headline: '大盤在等方向。\n持倉也還沒表態。', highlight: '還沒表態' }
  }
  return safeCandidates[stableHash(seed) % safeCandidates.length]
}

function formatHoldingLabel(item) {
  const record = asRecord(item)
  // R6: alias-aware fallback. stockCode/symbol/ticker rows previously
  // surfaced `這檔` because only `code` was checked (Codex R5-1).
  return (
    firstNormalizedText(
      record.name,
      record.displayName,
      record.label,
      record.code,
      record.stockCode,
      record.symbol,
      record.ticker
    ) || '這檔'
  )
}

function estimateHoldingTodayScore(holding) {
  const record = asRecord(holding)
  const explicit = firstFiniteNumber(
    record.todayPnl,
    record.dailyPnl,
    record.dayPnl,
    record.todayChange,
    record.change
  )
  if (explicit != null) return explicit

  const changePct = firstFiniteNumber(record.changePct, record.todayPct, record.dailyReturnPct)
  const value = firstFiniteNumber(record.value, record.marketValue)
  if (changePct != null && value != null) return (value * changePct) / 100

  // No same-day field means today's contribution is undeterminable. Cumulative
  // unrealized/total P&L answers a different question and must never enter a
  // ranking described as "today". A real flat holding still returns explicit 0
  // through the same-day fields above.
  return null
}

// R5: normalize each candidate BEFORE selecting truthy — prevents a
// whitespace primary field from masking a valid alias (Codex R4-2).
function firstNormalizedText(...values) {
  for (const value of values) {
    const text = normalizeText(value)
    if (text) return text
  }
  return ''
}

// Canonical ticker form for dedupe — strips `.TW` / `.TWO` suffix,
// uppercases, accepts the four field aliases the codebase has used.
function canonicalHoldingCode(record) {
  return firstNormalizedText(record.code, record.stockCode, record.symbol, record.ticker)
    .toUpperCase()
    .replace(/\.(TW|TWO)$/i, '')
}

function holdingDisplayLabel(record) {
  return firstNormalizedText(record.name, record.displayName, record.label)
}

// Returns `{ top, weak, mode }` for subcopy templates.
// Why (PR #223 R3-R5, Codex-as-Qwen substitute findings):
// - Dedupe by canonical identity (suffix-stripped uppercase code), with a
//   bi-directional code↔label recovery pass so a code-missing row and a
//   code-present row of the same stock merge.
// - Per-identity `trusted` flag tracks whether we have verified link
//   evidence (any row in the input had both a code AND a name pointing
//   to this identity). `L:` (label-only) identities and unrecoverable
//   `C:` identities are untrusted.
// - `mode='dual'` requires ALL four displayed identities to be trusted —
//   downgrades to `singular` when we can't rule out that two displayed
//   names are the same underlying stock (Codex R4-1 fix).
// - `mode='neutral'` when all scores tied; `mode='singular'` when <4
//   distinct identities or guard triggers; `mode='empty'` for no rows.
function summarizeHoldingsPair(holdings = []) {
  const safe = Array.isArray(holdings) ? holdings : []

  // Pass 1: build code↔label maps from rows that carry BOTH so later
  // rows can recover the missing field from a sibling.
  const codeByLabel = new Map()
  const labelByCode = new Map()
  for (const holding of safe) {
    const record = asRecord(holding)
    const code = canonicalHoldingCode(record)
    const label = holdingDisplayLabel(record)
    if (code && label) {
      if (!codeByLabel.has(label)) codeByLabel.set(label, code)
      if (!labelByCode.has(code)) labelByCode.set(code, label)
    }
  }

  // Pass 2: aggregate by canonical identity.
  const byIdentity = new Map()
  for (const holding of safe) {
    const record = asRecord(holding)
    const ownCode = canonicalHoldingCode(record)
    const ownLabel = holdingDisplayLabel(record)
    const recoveredCode = ownCode || (ownLabel ? codeByLabel.get(ownLabel) || '' : '')
    const identity = recoveredCode ? `C:${recoveredCode}` : ownLabel ? `L:${ownLabel}` : ''
    if (!identity) continue

    // Prefer the row's own name; fall back to a sibling-supplied name for
    // code-only rows; then the canonical recovered code so alias-only rows
    // (`{stockCode:'2330'}`) display the ticker rather than `這檔`; last
    // resort is `formatHoldingLabel`.
    let displayLabel = ownLabel
    let rowIsTrusted = false
    if (recoveredCode && ownLabel) {
      rowIsTrusted = true
    } else if (recoveredCode && !ownLabel) {
      const sibling = labelByCode.get(recoveredCode)
      if (sibling) {
        displayLabel = sibling
        rowIsTrusted = true
      }
    }
    if (!displayLabel && recoveredCode) displayLabel = recoveredCode
    if (!displayLabel) displayLabel = formatHoldingLabel(holding)
    if (!displayLabel) continue

    const score = estimateHoldingTodayScore(holding)
    // Skip a holding whose today-contribution is UNDETERMINABLE (null) — it must not be ranked or featured as a
    // top/weak contributor off a fabricated 0. A real explicit 0 (flat day) is NOT null and still participates.
    if (score == null) continue
    const existing = byIdentity.get(identity)
    if (existing) {
      existing.score += score
      // Upgrade label/trust if a later row provides a verified link.
      if (!existing.trusted && rowIsTrusted) {
        existing.label = displayLabel
        existing.trusted = true
      }
    } else {
      byIdentity.set(identity, {
        label: displayLabel,
        score,
        trusted: rowIsTrusted,
      })
    }
  }

  const rows = [...byIdentity.values()]
  if (rows.length === 0) {
    return { top: '', weak: '', mode: 'empty' }
  }

  const sortedDesc = [...rows].sort((a, b) => b.score - a.score)
  const topLabel = sortedDesc[0].label
  if (rows.length === 1) {
    return { top: topLabel, weak: '', mode: 'singular' }
  }

  const topScore = sortedDesc[0].score
  const weakRow = sortedDesc[sortedDesc.length - 1]
  const weakLabel = weakRow.label
  if (topScore === weakRow.score) {
    return { top: topLabel, weak: weakLabel, mode: 'neutral' }
  }
  if (rows.length < 4) {
    return { top: topLabel, weak: weakLabel, mode: 'singular' }
  }

  const topRows = [sortedDesc[0], sortedDesc[1]]
  const bottomRows = [sortedDesc[sortedDesc.length - 1], sortedDesc[sortedDesc.length - 2]]
  const topLabels = topRows.map((row) => row.label)
  const bottomLabels = bottomRows
    .map((row) => row.label)
    .filter((label) => !topLabels.includes(label))
  const topUnique = [...new Set(topLabels)]
  // Defensive guards: collide-after-canonical-dedupe, OR any of the 4
  // displayed identities is untrusted (Codex R4-1 mixed-identity).
  const allDisplayed = [...topRows, ...bottomRows.slice(0, bottomLabels.length)]
  const allDisplayedTrusted = allDisplayed.every((row) => row.trusted)
  if (topUnique.length < 2 || bottomLabels.length < 2 || !allDisplayedTrusted) {
    return { top: topLabel, weak: weakLabel, mode: 'singular' }
  }
  return {
    top: topLabels.join('、'),
    weak: bottomLabels.join('、'),
    mode: 'dual',
  }
}

// DASHBOARD 契約 5（HPI decision §5、v32、v33）: the only return source for a relative verdict is an
// admitted HPI pair with valid §1.1 disclosures. Anything else — hook not ready, vsBenchmark not
// admitted, disclosures missing／repeated／unknown／reordered, warrant count invalid — leaves BOTH
// sides null so the hero stays conservative. No portfolioLatest／taiexProxy／X1／snapshot／report
// field or todayTotalPnl／totalVal reconstruction reaches this path.
function resolveReturns({ holdingsPriceIndex = null } = {}) {
  const none = {
    portfolioReturnPct: null,
    marketReturnPct: null,
    marketDate: null,
    comparison: null,
  }
  if (!admitHoldingsPriceIndex(holdingsPriceIndex).vsBenchmark.admitted) return none
  const payload = holdingsPriceIndex.data
  const disclosures = resolveHoldingsPriceIndexDisclosures(payload)
  if (!disclosures) return none
  const vs = payload.vsBenchmark
  // the basis line prints this date; an invalid one cannot back a verdict
  if (!isHpiCalendarDate(vs.latestDate)) return none
  const portfolioReturnPct = firstFiniteNumber(safeReturnPct(vs.portfolioReturnPct))
  const marketReturnPct = firstFiniteNumber(safeReturnPct(vs.benchmarkReturnPct))
  if (portfolioReturnPct == null || marketReturnPct == null) return none
  return {
    portfolioReturnPct,
    marketReturnPct,
    marketDate: formatShortDate(vs.latestDate),
    comparison: { latestDate: vs.latestDate, disclosures },
  }
}

function resolveRecentClaim({ dailyReport = null, analysisHistory = [] } = {}) {
  const report = asRecord(
    selectLatestDailyReport({
      dailyReport: isFixedFormatDailyReport(dailyReport) ? null : dailyReport,
      history: (Array.isArray(analysisHistory) ? analysisHistory : []).filter(
        (entry) => !isFixedFormatDailyReport(entry)
      ),
      requiredLevel: 'summary',
    })
  )
  if (!report) return { sourceDate: '', claimDay: null, claim: '' }

  const claim = firstSentence(
    report.conclusionHeadline ||
      report.headline ||
      report.summary ||
      report.aiInsight ||
      report.insight ||
      report.sections?.summary ||
      report.pillars?.[0]?.title ||
      report.pillars?.[0]?.body,
    ''
  )
  if (!claim) return { sourceDate: '', claimDay: null, claim: '' }

  return {
    sourceDate: formatShortDate(
      report.date ||
        report.marketDate ||
        report.displayDate ||
        report.generatedAt ||
        report.createdAt ||
        report.timestamp
    ),
    claimDay: report.marketDate || report.displayDate || report.date || null,
    claim,
  }
}

function resolveValidationStatus({
  claim,
  portfolioReturnPct,
  marketReturnPct,
  relativeReturnPct,
}) {
  if (!claim) return 'none'
  if (portfolioReturnPct == null || marketReturnPct == null || relativeReturnPct == null) {
    return 'pending'
  }
  if (relativeReturnPct >= 0.35 && portfolioReturnPct >= 0) return 'confirmed'
  if (relativeReturnPct <= -0.5 || (marketReturnPct > 0.2 && portfolioReturnPct < -0.2)) {
    return 'missed'
  }
  if (Math.abs(relativeReturnPct) < 0.35) return 'mixed'
  return 'pending'
}

export const HEADLINE_CANDIDATES = {
  upWith: [
    { headline: '今天大盤給順風。\n持倉有接到，但先別急著慶祝。', highlight: '有接到' },
    { headline: '大盤往上走。\n這組持股沒有漏接。', highlight: '沒有漏接' },
    { headline: '大盤把球傳過來。\n持倉至少有打出去。', highlight: '有打出去' },
  ],
  upStrong: [
    { headline: '大盤只是加速。\n你的持倉跑得更快。', highlight: '跑得更快' },
    { headline: '大盤在前進。\n這組持股直接超車。', highlight: '直接超車' },
  ],
  upLag: [
    { headline: '大盤漲得很漂亮。\n這組持股還沒跟上。', highlight: '還沒跟上' },
    { headline: '大盤有給機會。\n持倉今天沒有接住。', highlight: '沒有接住' },
  ],
  upFlat: [
    { headline: '大盤往前一段。\n這組持股還在原地。', highlight: '還在原地' },
    { headline: '大盤往前一點。\n持倉沒有表態。', highlight: '沒有表態' },
  ],
  downWith: [
    { headline: '今天不是跌不跌。\n是誰跌得比大盤還重。', highlight: '比大盤還重' },
    { headline: '大盤往下壓。\n持倉也被一起帶下去。', highlight: '一起帶下去' },
  ],
  downSoft: [
    { headline: '大盤摔得重。\n這組持股只退半步。', highlight: '只退半步' },
    { headline: '今天大盤跌得重。\n持倉沒有完全失守。', highlight: '沒有完全失守' },
  ],
  downOutperform: [
    { headline: '大盤在降溫。\n這組持股反而有火。', highlight: '反而有火' },
    { headline: '大盤往後退。\n持倉自己往前走。', highlight: '自己往前走' },
  ],
  downFlat: [{ headline: '大盤往後一點。\n持倉沒有跟著退。', highlight: '沒有跟著退' }],
  smallDownSmall: [{ headline: '大盤小退。\n持倉也只是小退。', highlight: '只是小退' }],
  smallDownStrong: [{ headline: '大盤只是回一下。\n持倉跌得像有事。', highlight: '跌得像有事' }],
  upSoftDown: [{ headline: '大盤有給方向。\n這組持股走反了。', highlight: '走反了' }],
  flatOutperform: [{ headline: '大盤沒什麼動。\n持倉自己交了成績。', highlight: '自己交了成績' }],
  flatNeutral: [{ headline: '大盤在等方向。\n持倉也還沒表態。', highlight: '還沒表態' }],
  flatLag: [{ headline: '大盤沒有太大動作。\n持倉先往後退。', highlight: '先往後退' }],
}

const CANDIDATE_DIRECTION_BY_HIGHLIGHT = {
  跑得更快: 'lead',
  直接超車: 'lead',
  只退半步: 'lead',
  沒有完全失守: 'lead',
  反而有火: 'lead',
  自己往前走: 'lead',
  沒有跟著退: 'lead',
  自己交了成績: 'lead',
  還沒跟上: 'lag',
  沒有接住: 'lag',
  還在原地: 'lag',
  沒有表態: 'lag',
  比大盤還重: 'lag',
  跌得像有事: 'lag',
  走反了: 'lag',
  先往後退: 'lag',
  有接到: 'neutral',
  沒有漏接: 'neutral',
  有打出去: 'neutral',
  一起帶下去: 'neutral',
  只是小退: 'neutral',
  還沒表態: 'neutral',
}

function resolveRelativeDirection(portfolioReturnPct, marketReturnPct) {
  if (portfolioReturnPct > marketReturnPct) return 'lead'
  if (portfolioReturnPct < marketReturnPct) return 'lag'
  return 'tie'
}

function selectDirectionSafeCandidates(candidateKey, direction) {
  const candidates = HEADLINE_CANDIDATES[candidateKey] ?? []
  const safe = candidates.filter((item) => {
    const itemDirection = CANDIDATE_DIRECTION_BY_HIGHLIGHT[item.highlight] ?? 'neutral'
    return itemDirection === 'neutral' || itemDirection === direction
  })
  return safe.length > 0 ? safe : HEADLINE_CANDIDATES.flatNeutral
}

function resolveCandidateKey({
  marketRegime,
  portfolioRegime,
  portfolioReturnPct,
  marketReturnPct,
}) {
  const direction = resolveRelativeDirection(portfolioReturnPct, marketReturnPct)
  if (marketRegime === 'strong-up' || marketRegime === 'small-up') {
    if (portfolioRegime === 'strong-up') return direction === 'lead' ? 'upStrong' : 'upWith'
    if (portfolioRegime === 'up') return 'upWith'
    if (portfolioRegime === 'flat') return direction === 'lag' ? 'upFlat' : 'upWith'
    if (portfolioRegime === 'soft-down') return 'upSoftDown'
    return 'upLag'
  }

  if (marketRegime === 'strong-down' || marketRegime === 'small-down') {
    if (portfolioRegime === 'strong-up' || portfolioRegime === 'up') return 'downOutperform'
    if (portfolioRegime === 'flat') return direction === 'lead' ? 'downFlat' : 'smallDownSmall'
    if (portfolioRegime === 'soft-down') {
      return marketRegime === 'strong-down' ? 'downSoft' : 'smallDownSmall'
    }
    return marketRegime === 'strong-down' ? 'downWith' : 'smallDownStrong'
  }

  if (portfolioRegime === 'strong-up' || portfolioRegime === 'up') return 'flatOutperform'
  if (portfolioRegime === 'strong-down' || portfolioRegime === 'soft-down') return 'flatLag'
  return 'flatNeutral'
}

function buildSubcopy({
  validationStatus,
  sourceDate,
  claim,
  topContributors,
  draggers,
  pairMode = 'empty',
  relativeReturnPct,
  dayWord = '今天',
}) {
  const source = sourceDate || '前一版收盤分析'
  const safeClaim = claim || '最近的持倉判斷'
  const top = topContributors || '強勢持股'
  const weak = draggers || '落後持股'
  const roundedRelativeReturnPct =
    relativeReturnPct == null ? null : roundForSignedDisplay(relativeReturnPct, 1)
  const relative =
    roundedRelativeReturnPct == null
      ? ''
      : `${roundedRelativeReturnPct >= 0 ? '+' : ''}${roundedRelativeReturnPct.toFixed(1)}pp`

  const dayWordInline = dayWord === '今天' ? dayWord : ` ${dayWord}`

  if (validationStatus === 'confirmed') {
    return `${source} 提過「${safeClaim}」，${dayWord}主要貢獻來自 ${top}。這條先記一分，但還要看明天有沒有第二根確認。`
  }
  if (validationStatus === 'mixed') {
    return `${source} 的方向沒有錯，但${dayWordInline}主要靠 ${top} 撐住。先不要講滿，明天看其他持股有沒有補上。`
  }
  if (validationStatus === 'missed') {
    return `${source} 的判斷${dayWordInline}沒有得到價格支持。先把 ${weak} 拆出來，這筆要回到策略回顧，不要讓錯誤安靜過去。`
  }
  if (validationStatus === 'pending') {
    return `${source} 提過「${safeClaim}」，但還沒到驗收點。${dayWord}先記價格反應${relative ? `，持股價格相對大盤 ${relative}` : ''}，等事件、財報或法人報告補上再下結論。`
  }
  // No-evidence default — pairMode drives template choice.
  if (pairMode === 'empty' || pairMode === 'neutral') {
    return '今天沒有可引用的前幾日判斷。先看持股有沒有表態，晚上收盤分析補原因。'
  }
  if (pairMode === 'singular') {
    return `今天沒有可引用的前幾日判斷。今天先盯著 ${top}，晚上收盤分析補原因。`
  }
  return `今天沒有可引用的前幾日判斷。先把最強的 ${top} 和最弱的 ${weak} 各抓一組，晚上收盤分析補原因。`
}

const CONSERVATIVE_SUBCOPY_DEFAULT = '目前沒有可核對的持股價格與大盤（0050）比較。'
const CONSERVATIVE_SUBCOPY_AGGREGATE_ONLY = '目前沒有可核對的持股價格與大盤比較。'
const HPI_REQUIRED_DAYS = 21

function resolveAlignedDayCount(holdingsPriceIndex) {
  if (holdingsPriceIndex?.status !== 'ready' || holdingsPriceIndex?.data?.status !== 'ready') {
    return null
  }
  const value = holdingsPriceIndex.data.index?.alignedDayCount
  if (!Number.isInteger(value) || value < 0 || value > HPI_REQUIRED_DAYS) return null
  return value
}

function buildConservativeHeadline({
  reason = 'pending',
  portfolioReturnPct = null,
  marketReturnPct = null,
  hasUsableDailyEvidence = false,
  alignedDayCount = null,
  aggregateOnly = false,
} = {}) {
  const detail =
    Number.isInteger(alignedDayCount) && alignedDayCount >= 0 && alignedDayCount < HPI_REQUIRED_DAYS
      ? `已累積 ${alignedDayCount} 天，要 ${HPI_REQUIRED_DAYS} 天`
      : aggregateOnly
        ? CONSERVATIVE_SUBCOPY_AGGREGATE_ONLY
        : CONSERVATIVE_SUBCOPY_DEFAULT
  return {
    headline: '今天先不跟大盤比',
    highlight: '先不跟大盤比',
    subheadline: detail,
    subcopy: detail,
    tone: 'neutral',
    state: reason,
    marketRegime: 'pending',
    portfolioRegime: 'pending',
    relativeRegime: 'pending',
    validationStatus: 'pending',
    marketReturnPct,
    portfolioReturnPct,
    relativeReturnPct: null,
    hasUsableDailyEvidence,
    evidenceRefs: [],
  }
}

export function buildDashboardHeroHeadline({
  holdings = [],
  dailyReport = null,
  analysisHistory = [],
  holdingsPriceIndex = null,
  // The current day in Taipei. With it, a comparison from an earlier session is not called 今天.
  today = null,
  aggregateOnly = false,
} = {}) {
  const usableDailyReport = selectLatestDailyReport({
    dailyReport,
    history: analysisHistory,
    requiredLevel: 'summary',
  })
  const { portfolioReturnPct, marketReturnPct, marketDate, comparison } = resolveReturns({
    holdingsPriceIndex,
  })
  if (portfolioReturnPct === null || marketReturnPct === null) {
    return buildConservativeHeadline({
      reason: 'insufficient-data',
      portfolioReturnPct,
      marketReturnPct,
      hasUsableDailyEvidence: Boolean(usableDailyReport),
      alignedDayCount: resolveAlignedDayCount(holdingsPriceIndex),
      aggregateOnly,
    })
  }

  const marketRegime = classifyMarketRegime(marketReturnPct)
  const portfolioRegime = classifyPortfolioRegime(portfolioReturnPct)
  const relativeReturnPct =
    portfolioReturnPct != null && marketReturnPct != null
      ? portfolioReturnPct - marketReturnPct
      : null
  const relativeRegime = resolveRelativeRegime({
    marketRegime,
    portfolioRegime,
    relativeReturnPct,
  })
  const { sourceDate, claimDay, claim } = resolveRecentClaim({
    dailyReport,
    analysisHistory,
  })
  const validationStatus = resolveValidationStatus({
    claim,
    portfolioReturnPct,
    marketReturnPct,
    relativeReturnPct,
  })
  const dayWord = today ? quoteDayWord(comparison.latestDate, '今天', today) : '今天'
  const { top: topContributors, weak: draggers, mode: pairMode } = summarizeHoldingsPair(holdings)
  const subcopy = buildSubcopy({
    validationStatus,
    sourceDate,
    claim,
    topContributors,
    draggers,
    pairMode,
    relativeReturnPct,
    dayWord,
  })
  const direction = resolveRelativeDirection(portfolioReturnPct, marketReturnPct)
  const candidateKey = resolveCandidateKey({
    marketRegime,
    portfolioRegime,
    portfolioReturnPct,
    marketReturnPct,
  })
  const picked = pickStable(
    selectDirectionSafeCandidates(candidateKey, direction),
    [marketDate, sourceDate, claim, marketRegime, portfolioRegime, validationStatus].join(':')
  )

  return {
    headline:
      dayWord === '今天'
        ? picked.headline
        : picked.headline.replace(/(\S?)今天/g, (_match, before) =>
            before ? `${before} ${dayWord}` : dayWord
          ),
    highlight: picked.highlight,
    subcopy,
    marketRegime,
    portfolioRegime,
    relativeRegime,
    validationStatus,
    marketReturnPct,
    portfolioReturnPct,
    relativeReturnPct,
    hasUsableDailyEvidence: Boolean(claim),
    claimDay: claim ? claimDay : null,
    evidenceRefs:
      claim && sourceDate ? [{ date: sourceDate, type: 'daily-report', label: claim }] : [],
    hpiComparison: comparison,
  }
}
