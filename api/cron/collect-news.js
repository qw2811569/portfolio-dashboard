import { readLastSuccess, writeLastSuccess } from '../_lib/last-success-store.js'
import { writeNewsFeed, writeNewsFeedCoverage } from '../_lib/news-feed-store.js'
import { classifyFetchFailure, retryWithBackoff } from '../_lib/retry-with-backoff.js'
import { resolveInternalApiOrigin } from '../_lib/signed-url.js'
import { recordSilentDrop } from '../_lib/silentDropLog.js'
import { blobList } from '../_lib/vercel-blob-store.js'
import {
  dedupeTrackedStocks,
  getFallbackTrackedStocks,
  loadTrackedStocksWithFallback,
} from '../_lib/tracked-stocks.js'
import { markCronOutcome } from '../../src/lib/cronLastSuccess.js'
import { withCronLock } from '../_lib/cron-lock.js'
import {
  classifyNewsSource,
  readNewsSourceQualityMode,
  shouldClassifyNewsSourceQuality,
  shouldEnforceNewsSourceQuality,
} from '../../src/lib/newsSourceQuality.js'
import { toNullableNumber } from '../../src/lib/numericUtils.js'
import {
  NEWS_ITEM_TYPE,
  dedupeNewsFeedItems,
  getRelatedStockCode,
  normalizeNewsDedupeLink,
} from '../../src/lib/newsItemContract.js'

const MAX_ITEMS_PER_STOCK = 5
const MAX_TOTAL_ITEMS = 100
const FETCH_TIMEOUT_MS = 8000
const CONCURRENCY_LIMIT = 3
const PAUSE_BETWEEN_BATCHES_MS = 500
const NEWS_STALE_AFTER_DAYS = 3
// F-#133: per-VM cross-process lock for the news collection. The per-stock retry/backoff
// path can push the run close to the systemd ceiling; overlap would let two writers race
// on news-feed/latest.json and produce an interleaved/phantom-coverage feed.
const CRON_LOCK_NAME = 'collect-news'
const CRON_LOCK_TTL_MS = 15 * 60 * 1000

function getBlobToken() {
  return String(process.env.PUB_BLOB_READ_WRITE_TOKEN || '').trim()
}

export function shouldFetchNewsForInstrument(stock = {}) {
  const type = String(stock?.type || '').trim()
  return !['權證', 'ETF', '指數', '債券', 'ETF/指數'].includes(type)
}

function getFallbackNewsStocks() {
  return getFallbackTrackedStocks().filter(shouldFetchNewsForInstrument)
}

export async function loadNewsTrackedStocks(options = {}) {
  const logger = options.logger || console
  const result = await loadTrackedStocksWithFallback({ listImpl: blobList, ...options })
  const source = String(result?.source || '').trim() || 'unknown'
  const trackedStocks = dedupeTrackedStocks(result?.trackedStocks)
  const newsStocks = trackedStocks.filter(shouldFetchNewsForInstrument)
  const shouldUseFallback = newsStocks.length === 0 && source === 'seedData-fallback'
  logger.info(`[collect-news] using tracked stocks source=${source}`)
  return {
    ...result,
    trackedStocks: trackedStocks.length
      ? trackedStocks
      : shouldUseFallback
        ? getFallbackNewsStocks()
        : [],
    source,
  }
}

function buildGoogleNewsUrl(queryText) {
  const query = encodeURIComponent(queryText)
  return `https://news.google.com/rss/search?q=${query}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`
}

function buildPrimaryNewsQuery(stock = {}) {
  return `${stock.name} 台股`
}

function buildFallbackNewsQuery(stock = {}) {
  return `${stock.code} ${stock.name}`.trim()
}

