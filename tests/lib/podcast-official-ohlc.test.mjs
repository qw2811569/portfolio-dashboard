import { describe, it, expect } from 'vitest'
import {
  fetchOfficialDailyOHLC,
  fetchOfficialOhlcBoundary,
  boundaryMonths,
  isValidYyyyMm01,
  MAX_BOUNDARY_MONTHS,
} from '../../scripts/lib/podcast-official-ohlc.mjs'

// Verbatim real TWSE STOCK_DAY rows (1101 2024-07, live-probed 2026-07-22).
const FIELDS = ['日期', '成交股數', '成交金額', '開盤價', '最高價', '最低價', '收盤價', '漲跌價差', '成交筆數', '註記']
const DATA_202407 = [
  ['113/07/01', '19,316,005', '649,726,579', '33.60', '33.85', '33.55', '33.55', 'X0.00', '9,327', ''],
  ['113/07/02', '20,261,082', '683,901,390', '33.50', '34.00', '33.40', '33.70', '+0.15', '8,563', ''],
  ['113/07/03', '14,603,385', '494,136,634', '33.80', '34.00', '33.60', '34.00', '+0.30', '7,110', ''],
]
// The STOCK_DAY response echoes the requested {stock, month} in `title`/`date`; the
// adapter now BINDS on it (Codex PR-3b-2 P1-3), so a valid mock must supply it.
const rocYm = (yyyymm01) => `${Number(yyyymm01.slice(0, 4)) - 1911}年${yyyymm01.slice(4, 6)}月`
const parseUrl = (url) => ({ date: url.match(/date=(\d{8})/)[1], stockNo: url.match(/stockNo=([0-9A-Z]+)/)[1] })
const identity = (url) => {
  const { date, stockNo } = parseUrl(url)
  return { date, title: `${rocYm(date)} ${stockNo} 各日成交資訊` }
}
// Valid identity-bound OK body; `over` replaces stat/fields/data/total. Identity is
// derived from the URL and `total` defaults to the data row count (the response's own
// row-count signal the adapter now binds on) — a test overrides `total` to simulate a
// truncated month.
const build = (over = {}) => (url) => {
  const data = 'data' in over ? over.data : DATA_202407
  return { stat: 'OK', ...identity(url), fields: FIELDS, data, total: Array.isArray(data) ? data.length : 0, ...over }
}
const mockFetch = (bodyFor) => async (url) => ({ ok: true, headers: { get: () => 'application/json' }, json: async () => bodyFor(url) })

const A = { stockNo: '1101', yyyymm01: '20240701' }
const row = (d, o, c) => [d, '1', '2', o, '4', '5', c, '', '', '']

describe('isValidYyyyMm01 / boundaryMonths', () => {
  it('validates YYYYMM01 stamps', () => {
    expect(isValidYyyyMm01('20240701')).toBe(true)
    expect(isValidYyyyMm01('20241301')).toBe(false) // month 13
    expect(isValidYyyyMm01('20240715')).toBe(false) // not day 01
    expect(isValidYyyyMm01(['20240701'])).toBe(false) // composite
  })
  it('returns a GAPLESS consecutive month run join→asof (Codex P1-2)', () => {
    expect(boundaryMonths('2024-06-28', '2024-08-30')).toEqual(['20240601', '20240701', '20240801'])
    expect(boundaryMonths('2024-12-30', '2025-01-05')).toEqual(['20241201', '20250101']) // year rollover
    expect(boundaryMonths('2024-07-05', '2024-07-20')).toEqual(['20240701']) // same month → ONE month
    // A multi-month suspension between join and asof: EVERY month in between is
    // fetched, so the real first-post-join row can't be skipped (Codex P1-2 case b).
    expect(boundaryMonths('2024-01-31', '2024-06-10')).toEqual(['20240101', '20240201', '20240301', '20240401', '20240501', '20240601'])
    expect(boundaryMonths('2025-01-01', '2024-01-01')).toEqual([]) // inverted
    expect(boundaryMonths('bad', '2024-08-30')).toEqual([]) // invalid
  })
  it('a window wider than MAX_BOUNDARY_MONTHS withholds (returns []) — no unbounded fetch', () => {
    expect(MAX_BOUNDARY_MONTHS).toBe(24)
    expect(boundaryMonths('2020-01-01', '2024-06-01')).toEqual([]) // 54 months > cap
    expect(boundaryMonths('2023-01-15', '2024-12-15').length).toBe(24) // exactly the cap span
  })
})

