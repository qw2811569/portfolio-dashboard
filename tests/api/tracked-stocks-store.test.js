import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { blobHead, blobPut, blobList } = vi.hoisted(() => ({
  blobHead: vi.fn(),
  blobPut: vi.fn(),
  blobList: vi.fn(),
}))

vi.mock('../../api/_lib/vercel-blob-store.js', () => ({
  blobHead,
  blobPut,
  blobList,
}))

import {
  getTrackedStocksStorageMode,
  readTrackedStocks,
  writeTrackedStocksIfVersion,
  __resetTrackedStocksShadowDrainsForTests,
} from '../../api/_lib/tracked-stocks-store.js'

function createBackend(overrides = {}) {
  return {
    read: vi.fn().mockResolvedValue({
      payload: {
        portfolioId: 'me',
        stocks: [{ code: '2330', name: '台積電', type: '股票' }],
      },
      versionToken: 'version-1',
    }),
    readVersion: vi.fn().mockResolvedValue('version-1'),
    write: vi.fn().mockResolvedValue({
      versionToken: 'version-2',
    }),
    ...overrides,
  }
}

function createDeferred() {
  let resolve
  let reject
  const promise = new Promise((nextResolve, nextReject) => {
    resolve = nextResolve
    reject = nextReject
  })
  return { promise, resolve, reject }
}

async function flushMicrotasks() {
  await Promise.resolve()
  await Promise.resolve()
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
    json(payload) {
      this.payload = payload
      return payload
    },
    end() {},
  }
}

function encodeClaimCookie(claim) {
  return `pf_auth_claim=${encodeURIComponent(JSON.stringify(claim))}`
}

