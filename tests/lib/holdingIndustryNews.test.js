// @ts-check
import { describe, expect, it } from 'vitest'
import {
  buildIndustryNewsItems,
  buildIndustryNewsItemsFromNewsEvents,
  dayDelta,
  dayLabel,
  deriveImpactLevel,
  eventMentionsStock,
  normalizeEventForCard,
  _internal,
} from '../../src/lib/holdingIndustryNews.js'

describe('dayDelta', () => {
  it('returns positive for future date', () => {
    expect(dayDelta('2026-05-18', '2026-05-21')).toBe(3)
  })
  it('returns negative for past date', () => {
    expect(dayDelta('2026-05-18', '2026-05-15')).toBe(-3)
  })
  it('returns 0 for same date', () => {
    expect(dayDelta('2026-05-18', '2026-05-18')).toBe(0)
  })
  it('returns null for malformed input', () => {
    expect(dayDelta('not-a-date', '2026-05-18')).toBeNull()
    expect(dayDelta('2026-05-18', '')).toBeNull()
  })
})

describe('dayLabel', () => {
  it('returns 今天 for delta 0', () => {
    expect(dayLabel(0)).toBe('今天')
  })
  it('returns 昨日 for -1', () => {
    expect(dayLabel(-1)).toBe('昨日')
  })
  it('returns 明天 for 1', () => {
    expect(dayLabel(1)).toBe('明天')
  })
  it('returns +Nd for >1', () => {
    expect(dayLabel(3)).toBe('+3d')
    expect(dayLabel(8)).toBe('+8d')
  })
  it('returns -Nd for <-1', () => {
    expect(dayLabel(-3)).toBe('-3d')
    expect(dayLabel(-8)).toBe('-8d')
  })
})

describe('deriveImpactLevel', () => {
  it('honors explicit impactLevel', () => {
    expect(deriveImpactLevel({ impactLevel: 'high' })).toBe('high')
    expect(deriveImpactLevel({ impactLevel: 'med' })).toBe('med')
    expect(deriveImpactLevel({ impactLevel: 'low' })).toBe('low')
  })
  it('derives high from 法說會 / 除息 / 除權 / 財報 keywords', () => {
    expect(deriveImpactLevel({ title: '台達電 Q1 法說會（盤後）' })).toBe('high')
    expect(deriveImpactLevel({ title: '台達電除息日（每股 7.5 元）' })).toBe('high')
    expect(deriveImpactLevel({ title: '2330 Q3 財報公布' })).toBe('high')
    expect(deriveImpactLevel({ title: '台積電現金增資' })).toBe('high')
  })
  it('derives med for AI-flagged events', () => {
    expect(deriveImpactLevel({ source: 'eventAssessments', title: '主力動態' })).toBe('med')
    expect(deriveImpactLevel({ aiAssessed: true, title: '走勢異常' })).toBe('med')
  })
  it('normalizes legacy "medium" / "moderate" impact strings to "med" (Codex R1 fix)', () => {
    expect(deriveImpactLevel({ impact: 'medium', title: '一般新聞' })).toBe('med')
    expect(deriveImpactLevel({ impactLevel: 'Medium' })).toBe('med')
    expect(deriveImpactLevel({ impact: 'MODERATE' })).toBe('med')
  })
  it('derives med for 警示/警告 keywords', () => {
    expect(deriveImpactLevel({ title: '注意股警示通知' })).toBe('med')
  })
  it('defaults to low', () => {
    expect(deriveImpactLevel({ title: '一般新聞' })).toBe('low')
    expect(deriveImpactLevel({})).toBe('low')
  })
})

describe('eventMentionsStock', () => {
  it('matches by literal code in stocks array', () => {
    expect(eventMentionsStock({ stocks: ['2308', '2330'], title: 'Q1' }, '2308', '台達電')).toBe(
      true
    )
  })
  it('matches by stock name in title', () => {
    expect(eventMentionsStock({ stocks: [], title: '台達電 Q1 法說會' }, '2308', '台達電')).toBe(
      true
    )
  })
  it('matches stocks array with object entries', () => {
    expect(
      eventMentionsStock(
        { stocks: [{ code: '2308', name: '台達電' }], title: 'Q1' },
        '2308',
        '台達電'
      )
    ).toBe(true)
  })
  it('returns false when neither code nor name matches', () => {
    expect(eventMentionsStock({ stocks: [], title: '一般新聞' }, '2308', '台達電')).toBe(false)
  })
})