describe('fetchOfficialDailyOHLC — parse + hardening', () => {
  it('parses real STOCK_DAY rows → {date,open,close}, deep-frozen', async () => {
    const r = await fetchOfficialDailyOHLC(A.stockNo, A.yyyymm01, { fetchImpl: mockFetch(build()) })
    expect(r.status).toBe('ok')
    expect(r.rows[0]).toEqual({ date: '2024-07-01', open: 33.6, close: 33.55 })
    expect(r.rows[1]).toEqual({ date: '2024-07-02', open: 33.5, close: 33.7 })
    expect(Object.isFrozen(r)).toBe(true)
    expect(Object.isFrozen(r.rows)).toBe(true)
    expect(Object.isFrozen(r.rows[0])).toBe(true)
  })
  it('stat ≠ OK → failed; non-array data → malformed', async () => {
    expect((await fetchOfficialDailyOHLC(A.stockNo, A.yyyymm01, { fetchImpl: mockFetch(build({ stat: '很抱歉', data: [] })) })).status).toBe('failed')
    expect((await fetchOfficialDailyOHLC(A.stockNo, A.yyyymm01, { fetchImpl: mockFetch(build({ data: { e: 1 } })) })).status).toBe('malformed')
  })

  // --- Codex PR-3b-2 P1-3: response identity binding (rows carry no code column) ---
  it('a payload whose title names a DIFFERENT stock → malformed (wrong-stock guard)', async () => {
    const wrongStock = () => ({ stat: 'OK', date: '20240701', title: '113年07月 2330 各日成交資訊', fields: FIELDS, data: [row('113/07/01', '100.00', '100.00')], total: 1 })
    expect((await fetchOfficialDailyOHLC('1101', '20240701', { fetchImpl: mockFetch(wrongStock) })).status).toBe('malformed')
  })
  it('a DECOY code elsewhere in the title, real code right after the month → malformed (positional bind)', async () => {
    // Requested 2330; the title puts real stock 1101 after the month and 2330 as a
    // decoy later. Anywhere-match would wrongly certify; positional match rejects it.
    const decoy = () => ({ stat: 'OK', date: '20240701', title: '113年07月 1101 假公司 2330 各日成交資訊', fields: FIELDS, data: [row('113/07/01', '100.00', '100.00')], total: 1 })
    expect((await fetchOfficialDailyOHLC('2330', '20240701', { fetchImpl: mockFetch(decoy) })).status).toBe('malformed')
  })
  it('a LEADING decoy month+code before the real title → malformed (anchored to start) — Codex re-round P1-3b', async () => {
    // The requested code appears FIRST as a query-condition echo, the real stock later.
    const leadingDecoy = () => ({ stat: 'OK', date: '20240701', title: '查詢條件 113年07月 2330；正式標題 113年07月 1101 各日成交資訊', fields: FIELDS, data: [row('113/07/01', '50.00', '60.00')], total: 1 })
    expect((await fetchOfficialDailyOHLC('2330', '20240701', { fetchImpl: mockFetch(leadingDecoy) })).status).toBe('malformed')
  })
  it('an AMBIGUOUS title with two month stamps (requested code stamped first) → malformed — Codex re-round-3', async () => {
    // Title STARTS with the requested code (so an anchored match alone would accept it),
    // but a SECOND month stamp names the real, different stock. Two stamps = ambiguous.
    const ambiguous = () => ({ stat: 'OK', date: '20240701', title: '113年07月 2330 查詢條件；正式標題 113年07月 1101 各日成交資訊', fields: FIELDS, data: [row('113/07/01', '50.00', '60.00')], total: 1 })
    expect((await fetchOfficialDailyOHLC('2330', '20240701', { fetchImpl: mockFetch(ambiguous) })).status).toBe('malformed')
  })
  it('ONE month stamp but TWO conflicting codes (query echo + misrouted formal) → malformed — Codex re-round-4', async () => {
    // A single month stamp, requested code 2330 echoed as a heading, but the FORMAL
    // title + misrouted data are stock 1101. Two distinct codes present → reject.
    const twoCodes = () => ({ stat: 'OK', date: '20240701', title: '113年07月 2330 查詢條件；正式標題 1101 各日成交資訊', fields: FIELDS, data: [row('113/07/01', '50.00', '60.00')], total: 1 })
    expect((await fetchOfficialDailyOHLC('2330', '20240701', { fetchImpl: mockFetch(twoCodes) })).status).toBe('malformed')
  })
  it('a 民國-prefixed title for the right stock → ok (prefix allowed, not falsely rejected)', async () => {
    const rocPrefix = () => ({ stat: 'OK', date: '20240701', title: '民國113年07月 1101 各日成交資訊', fields: FIELDS, data: [row('113/07/01', '33.60', '33.55')], total: 1 })
    expect((await fetchOfficialDailyOHLC('1101', '20240701', { fetchImpl: mockFetch(rocPrefix) })).status).toBe('ok')
  })
  it('a real special-share code with a trailing digit (2887Z1) → ok, NOT falsely rejected — Codex re-round-5 F1', async () => {
    // The code grammar allows [A-Z]?\d? (e.g. 2887Z1); the title extraction must use the
    // same grammar or a legit completed TWSE response is wrongly dropped.
    const body = () => ({ stat: 'OK', date: '20250601', title: '114年06月 2887Z1 台新新光己特 各日成交資訊', fields: FIELDS, data: [row('114/06/03', '10.00', '10.10')], total: 1 })
    const r = await fetchOfficialDailyOHLC('2887Z1', '20250601', { fetchImpl: mockFetch(body) })
    expect(r.status).toBe('ok')
    expect(r.rows[0]).toEqual({ date: '2025-06-03', open: 10, close: 10.1 })
  })
  it('a payload whose date/title echoes a DIFFERENT month → malformed (wrong-month guard)', async () => {
    const wrongMonthEcho = () => ({ stat: 'OK', date: '20240601', title: '113年06月 1101 各日成交資訊', fields: FIELDS, data: [] })
    expect((await fetchOfficialDailyOHLC('1101', '20240701', { fetchImpl: mockFetch(wrongMonthEcho) })).status).toBe('malformed')
  })
  it('an EMPTY month with NO trustworthy echo → malformed (cannot certify empty coverage)', async () => {
    const noEcho = () => ({ stat: 'OK', fields: FIELDS, data: [] }) // no title, no date
    expect((await fetchOfficialDailyOHLC('1101', '20240701', { fetchImpl: mockFetch(noEcho) })).status).toBe('malformed')
  })
  it('an EMPTY month WITH a valid echo → ok, zero rows (a real no-trade month)', async () => {
    const r = await fetchOfficialDailyOHLC('1101', '20240701', { fetchImpl: mockFetch(build({ data: [] })) })
    expect(r.status).toBe('ok')
    expect(r.rows.length).toBe(0)
  })

  it('composite header / composite cell → malformed (String()-flatten closed)', async () => {
    expect((await fetchOfficialDailyOHLC(A.stockNo, A.yyyymm01, { fetchImpl: mockFetch(build({ fields: FIELDS.map((f) => [f]) })) })).status).toBe('malformed')
    const compCell = [['113/07/01'], '1', '2', ['33.60'], '4', '5', ['33.55'], '', '', '']
    expect((await fetchOfficialDailyOHLC(A.stockNo, A.yyyymm01, { fetchImpl: mockFetch(build({ data: [compCell] })) })).status).toBe('malformed')
  })

  // --- Codex PR-3b-2 P1-4: duplicate header + conflicting duplicate date ---
  it('a duplicate 開盤價 header → malformed (ambiguous positional mapping)', async () => {
    const dupHeader = build({ fields: ['日期', '開盤價', '開盤價', '收盤價'], data: [['113/07/01', '1.00', '100.00', '100.00']] })
    expect((await fetchOfficialDailyOHLC('1101', '20240701', { fetchImpl: mockFetch(dupHeader) })).status).toBe('malformed')
  })
  it('two DIFFERENT rows for the same date → malformed; two IDENTICAL → collapsed to one', async () => {
    const conflict = build({ data: [row('113/07/01', '1.00', '1.00'), row('113/07/01', '100.00', '100.00')] })
    expect((await fetchOfficialDailyOHLC('1101', '20240701', { fetchImpl: mockFetch(conflict) })).status).toBe('malformed')
    const identical = build({ data: [row('113/07/01', '33.60', '33.55'), row('113/07/01', '33.60', '33.55')] })
    const r = await fetchOfficialDailyOHLC('1101', '20240701', { fetchImpl: mockFetch(identical) })
    expect(r.status).toBe('ok')
    expect(r.rows.length).toBe(1)
  })

  it('a row dated OUTSIDE the requested month → malformed (boundary integrity)', async () => {
    const wrongMonth = build({ data: [row('113/08/01', '33.60', '33.55')] }) // Aug row, Jul query, Jul echo
    expect((await fetchOfficialDailyOHLC(A.stockNo, A.yyyymm01, { fetchImpl: mockFetch(wrongMonth) })).status).toBe('malformed')
  })

  // --- Codex PR-3b-2 P1-5: only an exact blank/sentinel tuple is a placeholder ---
  it('non-positive price row → malformed; an EXACT blank/sentinel row is skipped', async () => {
    expect((await fetchOfficialDailyOHLC(A.stockNo, A.yyyymm01, { fetchImpl: mockFetch(build({ data: [row('113/07/01', '0.00', '33.55')] })) })).status).toBe('malformed')
    const blank = build({ data: [['--', '', '', '--', '--', '--', '--', '', '', '']] })
    const r = await fetchOfficialDailyOHLC(A.stockNo, A.yyyymm01, { fetchImpl: mockFetch(blank) })
    expect(r.status).toBe('ok')
    expect(r.rows.length).toBe(0)
  })
  it('a NON-blank triple-unparseable row → malformed (schema drift, not a placeholder)', async () => {
    const garbage = build({ data: [['not-a-date', '1', '2', 'not-a-price', '4', '5', 'not-a-price', '', '', '']] })
    expect((await fetchOfficialDailyOHLC(A.stockNo, A.yyyymm01, { fetchImpl: mockFetch(garbage) })).status).toBe('malformed')
  })
  it('a [null,null,null,…] required-cell tuple → malformed (null is NOT an allowed blank)', async () => {
    const nullTuple = build({ data: [[null, null, null, null, null, null, null, null, null, null]] })
    expect((await fetchOfficialDailyOHLC(A.stockNo, A.yyyymm01, { fetchImpl: mockFetch(nullTuple) })).status).toBe('malformed')
  })

  // --- Codex PR-3b-2 re-round P1-2: the response's own row-count signal ---
  it('a TRUNCATED month (total ≠ returned rows) → malformed (a dropped boundary row cannot certify complete)', async () => {
    const truncated = build({ data: [row('113/07/01', '33.60', '33.55'), row('113/07/03', '33.80', '34.00')], total: 3 })
    expect((await fetchOfficialDailyOHLC(A.stockNo, A.yyyymm01, { fetchImpl: mockFetch(truncated) })).status).toBe('malformed')
    // A response with NO row-count signal also cannot certify completeness.
    const noTotal = (url) => ({ stat: 'OK', ...identity(url), fields: FIELDS, data: [row('113/07/01', '33.60', '33.55')] })
    expect((await fetchOfficialDailyOHLC(A.stockNo, A.yyyymm01, { fetchImpl: mockFetch(noTotal) })).status).toBe('malformed')
    // total:'' must NOT coerce via Number('')===0 to match an empty data array.
    expect((await fetchOfficialDailyOHLC(A.stockNo, A.yyyymm01, { fetchImpl: mockFetch(build({ data: [], total: '' })) })).status).toBe('malformed')
    // non-canonical numeric strings must not coerce into a count either.
    for (const bad of [' 3 ', '3.0', '0x1', '1e0', true]) {
      expect((await fetchOfficialDailyOHLC(A.stockNo, A.yyyymm01, { fetchImpl: mockFetch(build({ data: DATA_202407, total: bad })) })).status).toBe('malformed')
    }
  })

  it('invalid stock / month arg → failed, never fetches all-history', async () => {
    let fetched = false
    const spy = async () => { fetched = true; return { ok: true, headers: { get: () => 'application/json' }, json: async () => ({ stat: 'OK' }) } }
    expect((await fetchOfficialDailyOHLC(['1101'], '20240701', { fetchImpl: spy })).status).toBe('failed')
    expect((await fetchOfficialDailyOHLC('1101', '20240715', { fetchImpl: spy })).status).toBe('failed')
    expect(fetched).toBe(false)
  })
})

