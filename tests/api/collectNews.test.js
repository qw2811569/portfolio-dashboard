import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { list, put, get, head, del } = vi.hoisted(() => ({
  list: vi.fn(),
  put: vi.fn(),
  get: vi.fn(),
  head: vi.fn(),
  del: vi.fn(),
}))

vi.mock('../../api/_lib/vercel-blob-store.js', () => ({
  blobList: list,
  blobPut: put,
  blobGet: get,
  blobHead: head,
  blobDel: del,
}))

// Handler business-contract tests use fake timers. Keep filesystem-lock I/O
// out of that clock; real lock adoption is covered by data-collection-cron-locks.test.js.
vi.mock('../../api/_lib/cron-lock.js', async (importOriginal) => ({
  ...(await importOriginal()),
  withCronLock: async (_name, _options, fn) => fn(),
}))

// Data-source charter PR #2 (2026-05-24): silentDropLog writes from
// `fetchStockNews`'s new catch path would otherwise inject extra `blobPut`
// calls and break the index-based assertions in this file (e.g.
// `put.mock.calls[1]`). Mock the recorder to a no-op since silent-drop
// behavior is covered by dedicated tests in `tests/api/silentDropLog.test.js`.
vi.mock('../../api/_lib/silentDropLog.js', () => ({
  recordSilentDrop: vi.fn().mockResolvedValue(undefined),
  buildSilentDropFailure: vi.fn(),
}))

import handler, {
  fetchStockNews,
  collectNewsFeed,
  deriveEmptyReason,
  readCoverageCount,
} from '../../api/cron/collect-news.js'
import { recordSilentDrop } from '../../api/_lib/silentDropLog.js'

const TEST_CRON_SECRET = 'test-cron-secret'

