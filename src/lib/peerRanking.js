import { STOCK_META } from '../seedData.js'
import companyProfiles from '../data/companyProfiles.json'
import { roundForSignedDisplay, toNullableNumber } from './numericUtils.js'

export const PEER_RANKING_THRESHOLD_PCT = 0.3

// Canonical benchmark identifiers — components fetch with these via
// `useBenchmarkPct`. Pre-P5 #4 these were hardcoded stubs at 0.5% /
// 0.8% which user-visible PeerRankingBadge surfaced as fake values.
export const PEER_RANKING_MARKET_BENCHMARK = Object.freeze({
  code: '0050',
  label: '大盤',
})

export const PEER_RANKING_SECTOR_BENCHMARKS = Object.freeze([
  Object.freeze({
    code: '0052',
    label: '半導體',
    matcher: /半導體|Semiconductor|IC設計|IC\/記憶體|晶圓|封裝|ASIC/iu,
  }),
])

function roundPct(value) {
  return value == null ? null : Math.round(value * 100) / 100
}

function formatSignedPct(value) {
  if (value == null) return '—'
  const rounded = roundForSignedDisplay(value, 1) ?? 0
  return `${rounded >= 0 ? '+' : ''}${rounded.toFixed(1)}%`
}

// SWEEP-22 (#44): the SINGLE source of truth for the peer-delta label, used by both the lib ranking and
// the PeerRankingBadge component (which previously duplicated this with its own raw-value verb — the exact
// bug this fixes). The verb must agree with the DISPLAYED (1-dp) magnitude, else a sub-0.05 delta that
// rounds to 0.0% renders a self-contradictory "領先 0.0%" / "落後 0.0%". `suffix` lets the badge append its
// "· 截至 M/D" benchmark date without re-implementing the verb logic.
export function formatDeltaLabel(value, label, suffix = '') {
  if (value == null || !label) return null
  const shown = Math.abs(value).toFixed(1)
  const verb = Number(shown) === 0 ? '持平' : value > 0 ? '領先' : '落後'
  return `${verb} ${shown}% (vs ${label}${suffix})`
}

function getHoldingIndustry(holding = {}) {
  const code = String(holding.code || '').trim()
  return (
    holding.industry ||
    STOCK_META[code]?.industry ||
    companyProfiles[code]?.industry ||
    companyProfiles[code]?.sector ||
    null
  )
}

function getHoldingSector(holding = {}) {
  const code = String(holding.code || '').trim()
  return holding.sector || companyProfiles[code]?.sector || null
}

/**
 * Return the sector benchmark descriptor that matches a holding, or
 * null if no sector matcher applies. Used by components to decide
 * WHICH sector benchmark to fetch (e.g. semiconductor → 0052).
 *
 * @param {{ code?: string, industry?: string, sector?: string }} holding
 * @returns {{ code: string, label: string } | null}
 */
export function resolveSectorBenchmarkDescriptor(holding = {}) {
  const industry = getHoldingIndustry(holding)
  const sector = getHoldingSector(holding)
  const haystack = [industry, sector].filter(Boolean).join(' ')
  if (!haystack) return null
  for (const entry of PEER_RANKING_SECTOR_BENCHMARKS) {
    if (entry.matcher.test(haystack)) {
      return { code: entry.code, label: entry.label }
    }
  }
  return null
}

/**
 * @typedef {object} BenchmarkInput
 * @property {number | null | undefined} [pct]
 * @property {string | null | undefined} [latestDate]
 * @property {string | null | undefined} [label]
 * @property {string | null | undefined} [code]
 */

/**
 * Compose a snapshot from holding + caller-supplied benchmark inputs.
 * P5 #4: pre-refactor this returned hardcoded stubs (`0.5%` / `0.8%`).
 *
 * @param {{ changePct?: any, code?: string, industry?: string, sector?: string }} holding
 * @param {{ market?: BenchmarkInput | null, industry?: BenchmarkInput | null } | undefined} [benchmarks]
 */
