// @ts-check
// PD-94 · HPI repair scan predecessor chain bound witnesses:
// - Predecessor chains of 65, 66, and 200 generations in both shadow and promote (canonical) modes
//   through the full `runSupervisor` → `runWorker` → `runPortfolio` path.
// - Bounded read count (≤ 64 predecessor plan reads even on a 200-generation chain).
// - Same-day rerun does not rewrite observations/head and exits 0.
// - Next-day recovery of the 2026-12-31 missed retire target + untouched retire/abandon ordering.
// - ≤ 64 predecessor chains behave identically to before (including depth 64).
// - Dangling lineage within 64 and predecessor cycles still fail closed with exit 1.
// - Terminal head readback (`chainContains`) still resolves `advanced` on > 64-generation chains.
// - Locked receipt schemas (journal, GCS run receipt, portfolio entry, repair) have exact keys.
import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'

import { runSupervisor } from '../../../../scripts/compute-holdings-price-index.mjs'
import { runWorker } from '../../../../api/_lib/hpi-runner/worker.js'
import { runPortfolio } from '../../../../api/_lib/hpi-runner/runner.js'
import { chainContains } from '../../../../api/_lib/hpi-runner/receipt.js'
import { composeEnvelope } from '../../../../api/_lib/hpi-runner/envelope.js'
import { reduceGeneration } from '../../../../api/_lib/hpi-runner/head.js'
import { getManifestVersionKey } from '../../../../api/_lib/corporate-action-manifests-store.js'
import { CALC_VERSION, POLICY_HASH, build } from '../../../../api/_lib/holdings-price-index-record.js'
import * as store from '../../../../api/_lib/holdings-price-index-store.js'
import { hashRecord } from '../../../../api/_lib/jcs.js'
import {
  ECONOMIC_DATES,
  createFakeGcs,
  goldenSources,
  resolvePolicyIdImpl,
  storeOptionsFor,
  useIsolatedStore,
} from './helpers/fake-store.js'

const PID = 'golden'
// Real trading dates around the 2026-12-31 shadow incident (2027-01-01 is closed, 2027-01-04 is next open).
const D0 = '2026-12-29'
const D1 = '2026-12-30'
const D2 = '2026-12-31'
const D3 = '2027-01-04'
const INCIDENT_DATES = [D0, D1, D2, D3]
const DEC30_CLOCK = '2026-12-30T14:00:00.000Z'
const DEC31_CLOCK = '2026-12-31T14:30:00.000Z'
const DEC31_RERUN_CLOCK = '2026-12-31T15:00:00.000Z'
const JAN04_CLOCK = '2027-01-04T14:30:00.000Z'
const JAN04_RERUN_CLOCK = '2027-01-04T15:00:00.000Z'
const noTimers = { setInterval: () => 0, clearInterval: () => {} }

/** Synthetic public-code (0050, 2330) sources cloned from the golden fixture and re-dated to Dec 2026 / Jan 2027. */
function decemberSources() {
  const base = goldenSources()
  const evidence = new Map()
  const close = new Map()
  for (let i = 0; i < INCIDENT_DATES.length; i += 1) {
    const srcDate = ECONOMIC_DATES[i]
    const date = INCIDENT_DATES[i]
    const ev = structuredClone(base.evidence.get(srcDate))
    ev.sourceKey = ev.sourceKey.replace(srcDate, date)
    ev.payload.economicDate = date
    ev.payload.sealedAt = `${date}T14:00:00.000Z`
    evidence.set(date, ev)

    const cl = structuredClone(base.close.get(srcDate))
    cl.sourceKey = cl.sourceKey.replace(srcDate, date)
    cl.payload.date = date
    cl.payload.asOf = `${date}T13:30:00.000Z`
    close.set(date, cl)
  }
  const deps = {
    ...base.deps,
    readEvidence: async (pid, date) => (pid === PID ? (evidence.get(date) ?? null) : null),
    readClose: async (date) => close.get(date) ?? null,
    certificateFor: async (input) => {
      const result = await base.deps.certificateFor(input)
      if (!result?.certificate) return result
      const cert = result.certificate
      const periodStart = '2026-12-01'
      const periodEnd = '2027-01-31'
      const sources = ['finmind', 'official'].map((source) => {
        const sourceKey = getManifestVersionKey(
          {
            market: cert.market,
            code: cert.code,
            periodStart,
            periodEnd,
            source,
          },
          1
        )
        return {
          sourceKey,
          sourceRecordHash: hashRecord(['synthetic-manifest', sourceKey]),
        }
      })
      return {
        certificate: {
          ...cert,
          periodStart,
          periodEnd,
          sources,
        },
        corporateActions: [],
      }
    },
  }
  return { deps, evidence, close }
}

