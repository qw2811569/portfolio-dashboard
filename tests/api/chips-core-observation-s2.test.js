// @ts-check
// @vitest-environment node
// Synthetic archived shapes only. All raw HTTP and non-core datasets are local mocks.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { t86Payload, t86Row } from '../fixtures/twse-t86.js'
import { marginPayload, marginRow } from '../fixtures/twse-margin.js'
import { normalizeStockCode } from '../../src/lib/dataAdapters/twseOfficialUtils.js'

const tdccTail = vi.hoisted(() => ({ date: '2026-09-18' }))
vi.mock('../../src/lib/dataAdapters/tdccLargeHolderAdapter.js', () => ({
  getTdccHoldingRowsForStock: async () =>
    (tdccTail.date === '2026-09-11'
      ? ['2026-08-28', '2026-09-04', '2026-09-11']
      : ['2026-09-04', '2026-09-11', '2026-09-18']
    ).map((date) => ({ date, largeHolderPct: 60 })),
}))
vi.mock('../../api/_lib/chips/focus-series.js', () => ({
  fetchChipPriceSeries: async () => ({ rows: [] }),
}))
vi.mock('../../api/_lib/require-portfolio.js', () => ({
  requirePortfolioOrLocalDev: () => ({}),
  PortfolioAccessError: class extends Error {},
}))

