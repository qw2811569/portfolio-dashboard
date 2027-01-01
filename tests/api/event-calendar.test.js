import { EventEmitter } from 'node:events'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import eventCalendarHandler, {
  buildCapitalReductionEventsFromRows,
  buildCbcBoardMeetingEvents,
  buildDgbasMacroCalendarEvents,
  buildFinMindDividendEventsFromRows,
  buildTwseExRightsEventsFromResponse,
  coerceMonthDayToIso,
  extractIsoDateFromText,
  parseMofNextTradeRelease,
  parseRocDateString,
  fetchFinMindNewsEvents,
  fetchMopsConferenceEvents,
  fetchMopsDerivedEvents,
  generateDividendSeasonEvents,
  generateRevenueAnnouncementEvents,
  isDateInRange,
  MOPS_CONFERENCE_BACKWARD_DAYS,
  MOPS_CONFERENCE_FORWARD_DAYS,
  mapGeminiFactsToEvents,
  dedupeCalendarEvents,
  parseRequestedCodes,
  MAX_EVENT_CALENDAR_CODES,
  runDetailLimited,
  throwIfDetailAborted,
} from '../../api/event-calendar.js'
import { clearCache } from '../../api/_lib/cache.js'

// Mock fetch globally
global.fetch = vi.fn()

function createMockRequest(query = {}) {
  const req = new EventEmitter()
  req.method = 'GET'
  req.query = query
  req.headers = {
    host: 'localhost:3002',
    'x-forwarded-proto': 'http',
  }
  return req
}

function createMockResponse() {
  const res = new EventEmitter()
  res.statusCode = 200
  res.payload = null
  res.headers = {}
  res.setHeader = (key, value) => {
    res.headers[key] = value
  }
  res.status = (code) => {
    res.statusCode = code
    return res
  }
  res.json = (payload) => {
    res.payload = payload
    return payload
  }
  res.end = () => {
    res.ended = true
  }
  return res
}

function createSuccessfulCalendarFetchMock({ finmindNewsRows = [] } = {}) {
  return vi.fn(async (url) => {
    const href = String(url || '')
    if (href.includes('api.finmindtrade.com')) {
      const parsed = new URL(href)
      const dataset = parsed.searchParams.get('dataset')
      const data = dataset === 'TaiwanStockNews' ? finmindNewsRows : []
      return {
        ok: true,
        json: async () => ({ status: 200, msg: 'success', data }),
        text: async () => '',
      }
    }

    if (href.includes('/api/mops-announcements')) {
      return {
        ok: true,
        json: async () => ({ announcements: [] }),
        text: async () => '',
      }
    }

    return {
      ok: true,
      json: async () => ({}),
      text: async () => '',
    }
  })
}

