// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { collectPortfolioStockIdentities } from '../../src/lib/aggregateOnlyView.js'
import { holdingValueMeaning } from '../../src/lib/dashboardMetricMeaning.js'
import { buildExRightsViewModel } from '../../src/lib/exRightsNote.js'
import { calculateAnnualizedReturnFromHoldings } from '../../src/lib/portfolioMetrics.js'
import { detectLateBackfillTradeNote } from '../../src/lib/tradeApply.js'
import {
  __resetTradeAuditCacheForTests,
  getCachedAuditTradeEntries,
  recordAuditTradeEntries,
  removeCachedAuditBatch,
} from '../../src/lib/tradeAuditCache.js'
import { summarizeLastUpload } from '../../src/lib/tradeParseUtils.js'
import { buildTradeKnowledge, tradeDuplicateKey } from '../../src/lib/tradeRowCheck.js'

const undoneBuy = {
  id: 'u1',
  date: '2026/12/20',
  time: '09:30',
  action: '買進',
  code: '2454',
  name: '聯發科',
  qty: 1000,
  price: 1200,
  loggedAt: '2026-12-20T01:30:00.000Z',
  undoneAt: '2026-12-20T02:00:00.000Z',
}

describe('tradeLog active filtering & privacy masking', () => {
  beforeEach(() => {
    __resetTradeAuditCacheForTests()
  })

  it('excludes undone trades from holdingValueMeaning, annualized return, backfill note, last upload, duplicate keys, and ex-rights', () => {
    expect(holdingValueMeaning([], true, [undoneBuy]).helper).toBe('這裡沒有部位，先上傳成交單')

    expect(
      calculateAnnualizedReturnFromHoldings(
        [{ code: '2454', qty: 1000, cost: 1200, price: 1250 }],
        { tradeLog: [undoneBuy] }
      ).reason
    ).toBe('trade_log_missing')

    expect(
      detectLateBackfillTradeNote({
        trades: [{ date: '2026/12/15', code: '2330', action: '買進', qty: 1000, price: 900 }],
        tradeLog: [undoneBuy],
      })
    ).toBe('')

    const lastUpload = summarizeLastUpload([undoneBuy])
    expect(lastUpload.hasUpload).toBe(false)

    const known = buildTradeKnowledge({
      today: '2026/12/20',
      tradeLog: [undoneBuy],
    })
    expect(known.loggedTradeKeys.has(tradeDuplicateKey(undoneBuy))).toBe(false)

    const exRights = buildExRightsViewModel({
      holdings: [{ code: '2454', qty: 1000, cost: 1200, price: 1250 }],
      tradeLog: [undoneBuy],
      displayDate: '2026-12-21',
      exRightsState: {
        status: 'ready',
        data: {
          startDate: '2026-12-01',
          sources: {
            twse: { from: '2026-12-02', through: '2026-12-21' },
            tpex: { from: '2026-12-02', through: '2026-12-21' },
          },
          results: [{ code: '2454', date: '2026-12-19', kind: 'cash', cashPerShare: 10 }],
        },
      },
    })
    // With undoneBuy ignored, holding qty is assumed held before ex-date.
    expect(exRights.rowBadgeByCode.get('2454')).toContain('10')
  })

  it('filters undone batches from tradeAuditCache and evicts immediately on removeCachedAuditBatch (M06)', () => {
    const keptEntry = {
      date: '2026/12/19',
      code: '2330',
      action: '買進',
      qty: 1000,
      price: 900,
      loggedAt: '2026-12-19T01:00:00.000Z',
    }
    const undoneEntry = {
      date: '2026/12/20',
      code: '2317',
      action: '買進',
      qty: 1000,
      price: 180,
      loggedAt: '2026-12-20T01:00:00.000Z',
    }
    recordAuditTradeEntries('me', [
      { action: 'trade.undo', after: { targetBatchLoggedAt: '2026-12-20T01:00:00.000Z' } },
      { action: 'trade.confirm', after: { appendedTradeLogEntries: [undoneEntry] } },
      { action: 'trade.confirm', after: { appendedTradeLogEntries: [keptEntry] } },
    ])
    expect(getCachedAuditTradeEntries('me')).toEqual([
      {
        date: '2026/12/19',
        code: '2330',
        action: '買進',
        qty: 1000,
        price: 900,
        loggedAt: '2026-12-19T01:00:00.000Z',
      },
    ])

    removeCachedAuditBatch('me', '2026-12-19T01:00:00.000Z')
    expect(getCachedAuditTradeEntries('me')).toEqual([])
  })

  it('retains undone trades inside collectPortfolioStockIdentities so aggregate-only privacy masking never drops them (M08)', () => {
    const identities = collectPortfolioStockIdentities({
      holdings: [],
      watchlist: [],
      tradeLog: [undoneBuy],
    })
    expect(identities).toEqual([{ code: '2454', name: '聯發科' }])
  })
})
