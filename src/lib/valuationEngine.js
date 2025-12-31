import { toNullableNumber } from './numericUtils.js'

const MIN_PER_SAMPLE_SIZE = 24
const PER_OUTLIER_CAP = 500

function roundTo(value, digits = 2) {
  const number = toNullableNumber(value)
  if (number == null) return null
  const factor = 10 ** digits
  return Math.round(number * factor) / factor
}

/**
 * Type-7 linear interpolation. Callers supply ascending samples.
 * @param {number[]} sortedValues
 * @param {number} ratio
 * @returns {number | null}
 */
export function percentile(sortedValues, ratio) {
  if (!Array.isArray(sortedValues) || sortedValues.length === 0) return null
  if (sortedValues.length === 1) return sortedValues[0]

  const index = (sortedValues.length - 1) * ratio
  const lowerIndex = Math.floor(index)
  const upperIndex = Math.ceil(index)

  if (lowerIndex === upperIndex) {
    return sortedValues[lowerIndex]
  }

  const weight = index - lowerIndex
  return sortedValues[lowerIndex] * (1 - weight) + sortedValues[upperIndex] * weight
}

function normalizePerSamples(perHistory = []) {
  const values = []

  for (const row of Array.isArray(perHistory) ? perHistory : []) {
    const per = toNullableNumber(row?.per)
    if (per == null || per <= 0 || per > PER_OUTLIER_CAP) continue
    values.push(per)
  }

  return values
}

function normalizeMonthlyPerSamples(perHistory = []) {
  const monthly = new Map()

  for (const row of Array.isArray(perHistory) ? perHistory : []) {
    const per = toNullableNumber(row?.per)
    if (per == null || per <= 0 || per > PER_OUTLIER_CAP) continue

    const dateMatch = String(row?.date || '')
      .trim()
      .match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/)
    if (!dateMatch) continue

    const year = Number(dateMatch[1])
    const month = Number(dateMatch[2])
    const day = Number(dateMatch[3])
    if (month < 1 || month > 12 || day < 1 || day > 31) continue

    const monthKey = `${year}-${String(month).padStart(2, '0')}`
    const dateKey = `${monthKey}-${String(day).padStart(2, '0')}`
    const existing = monthly.get(monthKey)
    if (!existing || dateKey > existing.dateKey) {
      monthly.set(monthKey, { dateKey, per })
    }
  }

  return Array.from(monthly.values(), (entry) => entry.per)
}

/** @returns {'high' | 'medium' | 'low'} */
function resolveConfidence(sampleSize) {
  if (sampleSize >= 60) return 'high'
  if (sampleSize >= 36) return 'medium'
  return 'low'
}

/**
 * @param {'historical-per-band' | 'eps-negative' | 'insufficient-data'} method
 * @param {string} note
 * @param {{ sampleSize?: number, confidence?: 'high' | 'medium' | 'low' }} [options]
 */
function createEmptyResult(method, note, { sampleSize = 0, confidence = 'low' } = {}) {
  return {
    method,
    lowerBound: null,
    midPoint: null,
    upperBound: null,
    perLow: null,
    perMid: null,
    perHigh: null,
    sampleSize,
    confidence,
    note,
  }
}

export function resolveValuationBandPosition(currentPrice, valuation) {
  const price = toNullableNumber(currentPrice)
  const lowerBound = toNullableNumber(valuation?.lowerBound)
  const upperBound = toNullableNumber(valuation?.upperBound)

  if (price == null || lowerBound == null || upperBound == null) return null
  if (price < lowerBound) return 'below'
  if (price > upperBound) return 'above'
  return 'within'
}

/**
 * 歷史 P/E 區間估值
 * @param {string} code 股票代號
 * @param {Object} opts
 * @param {Array<{date, per}>} opts.perHistory 近 5 年 P/E 歷史（FinMind TaiwanStockPER 日資料；函式內按月取最後一筆）
 * @param {number} opts.epsTTM 最新 trailing 12 月 EPS
 * @returns {{
 *   method: 'historical-per-band' | 'eps-negative' | 'insufficient-data',
 *   lowerBound: number | null,
 *   midPoint: number | null,
 *   upperBound: number | null,
 *   perLow: number | null,
 *   perMid: number | null,
 *   perHigh: number | null,
 *   sampleSize: number,
 *   confidence: 'high' | 'medium' | 'low',
 *   note: string,
 * }}
 */
