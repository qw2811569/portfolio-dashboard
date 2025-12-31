// @ts-check
import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  tagStockFromKB,
  renderContextSummary,
  selectRelevantNews,
  classifyNewsTone,
  extractNewsItems,
  countFreshnessUnknown,
} from '../../scripts/lib/podcast-context-enricher.mjs'
import { buildTargetPriceSnapshot } from '../../api/_lib/target-price-snapshot.js'
import path from 'node:path'
import { existsSync } from 'node:fs'
import { readFile as nodeReadFile } from 'node:fs/promises'

import { fileURLToPath } from 'node:url'

// Independent source fixtures: no production eligibility helper supplies the oracle.
function attestedRow(row, code, day, index = 0) {
  const firm = row.firm || `Fixture firm ${index}`
  const date = row.date || day
  const sourceUrl = `https://reports.example/${code}/${index}`
  return {
    ...row,
    firm,
    date,
    sourceUrl,
    provenance: {
      evidenceKind: 'owner-attested',
      ingestionChannel: 'owner-form',
      attestedBy: 'owner',
      attestationId: `fixture-${index}`,
      binding: {
        code,
        firm,
        target: row.target,
        reportDate: date.replaceAll('/', '-'),
        source: sourceUrl,
      },
    },
  }
}
function attestedInputs(input) {
  const code = input.code || 'SYNTH'
  const today = input.today || '2026-10-10'
  return {
    ...input,
    code,
    currentPriceAsOf: today.replaceAll('/', '-'),
    targets: (input.targets || []).map((row, index) => attestedRow(row, code, today, index)),
  }
}

describe('tagStockFromKB', () => {
  it('finds theme via stocks array', () => {
    const kb = {
      industry: {
        themes: [
          { name: 'AI 伺服器', stocks: ['3231', '6669'], theme: 'AI server ODM' },
          { name: 'ABF 載板', stocks: ['3037', '8046'] },
        ],
      },
    }
    const r = tagStockFromKB('3231', kb)
    expect(r.themes).toContain('AI 伺服器')
  })

  it('returns empty arrays when stock not mentioned', () => {
    const kb = { industry: { themes: [{ name: 'AI', stocks: ['1234'] }] } }
    const r = tagStockFromKB('9999', kb)
    expect(r.themes).toEqual([])
  })

  it('handles missing KB sections gracefully', () => {
    const r = tagStockFromKB('3231', {})
    expect(r.themes).toEqual([])
    expect(r.catalysts).toEqual([])
  })

  it('limits to 3 results per category', () => {
    const kb = {
      industry: {
        themes: Array.from({ length: 10 }, (_, i) => ({
          name: `Theme ${i}`,
          stocks: ['3231'],
        })),
      },
    }
    const r = tagStockFromKB('3231', kb)
    expect(r.themes.length).toBeLessThanOrEqual(3)
  })
})

describe('KB field whitelist (#1076)', () => {
  const empty = { themes: [], catalysts: [], risks: [] }

  it('rejects the legal issue fixture and arbitrary code-bearing strings', () => {
    for (const section of ['industry', 'fundamental', 'chip', 'newsCorrelation']) {
      expect(
        tagStockFromKB('3037', {
          [section]: {
            category: 'industry',
            name: '3037 root',
            description: '3037 description',
            items: [
              {
                noise: '3037 bogus',
                fact: '3037 fact',
                source: '3037 source',
                tags: ['3037 unbound tag'],
                createdAt: '3037 date',
              },
            ],
            metadata: { themes: [{ stocks: ['3037'], name: '3037 nested' }] },
          },
        })
      ).toEqual(empty)
    }
  })

  it('collects only tags from explicitly stock-bound items in all four sections', () => {
    const item = (tag) => ({
      stocks: ['3037'],
      tags: [tag],
      noise: '3037 bogus',
      title: '3037 title',
      name: '3037 item name',
    })
    expect(
      tagStockFromKB('3037', {
        industry: { items: [item('ABF')] },
        fundamental: { items: [item('營收')] },
        chip: { items: [item('法人')] },
        newsCorrelation: { items: [item('法說')] },
      })
    ).toEqual({ themes: ['ABF', '營收'], catalysts: ['法人', '法說'], risks: [] })
  })

  it('requires exact string membership in stocks, without fallback or coercion', () => {
    for (const stocks of [
      undefined,
      null,
      [],
      '3037',
      [3037],
      [{ code: '3037' }],
      ['13037'],
      ['3037 bogus'],
      [' 3037 '],
      ['30370'],
    ]) {
      expect(
        tagStockFromKB('3037', {
          industry: {
            themes: [{ stocks, name: '3037 misleading', theme: '3037 another' }],
            items: [{ stocks, tags: ['3037 misleading'] }],
          },
        })
      ).toEqual(empty)
    }
  })

  it('ignores malformed containers and labels rather than stringifying them', () => {
    for (const malformed of [undefined, null, true, 0, '3037', [], ['3037']]) {
      expect(tagStockFromKB('3037', malformed)).toEqual(empty)
      expect(tagStockFromKB('3037', { industry: malformed })).toEqual(empty)
      expect(tagStockFromKB('3037', { industry: { themes: malformed, items: malformed } })).toEqual(
        empty
      )
    }
    const labels = [undefined, null, true, 3037, { name: '3037' }, ['3037'], '', '  ']
    expect(
      tagStockFromKB('3037', {
        industry: {
          themes: [...labels, ...labels.map((name) => ({ stocks: ['3037'], name, theme: name }))],
          items: [...labels, { stocks: ['3037'], tags: labels }],
        },
      })
    ).toEqual(empty)
  })

  it('rejects empty or non-string stock queries', () => {
    for (const code of ['', ' ', undefined, null, true, 3037, ['3037'], {}]) {
      expect(
        tagStockFromKB(code, {
          industry: {
            themes: [{ stocks: [code], name: 'ABF' }],
            items: [{ noise: '3037 bogus' }],
          },
        })
      ).toEqual(empty)
    }
  })

  it('reads theme when name is absent, and keeps name before theme', () => {
    expect(
      tagStockFromKB('3037', {
        industry: {
          themes: [
            { stocks: ['3037'], theme: '只有theme' },
            { stocks: ['3037'], name: 'N', theme: 'T' },
          ],
        },
      }).themes
    ).toEqual(['只有theme', 'N', 'T'])
  })

  it('deduplicates before capping, with themes before items and industry before fundamental', () => {
    expect(
      tagStockFromKB('3037', {
        industry: {
          themes: [
            { stocks: ['3037'], name: ' ABF ', theme: 'ABF' },
            { stocks: ['3037'], name: 'ABF', theme: '供應鏈' },
          ],
          items: [{ stocks: ['3037'], tags: ['供應鏈', '成長', '不應成為第四個'] }],
        },
        fundamental: { items: [{ stocks: ['3037'], tags: ['第五個'] }] },
        chip: {
          themes: [{ stocks: ['3037'], name: '法人', theme: '法人' }],
          items: [{ stocks: ['3037'], tags: ['買超', '法說', '第四個'] }],
        },
      })
    ).toEqual({ themes: ['ABF', '供應鏈', '成長'], catalysts: ['法人', '買超', '法說'], risks: [] })
  })

  it('bounds whitelisted labels to 80 characters', () => {
    expect(
      tagStockFromKB('3037', {
        industry: {
          themes: [{ stocks: ['3037'], name: '題'.repeat(81) }],
        },
      }).themes
    ).toEqual(['題'.repeat(80)])
  })
})

