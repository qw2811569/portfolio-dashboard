// @ts-check
import { describe, it, expect } from 'vitest'
import {
  rocToIso,
  fetchTpexDailyClose,
  buildOfficialCloseFetcher,
} from '../../scripts/lib/podcast-official-close.mjs'
import { buildReturnReconciliation } from '../../scripts/lib/podcast-return-reconciliation.mjs'

describe('rocToIso', () => {
  it('ROC YYYMMDD → ISO (year + 1911)', () => {
    expect(rocToIso('1150605')).toBe('2026-06-05') // 115 + 1911 = 2026
    expect(rocToIso('1140101')).toBe('2025-01-01')
  })
  it('non-ROC / junk → ""', () => {
    expect(rocToIso('2026-06-05')).toBe('')
    expect(rocToIso('1150230')).toBe('')
    expect(rocToIso('')).toBe('')
    expect(rocToIso(null)).toBe('')
    expect(rocToIso(undefined)).toBe('')
  })
  it('boundary ROC years', () => {
    expect(rocToIso('1000101')).toBe('2011-01-01') // ROC 100 = 2011
    expect(rocToIso('0010101')).toBe('1912-01-01') // ROC 1 = 1912
  })
})

describe('fetchTpexDailyClose', () => {
  const PD = '2026-06-05'
  const tpexRows = [
    { Date: '1150605', SecuritiesCompanyCode: '8086', Close: '156.00' },
    { Date: '1150605', SecuritiesCompanyCode: '3693', Close: '569.00' },
    { Date: '1150604', SecuritiesCompanyCode: '8086', Close: '160.00' }, // wrong date → excluded
  ]
  const mkFetch = (rows, ok = true) => async () => ({ ok, json: async () => rows })

  it('maps code→close, filtered to podcastDate (ROC), tolerant of code field', async () => {
    const map = await fetchTpexDailyClose(PD, { fetchImpl: mkFetch(tpexRows) })
    expect(map.get('8086')).toBe(156)
    expect(map.get('3693')).toBe(569)
    expect(map.size).toBe(2) // wrong-date + no-code rows dropped
  })
  it('non-ok response / non-array / throw preserve failure', async () => {
    await expect(fetchTpexDailyClose(PD, { fetchImpl: mkFetch([], false) })).rejects.toThrow('HTTP')
    await expect(fetchTpexDailyClose(PD, { fetchImpl: mkFetch({}) })).rejects.toThrow('invalid-table-shape')
    await expect(fetchTpexDailyClose(PD, { fetchImpl: async () => { throw new Error('net') } })).rejects.toThrow('net')
  })
  it('halted / malformed close cells ("—", "--", "", non-numeric) → excluded, not NaN', async () => {
    const rows = [
      { Date: '1150605', SecuritiesCompanyCode: '1111', Close: '—' },
      { Date: '1150605', SecuritiesCompanyCode: '2222', Close: '--' },
      { Date: '1150605', SecuritiesCompanyCode: '3333', Close: '' },
      { Date: '1150605', SecuritiesCompanyCode: '5555', Close: '12.5' }, // the only valid one
    ]
    const map = await fetchTpexDailyClose(PD, { fetchImpl: mkFetch(rows) })
    expect(map.size).toBe(1)
    expect(map.get('5555')).toBe(12.5)
    expect([...map.values()].some((v) => Number.isNaN(v))).toBe(false)
  })
})

