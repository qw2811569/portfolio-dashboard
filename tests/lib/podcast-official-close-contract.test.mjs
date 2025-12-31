// @ts-check
import { describe, it, expect, vi } from 'vitest'
import { fetchAllStockDailyPrices } from '../../api/_lib/twse-market-data.js'
import { buildOfficialCloseFetcher, fetchTpexDailyClose } from '../../scripts/lib/podcast-official-close.mjs'
import { buildReturnReconciliation, renderReturnTableCsv, renderReturnTableMarkdown } from '../../scripts/lib/podcast-return-reconciliation.mjs'
import { parseTrackingPerformanceCsv } from '../../scripts/render-podcast-dashboard.mjs'

// Synthetic offline prices, target date 2026-06-05(Fri); no live market claim.
const PD = '2026-06-05'
const stock = { code: '3231', name: 'fixture', joined_date: '2026-05-25' }
const twse = [{ code: '6669', date: PD, closingPrice: 50 }]
const tpex = new Map([['8086', 60]])
const rawPrices = [{ date: '2026-05-26', open: 100, close: 100 }, { date: PD, close: 110 }]
const response = (payload, ok = true, status = 200) => async () => ({ ok, status, json: async () => payload })
const build = async (official, stocks = [stock]) => buildReturnReconciliation(stocks, PD, {
  fetchPriceRows: async () => rawPrices,
  fetchOfficialClose: official,
})
const loader = (fetchTwse, fetchTpex = async () => tpex) => buildOfficialCloseFetcher(PD, { fetchTwse, fetchTpex })