/**
 * @param {string} code
 * @param {{ perHistory?: Array<{ date?: any, per?: any }>, epsTTM?: number }} [options]
 */
export function computeHistoricalPerBand(code, { perHistory, epsTTM } = {}) {
  const monthlySamples = normalizeMonthlyPerSamples(perHistory)
  const sampleSize = monthlySamples.length
  const normalizedEps = toNullableNumber(epsTTM)

  if (normalizedEps == null) {
    return createEmptyResult('insufficient-data', `${code || 'unknown'} 缺少 EPS_TTM`, {
      sampleSize,
    })
  }

  if (normalizedEps < 0) {
    return createEmptyResult('eps-negative', `${code || 'unknown'} EPS_TTM 為負，無法用 P/E 估值`, {
      sampleSize,
    })
  }

  if (normalizedEps === 0) {
    return createEmptyResult(
      'insufficient-data',
      `${code || 'unknown'} EPS_TTM 為 0，無法用本益比推估`,
      {
        sampleSize,
        confidence: resolveConfidence(sampleSize),
      }
    )
  }

  if (sampleSize < MIN_PER_SAMPLE_SIZE) {
    return createEmptyResult(
      'insufficient-data',
      `${code || 'unknown'} 歷史 P/E 月樣本 ${sampleSize} 個月（需 ≥${MIN_PER_SAMPLE_SIZE} 個月）`,
      {
        sampleSize,
        confidence: resolveConfidence(sampleSize),
      }
    )
  }

  const sorted = [...monthlySamples].sort((left, right) => left - right)
  const perLow = percentile(sorted, 0.2)
  const perMid = percentile(sorted, 0.5)
  const perHigh = percentile(sorted, 0.8)
  const confidence = resolveConfidence(sampleSize)

  return {
    method: 'historical-per-band',
    lowerBound: roundTo(perLow * normalizedEps),
    midPoint: roundTo(perMid * normalizedEps),
    upperBound: roundTo(perHigh * normalizedEps),
    perLow: roundTo(perLow),
    perMid: roundTo(perMid),
    perHigh: roundTo(perHigh),
    sampleSize,
    confidence,
    note: `近 5 年月度 P/E ${sampleSize} 個月，採 20/50/80 分位數`,
  }
}

const MIN_HISTORICAL_SAMPLES = 60

function normalizeNumericSamples(rows = [], field) {
  const values = []
  for (const row of Array.isArray(rows) ? rows : []) {
    const value = toNullableNumber(row?.[field])
    if (value == null || value <= 0) continue
    values.push(value)
  }
  return values
}

function computeSelfPercentile(samples, currentValue) {
  if (!Array.isArray(samples) || samples.length === 0 || currentValue == null) return null
  const safeCurrent = toNullableNumber(currentValue)
  if (safeCurrent == null) return null
  const sorted = [...samples].sort((left, right) => left - right)
  const belowOrEqual = sorted.filter((v) => v <= safeCurrent).length
  return Math.round((belowOrEqual / sorted.length) * 100)
}

/**
 * @typedef {object} HistoricalPercentileResult
 * @property {'historical-percentile' | 'insufficient-data'} method
 * @property {number | null} current — latest value (e.g. 4.8 for 4.8% yield, 1.3 for PBR=1.3x)
 * @property {number | null} percentile — 0-100, where 80 = current value sits in 80th percentile (high end)
 * @property {number | null} p20
 * @property {number | null} p50
 * @property {number | null} p80
 * @property {number} sampleSize
 * @property {'high' | 'medium' | 'low'} confidence
 * @property {string} note
 */

/**
 * 自身歷史 PER 分位（5 年日資料）。Higher percentile means current PER is high
 * relative to history.
 *
 * @param {string} code
 * @param {{ perHistory?: Array<{date?: any, per?: any}>, currentPer?: number | null }} options
 * @returns {HistoricalPercentileResult}
 */
