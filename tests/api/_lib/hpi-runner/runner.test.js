// @ts-check
// PR-HPI-3e · runner witnesses over the REAL store + REAL hybrid store + in-memory GCS (decision v28 §3.5 / §3.7).
// W5 catch-up branches · B17 bootstrap / create-only readback · W8 crash rows · W9 entry / row binding ·
// B19 ambiguous head CAS · W6 revision (a)–(h) + resume · W7 upgrade (switch first, retire after) · repair edge.
import { describe, expect, it } from 'vitest'
import { nextTradingDay, runPortfolio } from '../../../../api/_lib/hpi-runner/runner.js'
import { IoTimeoutError } from '../../../../api/_lib/hpi-runner/io.js'
import { CALC_VERSION, POLICY_HASH } from '../../../../api/_lib/holdings-price-index-record.js'
import * as store from '../../../../api/_lib/holdings-price-index-store.js'
import { hashRecord } from '../../../../api/_lib/jcs.js'
import { notifyAlert as deliverAlert } from '../../../../scripts/notify-alert.mjs'
import { buildPayloadFromHead } from '../../../../api/_lib/holdings-price-index-reader.js'
import { buildMarketCalendar, MARKET_CALENDAR_RECORDS } from '../../../../src/lib/twse-holidays.js'
import { isTradingDay } from '../../../../src/lib/market.js'
import {
  ECONOMIC_DATES,
  chain,
  createFakeGcs,
  goldenSources,
  storeOptionsFor,
  useIsolatedStore,
} from './helpers/fake-store.js'

const MODE = 'shadow'
const PID = 'golden'
const T0 = '2026-09-11T00:00:00.000Z'
const runIdAt = (targetDate, startedAt = T0) => store.runIdFrom(targetDate, startedAt)
const expectedRecord = (t) => chain.observations[t].expectedRecord
const keyHead = store.headKey(MODE, PID)

/** a fake clock: `advance(ms)` moves it; the runner reads it through `now` */
function clock(start = Date.parse(T0)) {
  let ms = start
  return {
    now: () => ms,
    advance: (delta) => {
      ms += delta
    },
    set: (iso) => {
      ms = Date.parse(iso)
    },
  }
}
const noTimers = { setInterval: () => 0, clearInterval: () => {} }

function harness({
  gcs = createFakeGcs(),
  sources = goldenSources(),
  targetDate,
  startedAt = T0,
  clk = clock(Date.parse(startedAt)),
  version,
  calendar,
  revisionScanDays,
  notifyAlert,
  timers = noTimers,
} = {}) {
  const runId = runIdAt(targetDate, startedAt)
  const progress = []
  const run = (over = {}) =>
    runPortfolio({
      mode: MODE,
      pid: PID,
      targetDate,
      runId,
      now: clk.now,
      storeOptions: storeOptionsFor(gcs),
      sources: sources.deps,
      version,
      calendar,
      revisionScanDays,
      notifyAlert,
      timers,
      onProgress: (f) => progress.push(f),
      ...over,
    })
  return { gcs, sources, runId, clk, progress, run }
}

/** the first run pins pipelineStartDate = its targetDate (§3.5 pipeline.json): every scenario bootstraps at day 0 first */
async function bootstrap(gcs, sources, upTo = 0, startedAt = '2026-09-10T00:00:00.000Z') {
  const first = await harness({ gcs, sources, targetDate: ECONOMIC_DATES[0], startedAt }).run()
  if (first.outcome !== 'written') throw new Error(`bootstrap: ${first.outcome} ${first.detail}`)
  if (upTo > 0) {
    const more = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[upTo],
      startedAt: '2026-09-10T01:00:00.000Z',
    }).run()
    if (more.outcome !== 'written') throw new Error(`bootstrap: ${more.outcome} ${more.detail}`)
  }
  return gcs.read(keyHead)
}

