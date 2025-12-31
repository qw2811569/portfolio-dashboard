// @vitest-environment node
// Real handler/reader/publication/memo with independent DC fixtures, isolated CAS
// store and deterministic upstream/build doubles. No production state or network.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { completeFixture } from '../fixtures/chips-complete-day.js'
const io = vi.hoisted(() => ({ snapshots: new Map(), build: null, publication: null }))
const storage = vi.hoisted(() => ({ read: vi.fn(), list: vi.fn(), write: vi.fn() }))
const upstream = vi.hoisted(() =>
  vi.fn((market, dataset, date) => io.publication(market, dataset, date))
)
const builder = vi.hoisted(() => vi.fn(async (code, options) => io.build(code, options.date)))
vi.mock('../../api/_lib/require-portfolio.js', () => ({
  requirePortfolioOrLocalDev: () => ({}),
  PortfolioAccessError: class extends Error {},
}))
vi.mock('../../api/_lib/chips-snapshot-store.js', () => ({
  CHIPS_BASELINE_CALENDAR_DAYS: 20,
  readChipsSnapshotWithMeta: storage.read,
  listChipsSnapshotStoreDates: storage.list,
  readChipsSnapshotWithVersion: async (date) => ({
    payload: io.snapshots.get(date) ?? null,
    versionToken: null,
  }),
  writeChipsSnapshotIfVersion: storage.write,
  isVersionConflictError: () => false,
}))
vi.mock('../../api/_lib/chips/build-record.js', async (original) => ({
  ...(await original()),
  buildHoldingChipRecord: builder,
}))
vi.mock('../../api/_lib/twse-market-data.js', () => ({
  fetchListedStocksCatalog: async () => [],
  fetchListedChipsPublication: (dataset, date) => upstream('listed', dataset, date),
}))
vi.mock('../../api/_lib/chips/publication-upstream.js', () => ({
  fetchOtcChipsPublication: (dataset, date) => upstream('otc', dataset, date),
}))
vi.mock('../../src/lib/dataAdapters/twseInstitutionalAdapter.js', () => ({
  fetchInstitutionalFromOfficialSourceResult: async () => {
    throw new Error('unexpected adapter')
  },
}))
vi.mock('../../src/lib/dataAdapters/twseMarginAdapter.js', () => ({
  fetchMarginFromOfficialSourceResult: async () => {
    throw new Error('unexpected adapter')
  },
}))
vi.mock('../../api/_lib/chips/focus-series.js', () => ({
  fetchChipPriceSeries: async () => ({ rows: [] }),
}))
const { default: handler, __internal } = await import('../../api/chips-overview.js')
const { resetDayBuildAttemptsForTest, dayBuildStateSizesForTest } =
  await import('../../api/_lib/chips/holdings-day-reader.js')
const { createPublicationChecker, publicationHourlyAllowance } =
  await import('../../api/_lib/chips/publication-check.js')
const D = '2026-06-15' // Mon; E=2026-06-12(Fri), independent calendar oracle.
const E = '2026-06-12'
const failed = (code) => ({ code, status: 'fetch_failed', inst: null, margin: null, big: null })
const dcRow = (code, day, market = 'listed') => {
  const row = completeFixture({ code, inst: 11, margin: 2, big: null, verdict: '觀察' }, day)
  if (market === 'otc') {
    row.coreBuild.market = 'otc'
    row.sources.institutional.source = row.sources.margin.source = 'tpex'
    for (const observations of Object.values(row.coreBuild.observations))
      for (const observation of observations)
        for (const evidence of observation.evidence) {
          evidence.provider = 'tpex'
          evidence.component = evidence.component.replace('twse:', 'tpex:')
        }
  }
  return row
}
const seed = (day, rows) =>
  io.snapshots.set(day, {
    date: day,
    generatedAt: `${day}T08:00:00Z`,
    holdings: Object.fromEntries(rows.map((row) => [row.code, row])),
  })
