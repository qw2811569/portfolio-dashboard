import { withApiAuth } from './_lib/auth-middleware.js'
import { headNewsFeed, readNewsFeed } from './_lib/news-feed-store.js'
import { readNewsSourceQualityMode } from '../src/lib/newsSourceQuality.js'
import { dedupeNewsFeedItems, getRelatedStockCode } from '../src/lib/newsItemContract.js'
import { toNullableNumber } from '../src/lib/numericUtils.js'

// #1084 consumer boundary: a persisted coverage row that says "no news" while
// rows came in (`rawItemCount > 0`) and carries no reason is a producer
// inconsistency (the pre-fix collector wrote exactly this for a duplicated
// hard row). It must not reach a reader as a clean empty, so the API stamps
// `coverage-inconsistent` on it. The artifact's own deduped items are the
// ground truth (Codex R6 on #1111): a code that still has an item in the
// stored feed is not empty whatever its legacy `itemCount` says, so it is
// left alone, as is a row with a reason or with no raw rows.
function normalizeCoverageRow(row, observedItemCount) {
  if (!row || typeof row !== 'object') return row
  const rawItemCount = toNullableNumber(row.rawItemCount)
  const itemCount = toNullableNumber(row.itemCount)
  const inconsistent =
    row.status === 'no-news' &&
    rawItemCount != null &&
    rawItemCount > 0 &&
    (itemCount == null || itemCount === 0) &&
    observedItemCount === 0 &&
    !row.emptyReason
  return inconsistent ? { ...row, emptyReason: 'coverage-inconsistent' } : { ...row }
}

function cloneNewsFeed(feed = {}) {
  const items = dedupeNewsFeedItems(feed?.items)
  return {
    ...(feed && typeof feed === 'object' ? feed : {}),
    items,
    coverage:
      feed?.coverage && typeof feed.coverage === 'object' && !Array.isArray(feed.coverage)
        ? {
            ...feed.coverage,
            byStock:
              feed.coverage.byStock &&
              typeof feed.coverage.byStock === 'object' &&
              !Array.isArray(feed.coverage.byStock)
                ? Object.fromEntries(
                    Object.entries(feed.coverage.byStock).map(([code, row]) => [
                      code,
                      normalizeCoverageRow(row, countRelatedItemsForCode(items, code)),
                    ])
                  )
                : feed.coverage.byStock,
          }
        : feed?.coverage,
  }
}

// One code identity for the request set, item match, observed count and
// coverage filter: the contract's canonical (trimmed, upper-cased) code. The
// producer dedupes related stocks case-insensitively and keeps the first
// casing, so a tracked `testa` row can point at an artifact item tagged
// `TESTA`; matching case-sensitively here dropped the item and then stamped
// the row `coverage-inconsistent` (Codex R8 on #1111). `codeSet` holds
// canonical codes.
function itemMatchesCodeSet(item = {}, codeSet = new Set()) {
  if (item?.marketContext === true) return true
  return (Array.isArray(item?.relatedStocks) ? item.relatedStocks : []).some((stock) =>
    codeSet.has(getRelatedStockCode(stock))
  )
}

function countRelatedItemsForCode(items = [], code = '') {
  const normalizedCode = getRelatedStockCode(code)
  if (!normalizedCode) return 0
  return (Array.isArray(items) ? items : []).filter((item) =>
    (Array.isArray(item?.relatedStocks) ? item.relatedStocks : []).some(
      (stock) => getRelatedStockCode(stock) === normalizedCode
    )
  ).length
}

function getItemDate(item = {}) {
  const value = item.pubDate || item.publishedAt || item.date || item.eventDate || ''
  const date = value ? new Date(value) : null
  return date && !Number.isNaN(date.getTime()) ? date : null
}

function parseDaysQuery(value) {
  if (value == null || value === '') return 8
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, 365) : null
}

