// @vitest-environment node
// #1066: every RSS source the analyst-reports collector polls leaves a visible record, so a dead source
// (404, 200-with-empty-channel, HTML instead of RSS, timeout) shows up in the payload and the log instead of
// silently shrinking the news pool. The stub sits at the fetch layer — the real collectRssReports /
// fetchMultipleRss / parseRssItems run — and the witness is the payload runAnalystReportsPipeline returns.
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  buildRssSources,
  buildRssUrls,
  runAnalystReportsPipeline,
} from '../../api/analyst-reports.js'
import { extractGeminiText } from '../../api/_lib/ai-provider.js'

const ai = vi.hoisted(() => ({ firm: '' }))
const cmoney = vi.hoisted(() => ({ payload: { reports: [], aggregate: null } }))

vi.mock('../../api/_lib/ai-provider.js', async () => ({
  ...(await vi.importActual('../../api/_lib/ai-provider.js')),
  ensureAiConfigured: vi.fn(),
  callGeminiGrounded: vi.fn(async () => ({})),
  extractGeminiText: vi.fn(() => '{"reports":[]}'),
  // Answers the insight-extraction prompt for every item id it lists; `ai.firm` decides whether an RSS
  // target carries a firm (merged branch) or not (rss-target branch).
  callAiRaw: vi.fn(async ({ messages }) => {
    const ids = [...String(messages?.[0]?.content || '').matchAll(/\[([0-9a-f]{16})\]/g)].map(
      (match) => match[1]
    )
    const items = ids.map((id) => ({ id, firm: ai.firm, summary: '', stance: 'unknown', tags: [] }))
    return { content: [{ type: 'text', text: JSON.stringify({ items }) }] }
  }),
}))

vi.mock('../../api/cmoney-notes.js', async () => ({
  ...(await vi.importActual('../../api/cmoney-notes.js')),
  collectCmoneyNotes: vi.fn(async () => cmoney.payload),
}))

const fixture = (name) =>
  readFileSync(new URL(`../fixtures/analyst-reports/rss/${name}`, import.meta.url), 'utf8')

const CNYES_DEAD = 'https://news.cnyes.com/rss/cat/tw_stock'
const UDN_DEAD = 'https://money.udn.com/rssfeed/news/1001/5710'
const GOOGLE_SEARCH = 'https://news.google.com/rss/search?'
const CNYES_TARGET_API = 'https://marketinfo.api.cnyes.com/'

const STOCK = { code: '2330', name: '台積電' }

const xmlResponse = (body, status = 200) =>
  new Response(body, { status, headers: { 'content-type': 'text/xml; charset=utf-8' } })

// Bodies captured from the two dead URLs on 2026-10-15 (sha256 in tests/fixtures/analyst-reports/rss/README.md).
const DEAD_FEED_ROUTES = {
  [CNYES_DEAD]: () =>
    new Response(fixture('cnyes-tw_stock.2026-10-15.404.txt'), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    }),
  [UDN_DEAD]: () => xmlResponse(fixture('udn-1001-5710.2026-10-15.200.xml')),
}

const CNYES_AGGREGATE_BODY = JSON.stringify({
  data: {
    feMedian: 1500,
    feMean: 1480,
    feLow: 1200,
    feHigh: 1800,
    numEst: 12,
    rateDate: '2026-10-08',
  },
})

let unexpectedUrls = []

function stubFetch({ google, cnyesApi = () => new Response('', { status: 404 }), extra = {} }) {
  const routes = { ...DEAD_FEED_ROUTES, ...extra }
  const fetchStub = vi.fn(async (input, init) => {
    const url = String(input)
    if (routes[url]) return routes[url](init)
    if (url.startsWith(GOOGLE_SEARCH)) return google(init)
    if (url.startsWith(CNYES_TARGET_API)) return cnyesApi(init)
    unexpectedUrls.push(url)
    throw new TypeError(`fetch failed: unexpected url ${url}`)
  })
  vi.stubGlobal('fetch', fetchStub)
  return fetchStub
}

// The production list after #1066 holds only the three Google News searches; the two dead feeds are fed back
// in through the pipeline's options seam so the gate is exercised against the real responses that hid them.
const searchSources = () =>
  buildRssUrls(STOCK.code, STOCK.name)
    .filter((url) => url.startsWith(GOOGLE_SEARCH))
    .map((url) => ({ url, kind: 'search' }))

