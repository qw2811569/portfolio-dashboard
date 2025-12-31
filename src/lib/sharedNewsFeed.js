// @ts-check
import { normalizeEventRecord } from './events.js'
import {
  selectNewsFeedEventSource,
  industryNewsEventMentionsStock,
  buildIndustryNewsItemsFromNewsEvents,
} from './holdingIndustryNews.js'
import { getRelatedStockCode } from './newsItemContract.js'
import { normalizeNewsSourceQualityMode } from './newsSourceQuality.js'
import {
  createNewsFeedRequest,
  getNewsFeedQualityPolicyMode,
  readNewsFeedRequestCache,
  getItemId,
  getRelatedStockCodes,
  inferImpact,
  normalizeSourceLabel,
  summarizeItem,
} from './newsPanelHelpers.js'
import { newsEmptyCopyByCodeFromCoverage } from './newsEmptyReasonCopy.js'

const listeners = new Map()
const pending = new Map()
const projections = new WeakMap()
const sessionId = Array.from(globalThis.crypto.getRandomValues(new Uint32Array(4))).join('-')
let sequence = 0
export function getSharedNewsQualityMode() {
  return getNewsFeedQualityPolicyMode()
}

export function sharedNewsFeedIdentity(codes, qualityPolicyMode = 'off', scope = '') {
  const canonical = [
    ...new Set((Array.isArray(codes) ? codes : []).map(getRelatedStockCode).filter(Boolean)),
  ].sort()
  return {
    scope,
    codes: canonical,
    codesKey: canonical.join(','),
    mode: normalizeNewsSourceQualityMode(qualityPolicyMode),
    key: `${scope}:canonical-coverage:${canonical.join(',')}:${normalizeNewsSourceQualityMode(qualityPolicyMode)}`,
  }
}

function normalizeNewsFeedEvent(item = {}, index = 0, sourceUpdatedAt = '') {
  const date = item.pubDate || item.publishedAt || item.date || sourceUpdatedAt
  const relatedStocks = Array.isArray(item.relatedStocks) ? item.relatedStocks : []
  const codes = getRelatedStockCodes(item)
  const marketContext = item.marketContext === true
  if (!date || (codes.length === 0 && !marketContext)) return null

  const impact = inferImpact(item)
  const pred = impact === 'positive' ? 'up' : impact === 'negative' ? 'down' : 'neutral'
  const source = normalizeSourceLabel(item.source || 'Google News')

  return normalizeEventRecord({
    id: `news-feed-${getItemId(item, index)}`,
    date,
    eventDate: date,
    publishedAt: date,
    pubDate: date,
    title: item.title || '未命名新聞',
    detail: summarizeItem(item),
    description: item.description || '',
    link: item.link || '',
    source,
    canonicalSource: 'news-feed',
    eventType: 'informational',
    type: 'informational',
    recordType: 'news',
    pred,
    predReason: source,
    catalystType: 'holding',
    impact: pred === 'down' ? 'high' : 'medium',
    status: 'pending',
    stocks: relatedStocks.map((stock) => {
      const code = String(stock?.code || stock || '').trim()
      const name = String(stock?.name || '').trim()
      return name ? `${name} ${code}` : code
    }),
    relatedStocks,
    sourceUpdatedAt,
    qualityTier: item.qualityTier || '',
    qualityFlags: Array.isArray(item.qualityFlags) ? item.qualityFlags : [],
    qualityPolicyMode: item.qualityPolicyMode || '',
    marketContext,
  })
}

function projectPayload(payload, identity) {
  if (projections.has(payload)) return projections.get(payload)
  const provenance = `${sessionId}:${++sequence}`
  // Only sourceItems has a producer that can distinguish raw news from preview wrapping.
  const events = (Array.isArray(payload.sourceItems) ? payload.sourceItems : [])
    .map((item, index) => normalizeNewsFeedEvent(item, index, payload.metadata?.collectedAt || ''))
    .filter(Boolean)
    .map((event) => ({ ...event, newsFeedProvenance: provenance }))
  const snapshot = { payload, events, identity: identity.key, provenance }
  projections.set(payload, snapshot)
  return snapshot
}

