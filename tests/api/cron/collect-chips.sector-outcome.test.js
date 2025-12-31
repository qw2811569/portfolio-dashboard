// @vitest-environment node
// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import { performance } from 'node:perf_hooks'
import path from 'node:path'
import { handleCollectChips } from '../../../api/cron/collect-chips.js'
import {
  chipsSnapshotStore,
  writeChipsSnapshot,
  readChipsSnapshot,
  patchChipsSnapshot,
  writeChipsCoreSnapshotCas,
  writeChipsSnapshotCas,
  CHIPS_CORE_WRITE_MAX_ATTEMPTS,
} from '../../../api/_lib/chips-snapshot-store.js'
import { buildSectorFlow } from '../../../api/_lib/chips/sector-flow-builder.js'
import { buildSectorFlowAttempt } from '../../../api/_lib/chips/sector-flow-attempt.js'

const DAY = '2026-10-08'
const NOW = '2026-10-08T08:00:00.000Z'
// Legacy unknown domain is compatible in an empty slot; boolean rows are not core records.
const CORE_ROW = { code: '2330', inst: 1, margin: 1, big: 1, status: 'ok' }
const FLOW = {
  version: 1,
  asOf: NOW,
  rows: [{ sectorCode: '24', sector: 'fixture-sector', amt: 12 }],
  provenance: {
    sources: {
      catalog: 'twse:t187ap03_L',
      close: 'finmind:TaiwanStockPrice',
      institutional: 'twse:T86',
    },
    coverage: { mode: 'full' },
    contributingDates: { actual: [DAY], dropped: [] },
  },
}
const STORE_OPTIONS = {
  storagePolicyOverride: { primary: 'local', shadowRead: false, shadowWrite: false },
}
let root
let success
let failure
let options

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'chips-sector-outcome-'))
  vi.stubEnv('CHIPS_SNAPSHOT_DATA_DIR', root)
  vi.stubEnv('STORAGE_PRIMARY_CHIPS_SNAPSHOT', 'local')
  vi.stubEnv('STORAGE_SHADOW_READ_CHIPS_SNAPSHOT', 'false')
  vi.stubEnv('STORAGE_SHADOW_WRITE_CHIPS_SNAPSHOT', 'false')
  vi.stubEnv('BLOB_READ_WRITE_TOKEN', '')
  vi.stubEnv('GCS_BUCKET_PRIVATE', '')
  vi.stubEnv('CRON_SECRET', 'sector-witness-secret')
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('Unexpected external I/O')
    })
  )
  success = vi.fn(async () => {})
  failure = vi.fn(async () => {})
  options = {
    date: DAY,
    now: NOW,
    pauseMs: 0,
    withCronLock: async (_name, _opts, fn) => fn(),
    logger: { info() {}, warn() {}, error() {} },
    loadTrackedStocks: async () => ({
      trackedStocks: [{ code: '2330', name: 'fixture-stock' }],
      records: [],
    }),
    buildRecord: async (code) => ({ code, inst: 1, margin: 1, big: 1, status: 'ok' }),
    pruneSnapshots: async () => ({ deleted: [] }),
    buildSectorFlow: async () => structuredClone(FLOW),
    markCronSuccessImpl: success,
    markCronFailureImpl: failure,
  }
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await rm(root, { recursive: true, force: true })
})

async function run(overrides = {}) {
  let status
  let body
  const res = {
    setHeader() {},
    status(code) {
      status = code
      return this
    },
    json(value) {
      body = value
    },
    end() {},
  }
  await handleCollectChips(
    { method: 'POST', headers: { authorization: 'Bearer sector-witness-secret' } },
    res,
    { ...options, ...overrides }
  )
  return { status, body }
}

async function reload(date = DAY) {
  // External persisted bytes AND real store readback, not a captured patch object.
  const disk = JSON.parse(await readFile(path.join(root, `${date}.json`), 'utf8'))
  const stored = await readChipsSnapshot(date, STORE_OPTIONS)
  expect(stored).toEqual(disk)
  return disk
}

