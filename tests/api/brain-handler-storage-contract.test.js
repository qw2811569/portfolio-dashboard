// @ts-check
// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({
  backupHoldingsBeforeWrite: vi.fn(),
  backupPersistentStateBeforeWrite: vi.fn(),
  deleteStoredAnalysisHistoryReport: vi.fn(),
  hasHoldingsBackupForPortfolio: vi.fn(async () => false),
  isHoldingsRemoteAuthorityMisconfigured: vi.fn(() => false),
  readBrainObjectWithMeta: vi.fn(),
  readBrainWithMeta: vi.fn(),
  readHoldingsTradeReceipts: vi.fn(async () => []),
  appendHoldingsTradeReceipt: vi.fn(async () => ({ ok: true })),
  readPortfolioHoldingsWithVersion: vi.fn(),
  readRecentAnalysisHistoryWithMeta: vi.fn(),
  saveAnalysisHistoryReport: vi.fn(),
  writeBrain: vi.fn(),
  writeBrainObject: vi.fn(),
  writePortfolioHoldingsIfVersion: vi.fn(),
}))

vi.mock('../../api/_lib/analysis-history.js', () => ({
  deleteStoredAnalysisHistoryReport: store.deleteStoredAnalysisHistoryReport,
  readRecentAnalysisHistoryWithMeta: store.readRecentAnalysisHistoryWithMeta,
  saveAnalysisHistoryReport: store.saveAnalysisHistoryReport,
}))

vi.mock('../../api/_lib/brain-store.js', () => ({
  LEGACY_EVENTS_KEY: 'events.json',
  LEGACY_HOLDINGS_KEY: 'holdings.json',
  STRATEGY_BRAIN_KEY: 'strategy-brain.json',
  PORTFOLIO_HOLDINGS_AUTHORITY_SOURCE: 'remote',
  backupHoldingsBeforeWrite: store.backupHoldingsBeforeWrite,
  backupPersistentStateBeforeWrite: store.backupPersistentStateBeforeWrite,
  hasHoldingsBackupForPortfolio: store.hasHoldingsBackupForPortfolio,
  isHoldingsRemoteAuthorityMisconfigured: store.isHoldingsRemoteAuthorityMisconfigured,
  readBrainObjectWithMeta: store.readBrainObjectWithMeta,
  readBrainWithMeta: store.readBrainWithMeta,
  readHoldingsTradeReceipts: store.readHoldingsTradeReceipts,
  appendHoldingsTradeReceipt: store.appendHoldingsTradeReceipt,
  readPortfolioHoldingsWithVersion: store.readPortfolioHoldingsWithVersion,
  writeBrain: store.writeBrain,
  writeBrainObject: store.writeBrainObject,
  writePortfolioHoldingsIfVersion: store.writePortfolioHoldingsIfVersion,
}))

const { default: handler } = await import('../../api/brain.js')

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

async function callGet(action) {
  const res = createMockResponse()
  await handler({ method: 'GET', query: { action } }, res)
  return res
}

async function callPost(body) {
  const res = createMockResponse()
  await handler({ method: 'POST', body }, res)
  return res
}

function cleanMissMeta(overrides = {}) {
  return {
    source: 'remote-miss',
    degraded: false,
    degradedReason: null,
    cacheUpdatedAt: null,
    remoteGeneration: null,
    writable: true,
    ...overrides,
  }
}

function degradedMeta(overrides = {}) {
  return {
    source: 'local-cache',
    degraded: true,
    degradedReason: 'transient',
    cacheUpdatedAt: null,
    remoteGeneration: null,
    writable: false,
    ...overrides,
  }
}

function goodMeta(overrides = {}) {
  return {
    source: 'remote',
    degraded: false,
    degradedReason: null,
    cacheUpdatedAt: '2026-06-16T01:02:03.000Z',
    remoteGeneration: '7',
    writable: true,
    ...overrides,
  }
}

const READ_ACTIONS = [
  {
    name: 'GET brain',
    field: 'brain',
    empty: expect.objectContaining({ version: 4 }),
    payload: { version: 9, rules: [{ id: 'r1' }] },
    call: () => callGet('brain'),
    setup({ payload, meta }) {
      store.readBrainWithMeta.mockResolvedValue({ payload, meta })
    },
  },
  {
    name: 'GET history',
    field: 'history',
    empty: [],
    payload: [{ id: 1, date: '2026/06/16' }],
    call: () => callGet('history'),
    setup({ payload, meta }) {
      store.readRecentAnalysisHistoryWithMeta.mockResolvedValue({ history: payload, storage: meta })
    },
  },
  {
    name: 'POST load-events',
    field: 'events',
    empty: [],
    payload: [{ id: 'event-1' }],
    call: () => callPost({ action: 'load-events' }),
    setup({ payload, meta }) {
      store.readBrainObjectWithMeta.mockResolvedValue({ payload, meta })
    },
  },
  {
    name: 'POST load-holdings',
    field: 'holdings',
    empty: [],
    payload: [{ code: '2330', qty: 1 }],
    call: () => callPost({ action: 'load-holdings' }),
    setup({ payload, meta }) {
      store.readBrainObjectWithMeta.mockResolvedValue({ payload, meta })
    },
  },
]

