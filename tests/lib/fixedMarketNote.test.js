import { describe, expect, it } from 'vitest'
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
    expect(topBlock.rows).toHaveLength(6)
    expect(topBlock.rows.map((row) => row[0])).toEqual([
      '台積電',
      '台達電',
      '鴻海',
      '聯發科',
      '富邦金',
      '元大台灣50',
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
      '1 檔權證沒有 12/22 收盤價，沒算進損益。'
    )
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
    expect(text).toContain('當日損益：')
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
        closeDate: '2026-12-22',
        chipsDate: '2026-12-18',
        previousChipsDate: '2026-12-17',
      })
    )
    expect(oldChipsNote.blocks.find((b) => b.id === 'missing').items).toContain(
      '缺少 12/22 籌碼資料，改用 12/18 籌碼。'
    )

    // Across 2026-12-25 holiday + weekend: 12/24 is the previous trading day before 12/28.
    const holidayNote = buildFixedMarketNote(
      buildSampleInput({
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
    expect(holidayNote.blocks.find((b) => b.id === 'chips-flips').columns[1]).toBe('前一天')
    expect(holidayNote.blocks.find((b) => b.id === 'news').emptyText).toBe('沒有。')
    expect(holidayNote.blocks.find((b) => b.id === 'events').emptyText).toBe('沒有。')
  })
})
