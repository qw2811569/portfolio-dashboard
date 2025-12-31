// @vitest-environment node
// Real HTTP handler/builder/winner; isolated in-memory CAS store, raw adapters,
// fixed clock. Expected days/counts/values below are fixture constants.
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import {
  completeFixture,
  fixtureCompletion,
  fixtureSource,
} from '../fixtures/chips-complete-day.js'
const io = vi.hoisted(() => ({
  snapshots: new Map(),
  versions: new Map(),
  faults: new Map(),
  inst: new Map(),
  margin: new Map(),
  inventory: null,
  buildDelay: null,
}))
const storage = vi.hoisted(() => ({
  read: vi.fn(),
  list: vi.fn(),
  version: vi.fn(),
  write: vi.fn(),
}))
// This suite isolates the existing D/writer contract; PR-1b's real publication
// controller and E path are exercised in chips-overview.publication.test.js.
vi.mock('../../api/_lib/chips/publication-check.js', async (original) => ({
  ...(await original()),
  readPublicationReadiness: async () => ({ listed: true, otc: true }),
}))
vi.mock('../../api/_lib/chips/retarget-day.js', () => ({
  readRetargetDay: async () => null,
  resetRetargetDaysForTest: () => {},
}))
vi.mock('../../api/_lib/chips-snapshot-store.js', () => ({
  CHIPS_BASELINE_CALENDAR_DAYS: 20,
  readChipsSnapshotWithMeta: storage.read,
  listChipsSnapshotStoreDates: storage.list,
  readChipsSnapshotWithVersion: storage.version,
  writeChipsSnapshotIfVersion: storage.write,
  isVersionConflictError: (e) => e?.name === 'VersionConflictError',
}))
vi.mock('../../api/_lib/require-portfolio.js', () => ({
  requirePortfolioOrLocalDev: () => ({}),
  PortfolioAccessError: class extends Error {},
}))
vi.mock('../../api/_lib/chips/focus-series.js', () => ({
  fetchChipPriceSeries: async () => ({ rows: [] }),
}))
vi.mock('../../api/_lib/twse-market-data.js', () => ({ fetchListedStocksCatalog: async () => [] }))
vi.mock('../../src/lib/chipsCoreObservation.js', async (original) => ({
  ...(await original()),
  chipsObservationCompletion: fixtureCompletion,
}))
vi.mock('../../src/lib/dataAdapters/twseInstitutionalAdapter.js', () => ({
  fetchInstitutionalFromOfficialSourceResult: vi.fn(async (code) => {
    if (!io.inst.has(code)) throw new Error('fixture unpublished')
    return structuredClone(io.inst.get(code))
  }),
}))
vi.mock('../../src/lib/dataAdapters/twseMarginAdapter.js', () => ({
  fetchMarginFromOfficialSourceResult: async (code) => {
    if (!io.margin.has(code)) throw new Error('fixture unpublished')
    return structuredClone(io.margin.get(code))
  },
}))
vi.mock('../../src/lib/dataAdapters/tdccLargeHolderAdapter.js', () => ({
  getTdccHoldingRowsForStock: async () => [],
}))
vi.mock('../../api/_lib/chips/build-record.js', async (original) => {
  const actual = await original()
  return {
    ...actual,
    buildHoldingChipRecord: async (...args) => {
      if (io.buildDelay) await io.buildDelay(args[0])
      return actual.buildHoldingChipRecord(...args)
    },
  }
})
const { default: handler, __internal } = await import('../../api/chips-overview.js')
const { fetchInstitutionalFromOfficialSourceResult: instAdapter } =
  await import('../../src/lib/dataAdapters/twseInstitutionalAdapter.js')
const { HOLDINGS_TERMINAL_STATES, HOLDINGS_UNRESOLVED_REASONS } =
  await import('../../api/_lib/chips/holdings-day-reader.js')