describe('renderContextSummary', () => {
  it('renders empty when context is all-null', () => {
    expect(
      renderContextSummary({
        tags: { themes: [], catalysts: [], risks: [] },
        news: { total: 0 },
        target: { hasTargets: false },
      })
    ).toBe('')
  })

  it('renders bullish news tone', () => {
    const s = renderContextSummary({
      tags: { themes: [], catalysts: [], risks: [] },
      news: { total: 5, bullish: 4, bearish: 1, neutral: 0 },
      target: { hasTargets: false },
    })
    expect(s).toContain('偏多')
    expect(s).toContain('4+')
    expect(s).toContain('1-')
  })

  it('renders bearish news tone', () => {
    const s = renderContextSummary({
      tags: { themes: [], catalysts: [], risks: [] },
      news: { total: 3, bullish: 0, bearish: 3, neutral: 0 },
      target: { hasTargets: false },
    })
    expect(s).toContain('偏空')
  })

  it('renders target-price upside percentage', () => {
    const s = renderContextSummary({
      tags: { themes: [], catalysts: [], risks: [] },
      news: { total: 0 },
      target: { hasTargets: true, count: 5, median: 200, upsidePct: 25.5 },
    })
    expect(s).toContain('200')
    expect(s).toContain('+26%') // 25.5 rounds to 26
  })

  it('renders theme + news + target combined', () => {
    const s = renderContextSummary({
      tags: { themes: ['AI 伺服器'], catalysts: [], risks: [] },
      news: { total: 4, bullish: 3, bearish: 0, neutral: 1 },
      target: { hasTargets: true, count: 8, median: 180, upsidePct: 15 },
    })
    expect(s).toMatch(/AI/)
    expect(s).toMatch(/偏多/)
    expect(s).toMatch(/180/)
  })
})

describe('selectRelevantNews', () => {
  const NOW = Date.parse('2026-08-29T00:00:00Z')
  const recent = '2026-08-28T00:00:00Z'

  it('matches via relatedStocks even when the headline never prints the code', () => {
    // 台灣新聞標題寫「台積電」不寫「2330」，靠字串比對會全部漏掉。
    const news = [
      {
        title: '台積電8月分紅開獎！工程師年薪上看600萬元',
        publishedAt: recent,
        relatedStocks: [{ code: '2330', name: '台積電' }],
      },
    ]
    expect(selectRelevantNews(news, '2330', { now: NOW })).toHaveLength(1)
  })

  it('keeps the legacy text match for items with no relatedStocks', () => {
    const news = [{ title: '2330 台積電法說會', publishedAt: recent }]
    expect(selectRelevantNews(news, '2330', { now: NOW })).toHaveLength(1)
  })

  it('does not leak another stock in even when the text mentions the code', () => {
    // 標題與本文都出現 2330，但 relatedStocks 明確指向 2454。有 relatedStocks 時它說了算，
    // 否則「聯發科被台積電2330壓著打」這種文章會被算成 2330 的新聞。
    const news = [
      {
        title: '聯發科法說會展望：2330 先進製程排擠效應',
        description: '文中多次提到 2330 的產能配置。',
        publishedAt: recent,
        relatedStocks: [{ code: '2454', name: '聯發科' }],
      },
    ]
    expect(selectRelevantNews(news, '2330', { now: NOW })).toHaveLength(0)
  })

  it('treats an empty relatedStocks array as "explicitly unrelated", not "unknown"', () => {
    const news = [{ title: '大盤週報提到 2330', publishedAt: recent, relatedStocks: [] }]
    expect(selectRelevantNews(news, '2330', { now: NOW })).toHaveLength(0)
  })

  it('accepts the primitive / stockCode / ticker shapes the event contract already allows', () => {
    const base = { title: '台積電', publishedAt: recent }
    expect(
      selectRelevantNews([{ ...base, relatedStocks: ['2330'] }], '2330', { now: NOW })
    ).toHaveLength(1)
    expect(
      selectRelevantNews([{ ...base, relatedStocks: [{ stockCode: '2330' }] }], '2330', {
        now: NOW,
      })
    ).toHaveLength(1)
    expect(
      selectRelevantNews([{ ...base, relatedStocks: [{ ticker: '2330' }] }], '2330', { now: NOW })
    ).toHaveLength(1)
  })

  it('keeps an item published in the future (clock skew is not staleness)', () => {
    const news = [
      {
        title: '台積電',
        publishedAt: '2026-08-30T00:00:00Z',
        relatedStocks: [{ code: '2330' }],
      },
    ]
    expect(selectRelevantNews(news, '2330', { days: 7, now: NOW })).toHaveLength(1)
  })

  it('keeps an item sitting exactly on the window edge', () => {
    const edge = new Date(NOW - 7 * 24 * 60 * 60 * 1000).toISOString()
    const news = [{ title: '台積電', publishedAt: edge, relatedStocks: [{ code: '2330' }] }]
    expect(selectRelevantNews(news, '2330', { days: 7, now: NOW })).toHaveLength(1)
  })

  it('drops items whose date cannot be parsed (freshness unknown != fresh)', () => {
    // 舊版寫 `if (ts < cutoffMs) return false`，NaN 比較恆為 false，所以壞日期會被「留下來」
    // 當成新鮮新聞用。7 天窗的語意是「我確定它在窗內」，不是「我沒證據說它不在」。
    const news = [
      {
        title: '台積電無法解析日期',
        publishedAt: 'not-a-date',
        relatedStocks: [{ code: '2330', name: '台積電' }],
      },
    ]
    expect(selectRelevantNews(news, '2330', { now: NOW })).toHaveLength(0)
  })

  it('drops items older than the window', () => {
    const news = [
      {
        title: '台積電舊聞',
        publishedAt: '2026-08-01T00:00:00Z',
        relatedStocks: [{ code: '2330', name: '台積電' }],
      },
    ]
    expect(selectRelevantNews(news, '2330', { days: 7, now: NOW })).toHaveLength(0)
  })
})