const withDeadFeeds = () => [
  ...searchSources(),
  { url: CNYES_DEAD, kind: 'feed' },
  { url: UDN_DEAD, kind: 'feed' },
]

const EXPECTED_DEAD_FEED_FAILURES = [
  { url: CNYES_DEAD, kind: 'feed', outcome: 'http-error', httpStatus: 404, itemCount: null },
  { url: UDN_DEAD, kind: 'feed', outcome: 'empty', httpStatus: 200, itemCount: 0 },
]

let warnSpy

beforeEach(() => {
  unexpectedUrls = []
  ai.firm = ''
  cmoney.payload = { reports: [], aggregate: null }
  // Branch switches come from the environment; pin them off so a host that exports either one cannot
  // reroute these cases. Individual tests turn one on with vi.stubEnv.
  vi.stubEnv('USE_GEMINI_GROUNDING', '')
  vi.stubEnv('USE_CMONEY_NOTES', '')
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
  warnSpy.mockRestore()
  expect(unexpectedUrls).toEqual([])
})

function expectDeadFeedsReported(payload) {
  expect(payload).toHaveProperty('rssSourceHealth.status', 'fetched')
  expect(payload.rssSourceHealth.failed).toEqual(EXPECTED_DEAD_FEED_FAILURES)
  expect(payload.rssSourceHealth.sources).toHaveLength(5)
  for (const source of payload.rssSourceHealth.sources.slice(0, 3)) {
    expect(source).toMatchObject({ kind: 'search', outcome: 'ok', httpStatus: 200 })
    expect(source.itemCount).toBeGreaterThan(0)
  }
}

function expectOneWarnNaming(...fragments) {
  expect(warnSpy).toHaveBeenCalledTimes(1)
  const line = String(warnSpy.mock.calls[0][0])
  expect(line).not.toContain('\n')
  for (const fragment of fragments) expect(line).toContain(fragment)
}

