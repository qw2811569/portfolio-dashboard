// @ts-check
// @vitest-environment node
// Frozen synthetic raw/SourceResult inputs. No market/API calls.
import {
  completeFixture,
  fixtureCompletion,
  fixtureSource,
} from '../fixtures/chips-complete-day.js'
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
vi.mock('../../src/lib/chipsCoreObservation.js', async (original) => ({
  ...(await original()),
  chipsObservationCompletion: fixtureCompletion,
}))
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  classifyChipsCore,
  selectChipsCoreWinner,
  chipsCoreApplicable,
} from '../../src/lib/chipsCoreWinner.js'

import { classifyChipRecordGap } from '../../src/lib/chipsSourceResult.js'

const transport = vi.hoisted(() => ({
  inst: null,
  margin: null,
  tdcc: [],
  wait: null,
  started: null,
}))
vi.mock('../../src/lib/dataAdapters/twseInstitutionalAdapter.js', () => ({
  fetchInstitutionalFromOfficialSourceResult: async () => {
    transport.started?.()
    if (transport.wait) await transport.wait
    return structuredClone(transport.inst)
  },
}))
vi.mock('../../src/lib/dataAdapters/twseMarginAdapter.js', () => ({
  fetchMarginFromOfficialSourceResult: async () => structuredClone(transport.margin),
}))
vi.mock('../../src/lib/dataAdapters/tdccLargeHolderAdapter.js', () => ({
  getTdccHoldingRowsForStock: async () => structuredClone(transport.tdcc),
}))
vi.mock('../../api/_lib/chips/focus-series.js', () => ({
  fetchChipPriceSeries: async () => ({ rows: [] }),
}))
vi.mock('../../api/_lib/twse-market-data.js', () => ({ fetchListedStocksCatalog: async () => [] }))
vi.mock('../../api/_lib/require-portfolio.js', () => ({
  requirePortfolioOrLocalDev: () => ({}),
  PortfolioAccessError: class extends Error {},
}))

const DAY = '2026-09-18'
const D = ['2026-09-14', '2026-09-15', '2026-09-16', '2026-09-17', DAY]
const NOW = '2026-09-18T08:00:00.000Z'
const START = '2026-09-09'
const env = { ...process.env }
let root, store, builder, endpoint, cron
let endpointModules = []
const quiet = { info() {}, warn() {}, error() {} }
const snapshot = (holdings, extra = {}) => ({ date: DAY, generatedAt: NOW, holdings, ...extra })
const response = () => ({
  statusCode: 200,
  body: null,
  status(code) {
    this.statusCode = code
    return this
  },
  json(body) {
    this.body = body
    return body
  },
  setHeader() {},
  end() {},
})

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'chips-core-s1-'))
  process.env.STORAGE_LOCAL_DATA_DIR = root
  process.env.CHIPS_SNAPSHOT_DATA_DIR = path.join(root, 'chips')
  process.env.STORAGE_PRIMARY_CHIPS_SNAPSHOT = 'local'
  process.env.STORAGE_SHADOW_READ_CHIPS_SNAPSHOT = 'false'
  process.env.STORAGE_SHADOW_WRITE_CHIPS_SNAPSHOT = 'false'
  process.env.STORAGE_PRIMARY_OPS_LAST_SUCCESS_PRIVATE = 'local'
  process.env.STORAGE_SHADOW_READ_OPS_LAST_SUCCESS = 'false'
  process.env.STORAGE_SHADOW_WRITE_OPS_LAST_SUCCESS = 'false'
  process.env.CRON_SECRET = 'fixture-only'
  vi.stubGlobal('fetch', () => {
    throw new Error('Unexpected external API call')
  })
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(NOW))
  vi.resetModules()
  store = await import('../../api/_lib/chips-snapshot-store.js')
  builder = await import('../../api/_lib/chips/build-record.js')
  endpoint = await import('../../api/chips-overview.js')
  endpointModules = [endpoint]
  cron = await import('../../api/cron/collect-chips.js')
  transport.wait = null
  transport.started = null
})
afterEach(async () => {
  // Await the whole merge, including pre-write reads and conflict retries, while
  // its isolated env/root still belongs to this test. HTTP completion is not CAS completion.
  await Promise.all(endpointModules.map((module) => module.__internal.waitForBackgroundMerges()))
  transport.wait = null
  transport.started = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  process.env = { ...env }
  await rm(root, { recursive: true, force: true })
})

function sourceResult(rows, source, partial = false) {
  return {
    data: rows,
    rows,
    isPartial: partial,
    errors: partial ? [{ date: D[3], reason: 'timeout' }] : [],
    provenance: { source, freshness: partial ? 'fallback' : 'live', fetchedAt: NOW },
  }
}

async function row(
  kind = 'C',
  { code = '2330', provider = 'twse', inst = 600, startDate = START, big = true } = {}
) {
  let rawInst
  if (kind === 'A')
    rawInst = D.slice(0, 3).map((date, i) => ({
      date,
      foreignNet: (i + 1) * 100000,
      investmentNet: 0,
      dealerNet: 0,
    }))
  else if (kind === 'B')
    rawInst = [0, 2, 3, 4].map((i) => ({
      date: D[i],
      foreignNet: (i + 1) * 100000,
      investmentNet: 0,
      dealerNet: 0,
    }))
  else rawInst = D.map((date) => ({ date, foreignNet: inst * 200, investmentNet: 0, dealerNet: 0 }))
  transport.inst = sourceResult(rawInst, provider, ['P', 'A', 'B'].includes(kind))
  if (kind === 'B') transport.inst.errors = [{ date: D[1], reason: 'timeout' }]
  transport.margin = sourceResult(
    D.map((date, i) => ({ date, marginBalance: i === 4 ? 102 : 100 })),
    provider
  )
  transport.tdcc = big
    ? ['2026-09-04', '2026-09-11', DAY].map((date) => ({ date, largeHolderPct: 60 }))
    : []
  const result = await builder.buildHoldingChipRecord(code, {
    date: DAY,
    startDate,
    endDate: DAY,
    includePriceSanity: true,
  })
  if (kind === 'U') {
    result.sources.institutional.status = 'unknown'
    result.sources.margin.status = 'unknown'
    result.status = 'partial'
  }
  result.reason = `${kind}:${inst}:${provider}`
  // Additional lineage is an indivisible sentinel, not comparator evidence.
  result.coreBuild.lineage = result.reason
  return result
}

function enableTransportEvidence() {
  transport.inst = fixtureSource(transport.inst, 'institutional', '2330')
  transport.margin = fixtureSource(transport.margin, 'margin', '2330')
}
async function reload(code = '2330', date = DAY, beforeHandler = null) {
  vi.resetModules()
  const fresh = await import('../../api/chips-overview.js')
  endpointModules.push(fresh)
  if (beforeHandler) await beforeHandler(await import('../../api/_lib/chips-snapshot-store.js'))
  const res = response()
  await fresh.default({ method: 'POST', body: { portfolioId: 'me', codes: [code], date } }, res)
  expect(res.statusCode).toBe(200)
  return res.body
}

// A failure is any thrown or rejected value, including `undefined`/`null`; wrap
// non-Error values so they cannot read as "no failure".
function asFailure(value, phase) {
  if (value instanceof Error) return value
  const kind = value === null ? 'null' : typeof value
  return new Error(`${phase} failed with a non-Error value (${kind})`, { cause: value })
}

