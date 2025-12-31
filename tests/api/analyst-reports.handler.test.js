import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const callAiRaw = vi.fn()
const callGeminiGrounded = vi.fn()
const ensureAiConfigured = vi.fn()
const extractGeminiText = vi.fn()
const collectCmoneyNotes = vi.fn()
const fetchCnyesAggregate = vi.fn()

vi.mock('../../api/_lib/ai-provider.js', async () => {
  const actual = await import('../../api/_lib/ai-provider.js')
  return {
    ...actual,
    callAiRaw,
    callGeminiGrounded,
    ensureAiConfigured,
    extractGeminiText,
  }
})

vi.mock('../../api/cmoney-notes.js', async () => {
  const actual = await import('../../api/cmoney-notes.js')
  return {
    ...actual,
    collectCmoneyNotes,
  }
})

vi.mock('../../api/_lib/cnyes-target-price.js', async () => {
  const actual = await import('../../api/_lib/cnyes-target-price.js')
  return {
    ...actual,
    fetchCnyesAggregate,
  }
})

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

async function serveCompletedWorkerResult(items) {
  process.env.BRIDGE_BASE_URL = 'https://vm.example'
  process.env.BRIDGE_INTERNAL_TOKEN = 'test-token'
  global.fetch.mockResolvedValue({
    ok: true,
    json: async () => ({ status: 'completed', result: { items } }),
  })
  const { default: handler } = await import('../../api/analyst-reports.js')
  const res = createMockResponse()
  await handler(
    { method: 'POST', query: { refresh: '1' }, body: { code: 'SYNTH', name: 'Synthetic' } },
    res
  )
  return res
}