const D = '2026-06-15' // Monday; E is Friday 2026-06-12.
const E = '2026-06-12'
const row = (code, day, value = 111) =>
  completeFixture(
    {
      code,
      inst: value,
      margin: 2,
      big: null,
      status: 'partial',
      verdict: '觀察',
      isFallback: true,
    },
    day
  )
const seed = (day, rows) =>
  io.snapshots.set(day, {
    date: day,
    generatedAt: `${day}T08:00:00.000Z`,
    holdings: Object.fromEntries(rows.map((r) => [r.code, r])),
  })
const minus = (n) => {
  const d = new Date(`${D}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - n)
  return d.toISOString().slice(0, 10)
}
function live(code, { ownDay = D, partial = false, lineage = true } = {}) {
  const days = ['2026-06-09', '2026-06-10', '2026-06-11', E, ownDay]
  for (const [metric, map] of [
    ['institutional', io.inst],
    ['margin', io.margin],
  ]) {
    const data = days.map((date, i) =>
      metric === 'institutional'
        ? { date, code, foreignNet: 100000, investmentNet: 0, dealerNet: 0 }
        : { date, code, marginBalance: 100 + i }
    )
    const value = {
      data,
      rows: data,
      isPartial: partial,
      errors: partial ? [{ reason: 'fixture gap' }] : [],
      provenance: { source: 'twse', freshness: 'live' },
    }
    map.set(code, lineage ? fixtureSource(value, metric, code) : value)
  }
}
async function request(date = D, codes = ['2330']) {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code
      return this
    },
    json(body) {
      this.body = body
    },
    setHeader() {},
  }
  const body = { portfolioId: 'me', codes }
  if (date !== undefined) body.date = date
  await handler({ method: 'POST', body }, res)
  expect(res.statusCode).toBe(200)
  // Let the already-started best-effort CAS promise settle before assertions.
  for (let i = 0; i < 12; i++) await Promise.resolve()
  return res.body
}
const dc = (body) => body.meta.sections.holdings.dayCompleteness
const { resetDayBuildAttemptsForTest } = await import('../../api/_lib/chips/holdings-day-reader.js')
beforeEach(() => {
  resetDayBuildAttemptsForTest()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-06-15T08:00:00.000Z'))
  vi.stubGlobal('fetch', () => {
    throw new Error('NETWORK FORBIDDEN')
  })
  vi.clearAllMocks()
  io.snapshots.clear()
  io.versions.clear()
  io.faults.clear()
  io.inst.clear()
  io.margin.clear()
  io.inventory = null
  io.buildDelay = null
  storage.read.mockImplementation(async (date) => {
    if (io.faults.has(date)) throw io.faults.get(date)
    return {
      payload: structuredClone(io.snapshots.get(date) ?? null),
      meta: { source: 'local', degraded: false },
    }
  })
  storage.list.mockImplementation(async () => {
    if (io.inventory instanceof Error) throw io.inventory
    return io.inventory ?? [...io.snapshots.keys()]
  })
  storage.version.mockImplementation(async (date) => ({
    payload: structuredClone(io.snapshots.get(date) ?? null),
    versionToken: io.versions.get(date) ?? null,
  }))
  storage.write.mockImplementation(async (date, payload, expected) => {
    if (expected !== (io.versions.get(date) ?? null)) {
      throw Object.assign(new Error('fixture CAS conflict'), { name: 'VersionConflictError' })
    }
    io.snapshots.set(date, structuredClone(payload))
    io.versions.set(date, (io.versions.get(date) ?? 0) + 1)
    return {}
  })
})
afterEach(async () => {
  await __internal.waitForBackgroundMerges()
  resetDayBuildAttemptsForTest()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('DC request/date/own-day admission', () => {
  for (const mode of ['omitted', 'null', 'explicit']) {
    for (const [phase, time, published] of [
      ['preopen', '2026-06-15T00:00:00Z', false],
      ['intraday', '2026-06-15T02:00:00Z', false],
      ['unpublished', '2026-06-15T07:00:00Z', false],
      ['complete', '2026-06-15T08:00:00Z', true],
    ])
      it(`${mode} × ${phase} uses only a verified own day`, async () => {
        vi.setSystemTime(new Date(time))
        seed(E, [row('2330', E, 111)])
        if (published) live('2330')
        else live('2330', { ownDay: '2026-06-11' })
        // Omitted exercised through the real handler, not request's default arg.
        const body =
          mode === 'omitted'
            ? await (() => {
                const res = {
                  status() {
                    return this
                  },
                  json(v) {
                    this.body = v
                  },
                  setHeader() {},
                }
                return handler(
                  { method: 'POST', body: { portfolioId: 'me', codes: ['2330'] } },
                  res
                ).then(() => res.body)
              })()
            : await request(mode === 'null' ? null : D)
        expect(body.provenance.resolvedTradingDay).toBe(published ? D : E)
        expect(body.meta.freshness.asOf).toBe(published ? D : E)
        expect(dc(body).rowDays).toEqual({ 2330: published ? D : E })
        expect(dc(body).codes['2330'].terminal).toBe(published ? 'live-D' : `key:${E}`)
        expect(body.holdings[0].inst).toBe(published ? 500 : 111)
        expect(storage.write).toHaveBeenCalledTimes(published ? 1 : 0)
        if (published) expect(io.snapshots.get(D).holdings['2330'].asOf.inst).toBe(D)
      })
  }
  it('exact DC takes priority over live; half-finished exact key cannot suppress build or walkback', async () => {
    const half = row('2454', D, 999)
    delete half.coreBuild.observations
    seed(D, [row('2330', D, 222), half])
    seed(E, [row('2454', E, 333)])
    const body = await request(D, ['2454', '2330'])
    expect(body.holdings.map((r) => r.inst)).toEqual([333, 222])
    expect(dc(body).codes).toMatchObject({
      2330: { terminal: 'exact' },
      2454: { terminal: `key:${E}` },
    })
    expect(instAdapter.mock.calls.map(([code]) => code)).toEqual(['2454'])
    expect(body.provenance.resolvedTradingDay).toBe(D)
    expect(dc(body).rowDays).toEqual({ 2454: E, 2330: D })
    expect(body.meta.cacheHit).toBe(false)
  })
  it('all exact DC rows certify cacheHit; generatedAt age does not override DC', async () => {
    seed(E, [row('2330', E, 111), row('2454', E, 222)])
    io.snapshots.get(E).generatedAt = '2000-01-01T00:00:00.000Z'
    const body = await request(E, ['2330', '2454'])
    expect(body.meta.cacheHit).toBe(true)
    expect(body.provenance.status).toBe('live')
    expect(body.meta.freshness).toMatchObject({ status: 'fresh', asOf: E })
    expect(body.provenance.resolvedTradingDay).toBe(E)
    expect(body.holdings.map((r) => r.inst)).toEqual([111, 222])
    expect(instAdapter).not.toHaveBeenCalled()
  })
  it('a degraded older sibling makes the response degraded even when S storage is healthy', async () => {
    seed(D, [row('2330', D)])
    seed(E, [row('2454', E)])
    const read = storage.read.getMockImplementation()
    storage.read.mockImplementation(async (key) => {
      const value = await read(key)
      if (key === E) value.meta.degraded = true
      return value
    })
    const body = await request(D, ['2330', '2454'])
    expect(body.provenance.status).toBe('degraded')
    expect(body.provenance.resolvedTradingDay).toBe(D)
    expect(dc(body).rowDays).toEqual({ 2330: D, 2454: E })
  })
  it('each code finds its own newest row; a newer sibling never hides an older DC row', async () => {
    seed(E, [row('2330', E, 111)])
    seed('2026-06-11', [row('2330', '2026-06-11', 999), row('2454', '2026-06-11', 222)])
    seed('2026-06-10', [row('2454', '2026-06-10', 999)])
    const body = await request(D, ['2454', '2330'])
    expect(body.holdings.map((r) => r.inst)).toEqual([222, 111])
    expect(body.provenance.resolvedTradingDay).toBe(E)
    expect(body.meta.freshness.asOf).toBe(E)
    expect(dc(body).rowDays).toEqual({ 2330: E, 2454: '2026-06-11' })
  })
  for (const bad of ['behind', 'no-lineage', 'partial', 'bad-domain', 'mislabeled-key']) {
    it(`live/write own-day negative: ${bad}`, async () => {
      live('2330', {
        ownDay: bad === 'behind' ? '2026-06-11' : D,
        lineage: bad !== 'no-lineage',
        partial: bad === 'partial',
      })
      if (bad === 'bad-domain') {
        // Noncanonical domain can be present in the store but is not reader authority.
        const invalid = row('2330', D, 999)
        invalid.coreBuild.domain.requestedStartDate = '2026-06-05'
        seed(D, [invalid])
        io.inst.clear()
        io.margin.clear()
      }
      if (bad === 'mislabeled-key') {
        seed(D, [row('2330', E, 999)])
        io.inst.clear()
        io.margin.clear()
      }
      const body = await request()
      expect(body.holdings[0].inst).toBeNull()
      expect(body.provenance.resolvedTradingDay).toBeNull()
      expect(dc(body).rowDays).toEqual({})
      expect(dc(body).codes['2330']).toMatchObject({
        terminal: 'unresolved',
        reason: 'build-not-day-complete',
      })
      expect(body.provenance.status).toBe('degraded')
      expect(storage.write).not.toHaveBeenCalled()
    })
  }
  it('explicit historical day may serve DC live, but cannot write its key', async () => {
    vi.setSystemTime(new Date('2026-06-16T08:00:00Z'))
    live('2330')
    const body = await request(D)
    expect(body.holdings[0].inst).toBe(500)
    expect(body.provenance.resolvedTradingDay).toBe(D)
    expect(storage.write).not.toHaveBeenCalled()
  })
})

describe('bounded shared read search and history', () => {
  it.each([16, 17])('day %s: walkback includes 16; 17 requires inventory', async (back) => {
    // D=2026-06-18(Thu): D-16=2026-06-02(Tue), D-17=2026-06-01(Mon).
    const bound = '2026-06-18'
    const day = back === 16 ? '2026-06-02' : '2026-06-01'
    seed(day, [row('2330', day, 444)])
    io.inventory = [] // Walkback does not depend on inventory listing it.
    const body = await request(bound)
    expect(body.holdings[0].inst).toBe(back === 16 ? 444 : null)
    expect(dc(body).rowDays).toEqual(back === 16 ? { 2330: day } : {})
    // Focus has its own history lookup; inspect core's actual scan only.
    expect(body.meta.sections.holdings.scannedDates).toHaveLength(17)
    expect(body.meta.sections.holdings.scannedDates).not.toContain('2026-06-01')
  })
  it('inventory includes D-17 and shares all snapshot reads with focus and sector', async () => {
    seed('2026-05-29', [row('2330', '2026-05-29', 444)])
    const body = await request()
    expect(body.holdings[0].inst).toBe(444)
    expect(dc(body).codes['2330'].terminal).toBe('key:2026-05-29')
    const keys = storage.read.mock.calls.map(([key]) => key)
    expect(new Set(keys).size).toBe(keys.length)
    expect(storage.list).toHaveBeenCalledTimes(1)
  })
  for (const position of [60, 61])
    it(`inventory item ${position} obeys the 60-key cap`, async () => {
      const dates = Array.from({ length: 61 }, (_, i) => minus(17 + i))
      // Make the target trading day without relying on production calendar helpers:
      // 60th = 2026-03-31(Tue); 61st = 2026-03-30(Mon).
      expect(dates[59]).toBe('2026-03-31')
      expect(dates[60]).toBe('2026-03-30')
      io.inventory = [...dates].reverse()
      seed(dates[position - 1], [row('2330', dates[position - 1], 444)])
      const body = await request()
      expect(body.holdings[0].inst).toBe(position === 60 ? 444 : null)
      expect(body.meta.sections.holdings.scannedDates).toHaveLength(77)
      expect(body.meta.sections.holdings.scannedDates).not.toContain('2026-03-30')
      expect(storage.read.mock.calls.filter(([key]) => key === '2026-03-30')).toHaveLength(0)
    })
  it('continues past a read error to a verified row, degrades, and never writes after exact D error', async () => {
    io.faults.set(D, new Error('exact fault'))
    io.faults.set('2026-06-14', new Error('old fault'))
    live('2454')
    seed(E, [row('2330', E, 111)])
    const body = await request(D, ['2330', '2454'])
    expect(body.holdings.map((r) => r.inst)).toEqual([111, 500])
    expect(body.provenance.status).toBe('degraded')
    expect(dc(body).readErrors.map((e) => e.date)).toEqual([D, '2026-06-14'])
    expect(storage.write).not.toHaveBeenCalled()
    const keys = storage.read.mock.calls.map(([key]) => key)
    expect(new Set(keys).size).toBe(keys.length)
  })
  it.each([null, undefined, false, 0, ''])(
    'a falsy storage rejection %s is still an error and forbids writes',
    async (rejection) => {
      io.faults.set(D, rejection)
      live('2330')
      const body = await request()
      expect(body.holdings[0].inst).toBe(500)
      expect(body.provenance.status).toBe('degraded')
      expect(dc(body).readErrors).toEqual([{ date: D, errorCode: 'SNAPSHOT_READ_ERROR' }])
      expect(storage.write).not.toHaveBeenCalled()
    }
  )
  for (const kind of ['zero-history', 'has-unverified-history', 'unknown', 'capped'])
    it(`history ${kind} is honest`, async () => {
      if (kind === 'has-unverified-history') {
        const legacy = row('2330', E, 444)
        delete legacy.coreBuild
        seed(E, [legacy])
      }
      if (kind === 'unknown') io.inventory = new Error('inventory offline')
      if (kind === 'capped') io.inventory = Array.from({ length: 61 }, (_, i) => minus(17 + i))
      const body = await request()
      expect(dc(body).codes['2330'].history).toBe(kind === 'capped' ? 'unknown' : kind)
      expect(body.holdings[0].reason).toBe(kind === 'zero-history' ? '尚無歷史資料' : '資料未齊')
      expect(body.holdings[0].inst).toBeNull()
      if (kind === 'unknown') {
        expect(body.provenance.status).toBe('degraded')
        expect(dc(body).codes['2330'].reason).toBe('inventory-error')
      }
    })
  it('a present unusable row and an unread/future key cannot prove zero history', async () => {
    seed(E, [{ code: '2330', status: 'fetch_failed', inst: null }])
    io.inventory = [E, '2026-06-16']
    const body = await request()
    expect(dc(body).codes['2330'].history).toBe('unknown')
    expect(body.holdings[0].reason).toBe('資料未齊')
  })
})

describe('process day-build singleflight and five-minute attempt backoff', () => {
  it('two concurrent requests for the same (code,D) share one build and DC result', async () => {
    live('2330')
    let release
    const gate = new Promise((resolve) => {
      release = resolve
    })
    io.buildDelay = vi.fn(() => gate)
    const first = request()
    const second = request()
    await vi.advanceTimersByTimeAsync(0)
    expect(io.buildDelay).toHaveBeenCalledTimes(1)
    release()
    const bodies = await Promise.all([first, second])
    for (const body of bodies) {
      expect(dc(body).codes['2330']).toMatchObject({ terminal: 'live-D', reason: null })
      expect(body.holdings[0].inst).toBe(500)
    }
    expect(instAdapter).toHaveBeenCalledTimes(1)
  })
  it('non-DC completion suppresses every build before five minutes; the boundary retries', async () => {
    live('2330', { partial: true })
    io.buildDelay = vi.fn()
    const first = await request()
    expect(dc(first).codes['2330']).toMatchObject({
      terminal: 'unresolved',
      reason: 'build-not-day-complete',
    })
    expect(io.buildDelay).toHaveBeenCalledTimes(1)
    io.buildDelay.mockClear()
    instAdapter.mockClear()
    for (const elapsed of [0, 299_999]) {
      await vi.advanceTimersByTimeAsync(elapsed)
      const body = await request()
      expect(dc(body).codes['2330']).toMatchObject({ terminal: 'unresolved', reason: 'backoff' })
      expect(body.holdings[0].inst).toBeNull()
      expect(io.buildDelay).not.toHaveBeenCalled()
      expect(instAdapter).not.toHaveBeenCalled()
    }
    expect(storage.write).not.toHaveBeenCalled()
    live('2330')
    await vi.advanceTimersByTimeAsync(1)
    const retried = await request()
    expect(io.buildDelay).toHaveBeenCalledTimes(1)
    expect(instAdapter).toHaveBeenCalledTimes(1)
    expect(dc(retried).codes['2330']).toMatchObject({ terminal: 'live-D', reason: null })
    expect(retried.holdings[0].inst).toBe(500)
  })
  it('DC success does not back off even when the next request cannot read its persisted row', async () => {
    live('2330')
    storage.read.mockResolvedValue({ payload: null, meta: { source: 'local', degraded: false } })
    for (let i = 0; i < 2; i++) {
      const body = await request()
      expect(dc(body).codes['2330']).toMatchObject({ terminal: 'live-D', reason: null })
    }
    expect(instAdapter).toHaveBeenCalledTimes(2)
  })
  it('backoff is isolated by both code and requested day', async () => {
    io.buildDelay = vi.fn()
    await request()
    io.buildDelay.mockClear()
    const otherCode = await request(D, ['2454'])
    const otherDay = await request(E)
    expect(io.buildDelay.mock.calls.map(([code]) => code)).toEqual(['2454', '2330'])
    expect(dc(otherCode).codes['2454'].reason).toBe('build-not-day-complete')
    expect(dc(otherDay).codes['2330'].reason).toBe('build-not-day-complete')
    const original = await request()
    expect(dc(original).codes['2330'].reason).toBe('backoff')
    expect(io.buildDelay).toHaveBeenCalledTimes(2)
  })
  it('backoff still searches and serves an older DC row', async () => {
    await request()
    seed(E, [row('2330', E, 111)])
    instAdapter.mockClear()
    const body = await request()
    expect(dc(body).codes['2330']).toMatchObject({ terminal: `key:${E}`, reason: null })
    expect(body.provenance.resolvedTradingDay).toBe(E)
    expect(body.holdings[0].inst).toBe(111)
    expect(instAdapter).not.toHaveBeenCalled()
  })
  it('a rejected builder also backs off and leaves no rejected singleflight entry', async () => {
    io.buildDelay = vi.fn(async () => {
      throw new Error('fixture build rejected')
    })
    const first = await request()
    expect(dc(first).codes['2330'].reason).toBe('build-not-day-complete')
    io.buildDelay.mockClear()
    const second = await request()
    expect(dc(second).codes['2330'].reason).toBe('backoff')
    expect(io.buildDelay).not.toHaveBeenCalled()
  })
  it('a late non-DC build stays singleflight after response deadline and then starts backoff', async () => {
    let release
    const gate = new Promise((resolve) => {
      release = resolve
    })
    io.buildDelay = vi.fn(() => gate)
    const first = request()
    await vi.advanceTimersByTimeAsync(25_000)
    expect(dc(await first).codes['2330'].reason).toBe('deadline-unfinished')
    const second = request()
    await vi.advanceTimersByTimeAsync(0)
    expect(io.buildDelay).toHaveBeenCalledTimes(1)
    release()
    expect(dc(await second).codes['2330'].reason).toBe('build-not-day-complete')
    await __internal.waitForBackgroundMerges()
    io.buildDelay.mockClear()
    const third = await request()
    expect(dc(third).codes['2330'].reason).toBe('backoff')
    expect(io.buildDelay).not.toHaveBeenCalled()
    expect(storage.write).not.toHaveBeenCalled()
  })
})

describe('minimal deadline brought forward from 1b', () => {
  it('a hung exact read returns by 25s, with no writes or extra storage dispatch', async () => {
    storage.read.mockImplementation(() => new Promise(() => {}))
    const pending = request()
    await vi.advanceTimersByTimeAsync(25_000)
    const body = await pending
    expect(body.provenance.status).toBe('degraded')
    expect(dc(body).codes['2330'].reason).toBe('deadline-not-dispatched')
    expect(storage.read).toHaveBeenCalledTimes(1)
    expect(storage.write).not.toHaveBeenCalled()
  })
  it('late D DC cannot change response, may persist; six slots and cutoff prevent further dispatch', async () => {
    let release
    const gate = new Promise((resolve) => {
      release = resolve
    })
    io.buildDelay = () => gate
    const codes = ['2330', '2454', '2308', '2317', '2382', '3017', '3037']
    for (const code of codes) live(code)
    const pending = request(D, codes)
    await vi.advanceTimersByTimeAsync(25_000)
    const body = await pending
    expect(codes.slice(0, 6).map((c) => dc(body).codes[c].reason)).toEqual(
      Array(6).fill('deadline-unfinished')
    )
    expect(dc(body).codes['3037'].reason).toBe('deadline-not-dispatched')
    expect(storage.write).not.toHaveBeenCalled()
    release()
    await vi.advanceTimersByTimeAsync(0)
    await __internal.waitForBackgroundMerges()
    expect(storage.write.mock.calls.length).toBeGreaterThanOrEqual(6)
    expect(body.holdings.map((r) => r.inst)).toEqual(Array(7).fill(null))
    expect(io.snapshots.get(D).holdings['2330'].inst).toBe(500)
    expect(instAdapter.mock.calls).toHaveLength(6)
  })
  it('stops dispatch after 10s while collecting already-started builds', async () => {
    const codes = Array.from({ length: 13 }, (_, i) => String(2000 + i))
    for (const code of codes) live(code)
    io.buildDelay = () => new Promise((resolve) => setTimeout(resolve, 6_000))
    const pending = request(D, codes)
    await vi.advanceTimersByTimeAsync(12_000)
    const body = await pending
    expect(instAdapter.mock.calls).toHaveLength(12)
    expect(dc(body).codes['2012']).toMatchObject({
      terminal: 'unresolved',
      reason: 'deadline-not-dispatched',
    })
    expect(body.holdings.map((r) => r.inst)).toEqual([...Array(12).fill(500), null])
  })
  it('keeps the complete terminal/reason enums for the remaining 1b phases', async () => {
    expect(HOLDINGS_TERMINAL_STATES).toEqual([
      'exact',
      'live-D',
      'key',
      'retarget-live',
      'retarget-memo',
      'unresolved',
    ])
    expect(HOLDINGS_UNRESOLVED_REASONS).toEqual([
      'deadline-not-dispatched',
      'deadline-unfinished',
      'build-not-day-complete',
      'no-dc-in-bounds',
      'inventory-error',
      'gated-unpublished',
      'backoff',
    ])
    const body = await request()
    expect(dc(body).codes['2330'].terminal).toBe('unresolved')
    expect(dc(body).codes['2330'].reason).toBe('build-not-day-complete')
  })
})