// Runs `body`, then always drains the background work `drain()` returns (it may open
// gates first) within `ms`, then restores. A body failure stays the reported failure,
// with any cleanup trouble attached as its cause (alongside an existing cause, never
// replacing it); a stalled writer or request becomes a named failure instead of
// Vitest's anonymous timeout. The bounded wait does not cancel real I/O, it only stops
// the test from hanging on it.
async function withBoundedCleanup(body, { label, drain, ms, restore }) {
  let primary = null
  try {
    await body()
  } catch (error) {
    primary = asFailure(error, `${label}: body`)
  }
  let timer
  try {
    const timedOut = Symbol('timed out')
    const outcome = await Promise.race([
      Promise.allSettled(drain()),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(timedOut), ms)
      }),
    ])
    if (outcome === timedOut)
      throw new Error(`${label}: background work still pending after ${ms}ms`)
    const rejected = outcome.find((result) => result.status === 'rejected')
    if (rejected) throw asFailure(rejected.reason, `${label}: cleanup`)
  } catch (error) {
    const cleanupError = asFailure(error, `${label}: cleanup`)
    if (!primary) primary = cleanupError
    else if (primary.cause === undefined) primary.cause = cleanupError
    else
      primary.cause = new AggregateError(
        [primary.cause, cleanupError],
        `${label}: cleanup also failed`,
        { cause: primary.cause }
      )
  } finally {
    clearTimeout(timer)
    restore()
  }
  if (primary) throw primary
}

async function write(writer, candidate) {
  if (writer === 'endpoint') await endpoint.__internal.mergeFreshIntoSnapshot(DAY, NOW, [candidate])
  else await store.writeChipsCoreSnapshotCas(DAY, snapshot({ [candidate.code]: candidate }))
}

async function durableOracle(expected, code = expected.code) {
  const saved = await store.readChipsSnapshot(DAY)
  expect(saved.holdings[code]).toEqual(expected)
  // These S1 fixtures deliberately have no valid observation envelope. PR-1a
  // retains the durable winner but must never serve it as a complete day.
  failLiveTransport()
  const http = await reload(code)
  expect(http.holdings[0].inst).toBeNull()
  expect(http.holdings[0].margin).toBeNull()
  expect(http.holdings[0].reason).toBe('資料未齊')
  expect(http.meta.cacheHit).toBe(false)
  return saved
}