describe('api/brain storage read contract', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    store.isHoldingsRemoteAuthorityMisconfigured.mockReturnValue(false)
    store.readHoldingsTradeReceipts.mockResolvedValue([])
    store.appendHoldingsTradeReceipt.mockResolvedValue({ ok: true })
    store.backupHoldingsBeforeWrite.mockResolvedValue({ ok: true })
    store.writeBrainObject.mockResolvedValue({ ok: true })
    store.writePortfolioHoldingsIfVersion.mockResolvedValue({ versionToken: '8' })
  })

  // These cases are handler mapper unit tests: given meta X, return response Y.
  // Real analysis-history producer marker coverage lives in analysis-history-real-producer.test.js.
  it.each(READ_ACTIONS)(
    '$name clean miss returns only that action empty shape',
    async (testCase) => {
      testCase.setup({ payload: null, meta: cleanMissMeta() })

      const res = await testCase.call()

      expect(res.statusCode).toBe(200)
      const expectedPayload = {
        [testCase.field]: testCase.empty,
      }
      if (testCase.field === 'holdings') {
        expectedPayload.version = null
        expectedPayload.tradeReceipts = []
      }
      expect(res.payload).toEqual(expectedPayload)
      for (const field of ['brain', 'history', 'events', 'holdings']) {
        if (field !== testCase.field) expect(res.payload).not.toHaveProperty(field)
      }
    }
  )

  it.each(READ_ACTIONS)(
    '$name degraded last-known returns payload with marker',
    async (testCase) => {
      testCase.setup({
        payload: testCase.payload,
        meta: degradedMeta({
          cacheUpdatedAt: '2026-06-16T01:02:03.000Z',
          remoteGeneration: '9',
        }),
      })

      const res = await testCase.call()

      expect(res.statusCode).toBe(200)
      expect(res.payload).toMatchObject({
        [testCase.field]: testCase.payload,
        degraded: true,
        storage: {
          source: 'local-cache',
          degraded: true,
          degradedReason: 'transient',
          cacheUpdatedAt: '2026-06-16T01:02:03.000Z',
          remoteGeneration: '9',
          writable: false,
          lastKnown: true,
        },
      })
      if (testCase.field === 'holdings') expect(res.payload.version).toBeNull()
    }
  )

  it('POST load-holdings clean hit exposes the remote generation as an opaque string', async () => {
    store.readBrainObjectWithMeta.mockResolvedValue({
      payload: [{ code: '2330', qty: 1 }],
      meta: goodMeta({ remoteGeneration: 7000000000000001n }),
    })

    const res = await callPost({ action: 'load-holdings' })

    expect(res.statusCode).toBe(200)
    expect(res.payload).toEqual({
      holdings: [{ code: '2330', qty: 1 }],
      version: '7000000000000001',
      tradeReceipts: [],
    })
  })

  it('POST load-holdings still returns 200 with tradeReceipts null when reading receipts throws', async () => {
    store.readBrainObjectWithMeta.mockResolvedValue({
      payload: [{ code: '2330', qty: 1 }],
      meta: goodMeta({ remoteGeneration: 7000000000000001n }),
    })
    store.readHoldingsTradeReceipts.mockRejectedValueOnce(new Error('receipt read failed'))

    const res = await callPost({ action: 'load-holdings' })

    expect(res.statusCode).toBe(200)
    expect(res.payload).toEqual({
      holdings: [{ code: '2330', qty: 1 }],
      version: '7000000000000001',
      tradeReceipts: null,
    })
  })

  it.each(READ_ACTIONS)('$name degraded without cache fails closed', async (testCase) => {
    testCase.setup({ payload: null, meta: degradedMeta() })

    const res = await testCase.call()

    expect(res.statusCode).toBe(503)
    expect(res.payload).toMatchObject({
      ok: false,
      error: 'storage-unavailable',
      degraded: true,
      storage: {
        source: 'local-cache',
        degraded: true,
        writable: false,
        lastKnown: false,
      },
    })
    expect(res.payload).not.toHaveProperty(testCase.field)
  })

  it.each(READ_ACTIONS)(
    '$name remote miss with sidecar evidence fails closed',
    async (testCase) => {
      testCase.setup({
        payload: null,
        meta: cleanMissMeta({
          cacheUpdatedAt: '2026-06-15T01:02:03.000Z',
          remoteGeneration: '4',
        }),
      })

      const res = await testCase.call()

      expect(res.statusCode).toBe(503)
      expect(res.payload).toMatchObject({
        ok: false,
        error: 'storage-unavailable',
        degraded: true,
        storage: {
          source: 'remote-miss',
          degraded: true,
          degradedReason: 'remote-miss-with-sidecar',
          cacheUpdatedAt: '2026-06-15T01:02:03.000Z',
          remoteGeneration: '4',
          writable: false,
          lastKnown: false,
        },
      })
    }
  )

  it.each([
    {
      name: 'clean miss',
      brain: { payload: null, meta: cleanMissMeta() },
      history: { history: [], storage: cleanMissMeta() },
      status: 200,
      assert(res) {
        expect(res.payload.brain).toEqual(expect.objectContaining({ version: 4 }))
        expect(res.payload.history).toEqual([])
        expect(res.payload.brainStorage).toMatchObject({ source: 'remote-miss', degraded: false })
        expect(res.payload.historyStorage).toMatchObject({ source: 'remote-miss', degraded: false })
      },
    },
    {
      name: 'degraded last-known',
      brain: { payload: { version: 10 }, meta: degradedMeta() },
      history: { history: [{ id: 2 }], storage: degradedMeta() },
      status: 200,
      assert(res) {
        expect(res.payload).toMatchObject({
          brain: { version: 10 },
          history: [{ id: 2 }],
          degraded: true,
          brainStorage: { degraded: true, lastKnown: true },
          historyStorage: { degraded: true, lastKnown: true },
        })
      },
    },
    {
      name: 'degraded no cache',
      brain: { payload: null, meta: degradedMeta() },
      history: { history: null, storage: degradedMeta() },
      status: 503,
      assert(res) {
        expect(res.payload).toMatchObject({
          ok: false,
          error: 'storage-unavailable',
          brain: null,
          history: null,
          brainStorage: { degraded: true, lastKnown: false },
          historyStorage: { degraded: true, lastKnown: false },
        })
      },
    },
    {
      name: 'remote miss with sidecar',
      brain: {
        payload: null,
        meta: cleanMissMeta({ remoteGeneration: '3', cacheUpdatedAt: '2026-06-16T00:00:00.000Z' }),
      },
      history: {
        history: null,
        storage: cleanMissMeta({
          remoteGeneration: '4',
          cacheUpdatedAt: '2026-06-16T00:00:00.000Z',
        }),
      },
      status: 503,
      assert(res) {
        expect(res.payload).toMatchObject({
          ok: false,
          error: 'storage-unavailable',
          brainStorage: { source: 'remote-miss', degraded: true },
          historyStorage: { source: 'remote-miss', degraded: true },
        })
      },
    },
  ])('GET all handles $name without fabricated partial empties', async (testCase) => {
    store.readBrainWithMeta.mockResolvedValue(testCase.brain)
    store.readRecentAnalysisHistoryWithMeta.mockResolvedValue(testCase.history)

    const res = await callGet('all')

    expect(res.statusCode).toBe(testCase.status)
    testCase.assert(res)
  })

  it('GET all returns partial success when one branch is unavailable', async () => {
    store.readBrainWithMeta.mockResolvedValue({ payload: null, meta: degradedMeta() })
    store.readRecentAnalysisHistoryWithMeta.mockResolvedValue({
      history: [{ id: 7, date: '2026/06/16' }],
      storage: goodMeta(),
    })

    const res = await callGet('all')

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      brain: null,
      history: [{ id: 7, date: '2026/06/16' }],
      degraded: true,
      brainStorage: { degraded: true, lastKnown: false },
      historyStorage: { source: 'remote', degraded: false },
    })
    expect(res.payload.brain).not.toEqual(expect.objectContaining({ version: 4 }))
  })
})

