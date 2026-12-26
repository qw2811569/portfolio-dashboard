// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  doesHoldingsMatchAuditAfter,
  evaluateLatestBatchUndo,
  executeTradeBatchUndo,
  filterActiveAuditEntries,
  filterActiveTradeLog,
  findLatestTradeBatch,
  markTradeBatchUndone,
  restoreHoldingsFromAuditBefore,
} from '../../src/lib/tradeUndo.js'
import { mergeLists, tradeKey, EMPTY_PORTFOLIO_LISTS } from '../../src/lib/portfolioListsMerge.js'
import { buildTradeKnowledge, tradeDuplicateKey } from '../../src/lib/tradeRowCheck.js'
import {
  __resetTradeAuditCacheForTests,
  getCachedAuditTradeEntries,
  recordAuditTradeEntries,
} from '../../src/lib/tradeAuditCache.js'
import { calculateAnnualizedReturnFromHoldings } from '../../src/lib/portfolioMetrics.js'
import { summarizeLastUpload } from '../../src/lib/tradeParseUtils.js'
import { detectLateBackfillTradeNote } from '../../src/lib/tradeApply.js'
import { collectPortfolioStockIdentities } from '../../src/lib/aggregateOnlyView.js'
import {
  __resetHoldingsCloudSyncRuntimeForTests,
  createCleanHoldingsSyncMeta,
  getHoldingsStorageKey,
  writeHoldingsSyncMeta,
} from '../../src/lib/holdingsSync.js'
import { LogPanel } from '../../src/components/log/LogPanel.jsx'

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, val) => map.set(key, String(val)),
    removeItem: (key) => map.delete(key),
    clear: () => map.clear(),
  }
}

function makeScenario() {
  const batch1LoggedAt = '2026-12-20T06:00:00.000Z'
  const batch2LoggedAt = '2026-12-24T06:00:00.000Z'
  const beforeHoldings = [
    {
      code: '2330',
      name: '台積電',
      qty: 1000,
      cost: 900,
      price: 920,
      value: 920000,
      pnl: 20000,
      pct: 2.22,
      type: '股票',
      alert: '舊停損 850',
      targetPrice: 1100,
    },
  ]
  const afterHoldings = [
    {
      code: '2330',
      name: '台積電',
      qty: 2000,
      cost: 950,
      price: 1000,
      value: 2000000,
      pnl: 100000,
      pct: 5.26,
      type: '股票',
      alert: '舊停損 850',
      targetPrice: 1100,
    },
  ]
  const sellBatchAfterHoldings = [
    {
      code: '2330',
      name: '台積電',
      qty: 1000,
      cost: 950,
      price: 1000,
      value: 1000000,
      pnl: 50000,
      pct: 5.26,
      type: '股票',
      alert: '新停損 900',
      targetPrice: 1200,
    },
  ]
  const tradeLog = [
    {
      id: 1766556000000,
      loggedAt: batch2LoggedAt,
      date: '2026/12/24',
      time: '13:00',
      action: '賣出',
      code: '2330',
      name: '台積電',
      qty: 1000,
      price: 1000,
      realized: 50000,
      realizedCost: 950,
      qa: [],
    },
    {
      id: 1766210400000,
      loggedAt: batch1LoggedAt,
      date: '2026/12/20',
      time: '10:00',
      action: '買進',
      code: '2330',
      name: '台積電',
      qty: 1000,
      price: 1000,
      qa: [],
    },
  ]
  const auditEntries = [
    {
      ts: '2026-12-24T06:00:01.000Z',
      portfolioId: 'me',
      action: 'trade.confirm',
      disclaimerAckedAt: '2026-12-24T05:00:00.000Z',
      before: { holdings: afterHoldings, tradeLogCount: 1 },
      after: {
        holdings: sellBatchAfterHoldings,
        tradeLogCount: 2,
        appendedTradeLogEntries: [tradeLog[0]],
      },
    },
    {
      ts: '2026-12-20T06:00:01.000Z',
      portfolioId: 'me',
      action: 'trade.confirm',
      disclaimerAckedAt: '2026-12-20T05:00:00.000Z',
      before: { holdings: beforeHoldings, tradeLogCount: 0 },
      after: {
        holdings: afterHoldings,
        tradeLogCount: 1,
        appendedTradeLogEntries: [tradeLog[1]],
      },
    },
  ]
  return {
    batch1LoggedAt,
    batch2LoggedAt,
    beforeHoldings,
    afterHoldings,
    sellBatchAfterHoldings,
    tradeLog,
    auditEntries,
  }
}