for (const writer of ['endpoint', 'cron']) {
  describe(`${writer}: real local CAS + fresh handler reload`, () => {
    for (const provider of ['twse', 'tpex']) {
      const code = provider === 'twse' ? '2330' : '6488'
      for (const reverse of [false, true]) {
        it(`A1 raw A600/B1300 ${provider} ${reverse ? 'B→A' : 'A→B'} classifies incomplete windows as F (null inst)`, async () => {
          const a = await row('A', { code, provider })
          const b = await row('B', { code, provider })
          // PD-92: A has 3 trading days and B has 4 (missing interior D[1]), so neither has a
          // complete 5-trading-day institutional window → inst is null and class is 'F'.
          expect([a.inst, b.inst, a.margin, b.margin, a.big, b.big]).toEqual([
            null,
            null,
            2,
            2,
            0,
            0,
          ])
          expect([classifyChipsCore(a), classifyChipsCore(b)]).toEqual(['F', 'F'])
          expect(a.asOfWindow.inst).toEqual([D[2], D[1], D[0]])
          expect(b.asOfWindow.inst).toEqual([D[4], D[3], D[2], D[0]])
          const [first, second] = reverse ? [b, a] : [a, b]
          await write(writer, first)
          await write(writer, second)
          if (writer === 'endpoint') {
            const saved = await store.readChipsSnapshot(DAY)
            expect(saved?.holdings?.[code]).toBeUndefined()
          } else {
            const saved = await durableOracle(second)
            expect(second.inst).toBeNull()
            expect(second.asOf.inst).toBe(reverse ? D[2] : DAY)
            expect(saved.meta.coreWinnerCounts['failure-evidence']).toBe(1)
          }
        })
      }
    }
    for (const [aKind, bKind] of [
      ['C', 'P'],
      ['C5', 'P'],
      ['P', 'U'],
      ['U', 'U'],
    ]) {
      for (const reverse of [false, true]) {
        it(`${aKind}/${bKind} ${reverse ? 'reverse' : 'forward'} completeness precedes Q; non-C ties keep`, async () => {
          const a = await row(aKind === 'C5' ? 'C' : aKind, { big: aKind !== 'C5' })
          const b = await row(bKind, { inst: 1300 })
          const [first, second] = reverse ? [b, a] : [a, b]
          await write(writer, first)
          await write(writer, second)
          await durableOracle(aKind.startsWith('C') ? a : first)
        })
      }
    }
    for (const reverse of [false, true]) {
      it(`complete explicit FinMind defeats partial official (${reverse})`, async () => {
        const c = await row('C', { provider: 'finmind' })
        c.sources.institutional.freshness = 'fallback'
        c.sources.margin.freshness = 'fallback'
        const p = await row('P', { inst: 1300 })
        for (const candidate of reverse ? [p, c] : [c, p]) await write(writer, candidate)
        await durableOracle(c)
      })
      it(`S2 unobserved FinMind abstains without brand bypass (${reverse})`, async () => {
        const a = await row('C')
        const b = await row('C', { provider: 'finmind', inst: 1300 })
        for (const candidate of reverse ? [b, a] : [a, b]) await write(writer, candidate)
        await durableOracle(reverse ? b : a)
      })
    }
    for (const variant of [
      'correction',
      'old-raw-late-build',
      'interior',
      'margin-endpoints',
      'big-regression',
      'observation-tradeoff',
    ]) {
      for (const provider of ['twse', 'tpex', 'finmind']) {
        for (const reverse of [false, true]) {
          it(`S2 legacy invalid-envelope C/C: ${variant} residual now abstains (${provider}, ${reverse ? 'B→A' : 'A→B'})`, async () => {
            const code = provider === 'tpex' ? '6488' : '2330'
            const a = await row('C', { code, provider })
            const b = await row('C', { code, provider, inst: 1300 })
            a.coreBuild.observations = { institutional: 't2', margin: 't2' }
            b.coreBuild.observations = {
              institutional: 't1',
              margin: variant === 'observation-tradeoff' ? 't3' : 't1',
            }
            b.coreBuild.builtCompletedAt = '2026-09-18T09:00:00.000Z'
            if (variant === 'interior') b.asOfWindow.inst = [DAY, D[3], D[1]]
            if (variant === 'margin-endpoints') b.asOfWindow.margin = [DAY, D[1]]
            if (variant === 'big-regression') b.asOf.big = '2026-09-11'
            const [first, second] = reverse ? [b, a] : [a, b]
            await write(writer, first)
            await write(writer, second)
            const saved = await durableOracle(first)
            const counts =
              writer === 'endpoint'
                ? saved.meta.lastEndpointWinnerCounts
                : saved.meta.coreWinnerCounts
            expect(
              counts[
                variant === 'interior' || variant === 'margin-endpoints'
                  ? 'observation-window-mismatch'
                  : variant === 'big-regression' && !reverse
                    ? 'observation-big-date-regression'
                    : 'observation-unknown'
              ]
            ).toBe(1)
          })
        }
      }
    }
    for (const variant of [
      'mixed',
      'swapped-market',
      'fallback-is-not-finmind',
      'unknown-source',
      'cross-window',
      'cross-big-regression',
    ]) {
      for (const reverse of [false, true]) {
        it(`equal C/C incomparable ${variant} keeps entire existing (${reverse ? 'B→A' : 'A→B'})`, async () => {
          const a = await row('C', { provider: variant.startsWith('cross') ? 'finmind' : 'twse' })
          const b = await row('C', { inst: 1300 })
          if (variant === 'mixed') b.sources.margin.source = 'finmind'
          if (variant === 'swapped-market') b.sources.margin.source = 'tpex'
          if (variant === 'fallback-is-not-finmind') {
            b.sources.margin.source = 'fallback'
            b.sources.margin.freshness = 'fallback'
          }
          if (variant === 'unknown-source') delete b.sources.institutional.source
          if (variant === 'cross-window') b.asOfWindow.inst = [DAY, D[3], D[1]]
          if (variant === 'cross-big-regression') b.asOf.big = '2026-09-11'
          const [first, second] = reverse ? [b, a] : [a, b]
          await write(writer, first)
          await write(writer, second)
          const saved = await durableOracle(first)
          const counts =
            writer === 'endpoint'
              ? saved.meta.lastEndpointWinnerCounts
              : saved.meta.coreWinnerCounts
          expect(
            counts[
              variant === 'cross-window'
                ? 'observation-window-mismatch'
                : variant === 'cross-big-regression' && !reverse
                  ? 'observation-big-date-regression'
                  : 'observation-unknown'
            ]
          ).toBe(1)
        })
      }
    }
    it('CAS barrier retries fresh C + fresh sector pair; endpoint other codes survive; cron retirement is bounded', async () => {
      const partial = await row('P', { inst: 1300 })
      const complete = await row('C')
      await store.writeChipsSnapshot(
        DAY,
        snapshot(
          { 2330: partial, 9999: { ...complete, code: '9999' } },
          {
            sectorFlow: { rows: ['old'] },
            sectorFlowSource: { attempt: 'old' },
            focusSeriesByPortfolio: { me: { cards: [] } },
          }
        )
      )
      const realWrite = store.chipsSnapshotStore.writeIfVersion.bind(store.chipsSnapshotStore)
      let attempts = 0
      const barrier = vi
        .spyOn(store.chipsSnapshotStore, 'writeIfVersion')
        .mockImplementation(async (...args) => {
          attempts++
          if (attempts === 1)
            await store.writeChipsSnapshot(
              DAY,
              snapshot(
                { 2330: complete, 9999: { ...complete, code: '9999' } },
                {
                  sectorFlow: { rows: ['fresh'], buildResult: { status: 'ok' } },
                  sectorFlowSource: { attempt: 'fresh', sources: { catalog: 'sealed' } },
                  focusSeriesByPortfolio: { me: { cards: [] } },
                }
              )
            )
          return realWrite(...args)
        })
      await write(writer, partial)
      barrier.mockRestore()
      expect(attempts).toBe(2)
      const saved = await durableOracle(complete)
      expect(saved.sectorFlow).toEqual({ rows: ['fresh'], buildResult: { status: 'ok' } })
      expect(saved.sectorFlowSource).toEqual({ attempt: 'fresh', sources: { catalog: 'sealed' } })
      expect(Object.hasOwn(saved.holdings, '9999')).toBe(writer === 'endpoint')
      if (writer === 'endpoint') expect(saved.focusSeriesByPortfolio).toEqual({ me: { cards: [] } })
    })
    it('read faults consume all four attempts, never treat read error as absence', async () => {
      const old = await row('C')
      const incoming = await row('P', { inst: 1300 })
      await store.writeChipsSnapshot(DAY, snapshot({ 2330: old }))
      let reads = 0
      const fail = vi
        .spyOn(store.chipsSnapshotStore, 'readWithVersion')
        .mockImplementation(async () => {
          reads++
          throw new Error('sealed-read-fault')
        })
      await expect(write(writer, incoming)).rejects.toThrow('sealed-read-fault')
      fail.mockRestore()
      expect(reads).toBe(4)
      await durableOracle(old)
    })
    it('mixed read/conflict faults share four-attempt budget; fourth conflict leaves old durable row', async () => {
      const old = await row('C')
      const incoming = await row('C', { inst: 1300 })
      await store.writeChipsSnapshot(DAY, snapshot({ 2330: old }))
      const realRead = store.chipsSnapshotStore.readWithVersion.bind(store.chipsSnapshotStore)
      const realWrite = store.chipsSnapshotStore.writeIfVersion.bind(store.chipsSnapshotStore)
      let reads = 0,
        writes = 0
      const readBarrier = vi
        .spyOn(store.chipsSnapshotStore, 'readWithVersion')
        .mockImplementation(async (...args) => {
          reads++
          if (reads === 1) throw new Error('transient-read')
          return realRead(...args)
        })
      const writeBarrier = vi
        .spyOn(store.chipsSnapshotStore, 'writeIfVersion')
        .mockImplementation(async (...args) => {
          writes++
          await store.writeChipsSnapshot(
            DAY,
            snapshot({ 2330: old }, { meta: { concurrent: writes } })
          )
          return realWrite(...args)
        })
      await expect(write(writer, incoming)).rejects.toMatchObject({ name: 'VersionConflictError' })
      readBarrier.mockRestore()
      writeBarrier.mockRestore()
      expect([reads, writes]).toEqual([4, 3])
      await durableOracle(old)
    })
  })
}

it('Round4 exact requested d1…d5 domain: A600/B1300, P/U/U-U, C5 strictly improves both writers/orders', async () => {
  for (const writer of ['endpoint', 'cron'])
    for (const reverse of [false, true]) {
      for (const pair of [
        ['A', 'B'],
        ['P', 'U'],
        ['U', 'U'],
        ['A', 'C5'],
      ]) {
        await rm(process.env.CHIPS_SNAPSHOT_DATA_DIR, { recursive: true, force: true })
        const a = await row(pair[0], { startDate: D[0] })
        const b = await row(pair[1] === 'C5' ? 'C' : pair[1], {
          inst: 1300,
          startDate: D[0],
          big: pair[1] !== 'C5',
        })
        const [first, second] = reverse ? [b, a] : [a, b]
        await write(writer, first)
        await write(writer, second)
        const saved = await store.readChipsSnapshot(DAY)
        if (pair[0] === 'A' && pair[1] === 'B') {
          if (writer === 'endpoint') {
            expect(saved?.holdings?.['2330']).toBeUndefined()
          } else {
            expect(saved.holdings['2330']).toEqual(second)
            expect(saved.holdings['2330'].coreBuild.domain.requestedStartDate).toBe('2026-09-14')
            expect(saved.holdings['2330'].inst).toBeNull()
          }
        } else {
          expect(saved.holdings['2330']).toEqual(pair[1] === 'C5' ? b : first)
          expect(saved.holdings['2330'].coreBuild.domain.requestedStartDate).toBe('2026-09-14')
        }
      }
    }
})

