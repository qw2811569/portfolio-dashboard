// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { calculateAnnualizedReturnFromHoldings } from '../../src/lib/portfolioMetrics.js'
import {
  EMPTY_PORTFOLIO_LISTS,
  filterActiveTradeLog,
  mergeLists,
} from '../../src/lib/portfolioListsMerge.js'
import { persistTradeApply, previewTradeApply } from '../../src/lib/tradeApply.js'
import * as tradeApplyModule from '../../src/lib/tradeApply.js'
import {
  __resetTradeAuditCacheForTests,
  getCachedAuditTradeEntries,
  recordAuditTradeEntries,
} from '../../src/lib/tradeAuditCache.js'
import { buildTradeKnowledge, tradeDuplicateKey } from '../../src/lib/tradeRowCheck.js'
import { createCleanHoldingsSyncMeta, writeHoldingsSyncMeta } from '../../src/lib/holdingsSync.js'
import {
  evaluateTradeBatchUndo,
  persistTradeUndo,
  UNDO_AUDIT_READ_ERROR,
  fetchTradeAuditForUndo,
} from '../../src/lib/tradeUndo.js'
import * as tradeUndoModule from '../../src/lib/tradeUndo.js'
import { isUndoneTradeRow } from '../../src/lib/portfolioListsMerge.js'
import { normalizeHoldings } from '../../src/lib/holdings.js'
import { getPortfolioFallback, pfKey } from '../../src/lib/portfolioUtils.js'
import { PORTFOLIO_ALIAS_TO_SUFFIX } from '../../src/constants.js'

function installMemoryStorage() {
  const store = new Map()
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
    key: (i) => [...store.keys()][i] ?? null,
    get length() {
      return store.size
    },
  }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  Object.defineProperty(window, 'localStorage', { configurable: true, value: storage })
  return { store, storage }
}

function makeAuditCaptureFetch() {
  const audits = []
  const fetchImpl = vi.fn(async (url, init) => {
    if (String(url).includes('/api/trade-audit') && init?.method === 'POST') {
      const body = JSON.parse(init.body)
      audits.unshift({ ...body, ts: body.ts || body.appliedAt || '2026-12-20T01:30:00.000Z' })
      return { ok: true, status: 200, json: async () => ({ saved: true }) }
    }
    return { ok: true, status: 200, json: async () => ({ entries: audits }) }
  })
  return { audits, fetchImpl }
}

async function applyRealBatch({
  holdings,
  tradeLog,
  trades,
  now,
  audits,
  fetchImpl,
  portfolioId = 'me',
}) {
  let nextHoldings = holdings
  let nextTradeLog = tradeLog
  vi.stubGlobal('fetch', fetchImpl)
  try {
    const res = await persistTradeApply({
      portfolioId,
      holdings,
      tradeLog,
      setHoldings: (h) => {
        nextHoldings = h
      },
      setTradeLog: (l) => {
        nextTradeLog = l
      },
      trades,
      tradeDate: '2026/12/20',
      now,
      disclaimerAckedAt: '2026-12-20T00:00:00.000Z',
    })
    return { res, holdings: nextHoldings, tradeLog: nextTradeLog, audits }
  } finally {
    vi.unstubAllGlobals()
  }
}