function parseRssXml(xml) {
  const items = []
  const itemRegex = /<item>([\s\S]*?)<\/item>/g
  let match
  while ((match = itemRegex.exec(xml)) !== null) {
    const block = match[1]
    const title = (block.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || ''
    const link = (block.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || ''
    const pubDate = (block.match(/<pubDate>([\s\S]*?)<\/pubDate>/) || [])[1] || ''
    const sourceMatch = block.match(/<source\b([^>]*)>([\s\S]*?)<\/source>/) || []
    const sourceAttrs = sourceMatch[1] || ''
    const source = sourceMatch[2] || ''
    const publisherUrl = (sourceAttrs.match(/\burl=(["'])(.*?)\1/) || [])[2] || ''
    if (!title.trim() || !link.trim()) continue
    items.push({
      title: title.replace(/<!\[CDATA\[(.*?)\]\]>/g, '$1').trim(),
      link: link.trim(),
      pubDate: pubDate.trim(),
      source: source.replace(/<!\[CDATA\[(.*?)\]\]>/g, '$1').trim(),
      publisherUrl: publisherUrl.replace(/&amp;/g, '&').trim(),
    })
  }
  return items
}

function getErrorMessage(error) {
  return error?.message || String(error || 'news fetch failed')
}

function retrySleep(ms) {
  if (process.env.VITEST) return Promise.resolve()
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function toFiniteStatus(value) {
  const status = Number(value?.status ?? value?.statusCode ?? value?.response?.status)
  return Number.isFinite(status) ? status : null
}

function createNewsFetchError(message, fields = {}) {
  const error = new Error(message)
  Object.assign(error, fields)
  return error
}

function classifyGoogleNewsFailure(failure) {
  const status = toFiniteStatus(failure)
  if (status === 429 || failure?.reason === 'news-throttle') return 'news-throttle'
  if (status != null && status >= 500 && status <= 599) return 'news-5xx'
  if (status != null && status >= 400 && status <= 499) return 'news-4xx'

  const classification = classifyFetchFailure(failure)
  if (classification === 'throttle') return 'news-throttle'
  if (classification === 'timeout') return 'news-timeout'
  if (classification === 'dns') return 'news-network'

  const text = `${failure?.reason || ''} ${failure?.code || ''} ${failure?.message || ''}`
  if (/network|socket|fetch failed|econnreset|econnrefused|enotfound|eai_again|dns/i.test(text)) {
    return 'news-network'
  }

  return 'news-other'
}

function getGoogleNewsRetryAttemptCap(reason) {
  if (
    reason === 'news-throttle' ||
    reason === 'news-5xx' ||
    reason === 'news-timeout' ||
    reason === 'news-network'
  ) {
    return 2
  }
  return 1
}

function shouldRetryGoogleNewsFailure(failure) {
  const reason = classifyGoogleNewsFailure(failure)
  const attempts = Number(failure?.attempts) || 1
  return attempts < getGoogleNewsRetryAttemptCap(reason)
}

function resolveGoogleNewsRetryDelayMs(attempt, failure, { random = Math.random } = {}) {
  const reason = classifyGoogleNewsFailure(failure)
  const jitterMs = Math.floor(random() * 500)
  if (reason === 'news-throttle') return 5000 + jitterMs
  if (reason === 'news-5xx') return (attempt <= 1 ? 1000 : 3000) + jitterMs
  if (reason === 'news-timeout' || reason === 'news-network') return 1000 + jitterMs
  return 0
}

function attachNewsFetchMetadata(error, fields = {}) {
  if (!error || typeof error !== 'object') return createNewsFetchError(String(error), fields)
  Object.assign(error, fields)
  return error
}

function getNewsTimestamp(item = {}) {
  const value = item.publishedAt || item.pubDate || item.date || ''
  const timestamp = value ? new Date(value).getTime() : Number.NaN
  return Number.isFinite(timestamp) ? timestamp : 0
}

function isStaleNewsDate(value, now = Date.now(), staleAfterDays = NEWS_STALE_AFTER_DAYS) {
  const timestamp = value ? new Date(value).getTime() : Number.NaN
  if (!Number.isFinite(timestamp)) return false
  return now - timestamp > staleAfterDays * 24 * 60 * 60 * 1000
}

// A genuine Google News RSS-search response is RSS 2.0: an `<rss …>` root wrapping a `<channel>`. Require BOTH
// (they appear at the very top) — this is exactly what parseRssXml consumes, and it distinguishes a valid but
// EMPTY feed (has <rss><channel>, no <item> → correctly no-news) from garbage: a consent/captcha HTML page (no
// <rss>), an Atom `<feed>` (has no <channel> and parseRssXml can't read its <entry> → would silently be
// no-news), or a body truncated before <channel>. Anything that isn't recognizably parseable RSS 2.0 is treated
// as a fetch failure, not benign no-news. (We check a generous 4KB head to tolerate long XML preambles.)
function looksLikeRssFeed(body) {
  const head = String(body || '')
    .slice(0, 4000)
    .toLowerCase()
  if (!head.trim()) return false
  return /<rss[\s>]/.test(head) && /<channel[\s>]/.test(head)
}

async function fetchGoogleNewsXml(url, { fetchImpl, signal, timeoutMs = FETCH_TIMEOUT_MS }) {
  const startedAt = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const abortFromCaller = () => controller.abort()

  if (signal?.aborted) controller.abort()
  else signal?.addEventListener?.('abort', abortFromCaller, { once: true })

  try {
    const res = await fetchImpl(url, { signal: controller.signal })
    const durationMs = Date.now() - startedAt
    if (!res.ok) {
      throw createNewsFetchError(`HTTP ${res.status || 'error'}`, {
        status: res.status,
        endpoint: url,
        method: 'GET',
        durationMs,
        timeoutMs,
      })
    }
    const body = await res.text()
    // A HTTP 200 does not guarantee a real RSS feed — Google can return a consent/captcha HTML page, an
    // error page, or a truncated response, all of which parse to ZERO items and would otherwise be recorded
    // as a benign "no-news" (stale-green over a real upstream/schema outage). Require a recognizable feed
    // root; otherwise treat it as a fetch failure so the freshness marker honestly reflects the outage.
    if (!looksLikeRssFeed(body)) {
      throw createNewsFetchError(
        'Google News returned a non-RSS 200 body (consent/captcha/HTML or truncated)',
        {
          reason: 'invalid-body',
          status: res.status,
          endpoint: url,
          method: 'GET',
          durationMs,
          timeoutMs,
        }
      )
    }
    return body
  } catch (error) {
    const durationMs = Date.now() - startedAt
    if (controller.signal.aborted) {
      throw createNewsFetchError(`Google News request timed out after ${timeoutMs}ms`, {
        reason: 'timeout',
        endpoint: url,
        method: 'GET',
        durationMs,
        timeoutMs,
        cause: error,
      })
    }

    throw attachNewsFetchMetadata(error, {
      endpoint: error?.endpoint || url,
      method: error?.method || 'GET',
      durationMs: error?.durationMs ?? durationMs,
      timeoutMs: error?.timeoutMs ?? timeoutMs,
      reason: error?.reason || 'network',
    })
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener?.('abort', abortFromCaller)
  }
}

async function fetchGoogleNewsItems(
  queryText,
  { fetchImpl, signal, timeoutMs = FETCH_TIMEOUT_MS }
) {
  const url = buildGoogleNewsUrl(queryText)
  const startedAt = Date.now()
  try {
    const xml = await retryWithBackoff(
      () => fetchGoogleNewsXml(url, { fetchImpl, signal, timeoutMs }),
      {
        maxAttempts: 2,
        shouldRetry: shouldRetryGoogleNewsFailure,
        resolveDelayMs: resolveGoogleNewsRetryDelayMs,
        sleep: retrySleep,
        minSpacingMs: 0,
      }
    )
    return parseRssXml(xml).sort((a, b) => getNewsTimestamp(b) - getNewsTimestamp(a))
  } catch (error) {
    if (error && typeof error === 'object') {
      error.reason = classifyGoogleNewsFailure(error)
      error.durationMs = Date.now() - startedAt
    }
    throw error
  }
}

function classifyGoogleNewsItems(rawItems, { shouldClassify }) {
  return rawItems.map((item) => {
    const classification = shouldClassify
      ? classifyNewsSource({
          url: item.link,
          publisherUrl: item.publisherUrl,
          source: item.source,
          title: item.title,
        })
      : null
    return { item, classification }
  })
}

function dedupeClassifiedNewsItems(classifiedItems) {
  const byLink = new Map()
  for (const row of classifiedItems) {
    const key = normalizeNewsDedupeLink(row?.item?.link) || row?.item?.link
    if (!key || byLink.has(key)) continue
    byLink.set(key, row)
  }
  return Array.from(byLink.values()).sort(
    (a, b) => getNewsTimestamp(b.item) - getNewsTimestamp(a.item)
  )
}

export async function fetchStockNews(
  stock,
  {
    fetchImpl = fetch,
    timeoutMs = FETCH_TIMEOUT_MS,
    staleAfterDays = NEWS_STALE_AFTER_DAYS,
    now = Date.now(),
    qualityMode = readNewsSourceQualityMode(process.env),
    logger = console,
  } = {}
) {
  const fetchedAt = new Date(now).toISOString()
  try {
    const mode = readNewsSourceQualityMode({ NEWS_SOURCE_QUALITY_MODE: qualityMode })
    const shouldClassify = shouldClassifyNewsSourceQuality(mode)
    const shouldEnforce = shouldEnforceNewsSourceQuality(mode)
    const primaryRawItems = await fetchGoogleNewsItems(buildPrimaryNewsQuery(stock), {
      fetchImpl,
      timeoutMs,
    })
    let rawItems = [...primaryRawItems]
    let classifiedItems = classifyGoogleNewsItems(primaryRawItems, { shouldClassify })
    let acceptedItems = shouldEnforce
      ? classifiedItems.filter(({ classification }) => classification?.tier !== 'hard')
      : classifiedItems
    let fallbackRawItemCount = 0
    let fallbackQueryUsed = false
    let fallbackError = ''

    if (acceptedItems.length < 3) {
      fallbackQueryUsed = true
      try {
        const fallbackRawItems = await fetchGoogleNewsItems(buildFallbackNewsQuery(stock), {
          fetchImpl,
          timeoutMs,
        })
        fallbackRawItemCount = fallbackRawItems.length
        rawItems = [...rawItems, ...fallbackRawItems]
        classifiedItems = dedupeClassifiedNewsItems([
          ...classifiedItems,
          ...classifyGoogleNewsItems(fallbackRawItems, { shouldClassify }),
        ])
        acceptedItems = shouldEnforce
          ? classifiedItems.filter(({ classification }) => classification?.tier !== 'hard')
          : classifiedItems
      } catch (fallbackFetchError) {
        fallbackError = getErrorMessage(fallbackFetchError)
      }
    }

    // Counters live in ONE domain: `classifiedItems` is the candidate list the
    // hard filter actually runs over, so both hard counts and
    // `qualityCandidateCount` are measured there (#1084). That list is only
    // deduped when the fallback query merged into it; the primary-only path is
    // not deduped, which is why the counter is named for what it is (the hard
    // filter's input) and not "post-dedupe". `rawItemCount` (parser output,
    // primary + fallback) is observability only and is never compared against it.
    const hardCount = classifiedItems.filter(
      ({ classification }) => classification?.tier === 'hard'
    ).length
    // `droppedHardCount` counts rows that were REMOVED. Shadow mode classifies
    // but keeps everything, so its count goes to `wouldDropHardCount` instead
    // (#1085 — a consumer reading droppedHardCount as an actual drop was told
    // "3/3 hard-filtered" while all three rows were persisted).
    const droppedHardCount = shouldEnforce ? hardCount : 0
    const wouldDropHardCount = shouldClassify && !shouldEnforce ? hardCount : 0
    if (mode === 'shadow' && wouldDropHardCount > 0) {
      logger.info?.(`[collect-news] shadow would drop ${wouldDropHardCount} hard source item(s)`)
    }
    const items = acceptedItems.slice(0, MAX_ITEMS_PER_STOCK).map(({ item, classification }) => {
      const publisherSource = String(item.source || '').trim()
      const normalizedSource = `rss-${publisherSource || 'unknown'}`
      return {
        ...item,
        source: normalizedSource,
        publishedAt: item.pubDate || item.publishedAt || null,
        itemType: NEWS_ITEM_TYPE.NEWS,
        recordType: NEWS_ITEM_TYPE.NEWS,
        relatedStocks: [{ code: stock.code, name: stock.name }],
        ...(classification
          ? {
              qualityTier: classification.tier,
              qualityFlags: classification.qualityFlags,
              qualityPolicyMode: mode,
            }
          : null),
      }
    })
    const latestPubDate = items[0]?.publishedAt || items[0]?.pubDate || null
    return {
      status:
        items.length === 0
          ? 'no-news'
          : isStaleNewsDate(latestPubDate, now, staleAfterDays)
            ? 'stale'
            : 'ok',
      items,
      fetchedAt,
      latestPubDate,
      rawItemCount: rawItems.length,
      qualityCandidateCount: classifiedItems.length,
      fallbackQueryUsed,
      fallbackRawItemCount,
      queryCount: fallbackQueryUsed ? 2 : 1,
      droppedHardCount,
      wouldDropHardCount,
      qualityMode: mode,
      ...(fallbackError ? { fallbackError } : null),
    }
  } catch (error) {
    // Data-source charter PR #2 (2026-05-24): structured observability for
    // cron Google News failures. Prior to this, TWSE/MOPS/Google News
    // scrapers left ZERO silent-drop entries in production (per VM audit at
    // `.tmp/2026-05-24-data-source-quota-charter/audit.md` Section E),
    // making "資料缺失" complaints undebuggable. Logging at the
    // `fetchStockNews` catch (not `fetchGoogleNewsItems`) keeps the
    // actionable per-stock context (`stock.code`) the engineer needs to
    // diagnose. Naming follows `<module>.<functionName>` convention used
    // by 5 existing silentDropLog call sites (Qwen R1 §C.2).
    await recordSilentDrop(
      {
        context: 'collect-news.fetchStockNews',
        source: 'google-news',
        reason: classifyGoogleNewsFailure(error),
        status: toFiniteStatus(error),
        endpoint: error?.endpoint,
        method: error?.method || 'GET',
        attempts: error?.attempts,
        durationMs: error?.durationMs,
        timeoutMs: error?.timeoutMs || timeoutMs,
        code: String(stock?.code || '').trim() || null,
        dataset: 'google-news',
        error,
      },
      { quiet: true }
    )
    return {
      status: 'failed',
      items: [],
      error: getErrorMessage(error),
      fetchedAt,
      latestPubDate: null,
      rawItemCount: 0,
      qualityCandidateCount: 0,
      droppedHardCount: 0,
      wouldDropHardCount: 0,
      qualityMode: readNewsSourceQualityMode({ NEWS_SOURCE_QUALITY_MODE: qualityMode }),
    }
  }
}

// A missing or non-numeric counter falls back explicitly; `Number(null)` would
// have read as a finite 0 and hidden the absence.
export function readCoverageCount(value, fallback) {
  const count = toNullableNumber(value)
  return count == null ? fallback : count
}

// Why a stock has no persisted items. Never `null` for an impossible counter
// combination: rows came in (`rawItemCount > 0`) but the hard filter saw no
// candidates is a producer inconsistency and is named as such, so a consumer
// cannot read it as a clean empty (#1084 fail-closed).
export function deriveEmptyReason({
  itemCount,
  status,
  rawItemCount,
  qualityCandidateCount,
  droppedHardCount,
}) {
  if (itemCount > 0) return null
  if (status === 'failed') return null
  if (rawItemCount === 0) return 'no-google-results'
  if (qualityCandidateCount === 0) return 'coverage-inconsistent'
  if (droppedHardCount > 0 && droppedHardCount >= qualityCandidateCount) return 'all-hard-filtered'
  return null
}

function dedupeAndMerge(allItems) {
  const deduped = dedupeNewsFeedItems(allItems).sort(
    (a, b) => getNewsTimestamp(b) - getNewsTimestamp(a)
  )
  return {
    items: deduped.slice(0, MAX_TOTAL_ITEMS),
    dedupedItems: deduped,
    dedupedCount: deduped.length,
  }
}

// #1081: the per-stock coverage rows are written from what each fetch returned,
// but the persisted feed is what survives the cross-stock dedupe AND the global
// cap. A stock whose rows were all cut by the cap kept `itemCount: 5, status: ok`
// while the feed held none of them, so a consumer read a clean "valid-empty"
// and the stock vanished from the artifact without a trace. Reconcile every
// fetched row against the persisted feed and say so.
function countRetainedItemsByCode(items) {
  const retained = new Map()
  for (const item of Array.isArray(items) ? items : []) {
    const related = Array.isArray(item?.relatedStocks) ? item.relatedStocks : []
    const seen = new Set()
    for (const stock of related) {
      // Same canonical identity as `mergeRelatedStocks` in the contract: the
      // dedupe merges `TESTA` and `testa` into one entry, so counting them
      // case-sensitively here reported a false `cap-truncated` (Codex R2).
      const code = getRelatedStockCode(stock)
      if (!code || seen.has(code)) continue
      seen.add(code)
      retained.set(code, (retained.get(code) || 0) + 1)
    }
  }
  return retained
}

// The cap denominator is the stock's PRE-CAP deduped count, not its fetch
// count: `itemCount − retained` also charged within-stock duplicate links
// (same URL twice in one RSS) to the global cap (Codex R4). Both counts come
// from the same canonical-code walk over the two item lists.
function reconcileCoverageWithPersistedItems(coverageByStock, dedupedItems, persistedItems) {
  const dedupedByCode = countRetainedItemsByCode(dedupedItems)
  const retainedByCode = countRetainedItemsByCode(persistedItems)
  for (const [code, row] of Object.entries(coverageByStock)) {
    if (!row || row.status === 'excluded') continue
    const canonicalCode = getRelatedStockCode(code)
    const dedupedItemCount = dedupedByCode.get(canonicalCode) || 0
    const retainedItemCount = retainedByCode.get(canonicalCode) || 0
    row.dedupedItemCount = dedupedItemCount
    row.retainedItemCount = retainedItemCount
    row.droppedByGlobalCapCount = Math.max(0, dedupedItemCount - retainedItemCount)
    if (dedupedItemCount > 0 && retainedItemCount === 0) row.emptyReason = 'cap-truncated'
  }
}

export async function collectNewsFeed({
  stocks = getFallbackNewsStocks(),
  fetchImpl = fetch,
  logger = console,
} = {}) {
  const allItems = []
  const trackedStocks = dedupeTrackedStocks(stocks)
  const newsStocks = trackedStocks.filter(shouldFetchNewsForInstrument)
  const generatedAt = new Date().toISOString()
  const coverageByStock = {}
  // Persisted so a consumer can tell an actual drop (enforce) from a would-drop
  // (shadow) without re-reading the environment the producer ran under (#1085).
  const coverageQualityMode = readNewsSourceQualityMode(process.env)
  for (const stock of trackedStocks.filter((stock) => !shouldFetchNewsForInstrument(stock))) {
    const code = String(stock?.code || '').trim()
    if (!code) continue
    coverageByStock[code] = {
      status: 'excluded',
      fetchedAt: generatedAt,
      latestPubDate: null,
      itemCount: 0,
      rawItemCount: 0,
      qualityCandidateCount: 0,
      droppedHardCount: 0,
      wouldDropHardCount: 0,
      qualityMode: coverageQualityMode,
      fallbackQueryUsed: false,
      fallbackRawItemCount: 0,
      queryCount: 0,
      emptyReason: 'instrument-excluded',
    }
  }
  // Batch with concurrency limit
  for (let i = 0; i < newsStocks.length; i += CONCURRENCY_LIMIT) {
    const batch = newsStocks.slice(i, i + CONCURRENCY_LIMIT)
    const results = await Promise.allSettled(
      batch.map((stock) => fetchStockNews(stock, { fetchImpl }))
    )
    for (const [index, r] of results.entries()) {
      const stock = batch[index]
      const result =
        r.status === 'fulfilled'
          ? r.value
          : {
              status: 'failed',
              items: [],
              error: getErrorMessage(r.reason),
              fetchedAt: generatedAt,
              latestPubDate: null,
            }
      const items = Array.isArray(result?.items) ? result.items : []
      const rawItemCount = readCoverageCount(result?.rawItemCount, items.length)
      // `qualityCandidateCount` is the denominator the hard filter ran over;
      // `rawItemCount` (parser output) is observability only and is never
      // compared against it (#1084).
      const qualityCandidateCount = readCoverageCount(result?.qualityCandidateCount, rawItemCount)
      const droppedHardCount = readCoverageCount(result?.droppedHardCount, 0)
      const wouldDropHardCount = readCoverageCount(result?.wouldDropHardCount, 0)
      const emptyReason = deriveEmptyReason({
        itemCount: items.length,
        status: result?.status,
        rawItemCount,
        qualityCandidateCount,
        droppedHardCount,
      })
      coverageByStock[String(stock.code || '').trim()] = {
        status: result?.status || (items.length > 0 ? 'ok' : 'no-news'),
        fetchedAt: result?.fetchedAt || generatedAt,
        latestPubDate: result?.latestPubDate || null,
        itemCount: items.length,
        rawItemCount,
        qualityCandidateCount,
        droppedHardCount,
        wouldDropHardCount,
        qualityMode:
          typeof result?.qualityMode === 'string' && result.qualityMode
            ? result.qualityMode
            : coverageQualityMode,
        fallbackQueryUsed: result?.fallbackQueryUsed === true,
        fallbackRawItemCount: Number.isFinite(Number(result?.fallbackRawItemCount))
          ? Number(result.fallbackRawItemCount)
          : 0,
        queryCount: Number.isFinite(Number(result?.queryCount)) ? Number(result.queryCount) : 1,
        emptyReason,
        ...(result?.fallbackError ? { fallbackError: result.fallbackError } : null),
        ...(result?.error ? { error: result.error } : null),
      }
      if (items.length > 0) {
        allItems.push(...items)
      }
    }
    if (i + CONCURRENCY_LIMIT < newsStocks.length) {
      await new Promise((r) => setTimeout(r, PAUSE_BETWEEN_BATCHES_MS))
    }
  }
  logger.info(
    `[collect-news] fetched ${allItems.length} raw items from ${newsStocks.length} stocks`
  )
  const { items: merged, dedupedItems, dedupedCount } = dedupeAndMerge(allItems)
  logger.info(`[collect-news] deduped to ${dedupedCount} items, persisted ${merged.length}`)
  reconcileCoverageWithPersistedItems(coverageByStock, dedupedItems, merged)
  return {
    items: merged,
    collectedAt: generatedAt,
    stockCount: newsStocks.length,
    rawCount: allItems.length,
    mergedCount: merged.length,
    coverage: {
      generatedAt,
      globalCap: {
        limit: MAX_TOTAL_ITEMS,
        dedupedCount,
        retainedCount: merged.length,
        droppedCount: Math.max(0, dedupedCount - merged.length),
      },
      byStock: coverageByStock,
    },
  }
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')

  if (req.method === 'OPTIONS') return res.status(200).end()
  if (!['GET', 'POST'].includes(req.method)) {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  // B3: fail closed — an unset/empty CRON_SECRET must reject, not skip the check (was fail-open).
  const cronSecret = String(process.env.CRON_SECRET || '').trim()
  if (!cronSecret || req.headers.authorization !== `Bearer ${cronSecret}`) {
    return res.status(401).json({ error: 'Unauthorized' })
  }

  const token = getBlobToken()
  if (!token) return res.status(500).json({ error: 'blob token not configured' })

  try {
    const result = await runNewsJob({ token, req })
    return res.status(result.status).json(result.body)
  } catch (lockError) {
    if (lockError?.code === 'ELOCKED') {
      return res.status(409).json({
        ok: false,
        status: 'locked',
        error: 'ELOCKED',
        message: 'collect-news already running',
        holder: lockError.holder || null,
      })
    }
    console.error('[collect-news] cron lock failed:', lockError)
    return res.status(500).json({
      ok: false,
      status: 'failed',
      error: 'cron_lock_failed',
    })
  }
}

export async function runNewsJob({
  token = getBlobToken(),
  req,
  origin,
  allowSeedDataFallback = true,
  fetchImpl,
} = {}) {
  // F-#133: wrap work + marker writes inside withCronLock. Two parallel news collectors would
  // otherwise race on news-feed/latest.json and produce interleaved/phantom coverage rows.
  return await withCronLock(CRON_LOCK_NAME, { ttlMs: CRON_LOCK_TTL_MS }, async () => {
    try {
      const tracked = await loadNewsTrackedStocks({
        logger: console,
        origin: req ? resolveInternalApiOrigin(req) : origin,
        allowSeedDataFallback,
      })
      const feed = await collectNewsFeed({
        stocks: tracked.trackedStocks,
        logger: console,
        fetchImpl,
      })
      feed.trackedStocksSource = tracked.source
      feed.trackedStocksSyncedAt = tracked.lastSyncedAt || null

      // Freshness contract (3-state). Only count stocks that were actually FETCHED — 'excluded' rows
      // (ETF/warrants/indices that are never queried) are not news targets and must not dilute any ratio.
      const fetchedStocks = Object.values(feed.coverage?.byStock || {}).filter(
        (entry) => entry?.status !== 'excluded'
      )
      const failedCount = fetchedStocks.filter((entry) => entry?.status === 'failed').length

      // NO-OP: nothing was fetchable this run (universe is empty or entirely excluded ETF/warrants). This is
      // neither fresh output nor an outage — leave the marker AND skip the writes so we never clobber the last
      // good feed with a blank one.
      if (fetchedStocks.length === 0) {
        return {
          status: 200,
          body: {
            ok: true,
            outcome: 'noop',
            reason: 'no_fetchable_stocks',
            stockCount: feed.stockCount,
            rawCount: feed.rawCount,
            mergedCount: feed.mergedCount,
            trackedStocksSource: feed.trackedStocksSource,
          },
        }
      }

      // TOTAL OUTAGE: every fetched stock errored (throttle / 5xx / network across the board). The empty feed
      // is an upstream outage, not "no news today" — writing it would clobber the last good feed (defeating the
      // walk-back the news page relies on) and an unconditional markCronSuccess would report stale-green. Mark
      // FAILURE, skip the destructive writes, and return HTTP 500 so the systemd runner's `curl -fsSL` surfaces
      // the outage immediately (a 200 would look healthy to systemd and only the once-daily marker checker,
      // needing 3 consecutive failures, would ever notice). `outcome`/`reason` carry the machine-readable detail.
      const totalFailure = failedCount === fetchedStocks.length
      if (totalFailure) {
        await markCronOutcome('collect-news', {
          produced: false,
          error: new Error(`all ${fetchedStocks.length} news fetches failed`),
          token,
          readLastSuccessImpl: readLastSuccess,
          writeLastSuccessImpl: writeLastSuccess,
          logger: console,
        })
        return {
          status: 500,
          body: {
            ok: false,
            outcome: 'failed',
            reason: 'all_news_fetches_failed',
            stockCount: feed.stockCount,
            rawCount: feed.rawCount,
            mergedCount: feed.mergedCount,
            trackedStocksSource: feed.trackedStocksSource,
          },
        }
      }

      await writeNewsFeed(feed, { token })
      await writeNewsFeedCoverage(feed.coverage, { token })
      await markCronOutcome('collect-news', {
        produced: true,
        token,
        readLastSuccessImpl: readLastSuccess,
        writeLastSuccessImpl: writeLastSuccess,
        logger: console,
      })
      return {
        status: 200,
        body: {
          ok: true,
          stockCount: feed.stockCount,
          rawCount: feed.rawCount,
          mergedCount: feed.mergedCount,
          trackedStocksSource: feed.trackedStocksSource,
        },
      }
    } catch (error) {
      console.error('[collect-news] handler failed:', error)
      // Exception path must mark FAILURE too — a thrown handler otherwise leaves the prior stale-green marker.
      await markCronOutcome('collect-news', {
        produced: false,
        error,
        token,
        readLastSuccessImpl: readLastSuccess,
        writeLastSuccessImpl: writeLastSuccess,
        logger: console,
      }).catch((markError) => console.error('[collect-news] markCronFailure failed:', markError))
      return { status: 500, body: { error: error?.message || 'collect news failed' } }
    }
  })
}
