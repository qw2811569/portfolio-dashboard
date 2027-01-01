// @vitest-environment node
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import eventCalendarHandler, {
  buildDgbasMacroCalendarEvents,
  buildFinMindDividendEventsFromRows,
  buildTwseExRightsEventsFromResponse,
  buildCbcAnnouncementEvents,
  buildCbcBoardMeetingEvents,
  buildCbcFxCalendarEvents,
  buildFscAnnouncementEvents,
  buildMofTradeReleaseEvents,
  collectFullCalendarEvents,
  dedupeCalendarEvents,
  fetchFinMindNewsEvents,
  fetchMopsDerivedEvents,
  generateRevenueAnnouncementEvents,
  parseCbcBoardScheduleLinks,
} from '../../api/event-calendar.js'
import { loadPreannouncementCalendarEvents } from '../../api/_lib/event-calendar-preannouncements.js'
import { writeDailyEventsSnapshot } from '../../api/_lib/daily-events-store.js'
import {
  resolveDailyEventsCronOutcome,
  runDailyEventsJob,
} from '../../api/cron/collect-daily-events.js'
import { formatDividendSummary } from '../../src/lib/eventsPanelHelpers.js'
import { formatFailedEventSourcesNotice } from '../../src/lib/eventCalendarSourceStatus.js'
import { buildFixedMarketNote } from '../../src/lib/fixedMarketNote.js'
import { clearCache } from '../../api/_lib/cache.js'

const FIXTURE_DIR = path.resolve(process.cwd(), 'tests/fixtures/event-calendar')

async function readFixture(name) {
  return fs.readFile(path.join(FIXTURE_DIR, name), 'utf8')
}

async function seedPreannouncementArchive(dataDir, capturedDate, market, table, bodyText) {
  const sha = crypto.createHash('sha256').update(bodyText).digest('hex')
  const dir = path.join(
    dataDir,
    'corporate-actions',
    'corporate-action-preannouncements',
    market,
    table,
    capturedDate
  )
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(
    path.join(dir, `${sha}.json`),
    JSON.stringify({ sha256: sha, contentType: 'json', body: bodyText })
  )
  await fs.writeFile(
    path.join(dir, 'index.json'),
    JSON.stringify({
      market,
      table,
      capturedDate,
      entries: [
        {
          captureSeq: '0001',
          capturedAt: `${capturedDate}T07:30:00.000Z`,
          runId: `${capturedDate}T07`,
          contentSha256: sha,
          objectKey: `corporate-action-preannouncements/${market}/${table}/${capturedDate}/${sha}.json`,
        },
      ],
    })
  )
}

function createMockReq(query = {}) {
  return {
    method: 'GET',
    query,
    headers: { host: '127.0.0.1:3002' },
    socket: { localPort: 3002 },
  }
}

function createMockRes() {
  const res = {
    statusCode: 200,
    payload: null,
    headers: {},
    setHeader(k, v) {
      this.headers[k] = v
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
      return this
    },
  }
  return res
}

function createFixtureFetch({ modeBySource = {}, fixtures = {} } = {}) {
  return vi.fn(async (input) => {
    const url = String(input || '')
    const mode = (key) => modeBySource[key] || 'ok'

    if (url.includes('stat.gov.tw/News_NoticeCalendar')) {
      if (mode('dgbas-calendar') === 'failed')
        return { ok: false, status: 503, text: async () => '' }
      if (mode('dgbas-calendar') === 'empty')
        return { ok: true, status: 200, text: async () => '<html></html>' }
      return { ok: true, status: 200, text: async () => fixtures.dgbas }
    }
    if (url.includes('cbc.gov.tw/tw/lp-357-1.html')) {
      if (mode('cbc-board') === 'failed') return { ok: false, status: 502, text: async () => '' }
      if (mode('cbc-board') === 'empty')
        return { ok: true, status: 200, text: async () => '<html><ul></ul></html>' }
      return { ok: true, status: 200, text: async () => fixtures.cbcLp357 }
    }
    if (url.includes('cbc.gov.tw/tw/cp-357-')) {
      if (mode('cbc-board') === 'failed') return { ok: false, status: 502, text: async () => '' }
      if (mode('cbc-board') === 'empty')
        return { ok: true, status: 200, text: async () => '<html></html>' }
      return { ok: true, status: 200, text: async () => fixtures.cbcBoard116 }
    }
    if (url.includes('cbc.gov.tw/tw/lp-302-1-2-20.html')) {
      if (mode('cbc-fx') === 'failed') return { ok: false, status: 503, text: async () => '' }
      if (mode('cbc-fx') === 'empty')
        return { ok: true, status: 200, text: async () => '<html><ul></ul></html>' }
      return { ok: true, status: 200, text: async () => fixtures.cbcList }
    }
    if (url.includes('cbc.gov.tw/tw/lp-302-1.html')) {
      if (mode('cbc-news') === 'failed' && mode('cbc-fx') === 'failed') {
        return { ok: false, status: 503, text: async () => '' }
      }
      if (mode('cbc-news') === 'empty' && mode('cbc-fx') === 'empty') {
        return { ok: true, status: 200, text: async () => '<html><ul></ul></html>' }
      }
      return { ok: true, status: 200, text: async () => fixtures.cbcList }
    }
    if (url.includes('cbc.gov.tw/tw/cp-302-')) {
      if (mode('cbc-fx') === 'failed') return { ok: false, status: 503, text: async () => '' }
      if (mode('cbc-fx') === 'empty')
        return { ok: true, status: 200, text: async () => '<html></html>' }
      return { ok: true, status: 200, text: async () => fixtures.cbcFxDetail }
    }
    if (url.includes('fsc.gov.tw/RSS')) {
      if (mode('fsc-rss') === 'failed') return { ok: false, status: 500, text: async () => '' }
      if (mode('fsc-rss') === 'empty')
        return { ok: true, status: 200, text: async () => '<rss><channel></channel></rss>' }
      return { ok: true, status: 200, text: async () => fixtures.fsc }
    }
    if (url.includes('mof.gov.tw/singlehtml/121')) {
      if (mode('mof-calendar') === 'failed') return { ok: false, status: 500, text: async () => '' }
      if (mode('mof-calendar') === 'empty')
        return { ok: true, status: 200, text: async () => '<html></html>' }
      return { ok: true, status: 200, text: async () => fixtures.mof }
    }
    if (url.includes('twse.com.tw/exchangeReport/TWT48U')) {
      if (mode('twse-ex-rights') === 'failed')
        return { ok: false, status: 503, json: async () => ({}) }
      if (mode('twse-ex-rights') === 'empty')
        return {
          ok: true,
          status: 200,
          json: async () => ({ stat: '很抱歉，沒有符合條件的資料!', data: [] }),
        }
      return { ok: true, status: 200, json: async () => JSON.parse(fixtures.twt48u) }
    }
    if (url.includes('api.finmindtrade.com')) {
      const parsed = new URL(url)
      const ds = parsed.searchParams.get('dataset')
      const code = parsed.searchParams.get('data_id')
      if (ds === 'TaiwanStockDividend') {
        if (mode('finmind-dividend') === 'failed')
          return { ok: false, status: 500, text: async () => '', json: async () => ({}) }
        if (mode('finmind-dividend') === 'empty')
          return {
            ok: true,
            status: 200,
            text: async () => '',
            json: async () => ({ status: 200, data: [] }),
          }
        if (code === '2330')
          return {
            ok: true,
            status: 200,
            text: async () => fixtures.fm2330,
            json: async () => JSON.parse(fixtures.fm2330),
          }
        return {
          ok: true,
          status: 200,
          text: async () => '',
          json: async () => ({ status: 200, data: [] }),
        }
      }
      if (ds === 'TaiwanStockCapitalReductionReferencePrice') {
        if (mode('finmind-capital-reduction') === 'failed')
          return { ok: false, status: 400, text: async () => '', json: async () => ({}) }
        if (mode('finmind-capital-reduction') === 'empty')
          return {
            ok: true,
            status: 200,
            text: async () => '',
            json: async () => ({ status: 200, data: [] }),
          }
        if (code !== '2317')
          return {
            ok: true,
            status: 200,
            text: async () => '',
            json: async () => ({ status: 200, data: [] }),
          }
        return {
          ok: true,
          status: 200,
          text: async () => '',
          json: async () => ({
            status: 200,
            data: [
              {
                date: '2027-01-12',
                stock_id: '2317',
                ReasonforCapitalReduction: '現金減資',
                PostReductionReferencePrice: 120.5,
              },
            ],
          }),
        }
      }
      if (ds === 'TaiwanStockNews') {
        if (mode('finmind-news') === 'failed')
          return { ok: false, status: 503, text: async () => '', json: async () => ({}) }
        if (mode('finmind-news') === 'empty')
          return {
            ok: true,
            status: 200,
            text: async () => '',
            json: async () => ({ status: 200, data: [] }),
          }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 200,
            data: [
              {
                date: '2026-12-23',
                title: '台積電1/14法說會登場',
                link: `https://example.com/conf-${code}`,
              },
            ],
          }),
        }
      }
    }
    if (url.includes('/api/mops-announcements')) {
      if (mode('mops') === 'failed') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ announcements: [], fallbackReason: 'mops-failed' }),
        }
      }
      if (mode('mops') === 'empty') {
        return { ok: true, status: 200, json: async () => ({ announcements: [] }) }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          announcements: url.includes('date=20261223')
            ? [
                {
                  code: '2330',
                  name: '台積電',
                  title: '本公司將於 116 年 1 月 14 日召開法人說明會',
                  type: 'conference',
                  link: 'https://mops.twse.com.tw/mops/#/web/t100sb02_1',
                },
              ]
            : [],
        }),
      }
    }
    if (url.includes('TWT49U')) {
      const body = JSON.stringify({ stat: '很抱歉，沒有符合條件的資料!' })
      return { ok: true, status: 200, text: async () => body, json: async () => JSON.parse(body) }
    }
    if (url.includes('exDailyQ')) {
      const parsed = new URL(url)
      const toCompact = (raw) => {
        const [y, m, d] = String(raw || '').split('/')
        return `${parseInt(y, 10) + 1911}${m}${d}`
      }
      const dateRange = `${toCompact(parsed.searchParams.get('startDate'))}~${toCompact(parsed.searchParams.get('endDate'))}`
      const body = JSON.stringify({
        date: dateRange,
        stat: 'ok',
        tables: [
          {
            totalCount: 0,
            fields: [
              '除權息日期',
              '代號',
              '名稱',
              '現金股利',
              '每仟股無償配股',
              '現金增資股數',
              '按持股比例仟股認購',
              '權/息',
            ],
            data: [],
          },
        ],
      })
      return { ok: true, status: 200, text: async () => body, json: async () => JSON.parse(body) }
    }
    return { ok: false, status: 404, text: async () => '' }
  })
}

