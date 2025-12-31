// @ts-check
/**
 * api/report valuation as-of (freshness contract R1/R3/R5/R6).
 *
 * The weekly-material page used to print only the generation date and a storage write time; the
 * holdings numbers came from prices the client baked into holdings.json at an unknown date, so the
 * server never knew which trading day they belonged to. These witnesses pin the fix: the page
 * resolves the latest close-price snapshot through the canonical trading-day resolver + walk-back,
 * re-prices close-eligible holdings from it, prints「持股估值價格截至」with coverage, marks a real
 * walk-back (trading day without a snapshot) honestly while a weekend is NOT a fallback, lists
 * codes the snapshot does not cover, keeps warrants out of the aggregate, and — when no valuation
 * date can be proven — stays 200 for the human reader but prints no valuation numbers at all
 * (strict=1 turns that into a 503 for automation).
 */
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const stores = vi.hoisted(() => ({
  readBrainWithMeta: vi.fn(),
  readBrainObjectWithMeta: vi.fn(),
  readAnalysisHistoryIndexWithMeta: vi.fn(),
  readAnalysisHistoryRecordWithMeta: vi.fn(),
  readClosePricesWithMeta: vi.fn(),
}))

vi.mock('../../api/_lib/brain-store.js', async (importOriginal) => ({
  ...(await importOriginal()),
  readBrainWithMeta: stores.readBrainWithMeta,
  readBrainObjectWithMeta: stores.readBrainObjectWithMeta,
}))
vi.mock('../../api/_lib/analysis-history-store.js', async (importOriginal) => ({
  ...(await importOriginal()),
  readAnalysisHistoryIndexWithMeta: stores.readAnalysisHistoryIndexWithMeta,
  readAnalysisHistoryRecordWithMeta: stores.readAnalysisHistoryRecordWithMeta,
}))
vi.mock('../../api/_lib/close-price-store.js', async (importOriginal) => ({
  ...(await importOriginal()),
  readClosePricesWithMeta: stores.readClosePricesWithMeta,
}))

const { LEGACY_HOLDINGS_KEY, LEGACY_EVENTS_KEY } = await import('../../api/_lib/brain-store.js')
const { default: handler } = await import('../../api/report.js')

const AS_OF_FRI = '持股估值價格截至：2026-06-12(週五) 收盤'
const WALKBACK_MARK = '退回上一完整交易日 2026-06-12(週五)'
const UNPROVABLE = '無法證明資料截至日'

function okMeta(extra = {}) {
  return {
    source: 'remote',
    degraded: false,
    degradedReason: null,
    asOf: '2026-06-12T09:00:00.000Z',
    cacheUpdatedAt: '2026-06-12T09:00:00.000Z',
    remoteGeneration: '7',
    writable: true,
    ...extra,
  }
}

/** Client-baked price/value are deliberately WRONG so a leak is visible. */
function stock(overrides = {}) {
  return {
    name: '台積電',
    code: '2330',
    type: 'stock',
    qty: 10,
    cost: 900,
    price: 1000,
    value: 999999,
    pnl: 12345,
    pct: 99,
    ...overrides,
  }
}

function closeSnapshot(date, prices, meta = {}) {
  // Rows carry the store schema (`ts`/`exchange`) so the read-time validator admits them; the
  // schema itself is witnessed in report.remote-gcs.test.js through the real store path.
  const rows = Object.fromEntries(
    Object.entries(prices).map(([code, row]) => [code, { ts: 't', exchange: 'TSE', ...row }])
  )
  return {
    payload: {
      date,
      asOf: `${date}T13:30:00+08:00`,
      basis: 'shioaji-raw',
      prices: rows,
      // the S0 shape (pre-2026-06-18 collector): READ accepts exactly the shapes real
      // snapshots carry, not an arbitrary subset (HPI §2.2 v12)
      meta: {
        source: 'shioaji',
        sourceUniverse: 'tracked-stocks',
        collector: 'shioaji_close.py',
        collectedAt: `${date}T14:00:00.000Z`,
        universeCount: Object.keys(prices).length,
        priceCount: Object.keys(prices).length,
        errorCount: 0,
        readOnly: { SHIOAJI_READONLY: 'true', SHIOAJI_ALLOW_ORDER: 'false' },
        ...meta,
      },
    },
    meta: okMeta({ asOf: `${date}T13:30:00+08:00` }),
  }
}

