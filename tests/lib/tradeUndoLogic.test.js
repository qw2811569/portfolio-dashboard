// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { EMPTY_PORTFOLIO_LISTS, mergeLists, tradeKey } from '../../src/lib/portfolioListsMerge.js'
import {
  computeHoldingsUndoSignature,
  doesHoldingsMatchAuditAfter,
  evaluateLatestBatchUndo,
  filterActiveAuditEntries,
  filterActiveTradeLog,
  findLatestTradeBatch,
  hasDuplicateActiveHoldingCodes,
  isUndoneTradeEntry,
  markTradeBatchUndone,
  redactUndoPayloadForAggregateOnly,
  restoreHoldingsFromAuditBefore,
  summarizeRealizedPnlForUndo,
} from '../../src/lib/tradeUndoLogic.js'

function makeTrade(overrides = {}) {
  return {
    id: 't1',
    date: '2026/12/20',
    time: '09:30',
    action: '買進',
    code: '2330',
    name: '台積電',
    qty: 1000,
    price: 1000,
    loggedAt: '2026-12-20T01:30:00.000Z',
    updatedAt: '2026-12-20T01:30:00.000Z',
    ...overrides,
  }
}

describe('portfolioListsMerge sticky undoneAt', () => {
  it('keeps undoneAt even when the other device holds a newer clock-skewed updatedAt', () => {
    const base = makeTrade()
    const undone = {
      ...base,
      undoneAt: '2026-12-20T02:00:00.000Z',
      undoneOpId: 'op-12345678',
      updatedAt: '2026-12-20T02:00:00.000Z',
    }
    const staleClockSkewed = {
      ...base,
      updatedAt: '2099-01-01T00:00:00.000Z',
    }

    const ab = mergeLists(
      { ...EMPTY_PORTFOLIO_LISTS, tradeLog: [undone] },
      { ...EMPTY_PORTFOLIO_LISTS, tradeLog: [staleClockSkewed] }
    )
    const ba = mergeLists(
      { ...EMPTY_PORTFOLIO_LISTS, tradeLog: [staleClockSkewed] },
      { ...EMPTY_PORTFOLIO_LISTS, tradeLog: [undone] }
    )

    expect(ab.tradeLog).toHaveLength(1)
    expect(ab.tradeLog[0].undoneAt).toBe('2026-12-20T02:00:00.000Z')
    expect(tradeKey(ab.tradeLog[0])).toBe(tradeKey(base))
    expect(ba.tradeLog[0].undoneAt).toBe('2026-12-20T02:00:00.000Z')

    // Idempotent
    const twice = mergeLists(ab, ab)
    expect(twice.tradeLog).toEqual(ab.tradeLog)
  })
})