async function seedPair(label = 'A', date = DAY) {
  const attempt = buildSectorFlowAttempt({
    attemptId: label,
    requestedTradingDay: date,
    attemptedAt: NOW,
    completedAt: NOW,
    sectorFlow: FLOW,
  })
  const sectorFlow = {
    ...structuredClone(FLOW),
    rows: [{ sectorCode: label, amt: 12 }],
    provenance: { ...FLOW.provenance, buildResult: attempt },
  }
  const pair = { sectorFlow, sectorFlowSource: attempt }
  await writeChipsSnapshot(date, { date, holdings: {}, ...pair }, STORE_OPTIONS)
  return pair
}

describe('#1296 real store core pair CAS', () => {
  it('core replacement preserves legacy/null pair only, generic replacement still replaces', async () => {
    await writeChipsSnapshot(
      DAY,
      {
        date: DAY,
        holdings: {},
        sectorFlow: null,
        sectorFlowSource: { legacy: true },
        focusSeriesByPortfolio: { old: true },
      },
      STORE_OPTIONS
    )
    await writeChipsCoreSnapshotCas(
      DAY,
      { date: DAY, holdings: { 2330: CORE_ROW }, meta: { core: true } },
      STORE_OPTIONS
    )
    expect(await reload()).toEqual({
      date: DAY,
      holdings: { 2330: CORE_ROW },
      meta: { core: true, coreWinnerCounts: { 'legacy-insert': 1 } },
      sectorFlow: null,
      sectorFlowSource: { legacy: true },
    })
    await writeChipsSnapshotCas(DAY, { date: DAY, holdings: {} }, STORE_OPTIONS)
    expect(await reload()).toEqual({ date: DAY, holdings: {} })
  })

  it('core reads A → barrier commits B → conflict retry MUST retain B', async () => {
    await seedPair()
    const original = chipsSnapshotStore.writeIfVersion.bind(chipsSnapshotStore)
    let release
    const reached = new Promise((resolve) => {
      release = resolve
    })
    let resume
    const barrier = new Promise((resolve) => {
      resume = resolve
    })
    let intercepted = false
    const writes = vi
      .spyOn(chipsSnapshotStore, 'writeIfVersion')
      .mockImplementation(async (...args) => {
        if (!intercepted && args[1].meta?.core) {
          intercepted = true
          release()
          await barrier
        }
        return original(...args)
      })
    const writing = writeChipsCoreSnapshotCas(
      DAY,
      { date: DAY, holdings: { 2330: CORE_ROW }, meta: { core: true } },
      STORE_OPTIONS
    )
    await reached
    const b = {
      ...FLOW,
      rows: [{ sectorCode: 'B', amt: 21 }],
      provenance: { ...FLOW.provenance, buildResult: { attemptId: 'B' } },
    }
    await patchChipsSnapshot(
      DAY,
      { sectorFlow: b, sectorFlowSource: { attemptId: 'B' } },
      STORE_OPTIONS
    )
    resume()
    await writing
    expect(writes.mock.calls.filter((call) => call[1].meta?.core)).toHaveLength(2)
    expect(await reload()).toMatchObject({
      sectorFlow: b,
      sectorFlowSource: { attemptId: 'B' },
      holdings: { 2330: CORE_ROW },
    })
  })

  it('four real conflicts are bounded and core failure is visible, current pair survives', async () => {
    await seedPair()
    const original = chipsSnapshotStore.writeIfVersion.bind(chipsSnapshotStore)
    let conflicts = 0
    vi.spyOn(chipsSnapshotStore, 'writeIfVersion').mockImplementation(async (...args) => {
      if (args[1].meta?.source === 'collect-chips-cron') {
        conflicts += 1
        await patchChipsSnapshot(
          DAY,
          { sectorFlowSource: { attemptId: `competitor-${conflicts}` } },
          STORE_OPTIONS
        )
      }
      return original(...args)
    })
    const result = await run()
    expect(conflicts).toBe(CHIPS_CORE_WRITE_MAX_ATTEMPTS)
    expect(result.status).toBe(500)
    expect(failure.mock.calls[0][1].reason).toBe('write_failed')
    expect(failure).toHaveBeenCalledOnce()
    expect(success).not.toHaveBeenCalled()
    expect((await reload()).sectorFlowSource.attemptId).toBe('competitor-4')
  })

  it('one transient core read fault recovers within the same budget, retaining pair A', async () => {
    const pair = await seedPair()
    const original = chipsSnapshotStore.readWithVersion.bind(chipsSnapshotStore)
    const reads = vi
      .spyOn(chipsSnapshotStore, 'readWithVersion')
      .mockRejectedValueOnce(new Error('transient 503'))
      .mockImplementation(original)
    let atCoreCommit
    let readCountAtCoreCommit
    const result = await run({
      writeSnapshot: async (date, payload) => {
        const receipt = await writeChipsCoreSnapshotCas(date, payload)
        readCountAtCoreCommit = reads.mock.calls.length
        atCoreCommit = await reload()
        return receipt
      },
    })
    expect(result.status).toBe(200)
    expect(readCountAtCoreCommit).toBe(2)
    expect(atCoreCommit.sectorFlow).toEqual(pair.sectorFlow)
    expect(atCoreCommit.sectorFlowSource).toEqual(pair.sectorFlowSource)
    expect(atCoreCommit.holdings['2330'].inst).toBe(1)
    expect(failure).not.toHaveBeenCalled()
  })

  it('mixed read errors and real conflicts share a total of four attempts', async () => {
    await seedPair()
    const originalRead = chipsSnapshotStore.readWithVersion.bind(chipsSnapshotStore)
    const reads = vi
      .spyOn(chipsSnapshotStore, 'readWithVersion')
      .mockRejectedValueOnce(new Error('transient first'))
      .mockImplementationOnce(originalRead)
      .mockRejectedValueOnce(new Error('transient third'))
      .mockImplementation(originalRead)
    let competitorRevision = 0
    const originalWrite = chipsSnapshotStore.writeIfVersion.bind(chipsSnapshotStore)
    const writes = vi
      .spyOn(chipsSnapshotStore, 'writeIfVersion')
      .mockImplementation(async (...args) => {
        // Commit a genuine competing revision without consuming a helper read.
        await originalWrite(
          args[0],
          { ...args[1], meta: { competitor: ++competitorRevision } },
          args[2],
          args[3]
        )
        return originalWrite(...args)
      })
    await expect(
      writeChipsCoreSnapshotCas(DAY, { date: DAY, holdings: { 2330: CORE_ROW } }, STORE_OPTIONS)
    ).rejects.toMatchObject({ name: 'VersionConflictError' })
    expect(reads).toHaveBeenCalledTimes(4)
    expect(writes).toHaveBeenCalledTimes(2)
    expect((await reload()).sectorFlow.provenance.buildResult.attemptId).toBe('A')
  })

  it('persistent read errors exhaust four attempts, never write without a successful read', async () => {
    await seedPair()
    vi.spyOn(chipsSnapshotStore, 'readWithVersion').mockRejectedValue(new Error('read blocked'))
    const writes = vi.spyOn(chipsSnapshotStore, 'writeIfVersion')
    expect((await run()).status).toBe(500)
    expect(chipsSnapshotStore.readWithVersion).toHaveBeenCalledTimes(4)
    expect(writes).not.toHaveBeenCalled()
    expect(failure).toHaveBeenCalledOnce()
  })
})

