// @ts-check
// @vitest-environment node
// PR-W only: real builder, endpoint merge, cron and local CAS; fake dated adapters/clock.
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import {
  chipsRowDayCompleteness,
  CHIPS_DAY_COMPLETE_POLICY_VERSION,
} from '../../src/lib/chipsDayCompleteness.js'
import {
  chipsCoreWindowConsistent,
  selectChipsCoreWinner,
  classifyChipsCore,
} from '../../src/lib/chipsCoreWinner.js'

const transport = vi.hoisted(() => ({ inst: null, margin: null, tdcc: [] }))
vi.mock('../../src/lib/dataAdapters/twseInstitutionalAdapter.js', () => ({
  fetchInstitutionalFromOfficialSourceResult: async () => structuredClone(transport.inst),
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
vi.mock('../../api/_lib/require-portfolio.js', () => ({
  requirePortfolioOrLocalDev: () => ({}),
  PortfolioAccessError: class extends Error {},
}))

// Fixed oracle: Monday 2026-06-15(Mon), previous close 2026-06-12(Fri).
const DAY = '2026-06-15'
const PREV = '2026-06-12'
const DAYS = ['2026-06-08', '2026-06-09', '2026-06-10', '2026-06-11', PREV, DAY]
const NOW = '2026-06-15T08:00:00.000Z'
const LATER = '2026-06-15T08:00:10.000Z'
const quiet = { info() {}, warn() {}, error() {} }
let root, store, builder, endpoint, cron, observation
const env = { ...process.env }
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'chips-dc-'))
  Object.assign(process.env, {
    STORAGE_LOCAL_DATA_DIR: root,
    CHIPS_SNAPSHOT_DATA_DIR: path.join(root, 'chips'),
    STORAGE_PRIMARY_CHIPS_SNAPSHOT: 'local',
    STORAGE_SHADOW_READ_CHIPS_SNAPSHOT: 'false',
    STORAGE_SHADOW_WRITE_CHIPS_SNAPSHOT: 'false',
  })
  vi.stubGlobal('fetch', () => {
    throw new Error('Unexpected external transport')
  })
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(NOW))
  vi.resetModules()
  store = await import('../../api/_lib/chips-snapshot-store.js')
  builder = await import('../../api/_lib/chips/build-record.js')
  endpoint = await import('../../api/chips-overview.js')
  cron = await import('../../api/cron/collect-chips.js')
  observation = await import('../../src/lib/chipsCoreObservation.js')
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  process.env = { ...env }
  await rm(root, { recursive: true, force: true })
})

async function row({
  instToday = true,
  marginToday = true,
  big = true,
  provider = 'twse',
  date = DAY,
  time = NOW,
} = {}) {
  vi.setSystemTime(new Date(time))
  const source = (metric, today) => {
    const dates = DAYS.filter((d) => today || d !== DAY)
    const rows = dates.map((d, i) =>
      metric === 'institutional'
        ? { code: '2330', date: d, foreignNet: (i + 1) * 100000, investmentNet: 0, dealerNet: 0 }
        : { code: '2330', date: d, marginBalance: 100 + i }
    )
    const coreObservations = rows.map((raw) => ({
      ...observation.captureChipsRawObservation(provider, raw.date, `${provider}:${metric}`),
      stockCode: '2330',
      value: JSON.stringify(raw),
    }))
    return {
      data: rows,
      rows,
      isPartial: false,
      errors: [],
      coreObservations,
      provenance: { source: provider, freshness: 'live' },
    }
  }
  transport.inst = source('institutional', instToday)
  transport.margin = source('margin', marginToday)
  transport.tdcc = big
    ? ['2026-05-29', '2026-06-05', PREV].map((d, i) => ({ date: d, largeHolderPct: 60 + i }))
    : []
  return builder.buildHoldingChipRecord('2330', {
    date,
    startDate: '2026-06-06',
    endDate: date,
    includePriceSanity: true,
  })
}
const snapshot = (r) => ({ date: DAY, generatedAt: NOW, holdings: { 2330: r } })
const state = (r, d = DAY) => chipsRowDayCompleteness(r, d).state
const clone = (r) => structuredClone(r)
function stamps(r, metric, date = DAY) {
  return r.coreBuild.observations[metric].find((e) => e.usedDate === date).evidence[0]
}
async function write(writer, r) {
  if (writer === 'endpoint') await endpoint.__internal.mergeFreshIntoSnapshot(DAY, NOW, [r])
  else await store.writeChipsCoreSnapshotCas(DAY, snapshot(r))
}
function counts(saved, writer) {
  return writer === 'endpoint' ? saved.meta.lastEndpointWinnerCounts : saved.meta.coreWinnerCounts
}