describe('official coverage → true reconciliation → rendered output', () => {
  it('covered tables missing code are absent; rejected source is unknown; both retain FinMind', async () => {
    const [absent] = await build(loader(async () => twse))
    const error = Object.assign(new Error('bad schema'), { code: 'shape_mismatch', reason: 'shape-mismatch' })
    const [unknown] = await build(loader(async () => { throw error }))
    expect(absent).toMatchObject({ official_close_status: 'absent', official_close_reason: null, latest_source: 'FinMind', latest_close_official: 110, return_pct: 10, official_minus_finmind: null })
    expect(unknown).toMatchObject({ official_close_status: 'unknown', latest_source: 'FinMind', latest_close_official: 110, return_pct: 10, official_minus_finmind: null })
    expect(unknown.official_close_reason).toContain('TWSE: shape_mismatch: bad schema')
    expect(renderReturnTableMarkdown([absent], PD)).toContain('官方表無此檔可用收盤價')
    const md = renderReturnTableMarkdown([unknown], PD)
    expect(md).toContain('官方收盤來源失敗／未知')
    expect(md).toContain('TWSE: shape_mismatch: bad schema')
    expect(md).toContain('原始收盤來源 FinMind')
    const csv = renderReturnTableCsv([unknown])
    expect(csv.split('\n')[0].split(',').slice(0, 12)).toEqual(['code', 'name', 'source_label', 'join_date', 'start_date_next_trading', 'start_open', 'latest_date', 'latest_close_official', 'latest_source', 'finmind_close_check', 'official_minus_finmind', 'return_pct'])
    const parsed = parseTrackingPerformanceCsv(csv)[0]
    expect(parsed.official_close_status).toBe('unknown')
    expect(parsed.official_close_reason).toBe(unknown.official_close_reason)
    expect(parsed.latest_source).toBe('FinMind')
  })

  it.each([[{ code: '3231', date: PD }], [{ code: '3231', date: PD, closingPrice: -1 }], [{ code: '3231', date: PD, closingPrice: ' ' }], [], {}, [{ code: '3231', date: '2026-06-04', closingPrice: 120 }], [null], [{ code: '6669', date: PD, closingPrice: true }], [{ code: '6669', date: PD, closingPrice: [50] }]].map((payload) => [payload]))('invalid/empty table cannot certify absence: %j', async (rows) => {
    const [row] = await build(loader(async () => rows))
    expect(row.official_close_status).toBe('unknown')
    expect(row.official_close_reason).toContain('TWSE:')
  })

  it('malformed true producer body is unknown whether main returns [] or future producer rejects', async () => {
    const fetchTwse = (date) => fetchAllStockDailyPrices(date, { fetchImpl: response({ malformed: true }) })
    const [row] = await build(loader(fetchTwse))
    expect(row.official_close_status).toBe('unknown')
    expect(row.official_close_reason).toMatch(/empty-table-or-no-date-coverage|shape_mismatch/)
  })

  it('true producer/date filter → real loader and consumer retain official preferred close', async () => {
    const fetchTwse = (date) => fetchAllStockDailyPrices(date, { fetchImpl: response([{ Code: '3231', Date: '1150605', Name: 'fixture', TradeVolume: '100', TradeValue: '11100', OpeningPrice: '110', HighestPrice: '112', LowestPrice: '109', ClosingPrice: '111', Change: '1', Transaction: '10' }]) })
    const [row] = await build(loader(fetchTwse))
    expect(row).toMatchObject({ official_close_status: 'available', official_close_reason: null, latest_source: 'TWSE 盤後 (STOCK_DAY_ALL)', latest_close_official: 111, official_minus_finmind: 1 })
  })

  it.each([
    response({}, true), response([], false, 503),
    async () => { throw new Error('network-down') },
    async () => ({ ok: true, json: async () => { throw new SyntaxError('invalid-json') } }),
  ])('real TPEx HTTP/parser failure reaches reconciliation', async (fetchImpl) => {
    const [row] = await build(loader(async () => twse, (date) => fetchTpexDailyClose(date, { fetchImpl })))
    expect(row.official_close_status).toBe('unknown')
    expect(row.official_close_reason).toContain('TPEx:')
  })

  it('TPEx timeout abort retains unknown', async () => {
    const fetchImpl = (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    })
    const [row] = await build(loader(async () => twse, (date) => fetchTpexDailyClose(date, { fetchImpl, timeoutMs: 1 })))
    expect(row.official_close_reason).toContain('aborted')
    expect(row.official_close_status).toBe('unknown')
  })

  it.each([[], [{ Date: '1150604', Code: '8086', Close: '50' }]].map((payload) => [payload]))('TPEx empty/date-filtered table remains unknown: %j', async (payload) => {
    const [row] = await build(loader(async () => twse, (date) => fetchTpexDailyClose(date, { fetchImpl: response(payload) })))
    expect(row.official_close_status).toBe('unknown')
    expect(row.official_close_reason).toContain('TPEx: empty-table-or-no-date-coverage')
  })

  it.each([[{ Date: '1150605', Code: '', Close: '50' }], [{ Date: '1150605', Code: '8086', Close: 'bad' }]].map((payload) => [payload]))('malformed TPEx rows reject instead of filtering to absence: %j', async (payload) => {
    await expect(fetchTpexDailyClose(PD, { fetchImpl: response(payload) })).rejects.toThrow('invalid-')
  })

  it.each([null, {}, new Map(), new Map([['8086', NaN]]), new Map([['8086', true]])].map((value) => [value]))('injected TPEx malformed/empty Map stays unknown: %j', async (value) => {
    const [row] = await build(loader(async () => twse, async () => value))
    expect(row.official_close_status).toBe('unknown')
    expect(row.official_close_reason).toContain('TPEx:')
  })

  it('both source reasons and original typed cause survive; existing values beat sibling failure', async () => {
    const cause = Object.assign(new Error('bad shape'), { code: 'shape_mismatch' })
    const f = loader(() => { throw cause }, async () => { throw new Error('tpex down') })
    await expect(f('3231')).rejects.toMatchObject({ name: 'OfficialCloseUnavailableError', code: 'official-close-unknown', failures: [{ source: 'TWSE', cause }, { source: 'TPEx' }] })
    const [row] = await build(f)
    expect(row.official_close_reason).toContain('shape_mismatch')
    expect(row.official_close_reason).toContain('tpex down')
    const [otc] = await build(loader(() => { throw cause }), [{ ...stock, code: '8086' }])
    expect(otc).toMatchObject({ official_close_status: 'available', latest_source: 'TPEx OpenAPI', latest_close_official: 60, official_close_reason: null })
    const [listed] = await build(loader(async () => [{ code: '3231', date: PD, closingPrice: 111 }], async () => { throw new Error('tpex down') }))
    expect(listed.latest_source).toBe('TWSE 盤後 (STOCK_DAY_ALL)')
    expect(listed.official_close_status).toBe('available')
  })

  it.each([new Error(''), '', null, undefined].map((error) => [error]))('empty/unstructured reject remains unknown: %j', async (error) => {
    const [row] = await build(loader(async () => { throw error }))
    expect(row.official_close_status).toBe('unknown')
    expect(row.official_close_reason).toContain('TWSE: fetch-failed')
  })

  it('long first error cannot truncate away the second source reason', async () => {
    const [row] = await build(loader(async () => { throw new Error('x'.repeat(800)) }, async () => { throw new Error('second-source-down') }))
    expect(row.official_close_reason).toContain('TWSE:')
    expect(row.official_close_reason).toContain('TPEx: second-source-down')
    expect(row.official_close_reason.length).toBeLessThanOrEqual(500)
  })

  it('FinMind missing price retains unknown diagnostics without synthesizing 0', async () => {
    const [row] = await buildReturnReconciliation([stock], PD, { fetchPriceRows: async () => [], fetchOfficialClose: loader(async () => []) })
    expect(row.official_close_status).toBe('unknown')
    expect(row.latest_close_official).toBeNull()
    expect(row.incomplete).toBe(true)
    expect(row.return_pct).toBeNull()
  })

  it.each([null, undefined, true, [111], Infinity, -1, ' ', 'bad'].map((close) => [close]))('injected invalid close %j is unknown, never official 0', async (close) => {
    const [row] = await build(async () => ({ close, source: 'injected' }))
    expect(row).toMatchObject({ official_close_status: 'unknown', official_close_reason: 'invalid-official-close', latest_source: 'FinMind', latest_close_official: 110 })
  })

  it('zero, halted/null close, and TWSE priority retain existing value semantics', async () => {
    const f = loader(async () => [{ code: '3231', date: PD, closingPrice: 0 }, { code: '2330', date: PD, closingPrice: null }], async () => new Map([['3231', 20]]))
    expect(await f('3231')).toEqual({ close: 0, source: 'TWSE 盤後 (STOCK_DAY_ALL)' })
    expect(await f('2330')).toBeNull()
    const [row] = await build(f)
    expect(row.latest_close_official).toBe(0)
    expect(row.official_close_status).toBe('available')
  })

  it('reason stays single-line in CSV and cannot add Markdown table columns', async () => {
    const [row] = await build(loader(async () => { throw new Error('bad, "schema"\r\n| second line') }))
    expect(row.official_close_reason).not.toMatch(/[\r\n]/)
    const parsed = parseTrackingPerformanceCsv(renderReturnTableCsv([row]))
    expect(parsed).toHaveLength(1)
    expect(parsed[0].official_close_reason).toBe(row.official_close_reason)
    expect(renderReturnTableMarkdown([row], PD)).toContain('\\| second line')
  })

  it('unconfigured fetcher is not a claim of official absence', async () => {
    const [row] = await buildReturnReconciliation([stock], PD, { fetchPriceRows: async () => rawPrices })
    expect(row.official_close_status).toBe('not-requested')
    expect(row.official_close_reason).toBeNull()
  })
})