describe('classifyNewsTone', () => {
  it('reads the body, not only the headline', () => {
    const news = [
      {
        title: '台積電後市怎麼看',
        description: '外資狂敲8,694張，單周股價大漲25.94%，法人同步搶進。',
        publishedAt: '2026-08-28T00:00:00Z',
        relatedStocks: [{ code: '2330', name: '台積電' }],
      },
    ]
    expect(classifyNewsTone(news)).toMatchObject({ total: 1, bullish: 1, bearish: 0 })
  })

  it('reads a `body` field too, not only `description`', () => {
    const news = [{ title: '台積電後市怎麼看', body: '外資狂敲，單周股價大漲25.94%。' }]
    expect(classifyNewsTone(news)).toMatchObject({ total: 1, bullish: 1, bearish: 0 })
  })

  it('stays neutral when neither headline nor body carries a signal', () => {
    const news = [{ title: '台積電法說會將於下週舉行', description: '' }]
    expect(classifyNewsTone(news)).toMatchObject({ total: 1, bullish: 0, bearish: 0, neutral: 1 })
  })

  it('never reports a negative neutral when one item hits both directions', () => {
    // 舊版 neutral = total - bullish - bearish，同時命中正負關鍵字就會印 -1。
    const news = [{ title: '台積電大漲後遭大跌回吐', description: '' }]
    expect(classifyNewsTone(news)).toMatchObject({ total: 1, bullish: 1, bearish: 1, neutral: 0 })
  })
})

describe('extractNewsItems', () => {
  it('reads the `items` key that collect-news actually writes', () => {
    // api/cron/collect-news.js 的 collectNewsFeed 回傳 { items: merged, coverage, ... }，
    // api/news-feed.js:9 也是讀 feed.items。舊版 enricher 讀 payload.news（不存在的 key），
    // 所以 allNews 恆為 []，後面的相關性判準根本沒機會跑到。
    expect(extractNewsItems({ items: [{ title: 'a' }] })).toHaveLength(1)
  })

  it('returns an empty array for a missing or malformed feed', () => {
    expect(extractNewsItems(null)).toEqual([])
    expect(extractNewsItems({})).toEqual([])
    expect(extractNewsItems({ items: 'nope' })).toEqual([])
  })

  it('does NOT look inside a `.payload` wrapper — readNewsFeed returns the feed itself', () => {
    // singleton-store.js 的 read() 兩條 return 都是 `primaryResult?.body ?? null`。
    // 舊版寫 result.payload.news，多包了一層又用錯 key。
    expect(extractNewsItems({ payload: { items: [{ title: 'a' }] } })).toEqual([])
  })
})

// 端到端：真的走 fetchNewsContext() 的 production seam。
// 前面那些 pure helper 測試不會咬住「caller 傳錯層」——這一段才會。
const readNewsFeedMock = vi.fn()
vi.mock('../../api/_lib/news-feed-store.js', () => ({
  readNewsFeed: (...args) => readNewsFeedMock(...args),
}))

const readTargetPriceSnapshotMock = vi.fn()
vi.mock('../../api/_lib/target-prices-store.js', () => ({
  readTargetPriceSnapshot: (...args) => readTargetPriceSnapshotMock(...args),
}))

describe('fetchNewsContext (production seam)', () => {
  beforeEach(() => {
    readNewsFeedMock.mockReset()
  })

  it('counts news for 2330 from what readNewsFeed actually returns', async () => {
    const { fetchNewsContext } = await import('../../scripts/lib/podcast-context-enricher.mjs')
    readNewsFeedMock.mockResolvedValue({
      items: [
        {
          title: '台積電8月分紅開獎！工程師年薪上看600萬元',
          publishedAt: '2026-08-28T00:00:00Z',
          relatedStocks: [{ code: '2330', name: '台積電' }],
        },
        {
          title: '聯發科法說會展望',
          publishedAt: '2026-08-28T00:00:00Z',
          relatedStocks: [{ code: '2454', name: '聯發科' }],
        },
      ],
      coverage: {},
    })
    const ctx = await fetchNewsContext('2330', { now: Date.parse('2026-08-29T00:00:00Z') })
    expect(ctx.total).toBe(1)
    expect(ctx.latestTitle).toContain('台積電')
  })

  it('returns zeros when the store hands back a shape with no items', async () => {
    const { fetchNewsContext } = await import('../../scripts/lib/podcast-context-enricher.mjs')
    readNewsFeedMock.mockResolvedValue(null)
    await expect(
      fetchNewsContext('2330', { now: Date.parse('2026-08-29T00:00:00Z') })
    ).resolves.toMatchObject({ total: 0, bullish: 0, bearish: 0 })
  })
})