describe('analyst-reports RSS source health (#1066) — every payload branch carries it', () => {
  it('rss-plain branch: cnyes 404 and udn 200-empty are both reported failed and warned', async () => {
    stubFetch({ google: () => xmlResponse(fixture('google-search-no-target.synthetic.xml')) })

    const payload = await runAnalystReportsPipeline(STOCK, { rssSources: withDeadFeeds() })

    expect(payload.query.mode).toBe('rss')
    expect(payload.targetPriceCount).toBe(0)
    expect(payload.items.length).toBeGreaterThan(0)
    expectDeadFeedsReported(payload)
    expectOneWarnNaming(
      `${CNYES_DEAD} outcome=http-error httpStatus=404 itemCount=null`,
      `${UDN_DEAD} outcome=empty httpStatus=200 itemCount=0`
    )
  })

  it('merged branch: the rebuilt query drops rssUrls, the top-level field still carries both failures', async () => {
    ai.firm = '元大投顧'
    stubFetch({ google: () => xmlResponse(fixture('google-search-with-target.synthetic.xml')) })

    const payload = await runAnalystReportsPipeline(STOCK, { rssSources: withDeadFeeds() })

    expect(payload.query).toEqual({ code: '2330', name: '台積電', mode: 'merged' })
    expect(payload.items[0]).toMatchObject({
      firm: '元大投顧',
      target: 1500,
      date: null,
      publishedAt: '2026/10/12',
      source: '經濟日報',
      url: 'https://example.test/news/2330-target-1500',
      provenance: { evidenceKind: 'unknown', ingestionChannel: 'rss' },
    })
    expectDeadFeedsReported(payload)
  })

  it('rss-target branch: an RSS target without a firm still carries both failures', async () => {
    stubFetch({ google: () => xmlResponse(fixture('google-search-with-target.synthetic.xml')) })

    const payload = await runAnalystReportsPipeline(STOCK, { rssSources: withDeadFeeds() })

    expect(payload.query.mode).toBe('rss')
    expect(payload.targetPriceSource).toBe('rss')
    expect(payload.targetPriceCount).toBe(1)
    expectDeadFeedsReported(payload)
  })

  it('cnyes-aggregate branch carries both failures', async () => {
    stubFetch({
      google: () => xmlResponse(fixture('google-search-no-target.synthetic.xml')),
      cnyesApi: () =>
        new Response(CNYES_AGGREGATE_BODY, { headers: { 'content-type': 'application/json' } }),
    })

    const payload = await runAnalystReportsPipeline(STOCK, { rssSources: withDeadFeeds() })

    expect(payload.targetPriceSource).toBe('cnyes')
    expect(payload.query.mode).toBe('cnyes')
    expectDeadFeedsReported(payload)
  })

  it('cmoney-aggregate branch carries both failures', async () => {
    vi.stubEnv('USE_CMONEY_NOTES', '1')
    cmoney.payload = {
      reports: [],
      aggregate: {
        date: '2026-10-08',
        min: 1200,
        max: 1800,
        source_article_url: 'https://example.test/cmoney/2330',
        evidence: '券商目標價區間 1200-1800',
      },
    }
    stubFetch({ google: () => xmlResponse(fixture('google-search-no-target.synthetic.xml')) })

    const payload = await runAnalystReportsPipeline(STOCK, { rssSources: withDeadFeeds() })

    expect(payload.targetPriceSource).toBe('cmoney')
    expect(payload.query.mode).toBe('cmoney')
    expectDeadFeedsReported(payload)
  })

  it('RSS exception branch records exception instead of an empty, healthy-looking list', async () => {
    stubFetch({ google: () => xmlResponse(fixture('google-search-no-target.synthetic.xml')) })

    // A lone surrogate in the name makes encodeURIComponent throw while the search URLs are built — a real
    // input (JSON bodies can carry it) that reaches the pipeline's RSS catch.
    const payload = await runAnalystReportsPipeline({ code: '2330', name: '\uD800' })

    expect(payload.query.mode).toBe('rss')
    expect(payload.items).toEqual([])
    expect(payload.rssSourceHealth).toMatchObject({ status: 'exception', sources: [] })
    expect(payload.rssSourceHealth.failed).toEqual([
      { url: null, kind: null, outcome: 'exception', httpStatus: null, itemCount: null },
    ])
    expect(payload.rssSourceHealth.error).toMatch(/URI/)
    expectOneWarnNaming('2330', 'outcome=exception')
  })

  it('Gemini already found targets: RSS is skipped and the payload says so instead of omitting it', async () => {
    vi.stubEnv('USE_GEMINI_GROUNDING', '1')
    extractGeminiText.mockReturnValueOnce(
      JSON.stringify({
        reports: [
          {
            firm: '凱基投顧',
            target: 1450,
            stance: 'buy',
            date: '2026-10-08',
            source_url: 'https://example.test/kgi/2330',
            evidence: '凱基投顧目標價 1450 元',
          },
        ],
      })
    )
    const fetchStub = stubFetch({
      google: () => xmlResponse(fixture('google-search-no-target.synthetic.xml')),
    })

    const payload = await runAnalystReportsPipeline(STOCK, { rssSources: withDeadFeeds() })

    expect(payload.query.mode).toBe('merged')
    expect(payload.rssSourceHealth).toEqual({ status: 'skipped', sources: [], failed: [] })
    expect(
      fetchStub.mock.calls
        .map(([url]) => String(url))
        .filter((url) => !url.startsWith(CNYES_TARGET_API))
    ).toEqual([])
    expect(warnSpy).not.toHaveBeenCalled()
  })
})