it('DC v1 accepts official listed/OTC, finite zeros and missing TDCC; ignores clocks/markers/key presence', async () => {
  expect(CHIPS_DAY_COMPLETE_POLICY_VERSION).toBe(1)
  for (const provider of ['twse', 'tpex']) {
    const r = await row({ provider, big: false })
    expect(state(r)).toBe('complete')
    r.inst = 0
    r.margin = 0
    expect(state(r)).toBe('complete')
    vi.setSystemTime(new Date('2026-06-15T08:00:00Z'))
    r.generatedAt = '2099-01-01'
    r.date = '2099-01-01'
    r.published = false
    expect(state(r)).toBe('complete')
  }
})
it('uses existing calendar: weekend and known weekday holiday reject; unknown-year weekday is not calendar proof', async () => {
  const r = await row()
  for (const d of ['garbage', '2026-02-30', '2026-06-13', '2026-06-19'])
    expect(state(r, d)).toBe('invalid')
  // v1 expressly uses isTradingDay; that helper does not verify unknown-year coverage.
  const future = clone(r)
  future.coreBuild.domain = {
    ...future.coreBuild.domain,
    snapshotDay: '2030-06-17',
    requestedEndDate: '2030-06-17',
  }
  expect(state(future, '2030-06-17')).toBe('metric-behind')
})
it('old-dated rows remain metric-behind despite today container, completion time and C classification', async () => {
  const r = await row({ instToday: false, marginToday: false })
  expect(classifyChipsCore(r)).toBe('C')
  expect(r.asOf).toEqual({ inst: PREV, margin: PREV, big: PREV })
  expect(state(r)).toBe('metric-behind')
  await store.writeChipsSnapshot(DAY, snapshot(r))
  expect(state((await store.readChipsSnapshot(DAY)).holdings['2330'])).toBe('metric-behind')
})

