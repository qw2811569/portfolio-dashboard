// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  __resetHoldingsCloudSyncRuntimeForTests,
  readHoldingsSyncMeta,
  registerHoldingsCloudSaveRuntime,
} from '../../src/lib/holdingsSync.js'
import {
  __resetPortfolioListsSyncForTests,
  registerPortfolioListsCancelHandler,
} from '../../src/lib/portfolioListsSync.js'
import {
  UNCERTAIN_UNDO_MESSAGE,
  executeHostTradeBatchUndo,
  queryHostTradeUndoStatus,
} from '../../src/lib/tradeUndo.js'
import {
  __resetTradeAuditCacheForTests,
  getCachedAuditTradeEntries,
  recordAuditTradeEntries,
} from '../../src/lib/tradeAuditCache.js'

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    _dump: () => Object.fromEntries(map.entries()),
  }
}

describe('tradeUndo browser client coordinator', () => {
  beforeEach(() => {
    __resetHoldingsCloudSyncRuntimeForTests()
    __resetPortfolioListsSyncForTests()
    __resetTradeAuditCacheForTests()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('B01: cancels pending holdings timer and lists debounce, and awaits in-flight save before sending execute', async () => {
    const events = []
    let releaseInFlight
    const inFlightPromise = new Promise((resolve) => {
      releaseInFlight = resolve
    })

    registerHoldingsCloudSaveRuntime('me', {
      isCloudEnabled: () => true,
      retry: () => {},
      cancelPendingAndWait: async () => {
        events.push('holdings-cancel-start')
        await inFlightPromise
        events.push('holdings-cancel-done')
      },
      adoptAuthoritativeHoldings: ({ holdings, version }) => {
        events.push(`holdings-adopt:${version}:${holdings[0]?.qty}`)
        return { adopted: true, updatedUi: true }
      },
    })
    registerPortfolioListsCancelHandler(() => {
      events.push('lists-cancel')
    })

    const sentBodies = []
    const fetchImpl = vi.fn(async (_url, init) => {
      const parsed = JSON.parse(init.body)
      sentBodies.push(parsed)
      events.push('undo-execute-sent')
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          status: 'completed',
          portfolioId: 'me',
          operationId: parsed.operationId,
          undoneLoggedAt: parsed.batchLoggedAt,
          holdingsVersion: 'v2',
          listsVersion: 'lv2',
          holdings: [{ code: '2330', qty: 1000, cost: 900 }],
          lists: {
            schemaVersion: 1,
            watchlist: [],
            watchlistDeleted: {},
            tradeLog: [
              {
                id: 't1',
                date: '2026/12/20',
                time: '09:30',
                action: '買進',
                code: '2330',
                qty: 1000,
                price: 1000,
                loggedAt: '2026-12-20T01:30:00.000Z',
                undoneAt: '2026-12-20T02:00:00.000Z',
              },
            ],
            theses: [],
          },
        }),
      }
    })

    recordAuditTradeEntries('me', [
      {
        action: 'trade.confirm',
        after: {
          appendedTradeLogEntries: [
            {
              date: '2026/12/20',
              code: '2330',
              action: '買進',
              qty: 1000,
              price: 1000,
              loggedAt: '2026-12-20T01:30:00.000Z',
            },
          ],
        },
      },
    ])

    const promise = executeHostTradeBatchUndo({
      portfolioId: 'me',
      batchLoggedAt: '2026-12-20T01:30:00.000Z',
      operationId: 'op-client-b01-0001',
      expectedHoldingsVersion: 'v1',
      expectedListsVersion: 'lv1',
      fetchImpl,
      storage: createMemoryStorage(),
    })

    await Promise.resolve()
    expect(events).toEqual(['holdings-cancel-start'])
    releaseInFlight()
    const result = await promise

    expect(result.outcome).toBe('completed')
    expect(events).toEqual([
      'holdings-cancel-start',
      'holdings-cancel-done',
      'lists-cancel',
      'undo-execute-sent',
    ])
    // Never sends computed holdings to host.
    expect(sentBodies[0]).not.toHaveProperty('holdings')
    expect(sentBodies[0]).not.toHaveProperty('restoredHoldings')
    expect(sentBodies[0]).toMatchObject({
      action: 'execute',
      portfolioId: 'me',
      batchLoggedAt: '2026-12-20T01:30:00.000Z',
      operationId: 'op-client-b01-0001',
      expectedHoldingsVersion: 'v1',
      expectedListsVersion: 'lv1',
    })
    // Evicts undone batch from duplicate-check cache immediately (M06).
    expect(getCachedAuditTradeEntries('me')).toEqual([])
  })

  it('B02: updates me storage only and skips React setters when user switched portfolio mid-flight', async () => {
    const storage = createMemoryStorage()
    let activePortfolioId = 'me'
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()

    let resolveFetch
    const fetchImpl = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        })
    )

    const undoPromise = executeHostTradeBatchUndo({
      portfolioId: 'me',
      batchLoggedAt: '2026-12-20T01:30:00.000Z',
      operationId: 'op-client-b02-0001',
      expectedHoldingsVersion: 'v1',
      expectedListsVersion: 'lv1',
      getActivePortfolioId: () => activePortfolioId,
      setHoldings,
      setTradeLog,
      fetchImpl,
      storage,
    })

    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1))
    // Switch portfolio before host responds.
    activePortfolioId = 'demoinsider'
    resolveFetch({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        status: 'completed',
        portfolioId: 'me',
        operationId: 'op-client-b02-0001',
        undoneLoggedAt: '2026-12-20T01:30:00.000Z',
        holdingsVersion: 'v2',
        listsVersion: 'lv2',
        holdings: [{ code: '2330', qty: 1000, cost: 900 }],
        lists: {
          schemaVersion: 1,
          watchlist: [],
          watchlistDeleted: {},
          tradeLog: [
            {
              id: 't1',
              date: '2026/12/20',
              time: '09:30',
              action: '買進',
              code: '2330',
              qty: 1000,
              price: 1000,
              loggedAt: '2026-12-20T01:30:00.000Z',
              undoneAt: '2026-12-20T02:00:00.000Z',
            },
          ],
          theses: [],
        },
      }),
    })

    const result = await undoPromise
    expect(result.outcome).toBe('completed')
    expect(result.updatedUi).toBe(false)
    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()

    // `me` storage IS updated cleanly.
    expect(JSON.parse(storage.getItem('pf-me-holdings-v2'))[0].qty).toBe(1000)
    expect(JSON.parse(storage.getItem('pf-me-log-v2'))[0].undoneAt).toBe('2026-12-20T02:00:00.000Z')
    expect(readHoldingsSyncMeta('me', storage).baseVersion).toBe('v2')
    // `demoinsider` storage untouched.
    expect(storage.getItem('pf-demoinsider-holdings-v2')).toBeNull()
  })

  it('reports uncertain on network loss/timeout, then resolves completed or not_found via status query', async () => {
    const storage = createMemoryStorage()
    const failingFetch = vi.fn(async () => {
      throw new Error('network reset')
    })

    const uncertain = await executeHostTradeBatchUndo({
      portfolioId: 'me',
      batchLoggedAt: '2026-12-20T01:30:00.000Z',
      operationId: 'op-client-net-0001',
      expectedHoldingsVersion: 'v1',
      expectedListsVersion: 'lv1',
      fetchImpl: failingFetch,
      storage,
    })
    expect(uncertain.outcome).toBe('uncertain')
    expect(uncertain.message).toBe(UNCERTAIN_UNDO_MESSAGE)
    expect(storage.getItem('pf-me-holdings-v2')).toBeNull()

    const notFoundStatus = await queryHostTradeUndoStatus({
      portfolioId: 'me',
      operationId: 'op-client-net-0001',
      fetchImpl: vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          status: 'not_found',
          operationId: 'op-client-net-0001',
        }),
      })),
      storage,
    })
    expect(notFoundStatus.outcome).toBe('not_found')

    const completedStatus = await queryHostTradeUndoStatus({
      portfolioId: 'me',
      operationId: 'op-client-net-0001',
      fetchImpl: vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          status: 'completed',
          portfolioId: 'me',
          operationId: 'op-client-net-0001',
          undoneLoggedAt: '2026-12-20T01:30:00.000Z',
          holdingsVersion: 'v2',
          listsVersion: 'lv2',
          holdings: [{ code: '2330', qty: 1000, cost: 900 }],
          lists: {
            schemaVersion: 1,
            watchlist: [],
            watchlistDeleted: {},
            tradeLog: [],
            theses: [],
          },
        }),
      })),
      storage,
    })
    expect(completedStatus.outcome).toBe('completed')
    expect(JSON.parse(storage.getItem('pf-me-holdings-v2'))[0].qty).toBe(1000)
  })
})