it('classification: strict finite zero, explicit contradictions/gaps, TDCC-only, legacy U', async () => {
  const c = await row('C')
  for (const bad of [null, '0', true, NaN, Infinity])
    expect(classifyChipsCore({ ...c, inst: bad })).toBe('F')
  expect(classifyChipsCore({ ...c, inst: 0, margin: 0, big: 0 })).toBe('C')
  expect(classifyChipsCore({ ...c, sources: { institutional: 'ok', margin: 'ok' } })).toBe('U')
  expect(classifyChipsCore({ ...c, status: 'partial' })).toBe('U')
  expect(classifyChipsCore(await row('C', { big: false }))).toBe('C')
  expect(
    classifyChipsCore({
      ...c,
      status: 'partial',
      sources: { ...c.sources, tdcc: { status: 'partial', isPartial: true } },
    })
  ).toBe('U')
  for (const status of ['partial', 'empty', 'failed'])
    expect(
      classifyChipsCore({ ...c, sources: { ...c.sources, margin: { status, isPartial: false } } })
    ).toBe('P')
})

it('domain: unknown/invalid/cross requested/price domains keep old; invalid incoming cannot enter empty', async () => {
  const c = await row('C')
  const context = { date: DAY, code: '2330' }
  for (const change of [
    { requestedStartDate: D[0] },
    { includePriceSanity: false, priceStartDate: null, priceEndDate: null },
    { priceAggregationVersion: 'price-v2' },
    { schemaVersion: 99 },
    { snapshotDay: D[0] },
    { code: '6488' },
  ]) {
    const next = structuredClone(c)
    Object.assign(next.coreBuild.domain, change)
    expect(selectChipsCoreWinner(c, next, context).row).toBe(c)
    expect(chipsCoreApplicable(next, c.coreBuild.domain)).toBe(false)
  }
  const legacy = { ...c, coreBuild: undefined }
  // #1109 FIX1: legacy rows predate the v2 aggregation; a current build supersedes
  // them and the reader never certifies them (was domain-incomparable / applicable).
  expect(selectChipsCoreWinner(legacy, c, context).reason).toBe('aggregation-supersede')
  expect(selectChipsCoreWinner(null, legacy, context).reason).toBe('legacy-insert')
  expect(chipsCoreApplicable(legacy, c.coreBuild.domain)).toBe(false)
  const wrong = { ...c, code: '6488' }
  expect(selectChipsCoreWinner(null, wrong, context).row).toBeNull()
})

it('builder actual resolved options: omitted core dates single-day; price false ignored; timeout not identity', async () => {
  await row('C')
  const a = await builder.buildHoldingChipRecord('2330')
  const b = await builder.buildHoldingChipRecord('2330', { timeoutMs: 30000, priceStartDate: D[0] })
  expect(a.coreBuild.domain).toEqual({
    schemaVersion: 1,
    snapshotDay: DAY,
    code: '2330',
    requestedStartDate: DAY,
    requestedEndDate: DAY,
    aggregationVersion: 'chips-core-v2',
    includePriceSanity: false,
    priceStartDate: null,
    priceEndDate: null,
    priceAggregationVersion: 'chips-price-sanity-v1',
  })
  expect(b.coreBuild.domain).toEqual(a.coreBuild.domain)
})

it('reader mismatched domain triggers DC live; fire-and-forget does not certify durable replacement', async () => {
  const old = await row('C', { startDate: D[0] })
  await store.writeChipsSnapshot(DAY, snapshot({ 2330: old }))
  await row('C', { inst: 1300 })
  enableTransportEvidence()
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const realWrite = store.chipsSnapshotStore.writeIfVersion.bind(store.chipsSnapshotStore)
  let markEntered
  let enteredFlag = false
  const entered = new Promise((resolve) => {
    markEntered = () => {
      enteredFlag = true
      resolve()
    }
  })
  let finished
  const done = new Promise((resolve) => {
    finished = resolve
  })
  const barrier = vi
    .spyOn(store.chipsSnapshotStore, 'writeIfVersion')
    .mockImplementation(async (...args) => {
      markEntered()
      await gate
      try {
        return await realWrite(...args)
      } finally {
        finished()
      }
    })
  const res = response()
  let returned = false
  const request = endpoint
    .default({ method: 'POST', body: { portfolioId: 'me', codes: ['2330'], date: DAY } }, res)
    .then(() => {
      returned = true
    })
  let settleDeadline
  // Budgets stay under Vitest's 15s: 5s shared by both waits below, 2s per cleanup.
  // A writer that never starts fails the enteredFlag assertion instead of timing out,
  // and an awaited-writer mutant reaches the boolean assertion and still gets released.
  const deadline = new Promise((resolve) => {
    settleDeadline = setTimeout(resolve, 5000)
  })
  await withBoundedCleanup(
    async () => {
      await Promise.race([entered, deadline])
      expect(enteredFlag).toBe(true)
      // The handler still has focus/sector storage reads after starting the writer.
      await Promise.race([request, deadline])
      expect(returned).toBe(true)
      expect(res.body.holdings[0].inst).toBe(1300)
      expect(res.body.meta.cacheHit).toBe(false)
      expect((await store.readChipsSnapshot(DAY)).holdings['2330']).toEqual(old)
    },
    {
      label: 'fire-and-forget writer',
      drain: () => {
        clearTimeout(settleDeadline)
        release()
        // `done` only settles once the spy ran; a writer that never started has nothing to wait for.
        return enteredFlag ? [request, done] : [request]
      },
      ms: 2000,
      restore: () => barrier.mockRestore(),
    }
  )
  expect((await store.readChipsSnapshot(DAY)).holdings['2330']).toEqual(old)
  // Storage keeps A, but request B cannot return A as a hit.
  let finishedAgain, againBarrier
  const doneAgain = new Promise((resolve) => {
    finishedAgain = resolve
  })
  await withBoundedCleanup(
    async () => {
      const again = await reload('2330', DAY, (freshStore) => {
        const freshWrite = freshStore.chipsSnapshotStore.writeIfVersion.bind(
          freshStore.chipsSnapshotStore
        )
        againBarrier = vi
          .spyOn(freshStore.chipsSnapshotStore, 'writeIfVersion')
          .mockImplementation(async (...args) => {
            try {
              return await freshWrite(...args)
            } finally {
              finishedAgain()
            }
          })
      })
      expect(again.holdings[0].inst).toBe(1300)
      expect(again.meta.cacheHit).toBe(false)
    },
    {
      label: 'fresh reload writer',
      // Await the independent best-effort writer before isolated root cleanup; it
      // only exists once reload installed the spy.
      drain: () => (againBarrier ? [doneAgain] : []),
      ms: 2000,
      restore: () => againBarrier?.mockRestore(),
    }
  )
})

it('natural endpoint DC miss races a writer: HTTP DC; CAS preserves an incomparable existing row', async () => {
  const old = await row('C')
  await row('C', { inst: 1300 })
  enableTransportEvidence()
  let release
  transport.wait = new Promise((resolve) => {
    release = resolve
  })
  let markStarted
  const started = new Promise((resolve) => {
    markStarted = resolve
  })
  transport.started = markStarted
  const res = response()
  const request = endpoint.default(
    { method: 'POST', body: { portfolioId: 'me', codes: ['2330'], date: DAY } },
    res
  )
  await started
  await store.writeChipsSnapshot(DAY, snapshot({ 2330: old }))
  let finished
  const done = new Promise((resolve) => {
    finished = resolve
  })
  const realWrite = store.chipsSnapshotStore.writeIfVersion.bind(store.chipsSnapshotStore)
  const barrier = vi
    .spyOn(store.chipsSnapshotStore, 'writeIfVersion')
    .mockImplementation(async (...args) => {
      try {
        return await realWrite(...args)
      } finally {
        finished()
      }
    })
  release()
  transport.wait = null
  await request
  expect(res.body.holdings[0].inst).toBe(1300)
  await done
  barrier.mockRestore()
  await durableOracle(old)
})

