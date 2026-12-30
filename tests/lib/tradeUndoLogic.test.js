// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { calculateAnnualizedReturnFromHoldings } from '../../src/lib/portfolioMetrics.js'
import {
  EMPTY_PORTFOLIO_LISTS,
  filterActiveTradeLog,
  mergeLists,
} from '../../src/lib/portfolioListsMerge.js'
import { persistTradeApply } from '../../src/lib/tradeApply.js'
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
import { pfKey } from '../../src/lib/portfolioUtils.js'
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

    const newerAudit = [
      {
        action: 'trade.confirm',
        before: { holdings: app.holdings },
        after: {
          holdings: app.holdings,
          appendedTradeLogEntries: [{ loggedAt: '2026-12-20T02:00:00.000Z' }],
        },
      },
      ...clean.audits,
    ]
    expect(
      evaluateTradeBatchUndo({
        portfolioId: 'me',
        holdings: app.holdings,
        tradeLog: app.tradeLog,
        auditEntries: newerAudit,
      })
    ).toMatchObject({ ok: false, code: 'newer_batch_exists' })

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

  it('supports undoing batch 2 then batch 1, and applying batch 3 after undo', async () => {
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

    await persistTradeUndo({
      portfolioId: 'me',
      holdings: h,
      tradeLog: log,
      auditEntries: audits,
      setHoldings: (v) => (h = v),
      setTradeLog: (v) => (log = v),
      now: new Date('2026-12-20T02:10:00.000Z'),
      fetchImpl,
    })
    expect(h).toHaveLength(1)
    expect(h[0]).toMatchObject({ code: '2330', qty: 1000, cost: 900 })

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
})