describe('api/analyst-reports handler', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    global.fetch = vi.fn()
    ensureAiConfigured.mockReturnValue({ provider: 'anthropic' })
    extractGeminiText.mockReturnValue('')
    collectCmoneyNotes.mockResolvedValue({ reports: [], aggregate: null, source: 'cmoney' })
    fetchCnyesAggregate.mockResolvedValue({
      source: 'cnyes',
      aggregate: null,
      reason: 'no_target_data',
    })
    delete process.env.USE_GEMINI_GROUNDING
    delete process.env.USE_CMONEY_NOTES
  })

  afterEach(() => {
    global.fetch = originalFetch
    delete process.env.USE_GEMINI_GROUNDING
    delete process.env.USE_CMONEY_NOTES
    delete process.env.BRIDGE_BASE_URL
    delete process.env.BRIDGE_INTERNAL_TOKEN
  })

  it('RC1: returns 503 (retry-later) when the VM refresh is still processing — not a local-fallback duplicate', async () => {
    process.env.BRIDGE_BASE_URL = 'https://vm.example'
    process.env.BRIDGE_INTERNAL_TOKEN = 'test-token'
    // The submit enqueue times out → triggerVmRefresh marks it vmStillRunning (the VM may still be running the
    // job). The handler must return 503 (so cron consumers skip and the browser retries), NOT run the local
    // pipeline (which would duplicate the provider work) and NOT a 2xx a consumer would persist as fresh.
    global.fetch.mockRejectedValue(Object.assign(new Error('aborted'), { name: 'TimeoutError' }))

    const { default: handler } = await import('../../api/analyst-reports.js')
    const req = { method: 'POST', query: { refresh: '1' }, body: { code: '2330', name: '台積電' } }
    const res = createMockResponse()

    await handler(req, res)

    // Fail-on-old: a VM error used to run the local pipeline and return 200 (duplicate). Now it is a 503.
    expect(res.statusCode).toBe(503)
    expect(res.payload).toMatchObject({ status: 'vm-processing' })
    expect(res.headers['Retry-After']).toBe('30')
    expect(callGeminiGrounded).not.toHaveBeenCalled()
  })

  it('uses grounded Gemini results when valid target rows exist', async () => {
    process.env.USE_GEMINI_GROUNDING = '1'
    extractGeminiText.mockReturnValue(
      '{"reports":[{"firm":"凱基投顧","target":1680,"stance":"outperform","date":"2026-04-15","source_url":"https://example.com/kgi","evidence":"凱基投顧給 1680 元"}]}'
    )

    const { default: handler } = await import('../../api/analyst-reports.js')
    const req = { method: 'POST', body: { code: '3491', name: '昇達科' } }
    const res = createMockResponse()

    await handler(req, res)

    expect(callGeminiGrounded).toHaveBeenCalledTimes(1)
    expect(global.fetch).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(200)
    expect(res.headers['x-target-price-source']).toBe('gemini')
    expect(res.headers['x-target-price-count']).toBe('1')
    expect(res.payload).toMatchObject({
      targetPriceSource: 'gemini',
      targetPriceCount: 1,
      items: [
        expect.objectContaining({
          firm: '凱基投顧',
          target: 1680,
          targetType: 'price-target',
          url: 'https://example.com/kgi',
          date: null,
          rawReportDate: '2026-04-15',
          provenance: { evidenceKind: 'unknown', ingestionChannel: 'gemini' },
        }),
      ],
    })
  })

  it('clears legacy article dates on a completed worker response before the portfolio writes it', async () => {
    const res = await serveCompletedWorkerResult([
      {
        id: 'legacy-note',
        title: 'Example target',
        firm: 'Example Research',
        target: 120,
        targetType: 'price-target',
        url: 'https://example.test/legacy-note',
        date: '2026-10-11',
        publishedAt: '2026-10-11',
        tags: ['cmoney-merged'],
      },
    ])
    const { buildAnalystTargetUpserts } = await import('../../src/lib/reportRefreshRuntime.js')

    expect(res.statusCode).toBe(200)
    expect(callAiRaw).not.toHaveBeenCalled()
    expect(buildAnalystTargetUpserts('SYNTH', res.payload.items)).toMatchObject([
      {
        id: 'legacy-note',
        target: 120,
        date: null,
        publishedAt: '2026-10-11',
        sourceUrl: 'https://example.test/legacy-note',
        provenance: { evidenceKind: 'unknown', ingestionChannel: 'cmoney' },
      },
    ])
  })

  it.each([
    {
      description: 'a worker update date',
      fields: { url: 'https://example.test/news', date: '2026-10-11', updatedAt: '2026-10-11' },
      source: 'https://example.test/news',
    },
    {
      description: 'a double-protocol URL',
      fields: { url: 'https://https://example.test/news', reportDate: '2026-10-11' },
      source: '',
    },
    {
      description: 'a double-protocol URL with a document ID',
      fields: {
        url: 'https://https://example.test/news',
        reportDate: '2026-10-11',
        sourceDocumentId: 'fixture-document-001',
      },
      source: 'fixture-document-001',
    },
    ...[
      ['an unrecognized source', {}],
      ['an analyst-reports source', { provenance: { ingestionChannel: 'analyst-reports' } }],
      ['an RSS source', { tags: ['rss-merged'] }],
      ['a CMoney source', { tags: ['cmoney-merged'] }],
      ['a Gemini source', { tags: ['gemini-merged'] }],
    ].map(([description, marker]) => ({
      description,
      fields: {
        ...marker,
        url: 'https://example.test/news',
        reportDate: '2026-10-11',
        publishedAt: '2026-10-11',
        updatedAt: '2026-10-11',
      },
      source: 'https://example.test/news',
    })),
  ])(
    'keeps $description from conflicting with an owner-attested report',
    async ({ fields, source }) => {
      const res = await serveCompletedWorkerResult([
        {
          id: 'updated-feed-item',
          title: 'Example target',
          firm: 'Example Research',
          target: 120,
          targetType: 'price-target',
          ...fields,
        },
      ])
      const { buildAnalystTargetUpserts, mergeAnalystReportBatchStore } =
        await import('../../src/lib/reportRefreshRuntime.js')
      const { createTargetReportStore } = await import('../../src/lib/targetReportMerge.js')
      const { readTargetEligibility } = await import('../../src/lib/targetEligibility.js')
      const { buildOwnerTargetReport } = await import('../../src/lib/ownerTargetReport.js')
      const today = '2026-10-12'
      const code = 'SYNTH'
      const { row } = buildOwnerTargetReport(
        {
          code,
          firm: 'Example Research',
          target: 140,
          date: '2026-10-11',
          sourceUrl: 'https://example.test/primary-report',
        },
        { today }
      )
      const store = createTargetReportStore({})
      expect(store.commitBatch([row]).status).toBe('saved')

      expect(res.statusCode).toBe(200)
      const { incomingItems } = mergeAnalystReportBatchStore(null, code, res.payload)
      const result = store.commitBatch(buildAnalystTargetUpserts(code, incomingItems))
      expect(result).toMatchObject({ status: 'saved', committedCount: 1, conflicts: [] })
      expect(res.payload.items[0]).toMatchObject({ date: null, rawReportDate: '2026-10-11' })
      expect(res.payload.items[0]).not.toHaveProperty('reportDate')
      if (fields.publishedAt) expect(res.payload.items[0].publishedAt).toBe('2026-10-11')
      const targets = store.getState()[code].reports
      const { rows, contributions } = readTargetEligibility({ code, targets }, { today })
      expect(rows).toHaveLength(2)
      expect(rows[1]).toMatchObject({ value: 120, date: null, dateStatus: 'unknown', source })
      expect(contributions.map((entry) => entry.value)).toEqual([140])
    }
  )

  // #1105: the feed's publish instant is printed as its Taipei calendar day whatever the
  // process TZ. 2026-09-27 16:30 UTC is 2026-09-28 00:30 in Taipei.
  it.each([
    ['UTC', 0],
    ['Asia/Taipei', -480],
    ['America/Los_Angeles', 480],
  ])('prints an RSS publish date on the Taipei calendar under process TZ %s', async (tz, offset) => {
    vi.stubEnv('TZ', tz)
    try {
      expect(new Date(Date.UTC(1970, 0, 1)).getTimezoneOffset()).toBe(offset)
      callAiRaw.mockResolvedValue({
        content: [
          {
            type: 'text',
            text: '{"items":[{"id":"rss-1","summary":"券商上修目標價","target":980,"targetType":"price-target","targetEvidence":"目標價 980 元","firm":"元大投顧"}]}',
          },
        ],
      })
      global.fetch.mockResolvedValue({
        ok: true,
        text: async () =>
          `<?xml version="1.0" encoding="UTF-8"?><rss><channel>
            <item>
              <title>3491 昇達科 目標價上修至 980 元</title>
              <link>https://example.com/rss-1</link>
              <pubDate>Sun, 27 Sep 2026 16:30:00 GMT</pubDate>
              <description>元大投顧看好昇達科，目標價 980 元</description>
              <source>經濟日報</source>
            </item>
          </channel></rss>`,
      })

      const { default: handler } = await import('../../api/analyst-reports.js')
      const res = createMockResponse()
      await handler({ method: 'POST', body: { code: '3491', name: '昇達科' } }, res)

      expect(res.statusCode).toBe(200)
      expect(res.payload.items).toHaveLength(1)
      expect(res.payload.items[0].publishedAt).toBe('2026/9/28')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('falls back to RSS extraction when grounded Gemini returns no valid rows', async () => {
    process.env.USE_GEMINI_GROUNDING = '1'
    extractGeminiText.mockReturnValue('{"reports":[]}')
    callAiRaw.mockResolvedValue({
      content: [
        {
          type: 'text',
          text: '{"items":[{"id":"rss-1","summary":"券商上修目標價","target":980,"targetType":"price-target","targetEvidence":"目標價 980 元","firm":"元大投顧","stance":"bullish","tags":["投顧"],"confidence":0.92}]}',
        },
      ],
    })
    global.fetch.mockResolvedValue({
      ok: true,
      text: async () =>
        `<?xml version="1.0" encoding="UTF-8"?><rss><channel>
          <item>
            <title>3491 昇達科 目標價上修至 980 元</title>
            <link>https://example.com/rss-1</link>
            <pubDate>Wed, 15 Apr 2026 01:00:00 GMT</pubDate>
            <description>元大投顧看好昇達科，目標價 980 元</description>
            <source>經濟日報</source>
          </item>
        </channel></rss>`,
    })

    const { default: handler } = await import('../../api/analyst-reports.js')
    const req = { method: 'POST', body: { code: '3491', name: '昇達科' } }
    const res = createMockResponse()

    await handler(req, res)

    expect(callGeminiGrounded).toHaveBeenCalledTimes(1)
    expect(callAiRaw).toHaveBeenCalledTimes(1)
    expect(global.fetch).toHaveBeenCalled()
    expect(res.headers['x-target-price-source']).toBe('rss')
    expect(res.headers['x-target-price-count']).toBe('1')
    expect(res.payload).toMatchObject({
      targetPriceSource: 'rss',
      targetPriceCount: 1,
      items: [
        expect.objectContaining({
          target: 980,
          targetType: 'price-target',
          url: 'https://example.com/rss-1',
        }),
      ],
    })
  })

  it('appends cnyes aggregate into a successful RSS payload', async () => {
    extractGeminiText.mockReturnValue('{"reports":[]}')
    callAiRaw.mockResolvedValue({
      content: [
        {
          type: 'text',
          text: '{"items":[{"id":"rss-1","summary":"券商上修目標價","target":2288,"targetType":"price-target","targetEvidence":"目標價 2288 元","firm":"摩根士丹利","stance":"bullish","tags":["投顧"],"confidence":0.92}]}',
        },
      ],
    })
    global.fetch.mockResolvedValue({
      ok: true,
      text: async () =>
        `<?xml version="1.0" encoding="UTF-8"?><rss><channel>
          <item>
            <title>2330 台積電 目標價上修至 2288 元</title>
            <link>https://example.com/rss-1</link>
            <pubDate>Wed, 15 Apr 2026 01:00:00 GMT</pubDate>
            <description>摩根士丹利看好台積電，目標價 2288 元</description>
            <source>經濟日報</source>
          </item>
        </channel></rss>`,
    })
    fetchCnyesAggregate.mockResolvedValue({
      source: 'cnyes',
      aggregate: {
        medianTarget: 2352.5,
        meanTarget: 2390.17,
        min: 1900,
        max: 3030,
        firmsCount: 36,
        numEst: 36,
        rateDate: '2026-04-13',
      },
      rawHtml: null,
    })

    const { default: handler } = await import('../../api/analyst-reports.js')
    const req = { method: 'POST', body: { code: '2330', name: '台積電' } }
    const res = createMockResponse()

    await handler(req, res)

    expect(res.headers['x-target-price-source']).toBe('rss')
    expect(res.headers['x-target-price-count']).toBe('1')
    expect(res.payload).toMatchObject({
      targetPriceSource: 'rss',
      targetPriceCount: 1,
      aggregate: {
        medianTarget: 2352.5,
        firmsCount: 36,
      },
      items: [
        expect.objectContaining({
          target: 2288,
          targetType: 'price-target',
        }),
        expect.objectContaining({
          source: 'cnyes_aggregate',
          targetType: 'aggregate',
          aggregate: expect.objectContaining({
            medianTarget: 2352.5,
            firmsCount: 36,
          }),
        }),
      ],
    })
  })

  it('falls back to CMoney notes when Gemini and RSS both return no target rows', async () => {
    process.env.USE_CMONEY_NOTES = '1'
    extractGeminiText.mockReturnValue('{"reports":[]}')
    callAiRaw.mockResolvedValue({
      content: [
        {
          type: 'text',
          text: '{"items":[{"id":"rss-1","summary":"沒有明確目標價","target":null,"targetType":"none","targetEvidence":"","firm":"","stance":"unknown","tags":["投顧"],"confidence":0.2}]}',
        },
      ],
    })
    global.fetch.mockResolvedValue({
      ok: true,
      text: async () =>
        `<?xml version="1.0" encoding="UTF-8"?><rss><channel>
          <item>
            <title>3491 昇達科 法說重點</title>
            <link>https://example.com/rss-1</link>
            <pubDate>Wed, 15 Apr 2026 01:00:00 GMT</pubDate>
            <description>只有法說摘要，沒有明確目標價</description>
            <source>經濟日報</source>
          </item>
        </channel></rss>`,
    })
    collectCmoneyNotes.mockResolvedValue({
      reports: [
        {
          firm: '元大投顧',
          target: 980,
          stance: 'buy',
          date: '2026-04-15',
          publishedAt: '2026-04-15',
          provenance: { evidenceKind: 'unknown', ingestionChannel: 'cmoney' },
          source_url: 'https://www.cmoney.tw/notes/note-detail.aspx?nid=1',
          evidence: '昇達科(3491)今日僅元大投顧發布績效評等報告，評價為看多，目標價為980元。',
        },
      ],
      aggregate: null,
      source: 'cmoney',
    })

    const { default: handler, runAnalystReportsPipeline } = await import(
      '../../api/analyst-reports.js'
    )
    const req = { method: 'POST', body: { code: '3491', name: '昇達科' } }
    const res = createMockResponse()

    await handler(req, res)

    expect(collectCmoneyNotes).toHaveBeenCalledTimes(1)
    expect(res.headers['x-target-price-source']).toBe('cmoney')
    expect(res.headers['x-target-price-count']).toBe('1')
    expect(res.payload).toMatchObject({
      targetPriceSource: 'cmoney',
      targetPriceCount: 1,
      items: [
        expect.objectContaining({
          firm: '元大投顧',
          target: 980,
          targetType: 'price-target',
          url: 'https://www.cmoney.tw/notes/note-detail.aspx?nid=1',
          date: null,
          rawReportDate: '2026-04-15',
          publishedAt: '2026-04-15',
          provenance: { evidenceKind: 'unknown', ingestionChannel: 'cmoney' },
        }),
      ],
    })
    const collected = await runAnalystReportsPipeline(req.body)
    expect(collected.items[0]).toMatchObject({ date: null, rawReportDate: '2026-04-15' })
  })

  it('falls back to cnyes aggregate when Gemini, RSS, and CMoney have no target rows', async () => {
    process.env.USE_CMONEY_NOTES = '1'
    extractGeminiText.mockReturnValue('{"reports":[]}')
    callAiRaw.mockResolvedValue({
      content: [
        {
          type: 'text',
          text: '{"items":[{"id":"rss-1","summary":"沒有明確目標價","target":null,"targetType":"none","targetEvidence":"","firm":"","stance":"unknown","tags":[],"confidence":0.2}]}',
        },
      ],
    })
    global.fetch.mockResolvedValue({
      ok: true,
      text: async () =>
        `<?xml version="1.0" encoding="UTF-8"?><rss><channel>
          <item>
            <title>2330 台積電 法說重點</title>
            <link>https://example.com/rss-1</link>
            <pubDate>Wed, 15 Apr 2026 01:00:00 GMT</pubDate>
            <description>只有法說摘要，沒有明確目標價</description>
            <source>經濟日報</source>
          </item>
        </channel></rss>`,
    })
    collectCmoneyNotes.mockResolvedValue({
      reports: [],
      aggregate: null,
      source: 'cmoney',
    })
    fetchCnyesAggregate.mockResolvedValue({
      source: 'cnyes',
      aggregate: {
        medianTarget: 2352.5,
        meanTarget: 2390.17,
        min: 1900,
        max: 3030,
        firmsCount: 36,
        numEst: 36,
        rateDate: '2026-04-13',
      },
      rawHtml: null,
    })

    const { default: handler } = await import('../../api/analyst-reports.js')
    const req = { method: 'POST', body: { code: '2330', name: '台積電' } }
    const res = createMockResponse()

    await handler(req, res)

    expect(fetchCnyesAggregate).toHaveBeenCalledTimes(1)
    expect(res.headers['x-target-price-source']).toBe('cnyes')
    expect(res.headers['x-target-price-count']).toBe('0')
    expect(res.payload).toMatchObject({
      targetPriceSource: 'cnyes',
      targetPriceCount: 0,
      aggregate: {
        medianTarget: 2352.5,
        meanTarget: 2390.17,
        firmsCount: 36,
        numEst: 36,
      },
      items: [
        expect.objectContaining({
          source: 'cnyes_aggregate',
          targetType: 'aggregate',
          aggregate: expect.objectContaining({
            medianTarget: 2352.5,
            meanTarget: 2390.17,
            firmsCount: 36,
          }),
        }),
      ],
    })
  })
})
