import { createHash } from 'crypto'
import {
  attachSourceProvenance,
  createSourceResult,
  createStockDataSource,
  normalizeFallbackReason,
  normalizeSourceProvenance,
} from '../../src/lib/dataAdapters/sourceAdapter.js'

const CNYES_API_BASE = 'https://marketinfo.api.cnyes.com/mi/api/v1/financialIndicator/targetPrice'
const CNYES_TIMEOUT_MS = 8000
const CNYES_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36'

function normalizeTicker(value) {
  return String(value || '')
    .trim()
    .toUpperCase()
}

function parsePositiveNumber(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function normalizeDate(value) {
  const raw = String(value || '').trim()
  if (!raw) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw

  const normalized = raw.replace(/[/.]/g, '-')
  const match = normalized.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if (match) {
    const [, year, month, day] = match
    return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
  }

  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) return null

  const year = parsed.getUTCFullYear()
  const month = String(parsed.getUTCMonth() + 1).padStart(2, '0')
  const day = String(parsed.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function withCnyesProvenance(result) {
  const reason = String(result?.reason || '').trim()
  const isFallback = Boolean(reason && reason !== 'no_target_data')
  const provenance = normalizeSourceProvenance({
    source: 'cnyes',
    fetchedAt: new Date().toISOString(),
    freshness: isFallback ? 'fallback' : 'live',
    preliminary: false,
    fallbackReason: isFallback ? normalizeFallbackReason(reason) : null,
  })
  if (result?.aggregate && typeof result.aggregate === 'object') {
    attachSourceProvenance(result.aggregate, provenance)
  }
  return {
    ...(result && typeof result === 'object' ? result : {}),
    provenance,
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const CNYES_ROW_KEYS = new Set([
  'symbolId',
  'rateDate',
  'feHigh',
  'feLow',
  'feMean',
  'feMedian',
  'numEst',
  'targetValuation',
])

function isValidCnyesPayloadShape(payload, normalizedCode) {
  if (!isPlainObject(payload)) return false
  if (!Object.prototype.hasOwnProperty.call(payload, 'data')) return false
  if (payload.statusCode != null && payload.statusCode !== 200 && payload.statusCode !== 404) {
    return false
  }
  const data = payload.data
  if (data === null) return true
  if (!isPlainObject(data)) return false
  let row = data
  if (Object.prototype.hasOwnProperty.call(data, 'targetValuation')) {
    if (data.targetValuation === null) return true
    if (!isPlainObject(data.targetValuation)) return false
    if (!Object.prototype.hasOwnProperty.call(data.targetValuation, 'data')) return false
    if (data.targetValuation.data === null) return true
    if (!isPlainObject(data.targetValuation.data)) return false
    row = data.targetValuation.data
  }
  if (row.symbolId != null) {
    if (typeof row.symbolId !== 'string') return false
    const symbolId = row.symbolId.trim().toUpperCase()
    if (symbolId && normalizedCode && !symbolId.includes(`:${normalizedCode}:`)) return false
  }
  if (
    row.numEst != null &&
    row.numEst !== 0 &&
    row.numEst !== '0' &&
    parsePositiveNumber(row.numEst) == null
  ) {
    return false
  }
  const keys = Object.keys(row)
  if (keys.length === 0) return true
  return keys.some((key) => CNYES_ROW_KEYS.has(key))
}

export function normalizeCnyesAggregatePayload(payload) {
  const row = payload?.data?.targetValuation?.data || payload?.data || null
  if (!row || typeof row !== 'object') return null

  const medianTarget = parsePositiveNumber(row.feMedian)
  const meanTarget = parsePositiveNumber(row.feMean)
  const min = parsePositiveNumber(row.feLow)
  const max = parsePositiveNumber(row.feHigh)
  const firmsCount = Number(row.numEst)
  const rateDate = normalizeDate(row.rateDate)

  if (!medianTarget && !meanTarget && !min && !max) return null
  if (!Number.isFinite(firmsCount) || firmsCount <= 0) return null

  return {
    medianTarget,
    meanTarget,
    min,
    max,
    firmsCount,
    numEst: firmsCount,
    rateDate,
  }
}

export async function fetchCnyesAggregate(
  code,
  { timeoutMs = CNYES_TIMEOUT_MS, fetchImpl = fetch } = {}
) {
  const normalizedCode = normalizeTicker(code)
  if (!normalizedCode) {
    return withCnyesProvenance({ source: 'cnyes', aggregate: null, reason: 'invalid_code' })
  }

  const url = `${CNYES_API_BASE}/TWS:${normalizedCode}:STOCK`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetchImpl(url, {
      headers: {
        'User-Agent': CNYES_USER_AGENT,
      },
      signal: controller.signal,
    })

    if (response.status === 404) {
      return withCnyesProvenance({ source: 'cnyes', aggregate: null, reason: 'no_target_data' })
    }

    if (!response.ok) {
      return withCnyesProvenance({
        source: 'cnyes',
        aggregate: null,
        reason: `http_${response.status}`,
      })
    }

    let payload
    try {
      payload = await response.json()
    } catch (parseError) {
      if (
        parseError?.name === 'AbortError' ||
        parseError?.name === 'TimeoutError' ||
        controller.signal.aborted
      ) {
        return withCnyesProvenance({ source: 'cnyes', aggregate: null, reason: 'timeout' })
      }
      if (parseError instanceof SyntaxError) {
        return withCnyesProvenance({
          source: 'cnyes',
          aggregate: null,
          reason: 'upstream_schema_error',
        })
      }
      throw parseError
    }

    if (!isValidCnyesPayloadShape(payload, normalizedCode)) {
      return withCnyesProvenance({
        source: 'cnyes',
        aggregate: null,
        reason: 'upstream_schema_error',
      })
    }

    const aggregate = normalizeCnyesAggregatePayload(payload)
    if (!aggregate) {
      return withCnyesProvenance({ source: 'cnyes', aggregate: null, reason: 'no_target_data' })
    }

    return withCnyesProvenance({
      source: 'cnyes',
      aggregate,
      rawHtml: null,
    })
  } catch (error) {
    if (
      error?.name === 'AbortError' ||
      error?.name === 'TimeoutError' ||
      controller.signal.aborted
    ) {
      return withCnyesProvenance({ source: 'cnyes', aggregate: null, reason: 'timeout' })
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

export async function fetchCnyesAggregateSourceResult(code, options = {}) {
  const payload = await fetchCnyesAggregate(code, options)
  return createSourceResult(payload.aggregate, payload.provenance || { source: 'cnyes' })
}

export const cnyesTargetPriceSourceAdapter = createStockDataSource({
  name: 'cnyes:target-price',
  source: 'cnyes',
  canSatisfy(query) {
    const code = typeof query === 'string' ? query : query?.code
    return Boolean(normalizeTicker(code))
  },
  async fetch(query) {
    const code = typeof query === 'string' ? query : query?.code
    const options = query && typeof query === 'object' ? query : {}
    const payload = await fetchCnyesAggregate(code, options)
    return payload.aggregate
  },
})

export function buildCnyesAggregateItem(stock, aggregate) {
  const id = createHash('sha1')
    .update(
      [stock.code, aggregate.rateDate, aggregate.min, aggregate.max, aggregate.firmsCount].join('|')
    )
    .digest('hex')
    .slice(0, 16)

  const evidenceParts = [
    Number.isFinite(Number(aggregate.firmsCount)) ? `${aggregate.firmsCount} 家機構估值` : '',
    Number.isFinite(Number(aggregate.meanTarget)) ? `均值 ${aggregate.meanTarget}` : '',
    Number.isFinite(Number(aggregate.medianTarget)) ? `中位數 ${aggregate.medianTarget}` : '',
    Number.isFinite(Number(aggregate.min)) ? `最低 ${aggregate.min}` : '',
    Number.isFinite(Number(aggregate.max)) ? `最高 ${aggregate.max}` : '',
  ].filter(Boolean)

  return {
    id,
    hash: id,
    title: `${stock.name}(${stock.code}) Cnyes 目標價共識`,
    url: `https://marketinfo.api.cnyes.com/mi/api/v1/financialIndicator/targetPrice/TWS:${stock.code}:STOCK`,
    source: 'cnyes_aggregate',
    publishedAt: aggregate.rateDate,
    snippet: evidenceParts.join('，'),
    summary: evidenceParts.join('，'),
    aggregate: {
      medianTarget: aggregate.medianTarget,
      meanTarget: aggregate.meanTarget,
      min: aggregate.min,
      max: aggregate.max,
      firmsCount: aggregate.firmsCount,
      numEst: aggregate.numEst,
      rateDate: aggregate.rateDate,
    },
    target: null,
    targetType: 'aggregate',
    targetEvidence: evidenceParts.join('，'),
    firm: '',
    stance: 'unknown',
    tags: ['cnyes', 'aggregate'],
    confidence: null,
    extractedAt: new Date().toISOString(),
    rank: 1,
  }
}