describe('buildOfficialCloseFetcher', () => {
  const PD = '2026-06-05'
  const twseRows = [
    { code: '3231', closingPrice: 171, date: PD },
    { code: '6669', closingPrice: 5660, date: PD },
    { code: '2330', closingPrice: null, date: PD }, // halted → null close, skipped
  ]
  const tpexMap = new Map([['8086', 156], ['3693', 569]])
  const deps = { fetchTwse: async () => twseRows, fetchTpex: async () => tpexMap }

  it('TWSE first, then TPEx, else null; correct source labels', async () => {
    const f = buildOfficialCloseFetcher(PD, deps)
    expect(await f('3231')).toEqual({ close: 171, source: 'TWSE 盤後 (STOCK_DAY_ALL)' })
    expect(await f('8086')).toEqual({ close: 156, source: 'TPEx OpenAPI' })
    expect(await f('9999')).toBe(null) // in neither → FinMind fallback upstream
    expect(await f('2330')).toBe(null) // null close not mapped
  })
  it('fetches each source ONCE (memoized) AND concurrent first calls get correct values (no race)', async () => {
    let twseCalls = 0
    let tpexCalls = 0
    const delay = (ms) => new Promise((r) => setTimeout(r, ms))
    const f = buildOfficialCloseFetcher(PD, {
      // Slow fetch widens the race window: a boolean-memoized impl would let the
      // 2nd+ concurrent callers read a still-empty map and return null.
      fetchTwse: async () => { twseCalls += 1; await delay(20); return twseRows },
      fetchTpex: async () => { tpexCalls += 1; await delay(20); return tpexMap },
    })
    const [a, b, c, d] = await Promise.all([f('3231'), f('8086'), f('3231'), f('6669')])
    await f('3231')
    expect(twseCalls).toBe(1)
    expect(tpexCalls).toBe(1)
    // Correctness under concurrency — the real point:
    expect(a).toEqual({ close: 171, source: 'TWSE 盤後 (STOCK_DAY_ALL)' })
    expect(b).toEqual({ close: 156, source: 'TPEx OpenAPI' })
    expect(c).toEqual({ close: 171, source: 'TWSE 盤後 (STOCK_DAY_ALL)' })
    expect(d).toEqual({ close: 5660, source: 'TWSE 盤後 (STOCK_DAY_ALL)' })
  })
  it('a source fetch that throws (async) → that source empty, others still work', async () => {
    const f = buildOfficialCloseFetcher(PD, {
      fetchTwse: async () => { throw new Error('twse down') },
      fetchTpex: async () => tpexMap,
    })
    await expect(f('3231')).rejects.toThrow('twse down')
    expect(await f('8086')).toEqual({ close: 156, source: 'TPEx OpenAPI' }) // TPEx still works
  })
  it('a source that throws SYNCHRONOUSLY does not poison the load or block the other source', async () => {
    const f = buildOfficialCloseFetcher(PD, {
      // sync throw (not a rejected promise) — must be isolated by the thunk-wrap
      fetchTwse: /** @type {any} */ (() => { throw new Error('sync boom') }),
      fetchTpex: async () => tpexMap,
    })
    await expect(f('3231')).rejects.toThrow('sync boom')
    expect(await f('8086')).toEqual({ close: 156, source: 'TPEx OpenAPI' }) // TPEx unaffected
  })
  it('empty podcastDate → still resolves (TWSE adapter filters; TPEx uses what it gets)', async () => {
    const f = buildOfficialCloseFetcher('', {
      fetchTwse: async () => [{ code: '3231', closingPrice: 171, date: '' }],
      fetchTpex: async () => tpexMap,
    })
    expect(await f('3231')).toEqual({ close: 171, source: 'TWSE 盤後 (STOCK_DAY_ALL)' })
    expect(await f('8086')).toEqual({ close: 156, source: 'TPEx OpenAPI' })
  })
})

describe('integration: official headline close + FinMind cross-check (per 計算口徑)', () => {
  it('return uses FinMind start_open + OFFICIAL close; records official_minus_finmind', async () => {
    const stocks = [
      { code: '3231', name: '緯創', joined_date: '2026-05-25' }, // TWSE
      { code: '8086', name: '宏捷科', joined_date: '2026-05-28' }, // TPEx
    ]
    const priceByCode = {
      '3231': [{ date: '2026-05-26', open: 149.5, close: 150 }, { date: '2026-06-05', open: 170, close: 170.5 }], // FinMind close 170.5
      '8086': [{ date: '2026-05-29', open: 168.5, close: 169 }, { date: '2026-06-05', open: 157, close: 155.5 }], // FinMind close 155.5
    }
    const official = buildOfficialCloseFetcher('2026-06-05', {
      fetchTwse: async () => [{ code: '3231', closingPrice: 171, date: '2026-06-05' }], // official 171 (≠ finmind 170.5)
      fetchTpex: async () => new Map([['8086', 156]]), // official 156 (≠ finmind 155.5)
    })
    const rows = await buildReturnReconciliation(stocks, '2026-06-05', {
      fetchPriceRows: async (c) => priceByCode[c],
      fetchOfficialClose: (c) => official(c),
    })
    const wc = rows.find((r) => r.code === '3231')
    expect(wc.start_open).toBe(149.5) // FinMind open
    expect(wc.latest_close_official).toBe(171) // OFFICIAL close (not FinMind 170.5)
    expect(wc.finmind_close_check).toBe(170.5)
    expect(wc.official_minus_finmind).toBe(0.5) // cross-check surfaced
    expect(wc.latest_source).toBe('TWSE 盤後 (STOCK_DAY_ALL)')
    expect(wc.return_pct).toBe(14.38) // (171-149.5)/149.5

    const hj = rows.find((r) => r.code === '8086')
    expect(hj.latest_close_official).toBe(156)
    expect(hj.latest_source).toBe('TPEx OpenAPI')
    expect(hj.official_minus_finmind).toBe(0.5)
  })
})
