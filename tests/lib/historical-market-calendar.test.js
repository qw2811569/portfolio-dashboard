// @ts-check
import { describe, it, expect, vi } from 'vitest'
import { readFileSync, mkdtempSync, cpSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  hasCalendarCoverage,
  classifyMarketDate,
  MARKET_CALENDAR_COVERAGE,
  MARKET_CALENDAR_RECORDS,
  MARKET_CALENDAR_SOURCES,
  TAIWAN_MARKET_HOLIDAYS,
  isMarketHoliday,
} from '../../src/lib/twse-holidays.js'
import {
  isTradingDay,
  resolveLastTradingDayKey,
  computeTradingDayLag,
  countTradingDaysBetween,
  isMarketDateFallback,
} from '../../src/lib/market.js'
import {
  parseAnnualSource,
  loadCalendarEvidence,
} from '../../scripts/lib/market-calendar-source.mjs'
import {
  checkCalendarEvidence,
  checkCalendarRollover,
  taipeiDay,
} from '../../scripts/check-historical-market-calendar.mjs'
const raw = (source, year) =>
  readFileSync(`config/market-calendar/raw/${source}-${year}.body`, 'utf8')
const fixture = JSON.parse(readFileSync('config/market-calendar/2026-compatibility.json', 'utf8'))
const E = ['2026-10-23']
const shift = (day, n) => {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
function check2026Parity(calendar, market, dates) {
  const expected = new Set(dates)
  const trades = (day) =>
    ![0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay()) && !expected.has(day)
  let dayCount = 0
  for (let day = '2026-01-01'; day <= '2026-12-31'; day = shift(day, 1)) {
    const trading = trades(day)
    if (day !== '2026-01-01' && trading) dayCount += 1
    let previous = day
    while (!trades(previous)) previous = shift(previous, -1)
    expect(market.isTradingDay(day), day).toBe(trading)
    expect(market.resolveLastTradingDayKey(day), day).toBe(previous)
    expect(calendar.isMarketHoliday(day), day).toBe(expected.has(day))
    // Daily parity + cumulative counts prove every interval by subtraction.
    for (const [start, count] of [
      ['2026-01-01', dayCount],
      [shift(day, -1), Number(trading)],
    ]) {
      expect(market.countTradingDaysBetween(start, day), `${start}/${day}`).toBe(count)
      expect(market.isMarketDateFallback(start, day)).toBe(start < day && trading)
      expect(market.computeTradingDayLag(start, day)).toBe(trading ? count : 0)
    }
  }
}

describe('#1327 official historical calendar', () => {
  it.each([
    '2021-03-01',
    '2022-05-02',
    '2023-01-20',
    '2024-02-08',
    '2025-09-29',
    '2026-10-09',
    '2027-04-30',
  ])('historical official closure %s has both market refs', (day) => {
    expect(classifyMarketDate(day).status).toBe('closed')
    expect(classifyMarketDate(day).refs).toHaveLength(2)
    expect(isMarketHoliday(day)).toBe(true)
    expect(isTradingDay(day)).toBe(false)
  })
  it.each([
    '2021-02-08',
    '2022-01-27',
    '2023-01-18',
    '2024-02-06',
    '2025-01-23',
    '2026-02-12',
    '2027-02-02',
  ])('settlement-only %s is separately classified and never trading', (day) => {
    expect(classifyMarketDate(day).status).toBe('settlement-only')
    expect(isTradingDay(day)).toBe(false)
  })
  it.each([
    '2020-12-31',
    '2020-12-26',
    '2028-01-01',
    '2028-01-03',
    '2026-02-30',
    '',
    null,
    true,
    ['2026-01-01'],
    new Date(),
  ])('invalid/outside coverage %s remains unknown', (day) => {
    expect(hasCalendarCoverage(day)).toBe(false)
    expect(classifyMarketDate(day)).toEqual({ status: 'unknown', refs: [] })
  })
  it('covers real leap day, identifies scheduled open without proving actual trading', () => {
    expect(hasCalendarCoverage('2024-02-29')).toBe(true)
    expect(classifyMarketDate('2026-06-17').status).toBe('scheduled-open')
    expect(classifyMarketDate('2026-06-20').status).toBe('closed')
    expect(MARKET_CALENDAR_COVERAGE).toMatchObject({
      from: '2021-01-01',
      through: '2027-12-31',
      unscheduledClosuresComplete: false,
    })
  })
  it('runtime calendar stays self-contained for fingerprint and copied worker releases', () => {
    const source = readFileSync('src/lib/twse-holidays.js', 'utf8')
    expect(source).not.toMatch(/^\s*(?:import\b|export\s+(?:\*|\{)[\s\S]*?\bfrom\s*['"])/m)
  })
  it('every official row has validated source references; full raw replay reproduces runtime', async () => {
    const evidence = loadCalendarEvidence()
    expect(evidence.years).toEqual([2021, 2022, 2023, 2024, 2025, 2026, 2027])
    expect(evidence.records).toEqual(MARKET_CALENDAR_RECORDS)
    expect(evidence.sources).toEqual(MARKET_CALENDAR_SOURCES)
    expect(MARKET_CALENDAR_RECORDS.length).toBe(173)
    await checkCalendarEvidence()
  })
  it('2026 runtime equals the pre-fix oracle plus only the literal emergency dates', () => {
    check2026Parity(
      { isMarketHoliday },
      {
        isTradingDay,
        resolveLastTradingDayKey,
        computeTradingDayLag,
        countTradingDaysBetween,
        isMarketDateFallback,
      },
      [...fixture.nonTradingWeekdays, ...E]
    )
    expect(isTradingDay('2028-01-03')).toBe(true) // compatibility only; coverage API says unknown
  }, 15000)
  it('removing the overlay restores the exact pre-fix oracle on every 2026 date', async () => {
    vi.resetModules()
    vi.doMock('../../src/lib/twse-holidays.js', async (importOriginal) => {
      const actual = await importOriginal()
      const { holidays: TAIWAN_MARKET_HOLIDAYS, ...api } = actual.buildMarketCalendar({
        records: actual.MARKET_CALENDAR_RECORDS,
        closures: [],
      })
      return { ...actual, ...api, TAIWAN_MARKET_HOLIDAYS }
    })
    try {
      check2026Parity(
        await import('../../src/lib/twse-holidays.js'),
        await import('../../src/lib/market.js'),
        fixture.nonTradingWeekdays
      )
    } finally {
      vi.doUnmock('../../src/lib/twse-holidays.js')
      vi.resetModules()
    }
  }, 15000)
  it('2026 holiday membership preserves legacy input coercion and iteration order', () => {
    const expected = [...fixture.nonTradingWeekdays, ...E]
    for (const day of ['2026-02-16', '2026-06-17', '2026-02-15', ...E]) {
      for (const value of [
        day,
        day.replaceAll('-', '/'),
        day.replaceAll('-', ''),
        ` ${day} `,
        [day],
        new Date(`${day}T00:00:00Z`),
        null,
        true,
      ])
        expect(isMarketHoliday(value)).toBe(expected.includes(String(value || '').trim()))
    }
    expect([...TAIWAN_MARKET_HOLIDAYS].filter((key) => key.startsWith('2026-'))).toEqual(expected)
  })
  it('2027 matches a hand transcription of both official tables on every day', () => {
    // Read by hand from the archived twse-2027.body and tpex-html-2027.body, not from the parser.
    const settlementOnly = ['2027-02-02', '2027-02-03']
    const closedWeekdays = [
      '2027-01-01',
      '2027-02-04',
      '2027-02-05',
      '2027-02-08',
      '2027-02-09',
      '2027-02-10',
      '2027-03-01',
      '2027-04-05',
      '2027-04-06',
      '2027-04-30',
      '2027-06-09',
      '2027-09-15',
      '2027-09-28',
      '2027-10-11',
      '2027-10-25',
      '2027-12-24',
      '2027-12-31',
    ]
    const closedWeekends = [
      '2027-02-06',
      '2027-02-07',
      '2027-02-28',
      '2027-04-04',
      '2027-05-01',
      '2027-10-10',
      '2027-12-25',
    ]
    const listedOpen = ['2027-01-04', '2027-02-01', '2027-02-11']
    const listed = new Set([...settlementOnly, ...closedWeekdays, ...closedWeekends, ...listedOpen])
    let trading = 0
    for (let day = '2027-01-01'; day <= '2027-12-31'; day = shift(day, 1)) {
      const weekend = [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay())
      const settlement = settlementOnly.includes(day)
      const closed = weekend || closedWeekdays.includes(day)
      expect(classifyMarketDate(day).status, day).toBe(
        settlement ? 'settlement-only' : closed ? 'closed' : 'scheduled-open'
      )
      expect(classifyMarketDate(day).refs, day).toHaveLength(listed.has(day) ? 2 : 0)
      expect(isTradingDay(day), day).toBe(!settlement && !closed)
      if (isTradingDay(day)) trading += 1
    }
    expect(trading).toBe(242) // 261 weekdays minus 17 closures and 2 settlement-only days
    expect(resolveLastTradingDayKey('2027-02-10')).toBe('2027-02-01')
    expect(resolveLastTradingDayKey('2027-12-31')).toBe('2027-12-30')
  })
  it('TWSE ambiguous last-trading label uses its note, not the label alone', () => {
    const rows = parseAnnualSource('twse', raw('twse', 2021), 2021)
    expect(rows.find((r) => r.date === '2021-02-05').status).toBe('open')
    expect(rows.find((r) => r.date === '2021-02-08').status).toBe('settlement-only')
  })
  it('TPEx stock calendar excludes earlier international-bond settlement dates and cross-year rows', () => {
    const rows = parseAnnualSource('tpex-html', raw('tpex-html', 2021), 2021)
    expect(rows.find((r) => r.date === '2021-02-05').status).toBe('open')
    expect(rows.some((r) => r.date === '2022-01-01')).toBe(false)
    expect(rows.find((r) => r.date === '2021-12-31').status).toBe('closed')
  })
  it("accepts next year's Jan1 make-up only under next year's name on Dec31, in both sources", () => {
    const label = '117年中華民國開國紀念日'
    for (const source of ['twse', 'tpex-html']) {
      const body = raw(source, 2027)
      expect(body.split(label)).toHaveLength(2)
      expect(
        parseAnnualSource(source, body, 2027).find((r) => r.date === '2027-12-31').status
      ).toBe('closed')
      for (const wrong of ['116年中華民國開國紀念日', '118年中華民國開國紀念日'])
        expect(() => parseAnnualSource(source, body.replace(label, wrong), 2027)).toThrow(
          /unknown row/
        )
      // The same name on any other listed date stays unknown.
      expect(() => parseAnnualSource(source, body.replace('行憲紀念日', label), 2027)).toThrow(
        /unknown row/
      )
    }
    // A make-up row must still say it is a day off.
    const twse = JSON.parse(raw('twse', 2027))
    twse.data.at(-1)[2] = '未識別的新說明'
    expect(() => parseAnnualSource('twse', JSON.stringify(twse), 2027)).toThrow(/unknown row/)
    expect(() =>
      parseAnnualSource(
        'tpex-html',
        raw('tpex-html', 2027).replace('於116年12月31日（星期五）補假1日。', ''),
        2027
      )
    ).toThrow(/unknown row/)
  })
  it('parser fails closed on wrong year, header drift, deleted stock-system row and wrong weekday', () => {
    expect(() => parseAnnualSource('twse', raw('twse', 2022), 2021)).toThrow(/year/)
    const changed = JSON.parse(raw('twse', 2021))
    changed.data[0][2] = '未識別的新說明'
    expect(() => parseAnnualSource('twse', JSON.stringify(changed), 2021)).toThrow(/unknown row/)
    const html = raw('tpex-html', 2021)
    expect(() =>
      parseAnnualSource('tpex-html', html.replace('紀念節日名稱', '未知欄位'), 2021)
    ).toThrow(/headers/)
    expect(() =>
      parseAnnualSource('tpex-html', html.replace('股票交易系統', '未知系統'), 2021)
    ).toThrow(/unknown row/)
    expect(() =>
      parseAnnualSource('tpex-html', html.replace('>五</td>', '>六</td>'), 2021)
    ).toThrow(/weekday/)
  })
  it('raw tampering, missing year and generated drift are rejected in a fresh root', async () => {
    const root = mkdtempSync(join(tmpdir(), 'p1-calendar-'))
    try {
      cpSync('config/market-calendar', join(root, 'config/market-calendar'), { recursive: true })
      cpSync('src/lib/twse-holidays.js', join(root, 'src/lib/twse-holidays.js'), {
        recursive: true,
      })
      await checkCalendarEvidence(root)
      const body = join(root, 'config/market-calendar/raw/twse-2021.body')
      writeFileSync(body, raw('twse', 2021) + ' ')
      expect(() => loadCalendarEvidence(root)).toThrow(/SHA/)
      writeFileSync(body, raw('twse', 2021))
      rmSync(join(root, 'config/market-calendar/raw/twse-2023.meta.json'))
      expect(() => loadCalendarEvidence(root)).toThrow()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
  it('annual gate is green until Nov30, red from Dec1 and after expiry; Taipei clock is used', () => {
    expect(() => checkCalendarRollover('2026-12-01')).not.toThrow()
    expect(() => checkCalendarRollover('2027-11-30')).not.toThrow()
    expect(() => checkCalendarRollover('2027-12-01')).toThrow(/expires/)
    expect(() => checkCalendarRollover('2028-01-01')).toThrow(/expires/)
    expect(() => checkCalendarRollover('2026-12-01', '2026-12-31')).toThrow(/expires/)
    expect(() => checkCalendarRollover('not-a-date')).toThrow(/invalid/)
    expect(taipeiDay(new Date('2026-11-30T16:00:00Z'))).toBe('2026-12-01')
  })
})