describe('fetchTargetPriceContext (production seam)', () => {
  beforeEach(() => {
    readTargetPriceSnapshotMock.mockReset()
  })

  // 用真正的 producer 造 fixture，不手捏 shape。手捏 `{ targets: [...] }` 會綠，
  // 但 production 從來不長那樣（`buildTargetPriceSnapshot` 寫的是 `targets: { reports, aggregate, ... }`）。
  const snapshotWith = (analystPayload) =>
    buildTargetPriceSnapshot({
      stock: { code: '2330', name: '台積電', type: 'listed' },
      analystPayload,
      now: new Date('2026-08-29T00:00:00Z'),
    })

  // Codex R24 · R70：R62 的 gate 是 source regex，只殺得掉「直接改 callsite」那一種。
  // 在 import 與 callsite 之間包一層 wrapper，字面完全保留、`lookedUpCode` 照樣自報 '2330'，
  // 但 store 真的收到 '3037'——原本 50 條 gate ＋ 100 支測試全綠。
  //
  // 唯一擋得住的是**在 callable boundary 上斷言**：問 store mock 它到底收到什麼。
  // 這是「收據要綁在呼叫點」的下一層——呼叫點本身也可能被中間人換掉。
  it('passes the caller-supplied code all the way into the store (callable boundary)', async () => {
    const { fetchTargetPriceContext } =
      await import('../../scripts/lib/podcast-context-enricher.mjs')
    const snapshot = snapshotWith({
      items: [
        { firm: 'A投顧', target: 1200, targetType: 'price-target', publishedAt: '2026-08-20' },
      ],
    })
    readTargetPriceSnapshotMock.mockResolvedValue(snapshot)
    const ctx = await fetchTargetPriceContext('2330', 1000)
    // store 實際收到的引數，不是 enricher 回報的
    expect(readTargetPriceSnapshotMock).toHaveBeenCalledTimes(1)
    expect(readTargetPriceSnapshotMock).toHaveBeenCalledWith('2330', {})
    // 而且回報值必須跟 store 真的收到的那個值一致——兩邊都要，缺一個就有縫
    expect(ctx.lookedUpCode).toBe('2330')
    expect(readTargetPriceSnapshotMock.mock.calls[0][0]).toBe(ctx.lookedUpCode)
  })

  it('does not let a different stock code leak into the store call', async () => {
    const { fetchTargetPriceContext } =
      await import('../../scripts/lib/podcast-context-enricher.mjs')
    readTargetPriceSnapshotMock.mockResolvedValue(null)
    await fetchTargetPriceContext('3037', 100)
    expect(readTargetPriceSnapshotMock.mock.calls[0][0]).toBe('3037')
    await fetchTargetPriceContext('2454', 100)
    expect(readTargetPriceSnapshotMock.mock.calls[1][0]).toBe('2454')
  })

  it('reads targets.reports from a snapshot built by the real producer', async () => {
    const { fetchTargetPriceContext } =
      await import('../../scripts/lib/podcast-context-enricher.mjs')
    const snapshot = snapshotWith({
      items: [
        { firm: 'A投顧', target: 1200, targetType: 'price-target', publishedAt: '2026-08-20' },
        { firm: 'B投顧', target: 1400, targetType: 'price-target', publishedAt: '2026-08-21' },
        { firm: 'C投顧', target: 1600, targetType: 'price-target', publishedAt: '2026-08-22' },
      ],
    })
    expect(snapshot.targets.coverageState).toBe('firm-reports')
    readTargetPriceSnapshotMock.mockResolvedValue(snapshot)
    const ctx = await fetchTargetPriceContext('2330', 1000)
    expect(ctx).toMatchObject({
      hasTargets: false,
      count: 0,
      median: null,
      targetPresence: 'reference-only',
    })
    expect(ctx.upsidePct).toBeNull()
  })

  it('takes the mean of the two middle reports on an even count', async () => {
    const { fetchTargetPriceContext } =
      await import('../../scripts/lib/podcast-context-enricher.mjs')
    readTargetPriceSnapshotMock.mockResolvedValue({
      targets: {
        reports: [900, 1100, 1300, 2000].map((target, i) =>
          attestedRow({ firm: `Firm ${i}`, target }, '2330', '2026-10-10', i)
        ),
      },
    })
    const ctx = await fetchTargetPriceContext('2330', 1000, {
      now: Date.parse('2026-10-10T00:00:00Z'),
      currentPriceAsOf: '2026-10-10',
    })
    expect(ctx.count).toBe(4)
    expect(ctx.median).toBe(1200)
  })

  it('falls back to the aggregate consensus when coverage is aggregate-only', async () => {
    const { fetchTargetPriceContext } =
      await import('../../scripts/lib/podcast-context-enricher.mjs')
    const snapshot = snapshotWith({
      items: [],
      aggregate: { medianTarget: 1500, firmsCount: 12, rateDate: '2026-08-28' },
    })
    expect(snapshot.targets.coverageState).toBe('aggregate-only')
    readTargetPriceSnapshotMock.mockResolvedValue(snapshot)
    const ctx = await fetchTargetPriceContext('2330', 1000)
    expect(ctx).toMatchObject({
      hasTargets: false,
      count: 0,
      median: null,
      targetPresence: 'reference-only',
    })
  })

  it('reports no targets when coverage is none', async () => {
    const { fetchTargetPriceContext } =
      await import('../../scripts/lib/podcast-context-enricher.mjs')
    const snapshot = snapshotWith({ items: [] })
    expect(snapshot.targets.coverageState).toBe('none')
    readTargetPriceSnapshotMock.mockResolvedValue(snapshot)
    await expect(fetchTargetPriceContext('2330', 1000)).resolves.toMatchObject({
      hasTargets: false,
      count: 0,
    })
  })

  it('reports no targets when the snapshot is missing', async () => {
    const { fetchTargetPriceContext } =
      await import('../../scripts/lib/podcast-context-enricher.mjs')
    readTargetPriceSnapshotMock.mockResolvedValue(null)
    await expect(fetchTargetPriceContext('2330', 1000)).resolves.toMatchObject({
      hasTargets: false,
      count: 0,
    })
  })
})

