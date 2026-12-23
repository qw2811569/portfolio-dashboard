// @ts-check

export const NEWS_ITEM_TYPE = Object.freeze({
  NEWS: 'news',
  EVENT: 'event',
  SYSTEM_REMINDER: 'system-reminder',
})

const NEWS_ITEM_TYPE_VALUES = new Set(Object.values(NEWS_ITEM_TYPE))
const TRACKING_QUERY_KEY =
  /^(?:utm_.+|stock|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|_hsenc|_hsmi|igshid|mkt_tok|oc|hl|gl|ceid)$/iu

/**
 * Produce the stable identity used by every news-feed producer and consumer.
 * The original link remains the click target; this normalized value is only
 * the dedupe identity.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeNewsDedupeLink(value = '') {
  const raw = String(value || '')
    .trim()
    .replace(/&amp;/giu, '&')
  if (!raw) return ''

  try {
    const url = new URL(raw)
    url.protocol = 'https:'
    url.hostname = url.hostname.replace(/^www\./iu, '').toLowerCase()
    url.pathname = (url.pathname.replace(/\/+$/u, '') || '/').toLowerCase()

    const embedded = url.searchParams.get('url') || url.searchParams.get('u')
    if (embedded && /^https?:\/\//iu.test(embedded)) {
      return normalizeNewsDedupeLink(embedded)
    }

    if (url.hostname === 'news.google.com') {
      url.search = ''
      url.hash = ''
      return url.toString()
    }

    for (const key of Array.from(url.searchParams.keys())) {
      if (TRACKING_QUERY_KEY.test(key)) url.searchParams.delete(key)
    }
    url.searchParams.sort()
    url.hash = ''
    return url.toString()
  } catch {
    return raw.split('#')[0].split('?')[0]
  }
}

/**
 * Canonical stock-code identity shared by the dedupe merge and the collector's
 * coverage reconcile (#1081 Codex R2): trimmed, upper-cased, from an object's
 * `code` / `stockCode` / `ticker` or a bare string.
 *
 * @param {unknown} stock
 * @returns {string}
 */
export function getRelatedStockCode(stock) {
  if (stock && typeof stock === 'object') {
    return String(
      /** @type {{ code?: unknown, stockCode?: unknown, ticker?: unknown }} */ (stock).code ||
        /** @type {{ stockCode?: unknown }} */ (stock).stockCode ||
        /** @type {{ ticker?: unknown }} */ (stock).ticker ||
        ''
    )
      .trim()
      .toUpperCase()
  }
  return String(stock || '')
    .trim()
    .toUpperCase()
}

/**
 * @param {unknown[]} left
 * @param {unknown[]} right
 */
function mergeRelatedStocks(left = [], right = []) {
  const merged = []
  const seenCodes = new Set()
  for (const stock of [...left, ...right]) {
    const code = getRelatedStockCode(stock)
    if (!code || seenCodes.has(code)) continue
    seenCodes.add(code)
    merged.push(stock && typeof stock === 'object' ? { ...stock } : stock)
  }
  return merged
}

/**
 * Publication instant of a news item (ms since epoch), 0 when unknown.
 *
 * @param {Record<string, any>} item
 */
function getNewsItemPublishedMs(item) {
  const raw = item?.publishedAt || item?.pubDate || item?.date || null
  if (!raw) return 0
  const ms = new Date(raw).getTime()
  return Number.isFinite(ms) ? ms : 0
}

/**
 * Dedupe a persisted or freshly collected news feed by normalized URL while
 * retaining the union of every holding identity attached to that article.
 *
 * Newest payload wins (#1083): when two rows share a normalized link, the row
 * with the later publication instant supplies the persisted fields (title,
 * publishedAt, source, …) and the related-stock union is kept on it. The old
 * first-wins rule silently persisted the OLDER copy while coverage reported
 * the newer date, so a consumer reconciling counts saw a clean feed with the
 * new article gone. Ties keep the first row (stable).
 *
 * @param {unknown[]} items
 * @returns {any[]}
 */
export function dedupeNewsFeedItems(items = []) {
  const output = []
  const byNormalizedLink = new Map()

  for (const candidate of Array.isArray(items) ? items : []) {
    if (!candidate || typeof candidate !== 'object') continue
    const item = /** @type {Record<string, any>} */ (candidate)
    const normalizedLink = normalizeNewsDedupeLink(item.normalizedLink || item.link)
    const next = {
      ...item,
      itemType: NEWS_ITEM_TYPE.NEWS,
      recordType: NEWS_ITEM_TYPE.NEWS,
      ...(normalizedLink ? { normalizedLink } : null),
      relatedStocks: mergeRelatedStocks(
        [],
        Array.isArray(item.relatedStocks) ? item.relatedStocks : []
      ),
    }

    if (!normalizedLink) {
      output.push(next)
      continue
    }

    const existing = byNormalizedLink.get(normalizedLink)
    if (existing) {
      const mergedStocks = mergeRelatedStocks(existing.relatedStocks, next.relatedStocks)
      if (getNewsItemPublishedMs(next) > getNewsItemPublishedMs(existing)) {
        // Replace the payload in place so the row keeps its slot in `output`.
        for (const key of Object.keys(existing)) delete existing[key]
        Object.assign(existing, next)
      }
      existing.relatedStocks = mergedStocks
      continue
    }

    byNormalizedLink.set(normalizedLink, next)
    output.push(next)
  }

  return output
}

/**
 * Resolve the canonical discriminator for the mixed information stream.
 *
 * @param {any} item
 * @returns {'news' | 'event' | 'system-reminder'}
 */
export function getNewsItemType(item = {}) {
  const raw = item?.raw && typeof item.raw === 'object' ? item.raw : item
  const explicit = String(item?.itemType || raw?.itemType || '').trim()
  if (NEWS_ITEM_TYPE_VALUES.has(explicit)) {
    return /** @type {'news' | 'event' | 'system-reminder'} */ (explicit)
  }

  const source = String(raw?.source || item?.source || '').trim()
  const id = String(raw?.id || item?.id || '').trim()
  if (
    item?.genericSystemEvent === true ||
    raw?.genericSystemEvent === true ||
    (source === 'auto-calendar' && (/^rev-/u.test(id) || /^div-season-/u.test(id)))
  ) {
    return NEWS_ITEM_TYPE.SYSTEM_REMINDER
  }

  const recordType = String(item?.recordType || raw?.recordType || '').trim()
  const canonicalSource = String(item?.canonicalSource || raw?.canonicalSource || '').trim()
  if (
    recordType === NEWS_ITEM_TYPE.NEWS ||
    canonicalSource === 'news-feed' ||
    /^rss-/u.test(source)
  ) {
    return NEWS_ITEM_TYPE.NEWS
  }

  return NEWS_ITEM_TYPE.EVENT
}

/**
 * System reminders stay visible but do not inflate the real-information count.
 *
 * @param {any} item
 */
export function isCountableNewsItem(item) {
  return getNewsItemType(item) !== NEWS_ITEM_TYPE.SYSTEM_REMINDER
}

// Feed items without a description used to be saved with this generated sentence. Saved events still
// carry it, so readers drop it; it was never a summary of the article.
const GENERATED_SUMMARY = /聚焦 .*，適合交給 Daily 做下一步影響判讀。$/u

/**
 * Real summary text of an item, or '' when there is none.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function readNewsSummary(value) {
  const text = String(value || '').trim()
  return GENERATED_SUMMARY.test(text) ? '' : text
}