describe('tradeUndo', () => {
  beforeEach(() => {
    localStorage.clear()
    __resetTradeAuditCacheForTests()
    __resetHoldingsCloudSyncRuntimeForTests()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('compares holdings strictly by code, qty, and cost (ignores quote/alert changes)', () => {
    const after = [{ code: '2330', qty: 1000, cost: 900, price: 950, value: 950000 }]
    const refreshed = [
      { code: '2330', qty: 1000, cost: 900, price: 1080, value: 1080000, alert: '新提醒' },
    ]
    const changedCost = [{ code: '2330', qty: 1000, cost: 905, price: 1080, value: 1080000 }]
    const changedQty = [{ code: '2330', qty: 2000, cost: 900, price: 1080, value: 2160000 }]

    expect(doesHoldingsMatchAuditAfter(refreshed, after)).toBe(true)
    expect(doesHoldingsMatchAuditAfter(changedCost, after)).toBe(false)
    expect(doesHoldingsMatchAuditAfter(changedQty, after)).toBe(false)
  })

  it('blocks undo when current holdings differ from audit after.holdings', () => {
    const s = makeScenario()
    const editedHoldings = [{ ...s.sellBatchAfterHoldings[0], cost: 940 }]

    const result = evaluateLatestBatchUndo({
      tradeLog: s.tradeLog,
      holdings: editedHoldings,
      auditEntries: s.auditEntries,
      auditStatus: 'ready',
    })

    expect(result.canUndo).toBe(false)
    expect(result.reason).toContain('不一樣')
  })

  it('blocks undo when audit record is missing (auditSaved: false)', () => {
    const s = makeScenario()
    const result = evaluateLatestBatchUndo({
      tradeLog: s.tradeLog,
      holdings: s.sellBatchAfterHoldings,
      auditEntries: [s.auditEntries[1]],
      auditStatus: 'ready',
    })

    expect(result.canUndo).toBe(false)
    expect(result.reason).toBe('這一批沒有存到套用前的持股')
  })

  it('restores qty and cost surgically while preserving later edits to alert, targetPrice, type, and price', () => {
    const current = [
      {
        code: '2330',
        name: '台積電',
        qty: 2000,
        cost: 950,
        price: 1120,
        value: 2240000,
        type: '權證',
        alert: '改過的停損 1000',
        targetPrice: 1300,
      },
      {
        code: '2317',
        name: '鴻海',
        qty: 1000,
        cost: 180,
        price: 185,
      },
    ]
    const before = [
      {
        code: '2330',
        name: '台積電',
        qty: 1000,
        cost: 900,
        price: 920,
        type: '股票',
        alert: '舊停損 850',
        targetPrice: 1100,
      },
    ]

    const restored = restoreHoldingsFromAuditBefore(current, before)
    expect(restored).toHaveLength(1)
    expect(restored[0]).toMatchObject({
      code: '2330',
      qty: 1000,
      cost: 900,
      price: 1120,
      value: 1120000,
      pnl: 220000,
      type: '權證',
      alert: '改過的停損 1000',
      targetPrice: 1300,
    })
  })

  it('restores a completely sold-out position from audit.before.holdings', () => {
    const before = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 920, type: '股票' },
      { code: '2317', name: '鴻海', qty: 2000, cost: 150, price: 160, type: '股票' },
    ]
    const currentAfterSellOut = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950, type: '股票' },
    ]

    const restored = restoreHoldingsFromAuditBefore(currentAfterSellOut, before)
    expect(restored).toHaveLength(2)
    expect(restored.find((r) => r.code === '2317')).toMatchObject({
      code: '2317',
      qty: 2000,
      cost: 150,
    })
  })

  it('marks undoneAt and advances updatedAt via nextStamp without changing tradeKey or row count', () => {
    const s = makeScenario()
    const marked = markTradeBatchUndone(
      s.tradeLog,
      s.batch2LoggedAt,
      new Date('2026-12-25T01:00:00Z')
    )
    expect(marked).toHaveLength(s.tradeLog.length)
    expect(tradeKey(marked[0])).toBe(tradeKey(s.tradeLog[0]))
    expect(marked[0].undoneAt).toBe('2026-12-25T01:00:00.000Z')
    expect(marked[0].updatedAt).toBe('2026-12-25T01:00:00.000Z')
    expect(marked[1].undoneAt).toBeUndefined()

    // Merge across devices: stale device copy without undoneAt loses to marked copy.
    const merged = mergeLists(
      { ...EMPTY_PORTFOLIO_LISTS, tradeLog: marked },
      { ...EMPTY_PORTFOLIO_LISTS, tradeLog: s.tradeLog }
    )
    expect(merged.tradeLog).toHaveLength(2)
    const row = merged.tradeLog.find((r) => r.id === s.tradeLog[0].id)
    expect(row?.undoneAt).toBe('2026-12-25T01:00:00.000Z')
  })

  it('undoes mistake buy+sell scenario back to 1000 shares @ 900 and realized 0 via two-step undo', async () => {
    const buyStamp = '2026-12-24T06:00:00.000Z'
    const baseHoldings = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 900, type: '股票' },
    ]
    const afterBuySellHoldings = [
      { code: '2330', name: '台積電', qty: 1000, cost: 950, price: 1000, type: '股票' },
    ]
    const mistakeLog = [
      {
        id: 1766556000001,
        loggedAt: buyStamp,
        date: '2026/12/24',
        time: '13:01',
        action: '賣出',
        code: '2330',
        name: '台積電',
        qty: 1000,
        price: 1000,
        realized: 50000,
        realizedCost: 950,
        qa: [],
      },
      {
        id: 1766556000000,
        loggedAt: buyStamp,
        date: '2026/12/24',
        time: '13:00',
        action: '買進',
        code: '2330',
        name: '台積電',
        qty: 1000,
        price: 1000,
        qa: [],
      },
    ]
    const auditEntries = [
      {
        ts: '2026-12-24T06:00:01.000Z',
        portfolioId: 'me',
        action: 'trade.confirm',
        disclaimerAckedAt: '2026-12-24T05:00:00.000Z',
        before: { holdings: baseHoldings, tradeLogCount: 0 },
        after: {
          holdings: afterBuySellHoldings,
          tradeLogCount: 2,
          appendedTradeLogEntries: mistakeLog,
        },
      },
    ]
    const storage = createMemoryStorage()
    storage.setItem(getHoldingsStorageKey('me'), JSON.stringify(afterBuySellHoldings))
    writeHoldingsSyncMeta('me', createCleanHoldingsSyncMeta('v1', afterBuySellHoldings), storage)
    let currentHoldings = afterBuySellHoldings
    let currentTradeLog = mistakeLog
    const fetchImpl = vi.fn(async (url, init) => {
      if (String(url).includes('/api/brain')) {
        const body = JSON.parse(init.body)
        expect(body.expectedVersion).toBe('v1')
        return { ok: true, status: 200, json: async () => ({ ok: true, version: 'v2' }) }
      }
      if (String(url).includes('/api/trade-audit')) {
        const body = JSON.parse(init.body)
        expect(body.action).toBe('trade.undo')
        expect(body.after.undoneLoggedAt).toBe(buyStamp)
        return { ok: true, status: 200, json: async () => ({ saved: true }) }
      }
      if (String(url).includes('/api/portfolio-lists')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            lists: { ...EMPTY_PORTFOLIO_LISTS, tradeLog: JSON.parse(init.body).lists.tradeLog },
          }),
        }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    })

    const res = await executeTradeBatchUndo({
      portfolioId: 'me',
      holdings: currentHoldings,
      tradeLog: currentTradeLog,
      auditEntries,
      setHoldings: (next) => {
        currentHoldings = next
      },
      setTradeLog: (next) => {
        currentTradeLog = next
      },
      disclaimerAckedAt: '2026-12-24T05:00:00.000Z',
      fetchImpl,
      storage,
      now: new Date('2026-12-24T07:00:00.000Z'),
    })

    expect(res.ok).toBe(true)
    expect(currentHoldings[0]).toMatchObject({ code: '2330', qty: 1000, cost: 900 })
    expect(filterActiveTradeLog(currentTradeLog)).toHaveLength(0)
    expect(currentTradeLog).toHaveLength(2)

    // Pressing undo a second time is rejected (already undone) and never unlocks older batches.
    const second = await executeTradeBatchUndo({
      portfolioId: 'me',
      holdings: currentHoldings,
      tradeLog: currentTradeLog,
      auditEntries,
      setHoldings: (next) => {
        currentHoldings = next
      },
      setTradeLog: (next) => {
        currentTradeLog = next
      },
      disclaimerAckedAt: '2026-12-24T05:00:00.000Z',
      fetchImpl,
      storage,
    })
    expect(second.ok).toBe(false)
    expect(second.code).toBe('already_undone')
  })

  it('rejects undo cleanly on host 409 version mismatch and offline without mutating local state', async () => {
    const s = makeScenario()
    const storage = createMemoryStorage()
    storage.setItem(getHoldingsStorageKey('me'), JSON.stringify(s.sellBatchAfterHoldings))
    writeHoldingsSyncMeta(
      'me',
      createCleanHoldingsSyncMeta('v1', s.sellBatchAfterHoldings),
      storage
    )
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()

    const conflictRes = await executeTradeBatchUndo({
      portfolioId: 'me',
      holdings: s.sellBatchAfterHoldings,
      tradeLog: s.tradeLog,
      auditEntries: s.auditEntries,
      setHoldings,
      setTradeLog,
      disclaimerAckedAt: '2026-12-24T05:00:00.000Z',
      fetchImpl: vi.fn(async () => ({
        ok: false,
        status: 409,
        json: async () => ({ error: 'version-conflict' }),
      })),
      storage,
    })
    expect(conflictRes.ok).toBe(false)
    expect(conflictRes.code).toBe('version_conflict')
    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()

    const offlineRes = await executeTradeBatchUndo({
      portfolioId: 'me',
      holdings: s.sellBatchAfterHoldings,
      tradeLog: s.tradeLog,
      auditEntries: s.auditEntries,
      setHoldings,
      setTradeLog,
      disclaimerAckedAt: '2026-12-24T05:00:00.000Z',
      fetchImpl: vi.fn(async () => {
        throw new Error('offline')
      }),
      storage,
    })
    expect(offlineRes.ok).toBe(false)
    expect(offlineRes.code).toBe('host_unavailable')
    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()
  })

  it('allows only one winner when two devices press undo concurrently against CAS version check', async () => {
    const s = makeScenario()
    let hostVersion = 'v1'
    let hostHoldings = s.sellBatchAfterHoldings
    const makeHostFetch = () =>
      vi.fn(async (url, init) => {
        if (String(url).includes('/api/brain')) {
          const body = JSON.parse(init.body)
          if (body.expectedVersion !== hostVersion) {
            return { ok: false, status: 409, json: async () => ({ error: 'version-conflict' }) }
          }
          hostVersion = 'v2'
          hostHoldings = body.data
          return { ok: true, status: 200, json: async () => ({ ok: true, version: hostVersion }) }
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ saved: true, lists: EMPTY_PORTFOLIO_LISTS }),
        }
      })

    const storageA = createMemoryStorage()
    const storageB = createMemoryStorage()
    writeHoldingsSyncMeta(
      'me',
      createCleanHoldingsSyncMeta('v1', s.sellBatchAfterHoldings),
      storageA
    )
    writeHoldingsSyncMeta(
      'me',
      createCleanHoldingsSyncMeta('v1', s.sellBatchAfterHoldings),
      storageB
    )

    const [resA, resB] = await Promise.all([
      executeTradeBatchUndo({
        portfolioId: 'me',
        holdings: s.sellBatchAfterHoldings,
        tradeLog: s.tradeLog,
        auditEntries: s.auditEntries,
        fetchImpl: makeHostFetch(),
        storage: storageA,
        disclaimerAckedAt: '2026-12-24T05:00:00.000Z',
      }),
      executeTradeBatchUndo({
        portfolioId: 'me',
        holdings: s.sellBatchAfterHoldings,
        tradeLog: s.tradeLog,
        auditEntries: s.auditEntries,
        fetchImpl: makeHostFetch(),
        storage: storageB,
        disclaimerAckedAt: '2026-12-24T05:00:00.000Z',
      }),
    ])

    const successes = [resA, resB].filter((r) => r.ok)
    const conflicts = [resA, resB].filter((r) => r.code === 'version_conflict')
    expect(successes).toHaveLength(1)
    expect(conflicts).toHaveLength(1)
    expect(hostHoldings[0]).toMatchObject({ code: '2330', qty: 2000, cost: 950 })
  })

  it('skips undone rows across duplicate checks, audit cache, metrics, last upload, backfill, and identities', () => {
    const s = makeScenario()
    const undoneLog = markTradeBatchUndone(
      s.tradeLog,
      s.batch2LoggedAt,
      new Date('2026-12-25T00:00:00Z')
    )
    const auditWithUndo = [
      {
        ts: '2026-12-25T00:00:00.000Z',
        portfolioId: 'me',
        action: 'trade.undo',
        before: { targetLoggedAt: s.batch2LoggedAt },
        after: { undoneLoggedAt: s.batch2LoggedAt },
      },
      ...s.auditEntries,
    ]

    expect(filterActiveAuditEntries(auditWithUndo)).toHaveLength(1)
    recordAuditTradeEntries('me', auditWithUndo)
    const cached = getCachedAuditTradeEntries('me')
    expect(cached.some((e) => e.action === '賣出')).toBe(false)

    // Re-recording the exact undone trade is NOT flagged as duplicate.
    const known = buildTradeKnowledge({
      today: '2026-12-25',
      holdings: s.afterHoldings,
      tradeLog: undoneLog,
      auditTrades: cached,
    })
    expect(known.loggedTradeKeys.has(tradeDuplicateKey(s.tradeLog[0]))).toBe(false)
    expect(known.loggedTradeKeys.has(tradeDuplicateKey(s.tradeLog[1]))).toBe(true)

    // Recording a new batch after undo makes the new batch latest and undoable.
    const newBatch = {
      ...s.tradeLog[0],
      id: 1766642400000,
      loggedAt: '2026-12-26T01:00:00.000Z',
      date: '2026/12/26',
    }
    expect(findLatestTradeBatch([newBatch, ...undoneLog])?.loggedAt).toBe(
      '2026-12-26T01:00:00.000Z'
    )
    expect(findLatestTradeBatch([newBatch, ...undoneLog])?.alreadyUndone).toBe(false)

    // summarizeLastUpload ignores undone batch and shows batch 1.
    expect(summarizeLastUpload(undoneLog).loggedAt).toBe(s.batch1LoggedAt)

    // detectLateBackfillTradeNote ignores undone later date.
    expect(
      detectLateBackfillTradeNote({ trades: [{ date: '2026/12/21' }], tradeLog: undoneLog })
    ).toBe('')

    // collectPortfolioStockIdentities ignores undone-only tickers.
    const undoneOnly = [
      { ...s.tradeLog[0], code: '2454', name: '聯發科', undoneAt: '2026-12-25T00:00:00.000Z' },
    ]
    expect(collectPortfolioStockIdentities({ tradeLog: undoneOnly })).toEqual([])

    // calculateAnnualizedReturnFromHoldings ignores undone rows.
    const ann = calculateAnnualizedReturnFromHoldings(s.afterHoldings, {
      tradeLog: [{ ...s.tradeLog[0], fee: 0, tax: 0, undoneAt: '2026-12-25T00:00:00.000Z' }],
      now: new Date('2026-12-26T00:00:00Z'),
    })
    expect(ann.reason).toBe('trade_log_missing')
  })

  it('hides stock codes, names, qty, and cost in aggregate-only undo confirmation UI', async () => {
    const s = makeScenario()
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ entries: s.auditEntries }),
    })

    render(
      createElement(LogPanel, {
        tradeLog: s.tradeLog,
        portfolioId: 'demoinsider',
        viewMode: 'insider-compressed',
        holdings: s.sellBatchAfterHoldings,
        setHoldings,
        setTradeLog,
      })
    )

    fireEvent.click(screen.getByTestId('trade-log-undo-button'))

    await waitFor(() => {
      expect(screen.getByTestId('trade-log-undo-confirm')).toBeInTheDocument()
    })
    const confirmBox = screen.getByTestId('trade-log-undo-confirm')
    expect(confirmBox).toHaveTextContent('已實現損益')
    expect(confirmBox).not.toHaveTextContent('2330')
    expect(confirmBox).not.toHaveTextContent('台積電')
    expect(confirmBox).not.toHaveTextContent('950')
    expect(confirmBox).not.toHaveTextContent('2,000')
  })
})