const rejects = [
  [
    'unknown market prototype name',
    (r) => {
      r.coreBuild.market = '__proto__'
    },
    'unknown',
  ],
  [
    'missing domain',
    (r) => {
      delete r.coreBuild.domain
    },
    'unknown',
  ],
  [
    'wrong key',
    (r) => {
      r.coreBuild.domain.snapshotDay = PREV
    },
    'invalid',
  ],
  [
    'F',
    (r) => {
      r.inst = null
    },
    'unusable',
  ],
  [
    'asOf absent',
    (r) => {
      r.asOf.inst = null
    },
    'unknown',
  ],
  [
    'empty inst window',
    (r) => {
      r.asOfWindow.inst = []
    },
    'invalid',
  ],
  [
    'duplicate inst',
    (r) => {
      r.asOfWindow.inst.push(DAY)
    },
    'invalid',
  ],
  [
    'invalid window date',
    (r) => {
      r.asOfWindow.inst[1] = '2026-02-30'
    },
    'invalid',
  ],
  [
    'margin short',
    (r) => {
      r.asOfWindow.margin.pop()
    },
    'invalid',
  ],
  [
    'margin ascending',
    (r) => {
      r.asOfWindow.margin.reverse()
    },
    'invalid',
  ],
  [
    'asOf differs from max',
    (r) => {
      r.asOf.inst = PREV
    },
    'invalid',
  ],
  [
    'future asOf',
    (r) => {
      r.asOfWindow.inst[0] = '2026-06-16'
      r.asOf.inst = '2026-06-16'
    },
    'invalid',
  ],
  [
    'window before domain',
    (r) => {
      r.asOfWindow.inst[1] = '2026-06-05'
    },
    'invalid',
  ],
  [
    'market absent',
    (r) => {
      r.coreBuild.market = null
    },
    'unknown',
  ],
  [
    'source absent',
    (r) => {
      delete r.sources.margin.source
    },
    'unknown',
  ],
  [
    'non-C',
    (r) => {
      r.status = 'demo'
    },
    'source-incomplete',
  ],
  [
    'lineage absent',
    (r) => {
      delete r.coreBuild.observations
    },
    'unknown',
  ],
  [
    'lineage mismatched',
    (r) => {
      stamps(r, 'margin').stockCode = '9999'
    },
    'unknown',
  ],
]
for (const metric of ['institutional', 'margin']) {
  for (const [label, mutate] of [
    [
      'status',
      (s) => {
        s.status = 'partial'
      },
    ],
    [
      'partial',
      (s) => {
        s.isPartial = true
      },
    ],
    [
      'errors',
      (s) => {
        s.errors = [{ reason: 'timeout' }]
      },
    ],
    [
      'errors missing',
      (s) => {
        delete s.errors
      },
    ],
    [
      'cached',
      (s) => {
        s.freshness = 'cached'
      },
    ],
    [
      'wrong provider',
      (s) => {
        s.source = 'finmind'
      },
    ],
    [
      'range failed',
      (s) => {
        s.rangeCoverage = { failed: [PREV], notAttempted: [] }
      },
    ],
    [
      'range notAttempted',
      (s) => {
        s.rangeCoverage = { failed: [], notAttempted: [PREV] }
      },
    ],
    [
      'range cap',
      (s) => {
        s.rangeCoverage = { failed: [], notAttempted: [], notAttemptedByCap: true }
      },
    ],
    [
      'range unknown',
      (s) => {
        s.rangeCoverage = {}
      },
    ],
  ])
    rejects.push([`${metric} ${label}`, (r) => mutate(r.sources[metric]), 'source-incomplete'])
}
it.each(rejects)('DC rejects %s', async (_label, mutate, expected) => {
  const r = await row()
  mutate(r)
  expect(state(r)).toBe(expected)
})
it('accepts explicit empty coverage; DC never promotes FinMind fallback', async () => {
  const r = await row()
  r.sources.institutional.rangeCoverage = { failed: [], notAttempted: [] }
  expect(state(r)).toBe('complete')
  expect(state(await row({ provider: 'finmind' }))).toBe('unknown') // market unknown
})

// Independent frozen pre-extraction oracle for S2's existing window behavior.
function oldWindowMatches(a, b) {
  const dates = (v, n = null) =>
    Array.isArray(v) &&
    v.length > 0 &&
    (n === null || v.length === n) &&
    v.every(
      (d) =>
        typeof d === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(d) &&
        !Number.isNaN(Date.parse(d)) &&
        new Date(d).toISOString().slice(0, 10) === d
    ) &&
    new Set(v).size === v.length
  if (
    ![a, b].every(
      (r) =>
        dates(r.asOfWindow?.inst) &&
        dates(r.asOfWindow?.margin, 2) &&
        r.asOfWindow.margin[0] > r.asOfWindow.margin[1] &&
        r.asOf?.inst === [...r.asOfWindow.inst].sort().at(-1) &&
        r.asOf?.margin === [...r.asOfWindow.margin].sort().at(-1)
    )
  )
    return false
  return (
    JSON.stringify([...a.asOfWindow.inst].sort()) ===
      JSON.stringify([...b.asOfWindow.inst].sort()) &&
    JSON.stringify(a.asOfWindow.margin) === JSON.stringify(b.asOfWindow.margin) &&
    a.asOf.inst === b.asOf.inst &&
    a.asOf.margin === b.asOf.margin
  )
}
it('extracted window helper preserves S2 pair behavior, including out-of-domain windows', async () => {
  const base = await row()
  const variants = [
    base,
    ...rejects.map(([, mutate]) => {
      const r = clone(base)
      mutate(r)
      return r
    }),
  ]
  const out = clone(base)
  out.asOfWindow.inst[1] = '2026-06-05'
  variants.push(out)
  for (const a of variants)
    for (const b of variants) {
      const extracted =
        chipsCoreWindowConsistent(a) &&
        chipsCoreWindowConsistent(b) &&
        JSON.stringify([...a.asOfWindow.inst].sort()) ===
          JSON.stringify([...b.asOfWindow.inst].sort()) &&
        JSON.stringify(a.asOfWindow.margin) === JSON.stringify(b.asOfWindow.margin) &&
        a.asOf.inst === b.asOf.inst &&
        a.asOf.margin === b.asOf.margin
      expect(extracted).toBe(oldWindowMatches(a, b))
    }
})