const DAY = '2026-09-18'
const D = ['2026-09-14', '2026-09-15', '2026-09-16', '2026-09-17', DAY]
const T1 = '2026-09-18T08:00:00.000Z'
const T2 = '2026-09-18T08:00:10.000Z'
const T3 = '2026-09-18T08:00:20.000Z'
const T4 = '2026-09-18T08:00:30.000Z'
const env = { ...process.env }
let root, builder, store, endpoint, instAdapter, marginAdapter, raw, observation, winner
let revision, gate, calls, tpexCodePadding
const options = (market = 'listed') => ({
  date: DAY,
  startDate: '2026-09-09',
  endDate: DAY,
  includePriceSanity: true,
  market,
  retryOptions: { minSpacingMs: 0 },
})
const clone = (value) => structuredClone(value)
function defer() {
  let resolve
  const promise = new Promise((r) => {
    resolve = r
  })
  return { promise, resolve }
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'chips-s2-'))
  Object.assign(process.env, {
    STORAGE_LOCAL_DATA_DIR: root,
    CHIPS_SNAPSHOT_DATA_DIR: path.join(root, 'chips'),
    STORAGE_PRIMARY_CHIPS_SNAPSHOT: 'local',
    STORAGE_SHADOW_READ_CHIPS_SNAPSHOT: 'false',
    STORAGE_SHADOW_WRITE_CHIPS_SNAPSHOT: 'false',
    STORAGE_PRIMARY_OPS_LAST_SUCCESS_PRIVATE: 'local',
    STORAGE_SHADOW_READ_OPS_LAST_SUCCESS: 'false',
    STORAGE_SHADOW_WRITE_OPS_LAST_SUCCESS: 'false',
  })
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(T1))
  vi.resetModules()
  revision = 1
  tdccTail.date = DAY
  tpexCodePadding = (code) => code
  gate = null
  calls = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url) => {
      const u = new URL(String(url))
      calls.push(u.pathname + '?' + u.searchParams.get('date'))
      const date = u.searchParams.get('date')?.replaceAll('/', '').replaceAll('-', '')
      const iso =
        date?.length === 7
          ? `${Number(date.slice(0, 3)) + 1911}-${date.slice(3, 5)}-${date.slice(5)}`
          : `${date?.slice(0, 4)}-${date?.slice(4, 6)}-${date?.slice(6)}`
      const codes = u.hostname.includes('tpex') ? ['6488', '6274'] : ['2330', '2454']
      let payload
      if (u.pathname.includes('T86'))
        payload = t86Payload(
          date,
          D.includes(iso)
            ? codes.map((code) => {
                const r = t86Row(code)
                r[4] = String(revision === 1 ? 120000 : 130000)
                r[18] = r[4]
                return r
              })
            : []
        )
      else if (u.pathname.includes('MI_MARGN'))
        payload = marginPayload(
          date,
          D.includes(iso)
            ? codes.map((code) => {
                const r = marginRow(code)
                r[5] = '100'
                r[6] = iso === DAY ? '102' : '100'
                return r
              })
            : []
        )
      else if (u.pathname.includes('insti/dailyTrade'))
        payload = {
          stat: 'ok',
          tables: [
            {
              date: iso,
              data: D.includes(iso)
                ? codes.map((code) => {
                    const r = [tpexCodePadding(code), 'fixture', ...Array(22).fill('0')]
                    r[10] = String(revision === 1 ? 120000 : 130000)
                    r[23] = r[10]
                    return r
                  })
                : [],
            },
          ],
        }
      else if (u.pathname.includes('margin/balance'))
        payload = {
          stat: 'ok',
          tables: [
            {
              date: iso,
              data: D.includes(iso)
                ? codes.map((code) => {
                    const r = [tpexCodePadding(code), 'fixture', ...Array(18).fill('0')]
                    r[2] = '100'
                    r[6] = iso === DAY ? '102' : '100'
                    return r
                  })
                : [],
            },
          ],
        }
      else throw new Error(`Unmocked external transport ${u.pathname}`)
      const barrier = gate
      if (barrier) await barrier.promise
      return { ok: true, status: 200, json: async () => payload }
    })
  )
  raw = await import('../../api/_lib/twse-market-data.js')
  instAdapter = await import('../../src/lib/dataAdapters/twseInstitutionalAdapter.js')
  marginAdapter = await import('../../src/lib/dataAdapters/twseMarginAdapter.js')
  builder = await import('../../api/_lib/chips/build-record.js')
  store = await import('../../api/_lib/chips-snapshot-store.js')
  endpoint = await import('../../api/chips-overview.js')
  observation = await import('../../src/lib/chipsCoreObservation.js')
  winner = await import('../../src/lib/chipsCoreWinner.js')
})
afterEach(async () => {
  gate?.resolve()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  process.env = { ...env }
  await rm(root, { recursive: true, force: true })
})
it.each(['6488', '6488  ', '　6488　', '64　88', '00679b', ' 00679B\t'])(
  'raw observation stock-code normalization matches the adapter for %j',
  (raw) => {
    const obs = observation.captureChipsRawObservation('tpex-insti', DAY, 'institutional')
    for (const row of [[raw], { code: raw }]) {
      expect(observation.attachChipsRawObservation(row, obs).coreObservation.stockCode).toBe(
        normalizeStockCode(raw)
      )
    }
  }
)
function clearCaches() {
  raw._resetT86CacheForTest()
  raw._resetMarginCacheForTest()
  instAdapter._resetTpexInstiCacheForTest()
}
async function build(market = 'listed', code = market === 'otc' ? '6488' : '2330', extra = {}) {
  return clone(await builder.buildHoldingChipRecord(code, { ...options(market), ...extra }))
}
async function write(writer, row, day = DAY) {
  if (writer === 'endpoint') await endpoint.__internal.mergeFreshIntoSnapshot(day, T4, [row])
  else
    await store.writeChipsCoreSnapshotCas(day, {
      date: day,
      generatedAt: T4,
      holdings: { [row.code]: row },
    })
}
async function readback(expected, writer, reason = null, day = DAY, readerServes = true) {
  const saved = await store.readChipsSnapshot(day)
  expect(saved.holdings[expected.code]).toEqual(expected)
  if (reason)
    expect(
      saved.meta[writer === 'endpoint' ? 'lastEndpointWinnerCounts' : 'coreWinnerCounts'][reason]
    ).toBe(1)
  vi.resetModules()
  const fresh = await import('../../api/chips-overview.js')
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
    end() {},
  }
  const count = calls.length
  const priorFetch = globalThis.fetch
  vi.stubGlobal('fetch', async () => {
    throw new Error('reader fixture: upstream down')
  })
  try {
    await fresh.default(
      { method: 'POST', body: { portfolioId: 'me', codes: [expected.code], date: day } },
      res
    )
  } finally {
    vi.stubGlobal('fetch', priorFetch)
  }
  expect(res.statusCode).toBe(200)
  if (!readerServes) {
    expect(res.body.holdings[0].inst).toBeNull()
    expect(res.body.holdings[0].reason).toBe('資料未齊')
    expect(res.body.meta.cacheHit).toBe(false)
  } else {
    expect(res.body.holdings[0]).toMatchObject({
      inst: expected.inst,
      margin: expected.margin,
      big: expected.big,
      verdict: expected.verdict,
      reason: expected.reason,
      asOf: expected.asOf,
      asOfWindow: expected.asOfWindow,
      coreBuild: expected.coreBuild,
      sources: expected.sources,
    })
  }
  expect(calls.length).toBe(count)
  for (const metric of ['institutional', 'margin'])
    expect(res.body.holdings[0].sources[metric]).not.toHaveProperty('coreObservations')
}
function retime(row, instTime, marginTime = instTime, clock = row.coreBuild.clockAuthority) {
  row.coreBuild.builtCompletedAt = T4
  row.coreBuild.clockAuthority = clock
  for (const [metric, time] of [
    ['institutional', instTime],
    ['margin', marginTime],
  ]) {
    for (const entry of row.coreBuild.observations[metric])
      for (const child of entry.evidence) {
        child.observedAt = time
        child.clockAuthority = clock
      }
  }
  return row
}
function provider(row, metric, source) {
  row.sources[metric].source = source
  for (const entry of row.coreBuild.observations[metric])
    for (const child of entry.evidence) {
      child.provider = source
      child.component = `${source}:${metric}`
    }
}