describe('analyst-reports RSS source outcomes (#1066)', () => {
  it('classifies HTML, Atom, unrelated-but-live, timeout and transport failures per source', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const sources = [
      { url: 'https://example.test/feed/consent', kind: 'feed' },
      { url: 'https://example.test/feed/atom', kind: 'feed' },
      { url: 'https://example.test/feed/unrelated', kind: 'feed' },
      { url: 'https://example.test/feed/hang', kind: 'feed' },
      { url: 'https://example.test/feed/dns', kind: 'feed' },
      { url: 'https://example.test/search/empty', kind: 'search' },
      { url: 'https://example.test/search/consent', kind: 'search' },
    ]
    stubFetch({
      google: () => xmlResponse(fixture('google-search-no-target.synthetic.xml')),
      extra: {
        'https://example.test/feed/consent': () =>
          new Response(fixture('consent-page.synthetic.html'), {
            headers: { 'content-type': 'text/html' },
          }),
        'https://example.test/feed/atom': () => xmlResponse(fixture('atom-feed.synthetic.xml')),
        'https://example.test/feed/unrelated': () =>
          xmlResponse(fixture('feed-unrelated-items.synthetic.xml')),
        'https://example.test/feed/hang': (init) =>
          new Promise((_, reject) => {
            init.signal.addEventListener('abort', () =>
              reject(new DOMException('This operation was aborted', 'AbortError'))
            )
          }),
        'https://example.test/feed/dns': () => {
          throw new TypeError('fetch failed')
        },
        'https://example.test/search/empty': () =>
          xmlResponse(fixture('google-search-empty-channel.synthetic.xml')),
        'https://example.test/search/consent': () =>
          new Response(fixture('consent-page.synthetic.html'), {
            headers: { 'content-type': 'text/html' },
          }),
      },
    })

    const pending = runAnalystReportsPipeline(STOCK, { rssSources: sources })
    await vi.advanceTimersByTimeAsync(8000)
    const payload = await pending

    const byUrl = Object.fromEntries(payload.rssSourceHealth.sources.map((s) => [s.url, s]))
    expect(byUrl['https://example.test/feed/consent']).toMatchObject({
      outcome: 'not-rss',
      httpStatus: 200,
      itemCount: 0,
    })
    expect(byUrl['https://example.test/feed/atom']).toMatchObject({
      outcome: 'not-rss',
      httpStatus: 200,
      itemCount: 0,
    })
    // itemCount is taken before the relevance filter: a live feed whose items are all about other stocks is
    // healthy, not empty.
    expect(byUrl['https://example.test/feed/unrelated']).toEqual({
      url: 'https://example.test/feed/unrelated',
      kind: 'feed',
      outcome: 'ok',
      httpStatus: 200,
      itemCount: 2,
    })
    expect(byUrl['https://example.test/feed/hang']).toMatchObject({
      outcome: 'timeout',
      httpStatus: null,
      itemCount: null,
    })
    expect(byUrl['https://example.test/feed/dns']).toMatchObject({
      outcome: 'fetch-error',
      httpStatus: null,
      itemCount: null,
    })
    expect(byUrl['https://example.test/search/empty']).toMatchObject({
      outcome: 'empty',
      httpStatus: 200,
      itemCount: 0,
    })
    expect(byUrl['https://example.test/search/consent']).toMatchObject({
      outcome: 'not-rss',
      httpStatus: 200,
      itemCount: 0,
    })

    expect(payload.rssSourceHealth.failed.map((s) => s.url)).toEqual([
      'https://example.test/feed/consent',
      'https://example.test/feed/atom',
      'https://example.test/feed/hang',
      'https://example.test/feed/dns',
      'https://example.test/search/consent',
    ])
    expect(payload.items).toEqual([])
  })

  it('production sources: three empty Google searches are recorded as empty, not failed (quiet stock)', async () => {
    stubFetch({ google: () => xmlResponse(fixture('google-search-empty-channel.synthetic.xml')) })

    const payload = await runAnalystReportsPipeline(STOCK)

    expect(payload.rssSourceHealth.status).toBe('fetched')
    expect(payload.rssSourceHealth.sources).toHaveLength(3)
    expect(payload.rssSourceHealth.sources.map((s) => [s.kind, s.outcome, s.itemCount])).toEqual([
      ['search', 'empty', 0],
      ['search', 'empty', 0],
      ['search', 'empty', 0],
    ])
    expect(payload.rssSourceHealth.failed).toEqual([])
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('production sources: a Google consent page instead of RSS is failed on every search', async () => {
    stubFetch({
      google: () =>
        new Response(fixture('consent-page.synthetic.html'), {
          headers: { 'content-type': 'text/html' },
        }),
    })

    const payload = await runAnalystReportsPipeline(STOCK)

    expect(payload.rssSourceHealth.failed.map((s) => [s.kind, s.outcome])).toEqual([
      ['search', 'not-rss'],
      ['search', 'not-rss'],
      ['search', 'not-rss'],
    ])
    expectOneWarnNaming('outcome=not-rss')
  })

  // Bodies that only look like RSS to a substring search. Each one is served on every production Google
  // search; none may earn `ok` or the empty-search exemption (Codex R1 F1 + FIX1 additions).
  const NOT_RSS_BODIES = [
    [
      'HTML page carrying an <item>',
      '<html><body><item><title>2330 台積電 news</title><link>https://example.test/n</link></item></body></html>',
    ],
    [
      'HTML consent page whose only <channel> is inside a comment',
      '<!DOCTYPE html><html><body><!-- <channel> --><p>Consent required</p></body></html>',
    ],
    ['RSS cut off right after <channel>', '<?xml version="1.0"?><rss version="2.0"><channel>'],
    [
      'RSS cut off inside an <item>',
      '<?xml version="1.0"?><rss version="2.0"><channel><title>x</title><item><title>2330 台積電',
    ],
    [
      'two root elements',
      '<rss version="2.0"><channel><title>a</title></channel></rss><rss version="2.0"><channel><title>b</title></channel></rss>',
    ],
    ['<rss> root without a <channel>', '<?xml version="1.0"?><rss version="2.0"></rss>'],
    [
      '<rss> holding two <channel>s',
      '<rss version="2.0"><channel><title>a</title></channel><channel><title>b</title></channel></rss>',
    ],
    [
      'well-formed RSS wrapped in an HTML root',
      '<html><rss version="2.0"><channel><item><title>2330 台積電</title><link>https://example.test/n</link></item></channel></rss></html>',
    ],
    ['<channel> only inside CDATA', '<root><![CDATA[<rss><channel></channel></rss>]]></root>'],
    [
      'well-formed RSS followed by trailing text',
      '<rss version="2.0"><channel><title>a</title></channel></rss>Consent required',
    ],
  ]

  it.each(NOT_RSS_BODIES)(
    'production sources: %s is not-rss on every search, failed and warned once',
    async (_label, body) => {
      stubFetch({ google: () => xmlResponse(body) })

      const payload = await runAnalystReportsPipeline(STOCK)

      expect(payload.rssSourceHealth.status).toBe('fetched')
      expect(payload.rssSourceHealth.sources.map((s) => [s.kind, s.outcome, s.itemCount])).toEqual([
        ['search', 'not-rss', 0],
        ['search', 'not-rss', 0],
        ['search', 'not-rss', 0],
      ])
      expect(payload.rssSourceHealth.failed).toHaveLength(3)
      expect(payload.items).toEqual([])
      expectOneWarnNaming('2330', 'outcome=not-rss httpStatus=200 itemCount=0')
    }
  )

  // Legal XML around a real RSS document must stay healthy, so the structure check is not just "reject odd".
  const RSS_POSITIVE_CONTROLS = [
    [
      'byte-order mark before the declaration',
      '\uFEFF<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>t</title><item><title>台積電(2330)投顧</title><link>https://example.test/bom</link></item></channel></rss>',
      'ok',
      1,
    ],
    [
      'RSS 0.91 DOCTYPE plus a trailing comment',
      '<?xml version="1.0"?><!DOCTYPE rss PUBLIC "-//Netscape Communications//DTD RSS 0.91//EN" "http://my.netscape.com/publish/formats/rss-0.91.dtd"><rss version="0.91"><channel><title>t</title><item><title>台積電(2330)投顧</title><link>https://example.test/doctype</link></item></channel></rss><!-- cached -->',
      'ok',
      1,
    ],
    [
      'empty channel whose only <item> is commented out',
      '<rss version="2.0"><channel><title>t</title><!-- <item><title>2330</title></item> --></channel></rss>',
      'empty',
      0,
    ],
  ]

  it.each(RSS_POSITIVE_CONTROLS)(
    'production sources: %s stays healthy',
    async (_label, body, outcome, itemCount) => {
      stubFetch({ google: () => xmlResponse(body) })

      const payload = await runAnalystReportsPipeline(STOCK)

      expect(payload.rssSourceHealth.sources.map((s) => [s.outcome, s.itemCount])).toEqual([
        [outcome, itemCount],
        [outcome, itemCount],
        [outcome, itemCount],
      ])
      expect(payload.rssSourceHealth.failed).toEqual([])
      expect(warnSpy).not.toHaveBeenCalled()
    }
  )

  it('production source list is the three Google searches, all kind=search, matching buildRssUrls', () => {
    const sources = buildRssSources(STOCK.code, STOCK.name)
    expect(sources.map((s) => s.kind)).toEqual(['search', 'search', 'search'])
    expect(sources.map((s) => s.url)).toEqual(buildRssUrls(STOCK.code, STOCK.name))
  })
})