export function getPeerBenchmarkSnapshot(holding = {}, benchmarks = {}) {
  const market = benchmarks?.market || null
  const industryBenchmarkInput = benchmarks?.industry || null
  return {
    stockChangePct: toNullableNumber(holding.changePct),
    marketIndexPct: market ? toNullableNumber(market.pct) : null,
    marketLabel: market?.label || PEER_RANKING_MARKET_BENCHMARK.label,
    marketBenchmarkCode: market?.code || PEER_RANKING_MARKET_BENCHMARK.code,
    marketLatestDate: market?.latestDate || null,
    industryBenchmark: industryBenchmarkInput
      ? {
          code: industryBenchmarkInput.code || null,
          label: industryBenchmarkInput.label || null,
          changePct: toNullableNumber(industryBenchmarkInput.pct),
          latestDate: industryBenchmarkInput.latestDate || null,
        }
      : null,
  }
}

/**
 * @param {{
 *   stockChangePct?: number | null,
 *   industryAvgPct?: number | null,
 *   marketIndexPct?: number | null,
 *   industryLabel?: string,
 *   marketLabel?: string,
 *   thresholdPct?: number,
 * }} [options]
 */
export function calculateRelativeStrength({
  stockChangePct,
  industryAvgPct = null,
  marketIndexPct = null,
  industryLabel = '產業',
  marketLabel = '大盤',
  thresholdPct = PEER_RANKING_THRESHOLD_PCT,
} = {}) {
  const stockPct = toNullableNumber(stockChangePct)
  const industryPct = toNullableNumber(industryAvgPct)
  const marketPct = toNullableNumber(marketIndexPct)

  if (stockPct == null) {
    return {
      vsIndustry: null,
      vsMarket: null,
      rank: 'neutral',
      label: '今日漲跌資料不足',
    }
  }

  const vsIndustry = industryPct == null ? null : roundPct(stockPct - industryPct)
  const vsMarket = marketPct == null ? null : roundPct(stockPct - marketPct)
  const comparisons = [vsIndustry, vsMarket].filter((value) => value != null)

  let rank = 'neutral'
  if (comparisons.length > 0 && comparisons.every((value) => value >= thresholdPct)) {
    rank = 'leader'
  } else if (comparisons.length > 0 && comparisons.every((value) => value <= -thresholdPct)) {
    rank = 'laggard'
  }

  const labelParts = [
    formatDeltaLabel(vsIndustry, industryLabel),
    formatDeltaLabel(vsMarket, marketLabel),
  ].filter(Boolean)

  return {
    vsIndustry,
    vsMarket,
    rank,
    label: labelParts.join(' · ') || `今日 ${formatSignedPct(stockPct)}，缺少可比較 benchmark`,
  }
}

/**
 * @param {{ changePct?: any, code?: string, industry?: string, sector?: string }} holding
 * @param {{ market?: BenchmarkInput | null, industry?: BenchmarkInput | null } | undefined} [benchmarks]
 */
export function getPeerRankingForHolding(holding = {}, benchmarks = {}) {
  const snapshot = getPeerBenchmarkSnapshot(holding, benchmarks)
  const industryBenchmark = snapshot.industryBenchmark
  const relativeStrength = calculateRelativeStrength({
    stockChangePct: snapshot.stockChangePct,
    industryAvgPct: industryBenchmark?.changePct ?? null,
    marketIndexPct: snapshot.marketIndexPct,
    industryLabel: industryBenchmark?.label || '產業',
    marketLabel: snapshot.marketLabel,
  })

  // P5 #4: source tag now reflects what data was actually consumed.
  // 'finmind' when real benchmark data flowed in, null when caller
  // passed nothing or both fetches failed.
  const hasRealMarket = snapshot.marketIndexPct != null
  const hasRealIndustry = industryBenchmark?.changePct != null
  const benchmarkSource = hasRealMarket || hasRealIndustry ? 'finmind' : null

  return {
    ...relativeStrength,
    stockChangePct: snapshot.stockChangePct,
    marketIndexPct: snapshot.marketIndexPct,
    marketLabel: snapshot.marketLabel,
    marketBenchmarkCode: snapshot.marketBenchmarkCode,
    marketLatestDate: snapshot.marketLatestDate,
    industryAvgPct: industryBenchmark?.changePct ?? null,
    industryLabel: industryBenchmark?.label || null,
    industryBenchmarkCode: industryBenchmark?.code || null,
    industryLatestDate: industryBenchmark?.latestDate || null,
    benchmarkSource,
  }
}