// Four individual producer coverage rows. TPEx margin has no existing cache/singleflight.
for (const [market, metric, cache] of [
  ['listed', 'institutional', true],
  ['listed', 'margin', true],
  ['otc', 'institutional', true],
  ['otc', 'margin', false],
]) {
  for (const writer of ['endpoint', 'cron'])
    for (const reverse of [false, true]) {
      it(`producer ${market}/${metric}: raw + range + different code + ${cache ? 'singleflight/TTL' : 'uncached'} → ${writer} → reload (${reverse})`, async () => {
        const adapter =
          metric === 'institutional'
            ? instAdapter.fetchInstitutionalFromOfficialSourceResult
            : marginAdapter.fetchMarginFromOfficialSourceResult
        const codes = market === 'listed' ? ['2330', '2454'] : ['6488', '6274']
        const range = { ...options(market), startDate: D[0], endDate: DAY }
        gate = defer()
        const aPromise = adapter(codes[0], range),
          bPromise = adapter(codes[1], range)
        for (let i = 0; i < 100; i++) await Promise.resolve()
        expect(calls.length).toBeGreaterThan(0)
        gate.resolve()
        gate = null
        const [a, b] = await Promise.all([aPromise, bPromise])
        expect(calls.length).toBe(cache ? 5 : 10)
        expect(a.coreObservations.map((entry) => entry.observedAt)).toEqual(Array(5).fill(T1))
        expect(b.coreObservations.map((entry) => entry.observedAt)).toEqual(Array(5).fill(T1))
        expect(a.coreObservations.map((entry) => entry.stockCode)).toEqual(Array(5).fill(codes[0]))
        expect(b.coreObservations.map((entry) => entry.stockCode)).toEqual(Array(5).fill(codes[1]))
        vi.setSystemTime(new Date(T2))
        const hit = await adapter(codes[0], range)
        expect(calls.length).toBe(cache ? 5 : 15)
        expect(hit.coreObservations.map((entry) => entry.observedAt)).toEqual(
          Array(5).fill(cache ? T1 : T2)
        )
        expect(hit.provenance.fetchedAt).toBe(T2) // existing wrapper timestamp semantics retained
        const old = await build(market)
        expect(old.inst).toBe(600)
        expect(old.margin).toBe(2)
        expect(winner.classifyChipsCore(old)).toBe('C')
        expect(
          old.coreBuild.observations[metric]
            .flatMap((entry) => entry.evidence)
            .map((entry) => entry.observedAt)
        ).toEqual(Array(metric === 'institutional' ? 5 : 2).fill(cache ? T1 : T2))
        revision = 2
        vi.setSystemTime(new Date(T3))
        clearCaches()
        const fresh = await build(market)
        expect(fresh.inst).toBe(650)
        expect(fresh.margin).toBe(2)
        for (const candidate of reverse ? [fresh, old] : [old, fresh])
          await write(writer, candidate)
        await readback(
          fresh,
          writer,
          reverse ? 'observation-regression' : 'observation-improvement'
        )
      })
    }
}