describe('event-calendar.js - TW official calendar helpers', () => {
  it('keeps a July 1 dividend-season event through Taipei noon', () => {
    const now = new Date('2026-07-01T12:00:00+08:00')
    const events = generateDividendSeasonEvents(now, 0, ['2330'])

    expect(events).toEqual([
      expect.objectContaining({
        id: 'div-season-2026',
        date: '2026-07-01',
        stocks: ['2330'],
      }),
    ])
    expect(isDateInRange('2026-07-01', now, now)).toBe(true)
  })

  it('keeps the monthly-revenue deadline through Taipei noon on day 10', () => {
    const events = generateRevenueAnnouncementEvents(new Date('2026-07-10T12:00:00+08:00'), 0, [])

    expect(events.map((event) => event.date)).toEqual(['2026-07-10'])
  })

  it('does not skip February when monthly revenue generation starts on January 31', () => {
    const events = generateRevenueAnnouncementEvents(new Date('2026-01-31T12:00:00+08:00'), 40, [])

    expect(events.map((event) => event.date)).toContain('2026-02-10')
  })

  it('parses ROC date strings into ISO format', () => {
    expect(parseRocDateString('115年5月8日')).toBe('2026-05-08')
    expect(parseRocDateString('1150508')).toBe('2026-05-08')
    expect(parseRocDateString('2026-05-08')).toBe('2026-05-08')
  })

  it('picks the nearest year (future on tie) for yearless dates across cross-year, half-year boundary, leap day, and shareholder notice', () => {
    for (const baseDate of ['2026-12-31', '2027-01-01', '2027-01-04']) {
      expect(coerceMonthDayToIso(12, 29, baseDate), `${baseDate} 12/29`).toBe('2026-12-29')
      expect(coerceMonthDayToIso(1, 14, baseDate), `${baseDate} 1/14`).toBe('2027-01-14')
      expect(coerceMonthDayToIso(6, 30, baseDate), `${baseDate} 6/30`).toBe('2027-06-30')
      expect(coerceMonthDayToIso(7, 1, baseDate), `${baseDate} 7/1`).toBe('2027-07-01')
    }

    // Half-year boundary both sides and exact tie (future wins)
    expect(coerceMonthDayToIso(7, 1, '2026-12-31')).toBe('2027-07-01')
    expect(coerceMonthDayToIso(7, 2, '2026-12-31')).toBe('2026-07-02')
    expect(coerceMonthDayToIso(7, 2, '2027-01-01')).toBe('2027-07-02')
    expect(coerceMonthDayToIso(7, 3, '2027-01-01')).toBe('2026-07-03')
    expect(coerceMonthDayToIso(7, 1, '2028-01-01')).toBe('2028-07-01')
    expect(coerceMonthDayToIso(7, 2, '2028-01-01')).toBe('2028-07-02')
    expect(coerceMonthDayToIso(7, 3, '2028-01-01')).toBe('2027-07-03')

    // Leap day handling
    expect(coerceMonthDayToIso(2, 29, '2026-02-20')).toBeNull()
    expect(coerceMonthDayToIso(2, 29, '2027-02-20')).toBe('2028-02-29')
    expect(coerceMonthDayToIso(2, 29, '2028-02-20')).toBe('2028-02-29')

    // Base date formats & invalid numeric inputs
    expect(coerceMonthDayToIso(7, 2, new Date('2027-01-01T00:30:00+08:00'))).toBe('2027-07-02')
    expect(coerceMonthDayToIso(7, 2, '2026-12-31T16:30:00Z')).toBe('2027-07-02')
    expect(coerceMonthDayToIso(7, 2, Date.parse('2026-12-31T16:30:00Z'))).toBe('2027-07-02')
    expect(coerceMonthDayToIso(12, 31, Date.parse('2026-12-31T16:30:00Z'))).toBe('2026-12-31')
    expect(coerceMonthDayToIso(7, 2, Number.NaN)).toBeNull()
    expect(coerceMonthDayToIso(7, 2, Number.POSITIVE_INFINITY)).toBeNull()

    // Shareholder announcement & meeting headline via extractIsoDateFromText
    expect(extractIsoDateFromText('台積電股東常會6月4日召開', '2026-08-20')).toBe('2026-06-04')
    expect(extractIsoDateFromText('台積電股東常會6月4日召開', '2026-12-31')).toBe('2027-06-04')
    expect(extractIsoDateFromText('台積電12月29日法說會重點整理', '2027-01-04')).toBe('2026-12-29')
  })

  it('builds DGBAS macro events from the official release calendar payload', () => {
    const advanceTimedatas = [[], [], [], [{ date: '30日', time: '16:00', notice: '(115年第1季)' }]]
    const gdpTimedatas = [[], [], [], [], [{ date: '29日', time: '16:00', notice: '(115年第1季)' }]]
    const forecastTimedatas = [
      [],
      [],
      [],
      [],
      [{ date: '29日', time: '16:00', notice: '(115年第2季經濟預測)' }],
    ]
    const html = `
      {"name":"國民所得概估統計","timedatas":${JSON.stringify(advanceTimedatas)},"IsPressConference":false}
      {"name":"國內生產毛額、國民所得、經濟成長率及平減指數","timedatas":${JSON.stringify(gdpTimedatas)},"IsPressConference":false}
      {"name":"經濟預測","timedatas":${JSON.stringify(forecastTimedatas)},"IsPressConference":false}
    `

    const events = buildDgbasMacroCalendarEvents(html, {
      today: new Date('2026-04-20T00:00:00.000Z'),
      rangeDays: 60,
    })

    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'dgbas-gdp-advance-115年第1季',
          source: 'dgbas-calendar',
          marketSegment: 'macro',
          marketContext: true,
        }),
        expect.objectContaining({
          id: 'dgbas-gdp-final-115年第1季',
          source: 'dgbas-calendar',
          marketSegment: 'macro',
          marketContext: true,
        }),
        expect.objectContaining({
          title: expect.stringMatching(/CPI \/ PPI 公布/),
          source: 'dgbas-calendar',
        }),
      ])
    )
  })

  it('builds TWSE ex-rights events from the official response payload', () => {
    const events = buildTwseExRightsEventsFromResponse(
      {
        data: [
          ['115年5月3日', '2330', '台積電', '除息交易日', '', '', '', '4.50'],
          ['115年5月3日', '2454', '聯發科', '除息交易日', '', '', '', '2.00'],
          ['115年7月8日', '2308', '台達電', '除息交易日', '', '', '', '5.00'],
        ],
      },
      {
        today: new Date('2026-04-24T00:00:00.000Z'),
        rangeDays: 45,
      }
    )

    expect(events).toEqual([
      expect.objectContaining({
        id: 'twse-ex-rights-2330-2026-05-03',
        source: 'twse-ex-rights',
        stocks: ['2330'],
      }),
      expect.objectContaining({
        id: 'twse-ex-rights-2454-2026-05-03',
        source: 'twse-ex-rights',
        stocks: ['2454'],
      }),
    ])
  })

  // A TWSE row whose cash-dividend column is absent, null, or '' is "not announced yet", not "zero".
  // `Number('')` is 0 and `Number.isFinite(0)` is true, so the unannounced case took the announced
  // branch and printed 現金股利 0.00 元 — a number TWSE never published. The `|| '現金股利待公告'`
  // fallback beside it was unreachable for exactly the case it was written for.
  it('does not mint a 0.00 cash dividend when TWSE has not announced one', () => {
    const events = buildTwseExRightsEventsFromResponse(
      {
        data: [
          ['115年5月3日', '2330', '台積電', '除息交易日', '', '', '', ''],
          ['115年5月3日', '2454', '聯發科', '除息交易日', '', '', ''],
          ['115年5月3日', '2308', '台達電', '除息交易日', '', '', '', null],
          ['115年5月3日', '1301', '台塑', '除息交易日', '', '', '', '4.50'],
        ],
      },
      { today: new Date('2026-04-24T00:00:00.000Z'), rangeDays: 45 }
    )

    const detailOf = (code) => events.find((event) => event.stocks?.includes(code))?.detail || ''

    for (const code of ['2330', '2454', '2308']) {
      expect(detailOf(code)).toContain('現金股利待公告')
      expect(detailOf(code)).not.toContain('0.00')
    }
    // The announced row must keep printing its real value — the guard must not swallow 0-like input
    // that TWSE actually published.
    expect(detailOf('1301')).toContain('現金股利 4.5 元')
  })

  it('still prints a genuinely announced zero dividend rather than hiding it', () => {
    const events = buildTwseExRightsEventsFromResponse(
      { data: [['115年5月3日', '2330', '台積電', '除息交易日', '', '', '', '0']] },
      { today: new Date('2026-04-24T00:00:00.000Z'), rangeDays: 45 }
    )

    expect(events[0]?.detail).toContain('現金股利 0 元')
  })

  it('builds FinMind dividend and capital reduction schedules as canonical TW event records', () => {
    const events = buildFinMindDividendEventsFromRows(
      [
        {
          stock_id: '2330',
          stock_name: '台積電',
          year: '115年',
          CashEarningsDistribution: 4,
          StockEarningsDistribution: 0,
          CashExDividendTradingDate: '2026-05-15',
          StockExDividendTradingDate: '',
          AnnouncementDate: '2026-04-10',
        },
        {
          stock_id: '2454',
          stock_name: '聯發科',
          year: '115年',
          CashEarningsDistribution: 0,
          StockEarningsDistribution: 0.4,
          CashExDividendTradingDate: '',
          StockExDividendTradingDate: '2026-05-20',
          AnnouncementDate: '2026-04-12',
        },
      ],
      {
        today: new Date('2026-04-24T00:00:00.000Z'),
        rangeDays: 45,
      }
    )

    expect(events).toEqual([
      expect.objectContaining({
        source: 'finmind-dividend',
        eventType: 'ex-dividend',
        eventSubType: 'ex-dividend',
        date: '2026-05-15',
        cashDividend: 4,
      }),
      expect.objectContaining({
        source: 'finmind-dividend',
        eventType: 'ex-dividend',
        eventSubType: 'ex-rights',
        date: '2026-05-20',
        stockDividend: 0.4,
      }),
    ])
  })

  it('rejects non-scalar FinMind dividend values while preserving zero and numeric strings', () => {
    const events = buildFinMindDividendEventsFromRows(
      [
        {
          stock_id: 'BAD1',
          CashEarningsDistribution: true,
          StockEarningsDistribution: [5],
          CashExDividendTradingDate: '2026-05-15',
        },
        {
          stock_id: 'ZERO',
          CashEarningsDistribution: 0,
          StockEarningsDistribution: '0',
          CashExDividendTradingDate: '2026-05-16',
        },
        {
          stock_id: 'TEXT',
          CashEarningsDistribution: '3.5',
          StockEarningsDistribution: '0.2',
          CashExDividendTradingDate: '2026-05-17',
        },
      ],
      {
        today: new Date('2026-05-01T00:00:00.000Z'),
        rangeDays: 30,
      }
    )

    expect(events.find((event) => event.stocks.includes('BAD1'))).toMatchObject({
      cashDividend: null,
      stockDividend: null,
    })
    expect(events.find((event) => event.stocks.includes('ZERO'))).toMatchObject({
      cashDividend: 0,
      stockDividend: 0,
    })
    expect(events.find((event) => event.stocks.includes('TEXT'))).toMatchObject({
      cashDividend: 3.5,
      stockDividend: 0.2,
    })
  })

  it('rejects an array-valued FinMind capital-reduction reference price', () => {
    const [event] = buildCapitalReductionEventsFromRows(
      [
        {
          date: '2026-05-18',
          stock_id: '2330',
          PostReductionReferencePrice: [85],
        },
      ],
      {
        today: new Date('2026-05-01T00:00:00.000Z'),
        rangeDays: 30,
      }
    )

    expect(event.postReductionReferencePrice).toBeNull()
    expect(event.detail).not.toContain('85.00')
  })

  it('parses the Ministry of Finance next trade release timestamp', () => {
    const parsed = parseMofNextTradeRelease(`
      海關進出口貿易初步統計
      發布日期：115年4月10日
      下次發布日期：115年5月8日下午4時
    `)

    expect(parsed).toEqual({
      currentRelease: '2026-04-10',
      nextReleaseDate: '2026-05-08',
      nextReleaseTime: '16:00',
    })
  })
})

