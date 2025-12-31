import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { readNewsFeed, headNewsFeed } = vi.hoisted(() => ({
  readNewsFeed: vi.fn(),
  headNewsFeed: vi.fn(),
}))

vi.mock('../../api/_lib/news-feed-store.js', () => ({
  readNewsFeed,
  headNewsFeed,
}))

function createMockResponse() {
  return {
    statusCode: 200,
    payload: null,
    headers: {},
    ended: false,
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
    end() {
      this.ended = true
    },
  }
}

describe('api/news-feed', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-15T10:00:45.215Z'))
    process.env.PUB_BLOB_READ_WRITE_TOKEN = 'blob-token'
    delete process.env.NEWS_SOURCE_QUALITY_MODE
  })

  afterEach(() => {
    vi.useRealTimers()
    delete process.env.PUB_BLOB_READ_WRITE_TOKEN
    delete process.env.NEWS_SOURCE_QUALITY_MODE
  })

  it('reads the latest feed directly from blob storage', async () => {
    readNewsFeed.mockResolvedValue({
      items: [
        {
          title: '台積電法說會前市場觀望',
          pubDate: '2026-04-15T08:00:00.000Z',
          relatedStocks: [{ code: '2330', name: '台積電' }],
        },
        {
          title: '聯發科 5G 晶片出貨增溫',
          pubDate: '2026-04-14T08:00:00.000Z',
          relatedStocks: [{ code: '2454', name: '聯發科' }],
        },
      ],
      collectedAt: '2026-04-15T10:00:45.215Z',
    })

    const { default: handler } = await import('../../api/news-feed.js')
    const req = { method: 'GET', query: { codes: '2330', days: '3' } }
    const res = createMockResponse()

    await handler(req, res)

    expect(readNewsFeed).toHaveBeenCalledWith({ token: 'blob-token' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['Cache-Control']).toBe('public, max-age=60, s-maxage=60')
    expect(res.payload).toMatchObject({
      collectedAt: '2026-04-15T10:00:45.215Z',
      qualityPolicyMode: 'off',
    })
    expect(res.payload.items).toHaveLength(1)
    expect(res.payload.items[0].relatedStocks[0].code).toBe('2330')
  })

  it('B12b #70 dedupes legacy stored tracking variants and preserves merged stock identity', async () => {
    readNewsFeed.mockResolvedValue({
      items: [
        {
          title: 'AI 伺服器供應鏈新聞',
          link: 'https://udn.com/news/story/7240/1234',
          pubDate: '2026-04-15T08:00:00.000Z',
          relatedStocks: [{ code: '2330', name: '台積電' }],
        },
        {
          title: 'AI 伺服器供應鏈新聞（廣達）',
          link: 'http://udn.com/NEWS/STORY/7240/1234/?stock=2382&utm_source=quanta',
          pubDate: '2026-04-15T08:00:00.000Z',
          relatedStocks: [{ code: '2382', name: '廣達' }],
        },
      ],
      collectedAt: '2026-04-15T10:00:45.215Z',
    })

    const { default: handler } = await import('../../api/news-feed.js')
    const req = { method: 'GET', query: { codes: '2330,2382', days: '3' } }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.items).toHaveLength(1)
    expect(res.payload.items[0].relatedStocks.map((stock) => stock.code).sort()).toEqual([
      '2330',
      '2382',
    ])
    expect(res.payload.items[0]).toMatchObject({
      itemType: 'news',
      recordType: 'news',
    })
  })

  it('returns an empty feed when the blob does not exist', async () => {
    readNewsFeed.mockResolvedValue(null)

    const { default: handler } = await import('../../api/news-feed.js')
    const req = { method: 'GET', query: {} }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toEqual({ items: [], collectedAt: null, qualityPolicyMode: 'off' })
  })

  it('degrades to an empty feed when blob credentials are unavailable', async () => {
    delete process.env.PUB_BLOB_READ_WRITE_TOKEN

    const { default: handler } = await import('../../api/news-feed.js')
    const req = { method: 'GET', query: { codes: '2330', days: '3' } }
    const res = createMockResponse()

    await handler(req, res)

    expect(readNewsFeed).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(200)
    expect(res.payload).toEqual({
      items: [],
      collectedAt: null,
      degradedReason: 'blob-token-missing',
      qualityPolicyMode: 'off',
    })
  })

  it('stamps qualityPolicyMode from NEWS_SOURCE_QUALITY_MODE', async () => {
    process.env.NEWS_SOURCE_QUALITY_MODE = 'enforce'
    readNewsFeed.mockResolvedValue({
      items: [],
      collectedAt: '2026-04-15T10:00:45.215Z',
    })

    const { default: handler } = await import('../../api/news-feed.js')
    const req = { method: 'GET', query: {} }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.payload).toMatchObject({
      qualityPolicyMode: 'enforce',
    })
  })

  it('passes market-context items through scoped stock filtering', async () => {
    readNewsFeed.mockResolvedValue({
      items: [
        {
          title: '央行利率決議牽動台股資金面',
          pubDate: '2026-04-15T08:00:00.000Z',
          relatedStocks: [],
          marketContext: true,
        },
        {
          title: '聯發科 5G 晶片出貨增溫',
          pubDate: '2026-04-15T08:00:00.000Z',
          relatedStocks: [{ code: '2454', name: '聯發科' }],
        },
      ],
      coverage: {
        byStock: {
          2330: { itemCount: 0, emptyReason: null },
          2454: { itemCount: 1, emptyReason: null },
        },
      },
      collectedAt: '2026-04-15T10:00:45.215Z',
    })

    const { default: handler } = await import('../../api/news-feed.js')
    const req = { method: 'GET', query: { codes: '2330', days: '3' } }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.items).toHaveLength(1)
    expect(res.payload.items[0]).toMatchObject({
      title: '央行利率決議牽動台股資金面',
      marketContext: true,
    })
    expect(Object.keys(res.payload.coverage.byStock)).toEqual(['2330'])
  })

  it('stamps window-filtered-out when scoped stock items are outside the requested window', async () => {
    const storedFeed = {
      items: [
        {
          title: '台積電 10 天前新聞',
          pubDate: '2026-04-05T08:00:00.000Z',
          relatedStocks: [{ code: '2330', name: '台積電' }],
        },
      ],
      coverage: {
        byStock: {
          2330: { itemCount: 1, emptyReason: null },
        },
      },
      collectedAt: '2026-04-15T10:00:45.215Z',
    }
    readNewsFeed.mockResolvedValue(storedFeed)

    const { default: handler } = await import('../../api/news-feed.js')
    const req = { method: 'GET', query: { codes: '2330', days: '3' } }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.items).toEqual([])
    expect(res.payload.coverage.byStock['2330']).toMatchObject({
      itemCount: 1,
      emptyReason: 'window-filtered-out',
    })
    expect(storedFeed.coverage.byStock['2330'].emptyReason).toBeNull()
  })

  it('#1084 fails closed on a legacy persisted row: no-news + rawItemCount > 0 + no reason → coverage-inconsistent', async () => {
    const storedFeed = {
      items: [],
      coverage: {
        byStock: {
          2330: { status: 'no-news', itemCount: 0, rawItemCount: 2, emptyReason: null },
          2454: {
            status: 'no-news',
            itemCount: 0,
            rawItemCount: 0,
            emptyReason: 'no-google-results',
          },
          2382: {
            status: 'no-news',
            itemCount: 0,
            rawItemCount: 3,
            emptyReason: 'all-hard-filtered',
          },
        },
      },
      collectedAt: '2026-04-15T10:00:45.215Z',
    }
    readNewsFeed.mockResolvedValue(storedFeed)

    const { default: handler } = await import('../../api/news-feed.js')
    const req = { method: 'GET', query: { codes: '2330,2454,2382', days: '8' } }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.coverage.byStock['2330']).toMatchObject({
      emptyReason: 'coverage-inconsistent',
    })
    expect(res.payload.coverage.byStock['2454']).toMatchObject({ emptyReason: 'no-google-results' })
    expect(res.payload.coverage.byStock['2382']).toMatchObject({ emptyReason: 'all-hard-filtered' })
    expect(storedFeed.coverage.byStock['2330'].emptyReason).toBeNull()
  })

  // Codex R6 on #1111: the stored artifact's items are the ground truth. A legacy
  // row whose `itemCount` is missing or 0 must not be stamped `coverage-inconsistent`
  // while the feed still holds an article for that code, and the same out-of-window
  // article must yield `window-filtered-out` for both legacy shapes.
  describe.each([
    ['missing', {}],
    ['0', { itemCount: 0 }],
  ])(
    '#1084 legacy row with itemCount %s is judged by the artifact items',
    (_label, itemCountShape) => {
      function buildLegacyRow() {
        return { status: 'no-news', rawItemCount: 2, emptyReason: null, ...itemCountShape }
      }

      it('keeps an in-window article and carries no empty reason', async () => {
        const storedFeed = {
          items: [
            {
              title: '台積電 一小時前新聞',
              pubDate: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
              relatedStocks: [{ code: '2330', name: '台積電' }],
            },
          ],
          coverage: { byStock: { 2330: buildLegacyRow() } },
          collectedAt: '2026-04-15T10:00:45.215Z',
        }
        readNewsFeed.mockResolvedValue(storedFeed)

        const { default: handler } = await import('../../api/news-feed.js')
        const res = createMockResponse()
        await handler({ method: 'GET', query: { codes: '2330', days: '8' } }, res)

        expect(res.statusCode).toBe(200)
        expect(res.payload.items).toHaveLength(1)
        expect(res.payload.coverage.byStock['2330'].emptyReason).toBeNull()
        expect(storedFeed.coverage.byStock['2330'].emptyReason).toBeNull()
      })

      it('stamps window-filtered-out (not coverage-inconsistent) for an out-of-window article', async () => {
        const storedFeed = {
          items: [
            {
              title: '台積電 10 天前新聞',
              pubDate: '2026-04-05T08:00:00.000Z',
              relatedStocks: [{ code: '2330', name: '台積電' }],
            },
          ],
          coverage: { byStock: { 2330: buildLegacyRow() } },
          collectedAt: '2026-04-15T10:00:45.215Z',
        }
        readNewsFeed.mockResolvedValue(storedFeed)

        const { default: handler } = await import('../../api/news-feed.js')
        const res = createMockResponse()
        await handler({ method: 'GET', query: { codes: '2330', days: '3' } }, res)

        expect(res.statusCode).toBe(200)
        expect(res.payload.items).toEqual([])
        expect(res.payload.coverage.byStock['2330'].emptyReason).toBe('window-filtered-out')
        expect(storedFeed.coverage.byStock['2330'].emptyReason).toBeNull()
      })

      it('still fails closed to coverage-inconsistent when the artifact truly has no item for the code', async () => {
        const storedFeed = {
          items: [
            {
              title: '聯發科 一小時前新聞',
              pubDate: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
              relatedStocks: [{ code: '2454', name: '聯發科' }],
            },
          ],
          coverage: {
            byStock: { 2330: buildLegacyRow(), 2454: { itemCount: 1, emptyReason: null } },
          },
          collectedAt: '2026-04-15T10:00:45.215Z',
        }
        readNewsFeed.mockResolvedValue(storedFeed)

        const { default: handler } = await import('../../api/news-feed.js')
        const res = createMockResponse()
        await handler({ method: 'GET', query: { codes: '2330,2454', days: '8' } }, res)

        expect(res.statusCode).toBe(200)
        expect(res.payload.coverage.byStock['2330'].emptyReason).toBe('coverage-inconsistent')
        expect(res.payload.coverage.byStock['2454'].emptyReason).toBeNull()
        expect(storedFeed.coverage.byStock['2330'].emptyReason).toBeNull()
      })
    }
  )

  it.each([
    ['request testa', 'testa'],
    ['request TESTA', 'TESTA'],
  ])(
    'matches items, counts and coverage by the canonical stock code (producer-reachable TESTA / testa mismatch, %s)',
    async (_label, requestCode) => {
      // The producer dedupes related stocks case-insensitively and keeps the
      // first casing, so a tracked `testa` coverage row can point at an artifact
      // item tagged `TESTA` (Codex R8 on #1111). Case-sensitive matching dropped
      // the item and then stamped the row `coverage-inconsistent`.
      const storedFeed = {
        items: [
          {
            title: '測試甲 一小時前新聞',
            pubDate: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
            relatedStocks: [{ code: 'TESTA', name: '測試甲' }],
          },
        ],
        coverage: {
          byStock: {
            TESTA: { status: 'no-news', rawItemCount: 2, emptyReason: null },
            testa: { status: 'no-news', rawItemCount: 2, emptyReason: null },
          },
        },
        collectedAt: '2026-04-15T10:00:45.215Z',
      }
      readNewsFeed.mockResolvedValue(storedFeed)

      const { default: handler } = await import('../../api/news-feed.js')
      const res = createMockResponse()
      await handler({ method: 'GET', query: { codes: requestCode, days: '8' } }, res)

      expect(res.statusCode).toBe(200)
      expect(res.payload.items).toHaveLength(1)
      // Both casings of the coverage key resolve to the same canonical code, so
      // both rows survive the request filter and neither is stamped.
      expect(Object.keys(res.payload.coverage.byStock).sort()).toEqual(['TESTA', 'testa'])
      expect(res.payload.coverage.byStock.TESTA.emptyReason).toBeNull()
      expect(res.payload.coverage.byStock.testa.emptyReason).toBeNull()
    }
  )

  it('#1081 keeps the producer cap-truncated reason: a stock the cap cut to zero is not relabelled window-filtered-out', async () => {
    const storedFeed = {
      items: [],
      coverage: {
        byStock: {
          2330: {
            itemCount: 5,
            retainedItemCount: 0,
            droppedByGlobalCapCount: 5,
            emptyReason: 'cap-truncated',
          },
        },
      },
      collectedAt: '2026-04-15T10:00:45.215Z',
    }
    readNewsFeed.mockResolvedValue(storedFeed)

    const { default: handler } = await import('../../api/news-feed.js')
    const req = { method: 'GET', query: { codes: '2330', days: '3' } }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.items).toEqual([])
    expect(res.payload.coverage.byStock['2330']).toMatchObject({
      itemCount: 5,
      retainedItemCount: 0,
      emptyReason: 'cap-truncated',
    })
  })

  it('does not fabricate window-filtered-out from a persisted itemCount when the artifact holds no item for the code', async () => {
    // The collector's `itemCount` is a fetch count; rows can be dropped before
    // the feed (hard filter, global cap). A code with itemCount 5 but no stored
    // item never had anything to filter out of the window (Codex R2 on #1112).
    const storedFeed = {
      items: [
        {
          title: '聯發科 一小時前新聞',
          pubDate: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
          relatedStocks: [{ code: '2454', name: '聯發科' }],
        },
      ],
      coverage: {
        byStock: {
          2330: { status: 'ok', itemCount: 5, rawItemCount: 5, emptyReason: null },
          2454: { itemCount: 1, emptyReason: null },
        },
      },
      collectedAt: '2026-04-15T10:00:45.215Z',
    }
    readNewsFeed.mockResolvedValue(storedFeed)

    const { default: handler } = await import('../../api/news-feed.js')
    const res = createMockResponse()
    await handler({ method: 'GET', query: { codes: '2330,2454', days: '8' } }, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.coverage.byStock['2330']).toMatchObject({ itemCount: 5, emptyReason: null })
    expect(res.payload.coverage.byStock['2454'].emptyReason).toBeNull()
  })

  it('defaults to 8-day window so collector cron lag does not empty the feed (audit 2026-05-18)', async () => {
    // Production observed: collectedAt 3+ days ago + 100 merged items, but
    // default 3-day cutoff stripped every item → items:[]. Default should
    // be 8 (aligned with IndustryNewsCard selector maxDayDelta=8).
    readNewsFeed.mockResolvedValue({
      items: [
        {
          title: '台積電 6 天前的舊聞',
          pubDate: '2026-04-09T08:00:00.000Z', // 6 days before mock time
          relatedStocks: [{ code: '2330', name: '台積電' }],
        },
        {
          title: '聯發科 9 天前的太舊新聞',
          pubDate: '2026-04-06T08:00:00.000Z', // 9 days before mock time
          relatedStocks: [{ code: '2454', name: '聯發科' }],
        },
      ],
      collectedAt: '2026-04-09T10:00:00.000Z',
    })

    const { default: handler } = await import('../../api/news-feed.js')
    // NO `days` param → must use new default (8) not old (3)
    const req = { method: 'GET', query: {} }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.items).toHaveLength(1)
    expect(res.payload.items[0].title).toContain('6 天前')
  })

  it('B12b #75 rejects days=-1 with 400 before reading the stored feed', async () => {
    const { default: handler } = await import('../../api/news-feed.js')
    const req = { method: 'GET', query: { days: '-1' } }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(400)
    expect(res.payload).toEqual({
      error: 'Invalid days',
      message: 'days must be a positive integer',
    })
    expect(readNewsFeed).not.toHaveBeenCalled()
  })

  it('B12b R2 clamps an oversized days query to the 365-day upper bound', async () => {
    readNewsFeed.mockResolvedValue({
      items: [
        {
          title: '365 日視窗內新聞',
          pubDate: '2025-04-16T10:00:45.215Z',
          relatedStocks: [{ code: '2330', name: '台積電' }],
        },
        {
          title: '超過 365 日新聞',
          pubDate: '2025-04-14T10:00:45.215Z',
          relatedStocks: [{ code: '2330', name: '台積電' }],
        },
      ],
      collectedAt: '2026-04-15T10:00:45.215Z',
    })

    const { default: handler } = await import('../../api/news-feed.js')
    const req = { method: 'GET', query: { days: '999999' } }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.items.map((item) => item.title)).toEqual(['365 日視窗內新聞'])
  })

  it('responds to HEAD for health checks', async () => {
    headNewsFeed.mockResolvedValue({
      pathname: 'news-feed/latest.json',
      url: 'https://blob.example/news-feed/latest.json',
    })

    const { default: handler } = await import('../../api/news-feed.js')
    const req = { method: 'HEAD', query: {} }
    const res = createMockResponse()

    await handler(req, res)

    expect(headNewsFeed).toHaveBeenCalledWith({ token: 'blob-token' })
    expect(res.statusCode).toBe(200)
    expect(res.ended).toBe(true)
  })

  it('keeps HEAD health checks green when blob credentials are unavailable', async () => {
    delete process.env.PUB_BLOB_READ_WRITE_TOKEN

    const { default: handler } = await import('../../api/news-feed.js')
    const req = { method: 'HEAD', query: {} }
    const res = createMockResponse()

    await handler(req, res)

    expect(headNewsFeed).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(200)
    expect(res.ended).toBe(true)
  })
})