for (const market of ['listed', 'otc'])
  for (const writer of ['endpoint', 'cron'])
    for (const reverse of [false, true]) {
      it(`S2 t1 cached payload, slow price/TDCC-style tail completes t3; t2 wins (${market}/${writer}/${reverse})`, async () => {
        // Prime the existing raw TTL cache before the independent slow builder.
        await build(market)
        const warmCalls = calls.length
        const priceGate = defer(),
          entered = defer()
        const oldPromise = build(market, undefined, {
          fetchPriceSeries: async () => {
            entered.resolve()
            await priceGate.promise
            return { rows: [] }
          },
        })
        await entered.promise
        // An independent consumer warms the same raw singleflight and verifies completion.
        await instAdapter.fetchInstitutionalFromOfficialSourceResult(
          market === 'otc' ? '6488' : '2330',
          options(market)
        )
        await marginAdapter.fetchMarginFromOfficialSourceResult(
          market === 'otc' ? '6488' : '2330',
          options(market)
        )
        if (market === 'listed') expect(calls.length).toBe(warmCalls)
        revision = 2
        clearCaches()
        vi.setSystemTime(new Date(T2))
        const fresh = await build(market)
        vi.setSystemTime(new Date(T3))
        priceGate.resolve()
        const old = await oldPromise
        expect([old.inst, fresh.inst]).toEqual([600, 650])
        expect(old.coreBuild.builtCompletedAt).toBe(T3)
        expect(
          old.coreBuild.observations.institutional
            .flatMap((entry) => entry.evidence)
            .every((child) => child.observedAt === T1)
        ).toBe(true)
        for (const candidate of reverse ? [fresh, old] : [old, fresh])
          await write(writer, candidate)
        await readback(
          fresh,
          writer,
          reverse ? 'observation-regression' : 'observation-improvement'
        )
      })
    }