async function request(codes = ['2330'], date = D) {
  const res = {
    statusCode: 200,
    status(n) {
      this.statusCode = n
      return this
    },
    setHeader() {},
    json(value) {
      this.body = value
    },
  }
  await handler({ method: 'POST', body: { portfolioId: 'me', codes, date } }, res)
  expect(res.statusCode).toBe(200)
  await __internal.waitForBackgroundMerges()
  return res.body
}
const dc = (body) => body.meta.sections.holdings.dayCompleteness
const callsD = () => builder.mock.calls.filter(([, options]) => options.date === D)
const callsE = () => builder.mock.calls.filter(([, options]) => options.date === E)
beforeEach(() => {
  resetDayBuildAttemptsForTest()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-06-15T08:00:00Z'))
  vi.stubGlobal('fetch', () => {
    throw new Error('NETWORK FORBIDDEN')
  })
  vi.clearAllMocks()
  io.snapshots.clear()
  io.build = (code) => failed(code)
  io.publication = () => 'published'
  storage.read.mockImplementation(async (date) => ({
    payload: structuredClone(io.snapshots.get(date) ?? null),
    meta: { source: 'local', degraded: false },
  }))
  storage.list.mockImplementation(async () => [...io.snapshots.keys()])
  storage.write.mockImplementation(async (date, payload) => {
    io.snapshots.set(date, structuredClone(payload))
    return {}
  })
})
afterEach(async () => {
  await __internal.waitForBackgroundMerges()
  resetDayBuildAttemptsForTest()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('publication tri-state and independent hourly admission', () => {
  it.each(['published', 'unpublished', 'unknown'])(
    '%s shares all concurrent probes and uses its own memory',
    async (state) => {
      const fetcher = vi.fn(async () => state)
      const checker = createPublicationChecker(fetcher)
      const burst = () =>
        Promise.all(Array.from({ length: 120 }, () => checker.check('listed', 'margin', D)))
      expect(await burst()).toEqual(Array(120).fill(state))
      expect(fetcher).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(
        state === 'unpublished' ? 299_999 : state === 'unknown' ? 119_999 : 3_600_000
      )
      await burst()
      expect(fetcher).toHaveBeenCalledTimes(1)
      if (state !== 'published') {
        await vi.advanceTimersByTimeAsync(1)
        await burst()
        expect(fetcher).toHaveBeenCalledTimes(2)
      }
    }
  )
  it('unknown retries at 0,2,6,14,24,34 minutes; rejection and malformed results stay unknown', async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(new Error('transport')).mockResolvedValue(null)
    const checker = createPublicationChecker(fetcher)
    await checker.check('listed', 'institutional', D)
    let expectedCalls = 1
    for (const delay of [2, 4, 8, 10, 10]) {
      await vi.advanceTimersByTimeAsync(delay * 60_000 - 1)
      await checker.check('listed', 'institutional', D)
      expect(fetcher).toHaveBeenCalledTimes(expectedCalls)
      await vi.advanceTimersByTimeAsync(1)
      expect(await checker.check('listed', 'institutional', D)).toBe('unknown')
      expectedCalls += 1
      expect(fetcher).toHaveBeenCalledTimes(expectedCalls)
    }
  })
  it.each([
    ['unpublished', 12],
    ['unknown', 8],
    ['published', 1],
  ])('one hour of 100-way bursts: %s', async (state, expected) => {
    const fetcher = vi.fn(async () => state)
    const checker = createPublicationChecker(fetcher)
    // Half-open [16:00,17:00): every second is an independent request burst.
    for (let minute = 0; minute < 60; minute++) {
      await Promise.all(Array.from({ length: 100 }, () => checker.check('otc', 'margin', D)))
      await vi.advanceTimersByTimeAsync(60_000)
    }
    expect(fetcher).toHaveBeenCalledTimes(expected)
  })
  it('separate rolling guard rejects the 13th unpublished / 11th unknown; boundaries expire', () => {
    const now = Date.now()
    const receipts = (n, state) =>
      Array.from({ length: n }, (_, index) => ({ at: now - index * 1000, state }))
    expect(publicationHourlyAllowance(receipts(11, 'unpublished'), now)).toBe(true)
    expect(publicationHourlyAllowance(receipts(12, 'unpublished'), now)).toBe(false)
    expect(publicationHourlyAllowance(receipts(1, 'published'), now)).toBe(false)
    expect(publicationHourlyAllowance(receipts(9, 'unknown'), now)).toBe(true)
    expect(publicationHourlyAllowance(receipts(10, 'unknown'), now)).toBe(false)
    expect(publicationHourlyAllowance([{ at: now - 3_600_000, state: 'unknown' }], now)).toBe(true)
  })
  it('published expires at Taipei midnight, rather than UTC midnight', async () => {
    vi.setSystemTime(new Date('2026-06-15T15:59:59.999Z'))
    const fetcher = vi.fn(async () => 'published')
    const checker = createPublicationChecker(fetcher)
    await checker.check('listed', 'margin', D)
    await vi.advanceTimersByTimeAsync(1)
    expect(await checker.check('listed', 'margin', D)).toBe('unknown')
    expect(fetcher).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(await checker.check('listed', 'margin', D)).toBe('published')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it('unpublished cooldown and rolling receipts survive Taipei midnight', async () => {
    vi.setSystemTime(new Date('2026-06-15T15:59:00Z'))
    const fetcher = vi.fn(async () => 'unpublished')
    const checker = createPublicationChecker(fetcher)
    await checker.check('listed', 'margin', D)
    await vi.advanceTimersByTimeAsync(299_999)
    await checker.check('listed', 'margin', D)
    expect(fetcher).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await checker.check('listed', 'margin', D)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it('keys isolate market, dataset and requested day', async () => {
    const fetcher = vi.fn(async () => 'published')
    const checker = createPublicationChecker(fetcher)
    await Promise.all([
      checker.check('listed', 'margin', D),
      checker.check('listed', 'institutional', D),
      checker.check('otc', 'margin', D),
      checker.check('listed', 'margin', E),
    ])
    expect(fetcher).toHaveBeenCalledTimes(4)
  })
  it.each(['unpublished', 'published'])(
    'C3 cleanup removes expired %s dates only after TTL and every hourly receipt expire',
    async (state) => {
      const checker = createPublicationChecker(async () => state)
      const days = Array.from({ length: 24 }, (_, i) => `2026-05-${String(i + 1).padStart(2, '0')}`)
      for (const day of days) await checker.check('listed', 'margin', day)
      expect(checker.sizeForTest()).toBe(24)
      await vi.advanceTimersByTimeAsync(300_000)
      await checker.check('otc', 'margin', E)
      expect(checker.sizeForTest()).toBe(25) // TTL alone cannot erase hourly receipts.
      await vi.advanceTimersByTimeAsync(24 * 3_600_000)
      await checker.check('otc', 'institutional', E)
      expect(checker.sizeForTest()).toBe(1)
    }
  )
  it('C3 cleanup retains pending publication entries past an hour and never duplicates them', async () => {
    let release
    const fetcher = vi.fn(
      () =>
        new Promise((resolve) => {
          release = resolve
        })
    )
    const checker = createPublicationChecker(fetcher)
    const first = checker.check('listed', 'margin', E)
    await vi.advanceTimersByTimeAsync(3_600_001)
    const second = checker.check('listed', 'margin', E)
    expect(checker.sizeForTest()).toBe(1)
    expect(fetcher).toHaveBeenCalledTimes(1)
    release('unpublished')
    expect(await Promise.all([first, second])).toEqual(['unpublished', 'unpublished'])
  })
  it('C3 cleanup preserves saturated unknown backoff even after an idle hour', async () => {
    const fetcher = vi.fn(async () => 'unknown')
    const checker = createPublicationChecker(fetcher)
    await checker.check('listed', 'margin', E)
    for (const minutes of [2, 4, 8]) {
      await vi.advanceTimersByTimeAsync(minutes * 60_000)
      await checker.check('listed', 'margin', E)
    }
    await vi.advanceTimersByTimeAsync(3_600_001)
    await checker.check('listed', 'margin', E)
    expect(fetcher).toHaveBeenCalledTimes(5)
    await vi.advanceTimersByTimeAsync(599_999)
    await checker.check('listed', 'margin', E)
    expect(fetcher).toHaveBeenCalledTimes(5)
    await vi.advanceTimersByTimeAsync(1)
    await checker.check('listed', 'margin', E)
    expect(fetcher).toHaveBeenCalledTimes(6)
  })
})

describe('real handler D publication and market gates', () => {
  it('13:59:59 makes zero publication/D upstream calls, gates D, and sets the 600s minimum', async () => {
    vi.setSystemTime(new Date('2026-06-15T05:59:59Z'))
    const body = await request()
    expect(upstream).not.toHaveBeenCalled()
    expect(callsD()).toHaveLength(0)
    expect(dc(body)).toMatchObject({
      codes: { 2330: { terminal: 'unresolved', reason: 'gated-unpublished' } },
      awaiting: ['2330'],
      retryAfterSec: 600,
    })
  })
  it.each([
    ['unpublished', 12],
    ['unknown', 8],
    ['published', 1],
  ])('handler bursts share per-key one-hour limits: %s', async (state, expected) => {
    io.publication = () => state
    // 5 concurrent requests per minute, not 20, and the size must not divide 12. Receipts are
    // recorded on completion, so with the checker's pending-probe reuse removed a burst of N
    // makes N * ceil(12 / N) unpublished probes: 12 for N = 2/3/4/6 (that mutation would pass),
    // 15 for N = 5. At 5 all three counts go red (15/10/5 instead of 12/8/1), and the 100-way
    // checker bursts above still cover wide fan-out. Each real handler call costs ~3 ms
    // idle (mostly fresh Intl.DateTimeFormat construction in the Taipei clock helpers), so the
    // old 1,200 calls ran 4 s idle and timed out at 15 s on a loaded CI (PD-38, run 44447977418).
    for (let minute = 0; minute < 60; minute++) {
      const bodies = await Promise.all(Array.from({ length: 5 }, () => request()))
      expect(bodies.every((body) => dc(body).rowDays['2330'] == null)).toBe(true)
      await vi.advanceTimersByTimeAsync(60_000)
    }
    for (const market of ['listed', 'otc'])
      for (const dataset of ['institutional', 'margin']) {
        expect(
          upstream.mock.calls.filter(([m, ds]) => m === market && ds === dataset)
        ).toHaveLength(expected)
      }
  })
  it('a pending wrong-hint rejudgment remains shared across concurrent requests', async () => {
    const wrong = dcRow('2330', D)
    delete wrong.coreBuild.observations
    seed(D, [wrong])
    io.publication = (market) => (market === 'otc' ? 'published' : 'unpublished')
    let release
    io.build = (code, date) =>
      date === D
        ? new Promise((resolve) => {
            release = () => resolve(dcRow(code, date, 'otc'))
          })
        : failed(code)
    const first = request()
    await vi.advanceTimersByTimeAsync(0)
    const second = request()
    await vi.advanceTimersByTimeAsync(0)
    expect(callsD()).toHaveLength(1)
    release()
    for (const body of await Promise.all([first, second]))
      expect(dc(body).codes['2330'].terminal).toBe('live-D')
  })
  it('13:59:59 has zero total upstream/build dispatch when E is in its failure cooldown', async () => {
    vi.setSystemTime(new Date('2026-06-15T05:59:58Z'))
    await request() // E may be tried independently of the D-only clock gate.
    vi.clearAllMocks()
    vi.setSystemTime(new Date('2026-06-15T05:59:59Z'))
    const body = await request()
    expect(upstream).not.toHaveBeenCalled()
    expect(builder).not.toHaveBeenCalled()
    expect(dc(body).codes['2330']).toMatchObject({
      terminal: 'unresolved',
      reason: 'gated-unpublished',
    })
  })
  it('a hung publication check uses the same deadline; E runs independently and D never dispatches late', async () => {
    const releases = []
    io.publication = () =>
      new Promise((resolve) => {
        releases.push(resolve)
      })
    const pending = request()
    await vi.advanceTimersByTimeAsync(25_000)
    const body = await pending
    expect(callsD()).toHaveLength(0)
    expect(callsE()).toHaveLength(1)
    expect(dc(body).codes['2330'].reason).toBe('deadline-not-dispatched')
    for (const release of releases) release('unknown')
    await vi.advanceTimersByTimeAsync(0)
  })
  it('C1 hung publication never blocks historical DC rows while the D deadline expires', async () => {
    vi.setSystemTime(new Date('2026-06-16T08:00:00Z')) // Tue; D-1=E=Mon.
    seed(D, [dcRow('2330', D)])
    seed(E, [dcRow('2317', E)])
    const releases = []
    io.publication = () =>
      new Promise((resolve) => {
        releases.push(resolve)
      })
    const pending = request(['2330', '2317', '2454'], '2026-06-16')
    await vi.advanceTimersByTimeAsync(0)
    expect(storage.read.mock.calls.map(([day]) => day)).toContain(D)
    expect(storage.read.mock.calls.map(([day]) => day)).toContain(E)
    await vi.advanceTimersByTimeAsync(25_000)
    const body = await pending
    expect(dc(body).rowDays).toEqual({ 2330: D, 2317: E })
    expect(dc(body).codes).toMatchObject({
      2330: { terminal: 'key:2026-06-15', reason: null },
      2317: { terminal: 'key:2026-06-12', reason: null },
      2454: { terminal: 'unresolved', reason: 'deadline-not-dispatched' },
    })
    expect(body.holdings.find((row) => row.code === '2330').asOf.inst).toBe(D)
    expect(body.holdings.find((row) => row.code === '2317').asOf.inst).toBe(E)
    expect(builder.mock.calls.filter(([, options]) => options.date === '2026-06-16')).toHaveLength(
      0
    )
    for (const release of releases) release('unknown')
    await vi.advanceTimersByTimeAsync(0)
  })
  it('C1 a 9 second probe leaves only the first six 2 second D builds inside dispatch cutoff', async () => {
    io.publication = () => new Promise((resolve) => setTimeout(() => resolve('published'), 9000))
    io.build = (code, date) =>
      date === D
        ? new Promise((resolve) => setTimeout(() => resolve(dcRow(code, date)), 2000))
        : failed(code)
    const codes = Array.from({ length: 32 }, (_, i) => String(5000 + i))
    const pending = request(codes)
    await vi.advanceTimersByTimeAsync(8999)
    expect(callsD()).toHaveLength(0)
    expect(callsE()).toHaveLength(32)
    await vi.advanceTimersByTimeAsync(1)
    expect(callsD()).toHaveLength(6)
    await vi.advanceTimersByTimeAsync(2000)
    const body = await pending
    expect(callsD()).toHaveLength(6)
    for (const code of codes.slice(0, 6)) expect(dc(body).codes[code].terminal).toBe('live-D')
    for (const code of codes.slice(6))
      expect(dc(body).codes[code]).toMatchObject({
        terminal: 'unresolved',
        reason: 'deadline-not-dispatched',
      })
  })
  it('14:00:00 probes all four keys and admits a ready market; all D clears awaiting', async () => {
    vi.setSystemTime(new Date('2026-06-15T06:00:00Z'))
    io.build = (code, date) => dcRow(code, date)
    const body = await request()
    expect(upstream).toHaveBeenCalledTimes(4)
    expect(callsD()).toHaveLength(1)
    expect(dc(body).codes['2330'].terminal).toBe('live-D')
    expect(dc(body)).not.toHaveProperty('awaiting')
    expect(dc(body)).not.toHaveProperty('retryAfterSec')
  })
  it('historical D is not gated by today’s pre-14:00 clock', async () => {
    vi.setSystemTime(new Date('2026-06-16T00:00:00Z'))
    io.build = (code, date) => dcRow(code, date)
    expect(dc(await request()).codes['2330'].terminal).toBe('live-D')
    expect(upstream).toHaveBeenCalledTimes(4)
    expect(storage.write).not.toHaveBeenCalled()
  })
  it.each([
    ['listed', true, false, true],
    ['listed', false, false, false],
    [null, false, true, true],
    [null, false, false, false],
  ])('hint %s, readiness listed=%s otc=%s', async (hint, listed, otc, admitted) => {
    if (hint) {
      const row = dcRow('2330', D)
      delete row.coreBuild.observations
      seed(D, [row])
    }
    io.publication = (market, dataset) =>
      (market === 'listed' ? listed : otc) && dataset === 'institutional'
        ? 'published'
        : (market === 'listed' ? listed : otc)
          ? 'published'
          : 'unpublished'
    io.build = (code) => failed(code)
    const body = await request()
    expect(callsD()).toHaveLength(admitted ? 1 : 0)
    if (!admitted) expect(dc(body).codes['2330'].reason).toBe('gated-unpublished')
    // The market is not supplied by the gate; only the builder decides it.
    for (const [, options] of builder.mock.calls) expect(options).not.toHaveProperty('market')
  })
  it('first non-DC build keeps awaiting, even before a backoff response exists', async () => {
    const body = await request()
    expect(dc(body)).toMatchObject({
      codes: { 2330: { reason: 'build-not-day-complete' } },
      awaiting: ['2330'],
      retryAfterSec: 600,
    })
  })
  it('wrong hint rejudges at most once per five minutes even after DC success, records actual market', async () => {
    const wrong = dcRow('2330', D)
    delete wrong.coreBuild.observations
    seed(D, [wrong])
    io.publication = (market) => (market === 'otc' ? 'published' : 'unpublished')
    io.build = (code, date) => (date === D ? dcRow(code, date, 'otc') : failed(code))
    storage.write.mockResolvedValue({}) // DC success cannot replace the fixture key.
    const first = await request()
    expect(first.holdings[0].coreBuild.market).toBe('otc')
    expect(callsD()).toHaveLength(1)
    for (const elapsed of [0, 299_999]) {
      await vi.advanceTimersByTimeAsync(elapsed)
      expect(dc(await request()).codes['2330'].reason).toBe('backoff')
      expect(callsD()).toHaveLength(1)
    }
    await vi.advanceTimersByTimeAsync(1)
    expect(dc(await request()).codes['2330'].terminal).toBe('live-D')
    expect(callsD()).toHaveLength(2)
    // Now recorded OTC hint is ready, so normal DC success has no attempt backoff.
    await request()
    expect(callsD()).toHaveLength(3)
  })
  it('C3 cleanup removes idle market and rejudgment dates without shortening the five minute gate', async () => {
    const days = ['2026-06-01', '2026-06-02', '2026-06-03', '2026-06-04', '2026-06-05']
    const codes = ['6000', '6001', '6002', '6003', '6004']
    for (const [index, day] of days.entries()) {
      const wrong = dcRow(codes[index], day)
      delete wrong.coreBuild.observations
      seed(day, [wrong])
    }
    io.publication = (market) => (market === 'otc' ? 'published' : 'unpublished')
    io.build = (code, date) => dcRow(code, date, 'otc')
    for (const [index, day] of days.entries()) await request([codes[index]], day)
    expect(dayBuildStateSizesForTest()).toEqual({ attempts: 0, markets: 5, rejudgments: 5 })
    await vi.advanceTimersByTimeAsync(299_999)
    await request([codes[0]], days[0])
    expect(
      builder.mock.calls.filter(([code, options]) => code === codes[0] && options.date === days[0])
    ).toHaveLength(1)
    // A request with an exact DC still performs cleanup; it need not start a build.
    seed(D, [dcRow('2454', D)])
    await vi.advanceTimersByTimeAsync(1)
    await request(['2454'])
    expect(dayBuildStateSizesForTest()).toEqual({ attempts: 0, markets: 5, rejudgments: 0 })
    await vi.advanceTimersByTimeAsync(24 * 3_600_000)
    await request(['2454'])
    expect(dayBuildStateSizesForTest()).toEqual({ attempts: 0, markets: 0, rejudgments: 0 })
  })
  it('C3 cleanup keeps a pending market rejudgment beyond its window until the build settles', async () => {
    const wrong = dcRow('2330', D)
    delete wrong.coreBuild.observations
    seed(D, [wrong])
    io.publication = (market) => (market === 'otc' ? 'published' : 'unpublished')
    let release
    io.build = (code, date) =>
      date === D
        ? new Promise((resolve) => {
            release = () => resolve(dcRow(code, date, 'otc'))
          })
        : failed(code)
    const first = request()
    await vi.advanceTimersByTimeAsync(25_000)
    await first
    await vi.advanceTimersByTimeAsync(24 * 3_600_000)
    const second = request()
    await vi.advanceTimersByTimeAsync(0)
    expect(dayBuildStateSizesForTest()).toEqual({ attempts: 1, markets: 0, rejudgments: 1 })
    expect(callsD()).toHaveLength(1)
    release()
    expect(dc(await second).codes['2330'].terminal).toBe('live-D')
  })
  it.each([
    ['2026-06-15T00:00:00Z', 3600],
    ['2026-06-15T05:40:00Z', 1200],
    ['2026-06-15T06:00:00Z', 600],
  ])('awaiting retains older DC, retryAfterSec at %s', async (clock, expected) => {
    vi.setSystemTime(new Date(clock))
    io.publication = () => 'unpublished'
    seed(E, [dcRow('2330', E)])
    expect(dc(await request())).toMatchObject({
      rowDays: { 2330: E },
      awaiting: ['2330'],
      retryAfterSec: expected,
    })
  })
})

describe('real handler E retarget memo, deadlines and phase concurrency', () => {
  beforeEach(() => {
    io.publication = () => 'unpublished'
  })
  it('only targets after E was read, serves E ahead of older history, memo hits and never writes any key', async () => {
    seed('2026-06-11', [dcRow('2330', '2026-06-11')])
    io.build = (code, date) => {
      expect(storage.read.mock.calls.map(([key]) => key)).toContain(E)
      return dcRow(code, date)
    }
    expect(dc(await request()).codes['2330'].terminal).toBe('retarget-live')
    expect(callsE()).toHaveLength(1)
    expect(storage.write).not.toHaveBeenCalled()
    expect([...io.snapshots.keys()]).toEqual(['2026-06-11'])
    expect(dc(await request()).codes['2330'].terminal).toBe('retarget-memo')
    expect(callsE()).toHaveLength(1)
  })
  it.each([D, E])('owning day %s already found never retargets', async (day) => {
    seed(day, [dcRow('2330', day)])
    expect(dc(await request()).rowDays).toEqual({ 2330: day })
    expect(callsE()).toHaveLength(0)
  })
  it('memo accepts DC(E) only, failures back off exactly five minutes', async () => {
    io.build = (code) => dcRow(code, '2026-06-11')
    expect(dc(await request()).codes['2330'].terminal).toBe('unresolved')
    io.build = (code, date) => dcRow(code, date)
    for (const elapsed of [0, 299_999]) {
      await vi.advanceTimersByTimeAsync(elapsed)
      expect(dc(await request()).codes['2330'].terminal).toBe('unresolved')
      expect(callsE()).toHaveLength(1)
    }
    await vi.advanceTimersByTimeAsync(1)
    expect(dc(await request()).codes['2330'].terminal).toBe('retarget-live')
    expect(callsE()).toHaveLength(2)
    expect(dc(await request()).codes['2330'].terminal).toBe('retarget-memo')
    expect(storage.write).not.toHaveBeenCalled()
  })
  it('257th memo entry evicts LRU, hits refresh recency', async () => {
    io.build = (code, date) => dcRow(code, date)
    const codes = Array.from({ length: 257 }, (_, i) => String(3000 + i))
    for (let index = 0; index < 256; index += 32) await request(codes.slice(index, index + 32))
    expect(callsE()).toHaveLength(256)
    expect(dc(await request([codes[0]])).codes[codes[0]].terminal).toBe('retarget-memo')
    await request([codes[256]])
    expect(dc(await request([codes[0]])).codes[codes[0]].terminal).toBe('retarget-memo')
    expect(dc(await request([codes[1]])).codes[codes[1]].terminal).toBe('retarget-live')
    expect(callsE()).toHaveLength(258)
  })
  it('memo expires at Taipei midnight, including historical-D requests', async () => {
    vi.setSystemTime(new Date('2026-06-15T15:59:59.999Z'))
    io.build = (code, date) => dcRow(code, date)
    expect(dc(await request()).codes['2330'].terminal).toBe('retarget-live')
    await vi.advanceTimersByTimeAsync(1)
    expect(dc(await request()).codes['2330'].terminal).toBe('retarget-live')
    expect(callsE()).toHaveLength(2)
  })
  it('different E days never share a memo entry for the same code', async () => {
    io.build = (code, date) => dcRow(code, date)
    expect(dc(await request()).codes['2330'].terminal).toBe('retarget-live')
    expect(dc(await request(['2330'], '2026-06-16')).rowDays).toEqual({ 2330: D })
    expect(builder.mock.calls.filter(([, options]) => options.date === D)).toHaveLength(1)
    expect(dc(await request()).codes['2330'].terminal).toBe('retarget-memo')
  })
  it('late E result is discarded, never memoized or persisted; pending request still shares one build', async () => {
    let release
    io.build = (code, date) =>
      new Promise((resolve) => {
        release = () => resolve(dcRow(code, date))
      })
    const pending = request()
    await vi.advanceTimersByTimeAsync(25_000)
    expect(dc(await pending).codes['2330'].terminal).toBe('unresolved')
    release()
    await vi.advanceTimersByTimeAsync(0)
    io.build = (code, date) => dcRow(code, date)
    expect(dc(await request()).codes['2330'].terminal).toBe('retarget-live')
    expect(callsE()).toHaveLength(2)
    expect(storage.write).not.toHaveBeenCalled()
  })
  it('E completion at absolute deadline is discarded even before the timeout callback runs', async () => {
    let release
    const startedAt = Date.now()
    io.build = (code, date) =>
      new Promise((resolve) => {
        release = () => resolve(dcRow(code, date))
      })
    const pending = request()
    await vi.advanceTimersByTimeAsync(0)
    vi.setSystemTime(startedAt + 25_000) // Move Date only; do not execute timer callbacks.
    release()
    expect(dc(await pending).codes['2330'].terminal).toBe('unresolved')
    io.build = (code, date) => dcRow(code, date)
    expect(dc(await request()).codes['2330'].terminal).toBe('retarget-live')
    expect(callsE()).toHaveLength(2)
    expect(storage.write).not.toHaveBeenCalled()
  })
  it('shared absolute cutoff stops E dispatch after a slow E key read', async () => {
    const read = storage.read.getMockImplementation()
    storage.read.mockImplementation(async (key) => {
      if (key === E) await new Promise((resolve) => setTimeout(resolve, 10_000))
      return read(key)
    })
    const pending = request()
    await vi.advanceTimersByTimeAsync(10_000)
    await pending
    expect(callsE()).toHaveLength(0)
  })
  it('C2 a slow E key read serves a memo hit after cutoff but never dispatches a memo miss', async () => {
    io.build = (code, date) => dcRow(code, date)
    expect(dc(await request()).codes['2330'].terminal).toBe('retarget-live')
    expect(callsE()).toHaveLength(1)
    const read = storage.read.getMockImplementation()
    storage.read.mockImplementation(async (key) => {
      if (key === E) await new Promise((resolve) => setTimeout(resolve, 10_001))
      return read(key)
    })
    const pending = request(['2330', '2317'])
    await vi.advanceTimersByTimeAsync(10_001)
    const body = await pending
    expect(dc(body).codes['2330'].terminal).toBe('retarget-memo')
    expect(dc(body).rowDays).toEqual({ 2330: E })
    expect(dc(body).codes['2317'].terminal).toBe('unresolved')
    expect(callsE()).toHaveLength(1)
    expect(callsD()).toHaveLength(0)
    expect(storage.write).not.toHaveBeenCalled()
  })
  it('C2 an E memo hit is still discarded at the absolute 25 second deadline', async () => {
    io.build = (code, date) => dcRow(code, date)
    await request()
    const read = storage.read.getMockImplementation()
    storage.read.mockImplementation(async (key) => {
      if (key === E) await new Promise((resolve) => setTimeout(resolve, 25_000))
      return read(key)
    })
    const pending = request()
    await vi.advanceTimersByTimeAsync(25_000)
    expect(dc(await pending).codes['2330'].terminal).toBe('unresolved')
    expect(callsE()).toHaveLength(1)
  })
  it('D/E coexist at six each across concurrent requests, total never exceeds twelve; D wins E', async () => {
    io.publication = () => 'published'
    const active = { [D]: 0, [E]: 0 }
    const peak = { [D]: 0, [E]: 0, total: 0 }
    const releases = []
    io.build = (code, date) =>
      new Promise((resolve) => {
        active[date]++
        peak[date] = Math.max(peak[date], active[date])
        peak.total = Math.max(peak.total, active[D] + active[E])
        releases.push(() => {
          active[date]--
          resolve(dcRow(code, date))
        })
      })
    const codes = Array.from({ length: 12 }, (_, i) => String(4000 + i))
    const requests = [
      request(codes.slice(0, 6)),
      request(codes.slice(6)),
      request(codes.slice(0, 6)),
    ]
    await vi.advanceTimersByTimeAsync(0)
    expect(peak).toEqual({ [D]: 6, [E]: 6, total: 12 })
    // Wait beyond dispatch cutoff to prove queued builds cannot start late.
    await vi.advanceTimersByTimeAsync(10_000)
    for (const release of releases) release()
    const bodies = await Promise.all(requests)
    expect(peak).toEqual({ [D]: 6, [E]: 6, total: 12 })
    expect(builder.mock.calls).toHaveLength(12)
    expect(bodies[0].meta.sections.holdings.dayCompleteness.rowDays).toEqual(
      Object.fromEntries(codes.slice(0, 6).map((code) => [code, D]))
    )
    expect(storage.write.mock.calls.every(([key]) => key === D)).toBe(true)
  })
})
