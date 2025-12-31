// @ts-check
// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { signAuthClaim } from '../../api/_lib/portfolio-policy.js'

const store = vi.hoisted(() => {
  const initial = Object.freeze({
    brain: Object.freeze({ rules: Object.freeze(['primary-only-rule']), version: 4 }),
    events: Object.freeze([{ id: 'primary-event', title: 'Primary event' }]),
    holdings: Object.freeze([{ code: '2330', qty: 10, cost: 900 }]),
    history: Object.freeze([
      { id: 'primary-analysis', date: '2026/07/29', aiInsight: 'primary-only-insight' },
    ]),
  })

  const state = {
    brain: null,
    events: [],
    holdings: [],
    history: [],
  }

  const readBrainWithMeta = vi.fn()
  const readBrainObjectWithMeta = vi.fn()
  const readRecentAnalysisHistoryWithMeta = vi.fn()
  const writeBrain = vi.fn()
  const writeBrainObject = vi.fn()
  const writePortfolioHoldingsIfVersion = vi.fn()
  const saveAnalysisHistoryReport = vi.fn()
  const deleteStoredAnalysisHistoryReport = vi.fn()
  const backupHoldingsBeforeWrite = vi.fn()
  const backupPersistentStateBeforeWrite = vi.fn()

  function clone(value) {
    return JSON.parse(JSON.stringify(value))
  }

  function storageMeta() {
    return {
      source: 'gcs',
      degraded: false,
      degradedReason: null,
      writable: true,
      remoteGeneration: 'v1',
    }
  }

  function reset() {
    state.brain = clone(initial.brain)
    state.events = clone(initial.events)
    state.holdings = clone(initial.holdings)
    state.history = clone(initial.history)

    for (const mock of [
      readBrainWithMeta,
      readBrainObjectWithMeta,
      readRecentAnalysisHistoryWithMeta,
      writeBrain,
      writeBrainObject,
      writePortfolioHoldingsIfVersion,
      saveAnalysisHistoryReport,
      deleteStoredAnalysisHistoryReport,
      backupHoldingsBeforeWrite,
      backupPersistentStateBeforeWrite,
    ]) {
      mock.mockReset()
    }

    readBrainWithMeta.mockImplementation(async () => ({
      payload: clone(state.brain),
      meta: storageMeta(),
    }))
    readBrainObjectWithMeta.mockImplementation(async (key) => ({
      payload: clone(key === 'events.json' ? state.events : state.holdings),
      meta: storageMeta(),
    }))
    readRecentAnalysisHistoryWithMeta.mockImplementation(async () => ({
      history: clone(state.history),
      storage: storageMeta(),
    }))
    writeBrain.mockImplementation(async (payload) => {
      state.brain = clone(payload)
      return { remoteErrors: [] }
    })
    writeBrainObject.mockImplementation(async (key, payload) => {
      if (key === 'events.json') state.events = clone(payload)
      else state.holdings = clone(payload)
      return { remoteErrors: [] }
    })
    writePortfolioHoldingsIfVersion.mockImplementation(async (payload) => {
      state.holdings = clone(payload)
      return { versionToken: 'v2', remoteErrors: [] }
    })
    saveAnalysisHistoryReport.mockImplementation(async (payload) => {
      state.history = [clone(payload), ...state.history]
      return { ok: true }
    })
    deleteStoredAnalysisHistoryReport.mockImplementation(async ({ id, date }) => {
      state.history = state.history.filter(
        (item) => String(item.id) !== String(id) || String(item.date) !== String(date)
      )
      return { ok: true }
    })
    backupHoldingsBeforeWrite.mockResolvedValue({ ok: true, remoteErrors: [] })
    backupPersistentStateBeforeWrite.mockResolvedValue({ ok: true, remoteErrors: [] })
  }

  function snapshot() {
    return clone(state)
  }

  reset()

  return {
    backupHoldingsBeforeWrite,
    backupPersistentStateBeforeWrite,
    deleteStoredAnalysisHistoryReport,
    readBrainObjectWithMeta,
    readBrainWithMeta,
    readRecentAnalysisHistoryWithMeta,
    reset,
    saveAnalysisHistoryReport,
    snapshot,
    writeBrain,
    writeBrainObject,
    writePortfolioHoldingsIfVersion,
  }
})