describe('hpi-runner/runner · bootstrap and catch-up (W5 / B17)', () => {
  useIsolatedStore()

  it('watchdog hook reports each bounded I/O settlement, including a failing read', async () => {
    const good = harness({ targetDate: ECONOMIC_DATES[0] })
    const settled = []
    await good.run({ onIoSettled: (frame) => settled.push(frame) })
    expect(settled.length).toBeGreaterThan(3)
    expect(
      settled.every((frame) => frame.portfolioId === PID && typeof frame.stage === 'string')
    ).toBe(true)
    const gcs = createFakeGcs()
    gcs.hooks.before = (op) => {
      if (op === 'read') throw Object.assign(new Error('ECONNRESET'), { code: 'ECONNRESET' })
    }
    const failed = []
    await harness({ gcs, targetDate: ECONOMIC_DATES[0] }).run({
      onIoSettled: (frame) => failed.push(frame),
    })
    expect(failed.some((frame) => frame.stage === 'head_read')).toBe(true)
  })

  it('watchdog progress follows completed reducer steps and observation rows', async () => {
    const h = harness({ targetDate: ECONOMIC_DATES[0] })
    await h.run()
    expect(h.progress.filter((frame) => frame.stage === 'head_read').length).toBeGreaterThanOrEqual(
      2
    )
    expect(h.progress.filter((frame) => frame.stage === 'catch_up').length).toBeGreaterThanOrEqual(
      3
    )
  })

  it('first run on an empty portfolio: pipeline.json, initial plan, seed observation, head create; entry exact', async () => {
    const h = harness({ targetDate: ECONOMIC_DATES[0] })
    const entry = await h.run()
    expect(entry).toMatchObject({
      portfolioId: PID,
      outcome: 'written',
      outcomeClass: 0,
      stage: 'done',
      detail: null,
      headObserved: true,
      headReadback: 'verified',
      repair: { scan: 'complete', actions: [], cleanupClass: 0 },
    })
    expect(entry.dates).toHaveLength(1)
    expect(entry.dates[0]).toMatchObject({
      observationDate: ECONOMIC_DATES[0],
      stage: 'written',
      kind: 'candidate',
      recordHash: expectedRecord(0).recordHash,
      detail: null,
    })
    // virtual basis: token null; the row's planHash is the initial plan
    expect(entry.basisHead).toEqual({ planHash: entry.dates[0].planHash, versionToken: null })
    expect(entry.dates[0].basis).toEqual(entry.basisHead)
    // stored head: exists, points at the seed record, token is the GCS generation
    const head = h.gcs.read(keyHead)
    expect(head).toMatchObject({
      planHash: entry.dates[0].planHash,
      latestObservationDate: ECONOMIC_DATES[0],
      latestRecordKind: 'candidate',
      latestRecordHash: expectedRecord(0).recordHash,
      seriesStartDate: ECONOMIC_DATES[0],
      previousSeriesCount: 0,
      stalePending: false,
    })
    expect(entry.head).toEqual({
      planHash: head.planHash,
      versionToken: String(h.gcs.generation(keyHead)),
      latestObservationDate: ECONOMIC_DATES[0],
      latestRecordHash: expectedRecord(0).recordHash,
    })
    const pipeline = h.gcs.read(store.pipelineKey(MODE, PID))
    expect(pipeline).toEqual({
      pipelineStartDate: ECONOMIC_DATES[0],
      createdAt: T0,
      createdByRunId: h.runId,
    })
    const plan = h.gcs.read(store.planKey(MODE, PID, head.planHash))
    expect(plan).toMatchObject({
      status: 'active',
      leaseOwner: h.runId,
      revisionOf: null,
      supersedes: null,
      pipelineStartDate: ECONOMIC_DATES[0],
      calcVersion: CALC_VERSION,
      policyHash: POLICY_HASH,
    })
    expect(h.gcs.read(store.observationKey(MODE, PID, head.planHash, ECONOMIC_DATES[0]))).toEqual(
      expectedRecord(0)
    )
    // the entry is the receipt grammar
    expect(() => store.assertPortfolioEntry(entry, { targetDate: ECONOMIC_DATES[0] })).not.toThrow()
  })

  it('catch-up over the golden chain: 30 days in three runs reproduce every pinned recordHash; up_to_date on a rerun; same_input_noop after a head rollback', async () => {
    const gcs = createFakeGcs()
    const sources = goldenSources()
    await bootstrap(gcs, sources)
    const r1 = await harness({ gcs, sources, targetDate: ECONOMIC_DATES[9] }).run()
    expect(r1.outcome).toBe('written')
    expect(r1.dates.map((r) => r.recordHash)).toEqual(
      chain.observations.slice(1, 10).map((o) => o.expectedRecordHash)
    )
    const r2 = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[19],
      startedAt: '2026-09-12T00:00:00.000Z',
    }).run()
    expect(r2.outcome).toBe('written')
    expect(r2.dates.map((r) => r.observationDate)).toEqual(ECONOMIC_DATES.slice(10, 20))
    expect(r2.dates.map((r) => r.recordHash)).toEqual(
      chain.observations.slice(10, 20).map((o) => o.expectedRecordHash)
    )
    // the rows' basis is the stored head at the start of the run (planHash + generation), not the virtual one
    expect(r2.basisHead.versionToken).toMatch(/^[1-9][0-9]*$/u)
    expect(r2.dates.every((r) => r.basis.planHash === r2.basisHead.planHash)).toBe(true)
    const r3 = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[29],
      startedAt: '2026-09-13T00:00:00.000Z',
    }).run()
    expect(r3.dates.map((r) => r.recordHash)).toEqual(
      chain.observations.slice(20, 30).map((o) => o.expectedRecordHash)
    )
    const head = gcs.read(keyHead)
    expect(head.latestObservationDate).toBe(ECONOMIC_DATES[29])
    // rerun on the same target: up_to_date, no rows, repair scan complete, head verified
    const r4 = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[29],
      startedAt: '2026-09-13T01:00:00.000Z',
    }).run()
    expect(r4).toMatchObject({
      outcome: 'up_to_date',
      stage: 'done',
      dates: [],
      headReadback: 'verified',
      outcomeClass: 0,
    })
    // a head rolled back one day (crash between observation and head CAS): the existing observation is re-pointed → resumed
    const plan = head.planHash
    const rolled = {
      ...head,
      latestObservationDate: ECONOMIC_DATES[28],
      latestRecordHash: expectedRecord(28).recordHash,
    }
    gcs.put(keyHead, rolled)
    const r5 = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[29],
      startedAt: '2026-09-13T02:00:00.000Z',
    }).run()
    expect(r5).toMatchObject({ outcome: 'resumed', stage: 'done', headReadback: 'verified' })
    expect(r5.dates).toHaveLength(1)
    expect(r5.dates[0]).toMatchObject({
      observationDate: ECONOMIC_DATES[29],
      stage: 'resumed',
      recordHash: expectedRecord(29).recordHash,
      planHash: plan,
    })
    expect(gcs.read(keyHead).latestObservationDate).toBe(ECONOMIC_DATES[29])
  })

  it('target_behind_head: a backdated run stops at head_read with no durable write and no lease action', async () => {
    const gcs = createFakeGcs()
    const sources = goldenSources()
    await bootstrap(gcs, sources, 2)
    const writes = gcs.calls.filter((c) => c.op === 'write').length
    const entry = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[1],
      startedAt: '2026-09-12T00:00:00.000Z',
    }).run()
    expect(entry).toMatchObject({
      outcome: 'target_behind_head',
      outcomeClass: 1,
      stage: 'head_read',
      headObserved: true,
      headReadback: 'not_attempted',
      repair: null,
      dates: [],
    })
    expect(gcs.calls.filter((c) => c.op === 'write').length).toBe(writes)
    expect(() => store.assertPortfolioEntry(entry, { targetDate: ECONOMIC_DATES[1] })).not.toThrow()
  })

  it('holdings_missing on a day is a rejected record (still written); a builder abort is a builder_abort row; a missing source is a storage_error row', async () => {
    const gcs = createFakeGcs()
    const sources = goldenSources()
    await bootstrap(gcs, sources)
    sources.evidence.delete(ECONOMIC_DATES[1])
    const entry = await harness({ gcs, sources, targetDate: ECONOMIC_DATES[2] }).run()
    expect(entry.outcome).toBe('written')
    expect(entry.dates.map((r) => [r.stage, r.kind])).toEqual([
      ['written', 'rejected'],
      ['written', 'candidate'],
    ])
    // day 2 seeds a new series after the rejection: previousSeriesCount counts series 1
    expect(gcs.read(keyHead)).toMatchObject({
      latestObservationDate: ECONOMIC_DATES[2],
      latestRecordKind: 'candidate',
      previousSeriesCount: 1,
      seriesStartDate: ECONOMIC_DATES[2],
    })
    // identity source unavailable: the revision scan recomposes the window first → storage_unavailable at revision_scan, no rows
    sources.deps.certifyIdentities = async () => ({
      status: 'unavailable',
      reason: 'source_unavailable',
      details: { why: '503' },
    })
    const e2 = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[3],
      startedAt: '2026-09-12T00:00:00.000Z',
    }).run()
    expect(e2).toMatchObject({
      outcome: 'storage_unavailable',
      outcomeClass: 2,
      stage: 'revision_scan',
      headReadback: 'not_attempted',
      dates: [],
    })
    expect(gcs.read(keyHead).latestObservationDate).toBe(ECONOMIC_DATES[2])
    // a transient evidence read failure on the NEW day only: storage_error row inside the loop, storage_unavailable at catch_up
    sources.deps.certifyIdentities = goldenSources().deps.certifyIdentities
    const readEvidence = sources.deps.readEvidence
    sources.deps.readEvidence = async (pid, date, options) => {
      if (date === ECONOMIC_DATES[3])
        throw Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' })
      return readEvidence(pid, date, options)
    }
    const e2b = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[3],
      startedAt: '2026-09-12T00:30:00.000Z',
    }).run()
    expect(e2b).toMatchObject({
      outcome: 'storage_unavailable',
      outcomeClass: 2,
      stage: 'catch_up',
      headReadback: 'not_attempted',
    })
    expect(e2b.dates.map((r) => [r.observationDate, r.stage])).toEqual([
      [ECONOMIC_DATES[3], 'storage_error'],
    ])
    sources.deps.readEvidence = readEvidence
    // an invalid envelope (qty 0 fails the input grammar) is a builder abort (class 1), nothing written
    sources.evidence.get(ECONOMIC_DATES[3]).payload.rows[1].qty = '0'
    const e3 = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[3],
      startedAt: '2026-09-12T01:00:00.000Z',
    }).run()
    expect(e3).toMatchObject({ outcome: 'builder_abort', outcomeClass: 1, stage: 'catch_up' })
    expect(e3.dates.map((r) => r.stage)).toEqual(['builder_abort'])
    expect(e3.dates[0].detail).toMatch(/qty/u)
    expect(
      gcs.read(store.observationKey(MODE, PID, gcs.read(keyHead).planHash, ECONOMIC_DATES[3]))
    ).toBeNull()
  })

  it('same_day_input_conflict: an existing observation with another inputHash gets a conflict object, the head stays, the loop stops, an alert fires', async () => {
    const gcs = createFakeGcs()
    const sources = goldenSources()
    const head = await bootstrap(gcs, sources, 1)
    // roll the head back to day 0, then change day 1's evidence: the stored day-1 observation now conflicts
    gcs.put(keyHead, {
      ...head,
      latestObservationDate: ECONOMIC_DATES[0],
      latestRecordHash: expectedRecord(0).recordHash,
    })
    sources.evidence.get(ECONOMIC_DATES[1]).payload.rows[0].qty = '2500'
    const alerts = []
    const entry = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[1],
      startedAt: '2026-09-12T00:00:00.000Z',
      notifyAlert: async (a) => {
        alerts.push(a)
      },
    }).run()
    expect(entry).toMatchObject({
      outcome: 'same_day_input_conflict',
      outcomeClass: 0,
      stage: 'catch_up',
      headReadback: 'not_attempted',
    })
    expect(entry.dates).toHaveLength(1)
    expect(entry.dates[0]).toMatchObject({
      observationDate: ECONOMIC_DATES[1],
      stage: 'same_day_input_conflict',
      kind: null,
      recordHash: null,
    })
    const newInputHash = entry.dates[0].detail
    expect(newInputHash).toMatch(/^[0-9a-f]{64}$/u)
    expect(
      gcs.read(store.conflictKey(MODE, PID, head.planHash, ECONOMIC_DATES[1], newInputHash))
    ).toMatchObject({ inputHash: newInputHash })
    expect(gcs.read(store.observationKey(MODE, PID, head.planHash, ECONOMIC_DATES[1]))).toEqual(
      expectedRecord(1)
    )
    expect(gcs.read(keyHead).latestObservationDate).toBe(ECONOMIC_DATES[0])
    expect(alerts).toHaveLength(1)
    expect(alerts[0].dedupeKey).toContain(newInputHash)
    expect(alerts[0].severity).toBe('P1')
    // the real notifier validates severity / title / dedupeKey before it looks for a token: without one it
    // skips; a payload it cannot accept (the old 'warning') throws instead
    await expect(deliverAlert(alerts[0], { env: {}, logger: { warn() {} } })).resolves.toEqual({
      skipped: true,
      reason: 'missing_github_token',
    })
  })

  it('B21: a third revision attempt on the same root raises the attempt alert, in a payload the real notifier accepts', async () => {
    const gcs = createFakeGcs()
    const sources = goldenSources()
    const G = (await bootstrap(gcs, sources, 3)).planHash
    sources.evidence.get(ECONOMIC_DATES[1]).payload.rows[1].qty = '1500'
    // every rebuild on a non-G generation fails at day 3, so each attempt stays pending
    const crashDay3 = (op, key) => {
      if (op === 'write' && key.includes(`/observations/${ECONOMIC_DATES[3]}`) && !key.includes(G))
        throw Object.assign(new Error('ECONNRESET'), { code: 'ECONNRESET' })
    }
    const alerts = []
    const run = (startedAt) =>
      harness({
        gcs,
        sources,
        targetDate: ECONOMIC_DATES[4],
        startedAt,
        notifyAlert: async (a) => {
          alerts.push(a)
        },
      }).run()
    gcs.hooks.before = crashDay3
    expect(await run('2026-09-12T00:00:00.000Z')).toMatchObject({ outcome: 'storage_unavailable' })
    sources.evidence.get(ECONOMIC_DATES[2]).payload.rows[0].qty = '2200' // attempt 1 conflicts → attempt 2
    expect(await run('2026-09-12T01:00:00.000Z')).toMatchObject({ outcome: 'storage_unavailable' })
    expect(alerts).toEqual([])
    gcs.hooks.before = null
    sources.evidence.get(ECONOMIC_DATES[2]).payload.rows[0].qty = '2300' // attempt 2 conflicts → attempt 3
    expect(await run('2026-09-12T02:00:00.000Z')).toMatchObject({
      outcome: 'written',
      stage: 'done',
    })
    const head = gcs.read(keyHead)
    expect(gcs.read(store.planKey(MODE, PID, head.planHash)).revisionOf).toMatchObject({
      oldPlanHash: G,
      attempt: 3,
    })
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toMatchObject({ severity: 'P2', title: `HPI ${PID}: revision attempt 3` })
    expect(alerts[0].dedupeKey).toMatch(/^hpi-revision-attempt:.*:3$/u)
    await expect(deliverAlert(alerts[0], { env: {}, logger: { warn() {} } })).resolves.toEqual({
      skipped: true,
      reason: 'missing_github_token',
    })
  })

  it("plan_busy: another live lease on the head plan; takeover after expiry + 30 s (fake clock); W4 the old owner's late write is refused", async () => {
    const gcs = createFakeGcs()
    const sources = goldenSources()
    const head = await bootstrap(gcs, sources)
    const planKey = store.planKey(MODE, PID, head.planHash)
    const plan = gcs.read(planKey)
    // someone else holds the lease until T0 + 240 s (updatedAt T0 + 10 s)
    const other = {
      ...plan,
      leaseOwner: runIdAt(ECONOMIC_DATES[1], '2026-09-11T00:00:10.000Z'),
      updatedAt: '2026-09-11T00:00:10.000Z',
      leaseExpiresAt: '2026-09-11T00:04:10.000Z',
    }
    gcs.put(planKey, other)
    const busy = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[1],
      startedAt: '2026-09-11T00:01:00.000Z',
    }).run()
    expect(busy).toMatchObject({
      outcome: 'plan_busy',
      outcomeClass: 2,
      stage: 'head_read',
      dates: [],
      repair: null,
      headObserved: true,
    })
    // at expiry + 29 s still busy; at + 30 s takeover
    const early = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[1],
      startedAt: '2026-09-11T00:04:39.000Z',
    }).run()
    expect(early.outcome).toBe('plan_busy')
    const taker = harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[1],
      startedAt: '2026-09-11T00:04:40.000Z',
    })
    const took = await taker.run()
    expect(took.outcome).toBe('written')
    expect(gcs.read(planKey)).toMatchObject({ leaseOwner: taker.runId, status: 'active' })
    // W4: the old owner comes back with its stale token and tries to renew → VERSION_CONFLICT
    await expect(
      store.casPlan(
        MODE,
        PID,
        other,
        {
          ...other,
          updatedAt: '2026-09-11T00:05:00.000Z',
          leaseExpiresAt: '2026-09-11T00:09:00.000Z',
        },
        '1',
        storeOptionsFor(gcs)
      )
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
  })

  it('storage_unavailable at head_read: headObserved false, no head cell; at pipeline (store not remote) prerequisite_missing', async () => {
    const gcs = createFakeGcs()
    gcs.hooks.before = (op) => {
      if (op === 'read') throw Object.assign(new Error('ECONNRESET'), { code: 'ECONNRESET' })
    }
    const entry = await harness({ gcs, targetDate: ECONOMIC_DATES[0] }).run()
    expect(entry).toMatchObject({
      outcome: 'storage_unavailable',
      outcomeClass: 2,
      stage: 'head_read',
      headObserved: false,
      head: null,
      basisHead: null,
      repair: null,
      dates: [],
      headReadback: 'not_attempted',
    })
    expect(() => store.assertPortfolioEntry(entry, { targetDate: ECONOMIC_DATES[0] })).not.toThrow()
    const notRemote = await harness({ gcs: createFakeGcs(), targetDate: ECONOMIC_DATES[0] }).run({
      storeOptions: {
        ...storeOptionsFor(createFakeGcs()),
        storagePolicyOverride: { primary: 'local', shadowRead: false, shadowWrite: false },
      },
    })
    expect(notRemote).toMatchObject({
      outcome: 'prerequisite_missing',
      outcomeClass: 2,
      stage: 'pipeline',
      headObserved: false,
      repair: null,
      dates: [],
    })
  })

  it('B19 ambiguous head CAS: the write lands but the caller sees a timeout → readback proves the commit → written; readback unchanged → storage_unavailable', async () => {
    const gcs = createFakeGcs()
    const sources = goldenSources()
    await bootstrap(gcs, sources)
    gcs.hooks.afterWrite = (key) => {
      if (key === keyHead) throw new IoTimeoutError('head CAS', 120000)
    }
    const entry = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[1],
      startedAt: '2026-09-12T00:00:00.000Z',
    }).run()
    expect(entry).toMatchObject({ outcome: 'written', stage: 'done', headReadback: 'verified' })
    expect(gcs.read(keyHead).latestObservationDate).toBe(ECONOMIC_DATES[1])
    // the write is refused silently by a broken transport: the readback is the exact pre-CAS head → unknown → storage_unavailable, storage_error row
    gcs.hooks.afterWrite = null
    gcs.hooks.before = (op, key) => {
      if (op === 'write' && key === keyHead) throw new IoTimeoutError('head CAS', 120000)
    }
    const e2 = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[2],
      startedAt: '2026-09-12T01:00:00.000Z',
    }).run()
    expect(e2).toMatchObject({ outcome: 'storage_unavailable', stage: 'catch_up' })
    expect(e2.dates.map((r) => r.stage)).toEqual(['storage_error'])
  })

  it('W9 terminal head read: a head advanced by someone else after our last write is `advanced`; a foreign non-dominating head is runner_bug/not_dominating', async () => {
    const gcs = createFakeGcs()
    const sources = goldenSources()
    await bootstrap(gcs, sources)
    // between our last head write and the terminal read, another writer extends the head by one day
    let armed = false
    gcs.hooks.before = (op, key) => {
      if (op === 'read' && key === keyHead && armed) {
        armed = false
        const head = gcs.read(keyHead)
        gcs.put(keyHead, {
          ...head,
          latestObservationDate: ECONOMIC_DATES[2],
          latestRecordHash: expectedRecord(2).recordHash,
        })
      }
    }
    gcs.hooks.afterWrite = (key) => {
      if (key === keyHead) armed = true
    }
    const entry = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[1],
      startedAt: '2026-09-12T00:00:00.000Z',
    }).run()
    expect(entry).toMatchObject({ outcome: 'written', headReadback: 'advanced' })
    expect(entry.head.latestObservationDate).toBe(ECONOMIC_DATES[2])
    // not dominating: the head we read back went backwards
    gcs.hooks.before = null
    gcs.hooks.afterWrite = null
    const head = gcs.read(keyHead)
    gcs.put(keyHead, {
      ...head,
      latestObservationDate: ECONOMIC_DATES[1],
      latestRecordHash: expectedRecord(1).recordHash,
    })
    let once = false
    gcs.hooks.afterWrite = (key) => {
      if (key === keyHead && !once) {
        once = true
        const h = gcs.read(keyHead)
        gcs.put(keyHead, {
          ...h,
          latestObservationDate: ECONOMIC_DATES[0],
          latestRecordHash: expectedRecord(0).recordHash,
        })
      }
    }
    const e2 = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[2],
      startedAt: '2026-09-12T01:00:00.000Z',
    }).run()
    expect(e2).toMatchObject({
      outcome: 'runner_bug',
      outcomeClass: 1,
      stage: 'done',
      headReadback: 'failed',
      detail: 'not_dominating',
    })
    expect(e2.head.latestObservationDate).toBe(ECONOMIC_DATES[0])
    expect(() => store.assertPortfolioEntry(e2, { targetDate: ECONOMIC_DATES[2] })).not.toThrow()
  })
})

