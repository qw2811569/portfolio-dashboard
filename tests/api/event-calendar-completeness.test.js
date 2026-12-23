// @vitest-environment node
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import eventCalendarHandler, {
  buildDgbasMacroCalendarEvents,
  buildTwseExRightsEventsFromResponse,
  buildCbcAnnouncementEvents,
  buildCbcBoardMeetingEvents,
  buildCbcFxCalendarEvents,
  buildFscAnnouncementEvents,
  buildMofTradeReleaseEvents,
  collectFullCalendarEvents,
  dedupeCalendarEvents,
  generateRevenueAnnouncementEvents,
  parseCbcBoardScheduleLinks,
} from '../../api/event-calendar.js'
import { loadPreannouncementCalendarEvents } from '../../api/_lib/event-calendar-preannouncements.js'
import { writeDailyEventsSnapshot } from '../../api/_lib/daily-events-store.js'
import { runDailyEventsJob } from '../../api/cron/collect-daily-events.js'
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
        return { ok: true, status: 200, json: async () => ({ stat: 'OK', data: [] }) }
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
        if (code === '7631')
          return {
            ok: true,
            status: 200,
            text: async () => fixtures.fm7631,
            json: async () => JSON.parse(fixtures.fm7631),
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
                title: `${code} 法說會將於 1 月 14 日舉行`,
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
                  link: 'https://mops.twse.com.tw/mops/web/t100sb07_1',
                },
              ]
            : [],
        }),
      }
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
      fm7631: await readFixture('finmind-dividend-7631-20261223.json'),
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
    expect(titles).toContain('2027-01-29 115Q4 概估')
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
    // Conference deduplicated across MOPS + FinMind news -> prefers MOPS
    const confEvents = events.filter((e) => e.date === '2027-01-14' && e.stocks.includes('2330'))
    expect(confEvents).toHaveLength(1)
    expect(confEvents[0]).toMatchObject({ source: 'mops', title: '台積電(2330) 法說會' })
    // Every event has a link
    expect(events.every((e) => Boolean(e.link))).toBe(true)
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
        ['2027-01-29', '115Q4 概估'],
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
        ['2027-01-29', '115Q4 概估'],
        ['2027-02-12', '2027/01 CPI / PPI 公布'],
      ])
    )

    // 2027-01-08 (Fri)
    const jan08Rev = generateRevenueAnnouncementEvents('2027-01-08', 40, ['2330', '2317'])
    expect(jan08Rev.map((e) => [e.date, e.title])).toEqual([
      ['2027-01-11', '1/11 公布截止｜2026/12 月營收（遇假日順延）'],
      ['2027-02-11', '2/11 公布截止｜2027/01 月營收（遇假日順延）'],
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
        ['2027-02-26', '115Q3~115Q4 更新'],
        ['2027-03-09', '2027/02 CPI / PPI 公布'],
      ])
    )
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
      'mops',
    ]

    // OK
    globalThis.fetch = createFixtureFetch({ fixtures })
    const okBundle = await collectFullCalendarEvents({
      today: new Date('2026-12-23T19:00:00+08:00'),
      rangeDays: 30,
      stockCodes: ['7631', '2330'],
      req: createMockReq(),
      dataDir: tempDir,
    })
    expect(okBundle.sourceStatus.preannouncements.status).toBe('empty') // 2317 not in ['7631','2330']
    const okAllBundle = await collectFullCalendarEvents({
      today: new Date('2026-12-23T19:00:00+08:00'),
      rangeDays: 90,
      stockCodes: ['00907', '7631', '2330', '2317'],
      req: createMockReq(),
      dataDir: tempDir,
    })
    expect(okAllBundle.sourceStatus.preannouncements.status).toBe('ok')
    for (const key of externalKeys) {
      expect(okAllBundle.sourceStatus[key].status, `expected ${key} ok`).toBe('ok')
    }

    // EMPTY
    const emptyModes = Object.fromEntries(externalKeys.map((k) => [k, 'empty']))
    globalThis.fetch = createFixtureFetch({ modeBySource: emptyModes, fixtures })
    const emptyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'evcal-empty-'))
    try {
      const emptyBundle = await collectFullCalendarEvents({
        today: new Date('2026-12-23T19:00:00+08:00'),
        rangeDays: 30,
        stockCodes: ['2330'],
        req: createMockReq(),
        dataDir: emptyDir,
      })
      for (const key of [...externalKeys, 'preannouncements']) {
        expect(emptyBundle.sourceStatus[key].status, `expected ${key} empty`).toBe('empty')
      }
    } finally {
      await fs.rm(emptyDir, { recursive: true, force: true })
    }

    // FAILED
    const failedModes = Object.fromEntries(externalKeys.map((k) => [k, 'failed']))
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

    // When official row lacks a month (e.g. truncated calendar without 消費者物價指數 entries),
    // fallback marks title with （預估） and detail with 官方日期還沒公布.
    const missingCpiHtml =
      '<!doctype html><html><body><script>VueData = {"list":[{"name":"國民所得概估統計","timedatas":[[],[],[],[],[],[],[],[],[],[],[],[]],"IsPressConference":false}],"year":115,"month":10}</script></body></html>'
    const fallback = buildDgbasMacroCalendarEvents(missingCpiHtml, {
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
            '<html><ul><li><a href="cp-302-999-1.html" title="115年11月金融情況">115年11月金融情況</a></li></ul></html>',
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
})