// #1385 §5 changes only a C/C pair with exactly one DC row. Frozen reasons below
// are policy oracles, not derived by asking the implementation under test.
const dcInvalidIncoming = {
  'asof-mismatch': 'inst-owning-day-older',
  'completion-missing': 'inst-owning-day-unknown',
  'missing-stamp': 'inst-owning-day-unknown',
  'illegal-stamp': 'inst-owning-day-unknown',
  'future-stamp': 'inst-owning-day-unknown',
  schema: 'inst-owning-day-older',
  'foreign-stock-child': 'inst-owning-day-unknown',
  'missing-date': 'inst-owning-day-older',
  'duplicate-date': 'inst-owning-day-unknown',
  'contradict-date': 'inst-owning-day-unknown',
  'duplicate-child': 'inst-owning-day-unknown',
  'unknown-source': 'inst-owning-day-older',
  'wrong-market': 'inst-owning-day-older',
  interior: 'inst-owning-day-older',
  'margin-endpoints': 'inst-owning-day-older',
}
const cases = [
  ['correction', 'observation-improvement'],
  ['interior-stamp-tradeoff', 'observation-tradeoff'],
  ['asof-mismatch', 'observation-window-mismatch'],
  ['big-unknown', 'observation-unknown'],
  ['completion-missing', 'observation-unknown'],
  ['tradeoff', 'observation-tradeoff'],
  ['mixed-tradeoff', 'observation-tradeoff'],
  ['official-improvement', 'observation-improvement'],
  ['missing-stamp', 'observation-unknown'],
  ['illegal-stamp', 'observation-unknown'],
  ['future-stamp', 'observation-unknown'],
  ['clock', 'observation-unknown'],
  ['schema', 'observation-unknown'],
  ['foreign-stock-child', 'observation-unknown'],
  ['missing-date', 'observation-unknown'],
  ['duplicate-date', 'observation-unknown'],
  ['contradict-date', 'observation-unknown'],
  ['duplicate-child', 'observation-unknown'],
  ['unknown-source', 'observation-unknown'],
  ['wrong-market', 'observation-unknown'],
  ['interior', 'observation-window-mismatch'],
  ['margin-endpoints', 'observation-window-mismatch'],
  ['big-regression', 'observation-big-date-regression'],
  ['equal-conflict', 'observation-equal-conflict'],
  ['equal', 'observation-equal'],
  ['no-envelope', 'observation-unknown'],
  ['finmind-unwired', 'observation-unknown'],
  ['P/P-correction', 'quality-tie-keep'],
]
for (const writer of ['endpoint', 'cron'])
  for (const reverse of [false, true])
    for (const [variant, forwardReason] of cases) {
      it(`${writer} ${variant} whole row + classification + date (${reverse ? 'B→A' : 'A→B'})`, async () => {
        const a = retime(await build(), T1)
        revision = 2
        clearCaches()
        vi.setSystemTime(new Date(T2))
        const b = retime(await build(), T2)
        if (variant === 'interior-stamp-tradeoff')
          b.coreBuild.observations.institutional[2].evidence[0].observedAt =
            '2026-09-18T07:59:59.000Z'
        if (variant === 'asof-mismatch') b.asOf.margin = D[3]
        if (variant === 'big-unknown') b.asOf.big = null
        if (variant === 'completion-missing') delete b.coreBuild.builtCompletedAt
        if (variant === 'tradeoff') retime(b, T2, '2026-09-18T07:59:59.000Z')
        if (variant === 'mixed-tradeoff') {
          provider(a, 'margin', 'finmind')
          provider(b, 'institutional', 'finmind')
        }
        if (variant === 'official-improvement') {
          provider(a, 'institutional', 'finmind')
          provider(a, 'margin', 'finmind')
          retime(a, T3)
        }
        if (variant === 'missing-stamp')
          delete b.coreBuild.observations.institutional[0].evidence[0].observedAt
        if (variant === 'illegal-stamp')
          b.coreBuild.observations.institutional[0].evidence[0].observedAt =
            '2026-02-30T08:00:00.000Z'
        if (variant === 'future-stamp')
          b.coreBuild.observations.institutional[0].evidence[0].observedAt =
            '2026-09-18T09:00:00.000Z'
        if (variant === 'clock')
          retime(b, T2, T2, 'jcv-runtime-utc-v1:00000000-0000-4000-8000-000000000000')
        if (variant === 'foreign-stock-child')
          b.coreBuild.observations.institutional[0].evidence[0].stockCode = '2454'
        if (variant === 'schema') b.coreBuild.observations.margin[0].evidence[0].schemaVersion = 999
        if (variant === 'missing-date') b.coreBuild.observations.institutional.pop()
        if (variant === 'duplicate-date')
          b.coreBuild.observations.institutional[0] = clone(
            b.coreBuild.observations.institutional[1]
          )
        if (variant === 'contradict-date')
          b.coreBuild.observations.institutional[0].evidence[0].usedDate = D[0]
        if (variant === 'duplicate-child')
          b.coreBuild.observations.institutional[0].evidence.push({
            ...clone(b.coreBuild.observations.institutional[0].evidence[0]),
            observedAt: T1,
          })
        if (variant === 'unknown-source') provider(b, 'margin', 'fallback')
        if (variant === 'wrong-market') provider(b, 'margin', 'tpex')
        if (variant === 'interior') b.asOfWindow.inst = [DAY, D[3], D[1]]
        if (variant === 'margin-endpoints') b.asOfWindow.margin = [DAY, D[1]]
        if (variant === 'big-regression') b.asOf.big = '2026-09-11'
        if (variant === 'equal-conflict') retime(b, T1)
        if (variant === 'equal') {
          Object.assign(b, clone(a))
          b.coreBuild.attemptId = 'another-attempt'
          b.coreBuild.builtCompletedAt = T4
        }
        if (variant === 'no-envelope') {
          delete a.coreBuild.observations
          delete b.coreBuild.observations
        }
        if (variant === 'finmind-unwired') {
          provider(a, 'institutional', 'finmind')
          provider(a, 'margin', 'finmind')
          delete a.coreBuild.observations
        }
        if (variant === 'P/P-correction') {
          for (const row of [a, b]) {
            row.sources.institutional.status = 'partial'
            row.sources.institutional.isPartial = true
            row.status = 'partial'
          }
        }
        expect(winner.classifyChipsCore(a)).toBe(variant === 'P/P-correction' ? 'P' : 'C')
        expect(winner.classifyChipsCore(b)).toBe(variant === 'P/P-correction' ? 'P' : 'C')
        const [first, second] = reverse ? [b, a] : [a, b]
        const freshWins = ['correction', 'official-improvement'].includes(variant)
        let expected = freshWins ? b : first
        let reason = forwardReason
        if (reverse && freshWins) reason = 'observation-regression'
        if (reverse && variant === 'big-regression') reason = 'observation-regression'
        // A pair of non-DC C rows must still follow the exact former S2 policy.
        const controls = [clone(first), clone(second)]
        for (const control of controls) {
          control.sources.institutional.freshness = 'cached'
          control.sources.margin.freshness = 'cached'
        }
        const controlWinner = winner.selectChipsCoreWinner(controls[0], controls[1], {
          date: DAY,
          code: a.code,
        })
        expect(controlWinner.reason).toBe(reason)
        expect(controlWinner.row).toEqual(controls[expected === first ? 0 : 1])
        if (Object.hasOwn(dcInvalidIncoming, variant)) {
          reason = reverse
            ? `day-complete-repair-blocked:${dcInvalidIncoming[variant]}`
            : 'day-complete-keep'
        }
        if (variant === 'official-improvement' || variant === 'finmind-unwired') {
          expected = first
          reason = reverse
            ? 'day-complete-keep'
            : `day-complete-repair-blocked:inst-owning-day-${variant === 'official-improvement' ? 'incomparable' : 'unknown'}`
        }
        for (const candidate of [first, second]) await write(writer, candidate)
        // Independent fixture classification: malformed/provider-mixed rows
        // stay durable under S2, but PR-1a may not serve them as DC.
        const readerServes =
          !['mixed-tradeoff', 'no-envelope', 'P/P-correction'].includes(variant) &&
          !(['official-improvement', 'finmind-unwired'].includes(variant) && !reverse) &&
          !(Object.hasOwn(dcInvalidIncoming, variant) && reverse)
        await readback(expected, writer, reason, DAY, readerServes)
        expect(expected.inst).toBe(variant === 'equal' ? 600 : expected === b ? 650 : 600)
      })
    }