for (const writer of ['endpoint', 'cron'])
  describe(`${writer} durable whole-row DC winner`, () => {
    it('repairs today partial row; old DC beats non-DC even with more finite TDCC', async () => {
      const old = await row({ instToday: false, marginToday: false, big: false })
      const dc = await row({ big: false, time: LATER })
      const larger = await row({ instToday: false, marginToday: false })
      await write(writer, old)
      await write(writer, dc)
      let saved = await store.readChipsSnapshot(DAY)
      expect(saved.holdings['2330']).toEqual(dc)
      expect(counts(saved, writer)['day-complete-repair']).toBe(1)
      await write(writer, larger)
      saved = await store.readChipsSnapshot(DAY)
      expect(saved.holdings['2330']).toEqual(dc)
      expect(counts(saved, writer)['day-complete-keep']).toBe(1)
    })
    it('DC/DC and nonDC/nonDC retain original S1/S2 rules; no new admission gate', async () => {
      const old = await row({ instToday: false, marginToday: false })
      const same = clone(old)
      await write(writer, old)
      await write(writer, same)
      let saved = await store.readChipsSnapshot(DAY)
      expect(saved.holdings['2330']).toEqual(old)
      expect(counts(saved, writer)['observation-equal']).toBe(1)
      const dc = await row({ time: LATER })
      await write(writer, dc)
      await write(writer, dc)
      saved = await store.readChipsSnapshot(DAY)
      expect(saved.holdings['2330']).toEqual(dc)
      expect(counts(saved, writer)['observation-equal']).toBe(1)
      const other = clone(dc)
      other.coreBuild.domain.requestedStartDate = '2026-06-07'
      await write(writer, other)
      expect(counts(await store.readChipsSnapshot(DAY), writer)['domain-incomparable']).toBe(1)
    })
    for (const metric of ['institutional', 'margin'])
      for (const kind of ['unknown', 'incomparable', 'older', 'equal-conflict']) {
        it(`blocks ${metric} owning-day ${kind} through actual CAS`, async () => {
          const w = metric === 'institutional' ? 'inst' : 'margin'
          const old = await row({
            instToday: metric === 'institutional',
            marginToday: metric === 'margin',
          })
          const dc = await row({ time: kind === 'equal-conflict' ? NOW : LATER })
          if (kind === 'unknown') delete old.coreBuild.observations[metric]
          if (kind === 'incomparable') {
            const clock = 'jcv-runtime-utc-v1:11111111-1111-1111-1111-111111111111'
            old.coreBuild.clockAuthority = clock
            for (const entries of Object.values(old.coreBuild.observations))
              for (const e of entries) for (const c of e.evidence) c.clockAuthority = clock
          }
          if (kind === 'older') stamps(dc, metric).observedAt = '2026-06-15T07:59:00.000Z'
          if (kind === 'equal-conflict') stamps(dc, metric).value = 'different-owning-day-raw'
          expect(state(dc)).toBe('complete')
          await write(writer, old)
          await write(writer, dc)
          const saved = await store.readChipsSnapshot(DAY)
          expect(saved.holdings['2330']).toEqual(old)
          expect(counts(saved, writer)[`day-complete-repair-blocked:${w}-owning-day-${kind}`]).toBe(
            1
          )
        })
      }
    for (const kind of ['lost', 'date-unknown', 'incoming-date-unknown', 'date-regression'])
      it(`blocks finite big ${kind}`, async () => {
        const old = await row({ instToday: false, marginToday: false })
        const dc = await row({ time: LATER, big: kind !== 'lost' })
        if (kind === 'date-unknown') old.asOf.big = null
        if (kind === 'incoming-date-unknown') dc.asOf.big = 'unknown-date'
        if (kind === 'date-regression') dc.asOf.big = '2026-06-05'
        await write(writer, old)
        await write(writer, dc)
        const saved = await store.readChipsSnapshot(DAY)
        expect(saved.holdings['2330']).toEqual(old)
        expect(
          counts(saved, writer)[
            `day-complete-repair-blocked:big-${kind === 'incoming-date-unknown' ? 'date-unknown' : kind}`
          ]
        ).toBe(1)
      })
    for (const provider of ['finmind', 'tpex'])
      it(`owning-day ${provider} to twse remains incomparable under DC policy`, async () => {
        const old = await row({ provider, big: false, marginToday: provider === 'finmind' })
        const dc = await row({ big: false, time: LATER })
        expect(classifyChipsCore(old)).toBe('C')
        expect(state(old)).not.toBe('complete')
        expect(state(dc)).toBe('complete')
        await write(writer, old)
        await write(writer, dc)
        const saved = await store.readChipsSnapshot(DAY)
        expect(saved.holdings['2330']).toEqual(old)
        expect(
          counts(saved, writer)['day-complete-repair-blocked:inst-owning-day-incomparable']
        ).toBe(1)
      })
    it('repair ignores missing non-owning-day observations but still validates K', async () => {
      const old = await row({ marginToday: false })
      old.coreBuild.observations.institutional = old.coreBuild.observations.institutional.filter(
        (entry) => entry.usedDate === DAY
      )
      const dc = await row({ time: LATER })
      await write(writer, old)
      await write(writer, dc)
      const saved = await store.readChipsSnapshot(DAY)
      expect(saved.holdings['2330']).toEqual(dc)
      expect(counts(saved, writer)['day-complete-repair']).toBe(1)
    })
    it('retries CAS conflict against newly installed DC and keeps its lineage', async () => {
      const old = await row({ instToday: false, marginToday: false, big: false })
      const dc = await row({ big: false, time: LATER })
      await store.writeChipsSnapshot(DAY, snapshot(old))
      const real = store.chipsSnapshotStore.writeIfVersion.bind(store.chipsSnapshotStore)
      let attempts = 0
      vi.spyOn(store.chipsSnapshotStore, 'writeIfVersion').mockImplementation(async (...args) => {
        if (++attempts === 1) await store.writeChipsSnapshot(DAY, snapshot(dc))
        return real(...args)
      })
      await write(writer, old)
      expect(attempts).toBe(2)
      expect((await store.readChipsSnapshot(DAY)).holdings['2330']).toEqual(dc)
    })
  })