vi.mock('../../api/_lib/analysis-history.js', () => ({
  deleteStoredAnalysisHistoryReport: store.deleteStoredAnalysisHistoryReport,
  readRecentAnalysisHistoryWithMeta: store.readRecentAnalysisHistoryWithMeta,
  saveAnalysisHistoryReport: store.saveAnalysisHistoryReport,
}))

vi.mock('../../api/_lib/brain-store.js', () => ({
  LEGACY_EVENTS_KEY: 'events.json',
  LEGACY_HOLDINGS_KEY: 'holdings.json',
  STRATEGY_BRAIN_KEY: 'strategy-brain.json',
  backupHoldingsBeforeWrite: store.backupHoldingsBeforeWrite,
  backupPersistentStateBeforeWrite: store.backupPersistentStateBeforeWrite,
  isHoldingsRemoteAuthorityMisconfigured: () => false,
  readBrainObjectWithMeta: store.readBrainObjectWithMeta,
  readBrainWithMeta: store.readBrainWithMeta,
  writeBrain: store.writeBrain,
  writeBrainObject: store.writeBrainObject,
  writePortfolioHoldingsIfVersion: store.writePortfolioHoldingsIfVersion,
}))

const { default: handler } = await import('../../api/brain.js')

const CLAIM_SECRET = 'brain-primary-account-auth-secret'
const ENV_KEYS = [
  'PORTFOLIO_AUTH_SECRET',
  'BRIDGE_INTERNAL_TOKEN',
  'BRIDGE_AUTH_TOKEN',
  'CRON_SECRET',
]
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]))

function restoreEnv() {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

function createResponse() {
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
    end() {
      return this
    },
  }
}

function signedHeaders(userId, role = 'user') {
  const token = signAuthClaim({ userId, role }, { secret: CLAIM_SECRET })
  return { cookie: `pf_auth_claim=${encodeURIComponent(token)}` }
}

function assertExactForbidden(res) {
  expect(res.statusCode).toBe(403)
  expect(Object.keys(res.payload).sort()).toEqual(['code', 'error'])
  expect(res.payload).toEqual({
    error: 'Forbidden',
    code: 'portfolio_forbidden',
  })
}

const storeIoMocks = [
  store.backupHoldingsBeforeWrite,
  store.backupPersistentStateBeforeWrite,
  store.deleteStoredAnalysisHistoryReport,
  store.readBrainObjectWithMeta,
  store.readBrainWithMeta,
  store.readRecentAnalysisHistoryWithMeta,
  store.saveAnalysisHistoryReport,
  store.writeBrain,
  store.writeBrainObject,
  store.writePortfolioHoldingsIfVersion,
]