describe('tradeUndoLogic', () => {
  it('matches holdings strictly on exact code, qty, cost and ignores market price/alert', () => {
    const after = [{ code: '2330', name: '台積電', qty: 2000, cost: 950, price: 1000, alert: '' }]
    const priceChanged = [
      {
        code: '2330',
        name: '台積電',
        qty: 2000,
        cost: 950,
        price: 1080,
        alert: '跌破 920',
        targetPrice: 1200,
      },
    ]
    const tinyCostEdit = [{ code: '2330', name: '台積電', qty: 2000, cost: 950.00001, price: 1000 }]

    expect(doesHoldingsMatchAuditAfter(priceChanged, after)).toBe(true)
    expect(doesHoldingsMatchAuditAfter(tinyCostEdit, after)).toBe(false)
    expect(computeHoldingsUndoSignature([{ code: '2330', qty: 'bad', cost: 950 }])).toBeNull()
  })

  it('restores exact qty and cost, preserves stop-loss/price, computes 3-arg pct, restores sold-out, drops newly opened', () => {
    const before = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900.12345, price: 980 },
      { code: '2317', name: '鴻海', qty: 2000, cost: 180, price: 195 },
    ]
    const current = [
      {
        code: '2330',
        name: '台積電',
        qty: 2000,
        cost: 950,
        price: 1000,
        alert: '跌破 920 減碼',
        targetPrice: 1200,
      },
      { code: '2454', name: '聯發科', qty: 500, cost: 1200, price: 1250 },
    ]

    const restored = restoreHoldingsFromAuditBefore(current, before)
    expect(restored.map((r) => r.code).sort()).toEqual(['2317', '2330'])

    const tsmc = restored.find((r) => r.code === '2330')
    expect(tsmc.qty).toBe(1000)
    expect(tsmc.cost).toBe(900.12345)
    expect(tsmc.price).toBe(1000)
    expect(tsmc.alert).toBe('跌破 920 減碼')
    expect(tsmc.targetPrice).toBe(1200)
    expect(tsmc.value).toBe(1_000_000)
    expect(tsmc.pnl).toBeCloseTo(99876.55, 2)
    expect(tsmc.pct).toBeCloseTo(((1000 - 900.12345) / 900.12345) * 100, 5)

    const honhai = restored.find((r) => r.code === '2317')
    expect(honhai.qty).toBe(2000)
    expect(honhai.cost).toBe(180)
    expect(honhai.pct).toBeCloseTo(((195 - 180) / 180) * 100, 5)
  })

  it('rejects duplicate active stock codes in current or before holdings (M01/O2)', () => {
    const dup = [
      { code: '2330', qty: 1000, cost: 900 },
      { code: '2330', qty: 500, cost: 950 },
    ]
    expect(hasDuplicateActiveHoldingCodes(dup)).toEqual(['2330'])
    expect(() =>
      restoreHoldingsFromAuditBefore(dup, [{ code: '2330', qty: 1000, cost: 900 }])
    ).toThrow('這一檔有兩列，沒辦法自動復原')
    expect(() =>
      restoreHoldingsFromAuditBefore([{ code: '2330', qty: 1000, cost: 900 }], dup)
    ).toThrow('這一檔有兩列，沒辦法自動復原')
  })

  it('tracks missing/unknown realized sales honestly without treating them as zero (M02)', () => {
    const tradeLog = [
      makeTrade({
        id: 's-old',
        action: '賣出',
        realized: 10000,
        loggedAt: '2026-12-19T01:00:00.000Z',
      }),
      makeTrade({
        id: 's-unknown',
        action: '賣出',
        realized: null,
        realizedNote: 'cost-unknown',
        loggedAt: '2026-12-20T01:00:00.000Z',
      }),
    ]
    const summary = summarizeRealizedPnlForUndo(tradeLog, '2026-12-20T01:00:00.000Z')
    expect(summary.currentKnownTotal).toBe(10000)
    expect(summary.restoredKnownTotal).toBe(10000)
    expect(summary.realizedDelta).toBeNull()
    expect(summary.batchSalesCount).toBe(1)
    expect(summary.batchKnownCount).toBe(0)
    expect(summary.batchMissingCount).toBe(1)
    expect(summary.currentMissingCount).toBe(1)
    expect(summary.restoredMissingCount).toBe(0)
  })

  it('marks batch undone without deleting rows or changing tradeKey, and does not unlock batch N-1', () => {
    const older = makeTrade({ id: 'old', loggedAt: '2026-12-19T01:00:00.000Z' })
    const latest = makeTrade({
      id: 'new',
      qty: 1000,
      price: 1000,
      loggedAt: '2026-12-20T01:00:00.000Z',
    })
    const marked = markTradeBatchUndone(
      [latest, older],
      '2026-12-20T01:00:00.000Z',
      '2026-12-20T02:00:00.000Z',
      'op-abc12345'
    )
    expect(marked).toHaveLength(2)
    expect(tradeKey(marked[0])).toBe(tradeKey(latest))
    expect(isUndoneTradeEntry(marked[0])).toBe(true)
    expect(marked[0].undoneOpId).toBe('op-abc12345')
    expect(filterActiveTradeLog(marked)).toEqual([older])

    const latestAfterUndo = findLatestTradeBatch(marked)
    expect(latestAfterUndo?.loggedAt).toBe('2026-12-20T01:00:00.000Z')
    expect(latestAfterUndo?.alreadyUndone).toBe(true)
  })

  it('filters undone trade.confirm audit entries and trade.undo entries cleanly', () => {
    const entries = [
      {
        action: 'trade.undo',
        after: { undoneLoggedAt: '2026-12-20T01:00:00.000Z' },
      },
      {
        action: 'trade.confirm',
        after: { appendedTradeLogEntries: [makeTrade({ loggedAt: '2026-12-20T01:00:00.000Z' })] },
      },
      {
        action: 'trade.confirm',
        after: { appendedTradeLogEntries: [makeTrade({ loggedAt: '2026-12-19T01:00:00.000Z' })] },
      },
    ]
    const active = filterActiveAuditEntries(entries)
    expect(active).toHaveLength(1)
    expect(active[0].after.appendedTradeLogEntries[0].loggedAt).toBe('2026-12-19T01:00:00.000Z')
  })

  it('rejects when audit has a newer batch, and redacts aggregate-only preview/payload completely', () => {
    const trade = makeTrade({ loggedAt: '2026-12-20T01:00:00.000Z' })
    const before = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 980 }]
    const after = [{ code: '2330', name: '台積電', qty: 2000, cost: 950, price: 1000 }]
    const audit = [
      {
        action: 'trade.confirm',
        disclaimerAckedAt: '2026-12-20T01:00:00.000Z',
        before: { holdings: before },
        after: { holdings: after, appendedTradeLogEntries: [trade] },
      },
    ]

    const newerEval = evaluateLatestBatchUndo({
      tradeLog: [trade],
      holdings: after,
      auditEntries: [
        {
          action: 'trade.confirm',
          before: { holdings: after },
          after: {
            holdings: after,
            appendedTradeLogEntries: [
              makeTrade({ id: 'newer', loggedAt: '2026-12-21T01:00:00.000Z' }),
            ],
          },
        },
        ...audit,
      ],
    })
    expect(newerEval.canUndo).toBe(false)
    expect(newerEval.code).toBe('newer_batch_in_audit')

    const aggEval = evaluateLatestBatchUndo({
      tradeLog: [trade],
      holdings: after,
      auditEntries: audit,
      aggregateOnly: true,
    })
    expect(aggEval.canUndo).toBe(true)
    const redacted = redactUndoPayloadForAggregateOnly({
      ok: true,
      status: 'completed',
      portfolioId: 'me',
      holdings: after,
      lists: { tradeLog: [trade] },
      preview: { ...aggEval.preview, changes: [{ code: '2330', name: '台積電', beforeQty: 2000 }] },
    })
    const serialized = JSON.stringify(redacted)
    expect(serialized).not.toContain('2330')
    expect(serialized).not.toContain('台積電')
    expect(serialized).not.toContain('changes')
    expect(serialized).not.toContain('holdings')
    expect(serialized).not.toContain('tradeLog')
  })
})
