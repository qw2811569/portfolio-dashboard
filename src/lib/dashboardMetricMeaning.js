// @ts-check
import { normalizeHoldings } from './holdings.js'
import { formatLeftOutNote, summarizeDayValuation } from './dayValuation.js'
import { isInvalidQtyLike } from './holdingDisplayMetrics.js'
import { getInstrumentTypeLabel } from './instrumentTypes.js'
import { parseFormattedNumber, toNullableNumber } from './numericUtils.js'
import { PORTFOLIO_CLOUD_FAILURE_REASONS } from '../hooks/usePortfolioReadingsRuntime.js'
import { filterActiveTradeLog } from './portfolioListsMerge.js'

/** Selected values are usable only when the current attempt endorses this exact version. */
export function confirmedMetricField(readings, portfolioId, field) {
  const record = readings?.fields?.[field]
  const selected = record?.selected
  const attempt = record?.latestAttempt
  return portfolioId &&
    readings?.activePortfolioId === portfolioId &&
    record?.portfolioId === portfolioId &&
    selected?.portfolioId === portfolioId &&
    selected?.status === 'confirmed' &&
    Array.isArray(selected.value) &&
    Number.isInteger(selected.requestId) &&
    Number.isInteger(selected.dataVersion) &&
    (attempt?.status === 'confirmed' ||
      (attempt?.status === 'failed' && PORTFOLIO_CLOUD_FAILURE_REASONS.includes(attempt.reason))) &&
    attempt.selectedRequestId === selected.requestId &&
    attempt.selectedDataVersion === selected.dataVersion
    ? selected
    : null
}

export function effectiveMetricHoldings(holdings) {
  return (Array.isArray(holdings) ? holdings : []).filter((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return false
    if (isInvalidQtyLike(row)) return false
    const qty = parseFormattedNumber(row.qty)
    return qty != null && qty > 0
  })
}

function compareUnicodeLabels(a, b) {
  const left = Array.from(a, (char) => char.codePointAt(0))
  const right = Array.from(b, (char) => char.codePointAt(0))
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index]
  }
  return left.length - right.length
}

export function holdingTypeBreakdown(holdings) {
  const counts = new Map()
  for (const row of effectiveMetricHoldings(holdings)) {
    const label = getInstrumentTypeLabel(row).trim() || '未分類'
    counts.set(label, (counts.get(label) || 0) + 1)
  }
  return [...counts]
    .sort(([a, n], [b, m]) => m - n || compareUnicodeLabels(a, b))
    .map(([label, count]) => `${label} ${count}`)
    .join(' · ')
}

export function holdingValueMeaning(holdings, confirmed, trades, explicitInvalidQtyCount = 0) {
  const activeTrades = trades == null ? null : filterActiveTradeLog(trades)
  if (!confirmed) return { value: null, helper: '目前無法確認持倉，先別據此判斷曝險。' }
  const parsedExplicit = toNullableNumber(explicitInvalidQtyCount)
  const invalidQtyCount = Math.max(
    (Array.isArray(holdings) ? holdings : []).filter(isInvalidQtyLike).length,
    parsedExplicit != null && parsedExplicit > 0 ? Math.trunc(parsedExplicit) : 0
  )
  const rows = effectiveMetricHoldings(holdings)
  if (!rows.length) {
    if (invalidQtyCount > 0) {
      return { value: null, helper: `${invalidQtyCount} 檔股數讀不到，無法計算完整曝險` }
    }
    return activeTrades == null
      ? { value: null, helper: '目前無法確認持倉，先別據此判斷曝險。' }
      : {
          value: 0,
          helper: activeTrades.length
            ? '目前沒有持倉部位，這格沒有市場曝險。'
            : '這裡沒有部位，先上傳成交單',
        }
  }
  const { leftOutCount: missing, totalValue: value } = summarizeDayValuation(rows)
  const invalidQtySuffix = invalidQtyCount > 0 ? `；少算 ${invalidQtyCount} 檔股數讀不到` : ''
  if (missing > 0)
    return value != null
      ? { value, helper: `${formatLeftOutNote(missing)}${invalidQtySuffix}` }
      : {
          value: null,
          helper: `${missing} 檔沒有當天報價，不能用這格判斷完整曝險${invalidQtySuffix}`,
        }
  return {
    value,
    helper:
      invalidQtyCount > 0 ? `少算 ${invalidQtyCount} 檔股數讀不到` : '這些錢還在市場裡，會跟著漲跌',
  }
}

const count = (value) => Number.isInteger(value) && value >= 0
export function recentHitMeaning(details) {
  if (!details) return { value: null, helper: '這格沒有明細可以核對' }
  const {
    hitRate: rate,
    consideredEntries: considered,
    scoredEntries: scored,
    assessmentTotal: total,
    fallbackCount: fallback,
  } = details
  const days = details.totalDays ?? scored
  const validRate = Number.isFinite(rate) && rate >= 0 && rate <= 100
  const result = (helper, value = validRate ? rate : null) => ({ value, helper })
  if (![considered, scored, total, fallback].every(count) || (!validRate && scored > 0))
    return result('評分與比率無法核對，先別用這格判斷表現。', null)
  if (!validRate)
    return result(
      considered > 0
        ? '有紀錄但無法評分，不能據此判斷命中表現。'
        : '沒有可評分的紀錄，不能據此判斷命中表現。'
    )
  if (!count(days) || days === 0) return result('這個比率的樣本天數不明，先別據此判斷表現。')
  if (total > 0) {
    if (fallback >= days) return result('評分明細與天數對不上，先別用這格判斷表現。')
    if (fallback > 0)
      return result(
        days <= 2
          ? '樣本很少，也有缺逐項核對的天，先別當成穩定表現。'
          : '有些天缺逐項核對，先別把這個比率當成可靠結論。'
      )
    return result(
      days <= 2 ? '只有一兩天的樣本，還看不出穩不穩' : '這是這幾天的結果，還不能當成穩定水準。'
    )
  }
  return result(
    fallback === days ? '這個比率缺逐項核對，先別當成可靠結論。' : '算得出數字，但沒有可核對的細項'
  )
}

/** Book rows are selected before normalization; normalization must never create an effective qty. */
export function metricHoldingsFromSelection(selected, displayed) {
  const rows = effectiveMetricHoldings(selected?.value)
  return rows.map((raw) => {
    const current = (Array.isArray(displayed) ? displayed : []).find(
      (row) =>
        String(row?.code).trim() === String(raw.code).trim() &&
        parseFormattedNumber(row?.qty) === parseFormattedNumber(raw.qty)
    )
    return current ? { ...current, type: getInstrumentTypeLabel(raw) } : raw
  })
}

/** The visible book must have caught up before exposing a newly selected classification. */
export function metricBookMatches(selected, displayed) {
  const rows = normalizeHoldings(selected?.value)
  const current = normalizeHoldings(displayed)
  return (
    rows.length === current.length &&
    rows.every(
      (raw, index) =>
        raw.code === current[index].code &&
        raw.qty === current[index].qty &&
        raw.cost === current[index].cost
    )
  )
}