/**
 * Seed a store-validated predecessor chain of `predecessorCount` ancestors behind the active head plan
 * (`plans[0]` = oldest root, `plans[predecessorCount]` = current head plan). Every object is written through
 * the real `holdings-price-index-store` writers so all schemas, hashes, and transitions match production.
 */
async function seedChain({
  gcs,
  sources,
  storeMode = 'shadow',
  predecessorCount,
  observedDates = [D0, D1],
  activePredecessorDepths = [],
  staleSiblingAtDepth = null,
  createdAt = DEC30_CLOCK,
}) {
  const opts = storeOptionsFor(gcs)
  const seedRunId = store.runIdFrom(observedDates[0], createdAt)
  await store.createPipeline(
    storeMode,
    PID,
    { pipelineStartDate: observedDates[0], createdAt, createdByRunId: seedRunId },
    opts
  )
  const leaseExpiresAt = new Date(Date.parse(createdAt) + store.LEASE_MS).toISOString()
  /** @type {any[]} */
  const plans = []
  /** @type {string[]} */
  const tokens = []
  const activeDepthSet = new Set(activePredecessorDepths)

  for (let i = 0; i <= predecessorCount; i += 1) {
    const revisionOf =
      i === 0
        ? null
        : {
            oldPlanHash: plans[i - 1].planHash,
            rootObservationDate: observedDates[0],
            scanDigest: hashRecord([['seed-generation', i]]),
            attempt: 1,
          }
    const plan = {
      planHash: '',
      portfolioId: PID,
      pipelineStartDate: observedDates[0],
      calcVersion: CALC_VERSION,
      policyHash: POLICY_HASH,
      revisionOf,
      supersedes: null,
      status: 'active',
      abandonReason: null,
      leaseOwner: seedRunId,
      leaseExpiresAt,
      createdAt,
      updatedAt: createdAt,
    }
    plan.planHash = store.planHashOf(plan)
    const created = await store.createPlan(storeMode, PID, plan, opts)
    plans.push(created.payload)
    tokens.push(String(created.versionToken))
    if (i > 0) {
      const prevDepth = predecessorCount - (i - 1)
      if (!activeDepthSet.has(prevDepth)) {
        const prev = plans[i - 1]
        const retired = {
          ...prev,
          status: 'done',
          updatedAt: createdAt,
        }
        await store.casPlan(storeMode, PID, prev, retired, tokens[i - 1], opts)
        plans[i - 1] = retired
      }
    }
  }

  let siblingPlanHash = null
  if (staleSiblingAtDepth !== null) {
    const parentIndex = predecessorCount - staleSiblingAtDepth
    const parent = plans[parentIndex]
    const siblingDigest = hashRecord([['stale-sibling', staleSiblingAtDepth]])
    const siblingPlan = {
      planHash: '',
      portfolioId: PID,
      pipelineStartDate: observedDates[0],
      calcVersion: CALC_VERSION,
      policyHash: POLICY_HASH,
      revisionOf: {
        oldPlanHash: parent.planHash,
        rootObservationDate: observedDates[0],
        scanDigest: siblingDigest,
        attempt: 1,
      },
      supersedes: null,
      status: 'active',
      abandonReason: null,
      leaseOwner: seedRunId,
      leaseExpiresAt,
      createdAt,
      updatedAt: createdAt,
    }
    siblingPlan.planHash = store.planHashOf(siblingPlan)
    await store.createPlan(storeMode, PID, siblingPlan, opts)
    await store.createStaleMarker(
      storeMode,
      PID,
      parent.planHash,
      {
        rootObservationDate: observedDates[0],
        oldPlanHash: parent.planHash,
        newPlanHash: siblingPlan.planHash,
        scanDigest: siblingDigest,
        attempt: 1,
        affectedDates: observedDates,
        createdAt,
      },
      opts
    )
    siblingPlanHash = siblingPlan.planHash
  }

  const headPlan = plans[predecessorCount]
  const records = []
  let prevRecord = null
  for (const d of observedDates) {
    const envelope = await composeEnvelope({
      pid: PID,
      observationDate: d,
      predecessorRecord: prevRecord,
      deps: sources.deps,
      signal: new AbortController().signal,
    })
    const record = build(envelope)
    await store.createObservation(storeMode, PID, headPlan.planHash, record, opts)
    records.push(record)
    prevRecord = record
  }
  const headPayload = reduceGeneration(headPlan, records, createdAt)
  await store.writeHead(storeMode, PID, headPayload, null, opts)
  return { plans, headPlan, headPayload, records, siblingPlanHash }
}