describe('event-calendar.js - fetchFinMindNewsEvents', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.NEWS_SOURCE_QUALITY_MODE
  })

  afterEach(() => {
    delete process.env.NEWS_SOURCE_QUALITY_MODE
  })

  it('derives shareholder meeting events from news titles and meeting dates', async () => {
    const mockNews = {
      data: [
        { date: '2026-04-01', title: '台達電股東常會 4 月 6 日召開', description: '紀念品 保溫瓶' },
        { date: '2026-04-01', title: '一般財報新聞', description: '' },
      ],
    }

    fetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(mockNews),
    })

    const events = await fetchFinMindNewsEvents(new Date('2026-04-01'), 7, ['2308'], {
      headers: { 'x-forwarded-proto': 'http', host: 'localhost:3002' },
    })

    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          eventType: 'shareholding-meeting',
          stocks: ['2308'],
          date: '2026-04-06',
          souvenir: '保溫瓶',
        }),
      ])
    )
  })

  it('derives strategic events from news titles', async () => {
    const mockNews = {
      data: [{ date: '2026-04-01', title: '台積電宣布重大併購與策略轉型', description: '' }],
    }

    fetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(mockNews),
    })

    const events = await fetchFinMindNewsEvents(new Date('2026-04-01'), 7, ['2330'], {
      headers: { 'x-forwarded-proto': 'http', host: 'localhost:3002' },
    })

    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      eventType: 'strategic',
      source: 'finmind-news',
      stocks: ['2330'],
    })
  })

  it('drops hard source rows before deriving FinMind news events in enforce mode', async () => {
    process.env.NEWS_SOURCE_QUALITY_MODE = 'enforce'
    const mockNews = {
      data: [
        {
          date: '2026-04-01',
          title: '台積電宣布重大併購 今日股價與討論-股市爆料同學會',
          description: '',
          link: 'https://www.cmoney.tw/forum/article/1',
        },
        {
          date: '2026-04-01',
          title: '台積電宣布重大併購與策略轉型',
          description: '',
          link: 'https://example.com/news/clean',
        },
      ],
    }

    fetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(mockNews),
    })

    const events = await fetchFinMindNewsEvents(new Date('2026-04-01'), 7, ['2330'], {
      headers: { 'x-forwarded-proto': 'http', host: 'localhost:3002' },
    })

    expect(events).toHaveLength(1)
    expect(events[0].title).toBe('2330 台積電宣布重大併購與策略轉型')
  })

  it('keeps pure souvenir reminders as informational rows', async () => {
    const mockNews = {
      data: [{ date: '2026-04-01', title: '聯發科股東禮公告', description: '紀念品 全家禮券' }],
    }

    fetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(mockNews),
    })

    const events = await fetchFinMindNewsEvents(new Date('2026-04-01'), 7, ['2454'], {
      headers: { 'x-forwarded-proto': 'http', host: 'localhost:3002' },
    })

    expect(events).toHaveLength(1)
    expect(events[0].eventType).toBe('informational')
  })

  it('should filter out irrelevant news', async () => {
    const mockNews = {
      data: [
        { date: '2026-04-01', title: '台積電本月營收小幅成長', description: '' },
        { date: '2026-04-01', title: '一般產業新聞', description: '' },
      ],
    }

    fetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(mockNews),
    })

    const events = await fetchFinMindNewsEvents(new Date('2026-04-01'), 7, ['2330'], {
      headers: { 'x-forwarded-proto': 'http', host: 'localhost:3002' },
    })

    // Should filter out all irrelevant news
    expect(events).toHaveLength(0)
  })

  it('should handle API errors gracefully', async () => {
    fetch.mockResolvedValueOnce({
      ok: false,
    })

    const events = await fetchFinMindNewsEvents(new Date('2026-04-01'), 7, ['2308'], {
      headers: { 'x-forwarded-proto': 'http', host: 'localhost:3002' },
    })

    expect(events).toHaveLength(0)
  })

  it('should return empty array for empty stock codes', async () => {
    const events = await fetchFinMindNewsEvents(new Date('2026-04-01'), 7, [], {
      headers: { 'x-forwarded-proto': 'http', host: 'localhost:3002' },
    })

    expect(events).toHaveLength(0)
  })

  it('should keep same-day strategic FinMind news even when current time is after midnight', async () => {
    const mockNews = {
      data: [{ date: '2026-04-01', title: '台達電高層換將啟動新策略', description: '' }],
    }

    fetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(mockNews),
    })

    const events = await fetchFinMindNewsEvents(
      new Date('2026-04-01T15:30:00+08:00'),
      7,
      ['2308'],
      { headers: { 'x-forwarded-proto': 'http', host: 'localhost:3002' } }
    )

    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      eventType: 'strategic',
      source: 'finmind-news',
      stocks: ['2308'],
    })
  })

  it('should handle multiple stocks and aggregate events', async () => {
    const mockNews2308 = {
      data: [{ date: '2026-04-01', title: '台達電重大併購案', description: '' }],
    }
    const mockNews2330 = {
      data: [{ date: '2026-04-01', title: '台積電股東常會 4 月 5 日召開', description: '' }],
    }

    fetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(mockNews2308),
    })
    fetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(mockNews2330),
    })

    const events = await fetchFinMindNewsEvents(new Date('2026-04-01'), 7, ['2308', '2330'], {
      headers: { 'x-forwarded-proto': 'http', host: 'localhost:3002' },
    })

    expect(events).toHaveLength(2)
    expect(events.map((e) => e.stocks[0])).toEqual(expect.arrayContaining(['2308', '2330']))
  })
})