describe('normalizeEventForCard', () => {
  it('converts YYYY/MM/DD to YYYY-MM-DD and computes dayDelta', () => {
    const normalized = normalizeEventForCard(
      {
        date: '2026/05/18',
        time: '15:00',
        title: '台達電 Q1 法說會',
        source: '公開資訊觀測站',
      },
      '2026-05-18'
    )
    expect(normalized?.date).toBe('2026-05-18')
    expect(normalized?.dayDelta).toBe(0)
    expect(normalized?.impactLevel).toBe('high')
  })
  it('returns null for malformed date', () => {
    expect(normalizeEventForCard({ date: 'invalid', title: 'X' }, '2026-05-18')).toBeNull()
  })
  it('returns null when title is missing', () => {
    expect(normalizeEventForCard({ date: '2026-05-18', title: '' }, '2026-05-18')).toBeNull()
  })
})

describe('buildIndustryNewsItems', () => {
  const stockCode = '2308'
  const stockName = '台達電'

  function makeReport(overrides = {}) {
    return {
      eventCorrelations: [
        {
          date: '2026-05-18',
          time: '15:00',
          title: '台達電 Q1 法說會（盤後）',
          source: '公開資訊觀測站',
          stocks: ['2308'],
        },
      ],
      eventAssessments: [
        {
          date: '2026-05-21',
          time: '09:00',
          title: '台達電除息日（每股 7.5 元）',
          source: '公開資訊觀測站',
          stocks: [{ code: '2308', name: '台達電' }],
        },
      ],
      pendingEvents: [],
      needsReview: [],
      ...overrides,
    }
  }

  it('returns items merged from all 4 event arrays', () => {
    const items = buildIndustryNewsItems({
      stockCode,
      stockName,
      report: makeReport(),
      now: new Date('2026-05-18T08:00:00.000Z'),
    })
    expect(items).toHaveLength(2)
    const titles = items.map((i) => i.title)
    expect(titles).toContain('台達電 Q1 法說會（盤後）')
    expect(titles).toContain('台達電除息日（每股 7.5 元）')
  })

  it('filters to events that mention the stock', () => {
    const report = makeReport({
      eventCorrelations: [
        ...makeReport().eventCorrelations,
        { date: '2026-05-19', title: '台積電法說會', stocks: ['2330'] },
      ],
    })
    const items = buildIndustryNewsItems({
      stockCode,
      stockName,
      report,
      now: new Date('2026-05-18T08:00:00.000Z'),
    })
    expect(items.map((i) => i.title)).not.toContain('台積電法說會')
  })

  it('sorts by dayDelta ascending', () => {
    const report = makeReport({
      eventCorrelations: [
        { date: '2026-05-20', title: '台達電 A', stocks: ['2308'] },
        { date: '2026-05-15', title: '台達電 B', stocks: ['2308'] },
        { date: '2026-05-18', title: '台達電 C', stocks: ['2308'] },
      ],
      eventAssessments: [],
    })
    const items = buildIndustryNewsItems({
      stockCode,
      stockName,
      report,
      now: new Date('2026-05-18T08:00:00.000Z'),
    })
    expect(items.map((i) => i.dayDelta)).toEqual([-3, 0, 2])
  })

  it('filters out events beyond ±8 days', () => {
    const report = makeReport({
      eventCorrelations: [
        { date: '2026-05-18', title: '今天', stocks: ['2308'] },
        { date: '2026-05-30', title: '太遠了', stocks: ['2308'] },
        { date: '2026-05-09', title: '太久了', stocks: ['2308'] },
      ],
      eventAssessments: [],
    })
    const items = buildIndustryNewsItems({
      stockCode,
      stockName,
      report,
      now: new Date('2026-05-18T08:00:00.000Z'),
    })
    expect(items.map((i) => i.title)).toEqual(['今天'])
  })

  it('dedupes by (date, title)', () => {
    const report = makeReport({
      eventCorrelations: [{ date: '2026-05-18', title: '相同事件', stocks: ['2308'] }],
      eventAssessments: [{ date: '2026-05-18', title: '相同事件', stocks: ['2308'] }],
    })
    const items = buildIndustryNewsItems({
      stockCode,
      stockName,
      report,
      now: new Date('2026-05-18T08:00:00.000Z'),
    })
    expect(items).toHaveLength(1)
  })

  it('returns empty array for null report', () => {
    const items = buildIndustryNewsItems({
      stockCode,
      stockName,
      report: null,
      now: new Date('2026-05-18T08:00:00.000Z'),
    })
    expect(items).toEqual([])
  })
})