/** Run the real `runSupervisor` wired to the real in-process `runWorker` and `runPortfolio` with a fixed clock. */
async function supervise({
  gcs,
  sources,
  cliMode = 'shadow',
  targetDate = D2,
  nowIso = DEC31_CLOCK,
  customStore = store,
}) {
  const lines = []
  const logs = []
  const clone = (value) => JSON.parse(JSON.stringify(value))
  const nowMs = () => Date.parse(nowIso)
  const opts = storeOptionsFor(gcs)
  const fork = (_file, args) => {
    const child = new EventEmitter()
    const workerSide = new EventEmitter()
    // @ts-ignore test child shim
    child.connected = true
    // @ts-ignore test child shim
    child.stdout = null
    // @ts-ignore test child shim
    child.send = (message, callback) => {
      const copy = clone(message)
      setImmediate(() => workerSide.emit('message', copy))
      if (callback) queueMicrotask(() => callback(null))
      return true
    }
    // @ts-ignore test child shim
    child.kill = (signal) => {
      workerSide.emit(signal)
      return true
    }
    runWorker({
      argv: args,
      // @ts-ignore test signal emitter shim
      signals: workerSide,
      send: (frame) =>
        new Promise((resolve) => {
          const copy = clone(frame)
          setImmediate(() => {
            child.emit('message', copy)
            resolve(undefined)
          })
        }),
      deps: {
        acquireAuthorization: async () => true,
        enumerate: async () => [PID],
        resolvePolicyId: resolvePolicyIdImpl,
        store: customStore,
        storeOptions: opts,
        sources: sources.deps,
        readHead: (m, pid, o) => customStore.readHead(m, pid, o),
        createRunReceipt: (m, pid, receipt, o) => customStore.createRunReceipt(m, pid, receipt, o),
        runPortfolio: (input) =>
          runPortfolio({
            ...input,
            now: nowMs,
            timers: noTimers,
          }),
        notifyAlert: async () => ({ ok: true }),
      },
      now: () => new Date(nowIso),
      onLog: (line) => logs.push(line),
    }).then((code) => {
      // @ts-ignore test child shim
      child.connected = false
      child.emit('exit', code, null)
      child.emit('close', code, null)
    })
    return child
  }
  const exitCode = await runSupervisor({
    argv: ['--mode', cliMode, '--target-date', targetDate, '--portfolio', PID],
    now: nowMs,
    // @ts-ignore in-process worker fork seam
    fork,
    workerPath: '/in-process/worker.js',
    // @ts-ignore test signal emitter shim
    signals: new EventEmitter(),
    writeLine: async (line) => {
      lines.push(JSON.parse(line))
    },
    log: (line) => logs.push(line),
    resolvePolicyId: resolvePolicyIdImpl,
  })
  return { exitCode, lines, logs }
}