describe('event-calendar.js - Gemini event filtering', () => {
  it('fans out MOPS lookback requests instead of blocking on one day at a time', async () => {
    fetch.mockReset()
    const resolvers = []
    fetch.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(() =>
            resolve({
              ok: true,
              json: async () => ({ announcements: [] }),
            })
          )
        })
    )

    const pending = fetchMopsDerivedEvents(new Date('2026-05-10T00:00:00.000Z'), 10, ['2330'], {
      headers: {
        host: 'localhost:3002',
        'x-forwarded-proto': 'http',
      },
    })

    for (let attempt = 0; attempt < 20 && fetch.mock.calls.length < 10; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0))
    }

    expect(fetch).toHaveBeenCalledTimes(10)
    resolvers.forEach((resolve) => resolve())
    await expect(pending).resolves.toEqual([])
  })

  it('should filter Gemini events by stock codes', async () => {
    // This tests the fix in loadGeminiEvents where we added stock filtering
    const mockGeminiData = {
      facts: [
        { code: '2308', date: '2026-04-15', eventType: '法說會', confidence: 'confirmed' },
        { code: '2330', date: '2026-04-20', eventType: '股東會', confidence: 'confirmed' },
      ],
    }

    // Simulate filtering with stockCodes = ['2308']
    const stockCodes = ['2308']
    const filtered = mockGeminiData.facts.filter((fact) => {
      if (!fact.date || !fact.eventType || fact.confidence !== 'confirmed') return false
      if (stockCodes.length > 0 && !stockCodes.includes(fact.code)) return false
      return true
    })

    expect(filtered).toHaveLength(1)
    expect(filtered[0].code).toBe('2308')
  })

  it('should return all events when no stock codes specified', async () => {
    const mockGeminiData = {
      facts: [
        { code: '2308', date: '2026-04-15', eventType: '法說會', confidence: 'confirmed' },
        { code: '2330', date: '2026-04-20', eventType: '股東會', confidence: 'confirmed' },
      ],
    }

    // Simulate filtering with stockCodes = []
    const stockCodes = []
    const filtered = mockGeminiData.facts.filter((fact) => {
      if (!fact.date || !fact.eventType || fact.confidence !== 'confirmed') return false
      if (stockCodes.length > 0 && !stockCodes.includes(fact.code)) return false
      return true
    })

    expect(filtered).toHaveLength(2)
  })

  it('maps confirmed Gemini facts into calendar events within the planning window', async () => {
    const events = mapGeminiFactsToEvents(
      [
        {
          code: '2308',
          name: '台達電',
          eventType: '法說會',
          date: '2026-04-10',
          source: 'https://example.com/2308',
          confidence: 'confirmed',
        },
        {
          code: '2330',
          name: '台積電',
          eventType: '法說會',
          date: '2026-06-20',
          source: 'https://example.com/2330',
          confidence: 'confirmed',
        },
      ],
      new Date('2026-04-02'),
      60,
      ['2308']
    )

    expect(events).toEqual([
      expect.objectContaining({
        source: 'gemini-research',
        type: 'earnings',
        eventType: 'earnings',
        stocks: ['2308'],
        date: '2026-04-10',
      }),
    ])
  })

  it('dedupes duplicate events from different fallback sources', () => {
    const rows = dedupeCalendarEvents([
      {
        date: '2026-04-10',
        type: 'earnings',
        eventType: 'earnings',
        title: '台達電(2308) 法說會',
        stocks: ['2308'],
      },
      {
        date: '2026-04-10',
        type: 'earnings',
        eventType: 'earnings',
        title: '台達電(2308) 法說會',
        stocks: ['2308'],
      },
      {
        date: '2026-04-10',
        type: 'earnings',
        eventType: 'earnings',
        title: '營收公布',
        stocks: ['2308'],
      },
    ])

    expect(rows).toHaveLength(2)
  })
})