it('fake-clock real cron consumes builder output: unpublished attempt remains non-DC; published run repairs it', async () => {
  const run = () =>
    cron.collectChipsSnapshots({
      trackedStocks: [{ code: '2330', name: 'fixture' }],
      pauseMs: 0,
      pruneSnapshots: async () => ({ deleted: [] }),
      logger: quiet,
    })
  for (const time of ['2026-06-15T00:00:00Z', '2026-06-15T02:00:00Z', '2026-06-15T07:00:00Z']) {
    await row({ instToday: false, marginToday: false, time }) // prepare fake adapters
    await run()
    const saved = await store.readChipsSnapshot(DAY)
    expect(saved.date).toBe(DAY)
    expect(saved.holdings['2330'].asOf.inst).toBe(PREV)
    expect(state(saved.holdings['2330'])).toBe('metric-behind')
  }
  await row({ time: LATER })
  await run()
  const saved = await store.readChipsSnapshot(DAY)
  expect(state(saved.holdings['2330'])).toBe('complete')
  expect(saved.holdings['2330'].asOf).toEqual({ inst: DAY, margin: DAY, big: PREV })
  expect(saved.meta.coreWinnerCounts['day-complete-repair']).toBe(1)
  const result = selectChipsCoreWinner(saved.holdings['2330'], saved.holdings['2330'], {
    date: DAY,
    code: '2330',
  })
  expect(result.reason).toBe('observation-equal')
})