function storeWithPlanReadOverride(override) {
  return {
    ...store,
    async readPlan(mode, pid, planHash, options) {
      const injected = await override(mode, pid, planHash, options)
      if (injected !== undefined) return injected
      return store.readPlan(mode, pid, planHash, options)
    },
  }
}

describe('hpi-runner · repair scan predecessor chain bound (PD-94)', () => {
  useIsolatedStore()

  it.each([
    ['shadow', 'shadow', 65],
    ['promote', 'canonical', 65],
    ['shadow', 'shadow', 66],
    ['promote', 'canonical', 66],
    ['shadow', 'shadow', 200],
    ['promote', 'canonical', 200],
  ])(
    '%s (%s) with %i predecessors: runSupervisor exits 0, writes run receipt, retires previous generation, bounds reads ≤ 64, and same-day rerun does not rewrite',
    async (cliMode, storeMode, predecessorCount) => {
      const gcs = createFakeGcs()
      const sources = decemberSources()
      const { plans, headPlan } = await seedChain({
        gcs,
        sources,
        storeMode,
        predecessorCount,
        observedDates: [D0, D1],
      })

      // Trigger a revision on 2026-12-31 so the run creates a new generation, switches head,
      // and must retire `headPlan` (the exact 2026-12-31 failure path).
      sources.evidence.get(D1).payload.rows[0].qty = '2500'
      sources.evidence.get(D1).sourceRecordHash = hashRecord([
        'revised-evidence',
        cliMode,
        predecessorCount,
      ])

      const predecessorPlanKeys = new Set(
        plans.slice(0, predecessorCount).map((p) => store.planKey(storeMode, PID, p.planHash))
      )
      const olderThan64Keys = new Set(
        plans.slice(0, predecessorCount - 64).map((p) => store.planKey(storeMode, PID, p.planHash))
      )

      gcs.calls.length = 0
      const { exitCode, lines } = await supervise({
        gcs,
        sources,
        cliMode,
        targetDate: D2,
        nowIso: DEC31_CLOCK,
      })

      expect(exitCode).toBe(0)
      expect(lines).toHaveLength(1)
      const journal = lines[0]
      expect(journal).toMatchObject({
        mode: cliMode,
        targetDate: D2,
        stage: 'run',
        exitCode: 0,
        outcome: 'written',
      })
      const entry = journal.portfolios[0]
      expect(entry).toMatchObject({
        portfolioId: PID,
        outcome: 'written',
        outcomeClass: 0,
        stage: 'done',
        headReadback: 'verified',
        repair: {
          scan: 'complete',
          cleanupClass: 0,
        },
      })
      expect(entry.repair.actions).toEqual([
        expect.objectContaining({
          target: headPlan.planHash,
          kind: 'retire',
          status: 'done',
          reason: null,
        }),
      ])

      // Previous generation is marked done; new head is active at 2026-12-31.
      expect(gcs.read(store.planKey(storeMode, PID, headPlan.planHash))).toMatchObject({
        status: 'done',
      })
      const newHead = gcs.read(store.headKey(storeMode, PID))
      expect(newHead.planHash).not.toBe(headPlan.planHash)
      expect(newHead.latestObservationDate).toBe(D2)
      expect(newHead.stalePending).toBe(false)

      // GCS run receipt exists and preserves exact locked keys.
      const expectedRunId = store.runIdFrom(D2, DEC31_CLOCK)
      const runReceipt = gcs.read(store.runKey(storeMode, PID, expectedRunId))
      expect(runReceipt).not.toBeNull()
      expect(() => store.assertRunReceipt(runReceipt)).not.toThrow()
      expect(runReceipt.exitCode).toBe(0)
      expect(Object.keys(journal)).toEqual([
        'schema',
        'runId',
        'mode',
        'targetDate',
        'stage',
        'exitCode',
        'outcome',
        'blockers',
        'portfolios',
        'interrupted',
        'detail',
      ])
      expect(Object.keys(runReceipt)).toEqual([
        'schemaVersion',
        'runId',
        'mode',
        'targetDate',
        'startedAt',
        'finishedAt',
        'exitCode',
        'portfolios',
      ])
      expect(Object.keys(entry)).toEqual([
        'portfolioId',
        'outcome',
        'outcomeClass',
        'stage',
        'detail',
        'headObserved',
        'head',
        'headReadback',
        'basisHead',
        'repair',
        'dates',
      ])
      expect(Object.keys(entry.repair)).toEqual(['scan', 'actions', 'cleanupClass'])

      // Predecessor plan reads stay strictly capped at 64, and generations beyond 64 are never read.
      const predecessorReads = gcs.calls.filter(
        (c) => c.op === 'read' && predecessorPlanKeys.has(c.key)
      )
      const beyond64Reads = gcs.calls.filter((c) => c.op === 'read' && olderThan64Keys.has(c.key))
      expect(predecessorReads.length).toBe(64)
      expect(beyond64Reads.length).toBe(0)

      // Same-day rerun: exit 0, up_to_date, zero observation/head rewrites, still ≤ 64 predecessor reads.
      const headGenBeforeRerun = gcs.generation(store.headKey(storeMode, PID))
      const newHeadPlanKey = store.planKey(storeMode, PID, newHead.planHash)
      gcs.calls.length = 0
      const rerun = await supervise({
        gcs,
        sources,
        cliMode,
        targetDate: D2,
        nowIso: DEC31_RERUN_CLOCK,
      })
      expect(rerun.exitCode).toBe(0)
      expect(rerun.lines).toHaveLength(1)
      expect(rerun.lines[0]).toMatchObject({
        stage: 'run',
        outcome: 'up_to_date',
        exitCode: 0,
      })
      expect(rerun.lines[0].portfolios[0]).toMatchObject({
        outcome: 'up_to_date',
        outcomeClass: 0,
        dates: [],
        headReadback: 'verified',
        repair: { scan: 'complete', actions: [], cleanupClass: 0 },
      })
      expect(gcs.generation(store.headKey(storeMode, PID))).toBe(headGenBeforeRerun)
      expect(gcs.calls.filter((c) => c.op === 'write' && c.key.includes('/observations/'))).toEqual(
        []
      )
      expect(
        gcs.calls.filter((c) => c.op === 'write' && c.key.endsWith('/heads/current.json'))
      ).toEqual([])
      const rerunPredecessorReads = gcs.calls.filter(
        (c) => c.op === 'read' && c.key.endsWith('/plan.json') && c.key !== newHeadPlanKey
      )
      expect(rerunPredecessorReads.length).toBe(64)
    },
    60_000
  )

  it(
    'recovers the 2026-12-31 missed active predecessor on the next trading day and keeps retire/abandon ordering intact',
    async () => {
    const gcs = createFakeGcs()
    const sources = decemberSources()
    // Simulate post-2026-12-31 state: 66 predecessors behind head, depth 1 (12/31 missed retire)
    // and depth 6 still active, plus an active stale-marker sibling at depth 2.
    const { plans, siblingPlanHash } = await seedChain({
      gcs,
      sources,
      storeMode: 'shadow',
      predecessorCount: 66,
      observedDates: [D0, D1, D2],
      activePredecessorDepths: [1, 6],
      staleSiblingAtDepth: 2,
      createdAt: DEC31_CLOCK,
    })
    const missedDec31Plan = plans[65] // depth 1
    const olderActivePlan = plans[60] // depth 6
    expect(gcs.read(store.planKey('shadow', PID, missedDec31Plan.planHash)).status).toBe('active')
    expect(gcs.read(store.planKey('shadow', PID, olderActivePlan.planHash)).status).toBe('active')
    expect(gcs.read(store.planKey('shadow', PID, siblingPlanHash)).status).toBe('active')

    // Next trading day (2027-01-04): retires depth-1 missed generation first and abandons depth-2 sibling.
    const run1 = await supervise({
      gcs,
      sources,
      cliMode: 'shadow',
      targetDate: D3,
      nowIso: JAN04_CLOCK,
    })
    expect(run1.exitCode).toBe(0)
    expect(run1.lines[0].portfolios[0]).toMatchObject({
      outcome: 'written',
      outcomeClass: 0,
      repair: { scan: 'complete', cleanupClass: 0 },
    })
    expect(gcs.read(store.planKey('shadow', PID, missedDec31Plan.planHash)).status).toBe('done')
    expect(gcs.read(store.planKey('shadow', PID, olderActivePlan.planHash)).status).toBe('active')
    expect(gcs.read(store.planKey('shadow', PID, siblingPlanHash))).toMatchObject({
      status: 'abandoned',
      abandonReason: 'evidence_changed_mid_rebuild',
    })

    // Subsequent run on 2027-01-04 retires the remaining active ancestor at depth 6.
    const run2 = await supervise({
      gcs,
      sources,
      cliMode: 'shadow',
      targetDate: D3,
      nowIso: JAN04_RERUN_CLOCK,
    })
    expect(run2.exitCode).toBe(0)
    expect(run2.lines[0].portfolios[0]).toMatchObject({
      outcome: 'up_to_date',
      outcomeClass: 0,
      repair: { scan: 'complete', cleanupClass: 0 },
    })
    expect(gcs.read(store.planKey('shadow', PID, olderActivePlan.planHash)).status).toBe('done')
    },
    60_000
  )

  it.each([
    ['shadow', 'shadow', 3],
    ['shadow', 'shadow', 64],
    ['promote', 'canonical', 64],
  ])(
    '%s (%s) with %i predecessors (within 64): behaves identically to before and retires the farthest ancestor',
    async (cliMode, storeMode, count) => {
      const gcs = createFakeGcs()
      const sources = decemberSources()
      // Put the single active ancestor at the farthest depth (depth = count, i.e. plans[0]).
      const { plans } = await seedChain({
        gcs,
        sources,
        storeMode,
        predecessorCount: count,
        observedDates: [D0, D1],
        activePredecessorDepths: [count],
      })
      const oldest = plans[0]
      gcs.calls.length = 0
      const { exitCode, lines } = await supervise({
        gcs,
        sources,
        cliMode,
        targetDate: D2,
        nowIso: DEC31_CLOCK,
      })
      expect(exitCode).toBe(0)
      expect(lines[0].portfolios[0]).toMatchObject({
        outcome: 'written',
        outcomeClass: 0,
        repair: { scan: 'complete', cleanupClass: 0 },
      })
      expect(lines[0].portfolios[0].repair.actions).toEqual([
        expect.objectContaining({
          target: oldest.planHash,
          kind: 'retire',
          status: 'done',
          reason: null,
        }),
      ])
      expect(gcs.read(store.planKey(storeMode, PID, oldest.planHash)).status).toBe('done')
    }
  )

  it('chainContains boundary: returns true at distance 64 and false at distance 65', async () => {
    /** @type {any[]} */
    const nodes = []
    for (let i = 0; i <= 65; i += 1) {
      const planHash = hashRecord(['chain-contains-boundary', i])
      nodes.push({
        planHash,
        revisionOf: i === 0 ? null : { oldPlanHash: nodes[i - 1].planHash },
        supersedes: null,
      })
    }
    const byHash = new Map(nodes.map((node) => [node.planHash, node]))
    let reads = 0
    const read = async (h) => {
      reads += 1
      return byHash.get(h) ?? null
    }
    // nodes[65] → nodes[1] is exact distance 64 (within default bound 64).
    expect(await chainContains(nodes[65], nodes[1].planHash, read)).toBe(true)
    expect(reads).toBe(63)
    // nodes[65] → nodes[0] is distance 65 (beyond default bound 64).
    reads = 0
    expect(await chainContains(nodes[65], nodes[0].planHash, read)).toBe(false)
    expect(reads).toBe(64)
  })

  it.each([
    ['depth 5 in a 10-predecessor chain', 10, 5],
    ['depth 64 in a 70-predecessor chain', 70, 64],
  ])(
    'dangling predecessor within 64 (%s) still fails closed with repair.scan failed_bug and exit 1',
    async (_label, predecessorCount, missingDepth) => {
      const gcs = createFakeGcs()
      const sources = decemberSources()
      const { plans } = await seedChain({
        gcs,
        sources,
        storeMode: 'shadow',
        predecessorCount,
        observedDates: [D0, D1],
      })
      const missingPlan = plans[predecessorCount - missingDepth]
      gcs.objects.delete(store.planKey('shadow', PID, missingPlan.planHash))

      const { exitCode, lines } = await supervise({
        gcs,
        sources,
        cliMode: 'shadow',
        targetDate: D2,
        nowIso: DEC31_CLOCK,
      })
      expect(exitCode).toBe(1)
      expect(lines[0]).toMatchObject({ stage: 'run', exitCode: 1 })
      expect(lines[0].portfolios[0]).toMatchObject({
        outcomeClass: 1,
        repair: { scan: 'failed_bug', actions: [], cleanupClass: 1 },
      })
    }
  )

  it('predecessor cycle (back to head, among predecessors, or at depth 65) fails closed with exit 1 and stops immediately without looping', async () => {
    // Case A: H -> G_1 -> H (cycle back to head at depth 2, only 1 predecessor read).
    {
      const gcs = createFakeGcs()
      const sources = decemberSources()
      const { plans, headPlan } = await seedChain({
        gcs,
        sources,
        storeMode: 'shadow',
        predecessorCount: 3,
        observedDates: [D0, D1],
      })
      const g1 = plans[2]
      let g1Reads = 0
      const cyclicStore = storeWithPlanReadOverride(async (mode, pid, planHash, options) => {
        if (planHash !== g1.planHash) return undefined
        g1Reads += 1
        const real = await store.readPlan(mode, pid, planHash, options)
        return {
          ...real,
          payload: {
            ...real.payload,
            revisionOf: { ...real.payload.revisionOf, oldPlanHash: headPlan.planHash },
          },
        }
      })
      const { exitCode, lines } = await supervise({
        gcs,
        sources,
        cliMode: 'shadow',
        targetDate: D2,
        nowIso: DEC31_CLOCK,
        customStore: cyclicStore,
      })
      expect(exitCode).toBe(1)
      expect(g1Reads).toBe(1)
      expect(lines[0].portfolios[0]).toMatchObject({
        outcomeClass: 1,
        repair: { scan: 'failed_bug', actions: [], cleanupClass: 1 },
      })
    }

    // Case B: H -> G_1 -> G_2 -> G_1 (cycle among predecessors at depth 3, only 2 predecessor reads).
    {
      const gcs = createFakeGcs()
      const sources = decemberSources()
      const { plans, headPlan } = await seedChain({
        gcs,
        sources,
        storeMode: 'shadow',
        predecessorCount: 4,
        observedDates: [D0, D1],
      })
      const g1 = plans[3]
      const g2 = plans[2]
      let predReads = 0
      const cyclicStore = storeWithPlanReadOverride(async (mode, pid, planHash, options) => {
        if (planHash !== headPlan.planHash) predReads += 1
        if (planHash !== g2.planHash) return undefined
        const real = await store.readPlan(mode, pid, planHash, options)
        return {
          ...real,
          payload: {
            ...real.payload,
            revisionOf: { ...real.payload.revisionOf, oldPlanHash: g1.planHash },
          },
        }
      })
      const { exitCode, lines } = await supervise({
        gcs,
        sources,
        cliMode: 'shadow',
        targetDate: D2,
        nowIso: DEC31_CLOCK,
        customStore: cyclicStore,
      })
      expect(exitCode).toBe(1)
      expect(predReads).toBe(2)
      expect(lines[0].portfolios[0]).toMatchObject({
        outcomeClass: 1,
        repair: { scan: 'failed_bug', actions: [], cleanupClass: 1 },
      })
    }

    // Case C: H -> G_1 -> ... -> G_64 -> G_1 (cycle closing right at depth 65, caught with 64 reads).
    {
      const gcs = createFakeGcs()
      const sources = decemberSources()
      const { plans, headPlan } = await seedChain({
        gcs,
        sources,
        storeMode: 'shadow',
        predecessorCount: 66,
        observedDates: [D0, D1],
      })
      const g1 = plans[65] // depth 1
      const g64 = plans[2] // depth 64
      let predReads = 0
      const cyclicStore = storeWithPlanReadOverride(async (mode, pid, planHash, options) => {
        if (planHash !== headPlan.planHash) predReads += 1
        if (planHash !== g64.planHash) return undefined
        const real = await store.readPlan(mode, pid, planHash, options)
        return {
          ...real,
          payload: {
            ...real.payload,
            revisionOf: { ...real.payload.revisionOf, oldPlanHash: g1.planHash },
          },
        }
      })
      const { exitCode, lines } = await supervise({
        gcs,
        sources,
        cliMode: 'shadow',
        targetDate: D2,
        nowIso: DEC31_CLOCK,
        customStore: cyclicStore,
      })
      expect(exitCode).toBe(1)
      expect(predReads).toBe(64)
      expect(lines[0].portfolios[0]).toMatchObject({
        outcomeClass: 1,
        repair: { scan: 'failed_bug', actions: [], cleanupClass: 1 },
      })
    }
  })

  it('terminal head readback chainContains still verifies an advanced head on a >64-generation chain', async () => {
    const gcs = createFakeGcs()
    const sources = decemberSources()
    const { headPlan } = await seedChain({
      gcs,
      sources,
      storeMode: 'shadow',
      predecessorCount: 70,
      observedDates: [D0, D1],
    })
    const opts = storeOptionsFor(gcs)
    const headKey = store.headKey('shadow', PID)

    // Pre-create a legitimate successor generation G_71 whose predecessor is headPlan (distance = 1).
    const laterRunId = store.runIdFrom(D2, DEC31_RERUN_CLOCK)
    const laterPlan = {
      planHash: '',
      portfolioId: PID,
      pipelineStartDate: D0,
      calcVersion: CALC_VERSION,
      policyHash: POLICY_HASH,
      revisionOf: {
        oldPlanHash: headPlan.planHash,
        rootObservationDate: D0,
        scanDigest: hashRecord([['concurrent-advance', 71]]),
        attempt: 1,
      },
      supersedes: null,
      status: 'active',
      abandonReason: null,
      leaseOwner: laterRunId,
      leaseExpiresAt: new Date(Date.parse(DEC31_RERUN_CLOCK) + store.LEASE_MS).toISOString(),
      createdAt: DEC31_RERUN_CLOCK,
      updatedAt: DEC31_RERUN_CLOCK,
    }
    laterPlan.planHash = store.planHashOf(laterPlan)
    await store.createPlan('shadow', PID, laterPlan, opts)

    // Between our head write for D2 and our terminal readHead(), simulate a concurrent writer switching to G_71.
    let armed = false
    gcs.hooks.afterWrite = (key) => {
      if (key === headKey) armed = true
    }
    gcs.hooks.before = (op, key) => {
      if (op === 'read' && key === headKey && armed) {
        armed = false
        const current = gcs.read(headKey)
        gcs.put(headKey, {
          ...current,
          planHash: laterPlan.planHash,
          updatedAt: DEC31_RERUN_CLOCK,
        })
      }
    }

    const { exitCode, lines } = await supervise({
      gcs,
      sources,
      cliMode: 'shadow',
      targetDate: D2,
      nowIso: DEC31_CLOCK,
    })
    expect(exitCode).toBe(0)
    expect(lines[0].portfolios[0]).toMatchObject({
      outcome: 'written',
      outcomeClass: 0,
      headReadback: 'advanced',
      repair: { scan: 'complete', cleanupClass: 0 },
    })
    expect(lines[0].portfolios[0].head.planHash).toBe(laterPlan.planHash)
  })
})