describe('api/brain primary-account singleton authorization', () => {
  beforeEach(() => {
    restoreEnv()
    process.env.PORTFOLIO_AUTH_SECRET = CLAIM_SECRET
    delete process.env.BRIDGE_INTERNAL_TOKEN
    delete process.env.BRIDGE_AUTH_TOKEN
    delete process.env.CRON_SECRET
    store.reset()
  })

  afterEach(() => {
    restoreEnv()
  })

  it.each([
    ['GET brain', { method: 'GET', query: { action: 'brain' }, body: {} }],
    ['GET history', { method: 'GET', query: { action: 'history' }, body: {} }],
    ['GET all', { method: 'GET', query: { action: 'all' }, body: {} }],
    ['POST load-events', { method: 'POST', query: {}, body: { action: 'load-events' } }],
    ['POST load-holdings', { method: 'POST', query: {}, body: { action: 'load-holdings' } }],
  ])(
    'denies a second principal before every %s read surface touches a store',
    async (_label, req) => {
      const before = store.snapshot()
      const res = createResponse()

      await handler(
        {
          ...req,
          headers: signedHeaders('demoinsider-chairwoman'),
        },
        res
      )

      assertExactForbidden(res)
      expect(store.snapshot()).toEqual(before)
      for (const mock of storeIoMocks) expect(mock).not.toHaveBeenCalled()
      expect(JSON.stringify(res.payload)).not.toContain('primary-only')
    }
  )

  it.each([
    [
      'save-brain',
      {
        action: 'save-brain',
        data: { version: 4, rules: ['attacker-brain'] },
      },
    ],
    [
      'save-analysis',
      {
        action: 'save-analysis',
        data: { id: 'attacker-analysis', date: '2026/07/30', aiInsight: 'attacker' },
      },
    ],
    [
      'delete-analysis',
      {
        action: 'delete-analysis',
        data: { id: 'primary-analysis', date: '2026/07/29' },
      },
    ],
    [
      'save-events',
      {
        action: 'save-events',
        data: [{ id: 'attacker-event', title: 'Attacker event' }],
      },
    ],
    [
      'save-holdings',
      {
        action: 'save-holdings',
        data: [{ code: '9999', qty: 99, cost: 1 }],
        expectedVersion: 'v1',
        portfolioId: 'demoinsider',
      },
    ],
  ])(
    'denies a second principal before %s can mutate primary store state',
    async (_action, body) => {
      const before = store.snapshot()
      const res = createResponse()

      await handler(
        {
          method: 'POST',
          query: {},
          body,
          headers: signedHeaders('demoinsider-chairwoman'),
        },
        res
      )

      assertExactForbidden(res)
      expect(store.snapshot()).toEqual(before)
      for (const mock of storeIoMocks) expect(mock).not.toHaveBeenCalled()
    }
  )

  it('allows the primary owner to read the singleton brain', async () => {
    const res = createResponse()

    await handler(
      {
        method: 'GET',
        query: { action: 'brain' },
        body: {},
        headers: signedHeaders('xiaokui'),
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload.brain.rules).toEqual(['primary-only-rule'])
    expect(store.readBrainWithMeta).toHaveBeenCalledTimes(1)
  })

  it('allows a signed admin to read the primary singleton', async () => {
    const res = createResponse()

    await handler(
      {
        method: 'GET',
        query: { action: 'history' },
        body: {},
        headers: signedHeaders('independent-admin', 'admin'),
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload.history[0].aiInsight).toBe('primary-only-insight')
  })

  it('preserves the bridge operator caller used by snapshot-portfolios', async () => {
    process.env.BRIDGE_INTERNAL_TOKEN = 'brain-operator-token'
    const res = createResponse()

    await handler(
      {
        method: 'POST',
        query: {},
        body: { action: 'load-holdings' },
        headers: { authorization: 'Bearer brain-operator-token' },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload.holdings).toEqual([{ code: '2330', qty: 10, cost: 900 }])
    expect(store.readBrainObjectWithMeta).toHaveBeenCalledWith('holdings.json', {
      includeSidecarOnMiss: true,
    })
  })

  it('treats a cron-only token as authenticated but not primary-owner/operator', async () => {
    process.env.CRON_SECRET = 'brain-cron-only-token'
    const before = store.snapshot()
    const res = createResponse()

    await handler(
      {
        method: 'GET',
        query: { action: 'all' },
        body: {},
        headers: { authorization: 'Bearer brain-cron-only-token' },
      },
      res
    )

    assertExactForbidden(res)
    expect(store.snapshot()).toEqual(before)
    for (const mock of storeIoMocks) expect(mock).not.toHaveBeenCalled()
  })
})
