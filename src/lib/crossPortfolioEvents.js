// @ts-check
import { inferEventType, getEventTypeLabel } from './eventTypeMeta.js'

const STOCK_CODE_RE = /\d{4,6}[A-Z]?L?/i

function normalizeText(value = '') {
  return String(value || '').trim()
}

function normalizeDateKey(value = '') {
  const normalized = normalizeText(value).replace(/\//g, '-').slice(0, 10)
  return normalized || 'undated'
}

function normalizeCode(value = '') {
  const matched = normalizeText(value).match(STOCK_CODE_RE)?.[0] || ''
  return matched ? matched.toUpperCase() : ''
}

function normalizePortfolio(portfolio = {}) {
  const id = normalizeText(portfolio?.id || portfolio?.key || portfolio?.portfolioId)
  if (!id) return null
  const holdings = Array.isArray(portfolio?.holdings) ? portfolio.holdings : []
  const holdingCodes = Array.from(
    new Set(
      [
        ...(Array.isArray(portfolio?.holdingCodes) ? portfolio.holdingCodes : []),
        ...holdings.map((holding) => holding?.code || holding?.stockCode || holding?.ticker),
      ]
        .map(normalizeCode)
        .filter(Boolean)
    )
  )
  return {
    id,
    name: normalizeText(portfolio?.name || portfolio?.displayName || portfolio?.label || id) || id,
    holdingCodes,
  }
}

function parseStockDescriptor(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const code = normalizeCode(value?.code || value?.stockCode || value?.ticker || value?.id)
    if (!code) return null
    return {
      code,
      name: normalizeText(value?.name || value?.stockName || value?.label || code) || code,
    }
  }

  const raw = normalizeText(value)
  const code = normalizeCode(raw)
  if (!code) return null
  const name =
    raw
      .replace(code, ' ')
      .replace(/[()（）-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || code
  return { code, name }
}

function extractStockDescriptors(event = {}) {
  const candidates = [
    ...(Array.isArray(event?.stocks) ? event.stocks : []),
    ...(Array.isArray(event?.stockCodes) ? event.stockCodes : []),
    ...(Array.isArray(event?.relatedStocks) ? event.relatedStocks : []),
    event?.code,
    event?.stockCode,
    event?.ticker,
  ]
  const byCode = new Map()
  candidates.forEach((candidate) => {
    const descriptor = parseStockDescriptor(candidate)
    if (!descriptor || byCode.has(descriptor.code)) return
    byCode.set(descriptor.code, descriptor)
  })
  return Array.from(byCode.values()).sort((left, right) => left.code.localeCompare(right.code))
}

function extractPortfolioEvents(portfolio = {}) {
  if (Array.isArray(portfolio?.events)) return portfolio.events
  if (Array.isArray(portfolio?.newsEvents)) return portfolio.newsEvents
  if (Array.isArray(portfolio?.pendingEvents)) return portfolio.pendingEvents
  return []
}

function normalizeEventTypeKey(event = {}) {
  return (
    inferEventType(event) ||
    normalizeText(event?.eventType || event?.type || event?.catalystType).toLowerCase() ||
    'event'
  )
}

function resolveEventTitle(event = {}, eventTypeKey = 'event') {
  const explicit = normalizeText(event?.eventLabel || event?.label || event?.title)
  if (explicit) return explicit
  return getEventTypeLabel(eventTypeKey)
}

function buildEventLabel(event = {}, stockDescriptors = [], eventTypeKey = 'event') {
  const date = normalizeDateKey(event?.date || event?.eventDate || event?.startDate)
  const stockText = stockDescriptors
    .map((item) => (item.name && item.name !== item.code ? `${item.name} ${item.code}` : item.code))
    .join(' / ')
  return `${date} ${resolveEventTitle(event, eventTypeKey)}${stockText ? ` (${stockText})` : ''}`
}

function normalizeFlatEventPortfolio(event = {}, portfolioById = new Map()) {
  const portfolioId = normalizeText(
    event?.portfolioId || event?.portfolioKey || event?.ownerPortfolioId || event?.sourcePortfolioId
  )
  if (!portfolioId) return null
  const fallback = portfolioById.get(portfolioId)
  return {
    id: portfolioId,
    name:
      normalizeText(event?.portfolioName || event?.portfolioLabel) || fallback?.name || portfolioId,
    holdingCodes: fallback?.holdingCodes || [],
  }
}

function addRecord(records, seen, event, portfolio) {
  if (!event || typeof event !== 'object' || !portfolio?.id) return
  if (event?.recordType === 'news') return
  const stockDescriptors = extractStockDescriptors(event)
  const stockCodes = stockDescriptors.map((item) => item.code)
  if (stockCodes.length === 0) return

  const eventType = normalizeEventTypeKey(event)
  const eventDate = normalizeDateKey(event?.date || event?.eventDate || event?.startDate)
  const dedupKey = `${eventDate}-${eventType}-${stockCodes.length}-${stockCodes.join(',')}`
  const eventIdentity = normalizeText(event?.id || event?.eventId || event?.title || dedupKey)
  const recordKey = `${portfolio.id}:${dedupKey}:${eventIdentity}`
  if (seen.has(recordKey)) return
  seen.add(recordKey)
  records.push({
    event,
    portfolio,
    stockDescriptors,
    stockCodes,
    eventType,
    eventDate,
    dedupKey,
    eventIdentity,
  })
}

/**
 * @param {{events?: any[], portfolios?: any[], activePortfolioId?: string}} input
 * @returns {Array<{eventId: string, eventLabel: string, portfolios: Array<{id: string, name: string, sharedStockCodes: string[]}>, dedupKey: string}>}
 */
export function buildCrossPortfolioEventMatrix({
  events = [],
  portfolios = [],
  activePortfolioId = '',
} = {}) {
  const portfolioRows = (Array.isArray(portfolios) ? portfolios : [])
    .map((portfolio) => ({ raw: portfolio, normalized: normalizePortfolio(portfolio) }))
    .filter((row) => row.normalized)
  const normalizedPortfolios = portfolioRows.map((row) => row.normalized)
  const portfolioById = new Map(normalizedPortfolios.map((portfolio) => [portfolio.id, portfolio]))
  const records = []
  const seen = new Set()

  portfolioRows.forEach(({ raw, normalized }) => {
    extractPortfolioEvents(raw).forEach((event) => addRecord(records, seen, event, normalized))
  })
  ;(Array.isArray(events) ? events : []).forEach((event) => {
    const portfolio = normalizeFlatEventPortfolio(event, portfolioById)
    if (portfolio) addRecord(records, seen, event, portfolio)
  })

  const portfolioIds = new Set([
    ...normalizedPortfolios.map((portfolio) => portfolio.id),
    ...records.map((record) => record.portfolio.id),
  ])
  if (portfolioIds.size <= 1) return []

  const normalizedActiveId = normalizeText(activePortfolioId)
  const groups = new Map()
  records.forEach((record) => {
    const groupKey = `${record.dedupKey}::${record.eventIdentity}`
    const current = groups.get(groupKey) || []
    current.push(record)
    groups.set(groupKey, current)
  })

  return Array.from(groups.values())
    .map((groupRecords) => {
      const portfolioRows = new Map()
      groupRecords.forEach((record) => {
        const existing = portfolioRows.get(record.portfolio.id) || {
          id: record.portfolio.id,
          name: record.portfolio.name,
          sharedStockCodes: [],
        }
        existing.sharedStockCodes = Array.from(
          new Set([...existing.sharedStockCodes, ...record.stockCodes])
        ).sort()
        portfolioRows.set(record.portfolio.id, existing)
      })

      const portfoliosForEvent = Array.from(portfolioRows.values()).sort((left, right) => {
        if (left.id === normalizedActiveId) return -1
        if (right.id === normalizedActiveId) return 1
        return left.name.localeCompare(right.name)
      })
      const first = groupRecords[0]
      const dedupKey = first?.dedupKey || ''
      return {
        eventId: normalizeText(first?.event?.id || first?.event?.eventId) || dedupKey,
        eventLabel: buildEventLabel(first?.event, first?.stockDescriptors, first?.eventType),
        portfolios: portfoliosForEvent,
        dedupKey,
      }
    })
    .filter(
      (row) =>
        row.portfolios.length > 1 &&
        (!normalizedActiveId ||
          row.portfolios.some((portfolio) => portfolio.id === normalizedActiveId))
    )
    .sort((left, right) => left.eventLabel.localeCompare(right.eventLabel))
}

export function formatCrossPortfolioEventsForPrompt(matrix = [], { limit = 8 } = {}) {
  return (Array.isArray(matrix) ? matrix : [])
    .slice(0, limit)
    .map((event) => {
      const portfolioNames = (event.portfolios || [])
        .map((portfolio) => portfolio.name || portfolio.id)
        .filter(Boolean)
        .join(' / ')
      return `- ${event.eventLabel} · 影響 portfolio: ${portfolioNames}`
    })
    .join('\n')
}