const SAMPLE_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
<channel>
<title>台積電 台股 - Google 新聞</title>
<item>
<title>台積電法說會前站上2000元</title>
<link>https://news.google.com/articles/abc123</link>
<pubDate>Sat, 12 Apr 2026 19:20:02 GMT</pubDate>
<source url="https://finance.ltn.com.tw">自由財經</source>
</item>
<item>
<title>華爾街建議買入台積電</title>
<link>https://news.google.com/articles/def456</link>
<pubDate>Sat, 12 Apr 2026 18:11:00 GMT</pubDate>
<source url="https://tw.stock.yahoo.com">Yahoo股市</source>
</item>
</channel>
</rss>`

function buildRss(items = []) {
  return `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0">
  <channel>
  ${items
    .map(
      (item) => `<item>
      <title>${item.title}</title>
      <link>${item.link}</link>
      <pubDate>${item.pubDate || 'Sat, 12 Apr 2026 19:20:02 GMT'}</pubDate>
      <source url="${item.publisherUrl || 'https://finance.ltn.com.tw'}">${item.source || '自由財經'}</source>
      </item>`
    )
    .join('')}
  </channel>
  </rss>`
}

function createMockResponse() {
  return {
    statusCode: 200,
    payload: null,
    headers: {},
    setHeader(key, value) {
      this.headers[key] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.payload = payload
      return payload
    },
    end() {},
  }
}

function createJsonFetchResponse(payload) {
  const body = JSON.stringify(payload)
  return {
    ok: true,
    json: async () => JSON.parse(body),
    text: async () => body,
  }
}

function createCronRequest(headers = {}) {
  return {
    method: 'GET',
    headers: {
      authorization: `Bearer ${TEST_CRON_SECRET}`,
      host: '127.0.0.1:3002',
      ...headers,
    },
  }
}

describe('collect-news', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-14T02:30:00.000Z'))
    vi.clearAllMocks()
    process.env.PUB_BLOB_READ_WRITE_TOKEN = 'blob-token'
    delete process.env.NEWS_SOURCE_QUALITY_MODE
    process.env.CRON_SECRET = TEST_CRON_SECRET
    global.fetch = vi.fn()
    put.mockResolvedValue(undefined)
  })

  it('handler rejects with 401 when CRON_SECRET is unset', async () => {
    delete process.env.CRON_SECRET
    const res = createMockResponse()

    await handler({ method: 'GET', headers: {} }, res)

    expect(res.statusCode).toBe(401)
    expect(res.payload).toEqual({ error: 'Unauthorized' })
    expect(list).not.toHaveBeenCalled()
    expect(put).not.toHaveBeenCalled()
  })

  it('handler rejects with 401 when the configured secret receives a wrong Bearer token', async () => {
    const res = createMockResponse()

    await handler({ method: 'GET', headers: { authorization: 'Bearer wrong-secret' } }, res)

    expect(res.statusCode).toBe(401)
    expect(res.payload).toEqual({ error: 'Unauthorized' })
    expect(list).not.toHaveBeenCalled()
    expect(put).not.toHaveBeenCalled()
  })

  afterEach(() => {
    vi.useRealTimers()
    global.fetch = originalFetch
    delete process.env.PUB_BLOB_READ_WRITE_TOKEN
    delete process.env.NEWS_SOURCE_QUALITY_MODE
    delete process.env.CRON_SECRET
  })

  describe('fetchStockNews', () => {
    it('parses RSS XML and returns news items with relatedStocks', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        text: async () => SAMPLE_RSS,
      })

      const result = await fetchStockNews(
        { code: '2330', name: '台積電' },
        { fetchImpl: mockFetch }
      )

      expect(result.status).toBe('ok')
      expect(result.fetchedAt).toBe('2026-04-14T02:30:00.000Z')
      expect(result.latestPubDate).toBe('Sat, 12 Apr 2026 19:20:02 GMT')
      expect(result.items).toHaveLength(2)
      expect(result.items[0].title).toBe('台積電法說會前站上2000元')
      expect(result.items[0].link).toContain('abc123')
      expect(result.items[0].source).toBe('rss-自由財經')
      expect(result.items[0].publisherUrl).toBe('https://finance.ltn.com.tw')
      expect(result.items[0].relatedStocks).toEqual([{ code: '2330', name: '台積電' }])
    })

    it('emits rss-unknown when an RSS item has no publisher source', async () => {
      const rssWithoutPublisher = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0">
      <channel>
      <item>
      <title>台積電新增先進封裝產能</title>
      <link>https://news.google.com/articles/no-source</link>
      <pubDate>Sat, 12 Apr 2026 19:20:02 GMT</pubDate>
      </item>
      </channel>
      </rss>`
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        text: async () => rssWithoutPublisher,
      })

      const result = await fetchStockNews(
        { code: '2330', name: '台積電' },
        { fetchImpl: mockFetch }
      )

      expect(result.items).toHaveLength(1)
      expect(result.items[0]).toMatchObject({
        source: 'rss-unknown',
        publishedAt: 'Sat, 12 Apr 2026 19:20:02 GMT',
      })
    })

    it('retries 429 once, records news-throttle, and skips the broader fallback query', async () => {
      const mockFetch = vi.fn().mockResolvedValue({ ok: false, status: 429 })
      const result = await fetchStockNews(
        { code: '2330', name: '台積電' },
        { fetchImpl: mockFetch }
      )
      expect(mockFetch).toHaveBeenCalledTimes(2)
      expect(result).toMatchObject({
        status: 'failed',
        items: [],
        error: 'HTTP 429',
        fetchedAt: '2026-04-14T02:30:00.000Z',
      })
      expect(recordSilentDrop).toHaveBeenCalledWith(
        expect.objectContaining({
          context: 'collect-news.fetchStockNews',
          source: 'google-news',
          reason: 'news-throttle',
          status: 429,
          attempts: 2,
          dataset: 'google-news',
          code: '2330',
        }),
        { quiet: true }
      )
      expect(decodeURIComponent(String(mockFetch.mock.calls[0][0]))).toContain('台積電 台股')
      expect(decodeURIComponent(String(mockFetch.mock.calls[1][0]))).toContain('台積電 台股')
    })

    it('retries a Google News 5xx once before using a successful primary RSS response', async () => {
      const mockFetch = vi
        .fn()
        .mockResolvedValueOnce({ ok: false, status: 500 })
        .mockResolvedValueOnce({
          ok: true,
          text: async () =>
            buildRss([
              { title: '台積電 primary 1', link: 'https://news.google.com/articles/p1' },
              { title: '台積電 primary 2', link: 'https://news.google.com/articles/p2' },
              { title: '台積電 primary 3', link: 'https://news.google.com/articles/p3' },
            ]),
        })

      const result = await fetchStockNews(
        { code: '2330', name: '台積電' },
        { fetchImpl: mockFetch }
      )

      expect(mockFetch).toHaveBeenCalledTimes(2)
      expect(result).toMatchObject({
        status: 'ok',
        rawItemCount: 3,
        fallbackQueryUsed: false,
        queryCount: 1,
      })
      expect(result.items.map((item) => item.title)).toEqual([
        '台積電 primary 1',
        '台積電 primary 2',
        '台積電 primary 3',
      ])
      expect(recordSilentDrop).not.toHaveBeenCalled()
    })

    it('classifies repeated Google News timeouts after one retry', async () => {
      const timeoutError = () =>
        Object.assign(new Error('operation aborted'), { name: 'AbortError' })
      const mockFetch = vi.fn().mockRejectedValue(timeoutError())

      const result = await fetchStockNews(
        { code: '2330', name: '台積電' },
        { fetchImpl: mockFetch }
      )

      expect(mockFetch).toHaveBeenCalledTimes(2)
      expect(result).toMatchObject({
        status: 'failed',
        items: [],
      })
      expect(recordSilentDrop).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: 'news-timeout',
          attempts: 2,
          timeoutMs: 8000,
        }),
        { quiet: true }
      )
    })

    it('returns typed result on network error', async () => {
      const mockFetch = vi.fn().mockRejectedValue(new Error('network error'))
      const result = await fetchStockNews(
        { code: '2330', name: '台積電' },
        { fetchImpl: mockFetch }
      )
      expect(result).toMatchObject({
        status: 'failed',
        items: [],
        error: 'network error',
      })
      expect(recordSilentDrop).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: 'news-network',
          attempts: 2,
        }),
        { quiet: true }
      )
    })

    it('RC2: a HTTP 200 non-RSS body (consent/captcha HTML) is a FAILURE, not benign no-news', async () => {
      // Google can answer 200 with a consent/captcha or error HTML page that parses to zero items. Recording
      // that as no-news would stamp the freshness marker green over a real upstream/schema outage. The
      // RSS-shape guard turns it into status:'failed'. Fail-on-old: before RC2 this returned status:'no-news'.
      const consentHtml =
        '<!DOCTYPE html><html lang="en"><head><title>Before you continue to Google</title></head>' +
        '<body><form>consent</form></body></html>'
      const mockFetch = vi.fn().mockResolvedValue({ ok: true, text: async () => consentHtml })
      const result = await fetchStockNews(
        { code: '2330', name: '台積電' },
        { fetchImpl: mockFetch }
      )
      expect(result.status).toBe('failed')
      expect(result.items).toEqual([])
    })

    it('RC2: a legitimately EMPTY but valid RSS feed stays no-news (not failure)', async () => {
      const emptyFeed =
        '<?xml version="1.0"?><rss version="2.0"><channel><title>x</title></channel></rss>'
      const mockFetch = vi.fn().mockResolvedValue({ ok: true, text: async () => emptyFeed })
      const result = await fetchStockNews(
        { code: '2330', name: '台積電' },
        { fetchImpl: mockFetch }
      )
      expect(result.status).not.toBe('failed')
      expect(result.items).toEqual([])
    })

    it('RC2: an Atom <feed> 200 (parseRssXml cannot read it → empty) is a FAILURE, not no-news', async () => {
      const atom =
        '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>x</title></feed>'
      const mockFetch = vi.fn().mockResolvedValue({ ok: true, text: async () => atom })
      const result = await fetchStockNews(
        { code: '2330', name: '台積電' },
        { fetchImpl: mockFetch }
      )
      expect(result.status).toBe('failed')
    })

    it('RC2: a body truncated before <channel> is a FAILURE, not no-news', async () => {
      const truncated = '<?xml version="1.0"?><rss version="2.0"><ti'
      const mockFetch = vi.fn().mockResolvedValue({ ok: true, text: async () => truncated })
      const result = await fetchStockNews(
        { code: '2330', name: '台積電' },
        { fetchImpl: mockFetch }
      )
      expect(result.status).toBe('failed')
    })

    it('A3 runs fallback query when the primary accepted item count is below three', async () => {
      const mockFetch = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          text: async () =>
            buildRss([
              {
                title: '台積電 primary 1',
                link: 'https://news.google.com/rss/articles/primary-1?hl=zh-TW&gl=TW&ceid=TW:zh-Hant',
                pubDate: 'Sat, 12 Apr 2026 19:20:02 GMT',
              },
            ]),
        })
        .mockResolvedValueOnce({
          ok: true,
          text: async () =>
            buildRss([
              {
                title: '台積電 fallback 1',
                link: 'https://news.google.com/rss/articles/fallback-1?oc=5',
                pubDate: 'Sat, 12 Apr 2026 18:20:02 GMT',
              },
              {
                title: '台積電 fallback 2',
                link: 'https://news.google.com/rss/articles/fallback-2?oc=5',
                pubDate: 'Sat, 12 Apr 2026 17:20:02 GMT',
              },
            ]),
        })

      const result = await fetchStockNews(
        { code: '2330', name: '台積電' },
        { fetchImpl: mockFetch }
      )

      expect(mockFetch).toHaveBeenCalledTimes(2)
      expect(decodeURIComponent(String(mockFetch.mock.calls[0][0]))).toContain('台積電 台股')
      expect(decodeURIComponent(String(mockFetch.mock.calls[1][0]))).toContain('2330 台積電')
      expect(result).toMatchObject({
        status: 'ok',
        fallbackQueryUsed: true,
        fallbackRawItemCount: 2,
        queryCount: 2,
        rawItemCount: 3,
      })
      expect(result.items.map((item) => item.title)).toEqual([
        '台積電 primary 1',
        '台積電 fallback 1',
        '台積電 fallback 2',
      ])
    })

    it('A3 reports zero fallback rows without adding a new empty reason', async () => {
      const mockFetch = vi
        .fn()
        .mockResolvedValueOnce({ ok: true, text: async () => buildRss([]) })
        .mockResolvedValueOnce({ ok: true, text: async () => buildRss([]) })

      const result = await fetchStockNews(
        { code: '2330', name: '台積電' },
        { fetchImpl: mockFetch }
      )

      expect(mockFetch).toHaveBeenCalledTimes(2)
      expect(result).toMatchObject({
        status: 'no-news',
        items: [],
        rawItemCount: 0,
        fallbackQueryUsed: true,
        fallbackRawItemCount: 0,
        queryCount: 2,
      })
      expect(recordSilentDrop).not.toHaveBeenCalled()
    })

    it('A3 dedupes primary and fallback rows by normalized Google RSS link', async () => {
      const mockFetch = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          text: async () =>
            buildRss([
              {
                title: '台積電 same article primary',
                link: 'https://news.google.com/rss/articles/same-article?hl=zh-TW&gl=TW&ceid=TW:zh-Hant',
                pubDate: 'Sat, 12 Apr 2026 19:20:02 GMT',
              },
            ]),
        })
        .mockResolvedValueOnce({
          ok: true,
          text: async () =>
            buildRss([
              {
                title: '台積電 same article fallback duplicate',
                link: 'https://news.google.com/rss/articles/same-article?oc=5',
                pubDate: 'Sat, 12 Apr 2026 18:20:02 GMT',
              },
              {
                title: '台積電 fallback unique',
                link: 'https://news.google.com/rss/articles/unique?oc=5',
                pubDate: 'Sat, 12 Apr 2026 17:20:02 GMT',
              },
            ]),
        })

      const result = await fetchStockNews(
        { code: '2330', name: '台積電' },
        { fetchImpl: mockFetch }
      )

      expect(result.rawItemCount).toBe(3)
      expect(result.fallbackRawItemCount).toBe(2)
      expect(result.items.map((item) => item.title)).toEqual([
        '台積電 same article primary',
        '台積電 fallback unique',
      ])
    })
  })

  describe('collectNewsFeed', () => {
    it('fetches news for all stocks and deduplicates', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        text: async () => SAMPLE_RSS,
      })

      const feed = await collectNewsFeed({
        stocks: [
          { code: '2330', name: '台積電' },
          { code: '2382', name: '廣達' },
        ],
        fetchImpl: mockFetch,
        logger: { info: vi.fn() },
      })

      expect(feed.stockCount).toBe(2)
      expect(feed.mergedCount).toBeGreaterThan(0)
      expect(feed.collectedAt).toBeTruthy()
      expect(feed.coverage.byStock).toMatchObject({
        2330: { status: 'ok', itemCount: 2 },
        2382: { status: 'ok', itemCount: 2 },
      })
      // Both stocks searched same RSS → deduped by link
      expect(feed.items.length).toBeLessThanOrEqual(2)
      // Deduped items should have both stocks in relatedStocks
      const first = feed.items[0]
      expect(first.relatedStocks.length).toBe(2)
      expect(first.relatedStocks.map((s) => s.code)).toContain('2330')
      expect(first.relatedStocks.map((s) => s.code)).toContain('2382')
    })

    it('#1081 reconciles coverage with the persisted feed after the global cap (21 stocks × 5 → 100 kept, the oldest stock cut to zero)', async () => {
      const stocks = Array.from({ length: 21 }, (_, index) => ({
        code: String(1001 + index),
        name: `測試股${index + 1}`,
      }))
      const base = Date.UTC(2026, 3, 12, 20, 0, 0)
      const mockFetch = vi.fn(async (url) => {
        const query = decodeURIComponent(new URL(url).searchParams.get('q') || '')
        // exact query match: `測試股1` is a prefix of `測試股10`..`測試股19`
        const stock = stocks.find(
          (candidate) =>
            query === `${candidate.name} 台股` || query === `${candidate.code} ${candidate.name}`
        )
        const index = stocks.indexOf(stock)
        const items = Array.from({ length: 5 }, (_, itemIndex) => ({
          title: `${stock.name} 新聞 ${itemIndex + 1}`,
          link: `https://news.google.com/articles/${stock.code}-${itemIndex + 1}`,
          // stock k is k hours older than stock 1; items inside a stock are minutes apart
          pubDate: new Date(base - index * 60 * 60 * 1000 - itemIndex * 60 * 1000).toUTCString(),
        }))
        return { ok: true, text: async () => buildRss(items) }
      })

      // 21 stocks cross several concurrency batches with a real pause between
      // them; drive those timers instead of sleeping through them. (Google
      // request spacing is `minSpacingMs: 0` on this path and `retrySleep` is a
      // no-op under Vitest, so the batch pauses are the only timers driven.)
      vi.useFakeTimers()
      let feed
      try {
        const pending = collectNewsFeed({ stocks, fetchImpl: mockFetch, logger: { info: vi.fn() } })
        await vi.runAllTimersAsync()
        feed = await pending
      } finally {
        vi.useRealTimers()
      }

      expect(feed.items).toHaveLength(100)
      expect(feed.coverage.globalCap).toEqual({
        limit: 100,
        dedupedCount: 105,
        retainedCount: 100,
        droppedCount: 5,
      })
      // The newest stock kept everything; the oldest stock lost all five rows to
      // the cap and must say so instead of reporting a clean `itemCount: 5, ok`.
      expect(feed.coverage.byStock['1001']).toMatchObject({
        status: 'ok',
        itemCount: 5,
        dedupedItemCount: 5,
        retainedItemCount: 5,
        droppedByGlobalCapCount: 0,
        emptyReason: null,
      })
      expect(feed.coverage.byStock['1021']).toMatchObject({
        status: 'ok',
        itemCount: 5,
        dedupedItemCount: 5,
        retainedItemCount: 0,
        droppedByGlobalCapCount: 5,
        emptyReason: 'cap-truncated',
      })
      expect(feed.items.some((item) => item.relatedStocks?.some((s) => s.code === '1021'))).toBe(
        false
      )
    }, 30_000)

    it('#1081 charges only the global cap to droppedByGlobalCapCount: a within-stock duplicate link is dedupe loss, not cap loss (Codex R4)', async () => {
      // One stock, five RSS rows, two of them the same URL. The global cap drops
      // nothing (4 ≤ 100), so the per-stock cap counter must be 0 — the fetch
      // count minus the retained count would have said 1.
      const stocks = [{ code: '2330', name: '台積電' }]
      const mockFetch = vi.fn(async () => ({
        ok: true,
        text: async () =>
          buildRss([
            {
              title: '台積電 新聞 1',
              link: 'https://example.com/news/tsmc-1',
              pubDate: 'Sat, 12 Apr 2026 19:20:02 GMT',
            },
            {
              title: '台積電 新聞 1（轉載）',
              link: 'https://example.com/news/tsmc-1',
              pubDate: 'Sat, 12 Apr 2026 19:10:02 GMT',
            },
            {
              title: '台積電 新聞 2',
              link: 'https://example.com/news/tsmc-2',
              pubDate: 'Sat, 12 Apr 2026 18:20:02 GMT',
            },
            {
              title: '台積電 新聞 3',
              link: 'https://example.com/news/tsmc-3',
              pubDate: 'Sat, 12 Apr 2026 17:20:02 GMT',
            },
            {
              title: '台積電 新聞 4',
              link: 'https://example.com/news/tsmc-4',
              pubDate: 'Sat, 12 Apr 2026 16:20:02 GMT',
            },
          ]),
      }))

      const feed = await collectNewsFeed({
        stocks,
        fetchImpl: mockFetch,
        logger: { info: vi.fn() },
      })

      expect(feed.items).toHaveLength(4)
      expect(feed.coverage.globalCap).toMatchObject({
        dedupedCount: 4,
        retainedCount: 4,
        droppedCount: 0,
      })
      expect(feed.coverage.byStock['2330']).toMatchObject({
        itemCount: 5,
        dedupedItemCount: 4,
        retainedItemCount: 4,
        droppedByGlobalCapCount: 0,
        emptyReason: null,
      })
    })

    it('#1081 counts retained rows by the canonical stock code so a mixed-case duplicate is not a false cap-truncated (Codex R2)', async () => {
      // `mergeRelatedStocks` folds `TESTA` and `testa` into one entry; a
      // case-sensitive retained map then saw zero rows for the lowercase stock
      // and stamped `cap-truncated` although the cap dropped nothing.
      const stocks = [
        { code: 'TESTA', name: '測試甲' },
        { code: 'testa', name: '測試甲' },
      ]
      const mockFetch = vi.fn(async () => ({
        ok: true,
        text: async () =>
          buildRss([
            {
              title: '測試甲 新聞 1',
              link: 'https://example.com/news/testa-1',
              pubDate: 'Sat, 12 Apr 2026 19:20:02 GMT',
            },
            {
              title: '測試甲 新聞 2',
              link: 'https://example.com/news/testa-2',
              pubDate: 'Sat, 12 Apr 2026 18:20:02 GMT',
            },
          ]),
      }))

      const feed = await collectNewsFeed({
        stocks,
        fetchImpl: mockFetch,
        logger: { info: vi.fn() },
      })

      expect(feed.items).toHaveLength(2)
      expect(feed.coverage.globalCap).toMatchObject({ droppedCount: 0 })
      for (const code of ['TESTA', 'testa']) {
        expect(feed.coverage.byStock[code]).toMatchObject({
          itemCount: 2,
          retainedItemCount: 2,
          droppedByGlobalCapCount: 0,
          emptyReason: null,
        })
      }
    })

    it('B12b #70 dedupes cross-stock tracking variants and merges both stock codes', async () => {
      const mockFetch = vi.fn().mockImplementation(async (url) => {
        const query = decodeURIComponent(String(url))
        const isTsmc = query.includes('台積電 台股')
        const code = isTsmc ? '2330' : '2382'
        const trackingSource = isTsmc ? 'tsmc' : 'quanta'
        return {
          ok: true,
          text: async () =>
            buildRss([
              {
                title: '同一篇 AI 伺服器供應鏈新聞',
                link: `https://example.com/news/ai-supply-chain?utm_source=${trackingSource}`,
                pubDate: 'Sat, 12 Apr 2026 19:20:02 GMT',
              },
              {
                title: `${code} unique one`,
                link: `https://example.com/news/${code}-one`,
                pubDate: 'Sat, 12 Apr 2026 18:20:02 GMT',
              },
              {
                title: `${code} unique two`,
                link: `https://example.com/news/${code}-two`,
                pubDate: 'Sat, 12 Apr 2026 17:20:02 GMT',
              },
            ]),
        }
      })

      const feed = await collectNewsFeed({
        stocks: [
          { code: '2330', name: '台積電' },
          { code: '2382', name: '廣達' },
        ],
        fetchImpl: mockFetch,
        logger: { info: vi.fn() },
      })

      const mergedArticles = feed.items.filter((item) =>
        String(item.link).includes('/news/ai-supply-chain')
      )
      expect(mergedArticles).toHaveLength(1)
      expect(mergedArticles[0].relatedStocks.map((stock) => stock.code).sort()).toEqual([
        '2330',
        '2382',
      ])
      expect(mergedArticles[0]).toMatchObject({
        itemType: 'news',
        recordType: 'news',
      })
    })

    it('handles partial failures gracefully', async () => {
      let callCount = 0
      const mockFetch = vi.fn().mockImplementation(async () => {
        callCount++
        if (callCount <= 1) return { ok: true, text: async () => SAMPLE_RSS }
        return { ok: false, status: 500 }
      })

      const feed = await collectNewsFeed({
        stocks: [
          { code: '2330', name: '台積電' },
          { code: '2382', name: '廣達' },
        ],
        fetchImpl: mockFetch,
        logger: { info: vi.fn() },
      })

      // First stock succeeds, second fails — should still have items
      expect(feed.mergedCount).toBeGreaterThan(0)
      expect(feed.coverage.byStock).toMatchObject({
        2330: { status: 'ok', itemCount: 2 },
        2382: { status: 'failed', itemCount: 0, error: 'HTTP 500' },
      })
    })

    it('C13 filters hard forum rows before per-stock cap and reports coverage counts in enforce mode', async () => {
      process.env.NEWS_SOURCE_QUALITY_MODE = 'enforce'
      const rss = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0">
      <channel>
      <item>
      <title>台積電 今日股價與討論-股市爆料同學會</title>
      <link>https://news.google.com/articles/forum</link>
      <pubDate>Sat, 12 Apr 2026 20:20:02 GMT</pubDate>
      <source url="https://www.cmoney.tw/forum/article/1">CMoney</source>
      </item>
      ${Array.from({ length: 5 }, (_, index) => {
        const minute = String(19 - index).padStart(2, '0')
        return `<item>
          <title>台積電乾淨新聞 ${index + 1}</title>
          <link>https://news.google.com/articles/clean-${index + 1}</link>
          <pubDate>Sat, 12 Apr 2026 ${minute}:00:00 GMT</pubDate>
          <source url="https://finance.ltn.com.tw">自由財經</source>
        </item>`
      }).join('')}
      </channel>
      </rss>`
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        text: async () => rss,
      })

      const feed = await collectNewsFeed({
        stocks: [{ code: '2330', name: '台積電' }],
        fetchImpl: mockFetch,
        logger: { info: vi.fn() },
      })

      expect(feed.items).toHaveLength(5)
      expect(feed.items.map((item) => item.title)).not.toContain(
        '台積電 今日股價與討論-股市爆料同學會'
      )
      expect(feed.items.map((item) => item.title)).toContain('台積電乾淨新聞 5')
      expect(feed.coverage.byStock).toMatchObject({
        2330: {
          status: 'ok',
          itemCount: 5,
          rawItemCount: 6,
          qualityCandidateCount: 6,
          droppedHardCount: 1,
          wouldDropHardCount: 0,
          qualityMode: 'enforce',
        },
      })
    })

    it('#1085 shadow mode keeps every row: droppedHardCount stays 0 and the count goes to wouldDropHardCount', async () => {
      process.env.NEWS_SOURCE_QUALITY_MODE = 'shadow'
      const rss = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0">
      <channel>
      <item>
      <title>台積電 今日股價與討論-股市爆料同學會</title>
      <link>https://news.google.com/articles/forum</link>
      <pubDate>Sat, 12 Apr 2026 20:20:02 GMT</pubDate>
      <source url="https://www.cmoney.tw/forum/article/1">CMoney</source>
      </item>
      ${Array.from({ length: 3 }, (_, index) => {
        const minute = String(19 - index).padStart(2, '0')
        return `<item>
          <title>台積電乾淨新聞 ${index + 1}</title>
          <link>https://news.google.com/articles/clean-${index + 1}</link>
          <pubDate>Sat, 12 Apr 2026 ${minute}:00:00 GMT</pubDate>
          <source url="https://finance.ltn.com.tw">自由財經</source>
        </item>`
      }).join('')}
      </channel>
      </rss>`
      const mockFetch = vi.fn().mockResolvedValue({ ok: true, text: async () => rss })

      const feed = await collectNewsFeed({
        stocks: [{ code: '2330', name: '台積電' }],
        fetchImpl: mockFetch,
        logger: { info: vi.fn() },
      })

      // Nothing was removed: the forum row is still persisted.
      expect(feed.items).toHaveLength(4)
      expect(feed.items.map((item) => item.title)).toContain('台積電 今日股價與討論-股市爆料同學會')
      expect(feed.coverage.byStock['2330']).toMatchObject({
        status: 'ok',
        itemCount: 4,
        rawItemCount: 4,
        qualityCandidateCount: 4,
        droppedHardCount: 0,
        emptyReason: null,
      })
    })

    it('#1085 shadow mode reports the would-drop count and the policy mode it ran under', async () => {
      process.env.NEWS_SOURCE_QUALITY_MODE = 'shadow'
      const rss = buildRss([
        {
          title: '台積電 今日股價與討論-股市爆料同學會',
          link: 'https://news.google.com/articles/forum-a',
          publisherUrl: 'https://www.cmoney.tw/forum/article/1',
          source: 'CMoney',
        },
        {
          title: '台積電 討論區 爆料 2',
          link: 'https://news.google.com/articles/forum-b',
          publisherUrl: 'https://www.cmoney.tw/forum/article/2',
          source: 'CMoney',
        },
        { title: '台積電乾淨新聞', link: 'https://news.google.com/articles/clean-1' },
      ])
      const mockFetch = vi.fn().mockResolvedValue({ ok: true, text: async () => rss })

      const feed = await collectNewsFeed({
        stocks: [{ code: '2330', name: '台積電' }],
        fetchImpl: mockFetch,
        logger: { info: vi.fn() },
      })

      expect(feed.coverage.byStock['2330']).toMatchObject({
        wouldDropHardCount: 2,
        qualityMode: 'shadow',
      })
    })

    it('#1084 primary-only path is NOT deduped: the candidate count is the hard filter input, not a post-dedupe article count', async () => {
      process.env.NEWS_SOURCE_QUALITY_MODE = 'enforce'
      const hard = {
        title: '台積電 今日股價與討論-股市爆料同學會',
        link: 'https://news.google.com/articles/forum',
        publisherUrl: 'https://www.cmoney.tw/forum/article/1',
        source: 'CMoney',
      }
      const rss = buildRss([
        { title: '台積電乾淨新聞 1', link: 'https://news.google.com/articles/clean-1' },
        { title: '台積電乾淨新聞 2', link: 'https://news.google.com/articles/clean-2' },
        { title: '台積電乾淨新聞 3', link: 'https://news.google.com/articles/clean-3' },
        hard,
        hard,
      ])
      const mockFetch = vi.fn().mockResolvedValue({ ok: true, text: async () => rss })

      const feed = await collectNewsFeed({
        stocks: [{ code: '2330', name: '台積電' }],
        fetchImpl: mockFetch,
        logger: { info: vi.fn() },
      })

      // three clean rows satisfy the fallback threshold, so no dedupe ran:
      // the duplicated hard row is counted twice on both sides of the filter.
      expect(mockFetch).toHaveBeenCalledTimes(1)
      expect(feed.coverage.byStock['2330']).toMatchObject({
        status: 'ok',
        itemCount: 3,
        rawItemCount: 5,
        qualityCandidateCount: 5,
        droppedHardCount: 2,
        emptyReason: null,
      })
    })

    it('#1084 fallback fetch failure keeps the primary candidates as the denominator', async () => {
      process.env.NEWS_SOURCE_QUALITY_MODE = 'enforce'
      const rss = buildRss([
        {
          title: '台積電 今日股價與討論-股市爆料同學會',
          link: 'https://news.google.com/articles/forum',
          publisherUrl: 'https://www.cmoney.tw/forum/article/1',
          source: 'CMoney',
        },
      ])
      // keyed by query so the fallback's retry sees the same failure
      const mockFetch = vi.fn(async (url) => {
        const query = decodeURIComponent(new URL(String(url)).searchParams.get('q') || '')
        if (query === '台積電 台股') return { ok: true, text: async () => rss }
        throw new Error('fallback network down')
      })

      const feed = await collectNewsFeed({
        stocks: [{ code: '2330', name: '台積電' }],
        fetchImpl: mockFetch,
        logger: { info: vi.fn() },
      })

      expect(feed.coverage.byStock['2330']).toMatchObject({
        status: 'no-news',
        itemCount: 0,
        rawItemCount: 1,
        qualityCandidateCount: 1,
        droppedHardCount: 1,
        fallbackQueryUsed: true,
        emptyReason: 'all-hard-filtered',
      })
      expect(feed.coverage.byStock['2330'].fallbackError).toContain('fallback network down')
    })

    it('#1084 readCoverageCount: missing or garbage counters fall back explicitly instead of reading as 0', () => {
      expect(readCoverageCount(undefined, 7)).toBe(7)
      expect(readCoverageCount(null, 7)).toBe(7)
      expect(readCoverageCount('abc', 7)).toBe(7)
      expect(readCoverageCount(true, 7)).toBe(7)
      expect(readCoverageCount([], 7)).toBe(7)
      expect(readCoverageCount('3', 7)).toBe(3)
      expect(readCoverageCount(0, 7)).toBe(0)
    })

    it('#1084 deriveEmptyReason: rows in but no candidates is coverage-inconsistent, never a clean empty', () => {
      const base = { itemCount: 0, status: 'no-news', droppedHardCount: 0 }
      expect(deriveEmptyReason({ ...base, rawItemCount: 0, qualityCandidateCount: 0 })).toBe(
        'no-google-results'
      )
      expect(deriveEmptyReason({ ...base, rawItemCount: 2, qualityCandidateCount: 0 })).toBe(
        'coverage-inconsistent'
      )
      expect(
        deriveEmptyReason({
          ...base,
          rawItemCount: 2,
          qualityCandidateCount: 1,
          droppedHardCount: 1,
        })
      ).toBe('all-hard-filtered')
      expect(
        deriveEmptyReason({
          ...base,
          rawItemCount: 2,
          qualityCandidateCount: 2,
          droppedHardCount: 1,
        })
      ).toBeNull()
      expect(
        deriveEmptyReason({ ...base, itemCount: 1, rawItemCount: 2, qualityCandidateCount: 0 })
      ).toBeNull()
      expect(
        deriveEmptyReason({ ...base, status: 'failed', rawItemCount: 2, qualityCandidateCount: 0 })
      ).toBeNull()
    })

    it('#1084 all-hard-filtered is judged against the post-dedupe denominator, not the pre-dedupe rawItemCount', async () => {
      process.env.NEWS_SOURCE_QUALITY_MODE = 'enforce'
      // Primary and fallback both return the SAME forum row (same normalized
      // link): rawItemCount is 2 (pre-dedupe), but the hard filter only ever saw
      // 1 row and dropped it. The old `droppedHardCount >= rawItemCount` (1 >= 2)
      // read this as a clean empty.
      const rss = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0">
      <channel>
      <item>
      <title>台積電 今日股價與討論-股市爆料同學會</title>
      <link>https://news.google.com/articles/forum</link>
      <pubDate>Sat, 12 Apr 2026 20:20:02 GMT</pubDate>
      <source url="https://www.cmoney.tw/forum/article/1">CMoney</source>
      </item>
      </channel>
      </rss>`
      const mockFetch = vi.fn().mockResolvedValue({ ok: true, text: async () => rss })

      const feed = await collectNewsFeed({
        stocks: [{ code: '2330', name: '台積電' }],
        fetchImpl: mockFetch,
        logger: { info: vi.fn() },
      })

      expect(mockFetch).toHaveBeenCalledTimes(2)
      expect(feed.items).toEqual([])
      expect(feed.coverage.byStock['2330']).toMatchObject({
        status: 'no-news',
        itemCount: 0,
        rawItemCount: 2,
        qualityCandidateCount: 1,
        droppedHardCount: 1,
        wouldDropHardCount: 0,
        qualityMode: 'enforce',
        fallbackQueryUsed: true,
        emptyReason: 'all-hard-filtered',
      })
    })

    it('A5 stamps no-google-results when primary and fallback RSS return no rows', async () => {
      const mockFetch = vi
        .fn()
        .mockResolvedValueOnce({ ok: true, text: async () => buildRss([]) })
        .mockResolvedValueOnce({ ok: true, text: async () => buildRss([]) })

      const feed = await collectNewsFeed({
        stocks: [{ code: '2330', name: '台積電' }],
        fetchImpl: mockFetch,
        logger: { info: vi.fn() },
      })

      expect(feed.items).toEqual([])
      expect(feed.coverage.byStock['2330']).toMatchObject({
        status: 'no-news',
        itemCount: 0,
        rawItemCount: 0,
        fallbackQueryUsed: true,
        fallbackRawItemCount: 0,
        queryCount: 2,
        emptyReason: 'no-google-results',
      })
    })

    it('A5 stamps all-hard-filtered when every Google row is dropped by quality enforcement', async () => {
      process.env.NEWS_SOURCE_QUALITY_MODE = 'enforce'
      const mockFetch = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          text: async () =>
            buildRss([
              {
                title: '台積電 今日股價與討論-股市爆料同學會',
                link: 'https://www.cmoney.tw/forum/article/1?utm_source=google',
              },
              {
                title: '台積電 今日股價與討論-股市爆料同學會 二',
                link: 'https://www.cmoney.tw/forum/article/2?utm_source=google',
              },
            ]),
        })
        .mockResolvedValueOnce({ ok: true, text: async () => buildRss([]) })

      const feed = await collectNewsFeed({
        stocks: [{ code: '2330', name: '台積電' }],
        fetchImpl: mockFetch,
        logger: { info: vi.fn() },
      })

      expect(feed.items).toEqual([])
      expect(feed.coverage.byStock['2330']).toMatchObject({
        status: 'no-news',
        itemCount: 0,
        rawItemCount: 2,
        droppedHardCount: 2,
        fallbackQueryUsed: true,
        fallbackRawItemCount: 0,
        emptyReason: 'all-hard-filtered',
      })
    })

    it('A5 adds instrument-excluded coverage rows for non-company instruments', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        text: async () => SAMPLE_RSS,
      })

      const feed = await collectNewsFeed({
        stocks: [
          { code: '2330', name: '台積電', type: '股票' },
          { code: '00637L', name: '元大滬深正2', type: 'ETF' },
          { code: '702157', name: '華星光元大58購', type: '權證' },
        ],
        fetchImpl: mockFetch,
        logger: { info: vi.fn() },
      })

      expect(feed.stockCount).toBe(1)
      expect(feed.coverage.byStock['2330']).toMatchObject({ status: 'ok', emptyReason: null })
      expect(feed.coverage.byStock['00637L']).toMatchObject({
        status: 'excluded',
        itemCount: 0,
        queryCount: 0,
        emptyReason: 'instrument-excluded',
      })
      expect(feed.coverage.byStock['702157']).toMatchObject({
        status: 'excluded',
        itemCount: 0,
        queryCount: 0,
        emptyReason: 'instrument-excluded',
      })
    })
  })

  it('#1081 end to end: 21 tracked stocks × 5 rows through the cron handler land in both writers with the cap reconciled', async () => {
    // Issue #1081 asks for a permanent producer → cron → writer → artifact
    // witness, not a direct `collectNewsFeed` call: the tracked-stock load, the
    // handler, and the `news-feed/latest.json` + `news-feed/coverage/latest.json`
    // writes are all real here; only the blob transport and Google RSS are mocked.
    const stocks = Array.from({ length: 21 }, (_, index) => ({
      code: String(1001 + index),
      name: `測試股${index + 1}`,
      type: '股票',
    }))
    const base = Date.UTC(2026, 3, 12, 20, 0, 0)
    list.mockImplementation(async ({ prefix }) => {
      if (prefix === 'tracked-stocks/') {
        return { blobs: [{ pathname: 'tracked-stocks/me/latest.json' }] }
      }
      return { blobs: [] }
    })
    global.fetch.mockImplementation(async (url) => {
      if (String(url).includes('/api/blob-read')) {
        return createJsonFetchResponse({ trackedStocks: stocks })
      }
      const query = decodeURIComponent(new URL(String(url)).searchParams.get('q') || '')
      const stock = stocks.find(
        (candidate) =>
          query === `${candidate.name} 台股` || query === `${candidate.code} ${candidate.name}`
      )
      if (!stock) return { ok: false, status: 404 }
      const index = stocks.indexOf(stock)
      const items = Array.from({ length: 5 }, (_, itemIndex) => ({
        title: `${stock.name} 新聞 ${itemIndex + 1}`,
        link: `https://news.google.com/articles/${stock.code}-${itemIndex + 1}`,
        pubDate: new Date(base - index * 60 * 60 * 1000 - itemIndex * 60 * 1000).toUTCString(),
      }))
      return { ok: true, text: async () => buildRss(items) }
    })

    const req = createCronRequest()
    const res = createMockResponse()
    const pending = handler(req, res)
    await vi.runAllTimersAsync()
    await pending

    expect(res.statusCode).toBe(200)
    const feedCall = put.mock.calls.find((call) => call[0] === 'news-feed/latest.json')
    const coverageCall = put.mock.calls.find((call) => call[0] === 'news-feed/coverage/latest.json')
    expect(feedCall).toBeTruthy()
    expect(coverageCall).toBeTruthy()
    const persistedFeed = JSON.parse(feedCall[1])
    const persistedCoverage = JSON.parse(coverageCall[1])

    expect(persistedFeed.items).toHaveLength(100)
    expect(persistedFeed.coverage.globalCap).toEqual({
      limit: 100,
      dedupedCount: 105,
      retainedCount: 100,
      droppedCount: 5,
    })
    for (const artifact of [persistedFeed.coverage, persistedCoverage]) {
      expect(artifact.byStock['1001']).toMatchObject({
        status: 'ok',
        itemCount: 5,
        dedupedItemCount: 5,
        retainedItemCount: 5,
        droppedByGlobalCapCount: 0,
        emptyReason: null,
      })
      expect(artifact.byStock['1021']).toMatchObject({
        status: 'ok',
        itemCount: 5,
        dedupedItemCount: 5,
        retainedItemCount: 0,
        droppedByGlobalCapCount: 5,
        emptyReason: 'cap-truncated',
      })
    }
    expect(
      persistedFeed.items.some((item) => item.relatedStocks?.some((s) => s.code === '1021'))
    ).toBe(false)
  }, 30_000)

  it('writes coverage manifest with byStock per-status entries', async () => {
    list.mockImplementation(async ({ prefix }) => {
      if (prefix === 'tracked-stocks/') {
        return { blobs: [{ pathname: 'tracked-stocks/me/latest.json' }] }
      }
      return { blobs: [] }
    })

    let rssCallCount = 0
    global.fetch.mockImplementation(async (url) => {
      if (String(url).includes('/api/blob-read')) {
        return createJsonFetchResponse({
          trackedStocks: [
            { code: '2330', name: '台積電', type: '股票' },
            { code: '2382', name: '廣達', type: '股票' },
          ],
        })
      }
      rssCallCount += 1
      if (rssCallCount === 1) {
        return { ok: true, text: async () => SAMPLE_RSS }
      }
      return { ok: false, status: 500 }
    })

    const req = createCronRequest()
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(put).toHaveBeenNthCalledWith(
      2,
      'news-feed/coverage/latest.json',
      expect.any(String),
      expect.objectContaining({
        token: 'blob-token',
      })
    )
    expect(JSON.parse(put.mock.calls[1][1])).toMatchObject({
      generatedAt: '2026-04-14T02:30:00.000Z',
      byStock: {
        2330: {
          status: 'ok',
          itemCount: 2,
          rawItemCount: 2,
          qualityCandidateCount: 2,
          droppedHardCount: 0,
          wouldDropHardCount: 0,
          qualityMode: 'off',
        },
        2382: {
          status: 'failed',
          itemCount: 0,
          error: 'HTTP 500',
          qualityCandidateCount: 0,
          wouldDropHardCount: 0,
          qualityMode: 'off',
        },
      },
    })
  })

  // RC2 (2026-07-13): when EVERY tracked stock's news fetch errors (throttle / 5xx / network across the
  // board), the empty feed is an upstream OUTAGE, not "no news today". The cron must (a) mark the freshness
  // marker FAILED — not stale-green — and (b) skip the feed/coverage writes so the last good feed is not
  // clobbered with a blank one. Fail-on-old: before RC2 this path markCronSuccess + wrote an empty feed.
  it('RC2: marks FAILURE and skips the feed write when every news fetch fails (total outage)', async () => {
    list.mockImplementation(async ({ prefix }) => {
      if (prefix === 'tracked-stocks/') {
        return { blobs: [{ pathname: 'tracked-stocks/me/latest.json' }] }
      }
      return { blobs: [] }
    })

    global.fetch.mockImplementation(async (url) => {
      if (String(url).includes('/api/blob-read')) {
        return createJsonFetchResponse({
          trackedStocks: [
            { code: '2330', name: '台積電', type: '股票' },
            { code: '2382', name: '廣達', type: '股票' },
            // 'excluded' instrument (never fetched) must NOT dilute the total-failure ratio.
            { code: '00637L', name: '元大滬深正2', type: 'ETF' },
          ],
        })
      }
      // Every Google News RSS fetch 500s → every FETCHED stock resolves status:'failed'.
      return { ok: false, status: 500 }
    })

    const req = createCronRequest()
    const res = createMockResponse()

    const pending = handler(req, res)
    await vi.runAllTimersAsync()
    await pending

    // Total outage returns HTTP 500 so the systemd runner's `curl -fsSL` surfaces it immediately (a 200 would
    // look healthy to systemd). outcome:'failed' + the freshness marker carry the machine-readable detail.
    expect(res.statusCode).toBe(500)
    expect(res.payload).toMatchObject({
      ok: false,
      outcome: 'failed',
      reason: 'all_news_fetches_failed',
      stockCount: 2,
      trackedStocksSource: 'live-sync',
    })

    const putPaths = put.mock.calls.map((call) => call[0])
    // Destructive writes SKIPPED — last good feed/coverage not overwritten with an empty snapshot.
    expect(putPaths).not.toContain('news-feed/latest.json')
    expect(putPaths).not.toContain('news-feed/coverage/latest.json')
    // Freshness marker recorded as a FAILED attempt (server-health can surface the staleness).
    const markerCall = put.mock.calls.find((call) => call[0] === 'last-success-collect-news.json')
    expect(markerCall).toBeTruthy()
    expect(JSON.parse(markerCall[1])).toMatchObject({
      job: 'collect-news',
      lastAttemptStatus: 'failed',
    })
  })

  // RC2 (2026-07-13): a run where every stock's fetch SUCCEEDS but returns zero items ('no-news') is a
  // healthy empty fetch, NOT an outage. The handler must WRITE the feed+coverage and advance freshness
  // (produced:true → markCronSuccess). Guards against the outage detector over-triggering and burying
  // 'no news today' as a failure. Fail-on-old-inverse: if no-news were misrouted to the total-failure
  // branch, the feed write would be skipped and the marker would flip to 'failed' — both asserted below.
  it('RC2: writes the feed and marks SUCCESS when every stock returns no-news (empty but healthy fetch)', async () => {
    list.mockImplementation(async ({ prefix }) => {
      if (prefix === 'tracked-stocks/') {
        return { blobs: [{ pathname: 'tracked-stocks/me/latest.json' }] }
      }
      return { blobs: [] }
    })

    global.fetch.mockImplementation(async (url) => {
      if (String(url).includes('/api/blob-read')) {
        return createJsonFetchResponse({
          trackedStocks: [
            { code: '2330', name: '台積電', type: '股票' },
            { code: '2382', name: '廣達', type: '股票' },
          ],
        })
      }
      // Every Google News RSS fetch SUCCEEDS (ok:true) but returns an EMPTY channel → status 'no-news'
      // (not 'failed'). Primary + fallback both empty for each stock.
      return { ok: true, text: async () => buildRss([]) }
    })

    const req = createCronRequest()
    const res = createMockResponse()

    const pending = handler(req, res)
    await vi.runAllTimersAsync()
    await pending

    expect(res.statusCode).toBe(200)
    // Not routed to the outage/no-op branches — this is a normal successful run.
    expect(res.payload).toMatchObject({ ok: true, stockCount: 2 })
    expect(res.payload.outcome).toBeUndefined()

    const putPaths = put.mock.calls.map((call) => call[0])
    // The feed WAS written (no-news is real, publishable output — not skipped like a total outage).
    expect(putPaths).toContain('news-feed/latest.json')
    expect(putPaths).toContain('news-feed/coverage/latest.json')
    // Freshness marker advanced as a SUCCESSFUL attempt (produced:true → markCronSuccess).
    const markerCall = put.mock.calls.find((call) => call[0] === 'last-success-collect-news.json')
    expect(markerCall).toBeTruthy()
    expect(JSON.parse(markerCall[1])).toMatchObject({
      job: 'collect-news',
      lastAttemptStatus: 'success',
    })
  })

  // RC2 (2026-07-13): if the handler THROWS before the feed logic (e.g. the tracked-stocks blob list
  // rejects), the run produced nothing. The catch must markCronOutcome(produced:false) → markCronFailure,
  // recording lastAttemptStatus:'failed' (preserving prior lastSuccessAt) instead of leaving a stale-green
  // marker, and respond 500. Fail-on-old: the pre-RC2 catch wrote NO marker at all, so the 'failed' marker
  // assertion can only pass on the new code.
  it('RC2: marks FAILURE and returns 500 when loadNewsTrackedStocks throws (handler exception path)', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    // Reject the tracked-stocks blob listing → readPidScopedTrackedStocksBlobs → listAllBlobs throws
    // (uncaught) → loadNewsTrackedStocks throws → handler try → catch. Other prefixes (active-portfolio
    // registry AND the last-success marker read in markCronFailure) resolve to an empty list so the
    // failure marker write still happens.
    list.mockImplementation(async ({ prefix }) => {
      if (prefix === 'tracked-stocks/') {
        throw new Error('tracked-stocks list boom')
      }
      return { blobs: [] }
    })

    const req = createCronRequest()
    const res = createMockResponse()

    const pending = handler(req, res)
    await vi.runAllTimersAsync()
    await pending

    expect(res.statusCode).toBe(500)
    // No feed/coverage writes on the exception path.
    const putPaths = put.mock.calls.map((call) => call[0])
    expect(putPaths).not.toContain('news-feed/latest.json')
    expect(putPaths).not.toContain('news-feed/coverage/latest.json')
    // Freshness marker recorded as a FAILED attempt from the catch block.
    const markerCall = put.mock.calls.find((call) => call[0] === 'last-success-collect-news.json')
    expect(markerCall).toBeTruthy()
    expect(JSON.parse(markerCall[1])).toMatchObject({
      job: 'collect-news',
      lastAttemptStatus: 'failed',
    })

    errorSpy.mockRestore()
  })

  it('writes a last-success marker and warns when the previous weekday run is late', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})

    list.mockImplementation(async ({ prefix }) => {
      if (prefix === 'last-success-collect-news.json') {
        return {
          blobs: [
            {
              pathname: 'last-success-collect-news.json',
              url: 'https://blob.test/last-success-collect-news.json',
            },
          ],
        }
      }
      return { blobs: [] }
    })

    global.fetch.mockImplementation(async (url) => {
      if (String(url).includes('last-success-collect-news.json')) {
        return {
          ok: true,
          text: async () =>
            JSON.stringify({
              job: 'collect-news',
              lastSuccessAt: '2026-04-10T02:00:00.000Z',
            }),
        }
      }
      return {
        ok: true,
        text: async () => SAMPLE_RSS,
      }
    })

    const req = createCronRequest()
    const res = createMockResponse()

    const pending = handler(req, res)
    await vi.runAllTimersAsync()
    await pending

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      ok: true,
    })
    expect(put).toHaveBeenNthCalledWith(
      1,
      'news-feed/latest.json',
      expect.any(String),
      expect.objectContaining({
        token: 'blob-token',
      })
    )
    expect(put).toHaveBeenNthCalledWith(
      2,
      'news-feed/coverage/latest.json',
      expect.any(String),
      expect.objectContaining({
        token: 'blob-token',
      })
    )
    expect(put).toHaveBeenNthCalledWith(
      3,
      'last-success-collect-news.json',
      expect.any(String),
      expect.objectContaining({
        token: 'blob-token',
        addRandomSuffix: false,
        allowOverwrite: true,
        access: 'public',
        contentType: 'application/json',
      })
    )
    expect(JSON.parse(put.mock.calls[2][1])).toMatchObject({
      job: 'collect-news',
      lateness: {
        late: true,
        elapsedWeekdays: 2,
        previousSuccessAt: '2026-04-10T02:00:00.000Z',
      },
    })
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('lateness alert for collect-news: 2 weekday gaps')
    )
    infoSpy.mockRestore()
    warnSpy.mockRestore()
  })

  it('uses VM tracked-stocks instead of seed holdings when the cron runs', async () => {
    list.mockImplementation(async ({ prefix }) => {
      if (prefix === 'tracked-stocks/') {
        return {
          blobs: [
            {
              pathname: 'tracked-stocks/me/latest.json',
              uploadedAt: '2026-04-14T01:00:00.000Z',
            },
          ],
        }
      }
      return { blobs: [] }
    })

    global.fetch.mockImplementation(async (url) => {
      const href = String(url)
      if (href.includes('/api/blob-read')) {
        return createJsonFetchResponse({
          portfolioId: 'me',
          trackedStocks: [
            { code: '2330', name: '台積電', type: '股票' },
            { code: '00637L', name: '元大滬深正2', type: 'ETF' },
          ],
          lastSyncedAt: '2026-04-14T01:00:00.000Z',
        })
      }

      return {
        ok: true,
        text: async () => SAMPLE_RSS,
      }
    })

    const req = createCronRequest()
    const res = createMockResponse()

    const pending = handler(req, res)
    await vi.runAllTimersAsync()
    await pending

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      ok: true,
      stockCount: 1,
      trackedStocksSource: 'live-sync',
    })
    const writtenFeed = JSON.parse(put.mock.calls[0][1])
    expect(writtenFeed).toMatchObject({
      stockCount: 1,
      trackedStocksSource: 'live-sync',
      trackedStocksSyncedAt: '2026-04-14T01:00:00.000Z',
    })
    expect(writtenFeed.items[0].relatedStocks).toEqual([{ code: '2330', name: '台積電' }])
  })

  it('does not fall back to seed news when live tracked-stocks are only non-company instruments', async () => {
    list.mockImplementation(async ({ prefix }) => {
      if (prefix === 'tracked-stocks/') {
        return { blobs: [{ pathname: 'tracked-stocks/me/latest.json' }] }
      }
      return { blobs: [] }
    })

    global.fetch.mockImplementation(async (url) => {
      if (String(url).includes('/api/blob-read')) {
        return createJsonFetchResponse({
          trackedStocks: [{ code: '00637L', name: '元大滬深正2', type: 'ETF' }],
        })
      }
      throw new Error('stock news should not be fetched')
    })

    const req = createCronRequest()
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    // RC2 no-op: an all-excluded universe (only ETF/warrants — nothing fetchable) is neither fresh output
    // nor an outage. The handler must NOT clobber the last good feed with an empty one and must NOT touch
    // the freshness marker. Fail-on-old: the prior behavior wrote an empty feed (put.mock.calls[0]).
    expect(res.payload).toMatchObject({
      ok: true,
      outcome: 'noop',
      reason: 'no_fetchable_stocks',
      stockCount: 0,
      trackedStocksSource: 'live-sync',
    })
    const putPaths = put.mock.calls.map((call) => call[0])
    expect(putPaths).not.toContain('news-feed/latest.json')
    expect(putPaths).not.toContain('news-feed/coverage/latest.json')
    expect(putPaths).not.toContain('last-success-collect-news.json')
  })

  // Data-source charter PR #2 (2026-05-24): observability for Google News
  // cron failures. Pre-PR-#2 a fetch failure here propagated silently
  // (no silent-drop log entry, no structured signal for engineers to
  // diagnose "資料缺失" complaints). Verify the new instrumentation fires.
  it('PR #2 · records silent-drop entry when fetchStockNews catches a fetch failure', async () => {
    recordSilentDrop.mockClear()

    // Force the upstream fetch to throw — exercises the outer catch.
    const failingFetch = vi.fn().mockRejectedValue(new Error('upstream down'))

    const result = await fetchStockNews(
      { code: '2330', name: '台積電' },
      { fetchImpl: failingFetch, now: Date.parse('2026-05-24T08:00:00Z') }
    )

    expect(result.status).toBe('failed')
    expect(result.error).toContain('upstream down')

    // Silent-drop entry was recorded with correct context + dataset + code
    expect(recordSilentDrop).toHaveBeenCalledTimes(1)
    const call = recordSilentDrop.mock.calls[0][0]
    expect(call.context).toBe('collect-news.fetchStockNews')
    expect(call.source).toBe('google-news')
    expect(call.reason).toBe('news-network')
    expect(call.dataset).toBe('google-news')
    expect(call.code).toBe('2330')
    expect(call.attempts).toBe(2)
    expect(call.error).toBeInstanceOf(Error)
    expect(recordSilentDrop.mock.calls[0][1]).toEqual({ quiet: true })
  })
})