describe('source memoization boundaries', () => {
  it.each(['reject', 'empty'])('concurrent %s batch retries next call, preserving successful TPEx table', async (failure) => {
    let release
    const wait = new Promise((resolve) => { release = resolve })
    const fetchTwse = vi.fn().mockImplementationOnce(async () => {
      await wait
      if (failure === 'reject') throw new Error('temporary')
      return []
    }).mockResolvedValue([{ code: '3231', date: PD, closingPrice: 111 }])
    const fetchTpex = vi.fn().mockResolvedValue(tpex)
    const f = loader(fetchTwse, fetchTpex)
    const batch = Promise.allSettled([f('3231'), f('3231'), f('8086')])
    release()
    const results = await batch
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected', 'fulfilled'])
    expect(fetchTwse).toHaveBeenCalledTimes(1)
    expect(fetchTpex).toHaveBeenCalledTimes(1)
    const [row] = await build(f)
    expect(row.official_close_status).toBe('available')
    expect(row.official_close_reason).toBeNull()
    await f('3231')
    expect(fetchTwse).toHaveBeenCalledTimes(2)
    expect(fetchTpex).toHaveBeenCalledTimes(1)
  })

  it('successful TWSE persists while failed TPEx retries; success then absent is memoized', async () => {
    const fetchTwse = vi.fn().mockResolvedValue(twse)
    const fetchTpex = vi.fn().mockRejectedValueOnce(new Error('temporary')).mockResolvedValue(tpex)
    const f = loader(fetchTwse, fetchTpex)
    await expect(f('8086')).rejects.toThrow('temporary')
    expect(await f('8086')).toEqual({ close: 60, source: 'TPEx OpenAPI' })
    expect(await f('3231')).toBeNull()
    await f('6669')
    expect(fetchTwse).toHaveBeenCalledTimes(1)
    expect(fetchTpex).toHaveBeenCalledTimes(2)
  })
})