it('write failure preserves durable row; fire-and-forget HTTP still reports attempt only', async () => {
  const old = await row('C', { startDate: D[0] })
  await store.writeChipsSnapshot(DAY, snapshot({ 2330: old }))
  await row('C', { inst: 1300 })
  enableTransportEvidence()
  let finish
  const done = new Promise((resolve) => {
    finish = resolve
  })
  const barrier = vi
    .spyOn(store.chipsSnapshotStore, 'writeIfVersion')
    .mockImplementation(async () => {
      finish()
      throw new Error('sealed-write-fault')
    })
  const res = response()
  await endpoint.default(
    { method: 'POST', body: { portfolioId: 'me', codes: ['2330'], date: DAY } },
    res
  )
  await done
  expect(res.body.holdings[0].inst).toBe(1300)
  expect((await store.readChipsSnapshot(DAY)).holdings['2330']).toEqual(old)
  barrier.mockRestore()
})

async function cronAttempt(rows, overrides = {}) {
  const res = response()
  await cron.handleCollectChips(
    { method: 'POST', headers: { authorization: 'Bearer fixture-only' } },
    res,
    {
      now: new Date(NOW),
      loadTrackedStocks: async () => ({
        trackedStocks: Object.keys(rows).map((code) => ({ code, name: `fixture-${code}` })),
        records: [],
      }),
      computeFocus: async () => ({}),
      buildRecord: async (code) => rows[code],
      pauseMs: 0,
      pruneSnapshots: async () => ({ deleted: [] }),
      sectorOuterBudgetMs: 0,
      withCronLock: async (_name, _options, fn) => fn(),
      logger: quiet,
      ...overrides,
    }
  )
  return { status: res.statusCode, body: res.body }
}
async function marker() {
  const { readLastSuccess } = await import('../../api/_lib/last-success-store.js')
  return readLastSuccess('collect-chips', null)
}

it('real markSuccess then deadline markFailure: retained winners do not wash skipped attempt; retired code stays retired', async () => {
  const old = await row('C')
  const old2 = await row('C', { code: '2454' })
  const removed = await row('C', { code: '9999' })
  const initial = await cronAttempt({ 2330: old, 2454: old2, 9999: removed })
  expect(initial.status).toBe(200)
  const before = await marker()
  expect(before.lastAttemptStatus).toBe('success')
  let ticks = 0
  vi.setSystemTime(new Date('2026-09-18T09:00:00.000Z'))
  const result = await cronAttempt(
    { 2330: await row('P', { inst: 1300 }), 2454: old2 },
    { concurrency: 1, maxJobMs: 5, clock: () => (ticks++ < 3 ? 0 : 10) }
  )
  expect((await marker()).lastAttemptStatus).toBe('failed')
  expect(result.status).toBe(500)
  expect(result.body.reason).toBe('time_budget_skipped')
  expect(result.body.skippedTimeBudget).toBe(1)
  const saved = await store.readChipsSnapshot(DAY)
  expect(saved.holdings).toEqual({ 2330: old, 2454: old2 })
  const after = await marker()
  expect(after.lastAttemptStatus).toBe('failed')
  expect(after.lastSuccessAt).toBe(before.lastSuccessAt)
  expect(after.reason).toBe('time_budget_skipped')
  expect(after.lastAttemptAt).toBe('2026-09-18T09:00:00.000Z')
})

it('all new F still throws/fails; partial finite succeeds; sector-only failure does not change core marker', async () => {
  const old = await row('C')
  expect((await cronAttempt({ 2330: old })).status).toBe(200)
  const before = await marker()
  const failed = { ...old, status: 'fetch_failed', inst: null, margin: null, big: null }
  expect((await cronAttempt({ 2330: failed })).status).toBe(500)
  expect((await marker()).reason).toBe('all_stocks_failed')
  expect((await marker()).lastSuccessAt).toBe(before.lastSuccessAt)
  expect((await store.readChipsSnapshot(DAY)).holdings['2330']).toEqual(old)
  expect((await cronAttempt({ 2330: await row('P', { inst: 1300 }) })).status).toBe(200)
  expect((await marker()).lastAttemptStatus).toBe('success')
  expect((await store.readChipsSnapshot(DAY)).holdings['2330']).toEqual(old)
})

it('cron write/read/conflict failures use real markFailure, preserve prior lastSuccess and durable row', async () => {
  const old = await row('C')
  await cronAttempt({ 2330: old })
  const prior = await marker()
  const barrier = vi
    .spyOn(store.chipsSnapshotStore, 'writeIfVersion')
    .mockRejectedValue(new Error('sealed-write-fault'))
  const result = await cronAttempt({ 2330: await row('C', { inst: 1300 }) })
  barrier.mockRestore()
  expect(result.status).toBe(500)
  expect((await marker()).reason).toBe('write_failed')
  const after = await marker()
  expect(after.lastAttemptStatus).toBe('failed')
  expect(after.lastSuccessAt).toBe(prior.lastSuccessAt)
  expect((await store.readChipsSnapshot(DAY)).holdings['2330']).toEqual(old)
})

it('cron usable/F same run keeps C but summary remains attempt; no cross-day pair; generic replacement/addon patch unchanged', async () => {
  const old = await row('C')
  const old2 = await row('C', { code: '2454' })
  await store.writeChipsSnapshot(
    DAY,
    snapshot(
      { 2330: old, 2454: old2 },
      { sectorFlow: { rows: ['pair'] }, sectorFlowSource: { lineage: 'pair' } }
    )
  )
  const result = await cronAttempt({
    2330: old,
    2454: { ...old2, status: 'fetch_failed', inst: null, margin: null },
  })
  expect(result.body.succeeded).toBe(1)
  expect(result.body.fetchFailed).toBe(1)
  expect(result.status).toBe(500)
  expect((await marker()).lastAttemptStatus).toBe('failed')
  expect((await store.readChipsSnapshot(DAY)).holdings['2454']).toEqual(old2)
  await store.patchChipsSnapshot(DAY, { focusSeriesByPortfolio: { me: { cards: ['focus'] } } })
  expect((await store.readChipsSnapshot(DAY)).holdings['2454']).toEqual(old2)
  await store.writeChipsSnapshotCas(DAY, snapshot({ 2330: await row('P') }))
  expect(Object.keys((await store.readChipsSnapshot(DAY)).holdings)).toEqual(['2330'])
  expect((await store.readChipsSnapshot(DAY)).sectorFlow).toBeUndefined()
  await store.writeChipsCoreSnapshotCas('2026-09-21', {
    date: '2026-09-21',
    generatedAt: NOW,
    holdings: {},
  })
  expect((await store.readChipsSnapshot('2026-09-21')).sectorFlow).toBeUndefined()
})