for (const writer of ['endpoint', 'cron']) {
  it(`${writer}: old-day unobserved C preserved; new-day absent producer then correction + fresh handler`, async () => {
    const old = await build()
    delete old.coreBuild.observations
    await write(writer, old)
    revision = 2
    clearCaches()
    vi.setSystemTime(new Date(T2))
    const candidate = await build()
    await write(writer, candidate)
    await readback(old, writer, 'day-complete-repair-blocked:inst-owning-day-unknown', DAY, false)
    // New owning key is a real builder domain, not a copy of the old row.
    const nextDay = '2026-09-19'
    vi.setSystemTime(new Date(T3))
    clearCaches()
    const newRow = await build('listed', '2330', {
      date: nextDay,
      startDate: '2026-09-10',
      endDate: nextDay,
    })
    await write(writer, newRow, nextDay)
    revision = 1
    clearCaches()
    vi.setSystemTime(new Date(T4))
    const corrected = await build('listed', '2330', {
      date: nextDay,
      startDate: '2026-09-10',
      endDate: nextDay,
    })
    expect(corrected.inst).toBe(600)
    await write(writer, corrected, nextDay)
    await readback(corrected, writer, 'observation-improvement', nextDay, false)
    expect((await store.readChipsSnapshot(DAY)).holdings['2330'].inst).toBe(600)
  })
}

it('clock rollback makes new raw/build evidence unknown; never manufacture monotonic UTC', async () => {
  const first = await build()
  vi.setSystemTime(new Date('2026-09-18T07:59:00.000Z'))
  clearCaches()
  revision = 2
  const rolledBack = await build()
  expect(rolledBack.coreBuild.clockAuthority).toBeNull()
  expect(winner.selectChipsCoreWinner(first, rolledBack, { date: DAY, code: '2330' }).reason).toBe(
    'day-complete-keep'
  )
})

it('TPEx missing raw table date retains old data API but cannot certify guessed query-date observations', async () => {
  vi.stubGlobal('fetch', async () => ({
    ok: true,
    json: async () => ({ tables: [{ data: [['6488', 'fixture', ...Array(22).fill('0')]] }] }),
  }))
  const result = await instAdapter.fetchInstitutionalFromOfficialSourceResult('6488', {
    market: 'otc',
    endDate: DAY,
  })
  expect(result.data[0].date).toBe(DAY)
  expect(result.coreObservations).toEqual([])
})

for (const [market, metric, cached] of [
  ['listed', 'institutional', true],
  ['listed', 'margin', true],
  ['otc', 'institutional', true],
  ['otc', 'margin', false],
]) {
  for (const writer of ['endpoint', 'cron']) {
    it(`single-day ${market}/${metric} → range/build → ${writer} serialization/reload`, async () => {
      const adapter =
        metric === 'institutional'
          ? instAdapter.fetchInstitutionalFromOfficialSourceResult
          : marginAdapter.fetchMarginFromOfficialSourceResult
      const code = market === 'listed' ? '2330' : '6488'
      const single = await adapter(code, { ...options(market), startDate: DAY, endDate: DAY })
      expect(single.coreObservations).toHaveLength(1)
      expect(single.coreObservations[0].observedAt).toBe(T1)
      vi.setSystemTime(new Date(T2))
      const row = await build(market)
      const entry = row.coreBuild.observations[metric].find((entry) => entry.usedDate === DAY)
      expect(entry.evidence[0].observedAt).toBe(cached ? T1 : T2)
      expect(row.inst).toBe(600)
      expect(row.margin).toBe(2)
      await write(writer, row)
      await readback(row, writer, 'usable-insert')
    })
    if (cached)
      for (const reverse of [false, true]) {
        it(`TTL expiry ${market}/${metric} fresh raw reobserved → ${writer} (${reverse})`, async () => {
          const old = await build(market)
          revision = 2
          const later = '2026-09-18T08:01:01.000Z'
          vi.setSystemTime(new Date(later))
          const fresh = await build(market)
          expect([old.inst, fresh.inst]).toEqual([600, 650])
          expect(
            fresh.coreBuild.observations[metric]
              .flatMap((entry) => entry.evidence)
              .every((entry) => entry.observedAt === later)
          ).toBe(true)
          for (const row of reverse ? [fresh, old] : [old, fresh]) await write(writer, row)
          await readback(
            fresh,
            writer,
            reverse ? 'observation-regression' : 'observation-improvement'
          )
        })
      }
  }
}