/** Only the given dates have a snapshot; every other date is a clean miss. */
function seedSnapshots(byDate) {
  stores.readClosePricesWithMeta.mockImplementation(async (date) =>
    byDate[date] ? byDate[date] : { payload: null, meta: okMeta({ source: 'remote-miss' }) }
  )
}

function createMockResponse() {
  return {
    statusCode: 200,
    payload: null,
    headers: {},
    setHeader(key, value) {
      this.headers[key] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    send(body) {
      this.payload = body
      return body
    },
  }
}

async function callReport(query = {}) {
  const res = createMockResponse()
  await handler({ method: 'GET', query, headers: {} }, res)
  return res
}

function seedHoldings(list) {
  stores.readBrainObjectWithMeta.mockImplementation(async (key) => {
    if (key === LEGACY_HOLDINGS_KEY) return { payload: list, meta: okMeta() }
    if (key === LEGACY_EVENTS_KEY) return { payload: [], meta: okMeta() }
    return { payload: null, meta: okMeta() }
  })
}

describe('api/report · 持股估值價格截至（freshness R1/R3/R5/R6）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    stores.readBrainWithMeta.mockResolvedValue({ payload: { stats: {} }, meta: okMeta() })
    stores.readAnalysisHistoryIndexWithMeta.mockResolvedValue({ payload: null, meta: okMeta() })
    seedHoldings([stock()])
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it('B1 · today has a snapshot: prints the as-of, coverage, and re-prices from the snapshot — never the baked price', async () => {
    vi.setSystemTime(new Date('2026-06-12T15:00:00.000+08:00')) // Fri, post-close
    seedSnapshots({ '2026-06-12': closeSnapshot('2026-06-12', { 2330: { close: 1010 } }) })

    const res = await callReport()

    expect(res.statusCode).toBe(200)
    expect(res.headers['x-report-data-status']).toBe('ok')
    expect(res.payload).toContain(AS_OF_FRI)
    expect(res.payload).toContain('覆蓋 1/1 檔')
    expect(res.payload).not.toContain(WALKBACK_MARK)
    expect(res.payload).toMatch(/<td>1010<\/td>/)
    expect(res.payload).not.toMatch(/<td>1000<\/td>/)
    // Baked value (999999) and P&L (12345) must not survive; the row recomputes from 1010×10.
    expect(res.payload).not.toContain('999,999')
    expect(res.payload).not.toContain('12345')
    expect(res.payload).toContain('總市值：10,100')
    expect(res.payload).toContain('生成時間：2026-06-12(週五) 15:00 Asia/Taipei')
    // The holdings LIST has no date of its own and the page must say so — never dress the storage
    // cache time up as a market date.
    expect(res.payload).toContain('持股清單資料日：未知')
    expect(res.payload).toContain('持股資料儲存層觀測時間（非市場截至日）')
    expect(res.payload).not.toContain('持股快照寫入時間')
  })

  it('B2a · Saturday resolves to Friday and is NOT a fallback — weekends are not an outage', async () => {
    vi.setSystemTime(new Date('2026-06-13T10:00:00.000+08:00')) // Sat
    seedSnapshots({ '2026-06-12': closeSnapshot('2026-06-12', { 2330: { close: 1010 } }) })

    const res = await callReport()

    expect(res.statusCode).toBe(200)
    expect(res.payload).toContain(AS_OF_FRI)
    expect(res.payload).not.toContain(WALKBACK_MARK)
    expect(res.payload).not.toContain('role="alert"')
    expect(stores.readClosePricesWithMeta).not.toHaveBeenCalledWith('2026-06-13')
  })

  it('B2b · Monday pre-market with no snapshot yet: walks back to Friday and says so', async () => {
    vi.setSystemTime(new Date('2026-06-15T08:00:00.000+08:00')) // Mon 08:00, cron not yet run
    seedSnapshots({ '2026-06-12': closeSnapshot('2026-06-12', { 2330: { close: 1010 } }) })

    const res = await callReport()

    expect(res.statusCode).toBe(200)
    expect(res.headers['x-report-data-status']).toBe('ok')
    expect(res.payload).toContain(AS_OF_FRI)
    expect(res.payload).toContain('要求的交易日 2026-06-15(週一) 沒有完整收盤快照')
    expect(res.payload).toContain(WALKBACK_MARK)
    expect(res.payload).toMatch(/<td>1010<\/td>/)
  })

  it('B3 · a holiday cluster inside the 16-day window still resolves to the last real snapshot', async () => {
    // Fri 2026-06-19 is the Dragon Boat holiday: the canonical resolver asks for Thu 06-18, and the
    // walk-back has to cross a whole unsnapshotted week to reach 06-12.
    vi.setSystemTime(new Date('2026-06-19T08:00:00.000+08:00'))
    seedSnapshots({ '2026-06-12': closeSnapshot('2026-06-12', { 2330: { close: 1010 } }) })

    const res = await callReport()

    expect(res.statusCode).toBe(200)
    expect(res.payload).toContain(AS_OF_FRI)
    expect(res.payload).toContain(WALKBACK_MARK)
  })

  it('M1 trap · a snapshot stored under a non-trading date is never the requested day', async () => {
    // Sunday 06-14: the canonical resolver asks for Fri 06-12. A stray object under Sat 06-13 must
    // not be read as "today's" snapshot — the calendar authority, not object existence, decides.
    vi.setSystemTime(new Date('2026-06-14T10:00:00.000+08:00'))
    seedSnapshots({
      '2026-06-13': closeSnapshot('2026-06-13', { 2330: { close: 1 } }),
      '2026-06-12': closeSnapshot('2026-06-12', { 2330: { close: 1010 } }),
    })

    const res = await callReport()

    expect(res.payload).toContain(AS_OF_FRI)
    expect(res.payload).toMatch(/<td>1010<\/td>/)
    expect(stores.readClosePricesWithMeta).not.toHaveBeenCalledWith('2026-06-13')
  })

  it('B4 · no snapshot inside the walk-back window: 200 with an alert and NO valuation numbers; strict=1 is 503', async () => {
    vi.setSystemTime(new Date('2026-06-15T08:00:00.000+08:00'))
    seedSnapshots({})
    // Distinguishing payloads for the three non-valuation sections: they must survive the default
    // 200 (a podcast reader still needs them) and be absent from the strict 503.
    stores.readBrainWithMeta.mockResolvedValue({
      payload: { stats: { totalAnalyses: 4 }, rules: ['只買看得懂的-B4'], lessons: [] },
      meta: okMeta(),
    })
    stores.readBrainObjectWithMeta.mockImplementation(async (key) => {
      if (key === LEGACY_HOLDINGS_KEY) return { payload: [stock()], meta: okMeta() }
      if (key === LEGACY_EVENTS_KEY)
        return {
          payload: [
            { date: '2026-06-10', title: '法說會-B4', pred: 'up', status: 'past', correct: true },
          ],
          meta: okMeta(),
        }
      return { payload: null, meta: okMeta() }
    })
    stores.readAnalysisHistoryIndexWithMeta.mockResolvedValue({
      payload: [
        { id: 7101, date: '2026/06/11', time: '14:30', generatedAt: '2026-06-11T06:30:00.000Z' },
      ],
      meta: okMeta(),
    })
    stores.readAnalysisHistoryRecordWithMeta.mockResolvedValue({
      payload: {
        id: 7101,
        date: '2026/06/11',
        time: '14:30',
        totalTodayPnl: 12,
        aiInsight: '近7日-B4-insight',
      },
      meta: okMeta(),
    })

    const res = await callReport()

    expect(res.statusCode).toBe(200)
    expect(res.headers['x-report-data-status']).toBe('window-exhausted')
    expect(res.payload).toContain('role="alert"')
    expect(res.payload).toContain(UNPROVABLE)
    expect(res.payload).toContain('狀態：window-exhausted')
    expect(res.payload).not.toContain('持倉明細')
    expect(res.payload).not.toContain('投資組合總覽')
    expect(res.payload).toContain('持股清單（未估值）')
    expect(res.payload).toContain('台積電(2330)')
    // Identity + cost cells are allowed; a price, value or P&L cell is not.
    expect(res.payload).not.toMatch(/總市值|損益：|<td>1000<\/td>|<td>10,100<\/td>/)
    expect(res.payload).not.toContain('999,999')
    // Other sections stay readable for the human/podcast consumer — with their own content.
    expect(res.payload).toContain('只買看得懂的-B4')
    expect(res.payload).toContain('法說會-B4')
    expect(res.payload).toContain('近7日-B4-insight')

    const strictRes = await callReport({ strict: '1' })
    expect(strictRes.statusCode).toBe(503)
    expect(strictRes.payload).toContain(UNPROVABLE)
    expect(strictRes.payload).not.toContain('持股清單')
    expect(strictRes.payload).not.toContain('只買看得懂的-B4')
    expect(strictRes.payload).not.toContain('法說會-B4')
    expect(strictRes.payload).not.toContain('近7日-B4-insight')
  })

  it('B4b · unvalued list still prints identity + cost, never a price or value', async () => {
    vi.setSystemTime(new Date('2026-06-15T08:00:00.000+08:00'))
    seedSnapshots({})

    const res = await callReport()

    expect(res.payload).toMatch(
      /台積電\(2330\)<\/td><td>stock<\/td><td>10股<\/td><td>900<\/td><td>無法證明資料截至日<\/td>/
    )
    expect(res.payload).not.toContain('999,999')
  })

  it('B4c · unprovable date, mixed list: a warrant still reads as not covered, the stocks as unprovable', async () => {
    vi.setSystemTime(new Date('2026-06-15T08:00:00.000+08:00'))
    seedHoldings([
      { name: '股票列', code: '2330', type: 'stock', qty: 10, cost: 900 },
      { name: '權證列', code: '2330', type: '權證', qty: 10, cost: 900 },
      { name: '亞翔凱基5B購', code: '053848', type: '權證', qty: 5000, cost: 1.2 },
    ])
    seedSnapshots({})

    const res = await callReport()

    const rows = [...new JSDOM(res.payload).window.document.querySelectorAll('tr')]
      .map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent))
      .filter((cells) => cells.length === 5)
    expect(rows.map((cells) => [cells[0], cells[4]])).toEqual([
      ['股票列(2330)', '無法證明資料截至日'],
      ['權證列(2330)', '此來源不涵蓋；市場日期未知'],
      ['亞翔凱基5B購(053848)', '此來源不涵蓋；市場日期未知'],
    ])
  })

  it('B7b · warrants-only portfolio: no price authority touched, classification-only list with cost and reason', async () => {
    vi.setSystemTime(new Date('2026-06-12T15:00:00.000+08:00'))
    seedHoldings([
      {
        name: '亞翔凱基5B購',
        code: '053848',
        type: '權證',
        qty: 5000,
        cost: 1.2,
        price: 1.5,
        value: 7500,
        pnl: 1500,
        pct: 25,
      },
    ])
    seedSnapshots({ '2026-06-12': closeSnapshot('2026-06-12', { 2330: { close: 1010 } }) })

    const res = await callReport()

    expect(res.statusCode).toBe(200)
    expect(res.headers['x-report-data-status']).toBe('not-needed')
    expect(stores.readClosePricesWithMeta).not.toHaveBeenCalled()
    expect(res.payload).toContain('持股清單資料日：未知')
    expect(res.payload).toMatch(
      /053848\)<\/td><td>權證<\/td><td>5000股<\/td><td>1\.2<\/td><td>此來源不涵蓋；市場日期未知<\/td>/
    )
    expect(res.payload).not.toContain('7,500')
    expect(res.payload).not.toContain('投資組合總覽')
  })

  it('M3b trap · a stale baked value must not resurrect through value/qty when the close is missing', async () => {
    // The production fix clears price AND value; clearing only price leaves resolveHoldingPrice's
    // priority-3 (value/qty) path alive and 999,999 reappears on the unpriced row. B1 cannot see
    // this (its close exists and overrides), so this witness is the named tooth for that mutant.
    vi.setSystemTime(new Date('2026-06-12T15:00:00.000+08:00'))
    seedHoldings([
      stock(),
      stock({ name: '士電', code: '1503', cost: 200, price: 250, value: 2500, pnl: 500, pct: 25 }),
    ])
    seedSnapshots({ '2026-06-12': closeSnapshot('2026-06-12', { 1503: { close: 241.5 } }) })

    const res = await callReport()

    expect(res.payload).not.toContain('999,999')
    expect(res.payload).not.toContain('99,999')
    expect(res.payload).toMatch(
      /台積電\(2330\)<\/td><td>stock<\/td><td>10股<\/td><td>900<\/td><td>無收盤價<\/td><td>—<\/td><td>—<\/td><td>—<\/td>/
    )
    expect(res.payload).toContain('總市值：2,415')
  })

  it('B5 · degraded price authority with no local copy is a read error, not a clean miss', async () => {
    vi.setSystemTime(new Date('2026-06-12T15:00:00.000+08:00'))
    stores.readClosePricesWithMeta.mockResolvedValue({
      payload: null,
      meta: okMeta({ degraded: true, degradedReason: 'remote-unavailable', source: null }),
    })

    const res = await callReport()

    expect(res.statusCode).toBe(200)
    expect(res.headers['x-report-data-status']).toBe('read-error')
    expect(res.payload).toContain('狀態：read-error')
    expect(res.payload).not.toContain('投資組合總覽')
    // A read error must stop at the first candidate — it is not a miss to scan past.
    expect(stores.readClosePricesWithMeta).toHaveBeenCalledTimes(1)
  })

  it('B5b · degraded authority WITH a usable local snapshot is last-known-good and says so', async () => {
    vi.setSystemTime(new Date('2026-06-12T15:00:00.000+08:00'))
    const snap = closeSnapshot('2026-06-12', { 2330: { close: 1010 } })
    stores.readClosePricesWithMeta.mockResolvedValue({
      payload: snap.payload,
      meta: okMeta({ degraded: true, degradedReason: 'remote-unavailable', source: 'local' }),
    })

    const res = await callReport()

    expect(res.statusCode).toBe(200)
    expect(res.payload).toContain(AS_OF_FRI)
    expect(res.payload).toContain('價格來源目前 degraded')
    expect(res.payload).toMatch(/<td>1010<\/td>/)
  })

  it('B6 · snapshot does not cover a held equity: that row is 無收盤價, the gap is listed, status is partial', async () => {
    vi.setSystemTime(new Date('2026-06-12T15:00:00.000+08:00'))
    seedHoldings([
      stock(),
      stock({ name: '士電', code: '1503', cost: 200, price: 250, value: 2500, pnl: 500, pct: 25 }),
    ])
    seedSnapshots({ '2026-06-12': closeSnapshot('2026-06-12', { 1503: { close: 241.5 } }) })

    const res = await callReport()

    expect(res.statusCode).toBe(200)
    expect(res.headers['x-report-data-status']).toBe('partial')
    expect(res.payload).toContain('覆蓋 1/2 檔')
    expect(res.payload).toContain('以下 1 檔在截至日無收盤價，未計入：台積電(2330)')
    expect(res.payload).toMatch(
      /台積電\(2330\)<\/td><td>stock<\/td><td>10股<\/td><td>900<\/td><td>無收盤價<\/td>/
    )
    expect(res.payload).toMatch(/<td>241\.5<\/td>/)
    expect(res.payload).not.toMatch(/<td>1000<\/td>|<td>250<\/td>/)
    expect(res.payload).toContain('總市值：2,415')
  })

  it('B7 · a warrant is identity-only: no price, no value, not in the aggregate, coverage counts only close-eligible codes', async () => {
    vi.setSystemTime(new Date('2026-06-12T15:00:00.000+08:00'))
    seedHoldings([
      stock(),
      {
        name: '亞翔凱基5B購',
        code: '053848',
        type: '權證',
        qty: 5000,
        cost: 1.2,
        price: 1.5,
        value: 7500,
        pnl: 1500,
        pct: 25,
      },
    ])
    seedSnapshots({ '2026-06-12': closeSnapshot('2026-06-12', { 2330: { close: 1010 } }) })

    const res = await callReport()

    expect(res.statusCode).toBe(200)
    expect(res.headers['x-report-data-status']).toBe('ok')
    expect(res.payload).toContain('覆蓋 1/1 檔')
    expect(res.payload).toContain(
      '以下 1 檔此來源不涵蓋（權證／指數／債券），市場日期未知，未估值：亞翔凱基5B購(053848)'
    )
    expect(res.payload).toMatch(
      /053848\)<\/td><td>權證<\/td><td>5000股<\/td><td>1\.2<\/td><td>此來源不涵蓋；市場日期未知<\/td><td>—<\/td><td>—<\/td><td>—<\/td>/
    )
    expect(res.payload).not.toContain('7,500')
    expect(res.payload).toContain('總市值：10,100')
  })

  it('B9 · VM clock in UTC, Taipei just past midnight: generation time and data date are Taipei days', async () => {
    // 2026-06-12T16:30Z is Sat 2026-06-13 00:30 in Taipei. A formatter without an explicit
    // timeZone prints 06-19 on a UTC box; the trading day must come from the Taipei calendar.
    vi.stubEnv('TZ', 'UTC')
    vi.setSystemTime(new Date('2026-06-12T16:30:00.000Z'))
    seedSnapshots({ '2026-06-12': closeSnapshot('2026-06-12', { 2330: { close: 1010 } }) })

    const res = await callReport()

    expect(res.statusCode).toBe(200)
    expect(res.payload).toContain('生成時間：2026-06-13(週六) 00:30 Asia/Taipei')
    expect(res.payload).toContain(AS_OF_FRI)
    expect(res.payload).not.toContain(WALKBACK_MARK)
  })

  it('B10 · an empty holdings list needs no market as-of: the price authority is never touched', async () => {
    vi.setSystemTime(new Date('2026-06-15T08:00:00.000+08:00'))
    seedHoldings([])
    seedSnapshots({})

    const res = await callReport()

    expect(res.statusCode).toBe(200)
    expect(res.headers['x-report-data-status']).toBe('not-needed')
    expect(res.payload).toContain('（尚未同步）')
    expect(res.payload).not.toContain(UNPROVABLE)
    expect(stores.readClosePricesWithMeta).not.toHaveBeenCalled()
  })

  it('B11 · collector-side source errors make the snapshot partial even when every held code is priced', async () => {
    vi.setSystemTime(new Date('2026-06-12T15:00:00.000+08:00'))
    seedSnapshots({
      '2026-06-12': closeSnapshot('2026-06-12', { 2330: { close: 1010 } }, { errorCount: 2 }),
    })

    const res = await callReport()

    expect(res.headers['x-report-data-status']).toBe('partial')
    expect(res.payload).toContain('收盤快照收集時有 2 個來源錯誤')
  })
})