export function subscribeSharedNewsFeed(identity, listener) {
  const subscribers = listeners.get(identity.key) || new Set()
  listeners.set(identity.key, subscribers)
  subscribers.add(listener)
  return () => {
    subscribers.delete(listener)
    if (!subscribers.size) listeners.delete(identity.key)
  }
}

function publish(identity, snapshot) {
  for (const listener of listeners.get(identity.key) || []) listener(snapshot)
}

export function readSharedNewsFeed(identity) {
  const entry = readNewsFeedRequestCache(
    `${identity.scope}:canonical-coverage:${identity.codesKey}`,
    identity.mode
  )
  return entry?.status === 'resolved' ? projectPayload(entry.payload, identity) : null
}

export function requestSharedNewsFeed(
  codes,
  qualityPolicyMode = getSharedNewsQualityMode(),
  scope = ''
) {
  const identity = sharedNewsFeedIdentity(codes, qualityPolicyMode, scope)
  if (pending.has(identity.key)) return pending.get(identity.key)
  const cached = readSharedNewsFeed(identity)
  if (cached) {
    publish(identity, cached)
    return Promise.resolve(cached)
  }
  const entry = createNewsFeedRequest(
    `${identity.scope}:canonical-coverage:${identity.codesKey}`,
    identity.codesKey,
    identity.codes,
    identity.mode
  )
  const promise = entry.promise
    .then((payload) => {
      const snapshot = projectPayload(payload, identity)
      publish(identity, snapshot)
      return snapshot
    })
    .finally(() => pending.delete(identity.key))
  pending.set(identity.key, promise)
  return promise
}

export function mergeSharedNewsEvents(events, snapshot) {
  if (!snapshot || snapshot.payload.error) return events
  const byId = new Map(events.map((event) => [event.id, event]))
  for (const event of snapshot.events) {
    const existing = byId.get(event.id)
    byId.set(
      event.id,
      existing
        ? { ...existing, newsFeedSource: event, newsFeedProvenance: event.newsFeedProvenance }
        : event
    )
  }
  return [...byId.values()]
}

export function sharedNewsEmptyCopy(snapshot, events, codes, displayNameByCode = {}) {
  return projectEmptyCopy(snapshot, events, codes, displayNameByCode, null)
}

export function sharedHoldingNewsEmptyCopy(
  snapshot,
  events,
  codes,
  displayNameByCode = {},
  now = new Date()
) {
  return projectEmptyCopy(snapshot, events, codes, displayNameByCode, now)
}

function isOutsideHoldingNewsWindow(event, code, name, now) {
  // Single-row validation uses the card's source, relevance, quality and Taipei date rules.
  // Its selector filters before dedupe (date is part of the key), with no pre-window cap.
  // The projection already selected the card's source; do not unwrap another nested source.
  const source = { ...event }
  delete source.newsFeedSource
  const items = buildIndustryNewsItemsFromNewsEvents({
    stockCode: code,
    stockName: name,
    newsEvents: [source],
    now,
    maxDayDelta: Infinity,
  })
  return items.length === 1 && items[0].dayDelta < -8
}

function projectEmptyCopy(snapshot, events, codes, displayNameByCode, now) {
  if (!snapshot || snapshot.payload.error) return {}
  // Unknown nested sources block every code; history never receives new provenance.
  const sources = events.map(selectNewsFeedEventSource)
  if (sources.some((source) => !source)) return {}
  const copies = newsEmptyCopyByCodeFromCoverage(snapshot.payload, codes)
  return Object.fromEntries(
    Object.entries(copies).filter(([code]) => {
      const relevant = sources.filter(
        (event) =>
          event.canonicalSource === 'news-feed' &&
          industryNewsEventMentionsStock(event, code, displayNameByCode[code] || '')
      )
      return relevant.every(
        (event) =>
          (snapshot.events.includes(event) && event.newsFeedProvenance === snapshot.provenance) ||
          (now !== null &&
            !snapshot.events.includes(event) &&
            isOutsideHoldingNewsWindow(event, code, displayNameByCode[code] || '', now))
      )
    })
  )
}