for (const writer of ['endpoint', 'cron']) {
  it(`${writer}: read-error at absent key never fabricates durable 600`, async () => {
    const incoming = await row('C')
    let reads = 0
    const fail = vi
      .spyOn(store.chipsSnapshotStore, 'readWithVersion')
      .mockImplementation(async () => {
        reads++
        throw new Error('sealed-read-fault')
      })
    try {
      await write(writer, incoming)
    } catch {
      /* failure is observed below outside writer */
    }
    fail.mockRestore()
    const saved = await store.readChipsSnapshot(DAY)
    expect(saved?.holdings?.['2330']?.inst ?? null).toBeNull()
    expect(reads).toBe(4)
  })
  it(`${writer}: transitory read faults consume three tries then fourth succeeds`, async () => {
    const c = await row('C')
    const read = store.chipsSnapshotStore.readWithVersion.bind(store.chipsSnapshotStore)
    let reads = 0
    const barrier = vi
      .spyOn(store.chipsSnapshotStore, 'readWithVersion')
      .mockImplementation(async (...args) => {
        reads++
        if (reads < 4) throw new Error('transient')
        return read(...args)
      })
    await write(writer, c)
    barrier.mockRestore()
    expect(reads).toBe(4)
    await durableOracle(c)
  })
  it(`${writer}: cross-provider reversed margin endpoints are incomparable`, async () => {
    const a = await row('C', { provider: 'finmind' })
    const b = await row('C', { inst: 1300 })
    a.asOfWindow.margin.reverse()
    b.asOfWindow.margin.reverse()
    await write(writer, a)
    await write(writer, b)
    await durableOracle(a)
  })
}

it('historical request applicability: wrong domain cannot suppress original fallback; finite P is rejected in favor of history DC', async () => {
  const a = await row('C')
  const previous = '2026-09-17'
  const historical = completeFixture(a, previous)
  historical.coreBuild.domain = builder.buildHoldingChipDomain('2330', {
    date: previous,
    startDate: '2026-09-08',
    endDate: previous,
    includePriceSanity: true,
  })
  historical.inst = 777
  historical.reason = 'historical-compatible'
  await store.writeChipsSnapshot(previous, {
    date: previous,
    generatedAt: NOW,
    holdings: { 2330: historical },
  })
  const wrong = await row('C', { startDate: D[0] })
  await store.writeChipsSnapshot(DAY, snapshot({ 2330: wrong }))
  transport.inst = sourceResult([], 'twse')
  transport.margin = sourceResult([], 'twse')
  transport.tdcc = []
  const body = await reload()
  expect(body.holdings[0].inst).toBe(777)
  expect(body.meta.snapshotDate).toBe(previous)
  const partial = await row('P', { inst: 1300 })
  await store.writeChipsSnapshot(DAY, snapshot({ 2330: partial }))
  failLiveTransport()
  const hit = await reload()
  expect(hit.holdings[0].inst).toBe(777)
  expect(hit.meta.cacheHit).toBe(false)
})

it('sector-only build failure leaves real core success marker; no persisted amber assertion', async () => {
  const complete = await row('C')
  const result = await cronAttempt(
    { 2330: complete },
    {
      sectorOuterBudgetMs: 300000,
      buildSectorFlow: async () => {
        throw new Error('sealed-sector-only-fault')
      },
    }
  )
  expect(result.status).toBe(200)
  expect(result.body.sectorFlowError).toBeTruthy()
  expect((await marker()).lastAttemptStatus).toBe('success')
  expect((await store.readChipsSnapshot(DAY)).holdings[2330]).toEqual(complete)
})

it('old owning-day C without observation stays unchanged while a new owning-day absent slot is created', async () => {
  const old = await row('C')
  await store.writeChipsSnapshot(DAY, snapshot({ 2330: old }))
  const nextDay = '2026-09-21'
  const next = await builder.buildHoldingChipRecord('2330', {
    date: nextDay,
    startDate: '2026-09-12',
    endDate: nextDay,
    includePriceSanity: true,
  })
  await store.writeChipsCoreSnapshotCas(nextDay, {
    date: nextDay,
    generatedAt: '2026-09-21T08:00:00.000Z',
    holdings: { 2330: next },
  })
  expect((await store.readChipsSnapshot(DAY)).holdings[2330]).toEqual(old)
  expect((await store.readChipsSnapshot(nextDay)).holdings[2330]).toEqual(next)
  const body = await reload('2330', nextDay)
  expect(body.holdings[0].inst).toBeNull()
  expect(body.meta.cacheHit).toBe(false)
  expect(body.meta.sections.holdings.dayCompleteness.codes['2330'].terminal).toBe('unresolved')
})

it('unbounded price request is rejected before fetching instead of emitting illegal domain or guessing a window', async () => {
  await expect(
    builder.buildHoldingChipRecord('2330', { includePriceSanity: true })
  ).rejects.toThrow('bounded price dates are required')
})

for (const writer of ['endpoint', 'cron']) {
  for (const reverse of [false, true]) {
    for (const variant of ['legacy', 'requested-window', 'price-version']) {
      it(`${writer}: durable domain-incomparable ${variant} ${reverse ? 'B→A' : 'A→B'} + honest fresh request`, async () => {
        const a = await row('C')
        const b = await row('C', { inst: 1300 })
        if (variant === 'legacy') delete b.coreBuild.domain
        if (variant === 'requested-window') b.coreBuild.domain.requestedStartDate = D[0]
        if (variant === 'price-version') b.coreBuild.domain.priceAggregationVersion = 'price-v2'
        const [first, second] = reverse ? [b, a] : [a, b]
        // #1109 FIX1: a legacy (pre-v2 aggregation) row is superseded by the current one.
        const superseded = variant === 'legacy' && reverse
        const kept = superseded ? second : first
        await write(writer, first)
        await write(writer, second)
        const saved = await store.readChipsSnapshot(DAY)
        expect(saved.holdings[2330]).toEqual(kept)
        const counts =
          writer === 'endpoint' ? saved.meta.lastEndpointWinnerCounts : saved.meta.coreWinnerCounts
        expect(counts[superseded ? 'aggregation-supersede' : 'domain-incomparable']).toBe(1)
        // A mismatched slot remains durable but cannot certify this request.
        await row('C', { inst: 1900 })
        enableTransportEvidence()
        let finish, barrier
        const done = new Promise((resolve) => {
          finish = resolve
        })
        const http = await reload('2330', DAY, (freshStore) => {
          const real = freshStore.chipsSnapshotStore.writeIfVersion.bind(
            freshStore.chipsSnapshotStore
          )
          barrier = vi
            .spyOn(freshStore.chipsSnapshotStore, 'writeIfVersion')
            .mockImplementation(async (...args) => {
              try {
                return await real(...args)
              } finally {
                finish()
              }
            })
        })
        const miss = true
        expect(http.holdings[0].inst).toBe(1900)
        expect(http.meta.cacheHit).toBe(!miss)
        if (miss) await done
        barrier.mockRestore()
        expect((await store.readChipsSnapshot(DAY)).holdings[2330]).toEqual(kept)
      })
    }
  }
  it(`${writer}: real raw zero inst/margin/big are all finite and durable`, async () => {
    await row('C', { inst: 0 })
    transport.margin = sourceResult(
      D.map((date) => ({ date, marginBalance: 100 })),
      'twse'
    )
    const zero = await builder.buildHoldingChipRecord('2330', {
      date: DAY,
      startDate: START,
      endDate: DAY,
      includePriceSanity: true,
    })
    expect([zero.inst, zero.margin, zero.big]).toEqual([0, 0, 0])
    expect(classifyChipsCore(zero)).toBe('C')
    await write(writer, zero)
    await durableOracle(zero)
  })
}