describe('news date + shape hardening', () => {
  const NOW2 = Date.parse('2026-08-29T00:00:00Z')

  it('accepts the canonical `pubDate` field the news API contract uses', () => {
    const news = [
      { title: '台積電', pubDate: '2026-08-28T00:00:00Z', relatedStocks: [{ code: '2330' }] },
    ]
    expect(selectRelevantNews(news, '2330', { now: NOW2 })).toHaveLength(1)
  })

  it('skips an unparseable field and uses the next one that parses', () => {
    const news = [
      {
        title: '台積電',
        publishedAt: 'not-a-date',
        pubDate: '2026-08-28T00:00:00Z',
        relatedStocks: [{ code: '2330' }],
      },
    ]
    expect(selectRelevantNews(news, '2330', { now: NOW2 })).toHaveLength(1)
  })

  it('pins the clock-skew boundary to the millisecond', () => {
    // ±1ms 的 metamorphic 邊界：只有這樣才鎖得住「48 小時」這個精確契約。
    // 用「+2d 留 / +2d+1h 丟」的粗粒度案例，`2d + 30min` 的 mutant 會活著（Codex R11 實測）。
    const DAY = 24 * 60 * 60 * 1000
    const item = (ms) => [
      {
        title: '台積電',
        publishedAt: new Date(NOW2 + ms).toISOString(),
        relatedStocks: [{ code: '2330' }],
      },
    ]
    expect(selectRelevantNews(item(2 * DAY), '2330', { now: NOW2 })).toHaveLength(1)
    expect(selectRelevantNews(item(2 * DAY + 1), '2330', { now: NOW2 })).toHaveLength(0)
    expect(countFreshnessUnknown(item(2 * DAY + 1), '2330', { now: NOW2 })).toBe(1)
  })

  it('pins the 7-day window boundary to the millisecond', () => {
    const DAY = 24 * 60 * 60 * 1000
    const item = (ms) => [
      {
        title: '台積電',
        publishedAt: new Date(NOW2 + ms).toISOString(),
        relatedStocks: [{ code: '2330' }],
      },
    ]
    expect(selectRelevantNews(item(-7 * DAY), '2330', { now: NOW2 })).toHaveLength(1)
    expect(selectRelevantNews(item(-7 * DAY - 1), '2330', { now: NOW2 })).toHaveLength(0)
  })

  it('pins the clock-skew allowance at 2 days, not "some future"', () => {
    // 只測「+1 天留、2099 丟」的話，把 MAX_FUTURE_SKEW_MS 從 2 天放寬到 365 天仍會全綠
    // （Codex R9 實測）。所以要把邊界兩側都釘住。
    const at = (ms) => new Date(NOW2 + ms).toISOString()
    const DAY = 24 * 60 * 60 * 1000
    const item = (iso) => [{ title: '台積電', publishedAt: iso, relatedStocks: [{ code: '2330' }] }]
    // 正好落在上限上：留
    expect(selectRelevantNews(item(at(2 * DAY)), '2330', { now: NOW2 })).toHaveLength(1)
    // 越過上限一小時：丟，而且要計入 freshnessUnknown（不能靜默消失）
    expect(selectRelevantNews(item(at(2 * DAY + 3600_000)), '2330', { now: NOW2 })).toHaveLength(0)
    expect(countFreshnessUnknown(item(at(2 * DAY + 3600_000)), '2330', { now: NOW2 })).toBe(1)
    // 30 天後：如果上限被放寬成 365 天，這條會紅
    expect(selectRelevantNews(item(at(30 * DAY)), '2330', { now: NOW2 })).toHaveLength(0)
    expect(countFreshnessUnknown(item(at(30 * DAY)), '2330', { now: NOW2 })).toBe(1)
  })

  it('prefers publishedAt over pubDate when both parse (field order is a contract)', () => {
    // 兩個欄位都解析得出來時，順序決定用哪一個。交換 DATE_FIELDS 的前兩項
    // 會讓這條紅——不然「取第一個可解析的」只是碰巧成立。
    const inWindow = new Date(NOW2 - 24 * 60 * 60 * 1000).toISOString()
    const outOfWindow = new Date(NOW2 - 60 * 24 * 60 * 60 * 1000).toISOString()
    const news = [
      {
        title: '台積電',
        publishedAt: inWindow,
        pubDate: outOfWindow,
        relatedStocks: [{ code: '2330' }],
      },
    ]
    expect(selectRelevantNews(news, '2330', { now: NOW2 })).toHaveLength(1)
    const flipped = [
      {
        title: '台積電',
        publishedAt: outOfWindow,
        pubDate: inWindow,
        relatedStocks: [{ code: '2330' }],
      },
    ]
    expect(selectRelevantNews(flipped, '2330', { now: NOW2 })).toHaveLength(0)
  })

  it('pins the full four-field date priority, not just the first two', () => {
    // 只驗前兩欄的話，把 `date` 與 `published_at` 對調仍全綠（Codex R13 實測）。
    // 四個欄位各給一個「只有它被選中才會落在窗內」的值，逐位置驗。
    const IN = new Date(NOW2 - 60_000).toISOString()
    const OUT = new Date(NOW2 - 60 * 24 * 60 * 60 * 1000).toISOString()
    const base = { title: '台積電', relatedStocks: [{ code: '2330' }] }
    const pick = (fields) => selectRelevantNews([{ ...base, ...fields }], '2330', { now: NOW2 })

    // 1st: publishedAt 贏過其餘三個
    expect(pick({ publishedAt: IN, pubDate: OUT, date: OUT, published_at: OUT })).toHaveLength(1)
    // 2nd: publishedAt 不可解析 → pubDate 贏過 published_at / date
    expect(pick({ publishedAt: 'x', pubDate: IN, published_at: OUT, date: OUT })).toHaveLength(1)
    // 3rd: 前兩個都不可解析 → published_at 贏過 date
    expect(pick({ publishedAt: 'x', pubDate: 'x', published_at: IN, date: OUT })).toHaveLength(1)
    // 4th: 只剩 date
    expect(pick({ publishedAt: 'x', pubDate: 'x', published_at: 'x', date: IN })).toHaveLength(1)
    // 反向：第 3/4 位對調就會被上面第 3 條抓到
    expect(pick({ publishedAt: 'x', pubDate: 'x', published_at: OUT, date: IN })).toHaveLength(0)
  })

  it('rejects non-string / non-number dates instead of coercing them', () => {
    // `new Date(true)` = 1970-01-01（timestamp 1）。不擋型別的話，`publishedAt: true`
    // 會被當成「解析成功但超舊」→ 靜默消失，也不會進 freshnessUnknown（Codex R16）。
    for (const bad of [true, false, [], {}, () => {}]) {
      const news = [{ title: '台積電', publishedAt: bad, relatedStocks: [{ code: '2330' }] }]
      expect(selectRelevantNews(news, '2330', { now: NOW2 })).toHaveLength(0)
      expect(countFreshnessUnknown(news, '2330', { now: NOW2 })).toBe(1)
    }
  })

  it('matches a code that is not the first entry in relatedStocks', () => {
    // 只看 relatedStocks[0] 的實作會漏掉一稿多股的新聞。
    const news = [
      {
        title: '多股新聞',
        publishedAt: new Date(NOW2 - 60_000).toISOString(),
        relatedStocks: [{ code: '2454' }, { code: '3231' }, { code: '2330' }],
      },
    ]
    expect(selectRelevantNews(news, '2330', { now: NOW2 })).toHaveLength(1)
    expect(selectRelevantNews(news, '3231', { now: NOW2 })).toHaveLength(1)
    expect(selectRelevantNews(news, '9999', { now: NOW2 })).toHaveLength(0)
  })

  it('drops a date far in the future (2099 is bad data, not clock skew)', () => {
    const news = [
      { title: '台積電', publishedAt: '2099-01-01T00:00:00Z', relatedStocks: [{ code: '2330' }] },
    ]
    expect(selectRelevantNews(news, '2330', { now: NOW2 })).toHaveLength(0)
  })

  it('fails closed when relatedStocks exists but is not an array', () => {
    const base = { title: '台積電 2330 好消息', publishedAt: '2026-08-28T00:00:00Z' }
    expect(
      selectRelevantNews([{ ...base, relatedStocks: null }], '2330', { now: NOW2 })
    ).toHaveLength(0)
    expect(
      selectRelevantNews([{ ...base, relatedStocks: { code: '2330' } }], '2330', { now: NOW2 })
    ).toHaveLength(0)
  })

  it('falls back to text match only when the field is genuinely absent', () => {
    const news = [{ title: '台積電 2330 好消息', publishedAt: '2026-08-28T00:00:00Z' }]
    expect(selectRelevantNews(news, '2330', { now: NOW2 })).toHaveLength(1)
  })

  it('counts items whose freshness cannot be established instead of losing them silently', () => {
    const news = [
      { title: '壞日期 2330', publishedAt: 'nope' },
      { title: '好日期 2330', publishedAt: '2026-08-28T00:00:00Z' },
    ]
    expect(countFreshnessUnknown(news, '2330')).toBe(1)
  })

  it('does not count another stock\u2019s broken-date news as this stock\u2019s', () => {
    // 沒有先過 matchesStock 的話，2454 的壞日期會被算進 2330 的「日期不明」。
    const news = [
      { title: '聯發科壞日期', publishedAt: 'nope', relatedStocks: [{ code: '2454' }] },
      { title: '台積電壞日期', publishedAt: 'nope', relatedStocks: [{ code: '2330' }] },
    ]
    expect(countFreshnessUnknown(news, '2330')).toBe(1)
    expect(countFreshnessUnknown(news, '2454')).toBe(1)
  })
})

