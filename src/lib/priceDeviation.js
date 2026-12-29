import { resolveOperationalTarget } from './targetConsensus.js'
import { targetCompositionLabel } from './targetEligibility.js'
import { roundForSignedDisplay, toNullableNumber } from './numericUtils.js'

function formatPercentValue(value) {
  const percentage = Math.abs(value) * 100
  const rounded = Math.round(percentage * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

function formatPriceValue(value) {
  return Number(value).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })
}

/**
 * @param {{
 *   currentPrice?: number | null,
 *   targetPrice?: number | null,
 *   count?: number,
 * }} [options]
 */
export function calculatePriceDeviation({ currentPrice, targetPrice, count = 1 } = {}) {
  const current = toNullableNumber(currentPrice)
  const target = toNullableNumber(targetPrice)

  if (current == null || current <= 0 || target == null || target <= 0) {
    return null
  }

  const deviation = (target - current) / current

  if (count < 2) return { deviation, level: 'no_consensus', count }

  const absDeviation = Math.abs(deviation)
  if (absDeviation < 0.1) return { deviation, level: 'aligned', count }
  if (absDeviation < 0.2) return { deviation, level: 'moderate', count }
  return { deviation, level: 'significant', count }
}

export function resolveHoldingTargetPrice(holding = {}) {
  return resolveOperationalTarget(holding, holding)?.value ?? null
}

export function resolveHoldingTargetCount(holding = {}) {
  return resolveOperationalTarget(holding, holding)?.consensus?.coverageCount ?? 0
}

export function buildPriceDeviationBadgeMeta(holding = {}) {
  const currentPrice = toNullableNumber(holding?.price)
  const targetPrice = resolveHoldingTargetPrice(holding)
  if (currentPrice == null || currentPrice <= 0 || targetPrice == null) return null

  const selected = resolveOperationalTarget(holding, holding)
  if (
    !selected ||
    selected.consensus?.source === 'aggregate' ||
    selected.consensus?.evidenceKind === 'verified-statistic'
  ) {
    return null
  }
  const count = selected?.consensus?.coverageCount ?? 0
  const result = calculatePriceDeviation({ currentPrice, targetPrice, count })
  if (!result || result.level === 'aligned') return null

  const displayDeviation = (roundForSignedDisplay(result.deviation * 100, 1) ?? 0) / 100
  const percentText = `${displayDeviation >= 0 ? '+' : '-'}${formatPercentValue(displayDeviation)}%`
  const countLabel = `N=${result.count}`
  // SWEEP-7 (#21): only claim「N 家券商共識」when there are genuinely >=2 firms. A user-entered /
  // single-source target (count<2) used to be mislabeled as broker consensus — a fabricated
  // attribution. Fall back to a source-neutral「目標價」so the tooltip never lies about provenance.
  const composition = targetCompositionLabel(selected?.consensus)
  const tooltip =
    (result.count >= 2
      ? `${result.count} 家券商${result.count >= 4 ? '共識' : '低覆蓋均值'}目標價 $${formatPriceValue(targetPrice)}，當前 $${formatPriceValue(currentPrice)}，偏離 ${percentText}`
      : `${selected?.source === 'broker' ? '單一來源' : '個人目標'} $${formatPriceValue(targetPrice)}，當前 $${formatPriceValue(currentPrice)}，偏離 ${percentText}`) +
    (composition ? ` · ${composition}` : '')

  if (result.level === 'no_consensus') {
    return {
      ...result,
      text:
        selected?.source === 'broker' ? `${countLabel} 共識不足` : `${percentText} 個人目標距離`,
      tooltip,
      tone: 'muted',
      pulse: false,
    }
  }

  if (result.level === 'moderate') {
    return {
      ...result,
      text: result.deviation >= 0 ? `${percentText} 上行空間` : `${percentText} 偏高`,
      tooltip,
      tone: result.deviation >= 0 ? 'positive' : 'amber',
      pulse: false,
    }
  }

  return {
    ...result,
    text: result.deviation >= 0 ? `${percentText} 大幅低估 ⚠️` : `${percentText} 大幅高估 ⚠️`,
    tooltip,
    tone: result.deviation >= 0 ? 'positive-strong' : 'danger',
    pulse: true,
  }
}
