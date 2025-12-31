import { resolveOperationalTarget } from './targetConsensus.js'
import { readTargetEligibility, targetCompositionLabel } from './targetEligibility.js'
import { resolveValuationBandPosition } from './valuationEngine.js'
import { toNullableNumber } from './numericUtils.js'

const BROKEN_PILLAR_STATUSES = new Set(['broken', 'invalidated'])
const WEAKENED_PILLAR_STATUSES = new Set(['watch', 'behind', 'weakened'])
const MISSING_DATA_STATUSES = new Set(['missing', 'failed'])
const STALE_DATA_STATUSES = new Set(['stale', 'aging'])
export const DASHBOARD_POSTER_HEADLINE = '把市場的雜訊 · 壓回能判斷的節奏。'

function pickNumber(...values) {
  for (const value of values) {
    const number = toNullableNumber(value)
    if (number != null) return number
  }
  return null
}

function pluralizeHoldings(count) {
  return `${count} 檔`
}

function normalizePillarStatus(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
}

function hasThesisSignal(thesis) {
  if (!thesis || typeof thesis !== 'object') return false
  if (Array.isArray(thesis.pillars) && thesis.pillars.length > 0) return true
  return Boolean(thesis.statement || thesis.reason || thesis.expectation)
}

function resolveThesisState(dossier) {
  const thesis = dossier?.thesis
  if (!hasThesisSignal(thesis)) return 'unknown'
  const pillars = Array.isArray(thesis?.pillars) ? thesis.pillars : []
  if (pillars.some((pillar) => BROKEN_PILLAR_STATUSES.has(normalizePillarStatus(pillar?.status)))) {
    return 'broken'
  }
  if (
    pillars.some((pillar) => WEAKENED_PILLAR_STATUSES.has(normalizePillarStatus(pillar?.status)))
  ) {
    return 'weakened'
  }
  return 'stable'
}

function resolveTargetFreshnessStatus(dossier) {
  return String(dossier?.freshness?.targets || '')
    .trim()
    .toLowerCase()
}

function hasMissingData(dossier) {
  return (
    readTargetEligibility(dossier).targetPresence === 'none' &&
    MISSING_DATA_STATUSES.has(resolveTargetFreshnessStatus(dossier))
  )
}

function hasStaleData(dossier) {
  return STALE_DATA_STATUSES.has(resolveTargetFreshnessStatus(dossier))
}

function resolveUpperValuationRef(dossier) {
  return resolveOperationalTarget(dossier?.position || {}, dossier)?.upperBound ?? null
}

function resolvePrice(dossier) {
  return pickNumber(
    dossier?.position?.price,
    dossier?.position?.currentPrice,
    dossier?.price,
    dossier?.currentPrice
  )
}

function resolveValuationState(dossier) {
  const price = resolvePrice(dossier)
  const selected = resolveOperationalTarget(dossier?.position || {}, dossier)
  const upperBound = selected?.source === 'broker' ? resolveUpperValuationRef(dossier) : null
  if (price == null || upperBound == null || upperBound <= 0) return 'unknown'

  const bandPosition = resolveValuationBandPosition(price, {
    lowerBound: selected.lowerBound,
    upperBound: selected.upperBound,
  })
  if (bandPosition === 'above') return 'above'
  if (price >= upperBound * 0.94) return 'near'
  if (bandPosition === 'within') return 'within'
  return 'below'
}

/** @param {any} [_summary] */
function buildRetailHeadline(_summary) {
  return DASHBOARD_POSTER_HEADLINE
}

function buildCompressedHeadline(summary) {
  const {
    holdingsCount,
    weakenedCount,
    brokenCount,
    nearUpperCount,
    aboveUpperCount,
    missingDataCount,
  } = summary

  if (brokenCount > 0) {
    return `整體論述有 ${pluralizeHoldings(brokenCount)}需要重看`
  }
  if (aboveUpperCount > 0) {
    return `整體估值有 ${pluralizeHoldings(aboveUpperCount)}已到上緣`
  }
  if (nearUpperCount > 0) {
    return `整體論述仍穩 · 有 ${pluralizeHoldings(nearUpperCount)}接近估值上緣`
  }
  if (weakenedCount > 0) {
    return `整體論述大致穩定 · 有 ${pluralizeHoldings(weakenedCount)}待確認`
  }
  if (missingDataCount > 0) {
    return `整體資料大致到位 · 有 ${pluralizeHoldings(missingDataCount)}待補齊`
  }
  if (holdingsCount > 0) {
    return `整體論述穩定 · ${pluralizeHoldings(holdingsCount)}持倉持續追蹤中`
  }
  return '今日持倉 overview'
}

function buildTone(summary) {
  if (summary.brokenCount > 0 || summary.aboveUpperCount > 0) return 'alert'
  if (summary.weakenedCount > 0 || summary.nearUpperCount > 0) return 'watch'
  return 'calm'
}

export function buildDashboardHeadline(dossiers = [], { viewMode = 'retail' } = {}) {
  const safeDossiers = Array.isArray(dossiers) ? dossiers.filter(Boolean) : []

  const summary = safeDossiers.reduce(
    (acc, dossier) => {
      acc.holdingsCount += 1

      const thesisState = resolveThesisState(dossier)
      if (thesisState === 'stable') acc.stableCount += 1
      if (thesisState === 'weakened') acc.weakenedCount += 1
      if (thesisState === 'broken') acc.brokenCount += 1

      const valuationState = resolveValuationState(dossier)
      if (valuationState === 'near') acc.nearUpperCount += 1
      if (valuationState === 'above') acc.aboveUpperCount += 1

      if (hasMissingData(dossier)) acc.missingDataCount += 1
      else if (hasStaleData(dossier)) acc.staleDataCount += 1

      return acc
    },
    {
      holdingsCount: 0,
      stableCount: 0,
      weakenedCount: 0,
      brokenCount: 0,
      nearUpperCount: 0,
      aboveUpperCount: 0,
      missingDataCount: 0,
      staleDataCount: 0,
    }
  )

  const headline =
    viewMode === 'insider-compressed'
      ? buildCompressedHeadline(summary)
      : buildRetailHeadline(summary)

  return {
    headline: String(headline || '').trim() || '今日持倉 overview',
    tone: buildTone(summary),
    targetComposition: safeDossiers.some((d) =>
      targetCompositionLabel(resolveOperationalTarget(d.position || {}, d)?.consensus)
    )
      ? '目標相關訊號含本人登錄來源，家數見個股明細'
      : '',
  }
}