describe('fetchOfficialOhlcBoundary — merge + completeness', () => {
  it('merges the gapless months, dedups dates, complete only if all months ok', async () => {
    const perMonth = (url) => {
      const m = url.match(/date=(\d{6})01/)[1]
      const day = m === '202406' ? '113/06/28' : m === '202407' ? '113/07/01' : '113/08/30'
      return { stat: 'OK', ...identity(url), fields: FIELDS, data: [row(day, '33.00', '33.10')], total: 1 }
    }
    const b = await fetchOfficialOhlcBoundary('1101', { joinDate: '2024-06-28', asOfDate: '2024-08-30', fetchImpl: mockFetch(perMonth) })
    expect(b.complete).toBe(true)
    expect(b.rows.map((r) => r.date)).toEqual(['2024-06-28', '2024-07-01', '2024-08-30'])
    expect(Object.isFrozen(b)).toBe(true)
  })
  it('a multi-month suspension: interior empty months are ok, the real endpoints survive (Codex P1-2)', async () => {
    // join 2024-01-31; no Feb trades; resume 2024-03-15; asof 2024-06-10.
    const perMonth = (url) => {
      const m = url.match(/date=(\d{6})01/)[1]
      const data =
        m === '202401' ? [row('113/01/31', '100.00', '100.00')]
          : m === '202403' ? [row('113/03/15', '100.00', '100.00')]
            : m === '202406' ? [row('113/06/10', '150.00', '150.00')]
              : [] // Feb, Apr, May: no trades
      return { stat: 'OK', ...identity(url), fields: FIELDS, data, total: data.length }
    }
    const b = await fetchOfficialOhlcBoundary('1101', { joinDate: '2024-01-31', asOfDate: '2024-06-10', fetchImpl: mockFetch(perMonth) })
    expect(b.complete).toBe(true)
    // March IS fetched, so the real first-post-join row (03-15) is present, not skipped.
    expect(b.rows.map((r) => r.date)).toEqual(['2024-01-31', '2024-03-15', '2024-06-10'])
  })
  it('a single failed boundary month → incomplete', async () => {
    const perMonth = (url) => (url.includes('date=20240701') ? { stat: '很抱歉', fields: [], data: [] } : { stat: 'OK', ...identity(url), fields: FIELDS, data: [row('113/06/28', '33.00', '33.10')], total: 1 })
    const b = await fetchOfficialOhlcBoundary('1101', { joinDate: '2024-06-28', asOfDate: '2024-07-10', fetchImpl: mockFetch(perMonth) })
    expect(b.complete).toBe(false)
    expect(b.months['20240701']).toBe('failed')
  })
  it('invalid window → incomplete, no fetch', async () => {
    const b = await fetchOfficialOhlcBoundary('1101', { joinDate: '2025-01-01', asOfDate: '2024-01-01', fetchImpl: mockFetch(build()) })
    expect(b.complete).toBe(false)
    expect(b.rows.length).toBe(0)
  })
})