async function handler(req, res) {
  res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=60')
  if (!['GET', 'HEAD'].includes(req.method))
    return res.status(405).json({ error: 'Method not allowed' })

  const days = req.method === 'GET' ? parseDaysQuery(req.query?.days) : 8
  if (days == null) {
    res.setHeader('Cache-Control', 'no-store')
    return res.status(400).json({
      error: 'Invalid days',
      message: 'days must be a positive integer',
    })
  }

  const qualityPolicyMode = readNewsSourceQualityMode(process.env)
  const token = String(process.env.PUB_BLOB_READ_WRITE_TOKEN || '').trim()
  if (!token) {
    if (req.method === 'HEAD') return res.status(200).end()
    return res.status(200).json({
      items: [],
      collectedAt: null,
      degradedReason: 'blob-token-missing',
      qualityPolicyMode,
    })
  }

  try {
    if (req.method === 'HEAD') {
      await headNewsFeed({ token })
      return res.status(200).end()
    }

    const storedFeed = await readNewsFeed({ token })
    if (!storedFeed) {
      return res.status(200).json({ items: [], collectedAt: null, qualityPolicyMode })
    }
    const feed = cloneNewsFeed(storedFeed)

    // Optional: filter by stock codes from query param
    const codes = String(req.query?.codes || '')
      .split(',')
      .map((code) => getRelatedStockCode(code))
      .filter(Boolean)
    if (codes.length > 0) {
      const codeSet = new Set(codes)
      feed.items = (feed.items || []).filter((item) => itemMatchesCodeSet(item, codeSet))
      if (feed.coverage?.byStock && typeof feed.coverage.byStock === 'object') {
        feed.coverage = {
          ...feed.coverage,
          byStock: Object.fromEntries(
            Object.entries(feed.coverage.byStock).filter(([code]) =>
              codeSet.has(getRelatedStockCode(code))
            )
          ),
        }
      }
    }

    // Pre-window count = items actually observed for the code in the stored
    // artifact. The persisted `itemCount` is the collector's fetch count, which
    // can exceed what reached the feed (hard-filtered or cap-dropped rows), so
    // reading it here fabricated `window-filtered-out` for codes that never had
    // an item (Codex R2 on #1112); and a legacy counter that is missing *or* 0
    // must not decide either way while the artifact still holds the article
    // (Codex R6 on #1111). Observed items settle both.
    const preWindowCoverageCounts = new Map(
      Object.entries(feed.coverage?.byStock || {}).map(([code]) => [
        code,
        countRelatedItemsForCode(feed.items, code),
      ])
    )

    // Optional: limit days from query param (default 8). Audit 2026-05-18:
    // was 3, which empty'd the feed when the collector cron lagged (e.g.,
    // 3+ day gap → all items pre-cutoff → items=[]). Aligns with the
    // IndustryNewsCard selector's own `maxDayDelta = 8` so both filters
    // share the same window contract.
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
    feed.items = (feed.items || []).filter((item) => {
      const d = getItemDate(item)
      return d && d >= cutoff
    })

    if (feed.coverage?.byStock && typeof feed.coverage.byStock === 'object') {
      feed.coverage = {
        ...feed.coverage,
        byStock: Object.fromEntries(
          Object.entries(feed.coverage.byStock).map(([code, row]) => {
            const beforeCount = preWindowCoverageCounts.get(code) || 0
            const afterCount = countRelatedItemsForCode(feed.items, code)
            if (beforeCount > 0 && afterCount === 0) {
              return [
                code,
                {
                  ...(row && typeof row === 'object' ? row : {}),
                  emptyReason: 'window-filtered-out',
                },
              ]
            }
            return [code, row]
          })
        ),
      }
    }

    return res.status(200).json({ ...feed, qualityPolicyMode })
  } catch (error) {
    console.error('[news-feed] failed:', error)
    return res.status(500).json({ error: error?.message || 'news feed read failed' })
  }
}

export default withApiAuth(handler)