export function computeHistoricalPerPercentile(code, { perHistory, currentPer = null } = {}) {
  const samples = normalizePerSamples(perHistory)
  const sampleSize = samples.length
  const current = toNullableNumber(currentPer)
  if (sampleSize < MIN_HISTORICAL_SAMPLES || current == null) {
    return {
      method: 'insufficient-data',
      current,
      percentile: null,
      p20: null,
      p50: null,
      p80: null,
      sampleSize,
      confidence: resolveConfidence(sampleSize),
      note: `${code || 'unknown'} PER 歷史樣本 ${sampleSize} 筆（需 ≥${MIN_HISTORICAL_SAMPLES}）`,
    }
  }
  const sorted = [...samples].sort((left, right) => left - right)
  return {
    method: 'historical-percentile',
    current: roundTo(current),
    percentile: computeSelfPercentile(samples, current),
    p20: roundTo(percentile(sorted, 0.2)),
    p50: roundTo(percentile(sorted, 0.5)),
    p80: roundTo(percentile(sorted, 0.8)),
    sampleSize,
    confidence: resolveConfidence(sampleSize),
    note: `近 5 年日度 PER ${sampleSize} 筆`,
  }
}

/**
 * 自身歷史殖利率分位（5 年日資料）。Higher percentile means current yield is HIGH
 * relative to history — typically a "便宜" indicator for income investors.
 *
 * @param {string} code
 * @param {{ yieldHistory?: Array<{date?: any, dividendYield?: any}>, currentYield?: number | null }} options
 * @returns {HistoricalPercentileResult}
 */
export function computeHistoricalDividendYieldPercentile(
  code,
  { yieldHistory, currentYield = null } = {}
) {
  const samples = normalizeNumericSamples(yieldHistory, 'dividendYield')
  const sampleSize = samples.length
  const current = toNullableNumber(currentYield)
  if (sampleSize < MIN_HISTORICAL_SAMPLES || current == null) {
    return {
      method: 'insufficient-data',
      current,
      percentile: null,
      p20: null,
      p50: null,
      p80: null,
      sampleSize,
      confidence: resolveConfidence(sampleSize),
      note: `${code || 'unknown'} 殖利率歷史樣本 ${sampleSize} 筆（需 ≥${MIN_HISTORICAL_SAMPLES}）`,
    }
  }
  const sorted = [...samples].sort((left, right) => left - right)
  return {
    method: 'historical-percentile',
    current: roundTo(current),
    percentile: computeSelfPercentile(samples, current),
    p20: roundTo(percentile(sorted, 0.2)),
    p50: roundTo(percentile(sorted, 0.5)),
    p80: roundTo(percentile(sorted, 0.8)),
    sampleSize,
    confidence: resolveConfidence(sampleSize),
    note: `近 5 年日度殖利率 ${sampleSize} 筆`,
  }
}

/**
 * Phase 6.7 R3 batch 2 commit 1 (Charter P4 R2 consensus): yield-derived
 * price band for the 3-method valuation number-line. Mirrors
 * `computeHistoricalPbrBand` — returns price `lowerBound/midPoint/upperBound`
 * when sufficient samples + currentPrice + currentYield > 0.
 *
 * Derivation: yield is INVERSE to price (`yield% = DPS / price`). Given
 * currentPrice + currentYield we get implied `DPS = currentPrice ×
 * currentYield / 100`. Projecting that DPS onto each historical yield
 * percentile gives the price the stock would be at under that yield:
 *   - high yield (p80) → low price (cheap, fair value low)
 *   - mid yield (p50) → mid price
 *   - low yield (p20) → high price (expensive, fair value high)
 *
 * Edge cases (Codex R1 B.2 + Qwen R2 design spec):
 *   - currentPrice ≤ 0 or null → bounds null (preserves test contract)
 *   - currentYield ≤ 0 (no dividend stocks) → bounds null
 *   - any percentile p20/p50/p80 ≤ 0 → bounds null (would divide by zero)
 *   - sampleSize < MIN_HISTORICAL_SAMPLES → method 'insufficient-data',
 *     bounds null (matches PER/PBR band behavior)
 *
 * Useful for income-style stocks (REITs, utilities, 金融) where the
 * historical yield range is the cleanest fair-value signal.
 *
 * @param {string} code
 * @param {{
 *   yieldHistory?: Array<{date?: any, dividendYield?: any}>,
 *   currentYield?: number | null,
 *   currentPrice?: number | null,
 * }} options
 * @returns {HistoricalPercentileResult & { lowerBound: number | null, midPoint: number | null, upperBound: number | null }}
 */