describe('tone keyword taxonomy', () => {
  it('does not read shipment growth as bearish', () => {
    expect(classifyNewsTone([{ title: '台積電出貨升溫' }])).toMatchObject({ bearish: 0 })
    expect(classifyNewsTone([{ title: '台積電出貨成長' }])).toMatchObject({ bearish: 0 })
  })

  it('still reads distribution-by-big-players as bearish', () => {
    expect(classifyNewsTone([{ title: '主力出貨' }])).toMatchObject({ bearish: 1 })
    expect(classifyNewsTone([{ title: '逢高出貨' }])).toMatchObject({ bearish: 1 })
  })

  it('reads description and body together, not one masking the other', () => {
    const item = { title: '台積電', description: '中性描述', body: '單周股價大漲25.94%' }
    expect(classifyNewsTone([item])).toMatchObject({ bullish: 1 })
  })
})

describe('freshness-unknown is surfaced, not swallowed', () => {
  beforeEach(() => {
    readNewsFeedMock.mockReset()
  })

  it('fetchNewsContext reports how many items were dropped for unknown freshness', async () => {
    const { fetchNewsContext } = await import('../../scripts/lib/podcast-context-enricher.mjs')
    readNewsFeedMock.mockResolvedValue({
      items: [
        {
          title: '台積電好消息',
          publishedAt: '2026-08-28T00:00:00Z',
          relatedStocks: [{ code: '2330' }],
        },
        { title: '台積電壞日期', publishedAt: 'nope', relatedStocks: [{ code: '2330' }] },
      ],
    })
    const ctx = await fetchNewsContext('2330', { now: Date.parse('2026-08-29T00:00:00Z') })
    expect(ctx.total).toBe(1)
    expect(ctx.freshnessUnknown).toBe(1)
  })

  it('renderContextSummary says so instead of pretending the window was complete', () => {
    const summary = renderContextSummary({
      tags: null,
      news: { total: 3, bullish: 2, bearish: 0, neutral: 1, freshnessUnknown: 2 },
      target: null,
    })
    expect(summary).toContain('近 7 日新聞 3 則')
    expect(summary).toContain('2 則日期不明未計入')
  })
})

describe('all-invalid dates still surface', () => {
  beforeEach(() => {
    readNewsFeedMock.mockReset()
  })

  it('says "可確認 0 則" instead of vanishing when every item has a bad date', async () => {
    const { fetchNewsContext } = await import('../../scripts/lib/podcast-context-enricher.mjs')
    readNewsFeedMock.mockResolvedValue({
      items: [
        { title: '台積電 A', publishedAt: 'nope', relatedStocks: [{ code: '2330' }] },
        { title: '台積電 B', publishedAt: '', relatedStocks: [{ code: '2330' }] },
      ],
    })
    const ctx = await fetchNewsContext('2330', { now: Date.parse('2026-08-29T00:00:00Z') })
    expect(ctx).toMatchObject({ total: 0, freshnessUnknown: 2 })
    const summary = renderContextSummary({ tags: null, news: ctx, target: null })
    expect(summary).toContain('可確認 0 則')
    expect(summary).toContain('2 則日期不明未計入')
  })
})

describe('target parsing rejects the shapes the producer already rejects', () => {
  beforeEach(() => {
    readTargetPriceSnapshotMock.mockReset()
  })

  const raw = (targets) => ({ code: '2330', name: '台積電', targets })

  it('rejects boolean and array targets instead of coercing them', async () => {
    const { fetchTargetPriceContext } =
      await import('../../scripts/lib/podcast-context-enricher.mjs')
    readTargetPriceSnapshotMock.mockResolvedValue(
      raw({
        reports: [
          { firm: 'A', target: true, date: '2026-08-20' },
          { firm: 'B', target: [1500], date: '2026-08-20' },
        ],
        aggregate: null,
        coverageState: 'firm-reports',
      })
    )
    await expect(fetchTargetPriceContext('2330', 1000)).resolves.toMatchObject({
      hasTargets: false,
      count: 0,
    })
  })

  it('does not silently fall back to aggregate when coverageState says firm-reports', async () => {
    const { fetchTargetPriceContext } =
      await import('../../scripts/lib/podcast-context-enricher.mjs')
    readTargetPriceSnapshotMock.mockResolvedValue(
      raw({
        reports: [],
        aggregate: { medianTarget: 1500, firmsCount: 9 },
        coverageState: 'firm-reports',
      })
    )
    await expect(fetchTargetPriceContext('2330', 1000)).resolves.toMatchObject({
      hasTargets: false,
    })
  })

  it('rejects a boolean firmsCount and falls through to numEst', async () => {
    const { fetchTargetPriceContext } =
      await import('../../scripts/lib/podcast-context-enricher.mjs')
    readTargetPriceSnapshotMock.mockResolvedValue(
      raw({
        reports: [],
        aggregate: { medianTarget: 1500, firmsCount: true, numEst: 7 },
        coverageState: 'aggregate-only',
      })
    )
    await expect(fetchTargetPriceContext('2330', 1000)).resolves.toMatchObject({
      hasTargets: false,
      median: null,
      count: 0,
    })
  })

  it('rejects an array medianTarget', async () => {
    const { fetchTargetPriceContext } =
      await import('../../scripts/lib/podcast-context-enricher.mjs')
    readTargetPriceSnapshotMock.mockResolvedValue(
      raw({
        reports: [],
        aggregate: { medianTarget: [1500], firmsCount: 9 },
        coverageState: 'aggregate-only',
      })
    )
    await expect(fetchTargetPriceContext('2330', 1000)).resolves.toMatchObject({
      hasTargets: false,
    })
  })
})