for (const writer of ['endpoint', 'cron'])
  for (const reverse of [false, true]) {
    it(`equal C/C CAS retry reads newer base and sector pair; evidence stays raw (${writer}/${reverse})`, async () => {
      const old = await build()
      vi.setSystemTime(new Date(T2))
      revision = 2
      clearCaches()
      const fresh = await build()
      const [initial, concurrent] = reverse ? [fresh, old] : [old, fresh]
      await store.writeChipsSnapshot(DAY, {
        date: DAY,
        holdings: { 2330: initial },
        sectorFlow: { rows: ['first'] },
        sectorFlowSource: { attempt: 'first' },
      })
      const actual = store.chipsSnapshotStore.writeIfVersion.bind(store.chipsSnapshotStore)
      let writes = 0
      const barrier = vi
        .spyOn(store.chipsSnapshotStore, 'writeIfVersion')
        .mockImplementation(async (...args) => {
          writes++
          if (writes === 1)
            await store.writeChipsSnapshot(DAY, {
              date: DAY,
              holdings: { 2330: concurrent },
              sectorFlow: { rows: ['concurrent'], buildResult: { status: 'ok' } },
              sectorFlowSource: { attempt: 'concurrent', evidence: 'sealed' },
            })
          return actual(...args)
        })
      try {
        vi.setSystemTime(new Date(T3))
        await write(writer, initial)
      } finally {
        barrier.mockRestore()
      }
      expect(writes).toBe(2)
      await readback(fresh, writer, reverse ? 'observation-improvement' : 'observation-regression')
      const saved = await store.readChipsSnapshot(DAY)
      expect(saved.sectorFlow).toEqual({ rows: ['concurrent'], buildResult: { status: 'ok' } })
      expect(saved.sectorFlowSource).toEqual({ attempt: 'concurrent', evidence: 'sealed' })
      expect(
        saved.holdings['2330'].coreBuild.observations.institutional[0].evidence[0].observedAt
      ).toBe(T2)
    })
  }

// R1: observers must share raw evidence, including singleflight resume paths.
for (const [market, metric] of [
  ['listed', 'institutional'],
  ['listed', 'margin'],
  ['otc', 'institutional'],
]) {
  for (const sameCode of [true, false]) {
    it(`singleflight ${market}/${metric} ${sameCode ? 'same-code identity' : 'different-code advancing clock'}`, async () => {
      const adapter =
        metric === 'institutional'
          ? instAdapter.fetchInstitutionalFromOfficialSourceResult
          : marginAdapter.fetchMarginFromOfficialSourceResult
      const codes = market === 'listed' ? ['2330', '2454'] : ['6488', '6274']
      let ticks = 0
      if (!sameCode) {
        const epoch = new Date(T1).getTime()
        vi.spyOn(Date, 'now').mockImplementation(() => epoch + ticks++)
      }
      const range = { ...options(market), startDate: D[0] }
      gate = defer()
      const leader = adapter(codes[0], range)
      const waiter = adapter(sameCode ? codes[0] : codes[1], range)
      for (let i = 0; i < 100; i++) await Promise.resolve()
      expect(calls.length).toBeGreaterThan(0)
      gate.resolve()
      gate = null
      const [a, b] = await Promise.all([leader, waiter])
      expect(calls).toHaveLength(5)
      expect(a.coreObservations).toHaveLength(5)
      expect(b.coreObservations).toHaveLength(5)
      for (const child of a.coreObservations) {
        const peer = b.coreObservations.find((entry) => entry.usedDate === child.usedDate)
        expect(peer.stockCode).toBe(sameCode ? codes[0] : codes[1])
        if (sameCode) expect(Object.is(child, peer)).toBe(true)
        else expect(peer.observedAt).toBe(child.observedAt)
      }
      if (!sameCode)
        expect(new Set(a.coreObservations.map((entry) => entry.observedAt)).size).toBe(5)
    })
  }
}