describe('event-calendar completeness (real public fixtures & 6 required dates)', () => {
  const originalFetch = globalThis.fetch
  let fixtures
  let tempDir

  beforeEach(async () => {
    clearCache()
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'evcal-complete-'))
    process.env.STORAGE_LOCAL_DATA_DIR = tempDir
    process.env.PD_STORAGE_LOCAL_ONLY = '1'
    fixtures = {
      dgbas: await readFixture('dgbas-cal-20261223.html'),
      cbcLp357: await readFixture('cbc-lp357-20261223.html'),
      cbcBoard116: await readFixture('cbc-board-116-20261223.html'),
      cbcList: await readFixture('cbc-list-20261223.html'),
      cbcFxDetail: await readFixture('cbc-fx-detail-20261223.html'),
      mof: await readFixture('mof-trade-20261223.html'),
      fsc: await readFixture('fsc-rss-20261223.xml'),
      twt48u: await readFixture('twt48u-20261223.json'),
      fm2330: await readFixture('finmind-dividend-2330-20261223.json'),
      decap: await readFixture('tpex-decap-sample.json'),
    }
    await seedPreannouncementArchive(tempDir, '2026-12-23', 'tpex', 'decap', fixtures.decap)
    vi.useFakeTimers({ toFake: ['Date'] })
  })

  afterEach(async () => {
    vi.useRealTimers()
    globalThis.fetch = originalFetch
    clearCache()
    delete process.env.STORAGE_LOCAL_DATA_DIR
    delete process.env.PD_STORAGE_LOCAL_ONLY
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('fixes all 6 issues on 2026-12-23 with real fixtures (30d window)', async () => {
    vi.setSystemTime(new Date('2026-12-23T19:00:00+08:00'))
    globalThis.fetch = createFixtureFetch({ fixtures })

    const bundle = await collectFullCalendarEvents({
      today: new Date('2026-12-23T19:00:00+08:00'),
      rangeDays: 30,
      stockCodes: ['2330', '2317', '2454'],
      req: createMockReq(),
      dataDir: tempDir,
    })
    const events = dedupeCalendarEvents(bundle.events).sort((a, b) => a.date.localeCompare(b.date))
    const titles = events.map((e) => `${e.date} ${e.title}`)

    // Holidays
    expect(titles).toContain('2026-12-25 台股休市｜行憲紀念日')
    expect(titles).toContain('2027-01-01 台股休市｜中華民國開國紀念日')
    // FX & MOF export
    expect(titles).toContain('2027-01-06 央行外匯存底公布')
    expect(titles).toContain('2027-01-08 財政部出口統計公布')
    // CPI fixed: 2026/12 CPI on 2027-01-08 (NOT 2027-02-05!)
    expect(titles).toContain('2027-01-08 2026/12 CPI / PPI 公布')
    expect(titles.some((t) => t.includes('2027-02-05 2026/12 CPI'))).toBe(false)
    // Monthly revenue rolled off Sunday 1/10 -> Monday 1/11, concise detail
    const rev = events.find((e) => e.id === 'rev-2027-01-11')
    expect(rev).toMatchObject({
      date: '2027-01-11',
      title: '1/11 公布截止｜2026/12 月營收（遇假日順延）',
    })
    expect(rev.detail).toContain('台積電(2330)')
    expect(rev.detail).toContain('原定 1/10，遇假日順延至 1/11')
    // Cross-year FOMC (inside 45d fixed lookahead) and DGBAS GDP advance (2027-01-29)
    expect(titles).toContain('2027-01-27 FOMC 利率決議')
    expect(titles).toContain('2027-01-29 115Q4 GDP 概估')
    // FSC RSS RFC-2822 dates parsed
    expect(events.some((e) => e.source === 'fsc-rss')).toBe(true)
    // Preannouncement decap (2317) + FinMind cap red deduplicated into ONE event preferring official preannouncements
    const decapEvents = events.filter((e) => e.eventSubType === 'capital-reduction')
    expect(decapEvents).toHaveLength(1)
    expect(decapEvents[0]).toMatchObject({
      date: '2027-01-12',
      source: 'preannouncements',
      title: '鴻海(2317) 減資恢復買賣',
    })
    // Official MOPS conference schedule wins over FinMind news for the same (date, code)
    const confEvents = events.filter((e) => e.date === '2027-01-14' && e.stocks.includes('2330'))
    expect(confEvents).toHaveLength(1)
    expect(confEvents[0]).toMatchObject({ source: 'mops', title: '台積電(2330) 法說會' })
    expect(bundle.sourceStatus.mops.status).toBe('ok')
    // Every event has a safe http/https link
    expect(events.every((e) => /^https?:\/\//i.test(e.link || ''))).toBe(true)
    // CPI link is NOT the broken 404 English URL
    const cpi = events.find((e) => e.id === 'dgbas-cpi-2027-01-08')
    expect(cpi.link).not.toContain('english/cpi.htm')
  })

  it('covers 2026-12-25, 2027-01-01, 2027-01-08, 2027-02 Lunar New Year, and 2027-07 peak season', async () => {
    // 2026-12-25
    const dec25 = buildDgbasMacroCalendarEvents(fixtures.dgbas, {
      today: '2026-12-25',
      rangeDays: 45,
    })
    expect(dec25.map((e) => [e.date, e.title])).toEqual(
      expect.arrayContaining([
        ['2027-01-08', '2026/12 CPI / PPI 公布'],
        ['2027-01-29', '115Q4 GDP 概估'],
      ])
    )

    // 2027-01-01
    const jan01 = buildDgbasMacroCalendarEvents(fixtures.dgbas, {
      today: '2027-01-01',
      rangeDays: 45,
    })
    expect(jan01.map((e) => [e.date, e.title])).toEqual(
      expect.arrayContaining([
        ['2027-01-08', '2026/12 CPI / PPI 公布'],
        ['2027-01-29', '115Q4 GDP 概估'],
        ['2027-02-12', '2027/01 CPI / PPI 公布'],
      ])
    )

    // 2027-01-08 (Fri)
    const jan08Rev = generateRevenueAnnouncementEvents('2027-01-08', 40, ['2330', '2317'])
    expect(jan08Rev.map((e) => [e.date, e.title])).toEqual([
      ['2027-01-11', '1/11 公布截止｜2026/12 月營收（遇假日順延）'],
      ['2027-02-15', '2/15 公布截止｜2027/01 月營收（春節展延）'],
    ])

    // 2027-02 Lunar New Year window: official CPI dates from PageSize=50
    // (2027/01 -> 2027-02-12, 2027/02 -> 2027-03-09, NOT guessed 2027-03-08).
    const feb2027 = buildDgbasMacroCalendarEvents(fixtures.dgbas, {
      today: '2027-02-01',
      rangeDays: 45,
    })
    expect(feb2027.map((e) => [e.date, e.title])).toEqual(
      expect.arrayContaining([
        ['2027-02-12', '2027/01 CPI / PPI 公布'],
        ['2027-02-26', 'GDP 115Q3～115Q4 更新（最晚 2/26，確定日未公布）'],
        ['2027-03-09', '2027/02 CPI / PPI 公布'],
      ])
    )
    const gdpDeadline = feb2027.find((e) => e.id === 'dgbas-gdp-final-115Q3~115Q4')
    expect(gdpDeadline).toMatchObject({ date: '2027-02-26', time: '' })
    expect(feb2027.some((e) => e.date === '2027-03-08')).toBe(false)
    // Cross-year CBC 116 board schedule includes 2027-03-18
    const boardLinks = parseCbcBoardScheduleLinks(fixtures.cbcLp357)
    expect(boardLinks.map((l) => l.year)).toEqual(expect.arrayContaining([2026, 2027]))
    const marBoard = buildCbcBoardMeetingEvents(fixtures.cbcBoard116, '2027-02-01', 60)
    expect(marBoard.map((e) => e.date)).toContain('2027-03-18')

    // 2027-07 peak ex-dividend season: Sat 7/10 rolls to Mon 7/12
    const julRev = generateRevenueAnnouncementEvents('2027-07-01', 30, ['2330', '2317', '2454'])
    expect(julRev).toEqual([
      expect.objectContaining({
        date: '2027-07-12',
        title: '7/12 公布截止｜2027/06 月營收（遇假日順延）',
      }),
    ])
  })

  it('strips HTML from TWSE TWT48U unannounced dividend rows and keeps announced values', () => {
    const events = buildTwseExRightsEventsFromResponse(JSON.parse(fixtures.twt48u), {
      today: '2026-12-23',
      rangeDays: 30,
    })
    const etfUnannounced = events.find((e) => e.stocks.includes('00400A'))
    expect(etfUnannounced.title).toBe('主動國泰動能高息(00400A) 除息')
    expect(etfUnannounced.detail).toContain('待公告實際收益分配金額')
    expect(etfUnannounced.detail).not.toContain('<p')
    expect(etfUnannounced.detail).not.toContain('0.00')
    expect(etfUnannounced.cashDividend).toBeNull()

    const announced = events.find((e) => e.stocks.includes('00907'))
    expect(announced.title).toBe('永豐優息存股(00907) 除息')
    expect(announced.cashDividend).toBeCloseTo(0.268, 3)
  })

  it('reports ok, empty, and failed states accurately for every external source', async () => {
    vi.setSystemTime(new Date('2026-12-23T19:00:00+08:00'))
    const externalKeys = [
      'dgbas-calendar',
      'cbc-board',
      'cbc-fx',
      'cbc-news',
      'fsc-rss',
      'mof-calendar',
      'twse-ex-rights',
      'finmind-dividend',
      'finmind-capital-reduction',
      'finmind-news',
    ]

    // OK
    globalThis.fetch = createFixtureFetch({ fixtures })
    const okBundle = await collectFullCalendarEvents({
      today: new Date('2026-12-23T19:00:00+08:00'),
      rangeDays: 30,
      stockCodes: ['2330', '2454'],
      req: createMockReq(),
      dataDir: tempDir,
    })
    expect(okBundle.sourceStatus.preannouncements.status).toBe('empty') // 2317 not in ['2330','2454']
    expect(okBundle.sourceStatus.mops.status).toBe('ok')
    const okAllBundle = await collectFullCalendarEvents({
      today: new Date('2026-12-23T19:00:00+08:00'),
      rangeDays: 90,
      stockCodes: ['00907', '2330', '2454', '2317'],
      req: createMockReq(),
      dataDir: tempDir,
    })
    expect(okAllBundle.sourceStatus.preannouncements.status).toBe('ok')
    expect(okAllBundle.sourceStatus.mops.status).toBe('ok')
    for (const key of externalKeys) {
      expect(okAllBundle.sourceStatus[key].status, `expected ${key} ok`).toBe('ok')
    }

    // EMPTY (structurally valid pages with no in-window events; blank/maintenance pages must be 'failed')
    const finmindEmptyKeys = new Set([
      'finmind-dividend',
      'finmind-capital-reduction',
      'finmind-news',
      'twse-ex-rights',
    ])
    const baseEmptyFetch = createFixtureFetch({
      modeBySource: { ...Object.fromEntries(externalKeys.map((k) => [k, 'empty'])), mops: 'empty' },
      fixtures,
    })
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input || '')
      if (url.includes('stat.gov.tw/News_NoticeCalendar')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            '<!doctype html><html><body><script>VueData = {"list":[{"name":"消費者物價指數","timedatas":[[],[],[],[],[],[],[],[],[],[],[],[]],"IsPressConference":false}],"year":115,"month":10}</script></body></html>',
        }
      }
      if (url.includes('cbc.gov.tw/tw/lp-357-1.html')) {
        return { ok: true, status: 200, text: async () => fixtures.cbcLp357 }
      }
      if (url.includes('cbc.gov.tw/tw/cp-357-')) {
        return { ok: true, status: 200, text: async () => fixtures.cbcBoard116 }
      }
      if (url.includes('cbc.gov.tw/tw/lp-302-1.html')) {
        return { ok: true, status: 200, text: async () => fixtures.cbcList }
      }
      if (url.includes('cbc.gov.tw/tw/cp-302-')) {
        return { ok: true, status: 200, text: async () => fixtures.cbcFxDetail }
      }
      if (url.includes('fsc.gov.tw/RSS')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            '<rss><channel><item><title>舊聞</title><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate><link>https://www.fsc.gov.tw/1</link></item></channel></rss>',
        }
      }
      if (url.includes('mof.gov.tw/singlehtml/121')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            '<p>海關進出口貿易初步統計 發布日期：116年12月8日 下次發布日期：117年1月8日下午4時</p>',
        }
      }
      return baseEmptyFetch(input)
    })
    const emptyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'evcal-empty-'))
    try {
      const emptyBundle = await collectFullCalendarEvents({
        today: new Date('2026-12-23T19:00:00+08:00'),
        rangeDays: 10,
        stockCodes: ['2330'],
        req: createMockReq(),
        dataDir: emptyDir,
      })
      for (const key of [
        ...finmindEmptyKeys,
        'mof-calendar',
        'fsc-rss',
        'cbc-board',
        'preannouncements',
      ]) {
        expect(emptyBundle.sourceStatus[key].status, `expected ${key} empty`).toBe('empty')
      }
      expect(emptyBundle.sourceStatus.mops.status).toBe('empty')
    } finally {
      await fs.rm(emptyDir, { recursive: true, force: true })
    }

    // UNEXPECTED MAINTENANCE / BLANK 200 PAGES -> MUST BE 'failed' (never 'empty')
    for (const body of ['<html><body>系統維護中</body></html>', '']) {
      globalThis.fetch = vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => body,
        json: async () => ({}),
      }))
      const maintBundle = await collectFullCalendarEvents({
        today: new Date('2026-12-23T19:00:00+08:00'),
        rangeDays: 30,
        stockCodes: ['2330'],
        req: createMockReq(),
        dataDir: tempDir,
      })
      for (const key of [
        'dgbas-calendar',
        'cbc-board',
        'cbc-fx',
        'cbc-news',
        'fsc-rss',
        'mof-calendar',
        'twse-ex-rights',
      ]) {
        expect(
          maintBundle.sourceStatus[key].status,
          `expected ${key} failed for maintenance body`
        ).toBe('failed')
      }
    }

    // FAILED
    const failedModes = {
      ...Object.fromEntries(externalKeys.map((k) => [k, 'failed'])),
      mops: 'failed',
    }
    globalThis.fetch = createFixtureFetch({ modeBySource: failedModes, fixtures })
    const badDir = await fs.mkdtemp(path.join(os.tmpdir(), 'evcal-bad-'))
    try {
      await seedPreannouncementArchive(badDir, '2026-12-23', 'tpex', 'decap', '{not-json')
      const badPre = await loadPreannouncementCalendarEvents({
        today: '2026-12-23',
        rangeDays: 30,
        stockCodes: ['2317'],
        dataDir: badDir,
      })
      expect(badPre.status).toBe('failed')

      const failedBundle = await collectFullCalendarEvents({
        today: new Date('2026-12-23T19:00:00+08:00'),
        rangeDays: 30,
        stockCodes: ['2330'],
        req: createMockReq(),
        dataDir: badDir,
      })
      for (const key of [...externalKeys, 'preannouncements']) {
        expect(failedBundle.sourceStatus[key].status, `expected ${key} failed`).toBe('failed')
      }
      expect(failedBundle.sourceStatus.mops.status).toBe('failed')
    } finally {
      await fs.rm(badDir, { recursive: true, force: true })
    }
  })

  it('fast=1 merges saved daily-events snapshot and propagates failed sourceStatus without extra external fetches', async () => {
    vi.setSystemTime(new Date('2026-12-23T19:00:00+08:00'))
    await writeDailyEventsSnapshot({
      generatedAt: '2026-12-23T08:10:00.000Z',
      events: [
        {
          id: 'cbc-fx-2027-01-06',
          date: '2027-01-06',
          type: 'macro',
          source: 'cbc-fx',
          title: '央行外匯存底公布',
          stocks: [],
        },
      ],
      sourceStatus: {
        'cbc-fx': { status: 'ok', count: 1, label: '央行外匯存底' },
        'mof-calendar': { status: 'failed', count: 0, label: '財政部' },
      },
    })
    globalThis.fetch = vi.fn(async (url) => {
      expect(String(url)).toContain('api.finmindtrade.com')
      return { ok: true, status: 200, json: async () => ({ status: 200, data: [] }) }
    })

    const req = createMockReq({ codes: '2330', range: '30', fast: '1' })
    const res = createMockRes()
    await eventCalendarHandler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.events.some((e) => e.id === 'cbc-fx-2027-01-06')).toBe(true)
    expect(res.payload.sourceStatus['mof-calendar']).toMatchObject({
      status: 'failed',
      label: '財政部',
    })
  })

  it('uses official DGBAS CPI dates (11/5, 12/8, 1/8, 2/12, 3/9), marks fallback as 預估, and dedupes', () => {
    const octDec = buildDgbasMacroCalendarEvents(fixtures.dgbas, {
      today: '2026-10-01',
      rangeDays: 170,
    })
    const cpiRows = octDec
      .filter((e) => e.id.startsWith('dgbas-cpi-'))
      .map((e) => [e.date, e.title, e.estimated])
    expect(cpiRows).toEqual(
      expect.arrayContaining([
        ['2026-10-07', '2026/09 CPI / PPI 公布', false],
        ['2026-11-05', '2026/10 CPI / PPI 公布', false],
        ['2026-12-08', '2026/11 CPI / PPI 公布', false],
        ['2027-01-08', '2026/12 CPI / PPI 公布', false],
        ['2027-02-12', '2027/01 CPI / PPI 公布', false],
        ['2027-03-09', '2027/02 CPI / PPI 公布', false],
      ])
    )
    expect(cpiRows.some(([date]) => date === '2026-11-06')).toBe(false)
    expect(cpiRows.some(([date]) => date === '2026-12-07')).toBe(false)

    // Day after official 11/5 release: must NOT fabricate a guessed 11/6 record for 2026/10.
    const nov06 = buildDgbasMacroCalendarEvents(fixtures.dgbas, {
      today: '2026-11-06',
      rangeDays: 15,
    })
    expect(nov06.some((e) => e.title.includes('2026/10 CPI'))).toBe(false)

    // When official 消費者物價指數 row exists with an unpublished month (index 1 empty),
    // fallback marks title with （預估） and detail with 官方日期還沒公布.
    const missingMonthHtml =
      '<!doctype html><html><body><script>VueData = {"list":[{"name":"消費者物價指數","timedatas":[[{"date":"7","time":"16:00","notice":"(11509)"}],[],[],[],[],[],[],[],[],[],[],[]],"IsPressConference":false}],"year":115,"month":10}</script></body></html>'
    const fallback = buildDgbasMacroCalendarEvents(missingMonthHtml, {
      today: '2026-11-01',
      rangeDays: 10,
    })
    expect(fallback).toEqual([
      expect.objectContaining({
        date: '2026-11-06',
        title: '2026/10 CPI / PPI 公布（預估）',
        detail: expect.stringContaining('官方日期還沒公布'),
        estimated: true,
      }),
    ])

    // When VueData exists but the CPI column is completely missing (renamed), do NOT fabricate guesses.
    const renamedCpiHtml =
      '<!doctype html><html><body><script>VueData = {"list":[{"name":"國民所得概估統計","timedatas":[[],[],[],[],[],[],[],[],[],[],[],[]],"IsPressConference":false}],"year":115,"month":10}</script></body></html>'
    expect(
      buildDgbasMacroCalendarEvents(renamedCpiHtml, { today: '2026-11-01', rangeDays: 10 })
    ).toEqual([])

    // Deduping an estimated fallback record and the official record leaves ONE official record.
    const merged = dedupeCalendarEvents([fallback[0], octDec.find((e) => e.date === '2026-11-05')])
    expect(merged).toHaveLength(1)
    expect(merged[0]).toMatchObject({
      date: '2026-11-05',
      title: '2026/10 CPI / PPI 公布',
      estimated: false,
    })
  })

  it('falls back to CBC press list page 2 when page 1 omits FX reserve', async () => {
    vi.setSystemTime(new Date('2026-12-23T19:00:00+08:00'))
    const baseFetch = createFixtureFetch({ fixtures })
    const requestedUrls = []
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input || '')
      requestedUrls.push(url)
      if (url.includes('cbc.gov.tw/tw/lp-302-1.html')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            '<html><ul><li><span class="num">1</span><time>2026-12-23</time><a href="cp-302-999-1.html" title="115年11月金融情況">115年11月金融情況</a></li></ul></html>',
        }
      }
      return baseFetch(input)
    })

    const bundle = await collectFullCalendarEvents({
      today: new Date('2026-12-23T19:00:00+08:00'),
      rangeDays: 30,
      stockCodes: ['2330'],
      req: createMockReq(),
      dataDir: tempDir,
    })
    expect(requestedUrls.some((u) => u.includes('lp-302-1-2-20.html'))).toBe(true)
    expect(bundle.sourceStatus['cbc-fx'].status).toBe('ok')
    expect(bundle.events.some((e) => e.id === 'cbc-fx-2027-01-06')).toBe(true)
  })

  it('parses real MOF, CBC FX, CBC news, and FSC RSS fixtures directly', () => {
    expect(buildMofTradeReleaseEvents(fixtures.mof, '2026-12-23', 30)).toEqual([
      expect.objectContaining({ date: '2027-01-08', time: '16:00', source: 'mof-calendar' }),
    ])
    expect(buildCbcFxCalendarEvents(fixtures.cbcFxDetail, '2026-12-23', 30)).toEqual([
      expect.objectContaining({ date: '2027-01-06', time: '16:20', source: 'cbc-fx' }),
    ])
    expect(buildCbcAnnouncementEvents(fixtures.cbcList, '2026-12-23').length).toBeGreaterThan(0)
    expect(buildFscAnnouncementEvents(fixtures.fsc, '2026-12-23').length).toBeGreaterThan(0)
  })

  it('preserves previous daily-events/latest.json byte-for-byte when all external sources fail', async () => {
    vi.setSystemTime(new Date('2026-12-23T19:00:00+08:00'))
    const snapshotPath = path.join(tempDir, 'daily-events', 'latest.json')
    await fs.mkdir(path.dirname(snapshotPath), { recursive: true })
    const previousJson = JSON.stringify({
      generatedAt: '2026-12-22T08:10:00.000Z',
      stockCodes: ['2330'],
      events: [{ id: 'last-good-event', date: '2026-12-24', title: 'last good' }],
    })
    await fs.writeFile(snapshotPath, previousJson, 'utf8')

    const badDir = await fs.mkdtemp(path.join(os.tmpdir(), 'evcal-cron-bad-'))
    try {
      await seedPreannouncementArchive(badDir, '2026-12-23', 'tpex', 'decap', '{not-json')
      globalThis.fetch = createFixtureFetch({
        modeBySource: {
          'dgbas-calendar': 'failed',
          'cbc-board': 'failed',
          'cbc-fx': 'failed',
          'cbc-news': 'failed',
          'fsc-rss': 'failed',
          'mof-calendar': 'failed',
          'twse-ex-rights': 'failed',
          'finmind-dividend': 'failed',
          'finmind-capital-reduction': 'failed',
          'finmind-news': 'failed',
          mops: 'failed',
        },
        fixtures,
      })

      const result = await runDailyEventsJob({
        today: new Date('2026-12-23T19:00:00+08:00'),
        stockCodes: ['2330'],
        dataDir: badDir,
      })

      expect(result.status).toBe(500)
      expect(result.body.ok).toBe(false)
      expect(await fs.readFile(snapshotPath, 'utf8')).toBe(previousJson)
    } finally {
      await fs.rm(badDir, { recursive: true, force: true })
    }
  })

  it('reports total outage (HTTP 500) and allows retry even when local preannouncements archive is healthy', async () => {
    vi.setSystemTime(new Date('2026-12-23T16:10:00+08:00'))
    const snapshotPath = path.join(tempDir, 'daily-events', 'latest.json')
    await fs.mkdir(path.dirname(snapshotPath), { recursive: true })
    const previousJson = JSON.stringify({
      generatedAt: '2026-12-22T08:10:00.000Z',
      stockCodes: ['2330'],
      events: [{ id: 'last-good-cpi', date: '2027-01-08', title: '2026/12 CPI / PPI 公布' }],
    })
    await fs.writeFile(snapshotPath, previousJson, 'utf8')

    globalThis.fetch = createFixtureFetch({
      modeBySource: {
        'dgbas-calendar': 'failed',
        'cbc-board': 'failed',
        'cbc-fx': 'failed',
        'cbc-news': 'failed',
        'fsc-rss': 'failed',
        'mof-calendar': 'failed',
        'twse-ex-rights': 'failed',
        'finmind-dividend': 'failed',
        'finmind-capital-reduction': 'failed',
        'finmind-news': 'failed',
      },
      fixtures,
    })

    const failedRun = await runDailyEventsJob({
      today: new Date('2026-12-23T16:10:00+08:00'),
      stockCodes: ['2330'],
      dataDir: tempDir,
    })
    expect(failedRun.status).toBe(500)
    expect(failedRun.body.ok).toBe(false)
    expect(failedRun.body.sourceStatus.mops.status).toBe('not_checked')
    expect(await fs.readFile(snapshotPath, 'utf8')).toBe(previousJson)

    vi.setSystemTime(new Date('2026-12-23T16:40:00+08:00'))
    globalThis.fetch = createFixtureFetch({ fixtures })
    const recoveredRun = await runDailyEventsJob({
      today: new Date('2026-12-23T16:40:00+08:00'),
      stockCodes: ['2330'],
      dataDir: tempDir,
    })
    expect(recoveredRun.status).toBe(200)
    expect(recoveredRun.body.ok).toBe(true)
    expect(await fs.readFile(snapshotPath, 'utf8')).not.toBe(previousJson)
  })

  it('sums earnings + statutory surplus dividends accurately, handles rights issues, and remaps TWSE fields', () => {
    const baseRow = {
      stock_id: '2412',
      AnnouncementDate: '2026-12-20',
      CashExDividendTradingDate: '2027-01-08',
      StockExDividendTradingDate: '',
      CashEarningsDistribution: 0,
      CashStatutorySurplus: 0,
      StockEarningsDistribution: 0,
      StockStatutorySurplus: 0,
      year: '115年',
    }
    const build = (over) =>
      buildFinMindDividendEventsFromRows([{ ...baseRow, ...over }], {
        today: '2026-12-23',
        rangeDays: 30,
      })

    expect(
      build({ CashEarningsDistribution: 0.1067, CashStatutorySurplus: 3.3933 })[0].detail
    ).toContain('預計配息 3.5 元 / 股')
    expect(build({ CashStatutorySurplus: 1 })[0].detail).toContain('預計配息 1 元 / 股')
    expect(build({ CashEarningsDistribution: 0.072 })[0].detail).toContain('預計配息 0.072 元 / 股')
    expect(build({ CashEarningsDistribution: 4 })[0].detail).toContain('預計配息 4 元 / 股')

    const stockAndCash = build({
      CashEarningsDistribution: 2,
      StockEarningsDistribution: 0.6,
      StockStatutorySurplus: 0.4,
      StockExDividendTradingDate: '2027-01-08',
    })
    expect(stockAndCash).toHaveLength(1)
    expect(stockAndCash[0].title).toContain('除權息')
    expect(stockAndCash[0].detail).toContain('預計配股 1 元（每千股配 100 股）')

    const reordered = {
      stat: 'OK',
      fields: [
        '名稱',
        '現金股利',
        '現金增資認購價',
        '除權除息日期',
        '現金增資配股率',
        '無償配股率',
        '股票代號',
        '除權息',
      ],
      data: [['測試增資', '0.00', '', '116年01月08日', '0.11052', '0.00', '4919', '權']],
    }
    const rights = buildTwseExRightsEventsFromResponse(reordered, {
      today: '2026-12-23',
      rangeDays: 30,
      stockCodes: ['4919'],
    })
    expect(rights).toHaveLength(1)
    expect(rights[0].detail).toContain('現金增資：每千股可認 110.52 股，認購價尚未公告')
    expect(rights[0].detail).not.toContain('0.00')
    expect(rights[0].detail).not.toContain('填息')
    expect(rights[0].cashDividend).toBeNull()
  })

  it('requires explicit date for conference events, parses 1/14 and 2027年1月14日, and keeps legacy news id', async () => {
    const req = createMockReq()
    const runNews = async (date, title, link = 'https://example.com/news') => {
      globalThis.fetch = vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => '',
        json: async () => ({
          status: 200,
          data: [{ date: `${date} 09:00:00`, title, description: '', link }],
        }),
      }))
      return fetchFinMindNewsEvents(new Date(`${date}T18:00:00+08:00`), 60, ['2330'], req)
    }

    expect(await runNews('2027-01-12', '台積電法說會倒數 外資看法一次看')).toEqual([])
    expect(await runNews('2027-01-15', '台積電法說會後 外資連夜調高目標價')).toEqual([])
    expect((await runNews('2027-01-11', '台積電1/14法說會 市場聚焦三大重點'))[0].date).toBe(
      '2027-01-14'
    )
    expect((await runNews('2027-01-11', '台積電2027年1月14日召開法說會'))[0].date).toBe(
      '2027-01-14'
    )

    const legacyNews = await runNews('2027-01-11', '台積電宣布重大投資案', 'javascript:alert(1)')
    expect(legacyNews[0].id).toContain('2330 台積電宣布重大投資案'.slice(0, 24))
    expect(legacyNews[0].link).toBe('')

    const mopsReq = {
      headers: { host: '127.0.0.1:3002' },
      internalFetch: async () => ({
        ok: true,
        json: async () => ({
          announcements: [
            {
              code: '2330',
              name: '台積電',
              type: 'conference',
              title: '公告本公司受邀參加法人說明會',
              link: '',
            },
          ],
        }),
      }),
    }
    expect(
      await fetchMopsDerivedEvents(new Date('2027-01-08T18:00:00+08:00'), 30, ['2330'], mopsReq)
    ).toEqual([])
  })

  it('reports partial FinMind failures, missing/stale daily snapshots, excludes ETFs from monthly revenue, and flags 2028', async () => {
    vi.setSystemTime(new Date('2026-12-23T20:00:00+08:00'))
    const rev = generateRevenueAnnouncementEvents('2026-12-23', 30, [
      '2330',
      '0050',
      '00907',
      '070123',
    ])
    expect(rev[0].stocks).toEqual(['2330'])
    expect(rev[0].detail).not.toContain('0050')

    globalThis.fetch = vi.fn(async (url) => {
      const parsed = new URL(String(url))
      if (parsed.searchParams.get('dataset') === 'TaiwanStockDividend') {
        if (parsed.searchParams.get('data_id') === '2317') {
          return { ok: false, status: 500, text: async () => 'err', json: async () => ({}) }
        }
        return {
          ok: true,
          status: 200,
          text: async () => '',
          json: async () => ({
            status: 200,
            data: [
              {
                stock_id: parsed.searchParams.get('data_id'),
                CashExDividendTradingDate: '2027-01-08',
                CashEarningsDistribution: 2,
              },
            ],
          }),
        }
      }
      return {
        ok: true,
        status: 200,
        text: async () => '',
        json: async () => ({ status: 200, data: [] }),
      }
    })
    const partialBundle = await collectFullCalendarEvents({
      today: new Date('2026-12-23T20:00:00+08:00'),
      rangeDays: 30,
      stockCodes: ['2330', '2317', '2454'],
      dataDir: tempDir,
    })
    expect(partialBundle.sourceStatus['finmind-dividend']).toMatchObject({
      status: 'failed',
      failedCount: 1,
      totalCount: 3,
    })

    await writeDailyEventsSnapshot({ generatedAt: '2026-12-23T08:00:00.000Z', events: [] })
    const resLegacy = createMockRes()
    await eventCalendarHandler(createMockReq({ codes: '2330', range: '30', fast: '1' }), resLegacy)
    expect(resLegacy.payload.dailySnapshot.status).toBe('missing')

    await writeDailyEventsSnapshot({
      generatedAt: '2026-12-16T08:10:00.000Z',
      events: [
        {
          id: 'cbc-fx-2027-01-06',
          date: '2027-01-06',
          type: 'macro',
          source: 'cbc-fx',
          title: '央行外匯存底公布',
          stocks: [],
        },
      ],
      sourceStatus: { 'cbc-fx': { status: 'ok', count: 1 } },
    })
    const resStale = createMockRes()
    await eventCalendarHandler(createMockReq({ codes: '2330', range: '30', fast: '1' }), resStale)
    expect(resStale.payload.dailySnapshot).toMatchObject({
      status: 'stale',
      snapshotDate: '2026-12-16',
    })
    expect(resStale.payload.events.find((e) => e.id === 'cbc-fx-2027-01-06').sourceUpdatedAt).toBe(
      '2026-12-16T08:10:00.000Z'
    )

    vi.setSystemTime(new Date('2027-12-20T18:00:00+08:00'))
    const res2028 = createMockRes()
    await eventCalendarHandler(createMockReq({ codes: '2330', range: '30', fast: '1' }), res2028)
    expect(res2028.payload.sourceStatus['market-holidays'].uncoveredYears).toEqual([2028])

    vi.setSystemTime(new Date('2027-02-10T10:00:00+08:00'))
    await writeDailyEventsSnapshot({
      generatedAt: '2027-02-01T08:10:00.000Z',
      events: [],
      sourceStatus: { 'dgbas-calendar': { status: 'ok', count: 1 } },
    })
    const resLny = createMockRes()
    await eventCalendarHandler(createMockReq({ codes: '2330', range: '30', fast: '1' }), resLny)
    expect(resLny.payload.dailySnapshot.status).toBe('fresh')
  })

  it('C-fix-14 item 5: merges uncheckedDividendCodes across batches, excludes warrants, and resets on a new cycle', async () => {
    vi.setSystemTime(new Date('2026-12-24T19:00:00+08:00'))
    globalThis.fetch = createFixtureFetch({ modeBySource: {}, fixtures })
    await writeDailyEventsSnapshot({
      generatedAt: '2026-12-24T08:10:00.000Z',
      stockCodes: ['2330', '2317', '2454', '2308', '2881'],
      events: [],
      sourceStatus: { 'dgbas-calendar': { status: 'ok', count: 1 } },
    })

    const statusMod = await import('../../src/lib/eventCalendarSourceStatus.js')
    statusMod.beginEventCalendarSourceStatusCycle()

    const batch1 = createMockRes()
    await eventCalendarHandler(
      createMockReq({ codes: '2330,2317,2454,0050', range: '30', fast: '1' }),
      batch1
    )
    const batch2 = createMockRes()
    await eventCalendarHandler(
      createMockReq({ codes: '2308,2881,9901,031234', range: '30', fast: '1' }),
      batch2
    )
    expect(batch1.payload.uncheckedDividendCodes).toEqual(['0050'])
    expect(batch2.payload.uncheckedDividendCodes).toEqual(['9901'])

    statusMod.recordEventCalendarSourceStatus(batch1.payload)
    statusMod.recordEventCalendarSourceStatus(batch2.payload)
    expect(statusMod.readEventCalendarSourceStatus().uncheckedDividendCodes).toEqual([
      '0050',
      '9901',
    ])
    expect(
      statusMod
        .buildEventCalendarNotices(statusMod.readEventCalendarSourceStatus())
        .some((item) => item.text === '有 2 檔還沒查除權息（含 ETF）。')
    ).toBe(true)

    // Re-running a new cycle resets before merging, so count stays 2 (never 4).
    statusMod.beginEventCalendarSourceStatusCycle()
    statusMod.recordEventCalendarSourceStatus(batch1.payload)
    statusMod.recordEventCalendarSourceStatus(batch2.payload)
    expect(statusMod.readEventCalendarSourceStatus().uncheckedDividendCodes).toEqual([
      '0050',
      '9901',
    ])

    // When all non-warrant holdings are covered (N === 0), no notice is shown.
    statusMod.beginEventCalendarSourceStatusCycle()
    const fullBatch = createMockRes()
    await eventCalendarHandler(
      createMockReq({ codes: '2330,2317,031234', range: '30', fast: '1' }),
      fullBatch
    )
    expect(fullBatch.payload.uncheckedDividendCodes).toEqual([])
    statusMod.recordEventCalendarSourceStatus(fullBatch.payload)
    expect(
      statusMod
        .buildEventCalendarNotices(statusMod.readEventCalendarSourceStatus())
        .some((item) => item.text.includes('還沒查除權息'))
    ).toBe(false)
  })

  it('preserves failedCount/totalCount from collectFullCalendarEvents through notice copy and cron outcome for all 3 FinMind sources', async () => {
    vi.setSystemTime(new Date('2026-12-23T20:00:00+08:00'))
    globalThis.fetch = vi.fn(async (url) => {
      const parsed = new URL(String(url))
      const dataset = parsed.searchParams.get('dataset')
      const code = parsed.searchParams.get('data_id')
      if (
        dataset === 'TaiwanStockDividend' ||
        dataset === 'TaiwanStockCapitalReductionReferencePrice' ||
        dataset === 'TaiwanStockNews'
      ) {
        if (code === '2317') {
          return { ok: false, status: 500, text: async () => 'err', json: async () => ({}) }
        }
        if (dataset === 'TaiwanStockDividend') {
          return {
            ok: true,
            status: 200,
            text: async () => '',
            json: async () => ({
              status: 200,
              data: [
                {
                  stock_id: code,
                  CashExDividendTradingDate: '2027-01-08',
                  CashEarningsDistribution: 2,
                },
              ],
            }),
          }
        }
        if (dataset === 'TaiwanStockCapitalReductionReferencePrice') {
          return {
            ok: true,
            status: 200,
            text: async () => '',
            json: async () => ({
              status: 200,
              data: [
                {
                  date: '2027-01-12',
                  stock_id: code,
                  ReasonforCapitalReduction: '現金減資',
                  PostReductionReferencePrice: 120.5,
                },
              ],
            }),
          }
        }
        return {
          ok: true,
          status: 200,
          text: async () => '',
          json: async () => ({
            status: 200,
            data: [
              {
                date: '2026-12-23',
                title: '台積電1/14法說會登場',
                link: `https://example.com/conf-${code}`,
              },
            ],
          }),
        }
      }
      return {
        ok: false,
        status: 503,
        text: async () => '',
        json: async () => ({}),
      }
    })

    const bundle = await collectFullCalendarEvents({
      today: new Date('2026-12-23T20:00:00+08:00'),
      rangeDays: 30,
      stockCodes: ['2330', '2317', '2454'],
      dataDir: tempDir,
    })

    for (const key of ['finmind-dividend', 'finmind-capital-reduction', 'finmind-news']) {
      expect(bundle.sourceStatus[key]).toMatchObject({
        status: 'failed',
        failedCount: 1,
        totalCount: 3,
      })
      expect(bundle.sourceStatus[key].count).toBeGreaterThan(0)
    }

    const notice = formatFailedEventSourcesNotice(bundle.sourceStatus)
    expect(notice).toContain('FinMind 除權息（3 檔有 1 檔沒抓到）')
    expect(notice).toContain('FinMind 減資（3 檔有 1 檔沒抓到）')
    expect(notice).toContain('FinMind 新聞（3 檔有 1 檔沒抓到）')

    // C-fix-9 Item 5: when every official source fails (non-FinMind URLs return 503 here),
    // partial FinMind data must NOT mark the daily-events run as healthy.
    const partialOutcome = resolveDailyEventsCronOutcome({
      eventCount: bundle.events.length,
      finmindAttempted: 3,
      finmindFailed: 1,
      sourceStatus: bundle.sourceStatus,
    })
    expect(partialOutcome.produced).toBe(false)
    expect(partialOutcome.error).toBeInstanceOf(Error)

    for (const key of ['finmind-dividend', 'finmind-capital-reduction', 'finmind-news']) {
      const singleSourceStatus = Object.fromEntries(
        Object.entries(bundle.sourceStatus).map(([entryKey, entry]) => [
          entryKey,
          entryKey === key ? entry : { ...entry, status: 'failed', count: 0 },
        ])
      )
      const outageOutcome = resolveDailyEventsCronOutcome({
        eventCount: 1,
        finmindAttempted: 3,
        finmindFailed: 1,
        sourceStatus: singleSourceStatus,
      })
      expect(outageOutcome.produced).toBe(false)
      expect(outageOutcome.error).toBeInstanceOf(Error)

      const withHealthyOfficial = {
        ...singleSourceStatus,
        'twse-ex-rights': { status: 'empty', count: 0 },
      }
      expect(
        resolveDailyEventsCronOutcome({
          eventCount: 1,
          finmindAttempted: 3,
          finmindFailed: 1,
          sourceStatus: withHealthyOfficial,
        })
      ).toEqual({ produced: true, error: null })
    }
  })

  it('dedupes 4 same-day conference headlines for one stock in handler output', async () => {
    vi.setSystemTime(new Date('2027-01-11T20:00:00+08:00'))
    const four = [
      '台積電1月14日法說會 市場聚焦三大重點',
      '台積電法說會1月14日登場 法人估毛利率',
      '外資：台積電1月14日法說會有三大看點',
      '台積電1月14日法說會前 供應鏈先卡位',
    ].map((title) => ({
      date: '2027-01-11 09:00:00',
      title,
      link: 'https://example.com/x',
      description: '',
    }))
    globalThis.fetch = vi.fn(async (url) => {
      const str = String(url)
      if (str.includes('TaiwanStockNews')) {
        return {
          ok: true,
          status: 200,
          text: async () => '',
          json: async () => ({ status: 200, data: four }),
        }
      }
      return { ok: true, status: 200, text: async () => '', json: async () => ({ data: [] }) }
    })

    const res = createMockRes()
    await eventCalendarHandler(createMockReq({ codes: '2330', range: '60', fast: '1' }), res)
    const confs = res.payload.events.filter((e) => e.title === '台積電(2330) 法說會')
    expect(confs).toHaveLength(1)
    expect(confs[0].date).toBe('2027-01-14')
  })

  it('converts TWSE 無償配股率 into TWD per share so card and expanded summary match FinMind', () => {
    const fields = [
      '除權除息日期',
      '股票代號',
      '名稱',
      '除權息',
      '無償配股率',
      '現金增資配股率',
      '現金增資認購價',
      '現金股利',
    ]
    const payload = {
      stat: 'OK',
      fields,
      data: [
        ['116年07月15日', '2330', '台積電', '權息', '0.10000000', '0', '', '2.00000000'],
        ['116年07月16日', '2454', '聯發科', '權', '0.05000000', '0', '', ''],
      ],
    }
    const events = buildTwseExRightsEventsFromResponse(payload, {
      today: '2027-07-05',
      rangeDays: 60,
      stockCodes: ['2330', '2454'],
    })
    const tsmc = events.find((e) => e.stocks.includes('2330'))
    const mtk = events.find((e) => e.stocks.includes('2454'))
    expect(tsmc.stockDividend).toBe(1)
    expect(tsmc.detail).toContain('預計配股 1 元（每千股配 100 股）')
    expect(formatDividendSummary(tsmc)).toContain('預計配股 1 元（每千股配 100 股）')
    expect(mtk.stockDividend).toBe(0.5)
    expect(mtk.detail).toContain('預計配股 0.5 元（每千股配 50 股）')
    expect(mtk.detail).not.toContain('現金股利待公告')
  })

  it('remaps TWSE columns only once in collectFullCalendarEvents and fails DGBAS when date column is renamed', async () => {
    const rawTwse = JSON.parse(fixtures.twt48u)
    const insertCol = (at, name, val) => ({
      ...rawTwse,
      fields: [...rawTwse.fields.slice(0, at), name, ...rawTwse.fields.slice(at)],
      data: rawTwse.data.map((row) => [...row.slice(0, at), val, ...row.slice(at)]),
    })
    const variants = [
      insertCol(0, '序號', '1'),
      insertCol(2, '市場別', '上市'),
      {
        ...rawTwse,
        fields: rawTwse.fields.map((f, i) =>
          i === 4 ? rawTwse.fields[5] : i === 5 ? rawTwse.fields[4] : f
        ),
        data: rawTwse.data.map((row) =>
          row.map((cell, i) => (i === 4 ? row[5] : i === 5 ? row[4] : cell))
        ),
      },
    ]

    for (const twsePayload of variants) {
      globalThis.fetch = vi.fn(async (url) => {
        const str = String(url)
        if (str.includes('twse.com.tw/exchangeReport/TWT48U')) {
          return { ok: true, status: 200, json: async () => twsePayload }
        }
        if (str.includes('stat.gov.tw/News_NoticeCalendar')) {
          return {
            ok: true,
            status: 200,
            text: async () => fixtures.dgbas.replaceAll('"date":', '"releaseDate":'),
          }
        }
        return { ok: true, status: 200, text: async () => '', json: async () => ({ data: [] }) }
      })

      const bundle = await collectFullCalendarEvents({
        today: new Date('2026-12-23T16:10:00+08:00'),
        rangeDays: 30,
        stockCodes: ['00907'],
        req: null,
        dataDir: tempDir,
      })
      expect(bundle.sourceStatus['twse-ex-rights'].status).toBe('ok')
      const twseEvent = bundle.events.find((e) => e.source === 'twse-ex-rights')
      expect(twseEvent).toMatchObject({
        title: '永豐優息存股(00907) 除息',
      })
      expect(twseEvent.cashDividend).toBeCloseTo(0.268, 3)

      // DGBAS renamed date column -> failed and NO estimated CPI dates fabricated
      expect(bundle.sourceStatus['dgbas-calendar'].status).toBe('failed')
      expect(bundle.events.filter((e) => String(e.id || '').startsWith('dgbas-cpi-'))).toEqual([])
      // No req -> mops explicitly not_checked
      expect(bundle.sourceStatus.mops.status).toBe('not_checked')
    }
  })

  it('keeps MOPS day/failure telemetry in full mode (with req) while cron/no-req stays not_checked', async () => {
    globalThis.fetch = createFixtureFetch({ modeBySource: { mops: 'failed' }, fixtures })
    const withReq = await collectFullCalendarEvents({
      today: new Date('2026-12-23T19:00:00+08:00'),
      rangeDays: 10,
      stockCodes: ['2330'],
      req: createMockReq(),
      dataDir: tempDir,
    })
    expect(withReq.sourceStatus.mops.days).toBeGreaterThan(0)
    expect(withReq.sourceStatus.mops.failedDays).toBe(withReq.sourceStatus.mops.days)
    expect(withReq.sourceStatus.mops.status).toBe('failed')

    const withoutReq = await collectFullCalendarEvents({
      today: new Date('2026-12-23T19:00:00+08:00'),
      rangeDays: 10,
      stockCodes: ['2330'],
      req: null,
      dataDir: tempDir,
    })
    expect(withoutReq.sourceStatus.mops.status).toBe('not_checked')
  })

  it('uses #/web/ MOPS links (t100sb02_1 for conferences), tightens slash dates, and trims cash dividend decimals to match expanded summary', async () => {
    globalThis.fetch = createFixtureFetch({ fixtures })
    const resNoReq = await collectFullCalendarEvents({
      today: new Date('2026-12-23T19:00:00+08:00'),
      rangeDays: 30,
      stockCodes: ['2330'],
      req: null,
      dataDir: tempDir,
    })
    expect(resNoReq.sourceStatus.mops.link).toBe('https://mops.twse.com.tw/mops/#/web/t100sb02_1')
    const rev = resNoReq.events.find((e) => e.id === 'rev-2027-01-11')
    expect(rev?.link).toBe('https://mops.twse.com.tw/mops/#/web/t21sc04_ifrs')
    const earnings = resNoReq.events.find((e) => String(e.id || '').startsWith('earnings-'))
    if (earnings) {
      expect(earnings.link).toBe('https://mops.twse.com.tw/mops/#/web/t163sb01')
    }

    const divRows = buildTwseExRightsEventsFromResponse(
      {
        stat: 'OK',
        fields: [
          '除權除息日期',
          '股票代號',
          '名稱',
          '除權息',
          '無償配股率',
          '現金增資配股率',
          '現金增資認購價',
          '現金股利',
        ],
        data: [['116年01月08日', '2330', '台積電', '息', '0', '0', '', '1.9866']],
      },
      { today: '2026-12-23', rangeDays: 30, stockCodes: ['2330'] }
    )
    expect(divRows[0].detail).toContain('現金股利 1.9866 元')
    expect(formatDividendSummary(divRows[0])).toContain('預計配息 1.9866 元 / 股')

    const req = createMockReq()
    const runNews = async (title) => {
      globalThis.fetch = vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => '',
        json: async () => ({
          status: 200,
          data: [
            { date: '2027-01-11 09:00:00', title, description: '', link: 'https://example.com/n' },
          ],
        }),
      }))
      return fetchFinMindNewsEvents(new Date('2027-01-11T18:00:00+08:00'), 60, ['2330'], req)
    }
    expect(await runNews('台積電3/5奈米產能滿載，法說會前市場關注')).toEqual([])
    expect(await runNews('台積電傳將於3/5公告新廠進度，外界預期法說會釋利多')).toEqual([])
    expect((await runNews('台積電1/14法說會登場'))[0]?.date).toBe('2027-01-14')
    // Fix Round 7 Rule 3: change-word headlines ("改到") never add a new meeting.
    expect(await runNews('台積電法說會改到1/21')).toEqual([])
    expect((await runNews('台積電法說會1/14登場'))[0]?.date).toBe('2027-01-14')
  })

  it('extracts meeting dates accurately across conference, shareholder, MOPS, and flags missing DGBAS GDP tables', async () => {
    const req = createMockReq()
    const runNewsAt = async (todayIso, title) => {
      globalThis.fetch = vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => '',
        json: async () => ({
          status: 200,
          data: [
            {
              date: `${todayIso} 09:00:00`,
              title,
              description: '',
              link: 'https://example.com/n',
            },
          ],
        }),
      }))
      return fetchFinMindNewsEvents(new Date(`${todayIso}T18:00:00+08:00`), 60, ['2330'], req)
    }

    // Conferences that MUST resolve to 2027-01-14
    const validConferences = [
      '台積電1/14法說會登場',
      '台積電1/14(四)法說會 三大看點',
      '台積電1/14（四）召開法說會',
      '台積電法說會（1/14）聚焦三大重點',
      '台積電1/14 14:00法說會',
      '台積電1/14公布去年第4季財報並召開法說會',
      '台積電法說會時程出爐，1/14登場',
      '台積電 1 月 14 日 法說會',
      '聯發科1/28、台積電1/14法說會',
    ]
    for (const title of validConferences) {
      const events = await runNewsAt('2027-01-04', title)
      expect(events, `expected conference event for: ${title}`).toHaveLength(1)
      expect(events[0].date, `expected 2027-01-14 for: ${title}`).toBe('2027-01-14')
      expect(events[0].catalystType).toBe('conference')
    }

    // Conferences that MUST produce NO conference event
    const invalidConferences = [
      '台積電3/5奈米產能滿載，法說會前市場關注',
      '台積電1/10公布12月營收，法說會前市場關注',
      '台積電1月10日公布12月營收，法說會前市場關注',
      '台積電1/10召開記者會，法說會前市場關注',
      '台積電1/14、聯發科1/28法說會',
    ]
    for (const title of invalidConferences) {
      const events = await runNewsAt('2027-01-04', title)
      expect(
        events.filter((e) => e.catalystType === 'conference'),
        `expected NO conference event for: ${title}`
      ).toEqual([])
    }

    // Shareholder meetings that MUST resolve to 2027-06-04
    const validShareholder = [
      '台積電股東會（6/4）改選董事',
      '台積電6/4(五)股東會 配息案受矚目',
      '台積電股東會改選董事，6/4登場',
    ]
    for (const title of validShareholder) {
      const events = await runNewsAt('2027-04-20', title)
      const agm = events.filter((e) => e.eventType === 'shareholding-meeting')
      expect(agm, `expected shareholder meeting for: ${title}`).toHaveLength(1)
      expect(agm[0].date, `expected 2027-06-04 for: ${title}`).toBe('2027-06-04')
    }

    // Shareholder headlines that MUST produce NO shareholding-meeting event
    const invalidShareholder = [
      '台積電股東會通過配息案，除息日6/17',
      '台積電股東會前瞻：外資估配息',
    ]
    for (const title of invalidShareholder) {
      const events = await runNewsAt('2027-04-20', title)
      expect(
        events.filter((e) => e.eventType === 'shareholding-meeting'),
        `expected NO shareholder meeting for: ${title}`
      ).toEqual([])
    }

    // Souvenir deadline headline is informational ONLY, never a shareholder meeting
    const souvenir = await runNewsAt('2027-04-20', '台積電股東會紀念品出爐！6/3前要領取')
    expect(souvenir.filter((e) => e.eventType === 'shareholding-meeting')).toEqual([])
    expect(souvenir.some((e) => e.eventType === 'informational')).toBe(true)

    // MOPS shareholder announcement requires an explicit date in the title
    const makeMopsReq = (title) => ({
      headers: { host: '127.0.0.1:3002' },
      internalFetch: async () => ({
        ok: true,
        json: async () => ({
          announcements: [{ code: '2330', name: '台積電', type: 'shareholder', title, link: '' }],
        }),
      }),
    })
    expect(
      await fetchMopsDerivedEvents(
        new Date('2027-04-20T18:00:00+08:00'),
        60,
        ['2330'],
        makeMopsReq('公告本公司召開股東常會相關事宜')
      )
    ).toEqual([])
    const datedMops = await fetchMopsDerivedEvents(
      new Date('2027-04-20T18:00:00+08:00'),
      60,
      ['2330'],
      makeMopsReq('公告本公司將於116年6月4日召開股東常會')
    )
    expect(
      datedMops.some((e) => e.eventType === 'shareholding-meeting' && e.date === '2027-06-04')
    ).toBe(true)

    // DGBAS missing either GDP table -> status: 'failed' while keeping CPI events
    for (const tableName of ['國民所得概估統計', '國內生產毛額、國民所得、經濟成長率及平減指數']) {
      const brokenHtml = fixtures.dgbas.replace(tableName, `${tableName}已改名`)
      globalThis.fetch = vi.fn(async (url) => {
        if (String(url).includes('stat.gov.tw/News_NoticeCalendar')) {
          return { ok: true, status: 200, text: async () => brokenHtml }
        }
        return { ok: true, status: 200, text: async () => '', json: async () => ({ data: [] }) }
      })
      const bundle = await collectFullCalendarEvents({
        today: new Date('2026-12-23T19:00:00+08:00'),
        rangeDays: 45,
        stockCodes: ['2330'],
        req: null,
        dataDir: tempDir,
      })
      expect(bundle.sourceStatus['dgbas-calendar'].status, `missing ${tableName}`).toBe('failed')
      expect(bundle.events.some((e) => e.id === 'dgbas-cpi-2027-01-08')).toBe(true)
    }
  })

  it('derives conference, shareholder, dual-meeting, and souvenir fallback events accurately via fetchFinMindNewsEvents (6 cases)', async () => {
    const req = createMockReq()
    const runOne = async (todayIso, title, description = '') => {
      globalThis.fetch = vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => '',
        json: async () => ({
          status: 200,
          data: [
            {
              date: `${todayIso} 09:00:00`,
              title,
              description,
              link: 'https://example.com/n',
            },
          ],
        }),
      }))
      return fetchFinMindNewsEvents(new Date(`${todayIso}T18:00:00+08:00`), 90, ['2330'], req)
    }

    // 1. Conference only
    const confOnly = await runOne('2027-01-04', '台積電1/14法說會登場 - 經濟日報')
    expect(confOnly).toHaveLength(1)
    expect(confOnly[0]).toMatchObject({ date: '2027-01-14', catalystType: 'conference' })

    // 2. Shareholder meeting only
    const agmOnly = await runOne('2027-04-20', '台積電股東會6/4登場 改選董事 - 工商時報')
    expect(agmOnly).toHaveLength(1)
    expect(agmOnly[0]).toMatchObject({ date: '2027-06-04', eventType: 'shareholding-meeting' })

    // 3. Both meetings in one headline emit 2 separate events with distinct dates
    const both = await runOne('2027-04-10', '台積電4/15法說會、台積電6/4股東會')
    expect(both).toHaveLength(2)
    expect(both.find((e) => e.catalystType === 'conference')?.date).toBe('2027-04-15')
    expect(both.find((e) => e.eventType === 'shareholding-meeting')?.date).toBe('2027-06-04')

    // 4. Another company's meeting emits nothing
    expect(await runOne('2027-01-04', '輝達2/24法說會 台積電先進封裝受矚')).toEqual([])

    // 5. Ex-dividend date emits no shareholder meeting event
    expect(await runOne('2027-04-20', '台積電股東會通過配息 除息日2027/6/17')).toEqual([])

    // 6. Souvenir headline without meeting date emits informational event only
    const souvenir = await runOne('2027-04-20', '台積電股東會紀念品出爐！6/3前領取')
    expect(souvenir).toHaveLength(1)
    expect(souvenir[0].eventType).toBe('informational')
  })

  it('handles 2027/01 Lunar New Year revenue extension, insurance deadlines, and aggregate-only mode', async () => {
    // 2027-01-12: only one event (2/15), insurance latest 2/19 before · 關注：, no 2027-02-11
    const jan12Rev = generateRevenueAnnouncementEvents('2027-01-12', 45, ['2330', '2882'])
    expect(jan12Rev).toHaveLength(1)
    expect(jan12Rev[0]).toMatchObject({
      id: 'rev-2027-02-15',
      date: '2027-02-15',
      eventDate: '2027-02-15',
      title: '2/15 公布截止｜2027/01 月營收（春節展延）',
    })
    expect(jan12Rev[0].detail).toContain('原定 2/10，因春節延到 2/15（金管會公告）')
    expect(jan12Rev[0].detail).toContain('保險業和有保險子公司的公司最晚 2/19')
    expect(jan12Rev[0].detail).not.toContain('如遇春節專案展延以主管機關公告為準')
    expect(jan12Rev[0].detail.indexOf('保險業和有保險子公司的公司最晚 2/19')).toBeLessThan(
      jan12Rev[0].detail.indexOf(' · 關注：')
    )

    // Handler fast=1 responses on 2027-01-12 (both range=45 and range=30) must never contain 2027-02-11
    vi.setSystemTime(new Date('2027-01-12T10:00:00+08:00'))
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ status: 200, data: [] }),
    }))
    const req45 = createMockReq({ codes: '2330,2882', range: '45', fast: '1' })
    const res45 = createMockRes()
    await eventCalendarHandler(req45, res45)
    expect(res45.statusCode).toBe(200)
    const revEvents45 = res45.payload.events.filter((e) => e.type === 'revenue')
    expect(revEvents45).toHaveLength(1)
    expect(revEvents45[0].date).toBe('2027-02-15')
    expect(revEvents45[0].detail).toContain('最晚 2/19')
    expect(JSON.stringify(res45.payload)).not.toContain('2027-02-11')

    const req30 = createMockReq({ codes: '2330,2882', range: '30', fast: '1' })
    const res30 = createMockRes()
    await eventCalendarHandler(req30, res30)
    expect(res30.statusCode).toBe(200)
    expect(JSON.stringify(res30.payload)).not.toContain('2027-02-11')

    // 2026-12-28: 1/11 deadline, insurance latest 1/15 before · 關注：
    const dec28Rev = generateRevenueAnnouncementEvents('2026-12-28', 30, ['2330', '2882'])
    expect(dec28Rev).toHaveLength(1)
    expect(dec28Rev[0]).toMatchObject({
      date: '2027-01-11',
      title: '1/11 公布截止｜2026/12 月營收（遇假日順延）',
    })
    expect(dec28Rev[0].detail).toContain('保險業和有保險子公司的公司最晚 1/15')
    expect(dec28Rev[0].detail.indexOf('保險業和有保險子公司的公司最晚 1/15')).toBeLessThan(
      dec28Rev[0].detail.indexOf(' · 關注：')
    )

    // Normal rolled month 2027-04: 4/10 Sat -> 4/12 Mon, insurance 4/15 Thu
    const aprRev = generateRevenueAnnouncementEvents('2027-04-01', 30, ['2330'])
    expect(aprRev).toHaveLength(1)
    expect(aprRev[0]).toMatchObject({
      date: '2027-04-12',
      title: '4/12 公布截止｜2027/03 月營收（遇假日順延）',
    })
    expect(aprRev[0].detail).toContain('保險業和有保險子公司的公司最晚 4/15')
    expect(aprRev[0].detail).not.toContain('如遇春節專案展延')
    expect(aprRev[0].detail.indexOf('保險業和有保險子公司的公司最晚 4/15')).toBeLessThan(
      aprRev[0].detail.indexOf(' · 關注：')
    )

    // Non-rolled month 2027-03: 3/10 Wed, insurance 3/15 Mon, no "所有"
    const marRev = generateRevenueAnnouncementEvents('2027-03-01', 30, ['2330'])
    expect(marRev).toHaveLength(1)
    expect(marRev[0].date).toBe('2027-03-10')
    expect(marRev[0].detail).toContain('上市櫃公司 2027/02 月營收公布截止')
    expect(marRev[0].detail).not.toContain('所有')
    expect(marRev[0].detail).toContain('保險業和有保險子公司的公司最晚 3/15')
    expect(marRev[0].detail.indexOf('保險業和有保險子公司的公司最晚 3/15')).toBeLessThan(
      marRev[0].detail.indexOf(' · 關注：')
    )

    // Rolled insurance deadline month 2027-05: 5/10 Mon, 5/15 Sat -> 5/17 Mon
    const mayRev = generateRevenueAnnouncementEvents('2027-05-01', 30, [])
    expect(mayRev).toHaveLength(1)
    expect(mayRev[0].date).toBe('2027-05-10')
    expect(mayRev[0].detail).toContain('保險業和有保險子公司的公司最晚 5/17')

    // Unmapped February (2026/01 in Feb 2026): keep Lunar New Year caveat, insurance rolls past LNY to 2/23
    const feb2026Rev = generateRevenueAnnouncementEvents('2026-02-01', 20, [])
    expect(feb2026Rev).toHaveLength(1)
    expect(feb2026Rev[0].detail).toContain('如遇春節專案展延以主管機關公告為準')
    expect(feb2026Rev[0].detail).toContain('保險業和有保險子公司的公司最晚 2/23')

    // Aggregate-only portfolio: no stock names, codes, or counts
    const aggregateRev = generateRevenueAnnouncementEvents('2027-01-12', 45, [])
    expect(aggregateRev).toHaveLength(1)
    expect(aggregateRev[0].stocks).toEqual([])
    const aggText = `${aggregateRev[0].title} ${aggregateRev[0].detail}`
    for (const forbidden of ['台積電', '國泰金', '2330', '2882', '關注：', '檔']) {
      expect(aggText).not.toContain(forbidden)
    }

    const insiderNote = buildFixedMarketNote({
      kind: 'morning',
      dataDate: '2027-02-12',
      complianceMode: 'insider',
      holdings: [
        { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
        { code: '2882', name: '國泰金', qty: 1000, cost: 60, type: '股票' },
      ],
      closePrices: {
        2330: { close: 1000, previousClose: 990 },
        2882: { close: 70, previousClose: 69 },
      },
      events: generateRevenueAnnouncementEvents('2027-02-12', 10, []),
      eventsStatus: 'ok',
    })
    const eventsBlock = insiderNote.blocks.find((b) => b.id === 'events')
    expect(eventsBlock.items).toContain('2/15 公布截止｜2027/01 月營收（春節展延）（中影響）')
    const eventsSerialized = JSON.stringify(eventsBlock)
    for (const forbidden of ['台積電', '國泰金', '2330', '2882', '檔']) {
      expect(eventsSerialized).not.toContain(forbidden)
    }
  })

  it('handles 60-day events page window on 2027-01-12 and replaces stale server snapshot 2/11 with 2/15', async () => {
    vi.setSystemTime(new Date('2027-01-12T10:00:00+08:00'))
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ status: 200, data: [] }),
    }))

    // Empty snapshot + range=60 (real events page lookahead)
    const emptyReq = createMockReq({ codes: '2330,2882', range: '60', fast: '1' })
    const emptyRes = createMockRes()
    await eventCalendarHandler(emptyReq, emptyRes)
    expect(emptyRes.statusCode).toBe(200)
    expect(JSON.stringify(emptyRes.payload)).not.toContain('2027-02-11')
    expect(emptyRes.payload.events.filter((e) => e.type === 'revenue').map((e) => e.date)).toEqual([
      '2027-02-15',
      '2027-03-10',
    ])

    // Stale server snapshot seeded with old 2/11 event -> fast=1 response keeps only 2/15
    await writeDailyEventsSnapshot({
      generatedAt: '2027-01-11T08:10:00.000Z',
      sourceStatus: { 'twse-ex-rights': { status: 'ok', count: 0 } },
      events: [
        {
          id: 'rev-2027-02-11',
          date: '2027-02-11',
          eventDate: '2027-02-11',
          type: 'revenue',
          eventType: 'earnings',
          source: 'auto-calendar',
          title: '2/11 公布截止｜2027/01 月營收（遇假日順延）',
          detail: '原定 2/10，遇假日順延至 2/11 公布截止 · 關注：台積電(2330)',
          stocks: ['2330'],
        },
      ],
    })
    const staleReq = createMockReq({ codes: '2330,2882', range: '60', fast: '1' })
    const staleRes = createMockRes()
    await eventCalendarHandler(staleReq, staleRes)
    expect(staleRes.statusCode).toBe(200)
    expect(JSON.stringify(staleRes.payload)).not.toContain('2027-02-11')
    const jan2027Rev = staleRes.payload.events.filter(
      (e) => e.type === 'revenue' && String(e.title || '').includes('2027/01')
    )
    expect(jan2027Rev).toHaveLength(1)
    expect(jan2027Rev[0].date).toBe('2027-02-15')
    expect(jan2027Rev[0].detail).toContain('最晚 2/19')
  })
})