it('reader domain repair preserves existing single-container walkback for missing requested codes', async () => {
  await row('C')
  const legacy = { code: '2330', inst: 777, margin: 0, big: 0, status: 'ok' }
  await store.writeChipsSnapshot('2026-09-16', {
    date: '2026-09-16',
    generatedAt: NOW,
    holdings: { 2330: legacy },
  })
  await store.writeChipsSnapshot('2026-09-17', {
    date: '2026-09-17',
    generatedAt: NOW,
    holdings: { 2454: { ...legacy, code: '2454' } },
  })
  transport.inst = sourceResult([], 'twse')
  transport.margin = sourceResult([], 'twse')
  transport.tdcc = []
  const body = await reload()
  expect(body.holdings[0].inst).toBeNull()
  expect(body.holdings[0].status).toBe('fetch_failed')
})

it('LOCK 5.1 parity: complete core C iff the row has no core gap; excluded statuses stay U', async () => {
  const base = await row('C')
  const sourceCases = [
    [{ status: 'ok', isPartial: false, errors: [] }, true],
    [{ status: 'fallback', isPartial: false, errors: null }, true],
    [{ status: 'ok', isPartial: false }, true],
    [{ status: 'ok', isPartial: false, errors: [{ reason: 'timeout' }] }, false],
    [{ status: 'ok', isPartial: false, errors: 'invalid' }, false],
    [{ status: 'ok', isPartial: true }, false],
    [{ status: 'partial', isPartial: false }, false],
    [{ status: 'empty', isPartial: false }, false],
    [{ status: 'failed', isPartial: false }, false],
    [{ status: 'unknown', isPartial: false }, false],
    [null, false],
    ['ok', false],
  ]
  for (const [source, sourceComplete] of sourceCases) {
    for (const status of ['ok', 'partial', 'fetch_failed', 'no_coverage', 'demo']) {
      for (const big of [0, null, NaN, Infinity]) {
        for (const inst of [0, null]) {
          const fixture = {
            ...base,
            status,
            big,
            inst,
            sources: { ...base.sources, institutional: source, margin: source },
          }
          const complete =
            sourceComplete && Number.isFinite(inst) && Number.isFinite(fixture.margin)
          const excluded = ['fetch_failed', 'no_coverage', 'demo'].includes(status)
          expect(classifyChipsCore(fixture) === 'C').toBe(
            complete && !excluded && classifyChipRecordGap(fixture) !== 'core'
          )
          if (['no_coverage', 'demo'].includes(status) && complete) {
            expect(classifyChipRecordGap(fixture)).toBeNull()
            expect(classifyChipsCore(fixture)).toBe('U')
          }
        }
      }
    }
  }
  for (const status of ['partial', 'empty', 'failed']) {
    expect(
      classifyChipsCore({
        ...base,
        status: 'partial',
        sources: { ...base.sources, tdcc: { status, isPartial: status === 'partial' } },
      })
    ).toBe('U')
  }
  expect(classifyChipsCore({ ...base, status: 'ok', big: null })).toBe('U')
})

for (const writer of ['endpoint', 'cron']) {
  for (const reverse of [false, true]) {
    it(`X2 TDCC two weeks C5 (600) vs P6 (1300): ${writer} ${reverse ? 'P6→X2' : 'X2→P6'} fresh reload keeps 600`, async () => {
      await row('C')
      transport.tdcc = ['2026-09-11', DAY].map((date) => ({ date, largeHolderPct: 60 }))
      const builtX2 = await builder.buildHoldingChipRecord('2330', {
        date: DAY,
        startDate: START,
        endDate: DAY,
        includePriceSanity: true,
      })
      const x2 = completeFixture(builtX2, DAY)
      const p6 = await row('P', { inst: 1300 })
      expect([x2.inst, x2.big, x2.status, x2.sources.tdcc.status]).toEqual([
        600,
        null,
        'partial',
        'ok',
      ])
      expect([p6.inst, p6.big]).toEqual([1300, 0])
      expect([classifyChipRecordGap(x2), classifyChipRecordGap(p6)]).toEqual(['tdcc', 'core'])
      for (const candidate of reverse ? [p6, x2] : [x2, p6]) await write(writer, candidate)
      const saved = await store.readChipsSnapshot(DAY)
      expect(saved.holdings[2330]).toEqual(x2)
      const http = await reload()
      expect(http.meta.cacheHit).toBe(true)
      expect(http.holdings[0].inst).toBe(600)
      expect(http.holdings[0].big).toBeNull()
      expect(http.holdings[0].coreBuild).toEqual(x2.coreBuild)
    })
  }
}

async function seedHistorical(base, date, inst, applicable) {
  const start = new Date(`${date}T00:00:00Z`)
  start.setUTCDate(start.getUTCDate() - 9)
  const candidate = completeFixture(base, date)
  candidate.inst = inst
  candidate.reason = `historical:${date}:${inst}`
  candidate.coreBuild.domain = builder.buildHoldingChipDomain('2330', {
    date,
    startDate: applicable ? start.toISOString().slice(0, 10) : date,
    endDate: date,
    includePriceSanity: true,
  })
  await store.writeChipsSnapshot(date, { date, generatedAt: NOW, holdings: { 2330: candidate } })
}
function failLiveTransport() {
  transport.inst = sourceResult([], 'twse')
  transport.margin = sourceResult([], 'twse')
  transport.tdcc = []
}

it('historical domain repair skips D-1 inapplicable C and serves D-2 applicable 777', async () => {
  const base = await row('C')
  await seedHistorical(base, '2026-09-17', 999, false)
  await seedHistorical(base, '2026-09-16', 777, true)
  failLiveTransport()
  const http = await reload()
  expect(http.holdings[0].inst).toBe(777)
  expect(http.holdings[0].reason).toBe('historical:2026-09-16:777')
  expect(http.meta.snapshotDate).toBe('2026-09-16')
})

it('inventory domain repair: 16-day window exhausted, older inapplicable row skipped for applicable 777', async () => {
  const base = await row('C')
  // All 16 prior calendar-day containers exist but are inapplicable. The next
  // inventory entry is also inapplicable, so dropping its domain check is observable.
  for (let back = 1; back <= 17; back += 1) {
    const date = new Date(`${DAY}T00:00:00Z`)
    date.setUTCDate(date.getUTCDate() - back)
    await seedHistorical(base, date.toISOString().slice(0, 10), 999, false)
  }
  await seedHistorical(base, '2026-08-31', 777, true)
  failLiveTransport()
  const http = await reload()
  expect(http.holdings[0].inst).toBe(777)
  expect(http.holdings[0].reason).toBe('historical:2026-08-31:777')
  expect(http.meta.snapshotDate).toBe('2026-08-31')
  // Pin the path, not just the row: the dates above only exhaust the walkback window
  // while HOLDINGS_WALKBACK_MAX_BACK < 18. Only the inventory fallback stamps this reason.
  expect(http.meta.freshness.reason).toBe('last-known-good')
})

