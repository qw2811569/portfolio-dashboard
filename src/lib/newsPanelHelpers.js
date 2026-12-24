// @ts-check
/**
 * Helpers extracted from src/components/news/NewsPanel.jsx
 * Phase 0.3 R2 · god-file decomposition
 *
 * Pure helpers + news-feed request cache module.
 * Cache module-level state lives here; NewsPanel imports the public surface
 * (createNewsFeedRequest / readNewsFeedRequestCache / __resetNewsFeedRequestCacheForTests).
 */

import { API_ENDPOINTS } from './apiEndpoints.js'
import { normalizeDataError } from './dataError.js'
import { getTaipeiClock } from './datetime.js'
import { readNewsSummary } from './newsItemContract.js'
import { normalizeNewsSourceQualityMode } from './newsSourceQuality.js'

const PREVIEW_NEWS = [
  {
    title: '台積電 CoWoS 產能續擴，供應鏈接單能見度再往上修',
    description:
      'Google News 與經濟日報同步聚焦先進封裝需求延續，市場解讀對半導體設備與材料鏈偏正向。',
    link: 'https://example.com/news-preview/tsmc-cowos',
    pubDate: '2026-04-17T08:25:00+08:00',
    source: 'Google News',
    relatedStocks: [
      { code: '2330', name: '台積電' },
      { code: '3131', name: '弘塑' },
    ],
  },
  {
    title: 'MoneyDJ：記憶體報價震盪，模組廠短線拉貨轉保守',
    description: 'DRAM 現貨價格整理，新聞語氣偏向觀望，對高庫存持股的情緒較保守。',
    link: 'https://example.com/news-preview/dram-softness',
    pubDate: '2026-04-17T09:10:00+08:00',
    source: 'MoneyDJ',
    relatedStocks: [{ code: '2344', name: '華邦電' }],
  },
  {
    title: '經濟日報：聯發科新平台出貨升溫，AI 手機題材回到主流',
    description: '供應鏈訪查指向第二季拉貨升溫，法人認為手機 SoC 與邊緣 AI 敘事同步升級。',
    link: 'https://example.com/news-preview/mediatek-ai-phone',
    pubDate: '2026-04-17T10:05:00+08:00',
    source: '經濟日報',
    relatedStocks: [{ code: '2454', name: '聯發科' }],
  },
  {
    title: 'Google News：航運運價持平，市場等待下週報價再定方向',
    description: '運價沒有明顯上修或下修，現階段較像供需觀察點，適合交給 Daily 再判讀影響。',
    link: 'https://example.com/news-preview/shipping-flat',
    pubDate: '2026-04-17T11:15:00+08:00',
    source: 'Google News',
    relatedStocks: [{ code: '2603', name: '長榮' }],
  },
  {
    title: 'FinMind：工業電腦客戶遞延專案，法人下修短期出貨預期',
    description: '專案驗收往後遞延，雖不是結構性反轉，但短期營收節奏承壓。',
    link: 'https://example.com/news-preview/industrial-delay',
    pubDate: '2026-04-17T12:30:00+08:00',
    source: 'FinMind',
    relatedStocks: [{ code: '2395', name: '研華' }],
  },
]

const NEWS_FEED_ERROR_CACHE_TTL_MS = 15 * 1000
const newsFeedRequestCache = new Map()
let lastKnownQualityPolicyMode = null
export function getNewsFeedQualityPolicyMode() {
  return lastKnownQualityPolicyMode || 'off'
}

/**
 * @param {unknown} mode
 */
export function getNewsFeedCacheTtlMs(mode) {
  return normalizeNewsSourceQualityMode(mode) !== 'off' ? 0 : 60 * 1000
}

/**
 * @param {string} requestKey
 */
function buildNewsFeedCacheKey(requestKey, qualityPolicyMode = null) {
  if (qualityPolicyMode != null)
    return `${requestKey}:${normalizeNewsSourceQualityMode(qualityPolicyMode)}`
  const mode = lastKnownQualityPolicyMode
    ? normalizeNewsSourceQualityMode(lastKnownQualityPolicyMode)
    : 'unknown'
  return `${requestKey}:${mode}`
}

/**
 * @param {{ id?: string, link?: string, title?: string, pubDate?: string }} item
 * @param {number} [index]
 */