describe('hpi-runner/runner · revision (W6), resume, upgrade (W7) and the repair edge', () => {
  useIsolatedStore()

  it('the canonical reader fails closed if a stored candidate links to an excluded closure date', async () => {
    const gcs = createFakeGcs()
    const head = await bootstrap(gcs, goldenSources(), 3)
    const omitted = ECONOMIC_DATES[2]
    const next = ECONOMIC_DATES[3]
    const key = (plan, date) => store.observationKey(MODE, PID, plan, date)
    expect(gcs.read(key(head.planHash, omitted)).kind).toBe('candidate')
    const { isMarketHoliday } = buildMarketCalendar({
      records: MARKET_CALENDAR_RECORDS,
      closures: ['TWSE', 'TPEx'].map((market) => ({ date: omitted, market, refs: ['fixture'] })),
    })
    const read = (calendar) =>
      buildPayloadFromHead({
        portfolioId: PID,
        head,
        calendar,
        readObservation: async (plan, date) => ({ payload: gcs.read(key(plan, date)) }),
        readBenchmark: async () => null,
        readVerdict: async () => null,
        now: new Date(T0),
        responseNow: new Date(T0),
        logger: console,
      })
    await expect(read(isTradingDay)).resolves.toMatchObject({
      status: 'ready',
      index: { previousDate: omitted },
    })
    await expect(read((date) => isTradingDay(date) && !isMarketHoliday(date))).rejects.toThrow(
      `series observation ${next} does not link to ${ECONOMIC_DATES[1]}`
    )
  })

  it.each([
    ['within window', 4, 30],
    ['head on closure', 2, 30],
    ['outside window', 9, 5],
  ])('emergency closure revision: %s', async (name, end, revisionScanDays) => {
    const gcs = createFakeGcs()
    const sources = goldenSources()
    const omitted = ECONOMIC_DATES[2]
    const previous = ECONOMIC_DATES[1]
    const next = ECONOMIC_DATES[3]
    sources.close.delete(omitted)
    const old = await bootstrap(gcs, sources, end)
    const oldRecord = gcs.read(store.observationKey(MODE, PID, old.planHash, omitted))
    expect(oldRecord).toMatchObject({
      kind: 'rejected',
      payload: { reason: 'price_snapshot_missing' },
    })
    const { isMarketHoliday } = buildMarketCalendar({
      records: MARKET_CALENDAR_RECORDS,
      closures: ['TWSE', 'TPEx'].map((market) => ({ date: omitted, market, refs: ['fixture'] })),
    })
    const calendar = (date) => isTradingDay(date) && !isMarketHoliday(date)
    const read = () =>
      buildPayloadFromHead({
        portfolioId: PID,
        head: gcs.read(keyHead),
        calendar,
        readObservation: async (plan, date) => ({
          payload: gcs.read(store.observationKey(MODE, PID, plan, date)),
        }),
        readBenchmark: async () => null,
        readVerdict: async () => null,
        now: new Date(T0),
        responseNow: new Date(T0),
        logger: console,
      })
    if (name === 'head on closure') {
      await expect(read()).resolves.toMatchObject({
        status: 'unavailable',
        reason: 'price_snapshot_missing',
      })
    }
    const targetDate = ECONOMIC_DATES[Math.max(end, 3)]
    const run = (startedAt) =>
      harness({ gcs, sources, targetDate, startedAt, calendar, revisionScanDays }).run()
    await run(T0)
    if (name === 'head on closure') {
      expect(gcs.read(keyHead)).toMatchObject({
        planHash: old.planHash,
        latestObservationDate: next,
      })
      await run('2026-09-12T00:00:00.000Z')
    }
    const head = gcs.read(keyHead)
    if (name === 'outside window') {
      expect(head.planHash).toBe(old.planHash)
      expect(gcs.read(store.observationKey(MODE, PID, head.planHash, omitted))).toEqual(oldRecord)
      expect(head.seriesStartDate).toBe(next)
    } else {
      expect(head.planHash).not.toBe(old.planHash)
      expect(head.seriesStartDate).toBe(ECONOMIC_DATES[0])
      expect(gcs.read(store.observationKey(MODE, PID, head.planHash, omitted))).toBeNull()
      expect(gcs.read(store.observationKey(MODE, PID, head.planHash, next))).toMatchObject({
        kind: 'candidate',
        payload: { linked: true, previousDate: previous },
      })
    }
    await expect(read()).resolves.toMatchObject({ status: 'ready' })
    expect(gcs.read(store.headKey('canonical', PID))).toBeNull()
  })

  it("revision scan detects changed evidence inside the window, marks the head stale, rebuilds G', switches the head first and retires G after", async () => {
    const gcs = createFakeGcs()
    const sources = goldenSources()
    const G = (await bootstrap(gcs, sources, 4)).planHash
    const oldRecords = ECONOMIC_DATES.slice(0, 5).map((d) =>
      gcs.read(store.observationKey(MODE, PID, G, d))
    )
    // evidence of day 2 changes (a resealed snapshot): 0050 qty 2000 → 3000
    sources.evidence.get(ECONOMIC_DATES[2]).payload.rows[0].qty = '3000'
    sources.evidence.get(ECONOMIC_DATES[2]).sourceRecordHash = 'ee'.repeat(32)
    const entry = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[5],
      startedAt: '2026-09-12T00:00:00.000Z',
    }).run()
    expect(entry).toMatchObject({ outcome: 'written', stage: 'done', headReadback: 'verified' })
    const head = gcs.read(keyHead)
    expect(head.planHash).not.toBe(G)
    expect(head.stalePending).toBe(false)
    expect(head.latestObservationDate).toBe(ECONOMIC_DATES[4]) // the revision ends at the old head date; catch-up to day 5 is the next run (B14)
    const planPrime = gcs.read(store.planKey(MODE, PID, head.planHash))
    expect(planPrime).toMatchObject({
      status: 'active',
      revisionOf: { oldPlanHash: G, rootObservationDate: ECONOMIC_DATES[2], attempt: 1 },
      supersedes: null,
      pipelineStartDate: ECONOMIC_DATES[0],
    })
    // rows: five rebuilt days on G' (days 0–1 same bytes as before → still `written` on the NEW generation), all success
    expect(
      entry.dates.map((r) => [r.observationDate, r.stage, r.planHash === head.planHash])
    ).toEqual(ECONOMIC_DATES.slice(0, 5).map((d) => [d, 'written', true]))
    expect(entry.dates[0].recordHash).toBe(oldRecords[0].recordHash)
    expect(entry.dates[2].recordHash).not.toBe(oldRecords[2].recordHash)
    // the stale marker binds G → G'
    const marker = gcs.read(
      store.staleKey(MODE, PID, G, ECONOMIC_DATES[2], planPrime.revisionOf.scanDigest, 1)
    )
    expect(marker).toMatchObject({
      oldPlanHash: G,
      newPlanHash: head.planHash,
      affectedDates: ECONOMIC_DATES.slice(2, 5),
    })
    // (h) G retired in the same run, after the switch
    expect(gcs.read(store.planKey(MODE, PID, G))).toMatchObject({ status: 'done' })
    expect(entry.repair.actions).toEqual([
      expect.objectContaining({ target: G, kind: 'retire', status: 'done', reason: null }),
    ])
    // B14: the next day catches up on G'
    const next = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[5],
      startedAt: '2026-09-13T00:00:00.000Z',
    }).run()
    expect(next).toMatchObject({ outcome: 'written', stage: 'done' })
    expect(next.dates.map((r) => r.observationDate)).toEqual([ECONOMIC_DATES[5]])
    expect(gcs.read(keyHead)).toMatchObject({
      planHash: head.planHash,
      latestObservationDate: ECONOMIC_DATES[5],
    })
  })

  it("resume after a crash between (c) mark_stale and (d): the marker exists, plan G' missing → created and rebuilt; head switched", async () => {
    const gcs = createFakeGcs()
    const sources = goldenSources()
    const G = (await bootstrap(gcs, sources, 3)).planHash
    sources.evidence.get(ECONOMIC_DATES[1]).payload.rows[1].qty = '1500'
    // crash right after the head is marked stale: fail the plan create
    gcs.hooks.before = (op, key) => {
      if (op === 'write' && key.includes('/plan.json') && !key.includes(G))
        throw Object.assign(new Error('ECONNRESET'), { code: 'ECONNRESET' })
    }
    const crashed = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[4],
      startedAt: '2026-09-12T00:00:00.000Z',
    }).run()
    expect(crashed).toMatchObject({ outcome: 'storage_unavailable', stage: 'revision', dates: [] })
    expect(gcs.read(keyHead)).toMatchObject({ planHash: G, stalePending: true })
    gcs.hooks.before = null
    const resumed = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[4],
      startedAt: '2026-09-12T01:00:00.000Z',
    }).run()
    expect(resumed).toMatchObject({ outcome: 'written', stage: 'done' })
    const head = gcs.read(keyHead)
    expect(head).toMatchObject({ stalePending: false, latestObservationDate: ECONOMIC_DATES[3] })
    expect(gcs.read(store.planKey(MODE, PID, head.planHash))).toMatchObject({
      revisionOf: { oldPlanHash: G },
    })
    expect(gcs.read(store.planKey(MODE, PID, G)).status).toBe('done')
  })

  it("evidence changed mid-rebuild (a′): attempt 1 crashed after day 2, day 2's evidence changes, the resume conflicts → rescan → attempt 2 continues; attempt 1 is abandoned by the next run's repair edge", async () => {
    const gcs = createFakeGcs()
    const sources = goldenSources()
    const G = (await bootstrap(gcs, sources, 3)).planHash
    sources.evidence.get(ECONOMIC_DATES[1]).payload.rows[1].qty = '1500'
    // attempt 1: rebuild writes days 0–2 on G', then the day-3 write fails (crash)
    const crash = harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[4],
      startedAt: '2026-09-12T00:00:00.000Z',
    })
    gcs.hooks.before = (op, key) => {
      if (op === 'write' && key.includes(`/observations/${ECONOMIC_DATES[3]}`) && !key.includes(G))
        throw Object.assign(new Error('ECONNRESET'), { code: 'ECONNRESET' })
    }
    const crashed = await crash.run()
    expect(crashed).toMatchObject({ outcome: 'storage_unavailable', stage: 'revision' })
    expect(crashed.dates.map((r) => r.stage)).toEqual([
      'written',
      'written',
      'written',
      'storage_error',
    ])
    gcs.hooks.before = null
    const marker1 = (await store.listStaleMarkers(MODE, PID, G, storeOptionsFor(gcs)))[0]
    const gPrime = gcs.read(
      store.staleKey(MODE, PID, G, marker1.rootObservationDate, marker1.scanDigest, marker1.attempt)
    ).newPlanHash
    expect(gcs.read(store.observationKey(MODE, PID, gPrime, ECONOMIC_DATES[2]))).not.toBeNull()
    // day 2's evidence changes while attempt 1 is pending; the resume hits `conflict` on day 2 → (a′) → attempt 2
    sources.evidence.get(ECONOMIC_DATES[2]).payload.rows[0].qty = '2200'
    const entry = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[4],
      startedAt: '2026-09-12T01:00:00.000Z',
    }).run()
    expect(entry).toMatchObject({ outcome: 'written', stage: 'done' })
    const head = gcs.read(keyHead)
    expect(head.planHash).not.toBe(gPrime)
    expect(head.stalePending).toBe(false)
    const plan2 = gcs.read(store.planKey(MODE, PID, head.planHash))
    expect(plan2.revisionOf).toMatchObject({ oldPlanHash: G, attempt: 2 })
    expect(plan2.revisionOf.scanDigest).not.toBe(marker1.scanDigest)
    // rows: attempt 2 rebuilt all four days on the new generation
    expect(
      entry.dates.filter((r) => r.planHash === head.planHash).map((r) => r.observationDate)
    ).toEqual(ECONOMIC_DATES.slice(0, 4))
    // attempt 1 stays active (deferred abandon), G retired in this run
    expect(gcs.read(store.planKey(MODE, PID, gPrime)).status).toBe('active')
    expect(gcs.read(store.planKey(MODE, PID, G)).status).toBe('done')
    // the next run's repair edge abandons attempt 1 with evidence_changed_mid_rebuild
    const next = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[4],
      startedAt: '2026-09-13T00:00:00.000Z',
    }).run()
    expect(next.outcome).toBe('written')
    expect(next.repair.actions).toEqual([
      expect.objectContaining({
        target: gPrime,
        kind: 'abandon',
        status: 'done',
        reason: 'evidence_changed_mid_rebuild',
      }),
    ])
    expect(gcs.read(store.planKey(MODE, PID, gPrime))).toMatchObject({
      status: 'abandoned',
      abandonReason: 'evidence_changed_mid_rebuild',
    })
    // convergence: a third run finds no debt
    const third = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[4],
      startedAt: '2026-09-14T00:00:00.000Z',
    }).run()
    expect(third).toMatchObject({
      outcome: 'up_to_date',
      repair: { scan: 'complete', actions: [], cleanupClass: 0 },
    })
  })

  it('W7 version upgrade: a new generation starts the day after the head, the first observation switches the head, the old generation is retired after; series count carried', async () => {
    const gcs = createFakeGcs()
    const sources = goldenSources()
    const G = (await bootstrap(gcs, sources, 2)).planHash
    const v2 = { calcVersion: 'hpi-v2', policyHash: 'cd'.repeat(32) }
    const writes = []
    gcs.hooks.afterWrite = (key) => {
      writes.push(key)
    }
    const entry = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[3],
      startedAt: '2026-09-12T00:00:00.000Z',
      version: v2,
    }).run()
    expect(entry).toMatchObject({ outcome: 'written', stage: 'done' })
    const head = gcs.read(keyHead)
    expect(head.planHash).not.toBe(G)
    const planV = gcs.read(store.planKey(MODE, PID, head.planHash))
    expect(planV).toMatchObject({
      calcVersion: 'hpi-v2',
      policyHash: 'cd'.repeat(32),
      supersedes: { oldPlanHash: G, previousSeriesCount: 1 },
      revisionOf: null,
      pipelineStartDate: ECONOMIC_DATES[3],
    })
    expect(head).toMatchObject({
      latestObservationDate: ECONOMIC_DATES[3],
      previousSeriesCount: 1,
      seriesStartDate: ECONOMIC_DATES[3],
      stalePending: false,
    })
    expect(entry.dates).toEqual([
      expect.objectContaining({
        observationDate: ECONOMIC_DATES[3],
        stage: 'written',
        planHash: head.planHash,
      }),
    ])
    // order: head switch write precedes the old plan's retire write
    const headWrite = writes.indexOf(keyHead)
    const retireWrite = writes.lastIndexOf(store.planKey(MODE, PID, G))
    expect(headWrite).toBeGreaterThan(-1)
    expect(retireWrite).toBeGreaterThan(headWrite)
    expect(gcs.read(store.planKey(MODE, PID, G)).status).toBe('done')
    expect(entry.repair.actions).toEqual([
      expect.objectContaining({ target: G, kind: 'retire', status: 'done' }),
    ])
  })

  it.each([
    ['calcVersion', { calcVersion: 'hpi-v2', policyHash: POLICY_HASH }],
    ['policyHash', { calcVersion: CALC_VERSION, policyHash: 'cd'.repeat(32) }],
    ['both', { calcVersion: 'hpi-v2', policyHash: 'cd'.repeat(32) }],
  ])('N7 #1396: %s upgrade then three trading days keep writing', async (_change, version) => {
    const gcs = createFakeGcs()
    const sources = goldenSources()
    await bootstrap(gcs, sources, 2)
    const upgraded = await harness({
      gcs,
      sources,
      version,
      targetDate: ECONOMIC_DATES[3],
    }).run()
    expect(upgraded).toMatchObject({ outcome: 'written', stage: 'done' })
    const G = gcs.read(keyHead).planHash
    expect(gcs.read(store.planKey(MODE, PID, G)).pipelineStartDate).toBe(ECONOMIC_DATES[3])
    const clk = clock()
    for (const d of ECONOMIC_DATES.slice(4, 7)) {
      clk.advance(3_600_000)
      const entry = await harness({
        gcs,
        sources,
        version,
        targetDate: d,
        startedAt: new Date(clk.now()).toISOString(),
      }).run()
      expect(entry).toMatchObject({ outcome: 'written', stage: 'done', detail: null })
      expect(entry.dates.map((r) => [r.observationDate, r.stage, r.planHash])).toEqual([
        [d, 'written', G],
      ])
      const record = gcs.read(store.observationKey(MODE, PID, G, d))
      expect(record).toMatchObject({ kind: 'candidate', payload: { observationDate: d } })
      expect(gcs.read(keyHead)).toMatchObject({
        planHash: G,
        latestObservationDate: d,
        latestRecordHash: record.recordHash,
      })
    }
    // No scan or catch-up may invent upgrade history before the plan's own start.
    for (const d of ECONOMIC_DATES.slice(0, 3))
      expect(gcs.read(store.observationKey(MODE, PID, G, d))).toBeNull()
  })

  it.each([29, 30, 31, 32])(
    'N8 #1396: default scan at %i upgrade observations keeps the predecessor inside the generation',
    async (generationDays) => {
      const gcs = createFakeGcs()
      const sources = goldenSources()
      const dates = [...ECONOMIC_DATES]
      // Extend the controlled golden inputs past 30 days; these are synthetic snapshots, not market data.
      while (dates.length < 36) {
        const last = dates[dates.length - 1]
        const d = nextTradingDay(last)
        const evidence = structuredClone(sources.evidence.get(last))
        evidence.sourceKey = evidence.sourceKey.replace(last, d)
        evidence.payload.economicDate = d
        evidence.payload.sealedAt = `${d}T14:00:00.000Z`
        sources.evidence.set(d, evidence)
        const close = structuredClone(sources.close.get(last))
        close.sourceKey = close.sourceKey.replace(last, d)
        close.payload.date = d
        close.payload.asOf = `${d}T13:30:00.000Z`
        sources.close.set(d, close)
        dates.push(d)
      }
      await bootstrap(gcs, sources, 2)
      const version = { calcVersion: 'hpi-v2', policyHash: 'cd'.repeat(32) }
      const headDate = dates[3 + generationDays - 1]
      const targetDate = dates[3 + generationDays]
      expect(await harness({ gcs, sources, version, targetDate: headDate }).run()).toMatchObject({
        outcome: 'written',
        stage: 'done',
      })
      const G = gcs.read(keyHead).planHash
      if (generationDays === 32) sources.evidence.get(dates[3]).payload.rows[0].qty = '3500' // before window AND predecessor
      const scanned = []
      let stage = ''
      gcs.hooks.before = (op, key) => {
        if (op === 'read' && stage === 'revision_scan' && key.includes('/observations/'))
          scanned.push(key)
      }
      const entry = await harness({
        gcs,
        sources,
        version,
        targetDate,
        startedAt: '2026-09-12T00:00:00.000Z',
      }).run({
        onProgress: (frame) => {
          stage = frame.stage
        },
      })
      expect(entry).toMatchObject({ outcome: 'written', stage: 'done', detail: null })
      // 29/30 days: null predecessor at generation start. 31: read day 1 as predecessor
      // and scan days 2..31. At 32, day 1 is outside both scan and predecessor.
      // Expected dates are fixture indices, independent of the scan helper.
      expect([...new Set(scanned)].sort()).toEqual(
        dates
          .slice(Math.max(3, 3 + generationDays - 31), 3 + generationDays)
          .map((d) => store.observationKey(MODE, PID, G, d))
      )
      expect(gcs.read(keyHead)).toMatchObject({ planHash: G, latestObservationDate: targetDate })
      if (generationDays === 31) {
        // Now the 30-day window starts on generation day 3; a missing day-2 predecessor
        // remains a real runner bug, rather than a silently shortened scan.
        const missing = dates[4]
        gcs.objects.delete(store.observationKey(MODE, PID, G, missing))
        const broken = await harness({
          gcs,
          sources,
          version,
          targetDate,
          startedAt: '2026-09-13T00:00:00.000Z',
        }).run()
        expect(broken).toMatchObject({
          outcome: 'runner_bug',
          stage: 'revision_scan',
          dates: [],
        })
        expect(broken.detail).toContain(`lacks observation ${missing}`)
      }
    }
  )

  it('N9 #1396: revision of an upgrade inherits its start and rebuilds beyond the scan window', async () => {
    const gcs = createFakeGcs()
    const sources = goldenSources()
    await bootstrap(gcs, sources, 2)
    const version = { calcVersion: 'hpi-v2', policyHash: 'cd'.repeat(32) }
    expect(
      await harness({ gcs, sources, version, targetDate: ECONOMIC_DATES[8] }).run()
    ).toMatchObject({ outcome: 'written' })
    const G = gcs.read(keyHead).planHash
    const before = ECONOMIC_DATES.slice(3, 9).map((d) =>
      gcs.read(store.observationKey(MODE, PID, G, d))
    )
    // Outside the detection window: no revision, even though whole-generation rebuilds
    // (once triggered by a date INSIDE the window) must include this date too.
    sources.evidence.get(ECONOMIC_DATES[3]).payload.rows[0].qty = '3500'
    const options = { gcs, sources, version, revisionScanDays: 3, targetDate: ECONOMIC_DATES[8] }
    expect(await harness(options).run()).toMatchObject({ outcome: 'up_to_date', dates: [] })
    expect(gcs.read(keyHead).planHash).toBe(G)
    sources.evidence.get(ECONOMIC_DATES[7]).payload.rows[0].qty = '3000'
    const entry = await harness(options).run()
    expect(entry).toMatchObject({ outcome: 'written', stage: 'done' })
    const Gprime = gcs.read(keyHead).planHash
    expect(Gprime).not.toBe(G)
    expect(gcs.read(store.planKey(MODE, PID, Gprime))).toMatchObject({
      pipelineStartDate: ECONOMIC_DATES[3],
      revisionOf: { oldPlanHash: G, rootObservationDate: ECONOMIC_DATES[7] },
      supersedes: null,
    })
    expect(entry.dates.map((r) => [r.observationDate, r.stage, r.planHash])).toEqual(
      ECONOMIC_DATES.slice(3, 9).map((d) => [d, 'written', Gprime])
    )
    expect(
      gcs.read(store.observationKey(MODE, PID, Gprime, ECONOMIC_DATES[3])).recordHash
    ).not.toBe(before[0].recordHash)
    expect(
      ECONOMIC_DATES.slice(3, 9).map((d) => gcs.read(store.observationKey(MODE, PID, G, d)))
    ).toEqual(before)
    const next = await harness({
      ...options,
      revisionScanDays: undefined,
      targetDate: ECONOMIC_DATES[9],
      startedAt: '2026-09-12T00:00:00.000Z',
    }).run()
    expect(next).toMatchObject({ outcome: 'written', stage: 'done' })
    expect(gcs.read(keyHead)).toMatchObject({
      planHash: Gprime,
      latestObservationDate: ECONOMIC_DATES[9],
    })
  })

  it('crash table: a plan written but no observation (G_v exists) → the next run reads it back and continues; a stale-basis head (terminal plan) restarts', async () => {
    const gcs = createFakeGcs()
    const sources = goldenSources()
    const G = (await bootstrap(gcs, sources, 1)).planHash
    const v2 = { calcVersion: 'hpi-v2', policyHash: 'cd'.repeat(32) }
    // crash after G_v is created (fail its first observation write)
    gcs.hooks.before = (op, key) => {
      if (op === 'write' && key.includes('/observations/') && !key.includes(G))
        throw Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' })
    }
    const crashed = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[2],
      startedAt: '2026-09-12T00:00:00.000Z',
      version: v2,
    }).run()
    expect(crashed).toMatchObject({ outcome: 'storage_unavailable', stage: 'version_check' })
    expect(gcs.read(keyHead).planHash).toBe(G)
    gcs.hooks.before = null
    const resumed = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[2],
      startedAt: '2026-09-12T00:10:00.000Z',
      version: v2,
    }).run()
    expect(resumed.outcome).toBe('written')
    expect(gcs.read(keyHead).planHash).not.toBe(G)
    // stale basis: retire the head plan by hand (I1 broken) → runner_bug; move the head elsewhere → restart works
    const head = gcs.read(keyHead)
    const planKey = store.planKey(MODE, PID, head.planHash)
    const plan = gcs.read(planKey)
    gcs.put(planKey, { ...plan, status: 'done', updatedAt: '2026-09-12T00:20:00.000Z' })
    const broken = await harness({
      gcs,
      sources,
      targetDate: ECONOMIC_DATES[2],
      startedAt: '2026-09-12T00:30:00.000Z',
      version: v2,
    }).run()
    expect(broken).toMatchObject({ outcome: 'runner_bug', outcomeClass: 1, stage: 'head_read' })
    expect(broken.detail).toMatch(/I1/u)
  })
})
