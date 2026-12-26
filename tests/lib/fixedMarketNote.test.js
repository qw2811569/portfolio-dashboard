import { describe, expect, it } from 'vitest'
import { buildFixedCalendarEvents } from '../../src/lib/calendarFixedEvents.js'
import {
  buildFixedMarketNote,
  cleanNewsTitle,
  FIXED_MARKET_NOTE_SCHEMA_VERSION,
  HOLDINGS_STALE_CALENDAR_DAYS,
  isFixedMarketNote,
  isSafeHttpUrl,
  renderFixedMarketNotePlainText,
  summarizeFixedMarketNote,
} from '../../src/lib/fixedMarketNote.js'
import { readDayValuation } from '../../src/lib/dayValuation.js'
import { applyTradeEntryToHoldings } from '../../src/lib/holdings.js'

const DATA_DATE = '2026-12-22'

function buildSampleInput(overrides = {}) {
  const holdings = [
    { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
    { code: '2317', name: '鴻海', qty: 2000, cost: 180, type: '股票' },
    { code: '2454', name: '聯發科', qty: 500, cost: 1200, type: '股票' },
    { code: '2308', name: '台達電', qty: 1000, cost: 350, type: '股票' },
    { code: '2881', name: '富邦金', qty: 3000, cost: 80, type: '股票' },
    { code: '0050', name: '元大台灣50', qty: 2000, cost: 170, type: 'ETF' },
    { code: '2382', name: '廣達', qty: 1000, cost: 260, type: '股票' },
    { code: '030001', name: '示範權證', qty: 10000, cost: 1.5, type: '權證' },
  ]
  const closePrices = {
    2330: { close: 1020, previousClose: 1000 }, // +20,000
    2317: { close: 195, previousClose: 200 }, // -10,000
    2454: { close: 1320, previousClose: 1300 }, // +10,000
    2308: { close: 390, previousClose: 400 }, // -10,000
    2881: { close: 92, previousClose: 90 }, // +6,000
    '0050': { close: 185, previousClose: 184 }, // +2,000
    2382: { close: 280, previousClose: 279 }, // +1,000
  }
  const chips = {
    2330: { verdict: '偏多', reason: '外資連買' },
    2317: { verdict: '偏空', reason: '外資轉賣' },
    2454: { verdict: '偏多', reason: '投信買超' },
    2308: { verdict: '中性', reason: '買賣互見' },
    2881: { verdict: '偏多', reason: '法人同步買' },
    2382: { verdict: '偏空', reason: '調節增加' },
  }
  const previousChips = {
    2330: { verdict: '偏多', reason: '外資買超' },
    2317: { verdict: '偏多', reason: '外資買超' }, // flip!
    2454: { verdict: '中性', reason: '量縮整理' }, // flip!
    2308: { verdict: '中性', reason: '買賣互見' },
    2881: { verdict: '偏多', reason: '法人同步買' },
    2382: { verdict: '偏空', reason: '調節增加' },
  }
  const valuations = {
    2330: { lowerBound: 700, upperBound: 1000, confidence: 'high' }, // +2% above upper
    2317: { lowerBound: 200, upperBound: 280, confidence: 'medium' }, // -3% below lower
    2454: { lowerBound: 800, upperBound: 1100, confidence: 'low' }, // excluded (low confidence)
    2308: { lowerBound: 300, upperBound: 450, confidence: 'high' },
    2881: { lowerBound: 70, upperBound: 110, confidence: 'high' },
    2382: { lowerBound: 200, upperBound: 320, confidence: 'high' },
  }
  const newsItems = [
    {
      title: '台積電擴產消息 - 經濟日報',
      link: 'https://example.com/news/2330-1?utm_source=rss',
      qualityTier: 'clean',
      publishedAt: '2026-12-22T09:00:00+08:00',
      relatedStocks: [{ code: '2330', name: '台積電' }],
      source: 'rss-udn',
    },
    {
      title: '台積電重複新聞 - 經濟日報',
      link: 'https://example.com/news/2330-1?utm_source=other',
      qualityTier: 'clean',
      publishedAt: '2026-12-22T10:00:00+08:00',
      relatedStocks: [{ code: '2330', name: '台積電' }],
      source: 'rss-udn',
    },
    {
      title: '鴻海伺服器出貨更新 - 鉅亨網',
      link: 'javascript:alert(1)',
      qualityTier: 'clean',
      publishedAt: '2026-12-22T10:00:00+08:00',
      relatedStocks: ['2317'],
      source: 'rss-cnyes',
    },
    {
      title: '鴻海過期新聞 - 鉅亨網',
      link: 'https://example.com/news/2317-old',
      qualityTier: 'clean',
      publishedAt: '2026-12-20T23:59:00+08:00',
      relatedStocks: ['2317'],
      source: 'rss-cnyes',
    },
    {
      title: '聯發科低品質來源 - 某站',
      link: 'https://example.com/news/2454-spam',
      qualityTier: 'low',
      publishedAt: '2026-12-22T11:00:00+08:00',
      relatedStocks: ['2454'],
      source: 'rss-spam',
    },
    {
      title: '未提及公司名的文章 - 鉅亨網',
      link: 'https://example.com/news/2308-nomatch',
      qualityTier: 'clean',
      publishedAt: '2026-12-22T11:00:00+08:00',
      relatedStocks: ['2308'],
      source: 'rss-cnyes',
    },
    {
      title: '台達電電源新訂單 - 工商時報',
      link: 'https://example.com/news/2308-1',
      qualityTier: 'clean',
      publishedAt: '2026-12-21T08:00:00+08:00',
      relatedStocks: ['2308'],
      source: 'rss-ctee',
    },
    {
      title: '富邦金法說摘要 - 聯合報',
      link: 'https://example.com/news/2881-1',
      qualityTier: 'clean',
      publishedAt: '2026-12-22T08:00:00+08:00',
      relatedStocks: ['2881'],
      source: 'rss-udn',
    },
    {
      title: '元大台灣50成交熱絡 - 中央社',
      link: 'https://example.com/news/0050-1',
      qualityTier: 'clean',
      publishedAt: '2026-12-22T08:00:00+08:00',
      relatedStocks: ['0050'],
      source: 'rss-cna',
    },
    {
      title: '廣達營收說明 - 經濟日報',
      link: 'https://example.com/news/2382-1',
      qualityTier: 'clean',
      publishedAt: '2026-12-22T08:00:00+08:00',
      relatedStocks: ['2382'],
      source: 'rss-udn',
    },
    {
      title: '鴻海最新供應鏈動態 - 鉅亨網',
      link: 'https://example.com/news/2317-new',
      qualityTier: 'clean',
      publishedAt: '2026-12-22T12:00:00+08:00',
      relatedStocks: ['2317'],
      source: 'rss-cnyes',
    },
  ]
  return {
    kind: 'morning',
    dataDate: DATA_DATE,
    closeDate: DATA_DATE,
    complianceMode: 'retail',
    holdings,
    holdingsLastChangedDate: '2026-12-01',
    holdingsLastChangedExact: true,
    closePrices,
    chips,
    chipsDate: DATA_DATE,
    previousChips,
    previousChipsDate: '2026-12-21',
    valuations,
    newsItems,
    events: [
      { date: '2026-12-23', title: '央行理監事紀錄', impact: 'medium', catalystType: 'macro' },
    ],
    eventsStatus: 'ok',
    ...overrides,
  }
}

describe('fixedMarketNote', () => {
  it('builds all 9 blocks in exact order with no choice block', () => {
    const note = buildFixedMarketNote(buildSampleInput())

    expect(note.schemaVersion).toBe(FIXED_MARKET_NOTE_SCHEMA_VERSION)
    expect(note.kind).toBe('morning')
    expect(note.dataDate).toBe(DATA_DATE)
    expect(isFixedMarketNote(note)).toBe(true)
    expect(note.blocks.map((b) => b.id)).toEqual([
      'summary',
      'stats',
      'holdings-stale',
      'top-movers',
      'chips-flips',
      'valuation-outliers',
      'news',
      'events',
      'missing',
    ])
    expect(note.blocks.some((b) => b.type === 'choice')).toBe(false)

    // Summary states counts, sources, and no AI
    expect(note.blocks[0].text).toContain('7/8 檔有報價')
    expect(note.blocks[0].text).toContain('5 檔漲、2 檔跌')
    expect(note.blocks[0].text).toContain('12/22 收盤')
    expect(note.blocks[0].text).toContain('沒有用 AI')

    // Stale holdings callout
    expect(note.blocks[2]).toMatchObject({
      type: 'callout',
      tone: 'warn',
      title: '持股清單停在 12/1',
      thresholdDays: HOLDINGS_STALE_CALENDAR_DAYS,
    })

    // Top movers limited to 6 and ordered by |dayPnl| desc, code asc on ties
    const topBlock = note.blocks[3]
    expect(topBlock.rows).toEqual([
      ['台積電', '1,020', '+2.0%', '+20,000', { emphasis: '偏多', text: '外資連買' }],
      ['台達電', '390', '-2.5%', '-10,000', { emphasis: '中性', text: '買賣互見' }],
      ['鴻海', '195', '-2.5%', '-10,000', { emphasis: '偏空', text: '外資轉賣' }],
      ['聯發科', '1,320', '+1.5%', '+10,000', { emphasis: '偏多', text: '投信買超' }],
      ['富邦金', '92', '+2.2%', '+6,000', { emphasis: '偏多', text: '法人同步買' }],
      ['元大台灣50', '185', '+0.5%', '+2,000', '沒有資料'],
    ])

    // Chips flips
    const flipsBlock = note.blocks[4]
    expect(flipsBlock.rows).toEqual([
      ['鴻海', '偏多', { emphasis: '偏空', text: '' }, '外資轉賣'],
      ['聯發科', '中性', { emphasis: '偏多', text: '' }, '投信買超'],
    ])

    // Valuation outliers exclude low confidence (2454)
    const valBlock = note.blocks[5]
    expect(valBlock.rows.map((r) => [r[0], r[3]])).toEqual([
      ['台積電', '高於上緣 2%'],
      ['鴻海', '低於下緣 3%'],
    ])

    // News: clean tier, http(s) only, recent, deduped, name matched, max 5
    const newsBlock = note.blocks[6]
    expect(newsBlock.items).toHaveLength(5)
    expect(newsBlock.items.every((item) => isSafeHttpUrl(item.url))).toBe(true)
    expect(newsBlock.items.map((item) => item.code)).toEqual([
      '2330',
      '2308',
      '2317',
      '2881',
      '0050',
    ])
    expect(newsBlock.items[0].source).toBe('udn')
    expect(newsBlock.items[0].title).toBe('台積電擴產消息')

    // Missing block notes unpriced warrant
    const missingBlock = note.blocks[8]
    expect(missingBlock.items.some((line) => line.includes('1 檔權證沒有 12/22 收盤價'))).toBe(true)
  })

  it('matches Dashboard readDayValuation totals identically', () => {
    const input = buildSampleInput()
    const priceCache = {
      marketDate: input.closeDate,
      prices: Object.fromEntries(
        Object.entries(input.closePrices).map(([code, row]) => [
          code,
          {
            price: row.close,
            yesterday: row.previousClose,
            change: row.close - row.previousClose,
            asOf: input.closeDate,
          },
        ])
      ),
    }
    const expected = readDayValuation(input.holdings, priceCache)
    const note = buildFixedMarketNote(input)
    const stats = note.blocks.find((b) => b.id === 'stats')

    expect(stats.coverage).toBe(`${expected.quotedCount}/${expected.quotableCount} 檔有報價`)
    expect(stats.items[0].rawValue).toBe(expected.today.todayTotalPnl)
    expect(stats.items[0].rawPct).toBeCloseTo(expected.today.todayRetPct, 8)
    expect(stats.items[1].rawValue).toBe(expected.totalPnl)
    expect(stats.items[1].rawPct).toBeCloseTo(expected.totalRetPct, 8)
    expect(stats.items[2].rawValue).toBe(expected.totalValue)
  })

  it('is strictly deterministic for identical input', () => {
    const input = buildSampleInput()
    expect(buildFixedMarketNote(input)).toEqual(buildFixedMarketNote(input))
  })

  it('respects the 14-day stale holdings threshold', () => {
    const freshNote = buildFixedMarketNote(
      buildSampleInput({ holdingsLastChangedDate: '2026-12-09' })
    )
    expect(freshNote.blocks.some((b) => b.id === 'holdings-stale')).toBe(false)

    const staleNote = buildFixedMarketNote(
      buildSampleInput({ holdingsLastChangedDate: '2026-12-08' })
    )
    expect(staleNote.blocks.some((b) => b.id === 'holdings-stale')).toBe(true)

    const approxNote = buildFixedMarketNote(
      buildSampleInput({ holdingsLastChangedDate: '2026-12-01', holdingsLastChangedExact: false })
    )
    expect(approxNote.blocks.find((b) => b.id === 'holdings-stale').title).toBe(
      '持股清單至少自 12/1 起未變動'
    )
  })

  it('handles missing close, chips, valuations, news, 0 holdings, and all warrants honestly', () => {
    const noClose = buildFixedMarketNote(buildSampleInput({ closePrices: {} }))
    expect(noClose.blocks.find((b) => b.id === 'stats').items.map((i) => i.value)).toEqual([
      '—',
      '—',
      '—',
    ])
    expect(noClose.blocks.find((b) => b.id === 'missing').items).toContain(
      '缺少 12/22 收盤價資料。'
    )

    const noChips = buildFixedMarketNote(buildSampleInput({ chips: null, previousChips: null }))
    expect(noChips.blocks.find((b) => b.id === 'chips-flips').emptyText).toBe(
      '缺少籌碼資料，無法比對。'
    )
    expect(noChips.blocks.find((b) => b.id === 'missing').items).toContain('缺少 12/22 籌碼資料。')

    const noVals = buildFixedMarketNote(buildSampleInput({ valuations: null }))
    expect(noVals.blocks.find((b) => b.id === 'valuation-outliers').emptyText).toBe(
      '缺少估值資料，無法比對。'
    )
    expect(noVals.blocks.find((b) => b.id === 'missing').items).toContain(
      '缺少歷史本益比估值資料。'
    )

    const noNews = buildFixedMarketNote(buildSampleInput({ newsItems: null }))
    expect(noNews.blocks.find((b) => b.id === 'news').emptyText).toBe('缺少新聞資料。')
    expect(noNews.blocks.find((b) => b.id === 'missing').items).toContain('缺少新聞資料。')

    const zeroHoldings = buildFixedMarketNote(buildSampleInput({ holdings: [] }))
    expect(zeroHoldings.blocks[0].text).toBe('目前沒有需要報價的持倉。沒有用 AI。')
    expect(zeroHoldings.blocks.find((b) => b.id === 'missing').items).toContain(
      '目前沒有持倉部位。'
    )

    const allWarrants = buildFixedMarketNote(
      buildSampleInput({
        holdings: [{ code: '030001', name: '示範權證', qty: 1000, cost: 2, type: '權證' }],
        closePrices: { 2330: { close: 1000, previousClose: 990 } },
      })
    )
    expect(allWarrants.blocks[0].text).toBe('0/1 檔有報價。沒有用 AI。')
    expect(allWarrants.blocks.find((b) => b.id === 'stats').items.map((i) => i.value)).toEqual([
      '—',
      '—',
      '—',
    ])
    expect(allWarrants.blocks.find((b) => b.id === 'missing').items).toContain(
      '1 檔權證沒有 12/22 收盤價，沒算進損益和市值：示範權證。'
    )
  })

  it('lists missing close stock names up to 5 (then 等 N 檔) for retail morning and closing notes, and hides them in insider mode', () => {
    const holdings = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
      { code: '2317', name: '鴻海', qty: 1000, cost: 180, type: '股票' },
      { code: '2454', name: '聯發科', qty: 1000, cost: 1200, type: '股票' },
      { code: '2308', name: '台達電', qty: 1000, cost: 400, type: '股票' },
      { code: '2881', name: '富邦金', qty: 1000, cost: 80, type: '股票' },
      { code: '2882', name: '國泰金', qty: 1000, cost: 60, type: '股票' },
      { code: '2891', name: '中信金', qty: 1000, cost: 35, type: '股票' },
    ]
    for (const kind of ['morning', 'closing']) {
      const single = buildFixedMarketNote(
        buildSampleInput({
          kind,
          holdings: holdings.slice(0, 3),
          closePrices: {
            2330: { close: 1000, previousClose: 990 },
            2317: { close: 190, previousClose: 185 },
          },
        })
      )
      expect(single.blocks.find((b) => b.id === 'missing').items).toContain(
        '1 檔持股沒有 12/22 收盤價，沒算進損益和市值：聯發科。'
      )

      const six = buildFixedMarketNote(
        buildSampleInput({
          kind,
          holdings,
          closePrices: { 2891: { close: 36, previousClose: 35 } },
        })
      )
      expect(six.blocks.find((b) => b.id === 'missing').items).toContain(
        '6 檔持股沒有 12/22 收盤價，沒算進損益和市值：台積電、鴻海、聯發科、台達電、富邦金 等 6 檔。'
      )

      const insider = buildFixedMarketNote(
        buildSampleInput({
          kind,
          complianceMode: 'insider',
          holdings: holdings.slice(0, 3),
          closePrices: {
            2330: { close: 1000, previousClose: 990 },
            2317: { close: 190, previousClose: 185 },
          },
          events: [],
        })
      )
      expect(insider.blocks.find((b) => b.id === 'missing').items).toContain(
        '1 檔持股沒有 12/22 收盤價，沒算進損益和市值。'
      )
      const serialized = JSON.stringify(insider) + renderFixedMarketNotePlainText(insider)
      expect(serialized).not.toContain('聯發科')
      expect(serialized).not.toContain('2454')
    }
  })

  it('suppresses per-stock details in insider compliance mode', () => {
    const note = buildFixedMarketNote(
      buildSampleInput({
        complianceMode: 'insider',
        events: [
          { date: '2026-12-23', title: '央行理監事紀錄', impact: 'medium', catalystType: 'macro' },
          { date: '2026-12-23', title: '台積電法說', impact: 'high', stocks: ['2330'] },
        ],
      })
    )
    const serialized = JSON.stringify(note)
    expect(serialized).not.toContain('台積電')
    expect(serialized).not.toContain('2330')
    expect(serialized).not.toContain('鴻海')
    expect(serialized).toContain('央行理監事紀錄')
    expect(note.blocks.find((b) => b.id === 'top-movers').type).toBe('notice')
    expect(note.blocks.find((b) => b.id === 'chips-flips').type).toBe('notice')
    expect(note.blocks.find((b) => b.id === 'valuation-outliers').type).toBe('notice')
    expect(note.blocks.find((b) => b.id === 'news').type).toBe('notice')
  })

  it('renders plain text and summary helpers cleanly', () => {
    const note = buildFixedMarketNote(buildSampleInput())
    const meta = summarizeFixedMarketNote(note)
    expect(meta.headline).toBe('12/22 晨報（固定格式）')
    expect(meta.summary).toContain('7/8 檔有報價')

    const text = renderFixedMarketNotePlainText(note)
    expect(text).toContain('晨報 — 截至 12/22')
    expect(text).toContain('12/22 損益：')
    expect(text).toContain('影響最大的六檔')
    expect(text).toContain('台積電擴產消息')
    expect(text).toContain('這份缺什麼')
    expect(text).not.toContain('javascript:')
  })

  it('uses closing-appropriate wording when kind is closing', () => {
    const note = buildFixedMarketNote(
      buildSampleInput({
        kind: 'closing',
        events: [],
        eventsStatus: 'empty',
      })
    )
    expect(note.kind).toBe('closing')
    expect(note.blocks[0].text).toContain('盤後籌碼')
    expect(note.blocks[0].text).not.toContain('當晚籌碼')
    expect(note.blocks.find((b) => b.id === 'events').title).toBe('接下來幾天的事件')
    expect(note.blocks.find((b) => b.id === 'missing').items).toContain('接下來幾天沒有事件。')

    const meta = summarizeFixedMarketNote(note)
    expect(meta.headline).toBe('12/22 收盤分析（固定格式）')
    expect(renderFixedMarketNotePlainText(note)).toContain('收盤分析 — 截至 12/22')
  })

  it('validates safe http(s) URLs strictly', () => {
    expect(isSafeHttpUrl('https://example.com/a')).toBe(true)
    expect(isSafeHttpUrl('http://example.com/a')).toBe(true)
    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeHttpUrl('data:text/html,hi')).toBe(false)
    expect(isSafeHttpUrl('not-a-url')).toBe(false)
    expect(isSafeHttpUrl('')).toBe(false)
  })

  it('preserves hyphens inside news titles and only strips matching outlet suffixes', () => {
    expect(cleanNewsTitle('甲公司 Wi-Fi 7 晶片需求升溫')).toBe('甲公司 Wi-Fi 7 晶片需求升溫')
    expect(cleanNewsTitle('甲公司毛利率 50%-52%')).toBe('甲公司毛利率 50%-52%')
    expect(cleanNewsTitle('甲公司 Wi-Fi 7 晶片需求升溫 - 經濟日報')).toBe(
      '甲公司 Wi-Fi 7 晶片需求升溫'
    )
    expect(cleanNewsTitle('甲公司毛利率 50%-52% - 鉅亨網')).toBe('甲公司毛利率 50%-52%')
    expect(cleanNewsTitle('甲公司新品 - 預估年增 30%')).toBe('甲公司新品 - 預估年增 30%')
    expect(cleanNewsTitle('甲公司發表新品 - 擴產計畫曝光')).toBe('甲公司發表新品 - 擴產計畫曝光')
    expect(cleanNewsTitle('甲公司消息 - 自訂媒體', 'rss-自訂媒體')).toBe('甲公司消息')
    expect(cleanNewsTitle('甲公司消息 - 經濟日報 - 上市櫃')).toBe('甲公司消息')

    const note = buildFixedMarketNote(
      buildSampleInput({
        newsItems: [
          {
            title: '台積電 Wi-Fi 7 晶片需求升溫 - 經濟日報',
            link: 'https://example.com/news/2330-wifi',
            qualityTier: 'clean',
            publishedAt: '2026-12-22T09:00:00+08:00',
            relatedStocks: ['2330'],
            source: 'rss-udn',
          },
          {
            title: '鴻海毛利率 50%-52% - 鉅亨網',
            link: 'https://example.com/news/2317-gm',
            qualityTier: 'clean',
            publishedAt: '2026-12-22T10:00:00+08:00',
            relatedStocks: ['2317'],
            source: 'rss-cnyes',
          },
        ],
      })
    )
    const titles = note.blocks.find((b) => b.id === 'news').items.map((item) => item.title)
    expect(titles).toContain('台積電 Wi-Fi 7 晶片需求升溫')
    expect(titles).toContain('鴻海毛利率 50%-52%')
  })

  it('uses Chinese event impact labels and adds night-session caveat only for morning notes', () => {
    const morningNote = buildFixedMarketNote(
      buildSampleInput({
        kind: 'morning',
        events: [
          { date: '2026-12-23', title: '央行決議', impact: 'high', catalystType: 'macro' },
          { date: '2026-12-24', title: '景氣燈號', impact: 'medium', catalystType: 'macro' },
          { date: '2026-12-25', title: '例行公告', impact: 'low', catalystType: 'macro' },
        ],
      })
    )
    expect(morningNote.blocks.find((b) => b.id === 'events').items).toEqual([
      '12/23 央行決議（高影響）',
      '12/24 景氣燈號（中影響）',
      '12/25 例行公告（低影響）',
    ])
    expect(morningNote.blocks.find((b) => b.id === 'missing').items).toContain(
      '美股和台指期夜盤還沒接，所以這份只講到 12/22 收盤。'
    )

    const closingNote = buildFixedMarketNote(buildSampleInput({ kind: 'closing' }))
    expect(
      closingNote.blocks.find((b) => b.id === 'missing').items.some((line) => line.includes('夜盤'))
    ).toBe(false)
  })

  it('discloses stale previous chips, stale chips date, stale news, and stale events without holiday false alarms', () => {
    const staleNote = buildFixedMarketNote(
      buildSampleInput({
        chipsDate: '2026-12-22',
        previousChipsDate: '2026-12-15',
        newsItems: [],
        newsCollectedDate: '2026-12-17',
        events: [],
        eventsStatus: 'empty',
        eventsGeneratedDate: '2026-12-10',
      })
    )
    expect(staleNote.blocks.find((b) => b.id === 'chips-flips').columns[1]).toBe('12/15')
    expect(staleNote.blocks.find((b) => b.id === 'news').emptyText).toBe('新聞只到 12/17。')
    expect(staleNote.blocks.find((b) => b.id === 'events').emptyText).toBe(
      '事件資料停在 12/10，這幾天有沒有事件不知道。'
    )
    const missing = staleNote.blocks.find((b) => b.id === 'missing').items
    expect(missing).toContain('前一個交易日（12/21）沒有籌碼，改跟 12/15 比。')
    expect(missing).toContain('新聞只到 12/17。')
    expect(missing).toContain('事件資料停在 12/10，這幾天有沒有事件不知道。')
    expect(missing).not.toContain('今天和接下來幾天沒有事件。')

    const oldChipsNote = buildFixedMarketNote(
      buildSampleInput({
        expectedDataDate: '2026-12-22',
        closeDate: '2026-12-22',
        chipsDate: '2026-12-18',
        previousChipsDate: '2026-12-17',
      })
    )
    expect(oldChipsNote.blocks.find((b) => b.id === 'chips-flips').columns).toEqual([
      '股票',
      '12/17',
      '12/18',
      '原因',
    ])
    expect(oldChipsNote.blocks.find((b) => b.id === 'missing').items).toContain(
      '缺少 12/22 籌碼資料，改用 12/18 籌碼。'
    )

    // Both morning and closing use the 1-trading-day staleness threshold:
    // 12/24 -> 12/28 is 1 trading day behind -> stale; 12/23 closing with 12/22 news/events is also stale.
    const closingHolidayNote = buildFixedMarketNote(
      buildSampleInput({
        kind: 'closing',
        dataDate: '2026-12-28',
        closeDate: '2026-12-28',
        chipsDate: '2026-12-28',
        previousChipsDate: '2026-12-24',
        newsItems: [],
        newsCollectedDate: '2026-12-24',
        events: [],
        eventsStatus: 'empty',
        eventsGeneratedDate: '2026-12-24',
      })
    )
    expect(closingHolidayNote.blocks.find((b) => b.id === 'chips-flips').columns).toEqual([
      '股票',
      '前一天',
      '現在',
      '原因',
    ])
    expect(closingHolidayNote.blocks.find((b) => b.id === 'news').emptyText).toBe(
      '新聞只到 12/24。'
    )
    expect(closingHolidayNote.blocks.find((b) => b.id === 'events').emptyText).toBe(
      '事件資料停在 12/24，這幾天有沒有事件不知道。'
    )

    const closingOneDayStale = buildFixedMarketNote(
      buildSampleInput({
        kind: 'closing',
        targetDate: '2026-12-23',
        expectedDataDate: '2026-12-23',
        dataDate: '2026-12-23',
        closeDate: '2026-12-23',
        newsItems: [],
        newsCollectedDate: '2026-12-22',
        events: [],
        eventsStatus: 'empty',
        eventsGeneratedDate: '2026-12-22',
      })
    )
    expect(closingOneDayStale.blocks.find((b) => b.id === 'news').emptyText).toBe(
      '新聞只到 12/22。'
    )
    expect(closingOneDayStale.blocks.find((b) => b.id === 'events').emptyText).toBe(
      '事件資料停在 12/22，這幾天有沒有事件不知道。'
    )

    // Four normal morning dates: previous trading day collected completely -> zero stale warnings.
    for (const [target, expectedData, prevData, expectedMd] of [
      ['2026-12-21', '2026-12-18', '2026-12-17', '12/18'],
      ['2026-12-23', '2026-12-22', '2026-12-21', '12/22'],
      ['2026-12-28', '2026-12-24', '2026-12-23', '12/24'],
      ['2027-01-04', '2026-12-31', '2026-12-30', '12/31'],
    ]) {
      const okMorning = buildFixedMarketNote(
        buildSampleInput({
          kind: 'morning',
          targetDate: target,
          expectedDataDate: expectedData,
          dataDate: expectedData,
          closeDate: expectedData,
          chipsDate: expectedData,
          previousChipsDate: prevData,
          newsItems: [],
          newsCollectedDate: expectedData,
          events: [],
          eventsStatus: 'empty',
          eventsGeneratedDate: expectedData,
        })
      )
      expect(okMorning.blocks.find((b) => b.id === 'chips-flips').columns).toEqual([
        '股票',
        '前一天',
        '現在',
        '原因',
      ])
      expect(okMorning.blocks.find((b) => b.id === 'news').emptyText).toBe(
        `到 ${expectedMd} 為止沒有。`
      )
      expect(okMorning.blocks.find((b) => b.id === 'events').emptyText).toBe('沒有。')
      expect(
        okMorning.blocks
          .find((b) => b.id === 'missing')
          .items.some((line) => /停在|只到/.test(line))
      ).toBe(false)
    }
  })

  it('compares news/events/chips against expectedDataDate, uses 1-trading-day threshold for morning, omits unused news in summary, and flags missing timestamps', () => {
    // 12/24 morning: all collectors stopped at 12/16
    const allStopped = buildFixedMarketNote(
      buildSampleInput({
        kind: 'morning',
        targetDate: '2026-12-24',
        expectedDataDate: '2026-12-23',
        dataDate: '2026-12-16',
        closeDate: '2026-12-16',
        chipsDate: '2026-12-16',
        previousChipsDate: '2026-12-15',
        newsItems: [],
        newsCollectedDate: '2026-12-16',
        events: [],
        eventsStatus: 'empty',
        eventsGeneratedDate: '2026-12-16',
      })
    )
    expect(allStopped.blocks[0].text).not.toContain('新聞')
    expect(allStopped.blocks.find((b) => b.id === 'chips-flips').columns).toEqual([
      '股票',
      '12/15',
      '12/16',
      '原因',
    ])
    expect(allStopped.blocks.find((b) => b.id === 'news').emptyText).toBe('新聞只到 12/16。')
    expect(allStopped.blocks.find((b) => b.id === 'events').emptyText).toBe(
      '事件資料停在 12/16，這幾天有沒有事件不知道。'
    )
    const stoppedMissing = allStopped.blocks.find((b) => b.id === 'missing').items
    expect(stoppedMissing).toContain('缺少 12/23 籌碼資料，改用 12/16 籌碼。')
    expect(stoppedMissing).toContain('新聞只到 12/16。')
    expect(stoppedMissing).toContain('事件資料停在 12/16，這幾天有沒有事件不知道。')

    // 12/22 morning: Monday (12/21) news/events missing, last collected 12/18 -> 1 trading day lag = stale
    const oneDayStale = buildFixedMarketNote(
      buildSampleInput({
        kind: 'morning',
        targetDate: '2026-12-22',
        expectedDataDate: '2026-12-21',
        dataDate: '2026-12-21',
        closeDate: '2026-12-21',
        chipsDate: '2026-12-21',
        previousChipsDate: '2026-12-18',
        newsItems: [],
        newsCollectedDate: '2026-12-18',
        events: [],
        eventsStatus: 'empty',
        eventsGeneratedDate: '2026-12-18',
      })
    )
    expect(oneDayStale.blocks.find((b) => b.id === 'news').emptyText).toBe('新聞只到 12/18。')
    expect(oneDayStale.blocks.find((b) => b.id === 'events').emptyText).toBe(
      '事件資料停在 12/18，這幾天有沒有事件不知道。'
    )

    // Missing/bad timestamps are disclosed explicitly; dates newer than targetDate count as received (backfill).
    const badTimestamps = buildFixedMarketNote(
      buildSampleInput({
        kind: 'morning',
        targetDate: '2026-12-23',
        expectedDataDate: '2026-12-22',
        dataDate: '2026-12-22',
        closeDate: '2026-12-22',
        newsItems: [],
        newsCollectedDate: null,
        events: [],
        eventsStatus: 'empty',
        eventsGeneratedDate: 'not-a-date',
      })
    )
    expect(badTimestamps.blocks.find((b) => b.id === 'news').emptyText).toBe(
      '新聞檔沒有收集日期，不確定是哪天的。'
    )
    expect(badTimestamps.blocks.find((b) => b.id === 'events').emptyText).toBe(
      '事件檔沒有產生日期，這幾天有沒有事件不知道。'
    )
    expect(badTimestamps.blocks.find((b) => b.id === 'missing').items).toContain(
      '新聞檔沒有收集日期，不確定是哪天的。'
    )
    expect(badTimestamps.blocks.find((b) => b.id === 'missing').items).toContain(
      '事件檔沒有產生日期，這幾天有沒有事件不知道。'
    )

    const backfillNewerFiles = buildFixedMarketNote(
      buildSampleInput({
        kind: 'morning',
        targetDate: '2026-12-23',
        expectedDataDate: '2026-12-22',
        dataDate: '2026-12-22',
        closeDate: '2026-12-22',
        newsItems: [],
        newsCollectedDate: '2026-12-24',
        events: [],
        eventsStatus: 'empty',
        eventsGeneratedDate: '2026-12-24',
      })
    )
    expect(backfillNewerFiles.blocks.find((b) => b.id === 'news').emptyText).toBe(
      '到 12/24 為止沒有。'
    )
    expect(backfillNewerFiles.blocks.find((b) => b.id === 'events').emptyText).toBe('沒有。')
  })

  it('handles review batch 1 regressions: unusable chips, news prefix matching, walkback close, ETFs, closing events, and strict macro filtering', () => {
    const note = buildFixedMarketNote({
      kind: 'morning',
      dataDate: '2026-12-21',
      closeDate: '2026-12-21',
      expectedDataDate: '2026-12-22',
      complianceMode: 'retail',
      holdings: [
        { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
        { code: '2317', name: '鴻海', qty: 2000, cost: 180, type: '股票' },
        { code: '2892', name: '第一金', qty: 1000, cost: 25, type: '股票' },
        { code: '3661', name: '世芯-KY', qty: 100, cost: 2800, type: '股票' },
        { code: '0050', name: '元大台灣50', qty: 1000, cost: 180, type: 'ETF' },
      ],
      closePrices: {
        2330: { close: 1050, previousClose: 1020 },
        2317: { close: 195, previousClose: 199.5 },
        2892: { close: 27, previousClose: 26.8 },
        3661: { close: 3000, previousClose: 2950 },
        '0050': { close: 201, previousClose: 199 },
      },
      chipsDate: '2026-12-22',
      previousChipsDate: '2026-12-21',
      chips: {
        2330: { verdict: '集中', reason: 'r', status: 'ok', inst: {}, margin: {} },
        2317: { verdict: '觀察', reason: '資料未齊 / 無明確訊號', inst: null, margin: {} },
        2892: {
          verdict: '觀察',
          reason: '資料來源連線失敗，請稍後重試',
          status: 'fetch_failed',
        },
        3661: { verdict: '集中', reason: 'ok', status: 'ok', inst: {}, margin: {} },
      },
      previousChips: {
        2330: { verdict: '集中', reason: 'r', status: 'ok', inst: {}, margin: {} },
        2317: { verdict: '集中', reason: 'r', status: 'ok', inst: {}, margin: {} },
        2892: { verdict: '觀察2', reason: 'r', status: 'ok', inst: {}, margin: {} },
        3661: { verdict: '觀察', reason: 'r', status: 'ok', inst: {}, margin: {} },
      },
      valuations: {
        2330: { lowerBound: 800, upperBound: 1049, confidence: 'high' }, // +0.1% -> 不到 1%
        2317: { lowerBound: 196, upperBound: 260, confidence: 'high' }, // -0.5% -> 不到 1%
        2892: { lowerBound: 20, upperBound: 30, confidence: 'high' },
        3661: { lowerBound: 2500, upperBound: 3500, confidence: 'high' },
      },
      newsItems: [
        {
          title: '輝達第一季財報優於預期 - 經濟日報',
          link: 'https://example.com/q1',
          qualityTier: 'clean',
          publishedAt: '2026-12-21T08:00:00Z',
          relatedStocks: ['2892'],
          source: 'rss-udn',
        },
        {
          title: '第一金11月獲利創高 - 工商時報',
          link: 'https://example.com/2892',
          qualityTier: 'clean',
          publishedAt: '2026-12-21T09:00:00Z',
          relatedStocks: ['2892'],
          source: 'rss-ctee',
        },
        {
          title: '世芯新訂單到手 - 鉅亨網',
          link: 'https://example.com/3661',
          qualityTier: 'clean',
          publishedAt: '2026-12-21T09:00:00Z',
          relatedStocks: ['3661'],
          source: 'rss-cnyes',
        },
      ],
      newsCollectedDate: '2026-12-21',
      events: [
        { date: '2026-12-21', title: '新聞列', type: 'news', recordType: 'news', impact: 'low' },
      ],
      eventsStatus: 'ok',
      eventsGeneratedDate: '2026-12-21',
    })

    // Walkback close + mismatched chips date explicitly shown in summary & first missing item
    expect(note.blocks[0].text).toContain('12/21 收盤、12/22 籌碼')
    const missing = note.blocks.find((b) => b.id === 'missing').items
    expect(missing[0]).toBe('缺少 12/22 收盤價，改用 12/21 收盤。')
    // 2317 (inst: null) and 2892 (fetch_failed) -> 2 missing (0050 ETF excluded)
    expect(missing).toContain('2 檔持股缺少 12/22 籌碼資料。')
    // ETF (0050) excluded from missing valuation count
    expect(missing.some((line) => line.includes('缺少可用估值'))).toBe(false)

    // Unusable chips excluded from flips and rendered as 沒有資料 in top movers
    expect(note.blocks.find((b) => b.id === 'chips-flips').rows).toEqual([
      ['世芯-KY', '觀察', { emphasis: '集中', text: '' }, 'ok'],
    ])
    const moverRows = note.blocks.find((b) => b.id === 'top-movers').rows
    expect(moverRows.find((r) => r[0] === '鴻海')[4]).toBe('沒有資料')
    expect(moverRows.find((r) => r[0] === '第一金')[4]).toBe('沒有資料')

    // Valuation outliers < 1% wording
    expect(note.blocks.find((b) => b.id === 'valuation-outliers').rows).toEqual([
      ['台積電', '1,050', '800 到 1,049', '高於上緣不到 1%'],
      ['鴻海', '195', '196 到 260', '低於下緣不到 1%'],
    ])

    // News matching avoids 第一季 collision and matches 世芯-KY -> 世芯
    const newsTitles = note.blocks.find((b) => b.id === 'news').items.map((item) => item.title)
    expect(newsTitles).not.toContain('輝達第一季財報優於預期')
    expect(newsTitles).toContain('第一金11月獲利創高')
    expect(newsTitles).toContain('世芯新訂單到手')

    // News rows excluded from events
    expect(note.blocks.find((b) => b.id === 'events').items).toEqual([])

    // Closing excludes same-day events; insider only allows macro/market or market-wide auto-calendar deadlines without stock codes
    const autoQ3Deadline = buildFixedCalendarEvents('2027-11-10', 10).filter((e) =>
      e.title.includes('季報公布截止')
    )
    const autoH1Deadline = buildFixedCalendarEvents('2027-08-10', 10).filter((e) =>
      e.title.includes('半年報公布截止')
    )
    expect(autoQ3Deadline.length).toBeGreaterThan(0)
    expect(autoH1Deadline.length).toBeGreaterThan(0)
    const closingNote = buildFixedMarketNote({
      kind: 'closing',
      dataDate: '2026-12-22',
      complianceMode: 'insider',
      holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 900, type: '股票' }],
      closePrices: { 2330: { close: 1050, previousClose: 1020 } },
      events: [
        { date: '2026-12-22', title: '當天的事件', catalystType: 'macro', stocks: [] },
        { date: '2026-12-24', title: '未分類公告', impact: 'medium', stocks: [] },
        { date: '2026-12-24', title: '關於 2330 的總經', catalystType: 'macro', stocks: [] },
        { date: '2026-12-24', title: '台積電(2330)法說會', catalystType: 'macro', stocks: [] },
        {
          date: '2026-12-24',
          title: '某公司法說財報',
          type: 'earnings',
          catalystType: 'earnings',
          source: 'mops',
          stocks: [],
        },
        {
          date: '2026-12-24',
          title: '個股季報',
          type: 'earnings',
          catalystType: 'earnings',
          source: 'auto-calendar',
          stocks: ['2330'],
        },
        { date: '2026-12-24', title: '2330 元月營收', catalystType: 'macro', stocks: [] },
        { date: '2026-12-24', title: '2885 元大金 法說會', catalystType: 'macro', stocks: [] },
        { date: '2026-12-24', title: '2886 兆豐金 股東會', catalystType: 'macro', stocks: [] },
        { date: '2026-12-24', title: '2615 萬海 法說會', catalystType: 'macro', stocks: [] },
        { date: '2026-12-24', title: '8069 元太 法說會', catalystType: 'macro', stocks: [] },
        { date: '2026-12-24', title: '0050 元大台灣50 除息', catalystType: 'macro', stocks: [] },
        { date: '2026-12-24', title: '2330 人事異動', catalystType: 'macro', stocks: [] },
        { date: '2026-12-24', title: '2026 年央行紀要', catalystType: 'macro', stocks: [] },
        ...autoQ3Deadline,
        ...autoH1Deadline,
        { date: '2026-12-24', title: '美國 2026Q4 GDP 初值', catalystType: 'macro', stocks: [] },
        { date: '2026-12-24', title: '2027 Q1 央行理監事會', catalystType: 'macro', stocks: [] },
        { date: '2026-12-24', title: '台灣 2026/12 CPI', catalystType: 'macro', stocks: [] },
        { date: '2026-12-24', title: '美國 CPI（2026-12）', catalystType: 'macro', stocks: [] },
        { date: '2026-12-24', title: 'Fed 縮表 6500 億', catalystType: 'macro', stocks: [] },
        { date: '2026-12-24', title: '道瓊 45000 點', catalystType: 'macro', stocks: [] },
        { date: '2026-12-24', title: '出口 6500 億美元', catalystType: 'macro', stocks: [] },
        { date: '2026-12-24', title: '非農 25000 人', catalystType: 'macro', stocks: [] },
      ],
      eventsStatus: 'ok',
    })
    expect(closingNote.blocks.find((b) => b.id === 'events').items).toEqual([
      '12/24 2026 年央行紀要',
      '11/15 2027 Q3 季報公布截止（高影響）',
      '8/16 2027 H1 半年報公布截止（高影響）',
      '12/24 美國 2026Q4 GDP 初值',
      '12/24 2027 Q1 央行理監事會',
      '12/24 台灣 2026/12 CPI',
      '12/24 美國 CPI（2026-12）',
      '12/24 Fed 縮表 6500 億',
      '12/24 道瓊 45000 點',
      '12/24 出口 6500 億美元',
      '12/24 非農 25000 人',
    ])
  })

  it('covers final batch checks: raw <1% bounds, stale-with-events copy, prev fetch_failed, margin null, -DR/* suffixes, code-only ETF, and stale news summary date', () => {
    // Raw < 1% vs >= 1% before rounding (1005/1000=+0.5%, 1009.9/1000=+0.99%, 1010/1000=+1%, 195/196=-0.51%)
    const checkOutlier = (close, lowerBound, upperBound) =>
      buildFixedMarketNote({
        kind: 'morning',
        dataDate: '2026-12-22',
        holdings: [{ code: '2330', name: '台積電', qty: 100, cost: 900, type: '股票' }],
        closePrices: { 2330: { close, previousClose: close } },
        valuations: { 2330: { lowerBound, upperBound, confidence: 'high' } },
      }).blocks.find((b) => b.id === 'valuation-outliers').rows[0][3]

    expect(checkOutlier(1005, 500, 1000)).toBe('高於上緣不到 1%')
    expect(checkOutlier(1009.9, 500, 1000)).toBe('高於上緣不到 1%')
    expect(checkOutlier(1010, 500, 1000)).toBe('高於上緣 1%')
    expect(checkOutlier(195, 196, 300)).toBe('低於下緣不到 1%')

    // Stale events WITH a known event listed uses softer wording
    const staleWithEvent = buildFixedMarketNote(
      buildSampleInput({
        kind: 'morning',
        targetDate: '2026-12-23',
        expectedDataDate: '2026-12-22',
        dataDate: '2026-12-22',
        events: [{ date: '2026-12-24', title: '示範總經', catalystType: 'macro', stocks: [] }],
        eventsStatus: 'ok',
        eventsGeneratedDate: '2026-12-21',
      })
    )
    expect(staleWithEvent.blocks.find((b) => b.id === 'missing').items).toContain(
      '事件資料停在 12/21，之後新增的可能沒列到。'
    )

    // Missing eventsGeneratedDate WITH a known event listed uses softer wording too
    const unknownDateWithEvent = buildFixedMarketNote(
      buildSampleInput({
        kind: 'morning',
        targetDate: '2026-12-23',
        expectedDataDate: '2026-12-22',
        dataDate: '2026-12-22',
        events: [{ date: '2026-12-24', title: '示範總經', catalystType: 'macro', stocks: [] }],
        eventsStatus: 'ok',
        eventsGeneratedDate: null,
      })
    )
    expect(unknownDateWithEvent.blocks.find((b) => b.id === 'missing').items).toContain(
      '事件檔沒有產生日期，之後新增的可能沒列到。'
    )

    // Previous fetch_failed, current margin: null, -DR/* name stripping, code-only ETF, stale news summary date
    const detailNote = buildFixedMarketNote({
      kind: 'morning',
      targetDate: '2026-12-23',
      expectedDataDate: '2026-12-22',
      dataDate: '2026-12-22',
      closeDate: '2026-12-22',
      holdings: [
        { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
        { code: '2317', name: '鴻海', qty: 1000, cost: 180, type: '股票' },
        { code: '9105', name: '泰金寶-DR', qty: 1000, cost: 5, type: '股票' },
        { code: '6415', name: '矽力*-KY', qty: 100, cost: 400, type: '股票' },
        { code: '9991', name: '示範星*', qty: 100, cost: 50, type: '股票' },
        { code: '0050', name: '元大台灣50', qty: 1000, cost: 180, type: '股票' }, // code-only ETF
      ],
      closePrices: {
        2330: { close: 1000, previousClose: 990 },
        2317: { close: 195, previousClose: 200 },
        9105: { close: 6, previousClose: 5.8 },
        6415: { close: 420, previousClose: 410 },
        9991: { close: 52, previousClose: 50 },
        '0050': { close: 200, previousClose: 198 },
      },
      chipsDate: '2026-12-22',
      previousChipsDate: '2026-12-21',
      chips: {
        2330: { verdict: '集中', reason: 'ok', status: 'ok', inst: {}, margin: {} },
        2317: { verdict: '觀察', reason: '融資缺資料', status: 'ok', inst: {}, margin: null },
        9105: { verdict: '集中', reason: 'ok', status: 'ok', inst: {}, margin: {} },
        6415: { verdict: '集中', reason: 'ok', status: 'ok', inst: {}, margin: {} },
        9991: { verdict: '集中', reason: 'ok', status: 'ok', inst: {}, margin: {} },
        '0050': { verdict: '集中', reason: 'ok', status: 'ok', inst: {}, margin: {} },
      },
      previousChips: {
        2330: { verdict: '觀察', reason: '失敗', status: 'fetch_failed' },
        2317: { verdict: '集中', reason: 'ok', status: 'ok', inst: {}, margin: {} },
        9105: { verdict: '集中', reason: 'ok', status: 'ok', inst: {}, margin: {} },
        6415: { verdict: '集中', reason: 'ok', status: 'ok', inst: {}, margin: {} },
        9991: { verdict: '集中', reason: 'ok', status: 'ok', inst: {}, margin: {} },
        '0050': { verdict: '集中', reason: 'ok', status: 'ok', inst: {}, margin: {} },
      },
      valuations: {
        2330: { lowerBound: 800, upperBound: 1200, confidence: 'high' },
        2317: { lowerBound: 150, upperBound: 250, confidence: 'high' },
        9105: { lowerBound: 4, upperBound: 8, confidence: 'high' },
        6415: { lowerBound: 300, upperBound: 500, confidence: 'high' },
        9991: { lowerBound: 40, upperBound: 60, confidence: 'high' },
      },
      newsItems: [
        {
          title: '泰金寶營收報喜 - 經濟日報',
          link: 'https://example.com/9105',
          qualityTier: 'clean',
          publishedAt: '2026-12-21T09:00:00+08:00',
          relatedStocks: ['9105'],
          source: 'rss-udn',
        },
        {
          title: '矽力出貨增溫 - 鉅亨網',
          link: 'https://example.com/6415',
          qualityTier: 'clean',
          publishedAt: '2026-12-21T10:00:00+08:00',
          relatedStocks: ['6415'],
          source: 'rss-cnyes',
        },
        {
          title: '示範星新品亮相 - 工商時報',
          link: 'https://example.com/9991',
          qualityTier: 'clean',
          publishedAt: '2026-12-21T11:00:00+08:00',
          relatedStocks: ['9991'],
          source: 'rss-ctee',
        },
      ],
      newsCollectedDate: '2026-12-21',
    })

    expect(detailNote.blocks.find((b) => b.id === 'chips-flips').rows).toEqual([])
    expect(
      detailNote.blocks.find((b) => b.id === 'top-movers').rows.find((r) => r[0] === '鴻海')[4]
    ).toBe('沒有資料')
    expect(detailNote.blocks.find((b) => b.id === 'missing').items).toContain(
      '1 檔持股缺少 12/22 籌碼資料。'
    )
    // Code-only ETF (0050) excluded from missing valuation count
    expect(
      detailNote.blocks
        .find((b) => b.id === 'missing')
        .items.some((line) => line.includes('缺少可用估值'))
    ).toBe(false)
    // -DR and * stripped for news matching
    expect(detailNote.blocks.find((b) => b.id === 'news').items.map((i) => i.title)).toEqual(
      expect.arrayContaining(['泰金寶營收報喜', '矽力出貨增溫', '示範星新品亮相'])
    )
    // Summary includes stale news date when stale news matched articles
    expect(detailNote.blocks[0].text).toContain('12/21 新聞')
  })

  it('excludes ETFs from missing/stale chips notices for both morning and closing notes', () => {
    const sevenStocks = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
      { code: '2317', name: '鴻海', qty: 1000, cost: 180, type: '股票' },
      { code: '2454', name: '聯發科', qty: 500, cost: 1200, type: '股票' },
      { code: '2308', name: '台達電', qty: 1000, cost: 350, type: '股票' },
      { code: '2881', name: '富邦金', qty: 2000, cost: 80, type: '股票' },
      { code: '2382', name: '廣達', qty: 1000, cost: 260, type: '股票' },
      { code: '2892', name: '第一金', qty: 3000, cost: 25, type: '股票' },
    ]
    const etf = { code: '0050', name: '元大台灣50', qty: 1000, cost: 180, type: 'ETF' }
    const allHoldings = [...sevenStocks, etf]
    const allClose = Object.fromEntries(
      allHoldings.map((row) => [row.code, { close: 100, previousClose: 99 }])
    )
    const okChip = { verdict: '集中', reason: 'ok', status: 'ok', inst: {}, margin: {} }
    const fullChips = Object.fromEntries(sevenStocks.map((row) => [row.code, okChip]))
    const sixChips = Object.fromEntries(sevenStocks.slice(0, 6).map((row) => [row.code, okChip]))

    for (const kind of ['morning', 'closing']) {
      // 1. 7 stocks + 1 ETF, chips 7/7 -> no missing-chips line
      const complete = buildFixedMarketNote({
        kind,
        dataDate: '2026-12-22',
        closeDate: '2026-12-22',
        expectedDataDate: '2026-12-22',
        holdings: allHoldings,
        closePrices: allClose,
        chips: fullChips,
        chipsDate: '2026-12-22',
        previousChips: fullChips,
        previousChipsDate: '2026-12-21',
        valuations: {},
        newsItems: [],
        newsCollectedDate: '2026-12-22',
        events: [],
        eventsGeneratedDate: '2026-12-22',
        eventsStatus: 'empty',
      })
      const completeMissing = complete.blocks.find((b) => b.id === 'missing').items
      expect(completeMissing.some((line) => line.includes('籌碼'))).toBe(false)

      // 2. 7 stocks + 1 ETF, 1 stock really missing chips -> "1 檔", not "2 檔"
      const oneMissing = buildFixedMarketNote({
        kind,
        dataDate: '2026-12-22',
        closeDate: '2026-12-22',
        expectedDataDate: '2026-12-22',
        holdings: allHoldings,
        closePrices: allClose,
        chips: sixChips,
        chipsDate: '2026-12-22',
        previousChips: fullChips,
        previousChipsDate: '2026-12-21',
        valuations: {},
        newsItems: [],
        newsCollectedDate: '2026-12-22',
        events: [],
        eventsGeneratedDate: '2026-12-22',
        eventsStatus: 'empty',
      })
      const oneMissingItems = oneMissing.blocks.find((b) => b.id === 'missing').items
      expect(oneMissingItems).toContain('1 檔持股缺少 12/22 籌碼資料。')
      expect(oneMissingItems.some((line) => line.includes('2 檔持股缺少'))).toBe(false)

      // 3. ETF-only with missing chips and with stale chips -> zero chips copy anywhere
      for (const chipOpts of [
        { chips: null, chipsDate: null, previousChips: null, previousChipsDate: null },
        {
          chips: { '0050': okChip },
          chipsDate: '2026-12-18',
          previousChips: null,
          previousChipsDate: null,
        },
      ]) {
        const etfOnly = buildFixedMarketNote({
          kind,
          dataDate: '2026-12-22',
          closeDate: '2026-12-22',
          expectedDataDate: '2026-12-22',
          holdings: [etf],
          closePrices: { '0050': { close: 185, previousClose: 184 } },
          ...chipOpts,
          valuations: {},
          newsItems: [],
          newsCollectedDate: '2026-12-22',
          events: [],
          eventsGeneratedDate: '2026-12-22',
          eventsStatus: 'empty',
        })
        expect(etfOnly.blocks.find((b) => b.id === 'summary').text).not.toContain('籌碼')
        const flips = etfOnly.blocks.find((b) => b.id === 'chips-flips')
        expect(flips.emptyText).toBe('沒有。')
        const etfMissing = etfOnly.blocks.find((b) => b.id === 'missing').items
        expect(etfMissing.some((line) => line.includes('籌碼'))).toBe(false)
      }
    }
  })

  it('reports honest event coverage across morning and closing notes without claiming no events when unknown', () => {
    const macroEvent = {
      date: '2026-12-24',
      title: '央行理監事會紀錄',
      impact: 'medium',
      catalystType: 'macro',
    }
    const stockEvent = {
      date: '2026-12-24',
      title: '台積電法說會',
      impact: 'high',
      stocks: ['2330'],
    }
    const failedCov = {
      failedSources: ['證交所除權息', '財政部'],
      officialMissing: false,
      conferencesChecked: false,
    }
    const oldCov = {
      failedSources: [],
      officialMissing: true,
      conferencesChecked: false,
    }
    const allOkCheckedCov = {
      failedSources: [],
      officialMissing: false,
      conferencesChecked: true,
    }
    const allOkUncheckedCov = {
      failedSources: [],
      officialMissing: false,
      conferencesChecked: false,
    }

    for (const kind of ['morning', 'closing']) {
      const noEventsLabel =
        kind === 'closing' ? '接下來幾天沒有事件。' : '今天和接下來幾天沒有事件。'
      const noMacroLabel =
        kind === 'closing' ? '接下來幾天沒有總經事件。' : '今天和接下來幾天沒有總經事件。'
      const make = (overrides) =>
        buildFixedMarketNote(
          buildSampleInput({
            kind,
            eventsGeneratedDate: '2026-12-22',
            ...overrides,
          })
        )

      // 1. 來源失敗 + 有事件
      const failedWithEvents = make({
        events: [macroEvent],
        eventsStatus: 'ok',
        eventsCoverage: failedCov,
      })
      const failedWithMissing = failedWithEvents.blocks.find((b) => b.id === 'missing').items
      expect(failedWithEvents.blocks.find((b) => b.id === 'events').items).toHaveLength(1)
      expect(failedWithMissing).toContain('事件有來源沒抓到：證交所除權息、財政部，可能有漏。')
      expect(failedWithMissing).toContain('法說會沒有自動查，這裡不會列。')
      expect(renderFixedMarketNotePlainText(failedWithEvents)).not.toContain('天沒有事件')

      // 2. 來源失敗 + 沒事件
      const failedNoEvents = make({
        events: [],
        eventsStatus: 'empty',
        eventsCoverage: failedCov,
      })
      expect(failedNoEvents.blocks.find((b) => b.id === 'events').emptyText).toBe(
        '有來源沒抓到，這幾天有沒有事件不知道。'
      )
      expect(failedNoEvents.blocks.find((b) => b.id === 'missing').items).toContain(
        '事件有來源沒抓到：證交所除權息、財政部，可能有漏。'
      )
      expect(renderFixedMarketNotePlainText(failedNoEvents)).not.toContain('天沒有事件')

      // 3. 舊格式 + 有事件
      const oldWithEvents = make({
        events: [macroEvent],
        eventsStatus: 'ok',
        eventsCoverage: oldCov,
      })
      const oldWithMissing = oldWithEvents.blocks.find((b) => b.id === 'missing').items
      expect(oldWithEvents.blocks.find((b) => b.id === 'events').items).toHaveLength(1)
      expect(oldWithMissing).toContain(
        '官方事件（除權息、CPI、央行、財政部）還沒收到，事件只有固定行事曆。'
      )
      expect(oldWithMissing).toContain('法說會沒有自動查，這裡不會列。')
      expect(renderFixedMarketNotePlainText(oldWithEvents)).not.toContain('天沒有事件')

      // 4. 舊格式 + 沒事件
      const oldNoEvents = make({
        events: [],
        eventsStatus: 'empty',
        eventsCoverage: oldCov,
      })
      expect(oldNoEvents.blocks.find((b) => b.id === 'events').emptyText).toBe(
        '官方事件還沒收到，這幾天有沒有事件不知道。'
      )
      expect(oldNoEvents.blocks.find((b) => b.id === 'missing').items).toContain(
        '官方事件（除權息、CPI、央行、財政部）還沒收到，事件只有固定行事曆。'
      )
      expect(renderFixedMarketNotePlainText(oldNoEvents)).not.toContain('天沒有事件')

      // 5. 全部正常 + 沒事件 (checked vs unchecked)
      const okChecked = make({
        events: [],
        eventsStatus: 'empty',
        eventsCoverage: allOkCheckedCov,
      })
      expect(okChecked.blocks.find((b) => b.id === 'events').emptyText).toBe('沒有。')
      expect(okChecked.blocks.find((b) => b.id === 'missing').items).toContain(noEventsLabel)
      expect(okChecked.blocks.find((b) => b.id === 'missing').items).not.toContain(
        '法說會沒有自動查，這裡不會列。'
      )

      const okUnchecked = make({
        events: [],
        eventsStatus: 'empty',
        eventsCoverage: allOkUncheckedCov,
      })
      expect(okUnchecked.blocks.find((b) => b.id === 'missing').items).toContain(noEventsLabel)
      expect(okUnchecked.blocks.find((b) => b.id === 'missing').items).toContain(
        '法說會沒有自動查，這裡不會列。'
      )

      // 6. 只看合計 + 只有個股事件
      const insiderStockOnly = make({
        complianceMode: 'insider',
        events: [stockEvent],
        eventsStatus: 'ok',
        eventsCoverage: allOkCheckedCov,
      })
      expect(insiderStockOnly.blocks.find((b) => b.id === 'events').items).toEqual([])
      expect(insiderStockOnly.blocks.find((b) => b.id === 'events').emptyText).toBe(
        '沒有總經事件。'
      )
      expect(insiderStockOnly.blocks.find((b) => b.id === 'missing').items).toContain(noMacroLabel)
      expect(insiderStockOnly.blocks.find((b) => b.id === 'missing').items).toContain(
        '這個組合只看合計，不列個股事件。'
      )
      expect(renderFixedMarketNotePlainText(insiderStockOnly)).not.toContain('天沒有事件')

      // 7. 只看合計 + 總經事件
      const insiderMacro = make({
        complianceMode: 'insider',
        events: [macroEvent],
        eventsStatus: 'ok',
        eventsCoverage: allOkCheckedCov,
      })
      expect(insiderMacro.blocks.find((b) => b.id === 'events').items).toHaveLength(1)
      expect(insiderMacro.blocks.find((b) => b.id === 'missing').items).toContain(
        '這個組合只看合計，不列個股事件。'
      )
      expect(renderFixedMarketNotePlainText(insiderMacro)).not.toContain('天沒有事件')

      // 8. 沒給 eventsCoverage (retail) -> exact pre-change wording
      const omittedCov = make({
        events: [],
        eventsStatus: 'empty',
      })
      expect(omittedCov.blocks.find((b) => b.id === 'events').emptyText).toBe('沒有。')
      const omittedMissing = omittedCov.blocks.find((b) => b.id === 'missing').items
      expect(omittedMissing).toContain(noEventsLabel)
      expect(omittedMissing.some((line) => line.includes('官方事件'))).toBe(false)
      expect(omittedMissing.some((line) => line.includes('事件有來源沒抓到'))).toBe(false)
      expect(omittedMissing.some((line) => line.includes('法說會沒有自動查'))).toBe(false)
    }
  })

  it('avoids duplicating leading M/D date in event lines only when it matches the same day plus a space', () => {
    const note = buildFixedMarketNote(
      buildSampleInput({
        dataDate: '2027-01-07',
        eventsGeneratedDate: '2027-01-07',
        events: [
          {
            date: '2027-01-11',
            title: '1/11 公布截止｜2026/12 月營收（遇假日順延）',
            impact: 'medium',
          },
          {
            date: '2027-01-08',
            title: '1/11 公布截止',
          },
          {
            date: '2027-01-08',
            title: '1/8x 測試',
          },
          {
            date: '2027-01-11',
            title: '台積電除息',
          },
        ],
        eventsStatus: 'ok',
      })
    )

    expect(note.blocks.find((b) => b.id === 'events').items).toEqual([
      '1/11 公布截止｜2026/12 月營收（遇假日順延）（中影響）',
      '1/8 1/11 公布截止',
      '1/8 1/8x 測試',
      '1/11 台積電除息',
    ])
  })

  it('filters stock-scoped events to held codes across morning and closing notes while keeping macro events', () => {
    const holdings = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
      { code: '2317', name: '鴻海', qty: 1000, cost: 180, type: '股票' },
    ]
    const closePrices = {
      2330: { close: 1000, previousClose: 990 },
      2317: { close: 190, previousClose: 185 },
    }
    const allOkCov = {
      failedSources: [],
      officialMissing: false,
      conferencesChecked: true,
    }

    for (const kind of ['morning', 'closing']) {
      const noEventsLabel =
        kind === 'closing' ? '接下來幾天沒有事件。' : '今天和接下來幾天沒有事件。'
      const make = (events) =>
        buildFixedMarketNote({
          kind,
          dataDate: '2026-12-22',
          holdings,
          closePrices,
          events,
          eventsGeneratedDate: '2026-12-22',
          eventsStatus: events.length > 0 ? 'ok' : 'empty',
          eventsCoverage: allOkCov,
        })

      // 1. Held stock event -> listed
      const heldNote = make([{ date: '2026-12-24', title: '台積電除息', stocks: ['2330 台積電'] }])
      expect(heldNote.blocks.find((b) => b.id === 'events').items).toEqual(['12/24 台積電除息'])

      // 2. Unheld stock events (stocks or codes) -> filtered out, reflects "沒有事件"
      const unheldNote = make([
        { date: '2026-12-24', title: '聯發科除息', stocks: ['2454 聯發科'] },
        { date: '2026-12-24', title: '台達電法說', codes: ['2308'] },
      ])
      expect(unheldNote.blocks.find((b) => b.id === 'events').items).toEqual([])
      expect(unheldNote.blocks.find((b) => b.id === 'events').emptyText).toBe('沒有。')
      expect(unheldNote.blocks.find((b) => b.id === 'missing').items).toContain(noEventsLabel)

      // 3. Multi-stock event where at least one stock is held -> listed
      const multiNote = make([
        {
          date: '2026-12-24',
          title: '月營收截止',
          stocks: ['2454 聯發科', '2317 鴻海'],
        },
      ])
      expect(multiNote.blocks.find((b) => b.id === 'events').items).toEqual(['12/24 月營收截止'])

      // 4. Market-wide / no-stock event -> listed
      const macroNote = make([
        { date: '2026-12-24', title: '央行理監事會', stocks: [] },
        { date: '2026-12-25', title: '休市日' },
      ])
      expect(macroNote.blocks.find((b) => b.id === 'events').items).toEqual([
        '12/24 央行理監事會',
        '12/25 休市日',
      ])
    }
  })

  it('covers A-fix-final-notes items 1-11: dated morning label, stats footnote, exclusions, news cutoff/date, built-in events, chips incomplete, flat count, cash exclusion, and corporate actions', () => {
    // 1. Morning uses "{M/D} 損益", closing uses "當日損益"
    const morning = buildFixedMarketNote(buildSampleInput({ kind: 'morning' }))
    expect(morning.blocks.find((b) => b.id === 'stats').items[0].label).toBe('12/22 損益')
    const closing = buildFixedMarketNote(buildSampleInput({ kind: 'closing' }))
    expect(closing.blocks.find((b) => b.id === 'stats').items[0].label).toBe('當日損益')

    // 2. Stats footnote: all warrants vs non-warrants vs omitted when 0 left out
    expect(morning.blocks.find((b) => b.id === 'stats').footnote).toBe(
      '三個數字不含 1 檔權證，收盤檔沒有收權證，所以會跟首頁不同。'
    )
    const nonWarrantMissing = buildFixedMarketNote(
      buildSampleInput({
        holdings: [
          { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
          { code: '2317', name: '鴻海', qty: 1000, cost: 180, type: '股票' },
        ],
        closePrices: { 2330: { close: 1000, previousClose: 990 } },
      })
    )
    expect(nonWarrantMissing.blocks.find((b) => b.id === 'stats').footnote).toBe(
      '三個數字不含 1 檔沒有 12/22 收盤價的持股。'
    )
    const fullQuoted = buildFixedMarketNote(
      buildSampleInput({
        holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' }],
        closePrices: { 2330: { close: 1000, previousClose: 990 } },
      })
    )
    expect(fullQuoted.blocks.find((b) => b.id === 'stats').footnote).toBeUndefined()

    // 3, 4, 5, 6. Zero cost, missing cost, missing prev close, exact same-day holdings edit, same-day corporate actions
    const edgeHoldings = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
      { code: '2317', name: '鴻海', qty: 1000, cost: 0, type: '股票' },
      { code: '2454', name: '聯發科', qty: 1000, cost: null, type: '股票' },
      { code: '9901', name: '示範新股', qty: 1000, cost: 100, type: '股票' },
      { code: '9902', name: '示範權證乙', qty: 1000, cost: 10, type: '股票' },
      { code: 'CASH', name: '現金', qty: 50000, cost: 1, type: '現金' },
    ]
    const edgeCloses = {
      2330: { close: 1000, previousClose: 990 },
      2317: { close: 190, previousClose: 190 }, // flat!
      2454: { close: 1200, previousClose: 1180 },
      9901: { close: 105, previousClose: null }, // no prev close
      9902: { close: 10, previousClose: 10 }, // flat!
    }
    const edgeNote = buildFixedMarketNote({
      kind: 'closing',
      dataDate: '2026-12-22',
      holdings: edgeHoldings,
      holdingsLastChangedDate: '2026-12-22',
      holdingsLastChangedExact: true,
      closePrices: edgeCloses,
      chips: { 2330: { verdict: '觀察', reason: '平' } },
      chipsDate: '2026-12-22',
      previousChips: { 2330: { verdict: '觀察', reason: '平' } },
      previousChipsDate: '2026-12-21',
      newsItems: [],
      newsCollectedDate: '2026-12-22',
      newsCollectedAt: '2026-12-22T18:05:00+08:00',
      sameDayCorporateActions: [
        { date: '2026-12-22', title: '台積電(2330) 除息', type: 'ex-dividend', stocks: ['2330'] },
        {
          date: '2026-12-22',
          title: '鴻海(2317) 減資恢復買賣',
          type: 'capital-reduction',
          stocks: ['2317'],
        },
      ],
      events: [],
      eventsStatus: 'empty',
      eventsGeneratedDate: '2026-12-22',
      eventsCoverage: { failedSources: [], officialMissing: true, conferencesChecked: false },
    })
    // 11a. Summary flat count
    expect(edgeNote.blocks.find((b) => b.id === 'summary').text).toContain(
      '2 檔漲、0 檔跌、2 檔平盤'
    )
    // 7. News timestamp cutoff (title + emptyText)
    expect(edgeNote.blocks.find((b) => b.id === 'news').title).toBe(
      '跟你持股有關的新聞（收到 12/22 18:05 為止）'
    )
    expect(edgeNote.blocks.find((b) => b.id === 'news').emptyText).toBe('到 12/22 18:05 為止沒有。')
    // 8. Built-in calendar events shown when officialMissing is true (2026-12-25 行憲紀念日)
    expect(
      edgeNote.blocks
        .find((b) => b.id === 'events')
        .items.some((line) => line.includes('12/25') && line.includes('休市'))
    ).toBe(true)
    // 10. Chips flips incomplete count when 0 flips (9902「示範權證乙」is excluded as a warrant by isSkippedClosePriceInstrument, leaving 2330 unchanged + 2317/2454/9901 = 3 eligible without both days)
    expect(edgeNote.blocks.find((b) => b.id === 'chips-flips').emptyText).toBe(
      '1 檔沒變，3 檔前後兩天的籌碼不齊，無法比對。'
    )
    // Block 9 disclosures
    const edgeMissing = edgeNote.blocks.find((b) => b.id === 'missing').items
    expect(edgeMissing).toContain('報酬率不含 1 檔零成本持股。')
    expect(edgeMissing).toContain('報酬率不含 1 檔成本未確認持股。')
    expect(edgeMissing).toContain('1 檔沒有前一天收盤價，市值有算，當日損益沒算到。')
    expect(edgeMissing).toContain(
      '持股清單 12/22 改過，當日損益是用改過的股數、從前一天收盤價算起，不是從你的買價。'
    )
    expect(edgeMissing).toContain('台積電12/22 除息，漲跌和損益是跟除息前比的，股息沒有加回。')
    expect(edgeMissing).toContain(
      '鴻海12/22 減資，漲跌和損益是跟減資前比的，沒有用減資參考價重算。'
    )
    expect(edgeMissing).toContain(
      '官方事件（除權息、CPI、央行、財政部）還沒收到，事件只有固定行事曆。'
    )

    // 5b. exact: false must NOT emit same-day holdings edit note
    const nonExactNote = buildFixedMarketNote({
      kind: 'closing',
      dataDate: '2026-12-22',
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' }],
      holdingsLastChangedDate: '2026-12-22',
      holdingsLastChangedExact: false,
      closePrices: { 2330: { close: 1000, previousClose: 990 } },
    })
    expect(
      nonExactNote.blocks
        .find((b) => b.id === 'missing')
        .items.some((line) => line.includes('持股清單 12/22 改過'))
    ).toBe(false)

    // 6b. Insider corporate action note hides stock names/codes
    const insiderCorp = buildFixedMarketNote({
      kind: 'closing',
      complianceMode: 'insider',
      dataDate: '2026-12-22',
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' }],
      closePrices: { 2330: { close: 1000, previousClose: 990 } },
      sameDayCorporateActions: [
        { date: '2026-12-22', title: '台積電(2330) 除息', type: 'ex-dividend', stocks: ['2330'] },
      ],
    })
    expect(insiderCorp.blocks.find((b) => b.id === 'missing').items).toContain(
      '有持股今天除權息，漲跌和損益是跟除息前比的，股息沒有加回。'
    )
    expect(JSON.stringify(insiderCorp)).not.toContain('台積電')
    expect(JSON.stringify(insiderCorp)).not.toContain('2330')

    // 7b. Per-item M/D on matched news + plain text output
    const withNews = buildFixedMarketNote(
      buildSampleInput({ newsCollectedAt: '2026-12-22T18:00:00+08:00' })
    )
    const newsItems = withNews.blocks.find((b) => b.id === 'news').items
    expect(newsItems.length).toBeGreaterThan(0)
    expect(newsItems[0].dateMd).toMatch(/^\d{1,2}\/\d{1,2}$/)
    expect(renderFixedMarketNotePlainText(withNews)).toContain(newsItems[0].dateMd)

    // 7c. Date-only news title when newsCollectedAt omitted
    const dateOnlyNews = buildFixedMarketNote(
      buildSampleInput({ newsItems: [], newsCollectedDate: '2026-12-22', newsCollectedAt: null })
    )
    expect(dateOnlyNews.blocks.find((b) => b.id === 'news').title).toBe(
      '跟你持股有關的新聞（收到 12/22 為止）'
    )
    expect(dateOnlyNews.blocks.find((b) => b.id === 'news').emptyText).toBe('到 12/22 為止沒有。')

    // 11b. Stale holdings count excludes cash rows
    const staleWithCash = buildFixedMarketNote({
      kind: 'morning',
      dataDate: '2026-12-22',
      holdings: [
        { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
        { code: 'CASH', name: '現金', qty: 100000, cost: 1, type: '現金' },
      ],
      holdingsLastChangedDate: '2026-12-01',
      holdingsLastChangedExact: true,
      closePrices: { 2330: { close: 1000, previousClose: 990 } },
    })
    expect(staleWithCash.blocks.find((b) => b.id === 'holdings-stale').text).toContain('那 1 檔')
    expect(staleWithCash.blocks.find((b) => b.id === 'holdings-stale').text).not.toContain(
      '那 2 檔'
    )
  })

  it('classifies all four official preannouncement corporate action shapes without mislabeling par-value change as ex-dividend', () => {
    const d = '2026-12-22'
    const holdings = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
      { code: '0050', name: '元大台灣50', qty: 1000, cost: 180, type: 'ETF' },
      { code: '0056', name: '元大高股息', qty: 1000, cost: 35, type: 'ETF' },
      { code: '2454', name: '聯發科', qty: 1000, cost: 1000, type: '股票' },
    ]
    const closePrices = {
      2330: { close: 1000, previousClose: 990 },
      '0050': { close: 185, previousClose: 184 },
      '0056': { close: 36, previousClose: 35 },
      2454: { close: 1100, previousClose: 1080 },
    }
    // Shapes match api/_lib/event-calendar-preannouncements.js verbatim
    const preannEvents = [
      {
        date: d,
        eventDate: d,
        type: 'dividend',
        eventType: 'ex-dividend',
        eventSubType: 'capital-reduction',
        source: 'preannouncements',
        title: '台積電(2330) 減資恢復買賣',
        stocks: ['2330'],
      },
      {
        date: d,
        eventDate: d,
        type: 'dividend',
        eventType: 'ex-dividend',
        eventSubType: 'etf-split',
        source: 'preannouncements',
        title: '元大台灣50(0050) ETF 分割恢復買賣',
        stocks: ['0050'],
      },
      {
        date: d,
        eventDate: d,
        type: 'dividend',
        eventType: 'ex-dividend',
        eventSubType: 'etf-split',
        source: 'preannouncements',
        title: '元大高股息(0056) ETF 反分割恢復買賣',
        stocks: ['0056'],
      },
      {
        date: d,
        eventDate: d,
        type: 'dividend',
        eventType: 'ex-dividend',
        eventSubType: 'par-value-change',
        source: 'preannouncements',
        title: '聯發科(2454) 變更面額恢復買賣',
        stocks: ['2454'],
      },
    ]

    const retail = buildFixedMarketNote({
      kind: 'closing',
      dataDate: d,
      holdings,
      closePrices,
      sameDayCorporateActions: preannEvents,
    })
    const retailMissing = retail.blocks.find((b) => b.id === 'missing').items
    expect(retailMissing).toContain(
      '台積電12/22 減資，漲跌和損益是跟減資前比的，沒有用減資參考價重算。'
    )
    expect(retailMissing).toContain(
      '元大台灣5012/22 分割，漲跌和損益是跟分割前比的，沒有用分割參考價重算。'
    )
    expect(retailMissing).toContain(
      '元大高股息12/22 反分割，漲跌和損益是跟反分割前比的，沒有用反分割參考價重算。'
    )
    expect(retailMissing).toContain(
      '聯發科12/22 變更面額，漲跌和損益是跟變更面額前比的，沒有用變更面額參考價重算。'
    )
    expect(retailMissing.some((line) => line.includes('聯發科12/22 除權息'))).toBe(false)

    const insider = buildFixedMarketNote({
      kind: 'closing',
      complianceMode: 'insider',
      dataDate: d,
      holdings,
      closePrices,
      sameDayCorporateActions: preannEvents,
    })
    const insiderMissing = insider.blocks.find((b) => b.id === 'missing').items
    expect(insiderMissing).toContain(
      '有持股今天減資，漲跌和損益是跟減資前比的，沒有用減資參考價重算。'
    )
    expect(insiderMissing).toContain(
      '有持股今天分割，漲跌和損益是跟分割前比的，沒有用分割參考價重算。'
    )
    expect(insiderMissing).toContain(
      '有持股今天反分割，漲跌和損益是跟反分割前比的，沒有用反分割參考價重算。'
    )
    expect(insiderMissing).toContain(
      '有持股今天變更面額，漲跌和損益是跟變更面額前比的，沒有用變更面額參考價重算。'
    )
    expect(insiderMissing.some((line) => line.includes('除權息，漲跌和損益'))).toBe(false)
    expect(JSON.stringify(insider)).not.toContain('聯發科')
    expect(JSON.stringify(insider)).not.toContain('2454')
  })

  it('values a first-time 006208 ETF buy (1,000 shares @ close 120) at 120,000 in the fixed note', () => {
    const d = '2026-12-22'
    const holdings = applyTradeEntryToHoldings([], {
      action: '買進',
      code: '006208',
      name: '富邦台50',
      qty: 1000,
      price: 118,
    })
    expect(holdings[0].type).toBe('ETF')
    const note = buildFixedMarketNote({
      kind: 'closing',
      dataDate: d,
      holdings,
      closePrices: { '006208': { close: 120, previousClose: 119, asOf: d } },
    })
    expect(note.blocks.find((b) => b.id === 'summary').text).toContain('1/1 檔有報價')
    const marketValue = note.blocks
      .find((b) => b.id === 'stats')
      .items.find((item) => item.key === 'marketValue')
    expect(marketValue.rawValue).toBe(120000)
    expect(marketValue.value).toBe('120,000')
  })

  it('PD-69: uses news-sourced meeting copy and 目前沒有查到事件 when 16:10 meeting news failed', () => {
    for (const kind of ['morning', 'closing']) {
      const note = buildFixedMarketNote(
        buildSampleInput({
          kind,
          events: [],
          eventsStatus: 'empty',
          eventsGeneratedDate: '2026-12-22',
          eventsCoverage: {
            failedSources: [],
            officialMissing: false,
            conferencesChecked: false,
            meetingsFromNews: true,
            meetingNewsFailedCount: 2,
          },
        })
      )
      expect(note.blocks.find((b) => b.id === 'events').emptyText).toBe('目前沒有查到事件。')
      const missing = note.blocks.find((b) => b.id === 'missing').items
      expect(missing).toContain('目前沒有查到事件。')
      expect(missing).not.toContain('今天和接下來幾天沒有事件。')
      expect(missing).not.toContain('接下來幾天沒有事件。')
      expect(missing).toContain('有 2 檔這次沒問到新聞，法說會可能漏。')
      expect(missing).toContain('法說會、股東會是從新聞標題找的，可能有漏。')
      expect(missing).not.toContain('法說會沒有自動查，這裡不會列。')
    }
  })

  it('PD-69: appends shared meeting change notice with 40-char truncation across morning and closing notes', () => {
    const longTitle = '台積電'.repeat(20)
    const truncated = `${Array.from(longTitle).slice(0, 40).join('')}…`
    for (const kind of ['morning', 'closing']) {
      const note = buildFixedMarketNote(
        buildSampleInput({
          kind,
          eventsStatus: 'ok',
          eventsGeneratedDate: '2026-12-22',
          events: [
            {
              id: 'finmind-news-2330-earnings-2026-12-24-a',
              date: '2026-12-24',
              eventDate: '2026-12-24',
              eventType: 'earnings',
              source: 'finmind-news',
              title: '台積電(2330) 法說會',
              stocks: ['2330'],
              impact: 'high',
              meetingChangeNotice: {
                newsDate: '2026-12-22',
                newsAt: '2026-12-22 10:00:00',
                title: '台積電法說會取消 改線上舉行',
                link: 'https://example.com/notice',
              },
            },
            {
              id: 'finmind-news-2330-shareholding-meeting-extraordinary-2026-12-25-b',
              date: '2026-12-25',
              eventDate: '2026-12-25',
              eventType: 'shareholding-meeting',
              eventSubType: 'extraordinary',
              source: 'finmind-news',
              title: '台積電(2330) 股東臨時會',
              stocks: ['2330'],
              impact: 'high',
              meetingChangeNotice: {
                newsDate: '2026-12-22',
                newsAt: '2026-12-22 11:00:00',
                title: longTitle,
                link: 'https://example.com/long',
              },
            },
          ],
        })
      )
      const items = note.blocks.find((b) => b.id === 'events').items
      expect(
        items.some((line) =>
          line.includes('12/22 有新聞提到這場可能改期或取消：「台積電法說會取消 改線上舉行」')
        )
      ).toBe(true)
      expect(
        items.some((line) => line.includes(`12/22 有新聞提到這場可能改期或取消：「${truncated}」`))
      ).toBe(true)
    }
  })

  it('D9: reports exact unchanged and pending chips counts instead of ambiguous copy', () => {
    const fiveHoldings = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
      { code: '2317', name: '鴻海', qty: 1000, cost: 150, type: '股票' },
      { code: '2454', name: '聯發科', qty: 1000, cost: 1100, type: '股票' },
      { code: '1101', name: '台泥', qty: 1000, cost: 35, type: '股票' },
      { code: '1102', name: '亞泥', qty: 1000, cost: 40, type: '股票' },
    ]
    const fiveCloses = {
      2330: { close: 1000, previousClose: 990 },
      2317: { close: 160, previousClose: 158 },
      2454: { close: 1200, previousClose: 1190 },
      1101: { close: 36, previousClose: 36 },
      1102: { close: 41, previousClose: 40 },
    }
    const baseInput = {
      kind: 'closing',
      dataDate: '2026-12-22',
      holdings: fiveHoldings,
      closePrices: fiveCloses,
      chipsDate: '2026-12-22',
      previousChipsDate: '2026-12-21',
    }

    // 3 unchanged, 2 missing previous day (today complete, previous day missing 2)
    const missingPrior = buildFixedMarketNote({
      ...baseInput,
      chips: Object.fromEntries(
        fiveHoldings.map((h) => [h.code, { verdict: '觀察', reason: '平' }])
      ),
      previousChips: {
        2330: { verdict: '觀察', reason: '平' },
        2317: { verdict: '觀察', reason: '平' },
        2454: { verdict: '觀察', reason: '平' },
      },
    })
    expect(missingPrior.blocks.find((b) => b.id === 'chips-flips').emptyText).toBe(
      '3 檔沒變，2 檔前後兩天的籌碼不齊，無法比對。'
    )

    // 1 unchanged, 4 missing
    const partial = buildFixedMarketNote({
      ...baseInput,
      chips: { 2330: { verdict: '觀察', reason: '平' } },
      previousChips: { 2330: { verdict: '觀察', reason: '平' } },
    })
    expect(partial.blocks.find((b) => b.id === 'chips-flips').emptyText).toBe(
      '1 檔沒變，4 檔前後兩天的籌碼不齊，無法比對。'
    )

    // 0 compared (current and previous do not overlap), all 5 missing a side
    const noneArrived = buildFixedMarketNote({
      ...baseInput,
      chips: { 2330: { verdict: '觀察', reason: '平' } },
      previousChips: { 2317: { verdict: '觀察', reason: '平' } },
    })
    expect(noneArrived.blocks.find((b) => b.id === 'chips-flips').emptyText).toBe(
      '5 檔前後兩天的籌碼不齊，無法比對。'
    )

    // Normal control: all 5 arrived and unchanged
    const allUnchanged = buildFixedMarketNote({
      ...baseInput,
      chips: Object.fromEntries(
        fiveHoldings.map((h) => [h.code, { verdict: '觀察', reason: '平' }])
      ),
      previousChips: Object.fromEntries(
        fiveHoldings.map((h) => [h.code, { verdict: '觀察', reason: '平' }])
      ),
    })
    expect(allUnchanged.blocks.find((b) => b.id === 'chips-flips').emptyText).toBe('沒有。')
  })
})