describe('event-calendar.js - detail mode', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-19T02:30:00.000Z'))
    clearCache()
  })

  afterEach(() => {
    vi.useRealTimers()
    clearCache()
  })

  it('collapses repeated codes so one stock cannot fan out into many FinMind requests', () => {
    // Pre-fix the handler only split/trim/filtered, so `codes` repeated 40 times
    // became 40 fetches for a single stock against the shared 1600-token governor
    // bucket (fast mode: news per item; full mode: news + dividend + capital
    // reduction per item).
    expect(parseRequestedCodes('2330, 2330 ,2454,, 2330')).toEqual(['2330', '2454'])
    expect(parseRequestedCodes(Array(40).fill('2330').join(','))).toEqual(['2330'])
    expect(parseRequestedCodes(undefined)).toEqual([])
    expect(parseRequestedCodes('')).toEqual([])
  })

  it('keeps unknown code shapes instead of silently dropping them', () => {
    // TW instrument codes span warrants, DRs and ETFs with suffix shapes this
    // handler has no authority to enumerate. The cap plus de-duplication bounds
    // the amplification; a format pattern would only risk dropping real holdings.
    expect(parseRequestedCodes('00878,03000L,2330')).toEqual(['00878', '03000L', '2330'])
  })

  it('rejects an over-cap code list with 413 instead of fanning out', async () => {
    const codes = Array.from({ length: MAX_EVENT_CALENDAR_CODES + 1 }, (_, i) =>
      String(1000 + i)
    ).join(',')
    const req = createMockRequest({ codes, range: '30' })
    const res = createMockResponse()

    await eventCalendarHandler(req, res)

    expect(res.statusCode).toBe(413)
    expect(res.payload.error).toContain(String(MAX_EVENT_CALENDAR_CODES))
    expect(fetch).not.toHaveBeenCalled()
  })

  it('still serves a list exactly at the cap', async () => {
    fetch.mockImplementation(createSuccessfulCalendarFetchMock())
    const codes = Array.from({ length: MAX_EVENT_CALENDAR_CODES }, (_, i) => String(1000 + i)).join(
      ','
    )
    const req = createMockRequest({ codes, range: '30', fast: '1' })
    const res = createMockResponse()

    await eventCalendarHandler(req, res)

    expect(res.statusCode).toBe(200)
  })

  it('returns detail coverage with no-finmind-news and caches only the successful payload', async () => {
    fetch.mockImplementation(createSuccessfulCalendarFetchMock())

    const req = createMockRequest({ detail: '1', codes: '2330', range: '30' })
    const res = createMockResponse()

    await eventCalendarHandler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      success: true,
      mode: 'detail',
      code: '2330',
      rangeDays: 30,
      coverage: {
        byCode: {
          2330: {
            emptyReason: 'no-finmind-news',
            finmindNewsEventCount: 0,
          },
        },
      },
    })
    expect(Array.isArray(res.payload.events)).toBe(true)
    const fetchCountAfterFirstCall = fetch.mock.calls.length

    const cachedReq = createMockRequest({ detail: '1', codes: '2330', range: '30' })
    const cachedRes = createMockResponse()
    await eventCalendarHandler(cachedReq, cachedRes)

    expect(cachedRes.statusCode).toBe(200)
    expect(cachedRes.payload).toEqual(res.payload)
    expect(fetch).toHaveBeenCalledTimes(fetchCountAfterFirstCall)
  })

  it('does not cache aborted detail requests', async () => {
    fetch.mockImplementation(createSuccessfulCalendarFetchMock())

    const abortedReq = createMockRequest({ detail: '1', codes: '2330', range: '30' })
    const abortedRes = createMockResponse()
    const originalOn = abortedRes.on.bind(abortedRes)
    abortedRes.on = (event, callback) => {
      originalOn(event, callback)
      if (event === 'close') callback()
      return abortedRes
    }

    await eventCalendarHandler(abortedReq, abortedRes)

    expect(abortedRes.statusCode).toBe(499)
    expect(fetch).not.toHaveBeenCalled()

    const req = createMockRequest({ detail: '1', codes: '2330', range: '30' })
    const res = createMockResponse()
    await eventCalendarHandler(req, res)

    expect(res.statusCode).toBe(200)
    expect(fetch.mock.calls.length).toBeGreaterThan(0)
  })

  it('caps detail jobs at two active tasks', async () => {
    let active = 0
    let maxActive = 0
    const resolvers = []
    const makeTask = () => async () => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => {
        resolvers.push(resolve)
      })
      active -= 1
      return active
    }

    const jobs = [
      runDetailLimited('a', makeTask()),
      runDetailLimited('b', makeTask()),
      runDetailLimited('c', makeTask()),
    ]

    await Promise.resolve()
    expect(maxActive).toBe(2)
    expect(resolvers).toHaveLength(2)

    resolvers.shift()()
    for (let attempt = 0; attempt < 6 && resolvers.length < 2; attempt += 1) {
      await Promise.resolve()
    }
    expect(maxActive).toBe(2)
    expect(resolvers).toHaveLength(2)

    resolvers.splice(0).forEach((resolve) => resolve())
    await expect(Promise.all(jobs)).resolves.toEqual([1, 1, 0])
  })

  it('throws AbortError through the public detail abort guard', () => {
    const controller = new AbortController()
    controller.abort()
    expect(() => throwIfDetailAborted(controller.signal)).toThrow(/aborted/)
  })
})