describe('#1296 terminal outcomes via handler → disk → reload', () => {
  it.each([
    ['empty', [], 'catalog-empty'],
    ['shape', {}, 'shape-mismatch'],
  ])(
    'A success → B %s catalog failure retains rows/build A with sibling B',
    async (_label, catalog, reason) => {
      await run()
      const a = await reload()
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({ ok: true, status: 200, json: async () => catalog }))
      )
      const fetchCloses = vi.fn()
      const fetchT86 = vi.fn()
      const b = await run({
        buildSectorFlow: (input) => buildSectorFlow({ ...input, fetchCloses, fetchT86 }),
      })
      const after = await reload()
      expect(b.status).toBe(200)
      expect(after.sectorFlow).toEqual(a.sectorFlow)
      expect(after.sectorFlowSource).toMatchObject({
        status: 'failed',
        failedStage: 'catalog',
        errors: [{ date: DAY, reason }],
        sources: { catalog: null, close: null, institutional: null },
      })
      expect(after.sectorFlowSource.attemptId).not.toBe(a.sectorFlowSource.attemptId)
      expect(fetchCloses).not.toHaveBeenCalled()
      expect(fetchT86).not.toHaveBeenCalled()
      expect(failure).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['full', 'ok', false],
    ['partial', 'partial', true],
    ['partial_missing_stocks', 'partial', true],
    [undefined, 'unknown', null],
  ])(
    'new verified %s build commits rows/buildResult/sibling in one write',
    async (mode, status, partial) => {
      const writes = vi.spyOn(chipsSnapshotStore, 'writeIfVersion')
      const flow = {
        ...FLOW,
        heldHero: { total: 7 },
        rows: [{ sectorCode: '24', amt: 0, held: true }],
        provenance: {
          ...FLOW.provenance,
          coverage: { mode },
          contributingDates: {
            dropped: [
              { date: DAY, reason: 'shape_mismatch' },
              { date: DAY, reason: 'https://secret.example/token' },
            ],
          },
        },
      }
      expect((await run({ buildSectorFlow: async () => flow })).status).toBe(200)
      const p = await reload()
      expect(p.sectorFlowSource).toMatchObject({
        status,
        isPartial: partial,
        failedStage: null,
        errors: [
          { date: DAY, reason: 'shape-mismatch' },
          { date: DAY, reason: 'unknown-source-error' },
        ],
      })
      expect(p.sectorFlow?.rows).toEqual([{ sectorCode: '24', amt: 0 }])
      expect(p.sectorFlow.provenance.buildResult).toEqual(p.sectorFlowSource)
      expect(p.sectorFlow.heldHero).toBeUndefined()
      expect(p.sectorFlow.rows[0].held).toBeUndefined()
      expect(writes.mock.calls.filter((call) => call[1].sectorFlowSource)).toHaveLength(1)
    }
  )

  it.each([[], [{ sectorCode: '24', amt: true }], [null, 0, ['24']]].map((rows) => [rows]))(
    'empty/unverified rows only persist empty sibling',
    async (rows) => {
      const pair = await seedPair()
      const result = await run({ buildSectorFlow: async () => ({ ...FLOW, rows }) })
      const p = await reload()
      expect(p.sectorFlow).toEqual(pair.sectorFlow)
      expect(p.sectorFlowSource.status).toBe('empty')
      expect(result.body.degradedReason).toBe('sector_flow_failed')
    }
  )

  it('successful build compact sources are exact witnessed IDs, unsupported declarations become null', async () => {
    await run()
    const good = await reload()
    expect(good.sectorFlowSource.sources).toEqual({
      catalog: 'twse:t187ap03_L',
      close: 'finmind:TaiwanStockPrice',
      institutional: 'twse:T86',
    })
    expect(good.sectorFlow.provenance.buildResult.sources).toEqual(good.sectorFlowSource.sources)
    await run({
      buildSectorFlow: async () => ({
        ...FLOW,
        provenance: {
          ...FLOW.provenance,
          sources: { catalog: 'not-a-source', close: true, institutional: ['twse:T86'] },
        },
      }),
    })
    const unsupported = await reload()
    expect(unsupported.sectorFlowSource.sources).toEqual({
      catalog: null,
      close: null,
      institutional: null,
    })
    expect(unsupported.sectorFlow.provenance.buildResult.sources).toEqual(
      unsupported.sectorFlowSource.sources
    )
  })

  it('catalog success followed by build error records build stage and only actual catalog source', async () => {
    const pair = await seedPair()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => [
          {
            公司代號: '2330',
            公司名稱: 'fixture-company',
            公司簡稱: 'fixture-stock',
            出表日期: '1151007',
            產業別: '24',
            上市日期: '830905',
          },
        ],
      }))
    )
    const result = await run({
      buildSectorFlow: async (input) => {
        await input.fetchCatalog()
        throw new Error('private raw build failure')
      },
    })
    const p = await reload()
    expect(result.status).toBe(200)
    expect(p.sectorFlow).toEqual(pair.sectorFlow)
    expect(p.sectorFlowSource).toMatchObject({
      status: 'failed',
      failedStage: 'build',
      isPartial: null,
      errors: [{ date: DAY, reason: 'sector-build-failed' }],
      sources: { catalog: 'twse:t187ap03_L', close: null, institutional: null },
    })
    expect(result.body.sectorFlowError).toBe('sector-build-failed')
    expect(failure).not.toHaveBeenCalled()
  })

  it('all close fetches failing cannot certify uncalled T86 or successful closes in empty outcome', async () => {
    const pair = await seedPair()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => [
          {
            公司代號: '2330',
            公司名稱: 'fixture-company',
            公司簡稱: 'fixture-stock',
            出表日期: '1151007',
            產業別: '24',
            上市日期: '830905',
          },
        ],
      }))
    )
    const fetchCloses = vi.fn(async () => {
      const error = new Error('rate limited')
      error.status = 429
      throw error
    })
    const fetchT86 = vi.fn()
    const result = await run({
      buildSectorFlow: (input) => buildSectorFlow({ ...input, fetchCloses, fetchT86 }),
    })
    expect(result.status).toBe(200)
    const p = await reload()
    expect(fetchCloses).toHaveBeenCalledTimes(5)
    expect(fetchT86).not.toHaveBeenCalled()
    expect(p.sectorFlow).toEqual(pair.sectorFlow)
    expect(p.sectorFlowSource).toMatchObject({
      status: 'empty',
      sources: { catalog: 'twse:t187ap03_L', close: null, institutional: null },
    })
    expect(p.sectorFlowSource.errors.every((entry) => entry.reason === 'rate_limited')).toBe(true)
  })

  it('A success → failure B → success C restores a fresh atomic pair', async () => {
    await run()
    const a = await reload()
    await run({
      buildSectorFlow: async () => {
        const error = new Error('unsafe secret')
        error.code = 'private-free-text'
        throw error
      },
    })
    const b = await reload()
    expect(b.sectorFlow).toEqual(a.sectorFlow)
    expect(b.sectorFlowSource.errors).toEqual([{ date: DAY, reason: 'unknown-source-error' }])
    await run({
      buildSectorFlow: async () => ({ ...FLOW, rows: [{ sectorCode: 'fresh-C', amt: null }] }),
    })
    const c = await reload()
    expect(c.sectorFlow.rows).toEqual([{ sectorCode: 'fresh-C', amt: null }])
    expect(c.sectorFlow.provenance.buildResult).toEqual(c.sectorFlowSource)
    expect(c.sectorFlowSource.status).toBe('ok')
    expect(c.sectorFlowSource.attemptId).not.toBe(b.sectorFlowSource.attemptId)
  })

  it('each externally observable new rows commit includes its build/sibling identity', async () => {
    await seedPair()
    const original = chipsSnapshotStore.writeIfVersion.bind(chipsSnapshotStore)
    const observed = []
    vi.spyOn(chipsSnapshotStore, 'writeIfVersion').mockImplementation(async (...args) => {
      const result = await original(...args)
      const disk = await reload()
      if (disk.sectorFlow?.rows[0]?.sectorCode === 'atomic-new') observed.push(disk)
      return result
    })
    const result = await run({
      buildSectorFlow: async () => ({ ...FLOW, rows: [{ sectorCode: 'atomic-new', amt: 12 }] }),
    })
    expect(result.body.sectorFlowPersistenceError).toBeUndefined()
    expect(observed).toHaveLength(1)
    for (const disk of observed)
      expect(disk.sectorFlow.provenance.buildResult).toEqual(disk.sectorFlowSource)
  })

  it('core time-budget skip keeps its existing hard threshold and persists sector skipped', async () => {
    const result = await run({
      loadTrackedStocks: async () => ({
        trackedStocks: [
          { code: '2330', name: 'fixture-a' },
          { code: '2454', name: 'fixture-b' },
        ],
        records: [],
      }),
      concurrency: 1,
      maxJobMs: 100,
      buildRecord: async (code) => {
        return { code, inst: 1, margin: 1, big: 1, status: 'ok' }
      },
      clock: (() => {
        let count = 0
        return () => (++count <= 3 ? 0 : 200)
      })(),
    })
    expect(result.status).toBe(500)
    expect(result.body.reason).toBe('time_budget_skipped')
    expect((await reload()).sectorFlowSource.status).toBe('skipped')
    expect(failure).toHaveBeenCalledOnce()
  })

  it('event-loop delayed timer cannot allow an after-deadline build to commit', async () => {
    const pair = await seedPair()
    const result = await run({
      sectorBudgetMs: 1,
      buildSectorFlow: async () => {
        await Promise.resolve()
        const blockedUntil = performance.now() + 15
        while (performance.now() < blockedUntil) {
          /* boundary fixture: delay timer callback */
        }
        return FLOW
      },
    })
    expect(result.status).toBe(200)
    const p = await reload()
    expect(p.sectorFlow).toEqual(pair.sectorFlow)
    expect(p.sectorFlowSource).toMatchObject({
      status: 'failed',
      errors: [{ date: DAY, reason: 'timeout' }],
    })
    expect(result.body.sectorFlowRows).toBeUndefined()
  })

  it('timeout finalizes once and late build cannot commit', async () => {
    const pair = await seedPair()
    let release
    const pending = new Promise((resolve) => {
      release = resolve
    })
    const writes = vi.spyOn(chipsSnapshotStore, 'writeIfVersion')
    const result = await run({ sectorBudgetMs: 1, buildSectorFlow: () => pending })
    expect(result.status).toBe(200)
    const timedOut = await reload()
    expect(timedOut.sectorFlowSource).toMatchObject({
      status: 'failed',
      errors: [{ date: DAY, reason: 'timeout' }],
    })
    release(FLOW)
    await pending
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(await reload()).toEqual(timedOut)
    expect(timedOut.sectorFlow).toEqual(pair.sectorFlow)
    expect(
      writes.mock.calls.filter((call) => call[1].sectorFlowSource?.status === 'failed')
    ).toHaveLength(1)
  })

  it('sector-only budget skip persists skipped without red core', async () => {
    const pair = await seedPair()
    const builder = vi.fn()
    expect((await run({ sectorOuterBudgetMs: 0, buildSectorFlow: builder })).status).toBe(200)
    const p = await reload()
    expect(p.sectorFlow).toEqual(pair.sectorFlow)
    expect(p.sectorFlowSource).toMatchObject({
      status: 'skipped',
      failedStage: null,
      isPartial: null,
      errors: [{ date: DAY, reason: 'budget-exhausted' }],
    })
    expect(builder).not.toHaveBeenCalled()
    expect(success).toHaveBeenCalledOnce()
  })

  it.each(['success', 'failed'])(
    'outcome persistence failure after %s does not turn core red or claim committed rows',
    async (kind) => {
      const pair = await seedPair()
      const original = chipsSnapshotStore.writeIfVersion.bind(chipsSnapshotStore)
      vi.spyOn(chipsSnapshotStore, 'writeIfVersion').mockImplementation((...args) => {
        if (args[1].sectorFlowSource?.attemptId !== 'A') throw new Error('outcome storage down')
        return original(...args)
      })
      const result = await run(
        kind === 'failed'
          ? {
              buildSectorFlow: async () => {
                throw new Error('raw private URL/token')
              },
            }
          : {}
      )
      expect(result.status).toBe(200)
      expect(result.body.sectorFlowPersistenceError).toBe('sector-outcome-write-failed')
      expect(result.body.sectorFlowRows).toBeUndefined()
      expect(result.body.degradedReason).toBe('sector_flow_failed')
      expect(result.body.sectorFlowError).toBe(
        kind === 'failed' ? 'sector-build-failed' : 'sector-outcome-write-failed'
      )
      expect((await reload()).sectorFlowSource).toEqual(pair.sectorFlowSource)
      expect(failure).not.toHaveBeenCalled()
      expect(success).toHaveBeenCalledOnce()
    }
  )

  it.each(['all-failed', 'write-failed'])(
    'core hard throw %s creates no sector snapshot or attempt',
    async (kind) => {
      const builder = vi.fn()
      const overrides =
        kind === 'all-failed'
          ? {
              buildRecord: async () => {
                throw new Error('core sources down')
              },
            }
          : {
              writeSnapshot: async () => {
                throw new Error('core store down')
              },
            }
      expect((await run({ ...overrides, buildSectorFlow: builder })).status).toBe(500)
      expect(await readChipsSnapshot(DAY, STORE_OPTIONS)).toBeNull()
      expect(builder).not.toHaveBeenCalled()
      expect(failure).toHaveBeenCalledOnce()
    }
  )

  it('threshold failed after sector success keeps pair, core marker remains failed', async () => {
    const result = await run({ minUsableRatio: 2 })
    expect(result.status).toBe(500)
    expect(result.body.reason).toBe('usable_ratio_floor')
    const p = await reload()
    expect(p.sectorFlow.provenance.buildResult).toEqual(p.sectorFlowSource)
    expect(p.sectorFlowSource.status).toBe('ok')
    expect(failure).toHaveBeenCalledOnce()
    expect(success).not.toHaveBeenCalled()
  })

  it('LOCK 409 creates no attempt and never starts core', async () => {
    const loader = vi.fn()
    const writes = vi.spyOn(chipsSnapshotStore, 'writeIfVersion')
    const result = await run({
      loadTrackedStocks: loader,
      withCronLock: async () => {
        const e = new Error('locked')
        e.code = 'ELOCKED'
        throw e
      },
    })
    expect(result.status).toBe(409)
    expect(loader).not.toHaveBeenCalled()
    expect(writes).not.toHaveBeenCalled()
    expect(failure).not.toHaveBeenCalled()
  })

  it('captured core date survives Taipei midnight; older pair is never copied to new key', async () => {
    const older = '2026-10-07'
    await seedPair('old', older)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-08T15:59:59.000Z'))
    try {
      await run({
        date: undefined,
        now: undefined,
        buildRecord: async (code) => {
          vi.setSystemTime(new Date('2026-10-08T16:00:01.000Z'))
          return { code, inst: 1, margin: 1, big: 1, status: 'ok' }
        },
        sectorOuterBudgetMs: 0,
      })
      const p = await reload()
      expect(p.date).toBe(DAY)
      expect(p.sectorFlowSource).toBeDefined()
      expect(p.sectorFlowSource.requestedTradingDay).toBe(DAY)
      expect(p.sectorFlow).toBeUndefined()
      expect((await reload(older)).sectorFlowSource.attemptId).toBe('old')
      expect(await readChipsSnapshot('2026-10-09', STORE_OPTIONS)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})