export function getItemId(item, index = 0) {
  return item.id || item.link || `${item.title || 'news'}-${item.pubDate || index}`
}

/**
 * @param {string | number | Date | null | undefined} value
 */
export function formatDateTime(value) {
  const date = value ? new Date(value) : null
  if (!date || Number.isNaN(date.getTime())) return ''
  // News timestamps render on the Asia/Taipei clock (this is a Taipei-market surface);
  // browser-local getMonth()/getHours() drift for a non-Taipei reader. Derive from getTaipeiClock.
  const { marketDate, hour, minute } = getTaipeiClock(date)
  const [, mm, dd] = marketDate.split('-')
  return `${Number(mm)}/${Number(dd)} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

/**
 * @param {string} [source]
 */
export function normalizeSourceLabel(source = '') {
  if (!source) return 'Google News'
  if (/moneydj/i.test(source)) return 'MoneyDJ'
  if (/google/i.test(source)) return 'Google News'
  if (/finmind/i.test(source)) return 'FinMind'
  return source
}

/**
 * @param {{ suppressImpactJudgment?: boolean, title?: string, description?: string }} item
 */
export function inferImpact(item) {
  if (item?.suppressImpactJudgment) return 'neutral'
  const text = `${item.title || ''} ${item.description || ''}`.toLowerCase()
  const positiveWords = ['成長', '上修', '擴', '回溫', '升溫', '樂觀', '接單', '受惠', '創高']
  const negativeWords = ['下修', '衰退', '震盪', '保守', '遞延', '壓力', '疲弱', '下滑', '調降']
  if (negativeWords.some((word) => text.includes(word.toLowerCase()))) return 'negative'
  if (positiveWords.some((word) => text.includes(word.toLowerCase()))) return 'positive'
  return 'neutral'
}

/**
 * Classify a news item's display priority tier (B-015, full-sweep
 * 2026-05-25). Drives the visual weight of the rendered card:
 *
 * - `'holding'`  — the item is a self-stock (`item.isRelatedSelfStock`)
 *   OR its `relatedStocks` intersects `holdingCodes`. Strong visual
 *   weight (4px CTA accent border). High-impact news WITHOUT a
 *   holding overlap stays at `'general'` — the tier classifies
 *   user-portfolio relevance, NOT market-wide significance.
 * - `'noise'`    — `suppressImpactJudgment` true with no holding
 *   overlap and neutral impact. Dim treatment (0.65 opacity).
 * - `'general'`  — everything else, including high-impact positive
 *   or negative news without a holding overlap. Neutral treatment.
 *
 * The classifier is intentionally narrow: it produces 3 classes so
 * `data-priority-tier` can drive simple CSS / style toggles without
 * introducing brand-tone confusion.
 *
 * @param {{
 *   relatedStocks?: any[],
 *   isRelatedSelfStock?: boolean,
 *   suppressImpactJudgment?: boolean,
 * } | null | undefined} item
 * @param {string} impact - one of `'positive' | 'negative' | 'neutral'`
 *   (typically the output of `inferImpact(item)`)
 * @param {ReadonlyArray<string>} [holdingCodes] - canonical codes for the
 *   current portfolio. When supplied, news touching one of these codes
 *   gets the `'holding'` priority tier.
 * @returns {'holding' | 'general' | 'noise'}
 */
export function classifyNewsPriority(item, impact, holdingCodes = []) {
  if (!item) return 'general'
  // Self-stock holdings get the strongest treatment even if the
  // article body is generic ("X 公司 ...") — the holder cares about
  // their own positions.
  if (item.isRelatedSelfStock === true) return 'holding'
  // R3 (Codex R2 P1): the canonical news timeline marks events
  // in-scope via any of `code` / `ticker` / `stockCode` /
  // `stockCodes` / `stocks` / `relatedStocks` (see
  // `normalizeTimelineStockCodes` in newsTimelineHelpers.js).
  // Pre-R3 the classifier only read `relatedStocks` via
  // `getRelatedStockCodes`, so a canonical-stream ticker-only
  // event that legitimately matched a holding still classified
  // as `general`. Mirror the canonical extraction contract.
  const related = extractAllStockCodesForPriority(item)
  const codes = Array.isArray(holdingCodes) ? holdingCodes : []
  if (codes.length > 0 && related.some((code) => codes.includes(code))) {
    return 'holding'
  }
  // High-impact news with NO holding overlap still gets `general`,
  // not `holding` — the priority class is about user-portfolio
  // relevance, not market-wide significance.
  if (impact === 'positive' || impact === 'negative') return 'general'
  // Suppressed-impact + no holding overlap → noise. This is where
  // background market commentary lives.
  if (item.suppressImpactJudgment === true) return 'noise'
  return 'general'
}

/**
 * Extract all stock codes referenced by a news item. Mirrors the
 * canonical timeline contract in `normalizeTimelineStockCodes` so
 * `classifyNewsPriority` recognizes the same in-scope shapes the
 * production filter uses (code / ticker / stockCode / stockCodes /
 * stocks / relatedStocks). Internal helper — not exported because
 * other callers should keep using `getRelatedStockCodes` for the
 * narrower `relatedStocks`-only read.
 *
 * @param {Record<string, unknown> | null | undefined} item
 * @returns {string[]}
 */
function extractAllStockCodesForPriority(item) {
  if (!item) return []
  /** @type {Array<string | number | Record<string, unknown>>} */
  const source = []
  if (item.code) source.push(/** @type {any} */ (item.code))
  if (item.ticker) source.push(/** @type {any} */ (item.ticker))
  if (item.stockCode) source.push(/** @type {any} */ (item.stockCode))
  if (Array.isArray(item.stockCodes)) source.push(...item.stockCodes)
  if (Array.isArray(item.stocks)) source.push(...item.stocks)
  if (Array.isArray(item.relatedStocks)) source.push(...item.relatedStocks)
  return [
    ...new Set(
      source
        .flatMap((stock) => {
          if (typeof stock === 'string' || typeof stock === 'number') {
            const raw = String(stock).trim()
            if (!raw) return []
            const codeMatch = raw.match(/(?<![A-Za-z0-9])(\d{4,6}[A-Z]?L?)(?![A-Za-z0-9])/i)
            return codeMatch ? [raw, codeMatch[1]] : [raw]
          }
          if (stock && typeof stock === 'object') {
            const record = /** @type {Record<string, unknown>} */ (stock)
            // SWEEP-14 (#27): include `stockCode` for parity with todayPriorityRanking.indexNewsByCode's
            // extractCode (which reads nested `stockCode`). Without it a `{ stockCode }` nested entry was
            // bucketed by code yet classified 'general', so the holding-tier / news-impact signal missed
            // those events. newsTimelineHelpers.normalizeTimelineStockCodes is fixed in lockstep (R2) so
            // all three canonical extractors agree.
            const raw = String(
              record.code || record.stockCode || record.ticker || record.id || ''
            ).trim()
            if (!raw) return []
            const codeMatch = raw.match(/(?<![A-Za-z0-9])(\d{4,6}[A-Z]?L?)(?![A-Za-z0-9])/i)
            return codeMatch ? [raw, codeMatch[1]] : [raw]
          }
          return []
        })
        .map((code) => code.trim())
        .filter(Boolean)
    ),
  ]
}

/**
 * @param {{ relatedStocks?: any[] }} [item]
 */
export function getRelatedStockCodes(item = {}) {
  return (Array.isArray(item.relatedStocks) ? item.relatedStocks : [])
    .map((stock) => String(stock?.code || stock || '').trim())
    .filter(Boolean)
}

/**
 * @param {any} item
 * @param {string[]} [insiderCodes]
 */
export function normalizeInsiderNewsItem(item = {}, insiderCodes = []) {
  const relatedCodes = getRelatedStockCodes(item)
  const isRelatedSelfStock = relatedCodes.some((code) => insiderCodes.includes(code))
  if (!isRelatedSelfStock) return item

  return {
    ...item,
    impactJudgment: null,
    actionCta: null,
    aiImpactPromptInput: null,
    suppressImpactJudgment: true,
    isRelatedSelfStock: true,
  }
}

/**
 * @param {{ description?: string, source?: string, relatedStocks?: any[] }} item
 */
export function summarizeItem(item) {
  return readNewsSummary(item.description)
}

/**
 * @param {string[]} [holdingCodes]
 */
export function buildPreviewNewsItems(holdingCodes = []) {
  if (!holdingCodes.length) return PREVIEW_NEWS
  const filtered = PREVIEW_NEWS.filter((item) =>
    (item.relatedStocks || []).some((stock) => holdingCodes.includes(stock.code))
  )
  return filtered.length ? filtered : PREVIEW_NEWS.slice(0, 4)
}

/**
 * @param {string} [codesKey]
 */
export function buildHoldingCodesFromKey(codesKey = '') {
  return String(codesKey || '')
    .split(',')
    .map((code) => code.trim())
    .filter(Boolean)
}

/**
 * @param {any} data
 */
function normalizeNewsCoverage(data) {
  const coverage = data?.coverage || data?.coverageManifest || data?.metadata?.coverage || null
  if (!coverage || typeof coverage !== 'object' || Array.isArray(coverage)) return null
  return coverage
}

/**
 * @param {any} coverage
 */
function getCoverageRows(coverage) {
  const byStock = coverage?.byStock
  if (!byStock || typeof byStock !== 'object' || Array.isArray(byStock)) return []
  return Object.values(byStock).filter(Boolean)
}

/**
 * @param {{ coverage?: any, usingPreview?: boolean }} [metadata]
 */
export function resolveNewsCoverageBadgeLabel(metadata = {}) {
  const coverageRows = getCoverageRows(metadata.coverage)
  if (coverageRows.length === 0) return metadata.usingPreview ? '資料補齊中' : ''

  const statuses = coverageRows.map((row) => String(row?.status || '').trim()).filter(Boolean)
  if (statuses.length === 0) return metadata.usingPreview ? '資料補齊中' : ''
  if (statuses.every((status) => status === 'failed')) return 'FinMind RSS 失敗'
  if (statuses.every((status) => status === 'no-news' || status === 'stale')) return '近期沒新聞'
  if (statuses.some((status) => ['failed', 'no-news', 'stale'].includes(status))) {
    return '資料補齊中'
  }
  if (metadata.usingPreview) return '資料補齊中'
  return ''
}

/**
 * @param {{ items?: any[], coverage?: any, coverageManifest?: any, metadata?: any, collectedAt?: string, generatedAt?: string, degradedReason?: string } | null} data
 * @param {string[]} [holdingCodes]
 */
export function buildNewsFeedResultPayload(data, holdingCodes = []) {
  const coverage = normalizeNewsCoverage(data)
  const qualityPolicyMode = normalizeNewsSourceQualityMode(data?.qualityPolicyMode)
  const sourceItems = Array.isArray(data?.items) ? data.items : []
  const remoteItems = sourceItems.map((item) => ({
    ...item,
    recordType: 'news',
    qualityPolicyMode: item?.qualityPolicyMode || qualityPolicyMode,
  }))
  const usingPreview = remoteItems.length === 0
  return {
    error: null,
    // Auto-events consumes per-item policy exactly as received, without response defaults.
    sourceItems,
    items: usingPreview ? buildPreviewNewsItems(holdingCodes) : remoteItems,
    metadata: {
      coverage,
      collectedAt: data?.collectedAt || data?.generatedAt || null,
      degradedReason: data?.degradedReason || null,
      qualityPolicyMode,
      usingPreview,
    },
  }
}

/**
 * @param {unknown} error
 * @param {string[]} [holdingCodes]
 */
export function buildNewsFeedErrorPayload(error, holdingCodes = []) {
  return {
    error: normalizeDataError(error, { resource: 'news' }),
    sourceItems: [],
    items: buildPreviewNewsItems(holdingCodes),
    metadata: {
      coverage: null,
      collectedAt: null,
      degradedReason: 'fetch-error',
      usingPreview: true,
    },
  }
}

/**
 * @param {string} requestKey
 */
export function readNewsFeedRequestCache(requestKey, qualityPolicyMode = null) {
  const cacheKey = buildNewsFeedCacheKey(requestKey, qualityPolicyMode)
  const entry = newsFeedRequestCache.get(cacheKey)
  if (!entry) return null

  if (entry.status === 'pending') return entry

  if (!Number.isFinite(entry.expiresAt) || entry.expiresAt <= Date.now()) {
    newsFeedRequestCache.delete(cacheKey)
    return null
  }

  return entry
}

/**
 * @param {string} requestKey
 * @param {any} payload
 * @param {number} ttlMs
 */
function cacheResolvedNewsFeedRequest(requestKey, payload, ttlMs) {
  newsFeedRequestCache.set(requestKey, {
    status: 'resolved',
    payload,
    expiresAt: Date.now() + ttlMs,
  })
}

/**
 * @param {string} requestKey
 * @param {string} codesKey
 * @param {string[]} [holdingCodes]
 */
export function createNewsFeedRequest(
  requestKey,
  codesKey,
  holdingCodes = [],
  qualityPolicyMode = null
) {
  const cached = readNewsFeedRequestCache(requestKey, qualityPolicyMode)
  if (cached) return cached
  const cacheKey = buildNewsFeedCacheKey(requestKey, qualityPolicyMode)
  const pendingEntry = {
    status: 'pending',
    promise: fetch(`${API_ENDPOINTS.NEWS_FEED}?codes=${encodeURIComponent(codesKey)}&days=8`, {
      signal: AbortSignal.timeout(8000),
    })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.json()
      })
      .then((data) => {
        const payload = buildNewsFeedResultPayload(data, holdingCodes)
        lastKnownQualityPolicyMode = payload.metadata.qualityPolicyMode
        const resolvedCacheKey = buildNewsFeedCacheKey(requestKey, qualityPolicyMode)
        if (resolvedCacheKey !== cacheKey) newsFeedRequestCache.delete(cacheKey)
        cacheResolvedNewsFeedRequest(
          resolvedCacheKey,
          payload,
          getNewsFeedCacheTtlMs(lastKnownQualityPolicyMode)
        )
        return payload
      })
      .catch((error) => {
        const payload = buildNewsFeedErrorPayload(error, holdingCodes)
        cacheResolvedNewsFeedRequest(cacheKey, payload, NEWS_FEED_ERROR_CACHE_TTL_MS)
        return payload
      }),
  }

  newsFeedRequestCache.set(cacheKey, pendingEntry)
  return pendingEntry
}

export function __resetNewsFeedRequestCacheForTests() {
  newsFeedRequestCache.clear()
  lastKnownQualityPolicyMode = null
}

/**
 * @param {any[]} items
 */
export function buildTrendSummary(items) {
  const positives = items.filter((item) => inferImpact(item) === 'positive').length
  const negatives = items.filter((item) => inferImpact(item) === 'negative').length
  if (positives > negatives) return '正向訊號集中在 AI 供應鏈，短線偏向接單與出貨能見度提升。'
  if (negatives > positives)
    return '負面訊號來自短期遞延與報價整理，今晚重點是確認是否只是節奏放慢。'
  return '目前多數新聞偏整理盤語氣，更適合進 Daily 做脈絡判讀，而不是直接在這頁升格成事件。'
}

/**
 * @param {any[]} [items]
 */
export function buildAggregateNewsClusters(items = []) {
  const safeItems = Array.isArray(items) ? items : []
  const impactCounts = safeItems.reduce(
    (counts, item) => {
      counts[inferImpact(item)] += 1
      return counts
    },
    { positive: 0, negative: 0, neutral: 0 }
  )
  const sourceCounts = safeItems.reduce((counts, item) => {
    const label = normalizeSourceLabel(item?.source)
    counts.set(label, (counts.get(label) || 0) + 1)
    return counts
  }, new Map())
  const leadingSource = Array.from(sourceCounts.entries()).sort((a, b) => b[1] - a[1])[0] || null
  const relatedStockCount = new Set(
    safeItems.flatMap((item) => (item.relatedStocks || []).map((stock) => stock?.code))
  ).size

  return [
    relatedStockCount > 0 ? `${relatedStockCount} 檔持股訊號已壓縮為組合層級觀察。` : null,
    impactCounts.positive > 0 ? `利多消息 ${impactCounts.positive} 則` : null,
    impactCounts.negative > 0 ? `利空消息 ${impactCounts.negative} 則` : null,
    impactCounts.neutral > 0 ? `中性消息 ${impactCounts.neutral} 則` : null,
    leadingSource ? `主來源 ${leadingSource[0]} · ${leadingSource[1]} 則` : null,
  ].filter(Boolean)
}