describe('client persistTradeUndo (inverse of persistTradeApply)', () => {
  let mem
  beforeEach(() => {
    mem = installMemoryStorage()
    __resetTradeAuditCacheForTests()
    tradeApplyModule.clearLastSessionTradeBatch?.()
    vi.restoreAllMocks()
  })

  it.each([
    [
      'wrong buy',
      [
        { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 },
        { code: '2317', name: '鴻海', qty: 2000, cost: 180, price: 185 },
      ],
      [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
    ],
    [
      'wrong sell',
      [{ code: '2330', name: '台積電', qty: 2000, cost: 900, price: 950 }],
      [
        {
          code: '2330',
          name: '台積電',
          action: '賣出',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
    ],
    [
      'sell-all',
      [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950, alert: '850' }],
      [
        {
          code: '2330',
          name: '台積電',
          action: '賣出',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
    ],
    [
      'first-time buy',
      [{ code: '2317', name: '鴻海', qty: 2000, cost: 180, price: 185 }],
      [
        {
          code: '2454',
          name: '聯發科',
          action: '買進',
          qty: 1000,
          price: 1200,
          date: '2026/12/20',
        },
      ],
    ],
    [
      'multi-stock batch',
      [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }],
      [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
        {
          code: '2454',
          name: '聯發科',
          action: '買進',
          qty: 1000,
          price: 1200,
          date: '2026/12/20',
        },
      ],
    ],
    [
      'fractional share holding',
      [{ code: '2330', name: '台積電', qty: 1000.5, cost: 900, price: 950 }],
      [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
    ],
  ])(
    'round-trips %s via real persistTradeApply -> persistTradeUndo',
    async (_label, initial, trades) => {
      const { audits, fetchImpl } = makeAuditCaptureFetch()
      const applied = await applyRealBatch({
        holdings: initial,
        tradeLog: [],
        trades,
        now: new Date('2026-12-20T01:30:00.000Z'),
        audits,
        fetchImpl,
      })

      let finalHoldings = applied.holdings
      let finalTradeLog = applied.tradeLog
      const undone = await persistTradeUndo({
        portfolioId: 'me',
        holdings: applied.holdings,
        tradeLog: applied.tradeLog,
        auditEntries: audits,
        setHoldings: (h) => {
          finalHoldings = h
        },
        setTradeLog: (l) => {
          finalTradeLog = l
        },
        now: new Date('2026-12-20T01:35:00.000Z'),
        fetchImpl,
      })

      expect(undone.applied).toBe(true)
      expect(undone.auditSaved).toBe(true)
      expect(finalHoldings.map((r) => r.code).sort()).toEqual(initial.map((r) => r.code).sort())
      for (const prev of initial) {
        const restored = finalHoldings.find((r) => r.code === prev.code)
        expect(restored.qty).toBe(prev.qty)
        expect(restored.cost).toBe(prev.cost)
        if (prev.alert) expect(restored.alert).toBe(prev.alert)
      }
      expect(finalTradeLog).toHaveLength(applied.tradeLog.length)
      expect(finalTradeLog.every((r) => r.undoneAt === '2026-12-20T01:35:00.000Z')).toBe(true)
    }
  )

  it('rejects duplicate code rows (including 0-share row, B04), cost mismatch, newer batch, missing audit, and sync conflict without mutating', async () => {
    const { audits, fetchImpl } = makeAuditCaptureFetch()
    const initial = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 },
      { code: '2330', name: '台積電融資', qty: 0, cost: 0, price: 950 },
    ]
    const dupApplied = await applyRealBatch({
      holdings: initial,
      tradeLog: [],
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
      now: new Date('2026-12-20T01:30:00.000Z'),
      audits,
      fetchImpl,
    })
    const dupHoldingsJson = JSON.stringify(dupApplied.holdings)
    expect(
      evaluateTradeBatchUndo({
        portfolioId: 'me',
        holdings: dupApplied.holdings,
        tradeLog: dupApplied.tradeLog,
        auditEntries: audits,
      })
    ).toMatchObject({ ok: false, code: 'duplicate_holding_code' })
    expect(JSON.stringify(dupApplied.holdings)).toBe(dupHoldingsJson)

    // Clean single-row cases for the remaining 4 rejection gates
    const clean = makeAuditCaptureFetch()
    const app = await applyRealBatch({
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }],
      tradeLog: [],
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
      now: new Date('2026-12-20T01:30:00.000Z'),
      audits: clean.audits,
      fetchImpl: clean.fetchImpl,
    })
    const costEdited = app.holdings.map((r) => ({ ...r, cost: 955 }))
    expect(
      evaluateTradeBatchUndo({
        portfolioId: 'me',
        holdings: costEdited,
        tradeLog: app.tradeLog,
        auditEntries: clean.audits,
      })
    ).toMatchObject({ ok: false, code: 'holdings_mismatch' })

    expect(
      evaluateTradeBatchUndo({
        portfolioId: 'me',
        holdings: app.holdings,
        tradeLog: app.tradeLog,
        auditEntries: [],
      })
    ).toMatchObject({ ok: false, code: 'missing_audit' })

    const unseenTrade = {
      id: 'unseen-batch-1',
      date: '2026/12/20',
      time: '10:00',
      action: '買進',
      code: '2317',
      name: '鴻海',
      qty: 1000,
      price: 180,
      loggedAt: '2026-12-20T02:00:00.000Z',
    }
    expect(
      evaluateTradeBatchUndo({
        portfolioId: 'me',
        holdings: app.holdings,
        tradeLog: [unseenTrade, ...app.tradeLog],
        auditEntries: clean.audits,
      })
    ).toMatchObject({ ok: false, code: 'unseen_batch_in_log' })

    writeHoldingsSyncMeta('me', {
      ...createCleanHoldingsSyncMeta('v1', app.holdings),
      conflict: {
        kind: 'concurrent',
        cloudVersion: 'v2',
        cloudFingerprint: 'fp-cloud',
        detectedAt: '2026-12-20T01:40:00.000Z',
        localCount: 1,
        cloudCount: 1,
      },
    })
    expect(
      evaluateTradeBatchUndo({
        portfolioId: 'me',
        holdings: app.holdings,
        tradeLog: app.tradeLog,
        auditEntries: clean.audits,
      })
    ).toMatchObject({ ok: false, code: 'holdings_sync_conflict' })
  })

  it('supports undoing only the latest batch (batch 2), blocks batch 1 after undo, and allows batch 3 after applying', async () => {
    const { audits, fetchImpl } = makeAuditCaptureFetch()
    const h0 = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }]
    const b1 = await applyRealBatch({
      holdings: h0,
      tradeLog: [],
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
      now: new Date('2026-12-20T01:00:00.000Z'),
      audits,
      fetchImpl,
    })
    const b2 = await applyRealBatch({
      holdings: b1.holdings,
      tradeLog: b1.tradeLog,
      trades: [
        { code: '2317', name: '鴻海', action: '買進', qty: 1000, price: 180, date: '2026/12/20' },
      ],
      now: new Date('2026-12-20T02:00:00.000Z'),
      audits,
      fetchImpl,
    })

    let h = b2.holdings
    let log = b2.tradeLog
    await persistTradeUndo({
      portfolioId: 'me',
      holdings: h,
      tradeLog: log,
      auditEntries: audits,
      setHoldings: (v) => (h = v),
      setTradeLog: (v) => (log = v),
      now: new Date('2026-12-20T02:05:00.000Z'),
      fetchImpl,
    })
    expect(h.map((r) => r.code)).toEqual(['2330'])

    // Round 11: undoing batch 2 cleared session memory; batch 1 cannot be undone.
    expect(
      evaluateTradeBatchUndo({
        portfolioId: 'me',
        holdings: h,
        tradeLog: log,
        auditEntries: audits,
      })
    ).toMatchObject({ ok: false, code: 'no_session_batch' })

    const b3 = await applyRealBatch({
      holdings: h,
      tradeLog: log,
      trades: [
        { code: '2454', name: '聯發科', action: '買進', qty: 500, price: 1200, date: '2026/12/20' },
      ],
      now: new Date('2026-12-20T03:00:00.000Z'),
      audits,
      fetchImpl,
    })
    expect(b3.holdings.map((r) => r.code).sort()).toEqual(['2330', '2454'])

    let h3 = b3.holdings
    let log3 = b3.tradeLog
    await persistTradeUndo({
      portfolioId: 'me',
      holdings: h3,
      tradeLog: log3,
      auditEntries: audits,
      setHoldings: (v) => (h3 = v),
      setTradeLog: (v) => (log3 = v),
      now: new Date('2026-12-20T03:05:00.000Z'),
      fetchImpl,
    })
    expect(h3.map((r) => r.code)).toEqual(['2330'])
  })

  it('rejects synchronously if data changed before second click, rolls back on localStorage failure, and reports audit split outcome', async () => {
    const { audits, fetchImpl } = makeAuditCaptureFetch()
    const app = await applyRealBatch({
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }],
      tradeLog: [],
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
      now: new Date('2026-12-20T01:30:00.000Z'),
      audits,
      fetchImpl,
    })
    const mutated = app.holdings.map((r) => ({ ...r, cost: 999 }))
    await expect(
      persistTradeUndo({
        portfolioId: 'me',
        holdings: mutated,
        tradeLog: app.tradeLog,
        auditEntries: audits,
        fetchImpl,
      })
    ).rejects.toMatchObject({ code: 'holdings_mismatch', applied: false })

    // QuotaExceededError on second setItem (tradeLog key) rolls back holdings
    const hKey = pfKey('me', PORTFOLIO_ALIAS_TO_SUFFIX.holdings)
    const lKey = pfKey('me', PORTFOLIO_ALIAS_TO_SUFFIX.tradeLog)
    const origHoldings = mem.storage.getItem(hKey)
    const origLog = mem.storage.getItem(lKey)
    mem.storage.setItem = vi.fn((k, v) => {
      if (k === lKey) throw new Error('QuotaExceededError')
      mem.store.set(k, String(v))
    })
    await expect(
      persistTradeUndo({
        portfolioId: 'me',
        holdings: app.holdings,
        tradeLog: app.tradeLog,
        auditEntries: audits,
        fetchImpl,
      })
    ).rejects.toMatchObject({ code: 'trade_local_storage_failed' })
    expect(mem.store.get(hKey)).toBe(origHoldings)
    expect(mem.store.get(lKey)).toBe(origLog)

    // Restore storage, verify audit POST failure still commits local undo
    mem.storage.setItem = (k, v) => mem.store.set(k, String(v))
    const failAudit = vi.fn(async () => ({ ok: false, status: 500 }))
    const res = await persistTradeUndo({
      portfolioId: 'me',
      holdings: app.holdings,
      tradeLog: app.tradeLog,
      auditEntries: audits,
      fetchImpl: failAudit,
    })
    expect(res).toMatchObject({ applied: true, auditSaved: false, auditTimedOut: false })

    // Verify read error message
    expect(
      await fetchTradeAuditForUndo({
        portfolioId: 'me',
        fetchImpl: vi.fn(async () => ({ ok: false, status: 503 })),
      })
    ).toEqual({ ok: false, message: UNDO_AUDIT_READ_ERROR })
  })

  it('keeps undoneAt sticky on merge even when non-undone row has newer updatedAt', () => {
    const base = {
      id: 't1',
      date: '2026/12/20',
      time: '09:30',
      action: '買進',
      code: '2330',
      qty: 1000,
      price: 900,
      loggedAt: '2026-12-20T01:30:00.000Z',
    }
    const undone = {
      ...base,
      undoneAt: '2026-12-20T01:35:00.000Z',
      updatedAt: '2026-12-20T01:35:00.000Z',
    }
    const newerPlain = { ...base, updatedAt: '2026-12-25T00:00:00.000Z' }
    const merged = mergeLists(
      { ...EMPTY_PORTFOLIO_LISTS, tradeLog: [undone] },
      { ...EMPTY_PORTFOLIO_LISTS, tradeLog: [newerPlain] }
    )
    expect(merged.tradeLog).toHaveLength(1)
    expect(merged.tradeLog[0].undoneAt).toBe('2026-12-20T01:35:00.000Z')
  })

  it('excludes cached audit trades matching undone loggedAt (minor 2) and keeps null rows so trade_log_invalid fires (minor 3)', () => {
    const row = {
      id: 'dup-1',
      date: '2026/12/20',
      time: '09:30',
      action: '買進',
      code: '2330',
      name: '台積電',
      qty: 1000,
      price: 900,
      loggedAt: '2026-12-20T01:30:00.000Z',
    }
    recordAuditTradeEntries('me', [
      { action: 'trade.confirm', after: { appendedTradeLogEntries: [row] } },
    ])
    const cached = getCachedAuditTradeEntries('me')
    const undone = { ...row, undoneAt: '2026-12-20T02:00:00.000Z' }
    const known = buildTradeKnowledge({
      today: '2026/12/20',
      tradeLog: [undone],
      auditTrades: cached,
    })
    expect(known.loggedTradeKeys.has(tradeDuplicateKey(row))).toBe(false)

    // minor 3: null row is NOT dropped by filterActiveTradeLog
    expect(filterActiveTradeLog([row, null])).toEqual([row, null])
    expect(
      calculateAnnualizedReturnFromHoldings([{ code: '2330', qty: 1000, cost: 900, price: 950 }], {
        tradeLog: [row, null],
      }).reason
    ).toBe('trade_log_invalid')
  })

  it('B01: blocks seed fallback (real getPortfolioFallback + normalizeHoldings) and unconfirmed empty holdings, but allows confirmed sell-all empty', async () => {
    const { audits, fetchImpl } = makeAuditCaptureFetch()
    const applied = await applyRealBatch({
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }],
      tradeLog: [],
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '賣出',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
      now: new Date('2026-12-20T01:30:00.000Z'),
      audits,
      fetchImpl,
    })

    // Replay real report-L-2 B01 steps: seed fallback via getPortfolioFallback + normalizeHoldings
    const seedHoldings = normalizeHoldings(
      getPortfolioFallback('me', 'holdings-v2', { tagSeedFallback: true }),
      {}
    )
    expect(seedHoldings).toHaveLength(20)
    expect(seedHoldings.some((r) => r.code === '2330')).toBe(false)

    expect(
      evaluateTradeBatchUndo({
        portfolioId: 'me',
        holdings: seedHoldings,
        tradeLog: applied.tradeLog,
        auditEntries: audits,
      })
    ).toMatchObject({ ok: false, code: 'holdings_not_ready', reason: '持股還沒讀到，先不能復原' })

    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()
    await expect(
      persistTradeUndo({
        portfolioId: 'me',
        holdings: seedHoldings,
        tradeLog: applied.tradeLog,
        auditEntries: audits,
        setHoldings,
        setTradeLog,
        fetchImpl,
      })
    ).rejects.toMatchObject({ code: 'holdings_not_ready', applied: false })
    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()

    // Unconfirmed empty [] (failed load) must be blocked
    expect(
      evaluateTradeBatchUndo({
        portfolioId: 'me',
        holdings: [],
        holdingsConfirmed: false,
        tradeLog: applied.tradeLog,
        auditEntries: audits,
      })
    ).toMatchObject({ ok: false, code: 'holdings_not_ready', reason: '持股還沒讀到，先不能復原' })

    // Confirmed empty [] (real sell-all) must succeed
    expect(
      evaluateTradeBatchUndo({
        portfolioId: 'me',
        holdings: [],
        holdingsConfirmed: true,
        tradeLog: applied.tradeLog,
        auditEntries: audits,
      })
    ).toMatchObject({ ok: true })
  })

  it('M02: clears session batch after undoing batch B even when trade.undo audit POST fails offline, blocking batch A', async () => {
    const { audits, fetchImpl } = makeAuditCaptureFetch()
    const h0 = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }]
    const batchA = await applyRealBatch({
      holdings: h0,
      tradeLog: [],
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
      now: new Date('2026-12-20T01:00:00.000Z'),
      audits,
      fetchImpl,
    })
    const batchB = await applyRealBatch({
      holdings: batchA.holdings,
      tradeLog: batchA.tradeLog,
      trades: [
        { code: '2317', name: '鴻海', action: '買進', qty: 1000, price: 180, date: '2026/12/20' },
      ],
      now: new Date('2026-12-20T02:00:00.000Z'),
      audits,
      fetchImpl,
    })

    // Undo B while audit POST fails (offline); trade.undo never reaches audits[]
    let h = batchB.holdings
    let log = batchB.tradeLog
    const offlinePost = vi.fn(async () => {
      throw new Error('offline')
    })
    const undoB = await persistTradeUndo({
      portfolioId: 'me',
      holdings: h,
      tradeLog: log,
      auditEntries: audits,
      setHoldings: (v) => (h = v),
      setTradeLog: (v) => (log = v),
      now: new Date('2026-12-20T02:05:00.000Z'),
      fetchImpl: offlinePost,
    })
    expect(undoB).toMatchObject({ applied: true, auditSaved: false })
    expect(audits.some((r) => r.action === 'trade.undo')).toBe(false)

    // Round 11: after undoing B (even if trade.undo audit POST failed offline), session memory is cleared so A cannot be undone.
    const evalA = evaluateTradeBatchUndo({
      portfolioId: 'me',
      holdings: h,
      tradeLog: log,
      auditEntries: audits,
    })
    expect(evalA).toMatchObject({ ok: false, code: 'no_session_batch' })
  })

  it('m01: reverts price to before.price when current price still equals after.price (wrong fill), preserves live quote otherwise, and recomputes via normalizeHoldingRow', async () => {
    const { audits, fetchImpl } = makeAuditCaptureFetch()
    const initial = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }]
    const applied = await applyRealBatch({
      holdings: initial,
      tradeLog: [],
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
      now: new Date('2026-12-20T01:30:00.000Z'),
      audits,
      fetchImpl,
    })
    // Confirm the wrong fill price (1000) overwrote row.price
    expect(applied.holdings[0].price).toBe(1000)

    const evRevert = evaluateTradeBatchUndo({
      portfolioId: 'me',
      holdings: applied.holdings,
      tradeLog: applied.tradeLog,
      auditEntries: audits,
    })
    expect(evRevert.ok).toBe(true)
    expect(evRevert.nextHoldings[0]).toMatchObject({
      code: '2330',
      qty: 1000,
      cost: 900,
      price: 950,
      value: 950000,
      pnl: 50000,
    })

    // Live quote moved to 980 -> keep 980 and recompute value/pnl/pct via normalizeHoldingRow
    const withLiveQuote = applied.holdings.map((r) => ({ ...r, price: 980 }))
    const evLive = evaluateTradeBatchUndo({
      portfolioId: 'me',
      holdings: withLiveQuote,
      tradeLog: applied.tradeLog,
      auditEntries: audits,
    })
    expect(evLive.ok).toBe(true)
    expect(evLive.nextHoldings[0]).toMatchObject({
      code: '2330',
      qty: 1000,
      cost: 900,
      price: 980,
      value: 980000,
      pnl: 80000,
      pct: 8.89,
      integrityIssue: null,
    })
    expect(evRevert.nextHoldings[0]).toMatchObject({
      pct: 5.56,
      integrityIssue: null,
    })

    // M02 (Round 3): missing prior price (null) + wrong buy 1000@1000 (value: 2000000)
    // must clear old value/pnl/pct before normalizeHoldingRow so it NEVER derives price 2000.
    const auditsNoPrevPrice = audits.map((r) =>
      r.action === 'trade.confirm'
        ? { ...r, before: { ...r.before, holdings: [{ ...initial[0], price: null, value: null }] } }
        : r
    )
    const evNoPrevPrice = evaluateTradeBatchUndo({
      portfolioId: 'me',
      holdings: applied.holdings.map((r) => ({ ...r, value: 2000000, pnl: 100000, pct: 5.26 })),
      tradeLog: applied.tradeLog,
      auditEntries: auditsNoPrevPrice,
    })
    expect(evNoPrevPrice.ok).toBe(true)
    expect(evNoPrevPrice.nextHoldings[0]).toMatchObject({
      code: '2330',
      qty: 1000,
      cost: 900,
      price: 0,
      value: null,
      pnl: null,
      pct: null,
      integrityIssue: 'missing-price',
    })
  })

  it('m02: blocks undo with incomplete_batch when tradeLog is missing an entry from the audit batch', async () => {
    const { audits, fetchImpl } = makeAuditCaptureFetch()
    const applied = await applyRealBatch({
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }],
      tradeLog: [],
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
        { code: '2454', name: '聯發科', action: '買進', qty: 500, price: 1200, date: '2026/12/20' },
      ],
      now: new Date('2026-12-20T01:30:00.000Z'),
      audits,
      fetchImpl,
    })
    expect(applied.tradeLog).toHaveLength(2)

    expect(
      evaluateTradeBatchUndo({
        portfolioId: 'me',
        holdings: applied.holdings,
        tradeLog: [applied.tradeLog[0]],
        auditEntries: audits,
      })
    ).toMatchObject({ ok: false, code: 'incomplete_batch', reason: '這一批的紀錄不完整，不能復原' })
  })

  it('m04: treats only valid timestamps as undoneAt in isUndoneTradeRow, filterActiveTradeLog, and calculateAnnualizedReturnFromHoldings', () => {
    const row = {
      id: 'bad-ts',
      date: '2026/12/20',
      time: '09:30',
      action: '買進',
      code: '2330',
      qty: 1000,
      price: 900,
      undoneAt: 'bad',
    }
    expect(isUndoneTradeRow(row)).toBe(false)
    expect(isUndoneTradeRow({ ...row, undoneAt: '0' })).toBe(false)
    expect(isUndoneTradeRow({ ...row, undoneAt: '1' })).toBe(false)
    expect(isUndoneTradeRow({ ...row, undoneAt: '2026-02-30T00:00:00Z' })).toBe(false)
    expect(isUndoneTradeRow({ ...row, undoneAt: '2026-12-20T01:35:00.000Z' })).toBe(true)
    expect(filterActiveTradeLog([row])).toEqual([row])
    expect(
      calculateAnnualizedReturnFromHoldings([{ code: '2330', qty: 1000, cost: 900, price: 950 }], {
        tradeLog: [row],
      }).reason
    ).not.toBe('trade_log_missing')
  })

  it('m07: does not fabricate disclaimerAckedAt from undoneAt when both explicit and original audit disclaimerAckedAt are missing', async () => {
    const { audits, fetchImpl } = makeAuditCaptureFetch()
    const applied = await applyRealBatch({
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }],
      tradeLog: [],
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
      now: new Date('2026-12-20T01:30:00.000Z'),
      audits,
      fetchImpl,
    })
    const auditsNoAck = audits.map((r) => ({ ...r, disclaimerAckedAt: '' }))
    const sentBodies = []
    const capturePost = vi.fn(async (url, init) => {
      if (String(url).includes('/api/trade-audit') && init?.method === 'POST') {
        sentBodies.push(JSON.parse(init.body))
        return {
          ok: false,
          status: 400,
          json: async () => ({ error: 'disclaimerAckedAt is required' }),
        }
      }
      return { ok: true, status: 200, json: async () => ({ entries: auditsNoAck }) }
    })

    const res = await persistTradeUndo({
      portfolioId: 'me',
      holdings: applied.holdings,
      tradeLog: applied.tradeLog,
      auditEntries: auditsNoAck,
      disclaimerAckedAt: '',
      now: new Date('2026-12-20T01:35:00.000Z'),
      fetchImpl: capturePost,
    })
    expect(sentBodies).toHaveLength(1)
    expect(sentBodies[0].disclaimerAckedAt).not.toBe('2026-12-20T01:35:00.000Z')
    expect(sentBodies[0].disclaimerAckedAt).toBe('')
    expect(res).toMatchObject({ applied: true, auditSaved: false })
  })

  it('M01 (Round 3): checks cloud holdings version in parallel with audit, blocks version mismatch and missing baseVersion, allows dirty local stop-loss with matching version', async () => {
    const { audits, fetchImpl } = makeAuditCaptureFetch()
    const applied = await applyRealBatch({
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }],
      tradeLog: [],
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
      now: new Date('2026-12-20T01:30:00.000Z'),
      audits,
      fetchImpl,
    })

    // 1. fetchUndoConfirmSnapshot reads audit + /api/brain load-holdings in parallel
    expect(typeof tradeUndoModule.fetchUndoConfirmSnapshot).toBe('function')
    const calledUrls = []
    const parallelFetch = vi.fn(async (url, init) => {
      calledUrls.push(String(url))
      if (String(url).includes('/api/trade-audit')) {
        return { ok: true, status: 200, json: async () => ({ entries: audits }) }
      }
      if (String(url).includes('/api/brain') && init?.method === 'POST') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ holdings: applied.holdings, version: 'v3' }),
        }
      }
      return { ok: false, status: 500 }
    })
    const snap = await tradeUndoModule.fetchUndoConfirmSnapshot({
      portfolioId: 'me',
      fetchImpl: parallelFetch,
      syncListsImpl: async () => ({ ok: true }),
    })
    expect(snap).toEqual({ ok: true, auditEntries: audits, cloudHoldingsVersion: 'v3' })
    expect(calledUrls.some((u) => u.includes('/api/trade-audit'))).toBe(true)
    expect(calledUrls.some((u) => u.includes('/api/brain'))).toBe(true)

    // Either read failing returns UNDO_AUDIT_READ_ERROR
    const failBrain = vi.fn(async (url) =>
      String(url).includes('/api/trade-audit')
        ? { ok: true, status: 200, json: async () => ({ entries: audits }) }
        : { ok: false, status: 503 }
    )
    expect(
      await tradeUndoModule.fetchUndoConfirmSnapshot({
        portfolioId: 'me',
        fetchImpl: failBrain,
        syncListsImpl: async () => ({ ok: true }),
      })
    ).toEqual({ ok: false, message: UNDO_AUDIT_READ_ERROR })

    // 2. Never synced (no baseVersion) -> blocked with holdings_not_ready
    writeHoldingsSyncMeta('me', {
      ...createCleanHoldingsSyncMeta('v2', applied.holdings),
      baseVersion: null,
    })
    expect(
      evaluateTradeBatchUndo({
        portfolioId: 'me',
        holdings: applied.holdings,
        tradeLog: applied.tradeLog,
        auditEntries: audits,
        cloudHoldingsVersion: 'v2',
      })
    ).toMatchObject({ ok: false, code: 'holdings_not_ready', reason: '持股還沒讀到，先不能復原' })

    // 3. Phone saved trade on host (v2 -> v3) with phone's audit POST failing offline -> blocked
    writeHoldingsSyncMeta('me', createCleanHoldingsSyncMeta('v2', applied.holdings))
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()
    await expect(
      persistTradeUndo({
        portfolioId: 'me',
        holdings: applied.holdings,
        tradeLog: applied.tradeLog,
        auditEntries: audits,
        cloudHoldingsVersion: 'v3',
        setHoldings,
        setTradeLog,
        fetchImpl,
      })
    ).rejects.toMatchObject({
      code: 'cloud_holdings_changed',
      publicMessage: '持股版本還沒對上，等存檔完成後再試',
      applied: false,
    })
    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()

    // 4. Local dirty stop-loss edit with matching host baseVersion (v2 === v2) -> allowed
    const withStopLoss = applied.holdings.map((r) => ({ ...r, alert: '880' }))
    writeHoldingsSyncMeta('me', {
      ...createCleanHoldingsSyncMeta('v2', applied.holdings),
      dirty: true,
    })
    expect(
      evaluateTradeBatchUndo({
        portfolioId: 'me',
        holdings: withStopLoss,
        tradeLog: applied.tradeLog,
        auditEntries: audits,
        cloudHoldingsVersion: 'v2',
      })
    ).toMatchObject({ ok: true })
  })

  it('M01 (Round 5): syncs host lists in parallel during confirm, fails closed when sync fails/unregistered/discarded, and blocks unseen_batch_in_log when tradeLog gains an unseen batch missing from audit', async () => {
    const { audits, fetchImpl } = makeAuditCaptureFetch()
    const applied = await applyRealBatch({
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 800, price: 1000 }],
      tradeLog: [],
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
      now: new Date('2026-12-20T01:30:00.000Z'),
      audits,
      fetchImpl,
    })

    const parallelFetch = vi.fn(async (url, init) => {
      if (String(url).includes('/api/trade-audit')) {
        return { ok: true, status: 200, json: async () => ({ entries: audits }) }
      }
      if (String(url).includes('/api/brain') && init?.method === 'POST') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ holdings: applied.holdings, version: 'v2' }),
        }
      }
      return { ok: false, status: 500 }
    })

    const syncOk = vi.fn(async () => ({ ok: true, lists: EMPTY_PORTFOLIO_LISTS, pendingCount: 0 }))
    const snapOk = await tradeUndoModule.fetchUndoConfirmSnapshot({
      portfolioId: 'me',
      fetchImpl: parallelFetch,
      syncListsImpl: syncOk,
    })
    expect(syncOk).toHaveBeenCalledTimes(1)
    expect(snapOk).toEqual({ ok: true, auditEntries: audits, cloudHoldingsVersion: 'v2' })

    // Fail closed for unregistered trigger (null), failed sync, skipped sync, discarded sync
    for (const badSync of [
      () => null,
      async () => ({ ok: false, error: 'network-or-timeout' }),
      async () => ({ ok: false, skipped: 'backup-import-paused' }),
      async () => ({ ok: true, discarded: 'portfolio-changed' }),
    ]) {
      expect(
        await tradeUndoModule.fetchUndoConfirmSnapshot({
          portfolioId: 'me',
          fetchImpl: parallelFetch,
          syncListsImpl: badSync,
        })
      ).toEqual({ ok: false, message: UNDO_AUDIT_READ_ERROR })
    }

    // Unseen batch present in tradeLog even though missing from auditEntries -> unseen_batch_in_log
    const newerTrade = {
      id: 'phone-rebuy',
      date: '2026/12/20',
      time: '10:00',
      action: '買進',
      code: '2330',
      name: '台積電',
      qty: 2000,
      price: 900,
      loggedAt: '2026-12-20T02:00:00.000Z',
    }
    writeHoldingsSyncMeta('me', createCleanHoldingsSyncMeta('v2', applied.holdings))
    expect(
      evaluateTradeBatchUndo({
        portfolioId: 'me',
        holdings: applied.holdings,
        tradeLog: [newerTrade, ...applied.tradeLog],
        auditEntries: audits,
        cloudHoldingsVersion: 'v2',
        expectedBatchLoggedAt: applied.tradeLog[0].loggedAt,
      })
    ).toMatchObject({
      ok: false,
      code: 'unseen_batch_in_log',
      reason:
        '只能復原這次打開看板後、在這台剛記的那一批。重新整理過，或之後又記了別批，就不能復原。',
    })
  })

  it('m02 (Round 5): aborts and returns UNDO_AUDIT_READ_ERROR when audit GET or host holdings GET hangs past timeoutMs', async () => {
    let auditAborted = false
    const hangingAudit = vi.fn(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            auditAborted = true
            reject(new Error('aborted'))
          })
        })
    )
    expect(
      await fetchTradeAuditForUndo({
        portfolioId: 'me',
        fetchImpl: hangingAudit,
        timeoutMs: 25,
      })
    ).toEqual({ ok: false, message: UNDO_AUDIT_READ_ERROR })
    expect(auditAborted).toBe(true)

    let brainAborted = false
    const hangingBrain = vi.fn((url, init) => {
      if (String(url).includes('/api/trade-audit')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ entries: [] }) })
      }
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          brainAborted = true
          reject(new Error('aborted'))
        })
      })
    })
    expect(
      await tradeUndoModule.fetchUndoConfirmSnapshot({
        portfolioId: 'me',
        fetchImpl: hangingBrain,
        timeoutMs: 25,
        syncListsImpl: async () => ({ ok: true, lists: EMPTY_PORTFOLIO_LISTS, pendingCount: 0 }),
      })
    ).toEqual({ ok: false, message: UNDO_AUDIT_READ_ERROR })
    expect(brainAborted).toBe(true)
  })

  it('Round 9 (M01): phone 30s slower doing partial sell + rebuy at same avg cost gets monotonic loggedAt so undo reverts phone batch with exact qty, cost, and realized PnL', async () => {
    const baseHoldings = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }]
    const { audits, fetchImpl } = makeAuditCaptureFetch()
    const desktopStep = await applyRealBatch({
      holdings: baseHoldings,
      tradeLog: [],
      trades: [
        {
          action: '買進',
          code: '2330',
          name: '台積電',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
      now: new Date('2026-12-20T01:30:00.000Z'),
      audits,
      fetchImpl,
    })
    const phoneStep = await applyRealBatch({
      holdings: desktopStep.holdings,
      tradeLog: desktopStep.tradeLog,
      trades: [
        {
          action: '賣出',
          code: '2330',
          name: '台積電',
          qty: 500,
          price: 980,
          date: '2026/12/20',
        },
        {
          action: '買進',
          code: '2330',
          name: '台積電',
          qty: 500,
          price: 950,
          date: '2026/12/20',
        },
      ],
      now: new Date('2026-12-20T01:29:50.000Z'),
      audits,
      fetchImpl,
    })

    expect(phoneStep.res.entries.every((e) => e.loggedAt === '2026-12-20T01:30:00.001Z')).toBe(true)
    expect(phoneStep.res.appliedAt).toBe('2026-12-20T01:29:50.000Z')

    const evaluation = evaluateTradeBatchUndo({
      portfolioId: 'me',
      holdings: phoneStep.holdings,
      tradeLog: phoneStep.tradeLog,
      auditEntries: audits,
      holdingsConfirmed: true,
    })
    expect(evaluation.ok).toBe(true)
    expect(evaluation.batchLoggedAt).toBe('2026-12-20T01:30:00.001Z')
    expect(evaluation.entries).toHaveLength(2)

    let holdingsNow = phoneStep.holdings
    let tradeLogNow = phoneStep.tradeLog
    const undoResult = await persistTradeUndo({
      portfolioId: 'me',
      holdings: holdingsNow,
      tradeLog: tradeLogNow,
      auditEntries: audits,
      holdingsConfirmed: true,
      now: new Date('2026-12-20T01:35:00.000Z'),
      setHoldings: (h) => {
        holdingsNow = h
      },
      setTradeLog: (l) => {
        tradeLogNow = l
      },
      fetchImpl: vi.fn(async () => ({ ok: true, json: async () => ({ saved: true }) })),
    })
    expect(undoResult.auditSaved).toBe(true)
    const after2330 = holdingsNow.find((row) => row.code === '2330')
    expect(after2330).toMatchObject({ qty: 2000, cost: 950 })

    const desktopRow = tradeLogNow.find((row) => row.loggedAt === '2026-12-20T01:30:00.000Z')
    const phoneRows = tradeLogNow.filter((row) => row.loggedAt === '2026-12-20T01:30:00.001Z')
    expect(isUndoneTradeRow(desktopRow)).toBe(false)
    expect(phoneRows).toHaveLength(2)
    expect(phoneRows.every(isUndoneTradeRow)).toBe(true)

    const activeTrades = filterActiveTradeLog(tradeLogNow)
    const recomputed = previewTradeApply({
      holdings: baseHoldings,
      trades: activeTrades,
    })
    expect(recomputed.after.find((row) => row.code === '2330')).toMatchObject({
      qty: after2330.qty,
      cost: after2330.cost,
    })
    const activeRealized = activeTrades.reduce(
      (sum, row) => sum + (row.action === '賣出' && row.realized != null ? row.realized : 0),
      0
    )
    expect(activeRealized).toBe(recomputed.realizedPnl ?? 0)
  })

  it('Round 8: clock-skewed different stocks undo picks phone batch via monotonic loggedAt and keeps qty and cost consistent with active tradeLog', async () => {
    const baseHoldings = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 1000 },
      { code: '2317', name: '鴻海', qty: 1000, cost: 180, price: 200 },
    ]
    const { audits, fetchImpl } = makeAuditCaptureFetch()
    const desktopStep = await applyRealBatch({
      holdings: baseHoldings,
      tradeLog: [],
      trades: [
        {
          action: '買進',
          code: '2330',
          name: '台積電',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
      now: new Date('2026-12-20T01:30:00.000Z'),
      audits,
      fetchImpl,
    })
    const phoneStep = await applyRealBatch({
      holdings: desktopStep.holdings,
      tradeLog: desktopStep.tradeLog,
      trades: [
        { action: '買進', code: '2317', name: '鴻海', qty: 1000, price: 200, date: '2026/12/20' },
      ],
      now: new Date('2026-12-20T01:29:50.000Z'),
      audits,
      fetchImpl,
    })

    expect(phoneStep.res.entries[0].loggedAt).toBe('2026-12-20T01:30:00.001Z')
    expect(phoneStep.res.appliedAt).toBe('2026-12-20T01:29:50.000Z')

    const evaluation = evaluateTradeBatchUndo({
      portfolioId: 'me',
      holdings: phoneStep.holdings,
      tradeLog: phoneStep.tradeLog,
      auditEntries: audits,
      holdingsConfirmed: true,
    })
    expect(evaluation.ok).toBe(true)
    expect(evaluation.batchLoggedAt).toBe('2026-12-20T01:30:00.001Z')
    expect(evaluation.changes).toEqual([
      expect.objectContaining({
        code: '2317',
        beforeQty: 2000,
        afterQty: 1000,
        beforeCost: 190,
        afterCost: 180,
      }),
    ])

    let holdingsNow = phoneStep.holdings
    let tradeLogNow = phoneStep.tradeLog
    const undoResult = await persistTradeUndo({
      portfolioId: 'me',
      holdings: holdingsNow,
      tradeLog: tradeLogNow,
      auditEntries: audits,
      holdingsConfirmed: true,
      now: new Date('2026-12-20T01:35:00.000Z'),
      setHoldings: (h) => {
        holdingsNow = h
      },
      setTradeLog: (l) => {
        tradeLogNow = l
      },
      fetchImpl: vi.fn(async () => ({ ok: true, json: async () => ({ saved: true }) })),
    })
    expect(undoResult.auditSaved).toBe(true)
    expect(holdingsNow.find((row) => row.code === '2330')).toMatchObject({ qty: 2000, cost: 950 })
    expect(holdingsNow.find((row) => row.code === '2317')).toMatchObject({ qty: 1000, cost: 180 })

    const desktopRow = tradeLogNow.find((row) => row.code === '2330')
    const phoneRow = tradeLogNow.find((row) => row.code === '2317')
    expect(isUndoneTradeRow(desktopRow)).toBe(false)
    expect(isUndoneTradeRow(phoneRow)).toBe(true)

    const recomputed = previewTradeApply({
      holdings: baseHoldings,
      trades: filterActiveTradeLog(tradeLogNow),
    })
    expect(recomputed.after.find((row) => row.code === '2330')).toMatchObject({
      qty: holdingsNow.find((row) => row.code === '2330').qty,
      cost: holdingsNow.find((row) => row.code === '2330').cost,
    })
    expect(recomputed.after.find((row) => row.code === '2317')).toMatchObject({
      qty: holdingsNow.find((row) => row.code === '2317').qty,
      cost: holdingsNow.find((row) => row.code === '2317').cost,
    })
  })

  it('Round 8 (M02): delayed desktop tradeLog merge after phone batch introduces unseen desktop batches and blocks undo', async () => {
    const baseHoldings = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 1000 },
      { code: '2317', name: '鴻海', qty: 1000, cost: 180, price: 200 },
    ]
    const { audits, fetchImpl } = makeAuditCaptureFetch()
    const desktopStep1 = await applyRealBatch({
      holdings: baseHoldings,
      tradeLog: [],
      trades: [
        { action: '買進', code: '2317', name: '鴻海', qty: 1000, price: 200, date: '2026/12/20' },
      ],
      now: new Date('2026-12-20T01:30:00.000Z'),
      audits,
      fetchImpl,
    })
    const desktopStep2 = await applyRealBatch({
      holdings: desktopStep1.holdings,
      tradeLog: desktopStep1.tradeLog,
      trades: [
        {
          action: '買進',
          code: '2330',
          name: '台積電',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
      now: new Date('2026-12-20T01:31:00.000Z'),
      audits,
      fetchImpl,
    })

    // Phone reads latest holdings while desktop's tradeLog has not arrived yet (count 0 -> 1).
    localStorage.clear()
    const phoneStep = await applyRealBatch({
      holdings: desktopStep2.holdings,
      tradeLog: [],
      trades: [
        { action: '買進', code: '2317', name: '鴻海', qty: 1000, price: 210, date: '2026/12/20' },
      ],
      now: new Date('2026-12-20T01:32:00.000Z'),
      audits,
      fetchImpl,
    })
    expect(audits[0].before.tradeLogCount).toBe(0)
    expect(audits[0].after.tradeLogCount).toBe(1)

    const mergedLog = mergeLists(
      { ...EMPTY_PORTFOLIO_LISTS, tradeLog: phoneStep.tradeLog },
      { ...EMPTY_PORTFOLIO_LISTS, tradeLog: desktopStep2.tradeLog }
    ).tradeLog
    const expectedBatchStamps = [
      '2026-12-20T01:30:00.000Z',
      '2026-12-20T01:31:00.000Z',
      '2026-12-20T01:32:00.000Z',
    ]
    expect(mergedLog).toHaveLength(3)
    expect(mergedLog.map((row) => row.loggedAt).sort()).toEqual(expectedBatchStamps)
    // Round 11: desktop's 01:30 and 01:31 batches were not in phone's log when phone applied 01:32,
    // so merging them into tradeLog makes them unseen batches and blocks undo.
    const evaluation = evaluateTradeBatchUndo({
      portfolioId: 'me',
      holdings: phoneStep.holdings,
      tradeLog: mergedLog,
      auditEntries: audits,
      holdingsConfirmed: true,
    })
    expect(evaluation).toMatchObject({
      ok: false,
      code: 'unseen_batch_in_log',
      reason:
        '只能復原這次打開看板後、在這台剛記的那一批。重新整理過，或之後又記了別批，就不能復原。',
    })
  })

  it('Round 11: allows only current-session batch undo; blocks after reload, Round 8 M01 in all orders/stamps/undone, Round 9 legacy records, and isolates portfolios', async () => {
    const noticeCopy =
      '只能復原這次打開看板後、在這台剛記的那一批。重新整理過，或之後又記了別批，就不能復原。'
    const baseHoldings = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }]

    // 1. Apply 1 batch -> undo reverts qty, cost, and realized PnL; reload clears memory -> blocked
    {
      tradeApplyModule.clearLastSessionTradeBatch?.()
      const { audits, fetchImpl } = makeAuditCaptureFetch()
      const applied = await applyRealBatch({
        holdings: baseHoldings,
        tradeLog: [],
        trades: [
          {
            code: '2330',
            name: '台積電',
            action: '賣出',
            qty: 400,
            price: 1000,
            date: '2026/12/20',
          },
        ],
        now: new Date('2026-12-20T01:30:00.000Z'),
        audits,
        fetchImpl,
      })
      expect(applied.res.entries[0].realized).toBe(40000)

      let h = applied.holdings
      let log = applied.tradeLog
      await persistTradeUndo({
        portfolioId: 'me',
        holdings: h,
        tradeLog: log,
        auditEntries: audits,
        holdingsConfirmed: true,
        setHoldings: (v) => (h = v),
        setTradeLog: (v) => (log = v),
        now: new Date('2026-12-20T01:31:00.000Z'),
        fetchImpl,
      })
      expect(h[0]).toMatchObject({ code: '2330', qty: 1000, cost: 900 })
      expect(filterActiveTradeLog(log)).toHaveLength(0)

      // Reload simulation: record a batch then clear module memory
      const applied2 = await applyRealBatch({
        holdings: baseHoldings,
        tradeLog: [],
        trades: [
          {
            code: '2330',
            name: '台積電',
            action: '買進',
            qty: 500,
            price: 1000,
            date: '2026/12/20',
          },
        ],
        now: new Date('2026-12-20T01:40:00.000Z'),
        audits,
        fetchImpl,
      })
      tradeApplyModule.clearLastSessionTradeBatch?.()
      expect(
        evaluateTradeBatchUndo({
          portfolioId: 'me',
          holdings: applied2.holdings,
          tradeLog: applied2.tradeLog,
          auditEntries: audits,
          holdingsConfirmed: true,
        })
      ).toMatchObject({ ok: false, code: 'no_session_batch', reason: noticeCopy })
    }

    // 2. Round 8 M01: desktop buys 2330; phone (30s slower) sells 500 + rebuys 500 at same qty/cost.
    //    Using separate portfolioId 'me-phone' for phone apply keeps desktop's 'me' session memory authentic.
    {
      localStorage.clear()
      tradeApplyModule.clearLastSessionTradeBatch?.()
      const { audits, fetchImpl } = makeAuditCaptureFetch()
      const desktop = await applyRealBatch({
        portfolioId: 'me',
        holdings: baseHoldings,
        tradeLog: [],
        trades: [
          {
            code: '2330',
            name: '台積電',
            action: '買進',
            qty: 1000,
            price: 1000,
            date: '2026/12/20',
          },
        ],
        now: new Date('2026-12-20T01:30:00.000Z'),
        audits,
        fetchImpl,
      })
      const phone = await applyRealBatch({
        portfolioId: 'me-phone',
        holdings: desktop.holdings,
        tradeLog: desktop.tradeLog,
        trades: [
          {
            code: '2330',
            name: '台積電',
            action: '賣出',
            qty: 500,
            price: 980,
            date: '2026/12/20',
          },
          {
            code: '2330',
            name: '台積電',
            action: '買進',
            qty: 500,
            price: 950,
            date: '2026/12/20',
          },
        ],
        now: new Date('2026-12-20T01:29:50.000Z'),
        audits,
        fetchImpl,
      })
      expect(phone.holdings[0]).toMatchObject({ qty: 2000, cost: 950 })
      const phoneRows = phone.res.entries
      const desktopRows = desktop.res.entries
      const phoneRowsEarlier = phoneRows.map((row) => ({
        ...row,
        loggedAt: '2026-12-20T01:29:50.000Z',
      }))
      const phoneRowsUndone = phoneRows.map((row) => ({
        ...row,
        undoneAt: '2026-12-20T01:35:00.000Z',
      }))
      const normalizedAudits = audits.map((record) => ({ ...record, portfolioId: 'me' }))

      for (const candidateLog of [
        [...phoneRows, ...desktopRows], // phone newer stamp, before desktop
        [...desktopRows, ...phoneRows], // phone newer stamp, after desktop
        [...phoneRowsEarlier, ...desktopRows], // phone earlier stamp, before desktop
        [...desktopRows, ...phoneRowsEarlier], // phone earlier stamp, after desktop
        [...phoneRowsUndone, ...desktopRows], // unseen phone batch already marked undone
      ]) {
        expect(
          evaluateTradeBatchUndo({
            portfolioId: 'me',
            holdings: phone.holdings,
            tradeLog: candidateLog,
            auditEntries: normalizedAudits,
            holdingsConfirmed: true,
          })
        ).toMatchObject({ ok: false, code: 'unseen_batch_in_log', reason: noticeCopy })
      }
    }

    // 3. Round 9 M01: old-version trades & audits (no session memory) -> blocked
    {
      localStorage.clear()
      tradeApplyModule.clearLastSessionTradeBatch?.()
      const legacyTrade = {
        id: 17977302000000,
        loggedAt: '2026-12-20T01:30:00.000Z',
        date: '2026/12/20',
        time: '',
        action: '買進',
        code: '2330',
        name: '台積電',
        qty: 1000,
        price: 1000,
        qa: [],
      }
      const legacyAudit = {
        ts: '2026-12-20T01:30:00.000Z',
        portfolioId: 'me',
        action: 'trade.confirm',
        disclaimerAckedAt: '2026-12-20T00:00:00.000Z',
        before: { holdings: baseHoldings, tradeLogCount: 0 },
        after: {
          holdings: [{ code: '2330', name: '台積電', qty: 2000, cost: 950, price: 1000 }],
          tradeLogCount: 1,
          appendedTradeLogEntries: [legacyTrade],
        },
      }
      expect(
        evaluateTradeBatchUndo({
          portfolioId: 'me',
          holdings: legacyAudit.after.holdings,
          tradeLog: [legacyTrade],
          auditEntries: [legacyAudit],
          holdingsConfirmed: true,
        })
      ).toMatchObject({ ok: false, code: 'no_session_batch', reason: noticeCopy })
    }

    // 4. Two portfolios each record 1 batch -> isolated; undoing 'me' leaves 'demo' undoable
    {
      localStorage.clear()
      tradeApplyModule.clearLastSessionTradeBatch?.()
      const { audits: meAudits, fetchImpl: meFetch } = makeAuditCaptureFetch()
      const { audits: demoAudits, fetchImpl: demoFetch } = makeAuditCaptureFetch()
      const meApplied = await applyRealBatch({
        portfolioId: 'me',
        holdings: baseHoldings,
        tradeLog: [],
        trades: [
          {
            code: '2330',
            name: '台積電',
            action: '買進',
            qty: 1000,
            price: 1000,
            date: '2026/12/20',
          },
        ],
        now: new Date('2026-12-20T01:30:00.000Z'),
        audits: meAudits,
        fetchImpl: meFetch,
      })
      const demoApplied = await applyRealBatch({
        portfolioId: 'demo',
        holdings: [{ code: '2317', name: '鴻海', qty: 1000, cost: 180, price: 200 }],
        tradeLog: [],
        trades: [
          { code: '2317', name: '鴻海', action: '買進', qty: 1000, price: 200, date: '2026/12/20' },
        ],
        now: new Date('2026-12-20T01:31:00.000Z'),
        audits: demoAudits,
        fetchImpl: demoFetch,
      })

      expect(
        evaluateTradeBatchUndo({
          portfolioId: 'me',
          holdings: meApplied.holdings,
          tradeLog: meApplied.tradeLog,
          auditEntries: meAudits,
          holdingsConfirmed: true,
        })
      ).toMatchObject({ ok: true, batchLoggedAt: '2026-12-20T01:30:00.000Z' })
      expect(
        evaluateTradeBatchUndo({
          portfolioId: 'demo',
          holdings: demoApplied.holdings,
          tradeLog: demoApplied.tradeLog,
          auditEntries: demoAudits,
          holdingsConfirmed: true,
        })
      ).toMatchObject({ ok: true, batchLoggedAt: '2026-12-20T01:31:00.000Z' })

      // Passing 'demo' tradeLog with 'me' portfolioId must NOT pick 'demo' batch
      expect(
        evaluateTradeBatchUndo({
          portfolioId: 'me',
          holdings: demoApplied.holdings,
          tradeLog: demoApplied.tradeLog,
          auditEntries: demoAudits,
          holdingsConfirmed: true,
        })
      ).toMatchObject({ ok: false, code: 'unseen_batch_in_log', reason: noticeCopy })

      let meH = meApplied.holdings
      let meLog = meApplied.tradeLog
      await persistTradeUndo({
        portfolioId: 'me',
        holdings: meH,
        tradeLog: meLog,
        auditEntries: meAudits,
        holdingsConfirmed: true,
        setHoldings: (v) => (meH = v),
        setTradeLog: (v) => (meLog = v),
        now: new Date('2026-12-20T01:35:00.000Z'),
        fetchImpl: meFetch,
      })
      expect(
        evaluateTradeBatchUndo({
          portfolioId: 'me',
          holdings: meH,
          tradeLog: meLog,
          auditEntries: meAudits,
          holdingsConfirmed: true,
        })
      ).toMatchObject({ ok: false, code: 'no_session_batch', reason: noticeCopy })
      expect(
        evaluateTradeBatchUndo({
          portfolioId: 'demo',
          holdings: demoApplied.holdings,
          tradeLog: demoApplied.tradeLog,
          auditEntries: demoAudits,
          holdingsConfirmed: true,
        })
      ).toMatchObject({ ok: true, batchLoggedAt: '2026-12-20T01:31:00.000Z' })
    }
  })

  it('Round 12: blocks undo with unseen_batch_in_audit when audit contains an unseen batch (earlier or later loggedAt) not yet in tradeLog', async () => {
    const noticeCopy =
      '只能復原這次打開看板後、在這台剛記的那一批。重新整理過，或之後又記了別批，就不能復原。'
    const baseHoldings = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 1000 }]
    const { audits, fetchImpl } = makeAuditCaptureFetch()
    const applied = await applyRealBatch({
      portfolioId: 'me',
      holdings: baseHoldings,
      tradeLog: [],
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
      now: new Date('2026-12-20T01:30:00.000Z'),
      audits,
      fetchImpl,
    })

    for (const unseenLoggedAt of ['2026-12-20T01:29:50.000Z', '2026-12-20T01:35:00.000Z']) {
      const remoteOnlyAudit = {
        ts: unseenLoggedAt,
        portfolioId: 'me',
        action: 'trade.confirm',
        disclaimerAckedAt: '2026-12-20T01:00:00.000Z',
        before: { holdings: applied.holdings, tradeLogCount: 1 },
        after: {
          holdings: applied.holdings,
          tradeLogCount: 2,
          appendedTradeLogEntries: [
            {
              id: `remote-audit-${unseenLoggedAt}`,
              date: '2026/12/20',
              time: '',
              action: '買進',
              code: '2317',
              name: '鴻海',
              qty: 1000,
              price: 180,
              loggedAt: unseenLoggedAt,
            },
          ],
        },
      }
      const holdingsBefore = structuredClone(applied.holdings)
      const logBefore = structuredClone(applied.tradeLog)
      const setHoldings = vi.fn()
      const setTradeLog = vi.fn()

      expect(
        evaluateTradeBatchUndo({
          portfolioId: 'me',
          holdings: applied.holdings,
          tradeLog: applied.tradeLog,
          auditEntries: [remoteOnlyAudit, ...audits],
          holdingsConfirmed: true,
        })
      ).toMatchObject({ ok: false, code: 'unseen_batch_in_audit', reason: noticeCopy })

      await expect(
        persistTradeUndo({
          portfolioId: 'me',
          holdings: applied.holdings,
          tradeLog: applied.tradeLog,
          auditEntries: [remoteOnlyAudit, ...audits],
          holdingsConfirmed: true,
          setHoldings,
          setTradeLog,
          fetchImpl: vi.fn(async () => ({ ok: true, json: async () => ({ saved: true }) })),
        })
      ).rejects.toMatchObject({ code: 'unseen_batch_in_audit', publicMessage: noticeCopy })

      expect(setHoldings).not.toHaveBeenCalled()
      expect(setTradeLog).not.toHaveBeenCalled()
      expect(applied.holdings).toEqual(holdingsBefore)
      expect(applied.tradeLog).toEqual(logBefore)
    }
  })

  it('G6: refuses undo when audit before.holdings qty is missing/null/empty/dash for both existing holding and sell-all paths, while restoring formatted "1,080" and genuine 0', async () => {
    const unreadableCases = [
      [
        'missing qty key',
        (row) => {
          const { qty: _omit, ...rest } = row
          return rest
        },
      ],
      ['null qty', (row) => ({ ...row, qty: null })],
      ['empty string qty', (row) => ({ ...row, qty: '' })],
      ['em-dash qty', (row) => ({ ...row, qty: '—' })],
    ]

    for (const [scenario, trades] of [
      [
        'existing-holding buy',
        [
          {
            code: '2330',
            name: '台積電',
            action: '買進',
            qty: 1000,
            price: 1000,
            date: '2026/12/20',
          },
        ],
      ],
      [
        'sell-all',
        [
          {
            code: '2330',
            name: '台積電',
            action: '賣出',
            qty: 1000,
            price: 1000,
            date: '2026/12/20',
          },
        ],
      ],
    ]) {
      mem = installMemoryStorage()
      __resetTradeAuditCacheForTests()
      tradeApplyModule.clearLastSessionTradeBatch?.()
      const { audits, fetchImpl } = makeAuditCaptureFetch()
      const applied = await applyRealBatch({
        portfolioId: 'me',
        holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }],
        tradeLog: [],
        trades,
        now: new Date('2026-12-20T01:30:00.000Z'),
        audits,
        fetchImpl,
      })

      for (const [label, mutateBeforeRow] of unreadableCases) {
        const corruptedAudits = audits.map((record) =>
          record.action === 'trade.confirm'
            ? {
                ...record,
                before: {
                  ...record.before,
                  holdings: record.before.holdings.map((row) =>
                    row.code === '2330' ? mutateBeforeRow(row) : row
                  ),
                },
              }
            : record
        )
        const setHoldings = vi.fn()
        const setTradeLog = vi.fn()

        const evaluation = evaluateTradeBatchUndo({
          portfolioId: 'me',
          holdings: applied.holdings,
          holdingsConfirmed: true,
          tradeLog: applied.tradeLog,
          auditEntries: corruptedAudits,
        })
        expect(evaluation, `${scenario} / ${label}`).toMatchObject({
          ok: false,
          code: 'invalid_before_holding_qty',
          reason: '2330 舊紀錄裡的股數讀不到，不能復原',
        })

        await expect(
          persistTradeUndo({
            portfolioId: 'me',
            holdings: applied.holdings,
            holdingsConfirmed: true,
            tradeLog: applied.tradeLog,
            auditEntries: corruptedAudits,
            setHoldings,
            setTradeLog,
            fetchImpl,
          }),
          `${scenario} / ${label}`
        ).rejects.toMatchObject({
          code: 'invalid_before_holding_qty',
          applied: false,
        })
        expect(setHoldings).not.toHaveBeenCalled()
        expect(setTradeLog).not.toHaveBeenCalled()
      }

      // Formatted "1,080" in audit before.holdings must restore as 1080
      const formattedAudits = audits.map((record) =>
        record.action === 'trade.confirm'
          ? {
              ...record,
              before: {
                ...record.before,
                holdings: record.before.holdings.map((row) =>
                  row.code === '2330' ? { ...row, qty: '1,080' } : row
                ),
              },
            }
          : record
      )
      const formattedEval = evaluateTradeBatchUndo({
        portfolioId: 'me',
        holdings: applied.holdings,
        holdingsConfirmed: true,
        tradeLog: applied.tradeLog,
        auditEntries: formattedAudits,
      })
      expect(formattedEval.ok, `${scenario} / formatted 1,080`).toBe(true)
      expect(formattedEval.changes[0].afterQty).toBe(1080)
      expect(formattedEval.nextHoldings.find((row) => row.code === '2330')?.qty).toBe(1080)

      // Genuine 0 in audit before.holdings stays 0
      const zeroAudits = audits.map((record) =>
        record.action === 'trade.confirm'
          ? {
              ...record,
              before: {
                ...record.before,
                holdings: record.before.holdings.map((row) =>
                  row.code === '2330' ? { ...row, qty: 0 } : row
                ),
              },
            }
          : record
      )
      const zeroEval = evaluateTradeBatchUndo({
        portfolioId: 'me',
        holdings: applied.holdings,
        holdingsConfirmed: true,
        tradeLog: applied.tradeLog,
        auditEntries: zeroAudits,
      })
      expect(zeroEval.ok, `${scenario} / genuine 0`).toBe(true)
      expect(zeroEval.changes[0].afterQty).toBe(0)
      expect(zeroEval.nextHoldings.find((row) => row.code === '2330')?.qty).toBe(0)
    }
  })
})