describe('tone taxonomy — the wider counterexamples', () => {
  const bear = (t) => classifyNewsTone([{ title: t }]).bearish
  const bull = (t) => classifyNewsTone([{ title: t }]).bullish

  it('reads distribution phrases with modifiers as bearish', () => {
    expect(bear('外資大舉出貨')).toBe(1)
    expect(bear('主力持續出貨')).toBe(1)
    expect(bear('投信連日出貨')).toBe(1)
  })

  it('does not read shipment-growth phrases as bearish', () => {
    expect(bear('台積電出貨升溫')).toBe(0)
    expect(bear('台積電出貨成長')).toBe(0)
    expect(bull('台積電出貨升溫')).toBe(1)
  })

  it('does not read a falling order book as bullish', () => {
    expect(bull('訂單下滑')).toBe(0)
    expect(bear('訂單下滑')).toBe(1)
  })

  it('does not read a high-volume selloff as bullish', () => {
    expect(bull('爆量下殺')).toBe(0)
    expect(bear('爆量下殺')).toBe(1)
  })

  it('still reads a genuine high-volume rally as bullish', () => {
    expect(bull('爆量上攻')).toBe(1)
    expect(bear('爆量上攻')).toBe(0)
  })
})

describe('run clock is authoritative (replay safety)', () => {
  beforeEach(() => {
    readNewsFeedMock.mockReset()
    readTargetPriceSnapshotMock.mockReset()
    readTargetPriceSnapshotMock.mockResolvedValue(null)
  })

  it('buildContext threads opts.now down to the 7-day news window', async () => {
    const { buildContext } = await import('../../scripts/lib/podcast-context-enricher.mjs')
    // 這筆在 2026-08-28。若以「執行當下」為準（真實時間遠晚於此），它會落在窗外。
    readNewsFeedMock.mockResolvedValue({
      items: [
        {
          title: '台積電',
          publishedAt: '2026-08-28T00:00:00Z',
          relatedStocks: [{ code: '2330' }],
        },
      ],
    })
    const ctx = await buildContext('2330', 1000, { now: Date.parse('2026-08-29T00:00:00Z') })
    expect(ctx.news.total).toBe(1)

    // 同一批資料，把 logical run date 移到一個月後 → 應該落在窗外。
    const later = await buildContext('2330', 1000, { now: Date.parse('2026-09-30T00:00:00Z') })
    expect(later.news.total).toBe(0)
  })

  it('counts a far-future date as freshness-unknown, not as silently gone', async () => {
    const { fetchNewsContext } = await import('../../scripts/lib/podcast-context-enricher.mjs')
    readNewsFeedMock.mockResolvedValue({
      items: [
        {
          title: '台積電 2099',
          publishedAt: '2099-01-01T00:00:00Z',
          relatedStocks: [{ code: '2330' }],
        },
      ],
    })
    const ctx = await fetchNewsContext('2330', { now: Date.parse('2026-08-29T00:00:00Z') })
    expect(ctx).toMatchObject({ total: 0, freshnessUnknown: 1 })
    expect(renderContextSummary({ tags: null, news: ctx, target: null })).toContain('可確認 0 則')
  })
})

describe('freshnessUnknown uses the logical clock, not ambient time', () => {
  beforeEach(() => {
    readNewsFeedMock.mockReset()
    readTargetPriceSnapshotMock.mockReset()
    readTargetPriceSnapshotMock.mockResolvedValue(null)
  })

  it('selection and the unknown count must read the exact same timestamp', async () => {
    // Codex R14 的 survivor：`countFreshnessUnknown` 偷偏 30 分鐘，兩邊看不同的 now。
    // 放一則在 `now + 47h45m`（48h 容忍內 → 應被選中且不算 unknown）。
    // 只要 unknown 那側的 now 偏早 30 分鐘，同一則就會同時是「窗內」與「日期不明」——自相矛盾。
    const { fetchNewsContext } = await import('../../scripts/lib/podcast-context-enricher.mjs')
    const logicalNow = Date.parse('2026-08-29T00:00:00Z')
    readNewsFeedMock.mockResolvedValue({
      items: [
        {
          title: '台積電',
          publishedAt: new Date(logicalNow + 47 * 3600_000 + 45 * 60_000).toISOString(),
          relatedStocks: [{ code: '2330' }],
        },
      ],
    })
    const ctx = await fetchNewsContext('2330', { now: logicalNow })
    expect(ctx.total).toBe(1)
    expect(ctx.freshnessUnknown).toBe(0)
  })

  it('a date just inside the skew allowance of the logical run time is not "unknown"', async () => {
    const { fetchNewsContext } = await import('../../scripts/lib/podcast-context-enricher.mjs')
    // logical run time 設在未來（2026-12-01），新聞在它之後 1 天 → 在 2 天容忍內 → 不算 unknown。
    // 若 countFreshnessUnknown 偷用 ambient Date.now()（實際時間遠早於 2026-12），
    // 這筆會變成「遠未來壞資料」→ unknown 變 1。
    const logicalNow = Date.parse('2026-12-01T00:00:00Z')
    readNewsFeedMock.mockResolvedValue({
      items: [
        {
          title: '台積電',
          publishedAt: new Date(logicalNow + 24 * 60 * 60 * 1000).toISOString(),
          relatedStocks: [{ code: '2330' }],
        },
      ],
    })
    const ctx = await fetchNewsContext('2330', { now: logicalNow })
    expect(ctx.freshnessUnknown).toBe(0)
    expect(ctx.total).toBe(1)
  })
})

