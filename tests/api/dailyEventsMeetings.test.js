// @vitest-environment node
// @ts-check
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { queryFinMindDataset } = vi.hoisted(() => ({
  queryFinMindDataset: vi.fn(),
}))

vi.mock('../../api/_lib/finmind-governor.js', () => ({
  queryFinMindDataset,
}))

vi.mock('../../src/lib/cronLastSuccess.js', () => ({
  markCronOutcome: vi.fn().mockResolvedValue(undefined),
}))

import { readDailyEventsSnapshot } from '../../api/_lib/daily-events-store.js'
import { createFinMindMaintenanceError } from '../../api/_lib/finmind-maintenance.js'
import { resolveMeetingDateForCompany } from '../../api/_lib/meeting-date.js'
import {
  MEETING_LOOKAHEAD_DAYS,
  MEETING_PARSER_VERSION,
  MEETING_RETENTION_PAST_DAYS,
  buildDatesToQueryForCode,
  evaluateMeetingMentions,
  getMeetingKind,
  mergeMeetingMentions,
  normalizeMeetingMention,
  projectMeetingsFromMentions,
  readMeetingMentions,
} from '../../api/_lib/daily-event-meetings.js'
import { runDailyEventsJob } from '../../api/cron/collect-daily-events.js'
import eventCalendarHandler, {
  extractMeetingMentionsFromNewsRows,
} from '../../api/event-calendar.js'
import { mergeCalendarEvents } from '../../src/lib/calendarEventMerge.js'
import { normalizeEventRecord } from '../../src/lib/events.js'
import { buildCanonicalEventSemanticKey } from '../../src/lib/eventSemanticKey.js'
import { groupEventCardsByWindow, selectUpcomingEventWindow } from '../../src/lib/eventWindows.js'
import { getReviewMeta } from '../../src/lib/eventsPanelHelpers.js'
import {
  formatMeetingChangeNotice,
  pickNewerMeetingChangeNotice,
} from '../../src/lib/meetingChangeNotice.js'
import { OFFICIAL_SECURITY_NAMES } from '../../src/lib/securityNames.js'

const TWT48U_PATH = path.resolve(
  process.cwd(),
  'tests/fixtures/event-calendar/twt48u-20261223.json'
)

function createMockRes() {
  return {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code
      return this
    },
    json(body) {
      this.payload = body
      return this
    },
    setHeader() {},
    end() {},
  }
}

function createMulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('E7 daily 16:10 meeting event persistence', () => {
  const originalFetch = globalThis.fetch
  let tempDir = ''
  let savedLocalOnly
  let savedDataDir
  let savedCronLockDir
  let twt48uBody = ''

  beforeEach(async () => {
    vi.clearAllMocks()
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pd69-meetings-'))
    twt48uBody = await fs.readFile(TWT48U_PATH, 'utf8')
    savedLocalOnly = process.env.PD_STORAGE_LOCAL_ONLY
    savedDataDir = process.env.STORAGE_LOCAL_DATA_DIR
    savedCronLockDir = process.env.CRON_LOCK_DIR
    process.env.PD_STORAGE_LOCAL_ONLY = '1'
    process.env.STORAGE_LOCAL_DATA_DIR = tempDir
    process.env.CRON_LOCK_DIR = path.join(tempDir, 'locks')
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input || '')
      if (url.includes('TWT48U')) {
        return {
          ok: true,
          status: 200,
          text: async () => twt48uBody,
          json: async () => JSON.parse(twt48uBody),
        }
      }
      return { ok: false, status: 503, text: async () => '', json: async () => ({}) }
    })
  })

  afterEach(async () => {
    vi.useRealTimers()
    globalThis.fetch = originalFetch
    if (savedLocalOnly === undefined) delete process.env.PD_STORAGE_LOCAL_ONLY
    else process.env.PD_STORAGE_LOCAL_ONLY = savedLocalOnly
    if (savedDataDir === undefined) delete process.env.STORAGE_LOCAL_DATA_DIR
    else process.env.STORAGE_LOCAL_DATA_DIR = savedDataDir
    if (savedCronLockDir === undefined) delete process.env.CRON_LOCK_DIR
    else process.env.CRON_LOCK_DIR = savedCronLockDir
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('Test 1: backfills 14 days on first run, persists 1/14 conference, and re-queries from cursor date (inclusive) afterwards', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-28T16:10:00+08:00'))

    queryFinMindDataset.mockImplementation(async (dataset, { code, startDate, endDate }) => {
      if (dataset === 'news' && code === '2330' && startDate === '2026-12-22') {
        expect(endDate).toBe('2026-12-22')
        return [
          {
            date: '2026-12-22 10:00:00',
            title: '台積電1/14法說會登場',
            link: 'https://example.com/tsmc-2026-12-22',
          },
        ]
      }
      return []
    })

    const firstRun = await runDailyEventsJob({
      stockCodes: ['2330'],
      today: new Date('2026-12-28T16:10:00+08:00'),
      dataDir: tempDir,
      blobToken: '',
    })
    expect(firstRun.status).toBe(200)

    const newsCallsFirstRun = queryFinMindDataset.mock.calls.filter(([ds]) => ds === 'news')
    expect(newsCallsFirstRun).toHaveLength(14)

    const storedAfterFirst = await readDailyEventsSnapshot()
    expect(storedAfterFirst.meetingNewsCursorByCode).toEqual({ 2330: '2026-12-28' })
    expect(storedAfterFirst).not.toHaveProperty('meetingNewsLastDate')
    expect(storedAfterFirst).not.toHaveProperty('meetingNewsBackfilledCodes')
    expect(storedAfterFirst.meetingMentions).toHaveLength(1)
    const confFirst = storedAfterFirst.events.filter(
      (event) => event.source === 'finmind-news' && event.eventType === 'earnings'
    )
    expect(confFirst).toHaveLength(1)
    expect(confFirst[0]).toMatchObject({ date: '2027-01-14', title: '台積電(2330) 法說會' })

    queryFinMindDataset.mockClear()
    vi.setSystemTime(new Date('2026-12-29T16:10:00+08:00'))
    const secondRun = await runDailyEventsJob({
      stockCodes: ['2330'],
      today: new Date('2026-12-29T16:10:00+08:00'),
      dataDir: tempDir,
      blobToken: '',
    })
    expect(secondRun.status).toBe(200)
    const newsDatesSecondRun = queryFinMindDataset.mock.calls
      .filter(([ds]) => ds === 'news')
      .map(([, args]) => args.startDate)
    expect(newsDatesSecondRun).toEqual(['2026-12-28', '2026-12-29'])

    const storedAfterSecond = await readDailyEventsSnapshot()
    expect(storedAfterSecond.meetingNewsCursorByCode).toEqual({ 2330: '2026-12-29' })
    const confSecond = storedAfterSecond.events.filter(
      (event) => event.source === 'finmind-news' && event.eventType === 'earnings'
    )
    expect(confSecond).toHaveLength(1)
    expect(confSecond[0].date).toBe('2027-01-14')

    const res = createMockRes()
    await eventCalendarHandler(
      { method: 'GET', query: { codes: '2330', range: '60', fast: '1' } },
      res
    )
    expect(res.statusCode).toBe(200)
    expect(
      res.payload.events.filter(
        (event) => event.date === '2027-01-14' && /法說會/.test(event.title)
      )
    ).toHaveLength(1)
  })

  it('catches post-16:10 Friday & Saturday news on Monday, retries Tuesday failure on Wednesday, and caps 20-day gap at 14 days', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-18T16:10:00+08:00'))
    queryFinMindDataset.mockResolvedValue([])
    await runDailyEventsJob({
      stockCodes: ['2330', '2454'],
      today: new Date('2026-12-18T16:10:00+08:00'),
      dataDir: tempDir,
      blobToken: '',
    })
    expect((await readDailyEventsSnapshot()).meetingNewsCursorByCode).toEqual({
      2330: '2026-12-18',
      2454: '2026-12-18',
    })

    queryFinMindDataset.mockClear()
    vi.setSystemTime(new Date('2026-12-21T16:10:00+08:00'))
    queryFinMindDataset.mockImplementation(async (dataset, { code, startDate }) => {
      if (dataset !== 'news') return []
      if (code === '2330' && startDate === '2026-12-18') {
        return [
          {
            date: '2026-12-18 18:00:00',
            title: '台積電1/14法說會登場',
            link: 'https://example.com/fri',
          },
        ]
      }
      if (code === '2454' && startDate === '2026-12-19') {
        return [
          {
            date: '2026-12-19 10:00:00',
            title: '聯發科1/28法說會登場',
            link: 'https://example.com/sat',
          },
        ]
      }
      return []
    })
    await runDailyEventsJob({
      stockCodes: ['2330', '2454'],
      today: new Date('2026-12-21T16:10:00+08:00'),
      dataDir: tempDir,
      blobToken: '',
    })
    const monDates2330 = queryFinMindDataset.mock.calls
      .filter(([ds, args]) => ds === 'news' && args.code === '2330')
      .map(([, args]) => args.startDate)
    expect(monDates2330).toEqual(['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21'])
    const afterMon = await readDailyEventsSnapshot()
    expect(afterMon.events.filter((e) => e.source === 'finmind-news')).toHaveLength(2)
    expect(afterMon.meetingNewsCursorByCode).toEqual({
      2330: '2026-12-21',
      2454: '2026-12-21',
    })

    queryFinMindDataset.mockClear()
    vi.setSystemTime(new Date('2026-12-22T16:10:00+08:00'))
    queryFinMindDataset.mockImplementation(async (dataset, { code, startDate }) => {
      if (dataset === 'news' && code === '2330' && startDate === '2026-12-22') {
        throw new Error('Tuesday transient error')
      }
      return []
    })
    await runDailyEventsJob({
      stockCodes: ['2330', '2454'],
      today: new Date('2026-12-22T16:10:00+08:00'),
      dataDir: tempDir,
      blobToken: '',
    })
    expect((await readDailyEventsSnapshot()).meetingNewsCursorByCode).toEqual({
      2330: '2026-12-21',
      2454: '2026-12-22',
    })

    queryFinMindDataset.mockClear()
    vi.setSystemTime(new Date('2026-12-23T16:10:00+08:00'))
    queryFinMindDataset.mockImplementation(async (dataset, { code, startDate }) => {
      if (dataset === 'news' && code === '2330' && startDate === '2026-12-22') {
        return [
          {
            date: '2026-12-22 18:00:00',
            title: '台積電6/4股東常會',
            link: 'https://example.com/tue',
          },
        ]
      }
      return []
    })
    await runDailyEventsJob({
      stockCodes: ['2330'],
      today: new Date('2026-12-23T16:10:00+08:00'),
      dataDir: tempDir,
      blobToken: '',
    })
    const wedDates2330 = queryFinMindDataset.mock.calls
      .filter(([ds, args]) => ds === 'news' && args.code === '2330')
      .map(([, args]) => args.startDate)
    expect(wedDates2330).toEqual(['2026-12-21', '2026-12-22', '2026-12-23'])
    const afterWed = await readDailyEventsSnapshot()
    expect(afterWed.meetingNewsCursorByCode['2330']).toBe('2026-12-23')
    expect(
      afterWed.events.some(
        (e) =>
          e.date === '2027-06-04' &&
          e.eventType === 'shareholding-meeting' &&
          e.eventSubType === 'annual'
      )
    ).toBe(true)

    const capped = buildDatesToQueryForCode('2026-12-01', '2026-12-21', 14)
    expect(capped).toHaveLength(14)
    expect(capped[0]).toBe('2026-12-08')
    expect(capped.at(-1)).toBe('2026-12-21')
  })

  it('Test 2: dedupes 3 articles for the same conference, keeps original date immutable on change headlines, and attaches latest notice', () => {
    const today = new Date('2026-12-28T16:10:00+08:00')
    const threeArticles = [
      { date: '2026-12-22 09:00:00', title: '台積電1/14法說會登場', link: 'https://example.com/1' },
      {
        date: '2026-12-22 11:00:00',
        title: '台積電法說會1月14日召開',
        link: 'https://example.com/2',
      },
      {
        date: '2026-12-23 08:00:00',
        title: '1/14台積電法說會 法人關注',
        link: 'https://example.com/3',
      },
    ]
    const initialMentions = extractMeetingMentionsFromNewsRows(threeArticles, '2330', { today })
    const mergedOne = projectMeetingsFromMentions(initialMentions, { todayKey: '2026-12-28' })
    expect(mergedOne).toHaveLength(1)
    expect(mergedOne[0].date).toBe('2027-01-14')

    // Change-word headline never alters 1/14 or adds 1/21; it only attaches a reminder.
    const changeMentions = extractMeetingMentionsFromNewsRows(
      [
        {
          date: '2026-12-25 10:00:00',
          title: '台積電法說會改期至1/21登場',
          link: 'https://example.com/4',
        },
      ],
      '2330',
      { today }
    )
    expect(changeMentions).toHaveLength(1)
    expect(changeMentions[0].action).toBe('notice')

    const withNotice = projectMeetingsFromMentions(
      mergeMeetingMentions(initialMentions, changeMentions),
      { todayKey: '2026-12-28' }
    )
    expect(withNotice).toHaveLength(1)
    expect(withNotice[0].date).toBe('2027-01-14')
    expect(withNotice[0].title).toBe('台積電(2330) 法說會')
    expect(withNotice[0].meetingChangeNotice).toMatchObject({
      newsDate: '2026-12-25',
      title: '台積電法說會改期至1/21登場',
      link: 'https://example.com/4',
    })

    // Rule 4: a subsequent normal headline for 1/14 does NOT remove the notice.
    const laterNormal = extractMeetingMentionsFromNewsRows(
      [
        {
          date: '2026-12-26 09:00:00',
          title: '台積電1/14法說會登場 法人看好',
          link: 'https://example.com/5',
        },
      ],
      '2330',
      { today }
    )
    const afterNormal = projectMeetingsFromMentions(
      mergeMeetingMentions(mergeMeetingMentions(initialMentions, changeMentions), laterNormal),
      { todayKey: '2026-12-28' }
    )
    expect(afterNormal).toHaveLength(1)
    expect(afterNormal[0].meetingChangeNotice.title).toBe('台積電法說會改期至1/21登場')

    // A later plain headline naming 1/21 creates a separate second meeting (no merge).
    const plainNewDate = extractMeetingMentionsFromNewsRows(
      [
        {
          date: '2026-12-27 09:00:00',
          title: '台積電1/21法說會登場',
          link: 'https://example.com/6',
        },
      ],
      '2330',
      { today }
    )
    const bothDates = projectMeetingsFromMentions(
      mergeMeetingMentions(mergeMeetingMentions(initialMentions, changeMentions), plainNewDate),
      { todayKey: '2026-12-28' }
    )
    expect(bothDates.map((e) => [e.date, Boolean(e.meetingChangeNotice)])).toEqual([
      ['2027-01-14', true],
      ['2027-01-21', false],
    ])
  })

  it('enforces the 4 change-notice rules: segment isolation, leading change word merge, latest wins, no dateless events, and unheld-only attachment', () => {
    const day1 = new Date('2026-12-20T16:10:00+08:00')
    const day2 = new Date('2026-12-22T16:10:00+08:00')
    const day3 = new Date('2026-12-25T16:10:00+08:00')
    const dayAfter = new Date('2027-01-15T16:10:00+08:00')

    const seed = extractMeetingMentionsFromNewsRows(
      [
        {
          date: '2026-12-20 09:00:00',
          title: '台積電1/14法說會登場',
          link: 'https://example.com/a',
        },
      ],
      '2330',
      { today: day1 }
    )

    // Non-attachment: unrelated clause or other company change must NOT attach to 2330.
    const unrelated = extractMeetingMentionsFromNewsRows(
      [
        { date: '2026-12-22 09:00:00', title: '台積電法說會1/14登場 12月營收提前1/8公布' },
        { date: '2026-12-22 10:00:00', title: '聯發科法說會改期至1/28 台積電法說會接棒' },
      ],
      '2330',
      { today: day2 }
    )
    const afterUnrelated = projectMeetingsFromMentions(mergeMeetingMentions(seed, unrelated), {
      todayKey: '2026-12-22',
    })
    expect(afterUnrelated).toHaveLength(1)
    expect(afterUnrelated[0].date).toBe('2027-01-14')
    expect(afterUnrelated[0].meetingChangeNotice).toBeUndefined()

    // Attachment for 2454 (聯發科) works on the same joint headline.
    const mtkSeed = extractMeetingMentionsFromNewsRows(
      [{ date: '2026-12-20 09:00:00', title: '聯發科1/20法說會登場' }],
      '2454',
      { today: day1 }
    )
    const mtkNotice = extractMeetingMentionsFromNewsRows(
      [{ date: '2026-12-22 10:00:00', title: '聯發科法說會改期至1/28 台積電法說會接棒' }],
      '2454',
      { today: day2 }
    )
    expect(
      projectMeetingsFromMentions(mergeMeetingMentions(mtkSeed, mtkNotice), {
        todayKey: '2026-12-22',
      })[0].meetingChangeNotice?.title
    ).toBe('聯發科法說會改期至1/28 台積電法說會接棒')

    // Attachment: full title printed for "台積電法說會取消 改線上舉行" & leading change word merge.
    const notice1 = extractMeetingMentionsFromNewsRows(
      [{ date: '2026-12-22 11:00:00', title: '台積電1/14法說會 延至1/21' }],
      '2330',
      { today: day2 }
    )
    const notice2 = extractMeetingMentionsFromNewsRows(
      [
        {
          date: '2026-12-25 10:00:00',
          title: '台積電法說會取消 改線上舉行',
          link: 'https://example.com/cancel-online',
        },
      ],
      '2330',
      { today: day3 }
    )
    // Dateless notice with NO unheld meeting produces nothing.
    expect(projectMeetingsFromMentions(notice2, { todayKey: '2026-12-25' })).toEqual([])

    // Latest notice wins (12/25 overrides 12/22).
    const withLatest = projectMeetingsFromMentions(
      mergeMeetingMentions(mergeMeetingMentions(seed, notice1), notice2),
      { todayKey: '2026-12-25' }
    )
    expect(withLatest[0].meetingChangeNotice).toMatchObject({
      newsDate: '2026-12-25',
      title: '台積電法說會取消 改線上舉行',
      link: 'https://example.com/cancel-online',
    })
    expect(formatMeetingChangeNotice(withLatest[0].meetingChangeNotice)).toBe(
      '12/25 有新聞提到這場可能改期或取消：「台積電法說會取消 改線上舉行」'
    )

    // Multiple unheld meetings of the same kind ALL receive the reminder.
    const seedSecond = extractMeetingMentionsFromNewsRows(
      [{ date: '2026-12-21 09:00:00', title: '台積電4/15法說會登場' }],
      '2330',
      { today: day1 }
    )
    const bothNoticed = projectMeetingsFromMentions(
      mergeMeetingMentions(mergeMeetingMentions(seed, seedSecond), notice2),
      { todayKey: '2026-12-25' }
    )
    expect(bothNoticed).toHaveLength(2)
    expect(bothNoticed.every((e) => e.meetingChangeNotice?.newsDate === '2026-12-25')).toBe(true)

    // Notice published AFTER a meeting already happened does NOT attach to that held meeting.
    const postMeetingNotice = extractMeetingMentionsFromNewsRows(
      [{ date: '2027-01-15 10:00:00', title: '台積電法說會延期' }],
      '2330',
      { today: dayAfter }
    )
    const afterHeld = projectMeetingsFromMentions(
      mergeMeetingMentions(mergeMeetingMentions(seed, seedSecond), postMeetingNotice),
      { todayKey: '2027-01-15' }
    )
    expect(afterHeld.find((e) => e.date === '2027-01-14')?.meetingChangeNotice).toBeUndefined()
    expect(afterHeld.find((e) => e.date === '2027-04-15')?.meetingChangeNotice?.newsDate).toBe(
      '2027-01-15'
    )

    // 40-char truncation with ellipsis.
    const longTitle = '台積電'.repeat(20)
    expect(formatMeetingChangeNotice({ newsDate: '2026-12-28', title: longTitle, link: '' })).toBe(
      `12/28 有新聞提到這場可能改期或取消：「${Array.from(longTitle).slice(0, 40).join('')}…」`
    )
  })

  it('splits annual shareholder meetings (股東會/股東常會) from extraordinary shareholder meetings (股東臨時會)', () => {
    const day1 = new Date('2026-12-20T16:10:00+08:00')
    const day2 = new Date('2026-12-22T16:10:00+08:00')

    const agm = extractMeetingMentionsFromNewsRows(
      [{ date: '2026-12-20 09:00:00', title: '台積電6/4股東會登場' }],
      '2330',
      { today: day1 }
    )
    const egm = extractMeetingMentionsFromNewsRows(
      [{ date: '2026-12-20 10:00:00', title: '台積電3/10召開股東臨時會' }],
      '2330',
      { today: day1 }
    )
    const egmNotice = extractMeetingMentionsFromNewsRows(
      [{ date: '2026-12-22 10:00:00', title: '台積電股東臨時會改期至3/17' }],
      '2330',
      { today: day2 }
    )
    const events = evaluateMeetingMentions(
      mergeMeetingMentions(mergeMeetingMentions(agm, egm), egmNotice),
      { todayKey: '2026-12-22' }
    ).events

    expect(events).toHaveLength(2)
    const egmEvent = events.find((e) => e.date === '2027-03-10')
    const agmEvent = events.find((e) => e.date === '2027-06-04')
    expect(egmEvent).toMatchObject({
      title: '台積電(2330) 股東臨時會',
      eventType: 'shareholding-meeting',
      eventSubType: 'extraordinary',
    })
    expect(getMeetingKind(egmEvent)).toBe('shareholder-extraordinary')
    expect(buildCanonicalEventSemanticKey(egmEvent)).toBe('egm:2027-03-10:2330')
    expect(egmEvent.meetingChangeNotice?.title).toBe('台積電股東臨時會改期至3/17')

    expect(agmEvent).toMatchObject({
      title: '台積電(2330) 股東常會',
      eventType: 'shareholding-meeting',
      eventSubType: 'annual',
    })
    expect(getMeetingKind(agmEvent)).toBe('shareholder')
    expect(buildCanonicalEventSemanticKey(agmEvent)).toBe('agm:2027-06-04:2330')
    expect(agmEvent.meetingChangeNotice).toBeUndefined()
  })

  it('Minor 1 regression: client merge keeps both 1/14 and 1/21 predictions/prices intact and picks newer change notice', () => {
    const row14 = normalizeEventRecord({
      id: 'finmind-news-2330-earnings-2027-01-14-a',
      date: '2027-01-14',
      eventDate: '2027-01-14',
      type: 'earnings',
      eventType: 'earnings',
      source: 'finmind-news',
      title: '台積電(2330) 法說會',
      stocks: ['2330'],
      status: 'tracking',
      pred: 'up',
      predReason: '1/14 預測',
      priceAtEvent: { 2330: 1000 },
      meetingChangeNotice: {
        newsDate: '2026-12-22',
        newsAt: '2026-12-22 10:00:00',
        title: '台積電法說會延期 舊提醒',
        link: 'https://example.com/old',
      },
    })
    const row21 = normalizeEventRecord({
      id: 'finmind-news-2330-earnings-2027-01-21-b',
      date: '2027-01-21',
      eventDate: '2027-01-21',
      type: 'earnings',
      eventType: 'earnings',
      source: 'finmind-news',
      title: '台積電(2330) 法說會',
      stocks: ['2330'],
      status: 'tracking',
      pred: 'down',
      predReason: '1/21 預測',
      priceAtEvent: { 2330: 1020 },
    })
    const incoming14Newer = normalizeEventRecord({
      id: 'finmind-news-2330-earnings-2027-01-14-c',
      date: '2027-01-14',
      eventDate: '2027-01-14',
      type: 'earnings',
      eventType: 'earnings',
      source: 'finmind-news',
      title: '台積電(2330) 法說會',
      stocks: ['2330'],
      status: 'pending',
      pred: 'neutral',
      meetingChangeNotice: {
        newsDate: '2026-12-28',
        newsAt: '2026-12-28 09:00:00',
        title: '台積電法說會取消 改線上舉行',
        link: 'https://example.com/new',
      },
    })

    const merged = mergeCalendarEvents([row14, row21], [incoming14Newer])
    expect(merged).toHaveLength(2)
    expect(merged[0]).toMatchObject({
      date: '2027-01-14',
      pred: 'up',
      predReason: '1/14 預測',
      priceAtEvent: { 2330: 1000 },
    })
    expect(merged[0].meetingChangeNotice.newsDate).toBe('2026-12-28')
    expect(merged[1]).toMatchObject({
      date: '2027-01-21',
      pred: 'down',
      predReason: '1/21 預測',
      priceAtEvent: { 2330: 1020 },
    })
    expect(
      pickNewerMeetingChangeNotice(merged[0].meetingChangeNotice, row14.meetingChangeNotice)
        ?.newsDate
    ).toBe('2026-12-28')
  })

  it('preserves baseline dates with zero wrong extras across every Review 1 & Review 2 headline', () => {
    const day1 = new Date('2026-12-24T16:10:00+08:00')
    const day2 = new Date('2026-12-25T16:10:00+08:00')
    const seed = mergeMeetingMentions(
      mergeMeetingMentions(
        extractMeetingMentionsFromNewsRows(
          [{ date: '2026-12-24 10:00:00', title: '台積電1/14法說會登場' }],
          '2330',
          { today: day1 }
        ),
        extractMeetingMentionsFromNewsRows(
          [{ date: '2026-12-24 10:05:00', title: '台積電6/4股東會登場' }],
          '2330',
          { today: day1 }
        )
      ),
      extractMeetingMentionsFromNewsRows(
        [{ date: '2026-12-24 10:10:00', title: '台積電3/10召開股東臨時會' }],
        '2330',
        { today: day1 }
      )
    )
    const baselineDates = ['2027-01-14', '2027-03-10', '2027-06-04']

    const reviewHeadlines = [
      // Review Round 1 table
      '台積電法說會1/14登場 12月營收提前1/8公布',
      '聯發科法說會改期至1/28 台積電法說會接棒',
      '聯發科法說會由1/14改期至1/28，台積電法說會照常',
      '台積電法說會由1/14改期至1/21，6/4股東會不變',
      '台積電1/14法說會登場 2奈米提前至3/5量產',
      '台積電法說會前夕 外資目標價改至1/21後公布',
      '台積電1/14法說會改到1/21',
      '台積電法說會改訂1/21舉行',
      '台積電1/14法說會順延至1/21',
      '台積電取消1/14法說會 改期至1/21',
      '聯發科、台積電法說會由1/14改期至1/21',
      '聯發科與台積電法說會改期至1/21',
      '台積電取消1/14法說會',
      '台積電1/14法說會取消',
      '台積電宣布取消法說會',
      '台積電1/14法說會暫緩舉行',
      '台積電法說會喊卡',
      '台積電1/14法說會停辦',
      '台積電法說會取消現場直播',
      '台積電取消法說會後酒會',
      '台積電法說會取消？公司：照常舉行',
      '聯發科取消1/14法說會 台積電照常',
      '台積電法說會取消',
      // Review Round 2 Major 1 & Major 2 tables
      '台積電法說會改期至1/21？公司：維持1/14',
      '傳台積電法說會延後至1/21 公司否認',
      '若台積電法說會改期至1/21 選擇權怎麼辦',
      '台積電法說會延期 1/8 營收照常公布',
      '台積電法說會改期 1/21 台股封關',
      '台積電1/14法說會 延至3/5 量產2奈米',
      '聯發科避開台積電法說會 延後至1/21舉行',
      '聯發科法說會撞上台積電法說會 改至1/28',
      '台積電去年法說會延後至4/18 今年照舊',
      '台積電股東臨時會改期至3/5',
      '台積電1/8公告法說會延後至1/21',
      '台積電12/29宣布法說會改期至1/21舉行',
      '台積電法說會取消 改線上舉行',
      '台積電取消法說會 改採視訊直播',
      '台積電1/14法說會取消 改以線上方式登場',
      '台積電法說會取消 是假消息',
      '台積電法說會喊卡 公司：假訊息',
      '謠言稱台積電法說會取消 公司報警',
      '台積電法說會取消 別信',
      '若台積電法說會取消 法人這樣看',
      '市場憂台積電法說會取消 股價挫',
      '台積電去年取消法說會 今年恢復舉行',
      '台積電去年法說會取消 今年1/14登場',
      '聯發科避開台積電法說會 取消',
      '台積電股東臨時會取消',
      '台積電股東會取消 紀念品',
      '台積電法說會延到1/21',
    ]

    for (const title of reviewHeadlines) {
      const next = extractMeetingMentionsFromNewsRows(
        [{ date: '2026-12-25 10:00:00', title }],
        '2330',
        { today: day2 }
      )
      const res = evaluateMeetingMentions(mergeMeetingMentions(seed, next), {
        todayKey: '2026-12-25',
      })
      expect(
        res.events.map((e) => e.date),
        `baseline mutated or wrong extra for: ${title}`
      ).toEqual(baselineDates)
    }
  })

  it('passes 3,000 fixed-seed random clause combinations with zero lost/altered baseline dates and zero wrong extras', () => {
    const day1 = new Date('2026-12-24T16:10:00+08:00')
    const day2 = new Date('2026-12-25T16:10:00+08:00')
    const seed = mergeMeetingMentions(
      mergeMeetingMentions(
        extractMeetingMentionsFromNewsRows(
          [{ date: '2026-12-24 10:00:00', title: '台積電1/14法說會登場' }],
          '2330',
          { today: day1 }
        ),
        extractMeetingMentionsFromNewsRows(
          [{ date: '2026-12-24 10:05:00', title: '台積電6/4股東會登場' }],
          '2330',
          { today: day1 }
        )
      ),
      extractMeetingMentionsFromNewsRows(
        [{ date: '2026-12-24 10:10:00', title: '台積電3/10召開股東臨時會' }],
        '2330',
        { today: day1 }
      )
    )
    const baselineDates = ['2027-01-14', '2027-03-10', '2027-06-04']

    const rand = createMulberry32(20261224)
    const companies = ['台積電', '聯發科', '鴻海']
    const meetings = ['法說會', '法人說明會', '股東常會', '股東會', '股東臨時會']
    const changeWords = [
      '改期',
      '延期',
      '延後',
      '延至',
      '延到',
      '提前',
      '改到',
      '改至',
      '改訂',
      '取消',
      '喊卡',
      '暫緩',
      '停辦',
      '順延',
    ]
    const dates = ['1/8', '1/21', '1/28', '3/5', '4/18', '5/12']
    const otherClauses = [
      '12月營收公布',
      '公司否認',
      '改線上舉行',
      '是假消息',
      '台股封關',
      '2奈米量產',
      '照常舉行',
      '市場關注',
    ]
    const seps = [' ', '，', '、', '：', '；']
    const pick = (arr) => arr[Math.floor(rand() * arr.length)]

    for (let i = 0; i < 3000; i += 1) {
      const partCount = 2 + Math.floor(rand() * 2)
      const parts = []
      for (let p = 0; p < partCount; p += 1) {
        const mode = Math.floor(rand() * 4)
        if (mode === 0) {
          parts.push(`${pick(companies)}${pick(meetings)}${pick(changeWords)}${pick(dates)}`)
        } else if (mode === 1) {
          parts.push(`${pick(companies)}${pick(changeWords)}${pick(dates)}${pick(meetings)}`)
        } else if (mode === 2) {
          parts.push(`${pick(changeWords)}${pick(dates)}`)
        } else {
          parts.push(pick(otherClauses))
        }
      }
      const title = parts.join(pick(seps))
      const next = extractMeetingMentionsFromNewsRows(
        [{ date: '2026-12-25 10:00:00', title }],
        '2330',
        { today: day2 }
      )
      const res = evaluateMeetingMentions(mergeMeetingMentions(seed, next), {
        todayKey: '2026-12-25',
      })
      const actualDates = res.events.map((e) => e.date)
      for (const expectedDate of baselineDates) {
        expect(actualDates, `missing baseline ${expectedDate} on #${i}: ${title}`).toContain(
          expectedDate
        )
      }
      expect(actualDates, `unexpected extra date on #${i}: ${title}`).toEqual(baselineDates)
    }
  })

  it('Test 3: closes past meetings and moves them out of upcoming window into expired', async () => {
    const mentions = extractMeetingMentionsFromNewsRows(
      [
        {
          date: '2026-12-22 10:00:00',
          title: '台積電1/14法說會登場',
          link: 'https://example.com/1',
        },
      ],
      '2330',
      { today: new Date('2027-01-15T16:10:00+08:00') }
    )
    const merged = projectMeetingsFromMentions(mentions, { todayKey: '2027-01-15' })
    expect(merged).toHaveLength(1)
    expect(merged[0]).toMatchObject({
      date: '2027-01-14',
      status: 'closed',
      correct: null,
      verificationStatus: 'not-applicable',
    })
    const now = new Date('2027-01-15T16:10:00+08:00')
    expect(selectUpcomingEventWindow(merged, { now, maxDays: 30 })).toEqual([])
    const groups = groupEventCardsByWindow(merged, now)
    expect(groups.map((g) => g.key)).toEqual(['expired'])
    expect(getReviewMeta(merged[0], { now }).label).toBe('已結束')
  })

  it('Test 5: when 1 of 20 stocks fails FinMind news, writes the other 19 and preserves the failed stock prior meeting', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-28T16:10:00+08:00'))

    const codes = Array.from({ length: 20 }, (_, idx) => String(2330 + idx))
    const seedMentions = extractMeetingMentionsFromNewsRows(
      [
        {
          date: '2026-12-22 10:00:00',
          title: '台積電1/14法說會登場',
          link: 'https://example.com/prev',
        },
      ],
      '2330',
      { today: new Date('2026-12-27T16:10:00+08:00') }
    )
    const seedMeeting = projectMeetingsFromMentions(seedMentions, { todayKey: '2026-12-27' })
    const previousSnapshot = {
      generatedAt: '2026-12-27T08:10:00.000Z',
      stockCodes: codes,
      meetingParserVersion: MEETING_PARSER_VERSION,
      meetingNewsCursorByCode: Object.fromEntries(codes.map((code) => [code, '2026-12-27'])),
      meetingMentions: seedMentions,
      events: seedMeeting,
      sourceStatus: { 'twse-ex-rights': { status: 'ok', count: 0 } },
    }

    queryFinMindDataset.mockImplementation(async (dataset, { code }) => {
      if (dataset === 'news' && code === '2330') {
        throw new Error('FinMind timeout for 2330')
      }
      return []
    })

    const run = await runDailyEventsJob({
      stockCodes: codes,
      previousSnapshot,
      today: new Date('2026-12-28T16:10:00+08:00'),
      dataDir: tempDir,
      blobToken: '',
    })
    expect(run.status).toBe(200)
    expect(run.body.sourceStatus['finmind-news']).toMatchObject({
      status: 'failed',
      failedCount: 1,
      totalCount: 20,
    })

    const saved = await readDailyEventsSnapshot()
    expect(saved.meetingNewsCursorByCode['2330']).toBe('2026-12-27')
    expect(saved.meetingNewsCursorByCode['2331']).toBe('2026-12-28')
    expect(saved.meetingMentions).toEqual(seedMentions)
    const preserved = saved.events.filter(
      (event) => event.source === 'finmind-news' && event.date === '2027-01-14'
    )
    expect(preserved).toHaveLength(1)
    expect(preserved[0].title).toBe('台積電(2330) 法說會')
  })

  it('fails closed without overwriting when previous snapshot on disk is corrupt JSON', async () => {
    const snapDir = path.join(tempDir, 'daily-events')
    const snapFile = path.join(snapDir, 'latest.json')
    await fs.mkdir(snapDir, { recursive: true })
    await fs.writeFile(snapFile, '{corrupt json', 'utf8')
    queryFinMindDataset.mockResolvedValue([])
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const run = await runDailyEventsJob({
        stockCodes: ['2330'],
        today: new Date('2026-12-28T16:10:00+08:00'),
        dataDir: tempDir,
        blobToken: '',
      })
      expect(run.status).toBe(500)
      expect(queryFinMindDataset).not.toHaveBeenCalled()
      expect(await fs.readFile(snapFile, 'utf8')).toBe('{corrupt json')
    } finally {
      logged.mockRestore()
    }
  })

  it('returns 200 deferred with finmindCarriedCount=null and writes nothing when previous snapshot is unreadable or malformed during FinMind maintenance', async () => {
    const snapDir = path.join(tempDir, 'daily-events')
    const snapFile = path.join(snapDir, 'latest.json')
    await fs.mkdir(snapDir, { recursive: true })
    queryFinMindDataset.mockRejectedValue(
      createFinMindMaintenanceError('2026-12-06T00:00:00+08:00')
    )

    for (const raw of ['{corrupt json', '[]']) {
      await fs.writeFile(snapFile, raw, 'utf8')
      const run = await runDailyEventsJob({
        stockCodes: ['2330'],
        today: new Date('2026-12-06T00:00:00+08:00'),
        dataDir: tempDir,
        blobToken: '',
      })
      expect(run.status).toBe(200)
      expect(run.body).toMatchObject({
        ok: true,
        deferred: true,
        finmindCount: 0,
        finmindCarriedCount: null,
      })
      expect(await fs.readFile(snapFile, 'utf8')).toBe(raw)
    }
  })

  it('fails closed (500, no write, prior file intact) when previous snapshot is unreadable or malformed outside FinMind maintenance', async () => {
    const snapDir = path.join(tempDir, 'daily-events')
    const snapFile = path.join(snapDir, 'latest.json')
    await fs.mkdir(snapDir, { recursive: true })
    queryFinMindDataset.mockResolvedValue([])
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      for (const raw of ['{corrupt json', '[]']) {
        queryFinMindDataset.mockClear()
        await fs.writeFile(snapFile, raw, 'utf8')
        const run = await runDailyEventsJob({
          stockCodes: ['2330'],
          today: new Date('2026-12-28T16:10:00+08:00'),
          dataDir: tempDir,
          blobToken: '',
        })
        expect(run.status).toBe(500)
        expect(queryFinMindDataset).not.toHaveBeenCalled()
        expect(await fs.readFile(snapFile, 'utf8')).toBe(raw)
      }
    } finally {
      logged.mockRestore()
    }
  })

  it('does not count carried-forward meetings as fresh FinMind output during a total outage', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const quietToday = new Date('2027-06-10T16:10:00+08:00')
    vi.setSystemTime(quietToday)
    const snapDir = path.join(tempDir, 'daily-events')
    const snapFile = path.join(snapDir, 'latest.json')
    const seedMentions = extractMeetingMentionsFromNewsRows(
      [
        {
          date: '2027-06-01 10:00:00',
          title: '台積電7/15法說會登場',
          link: 'https://example.com/prev',
        },
      ],
      '2330',
      { today: new Date('2027-06-09T16:10:00+08:00') }
    )
    const previousSnapshot = {
      generatedAt: '2027-06-09T08:10:00.000Z',
      stockCodes: ['2330'],
      meetingParserVersion: MEETING_PARSER_VERSION,
      meetingNewsCursorByCode: { 2330: '2027-06-09' },
      meetingMentions: seedMentions,
      events: projectMeetingsFromMentions(seedMentions, { todayKey: '2027-06-09' }),
      sourceStatus: { 'twse-ex-rights': { status: 'ok', count: 0 } },
    }
    await fs.mkdir(snapDir, { recursive: true })
    await fs.writeFile(snapFile, JSON.stringify(previousSnapshot), 'utf8')
    const beforeRaw = await fs.readFile(snapFile, 'utf8')

    globalThis.fetch = vi.fn(async () => ({
      ok: false,
      status: 503,
      text: async () => '',
      json: async () => ({}),
    }))
    queryFinMindDataset.mockRejectedValue(new Error('FinMind upstream 503'))

    const run = await runDailyEventsJob({
      stockCodes: ['2330'],
      today: quietToday,
      dataDir: tempDir,
      blobToken: '',
    })
    expect(run.status).toBe(500)
    expect(run.body.finmindCount).toBe(0)
    expect(run.body.finmindCarriedCount).toBe(1)
    expect(run.body.sourceStatus['finmind-news'].count).toBe(0)
    expect(run.body.sourceStatus['finmind-news'].status).toBe('failed')
    expect(await fs.readFile(snapFile, 'utf8')).toBe(beforeRaw)
  })

  it('keeps official events when TWSE succeeds and all FinMind fetches fail, reporting finmindCount=0', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const today = new Date('2026-12-28T16:10:00+08:00')
    vi.setSystemTime(today)
    const seedMentions = extractMeetingMentionsFromNewsRows(
      [
        {
          date: '2026-12-22 10:00:00',
          title: '台積電1/14法說會登場',
          link: 'https://example.com/prev',
        },
      ],
      '2330',
      { today: new Date('2026-12-27T16:10:00+08:00') }
    )
    const previousSnapshot = {
      generatedAt: '2026-12-27T08:10:00.000Z',
      stockCodes: ['2330'],
      meetingParserVersion: MEETING_PARSER_VERSION,
      meetingNewsCursorByCode: { 2330: '2026-12-27' },
      meetingMentions: seedMentions,
      events: projectMeetingsFromMentions(seedMentions, { todayKey: '2026-12-27' }),
      sourceStatus: { 'twse-ex-rights': { status: 'ok', count: 0 } },
    }
    queryFinMindDataset.mockRejectedValue(new Error('FinMind upstream 503'))

    const run = await runDailyEventsJob({
      stockCodes: ['2330'],
      previousSnapshot,
      today,
      dataDir: tempDir,
      blobToken: '',
    })
    expect(run.status).toBe(200)
    expect(run.body.finmindCount).toBe(0)
    expect(run.body.finmindCarriedCount).toBe(1)
    expect(run.body.sourceStatus['finmind-news']).toMatchObject({
      status: 'failed',
      count: 0,
      failedCount: 1,
      totalCount: 1,
    })
    const saved = await readDailyEventsSnapshot()
    expect(saved.stats.finmindCount).toBe(0)
    expect(saved.stats.finmindCarriedCount).toBe(1)
    expect(
      saved.events.filter((event) => event.source === 'finmind-news' && event.date === '2027-01-14')
    ).toHaveLength(1)
  })

  it('matches baseline across 200 seeded runs of random shuffling, duplication, and 1..5-day splits', () => {
    const anchorDay = new Date('2026-12-28T16:10:00+08:00')
    const rawArticles = [
      {
        code: '2330',
        date: '2026-12-20 09:00:00',
        title: '台積電1/14法說會登場',
        link: 'https://example.com/1',
      },
      {
        code: '2330',
        date: '2026-12-21 10:00:00',
        title: '台積電1/28法說會登場',
        link: 'https://example.com/2',
      },
      {
        code: '2330',
        date: '2026-12-22 11:00:00',
        title: '台積電6/4股東常會',
        link: 'https://example.com/3',
      },
      {
        code: '2330',
        date: '2026-12-22 14:00:00',
        title: '台積電8/10股東臨時會',
        link: 'https://example.com/4',
      },
      {
        code: '2317',
        date: '2026-12-20 10:00:00',
        title: '鴻海1/10法說會登場',
        link: 'https://example.com/5',
      },
      {
        code: '2317',
        date: '2026-12-22 15:00:00',
        title: '鴻海法說會改期至1/20登場',
        link: 'https://example.com/6',
      },
      {
        code: '2317',
        date: '2026-12-24 09:00:00',
        title: '鴻海1/10法說會登場',
        link: 'https://example.com/7',
      },
      {
        code: '2454',
        date: '2026-12-19 08:30:00',
        title: '聯發科1/12法說會登場',
        link: 'https://example.com/8',
      },
      {
        code: '2454',
        date: '2026-12-21 12:00:00',
        title: '聯發科法說會延期',
        link: 'https://example.com/9',
      },
      {
        code: '2454',
        date: '2026-12-24 16:00:00',
        title: '聯發科1/19法說會登場',
        link: 'https://example.com/10',
      },
      {
        code: '2881',
        date: '2026-12-10 09:00:00',
        title: '富邦金12/15法說會登場',
        link: 'https://example.com/11',
      },
      {
        code: '2881',
        date: '2026-12-22 10:00:00',
        title: '富邦金1/18法說會登場',
        link: 'https://example.com/12',
      },
    ]
    const allMentions = rawArticles.flatMap((row) =>
      extractMeetingMentionsFromNewsRows([row], row.code, { today: anchorDay })
    )
    const baseline = JSON.parse(
      JSON.stringify(evaluateMeetingMentions(allMentions, { todayKey: '2026-12-28' }).events)
    )
    const rand = createMulberry32(20261224)
    const dayKeys = ['2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28']
    for (let run = 1; run <= 200; run += 1) {
      const bag = []
      for (const m of allMentions) {
        const copies = 1 + Math.floor(rand() * 3)
        for (let c = 0; c < copies; c += 1) bag.push(JSON.parse(JSON.stringify(m)))
      }
      for (let i = bag.length - 1; i > 0; i -= 1) {
        const j = Math.floor(rand() * (i + 1))
        ;[bag[i], bag[j]] = [bag[j], bag[i]]
      }
      const numDays = 1 + Math.floor(rand() * 5)
      const buckets = Array.from({ length: numDays }, () => [])
      for (const m of bag) buckets[Math.floor(rand() * numDays)].push(m)
      const activeDayKeys = dayKeys.slice(dayKeys.length - numDays)
      let persistedMentions = []
      let finalEvents = []
      for (let d = 0; d < numDays; d += 1) {
        const merged = mergeMeetingMentions(persistedMentions, buckets[d])
        const state = evaluateMeetingMentions(merged, { todayKey: activeDayKeys[d] })
        persistedMentions = JSON.parse(JSON.stringify(state.retainedMentions))
        finalEvents = JSON.parse(JSON.stringify(state.events))
      }
      expect(finalEvents, `shuffle run #${run}`).toEqual(baseline)
    }
  })

  it('auto-backfills 14 days and writes meetingMentions when loading a legacy snapshot without meetingMentions', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const today = new Date('2026-12-28T16:10:00+08:00')
    vi.setSystemTime(today)
    const legacySnapshot = {
      generatedAt: '2026-12-27T08:10:00.000Z',
      stockCodes: ['2330'],
      meetingNewsCursorByCode: { 2330: '2026-12-27' },
      events: [],
      sourceStatus: { 'twse-ex-rights': { status: 'ok', count: 0 } },
    }
    queryFinMindDataset.mockImplementation(async (dataset, { code, startDate }) => {
      if (dataset === 'news' && code === '2330' && startDate === '2026-12-22') {
        return [
          {
            date: '2026-12-22 10:00:00',
            title: '台積電1/14法說會登場',
            link: 'https://example.com/legacy-backfill',
          },
        ]
      }
      return []
    })

    const run = await runDailyEventsJob({
      stockCodes: ['2330'],
      previousSnapshot: legacySnapshot,
      today,
      dataDir: tempDir,
      blobToken: '',
    })
    expect(run.status).toBe(200)
    expect(queryFinMindDataset.mock.calls.filter(([ds]) => ds === 'news')).toHaveLength(14)

    const saved = await readDailyEventsSnapshot()
    expect(saved.meetingParserVersion).toBe(MEETING_PARSER_VERSION)
    expect(saved.meetingMentions).toHaveLength(1)
    expect(saved.events.some((e) => e.date === '2027-01-14' && /法說會/.test(e.title))).toBe(true)
  })

  it('recomputes 200 stocks × 14 days × 5 mentions (14,000 rows) in under 1 second', () => {
    const perfMentions = []
    for (let s = 0; s < 200; s += 1) {
      const code = String(2000 + s)
      for (let d = 0; d < 14; d += 1) {
        const dayStr = `2026-12-${String(15 + d).padStart(2, '0')}`
        for (let k = 0; k < 5; k += 1) {
          perfMentions.push({
            code,
            kind: k === 4 ? 'shareholder' : 'conference',
            meetingDate: k === 4 ? '2027-06-04' : '2027-01-20',
            newsAt: `${dayStr} ${String(8 + k).padStart(2, '0')}:00:00`,
            title: `公司${code} 測試標題 ${d}-${k}`,
            link: `https://example.com/${code}/${d}/${k}`,
          })
        }
      }
    }
    expect(perfMentions).toHaveLength(14000)
    const startMs = performance.now()
    const state = evaluateMeetingMentions(perfMentions, { todayKey: '2026-12-28' })
    const elapsedMs = performance.now() - startMs
    expect(state.events).toHaveLength(400)
    expect(elapsedMs).toBeLessThan(1000)
  })

  it('fast=1 propagates snapshot meetingsFromNews and 16:10 snapshotFailedCount even when live news succeeds', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-28T19:00:00+08:00'))
    const snapDir = path.join(tempDir, 'daily-events')
    await fs.mkdir(snapDir, { recursive: true })
    await fs.writeFile(
      path.join(snapDir, 'latest.json'),
      JSON.stringify({
        generatedAt: '2026-12-28T08:10:00.000Z',
        stockCodes: ['2330'],
        meetingMentions: [],
        events: [],
        stats: { finmindFailed: 2 },
        sourceStatus: {
          'twse-ex-rights': { status: 'ok', count: 0 },
          'finmind-news': { status: 'failed', count: 0, failedCount: 2, totalCount: 10 },
          mops: { status: 'not_checked', count: 0 },
        },
      }),
      'utf8'
    )
    queryFinMindDataset.mockResolvedValue([])

    const res = createMockRes()
    await eventCalendarHandler(
      { method: 'GET', query: { codes: '2330', range: '30', fast: '1' } },
      res
    )
    expect(res.statusCode).toBe(200)
    expect(res.payload.dailySnapshot.hasMeetingMentions).toBe(true)
    expect(res.payload.sourceStatus.mops.meetingsFromNews).toBe(true)
    expect(res.payload.sourceStatus['finmind-news'].snapshotFailedCount).toBe(2)
  })

  it('Fix 8 Item 1: blocks all 4-digit superstring company name leaks while preserving self-recognition', () => {
    const today = new Date('2026-12-28T16:10:00+08:00')
    const four = [...OFFICIAL_SECURITY_NAMES].filter(([c]) => /^\d{4}$/.test(c))
    const pairs = []
    for (const [c, n] of four) {
      for (const [c2, n2] of four) {
        if (c !== c2 && n2 !== n && n.length >= 2 && n2.includes(n)) {
          pairs.push([c, n, c2, n2])
        }
      }
    }
    expect(pairs.length).toBeGreaterThanOrEqual(102)

    const formats = [
      (n) => `${n}1/14法說會登場`,
      (n) => `${n} 1/14法說會`,
      (n) => `${n}將於1/14舉行法說會`,
      (n) => `${n}(0000)1/14召開法說會`,
      (n) => `1/14${n}法說會`,
      (n) => `${n}6/4股東會`,
      (n) => `${n}股東會6/4登場`,
      (n) => `${n}法說會1/14舉行`,
    ]
    let scheduleLeaks = 0
    let noticeLeaks = 0
    for (const [c, , , n2] of pairs) {
      for (const fmt of formats) {
        const m = extractMeetingMentionsFromNewsRows(
          [{ date: '2026-12-28 09:00:00', title: fmt(n2), link: 'https://example.com' }],
          c,
          { today }
        )
        if (m.some((x) => x.action !== 'notice')) scheduleLeaks += 1
      }
      const mn = extractMeetingMentionsFromNewsRows(
        [{ date: '2026-12-28 09:00:00', title: `${n2}法說會延期`, link: 'https://example.com' }],
        c,
        { today }
      )
      if (mn.length > 0) noticeLeaks += 1
    }
    expect(scheduleLeaks).toBe(0)
    expect(noticeLeaks).toBe(0)

    // Every 4-digit stock recognized before masking (2345/2346; 6643:M31 never matched baseline)
    // must still recognize its own headline.
    const selfMiss = []
    for (const [c, n] of four) {
      const m = extractMeetingMentionsFromNewsRows(
        [{ date: '2026-12-28 09:00:00', title: `${n}1/14法說會登場`, link: 'x' }],
        c,
        { today }
      )
      if (!m.some((x) => x.action !== 'notice' && x.meetingDate === '2027-01-14')) {
        selfMiss.push(`${c}:${n}`)
      }
    }
    expect(selfMiss).toEqual(['6643:M31'])
  })

  it('Fix 8 Item 2: keeps both meeting dates when identical title and timestamp have different description dates', () => {
    const today = new Date('2026-12-28T16:10:00+08:00')
    // (a) Two articles with identical title & newsAt whose descriptions give 1/14 and 4/15.
    const sameBatch = extractMeetingMentionsFromNewsRows(
      [
        {
          date: '2026-12-28 09:00:00',
          title: '台積電法說會倒數',
          description: '台積電1/14法說會登場',
          link: 'https://example.com/1',
        },
        {
          date: '2026-12-28 09:00:00',
          title: '台積電法說會倒數',
          description: '台積電4/15法說會登場',
          link: 'https://example.com/2',
        },
      ],
      '2330',
      { today }
    )
    expect(
      projectMeetingsFromMentions(sameBatch, { todayKey: '2026-12-28' }).map((e) => e.date)
    ).toEqual(['2027-01-14', '2027-04-15'])

    // (b) Day-2 re-fetch where description changes from 1/14 to 1/21 keeps both dates.
    const day1 = extractMeetingMentionsFromNewsRows(
      [
        {
          date: '2026-12-28 09:00:00',
          title: '台積電法說會倒數',
          description: '台積電1/14法說會登場',
          link: 'https://example.com/1',
        },
      ],
      '2330',
      { today }
    )
    const day2 = extractMeetingMentionsFromNewsRows(
      [
        {
          date: '2026-12-28 09:00:00',
          title: '台積電法說會倒數',
          description: '台積電1/21法說會登場',
          link: 'https://example.com/1',
        },
      ],
      '2330',
      { today: new Date('2026-12-29T16:10:00+08:00') }
    )
    expect(
      projectMeetingsFromMentions(mergeMeetingMentions(day1, day2), {
        todayKey: '2026-12-29',
      }).map((e) => e.date)
    ).toEqual(['2027-01-14', '2027-01-21'])
  })

  it('Fix 8 Item 3: unifies change-word table and ignores non-scheduling uses of 提前', () => {
    const day1 = new Date('2026-12-20T16:10:00+08:00')
    const day2 = new Date('2026-12-28T16:10:00+08:00')
    const day3 = new Date('2026-12-30T16:10:00+08:00')
    const seed = extractMeetingMentionsFromNewsRows(
      [{ date: '2026-12-20 09:00:00', title: '台積電1/14法說會登場' }],
      '2330',
      { today: day1 }
    )

    const addedWords = ['推遲', '移至', '移到', '挪至', '挪到', '調整為', '改為', '變更', '停開']
    for (const word of addedWords) {
      const m = extractMeetingMentionsFromNewsRows(
        [{ date: '2026-12-28 10:00:00', title: `台積電1/14法說會${word}1/21` }],
        '2330',
        { today: day2 }
      )
      expect(m, word).toHaveLength(1)
      expect(m[0].action, word).toBe('notice')
      expect(projectMeetingsFromMentions(m, { todayKey: '2026-12-28' }), word).toEqual([])
    }

    // 提前 + schedule target triggers notice
    for (const phrase of [
      '提前至1/10',
      '提前到1/10',
      '提前於1/10',
      '提前在1/10',
      '提前舉行',
      '提前召開',
      '提前1/10',
      '提前 1/10',
    ]) {
      const m = extractMeetingMentionsFromNewsRows(
        [{ date: '2026-12-28 10:00:00', title: `台積電法說會${phrase}` }],
        '2330',
        { today: day2 }
      )
      expect(m, phrase).toHaveLength(1)
      expect(m[0].action, phrase).toBe('notice')
    }

    // 提前卡位 / 提前布局 / 提前反映 must NOT trigger a notice or overwrite an earlier real notice
    const realNotice = extractMeetingMentionsFromNewsRows(
      [{ date: '2026-12-28 10:00:00', title: '台積電1/14法說會延後至1/21' }],
      '2330',
      { today: day2 }
    )
    for (const nonChange of ['提前卡位', '提前布局', '提前反映']) {
      const falseRow = extractMeetingMentionsFromNewsRows(
        [{ date: '2026-12-30 10:00:00', title: `台積電法說會前夕${nonChange}` }],
        '2330',
        { today: day3 }
      )
      expect(falseRow, nonChange).toEqual([])
      const projected = projectMeetingsFromMentions(
        mergeMeetingMentions(mergeMeetingMentions(seed, realNotice), falseRow),
        { todayKey: '2026-12-30' }
      )
      expect(projected[0].meetingChangeNotice?.title, nonChange).toBe('台積電1/14法說會延後至1/21')
    }
  })

  it('Fix 8 Item 4: recognizes 臨時股東會 as extraordinary and never routes it to annual shareholder meetings', () => {
    const day1 = new Date('2026-12-20T16:10:00+08:00')
    const day2 = new Date('2026-12-25T16:10:00+08:00')

    const agm = extractMeetingMentionsFromNewsRows(
      [{ date: '2026-12-20 09:00:00', title: '台積電6/4股東會登場' }],
      '2330',
      { today: day1 }
    )
    const egm = extractMeetingMentionsFromNewsRows(
      [{ date: '2026-12-20 10:00:00', title: '台積電3/10召開臨時股東會' }],
      '2330',
      { today: day1 }
    )
    expect(egm).toHaveLength(1)
    expect(egm[0].kind).toBe('shareholder-extraordinary')

    const egmNotice = extractMeetingMentionsFromNewsRows(
      [{ date: '2026-12-25 10:00:00', title: '台積電臨時股東會改期至3/19' }],
      '2330',
      { today: day2 }
    )
    expect(egmNotice).toHaveLength(1)
    expect(egmNotice[0]).toMatchObject({ kind: 'shareholder-extraordinary', action: 'notice' })

    const events = evaluateMeetingMentions(
      mergeMeetingMentions(mergeMeetingMentions(agm, egm), egmNotice),
      { todayKey: '2026-12-25' }
    ).events
    expect(events).toHaveLength(2)

    const egmEvent = events.find((e) => e.date === '2027-03-10')
    const agmEvent = events.find((e) => e.date === '2027-06-04')
    expect(getMeetingKind(egmEvent)).toBe('shareholder-extraordinary')
    expect(buildCanonicalEventSemanticKey(egmEvent)).toBe('egm:2027-03-10:2330')
    expect(egmEvent.meetingChangeNotice?.title).toBe('台積電臨時股東會改期至3/19')
    expect(getMeetingKind(agmEvent)).toBe('shareholder')
    expect(buildCanonicalEventSemanticKey(agmEvent)).toBe('agm:2027-06-04:2330')
    expect(agmEvent.meetingChangeNotice).toBeUndefined()
  })

  it('Fix 8 Item 5: covers leading change-word merge, description-date block, browser notice preservation, and every change word', () => {
    const day1 = new Date('2026-12-20T16:10:00+08:00')
    const day2 = new Date('2026-12-28T16:10:00+08:00')
    const seed = extractMeetingMentionsFromNewsRows(
      [{ date: '2026-12-20 09:00:00', title: '台積電1/14法說會登場' }],
      '2330',
      { today: day1 }
    )

    // 1. "台積電1/14法說會 延後至1/21" attaches reminder to 1/14 (leading change word merges onto prior segment)
    const leading = extractMeetingMentionsFromNewsRows(
      [{ date: '2026-12-28 10:00:00', title: '台積電1/14法說會 延後至1/21' }],
      '2330',
      { today: day2 }
    )
    expect(leading).toHaveLength(1)
    expect(leading[0].action).toBe('notice')
    const afterLeading = projectMeetingsFromMentions(mergeMeetingMentions(seed, leading), {
      todayKey: '2026-12-28',
    })
    expect(afterLeading.map((e) => e.date)).toEqual(['2027-01-14'])
    expect(afterLeading[0].meetingChangeNotice?.title).toBe('台積電1/14法說會 延後至1/21')

    // 2. Title says 延期, description gives 1/21 -> attaches reminder to 1/14 and MUST NOT add 2027-01-21
    const descConflict = extractMeetingMentionsFromNewsRows(
      [
        {
          date: '2026-12-28 11:00:00',
          title: '台積電法說會延期',
          description: '台積電1/21法說會登場',
        },
      ],
      '2330',
      { today: day2 }
    )
    expect(descConflict).toHaveLength(1)
    expect(descConflict[0].action).toBe('notice')
    const afterDesc = projectMeetingsFromMentions(mergeMeetingMentions(seed, descConflict), {
      todayKey: '2026-12-28',
    })
    expect(afterDesc.map((e) => e.date)).toEqual(['2027-01-14'])
    expect(afterDesc[0].meetingChangeNotice?.title).toBe('台積電法說會延期')

    // 3. Browser cached event has reminder, server refresh omits reminder -> cached reminder survives
    const cachedWithNotice = normalizeEventRecord({
      id: 'finmind-news-2330-earnings-2027-01-14-cached',
      date: '2027-01-14',
      eventDate: '2027-01-14',
      type: 'earnings',
      eventType: 'earnings',
      source: 'finmind-news',
      title: '台積電(2330) 法說會',
      stocks: ['2330'],
      status: 'pending',
      pred: 'neutral',
      meetingChangeNotice: {
        newsDate: '2026-12-28',
        newsAt: '2026-12-28 10:00:00',
        title: '台積電法說會延期',
        link: 'https://example.com/notice',
      },
    })
    const serverWithoutNotice = normalizeEventRecord({
      id: 'finmind-news-2330-earnings-2027-01-14-server',
      date: '2027-01-14',
      eventDate: '2027-01-14',
      type: 'earnings',
      eventType: 'earnings',
      source: 'finmind-news',
      title: '台積電(2330) 法說會',
      stocks: ['2330'],
      status: 'pending',
      pred: 'neutral',
    })
    const preserved = mergeCalendarEvents([cachedWithNotice], [serverWithoutNotice])
    expect(preserved).toHaveLength(1)
    expect(preserved[0].meetingChangeNotice).toEqual(cachedWithNotice.meetingChangeNotice)

    // 4. Loop over every change word/form in the unified table
    const everyChangePhrase = [
      '改期',
      '延期',
      '延後',
      '延至',
      '延到',
      '推遲',
      '順延',
      '移至1/21',
      '移到1/21',
      '挪至1/21',
      '挪到1/21',
      '調整為1/21',
      '改到',
      '改至',
      '改訂',
      '改為',
      '變更',
      '取消',
      '喊卡',
      '暫緩',
      '停辦',
      '停開',
      '提前至1/21',
      '提前到1/21',
      '提前於1/21',
      '提前在1/21',
      '提前舉行',
      '提前召開',
      '提前1/21',
      '提前 1/21',
      '改1/21',
      '改在1/21',
      '改於1/21',
    ]
    for (const phrase of everyChangePhrase) {
      const title = `台積電1/14法說會${phrase}`
      const m = extractMeetingMentionsFromNewsRows(
        [{ date: '2026-12-28 10:00:00', title }],
        '2330',
        { today: day2 }
      )
      expect(m, phrase).toHaveLength(1)
      expect(m[0].action, phrase).toBe('notice')
      const projected = projectMeetingsFromMentions(mergeMeetingMentions(seed, m), {
        todayKey: '2026-12-28',
      })
      expect(
        projected.map((e) => e.date),
        phrase
      ).toEqual(['2027-01-14'])
      expect(projected[0].meetingChangeNotice?.title, phrase).toBe(title)
    }
  })

  it('Fix 9: refines 提前, 改, and date-requiring change words (including year-qualified dates)', () => {
    const day1 = new Date('2026-12-20T16:10:00+08:00')
    const day2 = new Date('2026-12-28T16:10:00+08:00')
    const day3 = new Date('2026-12-30T16:10:00+08:00')
    const seed = extractMeetingMentionsFromNewsRows(
      [{ date: '2026-12-20 09:00:00', title: '台積電1/14法說會登場' }],
      '2330',
      { today: day1 }
    )
    const realNotice = extractMeetingMentionsFromNewsRows(
      [{ date: '2026-12-28 10:00:00', title: '台積電1/14法說會延後至1/21' }],
      '2330',
      { today: day2 }
    )

    const positiveTitles = [
      '台積電1/14法說會提前一周',
      '台積電1/14法說會提前登場',
      '台積電1/14法說會提前舉辦',
      '台積電1/14法說會提前為1/10',
      '台積電1/14法說會提前',
      '台積電1/14法說會改 1/21',
      '台積電1/14法說會改 2027/1/21',
      '台積電1/14法說會改 2027年1月21日',
      '台積電1/14法說會移至1/21',
      '台積電1/14法說會移至 2027/1/21',
      '台積電1/14法說會移到1/21',
      '台積電1/14法說會挪至1/21',
      '台積電1/14法說會挪到1/21',
      '台積電1/14法說會調整為1/21',
      '台積電1/14法說會調整為 2027年1月21日',
    ]
    for (const title of positiveTitles) {
      const m = extractMeetingMentionsFromNewsRows(
        [{ date: '2026-12-28 10:00:00', title }],
        '2330',
        { today: day2 }
      )
      expect(m, title).toHaveLength(1)
      expect(m[0].action, title).toBe('notice')
      expect(projectMeetingsFromMentions(m, { todayKey: '2026-12-28' }), title).toEqual([])
    }

    const datedNegatives = [
      '台積電1/14法說會登場 外資目標價調整為1500元',
      '台積電1/14法說會登場 產能移至美國',
      '台積電1/14法說會登場 改2奈米擴產',
    ]
    for (const title of datedNegatives) {
      const m = extractMeetingMentionsFromNewsRows(
        [{ date: '2026-12-28 10:00:00', title }],
        '2330',
        { today: day2 }
      )
      expect(m, title).toHaveLength(1)
      expect(m[0].action, title).toBeUndefined()
      expect(m[0].meetingDate, title).toBe('2027-01-14')
    }

    const undatedNegatives = [
      '台積電法說會前夕提前卡位',
      '台積電法說會前夕提前布局',
      '台積電法說會前夕提前拉貨',
      '台積電法說會改2奈米擴產',
    ]
    for (const title of undatedNegatives) {
      const falseRow = extractMeetingMentionsFromNewsRows(
        [{ date: '2026-12-30 10:00:00', title }],
        '2330',
        { today: day3 }
      )
      expect(falseRow, title).toEqual([])
      const projected = projectMeetingsFromMentions(
        mergeMeetingMentions(mergeMeetingMentions(seed, realNotice), falseRow),
        { todayKey: '2026-12-30' }
      )
      expect(projected[0].meetingChangeNotice?.title, title).toBe('台積電1/14法說會延後至1/21')
    }
  })

  it('PD-84: resolves yearless meeting dates to the nearest year (future on tie), respects Taipei timezone, and prunes bogus persisted mentions', async () => {
    expect(MEETING_RETENTION_PAST_DAYS).toBe(30)
    expect(MEETING_LOOKAHEAD_DAYS).toBe(180)

    const resolveDate = (newsDate, title) => {
      const mentions = extractMeetingMentionsFromNewsRows(
        [{ date: newsDate, title, link: 'https://example.com/n' }],
        '2330',
        { today: new Date('2027-01-05T12:00:00+08:00') }
      )
      return mentions[0]?.meetingDate ?? null
    }

    // Brief's three core cases
    expect(resolveDate('2026-08-20 10:00:00', '台積電7月16日法說會重點整理')).toBe('2026-07-16')
    expect(resolveDate('2027-01-05 10:00:00', '台積電12月29日法說會')).toBe('2026-12-29')
    expect(resolveDate('2026-12-28 10:00:00', '台積電1月14日法說會')).toBe('2027-01-14')

    // Year-boundary cases
    expect(resolveDate('2026-12-31 10:00:00', '台積電1月2日法說會')).toBe('2027-01-02')
    expect(resolveDate('2027-01-01 10:00:00', '台積電12月31日法說會')).toBe('2026-12-31')

    // Leap day must never throw (2027-02-20 picks 2028-02-29; 2026-02-20 has no leap year in [2025,2026,2027])
    expect(() => resolveDate('2027-02-20 10:00:00', '台積電2月29日法說會')).not.toThrow()
    expect(resolveDate('2027-02-20 10:00:00', '台積電2月29日法說會')).toBe('2028-02-29')
    expect(resolveDate('2027-02-20 10:00:00', '台積電2028年2月29日法說會')).toBe('2028-02-29')
    expect(() => resolveDate('2026-02-20 10:00:00', '台積電2月29日法說會')).not.toThrow()
    expect(resolveDate('2026-02-20 10:00:00', '台積電2月29日法說會')).toBeNull()

    // Exact tie picks future (2028-01-01 -> 2027-07-02 is -183d, 2028-07-02 is +183d)
    expect(resolveDate('2028-01-01 10:00:00', '台積電7月2日法說會')).toBe('2028-07-02')

    // Taipei timezone: 2027-01-01 00:30+08:00 (= 2026-12-31T16:30:00Z) belongs to 2027-01-01
    // From 2027-01-01: 2027-07-02 is 182d vs 2026-07-02 is 183d -> 2027-07-02
    // From UTC 2026-12-31: 2026-07-02 would be 182d vs 2027-07-02 is 183d -> wrong 2026-07-02
    expect(resolveDate('2027-01-01T00:30:00+08:00', '台積電7月2日法說會登場')).toBe('2027-07-02')
    expect(resolveDate('2026-12-31T16:30:00Z', '台積電7月2日法說會登場')).toBe('2027-07-02')
    expect(resolveDate('2027-01-01 00:30:00', '台積電7月2日法說會登場')).toBe('2027-07-02')
    expect(resolveDate('2026-12-31T16:30:00Z', '台積電12月31日法說會登場')).toBe('2026-12-31')
  })

  it('PD-84 R1-2: parses meeting dates consistently on fresh extraction and preserves stored mentions verbatim on readback', () => {
    const newsAt = '2026-12-30 10:00:00'
    const storedMeetingDate = '2027-07-30'
    const today = new Date('2026-12-30T12:00:00+08:00')
    const todayKey = '2027-02-01'

    // 1. All 6 headlines from review-1.md 代跑 B — fresh extraction parses correctly,
    // while readback preserves whatever meetingDate was persisted without recomputing.
    const reviewCases = [
      { text: '明年7月30日法說會', expectedDate: '2027-07-30', expectedVisible: 1 },
      { text: '2027年7月30日法說會', expectedDate: '2027-07-30', expectedVisible: 1 },
      { text: '116年7月30日法說會', expectedDate: '2027-07-30', expectedVisible: 1 },
      { text: '2027/7月30日法說會', expectedDate: '2027-07-30', expectedVisible: 1 },
      { text: '116/7月30日法說會', expectedDate: '2027-07-30', expectedVisible: 1 },
      { text: '7月30日法說會', expectedDate: '2026-07-30', expectedVisible: 0 },
    ]
    for (const { text, expectedDate, expectedVisible } of reviewCases) {
      const title = `台積電${text}`
      const fresh = extractMeetingMentionsFromNewsRows(
        [{ title, date: newsAt, link: 'https://example.com/n' }],
        '2330',
        { today }
      )
      expect(fresh[0]?.meetingDate ?? null, `fresh ${title}`).toBe(expectedDate)
      expect(
        evaluateMeetingMentions(fresh, { todayKey }).events,
        `fresh visible ${title}`
      ).toHaveLength(expectedVisible)

      const stored = normalizeMeetingMention({
        code: '2330',
        kind: 'conference',
        title,
        newsAt,
        meetingDate: storedMeetingDate,
        link: 'https://example.com/n',
      })
      expect(stored?.meetingDate ?? null, `stored preserved ${title}`).toBe(storedMeetingDate)
    }

    // 2. readMeetingMentions preserves stored meetingDate verbatim (no readback recomputation)
    const bogusYearless = {
      code: '2330',
      kind: 'conference',
      title: '台積電7月30日法說會',
      newsAt,
      meetingDate: storedMeetingDate,
      link: 'https://example.com/stored-verbatim',
    }
    const readBack = readMeetingMentions({ meetingMentions: [bogusYearless] })
    expect(readBack).toHaveLength(1)
    expect(readBack[0].meetingDate).toBe(storedMeetingDate)

    // 3. Fresh quarter-year text does NOT produce a bogus next-year meeting date
    const freshQuarter = extractMeetingMentionsFromNewsRows(
      [{ title: '台積電2026年第二季 7月30日法說會', date: newsAt, link: 'https://example.com/q2' }],
      '2330',
      { today }
    )
    expect(freshQuarter[0]?.meetingDate).toBe('2026-07-30')
    expect(evaluateMeetingMentions(freshQuarter, { todayKey })).toEqual({
      events: [],
      retainedMentions: [],
    })

    // 4. Annual shareholder and extraordinary shareholder meetings on fresh extraction
    const agmYearless = extractMeetingMentionsFromNewsRows(
      [{ title: '鴻海7月30日股東常會', date: newsAt, link: 'https://example.com/agm-fix' }],
      '2317',
      { today }
    )
    expect(agmYearless[0]?.meetingDate).toBe('2026-07-30')
    expect(evaluateMeetingMentions(agmYearless, { todayKey }).events).toHaveLength(0)

    const agmNextYear = extractMeetingMentionsFromNewsRows(
      [{ title: '鴻海明年7月30日股東常會', date: newsAt, link: 'https://example.com/agm-keep' }],
      '2317',
      { today }
    )
    expect(agmNextYear[0]?.meetingDate).toBe('2027-07-30')
    expect(evaluateMeetingMentions(agmNextYear, { todayKey }).events).toHaveLength(1)

    const egmYearless = extractMeetingMentionsFromNewsRows(
      [{ title: '聯發科7月30日股東臨時會', date: newsAt, link: 'https://example.com/egm-fix' }],
      '2454',
      { today }
    )
    expect(egmYearless[0]?.meetingDate).toBe('2026-07-30')
    expect(evaluateMeetingMentions(egmYearless, { todayKey }).events).toHaveLength(0)

    const egmRoc = extractMeetingMentionsFromNewsRows(
      [
        {
          title: '聯發科116/7月30日股東臨時會',
          date: newsAt,
          link: 'https://example.com/egm-keep',
        },
      ],
      '2454',
      { today }
    )
    expect(egmRoc[0]?.meetingDate).toBe('2027-07-30')
    expect(evaluateMeetingMentions(egmRoc, { todayKey }).events).toHaveLength(1)
  })

  it('PD-84 R1-1: recognizes 明年/今年/去年 directly before meeting dates and ignores non-date uses', () => {
    const resolveFresh = (newsDate, title) =>
      resolveMeetingDateForCompany({
        code: '2330',
        kind: 'conference',
        title,
        anchorDate: newsDate,
      })

    // 2026-12-30: explicit relative year directly before date
    expect(resolveFresh('2026-12-30 10:00:00', '台積電明年7月30日法說會')).toBe('2027-07-30')
    expect(resolveFresh('2026-12-30 10:00:00', '台積電明年的7月30日法說會')).toBe('2027-07-30')
    expect(resolveFresh('2026-12-30 10:00:00', '台積電 明年 的 7/30 法說會')).toBe('2027-07-30')
    expect(resolveFresh('2026-12-30 10:00:00', '台積電今年12月30日法說會')).toBe('2026-12-30')

    // Explicit 今年 / 去年 overrides nearest-year heuristic
    expect(resolveFresh('2026-01-05 10:00:00', '台積電今年12月30日法說會')).toBe('2026-12-30')
    expect(resolveFresh('2027-08-20 10:00:00', '台積電去年12月29日法說會')).toBe('2026-12-29')

    // Non-date uses of 明年 / 去年 must NOT shift the meeting date
    expect(resolveFresh('2027-01-05 10:00:00', '台積電去年12月29日法說會')).toBe('2026-12-29')
    expect(resolveFresh('2027-01-05 10:00:00', '明年展望 台積電1月14日法說會')).toBe('2027-01-14')
    expect(resolveFresh('2027-01-05 10:00:00', '去年同期 台積電1月14日法說會')).toBe('2027-01-14')
    expect(resolveFresh('2027-01-05 10:00:00', '台積電法說會談明年展望，1月14日登場')).toBe(
      '2027-01-14'
    )
    expect(resolveFresh('2027-01-05 10:00:00', '台積電法說會較去年同期增，1月14日登場')).toBe(
      '2027-01-14'
    )

    // Quarter-year mention before a date does not override the meeting year
    expect(resolveFresh('2027-01-20 10:00:00', '台積電2026年第四季法說會 2月20日')).toBe(
      '2027-02-20'
    )

    // Taipei timezone anchor for relative years (2026-12-31T16:30:00Z === 2027-01-01 00:30+08:00)
    expect(resolveFresh('2026-12-31T16:30:00Z', '台積電今年7月30日法說會')).toBe('2027-07-30')
    expect(resolveFresh('2026-12-31T16:30:00Z', '台積電去年12月29日法說會')).toBe('2026-12-29')
  })

  it('PD-84 R2-1: does not emit meetingDateRecomputedCount in daily collection stats', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const runToday = new Date('2027-02-01T16:10:00+08:00')
    vi.setSystemTime(runToday)
    queryFinMindDataset.mockResolvedValue([])

    const run = await runDailyEventsJob({
      stockCodes: ['2330'],
      previousSnapshot: {
        generatedAt: '2027-01-31T08:10:00.000Z',
        stockCodes: ['2330'],
        meetingParserVersion: MEETING_PARSER_VERSION,
        meetingNewsCursorByCode: { 2330: '2027-01-31' },
        meetingMentions: [],
        events: [],
        sourceStatus: { 'twse-ex-rights': { status: 'ok', count: 0 } },
      },
      today: runToday,
      dataDir: tempDir,
      blobToken: '',
    })
    expect(run.status).toBe(200)
    expect('meetingDateRecomputedCount' in run.body).toBe(false)

    const stored = await readDailyEventsSnapshot()
    expect('meetingDateRecomputedCount' in stored.stats).toBe(false)
  })

  it('PD-84 R2-3: prefers explicit/relative year in detail when title only has month/day, keeps title otherwise', () => {
    const resolve = (anchorDate, title, detail = '') =>
      resolveMeetingDateForCompany({
        code: '2882',
        kind: 'conference',
        title,
        detail,
        anchorDate,
      })

    const extract = (date, title, description = '') =>
      extractMeetingMentionsFromNewsRows(
        [{ date, title, description, link: 'https://example.com/r2-3' }],
        '2882',
        { today: new Date('2026-12-30T12:00:00+08:00') }
      )[0]?.meetingDate ?? null

    // 1. Exact restored 2882 case: yearless title + Western AD year in detail (no company name in detail)
    expect(
      resolve('2026-12-30 10:00:00', '國泰金7月30日法說會登場', '預計 2027/07/30 召開法人說明會')
    ).toBe('2027-07-30')
    expect(
      extract('2026-12-30 10:00:00', '國泰金7月30日法說會登場', '預計 2027/07/30 召開法人說明會')
    ).toBe('2027-07-30')

    // 2. ROC year in detail
    expect(
      resolve(
        '2026-12-30 10:00:00',
        '國泰金7月30日法說會登場',
        '預計 116 年 7 月 30 日召開法人說明會'
      )
    ).toBe('2027-07-30')
    expect(
      extract(
        '2026-12-30 10:00:00',
        '國泰金7月30日法說會登場',
        '預計 116 年 7 月 30 日召開法人說明會'
      )
    ).toBe('2027-07-30')

    // 3. Relative years in detail (明年, 今年, 去年)
    expect(resolve('2026-12-30 10:00:00', '國泰金7月30日法說會登場', '預計明年7月30日召開')).toBe(
      '2027-07-30'
    )
    expect(resolve('2026-01-05 10:00:00', '國泰金12月30日法說會登場', '預計今年12月30日召開')).toBe(
      '2026-12-30'
    )
    expect(
      resolve('2027-08-20 10:00:00', '國泰金12月29日法說會登場', '回顧去年12月29日法說會')
    ).toBe('2026-12-29')

    // 4. Different month/day in detail -> keep title's nearest-year result
    expect(
      resolve('2026-12-30 10:00:00', '國泰金7月30日法說會登場', '2027/08/15 財報公布，法說會重點')
    ).toBe('2026-07-30')

    // 5. Explicit/relative year in title + different year in detail -> keep title
    expect(
      resolve(
        '2026-12-30 10:00:00',
        '國泰金2026年7月30日法說會登場',
        '預計 2027/07/30 召開法人說明會'
      )
    ).toBe('2026-07-30')
    expect(
      resolve('2026-12-30 10:00:00', '國泰金明年7月30日法說會登場', '回顧 2026/07/30 法說會')
    ).toBe('2027-07-30')

    // 6. Conflicting explicit years for same month/day in detail -> keep title
    expect(
      resolve('2026-12-30 10:00:00', '國泰金7月30日法說會登場', '去年7月30日與明年7月30日對照')
    ).toBe('2026-07-30')
  })

  it('PD-84 R2-2: backfills 14 days on missing or mismatched meetingParserVersion using restored bc5b2c7 inputs', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const runToday = new Date('2027-01-04T16:10:00+08:00')
    vi.setSystemTime(runToday)

    // Restored verbatim inputs from bc5b2c7:tests/api/dailyEventsMeetings.test.js:1805-1846
    const seededMentions = [
      {
        code: '2330',
        kind: 'conference',
        meetingDate: '2027-07-30',
        newsAt: '2026-12-30 10:00:00',
        title: '台積電7月30日法說會重點整理',
        link: 'https://example.com/bad-yearless',
      },
      {
        code: '2454',
        kind: 'conference',
        meetingDate: '2027-07-30',
        newsAt: '2026-12-30 10:00:00',
        title: '聯發科 2027 年 7 月 30 日法說會登場',
        link: 'https://example.com/good-ad',
      },
      {
        code: '2317',
        kind: 'conference',
        meetingDate: '2027-07-30',
        newsAt: '2026-12-30 10:00:00',
        title: '鴻海 116 年 7 月 30 日法說會登場',
        link: 'https://example.com/good-roc',
      },
      {
        code: '2882',
        kind: 'conference',
        meetingDate: '2027-07-30',
        newsAt: '2026-12-30 10:00:00',
        title: '國泰金7月30日法說會登場',
        detail: '預計 2027/07/30 召開法人說明會',
        link: 'https://example.com/good-detail',
      },
      {
        code: '2027',
        kind: 'conference',
        meetingDate: '2027-07-30',
        newsAt: '2026-12-30 10:00:00',
        title: '大成鋼(2027)創10年新高 7月30日法說會',
        link: 'https://example.com/bad-stock-code',
      },
    ]

    const newsByCode = Object.fromEntries(
      seededMentions.map((m) => [
        m.code,
        [
          {
            date: m.newsAt,
            title: m.title,
            ...(m.detail ? { description: m.detail } : {}),
            link: m.link,
          },
        ],
      ])
    )
    const stockCodes = ['2330', '2454', '2317', '2882', '2027']
    const cursors = {
      2330: '2027-01-03',
      2454: '2027-01-03',
      2317: '2027-01-03',
      2882: '2027-01-03',
      2027: '2027-01-03',
    }

    for (const versionField of [{}, { meetingParserVersion: 1 }]) {
      queryFinMindDataset.mockReset()
      queryFinMindDataset.mockImplementation(async (dataset, { code, startDate }) => {
        if (dataset === 'news' && startDate === '2026-12-30') {
          return newsByCode[code] || []
        }
        return []
      })

      const previousSnapshot = {
        generatedAt: '2027-01-03T08:10:00.000Z',
        stockCodes,
        ...versionField,
        meetingNewsCursorByCode: cursors,
        meetingMentions: seededMentions,
        events: [],
        sourceStatus: { 'twse-ex-rights': { status: 'ok', count: 0 } },
      }

      const run = await runDailyEventsJob({
        stockCodes,
        previousSnapshot,
        today: runToday,
        dataDir: tempDir,
        blobToken: '',
      })
      expect(run.status).toBe(200)

      const newsCalls = queryFinMindDataset.mock.calls.filter(([ds]) => ds === 'news')
      expect(newsCalls).toHaveLength(stockCodes.length * 14)
      for (const code of stockCodes) {
        const datesForCode = newsCalls
          .filter(([, params]) => params.code === code)
          .map(([, params]) => params.startDate)
          .sort()
        expect(datesForCode).toHaveLength(14)
        expect(datesForCode[0]).toBe('2026-12-22')
        expect(datesForCode[13]).toBe('2027-01-04')
      }

      const stored = await readDailyEventsSnapshot()
      expect(stored.meetingParserVersion).toBe(MEETING_PARSER_VERSION)
      // Old unversioned 2330 (re-parsed to 2026-07-30, pruned) and 2027 大成鋼
      // (discarded by backfill; fresh parser emits no 2027-07-30 mention) are gone;
      // 2317 (ROC), 2454 (AD), and 2882 (explicit detail year) remain.
      expect(stored.meetingMentions.map((m) => m.code)).toEqual(['2317', '2454', '2882'])
      const projectedCodes = evaluateMeetingMentions(stored.meetingMentions, {
        todayKey: '2027-02-01',
      })
        .events.filter((e) => e.source === 'finmind-news' && e.date === '2027-07-30')
        .flatMap((e) => e.stocks)
        .sort()
      expect(projectedCodes).toEqual(['2317', '2454', '2882'])
    }
  })

  it('PD-84 R2-2: skips backfill and preserves mentions verbatim when meetingParserVersion matches', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const runToday = new Date('2027-01-05T16:10:00+08:00')
    vi.setSystemTime(runToday)
    const seededMention = {
      code: '2330',
      kind: 'conference',
      meetingDate: '2027-07-30',
      newsAt: '2026-12-30 10:00:00',
      title: '台積電7月30日法說會',
      link: 'https://example.com/v2-preserved',
    }
    queryFinMindDataset.mockResolvedValue([])

    const run = await runDailyEventsJob({
      stockCodes: ['2330'],
      previousSnapshot: {
        generatedAt: '2027-01-04T08:10:00.000Z',
        stockCodes: ['2330'],
        meetingParserVersion: MEETING_PARSER_VERSION,
        meetingNewsCursorByCode: { 2330: '2027-01-04' },
        meetingMentions: [seededMention],
        events: [],
        sourceStatus: { 'twse-ex-rights': { status: 'ok', count: 0 } },
      },
      today: runToday,
      dataDir: tempDir,
      blobToken: '',
    })
    expect(run.status).toBe(200)

    const newsDates = queryFinMindDataset.mock.calls
      .filter(([ds]) => ds === 'news')
      .map(([, params]) => params.startDate)
      .sort()
    expect(newsDates).toEqual(['2027-01-04', '2027-01-05'])

    const stored = await readDailyEventsSnapshot()
    expect(stored.meetingParserVersion).toBe(MEETING_PARSER_VERSION)
    expect(stored.meetingMentions).toEqual([seededMention])
  })

  it('PD-84 R2-2: writes meetingParserVersion on partial backfill failure so only the failed stock retries 14 days next day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const day1 = new Date('2027-01-04T16:10:00+08:00')
    vi.setSystemTime(day1)

    queryFinMindDataset.mockImplementation(async (dataset, { code, startDate }) => {
      if (dataset !== 'news') return []
      if (code === '2454' && startDate === '2026-12-30') {
        throw new Error('FinMind timeout for 2454')
      }
      if (code === '2330' && startDate === '2026-12-28') {
        return [
          {
            date: '2026-12-28 10:00:00',
            title: '台積電1月14日法說會登場',
            link: 'https://example.com/2330-ok',
          },
        ]
      }
      return []
    })

    const run1 = await runDailyEventsJob({
      stockCodes: ['2330', '2454'],
      previousSnapshot: {
        generatedAt: '2027-01-03T08:10:00.000Z',
        stockCodes: ['2330', '2454'],
        meetingNewsCursorByCode: { 2330: '2027-01-03', 2454: '2027-01-03' },
        meetingMentions: [],
        events: [],
        sourceStatus: { 'twse-ex-rights': { status: 'ok', count: 0 } },
      },
      today: day1,
      dataDir: tempDir,
      blobToken: '',
    })
    expect(run1.status).toBe(200)

    const saved1 = await readDailyEventsSnapshot()
    expect(saved1.meetingParserVersion).toBe(MEETING_PARSER_VERSION)
    expect(saved1.meetingNewsCursorByCode['2330']).toBe('2027-01-04')
    expect(saved1.meetingNewsCursorByCode['2454']).toBeUndefined()
    expect(saved1.meetingMentions.map((m) => `${m.code}:${m.meetingDate}`)).toEqual([
      '2330:2027-01-14',
    ])

    const day2 = new Date('2027-01-05T16:10:00+08:00')
    vi.setSystemTime(day2)
    queryFinMindDataset.mockReset()
    queryFinMindDataset.mockImplementation(async (dataset, { code, startDate }) => {
      if (dataset === 'news' && code === '2454' && startDate === '2026-12-30') {
        return [
          {
            date: '2026-12-30 10:00:00',
            title: '聯發科1月20日法說會登場',
            link: 'https://example.com/2454-retry-ok',
          },
        ]
      }
      return []
    })

    const run2 = await runDailyEventsJob({
      stockCodes: ['2330', '2454'],
      today: day2,
      dataDir: tempDir,
      blobToken: '',
    })
    expect(run2.status).toBe(200)

    const day2Calls = queryFinMindDataset.mock.calls.filter(([ds]) => ds === 'news')
    const dates2330 = day2Calls
      .filter(([, params]) => params.code === '2330')
      .map(([, params]) => params.startDate)
      .sort()
    const dates2454 = day2Calls
      .filter(([, params]) => params.code === '2454')
      .map(([, params]) => params.startDate)
      .sort()
    expect(dates2330).toEqual(['2027-01-04', '2027-01-05'])
    expect(dates2454).toHaveLength(14)
    expect(dates2454[0]).toBe('2026-12-23')
    expect(dates2454[13]).toBe('2027-01-05')

    const saved2 = await readDailyEventsSnapshot()
    expect(saved2.meetingParserVersion).toBe(MEETING_PARSER_VERSION)
    expect(saved2.meetingNewsCursorByCode['2330']).toBe('2027-01-05')
    expect(saved2.meetingNewsCursorByCode['2454']).toBe('2027-01-05')
    expect(saved2.meetingMentions.map((m) => `${m.code}:${m.meetingDate}`).sort()).toEqual([
      '2330:2027-01-14',
      '2454:2027-01-20',
    ])
  })

  it('PD-84 R2-2: fast=1 events page keeps displaying meetings from an unversioned snapshot', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2027-01-02T10:00:00+08:00'))
    const snapDir = path.join(tempDir, 'daily-events')
    await fs.mkdir(snapDir, { recursive: true })
    await fs.writeFile(
      path.join(snapDir, 'latest.json'),
      JSON.stringify({
        generatedAt: '2026-12-30T08:10:00.000Z',
        stockCodes: ['2330'],
        meetingMentions: [
          {
            code: '2330',
            kind: 'conference',
            meetingDate: '2027-01-14',
            newsAt: '2026-12-28 10:00:00',
            title: '台積電1月14日法說會登場',
            link: 'https://example.com/unversioned-visible',
          },
        ],
        events: [],
        sourceStatus: {
          'twse-ex-rights': { status: 'ok', count: 0 },
          'finmind-news': { status: 'ok', count: 1 },
          mops: { status: 'not_checked', count: 0 },
        },
      }),
      'utf8'
    )
    queryFinMindDataset.mockResolvedValue([])

    const res = createMockRes()
    await eventCalendarHandler(
      { method: 'GET', query: { codes: '2330', range: '60', fast: '1' } },
      res
    )
    expect(res.statusCode).toBe(200)
    expect(res.payload.dailySnapshot.hasMeetingMentions).toBe(true)
    const found = res.payload.events.filter(
      (event) => event.source === 'finmind-news' && event.date === '2027-01-14'
    )
    expect(found).toHaveLength(1)
    expect(found[0].title).toBe('台積電(2330) 法說會')
  })
})
