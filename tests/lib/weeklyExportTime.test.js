import { afterEach, describe, expect, it } from 'vitest'
import {
  buildWeeklyPdfData,
  buildWeeklyPdfDefinition,
  formatWeeklyGeneratedAt,
} from '../../src/lib/weeklyPdfBuilder.js'
import {
  buildWeeklyReportFilename,
  formatWeeklyIsoStamp,
} from '../../src/lib/weeklyReportExport.js'

// check:weekly-export-time 直接跑這個檔（掛在 verify:local:static）。
// #1185（週報 W2）：PDF「產生時間」印 UTC 的 ISO 字串；檔名週次用執行環境的本地日期，台北週一凌晨在 UTC 環境
// 還是週日，會算成上一週。預期值都依台北日曆手算。

const generatedLine = (definition) =>
  definition.content.find(
    (node) => typeof node?.text === 'string' && node.text.startsWith('產生時間：')
  )?.text

const data = (now) =>
  buildWeeklyPdfData({
    portfolioName: '時間',
    holdings: [],
    newsEvents: [],
    isClosedEvent: () => false,
    now,
  })

describe('PDF 產生時間是台北日期與時分', () => {
  it.each([
    ['Date', new Date('2026-09-24T07:00:00Z'), '2026/09/24 15:00'],
    ['ISO，Z 結尾', '2026-09-24T07:00:00.000Z', '2026/09/24 15:00'],
    ['ISO，+08:00', '2026-09-24T15:00:00+08:00', '2026/09/24 15:00'],
    ['台北午夜後（UTC 還是前一天）', '2026-09-27T16:30:00Z', '2026/09/28 00:30'],
    ['台北早上 8 點前（UTC 還是前一天）', '2026-09-27T23:59:00Z', '2026/09/28 07:59'],
  ])('%s', (_, value, expected) => {
    expect(formatWeeklyGeneratedAt(value)).toBe(expected)
  })

  it.each([
    ['null（new Date 會當成 1970）', null],
    ['undefined', undefined],
    ['無效 Date（formatTaipeiDate 會換成現在）', new Date(Number.NaN)],
    ['只有日期', '2026-09-24'],
    ['沒有時區', '2026-09-24T15:00:00'],
    ['亂字串', 'yesterday'],
  ])('%s → 丟錯，不印假時間', (_, value) => {
    expect(() => formatWeeklyGeneratedAt(value)).toThrow(/產生時間需要有效的 Date/)
  })

  it('buildWeeklyPdfData → definition：產生時間行是台北時間，沒有 ISO 的 T／Z', () => {
    const line = generatedLine(buildWeeklyPdfDefinition(data(new Date('2026-09-27T16:30:00Z'))))
    expect(line).toBe('產生時間：2026/09/28 00:30')
  })

  it('直接傳給 definition 的值也會被格式化，無效就擋下', () => {
    const base = data(new Date('2026-09-24T07:00:00Z'))
    expect(
      generatedLine(buildWeeklyPdfDefinition({ ...base, generatedAt: '2026-09-24T07:00:00Z' }))
    ).toBe('產生時間：2026/09/24 15:00')
    expect(() => buildWeeklyPdfDefinition({ ...base, generatedAt: null })).toThrow(
      /產生時間需要有效的 Date/
    )
  })
})

describe('檔名週次照台北日曆，與執行環境的時區無關', () => {
  const savedTz = process.env.TZ
  afterEach(() => {
    if (savedTz === undefined) delete process.env.TZ
    else process.env.TZ = savedTz
  })

  it.each(['UTC', 'Asia/Taipei', 'America/Los_Angeles'])('TZ=%s', (tz) => {
    process.env.TZ = tz
    // 台北 2026-09-28(一) 00:30 是 ISO 第 40 週；UTC 還是 09-27 週日，舊寫法在 UTC／洛杉磯算成第 39 週
    expect(buildWeeklyReportFilename('pdf', new Date('2026-09-27T16:30:00Z'))).toBe(
      'jiucaivoice-weekly-2026-40.pdf'
    )
    // 台北 2027-01-04(一) 00:30 是 2027 年第 1 週；UTC 還是 2027-01-03 週日，舊寫法算成 2026 年第 53 週
    expect(formatWeeklyIsoStamp(new Date('2027-01-03T16:30:00Z'))).toBe('2027-01')
    // 台北 2026-09-27(日) 23:59 仍是第 39 週
    expect(formatWeeklyIsoStamp(new Date('2026-09-27T15:59:00Z'))).toBe('2026-39')
  })

  it('無效時間 → 丟錯，不靜默產生本週的檔名', () => {
    expect(() => formatWeeklyIsoStamp(new Date(Number.NaN))).toThrow(/檔名週次需要有效時間/)
  })
})

// R22 hostile boundary: regex shape plus Date.parse success must not turn an impossible
// calendar date into a different, plausible generation timestamp.
describe('hostile W2 timestamp boundaries', () => {
  it.each([
    ['non-leap February 29', '2026-02-29T07:00:00Z'],
    ['February 30', '2028-02-30T07:00:00+08:00'],
  ])('rejects %s instead of normalizing it', (_, value) => {
    expect(() => formatWeeklyGeneratedAt(value)).toThrow(/產生時間需要有效的 Date/)
  })

  it('accepts a real leap day in both input forms', () => {
    expect(formatWeeklyGeneratedAt('2028-02-29T07:00:00Z')).toBe('2028/02/29 15:00')
    expect(formatWeeklyGeneratedAt(new Date('2028-02-29T07:00:00Z'))).toBe('2028/02/29 15:00')
  })

  it.each([undefined, new Date(Number.NaN), '2026-09-24T15:00:00'])(
    'direct definition rejects an invalid or unzoned generatedAt: %s',
    (generatedAt) => {
      const base = data(new Date('2026-09-24T07:00:00Z'))
      expect(() => buildWeeklyPdfDefinition({ ...base, generatedAt })).toThrow(
        /產生時間需要有效的 Date/
      )
    }
  )

  it('producer rejects an invalid now before definition is built', () => {
    expect(() => data(new Date(Number.NaN))).toThrow(RangeError)
  })

  it('does not turn null into an epoch-based filename', () => {
    expect(() => formatWeeklyIsoStamp(null)).toThrow(/檔名週次需要有效時間/)
  })
})

// R24：Date.UTC 把 0–99 年當成 1900–1999，逐欄比對與檔名週次都會算錯。契約明訂只收 2000–9999 年的瞬間。
describe('時間輸入的年份範圍是 2000–9999', () => {
  it.each([
    ['0099 年的 ISO 字串', '0099-01-01T00:00:00Z'],
    ['0099 年的 Date', new Date('0099-01-01T00:00:00Z')],
    ['2000 年前一秒', '1999-12-31T23:59:59Z'],
    ['10000 年的 Date', new Date(Date.UTC(10000, 0, 1))],
  ])('%s → 兩個 consumer 都丟錯', (_, value) => {
    expect(() => formatWeeklyGeneratedAt(value)).toThrow(/產生時間需要有效的 Date/)
    expect(() => formatWeeklyIsoStamp(value)).toThrow(/檔名週次需要有效時間/)
  })

  it('2000-01-01T00:00Z 本身可以：台北 08:00，ISO 週次屬於 1999 年第 52 週', () => {
    expect(formatWeeklyGeneratedAt('2000-01-01T00:00:00Z')).toBe('2000/01/01 08:00')
    expect(formatWeeklyIsoStamp('2000-01-01T00:00:00Z')).toBe('1999-52')
  })
})