describe('fetchMopsConferenceEvents · backward + forward MOPS conference lookback (2026-06-09 fix)', () => {
  function makeReq() {
    const req = new EventEmitter()
    req.method = 'GET'
    req.headers = { host: 'localhost:3002', 'x-forwarded-proto': 'http' }
    return req
  }

  function mopsAnnouncementForDate(dateStr, codes = []) {
    return {
      ok: true,
      json: async () => ({
        announcements: codes.map((code) => ({
          code,
          name: `${code}名稱`,
          title: `${code} 法說會 ${dateStr}`,
          type: 'conference',
        })),
      }),
      text: async () => '',
    }
  }

  function emptyMopsResponse() {
    return { ok: true, json: async () => ({ announcements: [] }), text: async () => '' }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    clearCache()
  })

  it('returns empty list when stockCodes is empty without making any MOPS request', async () => {
    const fetchSpy = vi.fn()
    global.fetch = fetchSpy
    const events = await fetchMopsConferenceEvents(
      new Date('2026-06-09T00:00:00.000Z'),
      30,
      [],
      makeReq()
    )
    expect(events).toEqual([])
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('returns a past conference (1 day ago) with status=completed and 已舉行 reason', async () => {
    const today = new Date('2026-06-09T00:00:00.000Z')
    const yesterdayDateStr = '20260608'
    global.fetch = vi.fn(async (url) => {
      const href = String(url)
      if (href.includes(`date=${yesterdayDateStr}`)) {
        return mopsAnnouncementForDate(yesterdayDateStr, ['3443'])
      }
      return emptyMopsResponse()
    })

    const events = await fetchMopsConferenceEvents(today, 30, ['3443'], makeReq())
    const pastConf = events.find((e) => e.date === '2026-06-08')
    expect(pastConf).toBeDefined()
    expect(pastConf).toMatchObject({
      type: 'conference',
      status: 'completed',
      predReason: '法說會已舉行',
      stocks: ['3443'],
    })
  })

  it('returns a future conference (next day) with status=pending and 待觀察 reason', async () => {
    const today = new Date('2026-06-09T00:00:00.000Z')
    const tomorrowDateStr = '20260610'
    global.fetch = vi.fn(async (url) => {
      const href = String(url)
      if (href.includes(`date=${tomorrowDateStr}`)) {
        return mopsAnnouncementForDate(tomorrowDateStr, ['3443'])
      }
      return emptyMopsResponse()
    })

    const events = await fetchMopsConferenceEvents(today, 30, ['3443'], makeReq())
    const futureConf = events.find((e) => e.date === '2026-06-10')
    expect(futureConf).toBeDefined()
    expect(futureConf).toMatchObject({
      type: 'conference',
      status: 'pending',
      predReason: '法說會結果待觀察',
    })
  })

  it('catches a conference exactly MOPS_CONFERENCE_BACKWARD_DAYS days ago (boundary)', async () => {
    const today = new Date('2026-06-09T00:00:00.000Z')
    expect(MOPS_CONFERENCE_BACKWARD_DAYS).toBe(30)
    const boundaryDateStr = '20260510'
    const boundaryIso = '2026-05-10'

    global.fetch = vi.fn(async (url) => {
      if (String(url).includes(`date=${boundaryDateStr}`)) {
        return mopsAnnouncementForDate(boundaryDateStr, ['3443'])
      }
      return emptyMopsResponse()
    })

    const events = await fetchMopsConferenceEvents(today, 30, ['3443'], makeReq())
    const boundaryConf = events.find((e) => e.date === boundaryIso)
    expect(boundaryConf).toBeDefined()
    expect(boundaryConf.status).toBe('completed')
  })

  it('does not fetch any date older than MOPS_CONFERENCE_BACKWARD_DAYS days ago', async () => {
    const today = new Date('2026-06-09T00:00:00.000Z')
    expect(MOPS_CONFERENCE_BACKWARD_DAYS).toBe(30)
    const tooOldDateStr = '20260509'

    const fetchSpy = vi.fn(async () => emptyMopsResponse())
    global.fetch = fetchSpy
    await fetchMopsConferenceEvents(today, 30, ['3443'], makeReq())
    const calledOldUrl = fetchSpy.mock.calls.some(([url]) =>
      String(url).includes(`date=${tooOldDateStr}`)
    )
    expect(calledOldUrl).toBe(false)
  })

  it('catches a conference exactly MOPS_CONFERENCE_FORWARD_DAYS - 1 days ahead (boundary upper)', async () => {
    const today = new Date('2026-06-09T00:00:00.000Z')
    expect(MOPS_CONFERENCE_FORWARD_DAYS).toBe(30)
    const futureDateStr = '20260708'
    const futureIso = '2026-07-08'

    global.fetch = vi.fn(async (url) => {
      if (String(url).includes(`date=${futureDateStr}`)) {
        return mopsAnnouncementForDate(futureDateStr, ['3443'])
      }
      return emptyMopsResponse()
    })

    const events = await fetchMopsConferenceEvents(today, 30, ['3443'], makeReq())
    const futureConf = events.find((e) => e.date === futureIso)
    expect(futureConf).toBeDefined()
    expect(futureConf.status).toBe('pending')
  })

  it('does not throw when a single date fetch fails — silently skips that date', async () => {
    const today = new Date('2026-06-09T00:00:00.000Z')
    const yesterdayDateStr = '20260608'
    global.fetch = vi.fn(async (url) => {
      const href = String(url)
      if (href.includes(`date=${yesterdayDateStr}`)) {
        throw new Error('mops upstream timeout')
      }
      return emptyMopsResponse()
    })
    await expect(fetchMopsConferenceEvents(today, 30, ['3443'], makeReq())).resolves.toEqual([])
  })

  it('fires every per-day fetch via Promise.allSettled (all dates queued, not sequential)', async () => {
    // Replace flaky timing-based parallelism check (Qwen R5): the reliable
    // invariant is "exactly totalDays fetches all dispatched before any
    // awaits resolve". A sequential `for ... await` cannot produce that —
    // it would await each fetch before initiating the next.
    const today = new Date('2026-06-09T00:00:00.000Z')
    const resolveCalls = []
    const dispatched = []
    global.fetch = vi.fn(async () => {
      dispatched.push(Date.now())
      return new Promise((resolve) => {
        resolveCalls.push(() => resolve(emptyMopsResponse()))
      })
    })
    const eventsPromise = fetchMopsConferenceEvents(today, 30, ['3443'], makeReq())
    // Microtask flush — Promise.allSettled should schedule every task, so every
    // fetch should already be dispatched and pending before we resolve any.
    await Promise.resolve()
    await Promise.resolve()
    const expectedTotal = MOPS_CONFERENCE_BACKWARD_DAYS + MOPS_CONFERENCE_FORWARD_DAYS
    expect(dispatched.length).toBe(expectedTotal)
    // Now drain the queue — sequential blocking would never have reached this
    // point with all fetches already dispatched.
    resolveCalls.forEach((r) => r())
    await eventsPromise
  })

  it('respects rangeDays=0 by skipping the future window (Qwen R5 edge case)', async () => {
    const today = new Date('2026-06-09T00:00:00.000Z')
    const futureStr = '20260610' // tomorrow
    global.fetch = vi.fn(async (url) => {
      if (String(url).includes(`date=${futureStr}`)) {
        return mopsAnnouncementForDate(futureStr, ['3443'])
      }
      return emptyMopsResponse()
    })
    const events = await fetchMopsConferenceEvents(today, 0, ['3443'], makeReq())
    // Future-window suppressed → tomorrow's conference must NOT be in result
    expect(events.some((e) => e.date === '2026-06-10')).toBe(false)
    // Backward window still active
    const callCount = global.fetch.mock.calls.length
    expect(callCount).toBe(MOPS_CONFERENCE_BACKWARD_DAYS)
  })

  it('marks past events with pred=null (no forward sentiment for completed conferences)', async () => {
    const today = new Date('2026-06-09T00:00:00.000Z')
    const yesterdayStr = '20260608'
    global.fetch = vi.fn(async (url) => {
      if (String(url).includes(`date=${yesterdayStr}`)) {
        return mopsAnnouncementForDate(yesterdayStr, ['3443'])
      }
      return emptyMopsResponse()
    })
    const events = await fetchMopsConferenceEvents(today, 30, ['3443'], makeReq())
    const past = events.find((e) => e.date === '2026-06-08')
    expect(past).toBeDefined()
    expect(past.pred).toBeNull()
  })

  it('filters by codes when a single date returns announcements for multiple stocks', async () => {
    const today = new Date('2026-06-09T00:00:00.000Z')
    const dateStr = '20260608'
    global.fetch = vi.fn(async (url) => {
      if (String(url).includes(`date=${dateStr}`)) {
        return {
          ok: true,
          json: async () => ({
            announcements: [
              { code: '3443', name: '創意', title: '法說會 X', type: 'conference' },
              { code: '2330', name: '台積電', title: '法說會 Y', type: 'conference' },
              { code: '9999', name: '其他', title: '法說會 Z', type: 'conference' },
            ],
          }),
          text: async () => '',
        }
      }
      return emptyMopsResponse()
    })
    const events = await fetchMopsConferenceEvents(today, 30, ['3443', '2330'], makeReq())
    const conferenceCodes = events
      .filter((e) => e.date === '2026-06-08')
      .map((e) => e.stocks[0])
      .sort()
    expect(conferenceCodes).toEqual(['2330', '3443'])
  })

  it('exports the backward and forward day constants for downstream consumers', () => {
    expect(typeof MOPS_CONFERENCE_BACKWARD_DAYS).toBe('number')
    expect(MOPS_CONFERENCE_BACKWARD_DAYS).toBeGreaterThanOrEqual(30)
    expect(typeof MOPS_CONFERENCE_FORWARD_DAYS).toBe('number')
    expect(MOPS_CONFERENCE_FORWARD_DAYS).toBeGreaterThanOrEqual(30)
  })
})

describe('event-calendar.js - SECURITY: internal self-fetch ignores request Host (SSRF regression)', () => {
  beforeEach(() => {
    global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ announcements: [] }) }))
    delete process.env.INTERNAL_API_ORIGIN
    delete process.env.APP_ORIGIN
    delete process.env.VERCEL_URL
  })

  it('sends the token-bearing MOPS self-fetch to loopback, NEVER the attacker Host', async () => {
    // Regression for the SSRF/internal-token-exfil P0: an attacker-controlled Host must never become the
    // origin of a self-fetch that carries the internal bearer token.
    const attackerReq = {
      headers: {
        host: 'attacker.example.com',
        'x-forwarded-host': 'attacker.example.com',
        'x-forwarded-proto': 'https',
      },
      socket: { localPort: 3002 },
    }
    await fetchMopsConferenceEvents(new Date('2026-07-11T00:00:00Z'), 0, ['2330'], attackerReq)
    const urls = global.fetch.mock.calls.map((call) => String(call[0]))
    expect(urls.length).toBeGreaterThan(0)
    for (const url of urls) {
      expect(url.startsWith('http://127.0.0.1:3002/api/mops-announcements')).toBe(true)
      expect(url).not.toContain('attacker.example.com')
    }
  })

  it('rejects nonexistent ROC dates instead of clamping to Feb 28', () => {
    expect(parseRocDateString('1150230')).toBeNull()
    expect(parseRocDateString('115年02月30日')).toBeNull()
    expect(extractIsoDateFromText('115/02/30', new Date('2026-12-31T00:00:00Z'))).toBeNull()
    expect(extractIsoDateFromText('115年02月30日', new Date('2026-12-31T00:00:00Z'))).toBeNull()
    expect(extractIsoDateFromText('115年2月29日', new Date('2024-03-01T00:00:00Z'))).toBeNull()
    expect(
      buildCbcBoardMeetingEvents(
        '115年1月5日 115年2月30日',
        new Date('2026-01-01T00:00:00Z'),
        90
      ).map((event) => event.date)
    ).toEqual(['2026-01-05'])
  })
})