it('production default domain witness: real cron handler/builder then fresh default endpoint is a cron cache hit', async () => {
  await row('C')
  enableTransportEvidence()
  let fetches = 0
  transport.started = () => {
    fetches += 1
  }
  // Undefined buildRecord activates handleCollectChips -> collectChipsSnapshots'
  // real builder. Neither the chip nor the price start/end options are supplied.
  const attempt = await cronAttempt({ 2330: null }, { buildRecord: undefined })
  expect(attempt.status).toBe(200)
  expect(fetches).toBe(1)
  const saved = await store.readChipsSnapshot(DAY)
  expect(saved.holdings[2330].inst).toBe(600)
  expect(saved.holdings[2330].coreBuild.domain).toMatchObject({
    requestedStartDate: '2026-09-09',
    requestedEndDate: DAY,
    priceStartDate: '2026-09-04',
    priceEndDate: DAY,
    includePriceSanity: true,
  })
  // A miss cannot accidentally reproduce the cron value from the transport.
  failLiveTransport()
  const http = await reload()
  expect(http.meta.cacheHit).toBe(true)
  expect(http.holdings[0].inst).toBe(600)
  expect(http.holdings[0].coreBuild).toEqual(saved.holdings[2330].coreBuild)
  expect(fetches).toBe(1)
})

// #1109 residual 1 FIX1 (Codex R1 F2): a row persisted under the pre-#1109
// aggregation (partial-sum: an unknown dealer day still summed foreign+investment)
// must neither beat the corrected null in either writer nor be served by the reader.
// The stale row is a genuine builder output re-stamped with the version the base
// code wrote ('chips-core-v1'), or with no domain at all (legacy). Expected values
// are hand-written: 5 days × foreignNet 120000 股 = 600 張; the corrected build is null.
describe('#1109 FIX1 F2: stale aggregation cannot outlive the corrected null', () => {
  function dealerNullRaw() {
    transport.inst = sourceResult(
      D.map((date, i) => ({
        date,
        foreignNet: 120000,
        investmentNet: 0,
        dealerNet: i === 2 ? null : 0,
      })),
      'twse'
    )
  }
  async function staleRow(variant) {
    const stale = await row('C')
    expect(stale.inst).toBe(600)
    if (variant === 'legacy') delete stale.coreBuild.domain
    else stale.coreBuild.domain.aggregationVersion = 'chips-core-v1'
    return stale
  }
  async function correctedRow() {
    dealerNullRaw()
    const corrected = await builder.buildHoldingChipRecord('2330', {
      date: DAY,
      startDate: START,
      endDate: DAY,
      includePriceSanity: true,
    })
    expect(corrected.inst).toBeNull()
    expect(corrected.status).toBe('partial')
    return corrected
  }

  for (const variant of ['v1', 'legacy']) {
    it(`cron writer: corrected null replaces stale ${variant} 600; HTTP never serves 600`, async () => {
      const stale = await staleRow(variant)
      await store.writeChipsSnapshot(DAY, snapshot({ 2330: stale }))
      const corrected = await correctedRow()
      await store.writeChipsCoreSnapshotCas(DAY, snapshot({ 2330: corrected }))
      const saved = await store.readChipsSnapshot(DAY)
      expect(saved.holdings['2330'].inst).toBeNull()
      expect(saved.meta.coreWinnerCounts['aggregation-supersede']).toBe(1)
      expect(saved.meta.coreWinnerCounts['quality-keep']).toBeUndefined()
      const http = await reload()
      expect(http.holdings[0].inst).toBeNull()
      expect(JSON.stringify(http.holdings)).not.toContain('"inst":600')
    })

    it(`reader: stale ${variant} 600 with no new write is not a cache hit`, async () => {
      const stale = await staleRow(variant)
      await store.writeChipsSnapshot(DAY, snapshot({ 2330: stale }))
      dealerNullRaw()
      const http = await reload()
      expect(http.meta.cacheHit).toBe(false)
      expect(http.holdings[0].inst).toBeNull()
    })

    it(`endpoint writer: usable current row supersedes stale ${variant} row`, async () => {
      const stale = await staleRow(variant)
      await store.writeChipsSnapshot(DAY, snapshot({ 2330: stale }))
      const current = await row('C', { inst: 1300 })
      await write('endpoint', current)
      const saved = await store.readChipsSnapshot(DAY)
      expect(saved.holdings['2330'].inst).toBe(1300)
      expect(saved.meta.lastEndpointWinnerCounts['aggregation-supersede']).toBe(1)
    })

    it(`historical walkback skips stale ${variant} 600 instead of serving it`, async () => {
      const stale = await staleRow(variant)
      const prev = '2026-09-17'
      stale.coreBuild.domain &&= builder.buildHoldingChipDomain('2330', {
        date: prev,
        startDate: '2026-09-08',
        endDate: prev,
        includePriceSanity: true,
      })
      if (stale.coreBuild.domain) stale.coreBuild.domain.aggregationVersion = 'chips-core-v1'
      await store.writeChipsSnapshot(prev, {
        date: prev,
        generatedAt: NOW,
        holdings: { 2330: stale },
      })
      failLiveTransport()
      const http = await reload()
      expect(JSON.stringify(http.holdings)).not.toContain('"inst":600')
      expect(http.meta.snapshotDate).not.toBe(prev)
    })
  }

  // #1109 FIX2 (decision §2.1): migration is scoped to WITHDRAWN versions. A version this
  // code does not know (e.g. a newer one met after a rollback) is not proven older: it is
  // kept by both incoming kinds and, being a different domain, never served by the reader.
  for (const incoming of ['corrected-null', 'usable']) {
    it(`unknown aggregation version is not migrated (${incoming}): kept durably, never served`, async () => {
      const unknown = await row('C', { inst: 1300 })
      unknown.coreBuild.domain.aggregationVersion = 'chips-core-v9'
      await store.writeChipsSnapshot(DAY, snapshot({ 2330: unknown }))
      const next = incoming === 'usable' ? await row('C', { inst: 1900 }) : await correctedRow()
      await store.writeChipsCoreSnapshotCas(DAY, snapshot({ 2330: next }))
      const saved = await store.readChipsSnapshot(DAY)
      expect(saved.holdings['2330'].inst).toBe(1300)
      expect(saved.holdings['2330'].coreBuild.domain.aggregationVersion).toBe('chips-core-v9')
      const reason = incoming === 'usable' ? 'domain-incomparable' : 'quality-keep'
      expect(saved.meta.coreWinnerCounts[reason]).toBe(1)
      expect(saved.meta.coreWinnerCounts['aggregation-supersede']).toBeUndefined()
      if (incoming === 'usable') enableTransportEvidence()
      const http = await reload()
      expect(http.meta.cacheHit).toBe(false)
      expect(http.holdings[0].inst).toBe(incoming === 'usable' ? 1900 : null)
    })
  }

  it('current-version complete row still keeps against a later corrected null (quality-keep unchanged)', async () => {
    const complete = await row('C')
    await store.writeChipsCoreSnapshotCas(DAY, snapshot({ 2330: complete }))
    const corrected = await correctedRow()
    await store.writeChipsCoreSnapshotCas(DAY, snapshot({ 2330: corrected }))
    const saved = await store.readChipsSnapshot(DAY)
    expect(saved.holdings['2330'].inst).toBe(600)
    expect(saved.meta.coreWinnerCounts['quality-keep']).toBe(1)
  })
})