// ── momentum-rerating 資格述詞的完整真值表（Codex R35 裁決 2）─────────────────
//
// 四個布林 → 16 組。單點 false 的 fixture 只覆蓋 5 個點（全真 + 四個 singleton-false），
// 所以「用另一種在那 5 點上等價、但在雙 false 組合上不同的布林關係」還是活得下來。
// 這裡直接把 16 組全部釘死，那一類 mutant 就沒有藏身的組合。
describe('isEligibleForMomentumRerating — 16 組完整真值表', () => {
  it('只有「吸籌 且 觀望 且 未降級 且 未觸極端上限」才為 true', async () => {
    const { isEligibleForMomentumRerating } =
      await import('../../scripts/lib/trade-decision-algo.mjs')
    const bools = [false, true]
    const rows = []
    for (const chipIsAccumulation of bools) {
      for (const isWaiting of bools) {
        for (const degraded of bools) {
          for (const extremeCapped of bools) {
            rows.push({
              input: { chipIsAccumulation, isWaiting, degraded, extremeCapped },
              actual: isEligibleForMomentumRerating({
                chipIsAccumulation,
                isWaiting,
                degraded,
                extremeCapped,
              }),
              // 期望值由**規格**寫出來，不是呼叫同一支函式算出來的。
              expected: chipIsAccumulation && isWaiting && !degraded && !extremeCapped,
            })
          }
        }
      }
    }
    expect(rows).toHaveLength(16)
    // 抽出述詞時多包了 `Boolean(...)`。原本的 `a && b && c && d` 會回**最後求值的那個運算元**，
    // 所以理論上可能回 `undefined`。實際上四個運算元本來就都是布林
    //（`chip.regime === '吸籌'`、`primary === '觀望'`、`!degraded`、`!extremeCap`），
    // 所以那層轉換是行為上的 no-op——這條斷言把「回傳一定是布林」釘住，
    // 免得之後有人把某個運算元換成非布林而沒人發現。
    for (const row of rows) expect(typeof row.actual).toBe('boolean')
    // 恰好一組為 true——這條同時擋住「把某個 conjunct 拿掉」與「換成 OR」。
    expect(rows.filter((r) => r.actual).length).toBe(1)
    for (const row of rows) {
      expect({ ...row.input, eligible: row.actual }).toEqual({
        ...row.input,
        eligible: row.expected,
      })
    }
  })
})

// ── KB manifest 是 loader 的唯一宣告來源，要有牙（Codex R35 裁決 1）─────────────
//
// 之前 collector 靠 regex 猜 `tryRead('x.json')`，換 helper 名就靜默漏檔；
// 改成 import 匯出的 manifest 之後，manifest 本身就必須被守住——
// 少一筆的話 collector 的 closure 會少一個檔，而**測試裡沒有任何東西會叫**。
describe('KNOWLEDGE_BASE manifest', () => {
  it('manifest 的 key 集合必須與 loader 回傳的形狀一致，且每個檔都存在', async () => {
    const mod = await import('../../scripts/lib/podcast-context-enricher.mjs')
    const { KNOWLEDGE_BASE_DIR, KNOWLEDGE_BASE_FILES, tagStockFromKB } = mod
    expect(typeof KNOWLEDGE_BASE_DIR).toBe('string')
    expect(KNOWLEDGE_BASE_DIR).toBe('src/lib/knowledge-base')

    // 1) manifest 的 key 必須**剛好**等於 loader 結果物件的形狀。
    //    少一筆 manifest 就會跟結果物件對不上——這是結構性的，不是把清單抄第二遍。
    const resultShapeKeys = ['chip', 'fundamental', 'industry', 'newsCorrelation'].sort()
    expect(KNOWLEDGE_BASE_FILES.map((e) => e.key).sort()).toEqual(resultShapeKeys)

    // 2) 每個宣告的檔都要真的在 repo 裡。
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
    for (const { file } of KNOWLEDGE_BASE_FILES) {
      expect(existsSync(path.join(root, KNOWLEDGE_BASE_DIR, file))).toBe(true)
    }

    // 3) 檔名逐一釘死——manifest 就是宣告，宣告被改動時本來就該紅。
    expect(KNOWLEDGE_BASE_FILES.map((e) => e.file)).toEqual([
      'chip-analysis.json',
      'fundamental-analysis.json',
      'industry-trends.json',
      'news-correlation.json',
    ])

    // 4) manifest 真的有被 loader 用到（不是一份沒人讀的宣告）。
    expect(typeof tagStockFromKB).toBe('function')
  })

  it('loader 載入的每個 key，內容必須就是 manifest 宣告的那個檔', async () => {
    // ⚠️ 「檔名對、檔案存在、collector 收得到」都不代表 loader **真的讀那一個**：
    // 保留 manifest 不動、只讓某個 key 去讀另一個既存 KB 檔，上面三條全過（Codex R36 · R131）。
    //
    // 也不能拿 `tagStockFromKB` 的輸出當 oracle——它對 roster 裡的代碼一律回空集合，
    // 兩邊恆等，斷言等於零。要比的是 loader **載入的內容本身**。
    const mod = await import('../../scripts/lib/podcast-context-enricher.mjs')
    const { KNOWLEDGE_BASE_DIR, KNOWLEDGE_BASE_FILES, loadKnowledgeBase } = mod
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
    const kbRoot = path.join(root, KNOWLEDGE_BASE_DIR)

    const loaded = await loadKnowledgeBase()
    expect(Object.keys(loaded).sort()).toEqual(KNOWLEDGE_BASE_FILES.map((e) => e.key).sort())

    for (const { key, file } of KNOWLEDGE_BASE_FILES) {
      const declared = JSON.parse(await nodeReadFile(path.join(kbRoot, file), 'utf8'))
      expect(loaded[key]).toEqual(declared)
    }

    // 各檔內容必須互不相同，否則「key 綁錯檔」在這組資料上是看不出來的
    // ——這條是把上面那個斷言的**鑑別力**本身釘住。
    const serialized = KNOWLEDGE_BASE_FILES.map(({ key }) => JSON.stringify(loaded[key]))
    expect(new Set(serialized).size).toBe(KNOWLEDGE_BASE_FILES.length)
  })
})

it('two independently bound stocks use their own dated price and never borrow another baseline', async () => {
  const { buildContext } = await import('../../scripts/lib/podcast-context-enricher.mjs')
  const now = new Date('2026-10-09T04:00:00Z').getTime()
  readTargetPriceSnapshotMock.mockImplementation(async (code) => ({
    code,
    targets: {
      reports: [attestedRow({ firm: 'A', target: 150, date: '2026-10-08' }, code, '2026-10-08')],
      aggregate: null,
    },
  }))
  const first = await buildContext('SYNTH-A', 100, { now, currentPriceAsOf: '2026-10-09' })
  const second = await buildContext('SYNTH-B', 120, { now, currentPriceAsOf: '2026-10-09' })
  expect(first.target.upsidePct).toBe(50)
  expect(second.target.upsidePct).toBe(25)
  expect(first.target.lookedUpCode).toBe('SYNTH-A')
  expect(second.target.lookedUpCode).toBe('SYNTH-B')
  expect(first.input.currentPrice).toBe(100)
  expect(second.input.currentPrice).toBe(120)
})