describe('buildIndustryNewsItemsFromNewsEvents', () => {
  const stockCode = '2308'
  const stockName = '台達電'

  function sampleNewsEvent(overrides = {}) {
    return {
      title: '台達電 主力增持 · 法說會聚焦 AI 散熱',
      source: '經濟日報',
      pubDate: '2026-05-18T09:30:00+08:00',
      relatedStocks: [{ code: '2308', name: '台達電' }],
      ...overrides,
    }
  }

  it('B1 propagates qualityTier and initializes 觀點 tag for editorial-opinion rows in enforce mode', () => {
    const normalized = _internal.normalizeNewsEventForCard(
      sampleNewsEvent({
        qualityTier: 'editorial-opinion',
        qualityPolicyMode: 'enforce',
      }),
      '2026-05-18'
    )

    expect(normalized).toMatchObject({
      qualityTier: 'editorial-opinion',
      qualityPolicyMode: 'enforce',
      tags: ['觀點'],
    })
  })

  it('B2 defaults tags to [] when no quality tier exists', () => {
    const normalized = _internal.normalizeNewsEventForCard(sampleNewsEvent(), '2026-05-18')

    expect(normalized).toMatchObject({
      qualityTier: '',
      tags: [],
    })
  })

  it('B3 passes editorial tags through the full news-event selector', () => {
    const items = buildIndustryNewsItemsFromNewsEvents({
      stockCode,
      stockName,
      newsEvents: [
        sampleNewsEvent({
          qualityTier: 'editorial-opinion',
          qualityPolicyMode: 'enforce',
        }),
      ],
      now: new Date('2026-05-18T08:00:00.000Z'),
    })

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      qualityTier: 'editorial-opinion',
      tags: ['觀點'],
    })
  })

  it('B4 filters hard-tier news events under enforce mode', () => {
    const items = buildIndustryNewsItemsFromNewsEvents({
      stockCode,
      stockName,
      qualityPolicyMode: 'enforce',
      newsEvents: [
        sampleNewsEvent({
          title: '台達電 今日股價與討論-股市爆料同學會',
          link: 'https://www.cmoney.tw/forum/article/1',
          qualityTier: 'hard',
        }),
        sampleNewsEvent({
          title: '台達電乾淨新聞',
        }),
      ],
      now: new Date('2026-05-18T08:00:00.000Z'),
    })

    expect(items).toHaveLength(1)
    expect(items[0].title).toBe('台達電乾淨新聞')
  })

  it('filters by relatedStocks[].code match', () => {
    const items = buildIndustryNewsItemsFromNewsEvents({
      stockCode,
      stockName,
      newsEvents: [
        sampleNewsEvent(),
        sampleNewsEvent({
          title: '台積電 新訂單',
          relatedStocks: [{ code: '2330', name: '台積電' }],
        }),
      ],
      now: new Date('2026-05-18T08:00:00.000Z'),
    })
    expect(items).toHaveLength(1)
    expect(items[0].title).toBe('台達電 主力增持 · 法說會聚焦 AI 散熱')
  })

  it('filters by relatedStocks[].name substring', () => {
    const items = buildIndustryNewsItemsFromNewsEvents({
      stockCode,
      stockName,
      newsEvents: [
        sampleNewsEvent({
          title: '產業前景觀察',
          relatedStocks: [{ code: '0000', name: '台達電 (DELTA)' }],
        }),
      ],
      now: new Date('2026-05-18T08:00:00.000Z'),
    })
    expect(items).toHaveLength(1)
  })

  it('falls back to title substring when relatedStocks misses', () => {
    const items = buildIndustryNewsItemsFromNewsEvents({
      stockCode,
      stockName,
      newsEvents: [
        sampleNewsEvent({
          title: '台達電 利多消息',
          relatedStocks: [],
        }),
      ],
      now: new Date('2026-05-18T08:00:00.000Z'),
    })
    expect(items).toHaveLength(1)
  })

  it('uses pubDate ISO for dayDelta + time extraction', () => {
    const items = buildIndustryNewsItemsFromNewsEvents({
      stockCode,
      stockName,
      newsEvents: [sampleNewsEvent({ pubDate: '2026-05-15T09:30:00+08:00' })],
      now: new Date('2026-05-18T08:00:00.000Z'),
    })
    expect(items[0].dayDelta).toBe(-3)
    expect(items[0].time).toBe('09:30')
  })

  it('projects Z timestamp newsEvent time to the Taipei clock', () => {
    const items = buildIndustryNewsItemsFromNewsEvents({
      stockCode,
      stockName,
      newsEvents: [sampleNewsEvent({ pubDate: '2024-05-18T10:30:00Z' })],
      now: new Date('2024-05-18T12:00:00Z'),
    })

    expect(items).toHaveLength(1)
    expect(items[0].date).toBe('2024-05-18')
    expect(items[0].time).toBe('18:30')
  })

  it('filters out events beyond ±8 days', () => {
    const items = buildIndustryNewsItemsFromNewsEvents({
      stockCode,
      stockName,
      newsEvents: [
        sampleNewsEvent({ pubDate: '2026-05-18T09:30:00+08:00' }),
        sampleNewsEvent({ title: 'too far', pubDate: '2026-05-30T09:30:00+08:00' }),
      ],
      now: new Date('2026-05-18T08:00:00.000Z'),
    })
    expect(items.map((i) => i.title)).not.toContain('too far')
  })

  it('dedupes by (date, title)', () => {
    const items = buildIndustryNewsItemsFromNewsEvents({
      stockCode,
      stockName,
      newsEvents: [sampleNewsEvent(), sampleNewsEvent()],
      now: new Date('2026-05-18T08:00:00.000Z'),
    })
    expect(items).toHaveLength(1)
  })

  it('parses RFC 2822 pubDate (Google News RSS native format · audit 2026-05-18)', () => {
    // Live VM probe found production pubDate is RFC 2822 like
    // "Mon, 18 May 2026 09:19:12 GMT" — Google News RSS native format.
    // Previous slice(0,10) approach produced "Mon, 18 Ma" → ISO regex fail
    // → all news items filtered out → drawer always empty.
    const items = buildIndustryNewsItemsFromNewsEvents({
      stockCode: '2313',
      stockName: '華通',
      newsEvents: [
        {
          title: '台股修正回檔 法人搶買哪些族群？這些受青睞 - UDN',
          source: 'UDN',
          pubDate: 'Mon, 18 May 2026 09:19:12 GMT',
          relatedStocks: [{ code: '2313', name: '華通' }],
          stocks: ['華通 2313'],
        },
      ],
      now: new Date('2026-05-18T08:00:00.000Z'),
    })
    expect(items).toHaveLength(1)
    expect(items[0].date).toBe('2026-05-18')
  })

  it('matches stocks string-array shape (post-normalizeEventRecord · audit 2026-05-18)', () => {
    // After eventUtils.normalizeEventRecord, the event has
    // `stocks: ["name code", ...]` (parsed string array) instead of
    // `relatedStocks: [{code, name}]`. The selector must handle BOTH.
    const items = buildIndustryNewsItemsFromNewsEvents({
      stockCode: '2313',
      stockName: '華通',
      newsEvents: [
        {
          title: '低軌衛星噴上宇宙！華通等強攻漲停',
          source: 'FTNN',
          pubDate: '2026-05-18T09:30:00+08:00',
          stocks: ['華通 2313', '昇達科 3491'],
          // NOTE: no relatedStocks field — matches the post-normalization shape
        },
      ],
      now: new Date('2026-05-18T08:00:00.000Z'),
    })
    expect(items).toHaveLength(1)
    expect(items[0].title).toBe('低軌衛星噴上宇宙！華通等強攻漲停')
  })

  it('returns empty when newsEvents is null', () => {
    const items = buildIndustryNewsItemsFromNewsEvents({
      stockCode,
      stockName,
      newsEvents: null,
      now: new Date('2026-05-18T08:00:00.000Z'),
    })
    expect(items).toEqual([])
  })

  it('P-16 sorts news events newest-first and preserves only safe article links', () => {
    const items = buildIndustryNewsItemsFromNewsEvents({
      stockCode,
      stockName,
      newsEvents: [
        sampleNewsEvent({
          title: '7天前消息',
          pubDate: '2026-05-11T09:00:00+08:00',
          link: 'javascript:alert(1)',
        }),
        sampleNewsEvent({
          title: '今天消息',
          pubDate: '2026-05-18T10:00:00+08:00',
          link: 'https://example.com/today',
        }),
        sampleNewsEvent({
          title: '3天前消息',
          pubDate: '2026-05-15T09:00:00+08:00',
          link: 'https://example.com/3d',
        }),
      ],
      now: new Date('2026-05-18T12:00:00+08:00'),
    })
    expect(items.map((item) => item.title)).toEqual(['今天消息', '3天前消息', '7天前消息'])
    expect(items[0].link).toBe('https://example.com/today')
    expect(items[1].link).toBe('https://example.com/3d')
    expect(items[2].link).toBeNull()
  })
})