describe('api/brain save-holdings guard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    store.isHoldingsRemoteAuthorityMisconfigured.mockReturnValue(false)
    store.readHoldingsTradeReceipts.mockResolvedValue([])
    store.appendHoldingsTradeReceipt.mockResolvedValue({ ok: true })
    store.backupHoldingsBeforeWrite.mockResolvedValue({ ok: true })
    store.writeBrainObject.mockResolvedValue({ ok: true })
    store.writePortfolioHoldingsIfVersion.mockResolvedValue({ versionToken: '8' })
  })

  it('fails closed before read, backup, or write when a stale cached client omits expectedVersion', async () => {
    const res = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 2 }],
      confirmEmpty: true,
      confirmOverwrite: true,
    })

    expect(res.statusCode).toBe(428)
    expect(res.payload).toEqual({ error: 'version-required' })
    expect(store.readBrainObjectWithMeta).not.toHaveBeenCalled()
    expect(store.backupHoldingsBeforeWrite).not.toHaveBeenCalled()
    expect(store.writePortfolioHoldingsIfVersion).not.toHaveBeenCalled()
    expect(store.writeBrainObject).not.toHaveBeenCalled()
  })

  it('CAS save with matching expectedVersion returns the new opaque version', async () => {
    store.readBrainObjectWithMeta.mockResolvedValue({
      payload: [{ code: '2330', qty: 1 }],
      meta: goodMeta({ remoteGeneration: '7' }),
    })
    store.writePortfolioHoldingsIfVersion.mockResolvedValue({ versionToken: '8' })

    const res = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 2 }],
      expectedVersion: '7',
    })

    expect(res.statusCode).toBe(200)
    expect(res.payload).toEqual({ ok: true, version: '8' })
    expect(store.backupHoldingsBeforeWrite).toHaveBeenCalledTimes(1)
    expect(store.writePortfolioHoldingsIfVersion).toHaveBeenCalledWith(
      [{ code: '2330', qty: 2 }],
      '7'
    )
    expect(store.writeBrainObject).not.toHaveBeenCalled()
  })

  it('CAS create treats an explicit null expectedVersion as a present clean-miss token', async () => {
    store.readBrainObjectWithMeta.mockResolvedValue({ payload: null, meta: cleanMissMeta() })
    store.writePortfolioHoldingsIfVersion.mockResolvedValue({ versionToken: '1' })

    const res = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 1 }],
      expectedVersion: null,
    })

    expect(res.statusCode).toBe(200)
    expect(res.payload).toEqual({ ok: true, version: '1' })
    expect(store.writePortfolioHoldingsIfVersion).toHaveBeenCalledWith(
      [{ code: '2330', qty: 1 }],
      null
    )
    expect(store.writeBrainObject).not.toHaveBeenCalled()
  })

  // QA G1 (Qwen): a CAS write that returns no version token must fail closed (500), never report success
  // with a null/absent version that a client could persist as a bogus baseVersion.
  it('fails closed when the CAS write returns no version token', async () => {
    store.readBrainObjectWithMeta.mockResolvedValue({
      payload: [{ code: '2330', qty: 1 }],
      meta: goodMeta({ remoteGeneration: '7' }),
    })
    store.writePortfolioHoldingsIfVersion.mockResolvedValue({ versionToken: null })

    const res = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 2 }],
      expectedVersion: '7',
    })

    expect(res.statusCode).toBe(500)
    expect(res.payload).not.toMatchObject({ ok: true })
  })

  it('stale expectedVersion returns version-conflict before backup even with confirmOverwrite', async () => {
    store.readBrainObjectWithMeta.mockResolvedValue({
      payload: [{ code: '2330', qty: 1 }],
      meta: goodMeta({ remoteGeneration: '8' }),
    })

    const res = await callPost({
      action: 'save-holdings',
      data: [],
      expectedVersion: '7',
      confirmEmpty: true,
      confirmOverwrite: true,
    })

    expect(res.statusCode).toBe(409)
    expect(res.payload).toEqual({ error: 'version-conflict' })
    expect(store.backupHoldingsBeforeWrite).not.toHaveBeenCalled()
    expect(store.writePortfolioHoldingsIfVersion).not.toHaveBeenCalled()
    expect(store.writeBrainObject).not.toHaveBeenCalled()
  })

  it('concurrent CAS conflict after backup returns version-conflict without unconditional write', async () => {
    const conflict = Object.assign(new Error('precondition failed'), {
      code: 'VERSION_CONFLICT',
      status: 409,
    })
    store.readBrainObjectWithMeta.mockResolvedValue({
      payload: [{ code: '2330', qty: 1 }],
      meta: goodMeta({ remoteGeneration: '7' }),
    })
    store.writePortfolioHoldingsIfVersion.mockRejectedValue(conflict)

    const res = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 2 }],
      expectedVersion: '7',
    })

    expect(res.statusCode).toBe(409)
    expect(res.payload).toEqual({ error: 'version-conflict' })
    expect(store.backupHoldingsBeforeWrite).toHaveBeenCalledTimes(1)
    expect(store.writePortfolioHoldingsIfVersion).toHaveBeenCalledTimes(1)
    expect(store.writeBrainObject).not.toHaveBeenCalled()
  })

  it('CAS save preserves degraded-read 503 before backup and write', async () => {
    store.readBrainObjectWithMeta.mockResolvedValue({
      payload: [{ code: '2330', qty: 1 }],
      meta: degradedMeta({ remoteGeneration: '7' }),
    })

    const res = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 2 }],
      expectedVersion: '7',
      confirmOverwrite: true,
    })

    expect(res.statusCode).toBe(503)
    expect(res.payload).toMatchObject({ error: 'storage-unavailable' })
    expect(store.backupHoldingsBeforeWrite).not.toHaveBeenCalled()
    expect(store.writePortfolioHoldingsIfVersion).not.toHaveBeenCalled()
  })

  it('CAS save preserves confirmEmpty guard and writes only after explicit confirmation', async () => {
    store.readBrainObjectWithMeta.mockResolvedValue({
      payload: [],
      meta: goodMeta({ remoteGeneration: '7' }),
    })

    const blocked = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 1 }],
      expectedVersion: '7',
    })

    expect(blocked.statusCode).toBe(409)
    expect(blocked.payload.error).toMatch(/confirmEmpty/)
    expect(store.backupHoldingsBeforeWrite).not.toHaveBeenCalled()
    expect(store.writePortfolioHoldingsIfVersion).not.toHaveBeenCalled()

    const accepted = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 1 }],
      expectedVersion: '7',
      confirmEmpty: true,
    })

    expect(accepted.statusCode).toBe(200)
    expect(accepted.payload).toEqual({ ok: true, version: '8' })
    expect(store.backupHoldingsBeforeWrite).toHaveBeenCalledTimes(1)
    expect(store.writePortfolioHoldingsIfVersion).toHaveBeenCalledWith(
      [{ code: '2330', qty: 1 }],
      '7'
    )
  })

  it('CAS save preserves destructive overwrite guard before backup and write', async () => {
    store.readBrainObjectWithMeta.mockResolvedValue({
      payload: [
        { code: '2308', qty: 1 },
        { code: '2330', qty: 1 },
        { code: '2454', qty: 1 },
        { code: '2317', qty: 1 },
      ],
      meta: goodMeta({ remoteGeneration: '7' }),
    })

    const res = await callPost({
      action: 'save-holdings',
      data: [{ code: '2308', qty: 1 }],
      expectedVersion: '7',
    })

    expect(res.statusCode).toBe(409)
    expect(res.payload.error).toMatch(/drops from 4 to 1/)
    expect(store.backupHoldingsBeforeWrite).not.toHaveBeenCalled()
    expect(store.writePortfolioHoldingsIfVersion).not.toHaveBeenCalled()
  })

  it('CAS save preserves backup failure guard before primary write', async () => {
    store.readBrainObjectWithMeta.mockResolvedValue({
      payload: [{ code: '2330', qty: 1 }],
      meta: goodMeta({ remoteGeneration: '7' }),
    })
    store.backupHoldingsBeforeWrite.mockResolvedValue({ ok: false })

    const res = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 2 }],
      expectedVersion: '7',
    })

    expect(res.statusCode).toBe(503)
    expect(res.payload).toMatchObject({ error: 'storage-unavailable' })
    expect(store.backupHoldingsBeforeWrite).toHaveBeenCalledTimes(1)
    expect(store.writePortfolioHoldingsIfVersion).not.toHaveBeenCalled()
  })

  it('returns 503 before previous read when holdings remote authority primary is misconfigured', async () => {
    store.isHoldingsRemoteAuthorityMisconfigured.mockReturnValue(true)

    const res = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 1 }],
      expectedVersion: null,
      confirmOverwrite: true,
    })

    expect(res.statusCode).toBe(503)
    expect(res.payload).toMatchObject({
      ok: false,
      error: 'storage-unavailable',
      degraded: true,
      message: expect.stringContaining('STORAGE_PRIMARY_PORTFOLIO_HOLDINGS is not gcs'),
      storage: {
        source: 'holdings-authority',
        degraded: true,
        degradedReason: 'holdings-authority-misconfigured',
        writable: false,
        lastKnown: false,
      },
    })
    expect(store.readBrainObjectWithMeta).not.toHaveBeenCalled()
    expect(store.backupHoldingsBeforeWrite).not.toHaveBeenCalled()
    expect(store.writeBrainObject).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'missing previous payload', payload: null },
    { name: 'empty previous holdings', payload: [] },
  ])(
    'allows first-time holdings save with $name without create confirmation',
    async ({ payload }) => {
      store.readBrainObjectWithMeta.mockResolvedValue({
        payload,
        meta: { source: 'local', degraded: false, writable: true },
      })

      const res = await callPost({
        action: 'save-holdings',
        data: [{ code: '2330', qty: 1 }],
        expectedVersion: null,
      })

      expect(res.statusCode).toBe(200)
      expect(res.payload).toEqual({ ok: true, version: '8' })
      expect(store.backupHoldingsBeforeWrite).toHaveBeenCalledWith(
        expect.objectContaining({
          previousHoldings: [],
          nextHoldings: [{ code: '2330', qty: 1 }],
        })
      )
      expect(store.writePortfolioHoldingsIfVersion).toHaveBeenCalledWith(
        [{ code: '2330', qty: 1 }],
        null
      )
      expect(store.writeBrainObject).not.toHaveBeenCalled()
    }
  )

  it('allows genuine first-time remote clean miss without create confirmation', async () => {
    store.readBrainObjectWithMeta.mockResolvedValue({
      payload: null,
      meta: cleanMissMeta(),
    })

    const res = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 1 }],
      expectedVersion: null,
    })

    expect(res.statusCode).toBe(200)
    expect(res.payload).toEqual({ ok: true, version: '8' })
    expect(store.backupHoldingsBeforeWrite).toHaveBeenCalledWith(
      expect.objectContaining({
        previousHoldings: [],
        nextHoldings: [{ code: '2330', qty: 1 }],
      })
    )
    expect(store.writePortfolioHoldingsIfVersion).toHaveBeenCalledWith(
      [{ code: '2330', qty: 1 }],
      null
    )
    expect(store.writeBrainObject).not.toHaveBeenCalled()
  })

  it('returns 503 when previous holdings read is degraded, even with confirmOverwrite', async () => {
    store.readBrainObjectWithMeta.mockResolvedValue({
      payload: [{ code: '2330', qty: 1 }],
      meta: degradedMeta({
        cacheUpdatedAt: '2026-06-16T01:02:03.000Z',
        remoteGeneration: '9',
      }),
    })

    const res = await callPost({
      action: 'save-holdings',
      data: [],
      expectedVersion: '9',
      confirmOverwrite: true,
    })

    expect(res.statusCode).toBe(503)
    expect(res.payload).toMatchObject({
      ok: false,
      error: 'storage-unavailable',
      degraded: true,
      storage: {
        source: 'local-cache',
        degraded: true,
        degradedReason: 'transient',
        writable: false,
        cacheUpdatedAt: '2026-06-16T01:02:03.000Z',
        remoteGeneration: '9',
      },
    })
    expect(store.backupHoldingsBeforeWrite).not.toHaveBeenCalled()
    expect(store.writeBrainObject).not.toHaveBeenCalled()
  })

  it('returns 503 when sidecar evidence says holdings vanished', async () => {
    store.readBrainObjectWithMeta.mockResolvedValue({
      payload: null,
      meta: cleanMissMeta({
        cacheUpdatedAt: '2026-06-15T01:02:03.000Z',
        remoteGeneration: '4',
      }),
    })

    const res = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 1 }],
      expectedVersion: '4',
    })

    expect(res.statusCode).toBe(503)
    expect(res.payload.storage).toMatchObject({
      source: 'remote-miss',
      degraded: true,
      degradedReason: 'holdings-vanished',
      writable: false,
      cacheUpdatedAt: '2026-06-15T01:02:03.000Z',
      remoteGeneration: '4',
    })
    expect(store.backupHoldingsBeforeWrite).not.toHaveBeenCalled()
    expect(store.writeBrainObject).not.toHaveBeenCalled()
  })

  it('requires confirmEmpty for prior-evidence empty holdings and allows it when confirmed', async () => {
    store.readBrainObjectWithMeta.mockResolvedValue({
      payload: [],
      meta: goodMeta({
        cacheUpdatedAt: '2026-06-16T01:02:03.000Z',
        remoteGeneration: '7',
      }),
    })

    const blocked = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 1 }],
      expectedVersion: '7',
    })

    expect(blocked.statusCode).toBe(409)
    expect(blocked.payload.error).toMatch(/confirmEmpty/)
    expect(store.backupHoldingsBeforeWrite).not.toHaveBeenCalled()
    expect(store.writeBrainObject).not.toHaveBeenCalled()

    const accepted = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 1 }],
      expectedVersion: '7',
      confirmEmpty: true,
    })

    expect(accepted.statusCode).toBe(200)
    expect(accepted.payload).toEqual({ ok: true, version: '8' })
    expect(store.backupHoldingsBeforeWrite).toHaveBeenCalledWith(
      expect.objectContaining({
        previousHoldings: [],
        nextHoldings: [{ code: '2330', qty: 1 }],
      })
    )
    expect(store.writePortfolioHoldingsIfVersion).toHaveBeenCalledWith(
      [{ code: '2330', qty: 1 }],
      '7'
    )
    expect(store.writeBrainObject).not.toHaveBeenCalled()
  })

  it('blocks destructive shrink from existing holdings without confirmOverwrite', async () => {
    store.readBrainObjectWithMeta.mockResolvedValue({
      payload: [
        { code: '2308', qty: 1 },
        { code: '2330', qty: 1 },
        { code: '2454', qty: 1 },
        { code: '2317', qty: 1 },
      ],
      meta: { source: 'local', degraded: false, writable: true },
    })

    const res = await callPost({
      action: 'save-holdings',
      data: [{ code: '2308', qty: 1 }],
      expectedVersion: null,
    })

    expect(res.statusCode).toBe(409)
    expect(res.payload.error).toMatch(/drops from 4 to 1/)
    expect(store.backupHoldingsBeforeWrite).not.toHaveBeenCalled()
    expect(store.writeBrainObject).not.toHaveBeenCalled()
  })

  it('returns 503 and blocks write when holdings backup returns ok:false', async () => {
    store.readBrainObjectWithMeta.mockResolvedValue({
      payload: null,
      meta: { source: 'local', degraded: false, writable: true },
    })
    store.backupHoldingsBeforeWrite.mockResolvedValue({
      ok: false,
      key: 'holdings-backup/2026-06/2026-06-16-000000-me.json',
    })

    const res = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 1 }],
      expectedVersion: null,
    })

    expect(res.statusCode).toBe(503)
    expect(res.payload).toMatchObject({
      ok: false,
      error: 'storage-unavailable',
      degraded: true,
      storage: {
        source: 'holdings-backup',
        degraded: true,
        degradedReason: 'backup-failed',
        writable: false,
        lastKnown: false,
      },
    })
    expect(store.backupHoldingsBeforeWrite).toHaveBeenCalled()
    expect(store.writeBrainObject).not.toHaveBeenCalled()
  })

  it('returns 503 and blocks write when holdings backup reports remoteErrors', async () => {
    store.readBrainObjectWithMeta.mockResolvedValue({
      payload: null,
      meta: { source: 'local', degraded: false, writable: true },
    })
    store.backupHoldingsBeforeWrite.mockResolvedValue({
      ok: true,
      remoteErrors: [{ backend: 'gcs', error: new Error('backup failed') }],
    })

    const res = await callPost({
      action: 'save-holdings',
      data: [{ code: '2330', qty: 1 }],
      expectedVersion: null,
    })

    expect(res.statusCode).toBe(503)
    expect(res.payload.storage).toMatchObject({
      source: 'holdings-backup',
      degradedReason: 'backup-failed',
    })
    expect(store.writeBrainObject).not.toHaveBeenCalled()
  })
})