export function computeHistoricalYieldBand(
  code,
  { yieldHistory, currentYield = null, currentPrice = null } = {}
) {
  const samples = normalizeNumericSamples(yieldHistory, 'dividendYield')
  const sampleSize = samples.length
  const current = toNullableNumber(currentYield)
  const price = toNullableNumber(currentPrice)
  if (sampleSize < MIN_HISTORICAL_SAMPLES || current == null) {
    return {
      method: 'insufficient-data',
      current,
      percentile: null,
      p20: null,
      p50: null,
      p80: null,
      lowerBound: null,
      midPoint: null,
      upperBound: null,
      sampleSize,
      confidence: resolveConfidence(sampleSize),
      note: `${code || 'unknown'} 殖利率區間樣本 ${sampleSize} 筆（需 ≥${MIN_HISTORICAL_SAMPLES}）`,
    }
  }
  const sorted = [...samples].sort((left, right) => left - right)
  const p20 = percentile(sorted, 0.2)
  const p50 = percentile(sorted, 0.5)
  const p80 = percentile(sorted, 0.8)
  // Guard derivation: need positive price, positive current yield, and all
  // three percentiles must be positive (otherwise division by zero / NaN).
  const canDerivePrice = price != null && price > 0 && current > 0 && p20 > 0 && p50 > 0 && p80 > 0
  const impliedDps = canDerivePrice ? (price * current) / 100 : null
  return {
    method: 'historical-percentile',
    current: roundTo(current),
    percentile: computeSelfPercentile(samples, current),
    p20: roundTo(p20),
    p50: roundTo(p50),
    p80: roundTo(p80),
    // Inverted because yield is INVERSE to price (high yield → low price).
    lowerBound: impliedDps != null ? roundTo(impliedDps / (p80 / 100)) : null,
    midPoint: impliedDps != null ? roundTo(impliedDps / (p50 / 100)) : null,
    upperBound: impliedDps != null ? roundTo(impliedDps / (p20 / 100)) : null,
    sampleSize,
    confidence: resolveConfidence(sampleSize),
    note: `近 5 年日度殖利率 ${sampleSize} 筆`,
  }
}

/**
 * 自身歷史 PBR 分位 + 估值區間（5 年日資料）。Higher percentile = stock more expensive
 * relative to its own history. Best signal for 金融/傳產/景氣循環股.
 *
 * @param {string} code
 * @param {{ pbrHistory?: Array<{date?: any, pbr?: any}>, currentPbr?: number | null, bookValuePerShare?: number | null }} options
 * @returns {HistoricalPercentileResult & { lowerBound: number | null, midPoint: number | null, upperBound: number | null }}
 */
export function computeHistoricalPbrBand(
  code,
  { pbrHistory, currentPbr = null, bookValuePerShare = null } = {}
) {
  const samples = normalizeNumericSamples(pbrHistory, 'pbr')
  const sampleSize = samples.length
  const current = toNullableNumber(currentPbr)
  const bookValue = toNullableNumber(bookValuePerShare)
  if (sampleSize < MIN_HISTORICAL_SAMPLES || current == null) {
    return {
      method: 'insufficient-data',
      current,
      percentile: null,
      p20: null,
      p50: null,
      p80: null,
      lowerBound: null,
      midPoint: null,
      upperBound: null,
      sampleSize,
      confidence: resolveConfidence(sampleSize),
      note: `${code || 'unknown'} PBR 歷史樣本 ${sampleSize} 筆（需 ≥${MIN_HISTORICAL_SAMPLES}）`,
    }
  }
  const sorted = [...samples].sort((left, right) => left - right)
  const p20 = percentile(sorted, 0.2)
  const p50 = percentile(sorted, 0.5)
  const p80 = percentile(sorted, 0.8)
  return {
    method: 'historical-percentile',
    current: roundTo(current),
    percentile: computeSelfPercentile(samples, current),
    p20: roundTo(p20),
    p50: roundTo(p50),
    p80: roundTo(p80),
    lowerBound: bookValue != null ? roundTo(p20 * bookValue) : null,
    midPoint: bookValue != null ? roundTo(p50 * bookValue) : null,
    upperBound: bookValue != null ? roundTo(p80 * bookValue) : null,
    sampleSize,
    confidence: resolveConfidence(sampleSize),
    note: `近 5 年日度 PBR ${sampleSize} 筆`,
  }
}