describe('api/_lib/tracked-stocks-store.js', () => {
  beforeEach(() => {
    __resetTrackedStocksShadowDrainsForTests()
    process.env.GCS_BUCKET_PRIVATE = 'jcv-dev-private'
  })

  afterEach(() => {
    delete process.env.GCS_BUCKET_PRIVATE
    delete process.env.STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS
    delete process.env.STORAGE_SHADOW_READ_PORTFOLIO_TRACKED_STOCKS
    delete process.env.STORAGE_SHADOW_WRITE_PORTFOLIO_TRACKED_STOCKS
    delete process.env.VERCEL
    delete process.env.VERCEL_ENV
    vi.clearAllMocks()
    vi.resetModules()
    vi.doUnmock('../../api/_lib/tracked-stocks-store.js')
  })

  it('routes default Vercel operations through the blob store wrapper', async () => {
    const policy = {
      primary: 'vercel',
      shadowRead: false,
      shadowWrite: false,
    }
    const payload = {
      portfolioId: 'me',
      stocks: [{ code: '2330', name: '台積電', type: '股票' }],
    }
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      text: vi.fn().mockResolvedValue(JSON.stringify(payload)),
    })

    blobHead.mockResolvedValueOnce({
      pathname: 'tracked-stocks/me/latest.json',
      etag: 'etag-1',
    })
    blobPut.mockResolvedValueOnce({ url: 'mocked-put' })

    await expect(
      readTrackedStocks('me', {
        token: 'blob-token',
        fetchImpl,
        origin: 'http://127.0.0.1:3002',
        storagePolicyOverride: policy,
      })
    ).resolves.toEqual({
      payload,
      versionToken: 'etag-1',
    })
    await expect(
      writeTrackedStocksIfVersion('me', payload, 'etag-1', {
        token: 'blob-token',
        storagePolicyOverride: policy,
      })
    ).resolves.toEqual({
      payload,
      versionToken: null,
    })

    expect(blobHead).toHaveBeenCalledWith('tracked-stocks/me/latest.json', {
      access: 'private',
      token: 'blob-token',
    })
    expect(blobPut).toHaveBeenCalledWith(
      'tracked-stocks/me/latest.json',
      expect.any(String),
      expect.objectContaining({
        access: 'private',
        ifMatch: 'etag-1',
        token: 'blob-token',
      })
    )
  })

  it('supports the four cutover flag modes for primary/shadow routing', async () => {
    const cases = [
      {
        name: 'vercel-only',
        env: {
          STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS: 'vercel',
          STORAGE_SHADOW_READ_PORTFOLIO_TRACKED_STOCKS: 'false',
          STORAGE_SHADOW_WRITE_PORTFOLIO_TRACKED_STOCKS: 'false',
        },
        expectedMode: {
          primary: 'vercel',
          shadowRead: false,
          shadowWrite: false,
        },
        readCalls: { vercel: 1, gcs: 0 },
        shadowReadCalls: { vercel: 0, gcs: 0 },
        writeCalls: { vercel: 1, gcs: 0 },
        shadowWriteCalls: { vercelReadVersion: 0, gcsReadVersion: 0, vercelWrite: 1, gcsWrite: 0 },
      },
      {
        name: 'vercel-primary-gcs-shadow',
        env: {
          STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS: 'vercel',
          STORAGE_SHADOW_READ_PORTFOLIO_TRACKED_STOCKS: 'true',
          STORAGE_SHADOW_WRITE_PORTFOLIO_TRACKED_STOCKS: 'true',
        },
        expectedMode: {
          primary: 'vercel',
          shadowRead: true,
          shadowWrite: true,
        },
        // primary read + shadow read on the read path; the shadow drain reads NO primary
        // (Codex R22 on #1125: the slot is the latest primary success)
        readCalls: { vercel: 1, gcs: 1 },
        writeCalls: { vercel: 1, gcs: 1 },
        shadowWriteCalls: { vercelReadVersion: 0, gcsReadVersion: 1, vercelWrite: 1, gcsWrite: 1 },
      },
      {
        name: 'gcs-primary-vercel-shadow',
        env: {
          STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS: 'gcs',
          STORAGE_SHADOW_READ_PORTFOLIO_TRACKED_STOCKS: 'true',
          STORAGE_SHADOW_WRITE_PORTFOLIO_TRACKED_STOCKS: 'true',
        },
        expectedMode: {
          primary: 'gcs',
          shadowRead: true,
          shadowWrite: true,
        },
        readCalls: { vercel: 1, gcs: 1 },
        writeCalls: { vercel: 1, gcs: 1 },
        shadowWriteCalls: { vercelReadVersion: 1, gcsReadVersion: 0, vercelWrite: 1, gcsWrite: 1 },
      },
      {
        name: 'gcs-only',
        env: {
          STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS: 'gcs',
          STORAGE_SHADOW_READ_PORTFOLIO_TRACKED_STOCKS: 'false',
          STORAGE_SHADOW_WRITE_PORTFOLIO_TRACKED_STOCKS: 'false',
        },
        expectedMode: {
          primary: 'gcs',
          shadowRead: false,
          shadowWrite: false,
        },
        readCalls: { vercel: 0, gcs: 1 },
        writeCalls: { vercel: 0, gcs: 1 },
        shadowWriteCalls: { vercelReadVersion: 0, gcsReadVersion: 0, vercelWrite: 0, gcsWrite: 1 },
      },
    ]

    for (const testCase of cases) {
      process.env.STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS =
        testCase.env.STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS
      process.env.STORAGE_SHADOW_READ_PORTFOLIO_TRACKED_STOCKS =
        testCase.env.STORAGE_SHADOW_READ_PORTFOLIO_TRACKED_STOCKS
      process.env.STORAGE_SHADOW_WRITE_PORTFOLIO_TRACKED_STOCKS =
        testCase.env.STORAGE_SHADOW_WRITE_PORTFOLIO_TRACKED_STOCKS

      const vercelBackend = createBackend()
      const gcsBackend = createBackend({
        read: vi.fn().mockResolvedValue({
          payload: {
            portfolioId: 'me',
            stocks: [{ code: '2330', name: '台積電', type: '股票' }],
          },
          versionToken: '123',
        }),
        readVersion: vi.fn().mockResolvedValue('123'),
        write: vi.fn().mockResolvedValue({
          versionToken: '124',
        }),
      })
      let readBackgroundPromise = Promise.resolve()
      let writeBackgroundPromise = Promise.resolve()

      expect(getTrackedStocksStorageMode()).toEqual(testCase.expectedMode)

      await readTrackedStocks('me', {
        vercelBackend,
        gcsBackend,
        logger: { warn: vi.fn() },
        appendMetricImpl: vi.fn().mockResolvedValue(undefined),
        mkdirImpl: vi.fn().mockResolvedValue(undefined),
        logDir: '/tmp/test-logs',
        scheduleBackgroundTask(task) {
          readBackgroundPromise = Promise.resolve().then(task)
        },
      })
      await readBackgroundPromise

      await writeTrackedStocksIfVersion(
        'me',
        {
          portfolioId: 'me',
          stocks: [{ code: '2454', name: '聯發科', type: '股票' }],
        },
        'version-1',
        {
          vercelBackend,
          gcsBackend,
          logger: { warn: vi.fn() },
          appendMetricImpl: vi.fn().mockResolvedValue(undefined),
          mkdirImpl: vi.fn().mockResolvedValue(undefined),
          logDir: '/tmp/test-logs',
          scheduleBackgroundTask(task) {
            writeBackgroundPromise = Promise.resolve().then(task)
          },
        }
      )
      await writeBackgroundPromise

      expect(vercelBackend.read).toHaveBeenCalledTimes(testCase.readCalls.vercel)
      expect(gcsBackend.read).toHaveBeenCalledTimes(testCase.readCalls.gcs)
      expect(vercelBackend.write).toHaveBeenCalledTimes(testCase.shadowWriteCalls.vercelWrite)
      expect(gcsBackend.write).toHaveBeenCalledTimes(testCase.shadowWriteCalls.gcsWrite)
      expect(vercelBackend.readVersion).toHaveBeenCalledTimes(
        testCase.shadowWriteCalls.vercelReadVersion
      )
      expect(gcsBackend.readVersion).toHaveBeenCalledTimes(testCase.shadowWriteCalls.gcsReadVersion)
    }
  })

  it('Codex R22 (#1125): one shadow DRAIN per key — a second primary success only replaces the slot (no second task), a success landing mid-flight makes the drain loop, and the shadow always ends on the newest primary', async () => {
    process.env.STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS = 'gcs'
    process.env.STORAGE_SHADOW_READ_PORTFOLIO_TRACKED_STOCKS = 'false'
    process.env.STORAGE_SHADOW_WRITE_PORTFOLIO_TRACKED_STOCKS = 'true'
    const primaryState = { payload: null, versionToken: null }
    const shadowState = { payload: null, versionToken: null, writes: [] }
    let gate = null
    const gcsBackend = createBackend({
      read: vi.fn(async () => (primaryState.payload ? { ...primaryState } : null)),
      write: vi.fn(async (descriptor, payload) => {
        primaryState.payload = payload
        primaryState.versionToken = String(Number(primaryState.versionToken || 0) + 1)
        return { payload, versionToken: primaryState.versionToken }
      }),
    })
    const vercelBackend = createBackend({
      readVersion: vi.fn(async () => shadowState.versionToken),
      write: vi.fn(async (descriptor, payload, expected) => {
        if (gate) await gate // a write held mid-flight
        if ((expected ?? null) !== shadowState.versionToken) {
          const error = new Error('version conflict')
          // @ts-ignore
          error.code = 'VERSION_CONFLICT'
          throw error
        }
        shadowState.payload = payload
        shadowState.versionToken = `s${Number(String(shadowState.versionToken || 's0').slice(1)) + 1}`
        shadowState.writes.push(payload.stocks[0].name)
        return { payload, versionToken: shadowState.versionToken }
      }),
    })
    const tasks = []
    const options = {
      vercelBackend,
      gcsBackend,
      logger: { warn: vi.fn() },
      appendMetricImpl: vi.fn().mockResolvedValue(undefined),
      mkdirImpl: vi.fn().mockResolvedValue(undefined),
      logDir: '/tmp/test-logs',
      scheduleBackgroundTask(task) {
        tasks.push(task)
      },
    }
    const rev = (n) => ({
      portfolioId: 'me',
      stocks: [{ code: '2330', name: `rev${n}`, type: '股票' }],
    })
    // two primary successes before any drain ran: ONE task, and it writes the newest
    await writeTrackedStocksIfVersion('me', rev(1), null, options)
    await writeTrackedStocksIfVersion('me', rev(2), primaryState.versionToken, options)
    expect(tasks).toHaveLength(1)
    await tasks[0]()
    expect(shadowState.payload.stocks[0].name).toBe('rev2')
    expect(shadowState.writes).toEqual(['rev2'])
    expect(gcsBackend.read).not.toHaveBeenCalled()
    // a success landing while the drain's write is in flight: the drain loops to it
    let release
    gate = new Promise((resolve) => {
      release = resolve
    })
    await writeTrackedStocksIfVersion('me', rev(3), primaryState.versionToken, options)
    expect(tasks).toHaveLength(2)
    const drain = tasks[1]()
    await Promise.resolve()
    await writeTrackedStocksIfVersion('me', rev(4), primaryState.versionToken, options)
    expect(tasks).toHaveLength(2) // no third task: the running drain owns the key
    gate = null
    release()
    await drain
    expect(shadowState.writes).toEqual(['rev2', 'rev3', 'rev4'])
    expect(shadowState.payload.stocks[0].name).toBe('rev4')
    // a drain that fails after the retry records the divergence and ENDS; the next primary
    // success starts a fresh drain
    vercelBackend.write.mockRejectedValueOnce(new Error('shadow down'))
    await writeTrackedStocksIfVersion('me', rev(5), primaryState.versionToken, options)
    expect(tasks).toHaveLength(3)
    await tasks[2]()
    expect(options.appendMetricImpl).toHaveBeenCalledTimes(1)
    expect(shadowState.payload.stocks[0].name).toBe('rev4')
    await writeTrackedStocksIfVersion('me', rev(6), primaryState.versionToken, options)
    expect(tasks).toHaveLength(4)
    await tasks[3]()
    expect(shadowState.payload.stocks[0].name).toBe('rev6')
  })

  it('Codex R24 (#1125): a primary success that lands while the drain is FAILING (write in flight, or the divergence metric being appended) is drained by that same drain, never swallowed', async () => {
    process.env.STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS = 'gcs'
    process.env.STORAGE_SHADOW_READ_PORTFOLIO_TRACKED_STOCKS = 'false'
    process.env.STORAGE_SHADOW_WRITE_PORTFOLIO_TRACKED_STOCKS = 'true'
    const primaryState = { payload: null, versionToken: null }
    const shadowState = { payload: null, versionToken: null, writes: [] }
    let failGate = null
    let failNext = false
    const gcsBackend = createBackend({
      read: vi.fn(async () => (primaryState.payload ? { ...primaryState } : null)),
      write: vi.fn(async (descriptor, payload) => {
        primaryState.payload = payload
        primaryState.versionToken = String(Number(primaryState.versionToken || 0) + 1)
        return { payload, versionToken: primaryState.versionToken }
      }),
    })
    const vercelBackend = createBackend({
      readVersion: vi.fn(async () => shadowState.versionToken),
      write: vi.fn(async (descriptor, payload, expected) => {
        if (failNext) {
          failNext = false
          if (failGate) await failGate
          throw new Error('shadow down')
        }
        if ((expected ?? null) !== shadowState.versionToken) {
          const error = new Error('version conflict')
          // @ts-ignore
          error.code = 'VERSION_CONFLICT'
          throw error
        }
        shadowState.payload = payload
        shadowState.versionToken = `s${Number(String(shadowState.versionToken || 's0').slice(1)) + 1}`
        shadowState.writes.push(payload.stocks[0].name)
        return { payload, versionToken: shadowState.versionToken }
      }),
    })
    const tasks = []
    let metricGate = null
    const options = {
      vercelBackend,
      gcsBackend,
      logger: { warn: vi.fn() },
      appendMetricImpl: vi.fn(async () => {
        if (metricGate) await metricGate
      }),
      mkdirImpl: vi.fn().mockResolvedValue(undefined),
      logDir: '/tmp/test-logs',
      scheduleBackgroundTask(task) {
        tasks.push(task)
      },
    }
    const rev = (n) => ({
      portfolioId: 'me',
      stocks: [{ code: '2330', name: `rev${n}`, type: '股票' }],
    })
    // (a) rev2 lands while rev1's shadow write is in flight and about to FAIL
    let releaseFail
    failGate = new Promise((resolve) => {
      releaseFail = resolve
    })
    failNext = true
    await writeTrackedStocksIfVersion('me', rev(1), null, options)
    const drainA = tasks[0]()
    await Promise.resolve()
    await writeTrackedStocksIfVersion('me', rev(2), primaryState.versionToken, options)
    expect(tasks).toHaveLength(1) // running → no second task
    failGate = null
    releaseFail()
    await drainA
    expect(shadowState.writes).toEqual(['rev2'])
    expect(options.appendMetricImpl).toHaveBeenCalledTimes(1)
    // (b) rev4 lands while rev3's failure is appending its divergence metric
    let releaseMetric
    metricGate = new Promise((resolve) => {
      releaseMetric = resolve
    })
    failNext = true
    await writeTrackedStocksIfVersion('me', rev(3), primaryState.versionToken, options)
    const drainB = tasks[1]()
    await Promise.resolve()
    await Promise.resolve()
    await writeTrackedStocksIfVersion('me', rev(4), primaryState.versionToken, options)
    expect(tasks).toHaveLength(2)
    metricGate = null
    releaseMetric()
    await drainB
    expect(shadowState.writes).toEqual(['rev2', 'rev4'])
    expect(shadowState.payload.stocks[0].name).toBe('rev4')
    expect(primaryState.payload.stocks[0].name).toBe('rev4')
  })

  it('Codex R24 (#1125): the drain is per KEY per PROCESS — the same key under two different schedulers still gets one drain (A schedules, B does not), and running A leaves the shadow on the newest', async () => {
    process.env.STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS = 'gcs'
    process.env.STORAGE_SHADOW_READ_PORTFOLIO_TRACKED_STOCKS = 'false'
    process.env.STORAGE_SHADOW_WRITE_PORTFOLIO_TRACKED_STOCKS = 'true'
    const primaryState = { payload: null, versionToken: null }
    const shadowState = { payload: null, versionToken: null }
    const gcsBackend = createBackend({
      read: vi.fn(async () => (primaryState.payload ? { ...primaryState } : null)),
      write: vi.fn(async (descriptor, payload) => {
        primaryState.payload = payload
        primaryState.versionToken = String(Number(primaryState.versionToken || 0) + 1)
        return { payload, versionToken: primaryState.versionToken }
      }),
    })
    const vercelBackend = createBackend({
      readVersion: vi.fn(async () => shadowState.versionToken),
      write: vi.fn(async (descriptor, payload) => {
        shadowState.payload = payload
        shadowState.versionToken = `s${Number(String(shadowState.versionToken || 's0').slice(1)) + 1}`
        return { payload, versionToken: shadowState.versionToken }
      }),
    })
    const base = {
      vercelBackend,
      gcsBackend,
      logger: { warn: vi.fn() },
      appendMetricImpl: vi.fn().mockResolvedValue(undefined),
      mkdirImpl: vi.fn().mockResolvedValue(undefined),
      logDir: '/tmp/test-logs',
    }
    const tasksA = []
    const tasksB = []
    const rev = (n) => ({
      portfolioId: 'me',
      stocks: [{ code: '2330', name: `rev${n}`, type: '股票' }],
    })
    await writeTrackedStocksIfVersion('me', rev(1), null, {
      ...base,
      scheduleBackgroundTask: (task) => tasksA.push(task),
    })
    await writeTrackedStocksIfVersion('me', rev(2), primaryState.versionToken, {
      ...base,
      scheduleBackgroundTask: (task) => tasksB.push(task),
    })
    expect([tasksA.length, tasksB.length]).toEqual([1, 0])
    await tasksA[0]()
    expect(shadowState.payload.stocks[0].name).toBe('rev2')
  })

  /** shared scaffolding for the Codex R26 drain seams: a GCS primary that always succeeds
   *  and a Vercel shadow whose `write` is scripted per revision name */
  function createDrainRig() {
    process.env.STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS = 'gcs'
    process.env.STORAGE_SHADOW_READ_PORTFOLIO_TRACKED_STOCKS = 'false'
    process.env.STORAGE_SHADOW_WRITE_PORTFOLIO_TRACKED_STOCKS = 'true'
    const primaryState = { payload: null, versionToken: null }
    const shadowState = { payload: null, versionToken: null, writes: [], attempts: [] }
    const gates = new Map() // rev name -> deferred the shadow write awaits while "in flight"
    const entered = new Map() // rev name -> deferred resolved when the shadow write is entered
    const failing = new Set() // rev names whose shadow write throws after its gate
    const conflictOnce = new Set() // rev names whose FIRST shadow write reports VERSION_CONFLICT
    const gcsBackend = createBackend({
      read: vi.fn(async () => (primaryState.payload ? { ...primaryState } : null)),
      write: vi.fn(async (descriptor, payload) => {
        primaryState.payload = payload
        primaryState.versionToken = String(Number(primaryState.versionToken || 0) + 1)
        return { payload, versionToken: primaryState.versionToken }
      }),
    })
    const vercelBackend = createBackend({
      readVersion: vi.fn(async () => shadowState.versionToken),
      write: vi.fn(async (descriptor, payload, expected) => {
        const name = payload.stocks[0].name
        shadowState.attempts.push(name)
        entered.get(name)?.resolve()
        if (conflictOnce.has(name)) {
          conflictOnce.delete(name)
          const error = new Error('version conflict')
          // @ts-ignore
          error.code = 'VERSION_CONFLICT'
          throw error
        }
        if (gates.has(name)) await gates.get(name).promise
        if (failing.has(name)) {
          failing.delete(name)
          throw new Error(`shadow down for ${name}`)
        }
        if ((expected ?? null) !== shadowState.versionToken) {
          const error = new Error('version conflict')
          // @ts-ignore
          error.code = 'VERSION_CONFLICT'
          throw error
        }
        shadowState.payload = payload
        shadowState.versionToken = `s${Number(String(shadowState.versionToken || 's0').slice(1)) + 1}`
        shadowState.writes.push(name)
        return { payload, versionToken: shadowState.versionToken }
      }),
    })
    const tasks = []
    const logger = { warn: vi.fn() }
    const options = {
      vercelBackend,
      gcsBackend,
      logger,
      appendMetricImpl: vi.fn().mockResolvedValue(undefined),
      mkdirImpl: vi.fn().mockResolvedValue(undefined),
      logDir: '/tmp/test-logs',
      scheduleBackgroundTask(task) {
        tasks.push(task)
      },
    }
    const rev = (n) => ({
      portfolioId: 'me',
      stocks: [{ code: '2330', name: `rev${n}`, type: '股票' }],
    })
    const gate = (name) => {
      const deferred = createDeferred()
      gates.set(name, deferred)
      return deferred
    }
    const expectEntered = (name) => {
      const deferred = createDeferred()
      entered.set(name, deferred)
      return deferred.promise
    }
    return {
      primaryState,
      shadowState,
      gcsBackend,
      vercelBackend,
      tasks,
      logger,
      options,
      rev,
      gate,
      expectEntered,
      failing,
      conflictOnce,
    }
  }

  it('Codex R26 (#1125): consecutive shadow failures, each with a NEWER primary success landing during the failure — one task, attempts exactly rev1..rev4, three divergence metrics, the shadow ends on rev4', async () => {
    const rig = createDrainRig()
    const { shadowState, primaryState, tasks, options, rev, gate, expectEntered, failing } = rig
    for (const name of ['rev1', 'rev2', 'rev3']) failing.add(name)
    const gate1 = gate('rev1')
    const gate2 = gate('rev2')
    const gate3 = gate('rev3')
    const entered1 = expectEntered('rev1')
    const entered2 = expectEntered('rev2')
    const entered3 = expectEntered('rev3')
    const entered4 = expectEntered('rev4')
    await writeTrackedStocksIfVersion('me', rev(1), null, options)
    const drain = tasks[0]()
    await entered1
    await writeTrackedStocksIfVersion('me', rev(2), primaryState.versionToken, options)
    gate1.resolve()
    await entered2 // rev1 failed, its divergence appended, the drain looped to rev2 (no second task)
    expect(tasks).toHaveLength(1)
    await writeTrackedStocksIfVersion('me', rev(3), primaryState.versionToken, options)
    gate2.resolve()
    await entered3
    await writeTrackedStocksIfVersion('me', rev(4), primaryState.versionToken, options)
    gate3.resolve()
    await entered4
    await drain
    expect(shadowState.attempts).toEqual(['rev1', 'rev2', 'rev3', 'rev4'])
    expect(shadowState.writes).toEqual(['rev4'])
    expect(shadowState.payload.stocks[0].name).toBe('rev4')
    expect(options.appendMetricImpl).toHaveBeenCalledTimes(3)
    expect(tasks).toHaveLength(1)
  })

  it('Codex R26 (#1125): the divergence metric append itself REJECTS while a newer primary success lands — the inner catch swallows the metric error (warned), the identity check still runs and the same drain writes the newer revision', async () => {
    const rig = createDrainRig()
    const { shadowState, primaryState, tasks, options, logger, rev, gate, expectEntered, failing } =
      rig
    failing.add('rev1')
    const gate1 = gate('rev1')
    const entered1 = expectEntered('rev1')
    const entered2 = expectEntered('rev2')
    const metricGate = createDeferred()
    options.appendMetricImpl = vi.fn(async () => {
      await metricGate.promise
      throw new Error('metric sink unavailable')
    })
    await writeTrackedStocksIfVersion('me', rev(1), null, options)
    const drain = tasks[0]()
    await entered1
    gate1.resolve() // rev1 fails → divergence append starts and blocks on metricGate
    await flushMicrotasks()
    await flushMicrotasks()
    expect(options.appendMetricImpl).toHaveBeenCalledTimes(1)
    await writeTrackedStocksIfVersion('me', rev(2), primaryState.versionToken, options)
    expect(tasks).toHaveLength(1)
    metricGate.resolve() // the append now rejects
    await entered2
    await drain
    expect(shadowState.writes).toEqual(['rev2'])
    expect(shadowState.payload.stocks[0].name).toBe('rev2')
    expect(
      logger.warn.mock.calls.some(([message]) =>
        String(message).includes('failed to append divergence metric')
      )
    ).toBe(true)
    expect(tasks).toHaveLength(1)
  })

  it('Codex R26 (#1125): a conflict whose RETRY succeeds while the slot already moved on — the retry legitimately writes rev1, then the success-branch identity check writes rev2 in the same drain (readVersion ×3, one task)', async () => {
    const rig = createDrainRig()
    const { shadowState, primaryState, tasks, options, vercelBackend, rev } = rig
    const retryGate = createDeferred()
    let seen = 0
    const enteredRetry = createDeferred()
    // the gate only holds the RETRY (second entry) of rev1
    vercelBackend.write.mockImplementation(async (descriptor, payload, expected) => {
      const name = payload.stocks[0].name
      shadowState.attempts.push(name)
      if (name === 'rev1') {
        seen += 1
        if (seen === 1) {
          const error = new Error('version conflict')
          // @ts-ignore
          error.code = 'VERSION_CONFLICT'
          throw error
        }
        enteredRetry.resolve()
        await retryGate.promise
      }
      if ((expected ?? null) !== shadowState.versionToken) {
        const error = new Error('version conflict')
        // @ts-ignore
        error.code = 'VERSION_CONFLICT'
        throw error
      }
      shadowState.payload = payload
      shadowState.versionToken = `s${Number(String(shadowState.versionToken || 's0').slice(1)) + 1}`
      shadowState.writes.push(name)
      return { payload, versionToken: shadowState.versionToken }
    })
    await writeTrackedStocksIfVersion('me', rev(1), null, options)
    const drain = tasks[0]()
    await enteredRetry.promise
    await writeTrackedStocksIfVersion('me', rev(2), primaryState.versionToken, options)
    expect(tasks).toHaveLength(1)
    retryGate.resolve()
    await drain
    expect(shadowState.attempts).toEqual(['rev1', 'rev1', 'rev2'])
    expect(shadowState.writes).toEqual(['rev1', 'rev2'])
    expect(shadowState.payload.stocks[0].name).toBe('rev2')
    expect(vercelBackend.readVersion).toHaveBeenCalledTimes(3)
    expect(options.appendMetricImpl).not.toHaveBeenCalled()
    expect(tasks).toHaveLength(1)
  })

  it('Codex R26 (#1125): two writer PROCESSES on the same key (two module instances) — the shadow can end one revision BEHIND the primary with ZERO write divergence metrics; this is the boundary the jcv-api topology gate exists for, not something the drain detects', async () => {
    process.env.STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS = 'gcs'
    process.env.STORAGE_SHADOW_READ_PORTFOLIO_TRACKED_STOCKS = 'false'
    process.env.STORAGE_SHADOW_WRITE_PORTFOLIO_TRACKED_STOCKS = 'true'
    vi.resetModules()
    const processA = await import('../../api/_lib/tracked-stocks-store.js')
    vi.resetModules()
    const processB = await import('../../api/_lib/tracked-stocks-store.js')
    expect(processA.writeTrackedStocksIfVersion).not.toBe(processB.writeTrackedStocksIfVersion)
    const primaryState = { payload: null, versionToken: null }
    const shadowState = { payload: null, versionToken: null, writes: [] }
    const holdA = createDeferred()
    const gcsBackend = createBackend({
      read: vi.fn(async () => (primaryState.payload ? { ...primaryState } : null)),
      write: vi.fn(async (descriptor, payload) => {
        primaryState.payload = payload
        primaryState.versionToken = String(Number(primaryState.versionToken || 0) + 1)
        return { payload, versionToken: primaryState.versionToken }
      }),
    })
    let rev1Attempts = 0
    const vercelBackend = createBackend({
      readVersion: vi.fn(async () => shadowState.versionToken),
      write: vi.fn(async (descriptor, payload, expected) => {
        const name = payload.stocks[0].name
        // A's FIRST rev1 write is in flight (read s0) while B's rev2 lands
        if (name === 'rev1' && rev1Attempts++ === 0) await holdA.promise
        if ((expected ?? null) !== shadowState.versionToken) {
          const error = new Error('version conflict')
          // @ts-ignore
          error.code = 'VERSION_CONFLICT'
          throw error
        }
        shadowState.payload = payload
        shadowState.versionToken = `s${Number(String(shadowState.versionToken || 's0').slice(1)) + 1}`
        shadowState.writes.push(name)
        return { payload, versionToken: shadowState.versionToken }
      }),
    })
    const tasksA = []
    const tasksB = []
    const base = {
      vercelBackend,
      gcsBackend,
      logger: { warn: vi.fn() },
      appendMetricImpl: vi.fn().mockResolvedValue(undefined),
      mkdirImpl: vi.fn().mockResolvedValue(undefined),
      logDir: '/tmp/test-logs',
    }
    const rev = (n) => ({
      portfolioId: 'me',
      stocks: [{ code: '2330', name: `rev${n}`, type: '股票' }],
    })
    await processA.writeTrackedStocksIfVersion('me', rev(1), null, {
      ...base,
      scheduleBackgroundTask: (task) => tasksA.push(task),
    })
    await processB.writeTrackedStocksIfVersion('me', rev(2), primaryState.versionToken, {
      ...base,
      scheduleBackgroundTask: (task) => tasksB.push(task),
    })
    // each process has its own slot map: BOTH schedule a drain (the per-process guarantee has no cross-process identity)
    expect([tasksA.length, tasksB.length]).toEqual([1, 1])
    const drainA = tasksA[0]()
    await flushMicrotasks()
    await tasksB[0]() // B writes rev2 at s0 → s1
    holdA.resolve() // A's rev1 at s0 conflicts → rereads s1 → retry SUCCEEDS → rev1 overwrites rev2
    await drainA
    expect(shadowState.writes).toEqual(['rev2', 'rev1'])
    expect(primaryState.payload.stocks[0].name).toBe('rev2')
    expect(shadowState.payload.stocks[0].name).toBe('rev1') // one revision behind
    expect(base.appendMetricImpl).not.toHaveBeenCalled() // and no write metric says so
    processA.__resetTrackedStocksShadowDrainsForTests()
    processB.__resetTrackedStocksShadowDrainsForTests()
  })

  it('Codex R20 (#1125): a PRESENT but nullish / blank override field is a caller bug, not "inherit the env" — helper and read path both fail fast and never route to the default primary', async () => {
    process.env.STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS = 'gcs'
    process.env.STORAGE_SHADOW_READ_PORTFOLIO_TRACKED_STOCKS = 'false'
    process.env.STORAGE_SHADOW_WRITE_PORTFOLIO_TRACKED_STOCKS = 'false'
    for (const override of [
      { primary: null },
      { primary: undefined, shadowRead: false },
      { primary: '' },
      { primary: '   ' },
      { shadowRead: null },
      { shadowWrite: undefined },
    ]) {
      expect(() => getTrackedStocksStorageMode(override), JSON.stringify(override)).toThrow(
        /is present but empty — omit the field to inherit the env policy/u
      )
    }
    // absent fields inherit: the env primary (gcs) survives a partial override
    expect(getTrackedStocksStorageMode({ shadowRead: false })).toEqual({
      primary: 'gcs',
      shadowRead: false,
      shadowWrite: false,
    })
    const vercelBackend = createBackend()
    const gcsBackend = createBackend({
      read: vi
        .fn()
        .mockResolvedValue({ payload: { portfolioId: 'me', stocks: [] }, versionToken: '1' }),
    })
    await expect(
      readTrackedStocks('me', {
        vercelBackend,
        gcsBackend,
        storagePolicyOverride: { primary: undefined, shadowRead: false },
      })
    ).rejects.toThrow(/storagePolicyOverride\.primary is present but empty/u)
    expect(vercelBackend.read).not.toHaveBeenCalled()
    expect(gcsBackend.read).not.toHaveBeenCalled()
    await expect(
      writeTrackedStocksIfVersion('me', { portfolioId: 'me', stocks: [] }, null, {
        vercelBackend,
        gcsBackend,
        storagePolicyOverride: { primary: '' },
      })
    ).rejects.toThrow(/storagePolicyOverride\.primary is present but empty/u)
    expect(vercelBackend.write).not.toHaveBeenCalled()
    expect(gcsBackend.write).not.toHaveBeenCalled()
  })

  it('merges helper overrides with env policy and still fails fast on invalid env', () => {
    process.env.STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS = 'vercel'
    process.env.STORAGE_SHADOW_READ_PORTFOLIO_TRACKED_STOCKS = 'true'
    process.env.STORAGE_SHADOW_WRITE_PORTFOLIO_TRACKED_STOCKS = 'true'

    expect(getTrackedStocksStorageMode('gcs')).toEqual({
      primary: 'gcs',
      shadowRead: true,
      shadowWrite: true,
    })
    expect(
      getTrackedStocksStorageMode({
        shadowWrite: false,
      })
    ).toEqual({
      primary: 'vercel',
      shadowRead: true,
      shadowWrite: false,
    })

    process.env.STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS = 'vercell'
    expect(() => getTrackedStocksStorageMode()).toThrow(
      /STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS must be "vercel" or "gcs"/
    )
  })

  it('records shadow-read divergence without changing the primary read result', async () => {
    const vercelBackend = createBackend({
      read: vi.fn().mockResolvedValue({
        payload: {
          portfolioId: 'me',
          stocks: [{ code: '2330', name: '台積電', type: '股票' }],
        },
        versionToken: 'etag-1',
      }),
    })
    const gcsBackend = createBackend({
      read: vi.fn().mockResolvedValue({
        payload: {
          portfolioId: 'me',
          stocks: [{ code: '2454', name: '聯發科', type: '股票' }],
        },
        versionToken: '123',
      }),
    })
    const appendMetricImpl = vi.fn().mockResolvedValue(undefined)
    const mkdirImpl = vi.fn().mockResolvedValue(undefined)
    const logger = { warn: vi.fn() }
    let backgroundPromise = Promise.resolve()

    const result = await readTrackedStocks('me', {
      storagePolicyOverride: {
        primary: 'vercel',
        shadowRead: true,
        shadowWrite: false,
      },
      vercelBackend,
      gcsBackend,
      appendMetricImpl,
      mkdirImpl,
      logDir: '/tmp/test-logs',
      logger,
      now: new Date('2026-04-25T01:02:03.000Z'),
      scheduleBackgroundTask(task) {
        backgroundPromise = Promise.resolve().then(task)
      },
    })

    await backgroundPromise

    expect(result).toEqual({
      payload: {
        portfolioId: 'me',
        stocks: [{ code: '2330', name: '台積電', type: '股票' }],
      },
      versionToken: 'etag-1',
    })
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('shadow read divergence for tracked-stocks/me/latest.json')
    )
    expect(appendMetricImpl).toHaveBeenCalledTimes(1)

    const [, payload] = appendMetricImpl.mock.calls[0]
    expect(JSON.parse(payload.trim())).toMatchObject({
      keyspace: 'portfolio.tracked-stocks',
      key: 'tracked-stocks/me/latest.json',
      primary: 'vercel',
      shadow: 'gcs',
      op: 'read',
      result: 'mismatch',
      versionResult: 'payload-mismatch',
    })
  })

  it('does not block the primary CAS result on a slow shadow write', async () => {
    const deferredShadowReadVersion = createDeferred()
    const vercelBackend = createBackend({
      write: vi.fn().mockResolvedValue({
        versionToken: 'etag-2',
      }),
    })
    const gcsBackend = createBackend({
      readVersion: vi.fn().mockReturnValue(deferredShadowReadVersion.promise),
      write: vi.fn().mockResolvedValue({
        versionToken: '124',
      }),
    })
    let backgroundPromise = Promise.resolve()

    const resultPromise = writeTrackedStocksIfVersion(
      'me',
      {
        portfolioId: 'me',
        stocks: [{ code: '2454', name: '聯發科', type: '股票' }],
      },
      'etag-1',
      {
        storagePolicyOverride: {
          primary: 'vercel',
          shadowRead: false,
          shadowWrite: true,
        },
        vercelBackend,
        gcsBackend,
        logger: { warn: vi.fn() },
        appendMetricImpl: vi.fn().mockResolvedValue(undefined),
        mkdirImpl: vi.fn().mockResolvedValue(undefined),
        logDir: '/tmp/test-logs',
        scheduleBackgroundTask(task) {
          backgroundPromise = Promise.resolve().then(task)
        },
      }
    )

    let settled = false
    resultPromise.then(() => {
      settled = true
    })

    await flushMicrotasks()

    expect(settled).toBe(true)
    await expect(resultPromise).resolves.toMatchObject({
      versionToken: 'etag-2',
    })

    deferredShadowReadVersion.resolve('123')
    await backgroundPromise

    expect(vercelBackend.write).toHaveBeenCalledTimes(1)
    expect(gcsBackend.readVersion).toHaveBeenCalledTimes(1)
    expect(gcsBackend.write).toHaveBeenCalledTimes(1)
  })

  it('reconciles one shadow version conflict so the secondary converges to the latest primary payload', async () => {
    const primaryState = {
      versionToken: '10',
      payload: {
        portfolioId: 'me',
        stocks: [{ code: '2330', name: '台積電', type: '股票' }],
      },
    }
    const shadowState = {
      versionToken: 'etag-10',
      payload: {
        portfolioId: 'me',
        stocks: [{ code: '2330', name: '台積電', type: '股票' }],
      },
    }
    const shadowVersionReads = ['etag-10', 'etag-10', 'etag-11']
    const vercelBackend = createBackend({
      readVersion: vi
        .fn()
        .mockImplementation(async () => shadowVersionReads.shift() || shadowState.versionToken),
      write: vi.fn().mockImplementation(async (_descriptor, payload, expectedVersionToken) => {
        if ((expectedVersionToken || null) !== shadowState.versionToken) {
          throw Object.assign(new Error('shadow conflict'), {
            code: 'VERSION_CONFLICT',
          })
        }

        shadowState.payload = payload
        shadowState.versionToken = `etag-${Number(shadowState.versionToken.split('-')[1]) + 1}`
        return {
          versionToken: shadowState.versionToken,
        }
      }),
    })
    const gcsBackend = createBackend({
      read: vi.fn().mockImplementation(async () => ({
        payload: primaryState.payload,
        versionToken: primaryState.versionToken,
      })),
      write: vi.fn().mockImplementation(async (_descriptor, nextPayload, expectedVersionToken) => {
        expect(expectedVersionToken).toBe(primaryState.versionToken)
        primaryState.payload = nextPayload
        primaryState.versionToken = `${Number(primaryState.versionToken) + 1}`
        return {
          payload: nextPayload,
          versionToken: primaryState.versionToken,
        }
      }),
    })
    const appendMetricImpl = vi.fn().mockResolvedValue(undefined)
    const logger = { warn: vi.fn() }
    let backgroundPromise = Promise.resolve()

    await writeTrackedStocksIfVersion(
      'me',
      {
        portfolioId: 'me',
        stocks: [
          { code: '2330', name: '台積電', type: '股票' },
          { code: '2317', name: '鴻海', type: '股票' },
        ],
      },
      '10',
      {
        storagePolicyOverride: {
          primary: 'gcs',
          shadowRead: false,
          shadowWrite: true,
        },
        vercelBackend,
        gcsBackend,
        logger,
        appendMetricImpl,
        mkdirImpl: vi.fn().mockResolvedValue(undefined),
        logDir: '/tmp/test-logs',
        scheduleBackgroundTask(task) {
          backgroundPromise = Promise.resolve().then(task)
        },
      }
    )
    await backgroundPromise

    await writeTrackedStocksIfVersion(
      'me',
      {
        portfolioId: 'me',
        stocks: [
          { code: '2330', name: '台積電', type: '股票' },
          { code: '2317', name: '鴻海', type: '股票' },
          { code: '2454', name: '聯發科', type: '股票' },
        ],
      },
      '11',
      {
        storagePolicyOverride: {
          primary: 'gcs',
          shadowRead: false,
          shadowWrite: true,
        },
        vercelBackend,
        gcsBackend,
        logger,
        appendMetricImpl,
        mkdirImpl: vi.fn().mockResolvedValue(undefined),
        logDir: '/tmp/test-logs',
        scheduleBackgroundTask(task) {
          backgroundPromise = Promise.resolve().then(task)
        },
      }
    )
    await backgroundPromise

    expect(primaryState).toEqual({
      versionToken: '12',
      payload: {
        portfolioId: 'me',
        stocks: [
          { code: '2330', name: '台積電', type: '股票' },
          { code: '2317', name: '鴻海', type: '股票' },
          { code: '2454', name: '聯發科', type: '股票' },
        ],
      },
    })
    expect(shadowState).toEqual({
      versionToken: 'etag-12',
      payload: {
        portfolioId: 'me',
        stocks: [
          { code: '2330', name: '台積電', type: '股票' },
          { code: '2317', name: '鴻海', type: '股票' },
          { code: '2454', name: '聯發科', type: '股票' },
        ],
      },
    })
    expect(gcsBackend.read).toHaveBeenCalledTimes(0) // the drain never reads the primary (Codex R22)
    expect(vercelBackend.readVersion).toHaveBeenCalledTimes(3)
    expect(vercelBackend.write).toHaveBeenCalledTimes(3)
    expect(logger.warn).not.toHaveBeenCalled()
    expect(appendMetricImpl).not.toHaveBeenCalled()
  })

  it('does not let an older shadow reconcile overwrite a newer primary payload', async () => {
    const primaryState = {
      versionToken: '10',
      payload: {
        portfolioId: 'me',
        stocks: [{ code: '2330', name: '台積電', type: '股票' }],
      },
    }
    const shadowState = {
      versionToken: 'etag-10',
      payload: {
        portfolioId: 'me',
        stocks: [{ code: '2330', name: '台積電', type: '股票' }],
      },
    }
    const staleShadowWriteStarted = createDeferred()
    const releaseStaleShadowWrite = createDeferred()
    const backgroundPromises = []
    const vercelBackend = createBackend({
      readVersion: vi.fn().mockImplementation(async () => shadowState.versionToken),
      write: vi.fn().mockImplementation(async (_descriptor, nextPayload, expectedVersionToken) => {
        const stockCodes = nextPayload.stocks.map((stock) => stock.code).join(',')
        if (stockCodes === '2330,2317' && expectedVersionToken === 'etag-10') {
          staleShadowWriteStarted.resolve()
          await releaseStaleShadowWrite.promise
        }

        if ((expectedVersionToken || null) !== shadowState.versionToken) {
          throw Object.assign(new Error('shadow conflict'), {
            code: 'VERSION_CONFLICT',
          })
        }

        shadowState.payload = nextPayload
        shadowState.versionToken = `etag-${Number(shadowState.versionToken.split('-')[1]) + 1}`
        return {
          payload: nextPayload,
          versionToken: shadowState.versionToken,
        }
      }),
    })
    const gcsBackend = createBackend({
      read: vi.fn().mockImplementation(async () => ({
        payload: primaryState.payload,
        versionToken: primaryState.versionToken,
      })),
      write: vi.fn().mockImplementation(async (_descriptor, nextPayload, expectedVersionToken) => {
        expect(expectedVersionToken).toBe(primaryState.versionToken)
        primaryState.payload = nextPayload
        primaryState.versionToken = `${Number(primaryState.versionToken) + 1}`
        return {
          payload: nextPayload,
          versionToken: primaryState.versionToken,
        }
      }),
    })
    const appendMetricImpl = vi.fn().mockResolvedValue(undefined)
    const logger = { warn: vi.fn() }

    await writeTrackedStocksIfVersion(
      'me',
      {
        portfolioId: 'me',
        stocks: [
          { code: '2330', name: '台積電', type: '股票' },
          { code: '2317', name: '鴻海', type: '股票' },
        ],
      },
      '10',
      {
        storagePolicyOverride: {
          primary: 'gcs',
          shadowRead: false,
          shadowWrite: true,
        },
        vercelBackend,
        gcsBackend,
        logger,
        appendMetricImpl,
        mkdirImpl: vi.fn().mockResolvedValue(undefined),
        logDir: '/tmp/test-logs',
        scheduleBackgroundTask(task) {
          backgroundPromises.push(Promise.resolve().then(task))
        },
      }
    )

    await staleShadowWriteStarted.promise

    await writeTrackedStocksIfVersion(
      'me',
      {
        portfolioId: 'me',
        stocks: [
          { code: '2330', name: '台積電', type: '股票' },
          { code: '2317', name: '鴻海', type: '股票' },
          { code: '2454', name: '聯發科', type: '股票' },
        ],
      },
      '11',
      {
        storagePolicyOverride: {
          primary: 'gcs',
          shadowRead: false,
          shadowWrite: true,
        },
        vercelBackend,
        gcsBackend,
        logger,
        appendMetricImpl,
        mkdirImpl: vi.fn().mockResolvedValue(undefined),
        logDir: '/tmp/test-logs',
        scheduleBackgroundTask(task) {
          backgroundPromises.push(Promise.resolve().then(task))
        },
      }
    )

    // Codex R22: the second primary success only replaced the drain slot — no second task
    expect(backgroundPromises).toHaveLength(1)
    releaseStaleShadowWrite.resolve()
    await backgroundPromises[0]

    expect(primaryState).toEqual({
      versionToken: '12',
      payload: {
        portfolioId: 'me',
        stocks: [
          { code: '2330', name: '台積電', type: '股票' },
          { code: '2317', name: '鴻海', type: '股票' },
          { code: '2454', name: '聯發科', type: '股票' },
        ],
      },
    })
    expect(shadowState).toEqual({
      versionToken: 'etag-12',
      payload: {
        portfolioId: 'me',
        stocks: [
          { code: '2330', name: '台積電', type: '股票' },
          { code: '2317', name: '鴻海', type: '股票' },
          { code: '2454', name: '聯發科', type: '股票' },
        ],
      },
    })
    expect(gcsBackend.read).toHaveBeenCalledTimes(0) // the drain never reads the primary (Codex R22)
    // one drain: stale write (rev1, token read 1), then the loop writes rev2 (token read 2)
    // — no conflict retry any more (Codex R22)
    expect(vercelBackend.readVersion).toHaveBeenCalledTimes(2)
    expect(vercelBackend.write).toHaveBeenCalledTimes(2) // stale rev1 write, then the drain's rev2 write (Codex R22)
    expect(logger.warn).not.toHaveBeenCalled()
    expect(appendMetricImpl).not.toHaveBeenCalled()
  })

  it('propagates version conflicts from the primary CAS write', async () => {
    const conflict = Object.assign(new Error('precondition failed'), {
      code: 'VERSION_CONFLICT',
    })
    const gcsBackend = createBackend({
      write: vi.fn().mockRejectedValue(conflict),
    })

    await expect(
      writeTrackedStocksIfVersion(
        'me',
        {
          portfolioId: 'me',
          stocks: [{ code: '2454', name: '聯發科', type: '股票' }],
        },
        '123',
        {
          storagePolicyOverride: {
            primary: 'gcs',
            shadowRead: false,
            shadowWrite: false,
          },
          vercelBackend: createBackend(),
          gcsBackend,
        }
      )
    ).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
    })
  })

  it('retries in the caller after a first CAS conflict and succeeds on the second write', async () => {
    vi.resetModules()

    const readTrackedStocksMock = vi
      .fn()
      .mockResolvedValueOnce({
        payload: {
          portfolioId: 'me',
          stocks: [{ code: '2330', name: '台積電', type: '股票' }],
        },
        versionToken: 'v1',
      })
      .mockResolvedValueOnce({
        payload: {
          portfolioId: 'me',
          stocks: [
            { code: '2330', name: '台積電', type: '股票' },
            { code: '2317', name: '鴻海', type: '股票' },
          ],
        },
        versionToken: 'v2',
      })
    const writeTrackedStocksIfVersionMock = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('conflict'), {
          code: 'VERSION_CONFLICT',
        })
      )
      .mockResolvedValueOnce({
        versionToken: 'v3',
      })

    vi.doMock('../../api/_lib/tracked-stocks-store.js', () => ({
      readTrackedStocks: readTrackedStocksMock,
      writeTrackedStocksIfVersion: writeTrackedStocksIfVersionMock,
    }))

    const { default: handler } = await import('../../api/tracked-stocks.js')
    const res = createMockResponse()

    await handler(
      {
        method: 'POST',
        headers: {
          cookie: encodeClaimCookie({ userId: 'xiaokui', role: 'user' }),
          host: 'localhost:3002',
        },
        body: {
          portfolioId: 'me',
          stocks: [{ code: '2454', name: '聯發科', type: '股票' }],
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(readTrackedStocksMock).toHaveBeenCalledTimes(2)
    expect(writeTrackedStocksIfVersionMock).toHaveBeenCalledTimes(2)
    expect(writeTrackedStocksIfVersionMock.mock.calls[0][2]).toBe('v1')
    expect(writeTrackedStocksIfVersionMock.mock.calls[1][2]).toBe('v2')
    expect(writeTrackedStocksIfVersionMock.mock.calls[1][1]).toMatchObject({
      portfolioId: 'me',
      stocks: expect.arrayContaining([
        { code: '2330', name: '台積電', type: '股票' },
        { code: '2317', name: '鴻海', type: '股票' },
        { code: '2454', name: '聯發科', type: '股票' },
      ]),
    })
  })

  it('returns 500 after exhausting tracked-stocks CAS retries', async () => {
    vi.resetModules()

    const readTrackedStocksMock = vi
      .fn()
      .mockResolvedValueOnce({
        payload: { portfolioId: 'me', stocks: [] },
        versionToken: 'v1',
      })
      .mockResolvedValueOnce({
        payload: { portfolioId: 'me', stocks: [] },
        versionToken: 'v2',
      })
      .mockResolvedValueOnce({
        payload: { portfolioId: 'me', stocks: [] },
        versionToken: 'v3',
      })
    const writeTrackedStocksIfVersionMock = vi.fn().mockRejectedValue(
      Object.assign(new Error('conflict-after-retries'), {
        code: 'VERSION_CONFLICT',
      })
    )

    vi.doMock('../../api/_lib/tracked-stocks-store.js', () => ({
      readTrackedStocks: readTrackedStocksMock,
      writeTrackedStocksIfVersion: writeTrackedStocksIfVersionMock,
    }))

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const { default: handler } = await import('../../api/tracked-stocks.js')
      const res = createMockResponse()

      await handler(
        {
          method: 'POST',
          headers: {
            cookie: encodeClaimCookie({ userId: 'xiaokui', role: 'user' }),
            host: 'localhost:3002',
          },
          body: {
            portfolioId: 'me',
            stocks: [{ code: '2454', name: '聯發科', type: '股票' }],
          },
        },
        res
      )

      expect(res.statusCode).toBe(500)
      expect(res.payload).toEqual({
        error: 'conflict-after-retries',
      })
      expect(readTrackedStocksMock).toHaveBeenCalledTimes(3)
      expect(writeTrackedStocksIfVersionMock).toHaveBeenCalledTimes(3)
    } finally {
      warnSpy.mockRestore()
      errorSpy.mockRestore()
    }
  })

  // GCS-billing-absent workaround: STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS=local must write+read
  // on the VM filesystem (PR audit 2026-06-15 — previously this threw at config parse → 500).
  describe('local backend (GCS-absent workaround)', () => {
    let tmpDir
    beforeEach(async () => {
      const fs = await import('node:fs/promises')
      const os = await import('node:os')
      const nodePath = await import('node:path')
      tmpDir = await fs.mkdtemp(nodePath.join(os.tmpdir(), 'tracked-stocks-local-'))
      process.env.STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS = 'local'
      process.env.STORAGE_LOCAL_DATA_DIR = tmpDir
    })
    afterEach(async () => {
      delete process.env.STORAGE_LOCAL_DATA_DIR
      if (tmpDir) {
        const fs = await import('node:fs/promises')
        await fs.rm(tmpDir, { recursive: true, force: true })
      }
    })

    it('config no longer throws for primary=local (was the 500 root cause)', () => {
      expect(() => getTrackedStocksStorageMode()).not.toThrow()
      expect(getTrackedStocksStorageMode()).toMatchObject({ primary: 'local' })
    })

    it('writes then reads back the same payload with a stable version token', async () => {
      const payload = {
        portfolioId: 'me',
        stocks: [{ code: '2330', name: '台積電', type: '股票' }],
      }
      const writeResult = await writeTrackedStocksIfVersion('me', payload, null)
      expect(writeResult.versionToken).toMatch(/^local:/)

      const readBack = await readTrackedStocks('me')
      expect(readBack.payload).toEqual(payload)
      // The token returned by write must equal what a fresh read computes (CAS round-trip).
      expect(readBack.versionToken).toBe(writeResult.versionToken)

      // No Vercel/GCS calls happened on the local path.
      expect(blobHead).not.toHaveBeenCalled()
      expect(blobPut).not.toHaveBeenCalled()
    })

    it('rejects a write with a stale expected version (compare-and-swap)', async () => {
      await writeTrackedStocksIfVersion('me', { portfolioId: 'me', stocks: [] }, null)
      await expect(
        writeTrackedStocksIfVersion('me', { portfolioId: 'me', stocks: [] }, 'local:stale-hash')
      ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
    })

    it('returns null for an absent portfolio (read miss, not an error)', async () => {
      expect(await readTrackedStocks('nobody')).toBeNull()
    })

    it('loads the local owner universe before checking stale Blob inventory', async () => {
      await writeTrackedStocksIfVersion(
        'me',
        {
          portfolioId: 'me',
          stocks: [
            { code: '2330', name: '台積電', type: '股票' },
            { code: '2454', name: '聯發科', type: '股票' },
          ],
          lastSyncedAt: '2026-06-15T08:00:00.000Z',
        },
        null
      )
      blobList.mockRejectedValue(new Error('blob inventory should not be read'))

      const { loadTrackedStocksWithFallback } = await import('../../api/_lib/tracked-stocks.js')
      const result = await loadTrackedStocksWithFallback({
        token: 'blob-token',
        listImpl: blobList,
        fetchImpl: vi.fn(),
        logger: { warn: vi.fn() },
      })

      expect(result.source).toBe('local-live-sync')
      expect(result.activePortfolioIds).toEqual(['me'])
      expect(result.trackedStocks.map((stock) => stock.code)).toEqual(['2330', '2454'])
      expect(blobList).not.toHaveBeenCalled()
    })
  })
})