describe('api/brain persistent-state write guards', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    store.backupPersistentStateBeforeWrite.mockResolvedValue({
      ok: true,
      remoteErrors: [],
    })
    store.writeBrain.mockResolvedValue({ remoteErrors: [] })
    store.writeBrainObject.mockResolvedValue({ remoteErrors: [] })
  })

  it.each([
    {
      name: 'save-brain',
      data: {},
      previousPayload: { version: 4, rules: [{ id: 'keep-brain-rule' }] },
      setupPrevious(previousPayload) {
        store.readBrainWithMeta.mockResolvedValue({
          payload: previousPayload,
          meta: goodMeta(),
        })
      },
      expectWrite(payload) {
        expect(store.writeBrain).toHaveBeenCalledWith(payload)
      },
      expectNoWrite() {
        expect(store.writeBrain).not.toHaveBeenCalled()
      },
      sourceKey: 'strategy-brain.json',
    },
    {
      name: 'save-events',
      data: [],
      previousPayload: [{ id: 'keep-event' }],
      setupPrevious(previousPayload) {
        store.readBrainObjectWithMeta.mockResolvedValue({
          payload: previousPayload,
          meta: goodMeta(),
        })
      },
      expectWrite(payload) {
        expect(store.writeBrainObject).toHaveBeenCalledWith('events.json', payload)
      },
      expectNoWrite() {
        expect(store.writeBrainObject).not.toHaveBeenCalled()
      },
      sourceKey: 'events.json',
    },
  ])('$name blocks an empty overwrite and writes the exact confirmed payload', async (testCase) => {
    testCase.setupPrevious(testCase.previousPayload)

    const blocked = await callPost({
      action: testCase.name,
      data: testCase.data,
    })

    expect(blocked.statusCode).toBe(409)
    testCase.expectNoWrite()
    expect(store.backupPersistentStateBeforeWrite).not.toHaveBeenCalled()

    const confirmed = await callPost({
      action: testCase.name,
      data: testCase.data,
      confirmOverwrite: true,
    })

    expect(confirmed.statusCode).toBe(200)
    testCase.expectWrite(testCase.data)
    expect(store.backupPersistentStateBeforeWrite).toHaveBeenCalledWith({
      sourceKey: testCase.sourceKey,
      previousPayload: testCase.previousPayload,
    })
    expect(store.backupPersistentStateBeforeWrite.mock.lastCall[0]).not.toHaveProperty(
      'nextPayload'
    )
  })

  it('rejects seed fallback events even when destructive overwrite is confirmed', async () => {
    store.readBrainObjectWithMeta.mockResolvedValue({
      payload: [{ id: 'keep-event' }],
      meta: goodMeta(),
    })

    const res = await callPost({
      action: 'save-events',
      data: [{ id: 'seed', __seedFallback: true }],
      confirmOverwrite: true,
    })

    expect(res.statusCode).toBe(400)
    expect(store.backupPersistentStateBeforeWrite).not.toHaveBeenCalled()
    expect(store.writeBrainObject).not.toHaveBeenCalled()
  })

  it('rejects save-analysis without id/date before the history producer can mutate its index', async () => {
    const res = await callPost({
      action: 'save-analysis',
      data: {},
    })

    expect(res.statusCode).toBe(400)
    expect(res.payload).toEqual({ error: '缺少要儲存的分析記錄資訊' })
    expect(store.saveAnalysisHistoryReport).not.toHaveBeenCalled()
  })

  it('returns 503 for load-holdings when local holdings.json is missing but backup exists', async () => {
    store.readBrainObjectWithMeta.mockResolvedValue({
      payload: null,
      meta: {
        source: 'local',
        degraded: false,
        degradedReason: null,
        cacheUpdatedAt: null,
        remoteGeneration: null,
        writable: true,
      },
    })
    store.hasHoldingsBackupForPortfolio.mockResolvedValueOnce(true)

    const res = await callPost({ action: 'load-holdings' })

    expect(res.statusCode).toBe(503)
    expect(res.payload).toMatchObject({
      ok: false,
      error: 'storage-unavailable',
      degraded: true,
      version: null,
      storage: {
        source: 'local',
        degradedReason: 'holdings-file-missing-with-backup',
      },
    })
  })

  it('returns 200 empty array for load-holdings when local portfolio is genuinely new (no backups)', async () => {
    store.readBrainObjectWithMeta.mockResolvedValue({
      payload: null,
      meta: {
        source: 'local',
        degraded: false,
        degradedReason: null,
        cacheUpdatedAt: null,
        remoteGeneration: null,
        writable: true,
      },
    })
    store.hasHoldingsBackupForPortfolio.mockResolvedValueOnce(false)

    const res = await callPost({ action: 'load-holdings' })

    expect(res.statusCode).toBe(200)
    expect(res.payload).toEqual({ holdings: [], version: null, tradeReceipts: [] })
  })

  it('M07: checks owner me backups on load-holdings even when request names another portfolioId or omits it', async () => {
    store.readBrainObjectWithMeta.mockResolvedValue({
      payload: null,
      meta: {
        source: 'local',
        degraded: false,
        degradedReason: null,
        cacheUpdatedAt: null,
        remoteGeneration: null,
        writable: true,
      },
    })
    store.hasHoldingsBackupForPortfolio.mockImplementation(async (pid) => pid === 'me')

    const otherRes = await callPost({ action: 'load-holdings', portfolioId: 'demoinsider' })
    expect(otherRes.statusCode).toBe(503)
    expect(store.hasHoldingsBackupForPortfolio).toHaveBeenLastCalledWith('me')

    const omitRes = await callPost({ action: 'load-holdings' })
    expect(omitRes.statusCode).toBe(503)
    expect(store.hasHoldingsBackupForPortfolio).toHaveBeenLastCalledWith('me')
  })

  it('M07: checks owner me backups on save-holdings even when request names another portfolioId or omits it', async () => {
    store.readBrainObjectWithMeta.mockResolvedValue({
      payload: null,
      meta: {
        source: 'local',
        degraded: false,
        degradedReason: null,
        cacheUpdatedAt: null,
        remoteGeneration: null,
        writable: true,
      },
    })
    store.hasHoldingsBackupForPortfolio.mockImplementation(async (pid) => pid === 'me')

    const otherRes = await callPost({
      action: 'save-holdings',
      portfolioId: 'demoinsider',
      expectedVersion: null,
      data: { holdings: [{ code: '2330', qty: 1000, cost: 900 }] },
    })
    expect(otherRes.statusCode).toBe(503)
    expect(store.hasHoldingsBackupForPortfolio).toHaveBeenLastCalledWith('me')
    expect(store.writePortfolioHoldingsIfVersion).not.toHaveBeenCalled()

    const omitRes = await callPost({
      action: 'save-holdings',
      expectedVersion: null,
      data: { holdings: [{ code: '2330', qty: 1000, cost: 900 }] },
    })
    expect(omitRes.statusCode).toBe(503)
    expect(store.hasHoldingsBackupForPortfolio).toHaveBeenLastCalledWith('me')
    expect(store.writePortfolioHoldingsIfVersion).not.toHaveBeenCalled()
  })
})