for (const writer of ['endpoint', 'cron']) {
  for (const reverse of [false, true]) {
    it(`${writer}: identical warm raw evidence with changed price tail keeps first whole row (${reverse})`, async () => {
      const a = await build()
      const warmCalls = calls.length
      const b = await build('listed', '2330', {
        fetchPriceSeries: async () => ({
          rows: [
            { date: D[0], close: 100 },
            { date: DAY, close: 120 },
          ],
        }),
      })
      expect(calls.length).toBe(warmCalls)
      expect(a.coreBuild.observations).toEqual(b.coreBuild.observations)
      expect(a.priceWindowDeltaPct).toBeNull()
      expect(b.priceWindowDeltaPct).toBe(20)
      const [first, second] = reverse ? [b, a] : [a, b]
      for (const candidate of [first, second]) await write(writer, candidate)
      await readback(first, writer, 'observation-equal-conflict')
    })

    for (const pad of ['ascii', 'fullwidth']) {
      it(`${writer}: TPEx ${pad} code padding certifies stock identity and correction (${reverse})`, async () => {
        tpexCodePadding = (code) => (pad === 'ascii' ? `${code}  ` : `　${code}　`)
        const old = await build('otc')
        expect(old.inst).toBe(600)
        expect(old.margin).toBe(2)
        for (const [metric, window] of [
          ['institutional', 'inst'],
          ['margin', 'margin'],
        ]) {
          expect(
            observation.validateChipsObservations(old, metric, old.asOfWindow[window])
          ).not.toBeNull()
          expect(
            old.coreBuild.observations[metric]
              .flatMap((entry) => entry.evidence)
              .every((child) => child.stockCode === '6488')
          ).toBe(true)
        }
        revision = 2
        clearCaches()
        vi.setSystemTime(new Date(T2))
        const fresh = await build('otc')
        expect(fresh.inst).toBe(650)
        for (const candidate of reverse ? [fresh, old] : [old, fresh])
          await write(writer, candidate)
        await readback(
          fresh,
          writer,
          reverse ? 'observation-regression' : 'observation-improvement'
        )
      })
    }

    it(`${writer}: advancing TDCC week and raw observation replaces whole row (${reverse})`, async () => {
      tdccTail.date = '2026-09-11'
      const old = await build()
      expect(old.asOf.big).toBe('2026-09-11')
      expect(old.big).toBe(0)
      expect(winner.classifyChipsCore(old)).toBe('C')
      tdccTail.date = DAY
      revision = 2
      clearCaches()
      vi.setSystemTime(new Date(T2))
      const fresh = await build()
      expect(fresh.asOf.big).toBe(DAY)
      expect(fresh.big).toBe(0)
      expect(fresh.inst).toBe(650)
      for (const candidate of reverse ? [fresh, old] : [old, fresh]) await write(writer, candidate)
      await readback(
        fresh,
        writer,
        reverse ? 'observation-big-date-regression' : 'observation-improvement'
      )
    })
  }

  it(`${writer}: pre-rollback old content with larger stamp arrives after new row; keeps new whole row`, async () => {
    vi.setSystemTime(new Date(T2))
    const old = await build()
    revision = 2
    clearCaches()
    vi.setSystemTime(new Date(T1))
    const fresh = await build()
    expect(old.inst).toBe(600)
    expect(fresh.inst).toBe(650)
    expect(old.coreBuild.observations.institutional[0].evidence[0].observedAt).toBe(T2)
    expect(fresh.coreBuild.observations.institutional[0].evidence[0].observedAt).toBe(T1)
    await write(writer, fresh)
    await write(writer, old)
    await readback(fresh, writer, 'day-complete-repair-blocked:inst-owning-day-unknown', DAY, false)
  })
}

it('serialized row evidence appears only in coreBuild, with bounded HTTP payload', async () => {
  const row = await build()
  const bytes = (value) => Buffer.byteLength(JSON.stringify(value), 'utf8')
  if (process.env.CHIPS_S2_SIZE_RECEIPT)
    await writeFile(
      process.env.CHIPS_S2_SIZE_RECEIPT,
      JSON.stringify(
        {
          totalBytes: bytes(row),
          sourcesBytes: bytes(row.sources),
          coreBuildObservationsBytes: bytes(row.coreBuild.observations),
          duplicatedEvidenceBytes: ['institutional', 'margin'].reduce(
            (total, metric) =>
              total +
              (row.sources[metric].coreObservations
                ? bytes(row.sources[metric].coreObservations)
                : 0),
            0
          ),
        },
        null,
        2
      )
    )
  for (const metric of ['institutional', 'margin'])
    expect(row.sources[metric]).not.toHaveProperty('coreObservations')
  expect(bytes(row)).toBeLessThan(7500)
  await write('endpoint', row)
  await readback(row, 'endpoint', 'usable-insert')
})
